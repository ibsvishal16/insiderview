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
import path from 'node:path';
import { DuckDBConnection, DuckDBInstance } from '@duckdb/node-api';
import { getTimeframeDurationMs, parseCanonicalTimeframe } from '../feeds/timeframe-utils';
import type {
  CandleQueryFilter,
  LargeOrderEvent,
  LargeOrderQueryFilter,
  StoredCandle,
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

function sanitizePathSegment(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9._-]/g, '_');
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

function listParquetFilesRecursive(dirPath: string): { count: number; totalBytes: number; files: string[] } {
  if (!fs.existsSync(dirPath)) {
    return { count: 0, totalBytes: 0, files: [] };
  }
  const files: string[] = [];
  let totalBytes = 0;

  const walk = (current: string) => {
    const entries = fs.readdirSync(current, { withFileTypes: true });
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
  private mutexChain: Promise<void> = Promise.resolve();
  private parquetSeq = 0;
  private readonly candleBoundsCache = new Map<string, { minMs: number; maxMs: number; retentionMs: number }>();
  private readonly tickBoundsCache = new Map<string, { minMs: number; maxMs: number }>();
  private readonly largeOrderBoundsCache = new Map<string, { minMs: number; maxMs: number }>();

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
      Math.trunc(options.rollingTickRetentionMs ?? DEFAULT_ROLLING_INTRADAY_RETENTION_MS),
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
    await this.ensureConnected();
  }

  private async ensureConnected(): Promise<DuckDBConnection> {
    if (this.conn) return this.conn;

    if (this.dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    }
    fs.mkdirSync(this.parquetRootDir, { recursive: true });

    const duckOpts: Record<string, string> = {
      threads: String(this.threads),
      memory_limit: '512MB',
    };
    if (this.dbPath !== ':memory:') {
      duckOpts.checkpoint_threshold = '16MB';
    }
    let inst: DuckDBInstance | null = null;
    try {
      inst = await DuckDBInstance.create(this.dbPath, duckOpts);
    } catch (openErr) {
      // Automatic corrupt-WAL & corrupt-cache recovery: DuckDB holds only re-fetchable market cache
      // (user accounts, watchlists, drawings & paper trades live safely in app_state.sqlite3).
      if (this.dbPath !== ':memory:') {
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
    this.instance = inst;
    const conn = await inst.connect();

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
    `);

    this.conn = conn;
    return conn;
  }

  public isOpen(): boolean {
    return this.conn !== null;
  }

  public async close(): Promise<void> {
    await this.mutexChain;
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
  }

  public async checkpoint(): Promise<void> {
    if (!this.conn || this.dbPath === ':memory:') return;
    await this.withLock(async (conn) => {
      try {
        await conn.run('CHECKPOINT;');
      } catch {
        // Ignore non-fatal background checkpoint failure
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
          const isDailyPlus =
            cleanTf === '1D' || cleanTf === '1d' || cleanTf === '2D' || cleanTf === '3D' ||
            cleanTf === '1W' || cleanTf === '1w' || cleanTf === '1wk' ||
            cleanTf === '1M' || cleanTf === '1mo' || cleanTf === '3M' || cleanTf === '6M' || cleanTf === '12M' ||
            cleanTf === 'D' || cleanTf === 'W' || cleanTf === 'M';
          const retMs = isDailyPlus ? this.rollingDailyPlusRetentionMs : this.rollingIntradayRetentionMs;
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
      for (const [bKey, batch] of touchedBounds.entries()) {
        const cached = this.candleBoundsCache.get(bKey);
        if (!cached) {
          needsCandlePrune = true;
          this.candleBoundsCache.set(bKey, {
            minMs: Math.max(batch.minMs, batch.maxMs - batch.retentionMs + 1),
            maxMs: batch.maxMs,
            retentionMs: batch.retentionMs,
          });
        } else {
          const mergedMin = Math.min(cached.minMs, batch.minMs);
          const mergedMax = Math.max(cached.maxMs, batch.maxMs);
          if (mergedMax - mergedMin >= batch.retentionMs) {
            needsCandlePrune = true;
            cached.minMs = Math.max(mergedMin, mergedMax - batch.retentionMs + 1);
          } else {
            cached.minMs = mergedMin;
          }
          cached.maxMs = mergedMax;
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
        WHERE excluded.updated_at_ms >= candles.updated_at_ms
           OR (excluded.is_complete AND NOT candles.is_complete);
        ${pruneSql}
        DELETE FROM stage_candles;
      `);

      return candles.length;
    });
  }

  public async queryCandles(filter: CandleQueryFilter): Promise<StoredCandle[]> {
    const cleanInst = filter.instrumentId.trim().toUpperCase();
    const cleanTf = filter.timeframe.trim();
    const limit = Math.max(1, Math.min(50_000, filter.limit ?? 500));

    return this.withLock(async (conn) => {
      const globSql = this.getCandleParquetGlobSql(cleanInst, cleanTf);
      const instLit = escapeSqlLiteral(cleanInst);
      const tfLit = escapeSqlLiteral(cleanTf);

      const timePredicates: string[] = [];
      if (typeof filter.startTimeMs === 'number' && filter.startTimeMs > 0) {
        timePredicates.push(`open_time_ms >= ${Math.trunc(filter.startTimeMs)}`);
      }
      if (typeof filter.endTimeMs === 'number' && filter.endTimeMs > 0) {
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
                ORDER BY updated_at_ms DESC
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

  /**
   * Vectorized DuckDB SQL timeframe resampling directly from `1m` bars
   * (e.g. instant `1m` -> `5m`, `15m`, `30m`, `1h`, `4h`, `1D` without storing duplicate series).
   */
  public async resampleCandlesFrom1m(filter: CandleQueryFilter): Promise<StoredCandle[]> {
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

    const cleanInst = filter.instrumentId.trim().toUpperCase();
    const limit = Math.max(1, Math.min(50_000, filter.limit ?? 500));
    const instLit = escapeSqlLiteral(cleanInst);
    const targetTfLit = escapeSqlLiteral(filter.timeframe.trim());

    return this.withLock(async (conn) => {
      const globSql = this.getCandleParquetGlobSql(cleanInst, '1m');

      const predicates: string[] = [`instrument_id = '${instLit}'`, `timeframe = '1m'`];
      if (typeof filter.startTimeMs === 'number' && filter.startTimeMs > 0) {
        predicates.push(`open_time_ms >= ${Math.trunc(filter.startTimeMs)}`);
      }
      if (typeof filter.endTimeMs === 'number' && filter.endTimeMs > 0) {
        predicates.push(`open_time_ms <= ${Math.trunc(filter.endTimeMs)}`);
      }
      const whereClause = predicates.join(' AND ');

      let raw1mSql = `SELECT * FROM candles WHERE ${whereClause}`;
      if (globSql) {
        raw1mSql = `
          SELECT * EXCLUDE (rn) FROM (
            SELECT *, ROW_NUMBER() OVER (PARTITION BY open_time_ms ORDER BY updated_at_ms DESC) AS rn
            FROM (
              SELECT * FROM candles WHERE ${whereClause}
              UNION ALL BY NAME
              SELECT * FROM read_parquet(${globSql}) WHERE ${whereClause}
            )
          ) WHERE rn = 1
        `;
      }

      const sql = `
        SELECT * FROM (
          SELECT
            instrument_id,
            ANY_VALUE(symbol) AS symbol,
            ANY_VALUE(provider) AS provider,
            ANY_VALUE(product_type) AS product_type,
            '${targetTfLit}' AS timeframe,
            ((open_time_ms // ${bucketMs}) * ${bucketMs})::BIGINT AS bucket_open_ms,
            arg_min(open, open_time_ms) AS open,
            MAX(high) AS high,
            MIN(low) AS low,
            arg_max(close, open_time_ms) AS close,
            SUM(volume) AS volume,
            SUM(buy_volume) AS buy_volume,
            SUM(sell_volume) AS sell_volume,
            SUM(trade_count)::BIGINT AS trade_count,
            BOOL_AND(is_complete) AS is_complete,
            'duckdb_resampled' AS source,
            MAX(updated_at_ms) AS updated_at_ms
          FROM (${raw1mSql})
          GROUP BY instrument_id, bucket_open_ms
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
      for (const [instKey, batch] of touchedTickInsts.entries()) {
        const cached = this.tickBoundsCache.get(instKey);
        if (!cached) {
          needsTickPrune = true;
          this.tickBoundsCache.set(instKey, {
            minMs: Math.max(batch.minMs, batch.maxMs - this.rollingTickRetentionMs + 1),
            maxMs: batch.maxMs,
          });
        } else {
          const mergedMin = Math.min(cached.minMs, batch.minMs);
          const mergedMax = Math.max(cached.maxMs, batch.maxMs);
          if (mergedMax - mergedMin >= this.rollingTickRetentionMs) {
            needsTickPrune = true;
            cached.minMs = Math.max(mergedMin, mergedMax - this.rollingTickRetentionMs + 1);
          } else {
            cached.minMs = mergedMin;
          }
          cached.maxMs = mergedMax;
        }
      }

      const tickPruneSql = needsTickPrune
        ? `
        DELETE FROM time_sales
        USING (
          SELECT
            t.instrument_id,
            MAX(t.timestamp_ms) AS max_ts_ms
          FROM time_sales t
          INNER JOIN (SELECT DISTINCT instrument_id FROM stage_time_sales) s
            ON t.instrument_id = s.instrument_id
          GROUP BY t.instrument_id
        ) bounds
        WHERE time_sales.instrument_id = bounds.instrument_id
          AND time_sales.timestamp_ms <= bounds.max_ts_ms - ${this.rollingTickRetentionMs};`
        : '';

      await conn.run(`
        INSERT OR IGNORE INTO time_sales
        SELECT * FROM stage_time_sales;
        ${tickPruneSql}
        DELETE FROM stage_time_sales;
      `);

      return ticks.length;
    });
  }

  public async queryTimeSales(filter: TimeSalesQueryFilter): Promise<TimeSalesTick[]> {
    const cleanInst = filter.instrumentId.trim().toUpperCase();
    const limit = Math.max(1, Math.min(100_000, filter.limit ?? 200));

    return this.withLock(async (conn) => {
      const instLit = escapeSqlLiteral(cleanInst);
      const clauses: string[] = [`instrument_id = '${instLit}'`];
      if (typeof filter.startTimeMs === 'number' && filter.startTimeMs > 0) {
        clauses.push(`timestamp_ms >= ${Math.trunc(filter.startTimeMs)}`);
      }
      if (typeof filter.endTimeMs === 'number' && filter.endTimeMs > 0) {
        clauses.push(`timestamp_ms <= ${Math.trunc(filter.endTimeMs)}`);
      }
      if (filter.side === 'BUY' || filter.side === 'SELL') {
        clauses.push(`side = '${filter.side}'`);
      }
      if (typeof filter.minQty === 'number' && filter.minQty > 0) {
        clauses.push(`qty >= ${Number(filter.minQty)}`);
      }
      if (typeof filter.minQuoteValue === 'number' && filter.minQuoteValue > 0) {
        clauses.push(`quote_value >= ${Number(filter.minQuoteValue)}`);
      }
      const whereSql = clauses.join(' AND ');

      const parquetDir = path.join(this.parquetRootDir, 'time_sales', sanitizePathSegment(cleanInst));
      const pqInfo = listParquetFilesRecursive(parquetDir);

      let sourceSql = `SELECT * FROM time_sales WHERE ${whereSql}`;
      if (pqInfo.count > 0) {
        const globPattern = toDuckSqlPath(path.join(parquetDir, '*.parquet'));
        sourceSql = `
          SELECT DISTINCT * FROM (
            SELECT * FROM time_sales WHERE ${whereSql}
            UNION ALL
            SELECT * FROM read_parquet('${globPattern}') WHERE ${whereSql}
          )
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
      for (const [instKey, batch] of touchedLargeInsts.entries()) {
        const cached = this.largeOrderBoundsCache.get(instKey);
        if (!cached) {
          needsLargePrune = true;
          this.largeOrderBoundsCache.set(instKey, {
            minMs: Math.max(batch.minMs, batch.maxMs - this.rollingTickRetentionMs + 1),
            maxMs: batch.maxMs,
          });
        } else {
          const mergedMin = Math.min(cached.minMs, batch.minMs);
          const mergedMax = Math.max(cached.maxMs, batch.maxMs);
          if (mergedMax - mergedMin >= this.rollingTickRetentionMs) {
            needsLargePrune = true;
            cached.minMs = Math.max(mergedMin, mergedMax - this.rollingTickRetentionMs + 1);
          } else {
            cached.minMs = mergedMin;
          }
          cached.maxMs = mergedMax;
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

      await conn.run(`
        INSERT OR REPLACE INTO large_orders
        SELECT * FROM stage_large_orders;
        ${largePruneSql}
        DELETE FROM stage_large_orders;
      `);

      return events.length;
    });
  }

  public async queryLargeOrders(filter?: LargeOrderQueryFilter): Promise<LargeOrderEvent[]> {
    const limit = Math.max(1, Math.min(10_000, filter?.limit ?? 200));

    return this.withLock(async (conn) => {
      const clauses: string[] = ['1=1'];
      if (filter?.instrumentId) {
        clauses.push(`instrument_id = '${escapeSqlLiteral(filter.instrumentId.trim().toUpperCase())}'`);
      }
      if (typeof filter?.startTimeMs === 'number' && filter.startTimeMs > 0) {
        clauses.push(`timestamp_ms >= ${Math.trunc(filter.startTimeMs)}`);
      }
      if (typeof filter?.endTimeMs === 'number' && filter.endTimeMs > 0) {
        clauses.push(`timestamp_ms <= ${Math.trunc(filter.endTimeMs)}`);
      }
      if (filter?.side === 'BUY' || filter?.side === 'SELL') {
        clauses.push(`side = '${filter.side}'`);
      }
      if (typeof filter?.minNotionalValue === 'number' && filter.minNotionalValue > 0) {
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
      typeof options?.pruneBeforeMs === 'number' && options.pruneBeforeMs > 0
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

        await conn.run(
          `COPY (SELECT * FROM candles WHERE ${cond} ORDER BY open_time_ms ASC)
           TO '${toDuckSqlPath(outFile)}' (FORMAT PARQUET, COMPRESSION ZSTD);`,
        );
        exportedFiles.push(outFile);

        if (cutoffClause !== null) {
          const cntRes = await conn.runAndReadAll(`SELECT COUNT(*) AS c FROM candles WHERE ${cond}`);
          prunedRows += Number(cntRes.getRowObjects()[0]?.c ?? 0);
          await conn.run(`DELETE FROM candles WHERE ${cond}`);
        }
      }

      // 2. Archive Time & Sales partitioned by instrument_id
      const tsGroups = (
        await conn.runAndReadAll(
          cutoffClause !== null
            ? `SELECT DISTINCT instrument_id FROM time_sales WHERE timestamp_ms < ${cutoffClause}`
            : `SELECT DISTINCT instrument_id FROM time_sales`,
        )
      ).getRowObjects();

      for (const g of tsGroups) {
        const inst = String(g.instrument_id);
        const targetDir = path.join(this.parquetRootDir, 'time_sales', sanitizePathSegment(inst));
        fs.mkdirSync(targetDir, { recursive: true });
        const outFile = path.join(targetDir, `part-${stamp}-${++this.parquetSeq}.parquet`);
        const cond =
          cutoffClause !== null
            ? `instrument_id = '${escapeSqlLiteral(inst)}' AND timestamp_ms < ${cutoffClause}`
            : `instrument_id = '${escapeSqlLiteral(inst)}'`;

        await conn.run(
          `COPY (SELECT * FROM time_sales WHERE ${cond} ORDER BY timestamp_ms ASC)
           TO '${toDuckSqlPath(outFile)}' (FORMAT PARQUET, COMPRESSION ZSTD);`,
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
        await conn.run(
          `COPY (SELECT * FROM large_orders WHERE ${loCond} ORDER BY timestamp_ms ASC)
           TO '${toDuckSqlPath(outFile)}' (FORMAT PARQUET, COMPRESSION ZSTD);`,
        );
        exportedFiles.push(outFile);

        if (cutoffClause !== null) {
          prunedRows += Number(loCountRow?.c ?? 0);
          await conn.run(`DELETE FROM large_orders WHERE ${loCond}`);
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
          AND source NOT IN ('dukascopy_ecn', 'exness_rest_gateway', 'exness_live_1s', 'binance_rest'))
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

        const countRow = (
          await conn.runAndReadAll(
            `SELECT COUNT(*) AS c FROM candles WHERE timeframe = $tf AND provider <> 'FYERS' AND (open_time_ms % $bucket) <> 0`,
            { tf, bucket: bucketMs },
          )
        ).getRowObjects()[0];
        const badCount = Number(countRow?.c ?? 0);
        if (badCount > 0) {
          await conn.run(
            `DELETE FROM candles WHERE timeframe = $tf AND provider <> 'FYERS' AND (open_time_ms % $bucket) <> 0`,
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
            (SELECT COUNT(*) FROM large_orders) AS lo_rows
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
        parquetFilesCount: disk.parquetFilesCount,
        parquetTotalBytes: disk.parquetTotalBytes,
      };
    });
  }
}
