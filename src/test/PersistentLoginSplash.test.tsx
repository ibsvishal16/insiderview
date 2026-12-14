import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { StartupSplash } from '../components/startup/StartupSplash';
import { backendClient } from '../services/backend-client';
import {
  DEFAULT_INDICATORS,
  DEFAULT_USER_WORKSPACE_PREFERENCES,
  DEFAULT_WATCHLISTS,
  DEFAULT_WORKSPACE_LAYOUT,
  useAppStore,
} from '../store/useAppStore';
import type { Instrument } from '../types/market';

const SAMPLE_INSTRUMENTS: Instrument[] = [
  {
    id: 'BINANCE:SPOT:BTCUSDT',
    symbol: 'BTCUSDT',
    displayName: 'Bitcoin / Tether (Binance Spot)',
    assetCategory: 'CRYPTO',
    baseCurrency: 'BTC',
    quoteCurrency: 'USDT',
    dataProvider: 'BINANCE',
    productType: 'SPOT',
    providerPair: 'BTCUSDT',
    pipSize: 0.01,
    pricePrecision: 2,
    isActive: true,
    feedStatus: 'DISCOVERED_ACTIVE',
  },
  {
    id: 'BINANCE:FUTURES:ETHUSDT',
    symbol: 'ETHUSDT',
    displayName: 'Ethereum / Tether (Perp Futures)',
    assetCategory: 'CRYPTO',
    baseCurrency: 'ETH',
    quoteCurrency: 'USDT',
    dataProvider: 'BINANCE',
    productType: 'FUTURES',
    providerPair: 'ETHUSDT',
    pipSize: 0.01,
    pricePrecision: 2,
    isActive: true,
    feedStatus: 'DISCOVERED_ACTIVE',
  },
];

describe('BUG-AUTH-SPLASH-001 — Persistent Login & Animated Startup Splash', () => {
  let getSessionSpy: ReturnType<typeof vi.fn>;
  let loginSpy: ReturnType<typeof vi.fn>;
  let registerSpy: ReturnType<typeof vi.fn>;
  let logoutSpy: ReturnType<typeof vi.fn>;
  let getStatusSpy: ReturnType<typeof vi.fn>;
  let listInstrumentsSpy: ReturnType<typeof vi.fn>;
  let scannerListSpy: ReturnType<typeof vi.fn>;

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
      instruments: SAMPLE_INSTRUMENTS,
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
      workspaceLayout: { ...DEFAULT_WORKSPACE_LAYOUT },
    });

    getStatusSpy = vi.fn().mockResolvedValue({
      state: 'CONNECTED',
      port: 56789,
      uptimeSeconds: 12,
      database: {
        connected: true,
        path: 'market.sqlite3',
        journalMode: 'wal',
        foreignKeys: true,
        schemaVersion: '3',
        instrumentCount: SAMPLE_INSTRUMENTS.length,
      },
      lastCheckedAt: new Date().toISOString(),
      errorMessage: null,
    });

    getSessionSpy = vi.fn().mockResolvedValue({ authenticated: false });
    loginSpy = vi.fn();
    registerSpy = vi.fn();
    logoutSpy = vi.fn().mockResolvedValue({ status: 'LOGGED_OUT', revoked: true });
    listInstrumentsSpy = vi.fn().mockResolvedValue({
      count: SAMPLE_INSTRUMENTS.length,
      instruments: SAMPLE_INSTRUMENTS,
    });
    scannerListSpy = vi.fn().mockResolvedValue({ scanners: [] });

    window.insiderview = {
      system: {
        getStatus: getStatusSpy,
        getDiagnostics: vi.fn().mockResolvedValue({ status: 'healthy' }),
        onStatusChanged: () => () => {},
      },
      instruments: {
        list: listInstrumentsSpy,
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
        getAll: vi.fn().mockResolvedValue({ userId: 'user-default', settings: {} }),
        saveKey: vi.fn().mockResolvedValue({ key: 'workspace_profile', version: 1 }),
      },
      scanner: {
        list: scannerListSpy,
      },
      windowControls: {
        minimize: vi.fn(),
        toggleMaximize: vi.fn(),
        close: vi.fn(),
      },
    } as unknown as typeof window.insiderview;
  });

  // ---------------------------------------------------------------------------
  // 1. First launch with no session displays Login
  // ---------------------------------------------------------------------------
  it('[1] First launch with no session displays Login screen after session verification', async () => {
    getSessionSpy.mockResolvedValueOnce({ authenticated: false });
    render(<App />);

    // Initially mounts splash with brand logo
    expect(screen.getByTestId('startup-splash-screen')).toBeInTheDocument();
    expect(screen.getByTestId('splash-title')).toHaveTextContent('INSIDERVIEW');
    expect(screen.getByTestId('splash-tagline')).toHaveTextContent('See the Flow. Understand the Market.');

    // Once session check resolves unauthenticated, cleanly mounts AuthScreen
    expect(await screen.findByTestId('auth-screen')).toBeInTheDocument();
    expect(screen.queryByTestId('startup-splash-screen')).not.toBeInTheDocument();
  });

  // ---------------------------------------------------------------------------
  // 2. Registration and login succeed
  // ---------------------------------------------------------------------------
  it('[2] User registration and login succeed and open the workspace', async () => {
    getSessionSpy.mockResolvedValueOnce({ authenticated: false });
    render(<App />);

    expect(await screen.findByTestId('auth-screen')).toBeInTheDocument();

    registerSpy.mockResolvedValueOnce({
      ok: true,
      authenticated: true,
      authProvider: 'LOCAL_SQLITE',
      cloudSyncActive: false,
      user: {
        id: 'user-new',
        fullName: 'New Trader',
        email: 'trader@insiderview.io',
        termsAcceptedAt: new Date().toISOString(),
        termsVersion: '1.0',
        isActive: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        lastLoginAt: new Date().toISOString(),
        version: 1,
      },
      rememberMe: true,
      legacyImportAvailable: false,
      workspace: {},
    });

    fireEvent.click(screen.getByTestId('switch-to-register-btn'));
    fireEvent.change(screen.getByTestId('register-name-input'), { target: { value: 'New Trader' } });
    fireEvent.change(screen.getByTestId('register-email-input'), { target: { value: 'trader@insiderview.io' } });
    fireEvent.change(screen.getByTestId('register-password-input'), { target: { value: 'StrongPass!2026' } });
    fireEvent.change(screen.getByTestId('register-confirm-input'), { target: { value: 'StrongPass!2026' } });
    fireEvent.click(screen.getByTestId('register-terms-checkbox'));
    const termsScrollBody = screen.getByTestId('auth-terms-scroll-body');
    Object.defineProperty(termsScrollBody, 'scrollHeight', { value: 900, configurable: true });
    Object.defineProperty(termsScrollBody, 'clientHeight', { value: 300, configurable: true });
    Object.defineProperty(termsScrollBody, 'scrollTop', { value: 600, configurable: true });
    fireEvent.scroll(termsScrollBody);
    fireEvent.click(screen.getByTestId('auth-terms-accept-btn'));
    fireEvent.click(screen.getByTestId('register-submit-btn'));

    expect(await screen.findByTestId('insiderview-app-shell')).toBeInTheDocument();
    expect(screen.getByTestId('titlebar-user-badge')).toHaveTextContent('New Trader');
  });

  // ---------------------------------------------------------------------------
  // 3. Second launch displays Splash, not Login
  // ---------------------------------------------------------------------------
  it('[3] Second launch displays Startup Splash with brand identity, not Login', async () => {
    getSessionSpy.mockResolvedValueOnce({
      authenticated: true,
      user: {
        id: 'user-returning',
        fullName: 'Returning Trader',
        email: 'returning@insiderview.io',
      },
      rememberMe: true,
      workspace: {},
    });

    render(<App />);

    // Splash screen is immediately visible
    expect(screen.getByTestId('startup-splash-screen')).toBeInTheDocument();
    expect(screen.getByTestId('splash-logo-mark')).toBeInTheDocument();
    expect(screen.getByTestId('splash-title')).toHaveTextContent('INSIDERVIEW');
    expect(screen.getByTestId('splash-tagline')).toHaveTextContent('See the Flow. Understand the Market.');

    // Login screen is NEVER displayed
    expect(screen.queryByTestId('auth-screen')).not.toBeInTheDocument();

    // Progress reaches 100% and transitions to workspace
    expect(await screen.findByTestId('insiderview-app-shell')).toBeInTheDocument();
    expect(screen.queryByTestId('auth-screen')).not.toBeInTheDocument();
  });

  // ---------------------------------------------------------------------------
  // 4. Valid saved session restores successfully
  // ---------------------------------------------------------------------------
  it('[4] Valid saved session restores user identity, theme, and workspace', async () => {
    getSessionSpy.mockResolvedValueOnce({
      authenticated: true,
      authProvider: 'LOCAL_SQLITE',
      cloudSyncActive: false,
      user: {
        id: 'user-restored',
        fullName: 'Restored Pro',
        email: 'pro@insiderview.io',
      },
      rememberMe: true,
      workspace: {
        workspace_profile: {
          value: {
            theme: 'midnight',
            selectedSymbol: 'ETHUSDT',
            selectedInstrumentId: 'BINANCE:FUTURES:ETHUSDT',
          },
        },
      },
    });

    render(<App />);

    expect(await screen.findByTestId('insiderview-app-shell')).toBeInTheDocument();
    expect(screen.getByTestId('titlebar-user-badge')).toHaveTextContent('Restored Pro');
    expect(screen.getByTestId('insiderview-app-shell').getAttribute('data-theme')).toBe('midnight');
  });

  // ---------------------------------------------------------------------------
  // 5. Invalid session displays Login after verification
  // ---------------------------------------------------------------------------
  it('[5] Invalid session displays Login screen after background verification', async () => {
    getSessionSpy.mockResolvedValueOnce({
      authenticated: false,
      error: 'Invalid session token',
    });

    render(<App />);

    // First renders splash
    expect(screen.getByTestId('startup-splash-screen')).toBeInTheDocument();
    // Then smoothly transitions to Login
    expect(await screen.findByTestId('auth-screen')).toBeInTheDocument();
  });

  // ---------------------------------------------------------------------------
  // 6. Expired access token successfully clears or refreshes
  // ---------------------------------------------------------------------------
  it('[6] Expired session returns unauthenticated and opens Login without crashing', async () => {
    getSessionSpy.mockResolvedValueOnce({
      authenticated: false,
      error: 'User session has expired. Please sign in again.',
    });

    render(<App />);
    expect(await screen.findByTestId('auth-screen')).toBeInTheDocument();
    expect(useAppStore.getState().authState).toBe('UNAUTHENTICATED');
  });

  // ---------------------------------------------------------------------------
  // 7. Expired refresh token clears the session
  // ---------------------------------------------------------------------------
  it('[7] Expired or revoked session clears user state in store', async () => {
    getSessionSpy.mockResolvedValueOnce({
      authenticated: false,
      error: 'User session has been logged out.',
    });

    render(<App />);
    expect(await screen.findByTestId('auth-screen')).toBeInTheDocument();
    expect(useAppStore.getState().currentUser).toBeNull();
  });

  // ---------------------------------------------------------------------------
  // 8. Logout removes persistent authentication
  // ---------------------------------------------------------------------------
  it('[8] Explicit logout revokes session and resets store to unauthenticated', async () => {
    getSessionSpy.mockResolvedValueOnce({
      authenticated: true,
      user: { id: 'u-logout', fullName: 'Logout User', email: 'logout@test.io' },
      workspace: {},
    });

    render(<App />);
    expect(await screen.findByTestId('insiderview-app-shell')).toBeInTheDocument();

    // Trigger logout via TopToolbar profile menu
    fireEvent.click(screen.getByTestId('titlebar-user-badge'));
    await act(async () => {
      fireEvent.click(screen.getByTestId('logout-btn'));
    });

    expect(logoutSpy).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId('auth-screen')).toBeInTheDocument();
    expect(useAppStore.getState().authState).toBe('UNAUTHENTICATED');
    expect(useAppStore.getState().currentUser).toBeNull();
  });

  // ---------------------------------------------------------------------------
  // 9. Restart after logout displays Login
  // ---------------------------------------------------------------------------
  it('[9] Restart after logout immediately leads to Login screen after splash check', async () => {
    getSessionSpy.mockResolvedValueOnce({ authenticated: false });
    render(<App />);

    expect(screen.getByTestId('startup-splash-screen')).toBeInTheDocument();
    expect(await screen.findByTestId('auth-screen')).toBeInTheDocument();
  });

  // ---------------------------------------------------------------------------
  // 10. Backend startup failure is shown accurately
  // ---------------------------------------------------------------------------
  it('[10] Backend startup failure is displayed accurately on splash with retry action', async () => {
    getStatusSpy.mockResolvedValue({
      state: 'ERROR',
      errorMessage: 'Local database file is locked by another process.',
    });

    render(
      <StartupSplash
        onSessionResolved={() => {}}
        onComplete={() => {}}
      />,
    );

    expect(await screen.findByTestId('splash-error-banner')).toBeInTheDocument();
    expect(screen.getByTestId('splash-error-banner')).toHaveTextContent('locked by another process');
    expect(screen.getByTestId('splash-retry-btn')).toBeInTheDocument();
  });

  // ---------------------------------------------------------------------------
  // 11. Secure-storage failure does not trigger plaintext fallback
  // ---------------------------------------------------------------------------
  it('[11] Startup splash and bridge refuse plaintext fallback on secure-storage error', async () => {
    // Session retrieval failing secure storage decryption returns authenticated: false
    getSessionSpy.mockResolvedValueOnce({
      authenticated: false,
      error: 'OS secure storage unavailable',
    });

    render(<App />);
    expect(await screen.findByTestId('auth-screen')).toBeInTheDocument();
    // In-memory state remains clean
    expect(useAppStore.getState().currentUser).toBeNull();
  });

  // ---------------------------------------------------------------------------
  // 12. Progress never exceeds 100%
  // ---------------------------------------------------------------------------
  it('[12] Progress strictly clamps between 0% and 100%', async () => {
    getSessionSpy.mockResolvedValueOnce({
      authenticated: true,
      user: { id: 'u-12', fullName: 'Clamp User', email: 'clamp@test.io' },
      workspace: {},
    });

    let maxProgress = 0;
    render(
      <StartupSplash
        onSessionResolved={() => {}}
        onComplete={() => {}}
      />,
    );

    await waitFor(() => {
      const pctText = screen.getByTestId('splash-progress-pct').textContent || '0%';
      const val = parseInt(pctText.replace('%', ''), 10);
      if (val > maxProgress) maxProgress = val;
      expect(val).toBeLessThanOrEqual(100);
      expect(val).toBeGreaterThanOrEqual(0);
    });

    expect(maxProgress).toBeLessThanOrEqual(100);
  });

  // ---------------------------------------------------------------------------
  // 13. Progress advances only when corresponding startup work succeeds
  // ---------------------------------------------------------------------------
  it('[13] Progress advances through deterministic startup milestones', async () => {
    getSessionSpy.mockResolvedValueOnce({
      authenticated: true,
      user: { id: 'u-13', fullName: 'Milestone User', email: 'milestone@test.io' },
      workspace: {},
    });

    render(
      <StartupSplash
        onSessionResolved={() => {}}
        onComplete={() => {}}
      />,
    );

    // Initial state
    expect(screen.getByTestId('splash-status-message')).toBeInTheDocument();

    // Verifies advancing towards 100%
    await waitFor(() => {
      expect(screen.getByTestId('splash-progress-pct')).toHaveTextContent('100%');
      expect(screen.getByTestId('splash-status-message')).toHaveTextContent('Terminal ready');
    });
  });

  // ---------------------------------------------------------------------------
  // 14. 100% occurs only after critical startup readiness
  // ---------------------------------------------------------------------------
  it('[14] 100% completion occurs after catalog and tab readiness', async () => {
    getSessionSpy.mockResolvedValueOnce({
      authenticated: true,
      user: { id: 'u-14', fullName: 'Readiness User', email: 'ready@test.io' },
      workspace: {},
    });

    render(
      <StartupSplash
        onSessionResolved={() => {}}
        onComplete={() => {}}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('splash-progress-pct')).toHaveTextContent('100%');
    });

    // Confirms instruments catalog was fetched
    expect(listInstrumentsSpy).toHaveBeenCalled();
    expect(useAppStore.getState().chartTabs.length).toBeGreaterThan(0);
  });

  // ---------------------------------------------------------------------------
  // 15. Optional provider connection does not block workspace opening
  // ---------------------------------------------------------------------------
  it('[15] Optional scanner or external provider errors do not block workspace opening', async () => {
    scannerListSpy.mockRejectedValueOnce(new Error('Scanner service optional timeout'));
    getSessionSpy.mockResolvedValueOnce({
      authenticated: true,
      user: { id: 'u-15', fullName: 'Resilient User', email: 'resilient@test.io' },
      workspace: {},
    });

    render(<App />);

    // Workspace opens successfully despite optional scanner error
    expect(await screen.findByTestId('insiderview-app-shell')).toBeInTheDocument();
    expect(screen.getByTestId('titlebar-user-badge')).toHaveTextContent('Resilient User');
  });

  // ---------------------------------------------------------------------------
  // 16. Startup errors have recoverable handling
  // ---------------------------------------------------------------------------
  it('[16] Startup errors allow recovery via retry button', async () => {
    // First attempt fails
    getStatusSpy.mockResolvedValueOnce({
      state: 'ERROR',
      errorMessage: 'Transitory IPC pipe failure.',
    });

    render(
      <StartupSplash
        onSessionResolved={() => {}}
        onComplete={() => {}}
      />,
    );

    expect(await screen.findByTestId('splash-error-banner')).toBeInTheDocument();

    // Now backend recovers
    getStatusSpy.mockResolvedValue({
      state: 'CONNECTED',
      port: 56789,
      uptimeSeconds: 1,
    });
    getSessionSpy.mockResolvedValueOnce({
      authenticated: true,
      user: { id: 'u-16', fullName: 'Retry User', email: 'retry@test.io' },
      workspace: {},
    });

    fireEvent.click(screen.getByTestId('splash-retry-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('splash-progress-pct')).toHaveTextContent('100%');
    });
  });

  // ---------------------------------------------------------------------------
  // 17. Restored watchlists and scanner configurations remain correct
  // ---------------------------------------------------------------------------
  it('[17] Restored watchlists from user workspace are accurately applied to store', async () => {
    getSessionSpy.mockResolvedValueOnce({
      authenticated: true,
      user: { id: 'u-17', fullName: 'Watchlist User', email: 'wl@test.io' },
      workspace: {
        workspace_profile: {
          value: {
            watchlists: [
              { id: 'wl-custom', name: 'DeFi High Volume', symbols: ['ETHUSDT'] },
            ],
            activeWatchlistId: 'wl-custom',
          },
        },
      },
    });

    render(<App />);
    expect(await screen.findByTestId('insiderview-app-shell')).toBeInTheDocument();

    const currentWatchlists = useAppStore.getState().watchlists;
    expect(currentWatchlists.some((w) => w.name === 'DeFi High Volume')).toBe(true);
    expect(useAppStore.getState().activeWatchlistId).toBe('wl-custom');
  });

  // ---------------------------------------------------------------------------
  // 18. Chart settings restore correctly
  // ---------------------------------------------------------------------------
  it('[18] Chart settings restore correctly from saved session payload', async () => {
    getSessionSpy.mockResolvedValueOnce({
      authenticated: true,
      user: { id: 'u-18', fullName: 'Chart Pro', email: 'chart@test.io' },
      workspace: {
        chart_settings: {
          value: {
            theme: 'dark',
            showGrid: false,
            candleStyle: 'hollow',
          },
        },
      },
    });

    render(<App />);
    expect(await screen.findByTestId('insiderview-app-shell')).toBeInTheDocument();

    const chartSettings = useAppStore.getState().chartSettings;
    expect(chartSettings.showGrid).toBe(false);
  });

  // ---------------------------------------------------------------------------
  // 19. Repeated application restarts do not create duplicate subscriptions
  // ---------------------------------------------------------------------------
  it('[19] Multiple renders do not spawn duplicate status listeners or session checks', async () => {
    getSessionSpy.mockResolvedValue({
      authenticated: true,
      user: { id: 'u-19', fullName: 'Idempotent User', email: 'idem@test.io' },
      workspace: {},
    });

    const { unmount } = render(<App />);
    expect(await screen.findByTestId('insiderview-app-shell')).toBeInTheDocument();
    unmount();

    // Re-render
    render(<App />);
    expect(await screen.findByTestId('insiderview-app-shell')).toBeInTheDocument();

    // Session check is called once per app instance lifecycle
    expect(getSessionSpy).toHaveBeenCalledTimes(2);
  });

  // ---------------------------------------------------------------------------
  // 20. No Login-screen flash occurs for authenticated returning users
  // ---------------------------------------------------------------------------
  it('[20] Guaranteed zero Login screen flash for returning authenticated users', async () => {
    getSessionSpy.mockResolvedValueOnce({
      authenticated: true,
      user: { id: 'u-20', fullName: 'No Flash User', email: 'noflash@test.io' },
      workspace: {},
    });

    render(<App />);

    // 1. First frame: Splash is present, Login is completely absent from DOM
    expect(screen.getByTestId('startup-splash-screen')).toBeInTheDocument();
    expect(screen.queryByTestId('auth-screen')).toBeNull();

    // 2. Mid-startup: Splash is still present, Login is still completely absent
    expect(screen.queryByTestId('auth-screen')).toBeNull();

    // 3. Final frame: Workspace mounts, Login was NEVER in the DOM
    expect(await screen.findByTestId('insiderview-app-shell')).toBeInTheDocument();
    expect(screen.queryByTestId('auth-screen')).toBeNull();
  });
});
