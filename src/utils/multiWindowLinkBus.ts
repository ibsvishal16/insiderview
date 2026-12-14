export type WindowLinkGroup = 'NONE' | 'RED' | 'BLUE' | 'GREEN' | 'AMBER';

export interface WindowLinkSymbolEvent {
  type: 'SYMBOL_CHANGE';
  eventId?: string;
  senderWindowId: string;
  linkGroup: Exclude<WindowLinkGroup, 'NONE'>;
  instrumentId: string;
  symbol: string;
  timeframe?: string;
  timestampMs: number;
}

export const WINDOW_LINK_GROUPS: ReadonlyArray<{
  id: WindowLinkGroup;
  label: string;
  color: string;
}> = [
  { id: 'NONE', label: 'Unlinked', color: '#64748B' },
  { id: 'RED', label: 'Red', color: '#F43F5E' },
  { id: 'BLUE', label: 'Blue', color: '#38BDF8' },
  { id: 'GREEN', label: 'Green', color: '#10B981' },
  { id: 'AMBER', label: 'Amber', color: '#F59E0B' },
];

const CHANNEL_NAME = 'insiderview_window_link_bus_v1';
const WINDOW_INSTANCE_ID = `win-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

type LinkEventListener = (event: WindowLinkSymbolEvent) => void;

class MultiWindowLinkBus {
  private listeners = new Set<LinkEventListener>();
  private seenEventIds = new Set<string>();
  private eventSeq = 0;
  private bc: BroadcastChannel | null = null;
  private ipcUnsub: (() => void) | null = null;
  private initialized = false;

  getWindowId(): string {
    return WINDOW_INSTANCE_ID;
  }

  private ensureInitialized(): void {
    if (this.initialized) return;
    this.initialized = true;

    // 1. Browser / Renderer BroadcastChannel (works across same-origin Electron & Web windows)
    if (typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined') {
      try {
        this.bc = new BroadcastChannel(CHANNEL_NAME);
        this.bc.onmessage = (msg: MessageEvent<WindowLinkSymbolEvent>) => {
          this.dispatchIncoming(msg.data);
        };
      } catch {
        this.bc = null;
      }
    }

    // 2. Electron Main-Process IPC relay (works even across file:// packaged builds)
    const winControls = typeof window !== 'undefined' ? window.insiderview?.windowControls : undefined;
    if (winControls?.onLinkEvent) {
      this.ipcUnsub = winControls.onLinkEvent((payload) => {
        this.dispatchIncoming(payload as unknown as WindowLinkSymbolEvent);
      });
    }
  }

  /** Exposed internally/for testing: deduplicates dual BroadcastChannel + IPC delivery via eventId */
  dispatchIncoming(ev: WindowLinkSymbolEvent | null | undefined): void {
    if (!ev || ev.type !== 'SYMBOL_CHANGE' || ev.senderWindowId === WINDOW_INSTANCE_ID) return;
    const dedupKey = ev.eventId || `${ev.senderWindowId}:${ev.linkGroup}:${ev.instrumentId}:${ev.timestampMs}`;
    if (this.seenEventIds.has(dedupKey)) return;
    this.seenEventIds.add(dedupKey);
    if (this.seenEventIds.size > 200) {
      const oldest = this.seenEventIds.values().next().value;
      if (oldest !== undefined) this.seenEventIds.delete(oldest);
    }

    this.listeners.forEach((fn) => {
      try {
        fn(ev);
      } catch {
        // Isolate listener failures
      }
    });
  }

  subscribe(listener: LinkEventListener): () => void {
    this.ensureInitialized();
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  publishSymbolChange(params: {
    linkGroup: WindowLinkGroup;
    instrumentId: string;
    symbol: string;
    timeframe?: string;
  }): void {
    if (params.linkGroup === 'NONE') return;
    this.ensureInitialized();
    this.eventSeq += 1;
    const payload: WindowLinkSymbolEvent = {
      type: 'SYMBOL_CHANGE',
      eventId: `${WINDOW_INSTANCE_ID}-${this.eventSeq}`,
      senderWindowId: WINDOW_INSTANCE_ID,
      linkGroup: params.linkGroup,
      instrumentId: params.instrumentId,
      symbol: params.symbol,
      timeframe: params.timeframe,
      timestampMs: Date.now(),
    };

    try {
      this.bc?.postMessage(payload);
    } catch {
      // Ignore closed channel
    }

    const winControls = typeof window !== 'undefined' ? window.insiderview?.windowControls : undefined;
    if (winControls?.broadcastLinkEvent) {
      void winControls.broadcastLinkEvent(payload as unknown as Record<string, unknown>);
    }
  }

  dispose(): void {
    try {
      this.bc?.close();
    } catch {
      // Ignore
    }
    this.bc = null;
    this.ipcUnsub?.();
    this.ipcUnsub = null;
    this.listeners.clear();
    this.seenEventIds.clear();
    this.initialized = false;
  }
}

export const multiWindowLinkBus = new MultiWindowLinkBus();
