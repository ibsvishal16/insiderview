/**
 * Desktop 48-Hour Cloudflare Hot-Buffer -> Permanent Local DuckDB Archive Service.
 *
 * Lifecycle:
 *  1. Cloudflare D1 holds ONLY a rolling 48-hour (2-day) packed hot buffer of recent OHLC candles
 *     (staying < 1% of Cloudflare Free Tier reads/writes/storage, auto-purged every 6 hours).
 *  2. Desktop pulls each active series from `/api/market/candles?...&window=48h&sinceMs=<cursor>`
 *     and permanently upserts those candles into Tier 3 Local DuckDB (`DuckDbMarketStore`).
 *  3. Once stored locally, even after Cloudflare automatically removes candles older than 48h,
 *     the Desktop terminal retains unlimited permanent local history (1Y / 2Y / 5Y+) at zero cloud cost!
 */

import type { StoredCandle } from '../storage/types';

export interface CloudArchiveSeriesTarget {
  instrumentId: string;
  provider: string;
  symbol: string;
  productType: string;
  timeframe: string;
}

export interface LocalCandleSink {
  upsertCandlesBatch(candles: readonly StoredCandle[]): Promise<number>;
  getLatestCandleOpenTimeMs?: (instrumentId: string, timeframe: string) => Promise<number | null>;
  getCandlesInRange?: (
    instrumentId: string,
    timeframe: string,
    startTimeMs: number,
    endTimeMs: number,
  ) => Promise<readonly Pick<StoredCandle, 'openTimeMs'>[]>;
}

const HOT_BUFFER_LOOKBACK_MS = 48 * 3_600_000;
const HOT_ARCHIVE_REQUEST_TIMEOUT_MS = 15_000;

function resolveWorkerHotBufferProvider(rawProvider: string): string {
  const clean = String(rawProvider || '').trim();
  if (clean.toUpperCase() === 'EXNESS') {
    return 'EXNESS_API';
  }
  return clean;
}

function parseHotArchiveTimeframeMs(timeframe: string): number {
  const raw = timeframe.trim();
  if (!raw) return 0;
  if (raw === '1M') return 30 * 86_400_000;
  if (raw === '12M') return 365 * 86_400_000;
  const lower = raw.toLowerCase();
  const match = lower.match(/^(\d+)(s|m|h|d|w)$/);
  if (!match) return 0;
  const n = Number(match[1]);
  if (!Number.isFinite(n) || n <= 0) return 0;
  switch (match[2]) {
    case 's':
      return n * 1_000;
    case 'm':
      return n * 60_000;
    case 'h':
      return n * 3_600_000;
    case 'd':
      return n * 86_400_000;
    case 'w':
      return n * 7 * 86_400_000;
    default:
      return 0;
  }
}

function isForexClosedGapTransition(prevMs: number, nextMs: number): boolean {
  const prevD = new Date(prevMs);
  const nextD = new Date(nextMs);
  const diffMs = nextMs - prevMs;
  // Standard Friday evening -> Sunday evening Forex market close (~48h)
  return prevD.getUTCDay() === 5 && nextD.getUTCDay() === 0 && diffMs <= 54 * 3_600_000;
}

function resolveBackfillSinceMs(params: {
  localBars: readonly Pick<StoredCandle, 'openTimeMs'>[] | null;
  lastLocalMs: number | null;
  lookbackStartMs: number;
  tfMs: number;
  provider: string;
}): number {
  const { localBars, lastLocalMs, lookbackStartMs, tfMs, provider } = params;
  if (!lastLocalMs || !Number.isFinite(lastLocalMs) || lastLocalMs <= 0) {
    return 0;
  }
  // If we cannot inspect the existing local 48h range, pull the full overlapping 48h window so missed
  // interior gaps older than `lastLocalMs` are recovered rather than skipped permanently.
  if (!localBars || tfMs <= 0) {
    return 0;
  }
  const times = Array.from(
    new Set(
      localBars
        .map((b) => b.openTimeMs)
        .filter((ts) => Number.isFinite(ts) && ts >= lookbackStartMs && ts <= lastLocalMs),
    ),
  ).sort((a, b) => a - b);

  if (times.length === 0) {
    return 0;
  }

  // Must start near the 48h lookback edge; otherwise pull from lookbackStartMs to fill older missed bars.
  if (times[0] > lookbackStartMs + tfMs * 2) {
    return 0;
  }

  const isForex = provider.trim().toUpperCase().includes('EXNESS') || provider.trim().toUpperCase() === 'FOREX';
  const maxStepMs = Math.max(tfMs + 1_000, Math.floor(tfMs * 1.5));
  for (let i = 1; i < times.length; i += 1) {
    const diff = times[i] - times[i - 1];
    if (diff > maxStepMs) {
      if (isForex && isForexClosedGapTransition(times[i - 1], times[i])) {
        continue;
      }
      // Interior gap detected: rewind `sinceMs` to the bar before the earliest gap inside 48h.
      return Math.max(0, times[i - 1]);
    }
  }

  if (lastLocalMs - times[times.length - 1] > maxStepMs) {
    return Math.max(0, times[times.length - 1]);
  }

  // Verified contiguous across `[lookbackStartMs, lastLocalMs]`: only overlap the tail by 1 bar.
  return Math.max(0, lastLocalMs - tfMs);
}

export interface CloudArchiveSeriesResult {
  instrumentId: string;
  symbol: string;
  timeframe: string;
  fetchedCount: number;
  archivedCount: number;
  newestArchivedMs: number | null;
  cacheStatus?: string;
}

export interface CloudArchiveRunSummary {
  ok: boolean;
  totalFetched: number;
  totalArchived: number;
  seriesResults: CloudArchiveSeriesResult[];
  errors: string[];
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

async function fetchHotBufferWithTimeout(
  fetchImpl: FetchLike,
  url: string,
  timeoutMs = HOT_ARCHIVE_REQUEST_TIMEOUT_MS,
): Promise<Response> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  if (timer && typeof (timer as unknown as { unref?: () => void }).unref === 'function') {
    (timer as unknown as { unref: () => void }).unref();
  }
  try {
    return await fetchImpl(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller?.signal,
    });
  } catch (err) {
    if (controller?.signal.aborted) {
      throw new Error(`Hot-buffer request timed out after ${Math.round(timeoutMs / 1000)}s`);
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function isValidHotArchiveCandle(c: {
  openTimeMs?: number;
  open?: number;
  high?: number;
  low?: number;
  close?: number;
  volume?: number;
}): boolean {
  if (!c || typeof c !== 'object') return false;
  if (!Number.isFinite(c.openTimeMs) || (c.openTimeMs ?? 0) <= 0) return false;
  if (
    !Number.isFinite(c.open) ||
    (c.open ?? 0) <= 0 ||
    !Number.isFinite(c.high) ||
    (c.high ?? 0) <= 0 ||
    !Number.isFinite(c.low) ||
    (c.low ?? 0) <= 0 ||
    !Number.isFinite(c.close) ||
    (c.close ?? 0) <= 0
  ) {
    return false;
  }
  if (
    c.high! < Math.max(c.open!, c.close!, c.low!) ||
    c.low! > Math.min(c.open!, c.close!, c.high!)
  ) {
    return false;
  }
  const vol = c.volume === undefined || c.volume === null ? 0 : c.volume;
  if (!Number.isFinite(vol) || vol < 0) return false;
  return true;
}

export async function archiveCloudHotBufferToLocalDb(params: {
  workerUrl: string;
  targets: readonly CloudArchiveSeriesTarget[];
  sink: LocalCandleSink;
  fetchFn?: FetchLike;
  limitPerSeries?: number;
}): Promise<CloudArchiveRunSummary> {
  const cleanUrl = params.workerUrl.trim().replace(/\/+$/, '');
  if (!cleanUrl) {
    return {
      ok: false,
      totalFetched: 0,
      totalArchived: 0,
      seriesResults: [],
      errors: ['Cloudflare Worker URL is not configured.'],
    };
  }

  const fetchImpl: FetchLike = params.fetchFn ?? ((input, init) => fetch(input, init));
  const limit = Math.max(50, Math.min(2_880, Math.floor(params.limitPerSeries ?? 1_000)));
  const seriesResults: CloudArchiveSeriesResult[] = [];
  const errors: string[] = [];
  let totalFetched = 0;
  let totalArchived = 0;

  for (const target of params.targets) {
    try {
      const nowMs = Date.now();
      const lookbackStartMs = Math.max(0, nowMs - HOT_BUFFER_LOOKBACK_MS);
      const tfMs = parseHotArchiveTimeframeMs(target.timeframe);

      let lastLocal: number | null = null;
      if (params.sink.getLatestCandleOpenTimeMs) {
        lastLocal = await params.sink.getLatestCandleOpenTimeMs(
          target.instrumentId,
          target.timeframe,
        );
      }

      let localBars: readonly Pick<StoredCandle, 'openTimeMs'>[] | null = null;
      if (
        params.sink.getCandlesInRange &&
        typeof lastLocal === 'number' &&
        Number.isFinite(lastLocal) &&
        lastLocal > 0 &&
        tfMs > 0
      ) {
        localBars = await params.sink.getCandlesInRange(
          target.instrumentId,
          target.timeframe,
          lookbackStartMs,
          lastLocal,
        );
      }

      const sinceMs = resolveBackfillSinceMs({
        localBars,
        lastLocalMs: lastLocal,
        lookbackStartMs,
        tfMs,
        provider: target.provider,
      });

      const workerProvider = resolveWorkerHotBufferProvider(target.provider);
      const qs = new URLSearchParams({
        provider: workerProvider,
        symbol: target.symbol,
        timeframe: target.timeframe,
        window: '48h',
        limit: String(limit),
      });
      if (sinceMs > 0) {
        qs.set('sinceMs', String(sinceMs));
      }

      const res = await fetchHotBufferWithTimeout(
        fetchImpl,
        `${cleanUrl}/api/market/candles?${qs.toString()}`,
      );
      if (!res.ok) {
        errors.push(`${target.symbol} ${target.timeframe}: Worker HTTP ${res.status}`);
        continue;
      }

      const json = (await res.json()) as {
        ok?: boolean;
        cacheStatus?: string;
        updatedAtMs?: number;
        candles?: Array<{
          openTimeMs: number;
          open: number;
          high: number;
          low: number;
          close: number;
          volume: number;
          isComplete?: boolean;
          updatedAtMs?: number;
        }>;
      };
      if (!json.ok || !Array.isArray(json.candles)) {
        errors.push(`${target.symbol} ${target.timeframe}: Invalid hot-buffer response`);
        continue;
      }

      const fallbackUpdatedAtMs =
        typeof json.updatedAtMs === 'number' && Number.isFinite(json.updatedAtMs) && json.updatedAtMs > 0
          ? Math.trunc(json.updatedAtMs)
          : Date.now();
      const storedRows: StoredCandle[] = json.candles
        .filter((c) => isValidHotArchiveCandle(c))
        .map((c) => {
          const updatedAtMs =
            typeof c.updatedAtMs === 'number' && Number.isFinite(c.updatedAtMs) && c.updatedAtMs > 0
              ? Math.trunc(c.updatedAtMs)
              : fallbackUpdatedAtMs;
          const volume =
            c.volume === undefined || c.volume === null ? 0 : Number(c.volume);
          return {
            instrumentId: target.instrumentId,
            symbol: target.symbol,
            provider: target.provider,
            productType: target.productType,
            timeframe: target.timeframe,
            openTimeMs: c.openTimeMs,
            open: c.open,
            high: c.high,
            low: c.low,
            close: c.close,
            volume,
            isComplete: c.isComplete === true,
            source: 'cloudflare_48h_archive',
            updatedAtMs,
          };
        })
        .sort((a, b) => a.openTimeMs - b.openTimeMs);

      const archivedCount =
        storedRows.length > 0 ? await params.sink.upsertCandlesBatch(storedRows) : 0;
      const newestArchivedMs =
        storedRows.length > 0 ? storedRows[storedRows.length - 1].openTimeMs : null;

      totalFetched += storedRows.length;
      totalArchived += archivedCount;
      seriesResults.push({
        instrumentId: target.instrumentId,
        symbol: target.symbol,
        timeframe: target.timeframe,
        fetchedCount: storedRows.length,
        archivedCount,
        newestArchivedMs,
        cacheStatus: json.cacheStatus,
      });
    } catch (err) {
      errors.push(
        `${target.symbol} ${target.timeframe}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  return {
    ok: errors.length === 0,
    totalFetched,
    totalArchived,
    seriesResults,
    errors,
  };
}
