import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_CHART_SETTINGS } from '../chart-engine/chart-settings';
import { TRADINGVIEW_LIGHT_THEME } from '../chart-engine/CandlestickChartController';
import { buildChartSeriesForType } from '../chart-engine/chart-type-switcher';
import {
  CandlestickSeries,
  CrosshairMode,
  PriceScaleMode,
  PriceScaleModel,
  computeCandleGeometryPx,
  createChart,
  type UTCTimestamp,
} from '../tv-engine';
import type { CanonicalCandle } from '../types/market';

describe('Native tv-engine Candle Wick Rendering & Slim Parity Geometry', () => {
  it('computes razor-sharp 1px hairline wicks and parity-matched slim candle bodies across zoom & DPR levels', () => {
    // 1x DPI: razor-sharp 1px hairline wicks with odd-parity body width for exact centering
    for (const spacing of [3, 5.5, 10, 20, 40]) {
      const { bodyWidthPx, wickWidthPx } = computeCandleGeometryPx(spacing, 1);
      expect(wickWidthPx).toBe(1);
      expect(bodyWidthPx).toBeGreaterThanOrEqual(1);
      expect(bodyWidthPx % 2).toBe(1);
    }

    // 2x Retina DPI: 2 device px hairline wick, even parity body width for exact centering
    for (const spacing of [5.5, 10, 20, 40]) {
      const { bodyWidthPx, wickWidthPx } = computeCandleGeometryPx(spacing, 2);
      expect(wickWidthPx).toBe(2);
      expect(bodyWidthPx % 2).toBe(0);
    }

    // 1.5x Windows HiDPI scaling: crisp 2 device px wick (not sub-1px 0.67 CSS px hairline) & even parity body
    for (const spacing of [6, 10, 20]) {
      const { bodyWidthPx, wickWidthPx } = computeCandleGeometryPx(spacing, 1.5);
      expect(wickWidthPx).toBe(2);
      expect(bodyWidthPx % 2).toBe(0);
    }

    // Sub-1x zoom never collapses wick width to 0
    expect(computeCandleGeometryPx(4, 0.8).wickWidthPx).toBe(1);
  });

  it('renders centered hairline wicks and slim bodies directly on the native Canvas2D engine', () => {
    const container = document.createElement('div');
    Object.defineProperty(container, 'clientWidth', { value: 1200, configurable: true });
    Object.defineProperty(container, 'clientHeight', { value: 600, configurable: true });
    document.body.appendChild(container);

    const fillRectCalls: Array<{ x: number; y: number; w: number; h: number; fillStyle: string }> = [];
    const origGetCtx = HTMLCanvasElement.prototype.getContext;
    const mockCtx = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      fillRect: vi.fn((x: number, y: number, w: number, h: number) => {
        fillRectCalls.push({ x, y, w, h, fillStyle: mockCtx.fillStyle });
      }),
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      stroke: vi.fn(),
      fill: vi.fn(),
      fillText: vi.fn(),
      setLineDash: vi.fn(),
      measureText: vi.fn(() => ({ width: 42 })),
      createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
      drawImage: vi.fn(),
    };
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      value: () => mockCtx,
      writable: true,
      configurable: true,
    });

    try {
      const chart = createChart(container, { width: 1200, height: 600 });
      const series = chart.addSeries(CandlestickSeries, {
        upColor: '#089981',
        downColor: '#F23645',
        borderVisible: false,
        wickVisible: true,
        wickUpColor: '#089981',
        wickDownColor: '#F23645',
      });
      series.setData([
        {
          time: 1700000000 as UTCTimestamp,
          open: 59210,
          high: 59377,
          low: 58972.3,
          close: 59017,
        },
      ]);
      chart.timeScale().applyOptions({ barSpacing: 40 });
      fillRectCalls.length = 0;
      chart.resize(1200, 600, true);

      const mainCanvas = container.querySelector('canvas');
      expect(mainCanvas).not.toBeNull();
      // Native 1:1 physical DPR matches TradingView (zero bilinear downscaling blur on 1x displays)
      expect(mainCanvas!.width).toBe(1200);
      expect(mainCanvas!.height).toBe(600);

      const redRects = fillRectCalls.filter((r) => r.fillStyle === '#F23645');
      // At 1x native DPR: upper/lower wick = 1 dev px, body = odd dev px > 1 for exact centering
      const wicks = redRects.filter((r) => r.w === 1 && r.h > 0);
      const bodies = redRects.filter((r) => r.w > 1 && r.w < 40);
      expect(wicks.length).toBeGreaterThanOrEqual(2);
      expect(bodies.length).toBeGreaterThanOrEqual(1);
      const body = bodies[0];
      expect(body.w % 2).toBe(1);
      // Verify exact horizontal centering of wick inside body
      expect(wicks[0].x - body.x).toBe(body.x + body.w - (wicks[0].x + wicks[0].w));
      chart.remove();
    } finally {
      Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
        value: origGetCtx,
        writable: true,
        configurable: true,
      });
      container.remove();
    }
  });

  it('keeps candlestick wicks vivid and footprint wicks transparent in series builder', () => {
    const candles: CanonicalCandle[] = [
      {
        symbol: 'BINANCE:BTCUSDT',
        timeframe: '4h',
        openTimeMs: 1700000000000,
        open: 59210,
        high: 59377,
        low: 58972.3,
        close: 59017,
        volume: 4293,
        isComplete: false,
        source: 'test',
        ingestedAt: new Date(1700000000000).toISOString(),
      },
    ];

    const candleSeries = buildChartSeriesForType({
      candles,
      chartType: 'candlestick',
      settings: { ...DEFAULT_CHART_SETTINGS, colorBarsBasedOnPreviousClose: true },
    });
    expect(candleSeries.candleData[0].wickColor).toBe('#F23645');

    const fpSeries = buildChartSeriesForType({
      candles,
      chartType: 'footprint',
      settings: DEFAULT_CHART_SETTINGS,
    });
    expect(fpSeries.candleData[0].wickColor).toBe('rgba(0, 0, 0, 0)');
  });

  it('uses sleek TradingView candle proportions (airy ~64–68% body/gap ratio, 1px hairline wick, 15%/13% margins) and comma-grouped axis prices', () => {
    const geom = computeCandleGeometryPx(6, 2);
    expect(geom.wickWidthPx).toBe(2); // 1.0 CSS px @ 2x DPR
    expect(geom.bodyWidthPx).toBe(8); // 4.0 CSS px = 66.7% of 6px slot, 2.0 CSS px clean breathing gap
    const geom9 = computeCandleGeometryPx(9, 1);
    expect(geom9.bodyWidthPx).toBe(5); // 5px body + 4px gap @ 9px pitch (zero brick crowding)
    expect(DEFAULT_CHART_SETTINGS.scaleMarginTop).toBe(0.15);
    expect(DEFAULT_CHART_SETTINGS.scaleMarginBottom).toBe(0.13);

    const ps = new PriceScaleModel('right', {}, () => {});
    ps.setPriceFormat({ type: 'price', precision: 2, minMove: 0.01 });
    expect(ps.formatPrice(50000)).toBe('50,000.00');
    expect(ps.formatPrice(49872.38)).toBe('49,872.38');
    expect(ps.formatPrice(-12345.5)).toBe('-12,345.50');
    expect(ps.formatPrice(84.5)).toBe('84.50');
    ps.setPriceFormat({ type: 'price', precision: 5, minMove: 0.00001 });
    expect(ps.formatPrice(1.0842)).toBe('1.08420');
  });

  it('uses dirty-rect partial blits for live ticks and renders unified price + countdown natively on Canvas', () => {
    const container = document.createElement('div');
    Object.defineProperty(container, 'clientWidth', { value: 1200, configurable: true });
    Object.defineProperty(container, 'clientHeight', { value: 600, configurable: true });
    document.body.appendChild(container);

    const fillTextCalls: string[] = [];
    const drawImageArgCounts: number[] = [];
    const origGetCtx = HTMLCanvasElement.prototype.getContext;
    const origRaf = window.requestAnimationFrame;
    // Run RAF synchronously so stats and canvas calls update deterministically in unit tests
    window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      cb(16);
      return 1;
    }) as typeof window.requestAnimationFrame;

    const makeMockCtx = () => ({
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      globalAlpha: 1,
      imageSmoothingEnabled: true,
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      fillRect: vi.fn(),
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      closePath: vi.fn(),
      stroke: vi.fn(),
      fill: vi.fn(),
      fillText: vi.fn((txt: string) => {
        fillTextCalls.push(String(txt));
      }),
      setLineDash: vi.fn(),
      measureText: vi.fn((txt: string) => ({ width: String(txt).length * 7 })),
      createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
      drawImage: vi.fn((...args: unknown[]) => {
        drawImageArgCounts.push(args.length);
      }),
    });
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      value: () => makeMockCtx(),
      writable: true,
      configurable: true,
    });

    try {
      const chart = createChart(container, { width: 1200, height: 600 });
      const series = chart.addSeries(CandlestickSeries, {
        priceLineVisible: true,
        lastValueVisible: true,
      });
      series.setData([
        { time: 1700000000 as UTCTimestamp, open: 49500, high: 50200, low: 49200, close: 49800 },
        { time: 1700000900 as UTCTimestamp, open: 49800, high: 50000, low: 49600, close: 49900 },
      ]);
      const baseAfterInit = chart.getRenderStats!().baseRedrawCount;
      fillTextCalls.length = 0;
      drawImageArgCounts.length = 0;

      // 1. Live tail tick within existing range -> MUST use dirty-rect 9-arg blit, 0 base redraws!
      series.update({ time: 1700000900 as UTCTimestamp, open: 49800, high: 50000, low: 49600, close: 49920 });
      const afterTickStats = chart.getRenderStats!();
      expect(afterTickStats.baseRedrawCount).toBe(baseAfterInit);
      expect(afterTickStats.dirtyRectBlitCount).toBeGreaterThanOrEqual(1);
      expect(afterTickStats.lastDirtyAreaRatio!).toBeLessThan(0.35);
      expect(drawImageArgCounts).toContain(9);

      // 2. Native Canvas unified countdown pill update -> draws '08:42' directly on Canvas via dirty-rect blit!
      series.applyOptions({ lastValueSubText: '08:42' });
      const afterSubStats = chart.getRenderStats!();
      expect(afterSubStats.baseRedrawCount).toBe(baseAfterInit);
      expect(afterSubStats.dirtyRectBlitCount).toBeGreaterThanOrEqual(2);
      expect(fillTextCalls).toContain('08:42');

      // 3. Identical countdown tick is a complete zero-repaint no-op
      const mainBeforeNoop = afterSubStats.mainRedrawCount;
      series.applyOptions({ lastValueSubText: '08:42' });
      expect(chart.getRenderStats!().mainRedrawCount).toBe(mainBeforeNoop);

      chart.remove();
    } finally {
      window.requestAnimationFrame = origRaf;
      Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
        value: origGetCtx,
        writable: true,
        configurable: true,
      });
      container.remove();
    }
  });

  it('supports geometric Log price-axis drag, 2D free vertical pan, and OHLC Magnet crosshair snapping', () => {
    // 1. Geometric Log-space scaling & vertical pan
    const logScale = new PriceScaleModel('right', { mode: PriceScaleMode.Logarithmic, autoScale: false }, () => {});
    logScale.setPaneHeight(500);
    logScale.setVisibleRange({ from: 100, to: 10000 }); // geometric midpoint = 1000
    expect(logScale.scaleAroundRange({ from: 100, to: 10000 }, 0.5)).toBe(true);
    const scaled = logScale.getVisibleRange()!;
    // Geometric midpoint sqrt(from * to) stays 1000 (10^2..10^4 scaled by 0.5 -> 10^2.5..10^3.5)
    expect(Math.sqrt(scaled.from * scaled.to)).toBeCloseTo(1000, 4);
    expect(scaled.from).toBeCloseTo(Math.pow(10, 2.5), 2);
    expect(scaled.to).toBeCloseTo(Math.pow(10, 3.5), 2);

    const beforePanRatio = scaled.to / scaled.from;
    expect(logScale.panByPixels(50)).toBe(true);
    const panned = logScale.getVisibleRange()!;
    expect(panned.from).toBeGreaterThan(scaled.from);
    expect(panned.to / panned.from).toBeCloseTo(beforePanRatio, 5);

    // 2. Native OHLC Magnet crosshair & 2D free vertical pan on InsiderviewChart
    const container = document.createElement('div');
    Object.defineProperty(container, 'clientWidth', { value: 1000, configurable: true });
    Object.defineProperty(container, 'clientHeight', { value: 500, configurable: true });
    document.body.appendChild(container);
    const origGetCtx = HTMLCanvasElement.prototype.getContext;
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      value: () => ({
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        globalAlpha: 1,
        font: '',
        textAlign: 'left',
        textBaseline: 'alphabetic',
        fillRect: vi.fn(),
        clearRect: vi.fn(),
        save: vi.fn(),
        restore: vi.fn(),
        beginPath: vi.fn(),
        rect: vi.fn(),
        clip: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        quadraticCurveTo: vi.fn(),
        closePath: vi.fn(),
        stroke: vi.fn(),
        fill: vi.fn(),
        fillText: vi.fn(),
        setLineDash: vi.fn(),
        measureText: vi.fn(() => ({ width: 42 })),
        createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
        drawImage: vi.fn(),
      }),
      writable: true,
      configurable: true,
    });

    try {
      const chart = createChart(container, {
        width: 1000,
        height: 500,
        crosshair: { mode: CrosshairMode.MagnetOHLC },
      });
      const series = chart.addSeries(CandlestickSeries);
      series.setData([
        { time: 1700000000 as UTCTimestamp, open: 49500, high: 50200, low: 49100, close: 49800 },
        { time: 1700000900 as UTCTimestamp, open: 49800, high: 50400, low: 49600, close: 49900 },
      ]);

      // Verify MagnetOHLC snaps Y directly onto the nearest OHLC vertex (50400 High!)
      const barX = chart.timeScale().timeToCoordinate(1700000900 as UTCTimestamp)!;
      const highY = series.priceToCoordinate(50400)!;
      let snappedPointY: number | null = null;
      chart.subscribeCrosshairMove((p) => {
        snappedPointY = p.point?.y ?? null;
      });
      const rootEl = chart.chartElement();
      Object.defineProperty(rootEl, 'getBoundingClientRect', {
        value: () => ({ left: 0, top: 0, width: 1000, height: 500, right: 1000, bottom: 500 }),
      });
      // Hover 5px away from the 50400 high -> MagnetOHLC must snap right onto highY!
      rootEl.dispatchEvent(new MouseEvent('mousemove', { clientX: barX, clientY: highY + 5, bubbles: true }));
      expect(snappedPointY).not.toBeNull();
      expect(Math.abs(snappedPointY! - highY)).toBeLessThan(0.5);

      // Verify 2D Free Vertical Pan when autoScale is disabled
      const rScale = chart.priceScale('right');
      rScale.setAutoScale(false);
      const rangeBefore = rScale.getVisibleRange()!;
      rootEl.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 300, clientY: 200, bubbles: true }));
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 300, clientY: 260, bubbles: true }));
      window.dispatchEvent(new MouseEvent('mouseup', { clientX: 300, clientY: 260, bubbles: true }));
      const rangeAfter = rScale.getVisibleRange()!;
      expect(rangeAfter.from).toBeGreaterThan(rangeBefore.from);
      expect(rangeAfter.to).toBeGreaterThan(rangeBefore.to);

      chart.remove();
    } finally {
      Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
        value: origGetCtx,
        writable: true,
        configurable: true,
      });
      container.remove();
    }
  });

  it('locks canvas backing store 1:1 to physical display pixels at 125% fractional DPI and matches TradingView pure Light colors', () => {
    // 1. TradingView exact pure light-theme colors (uniform body/border/wick with zero dark muddy edges)
    expect(TRADINGVIEW_LIGHT_THEME.bullishColor).toBe('#089981');
    expect(TRADINGVIEW_LIGHT_THEME.bullishBorderColor).toBe('#089981');
    expect(TRADINGVIEW_LIGHT_THEME.bullishWickColor).toBe('#089981');
    expect(TRADINGVIEW_LIGHT_THEME.bearishColor).toBe('#F23645');
    expect(TRADINGVIEW_LIGHT_THEME.bearishBorderColor).toBe('#F23645');
    expect(TRADINGVIEW_LIGHT_THEME.bearishWickColor).toBe('#F23645');

    // 2. Fractional 125% Windows DPI (1441 CSS px -> 1801.25 dev px -> 1801 backing px -> exact 1440.8px CSS lock!)
    const origDpr = window.devicePixelRatio;
    const origGetCtx = HTMLCanvasElement.prototype.getContext;
    const container = document.createElement('div');
    document.body.appendChild(container);
    Object.defineProperty(window, 'devicePixelRatio', { value: 1.25, configurable: true });
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      value: () => null,
      writable: true,
      configurable: true,
    });

    try {
      const chart = createChart(container, { width: 1441, height: 717 });
      const canvas = container.querySelector('canvas');
      expect(canvas).not.toBeNull();
      expect(canvas!.width).toBe(1801);
      expect(canvas!.height).toBe(896);
      // CSS width * dpr must equal canvas.width with zero sub-pixel stretch
      expect(parseFloat(canvas!.style.width) * 1.25).toBeCloseTo(canvas!.width, 5);
      expect(parseFloat(canvas!.style.height) * 1.25).toBeCloseTo(canvas!.height, 5);
      chart.remove();
    } finally {
      Object.defineProperty(window, 'devicePixelRatio', { value: origDpr, configurable: true });
      Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
        value: origGetCtx,
        writable: true,
        configurable: true,
      });
      container.remove();
    }
  });
});
