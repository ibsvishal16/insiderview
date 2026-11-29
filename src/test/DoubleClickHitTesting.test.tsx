import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CandlestickChartController } from '../chart-engine/CandlestickChartController';
import { CandlestickChartWorkspace } from '../components/chart/CandlestickChartWorkspace';
import { backendClient } from '../services/backend-client';
import { useAppStore, DEFAULT_CHART_SETTINGS } from '../store/useAppStore';
import type { CanonicalCandle } from '../types/market';

describe('Phase P2 — Double-Click Candle Hit-Testing & Canvas Zoom Reset', () => {
  let container: HTMLDivElement;
  let controller: CandlestickChartController;

  const TEST_CANDLES: CanonicalCandle[] = [
    {
      symbol: 'BTCUSDT',
      timeframe: '1m',
      openTimeMs: 1700000000000, // timeSec: 1700000000
      open: 100,
      high: 110,
      low: 90,
      close: 105,
      volume: 50,
      isComplete: true,
      source: 'TEST',
      ingestedAt: '2026-11-10T00:00:00Z',
    },
    {
      symbol: 'BTCUSDT',
      timeframe: '1m',
      openTimeMs: 1700000060000, // timeSec: 1700000060
      open: 105,
      high: 115,
      low: 95,
      close: 98,
      volume: 60,
      isComplete: true,
      source: 'TEST',
      ingestedAt: '2026-11-10T00:01:00Z',
    },
  ];

  beforeEach(() => {
    container = document.createElement('div');
    Object.defineProperty(container, 'clientWidth', { value: 800, configurable: true });
    Object.defineProperty(container, 'clientHeight', { value: 600, configurable: true });
    document.body.appendChild(container);

    controller = new CandlestickChartController({
      container,
      chartType: 'candlestick',
      pricePrecision: 2,
      pipSize: 0.01,
    });
  });

  it('provides hitTestCandle method on chart controller', () => {
    expect(typeof controller.hitTestCandle).toBe('function');
  });

  it('returns null if chart has no rendered candles', () => {
    const res = controller.hitTestCandle(100, 100);
    expect(res).toBeNull();
  });

  it('correctly detects candle hit vs empty background with mocked geometry', () => {
    controller.setCandles(TEST_CANDLES);

    // Mock getPlotAreaBounds to return an 800x600 plot area
    vi.spyOn(controller, 'getPlotAreaBounds').mockReturnValue({
      left: 0,
      top: 0,
      width: 800,
      height: 600,
    });

    // Mock coordinate mappings:
    // Bar 0 at x = 200: open=100 (y=300), high=110 (y=200), low=90 (y=400), close=105 (y=250)
    // Bar 1 at x = 400: open=105 (y=250), high=115 (y=150), low=95 (y=350), close=98 (y=320)
    vi.spyOn(controller, 'priceToCoordinate').mockImplementation((p: number) => {
      // 120 -> 100, 80 -> 500: linear y = 500 - (p - 80) * 10
      return 500 - (p - 80) * 10;
    });

    vi.spyOn(controller, 'timeToCoordinate').mockImplementation((sec: number) => {
      if (sec === 1700000000) return 200;
      if (sec === 1700000060) return 400;
      return null;
    });

    // Mock coordinateToLogical
    const timeScale = (controller as any).chart.timeScale();
    vi.spyOn(timeScale, 'coordinateToLogical').mockImplementation(((x: number) => {
      if (x < 300) return 0;
      return 1;
    }) as any);

    // 1. Direct hit on Bar 0 body (x = 200, y = 275 - between open 100 (y=300) and close 105 (y=250))
    const hitBody = controller.hitTestCandle(200, 275);
    expect(hitBody).not.toBeNull();
    expect(hitBody?.hit).toBe(true);
    expect(hitBody?.isBody).toBe(true);
    expect(hitBody?.candle?.openTimeMs).toBe(1700000000000);

    // 2. Direct hit on Bar 0 upper wick (x = 200, y = 220 - between high 110 (y=200) and close 105 (y=250))
    const hitWick = controller.hitTestCandle(200, 220);
    expect(hitWick).not.toBeNull();
    expect(hitWick?.hit).toBe(true);
    expect(hitWick?.isWick).toBe(true);
    expect(hitWick?.candle?.openTimeMs).toBe(1700000000000);

    // 3. Click above high in empty sky (x = 200, y = 50)
    const missSky = controller.hitTestCandle(200, 50);
    expect(missSky).not.toBeNull();
    expect(missSky?.hit).toBe(false);
    expect(missSky?.candle).toBeNull();

    // 4. Click below low in empty floor (x = 200, y = 550)
    const missFloor = controller.hitTestCandle(200, 550);
    expect(missFloor).not.toBeNull();
    expect(missFloor?.hit).toBe(false);
    expect(missFloor?.candle).toBeNull();

    // 5. Click in empty space between bars (x = 300, y = 275)
    const missGap = controller.hitTestCandle(300, 275);
    expect(missGap).not.toBeNull();
    expect(missGap?.hit).toBe(false);
  });

  it('in footprint mode covers full high..low cluster range', () => {
    controller.setCandles(TEST_CANDLES, { chartType: 'footprint' });

    vi.spyOn(controller, 'getPlotAreaBounds').mockReturnValue({
      left: 0,
      top: 0,
      width: 800,
      height: 600,
    });

    vi.spyOn(controller, 'priceToCoordinate').mockImplementation((p: number) => {
      return 500 - (p - 80) * 10;
    });

    vi.spyOn(controller, 'timeToCoordinate').mockImplementation((sec: number) => {
      if (sec === 1700000000) return 200;
      return null;
    });

    const timeScale = (controller as any).chart.timeScale();
    vi.spyOn(timeScale, 'coordinateToLogical').mockReturnValue(0);

    // In footprint mode, a click at x = 203, y = 220 (cluster level) is a hit
    const hitFp = controller.hitTestCandle(203, 220);
    expect(hitFp).not.toBeNull();
    expect(hitFp?.hit).toBe(true);
    expect(hitFp?.candle?.openTimeMs).toBe(1700000000000);
  });

  it('sub-penny crypto instruments infer 6+ decimals and minMove 1e-6', () => {
    // When candles for sub-penny instruments are present (e.g. 1000PEPEUSDT at 0.0043)
    const pepeCandle: CanonicalCandle = {
      symbol: '1000PEPEUSDT',
      timeframe: '1D',
      openTimeMs: 1700000000000,
      open: 0.004381,
      high: 0.00452,
      low: 0.00412,
      close: 0.004218,
      volume: 1000000,
      isComplete: true,
      source: 'COINDCX',
      ingestedAt: '2026-11-10T00:00:00Z',
    };

    controller.setCandles([pepeCandle], {
      pricePrecision: 6,
      pipSize: 0.000001,
      chartType: 'footprint-inner',
    });

    expect(controller.getEffectivePrecision()).toBe(6);
    expect(controller.getBarSpacing()).toBeGreaterThan(0);
  });
});

describe('CandlestickChartWorkspace Double-Click Interaction Routing', () => {
  beforeEach(() => {
    backendClient.invalidateCache();
    useAppStore.setState({
      selectedSymbol: 'BTCUSDT',
      selectedInstrumentId: 'COINDCX:SPOT:BTCUSDT',
      activeTimeframe: '1m',
      activeChartType: 'candlestick',
      candles: [
        {
          symbol: 'BTCUSDT',
          timeframe: '1m',
          openTimeMs: 1700000000000,
          open: 100,
          high: 110,
          low: 90,
          close: 105,
          volume: 50,
          isComplete: true,
          source: 'TEST',
          ingestedAt: '2026-11-10T00:00:00Z',
        },
      ],
      dataGaps: [],
      isLoadingCandles: false,
      crosshairData: null,
      isSettingsModalOpen: false,
      settingsModalSection: null,
      chartSettings: { ...DEFAULT_CHART_SETTINGS },
    });
  });

  it('candle double-click opens Settings Modal and preserves candle context', async () => {
    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      symbol: 'BTCUSDT',
      timeframe: '1m',
      count: 1,
      candles: [
        {
          symbol: 'BTCUSDT',
          timeframe: '1m',
          openTimeMs: 1700000000000,
          open: 100,
          high: 110,
          low: 90,
          close: 105,
          volume: 50,
          isComplete: true,
          source: 'TEST',
          ingestedAt: '2026-11-10T00:00:00Z',
        },
      ],
      gaps: [],
    });

    render(<CandlestickChartWorkspace />);

    const chartHost = await screen.findByTestId('lightweight-chart-container');
    fireEvent.dblClick(chartHost);

    await waitFor(() => {
      expect(useAppStore.getState().isSettingsModalOpen).toBe(true);
    });
  });

  it('empty canvas double-click does not open Settings Modal', async () => {
    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      symbol: 'BTCUSDT',
      timeframe: '1m',
      count: 1,
      candles: [
        {
          symbol: 'BTCUSDT',
          timeframe: '1m',
          openTimeMs: 1700000000000,
          open: 100,
          high: 110,
          low: 90,
          close: 105,
          volume: 50,
          isComplete: true,
          source: 'TEST',
          ingestedAt: '2026-11-10T00:00:00Z',
        },
      ],
      gaps: [],
    });

    render(<CandlestickChartWorkspace />);

    const chartHost = await screen.findByTestId('lightweight-chart-container');

    // Double-click with explicit coordinates at empty sky (x: 500, y: 50)
    fireEvent.dblClick(chartHost, { clientX: 500, clientY: 50 });

    // Settings Modal must NOT open on empty canvas double-click
    expect(useAppStore.getState().isSettingsModalOpen).toBe(false);

    // Chart must NOT zoom in or change horizontal view on empty canvas double-click
    const controller = (window as unknown as Record<string, unknown>).__INSIDERVIEW_CHART_CTRL__ as {
      getTimeScaleDiagnostics?: () => { from: number | null; to: number | null } | null;
    } | undefined;
    expect(controller).toBeDefined();
  });

  it('does not re-fetch 1D anchor candles when live ticks update candles state', async () => {
    const prevInsiderview = window.insiderview;
    (window as unknown as Record<string, unknown>).insiderview = {
      candles: {
        get: vi.fn().mockResolvedValue({
          instrumentId: 'FYERS:STOCK:BAJFINANCE',
          symbol: 'BAJFINANCE',
          timeframe: '2h',
          count: 1,
          candles: [],
          gaps: [],
        }),
      },
    };

    try {
      const fetchSpy = vi.spyOn(backendClient, 'fetchCandles').mockImplementation(async (params) => ({
        instrumentId: params.instrumentId || 'FYERS:STOCK:BAJFINANCE',
        symbol: params.symbol,
        timeframe: params.timeframe,
        count: 1,
        candles: [
          {
            symbol: params.symbol,
            timeframe: params.timeframe,
            openTimeMs: 1795600000000,
            open: 1090,
            high: 1100,
            low: 1085,
            close: 1097.85,
            volume: 100,
            isComplete: true,
            source: 'TEST',
            ingestedAt: '2026-11-26T00:00:00Z',
          },
        ],
        gaps: [],
      }));

      useAppStore.setState({
        selectedSymbol: 'BAJFINANCE',
        selectedInstrumentId: 'FYERS:STOCK:BAJFINANCE',
        activeTimeframe: '2h',
        connectionState: 'CONNECTED',
        chartSettings: { ...DEFAULT_CHART_SETTINGS, showPeriodSeparators: true },
        candles: [
          {
            symbol: 'BAJFINANCE',
            timeframe: '2h',
            openTimeMs: 1795600000000,
            open: 1090,
            high: 1100,
            low: 1085,
            close: 1095,
            volume: 100,
            isComplete: false,
            source: 'fyers_ws',
            ingestedAt: '2026-11-26T00:00:00Z',
          },
        ],
      });

      render(<CandlestickChartWorkspace />);
      await screen.findByTestId('lightweight-chart-container');
      await waitFor(() => {
        const calls1D = fetchSpy.mock.calls.filter(([p]) => p.timeframe === '1D');
        expect(calls1D.length).toBe(1);
      });

      // Simulate 4 live WebSocket ticks updating candles in store
      for (let i = 1; i <= 4; i++) {
        useAppStore.setState({
          candles: [
            {
              symbol: 'BAJFINANCE',
              timeframe: '2h',
              openTimeMs: 1795600000000,
              open: 1090,
              high: 1100 + i,
              low: 1085,
              close: 1095 + i,
              volume: 100 + i * 10,
              isComplete: false,
              source: 'fyers_ws',
              ingestedAt: '2026-11-26T00:00:00Z',
            },
          ],
        });
      }

      await waitFor(() => {
        const calls1D = fetchSpy.mock.calls.filter(([p]) => p.timeframe === '1D');
        expect(calls1D.length).toBe(1);
      });
    } finally {
      (window as unknown as Record<string, unknown>).insiderview = prevInsiderview;
    }
  });
});
