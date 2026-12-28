import { create } from 'zustand';
import { createChartSessionAuthSlice } from './slices/chartSessionAuthSlice';
import { createLiveBrokerAndJournalSlice } from './slices/liveBrokerAndJournalSlice';
import { createPaperTradingSlice } from './slices/paperTradingSlice';
import { createAlertsWatchlistScannerSlice } from './slices/alertsWatchlistScannerSlice';
import { createDrawingsAndIndicatorsSlice } from './slices/drawingsAndIndicatorsSlice';
import {
  DEFAULT_ATM_CONFIG,
  DEFAULT_RISK_MANAGER_CONFIG,
  createInitialRiskManagerState,
  getUtcTradingDayKey,
  sanitizeAtmConfig,
  sanitizeRiskManagerConfig,
  type RiskManagerState,
} from '../utils/smartDomAtm';
import { VALID_CHART_TIMEZONES, toChartTimezoneId, toV2TimezoneSelection } from '../utils/timezones';
import {
  type ConnectedTradingAccount,
  type JournalTradeEntry,
  type LiveOrderRecord,
  type PaperBrokerProfile,
  type FootprintDisplaySettings,
  type Timeframe,
  type MultiChartLayoutMode,
  DEFAULT_VOLUME_PROFILE_SETTINGS,
  DEFAULT_FRVP_SETTINGS,
  DEFAULT_SVP_SETTINGS,
  DEFAULT_PVP_SETTINGS,
  DEFAULT_AVP_SETTINGS,
  DEFAULT_ADP_SETTINGS,
  DEFAULT_FRDP_SETTINGS,
  DEFAULT_VDP_SETTINGS,
  DEFAULT_MARKET_PROFILE_SETTINGS,
  DEFAULT_ORDERFLOW_MARKERS_SETTINGS,
  type OrderflowMarkersSettings,
  DEFAULT_COMPARE_OVERLAY_CONFIG,
  type CompareOverlayConfig,
  DEFAULT_TELEGRAM_ALERT_CONFIG,
  type TelegramAlertConfig,
} from '../types/market';
import { sanitizeOrderflowMarkersSettings } from '../utils/orderflowChartMarkers';
import { DEFAULT_HOTKEY_BINDINGS, sanitizeHotkeyBindings } from '../utils/hotkeyManager';
import type { WindowLinkGroup } from '../utils/multiWindowLinkBus';
import { DEFAULT_CHART_SETTINGS } from '../chart-engine/chart-settings';
import { DEFAULT_FOOTPRINT_SETTINGS, sanitizeFootprintSettings } from '../chart-engine/footprint';
import { type MultiChartSyncConfig, DEFAULT_MULTI_CHART_SYNC, type AppState } from './types';
import {
  DEFAULT_WORKSPACE_LAYOUT,
  loadInitialChartTabs,
  loadInitialUiSessionSnapshot,
  loadStoredCustomScripts,
  loadStoredIndicatorTemplates,
  loadInitialPriceAlerts,
  loadInitialFavoriteIndicators,
  loadInitialPaperTrading,
  PAPER_BUYSELL_WIDGET_STORAGE_KEY,
  PAPER_HISTORICAL_LEVELS_STORAGE_KEY,
  TRADING_SHOW_BUYSELL_STORAGE_KEY,
  readUserScopedBoolPref,
  DEFAULT_WATCHLISTS,
  DEFAULT_WATCHLIST_VIEW_PREFS,
  DEFAULT_INDICATORS,
  normalizeStoredOptionProvider,
} from './storageHelpers';
import {
  loadInitialScannerPreferences,
  DEFAULT_USER_WORKSPACE_PREFERENCES,
  normalizeVolumeProfilePocColor,
  sanitizeIndicatorTemplates,
  sanitizeVdtTripleProfileSettings,
  sanitizeLiquidityRadarSettings,
  sanitizeFiftyTwoWeekHighLowSettings,
  sanitizeCprPivotsSettings,
  sanitizePrevHighLowSettings,
  sanitizeOrbSettings,
  sanitizeBosChochSettings,
  sanitizeFvgSettings,
  sanitizeObEqhlSettings,
  sanitizeAutoSrSettings,
  sanitizeAutoFibSettings,
  sanitizeCandlePatternsSettings,
  sanitizeLinRegChannelSettings,
  sanitizeZigZagSettings,
  sanitizeVolumeBubbleSettings,
  sanitizeWorkspaceLayout,
} from './sanitizers';

export { DEFAULT_CHART_SETTINGS } from '../chart-engine/chart-settings';
export {
  DEFAULT_MULTI_CHART_SYNC,
  type MultiChartSyncConfig,
  type AppState,
  type UiSessionSnapshot,
} from './types';
export {
  WATCHLIST_MIN_WIDTH,
  WATCHLIST_MAX_WIDTH,
  WATCHLIST_DEFAULT_WIDTH,
  WATCHLIST_COLLAPSED_WIDTH,
  LEFT_PANEL_MIN_WIDTH,
  LEFT_PANEL_MAX_WIDTH,
  LEFT_PANEL_DEFAULT_WIDTH,
  DEFAULT_WORKSPACE_LAYOUT,
  UI_SESSION_SNAPSHOT_STORAGE_KEY,
  loadInitialUiSessionSnapshot,
  persistUiSessionSnapshot,
  clearUiSessionSnapshot,
  DEFAULT_PAPER_ACCOUNT,
  DEFAULT_NSE_PAPER_ACCOUNT,
  DEFAULT_WATCHLISTS,
  DEFAULT_WATCHLIST_VIEW_PREFS,
  DEFAULT_INDICATORS,
  normalizeStoredOptionProvider,
  deriveExchangeFromInstrumentId,
} from './storageHelpers';
export {
  DEFAULT_SCANNER_PREFERENCES,
  cloneScannerPreferences,
  sanitizeScannerPreferences,
  DEFAULT_USER_WORKSPACE_PREFERENCES,
  sanitizeWatchlistViewPrefs,
  sanitizeDrawingStyleSettings,
  sanitizeDrawingToolDefaults,
  sanitizeDrawingTemplates,
  sanitizeUserDrawings,
  sanitizeChartTemplates,
  sanitizeIndicatorTemplates,
  normalizeVolumeProfilePocColor,
  sanitizeVdtTripleProfileSettings,
  sanitizeLiquidityRadarSettings,
  sanitizeFiftyTwoWeekHighLowSettings,
  sanitizeCprPivotsSettings,
  sanitizePrevHighLowSettings,
  sanitizeOrbSettings,
  sanitizeBosChochSettings,
  sanitizeFvgSettings,
  sanitizeObEqhlSettings,
  sanitizeAutoSrSettings,
  sanitizeAutoFibSettings,
  sanitizeCandlePatternsSettings,
  sanitizeLinRegChannelSettings,
  sanitizeZigZagSettings,
  sanitizeVolumeBubbleSettings,
  sanitizeUserWorkspacePreferences,
  sanitizeWorkspaceLayout,
} from './sanitizers';
export {
  getInstrumentMultiplier,
  formatPnlAmount,
  formatPnlPercent,
} from './tradingHelpers';

export const useAppStore = create<AppState>((set, get) => {
  const initialTabsState = loadInitialChartTabs();
  const initialActiveTab = initialTabsState.chartTabs.find(
    (t) => t.id === initialTabsState.activeTabId,
  ) ?? initialTabsState.chartTabs[0];
  const initialUiSnapshot = loadInitialUiSessionSnapshot();
  const initialPaperBuySellWidgetOpen =
    readUserScopedBoolPref(PAPER_BUYSELL_WIDGET_STORAGE_KEY)?.value ??
    initialUiSnapshot?.workspaceLayout?.paperBuySellWidgetOpen ??
    DEFAULT_WORKSPACE_LAYOUT.paperBuySellWidgetOpen ??
    true;
  const initialHistoricalTradeLevelsVisible =
    readUserScopedBoolPref(PAPER_HISTORICAL_LEVELS_STORAGE_KEY)?.value ?? false;
  const initialTradingShowBuySellButtons =
    readUserScopedBoolPref(TRADING_SHOW_BUYSELL_STORAGE_KEY)?.value ??
    DEFAULT_CHART_SETTINGS.tradingShowBuySellButtons;
  const initialWorkspaceLayout = sanitizeWorkspaceLayout(
    initialUiSnapshot?.workspaceLayout ?? null,
    DEFAULT_WORKSPACE_LAYOUT,
  );
  const initialMultiChartLayout: MultiChartLayoutMode =
    initialUiSnapshot?.multiChartLayout ?? initialWorkspaceLayout.multiChartLayout ?? '1x';

  return {
  authState: 'CHECKING',
  currentUser: null,
  authRememberMe: false,
  authSessionExpiresAt: null,
  legacyImportAvailable: false,
  cloudSyncActive: false,
  scannerPreferences: loadInitialScannerPreferences(),

  connectionState: 'STARTING',
  backendStatus: {
    state: 'STARTING',
    port: null,
    uptimeSeconds: null,
    database: null,
    lastCheckedAt: new Date().toISOString(),
    errorMessage: null,
  },
  appTheme: initialUiSnapshot?.appTheme ?? DEFAULT_USER_WORKSPACE_PREFERENCES.theme,
  watchlists: DEFAULT_WATCHLISTS.map((w) => ({ ...w, symbols: [...w.symbols] })),
  activeWatchlistId: DEFAULT_USER_WORKSPACE_PREFERENCES.activeWatchlistId,
  watchlistViewPrefs: { ...DEFAULT_WATCHLIST_VIEW_PREFS },
  selectedExchange: DEFAULT_USER_WORKSPACE_PREFERENCES.selectedExchange,
  rightDockTab: initialUiSnapshot?.rightDockTab ?? DEFAULT_USER_WORKSPACE_PREFERENCES.rightDockTab,
  favoriteTimeframes: Array.isArray(initialUiSnapshot?.favoriteTimeframes)
    ? [...initialUiSnapshot.favoriteTimeframes]
    : [...DEFAULT_USER_WORKSPACE_PREFERENCES.favoriteTimeframes],
  favoriteTimeframesUpdatedAtMs: 0,
  customTimeframes: Array.isArray(initialUiSnapshot?.customTimeframes)
    ? [...initialUiSnapshot.customTimeframes]
    : [],
  customTimeframesUpdatedAtMs: 0,
  favoriteChartTypes: [...DEFAULT_USER_WORKSPACE_PREFERENCES.favoriteChartTypes],
  favoriteDrawingTools: [...DEFAULT_USER_WORKSPACE_PREFERENCES.favoriteDrawingTools],
  showFavoriteBar: initialUiSnapshot?.showFavoriteBar ?? true,
  activeDrawingTool: DEFAULT_USER_WORKSPACE_PREFERENCES.activeDrawingTool,
  drawModeLocked: initialUiSnapshot?.drawModeLocked ?? false,
  activeSticker: null,
  chartZoomTrigger: null,
  magnetEnabled: initialUiSnapshot?.magnetEnabled ?? false,
  magnetMode: initialUiSnapshot?.magnetEnabled ? 'weak' : 'off',
  drawingsLocked: initialUiSnapshot?.drawingsLocked ?? false,
  drawingsHidden: initialUiSnapshot?.drawingsHidden ?? false,
  drawings: [],
  drawingsHistory: [],
  drawingsFuture: [],
  drawingsHistoryBySymbol: {},
  drawingsFutureBySymbol: {},
  drawingToolDefaults: {},
  drawingTemplates: [],
  selectedDrawingId: null,
  editingDrawingId: null,
  indicators: DEFAULT_INDICATORS.map((ind) => ({ ...ind, params: { ...ind.params } })),
  selectedIndicatorId: null,
  selectedVolumeProfileId: null,
  favoriteIndicators: loadInitialFavoriteIndicators(),
  isIndicatorSettingsModalOpen: false,
  editingIndicatorId: null,

  // Multi-Tab Chart Workspace State
  chartTabs: initialTabsState.chartTabs,
  activeTabId: initialTabsState.activeTabId,

  alerts: loadInitialPriceAlerts(),
  isCreateAlertModalOpen: false,
  createAlertTarget: null,
  activeTriggeredAlertToast: null,
  unifiedAlerts: [],
  activeUnifiedAlertToast: null,

  instruments: [],
  selectedInstrumentId: initialActiveTab?.instrumentId || 'BINANCE:SPOT:BTCUSDT',
  selectedSymbol: initialActiveTab?.symbol || 'BTCUSDT',
  categoryFilter: 'ALL',
  searchQuery: '',
  isRefreshingCatalog: false,
  activeTimeframe: (initialActiveTab?.timeframe as Timeframe) || '1h',
  activeChartType: initialActiveTab?.chartType || 'candlestick',
  isCandleVisible: initialUiSnapshot?.isCandleVisible ?? true,
  candles: [],
  dataGaps: [],
  candleCoverage: null,
  candleLoadError: null,
  isLoadingCandles: false,
  crosshairData: null,
  chartVisiblePriceRange: null,
  chartVisibleLogicalRange: initialUiSnapshot?.chartVisibleLogicalRange ?? null,
  savedLogicalRanges: initialUiSnapshot?.savedLogicalRanges ?? {},
  chartPriceCoordinateSnapshot: null,
  chartSettings: {
    ...DEFAULT_CHART_SETTINGS,
    timezone:
      (initialUiSnapshot?.chartTimezone &&
      VALID_CHART_TIMEZONES.has(initialUiSnapshot.chartTimezone)
        ? initialUiSnapshot.chartTimezone
        : toChartTimezoneId(initialUiSnapshot?.v2TimezoneSelection)) ??
      DEFAULT_CHART_SETTINGS.timezone,
    tradingShowBuySellButtons: initialTradingShowBuySellButtons,
  },
  isMarketProfileActive: initialUiSnapshot?.isMarketProfileActive ?? false,
  marketProfileSettings: {
    ...DEFAULT_MARKET_PROFILE_SETTINGS,
    ...(initialUiSnapshot?.marketProfileSettings ?? {}),
  },
  isMarketProfileSettingsOpen: false,
  vdtProfileSettings: sanitizeVdtTripleProfileSettings(initialUiSnapshot?.vdtProfileSettings),
  isVdtProfileSettingsOpen: false,
  liquidityRadarSettings: sanitizeLiquidityRadarSettings(initialUiSnapshot?.liquidityRadarSettings),
  isLiquidityRadarSettingsOpen: false,
  fiftyTwoWeekSettings: sanitizeFiftyTwoWeekHighLowSettings(initialUiSnapshot?.fiftyTwoWeekSettings),
  isFiftyTwoWeekSettingsOpen: false,
  cprPivotsSettings: sanitizeCprPivotsSettings(initialUiSnapshot?.cprPivotsSettings),
  prevHighLowSettings: sanitizePrevHighLowSettings(initialUiSnapshot?.prevHighLowSettings),
  orbSettings: sanitizeOrbSettings(initialUiSnapshot?.orbSettings),
  tier1LevelsSettingsTarget: null,
  bosChochSettings: sanitizeBosChochSettings(initialUiSnapshot?.bosChochSettings),
  fvgSettings: sanitizeFvgSettings(initialUiSnapshot?.fvgSettings),
  obEqhlSettings: sanitizeObEqhlSettings(initialUiSnapshot?.obEqhlSettings),
  autoSrSettings: sanitizeAutoSrSettings(initialUiSnapshot?.autoSrSettings),
  tier2SmcSettingsTarget: null,
  autoFibSettings: sanitizeAutoFibSettings(initialUiSnapshot?.autoFibSettings),
  candlePatternsSettings: sanitizeCandlePatternsSettings(initialUiSnapshot?.candlePatternsSettings),
  linRegChannelSettings: sanitizeLinRegChannelSettings(initialUiSnapshot?.linRegChannelSettings),
  zigZagSettings: sanitizeZigZagSettings(initialUiSnapshot?.zigZagSettings),
  tier4OverlaySettingsTarget: null,
  footprintSettings: sanitizeFootprintSettings(
    (initialUiSnapshot?.footprintSettings ?? null) as Partial<Record<keyof FootprintDisplaySettings, unknown>>,
    DEFAULT_FOOTPRINT_SETTINGS,
  ),
  volumeProfileSettings: normalizeVolumeProfilePocColor(
    initialUiSnapshot?.volumeProfileSettings,
    DEFAULT_VOLUME_PROFILE_SETTINGS,
  ),
  frvpSettings: normalizeVolumeProfilePocColor(
    initialUiSnapshot?.frvpSettings,
    DEFAULT_FRVP_SETTINGS,
  ),
  svpSettings: normalizeVolumeProfilePocColor(
    initialUiSnapshot?.svpSettings,
    DEFAULT_SVP_SETTINGS,
  ),
  pvpSettings: normalizeVolumeProfilePocColor(
    initialUiSnapshot?.pvpSettings,
    DEFAULT_PVP_SETTINGS,
  ),
  avpSettings: normalizeVolumeProfilePocColor(
    initialUiSnapshot?.avpSettings,
    DEFAULT_AVP_SETTINGS,
  ),
  volumeBubbleSettings: sanitizeVolumeBubbleSettings(initialUiSnapshot?.volumeBubbleSettings),
  isVolumeBubbleSettingsModalOpen: false,
  adpSettings: { ...DEFAULT_ADP_SETTINGS, ...(initialUiSnapshot?.adpSettings ?? {}) },
  frdpSettings: { ...DEFAULT_FRDP_SETTINGS, ...(initialUiSnapshot?.frdpSettings ?? {}) },
  vdpSettings: { ...DEFAULT_VDP_SETTINGS, ...(initialUiSnapshot?.vdpSettings ?? {}) },
  isFRVPSettingsModalOpen: false,
  frvpSettingsModalTarget: 'frvp',
  isDeltaProfileSettingsModalOpen: false,
  deltaProfileSettingsModalTarget: 'adp',
  selectedDeltaProfileDrawingId: null,
  chartTemplates: [],
  indicatorTemplates: sanitizeIndicatorTemplates(loadStoredIndicatorTemplates(null)),
  indicatorTemplatesUpdatedAtMs: 0,
  indicatorTemplateDeletedIds: {},
  chartOverlaysUpdatedAtMs: 0,
  activeIndicatorTemplateId: null,
  isSettingsModalOpen: false,
  isZenMode: initialUiSnapshot?.isZenMode ?? false,
  isCommandPaletteOpen: false,
  isIndicatorsModalOpen: false,
  isOptionChainOpen: false,
  optionChainUnderlying: initialUiSnapshot?.optionChainUnderlying || 'BTC',
  optionChainExpiry: initialUiSnapshot?.optionChainExpiry || '',
  optionChainProvider: normalizeStoredOptionProvider(initialUiSnapshot?.optionChainProvider),
  isExnessSettingsModalOpen: false,
  isFyersSettingsModalOpen: false,
  isUpdateModalOpen: false,
  updaterState: null,
  dismissedUpdateVersion: null,
  isAboutModalOpen: false,
  isUserManualModalOpen: false,
  isPythonStudioOpen: false,
  pythonStudioInitialMode: 'indicator',
  pythonStudioDraft: null,
  customScripts: loadStoredCustomScripts(),
  customScriptPanelWidth: 500,
  isAiAssistantOpen: false,
  aiAssistantPanelWidth: 440,
  activePythonOverlays: [],
  activePythonMarkers: [],
  providerConfigVersion: 0,
  settingsModalSection: null,
  isSymbolSearchModalOpen: false,
  isHeaderSearchOpen: false,
  headerSearchTargetWatchlistId: null,
  headerSearchInitialQuery: '',
  streamState: 'DISCONNECTED',
  streamChannel: null,
  streamError: null,
  liveUpdatesCount: 0,
  latestLiveCandle: null,
  tickerSnapshots: {},
  v2TimezoneSelection:
    initialUiSnapshot?.chartTimezone &&
    VALID_CHART_TIMEZONES.has(initialUiSnapshot.chartTimezone)
      ? toV2TimezoneSelection(initialUiSnapshot.chartTimezone)
      : initialUiSnapshot?.v2TimezoneSelection ?? { mode: 'UTC', label: 'UTC' },
  oneClickRequireConfirmation: initialUiSnapshot?.oneClickRequireConfirmation ?? false,
  workspaceLayout: {
    ...initialWorkspaceLayout,
    multiChartLayout: initialMultiChartLayout,
    paperBuySellWidgetOpen: initialPaperBuySellWidgetOpen,
  },
  multiChartLayout: initialMultiChartLayout,

  // Bar / Tick Replay Initial State
  isReplayActive: false,
  isReplaySelecting: false,
  replayCutIndex: 0,
  replaySpeedMs: 1000,
  isReplayPlaying: false,
  replayFullCandles: [],
  replayGranularity: 'bar',
  replayTicksPerBar: 12,
  replayTickIndex: 0,
  replayCurrentTicks: [],
  replaySubBarTimeframe: null,
  replaySubBarCandles: [],
  replaySubBarLoading: false,
  replaySubBarSource: null,
  multiChartSync: (() => {
    try {
      const raw = typeof window !== 'undefined' ? window.localStorage.getItem('insiderview_multichart_sync_v1') : null;
      if (raw) {
        return { ...DEFAULT_MULTI_CHART_SYNC, ...(JSON.parse(raw) as Partial<MultiChartSyncConfig>) };
      }
    } catch {
      // Ignore corrupt localStorage
    }
    return { ...DEFAULT_MULTI_CHART_SYNC };
  })(),
  windowLinkGroup: (() => {
    try {
      if (typeof window !== 'undefined') {
        const q = new URLSearchParams(window.location.search).get('linkGroup');
        if (q === 'NONE' || q === 'RED' || q === 'BLUE' || q === 'GREEN' || q === 'AMBER') {
          return q as WindowLinkGroup;
        }
      }
    } catch {
      // Ignore URL parse errors
    }
    return 'BLUE' as WindowLinkGroup;
  })(),
  hotkeysEnabled: (() => {
    try {
      const raw = typeof window !== 'undefined' ? window.localStorage.getItem('insiderview_hotkeys_enabled_v1') : null;
      return raw === 'false' ? false : true;
    } catch {
      return true;
    }
  })(),
  hotkeyBindings: (() => {
    try {
      const raw = typeof window !== 'undefined' ? window.localStorage.getItem('insiderview_hotkeys_v1') : null;
      return raw ? sanitizeHotkeyBindings(JSON.parse(raw)) : { ...DEFAULT_HOTKEY_BINDINGS };
    } catch {
      return { ...DEFAULT_HOTKEY_BINDINGS };
    }
  })(),
  isHotkeyModalOpen: false,

  // Paper Trading Initial State
  activePaperAccountId: (() => loadInitialPaperTrading().activePaperAccountId)(),
  paperAccountsById: (() => loadInitialPaperTrading().paperAccountsById)(),
  paperAccountsUpdatedAtMs: (() => loadInitialPaperTrading().paperAccountsUpdatedAtMs)(),
  paperAccount: (() => loadInitialPaperTrading().account)(),
  paperPositions: (() => loadInitialPaperTrading().positions)(),
  paperOrders: (() => loadInitialPaperTrading().orders)(),
  paperTradeHistory: (() => loadInitialPaperTrading().history)(),
  paperOrderNotice: null,
  isPaperBuySellWidgetOpen: initialPaperBuySellWidgetOpen,
  isHistoricalTradeLevelsVisible: initialHistoricalTradeLevelsVisible,
  paperDefaultQty: initialUiSnapshot?.paperDefaultQty ?? 0.1,
  isPaperBottomPanelOpen:
    initialUiSnapshot?.bottomTradingMode === 'strategy_tester'
      ? false
      : (initialUiSnapshot?.isPaperBottomPanelOpen ?? false),
  bottomTradingMode:
    initialUiSnapshot?.bottomTradingMode === 'strategy_tester'
      ? 'paper'
      : (initialUiSnapshot?.bottomTradingMode ?? 'paper'),
  paperBottomPanelHeight: initialUiSnapshot?.paperBottomPanelHeight ?? 250,
  activeStrategyTester: null,
  strategyTesterSubTab: 'overview',
  smartDomAtmConfig: (() => {
    try {
      const raw = typeof window !== 'undefined' ? window.localStorage.getItem('insiderview_smartdom_atm_v1') : null;
      return raw ? sanitizeAtmConfig(JSON.parse(raw)) : { ...DEFAULT_ATM_CONFIG };
    } catch {
      return { ...DEFAULT_ATM_CONFIG };
    }
  })(),
  riskManagerConfig: (() => {
    try {
      const raw = typeof window !== 'undefined' ? window.localStorage.getItem('insiderview_risk_mgr_cfg_v1') : null;
      return raw ? sanitizeRiskManagerConfig(JSON.parse(raw)) : { ...DEFAULT_RISK_MANAGER_CONFIG };
    } catch {
      return { ...DEFAULT_RISK_MANAGER_CONFIG };
    }
  })(),
  riskManagerState: (() => {
    const today = getUtcTradingDayKey();
    try {
      const raw = typeof window !== 'undefined' ? window.localStorage.getItem('insiderview_risk_mgr_state_v1') : null;
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<RiskManagerState>;
        if (parsed.tradingDayUtc === today) {
          return {
            ...createInitialRiskManagerState(),
            ...parsed,
            tradingDayUtc: today,
          };
        }
      }
    } catch {
      // Ignore corrupt localStorage state
    }
    return createInitialRiskManagerState();
  })(),
  orderflowMarkersSettings: (() => {
    try {
      const raw = typeof window !== 'undefined' ? window.localStorage.getItem('insiderview_orderflow_markers_v1') : null;
      if (raw) {
        return sanitizeOrderflowMarkersSettings(JSON.parse(raw) as Partial<OrderflowMarkersSettings>);
      }
    } catch {
      // Ignore corrupt localStorage state
    }
    return { ...DEFAULT_ORDERFLOW_MARKERS_SETTINGS };
  })(),
  chartIcebergMarkers: [],
  chartSweepMarkers: [],
  depthHeatmapEnabled: false,
  isOrderflowMarkersSettingsModalOpen: false,
  compareOverlayConfig: (() => {
    try {
      const raw = typeof window !== 'undefined' ? window.localStorage.getItem('insiderview_compare_overlay_v1') : null;
      if (raw) {
        return { ...DEFAULT_COMPARE_OVERLAY_CONFIG, ...(JSON.parse(raw) as Partial<CompareOverlayConfig>) };
      }
    } catch {
      // Ignore corrupt localStorage
    }
    return { ...DEFAULT_COMPARE_OVERLAY_CONFIG };
  })(),
  isCompareModalOpen: false,
  telegramAlertConfig: (() => {
    try {
      const raw = typeof window !== 'undefined' ? window.localStorage.getItem('insiderview_telegram_alerts_v1') : null;
      if (raw) {
        return { ...DEFAULT_TELEGRAM_ALERT_CONFIG, ...(JSON.parse(raw) as Partial<TelegramAlertConfig>) };
      }
    } catch {
      // Ignore corrupt localStorage
    }
    return { ...DEFAULT_TELEGRAM_ALERT_CONFIG };
  })(),
  connectedTradingAccount: (() => {
    try {
      const raw =
        typeof window !== 'undefined'
          ? window.localStorage.getItem('insiderview_connected_trading_account_v1')
          : null;
      if (raw === 'NONE' || raw === 'PAPER' || raw === 'FYERS' || raw === 'EXNESS' || raw === 'COINDCX') {
        return raw;
      }
      return 'PAPER' as ConnectedTradingAccount;
    } catch {
      return 'PAPER' as ConnectedTradingAccount;
    }
  })(),
  isLiveChartOrderArmed: false,
  paperBrokerProfile: (() => {
    try {
      const raw =
        typeof window !== 'undefined'
          ? window.localStorage.getItem('insiderview_paper_broker_profile_v1')
          : null;
      if (raw === 'AUTO' || raw === 'FYERS' || raw === 'COINDCX' || raw === 'EXNESS') {
        return raw;
      }
      return 'AUTO' as PaperBrokerProfile;
    } catch {
      return 'AUTO' as PaperBrokerProfile;
    }
  })(),
  tradingBrokerLoginModalBroker: null,
  unifiedBrokerModalId: null,
  tradingBrokerVaultVersion: 0,
  liveOrders: (() => {
    try {
      const raw = typeof window !== 'undefined' ? window.localStorage.getItem('insiderview_live_orders_v1') : null;
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as LiveOrderRecord[]).slice(0, 300) : [];
    } catch {
      return [];
    }
  })(),
  journalEntries: (() => {
    try {
      const raw = typeof window !== 'undefined' ? window.localStorage.getItem('insiderview_trading_journal_v1') : null;
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as JournalTradeEntry[]).slice(0, 2000) : [];
    } catch {
      return [];
    }
  })(),
  journalAutoLog: (() => {
    try {
      const raw = typeof window !== 'undefined' ? window.localStorage.getItem('insiderview_journal_autolog_v1') : null;
      return raw === 'false' ? false : true;
    } catch {
      return true;
    }
  })(),
  isVisualOrderActive: false,
  draftVisualOrder: null,
  activeWorkspace:
    initialActiveTab?.tabType === 'scanner'
      ? 'scanner'
      : initialActiveTab?.tabType === 'option-chain'
        ? 'options'
        : initialActiveTab?.tabType === 'journal'
          ? 'journal'
          : initialActiveTab?.tabType === 'calendar'
            ? 'calendar'
            : initialActiveTab?.tabType === 'cot'
              ? 'cot'
              : initialUiSnapshot?.activeWorkspace ?? 'chart',
  scanners: [],
  scannerStatuses: {},
  selectedScannerId: null,
  scannerConfigToEdit: null,
  inspectedAlertEvent: null,

  ...createChartSessionAuthSlice(set, get),
  ...createLiveBrokerAndJournalSlice(set, get),
  ...createPaperTradingSlice(set),
  ...createAlertsWatchlistScannerSlice(set, get),
  ...createDrawingsAndIndicatorsSlice(set),
  };
});

if (typeof window !== 'undefined') {
  (window as unknown as { __APP_STORE__?: typeof useAppStore }).__APP_STORE__ = useAppStore;
}
