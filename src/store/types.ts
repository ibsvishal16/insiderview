import type {
  AtmPresetId,
  AtmStrategyConfig,
  RiskManagerConfig,
  RiskManagerState,
} from '../utils/smartDomAtm';
import type { PaperAccountId } from '../services/trading/DualPaperAccounts';
import type { UnifiedBrokerId } from '../services/trading/brokerCatalog';
import type { TimezoneDisplaySelection } from '../types/market';
import type { ScannerConfig, ScannerRuntimeStatus, UnifiedAlertEvent } from '../types/scanner';
import {
  type ActiveStrategyTesterSession,
  type AppThemeId,
  type AppUpdaterState,
  type AuthSessionResponse,
  type BackendConnectionState,
  type BackendStatus,
  type BottomTradingMode,
  type CandleCoverageMetadata,
  type CanonicalCandle,
  type CategoryFilter,
  type ChartSettings,
  type ChartSettingsTemplate,
  type IndicatorTemplate,
  type ChartTabItem,
  type ChartType,
  type ChartVisiblePriceRange,
  type ConnectedTradingAccount,
  type CrosshairLegendData,
  type JournalTradeEntry,
  type LiveBrokerId,
  type LiveOrderRecord,
  type PaperBrokerProfile,
  type DataGap,
  type DraftVisualOrder,
  type ExchangeFilter,
  type FootprintDisplaySettings,
  type IndicatorConfig,
  type InstitutionalVolumeBubbleSettings,
  type IndicatorTypeId,
  type Instrument,
  type InstrumentTickerSnapshot,
  type OptionChainSnapshot,
  type OptionPositionMeta,
  type PriceAlertItem,
  type RightDockTab,
  type ScannerDeliveryPrefs,
  type ScannerEventCalendarPrefs,
  type ScannerFiiDiiPrefs,
  type ScannerFoBanPrefs,
  type ScannerFoBuildupPrefs,
  type ScannerNseMoversPrefs,
  type ScannerOptionWallsPrefs,
  type ScannerOrderflowPrefs,
  type ScannerSectorRotationPrefs,
  type ScannerStrategyPayoffPrefs,
  type ScannerStrikePickerPrefs,
  type ScannerToolId,
  type ScannerWorkspacePrefs,
  type PaperAccount,
  type PaperOrder,
  type PaperOrderActionResult,
  type PaperOrderNotice,
  type PaperOrderSide,
  type PaperOrderType,
  type PaperPosition,
  type PaperTradeRecord,
  type PythonScriptDefinition,
  type PythonScriptMarker,
  type PythonScriptPlotSeries,
  type StreamConnectionState,
  type Timeframe,
  type UserProfile,
  type UserWatchlistCollection,
  type VolumeProfileSettings,
  type WatchlistViewPrefs,
  type WorkspaceLayoutSettings,
  type MultiChartLayoutMode,
  DeltaProfileSettings,
  MarketProfileSettings,
  VdtTripleProfileSettings,
  type LiquidityRadarSettings,
  type FiftyTwoWeekHighLowSettings,
  type CprPivotsSettings,
  type PrevHighLowSettings,
  type OrbSettings,
  type BosChochSettings,
  type FvgSettings,
  type ObEqhlSettings,
  type AutoSrSettings,
  type Tier2SmcTarget,
  type AutoFibSettings,
  type CandlePatternsSettings,
  type LinRegChannelSettings,
  type ZigZagSettings,
  type Tier4OverlayTarget,
  type OrderflowMarkersSettings,
  type CompareOverlayConfig,
  type TelegramAlertConfig,
  type AlertSourceKind,
  type AlertTrendlineAnchor,
  type ChartIcebergMarker,
  type ChartSweepMarker,
} from '../types/market';
import type {
  ReplayGranularity,
  ReplayMicroTick,
  ReplaySubBarSource,
} from '../utils/tickReplayEngine';
import type { HotkeyActionId, HotkeyBindingMap } from '../utils/hotkeyManager';
import type { WindowLinkGroup } from '../utils/multiWindowLinkBus';
import type { PriceCoordinateSnapshot } from '../chart-engine/price-coordinate-contract';
import type {
  ChartDrawingObject,
  ChartPoint,
  DrawingStyleSettings,
  DrawingToolTemplate,
  DrawingToolType,
} from '../chart-engine/drawing-tools';

export interface MultiChartSyncConfig {
  crosshair: boolean;
  symbol: boolean;
  timeframe: boolean;
}

export const DEFAULT_MULTI_CHART_SYNC: MultiChartSyncConfig = {
  crosshair: true,
  symbol: false,
  timeframe: false,
};

export interface UiSessionSnapshot {
  activeWorkspace?: 'chart' | 'options' | 'scanner' | 'journal' | 'calendar' | 'cot';
  appTheme?: AppThemeId;
  multiChartLayout?: MultiChartLayoutMode;
  workspaceLayout?: WorkspaceLayoutSettings;
  rightDockTab?: RightDockTab;
  favoriteTimeframes?: Timeframe[];
  customTimeframes?: string[];
  showFavoriteBar?: boolean;
  isCandleVisible?: boolean;
  drawModeLocked?: boolean;
  isZenMode?: boolean;
  magnetEnabled?: boolean;
  drawingsLocked?: boolean;
  drawingsHidden?: boolean;
  isMarketProfileActive?: boolean;
  marketProfileSettings?: MarketProfileSettings;
  vdtProfileSettings?: VdtTripleProfileSettings;
  liquidityRadarSettings?: LiquidityRadarSettings;
  fiftyTwoWeekSettings?: FiftyTwoWeekHighLowSettings;
  cprPivotsSettings?: CprPivotsSettings;
  prevHighLowSettings?: PrevHighLowSettings;
  orbSettings?: OrbSettings;
  bosChochSettings?: BosChochSettings;
  fvgSettings?: FvgSettings;
  obEqhlSettings?: ObEqhlSettings;
  autoSrSettings?: AutoSrSettings;
  autoFibSettings?: AutoFibSettings;
  candlePatternsSettings?: CandlePatternsSettings;
  linRegChannelSettings?: LinRegChannelSettings;
  zigZagSettings?: ZigZagSettings;
  footprintSettings?: FootprintDisplaySettings;
  volumeProfileSettings?: VolumeProfileSettings;
  frvpSettings?: VolumeProfileSettings;
  svpSettings?: VolumeProfileSettings;
  pvpSettings?: VolumeProfileSettings;
  avpSettings?: VolumeProfileSettings;
  volumeBubbleSettings?: InstitutionalVolumeBubbleSettings;
  adpSettings?: DeltaProfileSettings;
  frdpSettings?: DeltaProfileSettings;
  vdpSettings?: DeltaProfileSettings;
  isPaperBottomPanelOpen?: boolean;
  bottomTradingMode?: BottomTradingMode;
  paperBottomPanelHeight?: number;
  paperDefaultQty?: number;
  optionChainUnderlying?: string;
  optionChainExpiry?: string;
  optionChainProvider?: string;
  oneClickRequireConfirmation?: boolean;
  v2TimezoneSelection?: TimezoneDisplaySelection;
  chartTimezone?: ChartSettings['timezone'];
  savedLogicalRanges?: Record<string, { from: number; to: number }>;
  chartVisibleLogicalRange?: { from: number; to: number } | null;
}


export interface AlertEvalBaseline {
  lastEvaluatedPrice?: number;
  lastEvaluatedTargetPrice?: number;
  lastEvaluatedBarMs?: number;
  lastEvaluatedIndicatorValue?: number;
  lastTriggeredAtMs?: number;
  lastTriggeredBarMs?: number;
}

export interface UserScopedBoolPref {
  userId: string | null;
  value: boolean;
}


export interface AppState {
  // User authentication state
  authState: 'CHECKING' | 'UNAUTHENTICATED' | 'AUTHENTICATED';
  currentUser: UserProfile | null;
  authRememberMe: boolean;
  authSessionExpiresAt: string | null;
  legacyImportAvailable: boolean;
  cloudSyncActive: boolean;

  // Backend connection state
  connectionState: BackendConnectionState;
  backendStatus: BackendStatus | null;

  // Personal workspace & Watchlist preferences
  appTheme: AppThemeId;
  watchlists: UserWatchlistCollection[];
  activeWatchlistId: string;
  watchlistViewPrefs: WatchlistViewPrefs;
  selectedExchange: ExchangeFilter;
  rightDockTab: RightDockTab;
  favoriteTimeframes: Timeframe[];
  favoriteTimeframesUpdatedAtMs: number;
  customTimeframes: string[];
  customTimeframesUpdatedAtMs: number;
  favoriteChartTypes: ChartType[];
  favoriteDrawingTools: string[];
  showFavoriteBar: boolean;
  activeDrawingTool: string;
  drawModeLocked: boolean;
  activeSticker: string | null;
  chartZoomTrigger: { direction: 'in' | 'out'; timestamp: number } | null;
  magnetEnabled: boolean;
  magnetMode: 'off' | 'weak' | 'strong';
  drawingsLocked: boolean;
  drawingsHidden: boolean;
  drawings: ChartDrawingObject[];
  drawingsHistory: ChartDrawingObject[][];
  drawingsFuture: ChartDrawingObject[][];
  drawingsHistoryBySymbol: Record<string, ChartDrawingObject[][]>;
  drawingsFutureBySymbol: Record<string, ChartDrawingObject[][]>;
  drawingToolDefaults: Partial<Record<DrawingToolType, Partial<DrawingStyleSettings>>>;
  drawingTemplates: DrawingToolTemplate[];
  selectedDrawingId: string | null;
  editingDrawingId: string | null;
  indicators: IndicatorConfig[];
  selectedIndicatorId: string | null;
  selectedVolumeProfileId: 'vrvp' | 'svp' | 'pvp' | 'avp' | null;
  favoriteIndicators: string[];
  isIndicatorSettingsModalOpen: boolean;
  editingIndicatorId: string | null;

  // Instrument registry & Watchlist state
  instruments: Instrument[];
  selectedInstrumentId: string;
  selectedSymbol: string;
  categoryFilter: CategoryFilter;
  searchQuery: string;
  isRefreshingCatalog: boolean;

  // Chart Engine & Toolbar workspace state
  activeTimeframe: Timeframe;
  activeChartType: ChartType;
  isCandleVisible: boolean;
  candles: CanonicalCandle[];
  dataGaps: DataGap[];
  candleCoverage: CandleCoverageMetadata | null;
  candleLoadError: string | null;
  isLoadingCandles: boolean;
  crosshairData: CrosshairLegendData | null;
  chartVisiblePriceRange: ChartVisiblePriceRange | null;
  chartVisibleLogicalRange: { from: number; to: number } | null;
  savedLogicalRanges: Record<string, { from: number; to: number }>;
  chartPriceCoordinateSnapshot: PriceCoordinateSnapshot | null;
  chartSettings: ChartSettings;
  isMarketProfileActive: boolean;
  marketProfileSettings: MarketProfileSettings;
  isMarketProfileSettingsOpen: boolean;
  updateMarketProfileSettings: (partial: Partial<MarketProfileSettings>) => void;
  resetMarketProfileSettings: () => void;
  toggleMarketProfile: () => void;
  openMarketProfileSettingsModal: () => void;
  closeMarketProfileSettingsModal: () => void;
  vdtProfileSettings: VdtTripleProfileSettings;
  isVdtProfileSettingsOpen: boolean;
  updateVdtProfileSettings: (partial: Partial<VdtTripleProfileSettings>) => void;
  resetVdtProfileSettings: () => void;
  toggleVdtProfile: () => void;
  openVdtProfileSettingsModal: () => void;
  closeVdtProfileSettingsModal: () => void;
  liquidityRadarSettings: LiquidityRadarSettings;
  isLiquidityRadarSettingsOpen: boolean;
  updateLiquidityRadarSettings: (partial: Partial<LiquidityRadarSettings>) => void;
  resetLiquidityRadarSettings: () => void;
  toggleLiquidityRadar: () => void;
  openLiquidityRadarSettingsModal: () => void;
  closeLiquidityRadarSettingsModal: () => void;
  fiftyTwoWeekSettings: FiftyTwoWeekHighLowSettings;
  isFiftyTwoWeekSettingsOpen: boolean;
  updateFiftyTwoWeekSettings: (partial: Partial<FiftyTwoWeekHighLowSettings>) => void;
  resetFiftyTwoWeekSettings: () => void;
  toggleFiftyTwoWeek: () => void;
  openFiftyTwoWeekSettingsModal: () => void;
  closeFiftyTwoWeekSettingsModal: () => void;
  cprPivotsSettings: CprPivotsSettings;
  prevHighLowSettings: PrevHighLowSettings;
  orbSettings: OrbSettings;
  tier1LevelsSettingsTarget: 'cpr' | 'prev_hlc' | 'orb' | null;
  updateCprPivotsSettings: (partial: Partial<CprPivotsSettings>) => void;
  resetCprPivotsSettings: () => void;
  toggleCprPivots: () => void;
  updatePrevHighLowSettings: (partial: Partial<PrevHighLowSettings>) => void;
  resetPrevHighLowSettings: () => void;
  togglePrevHighLow: () => void;
  updateOrbSettings: (partial: Partial<OrbSettings>) => void;
  resetOrbSettings: () => void;
  toggleOrb: () => void;
  openTier1LevelsSettingsModal: (target: 'cpr' | 'prev_hlc' | 'orb') => void;
  closeTier1LevelsSettingsModal: () => void;
  bosChochSettings: BosChochSettings;
  fvgSettings: FvgSettings;
  obEqhlSettings: ObEqhlSettings;
  autoSrSettings: AutoSrSettings;
  tier2SmcSettingsTarget: Tier2SmcTarget | null;
  updateBosChochSettings: (partial: Partial<BosChochSettings>) => void;
  resetBosChochSettings: () => void;
  toggleBosChoch: () => void;
  updateFvgSettings: (partial: Partial<FvgSettings>) => void;
  resetFvgSettings: () => void;
  toggleFvg: () => void;
  updateObEqhlSettings: (partial: Partial<ObEqhlSettings>) => void;
  resetObEqhlSettings: () => void;
  toggleObEqhl: () => void;
  updateAutoSrSettings: (partial: Partial<AutoSrSettings>) => void;
  resetAutoSrSettings: () => void;
  toggleAutoSr: () => void;
  openTier2SmcSettingsModal: (target: Tier2SmcTarget) => void;
  closeTier2SmcSettingsModal: () => void;
  autoFibSettings: AutoFibSettings;
  candlePatternsSettings: CandlePatternsSettings;
  linRegChannelSettings: LinRegChannelSettings;
  zigZagSettings: ZigZagSettings;
  tier4OverlaySettingsTarget: Tier4OverlayTarget | null;
  updateAutoFibSettings: (partial: Partial<AutoFibSettings>) => void;
  resetAutoFibSettings: () => void;
  toggleAutoFib: () => void;
  updateCandlePatternsSettings: (partial: Partial<CandlePatternsSettings>) => void;
  resetCandlePatternsSettings: () => void;
  toggleCandlePatterns: () => void;
  updateLinRegChannelSettings: (partial: Partial<LinRegChannelSettings>) => void;
  resetLinRegChannelSettings: () => void;
  toggleLinRegChannel: () => void;
  updateZigZagSettings: (partial: Partial<ZigZagSettings>) => void;
  resetZigZagSettings: () => void;
  toggleZigZag: () => void;
  openTier4OverlaySettingsModal: (target: Tier4OverlayTarget) => void;
  closeTier4OverlaySettingsModal: () => void;
  footprintSettings: FootprintDisplaySettings;
  volumeProfileSettings: VolumeProfileSettings;
  frvpSettings: VolumeProfileSettings;
  svpSettings: VolumeProfileSettings;
  pvpSettings: VolumeProfileSettings;
  avpSettings: VolumeProfileSettings;
  volumeBubbleSettings: InstitutionalVolumeBubbleSettings;
  isVolumeBubbleSettingsModalOpen: boolean;
  adpSettings: DeltaProfileSettings;
  frdpSettings: DeltaProfileSettings;
  vdpSettings: DeltaProfileSettings;
  isDeltaProfileSettingsModalOpen: boolean;
  deltaProfileSettingsModalTarget: 'vdp' | 'adp' | 'frdp';
  selectedDeltaProfileDrawingId: string | null;
  isFRVPSettingsModalOpen: boolean;
  frvpSettingsModalTarget: 'vrvp' | 'frvp' | 'svp' | 'pvp' | 'avp';
  chartTemplates: ChartSettingsTemplate[];
  indicatorTemplates: IndicatorTemplate[];
  indicatorTemplatesUpdatedAtMs: number;
  indicatorTemplateDeletedIds: Record<string, number>;
  chartOverlaysUpdatedAtMs: number;
  activeIndicatorTemplateId: string | null;
  isSettingsModalOpen: boolean;
  isZenMode: boolean;
  setZenMode: (open: boolean) => void;
  toggleZenMode: () => void;
  isCommandPaletteOpen: boolean;
  setCommandPaletteOpen: (open: boolean) => void;
  toggleCommandPalette: () => void;
  isIndicatorsModalOpen: boolean;
  setIndicatorsModalOpen: (open: boolean) => void;
  isOptionChainOpen: boolean;
  openOptionChain: (underlying?: string, provider?: string) => void;
  closeOptionChain: () => void;
  optionChainUnderlying: string;
  setOptionChainUnderlying: (underlying: string) => void;
  optionChainExpiry: string;
  setOptionChainExpiry: (expiry: string) => void;
  optionChainProvider: string;
  setOptionChainProvider: (provider: string) => void;
  isExnessSettingsModalOpen: boolean;
  isFyersSettingsModalOpen: boolean;
  setFyersSettingsModalOpen: (open: boolean) => void;
  isUpdateModalOpen: boolean;
  setUpdateModalOpen: (open: boolean) => void;
  updaterState: AppUpdaterState | null;
  setUpdaterState: (state: AppUpdaterState | null) => void;
  dismissedUpdateVersion: string | null;
  dismissUpdateBanner: (version: string) => void;
  isAboutModalOpen: boolean;
  setAboutModalOpen: (open: boolean) => void;
  isUserManualModalOpen: boolean;
  setUserManualModalOpen: (open: boolean) => void;
  isPythonStudioOpen: boolean;
  pythonStudioInitialMode: 'indicator' | 'backtest';
  setPythonStudioOpen: (open: boolean, mode?: 'indicator' | 'backtest') => void;
  pythonStudioDraft: { id?: string; code: string; mode: 'indicator' | 'backtest'; name?: string; nonce: number } | null;
  openPythonStudioWithDraft: (draft: { id?: string; code: string; mode: 'indicator' | 'backtest'; name?: string }) => void;
  customScripts: PythonScriptDefinition[];
  customScriptPanelWidth: number;
  setCustomScriptPanelWidth: (width: number) => void;
  upsertCustomScript: (
    script: Omit<PythonScriptDefinition, 'id'> & { id?: string },
  ) => PythonScriptDefinition;
  removeCustomScript: (id: string) => void;
  isAiAssistantOpen: boolean;
  aiAssistantPanelWidth: number;
  setAiAssistantOpen: (open: boolean) => void;
  setAiAssistantPanelWidth: (width: number) => void;
  activePythonOverlays: Array<{
    scriptId: string;
    scriptName: string;
    plots: PythonScriptPlotSeries[];
    markers?: PythonScriptMarker[];
    revision?: number;
  }>;
  activePythonMarkers: PythonScriptMarker[];
  setActivePythonOverlay: (
    scriptId: string,
    scriptName: string,
    plots: PythonScriptPlotSeries[],
    markers?: PythonScriptMarker[],
  ) => void;
  removeActivePythonOverlay: (scriptId: string) => void;
  clearActivePythonOverlays: () => void;
  providerConfigVersion: number;
  bumpProviderConfigVersion: () => void;
  settingsModalSection: string | null;
  isSymbolSearchModalOpen: boolean;
  isHeaderSearchOpen: boolean;
  headerSearchTargetWatchlistId: string | null;
  headerSearchInitialQuery: string;

  // Multi-Tab Chart Workspace State
  chartTabs: ChartTabItem[];
  activeTabId: string;

  // Historical Bar / Tick Replay State & Actions
  isReplayActive: boolean;
  isReplaySelecting: boolean;
  replayCutIndex: number;
  replaySpeedMs: number;
  isReplayPlaying: boolean;
  replayFullCandles: CanonicalCandle[];
  replayGranularity: ReplayGranularity;
  replayTicksPerBar: number;
  replayTickIndex: number;
  replayCurrentTicks: ReplayMicroTick[];
  replaySubBarTimeframe: Timeframe | null;
  replaySubBarCandles: CanonicalCandle[];
  replaySubBarLoading: boolean;
  replaySubBarSource: ReplaySubBarSource | null;

  startReplaySelect: () => void;
  cancelReplaySelect: () => void;
  setReplayCutIndex: (index: number) => void;
  stepReplayForward: () => void;
  stepReplayBackward: () => void;
  toggleReplayPlay: () => void;
  setReplaySpeed: (ms: number) => void;
  setReplayGranularity: (mode: ReplayGranularity) => void;
  setReplayTicksPerBar: (ticksPerBar: number) => void;
  setReplaySubBarData: (payload: {
    timeframe: Timeframe | null;
    candles: CanonicalCandle[];
    loading?: boolean;
  }) => void;
  setReplaySubBarLoading: (loading: boolean) => void;
  exitReplay: () => void;

  // Paper Trading State & Actions (Dual Isolated Accounts: NSE F&O INR vs Exness/Global USD)
  activePaperAccountId: PaperAccountId;
  paperAccountsById: Record<PaperAccountId, PaperAccount>;
  paperAccountsUpdatedAtMs: number;
  paperAccount: PaperAccount;
  paperPositions: PaperPosition[];
  paperOrders: PaperOrder[];
  paperTradeHistory: PaperTradeRecord[];
  isPaperBuySellWidgetOpen: boolean;
  isHistoricalTradeLevelsVisible: boolean;
  paperDefaultQty: number;
  isPaperBottomPanelOpen: boolean;
  bottomTradingMode: BottomTradingMode;
  paperBottomPanelHeight: number;
  activeStrategyTester: ActiveStrategyTesterSession | null;
  strategyTesterSubTab: 'overview' | 'trades';
  openStrategyTesterWithResult: (session: ActiveStrategyTesterSession, tab?: 'overview' | 'trades') => void;
  setStrategyTesterSubTab: (tab: 'overview' | 'trades') => void;
  clearStrategyTester: () => void;

  // Live Broker Desk, TradingView-Style Connected Account & Trading Journal State
  connectedTradingAccount: ConnectedTradingAccount;
  paperBrokerProfile: PaperBrokerProfile;
  isLiveChartOrderArmed: boolean;
  tradingBrokerLoginModalBroker: LiveBrokerId | null;
  unifiedBrokerModalId: UnifiedBrokerId | null;
  tradingBrokerVaultVersion: number;
  liveOrders: LiveOrderRecord[];
  journalEntries: JournalTradeEntry[];

  togglePaperBottomPanel: () => void;
  setPaperBottomPanelOpen: (open: boolean) => void;
  setBottomTradingMode: (mode: BottomTradingMode) => void;
  openBottomTradingMode: (mode: BottomTradingMode) => void;
  setPaperBrokerProfile: (profile: PaperBrokerProfile) => void;
  connectTradingAccount: (account: ConnectedTradingAccount) => void;
  disconnectTradingAccount: () => void;
  openBrokerConnectPanel: () => void;
  toggleTradingPanelFromDock: () => void;
  setLiveChartOrderArmed: (armed: boolean) => void;
  openTradingBrokerLoginModal: (broker: LiveBrokerId) => void;
  openUnifiedBrokerModal: (brokerId: UnifiedBrokerId) => void;
  closeTradingBrokerLoginModal: () => void;
  bumpTradingBrokerVaultVersion: () => void;
  placeChartRoutedOrder: (order: {
    side: PaperOrderSide;
    type: PaperOrderType;
    qty: number;
    price?: number;
    stopPrice?: number | null;
    stopLoss?: number | null;
    takeProfit?: number | null;
    entryReferencePrice?: number;
    symbol?: string;
    instrumentId?: string;
    currency?: string;
    marketType?: 'SPOT' | 'FUTURES';
    leverage?: number;
    marginCurrency?: 'INR' | 'USDT';
    nowMs?: number;
    allowDuplicateTap?: boolean;
  }) => {
    ok: boolean;
    routedTo: ConnectedTradingAccount | 'BLOCKED';
    isAmo?: boolean;
    code?: import('../types/market').TradingBrokerOrderErrorCode;
    message?: string;
    reason?: string;
  };
  smartDomAtmConfig: AtmStrategyConfig;
  riskManagerConfig: RiskManagerConfig;
  riskManagerState: RiskManagerState;
  setSmartDomAtmConfig: (patch: Partial<AtmStrategyConfig>) => void;
  applySmartDomAtmPreset: (preset: Exclude<AtmPresetId, 'CUSTOM'>) => void;
  setRiskManagerConfig: (patch: Partial<RiskManagerConfig>) => void;
  unlockRiskManager: () => void;
  resetDailyRiskStats: () => void;
  orderflowMarkersSettings: OrderflowMarkersSettings;
  chartIcebergMarkers: ChartIcebergMarker[];
  chartSweepMarkers: ChartSweepMarker[];
  depthHeatmapEnabled: boolean;
  isOrderflowMarkersSettingsModalOpen: boolean;
  updateOrderflowMarkersSettings: (patch: Partial<OrderflowMarkersSettings>) => void;
  toggleOrderflowMarkerLayer: (
    layer:
      | 'dynamicLevels'
      | 'absorption'
      | 'iceberg'
      | 'sweep'
      | 'divergence'
      | 'speedBurst',
  ) => void;
  recordChartIcebergMarker: (marker: Omit<ChartIcebergMarker, 'id'>) => void;
  clearChartIcebergMarkers: (instrumentId?: string) => void;
  recordChartSweepMarker: (marker: Omit<ChartSweepMarker, 'id'>) => void;
  clearChartSweepMarkers: (instrumentId?: string) => void;
  toggleDepthHeatmap: () => void;
  setDepthHeatmapEnabled: (enabled: boolean) => void;
  setOrderflowMarkersSettingsModalOpen: (open: boolean) => void;
  compareOverlayConfig: CompareOverlayConfig;
  isCompareModalOpen: boolean;
  telegramAlertConfig: TelegramAlertConfig;
  updateCompareOverlayConfig: (patch: Partial<CompareOverlayConfig>) => void;
  setCompareModalOpen: (open: boolean) => void;
  updateTelegramAlertConfig: (patch: Partial<TelegramAlertConfig>) => void;
  setPaperBottomPanelHeight: (height: number) => void;
  recordLiveOrder: (order: Omit<LiveOrderRecord, 'id' | 'createdAtMs'>) => string;
  updateLiveOrderExecution: (
    id: string,
    patch: Partial<
      Pick<
        LiveOrderRecord,
        'executionState' | 'brokerOrderId' | 'note' | 'status' | 'qty' | 'price' | 'stopLoss' | 'takeProfit' | 'filledAtMs'
      >
    >,
  ) => void;
  cancelLiveOrder: (id: string) => void;
  modifyLiveOrder: (
    id: string,
    patch: { qty?: number; price?: number; stopLoss?: number | null; takeProfit?: number | null },
  ) => Promise<{ ok: boolean; message: string }>;
  closeLiveOrder: (id: string, exitPriceOverride?: number) => void;
  journalAutoLog: boolean;
  setJournalAutoLog: (enabled: boolean) => void;
  addJournalEntry: (entry: Omit<JournalTradeEntry, 'id' | 'createdAt'>) => string;
  updateJournalEntry: (
    id: string,
    patch: Partial<
      Pick<
        JournalTradeEntry,
        'setup' | 'emotion' | 'rating' | 'notes' | 'fees' | 'plannedRisk' | 'rMultiple' | 'screenshotDataUrl' | 'currency'
      >
    >,
  ) => void;
  deleteJournalEntry: (id: string) => void;
  clearJournalEntries: () => void;
  importPaperTradesToJournal: () => { imported: number; skipped: number };
  toggleHistoricalTradeLevels: () => void;
  setHistoricalTradeLevelsVisible: (visible: boolean) => void;

  paperOrderNotice: PaperOrderNotice | null;
  dismissPaperOrderNotice: () => void;
  placePaperOrder: (order: {
    side: PaperOrderSide;
    type: PaperOrderType;
    price?: number;
    stopPrice?: number | null;
    qty: number;
    stopLoss?: number | null;
    takeProfit?: number | null;
    currency?: string;
    exchange?: string;
    instrumentId?: string;
    symbol?: string;
    multiplier?: number;
    optionDetails?: OptionPositionMeta;
    nowMs?: number;
  }) => PaperOrderActionResult;
  closePaperPosition: (
    positionId: string,
    exitPrice?: number,
    reason?: 'CLOSE_MARKET' | 'TAKE_PROFIT' | 'STOP_LOSS' | 'MANUAL' | 'EXPIRED',
    nowMsOverride?: number,
  ) => PaperOrderActionResult;
  cancelPaperOrder: (orderId: string) => void;
  updatePaperOrderPrice: (orderId: string, newPrice: number) => void;
  updatePaperOrderSlTp: (
    orderId: string,
    stopLoss?: number | null,
    takeProfit?: number | null,
  ) => void;
  updatePaperPositionSlTp: (
    positionId: string,
    stopLoss?: number | null,
    takeProfit?: number | null,
  ) => void;
  switchPaperAccount: (accountId: PaperAccountId) => void;
  resetPaperAccount: (initialBalance?: number, accountId?: PaperAccountId) => void;
  setPaperAccountBalance: (newBalance: number, accountId?: PaperAccountId) => void;
  setPaperDefaultQty: (qty: number) => void;
  togglePaperBuySellWidget: () => void;
  setPaperBuySellWidgetOpen: (open: boolean) => void;
  evaluatePaperOrdersAndPositions: (
    priceOrCandle: number | { high: number; low: number; close: number; open?: number },
    timeMs?: number,
    targetKey?: string,
  ) => void;
  syncPaperOptionsFromChain: (chain: OptionChainSnapshot) => void;

  // Pre-Order Visual Drag Tool (Interactive Bracket Order Ticket)
  isVisualOrderActive: boolean;
  draftVisualOrder: DraftVisualOrder | null;
  toggleVisualOrder: () => void;
  setDraftVisualOrder: (draft: DraftVisualOrder | null) => void;

  // Price Alerts State
  alerts: PriceAlertItem[];
  isCreateAlertModalOpen: boolean;
  createAlertTarget: {
    symbol: string;
    instrumentId: string;
    price: number;
    drawingId?: string;
    sourceKind?: AlertSourceKind;
    trendlineAnchor?: AlertTrendlineAnchor;
  } | null;
  activeTriggeredAlertToast: PriceAlertItem | null;

  // Unified Alert Engine State (ISTS-6.4)
  unifiedAlerts: UnifiedAlertEvent[];
  activeUnifiedAlertToast: UnifiedAlertEvent | null;

  // Live WebSocket stream state (Phase 3.2)
  streamState: StreamConnectionState;
  streamChannel: string | null;
  streamError: string | null;
  liveUpdatesCount: number;
  latestLiveCandle: CanonicalCandle | null;
  tickerSnapshots: Record<string, InstrumentTickerSnapshot>;
  v2TimezoneSelection: TimezoneDisplaySelection;
  oneClickRequireConfirmation: boolean;

  // Resizable/collapsible workspace panels
  workspaceLayout: WorkspaceLayoutSettings;
  multiChartLayout: MultiChartLayoutMode;
  setMultiChartLayout: (layout: MultiChartLayoutMode) => void;
  multiChartSync: MultiChartSyncConfig;
  setMultiChartSync: (patch: Partial<MultiChartSyncConfig>) => void;
  windowLinkGroup: WindowLinkGroup;
  setWindowLinkGroup: (group: WindowLinkGroup) => void;
  applyRemoteLinkedSymbol: (instrumentId: string, symbol: string) => void;
  hotkeysEnabled: boolean;
  hotkeyBindings: HotkeyBindingMap;
  isHotkeyModalOpen: boolean;
  setHotkeysEnabled: (enabled: boolean) => void;
  setHotkeyBinding: (actionId: HotkeyActionId, combo: string) => void;
  resetHotkeyBindings: () => void;
  setHotkeyModalOpen: (open: boolean) => void;

  // Actions
  setV2TimezoneSelection: (selection: TimezoneDisplaySelection) => void;
  setOneClickRequireConfirmation: (requireConfirmation: boolean) => void;
  setBackendStatus: (status: BackendStatus) => void;
  setConnectionState: (state: BackendConnectionState, errorMessage?: string | null) => void;
  setInstruments: (instruments: Instrument[]) => void;
  setSelectedInstrument: (instrument: Instrument) => void;
  setSelectedSymbol: (symbolOrId: string) => void;
  setCategoryFilter: (category: CategoryFilter) => void;
  setSearchQuery: (query: string) => void;
  setIsRefreshingCatalog: (refreshing: boolean) => void;
  setActiveTimeframe: (tf: Timeframe) => void;
  setActiveChartType: (chartType: ChartType) => void;
  toggleCandleVisibility: () => void;
  setCandleVisibility: (visible: boolean) => void;
  setCandlesAndGaps: (
    candles: CanonicalCandle[],
    gaps: DataGap[],
    coverage?: CandleCoverageMetadata | null,
    error?: string | null,
  ) => void;
  setCandleLoadError: (error: string | null) => void;
  setIsLoadingCandles: (loading: boolean) => void;
  setCrosshairData: (data: CrosshairLegendData | null) => void;
  setChartVisiblePriceRange: (range: ChartVisiblePriceRange | null) => void;
  setChartVisibleLogicalRange: (
    range: { from: number; to: number } | null,
    seriesKey?: string,
  ) => void;
  setChartPriceCoordinateSnapshot: (snapshot: PriceCoordinateSnapshot | null) => void;
  updateChartSettings: (partial: Partial<ChartSettings>) => void;
  resetChartSettings: () => void;
  updateFootprintSettings: (partial: Partial<FootprintDisplaySettings>) => void;
  resetFootprintSettings: () => void;
  toggleFootprintMode: () => void;
  updateVolumeProfileSettings: (partial: Partial<VolumeProfileSettings>) => void;
  toggleVolumeProfile: () => void;
  updateFRVPSettings: (partial: Partial<VolumeProfileSettings>) => void;
  toggleFRVP: () => void;
  updateSVPSettings: (partial: Partial<VolumeProfileSettings>) => void;
  toggleSVP: () => void;
  updatePVPSettings: (partial: Partial<VolumeProfileSettings>) => void;
  togglePVP: () => void;
  updateVolumeBubbleSettings: (partial: Partial<InstitutionalVolumeBubbleSettings>) => void;
  toggleVolumeBubbles: () => void;
  resetVolumeBubbleSettings: () => void;
  setVolumeBubbleSettingsModalOpen: (open: boolean) => void;
  updateAVPSettings: (partial: Partial<VolumeProfileSettings>) => void;
  toggleAVP: () => void;
  updateADPSettings: (partial: Partial<DeltaProfileSettings>) => void;
  updateFRDPSettings: (partial: Partial<DeltaProfileSettings>) => void;
  updateVDPSettings: (partial: Partial<DeltaProfileSettings>) => void;
  toggleVDP: () => void;
  openDeltaProfileSettingsModal: (target?: 'vdp' | 'adp' | 'frdp', drawingId?: string | null) => void;
  closeDeltaProfileSettingsModal: () => void;
  openFRVPSettingsModal: (target?: 'vrvp' | 'frvp' | 'svp' | 'pvp' | 'avp') => void;
  closeFRVPSettingsModal: () => void;
  saveChartTemplate: (name: string) => ChartSettingsTemplate | null;
  applyChartTemplate: (templateId: string) => ChartSettings | null;
  renameChartTemplate: (templateId: string, name: string) => void;
  deleteChartTemplate: (templateId: string) => void;
  saveIndicatorTemplate: (
    name: string,
    options?: { rememberTimeframe?: boolean; rememberChartType?: boolean },
  ) => IndicatorTemplate | null;
  applyIndicatorTemplate: (templateId: string) => IndicatorTemplate | null;
  renameIndicatorTemplate: (templateId: string, name: string) => void;
  toggleFavoriteIndicatorTemplate: (templateId: string) => void;
  deleteIndicatorTemplate: (templateId: string) => void;
  clearAllIndicatorsAndOverlays: () => void;
  setSettingsModalOpen: (open: boolean, section?: string | null) => void;
  setExnessSettingsModalOpen: (open: boolean) => void;
  setSymbolSearchModalOpen: (open: boolean) => void;
  openHeaderSearch: (targetWatchlistId?: string | null, initialQuery?: string) => void;
  closeHeaderSearch: () => void;
  setStreamStatus: (
    state: StreamConnectionState,
    channel?: string | null,
    error?: string | null,
  ) => void;
  recordLiveCandleUpdate: (candle: CanonicalCandle) => void;
  setTickerSnapshot: (key: string, snapshot: InstrumentTickerSnapshot) => void;
  setBatchTickerSnapshots: (
    batch: Record<string, InstrumentTickerSnapshot>,
    options?: { skipAlertEvaluation?: boolean },
  ) => void;
  setWorkspaceLayout: (partial: Partial<WorkspaceLayoutSettings>) => void;
  setWatchlistWidth: (width: number) => void;
  toggleWatchlistCollapsed: () => void;
  setLeftPanelWidth: (width: number) => void;
  toggleLeftPanelCollapsed: () => void;

  // Auth & Personal Workspace Actions
  setAuthChecking: (checking: boolean) => void;
  setAuthenticatedSession: (session: AuthSessionResponse) => void;
  applyWorkspaceFromServer: (
    workspace: Record<string, { value: Record<string, unknown> }>,
  ) => void;
  setLegacyImportAvailable: (available: boolean) => void;
  clearAuthSessionAndResetWorkspace: () => void;
  setAppTheme: (theme: AppThemeId) => void;
  setRightDockTab: (tab: RightDockTab) => void;
  setSelectedExchange: (exchange: ExchangeFilter) => void;
  setActiveWatchlistId: (id: string) => void;
  updateWatchlistViewPrefs: (partial: Partial<WatchlistViewPrefs>) => void;
  createUserWatchlist: (name: string, initialSymbols?: string[]) => void;
  renameUserWatchlist: (watchlistId: string, name: string) => void;
  deleteUserWatchlist: (watchlistId: string) => void;
  addSymbolToWatchlist: (watchlistId: string, instrumentId: string) => void;
  removeSymbolFromWatchlist: (watchlistId: string, instrumentId: string) => void;
  toggleSymbolInWatchlist: (watchlistId: string, instrumentId: string) => void;
  reorderSymbolInWatchlist: (watchlistId: string, fromIndex: number, toIndex: number) => void;
  moveSymbolInWatchlist: (watchlistId: string, instrumentId: string, direction: 'up' | 'down') => void;
  toggleFavoriteTimeframe: (tf: Timeframe) => void;
  addCustomTimeframe: (tfLabel: string) => void;
  removeCustomTimeframe: (tfLabel: string) => void;
  toggleFavoriteChartType: (chartType: ChartType) => void;
  toggleFavoriteDrawingTool: (toolId: string) => void;
  toggleFavoriteIndicator: (id: string) => void;
  toggleShowFavoriteBar: () => void;
  setShowFavoriteBar: (show: boolean) => void;
  setActiveDrawingTool: (toolId: string) => void;
  toggleDrawModeLocked: () => void;
  setDrawModeLocked: (locked: boolean) => void;
  setActiveSticker: (sticker: string | null) => void;
  triggerChartZoom: (direction: 'in' | 'out') => void;
  toggleMagnet: () => void;
  setMagnetMode: (mode: 'off' | 'weak' | 'strong') => void;
  toggleDrawingsLocked: () => void;
  toggleDrawingsHidden: () => void;

  // Multi-Tab Chart Workspace actions
  addChartTab: (tab?: Partial<ChartTabItem>) => void;
  openOptionChainTab: (underlying?: string, provider?: string) => void;
  closeChartTab: (tabId: string) => void;
  setActiveChartTab: (tabId: string) => void;
  reorderChartTabs: (fromIndex: number, toIndex: number) => void;
  updateActiveTabInfo: (updates: Partial<ChartTabItem>) => void;

  // Price Alerts actions
  openCreateAlertModal: (target?: {
    symbol?: string;
    instrumentId?: string;
    price?: number;
    drawingId?: string;
    sourceKind?: AlertSourceKind;
    trendlineAnchor?: AlertTrendlineAnchor;
  }) => void;
  closeCreateAlertModal: () => void;
  addPriceAlert: (alert: Omit<PriceAlertItem, 'id' | 'createdAtMs'> & { id?: string }) => PriceAlertItem;
  updatePriceAlert: (id: string, updates: Partial<PriceAlertItem>) => void;
  deletePriceAlert: (id: string) => void;
  clearAllPriceAlerts: () => void;
  togglePriceAlertStatus: (id: string) => void;
  dismissAlertToast: () => void;
  evaluatePriceAlerts: (instrumentId: string, currentPrice: number, currentTimeSec?: number) => void;
  evaluateIndicatorAlerts: (instrumentId: string, candles: readonly CanonicalCandle[]) => void;

  // Unified Alert Actions (ISTS-6.4)
  addUnifiedAlert: (alert: UnifiedAlertEvent) => void;
  dismissUnifiedAlert: (alertId: string) => void;
  acknowledgeUnifiedAlert: (alertId: string) => void;
  clearAllUnifiedAlerts: () => void;
  navigateToAlertChart: (alert: UnifiedAlertEvent) => void;

  // Top-Level Workspace Navigation
  activeWorkspace: 'chart' | 'options' | 'scanner' | 'journal' | 'calendar' | 'cot';
  setActiveWorkspace: (ws: 'chart' | 'options' | 'scanner' | 'journal' | 'calendar' | 'cot') => void;
  scannerPreferences: ScannerWorkspacePrefs;
  updateScannerPreferences: (partial: {
    activeTool?: ScannerToolId;
    strikePicker?: Partial<ScannerStrikePickerPrefs>;
    nseMovers?: Partial<ScannerNseMoversPrefs>;
    optionWalls?: Partial<ScannerOptionWallsPrefs>;
    fiiDii?: Partial<ScannerFiiDiiPrefs>;
    sectorRotation?: Partial<ScannerSectorRotationPrefs>;
    foBuildup?: Partial<ScannerFoBuildupPrefs>;
    delivery?: Partial<ScannerDeliveryPrefs>;
    foBan?: Partial<ScannerFoBanPrefs>;
    eventCalendar?: Partial<ScannerEventCalendarPrefs>;
    strategyPayoff?: Partial<ScannerStrategyPayoffPrefs>;
    orderflow?: Partial<ScannerOrderflowPrefs>;
  }) => void;

  // Scanner Workspace State (ISTS-6.5)
  scanners: ScannerConfig[];
  setScanners: (scanners: ScannerConfig[]) => void;
  scannerStatuses: Record<string, ScannerRuntimeStatus>;
  setScannerStatus: (status: ScannerRuntimeStatus) => void;
  setAllScannerStatuses: (statuses: ScannerRuntimeStatus[]) => void;
  selectedScannerId: string | null;
  setSelectedScannerId: (id: string | null) => void;
  scannerConfigToEdit: ScannerConfig | null;
  setScannerConfigToEdit: (config: ScannerConfig | null) => void;
  inspectedAlertEvent: UnifiedAlertEvent | null;
  setInspectedAlertEvent: (alert: UnifiedAlertEvent | null) => void;

  addDrawing: (drawing: ChartDrawingObject) => void;
  setSelectedDrawingId: (drawingId: string | null) => void;
  setEditingDrawingId: (drawingId: string | null) => void;
  updateDrawing: (drawingId: string, points: ChartPoint[]) => void;
  pushDrawingsHistory: (scopeInstrumentId?: string) => void;
  undoDrawings: (scopeInstrumentId?: string) => void;
  redoDrawings: (scopeInstrumentId?: string) => void;
  updateDrawingObject: (drawingId: string, partial: Partial<ChartDrawingObject>) => void;
  setDrawingToolDefault: (tool: DrawingToolType, settings: Partial<DrawingStyleSettings>) => void;
  resetDrawingToolDefault: (tool: DrawingToolType) => void;
  saveDrawingTemplate: (tool: DrawingToolType, name: string, settings: Partial<DrawingStyleSettings>) => void;
  renameDrawingTemplate: (templateId: string, name: string) => void;
  deleteDrawingTemplate: (templateId: string) => void;
  removeDrawing: (drawingId: string) => void;
  clearDrawings: (targetIdOrSymbol?: string, secondaryKey?: string) => void;
  toggleIndicator: (indicatorId: string) => void;
  setSelectedIndicatorId: (indicatorId: string | null) => void;
  setSelectedVolumeProfileId: (id: 'vrvp' | 'svp' | 'pvp' | 'avp' | null) => void;
  removeSelectedVolumeProfile: (id: 'vrvp' | 'svp' | 'pvp' | 'avp') => void;
  addIndicator: (typeId: IndicatorTypeId) => void;
  removeIndicator: (indicatorId: string) => void;
  clearAllIndicators: () => void;
  updateIndicatorParams: (indicatorId: string, params: Record<string, number>) => void;
  openIndicatorSettingsModal: (indicatorId: string) => void;
  closeIndicatorSettingsModal: () => void;
  updateIndicator: (indicatorId: string, updates: Partial<IndicatorConfig>) => void;
}

export type StoreSet = (
  partial: AppState | Partial<AppState> | ((state: AppState) => AppState | Partial<AppState>),
  replace?: false,
) => void;

export type StoreGet = () => AppState;
