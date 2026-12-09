/**
 * Unified 3-Tier Local Storage Engine Coordinator (`StorageEngine`):
 *
 *  - Tier 1 (RAM): `MarketHotCache` — O(1) Circular Ring-Buffers for active Candles, Time & Sales, Large Orders, Quotes
 *  - Tier 2 (OLTP): `SqliteAppStore` — Native `node:sqlite` in WAL mode for Settings, Watchlists, Drawings, Alerts, Orders
 *  - Tier 3 (OLAP): `DuckDbMarketStore` — `@duckdb/node-api` + ZSTD Apache Parquet for Candles, Time & Sales, Large Orders
 *
 * Write Path:
 *   Incoming market events update `MarketHotCache` synchronously (< 0.05 ms) so UI reads are instant,
 *   while an async micro-batch buffer flushes batches to DuckDB without blocking the main thread.
 *
 * Read Path:
 *   Recent unfiltered reads hit `MarketHotCache` in O(1); cache misses or historical range/filter queries
 *   transparently fall through to DuckDB + Parquet (including automatic 1m -> higher timeframe SQL resampling).
 */

import path from 'node:path';
import { DuckDbMarketStore } from './duckdb-market-store';
import {
  MarketHotCache,
  MarketHotCacheOptions,
} from './hot-ring-buffer';
import { SqliteAppStore } from './sqlite-app-store';
import type {
  CandleQueryFilter,
  LargeOrderEvent,
  LargeOrderQueryFilter,
  StorageDiskSizeSummary,
  StoredCandle,
  StorageTelemetry,
  TimeSalesQueryFilter,
  TimeSalesTick,
} from './types';

export interface StorageEngineOptions {
  baseDir: string;
  sqliteDbPath?: string;
  duckDbPath?: string;
  parquetRootDir?: string;
  flushIntervalMs?: number;
  maxBatchSize?: number;
  duckDbThreads?: number;
  hotCache?: MarketHotCacheOptions;
  rollingIntradayRetentionMs?: number;
  rollingTickRetentionMs?: number;
  rollingDailyPlusRetentionMs?: number;
}

export class StorageEngine {
  public readonly baseDir: string;
  public readonly hotCache: MarketHotCache;
  public readonly appStore: SqliteAppStore;
  public readonly marketStore: DuckDbMarketStore;

  private readonly flushIntervalMs: number;
  private readonly maxBatchSize: number;
  private readonly maxPendingBufferSize = 25_000;

  private pendingCandles: StoredCandle[] = [];
  private pendingTicks: TimeSalesTick[] = [];
  private pendingLargeOrders: LargeOrderEvent[] = [];

  private flushTimer: NodeJS.Timeout | null = null;
  private checkpointTimer: NodeJS.Timeout | null = null;
  private flushInFlight: Promise<void> | null = null;
  private flushesCompleted = 0;
  private started = false;
  private cachedSizeSummary: StorageDiskSizeSummary | null = null;

  constructor(options: StorageEngineOptions) {
    this.baseDir = options.baseDir;
    const sqlitePath = options.sqliteDbPath ?? path.join(this.baseDir, 'app_state.sqlite3');
    const duckPath = options.duckDbPath ?? path.join(this.baseDir, 'market_analytics.duckdb');
    const parquetDir = options.parquetRootDir ?? path.join(this.baseDir, 'parquet');

    this.flushIntervalMs = Math.max(25, options.flushIntervalMs ?? 500);
    this.maxBatchSize = Math.max(50, options.maxBatchSize ?? 500);

    this.hotCache = new MarketHotCache(options.hotCache);
    this.appStore = new SqliteAppStore(sqlitePath);
    this.marketStore = new DuckDbMarketStore({
      dbPath: duckPath,
      parquetRootDir: parquetDir,
      threads: options.duckDbThreads ?? 2,
      rollingIntradayRetentionMs: options.rollingIntradayRetentionMs,
      rollingTickRetentionMs: options.rollingTickRetentionMs,
      rollingDailyPlusRetentionMs: options.rollingDailyPlusRetentionMs,
    });
  }

  public async start(): Promise<void> {
    if (this.started) return;
    this.appStore.open();
    await this.marketStore.open();
    this.started = true;

    // One-time automatic purge of legacy Yahoo Finance Exness/FYERS candles & Parquet archives -> fresh Dukascopy Swiss ECN data
    try {
      const mig = this.appStore.getSetting('migration_purged_legacy_yahoo_v2');
      if (!mig.value || mig.value.done !== true) {
        await this.marketStore.purgeLegacyYahooExnessCandles();
        this.appStore.saveSetting('migration_purged_legacy_yahoo_v2', { done: true, at: new Date().toISOString() }, 'system');
      }
    } catch {
      // Non-fatal — retry on next startup
    }

    // One-time automatic purge of off-grid legacy custom timeframe rows (e.g. v0.2.0-beta.2 1m rows stored under 20m)
    try {
      const migCustom = this.appStore.getSetting('migration_purge_offgrid_custom_tf_v1');
      if (!migCustom.value || migCustom.value.done !== true) {
        await this.marketStore.purgeOffGridCustomTimeframeCandles();
        this.appStore.saveSetting(
          'migration_purge_offgrid_custom_tf_v1',
          { done: true, at: new Date().toISOString() },
          'system',
        );
      }
    } catch {
      // Non-fatal — retry on next startup
    }

    this.flushTimer = setInterval(() => {
      void this.flushWriteBuffer().catch(() => {
        // Re-queued safely inside flushWriteBuffer
      });
    }, this.flushIntervalMs);
    if (typeof (this.flushTimer as { unref?: () => void }).unref === 'function') {
      (this.flushTimer as { unref: () => void }).unref();
    }

    // Periodic passive WAL checkpoint every 5 minutes so .wal files never grow unbounded in long sessions
    this.checkpointTimer = setInterval(() => {
      this.appStore.checkpointPassive();
      void this.marketStore.checkpoint().catch(() => {});
    }, 300_000);
    if (typeof (this.checkpointTimer as { unref?: () => void }).unref === 'function') {
      (this.checkpointTimer as { unref: () => void }).unref();
    }
  }

  public isStarted(): boolean {
    return this.started;
  }

  public async stop(): Promise<void> {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.checkpointTimer) {
      clearInterval(this.checkpointTimer);
      this.checkpointTimer = null;
    }
    try {
      await this.flushWriteBuffer();
    } catch {
      // Best-effort final flush before shutdown
    }
    await this.marketStore.close();
    this.appStore.close();
    this.cachedSizeSummary = null;
    this.started = false;
  }

  public resetHotCache(): void {
    this.hotCache.clearAll();
    this.cachedSizeSummary = null;
  }

  // ---------------------------------------------------------------------------
  // Write Path (Instant Ring-Buffer + Async Micro-Batch DuckDB Flush)
  // ---------------------------------------------------------------------------

  public ingestCandles(candles: readonly StoredCandle[]): void {
    if (candles.length === 0) return;
    this.hotCache.upsertCandlesBatch(candles);
    for (const c of candles) {
      this.pendingCandles.push(c);
    }
    if (this.pendingCandles.length > this.maxPendingBufferSize) {
      this.pendingCandles.splice(0, this.pendingCandles.length - this.maxPendingBufferSize);
    }
    if (this.pendingCandles.length >= this.maxBatchSize) {
      void this.flushWriteBuffer().catch(() => {});
    }
  }

  public ingestTimeSales(
    ticks: readonly TimeSalesTick[],
    options?: { autoDetectLargeOrderThreshold?: number },
  ): void {
    if (ticks.length === 0) return;
    this.hotCache.pushTicksBatch(ticks);
    const threshold = options?.autoDetectLargeOrderThreshold;

    for (const t of ticks) {
      const normalized: TimeSalesTick = {
        ...t,
        quoteValue: t.quoteValue ?? t.price * t.qty,
      };
      this.pendingTicks.push(normalized);

      if (typeof threshold === 'number' && threshold > 0 && normalized.quoteValue >= threshold) {
        const whaleEvt: LargeOrderEvent = {
          eventId: `whale:${normalized.instrumentId}:${normalized.timestampMs}:${normalized.tradeId}`,
          instrumentId: normalized.instrumentId,
          symbol: normalized.symbol,
          provider: normalized.provider,
          timestampMs: normalized.timestampMs,
          price: normalized.price,
          qty: normalized.qty,
          notionalValue: normalized.quoteValue,
          side: normalized.side,
          eventType: 'WHALE_TRADE',
          thresholdUsed: threshold,
        };
        this.hotCache.pushLargeOrder(whaleEvt);
        this.pendingLargeOrders.push(whaleEvt);
      }
    }

    if (this.pendingTicks.length > this.maxPendingBufferSize) {
      this.pendingTicks.splice(0, this.pendingTicks.length - this.maxPendingBufferSize);
    }
    if (this.pendingLargeOrders.length > this.maxPendingBufferSize) {
      this.pendingLargeOrders.splice(0, this.pendingLargeOrders.length - this.maxPendingBufferSize);
    }
    if (this.pendingTicks.length >= this.maxBatchSize) {
      void this.flushWriteBuffer().catch(() => {});
    }
  }

  public ingestLargeOrders(events: readonly LargeOrderEvent[]): void {
    if (events.length === 0) return;
    this.hotCache.pushLargeOrdersBatch(events);
    for (const ev of events) {
      this.pendingLargeOrders.push(ev);
    }
    if (this.pendingLargeOrders.length > this.maxPendingBufferSize) {
      this.pendingLargeOrders.splice(0, this.pendingLargeOrders.length - this.maxPendingBufferSize);
    }
    if (this.pendingLargeOrders.length >= this.maxBatchSize) {
      void this.flushWriteBuffer().catch(() => {});
    }
  }

  /** Deterministically drain all queued market writes into DuckDB (safe under concurrent callers). */
  public async flushWriteBuffer(): Promise<void> {
    while (this.flushInFlight) {
      try {
        await this.flushInFlight;
      } catch {
        break;
      }
    }
    if (
      this.pendingCandles.length === 0 &&
      this.pendingTicks.length === 0 &&
      this.pendingLargeOrders.length === 0
    ) {
      return;
    }

    const doFlush = async () => {
      const candlesBatch = this.pendingCandles.splice(0, this.pendingCandles.length);
      const ticksBatch = this.pendingTicks.splice(0, this.pendingTicks.length);
      const largeOrdersBatch = this.pendingLargeOrders.splice(0, this.pendingLargeOrders.length);

      let candlesFlushed = false;
      let ticksFlushed = false;
      let largeFlushed = false;
      try {
        if (candlesBatch.length > 0) {
          await this.marketStore.upsertCandlesBatch(candlesBatch);
        }
        candlesFlushed = true;
        if (ticksBatch.length > 0) {
          await this.marketStore.insertTimeSalesBatch(ticksBatch);
        }
        ticksFlushed = true;
        if (largeOrdersBatch.length > 0) {
          await this.marketStore.insertLargeOrdersBatch(largeOrdersBatch);
        }
        largeFlushed = true;
        this.flushesCompleted += 1;
      } catch (err) {
        if (!candlesFlushed && candlesBatch.length > 0) {
          this.pendingCandles = [...candlesBatch, ...this.pendingCandles].slice(-this.maxPendingBufferSize);
        }
        if (!ticksFlushed && ticksBatch.length > 0) {
          this.pendingTicks = [...ticksBatch, ...this.pendingTicks].slice(-this.maxPendingBufferSize);
        }
        if (!largeFlushed && largeOrdersBatch.length > 0) {
          this.pendingLargeOrders = [...largeOrdersBatch, ...this.pendingLargeOrders].slice(-this.maxPendingBufferSize);
        }
        throw err;
      }
    };

    this.flushInFlight = doFlush().finally(() => {
      this.flushInFlight = null;
    });
    await this.flushInFlight;
  }

  // ---------------------------------------------------------------------------
  // Read Path (Tier 1 Ring-Buffer -> Tier 3 DuckDB + Parquet + 1m Resampler)
  // ---------------------------------------------------------------------------

  public async getCandles(filter: CandleQueryFilter): Promise<{
    candles: StoredCandle[];
    source: 'ring_buffer' | 'duckdb' | 'duckdb_resampled';
  }> {
    const isUnboundedRecent =
      (!filter.startTimeMs || filter.startTimeMs <= 0) &&
      (!filter.endTimeMs || filter.endTimeMs <= 0);
    const limit = filter.limit ?? 500;

    if (isUnboundedRecent && this.hotCache.hasCandleSeries(filter.instrumentId, filter.timeframe)) {
      const cached = this.hotCache.getRecentCandles(filter.instrumentId, filter.timeframe, limit);
      if (cached) {
        if (this.hotCache.isCandleSeriesHydrated(filter.instrumentId, filter.timeframe) || cached.length >= limit) {
          return { candles: cached, source: 'ring_buffer' };
        }
        // First read on an unhydrated partial ring-buffer: check DuckDB/Parquet for any older history
        // WITHOUT forcing a synchronous write flush, and merge if historical bars exist.
        const historicalRows = await this.marketStore.queryCandles(filter);
        if (historicalRows.length === 0) {
          this.hotCache.markCandleSeriesHydrated(filter.instrumentId, filter.timeframe);
          return { candles: cached, source: 'ring_buffer' };
        }
        this.hotCache.upsertCandlesBatch(historicalRows);
        this.hotCache.markCandleSeriesHydrated(filter.instrumentId, filter.timeframe);
        const merged = this.hotCache.getRecentCandles(filter.instrumentId, filter.timeframe, limit) ?? historicalRows;
        return { candles: merged, source: 'duckdb' };
      }
    } else if (!isUnboundedRecent && this.pendingCandles.length === 0) {
      const ramSlice = this.hotCache.getCandlesInRange(
        filter.instrumentId,
        filter.timeframe,
        filter.startTimeMs,
        filter.endTimeMs,
        limit,
      );
      if (ramSlice) {
        return { candles: ramSlice, source: 'ring_buffer' };
      }
    }

    if (this.pendingCandles.length > 0) {
      await this.flushWriteBuffer();
    }

    let rows = await this.marketStore.queryCandles(filter);
    let source: 'duckdb' | 'duckdb_resampled' = 'duckdb';

    // Automatic DuckDB vectorized resampling fallback from 1m bars if higher timeframe isn't pre-stored
    if (rows.length === 0 && filter.timeframe !== '1m') {
      rows = await this.marketStore.resampleCandlesFrom1m(filter);
      if (rows.length > 0) {
        source = 'duckdb_resampled';
      }
    }

    if (isUnboundedRecent) {
      if (rows.length > 0) {
        this.hotCache.upsertCandlesBatch(rows);
      }
      this.hotCache.markCandleSeriesHydrated(filter.instrumentId, filter.timeframe);
      const merged = this.hotCache.getRecentCandles(filter.instrumentId, filter.timeframe, limit);
      if (merged && merged.length > 0) {
        return { candles: merged, source };
      }
    }

    return { candles: rows, source };
  }

  public async getTimeSales(filter: TimeSalesQueryFilter): Promise<{
    ticks: TimeSalesTick[];
    source: 'ring_buffer' | 'duckdb';
  }> {
    const isSimpleRecent =
      !filter.startTimeMs &&
      !filter.endTimeMs &&
      !filter.side &&
      !filter.minQty &&
      !filter.minQuoteValue;
    const limit = filter.limit ?? 200;

    if (isSimpleRecent) {
      const cached = this.hotCache.getRecentTicks(filter.instrumentId, limit);
      if (cached) {
        if (this.hotCache.isTickStreamHydrated(filter.instrumentId) || cached.length >= limit) {
          return { ticks: cached, source: 'ring_buffer' };
        }
        const historicalTicks = await this.marketStore.queryTimeSales(filter);
        this.hotCache.markTickStreamHydrated(filter.instrumentId);
        if (historicalTicks.length === 0) {
          return { ticks: cached, source: 'ring_buffer' };
        }
        const seen = new Set(cached.map((t) => `${t.timestampMs}:${t.tradeId}`));
        const combined = [...cached];
        for (const ht of historicalTicks) {
          const id = `${ht.timestampMs}:${ht.tradeId}`;
          if (!seen.has(id)) {
            seen.add(id);
            combined.push(ht);
          }
        }
        combined.sort((a, b) => b.timestampMs - a.timestampMs);
        return { ticks: combined.slice(0, limit), source: 'duckdb' };
      }
    }

    if (this.pendingTicks.length > 0) {
      await this.flushWriteBuffer();
    }
    const ticks = await this.marketStore.queryTimeSales(filter);
    if (isSimpleRecent) {
      this.hotCache.markTickStreamHydrated(filter.instrumentId);
    }
    return { ticks, source: 'duckdb' };
  }

  public async getLargeOrders(filter?: LargeOrderQueryFilter): Promise<{
    events: LargeOrderEvent[];
    source: 'ring_buffer' | 'duckdb';
  }> {
    const isSimpleRecent =
      !filter?.startTimeMs &&
      !filter?.endTimeMs &&
      !filter?.side &&
      !filter?.minNotionalValue &&
      !filter?.eventType;
    const limit = filter?.limit ?? 200;
    const isHydrated = this.hotCache.isLargeOrderStreamHydrated(filter?.instrumentId);

    if (isSimpleRecent) {
      const cached = this.hotCache.getRecentLargeOrders(filter?.instrumentId, limit);
      if (cached) {
        if (isHydrated || cached.length >= limit) {
          return { events: cached, source: 'ring_buffer' };
        }
        const historicalEvents = await this.marketStore.queryLargeOrders(filter);
        this.hotCache.markLargeOrderStreamHydrated(filter?.instrumentId);
        if (historicalEvents.length === 0) {
          return { events: cached, source: 'ring_buffer' };
        }
        const seen = new Set(cached.map((ev) => ev.eventId));
        const combined = [...cached];
        for (const hev of historicalEvents) {
          if (!seen.has(hev.eventId)) {
            seen.add(hev.eventId);
            combined.push(hev);
          }
        }
        combined.sort((a, b) => b.timestampMs - a.timestampMs);
        return { events: combined.slice(0, limit), source: 'duckdb' };
      }
    }

    if (this.pendingLargeOrders.length > 0) {
      await this.flushWriteBuffer();
    }
    const events = await this.marketStore.queryLargeOrders(filter);
    if (isSimpleRecent) {
      this.hotCache.markLargeOrderStreamHydrated(filter?.instrumentId);
    }
    return { events, source: 'duckdb' };
  }

  public async archiveToParquet(options?: { pruneBeforeMs?: number }) {
    await this.flushWriteBuffer();
    this.cachedSizeSummary = null;
    return this.marketStore.archiveToParquet(options);
  }

  /**
   * Fast cached disk-footprint summary across SQLite (+ WAL/SHM), DuckDB (+ WAL), and ZSTD Parquet.
   * Executes zero SQL queries so StatusBar polling costs < 0.1 ms.
   */
  public getDatabaseSizeSummary(cacheTtlMs = 5_000): StorageDiskSizeSummary {
    const now = Date.now();
    if (this.cachedSizeSummary && cacheTtlMs > 0 && now - this.cachedSizeSummary.updatedAtMs < cacheTtlMs) {
      return this.cachedSizeSummary;
    }
    const sq = this.appStore.getDiskUsageBytes();
    const duck = this.marketStore.getDiskUsage(cacheTtlMs);
    const sqliteBytes = sq.totalBytes;
    const duckdbBytes = duck.dbSizeBytes + duck.walSizeBytes;
    const parquetBytes = duck.parquetTotalBytes;
    this.cachedSizeSummary = {
      totalBytes: sqliteBytes + duckdbBytes + parquetBytes,
      sqliteBytes,
      duckdbBytes,
      parquetBytes,
      parquetFilesCount: duck.parquetFilesCount,
      updatedAtMs: now,
    };
    return this.cachedSizeSummary;
  }

  public async getTelemetry(): Promise<StorageTelemetry> {
    const sqlite = this.appStore.stats();
    const duckdb = await this.marketStore.stats();
    const hotCache = this.hotCache.stats();

    return {
      sqlite,
      duckdb,
      hotCache,
      writeBuffer: {
        pendingCandles: this.pendingCandles.length,
        pendingTicks: this.pendingTicks.length,
        pendingLargeOrders: this.pendingLargeOrders.length,
        flushesCompleted: this.flushesCompleted,
      },
    };
  }
}
