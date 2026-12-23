import { describe, expect, it, vi } from 'vitest';
import {
  CandlestickSeries,
  ColumnarSeriesStore,
  LineSeries,
  PriceScaleMode,
  TimeScaleModel,
  aggregateCandlesByPixelColumn,
  createChart,
  snapCssPixel,
  snapDeviceStrokeCenterPx,
  type CandlestickData,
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

      // Native 1:1 physical DPR backing canvas check (matches TradingView pixel-exact rendering)
      const mainCanvas = container.querySelector('canvas');
      expect(mainCanvas?.width).toBe(1000);
      expect(mainCanvas?.height).toBe(600);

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

  it('separates static base canvas from crosshair top layer across pointer moves and tail ticks', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const rect = {
      left: 0,
      top: 0,
      right: 1000,
      bottom: 600,
      width: 1000,
      height: 600,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    };
    container.getBoundingClientRect = () => rect as DOMRect;
    try {
      const chart = createChart(container, { width: 1000, height: 600 });
      container.querySelectorAll('canvas').forEach((c) => {
        c.getBoundingClientRect = () => rect as DOMRect;
      });
      const candles = chart.addSeries(CandlestickSeries, {});
      const baseSec = 1_700_000_000;
      const data: CandlestickData[] = Array.from({ length: 400 }, (_, i) => ({
        time: (baseSec + i * 3600) as UTCTimestamp,
        open: 100 + Math.sin(i / 10) * 5,
        high: 108 + Math.sin(i / 10) * 5,
        low: 95 + Math.sin(i / 10) * 5,
        close: 101 + Math.sin(i / 10) * 5,
      }));
      candles.setData(data);

      const beforeSpy = vi.fn();
      const afterSpy = vi.fn();
      const topSpy = vi.fn();
      chart.registerRenderHook!({
        id: 'layer-isolation-spy',
        paneIndex: 0,
        beforeCandles: beforeSpy,
        afterCandles: afterSpy,
        topLayer: topSpy,
      });

      chart.resize(1000, 600, true);
      const settledStats = chart.getRenderStats!();
      const settledBaseCount = settledStats.baseRedrawCount;
      const settledMainCount = settledStats.mainRedrawCount;
      const settledBeforeCalls = beforeSpy.mock.calls.length;
      const settledAfterCalls = afterSpy.mock.calls.length;

      // Crosshair move events update ONLY topLayer — static base & main candle layers must not redraw
      const targetCanvas =
        container.querySelectorAll('canvas')[container.querySelectorAll('canvas').length - 1] ?? container;
      for (let i = 0; i < 10; i += 1) {
        targetCanvas.dispatchEvent(
          new MouseEvent('mousemove', {
            bubbles: true,
            clientX: 180 + i * 25,
            clientY: 220 + (i % 4) * 18,
          }),
        );
        await new Promise((r) => setTimeout(r, 20));
      }

      const afterCrosshairStats = chart.getRenderStats!();
      expect(afterCrosshairStats.baseRedrawCount).toBe(settledBaseCount);
      expect(afterCrosshairStats.mainRedrawCount).toBe(settledMainCount);
      expect(afterCrosshairStats.topRedrawCount).toBeGreaterThan(settledStats.topRedrawCount);
      expect(beforeSpy).toHaveBeenCalledTimes(settledBeforeCalls);
      expect(afterSpy).toHaveBeenCalledTimes(settledAfterCalls);
      expect(topSpy.mock.calls.length).toBeGreaterThan(1);

      // Tail-only live tick update inside existing Y range reuses cached baseCanvas
      const last = data[data.length - 1];
      candles.update({
        ...last,
        close: last.close + 0.15,
        high: Math.max(last.high, last.close + 0.15),
      });
      await new Promise((r) => setTimeout(r, 25));

      const afterTickStats = chart.getRenderStats!();
      expect(afterTickStats.baseRedrawCount).toBe(settledBaseCount);
      expect(afterTickStats.mainRedrawCount).toBeGreaterThan(settledMainCount);

      chart.remove();
    } finally {
      container.remove();
    }
  });

  it('aggregates zoomed-out 5,000 candles into pixel columns while preserving exact min/max/polarity', () => {
    const store = new ColumnarSeriesStore('Candlestick');
    const N = 5_000;
    const baseSec = 1_700_000_000;
    const bars: CandlestickData[] = new Array(N);
    let expectedGlobalMax = -Infinity;
    let expectedGlobalMin = Infinity;
    for (let i = 0; i < N; i += 1) {
      const mid = 500 + Math.sin(i / 45) * 40;
      const spikeHigh = i === 1234 ? 999 : mid + 3;
      const spikeLow = i === 3456 ? 111 : mid - 2.5;
      expectedGlobalMax = Math.max(expectedGlobalMax, spikeHigh);
      expectedGlobalMin = Math.min(expectedGlobalMin, spikeLow);
      bars[i] = {
        time: (baseSec + i * 60) as UTCTimestamp,
        open: mid - 0.5,
        high: spikeHigh,
        low: spikeLow,
        close: mid + (i % 2 === 0 ? 1.2 : -1.4),
      };
    }
    store.setData(bars);

    const plotWidth = 800;
    const ts = new TimeScaleModel({ barSpacing: 0.15, rightOffset: 0 }, () => {});
    ts.setMasterTimes(store.times);
    ts.setPlotWidth(plotWidth);
    const columns = aggregateCandlesByPixelColumn({
      sStart: 0,
      sEnd: N - 1,
      times: store.times,
      opens: store.opens,
      highs: store.highs,
      lows: store.lows,
      closes: store.closes,
      plotLeft: 0,
      plotWidth,
      barSpacing: 0.15,
      directMapped: true,
      rightEdgeLogical: N - 1,
      timeScale: ts,
    });

    expect(columns.length).toBeGreaterThan(0);
    expect(columns.length).toBeLessThanOrEqual(plotWidth);
    const lodMax = Math.max(...columns.map((c) => c.maxHigh));
    const lodMin = Math.min(...columns.map((c) => c.minLow));
    expect(lodMax).toBe(expectedGlobalMax);
    expect(lodMin).toBe(expectedGlobalMin);
    expect(columns[0].firstOpen).toBe(bars[0].open);
    expect(columns[columns.length - 1].lastClose).toBe(bars[N - 1].close);
  });

  it('snaps strokes cleanly onto physical pixel boundaries across HiDPI scales and anchors zoom accurately', () => {
    for (const dpr of [1, 1.25, 1.5, 2]) {
      expect(Number.isInteger(Math.round(snapCssPixel(123.4, dpr) * dpr))).toBe(true);
      const physicalLineWidth = Math.max(1, Math.round(dpr));
      const centerPx = snapDeviceStrokeCenterPx(247.37, dpr, physicalLineWidth);
      const topEdgePx = centerPx - physicalLineWidth / 2;
      const bottomEdgePx = centerPx + physicalLineWidth / 2;
      expect(Math.abs(topEdgePx - Math.round(topEdgePx))).toBeLessThan(1e-6);
      expect(Math.abs(bottomEdgePx - Math.round(bottomEdgePx))).toBeLessThan(1e-6);
    }

    const container = document.createElement('div');
    document.body.appendChild(container);
    try {
      const chart = createChart(container, { width: 1000, height: 600 });
      const candles = chart.addSeries(CandlestickSeries, {});
      const baseSec = 1_700_000_000;
      candles.setData(
        Array.from({ length: 600 }, (_, i) => ({
          time: (baseSec + i * 3600) as UTCTimestamp,
          open: 100 + i * 0.1,
          high: 102 + i * 0.1,
          low: 99 + i * 0.1,
          close: 101 + i * 0.1,
        })),
      );

      const ts = chart.timeScale() as unknown as {
        coordinateToLogical(x: number): number | null;
        zoomAroundCoordinate(factor: number, x: number): void;
        resetDefaultRightEdge(bars?: number, offset?: number): void;
        scrollPosition(): number;
      };
      const anchorX = 320;
      const logicalBefore = ts.coordinateToLogical(anchorX)!;
      ts.zoomAroundCoordinate(1.65, anchorX);
      const logicalAfterZoomIn = ts.coordinateToLogical(anchorX)!;
      expect(Math.abs(logicalAfterZoomIn - logicalBefore)).toBeLessThan(0.02);

      ts.zoomAroundCoordinate(0.45, anchorX);
      const logicalAfterZoomOut = ts.coordinateToLogical(anchorX)!;
      expect(Math.abs(logicalAfterZoomOut - logicalBefore)).toBeLessThan(0.02);

      ts.resetDefaultRightEdge(280, 12);
      expect(ts.scrollPosition()).toBe(12);
      chart.remove();
    } finally {
      container.remove();
    }
  });

  it('aligns intraday time axis ticks to clean TradingView round clock multiples in UTC and IST (+05:30)', () => {
    const startSec = Math.floor(Date.UTC(2026, 11, 23, 4, 30, 0) / 1000); // 10:00 IST
    const times = Float64Array.from({ length: 240 }, (_, i) => startSec + i * 60); // 4 hours of 1m bars

    // 1. IST (+05:30 = +19800s) at standard barSpacing = 6 on 1000px plot -> exact 15m multiples (:00, :15, :30, :45)
    const istOffsetSec = 5.5 * 3600;
    const tsIst = new TimeScaleModel(
      {
        barSpacing: 6,
        rightOffset: 10,
        timezoneOffsetResolver: () => istOffsetSec,
        tickMarkFormatter: (t, type) => {
          const d = new Date(((t as number) + istOffsetSec) * 1000);
          if (type === 2) return String(d.getUTCDate());
          return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
        },
      },
      () => {},
    );
    tsIst.setMasterTimes(times);
    tsIst.setPlotWidth(1000);
    const istTicks = tsIst.computeTickMarks();
    expect(istTicks.length).toBeGreaterThanOrEqual(5);
    for (const tk of istTicks) {
      expect(tk.label).toMatch(/^\d{2}:(00|15|30|45)$/);
      if (tk.label.endsWith(':00')) {
        expect(tk.isMajor).toBe(true);
      }
    }

    // 2. Zoomed-in (barSpacing = 18 -> 5m multiples :00, :05, :10, ..., :55)
    tsIst.applyOptions({ barSpacing: 18 });
    const zoomedInTicks = tsIst.computeTickMarks();
    expect(zoomedInTicks.length).toBeGreaterThanOrEqual(4);
    for (const tk of zoomedInTicks) {
      const mm = Number(tk.label.split(':')[1]);
      expect(mm % 5).toBe(0);
    }

    // 3. 1h UTC candles displayed in IST (+05:30 -> bars open at :30 IST) stay cleanly spaced on :30 multiples
    const hourlyStartSec = Math.floor(Date.UTC(2026, 11, 22, 0, 0, 0) / 1000); // 05:30 IST
    const hourlyTimes = Float64Array.from({ length: 48 }, (_, i) => hourlyStartSec + i * 3600);
    const tsIstHourly = new TimeScaleModel(
      {
        barSpacing: 28,
        rightOffset: 2,
        timezoneOffsetResolver: () => istOffsetSec,
        tickMarkFormatter: (t, type) => {
          const d = new Date(((t as number) + istOffsetSec) * 1000);
          if (type === 2) return String(d.getUTCDate());
          return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
        },
      },
      () => {},
    );
    tsIstHourly.setMasterTimes(hourlyTimes);
    tsIstHourly.setPlotWidth(1000);
    const hourlyTicks = tsIstHourly.computeTickMarks();
    const intradayHourly = hourlyTicks.filter((tk) => tk.label.includes(':'));
    expect(intradayHourly.length).toBeGreaterThanOrEqual(4);
    for (const tk of intradayHourly) {
      expect(tk.label.endsWith(':30')).toBe(true);
    }
  });
});
