import type {
  CandleCoverageMetadata,
  CanonicalCandle,
  DataGap,
  FootprintAvailability,
  FootprintCandle,
  FootprintLiveUpdateEvent,
  Timeframe,
} from '../types/market';
import {
  getNominalTimeframeDurationSec,
  isCandleSeriesContinuous,
  isForexMarketClosedAt,
  isSecondsTimeframe,
  isTickTimeframe,
  parseTimeframeInput,
} from '../utils/timeframe';
import { backendClient } from './backend-client';
import { isSameInstrumentId } from './cloudSyncClient';
import type { HardwareProfileBudgets } from '../utils/frameRateLimiter';
import { mergeCandlePreservingRange } from '../utils/candle-merge';
import {
  alignLocalCandleBucketOpenMs,
  getCandidateFinerSourceTimeframes,
  resampleCanonicalCandlesLocally,
  resolveLocalResampleSchedule,
} from '../utils/local-candle-resampler';

export interface HistoricalDataManagerConfig {
  initialLimit: number;
  pageSize: number;
  prefetchThresholdBars: number;
  maxActiveCandles: number;
  maxCachedSeries: number;
  footprintInitialLimit: number;
  footprintPageSize: number;
  maxActiveFootprintCandles: number;
}

export const FOOTPRINT_LOOKBACK_DAYS = 30;
export const FOOTPRINT_LOOKBACK_MS = FOOTPRINT_LOOKBACK_DAYS * 86_400_000;

export function computeThirtyDayBarBudget(timeframe: string, maxBars = 45_000): number {
  const tfSec = Math.max(1, getNominalTimeframeDurationSec(timeframe) ?? 60);
  const raw = Math.ceil(FOOTPRINT_LOOKBACK_MS / (tfSec * 1000)) + 4;
  return Math.max(30, Math.min(maxBars, raw));
}

export const DEFAULT_HISTORICAL_DATA_CONFIG: Readonly<HistoricalDataManagerConfig> = {
  initialLimit: 350,
  pageSize: 350,
  prefetchThresholdBars: 120,
  maxActiveCandles: 50000,
  maxCachedSeries: 16,
  footprintInitialLimit: 750,
  footprintPageSize: 500,
  maxActiveFootprintCandles: 50000,
};

export interface HistoricalSeriesWindow {
  key: string;
  instrumentId: string;
  symbol: string;
  timeframe: Timeframe;
  candles: CanonicalCandle[];
  gaps: DataGap[];
  coverage: CandleCoverageMetadata | null;
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
  liveCandle: CanonicalCandle | null;
  isLoadingMore: boolean;
  consecutiveEmptyOlderPages?: number;
  maxActiveCandles?: number;
  lastError: string | null;
  lastErrorAtMs?: number;
  lastAccessedAtMs: number;
}

export interface FootprintSeriesWindow {
  key: string;
  candles: FootprintCandle[];
  availability: FootprintAvailability | null;
  hasMoreBefore: boolean;
  isLoadingMore: boolean;
  lastAccessedAtMs: number;
}

export interface HistoricalPageResult {
  candles: CanonicalCandle[];
  gaps: DataGap[];
  coverage: CandleCoverageMetadata | null;
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
  addedCount: number;
  evictedCount: number;
  fetchDurationMs: number;
  error: string | null;
}

function mergeSortedCandles(
  older: readonly CanonicalCandle[],
  newer: readonly CanonicalCandle[],
): CanonicalCandle[] {
  const byTime = new Map<number, CanonicalCandle>();
  for (const c of older) {
    if (Number.isFinite(c.openTimeMs) && c.openTimeMs > 0) {
      byTime.set(c.openTimeMs, mergeCandlePreservingRange(byTime.get(c.openTimeMs), c));
    }
  }
  for (const c of newer) {
    if (Number.isFinite(c.openTimeMs) && c.openTimeMs > 0) {
      byTime.set(c.openTimeMs, mergeCandlePreservingRange(byTime.get(c.openTimeMs), c));
    }
  }
  return Array.from(byTime.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
}

function mergeDataGaps(existing: readonly DataGap[], incoming: readonly DataGap[]): DataGap[] {
  if (incoming.length === 0) return [...existing];
  const byRange = new Map<string, DataGap>();
  for (const g of existing) {
    byRange.set(`${g.gapStartMs}:${g.gapEndMs}`, g);
  }
  for (const g of incoming) {
    byRange.set(`${g.gapStartMs}:${g.gapEndMs}`, g);
  }
  return Array.from(byRange.values()).sort((a, b) => a.gapStartMs - b.gapStartMs);
}

/**
 * Centralized Smart Historical Data Manager.
 *
 * Keeps full history on SQLite/backend while bounding active RAM per `(instrument, timeframe)`
 * to `maxActiveCandles` with LRU eviction across series, visible-range protection,
 * live-candle protection, and automatic backward pagination/prefetch.
 */
const ADJACENT_TIMEFRAME_MAP: Record<string, readonly Timeframe[]> = {
  '1m': ['5m', '15m'],
  '3m': ['5m', '15m'],
  '5m': ['15m', '1h'],
  '15m': ['1h', '4h'],
  '30m': ['15m', '1h'],
  '1h': ['15m', '4h'],
  '2h': ['1h', '4h'],
  '4h': ['1h', '1D'],
  '6h': ['1h', '1D'],
  '8h': ['1h', '1D'],
  '12h': ['1h', '1D'],
  '1d': ['4h', '1W'],
  '1w': ['1D', '1M'],
  '1mo': ['1D', '1W'],
};

export function getAdjacentTimeframes(timeframe: string): Timeframe[] {
  const raw = String(timeframe || '').trim();
  if (!raw || isSecondsTimeframe(raw) || isTickTimeframe(raw)) {
    return [];
  }
  const parsed = parseTimeframeInput(raw);
  const canonical = parsed?.canonical ?? raw;
  const lookupKey = canonical === '1M' ? '1mo' : canonical.toLowerCase();
  const mapped = ADJACENT_TIMEFRAME_MAP[lookupKey];
  if (!mapped) return [];
  return mapped.filter((tf) => tf !== canonical);
}

function detectRateLimitCooldownMs(message: string | null | undefined): number | null {
  if (!message) return null;
  if (!/(?:\b429\b|too many requests|rate[- ]?limit|cooling down|paused until)/i.test(message)) {
    return null;
  }
  const secMatch = /(\d+)\s*s(?:\s+remaining|\b)/i.exec(message);
  if (secMatch) {
    const sec = Number(secMatch[1]);
    if (Number.isFinite(sec) && sec > 0) {
      return Math.max(5_000, Math.min(180_000, sec * 1_000));
    }
  }
  return 45_000;
}

export class HistoricalDataManager {
  private readonly config: HistoricalDataManagerConfig;
  private readonly seriesMap = new Map<string, HistoricalSeriesWindow>();
  private readonly footprintMap = new Map<string, FootprintSeriesWindow>();
  private readonly inFlightInitialLoads = new Map<string, Promise<HistoricalPageResult>>();
  private readonly inFlightCandleLoads = new Map<string, Promise<HistoricalPageResult>>();
  private readonly inFlightFootprintLoads = new Map<string, Promise<FootprintCandle[]>>();
  private readonly initialLoadSeq = new Map<string, number>();
  private readonly pendingLiveUpdates = new Map<string, { candle: CanonicalCandle; completed?: CanonicalCandle; receivedAtMs: number }>();
  private readonly providerRateLimitUntilMs = new Map<string, number>();
  private idlePrewarmTimer: ReturnType<typeof setTimeout> | null = null;
  private idlePrewarmAbort: AbortController | null = null;
  private idlePrewarmVisibilityCleanup: (() => void) | null = null;
  private idlePrewarmSeq = 0;
  private totalEvictedCandles = 0;
  private totalPaginationRequests = 0;

  constructor(config: Partial<HistoricalDataManagerConfig> = {}) {
    this.config = { ...DEFAULT_HISTORICAL_DATA_CONFIG, ...config };
  }

  public getConfig(): Readonly<HistoricalDataManagerConfig> {
    return this.config;
  }

  public applyHardwareProfileBudgets(budgets: HardwareProfileBudgets): void {
    this.config.initialLimit = budgets.initialCandleLimit;
    this.config.maxActiveCandles = budgets.maxActiveCandles;
    this.config.maxCachedSeries = budgets.maxCachedSeries;
    this.config.prefetchThresholdBars = budgets.prefetchThresholdBars;
    this.evictInactiveSeriesIfNeeded();
  }

  public makeSeriesKey(instrumentIdOrSymbol: string, timeframe: string): string {
    return `${instrumentIdOrSymbol.trim().toUpperCase()}::${timeframe}`;
  }

  /**
   * Non-destructive read of the active RAM series window (NEVER evicts or deletes the entry).
   * Use on hot live-tick paths, reset-view checks, and chart-type switches so active pagination
   * state (`hasMoreBefore`, `candles`) is never wiped mid-session.
   */
  public peekSeriesWindow(
    instrumentIdOrSymbol: string,
    timeframe: string,
  ): HistoricalSeriesWindow | null {
    const key = this.makeSeriesKey(instrumentIdOrSymbol, timeframe);
    const exact = this.seriesMap.get(key);
    if (exact) return exact;
    if (instrumentIdOrSymbol.includes(':')) {
      const tfSuffix = `::${timeframe}`;
      for (const [k, entry] of this.seriesMap.entries()) {
        if (!k.endsWith(tfSuffix)) continue;
        const prefix = k.slice(0, -tfSuffix.length);
        if (prefix.includes(':') && isSameInstrumentId(prefix, instrumentIdOrSymbol)) {
          return entry;
        }
      }
    }
    return null;
  }

  /**
   * Stale-While-Revalidate non-destructive read for instant timeframe switching.
   *
   * 1. Direct RAM hit (`0ms`): returns warm continuous cached candles for exact `(instrumentId, timeframe)`.
   * 2. Local RAM Base Resample (`< 3ms`): if the exact TF is not cached yet, derives an immediate
   *    SWR preview directly from any warm, fresh, continuous finer timeframe (`1m`/`5m`/`15m`/`1h`/`1D`)
   *    already resident in RAM — zero IPC, zero spinner, zero flicker — while `loadInitialWindow`
   *    silently hydrates full historical depth in the background!
   */
  public peekSwrSeriesWindow(
    instrumentIdOrSymbol: string,
    timeframe: string,
  ): HistoricalSeriesWindow | null {
    const isWindowFreshAndContinuous = (
      candidate: HistoricalSeriesWindow | undefined,
      candidateTf: string,
    ): candidate is HistoricalSeriesWindow => {
      if (!candidate || candidate.candles.length === 0) return false;
      const isContinuous = isCandleSeriesContinuous(
        candidate.candles,
        candidateTf,
        instrumentIdOrSymbol,
        candidate.gaps,
      );
      if (!isContinuous) return false;
      const tfSec = getNominalTimeframeDurationSec(candidateTf) ?? 60;
      const tfMs = tfSec * 1000;
      const nowMs = Date.now();
      const latestCandleMs = candidate.candles[candidate.candles.length - 1].openTimeMs;
      const isForex =
        instrumentIdOrSymbol.toUpperCase().startsWith('EXNESS') ||
        instrumentIdOrSymbol.toUpperCase().includes('FOREX');
      const isClosedForex =
        isForex && isForexMarketClosedAt(nowMs, latestCandleMs, instrumentIdOrSymbol);
      const maxSwrLagMs = Math.min(Math.max(12 * tfMs, 90 * 60_000), 3 * 86_400_000);
      if (latestCandleMs > 0 && !isClosedForex && nowMs - latestCandleMs > maxSwrLagMs) {
        return false;
      }
      return true;
    };

    // 1. Direct exact-timeframe RAM SWR hit
    const exactEntry = this.peekSeriesWindow(instrumentIdOrSymbol, timeframe);
    if (isWindowFreshAndContinuous(exactEntry ?? undefined, timeframe)) {
      return exactEntry;
    }

    // 2. Zero-IPC Renderer RAM Base Resample fallback (`< 3ms` instant TF switch preview)
    const finerCandidates = getCandidateFinerSourceTimeframes(timeframe);
    if (finerCandidates.length === 0) return null;

    let bestDerived: CanonicalCandle[] | null = null;
    let bestSourceEntry: HistoricalSeriesWindow | null = null;
    for (const srcTf of finerCandidates) {
      const srcEntry = this.peekSeriesWindow(instrumentIdOrSymbol, srcTf);
      if (!srcEntry || !isWindowFreshAndContinuous(srcEntry, srcTf)) continue;
      const derived = resampleCanonicalCandlesLocally(
        srcEntry.candles,
        timeframe as Timeframe,
        instrumentIdOrSymbol,
      );
      if (derived.length >= 5 && (!bestDerived || derived.length > bestDerived.length)) {
        bestDerived = derived;
        bestSourceEntry = srcEntry;
      }
    }

    if (!bestDerived || !bestSourceEntry) {
      return null;
    }

    return {
      key: this.makeSeriesKey(instrumentIdOrSymbol, timeframe),
      instrumentId: bestSourceEntry.instrumentId,
      symbol: bestSourceEntry.symbol,
      timeframe: timeframe as Timeframe,
      candles: bestDerived,
      gaps: [],
      coverage: bestSourceEntry.coverage,
      hasMoreBefore: true,
      hasMoreAfter: false,
      liveCandle: bestDerived[bestDerived.length - 1] ?? null,
      isLoadingMore: false,
      lastError: null,
      lastAccessedAtMs: bestSourceEntry.lastAccessedAtMs,
    };
  }

  public getSeriesWindow(
    instrumentIdOrSymbol: string,
    timeframe: string,
  ): HistoricalSeriesWindow | null {
    let key = this.makeSeriesKey(instrumentIdOrSymbol, timeframe);
    let entry = this.seriesMap.get(key);
    if (!entry && instrumentIdOrSymbol.includes(':')) {
      const tfSuffix = `::${timeframe}`;
      for (const [k, candidate] of this.seriesMap.entries()) {
        if (!k.endsWith(tfSuffix)) continue;
        const prefix = k.slice(0, -tfSuffix.length);
        if (prefix.includes(':') && isSameInstrumentId(prefix, instrumentIdOrSymbol)) {
          key = k;
          entry = candidate;
          break;
        }
      }
    }
    if (!entry) return null;
    const tfSec = getNominalTimeframeDurationSec(timeframe) ?? 60;
    const tfMs = tfSec * 1000;
    const nowMs = Date.now();
    const latestCandleMs =
      entry.candles.length > 0
        ? entry.candles[entry.candles.length - 1].openTimeMs
        : 0;
    const isForex =
      instrumentIdOrSymbol.toUpperCase().startsWith('EXNESS') ||
      instrumentIdOrSymbol.toUpperCase().includes('FOREX');
    const isRecentlyAccessed = nowMs - entry.lastAccessedAtMs < 60_000;
    const isFresh =
      isRecentlyAccessed ||
      (latestCandleMs > 0 &&
        (latestCandleMs >= nowMs - (2 * tfMs + 60_000) ||
          (isForex && isForexMarketClosedAt(nowMs, latestCandleMs, instrumentIdOrSymbol))));
    const isContinuous = isCandleSeriesContinuous(
      entry.candles,
      timeframe,
      instrumentIdOrSymbol,
      entry.gaps,
    );
    if (!isFresh || !isContinuous) {
      this.seriesMap.delete(key);
      return null;
    }
    this.touchSeries(key, entry);
    return entry;
  }

  public getDiagnostics(): {
    activeSeriesCount: number;
    totalCandlesInRam: number;
    activeFootprintSeriesCount: number;
    totalFootprintCandlesInRam: number;
    totalEvictedCandles: number;
    totalPaginationRequests: number;
  } {
    let totalCandlesInRam = 0;
    for (const s of this.seriesMap.values()) {
      totalCandlesInRam += s.candles.length;
    }
    let totalFootprintCandlesInRam = 0;
    for (const f of this.footprintMap.values()) {
      totalFootprintCandlesInRam += f.candles.length;
    }
    return {
      activeSeriesCount: this.seriesMap.size,
      totalCandlesInRam,
      activeFootprintSeriesCount: this.footprintMap.size,
      totalFootprintCandlesInRam,
      totalEvictedCandles: this.totalEvictedCandles,
      totalPaginationRequests: this.totalPaginationRequests,
    };
  }

  public clear(): void {
    this.cancelIdlePrewarm();
    this.seriesMap.clear();
    this.footprintMap.clear();
    this.inFlightInitialLoads.clear();
    this.inFlightCandleLoads.clear();
    this.inFlightFootprintLoads.clear();
    this.initialLoadSeq.clear();
    this.pendingLiveUpdates.clear();
    this.providerRateLimitUntilMs.clear();
  }

  public markRateLimitCooldown(instrumentIdOrSymbol?: string, durationMs = 45_000): void {
    const providerKey = this.extractProviderTag(instrumentIdOrSymbol) || '__GLOBAL__';
    const until = Date.now() + Math.max(1_000, durationMs);
    this.providerRateLimitUntilMs.set(providerKey, Math.max(this.providerRateLimitUntilMs.get(providerKey) ?? 0, until));
  }

  public isRateLimitCooldownActive(instrumentIdOrSymbol?: string, nowMs = Date.now()): boolean {
    const globalUntil = this.providerRateLimitUntilMs.get('__GLOBAL__') ?? 0;
    if (globalUntil > nowMs) return true;
    const providerKey = this.extractProviderTag(instrumentIdOrSymbol);
    if (providerKey) {
      return (this.providerRateLimitUntilMs.get(providerKey) ?? 0) > nowMs;
    }
    for (const until of this.providerRateLimitUntilMs.values()) {
      if (until > nowMs) return true;
    }
    return false;
  }

  public clearRateLimitCooldown(instrumentIdOrSymbol?: string): void {
    if (!instrumentIdOrSymbol) {
      this.providerRateLimitUntilMs.clear();
      return;
    }
    const providerKey = this.extractProviderTag(instrumentIdOrSymbol);
    if (providerKey) {
      this.providerRateLimitUntilMs.delete(providerKey);
    }
    this.providerRateLimitUntilMs.delete('__GLOBAL__');
  }

  public isIdlePrewarmPending(): boolean {
    return this.idlePrewarmTimer !== null || (this.idlePrewarmAbort !== null && !this.idlePrewarmAbort.signal.aborted);
  }

  public cancelIdlePrewarm(): void {
    this.idlePrewarmSeq += 1;
    if (this.idlePrewarmTimer !== null) {
      clearTimeout(this.idlePrewarmTimer);
      this.idlePrewarmTimer = null;
    }
    if (this.idlePrewarmVisibilityCleanup) {
      this.idlePrewarmVisibilityCleanup();
      this.idlePrewarmVisibilityCleanup = null;
    }
    if (this.idlePrewarmAbort) {
      this.idlePrewarmAbort.abort();
      this.idlePrewarmAbort = null;
    }
  }

  /**
   * Gently pre-warms 1-2 adjacent timeframes after the active chart stays idle (~2.5s),
   * canceling immediately on symbol/timeframe switch, Replay mode, hidden tabs, or 429 cooldowns.
   */
  public scheduleIdleAdjacentPrewarm(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    limit?: number;
    delayMs?: number;
    isReplayActive?: () => boolean;
    isRateLimitActive?: () => boolean;
  }): () => void {
    this.cancelIdlePrewarm();

    const adjacent = getAdjacentTimeframes(params.timeframe);
    if (adjacent.length === 0) {
      return () => {};
    }
    const identity = (params.instrumentId || params.symbol).trim().toUpperCase();
    if (!identity) {
      return () => {};
    }

    const mySeq = this.idlePrewarmSeq;
    const abortCtrl = new AbortController();
    this.idlePrewarmAbort = abortCtrl;
    const waitMs = Math.max(0, params.delayMs ?? 2_500);

    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      const onVisibilityChange = () => {
        if (document.hidden && this.idlePrewarmSeq === mySeq) {
          this.cancelIdlePrewarm();
        }
      };
      document.addEventListener('visibilitychange', onVisibilityChange);
      this.idlePrewarmVisibilityCleanup = () => {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      };
    }

    const shouldSkip = (): boolean => {
      if (abortCtrl.signal.aborted || this.idlePrewarmSeq !== mySeq) return true;
      if (typeof document !== 'undefined' && document.hidden) return true;
      if (params.isReplayActive?.()) return true;
      if (params.isRateLimitActive?.()) return true;
      // Skip if ANY upstream feed is in HTTP 429 rate-limit cooldown
      if (this.isRateLimitCooldownActive()) return true;
      return false;
    };

    const run = async () => {
      this.idlePrewarmTimer = null;
      if (shouldSkip() || this.inFlightInitialLoads.size > 0) {
        if (this.idlePrewarmSeq === mySeq) this.cancelIdlePrewarm();
        return;
      }
      const targets = adjacent.slice(0, 2);
      for (let i = 0; i < targets.length; i += 1) {
        const adjTf = targets[i];
        if (shouldSkip()) break;
        if (this.getSeriesWindow(identity, adjTf)) {
          continue;
        }
        try {
          await this.loadInitialWindow({
            instrumentId: params.instrumentId,
            symbol: params.symbol,
            timeframe: adjTf,
            limit: params.limit,
            staleWhileRevalidate: true,
            priority: 'low',
            signal: abortCtrl.signal,
          });
        } catch {
          // Gentle pre-warm never surfaces errors to active UI
        }
        if (i + 1 < targets.length && !shouldSkip()) {
          await new Promise<void>((resolve) => {
            const onAbort = () => {
              clearTimeout(gapTimer);
              resolve();
            };
            const gapTimer = setTimeout(() => {
              abortCtrl.signal.removeEventListener('abort', onAbort);
              resolve();
            }, 250);
            abortCtrl.signal.addEventListener('abort', onAbort, { once: true });
          });
        }
      }
      if (this.idlePrewarmAbort === abortCtrl) {
        this.idlePrewarmAbort = null;
      }
      if (this.idlePrewarmSeq === mySeq && this.idlePrewarmVisibilityCleanup) {
        this.idlePrewarmVisibilityCleanup();
        this.idlePrewarmVisibilityCleanup = null;
      }
    };

    this.idlePrewarmTimer = setTimeout(() => {
      void run();
    }, waitMs);

    return () => {
      if (this.idlePrewarmSeq === mySeq) {
        this.cancelIdlePrewarm();
      } else {
        abortCtrl.abort();
      }
    };
  }

  private touchSeries(key: string, entry: HistoricalSeriesWindow): void {
    entry.lastAccessedAtMs = Date.now();
    this.seriesMap.delete(key);
    this.seriesMap.set(key, entry);
  }

  private evictInactiveSeriesIfNeeded(protectedKey?: string): void {
    while (this.seriesMap.size > this.config.maxCachedSeries) {
      let evicted = false;
      for (const candidateKey of this.seriesMap.keys()) {
        if (candidateKey === protectedKey) continue;
        const removed = this.seriesMap.get(candidateKey);
        if (removed) {
          this.totalEvictedCandles += removed.candles.length;
        }
        this.seriesMap.delete(candidateKey);
        this.footprintMap.delete(candidateKey);
        evicted = true;
        break;
      }
      if (!evicted) break;
    }
  }

  /**
   * Trim active candle window to `maxActiveCandles` while protecting `visibleRange`
   * (with a safety buffer) and preserving `liveCandle` separately if right-edge bars are trimmed.
   */
  private enforceWindowBudget(
    entry: HistoricalSeriesWindow,
    visibleRange?: { from: number; to: number } | null,
    options?: { maxActiveCandles?: number; protectLeft?: boolean },
  ): number {
    if (options?.maxActiveCandles && options.maxActiveCandles > (entry.maxActiveCandles ?? 0)) {
      entry.maxActiveCandles = options.maxActiveCandles;
    }
    const budget = Math.max(
      this.config.maxActiveCandles,
      options?.maxActiveCandles ?? entry.maxActiveCandles ?? 0,
    );
    const excess = entry.candles.length - budget;
    if (excess <= 0) return 0;

    const total = entry.candles.length;
    const buffer = this.config.prefetchThresholdBars;
    const visFrom = visibleRange ? Math.max(0, Math.floor(visibleRange.from) - buffer) : total - 1;
    const visTo = visibleRange ? Math.min(total - 1, Math.ceil(visibleRange.to) + buffer) : total - 1;

    // Trim from the side farthest from the user's visible window
    const distFromLeft = visFrom;
    const distFromRight = total - 1 - visTo;

    let trimLeft = 0;
    let trimRight = 0;

    if (options?.protectLeft) {
      // During backward pagination, never evict the newly prepended older candles on the left
      // and never evict the live right edge if it is still within the protected visible window.
      trimRight = Math.min(excess, Math.max(0, total - 1 - visTo));
    } else if (distFromRight > distFromLeft) {
      // User is viewing older history -> trim newest off-screen candles on the right
      trimRight = Math.min(excess, Math.max(0, total - 1 - visTo));
      const remaining = excess - trimRight;
      if (remaining > 0) {
        trimLeft = Math.min(remaining, Math.max(0, visFrom));
      }
    } else {
      // User is near live tail -> trim oldest off-screen candles on the left
      trimLeft = Math.min(excess, Math.max(0, visFrom));
      const remaining = excess - trimLeft;
      if (remaining > 0) {
        trimRight = Math.min(remaining, Math.max(0, total - 1 - visTo));
      }
    }

    if (trimLeft <= 0 && trimRight <= 0) {
      return 0;
    }

    const startIdx = trimLeft;
    const endIdx = total - trimRight;
    entry.candles = entry.candles.slice(startIdx, endIdx);
    if (trimLeft > 0) {
      entry.hasMoreBefore = true;
    }
    if (trimRight > 0) {
      entry.hasMoreAfter = true;
    }
    const evictedCount = trimLeft + trimRight;
    this.totalEvictedCandles += evictedCount;
    return evictedCount;
  }

  public async loadInitialWindow(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    limit?: number;
    bypassCache?: boolean;
    staleWhileRevalidate?: boolean;
    priority?: 'high' | 'low';
    ownerId?: string;
    signal?: AbortSignal;
  }): Promise<HistoricalPageResult> {
    if (params.priority !== 'low') {
      this.cancelIdlePrewarm();
    }
    const identity = (params.instrumentId || params.symbol).trim().toUpperCase();
    const key = this.makeSeriesKey(identity, params.timeframe);
    if (params.signal?.aborted) {
      const current = this.seriesMap.get(key);
      return {
        candles: current?.candles ?? [],
        gaps: current?.gaps ?? [],
        coverage: current?.coverage ?? null,
        hasMoreBefore: current?.hasMoreBefore ?? false,
        hasMoreAfter: current?.hasMoreAfter ?? false,
        addedCount: 0,
        evictedCount: 0,
        fetchDurationMs: 0,
        error: current?.lastError ?? null,
      };
    }

    // Ensure higher timeframes (including custom multi-day/week/month) load deep historical windows immediately
    const parsedTf = parseTimeframeInput(params.timeframe);
    const minThreeYearLimit =
      parsedTf?.unit === 'D'
        ? Math.max(50, Math.ceil(1100 / parsedTf.count))
        : parsedTf?.unit === 'W'
          ? Math.max(24, Math.ceil(200 / parsedTf.count))
          : parsedTf?.unit === 'M'
            ? Math.max(12, Math.ceil(96 / parsedTf.count))
            : this.config.initialLimit;
    const minTargetFloor = parsedTf?.unit === 'M' && parsedTf.count >= 3 ? 12 : 50;
    const targetLimit = Math.max(
      minTargetFloor,
      params.limit ?? Math.max(this.config.initialLimit, minThreeYearLimit),
    );

    // Instant Cache-First Return: If the series window is already in memory and satisfies any requested limit,
    // return it immediately (0ms latency), allowing chart and timeframe to switch instantaneously!
    if (!params.bypassCache) {
      const existing = this.seriesMap.get(key);
      if (existing && existing.candles.length > 0) {
        const baseMinBars =
          parsedTf?.unit === 'M'
            ? parsedTf.count >= 3
              ? 4
              : 12
            : parsedTf?.unit === 'W'
              ? Math.max(6, Math.min(20, Math.ceil(20 / parsedTf.count)))
              : 20;
        const minUnboundedBars = Math.min(targetLimit, baseMinBars);
        const isTinyTruncatedWindow =
          existing.hasMoreBefore &&
          existing.candles.length <= 10 &&
          targetLimit >= 50;
        const satisfiesRequestedLimit =
          !isTinyTruncatedWindow &&
          (params.limit
            ? existing.candles.length >= Math.min(params.limit, Math.max(20, Math.floor(params.limit * 0.85))) || !existing.hasMoreBefore
            : existing.candles.length >= minUnboundedBars || !existing.hasMoreBefore);
        const tfSec = getNominalTimeframeDurationSec(params.timeframe) ?? 60;
        const tfMs = tfSec * 1000;
        const nowMs = Date.now();
        const latestCandleMs =
          existing.candles[existing.candles.length - 1].openTimeMs;
        const isForex = identity.startsWith('EXNESS') || identity.includes('FOREX');
        const isClosedForex = isForex && isForexMarketClosedAt(nowMs, latestCandleMs, identity);
        const maxForexStaleLagMs = Math.min(Math.max(3 * tfMs, 10 * 60_000), 3 * 86_400_000);
        const isSeverelyStaleForex =
          isForex &&
          latestCandleMs > 0 &&
          !isClosedForex &&
          nowMs - latestCandleMs > maxForexStaleLagMs;
        const isSecondsTf = isSecondsTimeframe(params.timeframe);
        const isTickTf = isTickTimeframe(params.timeframe);
        const recentAccessWindowMs = isTickTf
          ? 0
          : isSecondsTf
            ? Math.min(5_000, Math.max(2_000, tfMs * 2))
            : 60_000;
        const maxFreshLagMs = isSecondsTf
          ? Math.max(4_000, tfMs * 3)
          : 2 * tfMs + 60_000;
        const isRecentlyAccessed =
          recentAccessWindowMs > 0 &&
          nowMs - existing.lastAccessedAtMs < recentAccessWindowMs &&
          !isSeverelyStaleForex;
        const isFresh =
          !isTickTf &&
          (isRecentlyAccessed ||
            (latestCandleMs > 0 &&
              (latestCandleMs >= nowMs - maxFreshLagMs || isClosedForex)));
        const isContinuous = isCandleSeriesContinuous(
          existing.candles,
          params.timeframe,
          identity,
          existing.gaps,
        );

        if (satisfiesRequestedLimit && isFresh && isContinuous) {
          existing.lastAccessedAtMs = Date.now();
          this.touchSeries(key, existing);
          return {
            candles: existing.candles,
            gaps: existing.gaps,
            coverage: existing.coverage,
            hasMoreBefore: existing.hasMoreBefore,
            hasMoreAfter: existing.hasMoreAfter,
            addedCount: 0,
            evictedCount: 0,
            fetchDurationMs: 0,
            error: existing.lastError,
          };
        } else {
          // Stale or gapped series: invalidate from seriesMap only when gapped/undersized;
          // if simply stale (> 60s), keep for SWR display and revalidate via backendClient/feedManager.
          if (!isContinuous) {
            this.seriesMap.delete(key);
          }
        }
      }
    }

    const effectiveBypassCache = Boolean(params.bypassCache);
    const inflightInitKey = `${key}::${targetLimit}`;
    if (!effectiveBypassCache) {
      const existingLoad = this.inFlightInitialLoads.get(inflightInitKey);
      if (existingLoad) {
        return existingLoad;
      }
    }

    const reqSeq = (this.initialLoadSeq.get(key) ?? 0) + 1;
    this.initialLoadSeq.set(key, reqSeq);

    const executeLoad = async (): Promise<HistoricalPageResult> => {
      const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const loadStartedAtMs = Date.now();

      if (params.priority === 'low' && this.isRateLimitCooldownActive(identity)) {
        const current = this.seriesMap.get(key);
        return {
          candles: current?.candles ?? [],
          gaps: current?.gaps ?? [],
          coverage: current?.coverage ?? null,
          hasMoreBefore: current?.hasMoreBefore ?? false,
          hasMoreAfter: current?.hasMoreAfter ?? false,
          addedCount: 0,
          evictedCount: 0,
          fetchDurationMs: 0,
          error: null,
        };
      }

      let resp: Awaited<ReturnType<typeof backendClient.fetchCandles>>;
      try {
        resp = await backendClient.fetchCandles({
          instrumentId: params.instrumentId,
          symbol: params.symbol,
          timeframe: params.timeframe,
          limit: targetLimit,
          bypassCache: effectiveBypassCache,
          autoBackfill: true,
          ...(params.staleWhileRevalidate !== undefined
            ? { staleWhileRevalidate: params.staleWhileRevalidate }
            : {}),
          ...(params.priority ? { priority: params.priority } : {}),
          ...(params.ownerId ? { ownerId: params.ownerId } : {}),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const cooldownMs = detectRateLimitCooldownMs(msg);
        if (cooldownMs !== null) {
          this.markRateLimitCooldown(identity, cooldownMs);
        }
        if (
          params.signal?.aborted ||
          this.initialLoadSeq.get(key) !== reqSeq ||
          /AbortError|superseded/i.test(msg)
        ) {
          const current = this.seriesMap.get(key);
          return {
            candles: current?.candles ?? [],
            gaps: current?.gaps ?? [],
            coverage: current?.coverage ?? null,
            hasMoreBefore: current?.hasMoreBefore ?? false,
            hasMoreAfter: current?.hasMoreAfter ?? false,
            addedCount: 0,
            evictedCount: 0,
            fetchDurationMs:
              (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0,
            error: current?.lastError ?? null,
          };
        }
        throw err;
      }

      const respCooldownMs = detectRateLimitCooldownMs(resp.error);
      if (respCooldownMs !== null) {
        this.markRateLimitCooldown(identity, respCooldownMs);
      }

      const fetchDurationMs =
        (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;

      // Discard stale or aborted responses overtaken by a newer loadInitialWindow or switch.
      if (params.signal?.aborted || this.initialLoadSeq.get(key) !== reqSeq) {
        const current = this.seriesMap.get(key);
        return {
          candles: current?.candles ?? [],
          gaps: current?.gaps ?? [],
          coverage: current?.coverage ?? null,
          hasMoreBefore: current?.hasMoreBefore ?? false,
          hasMoreAfter: current?.hasMoreAfter ?? false,
          addedCount: 0,
          evictedCount: 0,
          fetchDurationMs,
          error: current?.lastError ?? null,
        };
      }

      let sorted = mergeSortedCandles([], resp.candles ?? []);
      const pending = this.pendingLiveUpdates.get(key);
      if (
        pending &&
        pending.receivedAtMs >= loadStartedAtMs &&
        (sorted.length === 0 || pending.candle.openTimeMs >= sorted[sorted.length - 1].openTimeMs)
      ) {
        const incomingLive = pending.completed ? [pending.completed, pending.candle] : [pending.candle];
        sorted = mergeSortedCandles(sorted, incomingLive);
        this.pendingLiveUpdates.delete(key);
      }
      const existing = this.seriesMap.get(key);
      const liveCandle =
        sorted.length > 0
          ? sorted[sorted.length - 1]
          : existing?.liveCandle ?? null;

      const hasMoreBefore =
        typeof resp.hasMoreBefore === 'boolean'
          ? resp.hasMoreBefore
          : sorted.length > 0;

      const entry: HistoricalSeriesWindow = {
        key,
        instrumentId: identity,
        symbol: params.symbol.toUpperCase(),
        timeframe: params.timeframe,
        candles: sorted,
        gaps: resp.gaps ?? [],
        coverage: resp.coverage ?? null,
        hasMoreBefore,
        hasMoreAfter: false,
        liveCandle,
        isLoadingMore: false,
        lastError: resp.error ?? null,
        lastAccessedAtMs: resp.error ? 0 : Date.now(),
      };
      // If a low-priority idle prewarm received a severely stale Forex series (e.g. skipped under 429),
      // do not pollute the active RAM seriesMap with stale candles.
      const respTfMs = (getNominalTimeframeDurationSec(params.timeframe) ?? 60) * 1000;
      const respIsForex = identity.startsWith('EXNESS') || identity.includes('FOREX');
      const respTailMs = sorted.length > 0 ? sorted[sorted.length - 1].openTimeMs : 0;
      const respNowMs = Date.now();
      const skipStalePrewarmCache =
        params.priority === 'low' &&
        respIsForex &&
        respTailMs > 0 &&
        !isForexMarketClosedAt(respNowMs, respTailMs, identity) &&
        respNowMs - respTailMs > Math.min(Math.max(3 * respTfMs, 10 * 60_000), 3 * 86_400_000);
      if (!skipStalePrewarmCache) {
        this.seriesMap.delete(key);
        this.seriesMap.set(key, entry);
        this.evictInactiveSeriesIfNeeded(key);
      }

      return {
        candles: entry.candles,
        gaps: entry.gaps,
        coverage: entry.coverage,
        hasMoreBefore: entry.hasMoreBefore,
        hasMoreAfter: entry.hasMoreAfter,
        addedCount: sorted.length,
        evictedCount: 0,
        fetchDurationMs,
        error: entry.lastError,
      };
    };

    let onAbort: (() => void) | undefined;
    const promise = executeLoad().finally(() => {
      if (onAbort && params.signal) {
        params.signal.removeEventListener('abort', onAbort);
      }
      if (this.inFlightInitialLoads.get(inflightInitKey) === promise) {
        this.inFlightInitialLoads.delete(inflightInitKey);
      }
    });
    if (!params.bypassCache) {
      this.inFlightInitialLoads.set(inflightInitKey, promise);
      if (params.signal) {
        onAbort = () => {
          if (this.inFlightInitialLoads.get(inflightInitKey) === promise) {
            this.inFlightInitialLoads.delete(inflightInitKey);
          }
        };
        params.signal.addEventListener('abort', onAbort, { once: true });
      }
    }
    return promise;
  }

  public shouldPrefetchOlder(
    instrumentIdOrSymbol: string,
    timeframe: string,
    visibleRange: { from: number; to: number } | null,
  ): boolean {
    if (!visibleRange) return false;
    const key = this.makeSeriesKey(instrumentIdOrSymbol, timeframe);
    const entry = this.seriesMap.get(key);
    if (!entry || !entry.hasMoreBefore || entry.isLoadingMore || entry.candles.length === 0) {
      return false;
    }
    if (entry.lastError && entry.lastErrorAtMs && Date.now() - entry.lastErrorAtMs < 5000) {
      return false;
    }
    const visibleSpan = Math.max(0, visibleRange.to - visibleRange.from);
    const dynamicThreshold = Math.max(
      this.config.prefetchThresholdBars,
      Math.min(500, Math.round(visibleSpan * 0.3)),
    );
    return visibleRange.from <= dynamicThreshold;
  }

  /**
   * Scales older history page size smoothly when the user zooms far out so empty left-edge space
   * fills rapidly across both standard and derived non-time charts without flooding rate-limited FX feeds.
   */
  public computeRecommendedOlderPageSize(
    visibleRange: { from: number; to: number } | null,
    options?: { isDukascopy?: boolean; isDerived?: boolean },
  ): number {
    const isDuka = Boolean(options?.isDukascopy);
    const isDerived = Boolean(options?.isDerived);
    const basePage = isDerived ? (isDuka ? 700 : 2_000) : this.config.pageSize;
    if (
      !visibleRange ||
      !Number.isFinite(visibleRange.from) ||
      !Number.isFinite(visibleRange.to)
    ) {
      return basePage;
    }

    const blankLeftBars = visibleRange.from < 0 ? Math.ceil(-visibleRange.from) : 0;
    const visibleSpan = Math.max(0, visibleRange.to - visibleRange.from);
    const desired = Math.max(basePage, blankLeftBars + Math.round(visibleSpan * 0.5));
    const maxCap = isDuka ? 700 : 2_000;
    return Math.max(basePage, Math.min(maxCap, desired));
  }

  public async loadOlderPage(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    visibleRange?: { from: number; to: number } | null;
    pageSize?: number;
    maxActiveCandles?: number;
  }): Promise<HistoricalPageResult | null> {
    const identity = (params.instrumentId || params.symbol).trim().toUpperCase();
    const key = this.makeSeriesKey(identity, params.timeframe);
    const entry = this.seriesMap.get(key);
    if (!entry || !entry.hasMoreBefore || entry.candles.length === 0) {
      return null;
    }

    const oldestMs = entry.candles[0].openTimeMs;
    const inflightKey = `${key}::before::${oldestMs}`;
    const existingPromise = this.inFlightCandleLoads.get(inflightKey);
    if (existingPromise) {
      return existingPromise;
    }

    const pageLimit = Math.max(50, params.pageSize ?? this.config.pageSize);
    entry.isLoadingMore = true;
    this.totalPaginationRequests += 1;

    const promise = (async (): Promise<HistoricalPageResult> => {
      const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
      try {
        const resp = await backendClient.fetchCandles({
          instrumentId: params.instrumentId,
          symbol: params.symbol,
          timeframe: params.timeframe,
          limit: pageLimit,
          endTimeMs: oldestMs - 1,
          autoBackfill: true,
        });
        const fetchDurationMs =
          (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;

        const olderBars = (resp.candles ?? []).filter((c) => c.openTimeMs < oldestMs);
        const prevLen = entry.candles.length;
        entry.candles = mergeSortedCandles(olderBars, entry.candles);
        const addedCount = Math.max(0, entry.candles.length - prevLen);
        entry.gaps = mergeDataGaps(entry.gaps, resp.gaps ?? []);
        if (resp.coverage) {
          entry.coverage = resp.coverage;
        }
        if (addedCount > 0) {
          entry.consecutiveEmptyOlderPages = 0;
          entry.hasMoreBefore =
            typeof resp.hasMoreBefore === 'boolean' ? resp.hasMoreBefore : true;
        } else if (!resp.error) {
          // Require 2 consecutive empty older pages before permanently locking out scroll-left,
          // so a single transient empty upstream response never kills historical pagination.
          const emptyStreak = (entry.consecutiveEmptyOlderPages ?? 0) + 1;
          entry.consecutiveEmptyOlderPages = emptyStreak;
          if (resp.hasMoreBefore === false || emptyStreak >= 2) {
            entry.hasMoreBefore = false;
          } else {
            entry.lastError = 'Empty historical page; retrying on next scroll';
            entry.lastErrorAtMs = Date.now();
          }
        }
        if (resp.error) {
          entry.lastError = resp.error;
          entry.lastErrorAtMs = Date.now();
        } else if (addedCount > 0) {
          entry.lastError = null;
          entry.lastErrorAtMs = undefined;
        }

        const shiftedVisibleRange =
          params.visibleRange &&
          Number.isFinite(params.visibleRange.from) &&
          Number.isFinite(params.visibleRange.to)
            ? {
                from: params.visibleRange.from + addedCount,
                to: params.visibleRange.to + addedCount,
              }
            : params.visibleRange;
        const evictedCount = this.enforceWindowBudget(entry, shiftedVisibleRange, {
          maxActiveCandles: params.maxActiveCandles,
          protectLeft: true,
        });
        this.touchSeries(key, entry);

        return {
          candles: entry.candles,
          gaps: entry.gaps,
          coverage: entry.coverage,
          hasMoreBefore: entry.hasMoreBefore,
          hasMoreAfter: entry.hasMoreAfter,
          addedCount,
          evictedCount,
          fetchDurationMs,
          error: entry.lastError,
        };
      } catch (err: unknown) {
        const fetchDurationMs =
          (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
        const msg = err instanceof Error ? err.message : String(err);
        entry.lastError = msg;
        entry.lastErrorAtMs = Date.now();
        return {
          candles: entry.candles,
          gaps: entry.gaps,
          coverage: entry.coverage,
          hasMoreBefore: entry.hasMoreBefore,
          hasMoreAfter: entry.hasMoreAfter,
          addedCount: 0,
          evictedCount: 0,
          fetchDurationMs,
          error: msg,
        };
      } finally {
        entry.isLoadingMore = false;
        this.inFlightCandleLoads.delete(inflightKey);
      }
    })();

    this.inFlightCandleLoads.set(inflightKey, promise);
    return promise;
  }

  /**
   * Restore the latest tail window (e.g., on Reset Chart if newer bars were evicted
   * while scrolling deep into history), preserving the live candle.
   */
  public async restoreLatestWindow(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
  }): Promise<HistoricalPageResult> {
    const identity = (params.instrumentId || params.symbol).trim().toUpperCase();
    const key = this.makeSeriesKey(identity, params.timeframe);
    const entry = this.seriesMap.get(key);
    const preservedLive = entry?.liveCandle ?? null;

    const result = await this.loadInitialWindow({
      instrumentId: params.instrumentId,
      symbol: params.symbol,
      timeframe: params.timeframe,
      limit: this.config.initialLimit,
      bypassCache: true,
    });

    const updated = this.seriesMap.get(key);
    if (updated && preservedLive) {
      const latestLoadedMs =
        updated.candles.length > 0
          ? updated.candles[updated.candles.length - 1].openTimeMs
          : 0;
      if (preservedLive.openTimeMs >= latestLoadedMs) {
        updated.candles = mergeSortedCandles(updated.candles, [preservedLive]);
        updated.liveCandle = preservedLive;
      }
    }
    return {
      ...result,
      candles: updated?.candles ?? result.candles,
    };
  }

  private extractProviderTag(raw?: string | null): string | null {
    const upper = (raw ?? '').trim().toUpperCase();
    if (!upper) return null;
    if (upper.includes(':')) {
      const head = upper.split(':')[0] ?? '';
      return head.split('_')[0] || head || null;
    }
    const knownProviders = [
      'BINANCE',
      'COINDCX',
      'FYERS',
      'EXNESS',
      'DUKASCOPY',
      'DELTA',
      'BYBIT',
      'OANDA',
      'OKX',
      'UPSTOX',
      'ZERODHA',
      'KITE',
    ];
    for (const p of knownProviders) {
      if (upper === p || upper.startsWith(`${p}_`)) {
        return p;
      }
    }
    return null;
  }

  private resolveIncomingProvider(
    instrumentIdOrSymbol: string,
    candle?: Pick<CanonicalCandle, 'instrumentId' | 'provider' | 'productType' | 'source'> | null,
  ): string | null {
    return (
      this.extractProviderTag(instrumentIdOrSymbol.includes(':') ? instrumentIdOrSymbol : null) ??
      this.extractProviderTag(candle?.instrumentId) ??
      this.extractProviderTag(candle?.provider) ??
      this.extractProviderTag(candle?.source)
    );
  }

  private resolveEntryProvider(entry: HistoricalSeriesWindow): string | null {
    const sample =
      entry.liveCandle ??
      (entry.candles.length > 0 ? entry.candles[entry.candles.length - 1] : null);
    return (
      this.extractProviderTag(entry.instrumentId.includes(':') ? entry.instrumentId : null) ??
      this.extractProviderTag(sample?.instrumentId) ??
      this.extractProviderTag(sample?.provider) ??
      this.extractProviderTag(sample?.source)
    );
  }

  private hasProviderConflict(
    instrumentIdOrSymbol: string,
    candle: Pick<CanonicalCandle, 'instrumentId' | 'provider' | 'productType' | 'source'> | null | undefined,
    entry: HistoricalSeriesWindow,
  ): boolean {
    const sample =
      entry.liveCandle ??
      (entry.candles.length > 0 ? entry.candles[entry.candles.length - 1] : null);
    const incomingInst = (candle?.instrumentId ?? (instrumentIdOrSymbol.includes(':') ? instrumentIdOrSymbol : '')).trim().toUpperCase();
    const entryInst = (entry.instrumentId.includes(':') ? entry.instrumentId : (sample?.instrumentId ?? '')).trim().toUpperCase();
    if (
      incomingInst.includes(':') &&
      entryInst.includes(':') &&
      incomingInst !== entryInst &&
      !isSameInstrumentId(incomingInst, entryInst)
    ) {
      return true;
    }
    const incomingProd = candle?.productType?.trim().toUpperCase();
    const entryProd = sample?.productType?.trim().toUpperCase();
    if (incomingProd && entryProd && incomingProd !== entryProd) {
      return true;
    }
    const incomingProvider = this.resolveIncomingProvider(instrumentIdOrSymbol, candle);
    const entryProvider = this.resolveEntryProvider(entry);
    if (incomingProvider && entryProvider && incomingProvider !== entryProvider) {
      return true;
    }
    return false;
  }

  private findCompatibleSeriesEntry(
    instrumentIdOrSymbol: string,
    timeframe: string,
    candle?: Pick<CanonicalCandle, 'instrumentId' | 'provider' | 'productType' | 'source'> | null,
  ): HistoricalSeriesWindow | undefined {
    const key = this.makeSeriesKey(instrumentIdOrSymbol, timeframe);
    const exact = this.seriesMap.get(key);
    if (exact) {
      return this.hasProviderConflict(instrumentIdOrSymbol, candle, exact) ? undefined : exact;
    }

    const candleInstId = candle?.instrumentId?.trim().toUpperCase();
    if (candleInstId && candleInstId.includes(':')) {
      const qualified = this.seriesMap.get(this.makeSeriesKey(candleInstId, timeframe));
      if (qualified && !this.hasProviderConflict(instrumentIdOrSymbol, candle, qualified)) {
        return qualified;
      }
    }

    // Qualified ID (e.g. 'BINANCE:SPOT:BTCUSDT' <-> 'BINANCE_SPOT:BTCUSDT') may match a canonical
    // alias series entry in seriesMap or a bare symbol ('BTCUSDT::1m') when provider/product agrees;
    // it never falls back to another provider's or product type's composite key.
    if (instrumentIdOrSymbol.includes(':') || (candleInstId && candleInstId.includes(':'))) {
      const refId = instrumentIdOrSymbol.includes(':') ? instrumentIdOrSymbol : (candleInstId as string);
      const tfSuffix = `::${timeframe}`;
      for (const [k, v] of this.seriesMap.entries()) {
        if (!k.endsWith(tfSuffix)) continue;
        const prefix = k.slice(0, -tfSuffix.length);
        if (prefix.includes(':') && isSameInstrumentId(prefix, refId)) {
          if (!this.hasProviderConflict(instrumentIdOrSymbol, candle, v)) {
            return v;
          }
        }
      }
      const parts = refId.split(':');
      const bareEntry = this.seriesMap.get(this.makeSeriesKey(parts[parts.length - 1], timeframe));
      if (bareEntry && !this.hasProviderConflict(instrumentIdOrSymbol, candle, bareEntry)) {
        return bareEntry;
      }
      return undefined;
    }

    // Bare symbol lookup (e.g. 'BTCUSDT'): allow matching a single unambiguous series entry
    // only when provider metadata agrees (or is neutral) and no competing provider matches.
    const upperBare = instrumentIdOrSymbol.trim().toUpperCase();
    const tfSuffix = `::${timeframe}`;
    const matches: HistoricalSeriesWindow[] = [];
    for (const [k, v] of this.seriesMap.entries()) {
      if (!k.endsWith(tfSuffix)) continue;
      const prefix = k.slice(0, -tfSuffix.length);
      if (prefix !== upperBare && !prefix.endsWith(`:${upperBare}`)) continue;
      if (this.hasProviderConflict(instrumentIdOrSymbol, candle, v)) continue;
      matches.push(v);
    }
    return matches.length === 1 ? matches[0] : undefined;
  }

  /**
   * Apply a live WebSocket candle update without overwriting older paginated history
   * and without evicting the live candle.
   */
  public applyLiveCandle(
    instrumentIdOrSymbol: string,
    timeframe: string,
    candle: CanonicalCandle,
    completedCandle?: CanonicalCandle,
    visibleRange?: { from: number; to: number } | null,
  ): {
    updatedWindow: boolean;
    candles: CanonicalCandle[] | null;
    appliedCandle?: CanonicalCandle | null;
    appliedCompletedCandle?: CanonicalCandle | null;
  } {
    const entry = this.findCompatibleSeriesEntry(instrumentIdOrSymbol, timeframe, candle);
    const pendingKey = entry?.key ?? this.makeSeriesKey(instrumentIdOrSymbol, timeframe);
    if (this.pendingLiveUpdates.has(pendingKey)) {
      this.pendingLiveUpdates.delete(pendingKey);
    } else if (this.pendingLiveUpdates.size >= Math.max(32, this.config.maxCachedSeries * 4)) {
      const oldestPending = this.pendingLiveUpdates.keys().next().value;
      if (oldestPending !== undefined) {
        this.pendingLiveUpdates.delete(oldestPending);
      }
    }
    this.pendingLiveUpdates.set(pendingKey, {
      candle,
      completed: completedCandle,
      receivedAtMs: Date.now(),
    });
    if (!entry) {
      return {
        updatedWindow: false,
        candles: null,
        appliedCandle: candle,
        appliedCompletedCandle: completedCandle ?? null,
      };
    }

    if (entry.hasMoreAfter) {
      entry.liveCandle = mergeCandlePreservingRange(entry.liveCandle, candle);
      // User is scrolled deep in detached history; keep liveCandle protected without snapping view
      return {
        updatedWindow: false,
        candles: null,
        appliedCandle: entry.liveCandle,
        appliedCompletedCandle: completedCandle ?? null,
      };
    }

    const incoming = completedCandle ? [completedCandle, candle] : [candle];
    entry.candles = mergeSortedCandles(entry.candles, incoming);
    const mergedLive =
      entry.candles.find((c) => c.openTimeMs === candle.openTimeMs) ??
      mergeCandlePreservingRange(entry.liveCandle, candle);
    const mergedCompleted = completedCandle
      ? (entry.candles.find((c) => c.openTimeMs === completedCandle.openTimeMs) ?? completedCandle)
      : null;
    entry.liveCandle = mergedLive;
    this.enforceWindowBudget(entry, visibleRange);
    this.touchSeries(entry.key, entry);
    this.rollUpLiveCandleIntoHigherCachedTimeframes(entry.instrumentId || instrumentIdOrSymbol, timeframe, mergedLive);
    return {
      updatedWindow: true,
      candles: entry.candles,
      appliedCandle: mergedLive,
      appliedCompletedCandle: mergedCompleted,
    };
  }

  /**
   * Keeps sibling cached higher timeframes of the same symbol live-synchronized in RAM
   * whenever a finer base timeframe ticks, so switching back to 5m/15m/1h/4h is 0ms fresh!
   */
  private rollUpLiveCandleIntoHigherCachedTimeframes(
    instrumentId: string,
    sourceTimeframe: string,
    liveBar: CanonicalCandle,
  ): void {
    const srcSec = getNominalTimeframeDurationSec(sourceTimeframe);
    if (!srcSec || srcSec <= 0) return;
    const normInst = instrumentId.trim().toUpperCase();
    const schedule = resolveLocalResampleSchedule(normInst);
    const nowMs = Date.now();

    for (const sibling of this.seriesMap.values()) {
      if (sibling.timeframe === sourceTimeframe) continue;
      if (sibling.hasMoreAfter || sibling.candles.length === 0) continue;
      const sibInst = (sibling.instrumentId || sibling.symbol).trim().toUpperCase();
      if (sibInst !== normInst && !isSameInstrumentId(sibInst, normInst)) continue;

      const targetSec = getNominalTimeframeDurationSec(sibling.timeframe);
      if (!targetSec || targetSec <= srcSec || targetSec % srcSec !== 0) continue;
      const targetBucketMs = targetSec * 1000;
      const bucketOpen = alignLocalCandleBucketOpenMs(
        liveBar.openTimeMs,
        sibling.timeframe,
        targetBucketMs,
        schedule,
      );
      const last = sibling.candles[sibling.candles.length - 1];
      if (!last || bucketOpen < last.openTimeMs) continue;

      if (bucketOpen === last.openTimeMs) {
        if (last.isComplete) continue;
        const updated: CanonicalCandle = {
          ...last,
          high: Math.max(last.high, liveBar.high, liveBar.close),
          low: Math.min(last.low, liveBar.low, liveBar.close),
          close: liveBar.close,
          isComplete: bucketOpen + targetBucketMs <= nowMs && liveBar.isComplete,
        };
        sibling.candles = [...sibling.candles.slice(0, -1), updated];
        sibling.liveCandle = updated;
      } else if (bucketOpen > last.openTimeMs && bucketOpen <= last.openTimeMs + targetBucketMs * 2) {
        const closedPrev: CanonicalCandle = last.isComplete ? last : { ...last, isComplete: true };
        const rolled: CanonicalCandle = {
          ...liveBar,
          timeframe: sibling.timeframe,
          openTimeMs: bucketOpen,
          isComplete: bucketOpen + targetBucketMs <= nowMs && liveBar.isComplete,
        };
        sibling.candles = [...sibling.candles.slice(0, -1), closedPrev, rolled];
        sibling.liveCandle = rolled;
      }
    }
  }

  public reconcileCandles(
    instrumentIdOrSymbol: string,
    timeframe: string,
    reconciled: readonly CanonicalCandle[],
    visibleRange?: { from: number; to: number } | null,
  ): { updatedWindow: boolean; candles: CanonicalCandle[] | null } {
    if (!reconciled || reconciled.length === 0) {
      return { updatedWindow: false, candles: null };
    }
    let reconciledTail = reconciled[reconciled.length - 1];
    for (const c of reconciled) {
      if (c.openTimeMs >= reconciledTail.openTimeMs) {
        reconciledTail = c;
      }
    }
    const entry = this.findCompatibleSeriesEntry(instrumentIdOrSymbol, timeframe, reconciledTail);
    if (!entry) {
      return { updatedWindow: false, candles: null };
    }
    if (entry.hasMoreAfter) {
      return { updatedWindow: false, candles: null };
    }
    entry.candles = mergeSortedCandles(entry.candles, reconciled);
    if (
      reconciledTail &&
      (!entry.liveCandle || reconciledTail.openTimeMs >= entry.liveCandle.openTimeMs)
    ) {
      entry.liveCandle =
        entry.liveCandle && entry.liveCandle.openTimeMs === reconciledTail.openTimeMs
          ? mergeCandlePreservingRange(entry.liveCandle, reconciledTail)
          : reconciledTail;
    }
    this.enforceWindowBudget(entry, visibleRange);
    this.touchSeries(entry.key, entry);
    return { updatedWindow: true, candles: entry.candles };
  }

  // ── Lazy & Paginated Footprint Support (Phase 5) ──────────────────────────

  public getFootprintWindow(
    instrumentIdOrSymbol: string,
    timeframe: string,
  ): FootprintSeriesWindow | null {
    const key = this.makeSeriesKey(instrumentIdOrSymbol, timeframe);
    return this.footprintMap.get(key) ?? null;
  }

  public async loadInitialFootprint(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    limit?: number;
    startTimeMs?: number;
    endTimeMs?: number;
    maxActiveFootprintCandles?: number;
  }): Promise<FootprintSeriesWindow> {
    const identity = (params.instrumentId || params.symbol).trim().toUpperCase();
    const key = this.makeSeriesKey(identity, params.timeframe);
    const limit = Math.max(10, params.limit ?? this.config.footprintInitialLimit);
    const maxKeep = Math.max(limit, params.maxActiveFootprintCandles ?? this.config.maxActiveFootprintCandles);

    const resp = await backendClient.fetchFootprintClusters({
      instrumentId: params.instrumentId,
      symbol: params.symbol,
      timeframe: params.timeframe,
      limit,
      ...(typeof params.startTimeMs === 'number' ? { startTimeMs: params.startTimeMs } : {}),
      ...(typeof params.endTimeMs === 'number' ? { endTimeMs: params.endTimeMs } : {}),
    });

    const byTime = new Map<number, FootprintCandle>();
    const existing = this.footprintMap.get(key);
    if (existing) {
      for (const c of existing.candles) {
        byTime.set(c.candleOpenMs, c);
      }
    }
    for (const c of resp.candles ?? []) {
      const prev = byTime.get(c.candleOpenMs);
      if (!prev || (c.updatedAtMs ?? 0) >= (prev.updatedAtMs ?? 0)) {
        byTime.set(c.candleOpenMs, c);
      }
    }
    const sorted = Array.from(byTime.values())
      .sort((a, b) => a.candleOpenMs - b.candleOpenMs)
      .slice(-maxKeep);

    const fpWindow: FootprintSeriesWindow = {
      key,
      candles: sorted,
      availability: resp.availability ?? null,
      hasMoreBefore: (resp.candles?.length ?? 0) >= limit,
      isLoadingMore: false,
      lastAccessedAtMs: Date.now(),
    };
    this.touchInnerFootprintLru(key, fpWindow);
    return fpWindow;
  }

  private touchInnerFootprintLru(key: string, fpWindow: FootprintSeriesWindow): void {
    fpWindow.lastAccessedAtMs = Date.now();
    this.footprintMap.delete(key);
    this.footprintMap.set(key, fpWindow);
    while (this.footprintMap.size > this.config.maxCachedSeries) {
      const oldestKey = this.footprintMap.keys().next().value;
      if (!oldestKey || oldestKey === key) break;
      this.footprintMap.delete(oldestKey);
    }
  }

  public async loadInitialInnerFootprint(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    startTimeMs?: number;
    endTimeMs?: number;
    limit?: number;
    forceRefresh?: boolean;
  }): Promise<FootprintSeriesWindow> {
    const identity = (params.instrumentId || params.symbol).trim().toUpperCase();
    const key = `inner::${this.makeSeriesKey(identity, params.timeframe)}`;
    const limit = Math.max(5, Math.min(200, params.limit ?? 80));

    const existing = this.footprintMap.get(key);
    if (
      !params.forceRefresh &&
      existing &&
      existing.candles.length > 0 &&
      params.startTimeMs !== undefined &&
      params.endTimeMs !== undefined
    ) {
      const firstMs = existing.candles[0].candleOpenMs;
      const lastMs = existing.candles[existing.candles.length - 1].candleOpenMs;
      const allClosedComplete = existing.candles.every(
        (c) => c.completenessStatus === 'COMPLETE' || c.completenessStatus === 'PARTIAL',
      );
      if (allClosedComplete && firstMs <= params.startTimeMs && lastMs >= params.endTimeMs - 60_000) {
        this.touchInnerFootprintLru(key, existing);
        return existing;
      }
    }

    const resp = await backendClient.fetchInnerFootprintClusters({
      instrumentId: params.instrumentId,
      symbol: params.symbol,
      timeframe: params.timeframe,
      startTimeMs: params.startTimeMs,
      endTimeMs: params.endTimeMs,
      limit,
    });

    const byTime = new Map<number, FootprintCandle>();
    if (existing) {
      for (const c of existing.candles) {
        byTime.set(c.candleOpenMs, c);
      }
    }
    for (const c of resp.candles ?? []) {
      byTime.set(c.candleOpenMs, c);
    }
    const sorted = Array.from(byTime.values())
      .sort((a, b) => a.candleOpenMs - b.candleOpenMs)
      .slice(-this.config.maxActiveFootprintCandles);

    const fpWindow: FootprintSeriesWindow = {
      key,
      candles: sorted,
      availability: resp.availability ?? existing?.availability ?? null,
      hasMoreBefore: (resp.candles?.length ?? 0) >= Math.min(limit, 5),
      isLoadingMore: false,
      lastAccessedAtMs: Date.now(),
    };
    this.touchInnerFootprintLru(key, fpWindow);
    return fpWindow;
  }

  public async loadOlderInnerFootprintPage(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    startTimeMs?: number;
    endTimeMs: number;
    limit?: number;
  }): Promise<FootprintCandle[]> {
    const identity = (params.instrumentId || params.symbol).trim().toUpperCase();
    const key = `inner::${this.makeSeriesKey(identity, params.timeframe)}`;
    let fpWindow = this.footprintMap.get(key);
    if (!fpWindow) {
      fpWindow = {
        key,
        candles: [],
        availability: null,
        hasMoreBefore: true,
        isLoadingMore: false,
        lastAccessedAtMs: Date.now(),
      };
      this.touchInnerFootprintLru(key, fpWindow);
    }
    if (fpWindow.isLoadingMore) {
      return fpWindow.candles;
    }

    const inflightKey = `${key}::range::${params.startTimeMs ?? 'auto'}::${params.endTimeMs}`;
    const existingPromise = this.inFlightFootprintLoads.get(inflightKey);
    if (existingPromise) {
      return existingPromise;
    }

    const pageLimit = Math.max(10, Math.min(200, params.limit ?? 60));
    fpWindow.isLoadingMore = true;

    const promise = (async (): Promise<FootprintCandle[]> => {
      try {
        const resp = await backendClient.fetchInnerFootprintClusters({
          instrumentId: params.instrumentId,
          symbol: params.symbol,
          timeframe: params.timeframe,
          startTimeMs: params.startTimeMs,
          endTimeMs: params.endTimeMs,
          limit: pageLimit,
        });

        const byTime = new Map<number, FootprintCandle>();
        for (const c of fpWindow.candles) {
          byTime.set(c.candleOpenMs, c);
        }
        for (const c of resp.candles ?? []) {
          byTime.set(c.candleOpenMs, c);
        }
        const merged = Array.from(byTime.values()).sort(
          (a, b) => a.candleOpenMs - b.candleOpenMs,
        );
        fpWindow.candles =
          merged.length > this.config.maxActiveFootprintCandles
            ? merged.slice(0, this.config.maxActiveFootprintCandles)
            : merged;
        fpWindow.hasMoreBefore = (resp.candles?.length ?? 0) > 0;
        this.touchInnerFootprintLru(key, fpWindow);
        return fpWindow.candles;
      } finally {
        fpWindow.isLoadingMore = false;
        this.inFlightFootprintLoads.delete(inflightKey);
      }
    })();

    this.inFlightFootprintLoads.set(inflightKey, promise);
    return promise;
  }

  public async loadOlderFootprintPage(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    startTimeMs?: number;
    endTimeMs: number;
    limit?: number;
    maxActiveFootprintCandles?: number;
  }): Promise<FootprintCandle[]> {
    const identity = (params.instrumentId || params.symbol).trim().toUpperCase();
    const key = this.makeSeriesKey(identity, params.timeframe);
    const fpWindow = this.footprintMap.get(key);
    if (!fpWindow || !fpWindow.hasMoreBefore || fpWindow.isLoadingMore) {
      return fpWindow?.candles ?? [];
    }

    const inflightKey = `${key}::fp::${params.endTimeMs}`;
    const existingPromise = this.inFlightFootprintLoads.get(inflightKey);
    if (existingPromise) {
      return existingPromise;
    }

    const pageLimit = Math.max(10, params.limit ?? this.config.footprintPageSize);
    const maxKeep = Math.max(pageLimit, params.maxActiveFootprintCandles ?? this.config.maxActiveFootprintCandles);
    fpWindow.isLoadingMore = true;

    const promise = (async (): Promise<FootprintCandle[]> => {
      try {
        const resp = await backendClient.fetchFootprintClusters({
          instrumentId: params.instrumentId,
          symbol: params.symbol,
          timeframe: params.timeframe,
          ...(typeof params.startTimeMs === 'number' ? { startTimeMs: params.startTimeMs } : {}),
          endTimeMs: params.endTimeMs,
          limit: pageLimit,
        });

        const byTime = new Map<number, FootprintCandle>();
        for (const c of resp.candles ?? []) {
          byTime.set(c.candleOpenMs, c);
        }
        for (const c of fpWindow.candles) {
          const prev = byTime.get(c.candleOpenMs);
          if (!prev || (c.updatedAtMs ?? 0) >= (prev.updatedAtMs ?? 0)) {
            byTime.set(c.candleOpenMs, c);
          }
        }
        const merged = Array.from(byTime.values()).sort(
          (a, b) => a.candleOpenMs - b.candleOpenMs,
        );
        fpWindow.candles =
          merged.length > maxKeep
            ? merged.slice(0, maxKeep)
            : merged;
        fpWindow.hasMoreBefore = (resp.candles?.length ?? 0) >= pageLimit;
        fpWindow.lastAccessedAtMs = Date.now();
        return fpWindow.candles;
      } finally {
        fpWindow.isLoadingMore = false;
        this.inFlightFootprintLoads.delete(inflightKey);
      }
    })();

    this.inFlightFootprintLoads.set(inflightKey, promise);
    return promise;
  }

  public applyLiveFootprint(
    instrumentIdOrSymbol: string,
    timeframe: string,
    event: FootprintLiveUpdateEvent,
  ): void {
    const key = this.makeSeriesKey(instrumentIdOrSymbol, timeframe);
    const fpWindow = this.footprintMap.get(key);
    if (!fpWindow || !event?.candle) return;
    const idx = fpWindow.candles.findIndex(
      (c) => c.candleOpenMs === event.candle.candleOpenMs,
    );
    if (idx >= 0) {
      fpWindow.candles[idx] = event.candle;
    } else {
      fpWindow.candles = [...fpWindow.candles, event.candle]
        .sort((a, b) => a.candleOpenMs - b.candleOpenMs)
        .slice(-this.config.maxActiveFootprintCandles);
    }
    fpWindow.lastAccessedAtMs = Date.now();
  }
}

export const historicalDataManager = new HistoricalDataManager();
