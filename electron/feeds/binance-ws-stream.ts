/**
 * Native Push WebSocket Tick + Kline + L2 Depth Engine (`BinanceWsStreamEngine`).
 *
 * Uses Node 22 / Electron 35 built-in `WebSocket` (zero extra npm dependencies) to deliver
 * sub-50ms push updates for Binance Spot & USD-M Futures:
 *  - `@aggTrade`  -> exact exchange executed ticks (`m` maker flag -> BUY/SELL aggressor)
 *  - `@kline_*`   -> live OHLCV updates with taker buy volume (`V`)
 *  - `@depth@100ms` -> sequence-ID (`U`/`u`/`pu`) validated local L2 order book with auto-resync on gaps
 *
 * Designed as a seamless upgrade to `MarketFeedManager`: REST polling automatically yields
 * to healthy push WS streams and immediately steps in as gap-heal fallback on disconnect.
 */

import type { StoredCandle, TimeSalesTick } from '../storage/types';
import type { OrderBookLevelDTO, OrderBookSnapshotDTO } from './types';

export interface WsLike {
  readonly readyState: number;
  binaryType?: string;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  close(code?: number, reason?: string): void;
  send?(data: string): void;
}

export type WebSocketCtorLike = new (url: string) => WsLike;

export interface WsLeaseSpec {
  instrumentId: string;
  symbol: string;
  productType: 'SPOT' | 'FUTURES';
  timeframe: string;
  includeTrades: boolean;
  includeOrderBook: boolean;
}

export interface BinanceWsStreamCallbacks {
  onCandleUpdate: (candle: StoredCandle, isClosed: boolean) => void;
  onTradeUpdate: (tick: TimeSalesTick) => void;
  onOrderBookUpdate: (snapshot: OrderBookSnapshotDTO) => void;
  onOrderBookResyncNeeded: (instrumentId: string, symbol: string) => void;
  onReconnectGapHeal?: (productType: 'SPOT' | 'FUTURES') => void;
}

export interface BinanceWsTelemetry {
  enabled: boolean;
  spotState: 'IDLE' | 'CONNECTING' | 'CONNECTED' | 'RECONNECTING';
  futuresState: 'IDLE' | 'CONNECTING' | 'CONNECTED' | 'RECONNECTING';
  activeStreams: number;
  ticksReceived: number;
  ticksPerSec: number;
  candlesReceived: number;
  depthUpdatesReceived: number;
  sequenceGapsDetected: number;
  reconnectCount: number;
  avgLatencyMs: number;
  lastMessageAtMs: number;
}

/**
 * Zero-allocation O(1) rolling 5-second tick/event rate meter for live feed telemetry.
 */
export class RollingTickRateMeter {
  private readonly bucketsSec = new Int32Array(5);
  private readonly bucketsCount = new Uint32Array(5);

  public record(nowMs = Date.now(), count = 1): void {
    const sec = Math.floor(nowMs / 1000);
    const slot = ((sec % 5) + 5) % 5;
    if (this.bucketsSec[slot] !== sec) {
      this.bucketsSec[slot] = sec;
      this.bucketsCount[slot] = count;
    } else {
      this.bucketsCount[slot] += count;
    }
  }

  public getRatePerSec(nowMs = Date.now()): number {
    const nowSec = Math.floor(nowMs / 1000);
    let total = 0;
    let activeWindow = 0;
    for (let i = 0; i < 5; i += 1) {
      const age = nowSec - this.bucketsSec[i];
      if (this.bucketsSec[i] > 0 && age >= 0 && age < 5) {
        total += this.bucketsCount[i];
        if (age + 1 > activeWindow) activeWindow = age + 1;
      }
    }
    if (total === 0) return 0;
    const denom = Math.max(1, Math.min(5, activeWindow));
    return Number((total / denom).toFixed(1));
  }

  public reset(): void {
    this.bucketsSec.fill(0);
    this.bucketsCount.fill(0);
  }
}

const BINANCE_NATIVE_KLINE_MAP: Record<string, string> = {
  '1s': '1s',
  '1m': '1m',
  '3m': '3m',
  '5m': '5m',
  '15m': '15m',
  '30m': '30m',
  '1h': '1h',
  '2h': '2h',
  '4h': '4h',
  '6h': '6h',
  '8h': '8h',
  '12h': '12h',
  '1D': '1d',
  '1d': '1d',
  '3D': '3d',
  '1W': '1w',
  '1w': '1w',
  '1M': '1M',
};

export function isBinanceWsNativeTimeframe(
  timeframe: string,
  productType: 'SPOT' | 'FUTURES' = 'SPOT',
): boolean {
  const tf = timeframe.trim();
  if (tf === '1s' && productType === 'FUTURES') return false;
  return Boolean(BINANCE_NATIVE_KLINE_MAP[tf]);
}

/**
 * Sequence-ID validated local L2 OrderBook state machine (Binance Spot & Futures protocol).
 */
export class L2SequenceBook {
  public readonly instrumentId: string;
  public readonly symbol: string;
  public readonly productType: 'SPOT' | 'FUTURES';
  public readonly provider: 'BINANCE_SPOT' | 'BINANCE_FUTURES';
  private readonly bids = new Map<number, number>();
  private readonly asks = new Map<number, number>();
  private lastUpdateId = 0;
  private lastExchangeTimestampMs: number | null = null;
  private tickSize = 0.01;
  private synced = false;
  private snapshotCount = 0;
  private updateCount = 0;
  private gapResyncCount = 0;
  private staleEventsCount = 0;
  private bufferedDiffs: Array<{
    U: number;
    u: number;
    pu?: number;
    b: Array<[string, string]>;
    a: Array<[string, string]>;
    E: number;
  }> = [];

  constructor(instrumentId: string, symbol: string, productType: 'SPOT' | 'FUTURES') {
    this.instrumentId = instrumentId;
    this.symbol = symbol;
    this.productType = productType;
    this.provider = productType === 'FUTURES' ? 'BINANCE_FUTURES' : 'BINANCE_SPOT';
  }

  public isSynced(): boolean {
    return this.synced;
  }

  public getLastUpdateId(): number {
    return this.lastUpdateId;
  }

  /**
   * Seed local book from an authoritative REST snapshot (`lastUpdateId` from exchange depth API)
   * and replay any buffered WS diffs that bridge cleanly after `lastUpdateId`.
   */
  public seedSnapshot(snapshot: OrderBookSnapshotDTO, lastUpdateId: number): void {
    this.bids.clear();
    this.asks.clear();
    if (Number.isFinite(snapshot.tickSize) && snapshot.tickSize > 0) {
      this.tickSize = snapshot.tickSize;
    }
    for (const lv of snapshot.bids) {
      const pIdx = this.quantizePrice(lv.price);
      if (pIdx !== null && Number.isFinite(lv.quantity) && lv.quantity > 0) {
        this.bids.set(pIdx, lv.quantity);
      }
    }
    for (const lv of snapshot.asks) {
      const pIdx = this.quantizePrice(lv.price);
      if (pIdx !== null && Number.isFinite(lv.quantity) && lv.quantity > 0) {
        this.asks.set(pIdx, lv.quantity);
      }
    }
    this.lastUpdateId = Math.max(0, Math.floor(lastUpdateId));
    this.lastExchangeTimestampMs = snapshot.exchangeTimestampMs ?? Date.now();
    this.synced = this.lastUpdateId > 0;
    if (this.synced) {
      this.snapshotCount += 1;
    }

    if (this.synced && this.bufferedDiffs.length > 0) {
      const toReplay = this.bufferedDiffs;
      this.bufferedDiffs = [];
      for (let i = 0; i < toReplay.length; i += 1) {
        const diff = toReplay[i];
        if (diff.u <= this.lastUpdateId) continue;
        const bridges =
          this.productType === 'FUTURES'
            ? diff.U <= this.lastUpdateId && diff.u >= this.lastUpdateId
            : diff.U <= this.lastUpdateId + 1 && diff.u >= this.lastUpdateId + 1;
        if (bridges || (diff.pu !== undefined && diff.pu === this.lastUpdateId)) {
          this.applyLevels(diff.b, diff.a);
          this.lastUpdateId = diff.u;
          this.lastExchangeTimestampMs = diff.E;
          this.updateCount += 1;
        } else {
          // Sequence gap encountered during replay: mark unsynced and retain remaining diffs for next resync
          this.synced = false;
          this.gapResyncCount += 1;
          this.bufferedDiffs = toReplay.slice(i);
          break;
        }
      }
    } else {
      this.bufferedDiffs = [];
    }
  }

  /**
   * Apply a Binance depth diff event.
   * Returns `'APPLIED'`, `'STALE_DROPPED'`, `'BUFFERED_AWAITING_SNAPSHOT'`, or `'SEQUENCE_GAP'`.
   */
  public applyDiff(diff: {
    U: number;
    u: number;
    pu?: number;
    b: Array<[string, string]>;
    a: Array<[string, string]>;
    E: number;
  }): 'APPLIED' | 'STALE_DROPPED' | 'BUFFERED_AWAITING_SNAPSHOT' | 'SEQUENCE_GAP' {
    if (!this.synced) {
      this.bufferedDiffs.push(diff);
      if (this.bufferedDiffs.length > 64) {
        this.bufferedDiffs.shift();
      }
      return 'BUFFERED_AWAITING_SNAPSHOT';
    }

    if (diff.u <= this.lastUpdateId) {
      this.staleEventsCount += 1;
      return 'STALE_DROPPED';
    }

    let validNext = false;
    if (this.productType === 'FUTURES') {
      if (typeof diff.pu === 'number' && Number.isFinite(diff.pu)) {
        validNext =
          diff.pu === this.lastUpdateId ||
          (diff.U <= this.lastUpdateId && diff.u >= this.lastUpdateId);
      } else {
        validNext = diff.U <= this.lastUpdateId + 1 && diff.u >= this.lastUpdateId + 1;
      }
    } else {
      validNext = diff.U <= this.lastUpdateId + 1 && diff.u >= this.lastUpdateId + 1;
    }

    if (!validNext) {
      this.synced = false;
      this.gapResyncCount += 1;
      this.bufferedDiffs = [diff];
      return 'SEQUENCE_GAP';
    }

    this.applyLevels(diff.b, diff.a);
    this.lastUpdateId = diff.u;
    this.lastExchangeTimestampMs = diff.E;
    this.updateCount += 1;
    return 'APPLIED';
  }

  private quantizePrice(price: number): number | null {
    if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(this.tickSize) || this.tickSize <= 0) {
      return null;
    }
    const idx = Math.round(price / this.tickSize);
    return Number.isSafeInteger(idx) && idx > 0 && idx <= 2_147_483_647 ? idx : null;
  }

  private dequantizePrice(priceIdx: number): number {
    const factor =
      this.tickSize >= 1 ? 1 : Math.pow(10, Math.min(8, Math.ceil(-Math.log10(this.tickSize)) + 2));
    return Math.round(priceIdx * this.tickSize * factor) / factor;
  }

  private applyLevels(b: Array<[string, string]>, a: Array<[string, string]>): void {
    for (const [pStr, qStr] of b) {
      const pIdx = this.quantizePrice(Number(pStr));
      const q = Number(qStr);
      if (pIdx === null) continue;
      if (!Number.isFinite(q) || q <= 0) {
        this.bids.delete(pIdx);
      } else {
        this.bids.set(pIdx, q);
      }
    }
    for (const [pStr, qStr] of a) {
      const pIdx = this.quantizePrice(Number(pStr));
      const q = Number(qStr);
      if (pIdx === null) continue;
      if (!Number.isFinite(q) || q <= 0) {
        this.asks.delete(pIdx);
      } else {
        this.asks.set(pIdx, q);
      }
    }
    // Bound in-memory L2 map to prevent unbounded growth in long sessions (5,000 Spot / 1,000 Futures)
    const maxLevels = this.productType === 'SPOT' ? 5_000 : 1_000;
    const pruneThreshold = maxLevels + 500;
    if (this.bids.size > pruneThreshold) {
      const sorted = Array.from(this.bids.keys()).sort((x, y) => y - x);
      for (let i = maxLevels; i < sorted.length; i += 1) this.bids.delete(sorted[i]);
    }
    if (this.asks.size > pruneThreshold) {
      const sorted = Array.from(this.asks.keys()).sort((x, y) => x - y);
      for (let i = maxLevels; i < sorted.length; i += 1) this.asks.delete(sorted[i]);
    }
  }

  public getLevelCounts(): { bids: number; asks: number } {
    return { bids: this.bids.size, asks: this.asks.size };
  }

  public toAggregatedSnapshotDTO(
    aggregationStep: number,
    maxBuckets = 300,
    timestampMs = Date.now(),
  ): OrderBookSnapshotDTO {
    const safeStep = Number.isFinite(aggregationStep) && aggregationStep > 0 ? aggregationStep : this.tickSize;
    const bidBuckets = new Map<number, number>();
    for (const [priceIdx, qty] of this.bids.entries()) {
      if (!Number.isFinite(qty) || qty <= 0) continue;
      const price = this.dequantizePrice(priceIdx);
      const bucketPrice = Number((Math.floor(price / safeStep) * safeStep).toFixed(8));
      bidBuckets.set(bucketPrice, (bidBuckets.get(bucketPrice) ?? 0) + qty);
    }
    const askBuckets = new Map<number, number>();
    for (const [priceIdx, qty] of this.asks.entries()) {
      if (!Number.isFinite(qty) || qty <= 0) continue;
      const price = this.dequantizePrice(priceIdx);
      const bucketPrice = Number((Math.ceil(price / safeStep) * safeStep).toFixed(8));
      askBuckets.set(bucketPrice, (askBuckets.get(bucketPrice) ?? 0) + qty);
    }

    const sortedBids = Array.from(bidBuckets.entries())
      .sort((a, b) => b[0] - a[0])
      .slice(0, maxBuckets);
    const sortedAsks = Array.from(askBuckets.entries())
      .sort((a, b) => a[0] - b[0])
      .slice(0, maxBuckets);

    let cumBid = 0;
    const bids: OrderBookLevelDTO[] = sortedBids.map(([price, quantity]) => {
      cumBid += quantity;
      return { price, quantity, total: cumBid };
    });
    let cumAsk = 0;
    const asks: OrderBookLevelDTO[] = sortedAsks.map(([price, quantity]) => {
      cumAsk += quantity;
      return { price, quantity, total: cumAsk };
    });

    const bestBid = bids.length > 0 ? bids[0].price : null;
    const bestAsk = asks.length > 0 ? asks[0].price : null;
    const spread = bestBid !== null && bestAsk !== null ? Math.max(0, bestAsk - bestBid) : null;
    const midpoint = bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) * 0.5 : null;
    const spreadPct = spread !== null && midpoint && midpoint > 0 ? (spread / midpoint) * 100 : null;
    const windowMinBidIdx =
      bids.length > 0 ? Math.max(1, Math.round(bids[bids.length - 1].price / safeStep)) : 0;
    const windowMaxAskIdx =
      asks.length > 0 ? Math.max(1, Math.round(asks[asks.length - 1].price / safeStep)) : 0;

    return {
      instrumentId: this.instrumentId,
      symbol: this.symbol,
      provider: this.provider,
      productType: this.productType,
      tickSize: safeStep,
      status: this.synced ? 'SYNCHRONIZED' : 'RESYNCING',
      statusReason: this.synced ? null : 'Awaiting L2 sequence resync snapshot',
      sequence: this.lastUpdateId > 0 ? this.lastUpdateId : null,
      exchangeTimestampMs: this.lastExchangeTimestampMs,
      updatedAtMs: timestampMs,
      requestedDepth: maxBuckets,
      supportedMaxDepth: this.productType === 'SPOT' ? 5_000 : 1_000,
      aggregationStep: safeStep,
      rawBidCount: this.bids.size,
      rawAskCount: this.asks.size,
      bestBid,
      bestAsk,
      spread,
      spreadPct,
      midpoint,
      totalBidQty: cumBid,
      totalAskQty: cumAsk,
      bids,
      asks,
      depthCapability: 'FULL_1000',
      windowMinBidIdx,
      windowMaxAskIdx,
      metrics: {
        snapshotCount: this.snapshotCount,
        updateCount: this.updateCount,
        gapResyncCount: this.gapResyncCount,
        staleEventsCount: this.staleEventsCount,
      },
    };
  }

  public toSnapshotDTO(depth = 50, timestampMs = Date.now()): OrderBookSnapshotDTO {
    const sortedBids = Array.from(this.bids.entries())
      .sort((a, b) => b[0] - a[0])
      .slice(0, depth);
    const sortedAsks = Array.from(this.asks.entries())
      .sort((a, b) => a[0] - b[0])
      .slice(0, depth);

    let cumBid = 0;
    const bids: OrderBookLevelDTO[] = sortedBids.map(([priceIdx, quantity]) => {
      cumBid += quantity;
      return { price: this.dequantizePrice(priceIdx), quantity, total: cumBid };
    });

    let cumAsk = 0;
    const asks: OrderBookLevelDTO[] = sortedAsks.map(([priceIdx, quantity]) => {
      cumAsk += quantity;
      return { price: this.dequantizePrice(priceIdx), quantity, total: cumAsk };
    });

    const bestBid = bids.length > 0 ? bids[0].price : null;
    const bestAsk = asks.length > 0 ? asks[0].price : null;
    const spread = bestBid !== null && bestAsk !== null ? Math.max(0, bestAsk - bestBid) : null;
    const midpoint = bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) * 0.5 : null;
    const spreadPct = spread !== null && midpoint && midpoint > 0 ? (spread / midpoint) * 100 : null;
    const windowMinBidIdx = sortedBids.length > 0 ? sortedBids[sortedBids.length - 1][0] : 0;
    const windowMaxAskIdx = sortedAsks.length > 0 ? sortedAsks[sortedAsks.length - 1][0] : 0;

    return {
      instrumentId: this.instrumentId,
      symbol: this.symbol,
      provider: this.provider,
      productType: this.productType,
      tickSize: this.tickSize,
      status: this.synced ? 'SYNCHRONIZED' : 'RESYNCING',
      statusReason: this.synced ? null : 'Awaiting L2 sequence resync snapshot',
      sequence: this.lastUpdateId > 0 ? this.lastUpdateId : null,
      exchangeTimestampMs: this.lastExchangeTimestampMs,
      updatedAtMs: timestampMs,
      requestedDepth: depth,
      supportedMaxDepth: 1000,
      aggregationStep: 0,
      rawBidCount: this.bids.size,
      rawAskCount: this.asks.size,
      bestBid,
      bestAsk,
      spread,
      spreadPct,
      midpoint,
      totalBidQty: cumBid,
      totalAskQty: cumAsk,
      bids,
      asks,
      depthCapability: 'FULL_1000',
      windowMinBidIdx,
      windowMaxAskIdx,
      metrics: {
        snapshotCount: this.snapshotCount,
        updateCount: this.updateCount,
        gapResyncCount: this.gapResyncCount,
        staleEventsCount: this.staleEventsCount,
      },
    };
  }
}

interface EndpointConnection {
  productType: 'SPOT' | 'FUTURES';
  ws: WsLike | null;
  state: 'IDLE' | 'CONNECTING' | 'CONNECTED' | 'RECONNECTING';
  streamsKey: string;
  reconnectAttempts: number;
  reconnectTimer: NodeJS.Timeout | null;
  handshakeTimer: NodeJS.Timeout | null;
  leaseSwitchTimer: NodeJS.Timeout | null;
  lastMessageAtMs: number;
  lastError: string | null;
  hadPreviousConnection: boolean;
}

const DEFAULT_BINANCE_CONNECT_TIMEOUT_MS = 15_000;
const DEFAULT_BINANCE_LEASE_DEBOUNCE_MS = 300;

function sanitizeBinanceWsError(ev: unknown): string {
  if (!ev || typeof ev !== 'object') {
    return typeof ev === 'string' && ev.trim() ? ev.trim() : 'WebSocket error';
  }
  const obj = ev as {
    message?: unknown;
    error?: { message?: unknown; statusCode?: unknown; code?: unknown } | unknown;
    statusCode?: unknown;
    status?: unknown;
    code?: unknown;
    reason?: unknown;
  };
  const errObj = obj.error && typeof obj.error === 'object' ? (obj.error as Record<string, unknown>) : null;
  const status = obj.statusCode ?? obj.status ?? errObj?.statusCode;
  const code = obj.code ?? errObj?.code;
  const rawMsg =
    (typeof obj.message === 'string' && obj.message) ||
    (errObj && typeof errObj.message === 'string' && errObj.message) ||
    (typeof obj.reason === 'string' && obj.reason) ||
    'WebSocket error';
  const prefix = [status ? `HTTP ${status}` : '', code ? String(code) : ''].filter(Boolean).join('/');
  const combined = prefix ? `${prefix}: ${rawMsg}` : rawMsg;
  return combined
    .replace(/([?&](?:access_token|token|apikey|api_key|secret|signature)=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/(Bearer\s+)[A-Za-z0-9._:-]+/gi, '$1[REDACTED]')
    .slice(0, 240);
}

export interface BinanceWsStreamEngineOptions {
  callbacks: BinanceWsStreamCallbacks;
  webSocketCtor?: WebSocketCtorLike | null;
  staleTimeoutMs?: number;
  connectTimeoutMs?: number;
  leaseSwitchDebounceMs?: number;
  spotWsBaseUrl?: string;
  futuresWsBaseUrl?: string;
}

export class BinanceWsStreamEngine {
  private readonly callbacks: BinanceWsStreamCallbacks;
  private readonly wsCtor: WebSocketCtorLike | null;
  private readonly staleTimeoutMs: number;
  private readonly connectTimeoutMs: number;
  private readonly leaseSwitchDebounceMs: number;
  private readonly spotWsBaseUrl: string;
  private readonly futuresWsBaseUrl: string;

  private readonly leases = new Map<string, WsLeaseSpec>();
  private readonly books = new Map<string, L2SequenceBook>();
  private readonly resyncCooldownMs = new Map<string, number>();
  private readonly endpoints: Record<'SPOT' | 'FUTURES', EndpointConnection>;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private stopped = false;

  private ticksReceived = 0;
  private readonly tickRateMeter = new RollingTickRateMeter();
  private candlesReceived = 0;
  private depthUpdatesReceived = 0;
  private sequenceGapsDetected = 0;
  private reconnectCount = 0;
  private emaLatencyMs = 0;
  private lastMessageAtMs = 0;
  private readonly lastInstrumentEventMs = new Map<string, number>();

  constructor(options: BinanceWsStreamEngineOptions) {
    this.callbacks = options.callbacks;
    this.wsCtor =
      options.webSocketCtor !== undefined
        ? options.webSocketCtor
        : typeof (globalThis as { WebSocket?: unknown }).WebSocket === 'function'
          ? ((globalThis as unknown as { WebSocket: WebSocketCtorLike }).WebSocket)
          : null;
    this.staleTimeoutMs = Math.max(5_000, options.staleTimeoutMs ?? 30_000);
    this.connectTimeoutMs = Math.max(1_000, options.connectTimeoutMs ?? DEFAULT_BINANCE_CONNECT_TIMEOUT_MS);
    this.leaseSwitchDebounceMs = Math.max(0, options.leaseSwitchDebounceMs ?? DEFAULT_BINANCE_LEASE_DEBOUNCE_MS);
    // Use Port-443 Binance Vision public stream first (fast & unblocked globally including India), failing over to :9443
    this.spotWsBaseUrl = options.spotWsBaseUrl ?? 'wss://data-stream.binance.vision/stream';
    // Binance USD-M Futures moved live public market streams from /stream (silent 0 msg/s) to /market/stream
    this.futuresWsBaseUrl = options.futuresWsBaseUrl ?? 'wss://fstream.binance.com/market/stream';

    this.endpoints = {
      SPOT: {
        productType: 'SPOT',
        ws: null,
        state: 'IDLE',
        streamsKey: '',
        reconnectAttempts: 0,
        reconnectTimer: null,
        handshakeTimer: null,
        leaseSwitchTimer: null,
        lastMessageAtMs: 0,
        lastError: null,
        hadPreviousConnection: false,
      },
      FUTURES: {
        productType: 'FUTURES',
        ws: null,
        state: 'IDLE',
        streamsKey: '',
        reconnectAttempts: 0,
        reconnectTimer: null,
        handshakeTimer: null,
        leaseSwitchTimer: null,
        lastMessageAtMs: 0,
        lastError: null,
        hadPreviousConnection: false,
      },
    };
  }

  public isAvailable(): boolean {
    return this.wsCtor !== null;
  }

  public isInstrumentFresh(instrumentId: string, maxAgeMs = 8_000): boolean {
    const ts = this.lastInstrumentEventMs.get(instrumentId.toUpperCase()) ?? 0;
    return ts > 0 && Date.now() - ts <= maxAgeMs;
  }

  public isOrderBookSynced(instrumentId: string): boolean {
    return this.books.get(instrumentId.toUpperCase())?.isSynced() ?? false;
  }

  public syncLeases(activeLeases: readonly WsLeaseSpec[]): void {
    if (this.stopped || !this.wsCtor) return;

    this.leases.clear();
    const activeInstruments = new Set<string>();
    const activeBookInstruments = new Set<string>();
    for (const lease of activeLeases) {
      const upperId = lease.instrumentId.toUpperCase();
      activeInstruments.add(upperId);
      const key = `${upperId}::${lease.timeframe}`;
      this.leases.set(key, lease);
      if (lease.includeOrderBook) {
        activeBookInstruments.add(upperId);
        if (!this.books.has(upperId)) {
          this.books.set(upperId, new L2SequenceBook(upperId, lease.symbol, lease.productType));
        }
      }
    }
    for (const bookId of this.books.keys()) {
      if (!activeBookInstruments.has(bookId)) {
        this.books.delete(bookId);
        this.resyncCooldownMs.delete(bookId);
      }
    }
    for (const instId of this.lastInstrumentEventMs.keys()) {
      if (!activeInstruments.has(instId)) {
        this.lastInstrumentEventMs.delete(instId);
      }
    }

    this.reconcileEndpoint('SPOT');
    this.reconcileEndpoint('FUTURES');
    this.ensureHeartbeat();
  }

  public seedOrderBookSnapshot(
    instrumentId: string,
    snapshot: OrderBookSnapshotDTO,
    lastUpdateId: number,
  ): void {
    const book = this.books.get(instrumentId.toUpperCase());
    if (!book) return;
    book.seedSnapshot(snapshot, lastUpdateId);
  }

  public getAggregatedOrderBook(
    instrumentId: string,
    aggregationStep: number,
    minRawLevelsPerSide = 250,
    maxBuckets = 300,
  ): OrderBookSnapshotDTO | null {
    const book = this.books.get(instrumentId.toUpperCase());
    if (!book || !book.isSynced()) return null;
    const counts = book.getLevelCounts();
    if (counts.bids < minRawLevelsPerSide && counts.asks < minRawLevelsPerSide) {
      return null;
    }
    return book.toAggregatedSnapshotDTO(aggregationStep, maxBuckets);
  }

  public forceReconnectAll(): void {
    if (this.stopped) return;
    for (const pt of ['SPOT', 'FUTURES'] as const) {
      const ep = this.endpoints[pt];
      if (ep.leaseSwitchTimer) {
        clearTimeout(ep.leaseSwitchTimer);
        ep.leaseSwitchTimer = null;
      }
      if (ep.reconnectTimer) {
        clearTimeout(ep.reconnectTimer);
        ep.reconnectTimer = null;
      }
      if (ep.streamsKey) {
        this.closeSocket(ep);
        ep.reconnectAttempts = 0;
        this.connectEndpoint(ep, ep.streamsKey);
      }
    }
  }

  public stop(): void {
    this.stopped = true;
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const pt of ['SPOT', 'FUTURES'] as const) {
      const ep = this.endpoints[pt];
      if (ep.leaseSwitchTimer) {
        clearTimeout(ep.leaseSwitchTimer);
        ep.leaseSwitchTimer = null;
      }
      if (ep.reconnectTimer) {
        clearTimeout(ep.reconnectTimer);
        ep.reconnectTimer = null;
      }
      this.closeSocket(ep);
      ep.state = 'IDLE';
      ep.streamsKey = '';
      ep.lastError = null;
    }
    this.leases.clear();
    this.books.clear();
    this.resyncCooldownMs.clear();
    this.lastInstrumentEventMs.clear();
  }

  public getTelemetry(): BinanceWsTelemetry {
    const activeStreams =
      (this.endpoints.SPOT.streamsKey ? this.endpoints.SPOT.streamsKey.split('/').length : 0) +
      (this.endpoints.FUTURES.streamsKey ? this.endpoints.FUTURES.streamsKey.split('/').length : 0);
    return {
      enabled: this.wsCtor !== null && !this.stopped,
      spotState: this.endpoints.SPOT.state,
      futuresState: this.endpoints.FUTURES.state,
      activeStreams,
      ticksReceived: this.ticksReceived,
      ticksPerSec: this.tickRateMeter.getRatePerSec(),
      candlesReceived: this.candlesReceived,
      depthUpdatesReceived: this.depthUpdatesReceived,
      sequenceGapsDetected: this.sequenceGapsDetected,
      reconnectCount: this.reconnectCount,
      avgLatencyMs: Math.round(this.emaLatencyMs * 10) / 10,
      lastMessageAtMs: this.lastMessageAtMs,
    };
  }

  private buildStreamsForProduct(productType: 'SPOT' | 'FUTURES'): string[] {
    const streams = new Set<string>();
    for (const lease of this.leases.values()) {
      if (lease.productType !== productType) continue;
      const symLower = lease.symbol.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
      if (!symLower) continue;

      const tfTrimmed = lease.timeframe.trim();
      const isSecondsTf = /^[1-9][0-9]*s$/.test(tfTrimmed);
      const isTickTf = /^[1-9][0-9]*T$/i.test(tfTrimmed);
      const binanceIv =
        isBinanceWsNativeTimeframe(tfTrimmed, productType)
          ? BINANCE_NATIVE_KLINE_MAP[tfTrimmed]
          : undefined;
      if (binanceIv) {
        streams.add(`${symLower}@kline_${binanceIv}`);
      }
      if (lease.includeTrades || isSecondsTf || isTickTf) {
        streams.add(`${symLower}@aggTrade`);
      }
      if (lease.includeOrderBook) {
        streams.add(`${symLower}@depth@100ms`);
      }
    }
    return Array.from(streams).sort();
  }

  private reconcileEndpoint(productType: 'SPOT' | 'FUTURES'): void {
    const ep = this.endpoints[productType];
    const nextKey = this.buildStreamsForProduct(productType).join('/');

    if (
      nextKey === ep.streamsKey &&
      (ep.state === 'CONNECTED' || ep.state === 'CONNECTING' || ep.state === 'RECONNECTING')
    ) {
      if (ep.leaseSwitchTimer) {
        clearTimeout(ep.leaseSwitchTimer);
        ep.leaseSwitchTimer = null;
      }
      return;
    }

    if (!nextKey) {
      if (ep.leaseSwitchTimer) {
        clearTimeout(ep.leaseSwitchTimer);
        ep.leaseSwitchTimer = null;
      }
      if (ep.reconnectTimer) {
        clearTimeout(ep.reconnectTimer);
        ep.reconnectTimer = null;
      }
      this.closeSocket(ep);
      ep.streamsKey = '';
      ep.state = 'IDLE';
      return;
    }

    // Initial cold connect from IDLE runs synchronously without debounce;
    // subsequent stream changes coalesce via debounce and preserve error backoff.
    if (ep.state === 'IDLE' && !ep.streamsKey && !ep.ws) {
      ep.streamsKey = nextKey;
      this.connectEndpoint(ep, nextKey);
      return;
    }

    if (ep.leaseSwitchTimer) {
      clearTimeout(ep.leaseSwitchTimer);
      ep.leaseSwitchTimer = null;
    }

    const applyLeaseSwitch = () => {
      ep.leaseSwitchTimer = null;
      if (this.stopped) return;
      const desiredKey = this.buildStreamsForProduct(productType).join('/');
      if (!desiredKey) {
        if (ep.reconnectTimer) {
          clearTimeout(ep.reconnectTimer);
          ep.reconnectTimer = null;
        }
        this.closeSocket(ep);
        ep.streamsKey = '';
        ep.state = 'IDLE';
        return;
      }
      if (desiredKey === ep.streamsKey && (ep.state === 'CONNECTED' || ep.state === 'CONNECTING')) {
        return;
      }
      ep.streamsKey = desiredKey;
      // Preserve accumulated reconnect backoff when switching leases while reconnecting
      if (ep.state === 'RECONNECTING' && ep.reconnectTimer) {
        return;
      }
      if (ep.reconnectTimer) {
        clearTimeout(ep.reconnectTimer);
        ep.reconnectTimer = null;
      }
      this.closeSocket(ep);
      this.connectEndpoint(ep, desiredKey);
    };

    if (this.leaseSwitchDebounceMs === 0) {
      applyLeaseSwitch();
      return;
    }
    ep.leaseSwitchTimer = setTimeout(applyLeaseSwitch, this.leaseSwitchDebounceMs);
    if (typeof (ep.leaseSwitchTimer as { unref?: () => void }).unref === 'function') {
      (ep.leaseSwitchTimer as { unref: () => void }).unref();
    }
  }

  private clearHandshakeTimer(ep: EndpointConnection): void {
    if (ep.handshakeTimer) {
      clearTimeout(ep.handshakeTimer);
      ep.handshakeTimer = null;
    }
  }

  private connectEndpoint(ep: EndpointConnection, streamsKey: string): void {
    if (this.stopped || !this.wsCtor || !streamsKey) return;
    this.clearHandshakeTimer(ep);
    const spotBase =
      ep.reconnectAttempts % 2 === 1 && this.spotWsBaseUrl === 'wss://data-stream.binance.vision/stream'
        ? 'wss://stream.binance.com:9443/stream'
        : this.spotWsBaseUrl;
    const base = ep.productType === 'FUTURES' ? this.futuresWsBaseUrl : spotBase;
    const url = `${base}?streams=${streamsKey}`;
    ep.state = ep.hadPreviousConnection ? 'RECONNECTING' : 'CONNECTING';

    let ws: WsLike;
    try {
      ws = new this.wsCtor(url);
    } catch (err) {
      ep.lastError = sanitizeBinanceWsError(err);
      this.scheduleReconnect(ep);
      return;
    }

    ep.ws = ws;
    ep.handshakeTimer = setTimeout(() => {
      ep.handshakeTimer = null;
      if (ep.ws !== ws || this.stopped || !ep.streamsKey) return;
      ep.lastError = `Binance ${ep.productType} WS connect handshake timed out after ${this.connectTimeoutMs}ms`;
      console.warn(`[BinanceWs:${ep.productType}] ${ep.lastError}`);
      this.closeSocket(ep);
      this.scheduleReconnect(ep);
    }, this.connectTimeoutMs);
    if (typeof (ep.handshakeTimer as { unref?: () => void }).unref === 'function') {
      (ep.handshakeTimer as { unref: () => void }).unref();
    }

    ws.onopen = () => {
      if (ep.ws !== ws || this.stopped) return;
      this.clearHandshakeTimer(ep);
      const wasReconnect = ep.hadPreviousConnection;
      ep.hadPreviousConnection = true;
      ep.state = 'CONNECTED';
      ep.reconnectAttempts = 0;
      ep.lastError = null;
      ep.lastMessageAtMs = Date.now();
      if (wasReconnect) {
        this.callbacks.onReconnectGapHeal?.(ep.productType);
      }
    };

    ws.onmessage = (ev) => {
      if (ep.ws !== ws || this.stopped) return;
      const now = Date.now();
      ep.lastMessageAtMs = now;
      this.lastMessageAtMs = now;
      this.handleRawMessage(ep.productType, ev?.data, now);
    };

    ws.onerror = (ev) => {
      if (ep.ws !== ws || this.stopped) return;
      const errMsg = sanitizeBinanceWsError(ev);
      ep.lastError = errMsg;
      console.warn(`[BinanceWs:${ep.productType}] WebSocket error: ${errMsg}`);
    };

    ws.onclose = () => {
      if (ep.ws !== ws) return;
      this.clearHandshakeTimer(ep);
      ep.ws = null;
      if (this.stopped || !ep.streamsKey) {
        ep.state = 'IDLE';
        return;
      }
      this.scheduleReconnect(ep);
    };
  }

  private scheduleReconnect(ep: EndpointConnection): void {
    if (this.stopped || !ep.streamsKey) return;
    this.clearHandshakeTimer(ep);
    if (ep.reconnectTimer) {
      clearTimeout(ep.reconnectTimer);
      ep.reconnectTimer = null;
    }
    ep.state = 'RECONNECTING';
    ep.reconnectAttempts += 1;
    this.reconnectCount += 1;
    const delayMs = Math.min(15_000, 1_000 * Math.pow(2, Math.min(4, ep.reconnectAttempts - 1)));
    ep.reconnectTimer = setTimeout(() => {
      ep.reconnectTimer = null;
      if (!this.stopped && ep.streamsKey) {
        this.connectEndpoint(ep, ep.streamsKey);
      }
    }, delayMs);
    if (typeof (ep.reconnectTimer as { unref?: () => void }).unref === 'function') {
      (ep.reconnectTimer as { unref: () => void }).unref();
    }
  }

  private closeSocket(ep: EndpointConnection): void {
    this.clearHandshakeTimer(ep);
    const ws = ep.ws;
    ep.ws = null;
    if (!ws) return;
    try {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      ws.close();
    } catch {
      // Non-fatal
    }
  }

  private ensureHeartbeat(): void {
    const hasActive = Boolean(this.endpoints.SPOT.streamsKey || this.endpoints.FUTURES.streamsKey);
    if (!hasActive) {
      if (this.heartbeatTimer) {
        clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
      }
      return;
    }
    if (this.heartbeatTimer) return;
    this.heartbeatTimer = setInterval(() => {
      const now = Date.now();
      for (const pt of ['SPOT', 'FUTURES'] as const) {
        const ep = this.endpoints[pt];
        if (
          ep.state === 'CONNECTED' &&
          ep.lastMessageAtMs > 0 &&
          now - ep.lastMessageAtMs > this.staleTimeoutMs
        ) {
          this.closeSocket(ep);
          this.scheduleReconnect(ep);
        }
      }
    }, 5_000);
    if (typeof (this.heartbeatTimer as { unref?: () => void }).unref === 'function') {
      (this.heartbeatTimer as { unref: () => void }).unref();
    }
  }

  private recordLatency(eventTimeMs: number, nowMs: number): void {
    if (!Number.isFinite(eventTimeMs) || eventTimeMs <= 0) return;
    const sample = Math.max(0, Math.min(60_000, nowMs - eventTimeMs));
    this.emaLatencyMs = this.emaLatencyMs === 0 ? sample : this.emaLatencyMs * 0.85 + sample * 0.15;
  }

  private handleRawMessage(
    productType: 'SPOT' | 'FUTURES',
    rawData: unknown,
    nowMs: number,
  ): void {
    let parsed: Record<string, unknown>;
    try {
      const str = typeof rawData === 'string' ? rawData : String(rawData ?? '');
      if (!str) return;
      parsed = JSON.parse(str) as Record<string, unknown>;
    } catch {
      return;
    }

    const data = (parsed.data && typeof parsed.data === 'object'
      ? parsed.data
      : parsed) as Record<string, unknown>;
    const eventType = String(data.e ?? '');
    const symUpper = String(data.s ?? '').toUpperCase();
    if (!eventType || !symUpper) return;

    const provider = productType === 'FUTURES' ? 'BINANCE_FUTURES' : 'BINANCE_SPOT';
    const instrumentId = `${provider}:${symUpper}`;
    this.lastInstrumentEventMs.set(instrumentId, nowMs);
    this.recordLatency(Number(data.E ?? 0), nowMs);

    if (eventType === 'aggTrade') {
      const price = Number(data.p);
      const qty = Number(data.q);
      const rawTs = Number(data.T ?? data.E);
      const ts = Number.isFinite(rawTs) && rawTs > 0 ? rawTs : nowMs;
      if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(qty) || qty <= 0) return;
      const isBuyerMaker = Boolean(data.m);
      const tick: TimeSalesTick = {
        instrumentId,
        symbol: symUpper,
        provider,
        tradeId: String(data.a ?? `${ts}`),
        timestampMs: ts,
        price,
        qty,
        quoteValue: price * qty,
        side: isBuyerMaker ? 'SELL' : 'BUY',
        isBuyerMaker,
      };
      this.ticksReceived += 1;
      this.tickRateMeter.record(nowMs);
      this.callbacks.onTradeUpdate(tick);
      return;
    }

    if (eventType === 'kline') {
      const k = data.k as Record<string, unknown> | undefined;
      if (!k || typeof k !== 'object') return;
      const openTimeMs = Number(k.t);
      const open = Number(k.o);
      const high = Number(k.h);
      const low = Number(k.l);
      const close = Number(k.c);
      const volume = Number(k.v);
      const buyVolume = Number(k.V ?? 0);
      const tradeCount = Number(k.n ?? 0);
      const isClosed = Boolean(k.x);
      const rawIv = String(k.i ?? '');
      const canonicalTf =
        rawIv === '1d' ? '1D' : rawIv === '3d' ? '3D' : rawIv === '1w' ? '1W' : rawIv;

      if (
        !Number.isFinite(openTimeMs) ||
        !Number.isFinite(open) ||
        !Number.isFinite(high) ||
        !Number.isFinite(low) ||
        !Number.isFinite(close)
      ) {
        return;
      }

      const sellVolume = Math.max(0, volume - (Number.isFinite(buyVolume) ? buyVolume : 0));
      const candle: StoredCandle = {
        instrumentId,
        symbol: symUpper,
        provider,
        productType,
        timeframe: canonicalTf,
        openTimeMs,
        open,
        high,
        low,
        close,
        volume: Number.isFinite(volume) ? volume : 0,
        buyVolume: Number.isFinite(buyVolume) ? buyVolume : 0,
        sellVolume,
        tradeCount: Number.isFinite(tradeCount) ? tradeCount : 0,
        isComplete: isClosed,
        source: 'binance_ws',
        updatedAtMs: nowMs,
      };
      this.candlesReceived += 1;
      this.callbacks.onCandleUpdate(candle, isClosed);
      return;
    }

    if (eventType === 'depthUpdate') {
      const book = this.books.get(instrumentId);
      if (!book) return;
      const U = Number(data.U);
      const u = Number(data.u);
      const pu = data.pu !== undefined ? Number(data.pu) : undefined;
      const b = Array.isArray(data.b) ? (data.b as Array<[string, string]>) : [];
      const a = Array.isArray(data.a) ? (data.a as Array<[string, string]>) : [];
      if (!Number.isFinite(U) || !Number.isFinite(u)) return;

      const status = book.applyDiff({ U, u, pu, b, a, E: Number(data.E ?? nowMs) });
      if (status === 'APPLIED') {
        this.depthUpdatesReceived += 1;
        this.callbacks.onOrderBookUpdate(book.toSnapshotDTO(500, nowMs));
      } else if (status === 'SEQUENCE_GAP' || status === 'BUFFERED_AWAITING_SNAPSHOT') {
        if (status === 'SEQUENCE_GAP') {
          this.sequenceGapsDetected += 1;
        }
        const lastReq = this.resyncCooldownMs.get(instrumentId) ?? 0;
        if (nowMs - lastReq >= 2_500) {
          this.resyncCooldownMs.set(instrumentId, nowMs);
          this.callbacks.onOrderBookResyncNeeded(instrumentId, symUpper);
        }
      }
    }
  }
}
