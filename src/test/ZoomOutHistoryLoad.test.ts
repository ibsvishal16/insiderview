import { describe, expect, it, vi, beforeEach } from 'vitest';
import { HistoricalDataManager } from '../services/historical-data-manager';
import { backendClient } from '../services/backend-client';
import { buildChartSeriesForType } from '../chart-engine/chart-type-switcher';
import type { CanonicalCandle, ChartType, FootprintCandle } from '../types/market';

const BASE_MS = Date.UTC(2026, 5, 1, 0, 0, 0);

function makeSeries(startIdx: number, count: number): CanonicalCandle[] {
  const out: CanonicalCandle[] = [];
  let price = 1000 + startIdx * 0.5;
  for (let i = 0; i < count; i += 1) {
    const idx = startIdx + i;
    const wave = Math.sin(idx * 0.35) * 18 + Math.cos(idx * 0.13) * 10;
    const open = price;
    const close = Math.max(50, 1000 + idx * 0.4 + wave);
    const high = Math.max(open, close) + 6 + (idx % 5);
    const low = Math.max(10, Math.min(open, close) - 6 - ((idx + 2) % 5));
    price = close;
    out.push({
      instrumentId: 'BINANCE_FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '15m',
      openTimeMs: BASE_MS + idx * 15 * 60_000,
      open,
      high,
      low,
      close,
      volume: 120 + (idx % 7) * 35,
      buyVolume: close >= open ? 90 : 40,
      sellVolume: close >= open ? 30 : 80,
      tradeCount: 150 + (idx % 11) * 20,
      isComplete: true,
      source: 'TEST',
      ingestedAt: '',
    });
  }
  return out;
}

const ALL_18_CHART_TYPES: ReadonlyArray<ChartType> = [
  'candlestick',
  'hollow-candles',
  'volume-candles',
  'bar',
  'line',
  'area',
  'baseline',
  'heikin-ashi',
  'renko',
  'line-break',
  'range-bars',
  'volume-bars',
  'delta-bars',
  'tick-bars',
  'reversal-bars',
  'point-and-figure',
  'kagi',
  'footprint',
];

describe('Zoom-Out Historical Data Loading Across All 18 Chart Types', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('triggers dynamic prefetch early when zoomed out wide and scales older page size safely', async () => {
    const mgr = new HistoricalDataManager();
    const initial = makeSeries(600, 350);
    const older = makeSeries(0, 600);

    const fetchSpy = vi.spyOn(backendClient, 'fetchCandles').mockImplementation(async (params) => {
      if (params.endTimeMs !== undefined) {
        const filtered = older.filter((c) => c.openTimeMs <= params.endTimeMs!);
        const pageSlice = filtered.slice(-(params.limit ?? 350));
        return {
          instrumentId: params.instrumentId,
          symbol: params.symbol,
          timeframe: params.timeframe,
          count: pageSlice.length,
          candles: pageSlice,
          gaps: [],
          hasMoreBefore: filtered.length > (params.limit ?? 350),
        };
      }
      return {
        instrumentId: params.instrumentId,
        symbol: params.symbol,
        timeframe: params.timeframe,
        count: initial.length,
        candles: initial,
        gaps: [],
        hasMoreBefore: true,
      };
    });

    await mgr.loadInitialWindow({
      instrumentId: 'BINANCE_FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '15m',
      limit: 350,
    });

    // Narrow viewport far from left edge -> no prefetch needed
    expect(mgr.shouldPrefetchOlder('BINANCE_FUTURES:BTCUSDT', '15m', { from: 220, to: 340 })).toBe(false);

    // Wide zoomed-out viewport (span = 1200 -> dynamic threshold = 360) -> triggers early BEFORE blank space!
    expect(mgr.shouldPrefetchOlder('BINANCE_FUTURES:BTCUSDT', '15m', { from: 300, to: 1500 })).toBe(true);

    // Zoomed out past left edge (blank space visible) -> triggers immediately & scales page size up
    const deepZoomRange = { from: -800, to: 350 };
    expect(mgr.shouldPrefetchOlder('BINANCE_FUTURES:BTCUSDT', '15m', deepZoomRange)).toBe(true);
    expect(mgr.computeRecommendedOlderPageSize(deepZoomRange, { isDukascopy: false, isDerived: false })).toBeGreaterThanOrEqual(1_200);
    expect(mgr.computeRecommendedOlderPageSize(deepZoomRange, { isDukascopy: true, isDerived: true })).toBe(700);

    const page = await mgr.loadOlderPage({
      instrumentId: 'BINANCE_FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '15m',
      visibleRange: deepZoomRange,
      pageSize: 600,
    });

    expect(page).not.toBeNull();
    expect(page!.addedCount).toBe(600);
    expect(page!.candles.length).toBe(950);
    expect(page!.candles[0].openTimeMs).toBe(older[0].openTimeMs);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('expands historical span cleanly on zoom-out prepend across EVERY single one of the 18 chart types', () => {
    const recentOnly = makeSeries(500, 300);
    const withOlderPrepended = makeSeries(0, 800);

    for (const chartType of ALL_18_CHART_TYPES) {
      const before = buildChartSeriesForType({
        candles: recentOnly,
        chartType,
        pipSize: 1,
        settings: {
          renkoMethod: 'FIXED',
          renkoBoxSize: 12,
          rangeBarMode: 'fixed',
          rangeBarSize: 12,
          volumeBarSize: 200,
          deltaBarSize: 80,
          tickBarSize: 300,
          reversalBarMinMove: 14,
          reversalBarReversalSize: 8,
          pnfBoxMethod: 'FIXED',
          pnfBoxSize: 10,
          pnfReversalBoxes: 3,
          kagiReversalMode: 'FIXED',
          kagiReversalAmount: 14,
        },
      });

      const after = buildChartSeriesForType({
        candles: withOlderPrepended,
        chartType,
        pipSize: 1,
        settings: {
          renkoMethod: 'FIXED',
          renkoBoxSize: 12,
          rangeBarMode: 'fixed',
          rangeBarSize: 12,
          volumeBarSize: 200,
          deltaBarSize: 80,
          tickBarSize: 300,
          reversalBarMinMove: 14,
          reversalBarReversalSize: 8,
          pnfBoxMethod: 'FIXED',
          pnfBoxSize: 10,
          pnfReversalBoxes: 3,
          kagiReversalMode: 'FIXED',
          kagiReversalAmount: 14,
        },
      });

      expect(before.renderedCount, `${chartType} before`).toBeGreaterThan(0);
      expect(after.renderedCount, `${chartType} after`).toBeGreaterThan(before.renderedCount);

      const getEarliestMs = (pipe: ReturnType<typeof buildChartSeriesForType>): number => {
        if (chartType === 'line' || chartType === 'area' || chartType === 'baseline') {
          return Number(pipe.lineData[0].time) * 1000;
        }
        const firstSec = Number(pipe.candleData[0].time);
        return pipe.renkoTimeMap.get(firstSec) ?? firstSec * 1000;
      };

      expect(getEarliestMs(after), `${chartType} earliest historical time moved earlier`).toBeLessThan(
        getEarliestMs(before),
      );
    }
  });

  it('guards NaN visibleRange, preserves visible right-edge candles on loadOlderPage budget trim, and retains older footprint pages', async () => {
    const mgr = new HistoricalDataManager({
      initialLimit: 300,
      pageSize: 300,
      maxActiveCandles: 500,
      maxActiveFootprintCandles: 5,
      footprintInitialLimit: 4,
      footprintPageSize: 3,
      prefetchThresholdBars: 20,
    });

    // 1. Non-finite visibleRange must safely fall back to basePage
    expect(
      mgr.computeRecommendedOlderPageSize({ from: Number.NaN, to: Number.POSITIVE_INFINITY }),
    ).toBe(300);

    // 2. loadOlderPage shifts visibleRange by +addedCount before budget enforcement so visible live tail is never evicted
    const initial = makeSeries(300, 300); // indices 0..299
    const older = makeSeries(0, 300);
    vi.spyOn(backendClient, 'fetchCandles').mockImplementation(async (params) => {
      if (params.endTimeMs !== undefined) {
        return {
          instrumentId: params.instrumentId,
          symbol: params.symbol,
          timeframe: params.timeframe,
          count: older.length,
          candles: older,
          gaps: [],
          hasMoreBefore: false,
        };
      }
      return {
        instrumentId: params.instrumentId,
        symbol: params.symbol,
        timeframe: params.timeframe,
        count: initial.length,
        candles: initial,
        gaps: [],
        hasMoreBefore: true,
      };
    });

    await mgr.loadInitialWindow({
      instrumentId: 'BINANCE_FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '15m',
      limit: 300,
    });

    // User zoomed out seeing the entire loaded window (-50..299) -> after prepending 300 bars, visible live edge is at 599!
    const page = await mgr.loadOlderPage({
      instrumentId: 'BINANCE_FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '15m',
      visibleRange: { from: -50, to: 299 },
      pageSize: 300,
    });
    expect(page).not.toBeNull();
    expect(page!.evictedCount).toBe(0);
    expect(page!.candles[page!.candles.length - 1].openTimeMs).toBe(initial[initial.length - 1].openTimeMs);

    // 3. loadOlderFootprintPage trims right-side newest footprints (slice(0, maxKeep)), keeping newly fetched older bars!
    const makeFp = (idx: number): FootprintCandle => ({
      instrumentId: 'BINANCE_FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'FUTURES',
      timeframe: '15m',
      candleOpenMs: BASE_MS + idx * 15 * 60_000,
      tickSize: 1,
      captureStartMs: BASE_MS + idx * 15 * 60_000,
      lastTradeMs: BASE_MS + idx * 15 * 60_000 + 60_000,
      totalBidVolume: 50,
      totalAskVolume: 60,
      totalUnclassifiedVolume: 0,
      candleDelta: 10,
      totalVolume: 110,
      tradeCount: 10,
      unclassifiedTradeCount: 0,
      provenance: 'LIVE_WS_TRADES',
      aggressorClassification: 'EXCHANGE_MAKER_FLAG',
      completenessStatus: 'COMPLETE',
      isComplete: true,
      hasMissingData: false,
      isEstimated: false,
      updatedAtMs: BASE_MS + idx * 15 * 60_000 + 60_000,
      levels: [],
    });

    vi.spyOn(backendClient, 'fetchFootprintClusters').mockImplementation(async (params) => {
      if (params.endTimeMs !== undefined) {
        return {
          candles: Array.from({ length: 10 }, (_, i) => makeFp(i)),
          availability: null,
        } as never;
      }
      return {
        candles: Array.from({ length: 10 }, (_, i) => makeFp(10 + i)),
        availability: null,
      } as never;
    });

    await mgr.loadInitialFootprint({
      instrumentId: 'BINANCE_FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '15m',
      limit: 10,
      maxActiveFootprintCandles: 15,
    });
    const olderFps = await mgr.loadOlderFootprintPage({
      instrumentId: 'BINANCE_FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '15m',
      endTimeMs: makeFp(10).candleOpenMs - 1,
      limit: 10,
      maxActiveFootprintCandles: 15,
    });
    expect(olderFps.length).toBe(15);
    expect(olderFps[0].candleOpenMs).toBe(makeFp(0).candleOpenMs);
  });
});
