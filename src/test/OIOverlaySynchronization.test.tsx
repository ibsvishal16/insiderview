import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  CandlestickChartController,
  type ChartOiLevelsData,
} from '../chart-engine/CandlestickChartController';
import { DEFAULT_CHART_SETTINGS } from '../chart-engine/chart-settings';
import type { CanonicalCandle } from '../types/market';

const SAMPLE_CANDLES: CanonicalCandle[] = [
  {
    symbol: 'BTCUSDT',
    timeframe: '1h',
    openTimeMs: 1700000000000,
    open: 65000.0,
    high: 65500.0,
    low: 64800.0,
    close: 65200.0,
    volume: 120,
    isComplete: true,
    source: 'TEST_FIXTURE',
    ingestedAt: '2026-11-10T00:00:00.000Z',
  },
  {
    symbol: 'BTCUSDT',
    timeframe: '1h',
    openTimeMs: 1700000060000,
    open: 65200.0,
    high: 66000.0,
    low: 65100.0,
    close: 65800.0,
    volume: 180,
    isComplete: true,
    source: 'TEST_FIXTURE',
    ingestedAt: '2026-11-10T01:00:00.000Z',
  },
  {
    symbol: 'BTCUSDT',
    timeframe: '1h',
    openTimeMs: 1700000120000,
    open: 65800.0,
    high: 67600.0,
    low: 65700.0,
    close: 67500.0,
    volume: 200,
    isComplete: true,
    source: 'TEST_FIXTURE',
    ingestedAt: '2026-11-10T02:00:00.000Z',
  },
];

const SAMPLE_OI_LEVELS: ChartOiLevelsData = {
  status: 'LIVE',
  callWallStrike: 68000,
  callWallOi: 2500,
  putWallStrike: 64000,
  putWallOi: 3200,
  maxPainStrike: 66000,
  underlying: 'BTC',
  provider: 'DERIBIT',
  updatedAt: Date.now(),
};

describe('BUG-CHART-OI-001: Open Interest (OI) Native Synchronization & Deterministic Lifecycle', () => {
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
      settings: { ...DEFAULT_CHART_SETTINGS, showOiLevels: true },
    });
    controller.resize(1000, 600);
    controller.setCandles(SAMPLE_CANDLES);
  });

  afterEach(() => {
    if (controller) {
      controller.destroy();
    }
    if (container.parentElement) {
      container.parentElement.removeChild(container);
    }
    vi.restoreAllMocks();
  });

  // 1. Horizontal chart pan
  it('1. maintains native OI price levels during horizontal chart pan', () => {
    controller.setOiLevels(SAMPLE_OI_LEVELS, true);
    const linesBefore = controller.getOiPriceLines();
    expect(linesBefore.resistance).not.toBeNull();
    expect(linesBefore.support).not.toBeNull();
    expect(linesBefore.maxPain).not.toBeNull();

    // Pan horizontally
    controller.panByPixels(150);

    const linesAfter = controller.getOiPriceLines();
    expect(linesAfter.resistance?.options().price).toBe(68000);
    expect(linesAfter.support?.options().price).toBe(64000);
    expect(linesAfter.maxPain?.options().price).toBe(66000);
  });

  // 2. Horizontal chart zoom
  it('2. retains exact price coordinates during horizontal chart zoom', () => {
    controller.setOiLevels(SAMPLE_OI_LEVELS, true);
    controller.zoomIn(500);

    const lines = controller.getOiPriceLines();
    expect(lines.resistance?.options().price).toBe(68000);
    expect(lines.support?.options().price).toBe(64000);
    expect(lines.maxPain?.options().price).toBe(66000);
  });

  // 3. Vertical price-axis drag
  it('3. invalidates coordinate projection cache and retains price anchors during vertical price drag', () => {
    controller.setOiLevels(SAMPLE_OI_LEVELS, true);

    // Warm projection cache
    controller.priceToCoordinate(68000);
    const statsBefore = controller.getCoordinateCacheStats();
    expect(statsBefore.priceCacheSize).toBeGreaterThanOrEqual(1);

    // Drag price scale (simulated by setting visible price range which calls notifyVisibleRangeListeners)
    controller.setVisiblePriceRange(60000, 72000);

    const statsAfter = controller.getCoordinateCacheStats();
    expect(statsAfter.epoch).toBeGreaterThan(statsBefore.epoch);
    expect(statsAfter.priceCacheSize).toBe(0);

    const lines = controller.getOiPriceLines();
    expect(lines.resistance?.options().price).toBe(68000);
    expect(lines.support?.options().price).toBe(64000);
    expect(lines.maxPain?.options().price).toBe(66000);
  });

  // 4. Vertical price zoom
  it('4. invalidates coordinate cache and retains price anchors during vertical price zoom', () => {
    controller.setOiLevels(SAMPLE_OI_LEVELS, true);
    controller.setVisiblePriceRange(63000, 69000);

    // Warm cache
    controller.priceToCoordinate(64000);
    const statsBefore = controller.getCoordinateCacheStats();
    expect(statsBefore.priceCacheSize).toBeGreaterThanOrEqual(1);

    // Zoom price vertically
    controller.zoomPriceByFactor(1.25, 300);

    const statsAfter = controller.getCoordinateCacheStats();
    expect(statsAfter.priceCacheSize).toBe(0);

    const lines = controller.getOiPriceLines();
    expect(lines.resistance?.options().price).toBe(68000);
    expect(lines.support?.options().price).toBe(64000);
  });

  // 5. Pointer-centered wheel zoom
  it('5. preserves price levels during pointer-centered wheel zoom operations', () => {
    controller.setOiLevels(SAMPLE_OI_LEVELS, true);

    // Wheel zoom in
    controller.zoomByFactor(1.15, 450);

    const lines = controller.getOiPriceLines();
    expect(lines.resistance?.options().price).toBe(68000);
    expect(lines.support?.options().price).toBe(64000);
    expect(lines.maxPain?.options().price).toBe(66000);
  });

  // 6. Continuous rapid pan
  it('6. retains single price line instances without duplicate creation across continuous rapid pan', () => {
    controller.setOiLevels(SAMPLE_OI_LEVELS, true);
    const initialResistance = controller.getOiPriceLines().resistance;

    for (let i = 0; i < 20; i++) {
      controller.panByPixels(i % 2 === 0 ? 30 : -30);
    }

    const currentResistance = controller.getOiPriceLines().resistance;
    expect(currentResistance).toBe(initialResistance);
    expect(currentResistance?.options().price).toBe(68000);
  });

  // 7. Continuous rapid zoom
  it('7. retains single price line instances without duplicate creation across continuous rapid zoom', () => {
    controller.setOiLevels(SAMPLE_OI_LEVELS, true);
    const initialSupport = controller.getOiPriceLines().support;

    for (let i = 0; i < 15; i++) {
      controller.zoomByFactor(i % 2 === 0 ? 1.05 : 0.95, 500);
    }

    const currentSupport = controller.getOiPriceLines().support;
    expect(currentSupport).toBe(initialSupport);
    expect(currentSupport?.options().price).toBe(64000);
  });

  // 8. Combined horizontal and vertical movement
  it('8. preserves accurate price anchors under combined horizontal and vertical scale transformations', () => {
    controller.setOiLevels(SAMPLE_OI_LEVELS, true);

    controller.panByPixels(80);
    controller.zoomPriceByFactor(0.9, 300);
    controller.panByPixels(-40);
    controller.zoomByFactor(1.1, 400);

    const lines = controller.getOiPriceLines();
    expect(lines.resistance?.options().price).toBe(68000);
    expect(lines.support?.options().price).toBe(64000);
    expect(lines.maxPain?.options().price).toBe(66000);
  });

  // 9. Chart container resize
  it('9. maintains active price lines across chart container resize', () => {
    controller.setOiLevels(SAMPLE_OI_LEVELS, true);

    controller.resize(1400, 850);

    const lines = controller.getOiPriceLines();
    expect(lines.resistance?.options().price).toBe(68000);
    expect(lines.support?.options().price).toBe(64000);
    expect(lines.maxPain?.options().price).toBe(66000);
  });

  // 10. OI level creation while chart is moving
  it('10. correctly attaches native price lines when levels arrive during custom price zoom', () => {
    controller.setVisiblePriceRange(62000, 70000);
    expect(controller.isPriceLocked()).toBe(true);

    controller.setOiLevels(SAMPLE_OI_LEVELS, true);

    const lines = controller.getOiPriceLines();
    expect(lines.resistance?.options().price).toBe(68000);
    expect(lines.support?.options().price).toBe(64000);
  });

  // 11. OI level price update
  it('11. updates existing price line options in-place when strike values change', () => {
    controller.setOiLevels(SAMPLE_OI_LEVELS, true);
    const initialResistance = controller.getOiPriceLines().resistance;

    // Strike shift (e.g. market rally)
    const updatedLevels: ChartOiLevelsData = {
      ...SAMPLE_OI_LEVELS,
      callWallStrike: 72000,
      callWallOi: 3500,
      putWallStrike: 67000,
      putWallOi: 4000,
      maxPainStrike: 69000,
    };
    controller.setOiLevels(updatedLevels, true);

    const currentResistance = controller.getOiPriceLines().resistance;
    expect(currentResistance).toBe(initialResistance); // Same line instance updated in-place!
    expect(currentResistance?.options().price).toBe(72000);
    expect(currentResistance?.options().title).toContain('72,000');
    expect(controller.getOiPriceLines().support?.options().price).toBe(67000);
    expect(controller.getOiPriceLines().maxPain?.options().price).toBe(69000);
  });

  // 12. OI level removal
  it('12. removes individual price lines cleanly when their strike is null', () => {
    controller.setOiLevels(SAMPLE_OI_LEVELS, true);
    expect(controller.getOiPriceLines().maxPain).not.toBeNull();

    // Max pain no longer available
    const withoutMaxPain: ChartOiLevelsData = {
      ...SAMPLE_OI_LEVELS,
      maxPainStrike: null,
    };
    controller.setOiLevels(withoutMaxPain, true);

    const lines = controller.getOiPriceLines();
    expect(lines.resistance).not.toBeNull();
    expect(lines.support).not.toBeNull();
    expect(lines.maxPain).toBeNull();
  });

  // 13. Symbol change
  it('13. completely removes all price lines when symbol is reset or unsupported', () => {
    controller.setOiLevels(SAMPLE_OI_LEVELS, true);
    expect(controller.getOiPriceLines().resistance).not.toBeNull();

    // Symbol change cleans levels to null
    controller.setOiLevels(null);

    const lines = controller.getOiPriceLines();
    expect(lines.resistance).toBeNull();
    expect(lines.support).toBeNull();
    expect(lines.maxPain).toBeNull();
  });

  // 14. Timeframe change
  it('14. preserves native OI price lines across timeframe candle reloads', () => {
    controller.setOiLevels(SAMPLE_OI_LEVELS, true);

    // Switch timeframe: new candle batch set
    const higherTfCandles: CanonicalCandle[] = [
      {
        ...SAMPLE_CANDLES[0],
        openTimeMs: 1700000000000,
        high: 68000.0,
      },
    ];
    controller.setCandles(higherTfCandles);

    const lines = controller.getOiPriceLines();
    expect(lines.resistance?.options().price).toBe(68000);
    expect(lines.support?.options().price).toBe(64000);
    expect(lines.maxPain?.options().price).toBe(66000);
  });

  // 15. OI overlay hide/show
  it('15. cleanly removes price lines when disabled and restores when re-enabled', () => {
    controller.setOiLevels(SAMPLE_OI_LEVELS, true);
    expect(controller.getOiPriceLines().resistance).not.toBeNull();

    // Toggle OFF
    controller.setOiLevels(SAMPLE_OI_LEVELS, false);
    expect(controller.getOiPriceLines().resistance).toBeNull();
    expect(controller.getOiPriceLines().support).toBeNull();
    expect(controller.getOiPriceLines().maxPain).toBeNull();

    // Toggle ON
    controller.setOiLevels(SAMPLE_OI_LEVELS, true);
    expect(controller.getOiPriceLines().resistance?.options().price).toBe(68000);
    expect(controller.getOiPriceLines().support?.options().price).toBe(64000);
    expect(controller.getOiPriceLines().maxPain?.options().price).toBe(66000);
  });

  // 16. Multiple OI levels
  it('16. renders distinct colors, styles, and titles for all three levels simultaneously', () => {
    controller.setOiLevels(SAMPLE_OI_LEVELS, true);
    const lines = controller.getOiPriceLines();

    // Resistance: Red (#F23645)
    expect(lines.resistance?.options().color).toBe('#F23645');
    expect(lines.resistance?.options().title).toContain('OI RESISTANCE');
    expect(lines.resistance?.options().title).toContain('68,000');

    // Support: Green (#089981)
    expect(lines.support?.options().color).toBe('#089981');
    expect(lines.support?.options().title).toContain('OI SUPPORT');
    expect(lines.support?.options().title).toContain('64,000');

    // Max Pain: Amber (#F59E0B)
    expect(lines.maxPain?.options().color).toBe('#F59E0B');
    expect(lines.maxPain?.options().title).toContain('MAX PAIN');
    expect(lines.maxPain?.options().title).toContain('66,000');
  });

  // 17. Multiple chart layouts
  it('17. isolates OI price lines between multiple independent chart controllers', () => {
    const container2 = document.createElement('div');
    document.body.appendChild(container2);
    const controller2 = new CandlestickChartController({
      container: container2,
      pricePrecision: 2,
      pipSize: 0.01,
      settings: { ...DEFAULT_CHART_SETTINGS, showOiLevels: true },
    });
    controller2.setCandles(SAMPLE_CANDLES);

    // Chart 1 has BTC levels
    controller.setOiLevels(SAMPLE_OI_LEVELS, true);

    // Chart 2 has ETH levels
    const ethLevels: ChartOiLevelsData = {
      status: 'LIVE',
      callWallStrike: 3500,
      callWallOi: 15000,
      putWallStrike: 3100,
      putWallOi: 18000,
      maxPainStrike: 3300,
      underlying: 'ETH',
      provider: 'DERIBIT',
    };
    controller2.setOiLevels(ethLevels, true);

    expect(controller.getOiPriceLines().resistance?.options().price).toBe(68000);
    expect(controller2.getOiPriceLines().resistance?.options().price).toBe(3500);

    controller2.destroy();
    container2.remove();
  });

  // 18. Repeated workspace switching
  it('18. handles repeated workspace unmounting and re-creation without memory leaks or errors', () => {
    for (let cycle = 0; cycle < 5; cycle++) {
      controller.setOiLevels(SAMPLE_OI_LEVELS, true);
      expect(controller.getOiPriceLines().resistance).not.toBeNull();
      controller.clearOiPriceLines();
      expect(controller.getOiPriceLines().resistance).toBeNull();
    }
  });

  // 19. Chart series recreation
  it('19. re-attaches native price lines when switching chart types (candle -> line -> hollow-candles -> heikin-ashi)', () => {
    controller.setOiLevels(SAMPLE_OI_LEVELS, true);
    expect(controller.getOiPriceLines().resistance?.options().price).toBe(68000);

    // Switch to line
    controller.setChartType('line');
    expect(controller.getOiPriceLines().resistance?.options().price).toBe(68000);
    expect(controller.getOiPriceLines().support?.options().price).toBe(64000);

    // Switch to hollow-candles
    controller.setChartType('hollow-candles');
    expect(controller.getOiPriceLines().resistance?.options().price).toBe(68000);

    // Switch to heikin-ashi
    controller.setChartType('heikin-ashi');
    expect(controller.getOiPriceLines().resistance?.options().price).toBe(68000);

    // Switch back to candlestick
    controller.setChartType('candlestick');
    expect(controller.getOiPriceLines().resistance?.options().price).toBe(68000);
  });

  // 20. Overlay cleanup and listener teardown
  it('20. completely removes all price lines and tears down listeners on destroy', () => {
    controller.setOiLevels(SAMPLE_OI_LEVELS, true);
    expect(controller.getOiPriceLines().resistance).not.toBeNull();

    controller.destroy();

    const lines = controller.getOiPriceLines();
    expect(lines.resistance).toBeNull();
    expect(lines.support).toBeNull();
    expect(lines.maxPain).toBeNull();
    expect(controller.getActivePrimarySeries()).toBeNull();
  });

  // 21. Single-render guard (no duplicate ghost text on OI Resistance / OI Support / Max Pain)
  it('21. paints OI Resistance, OI Support, and Max Pain titles exactly once on canvas (zero duplicate text)', async () => {
    const fillTextCalls: string[] = [];
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const getCtxSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockImplementation(function (this: HTMLCanvasElement, contextId: string, ...args: unknown[]) {
        const ctx = origGetContext.apply(this, [contextId, ...args] as never) as CanvasRenderingContext2D | null;
        if (ctx && contextId === '2d' && !(ctx as unknown as { __oiWrapped?: boolean }).__oiWrapped) {
          const origFillText = ctx.fillText.bind(ctx);
          ctx.fillText = ((text: string, x: number, y: number, maxWidth?: number) => {
            fillTextCalls.push(String(text));
            return origFillText(text, x, y, maxWidth);
          }) as CanvasRenderingContext2D['fillText'];
          (ctx as unknown as { __oiWrapped?: boolean }).__oiWrapped = true;
        }
        return ctx as never;
      });

    const host = document.createElement('div');
    document.body.appendChild(host);
    const localController = new CandlestickChartController({
      container: host,
      pricePrecision: 2,
      pipSize: 0.01,
      settings: { ...DEFAULT_CHART_SETTINGS, showOiLevels: true },
    });

    try {
      localController.setCandles(SAMPLE_CANDLES);
      // Place all 3 OI levels strictly inside SAMPLE_CANDLES' visible price range (64800..66000)
      localController.setOiLevels(
        {
          ...SAMPLE_OI_LEVELS,
          callWallStrike: 65850,
          maxPainStrike: 65400,
          putWallStrike: 64950,
        },
        true,
      );
      localController.resize(900, 520);
      await new Promise((r) => setTimeout(r, 40));
      fillTextCalls.length = 0;
      localController.resize(901, 520);
      await new Promise((r) => setTimeout(r, 40));

      const resHits = fillTextCalls.filter((t) => t.includes('OI RESISTANCE'));
      const supHits = fillTextCalls.filter((t) => t.includes('OI SUPPORT'));
      const mpHits = fillTextCalls.filter((t) => t.includes('MAX PAIN'));

      expect(resHits.length).toBe(1);
      expect(supHits.length).toBe(1);
      expect(mpHits.length).toBe(1);
    } finally {
      localController.destroy();
      host.remove();
      getCtxSpy.mockRestore();
    }
  });
});
