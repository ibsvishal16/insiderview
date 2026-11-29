import React, { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { AlertCircle, ArrowUpCircle, Minus, Square, X } from 'lucide-react';
import { AuthScreen } from './components/auth/AuthScreen';
import { TitleBar } from './components/layout/TitleBar';
import { StartupSplash } from './components/startup/StartupSplash';
import { backendClient } from './services/backend-client';
import { useAppStore } from './store/useAppStore';
import { alertAudioManager } from './utils/alert-audio';
import type { UnifiedAlertEvent } from './types/scanner';
import type { ChartType } from './types/market';
import { parseTimeframeInput } from './utils/timeframe';

const TopToolbar = lazy(() => import('./components/layout/TopToolbar').then((module) => ({ default: module.TopToolbar })));
const LeftDrawingBar = lazy(() => import('./components/layout/LeftDrawingBar').then((module) => ({ default: module.LeftDrawingBar })));
const ChartViewportSlot = lazy(() => import('./components/chart/ChartViewportSlot').then((module) => ({ default: module.ChartViewportSlot })));
const LegacyImportBanner = lazy(() => import('./components/layout/LegacyImportBanner').then((module) => ({ default: module.LegacyImportBanner })));
const RightMarketDock = lazy(() => import('./components/layout/RightMarketDock').then((module) => ({ default: module.RightMarketDock })));
const StatusBar = lazy(() => import('./components/layout/StatusBar').then((module) => ({ default: module.StatusBar })));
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

interface GlobalErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

export class GlobalErrorBoundary extends React.Component<
  { children: React.ReactNode },
  GlobalErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): GlobalErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error('[GlobalErrorBoundary] Interface crash intercepted:', error, errorInfo);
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
                  {this.state.error.message}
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

  const hasAuthBridge = Boolean(window.insiderview?.auth);

  useEffect(() => {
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
        updateChartSettings({ ...savedChart, showVolume: false });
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

    const syncBackendAndCatalog = async () => {
      if (backendSyncInFlight) return;
      backendSyncInFlight = true;
      try {
        const status = await bridge.system.getStatus();
        if (!isMounted) return;
        setBackendStatus(status);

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
      setBackendStatus(newStatus);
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
            useAppStore.getState().addUnifiedAlert(event.payload as unknown as UnifiedAlertEvent);
            try {
              alertAudioManager.playChime('thin');
            } catch {}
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
    }, 15000);

    return () => {
      isMounted = false;
      if (quickPollTimer) clearTimeout(quickPollTimer);
      unsubscribe();
      if (unsubscribeStream) unsubscribeStream();
      if (unsubscribeLegacyLayout) unsubscribeLegacyLayout();
      clearInterval(pollInterval);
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
        state.indicators !== prev.indicators ||
        state.footprintSettings !== prev.footprintSettings;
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
        className="app-shell"
        data-testid="insiderview-app-shell"
        data-theme={appTheme}
        data-ui-style={uiStyle}
      >
        <TitleBar />
        <LegacyImportBanner />
        <TopToolbar />
        {activeWorkspace === 'scanner' || activeTab?.tabType === 'scanner' ? (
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
            <Suspense
              fallback={(
                <div role="status" aria-live="polite" style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'grid', placeItems: 'center' }}>
                  Loading scanner workspace…
                </div>
              )}
            >
              <ScannerWorkspace />
            </Suspense>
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
            <Suspense
              fallback={(
                <div role="status" aria-live="polite" style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'grid', placeItems: 'center' }}>
                  Loading options terminal…
                </div>
              )}
            >
              <OptionChainModal embedded={true} />
            </Suspense>
          </div>
        ) : (
          <div className="workspace-body">
            <LeftDrawingBar />
            <Suspense
              fallback={(
                <div role="status" aria-live="polite" style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'grid', placeItems: 'center' }}>
                  Loading chart…
                </div>
              )}
            >
              <ChartViewportSlot />
            </Suspense>
            <RightMarketDock />
          </div>
        )}
        <StatusBar />
        <CreateAlertDialog />
        <TriggeredAlertModal />
        <ExnessSettingsModal />
        <FyersSettingsModal />
        <AppUpdateModal />
        <UserManualModal />
        <PythonStudioModal />
        <AiAssistantModal />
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
