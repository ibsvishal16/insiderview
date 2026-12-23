import { describe, expect, it } from 'vitest';
import { OrderflowEngine } from '../../electron/orderflow/orderflow-engine';
import type { StorageEngine, StoredCandle, StoredFootprintCluster, TimeSalesTick } from '../../electron/storage';
import { mergeLiveFootprintUpdate } from '../chart-engine/footprint';
import type { FootprintCandle } from '../types/market';

describe('Forex & Live Footprint Density & Unified Tick Grid Regression', () => {
  it('never lets sparse multi-hour ticks or stale coarse DuckDB clusters punch blank gaps into Forex 15m candles', async () => {
    const baseMs = Date.UTC(2026, 11, 10, 0, 0, 0);
    const tfMs = 15 * 60_000;

    // 10 realistic AUDJPY 15m candles (~0.12-0.18 span each -> canonical tickSize ~0.01)
    const stored15m: StoredCandle[] = Array.from({ length: 10 }, (_, i) => {
      const open = 106.0 + (i % 3) * 0.05;
      const close = open + (i % 2 === 0 ? 0.08 : -0.07);
      const high = Math.max(open, close) + 0.05;
      const low = Math.min(open, close) - 0.05;
      return {
        instrumentId: 'EXNESS:AUDJPY',
        symbol: 'AUDJPY',
        provider: 'EXNESS_API',
        productType: 'FOREX',
        timeframe: '15m',
        openTimeMs: baseMs + i * tfMs,
        open,
        high,
        low,
        close,
        volume: 500 + i * 25,
        isComplete: i < 9,
        source: 'dukascopy_ohlc',
        updatedAtMs: baseMs + (i + 1) * tfMs,
      };
    });

    // Sparse ticks spanning a huge 0.90 global range, with only 3 ticks inside candle #4 (01:00) and candle #9 (live)
    const sparseTicks: TimeSalesTick[] = [
      { tradeId: 't1', instrumentId: 'EXNESS:AUDJPY', symbol: 'AUDJPY', provider: 'EXNESS_API', price: 105.80, qty: 10, quoteValue: 1058, side: 'SELL', timestampMs: baseMs - 6 * 3_600_000 },
      { tradeId: 't2', instrumentId: 'EXNESS:AUDJPY', symbol: 'AUDJPY', provider: 'EXNESS_API', price: 106.70, qty: 10, quoteValue: 1067, side: 'BUY', timestampMs: baseMs - 5 * 3_600_000 },
      // Candle #4 sparse 3 ticks
      { tradeId: 't3', instrumentId: 'EXNESS:AUDJPY', symbol: 'AUDJPY', provider: 'EXNESS_API', price: stored15m[4].low, qty: 180, quoteValue: 19000, side: 'SELL', timestampMs: stored15m[4].openTimeMs + 60_000 },
      { tradeId: 't4', instrumentId: 'EXNESS:AUDJPY', symbol: 'AUDJPY', provider: 'EXNESS_API', price: stored15m[4].open, qty: 180, quoteValue: 19000, side: 'BUY', timestampMs: stored15m[4].openTimeMs + 120_000 },
      { tradeId: 't5', instrumentId: 'EXNESS:AUDJPY', symbol: 'AUDJPY', provider: 'EXNESS_API', price: stored15m[4].high, qty: 180, quoteValue: 19000, side: 'BUY', timestampMs: stored15m[4].openTimeMs + 180_000 },
      // Candle #9 (live) sparse 3 ticks
      { tradeId: 't6', instrumentId: 'EXNESS:AUDJPY', symbol: 'AUDJPY', provider: 'EXNESS_API', price: stored15m[9].low, qty: 200, quoteValue: 21000, side: 'SELL', timestampMs: stored15m[9].openTimeMs + 30_000 },
      { tradeId: 't7', instrumentId: 'EXNESS:AUDJPY', symbol: 'AUDJPY', provider: 'EXNESS_API', price: stored15m[9].close, qty: 200, quoteValue: 21000, side: 'BUY', timestampMs: stored15m[9].openTimeMs + 60_000 },
      { tradeId: 't8', instrumentId: 'EXNESS:AUDJPY', symbol: 'AUDJPY', provider: 'EXNESS_API', price: stored15m[9].high, qty: 200, quoteValue: 21000, side: 'BUY', timestampMs: stored15m[9].openTimeMs + 90_000 },
    ];

    // Stale coarse DuckDB cached cluster for candle #4 (tickSize 0.05 with only 3 sparse rows!)
    const staleCoarseCluster: StoredFootprintCluster = {
      instrumentId: 'EXNESS:AUDJPY',
      symbol: 'AUDJPY',
      provider: 'EXNESS_API',
      productType: 'FOREX',
      timeframe: '15m',
      candleOpenMs: stored15m[4].openTimeMs,
      tickSize: 0.05,
      totalBidVolume: 250,
      totalAskVolume: 350,
      totalUnclassifiedVolume: 0,
      candleDelta: 100,
      totalVolume: 600,
      tradeCount: 3,
      provenance: 'SWISS_ECN_TICKS',
      aggressorClassification: 'SWISS_ECN_QUOTE_RULE',
      isEstimated: false,
      updatedAtMs: stored15m[4].updatedAtMs,
      levelsPacked: [
        [stored15m[4].high, 50, 150, 0, 1],
        [stored15m[4].open, 100, 100, 0, 1],
        [stored15m[4].low, 100, 100, 0, 1],
      ],
    };

    const fakeStorage = {
      isStarted: () => true,
      appStore: {
        getFastLookupInstrument: () => ({
          id: 'EXNESS:AUDJPY',
          symbol: 'AUDJPY',
          dataProvider: 'EXNESS_API',
          productType: 'FOREX',
          pipSize: 0.001,
          pricePrecision: 3,
        }),
      },
      getTimeSales: async () => ({ ticks: sparseTicks, hasMore: false }),
      getCandles: async (q: { timeframe: string }) => ({
        candles: q.timeframe === '15m' ? stored15m : [],
        hasMore: false,
      }),
      getFootprintClusters: async () => [staleCoarseCluster],
      upsertFootprintClusters: async () => {},
      persistHistoricalTicksBulk: async () => {},
    } as unknown as StorageEngine;

    const engine = new OrderflowEngine(fakeStorage);
    const out = await engine.computeFootprint({
      instrumentId: 'EXNESS:AUDJPY',
      symbol: 'AUDJPY',
      timeframe: '15m',
      limit: 10,
      startTimeMs: baseMs,
      endTimeMs: baseMs + 10 * tfMs,
    });

    const candles = out.candles as Array<{ candleOpenMs: number; tickSize: number; levels: unknown[] }>;
    const seriesTick = Number(out.tickSize);
    expect(candles.length).toBe(10);
    expect(seriesTick).toBeLessThanOrEqual(0.025);

    // Every single candle — including #4 (sparse ticks + stale coarse DuckDB cluster) and #9 (live sparse ticks) —
    // must keep dense continuous rows on the unified fine tick grid (NEVER collapsing to 3 sparse rows!)
    for (const c of candles) {
      expect(c.tickSize).toBeCloseTo(seriesTick, 6);
      expect(c.levels.length).toBeGreaterThanOrEqual(8);
    }
  });

  it('prevents sparse or coarser live WebSocket footprint updates from wiping out a dense forming candle', () => {
    const openMs = Date.UTC(2026, 11, 10, 6, 0, 0);
    const denseLevels = Array.from({ length: 14 }, (_, i) => ({
      priceLevel: Number((106.05 + i * 0.01).toFixed(3)),
      bidVolume: 40,
      askVolume: 45,
      unclassifiedVolume: 0,
      delta: 5,
      totalVolume: 85,
      tradeCount: 12,
      unclassifiedTradeCount: 0,
    }));

    const existing: FootprintCandle = {
      instrumentId: 'EXNESS:AUDJPY',
      symbol: 'AUDJPY',
      provider: 'EXNESS_API',
      productType: 'FOREX',
      timeframe: '15m',
      candleOpenMs: openMs,
      tickSize: 0.01,
      captureStartMs: openMs,
      lastTradeMs: openMs + 120_000,
      totalBidVolume: 560,
      totalAskVolume: 630,
      totalUnclassifiedVolume: 0,
      candleDelta: 70,
      totalVolume: 1190,
      tradeCount: 168,
      unclassifiedTradeCount: 0,
      provenance: 'EXNESS_REAL_INTRABAR',
      aggressorClassification: 'INTRABAR_1M_REAL_POLARITY',
      completenessStatus: 'COMPLETE',
      isComplete: false,
      hasMissingData: false,
      isEstimated: true,
      updatedAtMs: openMs + 120_000,
      levels: denseLevels,
    };

    const map = new Map<number, FootprintCandle>([[openMs, existing]]);

    // Incoming sparse 3-row live update on coarser 0.05 grid with comparable volume
    const sparseLiveIncoming: FootprintCandle = {
      ...existing,
      tickSize: 0.05,
      totalBidVolume: 400,
      totalAskVolume: 500,
      totalVolume: 900,
      updatedAtMs: openMs + 180_000,
      levels: [
        { priceLevel: 106.05, bidVolume: 100, askVolume: 150, unclassifiedVolume: 0, delta: 50, totalVolume: 250, tradeCount: 2, unclassifiedTradeCount: 0 },
        { priceLevel: 106.10, bidVolume: 150, askVolume: 150, unclassifiedVolume: 0, delta: 0, totalVolume: 300, tradeCount: 2, unclassifiedTradeCount: 0 },
        { priceLevel: 106.15, bidVolume: 150, askVolume: 200, unclassifiedVolume: 0, delta: 50, totalVolume: 350, tradeCount: 2, unclassifiedTradeCount: 0 },
      ],
    };

    mergeLiveFootprintUpdate(map, {
      instrumentId: 'EXNESS:AUDJPY',
      symbol: 'AUDJPY',
      productType: 'FOREX',
      timeframe: '15m',
      candleOpenMs: openMs,
      priceLevel: 106.10,
      tickSize: 0.05,
      cluster: sparseLiveIncoming.levels[1],
      candle: sparseLiveIncoming,
      wasRollover: false,
      wasOutOfOrder: false,
    });

    const merged = map.get(openMs)!;
    expect(merged.tickSize).toBe(0.01);
    expect(merged.levels.length).toBe(14);
    expect(merged.provenance).toBe('EXNESS_REAL_INTRABAR');
    expect(merged.totalVolume).toBeGreaterThanOrEqual(existing.totalVolume);

    // Legitimate 2x live rebinning (same/greater total volume, >= 0.8x existing) MUST be accepted
    const rebinnedLevels = Array.from({ length: 7 }, (_, i) => ({
      priceLevel: Number((106.05 + i * 0.02).toFixed(3)),
      bidVolume: 90,
      askVolume: 100,
      unclassifiedVolume: 0,
      delta: 10,
      totalVolume: 190,
      tradeCount: 25,
      unclassifiedTradeCount: 0,
    }));
    const rebinnedIncoming: FootprintCandle = {
      ...existing,
      tickSize: 0.02,
      totalBidVolume: 630,
      totalAskVolume: 700,
      candleDelta: 70,
      totalVolume: 1330,
      tradeCount: 175,
      updatedAtMs: openMs + 240_000,
      levels: rebinnedLevels,
    };
    const rebinMap = new Map<number, FootprintCandle>([[openMs, existing]]);
    mergeLiveFootprintUpdate(rebinMap, {
      instrumentId: 'EXNESS:AUDJPY',
      symbol: 'AUDJPY',
      productType: 'FOREX',
      timeframe: '15m',
      candleOpenMs: openMs,
      priceLevel: 106.11,
      tickSize: 0.02,
      cluster: rebinnedLevels[3],
      candle: rebinnedIncoming,
      wasRollover: false,
      wasOutOfOrder: false,
    });
    expect(rebinMap.get(openMs)!.tickSize).toBe(0.02);
    expect(rebinMap.get(openMs)!.levels.length).toBe(7);
  });

  it('preserves full-candle price ladder when partial Forex real ticks have larger unit volume than Dukascopy OHLCV & merges newly fetched latest tail bar', async () => {
    // Reproduces XAUUSD / USOIL 1D screenshots where Dec 22 has partial ticks only in the bottom half
    // (real tick volume = 8,500 vs Dukascopy OHLCV lots = 26.8) and Dec 23 is freshly fetched at the tail.
    const dayMs = 86_400_000;
    const dec20 = Date.UTC(2026, 11, 20, 0, 0, 0);
    const dec21 = dec20 + dayMs;
    const dec22 = dec21 + dayMs;
    const dec23 = dec22 + dayMs;

    const storedOld: StoredCandle[] = [
      { instrumentId: 'EXNESS:USOIL', symbol: 'USOIL', provider: 'EXNESS_API', productType: 'FOREX', timeframe: '1D', openTimeMs: dec20, open: 80, high: 82, low: 79, close: 81.5, volume: 4.5, isComplete: true, source: 'dukascopy_ecn', updatedAtMs: dec21 },
      { instrumentId: 'EXNESS:USOIL', symbol: 'USOIL', provider: 'EXNESS_API', productType: 'FOREX', timeframe: '1D', openTimeMs: dec21, open: 81.5, high: 83, low: 80.5, close: 82.0, volume: 4.8, isComplete: true, source: 'dukascopy_ecn', updatedAtMs: dec22 },
      { instrumentId: 'EXNESS:USOIL', symbol: 'USOIL', provider: 'EXNESS_API', productType: 'FOREX', timeframe: '1D', openTimeMs: dec22, open: 82.0, high: 85.0, low: 81.5, close: 84.4, volume: 5.1, isComplete: true, source: 'dukascopy_ecn', updatedAtMs: dec23 },
    ];
    const fetchedWithToday: StoredCandle[] = [
      ...storedOld.slice(1),
      { instrumentId: 'EXNESS:USOIL', symbol: 'USOIL', provider: 'EXNESS_API', productType: 'FOREX', timeframe: '1D', openTimeMs: dec23, open: 84.38, high: 84.43, low: 81.73, close: 81.81, volume: 4.82, isComplete: false, source: 'dukascopy_ecn', updatedAtMs: dec23 + 36_000_000 },
    ];

    // Partial ticks only at bottom half of Dec 22 (81.5..82.5) with much larger tick-count volume (~250 vs OHLCV 5.1)
    const partialBottomTicks: TimeSalesTick[] = [
      { tradeId: 'u1', instrumentId: 'EXNESS:USOIL', symbol: 'USOIL', provider: 'EXNESS_API', price: 81.6, qty: 60, quoteValue: 4896, side: 'SELL', timestampMs: dec22 + 12 * 3_600_000 },
      { tradeId: 'u2', instrumentId: 'EXNESS:USOIL', symbol: 'USOIL', provider: 'EXNESS_API', price: 82.0, qty: 90, quoteValue: 7380, side: 'BUY', timestampMs: dec22 + 13 * 3_600_000 },
      { tradeId: 'u3', instrumentId: 'EXNESS:USOIL', symbol: 'USOIL', provider: 'EXNESS_API', price: 82.4, qty: 100, quoteValue: 8240, side: 'BUY', timestampMs: dec22 + 14 * 3_600_000 },
    ];

    const fakeStorage = {
      isStarted: () => true,
      appStore: {
        getFastLookupInstrument: () => ({
          id: 'EXNESS:USOIL',
          symbol: 'USOIL',
          dataProvider: 'EXNESS_API',
          productType: 'FOREX',
          pipSize: 0.01,
          pricePrecision: 2,
        }),
      },
      getTimeSales: async () => ({ ticks: partialBottomTicks, hasMore: false }),
      getCandles: async (q: { timeframe: string }) => ({
        candles: q.timeframe === '1D' ? storedOld : [],
        hasMore: false,
      }),
      getFootprintClusters: async () => [],
      upsertFootprintClusters: async () => {},
      persistHistoricalTicksBulk: async () => {},
    } as unknown as StorageEngine;

    const engine = new OrderflowEngine(fakeStorage, {
      fetchSubCandles: async (req) => (req.timeframe === '1D' ? fetchedWithToday : []),
    });

    const out = await engine.computeFootprint({
      instrumentId: 'EXNESS:USOIL',
      symbol: 'USOIL',
      timeframe: '1D',
      limit: 4,
      startTimeMs: dec20,
      endTimeMs: dec23 + 36_000_000,
    });
    const fpCandles = out.candles as Array<{ candleOpenMs: number; levels: Array<{ priceLevel: number }> }>;
    const fpDec22 = fpCandles.find((c) => c.candleOpenMs === dec22);
    const fpDec23 = fpCandles.find((c) => c.candleOpenMs === dec23);

    expect(fpDec22).toBeDefined();
    // Upper half (83.0..85.0) MUST be preserved instead of wiped out by unit-volume mismatch!
    expect(Math.max(...fpDec22!.levels.map((l) => l.priceLevel))).toBeGreaterThanOrEqual(84.0);
    expect(fpDec22!.levels.length).toBeGreaterThanOrEqual(6);

    // Today's forming Dec 23 candle MUST be present even though fetchedWithToday.length === storedOld.length!
    expect(fpDec23).toBeDefined();
    expect(fpDec23!.levels.length).toBeGreaterThanOrEqual(5);

    // Also verify a 2-level live Swissquote update does NOT wipe out a 12-level full-day estimated candle
    const denseDayLevels = Array.from({ length: 12 }, (_, i) => ({
      priceLevel: 3580 + i * 3,
      bidVolume: 2.5,
      askVolume: 2.7,
      unclassifiedVolume: 0,
      delta: 0.2,
      totalVolume: 5.2,
      tradeCount: 10,
      unclassifiedTradeCount: 0,
    }));
    const dayMap = new Map<number, FootprintCandle>([
      [
        dec23,
        {
          instrumentId: 'EXNESS:XAUUSD',
          symbol: 'XAUUSD',
          provider: 'EXNESS_API',
          productType: 'FOREX',
          timeframe: '1D',
          candleOpenMs: dec23,
          tickSize: 3,
          captureStartMs: dec23,
          lastTradeMs: dec23 + 10_000,
          totalBidVolume: 30,
          totalAskVolume: 32.4,
          totalUnclassifiedVolume: 0,
          candleDelta: 2.4,
          totalVolume: 62.4,
          tradeCount: 120,
          unclassifiedTradeCount: 0,
          provenance: 'EXNESS_REAL_INTRABAR',
          aggressorClassification: 'INTRABAR_5M_REAL_POLARITY',
          completenessStatus: 'COMPLETE',
          isComplete: false,
          hasMissingData: false,
          isEstimated: true,
          updatedAtMs: dec23 + 10_000,
          levels: denseDayLevels,
        },
      ],
    ]);
    const twoLevelLiveUpdate: FootprintCandle = {
      ...dayMap.get(dec23)!,
      isEstimated: false,
      provenance: 'SWISS_ECN_TICKS',
      totalBidVolume: 1400,
      totalAskVolume: 1330,
      totalVolume: 2730,
      updatedAtMs: dec23 + 20_000,
      levels: [
        { priceLevel: 3601, bidVolume: 1320, askVolume: 1240, unclassifiedVolume: 0, delta: -80, totalVolume: 2560, tradeCount: 2560, unclassifiedTradeCount: 0 },
        { priceLevel: 3604, bidVolume: 77, askVolume: 92, unclassifiedVolume: 0, delta: 15, totalVolume: 169, tradeCount: 169, unclassifiedTradeCount: 0 },
      ],
    };
    mergeLiveFootprintUpdate(dayMap, {
      instrumentId: 'EXNESS:XAUUSD',
      symbol: 'XAUUSD',
      productType: 'FOREX',
      timeframe: '1D',
      candleOpenMs: dec23,
      priceLevel: 3604,
      tickSize: 3,
      cluster: twoLevelLiveUpdate.levels[1],
      candle: twoLevelLiveUpdate,
      wasRollover: false,
      wasOutOfOrder: false,
    });
    expect(dayMap.get(dec23)!.levels.length).toBeGreaterThanOrEqual(12);
  });
});
