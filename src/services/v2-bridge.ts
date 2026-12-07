/**
 * Singleton integration bridge between Insiderview React/Zustand UI (`src/`)
 * and `platform_v2/frontend/src` (`InsiderviewV2Client`), gated by `VITE_USE_PLATFORM_V2`.
 */

import {
  CanonicalUtcCandle,
  FeedStatusBadgeState,
  InsiderviewV2Client,
  RightPanelAdapter,
  RightPanelViewModel,
  TradingOrder,
  TradingPosition,
  UtcClockSync,
} from '@v2/index';
import type { BackendStatus, CanonicalCandle, Instrument, PaperOrder, PaperPosition } from '../types/market';
import type { UnifiedAlertEvent } from '../types/scanner';

export interface V2ConnectionEndpoints {
  apiBaseUrl: string;
  authToken?: string | null;
  onUnauthorized?: () => void;
}

const WEB_TOKEN_STORAGE_KEY = 'insiderview_v2_web_token';
let inMemoryWebToken = '';

export function getStoredWebAccessToken(): string {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const val = window.sessionStorage.getItem(WEB_TOKEN_STORAGE_KEY);
      if (val && val.trim()) return val.trim();
    }
  } catch {
    // Ignore storage restriction
  }
  return inMemoryWebToken;
}

export function setStoredWebAccessToken(token: string | null): void {
  const clean = (token ?? '').trim();
  inMemoryWebToken = clean;
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      if (clean) {
        window.sessionStorage.setItem(WEB_TOKEN_STORAGE_KEY, clean);
      } else {
        window.sessionStorage.removeItem(WEB_TOKEN_STORAGE_KEY);
      }
    }
  } catch {
    // Ignore storage restriction
  }
}

export function resolveWebBrowserV2Endpoints(
  loc?: { origin?: string; protocol?: string; host?: string } | null,
): V2ConnectionEndpoints {
  const target =
    loc ??
    (typeof window !== 'undefined' && window.location
      ? {
          origin: window.location.origin,
          protocol: window.location.protocol,
          host: window.location.host,
        }
      : null);
  const origin =
    target?.origin && target.origin !== 'null'
      ? target.origin.replace(/\/+$/, '')
      : 'http://127.0.0.1:8000';
  return {
    apiBaseUrl: origin,
  };
}

export async function fetchWebV2HealthAndCatalog(
  apiBaseUrl: string,
  authToken?: string | null,
): Promise<{
  backendStatus: BackendStatus;
  authRequired: boolean;
  unauthorized: boolean;
  instruments: Instrument[];
}> {
  const cleanBase = apiBaseUrl.replace(/\/+$/, '');
  const hResp = await fetch(`${cleanBase}/api/v2/health`);
  if (!hResp.ok) {
    throw new Error(`HTTP ${hResp.status} on /api/v2/health`);
  }
  const healthBody = (await hResp.json()) as {
    status?: string;
    auth_required?: boolean;
    database_path?: string;
    active_subscriptions?: number;
  };
  const authRequired = Boolean(healthBody.auth_required);
  const token = (authToken ?? '').trim();
  if (authRequired && !token) {
    return {
      backendStatus: {
        state: healthBody.status === 'ok' ? 'CONNECTED' : 'ERROR',
        port: null,
        uptimeSeconds: null,
        database: {
          connected: healthBody.status === 'ok',
          path: healthBody.database_path ?? 'platform_v2.db',
          journalMode: 'wal',
          foreignKeys: true,
          schemaVersion: 'v2',
          instrumentCount: Number(healthBody.active_subscriptions ?? 0),
        },
        lastCheckedAt: new Date().toISOString(),
        errorMessage: null,
      },
      authRequired: true,
      unauthorized: true,
      instruments: [],
    };
  }

  const headers: Record<string, string> = {};
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const instResp = await fetch(`${cleanBase}/api/v2/instruments`, { headers });
  if (instResp.status === 401) {
    return {
      backendStatus: {
        state: healthBody.status === 'ok' ? 'CONNECTED' : 'ERROR',
        port: null,
        uptimeSeconds: null,
        database: null,
        lastCheckedAt: new Date().toISOString(),
        errorMessage: null,
      },
      authRequired: true,
      unauthorized: true,
      instruments: [],
    };
  }
  let instruments: Instrument[] = [];
  if (instResp.ok) {
    const instBody = (await instResp.json()) as {
      instruments?: Array<{
        canonical_instrument_id: string;
        symbol: string;
        name: string;
        broker: string;
        is_active: boolean;
        metadata?: {
          asset_class?: string;
          base_currency?: string;
          quote_currency?: string;
          pip_size?: number;
          price_precision?: number;
        };
      }>;
    };
    instruments = (instBody.instruments ?? []).map((item) => {
      const ac = item.metadata?.asset_class === 'CRYPTO' ? 'CRYPTO' : 'FOREX';
      return {
        id: item.canonical_instrument_id,
        symbol: item.symbol,
        displayName: item.name || item.canonical_instrument_id,
        assetCategory: ac,
        baseCurrency: item.metadata?.base_currency ?? item.symbol,
        quoteCurrency: item.metadata?.quote_currency ?? 'USD',
        dataProvider: item.broker,
        productType: ac === 'FOREX' ? 'FOREX' : 'SPOT',
        providerSymbol: item.symbol,
        providerPair: item.canonical_instrument_id,
        marginCurrency: null,
        pipSize: item.metadata?.pip_size ?? 0.0001,
        pricePrecision: item.metadata?.price_precision ?? 5,
        quantityPrecision: 2,
        isActive: item.is_active,
        feedStatus: 'LIVE',
      };
    });
  }

  return {
    backendStatus: {
      state: healthBody.status === 'ok' ? 'CONNECTED' : 'ERROR',
      port: null,
      uptimeSeconds: null,
      database: {
        connected: healthBody.status === 'ok',
        path: healthBody.database_path ?? 'platform_v2.db',
        journalMode: 'wal',
        foreignKeys: true,
        schemaVersion: 'v2',
        instrumentCount: instruments.length || Number(healthBody.active_subscriptions ?? 0),
      },
      lastCheckedAt: new Date().toISOString(),
      errorMessage: null,
    },
    authRequired,
    unauthorized: false,
    instruments,
  };
}

export type V2StoreCallbacks = {
  onStatusBadge?: (badge: FeedStatusBadgeState) => void;
  onRightPanelChanged?: (viewModel: RightPanelViewModel) => void;
  onCandleUpdate?: (candles: CanonicalCandle[]) => void;
  onOrderUpdate?: (order: PaperOrder) => void;
  onPositionUpdate?: (position: PaperPosition) => void;
  onAlertTriggered?: (alert: UnifiedAlertEvent) => void;
};

/**
 * Returns `true` when `VITE_USE_PLATFORM_V2` is enabled (defaults to `true` unless set to `'false'`).
 */
export function isPlatformV2Enabled(): boolean {
  try {
    const procVal =
      typeof process !== 'undefined' && process.env
        ? process.env.VITE_USE_PLATFORM_V2
        : undefined;
    const raw =
      procVal !== undefined
        ? procVal
        : (import.meta as { env?: Record<string, unknown> }).env?.VITE_USE_PLATFORM_V2;
    if (typeof raw === 'string') {
      const clean = raw.trim().toLowerCase();
      if (clean === 'false' || clean === '0' || clean === 'no' || clean === 'off') {
        return false;
      }
      if (clean === 'true' || clean === '1' || clean === 'yes' || clean === 'on') {
        return true;
      }
    }
  } catch {
    // Fallback below if env is unavailable
  }
  return true;
}

/**
 * Normalize legacy `PROVIDER:PRODUCT:SYMBOL` (e.g. `EXNESS:FOREX:CADJPY`) or bare symbol
 * into canonical `EXCHANGE:SYMBOL` used by `platform_v2`.
 */
export function toV2CanonicalInstrumentId(
  instrumentIdOrSymbol: string,
  exchangeHint?: string | null,
): string {
  const clean = instrumentIdOrSymbol.trim().toUpperCase();
  if (!clean) return 'EXNESS:CADJPY';
  const parts = clean.split(':').filter(Boolean);
  if (parts.length >= 3) {
    return `${parts[0]}:${parts[parts.length - 1]}`;
  }
  if (parts.length === 2) {
    return `${parts[0]}:${parts[1]}`;
  }
  const exchRaw = (exchangeHint || '').trim().toUpperCase();
  const exch =
    exchRaw === 'EXNESS_API' || exchRaw === 'FOREX'
      ? 'EXNESS'
      : exchRaw === 'CRYPTO'
        ? 'BINANCE'
        : exchRaw || (clean.endsWith('USDT') || clean.endsWith('USDC') ? 'BINANCE' : 'EXNESS');
  return `${exch}:${clean}`;
}

export function toV2Timeframe(tf: string): '1m' | '5m' | '15m' | '30m' | '1H' {
  const trimmed = tf.trim();
  const lower = trimmed.toLowerCase();
  if (lower === '1m') return '1m';
  if (lower === '5m') return '5m';
  if (lower === '15m') return '15m';
  if (lower === '30m') return '30m';
  if (lower === '1h' || lower === '60m') return '1H';
  return '1m';
}

export function v2CandleToCanonical(c: CanonicalUtcCandle): CanonicalCandle {
  return {
    instrumentId: c.instrumentId,
    symbol: c.instrumentId.includes(':') ? c.instrumentId.split(':', 2)[1] : c.instrumentId,
    timeframe: c.timeframe.toLowerCase() === '1h' ? '1h' : c.timeframe,
    openTimeMs: c.bucketStartMs,
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
    volume: c.volume,
    isComplete: c.isFinal,
    source: 'ws',
    ingestedAt: new Date(c.updatedAtMs || c.bucketStartMs).toISOString(),
  };
}

export function v2OrderToPaperOrder(o: TradingOrder): PaperOrder {
  const sym = o.instrumentId.includes(':') ? o.instrumentId.split(':', 2)[1] : o.instrumentId;
  const mappedStatus: PaperOrder['status'] =
    o.status === 'FILLED'
      ? 'FILLED'
      : o.status === 'CANCELLED'
        ? 'CANCELLED'
        : o.status === 'REJECTED'
          ? 'REJECTED'
          : 'OPEN';
  return {
    id: o.orderId,
    instrumentId: o.instrumentId,
    symbol: sym,
    side: o.side,
    type: o.orderType,
    qty: o.lotSize,
    price: o.fillPrice ?? o.requestedPrice ?? 0,
    stopLoss: o.stopLoss ?? null,
    takeProfit: o.takeProfit ?? null,
    status: mappedStatus,
    createdAtMs: o.updatedAtMs,
    filledAtMs: mappedStatus === 'FILLED' ? o.updatedAtMs : null,
    fillPrice: o.fillPrice ?? null,
  };
}

export function v2PositionToPaperPosition(p: TradingPosition): PaperPosition {
  const sym = p.instrumentId.includes(':') ? p.instrumentId.split(':', 2)[1] : p.instrumentId;
  return {
    id: p.positionId,
    instrumentId: p.instrumentId,
    symbol: sym,
    side: p.side,
    qty: p.lotSize,
    entryPrice: p.entryPrice,
    entryTimeMs: p.updatedAtMs,
    currentPrice: p.currentPrice,
    stopLoss: p.stopLoss ?? null,
    takeProfit: p.takeProfit ?? null,
    unrealizedPnl: p.unrealizedPnl,
    unrealizedPnlPercent:
      p.marginRequired > 0 ? (p.unrealizedPnl / p.marginRequired) * 100 : 0,
    multiplier: p.contractSize,
  };
}

class PlatformV2BridgeManager {
  public client: InsiderviewV2Client | null = null;
  public readonly fallbackClock = new UtcClockSync();
  public readonly fallbackRightPanel = new RightPanelAdapter();

  private endpoints: V2ConnectionEndpoints | null = null;
  private callbacks: V2StoreCallbacks = {};
  private readonly candleSinks = new Set<(candles: CanonicalCandle[]) => void>();
  private detachTrading: (() => void) | null = null;
  private clockTimer: ReturnType<typeof setInterval> | null = null;

  public registerCallbacks(callbacks: V2StoreCallbacks): void {
    this.callbacks = callbacks;
  }

  public addCandleSink(sink: (candles: CanonicalCandle[]) => void): () => void {
    this.candleSinks.add(sink);
    return () => {
      this.candleSinks.delete(sink);
    };
  }

  public isActive(): boolean {
    return isPlatformV2Enabled() && Boolean(this.client?.isConnected());
  }

  public getEndpoints(): V2ConnectionEndpoints | null {
    return this.endpoints;
  }

  public getUtcClock(): UtcClockSync {
    return this.client?.utcClock ?? this.fallbackClock;
  }

  public adaptRightPanel(instrumentIdOrSymbol: string, exchangeHint?: string | null): RightPanelViewModel {
    const canonical = toV2CanonicalInstrumentId(instrumentIdOrSymbol, exchangeHint);
    const adapter = this.client?.rightPanelAdapter ?? this.fallbackRightPanel;
    return adapter.adaptForInstrument(canonical);
  }

  public async connect(endpoints: V2ConnectionEndpoints): Promise<InsiderviewV2Client> {
    if (!isPlatformV2Enabled()) {
      throw new Error('Platform v2 is disabled via VITE_USE_PLATFORM_V2=false');
    }
    if (
      this.client &&
      this.client.isConnected() &&
      this.endpoints?.apiBaseUrl === endpoints.apiBaseUrl &&
      (this.endpoints?.authToken ?? '') === (endpoints.authToken ?? '')
    ) {
      return this.client;
    }

    await this.dispose();
    this.endpoints = endpoints;

    const client = new InsiderviewV2Client({
      apiBaseUrl: endpoints.apiBaseUrl,
      authToken: endpoints.authToken,
      onUnauthorized: endpoints.onUnauthorized,
      onStatusChange: (badge) => {
        this.callbacks.onStatusBadge?.(badge);
      },
      onRightPanelChanged: (vm) => {
        this.callbacks.onRightPanelChanged?.(vm);
      },
      onCandlesRender: (utcCandles) => {
        const mapped = utcCandles.map(v2CandleToCanonical);
        this.callbacks.onCandleUpdate?.(mapped);
        for (const sink of this.candleSinks) {
          sink(mapped);
        }
      },
    });

    this.client = client;
    const panel = await client.connect({ hydrateFromServer: true });
    this.callbacks.onRightPanelChanged?.(panel);
    await this.syncServerClock();

    this.clockTimer = setInterval(() => {
      void this.syncServerClock();
    }, 30_000);

    return client;
  }

  public async syncServerClock(): Promise<void> {
    if (!this.endpoints || !this.client) return;
    try {
      const headers: Record<string, string> = {};
      if (this.endpoints.authToken) {
        headers.Authorization = `Bearer ${this.endpoints.authToken}`;
      }
      const resp = await fetch(`${this.endpoints.apiBaseUrl}/api/v2/clock`, { headers });
      if (resp.status === 401) {
        this.endpoints.onUnauthorized?.();
        return;
      }
      if (!resp.ok) return;
      const body = (await resp.json()) as { utc_ms?: number };
      if (typeof body.utc_ms === 'number' && Number.isFinite(body.utc_ms)) {
        this.client.utcClock.syncFromServerUtcMs(body.utc_ms);
      }
    } catch {
      // Offline / transient retry handled silently
    }
  }

  public async fetchCandles(params: {
    instrumentIdOrSymbol: string;
    timeframe: string;
    exchange?: string | null;
    limit?: number;
  }): Promise<CanonicalCandle[]> {
    if (!this.endpoints) return [];
    const inst = toV2CanonicalInstrumentId(params.instrumentIdOrSymbol, params.exchange);
    const tf = toV2Timeframe(params.timeframe);
    const qs = new URLSearchParams({
      instrument_id: inst,
      timeframe: tf,
      limit: String(params.limit ?? 500),
    });
    const headers: Record<string, string> = {};
    if (this.endpoints.authToken) {
      headers.Authorization = `Bearer ${this.endpoints.authToken}`;
    }
    const resp = await fetch(`${this.endpoints.apiBaseUrl}/api/v2/candles?${qs.toString()}`, { headers });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status} loading /api/v2/candles`);
    }
    const body = (await resp.json()) as { candles?: Array<Record<string, unknown>> };
    return (body.candles ?? []).map((raw) => {
      const bucketMs = Number(raw.bucket_start_ms);
      const updatedMs = Number(raw.updated_at_ms ?? bucketMs);
      const id = String(raw.instrument_id ?? inst).toUpperCase();
      return {
        instrumentId: id,
        symbol: id.includes(':') ? id.split(':', 2)[1] : id,
        timeframe: String(raw.timeframe ?? tf).toLowerCase() === '1h' ? '1h' : String(raw.timeframe ?? tf),
        openTimeMs: bucketMs,
        open: Number(raw.open),
        high: Number(raw.high),
        low: Number(raw.low),
        close: Number(raw.close),
        volume: Number(raw.volume ?? 0),
        isComplete: Boolean(raw.is_final),
        source: 'rest',
        ingestedAt: new Date(updatedMs).toISOString(),
      };
    });
  }

  public async switchChart(
    instrumentIdOrSymbol: string,
    timeframe: string,
    exchange?: string | null,
  ): Promise<RightPanelViewModel | null> {
    if (!this.client || !this.client.isConnected()) return null;
    const inst = toV2CanonicalInstrumentId(instrumentIdOrSymbol, exchange);
    const tf = toV2Timeframe(timeframe);
    const vm = await this.client.switchTab({
      tab_id: `tab-${inst}`,
      instrument_id: inst,
      timeframe: tf,
      chart_type: 'candles',
      is_active: true,
    });
    this.callbacks.onRightPanelChanged?.(vm);
    return vm;
  }

  public async dispose(): Promise<void> {
    if (this.clockTimer) {
      clearInterval(this.clockTimer);
      this.clockTimer = null;
    }
    this.detachTrading?.();
    this.detachTrading = null;
    if (this.client) {
      await this.client.dispose({ flushWorkspace: true });
      this.client = null;
    }
    this.endpoints = null;
  }
}

export const v2Bridge = new PlatformV2BridgeManager();
