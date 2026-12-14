import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { afterEach, describe, expect, it } from 'vitest';
import { MarketHotCache } from '../../electron/storage/hot-ring-buffer';
import { SqliteAppStore } from '../../electron/storage/sqlite-app-store';
import { DuckDbMarketStore } from '../../electron/storage/duckdb-market-store';
import { StorageEngine } from '../../electron/storage/storage-engine';
import type {
  StoredCandle,
  StoredCatalogInstrument,
  StoredFootprintCluster,
  TimeSalesTick,
} from '../../electron/storage/types';
import { computeIndicatorSeries } from '../chart-engine/indicators';
import { computeVolumeProfile } from '../chart-engine/volume-profile';
import { calculateRenkoBricks } from '../chart-engine/renko';
import { calculateHeikinAshi } from '../chart-engine/heikin-ashi';
import {
  computeCompareOverlaySeries,
  computeMansfieldRsSeries,
} from '../chart-engine/compareAndRs';
import {
  checkConditionTriggered,
  evaluateIndicatorAlertCondition,
} from '../utils/alertEngine';
import type {
  CanonicalCandle,
  IndicatorConfig,
  PriceAlertItem,
  Timeframe,
} from '../types/market';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function generateStoredCandles(
  count: number,
  instrumentId = 'BINANCE_SPOT:BTCUSDT',
  symbol = 'BTCUSDT',
  timeframe = '1m',
  stepMs = 60_000,
  startMs = Date.UTC(2026, 9, 1, 0, 0, 0),
): StoredCandle[] {
  const out: StoredCandle[] = new Array(count);
  let price = 48_000;
  for (let i = 0; i < count; i += 1) {
    const wave = Math.sin(i * 0.037) * 32 + Math.cos(i * 0.13) * 14 + ((i % 7) - 3) * 4.5;
    const open = price;
    const close = Math.max(100, Number((open + wave * 0.25).toFixed(2)));
    const high = Number((Math.max(open, close) + 12 + (i % 9) * 3.2).toFixed(2));
    const low = Number((Math.min(open, close) - 11 - (i % 8) * 2.9).toFixed(2));
    const vol = Number((15 + (i % 40) * 1.75).toFixed(4));
    const buyVol = Number((vol * (close >= open ? 0.58 : 0.42)).toFixed(4));
    price = close;
    out[i] = {
      instrumentId,
      symbol,
      provider: 'BINANCE_SPOT',
      productType: 'SPOT',
      timeframe,
      openTimeMs: startMs + i * stepMs,
      open,
      high,
      low,
      close,
      volume: vol,
      buyVolume: buyVol,
      sellVolume: Number((vol - buyVol).toFixed(4)),
      tradeCount: 120 + (i % 90),
      isComplete: i < count - 1,
      source: 'binance_ws',
      updatedAtMs: startMs + i * stepMs + stepMs,
    };
  }
  return out;
}

function generateCanonicalCandles(
  count: number,
  symbol = 'BTCUSDT',
  timeframe: Timeframe = '15m',
  stepMs = 900_000,
  basePrice = 48_000,
): CanonicalCandle[] {
  const startMs = Date.UTC(2026, 6, 1, 0, 0, 0);
  const ingestedAt = new Date(startMs).toISOString();
  const out: CanonicalCandle[] = new Array(count);
  let price = basePrice;
  for (let i = 0; i < count; i += 1) {
    const delta = Math.sin(i * 0.05) * 45 + Math.cos(i * 0.19) * 18 + ((i % 11) - 5) * 3.1;
    const open = price;
    const close = Math.max(10, Number((open + delta * 0.3).toFixed(2)));
    const high = Number((Math.max(open, close) + 18 + (i % 7) * 4).toFixed(2));
    const low = Number((Math.min(open, close) - 16 - (i % 6) * 3.5).toFixed(2));
    const vol = Number((25 + (i % 50) * 2.4).toFixed(3));
    price = close;
    out[i] = {
      instrumentId: `BINANCE_SPOT:${symbol}`,
      symbol,
      provider: 'BINANCE_SPOT',
      productType: 'SPOT',
      timeframe,
      openTimeMs: startMs + i * stepMs,
      open,
      high,
      low,
      close,
      volume: vol,
      tradeCount: 250 + (i % 150),
      isComplete: true,
      source: 'binance_ws',
      ingestedAt,
    };
  }
  return out;
}

describe('Industry Benchmark Suite — 3-Tier Storage & Chart Compute Performance', () => {
  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // Ignore transient Windows file-handle cleanup
      }
    }
  });

  it('Tier 1 (RAM Ring-Buffer — MarketHotCache): 50k candle upsert, 2k hot reads, 200k quote ops', () => {
    const cache = new MarketHotCache({ candleRingCapacity: 60_000 });
    const candles50k = generateStoredCandles(50_000);

    const tWrite0 = performance.now();
    cache.upsertCandlesBatch(candles50k);
    const writeMs = performance.now() - tWrite0;
    const writeRate = candles50k.length / (writeMs / 1000);

    const readSamplesUs: number[] = new Array(2_000);
    let lastCount = 0;
    const tReadBatch0 = performance.now();
    for (let i = 0; i < 2_000; i += 1) {
      const r0 = performance.now();
      const rows = cache.getRecentCandles('BINANCE_SPOT:BTCUSDT', '1m', 1_000);
      readSamplesUs[i] = (performance.now() - r0) * 1_000;
      lastCount = rows?.length ?? 0;
    }
    const readTotalMs = performance.now() - tReadBatch0;
    readSamplesUs.sort((a, b) => a - b);

    const tQuote0 = performance.now();
    let lastPx = 0;
    for (let i = 0; i < 100_000; i += 1) {
      cache.setQuote({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        lastPrice: 48_000 + (i % 100) * 0.1,
        bid: 47_999.9,
        ask: 48_000.1,
        changeAbs: 120.5,
        changePercent: 0.25,
        volume24h: 12_345,
        updatedAtMs: 1_797_000_000_000 + i,
      });
      lastPx = cache.getQuote('BINANCE_SPOT:BTCUSDT')?.lastPrice ?? 0;
    }
    const quoteMs = performance.now() - tQuote0;
    const quoteOpsPerSec = 200_000 / (quoteMs / 1000);

    console.info(
      `[BENCH][Tier1 RAM HotCache] 50kUpsert=${writeMs.toFixed(2)}ms (${Math.round(writeRate).toLocaleString()} bar/s) | 1000-barRead p50=${percentile(readSamplesUs, 50).toFixed(1)}us p95=${percentile(readSamplesUs, 95).toFixed(1)}us (2k reads in ${readTotalMs.toFixed(1)}ms) | 200kQuoteOps=${quoteMs.toFixed(2)}ms (${Math.round(quoteOpsPerSec).toLocaleString()} ops/s)`,
    );

    expect(lastCount).toBe(1_000);
    expect(lastPx).toBeGreaterThan(0);
    expect(writeMs).toBeLessThan(500);
    expect(percentile(readSamplesUs, 95)).toBeLessThan(250);
    expect(quoteMs).toBeLessThan(400);
  });

  it('Tier 2 (SQLite OLTP WAL — SqliteAppStore): 1,000 catalog upserts, 1,000 lookups, drawings CRUD, integrity & backup', () => {
    const dir = makeTempDir('iv-bench-sqlite-');
    const dbPath = path.join(dir, 'app_state.sqlite3');
    const store = new SqliteAppStore(dbPath);
    store.open();

    try {
      expect(store.getJournalMode().toLowerCase()).toBe('wal');

      const nowIso = new Date().toISOString();
      const instruments: StoredCatalogInstrument[] = Array.from({ length: 1_000 }, (_, i) => {
        const sym = `SYM${String(i).padStart(4, '0')}`;
        return {
          id: `FYERS:STOCK:${sym}`,
          symbol: sym,
          displayName: `Benchmark Equity ${i}`,
          assetCategory: 'STOCK',
          baseCurrency: sym,
          quoteCurrency: 'INR',
          dataProvider: 'FYERS',
          productType: 'STOCK',
          providerSymbol: `NSE:${sym}-EQ`,
          providerPair: `NSE:${sym}-EQ`,
          marginCurrency: null,
          pipSize: 0.05,
          pricePrecision: 2,
          quantityPrecision: 0,
          isActive: true,
          feedStatus: 'LIVE',
          lastDiscoveredAt: nowIso,
        };
      });

      const tBulk0 = performance.now();
      const inserted = store.upsertInstrumentsBatch(instruments);
      const bulkMs = performance.now() - tBulk0;

      const lookupSamplesUs: number[] = new Array(1_000);
      let hits = 0;
      for (let i = 0; i < 1_000; i += 1) {
        const sym = `SYM${String(i).padStart(4, '0')}`;
        const l0 = performance.now();
        const found = store.getFastLookupInstrument(`FYERS:STOCK:${sym}`, 'FYERS');
        lookupSamplesUs[i] = (performance.now() - l0) * 1_000;
        if (found) hits += 1;
      }
      lookupSamplesUs.sort((a, b) => a - b);

      const sampleDrawings = Array.from({ length: 15 }, (_, idx) => ({
        id: `drw-${idx}`,
        tool: 'trendline',
        points: [{ time: 1700000000 + idx * 60, price: 48000 + idx * 10 }],
      }));
      const tDrw0 = performance.now();
      for (let i = 0; i < 200; i += 1) {
        store.saveDrawings('BINANCE_SPOT:BTCUSDT', '15m', sampleDrawings);
        store.getDrawings('BINANCE_SPOT:BTCUSDT', '15m');
      }
      const drwMs = performance.now() - tDrw0;

      const tBackup0 = performance.now();
      const backupPath = store.createVerifiedBackup(3);
      const backupMs = performance.now() - tBackup0;

      const integrity = store.getIntegrityStatus();

      console.info(
        `[BENCH][Tier2 SQLite WAL] 1kCatalogUpsert=${bulkMs.toFixed(2)}ms (${Math.round(1000 / (bulkMs / 1000)).toLocaleString()} row/s) | 1kFastLookup p50=${percentile(lookupSamplesUs, 50).toFixed(1)}us p95=${percentile(lookupSamplesUs, 95).toFixed(1)}us | 200DrawingsRW=${drwMs.toFixed(1)}ms | VerifiedBackup=${backupMs.toFixed(1)}ms | Integrity=${integrity.integrityOk ? 'OK' : 'FAIL'}`,
      );

      expect(inserted).toBe(1_000);
      expect(hits).toBe(1_000);
      expect(backupPath).toBeTruthy();
      expect(integrity.integrityOk).toBe(true);
      expect(bulkMs).toBeLessThan(1_000);
      expect(percentile(lookupSamplesUs, 95)).toBeLessThan(1_500);
    } finally {
      store.close();
    }
  });

  it('Tier 3 (DuckDB 2.0 + ZSTD Parquet): 50k candles Appender, range reads, 50k->15m/1h SQL resample, 25k ticks, 500 footprints & Parquet compression', async () => {
    const dir = makeTempDir('iv-bench-duckdb-');
    const duckPath = path.join(dir, 'market_analytics.duckdb');
    const parquetDir = path.join(dir, 'parquet');
    const store = new DuckDbMarketStore({
      dbPath: duckPath,
      parquetRootDir: parquetDir,
      threads: 4,
    });
    await store.open();

    try {
      const candles50k = generateStoredCandles(50_000);
      const rawJsonBytes = Buffer.byteLength(JSON.stringify(candles50k), 'utf8');

      // 1. Bulk 50,000 candle Appender write
      const memBefore = process.memoryUsage().heapUsed;
      const tWrite0 = performance.now();
      const written = await store.upsertCandlesBatch(candles50k);
      const writeMs = performance.now() - tWrite0;
      const writeRate = written / (writeMs / 1000);

      // 2. 20 warm chart-load queries (1,000 bars each) over 50k table
      const query1kMs: number[] = [];
      for (let i = 0; i < 20; i += 1) {
        const q0 = performance.now();
        const rows = await store.queryCandles({
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          timeframe: '1m',
          limit: 1_000,
        });
        query1kMs.push(performance.now() - q0);
        expect(rows.length).toBe(1_000);
      }
      query1kMs.sort((a, b) => a - b);

      // 3. Large 5,000-bar range query
      const tQ5k0 = performance.now();
      const rows5k = await store.queryCandles({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        timeframe: '1m',
        limit: 5_000,
      });
      const q5kMs = performance.now() - tQ5k0;

      // 4. Vectorized DuckDB SQL resampling (50,000 x 1m -> 15m and 1h)
      const tRes15m0 = performance.now();
      const bars15m = await store.resampleCandlesFrom1m({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        timeframe: '15m',
        limit: 5_000,
      });
      const res15mMs = performance.now() - tRes15m0;

      const tRes1h0 = performance.now();
      const bars1h = await store.resampleCandlesFrom1m({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        timeframe: '1h',
        limit: 1_000,
      });
      const res1hMs = performance.now() - tRes1h0;

      // 5. 25,000 Time & Sales ticks Appender write + 2,000-tick query
      const baseTs = Date.UTC(2026, 10, 1, 12, 0, 0);
      const ticks25k: TimeSalesTick[] = Array.from({ length: 25_000 }, (_, i) => ({
        tradeId: `t-${i}`,
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE_SPOT',
        timestampMs: baseTs + i * 25,
        price: 48_000 + (i % 50) * 0.5,
        qty: 0.05 + (i % 10) * 0.02,
        quoteValue: (48_000 + (i % 50) * 0.5) * (0.05 + (i % 10) * 0.02),
        side: i % 2 === 0 ? 'BUY' : 'SELL',
        isBuyerMaker: i % 2 === 1,
      }));
      const tTickW0 = performance.now();
      const ticksWritten = await store.insertTimeSalesBatch(ticks25k);
      const tickWriteMs = performance.now() - tTickW0;

      const tTickQ0 = performance.now();
      const ticksRead = await store.queryTimeSales({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        limit: 2_000,
      });
      const tickQueryMs = performance.now() - tTickQ0;

      // 6. 500 Footprint Clusters (x 20 price levels = 10,000 cells) Appender write + query
      const fpClusters: StoredFootprintCluster[] = Array.from({ length: 500 }, (_, i) => {
        const levelsPacked: Array<[number, number, number, number, number]> = Array.from(
          { length: 20 },
          (_, lv) => [48_000 + lv * 5, 12 + lv, 15 + (lv % 7), 0, 8 + (lv % 5)],
        );
        return {
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE_SPOT',
          productType: 'SPOT',
          timeframe: '1m',
          candleOpenMs: baseTs + i * 60_000,
          tickSize: 5,
          totalBidVolume: 380,
          totalAskVolume: 440,
          totalUnclassifiedVolume: 0,
          candleDelta: 60,
          totalVolume: 820,
          tradeCount: 200,
          provenance: 'REAL_TICKS',
          aggressorClassification: 'EXCHANGE_MAKER_FLAG',
          isEstimated: false,
          updatedAtMs: baseTs + i * 60_000,
          levelsPacked,
        };
      });
      const tFpW0 = performance.now();
      const fpWritten = await store.upsertFootprintClustersBatch(fpClusters);
      const fpWriteMs = performance.now() - tFpW0;

      const tFpQ0 = performance.now();
      const fpRead = await store.queryFootprintClusters({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        timeframe: '1m',
        limit: 500,
      });
      const fpQueryMs = performance.now() - tFpQ0;

      // 7. ZSTD Apache Parquet export & on-disk compression ratio
      await store.checkpoint();
      const tParq0 = performance.now();
      const archived = await store.archiveToParquet({
        pruneBeforeMs: Date.UTC(2026, 11, 31, 0, 0, 0),
      });
      const parqMs = performance.now() - tParq0;
      const diskUsage = store.getDiskUsage(0);
      const bytesPerCandleParquet =
        written > 0 && diskUsage.parquetTotalBytes > 0 ? diskUsage.parquetTotalBytes / written : 0;
      const compressionRatio =
        diskUsage.parquetTotalBytes > 0 ? rawJsonBytes / diskUsage.parquetTotalBytes : 0;
      const heapDeltaMb = (process.memoryUsage().heapUsed - memBefore) / (1024 * 1024);

      console.info(
        `[BENCH][Tier3 DuckDB 2.0] 50kCandlesWrite=${writeMs.toFixed(1)}ms (${Math.round(writeRate).toLocaleString()} bar/s) | 1kQuery p50=${percentile(query1kMs, 50).toFixed(2)}ms p95=${percentile(query1kMs, 95).toFixed(2)}ms | 5kQuery=${q5kMs.toFixed(2)}ms | Resample50k->15m=${res15mMs.toFixed(2)}ms 1h=${res1hMs.toFixed(2)}ms`,
      );
      console.info(
        `[BENCH][Tier3 Ticks/FP/Parquet] 25kTicksWrite=${tickWriteMs.toFixed(1)}ms (${Math.round(ticksWritten / (tickWriteMs / 1000)).toLocaleString()} tick/s) 2kRead=${tickQueryMs.toFixed(2)}ms | 500FPWrite=${fpWriteMs.toFixed(1)}ms Read=${fpQueryMs.toFixed(2)}ms | ParquetZSTD=${parqMs.toFixed(1)}ms (files=${archived.exportedFiles.length}, ${bytesPerCandleParquet.toFixed(1)} B/bar, ${compressionRatio.toFixed(1)}x vs JSON) | HeapDelta=${heapDeltaMb.toFixed(1)}MB`,
      );

      expect(written).toBe(50_000);
      expect(rows5k.length).toBe(5_000);
      // 30-day rolling intraday window yields 2,881 x 15m bars and 721 x 1h bars from 50,000 x 1m candles
      expect(bars15m.length).toBeGreaterThan(2_500);
      expect(bars1h.length).toBeGreaterThan(700);
      expect(ticksWritten).toBe(25_000);
      expect(ticksRead.length).toBe(2_000);
      expect(fpWritten).toBe(500);
      expect(fpRead.length).toBe(500);
      expect(archived.exportedFiles.length).toBeGreaterThan(0);
      expect(compressionRatio).toBeGreaterThan(5);
      expect(percentile(query1kMs, 95)).toBeLessThan(100);
    } finally {
      await store.close();
    }
  }, 30_000);

  it('Chart Engine & Analytics Compute Performance (60/120 FPS Frame-Budget Stress — 5k & 10k Candles)', () => {
    const candles5k = generateCanonicalCandles(5_000, 'BTCUSDT', '15m', 900_000, 48_000);
    const bench5k = generateCanonicalCandles(5_000, 'ETHUSDT', '15m', 900_000, 2_800);
    const candles10k = generateCanonicalCandles(10_000, 'BTCUSDT', '5m', 300_000, 48_000);

    // 1. 11 Heavy Indicators (incl. Ichimoku, Supertrend, ADX, BB, MACD, VWAP + MTF 1h EMA) on 5,000 candles
    const indicatorConfigs: IndicatorConfig[] = [
      { id: 'ema20', typeId: 'ema', name: 'EMA 20', enabled: true, params: { period: 20 }, color: '#38bdf8' },
      { id: 'ema200', typeId: 'ema', name: 'EMA 200', enabled: true, params: { period: 200 }, color: '#f59e0b' },
      { id: 'rsi14', typeId: 'rsi', name: 'RSI 14', enabled: true, params: { period: 14 }, color: '#a855f7' },
      { id: 'macd', typeId: 'macd', name: 'MACD', enabled: true, params: { fastPeriod: 12, slowPeriod: 26, signalPeriod: 9 }, color: '#22c55e' },
      { id: 'bb', typeId: 'bb', name: 'BB 20', enabled: true, params: { period: 20, stdDev: 2 }, color: '#60a5fa' },
      { id: 'st', typeId: 'supertrend', name: 'Supertrend', enabled: true, params: { period: 10, multiplier: 3 }, color: '#10b981' },
      { id: 'vwap', typeId: 'vwap', name: 'VWAP', enabled: true, params: {}, color: '#f43f5e' },
      { id: 'atr', typeId: 'atr', name: 'ATR 14', enabled: true, params: { period: 14 }, color: '#fb923c' },
      { id: 'adx', typeId: 'adx', name: 'ADX 14', enabled: true, params: { period: 14 }, color: '#eab308' },
      { id: 'ichi', typeId: 'ichimoku', name: 'Ichimoku', enabled: true, params: { conversionPeriod: 9, basePeriod: 26, spanBPeriod: 52, displacement: 26 }, color: '#14b8a6' },
      { id: 'mtf_ema', typeId: 'ema', name: 'MTF 1h EMA 50', enabled: true, params: { period: 50 }, color: '#ec4899', mtfTimeframe: '1h' },
    ];

    const tInd0 = performance.now();
    let computedCount = 0;
    for (const cfg of indicatorConfigs) {
      const res = computeIndicatorSeries(candles5k, cfg, { provider: 'BINANCE_SPOT', timeframe: '15m' });
      if (res) computedCount += 1;
    }
    const indicatorsMs = performance.now() - tInd0;

    // 2. Volume Profile (5,000 bars, 120 rows, 70% VA)
    const tVp0 = performance.now();
    const vp = computeVolumeProfile(candles5k, {
      rowSize: 120,
      valueAreaPercent: 70,
      provider: 'BINANCE_SPOT',
      pricePrecision: 2,
      pipSize: 0.01,
    });
    const vpMs = performance.now() - tVp0;

    // 3. Renko & Heikin-Ashi on 10,000 bars
    const tRenko0 = performance.now();
    const renko = calculateRenkoBricks(candles10k, 100, null, 'OHLC', { wicks: true, alreadyValidated: true });
    const renkoMs = performance.now() - tRenko0;

    const tHa0 = performance.now();
    const ha = calculateHeikinAshi(candles10k);
    const haMs = performance.now() - tHa0;

    // 4. Compare Symbol Overlay + Mansfield RS Line on 5,000 bars
    const tComp0 = performance.now();
    const comp = computeCompareOverlaySeries(candles5k, bench5k, 'rebased');
    const rs = computeMansfieldRsSeries(candles5k, bench5k, 52, 10);
    const compareRsMs = performance.now() - tComp0;

    // 5. Alert Engine: 50 active price alerts + RSI indicator alert evaluated on live tick
    const lastBar = candles5k[candles5k.length - 1];
    const prevBar = candles5k[candles5k.length - 2];
    const indicatorAlert: PriceAlertItem = {
      id: 'al-ind',
      instrumentId: 'BINANCE_SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      displayName: 'BTC/USDT',
      condition: 'crossing_up',
      targetPrice: 50,
      triggerMode: 'once',
      status: 'ACTIVE',
      createdAtMs: Date.now(),
      sourceKind: 'indicator_rsi',
      indicatorPeriod: 14,
      indicatorThreshold: 50,
      playSound: false,
      showToast: false,
    };
    const tAlert0 = performance.now();
    let priceAlertChecks = 0;
    for (let i = 0; i < 50; i += 1) {
      checkConditionTriggered('crossing_up', lastBar.close, prevBar.close, lastBar.close + 10);
      priceAlertChecks += 1;
    }
    const indAlertRes = evaluateIndicatorAlertCondition(indicatorAlert, candles5k);
    const alertMs = performance.now() - tAlert0;

    console.info(
      `[BENCH][Chart Compute] 11Indicators(5k)=${indicatorsMs.toFixed(2)}ms (${(indicatorsMs / 11).toFixed(2)}ms/ind) | VolProfile(5k)=${vpMs.toFixed(2)}ms | Renko(10k->${renko.bricks.length}bricks)=${renkoMs.toFixed(2)}ms | HeikinAshi(10k)=${haMs.toFixed(2)}ms | Compare+MansfieldRS(5k)=${compareRsMs.toFixed(2)}ms | 50Alerts+RSI=${alertMs.toFixed(2)}ms`,
    );

    expect(computedCount).toBe(11);
    expect(vp).not.toBeNull();
    expect(vp!.rows.length).toBeGreaterThan(20);
    expect(renko.bricks.length).toBeGreaterThan(50);
    expect(ha.length).toBe(10_000);
    expect(comp?.points.length).toBeGreaterThan(4_900);
    expect(rs?.rsLine.length).toBeGreaterThan(4_900);
    expect(priceAlertChecks).toBe(50);
    expect(typeof indAlertRes.triggered).toBe('boolean');

    expect(indicatorsMs).toBeLessThan(250);
    expect(vpMs).toBeLessThan(60);
    expect(renkoMs).toBeLessThan(60);
    expect(haMs).toBeLessThan(40);
    expect(compareRsMs).toBeLessThan(40);
    expect(alertMs).toBeLessThan(25);
  });

  it('Unified StorageEngine End-to-End Pipeline: Async Micro-Batch Ingest, Event-Loop Lag & Hot-to-Cold Read Continuity', async () => {
    const dir = makeTempDir('iv-bench-engine-');
    const engine = new StorageEngine({
      baseDir: dir,
      flushIntervalMs: 50,
      maxBatchSize: 2_000,
      enableTickJournal: true,
      enableBootBackup: false,
    });
    await engine.start();

    try {
      const candles10k = generateStoredCandles(10_000);
      let maxLoopLagMs = 0;
      let lastTick = performance.now();
      const lagTimer = setInterval(() => {
        const now = performance.now();
        const lag = Math.max(0, now - lastTick - 10);
        if (lag > maxLoopLagMs) maxLoopLagMs = lag;
        lastTick = now;
      }, 10);

      const tIngest0 = performance.now();
      engine.ingestCandles(candles10k);
      const syncIngestMs = performance.now() - tIngest0;

      const tInstant0 = performance.now();
      const instant = await engine.getCandles({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        timeframe: '1m',
        limit: 500,
      });
      const instantReadMs = performance.now() - tInstant0;

      const tFlush0 = performance.now();
      await engine.flushWriteBuffer();
      const flushMs = performance.now() - tFlush0;

      clearInterval(lagTimer);

      const tCold0 = performance.now();
      const cold15m = await engine.getCandles({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        timeframe: '15m',
        limit: 500,
      });
      const cold15mMs = performance.now() - tCold0;

      console.info(
        `[BENCH][Unified StorageEngine] 10kSyncIngest=${syncIngestMs.toFixed(2)}ms | InstantRAMRead(500)=${instantReadMs.toFixed(2)}ms (src=${instant.source}) | AsyncDuckDBFlush(10k)=${flushMs.toFixed(1)}ms | ColdResample15m(500)=${cold15mMs.toFixed(2)}ms (src=${cold15m.source}) | MaxEventLoopLag=${maxLoopLagMs.toFixed(1)}ms`,
      );

      expect(instant.candles.length).toBe(500);
      expect(instant.source).toBe('ring_buffer');
      expect(cold15m.candles.length).toBe(500);
      expect(cold15m.source).toBe('duckdb_resampled');
      expect(syncIngestMs).toBeLessThan(150);
      expect(instantReadMs).toBeLessThan(15);
    } finally {
      await engine.stop();
    }
  }, 30_000);
});
