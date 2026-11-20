import React, { Suspense, lazy, useEffect, useRef } from 'react';
import { AuthScreen } from './components/auth/AuthScreen';
import { backendClient } from './services/backend-client';
import { useAppStore } from './store/useAppStore';
import type { ChartType } from './types/market';
import { parseTimeframeInput } from './utils/timeframe';

const TitleBar = lazy(() => import('./components/layout/TitleBar').then((module) => ({ default: module.TitleBar })));
const TopToolbar = lazy(() => import('./components/layout/TopToolbar').then((module) => ({ default: module.TopToolbar })));
const LeftDrawingBar = lazy(() => import('./components/layout/LeftDrawingBar').then((module) => ({ default: module.LeftDrawingBar })));
const ChartViewportSlot = lazy(() => import('./components/chart/ChartViewportSlot').then((module) => ({ default: module.ChartViewportSlot })));
const LegacyImportBanner = lazy(() => import('./components/layout/LegacyImportBanner').then((module) => ({ default: module.LegacyImportBanner })));
const RightMarketDock = lazy(() => import('./components/layout/RightMarketDock').then((module) => ({ default: module.RightMarketDock })));
const StatusBar = lazy(() => import('./components/layout/StatusBar').then((module) => ({ default: module.StatusBar })));
const CreateAlertDialog = lazy(() => import('./components/alerts/CreateAlertDialog').then((module) => ({ default: module.CreateAlertDialog })));
const TriggeredAlertModal = lazy(() => import('./components/alerts/TriggeredAlertModal').then((module) => ({ default: module.TriggeredAlertModal })));
const FyersSettingsModal = lazy(() => import('./components/settings/FyersSettingsModal').then((module) => ({ default: module.FyersSettingsModal })));
const SamcoSettingsModal = lazy(() => import('./components/settings/SamcoSettingsModal').then((module) => ({ default: module.SamcoSettingsModal })));
const ExnessSettingsModal = lazy(() => import('./components/settings/ExnessSettingsModal').then((module) => ({ default: module.ExnessSettingsModal })));
const OptionChainModal = lazy(() => import('./components/options/OptionChainModal').then((module) => ({ default: module.OptionChainModal })));

export const App: React.FC = () => {
  const authState = useAppStore((s) => s.authState);
  const currentUserId = useAppStore((s) => s.currentUser?.id ?? null);
  const appTheme = useAppStore((s) => s.appTheme);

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
  const setAuthChecking = useAppStore((s) => s.setAuthChecking);
  const setAuthenticatedSession = useAppStore((s) => s.setAuthenticatedSession);
  const clearAuthSessionAndResetWorkspace = useAppStore(
    (s) => s.clearAuthSessionAndResetWorkspace,
  );

  const hasCheckedInitialAuthRef = useRef(false);
  const hasLoadedLegacySettingsRef = useRef(false);

  const hasAuthBridge = Boolean(window.insiderview?.auth);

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
        useAppStore.getState().openOptionChain(und, prov);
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
        if (hasCheckedInitialAuthRef.current) {
          return;
        }
        hasCheckedInitialAuthRef.current = true;
        setAuthChecking(true);
        const sess = await backendClient.getAuthSession();
        if (!isMounted) return;
        if (sess.authenticated && sess.user) {
          setAuthenticatedSession(sess);
        } else {
          clearAuthSessionAndResetWorkspace();
        }
      } else {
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
      }
    };

    let quickPollTimer: ReturnType<typeof setTimeout> | null = null;
    let backendSyncInFlight = false;

    const syncBackendAndCatalog = async () => {
      if (backendSyncInFlight) return;
      backendSyncInFlight = true;
      try {
        const status = await bridge.system.getStatus();
        if (!isMounted) return;
        setBackendStatus(status);

        if (status.state === 'CONNECTED') {
          void loadLegacyOrRestoreSession();
          const catalog = await bridge.instruments.list();
          if (isMounted) {
            setInstruments(catalog.instruments);
          }
        } else if (status.state === 'STARTING' && !quickPollTimer) {
          quickPollTimer = setTimeout(() => {
            quickPollTimer = null;
            if (isMounted) void syncBackendAndCatalog();
          }, 350);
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
        void bridge.instruments.list().then((catalog) => {
          if (isMounted) {
            setInstruments(catalog.instruments);
          }
        });
      }
    });

    const pollInterval = setInterval(() => {
      void syncBackendAndCatalog();
    }, 5000);

    return () => {
      isMounted = false;
      if (quickPollTimer) clearTimeout(quickPollTimer);
      unsubscribe();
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
        layoutDirty = true;
        if (layoutTimer) clearTimeout(layoutTimer);
        layoutTimer = setTimeout(() => {
          layoutDirty = false;
          layoutTimer = null;
          void backendClient.saveWorkspaceLayout(useAppStore.getState().workspaceLayout);
        }, 120);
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

  if (hasAuthBridge && authState !== 'AUTHENTICATED') {
    return <AuthScreen />;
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
      >
        <TitleBar />
        <LegacyImportBanner />
        <TopToolbar />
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
        <StatusBar />
        <CreateAlertDialog />
        <TriggeredAlertModal />
        <ExnessSettingsModal />
        <FyersSettingsModal />
        <SamcoSettingsModal />
        <OptionChainModal />
      </div>
    </Suspense>
  );
};

export default App;
