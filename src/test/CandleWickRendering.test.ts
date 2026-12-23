import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_CHART_SETTINGS } from '../chart-engine/chart-settings';
import { buildChartSeriesForType } from '../chart-engine/chart-type-switcher';
import {
  CandlestickSeries,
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

  it('uses TradingView default candle proportions (body/spacing ratio, 1px hairline wick, and 12%/10% margins)', () => {
    const geom = computeCandleGeometryPx(6, 2);
    expect(geom.wickWidthPx).toBe(2); // 1.0 CSS px @ 2x DPR
    expect(geom.bodyWidthPx).toBe(10); // 5.0 CSS px = 83.3% of 6px slot (TradingView exact), 1.0 CSS px clean gap
    expect(DEFAULT_CHART_SETTINGS.scaleMarginTop).toBe(0.12);
    expect(DEFAULT_CHART_SETTINGS.scaleMarginBottom).toBe(0.10);
  });
});
