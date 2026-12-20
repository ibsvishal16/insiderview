/**
 * Standalone Production Stress Test Runner for Insiderview.
 *
 * Exercises 4 concurrent / sustained stress tracks in an isolated temp directory:
 *   1. StorageEngine (DuckDB + ZSTD Parquet + SQLite WAL + TickTapeJournal + MarketHotCache)
 *   2. Orderflow LiveFootprintAssembler burst ticks, minute rollovers, late ticks & coarsening
 *   3. tv-engine ColumnarSeriesStore + useAppStore zero-thrashing & bounded-cache invariants
 *   4. Process heap telemetry & event-loop lag monitoring
 *
 * Run (via installed vite-node):
 *   .\node_modules\.bin\vite-node.cmd scripts/insiderview-stress-test.ts --duration-sec=120 --report-interval-sec=15
 *   .\node_modules\.bin\vite-node.cmd scripts/insiderview-stress-test.ts --duration-sec=600 --report-interval-sec=15
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { StorageEngine } from '../electron/storage/storage-engine';
import { MarketHotCache } from '../electron/storage/hot-ring-buffer';
import type { StoredCandle, StoredDepthSnapshot, TimeSalesTick } from '../electron/storage/types';
import { LiveFootprintAssembler } from '../electron/orderflow/live-footprint-assembler';
import { ColumnarSeriesStore } from '../src/tv-engine/columnar-store';
import type { CandlestickData, Time } from '../src/tv-engine/types';
import type { CanonicalCandle } from '../src/types/market';

type EventLoopMonitor = ReturnType<typeof monitorEventLoopDelay>;

interface CliOptions {
  durationSec: number;
  reportIntervalSec: number;
}

interface TelemetrySample {
  elapsedSec: number;
  rssMB: number;
  heapUsedMB: number;
  externalMB: number;
  elLagP95Ms: number;
  elLagMaxMs: number;
  storageItems: number;
  orderflowTicks: number;
  tvUpdates: number;
  storeTicks: number;
}

function parseCliArgs(argv: readonly string[]): CliOptions {
  let durationSec = 600;
  let reportIntervalSec = 15;
  for (const raw of argv) {
    if (raw.startsWith('--duration-sec=')) {
      const n = Number(raw.slice('--duration-sec='.length));
      if (Number.isFinite(n) && n >= 5) {
        durationSec = Math.floor(n);
      }
    } else if (raw.startsWith('--report-interval-sec=')) {
      const n = Number(raw.slice('--report-interval-sec='.length));
      if (Number.isFinite(n) && n >= 1) {
        reportIntervalSec = Math.floor(n);
      }
    }
  }
  return { durationSec, reportIntervalSec };
}

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

function toMB(bytes: number): number {
  return Number((bytes / (1024 * 1024)).toFixed(2));
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function cleanupTempDir(dirPath: string): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      if (fs.existsSync(dirPath)) {
        fs.rmSync(dirPath, { recursive: true, force: true });
      }
      return;
    } catch {
      await sleepMs(150 * (attempt + 1));
    }
  }
}

interface SpyLocalStorage {
  storage: Storage;
  setItemCounts: Map<string, number>;
  resetCounts: () => void;
  getCount: (key: string) => number;
}

function installIsolatedWindowAndStorageSpy(): SpyLocalStorage {
  const backing = new Map<string, string>();
  const setItemCounts = new Map<string, number>();

  const mockStorage: Storage = {
    get length() {
      return backing.size;
    },
    clear() {
      backing.clear();
    },
    getItem(key: string): string | null {
      return backing.get(key) ?? null;
    },
    key(index: number): string | null {
      const keys = Array.from(backing.keys());
      return index >= 0 && index < keys.length ? keys[index] : null;
    },
    removeItem(key: string) {
      backing.delete(key);
    },
    setItem(key: string, value: string) {
      backing.set(key, String(value));
      setItemCounts.set(key, (setItemCounts.get(key) ?? 0) + 1);
    },
  };

  const g = globalThis as Record<string, unknown>;
  const fakeLocation = { search: '', origin: 'http://127.0.0.1', pathname: '/' };
  const fakeWin: Record<string, unknown> = {
    localStorage: mockStorage,
    location: fakeLocation,
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
  };

  Object.defineProperty(g, 'window', {
    configurable: true,
    writable: true,
    value: fakeWin,
  });
  Object.defineProperty(g, 'localStorage', {
    configurable: true,
    writable: true,
    value: mockStorage,
  });

  return {
    storage: mockStorage,
    setItemCounts,
    resetCounts: () => setItemCounts.clear(),
    getCount: (key: string) => setItemCounts.get(key) ?? 0,
  };
}

async function runStressTest(): Promise<number> {
  const opts = parseCliArgs(process.argv.slice(2));
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'iv-stress-'));
  console.log(
    `[StressTest] Starting Insiderview production stress test (duration=${opts.durationSec}s, reportInterval=${opts.reportIntervalSec}s, isolatedDir=${tempDir})`,
  );

  // Install isolated in-memory window + localStorage BEFORE dynamically importing useAppStore
  const storageSpy = installIsolatedWindowAndStorageSpy();
  const { useAppStore } = await import('../src/store/useAppStore');

  let storage: StorageEngine | null = null;
  let elMonitor: EventLoopMonitor | null = null;
  const unhandledErrors: string[] = [];
  const onUnhandledRejection = (reason: unknown) => {
    unhandledErrors.push(`unhandledRejection: ${reason instanceof Error ? reason.message : String(reason)}`);
  };
  const onUncaughtException = (err: Error) => {
    unhandledErrors.push(`uncaughtException: ${err.message}`);
  };
  process.on('unhandledRejection', onUnhandledRejection);
  process.on('uncaughtException', onUncaughtException);

  try {
    try {
      elMonitor = monitorEventLoopDelay({ resolution: 10 });
      elMonitor.enable();
    } catch {
      elMonitor = null;
    }

    // -----------------------------------------------------------------------
    // Initialize Track 1: StorageEngine (temp folder only)
    // -----------------------------------------------------------------------
    storage = new StorageEngine({
      baseDir: tempDir,
      flushIntervalMs: 250,
      maxBatchSize: 1000,
      duckDbThreads: 2,
      enableBootBackup: false,
      enableTickJournal: true,
    });
    await storage.start();

    const storageSymbols = [
      ...Array.from({ length: 20 }, (_, i) => ({
        instrumentId: `BINANCE_SPOT:STRESS${i}USDT`,
        symbol: `STRESS${i}USDT`,
        provider: 'BINANCE_SPOT',
        productType: 'SPOT',
        basePrice: 100 + i * 25,
      })),
      { instrumentId: 'EXNESS:FOREX:EURUSD', symbol: 'EURUSD', provider: 'EXNESS', productType: 'FOREX', basePrice: 1.085 },
      { instrumentId: 'EXNESS:FOREX:GBPUSD', symbol: 'GBPUSD', provider: 'EXNESS', productType: 'FOREX', basePrice: 1.265 },
      { instrumentId: 'EXNESS:FOREX:XAUUSD', symbol: 'XAUUSD', provider: 'EXNESS', productType: 'FOREX', basePrice: 2650 },
      { instrumentId: 'FYERS:INDEX:NIFTY50', symbol: 'NIFTY50', provider: 'FYERS', productType: 'INDEX', basePrice: 24500 },
    ];

    const seedOpenBaseMs = Math.floor(Date.now() / 14_400_000) * 14_400_000 - 20 * 14_400_000;
    const finalizedSentinelOpenMs = seedOpenBaseMs + 10 * 60_000;
    const finalizedSentinelClose = 777.77;

    // Seed clean initial history & finalized sentinel candles in both HotCache and DuckDB
    const initialSeedCandles: StoredCandle[] = [];
    for (const sym of storageSymbols) {
      for (let b = 0; b < 15; b += 1) {
        const isSentinel = b === 10;
        const closePx = isSentinel ? finalizedSentinelClose : sym.basePrice + b * 0.1;
        initialSeedCandles.push({
          instrumentId: sym.instrumentId,
          symbol: sym.symbol,
          provider: sym.provider,
          productType: sym.productType,
          timeframe: '1m',
          openTimeMs: seedOpenBaseMs + b * 60_000,
          open: closePx - 0.5,
          high: closePx + 1.0,
          low: closePx - 1.0,
          close: closePx,
          volume: 100 + b,
          isComplete: true,
          source: 'stress_seed',
          updatedAtMs: seedOpenBaseMs + b * 60_000 + 60_000,
        });
      }
    }
    storage.ingestCandles(initialSeedCandles);
    await storage.flushWriteBuffer();

    // Standalone MarketHotCache verification: interior gap miss + incomplete overwrite defense
    const standaloneHotCache = new MarketHotCache({ maxCandleSeries: 32, candleRingCapacity: 512 });
    const gapBaseMs = seedOpenBaseMs;
    standaloneHotCache.upsertCandlesBatch([
      {
        instrumentId: 'BINANCE_SPOT:GAPTESTUSDT',
        symbol: 'GAPTESTUSDT',
        provider: 'BINANCE_SPOT',
        productType: 'SPOT',
        timeframe: '1m',
        openTimeMs: gapBaseMs,
        open: 100,
        high: 101,
        low: 99,
        close: 100.5,
        volume: 10,
        isComplete: true,
        source: 'stress_gap',
        updatedAtMs: gapBaseMs + 60_000,
      },
      {
        instrumentId: 'BINANCE_SPOT:GAPTESTUSDT',
        symbol: 'GAPTESTUSDT',
        provider: 'BINANCE_SPOT',
        productType: 'SPOT',
        timeframe: '1m',
        openTimeMs: gapBaseMs + 60_000,
        open: 100.5,
        high: 102,
        low: 100,
        close: 101.5,
        volume: 12,
        isComplete: true,
        source: 'stress_gap',
        updatedAtMs: gapBaseMs + 120_000,
      },
      // Skip gapBaseMs + 120_000 intentionally to simulate an interior missing 1m candle
      {
        instrumentId: 'BINANCE_SPOT:GAPTESTUSDT',
        symbol: 'GAPTESTUSDT',
        provider: 'BINANCE_SPOT',
        productType: 'SPOT',
        timeframe: '1m',
        openTimeMs: gapBaseMs + 180_000,
        open: 101.5,
        high: 103,
        low: 101,
        close: 102.5,
        volume: 14,
        isComplete: true,
        source: 'stress_gap',
        updatedAtMs: gapBaseMs + 240_000,
      },
    ]);
    standaloneHotCache.markCandleSeriesHydrated('BINANCE_SPOT:GAPTESTUSDT', '1m');
    let hotCacheGapMissOk =
      standaloneHotCache.getCandlesInRange('BINANCE_SPOT:GAPTESTUSDT', '1m', gapBaseMs, gapBaseMs + 180_000, 10) ===
        null && standaloneHotCache.cacheMisses === 1;
    // Heal gap & verify contiguous slice returns + incomplete overwrite stays blocked
    standaloneHotCache.upsertCandle({
      instrumentId: 'BINANCE_SPOT:GAPTESTUSDT',
      symbol: 'GAPTESTUSDT',
      provider: 'BINANCE_SPOT',
      productType: 'SPOT',
      timeframe: '1m',
      openTimeMs: gapBaseMs + 120_000,
      open: 101,
      high: 102,
      low: 100.5,
      close: 101.8,
      volume: 11,
      isComplete: true,
      source: 'stress_gap_heal',
      updatedAtMs: gapBaseMs + 180_000,
    });
    standaloneHotCache.upsertCandle({
      instrumentId: 'BINANCE_SPOT:GAPTESTUSDT',
      symbol: 'GAPTESTUSDT',
      provider: 'BINANCE_SPOT',
      productType: 'SPOT',
      timeframe: '1m',
      openTimeMs: gapBaseMs + 120_000,
      open: 1,
      high: 2,
      low: 0.5,
      close: 1.5,
      volume: 1,
      isComplete: false,
      source: 'stale_incomplete',
      updatedAtMs: gapBaseMs + 999_000,
    });
    const healedHotSlice = standaloneHotCache.getCandlesInRange(
      'BINANCE_SPOT:GAPTESTUSDT',
      '1m',
      gapBaseMs,
      gapBaseMs + 180_000,
      10,
    );
    hotCacheGapMissOk =
      hotCacheGapMissOk &&
      standaloneHotCache.cacheHits === 1 &&
      Array.isArray(healedHotSlice) &&
      healedHotSlice.length === 4 &&
      healedHotSlice[2]?.isComplete === true &&
      Math.abs((healedHotSlice[2]?.close ?? 0) - 101.8) < 1e-6;

    // -----------------------------------------------------------------------
    // Initialize Track 2: LiveFootprintAssembler
    // -----------------------------------------------------------------------
    let orderflowCompletedCount = 0;
    let orderflowNanOrNegative = 0;
    const assembler = new LiveFootprintAssembler({
      maxSeries: 64,
      maxLevelsPerCandle: 120,
      maxCompletedQueue: 512,
      onBarCompleted: (candle) => {
        orderflowCompletedCount += 1;
        if (
          !Number.isFinite(candle.totalVolume) ||
          candle.totalVolume < 0 ||
          !Number.isFinite(candle.totalBidVolume) ||
          candle.totalBidVolume < 0 ||
          !Number.isFinite(candle.totalAskVolume) ||
          candle.totalAskVolume < 0
        ) {
          orderflowNanOrNegative += 1;
        }
      },
    });
    const orderflowSeries = Array.from({ length: 32 }, (_, i) => ({
      instrumentId: `BINANCE_SPOT:OF${i}USDT`,
      symbol: `OF${i}USDT`,
      provider: 'BINANCE_SPOT',
      basePrice: 1000 + i * 50,
      tickSize: i === 0 ? 0.5 : 1,
    }));

    // -----------------------------------------------------------------------
    // Initialize Track 3: ColumnarSeriesStore + useAppStore
    // -----------------------------------------------------------------------
    const columnar = new ColumnarSeriesStore('Candlestick');
    useAppStore.setState({ selectedInstrumentId: 'BINANCE_SPOT:BTCUSDT', selectedSymbol: 'BTCUSDT' });
    const baseStore = useAppStore.getState();
    // Seed an active OPEN position with safe wide SL/TP so live ticks update unrealized PnL without triggering SL/TP
    baseStore.placePaperOrder({
      instrumentId: 'BINANCE_SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      price: 50_000,
      qty: 0.25,
      stopLoss: 10_000,
      takeProfit: 190_000,
      currency: 'USD',
      exchange: 'BINANCE',
    });
    // Seed non-triggering active alerts
    for (let i = 0; i < 4; i += 1) {
      baseStore.addPriceAlert({
        id: `stress-alert-${i}`,
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        displayName: `BTC Stress Alert ${i}`,
        targetPrice: i % 2 === 0 ? 150_000 : 10_000,
        condition: i % 2 === 0 ? 'crossing_up' : 'crossing_down',
        triggerMode: 'once',
        status: 'ACTIVE',
        playSound: false,
        showToast: false,
        lastEvaluatedPrice: 50_000,
      });
    }
    // Reset localStorage spy AFTER initial seeding so only tick-path writes are audited
    storageSpy.resetCounts();

    // -----------------------------------------------------------------------
    // Run Stress Loop Across All Tracks
    // -----------------------------------------------------------------------
    const startMs = Date.now();
    const endMs = startMs + opts.durationSec * 1000;
    let nextReportMs = startMs + opts.reportIntervalSec * 1000;

    let cycle = 0;
    let storageIngestedCandles = initialSeedCandles.length;
    let storageIngestedTicks = 0;
    let storageIngestedDepth = 0;
    const flushLatenciesMs: number[] = [];
    let finalizedOverwriteCount = 0;
    let rangeQueriesCompleted = 0;
    let sqliteWorkspaceWrites = 0;
    let sqliteVersionConflicts = 0;
    let sqlitePrevVersion = 0;

    let orderflowTicksTotal = 0;
    const orderflowBatchLatenciesMs: number[] = [];
    let maxKnownTickSizesAfterPrune = 0;

    let tvCyclesCompleted = 0;
    let tvUpdatesTotal = 0;
    let tvUnsortedErrors = 0;
    let tvLookupErrors = 0;

    let storeTicksTotal = 0;
    let storeRangeChurnCount = 0;
    let maxObservedTickerSnapshots = 0;
    let maxObservedLogicalRanges = 0;

    const telemetrySamples: TelemetrySample[] = [];
    let ofOpenMinuteMs = Math.floor(Date.now() / 60_000) * 60_000;
    let candleMinuteSeq = 20;

    while (Date.now() < endMs) {
      cycle += 1;
      const nowMs = Date.now();

      // === TRACK 1: StorageEngine Flood + Incomplete Overwrite Defense + SQLite KV ===
      const burstCandles: StoredCandle[] = [];
      const barTs = seedOpenBaseMs + candleMinuteSeq * 60_000;
      candleMinuteSeq += 1;

      for (let si = 0; si < storageSymbols.length; si += 1) {
        const sym = storageSymbols[si];
        for (const tf of ['1m', '15m', '4h']) {
          const tfMs = tf === '1m' ? 60_000 : tf === '15m' ? 900_000 : 14_400_000;
          const bucketTs = Math.floor(barTs / tfMs) * tfMs;
          const px = sym.basePrice + ((cycle + si) % 50) * 0.25;
          burstCandles.push({
            instrumentId: sym.instrumentId,
            symbol: sym.symbol,
            provider: sym.provider,
            productType: sym.productType,
            timeframe: tf,
            openTimeMs: bucketTs,
            open: px,
            high: px + 1.5,
            low: px - 1.5,
            close: px + 0.4,
            volume: 25 + (cycle % 40),
            isComplete: cycle % 3 === 0,
            source: 'stress_burst',
            updatedAtMs: nowMs,
          });
        }
        // Attempt malicious/stale incomplete overwrite against already finalized sentinel bar
        if (cycle % 5 === 0) {
          burstCandles.push({
            instrumentId: sym.instrumentId,
            symbol: sym.symbol,
            provider: sym.provider,
            productType: sym.productType,
            timeframe: '1m',
            openTimeMs: finalizedSentinelOpenMs,
            open: 111.11,
            high: 112.0,
            low: 110.0,
            close: 111.55,
            volume: 1,
            isComplete: false,
            source: 'stale_incomplete_tick',
            updatedAtMs: nowMs + 10_000,
          });
        }
      }
      storage.ingestCandles(burstCandles);
      storageIngestedCandles += burstCandles.length;

      // High-rate tick burst (~2,500 ticks/sec spike rate via tight batches, yielding cleanly between cycles)
      const burstTicks: TimeSalesTick[] = [];
      for (let ti = 0; ti < 400; ti += 1) {
        const sym = storageSymbols[(cycle + ti) % storageSymbols.length];
        const price = sym.basePrice + ((ti % 25) - 12) * 0.05;
        const qty = 0.05 + (ti % 10) * 0.01;
        burstTicks.push({
          tradeId: `st-${cycle}-${ti}`,
          instrumentId: sym.instrumentId,
          symbol: sym.symbol,
          provider: sym.provider,
          timestampMs: nowMs + (ti % 50),
          price,
          qty,
          quoteValue: price * qty,
          side: ti % 2 === 0 ? 'BUY' : 'SELL',
        });
      }
      storage.ingestTimeSales(burstTicks, { autoDetectLargeOrderThreshold: 5_000, skipJournal: cycle % 4 !== 0 });
      storageIngestedTicks += burstTicks.length;

      // Depth snapshots across active symbols
      const depthSym = storageSymbols[cycle % storageSymbols.length];
      const depthSnap: StoredDepthSnapshot = {
        instrumentId: depthSym.instrumentId,
        symbol: depthSym.symbol,
        provider: depthSym.provider,
        productType: depthSym.productType,
        timestampMs: nowMs,
        sequence: cycle,
        tickSize: 0.1,
        bestBid: depthSym.basePrice - 0.1,
        bestAsk: depthSym.basePrice + 0.1,
        bids: [
          { price: depthSym.basePrice - 0.1, quantity: 4.2 },
          { price: depthSym.basePrice - 0.2, quantity: 8.5 },
        ],
        asks: [
          { price: depthSym.basePrice + 0.1, quantity: 3.7 },
          { price: depthSym.basePrice + 0.2, quantity: 9.1 },
        ],
      };
      storage.ingestDepthSnapshot(depthSnap);
      storageIngestedDepth += 1;

      if (cycle % 4 === 0) {
        const f0 = performance.now();
        await storage.flushWriteBuffer();
        flushLatenciesMs.push(performance.now() - f0);
      }

      if (cycle % 10 === 0) {
        const checkSym = storageSymbols[cycle % storageSymbols.length];
        const cachedSlice = storage.hotCache.getCandlesInRange(
          checkSym.instrumentId,
          '1m',
          finalizedSentinelOpenMs,
          finalizedSentinelOpenMs,
          1,
        );
        if (
          cachedSlice &&
          cachedSlice.length === 1 &&
          (!cachedSlice[0].isComplete || Math.abs(cachedSlice[0].close - finalizedSentinelClose) > 1e-6)
        ) {
          finalizedOverwriteCount += 1;
        }
        const duckRows = await storage.marketStore.queryCandles({
          instrumentId: checkSym.instrumentId,
          timeframe: '1m',
          startTimeMs: finalizedSentinelOpenMs,
          endTimeMs: finalizedSentinelOpenMs,
          limit: 5,
        });
        rangeQueriesCompleted += 1;
        if (
          duckRows.length > 0 &&
          (!duckRows[0].isComplete || Math.abs(duckRows[0].close - finalizedSentinelClose) > 1e-6)
        ) {
          finalizedOverwriteCount += 1;
        }

        // SQLite transactional version monotonicity check
        const kvRes = storage.appStore.saveWorkspaceKey('stress_chart_state', { cycle, ts: nowMs });
        sqliteWorkspaceWrites += 1;
        if (kvRes.version !== sqlitePrevVersion + 1) {
          sqliteVersionConflicts += 1;
        }
        sqlitePrevVersion = kvRes.version;
      }

      // === TRACK 2: Orderflow LiveFootprintAssembler Burst + Rollover + Prune ===
      if (cycle % 12 === 0) {
        ofOpenMinuteMs += 60_000;
      }
      const ofT0 = performance.now();
      for (let oi = 0; oi < orderflowSeries.length; oi += 1) {
        const s = orderflowSeries[oi];
        const activeWindowSpecs = [{ timeframe: '1m', tickSize: s.tickSize, pricePrecision: 2 }];
        // Normal live ticks + periodic wide price sweep on series 0 & 25 to trigger tickSize auto-coarsen & prune verification
        const isSweep = (oi === 0 || oi === 25) && cycle % 15 === 0;
        const tickCountPerSym = isSweep ? 180 : 12;
        for (let k = 0; k < tickCountPerSym; k += 1) {
          const stepOffset = isSweep ? k * 3 : (k % 5);
          const tsMs =
            k === 0 && cycle % 6 === 0
              ? ofOpenMinuteMs - 30_000 // Late tick inside previous bar (< 1 bar old)
              : k === 1 && oi < 2 && cycle % 60 === 0
                ? ofOpenMinuteMs - 3 * 60_000 // Older stale late tick (> 1 bar old)
                : ofOpenMinuteMs + 500 + k * 50;
          assembler.ingestTickFast(
            {
              tradeId: `of-${cycle}-${oi}-${k}`,
              instrumentId: s.instrumentId,
              symbol: s.symbol,
              provider: s.provider,
              timestampMs: tsMs,
              price: s.basePrice + stepOffset * s.tickSize,
              qty: 1.5 + (k % 4) * 0.5,
              quoteValue: 1500,
              side: k % 2 === 0 ? 'BUY' : 'SELL',
            },
            activeWindowSpecs,
          );
          orderflowTicksTotal += 1;
        }
      }
      orderflowBatchLatenciesMs.push(performance.now() - ofT0);
      const dirtyPayloads = assembler.drainDirtyPayloads();
      for (const p of dirtyPayloads) {
        const c = p.candle;
        if (
          !Number.isFinite(c.totalVolume) ||
          c.totalVolume < 0 ||
          !Number.isFinite(c.totalBidVolume) ||
          c.totalBidVolume < 0 ||
          !Number.isFinite(c.totalAskVolume) ||
          c.totalAskVolume < 0
        ) {
          orderflowNanOrNegative += 1;
        }
        for (const lv of c.levels) {
          if (
            !Number.isFinite(lv.priceLevel) ||
            !Number.isFinite(lv.bidVolume) ||
            lv.bidVolume < 0 ||
            !Number.isFinite(lv.askVolume) ||
            lv.askVolume < 0 ||
            !Number.isFinite(lv.totalVolume) ||
            lv.totalVolume < 0
          ) {
            orderflowNanOrNegative += 1;
          }
        }
      }
      if (cycle % 20 === 0) {
        const keepActive = new Set(orderflowSeries.slice(0, 24).map((s) => `${s.instrumentId}::1m`));
        assembler.pruneInactive(keepActive);
        maxKnownTickSizesAfterPrune = Math.max(maxKnownTickSizesAfterPrune, assembler.getStats().knownTickSizes);
      }

      // === TRACK 3: tv-engine ColumnarSeriesStore + useAppStore Tick Storm ===
      if (cycle % 5 === 1) {
        // 5,000-bar series rebuild (alternating ordered and unsorted inputs + historical out-of-order updates)
        const baseSec = 1_700_000_000 + cycle * 60;
        const bars5k: CandlestickData<Time>[] = new Array(5_000);
        for (let i = 0; i < 5_000; i += 1) {
          const px = 40_000 + Math.sin(i * 0.05) * 150;
          bars5k[i] = {
            time: (baseSec + i * 60) as Time,
            open: px,
            high: px + 10,
            low: px - 10,
            close: px + 2,
          };
        }
        if (cycle % 2 === 0) {
          // Deliberately swap blocks to force sort/dedup path
          const tmp = bars5k[100];
          bars5k[100] = bars5k[4_500];
          bars5k[4_500] = tmp;
        }
        columnar.clear();
        columnar.setData(bars5k);
        tvCyclesCompleted += 1;
        tvUpdatesTotal += 5_000;
      }
      // Out-of-order historical insert + tail update
      if (columnar.length >= 100) {
        const baseT = columnar.times[0];
        columnar.update({
          time: (baseT + 50 * 60 + 30) as Time,
          open: 40_000,
          high: 40_020,
          low: 39_990,
          close: 40_015,
        });
        const tailT = columnar.times[columnar.length - 1];
        columnar.update({
          time: (tailT + 60) as Time,
          open: 40_010,
          high: 40_025,
          low: 40_005,
          close: 40_018,
        });
        tvUpdatesTotal += 2;
        for (let i = 1; i < columnar.length; i += 1) {
          if (!(columnar.times[i] > columnar.times[i - 1]) || !Number.isFinite(columnar.closes[i])) {
            tvUnsortedErrors += 1;
            break;
          }
        }
        const midT = columnar.times[Math.floor(columnar.length / 2)];
        if (columnar.indexOfTime(midT) < 0) {
          tvLookupErrors += 1;
        }
      }

      // Drive useAppStore tick storm across active symbol + 1,200 rotating symbols + 250 logical ranges
      const activePx = 50_000 + ((cycle % 200) - 100) * 2.5;
      const liveCandle: CanonicalCandle = {
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '15m',
        openTimeMs: Math.floor(nowMs / 900_000) * 900_000,
        open: 50_000,
        high: Math.max(50_000, activePx) + 5,
        low: Math.min(50_000, activePx) - 5,
        close: activePx,
        volume: 100 + cycle,
        isComplete: false,
        source: 'binance_ws',
        ingestedAt: new Date(nowMs).toISOString(),
      };
      const storeActions = useAppStore.getState();
      storeActions.recordLiveCandleUpdate(liveCandle);
      storeTicksTotal += 1;

      for (let m = 0; m < 12; m += 1) {
        const symNum = (cycle * 12 + m) % 1_200;
        const symKey = `BINANCE_SPOT:STORM_${symNum}USDT`;
        const px = 10 + (symNum % 100) + (cycle % 7) * 0.01;
        storeActions.setTickerSnapshot(symKey, {
          instrumentId: symKey,
          lastPrice: px,
          changeAbs: 0.1,
          changePercent: 0.5,
          volume: 1_000 + cycle,
          isPartial: true,
          updatedAtMs: nowMs,
        });
        storeTicksTotal += 1;
      }

      for (let r = 0; r < 5; r += 1) {
        const rangeNum = (cycle * 5 + r) % 250;
        storeActions.setChartVisibleLogicalRange(
          { from: 10 + (cycle % 20), to: 110 + (cycle % 20) },
          `STORM_${rangeNum}USDT|15m`,
        );
        storeRangeChurnCount += 1;
      }

      const snapState = useAppStore.getState();
      maxObservedTickerSnapshots = Math.max(
        maxObservedTickerSnapshots,
        Object.keys(snapState.tickerSnapshots).length,
      );
      maxObservedLogicalRanges = Math.max(
        maxObservedLogicalRanges,
        Object.keys(snapState.savedLogicalRanges).length,
      );

      // Periodic Telemetry Log
      if (Date.now() >= nextReportMs) {
        const mem = process.memoryUsage();
        const elapsedSec = Number(((Date.now() - startMs) / 1000).toFixed(1));
        const elP95 = elMonitor ? Number((elMonitor.percentile(95) / 1e6).toFixed(2)) : 0;
        const elMax = elMonitor ? Number((elMonitor.max / 1e6).toFixed(2)) : 0;
        elMonitor?.reset();

        const sample: TelemetrySample = {
          elapsedSec,
          rssMB: toMB(mem.rss),
          heapUsedMB: toMB(mem.heapUsed),
          externalMB: toMB(mem.external),
          elLagP95Ms: elP95,
          elLagMaxMs: elMax,
          storageItems: storageIngestedCandles + storageIngestedTicks + storageIngestedDepth,
          orderflowTicks: orderflowTicksTotal,
          tvUpdates: tvUpdatesTotal,
          storeTicks: storeTicksTotal,
        };
        telemetrySamples.push(sample);
        console.log(
          `[Telemetry ${elapsedSec.toFixed(0)}s/${opts.durationSec}s] rss=${sample.rssMB}MB heap=${sample.heapUsedMB}MB ext=${sample.externalMB}MB elP95=${sample.elLagP95Ms}ms elMax=${sample.elLagMaxMs}ms | storageItems=${sample.storageItems} ofTicks=${sample.orderflowTicks} tvUpdates=${sample.tvUpdates} storeTicks=${sample.storeTicks} snaps=${maxObservedTickerSnapshots} ranges=${maxObservedLogicalRanges}`,
        );
        nextReportMs += opts.reportIntervalSec * 1000;
      }

      // Yield concisely so timers/microtasks/GC run realistically without stalling event loop
      await sleepMs(10);
    }

    // Final flush & clean storage shutdown timing
    const finalFlush0 = performance.now();
    await storage.flushWriteBuffer();
    flushLatenciesMs.push(performance.now() - finalFlush0);

    const droppedCounts = storage.getDroppedWriteBufferCounts();
    const stop0 = performance.now();
    await storage.stop();
    const stopDurationMs = Number((performance.now() - stop0).toFixed(2));
    storage = null;

    // Final telemetry sample
    const endMem = process.memoryUsage();
    const finalElapsedSec = Number(((Date.now() - startMs) / 1000).toFixed(1));
    const endElP95 = elMonitor ? Number((elMonitor.percentile(95) / 1e6).toFixed(2)) : 0;
    const endElMax = elMonitor ? Number((elMonitor.max / 1e6).toFixed(2)) : 0;
    const finalSample: TelemetrySample = {
      elapsedSec: finalElapsedSec,
      rssMB: toMB(endMem.rss),
      heapUsedMB: toMB(endMem.heapUsed),
      externalMB: toMB(endMem.external),
      elLagP95Ms: endElP95,
      elLagMaxMs: endElMax,
      storageItems: storageIngestedCandles + storageIngestedTicks + storageIngestedDepth,
      orderflowTicks: orderflowTicksTotal,
      tvUpdates: tvUpdatesTotal,
      storeTicks: storeTicksTotal,
    };
    telemetrySamples.push(finalSample);

    // Steady-state (~25% warmup) vs final heap comparison
    const warmupTargetSec = opts.durationSec * 0.25;
    const warmupSample =
      telemetrySamples.find((s) => s.elapsedSec >= warmupTargetSec) ?? telemetrySamples[0];
    const heapGrowthMB = Number((finalSample.heapUsedMB - warmupSample.heapUsedMB).toFixed(2));

    const ofStats = assembler.getStats();
    const finalStoreState = useAppStore.getState();
    const tickerSnapshotsCount = Object.keys(finalStoreState.tickerSnapshots).length;
    const savedLogicalRangesCount = Object.keys(finalStoreState.savedLogicalRanges).length;
    const paperSetItemCalls = storageSpy.getCount('insiderview_paper_trading');
    const alertSetItemCalls = storageSpy.getCount('insiderview_price_alerts');
    const activePaperPosOk = finalStoreState.paperPositions.length === 1;
    const activeAlertsOk = finalStoreState.alerts.filter((a) => a.status === 'ACTIVE').length === 4;

    const totalSec = Math.max(0.1, (Date.now() - startMs) / 1000);
    const totalOfSec = totalSec;

    const checks: Array<{ name: string; pass: boolean; detail: string }> = [
      {
        name: 'Track 1: Finalized Candle Overwrite & HotCache Gap Guard',
        pass: finalizedOverwriteCount === 0 && hotCacheGapMissOk,
        detail: `overwrites=${finalizedOverwriteCount} across ${rangeQueriesCompleted} checks standaloneHotCacheGapGuard=${hotCacheGapMissOk}`,
      },
      {
        name: 'Track 1: StorageEngine Write Buffer Zero Drops',
        pass: droppedCounts.total === 0,
        detail: `droppedTotal=${droppedCounts.total} flushP50=${percentile(flushLatenciesMs, 50)}ms flushP95=${percentile(flushLatenciesMs, 95)}ms flushP99=${percentile(flushLatenciesMs, 99)}ms stopMs=${stopDurationMs}ms`,
      },
      {
        name: 'Track 1: SQLite Transactional Version Monotonicity',
        pass: sqliteVersionConflicts === 0 && sqliteWorkspaceWrites > 0,
        detail: `writes=${sqliteWorkspaceWrites} finalVersion=${sqlitePrevVersion} conflicts=${sqliteVersionConflicts}`,
      },
      {
        name: 'Track 2: Orderflow Accuracy & Queue/Map Bounds',
        pass:
          orderflowNanOrNegative === 0 &&
          orderflowCompletedCount > 0 &&
          ofStats.droppedCompletedPayloads === 0 &&
          ofStats.tickSizeCoarsenCount > 0 &&
          ofStats.knownTickSizes <= 24,
        detail: `ticks=${orderflowTicksTotal} (${Math.round(orderflowTicksTotal / totalOfSec)}/s) p95Batch=${percentile(orderflowBatchLatenciesMs, 95)}ms completedBars=${orderflowCompletedCount} coarsens=${ofStats.tickSizeCoarsenCount} lateApplied=${ofStats.appliedLateTicks} droppedCompleted=${ofStats.droppedCompletedPayloads} prunedKnownTickSizes=${ofStats.knownTickSizes} (maxObserved=${maxKnownTickSizesAfterPrune}) nanOrNeg=${orderflowNanOrNegative}`,
      },
      {
        name: 'Track 3: ColumnarSeriesStore Sortedness & Lookup',
        pass: tvUnsortedErrors === 0 && tvLookupErrors === 0 && tvCyclesCompleted > 0,
        detail: `cycles=${tvCyclesCompleted} updates=${tvUpdatesTotal} unsortedErrors=${tvUnsortedErrors} lookupErrors=${tvLookupErrors}`,
      },
      {
        name: 'Track 3: useAppStore Zero localStorage Thrashing',
        pass: paperSetItemCalls === 0 && alertSetItemCalls === 0 && activePaperPosOk && activeAlertsOk,
        detail: `ticks=${storeTicksTotal} paperSetItemCalls=${paperSetItemCalls} alertSetItemCalls=${alertSetItemCalls} activePos=${finalStoreState.paperPositions.length} activeAlerts=${finalStoreState.alerts.length}`,
      },
      {
        name: 'Track 3: Bounded tickerSnapshots & savedLogicalRanges',
        pass:
          tickerSnapshotsCount <= 500 &&
          maxObservedTickerSnapshots <= 500 &&
          savedLogicalRangesCount <= 100 &&
          maxObservedLogicalRanges <= 100 &&
          storeRangeChurnCount > 0,
        detail: `tickerSnapshots=${tickerSnapshotsCount} (max=${maxObservedTickerSnapshots}/500) savedLogicalRanges=${savedLogicalRangesCount} (max=${maxObservedLogicalRanges}/100)`,
      },
      {
        name: 'Track 4: Process Runtime & Zero Unhandled Errors',
        pass: unhandledErrors.length === 0,
        detail: `warmup@${warmupSample.elapsedSec}s heap=${warmupSample.heapUsedMB}MB -> end@${finalSample.elapsedSec}s heap=${finalSample.heapUsedMB}MB (delta=${heapGrowthMB >= 0 ? '+' : ''}${heapGrowthMB}MB) rss=${finalSample.rssMB}MB elP95=${finalSample.elLagP95Ms}ms unhandled=${unhandledErrors.length}`,
      },
    ];

    console.log('\n==================== STRESS TEST RESULTS ====================');
    for (const chk of checks) {
      console.log(`[${chk.pass ? 'PASS' : 'FAIL'}] ${chk.name} -> ${chk.detail}`);
    }
    if (unhandledErrors.length > 0) {
      console.error('[StressTest] Unhandled errors:', unhandledErrors);
    }

    const allPassed = checks.every((c) => c.pass);
    console.log(`OVERALL: ${allPassed ? 'PASS' : 'FAIL'} (elapsed=${finalElapsedSec}s)\n`);
    return allPassed ? 0 : 1;
  } finally {
    process.off('unhandledRejection', onUnhandledRejection);
    process.off('uncaughtException', onUncaughtException);
    try {
      elMonitor?.disable();
    } catch {
      // ignore
    }
    if (storage) {
      try {
        await storage.stop();
      } catch {
        // ignore cleanup stop errors
      }
    }
    await cleanupTempDir(tempDir);
    console.log(`[StressTest] Cleaned up temp dir: ${tempDir}`);
  }
}

runStressTest()
  .then((code) => {
    process.exit(code);
  })
  .catch((err) => {
    console.error('[StressTest] Fatal error:', err);
    process.exit(1);
  });
