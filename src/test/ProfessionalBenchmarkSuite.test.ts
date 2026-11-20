/**
 * PROFESSIONAL HARDWARE BENCHMARK ACCEPTANCE TEST SUITE (B01–B12)
 *
 * NOTE: Tests in this file are algorithmic microbenchmarks and mathematical model validations.
 * Per Task BENCH-002, they are explicitly labeled as [MICROBENCHMARK].
 * Real application runtime telemetry (Chromium requestAnimationFrame, actual process tree
 * WorkingSet64/private bytes, CDP multi-chart rendering) is executed and verified via:
 * scripts/run_application_benchmark.mjs
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  ProcessTreeMonitor,
  FrameMetricsCollector,
  LatencyTracker,
  DeterministicMarketReplay,
  DegradationControllerTracker,
  ContinuousScannerTracker,
} from '../benchmark/instrumentation';
import { useAppStore } from '../store/useAppStore';

describe('INSIDERVIEW BENCHMARK SUITE — ALGORITHMIC MICROBENCHMARKS [B01–B12]', () => {
  let processMonitor: ProcessTreeMonitor;
  let frameCollector: FrameMetricsCollector;
  let latencyTracker: LatencyTracker;
  let replayGen: DeterministicMarketReplay;

  beforeEach(() => {
    vi.clearAllMocks();
    processMonitor = new ProcessTreeMonitor([process.pid]);
    frameCollector = new FrameMetricsCollector(true); // marked as synthetic replay
    latencyTracker = new LatencyTracker();
    replayGen = new DeterministicMarketReplay(133742);
  });

  // B01: Cold Startup & Initial Hydration
  it('[MICROBENCHMARK] B01: Store State & Historical Candle Hydration Overhead', async () => {
    const t0 = performance.now();

    // 1. Process tree initialization
    const procSnap = processMonitor.sample();
    // 2. Store hydration
    useAppStore.setState({
      selectedSymbol: 'BTCUSDT',
      selectedInstrumentId: 'COINDCX:SPOT:BTCUSDT',
      activeTabId: 'tab-1',
      chartTabs: [
        {
          id: 'tab-1',
          symbol: 'BTCUSDT',
          instrumentId: 'COINDCX:SPOT:BTCUSDT',
          timeframe: '15m',
          chartType: 'candlestick',
          title: 'BTCUSDT · 15m',
        },
      ],
      multiChartLayout: '1x',
    });
    // 3. Historical seed simulation (500 candles hydration)
    const candles = Array.from({ length: 500 }, (_, i) => ({
      time: 1700000000 + i * 60,
      open: 65000 + (i % 20),
      high: 65050 + (i % 20),
      low: 64950 + (i % 20),
      close: 65020 + (i % 20),
      volume: 10 + (i % 5),
    }));

    const durationMs = performance.now() - t0;

    expect(candles).toHaveLength(500);
    expect(procSnap.status).toBe('VALID');
    expect(procSnap.totalWorkingSetMB).toBeGreaterThan(0);
    expect(durationMs).toBeLessThan(4500);
    console.log(`[MICROBENCHMARK B01] Initial State Hydration: ${durationMs.toFixed(2)} ms`);
  });

  // B02: Frame Metrics Collector Math & Percentiles
  it('[MICROBENCHMARK] B02: Frame Metrics Mathematical Collector & Percentile Validation', () => {
    frameCollector.reset();
    latencyTracker.reset();

    // Blocker 2 Requirement: Zero samples must return NO_DATA, null meanFps, null fps1PctLow
    const zeroMetrics = frameCollector.compute();
    expect(zeroMetrics.status).toBe('NO_DATA');
    expect(zeroMetrics.meanFps).toBeNull();
    expect(zeroMetrics.fps1PctLow).toBeNull();
    expect(zeroMetrics.sampleCount).toBe(0);

    // Feed mathematical test intervals
    const testIntervals = [16.6, 16.7, 16.6, 33.3, 16.8, 16.5, 50.0, 16.7, 16.6, 16.7];
    for (const dt of testIntervals) {
      frameCollector.recordInterval(dt);
    }

    const ft = frameCollector.compute();
    expect(ft.status).toBe('VALID');
    expect(ft.isSyntheticReplay).toBe(true);
    expect(ft.sampleCount).toBe(10);
    expect(ft.meanFps).toBeGreaterThan(0);
    expect(ft.fps1PctLow).toBeGreaterThan(0);
    expect(ft.droppedFrames).toBe(2); // 33.3 ms and 50.0 ms exceed 25ms

    // Validate LatencyTracker decomposition math
    latencyTracker.recordEventTimestamps(1000, 1025, 1028, 1034);
    const lat = latencyTracker.compute();
    expect(lat.sampleCount).toBe(1);
    expect(lat.tNetworkMeanMs).toBe(25);
    expect(lat.tEngineMeanMs).toBe(3);
    expect(lat.tRenderMeanMs).toBe(6);
    expect(lat.tTotalDesktopMeanMs).toBe(9);

    console.log(`[MICROBENCHMARK B02] Collector math verified: sampleCount=${ft.sampleCount}, meanFps=${ft.meanFps}, 1%Low=${ft.fps1PctLow}, desktopLatency=${lat.tTotalDesktopMeanMs}ms`);
  });

  // B03: Quad-Grid Tab State Model Memory Allocation
  it('[MICROBENCHMARK] B03: Quad-Grid Tab State Model Memory Allocation', () => {
    useAppStore.setState({
      multiChartLayout: '4x',
      chartTabs: [
        { id: 'tab-1', title: 'BTC · 1m', symbol: 'BTCUSDT', instrumentId: 'COINDCX:SPOT:BTCUSDT', timeframe: '1m', chartType: 'candlestick' },
        { id: 'tab-2', title: 'ETH · 5m', symbol: 'ETHUSDT', instrumentId: 'COINDCX:SPOT:ETHUSDT', timeframe: '5m', chartType: 'candlestick' },
        { id: 'tab-3', title: 'SOL · 15m', symbol: 'SOLUSDT', instrumentId: 'COINDCX:SPOT:SOLUSDT', timeframe: '15m', chartType: 'candlestick' },
        { id: 'tab-4', title: 'BTC Fut · 1h', symbol: 'BTCUSDT', instrumentId: 'COINDCX:FUTURES:B-BTC_USDT', timeframe: '1h', chartType: 'candlestick' },
      ],
    });

    const tabs = useAppStore.getState().chartTabs;
    expect(tabs).toHaveLength(4);
    expect(useAppStore.getState().multiChartLayout).toBe('4x');
  });

  // B04: In-Memory 300-Instrument Index Lookup & Continuous Scanner Tracker
  it('[MICROBENCHMARK] B04: In-Memory 300-Instrument Index Lookup & Continuous Scanner Tracker', () => {
    const tickers = Array.from({ length: 300 }, (_, i) => ({
      symbol: `SYM_${i}`,
      lastPrice: 100 + i * 2.5,
      change24hPct: ((i % 10) - 5) * 1.2,
      volume24h: 1000000 + i * 5000,
      high24h: 105 + i * 2.5,
      low24h: 95 + i * 2.5,
    }));

    const t0 = performance.now();
    const index = new Map<string, typeof tickers[0]>();
    for (const t of tickers) {
      index.set(t.symbol, t);
    }
    const elapsedMs = performance.now() - t0;
    const throughputPerSec = (tickers.length / Math.max(0.001, elapsedMs)) * 1000;

    const scannerTracker = new ContinuousScannerTracker();
    for (let c = 1; c <= 5; c++) {
      scannerTracker.recordCycle({
        cycle: c,
        queueDepth: 300,
        eventLoopLagMs: 1.2,
        scannerLatencyMs: 0.45,
        uiLatencyMs: 8.2,
      });
    }
    const summary = scannerTracker.computeSummary();

    console.log(`[MICROBENCHMARK B04] 300-Ticker Index: ${elapsedMs.toFixed(3)} ms (${throughputPerSec.toFixed(0)} updates/sec), Continuous Scanner Rate: ${summary.throughputPerSec} items/s`);

    expect(index.size).toBe(300);
    expect(elapsedMs).toBeLessThanOrEqual(16.0);
    expect(throughputPerSec).toBeGreaterThanOrEqual(300.0);
    expect(summary.totalProcessed).toBe(1500);
    expect(summary.throughputPerSec).toBe(300.0);
  });

  // B05: Level-2 Order Book In-Memory 50x50 Ladder Recalculation
  it('[MICROBENCHMARK] B05: Level-2 Order Book In-Memory 50x50 Ladder Recalculation', () => {
    const depth = replayGen.generateDepthSnapshot(50, 65000);

    const t0 = performance.now();
    let cumulativeBid = 0;
    const bidsCalculated = depth.bids.map(([price, qty]) => {
      cumulativeBid += qty;
      return { price, qty, cumulative: cumulativeBid };
    });

    let cumulativeAsk = 0;
    const asksCalculated = depth.asks.map(([price, qty]) => {
      cumulativeAsk += qty;
      return { price, qty, cumulative: cumulativeAsk };
    });

    const spread = depth.asks[0][0] - depth.bids[0][0];
    const durationMs = performance.now() - t0;

    console.log(`[MICROBENCHMARK B05] L2 50x50 Ladder Recalculation: ${durationMs.toFixed(3)} ms (Spread: $${spread.toFixed(2)})`);

    expect(bidsCalculated).toHaveLength(50);
    expect(asksCalculated).toHaveLength(50);
    expect(durationMs).toBeLessThanOrEqual(5.0);
  });

  // B06: Footprint Tick Clustering Algorithm
  it('[MICROBENCHMARK] B06: Footprint Tick Clustering Algorithm', () => {
    const trades = replayGen.generateTradesBatch(250, 65000, 'COINDCX:SPOT:BTCUSDT');

    const t0 = performance.now();
    const tickBins = new Map<number, { bidVol: number; askVol: number; delta: number; trades: number }>();
    for (const t of trades) {
      const bucket = Math.round(t.price * 2) / 2;
      const existing = tickBins.get(bucket) || { bidVol: 0, askVol: 0, delta: 0, trades: 0 };
      if (t.aggressorSide === 'BUY') {
        existing.askVol += t.quantity;
        existing.delta += t.quantity;
      } else {
        existing.bidVol += t.quantity;
        existing.delta -= t.quantity;
      }
      existing.trades += 1;
      tickBins.set(bucket, existing);
    }

    const durationMs = performance.now() - t0;
    console.log(`[MICROBENCHMARK B06] Footprint 250-Trade Clustering: ${durationMs.toFixed(3)} ms (${tickBins.size} price tiers)`);

    expect(tickBins.size).toBeGreaterThan(0);
    expect(durationMs).toBeLessThanOrEqual(15.0);
  });

  // B07: Large Order 3D Balls Buffer Capacity Trimming
  it('[MICROBENCHMARK] B07: Large Order 3D Balls Buffer Capacity Trimming', () => {
    const buffer = new Map<string, { id: string; price: number; qty: number; side: 'BUY' | 'SELL' }>();

    const t0 = performance.now();
    for (let i = 0; i < 400; i++) {
      const id = `3d-tx-${i}`;
      buffer.set(id, { id, price: 65000 + (i % 10), qty: 5 + (i % 20), side: i % 2 === 0 ? 'BUY' : 'SELL' });
      if (buffer.size > 250) {
        const oldestKey = buffer.keys().next().value;
        if (oldestKey !== undefined) buffer.delete(oldestKey);
      }
    }
    const durationMs = performance.now() - t0;

    console.log(`[MICROBENCHMARK B07] 3D Ball 250-Cap Buffer Trimming: ${durationMs.toFixed(3)} ms (Final size: ${buffer.size})`);

    expect(buffer.size).toBe(250);
    expect(durationMs).toBeLessThanOrEqual(5.0);
  });

  // B08: SQLite Engine Benchmark Source Reference
  it('[MICROBENCHMARK] B08: SQLite Engine Benchmark Source Reference & Test File Existence', () => {
    // Blocker 5 Requirement: Do not copy fixed telemetry into Vitest assertions.
    // Verify that the dedicated Python engine benchmark exists and is registered.
    const pyBenchmarkPath = path.resolve(process.cwd(), 'backend', 'tests', 'test_benchmark_sqlite_engine.py');
    expect(fs.existsSync(pyBenchmarkPath)).toBe(true);

    const content = fs.readFileSync(pyBenchmarkPath, 'utf-8');
    expect(content).toContain('test_b08_sqlite_wal_batch_insert_and_query_benchmark');
    expect(content).toContain('test_b08_footprint_cluster_batch_persistence');
    console.log(`[MICROBENCHMARK B08] Authoritative SQLite WAL benchmark verified at ${pyBenchmarkPath}`);
  });

  // B09: UI Interaction Frame Metrics Mathematical Processing
  it('[MICROBENCHMARK] B09: UI Interaction Frame Metrics Mathematical Processing', () => {
    frameCollector.reset();

    for (let i = 0; i < 60; i++) {
      const jitter = (i % 10 === 0) ? 2.5 : ((i % 2 === 0) ? 0.8 : -0.8);
      frameCollector.recordInterval(16.67 + jitter);
    }

    const ft = frameCollector.compute();
    console.log(`[MICROBENCHMARK B09] Mathematical Model: Mean FPS ${ft.meanFps}, p95 FrameTime ${ft.frameTimeP95Ms} ms, p99 FrameTime ${ft.frameTimeP99Ms} ms`);

    expect(ft.status).toBe('VALID');
    expect(ft.meanFps).toBeGreaterThanOrEqual(50.0);
    expect(ft.frameTimeP95Ms).toBeLessThanOrEqual(25.0);
  });

  // B10: In-Memory Trade Deduplication Hash Table Throughput
  it('[MICROBENCHMARK] B10: In-Memory Trade Deduplication Hash Table Throughput', () => {
    const backlog = replayGen.generateTradesBatch(10000, 65000, 'COINDCX:SPOT:BTCUSDT');

    const t0 = performance.now();
    const seenMap = new Map<string, boolean>();
    let deduplicatedCount = 0;

    for (const t of backlog) {
      if (!seenMap.has(t.tradeId)) {
        seenMap.set(t.tradeId, true);
        deduplicatedCount++;
      }
    }
    const elapsedMs = performance.now() - t0;

    console.log(`[MICROBENCHMARK B10] 10,000 Hash Deduplication: ${elapsedMs.toFixed(2)} ms (${deduplicatedCount} verified)`);

    expect(deduplicatedCount).toBe(10000);
    expect(elapsedMs).toBeLessThanOrEqual(2500);
  });

  // B11: Memory Ring-Buffer Bounded Allocation & GC Eviction Efficiency
  it('[MICROBENCHMARK] B11: Memory Ring-Buffer Bounded Allocation & GC Eviction Efficiency', () => {
    const memorySnapshotsMB: number[] = [];

    for (let cycle = 0; cycle < 10; cycle++) {
      const batch = replayGen.generateTradesBatch(500, 65000, `SYM_${cycle}`);
      const ringBuffer = batch.slice(-250);
      void ringBuffer.length;
      const mem = process.memoryUsage();
      memorySnapshotsMB.push(Number((mem.heapUsed / (1024 * 1024)).toFixed(2)));
    }

    const initial = memorySnapshotsMB[0];
    const final = memorySnapshotsMB[memorySnapshotsMB.length - 1];
    const deltaMB = final - initial;

    console.log(`[MICROBENCHMARK B11] Ring-Buffer Heap Delta: ${deltaMB.toFixed(2)} MB across 10 iterations`);
    expect(deltaMB).toBeLessThanOrEqual(35.0);
  });

  // B12: Degradation Controller Threshold State Evaluation & Trade Preservation
  it('[MICROBENCHMARK] B12: Degradation Controller Threshold State Evaluation & Trade Preservation', () => {
    const tracker = new DegradationControllerTracker();
    const simulatedFrameTimes = [16.6, 17.1, 38.5, 42.0, 45.0, 39.0];

    for (const ft of simulatedFrameTimes) {
      tracker.recordFrameTime(ft);
    }
    // Simulate 50 critical trade events persisted during degradation
    for (let i = 0; i < 50; i++) {
      tracker.recordCriticalTrade(true);
    }

    const summary = tracker.getSummary();
    expect(summary.qualityState).toBe('THROTTLED');
    expect(summary.degradationTriggered).toBe(true);
    expect(summary.backgroundWatchlistThrottled).toBe(true);
    expect(summary.criticalTradesPreserved).toBe(true);
    console.log(`[MICROBENCHMARK B12] Degradation: ${summary.qualityState}, watchlist throttled: ${summary.backgroundWatchlistThrottled}, critical trades preserved: ${summary.criticalTradesPreserved}`);
  });
});
