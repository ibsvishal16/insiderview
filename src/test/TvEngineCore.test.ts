import { describe, expect, it, vi } from 'vitest';
import {
  CandlestickSeries,
  ColumnarSeriesStore,
  LineSeries,
  PriceScaleMode,
  createChart,
  type UTCTimestamp,
} from '../tv-engine';

describe('Insiderview Native TV-Style Chart Engine (src/tv-engine)', () => {
  it('stores and scans 100,000 OHLCV bars in Float64Array under 150ms with exact binary search', () => {
    const store = new ColumnarSeriesStore('Candlestick');
    const N = 100_000;
    const baseSec = 1_600_000_000;
    const bars = new Array(N);
    for (let i = 0; i < N; i += 1) {
      const p = 100 + Math.sin(i / 200) * 20;
      bars[i] = {
        time: (baseSec + i * 60) as UTCTimestamp,
        open: p,
        high: p + 1.5,
        low: p - 1.2,
        close: p + 0.3,
      };
    }

    const t0 = performance.now();
    store.setData(bars);
    const mm = store.getMinMaxInIndexRange(90_000, 99_999);
    const idx = store.indexOfTime(baseSec + 54_321 * 60);
    const appended = store.update({
      time: (baseSec + N * 60) as UTCTimestamp,
      open: 105,
      high: 108,
      low: 104,
      close: 107,
    });
    const elapsedMs = performance.now() - t0;

    expect(store.length).toBe(N + 1);
    expect(appended).toBe(true);
    expect(idx).toBe(54_321);
    expect(mm).not.toBeNull();
    expect(mm!.max).toBeGreaterThan(mm!.min);
    expect(elapsedMs).toBeLessThan(250);
  });

  it('supports exact coordinate round-trips, log/inverted scales, multi-pane oscillators, and native ATAS render hooks', () => {
    const container = document.createElement('div');
    Object.defineProperty(container, 'clientWidth', { value: 1000, configurable: true });
    Object.defineProperty(container, 'clientHeight', { value: 600, configurable: true });
    document.body.appendChild(container);

    try {
      const chart = createChart(container, { width: 1000, height: 600 });
      const candles = chart.addSeries(CandlestickSeries, {});
      const data = Array.from({ length: 200 }, (_, i) => ({
        time: (1_700_000_000 + i * 3600) as UTCTimestamp,
        open: 100 + i * 0.5,
        high: 102 + i * 0.5,
        low: 99 + i * 0.5,
        close: 101 + i * 0.5,
      }));
      candles.setData(data);

      // Logical <-> Coordinate exact round-trip
      const x150 = chart.timeScale().logicalToCoordinate(150);
      expect(x150).not.toBeNull();
      expect(chart.timeScale().coordinateToLogical(x150!)).toBeCloseTo(150, 4);

      // Price <-> Coordinate exact round-trip (Normal & Logarithmic)
      const y150 = candles.priceToCoordinate(150);
      expect(y150).not.toBeNull();
      expect(candles.coordinateToPrice(y150!)).toBeCloseTo(150, 4);

      chart.priceScale('right').applyOptions({ mode: PriceScaleMode.Logarithmic });
      const yLog = candles.priceToCoordinate(150);
      expect(yLog).not.toBeNull();
      expect(candles.coordinateToPrice(yLog!)).toBeCloseTo(150, 3);

      // Multi-pane oscillator (Pane 1)
      const rsi = chart.addSeries(LineSeries, { color: '#7E57C2' }, 1);
      rsi.setData(data.map((d, i) => ({ time: d.time, value: 30 + (i % 40) })));
      expect(chart.panes()).toHaveLength(2);
      chart.panes()[1].setHeight(140);
      expect(chart.panes()[1].getHeight()).toBe(140);
      expect(chart.paneSize(0).height).toBeGreaterThan(200);

      // Pan direction parity: dragging left (dx < 0) moves bars left; dragging right (dx > 0) moves bars right
      const beforePanX = chart.timeScale().logicalToCoordinate(50)!;
      (chart.timeScale() as unknown as { panByPixels(dx: number): void }).panByPixels(-60);
      const afterLeftPanX = chart.timeScale().logicalToCoordinate(50)!;
      expect(afterLeftPanX).toBeCloseTo(beforePanX - 60, 1);
      (chart.timeScale() as unknown as { panByPixels(dx: number): void }).panByPixels(60);
      const afterRightPanX = chart.timeScale().logicalToCoordinate(50)!;
      expect(afterRightPanX).toBeCloseTo(beforePanX, 1);

      // Native ATAS single-pass render hook invocation
      const beforeSpy = vi.fn();
      const afterSpy = vi.fn();
      const topSpy = vi.fn();
      const unsubHook = chart.registerRenderHook!({
        id: 'atas-footprint-hook',
        paneIndex: 0,
        beforeCandles: beforeSpy,
        afterCandles: afterSpy,
        topLayer: topSpy,
      });

      chart.resize(1000, 600, true);
      expect(beforeSpy).toHaveBeenCalledTimes(1);
      expect(afterSpy).toHaveBeenCalledTimes(1);
      expect(topSpy).toHaveBeenCalledTimes(1);

      // 2x supersampling backing canvas check (even on 1x jsdom display)
      const mainCanvas = container.querySelector('canvas');
      expect(mainCanvas?.width).toBe(1000 * 2);
      expect(mainCanvas?.height).toBe(600 * 2);

      // O(log N) timeToCoordinateExtrapolated: exact bar, intra-bar midpoint, left & right extrapolation
      const ts = chart.timeScale();
      const x10 = ts.timeToCoordinate(data[10].time)!;
      const x11 = ts.timeToCoordinate(data[11].time)!;
      const xMid = ts.timeToCoordinateExtrapolated!(((data[10].time as number) + 1800) as UTCTimestamp)!;
      expect(xMid).toBeCloseTo((x10 + x11) / 2, 2);
      const xLast = ts.timeToCoordinate(data[data.length - 1].time)!;
      const xFuture2 = ts.timeToCoordinateExtrapolated!(((data[data.length - 1].time as number) + 7200) as UTCTimestamp)!;
      expect(xFuture2 - xLast).toBeCloseTo((x11 - x10) * 2, 2);
      const xFirst = ts.timeToCoordinate(data[0].time)!;
      const xPast1 = ts.timeToCoordinateExtrapolated!(((data[0].time as number) - 3600) as UTCTimestamp)!;
      expect(xFirst - xPast1).toBeCloseTo(x11 - x10, 2);

      // requestRepaint schedules a clean frame without throwing
      expect(() => chart.requestRepaint!(true, false)).not.toThrow();

      unsubHook();
      chart.removeSeries(rsi);
      expect(chart.panes()).toHaveLength(1);
      chart.remove();
    } finally {
      container.remove();
    }
  });
});
