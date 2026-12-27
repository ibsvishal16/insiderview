import React, { Suspense, useEffect, useRef, useState } from 'react';
import { AlertCircle, ArrowUpCircle, Minimize2, Minus, Square, WifiOff, X } from 'lucide-react';
import { AuthScreen } from './components/auth/AuthScreen';
import { TitleBar } from './components/layout/TitleBar';
import { PanelErrorBoundary } from './components/layout/PanelErrorBoundary';
import { StartupSplash } from './components/startup/StartupSplash';
import { lazyWithRetry } from './utils/lazyWithRetry';
import { backendClient } from './services/backend-client';
import { historicalDataManager } from './services/historical-data-manager';
import { rendererFrameCapController } from './utils/frameRateLimiter';
import { persistUiSessionSnapshot, useAppStore } from './store/useAppStore';
import { alertAudioManager } from './utils/alert-audio';
import type { UnifiedAlertEvent } from './types/scanner';
import type { ChartType } from './types/market';
import { parseTimeframeInput } from './utils/timeframe';
import { buildQuoteTickerSnapshot, findBestTickerSnapshot, isCandleMatchingChart } from './utils/live-price';
import { formatBrowserTabTitle } from './utils/liveDataSource';
import { matchHotkeyAction, sanitizeHotkeyBindings } from './utils/hotkeyManager';
import { multiWindowLinkBus } from './utils/multiWindowLinkBus';
import { computeAtmBracketPrices } from './utils/smartDomAtm';

const TopToolbar = lazyWithRetry(() => import('./components/layout/TopToolbar').then((module) => ({ default: module.TopToolbar })), { name: 'TopToolbar' });
const LeftDrawingBar = lazyWithRetry(() => import('./components/layout/LeftDrawingBar').then((module) => ({ default: module.LeftDrawingBar })), { name: 'LeftDrawingBar' });
const ChartViewportSlot = lazyWithRetry(() => import('./components/chart/ChartViewportSlot').then((module) => ({ default: module.ChartViewportSlot })), { name: 'ChartViewportSlot' });
const LegacyImportBanner = lazyWithRetry(() => import('./components/layout/LegacyImportBanner').then((module) => ({ default: module.LegacyImportBanner })), { name: 'LegacyImportBanner' });
const RightMarketDock = lazyWithRetry(() => import('./components/layout/RightMarketDock').then((module) => ({ default: module.RightMarketDock })), { name: 'RightMarketDock' });
const StatusBar = lazyWithRetry(() => import('./components/layout/StatusBar').then((module) => ({ default: module.StatusBar })), { name: 'StatusBar' });
const BottomTradingPanel = lazyWithRetry(() => import('./components/layout/BottomTradingPanel').then((module) => ({ default: module.BottomTradingPanel })), { name: 'BottomTradingPanel' });
const TradingJournalPanel = lazyWithRetry(() => import('./components/journal/TradingJournalPanel').then((module) => ({ default: module.TradingJournalPanel })), { name: 'TradingJournalPanel' });
const EconomicCalendarPanel = lazyWithRetry(() => import('./components/layout/EconomicCalendarPanel').then((module) => ({ default: module.EconomicCalendarPanel })), { name: 'EconomicCalendarPanel' });
const CotReportPanel = lazyWithRetry(() => import('./components/layout/CotReportPanel').then((module) => ({ default: module.CotReportPanel })), { name: 'CotReportPanel' });
const CreateAlertDialog = lazyWithRetry(() => import('./components/alerts/CreateAlertDialog').then((module) => ({ default: module.CreateAlertDialog })), { name: 'CreateAlertDialog' });
const TriggeredAlertModal = lazyWithRetry(() => import('./components/alerts/TriggeredAlertModal').then((module) => ({ default: module.TriggeredAlertModal })), { name: 'TriggeredAlertModal' });
const FyersSettingsModal = lazyWithRetry(() => import('./components/settings/FyersSettingsModal').then((module) => ({ default: module.FyersSettingsModal })), { name: 'FyersSettingsModal' });
const ExnessSettingsModal = lazyWithRetry(() => import('./components/settings/ExnessSettingsModal').then((module) => ({ default: module.ExnessSettingsModal })), { name: 'ExnessSettingsModal' });
const AppUpdateModal = lazyWithRetry(() => import('./components/settings/AppUpdateModal').then((module) => ({ default: module.AppUpdateModal })), { name: 'AppUpdateModal' });
const AboutModal = lazyWithRetry(() => import('./components/help/AboutModal').then((module) => ({ default: module.AboutModal })), { name: 'AboutModal' });
const UserManualModal = lazyWithRetry(() => import('./components/help/UserManualModal').then((module) => ({ default: module.UserManualModal })), { name: 'UserManualModal' });
const PythonStudioModal = lazyWithRetry(() => import('./components/scripts/PythonStudioModal').then((module) => ({ default: module.PythonStudioModal })), { name: 'PythonStudioModal' });
const AiAssistantModal = lazyWithRetry(() => import('./components/ai/AiAssistantModal').then((module) => ({ default: module.AiAssistantModal })), { name: 'AiAssistantModal' });
const OptionChainModal = lazyWithRetry(() => import('./components/options/OptionChainModal').then((module) => ({ default: module.OptionChainModal })), { name: 'OptionChainModal' });
const ScannerWorkspace = lazyWithRetry(() => import('./components/scanner/ScannerWorkspace').then((module) => ({ default: module.ScannerWorkspace })), { name: 'ScannerWorkspace' });
const CommandPaletteModal = lazyWithRetry(() => import('./components/layout/CommandPaletteModal').then((module) => ({ default: module.CommandPaletteModal })), { name: 'CommandPaletteModal' });
const HotkeyManagerModal = lazyWithRetry(() => import('./components/settings/HotkeyManagerModal').then((module) => ({ default: module.HotkeyManagerModal })), { name: 'HotkeyManagerModal' });

interface GlobalErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
  componentStack: string | null;
}

export class GlobalErrorBoundary extends React.Component<
  { children: React.ReactNode },
  GlobalErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, error: null, componentStack: null };
  }

  static getDerivedStateFromError(error: Error): Partial<GlobalErrorBoundaryState> {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error('[GlobalErrorBoundary] Interface crash intercepted:', error, errorInfo);
    const componentStack = errorInfo?.componentStack?.trim() || null;
    this.setState({ componentStack });
    try {
      sessionStorage.setItem(
        'iv_last_render_crash',
        JSON.stringify({
          at: new Date().toISOString(),
          message: error?.message ?? String(error),
          stack: error?.stack?.slice(0, 1200) ?? '',
          componentStack: componentStack?.slice(0, 800) ?? '',
        }),
      );
    } catch {
      // Ignore storage quota or SSR errors
    }
  }

  handleReload = () => {
    window.location.reload();
  };

  handleClose = () => {
    const isWeb =
      typeof window !== 'undefined' &&
      (!window.insiderview || Boolean(window.insiderview.__isWebRuntime));
    if (isWeb) {
      try {
        const cs = typeof caches !== 'undefined' ? caches : null;
        if (cs) {
          void cs
            .keys()
            .then((keys) => Promise.all(keys.map((k) => cs.delete(k))))
            .finally(() => window.location.reload());
          return;
        }
      } catch {
        // Fallback to direct reload
      }
      window.location.reload();
      return;
    }
    void window.insiderview?.windowControls.close();
  };

  render() {
    if (this.state.hasError) {
      const isWebRecovery =
        typeof window !== 'undefined' &&
        (!window.insiderview || Boolean(window.insiderview.__isWebRuntime));
      return (
        <div
          className="app-shell"
          data-testid="interface-recovery-screen"
          style={{
            width: '100vw',
            height: '100dvh',
            display: 'flex',
            flexDirection: 'column',
            backgroundColor: '#131722',
            color: '#f1f5f9',
            overflow: 'hidden',
          }}
        >
          {/* Recovery TitleBar - ALWAYS present with working close button */}
          <header
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '0 12px',
              height: '36px',
              backgroundColor: '#181c27',
              borderBottom: '1px solid #2a2e39',
              userSelect: 'none',
              WebkitAppRegion: 'drag',
            } as any}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', fontWeight: 600 }}>
              <span>{isWebRecovery ? 'Insiderview Web' : 'Insiderview Desktop'}</span>
              <span
                style={{
                  fontSize: '10px',
                  padding: '2px 6px',
                  borderRadius: '4px',
                  backgroundColor: 'rgba(239, 68, 68, 0.2)',
                  color: '#ef4444',
                  fontWeight: 600,
                }}
              >
                Recovery Mode
              </span>
            </div>
            {!isWebRecovery && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '2px', WebkitAppRegion: 'no-drag' } as any}>
                <button
                  type="button"
                  onClick={() => void window.insiderview?.windowControls.minimize()}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: '#94a3b8',
                    cursor: 'pointer',
                    padding: '6px 10px',
                    display: 'grid',
                    placeItems: 'center',
                  }}
                  title="Minimize"
                >
                  <Minus size={13} />
                </button>
                <button
                  type="button"
                  onClick={() => void window.insiderview?.windowControls.toggleMaximize()}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: '#94a3b8',
                    cursor: 'pointer',
                    padding: '6px 10px',
                    display: 'grid',
                    placeItems: 'center',
                  }}
                  title="Maximize"
                >
                  <Square size={11} />
                </button>
                <button
                  type="button"
                  data-testid="recovery-close-btn"
                  onClick={this.handleClose}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: '#ef4444',
                    cursor: 'pointer',
                    padding: '6px 10px',
                    display: 'grid',
                    placeItems: 'center',
                  }}
                  title="Close Application"
                >
                  <X size={14} />
                </button>
              </div>
            )}
          </header>

          {/* Recovery Dialog Body */}
          <div style={{ flex: 1, display: 'grid', placeItems: 'center', padding: '24px' }}>
            <div
              style={{
                maxWidth: '480px',
                width: '100%',
                backgroundColor: '#1e222d',
                border: '1px solid #2a2e39',
                borderRadius: '12px',
                padding: '28px',
                textAlign: 'center',
                boxShadow: '0 20px 48px rgba(0,0,0,0.7)',
              }}
            >
              <div
                style={{
                  width: '48px',
                  height: '48px',
                  borderRadius: '50%',
                  backgroundColor: 'rgba(239, 68, 68, 0.15)',
                  color: '#ef4444',
                  display: 'grid',
                  placeItems: 'center',
                  margin: '0 auto 16px',
                }}
              >
                <AlertCircle size={24} />
              </div>
              <h2 style={{ fontSize: '17px', fontWeight: 600, marginBottom: '8px' }}>
                Interface Rendering Recovery
              </h2>
              <p style={{ fontSize: '12px', color: '#94a3b8', lineHeight: '1.6', marginBottom: '16px' }}>
                The workspace encountered an unexpected rendering exception. You can restore the interface safely or close the window.
              </p>
              {this.state.error?.message && (
                <div
                  style={{
                    backgroundColor: 'rgba(0, 0, 0, 0.35)',
                    padding: '8px 12px',
                    borderRadius: '6px',
                    fontSize: '11px',
                    color: '#f87171',
                    fontFamily: 'var(--font-ui)',
                    marginBottom: '20px',
                    wordBreak: 'break-word',
                  }}
                >
                  <div>{this.state.error.message}</div>
                  {this.state.componentStack && (
                    <div
                      data-testid="recovery-component-trace"
                      style={{
                        marginTop: '6px',
                        fontSize: '10px',
                        color: '#94a3b8',
                        whiteSpace: 'pre-wrap',
                        textAlign: 'left',
                        maxHeight: '72px',
                        overflow: 'auto',
                      }}
                    >
                      {this.state.componentStack.split('\n').slice(0, 3).join('\n')}
                    </div>
                  )}
                </div>
              )}
              <div style={{ display: 'flex', gap: '10px', justifyContent: 'center' }}>
                <button
                  type="button"
                  data-testid="recovery-reload-btn"
                  onClick={this.handleReload}
                  style={{
                    padding: '8px 20px',
                    backgroundColor: '#2962ff',
                    color: '#fff',
                    border: 'none',
                    borderRadius: '6px',
                    fontWeight: 600,
                    fontSize: '13px',
                    cursor: 'pointer',
                  }}
                >
                  Restore & Reload
                </button>
                <button
                  type="button"
                  onClick={this.handleClose}
                  style={{
                    padding: '8px 18px',
                    backgroundColor: 'rgba(239, 68, 68, 0.15)',
                    color: '#ef4444',
                    border: '1px solid rgba(239, 68, 68, 0.3)',
                    borderRadius: '6px',
                    fontWeight: 600,
                    fontSize: '13px',
                    cursor: 'pointer',
                  }}
                >
                  {isWebRecovery ? 'Clear Cache & Reload' : 'Close Window'}
                </button>
              </div>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export const App: React.FC = () => {
  return (
    <GlobalErrorBoundary>
      <AppContent />
    </GlobalErrorBoundary>
  );
};

const AppContent: React.FC = () => {
  const authState = useAppStore((s) => s.authState);
  const currentUserId = useAppStore((s) => s.currentUser?.id ?? null);
  const appTheme = useAppStore((s) => s.appTheme);
  const isZenMode = useAppStore((s) => s.isZenMode);
  const setZenMode = useAppStore((s) => s.setZenMode);
  const toggleZenMode = useAppStore((s) => s.toggleZenMode);
  const toggleCommandPalette = useAppStore((s) => s.toggleCommandPalette);
  const activeWorkspace = useAppStore((s) => s.activeWorkspace);
  const chartTabs = useAppStore((s) => s.chartTabs);
  const activeTabId = useAppStore((s) => s.activeTabId);
  const activeTab = chartTabs.find((t) => t.id === activeTabId);

  const setBackendStatus = useAppStore((s) => s.setBackendStatus);
  const setConnectionState = useAppStore((s) => s.setConnectionState);
  const setInstruments = useAppStore((s) => s.setInstruments);
  const setSelectedSymbol = useAppStore((s) => s.setSelectedSymbol);
  const setCategoryFilter = useAppStore((s) => s.setCategoryFilter);
  const setActiveTimeframe = useAppStore((s) => s.setActiveTimeframe);
  const updateChartSettings = useAppStore((s) => s.updateChartSettings);
  const setWorkspaceLayout = useAppStore((s) => s.setWorkspaceLayout);
  const setActiveChartType = useAppStore((s) => s.setActiveChartType);
  const setSettingsModalOpen = useAppStore((s) => s.setSettingsModalOpen);
  const setUpdateModalOpen = useAppStore((s) => s.setUpdateModalOpen);
  const isCreateAlertModalOpen = useAppStore((s) => s.isCreateAlertModalOpen);
  const hasActiveAlertToast = useAppStore(
    (s) => Boolean(s.activeTriggeredAlertToast || s.activeUnifiedAlertToast),
  );
  const isExnessSettingsModalOpen = useAppStore((s) => s.isExnessSettingsModalOpen);
  const isFyersSettingsModalOpen = useAppStore((s) => s.isFyersSettingsModalOpen);
  const isUpdateModalOpen = useAppStore((s) => s.isUpdateModalOpen);
  const isAboutModalOpen = useAppStore((s) => s.isAboutModalOpen);
  const isUserManualModalOpen = useAppStore((s) => s.isUserManualModalOpen);
  const isPythonStudioOpen = useAppStore((s) => s.isPythonStudioOpen);
  const isAiAssistantOpen = useAppStore((s) => s.isAiAssistantOpen);
  const isCommandPaletteOpen = useAppStore((s) => s.isCommandPaletteOpen);
  const isHotkeyModalOpen = useAppStore((s) => s.isHotkeyModalOpen);
  const updaterState = useAppStore((s) => s.updaterState);
  const setUpdaterState = useAppStore((s) => s.setUpdaterState);
  const dismissedUpdateVersion = useAppStore((s) => s.dismissedUpdateVersion);
  const dismissUpdateBanner = useAppStore((s) => s.dismissUpdateBanner);
  const setAuthChecking = useAppStore((s) => s.setAuthChecking);
  const setAuthenticatedSession = useAppStore((s) => s.setAuthenticatedSession);
  const clearAuthSessionAndResetWorkspace = useAppStore(
    (s) => s.clearAuthSessionAndResetWorkspace,
  );

  const hasCheckedInitialAuthRef = useRef(false);
  const hasLoadedLegacySettingsRef = useRef(false);
  const isPopoutWindow =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('popout') === '1';
  const [splashFinished, setSplashFinished] = useState(isPopoutWindow);
  const [authInitialMode, setAuthInitialMode] = useState<'login' | 'register'>('login');
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onOffline = () => setIsOnline(false);
    const onOnline = () => setIsOnline(true);
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
    };
  }, []);

  useEffect(() => {
    if (authState === 'AUTHENTICATED') {
      setAuthInitialMode('login');
    }
  }, [authState]);

  const hasAuthBridge = Boolean(window.insiderview?.auth);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      (window as unknown as { useAppStore?: typeof useAppStore }).useAppStore = useAppStore;
    }
    const detected = rendererFrameCapController.detectOptimalProfile();
    rendererFrameCapController.setHardwareProfile(detected);
    historicalDataManager.applyHardwareProfileBudgets(
      rendererFrameCapController.getProfileBudgets(detected),
    );
  }, []);

  // Hydrate authenticated session silently when opened as a popped-out tab/window (`?popout=1`)
  useEffect(() => {
    if (!isPopoutWindow || !hasAuthBridge || hasCheckedInitialAuthRef.current) return;
    hasCheckedInitialAuthRef.current = true;
    let active = true;
    void window.insiderview?.auth
      ?.getSession()
      .then((session) => {
        if (!active || !session) return;
        if (session.authenticated && session.user) {
          setAuthenticatedSession(session);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [isPopoutWindow, hasAuthBridge, setAuthenticatedSession]);

  // Idle-prefetch core workspace JS chunks ONLY well after Login screen LCP settles (skip on Data-Saver/2G)
  useEffect(() => {
    if (authState !== 'UNAUTHENTICATED') return;
    if (typeof process !== 'undefined' && (process.env.NODE_ENV === 'test' || process.env.VITEST === 'true')) {
      return;
    }
    const conn = (navigator as unknown as { connection?: { saveData?: boolean; effectiveType?: string } })?.connection;
    if (conn?.saveData || conn?.effectiveType === '2g' || conn?.effectiveType === 'slow-2g') {
      return;
    }
    let idleId: number | null = null;
    const runPrefetch = () => {
      void import('./components/layout/TopToolbar');
      void import('./components/layout/LeftDrawingBar');
      void import('./components/chart/ChartViewportSlot');
      void import('./components/layout/RightMarketDock');
      void import('./components/layout/StatusBar');
    };
    const timer = window.setTimeout(() => {
      const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number })
        .requestIdleCallback;
      if (typeof ric === 'function') {
        idleId = ric(runPrefetch, { timeout: 4000 });
      } else {
        runPrefetch();
      }
    }, 2800);
    return () => {
      window.clearTimeout(timer);
      const cic = (window as unknown as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
      if (idleId !== null && typeof cic === 'function') {
        cic(idleId);
      }
    };
  }, [authState]);

  // Idle-prefetch Insiderview AI chunk in production builds once authenticated so opening AI is instant
  // (skipped in Vite dev mode so startup stays crisp without eager unbundled TS transform overhead)
  useEffect(() => {
    if (authState !== 'AUTHENTICATED') return;
    if (import.meta.env.DEV) return;
    if (typeof process !== 'undefined' && (process.env.NODE_ENV === 'test' || process.env.VITEST === 'true')) {
      return;
    }
    const conn = (navigator as unknown as { connection?: { saveData?: boolean; effectiveType?: string } })?.connection;
    if (conn?.saveData || conn?.effectiveType === '2g' || conn?.effectiveType === 'slow-2g') {
      return;
    }
    let idleId: number | null = null;
    const warmAiChunk = () => {
      void import('./components/ai/AiAssistantModal').catch(() => undefined);
    };
    const timer = window.setTimeout(() => {
      const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number })
        .requestIdleCallback;
      if (typeof ric === 'function') {
        idleId = ric(warmAiChunk, { timeout: 5000 });
      } else {
        warmAiChunk();
      }
    }, 3500);
    return () => {
      window.clearTimeout(timer);
      const cic = (window as unknown as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
      if (idleId !== null && typeof cic === 'function') {
        cic(idleId);
      }
    };
  }, [authState]);

  // Defer updater metadata + GitHub check until after user authenticates (zero network contention on Login screen)
  useEffect(() => {
    if (authState !== 'AUTHENTICATED') return;
    const updaterApi = typeof window !== 'undefined' ? window.insiderview?.updater : undefined;
    if (!updaterApi) return;

    let active = true;
    let githubTimer: number | null = null;
    updaterApi
      .getInfo()
      .then((info) => {
        if (!active || !info) return;
        setUpdaterState(info);
        if (info.githubRepo && info.autoCheckGithub !== false && updaterApi.checkGithub) {
          const checkGithub = updaterApi.checkGithub;
          githubTimer = window.setTimeout(() => {
            if (!active) return;
            void checkGithub().then((checked) => {
              if (active && checked) setUpdaterState(checked);
            });
          }, 4000);
        }
      })
      .catch(() => {
        // Ignore non-fatal updater query failure on startup
      });

    const unsub = updaterApi.onStateChanged?.((next) => {
      if (active && next) {
        setUpdaterState(next);
      }
    });

    return () => {
      active = false;
      if (githubTimer !== null) window.clearTimeout(githubTimer);
      unsub?.();
    };
  }, [authState, setUpdaterState]);

  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const chartTypeParam = params.get('chartType') as ChartType | null;
      if (
        chartTypeParam &&
        ['candlestick', 'line', 'heikin-ashi', 'renko'].includes(chartTypeParam)
      ) {
        setActiveChartType(chartTypeParam);
      }
      const instrumentIdParam = params.get('instrumentId');
      const symbolParam = params.get('symbol');
      if (instrumentIdParam || symbolParam) {
        useAppStore
          .getState()
          .applyRemoteLinkedSymbol(
            instrumentIdParam || symbolParam || '',
            symbolParam || instrumentIdParam || '',
          );
      }
      const categoryParam = params.get('category');
      if (
        categoryParam &&
        ['ALL', 'SPOT', 'FUTURES', 'FOREX', 'CRYPTO'].includes(categoryParam.toUpperCase())
      ) {
        setCategoryFilter(
          categoryParam.toUpperCase() as 'ALL' | 'SPOT' | 'FUTURES' | 'FOREX' | 'CRYPTO',
        );
      }
      const tfParam = params.get('timeframe');
      if (tfParam) {
        const parsedTf = parseTimeframeInput(tfParam);
        if (parsedTf) {
          setActiveTimeframe(parsedTf.canonical as never);
        }
      }
      if (params.get('openSettings') === '1') {
        setSettingsModalOpen(true);
      }
      if (params.get('openOptionChain') === '1' || params.get('view') === 'option-chain') {
        const und = params.get('underlying') || 'BTC';
        const prov = params.get('provider') || 'BINANCE';
        useAppStore.getState().openOptionChainTab(und, prov);
      } else if (params.get('view') === 'scanner') {
        useAppStore.getState().setActiveWorkspace('scanner');
      } else if (params.get('view') === 'journal') {
        useAppStore.getState().setActiveWorkspace('journal');
      } else if (params.get('view') === 'calendar') {
        useAppStore.getState().setActiveWorkspace('calendar');
      } else if (params.get('view') === 'cot') {
        useAppStore.getState().setActiveWorkspace('cot');
      }
    } catch {
      // Ignore query param parsing errors
    }
  }, [
    setActiveChartType,
    setActiveTimeframe,
    setCategoryFilter,
    setSelectedSymbol,
    setSettingsModalOpen,
  ]);

  useEffect(() => {
    let isMounted = true;
    const bridge = window.insiderview;
    if (!bridge) {
      return;
    }

    const loadLegacyOrRestoreSession = async () => {
      if (bridge.auth) {
        // Session restoration and startup lifecycle is coordinated exclusively by StartupSplash
        return;
      }
      if (hasLoadedLegacySettingsRef.current) {
        return;
      }
      hasLoadedLegacySettingsRef.current = true;
      const [savedChart, savedLayout] = await Promise.all([
        backendClient.loadChartSettings(),
        backendClient.loadWorkspaceLayout(),
      ]);
      if (isMounted) {
        updateChartSettings(savedChart);
        setWorkspaceLayout(savedLayout);
      }
    };

    let quickPollTimer: ReturnType<typeof setTimeout> | null = null;
    let backendSyncInFlight = false;
    let hasLoadedCatalog = false;
    let lastKnownState: string | null = null;
    let lastKnownInstrumentCount: number | null = null;

    const refreshCatalogIfNeeded = async (status: { state: string; database?: { instrumentCount?: number } | null }) => {
      const nextCount = status.database?.instrumentCount ?? null;
      const shouldFetch =
        !hasLoadedCatalog ||
        lastKnownState !== 'CONNECTED' ||
        (nextCount !== null && nextCount !== lastKnownInstrumentCount);
      lastKnownState = status.state;
      if (!shouldFetch) return;
      const catalog = await bridge.instruments.list();
      if (isMounted) {
        hasLoadedCatalog = true;
        lastKnownInstrumentCount = nextCount ?? catalog.instruments?.length ?? null;
        setInstruments(catalog.instruments);
      }
    };

    const applyBackendStatusIfChanged = (nextStatus: Parameters<typeof setBackendStatus>[0]) => {
      const prev = useAppStore.getState().backendStatus;
      const unchanged =
        prev !== null &&
        prev.state === nextStatus.state &&
        prev.port === nextStatus.port &&
        prev.errorMessage === nextStatus.errorMessage &&
        prev.database?.connected === nextStatus.database?.connected &&
        prev.database?.instrumentCount === nextStatus.database?.instrumentCount &&
        prev.database?.totalSizeBytes === nextStatus.database?.totalSizeBytes &&
        prev.database?.sqliteSizeBytes === nextStatus.database?.sqliteSizeBytes &&
        prev.database?.duckdbSizeBytes === nextStatus.database?.duckdbSizeBytes &&
        prev.database?.parquetSizeBytes === nextStatus.database?.parquetSizeBytes &&
        prev.database?.parquetFilesCount === nextStatus.database?.parquetFilesCount;
      if (!unchanged) {
        setBackendStatus(nextStatus);
      }
    };

    const syncBackendAndCatalog = async () => {
      if (backendSyncInFlight) return;
      backendSyncInFlight = true;
      try {
        const status = await bridge.system.getStatus();
        if (!isMounted) return;
        applyBackendStatusIfChanged(status);

        if (status.state === 'CONNECTED') {
          void loadLegacyOrRestoreSession();
          await refreshCatalogIfNeeded(status);
        } else {
          lastKnownState = status.state;
          if (status.state === 'STARTING' && !quickPollTimer) {
            quickPollTimer = setTimeout(() => {
              quickPollTimer = null;
              if (isMounted) void syncBackendAndCatalog();
            }, 350);
          }
        }
      } catch (err) {
        if (!isMounted) return;
        const msg = err instanceof Error ? err.message : String(err);
        setConnectionState('ERROR', msg);
      } finally {
        backendSyncInFlight = false;
      }
    };

    void syncBackendAndCatalog();

    const unsubscribe = bridge.system.onStatusChanged((newStatus) => {
      if (!isMounted) return;
      applyBackendStatusIfChanged(newStatus);
      if (newStatus.state === 'CONNECTED') {
        void loadLegacyOrRestoreSession();
        void refreshCatalogIfNeeded(newStatus);
      } else {
        lastKnownState = newStatus.state;
      }
    });

    const unsubscribeStream = bridge.stream?.onEvent
      ? bridge.stream.onEvent((event: { type: string; seq: number; timestampMs: number; payload: Record<string, unknown> }) => {
          if (!isMounted) return;
          if (event && event.type === 'ALERT_TRIGGERED' && event.payload) {
            if (useAppStore.getState().isReplayActive) return;
            useAppStore.getState().addUnifiedAlert(event.payload as unknown as UnifiedAlertEvent);
            const alertId = typeof event.payload.id === 'string' ? event.payload.id : '';
            if (alertId && bridge.stream?.confirmAlertDelivery) {
              void bridge.stream.confirmAlertDelivery({
                alertId,
                seq: typeof event.seq === 'number' ? event.seq : 0,
              }).catch(() => {});
            }
            try {
              alertAudioManager.playChime('thin');
            } catch {}
          } else if (event && event.type === 'live_quote_update' && event.payload) {
            const p = event.payload;
            const instId = String(p.instrumentId || '').trim();
            if (instId) {
              const store = useAppStore.getState();
              if (!store.isReplayActive) {
                const quoteSnap = buildQuoteTickerSnapshot(p, store.tickerSnapshots[instId]);
                if (quoteSnap) {
                  store.setTickerSnapshot(quoteSnap.instrumentId, quoteSnap);
                }
              }
            }
          }
        })
      : null;

    const unsubscribeLegacyLayout = !bridge.auth
      ? useAppStore.subscribe((state, prev) => {
          if (
            state.workspaceLayout.paperBuySellWidgetOpen !==
            prev.workspaceLayout.paperBuySellWidgetOpen
          ) {
            void backendClient.saveWorkspaceLayout(state.workspaceLayout);
          }
        })
      : null;

    // On Web runtime, status updates are event-driven via onStatusChanged; on Desktop use a low-frequency 60s safety poll
    const pollInterval = bridge.__isWebRuntime
      ? null
      : setInterval(() => {
          if (typeof document !== 'undefined' && document.hidden) return;
          void syncBackendAndCatalog();
        }, 60_000);

    let hiddenSinceMs = 0;
    const handleOnline = () => {
      if (!isMounted) return;
      void syncBackendAndCatalog();
      void backendClient.notifyNetworkOnline('window_online').catch(() => {});
    };
    const handleVisibilityChange = () => {
      if (typeof document === 'undefined') return;
      if (document.hidden) {
        hiddenSinceMs = Date.now();
      } else if (hiddenSinceMs > 0 && Date.now() - hiddenSinceMs >= 8_000) {
        hiddenSinceMs = 0;
        if (isMounted) {
          void backendClient.notifyNetworkOnline('visibility_resume').catch(() => {});
        }
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('online', handleOnline);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    return () => {
      isMounted = false;
      if (quickPollTimer) clearTimeout(quickPollTimer);
      unsubscribe();
      if (unsubscribeStream) unsubscribeStream();
      if (unsubscribeLegacyLayout) unsubscribeLegacyLayout();
      if (pollInterval !== null) clearInterval(pollInterval);
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', handleOnline);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, [
    clearAuthSessionAndResetWorkspace,
    setAuthChecking,
    setAuthenticatedSession,
    setBackendStatus,
    setConnectionState,
    setInstruments,
    setWorkspaceLayout,
    updateChartSettings,
  ]);

  // Persist whole-app user-scoped workspace state (profile, layout, chart settings, drawings)
  useEffect(() => {
    if (!hasAuthBridge || authState !== 'AUTHENTICATED' || !currentUserId) {
      return;
    }
    let profileTimer: ReturnType<typeof setTimeout> | null = null;
    let layoutTimer: ReturnType<typeof setTimeout> | null = null;
    let drawingsTimer: ReturnType<typeof setTimeout> | null = null;
    let profileDirty = false;
    let layoutDirty = false;
    let drawingsDirty = false;

    const clearPendingTimers = () => {
      if (profileTimer) {
        clearTimeout(profileTimer);
        profileTimer = null;
      }
      if (layoutTimer) {
        clearTimeout(layoutTimer);
        layoutTimer = null;
      }
      if (drawingsTimer) {
        clearTimeout(drawingsTimer);
        drawingsTimer = null;
      }
      profileDirty = false;
      layoutDirty = false;
      drawingsDirty = false;
    };

    backendClient.setPendingDebounceCanceller(clearPendingTimers);

    const flushHandler = () => backendClient.flushAllWorkspaceState();
    (
      window as unknown as {
        __INSIDERVIEW_FLUSH_WORKSPACE__?: () => Promise<boolean>;
        __appStore?: typeof useAppStore;
      }
    ).__INSIDERVIEW_FLUSH_WORKSPACE__ = flushHandler;
    (
      window as unknown as {
        __appStore?: typeof useAppStore;
      }
    ).__appStore = useAppStore;

    const onBeforeUnload = () => {
      if (profileDirty || layoutDirty || drawingsDirty) {
        void backendClient.flushAllWorkspaceState();
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('pagehide', onBeforeUnload);

    const unsub = useAppStore.subscribe((state, prev) => {
      if (!state.currentUser || state.authState !== 'AUTHENTICATED') return;
      if (state.currentUser.id !== prev.currentUser?.id || prev.authState !== 'AUTHENTICATED') {
        return;
      }
      if (state.chartSettings !== prev.chartSettings) {
        void backendClient.saveChartSettings(state.chartSettings);
      }
      if (
        state.chartTemplates !== prev.chartTemplates ||
        state.indicatorTemplates !== prev.indicatorTemplates
      ) {
        void backendClient.saveChartTemplates(state.chartTemplates);
      }
      if (state.workspaceLayout !== prev.workspaceLayout) {
        if (
          state.workspaceLayout.paperBuySellWidgetOpen !==
          prev.workspaceLayout.paperBuySellWidgetOpen
        ) {
          layoutDirty = false;
          if (layoutTimer) {
            clearTimeout(layoutTimer);
            layoutTimer = null;
          }
          void backendClient.saveWorkspaceLayout(useAppStore.getState().workspaceLayout);
        } else {
          layoutDirty = true;
          if (layoutTimer) clearTimeout(layoutTimer);
          layoutTimer = setTimeout(() => {
            layoutDirty = false;
            layoutTimer = null;
            void backendClient.saveWorkspaceLayout(useAppStore.getState().workspaceLayout);
          }, 120);
        }
      }
      if (
        state.drawings !== prev.drawings ||
        state.drawingToolDefaults !== prev.drawingToolDefaults ||
        state.drawingTemplates !== prev.drawingTemplates
      ) {
        drawingsDirty = true;
        if (drawingsTimer) clearTimeout(drawingsTimer);
        drawingsTimer = setTimeout(() => {
          drawingsDirty = false;
          drawingsTimer = null;
          void backendClient.saveUserDrawings(useAppStore.getState().drawings);
        }, 120);
      }
      if (
        state.scannerPreferences !== prev.scannerPreferences ||
        state.activeWorkspace !== prev.activeWorkspace
      ) {
        void backendClient.saveUserWorkspaceProfile();
      }
      const changed =
        state.appTheme !== prev.appTheme ||
        state.watchlists !== prev.watchlists ||
        state.activeWatchlistId !== prev.activeWatchlistId ||
        state.watchlistViewPrefs !== prev.watchlistViewPrefs ||
        state.selectedExchange !== prev.selectedExchange ||
        state.categoryFilter !== prev.categoryFilter ||
        state.selectedInstrumentId !== prev.selectedInstrumentId ||
        state.selectedSymbol !== prev.selectedSymbol ||
        state.rightDockTab !== prev.rightDockTab ||
        state.activeChartType !== prev.activeChartType ||
        state.favoriteChartTypes !== prev.favoriteChartTypes ||
        state.activeTimeframe !== prev.activeTimeframe ||
        state.favoriteTimeframes !== prev.favoriteTimeframes ||
        state.customTimeframes !== prev.customTimeframes ||
        state.favoriteDrawingTools !== prev.favoriteDrawingTools ||
        state.activeDrawingTool !== prev.activeDrawingTool ||
        state.magnetEnabled !== prev.magnetEnabled ||
        state.drawingsLocked !== prev.drawingsLocked ||
        state.drawingsHidden !== prev.drawingsHidden ||
        state.drawModeLocked !== prev.drawModeLocked ||
        state.showFavoriteBar !== prev.showFavoriteBar ||
        state.isCandleVisible !== prev.isCandleVisible ||
        state.isZenMode !== prev.isZenMode ||
        state.indicators !== prev.indicators ||
        state.footprintSettings !== prev.footprintSettings ||
        state.isMarketProfileActive !== prev.isMarketProfileActive ||
        state.marketProfileSettings !== prev.marketProfileSettings ||
        state.volumeProfileSettings !== prev.volumeProfileSettings ||
        state.frvpSettings !== prev.frvpSettings ||
        state.svpSettings !== prev.svpSettings ||
        state.pvpSettings !== prev.pvpSettings ||
        state.avpSettings !== prev.avpSettings ||
        state.volumeBubbleSettings !== prev.volumeBubbleSettings ||
        state.adpSettings !== prev.adpSettings ||
        state.frdpSettings !== prev.frdpSettings ||
        state.vdpSettings !== prev.vdpSettings ||
        state.vdtProfileSettings !== prev.vdtProfileSettings ||
        state.liquidityRadarSettings !== prev.liquidityRadarSettings ||
        state.chartTabs !== prev.chartTabs ||
        state.activeTabId !== prev.activeTabId ||
        state.multiChartLayout !== prev.multiChartLayout ||
        state.isPaperBottomPanelOpen !== prev.isPaperBottomPanelOpen ||
        state.bottomTradingMode !== prev.bottomTradingMode ||
        state.paperBottomPanelHeight !== prev.paperBottomPanelHeight ||
        state.paperDefaultQty !== prev.paperDefaultQty ||
        state.optionChainUnderlying !== prev.optionChainUnderlying ||
        state.optionChainExpiry !== prev.optionChainExpiry ||
        state.optionChainProvider !== prev.optionChainProvider ||
        state.oneClickRequireConfirmation !== prev.oneClickRequireConfirmation ||
        state.v2TimezoneSelection !== prev.v2TimezoneSelection ||
        state.savedLogicalRanges !== prev.savedLogicalRanges ||
        state.chartVisibleLogicalRange !== prev.chartVisibleLogicalRange;
      if (!changed) return;
      profileDirty = true;
      if (profileTimer) clearTimeout(profileTimer);
      profileTimer = setTimeout(() => {
        profileDirty = false;
        profileTimer = null;
        void backendClient.saveUserWorkspaceProfile();
      }, 60);
    });
    return () => {
      unsub();
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('pagehide', onBeforeUnload);
      backendClient.setPendingDebounceCanceller(null);
      const shouldFlush =
        (profileDirty || layoutDirty || drawingsDirty) &&
        useAppStore.getState().authState === 'AUTHENTICATED' &&
        useAppStore.getState().currentUser?.id === currentUserId;
      clearPendingTimers();
      if (shouldFlush) {
        void backendClient.flushAllWorkspaceState();
      }
    };
  }, [hasAuthBridge, authState, currentUserId]);

  // Mirror full UI session snapshot to localStorage so restart/reopen restores exact layout, panels, overlays & tabs instantly
  useEffect(() => {
    let snapTimer: ReturnType<typeof setTimeout> | null = null;
    const flushSnap = () => {
      if (snapTimer) {
        clearTimeout(snapTimer);
        snapTimer = null;
      }
      persistUiSessionSnapshot(useAppStore.getState());
    };
    const unsubSnap = useAppStore.subscribe((state, prev) => {
      const uiChanged =
        state.activeWorkspace !== prev.activeWorkspace ||
        state.appTheme !== prev.appTheme ||
        state.multiChartLayout !== prev.multiChartLayout ||
        state.workspaceLayout !== prev.workspaceLayout ||
        state.rightDockTab !== prev.rightDockTab ||
        state.favoriteTimeframes !== prev.favoriteTimeframes ||
        state.customTimeframes !== prev.customTimeframes ||
        state.showFavoriteBar !== prev.showFavoriteBar ||
        state.isCandleVisible !== prev.isCandleVisible ||
        state.drawModeLocked !== prev.drawModeLocked ||
        state.isZenMode !== prev.isZenMode ||
        state.magnetEnabled !== prev.magnetEnabled ||
        state.drawingsLocked !== prev.drawingsLocked ||
        state.drawingsHidden !== prev.drawingsHidden ||
        state.isMarketProfileActive !== prev.isMarketProfileActive ||
        state.marketProfileSettings !== prev.marketProfileSettings ||
        state.footprintSettings !== prev.footprintSettings ||
        state.volumeProfileSettings !== prev.volumeProfileSettings ||
        state.frvpSettings !== prev.frvpSettings ||
        state.svpSettings !== prev.svpSettings ||
        state.pvpSettings !== prev.pvpSettings ||
        state.avpSettings !== prev.avpSettings ||
        state.volumeBubbleSettings !== prev.volumeBubbleSettings ||
        state.adpSettings !== prev.adpSettings ||
        state.frdpSettings !== prev.frdpSettings ||
        state.vdpSettings !== prev.vdpSettings ||
        state.vdtProfileSettings !== prev.vdtProfileSettings ||
        state.liquidityRadarSettings !== prev.liquidityRadarSettings ||
        state.isPaperBottomPanelOpen !== prev.isPaperBottomPanelOpen ||
        state.bottomTradingMode !== prev.bottomTradingMode ||
        state.paperBottomPanelHeight !== prev.paperBottomPanelHeight ||
        state.paperDefaultQty !== prev.paperDefaultQty ||
        state.optionChainUnderlying !== prev.optionChainUnderlying ||
        state.optionChainExpiry !== prev.optionChainExpiry ||
        state.optionChainProvider !== prev.optionChainProvider ||
        state.oneClickRequireConfirmation !== prev.oneClickRequireConfirmation ||
        state.v2TimezoneSelection !== prev.v2TimezoneSelection ||
        state.savedLogicalRanges !== prev.savedLogicalRanges ||
        state.chartVisibleLogicalRange !== prev.chartVisibleLogicalRange;
      if (!uiChanged) return;
      if (snapTimer) clearTimeout(snapTimer);
      snapTimer = setTimeout(() => {
        snapTimer = null;
        persistUiSessionSnapshot(useAppStore.getState());
      }, 100);
    });
    window.addEventListener('beforeunload', flushSnap);
    window.addEventListener('pagehide', flushSnap);
    return () => {
      unsubSnap();
      window.removeEventListener('beforeunload', flushSnap);
      window.removeEventListener('pagehide', flushSnap);
      if (snapTimer) clearTimeout(snapTimer);
    };
  }, []);

  // Live TradingView-style browser/window tab title (zero React re-renders; throttled 400ms on ticks)
  useEffect(() => {
    if (typeof document === 'undefined') return;
    let lastTitle = '';
    let throttleTimer: ReturnType<typeof setTimeout> | null = null;
    let lastWriteMs = 0;

    const computeTitle = () => {
      const s = useAppStore.getState();
      const inst =
        s.instruments.find((i) => i.id === s.selectedInstrumentId) ??
        s.instruments.find((i) => i.symbol === s.selectedSymbol);
      const snap = findBestTickerSnapshot(s.tickerSnapshots, s.selectedInstrumentId, s.selectedSymbol);
      const liveMatches =
        s.latestLiveCandle &&
        isCandleMatchingChart(s.latestLiveCandle, s.selectedInstrumentId, s.selectedSymbol, inst?.id);
      const liveClose = liveMatches ? s.latestLiveCandle?.close : undefined;
      const lastBar = s.candles.length > 0 ? s.candles[s.candles.length - 1] : null;
      const price =
        typeof liveClose === 'number' && Number.isFinite(liveClose) && liveClose > 0
          ? liveClose
          : typeof snap?.lastPrice === 'number' && Number.isFinite(snap.lastPrice) && snap.lastPrice > 0
            ? snap.lastPrice
            : typeof lastBar?.close === 'number' && Number.isFinite(lastBar.close) && lastBar.close > 0
              ? lastBar.close
              : null;

      let changePercent: number | null =
        typeof snap?.changePercent === 'number' && Number.isFinite(snap.changePercent)
          ? snap.changePercent
          : null;
      if (changePercent === null && lastBar && lastBar.open > 0 && typeof price === 'number') {
        changePercent = ((price - lastBar.open) / lastBar.open) * 100;
      }

      return formatBrowserTabTitle({
        activeWorkspace: s.activeWorkspace,
        symbol: inst?.symbol || s.selectedSymbol,
        price,
        changePercent,
        precision: inst?.pricePrecision,
      });
    };

    const writeTitle = () => {
      const next = computeTitle();
      if (next !== lastTitle) {
        lastTitle = next;
        document.title = next;
      }
      lastWriteMs = Date.now();
    };

    writeTitle();
    const unsubTitle = useAppStore.subscribe((state, prev) => {
      const immediateChange =
        state.activeWorkspace !== prev.activeWorkspace ||
        state.selectedSymbol !== prev.selectedSymbol ||
        state.selectedInstrumentId !== prev.selectedInstrumentId;
      const priceChange =
        state.latestLiveCandle !== prev.latestLiveCandle ||
        state.tickerSnapshots !== prev.tickerSnapshots ||
        state.candles !== prev.candles;
      if (!immediateChange && !priceChange) return;

      if (immediateChange || Date.now() - lastWriteMs >= 400) {
        if (throttleTimer) {
          clearTimeout(throttleTimer);
          throttleTimer = null;
        }
        writeTitle();
      } else if (!throttleTimer) {
        throttleTimer = setTimeout(() => {
          throttleTimer = null;
          writeTitle();
        }, 400);
      }
    });

    return () => {
      unsubTitle();
      if (throttleTimer) clearTimeout(throttleTimer);
    };
  }, []);

  // Global mouse wheel support for HTML range sliders (<input type="range" />)
  useEffect(() => {
    const handleSliderWheel = (e: WheelEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target || target.tagName !== 'INPUT' || (target as HTMLInputElement).type !== 'range') {
        return;
      }
      const input = target as HTMLInputElement;
      if (input.disabled) return;

      e.preventDefault();
      e.stopPropagation();

      const min = input.min !== '' ? parseFloat(input.min) : 0;
      const max = input.max !== '' ? parseFloat(input.max) : 100;
      const step = input.step && input.step !== 'any' ? parseFloat(input.step) : 1;
      const currentVal = input.value !== '' ? parseFloat(input.value) : min;

      // Wheel up (negative deltaY) increases value, wheel down decreases value
      const direction = e.deltaY < 0 ? 1 : -1;
      const rawNext = currentVal + direction * step;
      // Round to prevent floating point inaccuracies based on step decimals
      const stepDecimals = (String(step).split('.')[1] || '').length;
      const nextClamped = Math.min(max, Math.max(min, Number(rawNext.toFixed(Math.max(stepDecimals, 2)))));

      if (nextClamped !== currentVal) {
        const proto = Object.getPrototypeOf(input);
        const valueSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (valueSetter) {
          valueSetter.call(input, String(nextClamped));
        } else {
          input.value = String(nextClamped);
        }
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }
    };

    window.addEventListener('wheel', handleSliderWheel, { passive: false });
    return () => {
      window.removeEventListener('wheel', handleSliderWheel);
    };
  }, []);

  // Global Quick Command Palette (Ctrl/Cmd+K) & Focus / Zen Mode (Shift+F)
  useEffect(() => {
    const handleGlobalShortcuts = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditable =
        !!target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        toggleCommandPalette();
        return;
      }

      if (!isEditable && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        toggleZenMode();
        return;
      }

      if (!isEditable && e.key === 'Escape' && useAppStore.getState().isZenMode && !useAppStore.getState().isCommandPaletteOpen) {
        setZenMode(false);
      }
    };

    window.addEventListener('keydown', handleGlobalShortcuts);
    return () => window.removeEventListener('keydown', handleGlobalShortcuts);
  }, [setZenMode, toggleCommandPalette, toggleZenMode]);

  const hotkeyGateRef = useRef({
    splashFinished,
    hasAuthBridge,
    isPopoutWindow,
  });
  hotkeyGateRef.current = {
    splashFinished,
    hasAuthBridge,
    isPopoutWindow,
  };

  // Multi-Monitor Cross-Window Symbol Link Bus Listener (registered unconditionally before early returns)
  useEffect(() => {
    return multiWindowLinkBus.subscribe((ev) => {
      const st = useAppStore.getState();
      if (st.windowLinkGroup === 'NONE' || st.windowLinkGroup !== ev.linkGroup) return;
      st.applyRemoteLinkedSymbol(ev.instrumentId, ev.symbol);
    });
  }, []);

  // Cross-window localStorage sync for Hotkey bindings & master enable switch
  useEffect(() => {
    const handleStorageSync = (e: StorageEvent) => {
      if (e.key === 'insiderview_hotkeys_enabled_v1') {
        useAppStore.setState({ hotkeysEnabled: e.newValue === 'false' ? false : true });
      } else if (e.key === 'insiderview_hotkeys_v1' && e.newValue) {
        try {
          useAppStore.setState({
            hotkeyBindings: sanitizeHotkeyBindings(JSON.parse(e.newValue)),
          });
        } catch {
          // Ignore malformed storage payload
        }
      }
    };
    window.addEventListener('storage', handleStorageSync);
    return () => window.removeEventListener('storage', handleStorageSync);
  }, []);

  // Global Institutional Hotkey Manager Dispatcher
  useEffect(() => {
    const handleGlobalHotkey = (e: KeyboardEvent) => {
      // Never flood market orders or popout windows on key-hold auto-repeat
      if (e.repeat) return;

      const gate = hotkeyGateRef.current;
      const st = useAppStore.getState();

      // Block all hotkeys on StartupSplash or AuthScreen
      if (
        gate.hasAuthBridge && !gate.isPopoutWindow && (!gate.splashFinished || st.authState !== 'AUTHENTICATED')
      ) {
        return;
      }

      if (st.isHotkeyModalOpen) return;
      const action = matchHotkeyAction(e, st.hotkeyBindings);
      if (!action) return;
      // Allow opening Hotkey Manager even when hotkeys are toggled OFF so users aren't locked out
      if (action === 'ui.openHotkeys') {
        e.preventDefault();
        e.stopPropagation();
        st.setHotkeyModalOpen(true);
        return;
      }
      if (!st.hotkeysEnabled) return;
      // P0 Trading Safety: never fire live/paper execution hotkeys while ANY modal dialog is open!
      const isModalOpen =
        st.isCommandPaletteOpen ||
        st.isSettingsModalOpen ||
        st.isIndicatorsModalOpen ||
        st.isCreateAlertModalOpen ||
        st.isAboutModalOpen ||
        st.isUserManualModalOpen ||
        (typeof document !== 'undefined' &&
          Boolean(document.querySelector('[role="dialog"][aria-modal="true"]')));
      if (action.startsWith('trade.') && isModalOpen) {
        return;
      }

      e.preventDefault();
      e.stopPropagation();

      const activeSym = st.selectedSymbol;
      const activeInst = st.selectedInstrumentId;
      const activeInstrument =
        st.instruments.find((i) => i.id === activeInst) ??
        st.instruments.find((i) => i.symbol === activeSym) ??
        null;
      const pipSize =
        activeInstrument?.pipSize && activeInstrument.pipSize > 0
          ? activeInstrument.pipSize
          : 0.01;
      const lastCandle = st.candles.length > 0 ? st.candles[st.candles.length - 1] : null;
      const tickerSnap = st.isReplayActive
        ? null
        : (st.tickerSnapshots[activeInst] ?? st.tickerSnapshots[activeSym] ?? null);
      const refPrice = st.isReplayActive
        ? (lastCandle?.close ?? 0)
        : (st.latestLiveCandle?.close ?? lastCandle?.close ?? tickerSnap?.lastPrice ?? 0);
      const replayNowMs = st.isReplayActive ? lastCandle?.openTimeMs : undefined;
      const defaultQty = Math.max(0.0001, st.paperDefaultQty || 0.1);

      if (action === 'chart.toggleFootprint') {
        st.toggleFootprintMode();
        return;
      }
      if (action === 'chart.toggleVolumeProfile') {
        st.toggleVolumeProfile();
        return;
      }
      if (action === 'chart.toggleReplay') {
        if (st.isReplayActive) st.exitReplay();
        else st.startReplaySelect();
        return;
      }
      if (action === 'trade.toggleAtm') {
        st.setSmartDomAtmConfig({ enabled: !st.smartDomAtmConfig.enabled });
        return;
      }
      if (action === 'trade.buyMarket' || action === 'trade.sellMarket') {
        if (refPrice <= 0) return;
        const side = action === 'trade.buyMarket' ? 'BUY' : 'SELL';
        const bracket = st.smartDomAtmConfig.enabled
          ? computeAtmBracketPrices(side, refPrice, pipSize, st.smartDomAtmConfig)
          : { stopLoss: null, takeProfit: null };
        st.placeChartRoutedOrder({
          side,
          type: 'MARKET',
          qty: defaultQty,
          price: refPrice,
          entryReferencePrice: refPrice,
          stopLoss: bracket.stopLoss,
          takeProfit: bracket.takeProfit,
          symbol: activeSym,
          instrumentId: activeInst,
          ...(replayNowMs ? { nowMs: replayNowMs } : {}),
        });
        return;
      }
      if (action === 'trade.cancelAllOrders') {
        st.paperOrders
          .filter(
            (o) =>
              o.status === 'OPEN' &&
              Boolean(o.isReplay) === st.isReplayActive &&
              (!activeSym || o.symbol === activeSym),
          )
          .forEach((o) => st.cancelPaperOrder(o.id));
        // Strict isolation: NEVER touch real live broker orders while Bar Replay is active!
        if (!st.isReplayActive) {
          st.liveOrders
            .filter(
              (o) =>
                o.status === 'OPEN' &&
                (!activeSym || o.symbol === activeSym || o.instrumentId === activeInst),
            )
            .forEach((o) => st.cancelLiveOrder(o.id));
        }
        return;
      }
      if (action === 'trade.flattenAll') {
        st.paperOrders
          .filter(
            (o) =>
              o.status === 'OPEN' &&
              Boolean(o.isReplay) === st.isReplayActive &&
              (!activeSym || o.symbol === activeSym),
          )
          .forEach((o) => st.cancelPaperOrder(o.id));
        st.paperPositions
          .filter(
            (p) =>
              Boolean(p.isReplay) === st.isReplayActive &&
              (!activeSym || p.symbol === activeSym),
          )
          .forEach((p) =>
            st.closePaperPosition(p.id, refPrice > 0 ? refPrice : p.currentPrice, 'MANUAL', replayNowMs),
          );
        // Strict isolation: NEVER liquidate real live broker positions while Bar Replay is active!
        if (!st.isReplayActive) {
          st.liveOrders
            .filter(
              (o) =>
                o.status === 'OPEN' &&
                (!activeSym || o.symbol === activeSym || o.instrumentId === activeInst),
            )
            .forEach((o) => st.cancelLiveOrder(o.id));
          st.liveOrders
            .filter(
              (o) =>
                o.status === 'FILLED' &&
                (!activeSym || o.symbol === activeSym || o.instrumentId === activeInst),
            )
            .forEach((o) => st.closeLiveOrder(o.id, refPrice > 0 ? refPrice : undefined));
        }
        return;
      }
      if (action === 'trade.breakeven') {
        const pos = st.paperPositions.find(
          (p) =>
            Boolean(p.isReplay) === st.isReplayActive &&
            (!activeSym || p.symbol === activeSym),
        );
        if (!pos) return;
        const curPx = refPrice > 0 ? refPrice : pos.currentPrice;
        const offsetPx = (st.smartDomAtmConfig.breakevenOffsetTicks || 0) * pipSize;
        const bePrice = pos.side === 'BUY' ? pos.entryPrice + offsetPx : pos.entryPrice - offsetPx;
        const inProfit = pos.side === 'BUY' ? curPx > bePrice : curPx < bePrice;
        if (!inProfit) return;
        st.updatePaperPositionSlTp(pos.id, bePrice, pos.takeProfit ?? null);
        return;
      }
      if (action === 'trade.reversePosition') {
        const pos = st.paperPositions.find(
          (p) =>
            Boolean(p.isReplay) === st.isReplayActive &&
            (!activeSym || p.symbol === activeSym),
        );
        if (!pos) return;
        const exitPx = refPrice > 0 ? refPrice : pos.currentPrice;
        const revSide = pos.side === 'BUY' ? 'SELL' : 'BUY';
        const bracket = st.smartDomAtmConfig.enabled
          ? computeAtmBracketPrices(revSide, exitPx, pipSize, st.smartDomAtmConfig)
          : { stopLoss: null, takeProfit: null };
        st.closePaperPosition(pos.id, exitPx, 'MANUAL', replayNowMs);
        st.placeChartRoutedOrder({
          side: revSide,
          type: 'MARKET',
          qty: pos.qty,
          price: exitPx,
          entryReferencePrice: exitPx,
          stopLoss: bracket.stopLoss,
          takeProfit: bracket.takeProfit,
          symbol: pos.symbol,
          instrumentId: pos.instrumentId,
          ...(replayNowMs ? { nowMs: replayNowMs } : {}),
        });
      }
    };

    window.addEventListener('keydown', handleGlobalHotkey);
    return () => window.removeEventListener('keydown', handleGlobalHotkey);
  }, []);

  if (hasAuthBridge && !isPopoutWindow) {
    if (!splashFinished) {
      return (
        <StartupSplash
          onSessionResolved={(session) => {
            hasCheckedInitialAuthRef.current = true;
            if (!session.authenticated) {
              setAuthInitialMode(session.hasRegisteredUsers === false ? 'register' : 'login');
              setSplashFinished(true);
            } else {
              setAuthInitialMode('login');
            }
          }}
          onComplete={() => {
            hasCheckedInitialAuthRef.current = true;
            setSplashFinished(true);
          }}
        />
      );
    }
    if (authState === 'UNAUTHENTICATED') {
      return <AuthScreen initialMode={authInitialMode} />;
    }
  }

  return (
    <Suspense
      fallback={(
        <div
          role="status"
          aria-live="polite"
          style={{
            width: '100%',
            height: '100%',
            display: 'grid',
            placeItems: 'center',
            backgroundColor: '#040508',
            color: '#94A3B8',
            fontFamily: "var(--font-ui)",
            fontSize: 13,
            fontWeight: 500,
          }}
        >
          Loading workspace…
        </div>
      )}
    >
      <div
        className={`app-shell ${isZenMode ? 'zen-mode' : ''}`}
        data-testid="insiderview-app-shell"
        data-theme={appTheme}
        data-runtime={
          typeof window !== 'undefined' && (!window.insiderview || Boolean(window.insiderview.__isWebRuntime))
            ? 'web'
            : 'desktop'
        }
        data-ui-style="aura"
      >
        <TitleBar />
        {!isOnline && (
          <div
            data-testid="web-offline-banner"
            role="status"
            aria-live="assertive"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
              padding: '5px 12px',
              backgroundColor:
                appTheme === 'light' ? '#FEE2E2' : 'rgba(239, 68, 68, 0.16)',
              borderBottom:
                appTheme === 'light'
                  ? '1px solid #EF4444'
                  : '1px solid rgba(239, 68, 68, 0.42)',
              color: appTheme === 'light' ? '#B91C1C' : '#FCA5A5',
              fontSize: 12,
              fontWeight: 600,
              flexShrink: 0,
              zIndex: 50,
            }}
          >
            <WifiOff size={13} aria-hidden="true" />
            <span>No internet connection — Live feed &amp; candle countdown paused</span>
          </div>
        )}
        <LegacyImportBanner />
        <PanelErrorBoundary panelName="Top Toolbar" variant="strip">
          <TopToolbar />
        </PanelErrorBoundary>
        {activeWorkspace === 'cot' || activeTab?.tabType === 'cot' ? (
          <div
            className="workspace-body workspace-body-cot"
            data-testid="cot-workspace-shell"
            style={{
              display: 'flex',
              flexDirection: 'column',
              flex: 1,
              width: '100%',
              minWidth: 0,
              minHeight: 0,
              position: 'relative',
              overflow: 'hidden',
            }}
          >
            <PanelErrorBoundary
              panelName="COT Report"
              resetKey={activeTabId}
              onDismiss={() => useAppStore.getState().setActiveWorkspace('chart')}
            >
              <Suspense
                fallback={(
                  <div role="status" aria-live="polite" style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'grid', placeItems: 'center' }}>
                    Loading CFTC COT Report…
                  </div>
                )}
              >
                <CotReportPanel />
              </Suspense>
            </PanelErrorBoundary>
            <PanelErrorBoundary panelName="Bottom Trading Panel" variant="strip">
              <BottomTradingPanel dockInStatusBar />
            </PanelErrorBoundary>
          </div>
        ) : activeWorkspace === 'calendar' || activeTab?.tabType === 'calendar' ? (
          <div
            className="workspace-body workspace-body-calendar"
            data-testid="calendar-workspace-shell"
            style={{
              display: 'flex',
              flexDirection: 'column',
              flex: 1,
              width: '100%',
              minWidth: 0,
              minHeight: 0,
              position: 'relative',
              overflow: 'hidden',
            }}
          >
            <PanelErrorBoundary
              panelName="Economic Calendar"
              resetKey={activeTabId}
              onDismiss={() => useAppStore.getState().setActiveWorkspace('chart')}
            >
              <Suspense
                fallback={(
                  <div role="status" aria-live="polite" style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'grid', placeItems: 'center' }}>
                    Loading economic calendar…
                  </div>
                )}
              >
                <EconomicCalendarPanel />
              </Suspense>
            </PanelErrorBoundary>
            <PanelErrorBoundary panelName="Bottom Trading Panel" variant="strip">
              <BottomTradingPanel dockInStatusBar />
            </PanelErrorBoundary>
          </div>
        ) : activeWorkspace === 'journal' || activeTab?.tabType === 'journal' ? (
          <div
            className="workspace-body workspace-body-journal"
            data-testid="journal-workspace-shell"
            style={{
              display: 'flex',
              flexDirection: 'column',
              flex: 1,
              width: '100%',
              minWidth: 0,
              minHeight: 0,
              position: 'relative',
              overflow: 'hidden',
            }}
          >
            <PanelErrorBoundary
              panelName="Trading Journal"
              resetKey={activeTabId}
              onDismiss={() => useAppStore.getState().setActiveWorkspace('chart')}
            >
              <Suspense
                fallback={(
                  <div role="status" aria-live="polite" style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'grid', placeItems: 'center' }}>
                    Loading trading journal…
                  </div>
                )}
              >
                <TradingJournalPanel />
              </Suspense>
            </PanelErrorBoundary>
            <PanelErrorBoundary panelName="Bottom Trading Panel" variant="strip">
              <BottomTradingPanel dockInStatusBar />
            </PanelErrorBoundary>
          </div>
        ) : activeWorkspace === 'scanner' || activeTab?.tabType === 'scanner' ? (
          <div
            className="workspace-body workspace-body-scanner"
            data-testid="scanner-workspace-shell"
            style={{
              display: 'flex',
              flexDirection: 'column',
              flex: 1,
              width: '100%',
              minWidth: 0,
              minHeight: 0,
              position: 'relative',
              overflow: 'hidden',
            }}
          >
            <PanelErrorBoundary
              panelName="Scanner Workspace"
              resetKey={activeTabId}
              onDismiss={() => useAppStore.getState().setActiveWorkspace('chart')}
            >
              <Suspense
                fallback={(
                  <div role="status" aria-live="polite" style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'grid', placeItems: 'center' }}>
                    Loading scanner workspace…
                  </div>
                )}
              >
                <ScannerWorkspace />
              </Suspense>
            </PanelErrorBoundary>
            <PanelErrorBoundary panelName="Bottom Trading Panel" variant="strip">
              <BottomTradingPanel dockInStatusBar />
            </PanelErrorBoundary>
          </div>
        ) : activeWorkspace === 'options' || activeTab?.tabType === 'option-chain' ? (
          <div
            className="workspace-body workspace-body-options"
            style={{
              display: 'flex',
              flexDirection: 'column',
              flex: 1,
              width: '100%',
              minWidth: 0,
              minHeight: 0,
              position: 'relative',
              overflow: 'hidden',
            }}
          >
            <PanelErrorBoundary
              panelName="Option Chain"
              resetKey={activeTabId}
              onDismiss={() => useAppStore.getState().setActiveWorkspace('chart')}
            >
              <Suspense
                fallback={(
                  <div role="status" aria-live="polite" style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'grid', placeItems: 'center' }}>
                    Loading options terminal…
                  </div>
                )}
              >
                <OptionChainModal embedded={true} />
              </Suspense>
            </PanelErrorBoundary>
            <PanelErrorBoundary panelName="Bottom Trading Panel" variant="strip">
              <BottomTradingPanel dockInStatusBar />
            </PanelErrorBoundary>
          </div>
        ) : (
          <div className="workspace-body">
            <LeftDrawingBar />
            <div className="workspace-center-column" data-testid="workspace-center-column">
              <PanelErrorBoundary panelName="Chart Workspace" resetKey={activeTabId}>
                <Suspense
                  fallback={(
                    <div role="status" aria-live="polite" style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'grid', placeItems: 'center' }}>
                      Loading chart…
                    </div>
                  )}
                >
                  <ChartViewportSlot />
                </Suspense>
              </PanelErrorBoundary>
              <PanelErrorBoundary panelName="Bottom Trading Panel" variant="strip">
                <BottomTradingPanel dockInStatusBar />
              </PanelErrorBoundary>
            </div>
            {isPythonStudioOpen && (
              <PanelErrorBoundary
                panelName="Custom Script"
                onDismiss={() => useAppStore.getState().setPythonStudioOpen(false)}
              >
                <Suspense fallback={null}>
                  <PythonStudioModal dockSide="right" />
                </Suspense>
              </PanelErrorBoundary>
            )}
            {isAiAssistantOpen && (
              <PanelErrorBoundary
                panelName="Insiderview AI"
                onDismiss={() => useAppStore.getState().setAiAssistantOpen(false)}
              >
                <Suspense
                  fallback={(
                    <div
                      role="status"
                      aria-live="polite"
                      style={{
                        width: 380,
                        maxWidth: '42vw',
                        height: '100%',
                        flexShrink: 0,
                        borderLeft: '1px solid var(--border-subtle, #181D29)',
                        backgroundColor: 'var(--bg-canvas, #090C12)',
                        color: 'var(--text-secondary, #94A3B8)',
                        display: 'grid',
                        placeItems: 'center',
                        fontSize: 12,
                        fontWeight: 500,
                      }}
                    >
                      Loading Insiderview AI…
                    </div>
                  )}
                >
                  <AiAssistantModal dockSide="right" />
                </Suspense>
              </PanelErrorBoundary>
            )}
            <PanelErrorBoundary panelName="Market Dock">
              <RightMarketDock />
            </PanelErrorBoundary>
          </div>
        )}
        <PanelErrorBoundary panelName="Status Bar" variant="strip">
          <StatusBar />
        </PanelErrorBoundary>
        {isCreateAlertModalOpen && (
          <PanelErrorBoundary panelName="Create Alert" variant="modal" onDismiss={() => useAppStore.getState().closeCreateAlertModal()}>
            <Suspense fallback={null}>
              <CreateAlertDialog />
            </Suspense>
          </PanelErrorBoundary>
        )}
        {hasActiveAlertToast && (
          <PanelErrorBoundary panelName="Triggered Alert" variant="modal">
            <Suspense fallback={null}>
              <TriggeredAlertModal />
            </Suspense>
          </PanelErrorBoundary>
        )}
        {isExnessSettingsModalOpen && (
          <PanelErrorBoundary panelName="Exness Settings" variant="modal" onDismiss={() => useAppStore.getState().setExnessSettingsModalOpen(false)}>
            <Suspense fallback={null}>
              <ExnessSettingsModal />
            </Suspense>
          </PanelErrorBoundary>
        )}
        {isFyersSettingsModalOpen && (
          <PanelErrorBoundary panelName="FYERS Settings" variant="modal" onDismiss={() => useAppStore.getState().setFyersSettingsModalOpen(false)}>
            <Suspense fallback={null}>
              <FyersSettingsModal />
            </Suspense>
          </PanelErrorBoundary>
        )}
        {isUpdateModalOpen && (
          <PanelErrorBoundary panelName="App Updater" variant="modal" onDismiss={() => setUpdateModalOpen(false)}>
            <Suspense fallback={null}>
              <AppUpdateModal />
            </Suspense>
          </PanelErrorBoundary>
        )}
        {isAboutModalOpen && (
          <PanelErrorBoundary panelName="About Insiderview" variant="modal" onDismiss={() => useAppStore.getState().setAboutModalOpen(false)}>
            <Suspense fallback={null}>
              <AboutModal />
            </Suspense>
          </PanelErrorBoundary>
        )}
        {isUserManualModalOpen && (
          <PanelErrorBoundary panelName="User Manual" variant="modal" onDismiss={() => useAppStore.getState().setUserManualModalOpen(false)}>
            <Suspense fallback={null}>
              <UserManualModal />
            </Suspense>
          </PanelErrorBoundary>
        )}
        {isCommandPaletteOpen && (
          <PanelErrorBoundary panelName="Command Palette" variant="modal" onDismiss={() => useAppStore.getState().setCommandPaletteOpen(false)}>
            <Suspense fallback={null}>
              <CommandPaletteModal />
            </Suspense>
          </PanelErrorBoundary>
        )}
        {isZenMode && (
          <button
            type="button"
            className="zen-mode-exit-pill"
            data-testid="zen-mode-exit-pill"
            title="Exit Focus / Zen Mode (Shift+F)"
            onClick={() => setZenMode(false)}
          >
            <Minimize2 size={12} />
            <span>Exit Focus (Shift+F)</span>
          </button>
        )}
        {isHotkeyModalOpen && (
          <PanelErrorBoundary panelName="Hotkey Manager" variant="modal" onDismiss={() => useAppStore.getState().setHotkeyModalOpen(false)}>
            <Suspense fallback={null}>
              <HotkeyManagerModal />
            </Suspense>
          </PanelErrorBoundary>
        )}
        {updaterState?.status === 'update-available' &&
          updaterState.candidate?.isNewerThanCurrent &&
          updaterState.candidate?.version &&
          dismissedUpdateVersion !== updaterState.candidate.version && (
            <div
              data-testid="github-update-toast"
              role="status"
              style={{
                position: 'fixed',
                right: 16,
                bottom: 36,
                zIndex: 1250,
                maxWidth: 360,
                padding: '12px 14px',
                borderRadius: 10,
                backgroundColor: '#0F172A',
                border: '1px solid rgba(16, 185, 129, 0.45)',
                boxShadow: '0 14px 36px rgba(0, 0, 0, 0.55)',
                color: '#F8FAFC',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, fontWeight: 700 }}>
                  <ArrowUpCircle size={15} color="#34D399" />
                  <span>New Update v{updaterState.candidate.version} Available</span>
                </div>
                <button
                  type="button"
                  aria-label="Dismiss update notification"
                  data-testid="github-update-toast-dismiss"
                  onClick={() => dismissUpdateBanner(updaterState.candidate?.version || '')}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: '#94A3B8',
                    cursor: 'pointer',
                    padding: 2,
                    display: 'inline-flex',
                  }}
                >
                  <X size={14} />
                </button>
              </div>
              <div style={{ fontSize: 11.5, color: '#CBD5E1', lineHeight: 1.45 }}>
                {updaterState.githubRepo
                  ? `Released on GitHub (${updaterState.githubRepo}). Ready to download & install.`
                  : 'New Insiderview Desktop build detected.'}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  data-testid="github-update-toast-open-btn"
                  onClick={() => setUpdateModalOpen(true)}
                  style={{
                    padding: '5px 12px',
                    borderRadius: 6,
                    border: 'none',
                    backgroundColor: '#059669',
                    color: '#FFFFFF',
                    fontSize: 11.5,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  View &amp; Update
                </button>
              </div>
            </div>
          )}
      </div>
    </Suspense>
  );
};

export default App;
