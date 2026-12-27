import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CandlestickChartController } from '../chart-engine';
import { TopToolbar } from '../components/layout/TopToolbar';
import { CandlestickChartWorkspace } from '../components/chart/CandlestickChartWorkspace';
import { CandleCloseCountdownBadge } from '../components/chart/ChartLiveOverlays';
import { backendClient } from '../services/backend-client';
import {
  DEFAULT_INDICATORS,
  DEFAULT_WORKSPACE_LAYOUT,
  useAppStore,
} from '../store/useAppStore';
import {
  CandlestickSeries,
  ColumnarSeriesStore,
  TimeScaleModel,
  aggregateCandlesByPixelColumn,
  createChart,
  resolveMajorPriceAxisStep,
  resolvePriceAxisTickStyle,
  snapDeviceStrokeCenterPx,
  type CandlestickData,
  type UTCTimestamp,
} from '../tv-engine';
import type { CanonicalCandle, Instrument } from '../types/market';
import { parseTimeframeInput } from '../utils/timeframe';

const TEST_INSTRUMENTS: Instrument[] = [
  {
    id: 'BINANCE:SPOT:BTCUSDT',
    symbol: 'BTCUSDT',
    displayName: 'Bitcoin / Tether (Spot)',
    assetCategory: 'CRYPTO',
    baseCurrency: 'BTC',
    quoteCurrency: 'USDT',
    dataProvider: 'BINANCE',
    productType: 'SPOT',
    providerSymbol: 'BTCUSDT',
    providerPair: 'BTCUSDT',
    pipSize: 0.01,
    pricePrecision: 2,
    quantityPrecision: 5,
    isActive: true,
    feedStatus: 'DISCOVERED_ACTIVE',
  },
  {
    id: 'EXNESS:FOREX:EURUSD',
    symbol: 'EURUSD',
    displayName: 'Euro / US Dollar',
    assetCategory: 'FOREX',
    baseCurrency: 'EUR',
    quoteCurrency: 'USD',
    dataProvider: 'EXNESS_API',
    productType: 'FOREX',
    pipSize: 0.0001,
    pricePrecision: 5,
    isActive: true,
    feedStatus: 'DISCOVERED_ACTIVE',
  },
];

function makeTvCandles(count: number, baseSec = 1_700_000_000): CandlestickData[] {
  const bars: CandlestickData[] = new Array(count);
  for (let i = 0; i < count; i += 1) {
    const mid = 100 + Math.sin(i / 35) * 18 + i * 0.02;
    const isUp = i % 3 !== 0;
    bars[i] = {
      time: (baseSec + i * 60) as UTCTimestamp,
      open: isUp ? mid - 0.8 : mid + 0.9,
      high: mid + 2.1,
      low: mid - 1.9,
      close: isUp ? mid + 1.1 : mid - 0.7,
    };
  }
  return bars;
}

function makeCanonicalCandles(count: number): CanonicalCandle[] {
  const baseMs = Date.UTC(2026, 10, 10, 0, 0, 0);
  return Array.from({ length: count }, (_, i) => {
    const close = 100 + i * 0.5;
    return {
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1h',
      openTimeMs: baseMs + i * 3_600_000,
      open: close - 0.8,
      high: close + 1.4,
      low: close - 1.2,
      close,
      volume: 25 + i,
      isComplete: true,
      source: 'BINANCE_SPOT_REST',
      ingestedAt: new Date(baseMs).toISOString(),
    };
  });
}

function attachRects(container: HTMLElement, width = 1000, height = 600): DOMRect {
  const rect = {
    left: 0,
    top: 0,
    right: width,
    bottom: height,
    width,
    height,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  } as DOMRect;
  container.getBoundingClientRect = () => rect;
  container.querySelectorAll('canvas').forEach((canvas) => {
    canvas.getBoundingClientRect = () => rect;
  });
  return rect;
}

describe('Chart Canvas Performance, HiDPI Crispness, Pan/Zoom & Keyboard UX', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    backendClient.invalidateCache();
    useAppStore.getState().clearAuthSessionAndResetWorkspace();
    useAppStore.setState({
      connectionState: 'CONNECTED',
      authState: 'AUTHENTICATED',
      activeWorkspace: 'chart',
      instruments: TEST_INSTRUMENTS,
      workspaceLayout: { ...DEFAULT_WORKSPACE_LAYOUT },
      indicators: DEFAULT_INDICATORS.map((i) => ({ ...i, params: { ...i.params } })),
      drawings: [],
      isHeaderSearchOpen: false,
      headerSearchInitialQuery: '',
      hotkeysEnabled: true,
    });

    window.insiderview = {
      system: {
        getStatus: vi.fn().mockResolvedValue({
          state: 'CONNECTED',
          port: 55100,
          uptimeSeconds: 10,
          database: {
            connected: true,
            path: 'market.sqlite3',
            journalMode: 'wal',
            foreignKeys: true,
            schemaVersion: '3',
            instrumentCount: TEST_INSTRUMENTS.length,
          },
          lastCheckedAt: new Date().toISOString(),
          errorMessage: null,
        }),
        getDiagnostics: vi.fn().mockResolvedValue({ status: 'healthy' }),
        onStatusChanged: () => () => {},
      },
      instruments: {
        list: vi.fn().mockResolvedValue({
          count: TEST_INSTRUMENTS.length,
          instruments: TEST_INSTRUMENTS,
        }),
      },
      candles: {
        get: vi.fn().mockResolvedValue({
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          timeframe: '1h',
          count: 40,
          candles: makeCanonicalCandles(40),
          gaps: [],
        }),
      },
      auth: {
        getSession: vi.fn().mockResolvedValue({
          ok: true,
          authenticated: true,
          user: { id: 'u1', email: 'trader@desk.io', fullName: 'Trader' },
        }),
      },
      workspace: {
        getAll: vi.fn().mockResolvedValue({ userId: 'u1', settings: {} }),
        saveKey: vi.fn().mockResolvedValue({ ok: true, key: 'workspace_profile', updatedAt: 'now' }),
      },
      windowControls: {
        minimize: vi.fn(),
        toggleMaximize: vi.fn(),
        isMaximized: vi.fn(),
        close: vi.fn(),
      },
    } as unknown as typeof window.insiderview;
  });

  it('keeps base and main candle layers completely isolated across 100 crosshair moves', () => {
    vi.useFakeTimers();
    const container = document.createElement('div');
    document.body.appendChild(container);
    try {
      const chart = createChart(container, { width: 1200, height: 640 });
      attachRects(container, 1200, 640);
      const candles = chart.addSeries(CandlestickSeries, {});
      candles.setData(makeTvCandles(2_000));

      const beforeHook = vi.fn();
      const afterHook = vi.fn();
      const topHook = vi.fn();
      chart.registerRenderHook!({
        id: 'crosshair-isolation-bench',
        paneIndex: 0,
        beforeCandles: beforeHook,
        afterCandles: afterHook,
        topLayer: topHook,
      });

      chart.resize(1200, 640, true);
      const baseBefore = chart.getRenderStats!().baseRedrawCount;
      const mainBefore = chart.getRenderStats!().mainRedrawCount;
      const topBefore = chart.getRenderStats!().topRedrawCount;
      const beforeCalls = beforeHook.mock.calls.length;
      const afterCalls = afterHook.mock.calls.length;

      const canvases = container.querySelectorAll('canvas');
      const topCanvas = canvases[canvases.length - 1] ?? container;

      const t0 = performance.now();
      for (let i = 0; i < 100; i += 1) {
        topCanvas.dispatchEvent(
          new MouseEvent('mousemove', {
            bubbles: true,
            clientX: 120 + (i % 80) * 10,
            clientY: 160 + (i % 30) * 8,
          }),
        );
        vi.advanceTimersByTime(17);
      }
      const elapsedMs = performance.now() - t0;
      const statsAfter = chart.getRenderStats!();

      console.info(
        `[BENCH][Crosshair Isolation] 100_moves baseDelta=${statsAfter.baseRedrawCount - baseBefore} mainDelta=${statsAfter.mainRedrawCount - mainBefore} topDelta=${statsAfter.topRedrawCount - topBefore} simClock=${elapsedMs.toFixed(1)}ms`,
      );

      expect(statsAfter.baseRedrawCount).toBe(baseBefore);
      expect(statsAfter.mainRedrawCount).toBe(mainBefore);
      expect(statsAfter.topRedrawCount).toBeGreaterThanOrEqual(topBefore + 50);
      expect(beforeHook).toHaveBeenCalledTimes(beforeCalls);
      expect(afterHook).toHaveBeenCalledTimes(afterCalls);
      chart.remove();
    } finally {
      container.remove();
    }
  });

  it('renders 5,000 zoomed-out candles with pixel-column LOD well under 16ms per pan frame', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    try {
      const chart = createChart(container, { width: 1200, height: 600 });
      attachRects(container, 1200, 600);
      const bars = makeTvCandles(5_000);
      const series = chart.addSeries(CandlestickSeries, {});
      series.setData(bars);

      // Zoom out below 1.5px spacing to engage LOD pixel-column aggregation across all 5,000 bars
      chart.timeScale().applyOptions({ barSpacing: 0.22, rightOffset: 4 });
      chart.resize(1200, 600, true);

      const initialStats = chart.getRenderStats!();
      expect(initialStats.lastLodColumns).toBeGreaterThan(0);
      expect(initialStats.lastLodColumns).toBeLessThanOrEqual(1200);

      // Verify LOD column accuracy directly on the full 5,000-bar dataset
      const store = new ColumnarSeriesStore('Candlestick');
      store.setData(bars);
      const tsLod = new TimeScaleModel({ barSpacing: 0.19, rightOffset: 0 }, () => {});
      tsLod.setMasterTimes(store.times);
      tsLod.setPlotWidth(1000);
      const lodCols = aggregateCandlesByPixelColumn({
        sStart: 0,
        sEnd: bars.length - 1,
        times: store.times,
        opens: store.opens,
        highs: store.highs,
        lows: store.lows,
        closes: store.closes,
        plotLeft: 0,
        plotWidth: 1000,
        barSpacing: 0.19,
        directMapped: true,
        rightEdgeLogical: bars.length - 1,
        timeScale: tsLod,
      });
      expect(lodCols.length).toBeLessThanOrEqual(1000);
      expect(Math.max(...lodCols.map((c) => c.maxHigh))).toBe(Math.max(...bars.map((b) => b.high)));
      expect(Math.min(...lodCols.map((c) => c.minLow))).toBe(Math.min(...bars.map((b) => b.low)));

      const frameTimesMs: number[] = [];
      for (let i = 0; i < 20; i += 1) {
        const frameStart = performance.now();
        (chart.timeScale() as unknown as { panByPixels(dx: number): void }).panByPixels(i % 2 === 0 ? -18 : 18);
        chart.resize(1200, 600, true);
        frameTimesMs.push(performance.now() - frameStart);
      }

      const avgFrameMs = frameTimesMs.reduce((a, b) => a + b, 0) / frameTimesMs.length;
      const maxFrameMs = Math.max(...frameTimesMs);
      console.info(
        `[BENCH][Zoom-Out LOD 5k] lodColumns=${initialStats.lastLodColumns} avgFrame=${avgFrameMs.toFixed(2)}ms maxFrame=${maxFrameMs.toFixed(2)}ms`,
      );

      expect(avgFrameMs).toBeLessThan(16);
      chart.remove();
    } finally {
      container.remove();
    }
  });

  it('coalesces 100 synchronous live ticks into a single animation frame repaint', () => {
    vi.useFakeTimers();
    const container = document.createElement('div');
    document.body.appendChild(container);
    try {
      const chart = createChart(container, { width: 1000, height: 600 });
      const series = chart.addSeries(CandlestickSeries, {});
      const bars = makeTvCandles(300);
      series.setData(bars);
      chart.resize(1000, 600, true);

      const statsBefore = chart.getRenderStats!();
      const baseBefore = statsBefore.baseRedrawCount;
      const mainBefore = statsBefore.mainRedrawCount;

      const tail = bars[bars.length - 1];
      for (let i = 1; i <= 100; i += 1) {
        const tickClose = tail.close + (i % 5) * 0.05;
        series.update({
          ...tail,
          close: tickClose,
          high: Math.max(tail.high, tickClose),
          low: Math.min(tail.low, tickClose),
        });
      }

      vi.advanceTimersByTime(32);
      const statsAfter = chart.getRenderStats!();
      expect(statsAfter.mainRedrawCount - mainBefore).toBeLessThanOrEqual(2);
      expect(statsAfter.baseRedrawCount).toBe(baseBefore);
      chart.remove();
    } finally {
      container.remove();
    }
  });

  it('stops immediately 1:1 on pan release by default, supports opt-in kinetic pan inertia, and keeps double-click axis polish', () => {
    vi.useFakeTimers();
    const container = document.createElement('div');
    document.body.appendChild(container);
    try {
      // 1. Default chart: stops crisply 1:1 on mouseup (zero slippery deceleration glide)
      const crispChart = createChart(container, { width: 1000, height: 600 });
      attachRects(container, 1000, 600);
      const crispSeries = crispChart.addSeries(CandlestickSeries, {});
      crispSeries.setData(makeTvCandles(1_500));
      crispChart.resize(1000, 600, true);
      const crispCanvases = container.querySelectorAll('canvas');
      const crispTopCanvas = crispCanvases[crispCanvases.length - 1] ?? container;
      const crispTs = crispChart.timeScale() as unknown as { scrollPosition(): number };
      crispTopCanvas.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 500, clientY: 250 }));
      vi.advanceTimersByTime(10);
      crispTopCanvas.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 380, clientY: 250 }));
      vi.advanceTimersByTime(10);
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0, clientX: 380, clientY: 250 }));
      const crispReleaseOffset = crispTs.scrollPosition();
      vi.advanceTimersByTime(120);
      expect(crispTs.scrollPosition()).toBe(crispReleaseOffset);
      crispChart.remove();

      // 2. Opt-in kineticScroll chart: glides smoothly and cancels immediately on wheel/mousedown
      const chart = createChart(container, {
        width: 1000,
        height: 600,
        kineticScroll: { mouse: true, touch: true },
      });
      const rect = attachRects(container, 1000, 600);
      const series = chart.addSeries(CandlestickSeries, {});
      series.setData(makeTvCandles(1_500));
      chart.resize(1000, 600, true);

      const canvases = container.querySelectorAll('canvas');
      const topCanvas = canvases[canvases.length - 1] ?? container;
      const ts = chart.timeScale() as unknown as {
        scrollPosition(): number;
        applyOptions(opts: { rightOffset?: number; barSpacing?: number }): void;
      };
      const startOffset = ts.scrollPosition();

      // Simulate fast horizontal drag release
      topCanvas.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 500, clientY: 250 }));
      vi.advanceTimersByTime(10);
      topCanvas.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 440, clientY: 250 }));
      vi.advanceTimersByTime(10);
      topCanvas.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 360, clientY: 250 }));
      vi.advanceTimersByTime(10);
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0, clientX: 360, clientY: 250 }));

      const offsetAtRelease = ts.scrollPosition();
      expect(offsetAtRelease).not.toBe(startOffset);

      // Kinetic inertia should keep gliding smoothly across subsequent rAF steps
      vi.advanceTimersByTime(48);
      const offsetDuringInertia = ts.scrollPosition();
      expect(offsetDuringInertia).not.toBe(offsetAtRelease);

      // Wheel or mousedown immediately cancels kinetic pan
      chart.cancelKineticPan?.();
      const offsetAfterCancel = ts.scrollPosition();
      vi.advanceTimersByTime(120);
      expect(ts.scrollPosition()).toBe(offsetAfterCancel);

      // Bottom time axis double-click restores default right-edge zoom (not fitContent 1,500-bar squeeze)
      ts.applyOptions({ barSpacing: 1, rightOffset: 120 });
      topCanvas.dispatchEvent(
        new MouseEvent('dblclick', {
          bubbles: true,
          clientX: 400,
          clientY: rect.height - 10,
        }),
      );
      expect(ts.scrollPosition()).toBe(12);

      // Right price axis double-click re-enables autoScale
      chart.priceScale('right').applyOptions({ autoScale: false });
      expect(chart.priceScale('right').options().autoScale).toBe(false);
      topCanvas.dispatchEvent(
        new MouseEvent('dblclick', {
          bubbles: true,
          clientX: rect.width - 15,
          clientY: 240,
        }),
      );
      expect(chart.priceScale('right').options().autoScale).toBe(true);

      // HiDPI 1.25 / 1.5 physical-pixel stroke boundary guarantee (returns device px center)
      expect(snapDeviceStrokeCenterPx(100.2, 1.25, 1) / 1.25).toBeCloseTo(100.4, 5);
      expect(snapDeviceStrokeCenterPx(100.2, 1.5, 2) / 1.5).toBeCloseTo(100, 5);

      chart.remove();
    } finally {
      container.remove();
    }
  });

  it('handles keyboard-first shortcuts (A-Z search prefill, 0-9 -> 1h/4h, Escape, Alt+Shift+R reset) safely with input/modal guards', async () => {
    expect(parseTimeframeInput('60')?.canonical).toBe('1h');
    expect(parseTimeframeInput('240')?.canonical).toBe('4h');

    const resetSpy = vi
      .spyOn(CandlestickChartController.prototype, 'resetView')
      .mockResolvedValue(null);

    render(
      <>
        <TopToolbar />
        <CandlestickChartWorkspace />
        <input data-testid="external-unrelated-input" defaultValue="" />
      </>,
    );

    // 1. Typing in an unrelated <input> must NOT trigger A-Z or 0-9 chart shortcuts
    const externalInput = screen.getByTestId('external-unrelated-input') as HTMLInputElement;
    externalInput.focus();
    fireEvent.keyDown(externalInput, { key: 'b' });
    fireEvent.keyDown(window, { key: '6' });
    expect(useAppStore.getState().isHeaderSearchOpen).toBe(false);
    expect(screen.queryByTestId('interval-quick-input')).not.toBeInTheDocument();

    // Return focus to document body
    act(() => {
      externalInput.blur();
    });

    // 2. Open modal guard: when settings modal is open, A-Z / 0-9 / Alt+Shift+R must not fire
    act(() => {
      useAppStore.setState({ isSettingsModalOpen: true });
    });
    fireEvent.keyDown(window, { key: 'e' });
    fireEvent.keyDown(window, { key: 'R', altKey: true, shiftKey: true });
    expect(useAppStore.getState().isHeaderSearchOpen).toBe(false);
    expect(resetSpy).not.toHaveBeenCalled();

    act(() => {
      useAppStore.setState({ isSettingsModalOpen: false });
    });

    // 3. Alt+Shift+R triggers Reset Chart View (while Shift+B trading hotkey yields to hotkeyManager)
    fireEvent.keyDown(window, { key: 'B', shiftKey: true });
    expect(useAppStore.getState().isHeaderSearchOpen).toBe(false);

    fireEvent.keyDown(window, { key: 'R', altKey: true, shiftKey: true });
    expect(resetSpy).toHaveBeenCalled();

    // 4. Pressing 'b' opens Symbol Search pre-filled with 'b', and Escape closes it
    fireEvent.keyDown(window, { key: 'b' });
    const searchInput = (await screen.findByTestId('header-symbol-search-input')) as HTMLInputElement;
    await waitFor(() => {
      expect(searchInput.value).toBe('b');
    });
    expect(document.activeElement).toBe(searchInput);

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(useAppStore.getState().isHeaderSearchOpen).toBe(false);
    });

    // 5. Pressing '6' opens quick interval popup, typing '60' resolves 1h, '240' resolves 4h
    fireEvent.keyDown(window, { key: '6' });
    const quickInput = await screen.findByTestId('interval-quick-input');
    fireEvent.change(quickInput, { target: { value: '60' } });
    expect(screen.getByTestId('interval-quick-preview')).toHaveTextContent('1h (1 Hour)');
    fireEvent.submit(quickInput.closest('form')!);
    expect(useAppStore.getState().activeTimeframe).toBe('1h');

    fireEvent.keyDown(window, { key: '2' });
    const quickInput240 = await screen.findByTestId('interval-quick-input');
    fireEvent.change(quickInput240, { target: { value: '240' } });
    expect(screen.getByTestId('interval-quick-preview')).toHaveTextContent('4h (4 Hours)');
    fireEvent.submit(quickInput240.closest('form')!);
    expect(useAppStore.getState().activeTimeframe).toBe('4h');

    // 6. Escape resets active drawing tool back to crosshair
    act(() => {
      useAppStore.getState().setActiveDrawingTool('trendline');
    });
    expect(useAppStore.getState().activeDrawingTool).toBe('trendline');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(useAppStore.getState().activeDrawingTool).toBe('crosshair');
  });

  it('locks CandleCloseCountdownBadge directly to live price Y on the same paint frame during zoom/price-scale changes without waiting for 1s timer', () => {
    const container = document.createElement('div');
    Object.defineProperty(container, 'clientWidth', { value: 900, configurable: true });
    Object.defineProperty(container, 'clientHeight', { value: 500, configurable: true });
    document.body.appendChild(container);

    const controller = new CandlestickChartController({
      container,
      settings: useAppStore.getState().chartSettings,
    });
    const nowMs = Date.now();
    const baseOpen = Math.floor(nowMs / 3_600_000) * 3_600_000;
    const sampleCandles = [
      {
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1h' as const,
        openTimeMs: baseOpen - 3_600_000,
        open: 50_000,
        high: 50_500,
        low: 49_500,
        close: 50_200,
        volume: 100,
        isComplete: true,
        source: 'TEST',
        ingestedAt: '',
      },
      {
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1h' as const,
        openTimeMs: baseOpen,
        open: 50_200,
        high: 50_800,
        low: 50_100,
        close: 50_600,
        volume: 120,
        isComplete: false,
        source: 'TEST',
        ingestedAt: '',
      },
    ];
    controller.setCandles(sampleCandles);
    useAppStore.setState({ latestLiveCandle: sampleCandles[1], activeChartType: 'candlestick' });

    const { unmount } = render(
      <CandleCloseCountdownBadge
        controllerRef={{ current: controller }}
        wrapperRef={{ current: container }}
        candles={sampleCandles}
        selectedSymbol="BTCUSDT"
        selectedInstrumentId="BINANCE:SPOT:BTCUSDT"
        activeTimeframe="1h"
        isCandleVisible
        priceScalePosition="right"
        bullishColor="#089981"
        bearishColor="#F23645"
        plotBounds={controller.getPlotAreaBounds()}
        svgTick={1}
      />,
    );

    const badge = screen.getByTestId('candle-close-countdown');
    const topBeforeZoom = parseFloat(badge.style.top);

    // Zoom/shift vertical price range directly on controller WITHOUT bumping svgTick or advancing 1s interval
    act(() => {
      controller.setVisiblePriceRange(40_000, 65_000);
    });

    const expectedYAfter = controller.priceToCoordinate(50_600)!;
    const boundsAfter = controller.getPlotAreaBounds();
    const expectedTopAfter = Math.round(boundsAfter.top + Math.max(8, Math.min(boundsAfter.height - 8, expectedYAfter)) + 8);
    const topAfterZoom = parseFloat(badge.style.top);
    expect(topAfterZoom).not.toBe(topBeforeZoom);
    expect(Math.abs(topAfterZoom - expectedTopAfter)).toBeLessThanOrEqual(1);
    expect(badge.style.minHeight).toBe('14px');

    unmount();
    controller.dispose();
    container.remove();
  });

  it('emphasizes TradingView-style 1,000-point round levels in bold high-contrast and softens sub-prices across themes', () => {
    // 500-point sub-ticks (46000, 46500, 47000... 51000) -> every 1,000 is major!
    const step500Ticks = [46000, 46500, 47000, 47500, 48000, 48500, 49000, 49500, 50000].map((price) => ({
      price,
    }));
    expect(resolveMajorPriceAxisStep(step500Ticks)).toBe(1000);

    // 200-point sub-ticks (48600, 48800, 49000... 50400) -> every 1,000 is major!
    const step200Ticks = [48600, 48800, 49000, 49200, 49400, 49600, 49800, 50000, 50200].map((price) => ({
      price,
    }));
    expect(resolveMajorPriceAxisStep(step200Ticks)).toBe(1000);

    // 100-point sub-ticks crossing 50,000 -> 50,000 is major!
    const step100Ticks = [49700, 49800, 49900, 50000, 50100, 50200].map((price) => ({ price }));
    expect(resolveMajorPriceAxisStep(step100Ticks)).toBe(1000);

    // Forex 0.002-step -> every 0.01 is major!
    const fxTicks = [1.076, 1.078, 1.08, 1.082, 1.084].map((price) => ({ price }));
    expect(resolveMajorPriceAxisStep(fxTicks)).toBeCloseTo(0.01, 6);

    // Light theme: deep dark major (#0F172A) vs softer gray sub-price (#6B7280)
    const lightStyle = resolvePriceAxisTickStyle('#5D606B', true);
    expect(lightStyle.majorColor).toBe('#0F172A');
    expect(lightStyle.minorColor).toBe('#6B7280');

    // Dark/Midnight/Nebula theme: bright high-contrast major (#E6ECF5) vs softer muted sub-price (#7C8596)
    const darkStyle = resolvePriceAxisTickStyle('#868993', false);
    expect(darkStyle.majorColor).toBe('#E6ECF5');
    expect(darkStyle.minorColor).toBe('#7C8596');

    // Custom user scale color preserves hue while softening sub-prices cleanly
    const customStyle = resolvePriceAxisTickStyle('#38BDF8', false);
    expect(customStyle.majorColor).toBe('#38BDF8');
    expect(customStyle.minorAlpha).toBeLessThan(0.75);
  });
});
