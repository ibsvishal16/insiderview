import { describe, expect, it } from 'vitest';
import { CandlestickChartController } from '../chart-engine/CandlestickChartController';
import { HistoricalDataManager } from '../services/historical-data-manager';
import type { CanonicalCandle } from '../types/market';

function makeBar(openTimeMs: number, overrides: Partial<CanonicalCandle> = {}): CanonicalCandle {
  return {
    instrumentId: 'BINANCE:FUTURES:BTCUSDT',
    symbol: 'BTCUSDT',
    timeframe: '30m',
    openTimeMs,
    open: 59465.3,
    high: 59524.7,
    low: 59371.1,
    close: 59421.8,
    volume: 1293.98,
    isComplete: true,
    hasIncompleteVolume: false,
    source: 'BINANCE_FUTURES_WS',
    ingestedAt: new Date(openTimeMs).toISOString(),
    ...overrides,
  };
}

describe('Binance Authoritative Candle Finality & Reconciliation', () => {
  it('prevents partial incomplete-volume live updates from overwriting a closed complete bar', () => {
    const container = document.createElement('div');
    Object.defineProperty(container, 'clientWidth', { value: 800, configurable: true });
    Object.defineProperty(container, 'clientHeight', { value: 500, configurable: true });
    document.body.appendChild(container);

    const ctrl = new CandlestickChartController({ container });
    const t0 = 1_795_881_600_000;
    const t1 = t0 + 1_800_000;
    ctrl.setCandles([makeBar(t0), makeBar(t1, { isComplete: false, volume: 2.33 })]);

    const downgraded = ctrl.updateCandle(
      makeBar(t0, {
        open: 59428.8,
        high: 59428.8,
        low: 59421.8,
        close: 59421.8,
        volume: 3.91,
        isComplete: true,
        hasIncompleteVolume: true,
      }),
    );

    expect(downgraded).toBe(false);
    expect(ctrl.getLegendAtTime(Math.floor(t0 / 1000))?.volume).toBeCloseTo(1293.98, 2);

    ctrl.destroy();
    container.remove();
  });

  it('reconciles missed candles seamlessly in HistoricalDataManager without downgrading complete bars', () => {
    const mgr = new HistoricalDataManager();
    const t0 = 1_795_874_400_000;
    const t1 = t0 + 1_800_000;
    const t2 = t0 + 3_600_000;

    // Seed private seriesMap via applyLiveCandle after load-like state
    const internal = mgr as unknown as {
      seriesMap: Map<string, Record<string, unknown>>;
    };
    const key = mgr.makeSeriesKey('BINANCE:FUTURES:BTCUSDT', '30m');
    internal.seriesMap.set(key, {
      key,
      instrumentId: 'BINANCE:FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '30m',
      candles: [makeBar(t0), makeBar(t2, { isComplete: false, volume: 3.91, hasIncompleteVolume: true })],
      gaps: [],
      coverage: null,
      hasMoreBefore: false,
      hasMoreAfter: false,
      liveCandle: null,
      isLoadingMore: false,
      lastError: null,
      lastAccessedAtMs: Date.now(),
    });

    const rec = mgr.reconcileCandles('BINANCE:FUTURES:BTCUSDT', '30m', [
      makeBar(t0),
      makeBar(t1, { volume: 850.5 }),
      makeBar(t2, { volume: 1293.98, isComplete: true, hasIncompleteVolume: false }),
    ]);

    expect(rec.updatedWindow).toBe(true);
    expect(rec.candles?.map((c) => c.openTimeMs)).toEqual([t0, t1, t2]);
    expect(rec.candles?.[2].volume).toBeCloseTo(1293.98, 2);
  });
});
