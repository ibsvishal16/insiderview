/**
 * Tier 3: DuckDB + ZSTD Apache Parquet Market-Data Engine (`@duckdb/node-api`).
 *
 * Designed for high-volume local time-series analytics:
 *  - OHLCV Candles (with vectorized SQL resampling from 1m -> 5m/15m/30m/1h/4h/1D)
 *  - Time & Sales tick tape (high-speed C++ DuckDBAppender batch ingestion)
 *  - Large Orders / Whale Prints (fast notional & side filtering across symbols)
 *  - Partitioned ZSTD-compressed Apache Parquet archival & unified federation (`read_parquet`)
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DuckDBConnection, DuckDBInstance } from '@duckdb/node-api';
import { getTimeframeDurationMs, parseCanonicalTimeframe } from '../feeds/timeframe-utils';
import {
  alignForexMultiHourBucketOpenMs,
  getForexNyRolloverUtcHour,
  isForexNySeries,
} from '../feeds/forex-session-utils';
import type {
  CandleQueryFilter,
  DepthSnapshotQueryFilter,
  FootprintClusterQueryFilter,
  InstrumentPurgeResult,
  LargeOrderEvent,
  LargeOrderQueryFilter,
  StorageQuotaEnforcementResult,
  StoredCandle,
  StoredDepthSnapshot,
  StoredFootprintCluster,
  SymbolStorageInventoryItem,
  TimeSalesQueryFilter,
  TimeSalesTick,
} from './types';

const TIMEFRAME_BUCKET_MS: Record<string, number> = {
  '1m': 60_000,
  '3m': 180_000,
  '5m': 300_000,
  '15m': 900_000,
  '30m': 1_800_000,
  '1h': 3_600_000,
  '1H': 3_600_000,
  '2h': 7_200_000,
  '2H': 7_200_000,
  '4h': 14_400_000,
  '4H': 14_400_000,
  '6h': 21_600_000,
  '6H': 21_600_000,
  '8h': 28_800_000,
  '8H': 28_800_000,
  '12h': 43_200_000,
  '12H': 43_200_000,
  '1d': 86_400_000,
  '1D': 86_400_000,
  '3d': 259_200_000,
  '3D': 259_200_000,
  '1w': 604_800_000,
  '1W': 604_800_000,
};

function buildForexNyShiftCaseSql(colExpr: string): string {
  const maxYear = Math.max(2030, new Date().getUTCFullYear() + 2);
  const ranges: string[] = [];
  for (let year = 2015; year <= maxYear; year += 1) {
    const mar1Dow = new Date(Date.UTC(year, 2, 1)).getUTCDay();
    const dstStart = Date.UTC(year, 2, 1 + ((7 - mar1Dow) % 7) + 7, 7, 0, 0, 0);
    const nov1Dow = new Date(Date.UTC(year, 10, 1)).getUTCDay();
    const dstEnd = Date.UTC(year, 10, 1 + ((7 - nov1Dow) % 7), 6, 0, 0, 0);
    ranges.push(`(${colExpr} >= ${dstStart} AND ${colExpr} < ${dstEnd})`);
  }
  return `CASE WHEN ${ranges.join(' OR ')} THEN 10800000 ELSE 7200000 END`;
}

function resolveResampleSessionConfig(
  instrumentId: string,
  symbol: string | undefined,
  bucketMs: number,
  sourceStepMs: number,
  nowMs: number,
  customTzOffsetMs?: number,
): {
  bucketExprSql: string;
  alignStartMs: (tsMs: number) => number;
  buildIsCompleteSql: () => string;
  boundaryPadMs: number;
} {
  const cleanInst = instrumentId.trim().toUpperCase();
  const symOrId = symbol?.trim() || cleanInst;
  const expectedBars = Math.max(1, Math.round(bucketMs / sourceStepMs));
  const hasCustomOffset = typeof customTzOffsetMs === 'number' && Number.isFinite(customTzOffsetMs);

  const isExnessForex =
    !hasCustomOffset && (isForexNySeries(cleanInst) || isForexNySeries(symOrId));
  const isIndian =
    hasCustomOffset
      ? customTzOffsetMs === 19_800_000
      : !isExnessForex &&
        (cleanInst.startsWith('FYERS:') ||
          cleanInst.startsWith('NSE:') ||
          cleanInst.startsWith('BSE:') ||
          cleanInst.startsWith('MCX:'));

  if (isIndian) {
    const bucketExprSql =
      bucketMs >= 86_400_000
        ? `(((open_time_ms + 19800000) // 86400000) * 86400000)`
        : `(((((open_time_ms + 19800000) // 86400000) * 86400000) + 13500000) + FLOOR((open_time_ms - ((((open_time_ms + 19800000) // 86400000) * 86400000) + 13500000)) / ${bucketMs}.0)::BIGINT * ${bucketMs})`;

    const alignStartMs = (tsMs: number): number => {
      if (bucketMs >= 86_400_000) {
        return Math.floor((tsMs + 19_800_000) / 86_400_000) * 86_400_000;
      }
      const istMid = Math.floor((tsMs + 19_800_000) / 86_400_000) * 86_400_000;
      const openUtc = istMid + 13_500_000;
      return openUtc + Math.floor((tsMs - openUtc) / bucketMs) * bucketMs;
    };

    const buildIsCompleteSql = (): string => {
      if (bucketMs >= 86_400_000) {
        return `(BOOL_AND(is_complete) AND (bucket_open_ms + ${bucketMs}) <= ${nowMs} AND MIN(open_time_ms) <= (bucket_open_ms + 13500000 + ${sourceStepMs}) AND MAX(open_time_ms) >= (bucket_open_ms + 36000000 - ${sourceStepMs}))`;
      }
      const istCloseUtc = `((((bucket_open_ms + 19800000) // 86400000) * 86400000) + 36000000)`;
      return `(BOOL_AND(is_complete) AND (bucket_open_ms + ${bucketMs}) <= ${nowMs} AND MIN(open_time_ms) <= bucket_open_ms AND MAX(open_time_ms) >= LEAST(bucket_open_ms + ${bucketMs} - ${sourceStepMs}, ${istCloseUtc} - ${sourceStepMs}))`;
    };

    return { bucketExprSql, alignStartMs, buildIsCompleteSql, boundaryPadMs: 0 };
  }

  if (isExnessForex) {
    const shiftSql = buildForexNyShiftCaseSql('open_time_ms');
    const bucketShiftSql = buildForexNyShiftCaseSql('bucket_open_ms');
    const isForexDailyResetMultiHour =
      bucketMs > 3_600_000 &&
      bucketMs < 86_400_000 &&
      bucketMs % 3_600_000 === 0 &&
      86_400_000 % bucketMs !== 0;

    if (isForexDailyResetMultiHour) {
      // Non-24h-dividing Forex multi-hour intervals (e.g. 23h, 5h, 7h) reset at NY 17:00 rollover
      // (22:00 UTC EST / 21:00 UTC EDT) producing the main bar + remainder bar each NY session day.
      const nyDayStartSql = `((((open_time_ms + (${shiftSql})) // 86400000) * 86400000) - (${shiftSql}))`;
      const bucketExprSql = `((${nyDayStartSql}) + (((open_time_ms - (${nyDayStartSql})) // ${bucketMs}) * ${bucketMs}))`;
      const alignStartMs = (tsMs: number): number => alignForexMultiHourBucketOpenMs(tsMs, bucketMs);
      const buildIsCompleteSql = (): string => {
        const nextDayShiftSql = buildForexNyShiftCaseSql('bucket_open_ms + 86400000');
        const nextNyRolloverSql = `((((bucket_open_ms + (${bucketShiftSql})) // 86400000) + 1) * 86400000 - (${nextDayShiftSql}))`;
        const bucketCloseSql = `LEAST(bucket_open_ms + ${bucketMs}, ${nextNyRolloverSql})`;
        const bucketExpectedBarsSql = `GREATEST(1, ((${bucketCloseSql} - bucket_open_ms) // ${sourceStepMs}))`;
        return `(BOOL_AND(is_complete) AND ${bucketCloseSql} <= ${nowMs} AND MIN(open_time_ms) <= bucket_open_ms AND MAX(open_time_ms) >= (${bucketCloseSql} - ${sourceStepMs}) AND COUNT(*) >= ${bucketExpectedBarsSql})`;
      };
      return { bucketExprSql, alignStartMs, buildIsCompleteSql, boundaryPadMs: 3_600_000 };
    }

    const bucketExprSql =
      bucketMs >= 86_400_000
        ? `(((open_time_ms + (${shiftSql})) // 86400000) * 86400000)`
        : `((((open_time_ms + (${shiftSql})) // ${bucketMs}) * ${bucketMs}) - (${shiftSql}))`;

    const alignStartMs = (tsMs: number): number => {
      const shiftMs = (24 - getForexNyRolloverUtcHour(tsMs)) * 3_600_000;
      if (bucketMs >= 86_400_000) {
        return Math.floor((tsMs + shiftMs) / 86_400_000) * 86_400_000;
      }
      return Math.floor((tsMs + shiftMs) / bucketMs) * bucketMs - shiftMs;
    };

    const buildIsCompleteSql = (): string => {
      if (bucketMs >= 86_400_000) {
        return `(BOOL_AND(is_complete) AND (bucket_open_ms + ${bucketMs}) <= ${nowMs} AND MIN(open_time_ms) <= (bucket_open_ms - (${bucketShiftSql})) AND COUNT(*) >= ${expectedBars})`;
      }
      return `(BOOL_AND(is_complete) AND (bucket_open_ms + ${bucketMs}) <= ${nowMs} AND MIN(open_time_ms) <= bucket_open_ms AND MAX(open_time_ms) >= (bucket_open_ms + ${bucketMs} - ${sourceStepMs}) AND COUNT(*) >= ${expectedBars})`;
    };

    return { bucketExprSql, alignStartMs, buildIsCompleteSql, boundaryPadMs: 3_600_000 };
  }

  const offsetMs = hasCustomOffset ? Math.trunc(customTzOffsetMs!) : 0;
  const isUtcDailyResetMultiHour =
    offsetMs === 0 &&
    bucketMs > 3_600_000 &&
    bucketMs < 86_400_000 &&
    bucketMs % 3_600_000 === 0 &&
    86_400_000 % bucketMs !== 0;

  if (isUtcDailyResetMultiHour) {
    const bucketExprSql =
      `(((open_time_ms // 86400000) * 86400000) + (((open_time_ms - ((open_time_ms // 86400000) * 86400000)) // ${bucketMs}) * ${bucketMs}))`;
    const alignStartMs = (tsMs: number): number => {
      const utcDayStartMs = Math.floor(tsMs / 86_400_000) * 86_400_000;
      return utcDayStartMs + Math.floor((tsMs - utcDayStartMs) / bucketMs) * bucketMs;
    };
    const buildIsCompleteSql = (): string => {
      const bucketCloseSql = `LEAST(bucket_open_ms + ${bucketMs}, ((bucket_open_ms // 86400000) + 1) * 86400000)`;
      const bucketExpectedBarsSql = `GREATEST(1, ((${bucketCloseSql} - bucket_open_ms) // ${sourceStepMs}))`;
      return `(BOOL_AND(is_complete) AND ${bucketCloseSql} <= ${nowMs} AND MIN(open_time_ms) <= bucket_open_ms AND MAX(open_time_ms) >= (${bucketCloseSql} - ${sourceStepMs}) AND COUNT(*) >= ${bucketExpectedBarsSql})`;
    };
    return { bucketExprSql, alignStartMs, buildIsCompleteSql, boundaryPadMs: 0 };
  }

  const bucketExprSql =
    offsetMs === 0
      ? `((open_time_ms // ${bucketMs}) * ${bucketMs})`
      : `(((open_time_ms + ${offsetMs}) // ${bucketMs}) * ${bucketMs} - ${offsetMs})`;

  const alignStartMs = (tsMs: number): number =>
    offsetMs === 0
      ? Math.floor(tsMs / bucketMs) * bucketMs
      : Math.floor((tsMs + offsetMs) / bucketMs) * bucketMs - offsetMs;

  const buildIsCompleteSql = (): string =>
    `(BOOL_AND(is_complete) AND (bucket_open_ms + ${bucketMs}) <= ${nowMs} AND MIN(open_time_ms) <= bucket_open_ms AND MAX(open_time_ms) >= (bucket_open_ms + ${bucketMs} - ${sourceStepMs}) AND COUNT(*) >= ${expectedBars})`;

  return { bucketExprSql, alignStartMs, buildIsCompleteSql, boundaryPadMs: 0 };
}

function sanitizePathSegment(raw: string): string {
  const cleaned = raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9._-]/g, '_')
    .replace(/\.{2,}/g, '_')
    .replace(/^\.+|\.+$/g, '');
  return cleaned.length > 0 ? cleaned : '_';
}

/**
 * Resolves `path.join(rootDir, segment)` and guarantees the resolved path is strictly
 * contained inside `rootDir` (blocks `.`, `..`, symlink/drive escape). Returns `null` if unsafe.
 */
function resolveContainedSegmentDir(rootDir: string, segment: string): string | null {
  if (!segment || segment === '.' || segment === '..' || segment === '_') return null;
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(resolvedRoot, segment);
  const prefix = resolvedRoot.endsWith(path.sep) ? resolvedRoot : `${resolvedRoot}${path.sep}`;
  if (!resolvedTarget.startsWith(prefix) || resolvedTarget === resolvedRoot) {
    return null;
  }
  return resolvedTarget;
}

/** Recursively removes empty subdirectories under `rootDir` (never removes `rootDir` itself). */
function pruneEmptySubdirs(rootDir: string): void {
  if (!fs.existsSync(rootDir)) return;
  const resolvedRoot = path.resolve(rootDir);
  const walk = (dir: string): boolean => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    let hasRemaining = false;
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const subEmpty = walk(full);
        if (subEmpty) {
          try {
            fs.rmdirSync(full);
          } catch {
            hasRemaining = true;
          }
        } else {
          hasRemaining = true;
        }
      } else {
        hasRemaining = true;
      }
    }
    return !hasRemaining && path.resolve(dir) !== resolvedRoot;
  };
  walk(resolvedRoot);
}

/**
 * Case-safe timeframe partition folder name across both Windows NTFS (case-insensitive)
 * and POSIX filesystems so `1m` (1-minute -> `1MIN`) and `1M` (1-month -> `1MO`) never collide.
 */
export function sanitizeTimeframeSegment(raw: string): string {
  const trimmed = raw.trim();
  const match = /^(\d+)([a-zA-Z]+)$/.exec(trimmed);
  if (match) {
    const [, count, unit] = match;
    if (unit === 'M') return `${count}MO`;
    if (unit === 'm') return `${count}MIN`;
    return `${count}${unit.toUpperCase()}`;
  }
  return sanitizePathSegment(trimmed);
}

function toDuckSqlPath(filePath: string): string {
  return filePath.replace(/\\/g, '/').replace(/'/g, "''");
}

function escapeSqlLiteral(val: string): string {
  return val.replace(/'/g, "''");
}

function safeFinite(val: unknown, fallback = 0): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

const PARQUET_DAY_REGEX = /^day-(\d{4})-(\d{2})-(\d{2})(?:-|\.parquet$)/i;

/**
 * Parses a daily UTC partition filename (`day-YYYY-MM-DD-*.parquet`) into its inclusive
 * UTC day range `[startMs, endMs]`. Returns `null` for legacy `part-*.parquet` files.
 */
export function parseParquetDayRangeMs(filePath: string): { startMs: number; endMs: number } | null {
  const base = path.basename(filePath);
  const match = PARQUET_DAY_REGEX.exec(base);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const startMs = Date.UTC(year, month - 1, day, 0, 0, 0, 0);
  if (!Number.isFinite(startMs)) return null;
  // Reject calendar rollovers such as 2024-02-31 -> 2024-03-02
  const check = new Date(startMs);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return { startMs, endMs: startMs + 86_400_000 - 1 };
}

/**
 * Date-prunes a list of Parquet files against `[startTimeMs, endTimeMs]`.
 * Legacy non-`day-` files (e.g. `part-*.parquet`) are always retained for backward compatibility.
 */
export function selectDatePrunedParquetFiles(
  files: readonly string[],
  startTimeMs?: number,
  endTimeMs?: number,
): string[] {
  const hasStart = typeof startTimeMs === 'number' && Number.isFinite(startTimeMs) && startTimeMs > 0;
  const hasEnd = typeof endTimeMs === 'number' && Number.isFinite(endTimeMs) && endTimeMs > 0;
  if (!hasStart && !hasEnd) {
    return [...files];
  }
  const minMs = hasStart ? Math.trunc(startTimeMs!) : -Infinity;
  const maxMs = hasEnd ? Math.trunc(endTimeMs!) : Infinity;
  const selected: string[] = [];
  for (const f of files) {
    const dayRange = parseParquetDayRangeMs(f);
    if (!dayRange) {
      selected.push(f);
      continue;
    }
    if (dayRange.endMs >= minMs && dayRange.startMs <= maxMs) {
      selected.push(f);
    }
  }
  return selected;
}

function listParquetFilesRecursive(dirPath: string): { count: number; totalBytes: number; files: string[] } {
  if (!fs.existsSync(dirPath)) {
    return { count: 0, totalBytes: 0, files: [] };
  }
  const files: string[] = [];
  let totalBytes = 0;

  const walk = (current: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && entry.name.endsWith('.parquet')) {
        files.push(full);
        try {
          totalBytes += fs.statSync(full).size;
        } catch {
          // Ignore transient stat race
        }
      }
    }
  };

  walk(dirPath);
  return { count: files.length, totalBytes, files };
}

export const DEFAULT_ROLLING_INTRADAY_RETENTION_MS = 30 * 86_400_000;
export const DEFAULT_ROLLING_TICK_RETENTION_MS = 3 * 86_400_000;
export const DEFAULT_ROLLING_DAILY_PLUS_RETENTION_MS = 1825 * 86_400_000;

export interface DuckDbMarketStoreOptions {
  dbPath: string;
  parquetRootDir: string;
  threads?: number;
  rollingIntradayRetentionMs?: number;
  rollingTickRetentionMs?: number;
  rollingDailyPlusRetentionMs?: number;
}

export class DuckDbMarketStore {
  public readonly dbPath: string;
  public readonly parquetRootDir: string;
  private readonly threads: number;
  private readonly rollingIntradayRetentionMs: number;
  private readonly rollingTickRetentionMs: number;
  private readonly rollingDailyPlusRetentionMs: number;

  private instance: DuckDBInstance | null = null;
  private conn: DuckDBConnection | null = null;
  private closed = false;
  private mutexChain: Promise<void> = Promise.resolve();
  private parquetSeq = 0;
  private readonly candleBoundsCache = new Map<string, { minMs: number; maxMs: number; retentionMs: number }>();
  private readonly tickBoundsCache = new Map<string, { minMs: number; maxMs: number }>();
  private readonly largeOrderBoundsCache = new Map<string, { minMs: number; maxMs: number }>();
  private lastDepthPrunedAtMs = 0;

  constructor(options: DuckDbMarketStoreOptions) {
    this.dbPath = options.dbPath;
    this.parquetRootDir = options.parquetRootDir;
    this.threads = Math.max(1, options.threads ?? 2);
    this.rollingIntradayRetentionMs = Math.max(
      60_000,
      Math.trunc(options.rollingIntradayRetentionMs ?? DEFAULT_ROLLING_INTRADAY_RETENTION_MS),
    );
    this.rollingTickRetentionMs = Math.max(
      60_000,
      Math.trunc(options.rollingTickRetentionMs ?? DEFAULT_ROLLING_TICK_RETENTION_MS),
    );
    this.rollingDailyPlusRetentionMs = Math.max(
      this.rollingIntradayRetentionMs,
      Math.trunc(options.rollingDailyPlusRetentionMs ?? DEFAULT_ROLLING_DAILY_PLUS_RETENTION_MS),
    );
  }

  /** Serialize connection mutations/queries so Appender & transactions never interleave. */
  private withLock<T>(fn: (conn: DuckDBConnection) => Promise<T>): Promise<T> {
    const run = this.mutexChain.then(async () => {
      const conn = await this.ensureConnected();
      return fn(conn);
    });
    this.mutexChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  public async open(): Promise<void> {
    this.closed = false;
    await this.withLock(async () => {});
  }

  private isLikelyDuckDbCorruptionError(err: unknown): boolean {
    const msg = String(err instanceof Error ? err.message : err).toLowerCase();
    return (
      msg.includes('corrupt') ||
      msg.includes('checksum') ||
      msg.includes('malformed') ||
      msg.includes('not a valid duckdb') ||
      msg.includes('wal') ||
      msg.includes('failed to replay') ||
      msg.includes('serialization error') ||
      msg.includes('invalid file header')
    );
  }

  private pruneOldCorruptFilesAndTmpParquet(): void {
    // 1. Remove any stale *.parquet.tmp files left by interrupted atomic COPY operations
    try {
      const walkTmp = (dir: string) => {
        if (!fs.existsSync(dir)) return;
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            walkTmp(full);
          } else if (entry.isFile() && entry.name.endsWith('.parquet.tmp')) {
            try {
              fs.unlinkSync(full);
            } catch {
              // Ignore locked temp file
            }
          }
        }
      };
      walkTmp(this.parquetRootDir);
    } catch {
      // Best-effort cleanup
    }

    // 2. Keep at most 2 newest .corrupt.* quarantine files beside dbPath so disk never grows unbounded
    if (this.dbPath !== ':memory:') {
      try {
        const dir = path.dirname(this.dbPath);
        const base = path.basename(this.dbPath);
        const corrupts = fs
          .readdirSync(dir)
          .filter((name) => name.startsWith(base) && name.includes('.corrupt.'))
          .map((name) => {
            const full = path.join(dir, name);
            let mtimeMs = 0;
            try {
              mtimeMs = fs.statSync(full).mtimeMs;
            } catch {
              mtimeMs = 0;
            }
            return { full, mtimeMs };
          })
          .sort((a, b) => b.mtimeMs - a.mtimeMs);
        for (const stale of corrupts.slice(2)) {
          try {
            fs.unlinkSync(stale.full);
          } catch {
            // Best-effort pruning
          }
        }
      } catch {
        // Best-effort cleanup
      }
    }
  }

  /** Atomic ZSTD Parquet writer: writes to `.parquet.tmp` and renames only after DuckDB COPY succeeds. */
  private async atomicCopyToParquet(
    conn: DuckDBConnection,
    selectSql: string,
    outFile: string,
  ): Promise<void> {
    const tmpFile = `${outFile}.tmp`;
    try {
      await conn.run(
        `COPY (${selectSql}) TO '${toDuckSqlPath(tmpFile)}' (FORMAT PARQUET, COMPRESSION ZSTD);`,
      );
      fs.renameSync(tmpFile, outFile);
    } catch (err) {
      try {
        if (fs.existsSync(tmpFile)) {
          fs.unlinkSync(tmpFile);
        }
      } catch {
        // Ignore cleanup failure
      }
      throw err;
    }
  }

  private async ensureConnected(): Promise<DuckDBConnection> {
    if (this.closed) {
      throw new Error('DuckDbMarketStore is closed');
    }
    if (this.conn) return this.conn;

    if (this.dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    }
    fs.mkdirSync(this.parquetRootDir, { recursive: true });
    this.pruneOldCorruptFilesAndTmpParquet();

    const adaptiveMemLimit = os.totalmem() >= 8 * 1024 * 1024 * 1024 ? '384MB' : '256MB';
    const duckOpts: Record<string, string> = {
      threads: String(this.threads),
      memory_limit: adaptiveMemLimit,
      preserve_insertion_order: 'false',
    };
    if (this.dbPath !== ':memory:') {
      duckOpts.checkpoint_threshold = '16MB';
    }
    let inst: DuckDBInstance | null = null;
    try {
      inst = await DuckDBInstance.create(this.dbPath, duckOpts);
    } catch (openErr) {
      // Only quarantine on genuine DuckDB corruption/WAL-replay errors; rethrow transient locks/EBUSY/OOM!
      if (this.dbPath !== ':memory:' && this.isLikelyDuckDbCorruptionError(openErr)) {
        const walPath = `${this.dbPath}.wal`;
        const stamp = Date.now();
        if (fs.existsSync(walPath)) {
          try {
            fs.renameSync(walPath, `${walPath}.corrupt.${stamp}`);
            inst = await DuckDBInstance.create(this.dbPath, duckOpts);
          } catch {
            inst = null;
          }
        }
        if (!inst && fs.existsSync(this.dbPath)) {
          try {
            fs.renameSync(this.dbPath, `${this.dbPath}.corrupt.${stamp}`);
            inst = await DuckDBInstance.create(this.dbPath, duckOpts);
          } catch {
            inst = null;
          }
        }
        if (!inst) {
          throw openErr;
        }
      } else {
        throw openErr;
      }
    }
    let conn: DuckDBConnection | null = null;
    try {
      conn = await inst.connect();

      await conn.run(`
      CREATE TABLE IF NOT EXISTS candles (
        instrument_id VARCHAR NOT NULL,
        symbol VARCHAR NOT NULL,
        provider VARCHAR NOT NULL,
        product_type VARCHAR NOT NULL,
        timeframe VARCHAR NOT NULL,
        open_time_ms BIGINT NOT NULL,
        open DOUBLE NOT NULL,
        high DOUBLE NOT NULL,
        low DOUBLE NOT NULL,
        close DOUBLE NOT NULL,
        volume DOUBLE NOT NULL,
        buy_volume DOUBLE NOT NULL DEFAULT 0,
        sell_volume DOUBLE NOT NULL DEFAULT 0,
        trade_count BIGINT NOT NULL DEFAULT 0,
        is_complete BOOLEAN NOT NULL DEFAULT TRUE,
        source VARCHAR NOT NULL DEFAULT 'local',
        updated_at_ms BIGINT NOT NULL,
        PRIMARY KEY (instrument_id, timeframe, open_time_ms)
      );

      CREATE TABLE IF NOT EXISTS time_sales (
        trade_id VARCHAR NOT NULL,
        instrument_id VARCHAR NOT NULL,
        symbol VARCHAR NOT NULL,
        provider VARCHAR NOT NULL,
        timestamp_ms BIGINT NOT NULL,
        price DOUBLE NOT NULL,
        qty DOUBLE NOT NULL,
        quote_value DOUBLE NOT NULL,
        side VARCHAR NOT NULL,
        is_buyer_maker BOOLEAN NOT NULL DEFAULT FALSE,
        PRIMARY KEY (instrument_id, timestamp_ms, trade_id)
      );

      CREATE TABLE IF NOT EXISTS large_orders (
        event_id VARCHAR PRIMARY KEY,
        instrument_id VARCHAR NOT NULL,
        symbol VARCHAR NOT NULL,
        provider VARCHAR NOT NULL,
        timestamp_ms BIGINT NOT NULL,
        price DOUBLE NOT NULL,
        qty DOUBLE NOT NULL,
        notional_value DOUBLE NOT NULL,
        side VARCHAR NOT NULL,
        event_type VARCHAR NOT NULL,
        threshold_used DOUBLE NOT NULL
      );

      CREATE TABLE IF NOT EXISTS footprint_clusters (
        instrument_id VARCHAR NOT NULL,
        symbol VARCHAR NOT NULL,
        provider VARCHAR NOT NULL,
        product_type VARCHAR NOT NULL,
        timeframe VARCHAR NOT NULL,
        candle_open_ms BIGINT NOT NULL,
        tick_size DOUBLE NOT NULL,
        total_bid_volume DOUBLE NOT NULL,
        total_ask_volume DOUBLE NOT NULL,
        total_unclassified_volume DOUBLE NOT NULL DEFAULT 0,
        candle_delta DOUBLE NOT NULL,
        total_volume DOUBLE NOT NULL,
        trade_count BIGINT NOT NULL DEFAULT 0,
        provenance VARCHAR NOT NULL,
        aggressor_classification VARCHAR NOT NULL,
        is_estimated BOOLEAN NOT NULL DEFAULT FALSE,
        levels_json VARCHAR NOT NULL,
        updated_at_ms BIGINT NOT NULL,
        PRIMARY KEY (instrument_id, timeframe, candle_open_ms)
      );

      CREATE TABLE IF NOT EXISTS order_book_snapshots (
        instrument_id VARCHAR NOT NULL,
        symbol VARCHAR NOT NULL,
        provider VARCHAR NOT NULL,
        product_type VARCHAR NOT NULL,
        timestamp_ms BIGINT NOT NULL,
        sequence_id BIGINT NOT NULL DEFAULT -1,
        tick_size DOUBLE NOT NULL,
        best_bid DOUBLE,
        best_ask DOUBLE,
        bids_json VARCHAR NOT NULL,
        asks_json VARCHAR NOT NULL,
        depth_capability VARCHAR,
        window_min_bid_idx BIGINT,
        window_max_ask_idx BIGINT,
        PRIMARY KEY (instrument_id, timestamp_ms, sequence_id)
      );
      ALTER TABLE order_book_snapshots ADD COLUMN IF NOT EXISTS depth_capability VARCHAR;
      ALTER TABLE order_book_snapshots ADD COLUMN IF NOT EXISTS window_min_bid_idx BIGINT;
      ALTER TABLE order_book_snapshots ADD COLUMN IF NOT EXISTS window_max_ask_idx BIGINT;
    `);
    } catch (ddlErr) {
      try {
        conn?.closeSync();
      } catch {
        // ignore cleanup error
      }
      try {
        inst.closeSync();
      } catch {
        // ignore cleanup error
      }
      this.instance = null;
      this.conn = null;
      throw ddlErr;
    }

    this.instance = inst;
    this.conn = conn;
    return conn;
  }

  public isOpen(): boolean {
    return this.conn !== null;
  }

  public async close(): Promise<void> {
    this.closed = true;
    const run = this.mutexChain.then(async () => {
      if (this.conn) {
        try {
          if (this.dbPath !== ':memory:') {
            await this.conn.run('CHECKPOINT;');
          }
        } catch {
          // Ignore checkpoint error on close
        }
        this.conn.closeSync();
        this.conn = null;
      }
      if (this.instance) {
        this.instance.closeSync();
        this.instance = null;
      }
      this.cachedDiskUsage = null;
      this.parquetGlobCache.clear();
    });
    this.mutexChain = run.then(
      () => undefined,
      () => undefined,
    );
    await run;
  }

  public async checkpoint(): Promise<boolean> {
    if (this.dbPath === ':memory:') return true;
    if (!this.conn) return false;
    return this.withLock(async (conn) => {
      try {
        await conn.run('CHECKPOINT;');
        return true;
      } catch (err) {
        console.warn(
          `[DuckDbMarketStore] CHECKPOINT failed: ${err instanceof Error ? err.message : String(err)}`,
        );
        return false;
      } finally {
        this.cachedDiskUsage = null;
      }
    });
  }

  private cachedDiskUsage: {
    dbSizeBytes: number;
    walSizeBytes: number;
    parquetFilesCount: number;
    parquetTotalBytes: number;
    measuredAtMs: number;
  } | null = null;

  public getDiskUsage(cacheTtlMs = 5_000): {
    dbSizeBytes: number;
    walSizeBytes: number;
    parquetFilesCount: number;
    parquetTotalBytes: number;
  } {
    const now = Date.now();
    if (this.cachedDiskUsage && cacheTtlMs > 0 && now - this.cachedDiskUsage.measuredAtMs < cacheTtlMs) {
      return this.cachedDiskUsage;
    }

    let dbSizeBytes = 0;
    let walSizeBytes = 0;
    if (this.dbPath !== ':memory:') {
      try {
        if (fs.existsSync(this.dbPath)) dbSizeBytes = fs.statSync(this.dbPath).size;
        const walPath = `${this.dbPath}.wal`;
        if (fs.existsSync(walPath)) walSizeBytes = fs.statSync(walPath).size;
      } catch {
        // Ignore transient stat error
      }
    }
    const pq = listParquetFilesRecursive(this.parquetRootDir);
    this.cachedDiskUsage = {
      dbSizeBytes,
      walSizeBytes,
      parquetFilesCount: pq.count,
      parquetTotalBytes: pq.totalBytes,
      measuredAtMs: now,
    };
    return this.cachedDiskUsage;
  }

  private readonly parquetGlobCache = new Map<string, { sql: string | null; checkedAtMs: number }>();

  private getCandleParquetGlobSql(cleanInst: string, cleanTf: string): string | null {
    const cacheKey = `${cleanInst}::${cleanTf}`;
    const now = Date.now();
    const cached = this.parquetGlobCache.get(cacheKey);
    if (cached && now - cached.checkedAtMs < 30_000) {
      return cached.sql;
    }

    const instSeg = sanitizePathSegment(cleanInst);
    const primaryDir = path.join(this.parquetRootDir, 'candles', instSeg, sanitizeTimeframeSegment(cleanTf));
    const legacyDir = path.join(this.parquetRootDir, 'candles', instSeg, sanitizePathSegment(cleanTf));
    const globs: string[] = [];

    if (listParquetFilesRecursive(primaryDir).count > 0) {
      globs.push(`'${toDuckSqlPath(path.join(primaryDir, '*.parquet'))}'`);
    }
    if (
      legacyDir.toLowerCase() !== primaryDir.toLowerCase() &&
      listParquetFilesRecursive(legacyDir).count > 0
    ) {
      globs.push(`'${toDuckSqlPath(path.join(legacyDir, '*.parquet'))}'`);
    }

    const sql = globs.length === 0 ? null : globs.length === 1 ? globs[0] : `[${globs.join(', ')}]`;
    if (this.parquetGlobCache.size >= 256) {
      const oldest = this.parquetGlobCache.keys().next().value;
      if (oldest !== undefined) this.parquetGlobCache.delete(oldest);
    }
    this.parquetGlobCache.set(cacheKey, { sql, checkedAtMs: now });
    return sql;
  }

  // ---------------------------------------------------------------------------
  // 1. Candles: C++ Appender Batch Upsert, Query (DuckDB + Parquet), Resampling
  // ---------------------------------------------------------------------------

  public async upsertCandlesBatch(candles: readonly StoredCandle[]): Promise<number> {
    if (candles.length === 0) return 0;

    return this.withLock(async (conn) => {
      await conn.run(`
        CREATE TEMP TABLE IF NOT EXISTS stage_candles (
          instrument_id VARCHAR,
          symbol VARCHAR,
          provider VARCHAR,
          product_type VARCHAR,
          timeframe VARCHAR,
          open_time_ms BIGINT,
          open DOUBLE,
          high DOUBLE,
          low DOUBLE,
          close DOUBLE,
          volume DOUBLE,
          buy_volume DOUBLE,
          sell_volume DOUBLE,
          trade_count BIGINT,
          is_complete BOOLEAN,
          source VARCHAR,
          updated_at_ms BIGINT
        );
        DELETE FROM stage_candles;
      `);

      const touchedBounds = new Map<string, { minMs: number; maxMs: number; retentionMs: number }>();
      const appender = await conn.createAppender('stage_candles');
      try {
        for (const c of candles) {
          const cleanInst = c.instrumentId.trim().toUpperCase();
          const cleanTf = c.timeframe.trim();
          const openMs = Math.trunc(safeFinite(c.openTimeMs));
          appender.appendVarchar(cleanInst);
          appender.appendVarchar(c.symbol.trim().toUpperCase());
          appender.appendVarchar(c.provider || 'LOCAL');
          appender.appendVarchar(c.productType || 'SPOT');
          appender.appendVarchar(cleanTf);
          appender.appendBigInt(BigInt(openMs));
          appender.appendDouble(safeFinite(c.open));
          appender.appendDouble(safeFinite(c.high));
          appender.appendDouble(safeFinite(c.low));
          appender.appendDouble(safeFinite(c.close));
          appender.appendDouble(safeFinite(c.volume));
          appender.appendDouble(safeFinite(c.buyVolume, 0));
          appender.appendDouble(safeFinite(c.sellVolume, 0));
          appender.appendBigInt(BigInt(Math.trunc(safeFinite(c.tradeCount, 0))));
          appender.appendBoolean(Boolean(c.isComplete));
          appender.appendVarchar(c.source || 'local');
          appender.appendBigInt(BigInt(Math.trunc(safeFinite(c.updatedAtMs, Date.now()))));
          appender.endRow();

          const bKey = `${cleanInst}::${cleanTf}`;
          const isForexInst = cleanInst.startsWith('EXNESS:') || (c.provider || '').toUpperCase() === 'EXNESS_API';
          const isDailyPlus =
            cleanTf === '1D' || cleanTf === '1d' || cleanTf === '2D' || cleanTf === '3D' ||
            cleanTf === '1W' || cleanTf === '1w' || cleanTf === '1wk' ||
            cleanTf === '1M' || cleanTf === '1mo' || cleanTf === '3M' || cleanTf === '6M' || cleanTf === '12M' ||
            cleanTf === 'D' || cleanTf === 'W' || cleanTf === 'M';
          const isForexHourly =
            isForexInst &&
            (cleanTf === '1h' || cleanTf === '2h' || cleanTf === '4h' || cleanTf === '6h' || cleanTf === '8h' || cleanTf === '12h');
          const forexTwoYearMs = Math.max(this.rollingIntradayRetentionMs, 730 * 86_400_000);
          const retMs = isForexInst && (cleanTf === '1D' || cleanTf === '1d' || isForexHourly)
            ? forexTwoYearMs
            : isDailyPlus
              ? this.rollingDailyPlusRetentionMs
              : this.rollingIntradayRetentionMs;
          const prev = touchedBounds.get(bKey);
          if (!prev) {
            touchedBounds.set(bKey, { minMs: openMs, maxMs: openMs, retentionMs: retMs });
          } else {
            if (openMs < prev.minMs) prev.minMs = openMs;
            if (openMs > prev.maxMs) prev.maxMs = openMs;
          }
        }
        appender.flushSync();
      } finally {
        appender.closeSync();
      }

      let needsCandlePrune = false;
      const nextCandleBounds = new Map<string, { minMs: number; maxMs: number; retentionMs: number }>();
      for (const [bKey, batch] of touchedBounds.entries()) {
        const cached = this.candleBoundsCache.get(bKey);
        if (!cached) {
          needsCandlePrune = true;
          nextCandleBounds.set(bKey, {
            minMs: Math.max(batch.minMs, batch.maxMs - batch.retentionMs + 1),
            maxMs: batch.maxMs,
            retentionMs: batch.retentionMs,
          });
        } else {
          const mergedMin = Math.min(cached.minMs, batch.minMs);
          const mergedMax = Math.max(cached.maxMs, batch.maxMs);
          if (mergedMax - mergedMin >= batch.retentionMs) {
            needsCandlePrune = true;
            nextCandleBounds.set(bKey, {
              minMs: Math.max(mergedMin, mergedMax - batch.retentionMs + 1),
              maxMs: mergedMax,
              retentionMs: batch.retentionMs,
            });
          } else {
            nextCandleBounds.set(bKey, {
              minMs: mergedMin,
              maxMs: mergedMax,
              retentionMs: batch.retentionMs,
            });
          }
        }
      }

      const pruneSql = needsCandlePrune
        ? `
        DELETE FROM candles
        USING (
          SELECT
            c.instrument_id,
            c.timeframe,
            MAX(c.open_time_ms) AS max_open_ms
          FROM candles c
          INNER JOIN (SELECT DISTINCT instrument_id, timeframe FROM stage_candles) s
            ON c.instrument_id = s.instrument_id AND c.timeframe = s.timeframe
          GROUP BY c.instrument_id, c.timeframe
        ) bounds
        WHERE candles.instrument_id = bounds.instrument_id
          AND candles.timeframe = bounds.timeframe
          AND candles.open_time_ms <= bounds.max_open_ms - CASE
            WHEN (candles.provider = 'EXNESS_API' OR candles.instrument_id LIKE 'EXNESS:%')
              AND candles.timeframe IN ('1D', '1d', '1h', '2h', '4h', '6h', '8h', '12h')
              THEN ${Math.max(this.rollingIntradayRetentionMs, 730 * 86_400_000)}
            WHEN candles.timeframe IN ('1D', '1d', '2D', '3D', '1W', '1w', '1wk', '1M', '1mo', '3M', '6M', '12M', 'D', 'W', 'M')
              THEN ${this.rollingDailyPlusRetentionMs}
            ELSE ${this.rollingIntradayRetentionMs}
          END;`
        : '';

      // Deduplicate within batch keeping freshest/complete bar per bucket, then upsert without overwriting newer DB rows
      await conn.run(`
        INSERT INTO candles
        SELECT
          instrument_id, symbol, provider, product_type, timeframe, open_time_ms,
          open, high, low, close, volume, buy_volume, sell_volume, trade_count,
          is_complete, source, updated_at_ms
        FROM (
          SELECT *,
            ROW_NUMBER() OVER (
              PARTITION BY instrument_id, timeframe, open_time_ms
              ORDER BY is_complete DESC, updated_at_ms DESC
            ) AS rn
          FROM stage_candles
        )
        WHERE rn = 1
        ON CONFLICT (instrument_id, timeframe, open_time_ms) DO UPDATE SET
          symbol = excluded.symbol,
          provider = excluded.provider,
          product_type = excluded.product_type,
          open = excluded.open,
          high = excluded.high,
          low = excluded.low,
          close = excluded.close,
          volume = excluded.volume,
          buy_volume = excluded.buy_volume,
          sell_volume = excluded.sell_volume,
          trade_count = excluded.trade_count,
          is_complete = excluded.is_complete,
          source = excluded.source,
          updated_at_ms = excluded.updated_at_ms
        WHERE (excluded.is_complete OR NOT candles.is_complete)
          AND (
            excluded.updated_at_ms >= candles.updated_at_ms
            OR (excluded.is_complete AND NOT candles.is_complete)
          );
        ${pruneSql}
        DELETE FROM stage_candles;
      `);

      // Commit bounds cache only after SQL upsert/prune succeeds
      for (const [bKey, bounds] of nextCandleBounds.entries()) {
        this.candleBoundsCache.set(bKey, bounds);
      }

      return candles.length;
    });
  }

  public async queryCandles(filter: CandleQueryFilter): Promise<StoredCandle[]> {
    const cleanInst = filter.instrumentId.trim().toUpperCase();
    const cleanTf = filter.timeframe.trim();
    const rawLimit = typeof filter.limit === 'number' && Number.isFinite(filter.limit) ? Math.floor(filter.limit) : 500;
    const limit = Math.max(1, Math.min(50_000, rawLimit));

    return this.withLock(async (conn) => {
      const globSql = this.getCandleParquetGlobSql(cleanInst, cleanTf);
      const instLit = escapeSqlLiteral(cleanInst);
      const tfLit = escapeSqlLiteral(cleanTf);

      const timePredicates: string[] = [];
      if (typeof filter.startTimeMs === 'number' && Number.isFinite(filter.startTimeMs) && filter.startTimeMs > 0) {
        timePredicates.push(`open_time_ms >= ${Math.trunc(filter.startTimeMs)}`);
      }
      if (typeof filter.endTimeMs === 'number' && Number.isFinite(filter.endTimeMs) && filter.endTimeMs > 0) {
        timePredicates.push(`open_time_ms <= ${Math.trunc(filter.endTimeMs)}`);
      }
      const timeWhere = timePredicates.length > 0 ? `AND ${timePredicates.join(' AND ')}` : '';

      const baseSelect = `
        SELECT
          instrument_id, symbol, provider, product_type, timeframe, open_time_ms,
          open, high, low, close, volume, buy_volume, sell_volume, trade_count,
          is_complete, source, updated_at_ms
        FROM candles
        WHERE instrument_id = '${instLit}' AND timeframe = '${tfLit}' ${timeWhere}
      `;

      let sourceSql = baseSelect;
      if (globSql) {
        sourceSql = `
          SELECT
            instrument_id, symbol, provider, product_type, timeframe, open_time_ms,
            open, high, low, close, volume, buy_volume, sell_volume, trade_count,
            is_complete, source, updated_at_ms
          FROM (
            SELECT *,
              ROW_NUMBER() OVER (
                PARTITION BY open_time_ms
                ORDER BY is_complete DESC, updated_at_ms DESC
              ) AS rn
            FROM (
              ${baseSelect}
              UNION ALL BY NAME
              SELECT
                instrument_id, symbol, provider, product_type, timeframe, open_time_ms,
                open, high, low, close, volume, buy_volume, sell_volume, trade_count,
                is_complete, source, updated_at_ms
              FROM read_parquet(${globSql})
              WHERE instrument_id = '${instLit}' AND timeframe = '${tfLit}' ${timeWhere}
            )
          )
          WHERE rn = 1
        `;
      }

      const sql = `
        SELECT * FROM (
          ${sourceSql}
          ORDER BY open_time_ms DESC
          LIMIT ${limit}
        )
        ORDER BY open_time_ms ASC;
      `;

      const reader = await conn.runAndReadAll(sql);
      return reader.getRowObjects().map((r) => ({
        instrumentId: String(r.instrument_id),
        symbol: String(r.symbol),
        provider: String(r.provider),
        productType: String(r.product_type),
        timeframe: String(r.timeframe),
        openTimeMs: Number(r.open_time_ms),
        open: Number(r.open),
        high: Number(r.high),
        low: Number(r.low),
        close: Number(r.close),
        volume: Number(r.volume),
        buyVolume: Number(r.buy_volume ?? 0),
        sellVolume: Number(r.sell_volume ?? 0),
        tradeCount: Number(r.trade_count ?? 0),
        isComplete: Boolean(r.is_complete),
        source: String(r.source),
        updatedAtMs: Number(r.updated_at_ms),
      }));
    });
  }

  private async resampleFromBaseTimeframe(
    sourceTf: '1m' | '1h',
    sourceStepMs: number,
    filter: CandleQueryFilter & { tzOffsetMs?: number },
    bucketMs: number,
  ): Promise<StoredCandle[]> {
    const cleanInst = filter.instrumentId.trim().toUpperCase();
    const rawLimit = typeof filter.limit === 'number' && Number.isFinite(filter.limit) ? Math.floor(filter.limit) : 500;
    const limit = Math.max(1, Math.min(50_000, rawLimit));
    const instLit = escapeSqlLiteral(cleanInst);
    const targetTfLit = escapeSqlLiteral(filter.timeframe.trim());
    const hasStart = typeof filter.startTimeMs === 'number' && Number.isFinite(filter.startTimeMs) && filter.startTimeMs > 0;
    const hasEnd = typeof filter.endTimeMs === 'number' && Number.isFinite(filter.endTimeMs) && filter.endTimeMs > 0;
    const nowMs = Date.now();
    const session = resolveResampleSessionConfig(
      cleanInst,
      filter.symbol,
      bucketMs,
      sourceStepMs,
      nowMs,
      filter.tzOffsetMs,
    );

    const innerStartMs = hasStart
      ? Math.max(0, session.alignStartMs(Math.trunc(filter.startTimeMs!)) - session.boundaryPadMs)
      : undefined;
    const innerEndMs = hasEnd
      ? session.alignStartMs(Math.trunc(filter.endTimeMs!)) + bucketMs - 1 + session.boundaryPadMs
      : undefined;

    return this.withLock(async (conn) => {
      const globSql = this.getCandleParquetGlobSql(cleanInst, sourceTf);
      const innerPredicates: string[] = [`instrument_id = '${instLit}'`, `timeframe = '${sourceTf}'`];
      if (innerStartMs !== undefined) {
        innerPredicates.push(`open_time_ms >= ${innerStartMs}`);
      }
      if (innerEndMs !== undefined) {
        innerPredicates.push(`open_time_ms <= ${innerEndMs}`);
      }
      const whereClause = innerPredicates.join(' AND ');

      let rawBaseSql = `SELECT * FROM candles WHERE ${whereClause}`;
      if (globSql) {
        rawBaseSql = `
          SELECT * EXCLUDE (rn) FROM (
            SELECT *, ROW_NUMBER() OVER (PARTITION BY open_time_ms ORDER BY is_complete DESC, updated_at_ms DESC) AS rn
            FROM (
              SELECT * FROM candles WHERE ${whereClause}
              UNION ALL BY NAME
              SELECT * FROM read_parquet(${globSql}) WHERE ${whereClause}
            )
          ) WHERE rn = 1
        `;
      }

      const outerPredicates: string[] = [];
      if (hasStart) {
        outerPredicates.push(`bucket_open_ms >= ${Math.trunc(filter.startTimeMs!)}`);
      }
      if (hasEnd) {
        outerPredicates.push(`bucket_open_ms <= ${Math.trunc(filter.endTimeMs!)}`);
      }
      const outerHaving = outerPredicates.length > 0 ? `HAVING ${outerPredicates.join(' AND ')}` : '';
      const isCompleteSql = session.buildIsCompleteSql();

      const sql = `
        WITH bucketed AS (
          SELECT *, (${session.bucketExprSql})::BIGINT AS bucket_open_ms
          FROM (${rawBaseSql})
        )
        SELECT * FROM (
          SELECT
            instrument_id,
            ANY_VALUE(symbol) AS symbol,
            ANY_VALUE(provider) AS provider,
            ANY_VALUE(product_type) AS product_type,
            '${targetTfLit}' AS timeframe,
            bucket_open_ms,
            arg_min(open, open_time_ms) AS open,
            MAX(high) AS high,
            MIN(low) AS low,
            arg_max(close, open_time_ms) AS close,
            SUM(volume) AS volume,
            SUM(buy_volume) AS buy_volume,
            SUM(sell_volume) AS sell_volume,
            SUM(trade_count)::BIGINT AS trade_count,
            ${isCompleteSql} AS is_complete,
            'duckdb_resampled' AS source,
            MAX(updated_at_ms) AS updated_at_ms
          FROM bucketed
          GROUP BY instrument_id, bucket_open_ms
          ${outerHaving}
          ORDER BY bucket_open_ms DESC
          LIMIT ${limit}
        )
        ORDER BY bucket_open_ms ASC;
      `;

      const reader = await conn.runAndReadAll(sql);
      return reader.getRowObjects().map((r) => ({
        instrumentId: String(r.instrument_id),
        symbol: String(r.symbol),
        provider: String(r.provider),
        productType: String(r.product_type),
        timeframe: String(r.timeframe),
        openTimeMs: Number(r.bucket_open_ms),
        open: Number(r.open),
        high: Number(r.high),
        low: Number(r.low),
        close: Number(r.close),
        volume: Number(r.volume),
        buyVolume: Number(r.buy_volume ?? 0),
        sellVolume: Number(r.sell_volume ?? 0),
        tradeCount: Number(r.trade_count ?? 0),
        isComplete: Boolean(r.is_complete),
        source: String(r.source),
        updatedAtMs: Number(r.updated_at_ms),
      }));
    });
  }

  /**
   * Vectorized DuckDB SQL timeframe resampling directly from `1m` bars
   * (e.g. instant `1m` -> `5m`, `15m`, `30m`, `1h`, `4h`, `1D` without storing duplicate series).
   */
  public async resampleCandlesFrom1m(filter: CandleQueryFilter & { tzOffsetMs?: number }): Promise<StoredCandle[]> {
    const tf = filter.timeframe.trim();
    const parsed = parseCanonicalTimeframe(
      tf === '1d' ? '1D' : tf === '3d' ? '3D' : tf === '1w' ? '1W' : tf,
    );
    // Restrict integer-modulus 1m SQL resampling strictly to exact minute multiples <= 1D
    // (excludes ticks 'T', non-multiple seconds, Thursday-drifting weeks 'W', and 30d-drifting months 'M')
    if (
      parsed &&
      (parsed.unit === 'T' ||
        parsed.unit === 'W' ||
        parsed.unit === 'M' ||
        (parsed.unit === 's' && parsed.durationMs % 60_000 !== 0) ||
        (parsed.unit === 'D' && parsed.count > 1))
    ) {
      return [];
    }
    const bucketMs = TIMEFRAME_BUCKET_MS[tf] ?? (tf !== '1m' ? getTimeframeDurationMs(tf) : 60_000);
    if (!bucketMs || bucketMs <= 60_000 || bucketMs > 86_400_000 || bucketMs % 60_000 !== 0) {
      return [];
    }

    return this.resampleFromBaseTimeframe('1m', 60_000, filter, bucketMs);
  }

  /**
   * Vectorized DuckDB resampling from locally stored `1h` bars for multi-hour timeframes
   * (`2h`..`23h`, e.g. `2h`, `4h`, `6h`, `8h`, `12h`, `23h`) so a 2-year `1h` archive serves
   * all higher intraday timeframes in <5ms with exact NY-rollover / UTC daily-reset alignment.
   */
  public async resampleCandlesFrom1h(filter: CandleQueryFilter & { tzOffsetMs?: number }): Promise<StoredCandle[]> {
    const tf = filter.timeframe.trim();
    const bucketMs = TIMEFRAME_BUCKET_MS[tf] ?? getTimeframeDurationMs(tf);
    if (!bucketMs || bucketMs <= 3_600_000 || bucketMs >= 86_400_000 || bucketMs % 3_600_000 !== 0) {
      return [];
    }

    return this.resampleFromBaseTimeframe('1h', 3_600_000, filter, bucketMs);
  }

  // ---------------------------------------------------------------------------
  // 2. Time & Sales Tape: C++ Appender Batch Ingestion & Filtered Queries
  // ---------------------------------------------------------------------------

  public async insertTimeSalesBatch(ticks: readonly TimeSalesTick[]): Promise<number> {
    if (ticks.length === 0) return 0;

    return this.withLock(async (conn) => {
      await conn.run(`
        CREATE TEMP TABLE IF NOT EXISTS stage_time_sales (
          trade_id VARCHAR,
          instrument_id VARCHAR,
          symbol VARCHAR,
          provider VARCHAR,
          timestamp_ms BIGINT,
          price DOUBLE,
          qty DOUBLE,
          quote_value DOUBLE,
          side VARCHAR,
          is_buyer_maker BOOLEAN
        );
        DELETE FROM stage_time_sales;
      `);

      const touchedTickInsts = new Map<string, { minMs: number; maxMs: number }>();
      const appender = await conn.createAppender('stage_time_sales');
      try {
        for (const t of ticks) {
          const cleanInst = t.instrumentId.trim().toUpperCase();
          const tsMs = Math.trunc(safeFinite(t.timestampMs));
          appender.appendVarchar(t.tradeId);
          appender.appendVarchar(cleanInst);
          appender.appendVarchar(t.symbol.trim().toUpperCase());
          appender.appendVarchar(t.provider || 'LOCAL');
          appender.appendBigInt(BigInt(tsMs));
          appender.appendDouble(safeFinite(t.price));
          appender.appendDouble(safeFinite(t.qty));
          appender.appendDouble(safeFinite(t.quoteValue, safeFinite(t.price) * safeFinite(t.qty)));
          appender.appendVarchar(t.side);
          appender.appendBoolean(Boolean(t.isBuyerMaker));
          appender.endRow();

          const prev = touchedTickInsts.get(cleanInst);
          if (!prev) {
            touchedTickInsts.set(cleanInst, { minMs: tsMs, maxMs: tsMs });
          } else {
            if (tsMs < prev.minMs) prev.minMs = tsMs;
            if (tsMs > prev.maxMs) prev.maxMs = tsMs;
          }
        }
        appender.flushSync();
      } finally {
        appender.closeSync();
      }

      let needsTickPrune = false;
      const nextBounds = new Map<string, { minMs: number; maxMs: number }>();
      for (const [instKey, batch] of touchedTickInsts.entries()) {
        const cached = this.tickBoundsCache.get(instKey);
        if (!cached) {
          needsTickPrune = true;
          nextBounds.set(instKey, {
            minMs: Math.max(batch.minMs, batch.maxMs - this.rollingTickRetentionMs + 1),
            maxMs: batch.maxMs,
          });
        } else {
          const mergedMin = Math.min(cached.minMs, batch.minMs);
          const mergedMax = Math.max(cached.maxMs, batch.maxMs);
          if (mergedMax - mergedMin >= this.rollingTickRetentionMs) {
            needsTickPrune = true;
            nextBounds.set(instKey, {
              minMs: Math.max(mergedMin, mergedMax - this.rollingTickRetentionMs + 1),
              maxMs: mergedMax,
            });
          } else {
            nextBounds.set(instKey, { minMs: mergedMin, maxMs: mergedMax });
          }
        }
      }

      let archivedAny = false;
      try {
        await conn.run(`
          INSERT OR IGNORE INTO time_sales
          SELECT * FROM stage_time_sales;
        `);

        if (needsTickPrune) {
          // Archive expiring hot ticks to daily UTC ZSTD Parquet BEFORE pruning from hot DuckDB
          // (using naive UTC `epoch_ms(timestamp_ms)` so non-UTC OS timezones never shift day keys!)
          const expiringGroups = (
            await conn.runAndReadAll(`
              SELECT
                t.instrument_id,
                strftime(epoch_ms(t.timestamp_ms), '%Y-%m-%d') AS utc_day,
                MAX(bounds.cutoff_ms) AS cutoff_ms
              FROM time_sales t
              INNER JOIN (
                SELECT
                  t2.instrument_id,
                  MAX(t2.timestamp_ms) - ${this.rollingTickRetentionMs} AS cutoff_ms
                FROM time_sales t2
                INNER JOIN (SELECT DISTINCT instrument_id FROM stage_time_sales) s
                  ON t2.instrument_id = s.instrument_id
                GROUP BY t2.instrument_id
              ) bounds
                ON t.instrument_id = bounds.instrument_id
              WHERE t.timestamp_ms <= bounds.cutoff_ms
              GROUP BY t.instrument_id, utc_day;
            `)
          ).getRowObjects();

          if (expiringGroups.length > 0) {
            const stamp = `${Date.now()}`;
            for (const g of expiringGroups) {
              const inst = String(g.instrument_id);
              const utcDay = String(g.utc_day);
              const cutoffMs = Math.trunc(Number(g.cutoff_ms));
              if (!inst || !/^\d{4}-\d{2}-\d{2}$/.test(utcDay) || !Number.isFinite(cutoffMs)) {
                continue;
              }
              const targetDir = path.join(this.parquetRootDir, 'time_sales', sanitizePathSegment(inst));
              fs.mkdirSync(targetDir, { recursive: true });
              const outFile = path.join(targetDir, `day-${utcDay}-${stamp}-${++this.parquetSeq}.parquet`);
              const instLit = escapeSqlLiteral(inst);
              const groupWhere = `instrument_id = '${instLit}' AND timestamp_ms <= ${cutoffMs} AND strftime(epoch_ms(timestamp_ms), '%Y-%m-%d') = '${utcDay}'`;
              await this.atomicCopyToParquet(
                conn,
                `SELECT * FROM time_sales WHERE ${groupWhere} ORDER BY timestamp_ms ASC`,
                outFile,
              );
              archivedAny = true;
              // Delete ONLY this archived group immediately after COPY succeeds (never deletes unarchived rows)
              await conn.run(`DELETE FROM time_sales WHERE ${groupWhere};`);
            }
          }
        }

        // Advance tickBoundsCache only after INSERT and any archive/prune succeed
        for (const [instKey, bounds] of nextBounds.entries()) {
          this.tickBoundsCache.set(instKey, bounds);
        }
      } finally {
        if (archivedAny) {
          this.cachedDiskUsage = null;
          this.parquetGlobCache.clear();
        }
        try {
          await conn.run(`DELETE FROM stage_time_sales;`);
        } catch {
          // Best-effort staging cleanup
        }
      }

      return ticks.length;
    });
  }

  public async queryTimeSales(filter: TimeSalesQueryFilter): Promise<TimeSalesTick[]> {
    const cleanInst = filter.instrumentId.trim().toUpperCase();
    const rawLimit = typeof filter.limit === 'number' && Number.isFinite(filter.limit) ? Math.floor(filter.limit) : 200;
    const limit = Math.max(1, Math.min(100_000, rawLimit));

    return this.withLock(async (conn) => {
      const instLit = escapeSqlLiteral(cleanInst);
      const clauses: string[] = [`instrument_id = '${instLit}'`];
      if (typeof filter.startTimeMs === 'number' && Number.isFinite(filter.startTimeMs) && filter.startTimeMs > 0) {
        clauses.push(`timestamp_ms >= ${Math.trunc(filter.startTimeMs)}`);
      }
      if (typeof filter.endTimeMs === 'number' && Number.isFinite(filter.endTimeMs) && filter.endTimeMs > 0) {
        clauses.push(`timestamp_ms <= ${Math.trunc(filter.endTimeMs)}`);
      }
      if (filter.side === 'BUY' || filter.side === 'SELL') {
        clauses.push(`side = '${filter.side}'`);
      }
      if (typeof filter.minQty === 'number' && Number.isFinite(filter.minQty) && filter.minQty > 0) {
        clauses.push(`qty >= ${Number(filter.minQty)}`);
      }
      if (typeof filter.minQuoteValue === 'number' && Number.isFinite(filter.minQuoteValue) && filter.minQuoteValue > 0) {
        clauses.push(`quote_value >= ${Number(filter.minQuoteValue)}`);
      }
      const whereSql = clauses.join(' AND ');

      const parquetDir = path.join(this.parquetRootDir, 'time_sales', sanitizePathSegment(cleanInst));
      const pqInfo = listParquetFilesRecursive(parquetDir);
      const matchedParquetFiles =
        pqInfo.count > 0
          ? selectDatePrunedParquetFiles(pqInfo.files, filter.startTimeMs, filter.endTimeMs)
          : [];

      let sourceSql = `SELECT * FROM time_sales WHERE ${whereSql}`;
      if (matchedParquetFiles.length > 0) {
        const parquetReadExpr =
          matchedParquetFiles.length === pqInfo.count
            ? `read_parquet('${toDuckSqlPath(path.join(parquetDir, '*.parquet'))}', union_by_name=true)`
            : `read_parquet([${matchedParquetFiles.map((fp) => `'${toDuckSqlPath(fp)}'`).join(', ')}], union_by_name=true)`;
        sourceSql = `
          SELECT * FROM (
            SELECT * FROM time_sales WHERE ${whereSql}
            UNION ALL BY NAME
            SELECT * FROM ${parquetReadExpr} WHERE ${whereSql}
          )
          QUALIFY ROW_NUMBER() OVER (
            PARTITION BY instrument_id, timestamp_ms, trade_id
            ORDER BY timestamp_ms DESC
          ) = 1
        `;
      }

      const reader = await conn.runAndReadAll(`
        ${sourceSql}
        ORDER BY timestamp_ms DESC
        LIMIT ${limit};
      `);

      return reader.getRowObjects().map((r) => ({
        tradeId: String(r.trade_id),
        instrumentId: String(r.instrument_id),
        symbol: String(r.symbol),
        provider: String(r.provider),
        timestampMs: Number(r.timestamp_ms),
        price: Number(r.price),
        qty: Number(r.qty),
        quoteValue: Number(r.quote_value),
        side: r.side as 'BUY' | 'SELL',
        isBuyerMaker: Boolean(r.is_buyer_maker),
      }));
    });
  }

  // ---------------------------------------------------------------------------
  // 2b. Historical L2 Depth Snapshots
  // ---------------------------------------------------------------------------

  public async insertDepthSnapshotsBatch(snapshots: readonly StoredDepthSnapshot[]): Promise<number> {
    if (snapshots.length === 0) return 0;
    return this.withLock(async (conn) => {
      await conn.run(`
        CREATE TEMP TABLE IF NOT EXISTS stage_order_book_snapshots (
          instrument_id VARCHAR, symbol VARCHAR, provider VARCHAR, product_type VARCHAR,
          timestamp_ms BIGINT, sequence_id BIGINT, tick_size DOUBLE, best_bid DOUBLE,
          best_ask DOUBLE, bids_json VARCHAR, asks_json VARCHAR,
          depth_capability VARCHAR, window_min_bid_idx BIGINT, window_max_ask_idx BIGINT
        );
        DELETE FROM stage_order_book_snapshots;
      `);
      const appender = await conn.createAppender('stage_order_book_snapshots');
      try {
        for (const snapshot of snapshots) {
          appender.appendVarchar(snapshot.instrumentId.trim().toUpperCase());
          appender.appendVarchar(snapshot.symbol.trim().toUpperCase());
          appender.appendVarchar(snapshot.provider.trim().toUpperCase() || 'UNKNOWN');
          appender.appendVarchar(snapshot.productType.trim().toUpperCase() || 'UNKNOWN');
          appender.appendBigInt(BigInt(Math.trunc(safeFinite(snapshot.timestampMs))));
          const safeSeq =
            snapshot.sequence !== null && Number.isFinite(snapshot.sequence)
              ? Math.trunc(snapshot.sequence)
              : -1;
          appender.appendBigInt(BigInt(safeSeq));
          appender.appendDouble(Math.max(0, safeFinite(snapshot.tickSize)));
          if (snapshot.bestBid === null || !Number.isFinite(snapshot.bestBid)) appender.appendNull();
          else appender.appendDouble(snapshot.bestBid);
          if (snapshot.bestAsk === null || !Number.isFinite(snapshot.bestAsk)) appender.appendNull();
          else appender.appendDouble(snapshot.bestAsk);
          appender.appendVarchar(JSON.stringify(snapshot.bids.slice(0, 200)));
          appender.appendVarchar(JSON.stringify(snapshot.asks.slice(0, 200)));
          if (snapshot.depthCapability) appender.appendVarchar(snapshot.depthCapability);
          else appender.appendNull();
          if (typeof snapshot.windowMinBidIdx === 'number' && Number.isFinite(snapshot.windowMinBidIdx) && snapshot.windowMinBidIdx > 0) {
            appender.appendBigInt(BigInt(Math.trunc(snapshot.windowMinBidIdx)));
          } else {
            appender.appendNull();
          }
          if (typeof snapshot.windowMaxAskIdx === 'number' && Number.isFinite(snapshot.windowMaxAskIdx) && snapshot.windowMaxAskIdx > 0) {
            appender.appendBigInt(BigInt(Math.trunc(snapshot.windowMaxAskIdx)));
          } else {
            appender.appendNull();
          }
          appender.endRow();
        }
        appender.flushSync();
      } finally {
        appender.closeSync();
      }
      await conn.run(`
        INSERT OR IGNORE INTO order_book_snapshots (
          instrument_id, symbol, provider, product_type, timestamp_ms, sequence_id,
          tick_size, best_bid, best_ask, bids_json, asks_json,
          depth_capability, window_min_bid_idx, window_max_ask_idx
        )
        SELECT
          instrument_id, symbol, provider, product_type, timestamp_ms, sequence_id,
          tick_size, best_bid, best_ask, bids_json, asks_json,
          depth_capability, window_min_bid_idx, window_max_ask_idx
        FROM stage_order_book_snapshots;
      `);
      await conn.run(`DELETE FROM stage_order_book_snapshots;`);

      // Keep the local heatmap cache bounded. A full historical archive can be added separately;
      // the rolling window is intentionally local and queryable without Parquet scans.
      const now = Date.now();
      if (now - this.lastDepthPrunedAtMs >= 10 * 60_000) {
        await conn.run(`DELETE FROM order_book_snapshots WHERE timestamp_ms < ${now - 7 * 86_400_000};`);
        this.lastDepthPrunedAtMs = now;
      }
      this.cachedDiskUsage = null;
      return snapshots.length;
    });
  }

  public async queryDepthSnapshots(filter: DepthSnapshotQueryFilter): Promise<StoredDepthSnapshot[]> {
    const instrumentId = filter.instrumentId.trim().toUpperCase();
    const rawLimit = typeof filter.limit === 'number' && Number.isFinite(filter.limit) ? Math.floor(filter.limit) : 2_000;
    const limit = Math.max(1, Math.min(20_000, rawLimit));
    if (!instrumentId) return [];
    const effectiveEndMs =
      typeof filter.endTimeMs === 'number' && Number.isFinite(filter.endTimeMs) &&
      typeof filter.replayCursorMs === 'number' && Number.isFinite(filter.replayCursorMs)
        ? Math.min(filter.endTimeMs, filter.replayCursorMs)
        : typeof filter.replayCursorMs === 'number' && Number.isFinite(filter.replayCursorMs)
          ? filter.replayCursorMs
          : typeof filter.endTimeMs === 'number' && Number.isFinite(filter.endTimeMs)
            ? filter.endTimeMs
            : undefined;
    return this.withLock(async (conn) => {
      const clauses = [`instrument_id = '${escapeSqlLiteral(instrumentId)}'`];
      if (typeof filter.startTimeMs === 'number' && Number.isFinite(filter.startTimeMs)) {
        clauses.push(`timestamp_ms >= ${Math.trunc(filter.startTimeMs)}`);
      }
      if (effectiveEndMs !== undefined) {
        clauses.push(`timestamp_ms <= ${Math.trunc(effectiveEndMs)}`);
      }
      const sampleMs =
        typeof filter.sampleIntervalMs === 'number' &&
        Number.isFinite(filter.sampleIntervalMs) &&
        filter.sampleIntervalMs >= 1_000
          ? Math.min(3_600_000, Math.trunc(filter.sampleIntervalMs))
          : 0;
      const qualifyClause =
        sampleMs > 0
          ? `QUALIFY ROW_NUMBER() OVER (PARTITION BY CAST(FLOOR(timestamp_ms / ${sampleMs}) AS BIGINT) ORDER BY timestamp_ms DESC, sequence_id DESC) = 1`
          : '';
      const rows = (await conn.runAndReadAll(`
        SELECT instrument_id, symbol, provider, product_type, timestamp_ms, sequence_id,
          tick_size, best_bid, best_ask, bids_json, asks_json,
          depth_capability, window_min_bid_idx, window_max_ask_idx
        FROM order_book_snapshots WHERE ${clauses.join(' AND ')}
        ${qualifyClause}
        ORDER BY timestamp_ms DESC, sequence_id DESC LIMIT ${limit};
      `)).getRowObjects();
      const parseLevels = (value: unknown): Array<{ price: number; quantity: number; orderCount?: number }> => {
        try {
          const raw: unknown = JSON.parse(String(value ?? '[]'));
          if (!Array.isArray(raw)) return [];
          return raw.flatMap((entry) => {
            if (!entry || typeof entry !== 'object') return [];
            const level = entry as Record<string, unknown>;
            const price = Number(level.price);
            const quantity = Number(level.quantity);
            if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(quantity) || quantity <= 0) {
              return [];
            }
            const ord = Number(level.orderCount);
            return Number.isFinite(ord) && ord >= 0
              ? [{ price, quantity, orderCount: Math.trunc(ord) }]
              : [{ price, quantity }];
          });
        } catch {
          return [];
        }
      };
      return rows.map((row) => {
        const capRaw = row.depth_capability !== null && row.depth_capability !== undefined
          ? String(row.depth_capability)
          : '';
        const depthCapability: StoredDepthSnapshot['depthCapability'] =
          capRaw === 'FULL_1000' || capRaw === 'TBT_50' || capRaw === 'SHALLOW_5'
            ? capRaw
            : undefined;
        const winMin =
          row.window_min_bid_idx !== null && row.window_min_bid_idx !== undefined && Number(row.window_min_bid_idx) > 0
            ? Number(row.window_min_bid_idx)
            : undefined;
        const winMax =
          row.window_max_ask_idx !== null && row.window_max_ask_idx !== undefined && Number(row.window_max_ask_idx) > 0
            ? Number(row.window_max_ask_idx)
            : undefined;
        return {
          instrumentId: String(row.instrument_id),
          symbol: String(row.symbol),
          provider: String(row.provider),
          productType: String(row.product_type),
          timestampMs: Number(row.timestamp_ms),
          sequence: Number(row.sequence_id) < 0 ? null : Number(row.sequence_id),
          tickSize: Number(row.tick_size),
          bestBid: row.best_bid === null ? null : Number(row.best_bid),
          bestAsk: row.best_ask === null ? null : Number(row.best_ask),
          bids: parseLevels(row.bids_json),
          asks: parseLevels(row.asks_json),
          ...(depthCapability ? { depthCapability } : {}),
          ...(winMin !== undefined ? { windowMinBidIdx: winMin } : {}),
          ...(winMax !== undefined ? { windowMaxAskIdx: winMax } : {}),
        };
      }).reverse();
    });
  }

  // ---------------------------------------------------------------------------
  // 3. Large Orders (Whale Prints / Icebergs / Walls)
  // ---------------------------------------------------------------------------

  public async insertLargeOrdersBatch(events: readonly LargeOrderEvent[]): Promise<number> {
    if (events.length === 0) return 0;

    return this.withLock(async (conn) => {
      await conn.run(`
        CREATE TEMP TABLE IF NOT EXISTS stage_large_orders (
          event_id VARCHAR,
          instrument_id VARCHAR,
          symbol VARCHAR,
          provider VARCHAR,
          timestamp_ms BIGINT,
          price DOUBLE,
          qty DOUBLE,
          notional_value DOUBLE,
          side VARCHAR,
          event_type VARCHAR,
          threshold_used DOUBLE
        );
        DELETE FROM stage_large_orders;
      `);

      const touchedLargeInsts = new Map<string, { minMs: number; maxMs: number }>();
      const appender = await conn.createAppender('stage_large_orders');
      try {
        for (const ev of events) {
          const cleanInst = ev.instrumentId.trim().toUpperCase();
          const tsMs = Math.trunc(safeFinite(ev.timestampMs));
          appender.appendVarchar(ev.eventId);
          appender.appendVarchar(cleanInst);
          appender.appendVarchar(ev.symbol.trim().toUpperCase());
          appender.appendVarchar(ev.provider || 'LOCAL');
          appender.appendBigInt(BigInt(tsMs));
          appender.appendDouble(safeFinite(ev.price));
          appender.appendDouble(safeFinite(ev.qty));
          appender.appendDouble(safeFinite(ev.notionalValue));
          appender.appendVarchar(ev.side);
          appender.appendVarchar(ev.eventType);
          appender.appendDouble(safeFinite(ev.thresholdUsed));
          appender.endRow();

          const prev = touchedLargeInsts.get(cleanInst);
          if (!prev) {
            touchedLargeInsts.set(cleanInst, { minMs: tsMs, maxMs: tsMs });
          } else {
            if (tsMs < prev.minMs) prev.minMs = tsMs;
            if (tsMs > prev.maxMs) prev.maxMs = tsMs;
          }
        }
        appender.flushSync();
      } finally {
        appender.closeSync();
      }

      let needsLargePrune = false;
      const nextLargeBounds = new Map<string, { minMs: number; maxMs: number }>();
      for (const [instKey, batch] of touchedLargeInsts.entries()) {
        const cached = this.largeOrderBoundsCache.get(instKey);
        if (!cached) {
          needsLargePrune = true;
          nextLargeBounds.set(instKey, {
            minMs: Math.max(batch.minMs, batch.maxMs - this.rollingTickRetentionMs + 1),
            maxMs: batch.maxMs,
          });
        } else {
          const mergedMin = Math.min(cached.minMs, batch.minMs);
          const mergedMax = Math.max(cached.maxMs, batch.maxMs);
          if (mergedMax - mergedMin >= this.rollingTickRetentionMs) {
            needsLargePrune = true;
            nextLargeBounds.set(instKey, {
              minMs: Math.max(mergedMin, mergedMax - this.rollingTickRetentionMs + 1),
              maxMs: mergedMax,
            });
          } else {
            nextLargeBounds.set(instKey, { minMs: mergedMin, maxMs: mergedMax });
          }
        }
      }

      const largePruneSql = needsLargePrune
        ? `
        DELETE FROM large_orders
        USING (
          SELECT
            l.instrument_id,
            MAX(l.timestamp_ms) AS max_ts_ms
          FROM large_orders l
          INNER JOIN (SELECT DISTINCT instrument_id FROM stage_large_orders) s
            ON l.instrument_id = s.instrument_id
          GROUP BY l.instrument_id
        ) bounds
        WHERE large_orders.instrument_id = bounds.instrument_id
          AND large_orders.timestamp_ms <= bounds.max_ts_ms - ${this.rollingTickRetentionMs};`
        : '';

      // Deduplicate stage_large_orders by event_id so intra-batch duplicates never trigger DuckDB ON CONFLICT errors
      await conn.run(`
        INSERT OR REPLACE INTO large_orders
        SELECT
          event_id, instrument_id, symbol, provider, timestamp_ms,
          price, qty, notional_value, side, event_type, threshold_used
        FROM (
          SELECT *,
            ROW_NUMBER() OVER (PARTITION BY event_id ORDER BY timestamp_ms DESC) AS rn
          FROM stage_large_orders
        )
        WHERE rn = 1;
        ${largePruneSql}
        DELETE FROM stage_large_orders;
      `);

      for (const [instKey, bounds] of nextLargeBounds.entries()) {
        this.largeOrderBoundsCache.set(instKey, bounds);
      }

      return events.length;
    });
  }

  public async queryLargeOrders(filter?: LargeOrderQueryFilter): Promise<LargeOrderEvent[]> {
    const rawLimit =
      typeof filter?.limit === 'number' && Number.isFinite(filter.limit)
        ? Math.floor(filter.limit)
        : 200;
    const limit = Math.max(1, Math.min(10_000, rawLimit));

    return this.withLock(async (conn) => {
      const clauses: string[] = ['1=1'];
      if (filter?.instrumentId) {
        clauses.push(`instrument_id = '${escapeSqlLiteral(filter.instrumentId.trim().toUpperCase())}'`);
      }
      if (typeof filter?.startTimeMs === 'number' && Number.isFinite(filter.startTimeMs) && filter.startTimeMs > 0) {
        clauses.push(`timestamp_ms >= ${Math.trunc(filter.startTimeMs)}`);
      }
      if (typeof filter?.endTimeMs === 'number' && Number.isFinite(filter.endTimeMs) && filter.endTimeMs > 0) {
        clauses.push(`timestamp_ms <= ${Math.trunc(filter.endTimeMs)}`);
      }
      if (filter?.side === 'BUY' || filter?.side === 'SELL') {
        clauses.push(`side = '${filter.side}'`);
      }
      if (
        typeof filter?.minNotionalValue === 'number' &&
        Number.isFinite(filter.minNotionalValue) &&
        filter.minNotionalValue > 0
      ) {
        clauses.push(`notional_value >= ${Number(filter.minNotionalValue)}`);
      }
      if (filter?.eventType) {
        clauses.push(`event_type = '${escapeSqlLiteral(filter.eventType)}'`);
      }
      const whereSql = clauses.join(' AND ');

      const parquetDir = path.join(this.parquetRootDir, 'large_orders');
      const pqInfo = listParquetFilesRecursive(parquetDir);

      let sourceSql = `SELECT * FROM large_orders WHERE ${whereSql}`;
      if (pqInfo.count > 0) {
        const globPattern = toDuckSqlPath(path.join(parquetDir, '*.parquet'));
        sourceSql = `
          SELECT * EXCLUDE (rn) FROM (
            SELECT *, ROW_NUMBER() OVER (PARTITION BY event_id ORDER BY timestamp_ms DESC) AS rn
            FROM (
              SELECT * FROM large_orders WHERE ${whereSql}
              UNION ALL BY NAME
              SELECT * FROM read_parquet('${globPattern}') WHERE ${whereSql}
            )
          ) WHERE rn = 1
        `;
      }

      const reader = await conn.runAndReadAll(`
        ${sourceSql}
        ORDER BY timestamp_ms DESC
        LIMIT ${limit};
      `);

      return reader.getRowObjects().map((r) => ({
        eventId: String(r.event_id),
        instrumentId: String(r.instrument_id),
        symbol: String(r.symbol),
        provider: String(r.provider),
        timestampMs: Number(r.timestamp_ms),
        price: Number(r.price),
        qty: Number(r.qty),
        notionalValue: Number(r.notional_value),
        side: r.side as 'BUY' | 'SELL',
        eventType: r.event_type as LargeOrderEvent['eventType'],
        thresholdUsed: Number(r.threshold_used),
      }));
    });
  }

  // ---------------------------------------------------------------------------
  // 4. ZSTD Apache Parquet Archival & Storage Telemetry
  // ---------------------------------------------------------------------------

  /**
   * Spill/archive market data into ZSTD-compressed Apache Parquet files.
   * When `pruneBeforeMs` is specified, archived rows older than `pruneBeforeMs` are removed
   * from the hot DuckDB tables while remaining seamlessly queryable via `read_parquet(...)`.
   */
  public async archiveToParquet(options?: {
    pruneBeforeMs?: number;
  }): Promise<{ exportedFiles: string[]; prunedRows: number }> {
    const cutoffClause =
      typeof options?.pruneBeforeMs === 'number' && Number.isFinite(options.pruneBeforeMs) && options.pruneBeforeMs > 0
        ? Math.trunc(options.pruneBeforeMs)
        : null;

    return this.withLock(async (conn) => {
      const exportedFiles: string[] = [];
      let prunedRows = 0;
      const stamp = `${Date.now()}`;

      // 1. Archive Candles partitioned by (instrument_id, timeframe)
      const candleGroups = (
        await conn.runAndReadAll(
          cutoffClause !== null
            ? `SELECT DISTINCT instrument_id, timeframe FROM candles WHERE open_time_ms < ${cutoffClause}`
            : `SELECT DISTINCT instrument_id, timeframe FROM candles`,
        )
      ).getRowObjects();

      for (const g of candleGroups) {
        const inst = String(g.instrument_id);
        const tf = String(g.timeframe);
        const targetDir = path.join(
          this.parquetRootDir,
          'candles',
          sanitizePathSegment(inst),
          sanitizeTimeframeSegment(tf),
        );
        fs.mkdirSync(targetDir, { recursive: true });
        const outFile = path.join(targetDir, `part-${stamp}-${++this.parquetSeq}.parquet`);
        const cond =
          cutoffClause !== null
            ? `instrument_id = '${escapeSqlLiteral(inst)}' AND timeframe = '${escapeSqlLiteral(tf)}' AND open_time_ms < ${cutoffClause}`
            : `instrument_id = '${escapeSqlLiteral(inst)}' AND timeframe = '${escapeSqlLiteral(tf)}'`;

        await this.atomicCopyToParquet(
          conn,
          `SELECT * FROM candles WHERE ${cond} ORDER BY open_time_ms ASC`,
          outFile,
        );
        exportedFiles.push(outFile);

        if (cutoffClause !== null) {
          const cntRes = await conn.runAndReadAll(`SELECT COUNT(*) AS c FROM candles WHERE ${cond}`);
          prunedRows += Number(cntRes.getRowObjects()[0]?.c ?? 0);
          await conn.run(`DELETE FROM candles WHERE ${cond}`);
        }
      }

      // 2. Archive Time & Sales partitioned by (instrument_id, UTC YYYY-MM-DD) using naive UTC `epoch_ms`
      const tsGroups = (
        await conn.runAndReadAll(
          cutoffClause !== null
            ? `SELECT DISTINCT instrument_id, strftime(epoch_ms(timestamp_ms), '%Y-%m-%d') AS utc_day FROM time_sales WHERE timestamp_ms < ${cutoffClause}`
            : `SELECT DISTINCT instrument_id, strftime(epoch_ms(timestamp_ms), '%Y-%m-%d') AS utc_day FROM time_sales`,
        )
      ).getRowObjects();

      for (const g of tsGroups) {
        const inst = String(g.instrument_id);
        const utcDay = String(g.utc_day);
        if (!inst || !/^\d{4}-\d{2}-\d{2}$/.test(utcDay)) continue;
        const targetDir = path.join(this.parquetRootDir, 'time_sales', sanitizePathSegment(inst));
        fs.mkdirSync(targetDir, { recursive: true });
        const outFile =
          cutoffClause !== null
            ? path.join(targetDir, `day-${utcDay}-${stamp}-${++this.parquetSeq}.parquet`)
            : path.join(targetDir, `day-${utcDay}-snapshot.parquet`);
        const cond =
          cutoffClause !== null
            ? `instrument_id = '${escapeSqlLiteral(inst)}' AND timestamp_ms < ${cutoffClause} AND strftime(epoch_ms(timestamp_ms), '%Y-%m-%d') = '${utcDay}'`
            : `instrument_id = '${escapeSqlLiteral(inst)}' AND strftime(epoch_ms(timestamp_ms), '%Y-%m-%d') = '${utcDay}'`;

        await this.atomicCopyToParquet(
          conn,
          `SELECT * FROM time_sales WHERE ${cond} ORDER BY timestamp_ms ASC`,
          outFile,
        );
        exportedFiles.push(outFile);

        if (cutoffClause !== null) {
          const cntRes = await conn.runAndReadAll(`SELECT COUNT(*) AS c FROM time_sales WHERE ${cond}`);
          prunedRows += Number(cntRes.getRowObjects()[0]?.c ?? 0);
          await conn.run(`DELETE FROM time_sales WHERE ${cond}`);
        }
      }

      // 3. Archive Large Orders
      const loCond = cutoffClause !== null ? `timestamp_ms < ${cutoffClause}` : '1=1';
      const loCountRow = (await conn.runAndReadAll(`SELECT COUNT(*) AS c FROM large_orders WHERE ${loCond}`)).getRowObjects()[0];
      if (Number(loCountRow?.c ?? 0) > 0) {
        const targetDir = path.join(this.parquetRootDir, 'large_orders');
        fs.mkdirSync(targetDir, { recursive: true });
        const outFile = path.join(targetDir, `part-${stamp}-${++this.parquetSeq}.parquet`);
        await this.atomicCopyToParquet(
          conn,
          `SELECT * FROM large_orders WHERE ${loCond} ORDER BY timestamp_ms ASC`,
          outFile,
        );
        exportedFiles.push(outFile);

        if (cutoffClause !== null) {
          prunedRows += Number(loCountRow?.c ?? 0);
          await conn.run(`DELETE FROM large_orders WHERE ${loCond}`);
        }
      }

      // 4. Prune old pre-indexed Footprint Clusters beyond retention cutoff so DuckDB stays bounded
      if (cutoffClause !== null) {
        const fpCountRow = (
          await conn.runAndReadAll(`SELECT COUNT(*) AS c FROM footprint_clusters WHERE candle_open_ms < ${cutoffClause}`)
        ).getRowObjects()[0];
        const oldFpCount = Number(fpCountRow?.c ?? 0);
        if (oldFpCount > 0) {
          prunedRows += oldFpCount;
          await conn.run(`DELETE FROM footprint_clusters WHERE candle_open_ms < ${cutoffClause}`);
        }
      }

      this.cachedDiskUsage = null;
      this.parquetGlobCache.clear();
      return { exportedFiles, prunedRows };
    });
  }

  /**
   * One-time migration: purges all legacy Yahoo Finance Exness/Forex and FYERS public fallback candles
   * (plus matching Parquet archives) so charts immediately hydrate fresh Dukascopy Swiss ECN & FYERS v3 data.
   */
  public async purgeLegacyYahooExnessCandles(): Promise<{ deletedRows: number; deletedParquetFiles: number }> {
    if (!this.conn) return { deletedRows: 0, deletedParquetFiles: 0 };
    return this.withLock(async (conn) => {
      const whereClause = `
        ((provider = 'EXNESS_API' OR instrument_id LIKE 'EXNESS:%')
          AND source NOT IN ('dukascopy_ecn', 'exness_rest_gateway', 'exness_live_1s', 'binance_rest', 'cloudflare_48h_archive'))
        OR (provider = 'FYERS' AND source = 'fyers_public_rest')
      `;
      const countRow = (
        await conn.runAndReadAll(`SELECT COUNT(*) AS c FROM candles WHERE ${whereClause}`)
      ).getRowObjects()[0];
      const deletedRows = Number(countRow?.c ?? 0);
      if (deletedRows > 0) {
        await conn.run(`DELETE FROM candles WHERE ${whereClause}`);
        try {
          await conn.run('CHECKPOINT;');
        } catch {
          // Non-fatal
        }
      }

      // Also clear any archived candle Parquet files for EXNESS so old Yahoo bars never resurface
      let deletedParquetFiles = 0;
      const walkAndCleanParquet = (dir: string) => {
        if (!fs.existsSync(dir)) return;
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            walkAndCleanParquet(full);
          } else if (entry.name.endsWith('.parquet') && full.toUpperCase().includes('EXNESS')) {
            try {
              fs.unlinkSync(full);
              deletedParquetFiles += 1;
            } catch {
              // Ignore locked archive file
            }
          }
        }
      };
      walkAndCleanParquet(path.join(this.parquetRootDir, 'candles'));
      this.cachedDiskUsage = null;
      this.parquetGlobCache.clear();
      return { deletedRows, deletedParquetFiles };
    });
  }

  /**
   * One-time migration: removes fake Saturday/Sunday flat weekend candles persisted for non-crypto
   * Exness/Forex pairs (created by weekend Swissquote polls before NY-close weekend gating).
   * Uses explicit UTC conversion (`timezone('UTC', to_timestamp(...))`) so IST/local Windows clocks
   * never shift the weekday boundaries.
   */
  public async purgeCorruptForexWeekendCandles(): Promise<{ deletedRows: number }> {
    if (!this.conn) return { deletedRows: 0 };
    return this.withLock(async (conn) => {
      const utcExpr = `timezone('UTC', to_timestamp(open_time_ms / 1000.0))`;
      const whereClause = `
        (provider = 'EXNESS_API' OR instrument_id LIKE 'EXNESS:%')
        AND UPPER(symbol) NOT IN ('BTCUSD', 'ETHUSD', 'BTCUSDT', 'ETHUSDT')
        AND (
          (
            timeframe NOT IN ('1D', '1d', '1W', '1w', '1M')
            AND (
              EXTRACT(dow FROM ${utcExpr}) = 6
              OR (EXTRACT(dow FROM ${utcExpr}) = 0 AND EXTRACT(hour FROM ${utcExpr}) < 21)
              OR (
                EXTRACT(dow FROM ${utcExpr}) = 5
                AND EXTRACT(hour FROM ${utcExpr}) >= 22
                AND open = high AND high = low AND low = close AND volume <= 0
              )
            )
          )
          OR (
            timeframe IN ('1D', '1d')
            AND (
              EXTRACT(dow FROM ${utcExpr}) = 6
              OR (
                EXTRACT(dow FROM ${utcExpr}) = 0
                AND open = high AND high = low AND low = close AND volume <= 0
              )
            )
          )
        )
      `;
      const countRow = (
        await conn.runAndReadAll(`SELECT COUNT(*) AS c FROM candles WHERE ${whereClause}`)
      ).getRowObjects()[0];
      const deletedRows = Number(countRow?.c ?? 0);
      if (deletedRows > 0) {
        await conn.run(`DELETE FROM candles WHERE ${whereClause}`);
        try {
          await conn.run('CHECKPOINT;');
        } catch {
          // Non-fatal
        }
      }
      this.cachedDiskUsage = null;
      return { deletedRows };
    });
  }

  /**
   * One-time migration: purges corrupted off-grid non-Monday 1W bars (e.g. Thursday weekly rows),
   * unmerged Sunday/Saturday 1D Forex bars, and mixed Dukascopy rows on 24/7 Binance-backed
   * BTCUSD/ETHUSD series so Desktop charts render cleanly without artificial multi-day gaps.
   */
  public async purgeCorruptOffGridAndMixedCandles(): Promise<{ deletedRows: number }> {
    if (!this.conn) return { deletedRows: 0 };
    return this.withLock(async (conn) => {
      const utcExpr = `timezone('UTC', to_timestamp(open_time_ms / 1000.0))`;
      const whereClause = `
        (
          timeframe IN ('1W', '1w')
          AND EXTRACT(dow FROM ${utcExpr}) != 1
        )
        OR (
          (provider = 'EXNESS_API' OR instrument_id LIKE 'EXNESS:%')
          AND UPPER(symbol) NOT IN ('BTCUSD', 'ETHUSD', 'BTCUSDT', 'ETHUSDT')
          AND timeframe IN ('1D', '1d')
          AND EXTRACT(dow FROM ${utcExpr}) IN (0, 6)
        )
        OR (
          instrument_id IN ('EXNESS:FOREX:BTCUSD', 'EXNESS:FOREX:ETHUSD')
          AND source = 'dukascopy_ecn'
        )
      `;
      const countRow = (
        await conn.runAndReadAll(`SELECT COUNT(*) AS c FROM candles WHERE ${whereClause}`)
      ).getRowObjects()[0];
      const deletedRows = Number(countRow?.c ?? 0);
      if (deletedRows > 0) {
        await conn.run(`DELETE FROM candles WHERE ${whereClause}`);
        try {
          await conn.run('CHECKPOINT;');
        } catch {
          // Non-fatal
        }
      }
      this.cachedDiskUsage = null;
      return { deletedRows };
    });
  }

  /**
   * One-time migration: purges off-grid custom timeframe rows (e.g. legacy v0.2.0-beta.2
   * 1-minute CoinDCX/Binance/Exness bars stored under timeframe='20m', '2m', '3h', etc.)
   * so upgraded laptops immediately serve clean aligned custom-timeframe candles.
   */
  public async purgeOffGridCustomTimeframeCandles(): Promise<{ deletedRows: number }> {
    if (!this.conn) return { deletedRows: 0 };
    return this.withLock(async (conn) => {
      const tfRows = (
        await conn.runAndReadAll(`SELECT DISTINCT timeframe FROM candles`)
      ).getRowObjects();
      const standardNative = new Set(['1s', '1m', '5m', '15m', '30m', '1h', '4h', '1D', '1W', '1M']);
      let deletedRows = 0;

      for (const row of tfRows) {
        const tf = String(row.timeframe ?? '').trim();
        if (!tf || standardNative.has(tf)) continue;
        const parsed = parseCanonicalTimeframe(tf);
        if (!parsed || (parsed.unit !== 'm' && parsed.unit !== 'h')) continue;
        const bucketMs = getTimeframeDurationMs(tf);
        if (!Number.isFinite(bucketMs) || bucketMs <= 60_000 || bucketMs > 86_400_000) continue;

        const shiftSql = buildForexNyShiftCaseSql('open_time_ms');
        const isMultiHour =
          bucketMs > 3_600_000 && bucketMs < 86_400_000 && bucketMs % 3_600_000 === 0;
        const forexSeriesSql = `
          (provider IN ('EXNESS_API', 'EXNESS', 'SWISSQUOTE', 'DUKASCOPY', 'FOREX', 'OANDA')
            OR instrument_id LIKE 'EXNESS:%'
            OR instrument_id LIKE 'SWISSQUOTE:%'
            OR instrument_id LIKE 'DUKASCOPY:%'
            OR instrument_id LIKE 'FOREX:%'
            OR UPPER(product_type) IN ('FOREX', 'FX', 'METALS', 'COMMODITY', 'CFD'))
          AND UPPER(symbol) NOT IN ('BTCUSD', 'ETHUSD', 'BTCUSDT', 'ETHUSDT', 'SOLUSD', 'SOLUSDT', 'BNBUSD', 'BNBUSDT', 'XRPUSD', 'XRPUSDT')
          AND UPPER(symbol) NOT LIKE '%USDT'
          AND UPPER(symbol) NOT LIKE '%USDC'
          AND UPPER(symbol) NOT LIKE '%INR'
        `;
        const offGridPredicate = isMultiHour
          ? `(timeframe = $tf AND provider <> 'FYERS' AND ((${forexSeriesSql} AND ((open_time_ms + (${shiftSql})) % $bucket) <> 0) OR (NOT (${forexSeriesSql}) AND (open_time_ms % $bucket) <> 0)))`
          : `timeframe = $tf AND provider <> 'FYERS' AND (open_time_ms % $bucket) <> 0`;

        const countRow = (
          await conn.runAndReadAll(
            `SELECT COUNT(*) AS c FROM candles WHERE ${offGridPredicate}`,
            { tf, bucket: bucketMs },
          )
        ).getRowObjects()[0];
        const badCount = Number(countRow?.c ?? 0);
        if (badCount > 0) {
          await conn.run(
            `DELETE FROM candles WHERE ${offGridPredicate}`,
            { tf, bucket: bucketMs },
          );
          deletedRows += badCount;
        }
      }

      if (deletedRows > 0) {
        try {
          await conn.run('CHECKPOINT;');
        } catch {
          // Non-fatal
        }
        this.cachedDiskUsage = null;
        this.parquetGlobCache.clear();
      }
      return { deletedRows };
    });
  }

  /**
   * One-time migration: purges stale UTC-aligned multi-hour (`2h/4h/6h/8h/12h`) Forex/CFD
   * rows (whose timestamps fail DST-aware NY 17:00 rollover alignment) from DuckDB and stale
   * cold Parquet multi-hour partitions so charts never render mixed `04:00` + `10:00` 4H bars.
   */
  public async purgeMisalignedForexMultiHourCandles(): Promise<{ deletedRows: number; deletedParquetFiles: number }> {
    if (!this.conn) return { deletedRows: 0, deletedParquetFiles: 0 };
    return this.withLock(async (conn) => {
      const multiHourBuckets: Array<{ tfs: readonly string[]; bucketMs: number }> = [
        { tfs: ['2h', '2H'], bucketMs: 7_200_000 },
        { tfs: ['4h', '4H'], bucketMs: 14_400_000 },
        { tfs: ['6h', '6H'], bucketMs: 21_600_000 },
        { tfs: ['8h', '8H'], bucketMs: 28_800_000 },
        { tfs: ['12h', '12H'], bucketMs: 43_200_000 },
      ];
      const shiftSql = buildForexNyShiftCaseSql('open_time_ms');
      const instRows = (
        await conn.runAndReadAll(
          `SELECT DISTINCT instrument_id, symbol, provider, product_type
           FROM candles
           WHERE timeframe IN ('2h','2H','4h','4H','6h','6H','8h','8H','12h','12H')`,
        )
      ).getRowObjects();

      const forexInstIds = new Set<string>();
      for (const r of instRows) {
        const inst = String(r.instrument_id ?? '').trim();
        const sym = String(r.symbol ?? '').trim();
        const prov = String(r.provider ?? '').trim();
        const prod = String(r.product_type ?? '').trim();
        if (isForexNySeries(inst || sym, prov, prod)) {
          forexInstIds.add(inst);
        }
      }

      let deletedRows = 0;
      const purgedInstTf = new Set<string>();
      for (const instId of forexInstIds) {
        const instLit = escapeSqlLiteral(instId);
        for (const { tfs, bucketMs } of multiHourBuckets) {
          const tfList = tfs.map((t) => `'${t}'`).join(', ');
          const pred = `instrument_id = '${instLit}' AND timeframe IN (${tfList}) AND ((open_time_ms + (${shiftSql})) % ${bucketMs}) <> 0`;
          const countRow = (
            await conn.runAndReadAll(`SELECT COUNT(*) AS c FROM candles WHERE ${pred}`)
          ).getRowObjects()[0];
          const bad = Number(countRow?.c ?? 0);
          if (bad > 0) {
            await conn.run(`DELETE FROM candles WHERE ${pred}`);
            deletedRows += bad;
            for (const tf of tfs) {
              purgedInstTf.add(`${instId}::${tf}`);
            }
          }
        }
      }

      let deletedParquetFiles = 0;
      const candlesRoot = path.join(this.parquetRootDir, 'candles');
      for (const entry of purgedInstTf) {
        const sepIdx = entry.indexOf('::');
        if (sepIdx <= 0) continue;
        const instId = entry.slice(0, sepIdx);
        const tf = entry.slice(sepIdx + 2);
        const instDir = resolveContainedSegmentDir(candlesRoot, sanitizePathSegment(instId));
        if (!instDir) continue;
        const tfDir = resolveContainedSegmentDir(instDir, sanitizePathSegment(tf));
        if (!tfDir || !fs.existsSync(tfDir)) continue;
        const pq = listParquetFilesRecursive(tfDir);
        for (const fp of pq.files) {
          try {
            fs.unlinkSync(fp);
            deletedParquetFiles += 1;
          } catch {
            // Non-fatal
          }
        }
        try {
          fs.rmSync(tfDir, { recursive: true, force: true });
        } catch {
          // Non-fatal
        }
      }

      if (deletedRows > 0 || deletedParquetFiles > 0) {
        try {
          await conn.run('CHECKPOINT;');
        } catch {
          // Non-fatal
        }
        this.cachedDiskUsage = null;
        this.parquetGlobCache.clear();
      }
      return { deletedRows, deletedParquetFiles };
    });
  }

  /**
   * Targeted removal of specific corrupted/off-grid candle timestamps (e.g. legacy UTC 4h rows)
   * so invalidated series never mix stale UTC buckets with NY-rollover bars.
   */
  public async purgeCandlesByOpenTimes(
    instrumentId: string,
    timeframe: string,
    openTimesMs: readonly number[],
  ): Promise<number> {
    if (!this.conn || openTimesMs.length === 0) return 0;
    const normInst = instrumentId.trim().toUpperCase();
    const cleanTf = timeframe.trim();
    const validTimes = Array.from(
      new Set(openTimesMs.filter((t) => typeof t === 'number' && Number.isFinite(t) && t > 0).map((t) => Math.trunc(t))),
    );
    if (!normInst || !cleanTf || validTimes.length === 0) return 0;

    return this.withLock(async (conn) => {
      const instLit = escapeSqlLiteral(normInst);
      const tfLit = escapeSqlLiteral(cleanTf);
      let deleted = 0;
      const chunkSize = 500;
      for (let i = 0; i < validTimes.length; i += chunkSize) {
        const chunk = validTimes.slice(i, i + chunkSize).join(', ');
        const countRow = (
          await conn.runAndReadAll(
            `SELECT COUNT(*) AS c FROM candles WHERE instrument_id = '${instLit}' AND timeframe = '${tfLit}' AND open_time_ms IN (${chunk})`,
          )
        ).getRowObjects()[0];
        const cnt = Number(countRow?.c ?? 0);
        if (cnt > 0) {
          await conn.run(
            `DELETE FROM candles WHERE instrument_id = '${instLit}' AND timeframe = '${tfLit}' AND open_time_ms IN (${chunk})`,
          );
          deleted += cnt;
        }
      }

      // Also drop cold Parquet for this timeframe if off-grid rows were purged so read_parquet cannot resurrect them
      if (deleted > 0) {
        const instDir = resolveContainedSegmentDir(path.join(this.parquetRootDir, 'candles'), sanitizePathSegment(normInst));
        const tfDir = instDir ? resolveContainedSegmentDir(instDir, sanitizePathSegment(cleanTf)) : null;
        if (tfDir && fs.existsSync(tfDir)) {
          try {
            fs.rmSync(tfDir, { recursive: true, force: true });
          } catch {
            // Non-fatal
          }
        }
        try {
          await conn.run('CHECKPOINT;');
        } catch {
          // Non-fatal
        }
        this.cachedDiskUsage = null;
        this.parquetGlobCache.clear();
      }
      return deleted;
    });
  }

  /**
   * Persist pre-indexed Footprint price-level clusters via high-speed C++ DuckDBAppender +
   * single set-based upsert (zero row-by-row SQL lock contention). Never lets an estimated
   * cluster overwrite a real-tick cluster.
   */
  public async upsertFootprintClustersBatch(clusters: readonly StoredFootprintCluster[]): Promise<number> {
    if (clusters.length === 0) return 0;
    return this.withLock(async (conn) => {
      await conn.run(`
        CREATE TEMP TABLE IF NOT EXISTS stage_footprint_clusters (
          instrument_id VARCHAR NOT NULL,
          symbol VARCHAR NOT NULL,
          provider VARCHAR NOT NULL,
          product_type VARCHAR NOT NULL,
          timeframe VARCHAR NOT NULL,
          candle_open_ms BIGINT NOT NULL,
          tick_size DOUBLE NOT NULL,
          total_bid_volume DOUBLE NOT NULL,
          total_ask_volume DOUBLE NOT NULL,
          total_unclassified_volume DOUBLE NOT NULL,
          candle_delta DOUBLE NOT NULL,
          total_volume DOUBLE NOT NULL,
          trade_count BIGINT NOT NULL,
          provenance VARCHAR NOT NULL,
          aggressor_classification VARCHAR NOT NULL,
          is_estimated BOOLEAN NOT NULL,
          levels_json VARCHAR NOT NULL,
          updated_at_ms BIGINT NOT NULL
        );
      `);
      await conn.run('BEGIN TRANSACTION;');
      let written = 0;
      try {
        await conn.run('DELETE FROM stage_footprint_clusters;');
        const appender = await conn.createAppender('stage_footprint_clusters');
        try {
          for (const cl of clusters) {
            const normInst = cl.instrumentId?.trim().toUpperCase();
            const normTf = cl.timeframe?.trim();
            if (!normInst || !normTf || !Number.isFinite(cl.candleOpenMs) || cl.levelsPacked.length === 0) {
              continue;
            }
            appender.appendVarchar(normInst);
            appender.appendVarchar(cl.symbol.trim().toUpperCase());
            appender.appendVarchar(cl.provider);
            appender.appendVarchar(cl.productType);
            appender.appendVarchar(normTf);
            appender.appendBigInt(BigInt(Math.trunc(cl.candleOpenMs)));
            appender.appendDouble(safeFinite(cl.tickSize, 0.01));
            appender.appendDouble(safeFinite(cl.totalBidVolume, 0));
            appender.appendDouble(safeFinite(cl.totalAskVolume, 0));
            appender.appendDouble(safeFinite(cl.totalUnclassifiedVolume, 0));
            appender.appendDouble(safeFinite(cl.candleDelta, 0));
            appender.appendDouble(safeFinite(cl.totalVolume, 0));
            appender.appendBigInt(BigInt(Math.max(0, Math.trunc(safeFinite(cl.tradeCount, 0)))));
            appender.appendVarchar(cl.provenance);
            appender.appendVarchar(cl.aggressorClassification);
            appender.appendBoolean(Boolean(cl.isEstimated));
            appender.appendVarchar(JSON.stringify(cl.levelsPacked));
            appender.appendBigInt(BigInt(Math.trunc(safeFinite(cl.updatedAtMs, Date.now()))));
            appender.endRow();
            written += 1;
          }
          appender.flushSync();
        } finally {
          appender.closeSync();
        }

        if (written > 0) {
          await conn.run(`
            INSERT INTO footprint_clusters (
              instrument_id, symbol, provider, product_type, timeframe,
              candle_open_ms, tick_size, total_bid_volume, total_ask_volume,
              total_unclassified_volume, candle_delta, total_volume, trade_count,
              provenance, aggressor_classification, is_estimated, levels_json, updated_at_ms
            )
            SELECT
              instrument_id, symbol, provider, product_type, timeframe,
              candle_open_ms, tick_size, total_bid_volume, total_ask_volume,
              total_unclassified_volume, candle_delta, total_volume, trade_count,
              provenance, aggressor_classification, is_estimated, levels_json, updated_at_ms
            FROM (
              SELECT *,
                ROW_NUMBER() OVER (
                  PARTITION BY instrument_id, timeframe, candle_open_ms
                  ORDER BY is_estimated ASC, updated_at_ms DESC
                ) AS rn
              FROM stage_footprint_clusters
            ) dedup
            WHERE rn = 1
            ON CONFLICT (instrument_id, timeframe, candle_open_ms) DO UPDATE SET
              tick_size = CASE WHEN footprint_clusters.is_estimated = FALSE AND excluded.is_estimated = TRUE THEN footprint_clusters.tick_size ELSE excluded.tick_size END,
              total_bid_volume = CASE WHEN footprint_clusters.is_estimated = FALSE AND excluded.is_estimated = TRUE THEN footprint_clusters.total_bid_volume ELSE excluded.total_bid_volume END,
              total_ask_volume = CASE WHEN footprint_clusters.is_estimated = FALSE AND excluded.is_estimated = TRUE THEN footprint_clusters.total_ask_volume ELSE excluded.total_ask_volume END,
              total_unclassified_volume = CASE WHEN footprint_clusters.is_estimated = FALSE AND excluded.is_estimated = TRUE THEN footprint_clusters.total_unclassified_volume ELSE excluded.total_unclassified_volume END,
              candle_delta = CASE WHEN footprint_clusters.is_estimated = FALSE AND excluded.is_estimated = TRUE THEN footprint_clusters.candle_delta ELSE excluded.candle_delta END,
              total_volume = CASE WHEN footprint_clusters.is_estimated = FALSE AND excluded.is_estimated = TRUE THEN footprint_clusters.total_volume ELSE excluded.total_volume END,
              trade_count = CASE WHEN footprint_clusters.is_estimated = FALSE AND excluded.is_estimated = TRUE THEN footprint_clusters.trade_count ELSE excluded.trade_count END,
              provenance = CASE WHEN footprint_clusters.is_estimated = FALSE AND excluded.is_estimated = TRUE THEN footprint_clusters.provenance ELSE excluded.provenance END,
              aggressor_classification = CASE WHEN footprint_clusters.is_estimated = FALSE AND excluded.is_estimated = TRUE THEN footprint_clusters.aggressor_classification ELSE excluded.aggressor_classification END,
              is_estimated = CASE WHEN footprint_clusters.is_estimated = FALSE AND excluded.is_estimated = TRUE THEN FALSE ELSE excluded.is_estimated END,
              levels_json = CASE WHEN footprint_clusters.is_estimated = FALSE AND excluded.is_estimated = TRUE THEN footprint_clusters.levels_json ELSE excluded.levels_json END,
              updated_at_ms = CASE WHEN footprint_clusters.is_estimated = FALSE AND excluded.is_estimated = TRUE THEN footprint_clusters.updated_at_ms ELSE excluded.updated_at_ms END;
          `);
        }
        await conn.run('COMMIT;');
        this.cachedDiskUsage = null;
        return written;
      } catch (err) {
        try {
          await conn.run('ROLLBACK;');
        } catch {
          // Ignore rollback failure
        }
        throw err;
      }
    });
  }

  public async queryFootprintClusters(filter: FootprintClusterQueryFilter): Promise<StoredFootprintCluster[]> {
    const normInst = filter.instrumentId.trim().toUpperCase();
    const normTf = filter.timeframe.trim();
    const limit = Math.max(1, Math.min(5_000, Math.floor(filter.limit ?? 500)));
    return this.withLock(async (conn) => {
      const whereParts = ['instrument_id = $inst', 'timeframe = $tf'];
      const bindings: Record<string, string | number> = { inst: normInst, tf: normTf, lim: limit };
      if (typeof filter.startTimeMs === 'number' && Number.isFinite(filter.startTimeMs)) {
        whereParts.push('candle_open_ms >= $startMs');
        bindings.startMs = Math.trunc(filter.startTimeMs);
      }
      if (typeof filter.endTimeMs === 'number' && Number.isFinite(filter.endTimeMs)) {
        whereParts.push('candle_open_ms <= $endMs');
        bindings.endMs = Math.trunc(filter.endTimeMs);
      }
      const reader = await conn.runAndReadAll(
        `SELECT * FROM (
          SELECT
            instrument_id, symbol, provider, product_type, timeframe,
            candle_open_ms, tick_size, total_bid_volume, total_ask_volume,
            total_unclassified_volume, candle_delta, total_volume, trade_count,
            provenance, aggressor_classification, is_estimated, levels_json, updated_at_ms
          FROM footprint_clusters
          WHERE ${whereParts.join(' AND ')}
          ORDER BY candle_open_ms DESC
          LIMIT $lim
        ) sub
        ORDER BY candle_open_ms ASC`,
        bindings,
      );
      const rows = reader.getRowObjects();
      const out: StoredFootprintCluster[] = [];
      for (const r of rows) {
        let levelsPacked: Array<[number, number, number, number, number]> = [];
        try {
          const parsed = JSON.parse(String(r.levels_json ?? '[]'));
          if (Array.isArray(parsed)) {
            levelsPacked = parsed as Array<[number, number, number, number, number]>;
          }
        } catch {
          continue;
        }
        out.push({
          instrumentId: String(r.instrument_id ?? ''),
          symbol: String(r.symbol ?? ''),
          provider: String(r.provider ?? ''),
          productType: String(r.product_type ?? ''),
          timeframe: String(r.timeframe ?? ''),
          candleOpenMs: Number(r.candle_open_ms ?? 0),
          tickSize: Number(r.tick_size ?? 0.01),
          totalBidVolume: Number(r.total_bid_volume ?? 0),
          totalAskVolume: Number(r.total_ask_volume ?? 0),
          totalUnclassifiedVolume: Number(r.total_unclassified_volume ?? 0),
          candleDelta: Number(r.candle_delta ?? 0),
          totalVolume: Number(r.total_volume ?? 0),
          tradeCount: Number(r.trade_count ?? 0),
          provenance: String(r.provenance ?? 'DUCKDB_FOOTPRINT_CLUSTER'),
          aggressorClassification: String(r.aggressor_classification ?? 'EXCHANGE_MAKER_FLAG'),
          isEstimated: Boolean(r.is_estimated),
          updatedAtMs: Number(r.updated_at_ms ?? 0),
          levelsPacked,
        });
      }
      return out;
    });
  }

  public async clearFootprintClusters(instrumentId?: string): Promise<number> {
    if (!this.conn) return 0;
    const normInst = instrumentId?.trim().toUpperCase();
    return this.withLock(async (conn) => {
      const countRow = normInst
        ? (
            await conn.runAndReadAll(`SELECT COUNT(*) AS c FROM footprint_clusters WHERE instrument_id = $inst`, {
              inst: normInst,
            })
          ).getRowObjects()[0]
        : (await conn.runAndReadAll(`SELECT COUNT(*) AS c FROM footprint_clusters`)).getRowObjects()[0];
      const deleted = Number(countRow?.c ?? 0);
      if (deleted > 0) {
        if (normInst) {
          await conn.run(`DELETE FROM footprint_clusters WHERE instrument_id = $inst`, { inst: normInst });
        } else {
          await conn.run(`DELETE FROM footprint_clusters`);
        }
        try {
          await conn.run('CHECKPOINT;');
        } catch {
          // Non-fatal
        }
        this.cachedDiskUsage = null;
      }
      return deleted;
    });
  }

  /**
   * Archive hot Time & Sales ticks into date-partitioned ZSTD Apache Parquet files
   * (`parquet/time_sales/<INST>/day-YYYY-MM-DD-<stamp>-<seq>.parquet`).
   * When `pruneFromHot` is true, archived rows matching `beforeMs` are deleted from hot `time_sales`.
   */
  public async archiveTicksToDailyParquet(options?: {
    beforeMs?: number;
    pruneFromHot?: boolean;
  }): Promise<{ exportedFiles: string[]; prunedRows: number }> {
    if (!this.conn) return { exportedFiles: [], prunedRows: 0 };
    const beforeMs =
      typeof options?.beforeMs === 'number' && Number.isFinite(options.beforeMs) && options.beforeMs > 0
        ? Math.trunc(options.beforeMs)
        : null;
    const pruneFromHot = Boolean(options?.pruneFromHot);

    return this.withLock(async (conn) => {
      const exportedFiles: string[] = [];
      let prunedRows = 0;
      const stamp = `${Date.now()}`;

      const groups = (
        await conn.runAndReadAll(
          beforeMs !== null
            ? `SELECT DISTINCT instrument_id, strftime(epoch_ms(timestamp_ms), '%Y-%m-%d') AS utc_day FROM time_sales WHERE timestamp_ms < ${beforeMs}`
            : `SELECT DISTINCT instrument_id, strftime(epoch_ms(timestamp_ms), '%Y-%m-%d') AS utc_day FROM time_sales`,
        )
      ).getRowObjects();

      for (const g of groups) {
        const inst = String(g.instrument_id);
        const utcDay = String(g.utc_day);
        if (!inst || !/^\d{4}-\d{2}-\d{2}$/.test(utcDay)) continue;

        const targetDir = path.join(this.parquetRootDir, 'time_sales', sanitizePathSegment(inst));
        fs.mkdirSync(targetDir, { recursive: true });
        const outFile = pruneFromHot
          ? path.join(targetDir, `day-${utcDay}-${stamp}-${++this.parquetSeq}.parquet`)
          : path.join(targetDir, `day-${utcDay}-snapshot.parquet`);
        const cond =
          beforeMs !== null
            ? `instrument_id = '${escapeSqlLiteral(inst)}' AND timestamp_ms < ${beforeMs} AND strftime(epoch_ms(timestamp_ms), '%Y-%m-%d') = '${utcDay}'`
            : `instrument_id = '${escapeSqlLiteral(inst)}' AND strftime(epoch_ms(timestamp_ms), '%Y-%m-%d') = '${utcDay}'`;

        await this.atomicCopyToParquet(
          conn,
          `SELECT * FROM time_sales WHERE ${cond} ORDER BY timestamp_ms ASC`,
          outFile,
        );
        exportedFiles.push(outFile);

        if (pruneFromHot) {
          const cntRes = await conn.runAndReadAll(`SELECT COUNT(*) AS c FROM time_sales WHERE ${cond}`);
          prunedRows += Number(cntRes.getRowObjects()[0]?.c ?? 0);
          await conn.run(`DELETE FROM time_sales WHERE ${cond}`);
        }
      }

      if (exportedFiles.length > 0 || prunedRows > 0) {
        this.cachedDiskUsage = null;
        this.parquetGlobCache.clear();
        if (pruneFromHot) {
          this.tickBoundsCache.clear();
        }
      }
      return { exportedFiles, prunedRows };
    });
  }

  /**
   * Smart LRU Disk Quota Enforcer:
   * If `externalBytes + duckdbBytes + parquetBytes` exceeds `maxTotalBytes`, evicts the oldest
   * cold ZSTD Parquet archive partitions first (prioritizing embedded `day-YYYY-MM-DD` date, then `mtimeMs`)
   * until total usage drops to `<= 90%` of the quota ceiling.
   * Executes inside `withLock` so no concurrent `read_parquet` query races against unlinked files.
   */
  public async enforceDiskQuota(
    maxTotalBytes: number,
    externalBytes = 0,
  ): Promise<StorageQuotaEnforcementResult> {
    const safeQuota = Math.max(1024, Math.trunc(maxTotalBytes));
    const safeExternal = Math.max(0, Math.trunc(externalBytes));

    return this.withLock(async (conn) => {
      const diskBefore = this.getDiskUsage(0);
      const totalBytesBefore = safeExternal + diskBefore.dbSizeBytes + diskBefore.walSizeBytes + diskBefore.parquetTotalBytes;

      if (totalBytesBefore <= safeQuota) {
        return {
          enforced: false,
          quotaBytes: safeQuota,
          evictedFiles: 0,
          bytesFreed: 0,
          totalBytesBefore,
          totalBytesAfter: totalBytesBefore,
        };
      }

      const targetBytes = Math.floor(safeQuota * 0.9);
      const pq = listParquetFilesRecursive(this.parquetRootDir);
      const candidates: Array<{ filePath: string; size: number; sortKeyMs: number }> = [];

      for (const filePath of pq.files) {
        try {
          const st = fs.statSync(filePath);
          const dayRange = parseParquetDayRangeMs(filePath);
          candidates.push({
            filePath,
            size: st.size,
            sortKeyMs: dayRange ? dayRange.startMs : st.mtimeMs,
          });
        } catch {
          // Ignore transient stat race
        }
      }

      // Oldest cold archive partitions first
      candidates.sort((a, b) => a.sortKeyMs - b.sortKeyMs);

      let currentTotal = totalBytesBefore;
      let evictedFiles = 0;
      let bytesFreed = 0;

      for (const item of candidates) {
        if (currentTotal <= targetBytes) break;
        try {
          fs.unlinkSync(item.filePath);
          evictedFiles += 1;
          bytesFreed += item.size;
          currentTotal = Math.max(0, currentTotal - item.size);
        } catch {
          // Windows EPERM/EBUSY safety — skip locked file and continue
        }
      }

      // Hot-table fallback: if cold Parquet eviction wasn't enough to get below quota,
      // trim oldest hot depth snapshots, footprint clusters, and tick rows then CHECKPOINT.
      let trimmedHotTables = false;
      if (currentTotal > safeQuota) {
        try {
          const hotNow = Date.now();
          await conn.run(`DELETE FROM order_book_snapshots WHERE timestamp_ms < ${hotNow - 24 * 3_600_000};`);
          await conn.run(`DELETE FROM footprint_clusters WHERE candle_open_ms < ${hotNow - 7 * 86_400_000};`);
          await conn.run(`DELETE FROM time_sales WHERE timestamp_ms < ${hotNow - 24 * 3_600_000};`);
          if (this.dbPath !== ':memory:') {
            await conn.run('CHECKPOINT;');
          }
          trimmedHotTables = true;
        } catch {
          // Best-effort hot-table quota relief
        }
      }

      if (evictedFiles > 0 || trimmedHotTables) {
        pruneEmptySubdirs(this.parquetRootDir);
        this.cachedDiskUsage = null;
        this.parquetGlobCache.clear();
        if (trimmedHotTables) {
          this.tickBoundsCache.clear();
        }
      }

      const diskAfter = this.getDiskUsage(0);
      const totalBytesAfter = safeExternal + diskAfter.dbSizeBytes + diskAfter.walSizeBytes + diskAfter.parquetTotalBytes;

      return {
        enforced: evictedFiles > 0 || trimmedHotTables,
        quotaBytes: safeQuota,
        evictedFiles,
        bytesFreed: Math.max(bytesFreed, Math.max(0, totalBytesBefore - totalBytesAfter)),
        totalBytesBefore,
        totalBytesAfter,
      };
    });
  }

  /**
   * FIFO Rolling Window Rollover:
   * Automatically deletes expired historical data as new data arrives so local storage stays bounded:
   *  - Intraday `1m`–`30m` (incl. Forex 1m Real Bid/Ask): rolling 30 days
   *  - Forex `1h`–`12h` & `1D` OHLC: rolling 2 years (730 days)
   *  - Other daily+ candles: rolling 5 years (1825 days)
   *  - Pre-indexed Footprint Clusters & Large Orders: rolling 30 days
   *  - Cold `time_sales` daily ZSTD Parquet archives: rolling 90 days (subject to 30 GB hard LRU cap)
   */
  public async enforceRollingWindowRollover(options?: {
    nowMs?: number;
    forexOhlcDays?: number;
    intradayDays?: number;
    footprintDays?: number;
    largeOrderDays?: number;
    coldTickParquetDays?: number;
  }): Promise<{
    prunedCandles: number;
    prunedFootprintClusters: number;
    prunedLargeOrders: number;
    prunedParquetFiles: number;
    bytesFreed: number;
  }> {
    if (!this.conn) {
      return {
        prunedCandles: 0,
        prunedFootprintClusters: 0,
        prunedLargeOrders: 0,
        prunedParquetFiles: 0,
        bytesFreed: 0,
      };
    }

    const nowMs =
      typeof options?.nowMs === 'number' && Number.isFinite(options.nowMs) && options.nowMs > 0
        ? Math.trunc(options.nowMs)
        : Date.now();
    const intradayMs =
      typeof options?.intradayDays === 'number' && Number.isFinite(options.intradayDays) && options.intradayDays > 0
        ? Math.trunc(options.intradayDays * 86_400_000)
        : this.rollingIntradayRetentionMs;
    const forexTwoYearMs =
      typeof options?.forexOhlcDays === 'number' && Number.isFinite(options.forexOhlcDays) && options.forexOhlcDays > 0
        ? Math.trunc(options.forexOhlcDays * 86_400_000)
        : Math.max(intradayMs, 730 * 86_400_000);
    const footprintCutoffMs =
      nowMs -
      Math.trunc(
        (typeof options?.footprintDays === 'number' && Number.isFinite(options.footprintDays) && options.footprintDays > 0
          ? options.footprintDays
          : 30) * 86_400_000,
      );
    const largeOrderCutoffMs =
      nowMs -
      Math.trunc(
        (typeof options?.largeOrderDays === 'number' && Number.isFinite(options.largeOrderDays) && options.largeOrderDays > 0
          ? options.largeOrderDays
          : 30) * 86_400_000,
      );
    const coldTickCutoffMs =
      nowMs -
      Math.trunc(
        (typeof options?.coldTickParquetDays === 'number' &&
        Number.isFinite(options.coldTickParquetDays) &&
        options.coldTickParquetDays > 0
          ? options.coldTickParquetDays
          : 90) * 86_400_000,
      );

    return this.withLock(async (conn) => {
      // 1. Candles FIFO rollover anchored to each series' newest bar
      const candleCountRow = (
        await conn.runAndReadAll(`
          SELECT COUNT(*) AS c
          FROM candles
          INNER JOIN (
            SELECT instrument_id, timeframe, MAX(open_time_ms) AS max_open_ms
            FROM candles
            GROUP BY instrument_id, timeframe
          ) bounds
            ON candles.instrument_id = bounds.instrument_id
           AND candles.timeframe = bounds.timeframe
          WHERE candles.open_time_ms <= bounds.max_open_ms - CASE
            WHEN (candles.provider = 'EXNESS_API' OR candles.instrument_id LIKE 'EXNESS:%')
              AND candles.timeframe IN ('1D', '1d', '1h', '2h', '4h', '6h', '8h', '12h')
              THEN ${forexTwoYearMs}
            WHEN candles.timeframe IN ('1D', '1d', '2D', '3D', '1W', '1w', '1wk', '1M', '1mo', '3M', '6M', '12M', 'D', 'W', 'M')
              THEN ${this.rollingDailyPlusRetentionMs}
            ELSE ${intradayMs}
          END
        `)
      ).getRowObjects()[0];
      const prunedCandles = Number(candleCountRow?.c ?? 0);
      if (prunedCandles > 0) {
        await conn.run(`
          DELETE FROM candles
          USING (
            SELECT instrument_id, timeframe, MAX(open_time_ms) AS max_open_ms
            FROM candles
            GROUP BY instrument_id, timeframe
          ) bounds
          WHERE candles.instrument_id = bounds.instrument_id
            AND candles.timeframe = bounds.timeframe
            AND candles.open_time_ms <= bounds.max_open_ms - CASE
              WHEN (candles.provider = 'EXNESS_API' OR candles.instrument_id LIKE 'EXNESS:%')
                AND candles.timeframe IN ('1D', '1d', '1h', '2h', '4h', '6h', '8h', '12h')
                THEN ${forexTwoYearMs}
              WHEN candles.timeframe IN ('1D', '1d', '2D', '3D', '1W', '1w', '1wk', '1M', '1mo', '3M', '6M', '12M', 'D', 'W', 'M')
                THEN ${this.rollingDailyPlusRetentionMs}
              ELSE ${intradayMs}
            END
        `);
        this.candleBoundsCache.clear();
      }

      // 2. Footprint clusters FIFO rollover (default 30 days)
      const fpRow = (
        await conn.runAndReadAll(`SELECT COUNT(*) AS c FROM footprint_clusters WHERE candle_open_ms < ${footprintCutoffMs}`)
      ).getRowObjects()[0];
      const prunedFootprintClusters = Number(fpRow?.c ?? 0);
      if (prunedFootprintClusters > 0) {
        await conn.run(`DELETE FROM footprint_clusters WHERE candle_open_ms < ${footprintCutoffMs}`);
      }

      // 3. Large orders FIFO rollover (default 30 days)
      const loRow = (
        await conn.runAndReadAll(`SELECT COUNT(*) AS c FROM large_orders WHERE timestamp_ms < ${largeOrderCutoffMs}`)
      ).getRowObjects()[0];
      const prunedLargeOrders = Number(loRow?.c ?? 0);
      if (prunedLargeOrders > 0) {
        await conn.run(`DELETE FROM large_orders WHERE timestamp_ms < ${largeOrderCutoffMs}`);
        this.largeOrderBoundsCache.clear();
      }

      // 4. Cold daily UTC tick Parquet FIFO rollover (default 90 days)
      let prunedParquetFiles = 0;
      let bytesFreed = 0;
      const tsParquetRoot = path.join(this.parquetRootDir, 'time_sales');
      const pq = listParquetFilesRecursive(tsParquetRoot);
      for (const filePath of pq.files) {
        const dayRange = parseParquetDayRangeMs(filePath);
        if (!dayRange || dayRange.endMs >= coldTickCutoffMs) continue;
        try {
          const sz = fs.statSync(filePath).size;
          fs.unlinkSync(filePath);
          prunedParquetFiles += 1;
          bytesFreed += sz;
        } catch {
          // Windows EPERM/EBUSY safety
        }
      }
      if (prunedParquetFiles > 0) {
        pruneEmptySubdirs(tsParquetRoot);
        this.parquetGlobCache.clear();
      }

      if (prunedCandles + prunedFootprintClusters + prunedLargeOrders > 0) {
        try {
          await conn.run('CHECKPOINT;');
        } catch {
          // Non-fatal
        }
      }
      if (prunedCandles + prunedFootprintClusters + prunedLargeOrders + prunedParquetFiles > 0) {
        this.cachedDiskUsage = null;
      }

      return {
        prunedCandles,
        prunedFootprintClusters,
        prunedLargeOrders,
        prunedParquetFiles,
        bytesFreed,
      };
    });
  }

  /**
   * Per-symbol local storage inventory across DuckDB hot tables (candles, ticks, footprint clusters)
   * and cold ZSTD Parquet archive directories.
   */
  public async getSymbolStorageInventory(limit = 200): Promise<SymbolStorageInventoryItem[]> {
    if (!this.conn) return [];
    const safeLimit = Math.max(1, Math.min(1000, Math.floor(limit)));

    return this.withLock(async (conn) => {
      const candleRows = await conn.runAndReadAll(`
        SELECT
          instrument_id,
          ANY_VALUE(symbol) AS symbol,
          ANY_VALUE(provider) AS provider,
          COUNT(*) AS candle_count,
          LIST(DISTINCT timeframe) AS timeframes,
          MIN(open_time_ms) AS min_open_ms,
          MAX(open_time_ms) AS max_open_ms
        FROM candles
        GROUP BY instrument_id
      `);
      const tickRows = await conn.runAndReadAll(`
        SELECT
          instrument_id,
          ANY_VALUE(symbol) AS symbol,
          ANY_VALUE(provider) AS provider,
          COUNT(*) AS tick_count,
          MIN(timestamp_ms) AS min_ts_ms,
          MAX(timestamp_ms) AS max_ts_ms
        FROM time_sales
        GROUP BY instrument_id
      `);
      const fpRows = await conn.runAndReadAll(`
        SELECT
          instrument_id,
          ANY_VALUE(symbol) AS symbol,
          ANY_VALUE(provider) AS provider,
          COUNT(*) AS fp_count
        FROM footprint_clusters
        GROUP BY instrument_id
      `);
      const loRows = await conn.runAndReadAll(`
        SELECT
          instrument_id,
          ANY_VALUE(symbol) AS symbol,
          ANY_VALUE(provider) AS provider
        FROM large_orders
        GROUP BY instrument_id
      `);

      const byInst = new Map<string, SymbolStorageInventoryItem>();
      const ensureItem = (instrumentId: string, symbol?: string, provider?: string): SymbolStorageInventoryItem => {
        const norm = instrumentId.trim().toUpperCase();
        let existing = byInst.get(norm);
        if (!existing) {
          const parts = norm.split(':');
          existing = {
            instrumentId: norm,
            symbol: (symbol && symbol.trim()) || parts[parts.length - 1] || norm,
            provider: (provider && provider.trim()) || (parts.length > 1 ? parts[0] : 'LOCAL'),
            candleRows: 0,
            candleTimeframes: [],
            earliestCandleMs: null,
            latestCandleMs: null,
            tickRows: 0,
            earliestTickMs: null,
            latestTickMs: null,
            footprintClusterRows: 0,
            parquetFilesCount: 0,
            parquetBytes: 0,
            estimatedTotalBytes: 0,
          };
          byInst.set(norm, existing);
        }
        return existing;
      };

      for (const r of candleRows.getRowObjects()) {
        const item = ensureItem(String(r.instrument_id ?? ''), String(r.symbol ?? ''), String(r.provider ?? ''));
        item.candleRows = Number(r.candle_count ?? 0);
        const rawTfs = r.timeframes as { items?: unknown[] } | unknown[] | null;
        const tfArray = Array.isArray(rawTfs)
          ? rawTfs
          : rawTfs && Array.isArray(rawTfs.items)
            ? rawTfs.items
            : [];
        item.candleTimeframes = tfArray.map((tf) => String(tf)).filter(Boolean).sort();
        const minMs = Number(r.min_open_ms);
        const maxMs = Number(r.max_open_ms);
        item.earliestCandleMs = Number.isFinite(minMs) && minMs > 0 ? minMs : null;
        item.latestCandleMs = Number.isFinite(maxMs) && maxMs > 0 ? maxMs : null;
      }

      for (const r of tickRows.getRowObjects()) {
        const item = ensureItem(String(r.instrument_id ?? ''), String(r.symbol ?? ''), String(r.provider ?? ''));
        item.tickRows = Number(r.tick_count ?? 0);
        const minMs = Number(r.min_ts_ms);
        const maxMs = Number(r.max_ts_ms);
        item.earliestTickMs = Number.isFinite(minMs) && minMs > 0 ? minMs : null;
        item.latestTickMs = Number.isFinite(maxMs) && maxMs > 0 ? maxMs : null;
      }

      for (const r of fpRows.getRowObjects()) {
        const item = ensureItem(String(r.instrument_id ?? ''), String(r.symbol ?? ''), String(r.provider ?? ''));
        item.footprintClusterRows = Number(r.fp_count ?? 0);
      }

      for (const r of loRows.getRowObjects()) {
        ensureItem(String(r.instrument_id ?? ''), String(r.symbol ?? ''), String(r.provider ?? ''));
      }

      // Map sanitized Parquet folders back to matching instruments (and recover canonical metadata for cold-only folders)
      const sanitizedToInst = new Map<string, string>();
      for (const inst of byInst.keys()) {
        sanitizedToInst.set(sanitizePathSegment(inst), inst);
      }

      const scanParquetSubtree = async (kind: 'candles' | 'time_sales') => {
        const root = path.join(this.parquetRootDir, kind);
        if (!fs.existsSync(root)) return;
        let entries: fs.Dirent[];
        try {
          entries = fs.readdirSync(root, { withFileTypes: true });
        } catch {
          return;
        }
        for (const entry of entries) {
          if (!entry.isDirectory()) continue;
          const folderKey = entry.name.toUpperCase();
          const info = listParquetFilesRecursive(path.join(root, entry.name));
          if (info.count === 0) continue;
          let matchedInst = sanitizedToInst.get(folderKey);
          let recoveredSymbol: string | undefined;
          let recoveredProvider: string | undefined;
          if (!matchedInst && info.files[0]) {
            // Peek 1 row from the Parquet file to recover canonical `instrument_id`, `symbol`, `provider`
            try {
              const peek = (
                await conn.runAndReadAll(
                  `SELECT instrument_id, symbol, provider FROM read_parquet('${toDuckSqlPath(info.files[0])}') LIMIT 1`,
                )
              ).getRowObjects()[0];
              if (peek?.instrument_id) {
                matchedInst = String(peek.instrument_id).trim().toUpperCase();
                recoveredSymbol = peek.symbol ? String(peek.symbol) : undefined;
                recoveredProvider = peek.provider ? String(peek.provider) : undefined;
                sanitizedToInst.set(folderKey, matchedInst);
              }
            } catch {
              // Fall back to folder name
            }
          }
          const item = ensureItem(matchedInst ?? entry.name, recoveredSymbol, recoveredProvider);
          item.parquetFilesCount += info.count;
          item.parquetBytes += info.totalBytes;
        }
      };
      await scanParquetSubtree('candles');
      await scanParquetSubtree('time_sales');

      const items = Array.from(byInst.values());
      for (const item of items) {
        // Approximate uncompressed hot row footprint + exact on-disk ZSTD Parquet bytes
        const hotBytes =
          item.candleRows * 112 + item.tickRows * 96 + item.footprintClusterRows * 1400;
        item.estimatedTotalBytes = item.parquetBytes + hotBytes;
      }

      items.sort((a, b) => b.estimatedTotalBytes - a.estimatedTotalBytes || a.symbol.localeCompare(b.symbol));
      return items.slice(0, safeLimit);
    });
  }

  /**
   * Purges all local hot DuckDB rows (candles, time_sales, large_orders, footprint_clusters)
   * AND cold ZSTD Parquet archive files for a single instrumentId.
   */
  public async purgeInstrumentCache(instrumentId: string): Promise<InstrumentPurgeResult> {
    const normInst = instrumentId.trim().toUpperCase();
    if (!this.conn || !normInst) {
      return {
        instrumentId: normInst,
        deletedCandleRows: 0,
        deletedTickRows: 0,
        deletedLargeOrderRows: 0,
        deletedFootprintRows: 0,
        deletedParquetFiles: 0,
        bytesFreed: 0,
      };
    }

    return this.withLock(async (conn) => {
      const counts = (
        await conn.runAndReadAll(
          `SELECT
            (SELECT COUNT(*) FROM candles WHERE instrument_id = $inst) AS c_cnt,
            (SELECT COUNT(*) FROM time_sales WHERE instrument_id = $inst) AS t_cnt,
            (SELECT COUNT(*) FROM large_orders WHERE instrument_id = $inst) AS l_cnt,
            (SELECT COUNT(*) FROM footprint_clusters WHERE instrument_id = $inst) AS f_cnt`,
          { inst: normInst },
        )
      ).getRowObjects()[0];

      const deletedCandleRows = Number(counts?.c_cnt ?? 0);
      const deletedTickRows = Number(counts?.t_cnt ?? 0);
      const deletedLargeOrderRows = Number(counts?.l_cnt ?? 0);
      const deletedFootprintRows = Number(counts?.f_cnt ?? 0);

      if (deletedCandleRows > 0) {
        await conn.run(`DELETE FROM candles WHERE instrument_id = $inst`, { inst: normInst });
      }
      if (deletedTickRows > 0) {
        await conn.run(`DELETE FROM time_sales WHERE instrument_id = $inst`, { inst: normInst });
      }
      if (deletedLargeOrderRows > 0) {
        await conn.run(`DELETE FROM large_orders WHERE instrument_id = $inst`, { inst: normInst });
      }
      if (deletedFootprintRows > 0) {
        await conn.run(`DELETE FROM footprint_clusters WHERE instrument_id = $inst`, { inst: normInst });
      }
      // Also purge L2 order_book_snapshots for this instrument
      await conn.run(`DELETE FROM order_book_snapshots WHERE instrument_id = $inst`, { inst: normInst });

      // Remove cold Parquet partitions for this instrument (strict path containment check against traversal)
      const seg = sanitizePathSegment(normInst);
      let deletedParquetFiles = 0;
      let bytesFreed = 0;
      for (const kind of ['candles', 'time_sales'] as const) {
        const kindRoot = path.join(this.parquetRootDir, kind);
        const dir = resolveContainedSegmentDir(kindRoot, seg);
        if (!dir) continue;
        const pq = listParquetFilesRecursive(dir);
        for (const fp of pq.files) {
          try {
            const sz = fs.statSync(fp).size;
            fs.unlinkSync(fp);
            deletedParquetFiles += 1;
            bytesFreed += sz;
          } catch {
            // Windows EPERM/EBUSY safety
          }
        }
        try {
          if (fs.existsSync(dir)) {
            fs.rmSync(dir, { recursive: true, force: true });
          }
        } catch {
          // Non-fatal
        }
      }

      // Rewrite/prune matching instrument rows out of archived large_orders Parquet files
      const loParquetDir = path.join(this.parquetRootDir, 'large_orders');
      const loPq = listParquetFilesRecursive(loParquetDir);
      const instLit = escapeSqlLiteral(normInst);
      for (const fp of loPq.files) {
        try {
          const duckPath = toDuckSqlPath(fp);
          const matchRow = (
            await conn.runAndReadAll(
              `SELECT COUNT(*) FILTER (WHERE instrument_id = '${instLit}') AS match_cnt, COUNT(*) FILTER (WHERE instrument_id != '${instLit}') AS keep_cnt FROM read_parquet('${duckPath}')`,
            )
          ).getRowObjects()[0];
          if (Number(matchRow?.match_cnt ?? 0) === 0) continue;
          const keepCount = Number(matchRow?.keep_cnt ?? 0);
          const oldSize = fs.statSync(fp).size;
          if (keepCount === 0) {
            fs.unlinkSync(fp);
            deletedParquetFiles += 1;
            bytesFreed += oldSize;
          } else {
            await this.atomicCopyToParquet(
              conn,
              `SELECT * FROM read_parquet('${duckPath}') WHERE instrument_id != '${instLit}' ORDER BY timestamp_ms ASC`,
              fp,
            );
            const newSize = fs.statSync(fp).size;
            bytesFreed += Math.max(0, oldSize - newSize);
          }
        } catch {
          // Best-effort large_orders Parquet scrub
        }
      }

      // Clear per-instrument caches
      const candlePrefix = `${normInst}::`;
      for (const k of Array.from(this.candleBoundsCache.keys())) {
        if (k.startsWith(candlePrefix)) {
          this.candleBoundsCache.delete(k);
        }
      }
      this.tickBoundsCache.delete(normInst);
      this.largeOrderBoundsCache.delete(normInst);
      this.parquetGlobCache.clear();
      this.cachedDiskUsage = null;

      if (deletedCandleRows + deletedTickRows + deletedLargeOrderRows + deletedFootprintRows > 0) {
        try {
          await conn.run('CHECKPOINT;');
        } catch {
          // Non-fatal
        }
      }

      return {
        instrumentId: normInst,
        deletedCandleRows,
        deletedTickRows,
        deletedLargeOrderRows,
        deletedFootprintRows,
        deletedParquetFiles,
        bytesFreed,
      };
    });
  }

  public async stats() {
    if (!this.conn) {
      const disk = this.getDiskUsage(0);
      return {
        connected: false,
        dbPath: this.dbPath,
        parquetRootDir: this.parquetRootDir,
        dbSizeBytes: disk.dbSizeBytes,
        walSizeBytes: disk.walSizeBytes,
        candleRows: 0,
        timeSalesRows: 0,
        largeOrderRows: 0,
        footprintClusterRows: 0,
        parquetFilesCount: disk.parquetFilesCount,
        parquetTotalBytes: disk.parquetTotalBytes,
      };
    }

    return this.withLock(async (conn) => {
      const counts = (
        await conn.runAndReadAll(`
          SELECT
            (SELECT COUNT(*) FROM candles) AS candle_rows,
            (SELECT COUNT(*) FROM time_sales) AS ts_rows,
            (SELECT COUNT(*) FROM large_orders) AS lo_rows,
            (SELECT COUNT(*) FROM footprint_clusters) AS fp_rows
        `)
      ).getRowObjects()[0];

      const disk = this.getDiskUsage(0);
      return {
        connected: true,
        dbPath: this.dbPath,
        parquetRootDir: this.parquetRootDir,
        dbSizeBytes: disk.dbSizeBytes,
        walSizeBytes: disk.walSizeBytes,
        candleRows: Number(counts?.candle_rows ?? 0),
        timeSalesRows: Number(counts?.ts_rows ?? 0),
        largeOrderRows: Number(counts?.lo_rows ?? 0),
        footprintClusterRows: Number(counts?.fp_rows ?? 0),
        parquetFilesCount: disk.parquetFilesCount,
        parquetTotalBytes: disk.parquetTotalBytes,
      };
    });
  }
}
