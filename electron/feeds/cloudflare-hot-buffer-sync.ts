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
      let sinceMs = 0;
      if (params.sink.getLatestCandleOpenTimeMs) {
        const lastLocal = await params.sink.getLatestCandleOpenTimeMs(
          target.instrumentId,
          target.timeframe,
        );
        if (typeof lastLocal === 'number' && Number.isFinite(lastLocal) && lastLocal > 0) {
          // Overlap by 1 bar so an updated forming bar gets cleanly finalized
          sinceMs = lastLocal;
        }
      }

      const qs = new URLSearchParams({
        provider: target.provider,
        symbol: target.symbol,
        timeframe: target.timeframe,
        window: '48h',
        limit: String(limit),
      });
      if (sinceMs > 0) {
        qs.set('sinceMs', String(sinceMs));
      }

      const res = await fetchImpl(`${cleanUrl}/api/market/candles?${qs.toString()}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) {
        errors.push(`${target.symbol} ${target.timeframe}: Worker HTTP ${res.status}`);
        continue;
      }

      const json = (await res.json()) as {
        ok?: boolean;
        cacheStatus?: string;
        candles?: Array<{
          openTimeMs: number;
          open: number;
          high: number;
          low: number;
          close: number;
          volume: number;
          isComplete?: boolean;
        }>;
      };
      if (!json.ok || !Array.isArray(json.candles)) {
        errors.push(`${target.symbol} ${target.timeframe}: Invalid hot-buffer response`);
        continue;
      }

      const nowMs = Date.now();
      const storedRows: StoredCandle[] = json.candles
        .filter((c) => Number.isFinite(c.openTimeMs) && Number.isFinite(c.close) && c.close > 0)
        .map((c) => ({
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
          volume: Number.isFinite(c.volume) ? c.volume : 0,
          isComplete: c.isComplete !== false,
          source: 'cloudflare_48h_archive',
          updatedAtMs: nowMs,
        }));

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
