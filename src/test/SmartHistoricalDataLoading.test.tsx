import { beforeEach, describe, expect, it, vi } from 'vitest';
import { backendClient } from '../services/backend-client';
import {
  HistoricalDataManager,
  computeThirtyDayBarBudget,
} from '../services/historical-data-manager';
import type { CanonicalCandle } from '../types/market';

function makeSeries(
  instrumentId: string,
  timeframe: '1m' | '1h',
  count: number,
  startMs: number,
  stepMs = 60_000,
): CanonicalCandle[] {
  const out: CanonicalCandle[] = [];
  for (let i = 0; i < count; i++) {
    const base = 70000 + i;
    out.push({
      instrumentId,
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      timeframe,
      openTimeMs: startMs + i * stepMs,
      open: base,
      high: base + 10,
      low: base - 10,
      close: base + 5,
      volume: 2.5,
      isComplete: true,
      source: 'TEST',
      ingestedAt: '2026-11-12T00:00:00Z',
    });
  }
  return out;
}

describe('Priority P0 — Smart Historical Data Manager & Bounded Memory', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('loads initial window, prefetches older pages without duplicates, and bounds RAM via visible-range-protected LRU eviction', async () => {
    const totalHistory = makeSeries('BINANCE:SPOT:BTCUSDT', '1m', 2400, 1_794_000_000_000);
    const mgr = new HistoricalDataManager({
      initialLimit: 350,
      pageSize: 300,
      prefetchThresholdBars: 60,
      maxActiveCandles: 900,
      maxCachedSeries: 4,
    });

    const fetchSpy = vi
      .spyOn(backendClient, 'fetchCandles')
      .mockImplementation(async (params) => {
        const limit = params.limit ?? 350;
        let filtered = totalHistory;
        if (params.endTimeMs !== undefined) {
          filtered = totalHistory.filter((c) => c.openTimeMs <= params.endTimeMs!);
        }
        const slice = filtered.slice(-limit);
        const hasMoreBefore =
          slice.length > 0 && slice[0].openTimeMs > totalHistory[0].openTimeMs;
        return {
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          timeframe: '1m',
          count: slice.length,
          candles: slice,
          gaps: [],
          hasMoreBefore,
        };
      });

    // 1. Initial load: 350 bars
    const init = await mgr.loadInitialWindow({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1m',
    });
    expect(init.candles).toHaveLength(350);
    expect(init.hasMoreBefore).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // 2. Should not prefetch when user is near the right edge
    expect(
      mgr.shouldPrefetchOlder('BINANCE:SPOT:BTCUSDT', '1m', { from: 240, to: 350 }),
    ).toBe(false);

    // 3. Should prefetch when user scrolls close to left edge (<= 60)
    expect(
      mgr.shouldPrefetchOlder('BINANCE:SPOT:BTCUSDT', '1m', { from: 40, to: 150 }),
    ).toBe(true);

    // 4. Paginate backward 3 times -> exceeds 900 -> triggers right-edge eviction while protecting visible left side & liveCandle
    for (let step = 0; step < 3; step++) {
      const p = await mgr.loadOlderPage({
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1m',
        visibleRange: { from: 20, to: 130 },
      });
      expect(p).not.toBeNull();
    }

    const win = mgr.getSeriesWindow('BINANCE:SPOT:BTCUSDT', '1m')!;
    expect(win.candles.length).toBeLessThanOrEqual(900);
    expect(win.hasMoreAfter).toBe(true);
    expect(win.liveCandle?.openTimeMs).toBe(totalHistory[totalHistory.length - 1].openTimeMs);

    // Ensure no duplicate timestamps
    const uniqueTimes = new Set(win.candles.map((c) => c.openTimeMs));
    expect(uniqueTimes.size).toBe(win.candles.length);

    // 5. Live candle update when scrolled deep in history keeps liveCandle updated without snapping detached window
    const liveUpdate: CanonicalCandle = {
      ...totalHistory[totalHistory.length - 1],
      close: 79999,
    };
    const liveRes = mgr.applyLiveCandle('BINANCE:SPOT:BTCUSDT', '1m', liveUpdate);
    expect(liveRes.updatedWindow).toBe(false);
    expect(win.liveCandle?.close).toBe(79999);

    // 6. Reset/Restore latest window brings back tail + live candle
    const restored = await mgr.restoreLatestWindow({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1m',
    });
    expect(restored.candles).toHaveLength(350);
    expect(restored.candles[restored.candles.length - 1].close).toBe(79999);
  });

  it('evicts inactive instrument/timeframe series via LRU and lazy-loads Footprint only when called', async () => {
    const mgr = new HistoricalDataManager({ maxCachedSeries: 2 });
    const fpSpy = vi.spyOn(backendClient, 'fetchFootprintClusters');

    vi.spyOn(backendClient, 'fetchCandles').mockImplementation(async (params) => ({
      instrumentId: params.instrumentId,
      symbol: params.symbol,
      timeframe: params.timeframe,
      count: 10,
      candles: makeSeries(params.instrumentId ?? params.symbol, '1m', 10, 1_794_000_000_000),
      gaps: [],
      hasMoreBefore: false,
    }));

    await mgr.loadInitialWindow({ instrumentId: 'INST:1', symbol: 'BTCUSDT', timeframe: '1m' });
    await mgr.loadInitialWindow({ instrumentId: 'INST:2', symbol: 'ETHUSDT', timeframe: '1m' });
    await mgr.loadInitialWindow({ instrumentId: 'INST:3', symbol: 'SOLUSDT', timeframe: '1m' });

    const diag = mgr.getDiagnostics();
    expect(diag.activeSeriesCount).toBe(2);
    expect(mgr.getSeriesWindow('INST:1', '1m')).toBeNull();
    expect(mgr.getSeriesWindow('INST:3', '1m')).not.toBeNull();
    // Footprint was never fetched when Footprint mode is hidden
    expect(fpSpy).not.toHaveBeenCalled();
  });

  it('computes 30-day footprint bar budgets across timeframes and retains full 720-bar 30d window without 300-bar truncation', async () => {
    expect(computeThirtyDayBarBudget('1D')).toBe(34);
    expect(computeThirtyDayBarBudget('4h')).toBe(184);
    expect(computeThirtyDayBarBudget('1h')).toBe(724);
    expect(computeThirtyDayBarBudget('15m')).toBe(2884);
    expect(computeThirtyDayBarBudget('5m')).toBe(8644);
    expect(computeThirtyDayBarBudget('1m')).toBe(43204);

    const mgr = new HistoricalDataManager();
    const start30d = 1_794_000_000_000;
    const fp720 = Array.from({ length: 720 }, (_, i) => ({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT' as const,
      timeframe: '1h' as const,
      candleOpenMs: start30d + i * 3_600_000,
      tickSize: 25,
      captureStartMs: start30d + i * 3_600_000,
      lastTradeMs: start30d + i * 3_600_000 + 3_500_000,
      totalBidVolume: 40,
      totalAskVolume: 60,
      totalUnclassifiedVolume: 0,
      candleDelta: 20,
      totalVolume: 100,
      tradeCount: 50,
      unclassifiedTradeCount: 0,
      provenance: 'CANDLE_TAKER_VOLUME_ESTIMATE',
      aggressorClassification: 'EXCHANGE_TAKER_BUY_SPLIT',
      completenessStatus: 'ESTIMATED',
      isComplete: true,
      hasMissingData: false,
      updatedAtMs: start30d + i * 3_600_000,
      levels: [
        {
          priceLevel: 90_000,
          bidVolume: 40,
          askVolume: 60,
          unclassifiedVolume: 0,
          delta: 20,
          totalVolume: 100,
          tradeCount: 50,
          unclassifiedTradeCount: 0,
        },
      ],
    }));

    vi.spyOn(backendClient, 'fetchFootprintClusters').mockResolvedValue({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      timeframe: '1h',
      tickSize: 25,
      count: 720,
      candles: fp720,
      hasData: true,
      historicalFootprintAvailable: true,
      aggressorMethod: 'EXCHANGE_TAKER_BUY_SPLIT',
      provenance: 'CANDLE_TAKER_VOLUME_ESTIMATE',
      limitation: '',
      availability: {
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        timeframe: '1h',
        hasCapturedFootprint: true,
        capturedCandleCount: 720,
        capturedClusterCount: 720,
        earliestCandleMs: start30d,
        latestCandleMs: start30d + 719 * 3_600_000,
        retentionDays: 30,
        retentionCutoffMs: 0,
        historicalFootprintAvailable: true,
        historicalLimitation: '',
        requestedRangeHasMissingHistory: false,
        recordedGaps: [],
      },
    });

    const win = await mgr.loadInitialFootprint({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1h',
      startTimeMs: start30d,
      limit: 724,
    });
    expect(win.candles).toHaveLength(720);
    expect(win.candles[0].candleOpenMs).toBe(start30d);
  });
});
