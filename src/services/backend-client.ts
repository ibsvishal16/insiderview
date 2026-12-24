import { DEFAULT_CHART_SETTINGS, sanitizeChartSettings } from '../chart-engine/chart-settings';
import type { ChartDrawingObject } from '../chart-engine/drawing-tools';
import {
  alignForexMultiHourBucketOpenMs,
  getNominalTimeframeDurationSec,
  isCandleSeriesContinuous,
  isForexMarketClosedAt,
  isForexNyInstrument,
  isTickTimeframe,
  parseTimeframeInput,
} from '../utils/timeframe';
import { tickAggregator } from '../chart-engine/tick-aggregator';
import {
  buildOptionChartInstrumentId,
  extractPaperOptionDisplay,
  generateOptionCandles,
  getOptionStrikeIv,
  getOptionStrikeMeta,
  isIndianOptionSymbol,
  isIndianOptionUnderlying,
  isOptionSymbolLike,
  parseOptionContract,
  recordOptionContractMeta,
  recordOptionStrikeMeta,
  resolveOptionChartProvider,
} from './trading/OptionPricingEngine';
import type { InstrumentTickerSnapshot, OptionPositionMeta } from '../types/market';
import { mergeCandlePreservingRange } from '../utils/candle-merge';
import { answerOfflineInsiderviewQuestion } from '../utils/offlineAiKnowledge';
import { runLocalPythonStrategy } from '../chart-engine/local-python-strategy-engine';
import { sharedCloudSyncClient } from './cloudSyncClient';
import {
  fetchCloudFootprintArchive,
  fetchCloudWhaleArchive,
  mirrorFootprintToCloudArchive,
  mirrorWhalesToCloudArchive,
} from './cloudTickArchiveClient';
import {
  DEFAULT_WORKSPACE_LAYOUT,
  persistUiSessionSnapshot,
  sanitizeChartTemplates,
  sanitizeIndicatorTemplates,
  sanitizeDrawingTemplates,
  sanitizeDrawingToolDefaults,
  sanitizeUserDrawings,
  sanitizeWorkspaceLayout,
  useAppStore,
} from '../store/useAppStore';
import type {
  AuthSessionResponse,
  BackendStatus,
  CandleCoverageMetadata,
  CanonicalCandle,
  ChartSettings,
  ChartSettingsTemplate,
  DataGap,
  FyersConfigPayload,
  FyersConfigView,
  FyersConnectionTestResult,
  ExnessConfigPayload,
  ExnessConfigView,
  ExnessConnectionTestResult,
  FootprintAvailability,
  FootprintLatestResponse,
  FootprintQueryResponse,
  Instrument,
  OptionChainSnapshot,
  OrderBookSnapshotView,
  OrderBookHistorySnapshot,
  Timeframe,
  TimeSalesResponse,
  UserWorkspacePreferences,
  WorkspaceLayoutSettings,
} from '../types/market';
import type {
  ScannerConfig,
  ScannerRuntimeStatus,
  ScannerValidationResult,
  UnifiedAlertEvent,
} from '../types/scanner';

/**
 * Frontend REST & IPC Client Service with Bounded In-Memory Tier-1 Cache.
 *
 * Security Boundary:
 * All requests traverse the narrowly scoped `window.insiderview` contextBridge API
 * so the permanent backend session token never enters the Chromium renderer process.
 */
export class BackendCommunicationClient {
  private readonly seriesCache = new Map<
    string,
    {
      candles: CanonicalCandle[];
      gaps: DataGap[];
      hasMoreBefore?: boolean;
      coverage?: CandleCoverageMetadata;
      requestedLimit?: number;
      cachedAtMs: number;
    }
  >();
  private readonly maxCachedSeries = 32;
  private readonly inFlightWorkspaceSaves = new Map<string, Promise<boolean>>();
  private readonly pendingWorkspaceSaves = new Map<
    string,
    {
      category: string;
      buildPayload: () => Record<string, unknown> | null;
      resolvers: Array<(ok: boolean) => void>;
    }
  >();
  private pendingDebounceCanceller: (() => void) | null = null;
  private workspaceSavedPayloadCache = new WeakMap<object, Map<string, string>>();
  private logicalRangeDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingLogicalRange: {
    seriesKey: string;
    range: { from: number; to: number };
  } | null = null;

  public setPendingDebounceCanceller(canceller: (() => void) | null): void {
    this.pendingDebounceCanceller = canceller;
  }

  public scheduleSaveChartLogicalRange(
    seriesKey: string,
    range: { from: number; to: number },
  ): void {
    if (!Number.isFinite(range.from) || !Number.isFinite(range.to)) {
      return;
    }
    const cleanRange = {
      from: Number(range.from.toFixed(2)),
      to: Number(range.to.toFixed(2)),
    };
    this.pendingLogicalRange = {
      seriesKey,
      range: cleanRange,
    };
    useAppStore.getState().setChartVisibleLogicalRange(cleanRange, seriesKey);

    if (this.logicalRangeDebounceTimer) {
      clearTimeout(this.logicalRangeDebounceTimer);
    }
    this.logicalRangeDebounceTimer = setTimeout(() => {
      this.logicalRangeDebounceTimer = null;
      void this.flushPendingLogicalRange();
    }, 1000);
  }

  public async flushPendingLogicalRange(): Promise<boolean> {
    if (this.logicalRangeDebounceTimer) {
      clearTimeout(this.logicalRangeDebounceTimer);
      this.logicalRangeDebounceTimer = null;
    }
    if (!this.pendingLogicalRange) {
      return true;
    }
    this.pendingLogicalRange = null;
    return this.saveUserWorkspaceProfile({ skipIfUnchanged: true });
  }

  public cancelPendingLogicalRange(): void {
    if (this.logicalRangeDebounceTimer) {
      clearTimeout(this.logicalRangeDebounceTimer);
      this.logicalRangeDebounceTimer = null;
    }
    this.pendingLogicalRange = null;
  }

  private async executeWorkspaceSaveCall(
    key: string,
    category: string,
    buildPayload: () => Record<string, unknown> | null,
    options: { skipIfUnchanged?: boolean } = {},
  ): Promise<boolean> {
    const state = useAppStore.getState();
    const saveFn = window.insiderview?.workspace?.saveKey;
    if (
      !state.currentUser ||
      state.authState !== 'AUTHENTICATED' ||
      !saveFn
    ) {
      return false;
    }
    const payload = buildPayload();
    if (!payload) {
      return false;
    }
    let serialized: string | null = null;
    try {
      serialized = JSON.stringify(payload);
    } catch {
      serialized = null;
    }
    const cacheKey = `${state.currentUser.id}::${key}`;
    if (options.skipIfUnchanged && serialized !== null) {
      const fnCache = this.workspaceSavedPayloadCache.get(saveFn);
      if (fnCache?.get(cacheKey) === serialized) {
        return true;
      }
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const latest = useAppStore.getState();
      if (!latest.currentUser || latest.authState !== 'AUTHENTICATED') {
        return false;
      }
      try {
        const resp = await saveFn({
          key,
          value: payload,
          category,
        });
        const ok = Boolean(resp?.ok !== false);
        if (ok && serialized !== null) {
          let fnCache = this.workspaceSavedPayloadCache.get(saveFn);
          if (!fnCache) {
            fnCache = new Map<string, string>();
            this.workspaceSavedPayloadCache.set(saveFn, fnCache);
          }
          fnCache.set(`${latest.currentUser.id}::${key}`, serialized);
        }
        return ok;
      } catch {
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 90));
        }
      }
    }
    return false;
  }

  private async saveWorkspaceKeySerialized(
    key: string,
    category: string,
    buildPayload: () => Record<string, unknown> | null,
    options: { skipIfUnchanged?: boolean } = {},
  ): Promise<boolean> {
    const inFlight = this.inFlightWorkspaceSaves.get(key);
    if (inFlight) {
      return new Promise<boolean>((resolve) => {
        const existing = this.pendingWorkspaceSaves.get(key);
        if (existing) {
          existing.category = category;
          existing.buildPayload = buildPayload;
          existing.resolvers.push(resolve);
        } else {
          this.pendingWorkspaceSaves.set(key, {
            category,
            buildPayload,
            resolvers: [resolve],
          });
        }
      });
    }

    const runFlight = async (): Promise<boolean> => {
      let result = false;
      try {
        result = await this.executeWorkspaceSaveCall(key, category, buildPayload, options);
      } finally {
        const pending = this.pendingWorkspaceSaves.get(key);
        if (pending) {
          this.pendingWorkspaceSaves.delete(key);
          const followUp = this.executeWorkspaceSaveCall(
            key,
            pending.category,
            pending.buildPayload,
            options,
          )
            .then((nextOk) => {
              pending.resolvers.forEach((r) => r(nextOk));
              return nextOk;
            })
            .catch(() => {
              pending.resolvers.forEach((r) => r(false));
              return false;
            })
            .finally(() => {
              this.inFlightWorkspaceSaves.delete(key);
            });
          this.inFlightWorkspaceSaves.set(key, followUp);
        } else {
          this.inFlightWorkspaceSaves.delete(key);
        }
      }
      return result;
    };

    const task = runFlight();
    this.inFlightWorkspaceSaves.set(key, task);
    return task;
  }

  private getCacheKey(instrumentIdOrSymbol: string, timeframe: string): string {
    return `${instrumentIdOrSymbol.toUpperCase()}:${timeframe}`;
  }

  public invalidateCache(instrumentIdOrSymbol?: string): void {
    if (!instrumentIdOrSymbol) {
      this.seriesCache.clear();
      this.workspaceSavedPayloadCache = new WeakMap<object, Map<string, string>>();
      return;
    }
    const target = instrumentIdOrSymbol.toUpperCase();
    for (const key of this.seriesCache.keys()) {
      if (key.startsWith(`${target}:`) || key.includes(`:${target}:`)) {
        this.seriesCache.delete(key);
      }
    }
  }

  public async getHealthStatus(): Promise<BackendStatus> {
    if (!window.insiderview) {
      throw new Error('Electron contextBridge is not available');
    }
    return window.insiderview.system.getStatus();
  }

  public async getDiagnostics(): Promise<Record<string, unknown>> {
    if (!window.insiderview) {
      throw new Error('Electron contextBridge is not available');
    }
    return window.insiderview.system.getDiagnostics();
  }

  public async getHealthTelemetry(): Promise<import('../types/market').SystemHealthTelemetry | null> {
    if (!window.insiderview?.system?.getHealthTelemetry) {
      return null;
    }
    try {
      return await window.insiderview.system.getHealthTelemetry();
    } catch {
      return null;
    }
  }

  public async fetchInstruments(filter?: {
    category?: string;
    provider?: string;
    productType?: string;
    search?: string;
  }): Promise<{ count: number; instruments: Instrument[] }> {
    if (!window.insiderview) {
      throw new Error('Electron contextBridge is not available');
    }
    return window.insiderview.instruments.list(filter);
  }

  public async refreshInstruments(): Promise<Record<string, unknown>> {
    if (!window.insiderview?.instruments?.refresh) {
      throw new Error('Electron contextBridge refresh is not available');
    }
    return window.insiderview.instruments.refresh();
  }

  public async getProviderStatus(): Promise<Record<string, unknown>> {
    if (!window.insiderview?.instruments?.providerStatus) {
      throw new Error('Electron contextBridge providerStatus is not available');
    }
    return window.insiderview.instruments.providerStatus();
  }

  public async cancelPendingCandleLoads(ownerId: string): Promise<void> {
    const cleanOwnerId = typeof ownerId === 'string' ? ownerId.trim() : '';
    if (!cleanOwnerId) return;
    try {
      await window.insiderview?.candles?.cancel?.(cleanOwnerId);
    } catch {
      // Ignore cancellation IPC errors during unmount/teardown
    }
  }

  public async fetchCandles(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    limit?: number;
    startTimeMs?: number;
    endTimeMs?: number;
    autoBackfill?: boolean;
    forceRefresh?: boolean;
    bypassCache?: boolean;
    staleWhileRevalidate?: boolean;
    priority?: 'high' | 'low';
    ownerId?: string;
  }): Promise<{
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    count: number;
    candles: CanonicalCandle[];
    gaps: DataGap[];
    hasMoreBefore?: boolean;
    coverage?: CandleCoverageMetadata;
    error?: string;
    perf?: {
      path: 'SWR_CACHE' | 'CACHE_HIT' | 'COLD_NETWORK';
      cacheMs: number;
      reconcileMs: number;
      networkMs: number;
      totalMs: number;
    };
  }> {
    const isRangeQuery =
      params.startTimeMs !== undefined || params.endTimeMs !== undefined;
    const isChartSeriesQuery =
      !isRangeQuery && !params.bypassCache && (params.limit ?? 350) >= 50;
    const identityKey = (params.instrumentId || params.symbol).trim().toUpperCase();
    const key = this.getCacheKey(identityKey, params.timeframe);
    if (isChartSeriesQuery && this.seriesCache.has(key)) {
      const entry = this.seriesCache.get(key)!;
      const tfSec = getNominalTimeframeDurationSec(params.timeframe) ?? 60;
      const tfMs = tfSec * 1000;
      const nowMs = Date.now();
      const latestCandleMs =
        entry.candles.length > 0
          ? entry.candles[entry.candles.length - 1].openTimeMs
          : 0;
      const isForex = identityKey.startsWith('EXNESS') || identityKey.includes('FOREX');
      const isFresh =
        latestCandleMs > 0 &&
        (latestCandleMs >= nowMs - (2 * tfMs + 60_000) ||
          (isForex && isForexMarketClosedAt(nowMs, latestCandleMs, identityKey)));
      const isContinuous = isCandleSeriesContinuous(
        entry.candles,
        params.timeframe,
        identityKey,
        entry.gaps,
      );

      const requestedLimit = params.limit ?? 350;
      const parsedTf = parseTimeframeInput(params.timeframe);
      const minExpectedBars =
        parsedTf?.unit === 'M'
          ? parsedTf.count >= 3
            ? 3
            : 8
          : parsedTf?.unit === 'W'
            ? 6
            : 10;
      const isTinyTruncatedFallback =
        entry.hasMoreBefore === true &&
        entry.candles.length < minExpectedBars &&
        requestedLimit >= Math.max(20, minExpectedBars * 2);
      const cachedLimitSatisfies =
        !isTinyTruncatedFallback &&
        typeof entry.requestedLimit === 'number' &&
        entry.requestedLimit >= requestedLimit;
      const hasSufficientDepth =
        entry.candles.length >= requestedLimit ||
        entry.hasMoreBefore === false ||
        cachedLimitSatisfies;
      if (isFresh && isContinuous && hasSufficientDepth) {
        // True LRU: refresh key position to most-recently-used on cache hit
        this.seriesCache.delete(key);
        this.seriesCache.set(key, entry);
        return {
          instrumentId: identityKey,
          symbol: params.symbol.toUpperCase(),
          timeframe: params.timeframe,
          count: entry.candles.length,
          candles: entry.candles,
          gaps: entry.gaps,
          hasMoreBefore: entry.hasMoreBefore,
          coverage: entry.coverage,
        };
      } else {
        // Evict stale or broken series from cache
        this.seriesCache.delete(key);
      }
    }

    if (isTickTimeframe(params.timeframe)) {
      let tickCandles = tickAggregator.getCandles(identityKey, params.timeframe);
      if (tickCandles.length === 0 && window.insiderview?.candles) {
        try {
          const baseResp = await window.insiderview.candles.get({
            ...(params.instrumentId ? { instrumentId: params.instrumentId } : {}),
            symbol: params.symbol,
            timeframe: '1m',
            limit: Math.max(500, params.limit ?? 500),
          });
          if (baseResp?.candles && baseResp.candles.length > 0) {
            tickAggregator.seedFromCandles(identityKey, params.timeframe, baseResp.candles, {
              symbol: params.symbol,
              instrumentId: identityKey,
            });
            tickCandles = tickAggregator.getCandles(identityKey, params.timeframe);
          }
        } catch (err) {
          console.warn('[TickAggregator] Base seed fetch fallback:', err);
        }
      }

      const tickResp = {
        instrumentId: identityKey,
        symbol: params.symbol.toUpperCase(),
        timeframe: params.timeframe,
        count: tickCandles.length,
        candles: tickCandles,
        gaps: [],
        hasMoreBefore: false,
      };
      if (!isRangeQuery && tickCandles.length > 0) {
        this.seriesCache.set(key, {
          candles: tickResp.candles,
          gaps: tickResp.gaps,
          hasMoreBefore: tickResp.hasMoreBefore,
          cachedAtMs: Date.now(),
        });
      }
      return tickResp;
    }

    const isOptionContract = isOptionSymbolLike(params.symbol, identityKey);

    if (isOptionContract) {
      const optProvider = resolveOptionChartProvider(params.symbol, identityKey);
      const isIndianOpt = optProvider === 'FYERS';
      const isCoinDcxOpt = optProvider === 'COINDCX';

      // 1a. For Indian NSE/BSE options, try genuine FYERS historical OHLCV candles first when available
      if (isIndianOpt && window.insiderview?.candles) {
        try {
          const realOptResp = await window.insiderview.candles.get({
            instrumentId: identityKey.startsWith('FYERS:OPTIONS:') ? identityKey : undefined,
            symbol: params.symbol,
            timeframe: params.timeframe,
            limit: params.limit ?? 350,
            startTimeMs: params.startTimeMs,
            endTimeMs: params.endTimeMs,
            forceRefresh: params.forceRefresh,
          });
          if (realOptResp?.candles && realOptResp.candles.length >= 3) {
            if (!isRangeQuery && !params.bypassCache) {
              this.seriesCache.set(key, {
                candles: realOptResp.candles,
                gaps: realOptResp.gaps ?? [],
                hasMoreBefore: Boolean(realOptResp.hasMoreBefore),
                coverage: realOptResp.coverage,
                cachedAtMs: Date.now(),
              });
            }
            return realOptResp;
          }
        } catch (err) {
          console.warn('[OptionsCandles] FYERS option history fallback:', err);
        }
      }

      // 2. Derive analytical Black-Scholes option premium candles from real underlying bars
      //    (For CoinDCX crypto options, strictly prioritize CoinDCX Futures/Spot underlying candles!)
      const parsed = parseOptionContract(params.symbol);
      let underlyingCandles: any[] | undefined = undefined;

      if (window.insiderview?.candles) {
        try {
          const candidateTargets: Array<{ instrumentId?: string; symbol: string }> = isIndianOpt
            ? Array.from(
                new Set(
                  [
                    parsed.underlyingLookupSymbol,
                    parsed.underlying === 'NIFTY' ? 'NIFTY 50' : null,
                    parsed.underlying,
                  ].filter(Boolean) as string[],
                ),
              ).map((symbol) => ({ symbol }))
            : isCoinDcxOpt
              ? [
                  {
                    instrumentId: `COINDCX_FUTURES:B-${parsed.underlying}_USDT`,
                    symbol: `B-${parsed.underlying}_USDT`,
                  },
                  {
                    instrumentId: `COINDCX_SPOT:B-${parsed.underlying}_USDT`,
                    symbol: `B-${parsed.underlying}_USDT`,
                  },
                  { symbol: `${parsed.underlying}USDT` },
                  { symbol: parsed.underlying },
                ]
              : (
                  [
                    parsed.underlyingLookupSymbol,
                    parsed.underlying === 'XAUT' ? 'XAUUSDT' : null,
                    parsed.underlying === 'XAUT' ? 'XAUUSD' : null,
                    parsed.underlying === 'XAUT' ? 'XAUTUSDT' : null,
                    `${parsed.underlying}USDT`,
                    parsed.underlying,
                  ].filter(Boolean) as string[]
                ).map((symbol) => ({ symbol }));

          for (const target of candidateTargets) {
            const uResp = await window.insiderview.candles.get({
              ...(target.instrumentId ? { instrumentId: target.instrumentId } : {}),
              symbol: target.symbol,
              timeframe: params.timeframe,
              limit: params.limit ?? 350,
              startTimeMs: params.startTimeMs,
              endTimeMs: params.endTimeMs,
            });
            if (uResp?.candles && uResp.candles.length > 0) {
              underlyingCandles = uResp.candles;
              break;
            }
          }

          if (!underlyingCandles || underlyingCandles.length === 0) {
            const tfMsMap: Record<string, number> = {
              '2h': 7200000,
              '4h': 14400000,
              '6h': 21600000,
              '8h': 28800000,
              '12h': 43200000,
              '1d': 86400000,
              '1D': 86400000,
            };
            const targetMs = tfMsMap[params.timeframe];
            if (targetMs) {
              for (const target of candidateTargets) {
                const u1h = await window.insiderview.candles.get({
                  ...(target.instrumentId ? { instrumentId: target.instrumentId } : {}),
                  symbol: target.symbol,
                  timeframe: '1h',
                  limit: 1000,
                });
                if (u1h?.candles && u1h.candles.length > 0) {
                  const useFxNyMultiHour =
                    targetMs > 3_600_000 &&
                    targetMs < 86_400_000 &&
                    isForexNyInstrument(params.instrumentId || target.symbol);
                  const groups = new Map<number, any[]>();
                  for (const c of u1h.candles) {
                    const bucket = useFxNyMultiHour
                      ? alignForexMultiHourBucketOpenMs(c.openTimeMs, targetMs)
                      : Math.floor(c.openTimeMs / targetMs) * targetMs;
                    const arr = groups.get(bucket) || [];
                    arr.push(c);
                    groups.set(bucket, arr);
                  }
                  const agg = [];
                  for (const [openTimeMs, list] of groups.entries()) {
                    list.sort((a, b) => a.openTimeMs - b.openTimeMs);
                    let hi = -Infinity;
                    let lo = Infinity;
                    let volSum = 0;
                    for (let li = 0; li < list.length; li++) {
                      const item = list[li];
                      if (item.high > hi) hi = item.high;
                      if (item.low < lo) lo = item.low;
                      volSum += item.volume || 0;
                    }
                    agg.push({
                      openTimeMs,
                      open: list[0].open,
                      high: hi,
                      low: lo,
                      close: list[list.length - 1].close,
                      volume: volSum,
                    });
                  }
                  underlyingCandles = agg.sort((a, b) => a.openTimeMs - b.openTimeMs);
                  if (underlyingCandles.length > 0) break;
                }
              }
            }
          }
        } catch {
          // Fallback to deterministic continuous diffusion
        }
      }

      const snapshots = useAppStore.getState().tickerSnapshots;
      const symUpper = params.symbol.toUpperCase();
      const optSnap =
        snapshots[identityKey] ||
        snapshots[params.symbol] ||
        snapshots[symUpper] ||
        snapshots[`COINDCX:OPTIONS:${symUpper}`] ||
        snapshots[`OPTION:${symUpper}`];
      const cachedMeta = getOptionStrikeMeta(params.symbol);
      const baseLtp = optSnap?.lastPrice ?? cachedMeta?.ltp;
      const strikeIv = getOptionStrikeIv(params.symbol);

      const generatedOptionCandles = generateOptionCandles({
        symbol: params.symbol,
        timeframe: params.timeframe,
        limit: params.limit,
        basePrice: baseLtp,
        iv: strikeIv,
        underlyingCandles,
      });
      const optionCandles = isCoinDcxOpt
        ? generatedOptionCandles.map((c) => ({
            ...c,
            instrumentId: identityKey.startsWith('COINDCX:') ? identityKey : `COINDCX:OPTIONS:${symUpper}`,
            source: underlyingCandles && underlyingCandles.length > 0 ? 'COINDCX_OPTION_DERIVED' : 'COINDCX_OPTION_SYNTHETIC',
          }))
        : generatedOptionCandles;

      const optResp = {
        instrumentId: identityKey,
        symbol: symUpper,
        timeframe: params.timeframe,
        count: optionCandles.length,
        candles: optionCandles as any,
        gaps: [],
        hasMoreBefore: false,
      };

      if (!isRangeQuery && !params.bypassCache) {
        this.seriesCache.set(key, {
          candles: optResp.candles,
          gaps: optResp.gaps,
          hasMoreBefore: optResp.hasMoreBefore,
          cachedAtMs: Date.now(),
        });
      }
      return optResp;
    }

    if (!window.insiderview?.candles) {
      return {
        instrumentId: identityKey,
        symbol: params.symbol.toUpperCase(),
        timeframe: params.timeframe,
        count: 0,
        candles: [],
        gaps: [],
        hasMoreBefore: false,
      };
    }

    const reqPayload: {
      instrumentId?: string;
      symbol: string;
      timeframe: string;
      limit: number;
      startTimeMs?: number;
      endTimeMs?: number;
      autoBackfill?: boolean;
      forceRefresh?: boolean;
      staleWhileRevalidate?: boolean;
      priority?: 'high' | 'low';
      ownerId?: string;
    } = {
      symbol: params.symbol,
      timeframe: params.timeframe,
      limit: params.limit ?? 350,
    };
    if (params.instrumentId) {
      reqPayload.instrumentId = params.instrumentId;
    }
    if (params.startTimeMs !== undefined) {
      reqPayload.startTimeMs = params.startTimeMs;
    }
    if (params.endTimeMs !== undefined) {
      reqPayload.endTimeMs = params.endTimeMs;
    }
    if (params.autoBackfill !== undefined) {
      reqPayload.autoBackfill = params.autoBackfill;
    }
    if (params.forceRefresh !== undefined) {
      reqPayload.forceRefresh = params.forceRefresh;
    }
    if (params.staleWhileRevalidate !== undefined) {
      reqPayload.staleWhileRevalidate = params.staleWhileRevalidate;
    }
    if (params.priority) {
      reqPayload.priority = params.priority;
    }
    if (params.ownerId) {
      reqPayload.ownerId = params.ownerId;
    }

    const resp = await window.insiderview.candles.get(reqPayload);

    if (
      isChartSeriesQuery &&
      Array.isArray(resp.candles) &&
      resp.candles.length > 0 &&
      isCandleSeriesContinuous(resp.candles, params.timeframe, identityKey)
    ) {
      if (this.seriesCache.size >= this.maxCachedSeries) {
        const oldestKey = this.seriesCache.keys().next().value;
        if (oldestKey) {
          this.seriesCache.delete(oldestKey);
        }
      }

      this.seriesCache.set(key, {
        candles: resp.candles,
        gaps: resp.gaps,
        hasMoreBefore: resp.hasMoreBefore,
        coverage: resp.coverage,
        requestedLimit: params.limit ?? 350,
        cachedAtMs: Date.now(),
      });
    }

    return resp;
  }

  public async loadChartSettings(): Promise<ChartSettings> {
    const fallback: ChartSettings = {
      ...DEFAULT_CHART_SETTINGS,
      tradingShowBuySellButtons: useAppStore.getState().chartSettings.tradingShowBuySellButtons,
    };
    if (!window.insiderview?.settings) {
      return fallback;
    }
    try {
      const resp = await window.insiderview.settings.get('chart_settings');
      if (resp && resp.value && typeof resp.value === 'object') {
        return sanitizeChartSettings(
          resp.value as Partial<Record<keyof ChartSettings, unknown>>,
          fallback,
        );
      }
    } catch {
      // Fallback to default settings if backend is unreachable
    }
    return fallback;
  }

  public async saveChartSettings(
    settings?: ChartSettings,
    options: { skipIfUnchanged?: boolean } = {},
  ): Promise<boolean> {
    const sanitized = sanitizeChartSettings(
      settings ?? useAppStore.getState().chartSettings,
      DEFAULT_CHART_SETTINGS,
    );
    const state = useAppStore.getState();
    if (
      state.authState === 'AUTHENTICATED' &&
      state.currentUser &&
      window.insiderview?.workspace?.saveKey
    ) {
      return this.saveWorkspaceKeySerialized(
        'chart_settings',
        'chart',
        () => {
          const latest = useAppStore.getState();
          return sanitizeChartSettings(
            latest.chartSettings,
            DEFAULT_CHART_SETTINGS,
          ) as unknown as Record<string, unknown>;
        },
        options,
      );
    }
    if (!window.insiderview?.settings) {
      return false;
    }
    try {
      const resp = await window.insiderview.settings.set(
        'chart_settings',
        sanitized as unknown as Record<string, unknown>,
      );
      return Boolean(resp?.key === 'chart_settings');
    } catch {
      return false;
    }
  }

  public async loadWorkspaceLayout(): Promise<WorkspaceLayoutSettings> {
    const fallback: WorkspaceLayoutSettings = {
      ...DEFAULT_WORKSPACE_LAYOUT,
      paperBuySellWidgetOpen: useAppStore.getState().isPaperBuySellWidgetOpen,
    };
    if (window.insiderview?.settings) {
      try {
        const resp = await window.insiderview.settings.get('workspace_layout');
        if (
          resp &&
          resp.key === 'workspace_layout' &&
          resp.value &&
          typeof resp.value === 'object'
        ) {
          return sanitizeWorkspaceLayout(
            resp.value as Partial<Record<keyof WorkspaceLayoutSettings, unknown>>,
            fallback,
          );
        }
      } catch {
        // Fallback cleanly to default workspace layout
      }
    }
    return fallback;
  }

  public async saveWorkspaceLayout(
    layout?: WorkspaceLayoutSettings,
    options: { skipIfUnchanged?: boolean } = {},
  ): Promise<boolean> {
    const sanitized = sanitizeWorkspaceLayout(
      layout ?? useAppStore.getState().workspaceLayout,
      DEFAULT_WORKSPACE_LAYOUT,
    );
    const state = useAppStore.getState();
    if (
      state.authState === 'AUTHENTICATED' &&
      state.currentUser &&
      window.insiderview?.workspace?.saveKey
    ) {
      return this.saveWorkspaceKeySerialized(
        'workspace_layout',
        'workspace',
        () => {
          const latest = useAppStore.getState();
          return sanitizeWorkspaceLayout(
            latest.workspaceLayout,
            DEFAULT_WORKSPACE_LAYOUT,
          ) as unknown as Record<string, unknown>;
        },
        options,
      );
    }
    if (!window.insiderview?.settings) {
      return false;
    }
    try {
      const resp = await window.insiderview.settings.set(
        'workspace_layout',
        sanitized as unknown as Record<string, unknown>,
      );
      return Boolean(resp?.key === 'workspace_layout');
    } catch {
      return false;
    }
  }

  public async getAuthSession(): Promise<AuthSessionResponse> {
    if (!window.insiderview?.auth) {
      return { authenticated: false, cloudSyncActive: false, authProvider: 'LOCAL_SQLITE' };
    }
    return window.insiderview.auth.getSession();
  }

  public async loginUser(params: {
    email: string;
    password: string;
    rememberMe?: boolean;
    serverUrl?: string;
  }): Promise<AuthSessionResponse> {
    if (!window.insiderview?.auth) {
      return { authenticated: false, error: 'Authentication bridge unavailable.' };
    }
    this.invalidateCache();
    return window.insiderview.auth.login(params);
  }

  public async registerUser(params: {
    fullName: string;
    email: string;
    password: string;
    confirmPassword: string;
    acceptTerms: boolean;
    rememberMe?: boolean;
    serverUrl?: string;
  }): Promise<AuthSessionResponse> {
    if (!window.insiderview?.auth) {
      return { authenticated: false, error: 'Authentication bridge unavailable.' };
    }
    this.invalidateCache();
    return window.insiderview.auth.register(params);
  }

  public async logoutUser(): Promise<void> {
    this.invalidateCache();
    sharedCloudSyncClient.logout();
    if (window.insiderview?.auth) {
      await window.insiderview.auth.logout();
    }
  }

  public async loginWithCloudToken(params: {
    cloudToken: string;
    serverUrl?: string;
    provider?: 'GOOGLE' | 'EMAIL_OTP' | 'CLOUD_SYNC';
    rememberMe?: boolean;
  }): Promise<AuthSessionResponse> {
    if (!window.insiderview?.auth?.loginWithCloudToken) {
      return { authenticated: false, error: 'Cloud authentication bridge unavailable.' };
    }
    this.invalidateCache();
    return window.insiderview.auth.loginWithCloudToken(params);
  }

  public async verifyEmailOtpAndLogin(params: {
    email: string;
    code: string;
    serverUrl?: string;
    rememberMe?: boolean;
  }): Promise<
    AuthSessionResponse & {
      cloudToken?: string;
      cloudRefreshToken?: string | null;
      cloudUser?: { id: string; email: string; displayName: string };
    }
  > {
    if (!window.insiderview?.auth?.verifyEmailOtpAndLogin) {
      return { authenticated: false, error: 'Single-hop OTP bridge unavailable.' };
    }
    this.invalidateCache();
    return window.insiderview.auth.verifyEmailOtpAndLogin(params);
  }

  public async pollGoogleOAuthAndLogin(params: {
    state: string;
    serverUrl?: string;
    rememberMe?: boolean;
  }): Promise<{
    ok?: boolean;
    status?: 'pending' | 'completed' | 'error' | 'expired';
    cloudToken?: string;
    cloudRefreshToken?: string | null;
    cloudUser?: { id: string; email: string; displayName: string };
    session?: AuthSessionResponse;
    error?: string;
  } | null> {
    if (!window.insiderview?.auth?.pollGoogleOAuthAndLogin) {
      return null;
    }
    const res = await window.insiderview.auth.pollGoogleOAuthAndLogin(params);
    if (res?.status === 'completed') {
      this.invalidateCache();
    }
    return res;
  }

  public async resetPasswordWithEmailOtp(params: {
    email: string;
    code: string;
    newPassword: string;
    serverUrl?: string;
    rememberMe?: boolean;
  }): Promise<
    AuthSessionResponse & {
      passwordReset?: boolean;
      cloudToken?: string;
      cloudRefreshToken?: string | null;
      cloudUser?: { id: string; email: string; displayName: string };
    }
  > {
    if (!window.insiderview?.auth?.resetPasswordWithEmailOtp) {
      return { authenticated: false, error: 'Password reset bridge unavailable.' };
    }
    this.invalidateCache();
    return window.insiderview.auth.resetPasswordWithEmailOtp(params);
  }

  public async openExternalOAuth(url: string): Promise<boolean> {
    if (!window.insiderview?.auth?.openExternalOAuth) {
      return false;
    }
    return window.insiderview.auth.openExternalOAuth(url);
  }

  public async importLegacyWorkspace(importValues: boolean): Promise<{
    imported: boolean;
    importedKeys: string[];
    workspace: Record<string, { value: Record<string, unknown> }>;
  }> {
    if (!window.insiderview?.auth) {
      return { imported: false, importedKeys: [], workspace: {} };
    }
    return window.insiderview.auth.importLegacyWorkspace(importValues);
  }

  public buildCurrentWorkspaceProfile(): UserWorkspacePreferences {
    const s = useAppStore.getState();
    return {
      theme: s.appTheme,
      watchlists: s.watchlists,
      activeWatchlistId: s.activeWatchlistId,
      watchlistViewPrefs: s.watchlistViewPrefs,
      selectedExchange: s.selectedExchange,
      categoryFilter: s.categoryFilter,
      selectedInstrumentId: s.selectedInstrumentId,
      selectedSymbol: s.selectedSymbol,
      rightDockTab: s.rightDockTab,
      activeChartType: s.activeChartType,
      favoriteChartTypes: s.favoriteChartTypes,
      activeTimeframe: s.activeTimeframe,
      favoriteTimeframes: s.favoriteTimeframes,
      favoriteTimeframesUpdatedAtMs: s.favoriteTimeframesUpdatedAtMs,
      customTimeframes: s.customTimeframes,
      customTimeframesUpdatedAtMs: s.customTimeframesUpdatedAtMs,
      favoriteDrawingTools: s.favoriteDrawingTools,
      activeDrawingTool: s.activeDrawingTool,
      magnetEnabled: s.magnetEnabled,
      drawingsLocked: s.drawingsLocked,
      drawingsHidden: s.drawingsHidden,
      drawModeLocked: s.drawModeLocked,
      showFavoriteBar: s.showFavoriteBar,
      isCandleVisible: s.isCandleVisible,
      isZenMode: s.isZenMode,
      indicators: s.indicators,
      footprintSettings: s.footprintSettings,
      isMarketProfileActive: s.isMarketProfileActive,
      marketProfileSettings: s.marketProfileSettings,
      volumeProfileSettings: s.volumeProfileSettings,
      frvpSettings: s.frvpSettings,
      svpSettings: s.svpSettings,
      pvpSettings: s.pvpSettings,
      avpSettings: s.avpSettings,
      volumeBubbleSettings: s.volumeBubbleSettings,
      adpSettings: s.adpSettings,
      frdpSettings: s.frdpSettings,
      vdpSettings: s.vdpSettings,
      chartTabs: s.chartTabs,
      activeTabId: s.activeTabId,
      multiChartLayout: s.multiChartLayout,
      isPaperBottomPanelOpen: s.isPaperBottomPanelOpen,
      bottomTradingMode: s.bottomTradingMode,
      paperBottomPanelHeight: s.paperBottomPanelHeight,
      paperDefaultQty: s.paperDefaultQty,
      optionChainUnderlying: s.optionChainUnderlying,
      optionChainExpiry: s.optionChainExpiry,
      optionChainProvider: s.optionChainProvider,
      oneClickRequireConfirmation: s.oneClickRequireConfirmation,
      v2TimezoneSelection: s.v2TimezoneSelection,
      chartVisibleLogicalRange: s.chartVisibleLogicalRange,
      savedLogicalRanges: s.savedLogicalRanges,
      activeWorkspace: s.activeWorkspace,
      scannerPreferences: s.scannerPreferences,
      indicatorTemplates: sanitizeIndicatorTemplates(s.indicatorTemplates),
    };
  }

  public async saveUserWorkspaceProfile(options: { skipIfUnchanged?: boolean } = {}): Promise<boolean> {
    return this.saveWorkspaceKeySerialized(
      'workspace_profile',
      'workspace',
      () => this.buildCurrentWorkspaceProfile() as unknown as Record<string, unknown>,
      options,
    );
  }

  public async saveUserDrawings(
    drawings?: ChartDrawingObject[],
    options: { skipIfUnchanged?: boolean } = {},
  ): Promise<boolean> {
    return this.saveWorkspaceKeySerialized(
      'chart_drawings',
      'chart',
      () => {
        const latest = useAppStore.getState();
        const list = sanitizeUserDrawings(drawings ?? latest.drawings);
        const toolDefaults = sanitizeDrawingToolDefaults(latest.drawingToolDefaults);
        const templates = sanitizeDrawingTemplates(latest.drawingTemplates);
        return { drawings: list, toolDefaults, templates } as unknown as Record<string, unknown>;
      },
      options,
    );
  }

  public async saveChartTemplates(
    templates?: ChartSettingsTemplate[],
    options: { skipIfUnchanged?: boolean } = {},
  ): Promise<boolean> {
    return this.saveWorkspaceKeySerialized(
      'chart_templates',
      'chart',
      () => {
        const latest = useAppStore.getState();
        const list = sanitizeChartTemplates(templates ?? latest.chartTemplates);
        const indicatorTemplates = sanitizeIndicatorTemplates(latest.indicatorTemplates);
        return { templates: list, indicatorTemplates } as unknown as Record<string, unknown>;
      },
      options,
    );
  }

  public async flushAllWorkspaceState(): Promise<boolean> {
    this.pendingDebounceCanceller?.();
    await this.flushPendingLogicalRange();
    const state = useAppStore.getState();
    try {
      persistUiSessionSnapshot(state);
    } catch {
      // ignore
    }
    if (
      !state.currentUser ||
      state.authState !== 'AUTHENTICATED' ||
      !window.insiderview?.workspace?.saveKey
    ) {
      return false;
    }
    const skip = { skipIfUnchanged: true };
    const results = await Promise.all([
      this.saveUserWorkspaceProfile(skip),
      this.saveWorkspaceLayout(state.workspaceLayout, skip),
      this.saveChartSettings(state.chartSettings, skip),
      this.saveUserDrawings(state.drawings, skip),
      this.saveChartTemplates(state.chartTemplates, skip),
    ]);
    return results.every(Boolean);
  }

  public getCacheSize(): number {
    return this.seriesCache.size;
  }

  public getCachedKeys(): string[] {
    return Array.from(this.seriesCache.keys());
  }

  public upsertCachedCandle(
    instrumentIdOrSymbol: string,
    timeframe: string,
    candle: CanonicalCandle,
  ): void {
    const key = this.getCacheKey(instrumentIdOrSymbol, timeframe);
    const entry = this.seriesCache.get(key);
    if (!entry) {
      return;
    }
    const openMs = candle.openTimeMs;
    const updated = [...entry.candles];
    let matched = false;
    for (let i = updated.length - 1; i >= 0; i--) {
      if (updated[i].openTimeMs === openMs) {
        updated[i] = mergeCandlePreservingRange(updated[i], candle);
        matched = true;
        break;
      }
      if (updated[i].openTimeMs < openMs && i === updated.length - 1) {
        updated.push(candle);
        matched = true;
        break;
      }
    }
    if (!matched) {
      updated.push(candle);
      updated.sort((a, b) => a.openTimeMs - b.openTimeMs);
    }
    if (updated.length > 2000) {
      updated.splice(0, updated.length - 2000);
    }
    this.seriesCache.delete(key);
    this.seriesCache.set(key, {
      ...entry,
      candles: updated,
      cachedAtMs: Date.now(),
    });
  }

  public async subscribeStream(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    exclusiveView?: boolean;
    autoBackfill?: boolean;
    ownerId?: string;
    streamType?: 'BARS' | 'KLINE' | 'QUOTES' | 'DEPTH' | 'TRADES';
    reason?: string;
  }): Promise<Record<string, unknown>> {
    if (!window.insiderview?.stream) {
      return { status: 'UNAVAILABLE', streamState: 'DISCONNECTED' };
    }
    return window.insiderview.stream.subscribe(params);
  }

  public async unsubscribeStream(params: {
    instrumentId: string;
    timeframe?: Timeframe;
    ownerId?: string;
  }): Promise<Record<string, unknown>> {
    if (!window.insiderview?.stream) {
      return { status: 'UNAVAILABLE' };
    }
    return window.insiderview.stream.unsubscribe(params);
  }

  public async releaseOwnerLeases(params: {
    ownerId: string;
    instrumentId?: string;
    timeframe?: Timeframe;
  }): Promise<Record<string, unknown>> {
    if (!window.insiderview?.stream?.releaseOwner) {
      return { status: 'UNAVAILABLE', releasedKeys: [] };
    }
    return window.insiderview.stream.releaseOwner(params);
  }

  public async getStreamLeases(): Promise<Record<string, unknown>> {
    if (!window.insiderview?.stream?.getLeases) {
      return { activeLeasesCount: 0, leases: [] };
    }
    return window.insiderview.stream.getLeases();
  }

  public async notifyNetworkOnline(
    reason = 'renderer_online',
  ): Promise<{ ok: boolean; polledLeases: number }> {
    if (!window.insiderview?.stream?.notifyNetworkOnline) {
      return { ok: false, polledLeases: 0 };
    }
    return window.insiderview.stream.notifyNetworkOnline({ reason });
  }

  public async fetchFootprintClusters(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    limit?: number;
    startTimeMs?: number;
    endTimeMs?: number;
  }): Promise<FootprintQueryResponse> {
    const fallbackId = (params.instrumentId || params.symbol).trim().toUpperCase();
    let localRes: FootprintQueryResponse | null = null;
    if (window.insiderview?.footprint) {
      localRes = await window.insiderview.footprint.get(params);
      if (localRes && Array.isArray(localRes.candles) && localRes.candles.length > 0) {
        mirrorFootprintToCloudArchive(localRes.candles);
      }
    }

    // Always union-merge 30-day Cloud Tick Archive with local DuckDB captures so every
    // Desktop PC, Web tab, and Mobile APK renders identical historical Footprint clusters.
    const cloudArchive = await fetchCloudFootprintArchive({
      instrumentId: fallbackId,
      timeframe: params.timeframe,
      startTimeMs: params.startTimeMs,
      endTimeMs: params.endTimeMs,
      limit: params.limit,
    });

    const localCandles = Array.isArray(localRes?.candles) ? localRes.candles : [];
    const cloudCandles = Array.isArray(cloudArchive.candles) ? cloudArchive.candles : [];

    if (localCandles.length > 0 && cloudCandles.length > 0) {
      const byOpenMs = new Map<number, (typeof localCandles)[number]>();
      for (const bar of cloudCandles) {
        byOpenMs.set(bar.candleOpenMs, bar);
      }
      for (const bar of localCandles) {
        const existing = byOpenMs.get(bar.candleOpenMs);
        if (
          !existing ||
          (!bar.isEstimated &&
            (existing.isEstimated || (bar.tradeCount || 0) >= (existing.tradeCount || 0)))
        ) {
          byOpenMs.set(bar.candleOpenMs, bar);
        }
      }
      const sorted = Array.from(byOpenMs.values()).sort((a, b) => a.candleOpenMs - b.candleOpenMs);
      const maxBars = typeof params.limit === 'number' && params.limit > 0 ? params.limit : sorted.length;
      const merged = sorted.length > maxBars ? sorted.slice(-maxBars) : sorted;
      const firstBar = merged[0];
      const lastBar = merged[merged.length - 1];
      const totalClusters = merged.reduce((acc, c) => acc + c.levels.length, 0);
      return {
        ...localRes!,
        count: merged.length,
        candles: merged,
        hasData: merged.length > 0,
        historicalFootprintAvailable: merged.length > 0,
        provenance: 'LOCAL+CLOUD_ARCHIVE_30D',
        availability: {
          ...localRes!.availability,
          hasCapturedFootprint: merged.length > 0,
          capturedCandleCount: merged.length,
          capturedClusterCount: totalClusters,
          earliestCandleMs: firstBar?.candleOpenMs ?? localRes!.availability.earliestCandleMs,
          latestCandleMs: lastBar?.candleOpenMs ?? localRes!.availability.latestCandleMs,
        },
      };
    }

    if (localCandles.length > 0 && localRes) {
      return localRes;
    }

    if (cloudCandles.length > 0) {
      const firstBar = cloudCandles[0];
      const lastBar = cloudCandles[cloudCandles.length - 1];
      const totalClusters = cloudCandles.reduce((acc, c) => acc + c.levels.length, 0);
      return {
        instrumentId: fallbackId,
        symbol: params.symbol.toUpperCase(),
        provider: firstBar.provider || localRes?.provider || 'CLOUD_ARCHIVE',
        productType: firstBar.productType || localRes?.productType || 'SPOT',
        timeframe: params.timeframe,
        tickSize: cloudArchive.tickSize,
        count: cloudCandles.length,
        candles: cloudCandles,
        hasData: true,
        historicalFootprintAvailable: true,
        aggressorMethod: firstBar.aggressorClassification || 'EXCHANGE_MAKER_FLAG',
        provenance: 'CLOUD_TICK_ARCHIVE_30D',
        limitation: '',
        availability: {
          instrumentId: fallbackId,
          timeframe: params.timeframe,
          hasCapturedFootprint: true,
          capturedCandleCount: cloudCandles.length,
          capturedClusterCount: totalClusters,
          earliestCandleMs: firstBar.candleOpenMs,
          latestCandleMs: lastBar.candleOpenMs,
          retentionDays: 30,
          retentionCutoffMs: Date.now() - 30 * 86_400_000,
          historicalFootprintAvailable: true,
          historicalLimitation: '',
          requestedRangeHasMissingHistory: false,
          recordedGaps: [],
        },
      };
    }

    if (localRes) {
      return localRes;
    }

    return {
      instrumentId: fallbackId,
      symbol: params.symbol.toUpperCase(),
      provider: 'UNAVAILABLE',
      productType: 'SPOT',
      timeframe: params.timeframe,
      tickSize: 0.01,
      count: 0,
      candles: [],
      hasData: false,
      historicalFootprintAvailable: false,
      aggressorMethod: 'UNAVAILABLE',
      provenance: 'BRIDGE_UNAVAILABLE',
      limitation: 'Electron footprint bridge is unavailable.',
      availability: {
        instrumentId: fallbackId,
        timeframe: params.timeframe,
        hasCapturedFootprint: false,
        capturedCandleCount: 0,
        capturedClusterCount: 0,
        earliestCandleMs: null,
        latestCandleMs: null,
        retentionDays: 30,
        retentionCutoffMs: 0,
        historicalFootprintAvailable: false,
        historicalLimitation: 'Footprint requires live executed trades.',
        requestedRangeHasMissingHistory: true,
        recordedGaps: [],
      },
    };
  }

  public async fetchInnerFootprintClusters(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    limit?: number;
    startTimeMs?: number;
    endTimeMs?: number;
  }): Promise<FootprintQueryResponse> {
    const fallbackId = (params.instrumentId || params.symbol).trim().toUpperCase();
    if (!window.insiderview?.footprint?.getInner) {
      return {
        instrumentId: fallbackId,
        symbol: params.symbol.toUpperCase(),
        provider: 'UNAVAILABLE',
        productType: 'SPOT',
        timeframe: params.timeframe,
        tickSize: 0.01,
        count: 0,
        candles: [],
        hasData: false,
        historicalFootprintAvailable: false,
        aggressorMethod: 'ESTIMATED_OHLCV_1M',
        provenance: 'BRIDGE_UNAVAILABLE',
        limitation: 'Electron inner-footprint bridge is unavailable.',
        availability: {
          instrumentId: fallbackId,
          timeframe: params.timeframe,
          hasCapturedFootprint: false,
          capturedCandleCount: 0,
          capturedClusterCount: 0,
          earliestCandleMs: null,
          latestCandleMs: null,
          retentionDays: 10,
          retentionCutoffMs: 0,
          historicalFootprintAvailable: false,
          historicalLimitation: 'Estimated from 1-minute OHLCV candles.',
          requestedRangeHasMissingHistory: true,
          recordedGaps: [],
        },
      };
    }
    return window.insiderview.footprint.getInner(params);
  }

  public async fetchVolumeProfile(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    limit?: number;
    rows?: number;
    valueAreaPercent?: number;
    startTimeMs?: number;
    endTimeMs?: number;
  }): Promise<Record<string, unknown>> {
    if (!window.insiderview?.volumeProfile?.get) {
      return {
        instrumentId: (params.instrumentId || params.symbol).trim().toUpperCase(),
        symbol: params.symbol.toUpperCase(),
        hasData: false,
        rows: [],
      };
    }
    return window.insiderview.volumeProfile.get(params);
  }

  public async fetchLatestFootprint(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
  }): Promise<FootprintLatestResponse> {
    const fallbackId = (params.instrumentId || params.symbol).trim().toUpperCase();
    if (!window.insiderview?.footprint) {
      return {
        instrumentId: fallbackId,
        symbol: params.symbol.toUpperCase(),
        provider: 'UNAVAILABLE',
        productType: 'SPOT',
        timeframe: params.timeframe,
        available: false,
        candle: null,
        provenance: 'BRIDGE_UNAVAILABLE',
        historicalFootprintAvailable: false,
        limitation: 'Electron footprint bridge is unavailable.',
      };
    }
    return window.insiderview.footprint.latest(params);
  }

  public async fetchFootprintAvailability(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    startTimeMs?: number;
    endTimeMs?: number;
  }): Promise<FootprintAvailability> {
    const fallbackId = (params.instrumentId || params.symbol).trim().toUpperCase();
    if (!window.insiderview?.footprint) {
      return {
        instrumentId: fallbackId,
        timeframe: params.timeframe,
        hasCapturedFootprint: false,
        capturedCandleCount: 0,
        capturedClusterCount: 0,
        earliestCandleMs: null,
        latestCandleMs: null,
        retentionDays: 10,
        retentionCutoffMs: 0,
        historicalFootprintAvailable: false,
        historicalLimitation: 'Electron footprint bridge is unavailable.',
        requestedRangeHasMissingHistory: true,
        recordedGaps: [],
      };
    }
    return window.insiderview.footprint.availability(params);
  }

  public async fetchDeltaProfile(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: string;
    startTimeMs?: number;
    endTimeMs?: number;
    ticksPerRow?: number;
    limit?: number;
  }): Promise<Record<string, unknown>> {
    if (!window.insiderview?.deltaProfile) {
      return {
        instrumentId: params.instrumentId,
        symbol: params.symbol,
        timeframe: params.timeframe,
        hasData: false,
        dataCoverageStatus: 'UNAVAILABLE',
        limitation: 'Electron delta-profile bridge is unavailable.',
        rows: [],
      };
    }
    return window.insiderview.deltaProfile.get(params);
  }

  public async fetchOrderBook(params: {
    instrumentId?: string;
    symbol: string;
    depth?: number;
    aggregationStep?: number;
    forceRefresh?: boolean;
  }): Promise<OrderBookSnapshotView> {
    const fallbackId = (params.instrumentId || params.symbol).trim().toUpperCase();
    if (!window.insiderview?.orderbook) {
      return {
        instrumentId: fallbackId,
        symbol: params.symbol.toUpperCase(),
        provider: 'UNAVAILABLE',
        productType: 'SPOT',
        tickSize: 0.01,
        status: 'UNAVAILABLE',
        statusReason: 'Order-book IPC bridge is unavailable.',
        sequence: null,
        exchangeTimestampMs: null,
        updatedAtMs: null,
        requestedDepth: params.depth ?? 50,
        supportedMaxDepth: 0,
        aggregationStep: params.aggregationStep ?? 0,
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
        metrics: { snapshotCount: 0, updateCount: 0, gapResyncCount: 0, staleEventsCount: 0 },
      };
    }
    return window.insiderview.orderbook.get(params);
  }

  public async resyncOrderBook(params: {
    instrumentId?: string;
    symbol: string;
    depth?: number;
    aggregationStep?: number;
  }): Promise<OrderBookSnapshotView> {
    if (!window.insiderview?.orderbook) {
      return this.fetchOrderBook(params);
    }
    return window.insiderview.orderbook.resync(params);
  }

  public async fetchOrderBookHistory(params: {
    instrumentId: string;
    startTimeMs?: number;
    endTimeMs?: number;
    limit?: number;
  }): Promise<OrderBookHistorySnapshot[]> {
    if (!window.insiderview?.orderbook?.history) return [];
    return window.insiderview.orderbook.history(params);
  }

  public async fetchTimeSales(params: {
    instrumentId?: string;
    symbol: string;
    limit?: number;
    seedRecent?: boolean;
    startTimeMs?: number;
    endTimeMs?: number;
  }): Promise<TimeSalesResponse> {
    const fallbackId = (params.instrumentId || params.symbol).trim().toUpperCase();
    if (!window.insiderview?.timesales) {
      return {
        instrumentId: fallbackId,
        symbol: params.symbol.toUpperCase(),
        provider: 'UNAVAILABLE',
        productType: 'SPOT',
        available: false,
        reason: 'Time & Sales IPC bridge is unavailable.',
        count: 0,
        trades: [],
      };
    }
    return window.insiderview.timesales.get(params);
  }

  public async fetchLargeOrders(filter?: {
    instrumentId?: string;
    limit?: number;
    startTimeMs?: number;
    endTimeMs?: number;
    side?: 'BUY' | 'SELL';
    minNotionalValue?: number;
  }): Promise<{
    count: number;
    source?: string;
    events: Array<{
      eventId: string;
      instrumentId: string;
      symbol: string;
      provider: string;
      timestampMs: number;
      price: number;
      qty: number;
      notionalValue: number;
      side: 'BUY' | 'SELL';
      eventType?: string;
      thresholdUsed?: number;
    }>;
  }> {
    let localEvents: Array<{
      eventId: string;
      instrumentId: string;
      symbol: string;
      provider: string;
      timestampMs: number;
      price: number;
      qty: number;
      notionalValue: number;
      side: 'BUY' | 'SELL';
      eventType?: string;
      thresholdUsed?: number;
    }> = [];
    let localSource: string | undefined;

    if (window.insiderview?.storage?.getLargeOrders) {
      const res = (await window.insiderview.storage.getLargeOrders(filter)) as {
        count?: number;
        source?: string;
        events?: typeof localEvents;
      } | null;
      localEvents = Array.isArray(res?.events) ? res.events : [];
      localSource = res?.source;
      if (localEvents.length > 0) {
        mirrorWhalesToCloudArchive(localEvents);
      }
    }

    // Always union-merge 30-day Cloud Tick Archive with local DuckDB whales so every
    // Desktop PC, Web tab, and Mobile APK renders identical historical Whale Prints.
    if (filter?.instrumentId) {
      const cloudEvents = await fetchCloudWhaleArchive({
        instrumentId: filter.instrumentId,
        startTimeMs: filter.startTimeMs,
        endTimeMs: filter.endTimeMs,
        side: filter.side,
        minNotionalValue: filter.minNotionalValue,
        limit: filter.limit ?? 200,
      });
      if (cloudEvents.length > 0) {
        const mergedById = new Map<string, (typeof localEvents)[number]>();
        const mergedByFingerprint = new Map<string, string>();
        const makeFingerprint = (ev: (typeof localEvents)[number]): string => {
          const secBucket = Math.floor(ev.timestampMs / 2_000);
          const priceSlot = Math.round(ev.price * 100) / 100;
          const qtySlot = Math.round(ev.qty * 100) / 100;
          return `${ev.side}|${secBucket}|${priceSlot}|${qtySlot}`;
        };

        for (const ev of cloudEvents) {
          mergedById.set(ev.eventId, ev);
          mergedByFingerprint.set(makeFingerprint(ev), ev.eventId);
        }
        for (const ev of localEvents) {
          const fp = makeFingerprint(ev);
          const existingId = mergedByFingerprint.get(fp);
          if (existingId && existingId !== ev.eventId) {
            mergedById.delete(existingId);
          }
          mergedById.set(ev.eventId, ev);
          mergedByFingerprint.set(fp, ev.eventId);
        }

        const combined = Array.from(mergedById.values())
          .sort((a, b) => b.timestampMs - a.timestampMs)
          .slice(0, filter.limit ?? 200);
        return {
          count: combined.length,
          source: localEvents.length > 0 ? 'LOCAL+CLOUD_ARCHIVE_30D' : 'CLOUD_TICK_ARCHIVE_30D',
          events: combined,
        };
      }
    }

    return { count: localEvents.length, source: localSource, events: localEvents };
  }

  public async fetchDeribitOptionCandles(symbol: string, timeframe: string, limit = 350): Promise<CanonicalCandle[] | null> {
    try {
      const resolutionMap: Record<string, string> = {
        '1m': '1',
        '3m': '3',
        '5m': '5',
        '15m': '15',
        '30m': '30',
        '1h': '60',
        '2h': '120',
        '4h': '240',
        '12h': '720',
        '1d': '1D',
      };
      const resolution = resolutionMap[timeframe] || '1';
      const cleanSym = symbol.replace(/^OPTION:/, '');
      const parsed = parseOptionContract(cleanSym);
      const instName = cleanSym;
      const now = Date.now();
      const intervalMs = timeframe === '1d' ? 86400000 : (timeframe === '1h' ? 3600000 : (timeframe === '15m' ? 900000 : 60000));
      const spanMs = (limit || 350) * intervalMs;
      const startMs = now - spanMs;

      const url = `https://www.deribit.com/api/v2/public/get_tradingview_chart_data?instrument_name=${encodeURIComponent(instName)}&start_timestamp=${startMs}&end_timestamp=${now}&resolution=${resolution}`;
      const res = await fetch(url);
      if (!res.ok) return null;
      const data = await res.json();
      const result = data?.result;
      if (result && result.status === 'ok' && Array.isArray(result.ticks) && result.ticks.length > 0) {
        const isUsdc = instName.includes('_USDC');
        const und = (parsed.underlying || 'BTC').toUpperCase().replace(/USDT|USD/g, '');
        const storeSnap = useAppStore.getState().tickerSnapshots;

        // 1. Check if we have an authoritative option LTP from cached metadata or store
        const cachedMeta = getOptionStrikeMeta(cleanSym) || getOptionStrikeMeta(symbol);
        const optLtpFromStore = storeSnap[symbol]?.lastPrice || storeSnap[`OPTION:${symbol}`]?.lastPrice || storeSnap[cleanSym]?.lastPrice;
        const targetOptionLtp = (cachedMeta?.ltp && cachedMeta.ltp > 0) ? cachedMeta.ltp : (optLtpFromStore && optLtpFromStore > 0) ? optLtpFromStore : undefined;

        // 2. Resolve underlying spot price accurately across all exchange formats
        const spotCandidates = [
          storeSnap[`BINANCE:SPOT:${und}USDT`]?.lastPrice,
          storeSnap[`${und}USDT`]?.lastPrice,
          storeSnap[und]?.lastPrice,
        ];
        let liveSpot = spotCandidates.find((p) => typeof p === 'number' && p > 0);

        if (!liveSpot) {
          for (const [k, v] of Object.entries(storeSnap)) {
            if ((k.includes(und) || k.includes(`${und}USDT`)) && v?.lastPrice && v.lastPrice > 0) {
              if (!k.includes('-C') && !k.includes('-P') && !k.startsWith('OPTION:')) {
                liveSpot = v.lastPrice;
                break;
              }
            }
          }
        }

        const fallbackSpot = und === 'ETH' ? 3100 : (und === 'SOL' ? 140 : 61500);
        const spotToUse = liveSpot && liveSpot > 0 ? liveSpot : fallbackSpot;

        // If Deribit gives coin price (BTC), multiplier converts BTC price to USD.
        // If targetOptionLtp is known from Option Chain, anchor multiplier directly to targetOptionLtp!
        const lastRawCoin = result.close && result.close.length > 0 ? result.close[result.close.length - 1] : 0;
        let multiplier = isUsdc ? 1.0 : spotToUse;
        if (!isUsdc && targetOptionLtp && lastRawCoin > 0) {
          multiplier = targetOptionLtp / lastRawCoin;
        }

        const candles: CanonicalCandle[] = [];
        for (let i = 0; i < result.ticks.length; i++) {
          const o = Number((result.open[i] * multiplier).toFixed(2));
          const h = Number((result.high[i] * multiplier).toFixed(2));
          const l = Number((result.low[i] * multiplier).toFixed(2));
          const c = Number((result.close[i] * multiplier).toFixed(2));
          const v = Number((result.volume[i] ?? 0).toFixed(4));
          candles.push({
            instrumentId: `OPTION:${symbol}`,
            symbol: symbol,
            timeframe: timeframe as any,
            openTimeMs: result.ticks[i],
            open: o,
            high: Math.max(o, c, h),
            low: Math.max(0.01, Math.min(o, c, l)),
            close: c,
            volume: v,
            isComplete: true,
            source: 'DERIBIT_PUBLIC_API',
            ingestedAt: new Date(result.ticks[i]).toISOString(),
          });
        }

        // Guarantee that latest candle close exactly matches targetOptionLtp
        if (targetOptionLtp && targetOptionLtp > 0 && candles.length > 0) {
          const lastCandle = candles[candles.length - 1];
          lastCandle.close = Number(targetOptionLtp.toFixed(2));
          lastCandle.high = Math.max(lastCandle.high, lastCandle.close);
          lastCandle.low = Math.max(0.01, Math.min(lastCandle.low, lastCandle.close));
        }

        return candles;
      }
    } catch {
      // Deribit public API offline or symbol not on Deribit
    }
    return null;
  }

  public syncOptionChainStrikesToStore(chain: OptionChainSnapshot): void {
    if (!chain?.strikes || chain.strikes.length === 0) return;
    const batch: Record<string, InstrumentTickerSnapshot> = {};
    const now = chain.updatedAtMs || Date.now();
    const isCoinDcxChain = String(chain.provider || '').toUpperCase() === 'COINDCX';
    for (const row of chain.strikes) {
      if (row.call && row.call.symbol && row.call.ltp > 0) {
        const snap: InstrumentTickerSnapshot = {
          instrumentId: row.call.symbol,
          lastPrice: row.call.ltp,
          changeAbs: 0,
          changePercent: 0,
          volume: row.call.volume || 0,
          isPartial: false,
          updatedAtMs: now,
        };
        batch[row.call.symbol] = snap;
        batch[`OPTION:${row.call.symbol}`] = { ...snap, instrumentId: `OPTION:${row.call.symbol}` };
        if (isCoinDcxChain) {
          batch[`COINDCX:OPTIONS:${row.call.symbol}`] = {
            ...snap,
            instrumentId: `COINDCX:OPTIONS:${row.call.symbol}`,
          };
        }
        recordOptionStrikeMeta(row.call.symbol, row.call.iv || 50, row.call.ltp);
      }
      if (row.put && row.put.symbol && row.put.ltp > 0) {
        const snap: InstrumentTickerSnapshot = {
          instrumentId: row.put.symbol,
          lastPrice: row.put.ltp,
          changeAbs: 0,
          changePercent: 0,
          volume: row.put.volume || 0,
          isPartial: false,
          updatedAtMs: now,
        };
        batch[row.put.symbol] = snap;
        batch[`OPTION:${row.put.symbol}`] = { ...snap, instrumentId: `OPTION:${row.put.symbol}` };
        if (isCoinDcxChain) {
          batch[`COINDCX:OPTIONS:${row.put.symbol}`] = {
            ...snap,
            instrumentId: `COINDCX:OPTIONS:${row.put.symbol}`,
          };
        }
        recordOptionStrikeMeta(row.put.symbol, row.put.iv || 50, row.put.ltp);
      }
    }

    // Bridge active FYERS NSE option chart symbol (e.g. NIFTY26D0125700CE) to matching chain strike quote
    const activeSym = (useAppStore.getState().selectedSymbol || '').trim().toUpperCase();
    const activeInstId = useAppStore.getState().selectedInstrumentId || '';
    if (activeSym && isOptionSymbolLike(activeSym, activeInstId)) {
      const activeMeta = getOptionStrikeMeta(activeSym);
      if (activeMeta?.ltp && activeMeta.ltp > 0) {
        batch[activeSym] = {
          instrumentId: activeInstId || activeSym,
          lastPrice: activeMeta.ltp,
          changeAbs: 0,
          changePercent: 0,
          volume: 0,
          isPartial: false,
          updatedAtMs: now,
        };
        if (activeInstId) {
          batch[activeInstId] = batch[activeSym];
        }
      }
    }

    queueMicrotask(() => {
      const store = useAppStore.getState();
      store.setBatchTickerSnapshots(batch);
      store.syncPaperOptionsFromChain?.(chain);
    });
  }

  private inFlightOptionChains = new Map<string, Promise<OptionChainSnapshot>>();
  private inFlightOptionWallScans = new Map<string, Promise<import('../types/market').OptionWallScanResponse>>();
  private optionWallScanCache = new Map<
    string,
    { atMs: number; data: import('../types/market').OptionWallScanResponse }
  >();

  public async fetchOptionChain(params: {
    underlying?: string;
    provider?: string;
    expiry?: string;
    spotPrice?: number;
    spot_price?: number;
  }): Promise<OptionChainSnapshot> {
    const underlying = (params.underlying || 'BTC').toUpperCase().replace(/(?:USDT|USD)$/i, '');
    let provider = (params.provider || 'COINDCX').toUpperCase();
    // Strictly allow ONLY NSE / FYERS and COINDCX
    if (provider !== 'NSE' && provider !== 'FYERS' && provider !== 'COINDCX') {
      provider = 'COINDCX';
    }
    const passedSpot = params.spotPrice ?? params.spot_price;
    const dedupKey = `${provider}::${underlying}::${params.expiry || ''}`;
    const existingFlight = this.inFlightOptionChains.get(dedupKey);
    if (existingFlight) {
      return existingFlight;
    }

    const requestPromise = (async (): Promise<OptionChainSnapshot> => {
    let result: OptionChainSnapshot | null = null;
    if (window.insiderview?.options?.chain) {
      try {
        result = await window.insiderview.options.chain({
          ...params,
          underlying,
          provider,
          ...(typeof passedSpot === 'number' && Number.isFinite(passedSpot) ? { spot_price: passedSpot } : {}),
        });
      } catch (err) {
        console.warn('Option chain IPC failed, falling back to local matrix:', err);
      }
    }

    if (!result && !this.isWebRuntime()) {
      const port = useAppStore.getState().backendStatus?.port || 64359;
      try {
        const query = new URLSearchParams({ underlying, provider });
        if (params.expiry) query.set('expiry', params.expiry);
        if (typeof passedSpot === 'number' && Number.isFinite(passedSpot)) {
          query.set('spot_price', String(passedSpot));
        }
        const res = await fetch(`http://127.0.0.1:${port}/api/v1/options/chain?${query.toString()}`);
        if (res.ok) {
          result = await res.json();
        }
      } catch {
        // IPC and HTTP both failed or unavailable
      }
    }

    if (result) {
      this.syncOptionChainStrikesToStore(result);
      return result;
    }

    const spot = typeof passedSpot === 'number' && passedSpot > 0 ? passedSpot : 0;
    return {
      underlying,
      provider,
      spotPrice: spot,
      spotChange24hPct: 0,
      status: 'UNAVAILABLE',
      statusReason: 'Options chain unavailable for this underlying from the configured provider.',
      coverageStatus: 'UNAVAILABLE',
      availableExpiries: [],
      availableExpiriesMeta: [],
      selectedExpiry: '',
      dte: 0,
      strikes: [],
      totalCallOi: 0,
      totalPutOi: 0,
      pcrRatio: 0,
      maxPainStrike: null,
      updatedAtMs: Date.now(),
      source: 'NONE',
      dataProvenance: 'UNAVAILABLE',
      isStale: false,
    };
    })().finally(() => {
      this.inFlightOptionChains.delete(dedupKey);
    });

    this.inFlightOptionChains.set(dedupKey, requestPromise);
    return requestPromise;
  }

  public async fetchLiveQuotes(
    symbols?: string[],
  ): Promise<
    Record<
      string,
      {
        key: string;
        instrumentId: string;
        symbol: string;
        lastPrice: number;
        changeAbs: number;
        changePercent: number;
        volume: number;
        source: string;
        updatedAtMs: number;
      }
    >
  > {
    try {
      if (window.insiderview?.quotes?.batch) {
        const res = await window.insiderview.quotes.batch({ symbols });
        if (res && res.quotes && typeof res.quotes === 'object') {
          return res.quotes;
        }
      }
    } catch (err) {
      console.warn('[BackendClient] fetchLiveQuotes error:', err);
    }
    return {};
  }

  public async fetchNseTopMovers(params?: {
    universe?: string;
    limit?: number;
  }): Promise<import('../types/market').NseTopMoversResponse> {
    const universe = params?.universe || 'NIFTY';
    const limit = params?.limit ?? 10;
    try {
      if (window.insiderview?.scanner?.nseMovers) {
        return await window.insiderview.scanner.nseMovers({ universe, limit });
      }
      if (!this.isWebRuntime()) {
        const port = useAppStore.getState().backendStatus?.port || 64359;
        const query = new URLSearchParams({
          universe,
          limit: String(limit),
        });
        const res = await fetch(`http://127.0.0.1:${port}/api/v1/scanner/nse-movers?${query.toString()}`);
        if (res.ok) {
          return await res.json();
        }
      }
    } catch (err) {
      console.warn('[BackendClient] fetchNseTopMovers error:', err);
    }
    return {
      universe,
      limit,
      gainers: [],
      losers: [],
      status: 'UNAVAILABLE',
      source: 'NSE_PUBLIC_LIVE',
      updatedAtMs: Date.now(),
      error: 'Unable to fetch NSE Top 10 Gainers & Losers right now.',
    };
  }

  public async fetchOptionWallScan(params?: {
    market?: 'ALL' | 'NSE' | 'CRYPTO';
    thresholdPct?: number;
    wallFilter?: string;
    forceRefresh?: boolean;
  }): Promise<import('../types/market').OptionWallScanResponse> {
    const market = (params?.market || 'ALL') as 'ALL' | 'NSE' | 'CRYPTO';
    const thresholdPct = Math.max(0.1, Math.min(15.0, Number(params?.thresholdPct ?? 1.0) || 1.0));
    const wallFilter = (params?.wallFilter || 'ALL').toUpperCase();
    const forceRefresh = Boolean(params?.forceRefresh);
    const cacheKey = `${market}::${thresholdPct.toFixed(2)}::${wallFilter}`;
    const cached = this.optionWallScanCache.get(cacheKey);
    if (!forceRefresh && cached && Date.now() - cached.atMs < 15_000) {
      return cached.data;
    }
    const existingFlight = this.inFlightOptionWallScans.get(cacheKey);
    if (!forceRefresh && existingFlight) {
      return existingFlight;
    }
    const flightPromise = (async (): Promise<import('../types/market').OptionWallScanResponse> => {
    try {
      if (window.insiderview?.scanner?.optionWalls) {
        const ipcParams = forceRefresh
          ? { market, thresholdPct, wallFilter, forceRefresh: true }
          : { market, thresholdPct, wallFilter };
        const ipcWalls = await window.insiderview.scanner.optionWalls(ipcParams);
        if (ipcWalls && Array.isArray(ipcWalls.results) && (ipcWalls.results.length > 0 || this.isWebRuntime())) {
          if (ipcWalls.results.length > 0) {
            this.optionWallScanCache.set(cacheKey, { atMs: Date.now(), data: ipcWalls });
          }
          return ipcWalls;
        }
      } else if (!this.isWebRuntime()) {
        const port = useAppStore.getState().backendStatus?.port || 64359;
        const query = new URLSearchParams({
          market,
          thresholdPct: String(thresholdPct),
          wallFilter,
        });
        if (forceRefresh) {
          query.set('forceRefresh', 'true');
        }
        const res = await fetch(`http://127.0.0.1:${port}/api/v1/scanner/option-walls?${query.toString()}`, {
          signal: typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(6000) : undefined,
        });
        if (res.ok) {
          const json = (await res.json()) as import('../types/market').OptionWallScanResponse;
          if (json && Array.isArray(json.results) && json.results.length > 0) {
            this.optionWallScanCache.set(cacheKey, { atMs: Date.now(), data: json });
          }
          return json;
        }
      }
    } catch {
      // Fall back to existing options:chain IPC when Electron main / backend hasn't been restarted yet
    }

    try {
      const nseUniverse = [
        'NIFTY',
        'BANKNIFTY',
        'FINNIFTY',
        'MIDCPNIFTY',
        'RELIANCE',
        'TCS',
        'HDFCBANK',
        'ICICIBANK',
        'INFY',
        'SBIN',
      ];
      const cryptoUniverse = ['BTC', 'ETH', 'SOL'];
      const targets: Array<{ sym: string; provider: 'NSE' | 'COINDCX'; mkt: 'NSE' | 'CRYPTO' }> = [];
      if (market === 'ALL' || market === 'NSE') {
        for (const sym of nseUniverse) targets.push({ sym, provider: 'NSE', mkt: 'NSE' });
      }
      if (market === 'ALL' || market === 'CRYPTO') {
        for (const sym of cryptoUniverse) targets.push({ sym, provider: 'COINDCX', mkt: 'CRYPTO' });
      }

      const settled: Array<import('../types/market').OptionWallScanItem> = [];
      for (let i = 0; i < targets.length; i += 4) {
        const chunk = targets.slice(i, i + 4);
        const chains = await Promise.all(
          chunk.map(async (t) => {
            try {
              const chain = await this.fetchOptionChain({
                underlying: t.sym,
                provider: t.provider,
              });
              return { target: t, chain };
            } catch {
              return null;
            }
          }),
        );
        for (const entry of chains) {
          if (!entry?.chain || entry.chain.status === 'UNAVAILABLE') continue;
          const { chain, target } = entry;
          const spot = Number(chain.spotPrice);
          if (!Number.isFinite(spot) || spot <= 0) continue;

          const wallDefs: Array<{
            type: import('../types/market').OptionWallType;
            label: string;
            strike: number | null | undefined;
          }> = [
            { type: 'OI_SUPPORT', label: 'OI Support', strike: chain.putGammaWallStrike },
            { type: 'OI_RESISTANCE', label: 'OI Resistance', strike: chain.callGammaWallStrike },
            { type: 'GEX_PUT_WALL', label: 'GEX Put Wall', strike: chain.putGexWallStrike },
            { type: 'GEX_CALL_WALL', label: 'GEX Call Wall', strike: chain.callGexWallStrike },
          ];
          const allWalls: import('../types/market').OptionWallMatch[] = [];
          for (const w of wallDefs) {
            if (typeof w.strike === 'number' && Number.isFinite(w.strike) && w.strike > 0) {
              const distPct = Math.abs(w.strike - spot) / spot * 100;
              allWalls.push({
                type: w.type,
                label: w.label,
                strike: Number(w.strike.toFixed(2)),
                distancePct: Number(distPct.toFixed(3)),
                signedDistancePct: Number((((w.strike - spot) / spot) * 100).toFixed(3)),
              });
            }
          }
          if (allWalls.length === 0) continue;
          allWalls.sort((a, b) => a.distancePct - b.distancePct);
          const matchedWalls = allWalls.filter((w) => w.distancePct <= thresholdPct);
          const focusWall =
            wallFilter !== 'ALL'
              ? allWalls.find((w) => w.type === wallFilter) ?? null
              : allWalls[0] ?? null;
          const proximityStatus: 'AT_WALL' | 'NEAR_WALL' | 'WATCH' =
            !focusWall
              ? 'WATCH'
              : focusWall.distancePct <= 0.35
                ? 'AT_WALL'
                : focusWall.distancePct <= thresholdPct
                  ? 'NEAR_WALL'
                  : 'WATCH';
          settled.push({
            underlying: chain.underlying || target.sym,
            market: target.mkt,
            provider: chain.provider || target.provider,
            spotPrice: Number(spot.toFixed(2)),
            spotChange24hPct: Number((chain.spotChange24hPct || 0).toFixed(2)),
            selectedExpiry: chain.selectedExpiry || '',
            dte: chain.dte,
            pcrRatio: Number((chain.pcrRatio || 0).toFixed(2)),
            maxPainStrike: chain.maxPainStrike,
            oiSupportStrike: chain.putGammaWallStrike ?? null,
            oiResistanceStrike: chain.callGammaWallStrike ?? null,
            gexPutWallStrike: chain.putGexWallStrike ?? null,
            gexCallWallStrike: chain.callGexWallStrike ?? null,
            netGexUsd: Number(chain.netGexUsd || 0),
            nearestWallType: focusWall ? focusWall.type : null,
            nearestWallLabel: focusWall ? focusWall.label : null,
            nearestWallStrike: focusWall ? focusWall.strike : null,
            nearestDistancePct: focusWall ? focusWall.distancePct : 999,
            proximityStatus,
            matchedWalls:
              wallFilter !== 'ALL'
                ? matchedWalls.filter((w) => w.type === wallFilter)
                : matchedWalls,
            allWalls,
            dataProvenance: chain.dataProvenance || 'EXCHANGE_REAL',
          });
        }
      }

      settled.sort(
        (a, b) =>
          (a.proximityStatus !== 'WATCH' ? 0 : 1) - (b.proximityStatus !== 'WATCH' ? 0 : 1) ||
          (a.nearestDistancePct ?? 999) - (b.nearestDistancePct ?? 999),
      );

      if (settled.length > 0) {
        const result: import('../types/market').OptionWallScanResponse = {
          market,
          wallFilter,
          thresholdPct,
          summary: {
            scannedCount: settled.length,
            matchedCount: settled.filter((r) => r.proximityStatus !== 'WATCH').length,
            atOiSupport: settled.filter((r) => r.matchedWalls.some((w) => w.type === 'OI_SUPPORT')).length,
            atOiResistance: settled.filter((r) => r.matchedWalls.some((w) => w.type === 'OI_RESISTANCE')).length,
            atGexPutWall: settled.filter((r) => r.matchedWalls.some((w) => w.type === 'GEX_PUT_WALL')).length,
            atGexCallWall: settled.filter((r) => r.matchedWalls.some((w) => w.type === 'GEX_CALL_WALL')).length,
          },
          results: settled,
          updatedAtMs: Date.now(),
        };
        if (this.optionWallScanCache.size >= 12) {
          const oldest = this.optionWallScanCache.keys().next().value;
          if (oldest !== undefined) this.optionWallScanCache.delete(oldest);
        }
        this.optionWallScanCache.set(cacheKey, { atMs: Date.now(), data: result });
        return result;
      }
    } catch (err) {
      console.warn('[BackendClient] fetchOptionWallScan fallback error:', err);
    }

    return {
      market,
      wallFilter,
      thresholdPct,
      summary: {
        scannedCount: 0,
        matchedCount: 0,
        atOiSupport: 0,
        atOiResistance: 0,
        atGexPutWall: 0,
        atGexCallWall: 0,
      },
      results: [],
      updatedAtMs: Date.now(),
      error: 'Unable to scan NSE & Crypto option chain walls right now.',
    };
    })().finally(() => {
      if (this.inFlightOptionWallScans.get(cacheKey) === flightPromise) {
        this.inFlightOptionWallScans.delete(cacheKey);
      }
    });
    this.inFlightOptionWallScans.set(cacheKey, flightPromise);
    return flightPromise;
  }

  public async fetchFiiDiiFlow(params?: {
    days?: number;
    refresh?: boolean;
  }): Promise<import('../types/market').FiiDiiFlowResponse> {
    const days = Math.max(5, Math.min(60, Math.round(Number(params?.days ?? 15) || 15)));
    const refresh = Boolean(params?.refresh);
    try {
      if (window.insiderview?.scanner?.fiiDii) {
        return await window.insiderview.scanner.fiiDii({ days, refresh });
      }
      if (!this.isWebRuntime()) {
        const port = useAppStore.getState().backendStatus?.port || 64359;
        const query = new URLSearchParams({
          days: String(days),
          refresh: refresh ? 'true' : 'false',
        });
        const res = await fetch(`http://127.0.0.1:${port}/api/v1/scanner/fii-dii?${query.toString()}`);
        if (res.ok) {
          return (await res.json()) as import('../types/market').FiiDiiFlowResponse;
        }
      }
    } catch (err) {
      console.warn('[BackendClient] fetchFiiDiiFlow failed:', err);
    }
    return {
      days,
      latestCashDate: null,
      latestFnoDate: null,
      latestCash: null,
      latestParticipants: [],
      summary: {
        cashSessionCount: 0,
        fnoSessionCount: 0,
        fiiIdxFutLongPct: 0,
        fiiIdxFutBias: 'NEUTRAL',
        fiiIdxFutNet: 0,
        fiiIdxFutNetChange: 0,
        diiIdxFutNet: 0,
        clientIdxFutLongPct: 0,
        fii5dCashNetCr: 0,
        dii5dCashNetCr: 0,
      },
      history: [],
      dataProvenance: 'UNAVAILABLE',
      statusReason: 'Unable to reach NSE FII/DII data service right now.',
      updatedAtMs: Date.now(),
    };
  }

  public async fetchSectorRotation(params?: {
    timeframe?: '1D' | '1W' | '1M';
    refresh?: boolean;
  }): Promise<import('../types/market').SectorRotationResponse> {
    const tf = params?.timeframe || '1D';
    const timeframe: '1D' | '1W' | '1M' = tf === '1W' || tf === '1M' ? tf : '1D';
    const refresh = Boolean(params?.refresh);
    try {
      if (window.insiderview?.scanner?.sectorRotation) {
        return await window.insiderview.scanner.sectorRotation({ timeframe, refresh });
      }
      if (!this.isWebRuntime()) {
        const port = useAppStore.getState().backendStatus?.port || 64359;
        const query = new URLSearchParams({
          timeframe,
          refresh: refresh ? 'true' : 'false',
        });
        const res = await fetch(
          `http://127.0.0.1:${port}/api/v1/scanner/sector-rotation?${query.toString()}`,
        );
        if (res.ok) {
          return (await res.json()) as import('../types/market').SectorRotationResponse;
        }
      }
    } catch (err) {
      console.warn('[BackendClient] fetchSectorRotation failed:', err);
    }
    return {
      timeframe,
      benchmark: {
        index: 'NIFTY 50',
        last: 0,
        pct1d: 0,
        pct1w: 0,
        pct1m: 0,
        pct1y: 0,
        advances: 0,
        declines: 0,
      },
      summary: {
        totalSectors: 0,
        inflowCount: 0,
        outflowCount: 0,
        topInflowSector: null,
        topOutflowSector: null,
      },
      sectors: [],
      dataProvenance: 'UNAVAILABLE',
      statusReason: 'Unable to reach NSE Sector Rotation service right now.',
      updatedAtMs: Date.now(),
    };
  }

  public async fetchFoBuildupScan(params?: {
    horizon?: '1D' | '5D';
    bucketFilter?: string;
    scope?: string;
    refresh?: boolean;
  }): Promise<import('../types/market').FoBuildupScanResponse> {
    const horizon: '1D' | '5D' = params?.horizon === '5D' ? '5D' : '1D';
    const bucketFilter = (params?.bucketFilter || 'ALL').toUpperCase();
    const scope = (params?.scope || 'ALL').toUpperCase();
    const refresh = Boolean(params?.refresh);
    try {
      if (window.insiderview?.scanner?.foBuildup) {
        return await window.insiderview.scanner.foBuildup({
          horizon,
          bucketFilter,
          scope,
          refresh,
        });
      }
      if (!this.isWebRuntime()) {
        const port = useAppStore.getState().backendStatus?.port || 64359;
        const query = new URLSearchParams({
          horizon,
          bucketFilter,
          scope,
          refresh: refresh ? 'true' : 'false',
        });
        const res = await fetch(
          `http://127.0.0.1:${port}/api/v1/scanner/fo-buildup?${query.toString()}`,
        );
        if (res.ok) {
          return (await res.json()) as import('../types/market').FoBuildupScanResponse;
        }
      }
    } catch (err) {
      console.warn('[BackendClient] fetchFoBuildupScan failed:', err);
    }
    return {
      horizon,
      bucketFilter,
      scope,
      tradeDate: null,
      baseDate: null,
      summary: {
        totalCount: 0,
        longBuildupCount: 0,
        shortCoveringCount: 0,
        shortBuildupCount: 0,
        longUnwindingCount: 0,
      },
      items: [],
      dataProvenance: 'UNAVAILABLE',
      statusReason: 'Unable to reach NSE F&O Buildup service right now.',
      updatedAtMs: Date.now(),
    };
  }

  public async fetchDeliveryScan(params?: {
    universe?: 'FO' | 'ALL';
    minDelivPct?: number;
    minVolRatio?: number;
    signalFilter?: string;
    refresh?: boolean;
  }): Promise<import('../types/market').DeliveryScanResponse> {
    const universe: 'FO' | 'ALL' = params?.universe === 'ALL' ? 'ALL' : 'FO';
    const minDelivPct = Math.max(10, Math.min(99, Number(params?.minDelivPct ?? 50) || 50));
    const minVolRatio = Math.max(0.1, Math.min(20, Number(params?.minVolRatio ?? 1.0) || 1.0));
    const signalFilter = (params?.signalFilter || 'ALL').toUpperCase();
    const refresh = Boolean(params?.refresh);
    try {
      if (window.insiderview?.scanner?.delivery) {
        return await window.insiderview.scanner.delivery({
          universe,
          minDelivPct,
          minVolRatio,
          signalFilter,
          refresh,
        });
      }
      if (!this.isWebRuntime()) {
        const port = useAppStore.getState().backendStatus?.port || 64359;
        const query = new URLSearchParams({
          universe,
          minDelivPct: String(minDelivPct),
          minVolRatio: String(minVolRatio),
          signalFilter,
          refresh: refresh ? 'true' : 'false',
        });
        const res = await fetch(
          `http://127.0.0.1:${port}/api/v1/scanner/delivery?${query.toString()}`,
        );
        if (res.ok) {
          return (await res.json()) as import('../types/market').DeliveryScanResponse;
        }
      }
    } catch (err) {
      console.warn('[BackendClient] fetchDeliveryScan failed:', err);
    }
    return {
      universe,
      minDelivPct,
      minVolRatio,
      signalFilter,
      tradeDate: null,
      baselineDays: 0,
      summary: {
        scannedCount: 0,
        matchedCount: 0,
        strongAccumulationCount: 0,
        highDeliveryCount: 0,
        distributionCount: 0,
        avgDelivPct: 0,
      },
      items: [],
      dataProvenance: 'UNAVAILABLE',
      statusReason: 'Unable to reach NSE Delivery scanner service right now.',
      updatedAtMs: Date.now(),
    };
  }

  public async fetchFoBanMwpl(params?: {
    viewFilter?: import('../types/market').FoBanViewFilter;
    sortBy?: import('../types/market').FoBanSortBy;
    refresh?: boolean;
  }): Promise<import('../types/market').FoBanMwplResponse> {
    const viewFilter = params?.viewFilter || 'ALL_WATCHLIST';
    const sortBy: import('../types/market').FoBanSortBy =
      params?.sortBy === 'OI_SPURT' ? 'OI_SPURT' : 'MWPL_PCT';
    const refresh = Boolean(params?.refresh);
    try {
      if (window.insiderview?.scanner?.foBan) {
        return await window.insiderview.scanner.foBan({
          viewFilter,
          sortBy,
          refresh,
        });
      }
      if (!this.isWebRuntime()) {
        const port = useAppStore.getState().backendStatus?.port || 64359;
        const query = new URLSearchParams({
          viewFilter,
          sortBy,
          refresh: refresh ? 'true' : 'false',
        });
        const res = await fetch(
          `http://127.0.0.1:${port}/api/v1/scanner/fo-ban?${query.toString()}`,
        );
        if (res.ok) {
          return (await res.json()) as import('../types/market').FoBanMwplResponse;
        }
      }
    } catch (err) {
      console.warn('[BackendClient] fetchFoBanMwpl failed:', err);
    }
    return {
      viewFilter,
      sortBy,
      banTradeDate: null,
      mwplDate: null,
      bannedSymbols: [],
      summary: {
        totalScripts: 0,
        bannedCount: 0,
        possibleEntrantCount: 0,
        nearBanExitCount: 0,
        oiSpurtsCount: 0,
        topSpurtSymbol: null,
        topSpurtPct: 0,
      },
      items: [],
      dataProvenance: 'UNAVAILABLE',
      statusReason: 'Unable to reach NSE F&O Ban & MWPL service right now.',
      updatedAtMs: Date.now(),
    };
  }

  public async fetchEventCalendar(params?: {
    windowDays?: 7 | 15 | 30;
    universe?: 'ALL' | 'FO';
    categoryFilter?: import('../types/market').EventCalendarCategory;
    refresh?: boolean;
  }): Promise<import('../types/market').CorporateEventsResponse> {
    const windowDays = params?.windowDays === 7 || params?.windowDays === 15 ? params.windowDays : 30;
    const universe: 'ALL' | 'FO' = params?.universe === 'FO' ? 'FO' : 'ALL';
    const categoryFilter = params?.categoryFilter || 'ALL';
    const refresh = Boolean(params?.refresh);
    try {
      if (window.insiderview?.scanner?.events) {
        return await window.insiderview.scanner.events({
          windowDays,
          universe,
          categoryFilter,
          refresh,
        });
      }
      if (!this.isWebRuntime()) {
        const port = useAppStore.getState().backendStatus?.port || 64359;
        const query = new URLSearchParams({
          windowDays: String(windowDays),
          universe,
          categoryFilter,
          refresh: refresh ? 'true' : 'false',
        });
        const res = await fetch(
          `http://127.0.0.1:${port}/api/v1/scanner/events?${query.toString()}`,
        );
        if (res.ok) {
          return (await res.json()) as import('../types/market').CorporateEventsResponse;
        }
      }
    } catch (err) {
      console.warn('[BackendClient] fetchEventCalendar failed:', err);
    }
    return {
      windowDays,
      universe,
      categoryFilter,
      summary: {
        totalCount: 0,
        foCount: 0,
        criticalCount: 0,
        resultsCount: 0,
        corpActionCount: 0,
      },
      items: [],
      dataProvenance: 'UNAVAILABLE',
      statusReason: 'Unable to reach NSE Event Calendar service right now.',
      updatedAtMs: Date.now(),
    };
  }

  private economicNewsCache: import('../chart-engine/economic-news').EconomicNewsFeedResponse | null = null;
  private economicNewsInflight: Promise<import('../chart-engine/economic-news').EconomicNewsFeedResponse> | null = null;

  public async fetchEconomicNews(params?: {
    refresh?: boolean;
  }): Promise<import('../chart-engine/economic-news').EconomicNewsFeedResponse> {
    const refresh = Boolean(params?.refresh);
    const cacheTtlMs =
      this.economicNewsCache && this.economicNewsCache.items.length > 0 ? 10 * 60_000 : 20_000;
    if (
      !refresh &&
      this.economicNewsCache &&
      Date.now() - this.economicNewsCache.updatedAtMs < cacheTtlMs
    ) {
      return this.economicNewsCache;
    }
    if (!refresh && this.economicNewsInflight) {
      return this.economicNewsInflight;
    }

    const req = (async (): Promise<import('../chart-engine/economic-news').EconomicNewsFeedResponse> => {
      try {
        if (window.insiderview?.scanner?.economicNews) {
          const res = await window.insiderview.scanner.economicNews({ refresh });
          if (res && Array.isArray(res.items)) {
            this.economicNewsCache = res;
            return res;
          }
        }
      } catch {
        // Non-fatal: renderer falls back to official published macro schedule
      }
      const fallback: import('../chart-engine/economic-news').EconomicNewsFeedResponse = {
        items: [],
        source: 'UNAVAILABLE',
        updatedAtMs: Date.now(),
      };
      this.economicNewsCache = fallback;
      return fallback;
    })();

    this.economicNewsInflight = req;
    try {
      return await req;
    } finally {
      if (this.economicNewsInflight === req) {
        this.economicNewsInflight = null;
      }
    }
  }

  private cotReportCache: import('../chart-engine/cot-report').CotReportFeedResponse | null = null;
  private cotReportInflight: Promise<import('../chart-engine/cot-report').CotReportFeedResponse> | null = null;

  public async fetchCotReport(params?: {
    refresh?: boolean;
  }): Promise<import('../chart-engine/cot-report').CotReportFeedResponse> {
    const refresh = Boolean(params?.refresh);
    const cacheTtlMs =
      this.cotReportCache && this.cotReportCache.markets.length > 0 ? 30 * 60_000 : 20_000;
    if (
      !refresh &&
      this.cotReportCache &&
      Date.now() - this.cotReportCache.updatedAtMs < cacheTtlMs
    ) {
      return this.cotReportCache;
    }
    if (!refresh && this.cotReportInflight) {
      return this.cotReportInflight;
    }

    const req = (async (): Promise<import('../chart-engine/cot-report').CotReportFeedResponse> => {
      try {
        if (window.insiderview?.scanner?.cotReport) {
          const res = await window.insiderview.scanner.cotReport({ refresh });
          if (res && Array.isArray(res.markets)) {
            this.cotReportCache = res;
            return res;
          }
        }
      } catch {
        // Non-fatal: returns unavailable state with 20s retry cooldown
      }
      const fallback: import('../chart-engine/cot-report').CotReportFeedResponse = {
        markets: [],
        latestReportDate: null,
        source: 'UNAVAILABLE',
        updatedAtMs: Date.now(),
      };
      this.cotReportCache = fallback;
      return fallback;
    })();

    this.cotReportInflight = req;
    try {
      return await req;
    } finally {
      if (this.cotReportInflight === req) {
        this.cotReportInflight = null;
      }
    }
  }

  public async fetchOrderflowScanner(params?: {
    market?: 'CRYPTO' | 'NSE';
    signalFilter?: import('../types/market').ScannerOrderflowPrefs['signalFilter'];
    refresh?: boolean;
  }): Promise<import('../types/market').OrderflowScannerResponse> {
    const market = params?.market === 'NSE' ? 'NSE' : 'CRYPTO';
    const signalFilter = params?.signalFilter || 'ALL';
    const refresh = Boolean(params?.refresh);
    try {
      if (window.insiderview?.scanner?.orderflow) {
        return await window.insiderview.scanner.orderflow({
          market,
          signalFilter,
          refresh,
        });
      }
      if (!this.isWebRuntime()) {
        const port = useAppStore.getState().backendStatus?.port || 64359;
        const query = new URLSearchParams({
          market,
          signalFilter,
          refresh: String(refresh),
        });
        const res = await fetch(
          `http://127.0.0.1:${port}/api/v1/scanner/orderflow?${query.toString()}`,
        );
        if (res.ok) {
          return (await res.json()) as import('../types/market').OrderflowScannerResponse;
        }
      }
    } catch (err) {
      console.warn('[BackendClient] fetchOrderflowScanner failed:', err);
    }
    return {
      market,
      signalFilter,
      updatedAt: new Date().toISOString(),
      items: [],
      summary: {
        scannedCount: 0,
        signalsCount: 0,
        bullishCount: 0,
        bearishCount: 0,
        nseRecordedCandles: 0,
        nseRecordedSymbols: 0,
      },
      status: 'EMPTY',
    };
  }

  public async fetchSupportedOptionsUnderlyings(provider?: string): Promise<{
    provider?: string;
    supportedUnderlyings: string[];
    allSupported: Record<string, string[]>;
    timestampMs: number;
  }> {
    let prov = (provider || 'COINDCX').toUpperCase();
    if (prov !== 'NSE' && prov !== 'FYERS') {
      prov = 'COINDCX';
    }
    if (!this.isWebRuntime()) {
      const port = useAppStore.getState().backendStatus?.port || 64359;
      try {
        const query = new URLSearchParams({ provider: prov });
        const res = await fetch(`http://127.0.0.1:${port}/api/v1/options/underlyings?${query.toString()}`);
        if (res.ok) {
          return await res.json();
        }
      } catch {
        // IPC or HTTP fallback
      }
    }

    const coinDcxUnderlyings = ['BTC', 'ETH', 'SOL', 'XRP', 'AVAX', 'TRX', 'HYPE'];
    const nseUnderlyings = [
      'NIFTY',
      'BANKNIFTY',
      'FINNIFTY',
      'MIDCPNIFTY',
      'NIFTYNXT50',
      'RELIANCE',
      'TCS',
      'HDFCBANK',
      'ICICIBANK',
      'INFY',
      'SBIN',
      'BHARTIARTL',
      'ITC',
      'TATAMOTORS',
      'MARUTI',
      'BAJFINANCE',
      'LT',
    ];
    const allSupported: Record<string, string[]> = {
      COINDCX: coinDcxUnderlyings,
      NSE: nseUnderlyings,
      FYERS: nseUnderlyings,
      EXNESS: [],
      EXNESS_API: [],
    };

    const isNseProv = prov.includes('NSE') || prov.includes('FYERS');
    return {
      provider: prov,
      supportedUnderlyings:
        allSupported[prov] ||
        (isNseProv
          ? nseUnderlyings
          : []),
      allSupported,
      timestampMs: Date.now(),
    };
  }

  public async searchFyersOptions(params?: {
    search?: string;
    underlying?: string;
    limit?: number;
  }): Promise<{
    totalMatches: number;
    count: number;
    totalCatalog: number;
    instruments: any[];
  }> {
    let result: {
      totalMatches?: number;
      count?: number;
      totalCatalog?: number;
      instruments?: any[];
    } | null = null;

    if (window.insiderview?.fyers?.searchOptions) {
      try {
        result = await window.insiderview.fyers.searchOptions(params);
      } catch {
        result = null;
      }
    }

    const items = Array.isArray(result?.instruments) ? result.instruments : [];
    for (const item of items) {
      if (item && item.symbol && item.strike && item.optionType) {
        recordOptionContractMeta(item.symbol, {
          underlying: String(item.underlying || item.baseCurrency || 'NIFTY'),
          underlyingSpotSymbol: item.underlyingSpotSymbol
            ? String(item.underlyingSpotSymbol)
            : undefined,
          strike: Number(item.strike),
          optionType: item.optionType === 'PUT' ? 'PUT' : 'CALL',
          expiryMs: typeof item.expiryMs === 'number' ? item.expiryMs : null,
          provider: 'FYERS',
        });
      }
    }

    return {
      totalMatches: typeof result?.totalMatches === 'number' ? result.totalMatches : items.length,
      count: typeof result?.count === 'number' ? result.count : items.length,
      totalCatalog: typeof result?.totalCatalog === 'number' ? result.totalCatalog : items.length,
      instruments: items,
    };
  }

  /**
   * Opens (or switches to) an Option Strike chart directly from a Paper Trading
   * / Profit & Loss row, preferring live FYERS NSE F&O contracts when available.
   */
  public async openOptionStrikeChart(params: {
    symbol: string;
    instrumentId?: string;
    exchange?: string;
    currency?: string;
    optionDetails?: OptionPositionMeta | null;
    referenceLtp?: number;
  }): Promise<void> {
    const optMeta = extractPaperOptionDisplay(params.symbol, params.optionDetails);
    if (!optMeta.isOption || optMeta.strike === null || !optMeta.optionTag) return;

    const underlying = optMeta.underlying.toUpperCase();
    const strike = optMeta.strike;
    const optionTag = optMeta.optionTag;
    const optionType = optMeta.optionType || (optionTag === 'PE' ? 'PUT' : 'CALL');
    const expiryMs = optMeta.expiryMs ?? params.optionDetails?.expiryMs ?? null;
    const isIndian =
      params.currency === 'INR' ||
      isIndianOptionUnderlying(underlying) ||
      isIndianOptionSymbol(params.optionDetails?.contractSymbol || params.symbol, params.instrumentId);

    let finalSymbol = (params.optionDetails?.contractSymbol || '').trim().toUpperCase();
    if (!finalSymbol || !isOptionSymbolLike(finalSymbol)) {
      if (isOptionSymbolLike(params.symbol, params.instrumentId)) {
        finalSymbol = params.symbol.trim().toUpperCase();
      } else if (isIndian) {
        const expDate = expiryMs ? new Date(expiryMs) : new Date(Date.now() + 7 * 86400000);
        const dd = String(expDate.getUTCDate()).padStart(2, '0');
        const mm = String(expDate.getUTCMonth() + 1).padStart(2, '0');
        const yyyy = expDate.getUTCFullYear();
        finalSymbol = `OPTIDX${underlying}${dd}-${mm}-${yyyy}${optionTag}${strike.toFixed(2)}`;
      } else {
        finalSymbol = params.symbol.trim().toUpperCase();
      }
    }

    let finalInstrumentId = buildOptionChartInstrumentId(
      finalSymbol,
      isIndian ? 'FYERS' : 'COINDCX',
    );
    let resolvedInstrument: any | null = null;

    if (isIndian) {
      try {
        const strikeToken = Number.isInteger(strike) ? String(strike) : String(strike);
        const searchRes = await this.searchFyersOptions({
          search: `${underlying} ${strikeToken} ${optionTag}`,
          underlying,
          limit: 25,
        });
        if (searchRes.instruments.length > 0) {
          const targetDay = expiryMs ? new Date(expiryMs).toISOString().slice(0, 10) : null;
          const exactExpiryMatch = searchRes.instruments.find((inst) => {
            if (!targetDay) return true;
            if (typeof inst.expiryMs === 'number' && inst.expiryMs > 0) {
              if (Math.abs(inst.expiryMs - (expiryMs || 0)) < 86_400_000) return true;
              return new Date(inst.expiryMs).toISOString().slice(0, 10) === targetDay;
            }
            return false;
          });
          const picked = exactExpiryMatch || searchRes.instruments[0];
          if (picked?.id && picked?.symbol) {
            resolvedInstrument = picked;
            finalInstrumentId = picked.id;
            finalSymbol = picked.symbol;
          }
        }
      } catch {
        // Fallback to constructed option contract symbol cleanly
      }
    }

    const refLtp =
      typeof params.referenceLtp === 'number' && Number.isFinite(params.referenceLtp) && params.referenceLtp > 0
        ? params.referenceLtp
        : params.optionDetails?.lastExchangeQuote;
    const refIv = params.optionDetails?.iv ?? (isIndian ? 16 : 50);

    if (!resolvedInstrument) {
      recordOptionContractMeta(finalInstrumentId, {
        underlying,
        strike,
        optionType,
        expiryMs,
        provider: isIndian ? 'FYERS' : 'COINDCX',
      });
    }
    recordOptionStrikeMeta(finalSymbol, refIv, refLtp);

    const store = useAppStore.getState();
    if (resolvedInstrument && !store.instruments.some((i) => i.id === resolvedInstrument.id)) {
      useAppStore.setState((prev) => ({
        instruments: [...prev.instruments, resolvedInstrument],
      }));
    }

    const curTf = store.activeTimeframe || '5m';
    const preferredOptionTf = ['1D', '1d', '1W', '1w', '1M', '12M'].includes(curTf)
      ? '5m'
      : curTf;

    const existingTab = useAppStore
      .getState()
      .chartTabs.find(
        (t) =>
          t.tabType !== 'option-chain' &&
          t.tabType !== 'scanner' &&
          (t.instrumentId === finalInstrumentId || t.symbol.toUpperCase() === finalSymbol.toUpperCase()),
      );
    if (existingTab) {
      useAppStore.getState().setActiveChartTab(existingTab.id);
      if (['1D', '1d', '1W', '1w', '1M', '12M'].includes(existingTab.timeframe)) {
        useAppStore.getState().setActiveTimeframe('5m');
      }
      return;
    }

    useAppStore.getState().addChartTab({
      symbol: finalSymbol,
      instrumentId: finalInstrumentId,
      title: finalSymbol,
      timeframe: preferredOptionTf,
      chartType: 'candlestick',
      exchange: isIndian ? 'FYERS' : 'COINDCX',
    });
  }

  public async getExnessConfig(): Promise<ExnessConfigView | null> {
    if (!window.insiderview?.exness?.getConfig) {
      return null;
    }
    return window.insiderview.exness.getConfig();
  }

  public async saveExnessConfig(payload: Partial<ExnessConfigPayload>): Promise<ExnessConfigView | null> {
    if (!window.insiderview?.exness?.saveConfig) {
      return null;
    }
    return window.insiderview.exness.saveConfig(payload);
  }

  public async testExnessConnection(
    payload?: Partial<ExnessConfigPayload>,
  ): Promise<ExnessConnectionTestResult> {
    if (!window.insiderview?.exness?.testConnection) {
      return {
        success: false,
        state: 'UNAVAILABLE',
        message: 'Exness contextBridge is not available',
        error: 'Bridge unavailable',
      };
    }
    return window.insiderview.exness.testConnection(payload);
  }

  public async disconnectExness(): Promise<ExnessConfigView | null> {
    if (!window.insiderview?.exness?.disconnect) {
      return null;
    }
    return window.insiderview.exness.disconnect();
  }

  public async getFyersConfig(): Promise<FyersConfigView | null> {
    if (!window.insiderview?.fyers?.getConfig) {
      return null;
    }
    return window.insiderview.fyers.getConfig();
  }

  public async saveFyersConfig(payload: Partial<FyersConfigPayload>): Promise<FyersConfigView | null> {
    if (!window.insiderview?.fyers?.saveConfig) {
      return null;
    }
    return window.insiderview.fyers.saveConfig(payload);
  }

  public async testFyersConnection(
    payload?: Partial<FyersConfigPayload>,
  ): Promise<FyersConnectionTestResult> {
    if (!window.insiderview?.fyers?.testConnection) {
      return {
        success: false,
        message: 'FYERS contextBridge is not available',
        error: 'Bridge unavailable',
      };
    }
    return window.insiderview.fyers.testConnection(payload);
  }

  public async startFyersBrowserLogin(
    payload?: Partial<FyersConfigPayload>,
  ): Promise<FyersConnectionTestResult> {
    if (!window.insiderview?.fyers?.browserLogin) {
      return {
        success: false,
        message: 'FYERS Browser Login requires the Desktop app bridge.',
        error: 'Bridge unavailable',
      };
    }
    return window.insiderview.fyers.browserLogin(payload);
  }

  public async completeFyersAuthCode(
    payload: Partial<FyersConfigPayload> & { authCodeOrUrl: string },
  ): Promise<FyersConnectionTestResult> {
    if (!window.insiderview?.fyers?.completeAuthCode) {
      return {
        success: false,
        message: 'FYERS auth code exchange requires the Desktop app bridge.',
        error: 'Bridge unavailable',
      };
    }
    return window.insiderview.fyers.completeAuthCode(payload);
  }

  public async disconnectFyers(): Promise<FyersConfigView | null> {
    if (!window.insiderview?.fyers?.disconnect) {
      return null;
    }
    return window.insiderview.fyers.disconnect();
  }

  // =========================================================================
  // Phase 6 Declarative Scanner & Unified Alert Engine Client APIs (ISTS-6.5)
  // =========================================================================

  private isWebRuntime(): boolean {
    return Boolean(typeof window !== 'undefined' && window.insiderview?.__isWebRuntime);
  }

  private getBaseApiUrl(): string {
    const port = useAppStore.getState().backendStatus?.port || 64359;
    return `http://127.0.0.1:${port}/api/v1`;
  }

  public async fetchScanners(filter?: {
    provider?: string;
    product_type?: string;
  }): Promise<ScannerConfig[]> {
    if (this.isWebRuntime()) return [];
    try {
      const url = new URL(`${this.getBaseApiUrl()}/scanners`);
      if (filter?.provider) url.searchParams.set('provider', filter.provider);
      if (filter?.product_type) url.searchParams.set('product_type', filter.product_type);
      const res = await fetch(url.toString());
      if (res.ok) {
        return (await res.json()) as ScannerConfig[];
      }
    } catch {}
    return [];
  }

  public async fetchScanner(scannerId: string): Promise<ScannerConfig | null> {
    if (this.isWebRuntime()) return null;
    try {
      const res = await fetch(`${this.getBaseApiUrl()}/scanners/${encodeURIComponent(scannerId)}`);
      if (res.ok) {
        return (await res.json()) as ScannerConfig;
      }
    } catch {}
    return null;
  }

  public async createScanner(
    config: ScannerConfig,
  ): Promise<{ success: boolean; config?: ScannerConfig; error?: string }> {
    if (this.isWebRuntime()) {
      return { success: false, error: 'Declarative Scanners require Insiderview Desktop.' };
    }
    try {
      const res = await fetch(`${this.getBaseApiUrl()}/scanners`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config),
      });
      if (res.ok) {
        const saved = (await res.json()) as ScannerConfig;
        return { success: true, config: saved };
      }
      const err = await res.json().catch(() => ({ detail: 'Creation failed' }));
      return { success: false, error: String(err?.detail || 'Failed to create scanner') };
    } catch (exc) {
      return { success: false, error: String(exc) };
    }
  }

  public async updateScanner(
    scannerId: string,
    config: ScannerConfig,
  ): Promise<{ success: boolean; config?: ScannerConfig; error?: string }> {
    if (this.isWebRuntime()) {
      return { success: false, error: 'Declarative Scanners require Insiderview Desktop.' };
    }
    try {
      const res = await fetch(`${this.getBaseApiUrl()}/scanners/${encodeURIComponent(scannerId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config),
      });
      if (res.ok) {
        const updated = (await res.json()) as ScannerConfig;
        return { success: true, config: updated };
      }
      const err = await res.json().catch(() => ({ detail: 'Update failed' }));
      return { success: false, error: String(err?.detail || 'Failed to update scanner') };
    } catch (exc) {
      return { success: false, error: String(exc) };
    }
  }

  public async deleteScanner(scannerId: string): Promise<boolean> {
    if (this.isWebRuntime()) return false;
    try {
      const res = await fetch(`${this.getBaseApiUrl()}/scanners/${encodeURIComponent(scannerId)}`, {
        method: 'DELETE',
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  public async validateScanner(
    scannerId: string,
  ): Promise<ScannerValidationResult> {
    if (this.isWebRuntime()) {
      return { valid: false, status: 'NOT_SUPPORTED', message: 'Declarative Scanners require Insiderview Desktop.' };
    }
    try {
      const res = await fetch(`${this.getBaseApiUrl()}/scanners/${encodeURIComponent(scannerId)}/validate`, {
        method: 'POST',
      });
      if (res.ok) {
        return (await res.json()) as ScannerValidationResult;
      }
    } catch {}
    return { valid: false, status: 'NOT_SUPPORTED', message: 'Validation request failed' };
  }

  public async startScanner(scannerId: string): Promise<ScannerRuntimeStatus | null> {
    if (this.isWebRuntime()) return null;
    try {
      const res = await fetch(`${this.getBaseApiUrl()}/scanners/${encodeURIComponent(scannerId)}/start`, {
        method: 'POST',
      });
      if (res.ok) {
        return (await res.json()) as ScannerRuntimeStatus;
      }
    } catch {}
    return null;
  }

  public async stopScanner(scannerId: string): Promise<ScannerRuntimeStatus | null> {
    if (this.isWebRuntime()) return null;
    try {
      const res = await fetch(`${this.getBaseApiUrl()}/scanners/${encodeURIComponent(scannerId)}/stop`, {
        method: 'POST',
      });
      if (res.ok) {
        return (await res.json()) as ScannerRuntimeStatus;
      }
    } catch {}
    return null;
  }

  public async fetchScannerStatus(scannerId: string): Promise<ScannerRuntimeStatus | null> {
    if (this.isWebRuntime()) return null;
    try {
      const res = await fetch(`${this.getBaseApiUrl()}/scanners/${encodeURIComponent(scannerId)}/status`);
      if (res.ok) {
        return (await res.json()) as ScannerRuntimeStatus;
      }
    } catch {}
    return null;
  }

  public async fetchScannerRuntimeStatuses(): Promise<ScannerRuntimeStatus[]> {
    if (this.isWebRuntime()) return [];
    try {
      const res = await fetch(`${this.getBaseApiUrl()}/scanners/runtime/statuses`);
      if (res.ok) {
        return (await res.json()) as ScannerRuntimeStatus[];
      }
    } catch {}
    return [];
  }

  public async fetchAlerts(params?: {
    instrument_id?: string;
    severity?: string;
    category?: string;
    source_type?: string;
    status?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ alerts: UnifiedAlertEvent[]; count: number }> {
    if (this.isWebRuntime()) return { alerts: [], count: 0 };
    try {
      const url = new URL(`${this.getBaseApiUrl()}/alerts`);
      if (params?.instrument_id) url.searchParams.set('instrument_id', params.instrument_id);
      if (params?.severity) url.searchParams.set('severity', params.severity);
      if (params?.category) url.searchParams.set('category', params.category);
      if (params?.source_type) url.searchParams.set('source_type', params.source_type);
      if (params?.status) url.searchParams.set('status', params.status);
      if (params?.limit) url.searchParams.set('limit', String(params.limit));
      if (params?.offset) url.searchParams.set('offset', String(params.offset));
      const res = await fetch(url.toString());
      if (res.ok) {
        return (await res.json()) as { alerts: UnifiedAlertEvent[]; count: number };
      }
    } catch {}
    return { alerts: [], count: 0 };
  }

  public async fetchAlertStats(): Promise<Record<string, unknown>> {
    if (this.isWebRuntime()) return {};
    try {
      const res = await fetch(`${this.getBaseApiUrl()}/alerts/stats`);
      if (res.ok) {
        return (await res.json()) as Record<string, unknown>;
      }
    } catch {}
    return {};
  }

  public async acknowledgeAlert(alertId: string): Promise<boolean> {
    if (this.isWebRuntime()) return true;
    try {
      const res = await fetch(`${this.getBaseApiUrl()}/alerts/${encodeURIComponent(alertId)}/acknowledge`, {
        method: 'POST',
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  public async dismissAlert(alertId: string): Promise<boolean> {
    if (this.isWebRuntime()) return true;
    try {
      const res = await fetch(`${this.getBaseApiUrl()}/alerts/${encodeURIComponent(alertId)}/dismiss`, {
        method: 'POST',
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  public async fetchPythonScripts(): Promise<import('../types/market').PythonScriptListResponse> {
    try {
      if (window.insiderview?.scripts?.list) {
        const raw = await window.insiderview.scripts.list();
        return {
          templates: Array.isArray(raw?.templates) ? raw.templates : [],
          scripts: Array.isArray(raw?.scripts) ? raw.scripts : [],
        };
      }
      const res = await fetch(`${this.getBaseApiUrl()}/scripts`);
      if (res.ok) {
        return (await res.json()) as import('../types/market').PythonScriptListResponse;
      }
    } catch (err) {
      console.warn('[BackendClient] fetchPythonScripts failed:', err);
    }
    return { templates: [], scripts: [] };
  }

  public async savePythonScript(payload: {
    id?: string;
    name: string;
    mode: 'indicator' | 'backtest';
    overlay?: boolean;
    description?: string;
    code: string;
  }): Promise<{
    ok: boolean;
    script?: import('../types/market').PythonScriptDefinition;
    scripts: import('../types/market').PythonScriptDefinition[];
  }> {
    try {
      if (window.insiderview?.scripts?.save) {
        const raw = await window.insiderview.scripts.save(payload);
        return {
          ok: Boolean(raw?.ok ?? (raw as unknown as { status?: string })?.status === 'OK'),
          script: raw?.script,
          scripts: Array.isArray(raw?.scripts) ? raw.scripts : [],
        };
      }
      const res = await fetch(`${this.getBaseApiUrl()}/scripts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        return (await res.json()) as {
          ok: boolean;
          script?: import('../types/market').PythonScriptDefinition;
          scripts: import('../types/market').PythonScriptDefinition[];
        };
      }
    } catch (err) {
      console.warn('[BackendClient] savePythonScript failed:', err);
    }
    return { ok: false, scripts: [] };
  }

  public async deletePythonScript(
    scriptId: string,
  ): Promise<{ ok: boolean; deletedId: string; scripts: import('../types/market').PythonScriptDefinition[] }> {
    try {
      if (window.insiderview?.scripts?.remove) {
        const raw = await window.insiderview.scripts.remove(scriptId);
        return {
          ok: Boolean(raw?.ok ?? (raw as unknown as { status?: string })?.status === 'OK'),
          deletedId: raw?.deletedId || scriptId,
          scripts: Array.isArray(raw?.scripts) ? raw.scripts : [],
        };
      }
      const res = await fetch(`${this.getBaseApiUrl()}/scripts/${encodeURIComponent(scriptId)}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        return (await res.json()) as {
          ok: boolean;
          deletedId: string;
          scripts: import('../types/market').PythonScriptDefinition[];
        };
      }
    } catch (err) {
      console.warn('[BackendClient] deletePythonScript failed:', err);
    }
    return { ok: false, deletedId: scriptId, scripts: [] };
  }

  public async runPythonScript(
    payload: {
      code: string;
      candles: Array<{
        openTimeMs: number;
        open: number;
        high: number;
        low: number;
        close: number;
        volume: number;
        buyVolume?: number;
        sellVolume?: number;
      }>;
      symbol?: string;
      timeframe?: string;
      instrumentId?: string;
      mode?: 'indicator' | 'backtest';
      initialCapital?: number;
      feeBps?: number;
      slippageBps?: number;
      startTimeMs?: number;
      endTimeMs?: number;
      lookbackDays?: number;
      signal?: AbortSignal;
    },
    signalArg?: AbortSignal,
  ): Promise<import('../types/market').PythonScriptRunResponse> {
    const { signal: payloadSignal, ...serializablePayload } = payload;
    const signal = signalArg ?? payloadSignal;
    const checkAborted = () => {
      if (signal?.aborted) {
        const abortErr = new Error('Script run aborted');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
    };
    const runLocally = async (): Promise<import('../types/market').PythonScriptRunResponse> => {
      checkAborted();
      let effectiveCandles = Array.isArray(payload.candles) ? payload.candles : [];
      if (effectiveCandles.length === 0) {
        const endMs =
          typeof payload.endTimeMs === 'number' && Number.isFinite(payload.endTimeMs)
            ? payload.endTimeMs
            : Date.now();
        const lookbackMs =
          typeof payload.lookbackDays === 'number' && payload.lookbackDays > 0
            ? payload.lookbackDays * 86_400_000
            : 30 * 86_400_000;
        const startMs =
          typeof payload.startTimeMs === 'number' && Number.isFinite(payload.startTimeMs)
            ? payload.startTimeMs
            : endMs - lookbackMs;
        try {
          const fetched = await this.fetchCandles({
            instrumentId: payload.instrumentId || payload.symbol || 'BTCUSDT',
            symbol: payload.symbol || 'BTCUSDT',
            timeframe: (payload.timeframe || '1h') as import('../types/market').Timeframe,
            limit: 2000,
            startTimeMs: startMs,
            endTimeMs: endMs,
          });
          checkAborted();
          if (Array.isArray(fetched?.candles) && fetched.candles.length > 0) {
            effectiveCandles = fetched.candles
              .filter((c) => c.openTimeMs >= startMs && c.openTimeMs <= endMs)
              .map((c) => ({
                openTimeMs: c.openTimeMs,
                open: c.open,
                high: c.high,
                low: c.low,
                close: c.close,
                volume: c.volume,
                buyVolume: c.buyVolume,
                sellVolume: c.sellVolume,
              }));
            if (effectiveCandles.length === 0) {
              effectiveCandles = fetched.candles.map((c) => ({
                openTimeMs: c.openTimeMs,
                open: c.open,
                high: c.high,
                low: c.low,
                close: c.close,
                volume: c.volume,
                buyVolume: c.buyVolume,
                sellVolume: c.sellVolume,
              }));
            }
          }
        } catch (err) {
          if ((err as { name?: string })?.name === 'AbortError' || signal?.aborted) throw err;
          // Fall back to active store candles if history fetch fails
        }
        checkAborted();
        if (effectiveCandles.length === 0) {
          const storeCandles = useAppStore.getState().candles;
          if (Array.isArray(storeCandles) && storeCandles.length > 0) {
            effectiveCandles = storeCandles.map((c) => ({
              openTimeMs: c.openTimeMs,
              open: c.open,
              high: c.high,
              low: c.low,
              close: c.close,
              volume: c.volume,
              buyVolume: c.buyVolume,
              sellVolume: c.sellVolume,
            }));
          }
        }
      }

      checkAborted();
      return runLocalPythonStrategy({
        code: payload.code,
        candles: effectiveCandles,
        symbol: payload.symbol,
        timeframe: payload.timeframe,
        mode: payload.mode,
        initialCapital: payload.initialCapital,
        feeBps: payload.feeBps,
        slippageBps: payload.slippageBps,
      });
    };

    try {
      checkAborted();
      if (window.insiderview?.scripts?.run) {
        if ((this as { _pythonSidecarUnavailable?: boolean })._pythonSidecarUnavailable) {
          return await runLocally();
        }
        const raw = await window.insiderview.scripts.run(serializablePayload);
        checkAborted();
        const statusStr = String((raw as { status?: string } | null)?.status || '').toUpperCase();
        const isZeroServerDisabled =
          !raw?.ok &&
          (statusStr === 'UNAVAILABLE' ||
            String(raw?.error || '').toLowerCase().includes('zero-server local mode'));
        if (!isZeroServerDisabled) {
          return {
            ok: Boolean(raw?.ok),
            error: raw?.error,
            symbol: raw?.symbol || payload.symbol || 'BTCUSDT',
            timeframe: raw?.timeframe || payload.timeframe || '1h',
            candleCount: typeof raw?.candleCount === 'number' ? raw.candleCount : payload.candles.length,
            elapsedMs: raw?.elapsedMs,
            startTimeSec: raw?.startTimeSec,
            endTimeSec: raw?.endTimeSec,
            plots: Array.isArray(raw?.plots) ? raw.plots : [],
            markers: Array.isArray(raw?.markers) ? raw.markers : [],
            logs: Array.isArray(raw?.logs) ? raw.logs : [],
            backtest: raw?.backtest ?? null,
          };
        }
        (this as { _pythonSidecarUnavailable?: boolean })._pythonSidecarUnavailable = true;
        return await runLocally();
      }
      const res = await fetch(`${this.getBaseApiUrl()}/scripts/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(serializablePayload),
        signal,
      });
      checkAborted();
      if (res.ok) {
        return (await res.json()) as import('../types/market').PythonScriptRunResponse;
      }
      return await runLocally();
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError' || signal?.aborted) {
        throw err;
      }
      return await runLocally();
    }
  }

  public async fetchAiConfig(): Promise<import('../types/market').AiConfigStatus> {
    try {
      if (window.insiderview?.ai?.getConfig) {
        const raw = await window.insiderview.ai.getConfig();
        return {
          hasApiKey: Boolean(raw?.hasApiKey),
          maskedKey: typeof raw?.maskedKey === 'string' ? raw.maskedKey : '',
          model: typeof raw?.model === 'string' && raw.model ? raw.model : 'gemini-2.5-flash',
          defaultMode: raw?.defaultMode === 'api' && raw?.hasApiKey ? 'api' : 'normal',
          supportedModels:
            Array.isArray(raw?.supportedModels) && raw.supportedModels.length > 0
              ? raw.supportedModels
              : ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'],
        };
      }
      const res = await fetch(`${this.getBaseApiUrl()}/ai/config`);
      if (res.ok) {
        return (await res.json()) as import('../types/market').AiConfigStatus;
      }
    } catch (err) {
      console.warn('[BackendClient] fetchAiConfig failed:', err);
    }
    return {
      hasApiKey: false,
      maskedKey: '',
      model: 'gemini-2.5-flash',
      defaultMode: 'normal',
      supportedModels: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'],
    };
  }

  public async saveAiConfig(payload: {
    apiKey?: string;
    clearApiKey?: boolean;
    model?: string;
    defaultMode?: 'api' | 'normal';
  }): Promise<import('../types/market').AiConfigStatus & { ok?: boolean }> {
    try {
      if (window.insiderview?.ai?.saveConfig) {
        const raw = await window.insiderview.ai.saveConfig(payload);
        return {
          ok: Boolean(raw?.ok ?? true),
          hasApiKey: Boolean(raw?.hasApiKey),
          maskedKey: typeof raw?.maskedKey === 'string' ? raw.maskedKey : '',
          model: typeof raw?.model === 'string' && raw.model ? raw.model : payload.model || 'gemini-2.5-flash',
          defaultMode: raw?.defaultMode === 'api' ? 'api' : 'normal',
          supportedModels:
            Array.isArray(raw?.supportedModels) && raw.supportedModels.length > 0
              ? raw.supportedModels
              : ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'],
        };
      }
      const res = await fetch(`${this.getBaseApiUrl()}/ai/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        return (await res.json()) as import('../types/market').AiConfigStatus & { ok?: boolean };
      }
    } catch (err) {
      console.warn('[BackendClient] saveAiConfig failed:', err);
    }
    return {
      ok: false,
      hasApiKey: false,
      maskedKey: '',
      model: payload.model || 'gemini-2.5-flash',
      defaultMode: payload.defaultMode || 'normal',
    };
  }

  public async sendAiChat(payload: {
    message: string;
    mode?: 'auto' | 'api' | 'normal';
    apiKey?: string;
    model?: string;
    history?: Array<{ role: 'user' | 'assistant'; text: string }>;
    imageBase64?: string;
    imageMimeType?: string;
    chartContext?: {
      symbol?: string;
      timeframe?: string;
      chartType?: string;
      candleCount?: number;
      activeIndicators?: string[];
      liveSnapshotText?: string;
      positionsSummary?: string;
      journalSummary?: string;
    };
  }): Promise<import('../types/market').AiChatResponse> {
    if (payload.mode === 'normal') {
      return answerOfflineInsiderviewQuestion(payload.message, payload.chartContext);
    }
    try {
      if (window.insiderview?.ai?.chat) {
        const raw = await window.insiderview.ai.chat(payload);
        return {
          ok: Boolean(raw?.ok ?? !raw?.error),
          reply: typeof raw?.reply === 'string' ? raw.reply : '',
          modeUsed: raw?.modeUsed === 'api' ? 'api' : 'normal',
          suggestedCode: typeof raw?.suggestedCode === 'string' ? raw.suggestedCode : null,
          suggestedMode: raw?.suggestedMode === 'backtest' ? 'backtest' : 'indicator',
          followUps: Array.isArray(raw?.followUps) ? raw.followUps : undefined,
          error: typeof raw?.error === 'string' ? raw.error : undefined,
        };
      }
      const res = await fetch(`${this.getBaseApiUrl()}/ai/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        return (await res.json()) as import('../types/market').AiChatResponse;
      }
    } catch (err) {
      console.warn('[BackendClient] sendAiChat failed:', err);
    }
    return {
      ok: false,
      modeUsed: 'normal',
      reply: 'Unable to reach AI Assistant backend service right now.',
      suggestedCode: null,
      suggestedMode: 'indicator',
      error: 'Network error',
    };
  }
}

export const backendClient = new BackendCommunicationClient();
