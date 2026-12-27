import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CircularRingBuffer,
  MarketHotCache,
  SqliteAppStore,
  StorageEngine,
  type StoredCandle,
  type TimeSalesTick,
} from '../../electron/storage';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup race on Windows
    }
  }
});

describe('3-Tier Local Storage Architecture (Ring-Buffer + SQLite WAL + DuckDB/Parquet)', () => {
  it('CircularRingBuffer & MarketHotCache perform O(1) wrap-around, in-place candle updates, and LRU eviction', () => {
    const ring = new CircularRingBuffer<number>(3);
    ring.push(10);
    ring.push(20);
    ring.push(30);
    ring.push(40); // Evicts 10
    expect(ring.size).toBe(3);
    expect(ring.toRecentArray()).toEqual([20, 30, 40]);
    expect(ring.toNewestFirstArray(2)).toEqual([40, 30]);

    const cache = new MarketHotCache({ maxCandleSeries: 2, candleRingCapacity: 50 });
    const baseCandle: StoredCandle = {
      instrumentId: 'NSE:RELIANCE',
      symbol: 'RELIANCE',
      provider: 'LOCAL',
      productType: 'STOCK',
      timeframe: '1m',
      openTimeMs: 60_000,
      open: 2900,
      high: 2910,
      low: 2895,
      close: 2905,
      volume: 100,
      isComplete: false,
      source: 'test',
      updatedAtMs: 60_500,
    };
    cache.upsertCandle(baseCandle);
    // Forming candle update on same openTimeMs updates in-place
    cache.upsertCandle({ ...baseCandle, high: 2920, close: 2918, updatedAtMs: 60_900 });
    const c1 = cache.getRecentCandles('NSE:RELIANCE', '1m', 10);
    expect(c1).toHaveLength(1);
    expect(c1?.[0].close).toBe(2918);
    expect(c1?.[0].high).toBe(2920);

    // Add 2 more series -> LRU evicts least recently used series
    cache.upsertCandle({ ...baseCandle, instrumentId: 'BINANCE:BTCUSDT' });
    cache.upsertCandle({ ...baseCandle, instrumentId: 'EXNESS:EURUSD' });
    expect(cache.stats().candleSeriesCount).toBe(2);
    expect(cache.hasCandleSeries('NSE:RELIANCE', '1m')).toBe(false);
  });

  it('SqliteAppStore persists app state in WAL mode across restarts', () => {
    const dir = makeTempDir('iv-sqlite-wal-');
    const dbPath = path.join(dir, 'app_state.sqlite3');

    const store1 = new SqliteAppStore(dbPath);
    store1.open();
    expect(store1.getJournalMode()).toBe('wal');

    store1.saveSetting('chart_theme', { theme: 'dark', uiStyle: 'aura' }, 'ui');
    store1.saveWorkspaceKey('layout', { activeTab: 'tab-1' });
    store1.upsertWatchlist({ id: 'wl-1', name: 'Core', symbols: ['NSE:RELIANCE'], sortOrder: 0 });
    store1.saveDrawings('NSE:RELIANCE', '5m', [{ id: 'd1', type: 'trendline' }]);
    store1.upsertPriceAlert({
      id: 'alt-1',
      instrumentId: 'NSE:RELIANCE',
      symbol: 'RELIANCE',
      condition: 'CROSS_ABOVE',
      targetPrice: 3000,
      status: 'ACTIVE',
      note: 'Breakout',
      triggeredPrice: null,
      createdAtMs: 1000,
      triggeredAtMs: null,
      updatedAtMs: 1000,
    });
    store1.upsertPaperOrder({
      id: 'ord-1',
      instrumentId: 'NSE:RELIANCE',
      symbol: 'RELIANCE',
      side: 'BUY',
      orderType: 'MARKET',
      qty: 10,
      price: 2910,
      stopLoss: 2880,
      takeProfit: 2980,
      status: 'FILLED',
      fillPrice: 2910,
      createdAtMs: 1000,
      updatedAtMs: 1000,
    });
    store1.upsertPaperPosition({
      id: 'pos-1',
      instrumentId: 'NSE:RELIANCE',
      symbol: 'RELIANCE',
      side: 'BUY',
      qty: 10,
      entryPrice: 2910,
      currentPrice: 2925,
      stopLoss: 2880,
      takeProfit: 2980,
      realizedPnl: 0,
      status: 'OPEN',
      openedAtMs: 1000,
      closedAtMs: null,
      updatedAtMs: 1000,
    });
    store1.close();

    const store2 = new SqliteAppStore(dbPath);
    store2.open();
    expect(store2.getSetting('chart_theme').value).toEqual({ theme: 'dark', uiStyle: 'aura' });
    expect(store2.getAllWorkspaceKeys().layout.value).toEqual({ activeTab: 'tab-1' });
    expect(store2.listWatchlists()[0].symbols).toEqual(['NSE:RELIANCE']);
    expect(store2.getDrawings('NSE:RELIANCE', '5m').drawings).toHaveLength(1);
    expect(store2.listPriceAlerts('NSE:RELIANCE', 'ACTIVE')).toHaveLength(1);
    expect(store2.listPaperOrders()).toHaveLength(1);
    expect(store2.listPaperPositions('OPEN')).toHaveLength(1);
    expect(store2.stats().foreignKeys).toBe(true);
    store2.close();
  });

  it('StorageEngine handles Candles, Time & Sales, Large Orders, 1m->5m Resampling, and ZSTD Parquet Archival', async () => {
    const dir = makeTempDir('iv-storage-engine-');
    const engine = new StorageEngine({ baseDir: dir, flushIntervalMs: 50 });
    await engine.start();

    try {
      // 1. Ingest 5 consecutive 1m candles (00:00 .. 00:04 UTC)
      const baseMs = 1_700_000_100_000 - (1_700_000_100_000 % 300_000);
      const candles1m: StoredCandle[] = Array.from({ length: 5 }, (_, i) => ({
        instrumentId: 'BINANCE:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE',
        productType: 'SPOT',
        timeframe: '1m',
        openTimeMs: baseMs + i * 60_000,
        open: 90_000 + i * 10,
        high: 90_050 + i * 10,
        low: 89_980 + i * 10,
        close: 90_020 + i * 10,
        volume: 1.5 + i,
        tradeCount: 10 + i,
        isComplete: true,
        source: 'test',
        updatedAtMs: baseMs + i * 60_000 + 59_000,
      }));
      engine.ingestCandles(candles1m);

      // Hot Ring-Buffer serves immediately without waiting for DuckDB flush
      const hotCandles = await engine.getCandles({ instrumentId: 'BINANCE:BTCUSDT', timeframe: '1m', limit: 10 });
      expect(hotCandles.source).toBe('ring_buffer');
      expect(hotCandles.candles).toHaveLength(5);

      // 2. Ingest Time & Sales ticks with automatic Large Order (Whale) detection >= 100,000 notional
      const ticks: TimeSalesTick[] = [
        {
          tradeId: 't-small',
          instrumentId: 'BINANCE:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE',
          timestampMs: baseMs + 10_000,
          price: 90_000,
          qty: 0.2,
          quoteValue: 18_000,
          side: 'BUY',
        },
        {
          tradeId: 't-whale',
          instrumentId: 'BINANCE:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE',
          timestampMs: baseMs + 20_000,
          price: 90_050,
          qty: 2.5,
          quoteValue: 225_125,
          side: 'SELL',
        },
      ];
      engine.ingestTimeSales(ticks, { autoDetectLargeOrderThreshold: 100_000 });

      const hotTicks = await engine.getTimeSales({ instrumentId: 'BINANCE:BTCUSDT', limit: 10 });
      expect(hotTicks.source).toBe('ring_buffer');
      expect(hotTicks.ticks[0].tradeId).toBe('t-whale');

      const hotWhales = await engine.getLargeOrders({ instrumentId: 'BINANCE:BTCUSDT', limit: 10 });
      expect(hotWhales.source).toBe('ring_buffer');
      expect(hotWhales.events).toHaveLength(1);
      expect(hotWhales.events[0].notionalValue).toBeCloseTo(225_125);

      // 3. Flush to DuckDB & reset Hot Cache -> verify DuckDB reads + 1m -> 5m resampling
      await engine.flushWriteBuffer();
      engine.resetHotCache();

      const duckCandles = await engine.getCandles({ instrumentId: 'BINANCE:BTCUSDT', timeframe: '1m', limit: 10 });
      expect(duckCandles.source).toBe('duckdb');
      expect(duckCandles.candles).toHaveLength(5);

      // Warm RAM base resample serves 1m -> 5m in <1ms straight from ring_buffer
      const warmResampled5m = await engine.getCandles({ instrumentId: 'BINANCE:BTCUSDT', timeframe: '5m', limit: 10 });
      expect(warmResampled5m.source).toBe('ring_buffer');
      expect(warmResampled5m.candles).toHaveLength(1);

      // Cold-cache 5m query resamples 1m -> 5m via DuckDB SQL
      engine.resetHotCache();
      const resampled5m = await engine.getCandles({ instrumentId: 'BINANCE:BTCUSDT', timeframe: '5m', limit: 10 });
      expect(resampled5m.source).toBe('duckdb_resampled');
      expect(resampled5m.candles).toHaveLength(1);
      expect(resampled5m.candles[0].open).toBe(90_000);
      expect(resampled5m.candles[0].close).toBe(90_060);
      expect(resampled5m.candles[0].high).toBe(90_090);
      expect(resampled5m.candles[0].low).toBe(89_980);

      // 4. Audit Fix #1 regression: simulate cold restart where 1 live candle arrives BEFORE first getCandles()
      // Partial unhydrated RAM must merge with historical DuckDB rows instead of masking the 5 older candles!
      engine.resetHotCache();
      engine.ingestCandles([
        {
          instrumentId: 'BINANCE:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE',
          productType: 'SPOT',
          timeframe: '1m',
          openTimeMs: baseMs + 5 * 60_000,
          open: 90_060,
          high: 90_100,
          low: 90_050,
          close: 90_095,
          volume: Number.NaN, // Audit Fix #3b: NaN sanitization check
          isComplete: false,
          source: 'live',
          updatedAtMs: baseMs + 5 * 60_000 + 5_000,
        },
      ]);

      const mergedAfterRestart = await engine.getCandles({ instrumentId: 'BINANCE:BTCUSDT', timeframe: '1m', limit: 10 });
      expect(mergedAfterRestart.candles).toHaveLength(6);
      expect(mergedAfterRestart.candles[0].openTimeMs).toBe(baseMs);
      expect(mergedAfterRestart.candles[5].openTimeMs).toBe(baseMs + 5 * 60_000);
      await engine.flushWriteBuffer();

      // 5. Archive older bars to ZSTD Parquet & prune from hot DuckDB table -> verify unified read_parquet still returns all 6!
      const archRes1 = await engine.archiveToParquet({ pruneBeforeMs: baseMs + 180_000 });
      expect(archRes1.exportedFiles.length).toBeGreaterThanOrEqual(3);
      expect(archRes1.prunedRows).toBeGreaterThanOrEqual(5); // 3 candles + 2 ticks + 1 large order

      // Back-to-back archival in the same millisecond window must produce distinct sequence filenames (Audit Fix #3b)
      const archRes2 = await engine.archiveToParquet({ pruneBeforeMs: baseMs + 240_000 });
      expect(archRes2.exportedFiles.length).toBeGreaterThanOrEqual(1);
      expect(archRes2.exportedFiles[0]).not.toBe(archRes1.exportedFiles[0]);

      engine.resetHotCache();
      const federatedCandles = await engine.getCandles({ instrumentId: 'BINANCE:BTCUSDT', timeframe: '1m', limit: 10 });
      expect(federatedCandles.candles).toHaveLength(6);
      expect(Number.isFinite(federatedCandles.candles[5].volume)).toBe(true);

      const telemetry = await engine.getTelemetry();
      expect(telemetry.duckdb.parquetFilesCount).toBeGreaterThanOrEqual(4);
      expect(telemetry.sqlite.journalMode).toBe('wal');
    } finally {
      await engine.stop();
    }
  });
});
