import { describe, it, expect, beforeEach, vi } from 'vitest';
import { CandlestickChartController } from '../chart-engine';
import { DEFAULT_CHART_SETTINGS } from '../store/useAppStore';
import type { CanonicalCandle } from '../types/market';

const SAMPLE_CANDLES: CanonicalCandle[] = [
  {
    symbol: 'BTCUSDT',
    timeframe: '1h',
    openTimeMs: 1700000000000,
    open: 65000.0,
    high: 66000.0,
    low: 64500.0,
    close: 65500.0,
    volume: 100,
    isComplete: true,
    source: 'TEST_FIXTURE',
    ingestedAt: '2026-11-10T00:00:00.000Z',
  },
  {
    symbol: 'BTCUSDT',
    timeframe: '1h',
    openTimeMs: 1700003600000,
    open: 65500.0,
    high: 67000.0,
    low: 65200.0,
    close: 66800.0,
    volume: 150,
    isComplete: true,
    source: 'TEST_FIXTURE',
    ingestedAt: '2026-11-10T01:00:00.000Z',
  },
  {
    symbol: 'BTCUSDT',
    timeframe: '1h',
    openTimeMs: 1700007200000,
    open: 66800.0,
    high: 68000.0,
    low: 66500.0,
    close: 67500.0,
    volume: 200,
    isComplete: true,
    source: 'TEST_FIXTURE',
    ingestedAt: '2026-11-10T02:00:00.000Z',
  },
];

describe('Price Scale Wheel Vertical Zoom & Price/Time Separation', () => {
  let container: HTMLDivElement;
  let controller: CandlestickChartController;

  beforeEach(() => {
    container = document.createElement('div');
    Object.defineProperty(container, 'clientWidth', { value: 1000, configurable: true });
    Object.defineProperty(container, 'clientHeight', { value: 600, configurable: true });
    container.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      right: 1000,
      bottom: 600,
      width: 1000,
      height: 600,
      x: 0,
      y: 0,
      toJSON: () => {},
    });
    document.body.appendChild(container);

    controller = new CandlestickChartController({
      container,
      pricePrecision: 2,
      pipSize: 0.01,
      settings: { ...DEFAULT_CHART_SETTINGS },
    });
    controller.resize(1000, 600);
    controller.setCandles(SAMPLE_CANDLES);
  });

  it('supports direct zoomPriceByFactor and updates price range vertically without affecting time scale', () => {
    const initialTimeRange = controller.getTimeScaleDiagnostics();

    // Set an initial visible price range
    controller.setVisiblePriceRange(64000, 68000);
    expect(controller.isPriceLocked()).toBe(true);

    const rangeBefore = controller.getVisiblePriceRange();
    expect(rangeBefore).not.toBeNull();
    const spanBefore = rangeBefore!.maxPrice - rangeBefore!.minPrice;
    expect(spanBefore).toBeGreaterThan(3900);

    // Zoom in on price vertically (factor 1.2)
    controller.zoomPriceByFactor(1.2, 300);
    const rangeAfterZoomIn = controller.getVisiblePriceRange()!;
    const spanAfterZoomIn = rangeAfterZoomIn.maxPrice - rangeAfterZoomIn.minPrice;

    // Zooming in shrinks the visible price span (candles become taller)
    expect(spanAfterZoomIn).toBeLessThan(spanBefore);

    // Time scale logical range should be completely unaffected
    const timeRangeAfter = controller.getTimeScaleDiagnostics();
    expect(timeRangeAfter?.from).toBe(initialTimeRange?.from);
    expect(timeRangeAfter?.to).toBe(initialTimeRange?.to);

    // Zoom out on price vertically (factor 1 / 1.2)
    controller.zoomPriceByFactor(1 / 1.2, 300);
    const rangeAfterZoomOut = controller.getVisiblePriceRange()!;
    const spanAfterZoomOut = rangeAfterZoomOut.maxPrice - rangeAfterZoomOut.minPrice;
    expect(spanAfterZoomOut).toBeGreaterThan(spanAfterZoomIn);
  });

  it('zooms vertically when mouse wheel fires over the right Price Scale', () => {
    controller.setVisiblePriceRange(64000, 68000);
    const timeBefore = controller.getTimeScaleDiagnostics();
    const priceBefore = controller.getVisiblePriceRange()!;

    const zoomPriceSpy = vi.spyOn(controller, 'zoomPriceByFactor');
    const zoomHorizSpy = vi.spyOn(controller, 'zoomByFactor');

    const bounds = controller.getPlotAreaBounds();
    // Position on right price scale (x > bounds.left + bounds.width)
    const priceScaleX = bounds.left + bounds.width + 25;

    const wheelEvent = new WheelEvent('wheel', {
      clientX: priceScaleX,
      clientY: 300,
      deltaY: -120, // scroll up -> zoom in
      cancelable: true,
      bubbles: true,
    });

    container.dispatchEvent(wheelEvent);

    // zoomPriceByFactor must be called, and zoomByFactor must NOT be called
    expect(zoomPriceSpy).toHaveBeenCalledTimes(1);
    expect(zoomHorizSpy).not.toHaveBeenCalled();

    // Price range must have zoomed in (smaller span)
    const priceAfter = controller.getVisiblePriceRange()!;
    const spanAfter = priceAfter.maxPrice - priceAfter.minPrice;
    const spanBefore = priceBefore.maxPrice - priceBefore.minPrice;
    expect(spanAfter).toBeLessThan(spanBefore);

    // Time scale must NOT have moved horizontally
    const timeAfter = controller.getTimeScaleDiagnostics();
    expect(timeAfter?.from).toBe(timeBefore?.from);
    expect(timeAfter?.to).toBe(timeBefore?.to);
  });

  it('zooms horizontally when mouse wheel fires over the chart plot area without Ctrl', () => {
    const zoomPriceSpy = vi.spyOn(controller, 'zoomPriceByFactor');
    const zoomHorizSpy = vi.spyOn(controller, 'zoomByFactor');

    const bounds = controller.getPlotAreaBounds();
    // Position inside candlestick plot area
    const chartPlotX = bounds.left + bounds.width * 0.5;

    const wheelEvent = new WheelEvent('wheel', {
      clientX: chartPlotX,
      clientY: 300,
      deltaY: -120, // scroll up -> horizontal zoom in
      cancelable: true,
      bubbles: true,
    });

    container.dispatchEvent(wheelEvent);

    // zoomByFactor must be called, and zoomPriceByFactor must NOT be called
    expect(zoomHorizSpy).toHaveBeenCalledTimes(1);
    expect(zoomPriceSpy).not.toHaveBeenCalled();
  });

  it('zooms price vertically when Ctrl is held while scrolling over the plot area', () => {
    controller.setVisiblePriceRange(64000, 68000);
    const timeBefore = controller.getTimeScaleDiagnostics();
    const priceBefore = controller.getVisiblePriceRange()!;

    const zoomPriceSpy = vi.spyOn(controller, 'zoomPriceByFactor');
    const zoomHorizSpy = vi.spyOn(controller, 'zoomByFactor');

    const bounds = controller.getPlotAreaBounds();
    const chartPlotX = bounds.left + bounds.width * 0.5;

    // Ctrl + Wheel over chart plot
    const wheelEvent = new WheelEvent('wheel', {
      clientX: chartPlotX,
      clientY: 300,
      deltaY: -120,
      ctrlKey: true,
      cancelable: true,
      bubbles: true,
    });

    container.dispatchEvent(wheelEvent);

    // zoomPriceByFactor must be called, and zoomByFactor must NOT be called
    expect(zoomPriceSpy).toHaveBeenCalledTimes(1);
    expect(zoomHorizSpy).not.toHaveBeenCalled();

    // Price must zoom vertically
    const priceAfter = controller.getVisiblePriceRange()!;
    expect(priceAfter.maxPrice - priceAfter.minPrice).toBeLessThan(priceBefore.maxPrice - priceBefore.minPrice);

    // Time scale must not change horizontally
    const timeAfter = controller.getTimeScaleDiagnostics();
    expect(timeAfter?.from).toBe(timeBefore?.from);
    expect(timeAfter?.to).toBe(timeBefore?.to);
  });

  it('resetPriceScale clears price lock and restores autoScale', () => {
    controller.setVisiblePriceRange(64000, 68000);
    expect(controller.isPriceLocked()).toBe(true);

    controller.resetPriceScale();
    expect(controller.isPriceLocked()).toBe(false);
  });

  it('touchpad continuous 2-finger scroll over price scale zooms vertically with bounded smooth sensitivity', () => {
    controller.setVisiblePriceRange(64000, 68000);
    const bounds = controller.getPlotAreaBounds();
    const priceScaleX = bounds.left + bounds.width + 25;

    // Simulate gentle touchpad 2-finger scroll UP (zoom in)
    const initialRange = controller.getVisiblePriceRange()!;
    const initialSpan = initialRange.maxPrice - initialRange.minPrice;

    const touchpadEvent = new WheelEvent('wheel', {
      clientX: priceScaleX,
      clientY: 300,
      deltaY: -8, // small fractional/pixel delta from trackpad
      deltaMode: WheelEvent.DOM_DELTA_PIXEL,
      cancelable: true,
      bubbles: true,
    });
    container.dispatchEvent(touchpadEvent);
    const afterZoomIn = controller.getVisiblePriceRange()!;
    const spanAfterZoomIn = afterZoomIn.maxPrice - afterZoomIn.minPrice;
    expect(spanAfterZoomIn).toBeLessThan(initialSpan);
    // Smooth and gentle (not jumping wildly in a single tick)
    expect(spanAfterZoomIn / initialSpan).toBeGreaterThan(0.95);
  });

  it('repeated aggressive touchpad zoom out over price scale never goes negative and never spirals out of bounds', () => {
    controller.setVisiblePriceRange(64000, 68000);
    const bounds = controller.getPlotAreaBounds();
    const priceScaleX = bounds.left + bounds.width + 25;

    // 50 rapid touchpad scroll down events (aggressive zoom out)
    for (let i = 0; i < 50; i++) {
      const scrollDownEvent = new WheelEvent('wheel', {
        clientX: priceScaleX,
        clientY: 300,
        deltaY: 15,
        deltaMode: WheelEvent.DOM_DELTA_PIXEL,
        cancelable: true,
        bubbles: true,
      });
      container.dispatchEvent(scrollDownEvent);
    }

    const finalRange = controller.getVisiblePriceRange()!;
    // Price bounds must be finite and positive
    expect(Number.isFinite(finalRange.minPrice)).toBe(true);
    expect(Number.isFinite(finalRange.maxPrice)).toBe(true);
    expect(finalRange.minPrice).toBeGreaterThanOrEqual(0);
    expect(finalRange.maxPrice).toBeGreaterThan(finalRange.minPrice);

    // Center price should remain centered around the candle prices (~65000-66000), not drifting into negative hundreds of thousands
    const center = (finalRange.minPrice + finalRange.maxPrice) * 0.5;
    expect(center).toBeGreaterThan(60000);
    expect(center).toBeLessThan(72000);
  });

  it('allows large vertical compression (zoom out) when price is low/near zero without freezing', () => {
    // Initial range: e.g. low-priced contract min=100, max=1000, span=900
    controller.setVisiblePriceRange(100, 1000);
    const initialSpan = 900;

    // Zoom out vertically by factor 0.1 (expand span 10x)
    controller.zoomPriceByFactor(0.1, 300);

    const expandedRange = controller.getVisiblePriceRange()!;
    const expandedSpan = expandedRange.maxPrice - expandedRange.minPrice;

    // Span must expand substantially (at least 5x-10x) instead of being choked at centerPrice
    expect(expandedSpan).toBeGreaterThan(initialSpan * 4);
    expect(expandedRange.minPrice).toBeGreaterThanOrEqual(0);
    expect(expandedRange.maxPrice).toBeGreaterThan(initialSpan * 4);
  });

  it('preserves manual CVD oscillator pane vertical zoom/scale across live ticks and scopes resetPriceScale per pane', async () => {
    controller.setIndicators([
      {
        id: 'cvd-1',
        typeId: 'cvd',
        name: 'Cumulative Volume Delta (CVD)',
        enabled: true,
        color: '#00BCD4',
        upColor: '#089981',
        downColor: '#F23645',
        lineWidth: 2,
        lineStyle: 'solid',
        plotType: 'candles',
        params: { resetSession: 1, detectDivergence: 0, detectHidden: 1, lookback: 5 },
      },
    ]);

    const chart = (
      controller as unknown as {
        chart: {
          panes: () => Array<{
            getHeight: () => number;
            priceScale: (id: string) => {
              options: () => { autoScale?: boolean };
              getVisibleRange: () => { from: number; to: number } | null;
            };
          }>;
        };
      }
    ).chart;

    const panes = chart.panes();
    expect(panes.length).toBeGreaterThan(1);
    // jsdom has no CSS table layout engine, so provide Chromium-like pane heights
    vi.spyOn(panes[0], 'getHeight').mockReturnValue(430);
    vi.spyOn(panes[1], 'getHeight').mockReturnValue(140);

    const bounds = controller.getPlotAreaBounds();
    const priceScaleX = bounds.left + bounds.width + 25;
    const pane1Y = panes[0].getHeight() + Math.floor(panes[1].getHeight() / 2);
    expect(controller.getPaneIndexAtY(pane1Y)).toBe(1);

    // Wheel zoom in on Pane 1 (CVD Candles) right price scale
    container.dispatchEvent(
      new WheelEvent('wheel', {
        clientX: priceScaleX,
        clientY: pane1Y,
        deltaY: -120,
        cancelable: true,
        bubbles: true,
      }),
    );

    const pane1Scale = panes[1].priceScale('right');
    expect(pane1Scale.options().autoScale).toBe(false);
    const zoomedRange = pane1Scale.getVisibleRange();
    expect(zoomedRange).not.toBeNull();

    // Simulate live WebSocket candle tick updating CVD and triggering renderIndicators()
    controller.setCandles([
      ...SAMPLE_CANDLES.slice(0, 2),
      {
        ...SAMPLE_CANDLES[2],
        close: 67650,
        high: 68100,
        volume: 260,
      },
    ]);
    await new Promise((resolve) => setTimeout(resolve, 40));

    // Manual zoom on Pane 1 must remain intact instead of snapping back to autoScale: true
    expect(pane1Scale.options().autoScale).toBe(false);
    const rangeAfterTick = pane1Scale.getVisibleRange();
    expect(rangeAfterTick?.from).toBeCloseTo(zoomedRange!.from, 4);
    expect(rangeAfterTick?.to).toBeCloseTo(zoomedRange!.to, 4);

    // Double-click / resetPriceScale(1) resets Pane 1 without clearing Pane 0 manual price lock
    controller.setVisiblePriceRange(64000, 68000);
    expect(controller.isPriceLocked()).toBe(true);
    controller.resetPriceScale(1);
    expect(pane1Scale.options().autoScale).toBe(true);
    expect(controller.isPriceLocked()).toBe(true);
  });

  it('keeps autoScale unlocked on horizontal zoomByFactor unless price is already manually locked', () => {
    const bounds = controller.getPlotAreaBounds();
    const anchorX = bounds.left + bounds.width * 0.5;

    controller.resetPriceScale();
    expect(controller.isPriceLocked()).toBe(false);

    controller.zoomByFactor(1.2, anchorX);
    expect(controller.isPriceLocked()).toBe(false);

    controller.setVisiblePriceRange(64000, 68000);
    expect(controller.isPriceLocked()).toBe(true);

    controller.zoomByFactor(1.2, anchorX);
    expect(controller.isPriceLocked()).toBe(true);
    const rangeAfter = controller.getVisiblePriceRange()!;
    expect(rangeAfter.minPrice).toBeCloseTo(64000, 0);
    expect(rangeAfter.maxPrice).toBeCloseTo(68000, 0);
  });

  it('never gets stuck on mouse price-scale drag after resetPriceScale without panning the chart first', () => {
    const bounds = controller.getPlotAreaBounds();
    const priceScaleX = bounds.left + bounds.width + 20;

    // 1st drag on right price scale (disables autoScale internally)
    container.dispatchEvent(
      new MouseEvent('mousedown', { clientX: priceScaleX, clientY: 260, button: 0, buttons: 1, bubbles: true, cancelable: true }),
    );
    window.dispatchEvent(
      new MouseEvent('mousemove', { clientX: priceScaleX, clientY: 160, button: 0, buttons: 1, bubbles: true }),
    );
    window.dispatchEvent(new MouseEvent('mouseup', { clientX: priceScaleX, clientY: 160, button: 0, buttons: 0, bubbles: true }));
    expect(controller.isPriceLocked()).toBe(true);

    // Re-enable autoScale (e.g. double-click price axis, reset, or timeframe switch)
    controller.resetPriceScale();
    expect(controller.isPriceLocked()).toBe(false);
    const beforeSecondDrag = controller.getVisiblePriceRange()!;
    const spanBefore = beforeSecondDrag.maxPrice - beforeSecondDrag.minPrice;

    // 2nd drag on right price scale immediately WITHOUT moving/panning the chart first!
    container.dispatchEvent(
      new MouseEvent('mousedown', { clientX: priceScaleX, clientY: 260, button: 0, buttons: 1, bubbles: true, cancelable: true }),
    );
    window.dispatchEvent(
      new MouseEvent('mousemove', { clientX: priceScaleX, clientY: 360, button: 0, buttons: 1, bubbles: true }),
    );
    window.dispatchEvent(new MouseEvent('mouseup', { clientX: priceScaleX, clientY: 360, button: 0, buttons: 0, bubbles: true }));

    const afterSecondDrag = controller.getVisiblePriceRange()!;
    const spanAfter = afterSecondDrag.maxPrice - afterSecondDrag.minPrice;
    expect(controller.isPriceLocked()).toBe(true);
    expect(spanAfter).toBeGreaterThan(spanBefore * 1.25);

    // Unrelated chart setting updates must preserve the manual vertical zoom instead of snapping back to autoScale
    controller.applySettings({ showGrid: false });
    expect(controller.isPriceLocked()).toBe(true);
    const afterSettings = controller.getVisiblePriceRange()!;
    expect(afterSettings.maxPrice - afterSettings.minPrice).toBeCloseTo(spanAfter, 2);
  });

  it('keeps Auto-Scale live after resetChartView and never freezes Y-axis or goes blank when zooming out to higher-priced historical candles', async () => {
    // Build 400 1m candles: earlier candles around 1.07150, recent candles around 1.06785 (exact video repro!)
    const baseMs = Date.UTC(2026, 11, 22, 6, 0, 0);
    const trendingCandles: CanonicalCandle[] = Array.from({ length: 400 }, (_, i) => {
      const price = i < 180 ? 1.0715 : 1.06785;
      return {
        symbol: 'EURUSD',
        timeframe: '1m',
        openTimeMs: baseMs + i * 60_000,
        open: price - 0.0001,
        high: price + 0.00025,
        low: price - 0.00025,
        close: price + 0.0001,
        volume: 100,
        isComplete: true,
        source: 'TEST_FIXTURE',
        ingestedAt: new Date(baseMs + i * 60_000).toISOString(),
      };
    });

    controller.setCandles(trendingCandles);
    await controller.resetView(undefined, 'test');

    // Reset must keep Auto-Scale active (never silently locking Y-axis while A button stays blue!)
    expect(controller.isAutoScale()).toBe(true);
    expect(controller.isPriceLocked()).toBe(false);

    // Horizontal chart drag with natural 24px vertical hand drift MUST NOT break Auto-Scale
    const bounds = controller.getPlotAreaBounds();
    const startX = bounds.left + bounds.width * 0.6;
    container.dispatchEvent(
      new MouseEvent('mousedown', { clientX: startX, clientY: 280, button: 0, buttons: 1, bubbles: true }),
    );
    window.dispatchEvent(
      new MouseEvent('mousemove', { clientX: startX + 200, clientY: 304, button: 0, buttons: 1, bubbles: true }),
    );
    window.dispatchEvent(
      new MouseEvent('mouseup', { clientX: startX + 200, clientY: 304, button: 0, buttons: 0, bubbles: true }),
    );
    expect(controller.isAutoScale()).toBe(true);
    expect(controller.isPriceLocked()).toBe(false);

    // Zoom out aggressively until the earlier 1.0715 candles enter the viewport
    for (let k = 0; k < 12; k += 1) {
      controller.zoomOut(startX);
    }

    const expandedPriceRange = controller.getVisiblePriceRange()!;
    expect(controller.isAutoScale()).toBe(true);
    // Y-axis MUST expand dynamically to include 1.0715 candles instead of staying frozen at 1.0689!
    expect(expandedPriceRange.maxPrice).toBeGreaterThanOrEqual(1.0714);
    expect(expandedPriceRange.minPrice).toBeLessThanOrEqual(1.0679);
  });

  it('anchors zoom in/out at the last candle position like TradingView regardless of mouse cursor X, so live price never leaves the chart', async () => {
    const baseMs = Date.UTC(2026, 11, 23, 4, 0, 0);
    const candles: CanonicalCandle[] = Array.from({ length: 400 }, (_, i) => ({
      symbol: 'EURUSD',
      timeframe: '1m',
      openTimeMs: baseMs + i * 60_000,
      open: 1.068 + Math.sin(i / 20) * 0.001,
      high: 1.0684 + Math.sin(i / 20) * 0.001,
      low: 1.0676 + Math.sin(i / 20) * 0.001,
      close: 1.0681 + Math.sin(i / 20) * 0.001,
      volume: 100,
      isComplete: true,
      source: 'TEST_FIXTURE',
      ingestedAt: new Date(baseMs + i * 60_000).toISOString(),
    }));

    controller.setCandles(candles);
    await controller.resetView(undefined, 'test');

    const bounds = controller.getPlotAreaBounds();
    const lastCandle = candles[candles.length - 1];
    const lastSec = Math.floor(lastCandle.openTimeMs / 1000);
    const initialPt = controller.pointToCoordinate(lastSec, lastCandle.close)!;
    expect(initialPt).not.toBeNull();
    expect(initialPt.x).toBeGreaterThan(0);
    expect(initialPt.x).toBeLessThan(bounds.width);

    // 1. Zoom IN aggressively with mouse cursor on the FAR LEFT (15% of chart)
    for (let i = 0; i < 6; i += 1) {
      controller.zoomIn(bounds.left + bounds.width * 0.15);
    }
    const afterFarLeftZoomIn = controller.pointToCoordinate(lastSec, lastCandle.close)!;
    expect(afterFarLeftZoomIn).not.toBeNull();
    expect(Math.abs(afterFarLeftZoomIn.x - initialPt.x)).toBeLessThan(1.5);

    // 2. Zoom OUT aggressively with mouse cursor in the CENTER (50% of chart)
    for (let i = 0; i < 10; i += 1) {
      controller.zoomOut(bounds.left + bounds.width * 0.5);
    }
    const afterCenterZoomOut = controller.pointToCoordinate(lastSec, lastCandle.close)!;
    expect(afterCenterZoomOut).not.toBeNull();
    expect(Math.abs(afterCenterZoomOut.x - initialPt.x)).toBeLessThan(1.5);

    // 3. Zoom IN aggressively with mouse cursor in EMPTY WHITESPACE RIGHT OF LAST CANDLE (98% of chart)
    for (let i = 0; i < 8; i += 1) {
      controller.zoomIn(bounds.left + bounds.width * 0.98);
    }
    const afterRightWhitespaceZoomIn = controller.pointToCoordinate(lastSec, lastCandle.close)!;
    expect(afterRightWhitespaceZoomIn).not.toBeNull();
    expect(Math.abs(afterRightWhitespaceZoomIn.x - initialPt.x)).toBeLessThan(1.5);
  });
});
