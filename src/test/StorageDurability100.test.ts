import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DuckDbMarketStore,
  parseParquetDayRangeMs,
  selectDatePrunedParquetFiles,
} from '../../electron/storage/duckdb-market-store';
import { StorageEngine } from '../../electron/storage/storage-engine';
import { computeCrc32Hex, TickTapeJournal } from '../../electron/storage/tick-tape-journal';
import type { StoredCandle, TimeSalesTick } from '../../electron/storage/types';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeTick(overrides: Partial<TimeSalesTick> = {}): TimeSalesTick {
  return {
    tradeId: overrides.tradeId ?? `t-${Math.random().toString(36).slice(2, 10)}`,
    instrumentId: overrides.instrumentId ?? 'BINANCE_SPOT:BTCUSDT',
    symbol: overrides.symbol ?? 'BTCUSDT',
    provider: overrides.provider ?? 'BINANCE',
    timestampMs: overrides.timestampMs ?? Date.UTC(2025, 0, 10, 12, 0, 0),
    price: overrides.price ?? 95_000,
    qty: overrides.qty ?? 0.25,
    quoteValue: overrides.quoteValue ?? 23_750,
    side: overrides.side ?? 'BUY',
    isBuyerMaker: overrides.isBuyerMaker ?? false,
  };
}

function makeCandle(overrides: Partial<StoredCandle> = {}): StoredCandle {
  return {
    instrumentId: overrides.instrumentId ?? 'BINANCE_SPOT:BTCUSDT',
    symbol: overrides.symbol ?? 'BTCUSDT',
    provider: overrides.provider ?? 'BINANCE',
    productType: overrides.productType ?? 'SPOT',
    timeframe: overrides.timeframe ?? '1m',
    openTimeMs: overrides.openTimeMs ?? Date.UTC(2025, 0, 10, 12, 0, 0),
    open: overrides.open ?? 95_000,
    high: overrides.high ?? 95_100,
    low: overrides.low ?? 94_900,
    close: overrides.close ?? 95_050,
    volume: overrides.volume ?? 12.5,
    buyVolume: overrides.buyVolume ?? 7.5,
    sellVolume: overrides.sellVolume ?? 5.0,
    tradeCount: overrides.tradeCount ?? 42,
    isComplete: overrides.isComplete ?? true,
    source: overrides.source ?? 'binance_rest',
    updatedAtMs: overrides.updatedAtMs ?? Date.now(),
  };
}

describe('Storage & Durability 100% Upgrade', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // Ignore transient Windows lock in tmp cleanup
      }
    }
  });

  it('validates CRC32 checksums on TickTapeJournal, rejects bit-flips, tolerates legacy plain JSON, and purges by instrument', () => {
    const dir = makeTempDir('iv-crc32-wal-');
    tempDirs.push(dir);

    const journal = new TickTapeJournal({ baseDir: dir, enabled: true });
    const t1 = makeTick({ tradeId: 'btc-1', instrumentId: 'BINANCE_SPOT:BTCUSDT', symbol: 'BTCUSDT' });
    const t2 = makeTick({ tradeId: 'eth-1', instrumentId: 'BINANCE_SPOT:ETHUSDT', symbol: 'ETHUSDT', price: 3200 });
    journal.appendTicks([t1, t2], { sync: true });

    // Append 1 bit-flipped CRC32 line + 1 legacy plain JSON line directly to simulate power-loss corruption + upgrade
    const t3 = makeTick({ tradeId: 'btc-corrupt', price: 96_000 });
    const t3Json = JSON.stringify(t3);
    const badJson = t3Json.replace('96000', '99999'); // bit flip invalidating CRC32
    const t3BadFramed = `${computeCrc32Hex(t3Json)}|${badJson}`;

    const t4Legacy = makeTick({ tradeId: 'eth-legacy', instrumentId: 'BINANCE_SPOT:ETHUSDT', symbol: 'ETHUSDT', price: 3300 });
    fs.appendFileSync(journal.activeFilePath, `${t3BadFramed}\n${JSON.stringify(t4Legacy)}\n`, 'utf8');

    const reader = new TickTapeJournal({ baseDir: dir, enabled: true });
    const replay = reader.readAllPendingTicks();
    const ids = replay.ticks.map((t) => t.tradeId).sort();
    expect(ids).toEqual(['btc-1', 'eth-1', 'eth-legacy']);

    const stats = reader.getStats();
    expect(stats.checksumVerifiedCount).toBe(2);
    expect(stats.corruptLinesSkipped).toBe(1);

    // Purge BTCUSDT from WAL without affecting ETHUSDT
    const removed = reader.purgeInstrument('BINANCE_SPOT:BTCUSDT');
    expect(removed).toBeGreaterThanOrEqual(1);

    const replayAfterPurge = new TickTapeJournal({ baseDir: dir, enabled: true }).readAllPendingTicks();
    expect(replayAfterPurge.ticks.map((t) => t.tradeId).sort()).toEqual(['eth-1', 'eth-legacy']);
  });

  it('archives ticks in strict UTC (immune to IST +05:30 day shift), preserves expiring ticks on hot rollover, and date-prunes Parquet reads', async () => {
    const dir = makeTempDir('iv-utc-parquet-');
    tempDirs.push(dir);

    // Reject invalid calendar rollover dates in parser
    expect(parseParquetDayRangeMs('day-2024-02-31-123.parquet')).toBeNull();
    expect(parseParquetDayRangeMs('day-2024-02-29-123.parquet')).not.toBeNull();

    // Unit-check date pruning retains overlapping days + legacy part-* files
    const pruned = selectDatePrunedParquetFiles(
      [
        'day-2023-12-30-1.parquet',
        'day-2023-12-31-2.parquet',
        'day-2024-01-01-3.parquet',
        'part-legacy-99.parquet',
      ],
      Date.UTC(2023, 11, 31, 0, 0, 0),
      Date.UTC(2023, 11, 31, 23, 59, 59),
    );
    expect(pruned).toEqual(['day-2023-12-31-2.parquet', 'part-legacy-99.parquet']);

    // Use a 1-day rolling hot tick retention so pushing a tick 2 days newer triggers automatic pre-prune archival!
    const store = new DuckDbMarketStore({
      dbPath: path.join(dir, 'market.duckdb'),
      parquetRootDir: path.join(dir, 'parquet'),
      rollingTickRetentionMs: 86_400_000,
    });
    await store.open();

    try {
      // 2023-12-31T21:00:00Z is 2024-01-01 02:30:00 IST — MUST partition as day-2023-12-31 in UTC!
      const utcEveMs = Date.UTC(2023, 11, 31, 21, 0, 0);
      const twoDaysLaterMs = Date.UTC(2024, 0, 2, 12, 0, 0);

      await store.insertTimeSalesBatch([
        makeTick({ tradeId: 'utc-eve-1', timestampMs: utcEveMs, price: 42_100 }),
      ]);
      // Pushing a tick > 1 day later rolls the old tick out of hot DuckDB INTO daily UTC ZSTD Parquet!
      await store.insertTimeSalesBatch([
        makeTick({ tradeId: 'new-hot-1', timestampMs: twoDaysLaterMs, price: 43_500 }),
      ]);

      const parquetDir = path.join(dir, 'parquet', 'time_sales', 'BINANCE_SPOT_BTCUSDT');
      const archivedFiles = fs.readdirSync(parquetDir).filter((f) => f.endsWith('.parquet'));
      expect(archivedFiles.length).toBe(1);
      expect(archivedFiles[0]).toMatch(/^day-2023-12-31-/);

      // Query strictly UTC 2023-12-31 -> MUST find utc-eve-1 from date-pruned cold Parquet!
      const eveTicks = await store.queryTimeSales({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        startTimeMs: Date.UTC(2023, 11, 31, 0, 0, 0),
        endTimeMs: Date.UTC(2023, 11, 31, 23, 59, 59, 999),
        limit: 50,
      });
      expect(eveTicks.map((t) => t.tradeId)).toEqual(['utc-eve-1']);

      // Query full range -> seamlessly federates hot DuckDB + cold Parquet with zero duplicates
      const allTicks = await store.queryTimeSales({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        limit: 50,
      });
      expect(allTicks.map((t) => t.tradeId)).toEqual(['new-hot-1', 'utc-eve-1']);
    } finally {
      await store.close();
    }
  });

  it('evicts oldest cold Parquet partitions first under LRU disk quota and prunes empty directories', async () => {
    const dir = makeTempDir('iv-quota-lru-');
    tempDirs.push(dir);

    const store = new DuckDbMarketStore({
      dbPath: path.join(dir, 'market.duckdb'),
      parquetRootDir: path.join(dir, 'parquet'),
      rollingTickRetentionMs: 10 * 86_400_000,
    });
    await store.open();

    try {
      // Seed enough ticks per day so Parquet archive exceeds the 10% quota headroom over DuckDB's base block size
      const batch: TimeSalesTick[] = [];
      for (const day of [1, 2, 3]) {
        for (let i = 0; i < 600; i += 1) {
          batch.push(
            makeTick({
              tradeId: `d${day}-${i}`,
              timestampMs: Date.UTC(2025, 0, day, 10, 0, 0) + i * 1000,
              price: 95_000 + day * 100 + (i % 73) * 0.5,
              qty: 0.1 + (i % 19) * 0.03,
            }),
          );
        }
      }
      await store.insertTimeSalesBatch(batch);
      const archived = await store.archiveTicksToDailyParquet({
        beforeMs: Date.UTC(2025, 0, 4, 0, 0, 0),
        pruneFromHot: true,
      });
      expect(archived.exportedFiles.length).toBe(3);
      await store.checkpoint();

      const symbolDir = path.join(dir, 'parquet', 'time_sales', 'BINANCE_SPOT_BTCUSDT');
      const diskBefore = store.getDiskUsage(0);
      const hotSize = diskBefore.dbSizeBytes + diskBefore.walSizeBytes;
      // Add deterministic padding bytes to the 3 archived day files so 10% headroom cleanly lands between day 1 and day 3
      const dayFiles = fs.readdirSync(symbolDir).sort();
      expect(dayFiles.length).toBe(3);
      const padBuf = Buffer.alloc(Math.max(128 * 1024, Math.ceil(hotSize * 0.6)), 0x20);
      for (const f of dayFiles) {
        fs.appendFileSync(path.join(symbolDir, f), padBuf);
      }

      const diskPadded = store.getDiskUsage(0);
      // Quota = hotSize + ~2.2 files -> target (90%) leaves newest file(s) intact while evicting oldest (day-2025-01-01)
      const oneFileSize = Math.floor(diskPadded.parquetTotalBytes / 3);
      const partialQuotaBytes = hotSize + Math.floor(oneFileSize * 2.2);
      const partialRes = await store.enforceDiskQuota(partialQuotaBytes, 0);

      expect(partialRes.enforced).toBe(true);
      expect(partialRes.evictedFiles).toBeGreaterThanOrEqual(1);
      expect(partialRes.bytesFreed).toBeGreaterThan(0);

      const remaining = fs.readdirSync(symbolDir).sort();
      // Oldest day (2025-01-01) must be evicted first; newest day (2025-01-03) must survive!
      expect(remaining.some((f) => f.startsWith('day-2025-01-01'))).toBe(false);
      expect(remaining.some((f) => f.startsWith('day-2025-01-03'))).toBe(true);

      // Tighter quota below hotSize evicts all remaining cold Parquet files AND prunes the empty symbol directory
      const fullRes = await store.enforceDiskQuota(Math.max(1024, Math.floor(hotSize * 0.5)), 0);
      expect(fullRes.enforced).toBe(true);
      expect(fs.existsSync(symbolDir)).toBe(false);
    } finally {
      await store.close();
    }
  });

  it('builds per-symbol inventory (including cold-only Parquet metadata recovery), blocks path traversal on purge, and creates verified SQLite backups', async () => {
    const dir = makeTempDir('iv-storage-mgr-');
    tempDirs.push(dir);

    const engine = new StorageEngine({
      baseDir: dir,
      flushIntervalMs: 50,
      enableBootBackup: false,
    });
    await engine.start();

    try {
      // Seed BTCUSDT + ETHUSDT candles and ticks
      engine.ingestCandles([
        makeCandle({ instrumentId: 'BINANCE_SPOT:BTCUSDT', symbol: 'BTCUSDT', openTimeMs: Date.UTC(2025, 0, 1, 12, 0, 0) }),
        makeCandle({ instrumentId: 'BINANCE_SPOT:ETHUSDT', symbol: 'ETHUSDT', openTimeMs: Date.UTC(2025, 0, 1, 12, 0, 0), open: 3200, high: 3250, low: 3180, close: 3220 }),
      ]);
      engine.ingestTimeSales([
        makeTick({ tradeId: 'btc-live-1', instrumentId: 'BINANCE_SPOT:BTCUSDT', symbol: 'BTCUSDT', timestampMs: Date.UTC(2025, 0, 1, 12, 0, 5) }),
        makeTick({ tradeId: 'eth-live-1', instrumentId: 'BINANCE_SPOT:ETHUSDT', symbol: 'ETHUSDT', timestampMs: Date.UTC(2025, 0, 1, 12, 0, 5) }),
      ]);
      await engine.flushWriteBuffer();

      // Archive ticks to cold Parquet and prune from hot DuckDB so symbols also have cold Parquet archives
      await engine.marketStore.archiveTicksToDailyParquet({
        beforeMs: Date.UTC(2025, 0, 2, 0, 0, 0),
        pruneFromHot: true,
      });

      // Quota is locked at fixed 30 GB even if a lower value is requested
      expect(engine.getStorageQuotaGb()).toBe(30);
      const quotaRes = await engine.setStorageQuotaGb(10);
      expect(quotaRes.quotaGb).toBe(30);
      expect(engine.getStorageQuotaGb()).toBe(30);

      // Inventory report lists both symbols with accurate Parquet & candle counts
      const report = await engine.getStorageInventoryReport();
      expect(report.quotaGb).toBe(30);
      expect(report.symbols.map((s) => s.instrumentId).sort()).toEqual([
        'BINANCE_SPOT:BTCUSDT',
        'BINANCE_SPOT:ETHUSDT',
      ]);
      const btcRow = report.symbols.find((s) => s.instrumentId === 'BINANCE_SPOT:BTCUSDT')!;
      expect(btcRow.candleRows).toBe(1);
      expect(btcRow.parquetFilesCount).toBe(1);

      // Path traversal defense: attempting to purge '..' or '.' must NOT delete BTCUSDT or ETHUSDT Parquet!
      const travRes = await engine.purgeInstrumentCache('..');
      expect(travRes.deletedParquetFiles).toBe(0);
      const reportAfterTrav = await engine.getStorageInventoryReport();
      expect(reportAfterTrav.summary.parquetFilesCount).toBe(2);

      // Purge BTCUSDT completely (hot DuckDB + cold Parquet + HotCache + WAL)
      const purgeRes = await engine.purgeInstrumentCache('BINANCE_SPOT:BTCUSDT');
      expect(purgeRes.deletedCandleRows).toBe(1);
      expect(purgeRes.deletedParquetFiles).toBe(1);

      // HotCache for BTCUSDT must be cleared immediately
      expect(engine.hotCache.getRecentCandles('BINANCE_SPOT:BTCUSDT', '1m', 10)).toBeNull();
      // ETHUSDT remains completely intact!
      const reportAfterPurge = await engine.getStorageInventoryReport();
      expect(reportAfterPurge.symbols.map((s) => s.instrumentId)).toEqual(['BINANCE_SPOT:ETHUSDT']);

      // 1-click verified workspace backup
      const bak = engine.createVerifiedWorkspaceBackup(5);
      expect(bak.success).toBe(true);
      expect(bak.backupPath).toBeTruthy();
      expect(bak.sizeBytes).toBeGreaterThan(0);
      expect(bak.backupCount).toBeGreaterThanOrEqual(1);
      expect(fs.existsSync(bak.backupPath!)).toBe(true);
    } finally {
      await engine.stop();
    }
  });

  it('enforces FIFO rolling window rollover across Forex 2Y OHLC, 30D 1m Bid/Ask, Footprint clusters, Large orders, and 90D cold tick Parquet', async () => {
    const dir = makeTempDir('iv-fifo-rollover-');
    tempDirs.push(dir);

    const engine = new StorageEngine({
      baseDir: dir,
      flushIntervalMs: 50,
      enableBootBackup: false,
      enableTickJournal: false,
    });
    await engine.start();

    try {
      const nowMs = Date.UTC(2025, 5, 1, 12, 0, 0);
      const dayMs = 86_400_000;

      // 1. Seed Forex 1m (35d old + fresh), Forex 1h (800d old + fresh), Forex 1D (800d old + fresh)
      await engine.marketStore.upsertCandlesBatch([
        makeCandle({ instrumentId: 'EXNESS:FOREX:EURUSD', symbol: 'EURUSD', provider: 'EXNESS_API', productType: 'FOREX', timeframe: '1m', openTimeMs: nowMs - 35 * dayMs }),
        makeCandle({ instrumentId: 'EXNESS:FOREX:EURUSD', symbol: 'EURUSD', provider: 'EXNESS_API', productType: 'FOREX', timeframe: '1m', openTimeMs: nowMs - 2 * dayMs }),
        makeCandle({ instrumentId: 'EXNESS:FOREX:EURUSD', symbol: 'EURUSD', provider: 'EXNESS_API', productType: 'FOREX', timeframe: '1h', openTimeMs: nowMs - 800 * dayMs }),
        makeCandle({ instrumentId: 'EXNESS:FOREX:EURUSD', symbol: 'EURUSD', provider: 'EXNESS_API', productType: 'FOREX', timeframe: '1h', openTimeMs: nowMs - 10 * dayMs }),
        makeCandle({ instrumentId: 'EXNESS:FOREX:EURUSD', symbol: 'EURUSD', provider: 'EXNESS_API', productType: 'FOREX', timeframe: '1D', openTimeMs: nowMs - 800 * dayMs }),
        makeCandle({ instrumentId: 'EXNESS:FOREX:EURUSD', symbol: 'EURUSD', provider: 'EXNESS_API', productType: 'FOREX', timeframe: '1D', openTimeMs: nowMs - 10 * dayMs }),
      ]);

      // 2. Seed Footprint clusters (40d old + fresh)
      await engine.upsertFootprintClusters([
        {
          instrumentId: 'EXNESS:FOREX:EURUSD',
          symbol: 'EURUSD',
          provider: 'EXNESS_API',
          productType: 'FOREX',
          timeframe: '1m',
          candleOpenMs: nowMs - 40 * dayMs,
          tickSize: 0.0001,
          totalBidVolume: 10,
          totalAskVolume: 12,
          totalUnclassifiedVolume: 0,
          candleDelta: 2,
          totalVolume: 22,
          tradeCount: 5,
          provenance: 'TEST',
          aggressorClassification: 'QUOTE_RULE',
          isEstimated: false,
          updatedAtMs: nowMs - 40 * dayMs,
          levelsPacked: [[1.085, 10, 12, 0, 5]],
        },
        {
          instrumentId: 'EXNESS:FOREX:EURUSD',
          symbol: 'EURUSD',
          provider: 'EXNESS_API',
          productType: 'FOREX',
          timeframe: '1m',
          candleOpenMs: nowMs - 2 * dayMs,
          tickSize: 0.0001,
          totalBidVolume: 15,
          totalAskVolume: 20,
          totalUnclassifiedVolume: 0,
          candleDelta: 5,
          totalVolume: 35,
          tradeCount: 9,
          provenance: 'TEST',
          aggressorClassification: 'QUOTE_RULE',
          isEstimated: false,
          updatedAtMs: nowMs - 2 * dayMs,
          levelsPacked: [[1.086, 15, 20, 0, 9]],
        },
      ]);

      // 3. Seed Large orders (40d old on an idle symbol + fresh on BTCUSDT)
      await engine.marketStore.insertLargeOrdersBatch([
        {
          eventId: 'lo-old',
          instrumentId: 'BINANCE_SPOT:SOLUSDT',
          symbol: 'SOLUSDT',
          provider: 'BINANCE',
          timestampMs: nowMs - 40 * dayMs,
          price: 180,
          qty: 500,
          notionalValue: 90_000,
          side: 'BUY',
          eventType: 'WHALE_TRADE',
          thresholdUsed: 50_000,
        },
        {
          eventId: 'lo-fresh',
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE',
          timestampMs: nowMs - 2 * dayMs,
          price: 95_000,
          qty: 5,
          notionalValue: 475_000,
          side: 'SELL',
          eventType: 'WHALE_TRADE',
          thresholdUsed: 100_000,
        },
      ]);

      // 4. Seed 100-day-old & 5-day-old daily UTC tick Parquet files
      await engine.marketStore.insertTimeSalesBatch([
        makeTick({ tradeId: 'old-pq', timestampMs: nowMs - 100 * dayMs }),
        makeTick({ tradeId: 'fresh-pq', timestampMs: nowMs - 5 * dayMs }),
      ]);
      await engine.marketStore.archiveTicksToDailyParquet({ beforeMs: nowMs, pruneFromHot: true });

      const rollover = await engine.enforceRollingWindowRollover({ nowMs });
      expect(rollover.prunedFootprintClusters).toBe(1);
      expect(rollover.prunedLargeOrders).toBe(1);
      expect(rollover.prunedParquetFiles).toBe(1);

      // Verify fresh candles survived and old candles beyond 30d / 730d rolled off cleanly
      const m1 = await engine.marketStore.queryCandles({ instrumentId: 'EXNESS:FOREX:EURUSD', timeframe: '1m', limit: 20 });
      const h1 = await engine.marketStore.queryCandles({ instrumentId: 'EXNESS:FOREX:EURUSD', timeframe: '1h', limit: 20 });
      const d1 = await engine.marketStore.queryCandles({ instrumentId: 'EXNESS:FOREX:EURUSD', timeframe: '1D', limit: 20 });
      expect(m1.length).toBe(1);
      expect(m1[0].openTimeMs).toBe(nowMs - 2 * dayMs);
      expect(h1.length).toBe(1);
      expect(h1[0].openTimeMs).toBe(nowMs - 10 * dayMs);
      expect(d1.length).toBe(1);
      expect(d1[0].openTimeMs).toBe(nowMs - 10 * dayMs);

      const fps = await engine.getFootprintClusters({ instrumentId: 'EXNESS:FOREX:EURUSD', timeframe: '1m' });
      expect(fps.length).toBe(1);
      expect(fps[0].candleOpenMs).toBe(nowMs - 2 * dayMs);

      const los = await engine.marketStore.queryLargeOrders({ instrumentId: 'BINANCE_SPOT:BTCUSDT', limit: 10 });
      expect(los.map((e) => e.eventId)).toEqual(['lo-fresh']);

      const ticksAfter = await engine.marketStore.queryTimeSales({ instrumentId: 'BINANCE_SPOT:BTCUSDT', limit: 10 });
      expect(ticksAfter.map((t) => t.tradeId)).toEqual(['fresh-pq']);
    } finally {
      await engine.stop();
    }
  });

  it('retains disk-backed Time & Sales and Large Orders across repeated calls after hot ring-buffer hydration', async () => {
    const dir = makeTempDir('iv-storage-hydrate-');
    tempDirs.push(dir);

    const engine1 = new StorageEngine({
      baseDir: dir,
      flushIntervalMs: 50,
      enableBootBackup: false,
      enableTickJournal: false,
    });
    await engine1.start();
    const t0 = Date.UTC(2025, 0, 10, 14, 0, 0);
    await engine1.ingestTimeSales(
      [
        makeTick({ tradeId: 'disk-1', qty: 0.8, price: 100_000, quoteValue: 80_000, timestampMs: t0 + 1000 }),
        makeTick({ tradeId: 'disk-2', qty: 1.2, price: 100_000, quoteValue: 120_000, timestampMs: t0 + 2000 }),
        makeTick({ tradeId: 'disk-3', qty: 0.4, price: 100_000, quoteValue: 0, timestampMs: t0 + 3000 }), // quoteValue=0 falls back to price*qty ($40K)
      ],
      { autoDetectLargeOrderThreshold: 50_000 },
    );
    await engine1.stop();

    const engine2 = new StorageEngine({
      baseDir: dir,
      flushIntervalMs: 50,
      enableBootBackup: false,
      enableTickJournal: false,
    });
    await engine2.start();
    try {
      // Call #1 hydrates hot cache from DuckDB; Call #2 uses hydrated path -> BOTH must preserve all historical records!
      const ts1 = await engine2.getTimeSales({ instrumentId: 'BINANCE_SPOT:BTCUSDT', limit: 50 });
      const ts2 = await engine2.getTimeSales({ instrumentId: 'BINANCE_SPOT:BTCUSDT', limit: 50 });
      expect(ts1.ticks.map((t) => t.tradeId)).toEqual(['disk-3', 'disk-2', 'disk-1']);
      expect(ts2.ticks.map((t) => t.tradeId)).toEqual(['disk-3', 'disk-2', 'disk-1']);
      expect(ts2.ticks.find((t) => t.tradeId === 'disk-3')?.quoteValue).toBe(40_000);

      const lo1 = await engine2.getLargeOrders({ instrumentId: 'BINANCE_SPOT:BTCUSDT', limit: 50 });
      const lo2 = await engine2.getLargeOrders({ instrumentId: 'BINANCE_SPOT:BTCUSDT', limit: 50 });
      expect(lo1.events.map((e) => e.qty)).toEqual([1.2, 0.8]);
      expect(lo2.events.map((e) => e.qty)).toEqual([1.2, 0.8]);
    } finally {
      await engine2.stop();
    }
  });

  it('deduplicates intra-batch large_orders, updates SQLite alert/position fields, guards non-finite inputs, purges depth/large-order Parquet, and blocks post-close DuckDB reopen', async () => {
    const dir = makeTempDir('iv-db-audit-fixes-');
    tempDirs.push(dir);

    const engine = new StorageEngine({
      baseDir: dir,
      flushIntervalMs: 50,
      enableBootBackup: false,
      enableTickJournal: false,
    });
    await engine.start();

    try {
      const nowMs = Date.now();

      // 1. Intra-batch duplicate event_id in large_orders must not poison-pill DuckDB ON CONFLICT
      await engine.marketStore.insertLargeOrdersBatch([
        {
          eventId: 'dup-ev-1',
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE',
          timestampMs: nowMs,
          price: 95_000,
          qty: 2,
          notionalValue: 190_000,
          side: 'BUY',
          eventType: 'WHALE_TRADE',
          thresholdUsed: 50_000,
        },
        {
          eventId: 'dup-ev-1',
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE',
          timestampMs: nowMs + 500,
          price: 95_100,
          qty: 3,
          notionalValue: 285_300,
          side: 'BUY',
          eventType: 'WHALE_TRADE',
          thresholdUsed: 50_000,
        },
      ]);
      const loRes = await engine.marketStore.queryLargeOrders({ instrumentId: 'BINANCE_SPOT:BTCUSDT', limit: 10 });
      expect(loRes).toHaveLength(1);
      expect(loRes[0].qty).toBe(3);

      // 2. SQLite upsertPriceAlert & upsertPaperPosition must persist edited condition/target_price/entry_price
      engine.appStore.upsertPriceAlert({
        id: 'al-1',
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        condition: 'CROSS_ABOVE',
        targetPrice: 95_000,
        status: 'ACTIVE',
        note: 'initial',
        triggeredPrice: null,
        createdAtMs: nowMs,
        triggeredAtMs: null,
        updatedAtMs: nowMs,
      });
      engine.appStore.upsertPriceAlert({
        id: 'al-1',
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        condition: 'CROSS_BELOW',
        targetPrice: 92_500,
        status: 'ACTIVE',
        note: 'edited',
        triggeredPrice: null,
        createdAtMs: nowMs,
        triggeredAtMs: null,
        updatedAtMs: nowMs + 1000,
      });
      const alerts = engine.appStore.listPriceAlerts('BINANCE_SPOT:BTCUSDT');
      expect(alerts[0].condition).toBe('CROSS_BELOW');
      expect(alerts[0].targetPrice).toBe(92_500);

      engine.appStore.upsertPaperPosition({
        id: 'pos-1',
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        side: 'BUY',
        qty: 1,
        entryPrice: 95_000,
        currentPrice: 95_100,
        stopLoss: null,
        takeProfit: null,
        realizedPnl: 0,
        status: 'OPEN',
        openedAtMs: nowMs,
        closedAtMs: null,
        updatedAtMs: nowMs,
      });
      engine.appStore.upsertPaperPosition({
        id: 'pos-1',
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        side: 'BUY',
        qty: 2,
        entryPrice: 94_500,
        currentPrice: 94_600,
        stopLoss: null,
        takeProfit: null,
        realizedPnl: 0,
        status: 'OPEN',
        openedAtMs: nowMs,
        closedAtMs: null,
        updatedAtMs: nowMs + 1000,
      });
      const positions = engine.appStore.listPaperPositions('OPEN');
      expect(positions[0].qty).toBe(2);
      expect(positions[0].entryPrice).toBe(94_500);

      // 3. Non-finite sequence in depth snapshot + non-finite query limits must not throw
      await engine.marketStore.insertDepthSnapshotsBatch([
        {
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE',
          productType: 'SPOT',
          timestampMs: nowMs,
          sequence: Number.NaN,
          tickSize: 1,
          bestBid: 95_000,
          bestAsk: 95_001,
          bids: [{ price: 95_000, quantity: 5 }],
          asks: [{ price: 95_001, quantity: 4 }],
        },
      ]);
      const snaps = await engine.marketStore.queryDepthSnapshots({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        limit: Number.NaN,
      });
      expect(snaps).toHaveLength(1);
      expect(snaps[0].sequence).toBeNull();

      // 4. Archive large_orders to Parquet atomically (zero .tmp left), then purgeInstrumentCache must clear depth + Parquet
      await engine.marketStore.archiveToParquet();
      const tmpFiles = fs
        .readdirSync(dir, { recursive: true })
        .map(String)
        .filter((f) => f.endsWith('.parquet.tmp'));
      expect(tmpFiles).toHaveLength(0);

      await engine.purgeInstrumentCache('BINANCE_SPOT:BTCUSDT');
      const snapsAfter = await engine.marketStore.queryDepthSnapshots({ instrumentId: 'BINANCE_SPOT:BTCUSDT' });
      const loAfter = await engine.marketStore.queryLargeOrders({ instrumentId: 'BINANCE_SPOT:BTCUSDT' });
      expect(snapsAfter).toHaveLength(0);
      expect(loAfter).toHaveLength(0);

      // 5. Non-finite startTimeMs/endTimeMs/limit in queryCandles must not produce invalid SQL
      const safeCandles = await engine.marketStore.queryCandles({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        timeframe: '1m',
        limit: Number.POSITIVE_INFINITY,
        startTimeMs: Number.NaN,
        endTimeMs: Number.POSITIVE_INFINITY,
      });
      expect(Array.isArray(safeCandles)).toBe(true);
    } finally {
      await engine.stop();
    }

    // 6. After stop(), DuckDbMarketStore must reject late operations instead of silently re-opening
    await expect(
      engine.marketStore.queryCandles({ instrumentId: 'BINANCE_SPOT:BTCUSDT', timeframe: '1m' }),
    ).rejects.toThrow(/closed/i);
  });
});
