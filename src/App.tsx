import React, { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { AlertCircle, ArrowUpCircle, Minimize2, Minus, Square, X } from 'lucide-react';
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

const TopToolbar = lazy(() => import('./components/layout/TopToolbar').then((module) => ({ default: module.TopToolbar })));
const LeftDrawingBar = lazy(() => import('./components/layout/LeftDrawingBar').then((module) => ({ default: module.LeftDrawingBar })));
const ChartViewportSlot = lazy(() => import('./components/chart/ChartViewportSlot').then((module) => ({ default: module.ChartViewportSlot })));
const LegacyImportBanner = lazy(() => import('./components/layout/LegacyImportBanner').then((module) => ({ default: module.LegacyImportBanner })));
const RightMarketDock = lazy(() => import('./components/layout/RightMarketDock').then((module) => ({ default: module.RightMarketDock })));
const StatusBar = lazy(() => import('./components/layout/StatusBar').then((module) => ({ default: module.StatusBar })));
const BottomTradingPanel = lazy(() => import('./components/layout/BottomTradingPanel').then((module) => ({ default: module.BottomTradingPanel })));
const TradingJournalPanel = lazy(() => import('./components/journal/TradingJournalPanel').then((module) => ({ default: module.TradingJournalPanel })));
const CreateAlertDialog = lazy(() => import('./components/alerts/CreateAlertDialog').then((module) => ({ default: module.CreateAlertDialog })));
const TriggeredAlertModal = lazy(() => import('./components/alerts/TriggeredAlertModal').then((module) => ({ default: module.TriggeredAlertModal })));
const FyersSettingsModal = lazy(() => import('./components/settings/FyersSettingsModal').then((module) => ({ default: module.FyersSettingsModal })));
const ExnessSettingsModal = lazy(() => import('./components/settings/ExnessSettingsModal').then((module) => ({ default: module.ExnessSettingsModal })));
const AppUpdateModal = lazy(() => import('./components/settings/AppUpdateModal').then((module) => ({ default: module.AppUpdateModal })));
const UserManualModal = lazy(() => import('./components/help/UserManualModal').then((module) => ({ default: module.UserManualModal })));
const PythonStudioModal = lazy(() => import('./components/scripts/PythonStudioModal').then((module) => ({ default: module.PythonStudioModal })));
const AiAssistantModal = lazy(() => import('./components/ai/AiAssistantModal').then((module) => ({ default: module.AiAssistantModal })));
const OptionChainModal = lazy(() => import('./components/options/OptionChainModal').then((module) => ({ default: module.OptionChainModal })));
const ScannerWorkspace = lazy(() => import('./components/scanner/ScannerWorkspace').then((module) => ({ default: module.ScannerWorkspace })));
const CommandPaletteModal = lazy(() => import('./components/layout/CommandPaletteModal').then((module) => ({ default: module.CommandPaletteModal })));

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
    void window.insiderview?.windowControls.close();
  };

  render() {
    if (this.state.hasError) {
      return (
        <div
          className="app-shell"
          data-testid="interface-recovery-screen"
          style={{
            width: '100vw',
            height: '100vh',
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
              <span>Insiderview Desktop</span>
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
                  Close Window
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
  const uiStyle = useAppStore((s) => s.uiStyle);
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
  const [webAuthRequired, setWebAuthRequired] = useState<boolean>(false);
  const [webAuthTokenInput, setWebAuthTokenInput] = useState<string>('');
  const [webAuthError, setWebAuthError] = useState<string | null>(null);
  const [webAuthRetryTick, setWebAuthRetryTick] = useState<number>(0);

  const hasAuthBridge = Boolean(window.insiderview?.auth);

  useEffect(() => {
    const detected = rendererFrameCapController.detectOptimalProfile();
    rendererFrameCapController.setHardwareProfile(detected);
    historicalDataManager.applyHardwareProfileBudgets(
      rendererFrameCapController.getProfileBudgets(detected),
    );
    const updaterApi = typeof window !== 'undefined' ? window.insiderview?.updater : undefined;
    if (!updaterApi) return;

    let active = true;
    updaterApi
      .getInfo()
      .then((info) => {
        if (!active || !info) return;
        setUpdaterState(info);
        if (info.githubRepo && info.autoCheckGithub !== false && updaterApi.checkGithub) {
          void updaterApi.checkGithub().then((checked) => {
            if (active && checked) setUpdaterState(checked);
          });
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
      unsub?.();
    };
  }, [setUpdaterState]);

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
      if (instrumentIdParam) {
        setSelectedSymbol(instrumentIdParam);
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
            const latest = rendered[rendered.length - 1];
            useAppStore.getState().recordLiveCandleUpdate(latest);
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

    const pollInterval = setInterval(() => {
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
      clearInterval(pollInterval);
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
      if (state.chartTemplates !== prev.chartTemplates) {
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
        state.uiStyle !== prev.uiStyle ||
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
        state.adpSettings !== prev.adpSettings ||
        state.frdpSettings !== prev.frdpSettings ||
        state.chartTabs !== prev.chartTabs ||
        state.activeTabId !== prev.activeTabId ||
        state.multiChartLayout !== prev.multiChartLayout ||
        state.isPaperBottomPanelOpen !== prev.isPaperBottomPanelOpen ||
        state.bottomTradingMode !== prev.bottomTradingMode ||
        state.paperBottomPanelHeight !== prev.paperBottomPanelHeight ||
        state.paperDefaultQty !== prev.paperDefaultQty ||
        state.isOrderBookEnabled !== prev.isOrderBookEnabled ||
        state.isTimeSalesEnabled !== prev.isTimeSalesEnabled ||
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
        state.adpSettings !== prev.adpSettings ||
        state.frdpSettings !== prev.frdpSettings ||
        state.isPaperBottomPanelOpen !== prev.isPaperBottomPanelOpen ||
        state.bottomTradingMode !== prev.bottomTradingMode ||
        state.paperBottomPanelHeight !== prev.paperBottomPanelHeight ||
        state.paperDefaultQty !== prev.paperDefaultQty ||
        state.isOrderBookEnabled !== prev.isOrderBookEnabled ||
        state.isTimeSalesEnabled !== prev.isTimeSalesEnabled ||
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

      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') {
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

  if (hasAuthBridge && !isPopoutWindow) {
    if (!splashFinished) {
      return (
        <StartupSplash
          onSessionResolved={(session) => {
            hasCheckedInitialAuthRef.current = true;
            if (!session.authenticated) {
              setSplashFinished(true);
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
      return <AuthScreen />;
    }
  }

  return (
    <Suspense
      fallback={(
        <div role="status" aria-live="polite" style={{ width: '100%', height: '100%', display: 'grid', placeItems: 'center' }}>
          Loading workspace…
        </div>
      )}
    >
      <div
        className={`app-shell ${isZenMode ? 'zen-mode' : ''}`}
        data-testid="insiderview-app-shell"
        data-theme={appTheme}
        data-ui-style={uiStyle}
      >
        <TitleBar />
        <LegacyImportBanner />
        <PanelErrorBoundary panelName="Top Toolbar" variant="strip">
          <TopToolbar />
        </PanelErrorBoundary>
        {activeWorkspace === 'journal' ? (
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
              resetKey={activeWorkspace}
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
              <BottomTradingPanel />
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
              <BottomTradingPanel />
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
              <BottomTradingPanel />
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
                <BottomTradingPanel />
              </PanelErrorBoundary>
            </div>
            <PanelErrorBoundary panelName="Market Dock">
              <RightMarketDock />
            </PanelErrorBoundary>
          </div>
        )}
        <PanelErrorBoundary panelName="Status Bar" variant="strip">
          <StatusBar />
        </PanelErrorBoundary>
        <PanelErrorBoundary panelName="Create Alert" variant="modal" onDismiss={() => useAppStore.getState().closeCreateAlertModal()}>
          <CreateAlertDialog />
        </PanelErrorBoundary>
        <PanelErrorBoundary panelName="Triggered Alert" variant="modal">
          <TriggeredAlertModal />
        </PanelErrorBoundary>
        <PanelErrorBoundary panelName="Exness Settings" variant="modal" onDismiss={() => useAppStore.getState().setExnessSettingsModalOpen(false)}>
          <ExnessSettingsModal />
        </PanelErrorBoundary>
        <PanelErrorBoundary panelName="FYERS Settings" variant="modal" onDismiss={() => useAppStore.getState().setFyersSettingsModalOpen(false)}>
          <FyersSettingsModal />
        </PanelErrorBoundary>
        <PanelErrorBoundary panelName="App Updater" variant="modal" onDismiss={() => setUpdateModalOpen(false)}>
          <AppUpdateModal />
        </PanelErrorBoundary>
        <PanelErrorBoundary panelName="User Manual" variant="modal" onDismiss={() => useAppStore.getState().setUserManualModalOpen(false)}>
          <UserManualModal />
        </PanelErrorBoundary>
        <PanelErrorBoundary panelName="Python Studio" variant="modal" onDismiss={() => useAppStore.getState().setPythonStudioOpen(false)}>
          <PythonStudioModal />
        </PanelErrorBoundary>
        <PanelErrorBoundary panelName="Gemini AI Assistant" variant="modal" onDismiss={() => useAppStore.getState().setAiAssistantOpen(false)}>
          <AiAssistantModal />
        </PanelErrorBoundary>
        <PanelErrorBoundary panelName="Command Palette" variant="modal" onDismiss={() => useAppStore.getState().setCommandPaletteOpen(false)}>
          <CommandPaletteModal />
        </PanelErrorBoundary>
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
