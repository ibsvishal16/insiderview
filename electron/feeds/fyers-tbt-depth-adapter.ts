/**
 * FYERS TBT (Tick-By-Tick) 50-Level Market Depth WebSocket Adapter (`FyersTbtDepthAdapter`).
 *
 * Implements the official FYERS TBT protocol (`wss://rtsocket-api.fyers.in/versova`):
 *  - Channel subscribe (`type: 1`, `subs: 1`, `mode: 'depth'`, `channel: '1'`)
 *  - Channel resume (`type: 2`, `resumeChannels: ['1']`, `pauseChannels: []`)
 *  - Unsubscribe (`type: 1`, `subs: -1`, `mode: 'depth'`, `channel: '1'`)
 *  - Raw `"ping"` keepalive heartbeat every 10s (`"pong"` latency tracking)
 *  - Plan symbol-cap enforcement:
 *      * `'STANDARD'` plan -> max 1 concurrent 50-level TBT symbol
 *      * `'PRIME'` plan    -> max 15 concurrent 50-level TBT symbols
 *  - Integer-tick-quantized local 50-level orderbook state preserving `nord` order counts
 *    and filtering invalid exchange anomalies (`price <= 0` / `price=0 && qty>0`).
 *  - Automatic, non-throwing graceful fallback to FYERS 5-level `dp` on auth/entitlement/plan
 *    limit errors without ever disrupting the primary `FyersWsStreamEngine` Data Socket.
 */

import type { WebSocketCtorLike, WsLike } from './binance-ws-stream';
import type { OrderBookLevelDTO, OrderBookSnapshotDTO } from './types';

export type FyersTbtPlanTier = 'STANDARD' | 'PRIME';

export const FYERS_TBT_DEFAULT_WS_URL = 'wss://rtsocket-api.fyers.in/versova';
export const FYERS_TBT_MAX_SYMBOLS_BY_PLAN: Record<FyersTbtPlanTier, number> = {
  STANDARD: 1,
  PRIME: 15,
};

export interface FyersTbtLease {
  instrumentId: string;
  symbol: string;
  fyersSymbol: string;
  productType?: string;
  tickSize?: number;
}

export interface FyersTbtLevelWire {
  num?: number;
  price: number;
  qty?: number;
  volume?: number;
  nord?: number;
  ord?: number;
}

export interface FyersTbtDepthPacket {
  symbol?: string;
  ticker?: string;
  snapshot: boolean;
  timestampMs?: number;
  sequenceId?: number;
  bids?: ReadonlyArray<FyersTbtLevelWire>;
  asks?: ReadonlyArray<FyersTbtLevelWire>;
  tbq?: number;
  tsq?: number;
}

export interface FyersTbtDepthCallbacks {
  onOrderBookUpdate: (snapshot: OrderBookSnapshotDTO) => void;
  onFallbackToShallow?: (instrumentId: string, fyersSymbol: string, reason: string) => void;
}

export interface FyersTbtTelemetry {
  enabled: boolean;
  plan: FyersTbtPlanTier;
  maxSymbols: number;
  state: 'IDLE' | 'CONNECTING' | 'CONNECTED' | 'RECONNECTING' | 'FALLBACK_SHALLOW';
  activeSymbols: number;
  snapshotsReceived: number;
  diffsReceived: number;
  anomaliesFilteredCount: number;
  fallbackCount: number;
  lastFallbackReason: string | null;
  lastMessageAtMs: number;
  avgLatencyMs: number;
}

interface TbtLevelState {
  qty: number;
  orderCount?: number;
}

interface TbtSymbolBook {
  lease: FyersTbtLease;
  tickSize: number;
  bids: Map<number, TbtLevelState>;
  asks: Map<number, TbtLevelState>;
  bidSlots: Map<number, number>;
  askSlots: Map<number, number>;
  sequenceId: number;
  snapshotCount: number;
  updateCount: number;
  synced: boolean;
  lastUpdatedAtMs: number;
  lastReceivedAtMs: number;
}

function quantizeTick(price: number, tickSize: number): number | null {
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(tickSize) || tickSize <= 0) {
    return null;
  }
  const idx = Math.round(price / tickSize);
  if (!Number.isSafeInteger(idx) || idx <= 0 || idx > 2_147_483_647) return null;
  return idx;
}

function dequantizeTick(priceIdx: number, tickSize: number): number {
  const factor = tickSize >= 1 ? 1 : Math.pow(10, Math.min(8, Math.ceil(-Math.log10(tickSize)) + 2));
  return Math.round(priceIdx * tickSize * factor) / factor;
}

function isTbtAuthOrEntitlementError(payload: Record<string, unknown>): { isError: boolean; reason: string } {
  const status = String(payload.s ?? payload.status ?? payload.type ?? '').toLowerCase();
  const code = Number(payload.code ?? payload.errorCode ?? 0);
  const message = String(payload.message ?? payload.msg ?? payload.error ?? '').trim();
  const lowerMsg = message.toLowerCase();
  const flagged =
    status === 'error' ||
    code === 401 ||
    code === 403 ||
    code === -8 ||
    code === -16 ||
    code === -17 ||
    code === -300 ||
    code === -301 ||
    lowerMsg.includes('unauthorized') ||
    lowerMsg.includes('not subscribed') ||
    lowerMsg.includes('entitlement') ||
    lowerMsg.includes('tbt') && (lowerMsg.includes('limit') || lowerMsg.includes('denied') || lowerMsg.includes('disabled')) ||
    lowerMsg.includes('max symbol') ||
    lowerMsg.includes('subscription limit');
  if (!flagged) return { isError: false, reason: '' };
  return {
    isError: true,
    reason: message || `FYERS TBT rejected connection/subscription (code=${code || 'error'})`,
  };
}

export class FyersTbtDepthAdapter {
  private readonly callbacks: FyersTbtDepthCallbacks;
  private readonly getAuthToken?: () => string | null;
  private readonly wsCtor: WebSocketCtorLike | null;
  private readonly wsBaseUrl: string;
  private readonly channelId: string;
  private readonly connectTimeoutMs: number;
  private enabled: boolean;
  private plan: FyersTbtPlanTier;

  private ws: WsLike | null = null;
  private activeToken: string | null = null;
  private rejectedAuthToken: string | null = null;
  private fallbackPaused = false;
  private state: FyersTbtTelemetry['state'] = 'IDLE';
  private stopped = false;

  private handshakeTimer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempts = 0;
  private lastPingSentMs = 0;
  private emaLatencyMs = 0;

  private readonly activeLeasesByFyersSym = new Map<string, FyersTbtLease>();
  private readonly subscribedFyersSymbols = new Set<string>();
  private readonly booksByFyersSym = new Map<string, TbtSymbolBook>();
  private readonly rejectedForLimitInsts = new Set<string>();

  private snapshotsReceived = 0;
  private diffsReceived = 0;
  private anomaliesFilteredCount = 0;
  private fallbackCount = 0;
  private lastFallbackReason: string | null = null;
  private lastMessageAtMs = 0;

  constructor(options: {
    callbacks: FyersTbtDepthCallbacks;
    getAuthToken?: () => string | null;
    webSocketCtor?: WebSocketCtorLike | null;
    wsBaseUrl?: string;
    enabled?: boolean;
    plan?: FyersTbtPlanTier;
    channelId?: string;
    connectTimeoutMs?: number;
  }) {
    this.callbacks = options.callbacks;
    this.getAuthToken = options.getAuthToken;
    this.wsCtor =
      options.webSocketCtor !== undefined
        ? options.webSocketCtor
        : typeof (globalThis as { WebSocket?: unknown }).WebSocket === 'function'
          ? (globalThis as unknown as { WebSocket: WebSocketCtorLike }).WebSocket
          : null;
    this.wsBaseUrl = options.wsBaseUrl ?? FYERS_TBT_DEFAULT_WS_URL;
    this.enabled = Boolean(options.enabled);
    this.plan = options.plan === 'PRIME' ? 'PRIME' : 'STANDARD';
    this.channelId = options.channelId ?? '1';
    this.connectTimeoutMs = Math.max(1_000, options.connectTimeoutMs ?? 8_000);
  }

  public setConfig(config: { enabled?: boolean; plan?: FyersTbtPlanTier }): void {
    if (typeof config.enabled === 'boolean') {
      this.enabled = config.enabled;
    }
    if (config.plan === 'STANDARD' || config.plan === 'PRIME') {
      this.plan = config.plan;
    }
    if (!this.enabled) {
      this.closeSocket();
      this.state = 'IDLE';
    }
  }

  public getMaxSymbolsForPlan(): number {
    return FYERS_TBT_MAX_SYMBOLS_BY_PLAN[this.plan];
  }

  /**
   * Returns `true` only while this instrument has an active, fresh synchronized 50-level TBT book
   * (so `MarketFeedManager` knows whether to yield shallow 5-level `dp` updates to TBT).
   */
  public hasActiveSyncedBook(instrumentId: string, maxAgeMs = 12_000): boolean {
    if (!this.enabled || this.stopped || this.fallbackPaused || this.state !== 'CONNECTED') {
      return false;
    }
    const target = instrumentId.trim().toUpperCase();
    for (const book of this.booksByFyersSym.values()) {
      if (
        book.lease.instrumentId.trim().toUpperCase() === target &&
        book.synced &&
        Date.now() - book.lastReceivedAtMs <= maxAgeMs
      ) {
        return true;
      }
    }
    return false;
  }

  public getTelemetry(): FyersTbtTelemetry {
    return {
      enabled: this.enabled && !this.stopped && this.wsCtor !== null,
      plan: this.plan,
      maxSymbols: this.getMaxSymbolsForPlan(),
      state: this.state,
      activeSymbols: this.activeLeasesByFyersSym.size,
      snapshotsReceived: this.snapshotsReceived,
      diffsReceived: this.diffsReceived,
      anomaliesFilteredCount: this.anomaliesFilteredCount,
      fallbackCount: this.fallbackCount,
      lastFallbackReason: this.lastFallbackReason,
      lastMessageAtMs: this.lastMessageAtMs,
      avgLatencyMs: Math.round(this.emaLatencyMs),
    };
  }

  /**
   * Reconciles active FYERS TBT leases while strictly enforcing Standard (1-symbol) and
   * Prime (15-symbol) plan caps. Any overflow symbols automatically trigger graceful
   * `onFallbackToShallow` notifications without throwing or affecting the primary Data Socket.
   */
  public syncLeases(requestedLeases: readonly FyersTbtLease[]): {
    accepted: FyersTbtLease[];
    fellBackToShallow: FyersTbtLease[];
  } {
    const accepted: FyersTbtLease[] = [];
    const fellBackToShallow: FyersTbtLease[] = [];

    if (this.stopped || !this.enabled || !this.wsCtor) {
      for (const lease of requestedLeases) {
        fellBackToShallow.push(lease);
      }
      this.closeSocket();
      this.activeLeasesByFyersSym.clear();
      this.booksByFyersSym.clear();
      this.state = 'IDLE';
      return { accepted, fellBackToShallow };
    }

    const token = this.getAuthToken?.() ?? null;
    if (!token || !token.trim()) {
      this.closeSocket();
      this.activeLeasesByFyersSym.clear();
      this.booksByFyersSym.clear();
      this.state = 'FALLBACK_SHALLOW';
      this.triggerFallback(requestedLeases, 'FYERS TBT auth token unavailable — falling back to 5-level depth.');
      return { accepted, fellBackToShallow: Array.from(requestedLeases) };
    }

    if (this.fallbackPaused && token !== this.rejectedAuthToken) {
      this.fallbackPaused = false;
      this.rejectedAuthToken = null;
      this.lastFallbackReason = null;
      this.reconnectAttempts = 0;
    }

    if (this.fallbackPaused) {
      for (const lease of requestedLeases) {
        fellBackToShallow.push(lease);
      }
      return { accepted, fellBackToShallow };
    }

    const cap = this.getMaxSymbolsForPlan();
    const dedup = new Map<string, FyersTbtLease>();
    for (const lease of requestedLeases) {
      const fyersSym = lease.fyersSymbol.trim().toUpperCase();
      if (!fyersSym || dedup.has(fyersSym)) continue;
      if (dedup.size < cap) {
        dedup.set(fyersSym, { ...lease, fyersSymbol: fyersSym });
        accepted.push({ ...lease, fyersSymbol: fyersSym });
        this.rejectedForLimitInsts.delete(lease.instrumentId.toUpperCase());
      } else {
        fellBackToShallow.push({ ...lease, fyersSymbol: fyersSym });
        const instKey = lease.instrumentId.toUpperCase();
        if (!this.rejectedForLimitInsts.has(instKey)) {
          this.rejectedForLimitInsts.add(instKey);
          const reason = `FYERS TBT ${this.plan} plan allows max ${cap} active 50-level symbol${cap === 1 ? '' : 's'} — using 5-level dp fallback for ${lease.symbol}.`;
          this.fallbackCount += 1;
          this.lastFallbackReason = reason;
          this.callbacks.onFallbackToShallow?.(lease.instrumentId, fyersSym, reason);
        }
      }
    }

    const prevSymbols = new Set(this.activeLeasesByFyersSym.keys());
    this.activeLeasesByFyersSym.clear();
    for (const [fyersSym, lease] of dedup.entries()) {
      this.activeLeasesByFyersSym.set(fyersSym, lease);
    }
    for (const sym of this.booksByFyersSym.keys()) {
      if (!this.activeLeasesByFyersSym.has(sym)) {
        this.booksByFyersSym.delete(sym);
      }
    }

    if (this.activeLeasesByFyersSym.size === 0) {
      this.closeSocket();
      this.activeToken = null;
      this.state = 'IDLE';
      return { accepted, fellBackToShallow };
    }

    if (this.activeToken && this.activeToken !== token) {
      this.closeSocket();
      this.connect(token);
      return { accepted, fellBackToShallow };
    }

    if (!this.ws && this.state !== 'CONNECTING' && this.state !== 'RECONNECTING') {
      this.connect(token);
      return { accepted, fellBackToShallow };
    }

    if (this.state === 'CONNECTED' && this.ws?.send) {
      const removed = Array.from(prevSymbols).filter((s) => !this.activeLeasesByFyersSym.has(s));
      if (removed.length > 0) {
        for (const s of removed) this.subscribedFyersSymbols.delete(s);
        this.sendUnsubscribe(removed);
      }
      const added = Array.from(this.activeLeasesByFyersSym.keys()).filter(
        (s) => !this.subscribedFyersSymbols.has(s),
      );
      if (added.length > 0) {
        this.sendSubscribeAndResume(added);
      }
    }

    return { accepted, fellBackToShallow };
  }

  public stop(): void {
    this.stopped = true;
    this.closeSocket();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.activeLeasesByFyersSym.clear();
    this.subscribedFyersSymbols.clear();
    this.booksByFyersSym.clear();
    this.rejectedForLimitInsts.clear();
    this.activeToken = null;
    this.state = 'IDLE';
  }

  /**
   * Public ingestion entry point for decoded TBT 50-level depth packets (also directly testable).
   */
  public ingestDecodedPacket(packet: FyersTbtDepthPacket, nowMs = Date.now()): OrderBookSnapshotDTO | null {
    const rawSym = String(packet.symbol ?? packet.ticker ?? '').trim().toUpperCase();
    let lease = rawSym ? this.activeLeasesByFyersSym.get(rawSym) : undefined;
    if (!lease && this.activeLeasesByFyersSym.size === 1) {
      lease = this.activeLeasesByFyersSym.values().next().value;
    }
    if (!lease) return null;

    let book = this.booksByFyersSym.get(lease.fyersSymbol);
    if (!book) {
      book = {
        lease,
        tickSize:
          typeof lease.tickSize === 'number' && Number.isFinite(lease.tickSize) && lease.tickSize > 0
            ? lease.tickSize
            : 0.05,
        bids: new Map(),
        asks: new Map(),
        bidSlots: new Map(),
        askSlots: new Map(),
        sequenceId: 0,
        snapshotCount: 0,
        updateCount: 0,
        synced: false,
        lastUpdatedAtMs: nowMs,
        lastReceivedAtMs: nowMs,
      };
      this.booksByFyersSym.set(lease.fyersSymbol, book);
    }

    if (packet.snapshot) {
      book.bids.clear();
      book.asks.clear();
      book.bidSlots.clear();
      book.askSlots.clear();
      book.snapshotCount += 1;
      this.snapshotsReceived += 1;
    } else {
      book.updateCount += 1;
      this.diffsReceived += 1;
    }

    this.applyTbtLevels(book.bids, book.bidSlots, packet.bids ?? [], book.tickSize, packet.snapshot);
    this.applyTbtLevels(book.asks, book.askSlots, packet.asks ?? [], book.tickSize, packet.snapshot);

    book.sequenceId =
      typeof packet.sequenceId === 'number' && Number.isFinite(packet.sequenceId) && packet.sequenceId > 0
        ? Math.trunc(packet.sequenceId)
        : book.sequenceId + 1;
    book.synced = true;
    book.lastUpdatedAtMs = Math.trunc(packet.timestampMs ?? nowMs);
    book.lastReceivedAtMs = nowMs;

    const dto = this.buildSnapshotDto(book);
    this.callbacks.onOrderBookUpdate(dto);
    return dto;
  }

  private applyTbtLevels(
    targetMap: Map<number, TbtLevelState>,
    slotMap: Map<number, number>,
    levels: ReadonlyArray<FyersTbtLevelWire>,
    tickSize: number,
    isSnapshot: boolean,
  ): void {
    for (let i = 0; i < levels.length; i += 1) {
      const lv = levels[i];
      const rawQty = lv.qty ?? lv.volume ?? 0;
      const rawOrd = lv.nord ?? lv.ord;
      const slotNum =
        typeof lv.num === 'number' && Number.isInteger(lv.num) && lv.num >= 0 && lv.num < 50
          ? lv.num
          : null;

      const pIdx = quantizeTick(lv.price, tickSize);
      if (pIdx === null) {
        if (slotNum !== null && (!Number.isFinite(rawQty) || rawQty <= 0)) {
          const prevIdx = slotMap.get(slotNum);
          if (prevIdx !== undefined) {
            targetMap.delete(prevIdx);
            slotMap.delete(slotNum);
          }
        }
        if (Number.isFinite(rawQty) && rawQty > 0) {
          this.anomaliesFilteredCount += 1;
        }
        continue;
      }

      if (!Number.isFinite(rawQty) || rawQty < 0) {
        this.anomaliesFilteredCount += 1;
        continue;
      }

      if (!isSnapshot && slotNum !== null) {
        const prevIdx = slotMap.get(slotNum);
        if (prevIdx !== undefined && prevIdx !== pIdx) {
          let shared = false;
          for (const [otherSlot, otherIdx] of slotMap.entries()) {
            if (otherSlot !== slotNum && otherIdx === prevIdx) {
              shared = true;
              break;
            }
          }
          if (!shared) targetMap.delete(prevIdx);
        }
      }

      if (rawQty === 0) {
        targetMap.delete(pIdx);
        if (slotNum !== null) slotMap.delete(slotNum);
      } else {
        const orderCount =
          typeof rawOrd === 'number' && Number.isFinite(rawOrd) && rawOrd >= 0
            ? Math.trunc(rawOrd)
            : undefined;
        targetMap.set(pIdx, orderCount !== undefined ? { qty: rawQty, orderCount } : { qty: rawQty });
        if (slotNum !== null) slotMap.set(slotNum, pIdx);
      }
    }
  }

  private buildSnapshotDto(book: TbtSymbolBook): OrderBookSnapshotDTO {
    const sortedBids = Array.from(book.bids.entries())
      .sort((a, b) => b[0] - a[0])
      .slice(0, 50);
    const sortedAsks = Array.from(book.asks.entries())
      .sort((a, b) => a[0] - b[0])
      .slice(0, 50);

    let totalBidQty = 0;
    const bids: OrderBookLevelDTO[] = sortedBids.map(([pIdx, st]) => {
      totalBidQty += st.qty;
      return st.orderCount !== undefined
        ? { price: dequantizeTick(pIdx, book.tickSize), quantity: st.qty, total: totalBidQty, orderCount: st.orderCount }
        : { price: dequantizeTick(pIdx, book.tickSize), quantity: st.qty, total: totalBidQty };
    });

    let totalAskQty = 0;
    const asks: OrderBookLevelDTO[] = sortedAsks.map(([pIdx, st]) => {
      totalAskQty += st.qty;
      return st.orderCount !== undefined
        ? { price: dequantizeTick(pIdx, book.tickSize), quantity: st.qty, total: totalAskQty, orderCount: st.orderCount }
        : { price: dequantizeTick(pIdx, book.tickSize), quantity: st.qty, total: totalAskQty };
    });

    const bestBid = bids.length > 0 ? bids[0].price : null;
    const bestAsk = asks.length > 0 ? asks[0].price : null;
    const spread = bestBid !== null && bestAsk !== null ? Math.max(0, bestAsk - bestBid) : null;
    const midpoint = bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) / 2 : null;
    const spreadPct = spread !== null && midpoint && midpoint > 0 ? (spread / midpoint) * 100 : null;
    const windowMinBidIdx = sortedBids.length > 0 ? sortedBids[sortedBids.length - 1][0] : 0;
    const windowMaxAskIdx = sortedAsks.length > 0 ? sortedAsks[sortedAsks.length - 1][0] : 0;

    return {
      instrumentId: book.lease.instrumentId,
      symbol: book.lease.symbol,
      provider: 'FYERS_TBT',
      productType: book.lease.productType ?? 'STOCK',
      tickSize: book.tickSize,
      status: 'SYNCHRONIZED',
      statusReason: null,
      sequence: book.sequenceId,
      exchangeTimestampMs: book.lastUpdatedAtMs,
      updatedAtMs: book.lastUpdatedAtMs,
      requestedDepth: 50,
      supportedMaxDepth: 50,
      aggregationStep: 0,
      rawBidCount: bids.length,
      rawAskCount: asks.length,
      bestBid,
      bestAsk,
      spread,
      spreadPct,
      midpoint,
      totalBidQty,
      totalAskQty,
      bids,
      asks,
      depthCapability: 'TBT_50',
      windowMinBidIdx,
      windowMaxAskIdx,
      metrics: {
        snapshotCount: book.snapshotCount,
        updateCount: book.updateCount,
        gapResyncCount: 0,
        staleEventsCount: 0,
      },
    };
  }

  private connect(token: string): void {
    if (this.stopped || !this.wsCtor || !this.enabled || this.fallbackPaused) return;
    this.clearHandshakeTimer();
    this.activeToken = token;
    this.state = this.reconnectAttempts > 0 ? 'RECONNECTING' : 'CONNECTING';

    const sep = this.wsBaseUrl.includes('?') ? '&' : '?';
    const url = `${this.wsBaseUrl}${sep}access_token=${encodeURIComponent(token)}`;
    let ws: WsLike;
    try {
      ws = new this.wsCtor(url);
      ws.binaryType = 'arraybuffer';
    } catch (err) {
      this.pauseWithFallback(token, err instanceof Error ? err.message : 'FYERS TBT socket init failed.');
      return;
    }

    this.subscribedFyersSymbols.clear();
    this.ws = ws;
    this.handshakeTimer = setTimeout(() => {
      this.handshakeTimer = null;
      if (this.ws !== ws || this.stopped) return;
      this.closeSocket();
      this.scheduleReconnect();
    }, this.connectTimeoutMs);
    if (typeof (this.handshakeTimer as { unref?: () => void }).unref === 'function') {
      (this.handshakeTimer as { unref: () => void }).unref();
    }

    ws.onopen = () => {
      if (this.ws !== ws || this.stopped) return;
      this.clearHandshakeTimer();
      this.state = 'CONNECTED';
      this.reconnectAttempts = 0;
      this.lastMessageAtMs = Date.now();
      const syms = Array.from(this.activeLeasesByFyersSym.keys());
      if (syms.length > 0) {
        this.sendSubscribeAndResume(syms);
      }
      this.startHeartbeat();
    };

    ws.onmessage = (ev) => {
      if (this.ws !== ws || this.stopped) return;
      const now = Date.now();
      this.lastMessageAtMs = now;
      this.handleRawMessage(ev?.data, now);
    };

    ws.onerror = () => {
      if (this.ws !== ws || this.stopped) return;
      // Let onclose handle reconnect or fallback cleanly without throwing
    };

    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.clearHandshakeTimer();
      const closeCode = Number((ev as { code?: unknown } | null)?.code ?? 0);
      const closeReason = String((ev as { reason?: unknown } | null)?.reason ?? '').trim();
      this.closeSocket();
      if (closeCode === 1008 || closeCode === 4001 || closeCode === 4003 || /auth|token|entitle|limit/i.test(closeReason)) {
        this.pauseWithFallback(token, closeReason || `FYERS TBT closed (${closeCode}) — falling back to 5-level depth.`);
        return;
      }
      if (this.stopped || !this.enabled || this.activeLeasesByFyersSym.size === 0) {
        this.state = 'IDLE';
        return;
      }
      this.scheduleReconnect();
    };
  }

  private sendSubscribeAndResume(symbols: readonly string[]): void {
    if (!this.ws?.send || symbols.length === 0) return;
    try {
      // FYERS TBT protocol: type=1 subscribe symbols to channel, then type=2 resumeChannels
      this.ws.send(
        JSON.stringify({
          type: 1,
          data: {
            subs: 1,
            symbols: Array.from(symbols),
            mode: 'depth',
            channel: this.channelId,
          },
        }),
      );
      this.ws.send(
        JSON.stringify({
          type: 2,
          data: {
            resumeChannels: [this.channelId],
            pauseChannels: [],
          },
        }),
      );
      for (const s of symbols) {
        this.subscribedFyersSymbols.add(s);
      }
    } catch {
      // Non-fatal
    }
  }

  private sendUnsubscribe(symbols: readonly string[]): void {
    if (!this.ws?.send || symbols.length === 0) return;
    try {
      this.ws.send(
        JSON.stringify({
          type: 1,
          data: {
            subs: -1,
            symbols: Array.from(symbols),
            mode: 'depth',
            channel: this.channelId,
          },
        }),
      );
    } catch {
      // Non-fatal
    }
  }

  private startHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = setInterval(() => {
      if (this.stopped || this.state !== 'CONNECTED') return;
      const now = Date.now();
      if (this.lastMessageAtMs > 0 && now - this.lastMessageAtMs > 45_000) {
        this.closeSocket();
        this.scheduleReconnect();
        return;
      }
      try {
        this.lastPingSentMs = now;
        this.ws?.send?.('ping');
      } catch {
        // Non-fatal
      }
    }, 10_000);
    if (typeof (this.heartbeatTimer as { unref?: () => void }).unref === 'function') {
      (this.heartbeatTimer as { unref: () => void }).unref();
    }
  }

  private handleRawMessage(rawData: unknown, nowMs: number): void {
    let text: string | null = null;
    if (typeof rawData === 'string') {
      const trimmed = rawData.trim();
      if (trimmed === 'pong' || trimmed === 'PONG') {
        if (this.lastPingSentMs > 0) {
          const sample = nowMs - this.lastPingSentMs;
          this.emaLatencyMs = this.emaLatencyMs === 0 ? sample : this.emaLatencyMs * 0.85 + sample * 0.15;
          this.lastPingSentMs = 0;
        }
        return;
      }
      text = trimmed;
    } else if (rawData instanceof ArrayBuffer) {
      const view = new Uint8Array(rawData);
      if (view.byteLength > 0 && view[0] === 0x7b) {
        text = new TextDecoder('utf-8').decode(view);
      }
    } else if (ArrayBuffer.isView(rawData)) {
      const view = new Uint8Array(rawData.buffer, rawData.byteOffset, rawData.byteLength);
      if (view.byteLength > 0 && view[0] === 0x7b) {
        text = new TextDecoder('utf-8').decode(view);
      }
    }

    if (!text || !text.startsWith('{')) return;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return;
    }

    const errCheck = isTbtAuthOrEntitlementError(parsed);
    if (errCheck.isError) {
      this.pauseWithFallback(this.activeToken ?? '', errCheck.reason);
      return;
    }

    const depthPayload =
      parsed.depth && typeof parsed.depth === 'object'
        ? (parsed.depth as Record<string, unknown>)
        : parsed;
    const rawBids = Array.isArray(depthPayload.bids)
      ? (depthPayload.bids as FyersTbtLevelWire[])
      : Array.isArray(depthPayload.bid)
        ? (depthPayload.bid as FyersTbtLevelWire[])
        : null;
    const rawAsks = Array.isArray(depthPayload.asks)
      ? (depthPayload.asks as FyersTbtLevelWire[])
      : Array.isArray(depthPayload.ask)
        ? (depthPayload.ask as FyersTbtLevelWire[])
        : null;
    if (!rawBids && !rawAsks) return;

    const isSnapshot =
      typeof parsed.snapshot === 'boolean'
        ? parsed.snapshot
        : typeof depthPayload.snapshot === 'boolean'
          ? depthPayload.snapshot
          : false;

    const sym = String(parsed.symbol ?? parsed.ticker ?? depthPayload.symbol ?? '').trim().toUpperCase();
    const rawTs = Number(parsed.timestampMs ?? parsed.ts ?? depthPayload.timestampMs ?? nowMs);
    const tsMs = Number.isFinite(rawTs) && rawTs > 0 ? (rawTs < 1e12 ? rawTs * 1000 : rawTs) : nowMs;
    const seq = Number(parsed.sequenceId ?? parsed.seq ?? depthPayload.seq ?? 0);

    this.ingestDecodedPacket(
      {
        symbol: sym,
        snapshot: isSnapshot,
        timestampMs: tsMs,
        sequenceId: Number.isFinite(seq) && seq > 0 ? seq : undefined,
        bids: rawBids ?? [],
        asks: rawAsks ?? [],
      },
      nowMs,
    );
  }

  private pauseWithFallback(token: string, reason: string): void {
    this.fallbackPaused = true;
    this.rejectedAuthToken = token;
    this.closeSocket();
    this.state = 'FALLBACK_SHALLOW';
    this.triggerFallback(Array.from(this.activeLeasesByFyersSym.values()), reason);
  }

  private triggerFallback(leases: readonly FyersTbtLease[], reason: string): void {
    this.fallbackCount += 1;
    this.lastFallbackReason = reason;
    for (const lease of leases) {
      this.callbacks.onFallbackToShallow?.(lease.instrumentId, lease.fyersSymbol, reason);
    }
  }

  private clearHandshakeTimer(): void {
    if (this.handshakeTimer) {
      clearTimeout(this.handshakeTimer);
      this.handshakeTimer = null;
    }
  }

  private closeSocket(): void {
    this.clearHandshakeTimer();
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    this.subscribedFyersSymbols.clear();
    const ws = this.ws;
    this.ws = null;
    if (!ws) return;
    try {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      ws.close();
    } catch {
      // Ignore
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || !this.enabled || this.fallbackPaused || this.activeLeasesByFyersSym.size === 0) return;
    const token = this.getAuthToken?.();
    if (!token) {
      this.state = 'FALLBACK_SHALLOW';
      return;
    }
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.state = 'RECONNECTING';
    this.reconnectAttempts += 1;
    const delayMs = Math.min(15_000, 1_500 * Math.pow(2, Math.min(4, this.reconnectAttempts - 1)));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      const freshToken = this.getAuthToken?.();
      if (!this.stopped && this.enabled && !this.fallbackPaused && freshToken && this.activeLeasesByFyersSym.size > 0) {
        this.connect(freshToken);
      } else {
        this.state = 'IDLE';
      }
    }, delayMs);
    if (typeof (this.reconnectTimer as { unref?: () => void }).unref === 'function') {
      (this.reconnectTimer as { unref: () => void }).unref();
    }
  }
}
