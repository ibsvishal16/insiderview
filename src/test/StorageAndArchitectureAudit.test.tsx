import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import {
  StorageEngine,
  sanitizeTimeframeSegment,
  type StoredCandle,
  type TimeSalesTick,
} from '../../electron/storage';
import { MarketFeedManager } from '../../electron/feeds/market-feed-manager';
import type { MarketFeedAdapter } from '../../electron/feeds/types';
import { HistoricalDataManager } from '../services/historical-data-manager';
import { backendClient } from '../services/backend-client';
import { StatusBar, formatStorageBytes } from '../components/layout/StatusBar';
import { useAppStore } from '../store/useAppStore';

function makeCandle(
  instrumentId: string,
  symbol: string,
  timeframe: string,
  openTimeMs: number,
  close: number,
  overrides: Partial<StoredCandle> = {},
): StoredCandle {
  return {
    instrumentId,
    symbol,
    provider: 'BINANCE',
    productType: 'SPOT',
    timeframe,
    openTimeMs,
    open: close - 10,
    high: close + 15,
    low: close - 20,
    close,
    volume: 12.5,
    buyVolume: 7.5,
    sellVolume: 5.0,
    tradeCount: 42,
    isComplete: true,
    source: 'test',
    updatedAtMs: openTimeMs + 60_000,
    ...overrides,
  };
}

describe('Architecture & 3-Tier Storage Audit Regression Suite', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'iv-storage-audit-'));
  });

  afterEach(() => {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Best-effort temp cleanup on Windows
    }
  });

  it('re-hydrates from DuckDB after MarketHotCache LRU eviction instead of returning 1 live bar, bounds quotes, and preserves 24h volume', async () => {
    const storage = new StorageEngine({
      baseDir: tmpDir,
      hotCache: {
        maxCandleSeries: 2,
        maxQuotes: 32,
      },
    });
    await storage.start();

    try {
      const baseMs = 1_700_000_040_000;
      const btcBars = Array.from({ length: 5 }, (_, idx) =>
        makeCandle('BINANCE:SPOT:BTCUSDT', 'BTCUSDT', '1m', baseMs + idx * 60_000, 90_000 + idx * 50),
      );
      storage.ingestCandles(btcBars);
      await storage.flushWriteBuffer();

      // Hydrate BTC once, then evict BTC from the 2-slot LRU by ingesting ETH + SOL
      const firstRead = await storage.getCandles({
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1m',
        limit: 10,
      });
      expect(firstRead.candles).toHaveLength(5);

      storage.ingestCandles([makeCandle('BINANCE:SPOT:ETHUSDT', 'ETHUSDT', '1m', baseMs, 3_100)]);
      storage.ingestCandles([makeCandle('BINANCE:SPOT:SOLUSDT', 'SOLUSDT', '1m', baseMs, 190)]);

      // A single new live bar arrives for evicted BTCUSDT before user switches back to BTCUSDT
      storage.ingestCandles([
        makeCandle('BINANCE:SPOT:BTCUSDT', 'BTCUSDT', '1m', baseMs + 5 * 60_000, 90_300, {
          isComplete: false,
        }),
      ]);

      const revisited = await storage.getCandles({
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1m',
        limit: 10,
      });
      expect(revisited.candles).toHaveLength(6);
      expect(revisited.candles[0].openTimeMs).toBe(baseMs);
      expect(revisited.candles[5].close).toBe(90_300);

      // Verify 24h quote volume is preserved (not inflated on every tick) and quotes Map is LRU-bounded
      storage.hotCache.setQuote({
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        lastPrice: 90_300,
        changeAbs: 100,
        changePercent: 0.11,
        volume24h: 25_000,
        updatedAtMs: baseMs,
      });
      storage.hotCache.pushTick({
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE',
        timestampMs: baseMs + 1_000,
        tradeId: 't-1',
        price: 90_310,
        qty: 2.5,
        quoteValue: 225_775,
        side: 'BUY',
        isBuyerMaker: false,
      });
      const btcQuote = storage.hotCache.getQuote('BINANCE:SPOT:BTCUSDT');
      expect(btcQuote?.lastPrice).toBe(90_310);
      expect(btcQuote?.volume24h).toBe(25_000);

      for (let i = 0; i < 60; i++) {
        storage.hotCache.setQuote({
          instrumentId: `BINANCE:SPOT:SYM${i}USDT`,
          symbol: `SYM${i}USDT`,
          lastPrice: 10 + i,
          changeAbs: 0,
          changePercent: 0,
          volume24h: 100,
          updatedAtMs: baseMs + i,
        });
      }
      expect(storage.hotCache.stats().quotesCount).toBeLessThanOrEqual(32);
    } finally {
      await storage.stop();
    }
  });

  it('isolates 1m vs 1M Parquet partitions on Windows NTFS, prevents stale candle overwrites, resamples 6h, and reports full DB disk sizes', async () => {
    expect(sanitizeTimeframeSegment('1m')).toBe('1MIN');
    expect(sanitizeTimeframeSegment('1M')).toBe('1MO');
    expect(sanitizeTimeframeSegment('1m')).not.toBe(sanitizeTimeframeSegment('1M'));

    const storage = new StorageEngine({ baseDir: tmpDir });
    await storage.start();

    try {
      const sixHourBucketMs = 21_600_000;
      const alignedStart = Math.floor(1_700_000_000_000 / sixHourBucketMs) * sixHourBucketMs;

      // 1. Insert 6 x 1m bars and 1 x 1M (monthly) bar for the same instrument
      const oneMinBars = Array.from({ length: 6 }, (_, idx) =>
        makeCandle('BINANCE:SPOT:BTCUSDT', 'BTCUSDT', '1m', alignedStart + idx * 60_000, 91_000 + idx * 10, {
          updatedAtMs: alignedStart + 500_000,
          isComplete: true,
        }),
      );
      const oneMonthBar = makeCandle('BINANCE:SPOT:BTCUSDT', 'BTCUSDT', '1M', alignedStart, 99_999, {
        updatedAtMs: alignedStart + 500_000,
        isComplete: true,
      });

      storage.ingestCandles([...oneMinBars, oneMonthBar]);
      await storage.flushWriteBuffer();

      // 2. Attempt to overwrite the completed 1m bar[0] with an older, incomplete backfill bar
      await storage.marketStore.upsertCandlesBatch([
        makeCandle('BINANCE:SPOT:BTCUSDT', 'BTCUSDT', '1m', alignedStart, 77_777, {
          updatedAtMs: alignedStart + 1_000, // older updatedAtMs!
          isComplete: false,
        }),
      ]);

      const checkBeforeArchive = await storage.marketStore.queryCandles({
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1m',
        limit: 10,
      });
      expect(checkBeforeArchive[0].close).toBe(91_000);
      expect(checkBeforeArchive[0].isComplete).toBe(true);

      // 3. Test 6h resampling from 1m bars
      const resampled6h = await storage.marketStore.resampleCandlesFrom1m({
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '6h',
        limit: 5,
      });
      expect(resampled6h).toHaveLength(1);
      expect(resampled6h[0].timeframe).toBe('6h');
      expect(resampled6h[0].close).toBe(91_050);

      // 4. Archive to Parquet and verify 1MIN vs 1MO folders and federation queries
      const archiveRes = await storage.archiveToParquet({ pruneBeforeMs: alignedStart + 10_000_000 });
      expect(archiveRes.exportedFiles.some((f) => f.includes('1MIN'))).toBe(true);
      expect(archiveRes.exportedFiles.some((f) => f.includes('1MO'))).toBe(true);

      const queried1m = await storage.marketStore.queryCandles({
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1m',
        limit: 10,
      });
      const queried1M = await storage.marketStore.queryCandles({
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1M',
        limit: 10,
      });
      expect(queried1m).toHaveLength(6);
      expect(queried1M).toHaveLength(1);
      expect(queried1M[0].close).toBe(99_999);

      // 5. Verify cached zero-SQL disk size summary & telemetry
      await storage.marketStore.checkpoint();
      const sizeSummary = storage.getDatabaseSizeSummary(0);
      expect(sizeSummary.sqliteBytes).toBeGreaterThan(0);
      expect(sizeSummary.duckdbBytes).toBeGreaterThan(0);
      expect(sizeSummary.parquetBytes).toBeGreaterThan(0);
      expect(sizeSummary.parquetFilesCount).toBeGreaterThanOrEqual(2);
      expect(sizeSummary.totalBytes).toBe(
        sizeSummary.sqliteBytes + sizeSummary.duckdbBytes + sizeSummary.parquetBytes,
      );
    } finally {
      await storage.stop();
    }
  });

  it('survives corrupted SQLite JSON rows gracefully and performs O(1) fast instrument lookup', () => {
    const sqlitePath = path.join(tmpDir, 'corrupt_check.sqlite3');
    const storage = new StorageEngine({ baseDir: tmpDir, sqliteDbPath: sqlitePath });
    storage.appStore.open();
    storage.appStore.upsertInstrumentsBatch([
      {
        id: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        displayName: 'Bitcoin / Tether',
        assetCategory: 'CRYPTO',
        baseCurrency: 'BTC',
        quoteCurrency: 'USDT',
        dataProvider: 'BINANCE_SPOT',
        productType: 'SPOT',
        providerSymbol: 'BTCUSDT',
        providerPair: 'BTCUSDT',
        marginCurrency: null,
        pipSize: 0.01,
        pricePrecision: 2,
        quantityPrecision: 5,
        isActive: true,
        feedStatus: 'LIVE',
        lastDiscoveredAt: null,
      },
    ]);
    storage.appStore.close();

    // Inject malformed JSON directly into SQLite tables
    const rawDb = new DatabaseSync(sqlitePath);
    rawDb
      .prepare('INSERT INTO app_settings (key, category, value_json, updated_at_ms) VALUES (?, ?, ?, ?)')
      .run('broken_setting', 'general', '{invalid_json', Date.now());
    rawDb
      .prepare('INSERT INTO watchlists (id, name, symbols_json, sort_order, updated_at_ms) VALUES (?, ?, ?, ?, ?)')
      .run('wl-broken', 'Broken WL', '[unclosed', 0, Date.now());
    rawDb
      .prepare(
        'INSERT INTO chart_drawings (instrument_id, timeframe, drawings_json, version, updated_at_ms) VALUES (?, ?, ?, ?, ?)',
      )
      .run('BINANCE:SPOT:BTCUSDT', '1m', '{bad_drawings', 1, Date.now());
    rawDb.close();

    storage.appStore.open();
    try {
      expect(storage.appStore.getSetting('broken_setting').exists).toBe(false);
      const wls = storage.appStore.listWatchlists();
      expect(wls).toHaveLength(1);
      expect(wls[0].symbols).toEqual([]);
      expect(storage.appStore.getDrawings('BINANCE:SPOT:BTCUSDT', '1m').drawings).toEqual([]);

      const fastHit = storage.appStore.getFastLookupInstrument('BINANCE:SPOT:BTCUSDT', 'BTCUSDT', 'SPOT');
      expect(fastHit?.id).toBe('BINANCE:SPOT:BTCUSDT');
      expect(fastHit?.pipSize).toBe(0.01);
    } finally {
      storage.appStore.close();
    }
  });

  it('retains distinct same-millisecond trades across MarketFeedManager polls while deduplicating seen tradeIds', async () => {
    const storage = new StorageEngine({ baseDir: tmpDir });
    await storage.start();

    let pollStep = 0;
    const mockAdapter: MarketFeedAdapter = {
      id: 'BINANCE',
      canHandle: () => true,
      getDefaultInstruments: () => [],
      fetchInstruments: async () => [],
      getStatus: () => [],
      fetchCandles: async () => [makeCandle('BINANCE:SPOT:BTCUSDT', 'BTCUSDT', '1m', 1_700_000_040_000, 92_000)],
      fetchRecentTrades: async (): Promise<TimeSalesTick[]> => {
        pollStep += 1;
        if (pollStep === 1) {
          return [
            {
              instrumentId: 'BINANCE:SPOT:BTCUSDT',
              symbol: 'BTCUSDT',
              provider: 'BINANCE',
              timestampMs: 1_700_000_050_500,
              tradeId: '1001',
              price: 92_000,
              qty: 0.5,
              quoteValue: 46_000,
              side: 'BUY',
              isBuyerMaker: false,
            },
          ];
        }
        return [
          {
            instrumentId: 'BINANCE:SPOT:BTCUSDT',
            symbol: 'BTCUSDT',
            provider: 'BINANCE',
            timestampMs: 1_700_000_050_500, // Exact same millisecond!
            tradeId: '1001', // Already seen -> deduplicate
            price: 92_000,
            qty: 0.5,
            quoteValue: 46_000,
            side: 'BUY',
            isBuyerMaker: false,
          },
          {
            instrumentId: 'BINANCE:SPOT:BTCUSDT',
            symbol: 'BTCUSDT',
            provider: 'BINANCE',
            timestampMs: 1_700_000_050_500, // Exact same millisecond, new tradeId -> MUST NOT DROP!
            tradeId: '1002',
            price: 92_005,
            qty: 1.25,
            quoteValue: 115_006.25,
            side: 'BUY',
            isBuyerMaker: false,
          },
        ];
      },
      fetchOrderBook: async () => ({
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE',
        productType: 'SPOT',
        tickSize: 0.01,
        status: 'SYNCHRONIZED',
        statusReason: null,
        sequence: 1,
        exchangeTimestampMs: Date.now(),
        updatedAtMs: Date.now(),
        requestedDepth: 50,
        supportedMaxDepth: 500,
        aggregationStep: 0,
        rawBidCount: 1,
        rawAskCount: 1,
        bestBid: 91_999,
        bestAsk: 92_001,
        spread: 2,
        spreadPct: 0.002,
        midpoint: 92_000,
        totalBidQty: 1,
        totalAskQty: 1,
        bids: [{ price: 91_999, quantity: 1, total: 1 }],
        asks: [{ price: 92_001, quantity: 1, total: 1 }],
        metrics: { snapshotCount: 1, updateCount: 0, gapResyncCount: 0, staleEventsCount: 0 },
      }),
    };

    const manager = new MarketFeedManager({
      storage,
      adapters: [mockAdapter],
      enableAutoPoll: false,
    });
    manager.start();
    manager.subscribe({
      ownerId: 'test-pane',
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1m',
    });

    try {
      await manager.pollActiveSubscriptions();
      await manager.pollActiveSubscriptions();
      const tape = await storage.getTimeSales({ instrumentId: 'BINANCE:SPOT:BTCUSDT', limit: 10 });
      const tradeIds = tape.ticks.map((t) => t.tradeId).sort();
      expect(tradeIds).toEqual(['1001', '1002']);
    } finally {
      manager.stop();
      await storage.stop();
    }
  });

  it('matches lowercase 1m series keys when HistoricalDataManager applies symbol-only live candle updates', async () => {
    const hdm = new HistoricalDataManager();
    const fetchSpy = vi.spyOn(backendClient, 'fetchCandles').mockResolvedValueOnce({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1m',
      count: 2,
      candles: [
        {
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          timeframe: '1m',
          openTimeMs: 1_700_000_040_000,
          open: 90_000,
          high: 90_100,
          low: 89_950,
          close: 90_050,
          volume: 10,
          isComplete: true,
          source: 'test',
          ingestedAt: new Date().toISOString(),
        },
        {
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          timeframe: '1m',
          openTimeMs: 1_700_000_100_000,
          open: 90_050,
          high: 90_120,
          low: 90_020,
          close: 90_100,
          volume: 5,
          isComplete: false,
          source: 'test',
          ingestedAt: new Date().toISOString(),
        },
      ],
      gaps: [],
      hasMoreBefore: false,
    });

    try {
      await hdm.loadInitialWindow({
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1m',
        limit: 50,
      });

      const applied = hdm.applyLiveCandle('BTCUSDT', '1m', {
        symbol: 'BTCUSDT',
        timeframe: '1m',
        openTimeMs: 1_700_000_100_000,
        open: 90_050,
        high: 90_250,
        low: 90_020,
        close: 90_220,
        volume: 8.5,
        isComplete: false,
        source: 'live',
        ingestedAt: new Date().toISOString(),
      });

      expect(applied.updatedWindow).toBe(true);
      expect(applied.candles?.[applied.candles.length - 1]?.close).toBe(90_220);
    } finally {
      fetchSpy.mockRestore();
      hdm.clear();
    }
  });

  it('renders live Database Size in the bottom StatusBar and full SQLite/DuckDB/Parquet breakdown in Diagnostics', () => {
    expect(formatStorageBytes(undefined)).toBe('—');
    expect(formatStorageBytes(512)).toBe('512 B');
    expect(formatStorageBytes(1024 * 50)).toBe('50.0 KB');
    expect(formatStorageBytes(15 * 1024 * 1024)).toBe('15.00 MB');
    expect(formatStorageBytes(2.5 * 1024 * 1024 * 1024)).toBe('2.50 GB');

    useAppStore.getState().setBackendStatus({
      state: 'CONNECTED',
      port: null,
      uptimeSeconds: 120,
      database: {
        connected: true,
        path: 'e:/Insiderview-Desktop/data/storage/app_state.sqlite3',
        journalMode: 'wal',
        foreignKeys: true,
        schemaVersion: '1',
        instrumentCount: 412,
        totalSizeBytes: 15 * 1024 * 1024,
        sqliteSizeBytes: 1 * 1024 * 1024,
        duckdbSizeBytes: 10 * 1024 * 1024,
        parquetSizeBytes: 4 * 1024 * 1024,
        parquetFilesCount: 3,
      },
      lastCheckedAt: new Date().toISOString(),
      errorMessage: null,
    });

    render(<StatusBar />);

    const diagBtn = screen.getByTestId('statusbar-diagnostics-btn');
    fireEvent.click(diagBtn);

    expect(screen.getByTestId('diag-total-db-size').textContent).toContain('15.00 MB');
    expect(screen.getByTestId('diag-sqlite-db-size').textContent).toContain('1.00 MB');
    expect(screen.getByTestId('diag-duckdb-size').textContent).toContain('10.00 MB');
    expect(screen.getByTestId('diag-parquet-size').textContent).toContain('4.00 MB (3)');
  });

  it('automatically deletes oldest expired candle & tick rows in DuckDB when new candles extend past the 30-day rolling window', async () => {
    const storage = new StorageEngine({ baseDir: tmpDir });
    await storage.start();

    try {
      const hourMs = 3_600_000;
      const t0 = 1_700_000_000_000;

      // 1. Insert exact 30 days of 1h candles (720 bars: t0 .. t0 + 719h) -> all 720 must remain
      const initial30d = Array.from({ length: 720 }, (_, i) =>
        makeCandle('BINANCE:SPOT:BTCUSDT', 'BTCUSDT', '1h', t0 + i * hourMs, 90_000 + i),
      );
      await storage.marketStore.upsertCandlesBatch(initial30d);

      let stored = await storage.marketStore.queryCandles({
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1h',
        limit: 1000,
      });
      expect(stored).toHaveLength(720);
      expect(stored[0].openTimeMs).toBe(t0);
      expect(stored[719].openTimeMs).toBe(t0 + 719 * hourMs);

      // 2. Add 1 new candle at t0 + 720h -> oldest candle (t0) is automatically deleted!
      await storage.marketStore.upsertCandlesBatch([
        makeCandle('BINANCE:SPOT:BTCUSDT', 'BTCUSDT', '1h', t0 + 720 * hourMs, 95_000),
      ]);
      stored = await storage.marketStore.queryCandles({
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1h',
        limit: 1000,
      });
      expect(stored).toHaveLength(720);
      expect(stored[0].openTimeMs).toBe(t0 + hourMs);
      expect(stored[719].openTimeMs).toBe(t0 + 720 * hourMs);

      // 3. Add another new candle at t0 + 721h -> oldest (t0 + 1h) is automatically deleted!
      await storage.marketStore.upsertCandlesBatch([
        makeCandle('BINANCE:SPOT:BTCUSDT', 'BTCUSDT', '1h', t0 + 721 * hourMs, 95_500),
      ]);
      stored = await storage.marketStore.queryCandles({
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1h',
        limit: 1000,
      });
      expect(stored).toHaveLength(720);
      expect(stored[0].openTimeMs).toBe(t0 + 2 * hourMs);
      expect(stored[719].openTimeMs).toBe(t0 + 721 * hourMs);

      // 4. Rolling 30-day FIFO also evicts expired time_sales ticks automatically
      await storage.marketStore.insertTimeSalesBatch([
        {
          tradeId: 't-old',
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE',
          timestampMs: t0,
          price: 90_000,
          qty: 1,
          quoteValue: 90_000,
          side: 'BUY',
        },
        {
          tradeId: 't-keep',
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE',
          timestampMs: t0 + 2 * hourMs,
          price: 90_100,
          qty: 2,
          quoteValue: 180_200,
          side: 'SELL',
        },
      ]);
      await storage.marketStore.insertTimeSalesBatch([
        {
          tradeId: 't-new',
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE',
          timestampMs: t0 + 30 * 86_400_000,
          price: 95_000,
          qty: 1.5,
          quoteValue: 142_500,
          side: 'BUY',
        },
      ]);
      const ticks = await storage.marketStore.queryTimeSales({
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        limit: 20,
      });
      // Expired hot tick (t-old) is pruned from the hot `time_sales` table but archived to the
      // 90-day cold ZSTD Parquet tier, so federated queries still return it (no silent data loss).
      expect(ticks.map((t) => t.tradeId)).toEqual(['t-new', 't-keep', 't-old']);
      const archivedParquet = fs
        .readdirSync(tmpDir, { recursive: true })
        .map(String)
        .filter((p) => p.includes('time_sales') && p.endsWith('.parquet'));
      expect(archivedParquet.length).toBeGreaterThan(0);

      // 5. Daily+ candles (1D) preserve > 30 days (multi-year charts remain intact)
      const daily100 = Array.from({ length: 100 }, (_, i) =>
        makeCandle('BINANCE:SPOT:BTCUSDT', 'BTCUSDT', '1D', t0 + i * 86_400_000, 80_000 + i),
      );
      await storage.marketStore.upsertCandlesBatch(daily100);
      const storedDaily = await storage.marketStore.queryCandles({
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1D',
        limit: 200,
      });
      expect(storedDaily).toHaveLength(100);
    } finally {
      await storage.stop();
    }
  });
});
