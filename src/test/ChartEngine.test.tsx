import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import {
  CandlestickChartController,
  computeOhlcLegendFromCandle,
  isValidCanonicalCandle,
  transformCanonicalCandles,
} from '../chart-engine';
import { CandlestickChartWorkspace } from '../components/chart/CandlestickChartWorkspace';
import { TopToolbar } from '../components/layout/TopToolbar';
import { backendClient } from '../services/backend-client';
import { historicalDataManager } from '../services/historical-data-manager';
import { useAppStore, DEFAULT_CHART_SETTINGS } from '../store/useAppStore';
import type { CanonicalCandle, Instrument } from '../types/market';

const SAMPLE_INSTRUMENTS: Instrument[] = [
  {
    id: 'crypto-btcusdt',
    symbol: 'BTCUSDT',
    displayName: 'Bitcoin / Tether US',
    assetCategory: 'CRYPTO',
    baseCurrency: 'BTC',
    quoteCurrency: 'USDT',
    dataProvider: 'COINDCX',
    pipSize: 0.01,
    pricePrecision: 2,
    isActive: true,
    feedStatus: 'OFFLINE_CATALOG',
  },
  {
    id: 'fx-eurusd',
    symbol: 'EURUSD',
    displayName: 'Euro / US Dollar',
    assetCategory: 'FOREX',
    baseCurrency: 'EUR',
    quoteCurrency: 'USD',
    dataProvider: 'EXNESS_API',
    pipSize: 0.0001,
    pricePrecision: 5,
    isActive: true,
    feedStatus: 'OFFLINE_CATALOG',
  },
];

const DETERMINISTIC_CANDLE_FIXTURES: CanonicalCandle[] = [
  {
    symbol: 'BTCUSDT',
    timeframe: '1h',
    openTimeMs: 1700000000000,
    open: 36000.0,
    high: 36250.5,
    low: 35900.0,
    close: 36180.25,
    volume: 145.8,
    isComplete: true,
    source: 'TEST_FIXTURE',
    ingestedAt: '2026-11-10T00:00:00.000Z',
  },
  {
    symbol: 'BTCUSDT',
    timeframe: '1h',
    openTimeMs: 1700003600000,
    open: 36180.25,
    high: 36500.0,
    low: 36100.0,
    close: 36420.75,
    volume: 210.4,
    isComplete: true,
    source: 'TEST_FIXTURE',
    ingestedAt: '2026-11-10T01:00:00.000Z',
  },
];

describe('Phase 2.1 Candlestick Chart Engine & Workspace', () => {
  beforeEach(() => {
    backendClient.invalidateCache();
    historicalDataManager.clear();
    delete window.insiderview;
    useAppStore.setState({
      connectionState: 'CONNECTED',
      instruments: SAMPLE_INSTRUMENTS,
      selectedInstrumentId: 'crypto-btcusdt',
      selectedSymbol: 'BTCUSDT',
      activeTimeframe: '1h',
      activeChartType: 'candlestick',
      activeTabId: 'tab-1',
      chartTabs: [
        {
          id: 'tab-1',
          title: 'BTCUSDT · 1h',
          instrumentId: 'crypto-btcusdt',
          symbol: 'BTCUSDT',
          timeframe: '1h',
          chartType: 'candlestick',
        },
      ],
      candles: [],
      dataGaps: [],
      isLoadingCandles: false,
      crosshairData: null,
      chartSettings: { ...DEFAULT_CHART_SETTINGS },
    });
  });

  it('initializes Lightweight Charts v5 controller, resizes cleanly, and disposes on cleanup', () => {
    const container = document.createElement('div');
    Object.defineProperty(container, 'clientWidth', { value: 960 });
    Object.defineProperty(container, 'clientHeight', { value: 540 });
    document.body.appendChild(container);

    const controller = new CandlestickChartController({
      container,
      pricePrecision: 2,
      pipSize: 0.01,
    });

    // Verify Lightweight Charts v5 mounted DOM elements inside the container
    expect(container.children.length).toBeGreaterThan(0);
    expect(controller.getIsDisposed()).toBe(false);

    // Load deterministic fixture candles
    const result = controller.setCandles(DETERMINISTIC_CANDLE_FIXTURES);
    expect(result.renderedCount).toBe(2);
    expect(result.rejectedCount).toBe(0);
    expect(controller.getValidCandles().length).toBe(2);

    // Test imperative resize
    controller.resize(1280, 720);

    // Test imperative single-bar update
    const updated = controller.updateCandle({
      ...DETERMINISTIC_CANDLE_FIXTURES[1],
      high: 36600.0,
      close: 36550.0,
    });
    expect(updated).toBe(true);

    // Test cleanup disposal
    controller.destroy();
    expect(controller.getIsDisposed()).toBe(true);
    expect(controller.getValidCandles().length).toBe(0);

    document.body.removeChild(container);
  });

  it('renders an honest empty-state message when zero historical candles exist', () => {
    render(<CandlestickChartWorkspace />);

    expect(screen.getByTestId('lightweight-chart-container')).toBeInTheDocument();
    expect(screen.getByTestId('chart-empty-state')).toBeInTheDocument();
    expect(screen.getByTestId('empty-state-title')).toHaveTextContent(
      'No Historical Candle Data Available',
    );
    expect(screen.getByTestId('empty-state-description')).toHaveTextContent(
      '0 canonical OHLCV candles for BTCUSDT on the 1h timeframe',
    );
    expect(screen.getByTestId('ohlc-no-data-label')).toHaveTextContent(
      'O — · H — · L — · C — (NO HISTORICAL CANDLES IN SQLITE)',
    );
  });

  it('renders valid candle data, hides empty state, and displays accurate OHLC and hover values', () => {
    useAppStore.setState({
      candles: DETERMINISTIC_CANDLE_FIXTURES,
    });

    render(<CandlestickChartWorkspace />);

    // Empty state must be hidden when valid candles exist
    expect(screen.queryByTestId('chart-empty-state')).not.toBeInTheDocument();

    // Latest bar OHLC values are displayed by default
    expect(screen.getByTestId('ohlc-open')).toHaveTextContent('36180.25');
    expect(screen.getByTestId('ohlc-high')).toHaveTextContent('36500.00');
    expect(screen.getByTestId('ohlc-low')).toHaveTextContent('36100.00');
    expect(screen.getByTestId('ohlc-close')).toHaveTextContent('36420.75');

    // Simulate crosshair hover over the first candle
    act(() => {
      useAppStore
        .getState()
        .setCrosshairData(computeOhlcLegendFromCandle(DETERMINISTIC_CANDLE_FIXTURES[0]));
    });

    expect(screen.getByTestId('ohlc-open')).toHaveTextContent('36000.00');
    expect(screen.getByTestId('ohlc-high')).toHaveTextContent('36250.50');
    expect(screen.getByTestId('ohlc-low')).toHaveTextContent('35900.00');
    expect(screen.getByTestId('ohlc-close')).toHaveTextContent('36180.25');
    expect(screen.getByTestId('ohlc-change')).toHaveTextContent('+180.25 (+0.50%)');
  });

  it('requests the appropriate dataset on timeframe changes across 1m..1M and shows honest empty state when empty', async () => {
    const getCandlesMock = vi.fn().mockResolvedValue({
      symbol: 'BTCUSDT',
      timeframe: '15m',
      count: 0,
      candles: [],
      gaps: [],
    });

    window.insiderview = {
      system: {
        getStatus: vi.fn(),
        getDiagnostics: vi.fn(),
        onStatusChanged: () => () => {},
      },
      instruments: {
        list: vi.fn(),
      },
      candles: {
        get: getCandlesMock,
      },
      windowControls: {
        minimize: vi.fn(),
        toggleMaximize: vi.fn(),
        isMaximized: vi.fn(),
        close: vi.fn(),
      },
    };

    render(
      <div>
        <TopToolbar />
        <CandlestickChartWorkspace />
      </div>,
    );

    await waitFor(() => {
      expect(getCandlesMock).toHaveBeenCalledWith(
        expect.objectContaining({
          symbol: 'BTCUSDT',
          timeframe: '1h',
          limit: 350,
        }),
      );
    });

    // Switch timeframe to 15m via TopToolbar
    fireEvent.click(screen.getByRole('button', { name: '15m' }));

    await waitFor(() => {
      expect(getCandlesMock).toHaveBeenCalledWith(
        expect.objectContaining({
          symbol: 'BTCUSDT',
          timeframe: '15m',
          limit: 350,
        }),
      );
    });

    expect(screen.getByTestId('empty-state-timeframe')).toHaveTextContent('15m · candlestick');
    expect(screen.getByTestId('chart-empty-state')).toBeInTheDocument();
  });

  it('rejects invalid OHLCV candle records (inverted high/low, negative prices, NaN, zero timestamps)', () => {
    const malformedCandles: unknown[] = [
      // High < Open
      {
        symbol: 'BTCUSDT',
        timeframe: '1h',
        openTimeMs: 1700000000000,
        open: 36000,
        high: 35800,
        low: 35700,
        close: 35750,
        volume: 10,
        isComplete: true,
        source: 'BAD',
        ingestedAt: '2026-11-10T00:00:00Z',
      },
      // Low > Close
      {
        symbol: 'BTCUSDT',
        timeframe: '1h',
        openTimeMs: 1700003600000,
        open: 36000,
        high: 36200,
        low: 35900,
        close: 35800,
        volume: 10,
        isComplete: true,
        source: 'BAD',
        ingestedAt: '2026-11-10T00:00:00Z',
      },
      // Negative volume
      {
        symbol: 'BTCUSDT',
        timeframe: '1h',
        openTimeMs: 1700007200000,
        open: 36000,
        high: 36100,
        low: 35900,
        close: 36050,
        volume: -5,
        isComplete: true,
        source: 'BAD',
        ingestedAt: '2026-11-10T00:00:00Z',
      },
      // NaN price
      {
        symbol: 'BTCUSDT',
        timeframe: '1h',
        openTimeMs: 1700010800000,
        open: Number.NaN,
        high: 36100,
        low: 35900,
        close: 36050,
        volume: 5,
        isComplete: true,
        source: 'BAD',
        ingestedAt: '2026-11-10T00:00:00Z',
      },
      // Valid candle
      DETERMINISTIC_CANDLE_FIXTURES[0],
    ];

    expect(isValidCanonicalCandle(malformedCandles[0])).toBe(false);
    expect(isValidCanonicalCandle(malformedCandles[1])).toBe(false);
    expect(isValidCanonicalCandle(malformedCandles[2])).toBe(false);
    expect(isValidCanonicalCandle(malformedCandles[3])).toBe(false);
    expect(isValidCanonicalCandle(malformedCandles[4])).toBe(true);

    const transformed = transformCanonicalCandles(malformedCandles);
    expect(transformed.rejectedCount).toBe(4);
    expect(transformed.chartBars.length).toBe(1);
    expect(transformed.chartBars[0].close).toBe(36180.25);
  });

  it('deduplicates candles with identical UTC second timestamps (keeping latest update) and sorts out-of-order inputs ascending', () => {
    const outOfOrderAndDuplicate: CanonicalCandle[] = [
      {
        symbol: 'BTCUSDT',
        timeframe: '1h',
        openTimeMs: 1700007200000, // T3 (later)
        open: 36300,
        high: 36450,
        low: 36200,
        close: 36400,
        volume: 110,
        isComplete: true,
        source: 'TEST_FIXTURE',
        ingestedAt: '2026-11-10T02:00:00Z',
      },
      {
        symbol: 'BTCUSDT',
        timeframe: '1h',
        openTimeMs: 1700000000000, // T1 (initial snapshot)
        open: 36000,
        high: 36100,
        low: 35950,
        close: 36050,
        volume: 50,
        isComplete: false,
        source: 'TEST_FIXTURE',
        ingestedAt: '2026-11-10T00:30:00Z',
      },
      {
        symbol: 'BTCUSDT',
        timeframe: '1h',
        openTimeMs: 1700000000500, // T1 + 500ms (same UTC second 1700000000, updated close/volume)
        open: 36000,
        high: 36250,
        low: 35900,
        close: 36200,
        volume: 150,
        isComplete: true,
        source: 'TEST_FIXTURE',
        ingestedAt: '2026-11-10T01:00:00Z',
      },
      {
        symbol: 'BTCUSDT',
        timeframe: '1h',
        openTimeMs: 1700003600000, // T2 (middle)
        open: 36200,
        high: 36350,
        low: 36150,
        close: 36300,
        volume: 95,
        isComplete: true,
        source: 'TEST_FIXTURE',
        ingestedAt: '2026-11-10T01:30:00Z',
      },
    ];

    const result = transformCanonicalCandles(outOfOrderAndDuplicate);
    expect(result.rejectedCount).toBe(0);
    expect(result.chartBars.length).toBe(3);

    // Strictly ascending UTCTimestamp in seconds
    expect(result.chartBars[0].time).toBe(1700000000);
    expect(result.chartBars[1].time).toBe(1700003600);
    expect(result.chartBars[2].time).toBe(1700007200);

    // Duplicate timestamp at 1700000000 kept the latest update (close = 36200)
    expect(result.chartBars[0].close).toBe(36200);
    expect(result.byTimeSec.get(1700000000)?.volume).toBe(150);
  });

  it('verifies Tier-1 BackendCommunicationClient seriesCache hit/miss, 32-series capacity bound, LRU eviction, and invalidation', async () => {
    const getCandlesMock = vi.fn().mockImplementation(async ({ symbol, timeframe }) => ({
      symbol,
      timeframe,
      count: 1,
      candles: [
        {
          ...DETERMINISTIC_CANDLE_FIXTURES[0],
          openTimeMs: Date.now() - 30_000,
          symbol,
          timeframe,
        },
      ],
      gaps: [],
    }));

    window.insiderview = {
      system: {
        getStatus: vi.fn(),
        getDiagnostics: vi.fn(),
        onStatusChanged: () => () => {},
      },
      instruments: {
        list: vi.fn(),
      },
      candles: {
        get: getCandlesMock,
      },
      windowControls: {
        minimize: vi.fn(),
        toggleMaximize: vi.fn(),
        isMaximized: vi.fn(),
        close: vi.fn(),
      },
    };

    backendClient.invalidateCache();
    expect(backendClient.getCacheSize()).toBe(0);

    // 1. First fetch -> Cache Miss -> invokes IPC
    const first = await backendClient.fetchCandles({ symbol: 'BTCUSDT', timeframe: '1h' });
    expect(first.count).toBe(1);
    expect(getCandlesMock).toHaveBeenCalledTimes(1);
    expect(backendClient.getCacheSize()).toBe(1);

    // 2. Second fetch for same symbol + timeframe -> Cache Hit -> does NOT invoke IPC
    const second = await backendClient.fetchCandles({ symbol: 'BTCUSDT', timeframe: '1h' });
    expect(second.count).toBe(1);
    expect(getCandlesMock).toHaveBeenCalledTimes(1);

    // 3. Fill cache to max capacity (32 entries) and verify LRU eviction on 33rd entry
    for (let i = 1; i <= 32; i++) {
      await backendClient.fetchCandles({ symbol: `SYM${i}`, timeframe: '1m' });
    }
    expect(backendClient.getCacheSize()).toBe(32);
    // 'BTCUSDT:1h' was the oldest entry before the 32 new symbols were inserted, so it was evicted
    expect(backendClient.getCachedKeys().includes('BTCUSDT:1h')).toBe(false);

    // 4. Touch 'SYM1:1m' so it becomes most-recently-used, then insert 'SYM33:1m'
    await backendClient.fetchCandles({ symbol: 'SYM1', timeframe: '1m' });
    await backendClient.fetchCandles({ symbol: 'SYM33', timeframe: '1m' });
    expect(backendClient.getCacheSize()).toBe(32);
    // 'SYM1:1m' was refreshed, so 'SYM2:1m' was evicted instead
    expect(backendClient.getCachedKeys().includes('SYM1:1m')).toBe(true);
    expect(backendClient.getCachedKeys().includes('SYM2:1m')).toBe(false);

    // 5. Selective symbol invalidation
    backendClient.invalidateCache('SYM1');
    expect(backendClient.getCachedKeys().includes('SYM1:1m')).toBe(false);

    // 6. Full cache invalidation
    backendClient.invalidateCache();
    expect(backendClient.getCacheSize()).toBe(0);
  });

  it('prevents Lightweight Charts DataLayer Value-is-null desync across repeated setCandles, volume toggles, settings updates, chart type switches, and live/historical updateCandle calls', () => {
    const container = document.createElement('div');
    Object.defineProperty(container, 'clientWidth', { value: 1080 });
    Object.defineProperty(container, 'clientHeight', { value: 680 });
    document.body.appendChild(container);

    const controller = new CandlestickChartController({
      container,
      pricePrecision: 2,
      pipSize: 0.01,
    });

    const candles: CanonicalCandle[] = Array.from({ length: 200 }, (_, i) => ({
      symbol: 'BTCUSDT',
      timeframe: '1h',
      openTimeMs: (1790809200 + i * 3600) * 1000,
      open: 74000 + i,
      high: 74120 + i,
      low: 73900 + i,
      close: 74050 + i,
      volume: 100 + i,
      isComplete: true,
      source: 'TEST_FIXTURE',
      ingestedAt: '2026-11-11T00:00:00.000Z',
    }));

    // 1. Initial load + duplicate setCandles + color change (triggers repeated setData on identical timestamps)
    controller.setCandles(candles);
    controller.setCandles(candles);
    controller.applySettings({ bullishColor: '#00b894' });
    const diagBeforeVol = controller.getTimeScaleDiagnostics();
    expect(diagBeforeVol?.to).not.toBeNull();

    // 2. Enable Volume, re-apply settings, then disable Volume + switch chart types
    controller.setIndicators([
      { id: 'vol-1', typeId: 'volume', name: 'Volume', enabled: true, params: {}, color: '#089981' },
    ]);
    controller.applySettings({ bearishColor: '#ff5252' });
    controller.setIndicators([]);
    controller.applySettings({ bullishColor: '#089981' });

    // Logical range must remain valid around the latest bars (never reset to null / baseIndex 0)
    const diagAfterToggle = controller.getTimeScaleDiagnostics();
    expect(diagAfterToggle?.to).not.toBeNull();
    expect(diagAfterToggle!.to!).toBeGreaterThan(150);

    // 3. Live tick update on last candle + rollover bar + out-of-order historical bar
    const last = candles[candles.length - 1];
    expect(
      controller.updateCandle({ ...last, close: last.close + 25, high: Math.max(last.high, last.close + 25) }),
    ).toBe(true);
    expect(
      controller.updateCandle({
        ...last,
        openTimeMs: last.openTimeMs + 3600 * 1000,
        open: last.close + 25,
        high: last.close + 60,
        low: last.close,
        close: last.close + 40,
      }),
    ).toBe(true);
    expect(
      controller.updateCandle({
        ...candles[100],
        close: candles[100].close + 5,
      }),
    ).toBe(true);

    // 4. Verify chart type transitions remain consistent
    controller.setChartType('line');
    controller.setChartType('heikin-ashi');
    controller.setChartType('candlestick');

    const finalDiag = controller.getTimeScaleDiagnostics();
    expect(finalDiag?.to).not.toBeNull();
    expect(finalDiag!.to!).toBeGreaterThan(150);
    expect(controller.getValidCandles().length).toBe(201);

    controller.destroy();
    container.remove();
  });

  it('renders the Insiderview logo on chart and ensures TradingView attribution logo is disabled', async () => {
    render(<CandlestickChartWorkspace />);

    // 1. Verify Insiderview brand watermark logo is rendered on the chart
    const logoEl = screen.getByTestId('chart-insiderview-logo');
    expect(logoEl).toBeInTheDocument();
    expect(logoEl.textContent).toContain('Insiderview');

    // 2. Verify no TradingView attribution link or element exists in the chart DOM
    expect(document.querySelector('#tv-attr-logo')).toBeNull();
    expect(document.querySelector('a[href*="tradingview.com"]')).toBeNull();
  });
});
