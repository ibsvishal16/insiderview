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

import fs from 'node:fs';
import path from 'node:path';
import { DuckDbMarketStore } from './duckdb-market-store';
import {
  MarketHotCache,
  MarketHotCacheOptions,
} from './hot-ring-buffer';
import { SqliteAppStore } from './sqlite-app-store';
import { TickTapeJournal } from './tick-tape-journal';
import type {
  CandleQueryFilter,
  FootprintClusterQueryFilter,
  InstrumentPurgeResult,
  LargeOrderEvent,
  LargeOrderQueryFilter,
  StorageDiskSizeSummary,
  StorageInventoryReport,
  StorageQuotaEnforcementResult,
  StoredCandle,
  StoredFootprintCluster,
  StorageTelemetry,
  TimeSalesQueryFilter,
  TimeSalesTick,
  WorkspaceBackupResult,
} from './types';

export const FIXED_STORAGE_DISK_QUOTA_GB = 30;
export const DEFAULT_STORAGE_DISK_QUOTA_GB = FIXED_STORAGE_DISK_QUOTA_GB;
export const MIN_STORAGE_DISK_QUOTA_GB = FIXED_STORAGE_DISK_QUOTA_GB;
export const MAX_STORAGE_DISK_QUOTA_GB = FIXED_STORAGE_DISK_QUOTA_GB;
const BYTES_PER_GB = 1024 * 1024 * 1024;
const QUOTA_SETTING_KEY = 'storage_disk_quota_gb';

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
  /** Enable crash-safe append-only tick tape NDJSON WAL journal (default: true for disk-backed stores). */
  enableTickJournal?: boolean;
  /** Enable atomic SQLite rolling backup on boot (default: true for disk-backed stores). */
  enableBootBackup?: boolean;
}

export class StorageEngine {
  public readonly baseDir: string;
  public readonly hotCache: MarketHotCache;
  public readonly appStore: SqliteAppStore;
  public readonly marketStore: DuckDbMarketStore;
  public readonly tickJournal: TickTapeJournal;

  private readonly flushIntervalMs: number;
  private readonly maxBatchSize: number;
  private readonly maxPendingBufferSize = 25_000;
  private readonly enableBootBackup: boolean;

  private pendingCandles: StoredCandle[] = [];
  private pendingTicks: TimeSalesTick[] = [];
  private pendingLargeOrders: LargeOrderEvent[] = [];

  private flushTimer: NodeJS.Timeout | null = null;
  private checkpointTimer: NodeJS.Timeout | null = null;
  private maintenanceTimer: NodeJS.Timeout | null = null;
  private flushInFlight: Promise<void> | null = null;
  private checkpointInFlight: Promise<void> | null = null;
  private maintenanceInFlight: Promise<void> | null = null;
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
    this.enableBootBackup = options.enableBootBackup ?? sqlitePath !== ':memory:';

    this.hotCache = new MarketHotCache(options.hotCache);
    this.appStore = new SqliteAppStore(sqlitePath);
    this.tickJournal = new TickTapeJournal({
      baseDir: this.baseDir,
      enabled: options.enableTickJournal ?? duckPath !== ':memory:',
    });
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
    if (this.enableBootBackup && this.appStore.shouldAllowBootBackup()) {
      this.appStore.createVerifiedBackup(3);
    }
    await this.marketStore.open();
    this.started = true;

    // Crash-safe Tick Tape WAL replay: recover any ticks captured before an unclean exit or DuckDB WAL reset
    if (this.tickJournal.isEnabled()) {
      try {
        const recovered = this.tickJournal.readAllPendingTicks();
        if (recovered.ticks.length > 0) {
          this.hotCache.pushTicksBatch(recovered.ticks);
          await this.marketStore.insertTimeSalesBatch(recovered.ticks);
          const checkpointOk = await this.marketStore.checkpoint();
          if (checkpointOk) {
            this.tickJournal.commitFiles(recovered.files);
          }
        } else if (recovered.files.length > 0) {
          this.tickJournal.commitFiles(recovered.files);
        }
      } catch {
        // Keep journal files intact on replay error so next boot can retry
      }
    }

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
      void this.checkpointAndCommitTickJournal().catch(() => {});
    }, 300_000);
    if (typeof (this.checkpointTimer as { unref?: () => void }).unref === 'function') {
      (this.checkpointTimer as { unref: () => void }).unref();
    }

    // Periodic 30-minute cold-tier maintenance: roll old ticks to daily ZSTD Parquet & enforce disk quota
    this.maintenanceTimer = setInterval(() => {
      void this.runPeriodicMaintenance().catch(() => {});
    }, 30 * 60_000);
    if (typeof (this.maintenanceTimer as { unref?: () => void }).unref === 'function') {
      (this.maintenanceTimer as { unref: () => void }).unref();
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
    if (this.maintenanceTimer) {
      clearInterval(this.maintenanceTimer);
      this.maintenanceTimer = null;
    }
    try {
      if (this.maintenanceInFlight) {
        await this.maintenanceInFlight;
      }
      if (this.checkpointInFlight) {
        await this.checkpointInFlight;
      }
      await this.flushWriteBuffer();
      await this.checkpointAndCommitTickJournal();
    } catch {
      // Best-effort final flush & journal commit before shutdown
    }
    this.tickJournal.flushNow({ fsync: true });
    await this.marketStore.close();
    this.appStore.close();
    this.cachedSizeSummary = null;
    this.started = false;
  }

  /**
   * Race-free DuckDB checkpoint + tick journal commit:
   * Rotates the active NDJSON tick journal BEFORE flushing/checkpointing so any concurrent
   * ticks arriving during async DuckDB I/O land in a fresh active segment and are never deleted.
   */
  public async checkpointAndCommitTickJournal(): Promise<void> {
    if (!this.started) return;
    if (this.checkpointInFlight) {
      await this.checkpointInFlight;
      return;
    }
    const run = (async () => {
      const rotated = this.tickJournal.rotateForCheckpoint();
      await this.flushWriteBuffer();
      const checkpointOk = await this.marketStore.checkpoint();
      if (rotated && checkpointOk) {
        this.tickJournal.commitFiles([rotated]);
      }
    })().finally(() => {
      this.checkpointInFlight = null;
    });
    this.checkpointInFlight = run;
    await run;
  }

  /**
   * Bulk-persist historical archived ticks (e.g. Dukascopy `.bi5` archives) directly into
   * DuckDB in chunks without bloating the live crash-WAL journal or hitting the 25k live buffer cap.
   */
  public async persistHistoricalTicksBulk(ticks: readonly TimeSalesTick[]): Promise<void> {
    if (!this.started || ticks.length === 0) return;
    const chunkSize = 5_000;
    for (let i = 0; i < ticks.length; i += chunkSize) {
      const slice = ticks.slice(i, i + chunkSize);
      await this.marketStore.insertTimeSalesBatch(slice);
    }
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
    options?: { autoDetectLargeOrderThreshold?: number; skipJournal?: boolean },
  ): void {
    if (ticks.length === 0) return;
    this.hotCache.pushTicksBatch(ticks);
    const threshold = options?.autoDetectLargeOrderThreshold;

    const normalizedBatch: TimeSalesTick[] = [];
    for (const t of ticks) {
      const normalized: TimeSalesTick = {
        ...t,
        quoteValue: t.quoteValue ?? t.price * t.qty,
      };
      normalizedBatch.push(normalized);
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

    // Micro-batched durable WAL journal write (skippable for historical archive replays)
    if (!options?.skipJournal) {
      this.tickJournal.appendTicks(normalizedBatch);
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

    // Automatic DuckDB vectorized resampling fallback from 1h (multi-hour) or 1m (sub-hour) bars
    if (rows.length === 0 && filter.timeframe !== '1m' && filter.timeframe !== '1h') {
      const from1h = await this.marketStore.resampleCandlesFrom1h(filter);
      if (from1h.length > 0) {
        rows = from1h;
        source = 'duckdb_resampled';
      } else {
        rows = await this.marketStore.resampleCandlesFrom1m(filter);
        if (rows.length > 0) {
          source = 'duckdb_resampled';
        }
      }
    } else if (rows.length === 0 && filter.timeframe === '1h') {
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

  public async upsertFootprintClusters(clusters: readonly StoredFootprintCluster[]): Promise<number> {
    if (!this.started || clusters.length === 0) return 0;
    this.cachedSizeSummary = null;
    return this.marketStore.upsertFootprintClustersBatch(clusters);
  }

  public async getFootprintClusters(filter: FootprintClusterQueryFilter): Promise<StoredFootprintCluster[]> {
    if (!this.started) return [];
    return this.marketStore.queryFootprintClusters(filter);
  }

  public async clearFootprintClusters(instrumentId?: string): Promise<number> {
    if (!this.started) return 0;
    this.cachedSizeSummary = null;
    return this.marketStore.clearFootprintClusters(instrumentId);
  }

  public async compactAndArchiveStorage(options?: { pruneOlderThanDays?: number }): Promise<{
    exportedFiles: number;
    prunedRows: number;
    evictedQuotaFiles: number;
    totalBytesAfter: number;
  }> {
    if (!this.started) {
      return { exportedFiles: 0, prunedRows: 0, evictedQuotaFiles: 0, totalBytesAfter: 0 };
    }
    await this.flushWriteBuffer();
    const rawDays = options?.pruneOlderThanDays;
    const days = typeof rawDays === 'number' && Number.isFinite(rawDays) ? Math.max(1, rawDays) : 14;
    const pruneBeforeMs = Date.now() - days * 86_400_000;
    const archived = await this.marketStore.archiveToParquet({ pruneBeforeMs });
    await this.enforceRollingWindowRollover();
    const quotaRes = await this.enforceDiskQuota();
    this.appStore.checkpointPassive();
    await this.checkpointAndCommitTickJournal();
    this.cachedSizeSummary = null;
    const summary = this.getDatabaseSizeSummary(0);
    return {
      exportedFiles: archived.exportedFiles.length,
      prunedRows: archived.prunedRows,
      evictedQuotaFiles: quotaRes.evictedFiles,
      totalBytesAfter: summary.totalBytes,
    };
  }

  public async archiveToParquet(options?: { pruneBeforeMs?: number }) {
    await this.flushWriteBuffer();
    this.cachedSizeSummary = null;
    return this.marketStore.archiveToParquet(options);
  }

  public getStorageQuotaGb(): number {
    return FIXED_STORAGE_DISK_QUOTA_GB;
  }

  public async setStorageQuotaGb(_quotaGb: number): Promise<{
    quotaGb: number;
    quotaBytes: number;
    enforcement: StorageQuotaEnforcementResult;
  }> {
    const safeGb = FIXED_STORAGE_DISK_QUOTA_GB;
    this.appStore.saveSetting(
      QUOTA_SETTING_KEY,
      { quotaGb: safeGb, fixed: true, updatedAtMs: Date.now() },
      'storage',
    );
    const enforcement = await this.enforceDiskQuota(Math.trunc(safeGb * BYTES_PER_GB));
    return {
      quotaGb: safeGb,
      quotaBytes: Math.trunc(safeGb * BYTES_PER_GB),
      enforcement,
    };
  }

  public async enforceDiskQuota(overrideMaxBytes?: number): Promise<StorageQuotaEnforcementResult> {
    const quotaBytes =
      typeof overrideMaxBytes === 'number' && Number.isFinite(overrideMaxBytes) && overrideMaxBytes > 0
        ? Math.trunc(overrideMaxBytes)
        : Math.trunc(this.getStorageQuotaGb() * BYTES_PER_GB);
    if (!this.started) {
      return {
        enforced: false,
        quotaBytes,
        evictedFiles: 0,
        bytesFreed: 0,
        totalBytesBefore: 0,
        totalBytesAfter: 0,
      };
    }
    const sq = this.appStore.getDiskUsageBytes();
    const res = await this.marketStore.enforceDiskQuota(quotaBytes, sq.totalBytes);
    this.cachedSizeSummary = null;
    return res;
  }

  public async enforceRollingWindowRollover(options?: {
    nowMs?: number;
    forexOhlcDays?: number;
    intradayDays?: number;
    footprintDays?: number;
    largeOrderDays?: number;
    coldTickParquetDays?: number;
  }) {
    if (!this.started) {
      return {
        prunedCandles: 0,
        prunedFootprintClusters: 0,
        prunedLargeOrders: 0,
        prunedParquetFiles: 0,
        bytesFreed: 0,
      };
    }
    const res = await this.marketStore.enforceRollingWindowRollover(options);
    this.cachedSizeSummary = null;
    return res;
  }

  public async runPeriodicMaintenance(): Promise<void> {
    if (!this.started) return;
    if (this.maintenanceInFlight) return this.maintenanceInFlight;
    this.maintenanceInFlight = (async () => {
      try {
        await this.flushWriteBuffer();
        // Floor cutoff to UTC midnight so each completed UTC day archives ONCE instead of 48 tiny fragments/day
        const tickCutoffMs = Math.floor((Date.now() - 3 * 86_400_000) / 86_400_000) * 86_400_000;
        await this.marketStore.archiveTicksToDailyParquet({
          beforeMs: tickCutoffMs,
          pruneFromHot: true,
        });
        // FIFO rolling window rollover (30D intraday/BidAsk/FP/LargeOrders, 2Y Forex OHLC, 90D cold tick Parquet)
        await this.enforceRollingWindowRollover();
        await this.enforceDiskQuota();
        this.appStore.checkpointPassive();
        this.cachedSizeSummary = null;
      } finally {
        this.maintenanceInFlight = null;
      }
    })();
    return this.maintenanceInFlight;
  }

  public async getStorageInventoryReport(limit = 200): Promise<StorageInventoryReport> {
    const summary = this.getDatabaseSizeSummary(0);
    const quotaGb = this.getStorageQuotaGb();
    const quotaBytes = Math.trunc(quotaGb * BYTES_PER_GB);
    const usagePercent =
      quotaBytes > 0 ? Math.round((summary.totalBytes / quotaBytes) * 1000) / 10 : 0;
    const integrity = this.appStore.getIntegrityStatus();
    const journalStats = this.tickJournal.getStats();
    const symbols = this.started ? await this.marketStore.getSymbolStorageInventory(limit) : [];
    return {
      summary,
      quotaGb,
      quotaBytes,
      usagePercent,
      durability: {
        sqliteIntegrityOk: integrity.integrityOk,
        sqliteRestoredFromBackup: integrity.restoredFromBackup,
        sqliteLastBackupAtMs: integrity.lastBackupAtMs,
        sqliteBackupCount: integrity.backupCount,
        tickJournalEnabled: journalStats.enabled,
        tickJournalBytes: journalStats.sizeBytes,
        tickJournalAppendedCount: journalStats.appendedCount,
        tickJournalReplayedCount: journalStats.replayedCount,
        tickJournalChecksumVerifiedCount: journalStats.checksumVerifiedCount,
        tickJournalCorruptLinesSkipped: journalStats.corruptLinesSkipped,
        diskQuotaGb: quotaGb,
      },
      symbols,
    };
  }

  public async purgeInstrumentCache(instrumentId: string): Promise<InstrumentPurgeResult> {
    const normInst = instrumentId.trim().toUpperCase();
    // Wait for any in-flight flush or maintenance to settle first so spliced batches cannot re-insert purged rows
    if (this.maintenanceInFlight) {
      await this.maintenanceInFlight.catch(() => {});
    }
    if (this.flushInFlight) {
      await this.flushInFlight.catch(() => {});
    }
    // Drop any buffered writes for this instrument before purging
    this.pendingCandles = this.pendingCandles.filter((c) => c.instrumentId.trim().toUpperCase() !== normInst);
    this.pendingTicks = this.pendingTicks.filter((t) => t.instrumentId.trim().toUpperCase() !== normInst);
    this.pendingLargeOrders = this.pendingLargeOrders.filter((e) => e.instrumentId.trim().toUpperCase() !== normInst);
    this.hotCache.clearInstrument(normInst);
    // Also remove from pending crash-recovery WAL so a crash after purge never resurrects deleted ticks
    this.tickJournal.purgeInstrument(normInst);
    if (!this.started) {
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
    const result = await this.marketStore.purgeInstrumentCache(normInst);
    this.cachedSizeSummary = null;
    return result;
  }

  public createVerifiedWorkspaceBackup(maxBackups = 5): WorkspaceBackupResult {
    const createdAtMs = Date.now();
    try {
      this.appStore.checkpointPassive();
      const backupPath = this.appStore.createVerifiedBackup(maxBackups);
      const integrity = this.appStore.getIntegrityStatus();
      if (!backupPath) {
        return {
          success: false,
          backupPath: null,
          sizeBytes: 0,
          backupCount: integrity.backupCount,
          createdAtMs,
          error: 'SQLite backup verification failed or database is in-memory.',
        };
      }
      let sizeBytes = 0;
      try {
        sizeBytes = fs.statSync(backupPath).size;
      } catch {
        sizeBytes = 0;
      }
      return {
        success: true,
        backupPath,
        sizeBytes,
        backupCount: integrity.backupCount,
        createdAtMs,
      };
    } catch (err) {
      const integrity = this.appStore.getIntegrityStatus();
      return {
        success: false,
        backupPath: null,
        sizeBytes: 0,
        backupCount: integrity.backupCount,
        createdAtMs,
        error: err instanceof Error ? err.message : String(err),
      };
    }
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
    const integrity = this.appStore.getIntegrityStatus();
    const journalStats = this.tickJournal.getStats();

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
      durability: {
        sqliteIntegrityOk: integrity.integrityOk,
        sqliteRestoredFromBackup: integrity.restoredFromBackup,
        sqliteLastBackupAtMs: integrity.lastBackupAtMs,
        sqliteBackupCount: integrity.backupCount,
        tickJournalEnabled: journalStats.enabled,
        tickJournalBytes: journalStats.sizeBytes,
        tickJournalAppendedCount: journalStats.appendedCount,
        tickJournalReplayedCount: journalStats.replayedCount,
        tickJournalChecksumVerifiedCount: journalStats.checksumVerifiedCount,
        tickJournalCorruptLinesSkipped: journalStats.corruptLinesSkipped,
        diskQuotaGb: this.getStorageQuotaGb(),
      },
    };
  }
}
