/**
 * Market Data Feed Orchestrator (`MarketFeedManager`) â€” Zero-Server, Zero-WebSocket.
 *
 * Bridges pluggable TypeScript REST adapters (Binance Spot/Futures, and future FYERS / Exness / Samco)
 * directly into the 3-tier `StorageEngine`:
 *  - Tier 1 (RAM): `MarketHotCache` Ring-Buffers + Quotes
 *  - Tier 2 (OLTP): `SqliteAppStore` `instruments_catalog`
 *  - Tier 3 (OLAP): `DuckDbMarketStore` + ZSTD Parquet (Candles, Time & Sales, Auto-Detected Large Orders)
 */

import type { StorageEngine } from '../storage/storage-engine';
import type { LargeOrderEvent, StoredCandle, StoredDepthSnapshot, TimeSalesTick } from '../storage/types';
import { BinanceRestAdapter, resolveBinanceTarget } from './binance-rest-adapter';
import {
  BinanceWsStreamEngine,
  isBinanceWsNativeTimeframe,
  type WebSocketCtorLike,
  type WsLeaseSpec,
} from './binance-ws-stream';
import {
  CoinDcxWsStreamEngine,
  FyersWsStreamEngine,
  isCoinDcxWsNativeTimeframe,
  type CoinDcxWsLease,
  type FyersWsLease,
} from './multi-broker-ws-stream';
import {
  chooseAdaptiveLiveTickSize,
  LiveFootprintAssembler,
  type ActiveFootprintSpec,
} from '../orderflow/live-footprint-assembler';
import { CoinDcxRestAdapter, resolveCoinDcxTarget } from './coindcx-rest-adapter';
import {
  EXNESS_ALLOWED_INSTRUMENT_IDS,
  ExnessRestAdapter,
  resolveExnessTarget,
} from './exness-rest-adapter';
import { FyersRestAdapter, resolveFyersTarget } from './fyers-rest-adapter';
import {
  MultiVenueWideBookService,
  type WideLiquidityBookSnapshotDTO,
} from './multi-venue-wide-book';
import {
  FyersTbtDepthAdapter,
  type FyersTbtLease,
  type FyersTbtPlanTier,
  type FyersTbtTelemetry,
} from './fyers-tbt-depth-adapter';
import {
  alignForexMultiHourBucketOpenMs,
  detectForexWeekdayGap,
  getForexMultiHourBucketCloseMs,
  getForexNyTradingDayStartMs,
  getLastForexMarketActiveMs,
  isAlignedForexMultiHourOpenMs,
  isForexClosedOrHolidayAtMs,
  isForexCrypto247Symbol,
  isForexMultiHourIntervalMs,
  isForexNySeries,
  isIndianExchangeHolidayAtMs,
  sanitizeForexSeriesCandles,
} from './forex-session-utils';
import {
  alignTimeframeBucketOpenMs,
  computeTimeframeBucketCloseMs,
  expandMinuteCandlesToSeconds,
  getTimeframeDurationMs,
  resampleStoredCandles,
  resolveScheduleModeForInstrument,
} from './timeframe-utils';
import { extractLatestContiguousTail } from '../storage/continuity-watermark';
import type { LiveEventBatcher } from './live-event-batcher';
import type {
  CatalogInstrument,
  FeedProviderStatus,
  InstrumentCatalogFilter,
  MarketFeedAdapter,
  OrderBookSnapshotDTO,
} from './types';

export interface MarketFeedManagerOptions {
  storage: StorageEngine;
  adapters?: MarketFeedAdapter[];
  liveBatcher?: LiveEventBatcher | null;
  pollIntervalMs?: number;
  largeOrderThresholdUsd?: number;
  orderBookTtlMs?: number;
  enableAutoPoll?: boolean;
  /** Enable native push WebSocket streams for Binance Spot/Futures (default: true outside Vitest). */
  enableWebSocket?: boolean;
  /** Optional injectable WebSocket constructor (useful for deterministic unit tests). */
  webSocketCtor?: WebSocketCtorLike | null;
  /** Opt-in flag for FYERS 50-level TBT WebSocket depth (falls back cleanly to 5-level dp on limit/auth error). */
  enableFyersTbt?: boolean;
  /** FYERS TBT plan tier ('STANDARD' = 1 symbol max, 'PRIME' = 15 symbols max). */
  fyersTbtPlan?: FyersTbtPlanTier;
}

interface ActiveLeaseEntry {
  key: string;
  instrumentId: string;
  symbol: string;
  timeframe: string;
  owners: Set<string>;
  bookOwners: Set<string>;
  tradeOwners: Set<string>;
  includeOrderBook: boolean;
  includeTrades: boolean;
  lastPolledAtMs: number;
  lastCandleOpenMs: number;
  firstErrorAtMs: number;
  nextRetryAtMs: number;
  forceGapHeal: boolean;
  emittedReconnecting: boolean;
  lastError: string | null;
  consecutiveErrors: number;
}

interface CachedOrderBookEntry {
  snapshot: OrderBookSnapshotDTO;
  fetchedAtMs: number;
}

const IST_OFFSET_MS = 19_800_000;

export function getTimeframeMs(timeframe: string): number {
  return getTimeframeDurationMs(timeframe);
}

function hasDesktopSeriesTimeGap(
  prevMs: number,
  nextMs: number,
  timeframe: string,
  tfMs: number,
  instrumentId: string,
  symbol: string,
): boolean {
  if (!Number.isFinite(prevMs) || !Number.isFinite(nextMs) || nextMs <= prevMs || tfMs <= 0) {
    return false;
  }
  const diffMs = nextMs - prevMs;
  const tf = timeframe.trim();
  if (tf === '12M') return diffMs > 400 * 86_400_000;
  if (tf === '1M') return diffMs > 45 * 86_400_000;
  if (tf === '1W' || tf === '1w') return diffMs > 18 * 86_400_000;

  const isExness = instrumentId.startsWith('EXNESS:') && !isForexCrypto247Symbol(symbol);
  const isFyers = instrumentId.startsWith('FYERS:');

  if (isExness) {
    if (tf === '1D' || tf === '1d' || tfMs === 86_400_000) {
      return diffMs > 6 * 86_400_000;
    }
    if (diffMs <= Math.max(tfMs * 3, 4 * 3_600_000)) return false;
    const prevDow = new Date(prevMs).getUTCDay();
    const nextDow = new Date(nextMs).getUTCDay();
    const isWeekendCross =
      (prevDow === 5 && (nextDow === 0 || nextDow === 1) && diffMs <= 80 * 3_600_000) ||
      diffMs <= 34 * 3_600_000;
    return !isWeekendCross;
  }

  if (isFyers) {
    if (tf === '1D' || tf === '1d' || tfMs >= 86_400_000) {
      return diffMs > 10 * 86_400_000;
    }
    const prevIstDay = Math.floor((prevMs + IST_OFFSET_MS) / 86_400_000);
    const nextIstDay = Math.floor((nextMs + IST_OFFSET_MS) / 86_400_000);
    if (prevIstDay === nextIstDay) {
      return diffMs > Math.max(tfMs * 3, 20 * 60_000);
    }
    return diffMs > 8 * 86_400_000;
  }

  // 24/7 Crypto (Binance, CoinDCX, BTCUSD/ETHUSD)
  const isThinInr = instrumentId.toUpperCase().endsWith('INR');
  const maxMult = isThinInr && tfMs <= 300_000 ? 12 : 2.5;
  return diffMs > Math.max(tfMs * maxMult, tfMs + 60_000);
}

function detectDesktopSeriesGap(
  candles: readonly StoredCandle[],
  timeframe: string,
  tfMs: number,
  instrumentId: string,
  symbol: string,
  scanWindowBars = 120,
): { hasGap: boolean; earliestGapStartMs: number; latestGapEndMs: number; missingBarsEstimate: number } {
  if (instrumentId.startsWith('EXNESS:') && !isForexCrypto247Symbol(symbol) && tfMs < 86_400_000) {
    return detectForexWeekdayGap(candles, tfMs, symbol, scanWindowBars);
  }
  const none = { hasGap: false, earliestGapStartMs: 0, latestGapEndMs: 0, missingBarsEstimate: 0 };
  if (candles.length < 2 || tfMs <= 0) return none;
  const startIdx = Math.max(1, candles.length - scanWindowBars);
  let earliestGapStartMs = Infinity;
  let latestGapEndMs = 0;
  let missingBarsEstimate = 0;
  for (let i = startIdx; i < candles.length; i += 1) {
    const prevMs = candles[i - 1].openTimeMs;
    const nextMs = candles[i].openTimeMs;
    if (!hasDesktopSeriesTimeGap(prevMs, nextMs, timeframe, tfMs, instrumentId, symbol)) continue;
    if (prevMs < earliestGapStartMs) earliestGapStartMs = prevMs;
    if (nextMs > latestGapEndMs) latestGapEndMs = nextMs;
    missingBarsEstimate += Math.min(500, Math.max(1, Math.floor((nextMs - prevMs) / Math.max(1, tfMs)) - 1));
  }
  if (!Number.isFinite(earliestGapStartMs)) return none;
  return { hasGap: true, earliestGapStartMs, latestGapEndMs, missingBarsEstimate };
}

export class MarketFeedManager {
  private readonly storage: StorageEngine;
  private readonly adapters: MarketFeedAdapter[];
  private readonly liveBatcher: LiveEventBatcher | null;
  private readonly pollIntervalMs: number;
  private readonly largeOrderThresholdUsd: number;
  private readonly orderBookTtlMs: number;
  private readonly enableAutoPoll: boolean;

  private readonly inFlightCandleBackfills = new Map<
    string,
    { promise: Promise<StoredCandle[]>; targetBars: number }
  >();
  private readonly inFlightTradeBackfills = new Map<string, Promise<TimeSalesTick[]>>();
  private readonly backfilledRangeWatermark = new Map<
    string,
    { minRequestedStartMs: number; maxLimit: number; updatedAtMs: number }
  >();
  private readonly orderBookCache = new Map<string, CachedOrderBookEntry>();
  private readonly lastDepthCaptureAtMs = new Map<string, number>();
  private readonly activeLeases = new Map<string, ActiveLeaseEntry>();
  private readonly latestLiveCandleByLease = new Map<string, StoredCandle>();
  private readonly lastTradeTickAtMsByInstrument = new Map<string, number>();
  private readonly lastTradeWatermark = new Map<string, { maxMs: number; seenIdsAtMaxMs: Set<string> }>();
  private readonly lastExness1sBar = new Map<
    string,
    { openTimeMs: number; open: number; high: number; low: number; close: number }
  >();
  private readonly maxOrderBookCacheEntries = 64;
  private readonly maxTradeWatermarkEntries = 256;

  private readonly inFlightLeases = new Set<string>();
  private readonly inFlightBackgroundRefreshes = new Map<string, Promise<void>>();
  private readonly activeSwitchControllers = new Map<string, AbortController>();
  private inFlightHighPriorityLoads = 0;
  private lastSwitchPerf: {
    instrumentId: string;
    timeframe: string;
    path: 'SWR_CACHE' | 'CACHE_HIT' | 'COLD_NETWORK';
    cacheMs: number;
    reconcileMs: number;
    networkMs: number;
    totalMs: number;
  } | null = null;
  private readonly leasesByInstrument = new Map<string, ActiveLeaseEntry[]>();
  private readonly instrumentMetaCache = new Map<string, { pipSize: number; pricePrecision: number }>();
  private readonly wsEngine: BinanceWsStreamEngine | null;
  private readonly coinDcxWsEngine: CoinDcxWsStreamEngine | null;
  private readonly fyersWsEngine: FyersWsStreamEngine | null;
  private readonly fyersTbtAdapter: FyersTbtDepthAdapter | null;
  private readonly footprintAssembler = new LiveFootprintAssembler();
  private readonly wideBookService = new MultiVenueWideBookService();
  private pollTimer: NodeJS.Timeout | null = null;
  private totalPollsCompleted = 0;
  private totalGapHeals = 0;
  private lastRecoveredAtMs = 0;
  private catalogSyncedFromRemote = false;
  private catalogSeededOnce = false;

  constructor(options: MarketFeedManagerOptions) {
    this.storage = options.storage;
    this.adapters =
      options.adapters && options.adapters.length > 0
        ? options.adapters
        : [
            new BinanceRestAdapter(),
            new CoinDcxRestAdapter(),
            new ExnessRestAdapter(),
            new FyersRestAdapter(),
          ];
    this.liveBatcher = options.liveBatcher ?? null;
    this.pollIntervalMs = Math.max(500, options.pollIntervalMs ?? 1_000);
    this.largeOrderThresholdUsd = Math.max(1_000, options.largeOrderThresholdUsd ?? 50_000);
    this.orderBookTtlMs = Math.max(250, options.orderBookTtlMs ?? 1_000);
    this.enableAutoPoll = options.enableAutoPoll ?? true;

    const isTestEnv = Boolean(process.env.VITEST || process.env.NODE_ENV === 'test');
    const shouldEnableWs =
      options.enableWebSocket !== undefined
        ? options.enableWebSocket
        : options.webSocketCtor !== undefined
          ? options.webSocketCtor !== null
          : !isTestEnv && this.enableAutoPoll;

    this.wsEngine = shouldEnableWs
      ? new BinanceWsStreamEngine({
          webSocketCtor: options.webSocketCtor,
          callbacks: {
            onCandleUpdate: (candle, isClosed) => {
              if (!this.storage.isStarted()) return;
              this.storage.ingestCandles([candle]);
              const leaseKey = `${candle.instrumentId}::${candle.timeframe}`;
              const lease = this.activeLeases.get(leaseKey);
              if (lease) {
                lease.lastCandleOpenMs = Math.max(lease.lastCandleOpenMs, candle.openTimeMs);
                lease.lastPolledAtMs = Date.now();
                lease.consecutiveErrors = 0;
                lease.lastError = null;
              }
              this.latestLiveCandleByLease.set(leaseKey, candle);
              this.upsertHotQuote({
                instrumentId: candle.instrumentId,
                symbol: candle.symbol,
                lastPrice: candle.close,
              });
              this.liveBatcher?.pushCandleUpdate(candle, {
                completedCandle: isClosed ? candle : null,
                wasRollover: isClosed,
              });
            },
            onTradeUpdate: (tick) => {
              if (!this.storage.isStarted()) return;
              const fresh = this.filterNewTicks(tick.instrumentId, [tick]);
              if (fresh.length === 0) return;
              this.storage.ingestTimeSales(fresh, {
                autoDetectLargeOrderThreshold: this.largeOrderThresholdUsd,
              });
              this.upsertHotQuote({
                instrumentId: tick.instrumentId,
                symbol: tick.symbol,
                lastPrice: tick.price,
              });
              this.emitTicksToBatcher(fresh, 'binance_ws');
            },
            onOrderBookUpdate: (snapshot) => {
              this.captureDepthSnapshot(snapshot);
              const fetchedAtMs = Date.now();
              this.putOrderBookCache(`${snapshot.instrumentId}::50::0`, {
                snapshot,
                fetchedAtMs,
              });
              this.putOrderBookCache(`${snapshot.instrumentId}::500::0`, {
                snapshot,
                fetchedAtMs,
              });
              if (snapshot.bestBid !== null || snapshot.bestAsk !== null) {
                this.upsertHotQuote({
                  instrumentId: snapshot.instrumentId,
                  symbol: snapshot.symbol,
                  lastPrice: snapshot.midpoint ?? snapshot.bestBid ?? snapshot.bestAsk ?? 0,
                  bid: snapshot.bestBid ?? undefined,
                  ask: snapshot.bestAsk ?? undefined,
                });
              }
              this.liveBatcher?.pushOrderBookUpdate(snapshot);
            },
            onOrderBookResyncNeeded: (instrumentId, symbol) => {
              void this.getOrderBook({
                instrumentId,
                symbol,
                depth: 500,
                forceRefresh: true,
              }).catch(() => {});
            },
            onReconnectGapHeal: (productType) => {
              const prefix = productType === 'FUTURES' ? 'BINANCE_FUTURES:' : 'BINANCE_SPOT:';
              let touched = false;
              for (const entry of this.activeLeases.values()) {
                if (entry.instrumentId.startsWith(prefix)) {
                  entry.forceGapHeal = true;
                  entry.nextRetryAtMs = 0;
                  touched = true;
                }
              }
              if (touched) {
                void this.pollActiveSubscriptions({ force: true }).catch(() => {});
              }
            },
          },
        })
      : null;

    this.coinDcxWsEngine = shouldEnableWs
      ? new CoinDcxWsStreamEngine({
          webSocketCtor: options.webSocketCtor,
          callbacks: {
            onCandleUpdate: (candle, isClosed) => {
              if (!this.storage.isStarted()) return;
              this.storage.ingestCandles([candle]);
              const cdxLeaseKey = `${candle.instrumentId}::${candle.timeframe}`;
              const lease = this.activeLeases.get(cdxLeaseKey);
              if (lease) {
                lease.lastCandleOpenMs = Math.max(lease.lastCandleOpenMs, candle.openTimeMs);
                lease.lastPolledAtMs = Date.now();
                lease.consecutiveErrors = 0;
                lease.lastError = null;
              }
              this.latestLiveCandleByLease.set(cdxLeaseKey, candle);
              this.upsertHotQuote({
                instrumentId: candle.instrumentId,
                symbol: candle.symbol,
                lastPrice: candle.close,
              });
              this.liveBatcher?.pushCandleUpdate(candle, {
                completedCandle: isClosed ? candle : null,
                wasRollover: isClosed,
              });
            },
            onTradeUpdate: (tick) => {
              if (!this.storage.isStarted()) return;
              const fresh = this.filterNewTicks(tick.instrumentId, [tick]);
              if (fresh.length === 0) return;
              this.storage.ingestTimeSales(fresh, {
                autoDetectLargeOrderThreshold: this.largeOrderThresholdUsd,
              });
              this.upsertHotQuote({
                instrumentId: tick.instrumentId,
                symbol: tick.symbol,
                lastPrice: tick.price,
              });
              this.emitTicksToBatcher(fresh, 'coindcx_ws');
            },
            onOrderBookUpdate: (snapshot) => {
              this.captureDepthSnapshot(snapshot);
              this.putOrderBookCache(`${snapshot.instrumentId}::50::0`, {
                snapshot,
                fetchedAtMs: Date.now(),
              });
              if (snapshot.bestBid !== null || snapshot.bestAsk !== null) {
                this.upsertHotQuote({
                  instrumentId: snapshot.instrumentId,
                  symbol: snapshot.symbol,
                  lastPrice: snapshot.midpoint ?? snapshot.bestBid ?? snapshot.bestAsk ?? 0,
                  bid: snapshot.bestBid ?? undefined,
                  ask: snapshot.bestAsk ?? undefined,
                });
              }
              this.liveBatcher?.pushOrderBookUpdate(snapshot);
            },
            onReconnectGapHeal: () => {
              let touched = false;
              for (const entry of this.activeLeases.values()) {
                if (entry.instrumentId.startsWith('COINDCX')) {
                  entry.forceGapHeal = true;
                  entry.nextRetryAtMs = 0;
                  touched = true;
                }
              }
              if (touched) {
                void this.pollActiveSubscriptions({ force: true }).catch(() => {});
              }
            },
          },
        })
      : null;

    this.fyersWsEngine = shouldEnableWs
      ? new FyersWsStreamEngine({
          webSocketCtor: options.webSocketCtor,
          getAuthToken: () => this.getFyersAdapter()?.getWsAccessToken() ?? null,
          callbacks: {
            onTradeTick: (tick, bid, ask) => {
              if (!this.storage.isStarted()) return;
              const fresh = this.filterNewTicks(tick.instrumentId, [tick]);
              if (fresh.length === 0) return;
              this.storage.ingestTimeSales(fresh, {
                autoDetectLargeOrderThreshold: this.resolveLargeOrderThreshold(tick.instrumentId, tick.provider),
              });
              this.upsertHotQuote({
                instrumentId: tick.instrumentId,
                symbol: tick.symbol,
                lastPrice: tick.price,
                bid,
                ask,
              });
              this.emitTicksToBatcher(fresh, 'fyers_ws');
            },
            onOrderBookUpdate: (snapshot) => {
              // Yield cleanly to FYERS 50-level TBT when TBT has a live synchronized book for this symbol
              if (this.fyersTbtAdapter?.hasActiveSyncedBook(snapshot.instrumentId)) {
                return;
              }
              this.captureDepthSnapshot(snapshot);
              this.putOrderBookCache(`${snapshot.instrumentId}::5::0`, {
                snapshot,
                fetchedAtMs: Date.now(),
              });
              this.putOrderBookCache(`${snapshot.instrumentId}::50::0`, {
                snapshot,
                fetchedAtMs: Date.now(),
              });
              this.liveBatcher?.pushOrderBookUpdate(snapshot);
            },
            onReconnectGapHeal: () => {
              let touched = false;
              for (const entry of this.activeLeases.values()) {
                if (entry.instrumentId.startsWith('FYERS:')) {
                  entry.forceGapHeal = true;
                  entry.nextRetryAtMs = 0;
                  touched = true;
                }
              }
              if (touched) {
                void this.pollActiveSubscriptions({ force: true }).catch(() => {});
              }
            },
          },
        })
      : null;

    this.fyersTbtAdapter =
      shouldEnableWs && options.enableFyersTbt
        ? new FyersTbtDepthAdapter({
            webSocketCtor: options.webSocketCtor,
            getAuthToken: () => this.getFyersAdapter()?.getWsAccessToken() ?? null,
            enabled: true,
            plan: options.fyersTbtPlan ?? 'STANDARD',
            callbacks: {
              onOrderBookUpdate: (snapshot) => {
                this.captureDepthSnapshot(snapshot);
                this.putOrderBookCache(`${snapshot.instrumentId}::50::0`, {
                  snapshot,
                  fetchedAtMs: Date.now(),
                });
                if (snapshot.bestBid !== null || snapshot.bestAsk !== null) {
                  this.upsertHotQuote({
                    instrumentId: snapshot.instrumentId,
                    symbol: snapshot.symbol,
                    lastPrice: snapshot.midpoint ?? snapshot.bestBid ?? snapshot.bestAsk ?? 0,
                    bid: snapshot.bestBid ?? undefined,
                    ask: snapshot.bestAsk ?? undefined,
                  });
                }
                this.liveBatcher?.pushOrderBookUpdate(snapshot);
              },
              onFallbackToShallow: (instrumentId, _fyersSymbol, reason) => {
                console.warn(`[FyersTbt] Falling back to 5-level depth for ${instrumentId}: ${reason}`);
              },
            },
          })
        : null;

    // Persist rolled-over live real-tick Footprint clusters straight into DuckDB `footprint_clusters`
    // so captured tick-by-tick price ladders survive restarts & raw tick retention expiry!
    this.footprintAssembler.setOnBarCompleted((completedCandle) => {
      if (!this.storage.isStarted() || completedCandle.levels.length === 0) return;
      void this.storage
        .upsertFootprintClusters([
          {
            instrumentId: completedCandle.instrumentId,
            symbol: completedCandle.symbol,
            provider: completedCandle.provider,
            productType: completedCandle.productType,
            timeframe: completedCandle.timeframe,
            candleOpenMs: completedCandle.candleOpenMs,
            tickSize: completedCandle.tickSize,
            totalBidVolume: completedCandle.totalBidVolume,
            totalAskVolume: completedCandle.totalAskVolume,
            totalUnclassifiedVolume: completedCandle.totalUnclassifiedVolume,
            candleDelta: completedCandle.candleDelta,
            totalVolume: completedCandle.totalVolume,
            tradeCount: completedCandle.tradeCount,
            provenance: completedCandle.provenance,
            aggressorClassification: completedCandle.aggressorClassification,
            isEstimated: false,
            updatedAtMs: completedCandle.updatedAtMs,
            levelsPacked: completedCandle.levels.map((lv) => [
              lv.priceLevel,
              lv.bidVolume,
              lv.askVolume,
              lv.unclassifiedVolume,
              lv.tradeCount,
            ]),
          },
        ])
        .catch(() => {
          // Non-fatal background cluster cache write
        });
    });

    // Register 30Hz deferred footprint drain on LiveEventBatcher so incoming ticks NEVER clone/sort on every tick
    this.liveBatcher?.setBeforeFlushHook(() => {
      const dirtyPayloads = this.footprintAssembler.drainDirtyPayloads();
      for (const upd of dirtyPayloads) {
        this.liveBatcher?.pushFootprintUpdate(upd as unknown as Record<string, unknown>);
      }
    });

    // Hook Swissquote live BBO Quote-Rule ticks from ExnessRestAdapter into tick storage + live Footprint assembler + 30 FPS candle close
    const exnessAdapter = this.getExnessAdapter();
    exnessAdapter?.setLiveSwissTickSink((tick) => {
      if (!this.storage.isStarted()) return;
      this.storage.ingestTimeSales([tick]);
      this.emitLiveFootprintForTick(tick);
      this.pushTickToActiveCandles(tick);
    });
  }

  public setFootprintSeriesTickSize(instrumentId: string, timeframe: string, tickSize: number): void {
    this.footprintAssembler.setSeriesTickSize(instrumentId, timeframe, tickSize);
  }

  public start(): void {
    this.ensureDefaultCatalogSeeded();
  }

  public getFyersAdapter(): FyersRestAdapter | null {
    for (const adapter of this.adapters) {
      if (adapter instanceof FyersRestAdapter) return adapter;
    }
    return null;
  }

  public getExnessAdapter(): ExnessRestAdapter | null {
    for (const adapter of this.adapters) {
      if (adapter instanceof ExnessRestAdapter) return adapter;
    }
    return null;
  }

  public stop(): void {
    this.stopPoller();
    this.wsEngine?.stop();
    this.coinDcxWsEngine?.stop();
    this.fyersWsEngine?.stop();
    this.fyersTbtAdapter?.stop();
    this.getExnessAdapter()?.setLiveSwissTickSink(undefined);
    this.liveBatcher?.setBeforeFlushHook(null);
    this.footprintAssembler.clear();
    this.activeLeases.clear();
    this.latestLiveCandleByLease.clear();
    this.lastTradeTickAtMsByInstrument.clear();
    this.leasesByInstrument.clear();
    this.instrumentMetaCache.clear();
    this.inFlightLeases.clear();
    this.inFlightCandleBackfills.clear();
    this.inFlightTradeBackfills.clear();
    this.backfilledRangeWatermark.clear();
    this.orderBookCache.clear();
    this.lastDepthCaptureAtMs.clear();
    this.wideBookService.resetCache();
    this.lastTradeWatermark.clear();
    this.lastExness1sBar.clear();
  }

  private getCachedInstrumentMeta(
    upperId: string,
    symbol: string,
    samplePrice: number,
  ): { pipSize: number; pricePrecision: number } {
    const cached = this.instrumentMetaCache.get(upperId);
    if (cached) return cached;
    let pipSize = samplePrice >= 1000 ? 0.5 : samplePrice >= 10 ? 0.05 : 0.0001;
    let pricePrecision = pipSize < 0.01 ? 5 : 2;
    if (this.storage.isStarted()) {
      const row = this.storage.appStore.getFastLookupInstrument(upperId, symbol);
      if (row) {
        if (row.pipSize > 0) pipSize = row.pipSize;
        if (row.pricePrecision >= 0) pricePrecision = row.pricePrecision;
      }
    }
    if (this.instrumentMetaCache.size >= 512) {
      const oldest = this.instrumentMetaCache.keys().next().value;
      if (oldest !== undefined) this.instrumentMetaCache.delete(oldest);
    }
    const meta = { pipSize, pricePrecision };
    this.instrumentMetaCache.set(upperId, meta);
    return meta;
  }

  private emitLiveFootprintForTick(tick: TimeSalesTick): void {
    if (!this.liveBatcher) return;
    const upperId = tick.instrumentId.trim().toUpperCase();
    const leases = this.leasesByInstrument.get(upperId);
    if (!leases || leases.length === 0) return;

    const meta = this.getCachedInstrumentMeta(upperId, tick.symbol, tick.price);
    const isSwissEcn = tick.provider === 'EXNESS_API' || upperId.startsWith('EXNESS:');
    const specs: ActiveFootprintSpec[] = [];
    for (let i = 0; i < leases.length; i += 1) {
      const entry = leases[i];
      const tfMs = getTimeframeMs(entry.timeframe);
      specs.push({
        timeframe: entry.timeframe,
        tickSize: chooseAdaptiveLiveTickSize(tick.price, meta.pipSize, tfMs),
        pricePrecision: meta.pricePrecision,
        provenance: isSwissEcn ? 'SWISS_ECN_TICKS' : 'LIVE_WS_TRADES',
        aggressorClassification: isSwissEcn ? 'SWISS_ECN_QUOTE_RULE' : 'EXCHANGE_MAKER_FLAG',
      });
    }
    // O(1) dirty mutation; drained once per 33ms frame via LiveEventBatcher beforeFlushHook!
    if (this.footprintAssembler.ingestTickFast(tick, specs)) {
      this.liveBatcher.scheduleDeferredFlush();
    }
  }

  private syncWsLeases(): void {
    const activeKeys = new Set<string>();
    const binanceSpecs: WsLeaseSpec[] = [];
    const coinDcxSpecs: CoinDcxWsLease[] = [];
    const fyersSpecs: FyersWsLease[] = [];
    const fyersTbtSpecs: FyersTbtLease[] = [];
    this.leasesByInstrument.clear();

    for (const entry of this.activeLeases.values()) {
      const upperId = entry.instrumentId.toUpperCase();
      activeKeys.add(`${upperId}::${entry.timeframe}`);
      let instList = this.leasesByInstrument.get(upperId);
      if (!instList) {
        instList = [];
        this.leasesByInstrument.set(upperId, instList);
      }
      instList.push(entry);

      if (entry.instrumentId.startsWith('BINANCE_SPOT:')) {
        binanceSpecs.push({
          instrumentId: entry.instrumentId,
          symbol: entry.symbol,
          productType: 'SPOT',
          timeframe: entry.timeframe,
          includeTrades: entry.includeTrades,
          includeOrderBook: entry.includeOrderBook,
        });
      } else if (entry.instrumentId.startsWith('BINANCE_FUTURES:')) {
        binanceSpecs.push({
          instrumentId: entry.instrumentId,
          symbol: entry.symbol,
          productType: 'FUTURES',
          timeframe: entry.timeframe,
          includeTrades: entry.includeTrades,
          includeOrderBook: entry.includeOrderBook,
        });
      } else if (entry.instrumentId.startsWith('COINDCX_SPOT:') || entry.instrumentId.startsWith('COINDCX_FUTURES:')) {
        const target = resolveCoinDcxTarget(entry.instrumentId);
        coinDcxSpecs.push({
          instrumentId: entry.instrumentId,
          symbol: entry.symbol,
          productType: target.productType,
          providerPair: target.pair,
          timeframe: entry.timeframe,
          includeTrades: entry.includeTrades,
          includeOrderBook: entry.includeOrderBook,
        });
      } else if (entry.instrumentId.startsWith('FYERS:')) {
        const target = resolveFyersTarget(entry.instrumentId);
        const cachedMeta = this.instrumentMetaCache.get(upperId);
        fyersSpecs.push({
          instrumentId: entry.instrumentId,
          symbol: entry.symbol,
          fyersSymbol: target.fyersSymbol,
          productType: target.productType,
          tickSize: cachedMeta?.pipSize ?? 0.05,
        });
        if (entry.includeOrderBook) {
          fyersTbtSpecs.push({
            instrumentId: entry.instrumentId,
            symbol: entry.symbol,
            fyersSymbol: target.fyersSymbol,
            productType: target.productType,
            tickSize: cachedMeta?.pipSize ?? 0.05,
          });
        }
      }
    }
    this.footprintAssembler.pruneInactive(activeKeys);
    this.wsEngine?.syncLeases(binanceSpecs);
    this.coinDcxWsEngine?.syncLeases(coinDcxSpecs);
    this.fyersWsEngine?.syncLeases(fyersSpecs);
    this.fyersTbtAdapter?.syncLeases(fyersTbtSpecs);
  }

  public getFyersTbtTelemetry(): FyersTbtTelemetry | null {
    return this.fyersTbtAdapter?.getTelemetry() ?? null;
  }

  private putOrderBookCache(key: string, entry: CachedOrderBookEntry): void {
    if (this.orderBookCache.has(key)) {
      this.orderBookCache.delete(key);
    } else if (this.orderBookCache.size >= this.maxOrderBookCacheEntries) {
      const oldestKey = this.orderBookCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.orderBookCache.delete(oldestKey);
      }
    }
    this.orderBookCache.set(key, entry);
  }

  private captureDepthSnapshot(snapshot: OrderBookSnapshotDTO): void {
    if (snapshot.status !== 'SYNCHRONIZED' || (snapshot.bids.length === 0 && snapshot.asks.length === 0)) return;
    const key = snapshot.instrumentId.trim().toUpperCase();
    const rawTs = snapshot.exchangeTimestampMs ?? snapshot.updatedAtMs;
    const captureTimeMs =
      typeof rawTs === 'number' && Number.isFinite(rawTs) && rawTs > 0 ? rawTs : Date.now();
    const lastCapture = this.lastDepthCaptureAtMs.get(key) ?? 0;
    if (Number.isFinite(lastCapture) && captureTimeMs - lastCapture < 250) return;
    this.lastDepthCaptureAtMs.delete(key);
    this.lastDepthCaptureAtMs.set(key, captureTimeMs);
    if (this.lastDepthCaptureAtMs.size > 256) {
      const oldestKey = this.lastDepthCaptureAtMs.keys().next().value;
      if (oldestKey !== undefined) this.lastDepthCaptureAtMs.delete(oldestKey);
    }
    const stored: StoredDepthSnapshot = {
      instrumentId: snapshot.instrumentId,
      symbol: snapshot.symbol,
      provider: snapshot.provider,
      productType: snapshot.productType,
      timestampMs: captureTimeMs,
      sequence: snapshot.sequence,
      tickSize: snapshot.tickSize,
      bestBid: snapshot.bestBid,
      bestAsk: snapshot.bestAsk,
      bids: snapshot.bids.map(({ price, quantity, orderCount }) =>
        orderCount !== undefined ? { price, quantity, orderCount } : { price, quantity },
      ),
      asks: snapshot.asks.map(({ price, quantity, orderCount }) =>
        orderCount !== undefined ? { price, quantity, orderCount } : { price, quantity },
      ),
      ...(snapshot.depthCapability ? { depthCapability: snapshot.depthCapability } : {}),
      ...(typeof snapshot.windowMinBidIdx === 'number' && snapshot.windowMinBidIdx > 0
        ? { windowMinBidIdx: snapshot.windowMinBidIdx }
        : {}),
      ...(typeof snapshot.windowMaxAskIdx === 'number' && snapshot.windowMaxAskIdx > 0
        ? { windowMaxAskIdx: snapshot.windowMaxAskIdx }
        : {}),
    };
    this.storage.ingestDepthSnapshot(stored);
  }

  private ensureDefaultCatalogSeeded(): void {
    if (this.catalogSeededOnce || !this.storage.isStarted()) return;
    const missingDefaults: CatalogInstrument[] = [];
    for (const adapter of this.adapters) {
      if (adapter instanceof ExnessRestAdapter) {
        this.storage.appStore.pruneProviderInstruments('EXNESS', EXNESS_ALLOWED_INSTRUMENT_IDS);
        const existingExness = this.storage.appStore.listInstruments({ provider: 'EXNESS_API' });
        const existingById = new Map(existingExness.map((i) => [i.id.toUpperCase(), i]));
        const defaults = adapter.getDefaultInstruments();
        const needsSync =
          existingById.size !== defaults.length ||
          defaults.some((d) => {
            const cur = existingById.get(d.id.toUpperCase());
            return (
              !cur ||
              Math.abs(cur.pipSize - d.pipSize) > 1e-9 ||
              cur.pricePrecision !== d.pricePrecision ||
              cur.providerPair !== d.providerPair
            );
          });
        if (needsSync) {
          missingDefaults.push(...defaults);
        }
        continue;
      }
      const existingForProvider = this.storage.appStore.listInstruments({ provider: adapter.id });
      if (existingForProvider.length === 0) {
        missingDefaults.push(...adapter.getDefaultInstruments());
      } else if (adapter instanceof CoinDcxRestAdapter) {
        adapter.hydratePairs(existingForProvider);
      } else if (adapter instanceof FyersRestAdapter) {
        adapter.hydrateCatalog(existingForProvider);
      }
    }
    if (missingDefaults.length > 0) {
      this.storage.appStore.upsertInstrumentsBatch(missingDefaults);
    }
    this.catalogSeededOnce = true;
  }

  private findAdapter(instrumentIdOrSymbol: string, productType?: string): MarketFeedAdapter | null {
    for (const adapter of this.adapters) {
      if (adapter.canHandle(instrumentIdOrSymbol, productType)) {
        return adapter;
      }
    }
    return null;
  }

  private shouldSeedHotQuoteFromCandle(instrumentId: string, candle: StoredCandle, tfMs: number): boolean {
    const existingHot = this.storage?.hotCache?.getQuote?.(instrumentId);
    if (!existingHot) return true;
    const nowMs = Date.now();
    const isLastActiveOrRecent =
      !candle.isComplete || nowMs - Math.max(candle.openTimeMs, candle.updatedAtMs) <= Math.max(tfMs * 1.5, 3_600_000);
    if (!isLastActiveOrRecent) {
      return false;
    }
    return !candle.isComplete || nowMs - existingHot.updatedAtMs > 5_000;
  }

  private upsertHotQuote(params: {
    instrumentId: string;
    symbol: string;
    lastPrice?: number;
    bid?: number;
    ask?: number;
  }): void {
    const existing = this.storage?.hotCache?.getQuote?.(params.instrumentId);
    const updatedAtMs = Date.now();
    const hasExplicitBid = typeof params.bid === 'number' && Number.isFinite(params.bid) && params.bid > 0;
    const hasExplicitAsk = typeof params.ask === 'number' && Number.isFinite(params.ask) && params.ask > 0;
    const hasValidExistingSpread =
      typeof existing?.bid === 'number' &&
      Number.isFinite(existing.bid) &&
      existing.bid > 0 &&
      typeof existing?.ask === 'number' &&
      Number.isFinite(existing.ask) &&
      existing.ask > existing.bid;
    const lastPrice = params.lastPrice ?? existing?.lastPrice ?? params.bid ?? params.ask ?? 0;

    let nextBid: number | undefined;
    let nextAsk: number | undefined;
    if (hasExplicitBid || hasExplicitAsk) {
      const candidateBid = hasExplicitBid ? params.bid : hasValidExistingSpread ? existing!.bid : undefined;
      const candidateAsk = hasExplicitAsk ? params.ask : hasValidExistingSpread ? existing!.ask : undefined;
      if (candidateBid !== undefined && candidateAsk !== undefined && candidateAsk > candidateBid) {
        nextBid = candidateBid;
        nextAsk = candidateAsk;
      }
    } else if (hasValidExistingSpread && existing && updatedAtMs - existing.updatedAtMs <= 10_000) {
      const spreadSpan = existing.ask! - existing.bid!;
      if (lastPrice <= 0 || Math.abs(lastPrice - existing.lastPrice) <= Math.max(spreadSpan * 2, existing.lastPrice * 0.0005)) {
        nextBid = existing.bid;
        nextAsk = existing.ask;
      }
    }

    this.storage?.hotCache?.setQuote?.({
      instrumentId: params.instrumentId,
      symbol: params.symbol,
      lastPrice,
      bid: nextBid,
      ask: nextAsk,
      changeAbs: existing?.changeAbs ?? 0,
      changePercent: existing?.changePercent ?? 0,
      volume24h: existing?.volume24h ?? 0,
      updatedAtMs,
    });
    if (lastPrice > 0) {
      this.liveBatcher?.pushQuoteUpdate({
        instrumentId: params.instrumentId,
        symbol: params.symbol,
        ltp: lastPrice,
        lastPrice,
        ...(nextBid !== undefined && nextAsk !== undefined ? { bid: nextBid, ask: nextAsk } : {}),
        timestampMs: updatedAtMs,
      });
      // Drive real-time sub-minute seconds bars (1s..45s) from live L1 quotes on Forex / NSE
      // whenever no trade-tape tick arrived within the last 1.5s.
      const instLeases = this.leasesByInstrument.get(params.instrumentId);
      const lastTradeMs = this.lastTradeTickAtMsByInstrument.get(params.instrumentId) ?? 0;
      if (
        instLeases &&
        updatedAtMs - lastTradeMs > 1_500 &&
        instLeases.some((l) => /^[1-9][0-9]*s$/.test(l.timeframe.trim()))
      ) {
        const providerTag = params.instrumentId.includes(':')
          ? params.instrumentId.split(':')[0]
          : 'EXNESS_API';
        this.pushTickToActiveCandles({
          instrumentId: params.instrumentId,
          symbol: params.symbol,
          provider: providerTag,
          tradeId: `q:${updatedAtMs}`,
          timestampMs: updatedAtMs,
          price: lastPrice,
          qty: 0,
          quoteValue: 0,
          side: lastPrice >= (existing?.lastPrice ?? lastPrice) ? 'BUY' : 'SELL',
          isBuyerMaker: false,
        });
      }
    }
  }

  private resolveLargeOrderThreshold(instrumentId: string, provider?: string): number {
    const upperId = (instrumentId || '').toUpperCase();
    const upperProv = (provider || '').toUpperCase();
    const isInr =
      upperProv.includes('FYERS') ||
      upperId.startsWith('FYERS:') ||
      upperId.startsWith('NSE:') ||
      upperId.startsWith('BSE:') ||
      upperId.startsWith('MCX:') ||
      upperId.endsWith('INR');
    return isInr ? Math.max(500_000, this.largeOrderThresholdUsd * 10) : this.largeOrderThresholdUsd;
  }

  private pushTickToActiveCandles(tick: TimeSalesTick): void {
    if (!this.liveBatcher || !Number.isFinite(tick.price) || tick.price <= 0) return;
    const matchingLeases = this.leasesByInstrument.get(tick.instrumentId);
    if (!matchingLeases || matchingLeases.length === 0) return;
    const tickTs = Number.isFinite(tick.timestampMs) && tick.timestampMs > 0 ? tick.timestampMs : Date.now();
    const tickQty = Number.isFinite(tick.qty) && tick.qty > 0 ? tick.qty : 0;
    for (const lease of matchingLeases) {
      const leaseKey = `${lease.instrumentId}::${lease.timeframe}`;
      const tfMs = getTimeframeDurationMs(lease.timeframe) ?? 0;
      const isSubMinuteSecondsLease = tfMs > 0 && tfMs < 60_000 && /^[1-9][0-9]*s$/.test(lease.timeframe.trim());
      const isSpotNative1s =
        lease.timeframe.trim() === '1s' && lease.instrumentId.startsWith('BINANCE_SPOT:');
      const prev = this.latestLiveCandleByLease.get(leaseKey);

      if (!prev) {
        if (!isSubMinuteSecondsLease || isSpotNative1s) continue;
        const bucketOpenMs = Math.floor(tickTs / tfMs) * tfMs;
        const freshSecCandle: StoredCandle = {
          instrumentId: lease.instrumentId,
          symbol: lease.symbol,
          provider: tick.provider,
          productType: lease.instrumentId.includes('FUTURES') ? 'FUTURES' : 'SPOT',
          timeframe: lease.timeframe,
          openTimeMs: bucketOpenMs,
          open: tick.price,
          high: tick.price,
          low: tick.price,
          close: tick.price,
          volume: tickQty,
          buyVolume: tick.side === 'BUY' ? tickQty : 0,
          sellVolume: tick.side === 'SELL' ? tickQty : 0,
          tradeCount: 1,
          isComplete: false,
          source: 'tick_seconds_builder',
          updatedAtMs: tickTs,
        };
        this.latestLiveCandleByLease.set(leaseKey, freshSecCandle);
        this.liveBatcher.pushCandleUpdate(freshSecCandle, {
          completedCandle: null,
          wasRollover: false,
        });
        continue;
      }

      if (prev.isComplete && !(isSubMinuteSecondsLease && !isSpotNative1s)) continue;

      if (tfMs > 0 && tickTs >= prev.openTimeMs + tfMs) {
        if (!isSubMinuteSecondsLease || isSpotNative1s) continue;
        const bucketOpenMs = Math.floor(tickTs / tfMs) * tfMs;
        const completedCandle: StoredCandle = {
          ...prev,
          isComplete: true,
        };
        const nextOpen = prev.close > 0 ? prev.close : tick.price;
        const rolledCandle: StoredCandle = {
          ...prev,
          openTimeMs: bucketOpenMs,
          open: nextOpen,
          high: Math.max(nextOpen, tick.price),
          low: Math.min(nextOpen, tick.price),
          close: tick.price,
          volume: tickQty,
          buyVolume: tick.side === 'BUY' ? tickQty : 0,
          sellVolume: tick.side === 'SELL' ? tickQty : 0,
          tradeCount: 1,
          isComplete: false,
          updatedAtMs: tickTs,
        };
        this.latestLiveCandleByLease.set(leaseKey, rolledCandle);
        this.liveBatcher.pushCandleUpdate(rolledCandle, {
          completedCandle,
          wasRollover: true,
        });
        continue;
      }

      if (tfMs > 0 && tickTs < prev.openTimeMs) {
        continue;
      }

      const nextHigh = Math.max(prev.high, tick.price);
      const nextLow = Math.min(prev.low, tick.price);
      if (
        !isSubMinuteSecondsLease &&
        nextHigh === prev.high &&
        nextLow === prev.low &&
        tick.price === prev.close
      ) {
        continue;
      }
      const updated: StoredCandle = {
        ...prev,
        high: nextHigh,
        low: nextLow,
        close: tick.price,
        ...(isSubMinuteSecondsLease && !isSpotNative1s
          ? {
              volume: prev.volume + tickQty,
              buyVolume: (prev.buyVolume ?? 0) + (tick.side === 'BUY' ? tickQty : 0),
              sellVolume: (prev.sellVolume ?? 0) + (tick.side === 'SELL' ? tickQty : 0),
              tradeCount: (prev.tradeCount ?? 0) + 1,
            }
          : {}),
        updatedAtMs: tickTs,
      };
      this.latestLiveCandleByLease.set(leaseKey, updated);
      this.liveBatcher.pushCandleUpdate(updated, {
        completedCandle: null,
        wasRollover: false,
      });
    }
  }

  private emitTicksToBatcher(freshTicks: readonly TimeSalesTick[], sourceOverride?: string): void {
    if (!this.liveBatcher || freshTicks.length === 0) return;
    for (const tick of freshTicks) {
      const src =
        sourceOverride ??
        (tick.provider.startsWith('COINDCX')
          ? 'coindcx_rest'
          : tick.provider === 'FYERS'
            ? 'fyers_rest'
            : 'binance_rest');
      this.liveBatcher.pushTradeUpdate(tick, src);
      this.lastTradeTickAtMsByInstrument.set(tick.instrumentId, tick.timestampMs || Date.now());
      this.emitLiveFootprintForTick(tick);
      this.pushTickToActiveCandles(tick);
      const notional =
        typeof tick.quoteValue === 'number' && Number.isFinite(tick.quoteValue) && tick.quoteValue > 0
          ? tick.quoteValue
          : tick.price * tick.qty;
      const threshold = this.resolveLargeOrderThreshold(tick.instrumentId, tick.provider);
      if (Number.isFinite(notional) && notional >= threshold) {
        const whale: LargeOrderEvent = {
          eventId: `whale:${tick.instrumentId}:${tick.timestampMs}:${tick.tradeId}`,
          instrumentId: tick.instrumentId,
          symbol: tick.symbol,
          provider: tick.provider,
          timestampMs: tick.timestampMs,
          price: tick.price,
          qty: tick.qty,
          notionalValue: notional,
          side: tick.side,
          eventType: 'WHALE_TRADE',
          thresholdUsed: threshold,
        };
        this.liveBatcher.pushLargeOrderAlert(whale);
      }
    }
  }

  public resolveCanonicalInstrumentId(instrumentId: string | undefined, symbol = ''): string {
    return this.normalizeInstrumentId(instrumentId, symbol);
  }

  private normalizeInstrumentId(instrumentId: string | undefined, symbol: string): string {
    const raw = (instrumentId || symbol || '').trim().toUpperCase();
    if (!raw) return 'BINANCE_SPOT:BTCUSDT';
    if (raw.includes(':')) {
      if (raw.startsWith('BINANCE:')) {
        return resolveBinanceTarget(raw).instrumentId;
      }
      if (
        raw.startsWith('COINDCX:') ||
        raw.startsWith('COINDCX_SPOT:') ||
        raw.startsWith('COINDCX_FUTURES:')
      ) {
        return resolveCoinDcxTarget(raw).instrumentId;
      }
      if (raw.startsWith('EXNESS:') || raw.startsWith('EXNESS_API:')) {
        return resolveExnessTarget(raw).instrumentId;
      }
      if (raw.startsWith('FYERS:') || raw.startsWith('NSE:') || raw.startsWith('BSE:')) {
        return resolveFyersTarget(raw).instrumentId;
      }
      return raw;
    }
    const matched = this.findAdapter(raw);
    if (matched?.id === 'BINANCE') {
      return resolveBinanceTarget(raw).instrumentId;
    }
    if (matched?.id === 'EXNESS_API') {
      return resolveExnessTarget(raw).instrumentId;
    }
    if (matched?.id === 'FYERS') {
      return resolveFyersTarget(raw).instrumentId;
    }
    return raw;
  }

  private extractSymbolFromInstrumentId(instrumentId: string, symbolHint?: string): string {
    const cleanHint = (symbolHint || '').trim().toUpperCase();
    if (cleanHint && !cleanHint.includes(':')) return cleanHint;
    const lastSegment = instrumentId.includes(':')
      ? instrumentId.split(':').pop() || instrumentId
      : instrumentId;
    return lastSegment.trim().toUpperCase();
  }

  private inferProductType(instrumentId: string, provider: string): string {
    const upperId = instrumentId.toUpperCase();
    const upperProv = provider.toUpperCase();
    if (upperId.includes(':OPTIONS:')) return 'OPTIONS';
    if (upperId.includes(':INDEX:')) return 'INDEX';
    if (upperId.includes(':STOCK:')) return 'STOCK';
    if (upperId.includes(':FOREX:') || upperProv === 'EXNESS' || upperProv === 'EXNESS_API') {
      return 'FOREX';
    }
    if (upperProv.includes('FUTURES') || upperId.includes(':FUTURES:')) {
      return 'FUTURES';
    }
    return 'SPOT';
  }

  // ---------------------------------------------------------------------------
  // Instrument Catalog & Provider Health
  // ---------------------------------------------------------------------------

  public listInstruments(filter?: InstrumentCatalogFilter): {
    count: number;
    instruments: CatalogInstrument[];
  } {
    this.ensureDefaultCatalogSeeded();
    const instruments = this.storage.isStarted()
      ? this.storage.appStore.listInstruments(filter)
      : this.adapters.flatMap((a) => a.getDefaultInstruments());
    return {
      count: instruments.length,
      instruments,
    };
  }

  public async refreshInstruments(): Promise<{
    refreshed: boolean;
    count: number;
    syncedAt: string;
    providers: FeedProviderStatus[];
  }> {
    this.ensureDefaultCatalogSeeded();
    const fetchedAll: CatalogInstrument[] = [];

    const settled = await Promise.allSettled(this.adapters.map((a) => a.fetchInstruments()));
    for (const res of settled) {
      if (res.status === 'fulfilled' && res.value.length > 0) {
        fetchedAll.push(...res.value);
      }
    }

    if (fetchedAll.length > 0 && this.storage.isStarted()) {
      this.storage.appStore.upsertInstrumentsBatch(fetchedAll);
      if (this.adapters.some((a) => a instanceof ExnessRestAdapter)) {
        this.storage.appStore.pruneProviderInstruments('EXNESS', EXNESS_ALLOWED_INSTRUMENT_IDS);
      }
      this.catalogSyncedFromRemote = true;
    }

    const count = this.storage.isStarted() ? this.storage.appStore.countInstruments() : fetchedAll.length;
    return {
      refreshed: fetchedAll.length > 0,
      count,
      syncedAt: new Date().toISOString(),
      providers: this.adapters.flatMap((a) => a.getStatus()),
    };
  }

  public getProvidersStatus(extra?: Record<string, unknown>): Record<string, unknown> {
    this.ensureDefaultCatalogSeeded();
    const providers = this.adapters.flatMap((a) => a.getStatus());
    const instrumentCount = this.storage.isStarted() ? this.storage.appStore.countInstruments() : 0;
    const wsTel = this.wsEngine?.getTelemetry() ?? null;
    const coinDcxWsTel = this.coinDcxWsEngine?.getTelemetry() ?? null;
    const fyersWsTel = this.fyersWsEngine?.getTelemetry() ?? null;
    const wsConnected =
      (wsTel !== null && (wsTel.spotState === 'CONNECTED' || wsTel.futuresState === 'CONNECTED')) ||
      coinDcxWsTel?.state === 'CONNECTED' ||
      fyersWsTel?.state === 'CONNECTED';
    const combinedActiveStreams =
      (wsTel?.activeStreams ?? 0) +
      (coinDcxWsTel?.activeChannels ?? 0) +
      (fyersWsTel?.activeSymbols ?? 0);
    const combinedTicksPerSec = Number(
      (
        (wsTel?.ticksPerSec ?? 0) +
        (coinDcxWsTel?.ticksPerSec ?? 0) +
        (fyersWsTel?.ticksPerSec ?? 0)
      ).toFixed(1),
    );
    const latencySamples = [
      wsTel && wsTel.avgLatencyMs > 0 ? wsTel.avgLatencyMs : 0,
      coinDcxWsTel && coinDcxWsTel.avgLatencyMs > 0 ? coinDcxWsTel.avgLatencyMs : 0,
      fyersWsTel && fyersWsTel.avgLatencyMs > 0 ? fyersWsTel.avgLatencyMs : 0,
    ].filter((v) => v > 0);
    const combinedAvgLatencyMs =
      latencySamples.length > 0
        ? Math.round(latencySamples.reduce((a, b) => a + b, 0) / latencySamples.length)
        : 0;
    const combinedReconnects =
      (wsTel?.reconnectCount ?? 0) +
      (coinDcxWsTel?.reconnectCount ?? 0) +
      (fyersWsTel?.reconnectCount ?? 0);
    return {
      mode: wsConnected ? 'hybrid_ws_rest_3tier' : 'local_http_rest_3tier',
      transport: wsConnected ? 'HYBRID_WS_REST' : 'HTTP_REST',
      catalogSyncedFromRemote: this.catalogSyncedFromRemote,
      instrumentCount,
      activeSubscriptions: this.activeLeases.size,
      totalPollsCompleted: this.totalPollsCompleted,
      largeOrderThresholdUsd: this.largeOrderThresholdUsd,
      ws: wsTel
        ? {
            ...wsTel,
            activeStreams: combinedActiveStreams,
            ticksPerSec: combinedTicksPerSec,
            avgLatencyMs: combinedAvgLatencyMs,
            reconnectCount: combinedReconnects,
          }
        : null,
      multiBrokerWs: {
        binance: wsTel,
        coindcx: coinDcxWsTel,
        fyers: fyersWsTel,
      },
      providers,
      ...(extra ?? {}),
    };
  }

  // ---------------------------------------------------------------------------
  // Candles (Cache-First Ring-Buffer/DuckDB + Single-Flight REST Auto-Backfill)
  // ---------------------------------------------------------------------------

  /**
   * Fetch up to `targetBars` (<= 50,000) candles across backward 1,000-bar adapter windows
   * when a multi-day range (e.g. 30-day Footprint) exceeds Binance's single-call 1,000-bar limit.
   */
  private async fetchPagedCandles(params: {
    adapter: MarketFeedAdapter;
    instrumentId: string;
    symbol: string;
    timeframe: string;
    tfMs: number;
    targetBars: number;
    startTimeMs?: number;
    endTimeMs?: number;
    forceRefresh?: boolean;
    priority?: 'high' | 'low';
    signal?: AbortSignal;
  }): Promise<StoredCandle[]> {
    const { adapter, instrumentId, symbol, timeframe, tfMs, targetBars, startTimeMs, endTimeMs, forceRefresh, priority, signal } = params;
    const isFyers = instrumentId.startsWith('FYERS:');
    const isExness = instrumentId.startsWith('EXNESS:');
    // FyersRestAdapter natively performs 90d/355d multi-window chunking; ExnessRestAdapter
    // natively steps backward in fast 350-bar Dukascopy cursor chunks without weekend gaps.
    const singleRequestMax = instrumentId.startsWith('COINDCX_FUTURES:')
      ? 15_000
      : isFyers
        ? 5_000
        : isExness
          ? 1_400
          : 1000;

    const isSubMinuteSeconds =
      tfMs > 0 && tfMs < 60_000 && /^[1-9][0-9]*s$/.test(timeframe.trim());

    if (targetBars <= singleRequestMax || tfMs <= 0) {
      const direct = await adapter.fetchCandles({
        instrumentId,
        symbol,
        timeframe,
        limit: Math.min(targetBars, singleRequestMax),
        startTimeMs,
        endTimeMs,
        ...(forceRefresh !== undefined ? { forceRefresh } : {}),
        ...(priority ? { priority } : {}),
        ...(signal ? { signal } : {}),
      });
      if (direct.length > 0 || !isSubMinuteSeconds) {
        return direct;
      }
      // Graceful 1m -> Ns seed fallback for providers without native 1s REST history (Forex, NSE, CoinDCX)
      const minuteLimit = Math.max(
        10,
        Math.min(60, Math.ceil((Math.min(targetBars, 600) * tfMs) / 60_000) + 4),
      );
      const baseMinuteBars = await adapter
        .fetchCandles({
          instrumentId,
          symbol,
          timeframe: '1m',
          limit: minuteLimit,
          startTimeMs,
          endTimeMs,
          ...(priority ? { priority } : {}),
          ...(signal ? { signal } : {}),
        })
        .catch(() => [] as StoredCandle[]);
      if (baseMinuteBars.length === 0) return [];
      return expandMinuteCandlesToSeconds(baseMinuteBars, timeframe, Math.min(targetBars, 600));
    }

    const effectiveEndMs =
      typeof endTimeMs === 'number' && Number.isFinite(endTimeMs) && endTimeMs > 0
        ? Math.floor(endTimeMs)
        : Date.now();
    const effectiveStartMs =
      typeof startTimeMs === 'number' && Number.isFinite(startTimeMs) && startTimeMs > 0
        ? Math.floor(startTimeMs)
        : effectiveEndMs - targetBars * tfMs;

    const fyersWindowDurationMs = Math.min(
      tfMs >= 86_400_000 ? 355 * 86_400_000 : 90 * 86_400_000,
      singleRequestMax * tfMs,
    );
    const chunkDurationMs = isFyers ? fyersWindowDurationMs : 1000 * tfMs;
    const totalChunks = isFyers
      ? Math.min(10, Math.max(1, Math.ceil((effectiveEndMs - effectiveStartMs) / chunkDurationMs)))
      : Math.min(50, Math.max(1, Math.ceil(targetBars / 1000)));
    const windows: Array<{ start: number; end: number; limit: number }> = [];
    let cursorEnd = effectiveEndMs;
    for (let i = 0; i < totalChunks && cursorEnd > effectiveStartMs; i += 1) {
      const cursorStart = Math.max(effectiveStartMs, cursorEnd - chunkDurationMs + tfMs);
      const barsInChunk = Math.max(1, Math.min(singleRequestMax, Math.ceil((cursorEnd - cursorStart) / tfMs) + 1));
      windows.push({ start: cursorStart, end: cursorEnd, limit: barsInChunk });
      cursorEnd = cursorStart - 1;
    }

    const byOpenMs = new Map<number, StoredCandle>();
    const BATCH_SIZE = isFyers || isExness ? 2 : 8;
    let firstFetchError: unknown = null;
    let failedWindows = 0;
    for (let offset = 0; offset < windows.length; offset += BATCH_SIZE) {
      const batch = windows.slice(offset, offset + BATCH_SIZE);
      const results = await Promise.all(
        batch.map((w) =>
          adapter
            .fetchCandles({
              instrumentId,
              symbol,
              timeframe,
              limit: w.limit,
              startTimeMs: w.start,
              endTimeMs: w.end,
              ...(priority ? { priority } : {}),
              ...(signal ? { signal } : {}),
            })
            .then((candles) => ({ candles }))
            .catch((error: unknown) => {
              if (firstFetchError === null) firstFetchError = error;
              failedWindows += 1;
              return { candles: [] as StoredCandle[] };
            }),
        ),
      );
      let anyReturned = false;
      for (const result of results) {
        if (result.candles.length > 0) {
          anyReturned = true;
          for (const c of result.candles) {
            byOpenMs.set(c.openTimeMs, c);
          }
        }
      }
      if (!anyReturned) break;
    }

    // Keep usable history when only an older window fails, but don't turn a
    // complete upstream outage/auth failure into an indistinguishable empty chart.
    if (isFyers && byOpenMs.size === 0 && failedWindows > 0 && firstFetchError !== null) {
      throw firstFetchError;
    }

    return Array.from(byOpenMs.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
  }

  public cancelPendingCandleLoads(ownerId: string): void {
    const existing = this.activeSwitchControllers.get(ownerId);
    if (existing) {
      this.activeSwitchControllers.delete(ownerId);
      existing.abort();
    }
  }

  public async waitForBackgroundRefreshes(): Promise<void> {
    if (this.inFlightBackgroundRefreshes.size === 0) return;
    await Promise.allSettled(Array.from(this.inFlightBackgroundRefreshes.values()));
  }

  public getLastSwitchPerf() {
    return this.lastSwitchPerf;
  }

  private recordSwitchPerf(perf: {
    instrumentId: string;
    timeframe: string;
    path: 'SWR_CACHE' | 'CACHE_HIT' | 'COLD_NETWORK';
    cacheMs: number;
    reconcileMs: number;
    networkMs: number;
    totalMs: number;
  }): void {
    this.lastSwitchPerf = perf;
    if (process.env.INSIDERVIEW_PERF_LOG === '1') {
      console.debug(
        `[TF-Switch-Perf] ${perf.instrumentId} ${perf.timeframe} path=${perf.path} cacheMs=${perf.cacheMs.toFixed(1)} reconcileMs=${perf.reconcileMs.toFixed(1)} networkMs=${perf.networkMs.toFixed(1)} totalMs=${perf.totalMs.toFixed(1)}`,
      );
    }
  }

  private createExternalSignalError(): Error {
    const err = new Error('Timeframe switch aborted (superseded)');
    err.name = 'AbortError';
    return err;
  }

  private async reconcileForexLocalSlice(params: {
    candles: StoredCandle[];
    instrumentId: string;
    symbol: string;
    timeframe: string;
    tfMs: number;
    limit: number;
    nowForHeal: number;
  }): Promise<StoredCandle[]> {
    const { instrumentId, symbol, timeframe, tfMs, limit, nowForHeal } = params;
    let outCandles = params.candles;

    const loadCleanLocalSeries = async (
      targetTf: '1m' | '15m' | '1h' | '4h',
      stepMs: number,
      startMs: number,
      reqLimit: number,
    ): Promise<StoredCandle[]> => {
      const hotRows = this.storage.hotCache?.getRecentCandles?.(instrumentId, targetTf, reqLimit);
      const isHydrated = Boolean(this.storage.hotCache?.isCandleSeriesHydrated?.(instrumentId, targetTf));
      const ringCap = this.storage.hotCache?.getCandleRingCapacity?.(instrumentId, targetTf) ?? 3_000;
      const ringCoversStart =
        startMs <= 0 ||
        (hotRows && hotRows.length > 0 && (hotRows[0].openTimeMs <= startMs + stepMs * 2 || (isHydrated && hotRows.length < ringCap)));
      if (hotRows && hotRows.length > 0 && ringCoversStart) {
        const sliced = startMs > 0 ? hotRows.filter((r) => r.openTimeMs >= startMs) : hotRows;
        if (sliced.length > 0) {
          return sanitizeForexSeriesCandles(sliced, targetTf, stepMs, symbol).candles;
        }
      }
      const res = await this.storage.getCandles({
        instrumentId,
        symbol,
        timeframe: targetTf,
        limit: reqLimit,
        startTimeMs: startMs > 0 ? startMs : undefined,
      });
      if (res.candles.length === 0) return [];
      return sanitizeForexSeriesCandles(res.candles, targetTf, stepMs, symbol).candles;
    };

    const isSubHourTf = tfMs < 3_600_000;
    const isHourlyTf = tfMs === 3_600_000;
    const isMultiHourTf = isForexMultiHourIntervalMs(tfMs);

    if (isSubHourTf) {
      const scanBars = Math.min(outCandles.length, Math.max(limit, 1200));
      const postGap = detectForexWeekdayGap(outCandles, tfMs, symbol, scanBars);
      const tailLatestMs = outCandles.length > 0 ? outCandles[outCandles.length - 1].openTimeMs : 0;
      const currentSubBucketMs = Math.floor(nowForHeal / tfMs) * tfMs;
      const needs1mHeal =
        outCandles.length === 0 ||
        postGap.hasGap ||
        tailLatestMs < currentSubBucketMs ||
        nowForHeal - tailLatestMs > tfMs * 2;
      if (needs1mHeal) {
        try {
          const healStartMs = postGap.hasGap
            ? Math.max(0, postGap.earliestGapStartMs - tfMs)
            : tailLatestMs > 0
              ? Math.max(0, Math.min(tailLatestMs, currentSubBucketMs) - tfMs * 2)
              : Math.max(0, nowForHeal - Math.min(limit, 500) * tfMs);
          const est1mBars = Math.min(25_000, Math.max(500, Math.ceil((nowForHeal - healStartMs) / 60_000) + 120));
          const clean1m = await loadCleanLocalSeries('1m', 60_000, healStartMs, est1mBars);
          if (clean1m.length > 0) {
            const derived = sanitizeForexSeriesCandles(
              resampleStoredCandles(clean1m, timeframe, tfMs, nowForHeal, 0, 'FOREX_NY'),
              timeframe,
              tfMs,
              symbol,
            ).candles;
            if (derived.length > 0) {
              const mergedMap = new Map<number, StoredCandle>();
              for (const c of outCandles) mergedMap.set(c.openTimeMs, c);
              const newlyHealed: StoredCandle[] = [];
              for (const d of derived) {
                const prev = mergedMap.get(d.openTimeMs);
                const derivedFromMidpoint = d.source === 'dukascopy_ecn_midpoint';
                if (!prev || d.openTimeMs >= tailLatestMs || d.openTimeMs >= currentSubBucketMs || postGap.hasGap || (derivedFromMidpoint && d.isComplete && prev.source !== 'dukascopy_ecn_midpoint')) {
                  const authoritativeOverwrite = Boolean(d.isComplete) && (derivedFromMidpoint || (prev && !prev.isComplete));
                  const bar: StoredCandle = prev
                    ? authoritativeOverwrite
                      ? {
                          ...d,
                          volume: Math.max(prev.volume, d.volume),
                          source: derivedFromMidpoint ? 'dukascopy_ecn_midpoint' : 'derived_1m',
                        }
                      : {
                          ...d,
                          high: Math.max(prev.high, d.high),
                          low: Math.min(prev.low, d.low),
                          volume: Math.max(prev.volume, d.volume),
                          source: prev.source || 'derived_1m',
                        }
                    : { ...d, source: derivedFromMidpoint ? 'dukascopy_ecn_midpoint' : 'derived_1m' };
                  mergedMap.set(d.openTimeMs, bar);
                  newlyHealed.push(bar);
                }
              }
              if (newlyHealed.length > 0) {
                this.storage.ingestCandles(newlyHealed);
              }
              outCandles = Array.from(mergedMap.values())
                .sort((a, b) => a.openTimeMs - b.openTimeMs)
                .slice(-limit);
            }
          }
        } catch {
          // Optional self-heal only
        }
      }
    } else if (isHourlyTf && !isForexCrypto247Symbol(symbol)) {
      try {
        const currentHourOpenMs = Math.floor(nowForHeal / 3_600_000) * 3_600_000;
        const tailLatestMs = outCandles.length > 0 ? outCandles[outCandles.length - 1].openTimeMs : 0;
        const scanBars = Math.min(outCandles.length, Math.max(limit, 1200));
        const postGap = detectForexWeekdayGap(outCandles, 3_600_000, symbol, scanBars);
        const healStartMs = postGap.hasGap
          ? Math.max(0, postGap.earliestGapStartMs - 3_600_000)
          : tailLatestMs > 0
            ? Math.max(0, Math.min(tailLatestMs, currentHourOpenMs) - 3_600_000)
            : Math.max(0, currentHourOpenMs - 4 * 3_600_000);
        const est1mBars = Math.min(10_000, Math.max(240, Math.ceil((nowForHeal - healStartMs) / 60_000) + 60));
        const [clean1m, clean15m] = await Promise.all([
          loadCleanLocalSeries('1m', 60_000, healStartMs, est1mBars),
          loadCleanLocalSeries('15m', 900_000, healStartMs, 256),
        ]);
        const mergedMap = new Map<number, StoredCandle>();
        for (const c of outCandles) mergedMap.set(c.openTimeMs, c);
        const newlyHealed = new Map<number, StoredCandle>();

        if (clean1m.length > 0) {
          const derived1h = sanitizeForexSeriesCandles(
            resampleStoredCandles(clean1m, '1h', 3_600_000, nowForHeal, 0, 'FOREX_NY'),
            '1h',
            3_600_000,
            symbol,
          ).candles;
          for (const d of derived1h) {
            const prev = mergedMap.get(d.openTimeMs);
            const derivedFromMidpoint = d.source === 'dukascopy_ecn_midpoint';
            if (!prev || d.openTimeMs >= currentHourOpenMs || d.openTimeMs > tailLatestMs || postGap.hasGap || (derivedFromMidpoint && d.isComplete && prev.source !== 'dukascopy_ecn_midpoint')) {
              const authoritativeOverwrite = Boolean(d.isComplete) && (derivedFromMidpoint || (prev && !prev.isComplete));
              const bar: StoredCandle = prev
                ? authoritativeOverwrite
                  ? {
                      ...d,
                      volume: Math.max(prev.volume, d.volume),
                      source: derivedFromMidpoint ? 'dukascopy_ecn_midpoint' : (prev.source || 'dukascopy_ecn'),
                    }
                  : {
                      ...d,
                      high: Math.max(prev.high, d.high),
                      low: Math.min(prev.low, d.low),
                      volume: Math.max(prev.volume, d.volume),
                      source: prev.source || 'dukascopy_ecn',
                    }
                : { ...d, source: derivedFromMidpoint ? 'dukascopy_ecn_midpoint' : 'dukascopy_ecn' };
              mergedMap.set(d.openTimeMs, bar);
              newlyHealed.set(d.openTimeMs, bar);
            }
          }
        }

        if (clean15m.length > 0) {
          const byHour15m = new Map<number, StoredCandle[]>();
          for (const c15 of clean15m) {
            const hOpen = Math.floor(c15.openTimeMs / 3_600_000) * 3_600_000;
            const arr = byHour15m.get(hOpen) ?? [];
            arr.push(c15);
            byHour15m.set(hOpen, arr);
          }
          for (const [hOpen, subList] of byHour15m.entries()) {
            subList.sort((a, b) => a.openTimeMs - b.openTimeMs);
            let hi = -Infinity;
            let lo = Infinity;
            let volSum = 0;
            for (const s of subList) {
              if (s.high > hi) hi = s.high;
              if (s.low < lo) lo = s.low;
              if (Number.isFinite(s.volume) && s.volume > 0) volSum += s.volume;
            }
            const existing = mergedMap.get(hOpen);
            if (existing) {
              const nextHigh = Math.max(existing.high, hi);
              const nextLow = Math.min(existing.low, lo);
              if (nextHigh !== existing.high || nextLow !== existing.low) {
                const updated: StoredCandle = {
                  ...existing,
                  high: nextHigh,
                  low: nextLow,
                  updatedAtMs: Math.max(existing.updatedAtMs, nowForHeal),
                };
                mergedMap.set(hOpen, updated);
                newlyHealed.set(hOpen, updated);
              }
            } else if (subList[0].openTimeMs === hOpen && (hOpen >= currentHourOpenMs || subList.length >= 4)) {
              const synth: StoredCandle = {
                ...subList[0],
                timeframe: '1h',
                openTimeMs: hOpen,
                open: subList[0].open,
                high: hi,
                low: lo,
                close: subList[subList.length - 1].close,
                volume: volSum,
                isComplete: hOpen + 3_600_000 <= nowForHeal,
                updatedAtMs: nowForHeal,
                source: 'dukascopy_ecn',
              };
              mergedMap.set(hOpen, synth);
              newlyHealed.set(hOpen, synth);
            }
          }
        }

        if (newlyHealed.size > 0) {
          const toIngest = Array.from(newlyHealed.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
          this.storage.ingestCandles(toIngest);
          outCandles = Array.from(mergedMap.values())
            .sort((a, b) => a.openTimeMs - b.openTimeMs)
            .slice(-limit);
        }
      } catch {
        // Optional 1h cross-timeframe reconciliation
      }
    } else if (isMultiHourTf && !isForexCrypto247Symbol(symbol)) {
      try {
        const currentMultiOpenMs = alignForexMultiHourBucketOpenMs(nowForHeal, tfMs);
        const scanBars = Math.min(outCandles.length, Math.max(limit, 1200));
        const multiGap = detectForexWeekdayGap(outCandles, tfMs, symbol, scanBars);
        const needsFullMultiScan =
          multiGap.hasGap || outCandles.length < Math.min(limit, 40);
        const earliestMs = needsFullMultiScan
          ? outCandles.length > 0
            ? Math.max(0, alignForexMultiHourBucketOpenMs(outCandles[0].openTimeMs, tfMs) - tfMs)
            : Math.max(0, nowForHeal - Math.min(limit, 500) * tfMs)
          : Math.max(0, currentMultiOpenMs - tfMs * 2);
        const est1hBars = needsFullMultiScan
          ? Math.min(12_000, Math.max(200, Math.ceil((nowForHeal - earliestMs) / 3_600_000) + 48))
          : Math.min(96, Math.max(24, Math.ceil((nowForHeal - earliestMs) / 3_600_000) + 8));
        const tailStartMs = Math.max(0, currentMultiOpenMs - 3_600_000);
        const [clean1h, tail1m, tail15m] = await Promise.all([
          loadCleanLocalSeries('1h', 3_600_000, earliestMs, est1hBars),
          loadCleanLocalSeries('1m', 60_000, tailStartMs, 600),
          loadCleanLocalSeries('15m', 900_000, tailStartMs, 64),
        ]);
        const deduped1h = new Map<number, StoredCandle>();
        for (const h of [...clean1h].sort(
          (a, b) => a.openTimeMs - b.openTimeMs || (a.updatedAtMs || 0) - (b.updatedAtMs || 0),
        )) {
          deduped1h.set(Math.floor(h.openTimeMs / 3_600_000) * 3_600_000, h);
        }

        const currentHourOpenMs = Math.floor(nowForHeal / 3_600_000) * 3_600_000;
        if (tail1m.length > 0) {
          const derivedTail1h = sanitizeForexSeriesCandles(
            resampleStoredCandles(tail1m, '1h', 3_600_000, nowForHeal, 0, 'FOREX_NY'),
            '1h',
            3_600_000,
            symbol,
          ).candles;
          for (const d of derivedTail1h) {
            if (d.openTimeMs < currentMultiOpenMs) continue;
            const prev = deduped1h.get(d.openTimeMs);
            if (!prev || d.openTimeMs >= currentHourOpenMs) {
              deduped1h.set(
                d.openTimeMs,
                prev
                  ? {
                      ...d,
                      high: Math.max(prev.high, d.high),
                      low: Math.min(prev.low, d.low),
                      volume: Math.max(prev.volume, d.volume),
                      source: prev.source || 'dukascopy_ecn',
                    }
                  : { ...d, source: 'dukascopy_ecn' },
              );
            }
          }
        }
        if (tail15m.length > 0) {
          const byHour15m = new Map<number, StoredCandle[]>();
          for (const c15 of tail15m) {
            if (c15.openTimeMs < currentMultiOpenMs) continue;
            const hOpen = Math.floor(c15.openTimeMs / 3_600_000) * 3_600_000;
            const arr = byHour15m.get(hOpen) ?? [];
            arr.push(c15);
            byHour15m.set(hOpen, arr);
          }
          for (const [hOpen, subList] of byHour15m.entries()) {
            subList.sort((a, b) => a.openTimeMs - b.openTimeMs);
            let hi = -Infinity;
            let lo = Infinity;
            let volSum = 0;
            for (const s of subList) {
              if (s.high > hi) hi = s.high;
              if (s.low < lo) lo = s.low;
              if (Number.isFinite(s.volume) && s.volume > 0) volSum += s.volume;
            }
            const existing = deduped1h.get(hOpen);
            if (existing) {
              if (hi > existing.high || lo < existing.low) {
                deduped1h.set(hOpen, {
                  ...existing,
                  high: Math.max(existing.high, hi),
                  low: Math.min(existing.low, lo),
                });
              }
            } else if (subList[0].openTimeMs === hOpen && (hOpen >= currentHourOpenMs || subList.length >= 4)) {
              deduped1h.set(hOpen, {
                ...subList[0],
                timeframe: '1h',
                openTimeMs: hOpen,
                open: subList[0].open,
                high: hi,
                low: lo,
                close: subList[subList.length - 1].close,
                volume: volSum,
                isComplete: hOpen + 3_600_000 <= nowForHeal,
                updatedAtMs: nowForHeal,
                source: 'dukascopy_ecn',
              });
            }
          }
        }

        if (deduped1h.size > 0) {
          const buckets = new Map<
            number,
            { candle: StoredCandle; hourCount: number; minHourMs: number; maxHourMs: number; closeMs: number }
          >();
          for (const h of Array.from(deduped1h.values()).sort((a, b) => a.openTimeMs - b.openTimeMs)) {
            const bucketOpen = alignForexMultiHourBucketOpenMs(h.openTimeMs, tfMs);
            const bucketCloseMs = getForexMultiHourBucketCloseMs(h.openTimeMs, tfMs);
            const existing = buckets.get(bucketOpen);
            if (!existing) {
              buckets.set(bucketOpen, {
                candle: {
                  ...h,
                  timeframe,
                  openTimeMs: bucketOpen,
                  isComplete: bucketCloseMs <= nowForHeal,
                  updatedAtMs: nowForHeal,
                  source: 'dukascopy_ecn',
                },
                hourCount: 1,
                minHourMs: h.openTimeMs,
                maxHourMs: h.openTimeMs,
                closeMs: bucketCloseMs,
              });
            } else {
              const cur = existing.candle;
              cur.high = Math.max(cur.high, h.high);
              cur.low = Math.min(cur.low, h.low);
              cur.close = h.close;
              cur.volume += Number.isFinite(h.volume) && h.volume > 0 ? h.volume : 0;
              if (typeof h.buyVolume === 'number') {
                cur.buyVolume = (cur.buyVolume ?? 0) + h.buyVolume;
              }
              if (typeof h.sellVolume === 'number') {
                cur.sellVolume = (cur.sellVolume ?? 0) + h.sellVolume;
              }
              if (typeof h.tradeCount === 'number' || typeof cur.tradeCount === 'number') {
                cur.tradeCount = (cur.tradeCount ?? 0) + (h.tradeCount ?? 0);
              }
              cur.isComplete = bucketCloseMs <= nowForHeal;
              cur.updatedAtMs = nowForHeal;
              existing.hourCount += 1;
              if (h.openTimeMs < existing.minHourMs) {
                existing.minHourMs = h.openTimeMs;
              }
              if (h.openTimeMs > existing.maxHourMs) {
                existing.maxHourMs = h.openTimeMs;
              }
            }
          }
          const maxHourByBucketOpen = new Map<number, number>();
          const eligibleDerived: StoredCandle[] = [];
          for (const b of buckets.values()) {
            // Respect NY-rollover remainder buckets (e.g. 23h -> 23h main bar + 1h remainder bar)
            // instead of applying a flat 23-hour threshold that dropped every completed 1h remainder bar!
            const bucketExpectedHours = Math.max(
              1,
              Math.round((b.closeMs - b.candle.openTimeMs) / 3_600_000),
            );
            if (
              b.hourCount >= bucketExpectedHours ||
              (b.closeMs > nowForHeal && b.minHourMs === b.candle.openTimeMs)
            ) {
              eligibleDerived.push(b.candle);
              maxHourByBucketOpen.set(b.candle.openTimeMs, b.maxHourMs);
            }
          }
          const completeDerived = sanitizeForexSeriesCandles(
            eligibleDerived,
            timeframe,
            tfMs,
            symbol,
          ).candles;
          if (completeDerived.length > 0) {
            const mergedMap = new Map<number, StoredCandle>();
            const purgedOverlapTimes: number[] = [];
            for (const c of outCandles) {
              if (isAlignedForexMultiHourOpenMs(c.openTimeMs, tfMs)) {
                mergedMap.set(c.openTimeMs, c);
              } else {
                purgedOverlapTimes.push(c.openTimeMs);
              }
            }
            const toPersist: StoredCandle[] = [];
            let applied = purgedOverlapTimes.length > 0;
            for (const d of completeDerived) {
              const dClose = getForexMultiHourBucketCloseMs(d.openTimeMs, tfMs);
              for (const [existingKey, existingBar] of mergedMap.entries()) {
                const existingClose = getForexMultiHourBucketCloseMs(existingBar.openTimeMs, tfMs);
                if (
                  existingKey !== d.openTimeMs &&
                  existingBar.openTimeMs < dClose &&
                  existingClose > d.openTimeMs
                ) {
                  mergedMap.delete(existingKey);
                  purgedOverlapTimes.push(existingKey);
                  applied = true;
                }
              }
              const prev = mergedMap.get(d.openTimeMs);
              // Never overwrite a live forming multi-hour candle with a stale local 1h aggregate
              // whose latest hourly bar lags behind the current active hour!
              const derivedMaxHourMs = maxHourByBucketOpen.get(d.openTimeMs) ?? 0;
              const isStaleFormingDerived =
                !d.isComplete &&
                prev !== undefined &&
                derivedMaxHourMs < currentHourOpenMs - 3_600_000;
              const nextBar: StoredCandle = isStaleFormingDerived
                ? {
                    ...prev,
                    high: Math.max(prev.high, d.high),
                    low: Math.min(prev.low, d.low),
                    volume: Math.max(prev.volume, d.volume),
                  }
                : !d.isComplete && prev !== undefined && (prev.updatedAtMs || 0) > (d.updatedAtMs || 0)
                  ? {
                      ...d,
                      high: Math.max(prev.high, d.high),
                      low: Math.min(prev.low, d.low),
                      close: prev.close,
                      volume: Math.max(prev.volume, d.volume),
                      updatedAtMs: prev.updatedAtMs,
                    }
                  : d;
              if (
                !prev ||
                prev.open !== nextBar.open ||
                prev.high !== nextBar.high ||
                prev.low !== nextBar.low ||
                prev.close !== nextBar.close ||
                prev.isComplete !== nextBar.isComplete
              ) {
                toPersist.push(nextBar);
              }
              mergedMap.set(nextBar.openTimeMs, nextBar);
              applied = true;
            }
            if (purgedOverlapTimes.length > 0) {
              const storageAny = this.storage as {
                purgeMisalignedSeriesCandles?: (
                  instrumentId: string,
                  timeframe: string,
                  openTimesMs: readonly number[],
                ) => Promise<number>;
              };
              if (typeof storageAny.purgeMisalignedSeriesCandles === 'function') {
                void storageAny
                  .purgeMisalignedSeriesCandles(instrumentId, timeframe, purgedOverlapTimes)
                  .catch(() => {});
              }
            }
            if (toPersist.length > 0) {
              this.storage.ingestCandles(toPersist);
            }
            if (applied) {
              outCandles = Array.from(mergedMap.values())
                .sort((a, b) => a.openTimeMs - b.openTimeMs)
                .slice(-limit);
            }
          }
        }
      } catch {
        // Optional canonical 1h reconciliation
      }
    } else if (tfMs === 86_400_000 && !isForexCrypto247Symbol(symbol)) {
      try {
        const daySessionStartMs = getForexNyTradingDayStartMs(nowForHeal);
        const currentDayOpenMs = alignTimeframeBucketOpenMs(nowForHeal, '1D', 86_400_000, 0, 'FOREX_NY');
        const latestDayBar = outCandles.length > 0 ? outCandles[outCandles.length - 1] : null;
        if (
          latestDayBar &&
          latestDayBar.openTimeMs >= currentDayOpenMs &&
          latestDayBar.updatedAtMs > 0 &&
          Date.now() - latestDayBar.updatedAtMs < 20_000
        ) {
          return outCandles;
        }
        const [raw1h, raw4h, clean15m, clean1m] = await Promise.all([
          loadCleanLocalSeries('1h', 3_600_000, daySessionStartMs, 48),
          loadCleanLocalSeries('4h', 14_400_000, daySessionStartMs, 16),
          loadCleanLocalSeries('15m', 900_000, daySessionStartMs, 160),
          loadCleanLocalSeries('1m', 60_000, Math.max(daySessionStartMs, nowForHeal - 4 * 3_600_000), 360),
        ]);

        const clean1h = raw1h.filter((c) => c.openTimeMs >= daySessionStartMs && c.openTimeMs <= nowForHeal);
        const clean4h = raw4h.filter(
          (c) =>
            c.openTimeMs >= daySessionStartMs &&
            c.openTimeMs <= nowForHeal &&
            isAlignedForexMultiHourOpenMs(c.openTimeMs, 14_400_000),
        );
        const session15m = clean15m.filter((c) => c.openTimeMs >= daySessionStartMs && c.openTimeMs <= nowForHeal);
        const session1m = clean1m.filter((c) => c.openTimeMs >= daySessionStartMs && c.openTimeMs <= nowForHeal);

        const byHour = new Map<number, StoredCandle>();
        for (const h of clean1h) {
          const hOpen = Math.floor(h.openTimeMs / 3_600_000) * 3_600_000;
          byHour.set(hOpen, h);
        }
        const mergeSubDailySource = (bars: readonly StoredCandle[], stepMs: number) => {
          const derived1h = sanitizeForexSeriesCandles(
            resampleStoredCandles(bars, '1h', 3_600_000, nowForHeal, 0, 'FOREX_NY'),
            '1h',
            3_600_000,
            symbol,
          ).candles;
          const currentHourOpenMs = Math.floor(nowForHeal / 3_600_000) * 3_600_000;
          for (const d of derived1h) {
            if (d.openTimeMs < daySessionStartMs || d.openTimeMs > nowForHeal) continue;
            const prev = byHour.get(d.openTimeMs);
            if (!prev) {
              if (d.openTimeMs >= currentHourOpenMs || stepMs <= 60_000 || d.openTimeMs > (clean1h[clean1h.length - 1]?.openTimeMs ?? 0)) {
                byHour.set(d.openTimeMs, { ...d, source: 'dukascopy_ecn' });
              }
            } else if (d.openTimeMs >= currentHourOpenMs) {
              byHour.set(d.openTimeMs, {
                ...prev,
                high: Math.max(prev.high, d.high),
                low: Math.min(prev.low, d.low),
                close: d.close,
                volume: Math.max(prev.volume, d.volume),
              });
            }
          }
        };
        if (session15m.length > 0) mergeSubDailySource(session15m, 900_000);
        if (session1m.length > 0) mergeSubDailySource(session1m, 60_000);

        const envelopeBars: StoredCandle[] = [...byHour.values(), ...clean4h];
        if (envelopeBars.length > 0) {
          const timeline1h = Array.from(byHour.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
          const fallbackTimeline = clean4h.length > 0 ? clean4h : session15m.length > 0 ? session15m : session1m;
          const openBarCandidates = [
            ...(timeline1h.length > 0 ? [timeline1h[0]] : []),
            ...(clean4h.length > 0 ? [clean4h[0]] : []),
            ...(session15m.length > 0 ? [session15m[0]] : []),
            ...(session1m.length > 0 ? [session1m[0]] : []),
          ].sort((a, b) => a.openTimeMs - b.openTimeMs);

          const closeCandidates: Array<{ bar: StoredCandle; endMs: number; rank: number }> = [
            ...clean4h.map((b) => ({ bar: b, endMs: getForexMultiHourBucketCloseMs(b.openTimeMs, 14_400_000), rank: 1 })),
            ...timeline1h.map((b) => ({ bar: b, endMs: b.openTimeMs + 3_600_000, rank: 2 })),
            ...session15m.map((b) => ({ bar: b, endMs: b.openTimeMs + 900_000, rank: 3 })),
            ...session1m.map((b) => ({ bar: b, endMs: b.openTimeMs + 60_000, rank: 4 })),
          ].sort((a, b) => b.endMs - a.endMs || (b.bar.updatedAtMs || 0) - (a.bar.updatedAtMs || 0) || b.rank - a.rank);

          let maxHigh = -Infinity;
          let minLow = Infinity;
          for (const b of envelopeBars) {
            if (b.high > maxHigh) maxHigh = b.high;
            if (b.low < minLow) minLow = b.low;
          }
          const summedVol = (timeline1h.length > 0 ? timeline1h : fallbackTimeline).reduce(
            (acc, b) => acc + (Number.isFinite(b.volume) && b.volume > 0 ? b.volume : 0),
            0,
          );
          const existingToday = outCandles.find((c) => c.openTimeMs === currentDayOpenMs);
          const reconciledOpen =
            existingToday && existingToday.open > 0
              ? existingToday.open
              : (openBarCandidates[0]?.open ?? closeCandidates[0].bar.open);
          const latestClose = closeCandidates[0].bar.close;
          const reconciledDaily: StoredCandle = {
            instrumentId,
            symbol,
            provider: existingToday?.provider ?? envelopeBars[0].provider,
            productType: existingToday?.productType ?? envelopeBars[0].productType,
            timeframe,
            openTimeMs: currentDayOpenMs,
            open: reconciledOpen,
            high: Math.max(reconciledOpen, existingToday?.high ?? -Infinity, maxHigh),
            low: Math.min(reconciledOpen, existingToday?.low ?? Infinity, minLow),
            close: latestClose,
            volume: Math.max(existingToday?.volume ?? 0, summedVol),
            tradeCount: existingToday?.tradeCount ?? 0,
            isComplete: false,
            source: existingToday?.source ?? 'dukascopy_ecn',
            updatedAtMs: Math.max(existingToday?.updatedAtMs ?? 0, nowForHeal),
          };

          const needsUpdate =
            !existingToday ||
            existingToday.high !== reconciledDaily.high ||
            existingToday.low !== reconciledDaily.low ||
            existingToday.close !== reconciledDaily.close ||
            existingToday.volume !== reconciledDaily.volume ||
            existingToday.isComplete;
          if (needsUpdate) {
            this.storage.ingestCandles([reconciledDaily]);
            const nextMap = new Map<number, StoredCandle>();
            for (const c of outCandles) nextMap.set(c.openTimeMs, c);
            nextMap.set(currentDayOpenMs, reconciledDaily);
            outCandles = Array.from(nextMap.values())
              .sort((a, b) => a.openTimeMs - b.openTimeMs)
              .slice(-limit);
          }
        }
      } catch {
        // Optional local 1D cross-timeframe reconciliation
      }
    }

    return outCandles;
  }

  public isUpstreamRateLimited(instrumentIdOrSymbol?: string): boolean {
    const exnessAdapter = this.adapters.find((a) => a.id === 'EXNESS_API') as
      | (MarketFeedAdapter & { getDukascopyRateLimitRemainingMs?: () => number })
      | undefined;
    if (
      exnessAdapter &&
      typeof exnessAdapter.getDukascopyRateLimitRemainingMs === 'function' &&
      exnessAdapter.getDukascopyRateLimitRemainingMs() > 0
    ) {
      if (
        !instrumentIdOrSymbol ||
        /^(?:EXNESS|DUKASCOPY|FOREX)/i.test(instrumentIdOrSymbol.trim())
      ) {
        return true;
      }
    }
    const nowMs = Date.now();
    for (const lease of this.activeLeases.values()) {
      if (
        lease.nextRetryAtMs > nowMs &&
        /(?:429|-360|rate[- ]?limit|too many requests|paused until)/i.test(lease.lastError ?? '')
      ) {
        if (
          !instrumentIdOrSymbol ||
          lease.instrumentId.toUpperCase() === instrumentIdOrSymbol.trim().toUpperCase()
        ) {
          return true;
        }
      }
    }
    return false;
  }

  public async getCandles(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: string;
    limit?: number;
    startTimeMs?: number;
    endTimeMs?: number;
    autoBackfill?: boolean;
    forceRefresh?: boolean;
    ownerId?: string;
    staleWhileRevalidate?: boolean;
    priority?: 'high' | 'low';
    signal?: AbortSignal;
  }): Promise<{
    instrumentId: string;
    symbol: string;
    provider: string;
    timeframe: string;
    count: number;
    source: string;
    candles: StoredCandle[];
    hasMoreBefore: boolean;
    error?: string;
    perf?: {
      path: 'SWR_CACHE' | 'CACHE_HIT' | 'COLD_NETWORK';
      cacheMs: number;
      reconcileMs: number;
      networkMs: number;
      totalMs: number;
    };
  }> {
    const perfStartMs = performance.now();
    const instrumentId = this.normalizeInstrumentId(params.instrumentId, params.symbol);
    const symbol = this.extractSymbolFromInstrumentId(instrumentId, params.symbol);
    const limit = Math.max(1, Math.min(50_000, Math.floor(params.limit ?? 500)));
    const isUnbounded = (!params.startTimeMs || params.startTimeMs <= 0) && (!params.endTimeMs || params.endTimeMs <= 0);
    const tfMs = getTimeframeMs(params.timeframe);

    let ownerController: AbortController | null = null;
    if (params.ownerId) {
      const prevController = this.activeSwitchControllers.get(params.ownerId);
      if (prevController) {
        prevController.abort();
      }
      ownerController = new AbortController();
      this.activeSwitchControllers.set(params.ownerId, ownerController);
    }

    const effectiveSignal = ownerController
      ? ownerController.signal
      : params.signal;
    if (params.signal && ownerController) {
      if (params.signal.aborted) {
        ownerController.abort();
      } else {
        params.signal.addEventListener('abort', () => ownerController?.abort(), { once: true });
      }
    }

    const isLowPriorityRequest = params.priority === 'low';
    if (!isLowPriorityRequest) {
      this.inFlightHighPriorityLoads += 1;
    }

    try {
    if (effectiveSignal?.aborted) {
      throw this.createExternalSignalError();
    }

    let local = await this.storage.getCandles({
      instrumentId,
      symbol,
      timeframe: params.timeframe,
      limit,
      startTimeMs: params.startTimeMs,
      endTimeMs: params.endTimeMs,
    });

    const isExnessSeries = instrumentId.startsWith('EXNESS:');
    const isForexNy = isForexNySeries(instrumentId) || isForexNySeries(symbol);
    const isForexCleanupSeries = isExnessSeries || isForexNy;
    const isFyersSeries = instrumentId.startsWith('FYERS:');
    const standardNativeTfs = new Set(['1s', '1m', '5m', '15m', '30m', '1h', '4h', '1D', '1W', '1M']);
    const isCustomIntradayTf =
      !isFyersSeries &&
      !standardNativeTfs.has(params.timeframe.trim()) &&
      tfMs > 60_000 &&
      tfMs < 86_400_000;
    const useForexNyMultiHour =
      isForexCleanupSeries && !isForexCrypto247Symbol(symbol) && isForexMultiHourIntervalMs(tfMs);

    const sanitizeExnessAligned = (
      candles: StoredCandle[],
    ): { candles: StoredCandle[]; hadOffGrid: boolean; purgedOpenTimes: number[] } => {
      if (candles.length === 0) {
        return { candles, hadOffGrid: false, purgedOpenTimes: [] };
      }
      const tfTrim = params.timeframe.trim();
      // Drop off-grid non-Monday 1W bars (e.g. legacy Thursday weekly rows that create artificial gaps)
      if (tfTrim === '1W' || tfTrim === '1w') {
        const mondayBars = candles.filter((c) => new Date(c.openTimeMs).getUTCDay() === 1);
        if (mondayBars.length > 0 && mondayBars.length < candles.length) {
          const mondayBad = candles
            .filter((c) => new Date(c.openTimeMs).getUTCDay() !== 1)
            .map((c) => c.openTimeMs);
          return { candles: mondayBars, hadOffGrid: true, purgedOpenTimes: mondayBad };
        }
      }
      // Prevent mixed-source Dukascopy/Binance price jumps on 24/7 Exness BTCUSD/ETHUSD
      let workingCandles = candles;
      let droppedMixedSource = false;
      const purgedOpenTimes: number[] = [];
      if (isExnessSeries && isForexCrypto247Symbol(symbol)) {
        const hasBinance = candles.some((c) => c.source === 'binance_rest' || c.source === 'binance_ws');
        if (hasBinance) {
          const binanceOnly = candles.filter((c) => c.source !== 'dukascopy_ecn');
          if (binanceOnly.length > 0 && binanceOnly.length < candles.length) {
            workingCandles = binanceOnly;
            droppedMixedSource = true;
          }
        }
      }
      if ((!isForexCleanupSeries && !isCustomIntradayTf) || tfMs <= 0 || tfMs > 86_400_000) {
        return { candles: workingCandles, hadOffGrid: droppedMixedSource, purgedOpenTimes };
      }
      if (!isForexCleanupSeries && isCustomIntradayTf) {
        // For non-Exness custom intraday timeframes (e.g. 20m, 3h, 23h), validate against the canonical
        // UTC bucket grid (including 00:00 UTC daily-reset multi-hour bars) and purge any stale off-grid rows.
        const onGrid: StoredCandle[] = [];
        for (const c of workingCandles) {
          const expectedOpen = alignTimeframeBucketOpenMs(c.openTimeMs, params.timeframe, tfMs, 0, 'UTC');
          if (expectedOpen === c.openTimeMs) {
            onGrid.push(c);
          } else {
            purgedOpenTimes.push(c.openTimeMs);
          }
        }
        return {
          candles: onGrid,
          hadOffGrid: onGrid.length < workingCandles.length || droppedMixedSource,
          purgedOpenTimes,
        };
      }

      // CRITICAL: For Forex multi-hour bars (2h/4h/6h/8h/12h), DROP misaligned UTC-grid bars instead
      // of shifting/merging their timestamps onto NY rollover buckets (which corrupts open/high/low/polarity).
      if (useForexNyMultiHour) {
        const onGridByOpen = new Map<number, StoredCandle>();
        for (const c of [...workingCandles].sort(
          (a, b) => a.openTimeMs - b.openTimeMs || (a.updatedAtMs || 0) - (b.updatedAtMs || 0),
        )) {
          if (!isAlignedForexMultiHourOpenMs(c.openTimeMs, tfMs)) {
            purgedOpenTimes.push(c.openTimeMs);
            continue;
          }
          const prev = onGridByOpen.get(c.openTimeMs);
          if (
            !prev ||
            (c.isComplete && !prev.isComplete) ||
            (!prev.isComplete && (c.updatedAtMs || 0) >= (prev.updatedAtMs || 0)) ||
            (prev.isComplete && c.isComplete && (c.updatedAtMs || 0) >= (prev.updatedAtMs || 0))
          ) {
            onGridByOpen.set(c.openTimeMs, c);
          }
        }
        const sortedNy = Array.from(onGridByOpen.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
        const forexCleaned = sanitizeForexSeriesCandles(sortedNy, params.timeframe, tfMs, symbol);
        return {
          candles: forexCleaned.candles,
          hadOffGrid: droppedMixedSource || purgedOpenTimes.length > 0 || forexCleaned.removedOrMergedCount > 0,
          purgedOpenTimes,
        };
      }

      const isUtcNon24MultiHour =
        tfMs > 3_600_000 && tfMs < 86_400_000 && tfMs % 3_600_000 === 0 && 86_400_000 % tfMs !== 0;
      const alignExnessOpenMs = (tsMs: number): number =>
        alignTimeframeBucketOpenMs(tsMs, params.timeframe, tfMs, 0, 'UTC');
      if (isUtcNon24MultiHour) {
        const onGridUtc: StoredCandle[] = [];
        for (const c of workingCandles) {
          if (alignExnessOpenMs(c.openTimeMs) === c.openTimeMs) {
            onGridUtc.push(c);
          } else {
            purgedOpenTimes.push(c.openTimeMs);
          }
        }
        return {
          candles: onGridUtc.sort((a, b) => a.openTimeMs - b.openTimeMs),
          hadOffGrid: droppedMixedSource || purgedOpenTimes.length > 0,
          purgedOpenTimes,
        };
      }
      let hadOffGrid = droppedMixedSource;
      const orderedCandles = [...workingCandles].sort(
        (a, b) => a.openTimeMs - b.openTimeMs || (a.updatedAtMs || 0) - (b.updatedAtMs || 0),
      );
      const merged = new Map<
        number,
        { candle: StoredCandle; earliestRawOpenMs: number; latestRawOpenMs: number }
      >();
      for (const c of orderedCandles) {
        const alignedOpen = alignExnessOpenMs(c.openTimeMs);
        if (alignedOpen !== c.openTimeMs) {
          hadOffGrid = true;
        }
        const existing = merged.get(alignedOpen);
        if (!existing) {
          merged.set(alignedOpen, {
            candle: { ...c, openTimeMs: alignedOpen },
            earliestRawOpenMs: c.openTimeMs,
            latestRawOpenMs: c.openTimeMs,
          });
        } else {
          const cur = existing.candle;
          const prevUpdated = Number.isFinite(cur.updatedAtMs) ? cur.updatedAtMs : 0;
          const nextUpdated = Number.isFinite(c.updatedAtMs) ? c.updatedAtMs : 0;
          const prevVol = Number.isFinite(cur.volume) && cur.volume > 0 ? cur.volume : 0;
          const nextVol = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 0;
          cur.high = Math.max(cur.high, c.high);
          cur.low = Math.min(cur.low, c.low);
          if (c.openTimeMs < existing.earliestRawOpenMs) {
            cur.open = c.open;
            existing.earliestRawOpenMs = c.openTimeMs;
          }
          if (
            nextUpdated > prevUpdated ||
            (nextUpdated === prevUpdated && c.openTimeMs >= existing.latestRawOpenMs) ||
            (c.openTimeMs > existing.latestRawOpenMs && prevUpdated <= 0)
          ) {
            cur.close = c.close;
            cur.updatedAtMs = c.updatedAtMs;
            cur.isComplete = c.isComplete;
            cur.source = c.source;
            existing.latestRawOpenMs = c.openTimeMs;
          }
          cur.volume = prevVol + nextVol;
          if (typeof cur.tradeCount === 'number' || typeof c.tradeCount === 'number') {
            cur.tradeCount = (cur.tradeCount ?? 0) + (c.tradeCount ?? 0);
          }
        }
      }
      const sorted = Array.from(merged.values(), (entry) => entry.candle).sort(
        (a, b) => a.openTimeMs - b.openTimeMs,
      );
      // Strip Forex weekend flat stubs (< 1D) and roll Sunday 2-hour 1D candles into Monday
      const forexCleaned = isForexCleanupSeries
        ? sanitizeForexSeriesCandles(sorted, params.timeframe, tfMs, symbol)
        : { candles: sorted, removedOrMergedCount: 0 };
      const cleanedSorted = forexCleaned.candles;
      return {
        candles: cleanedSorted,
        hadOffGrid: hadOffGrid || forexCleaned.removedOrMergedCount > 0,
        purgedOpenTimes,
      };
    };

    const sanitizeLocalSlice = (candlesToClean: readonly StoredCandle[]) => sanitizeExnessAligned([...candlesToClean]);

    const mergeAndPersistFetched = (
      baseLocalCandles: readonly StoredCandle[],
      fetched: readonly StoredCandle[],
      targetLimit: number,
    ): { candles: StoredCandle[]; source: string } => {
      const cleanFetched = fetched.length > 0 ? sanitizeLocalSlice(fetched).candles : [];
      if (cleanFetched.length === 0) {
        return { candles: [...baseLocalCandles], source: local.source };
      }
      const isDailyPlusTf = tfMs >= 86_400_000;
      const isForexHourlyTf = isForexCleanupSeries && tfMs >= 3_600_000 && tfMs < 86_400_000;
      const retentionMs = (isDailyPlusTf ? 1825 : isForexHourlyTf ? 740 : 35) * 86_400_000;
      const hotLatest = this.storage.hotCache.getRecentCandles(instrumentId, params.timeframe, 1)?.[0];
      const referenceLatestMs = hotLatest?.openTimeMs ?? 0;
      const isOlderPage = typeof params.endTimeMs === 'number' && params.endTimeMs > 0;
      const persistableCandles =
        isOlderPage && referenceLatestMs > 0
          ? cleanFetched.filter((c) => c.openTimeMs >= referenceLatestMs - retentionMs)
          : cleanFetched;
      if (persistableCandles.length > 0) {
        this.storage.ingestCandles(persistableCandles);
      }
      const last = cleanFetched[cleanFetched.length - 1];
      if (!isOlderPage && this.shouldSeedHotQuoteFromCandle(instrumentId, last, tfMs)) {
        this.upsertHotQuote({
          instrumentId,
          symbol: last.symbol,
          lastPrice: last.close,
        });
      }
      const mergedMap = new Map<number, StoredCandle>();
      for (const c of baseLocalCandles) {
        mergedMap.set(c.openTimeMs, c);
      }
      for (const c of cleanFetched) {
        if (typeof params.startTimeMs === 'number' && params.startTimeMs > 0 && c.openTimeMs < params.startTimeMs) {
          continue;
        }
        if (typeof params.endTimeMs === 'number' && params.endTimeMs > 0 && c.openTimeMs > params.endTimeMs) {
          continue;
        }
        const prev = mergedMap.get(c.openTimeMs);
        if (!prev || c.updatedAtMs >= prev.updatedAtMs || (c.isComplete && !prev.isComplete)) {
          mergedMap.set(c.openTimeMs, c);
        }
      }
      const mergedClean = sanitizeLocalSlice(
        Array.from(mergedMap.values()).sort((a, b) => a.openTimeMs - b.openTimeMs),
      ).candles.slice(-targetLimit);
      const nextSource =
        adapter?.id === 'FYERS'
          ? last.source || 'fyers_rest'
          : adapter?.id === 'EXNESS_API'
            ? 'exness_rest'
            : adapter?.id === 'COINDCX'
              ? 'coindcx_rest'
              : 'binance_rest';
      return { candles: mergedClean, source: nextSource };
    };

    const initialClean = sanitizeLocalSlice(local.candles);
    local = { ...local, candles: initialClean.candles };
    if (initialClean.purgedOpenTimes.length > 0) {
      const storageAny = this.storage as {
        purgeMisalignedSeriesCandles?: (
          instrumentId: string,
          timeframe: string,
          openTimesMs: readonly number[],
        ) => Promise<number>;
      };
      if (typeof storageAny.purgeMisalignedSeriesCandles === 'function') {
        void storageAny
          .purgeMisalignedSeriesCandles(instrumentId, params.timeframe, initialClean.purgedOpenTimes)
          .catch(() => {});
      }
    }
    const cacheMs = performance.now() - perfStartMs;

    const reconcileStartMs = performance.now();
    if (isForexCleanupSeries && isUnbounded && tfMs >= 180_000 && tfMs <= 86_400_000) {
      const preHealed = await this.reconcileForexLocalSlice({
        candles: local.candles,
        instrumentId,
        symbol,
        timeframe: params.timeframe,
        tfMs,
        limit,
        nowForHeal: getLastForexMarketActiveMs(Date.now(), symbol),
      });
      local = { ...local, candles: preHealed };
    }
    let reconcileMs = performance.now() - reconcileStartMs;

    const earliestLocalMs = local.candles.length > 0 ? local.candles[0].openTimeMs : 0;
    const latestLocalMs = local.candles.length > 0 ? local.candles[local.candles.length - 1].openTimeMs : 0;
    const nowMs = Date.now();
    const isForexActiveNyFeed = isForexCleanupSeries && !isForexCrypto247Symbol(symbol);
    const effectiveNowMs = isForexCleanupSeries ? getLastForexMarketActiveMs(nowMs, symbol) : nowMs;
    const isFyersHolidayNow =
      isFyersSeries && isIndianExchangeHolidayAtMs(nowMs, instrumentId.includes(':MCX:'));
    const expectedCurrentBucketOpenMs =
      isForexActiveNyFeed && tfMs >= 300_000 && tfMs <= 86_400_000 && !isForexClosedOrHolidayAtMs(nowMs, symbol)
        ? tfMs === 86_400_000
          ? alignTimeframeBucketOpenMs(nowMs, '1D', 86_400_000, 0, 'FOREX_NY')
          : isForexMultiHourIntervalMs(tfMs)
            ? alignForexMultiHourBucketOpenMs(nowMs, tfMs)
            : Math.floor(nowMs / tfMs) * tfMs
        : 0;
    const isMissingActiveForexBucket =
      isUnbounded &&
      latestLocalMs > 0 &&
      expectedCurrentBucketOpenMs > 0 &&
      latestLocalMs < expectedCurrentBucketOpenMs;
    const isStale =
      !isFyersHolidayNow &&
      isUnbounded &&
      latestLocalMs > 0 &&
      (effectiveNowMs - latestLocalMs > Math.max(tfMs * 1.5, 15_000) || isMissingActiveForexBucket);
    const weekdayGap = detectDesktopSeriesGap(
      local.candles,
      params.timeframe,
      tfMs,
      instrumentId,
      symbol,
      Math.min(local.candles.length, Math.max(limit, 1200)),
    );
    const expectedSpanEnd = params.endTimeMs && params.endTimeMs > 0 ? params.endTimeMs : Date.now();
    const expectedTargetBars =
      typeof params.startTimeMs === 'number' && params.startTimeMs > 0 && tfMs > 0
        ? Math.min(limit, Math.max(1, Math.ceil((expectedSpanEnd - params.startTimeMs) / tfMs)))
        : limit;
    const effectiveTargetStartMs =
      typeof params.startTimeMs === 'number' && params.startTimeMs > 0
        ? params.startTimeMs
        : expectedTargetBars > 500 && tfMs > 0
          ? expectedSpanEnd - expectedTargetBars * tfMs
          : 0;
    const watermarkKey = `${instrumentId}::${params.timeframe}`;
    const existingWatermark = this.backfilledRangeWatermark.get(watermarkKey);
    const rangeAlreadyAttemptedRecently =
      effectiveTargetStartMs > 0 &&
      existingWatermark !== undefined &&
      Date.now() - existingWatermark.updatedAtMs < 300_000 &&
      existingWatermark.minRequestedStartMs <= effectiveTargetStartMs + tfMs * 4;
    const missingDeepHistory =
      effectiveTargetStartMs > 0 &&
      !rangeAlreadyAttemptedRecently &&
      (local.candles.length === 0 || earliestLocalMs > effectiveTargetStartMs + tfMs * 4) &&
      local.candles.length < expectedTargetBars * 0.85;
    const isOlderPagination = typeof params.endTimeMs === 'number' && params.endTimeMs > 0;
    const hasTrailingGapToEndMs = (bars: readonly StoredCandle[]): boolean => {
      if (!isOlderPagination || bars.length === 0 || tfMs <= 0) return false;
      const lastBar = bars[bars.length - 1];
      const targetEndMs = params.endTimeMs!;
      if (targetEndMs <= lastBar.openTimeMs + tfMs) return false;
      if (isForexActiveNyFeed && tfMs < 86_400_000) {
        const probeEndBar: StoredCandle = { ...lastBar, openTimeMs: targetEndMs };
        return detectForexWeekdayGap([lastBar, probeEndBar], tfMs, symbol, 2).hasGap;
      }
      return hasDesktopSeriesTimeGap(
        lastBar.openTimeMs,
        targetEndMs,
        params.timeframe,
        tfMs,
        instrumentId,
        symbol,
      );
    };
    let isOlderPageEndGap = hasTrailingGapToEndMs(local.candles);
    // If scrolling left on Forex sub-hour (e.g. 5m) hit a stale multi-day DuckDB island (e.g. Dec 5 before Dec 22),
    // try resampling local 1m DuckDB history covering `[endTimeMs - span, endTimeMs]` first before hitting network.
    if (isOlderPageEndGap && isForexCleanupSeries && tfMs >= 180_000 && tfMs < 3_600_000) {
      try {
        const pageEndMs = params.endTimeMs!;
        const pageSpanStartMs = Math.max(0, pageEndMs - Math.min(limit, 1000) * tfMs * 1.6);
        const est1m = Math.min(25_000, Math.max(500, Math.ceil((pageEndMs - pageSpanStartMs) / 60_000) + 120));
        const local1m = await this.storage.getCandles({
          instrumentId,
          symbol,
          timeframe: '1m',
          startTimeMs: pageSpanStartMs,
          endTimeMs: pageEndMs,
          limit: est1m,
        });
        if (local1m.candles.length > 0) {
          const clean1m = sanitizeForexSeriesCandles(local1m.candles, '1m', 60_000, symbol).candles;
          const derived = sanitizeForexSeriesCandles(
            resampleStoredCandles(clean1m, params.timeframe, tfMs, pageEndMs, 0, 'FOREX_NY'),
            params.timeframe,
            tfMs,
            symbol,
          ).candles.filter((c) => c.openTimeMs <= pageEndMs);
          if (derived.length > 0) {
            this.storage.ingestCandles(derived);
            const nextCandles = hasTrailingGapToEndMs(derived)
              ? (() => {
                  const mergedMap = new Map<number, StoredCandle>(local.candles.map((c) => [c.openTimeMs, c]));
                  for (const d of derived) {
                    const prev = mergedMap.get(d.openTimeMs);
                    if (!prev || d.updatedAtMs >= prev.updatedAtMs) {
                      mergedMap.set(d.openTimeMs, d);
                    }
                  }
                  return Array.from(mergedMap.values())
                    .sort((a, b) => a.openTimeMs - b.openTimeMs)
                    .slice(-limit);
                })()
              : derived.slice(-limit);
            local = {
              candles: nextCandles,
              source: 'duckdb_resampled',
            };
            isOlderPageEndGap = hasTrailingGapToEndMs(local.candles);
          }
        }
      } catch {
        // Fall through to remote backfill
      }
    }
    const fyersAlreadyBackfilledRecently =
      isFyersSeries &&
      !isOlderPagination &&
      existingWatermark !== undefined &&
      Date.now() - existingWatermark.updatedAtMs < 300_000 &&
      existingWatermark.maxLimit >= limit;
    const minLocalForPage = isOlderPagination
      ? Math.min(limit, Math.max(20, Math.floor(limit * 0.6)))
      : isFyersSeries && !fyersAlreadyBackfilledRecently
        ? Math.min(limit, Math.max(20, Math.floor(limit * 0.6)))
        : isForexCleanupSeries
          ? Math.min(limit, Math.max(20, Math.min(80, Math.floor(limit * 0.5))))
          : Math.min(limit, 20);
    const isInsufficient = local.candles.length < minLocalForPage || missingDeepHistory;
    const isLowPriorityPrewarm = params.priority === 'low';
    const skipPrewarmForRateLimit =
      isLowPriorityPrewarm &&
      (this.isUpstreamRateLimited() || this.inFlightHighPriorityLoads > 0);
    const needsBackfill =
      !skipPrewarmForRateLimit &&
      params.autoBackfill !== false &&
      (Boolean(params.forceRefresh) || isInsufficient || isStale || initialClean.hadOffGrid || weekdayGap.hasGap || isOlderPageEndGap);

    const adapter = this.findAdapter(instrumentId);
    let source: string = local.source;
    let backfillError: string | undefined;
    let networkMs = 0;
    let path: 'SWR_CACHE' | 'CACHE_HIT' | 'COLD_NETWORK' = 'CACHE_HIT';

    if (needsBackfill && adapter) {
      const staleMissingBars =
        isStale && latestLocalMs > 0 && tfMs > 0
          ? Math.max(1, Math.ceil((effectiveNowMs - latestLocalMs) / tfMs) + 12)
          : 0;
      const isTailOnlyRefresh =
        isForexCleanupSeries &&
        !isOlderPagination &&
        !params.forceRefresh &&
        !isInsufficient &&
        !initialClean.hadOffGrid &&
        !weekdayGap.hasGap &&
        isStale &&
        staleMissingBars > 0 &&
        staleMissingBars <= 120 &&
        local.candles.length >= 100;
      const cappedGapBars = Math.min(
        Math.max(limit, expectedTargetBars, 1400),
        weekdayGap.missingBarsEstimate + 30,
      );
      const targetBarsNeeded = isTailOnlyRefresh
        ? Math.min(Math.max(limit, expectedTargetBars), Math.max(50, staleMissingBars))
        : Math.max(limit, expectedTargetBars, cappedGapBars);
      const flightKey = `${instrumentId}::${params.timeframe}::${params.startTimeMs ?? 0}::${params.endTimeMs ?? 0}::${targetBarsNeeded}`;
      const coarseKey = `${instrumentId}::${params.timeframe}::tail`;

      const startOrReuseBackfill = (attachSignal?: AbortSignal) => {
        let inflightEntry = !params.forceRefresh ? this.inFlightCandleBackfills.get(flightKey) : undefined;
        // Never coalesce a large chart load (e.g. limit=350) onto a tiny watchlist poll (limit=2)!
        if (!inflightEntry && !params.forceRefresh && (!params.endTimeMs || params.endTimeMs <= 0)) {
          const coarseInflight = this.inFlightCandleBackfills.get(coarseKey);
          if (coarseInflight && coarseInflight.targetBars >= targetBarsNeeded) {
            inflightEntry = coarseInflight;
          }
        }
        if (!inflightEntry) {
          const createdPromise = this.fetchPagedCandles({
            adapter,
            instrumentId,
            symbol,
            timeframe: params.timeframe,
            tfMs,
            targetBars: targetBarsNeeded,
            startTimeMs: params.startTimeMs,
            endTimeMs: params.endTimeMs,
            forceRefresh: params.forceRefresh,
            ...(params.priority ? { priority: params.priority } : {}),
            signal: attachSignal,
          }).finally(() => {
            if (this.inFlightCandleBackfills.get(flightKey)?.promise === createdPromise) {
              this.inFlightCandleBackfills.delete(flightKey);
            }
            if (this.inFlightCandleBackfills.get(coarseKey)?.promise === createdPromise) {
              this.inFlightCandleBackfills.delete(coarseKey);
            }
          });
          inflightEntry = { promise: createdPromise, targetBars: targetBarsNeeded };
          if (!params.forceRefresh) {
            this.inFlightCandleBackfills.set(flightKey, inflightEntry);
            if ((!params.endTimeMs || params.endTimeMs <= 0) && targetBarsNeeded >= 100) {
              this.inFlightCandleBackfills.set(coarseKey, inflightEntry);
            }
          }
        }
        return inflightEntry.promise;
      };

      const watermarkStartMs =
        effectiveTargetStartMs > 0
          ? effectiveTargetStartMs
          : isFyersSeries && !isOlderPagination
            ? Math.max(1, expectedSpanEnd - limit * tfMs)
            : 0;
      const updateRangeWatermark = () => {
        if (watermarkStartMs <= 0) return;
        if (this.backfilledRangeWatermark.size >= 256) {
          const oldest = this.backfilledRangeWatermark.keys().next().value;
          if (oldest !== undefined) this.backfilledRangeWatermark.delete(oldest);
        }
        this.backfilledRangeWatermark.set(watermarkKey, {
          minRequestedStartMs: existingWatermark
            ? Math.min(existingWatermark.minRequestedStartMs, watermarkStartMs)
            : watermarkStartMs,
          maxLimit: Math.max(existingWatermark?.maxLimit ?? 0, limit),
          updatedAtMs: Date.now(),
        });
      };

      // SWR fast-path is safe for continuous, on-grid warm caches: return DuckDB candles in <15ms
      // while refreshing the tail asynchronously so timeframe switches feel instantaneous!
      const swrMaxStaleLagMs =
        tfMs > 0
          ? Math.min(Math.max(tfMs * 12, 90 * 60_000), 3 * 86_400_000)
          : 90 * 60_000;
      const localTailLagMs =
        latestLocalMs > 0 ? Math.max(0, effectiveNowMs - latestLocalMs) : Infinity;
      const isWarmForSwr =
        !initialClean.hadOffGrid &&
        !weekdayGap.hasGap &&
        localTailLagMs <= swrMaxStaleLagMs;

      const canUseSwrFastPath =
        isUnbounded &&
        !isOlderPagination &&
        !params.forceRefresh &&
        params.staleWhileRevalidate !== false &&
        !isInsufficient &&
        isWarmForSwr &&
        local.candles.length > 0;

      if (canUseSwrFastPath) {
        path = 'SWR_CACHE';
        const swrKey = `${instrumentId}::${params.timeframe}`;
        if (local.candles.length > 0) {
          const lastLocal = local.candles[local.candles.length - 1];
          if (this.shouldSeedHotQuoteFromCandle(instrumentId, lastLocal, tfMs)) {
            this.upsertHotQuote({
              instrumentId,
              symbol: lastLocal.symbol,
              lastPrice: lastLocal.close,
            });
          }
        }
        if (!this.inFlightBackgroundRefreshes.has(swrKey) && !effectiveSignal?.aborted) {
          const bgBaselineCandles = local.candles;
          const prevTail = bgBaselineCandles[bgBaselineCandles.length - 1];
          const bgPromise = (async () => {
            try {
              const fetched = await startOrReuseBackfill();
              updateRangeWatermark();
              let { candles: nextCandles } = mergeAndPersistFetched(bgBaselineCandles, fetched, limit);
              if (isForexCleanupSeries && tfMs >= 180_000 && tfMs <= 86_400_000 && nextCandles.length > 0) {
                nextCandles = await this.reconcileForexLocalSlice({
                  candles: nextCandles,
                  instrumentId,
                  symbol,
                  timeframe: params.timeframe,
                  tfMs,
                  limit,
                  nowForHeal: getLastForexMarketActiveMs(Date.now(), symbol),
                });
              }
              if (nextCandles.length > 0) {
                const nextTail = nextCandles[nextCandles.length - 1];
                const changed =
                  nextCandles.length !== bgBaselineCandles.length ||
                  !prevTail ||
                  nextTail.openTimeMs !== prevTail.openTimeMs ||
                  nextTail.close !== prevTail.close ||
                  nextTail.high !== prevTail.high ||
                  nextTail.low !== prevTail.low ||
                  nextTail.volume !== prevTail.volume ||
                  nextTail.isComplete !== prevTail.isComplete;
                if (changed) {
                  this.liveBatcher?.pushCandlesReconciled({
                    instrumentId,
                    symbol: nextTail.symbol || symbol,
                    timeframe: params.timeframe,
                    candles: nextCandles,
                  });
                }
              }
            } catch {
              // Background SWR refresh failed gracefully — cached chart already rendered
            } finally {
              this.inFlightBackgroundRefreshes.delete(swrKey);
            }
          })();
          this.inFlightBackgroundRefreshes.set(swrKey, bgPromise);
        }
      } else {
        path = 'COLD_NETWORK';
        const netStartMs = performance.now();
        try {
          const fetched = await startOrReuseBackfill(effectiveSignal);
          if (effectiveSignal?.aborted) {
            throw this.createExternalSignalError();
          }
          updateRangeWatermark();
          const merged = mergeAndPersistFetched(isOlderPageEndGap ? [] : local.candles, fetched, limit);
          if (fetched.length > 0) {
            local = { candles: merged.candles, source: 'duckdb' };
            source = merged.source;
          }
        } catch (err) {
          if (effectiveSignal?.aborted) {
            throw err;
          }
          backfillError = err instanceof Error ? err.message : String(err);
        } finally {
          networkMs = performance.now() - netStartMs;
        }

        if (isForexCleanupSeries && isUnbounded && tfMs >= 180_000 && tfMs <= 86_400_000) {
          const r2StartMs = performance.now();
          local = {
            ...local,
            candles: await this.reconcileForexLocalSlice({
              candles: local.candles,
              instrumentId,
              symbol,
              timeframe: params.timeframe,
              tfMs,
              limit,
              nowForHeal: getLastForexMarketActiveMs(Date.now(), symbol),
            }),
          };
          reconcileMs += performance.now() - r2StartMs;
        }
      }
    }

    // Never stitch a disconnected multi-day stale older DuckDB island (e.g. Dec 5 directly onto Dec 22)
    // when an older pagination request (`endTimeMs`) could not bridge the gap up to `endTimeMs`.
    let blockedDisconnectedOlderPage = false;
    if (isOlderPageEndGap && hasTrailingGapToEndMs(local.candles)) {
      local = { candles: [], source: local.source };
      blockedDisconnectedOlderPage = true;
    }

    // Strict Contiguous Watermark Contract on unbounded loads: if a severe unhealed multi-bar
    // disconnected island (e.g. Dec 5 concatenated onto Dec 23 after an interrupted catch-up or 429)
    // still exists after backfill/reconcile, isolate the clean latest contiguous tail instead of
    // rendering an artificial vertical gap cliff!
    let trimmedDisconnectedIsland = false;
    if (isUnbounded && local.candles.length >= 2) {
      const sortedCheck = [...local.candles].sort((a, b) => a.openTimeMs - b.openTimeMs);
      const contiguous = extractLatestContiguousTail(
        sortedCheck,
        params.timeframe,
        instrumentId,
        symbol,
      );
      if (contiguous.hasDisconnectedIsland && contiguous.candles.length >= 2) {
        local = { candles: contiguous.candles, source: local.source };
        trimmedDisconnectedIsland = true;
      }
    }

    // Keep full sorted history with raw exchange-reported OHLC values
    // (never truncate valid continuous history or overwrite genuine session/news opens).
    const finalCandles =
      local.candles.length >= 2
        ? [...local.candles].sort((a, b) => a.openTimeMs - b.openTimeMs)
        : [...local.candles];

    if (finalCandles.length > 0 && typeof this.storage.continuityLedger?.recordVerifiedSeries === 'function') {
      this.storage.continuityLedger.recordVerifiedSeries(
        instrumentId,
        symbol,
        params.timeframe,
        finalCandles,
      );
    }

    const provider =
      finalCandles[0]?.provider ??
      (instrumentId.startsWith('EXNESS:')
        ? 'EXNESS_API'
        : instrumentId.includes(':')
          ? instrumentId.split(':')[0]
          : 'LOCAL');

    const totalMs = performance.now() - perfStartMs;
    const perf = {
      instrumentId,
      timeframe: params.timeframe,
      path,
      cacheMs,
      reconcileMs,
      networkMs,
      totalMs,
    };
    this.recordSwitchPerf(perf);

    return {
      instrumentId,
      symbol,
      provider,
      timeframe: params.timeframe,
      count: finalCandles.length,
      source,
      candles: finalCandles,
      hasMoreBefore: isOlderPagination
        ? Boolean(backfillError) || blockedDisconnectedOlderPage || finalCandles.length > 0
        : trimmedDisconnectedIsland || true,
      ...(backfillError && (finalCandles.length === 0 || isOlderPagination) ? { error: backfillError } : {}),
      perf: { path, cacheMs, reconcileMs, networkMs, totalMs },
    };
    } finally {
      if (!isLowPriorityRequest) {
        this.inFlightHighPriorityLoads = Math.max(0, this.inFlightHighPriorityLoads - 1);
      }
      if (params.ownerId && ownerController && this.activeSwitchControllers.get(params.ownerId) === ownerController) {
        this.activeSwitchControllers.delete(params.ownerId);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Time & Sales + Automatic Whale / Large Order Detection
  // ---------------------------------------------------------------------------

  public async getTimeSales(params: {
    instrumentId?: string;
    symbol: string;
    limit?: number;
    seedRecent?: boolean;
    startTimeMs?: number;
    endTimeMs?: number;
  }): Promise<Record<string, unknown>> {
    const instrumentId = this.normalizeInstrumentId(params.instrumentId, params.symbol);
    const symbol = this.extractSymbolFromInstrumentId(instrumentId, params.symbol);
    const limit = Math.max(1, Math.min(100_000, Math.floor(params.limit ?? 100)));
    const hasTimeRange = Number.isFinite(params.startTimeMs) || Number.isFinite(params.endTimeMs);

    let local = await this.storage.getTimeSales({
      instrumentId,
      limit,
      startTimeMs: params.startTimeMs,
      endTimeMs: params.endTimeMs,
    });
    const newestLocalMs = local.ticks.length > 0 ? local.ticks[0].timestampMs : 0;
    const isStale = newestLocalMs === 0 || Date.now() - newestLocalMs > 5_000;
    const isExnessBinanceCrypto =
      instrumentId.startsWith('EXNESS:') && (symbol === 'BTCUSD' || symbol === 'ETHUSD');
    const upstreamTradeInstrumentId = isExnessBinanceCrypto ? `BINANCE_SPOT:${symbol}T` : instrumentId;
    const upstreamTradeSymbol = isExnessBinanceCrypto ? `${symbol}T` : symbol;
    const adapter = this.findAdapter(upstreamTradeInstrumentId);

    if (!hasTimeRange && params.seedRecent !== false && adapter && (local.ticks.length < Math.min(limit, 10) || isStale)) {
      const flightKey = `${instrumentId}::${limit}`;
      let inflight = this.inFlightTradeBackfills.get(flightKey);
      if (!inflight) {
        inflight = adapter
          .fetchRecentTrades({
            instrumentId: upstreamTradeInstrumentId,
            symbol: upstreamTradeSymbol,
            limit: Math.min(limit, 500),
          })
          .then((ticks) =>
            isExnessBinanceCrypto
              ? ticks.map((t) => ({ ...t, instrumentId, symbol, provider: 'BINANCE_SPOT' }))
              : ticks,
          )
          .finally(() => {
            this.inFlightTradeBackfills.delete(flightKey);
          });
        this.inFlightTradeBackfills.set(flightKey, inflight);
      }

      try {
        const fetched = await inflight;
        const freshTicks = this.filterNewTicks(instrumentId, fetched);
        if (freshTicks.length > 0) {
          this.storage.ingestTimeSales(freshTicks, {
            autoDetectLargeOrderThreshold: this.resolveLargeOrderThreshold(
              instrumentId,
              freshTicks[0]?.provider,
            ),
          });
          const newest = freshTicks[freshTicks.length - 1];
          this.upsertHotQuote({
            instrumentId,
            symbol: newest.symbol,
            lastPrice: newest.price,
          });
          // Do NOT broadcast historical REST seed snapshots as live IPC trade/whale alerts!
          local = await this.storage.getTimeSales({ instrumentId, limit });
        }
      } catch {
        // Offline or transient error: return cached ticks
      }
    }

    const provider =
      local.ticks[0]?.provider ??
      (isExnessBinanceCrypto
        ? 'BINANCE_SPOT'
        : instrumentId.startsWith('EXNESS:')
          ? 'EXNESS_API'
          : instrumentId.includes(':')
            ? instrumentId.split(':')[0]
            : 'LOCAL');
    const productType = this.inferProductType(instrumentId, provider);
    const isExnessQuoteOnly =
      !isExnessBinanceCrypto &&
      (adapter?.id === 'EXNESS_API' || provider === 'EXNESS_API' || provider === 'EXNESS');
    const isFyers = adapter?.id === 'FYERS' || provider === 'FYERS';
    const fyersAdapter = isFyers ? this.getFyersAdapter() : null;
    const fyersUnauthed = isFyers && (!fyersAdapter || !fyersAdapter.hasActiveAuth());
    const fyersIndex = isFyers && productType === 'INDEX';
    const isUnavailable = isExnessQuoteOnly || fyersUnauthed || fyersIndex;
    const receiveNowMs = Date.now();

    const trades = local.ticks.map((t) => ({
      tradeId: t.tradeId,
      hasExplicitTradeId: true,
      instrumentId: t.instrumentId,
      symbol: t.symbol,
      provider: t.provider,
      productType,
      price: t.price,
      quantity: t.qty,
      timestampMs: t.timestampMs,
      receiveTimestampMs: receiveNowMs,
      aggressorSide: t.side === 'BUY' || t.side === 'SELL' ? t.side : 'UNCLASSIFIED',
      isOutOfOrder: false,
      isDelayed: false,
      source: local.source,
    }));

    return {
      instrumentId,
      symbol,
      provider,
      productType,
      available: !isUnavailable || trades.length > 0,
      reason:
        isUnavailable && trades.length === 0
          ? fyersIndex
            ? 'NSE/BSE cash indices are quote-only without executed tape. Select a Stock or Futures contract.'
            : fyersUnauthed
              ? 'Connect FYERS App ID & Access Token in Account → FYERS Settings for live NSE/BSE Quote-Rule Time & Sales.'
              : 'Exness OTC Forex/CFD is a quote-only feed without exchange trade tape.'
          : null,
      count: trades.length,
      source: local.source,
      trades,
    };
  }

  private filterNewTicks(instrumentId: string, ticks: TimeSalesTick[]): TimeSalesTick[] {
    if (ticks.length === 0) return [];
    const wm = this.lastTradeWatermark.get(instrumentId);

    // Zero-alloc hot-path for single live WebSocket ticks (avoids array copy + sort + Set clone)
    if (ticks.length === 1) {
      const t = ticks[0];
      const tid = String(t.tradeId);
      if (!wm) {
        if (this.lastTradeWatermark.size >= this.maxTradeWatermarkEntries) {
          const oldest = this.lastTradeWatermark.keys().next().value;
          if (oldest !== undefined) this.lastTradeWatermark.delete(oldest);
        }
        this.lastTradeWatermark.set(instrumentId, {
          maxMs: t.timestampMs,
          seenIdsAtMaxMs: new Set([tid]),
        });
        return ticks;
      }
      if (t.timestampMs > wm.maxMs) {
        wm.maxMs = t.timestampMs;
        wm.seenIdsAtMaxMs.clear();
        wm.seenIdsAtMaxMs.add(tid);
        return ticks;
      }
      if (t.timestampMs === wm.maxMs && !wm.seenIdsAtMaxMs.has(tid)) {
        wm.seenIdsAtMaxMs.add(tid);
        return ticks;
      }
      return [];
    }

    const sorted = [...ticks].sort((a, b) => a.timestampMs - b.timestampMs);
    const lastMs = wm?.maxMs ?? 0;
    const seenAtMax = wm?.seenIdsAtMaxMs ?? new Set<string>();

    const fresh: TimeSalesTick[] = [];
    for (const t of sorted) {
      if (lastMs === 0 || t.timestampMs > lastMs) {
        fresh.push(t);
      } else if (t.timestampMs === lastMs && !seenAtMax.has(String(t.tradeId))) {
        fresh.push(t);
      }
    }

    const maxTs = Math.max(lastMs, sorted[sorted.length - 1].timestampMs);
    const nextSeen = maxTs === lastMs ? seenAtMax : new Set<string>();
    for (const t of sorted) {
      if (t.timestampMs === maxTs) {
        nextSeen.add(String(t.tradeId));
      }
    }

    if (wm) {
      wm.maxMs = maxTs;
      wm.seenIdsAtMaxMs = nextSeen;
    } else {
      if (this.lastTradeWatermark.size >= this.maxTradeWatermarkEntries) {
        const oldest = this.lastTradeWatermark.keys().next().value;
        if (oldest !== undefined) {
          this.lastTradeWatermark.delete(oldest);
        }
      }
      this.lastTradeWatermark.set(instrumentId, { maxMs: maxTs, seenIdsAtMaxMs: nextSeen });
    }
    return fresh;
  }

  // ---------------------------------------------------------------------------
  // L2 Order Book (Short-TTL REST Snapshot Cache + Manual Resync)
  // ---------------------------------------------------------------------------

  public async getOrderBook(params: {
    instrumentId?: string;
    symbol: string;
    depth?: number;
    aggregationStep?: number;
    forceRefresh?: boolean;
  }): Promise<OrderBookSnapshotDTO> {
    const instrumentId = this.normalizeInstrumentId(params.instrumentId, params.symbol);
    const symbol = this.extractSymbolFromInstrumentId(instrumentId, params.symbol);
    const depth = Math.max(5, Math.min(5_000, Math.floor(params.depth ?? 50)));
    const aggregationStep = params.aggregationStep ?? 0;
    const cacheKey = `${instrumentId}::${depth}::${aggregationStep}`;
    const effectiveTtlMs = depth > 1_000 ? Math.max(this.orderBookTtlMs, 4_000) : this.orderBookTtlMs;

    // Fast-path for wide-range clustered queries when Binance WS local book already holds deep synced depth
    if (
      !params.forceRefresh &&
      aggregationStep > 0 &&
      this.wsEngine &&
      (instrumentId.startsWith('BINANCE_SPOT:') || instrumentId.startsWith('BINANCE_FUTURES:'))
    ) {
      const minRawLevels = Math.min(Math.floor(depth * 0.5), 500);
      const localAgg = this.wsEngine.getAggregatedOrderBook(
        instrumentId,
        aggregationStep,
        minRawLevels,
      );
      if (localAgg) {
        return localAgg;
      }
    }

    const cached = this.orderBookCache.get(cacheKey);
    if (!params.forceRefresh && cached && Date.now() - cached.fetchedAtMs < effectiveTtlMs) {
      return cached.snapshot;
    }

    const isExnessBinanceCrypto =
      instrumentId.startsWith('EXNESS:') && (symbol === 'BTCUSD' || symbol === 'ETHUSD');
    const upstreamBookInstrumentId = isExnessBinanceCrypto ? `BINANCE_SPOT:${symbol}T` : instrumentId;
    const upstreamBookSymbol = isExnessBinanceCrypto ? `${symbol}T` : symbol;
    const adapter = this.findAdapter(upstreamBookInstrumentId);
    if (adapter) {
      try {
        const rawSnapshot = await adapter.fetchOrderBook({
          instrumentId: upstreamBookInstrumentId,
          symbol: upstreamBookSymbol,
          depth,
          aggregationStep,
        });
        const snapshot: OrderBookSnapshotDTO = isExnessBinanceCrypto
          ? {
              ...rawSnapshot,
              instrumentId,
              symbol,
              provider: 'BINANCE_SPOT',
            }
          : rawSnapshot;
        if (aggregationStep <= 0) {
          this.captureDepthSnapshot(snapshot);
        }
        this.putOrderBookCache(cacheKey, { snapshot, fetchedAtMs: Date.now() });
        if (
          aggregationStep <= 0 &&
          this.wsEngine &&
          (instrumentId.startsWith('BINANCE_SPOT:') || instrumentId.startsWith('BINANCE_FUTURES:')) &&
          typeof snapshot.sequence === 'number' &&
          snapshot.sequence > 0
        ) {
          this.wsEngine.seedOrderBookSnapshot(instrumentId, snapshot, snapshot.sequence);
        }
        if (snapshot.bestBid !== null || snapshot.bestAsk !== null) {
          this.upsertHotQuote({
            instrumentId,
            symbol,
            lastPrice: snapshot.midpoint ?? snapshot.bestBid ?? snapshot.bestAsk ?? 0,
            bid: snapshot.bestBid ?? undefined,
            ask: snapshot.bestAsk ?? undefined,
          });
        }
        if (aggregationStep <= 0) {
          this.liveBatcher?.pushOrderBookUpdate(snapshot);
        }
        return snapshot;
      } catch (err) {
        if (cached) {
          return {
            ...cached.snapshot,
            status: 'STALE',
            statusReason: err instanceof Error ? err.message : String(err),
          };
        }
      }
    }

    const provider = instrumentId.startsWith('EXNESS:')
      ? 'EXNESS_API'
      : instrumentId.includes(':')
        ? instrumentId.split(':')[0]
        : 'LOCAL';
    return {
      instrumentId,
      symbol,
      provider,
      productType: this.inferProductType(instrumentId, provider),
      tickSize: aggregationStep > 0 ? aggregationStep : 0.01,
      status: 'UNAVAILABLE',
      statusReason: adapter ? 'Order book request failed' : 'No REST adapter configured for provider',
      sequence: null,
      exchangeTimestampMs: null,
      updatedAtMs: Date.now(),
      requestedDepth: depth,
      supportedMaxDepth: 500,
      aggregationStep,
      rawBidCount: 0,
      rawAskCount: 0,
      bestBid: null,
      bestAsk: null,
      spread: null,
      spreadPct: null,
      midpoint: null,
      totalBidQty: 0,
      totalAskQty: 0,
      bids: [],
      asks: [],
      metrics: {
        snapshotCount: 0,
        updateCount: 0,
        gapResyncCount: 0,
        staleEventsCount: 0,
      },
    };
  }

  public async resyncOrderBook(params: {
    instrumentId?: string;
    symbol: string;
    depth?: number;
    aggregationStep?: number;
  }): Promise<OrderBookSnapshotDTO> {
    return this.getOrderBook({ ...params, forceRefresh: true });
  }

  public async getMultiVenueWideBook(params: {
    instrumentId?: string;
    symbol?: string;
    dataProvider?: string;
    forceRefresh?: boolean;
  }): Promise<WideLiquidityBookSnapshotDTO | null> {
    return this.wideBookService.getWideBook(params);
  }

  // ---------------------------------------------------------------------------
  // Lease-Based Active HTTP Poller (Zero WebSockets, Zero Idle Traffic)
  // ---------------------------------------------------------------------------

  public subscribe(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: string;
    ownerId?: string;
    autoBackfill?: boolean;
    streamType?: string;
    reason?: string;
  }): Record<string, unknown> {
    const instrumentId = this.normalizeInstrumentId(params.instrumentId, params.symbol);
    const symbol = this.extractSymbolFromInstrumentId(instrumentId, params.symbol);
    const timeframe = params.timeframe || '1m';
    const ownerId = params.ownerId || 'default-renderer';
    const key = `${instrumentId}::${timeframe}`;
    const adapter = this.findAdapter(instrumentId);
    const provider = instrumentId.startsWith('EXNESS:')
      ? 'EXNESS_API'
      : instrumentId.includes(':')
        ? instrumentId.split(':')[0]
        : 'LOCAL';
    const productType = this.inferProductType(instrumentId, provider);
    const channelName = `${symbol.toLowerCase()}@kline_${timeframe}`;
    const streamState = adapter ? 'CONNECTED' : 'DISCONNECTED';
    const wantsBook =
      String(params.streamType ?? '').toUpperCase().includes('BOOK') ||
      String(params.streamType ?? '').toUpperCase().includes('DEPTH') ||
      String(params.reason ?? '').toLowerCase().includes('orderbook');
    const wantsTrades =
      provider !== 'FYERS' ||
      String(params.streamType ?? '').toUpperCase().includes('TRADES') ||
      String(params.streamType ?? '').toUpperCase().includes('FOOTPRINT') ||
      String(params.reason ?? '').toLowerCase().includes('timesales');

    let entry = this.activeLeases.get(key);
    if (!entry) {
      entry = {
        key,
        instrumentId,
        symbol,
        timeframe,
        owners: new Set<string>(),
        bookOwners: new Set<string>(),
        tradeOwners: new Set<string>(),
        includeOrderBook: wantsBook,
        includeTrades: wantsTrades,
        lastPolledAtMs: 0,
        lastCandleOpenMs: 0,
        firstErrorAtMs: 0,
        nextRetryAtMs: 0,
        forceGapHeal: false,
        emittedReconnecting: false,
        lastError: null,
        consecutiveErrors: 0,
      };
      this.activeLeases.set(key, entry);
    }
    entry.owners.add(ownerId);
    if (wantsBook) {
      entry.bookOwners.add(ownerId);
    }
    if (wantsTrades) {
      entry.tradeOwners.add(ownerId);
    }
    entry.includeOrderBook = entry.bookOwners.size > 0;
    entry.includeTrades = entry.tradeOwners.size > 0;

    this.syncWsLeases();

    if (this.enableAutoPoll && adapter) {
      this.ensurePollerRunning();
      // Trigger an immediate initial poll so live candles & trades start streaming right away
      void this.pollActiveSubscriptions();
    }

    this.liveBatcher?.pushStreamStatusChanged({
      state: streamState,
      provider,
      productType,
      channelName,
      error: null,
      adapterStatus: {
        state: streamState,
        active_channels: [channelName],
        last_error: null,
      },
    });

    return {
      status: 'OK',
      streamState,
      channelName,
      mode: 'http_rest_poller',
      instrumentId,
      symbol,
      timeframe,
      provider,
      productType,
      activeLeases: this.activeLeases.size,
    };
  }

  public unsubscribe(params: {
    instrumentId: string;
    timeframe?: string;
    ownerId?: string;
  }): Record<string, unknown> {
    const normId = this.normalizeInstrumentId(params.instrumentId, params.instrumentId);
    for (const [key, entry] of this.activeLeases.entries()) {
      if (entry.instrumentId !== normId) continue;
      if (params.timeframe && entry.timeframe !== params.timeframe) continue;
      if (params.ownerId) {
        entry.owners.delete(params.ownerId);
        entry.bookOwners.delete(params.ownerId);
        entry.tradeOwners.delete(params.ownerId);
        entry.includeOrderBook = entry.bookOwners.size > 0;
        entry.includeTrades = entry.tradeOwners.size > 0;
      } else {
        entry.owners.clear();
        entry.bookOwners.clear();
        entry.tradeOwners.clear();
        entry.includeOrderBook = false;
        entry.includeTrades = false;
      }
      if (entry.owners.size === 0) {
        this.activeLeases.delete(key);
        this.latestLiveCandleByLease.delete(key);
      }
    }
    if (this.activeLeases.size === 0) {
      this.stopPoller();
    }
    this.syncWsLeases();
    return { status: 'OK', instrumentId: normId, activeLeases: this.activeLeases.size };
  }

  public releaseOwnerLeases(params: {
    ownerId: string;
    instrumentId?: string;
    timeframe?: string;
  }): Record<string, unknown> {
    const normId = params.instrumentId ? this.normalizeInstrumentId(params.instrumentId, params.instrumentId) : null;
    for (const [key, entry] of this.activeLeases.entries()) {
      if (normId && entry.instrumentId !== normId) continue;
      if (params.timeframe && entry.timeframe !== params.timeframe) continue;
      entry.owners.delete(params.ownerId);
      entry.bookOwners.delete(params.ownerId);
      entry.tradeOwners.delete(params.ownerId);
      entry.includeOrderBook = entry.bookOwners.size > 0;
      entry.includeTrades = entry.tradeOwners.size > 0;
      if (entry.owners.size === 0) {
        this.activeLeases.delete(key);
        this.latestLiveCandleByLease.delete(key);
      }
    }
    if (this.activeLeases.size === 0) {
      this.stopPoller();
    }
    this.syncWsLeases();
    return { status: 'OK', ownerId: params.ownerId, activeLeases: this.activeLeases.size };
  }

  public releaseAllLeases(): void {
    this.activeLeases.clear();
    this.latestLiveCandleByLease.clear();
    this.lastTradeTickAtMsByInstrument.clear();
    this.stopPoller();
    this.syncWsLeases();
  }

  public getStreamStatus(): Record<string, unknown> {
    const spotSubs: string[] = [];
    const futSubs: string[] = [];
    const activeViewTimeframes: Record<string, string[]> = {};
    const leases = Array.from(this.activeLeases.values());
    const allReconnecting = leases.length > 0 && leases.every((e) => e.emittedReconnecting);

    for (const entry of leases) {
      if (entry.instrumentId.includes('_FUTURES:') || entry.instrumentId.includes(':FUTURES:')) {
        futSubs.push(entry.instrumentId);
      } else {
        spotSubs.push(entry.instrumentId);
      }
      const list = activeViewTimeframes[entry.instrumentId] ?? [];
      if (!list.includes(entry.timeframe)) list.push(entry.timeframe);
      activeViewTimeframes[entry.instrumentId] = list;
    }

    const wsTel = this.wsEngine?.getTelemetry() ?? null;
    const coinDcxWsTel = this.coinDcxWsEngine?.getTelemetry() ?? null;
    const fyersWsTel = this.fyersWsEngine?.getTelemetry() ?? null;
    const wsConnected =
      (wsTel !== null && (wsTel.spotState === 'CONNECTED' || wsTel.futuresState === 'CONNECTED')) ||
      coinDcxWsTel?.state === 'CONNECTED' ||
      fyersWsTel?.state === 'CONNECTED';

    return {
      state: allReconnecting ? 'RECONNECTING' : 'CONNECTED',
      transport: wsConnected ? 'HYBRID_WS_REST' : 'HTTP_REST_POLLER',
      connected: !allReconnecting,
      subscriptions: this.activeLeases.size,
      totalPollsCompleted: this.totalPollsCompleted,
      totalGapHeals: this.totalGapHeals,
      lastRecoveredAtMs: this.lastRecoveredAtMs,
      activeViewTimeframes,
      ws: wsTel,
      spot: {
        product_type: 'SPOT',
        state: allReconnecting ? 'RECONNECTING' : 'CONNECTED',
        endpoint: wsTel?.spotState === 'CONNECTED' ? 'wss://stream.binance.com:9443' : 'https://api.binance.com',
        active_subscriptions: spotSubs,
      },
      futures: {
        product_type: 'FUTURES',
        state: allReconnecting ? 'RECONNECTING' : 'CONNECTED',
        endpoint: wsTel?.futuresState === 'CONNECTED' ? 'wss://fstream.binance.com/market/stream' : 'https://fapi.binance.com',
        active_subscriptions: futSubs,
      },
    };
  }

  public getStreamLeases(): Record<string, unknown> {
    const leases = Array.from(this.activeLeases.values()).map((entry) => ({
      key: entry.key,
      instrumentId: entry.instrumentId,
      symbol: entry.symbol,
      timeframe: entry.timeframe,
      owners: Array.from(entry.owners),
      lastPolledAtMs: entry.lastPolledAtMs,
      lastError: entry.lastError,
    }));
    return { count: leases.length, leases };
  }

  private ensurePollerRunning(): void {
    if (this.pollTimer || this.activeLeases.size === 0) return;
    this.pollTimer = setInterval(() => {
      void this.pollActiveSubscriptions();
    }, this.pollIntervalMs);
    if (typeof (this.pollTimer as { unref?: () => void }).unref === 'function') {
      (this.pollTimer as { unref: () => void }).unref();
    }
  }

  private stopPoller(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  /**
   * Called immediately when OS wakes from sleep/unlock or browser regains network connectivity.
   * Clears dead-host circuit breakers, drops backoff cooldowns, and triggers immediate gap-heal polls.
   */
  public async handleNetworkResume(_reason = 'network_online'): Promise<number> {
    for (const adapter of this.adapters) {
      adapter.resetCircuitBreakers?.();
    }
    this.wideBookService.resetCooldowns();
    this.backfilledRangeWatermark.clear();
    this.wsEngine?.forceReconnectAll();
    this.coinDcxWsEngine?.forceReconnect();
    this.fyersWsEngine?.forceReconnect();
    for (const entry of this.activeLeases.values()) {
      entry.nextRetryAtMs = 0;
      entry.forceGapHeal = true;
    }
    if (!this.storage.isStarted() || this.activeLeases.size === 0) {
      return 0;
    }
    return this.pollActiveSubscriptions({ force: true });
  }

  /** Execute one deterministic HTTP REST poll sweep for all active eligible leases (per-lease non-blocking). */
  public async pollActiveSubscriptions(options?: { force?: boolean }): Promise<number> {
    if (this.activeLeases.size === 0 || !this.storage.isStarted()) {
      return 0;
    }
    const nowBeforeSweepMs = Date.now();
    const force = Boolean(options?.force);
    const eligibleEntries = Array.from(this.activeLeases.values()).filter(
      (entry) =>
        !this.inFlightLeases.has(entry.key) &&
        (force || entry.nextRetryAtMs <= nowBeforeSweepMs),
    );
    if (eligibleEntries.length === 0) {
      return 0;
    }

    let polledCount = 0;
    const polledInstrumentsForTrades = new Set<string>();
    const polledInstrumentsForBook = new Set<string>();

    // Shared Multi-Chart Stream Coordination:
    // When multiple active EXNESS panes watch the SAME symbol on different timeframes
    // (e.g., 4-layout AUDUSD 3m / 15m / 1h / 4h), elect the lowest-timeframe healthy lease
    // to execute ONE upstream poll and fan out its exact live price to all sibling panes!
    const primaryExnessLeaseKeyByInst = new Map<string, string>();
    const sharedExnessTickResolvers = new Map<
      string,
      {
        promise: Promise<{ price: number; timestampMs: number; source: string } | null>;
        resolve: (tick: { price: number; timestampMs: number; source: string } | null) => void;
      }
    >();
    const exnessEligibleByInst = new Map<string, ActiveLeaseEntry[]>();
    for (const entry of eligibleEntries) {
      if (!entry.instrumentId.startsWith('EXNESS:')) continue;
      const list = exnessEligibleByInst.get(entry.instrumentId);
      if (list) list.push(entry);
      else exnessEligibleByInst.set(entry.instrumentId, [entry]);
    }
    for (const [instId, leases] of exnessEligibleByInst.entries()) {
      if (leases.length < 2) continue;
      const sorted = [...leases].sort((a, b) => getTimeframeMs(a.timeframe) - getTimeframeMs(b.timeframe));
      primaryExnessLeaseKeyByInst.set(instId, sorted[0].key);
      let resolveFn: (tick: { price: number; timestampMs: number; source: string } | null) => void = () => {};
      const promise = new Promise<{ price: number; timestampMs: number; source: string } | null>((r) => {
        resolveFn = r;
      });
      sharedExnessTickResolvers.set(instId, { promise, resolve: resolveFn });
    }

    await Promise.allSettled(
      eligibleEntries.map(async (entry) => {
        const adapter = this.findAdapter(entry.instrumentId);
        if (!adapter) return;
        this.inFlightLeases.add(entry.key);
        try {
          const provider = entry.instrumentId.startsWith('EXNESS:')
            ? 'EXNESS_API'
            : entry.instrumentId.includes(':')
              ? entry.instrumentId.split(':')[0]
              : 'LOCAL';
          const productType = this.inferProductType(entry.instrumentId, provider);
          const channelName = `${entry.symbol.toLowerCase()}@kline_${entry.timeframe}`;
          const tfMs = getTimeframeMs(entry.timeframe);
          const nowBeforePollMs = Date.now();

          // Seed lastCandleOpenMs from storage if not yet recorded on this lease
          if (entry.lastCandleOpenMs === 0) {
            const cachedRes = await this.storage.getCandles({
              instrumentId: entry.instrumentId,
              symbol: entry.symbol,
              timeframe: entry.timeframe,
              limit: 1,
            });
            if (cachedRes.candles.length > 0) {
              entry.lastCandleOpenMs = cachedRes.candles[cachedRes.candles.length - 1].openTimeMs;
            }
          }

          // Determine whether a wake/outage/error requires wider gap-heal fetch (up to 5,000 bars)
          const wallClockGapMs =
            entry.lastPolledAtMs > 0 ? nowBeforePollMs - entry.lastPolledAtMs : 0;
          const hadOutage =
            entry.forceGapHeal ||
            entry.consecutiveErrors > 0 ||
            wallClockGapMs >= Math.min(Math.max(tfMs, 10_000), 15_000);
          const initialLimit = hadOutage
            ? Math.min(5_000, Math.max(12, Math.ceil(wallClockGapMs / Math.max(1_000, tfMs)) + entry.consecutiveErrors * 2 + 5))
            : 3;

          // Hybrid WS/REST Yield: When native push WS is actively delivering fresh ticks/klines/depth,
          // skip redundant 1s REST polls while preserving REST as automatic gap-heal & outage fallback.
          const isBinanceLease =
            entry.instrumentId.startsWith('BINANCE_SPOT:') ||
            entry.instrumentId.startsWith('BINANCE_FUTURES:');
          const isCoinDcxLease =
            entry.instrumentId.startsWith('COINDCX_SPOT:') ||
            entry.instrumentId.startsWith('COINDCX_FUTURES:');
          const isFyersLease = entry.instrumentId.startsWith('FYERS:');
          const binanceWsFresh =
            isBinanceLease &&
            !force &&
            !hadOutage &&
            Boolean(this.wsEngine?.isInstrumentFresh(entry.instrumentId, 8_000));
          const coinDcxWsFresh =
            isCoinDcxLease &&
            !force &&
            !hadOutage &&
            Boolean(this.coinDcxWsEngine?.isInstrumentFresh(entry.instrumentId, 8_000));
          const fyersWsFresh =
            isFyersLease &&
            !force &&
            !hadOutage &&
            Boolean(this.fyersWsEngine?.isInstrumentFresh(entry.instrumentId, 8_000));

          const binanceProductType: 'SPOT' | 'FUTURES' = entry.instrumentId.startsWith('BINANCE_FUTURES:')
            ? 'FUTURES'
            : 'SPOT';
          const skipRestCandles =
            (binanceWsFresh && isBinanceWsNativeTimeframe(entry.timeframe, binanceProductType)) ||
            (coinDcxWsFresh && isCoinDcxWsNativeTimeframe(entry.timeframe));
          const skipRestTrades = binanceWsFresh || coinDcxWsFresh || fyersWsFresh;
          const skipRestBook =
            (binanceWsFresh && Boolean(this.wsEngine?.isOrderBookSynced(entry.instrumentId))) ||
            coinDcxWsFresh;

          const shouldPollTrades =
            !skipRestTrades && entry.includeTrades && !polledInstrumentsForTrades.has(entry.instrumentId);
          if (shouldPollTrades) polledInstrumentsForTrades.add(entry.instrumentId);

          const shouldPollBook =
            !skipRestBook && entry.includeOrderBook && !polledInstrumentsForBook.has(entry.instrumentId);
          if (shouldPollBook) polledInstrumentsForBook.add(entry.instrumentId);

          const isLeaseActive = (): boolean => this.activeLeases.get(entry.key) === entry;

          const candleTask = async (): Promise<void> => {
            if (skipRestCandles || !isLeaseActive()) return;
            // Skip duplicate poll when a primary switch or SWR background refresh for this lease is already in flight
            if (
              this.inFlightBackgroundRefreshes.has(entry.key) ||
              Array.from(this.inFlightCandleBackfills.keys()).some((k) =>
                k.startsWith(`${entry.instrumentId}::${entry.timeframe}::`),
              )
            ) {
              return;
            }
            // Skip redundant live Dukascopy REST polls on Forex pairs while the global FX market is closed
            // (weekend Fri 17:00 NY -> Sun 17:00 NY OR major FX holidays Christmas / New Year's Day)
            if (
              provider === 'EXNESS_API' &&
              !force &&
              entry.lastCandleOpenMs > 0 &&
              isForexClosedOrHolidayAtMs(Date.now(), entry.symbol)
            ) {
              return;
            }
            try {
              const prevKnownOpenMs = entry.lastCandleOpenMs;
              const boundedHealStartMs = prevKnownOpenMs > 0 ? prevKnownOpenMs : undefined;
              const exnessAdapterRef =
                provider === 'EXNESS_API'
                  ? (adapter as {
                      getDukascopyRateLimitRemainingMs?: () => number;
                      tickCandleWithSwissquote?: (
                        inst: string,
                        tf: string,
                        seedCandles: StoredCandle[],
                      ) => Promise<StoredCandle[] | null>;
                    })
                  : null;
              let candles: StoredCandle[] = [];
              const sharedPrimaryKey = primaryExnessLeaseKeyByInst.get(entry.instrumentId);
              const sharedTickChannel = sharedExnessTickResolvers.get(entry.instrumentId);
              const isSharedExnessPrimary = sharedPrimaryKey === entry.key;
              const canConsumeSharedExnessTick =
                provider === 'EXNESS_API' &&
                Boolean(sharedTickChannel) &&
                !isSharedExnessPrimary &&
                !hadOutage &&
                !force &&
                initialLimit <= 3 &&
                entry.lastCandleOpenMs > 0;

              if (canConsumeSharedExnessTick && sharedTickChannel) {
                const sharedTick = await sharedTickChannel.promise;
                if (sharedTick && Number.isFinite(sharedTick.price) && sharedTick.price > 0) {
                  const seedRes = await this.storage.getCandles({
                    instrumentId: entry.instrumentId,
                    symbol: entry.symbol,
                    timeframe: entry.timeframe,
                    limit: 2,
                  });
                  const alignedSeeds =
                    isForexNySeries(entry.instrumentId, provider, productType) &&
                    isForexMultiHourIntervalMs(tfMs)
                      ? seedRes.candles.filter((c) => isAlignedForexMultiHourOpenMs(c.openTimeMs, tfMs))
                      : seedRes.candles;
                  const lastSeed = alignedSeeds[alignedSeeds.length - 1];
                  if (lastSeed && tfMs > 0) {
                    const { scheduleMode, tzOffsetMs } = resolveScheduleModeForInstrument(
                      entry.instrumentId,
                      entry.symbol,
                    );
                    const targetBucketOpen = alignTimeframeBucketOpenMs(
                      sharedTick.timestampMs,
                      entry.timeframe,
                      tfMs,
                      tzOffsetMs,
                      scheduleMode,
                    );
                    const targetBucketClose = computeTimeframeBucketCloseMs(
                      targetBucketOpen,
                      entry.timeframe,
                      tfMs,
                      scheduleMode,
                    );
                    if (targetBucketOpen === lastSeed.openTimeMs) {
                      const updated: StoredCandle = {
                        ...lastSeed,
                        high: Math.max(lastSeed.high, sharedTick.price),
                        low: Math.min(lastSeed.low, sharedTick.price),
                        close: sharedTick.price,
                        isComplete: targetBucketClose <= sharedTick.timestampMs,
                        updatedAtMs: sharedTick.timestampMs,
                      };
                      candles = [updated];
                    } else if (targetBucketOpen > lastSeed.openTimeMs && targetBucketOpen <= lastSeed.openTimeMs + tfMs * 2) {
                      const prevClosed: StoredCandle = {
                        ...lastSeed,
                        isComplete: true,
                        updatedAtMs: sharedTick.timestampMs,
                      };
                      const rolled: StoredCandle = {
                        instrumentId: entry.instrumentId,
                        symbol: entry.symbol,
                        provider,
                        productType,
                        timeframe: entry.timeframe,
                        openTimeMs: targetBucketOpen,
                        open: lastSeed.close,
                        high: Math.max(lastSeed.close, sharedTick.price),
                        low: Math.min(lastSeed.close, sharedTick.price),
                        close: sharedTick.price,
                        volume: 0,
                        tradeCount: 1,
                        isComplete: false,
                        source: sharedTick.source,
                        updatedAtMs: sharedTick.timestampMs,
                      };
                      candles = [prevClosed, rolled];
                    }
                  }
                }
              }

              // If Dukascopy freeserv is cooling down from HTTP 429, keep the Forex chart 100% LIVE
              // using Swissquote zero-delay BBO overlaid on local DuckDB/HotCache candles!
              const dukaRateLimitedNow =
                Boolean(exnessAdapterRef?.getDukascopyRateLimitRemainingMs) &&
                (exnessAdapterRef!.getDukascopyRateLimitRemainingMs!() > 0);
              if (candles.length === 0 && dukaRateLimitedNow && exnessAdapterRef?.tickCandleWithSwissquote) {
                const seedRes = await this.storage.getCandles({
                  instrumentId: entry.instrumentId,
                  symbol: entry.symbol,
                  timeframe: entry.timeframe,
                  limit: 3,
                });
                const swissTicked = await exnessAdapterRef.tickCandleWithSwissquote(
                  entry.instrumentId,
                  entry.timeframe,
                  seedRes.candles,
                );
                if (swissTicked && swissTicked.length > 0) {
                  candles = swissTicked;
                }
              }

              if (candles.length === 0) {
                try {
                  candles =
                    initialLimit > 1000
                      ? await this.fetchPagedCandles({
                          adapter,
                          instrumentId: entry.instrumentId,
                          symbol: entry.symbol,
                          timeframe: entry.timeframe,
                          tfMs,
                          targetBars: initialLimit,
                          startTimeMs: boundedHealStartMs,
                        })
                      : await adapter.fetchCandles({
                          instrumentId: entry.instrumentId,
                          symbol: entry.symbol,
                          timeframe: entry.timeframe,
                          limit: initialLimit,
                        });
                } catch (fetchErr) {
                  const errMsg = fetchErr instanceof Error ? fetchErr.message : String(fetchErr);
                  if (
                    exnessAdapterRef?.tickCandleWithSwissquote &&
                    /\b429\b|too many requests|rate limited/i.test(errMsg)
                  ) {
                    const seedRes = await this.storage.getCandles({
                      instrumentId: entry.instrumentId,
                      symbol: entry.symbol,
                      timeframe: entry.timeframe,
                      limit: 3,
                    });
                    const alignedSeeds =
                      isForexNySeries(entry.instrumentId, provider, productType) &&
                      isForexMultiHourIntervalMs(tfMs)
                        ? seedRes.candles.filter((c) => isAlignedForexMultiHourOpenMs(c.openTimeMs, tfMs))
                        : seedRes.candles;
                    const swissTicked = await exnessAdapterRef.tickCandleWithSwissquote(
                      entry.instrumentId,
                      entry.timeframe,
                      alignedSeeds,
                    );
                    if (swissTicked && swissTicked.length > 0) {
                      candles = swissTicked;
                    } else {
                      throw fetchErr;
                    }
                  } else {
                    throw fetchErr;
                  }
                }
              }

              // Auto-Gap Self-Heal: if `limit: 3` jumped forward over missed bars, immediately fetch the bridge bars (up to 5,000)!
              if (
                candles.length > 0 &&
                initialLimit <= 3 &&
                prevKnownOpenMs > 0 &&
                candles[0].openTimeMs > prevKnownOpenMs + tfMs
              ) {
                const latestOpenMs = candles[candles.length - 1].openTimeMs;
                const bridgeBars = Math.min(5_000, Math.max(10, Math.ceil((latestOpenMs - prevKnownOpenMs) / Math.max(1_000, tfMs)) + 3));
                try {
                  const healed =
                    bridgeBars > 1000
                      ? await this.fetchPagedCandles({
                          adapter,
                          instrumentId: entry.instrumentId,
                          symbol: entry.symbol,
                          timeframe: entry.timeframe,
                          tfMs,
                          targetBars: bridgeBars,
                          startTimeMs: boundedHealStartMs,
                        })
                      : await adapter.fetchCandles({
                          instrumentId: entry.instrumentId,
                          symbol: entry.symbol,
                          timeframe: entry.timeframe,
                          limit: bridgeBars,
                          forceRefresh: true,
                        });
                  if (healed.length > candles.length) {
                    candles = healed;
                  }
                } catch {
                  // Keep initial 3 candles if wider bridge fetch fails
                }
              }

              if (!isLeaseActive()) {
                return;
              }

              const maxCandleUpdatedMs = candles.reduce((m, c) => Math.max(m, c.updatedAtMs || 0), 0);
              const isStaleCacheHit =
                entry.lastPolledAtMs > 0 &&
                maxCandleUpdatedMs > 0 &&
                maxCandleUpdatedMs < entry.lastPolledAtMs;

              if (isStaleCacheHit) {
                // Adapter served cached grace data during a transient drop: keep lastPolledAtMs & forceGapHeal untouched
                // so the true outage window is gap-healed as soon as live exchange candles resume.
                entry.lastError = null;
                entry.consecutiveErrors = 0;
                entry.firstErrorAtMs = 0;
                entry.nextRetryAtMs = 0;
                polledCount += 1;
                return;
              }

              if (!isLeaseActive()) {
                return;
              }

              if (
                candles.length > 0 &&
                isForexNySeries(entry.instrumentId, provider, productType) &&
                isForexMultiHourIntervalMs(tfMs)
              ) {
                candles = candles.filter((c) => isAlignedForexMultiHourOpenMs(c.openTimeMs, tfMs));
              }

              if (candles.length > 0) {
                this.storage.ingestCandles(candles);
                const last = candles[candles.length - 1];
                if (primaryExnessLeaseKeyByInst.get(entry.instrumentId) === entry.key) {
                  sharedExnessTickResolvers.get(entry.instrumentId)?.resolve({
                    price: last.close,
                    timestampMs: Math.max(Date.now(), last.updatedAtMs || 0),
                    source: last.source || 'swissquote_live',
                  });
                }
                const prevCompleted = candles.length >= 2 && candles[candles.length - 2].isComplete ? candles[candles.length - 2] : null;
                const healedGap =
                  hadOutage ||
                  (prevKnownOpenMs > 0 && last.openTimeMs - prevKnownOpenMs >= tfMs * 2 && candles.length >= 3);

                entry.lastCandleOpenMs = Math.max(entry.lastCandleOpenMs, last.openTimeMs);
                if (this.shouldSeedHotQuoteFromCandle(entry.instrumentId, last, tfMs)) {
                  this.upsertHotQuote({
                    instrumentId: entry.instrumentId,
                    symbol: last.symbol,
                    lastPrice: last.close,
                  });
                }
                // Persist real 1-second intrabar candle for Exness/Forex live ticks (never during Forex weekend/holiday closure!)
                if (
                  provider === 'EXNESS_API' &&
                  Number.isFinite(last.close) &&
                  last.close > 0 &&
                  !isForexClosedOrHolidayAtMs(Date.now(), last.symbol || entry.symbol)
                ) {
                  const tickNowMs = Date.now();
                  const secOpenMs = Math.floor(tickNowMs / 1_000) * 1_000;
                  const prev1s = this.lastExness1sBar.get(entry.instrumentId);
                  let next1s: { openTimeMs: number; open: number; high: number; low: number; close: number };
                  if (prev1s && prev1s.openTimeMs === secOpenMs) {
                    next1s = {
                      openTimeMs: secOpenMs,
                      open: prev1s.open,
                      high: Math.max(prev1s.high, last.close),
                      low: Math.min(prev1s.low, last.close),
                      close: last.close,
                    };
                  } else {
                    next1s = {
                      openTimeMs: secOpenMs,
                      open: last.close,
                      high: last.close,
                      low: last.close,
                      close: last.close,
                    };
                  }
                  this.lastExness1sBar.set(entry.instrumentId, next1s);
                  this.storage.ingestCandles([
                    {
                      instrumentId: entry.instrumentId,
                      symbol: last.symbol,
                      provider,
                      productType,
                      timeframe: '1s',
                      openTimeMs: next1s.openTimeMs,
                      open: next1s.open,
                      high: next1s.high,
                      low: next1s.low,
                      close: next1s.close,
                      volume: 1,
                      tradeCount: 1,
                      isComplete: Boolean(prev1s && prev1s.openTimeMs < secOpenMs),
                      source: 'exness_live_1s',
                      updatedAtMs: tickNowMs,
                    },
                  ]);
                }
                if (healedGap && candles.length >= 2) {
                  this.totalGapHeals += 1;
                  this.lastRecoveredAtMs = Date.now();
                  this.liveBatcher?.pushCandlesReconciled({
                    instrumentId: entry.instrumentId,
                    symbol: last.symbol,
                    timeframe: entry.timeframe,
                    candles: candles.length > 500 ? candles.slice(-500) : candles,
                  });
                }
                this.latestLiveCandleByLease.set(`${entry.instrumentId}::${entry.timeframe}`, last);
                this.liveBatcher?.pushCandleUpdate(last, {
                  completedCandle: prevCompleted,
                  wasRollover: Boolean(prevCompleted),
                });
              }

              entry.lastPolledAtMs = Date.now();
              entry.lastError = null;
              entry.consecutiveErrors = 0;
              entry.firstErrorAtMs = 0;
              entry.nextRetryAtMs = 0;
              entry.forceGapHeal = false;
              if (entry.emittedReconnecting) {
                entry.emittedReconnecting = false;
                this.liveBatcher?.pushStreamStatusChanged({
                  state: 'CONNECTED',
                  provider,
                  productType,
                  channelName,
                  instrumentId: entry.instrumentId,
                  symbol: entry.symbol,
                  error: null,
                  adapterStatus: { state: 'CONNECTED', active_channels: [channelName], last_error: null },
                });
              }
              polledCount += 1;
            } catch (err) {
              if (!isLeaseActive()) {
                return;
              }
              const nowErrMs = Date.now();
              if (entry.consecutiveErrors === 0 || entry.firstErrorAtMs === 0) {
                entry.firstErrorAtMs = nowErrMs;
              }
              entry.consecutiveErrors += 1;
              entry.lastError = err instanceof Error ? err.message : String(err);

              // Capped exponential backoff with jitter: 1s -> 2s -> 4s -> 8s (+ 0..400ms jitter)
              const isRateLimitErr =
                /(?:429|-360|rate limit|too many requests|daily limit|limit reached|requests\/day|paused until)/i.test(
                  entry.lastError ?? '',
                );
              const isFyersRateLimit = adapter.id === 'FYERS' && isRateLimitErr;
              const isDukaRateLimit = adapter.id === 'EXNESS_API' && isRateLimitErr;
              const dukaCooldownMs =
                isDukaRateLimit &&
                typeof (adapter as unknown as { getDukascopyRateLimitRemainingMs?: () => number })
                  .getDukascopyRateLimitRemainingMs === 'function'
                  ? (adapter as unknown as { getDukascopyRateLimitRemainingMs: () => number }).getDukascopyRateLimitRemainingMs()
                  : 0;
              const baseDelay = isFyersRateLimit
                ? 60_000
                : isDukaRateLimit
                  ? Math.max(15_000, Math.min(60_000, dukaCooldownMs || 30_000))
                  : Math.min(8_000, 1_000 * 2 ** Math.min(entry.consecutiveErrors - 1, 3));
              const jitter = Math.floor(Math.random() * 400);
              entry.nextRetryAtMs = nowErrMs + baseDelay + jitter;

              // Anti-flap guard: only emit RECONNECTING after sustained outage (>= 5 errors & >= 12s)
              if (
                !entry.emittedReconnecting &&
                entry.consecutiveErrors >= 5 &&
                nowErrMs - entry.firstErrorAtMs >= 12_000
              ) {
                entry.emittedReconnecting = true;
                this.liveBatcher?.pushStreamStatusChanged({
                  state: 'RECONNECTING',
                  provider,
                  productType,
                  channelName,
                  instrumentId: entry.instrumentId,
                  symbol: entry.symbol,
                  error: entry.lastError,
                  adapterStatus: {
                    state: 'RECONNECTING',
                    active_channels: [channelName],
                    last_error: entry.lastError,
                  },
                });
              }
            }
          };

          const isExnessBinanceCrypto =
            entry.instrumentId.startsWith('EXNESS:') &&
            (entry.symbol === 'BTCUSD' || entry.symbol === 'ETHUSD');

          // 2. Recent Trades Poll (Fault-Isolated + Concurrent: wider catch-up after reconnect/wake)
          const tradesTask = async (): Promise<void> => {
            if (!shouldPollTrades || !isLeaseActive()) return;
            try {
              const tradeLimit = hadOutage ? 200 : 50;
              const upstreamTradeInst = isExnessBinanceCrypto
                ? `BINANCE_SPOT:${entry.symbol}T`
                : entry.instrumentId;
              const upstreamTradeSym = isExnessBinanceCrypto ? `${entry.symbol}T` : entry.symbol;
              const tradeAdapter = isExnessBinanceCrypto
                ? this.findAdapter(upstreamTradeInst) ?? adapter
                : adapter;
              const rawTicks = await tradeAdapter.fetchRecentTrades({
                instrumentId: upstreamTradeInst,
                symbol: upstreamTradeSym,
                limit: tradeLimit,
              });
              const ticks = isExnessBinanceCrypto
                ? rawTicks.map((t) => ({
                    ...t,
                    instrumentId: entry.instrumentId,
                    symbol: entry.symbol,
                    provider: 'BINANCE_SPOT',
                  }))
                : rawTicks;
              if (!isLeaseActive()) return;
              const freshTicks = this.filterNewTicks(entry.instrumentId, ticks);
              if (freshTicks.length > 0) {
                this.storage.ingestTimeSales(freshTicks, {
                  autoDetectLargeOrderThreshold: this.resolveLargeOrderThreshold(
                    entry.instrumentId,
                    freshTicks[0]?.provider,
                  ),
                });
                this.emitTicksToBatcher(freshTicks);
              }
            } catch {
              // Isolated: keep chart CONNECTED even if trade history endpoint blips
            }
          };

          // 3. Order Book Poll (Fault-Isolated + Concurrent: depth hiccup NEVER stalls candles)
          const bookTask = async (): Promise<void> => {
            if (!shouldPollBook || !isLeaseActive()) return;
            try {
              const pollDepth = isBinanceLease || isExnessBinanceCrypto ? 500 : 50;
              const upstreamBookInst = isExnessBinanceCrypto
                ? `BINANCE_SPOT:${entry.symbol}T`
                : entry.instrumentId;
              const upstreamBookSym = isExnessBinanceCrypto ? `${entry.symbol}T` : entry.symbol;
              const bookAdapter = isExnessBinanceCrypto
                ? this.findAdapter(upstreamBookInst) ?? adapter
                : adapter;
              const rawBook = await bookAdapter.fetchOrderBook({
                instrumentId: upstreamBookInst,
                symbol: upstreamBookSym,
                depth: pollDepth,
              });
              const book: OrderBookSnapshotDTO = isExnessBinanceCrypto
                ? {
                    ...rawBook,
                    instrumentId: entry.instrumentId,
                    symbol: entry.symbol,
                    provider: 'BINANCE_SPOT',
                  }
                : rawBook;
              if (!isLeaseActive()) return;
              if (book.status === 'UNAVAILABLE' && book.bids.length === 0 && book.asks.length === 0) {
                return;
              }
              this.captureDepthSnapshot(book);
              this.putOrderBookCache(`${entry.instrumentId}::${pollDepth}::0`, {
                snapshot: book,
                fetchedAtMs: Date.now(),
              });
              if (
                this.wsEngine &&
                isBinanceLease &&
                typeof book.sequence === 'number' &&
                book.sequence > 0
              ) {
                this.wsEngine.seedOrderBookSnapshot(entry.instrumentId, book, book.sequence);
              }
              this.liveBatcher?.pushOrderBookUpdate(book);
            } catch {
              // Isolated: keep chart CONNECTED even if L2 depth endpoint blips
            }
          };

          await Promise.allSettled([candleTask(), tradesTask(), bookTask()]);
        } finally {
          if (primaryExnessLeaseKeyByInst.get(entry.instrumentId) === entry.key) {
            sharedExnessTickResolvers.get(entry.instrumentId)?.resolve(null);
          }
          this.inFlightLeases.delete(entry.key);
        }
      }),
    );

    if (polledCount > 0) {
      this.totalPollsCompleted += 1;
    }
    return polledCount;
  }
}
