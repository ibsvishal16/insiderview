import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { DEFAULT_CHART_SETTINGS } from '../chart-engine';
import { backendClient } from '../services/backend-client';
import {
  DEFAULT_INDICATORS,
  DEFAULT_USER_WORKSPACE_PREFERENCES,
  DEFAULT_WATCHLISTS,
  DEFAULT_WORKSPACE_LAYOUT,
  sanitizeUserWorkspacePreferences,
  useAppStore,
} from '../store/useAppStore';
import type { Instrument } from '../types/market';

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
    providerPair: 'B-BTC_USDT',
    pipSize: 0.01,
    pricePrecision: 2,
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
    providerPair: 'B-BTC_USDT',
    pipSize: 0.1,
    pricePrecision: 1,
    isActive: true,
    feedStatus: 'DISCOVERED_ACTIVE',
  },
  {
    id: 'BINANCE:SPOT:ETHUSDT',
    symbol: 'ETHUSDT',
    displayName: 'Ethereum / Tether (Spot)',
    assetCategory: 'CRYPTO',
    baseCurrency: 'ETH',
    quoteCurrency: 'USDT',
    dataProvider: 'BINANCE',
    productType: 'SPOT',
    providerPair: 'B-ETH_USDT',
    pipSize: 0.01,
    pricePrecision: 2,
    isActive: true,
    feedStatus: 'DISCOVERED_ACTIVE',
  },
];

describe('Phase 4 — Login Screen, Create Account & Per-User Workspace Isolation', () => {
  let workspaceSaveSpy: ReturnType<typeof vi.fn>;
  let logoutSpy: ReturnType<typeof vi.fn>;
  let loginSpy: ReturnType<typeof vi.fn>;
  let registerSpy: ReturnType<typeof vi.fn>;
  let getSessionSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    backendClient.invalidateCache();
    useAppStore.setState({
      authState: 'CHECKING',
      currentUser: null,
      authRememberMe: false,
      authSessionExpiresAt: null,
      legacyImportAvailable: false,
      cloudSyncActive: false,
      connectionState: 'CONNECTED',
      instruments: CATALOG,
      selectedInstrumentId: DEFAULT_USER_WORKSPACE_PREFERENCES.selectedInstrumentId,
      selectedSymbol: DEFAULT_USER_WORKSPACE_PREFERENCES.selectedSymbol,
      categoryFilter: 'ALL',
      selectedExchange: 'ALL',
      searchQuery: '',
      activeTimeframe: '1h',
      activeChartType: 'candlestick',
      appTheme: 'dark',
      watchlists: DEFAULT_WATCHLISTS.map((w) => ({ ...w, symbols: [...w.symbols] })),
      activeWatchlistId: 'default',
      rightDockTab: 'watchlist',
      favoriteTimeframes: [...DEFAULT_USER_WORKSPACE_PREFERENCES.favoriteTimeframes],
      customTimeframes: [],
      favoriteChartTypes: [...DEFAULT_USER_WORKSPACE_PREFERENCES.favoriteChartTypes],
      favoriteDrawingTools: [...DEFAULT_USER_WORKSPACE_PREFERENCES.favoriteDrawingTools],
      activeDrawingTool: 'crosshair',
      indicators: DEFAULT_INDICATORS.map((i) => ({ ...i, params: { ...i.params } })),
      candles: [],
      dataGaps: [],
      chartSettings: { ...DEFAULT_CHART_SETTINGS },
      workspaceLayout: { ...DEFAULT_WORKSPACE_LAYOUT },
    });

    getSessionSpy = vi.fn().mockResolvedValue({ authenticated: false });
    loginSpy = vi.fn();
    registerSpy = vi.fn();
    logoutSpy = vi.fn().mockResolvedValue({ status: 'LOGGED_OUT', revoked: true });
    workspaceSaveSpy = vi.fn().mockResolvedValue({ key: 'workspace_profile', version: 1 });

    window.insiderview = {
      system: {
        getStatus: vi.fn().mockResolvedValue({
          state: 'CONNECTED',
          port: 55100,
          uptimeSeconds: 5,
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
          timeframe: '1h',
          count: 0,
          candles: [],
          gaps: [],
        }),
      },
      settings: {
        get: vi.fn().mockResolvedValue({ key: 'chart_settings', exists: false, value: null, updatedAt: null }),
        set: vi.fn().mockResolvedValue({ key: 'chart_settings', value: {}, category: 'chart', updatedAt: '' }),
      },
      auth: {
        getSession: getSessionSpy,
        login: loginSpy,
        register: registerSpy,
        logout: logoutSpy,
        importLegacyWorkspace: vi.fn().mockResolvedValue({ imported: false, importedKeys: [], workspace: {} }),
      },
      workspace: {
        getAll: vi.fn().mockResolvedValue({ userId: 'u-1', settings: {} }),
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

  it('validates Login & Create Account forms (email, strength, mismatch, terms, show/hide, forgot password)', async () => {
    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('auth-screen')).toBeInTheDocument();
      expect(screen.getByTestId('auth-showcase-stage')).toBeInTheDocument();
      expect(screen.getByTestId('auth-mini-terminal')).toBeInTheDocument();
      expect(screen.getByTestId('auth-logo-reveal-stage')).toBeInTheDocument();
    });

    // Chart tabs must strictly NOT be visible on the auth / login screen
    expect(screen.queryByTestId('titlebar-tabs-container')).not.toBeInTheDocument();

    // Show/hide password toggle on login screen
    const loginPw = screen.getByTestId('login-password-input') as HTMLInputElement;
    expect(loginPw.type).toBe('password');
    fireEvent.click(screen.getByTestId('login-password-toggle'));
    expect(loginPw.type).toBe('text');

    // Forgot password shows honest local account notice
    fireEvent.click(screen.getByTestId('login-forgot-password-btn'));
    expect(screen.getByTestId('forgot-password-notice')).toHaveTextContent('Local Offline Accounts');

    // Invalid email blocked client-side before IPC call
    fireEvent.change(screen.getByTestId('login-email-input'), { target: { value: 'invalid-email' } });
    fireEvent.click(screen.getByTestId('login-submit-btn'));
    expect(screen.getByTestId('auth-error-banner')).toHaveTextContent('valid email');
    expect(loginSpy).not.toHaveBeenCalled();

    // Switch to Create Account
    fireEvent.click(screen.getByTestId('switch-to-register-btn'));
    fireEvent.change(screen.getByTestId('register-name-input'), { target: { value: 'Alice Trader' } });
    fireEvent.change(screen.getByTestId('register-email-input'), { target: { value: 'alice@desk.io' } });
    fireEvent.change(screen.getByTestId('register-password-input'), { target: { value: 'weak' } });
    expect(screen.getByTestId('password-strength-meter')).toHaveTextContent('Weak');
    fireEvent.click(screen.getByTestId('register-submit-btn'));
    expect(screen.getByTestId('auth-error-banner')).toHaveTextContent('8+ characters');

    // Strong password, mismatched confirm
    fireEvent.change(screen.getByTestId('register-password-input'), { target: { value: 'StrongPass!9' } });
    expect(screen.getByTestId('password-strength-meter')).toHaveTextContent('Strong');
    fireEvent.change(screen.getByTestId('register-confirm-input'), { target: { value: 'Mismatch!9' } });
    fireEvent.click(screen.getByTestId('register-submit-btn'));
    expect(screen.getByTestId('auth-error-banner')).toHaveTextContent('do not match');

    // Matching password, missing Terms checkbox
    fireEvent.change(screen.getByTestId('register-confirm-input'), { target: { value: 'StrongPass!9' } });
    fireEvent.click(screen.getByTestId('register-submit-btn'));
    expect(screen.getByTestId('auth-error-banner')).toHaveTextContent('Terms');

    // Accept terms & submit -> opens workspace
    registerSpy.mockResolvedValueOnce({
      ok: true,
      authenticated: true,
      authProvider: 'LOCAL_SQLITE',
      cloudSyncActive: false,
      user: {
        id: 'user-alice',
        fullName: 'Alice Trader',
        email: 'alice@desk.io',
        termsAcceptedAt: '2026-11-10T18:00:00Z',
        termsVersion: '1.0',
        isActive: true,
        createdAt: '2026-11-10T18:00:00Z',
        updatedAt: '2026-11-10T18:00:00Z',
        lastLoginAt: '2026-11-10T18:00:00Z',
        version: 1,
      },
      rememberMe: true,
      legacyImportAvailable: false,
      workspace: {},
    });

    // Clicking Terms checkbox before reading opens Scroll-to-Bottom Terms & Conditions modal
    fireEvent.click(screen.getByTestId('register-terms-checkbox'));
    expect(screen.getByTestId('auth-terms-modal')).toBeInTheDocument();
    const acceptTermsBtn = screen.getByTestId('auth-terms-accept-btn') as HTMLButtonElement;
    expect(acceptTermsBtn.disabled).toBe(true); // Greyed out until scrolled to bottom!

    const termsScrollBody = screen.getByTestId('auth-terms-scroll-body');
    Object.defineProperty(termsScrollBody, 'scrollHeight', { value: 900, configurable: true });
    Object.defineProperty(termsScrollBody, 'clientHeight', { value: 300, configurable: true });
    Object.defineProperty(termsScrollBody, 'scrollTop', { value: 600, configurable: true });
    fireEvent.scroll(termsScrollBody);

    expect(acceptTermsBtn.disabled).toBe(false);
    fireEvent.click(acceptTermsBtn);
    expect(screen.queryByTestId('auth-terms-modal')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('register-submit-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('titlebar-user-badge')).toHaveTextContent('Alice Trader');
      expect(screen.getByTestId('chart-workspace')).toBeInTheDocument();
    });
  });

  it('isolates User A and User B workspace preferences across Logout and Login, and supports persisted Remember Me session', async () => {
    // App starts with persisted User A session (Remember Me / restart restoration)
    getSessionSpy.mockResolvedValueOnce({
      ok: true,
      authenticated: true,
      rememberMe: true,
      user: {
        id: 'user-a',
        fullName: 'Alice User',
        email: 'alice@desk.io',
        termsAcceptedAt: '2026-11-10T18:00:00Z',
        termsVersion: '1.0',
        isActive: true,
        createdAt: '2026-11-10T18:00:00Z',
        updatedAt: '2026-11-10T18:00:00Z',
        lastLoginAt: '2026-11-10T18:00:00Z',
        version: 1,
      },
      workspace: {
        workspace_profile: {
          value: {
            theme: 'midnight',
            activeChartType: 'heikin-ashi',
            activeTimeframe: '15m',
            favoriteDrawingTools: ['trendline'],
            favoriteTimeframes: ['15m', '1h'],
            watchlists: [{ id: 'wl-a', name: 'Alice Perps', symbols: ['BINANCE:FUTURES:BTCUSDT'] }],
            activeWatchlistId: 'wl-a',
          },
        },
        workspace_layout: {
          value: {
            watchlistWidth: 375,
            watchlistCollapsed: false,
            leftPanelWidth: 250,
            leftPanelCollapsed: false,
          },
        },
      },
    });

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('titlebar-user-badge')).toHaveTextContent('Alice User');
      expect(screen.getByTestId('insiderview-app-shell').getAttribute('data-theme')).toBe('midnight');
      expect(screen.getByTestId('right-watchlist-shell').style.width).toBe('375px');
    });

    expect(useAppStore.getState().activeChartType).toBe('heikin-ashi');
    expect(useAppStore.getState().activeTimeframe).toBe('15m');

    // Alice customizes drawing tool + custom watchlist + persists workspace_profile
    fireEvent.click(screen.getByTestId('drawing-tool-trendline'));
    await waitFor(
      () => {
        expect(workspaceSaveSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            key: 'workspace_profile',
            value: expect.objectContaining({ activeDrawingTool: 'trendline', theme: 'midnight' }),
          }),
        );
      },
      { timeout: 1500 },
    );

    // Logout clears session & wipes workspace immediately via top-right User Profile dropdown
    fireEvent.click(screen.getByTestId('titlebar-user-badge'));
    await act(async () => {
      fireEvent.click(screen.getByTestId('logout-btn'));
    });

    await waitFor(() => {
      expect(logoutSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('auth-screen')).toBeInTheDocument();
      expect(useAppStore.getState().appTheme).toBe('dark');
      expect(useAppStore.getState().activeChartType).toBe('candlestick');
    });

    // User B logs in -> gets clean / User B-specific dark theme, Line chart, 4h timeframe (ZERO leakage from Alice)
    loginSpy.mockResolvedValueOnce({
      ok: true,
      authenticated: true,
      user: {
        id: 'user-b',
        fullName: 'Bob Swing',
        email: 'bob@desk.io',
        termsAcceptedAt: '2026-11-10T18:05:00Z',
        termsVersion: '1.0',
        isActive: true,
        createdAt: '2026-11-10T18:05:00Z',
        updatedAt: '2026-11-10T18:05:00Z',
        lastLoginAt: '2026-11-10T18:05:00Z',
        version: 1,
      },
      workspace: {
        workspace_profile: {
          value: {
            theme: 'dark',
            activeChartType: 'line',
            activeTimeframe: '4h',
            selectedInstrumentId: 'BINANCE:SPOT:ETHUSDT',
            selectedSymbol: 'ETHUSDT',
          },
        },
        workspace_layout: {
          value: {
            watchlistWidth: 280,
            watchlistCollapsed: false,
            leftPanelWidth: 236,
            leftPanelCollapsed: true,
          },
        },
      },
    });

    fireEvent.change(screen.getByTestId('login-email-input'), { target: { value: 'bob@desk.io' } });
    fireEvent.change(screen.getByTestId('login-password-input'), { target: { value: 'BobPass!9' } });
    fireEvent.click(screen.getByTestId('login-submit-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('titlebar-user-badge')).toHaveTextContent('Bob Swing');
      expect(screen.getByTestId('insiderview-app-shell').getAttribute('data-theme')).toBe('dark');
      expect(screen.getByTestId('right-watchlist-shell').style.width).toBe('280px');
    });
    expect(useAppStore.getState().activeChartType).toBe('line');
    expect(useAppStore.getState().activeTimeframe).toBe('4h');
    expect(useAppStore.getState().selectedSymbol).toBe('ETHUSDT');
    expect(screen.queryByTestId('left-market-panel')).not.toBeInTheDocument();
  });

  it('supports empty Default Watchlist, header-search Watchlist additions, create/rename/switch/delete, and restore across logout/login', async () => {
    const legacyMigrated = sanitizeUserWorkspacePreferences({
      activeWatchlistId: 'ALL_CATALOG',
      watchlists: [{ id: 'legacy-1', name: 'Saved Legacy', symbols: ['BINANCE:SPOT:ETHUSDT'] }],
    });
    expect(legacyMigrated.watchlists[0].symbols).toEqual(['BINANCE:SPOT:ETHUSDT']);
    expect(legacyMigrated.activeWatchlistId).toBe('legacy-1');

    getSessionSpy.mockResolvedValueOnce({
      ok: true,
      authenticated: true,
      rememberMe: true,
      user: {
        id: 'user-c',
        fullName: 'Charlie Flow',
        email: 'charlie@desk.io',
        termsAcceptedAt: '2026-11-10T18:00:00Z',
        termsVersion: '1.0',
        isActive: true,
        createdAt: '2026-11-10T18:00:00Z',
        updatedAt: '2026-11-10T18:00:00Z',
        lastLoginAt: '2026-11-10T18:00:00Z',
        version: 1,
      },
      workspace: {},
    });

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('new-watchlist-btn')).toBeInTheDocument();
      expect(screen.getByTestId('active-symbol-pill')).toBeInTheDocument();
    });

    // 1. New user starts with an empty Default Watchlist and NEVER shows full catalog
    expect(screen.getByTestId('watchlist-empty-state')).toBeInTheDocument();
    expect(screen.getByTestId('watchlist-visible-count')).toHaveTextContent(
      '0 instruments in Default Watchlist',
    );

    // 2. Click Add Instrument inside Watchlist -> opens Header Search discovery
    fireEvent.click(screen.getByTestId('watchlist-add-instrument-btn'));
    expect(await screen.findByTestId('symbol-search-dropdown')).toBeInTheDocument();

    // Filter Binance Spot + search BTCUSDT and open BTCUSDT Spot in chart (All, Spot, Futures tabs present)
    fireEvent.click(screen.getByTestId('exchange-pill-binance'));
    expect(screen.getByTestId('category-tab-futures')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('category-tab-spot'));
    fireEvent.change(screen.getByTestId('header-symbol-search-input'), {
      target: { value: 'BTCUSDT' },
    });
    expect(screen.getByTestId('header-search-result-BINANCE:SPOT:BTCUSDT')).toBeInTheDocument();
    expect(screen.queryByTestId('header-search-result-BINANCE:FUTURES:BTCUSDT')).toBeNull();

    // Add BTCUSDT Spot to Default Watchlist via quick add button
    fireEvent.click(screen.getByTestId('header-add-watchlist-BINANCE:SPOT:BTCUSDT'));
    const destBtn = screen.queryByTestId('header-watchlist-dest-default');
    if (destBtn) {
      fireEvent.click(destBtn);
    }
    fireEvent.click(screen.getByTestId('header-search-result-BINANCE:SPOT:BTCUSDT'));
    expect(screen.getByTestId('header-provider-badge')).toHaveTextContent('Binance·Spot');
    expect(screen.getByTestId('watchlist-item-BTCUSDT')).toBeInTheDocument();

    // 3. Create a second Watchlist ("Scalp Basket") and add ETHUSDT Spot via header search
    fireEvent.click(screen.getByTestId('new-watchlist-btn'));
    fireEvent.change(screen.getByTestId('new-watchlist-input'), {
      target: { value: 'Scalp Basket' },
    });
    fireEvent.click(screen.getByTestId('new-watchlist-submit'));
    const createdId = useAppStore.getState().watchlists[useAppStore.getState().watchlists.length - 1].id;

    fireEvent.click(screen.getByTestId('watchlist-add-instrument-btn'));
    fireEvent.click(screen.getByTestId('category-tab-spot'));
    fireEvent.change(screen.getByTestId('header-symbol-search-input'), {
      target: { value: 'ETHUSDT' },
    });
    fireEvent.click(screen.getByTestId('header-add-watchlist-BINANCE:SPOT:ETHUSDT'));
    const destCreatedBtn = screen.queryByTestId(`header-watchlist-dest-${createdId}`);
    if (destCreatedBtn) {
      fireEvent.click(destCreatedBtn);
    }
    fireEvent.keyDown(document, { key: 'Escape' });

    expect(screen.getByTestId('watchlist-item-ETHUSDT')).toBeInTheDocument();
    expect(screen.queryByTestId('watchlist-item-BTCUSDT')).not.toBeInTheDocument();

    // 4. Switch between Watchlists cleanly
    fireEvent.change(screen.getByTestId('watchlist-collection-select'), {
      target: { value: 'default' },
    });
    expect(screen.getByTestId('watchlist-item-BTCUSDT')).toBeInTheDocument();
    expect(screen.queryByTestId('watchlist-item-ETHUSDT')).not.toBeInTheDocument();

    // 5. Toggle favorite drawing tool (measure) and favorite timeframe (5m) + save workspace profile
    fireEvent.click(screen.getByTestId('drawing-tool-pos-trigger'));
    fireEvent.click(screen.getByTestId('drawing-pos-fav-measure'));
    fireEvent.click(screen.getByTestId('timeframe-dropdown-btn'));
    fireEvent.click(screen.getByTestId('tf-star-5m'));

    await waitFor(
      () => {
        expect(workspaceSaveSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            key: 'workspace_profile',
            value: expect.objectContaining({
              favoriteDrawingTools: expect.arrayContaining(['measure']),
              favoriteTimeframes: expect.arrayContaining(['5m']),
              watchlists: expect.arrayContaining([
                expect.objectContaining({
                  id: 'default',
                  name: 'Default Watchlist',
                  symbols: ['BINANCE:SPOT:BTCUSDT'],
                }),
                expect.objectContaining({
                  id: createdId,
                  name: 'Scalp Basket',
                  symbols: ['BINANCE:SPOT:ETHUSDT'],
                }),
              ]),
            }),
          }),
        );
      },
      { timeout: 1500 },
    );

    const savedProfile =
      workspaceSaveSpy.mock.calls[workspaceSaveSpy.mock.calls.length - 1][0].value;

    // 6. Logout wipes workspace, and logging back in restores BOTH watchlists accurately
    fireEvent.click(screen.getByTestId('titlebar-user-badge'));
    await act(async () => {
      fireEvent.click(screen.getByTestId('logout-btn'));
    });
    await waitFor(() => {
      expect(screen.getByTestId('auth-screen')).toBeInTheDocument();
      expect(screen.getByTestId('auth-showcase-stage')).toBeInTheDocument();
      expect(screen.getByTestId('auth-mini-terminal')).toBeInTheDocument();
      expect(screen.getByTestId('auth-logo-reveal-stage')).toBeInTheDocument();
    });

    // Chart tabs must strictly NOT be visible on the auth / login screen
    expect(screen.queryByTestId('titlebar-tabs-container')).not.toBeInTheDocument();

    loginSpy.mockResolvedValueOnce({
      ok: true,
      authenticated: true,
      user: {
        id: 'user-c',
        fullName: 'Charlie Flow',
        email: 'charlie@desk.io',
        termsAcceptedAt: '2026-11-10T18:00:00Z',
        termsVersion: '1.0',
        isActive: true,
        createdAt: '2026-11-10T18:00:00Z',
        updatedAt: '2026-11-10T18:00:00Z',
        lastLoginAt: '2026-11-10T18:00:00Z',
        version: 1,
      },
      workspace: {
        workspace_profile: { value: savedProfile },
      },
    });
    fireEvent.change(screen.getByTestId('login-email-input'), { target: { value: 'charlie@desk.io' } });
    fireEvent.change(screen.getByTestId('login-password-input'), { target: { value: 'CharliePass!9' } });
    fireEvent.click(screen.getByTestId('login-submit-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('titlebar-user-badge')).toHaveTextContent('Charlie Flow');
      expect(screen.getByTestId('watchlist-item-BTCUSDT')).toBeInTheDocument();
    });
    fireEvent.change(screen.getByTestId('watchlist-collection-select'), {
      target: { value: createdId },
    });
    expect(screen.getByTestId('watchlist-item-ETHUSDT')).toBeInTheDocument();
  });

  it('persists whole-app settings (watchlists, watchlistViewPrefs, chartSettings, workspaceLayout, drawings) on flush and restores after logout/login', async () => {
    const savedByKey: Record<string, Record<string, unknown>> = {};
    workspaceSaveSpy.mockImplementation(async (params: { key: string; value: Record<string, unknown> }) => {
      savedByKey[params.key] = params.value;
      return { ok: true, key: params.key, value: params.value, version: 1 };
    });

    const userObj = {
      id: 'user-whole',
      fullName: 'Vishal WholeApp',
      email: 'vishal@desk.io',
      termsAcceptedAt: '2026-11-11T07:00:00Z',
      termsVersion: '1.0',
      isActive: true,
      createdAt: '2026-11-11T07:00:00Z',
      updatedAt: '2026-11-11T07:00:00Z',
      lastLoginAt: '2026-11-11T07:00:00Z',
      version: 1,
    };

    getSessionSpy.mockResolvedValueOnce({
      ok: true,
      authenticated: true,
      rememberMe: true,
      user: userObj,
      workspace: {},
    });

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('new-watchlist-btn')).toBeInTheDocument();
    });

    // Mutate Watchlist, Watchlist View Prefs, Layout width, Chart Settings, Theme, Indicators, and Drawings
    act(() => {
      const store = useAppStore.getState();
      store.createUserWatchlist('Alpha Swing');
      const customWl = useAppStore.getState().watchlists.find((w) => w.name === 'Alpha Swing')!;
      store.addSymbolToWatchlist(customWl.id, 'BINANCE:SPOT:BTCUSDT');
      store.addSymbolToWatchlist(customWl.id, 'EXNESS:FOREX:EURUSD');
      store.updateWatchlistViewPrefs({
        tableView: false,
        showChange: true,
        showLogo: false,
        symbolDisplay: 'description',
      });
      store.setAppTheme('midnight');
      store.setWatchlistWidth(420);
      store.updateChartSettings({ showGrid: false, bullishColor: '#10B981' });
      store.addIndicator('vwap');
      store.addDrawing({
        id: 'drw-persist-1',
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        tool: 'trendline',
        points: [
          { timeSec: 1700000000, price: 70000 },
          { timeSec: 1700003600, price: 71000 },
        ],
        color: '#2962FF',
        createdAtMs: 1700000000000,
      });
    });

    // Simulate logout immediately (before timers or right on close) -> flushes all 4 keys
    fireEvent.click(screen.getByTestId('titlebar-user-badge'));
    await act(async () => {
      fireEvent.click(screen.getByTestId('logout-btn'));
    });

    await waitFor(() => {
      expect(screen.getByTestId('auth-screen')).toBeInTheDocument();
      expect(screen.getByTestId('auth-showcase-stage')).toBeInTheDocument();
      expect(screen.getByTestId('auth-mini-terminal')).toBeInTheDocument();
      expect(screen.getByTestId('auth-logo-reveal-stage')).toBeInTheDocument();
    });

    // Chart tabs must strictly NOT be visible on the auth / login screen
    expect(screen.queryByTestId('titlebar-tabs-container')).not.toBeInTheDocument();

    expect(savedByKey.workspace_profile).toBeDefined();
    expect(savedByKey.workspace_layout).toBeDefined();
    expect(savedByKey.chart_settings).toBeDefined();
    expect(savedByKey.chart_drawings).toBeDefined();

    // Verify clean reset while logged out
    expect(useAppStore.getState().watchlists).toEqual([
      { id: 'default', name: 'Default Watchlist', symbols: [] },
    ]);
    expect(useAppStore.getState().drawings).toEqual([]);
    expect(useAppStore.getState().watchlistViewPrefs.symbolDisplay).toBe('ticker');

    // Re-login with saved server workspace
    loginSpy.mockResolvedValueOnce({
      ok: true,
      authenticated: true,
      rememberMe: true,
      user: userObj,
      workspace: {
        workspace_profile: { value: savedByKey.workspace_profile },
        workspace_layout: { value: savedByKey.workspace_layout },
        chart_settings: { value: savedByKey.chart_settings },
        chart_drawings: { value: savedByKey.chart_drawings },
      },
    });

    fireEvent.change(screen.getByTestId('login-email-input'), {
      target: { value: 'vishal@desk.io' },
    });
    fireEvent.change(screen.getByTestId('login-password-input'), {
      target: { value: 'VishalPass!9' },
    });
    fireEvent.click(screen.getByTestId('login-submit-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('titlebar-user-badge')).toHaveTextContent('Vishal WholeApp');
    });

    const restored = useAppStore.getState();
    expect(restored.appTheme).toBe('midnight');
    expect(restored.watchlists.some((w) => w.name === 'Alpha Swing')).toBe(true);
    expect(
      restored.watchlists.find((w) => w.name === 'Alpha Swing')?.symbols,
    ).toEqual(['BINANCE:SPOT:BTCUSDT', 'EXNESS:FOREX:EURUSD']);
    expect(restored.watchlistViewPrefs).toEqual({
      tableView: false,
      showLast: true,
      showChange: true,
      showChangePct: true,
      showVolume: false,
      showLogo: false,
      symbolDisplay: 'description',
    });
    expect(restored.workspaceLayout.watchlistWidth).toBe(420);
    expect(restored.chartSettings.showGrid).toBe(false);
    expect(restored.chartSettings.bullishColor).toBe('#10B981');
    expect(restored.indicators.some((i) => i.typeId === 'vwap')).toBe(true);
    expect(restored.drawings).toHaveLength(1);
    expect(restored.drawings[0].id).toBe('drw-persist-1');
  });

  it('waits seamlessly for STARTING backend to become CONNECTED when Sign In is clicked', async () => {
    let pollCalls = 0;
    window.insiderview!.system.getStatus = vi.fn().mockImplementation(async () => {
      pollCalls += 1;
      if (pollCalls >= 2) {
        return {
          state: 'CONNECTED',
          port: 55111,
          uptimeSeconds: 1,
          database: null,
          lastCheckedAt: new Date().toISOString(),
          errorMessage: null,
        };
      }
      return {
        state: 'STARTING',
        port: null,
        uptimeSeconds: null,
        database: null,
        lastCheckedAt: new Date().toISOString(),
        errorMessage: null,
      };
    });

    useAppStore.getState().setConnectionState('STARTING');
    getSessionSpy.mockResolvedValue({ ok: true, authenticated: false });
    loginSpy.mockResolvedValueOnce({
      ok: true,
      authenticated: true,
      user: {
        id: 'user-wait',
        fullName: 'Ready User',
        email: 'ready@desk.io',
        termsAcceptedAt: '2026-11-11T08:00:00Z',
        termsVersion: '1.0',
        isActive: true,
        createdAt: '2026-11-11T08:00:00Z',
        updatedAt: '2026-11-11T08:00:00Z',
        lastLoginAt: '2026-11-11T08:00:00Z',
        version: 1,
      },
      workspace: {},
    });

    render(<App />);
    await waitFor(() => {
      expect(screen.getByTestId('login-email-input')).toBeInTheDocument();
    });

    fireEvent.change(screen.getByTestId('login-email-input'), { target: { value: 'ready@desk.io' } });
    fireEvent.change(screen.getByTestId('login-password-input'), { target: { value: 'ReadyPass!9' } });
    fireEvent.click(screen.getByTestId('login-submit-btn'));

    await waitFor(
      () => {
        expect(screen.getByTestId('titlebar-user-badge')).toHaveTextContent('Ready User');
      },
      { timeout: 3000 },
    );
    expect(loginSpy).toHaveBeenCalledTimes(1);
  });
});
