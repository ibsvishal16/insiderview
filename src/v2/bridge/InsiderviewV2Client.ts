/**
 * Main App Integration Bridge (`InsiderviewV2Client`):
 * Single unified facade wiring together:
 *  - UtcClockSync
 *  - RafChartRenderBuffer (60fps render pipeline)
 *  - OrderExecutionStore (idempotent FSM + risk)
 *  - BacktestClient (sandboxed strategy runner)
 *  - GeminiCopilotClient (streaming AI chart assistant)
 *  - WorkspacePersistenceStore (500ms debounced workspace/drawings/alerts)
 *  - RightPanelAdapter (asset-class UI capability routing)
 */

import { GeminiCopilotClient } from '../ai/GeminiCopilotClient';
import { BacktestClient, FetchLike } from '../backtest/BacktestClient';
import { RafChartRenderBuffer, RafScheduleHost } from '../chart/RafChartRenderBuffer';
import { UtcClockSync } from '../time/utcTimeSync';
import { OrderExecutionStore, TradingApiTransport, parseWsOrder, parseWsPosition } from '../trading/OrderExecutionStore';
import { BackfillCandlesRequest, CanonicalUtcCandle, FeedStatusBadgeState } from '../types/marketSync';
import { OrderSubmissionPayload } from '../types/trading';
import { RightPanelViewModel, WorkspaceTab } from '../types/workspace';
import { RightPanelAdapter } from '../workspace/RightPanelAdapter';
import { WorkspacePersistenceStore } from '../workspace/WorkspacePersistenceStore';

export interface InsiderviewV2ClientConfig {
  apiBaseUrl: string;
  authToken?: string | null;
  onUnauthorized?: () => void;
  fetchFn?: FetchLike;
  tradingTransport?: TradingApiTransport;
  rafHost?: RafScheduleHost;
  workspaceDebounceMs?: number;
  maxRenderFps?: number;
  nowMs?: () => number;
  onStatusChange?: (badge: FeedStatusBadgeState) => void;
  onCandlesRender?: (candles: CanonicalUtcCandle[]) => void;
  onRightPanelChanged?: (viewModel: RightPanelViewModel) => void;
}

export class InsiderviewV2Client {
  public readonly utcClock: UtcClockSync;
  public readonly renderBuffer: RafChartRenderBuffer;
  public readonly tradingStore: OrderExecutionStore;
  public readonly backtestClient: BacktestClient;
  public readonly copilotClient: GeminiCopilotClient;
  public readonly workspaceStore: WorkspacePersistenceStore;
  public readonly rightPanelAdapter: RightPanelAdapter;

  public activeRightPanel: RightPanelViewModel;
  private connected = false;
  private disposed = false;

  private readonly apiBaseUrl: string;
  private readonly fetchFn: FetchLike;
  private readonly nowMs: () => number;
  private readonly onStatusChange?: (badge: FeedStatusBadgeState) => void;
  private readonly onRightPanelChanged?: (viewModel: RightPanelViewModel) => void;

  constructor(config: InsiderviewV2ClientConfig) {
    this.apiBaseUrl = config.apiBaseUrl.replace(/\/+$/, '');
    this.nowMs = config.nowMs ?? (() => Date.now());
    const rawFetch: FetchLike =
      config.fetchFn ??
      ((input: string, init?: RequestInit) => globalThis.fetch(input, init));
    const cleanToken = config.authToken?.trim() || '';
    this.fetchFn = async (input: string, init?: RequestInit): Promise<Response> => {
      const headers = new Headers(init?.headers);
      if (cleanToken && !headers.has('Authorization')) {
        headers.set('Authorization', `Bearer ${cleanToken}`);
      }
      const resp = await rawFetch(input, { ...init, headers });
      if (resp.status === 401) {
        config.onUnauthorized?.();
      }
      return resp;
    };
    this.onStatusChange = config.onStatusChange;
    this.onRightPanelChanged = config.onRightPanelChanged;

    this.utcClock = new UtcClockSync(config.nowMs);
    this.rightPanelAdapter = new RightPanelAdapter();

    this.renderBuffer = new RafChartRenderBuffer(
      (candles) => {
        config.onCandlesRender?.(candles);
      },
      {
        maxFps: config.maxRenderFps,
        host: config.rafHost,
      },
    );

    const transport = config.tradingTransport ?? this.createDefaultTradingTransport();
    this.tradingStore = new OrderExecutionStore(transport);
    this.backtestClient = new BacktestClient({
      baseUrl: this.apiBaseUrl,
      fetchFn: this.fetchFn,
    });
    this.copilotClient = new GeminiCopilotClient({
      baseUrl: this.apiBaseUrl,
      fetchFn: this.fetchFn,
    });
    this.workspaceStore = new WorkspacePersistenceStore({
      baseUrl: this.apiBaseUrl,
      fetchFn: this.fetchFn,
      debounceMs: config.workspaceDebounceMs ?? 500,
    });

    const initialTab = this.workspaceStore.getActiveTab();
    this.activeRightPanel = this.rightPanelAdapter.adaptForInstrument(
      initialTab?.instrument_id ?? 'EXNESS:CADJPY',
    );
  }

  /**
   * Hydrate persisted workspace/alerts when backend is reachable and activate the initial chart tab + dynamic right panel.
   */
  public async connect(options?: { hydrateFromServer?: boolean }): Promise<RightPanelViewModel> {
    if (this.disposed) {
      throw new Error('InsiderviewV2Client has already been disposed');
    }

    if (options?.hydrateFromServer ?? true) {
      try {
        await this.workspaceStore.loadWorkspace();
        await this.workspaceStore.loadAlerts();
      } catch {
        // Offline / initial boot fallback keeps deterministic default layout
      }
    }

    this.connected = true;
    this.onStatusChange?.({
      status: 'LIVE REST',
      tone: 'green',
      reason: 'REST polling active',
      updatedAtMs: this.nowMs(),
    });

    const active = this.workspaceStore.getActiveTab();
    if (active) {
      await this.switchTab(active);
    }
    return this.activeRightPanel;
  }

  /**
   * Switch active chart tab or timeframe:
   * - Updates workspace state (debounced auto-save)
   * - Adapts RightPanelViewModel dynamically for asset class (FOREX vs CRYPTO/EQUITY)
   * - Best-effort loads persisted drawings & instrument metadata
   */
  public async switchTab(
    tab: WorkspaceTab,
    options?: { loadRemoteMetadataAndDrawings?: boolean },
  ): Promise<RightPanelViewModel> {
    const cleanInst = tab.instrument_id.trim().toUpperCase();
    const normalizedTab: WorkspaceTab = {
      ...tab,
      instrument_id: cleanInst,
      is_active: true,
    };

    this.workspaceStore.activateOrAddTab(normalizedTab);

    if (options?.loadRemoteMetadataAndDrawings ?? true) {
      try {
        const meta = await this.workspaceStore.fetchInstrumentMetadata(cleanInst);
        this.rightPanelAdapter.registerMetadata(meta);
      } catch {
        // Fallback deterministic asset-class inference applies cleanly
      }
      try {
        await this.workspaceStore.loadDrawings(cleanInst, normalizedTab.timeframe);
      } catch {
        // Best-effort offline tolerance
      }
    }

    this.activeRightPanel = this.rightPanelAdapter.adaptForInstrument(cleanInst);
    this.onRightPanelChanged?.(this.activeRightPanel);
    return this.activeRightPanel;
  }

  public isConnected(): boolean {
    return this.connected && !this.disposed;
  }

  /**
   * Clean teardown: flushes/cancels debounced workspace saves, aborts streaming AI,
   * and stops RAF buffer.
   */
  public async dispose(options?: { flushWorkspace?: boolean }): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.connected = false;
    this.copilotClient.cancelActiveRequest();
    this.tradingStore.dispose();
    await this.workspaceStore.dispose({ flush: options?.flushWorkspace ?? false });
    this.renderBuffer.dispose();
    this.onStatusChange?.({
      status: 'DISCONNECTED',
      tone: 'neutral',
      updatedAtMs: this.nowMs(),
    });
  }

  public async fetchBackfillCandles(req: BackfillCandlesRequest): Promise<CanonicalUtcCandle[]> {
    const startIso = new Date(req.startTimeMs).toISOString();
    const endIso = new Date(req.endTimeMs).toISOString();
    const qs = new URLSearchParams({
      instrument_id: req.instrumentId.trim().toUpperCase(),
      timeframe: req.timeframe,
      start_time: startIso,
      end_time: endIso,
      limit: '1000',
    });
    const resp = await this.fetchFn(`${this.apiBaseUrl}/api/v2/candles?${qs.toString()}`, {
      method: 'GET',
    });
    if (!resp.ok) {
      throw new Error(`Backfill request failed (${resp.status})`);
    }
    const body = (await resp.json()) as { candles: Array<Record<string, unknown>> };
    return (body.candles ?? []).map((c) => ({
      instrumentId: String(c.instrument_id ?? req.instrumentId).toUpperCase(),
      timeframe: String(c.timeframe ?? req.timeframe),
      bucketStartMs: Number(c.bucket_start_ms),
      updatedAtMs: Number(c.updated_at_ms ?? c.bucket_start_ms),
      open: Number(c.open),
      high: Number(c.high),
      low: Number(c.low),
      close: Number(c.close),
      volume: Number(c.volume ?? 0),
      tradeCount: Number(c.trade_count ?? 1),
      isFinal: Boolean(c.is_final),
      seq: typeof c.seq === 'number' ? c.seq : undefined,
    }));
  }

  private createDefaultTradingTransport(): TradingApiTransport {
    return {
      submitOrder: async (payload: OrderSubmissionPayload) => {
        const resp = await this.fetchFn(`${this.apiBaseUrl}/api/v2/orders`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const body = (await resp.json()) as {
          order: Record<string, unknown>;
          position: Record<string, unknown> | null;
          idempotent_replay?: boolean;
          error?: { message?: string };
        };
        if (!resp.ok) {
          throw new Error(body.error?.message ?? `Order rejected (${resp.status})`);
        }
        return {
          order: parseWsOrder(body.order),
          position: body.position ? parseWsPosition(body.position) : null,
          idempotentReplay: Boolean(body.idempotent_replay),
        };
      },
      cancelOrder: async (orderId: string) => {
        const resp = await this.fetchFn(
          `${this.apiBaseUrl}/api/v2/orders/${encodeURIComponent(orderId)}`,
          { method: 'DELETE' },
        );
        const body = (await resp.json()) as {
          order: Record<string, unknown>;
          error?: { message?: string };
        };
        if (!resp.ok) {
          throw new Error(body.error?.message ?? `Cancel failed (${resp.status})`);
        }
        return parseWsOrder(body.order);
      },
    };
  }
}
