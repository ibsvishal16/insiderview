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
import {
  type CandleQualityGateStats,
  sanitizeSeriesBatchBeforeStorage,
} from './candle-quality-gate';
import {
  ContinuityWatermarkLedger,
  type SeriesContinuityWatermark,
} from './continuity-watermark';
import {
  getTimeframeDurationMs,
  resolveCanonicalBaseTimeframe,
} from '../feeds/timeframe-utils';
import type {
  CandleQueryFilter,
  DepthSnapshotQueryFilter,
  FootprintClusterQueryFilter,
  InstrumentPurgeResult,
  LargeOrderEvent,
  LargeOrderQueryFilter,
  StorageDiskSizeSummary,
  StorageInventoryReport,
  StorageQuotaEnforcementResult,
  StoredCandle,
  StoredDepthSnapshot,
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

type PendingBufferKind = 'candles' | 'ticks' | 'largeOrders' | 'depthSnapshots';

export class StorageEngine {
  public readonly baseDir: string;
  public readonly hotCache: MarketHotCache;
  public readonly appStore: SqliteAppStore;
  public readonly marketStore: DuckDbMarketStore;
  public readonly tickJournal: TickTapeJournal;
  public readonly continuityLedger: ContinuityWatermarkLedger;

  private readonly flushIntervalMs: number;
  private readonly maxBatchSize: number;
  private readonly maxPendingBufferSize = 25_000;
  private readonly enableBootBackup: boolean;

  private pendingCandles: StoredCandle[] = [];
  private pendingTicks: TimeSalesTick[] = [];
  private pendingLargeOrders: LargeOrderEvent[] = [];
  private pendingDepthSnapshots: StoredDepthSnapshot[] = [];

  private droppedWriteBufferCounts: Record<PendingBufferKind, number> = {
    candles: 0,
    ticks: 0,
    largeOrders: 0,
    depthSnapshots: 0,
  };
  private qualityGateTotals: CandleQualityGateStats = {
    droppedMalformed: 0,
    droppedClosedCalendar: 0,
    clampedSpikeWicks: 0,
    smoothedMixedGaps: 0,
  };
  private lastBufferDropWarnAtMs: Record<PendingBufferKind, number> = {
    candles: 0,
    ticks: 0,
    largeOrders: 0,
    depthSnapshots: 0,
  };
  private lastAsyncErrorLogAtMs = new Map<string, number>();

  private flushTimer: NodeJS.Timeout | null = null;
  private checkpointTimer: NodeJS.Timeout | null = null;
  private maintenanceTimer: NodeJS.Timeout | null = null;
  private bootBackupTimer: NodeJS.Timeout | null = null;
  private flushInFlight: Promise<void> | null = null;
  private checkpointInFlight: Promise<void> | null = null;
  private maintenanceInFlight: Promise<void> | null = null;
  private marketInitPromise: Promise<void> | null = null;
  private marketBootstrapState: 'idle' | 'running' | 'ready' | 'failed' = 'idle';
  private stopInFlight: Promise<void> | null = null;
  private flushesCompleted = 0;
  private started = false;
  private stopping = false;
  private cachedSizeSummary: StorageDiskSizeSummary | null = null;

  constructor(options: StorageEngineOptions) {
    this.baseDir = options.baseDir;
    const sqlitePath = options.sqliteDbPath ?? path.join(this.baseDir, 'app_state.sqlite3');
    const duckPath = options.duckDbPath ?? path.join(this.baseDir, 'market_analytics.duckdb');
    const parquetDir = options.parquetRootDir ?? path.join(this.baseDir, 'parquet');

    this.flushIntervalMs = Math.max(25, options.flushIntervalMs ?? 1_000);
    this.maxBatchSize = Math.max(50, options.maxBatchSize ?? 500);
    this.enableBootBackup = options.enableBootBackup ?? sqlitePath !== ':memory:';

    this.hotCache = new MarketHotCache(options.hotCache);
    this.appStore = new SqliteAppStore(sqlitePath);
    this.continuityLedger = new ContinuityWatermarkLedger();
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
    if (this.stopInFlight) {
      await this.stopInFlight;
    }
    if (this.started || this.stopping) return;
    this.appStore.open();
    this.continuityLedger.attachStore(this.appStore);
    const isTestEnv = Boolean(process.env.VITEST || process.env.NODE_ENV === 'test');
    if (this.enableBootBackup && this.appStore.shouldAllowBootBackup()) {
      if (isTestEnv) {
        this.appStore.createVerifiedBackup(3);
      } else {
        // Defer synchronous VACUUM INTO + integrity_check backup so app launch & login screen render instantly
        this.bootBackupTimer = setTimeout(() => {
          this.bootBackupTimer = null;
          if (!this.isStarted()) return;
          try {
            if (this.appStore.shouldAllowBootBackup()) {
              this.appStore.createVerifiedBackup(3);
            }
          } catch {
            // Non-fatal background boot backup
          }
        }, 12_000);
        this.bootBackupTimer.unref?.();
      }
    }

    this.marketBootstrapState = 'idle';

    if (isTestEnv) {
      await this.runMarketBootstrap(true);
      this.started = true;
    } else {
      // Non-blocking DuckDB startup on Desktop: SQLite is already open (<5ms), so Auth,
      // StartupSplash, Watchlists, and UI Shell unlock immediately while DuckDB opens in parallel.
      this.started = true;
      void this.ensureMarketStoreReady().catch((err) => {
        this.logAsyncError('background marketStore init', err);
      });
    }

    this.flushTimer = setInterval(() => {
      if (!this.isStarted() || this.marketInitPromise || this.marketBootstrapState !== 'ready') return;
      void this.flushWriteBuffer().catch((err) => {
        this.logAsyncError('periodic flushWriteBuffer', err);
      });
    }, this.flushIntervalMs);
    if (typeof (this.flushTimer as { unref?: () => void }).unref === 'function') {
      (this.flushTimer as { unref: () => void }).unref();
    }

    // Periodic passive WAL checkpoint every 5 minutes so .wal files never grow unbounded in long sessions
    this.checkpointTimer = setInterval(() => {
      if (!this.isStarted()) return;
      this.appStore.checkpointPassive();
      void this.checkpointAndCommitTickJournal().catch((err) => {
        this.logAsyncError('periodic checkpointAndCommitTickJournal', err);
      });
    }, 300_000);
    if (typeof (this.checkpointTimer as { unref?: () => void }).unref === 'function') {
      (this.checkpointTimer as { unref: () => void }).unref();
    }

    // Periodic 30-minute cold-tier maintenance: roll old ticks to daily ZSTD Parquet & enforce disk quota
    this.maintenanceTimer = setInterval(() => {
      if (!this.isStarted()) return;
      void this.runPeriodicMaintenance().catch((err) => {
        this.logAsyncError('periodic maintenance', err);
      });
    }, 30 * 60_000);
    if (typeof (this.maintenanceTimer as { unref?: () => void }).unref === 'function') {
      (this.maintenanceTimer as { unref: () => void }).unref();
    }
  }

  public isStarted(): boolean {
    return this.started && !this.stopping;
  }

  public isMarketStoreReady(): boolean {
    return this.marketBootstrapState === 'ready' && this.marketStore.isOpen();
  }

  private async runMarketBootstrap(throwOnOpenFailure: boolean): Promise<void> {
    if (this.stopping) return;
    this.marketBootstrapState = 'running';
    try {
      await this.marketStore.open();
      if (this.stopping) return;

      // Crash-safe Tick Tape WAL replay: rotate active segment first, then read ONLY inflight
      // segments (`inflightOnly: true`) so live concurrent writes to `tick_tape_wal.ndjson`
      // are NEVER read out-of-order or deleted by `commitFiles()`.
      if (this.tickJournal.isEnabled()) {
        try {
          await this.tickJournal.rotateForCheckpointAsync();
          if (this.stopping) return;
          const recovered = await this.tickJournal.readAllPendingTicksAsync({ inflightOnly: true });
          if (this.stopping) return;
          if (recovered.ticks.length > 0) {
            // Only seed streams that don't already have newer live ticks in RAM hotCache
            const coldTicks = recovered.ticks.filter(
              (t) => !this.hotCache.getRecentTicks(t.instrumentId, 1),
            );
            if (coldTicks.length > 0) {
              this.hotCache.pushTicksBatch(coldTicks);
            }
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

      const migrations: Array<{ key: string; run: () => Promise<unknown> }> = [
        { key: 'migration_purged_legacy_yahoo_v2', run: () => this.marketStore.purgeLegacyYahooExnessCandles() },
        { key: 'migration_purge_offgrid_custom_tf_v1', run: () => this.marketStore.purgeOffGridCustomTimeframeCandles() },
        { key: 'migration_clean_forex_weekend_v1', run: () => this.marketStore.purgeCorruptForexWeekendCandles() },
        { key: 'migration_clean_candle_continuity_v1', run: () => this.marketStore.purgeCorruptOffGridAndMixedCandles() },
        { key: 'migration_clean_forex_ny_multihour_v2', run: () => this.marketStore.purgeMisalignedForexMultiHourCandles() },
      ];
      for (const m of migrations) {
        if (this.stopping) return;
        try {
          const prev = this.appStore.getSetting(m.key);
          if (!prev.value || prev.value.done !== true) {
            await m.run();
            if (this.stopping) return;
            this.appStore.saveSetting(m.key, { done: true, at: new Date().toISOString() }, 'system');
          }
        } catch {
          // Non-fatal — retry on next startup
        }
      }

      if (!this.stopping) {
        this.marketBootstrapState = 'ready';
      }
    } catch (err) {
      this.marketBootstrapState = 'failed';
      if (throwOnOpenFailure) {
        throw err;
      }
      this.logAsyncError('background marketStore init', err);
    }
  }

  /**
   * Ensures DuckDB is opened, WAL replay has finished, and one-time migrations have run.
   * Retries cleanly if an earlier background open hit a transient lock (e.g. AV/EBUSY).
   */
  public async ensureMarketStoreReady(): Promise<void> {
    if (this.marketBootstrapState === 'ready' && this.marketStore.isOpen()) {
      return;
    }
    if (this.marketInitPromise) {
      await this.marketInitPromise;
      return;
    }
    if (this.stopping) return;
    const run = this.runMarketBootstrap(false).finally(() => {
      if (this.marketInitPromise === run) {
        this.marketInitPromise = null;
      }
    });
    this.marketInitPromise = run;
    await run;
  }

  public getDroppedWriteBufferCounts(): Record<PendingBufferKind, number> & { total: number } {
    const { candles, ticks, largeOrders, depthSnapshots } = this.droppedWriteBufferCounts;
    return {
      candles,
      ticks,
      largeOrders,
      depthSnapshots,
      total: candles + ticks + largeOrders + depthSnapshots,
    };
  }

  private logAsyncError(context: string, err: unknown): void {
    const now = Date.now();
    const lastAt = this.lastAsyncErrorLogAtMs.get(context) ?? 0;
    const isShutdown = context.startsWith('shutdown ');
    if (!isShutdown && now - lastAt < 5_000) return;
    this.lastAsyncErrorLogAtMs.set(context, now);
    const msg = err instanceof Error ? err.message : String(err ?? 'Unknown error');
    console.warn(`[StorageEngine] ${context} failed: ${msg}`);
  }

  private recordBufferDrop(
    kind: PendingBufferKind,
    droppedCount: number,
    reason: 'ingest_overflow' | 'flush_retry_overflow',
  ): void {
    if (droppedCount <= 0) return;
    this.droppedWriteBufferCounts[kind] += droppedCount;
    const now = Date.now();
    if (now - this.lastBufferDropWarnAtMs[kind] >= 10_000) {
      this.lastBufferDropWarnAtMs[kind] = now;
      console.warn(
        `[StorageEngine] Dropped ${droppedCount} ${kind} record(s) due to ${reason} (cap=${this.maxPendingBufferSize}, totalDropped=${this.droppedWriteBufferCounts[kind]})`,
      );
    }
  }

  private capPendingBuffer<T>(kind: PendingBufferKind, buf: T[]): void {
    const overflow = buf.length - this.maxPendingBufferSize;
    if (overflow <= 0) return;
    buf.splice(0, overflow);
    this.recordBufferDrop(kind, overflow, 'ingest_overflow');
  }

  private requeueFailedBatch<T>(kind: PendingBufferKind, failedBatch: T[], currentPending: T[]): T[] {
    if (failedBatch.length === 0) return currentPending;
    const total = failedBatch.length + currentPending.length;
    if (total <= this.maxPendingBufferSize) {
      return [...failedBatch, ...currentPending];
    }
    const dropped = total - this.maxPendingBufferSize;
    this.recordBufferDrop(kind, dropped, 'flush_retry_overflow');
    // Prioritize the failed batch over newer overflow when capping so retry order is preserved without truncating failedBatch first.
    if (failedBatch.length >= this.maxPendingBufferSize) {
      return failedBatch.slice(-this.maxPendingBufferSize);
    }
    const remainingCapacity = this.maxPendingBufferSize - failedBatch.length;
    const retainedPending = remainingCapacity > 0 ? currentPending.slice(-remainingCapacity) : [];
    return [...failedBatch, ...retainedPending];
  }

  public async stop(): Promise<void> {
    if (this.stopInFlight) {
      await this.stopInFlight;
      return;
    }

    const doStop = async () => {
      // Gate new ingest, new timers, and new maintenance immediately while allowing any in-flight maintenance pass to complete cleanly
      this.stopping = true;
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
      if (this.bootBackupTimer) {
        clearTimeout(this.bootBackupTimer);
        this.bootBackupTimer = null;
      }

      try {
        if (this.marketInitPromise) {
          try {
            await this.marketInitPromise;
          } catch (err) {
            this.logAsyncError('shutdown await marketInitPromise', err);
          }
        }
        if (this.maintenanceInFlight) {
          try {
            await this.maintenanceInFlight;
          } catch (err) {
            this.logAsyncError('shutdown await maintenanceInFlight', err);
          }
        }
        // Only clear started AFTER maintenanceInFlight finishes so rollover/quota enforcement isn't aborted mid-run
        this.started = false;

        if (this.checkpointInFlight) {
          try {
            await this.checkpointInFlight;
          } catch (err) {
            this.logAsyncError('shutdown await checkpointInFlight', err);
          }
        }

        try {
          await this.flushWriteBuffer();
        } catch (err) {
          this.logAsyncError('shutdown flushWriteBuffer', err);
        }

        if (typeof this.tickJournal.flushPendingAsync === 'function') {
          try {
            await this.tickJournal.flushPendingAsync({ fsync: true, maxPasses: 1 });
          } catch (err) {
            this.logAsyncError('shutdown tickJournal.flushPendingAsync', err);
          }
        }

        try {
          await this.checkpointAndCommitTickJournal(true);
        } catch (err) {
          this.logAsyncError('shutdown checkpointAndCommitTickJournal', err);
        }

        try {
          await this.marketStore.close();
        } catch (err) {
          this.logAsyncError('shutdown marketStore.close', err);
        }

        try {
          this.continuityLedger.flushToDisk();
        } catch {
          // Non-fatal
        }

        try {
          this.appStore.close();
        } catch (err) {
          this.logAsyncError('shutdown appStore.close', err);
        }
      } finally {
        this.started = false;
        this.stopping = false;
        this.marketBootstrapState = 'idle';
        this.cachedSizeSummary = null;
      }
    };

    const run = doStop().finally(() => {
      if (this.stopInFlight === run) {
        this.stopInFlight = null;
      }
    });
    this.stopInFlight = run;
    await run;
  }

  /**
   * Race-free DuckDB checkpoint + tick journal commit:
   * Rotates the active NDJSON tick journal BEFORE flushing/checkpointing so any concurrent
   * ticks arriving during async DuckDB I/O land in a fresh active segment and are never deleted.
   */
  public async checkpointAndCommitTickJournal(allowDuringShutdown = false): Promise<void> {
    if (!allowDuringShutdown && !this.isStarted()) return;
    if (this.checkpointInFlight) {
      await this.checkpointInFlight;
      return;
    }
    const run = (async () => {
      if (!allowDuringShutdown) {
        await this.ensureMarketStoreReady();
        if (!this.isStarted()) return;
      }
      if (!this.marketStore.isOpen()) return;
      const rotated = await this.tickJournal.rotateForCheckpointAsync();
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
    if (!this.isStarted() || ticks.length === 0) return;
    await this.ensureMarketStoreReady();
    if (!this.isStarted()) return;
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

  public getQualityGateStats(): CandleQualityGateStats {
    return { ...this.qualityGateTotals };
  }

  public ingestCandles(candles: readonly StoredCandle[], options?: { skipHotCache?: boolean }): void {
    if (!this.isStarted() || candles.length === 0) return;

    // Pre-Storage 3-Layer Quality Gate: sanitize per `(instrumentId, timeframe)` series
    // using recent Tier-1 RAM context BEFORE any candle enters HotCache or DuckDB!
    const grouped = new Map<string, StoredCandle[]>();
    for (const c of candles) {
      if (!c || !c.instrumentId || !c.timeframe) {
        this.qualityGateTotals.droppedMalformed += 1;
        continue;
      }
      const key = `${c.instrumentId.trim().toUpperCase()}::${c.timeframe.trim()}`;
      const list = grouped.get(key);
      if (list) {
        list.push(c);
      } else {
        grouped.set(key, [c]);
      }
    }

    const sanitizedAll: StoredCandle[] = [];
    for (const batch of grouped.values()) {
      const sample = batch[0];
      const contextTail =
        this.hotCache.getRecentCandles(sample.instrumentId, sample.timeframe, 24) ?? [];
      const gated = sanitizeSeriesBatchBeforeStorage(batch, contextTail);
      this.qualityGateTotals.droppedMalformed += gated.stats.droppedMalformed;
      this.qualityGateTotals.droppedClosedCalendar += gated.stats.droppedClosedCalendar;
      this.qualityGateTotals.clampedSpikeWicks += gated.stats.clampedSpikeWicks;
      this.qualityGateTotals.smoothedMixedGaps += gated.stats.smoothedMixedGaps;
      for (const clean of gated.candles) {
        sanitizedAll.push(clean);
      }
    }

    if (sanitizedAll.length === 0) return;

    // Background historical bulk sync can pass `skipHotCache: true` so it writes straight
    // to DuckDB without evicting active chart series from Tier-1 RAM LRU!
    if (!options?.skipHotCache) {
      this.hotCache.upsertCandlesBatch(sanitizedAll);
    }
    for (const c of sanitizedAll) {
      this.pendingCandles.push(c);
    }

    // Live single-bar roll-up: when a live 1m or 1h bar updates, keep all warm derived
    // timeframe ring buffers in Tier-1 RAM mathematically synchronized in < 0.1ms!
    if (!options?.skipHotCache && sanitizedAll.length <= 4) {
      for (const c of sanitizedAll) {
        if (c.timeframe === '1m' || c.timeframe === '1h') {
          this.hotCache.rollUpLiveCandleToCachedDerived(c);
        }
      }
    }

    // Record verified continuity watermark per ingested series batch
    if (!options?.skipHotCache) {
      for (const batch of grouped.values()) {
        const sample = batch[0];
        const recent = this.hotCache.getRecentCandles(sample.instrumentId, sample.timeframe, 120);
        if (recent && recent.length > 0) {
          this.continuityLedger.recordVerifiedSeries(
            sample.instrumentId,
            sample.symbol,
            sample.timeframe,
            recent,
          );
        }
      }
    }

    this.capPendingBuffer('candles', this.pendingCandles);
    if (this.pendingCandles.length >= this.maxBatchSize && !this.marketInitPromise && !this.flushInFlight) {
      void this.flushWriteBuffer().catch((err) => {
        this.logAsyncError('threshold candle flush', err);
      });
    }
  }

  public ingestTimeSales(
    ticks: readonly TimeSalesTick[],
    options?: { autoDetectLargeOrderThreshold?: number; skipJournal?: boolean },
  ): void {
    if (!this.isStarted() || ticks.length === 0) return;
    this.hotCache.pushTicksBatch(ticks);
    const threshold = options?.autoDetectLargeOrderThreshold;

    const normalizedBatch: TimeSalesTick[] = [];
    for (const t of ticks) {
      const safeQuoteValue =
        typeof t.quoteValue === 'number' && Number.isFinite(t.quoteValue) && t.quoteValue > 0
          ? t.quoteValue
          : t.price * t.qty;
      const normalized: TimeSalesTick = {
        ...t,
        quoteValue: safeQuoteValue,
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

    this.capPendingBuffer('ticks', this.pendingTicks);
    this.capPendingBuffer('largeOrders', this.pendingLargeOrders);
    if (this.pendingTicks.length >= this.maxBatchSize && !this.marketInitPromise && !this.flushInFlight) {
      void this.flushWriteBuffer().catch((err) => {
        this.logAsyncError('threshold tick flush', err);
      });
    }
  }

  public ingestLargeOrders(events: readonly LargeOrderEvent[]): void {
    if (!this.isStarted() || events.length === 0) return;
    this.hotCache.pushLargeOrdersBatch(events);
    for (const ev of events) {
      this.pendingLargeOrders.push(ev);
    }
    this.capPendingBuffer('largeOrders', this.pendingLargeOrders);
    if (this.pendingLargeOrders.length >= this.maxBatchSize && !this.marketInitPromise && !this.flushInFlight) {
      void this.flushWriteBuffer().catch((err) => {
        this.logAsyncError('threshold large-order flush', err);
      });
    }
  }

  public ingestDepthSnapshot(snapshot: StoredDepthSnapshot): void {
    if (!this.isStarted() || !snapshot.instrumentId || !Number.isFinite(snapshot.timestampMs)) return;
    const cleanLevels = (levels: StoredDepthSnapshot['bids']) =>
      levels
        .slice(0, 200)
        .filter((level) => Number.isFinite(level.price) && level.price > 0 && Number.isFinite(level.quantity) && level.quantity > 0)
        .map((level) =>
          typeof level.orderCount === 'number' && Number.isFinite(level.orderCount) && level.orderCount >= 0
            ? { price: level.price, quantity: level.quantity, orderCount: Math.trunc(level.orderCount) }
            : { price: level.price, quantity: level.quantity },
        );
    const normalized: StoredDepthSnapshot = {
      ...snapshot,
      instrumentId: snapshot.instrumentId.trim().toUpperCase(),
      symbol: snapshot.symbol.trim().toUpperCase(),
      provider: snapshot.provider.trim().toUpperCase(),
      productType: snapshot.productType.trim().toUpperCase(),
      timestampMs: Math.trunc(snapshot.timestampMs),
      bids: cleanLevels(snapshot.bids),
      asks: cleanLevels(snapshot.asks),
    };
    if (normalized.bids.length === 0 && normalized.asks.length === 0) return;
    this.pendingDepthSnapshots.push(normalized);
    this.capPendingBuffer('depthSnapshots', this.pendingDepthSnapshots);
    if (this.pendingDepthSnapshots.length >= this.maxBatchSize && !this.marketInitPromise && !this.flushInFlight) {
      void this.flushWriteBuffer().catch((err) => {
        this.logAsyncError('threshold depth-snapshot flush', err);
      });
    }
  }

  public async getDepthSnapshots(filter: DepthSnapshotQueryFilter): Promise<StoredDepthSnapshot[]> {
    if (!this.isStarted()) return [];
    await this.ensureMarketStoreReady();
    if (!this.isStarted()) return [];
    if (this.pendingDepthSnapshots.length > 0) await this.flushWriteBuffer();
    const effectiveEndMs =
      typeof filter.endTimeMs === 'number' && Number.isFinite(filter.endTimeMs) &&
      typeof filter.replayCursorMs === 'number' && Number.isFinite(filter.replayCursorMs)
        ? Math.min(filter.endTimeMs, filter.replayCursorMs)
        : typeof filter.replayCursorMs === 'number' && Number.isFinite(filter.replayCursorMs)
          ? filter.replayCursorMs
          : typeof filter.endTimeMs === 'number' && Number.isFinite(filter.endTimeMs)
            ? filter.endTimeMs
            : undefined;
    const rows = await this.marketStore.queryDepthSnapshots({
      ...filter,
      ...(effectiveEndMs !== undefined ? { endTimeMs: Math.trunc(effectiveEndMs) } : {}),
    });
    // Strict Bar Replay boundary enforcement: never return any snapshot newer than effectiveEndMs
    if (effectiveEndMs !== undefined) {
      const cutoff = Math.trunc(effectiveEndMs);
      return rows.filter((row) => row.timestampMs <= cutoff);
    }
    return rows;
  }

  /** Deterministically drain all queued market writes into DuckDB (safe under concurrent callers). */
  public async flushWriteBuffer(): Promise<void> {
    if (!this.stopping) {
      await this.ensureMarketStoreReady();
    } else if (this.marketInitPromise) {
      await this.marketInitPromise;
    }
    if (!this.marketStore.isOpen()) return;
    while (this.flushInFlight) {
      try {
        await this.flushInFlight;
      } catch {
        // Re-check loop condition so 2+ concurrent waiters never launch overlapping doFlush() runs
        continue;
      }
    }
    if (
      this.pendingCandles.length === 0 &&
      this.pendingTicks.length === 0 &&
      this.pendingLargeOrders.length === 0 &&
      this.pendingDepthSnapshots.length === 0
    ) {
      return;
    }

    const doFlush = async () => {
      const candlesBatch = this.pendingCandles.splice(0, this.pendingCandles.length);
      const ticksBatch = this.pendingTicks.splice(0, this.pendingTicks.length);
      const largeOrdersBatch = this.pendingLargeOrders.splice(0, this.pendingLargeOrders.length);
      const depthSnapshotsBatch = this.pendingDepthSnapshots.splice(0, this.pendingDepthSnapshots.length);

      const errors: unknown[] = [];

      if (candlesBatch.length > 0) {
        try {
          await this.marketStore.upsertCandlesBatch(candlesBatch);
        } catch (err) {
          this.pendingCandles = this.requeueFailedBatch('candles', candlesBatch, this.pendingCandles);
          errors.push(err);
        }
      }

      if (ticksBatch.length > 0) {
        try {
          await this.marketStore.insertTimeSalesBatch(ticksBatch);
        } catch (err) {
          this.pendingTicks = this.requeueFailedBatch('ticks', ticksBatch, this.pendingTicks);
          errors.push(err);
        }
      }

      if (largeOrdersBatch.length > 0) {
        try {
          await this.marketStore.insertLargeOrdersBatch(largeOrdersBatch);
        } catch (err) {
          this.pendingLargeOrders = this.requeueFailedBatch('largeOrders', largeOrdersBatch, this.pendingLargeOrders);
          errors.push(err);
        }
      }

      if (depthSnapshotsBatch.length > 0) {
        try {
          await this.marketStore.insertDepthSnapshotsBatch(depthSnapshotsBatch);
        } catch (err) {
          this.pendingDepthSnapshots = this.requeueFailedBatch(
            'depthSnapshots',
            depthSnapshotsBatch,
            this.pendingDepthSnapshots,
          );
          errors.push(err);
        }
      }

      if (errors.length > 0) {
        if (errors.length === 1) throw errors[0];
        throw new AggregateError(
          errors,
          errors.map((e) => (e instanceof Error ? e.message : String(e))).join('; '),
        );
      }

      this.flushesCompleted += 1;
    };

    const run = doFlush().finally(() => {
      if (this.flushInFlight === run) {
        this.flushInFlight = null;
      }
    });
    this.flushInFlight = run;
    await run;
  }

  // ---------------------------------------------------------------------------
  // Read Path (Tier 1 Ring-Buffer -> Tier 3 DuckDB + Parquet + 1m Resampler)
  // ---------------------------------------------------------------------------

  private mergeMatchingPendingCandles(
    rows: StoredCandle[],
    filter: CandleQueryFilter,
  ): StoredCandle[] {
    if (this.pendingCandles.length === 0) return rows;
    const normInst = filter.instrumentId.trim().toUpperCase();
    const cleanTf = filter.timeframe.trim();
    const startMs = typeof filter.startTimeMs === 'number' ? filter.startTimeMs : -Infinity;
    const endMs = typeof filter.endTimeMs === 'number' ? filter.endTimeMs : Infinity;
    const matching = this.pendingCandles.filter(
      (c) =>
        c.instrumentId === normInst &&
        c.timeframe === cleanTf &&
        c.openTimeMs >= startMs &&
        c.openTimeMs <= endMs,
    );
    if (matching.length === 0) return rows;

    const byTs = new Map<number, StoredCandle>();
    for (const r of rows) byTs.set(r.openTimeMs, r);
    for (const c of matching) {
      const prev = byTs.get(c.openTimeMs);
      if (
        !prev ||
        ((c.isComplete || !prev.isComplete) &&
          (c.updatedAtMs >= prev.updatedAtMs || (c.isComplete && !prev.isComplete)))
      ) {
        byTs.set(c.openTimeMs, c);
      }
    }
    const merged = Array.from(byTs.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
    const limit = filter.limit ?? 500;
    return merged.length > limit ? merged.slice(merged.length - limit) : merged;
  }

  public getContinuityWatermark(instrumentId: string, timeframe: string): SeriesContinuityWatermark | null {
    return this.continuityLedger.get(instrumentId, timeframe);
  }

  public async getCandles(filter: CandleQueryFilter): Promise<{
    candles: StoredCandle[];
    source: 'ring_buffer' | 'duckdb' | 'duckdb_resampled';
  }> {
    const isUnboundedRecent =
      (!filter.startTimeMs || filter.startTimeMs <= 0) &&
      (!filter.endTimeMs || filter.endTimeMs <= 0);
    const limit = filter.limit ?? 500;
    const normInst = filter.instrumentId.trim().toUpperCase();
    const cleanTf = filter.timeframe.trim();
    const canonicalBaseTf = resolveCanonicalBaseTimeframe(cleanTf);
    const tfMs = getTimeframeDurationMs(cleanTf);

    // 1. Direct Tier-1 RAM hit (O(1)) — verify derived direct cache isn't strictly staler than RAM base
    if (isUnboundedRecent && this.hotCache.hasCandleSeries(filter.instrumentId, filter.timeframe)) {
      const cached = this.hotCache.getRecentCandles(filter.instrumentId, filter.timeframe, limit);
      if (cached) {
        const ringCap = this.hotCache.getCandleRingCapacity(filter.instrumentId, filter.timeframe);
        const ringSatisfiesLimit =
          cached.length >= limit ||
          (this.hotCache.isCandleSeriesHydrated(filter.instrumentId, filter.timeframe) && cached.length < ringCap);
        if (ringSatisfiesLimit) {
          if (canonicalBaseTf && cached.length > 0 && tfMs > 0) {
            const baseTail = this.hotCache.getRecentCandles(filter.instrumentId, canonicalBaseTf, 1)?.[0];
            const directTailMs = cached[cached.length - 1].openTimeMs;
            if (baseTail && baseTail.openTimeMs >= directTailMs + tfMs) {
              const ramDerived = this.hotCache.resampleFromBaseInRam(
                filter.instrumentId,
                cleanTf,
                limit,
                undefined,
                undefined,
                filter.symbol,
              );
              if (ramDerived && ramDerived.length >= Math.min(limit, cached.length)) {
                return { candles: ramDerived, source: 'ring_buffer' };
              }
            }
          }
          return { candles: cached, source: 'ring_buffer' };
        }
        // First read on an unhydrated partial ring-buffer: try instant RAM base resample before disk
        if (canonicalBaseTf) {
          const ramDerived = this.hotCache.resampleFromBaseInRam(
            filter.instrumentId,
            cleanTf,
            limit,
            undefined,
            undefined,
            filter.symbol,
          );
          if (ramDerived && ramDerived.length >= Math.min(limit, 50)) {
            this.hotCache.upsertCandlesBatch(ramDerived);
            this.hotCache.markCandleSeriesHydrated(filter.instrumentId, filter.timeframe);
            return { candles: ramDerived, source: 'ring_buffer' };
          }
        }
        // Check DuckDB/Parquet for any older history WITHOUT forcing a synchronous write flush
        await this.ensureMarketStoreReady();
        let historicalRows = await this.marketStore.queryCandles(filter);
        let histSource: 'duckdb' | 'duckdb_resampled' = 'duckdb';
        if (historicalRows.length === 0 && cleanTf !== '1m' && cleanTf !== '1h') {
          const from1h = await this.marketStore.resampleCandlesFrom1h(filter);
          if (from1h.length > 0) {
            historicalRows = from1h;
            histSource = 'duckdb_resampled';
          } else {
            const from1m = await this.marketStore.resampleCandlesFrom1m(filter);
            if (from1m.length > 0) {
              historicalRows = from1m;
              histSource = 'duckdb_resampled';
            }
          }
        }
        if (historicalRows.length === 0) {
          this.hotCache.markCandleSeriesHydrated(filter.instrumentId, filter.timeframe);
          return { candles: cached, source: 'ring_buffer' };
        }
        this.hotCache.upsertCandlesBatch(historicalRows);
        this.hotCache.markCandleSeriesHydrated(filter.instrumentId, filter.timeframe);
        const merged = this.hotCache.getRecentCandles(filter.instrumentId, filter.timeframe, limit) ?? historicalRows;
        return { candles: merged, source: histSource };
      }
    } else if (!isUnboundedRecent) {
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

    // 2. Zero-Disk Tier-1 RAM Base Resample (`< 2ms` TF switch when base `1m`/`1h`/`1D` is already hot!)
    if (canonicalBaseTf) {
      const ramDerived = this.hotCache.resampleFromBaseInRam(
        filter.instrumentId,
        cleanTf,
        limit,
        filter.startTimeMs,
        filter.endTimeMs,
        filter.symbol,
      );
      if (ramDerived && ramDerived.length > 0) {
        if (isUnboundedRecent) {
          this.hotCache.upsertCandlesBatch(ramDerived);
          this.hotCache.markCandleSeriesHydrated(filter.instrumentId, filter.timeframe);
        }
        return { candles: ramDerived, source: 'ring_buffer' };
      }
    }

    // 3. Read DuckDB directly without stalling on unrelated pending write flushes;
    // merge any un-flushed matching candles for this series cleanly in memory.
    await this.ensureMarketStoreReady();
    let rows = this.mergeMatchingPendingCandles(await this.marketStore.queryCandles(filter), filter);
    let source: 'duckdb' | 'duckdb_resampled' = 'duckdb';

    // 4. 3-Base-Resolution DuckDB Resampling: use canonical 1h (multi-hour) or 1m (sub-hour)
    // whenever direct TF rows are empty OR stale/sparse compared to base resolution!
    const needsBaseResampleFallback =
      rows.length === 0 ||
      (isUnboundedRecent &&
        canonicalBaseTf !== null &&
        canonicalBaseTf !== '1D' &&
        rows.length < Math.min(limit, 50));

    if (needsBaseResampleFallback && cleanTf !== '1m') {
      const hasPendingSourceForResample = this.pendingCandles.some(
        (c) => c.instrumentId === normInst && (c.timeframe === '1h' || c.timeframe === '1m'),
      );
      if (hasPendingSourceForResample) {
        await this.flushWriteBuffer();
      }
      let derivedRows: StoredCandle[] = [];
      if (cleanTf !== '1h') {
        const from1h = await this.marketStore.resampleCandlesFrom1h(filter);
        if (from1h.length > 0) {
          derivedRows = from1h;
        } else {
          derivedRows = await this.marketStore.resampleCandlesFrom1m(filter);
        }
      } else {
        derivedRows = await this.marketStore.resampleCandlesFrom1m(filter);
      }

      if (derivedRows.length > rows.length) {
        rows = derivedRows;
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
        await this.ensureMarketStoreReady();
        const historicalTicks = await this.marketStore.queryTimeSales(filter);
        if (historicalTicks.length === 0) {
          this.hotCache.markTickStreamHydrated(filter.instrumentId);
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
        // Do NOT push the merged window back into the append-only ring buffer: it would duplicate the
        // already-cached live ticks and append older history after newer ticks (corrupting newest-first order
        // and doubling volume in orderflow aggregates). Leaving the stream un-hydrated means the next call merges
        // DuckDB history again until live ticks alone fill `limit`.
        return { ticks: combined.slice(0, limit), source: 'duckdb' };
      }
    }

    await this.ensureMarketStoreReady();
    if (this.pendingTicks.length > 0) {
      await this.flushWriteBuffer();
    }
    const ticks = await this.marketStore.queryTimeSales(filter);
    if (isSimpleRecent && !this.hotCache.getRecentTicks(filter.instrumentId, 1)) {
      if (ticks.length > 0) {
        this.hotCache.pushTicksBatch([...ticks].reverse());
      }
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
        await this.ensureMarketStoreReady();
        const historicalEvents = await this.marketStore.queryLargeOrders(filter);
        if (historicalEvents.length === 0) {
          this.hotCache.markLargeOrderStreamHydrated(filter?.instrumentId);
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
        // Same rule as ticks: never re-push into the append-only ring (duplicates + broken ordering);
        // stay un-hydrated so DuckDB history keeps merging until live events fill `limit`.
        return { events: combined.slice(0, limit), source: 'duckdb' };
      }
    }

    await this.ensureMarketStoreReady();
    if (this.pendingLargeOrders.length > 0) {
      await this.flushWriteBuffer();
    }
    const events = await this.marketStore.queryLargeOrders(filter);
    if (isSimpleRecent && !this.hotCache.getRecentLargeOrders(filter?.instrumentId, 1)) {
      for (let idx = events.length - 1; idx >= 0; idx -= 1) {
        this.hotCache.pushLargeOrder(events[idx]);
      }
      this.hotCache.markLargeOrderStreamHydrated(filter?.instrumentId);
    }
    return { events, source: 'duckdb' };
  }

  public async upsertFootprintClusters(clusters: readonly StoredFootprintCluster[]): Promise<number> {
    if (!this.isStarted() || clusters.length === 0) return 0;
    await this.ensureMarketStoreReady();
    if (!this.isStarted()) return 0;
    this.cachedSizeSummary = null;
    return this.marketStore.upsertFootprintClustersBatch(clusters);
  }

  public async getFootprintClusters(filter: FootprintClusterQueryFilter): Promise<StoredFootprintCluster[]> {
    if (!this.isStarted()) return [];
    await this.ensureMarketStoreReady();
    if (!this.isStarted()) return [];
    return this.marketStore.queryFootprintClusters(filter);
  }

  public async clearFootprintClusters(instrumentId?: string): Promise<number> {
    if (!this.isStarted()) return 0;
    await this.ensureMarketStoreReady();
    if (!this.isStarted()) return 0;
    this.cachedSizeSummary = null;
    return this.marketStore.clearFootprintClusters(instrumentId);
  }

  public async compactAndArchiveStorage(options?: { pruneOlderThanDays?: number }): Promise<{
    exportedFiles: number;
    prunedRows: number;
    evictedQuotaFiles: number;
    totalBytesAfter: number;
  }> {
    if (!this.isStarted()) {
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
    if (!this.started || (this.stopping && !this.maintenanceInFlight)) {
      return {
        enforced: false,
        quotaBytes,
        evictedFiles: 0,
        bytesFreed: 0,
        totalBytesBefore: 0,
        totalBytesAfter: 0,
      };
    }
    await this.ensureMarketStoreReady();
    if (!this.started || (this.stopping && !this.maintenanceInFlight)) {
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
    const walBytes = this.tickJournal.getStats().sizeBytes;
    const res = await this.marketStore.enforceDiskQuota(quotaBytes, sq.totalBytes + walBytes);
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
    if (!this.started || (this.stopping && !this.maintenanceInFlight)) {
      return {
        prunedCandles: 0,
        prunedFootprintClusters: 0,
        prunedLargeOrders: 0,
        prunedParquetFiles: 0,
        bytesFreed: 0,
      };
    }
    await this.ensureMarketStoreReady();
    if (!this.started || (this.stopping && !this.maintenanceInFlight)) {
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
    if (this.maintenanceInFlight) return this.maintenanceInFlight;
    if (!this.isStarted()) return;
    this.maintenanceInFlight = (async () => {
      try {
        await this.ensureMarketStoreReady();
        if (!this.isStarted()) return;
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
    await this.ensureMarketStoreReady();
    const symbols = this.isStarted() ? await this.marketStore.getSymbolStorageInventory(limit) : [];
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
    // Wait for initial WAL replay/migrations and any in-flight flush/maintenance so purged rows cannot resurrect
    await this.ensureMarketStoreReady();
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
    this.pendingDepthSnapshots = this.pendingDepthSnapshots.filter((d) => d.instrumentId.trim().toUpperCase() !== normInst);
    this.hotCache.clearInstrument(normInst);
    // Also remove from pending crash-recovery WAL so a crash after purge never resurrects deleted ticks
    await this.tickJournal.purgeInstrumentAsync(normInst);
    if (!this.isStarted()) {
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

  public async purgeMisalignedSeriesCandles(
    instrumentId: string,
    timeframe: string,
    openTimesMs: readonly number[],
  ): Promise<number> {
    const normInst = instrumentId.trim().toUpperCase();
    const cleanTf = timeframe.trim();
    if (!normInst || !cleanTf || openTimesMs.length === 0) return 0;

    // Immediately evict misaligned bars in RAM/pending queue without wiping valid cached bars
    // or forcing the read path to wait on an in-flight DuckDB flush.
    const badSet = new Set(openTimesMs.map((t) => Math.trunc(t)));
    this.pendingCandles = this.pendingCandles.filter(
      (c) =>
        !(
          c.instrumentId.trim().toUpperCase() === normInst &&
          c.timeframe.trim() === cleanTf &&
          badSet.has(Math.trunc(c.openTimeMs))
        ),
    );
    this.hotCache.removeCandleOpenTimes(normInst, cleanTf, openTimesMs);
    if (!this.isStarted()) return 0;
    await this.ensureMarketStoreReady();
    if (!this.isStarted()) return 0;
    if (this.flushInFlight) {
      await this.flushInFlight.catch(() => {});
    }
    const deleted = await this.marketStore.purgeCandlesByOpenTimes(normInst, cleanTf, openTimesMs);
    this.cachedSizeSummary = null;
    return deleted;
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
    await this.ensureMarketStoreReady();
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
