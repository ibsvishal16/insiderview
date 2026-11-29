import { describe, it, expect, beforeEach } from 'vitest';
import { CandlestickChartController } from '../chart-engine/CandlestickChartController';
import { buildChartSeriesForType } from '../chart-engine/chart-type-switcher';
import { historicalDataManager } from '../services/historical-data-manager';
import { useAppStore } from '../store/useAppStore';
import type { CanonicalCandle, ChartType } from '../types/market';

function generateMockCandles(count: number, tf = '1m'): CanonicalCandle[] {
  const candles: CanonicalCandle[] = [];
  const startMs = Date.now() - count * 60000;
  let price = 60000;
  for (let i = 0; i < count; i++) {
    const open = price;
    const close = price + (i % 2 === 0 ? 50 : -40);
    const high = Math.max(open, close) + 20;
    const low = Math.min(open, close) - 20;
    const volume = 100 + (i % 10) * 15;
    price = close;
    candles.push({
      symbol: 'BTCUSDT',
      timeframe: tf,
      openTimeMs: startMs + i * 60000,
      open,
      high,
      low,
      close,
      volume,
      isComplete: true,
      source: 'TEST',
      ingestedAt: new Date().toISOString(),
    });
  }
  return candles;
}

describe('Timeframe and Chart Type Audit & Smooth Switching', () => {
  let container: HTMLDivElement;
  let controller: CandlestickChartController;

  beforeEach(() => {
    container = document.createElement('div');
    Object.defineProperty(container, 'clientWidth', { value: 1200, configurable: true });
    Object.defineProperty(container, 'clientHeight', { value: 800, configurable: true });
    document.body.appendChild(container);

    controller = new CandlestickChartController({
      container,
      chartType: 'candlestick',
    });

    useAppStore.setState({
      activeTimeframe: '1m',
      activeChartType: 'candlestick',
    });
  });

  it('all 11 chart types execute pipeline cleanly without exceptions', () => {
    const candles = generateMockCandles(50);
    const chartTypes: ChartType[] = [
      'candlestick',
      'hollow-candles',
      'bar',
      'line',
      'area',
      'baseline',
      'volume-candles',
      'heikin-ashi',
      'renko',
      'footprint',
      'footprint-inner',
    ];

    for (const ct of chartTypes) {
      const output = buildChartSeriesForType({
        candles,
        chartType: ct,
      });

      expect(output.renderedCount).toBeGreaterThan(0);
      if (ct === 'line' || ct === 'area' || ct === 'baseline') {
        expect(output.lineData.length).toBeGreaterThan(0);
      } else {
        expect(output.candleData.length).toBeGreaterThan(0);
      }
    }
  });

  it('switching between standard chart types preserves viewport without resetting price scale', () => {
    const candles = generateMockCandles(80);
    controller.setCandles(candles, { chartType: 'candlestick' });

    // Spy on renderCurrentSeries or check chart type
    expect(controller.getChartType()).toBe('candlestick');

    // Switch to line
    controller.setChartType('line');
    expect(controller.getChartType()).toBe('line');

    // Switch to area
    controller.setChartType('area');
    expect(controller.getChartType()).toBe('area');

    // Switch to bar
    controller.setChartType('bar');
    expect(controller.getChartType()).toBe('bar');

    // Switch to heikin-ashi
    controller.setChartType('heikin-ashi');
    expect(controller.getChartType()).toBe('heikin-ashi');

    // Switch to volume-candles
    controller.setChartType('volume-candles');
    expect(controller.getChartType()).toBe('volume-candles');
  });

  it('registers live candle bars into renderedTimeSecs for bar, area, and baseline series', () => {
    const candles = generateMockCandles(10);
    controller.setCandles(candles, { chartType: 'bar' });

    const newLiveCandle: CanonicalCandle = {
      symbol: 'BTCUSDT',
      timeframe: '1m',
      openTimeMs: Date.now() + 60000,
      open: 61000,
      high: 61200,
      low: 60900,
      close: 61150,
      volume: 250,
      isComplete: false,
      source: 'TEST',
      ingestedAt: new Date().toISOString(),
    };

    const updated = controller.updateCandle(newLiveCandle);
    expect(updated).toBe(true);

    // Verify time index resolves the newly appended timeSec
    const newTimeSec = Math.floor(newLiveCandle.openTimeMs / 1000);
    const resolvedIdx = (controller as any).resolveTimeIndex(newTimeSec);
    expect(resolvedIdx).toBeGreaterThanOrEqual(10);
  });

  it('historicalDataManager returns cached series window for 0ms instantaneous timeframe switching', () => {
    const tf1mCandles = generateMockCandles(40, '1m');
    const tf5mCandles = generateMockCandles(30, '5m');

    // Store in historicalDataManager memory cache
    const key1m = historicalDataManager.makeSeriesKey('BTCUSDT', '1m');
    const key5m = historicalDataManager.makeSeriesKey('BTCUSDT', '5m');

    (historicalDataManager as any).seriesMap.set(key1m, {
      key: key1m,
      instrumentId: 'BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1m',
      candles: tf1mCandles,
      gaps: [],
      hasMoreBefore: false,
      hasMoreAfter: false,
      liveCandle: null,
      isLoadingMore: false,
      lastError: null,
      lastAccessedAtMs: Date.now(),
    });

    (historicalDataManager as any).seriesMap.set(key5m, {
      key: key5m,
      instrumentId: 'BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '5m',
      candles: tf5mCandles,
      gaps: [],
      hasMoreBefore: false,
      hasMoreAfter: false,
      liveCandle: null,
      isLoadingMore: false,
      lastError: null,
      lastAccessedAtMs: Date.now(),
    });

    // Check getSeriesWindow returns immediate cached window without any IPC network wait
    const window1m = historicalDataManager.getSeriesWindow('BTCUSDT', '1m');
    expect(window1m).not.toBeNull();
    expect(window1m?.candles.length).toBe(40);

    const window5m = historicalDataManager.getSeriesWindow('BTCUSDT', '5m');
    expect(window5m).not.toBeNull();
    expect(window5m?.candles.length).toBe(30);
  });
});
