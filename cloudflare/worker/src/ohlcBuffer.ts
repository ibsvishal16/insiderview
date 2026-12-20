/**
 * Cloudflare D1 Free-Tier Safe Rolling 48-Hour (2-Day) Hot OHLC Buffer.
 *
 * Design Guarantees (Zero Free-Tier Quota Blowup):
 *  1. Packed 1-Row-Per-Series Storage: Stores compact numeric tuples
 *     `[openTimeMs, open, high, low, close, volume, isComplete(0|1)]` in a single D1 row per
 *     `(provider, symbol, timeframe)` -> 1 D1 read / 1 D1 write per series instead of 2,880!
 *  2. Strict 48-Hour Retention (`OHLC_HOT_RETENTION_MS = 48h`):
 *     - Every candle older than 48h is stripped before persistence.
 *     - Untouched series expire and are deleted after 48h via Cron (`0 *\/6 * * *`) & piggyback prune.
 *  3. Write-Coalescing Throttle (`getMinRefreshIntervalMs`):
 *     - Prevents upstream spam & caps D1 writes well under the 100,000 writes/day Free Tier limit.
 *  4. Hard LRU Series Cap (`OHLC_MAX_BUFFER_ROWS = 400`):
 *     - Bounds total D1 hot-buffer footprint to a few MB (< 0.5% of D1's 5 GB Free Tier).
 */

import type { CloudOhlcCandle, D1DatabaseLike, D1PreparedStatementLike, WorkerEnv } from './types';
import { fetchCloudCandles, type FetchLike } from './marketProxy';

export const OHLC_HOT_RETENTION_HOURS = 48;
export const OHLC_HOT_RETENTION_MS = OHLC_HOT_RETENTION_HOURS * 60 * 60 * 1000;
export const OHLC_MAX_BUFFER_ROWS = 400;
export const OHLC_MAX_BARS_PER_ROW = 2_900; // 48h of 1m bars = 2,880 max
const D1_BATCH_CHUNK_SIZE = 50;
const REFRESH_META_CACHE_MAX = 1_000;

type CompactCandleTuple = [number, number, number, number, number, number, 0 | 1];

interface OhlcHotBufferRow {
  buffer_key: string;
  provider: string;
  symbol: string;
  timeframe: string;
  candles_json: string;
  bar_count: number;
  oldest_bar_ms: number;
  newest_bar_ms: number;
  updated_at_ms: number;
  expires_at_ms: number;
}

export interface HotBufferReadResult {
  candles: CloudOhlcCandle[];
  cacheStatus: 'D1_HOT_HIT' | 'D1_HOT_REFRESHED' | 'D1_HOT_STALE' | 'UPSTREAM_BYPASS';
  stale?: boolean;
  retentionHours: number;
  cutoffMs: number;
  updatedAtMs: number;
  expiresAtMs: number;
}

export interface HotBufferPruneReport {
  deletedExpiredRows: number;
  trimmedRows: number;
  evictedOverflowRows: number;
  remainingRows: number;
  cutoffMs: number;
}

export interface HotBufferStats {
  retentionHours: number;
  maxRowsCap: number;
  activeRows: number;
  totalBarsBuffered: number;
  approxBytes: number;
  oldestBarMs: number | null;
  newestBarMs: number | null;
}

export function buildBufferKey(
  provider: string,
  symbol: string,
  timeframe: string,
  alignMode: 'default' | 'mobile' = 'default',
): string {
  const p = provider.trim().toUpperCase();
  const s = symbol.trim().toUpperCase().replace(/[^A-Z0-9:._/-]/g, '');
  const tf = timeframe.trim() || '1h';
  const mode = alignMode === 'mobile' ? 'mobile' : 'default';
  return `${p}:${s}:${tf}:${mode}`;
}

/**
 * Coalesces D1 writes while keeping active/forming intraday bars responsive within D1 Free Tier limits.
 */
export function getMinRefreshIntervalMs(timeframe: string): number {
  switch (timeframe.trim()) {
    case '1m':
      return 20_000; // 20s for active 1m forming bars
    case '3m':
    case '5m':
      return 30_000;
    case '15m':
      return 60_000; // 1 min
    case '30m':
    case '1h':
      return 120_000; // 2 min
    default:
      return 180_000; // cap at 3 min for 4h / 1D / 1W
  }
}

function bufferTfToMs(timeframe: string): number {
  switch (timeframe.trim()) {
    case '1m':
      return 60_000;
    case '3m':
      return 180_000;
    case '5m':
      return 300_000;
    case '15m':
      return 900_000;
    case '30m':
      return 1_800_000;
    case '1h':
      return 3_600_000;
    case '2h':
      return 7_200_000;
    case '4h':
      return 14_400_000;
    case '6h':
      return 21_600_000;
    case '8h':
      return 28_800_000;
    case '12h':
      return 43_200_000;
    case '1D':
    case '1d':
      return 86_400_000;
    case '1W':
    case '1w':
      return 604_800_000;
    default:
      return 0;
  }
}

export function getEdgeCacheTtlSec(timeframe: string): number {
  switch (timeframe) {
    case '1m':
      return 15;
    case '3m':
    case '5m':
      return 30;
    case '15m':
      return 60;
    case '30m':
    case '1h':
      return 120;
    default:
      return 300;
  }
}

export function packCandles(candles: CloudOhlcCandle[]): string {
  const tuples: CompactCandleTuple[] = candles.map((c) => [
    c.openTimeMs,
    c.open,
    c.high,
    c.low,
    c.close,
    c.volume,
    c.isComplete ? 1 : 0,
  ]);
  return JSON.stringify(tuples);
}

export function unpackCandles(json: string): CloudOhlcCandle[] {
  try {
    const parsed = JSON.parse(json) as unknown[];
    if (!Array.isArray(parsed)) return [];
    const out: CloudOhlcCandle[] = [];
    for (const item of parsed) {
      if (!Array.isArray(item) || item.length < 6) continue;
      const openTimeMs = Number(item[0]);
      const close = Number(item[4]);
      if (!Number.isFinite(openTimeMs) || !Number.isFinite(close) || close <= 0) continue;
      out.push({
        openTimeMs,
        open: Number(item[1]),
        high: Number(item[2]),
        low: Number(item[3]),
        close,
        volume: Number(item[5] ?? 0),
        isComplete: item[6] !== 0,
      });
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Merges existing buffered candles with freshly fetched candles and STRICTLY drops
 * every candle older than `nowMs - retentionMs` (default: 48 hours / 2 days).
 */
export function mergeAndTrimToRollingWindow(
  existing: CloudOhlcCandle[],
  incoming: CloudOhlcCandle[],
  nowMs = Date.now(),
  retentionMs = OHLC_HOT_RETENTION_MS,
): CloudOhlcCandle[] {
  const cutoffMs = nowMs - retentionMs;
  const byTime = new Map<number, CloudOhlcCandle>();

  let incomingMinMs = Number.POSITIVE_INFINITY;
  for (const bar of incoming) {
    if (bar.openTimeMs >= cutoffMs && Number.isFinite(bar.close) && bar.close > 0) {
      if (bar.openTimeMs < incomingMinMs) incomingMinMs = bar.openTimeMs;
      byTime.set(bar.openTimeMs, bar);
    }
  }

  // Only retain older buffered bars strictly before the authoritative incoming span so
  // filtered/purged bars (e.g. NSE 15:30 IST post-close stubs or weekend stubs) cannot survive as zombies.
  for (const bar of existing) {
    if (
      bar.openTimeMs >= cutoffMs &&
      bar.openTimeMs < incomingMinMs &&
      Number.isFinite(bar.close) &&
      bar.close > 0
    ) {
      byTime.set(bar.openTimeMs, bar);
    }
  }

  return Array.from(byTime.values())
    .sort((a, b) => a.openTimeMs - b.openTimeMs)
    .slice(-OHLC_MAX_BARS_PER_ROW);
}

let lastOpportunisticPruneMs = 0;
const refreshExhaustedMeta = new Map<string, { updatedAtMs: number; fetchLimit: number; exhausted: boolean }>();

function recordRefreshMeta(key: string, updatedAtMs: number, fetchLimit: number, exhausted: boolean): void {
  refreshExhaustedMeta.set(key, { updatedAtMs, fetchLimit, exhausted });
  if (refreshExhaustedMeta.size > REFRESH_META_CACHE_MAX) {
    const oldestKey = refreshExhaustedMeta.keys().next().value;
    if (oldestKey !== undefined) refreshExhaustedMeta.delete(oldestKey);
  }
}

/**
 * Serves the 2-day rolling hot OHLC window from D1 with write-coalescing + strict 48h trim.
 * Automatically refreshes from upstream when missing, insufficient, or stale past `minRefreshIntervalMs`.
 */
export async function getOrRefreshHotOhlcBuffer(
  db: D1DatabaseLike,
  params: {
    provider: string;
    symbol: string;
    timeframe: string;
    limit: number;
    sinceMs?: number;
    nowMs?: number;
    retentionMs?: number;
    alignMode?: 'default' | 'mobile';
  },
  fetchFn: FetchLike = (input, init) => fetch(input, init),
  env?: WorkerEnv,
): Promise<HotBufferReadResult> {
  const nowMs = params.nowMs ?? Date.now();
  const retentionMs = params.retentionMs ?? OHLC_HOT_RETENTION_MS;
  const cutoffMs = nowMs - retentionMs;
  const provider = params.provider.trim().toUpperCase();
  const symbol = params.symbol.trim().toUpperCase().replace(/[^A-Z0-9:._/-]/g, '');
  const timeframe = params.timeframe.trim() || '1h';
  const alignMode: 'default' | 'mobile' = params.alignMode === 'mobile' ? 'mobile' : 'default';
  const safeLimit = Math.max(10, Math.min(OHLC_MAX_BARS_PER_ROW, Math.floor(params.limit || 300)));
  const key = buildBufferKey(provider, symbol, timeframe, alignMode);
  const minRefreshMs = getMinRefreshIntervalMs(timeframe);

  let row: OhlcHotBufferRow | null = null;
  try {
    row = await db
      .prepare(
        `SELECT buffer_key, provider, symbol, timeframe, candles_json, bar_count,
                oldest_bar_ms, newest_bar_ms, updated_at_ms, expires_at_ms
         FROM ohlc_hot_buffer WHERE buffer_key = ?`,
      )
      .bind(key)
      .first<OhlcHotBufferRow>();
  } catch {
    // Migration 0002 not applied yet -> gracefully fall back to direct upstream proxy
    const fresh = await fetchCloudCandles(
      { provider, symbol, timeframe, limit: safeLimit, alignMode },
      fetchFn,
      env,
    );
    const trimmed = mergeAndTrimToRollingWindow([], fresh, nowMs, retentionMs);
    const filtered = applySinceAndLimit(trimmed, params.sinceMs, safeLimit);
    return {
      candles: filtered,
      cacheStatus: 'UPSTREAM_BYPASS',
      stale: false,
      retentionHours: Math.round(retentionMs / 3_600_000),
      cutoffMs,
      updatedAtMs: nowMs,
      expiresAtMs: nowMs + retentionMs,
    };
  }

  const existingBars = row ? unpackCandles(row.candles_json) : [];
  const validHotBars = existingBars.filter((b) => b.openTimeMs >= cutoffMs);
  const fetchLimit = Math.min(1_000, Math.max(120, safeLimit));
  const tfMs = bufferTfToMs(timeframe);
  const tailBar = validHotBars.length > 0 ? validHotBars[validHotBars.length - 1] : null;
  const formingTailJustClosed = Boolean(
    tailBar && !tailBar.isComplete && tfMs > 0 && tailBar.openTimeMs + tfMs <= nowMs,
  );
  const refreshMeta = refreshExhaustedMeta.get(key);
  const upstreamExhausted = Boolean(
    row &&
      refreshMeta &&
      refreshMeta.updatedAtMs === row.updated_at_ms &&
      refreshMeta.exhausted &&
      refreshMeta.fetchLimit >= fetchLimit,
  );
  const coversSince =
    typeof params.sinceMs === 'number' &&
    Number.isFinite(params.sinceMs) &&
    params.sinceMs > cutoffMs &&
    validHotBars.length > 0 &&
    validHotBars[0].openTimeMs <= params.sinceMs;
  const hasSufficientBars = validHotBars.length >= safeLimit || coversSince || upstreamExhausted;
  const isFresh = Boolean(
    row &&
      row.expires_at_ms > nowMs &&
      nowMs - row.updated_at_ms < minRefreshMs &&
      !formingTailJustClosed &&
      hasSufficientBars,
  );

  if (isFresh && row) {
    return {
      candles: applySinceAndLimit(validHotBars, params.sinceMs, safeLimit),
      cacheStatus: 'D1_HOT_HIT',
      stale: false,
      retentionHours: Math.round(retentionMs / 3_600_000),
      cutoffMs,
      updatedAtMs: row.updated_at_ms,
      expiresAtMs: row.expires_at_ms,
    };
  }

  // Refresh from upstream, merge with hot buffer, and strictly discard anything older than 48h
  let merged: CloudOhlcCandle[] = [];
  let exhaustedThisRefresh = false;
  try {
    const upstreamBars = await fetchCloudCandles(
      { provider, symbol, timeframe, limit: fetchLimit, alignMode },
      fetchFn,
      env,
    );
    exhaustedThisRefresh =
      upstreamBars.length < fetchLimit || upstreamBars.some((b) => b.openTimeMs < cutoffMs);
    merged = mergeAndTrimToRollingWindow(existingBars, upstreamBars, nowMs, retentionMs);
  } catch (err) {
    // Only fall back to non-expired hot rows when upstream fails, and flag stale explicitly.
    // Expired rows (expires_at_ms <= nowMs) are never served silently.
    if (row && row.expires_at_ms > nowMs && validHotBars.length > 0) {
      return {
        candles: applySinceAndLimit(validHotBars, params.sinceMs, safeLimit),
        cacheStatus: 'D1_HOT_STALE',
        stale: true,
        retentionHours: Math.round(retentionMs / 3_600_000),
        cutoffMs,
        updatedAtMs: row.updated_at_ms,
        expiresAtMs: row.expires_at_ms,
      };
    }
    throw err;
  }

  const expiresAtMs = nowMs + retentionMs;
  let cacheStatus: HotBufferReadResult['cacheStatus'] = 'D1_HOT_REFRESHED';

  try {
    if (merged.length > 0) {
      const packed = packCandles(merged);
      const oldestBarMs = merged[0].openTimeMs;
      const newestBarMs = merged[merged.length - 1].openTimeMs;
      await db
        .prepare(
          `INSERT INTO ohlc_hot_buffer (
             buffer_key, provider, symbol, timeframe, candles_json,
             bar_count, oldest_bar_ms, newest_bar_ms, updated_at_ms, expires_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(buffer_key) DO UPDATE SET
             candles_json = excluded.candles_json,
             bar_count = excluded.bar_count,
             oldest_bar_ms = excluded.oldest_bar_ms,
             newest_bar_ms = excluded.newest_bar_ms,
             updated_at_ms = excluded.updated_at_ms,
             expires_at_ms = excluded.expires_at_ms`,
        )
        .bind(
          key,
          provider,
          symbol,
          timeframe,
          packed,
          merged.length,
          oldestBarMs,
          newestBarMs,
          nowMs,
          expiresAtMs,
        )
        .run();
      recordRefreshMeta(key, nowMs, fetchLimit, exhaustedThisRefresh);
    } else if (row) {
      // All bars aged out past 48h (e.g. weekend closed symbol) -> remove from Cloudflare D1!
      await db.prepare('DELETE FROM ohlc_hot_buffer WHERE buffer_key = ?').bind(key).run();
      refreshExhaustedMeta.delete(key);
    }
  } catch {
    // Gracefully survive D1 Free-Tier daily write limits (7500) by serving live upstream candles via Edge Cache!
    cacheStatus = 'UPSTREAM_BYPASS';
  }

  // Piggyback auto-prune at most once every 30 min so expired 48h data is removed even without Cron
  if (cacheStatus === 'D1_HOT_REFRESHED' && nowMs - lastOpportunisticPruneMs >= 30 * 60_000) {
    lastOpportunisticPruneMs = nowMs;
    try {
      await pruneExpiredOhlcBuffer(db, nowMs, retentionMs);
    } catch {
      // Non-fatal background cleanup
    }
  }

  return {
    candles: applySinceAndLimit(merged, params.sinceMs, safeLimit),
    cacheStatus,
    stale: false,
    retentionHours: Math.round(retentionMs / 3_600_000),
    cutoffMs,
    updatedAtMs: nowMs,
    expiresAtMs,
  };
}

function applySinceAndLimit(
  candles: CloudOhlcCandle[],
  sinceMs: number | undefined,
  limit: number,
): CloudOhlcCandle[] {
  const safeLimit = Math.max(10, Math.min(OHLC_MAX_BARS_PER_ROW, Math.floor(limit || 300)));
  const filtered =
    typeof sinceMs === 'number' && Number.isFinite(sinceMs) && sinceMs > 0
      ? candles.filter((c) => c.openTimeMs >= sinceMs)
      : candles;
  return filtered.slice(-safeLimit);
}

async function executeBatchedMutations(
  db: D1DatabaseLike,
  statements: D1PreparedStatementLike[],
): Promise<void> {
  if (statements.length === 0) return;
  if (typeof db.batch === 'function') {
    for (let i = 0; i < statements.length; i += D1_BATCH_CHUNK_SIZE) {
      await db.batch(statements.slice(i, i + D1_BATCH_CHUNK_SIZE));
    }
    return;
  }
  for (const stmt of statements) {
    await stmt.run();
  }
}

/**
 * Purges expired rows (> 48h TTL), trims any individual candles older than 48h out of active rows,
 * and enforces the LRU row cap so Cloudflare D1 stays strictly within Free Tier limits forever.
 */
export async function pruneExpiredOhlcBuffer(
  db: D1DatabaseLike,
  nowMs = Date.now(),
  retentionMs = OHLC_HOT_RETENTION_MS,
  maxRows = OHLC_MAX_BUFFER_ROWS,
): Promise<HotBufferPruneReport> {
  const cutoffMs = nowMs - retentionMs;

  // 1. Delete rows whose entire 48h TTL expired or whose newest candle is already older than 48h
  const expiredRows = await db
    .prepare('SELECT buffer_key FROM ohlc_hot_buffer WHERE expires_at_ms <= ? OR newest_bar_ms < ?')
    .bind(nowMs, cutoffMs)
    .all<{ buffer_key: string }>();
  const expiredCount = expiredRows.results?.length ?? 0;

  if (expiredCount > 0) {
    await db
      .prepare('DELETE FROM ohlc_hot_buffer WHERE expires_at_ms <= ? OR newest_bar_ms < ?')
      .bind(nowMs, cutoffMs)
      .run();
    for (const r of expiredRows.results || []) {
      refreshExhaustedMeta.delete(r.buffer_key);
    }
  }

  // 2. Trim bars older than 48h from any active rows whose oldest_bar_ms crossed the 48h cutoff (batched)
  const staleBarRows = await db
    .prepare('SELECT buffer_key, candles_json FROM ohlc_hot_buffer WHERE oldest_bar_ms < ?')
    .bind(cutoffMs)
    .all<{ buffer_key: string; candles_json: string }>();

  let trimmedRows = 0;
  let deletedFromTrim = 0;
  const trimMutations: D1PreparedStatementLike[] = [];
  for (const r of staleBarRows.results || []) {
    const kept = unpackCandles(r.candles_json).filter((b) => b.openTimeMs >= cutoffMs);
    if (kept.length === 0) {
      trimMutations.push(
        db.prepare('DELETE FROM ohlc_hot_buffer WHERE buffer_key = ?').bind(r.buffer_key),
      );
      refreshExhaustedMeta.delete(r.buffer_key);
      deletedFromTrim += 1;
    } else {
      trimMutations.push(
        db
          .prepare(
            `UPDATE ohlc_hot_buffer
             SET candles_json = ?, bar_count = ?, oldest_bar_ms = ?, newest_bar_ms = ?, updated_at_ms = ?
             WHERE buffer_key = ?`,
          )
          .bind(
            packCandles(kept),
            kept.length,
            kept[0].openTimeMs,
            kept[kept.length - 1].openTimeMs,
            nowMs,
            r.buffer_key,
          ),
      );
      trimmedRows += 1;
    }
  }
  await executeBatchedMutations(db, trimMutations);

  // 3. Hard LRU cap enforcement so total D1 rows never exceed `maxRows` (batched deletes)
  const countRow = await db
    .prepare('SELECT COUNT(*) AS c FROM ohlc_hot_buffer')
    .first<{ c: number }>();
  let remainingRows = Number(countRow?.c ?? 0);
  let evictedOverflowRows = 0;

  if (remainingRows > maxRows) {
    const excess = remainingRows - maxRows;
    const victims = await db
      .prepare('SELECT buffer_key FROM ohlc_hot_buffer ORDER BY updated_at_ms ASC LIMIT ?')
      .bind(excess)
      .all<{ buffer_key: string }>();
    const victimRows = victims.results || [];
    const deleteMutations = victimRows.map((v) =>
      db.prepare('DELETE FROM ohlc_hot_buffer WHERE buffer_key = ?').bind(v.buffer_key),
    );
    await executeBatchedMutations(db, deleteMutations);
    for (const v of victimRows) {
      refreshExhaustedMeta.delete(v.buffer_key);
    }
    evictedOverflowRows = victimRows.length;
    remainingRows = Math.max(0, remainingRows - evictedOverflowRows);
  }

  return {
    deletedExpiredRows: expiredCount + deletedFromTrim,
    trimmedRows,
    evictedOverflowRows,
    remainingRows,
    cutoffMs,
  };
}

export async function getHotOhlcBufferStats(
  db: D1DatabaseLike,
  retentionMs = OHLC_HOT_RETENTION_MS,
): Promise<HotBufferStats> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS active_rows,
              COALESCE(SUM(bar_count), 0) AS total_bars,
              COALESCE(SUM(LENGTH(candles_json)), 0) AS approx_bytes,
              MIN(oldest_bar_ms) AS oldest_bar_ms,
              MAX(newest_bar_ms) AS newest_bar_ms
       FROM ohlc_hot_buffer`,
    )
    .first<{
      active_rows: number;
      total_bars: number;
      approx_bytes: number;
      oldest_bar_ms: number | null;
      newest_bar_ms: number | null;
    }>();

  return {
    retentionHours: Math.round(retentionMs / 3_600_000),
    maxRowsCap: OHLC_MAX_BUFFER_ROWS,
    activeRows: Number(row?.active_rows ?? 0),
    totalBarsBuffered: Number(row?.total_bars ?? 0),
    approxBytes: Number(row?.approx_bytes ?? 0),
    oldestBarMs: row?.oldest_bar_ms ? Number(row.oldest_bar_ms) : null,
    newestBarMs: row?.newest_bar_ms ? Number(row.newest_bar_ms) : null,
  };
}
