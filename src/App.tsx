import React, { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { AlertCircle, ArrowUpCircle, Minimize2, Minus, Square, WifiOff, X } from 'lucide-react';
import { AuthScreen } from './components/auth/AuthScreen';
import { TitleBar } from './components/layout/TitleBar';
import { PanelErrorBoundary } from './components/layout/PanelErrorBoundary';
import { StartupSplash } from './components/startup/StartupSplash';
import { backendClient } from './services/backend-client';
import {
  fetchWebV2HealthAndCatalog,
  getStoredWebAccessToken,
  isPlatformV2Enabled,
  resolveWebBrowserV2Endpoints,
  setStoredWebAccessToken,
  v2Bridge,
} from './services/v2-bridge';
import { historicalDataManager } from './services/historical-data-manager';
import { rendererFrameCapController } from './utils/frameRateLimiter';
import { persistUiSessionSnapshot, useAppStore } from './store/useAppStore';
import { alertAudioManager } from './utils/alert-audio';
import type { UnifiedAlertEvent } from './types/scanner';
import type { ChartType } from './types/market';
import { parseTimeframeInput } from './utils/timeframe';
import { buildQuoteTickerSnapshot } from './utils/live-price';
import { matchHotkeyAction, sanitizeHotkeyBindings } from './utils/hotkeyManager';
import { multiWindowLinkBus } from './utils/multiWindowLinkBus';
import { computeAtmBracketPrices } from './utils/smartDomAtm';

const TopToolbar = lazy(() => import('./components/layout/TopToolbar').then((module) => ({ default: module.TopToolbar })));
const LeftDrawingBar = lazy(() => import('./components/layout/LeftDrawingBar').then((module) => ({ default: module.LeftDrawingBar })));
const ChartViewportSlot = lazy(() => import('./components/chart/ChartViewportSlot').then((module) => ({ default: module.ChartViewportSlot })));
const LegacyImportBanner = lazy(() => import('./components/layout/LegacyImportBanner').then((module) => ({ default: module.LegacyImportBanner })));
const RightMarketDock = lazy(() => import('./components/layout/RightMarketDock').then((module) => ({ default: module.RightMarketDock })));
const StatusBar = lazy(() => import('./components/layout/StatusBar').then((module) => ({ default: module.StatusBar })));
const BottomTradingPanel = lazy(() => import('./components/layout/BottomTradingPanel').then((module) => ({ default: module.BottomTradingPanel })));
const TradingJournalPanel = lazy(() => import('./components/journal/TradingJournalPanel').then((module) => ({ default: module.TradingJournalPanel })));
const EconomicCalendarPanel = lazy(() => import('./components/layout/EconomicCalendarPanel').then((module) => ({ default: module.EconomicCalendarPanel })));
const CotReportPanel = lazy(() => import('./components/layout/CotReportPanel').then((module) => ({ default: module.CotReportPanel })));
const CreateAlertDialog = lazy(() => import('./components/alerts/CreateAlertDialog').then((module) => ({ default: module.CreateAlertDialog })));
const TriggeredAlertModal = lazy(() => import('./components/alerts/TriggeredAlertModal').then((module) => ({ default: module.TriggeredAlertModal })));
const FyersSettingsModal = lazy(() => import('./components/settings/FyersSettingsModal').then((module) => ({ default: module.FyersSettingsModal })));
const ExnessSettingsModal = lazy(() => import('./components/settings/ExnessSettingsModal').then((module) => ({ default: module.ExnessSettingsModal })));
const AppUpdateModal = lazy(() => import('./components/settings/AppUpdateModal').then((module) => ({ default: module.AppUpdateModal })));
const AboutModal = lazy(() => import('./components/help/AboutModal').then((module) => ({ default: module.AboutModal })));
const UserManualModal = lazy(() => import('./components/help/UserManualModal').then((module) => ({ default: module.UserManualModal })));
const PythonStudioModal = lazy(() => import('./components/scripts/PythonStudioModal').then((module) => ({ default: module.PythonStudioModal })));
const AiAssistantModal = lazy(() => import('./components/ai/AiAssistantModal').then((module) => ({ default: module.AiAssistantModal })));
const OptionChainModal = lazy(() => import('./components/options/OptionChainModal').then((module) => ({ default: module.OptionChainModal })));
const ScannerWorkspace = lazy(() => import('./components/scanner/ScannerWorkspace').then((module) => ({ default: module.ScannerWorkspace })));
const CommandPaletteModal = lazy(() => import('./components/layout/CommandPaletteModal').then((module) => ({ default: module.CommandPaletteModal })));
const HotkeyManagerModal = lazy(() => import('./components/settings/HotkeyManagerModal').then((module) => ({ default: module.HotkeyManagerModal })));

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
  const [webAuthRequired, setWebAuthRequired] = useState<boolean>(false);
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
  const [webAuthTokenInput, setWebAuthTokenInput] = useState<string>('');
  const [webAuthError, setWebAuthError] = useState<string | null>(null);
  const [webAuthRetryTick, setWebAuthRetryTick] = useState<number>(0);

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
      if (!isPlatformV2Enabled()) {
        return;
      }

      const webEp = resolveWebBrowserV2Endpoints();
      let webCatalogLoaded = false;

      const bindWebCallbacks = () => {
        v2Bridge.registerCallbacks({
          onStatusBadge: (badge) => {
            if (!isMounted) return;
            const st = useAppStore.getState();
            st.setV2FeedStatus(badge);
            const mappedStream =
              badge.status === 'LIVE REST'
                ? 'CONNECTED'
                : badge.status === 'DISCONNECTED'
                  ? 'DISCONNECTED'
                  : 'RECONNECTING';
            st.setStreamStatus(mappedStream, st.selectedSymbol, badge.reason ?? null);
          },
          onRightPanelChanged: (vm) => {
            if (!isMounted) return;
            useAppStore.getState().setV2RightPanel(vm);
          },
          onCandleUpdate: (rendered) => {
            if (!isMounted || rendered.length === 0) return;
            const st = useAppStore.getState();
            if (st.isReplayActive) return;
            const latest = rendered[rendered.length - 1];
            st.recordLiveCandleUpdate(latest);
          },
          onOrderUpdate: (order) => {
            if (!isMounted) return;
            useAppStore.getState().applyV2PaperOrder(order);
          },
          onPositionUpdate: (pos) => {
            if (!isMounted) return;
            useAppStore.getState().applyV2PaperPosition(pos);
          },
          onAlertTriggered: (alertEvt) => {
            if (!isMounted) return;
            useAppStore.getState().addUnifiedAlert(alertEvt);
          },
        });
      };

      const syncWebMode = async () => {
        try {
          const token = getStoredWebAccessToken();
          const probe = await fetchWebV2HealthAndCatalog(webEp.apiBaseUrl, token);
          if (!isMounted) return;
          setBackendStatus(probe.backendStatus);

          if (probe.unauthorized) {
            setWebAuthRequired(true);
            setWebAuthError(token ? 'Access token rejected. Please enter a valid token.' : null);
            return;
          }

          setWebAuthRequired(false);
          setWebAuthError(null);
          if (!webCatalogLoaded && probe.instruments.length > 0) {
            webCatalogLoaded = true;
            setInstruments(probe.instruments);
          }
          bindWebCallbacks();
          await v2Bridge.connect({
            ...webEp,
            authToken: token || null,
            onUnauthorized: () => {
              if (!isMounted) return;
              setWebAuthRequired(true);
              setWebAuthError('Session unauthorized (HTTP 401). Re-enter access token.');
            },
          });
        } catch (err) {
          if (!isMounted) return;
          const msg = err instanceof Error ? err.message : String(err);
          setConnectionState('DISCONNECTED', msg);
        }
      };

      void syncWebMode();
      const webPollTimer = setInterval(() => {
        if (typeof document !== 'undefined' && document.hidden) return;
        void syncWebMode();
      }, 15000);

      return () => {
        isMounted = false;
        clearInterval(webPollTimer);
        void v2Bridge.dispose();
      };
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

    const maybeConnectV2 = async () => {
      if (!isPlatformV2Enabled() || !bridge.system.getV2Endpoints) return;
      try {
        const ep = await bridge.system.getV2Endpoints();
        if (!isMounted || !ep?.enabled || !ep.apiBaseUrl) return;
        v2Bridge.registerCallbacks({
          onStatusBadge: (badge) => {
            if (!isMounted) return;
            const st = useAppStore.getState();
            st.setV2FeedStatus(badge);
            const mappedStream =
              badge.status === 'LIVE REST'
                ? 'CONNECTED'
                : badge.status === 'DISCONNECTED'
                  ? 'DISCONNECTED'
                  : 'RECONNECTING';
            st.setStreamStatus(mappedStream, st.selectedSymbol, badge.reason ?? null);
          },
          onRightPanelChanged: (vm) => {
            if (!isMounted) return;
            useAppStore.getState().setV2RightPanel(vm);
          },
          onCandleUpdate: (rendered) => {
            if (!isMounted || rendered.length === 0) return;
            const st = useAppStore.getState();
            if (st.isReplayActive) return;
            const latest = rendered[rendered.length - 1];
            st.recordLiveCandleUpdate(latest);
          },
          onOrderUpdate: (order) => {
            if (!isMounted) return;
            useAppStore.getState().applyV2PaperOrder(order);
          },
          onPositionUpdate: (pos) => {
            if (!isMounted) return;
            useAppStore.getState().applyV2PaperPosition(pos);
          },
          onAlertTriggered: (alertEvt) => {
            if (!isMounted) return;
            useAppStore.getState().addUnifiedAlert(alertEvt);
          },
        });
        await v2Bridge.connect({ apiBaseUrl: ep.apiBaseUrl });
      } catch {
        // Fallback smoothly if endpoint is starting up
      }
    };

    const syncBackendAndCatalog = async () => {
      if (backendSyncInFlight) return;
      backendSyncInFlight = true;
      try {
        const status = await bridge.system.getStatus();
        if (!isMounted) return;
        setBackendStatus(status);

        if (status.state === 'CONNECTED') {
          void maybeConnectV2();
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
      setBackendStatus(newStatus);
      if (newStatus.state === 'CONNECTED') {
        void maybeConnectV2();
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
              const quoteSnap = buildQuoteTickerSnapshot(p, store.tickerSnapshots[instId]);
              if (quoteSnap) {
                store.setTickerSnapshot(quoteSnap.instrumentId, quoteSnap);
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

    // On Web runtime, status updates are event-driven via onStatusChanged; skip redundant 10s polling that causes store churn
    const pollInterval = bridge.__isWebRuntime
      ? null
      : setInterval(() => {
          if (typeof document !== 'undefined' && document.hidden) return;
          void syncBackendAndCatalog();
        }, 10000);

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
      void v2Bridge.dispose();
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
    webAuthRetryTick,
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
    webAuthRequired,
    hasAuthBridge,
    isPopoutWindow,
  });
  hotkeyGateRef.current = {
    splashFinished,
    webAuthRequired,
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

      // Block all hotkeys on StartupSplash, AuthScreen, or Web-Auth modal
      if (
        gate.webAuthRequired ||
        (gate.hasAuthBridge && !gate.isPopoutWindow && (!gate.splashFinished || st.authState !== 'AUTHENTICATED'))
      ) {
        return;
      }

      if (st.isHotkeyModalOpen) return;
      if (!st.hotkeysEnabled) return;
      const action = matchHotkeyAction(e, st.hotkeyBindings);
      if (!action) return;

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
      const tickerSnap =
        st.tickerSnapshots[activeInst] ?? st.tickerSnapshots[activeSym] ?? null;
      const refPrice =
        st.latestLiveCandle?.close ??
        lastCandle?.close ??
        tickerSnap?.lastPrice ??
        0;
      const defaultQty = Math.max(0.0001, st.paperDefaultQty || 0.1);

      if (action === 'ui.openHotkeys') {
        st.setHotkeyModalOpen(!st.isHotkeyModalOpen);
        return;
      }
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
        });
        return;
      }
      if (action === 'trade.cancelAllOrders') {
        st.paperOrders
          .filter((o) => o.status === 'OPEN' && (!activeSym || o.symbol === activeSym))
          .forEach((o) => st.cancelPaperOrder(o.id));
        st.liveOrders
          .filter(
            (o) =>
              o.status === 'OPEN' &&
              (!activeSym || o.symbol === activeSym || o.instrumentId === activeInst),
          )
          .forEach((o) => st.cancelLiveOrder(o.id));
        return;
      }
      if (action === 'trade.flattenAll') {
        st.paperOrders
          .filter((o) => o.status === 'OPEN' && (!activeSym || o.symbol === activeSym))
          .forEach((o) => st.cancelPaperOrder(o.id));
        st.paperPositions
          .filter((p) => !activeSym || p.symbol === activeSym)
          .forEach((p) => st.closePaperPosition(p.id, refPrice > 0 ? refPrice : p.currentPrice));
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
        return;
      }
      if (action === 'trade.breakeven') {
        const pos = st.paperPositions.find((p) => !activeSym || p.symbol === activeSym);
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
        const pos = st.paperPositions.find((p) => !activeSym || p.symbol === activeSym);
        if (!pos) return;
        const exitPx = refPrice > 0 ? refPrice : pos.currentPrice;
        const revSide = pos.side === 'BUY' ? 'SELL' : 'BUY';
        const bracket = st.smartDomAtmConfig.enabled
          ? computeAtmBracketPrices(revSide, exitPx, pipSize, st.smartDomAtmConfig)
          : { stopLoss: null, takeProfit: null };
        st.closePaperPosition(pos.id, exitPx);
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
                <Suspense fallback={null}>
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
        {webAuthRequired && (
          <div
            data-testid="web-auth-token-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Web Access Token Required"
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 1400,
              backgroundColor: 'rgba(2, 6, 23, 0.78)',
              backdropFilter: 'blur(4px)',
              display: 'grid',
              placeItems: 'center',
              padding: 16,
            }}
          >
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const clean = webAuthTokenInput.trim();
                if (!clean) {
                  setWebAuthError('Access token cannot be empty.');
                  return;
                }
                setStoredWebAccessToken(clean);
                setWebAuthTokenInput('');
                setWebAuthError(null);
                setWebAuthRequired(false);
                setWebAuthRetryTick((n) => n + 1);
              }}
              style={{
                width: 'min(420px, 94vw)',
                backgroundColor: '#0F172A',
                border: '1px solid #334155',
                borderRadius: 12,
                padding: 20,
                color: '#F8FAFC',
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
                boxShadow: '0 24px 64px rgba(0, 0, 0, 0.55)',
              }}
            >
              <div style={{ fontSize: 15, fontWeight: 700 }}>Insiderview Cloud Access</div>
              <div style={{ fontSize: 12, color: '#94A3B8', lineHeight: 1.5 }}>
                This instance is protected by an access token. Enter your <code>INSIDERVIEW_WEB_ACCESS_TOKEN</code> to connect to the REST API.
              </div>
              <input
                type="password"
                data-testid="web-auth-token-input"
                value={webAuthTokenInput}
                onChange={(e) => setWebAuthTokenInput(e.target.value)}
                placeholder="Enter access token"
                autoFocus
                style={{
                  padding: '9px 12px',
                  borderRadius: 8,
                  border: '1px solid #475569',
                  backgroundColor: '#020617',
                  color: '#F8FAFC',
                  fontSize: 13,
                }}
              />
              {webAuthError && (
                <div style={{ fontSize: 11.5, color: '#F87171' }} data-testid="web-auth-token-error">
                  {webAuthError}
                </div>
              )}
              <button
                type="submit"
                data-testid="web-auth-token-submit"
                style={{
                  padding: '9px 14px',
                  borderRadius: 8,
                  border: 'none',
                  backgroundColor: '#2962FF',
                  color: '#FFFFFF',
                  fontWeight: 600,
                  fontSize: 13,
                  cursor: 'pointer',
                }}
              >
                Connect Terminal
              </button>
            </form>
          </div>
        )}
        <HotkeyManagerModal />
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
