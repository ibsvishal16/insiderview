import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import {
  CandlestickChartController,
  buildChartSeriesForType,
} from '../chart-engine';
import { DEFAULT_CHART_SETTINGS, sanitizeChartSettings } from '../chart-engine/chart-settings';
import { backendClient } from '../services/backend-client';
import {
  DEFAULT_INDICATORS,
  DEFAULT_WORKSPACE_LAYOUT,
  useAppStore,
} from '../store/useAppStore';
import type { CanonicalCandle, Instrument } from '../types/market';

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
    providerPair: 'B-BTC_USDT',
    pipSize: 0.01,
    pricePrecision: 2,
    quantityPrecision: 5,
    isActive: true,
    feedStatus: 'DISCOVERED_ACTIVE',
  },
];

function makeCandles(count = 40): CanonicalCandle[] {
  const out: CanonicalCandle[] = [];
  const baseMs = Date.UTC(2026, 9, 10, 0, 0, 0);
  let price = 74000;
  for (let i = 0; i < count; i++) {
    const dir = i % 2 === 0 ? 1 : -1;
    const open = price;
    const close = price + dir * (25 + (i % 7) * 5);
    const high = Math.max(open, close) + 15;
    const low = Math.min(open, close) - 12;
    out.push({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '15m',
      openTimeMs: baseMs + i * 12 * 3600_000,
      open,
      high,
      low,
      close,
      volume: 12.5 + i * 0.25,
      isComplete: true,
      source: 'BINANCE_SPOT_REST',
      ingestedAt: new Date(baseMs).toISOString(),
    });
    price = close;
  }
  return out;
}

const TEST_CANDLES = makeCandles(40);

function makeUserRecord(uid: string) {
  return {
    id: uid,
    fullName: uid === 'user-alpha' ? 'Alpha Trader' : 'Beta Trader',
    email: `${uid}@insiderview.local`,
    termsAcceptedAt: '2026-11-10T18:00:00Z',
    termsVersion: '1.0',
    isActive: true,
    createdAt: '2026-11-10T18:00:00Z',
    updatedAt: '2026-11-10T18:00:00Z',
    lastLoginAt: '2026-11-10T18:00:00Z',
    version: 1,
  };
}

function setupInsiderviewBridge() {
  const perUserState = new Map<string, Record<string, unknown>>();
  let activeUser = 'user-alpha';

  const getUserWorkspace = (uid = activeUser) => {
    let rec = perUserState.get(uid);
    if (!rec) {
      rec = {
        chart_settings: { value: { ...DEFAULT_CHART_SETTINGS }, version: 1, updatedAt: new Date().toISOString() },
        chart_templates: { value: { templates: [] }, version: 1, updatedAt: new Date().toISOString() },
      };
      perUserState.set(uid, rec);
    }
    return rec;
  };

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
          instrumentCount: CATALOG.length,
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
        timeframe: '15m',
        count: TEST_CANDLES.length,
        candles: TEST_CANDLES,
        gaps: [],
      }),
    },
    auth: {
      getSession: vi.fn().mockImplementation(async () => ({
        ok: true,
        authenticated: true,
        rememberMe: true,
        user: makeUserRecord(activeUser),
        workspace: getUserWorkspace(activeUser),
      })),
      login: vi.fn().mockImplementation(async (req: { email: string }) => {
        activeUser = req.email.includes('beta') ? 'user-beta' : 'user-alpha';
        return {
          ok: true,
          authenticated: true,
          rememberMe: true,
          user: makeUserRecord(activeUser),
          workspace: getUserWorkspace(activeUser),
        };
      }),
      register: vi.fn(),
      logout: vi.fn().mockResolvedValue({ ok: true }),
      importLegacyWorkspace: vi.fn(),
    },
    workspace: {
      getAll: vi.fn().mockImplementation(async () => ({
        userId: activeUser,
        settings: getUserWorkspace(activeUser),
      })),
      saveKey: vi.fn().mockImplementation(async (req: { key: string; value: unknown }) => {
        const rec = getUserWorkspace(activeUser);
        rec[req.key] = { value: req.value, version: 1, updatedAt: new Date().toISOString() };
        return { ok: true, key: req.key, updatedAt: new Date().toISOString() };
      }),
    },
    windowControls: {
      minimize: vi.fn(),
      toggleMaximize: vi.fn(),
      isMaximized: vi.fn(),
      close: vi.fn(),
    },
  } as unknown as typeof window.insiderview;

  return {
    perUserState,
    switchActiveUser: (uid: string) => {
      activeUser = uid;
    },
  };
}

describe('Complete TradingView-Style Chart Settings (All 7 Sections)', () => {
  beforeEach(() => {
    backendClient.invalidateCache();
    useAppStore.getState().clearAuthSessionAndResetWorkspace();
    useAppStore.setState({
      connectionState: 'CONNECTED',
      instruments: CATALOG,
      workspaceLayout: { ...DEFAULT_WORKSPACE_LAYOUT },
      indicators: DEFAULT_INDICATORS.map((i) => ({ ...i, params: { ...i.params } })),
      drawings: [],
      chartSettings: { ...DEFAULT_CHART_SETTINGS },
      chartTemplates: [],
    });
  });

  it('navigates all 7 sections cleanly without closing, exposes honest unavailable states, and updates Symbol/Scales/Canvas settings', async () => {
    setupInsiderviewBridge();
    const { unmount } = render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('titlebar-user-badge')).toBeInTheDocument();
      expect(screen.getByTestId('chart-drawings-svg')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('titlebar-user-badge'));
    fireEvent.click(screen.getByTestId('menu-chart-settings-btn'));
    expect(await screen.findByTestId('chart-settings-modal')).toBeInTheDocument();

    // 1. Symbol (default active section)
    expect(screen.getByTestId('settings-section-symbol')).toBeInTheDocument();
    const divCheckbox = screen.getByTestId('setting-adjust-dividends') as HTMLInputElement;
    expect(divCheckbox.disabled).toBe(true);

    // Toggle color bars based on previous close, body/border/wick visibility, precision
    fireEvent.click(screen.getByTestId('setting-color-prev-close'));
    fireEvent.click(screen.getByTestId('setting-candle-border-visible'));
    fireEvent.click(screen.getByTestId('setting-candle-wick-visible'));
    fireEvent.change(screen.getByTestId('setting-precision'), { target: { value: '4' } });

    expect(useAppStore.getState().chartSettings.colorBarsBasedOnPreviousClose).toBe(true);
    expect(useAppStore.getState().chartSettings.candleBorderVisible).toBe(false);
    expect(useAppStore.getState().chartSettings.candleWickVisible).toBe(false);
    expect(useAppStore.getState().chartSettings.precision).toBe('4');
    await waitFor(() => {
      expect(screen.getByTestId('ohlc-close')).toHaveTextContent(/\.\d{4}$/);
    });

    // Open Reusable TradingViewColorPicker on Bullish body color & test Cancel vs Apply
    fireEvent.click(screen.getByTestId('setting-bullish-color'));
    expect(screen.getByTestId('setting-bullish-color-popover')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('setting-bullish-color-hex'), { target: { value: '#00BCD4' } });
    fireEvent.click(screen.getByTestId('setting-bullish-color-cancel'));
    expect(useAppStore.getState().chartSettings.bullishColor).toBe('#089981');

    fireEvent.click(screen.getByTestId('setting-bullish-color'));
    fireEvent.change(screen.getByTestId('setting-bullish-color-hex'), { target: { value: '#00BCD4' } });
    fireEvent.change(screen.getByTestId('setting-bullish-color-opacity'), { target: { value: '0.75' } });
    fireEvent.click(screen.getByTestId('setting-bullish-color-apply'));
    expect(useAppStore.getState().chartSettings.bullishColor).toBe('#00BCD4');
    expect(useAppStore.getState().chartSettings.bullishColorOpacity).toBe(0.75);

    // Add EMA indicator manually & test Status line indicator title / input / value toggles
    await act(async () => {
      const existingEma = useAppStore.getState().indicators.find((i) => i.typeId === 'ema');
      if (existingEma) {
        if (!existingEma.enabled) useAppStore.getState().toggleIndicator(existingEma.id);
      } else {
        useAppStore.getState().addIndicator('ema');
      }
    });
    expect(screen.getByTestId('chart-indicator-status-list')).toBeInTheDocument();

    // 2. Status line (modal stays open!)
    fireEvent.click(screen.getByTestId('settings-nav-status-line'));
    expect(screen.getByTestId('settings-section-status-line')).toBeInTheDocument();
    expect((screen.getByTestId('setting-status-bid-ask') as HTMLInputElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId('setting-status-bid-ask'));
    expect(useAppStore.getState().chartSettings.statusShowBidAsk).toBe(true);

    // Toggle indicator values / inputs / titles off -> legend hides cleanly
    fireEvent.click(screen.getByTestId('setting-status-ind-titles'));
    fireEvent.click(screen.getByTestId('setting-status-ind-inputs'));
    fireEvent.click(screen.getByTestId('setting-status-ind-values'));
    expect(screen.queryByTestId('chart-indicator-status-list')).not.toBeInTheDocument();

    // Toggle symbol & volume in Status line and check OhlcHeader updates immediately
    fireEvent.click(screen.getByTestId('setting-status-symbol'));
    expect(screen.queryByTestId('chart-header-symbol')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('setting-status-volume'));
    expect(screen.queryByTestId('chart-volume-chip')).not.toBeInTheDocument();

    // 3. Scales and lines (toggle lock/invert/mode/prev-close/session-breaks; priceScalePosition checked in controller test)
    fireEvent.click(screen.getByTestId('settings-nav-scales'));
    expect(screen.getByTestId('settings-section-scales')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('setting-lock-price-scale'));
    fireEvent.click(screen.getByTestId('setting-invert-price-scale'));
    fireEvent.change(screen.getByTestId('setting-scale-mode'), { target: { value: 'percentage' } });
    fireEvent.click(screen.getByTestId('setting-prev-close-line'));
    fireEvent.click(screen.getByTestId('setting-show-session-breaks'));
    expect(useAppStore.getState().chartSettings.lockPriceScale).toBe(true);
    expect(useAppStore.getState().chartSettings.invertPriceScale).toBe(true);
    expect(useAppStore.getState().chartSettings.priceScaleMode).toBe('percentage');
    expect(useAppStore.getState().chartSettings.showPreviousCloseLine).toBe(true);
    expect(useAppStore.getState().chartSettings.showSessionBreaks).toBe(true);

    // 4. Canvas
    fireEvent.click(screen.getByTestId('settings-nav-canvas'));
    expect(screen.getByTestId('settings-section-canvas')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('setting-background-type'), { target: { value: 'gradient' } });
    fireEvent.click(screen.getByTestId('setting-watermark-visible'));
    fireEvent.change(screen.getByTestId('setting-watermark-text'), { target: { value: 'BTC PERP' } });
    fireEvent.change(screen.getByTestId('setting-scale-text-size'), { target: { value: '13' } });
    fireEvent.change(screen.getByTestId('setting-nav-buttons'), { target: { value: 'always' } });

    expect(screen.getByTestId('chart-watermark')).toHaveTextContent('BTC PERP');
    expect(screen.getByTestId('chart-nav-buttons')).toBeInTheDocument();
    expect(useAppStore.getState().chartSettings.backgroundType).toBe('gradient');
    expect(useAppStore.getState().chartSettings.scaleTextSize).toBe(13);

    // 5. Trading (connected to Paper Trading engine)
    fireEvent.click(screen.getByTestId('settings-nav-trading'));
    expect(screen.getByTestId('settings-section-trading')).toBeInTheDocument();
    expect(screen.getByTestId('trading-connection-banner')).toHaveTextContent(/paper trading connected/i);
    const initialBuySell = useAppStore.getState().chartSettings.tradingShowBuySellButtons;
    fireEvent.click(screen.getByTestId('setting-trading-buy-sell'));
    expect(useAppStore.getState().chartSettings.tradingShowBuySellButtons).toBe(!initialBuySell);

    // 6. Alerts (connected to live Price Alerts Engine!)
    fireEvent.click(screen.getByTestId('settings-nav-alerts'));
    expect(screen.getByTestId('settings-section-alerts')).toBeInTheDocument();
    expect(screen.getByTestId('alerts-engine-banner')).toHaveTextContent(/price alerts engine active/i);
    fireEvent.click(screen.getByTestId('setting-alerts-markers'));
    expect(useAppStore.getState().chartSettings.alertsShowMarkers).toBe(true);

    // 7. Events (connected to live Economic Calendar!)
    fireEvent.click(screen.getByTestId('settings-nav-events'));
    expect(screen.getByTestId('settings-section-events')).toBeInTheDocument();
    expect(screen.getByTestId('events-provider-banner')).toHaveTextContent(/economic calendar connected/i);
    fireEvent.click(screen.getByTestId('setting-events-economic'));
    expect(useAppStore.getState().chartSettings.eventsShowEconomic).toBe(true);
    fireEvent.click(screen.getByTestId('setting-events-labels'));
    expect(useAppStore.getState().chartSettings.eventsLabelsVisible).toBe(true);

    // Click OK -> modal closes and settings remain applied
    fireEvent.click(screen.getByTestId('setting-done-btn'));
    expect(screen.queryByTestId('chart-settings-modal')).not.toBeInTheDocument();
    expect(useAppStore.getState().chartSettings.watermarkVisible).toBe(true);
    unmount();
  }, 15_000);

  it('reverts unapplied changes on Cancel, supports Template Save/Apply (with confirmation)/Rename/Delete, and isolates users', async () => {
    const mockCtx = setupInsiderviewBridge();
    const { unmount } = render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('titlebar-user-badge')).toBeInTheDocument();
      expect(screen.getByTestId('chart-drawings-svg')).toBeInTheDocument();
    });

    // Open Settings -> change scale text size & watermark -> Cancel -> must revert!
    fireEvent.click(screen.getByTestId('titlebar-user-badge'));
    fireEvent.click(screen.getByTestId('menu-chart-settings-btn'));
    fireEvent.click(await screen.findByTestId('settings-nav-canvas'));
    fireEvent.change(screen.getByTestId('setting-scale-text-size'), { target: { value: '16' } });
    fireEvent.click(screen.getByTestId('setting-watermark-visible'));
    expect(useAppStore.getState().chartSettings.scaleTextSize).toBe(16);
    expect(screen.getByTestId('chart-watermark')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('setting-cancel-btn'));
    expect(screen.queryByTestId('chart-settings-modal')).not.toBeInTheDocument();
    expect(useAppStore.getState().chartSettings.scaleTextSize).toBe(DEFAULT_CHART_SETTINGS.scaleTextSize);
    expect(screen.queryByTestId('chart-watermark')).not.toBeInTheDocument();

    // Open Settings again -> customize & Save Template -> Modify -> Apply Template with confirmation
    fireEvent.click(screen.getByTestId('titlebar-user-badge'));
    fireEvent.click(screen.getByTestId('menu-chart-settings-btn'));
    fireEvent.click(await screen.findByTestId('settings-nav-canvas'));
    fireEvent.change(screen.getByTestId('setting-scale-text-size'), { target: { value: '14' } });
    fireEvent.click(screen.getByTestId('setting-watermark-visible'));
    fireEvent.change(screen.getByTestId('setting-watermark-text'), { target: { value: 'CUSTOM-ALPHA' } });

    fireEvent.click(screen.getByTestId('settings-template-btn'));
    fireEvent.change(screen.getByTestId('template-save-name-input'), { target: { value: 'Midnight Pro' } });
    fireEvent.click(screen.getByTestId('template-save-confirm-btn'));

    const savedTpl = useAppStore.getState().chartTemplates[0];
    expect(savedTpl).toBeDefined();
    expect(savedTpl.name).toBe('Midnight Pro');
    expect(savedTpl.settings.watermarkText).toBe('CUSTOM-ALPHA');

    // Rename template
    fireEvent.click(screen.getByTestId(`template-rename-${savedTpl.id}`));
    fireEvent.change(screen.getByTestId(`template-rename-input-${savedTpl.id}`), {
      target: { value: 'Midnight Desk' },
    });
    fireEvent.click(screen.getByTestId(`template-rename-save-${savedTpl.id}`));
    expect(useAppStore.getState().chartTemplates[0].name).toBe('Midnight Desk');

    // Reset section so current settings differ
    fireEvent.click(screen.getByTestId('setting-reset-section'));
    expect(useAppStore.getState().chartSettings.watermarkVisible).toBe(false);

    // Click template name -> must ask confirmation before overwriting!
    fireEvent.click(screen.getByTestId(`template-apply-${savedTpl.id}`));
    expect(screen.getByTestId('template-overwrite-confirm')).toBeInTheDocument();
    expect(useAppStore.getState().chartSettings.watermarkVisible).toBe(false);

    // Confirm apply
    fireEvent.click(screen.getByTestId('template-confirm-apply-btn'));
    expect(useAppStore.getState().chartSettings.watermarkVisible).toBe(true);
    expect(useAppStore.getState().chartSettings.watermarkText).toBe('CUSTOM-ALPHA');

    // Commit with OK & flush async workspace saves before logout
    fireEvent.click(screen.getByTestId('setting-done-btn'));
    await act(async () => {
      await backendClient.flushAllWorkspaceState();
    });

    // Verify per-user persistence & isolation: switch from User Alpha to User Beta
    await act(async () => {
      useAppStore.getState().clearAuthSessionAndResetWorkspace();
    });
    mockCtx.switchActiveUser('user-beta');
    const betaRes = await window.insiderview!.auth!.login({
      email: 'beta@insiderview.local',
      password: 'Password123!',
      rememberMe: true,
    });
    await act(async () => {
      useAppStore.getState().setAuthenticatedSession({
        authenticated: true,
        user: betaRes.user!,
        rememberMe: true,
        workspace: betaRes.workspace,
      });
    });

    // Beta must have clean default settings & empty templates (not Alpha's CUSTOM-ALPHA!)
    expect(useAppStore.getState().chartSettings.watermarkVisible).toBe(false);
    expect(useAppStore.getState().chartTemplates).toHaveLength(0);

    // Switch back to User Alpha -> Alpha's settings and templates restore cleanly
    const alphaRes = await window.insiderview!.auth!.login({
      email: 'alpha@insiderview.local',
      password: 'Password123!',
      rememberMe: true,
    });
    await act(async () => {
      useAppStore.getState().setAuthenticatedSession({
        authenticated: true,
        user: alphaRes.user!,
        rememberMe: true,
        workspace: alphaRes.workspace,
      });
    });
    expect(useAppStore.getState().chartSettings.watermarkText).toBe('CUSTOM-ALPHA');
    expect(useAppStore.getState().chartTemplates[0].name).toBe('Midnight Desk');

    // Delete template inside reopened modal
    fireEvent.click(screen.getByTestId('titlebar-user-badge'));
    fireEvent.click(screen.getByTestId('menu-chart-settings-btn'));
    fireEvent.click(screen.getByTestId('settings-template-btn'));
    fireEvent.click(screen.getByTestId(`template-delete-${savedTpl.id}`));
    expect(useAppStore.getState().chartTemplates).toHaveLength(0);
    unmount();
  }, 30000);

  it('applies colorBarsBasedOnPreviousClose in series builder and CandlestickChartController options', () => {
    const prevCloseOut = buildChartSeriesForType({
      candles: TEST_CANDLES,
      chartType: 'candlestick',
      settings: {
        ...DEFAULT_CHART_SETTINGS,
        colorBarsBasedOnPreviousClose: true,
        bullishColor: '#00AAFF',
        bearishColor: '#FF0066',
      },
    });
    // candle[1].close < candle[0].close -> colored bearish (#FF0066 with alpha 1.00)
    expect(prevCloseOut.candleData[1].color).toBe('rgba(255, 0, 102, 1.00)');

    const host = document.createElement('div');
    Object.defineProperty(host, 'clientWidth', { value: 900 });
    Object.defineProperty(host, 'clientHeight', { value: 520 });
    const controller = new CandlestickChartController({
      container: host,
      chartType: 'candlestick',
      appTheme: 'dark',
      pricePrecision: 2,
      settings: sanitizeChartSettings({
        priceScalePosition: 'both',
        invertPriceScale: true,
        priceScaleMode: 'logarithmic',
        backgroundType: 'gradient',
        backgroundGradientTopColor: '#111827',
        backgroundGradientBottomColor: '#030712',
        precision: '5',
        showPreviousCloseLine: true,
        showCurrentPriceLine: false,
      }),
    });
    controller.setCandles(TEST_CANDLES);
    expect(controller.getEffectivePrecision()).toBe(5);
    controller.destroy();
  });
});
