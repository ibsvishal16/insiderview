import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { TickMarkType, type UTCTimestamp } from '../tv-engine';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import {
  CandlestickChartController,
  DEFAULT_VISIBLE_BARS,
  calculateBollingerBands,
  calculateEmaPoints,
  calculateRsiPoints,
  calculateSmaPoints,
  calculateVwapPoints,
  formatBottomAxisTick,
  formatCrosshairAxisTime,
  snapPriceToNearestOhlc,
} from '../chart-engine';
import { backendClient } from '../services/backend-client';
import {
  DEFAULT_CHART_SETTINGS,
  DEFAULT_INDICATORS,
  DEFAULT_WORKSPACE_LAYOUT,
  useAppStore,
} from '../store/useAppStore';
import type { CanonicalCandle, Instrument } from '../types/market';
import { buildCanonicalTimeframe, parseTimeframeInput } from '../utils/timeframe';

const CATALOG: Instrument[] = [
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
    id: 'BINANCE:FUTURES:BTCUSDT',
    symbol: 'BTCUSDT',
    displayName: 'BTC / USDT Perpetual Futures',
    assetCategory: 'CRYPTO',
    baseCurrency: 'BTC',
    quoteCurrency: 'USDT',
    dataProvider: 'BINANCE',
    productType: 'FUTURES',
    providerSymbol: 'BTCUSDT',
    providerPair: 'BTCUSDT',
    marginCurrency: 'USDT',
    pipSize: 0.1,
    pricePrecision: 1,
    quantityPrecision: 3,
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
    feedStatus: 'CATALOG_ONLY',
  },
];

function makeCandles(count: number): CanonicalCandle[] {
  const baseMs = Date.UTC(2026, 10, 10, 0, 0, 0);
  const out: CanonicalCandle[] = [];
  for (let i = 0; i < count; i++) {
    const close = 100 + i * 2 + (i % 2 === 0 ? 1 : -0.5);
    out.push({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1h',
      openTimeMs: baseMs + i * 3_600_000,
      open: close - 1,
      high: close + 2,
      low: close - 2,
      close,
      volume: 10 + i,
      isComplete: true,
      source: 'BINANCE_SPOT_REST',
      ingestedAt: new Date(baseMs).toISOString(),
    });
  }
  return out;
}

describe('Phase 5 — TradingView-Inspired UI Redesign, Real Indicators & Drawing Controls', () => {
  let workspaceSaveSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    backendClient.invalidateCache();
    useAppStore.getState().clearAuthSessionAndResetWorkspace();
    useAppStore.setState({
      connectionState: 'CONNECTED',
      instruments: CATALOG,
      workspaceLayout: { ...DEFAULT_WORKSPACE_LAYOUT },
      indicators: DEFAULT_INDICATORS.map((i) => ({ ...i, params: { ...i.params } })),
      drawings: [],
      isHeaderSearchOpen: false,
    });

    workspaceSaveSpy = vi.fn().mockResolvedValue({ ok: true, key: 'workspace_profile', updatedAt: 'now' });

    window.insiderview = {
      system: {
        getStatus: vi.fn().mockResolvedValue({
          state: 'CONNECTED',
          port: 55100,
          uptimeSeconds: 15,
          database: {
            connected: true,
            path: 'market.sqlite3',
            journalMode: 'wal',
            foreignKeys: true,
            schemaVersion: '3',
            instrumentCount: 3,
          },
          lastCheckedAt: new Date().toISOString(),
          errorMessage: null,
        }),
        getDiagnostics: vi.fn().mockResolvedValue({ status: 'healthy' }),
        onStatusChanged: () => () => {},
      },
      instruments: {
        list: vi.fn().mockResolvedValue({ count: CATALOG.length, instruments: CATALOG }),
      },
      candles: {
        get: vi.fn().mockResolvedValue({
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          timeframe: '1h',
          count: 30,
          candles: makeCandles(30),
          gaps: [],
        }),
      },
      auth: {
        getSession: vi.fn().mockResolvedValue({
          ok: true,
          authenticated: true,
          rememberMe: true,
          user: {
            id: 'user-redesign',
            fullName: 'Maya Trader',
            email: 'maya@desk.io',
            termsAcceptedAt: '2026-11-10T18:00:00Z',
            termsVersion: '1.0',
            isActive: true,
            createdAt: '2026-11-10T18:00:00Z',
            updatedAt: '2026-11-10T18:00:00Z',
            lastLoginAt: '2026-11-10T18:00:00Z',
            version: 1,
          },
          workspace: {},
        }),
        login: vi.fn(),
        register: vi.fn(),
        logout: vi.fn().mockResolvedValue({ ok: true }),
        importLegacyWorkspace: vi.fn(),
      },
      workspace: {
        getAll: vi.fn().mockResolvedValue({ userId: 'user-redesign', settings: {} }),
        saveKey: workspaceSaveSpy,
      },
      windowControls: {
        minimize: vi.fn(),
        toggleMaximize: vi.fn(),
        isMaximized: vi.fn(),
        close: vi.fn(),
      },
    };
  });

  it('computes deterministic SMA, EMA, Bollinger Bands, VWAP, RSI math and Magnet OHLC snap', () => {
    const candles = makeCandles(30);
    const sma = calculateSmaPoints(candles, 5);
    const ema = calculateEmaPoints(candles, 5);
    const bb = calculateBollingerBands(candles, 10, 2);
    const vwap = calculateVwapPoints(candles);
    const rsi = calculateRsiPoints(candles, 14);

    expect(sma.length).toBe(26);
    expect(ema.length).toBe(26);
    expect(bb.basis.length).toBe(21);
    bb.basis.forEach((b, idx) => {
      expect(bb.upper[idx].value).toBeGreaterThanOrEqual(b.value);
      expect(bb.lower[idx].value).toBeLessThanOrEqual(b.value);
    });
    expect(vwap.length).toBe(30);
    expect(rsi.length).toBe(16);
    rsi.forEach((pt) => {
      expect(pt.value).toBeGreaterThanOrEqual(0);
      expect(pt.value).toBeLessThanOrEqual(100);
    });

    const targetTime = Math.floor(candles[0].openTimeMs / 1000);
    const snapped = snapPriceToNearestOhlc(candles[0].high - 0.1, targetTime, candles, 0.02);
    expect(snapped).toBe(candles[0].high);
  });

  it('supports Top Header search, provider badge, chart type favorites/Footprint guard, grouped/custom timeframes, and Light theme persistence', async () => {
    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('header-branding')).toBeInTheDocument();
    });

    // Provider badge starts on Binance Spot
    expect(screen.getByTestId('header-provider-badge')).toHaveTextContent('Binance·Spot');

    // Symbol Search shows both Binance Spot and Binance Futures
    fireEvent.click(screen.getByTestId('active-symbol-pill'));
    const searchInput = await screen.findByTestId('header-symbol-search-input');
    fireEvent.change(searchInput, { target: { value: 'BTCUSDT' } });
    expect(screen.getByTestId('header-search-result-BINANCE:SPOT:BTCUSDT')).toHaveTextContent('Binance Spot');
    expect(screen.getByTestId('header-search-result-BINANCE:FUTURES:BTCUSDT')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('header-search-result-BINANCE:SPOT:BTCUSDT'));
    expect(screen.getByTestId('header-provider-badge')).toHaveTextContent('Binance·Spot');

    // Chart Type Dropdown: Footprint enabled in Phase 6.2; favorite toggle updates quick strip
    fireEvent.click(screen.getByTestId('chart-type-dropdown-btn'));
    expect(screen.getByTestId('chart-type-menu-option-footprint')).toBeEnabled();
    expect(screen.getByTestId('chart-type-btn-renko')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('chart-type-star-renko'));
    expect(screen.queryByTestId('chart-type-btn-renko')).not.toBeInTheDocument();

    // Timeframe Dropdown: 3m, 2h, 15m are all enabled; custom timeframe number + unit builder
    fireEvent.click(screen.getByTestId('timeframe-dropdown-btn'));
    expect(screen.getByTestId('tf-option-3m')).not.toBeDisabled();
    expect(screen.getByTestId('tf-option-2h')).not.toBeDisabled();
    expect(screen.getByTestId('tf-option-15m')).not.toBeDisabled();

    fireEvent.change(screen.getByTestId('custom-tf-number'), { target: { value: '2' } });
    fireEvent.change(screen.getByTestId('custom-tf-unit'), { target: { value: 'h' } });
    fireEvent.click(screen.getByTestId('custom-tf-submit'));
    expect(useAppStore.getState().activeTimeframe).toBe('2h');
    expect(screen.getByTestId('remove-custom-tf-2h')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('remove-custom-tf-2h'));
    expect(screen.queryByTestId('remove-custom-tf-2h')).not.toBeInTheDocument();

    // Favoriting all 13 grouped timeframes + 1 custom timeframe must render ALL 14 pills inside header quick strip
    const extraFavs = ['3m', '5m', '30m', '2h', '6h', '12h', '1W', '1M'];
    for (const tf of extraFavs) {
      fireEvent.click(screen.getByTestId(`tf-star-${tf}`));
    }
    fireEvent.change(screen.getByTestId('custom-tf-number'), { target: { value: '3' } });
    fireEvent.change(screen.getByTestId('custom-tf-unit'), { target: { value: 'h' } });
    fireEvent.click(screen.getByTestId('custom-tf-submit'));
    const favStrip = screen.getByTestId('favorite-timeframes-strip');
    expect(favStrip.className).toContain('tf-quick-access-strip');
    expect(favStrip.querySelectorAll('button')).toHaveLength(14);

    fireEvent.click(screen.getByTestId('tf-option-15m'));

    // Top-right User Profile -> Light Theme + Profile Dock View
    fireEvent.click(screen.getByTestId('titlebar-user-badge'));
    fireEvent.click(screen.getByTestId('profile-sub-theme'));
    fireEvent.click(screen.getByTestId('theme-option-light'));
    expect(screen.getByTestId('insiderview-app-shell').getAttribute('data-theme')).toBe('light');

    await waitFor(
      () => {
        expect(workspaceSaveSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            key: 'workspace_profile',
            value: expect.objectContaining({ theme: 'light' }),
          }),
        );
      },
      { timeout: 1500 },
    );

    fireEvent.click(screen.getByTestId('titlebar-user-badge'));
    fireEvent.click(screen.getByTestId('menu-profile-btn'));
    expect(screen.getByTestId('profile-account-panel')).toHaveTextContent('maya@desk.io');
    fireEvent.click(screen.getByTestId('profile-back-btn'));
    expect(screen.getByTestId('watchlist-visible-count')).toBeInTheDocument();
    expect(screen.queryByTestId('watchlist-search-input')).not.toBeInTheDocument();
  });

  it('enforces Drawing-only Left Toolbar and supports Right Dock multi-watchlist rename/delete + real Indicators management', async () => {
    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('left-drawing-toolbar')).toBeInTheDocument();
    });

    // Left panel is strictly drawing-only
    expect(screen.queryByTestId('left-market-panel')).not.toBeInTheDocument();

    // Lines flyout, Magnet, Lock, Hide controls
    fireEvent.click(screen.getByTestId('drawing-tool-lines-trigger'));
    fireEvent.click(screen.getByTestId('drawing-line-option-hline'));
    expect(useAppStore.getState().activeDrawingTool).toBe('hline');

    fireEvent.click(screen.getByTestId('drawing-toggle-magnet'));
    fireEvent.click(screen.getByTestId('drawing-toggle-lock'));
    fireEvent.click(screen.getByTestId('drawing-toggle-hide'));
    expect(useAppStore.getState().magnetEnabled).toBe(true);
    expect(useAppStore.getState().drawingsLocked).toBe(true);
    expect(useAppStore.getState().drawingsHidden).toBe(true);

    // Watchlist Create -> Rename -> Delete
    fireEvent.click(screen.getByTestId('new-watchlist-btn'));
    fireEvent.change(screen.getByTestId('new-watchlist-input'), { target: { value: 'Momentum' } });
    fireEvent.click(screen.getByTestId('new-watchlist-submit'));
    const wlCountAfterCreate = useAppStore.getState().watchlists.length;
    expect(useAppStore.getState().watchlists[wlCountAfterCreate - 1].name).toBe('Momentum');

    fireEvent.click(screen.getByTestId('rename-watchlist-btn'));
    fireEvent.change(screen.getByTestId('rename-watchlist-input'), { target: { value: 'Swing Core' } });
    fireEvent.click(screen.getByTestId('rename-watchlist-submit'));
    expect(useAppStore.getState().watchlists[wlCountAfterCreate - 1].name).toBe('Swing Core');

    fireEvent.click(screen.getByTestId('delete-watchlist-btn'));
    expect(useAppStore.getState().watchlists.length).toBe(wlCountAfterCreate - 1);

    // Indicators modal: add BB & SMA, configure parameter, toggle & remove
    fireEvent.click(screen.getByTestId('header-indicators-btn'));
    fireEvent.click(await screen.findByTestId('indicators-pill-indicators'));
    fireEvent.click(screen.getByTestId('script-row-bb'));
    const addedBb = useAppStore.getState().indicators.find((i) => i.typeId === 'bb');
    expect(addedBb).toBeDefined();
    expect(addedBb?.enabled).toBe(true);

    act(() => {
      useAppStore.getState().updateIndicatorParams(addedBb!.id, { period: 30 });
    });
    expect(
      useAppStore.getState().indicators.find((i) => i.id === addedBb!.id)?.params.period,
    ).toBe(30);

    act(() => {
      useAppStore.getState().removeIndicator(addedBb!.id);
    });
    expect(useAppStore.getState().indicators.find((i) => i.id === addedBb!.id)).toBeUndefined();
  });

  it('registers single non-passive wheel zoom listener, removes floating zoom HUD, and supports pointer-centered wheel zoom', async () => {
    const addSpy = vi.spyOn(HTMLElement.prototype, 'addEventListener');
    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('lightweight-chart-container')).toBeInTheDocument();
    });

    expect(screen.queryByTestId('chart-zoom-controls')).not.toBeInTheDocument();
    expect(screen.queryByTestId('chart-zoom-in-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('chart-zoom-out-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('chart-zoom-reset-btn')).not.toBeInTheDocument();

    const wheelCalls = addSpy.mock.calls.filter(([evt]) => evt === 'wheel');
    expect(wheelCalls.length).toBeGreaterThanOrEqual(1);
    const hasNonPassive = wheelCalls.some(
      ([, , opts]) => typeof opts === 'object' && opts !== null && (opts as AddEventListenerOptions).passive === false,
    );
    expect(hasNonPassive).toBe(true);

    // Wheel zoom continues working even with an active drawing tool (Price Range from Trade Position menu)
    fireEvent.click(screen.getByTestId('drawing-tool-pos-trigger'));
    fireEvent.click(screen.getByTestId('drawing-pos-option-measure'));

    // Wheel dispatch directly on wrapper container should call preventDefault cleanly
    const wrapper = screen.getByTestId('lightweight-chart-container').parentElement!;
    const wheelEvt = new WheelEvent('wheel', {
      deltaY: -120,
      bubbles: true,
      cancelable: true,
    });
    wrapper.dispatchEvent(wheelEvt);
    expect(wheelEvt.defaultPrevented).toBe(true);
    addSpy.mockRestore();
  });

  it('supports two-click trendline state, Escape cancellation, Delete Selected & Delete All confirmation, independent Grid toggles, Remove All Indicators, and Volume via Indicators', async () => {
    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('lightweight-chart-container')).toBeInTheDocument();
    });

    // Feature 6: Default volume histogram is disabled cleanly
    expect(DEFAULT_CHART_SETTINGS.showVolume).toBe(false);
    expect(useAppStore.getState().chartSettings.showVolume).toBe(false);
    expect(
      useAppStore.getState().indicators.some((i) => i.typeId === 'volume'),
    ).toBe(false);

    // Feature 3: Independent Grid toggles (Master, Horizontal, Vertical) persist per user
    fireEvent.click(screen.getByTestId('titlebar-user-badge'));
    fireEvent.click(screen.getByTestId('menu-chart-settings-btn'));
    fireEvent.click(await screen.findByTestId('settings-nav-scales'));
    expect(screen.getByTestId('setting-show-grid')).toBeChecked();
    expect(screen.getByTestId('setting-show-horizontal-grid')).toBeChecked();
    expect(screen.getByTestId('setting-show-vertical-grid')).toBeChecked();

    fireEvent.click(screen.getByTestId('setting-show-horizontal-grid'));
    fireEvent.click(screen.getByTestId('setting-show-vertical-grid'));
    expect(useAppStore.getState().chartSettings.showHorizontalGrid).toBe(false);
    expect(useAppStore.getState().chartSettings.showVerticalGrid).toBe(false);
    await waitFor(() => {
      expect(workspaceSaveSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          key: 'chart_settings',
          value: expect.objectContaining({
            showGrid: true,
            showHorizontalGrid: false,
            showVerticalGrid: false,
            showVolume: false,
          }),
        }),
      );
    });
    fireEvent.click(screen.getByTestId('setting-done-btn'));

    // Feature 2: Reset chart preserves instrument, chartType, timeframe, and candle count
    const candleCountBeforeReset = useAppStore.getState().candles.length;
    const chartCanvasArea = screen.getByTestId('chart-drawings-svg').parentElement!;
    Object.defineProperty(chartCanvasArea, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ left: 100, top: 60, right: 980, bottom: 620, width: 880, height: 560, x: 100, y: 60, toJSON: () => ({}) }),
    });
    fireEvent.contextMenu(chartCanvasArea, { clientX: 300, clientY: 220 });
    fireEvent.click(screen.getByTestId('ctx-reset-chart'));
    expect(useAppStore.getState().selectedInstrumentId).toBe('BINANCE:SPOT:BTCUSDT');
    expect(useAppStore.getState().activeTimeframe).toBe('1h');
    expect(useAppStore.getState().candles.length).toBe(candleCountBeforeReset);

    // Feature 4: Drawing selection, Delete Selected & Delete All confirmation dialog (preserving candles)
    act(() => {
      useAppStore.getState().addDrawing({
        id: 'drw-t1',
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        tool: 'trendline',
        points: [
          { timeSec: Math.floor(makeCandles(5)[0].openTimeMs / 1000), price: 102 },
          { timeSec: Math.floor(makeCandles(5)[4].openTimeMs / 1000), price: 108 },
        ],
        color: '#2962FF',
        createdAtMs: Date.now(),
      });
      useAppStore.getState().addDrawing({
        id: 'drw-t2',
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        tool: 'hline',
        points: [{ timeSec: Math.floor(makeCandles(5)[2].openTimeMs / 1000), price: 105 }],
        color: '#2962FF',
        createdAtMs: Date.now(),
      });
      useAppStore.getState().setSelectedDrawingId('drw-t1');
    });

    expect(useAppStore.getState().drawings.length).toBe(2);
    fireEvent.click(screen.getByTestId('drawing-action-delete-selected'));
    expect(useAppStore.getState().drawings.map((d) => d.id)).toEqual(['drw-t2']);

    // Delete drawings via toolbar delete menu
    fireEvent.click(screen.getByTestId('drawing-action-delete'));
    fireEvent.click(screen.getByTestId('drawing-delete-drawings-btn'));
    expect(useAppStore.getState().drawings.length).toBe(0);
    expect(useAppStore.getState().candles.length).toBe(candleCountBeforeReset);

    // Feature 5 & 6: Add EMA, RSI, and Volume manually via Indicators, remove one, then Remove All
    act(() => {
      useAppStore.setState({
        indicators: [
          { id: 'ema20', typeId: 'ema', name: 'EMA (20)', enabled: false, params: { period: 20 }, color: '#2962ff' },
          { id: 'rsi14', typeId: 'rsi', name: 'RSI (14)', enabled: false, params: { period: 14 }, color: '#ab47bc' },
        ],
      });
    });
    fireEvent.click(screen.getByTestId('header-indicators-btn'));
    fireEvent.click(screen.getByTestId('indicators-pill-indicators'));
    fireEvent.click(screen.getByTestId('script-row-volume'));
    expect(useAppStore.getState().indicators.some((i) => i.typeId === 'volume' && i.enabled)).toBe(true);

    // Remove individual indicator (ema20) leaves rsi14 and volume intact
    act(() => {
      useAppStore.getState().removeIndicator('ema20');
    });
    expect(useAppStore.getState().indicators.some((i) => i.id === 'ema20')).toBe(false);
    expect(useAppStore.getState().indicators.some((i) => i.id === 'rsi14')).toBe(true);

    // Clear All
    act(() => {
      useAppStore.getState().clearAllIndicators();
    });
    expect(useAppStore.getState().indicators.length).toBe(0);
    expect(useAppStore.getState().chartSettings.showHorizontalGrid).toBe(false);
  });

  it('moves Volume beside LIVE WS, removes OHLC timestamp/UTC, formats weekday+date ticks, and clips drawings strictly inside plot bounds', async () => {
    render(<App />);
    await waitFor(() => {
      expect(screen.getByTestId('ohlc-close')).toBeInTheDocument();
    });

    act(() => {
      useAppStore.getState().setStreamStatus('CONNECTED', 'btcusdt@trade');
    });

    // Bottom volume histogram series stays OFF by default
    expect(useAppStore.getState().chartSettings.showVolume).toBe(false);

    // Timestamp & UTC label removed from OHLC header
    expect(screen.queryByTestId('ohlc-timestamp')).not.toBeInTheDocument();
    expect(screen.getByTestId('chart-ohlc-header').textContent).not.toContain('UTC');

    // Volume is removed from OHLC row, displays only value + unit (no Spot Base Asset / [PARTIAL]), inside chart-status-volume-group
    const statusVolGroup = screen.getByTestId('chart-status-volume-group');
    const ohlcLegendRow = screen.getByTestId('ohlc-legend-values');
    const streamBadge = screen.getByTestId('chart-stream-badge');
    const volumeReadout = screen.getByTestId('ohlc-volume');
    expect(statusVolGroup.contains(streamBadge)).toBe(true);
    expect(statusVolGroup.contains(volumeReadout)).toBe(true);
    expect(ohlcLegendRow.contains(volumeReadout)).toBe(false);
    expect(volumeReadout.textContent).toMatch(/^\d+\.\d{2} BTC$/);
    expect(volumeReadout.textContent).not.toContain('Spot Base Asset');
    expect(volumeReadout.textContent).not.toContain('[PARTIAL]');

    // OHLC header stays strictly O/H/L/C + change when crosshair moves over a candle (NO weekday or timestamp in header)
    expect(screen.queryByTestId('ohlc-crosshair-datetime')).not.toBeInTheDocument();
    const wedMs = Date.UTC(2026, 10, 11, 14, 30, 0);
    act(() => {
      useAppStore.getState().setCrosshairData({
        timeMs: wedMs,
        open: 75000,
        high: 75200,
        low: 74900,
        close: 75150,
        volume: 42.5,
        change: 150,
        changePercent: 0.2,
        isBullish: true,
      });
    });
    expect(screen.queryByTestId('ohlc-crosshair-datetime')).not.toBeInTheDocument();
    const headerTextDuringCrosshair = screen.getByTestId('chart-ohlc-header').textContent ?? '';
    expect(headerTextDuringCrosshair).not.toMatch(/Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday/);
    expect(screen.getByTestId('ohlc-close')).toHaveTextContent('75150.00');
    act(() => {
      useAppStore.getState().setCrosshairData(null);
    });

    // When candle volume is unavailable, displays N/A without fabricating
    act(() => {
      useAppStore.setState({ candles: [], latestLiveCandle: null });
    });
    expect(screen.getByTestId('ohlc-volume')).toHaveTextContent('N/A');

    // Restore candles & check SVG overlay clipPath bounded strictly to plot area
    act(() => {
      useAppStore.setState({ candles: makeCandles(12), latestLiveCandle: null });
    });
    const svg = screen.getByTestId('chart-drawings-svg');
    const clipRect = svg.querySelector('#chart-plot-clip rect');
    expect(clipRect).not.toBeNull();
    const clippedGroup = svg.querySelector('g[clip-path="url(#chart-plot-clip)"]');
    expect(clippedGroup).not.toBeNull();

    // Persistent bottom axis does NOT display weekday names; crosshair axis formatter shows 'Mon 4 Nov 12:00' format in UTC
    const mon4Nov = Math.floor(Date.UTC(2024, 10, 4, 12, 0, 0) / 1000) as UTCTimestamp;
    const monJul = Math.floor(Date.UTC(2026, 6, 20, 12, 20, 0) / 1000) as UTCTimestamp;
    const tueJul = Math.floor(Date.UTC(2026, 6, 21, 14, 30, 0) / 1000) as UTCTimestamp;
    const wedJul = Math.floor(Date.UTC(2026, 6, 22, 9, 45, 0) / 1000) as UTCTimestamp;
    const thuJul = Math.floor(Date.UTC(2026, 6, 23, 16, 10, 0) / 1000) as UTCTimestamp;
    expect(formatBottomAxisTick(monJul, TickMarkType.DayOfMonth)).toBe('20');
    expect(formatBottomAxisTick(tueJul, TickMarkType.DayOfMonth)).toBe('21');
    expect(formatBottomAxisTick(wedJul, TickMarkType.DayOfMonth)).toBe('22');
    expect(formatBottomAxisTick(tueJul, TickMarkType.Time)).toBe('14:30');
    expect(formatBottomAxisTick(monJul, TickMarkType.Month)).toBe('Jul');
    expect(formatBottomAxisTick(monJul, TickMarkType.Year)).toBe('2026');
    expect(formatCrosshairAxisTime(mon4Nov)).toBe('Mon 4 Nov 12:00');
    expect(formatCrosshairAxisTime(monJul)).toBe('Mon 20 Jul 12:20');
    expect(formatCrosshairAxisTime(tueJul)).toBe('Tue 21 Jul 14:30');
    expect(formatCrosshairAxisTime(wedJul)).toBe('Wed 22 Jul 09:45');
    expect(formatCrosshairAxisTime(thuJul)).toBe('Thu 23 Jul 16:10');
    expect(DEFAULT_VISIBLE_BARS).toBe(210);

    // Controller coordinate mapping, initial 80-candle viewport, and anchor-preserving resetView (Case A & Case B)
    const container = document.createElement('div');
    Object.defineProperty(container, 'clientWidth', { value: 900 });
    Object.defineProperty(container, 'clientHeight', { value: 520 });
    const controller = new CandlestickChartController({ container });
    const longCandles = makeCandles(250);
    controller.setCandles(longCandles, { pricePrecision: 2, pipSize: 0.01 });
    await new Promise((r) => setTimeout(r, 40));

    // Initial view shows ~110 visible candles without truncating 250 historical candles
    const initDiag = controller.getTimeScaleDiagnostics();
    expect(initDiag).not.toBeNull();
    expect((initDiag!.to ?? 0) - (initDiag!.from ?? 0) + 1).toBeCloseTo(
      DEFAULT_VISIBLE_BARS,
      0,
    );

    // Case A: Historical pan/zoom + active crosshair anchor reset keeps anchor at same horizontal coordinate & does NOT jump to latest bar
    const bounds = controller.getPlotAreaBounds();
    expect(bounds.width).toBeGreaterThan(0);
    expect(bounds.height).toBeGreaterThan(0);
    expect(controller.coordinateToPoint(bounds.width + 25, bounds.height * 0.5)).toBeNull();
    expect(controller.coordinateToPoint(bounds.width * 0.5, bounds.height + 20)).toBeNull();
    expect(controller.coordinateToPoint(-5, bounds.height * 0.5)).toBeNull();

    await act(async () => {
      controller.panByPixels(-900);
      await new Promise((r) => setTimeout(r, 35));
      controller.zoomIn(bounds.width * 0.4);
      await new Promise((r) => setTimeout(r, 35));
    });

    // Case A: Pan/zoom into history + pass hovered candle anchor -> Reset Chart ALWAYS restores the fixed 110-candle latest view
    const midHistDiag = controller.getTimeScaleDiagnostics()!;
    const visibleHistIdx = Math.max(
      0,
      Math.min(
        longCandles.length - 1,
        Math.round(midHistDiag.from! + (midHistDiag.to! - midHistDiag.from!) * 0.38),
      ),
    );
    const anchorCandleSec = Math.floor(longCandles[visibleHistIdx].openTimeMs / 1000);
    const latestCandle = longCandles[longCandles.length - 1];
    const latestCandleSec = Math.floor(latestCandle.openTimeMs / 1000);
    const beforePt = controller.pointToCoordinate(
      anchorCandleSec,
      longCandles[visibleHistIdx].close,
    );
    expect(beforePt).not.toBeNull();
    const preResetX = beforePt!.x;
    const caseAResult = await controller.resetView({
      timeSec: anchorCandleSec,
      x: preResetX,
    });

    expect(caseAResult).not.toBeNull();
    expect(caseAResult!.mode).toBe('center');
    expect(caseAResult!.anchorLogical).toBe(longCandles.length - 1);
    expect(caseAResult!.anchorTimeSec).toBe(latestCandleSec);
    expect(caseAResult!.actualVisibleCount).toBeCloseTo(DEFAULT_VISIBLE_BARS, 0);
    expect(Math.abs(caseAResult!.centerErrorPx)).toBeLessThanOrEqual(2);
    expect(caseAResult!.priceRangeAfter).not.toBeNull();
    const afterPt = controller.pointToCoordinate(
      latestCandleSec,
      latestCandle.close,
    );
    expect(afterPt).not.toBeNull();
    expect(Math.abs(afterPt!.x - caseAResult!.anchorX)).toBeLessThanOrEqual(2);
    const afterCaseADiag = controller.getTimeScaleDiagnostics();
    expect((afterCaseADiag!.to ?? 0) - (afterCaseADiag!.from ?? 0) + 1).toBeCloseTo(
      DEFAULT_VISIBLE_BARS,
      0,
    );
    expect(afterCaseADiag!.from).toBe(initDiag!.from);
    expect(afterCaseADiag!.to).toBe(initDiag!.to);

    // Repeating reset 10x stays at exact fixed latest-candle position regardless of cursor anchor
    for (let rep = 0; rep < 10; rep++) {
      const repRes = await controller.resetView(null);
      expect(repRes).not.toBeNull();
      expect(repRes!.anchorLogical).toBe(longCandles.length - 1);
      expect(repRes!.anchorX).toBe(caseAResult!.anchorX);
      expect(Math.abs(repRes!.centerErrorPx)).toBeLessThanOrEqual(2);
    }

    // Case B: Without active crosshair after pan/zoom -> reset places chart back at the identical fixed latest-110-candle view
    controller.panByPixels(-300);
    await new Promise((r) => setTimeout(r, 35));
    controller.zoomIn(bounds.width * 0.5);
    await new Promise((r) => setTimeout(r, 35));
    const caseBResult = await controller.resetView(null);

    expect(caseBResult).not.toBeNull();
    expect(caseBResult!.mode).toBe('center');
    expect(caseBResult!.anchorLogical).toBe(longCandles.length - 1);
    expect(caseBResult!.actualVisibleCount).toBeCloseTo(DEFAULT_VISIBLE_BARS, 0);
    expect(Math.abs(caseBResult!.centerErrorPx)).toBeLessThanOrEqual(2);
    expect(caseBResult!.anchorX).toBe(caseAResult!.anchorX);
    const afterCaseBDiag = controller.getTimeScaleDiagnostics();
    expect((afterCaseBDiag!.to ?? 0) - (afterCaseBDiag!.from ?? 0) + 1).toBeCloseTo(
      DEFAULT_VISIBLE_BARS,
      0,
    );
    expect(afterCaseBDiag!.from).toBe(initDiag!.from);
    expect(afterCaseBDiag!.to).toBe(initDiag!.to);

    controller.destroy();
  });

  it('positions Right Dock tabs on a far-right vertical rail with no standalone collapse button and toggles via tab clicks', async () => {
    render(<App />);
    await waitFor(() => {
      expect(screen.getByTestId('right-vertical-rail')).toBeInTheDocument();
    });

    const dockAside = screen.getByTestId('right-watchlist');
    const dockContent = screen.getByTestId('right-dock-content');
    const rail = screen.getByTestId('right-vertical-rail');

    // Content comes on the left, vertical rail sits on the far right edge inside aside
    expect(
      Boolean(dockContent.compareDocumentPosition(rail) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);
    expect(dockAside.querySelector('.dock-tabs-header')).toBeNull();
    expect(screen.queryByTestId('watchlist-collapse-btn')).not.toBeInTheDocument();

    const buttons = Array.from(rail.querySelectorAll('button')).map((b) =>
      b.getAttribute('data-testid'),
    );
    expect(buttons).toEqual([
      'right-dock-tab-watchlist',
      'right-dock-tab-orderbook',
      'right-dock-tab-timesales',
      'right-dock-tab-alerts',
      'right-dock-tab-calendar',
      'right-dock-tab-cot',
      'chart-layers-dropdown-btn',
      'right-dock-tab-pulse',
      'right-dock-tab-objects',
      'right-dock-tab-custom-script',
      'right-dock-tab-ai-assistant',
      'right-rail-collapse-btn',
    ]);

    // Resize width -> click active Watchlist tab to collapse -> click Alerts to expand & restore width
    act(() => {
      useAppStore.getState().setWatchlistWidth(380);
    });
    expect(screen.getByTestId('right-watchlist-shell').style.width).toBe('380px');

    fireEvent.click(screen.getByTestId('right-dock-tab-watchlist'));
    expect(screen.queryByTestId('right-dock-content')).not.toBeInTheDocument();
    expect(screen.getByTestId('right-watchlist').getAttribute('data-collapsed')).toBe('true');
    expect(screen.getByTestId('right-vertical-rail')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('right-dock-tab-alerts'));
    expect(screen.getByTestId('right-dock-content')).toBeInTheDocument();
    expect(screen.getByTestId('right-watchlist-shell').style.width).toBe('380px');
    expect(screen.getByTestId('right-dock-panel-header')).toHaveTextContent('Alerts');

    // Clicking active Alerts tab again collapses dock; clicking Watchlist expands directly to Watchlist
    fireEvent.click(screen.getByTestId('right-dock-tab-alerts'));
    expect(screen.getByTestId('right-watchlist').getAttribute('data-collapsed')).toBe('true');
    fireEvent.click(screen.getByTestId('right-dock-tab-watchlist'));
    expect(screen.getByTestId('right-dock-panel-header')).toHaveTextContent('Watchlist');
    expect(screen.getByTestId('right-watchlist-shell').style.width).toBe('380px');
  });

  it('opens a custom right-click Chart Context Menu inside plot bounds with Reset, persisted Grid toggles, Drawing/Indicator deletions, confirmations, and Escape dismissal', async () => {
    render(<App />);
    await waitFor(() => {
      expect(screen.getByTestId('lightweight-chart-container')).toBeInTheDocument();
    });

    const chartCanvasArea = screen.getByTestId('chart-drawings-svg').parentElement!;
    Object.defineProperty(chartCanvasArea, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        left: 100,
        top: 60,
        right: 980,
        bottom: 620,
        width: 880,
        height: 560,
        x: 100,
        y: 60,
        toJSON: () => ({}),
      }),
    });

    // Right-click outside plot bounds (e.g. near far right price scale / below bottom time axis) does NOT open menu
    fireEvent.contextMenu(chartCanvasArea, { clientX: 970, clientY: 300 });
    expect(screen.queryByTestId('chart-context-menu')).not.toBeInTheDocument();

    // Seed a selected drawing and selected indicator so conditional items appear
    act(() => {
      useAppStore.getState().addDrawing({
        id: 'ctx-drw-1',
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        tool: 'hline',
        points: [{ timeSec: Math.floor(makeCandles(5)[1].openTimeMs / 1000), price: 102 }],
        color: '#2962FF',
        createdAtMs: Date.now(),
      });
      useAppStore.setState({
        indicators: [
          { id: 'ema20', typeId: 'ema', name: 'EMA (20)', enabled: true, params: { period: 20 }, color: '#2962ff' },
          { id: 'rsi14', typeId: 'rsi', name: 'RSI (14)', enabled: false, params: { period: 14 }, color: '#ab47bc' },
        ],
      });
      useAppStore.getState().setSelectedDrawingId('ctx-drw-1');
      useAppStore.getState().setSelectedIndicatorId('ema20');
    });

    // Right-click inside plot bounds opens menu
    fireEvent.contextMenu(chartCanvasArea, { clientX: 300, clientY: 220 });
    expect(screen.getByTestId('chart-context-menu')).toBeInTheDocument();
    expect(screen.getByTestId('ctx-reset-chart')).toBeInTheDocument();
    expect(screen.getByTestId('ctx-delete-selected-drawing')).toBeInTheDocument();
    expect(screen.getByTestId('ctx-remove-selected-indicator')).toBeInTheDocument();

    // Trading options are positioned at the bottom (last) of the context menu
    const buyLimitOption = screen.queryByTestId('ctx-trade-buy-limit');
    if (buyLimitOption) {
      const resetBtn = screen.getByTestId('ctx-reset-chart');
      expect(resetBtn.compareDocumentPosition(buyLimitOption) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }

    // Grid toggles update store + persist via IPC (and close menu after each selection)
    fireEvent.click(screen.getByTestId('ctx-toggle-horizontal-grid'));
    expect(useAppStore.getState().chartSettings.showHorizontalGrid).toBe(false);
    expect(screen.queryByTestId('chart-context-menu')).not.toBeInTheDocument();

    fireEvent.contextMenu(chartCanvasArea, { clientX: 300, clientY: 220 });
    fireEvent.click(screen.getByTestId('ctx-toggle-vertical-grid'));
    expect(useAppStore.getState().chartSettings.showVerticalGrid).toBe(false);

    fireEvent.contextMenu(chartCanvasArea, { clientX: 300, clientY: 220 });
    fireEvent.click(screen.getByTestId('ctx-toggle-master-grid'));
    expect(useAppStore.getState().chartSettings.showGrid).toBe(false);

    // Delete Selected Drawing works cleanly
    fireEvent.contextMenu(chartCanvasArea, { clientX: 300, clientY: 220 });
    fireEvent.click(screen.getByTestId('ctx-delete-selected-drawing'));
    expect(useAppStore.getState().drawings.some((d) => d.id === 'ctx-drw-1')).toBe(false);

    fireEvent.contextMenu(chartCanvasArea, { clientX: 300, clientY: 220 });
    expect(screen.queryByTestId('ctx-delete-selected-drawing')).not.toBeInTheDocument();

    // Remove Selected Indicator & Remove All Indicators directly without confirmation
    fireEvent.click(screen.getByTestId('ctx-remove-selected-indicator'));
    expect(useAppStore.getState().indicators.some((i) => i.id === 'ema20')).toBe(false);

    fireEvent.contextMenu(chartCanvasArea, { clientX: 300, clientY: 220 });
    expect(screen.queryByTestId('ctx-remove-selected-indicator')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('ctx-remove-all-indicators'));
    expect(useAppStore.getState().indicators.length).toBe(0);

    // Escape closes an open context menu cleanly
    fireEvent.contextMenu(chartCanvasArea, { clientX: 300, clientY: 220 });
    expect(screen.getByTestId('chart-context-menu')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('chart-context-menu')).not.toBeInTheDocument();
  });

  it('produces identical deterministic Reset Chart results across 10 consecutive runs, resolutions, zoom/pan/resize, single-flight calls, and timeframe switches', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);

    const setHostRect = (width: number, height: number) => {
      Object.defineProperty(container, 'clientWidth', { configurable: true, value: width });
      Object.defineProperty(container, 'clientHeight', { configurable: true, value: height });
      Object.defineProperty(container, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({
          left: 0,
          top: 0,
          right: width,
          bottom: height,
          width,
          height,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }),
      });
    };

    setHostRect(900, 520);
    const controller = new CandlestickChartController({ container });
    controller.resize(900, 520);

    const candles1h = makeCandles(500);
    controller.setCandles(candles1h, { pricePrecision: 2, pipSize: 0.01 });

    // 1. Always resets to the exact fixed latest-110-candle view regardless of hovered candle, pan/zoom, or 10 repeats at 900x520
    const latest1hIdx = candles1h.length - 1;
    const latest1hSec = Math.floor(candles1h[latest1hIdx].openTimeMs / 1000);
    const hovered1hIdx = 320;
    const hovered1hSec = Math.floor(candles1h[hovered1hIdx].openTimeMs / 1000);
    controller.panByPixels(-900);
    controller.zoomIn();
    const results900: Array<NonNullable<Awaited<ReturnType<typeof controller.resetView>>>> = [];

    const firstCrosshairReset = await controller.resetView({ timeSec: hovered1hSec, x: 250 });
    expect(firstCrosshairReset).not.toBeNull();
    expect(firstCrosshairReset!.mode).toBe('center');
    expect(firstCrosshairReset!.anchorLogical).toBe(latest1hIdx);
    expect(firstCrosshairReset!.anchorTimeSec).toBe(latest1hSec);
    expect(Math.abs(firstCrosshairReset!.centerErrorPx)).toBeLessThanOrEqual(2);
    expect(firstCrosshairReset!.actualVisibleCount).toBeCloseTo(DEFAULT_VISIBLE_BARS, 0);
    results900.push(firstCrosshairReset!);

    for (let i = 1; i < 10; i++) {
      const r = await controller.resetView();
      expect(r).not.toBeNull();
      results900.push(r!);
    }

    for (const r of results900) {
      expect(r.mode).toBe('center');
      expect(r.anchorLogical).toBe(latest1hIdx);
      expect(r.anchorTimeSec).toBe(latest1hSec);
      expect(Math.abs(r.centerErrorPx)).toBeLessThanOrEqual(2);
      expect(Math.abs(r.actualVisibleCount - DEFAULT_VISIBLE_BARS)).toBeLessThanOrEqual(1);
      expect(r.anchorX).toBe(results900[0].anchorX);
      expect(r.priceRangeAfter).toEqual(results900[0].priceRangeAfter);
    }

    // 2. Single-flight concurrent resetView() shares the active promise without colliding
    const [concurrentA, concurrentB] = await Promise.all([
      controller.resetView(),
      controller.resetView(),
    ]);
    expect(concurrentA).toEqual(concurrentB);
    expect(concurrentA!.anchorLogical).toBe(latest1hIdx);

    // 3. Mouse drag / wheel zoom / pan / resize clear reset price lock and stale crosshair state
    fireEvent.mouseDown(container);
    controller.zoomIn(450);
    expect(controller.getCrosshairAxisState()).toBeNull();
    controller.panByPixels(-180);
    expect(controller.getCrosshairAxisState()).toBeNull();

    // captureResetAnchor outside plot bounds returns null so empty-margin clicks fall back to center
    expect(controller.captureResetAnchor(-20)).toBeNull();
    expect(controller.captureResetAnchor(5000)).toBeNull();

    // 4. Switch to 680x420 (1200x760 proportional plot) + fixed latest-110-candle 10x reset
    setHostRect(680, 420);
    controller.resize(680, 420);
    expect(controller.getCrosshairAxisState()).toBeNull();

    const results680: Array<NonNullable<Awaited<ReturnType<typeof controller.resetView>>>> = [];
    for (let i = 0; i < 10; i++) {
      const r = await controller.resetView();
      expect(r).not.toBeNull();
      results680.push(r!);
    }

    for (const r of results680) {
      expect(r.mode).toBe('center');
      expect(r.anchorLogical).toBe(latest1hIdx);
      expect(r.anchorTimeSec).toBe(latest1hSec);
      expect(Math.abs(r.centerErrorPx)).toBeLessThanOrEqual(2);
      expect(Math.abs(r.actualVisibleCount - DEFAULT_VISIBLE_BARS)).toBeLessThanOrEqual(1);
      expect(r.anchorX).toBe(results680[0].anchorX);
      expect(r.priceRangeAfter).toEqual(results680[0].priceRangeAfter);
    }

    // 5. Timeframe switch (1h -> 15m) reset determinism
    const candles15m: CanonicalCandle[] = candles1h.map((c, idx) => ({
      ...c,
      timeframe: '15m' as const,
      openTimeMs: Date.UTC(2026, 10, 10, 0, 0, 0) + idx * 900_000,
    }));
    controller.setCandles(candles15m, { pricePrecision: 2, pipSize: 0.01 });
    const latest15mIdx = candles15m.length - 1;
    const latest15mSec = Math.floor(candles15m[latest15mIdx].openTimeMs / 1000);
    const tfAnchorSec = Math.floor(candles15m[260].openTimeMs / 1000);
    const tfReset1 = await controller.resetView({ timeSec: tfAnchorSec, x: 200 });
    const tfReset2 = await controller.resetView();
    expect(tfReset1).not.toBeNull();
    expect(tfReset2).not.toBeNull();
    expect(tfReset1!.anchorLogical).toBe(latest15mIdx);
    expect(tfReset2!.anchorLogical).toBe(latest15mIdx);
    expect(tfReset1!.anchorTimeSec).toBe(latest15mSec);
    expect(tfReset2!.anchorTimeSec).toBe(latest15mSec);
    expect(Math.abs(tfReset1!.centerErrorPx)).toBeLessThanOrEqual(2);
    expect(Math.abs(tfReset2!.centerErrorPx)).toBeLessThanOrEqual(2);

    // 6. Reset + new live candle append does NOT shift the view, and same-dataset refresh preserves reset range
    const nearEdgeTarget = candles15m[candles15m.length - 5];
    const edgeReset = await controller.resetView({
      timeSec: Math.floor(nearEdgeTarget.openTimeMs / 1000),
      x: 500,
    });
    expect(edgeReset).not.toBeNull();
    const diagBeforeNewBar = controller.getTimeScaleDiagnostics();
    const last15m = candles15m[candles15m.length - 1];
    controller.updateCandle({
      ...last15m,
      openTimeMs: last15m.openTimeMs + 900_000,
      close: last15m.close + 2,
      high: last15m.high + 3,
    });
    const diagAfterNewBar = controller.getTimeScaleDiagnostics();
    expect(diagBeforeNewBar).not.toBeNull();
    expect(diagAfterNewBar).not.toBeNull();
    expect(diagAfterNewBar!.from).toBe(diagBeforeNewBar!.from);
    expect(diagAfterNewBar!.to).toBe(diagBeforeNewBar!.to);

    controller.setCandles([...candles15m], { pricePrecision: 2, pipSize: 0.01 });
    await new Promise((resolve) => setTimeout(resolve, 40));
    const diagAfterSameDatasetRefresh = controller.getTimeScaleDiagnostics();
    expect(diagAfterSameDatasetRefresh).not.toBeNull();
    if (
      diagAfterSameDatasetRefresh?.from !== null &&
      diagAfterSameDatasetRefresh?.from !== undefined &&
      diagBeforeNewBar?.from !== null &&
      diagBeforeNewBar?.from !== undefined
    ) {
      expect(Math.abs(diagAfterSameDatasetRefresh.from - diagBeforeNewBar.from)).toBeLessThanOrEqual(1);
    }
    if (
      diagAfterSameDatasetRefresh?.to !== null &&
      diagAfterSameDatasetRefresh?.to !== undefined &&
      diagBeforeNewBar?.to !== null &&
      diagBeforeNewBar?.to !== undefined
    ) {
      expect(Math.abs(diagAfterSameDatasetRefresh.to - diagBeforeNewBar.to)).toBeLessThanOrEqual(1);
    }

    // 7. Prepended historical backfill shifts logical indices (+50), but existing candle coordinate stays pinned, and subsequent reset targets the latest bar
    const edgeAnchorSec = Math.floor(nearEdgeTarget.openTimeMs / 1000);
    const coordBeforeBackfill = controller.pointToCoordinate(edgeAnchorSec, nearEdgeTarget.close);
    const first15mMs = candles15m[0].openTimeMs;
    const prepended: CanonicalCandle[] = Array.from({ length: 50 }, (_, k) => ({
      ...candles15m[0],
      openTimeMs: first15mMs - (50 - k) * 900_000,
    }));
    controller.setCandles([...prepended, ...candles15m], { pricePrecision: 2, pipSize: 0.01 });
    await new Promise((resolve) => setTimeout(resolve, 40));
    const coordAfterBackfill = controller.pointToCoordinate(edgeAnchorSec, nearEdgeTarget.close);
    expect(coordBeforeBackfill).not.toBeNull();
    expect(coordAfterBackfill).not.toBeNull();
    expect(Math.abs(coordAfterBackfill!.x - coordBeforeBackfill!.x)).toBeLessThanOrEqual(2);
    const afterBackfillReset = await controller.resetView();
    expect(afterBackfillReset).not.toBeNull();
    expect(afterBackfillReset!.anchorTimeSec).toBe(latest15mSec);
    expect(afterBackfillReset!.anchorLogical).toBe(latest15mIdx + 50);
    expect(Math.abs(afterBackfillReset!.centerErrorPx)).toBeLessThanOrEqual(2);

    // 8. Right-click (button: 2) does not activate crosshair and subsequent reset remains locked to fixed latest view
    fireEvent.mouseDown(container, { button: 2, clientX: 220, clientY: 200 });
    expect(controller.getCrosshairAxisState()).toBeNull();
    const afterRightClickReset = await controller.resetView();
    expect(afterRightClickReset).not.toBeNull();
    expect(afterRightClickReset!.anchorTimeSec).toBe(latest15mSec);
    expect(Math.abs(afterRightClickReset!.centerErrorPx)).toBeLessThanOrEqual(2);

    await new Promise((resolve) => setTimeout(resolve, 40));
    controller.destroy();
    container.remove();
  });

  it('supports seconds timeframes, unit-based custom timeframe builder (s/m/h/D/W/M), and chart keyboard interval shortcuts', async () => {
    expect(parseTimeframeInput('1')?.canonical).toBe('1m');
    expect(parseTimeframeInput('15')?.canonical).toBe('15m');
    expect(parseTimeframeInput('1s')?.canonical).toBe('1s');
    expect(parseTimeframeInput('5second')?.canonical).toBe('5s');
    expect(parseTimeframeInput('1h')?.canonical).toBe('1h');
    expect(parseTimeframeInput('1day')?.canonical).toBe('1D');
    expect(parseTimeframeInput('2days')?.canonical).toBe('2D');
    expect(parseTimeframeInput('1w')?.canonical).toBe('1W');
    expect(parseTimeframeInput('1month')?.canonical).toBe('1M');
    expect(parseTimeframeInput('3M')?.canonical).toBe('3M');
    expect(buildCanonicalTimeframe(2, 'W')?.canonical).toBe('2W');
    expect(buildCanonicalTimeframe(4, 'M')?.canonical).toBe('4M');

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('timeframe-dropdown-btn')).toBeInTheDocument();
    });

    // 1. Custom Timeframe Builder with number + unit selector (Month, Week, Day, Hour, Minute)
    fireEvent.click(screen.getByTestId('timeframe-dropdown-btn'));
    fireEvent.change(screen.getByTestId('custom-tf-number'), { target: { value: '10' } });
    fireEvent.change(screen.getByTestId('custom-tf-unit'), { target: { value: 'm' } });
    fireEvent.click(screen.getByTestId('custom-tf-submit'));
    expect(useAppStore.getState().activeTimeframe).toBe('10m');
    expect(screen.getByTestId('quick-custom-tf-10m')).toBeInTheDocument();

    fireEvent.change(screen.getByTestId('custom-tf-number'), { target: { value: '2' } });
    fireEvent.change(screen.getByTestId('custom-tf-unit'), { target: { value: 'M' } });
    fireEvent.click(screen.getByTestId('custom-tf-submit'));
    expect(useAppStore.getState().activeTimeframe).toBe('2M');
    fireEvent.click(screen.getByTestId('timeframe-dropdown-btn'));

    // 2. Typing on the chart opens Change Interval popup: '1s' -> 1s, '1day' -> 1D, '1h' -> 1h, '1' -> 1m
    fireEvent.keyDown(window, { key: '1' });
    const quickInput = await screen.findByTestId('interval-quick-input');
    expect(quickInput).toHaveValue('1');
    fireEvent.change(quickInput, { target: { value: '1s' } });
    expect(screen.getByTestId('interval-quick-preview')).toHaveTextContent('1s (1 Second)');
    fireEvent.submit(quickInput.closest('form')!);
    expect(useAppStore.getState().activeTimeframe).toBe('1s');

    fireEvent.keyDown(window, { key: '1' });
    const quickInputDay = await screen.findByTestId('interval-quick-input');
    fireEvent.change(quickInputDay, { target: { value: '1day' } });
    expect(screen.getByTestId('interval-quick-preview')).toHaveTextContent('1D (1 Day)');
    fireEvent.submit(quickInputDay.closest('form')!);
    expect(useAppStore.getState().activeTimeframe).toBe('1D');

    fireEvent.keyDown(window, { key: '1' });
    const quickInputHour = await screen.findByTestId('interval-quick-input');
    fireEvent.change(quickInputHour, { target: { value: '1h' } });
    expect(screen.getByTestId('interval-quick-preview')).toHaveTextContent('1h (1 Hour)');
    fireEvent.submit(quickInputHour.closest('form')!);
    expect(useAppStore.getState().activeTimeframe).toBe('1h');

    fireEvent.keyDown(window, { key: '1' });
    const quickInputMin = await screen.findByTestId('interval-quick-input');
    expect(screen.getByTestId('interval-quick-preview')).toHaveTextContent('1m (1 Minute)');
    fireEvent.submit(quickInputMin.closest('form')!);
    expect(useAppStore.getState().activeTimeframe).toBe('1m');
  });
});
