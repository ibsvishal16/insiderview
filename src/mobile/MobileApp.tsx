import React, {
  Suspense,
  lazy,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Download, Fingerprint, Share2, ShieldCheck, X } from 'lucide-react';
import { CandlestickChartController } from '../chart-engine/CandlestickChartController';
import { DEFAULT_CHART_SETTINGS, sanitizeChartSettings } from '../chart-engine/chart-settings';
import {
  extractDrawingStylePayload,
  getDefaultDrawingStyleForTool,
  type ChartDrawingObject,
  type DrawingToolTemplate,
} from '../chart-engine/drawing-tools';
import {
  sanitizeDrawingStyleSettings,
  sanitizeIndicatorTemplates,
  sanitizeVolumeBubbleSettings,
} from '../store/sanitizers';
import {
  DEFAULT_CLOUD_SYNC_URL,
  extractSyncableChartOverlays,
  hasChartOverlaySettingsDelta,
  isSameInstrumentId,
  matchesInstrumentDrawing,
  normalizeInstrumentIdForSync,
  sharedCloudSyncClient,
  type CloudSyncedChartOverlaysSnapshot,
  type CloudSyncedIndicatorTemplatesSnapshot,
  type CloudSyncedTimeframePrefsSnapshot,
  type CloudSyncLocalSnapshot,
  type CloudSyncState,
} from '../services/cloudSyncClient';
import {
  checkConditionTriggered,
  evaluateIndicatorAlertCondition,
  interpolateTrendlinePriceAtTime,
} from '../utils/alertEngine';
import { alertAudioManager, getAlertSoundLabel, normalizeAlertSoundType } from '../utils/alert-audio';
import {
  isMobileMarketOpen,
  isNseMarketOpenIst,
  parseMobileCustomTimeframeInput,
  persistMobileCustomTimeframes,
  sanitizeAndAlignMobileCandles,
  sanitizeMobileCustomTimeframes,
} from './mobileTimeframeAlign';
import type { TimeframeUnit } from '../utils/timeframe';
import {
  DEFAULT_VOLUME_BUBBLE_SETTINGS,
  type AlertSoundType,
  type AlertSourceKind,
  type CanonicalCandle,
  type ChartSettings,
  type ChartType,
  type CrosshairLegendData,
  type IndicatorConfig,
  type IndicatorTemplate,
  type IndicatorTemplateOverlaySnapshot,
  type InstitutionalVolumeBubbleSettings,
  type PriceAlertCondition,
  type PriceAlertItem,
  type PriceAlertTriggerMode,
  type Timeframe,
  type UserWatchlistCollection,
} from '../types/market';
import {
  MOBILE_DEFAULT_SYMBOLS,
  buildMobileOptionSymbolEntry,
  clearFailedQuoteCache,
  fetchMobileOhlcCandles,
  fetchWatchlistLiveQuotes,
  type MobileSymbolEntry,
  type WatchlistQuoteItem,
} from './mobileMarketFeed';
import { pruneRecordWithPriorityKeys, useMobileKeyboardVisible } from './mobileViewportGuard';
import {
  DEFAULT_GLOBAL_USD_BALANCE,
  DEFAULT_NSE_INR_BALANCE,
  PAPER_ACCOUNT_META,
  createDefaultPaperWallets,
  formatPaperCurrency,
  getIndianLotSize,
  getPaperAccountCurrency,
  getPaperAccountDefaultBalance,
  normalizePaperWalletsRecord,
  parseMobileOptionInstrumentId,
  resolvePaperAccountIdForInstrument,
  type CloudSyncedPaperAccountsSnapshot,
  type PaperAccountId,
  type PaperAccountWallet,
  type SyncedOptionContractMeta,
} from '../services/trading/DualPaperAccounts';
import {
  calculateMobileEntryFeeAndMargin,
  evaluateMobilePendingOrdersAndPositions,
  evaluateMobilePositionLive,
  resolveMobileSessionProviderHint,
  resolveOptionExpiryMs,
  resolveOptionUnderlyingSpot,
} from '../services/trading/MobilePaperBrokerEngine';
import { getMarketSessionStatus } from '../utils/marketHours';
import { MobileCoinDcxConnectModal } from './MobileCoinDcxConnectModal';
import {
  MobileCoinDcxLeveragePickerModal,
  MobileCoinDcxOrderConfirmModal,
  type MobileCoinDcxOrderConfirmRequest,
  type SavedCoinDcxScriptLeverageSummary,
} from './MobileCoinDcxLivePanel';
import {
  cancelCoinDcxLiveOrderRequest,
  exitCoinDcxLivePosition,
  fetchCoinDcxInstrumentSpecClient,
  fetchCoinDcxLiveAccountSnapshot,
  fetchCoinDcxLiveStatus,
  peekCachedCoinDcxInstrumentSpec,
  resolveCoinDcxLiveMarketType,
  submitCoinDcxLiveOrder,
  updateCoinDcxLivePositionTpSl,
  type CoinDcxLiveAccount,
  type CoinDcxLiveStatus,
  type CoinDcxMarginCurrency,
  type CoinDcxMarginMode,
  type CoinDcxMarketType,
} from '../services/coindcxLiveClient';
import { resolveCoinDcxDynamicLeverageInfo, type CoinDcxInstrumentSpec } from '../services/trading/CoinDcxRealMath';
import type { MobileOptionLeg, MobileOptionStrikeRow, MobileOptionsProvider } from './MobileOptionChainScreen';
import { MobileDrawingOverlay, type MobileDrawingToolId } from './MobileDrawingOverlay';
import {
  MobileOrderLinesOverlay,
  formatMobileOrderLotSummary,
  formatMobileOrderQtyDisplay,
  formatPendingOrderTypeLabel,
  getMobileSymbolOrderSizing,
  resolvePendingOrderType,
  type MobileDraftOrderPlan,
  type MobilePendingOrder,
} from './MobileOrderLinesOverlay';
import {
  MobileCandleSettingsModal,
  MobileDrawingAlertModal,
  MobileDrawingSettingsModal,
} from './MobileSettingsModals';
import { DEFAULT_MOBILE_VP_CONFIG, type MobileVolumeProfileConfig } from './mobileVolumeProfileConfig';
import { MobileAuthGate, isMobileJwtExpired } from './MobileAuthGate';
import { MobileErrorBoundary } from './MobileErrorBoundary';
import { useSheetSwipeDismiss } from './useSheetSwipeDismiss';
import {
  MobileMenuScreen,
  MobileScannerScreen,
  MobileTradeAlertsScreen,
  MobileWatchlistScreen,
  type MobileClosedTrade,
  type MobilePaperPosition,
  type MobilePrimaryTab,
  type MobileScannerTab,
} from './MobileScreens';
import {
  authenticateNativeBiometric,
  buildPlayIntegrityAttestationHeaders,
  downloadAndInstallNativeApk,
  formatIntegrityReasonLabel,
  getNativeBiometricStatus,
  getNativeDeviceIntegrityStatus,
  getNativeRuntimeDiagnostics,
  installCachedNativeApk,
  isNativeCapacitorApp,
  isNativeSecureVaultAvailable,
  openNativeExternalBrowser,
  openNativeInstallPermissionSettings,
  registerAndroidHardwareBack,
  registerMobileAppStateChange,
  registerNativePushTokenListener,
  registerNativeUpdateProgressListener,
  requestMobileNotificationPermission,
  runMobileGoogleOAuthFlow,
  setMobileLandscapeFullscreen,
  setNativeScreenPrivacy,
  saveMobileChartToGallery,
  shareMobileChartSnapshot,
  showMobileAlertNotification,
  supportsNativeInAppApkUpdate,
  syncMobileStatusBarTheme,
  triggerMobileHaptic,
  type MobileApkUpdateProgress,
  type NativeBiometricStatus,
  type NativeDeviceIntegrityStatus,
} from './mobileNativeBridge';
import {
  captureMobileChartWithLevelsSnapshot,
  type MobileChartSnapshotResult,
} from './mobileChartSnapshot';
import {
  checkForMobileAppUpdate,
  resolveExpectedApkSha256,
  shouldReplaceDiscoveredUpdate,
  triggerWebAppReloadForUpdate,
  type MobileUpdateCheckResult,
} from './mobileAppUpdater';
import {
  getMobileTelemetrySnapshot,
  registerPushDeviceTokenWithCloud,
  sendCloudTestPush,
  unregisterPushDeviceTokenWithCloud,
} from './mobileTelemetry';
import { mergeAndDedupeCandles, saveCachedWebCandles } from './webHistoryCache';
import {
  type BottomSheetTab,
  type RightDockTab,
  type WebTheme,
  type WebPaperPosition,
  MOBILE_TIMEFRAMES,
  MOBILE_CATALOG_CACHE_KEY,
  MOBILE_CATALOG_CACHE_TTL_MS,
  DEFAULT_MOBILE_FAVORITES,
  MOBILE_INDICATOR_TEMPLATES,
  MOBILE_VP_INDICATORS,
  MOBILE_UNSUPPORTED_INDICATOR_IDS,
  LOCAL_MOBILE_STATE_KEY,
  DESKTOP_BREAKPOINT_PX,
  BACKFILL_CHUNK_LIMIT,
  MAX_LOADED_CANDLES,
  normalizeAlertSourceKind,
  loadLocalMobileWorkspace,
  formatHistoryDate,
  MobileCandleCountdownBadge,
  MobileScrollToLatestButton,
} from './app/mobileAppConstants';
import type { MobileAppViewContext } from './app/mobileAppViewTypes';
import { renderMobileTimeframeMenuBody } from './app/MobileTimeframeMenuBody';
import { renderMobileCloudSyncBody } from './app/MobileCloudSyncBody';
import { renderMobileObjectTreeBody } from './app/MobileObjectTreeBody';
import { renderMobileAlertsBody } from './app/MobileAlertsBody';
import { MobileTopHeaderBar } from './app/MobileTopHeaderBar';
import {
  MobileDesktopLeftDrawingRail,
  MobileDesktopPaperDrawer,
  MobileDesktopRightDock,
} from './app/MobileDesktopChartRails';
import { MobileChartTopAndDrawingHud } from './app/MobileChartTopAndDrawingHud';
import { MobileFullscreenLandscapeHud } from './app/MobileFullscreenLandscapeHud';
import { MobileBottomNavigationAndSheets } from './app/MobileBottomNavigationAndSheets';
import { MobileWorkspaceModals, MobileOptionDepthSheetHost } from './app/MobileWorkspaceModals';
import { useMobileChartDataStream } from './app/useMobileChartDataStream';

const LazyMobileVolumeProfileOverlay = lazy(() =>
  import('./MobileVolumeProfileOverlay').then((m) => ({
    default: m.MobileVolumeProfileOverlay,
  })),
);
const LazyMobileOrderflowOverlay = lazy(() =>
  import('./MobileOrderflowOverlay').then((m) => ({
    default: m.MobileOrderflowOverlay,
  })),
);

const LazyMobileChartExtrasOverlay = lazy(() =>
  import('./MobileChartExtrasOverlay').then((m) => ({
    default: m.MobileChartExtrasOverlay,
  })),
);
const LazyMobileVolumeBubbleOverlay = lazy(() =>
  import('./MobileVolumeBubbleOverlay').then((m) => ({
    default: m.MobileVolumeBubbleOverlay,
  })),
);
const LazyMobileOptionChainScreen = lazy(() =>
  import('./MobileOptionChainScreen').then((m) => ({
    default: m.MobileOptionChainScreen,
  })),
);

export const MobileApp: React.FC = () => {
  const initial = useMemo(() => loadLocalMobileWorkspace(), []);
  const [selectedInstrumentId, setSelectedInstrumentId] = useState(initial.instrumentId);
  const [timeframe, setTimeframe] = useState<Timeframe>(initial.timeframe);
  const [customTimeframes, setCustomTimeframes] = useState<Timeframe[]>(
    () => initial.customTimeframes ?? [],
  );
  const customTimeframesRef = useRef<Timeframe[]>(customTimeframes);
  customTimeframesRef.current = customTimeframes;
  const customTimeframesUpdatedAtRef = useRef<number>(initial.customTimeframesUpdatedAtMs ?? 0);
  const [customTfInput, setCustomTfInput] = useState('');
  const [customTfUnit, setCustomTfUnit] = useState<TimeframeUnit>('m');
  const [customTfError, setCustomTfError] = useState<string | null>(null);
  const [chartType, setChartType] = useState<ChartType>(initial.chartType);
  const [appTheme, setAppTheme] = useState<WebTheme>(initial.theme);
  const [drawings, setDrawings] = useState<ChartDrawingObject[]>(initial.drawings);
  const [drawingTemplates, setDrawingTemplates] = useState<DrawingToolTemplate[]>(
    () => initial.drawingTemplates ?? [],
  );
  const [drawingsHidden, setDrawingsHidden] = useState(false);
  const [indicators, setIndicators] = useState<IndicatorConfig[]>(initial.indicators);
  const [indicatorTemplates, setIndicatorTemplates] = useState<IndicatorTemplate[]>(
    () => initial.indicatorTemplates ?? [],
  );
  const [activeIndicatorTemplateId, setActiveIndicatorTemplateId] = useState<string | null>(null);
  const indicatorTemplatesRef = useRef<IndicatorTemplate[]>(indicatorTemplates);
  indicatorTemplatesRef.current = indicatorTemplates;
  const indicatorTemplatesUpdatedAtRef = useRef<number>(initial.indicatorTemplatesUpdatedAtMs ?? 0);
  const indicatorTemplateDeletedIdsRef = useRef<Record<string, number>>(
    initial.indicatorTemplateDeletedIds ? { ...initial.indicatorTemplateDeletedIds } : {},
  );
  const [alerts, setAlerts] = useState<PriceAlertItem[]>(initial.alerts);

  // Responsive viewport mode (Desktop Pro Terminal >= 960px, Mobile Touch UI < 960px)
  const [mobileFullscreen, setMobileFullscreen] = useState(false);
  const mobileFullscreenRef = useRef(mobileFullscreen);
  mobileFullscreenRef.current = mobileFullscreen;
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1280,
  );
  // Never flip a native Capacitor phone/tablet or active landscape fullscreen chart into desktop chrome!
  const isDesktopWeb = !mobileFullscreen && !isNativeCapacitorApp() && viewportWidth >= DESKTOP_BREAKPOINT_PX;
  const mobileKeyboardOpen = useMobileKeyboardVisible(!isDesktopWeb);
  const isDesktopWebRef = useRef(isDesktopWeb);
  isDesktopWebRef.current = isDesktopWeb;
  const [rightDockOpen, setRightDockOpen] = useState(true);
  const [rightDockTab, setRightDockTab] = useState<RightDockTab>('watchlist');
  const [watchlistCategory, setWatchlistCategory] = useState<'ALL' | 'CRYPTO' | 'FOREX' | 'METALS'>('ALL');
  const [watchlistQuery, setWatchlistQuery] = useState('');
  const [watchlistQuotes, setWatchlistQuotes] = useState<Record<string, WatchlistQuoteItem>>({});
  const [liveActiveQuote, setLiveActiveQuote] = useState<WatchlistQuoteItem | null>(null);
  const [indicatorsModalOpen, setIndicatorsModalOpen] = useState(false);
  const [indicatorSearch, setIndicatorSearch] = useState('');
  const [cloudModalOpen, setCloudModalOpen] = useState(false);

  // Dual Isolated Paper Trading Accounts (`nse_inr` ₹ vs `global_usd` $) & Dhan-Style Option Chart Bar
  const [paperDrawerOpen, setPaperDrawerOpen] = useState(false);
  const [paperWallets, setPaperWallets] = useState<Record<PaperAccountId, PaperAccountWallet>>(initial.paperWallets);
  const [activePaperAccountId, setActivePaperAccountId] = useState<PaperAccountId>(initial.activePaperAccountId);
  const paperWalletsRef = useRef<Record<PaperAccountId, PaperAccountWallet>>(paperWallets);
  paperWalletsRef.current = paperWallets;
  const activePaperAccountIdRef = useRef<PaperAccountId>(activePaperAccountId);
  activePaperAccountIdRef.current = activePaperAccountId;
  const paperAccountsUpdatedAtRef = useRef<number>(initial.paperAccountsUpdatedAtMs);
  const paperEquity = paperWallets[activePaperAccountId].balance;
  const [paperPositions, setPaperPositions] = useState<WebPaperPosition[]>(initial.paperPositions);
  const paperPositionsRef = useRef<WebPaperPosition[]>(paperPositions);
  paperPositionsRef.current = paperPositions;
  const [pendingOrders, setPendingOrders] = useState<MobilePendingOrder[]>(initial.pendingOrders ?? []);
  const pendingOrdersRef = useRef<MobilePendingOrder[]>(pendingOrders);
  pendingOrdersRef.current = pendingOrders;
  const [draftOrderPlan, setDraftOrderPlan] = useState<MobileDraftOrderPlan | null>(null);
  const [mobileOrderQty, setMobileOrderQty] = useState<number>(0.1);
  const [mobileOrderQtyText, setMobileOrderQtyText] = useState<string>('0.10');
  const [paperEvalNowMs, setPaperEvalNowMs] = useState<number>(() => Date.now());
  const [closedTrades, setClosedTrades] = useState<MobileClosedTrade[]>(initial.closedTrades);
  const closedTradesRef = useRef<MobileClosedTrade[]>(closedTrades);
  closedTradesRef.current = closedTrades;
  const [customOptionSymbols, setCustomOptionSymbols] = useState<MobileSymbolEntry[]>(initial.customOptionSymbols);
  const [chartDepthSheetOpen, setChartDepthSheetOpen] = useState<boolean>(false);
  const [paperQtyInput, setPaperQtyInput] = useState('0.1');
  const [mobilePrimaryTab, setMobilePrimaryTab] = useState<MobilePrimaryTab>('chart');
  const [scannerInitialTab, setScannerInitialTab] = useState<MobileScannerTab>('sector');
  const mobilePrimaryTabRef = useRef<MobilePrimaryTab>(mobilePrimaryTab);
  mobilePrimaryTabRef.current = mobilePrimaryTab;
  const [favorites, setFavorites] = useState<string[]>(initial.favorites);
  const [vpConfig, setVpConfigState] = useState<MobileVolumeProfileConfig>(initial.vpConfig);
  const vpConfigRef = useRef<MobileVolumeProfileConfig>(vpConfig);
  vpConfigRef.current = vpConfig;
  const setVpConfig = useCallback(
    (
      updater:
        | MobileVolumeProfileConfig
        | ((prev: MobileVolumeProfileConfig) => MobileVolumeProfileConfig),
    ) => {
      setVpConfigState((prev) => {
        const next = typeof updater === 'function' ? updater(prev) : updater;
        const atasChanged =
          Boolean(prev.hvnProfile) !== Boolean(next.hvnProfile) ||
          Boolean(prev.imbalanceLevels) !== Boolean(next.imbalanceLevels) ||
          Boolean(prev.heavyAbsorption) !== Boolean(next.heavyAbsorption);
        if (atasChanged) {
          chartOverlaysUpdatedAtRef.current = Date.now();
          setChartOverlaysVersion((v) => v + 1);
        }
        return next;
      });
    },
    [],
  );
  const showMobileVolumeProfile = vpConfig.vrvp;
  const [quickTradeCollapsed, setQuickTradeCollapsed] = useState<boolean>(Boolean(initial.quickTradeCollapsed));
  const [objectTreeScope, setObjectTreeScope] = useState<'chart' | 'all'>('chart');
  const [drawingBarPos, setDrawingBarPos] = useState<{ x: number; y: number } | null>(null);
  const chartMainRef = useRef<HTMLElement | null>(null);
  const drawingBarRef = useRef<HTMLDivElement | null>(null);
  const drawingBarDragRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    pointerId: number | null;
  }>({ active: false, startX: 0, startY: 0, originX: 0, originY: 0, pointerId: null });
  const [hapticsEnabled, setHapticsEnabled] = useState(initial.hapticsEnabled);

  // Candles + Infinite Left-Scroll History Backfill state
  const [candles, setCandles] = useState<CanonicalCandle[]>([]);
  const [loadingCandles, setLoadingCandles] = useState(false);
  const [backfillingHistory, setBackfillingHistory] = useState(false);
  const [hasMoreHistory, setHasMoreHistory] = useState(true);
  const [feedError, setFeedError] = useState<string | null>(null);
  const [feedSource, setFeedSource] = useState<string>('');
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
  );
  const isOnlineRef = useRef<boolean>(isOnline);
  isOnlineRef.current = isOnline;
  const [marketClockTick, setMarketClockTick] = useState(0);
  const [onlineReconnectTick, setOnlineReconnectTick] = useState(0);
  const streamFailStreakRef = useRef(0);
  const mobileAppIsActiveRef = useRef<boolean>(
    typeof document !== 'undefined' ? !document.hidden : true,
  );
  const foregroundResumeAuthPromiseRef = useRef<Promise<void> | null>(null);
  const lastForegroundResumeAuthMsRef = useRef<number>(0);

  const coordinateForegroundAuthRefresh = useCallback((): Promise<void> => {
    if (foregroundResumeAuthPromiseRef.current) {
      return foregroundResumeAuthPromiseRef.current;
    }
    const st = sharedCloudSyncClient.getState();
    if (!st.user || (!st.refreshToken && !st.token)) {
      return Promise.resolve();
    }
    const now = Date.now();
    if (now - lastForegroundResumeAuthMsRef.current < 1_500) {
      return Promise.resolve();
    }
    lastForegroundResumeAuthMsRef.current = now;
    const promise = sharedCloudSyncClient
      .ensureFreshAccessToken()
      .then(() => undefined)
      .catch(() => undefined)
      .finally(() => {
        if (foregroundResumeAuthPromiseRef.current === promise) {
          foregroundResumeAuthPromiseRef.current = null;
        }
      });
    foregroundResumeAuthPromiseRef.current = promise;
    return promise;
  }, []);
  const [legend, setLegend] = useState<CrosshairLegendData | null>(null);

  const [activeSheet, setActiveSheet] = useState<BottomSheetTab>('none');
  const [symbolPickerOpen, setSymbolPickerOpen] = useState(false);
  const [symbolQuery, setSymbolQuery] = useState('');
  const [symbolExchangeFilter, setSymbolExchangeFilter] = useState<'ALL' | 'BINANCE' | 'COINDCX' | 'FOREX' | 'FYERS'>('ALL');
  const [symbolSegmentFilter, setSymbolSegmentFilter] = useState<'ALL' | 'FUTURES' | 'SPOT'>('ALL');
  const [symbolPickerLimit, setSymbolPickerLimit] = useState(150);
  const [timeframeDropdownOpen, setTimeframeDropdownOpen] = useState(false);
  const [sharingChart, setSharingChart] = useState(false);
  const sharingChartRef = useRef(false);
  const [chartShareSheet, setChartShareSheet] = useState<MobileChartSnapshotResult | null>(null);
  const [chartShareActionBusy, setChartShareActionBusy] = useState<'gallery' | 'share' | null>(null);
  const [chartTypeDropdownOpen, setChartTypeDropdownOpen] = useState(false);
  const [indicatorsDropdownOpen, setIndicatorsDropdownOpen] = useState(false);
  const [indicatorCatFilter, setIndicatorCatFilter] = useState<
    'ALL' | 'ACTIVE' | 'Overlays' | 'Templates' | 'VolumeProfile' | 'Trend' | 'Momentum' | 'Volatility' | 'Volume'
  >('ALL');
  const [catalogRefreshing, setCatalogRefreshing] = useState(false);
  const [mobileCatalog, setMobileCatalog] = useState<readonly MobileSymbolEntry[]>(() => {
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(MOBILE_CATALOG_CACHE_KEY) : null;
      if (raw) {
        const parsed = JSON.parse(raw) as { savedAtMs?: number; items?: MobileSymbolEntry[] };
        if (
          parsed &&
          typeof parsed.savedAtMs === 'number' &&
          Date.now() - parsed.savedAtMs < MOBILE_CATALOG_CACHE_TTL_MS &&
          Array.isArray(parsed.items) &&
          parsed.items.length > MOBILE_DEFAULT_SYMBOLS.length
        ) {
          return parsed.items;
        }
      }
    } catch {
      // Ignore storage errors
    }
    return MOBILE_DEFAULT_SYMBOLS;
  });
  const [activeTool, setActiveTool] = useState<MobileDrawingToolId>('cursor');
  const [selectedDrawingId, setSelectedDrawingId] = useState<string | null>(null);
  const [drawingSettingsOpen, setDrawingSettingsOpen] = useState(false);
  const [drawingAlertModalOpen, setDrawingAlertModalOpen] = useState(false);
  const [candleSettingsOpen, setCandleSettingsOpen] = useState(false);
  const [chartSettings, setChartSettings] = useState<ChartSettings>(initial.chartSettings);
  const chartSettingsRef = useRef<ChartSettings>(chartSettings);
  chartSettingsRef.current = chartSettings;
  const [volumeBubbleSettings, setVolumeBubbleSettings] = useState<InstitutionalVolumeBubbleSettings>(
    initial.volumeBubbleSettings,
  );
  const volumeBubbleSettingsRef = useRef<InstitutionalVolumeBubbleSettings>(volumeBubbleSettings);
  volumeBubbleSettingsRef.current = volumeBubbleSettings;
  const chartOverlaysUpdatedAtRef = useRef<number>(initial.chartOverlaysUpdatedAtMs ?? 0);
  const [chartOverlaysVersion, setChartOverlaysVersion] = useState<number>(0);

  const updateChartSettings = useCallback((partial: Partial<ChartSettings>) => {
    setChartSettings((prev) => {
      const next = sanitizeChartSettings(partial, prev);
      if (hasChartOverlaySettingsDelta(prev, next)) {
        chartOverlaysUpdatedAtRef.current = Date.now();
        setChartOverlaysVersion((v) => v + 1);
      }
      return next;
    });
  }, []);

  const updateVolumeBubbleSettings = useCallback(
    (partial: Partial<InstitutionalVolumeBubbleSettings>) => {
      setVolumeBubbleSettings((prev) => {
        const next = sanitizeVolumeBubbleSettings({ ...prev, ...partial });
        if (JSON.stringify(prev) !== JSON.stringify(next)) {
          chartOverlaysUpdatedAtRef.current = Date.now();
          setChartOverlaysVersion((v) => v + 1);
        }
        return next;
      });
    },
    [],
  );

  const resetVolumeBubbleSettings = useCallback(() => {
    setVolumeBubbleSettings((prev) => {
      const next: InstitutionalVolumeBubbleSettings = {
        ...DEFAULT_VOLUME_BUBBLE_SETTINGS,
        enabled: prev.enabled,
        hidden: prev.hidden,
      };
      chartOverlaysUpdatedAtRef.current = Date.now();
      setChartOverlaysVersion((v) => v + 1);
      return next;
    });
  }, []);
  const [triggeredToast, setTriggeredToast] = useState<string | null>(null);

  // Alert creation form
  const [alertSourceKind, setAlertSourceKind] = useState<AlertSourceKind>('price');
  const [alertCondition, setAlertCondition] = useState<PriceAlertCondition>('crossing_up');
  const [alertTargetPrice, setAlertTargetPrice] = useState('');
  const [alertPeriod, setAlertPeriod] = useState('14');
  const [alertThreshold, setAlertThreshold] = useState('70');
  const [alertSoundType, setAlertSoundType] = useState<AlertSoundType>(() => {
    try {
      return normalizeAlertSoundType(localStorage.getItem('iv_mobile_alert_sound_v1'), 'bell');
    } catch {
      return 'bell';
    }
  });
  const alertSoundTypeRef = useRef<AlertSoundType>(alertSoundType);
  alertSoundTypeRef.current = alertSoundType;
  const handleSelectAlertSound = useCallback((nextSound: AlertSoundType, preview = true) => {
    setAlertSoundType(nextSound);
    try {
      localStorage.setItem('iv_mobile_alert_sound_v1', nextSound);
    } catch {
      // ignore storage errors
    }
    if (preview) {
      alertAudioManager.playChime(nextSound);
    }
  }, []);

  // Cloud Sync state
  const [cloudState, setCloudState] = useState<CloudSyncState>(() => sharedCloudSyncClient.getState());
  const [vaultReady, setVaultReady] = useState<boolean>(() => !isNativeSecureVaultAvailable());
  const [biometricStatus, setBiometricStatus] = useState<NativeBiometricStatus>({
    available: false,
    enrolled: false,
    deviceCredentialAvailable: false,
    biometryType: 'none',
    reason: 'initializing',
  });
  const [biometricAppLockEnabled, setBiometricAppLockEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem('insiderview_mobile_bio_app_lock_v1') === '1';
    } catch {
      return false;
    }
  });
  const [biometricOrderLockEnabled, setBiometricOrderLockEnabled] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('insiderview_mobile_bio_order_lock_v1');
      return saved === null ? true : saved === '1';
    } catch {
      return true;
    }
  });
  const [screenPrivacyEnabled, setScreenPrivacyEnabled] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('insiderview_mobile_screen_privacy_v1');
      return saved === null ? true : saved === '1';
    } catch {
      return true;
    }
  });
  const [menuSensitiveModalOpen, setMenuSensitiveModalOpen] = useState(false);
  const [deviceIntegrity, setDeviceIntegrity] = useState<NativeDeviceIntegrityStatus | null>(null);
  const latestUpdateSha256Ref = useRef<string | null>(null);
  const [appBiometricLocked, setAppBiometricLocked] = useState(false);
  const [biometricUnlockBusy, setBiometricUnlockBusy] = useState(false);
  const [biometricUnlockError, setBiometricUnlockError] = useState<string | null>(null);
  const [authGateNotice, setAuthGateNotice] = useState<string | null>(null);
  const backgroundedAtMsRef = useRef<number | null>(null);
  const biometricAppLockRef = useRef(biometricAppLockEnabled);
  biometricAppLockRef.current = biometricAppLockEnabled;
  const biometricAvailableRef = useRef(false);
  biometricAvailableRef.current = biometricStatus.available;
  const appBiometricLockedRef = useRef(appBiometricLocked);
  appBiometricLockedRef.current = appBiometricLocked;
  const biometricPromptInFlightRef = useRef(false);
  const coinDcxConnectBusyRef = useRef(false);
  const [workerUrlInput, setWorkerUrlInput] = useState(cloudState.serverUrl);
  const [authMode, setAuthMode] = useState<'login' | 'register' | 'otp' | 'reset'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [googlePending, setGooglePending] = useState(false);
  const [syncMsg, setSyncMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [notificationsEnabled, setNotificationsEnabled] = useState(false);
  // Default to false on native Capacitor builds until native diagnostics confirms flavor !== 'play' (prevents Play Store flash)
  const [allowCoinDcxRealTrading, setAllowCoinDcxRealTrading] = useState(() => !isNativeCapacitorApp());
  const [allowSelfUpdate, setAllowSelfUpdate] = useState(() => !isNativeCapacitorApp());
  const allowSelfUpdateRef = useRef(allowSelfUpdate);
  allowSelfUpdateRef.current = allowSelfUpdate;
  const [coinDcxLiveStatus, setCoinDcxLiveStatus] = useState<CoinDcxLiveStatus | null>(null);
  const [coinDcxLiveAccount, setCoinDcxLiveAccount] = useState<CoinDcxLiveAccount | null>(null);
  const [coinDcxLiveLoading, setCoinDcxLiveLoading] = useState(false);
  const [coinDcxLiveTabVisible, setCoinDcxLiveTabVisible] = useState(false);
  const [activeCoinDcxFuturesSpec, setActiveCoinDcxFuturesSpec] = useState<CoinDcxInstrumentSpec | null>(null);
  const [activeCoinDcxSpecLoading, setActiveCoinDcxSpecLoading] = useState(false);
  const [coinDcxLeveragePickerOpen, setCoinDcxLeveragePickerOpen] = useState(false);
  const closeNestedCoinDcxPickerRef = useRef<(() => boolean) | null>(null);
  const coinDcxFollowUpTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [coinDcxScriptLeverages, setCoinDcxScriptLeverages] = useState<
    Record<
      string,
      {
        leverage: number;
        marginCurrency: CoinDcxMarginCurrency;
        marginMode: CoinDcxMarginMode;
        maxLeverage?: number;
        updatedAtMs: number;
      }
    >
  >(() => {
    try {
      const raw = window.localStorage.getItem('insiderview_coindcx_script_lev_v1');
      if (!raw) return {};
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      const clean: Record<
        string,
        {
          leverage: number;
          marginCurrency: CoinDcxMarginCurrency;
          marginMode: CoinDcxMarginMode;
          maxLeverage?: number;
          updatedAtMs: number;
        }
      > = {};
      for (const [k, rawVal] of Object.entries(parsed as Record<string, Record<string, unknown>>)) {
        if (!rawVal || typeof rawVal !== 'object' || Array.isArray(rawVal)) continue;
        const lv = Math.round(Number(rawVal.leverage));
        const maxLv = Number(rawVal.maxLeverage);
        if (k && Number.isFinite(lv) && lv >= 1 && lv <= 200) {
          const ccy: CoinDcxMarginCurrency = rawVal.marginCurrency === 'USDT' ? 'USDT' : 'INR';
          const mm: CoinDcxMarginMode =
            ccy === 'USDT' && rawVal.marginMode === 'crossed' ? 'crossed' : 'isolated';
          clean[k.toUpperCase()] = {
            leverage: lv,
            marginCurrency: ccy,
            marginMode: mm,
            maxLeverage: Number.isFinite(maxLv) && maxLv >= 1 && maxLv <= 200 ? Math.floor(maxLv) : undefined,
            updatedAtMs: Number(rawVal.updatedAtMs) || Date.now(),
          };
        }
      }
      return clean;
    } catch {
      return {};
    }
  });
  const coinDcxRefreshSeqRef = useRef(0);
  const inFlightCoinDcxExitIdsRef = useRef<Set<string>>(new Set());
  const inFlightCoinDcxCancelIdsRef = useRef<Set<string>>(new Set());
  const inFlightCoinDcxTpSlIdsRef = useRef<Set<string>>(new Set());
  const [exitingCoinDcxPositionIds, setExitingCoinDcxPositionIds] = useState<Set<string>>(() => new Set());
  const [cancellingCoinDcxOrderIds, setCancellingCoinDcxOrderIds] = useState<Set<string>>(() => new Set());
  const [updatingCoinDcxTpSlIds, setUpdatingCoinDcxTpSlIds] = useState<Set<string>>(() => new Set());
  const [coinDcxConnectModalOpen, setCoinDcxConnectModalOpen] = useState(false);
  const [coinDcxExecutionMode, setCoinDcxExecutionMode] = useState<'PAPER' | 'LIVE'>('PAPER');
  const [pendingCoinDcxConfirm, setPendingCoinDcxConfirm] = useState<MobileCoinDcxOrderConfirmRequest | null>(null);
  const [coinDcxSubmittingOrder, setCoinDcxSubmittingOrder] = useState(false);
  const coinDcxSubmittingRef = useRef(false);
  const [mobileAppUpdate, setMobileAppUpdate] = useState<MobileUpdateCheckResult | null>(null);
  const mobileAppUpdateRef = useRef<MobileUpdateCheckResult | null>(null);
  mobileAppUpdateRef.current = mobileAppUpdate;
  const [isCheckingMobileUpdate, setIsCheckingMobileUpdate] = useState(false);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const dismissedUpdateVersionRef = useRef<string | null>(null);
  const updateDownloadInFlightRef = useRef(false);
  const [updateDownloadState, setUpdateDownloadState] = useState<MobileApkUpdateProgress | null>(null);
  const nativeVersionRef = useRef<string | undefined>(undefined);
  const latestUpdateVersionRef = useRef<string | null>(null);
  latestUpdateVersionRef.current = mobileAppUpdate?.latestVersion ?? null;
  const lastAutoUpdateCheckRef = useRef<number>(0);
  const updateStageRef = useRef<MobileApkUpdateProgress['stage']>('idle');
  updateStageRef.current = updateDownloadState?.stage ?? 'idle';

  // Track live network connectivity cleanly across Android WebView, Mobile Web & Desktop Web
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleOffline = () => {
      setIsOnline(false);
      setFeedError(null);
    };
    const handleOnline = () => {
      streamFailStreakRef.current = 0;
      clearFailedQuoteCache();
      setIsOnline(true);
      setFeedError(null);
      setOnlineReconnectTick((t) => t + 1);
    };
    const handleVisCheck = () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setIsOnline(false);
      } else if (typeof navigator !== 'undefined' && navigator.onLine === true) {
        const wasOffline = !isOnlineRef.current;
        setIsOnline(true);
        if (wasOffline) setOnlineReconnectTick((t) => t + 1);
      }
    };
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisCheck);
    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisCheck);
    };
  }, []);

  // Hydrate notification status & run automatic background release check on launch + app resume (direct builds only)
  useEffect(() => {
    let active = true;
    let updateTimer: ReturnType<typeof setTimeout> | null = null;

    const handleDiscoveredUpdate = (res: MobileUpdateCheckResult) => {
      if (!active || !allowSelfUpdateRef.current) return;
      if (!shouldReplaceDiscoveredUpdate(mobileAppUpdateRef.current, res)) return;
      mobileAppUpdateRef.current = res;
      setMobileAppUpdate(res);
      // On native Android, only trigger automatic update popups/notifications once the APK binary is actually attached
      const canAutoPrompt = !isNativeCapacitorApp() || Boolean(res.apkDownloadUrl);
      if (res.status === 'update-available' && res.latestVersion && canAutoPrompt) {
        const ver = res.latestVersion;
        if (dismissedUpdateVersionRef.current !== ver) {
          setUpdateModalOpen(true);
        }
        // Dispatch a native Android system notification once per version (zero spam)
        try {
          const notifiedKey = 'iv_mobile_notified_update_v1';
          const lastNotified = localStorage.getItem(notifiedKey);
          if (lastNotified !== ver && isNativeCapacitorApp()) {
            localStorage.setItem(notifiedKey, ver);
            void showMobileAlertNotification({
              title: `Insiderview Update v${ver} Ready`,
              body: 'Tap to download & install directly inside the app.',
              notificationId: 90215,
            }).catch(() => {});
          }
        } catch {
          // ignore storage errors
        }
      }
    };

    const runBackgroundUpdateCheck = (versionOverride?: string, force = false) => {
      if (!allowSelfUpdateRef.current) return;
      const now = Date.now();
      if (!force && now - lastAutoUpdateCheckRef.current < 60 * 1000) {
        return;
      }
      lastAutoUpdateCheckRef.current = now;
      void checkForMobileAppUpdate({
        currentVersion: versionOverride || nativeVersionRef.current,
        serverUrl: cloudState.serverUrl,
        forceRefresh: force,
      })
        .then(handleDiscoveredUpdate)
        .catch(() => {});
    };

    void getNativeRuntimeDiagnostics()
      .then((diag) => {
        if (!active) return;
        setNotificationsEnabled(diag.notificationsEnabled);
        // Fail CLOSED on native Capacitor builds: explicitly require `direct` channel for real CoinDCX & self-update
        const allowRealCdx = !diag.isNative || diag.distributionChannel === 'direct';
        const canSelfUpdate = (!diag.isNative || diag.distributionChannel === 'direct') && diag.allowSelfUpdate !== false;
        setAllowCoinDcxRealTrading(allowRealCdx);
        setAllowSelfUpdate(canSelfUpdate);
        allowSelfUpdateRef.current = canSelfUpdate;
        if (!allowRealCdx) setCoinDcxExecutionMode('PAPER');
        if (!canSelfUpdate) setUpdateModalOpen(false);
        nativeVersionRef.current = diag.versionName;
        if (diag.isNative && canSelfUpdate) {
          updateTimer = setTimeout(() => {
            runBackgroundUpdateCheck(diag.versionName, true);
          }, 3_500);
        }
      })
      .catch(() => {});

    const unsubProgress = registerNativeUpdateProgressListener((prog) => {
      if (!active) return;
      setUpdateDownloadState(prog);
    });

    const unsubAppState = registerMobileAppStateChange((isActive) => {
      if (!active || !isActive || !allowSelfUpdateRef.current) return;
      // If user just returned from Android "Allow from this source" permission screen, finish install automatically!
      if (updateStageRef.current === 'permission_required' && isNativeCapacitorApp()) {
        const curUpd = mobileAppUpdateRef.current;
        void installCachedNativeApk(
          latestUpdateVersionRef.current || curUpd?.latestVersion || undefined,
          latestUpdateSha256Ref.current || curUpd?.apkSha256 || undefined,
          { sha256Url: curUpd?.apkSha256Url, apkFileName: curUpd?.apkFileName },
        ).then((res) => {
          if (!active) return;
          if (res.ok) {
            setUpdateDownloadState({
              stage: 'installing',
              progress: 100,
              downloadedBytes: 0,
              totalBytes: 0,
            });
          } else if (res.stage === 'error' && res.error) {
            setUpdateDownloadState({
              stage: 'error',
              progress: 0,
              downloadedBytes: 0,
              totalBytes: 0,
              error: res.error,
            });
          }
        });
        return;
      }
      if (isNativeCapacitorApp()) {
        void coordinateForegroundAuthRefresh().then(() => {
          if (active && mobileAppIsActiveRef.current) {
            runBackgroundUpdateCheck(nativeVersionRef.current, true);
          }
        });
      }
    });

    return () => {
      active = false;
      if (updateTimer) clearTimeout(updateTimer);
      unsubProgress();
      unsubAppState();
    };
  }, [cloudState.serverUrl, cloudState.user?.id]);

  const showToastRef = useRef<(msg: string, durationMs?: number) => void>(() => {});

  useEffect(() => {
    if (!vaultReady || (!cloudState.token && !cloudState.refreshToken) || !cloudState.user) return;
    const serverUrl = cloudState.serverUrl;
    const deviceId = cloudState.deviceId;
    return registerNativePushTokenListener(
      (pushToken, platform) => {
        void (async () => {
          const freshToken = await sharedCloudSyncClient.ensureFreshAccessToken();
          if (!freshToken) return;
          await registerPushDeviceTokenWithCloud({
            serverUrl,
            authToken: freshToken,
            deviceId,
            pushToken,
            platform,
          });
        })();
      },
      {
        onNotificationReceived: (payload) => {
          alertAudioManager.playChime(alertSoundTypeRef.current);
          const msg = [payload.title, payload.body].filter(Boolean).join(' · ');
          if (msg) showToastRef.current(msg, 5_000);
        },
        onNotificationTapped: (payload) => {
          if (payload.instrumentId) {
            setSelectedInstrumentId(payload.instrumentId);
            setMobilePrimaryTab('chart');
            return;
          }
          if (payload.symbol) {
            const upper = payload.symbol.trim().toUpperCase();
            const found = mobileCatalogRef.current.find((s) => s.symbol.toUpperCase() === upper);
            if (found) {
              setSelectedInstrumentId(found.id);
              setMobilePrimaryTab('chart');
            }
          }
        },
      },
    );
  }, [vaultReady, cloudState.token, cloudState.refreshToken, cloudState.user, cloudState.serverUrl, cloudState.deviceId, notificationsEnabled]);

  const chartHostRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<CandlestickChartController | null>(null);
  const [chartController, setChartController] = useState<CandlestickChartController | null>(null);
  const chartTouchTapRef = useRef<{
    startX: number;
    startY: number;
    moved: boolean;
    lastTapMs: number;
    lastTapX: number;
    lastTapY: number;
    lastOpenedMs: number;
    dismissedDrawingAtMs: number;
  }>({
    startX: 0,
    startY: 0,
    moved: false,
    lastTapMs: 0,
    lastTapX: 0,
    lastTapY: 0,
    lastOpenedMs: 0,
    dismissedDrawingAtMs: 0,
  });
  const livePriceSpanRef = useRef<HTMLSpanElement | null>(null);
  const liveTickDotRef = useRef<HTMLSpanElement | null>(null);
  const candlesRef = useRef<CanonicalCandle[]>([]);
  const canvasNeedsSyncRef = useRef(false);
  const backfillAbortRef = useRef<AbortController | null>(null);
  const indicatorAlertLastValRef = useRef<Map<string, number>>(new Map());
  const nonActiveAlertCooldownRef = useRef<Map<string, number>>(new Map());
  const preserveDrawingSelectionRef = useRef(false);
  const evaluateActiveAlertsRef = useRef<(latest: CanonicalCandle, series: CanonicalCandle[]) => void>(() => {});
  const paperDrawerOpenRef = useRef(paperDrawerOpen);
  paperDrawerOpenRef.current = paperDrawerOpen;
  const drawingsRef = useRef<ChartDrawingObject[]>(drawings);
  drawingsRef.current = drawings;
  const indicatorsRef = useRef<IndicatorConfig[]>(indicators);
  indicatorsRef.current = indicators;
  const alertsRef = useRef<PriceAlertItem[]>(alerts);
  alertsRef.current = alerts;
  const favoritesRef = useRef<string[]>(favorites);
  favoritesRef.current = favorites;
  const favoritesUpdatedAtRef = useRef<number>(initial.favoritesUpdatedAtMs);
  const remoteWatchlistsRef = useRef<UserWatchlistCollection[]>([]);
  const mobileCatalogRef = useRef<readonly MobileSymbolEntry[]>(mobileCatalog);
  mobileCatalogRef.current = mobileCatalog;
  const selectedInstrumentIdRef = useRef<string>(selectedInstrumentId);
  selectedInstrumentIdRef.current = selectedInstrumentId;
  const timeframeRef = useRef<Timeframe>(timeframe);
  timeframeRef.current = timeframe;
  const chartTypeRef = useRef<ChartType>(chartType);
  chartTypeRef.current = chartType;
  const prevCloseRef = useRef<number | null>(null);
  const prevQuotePricesRef = useRef<Record<string, number>>({});
  const lastTriggeredAlertBarRef = useRef<Map<string, number>>(new Map());
  const toastTimerRef = useRef<number | null>(null);
  const oauthAbortRef = useRef(false);
  const quotesInFlightRef = useRef(false);
  const lastQuotesFetchMsRef = useRef(0);
  const backfillInFlightRef = useRef(false);
  const hasMoreHistoryRef = useRef(true);
  const activeSeriesKeyRef = useRef('');
  const isChartHydratedRef = useRef(false);
  const lastPrefChangeMsRef = useRef(1);
  const lastPrefSigRef = useRef('');
  const isApplyingRemoteCloudRef = useRef(false);
  const remoteApplySeqRef = useRef(0);
  const hasLocalDirtyRef = useRef(false);
  const pendingResyncRef = useRef(false);
  const hasCompletedFullCloudPullRef = useRef(false);
  const cloudSyncPollCountRef = useRef(0);
  const lastAutoSyncAttemptMsRef = useRef(0);
  const hasMountedSyncWatchRef = useRef(false);
  const backHandlerRef = useRef<() => boolean>(() => false);

  const handleUnlockAppWithBiometrics = useCallback(async () => {
    if (biometricPromptInFlightRef.current) return;
    biometricPromptInFlightRef.current = true;
    setBiometricUnlockBusy(true);
    setBiometricUnlockError(null);
    try {
      const res = await authenticateNativeBiometric({
        title: 'Unlock Insiderview',
        subtitle: 'Verify with Fingerprint, Face, or Device PIN',
        allowDeviceCredential: true,
      });
      if (res.authenticated) {
        triggerMobileHaptic('success', hapticsEnabled);
        setAppBiometricLocked(false);
        setBiometricUnlockError(null);
      } else {
        setBiometricUnlockError(res.errorMessage || 'Authentication cancelled.');
      }
    } finally {
      biometricPromptInFlightRef.current = false;
      setBiometricUnlockBusy(false);
    }
  }, [hapticsEnabled]);

  const handleUnlockAppRef = useRef(handleUnlockAppWithBiometrics);
  handleUnlockAppRef.current = handleUnlockAppWithBiometrics;

  // Fast Non-Blocking Cold-Start Boot:
  //  - Hydrate encrypted auth tokens from Android Keystore (~40-80ms) and only await Biometric status
  //    upfront when Biometric App Lock is enabled so the chart renders immediately (<150ms).
  //  - Never block first paint on network JWT refresh (`/api/auth/refresh`) or `/proc/self/maps`
  //    device integrity scans — run both immediately in parallel in the background!
  useEffect(() => {
    let active = true;
    void (async () => {
      const needColdStartBioCheck = Boolean(biometricAppLockRef.current);
      const [, upfrontBio] = await Promise.all([
        isNativeSecureVaultAvailable()
          ? sharedCloudSyncClient.hydrateFromNativeSecureVault()
          : Promise.resolve(false),
        needColdStartBioCheck ? getNativeBiometricStatus() : Promise.resolve(null),
      ]);
      if (!active) return;

      if (upfrontBio) {
        setBiometricStatus(upfrontBio);
      }
      const latestSt = sharedCloudSyncClient.getState();
      const hasActiveSession = Boolean(latestSt.user && (latestSt.token || latestSt.refreshToken));
      const shouldLockColdStart = Boolean(
        needColdStartBioCheck && upfrontBio?.available && hasActiveSession,
      );
      if (shouldLockColdStart) {
        setAppBiometricLocked(true);
      }
      setVaultReady(true);
      if (shouldLockColdStart) {
        // Slight delay ensures FragmentActivity window has finished first layout before BiometricPrompt opens
        window.setTimeout(() => {
          if (active && appBiometricLockedRef.current) {
            void handleUnlockAppRef.current();
          }
        }, 120);
      }

      // Non-blocking background refresh of expired short-lived JWT (revoked sessions still cleanly sign out)
      if (latestSt.refreshToken && (!latestSt.token || isMobileJwtExpired(latestSt.token))) {
        void sharedCloudSyncClient.refreshSession().catch(() => {});
      }

      // Non-blocking background biometric & anti-tamper integrity probe (never stalls cold-start splash!)
      void Promise.all([
        needColdStartBioCheck ? Promise.resolve(null) : getNativeBiometricStatus(),
        getNativeDeviceIntegrityStatus(),
      ]).then(([bgBio, integrity]) => {
        if (!active) return;
        if (bgBio) setBiometricStatus(bgBio);
        setDeviceIntegrity(integrity);
      });
    })();
    return () => {
      active = false;
    };
  }, []);

  // Auto-clear expired Cloud JWT (or silently rotate via 30-day refresh token when available!)
  const hasValidSessionToken = Boolean(
    cloudState.token && cloudState.user && !isMobileJwtExpired(cloudState.token),
  );
  const isAuthenticated = Boolean(
    hasValidSessionToken || (cloudState.user && cloudState.refreshToken),
  );

  // Tier 2 Screen-Capture Privacy (Android FLAG_SECURE + API 33+ Recents blocking):
  // - Kept ON during cold-start `!vaultReady` to eliminate boot-time flicker.
  // - Enforced whenever Biometric App Lock is active OR Screen Privacy is enabled on any
  //   sensitive screen (Login/Auth, Cloud Auth Modal, API Key Modals, Live Order Confirm,
  //   Delete Account, Live Trade tab).
  const sensitiveScreenActive = Boolean(
    !vaultReady ||
      !isAuthenticated ||
      appBiometricLocked ||
      cloudModalOpen ||
      coinDcxConnectModalOpen ||
      pendingCoinDcxConfirm ||
      menuSensitiveModalOpen ||
      (mobilePrimaryTab === 'trade' && coinDcxLiveTabVisible && Boolean(coinDcxLiveStatus?.connected)),
  );
  const biometricLockPrivacyForced = Boolean(biometricAppLockEnabled && biometricStatus.available);
  const shouldEnforceScreenPrivacy = Boolean(
    !vaultReady ||
      biometricLockPrivacyForced ||
      appBiometricLocked ||
      (screenPrivacyEnabled && sensitiveScreenActive),
  );
  const shouldBlockRecentsThumbnails = Boolean(
    !vaultReady || biometricLockPrivacyForced || appBiometricLocked || screenPrivacyEnabled,
  );
  useEffect(() => {
    void setNativeScreenPrivacy(shouldEnforceScreenPrivacy, shouldBlockRecentsThumbnails);
  }, [shouldEnforceScreenPrivacy, shouldBlockRecentsThumbnails]);

  useEffect(() => {
    if (!vaultReady || !cloudState.token || !isMobileJwtExpired(cloudState.token)) return;
    if (cloudState.refreshToken) {
      void sharedCloudSyncClient.refreshSession();
      return;
    }
    if (mobileFullscreenRef.current) {
      setMobileFullscreen(false);
      void setMobileLandscapeFullscreen(false);
    }
    sharedCloudSyncClient.logout({ skipRemoteRevoke: true });
  }, [vaultReady, cloudState.token, cloudState.refreshToken]);

  // Proactive 20-minute short-lived JWT refresh + immediate refresh on network reconnect
  useEffect(() => {
    if (!cloudState.refreshToken || !cloudState.user) return;
    const id = window.setInterval(() => {
      void sharedCloudSyncClient.ensureFreshAccessToken();
    }, 20 * 60 * 1000);
    const onOnline = () => {
      void sharedCloudSyncClient.ensureFreshAccessToken();
    };
    window.addEventListener('online', onOnline);
    return () => {
      window.clearInterval(id);
      window.removeEventListener('online', onOnline);
    };
  }, [cloudState.refreshToken, cloudState.user]);

  // Lock app on resume after >= 30s in background (single deduplicated registerMobileAppStateChange listener!)
  useEffect(() => {
    const LOCK_GRACE_MS = 30_000;
    const stopNative = registerMobileAppStateChange((isActive) => {
      mobileAppIsActiveRef.current = isActive;
      if (!isActive) {
        lastForegroundResumeAuthMsRef.current = 0;
        if (backgroundedAtMsRef.current === null) {
          backgroundedAtMsRef.current = Date.now();
        }
        return;
      }
      const bgAt = backgroundedAtMsRef.current;
      backgroundedAtMsRef.current = null;
      void coordinateForegroundAuthRefresh();
      void getNativeDeviceIntegrityStatus().then((freshIntegrity) => {
        setDeviceIntegrity(freshIntegrity);
      });
      void getNativeBiometricStatus().then((freshBio) => {
        setBiometricStatus(freshBio);
        biometricAvailableRef.current = freshBio.available;
        const latestSt = sharedCloudSyncClient.getState();
        const hasSession = Boolean(latestSt.user && (latestSt.token || latestSt.refreshToken));
        if (
          bgAt !== null &&
          Date.now() - bgAt >= LOCK_GRACE_MS &&
          biometricAppLockRef.current &&
          freshBio.available &&
          hasSession &&
          !appBiometricLockedRef.current
        ) {
          setAppBiometricLocked(true);
          window.setTimeout(() => {
            if (appBiometricLockedRef.current) {
              void handleUnlockAppRef.current();
            }
          }, 80);
        }
      });
    });
    return () => {
      stopNative();
    };
  }, []);

  useEffect(() => {
    return () => {
      if (mobileFullscreenRef.current) {
        void setMobileLandscapeFullscreen(false);
      }
    };
  }, []);

  const effectiveWorkerUrl = useMemo(
    () => (cloudState.serverUrl || DEFAULT_CLOUD_SYNC_URL).trim().replace(/\/+$/, ''),
    [cloudState.serverUrl],
  );

  const loadFullMobileCatalog = useCallback(
    async (forceRefresh = false) => {
      if (!effectiveWorkerUrl || typeof fetch !== 'function') return;
      if (forceRefresh) setCatalogRefreshing(true);
      try {
        const qs = forceRefresh ? '?refresh=true' : '';
        const r = await fetch(`${effectiveWorkerUrl}/api/market/instruments${qs}`, {
          cache: forceRefresh ? 'no-store' : 'default',
        });
        if (!r.ok) return;
        const json = (await r.json()) as { ok?: boolean; instruments?: Array<Record<string, unknown>> };
        if (!json?.ok || !Array.isArray(json.instruments) || json.instruments.length === 0) return;
        const seen = new Set<string>();
        for (const s of MOBILE_DEFAULT_SYMBOLS) {
          seen.add(s.id);
          seen.add(`${s.provider}:${s.symbol}`);
        }
        const merged: MobileSymbolEntry[] = [...MOBILE_DEFAULT_SYMBOLS];
        const deferredCdxSpot: MobileSymbolEntry[] = [];
        for (const it of json.instruments) {
          const id = String(it.id || '');
          const symbol = String(it.symbol || '').toUpperCase();
          if (!id || !symbol || seen.has(id)) continue;
          const dp = String(it.dataProvider || 'BINANCE').toUpperCase();
          const pt = String(it.productType || 'SPOT').toUpperCase();
          const provider: MobileSymbolEntry['provider'] =
            dp === 'FYERS' || dp === 'NSE'
              ? 'FYERS'
              : dp === 'EXNESS_API'
                ? 'EXNESS_API'
                : dp === 'COINDCX'
                  ? pt === 'FUTURES'
                    ? 'COINDCX_FUTURES'
                    : 'COINDCX_SPOT'
                  : pt === 'FUTURES'
                    ? 'BINANCE_FUTURES'
                    : 'BINANCE_SPOT';
          const aliasKey = `${provider}:${symbol}`;
          if (seen.has(aliasKey)) continue;
          seen.add(id);
          seen.add(aliasKey);
          const category: MobileSymbolEntry['category'] =
            provider === 'FYERS'
              ? 'INDIAN'
              : symbol === 'XAUUSD' || symbol === 'XAGUSD' || symbol === 'USOIL'
                ? 'METALS'
                : provider === 'EXNESS_API'
                  ? 'FOREX'
                  : 'CRYPTO';
          const entry: MobileSymbolEntry = {
            id,
            symbol,
            displayName: String(it.displayName || symbol),
            provider,
            productType: (pt as MobileSymbolEntry['productType']) || 'SPOT',
            category,
            pricePrecision: Number(it.pricePrecision ?? 2),
            pipSize: Number(it.pipSize ?? 0.01),
            providerPair: typeof it.providerPair === 'string' ? it.providerPair : undefined,
          };
          // Keep CoinDCX Futures ahead of CoinDCX Spot so Futures are never buried behind 960+ Spot pairs
          if (provider === 'COINDCX_SPOT') {
            deferredCdxSpot.push(entry);
          } else {
            merged.push(entry);
          }
        }
        if (deferredCdxSpot.length > 0) {
          merged.push(...deferredCdxSpot);
        }
        setMobileCatalog((prev) => {
          const customOpts = prev.filter((s) => s.productType === 'OPTIONS' && !seen.has(s.id));
          return customOpts.length > 0 ? [...merged, ...customOpts] : merged;
        });
        try {
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem(
              MOBILE_CATALOG_CACHE_KEY,
              JSON.stringify({ savedAtMs: Date.now(), items: merged }),
            );
          }
        } catch {
          // Ignore quota errors
        }
      } catch {
        // Silent retry on next open
      } finally {
        if (forceRefresh) setCatalogRefreshing(false);
      }
    },
    [effectiveWorkerUrl],
  );

  useEffect(() => {
    // When cached catalog is already loaded from localStorage, defer the full 600-symbol
    // background catalog refresh so the initial chart OHLC paint wins 100% of startup CPU/network.
    if (mobileCatalogRef.current.length > MOBILE_DEFAULT_SYMBOLS.length) {
      const timer = window.setTimeout(() => {
        void loadFullMobileCatalog(false);
      }, 2_500);
      return () => window.clearTimeout(timer);
    }
    void loadFullMobileCatalog(false);
    return undefined;
  }, [loadFullMobileCatalog]);

  const activeSymbol: MobileSymbolEntry = useMemo(() => {
    const customMatch = customOptionSymbols.find(
      (s) => s.id === selectedInstrumentId || isSameInstrumentId(s.id, selectedInstrumentId),
    );
    if (customMatch) return customMatch;
    const catMatch = mobileCatalog.find(
      (s) => s.id === selectedInstrumentId || isSameInstrumentId(s.id, selectedInstrumentId),
    );
    if (catMatch) return catMatch;
    const parsedOpt = parseMobileOptionInstrumentId(selectedInstrumentId);
    if (parsedOpt) {
      return buildMobileOptionSymbolEntry({
        provider: parsedOpt.provider,
        underlying: parsedOpt.underlying,
        expiry: parsedOpt.expiry,
        strike: parsedOpt.strike,
        side: parsedOpt.side,
        lotSize: parsedOpt.provider === 'NSE' ? getIndianLotSize(parsedOpt.underlying, true) : 1,
        ltp: 100,
        iv: parsedOpt.provider === 'COINDCX' ? 55 : 16,
      });
    }
    return MOBILE_DEFAULT_SYMBOLS[0];
  }, [customOptionSymbols, mobileCatalog, selectedInstrumentId]);
  const activeSymbolRef = useRef<MobileSymbolEntry>(activeSymbol);
  activeSymbolRef.current = activeSymbol;

  const activeOrderSizing = useMemo(
    () => getMobileSymbolOrderSizing(activeSymbol, liveActiveQuote?.price ?? watchlistQuotes[activeSymbol.id]?.price ?? null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeSymbol.id, activeSymbol.provider, activeSymbol.productType, activeSymbol.optionMeta?.lotSize],
  );

  useEffect(() => {
    const defSizing = getMobileSymbolOrderSizing(
      activeSymbolRef.current,
      watchlistQuotesRef.current[activeSymbolRef.current.id]?.price ?? null,
    );
    setMobileOrderQty(defSizing.defaultQty);
    setMobileOrderQtyText(formatMobileOrderQtyDisplay(defSizing.defaultQty, defSizing));
    setDraftOrderPlan(null);
    setChartDepthSheetOpen(false);
    setCoinDcxLeveragePickerOpen(false);
    if (!coinDcxSubmittingRef.current) {
      setPendingCoinDcxConfirm(null);
    }
  }, [selectedInstrumentId]);

  const isMarketOpen = useMemo(
    () => isMobileMarketOpen(activeSymbol),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeSymbol, marketClockTick],
  );
  const isMarketOpenRef = useRef<boolean>(isMarketOpen);
  isMarketOpenRef.current = isMarketOpen;

  useEffect(() => {
    const id = window.setInterval(() => setMarketClockTick((n) => n + 1), 30_000);
    return () => window.clearInterval(id);
  }, []);

  // Reset any imperative tick color/glow immediately when symbol, market-session, or online state changes
  useEffect(() => {
    const span = livePriceSpanRef.current;
    const dot = liveTickDotRef.current;
    if (!isOnline || !isMarketOpen) {
      if (span) {
        span.style.color = appTheme === 'light' ? '#64748B' : '#94A3B8';
        span.style.textShadow = 'none';
      }
      if (dot) {
        dot.style.backgroundColor = '#64748B';
        dot.style.boxShadow = 'none';
      }
    } else if (span) {
      span.style.textShadow = 'none';
    }
  }, [activeSymbol.id, isMarketOpen, isOnline, appTheme]);

  useEffect(() => {
    setSymbolPickerLimit(150);
  }, [symbolQuery, symbolExchangeFilter, symbolPickerOpen]);

  // Theme palette tokens (exact Insiderview Dark, Light, Midnight OLED & Nebula Cosmic Indigo themes)
  const isLight = appTheme === 'light';
  const isMidnight = appTheme === 'midnight';
  const isNebula = appTheme === 'nebula';
  const P = useMemo(
    () => ({
      bg: isLight ? '#FFFFFF' : isNebula ? '#060917' : isMidnight ? '#05070C' : '#11151E',
      surface: isLight ? '#FFFFFF' : isNebula ? '#090D1F' : isMidnight ? '#080B11' : '#141924',
      surfaceAlt: isLight ? '#F2F2F2' : isNebula ? '#10162E' : isMidnight ? '#101520' : '#191F2D',
      inputBg: isLight ? '#FFFFFF' : isNebula ? '#070B1C' : isMidnight ? '#080B11' : '#141924',
      border: isLight ? '#EBEBEB' : isNebula ? '#1B2342' : isMidnight ? '#171D2B' : '#202636',
      borderStrong: isLight ? '#D6D6D6' : isNebula ? '#28335C' : isMidnight ? '#242D40' : '#2A3245',
      text: isLight ? '#0F0F0F' : isNebula ? '#BAC5E2' : isMidnight ? '#B6C0D2' : '#B8BCC7',
      textStrong: isLight ? '#000000' : isNebula ? '#E5ECFF' : isMidnight ? '#E5EBF5' : '#E8EBF2',
      muted: isLight ? '#787B86' : isNebula ? '#7C89AC' : isMidnight ? '#7A869E' : '#7D8393',
      accent: isNebula ? '#7C5CFF' : '#2962FF',
      accentSoft: isLight ? '#E3EFFD' : isNebula ? 'rgba(124, 92, 255, 0.24)' : 'rgba(41, 98, 255, 0.22)',
      accentText: isLight ? '#2962FF' : isNebula ? '#A78BFA' : '#5B9CF6',
      green: isNebula ? '#36D6B8' : '#089981',
      red: isNebula ? '#F87185' : '#F23645',
      legendBg: isLight
        ? 'rgba(255, 255, 255, 0.94)'
        : isNebula
          ? 'rgba(6, 9, 23, 0.90)'
          : isMidnight
            ? 'rgba(5, 7, 12, 0.88)'
            : 'rgba(9, 12, 18, 0.88)',
      dangerText: isLight ? '#F23645' : isNebula ? '#F87185' : '#FCA5A5',
      warningText: isLight ? '#D97706' : '#F59E0B',
      infoIcon: isLight ? '#0284C7' : isNebula ? '#22D3EE' : '#38BDF8',
    }),
    [isLight, isMidnight, isNebula],
  );

  const bottomSheetSwipe = useSheetSwipeDismiss(() => setActiveSheet('none'), {
    resetKey: activeSheet,
    onWillDismiss: () => triggerMobileHaptic('light', hapticsEnabled),
  });
  const indicatorsSheetSwipe = useSheetSwipeDismiss(() => setIndicatorsDropdownOpen(false), {
    resetKey: indicatorsDropdownOpen,
    onWillDismiss: () => triggerMobileHaptic('light', hapticsEnabled),
  });

  // Responsive viewport listener + orientation/keyboard resize + Ctrl+K / Escape shortcuts
  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    vv?.addEventListener('resize', onResize);

    const onKeyDown = (ev: KeyboardEvent) => {
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'k') {
        ev.preventDefault();
        setSymbolPickerOpen((o) => !o);
      } else if (ev.key === 'Escape') {
        setSymbolPickerOpen(false);
        setIndicatorsModalOpen(false);
        setCloudModalOpen(false);
        setActiveTool('cursor');
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
      vv?.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', onKeyDown);
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
      oauthAbortRef.current = true;
    };
  }, []);

  const showToast = useCallback((msg: string, durationMs = 5_000) => {
    setTriggeredToast(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setTriggeredToast((curr) => (curr === msg ? null : curr));
    }, durationMs);
  }, []);
  showToastRef.current = showToast;

  const handleDirectInAppUpdate = useCallback(() => {
    if (!allowSelfUpdateRef.current) return;
    if (updateDownloadInFlightRef.current) return;
    triggerMobileHaptic('success', hapticsEnabled);
    if (!isNativeCapacitorApp()) {
      void triggerWebAppReloadForUpdate();
      return;
    }

    updateDownloadInFlightRef.current = true;
    const startNativeDownload = async () => {
      try {
      // Always verify we have the single absolute latest release right before downloading
      // so a popup that sat open across multiple releases jumps straight to the newest APK.
      let activeUpdate = mobileAppUpdateRef.current;
      const checkedAgeMs = activeUpdate?.checkedAtIso
        ? Date.now() - Date.parse(activeUpdate.checkedAtIso)
        : Number.POSITIVE_INFINITY;
      if (!activeUpdate?.apkDownloadUrl || !Number.isFinite(checkedAgeMs) || checkedAgeMs > 30_000) {
        try {
          const fresh = await checkForMobileAppUpdate({
            currentVersion: nativeVersionRef.current,
            serverUrl: cloudState.serverUrl,
            forceRefresh: true,
          });
          if (fresh.status === 'up-to-date') {
            mobileAppUpdateRef.current = fresh;
            setMobileAppUpdate(fresh);
            setUpdateModalOpen(false);
            showToast(`You are already on the latest version (v${fresh.currentVersion}).`, 3_000);
            return;
          }
          if (fresh.status === 'update-available' && fresh.apkDownloadUrl) {
            if (shouldReplaceDiscoveredUpdate(activeUpdate, fresh)) {
              activeUpdate = fresh;
              mobileAppUpdateRef.current = fresh;
              setMobileAppUpdate(fresh);
            }
          }
        } catch {
          // Proceed with the currently discovered update metadata if refresh fails offline
        }
      }

      const targetUrl = activeUpdate?.apkDownloadUrl;
      const targetVer = activeUpdate?.latestVersion || undefined;
      if (!targetUrl) {
        const fallbackUrl = activeUpdate?.releaseUrl;
        if (fallbackUrl) {
          void openNativeExternalBrowser(fallbackUrl);
        }
        return;
      }
      setUpdateModalOpen(true);
      if (supportsNativeInAppApkUpdate()) {
        setUpdateDownloadState({
          stage: 'downloading',
          progress: 1,
          downloadedBytes: 0,
          totalBytes: activeUpdate?.apkSizeBytes || 0,
        });
        const expectedSha256 = await resolveExpectedApkSha256(activeUpdate);
        latestUpdateSha256Ref.current = expectedSha256;
        const res = await downloadAndInstallNativeApk(targetUrl, targetVer, expectedSha256, {
          sha256Url: activeUpdate?.apkSha256Url,
          apkFileName: activeUpdate?.apkFileName,
        });
        if (res.stage === 'permission_required') {
          setUpdateDownloadState({
            stage: 'permission_required',
            progress: 100,
            downloadedBytes: res.downloadedBytes || activeUpdate?.apkSizeBytes || 0,
            totalBytes: res.downloadedBytes || activeUpdate?.apkSizeBytes || 0,
          });
        } else if (res.stage === 'installing' && res.ok) {
          setUpdateDownloadState({
            stage: 'installing',
            progress: 100,
            downloadedBytes: res.downloadedBytes || activeUpdate?.apkSizeBytes || 0,
            totalBytes: res.downloadedBytes || activeUpdate?.apkSizeBytes || 0,
          });
        } else if (res.stage === 'unsupported') {
          setUpdateDownloadState(null);
          void openNativeExternalBrowser(targetUrl);
          showToast('Opening signed APK installer…', 3_500);
        } else if (!res.ok) {
          setUpdateDownloadState({
            stage: 'error',
            progress: 0,
            downloadedBytes: 0,
            totalBytes: 0,
            error: res.error || 'In-app update failed. Please try again.',
          });
        }
      } else {
        void openNativeExternalBrowser(targetUrl);
        showToast('Opening signed APK installer…', 3_500);
      }
      } finally {
        updateDownloadInFlightRef.current = false;
      }
    };

    void startNativeDownload();
  }, [cloudState.serverUrl, hapticsEnabled, showToast]);

  // Debounced workspace persistence (400ms) with flush on pagehide/beforeunload/background
  const workspaceSnapshotForPersist = useMemo(
    () => ({
      instrumentId: selectedInstrumentId,
      timeframe,
      customTimeframes,
      customTimeframesUpdatedAtMs: customTimeframesUpdatedAtRef.current,
      chartType,
      theme: appTheme,
      drawings,
      drawingTemplates,
      indicators,
      indicatorTemplates,
      indicatorTemplatesUpdatedAtMs: indicatorTemplatesUpdatedAtRef.current,
      indicatorTemplateDeletedIds: indicatorTemplateDeletedIdsRef.current,
      chartOverlaysUpdatedAtMs: chartOverlaysUpdatedAtRef.current,
      alerts,
      paperEquity,
      paperWallets,
      activePaperAccountId,
      paperAccountsUpdatedAtMs: paperAccountsUpdatedAtRef.current,
      paperPositions,
      pendingOrders,
      closedTrades,
      customOptionSymbols: customOptionSymbols.slice(0, 24),
      favorites,
      favoritesUpdatedAtMs: favoritesUpdatedAtRef.current,
      showMobileVolumeProfile,
      vpConfig,
      quickTradeCollapsed,
      hapticsEnabled,
      chartSettings,
      volumeBubbleSettings,
    }),
    [
      selectedInstrumentId,
      timeframe,
      customTimeframes,
      chartType,
      appTheme,
      drawings,
      drawingTemplates,
      indicators,
      indicatorTemplates,
      chartOverlaysVersion,
      alerts,
      paperEquity,
      paperWallets,
      activePaperAccountId,
      paperPositions,
      pendingOrders,
      closedTrades,
      customOptionSymbols,
      favorites,
      showMobileVolumeProfile,
      vpConfig,
      quickTradeCollapsed,
      hapticsEnabled,
      chartSettings,
      volumeBubbleSettings,
    ],
  );
  const workspacePersistRef = useRef(workspaceSnapshotForPersist);
  workspacePersistRef.current = workspaceSnapshotForPersist;

  useEffect(() => {
    const flushNow = () => {
      try {
        localStorage.setItem(LOCAL_MOBILE_STATE_KEY, JSON.stringify(workspacePersistRef.current));
      } catch {
        // Non-fatal
      }
    };
    const timer = window.setTimeout(flushNow, 400);
    const onHide = () => {
      window.clearTimeout(timer);
      flushNow();
    };
    window.addEventListener('pagehide', onHide);
    window.addEventListener('beforeunload', onHide);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pagehide', onHide);
      window.removeEventListener('beforeunload', onHide);
    };
  }, [workspaceSnapshotForPersist]);

  // Sync Android/PWA status bar color with active theme
  useEffect(() => {
    syncMobileStatusBarTheme(appTheme);
  }, [appTheme]);

  // Handle Android hardware Back button cleanly via ref-backed single listener
  backHandlerRef.current = () => {
    if (appBiometricLockedRef.current) {
      return true;
    }
    if (chartShareSheet) {
      if (!chartShareActionBusy) setChartShareSheet(null);
      return true;
    }
    if (closeNestedCoinDcxPickerRef.current?.()) {
      return true;
    }
    if (coinDcxLeveragePickerOpen) {
      setCoinDcxLeveragePickerOpen(false);
      return true;
    }
    if (pendingCoinDcxConfirm) {
      if (!coinDcxSubmittingRef.current) setPendingCoinDcxConfirm(null);
      return true;
    }
    if (coinDcxConnectModalOpen) {
      if (!coinDcxConnectBusyRef.current) setCoinDcxConnectModalOpen(false);
      return true;
    }
    if (updateModalOpen) {
      if (mobileAppUpdateRef.current?.latestVersion) {
        dismissedUpdateVersionRef.current = mobileAppUpdateRef.current.latestVersion;
      }
      setUpdateModalOpen(false);
      return true;
    }
    if (draftOrderPlan) {
      setDraftOrderPlan(null);
      return true;
    }
    if (chartDepthSheetOpen) {
      setChartDepthSheetOpen(false);
      return true;
    }
    if (drawingAlertModalOpen) {
      setDrawingAlertModalOpen(false);
      return true;
    }
    if (drawingSettingsOpen) {
      setDrawingSettingsOpen(false);
      return true;
    }
    if (candleSettingsOpen) {
      setCandleSettingsOpen(false);
      return true;
    }
    if (indicatorsModalOpen) {
      setIndicatorsModalOpen(false);
      return true;
    }
    if (cloudModalOpen) {
      setCloudModalOpen(false);
      return true;
    }
    if (paperDrawerOpen) {
      setPaperDrawerOpen(false);
      return true;
    }
    if (timeframeDropdownOpen) {
      setTimeframeDropdownOpen(false);
      return true;
    }
    if (chartTypeDropdownOpen) {
      setChartTypeDropdownOpen(false);
      return true;
    }
    if (indicatorsDropdownOpen) {
      setIndicatorsDropdownOpen(false);
      return true;
    }
    if (symbolPickerOpen) {
      setSymbolPickerOpen(false);
      return true;
    }
    if (activeSheet !== 'none') {
      setActiveSheet('none');
      return true;
    }
    if (mobileFullscreen) {
      setMobileFullscreen(false);
      void setMobileLandscapeFullscreen(false);
      return true;
    }
    if (mobilePrimaryTab !== 'chart') {
      setMobilePrimaryTab('chart');
      return true;
    }
    return false;
  };

  useEffect(() => {
    return registerAndroidHardwareBack(() => backHandlerRef.current());
  }, []);

  // Re-measure chart container & replay missed live bars when returning to Chart tab, Fullscreen, or Foreground
  useEffect(() => {
    const syncChartCanvas = () => {
      const visibleNow =
        isDesktopWebRef.current || mobileFullscreenRef.current || mobilePrimaryTabRef.current === 'chart';
      if (!visibleNow || (typeof document !== 'undefined' && document.hidden)) return;
      const el = chartHostRef.current;
      const ctrl = controllerRef.current;
      if (el && ctrl) {
        const w = Math.floor(el.clientWidth);
        const h = Math.floor(el.clientHeight);
        if (w > 20 && h > 20) ctrl.resize(w, h);
        if (canvasNeedsSyncRef.current && candlesRef.current.length > 0) {
          canvasNeedsSyncRef.current = false;
          const sym = activeSymbolRef.current;
          const prevRange = ctrl.getVisibleLogicalRange();
          ctrl.setCandles(candlesRef.current, {
            pricePrecision: sym.pricePrecision,
            pipSize: sym.pipSize,
            chartType: chartTypeRef.current,
            initialLogicalRange: prevRange ?? null,
          });
          ctrl.setIndicators(indicatorsRef.current, sym.provider);
        }
      }
    };

    const rafId = window.requestAnimationFrame(syncChartCanvas);
    const onVis = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        window.requestAnimationFrame(syncChartCanvas);
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVis);
    }
    return () => {
      window.cancelAnimationFrame(rafId);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVis);
      }
    };
  }, [isDesktopWeb, mobilePrimaryTab, mobileFullscreen, isAuthenticated, vaultReady, appBiometricLocked]);

  // Always keep TradingView-style silent automatic 3-platform Cloud Sync enabled (deferred until Keystore hydrated!)
  useEffect(() => {
    return sharedCloudSyncClient.subscribe((next) => {
      setCloudState(next);
      setWorkerUrlInput(next.serverUrl);
    });
  }, []);

  useEffect(() => {
    if (vaultReady && !sharedCloudSyncClient.getState().autoSyncEnabled) {
      sharedCloudSyncClient.setAutoSyncEnabled(true);
    }
  }, [vaultReady]);

  // Pre-fill email when opened from Desktop Mobile QR Code (`?email=...`)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const params = new URLSearchParams(window.location.search);
      const qrEmail = (params.get('email') || '').trim().toLowerCase();
      if (qrEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(qrEmail)) {
        const currentCloudEmail = sharedCloudSyncClient.getState().user?.email?.trim().toLowerCase();
        if (currentCloudEmail !== qrEmail) {
          setEmail(qrEmail);
          if (!isNativeCapacitorApp() && window.innerWidth >= DESKTOP_BREAKPOINT_PX) {
            setCloudModalOpen(true);
          }
        }
        params.delete('email');
        const cleanQuery = params.toString();
        const nextUrl = `${window.location.pathname}${cleanQuery ? `?${cleanQuery}` : ''}${window.location.hash}`;
        window.history.replaceState(null, '', nextUrl);
      }
    } catch {
      // Non-fatal query parsing fallback
    }
  }, []);

  // Refresh Watchlist live quotes immediately on launch + every 5s when Watchlist/Scanner/Trade is open
  // Uses bulk `/api/market/tickers` so ALL symbols have live Last + % Change without clicking!
  const buildLiveQuoteTargets = useCallback((): readonly MobileSymbolEntry[] => {
    return mobileCatalog.length > 0 ? mobileCatalog : MOBILE_DEFAULT_SYMBOLS;
  }, [mobileCatalog]);

  const buildVisibleQuoteOptions = useCallback(() => {
    const isListScreen = isDesktopWebRef.current
      ? rightDockOpen
      : mobilePrimaryTabRef.current === 'watchlist' ||
        mobilePrimaryTabRef.current === 'scanner' ||
        mobilePrimaryTabRef.current === 'trade';
    const activeAlertIds = alertsRef.current
      .filter((a) => a.status === 'ACTIVE')
      .map((a) => a.instrumentId);
    const catalog = mobileCatalogRef.current;
    const visibleIds = Array.from(
      new Set<string>([
        activeSymbolRef.current.id,
        ...favoritesRef.current,
        ...paperPositions.map((p) => p.instrumentId),
        ...activeAlertIds,
        ...catalog.slice(0, 60).map((s) => s.id),
      ]),
    );
    const authToken = cloudState.token;
    if (isListScreen) {
      return { visibleEntryIds: visibleIds, authToken };
    }
    const scopes = new Set<'CRYPTO' | 'FOREX' | 'NSE'>(['CRYPTO']);
    for (const id of visibleIds) {
      const up = id.toUpperCase();
      if (up.startsWith('FYERS:') || up.startsWith('NSE:') || up.startsWith('NSE_OPT:') || up.startsWith('BSE')) {
        scopes.add('NSE');
      } else if (up.startsWith('EXNESS:') || up.startsWith('SWISSQUOTE:') || up.startsWith('FOREX:')) {
        scopes.add('FOREX');
      }
    }
    return { visibleEntryIds: visibleIds, scopes: Array.from(scopes), authToken };
  }, [rightDockOpen, paperPositions, cloudState.token]);

  const buildWatchlistProtectedQuoteKeys = useCallback((): string[] => {
    const catalog = mobileCatalogRef.current;
    const keys: string[] = [
      activeSymbolRef.current.id,
      ...favoritesRef.current,
      ...paperPositionsRef.current.map((p) => p.instrumentId),
      ...pendingOrdersRef.current.map((o) => o.instrumentId),
    ];
    for (const s of catalog.slice(0, 260)) {
      keys.push(s.id);
    }
    let nseCount = 0;
    let cdxFutCount = 0;
    let fxCount = 0;
    for (const s of catalog) {
      if (s.category === 'INDIAN' && nseCount < 80) {
        keys.push(s.id);
        nseCount += 1;
      } else if (s.provider === 'COINDCX_FUTURES' && cdxFutCount < 60) {
        keys.push(s.id);
        cdxFutCount += 1;
      } else if (s.provider === 'EXNESS_API' && fxCount < 40) {
        keys.push(s.id);
        fxCount += 1;
      }
      if (nseCount >= 80 && cdxFutCount >= 60 && fxCount >= 40) break;
    }
    return keys;
  }, []);

  const refreshWatchlistQuotesNow = useCallback(
    async (force = false) => {
      if (quotesInFlightRef.current) return;
      const now = Date.now();
      if (!force && now - lastQuotesFetchMsRef.current < 4_000) return;
      quotesInFlightRef.current = true;
      lastQuotesFetchMsRef.current = now;
      try {
        const q = await fetchWatchlistLiveQuotes(
          buildLiveQuoteTargets(),
          effectiveWorkerUrl,
          undefined,
          buildVisibleQuoteOptions(),
        );
        if (Object.keys(q).length > 0) {
          setWatchlistQuotes((prev) =>
            pruneRecordWithPriorityKeys({ ...prev, ...q }, 4_500, buildWatchlistProtectedQuoteKeys()),
          );
        }
      } catch {
        // Silent retry
      } finally {
        quotesInFlightRef.current = false;
      }
    },
    [buildLiveQuoteTargets, buildVisibleQuoteOptions, buildWatchlistProtectedQuoteKeys, effectiveWorkerUrl],
  );

  useEffect(() => {
    if (!isAuthenticated) return;
    let cancelled = false;
    const isWatchlistVisible = isDesktopWeb
      ? rightDockOpen
      : mobilePrimaryTab === 'watchlist' ||
        mobilePrimaryTab === 'scanner' ||
        mobilePrimaryTab === 'trade';
    const run = async () => {
      if (quotesInFlightRef.current) return;
      const now = Date.now();
      if (now - lastQuotesFetchMsRef.current < 4_000) return;
      quotesInFlightRef.current = true;
      lastQuotesFetchMsRef.current = now;
      try {
        const q = await fetchWatchlistLiveQuotes(
          buildLiveQuoteTargets(),
          effectiveWorkerUrl,
          undefined,
          buildVisibleQuoteOptions(),
        );
        if (!cancelled && Object.keys(q).length > 0) {
          setWatchlistQuotes((prev) =>
            pruneRecordWithPriorityKeys({ ...prev, ...q }, 4_500, buildWatchlistProtectedQuoteKeys()),
          );
        }
      } catch {
        // Silent retry
      } finally {
        quotesInFlightRef.current = false;
      }
    };
    let initialQuoteTimer: number | null = null;
    if (isWatchlistVisible) {
      void run();
    } else {
      // Landing on Chart tab: let main chart OHLC fetch & first canvas paint finish before bulk 60-symbol quotes
      initialQuoteTimer = window.setTimeout(() => {
        initialQuoteTimer = null;
        if (!cancelled && !document.hidden && mobileAppIsActiveRef.current) void run();
      }, 900);
    }
    const pollMs = isWatchlistVisible ? 5_000 : 25_000;
    const timer = window.setInterval(() => {
      if (!document.hidden && mobileAppIsActiveRef.current) void run();
    }, pollMs);
    const stopAppState = registerMobileAppStateChange((isActive) => {
      mobileAppIsActiveRef.current = isActive;
      if (isActive && !cancelled) {
        void coordinateForegroundAuthRefresh().then(() => {
          if (!cancelled && mobileAppIsActiveRef.current) void run();
        });
      }
    });
    return () => {
      cancelled = true;
      if (initialQuoteTimer !== null) window.clearTimeout(initialQuoteTimer);
      window.clearInterval(timer);
      stopAppState();
    };
  }, [isAuthenticated, isDesktopWeb, rightDockOpen, mobilePrimaryTab, buildLiveQuoteTargets, buildVisibleQuoteOptions, buildWatchlistProtectedQuoteKeys, effectiveWorkerUrl, coordinateForegroundAuthRefresh]);

  // Infinite Left-Scroll Historical Candle Backfill (zero viewport jump!)
  const loadOlderHistory = useCallback(async () => {
    if (backfillInFlightRef.current || !hasMoreHistoryRef.current) return;
    const current = candlesRef.current;
    if (current.length === 0 || current.length >= MAX_LOADED_CANDLES) return;

    const earliest = current[0];
    const requestKey = activeSeriesKeyRef.current;
    const sym = activeSymbolRef.current;
    backfillAbortRef.current?.abort();
    const backfillCtrl = new AbortController();
    backfillAbortRef.current = backfillCtrl;
    backfillInFlightRef.current = true;
    setBackfillingHistory(true);

    try {
      const olderRes = await fetchMobileOhlcCandles(
        sym,
        timeframe,
        effectiveWorkerUrl,
        BACKFILL_CHUNK_LIMIT,
        undefined,
        earliest.openTimeMs - 1,
        backfillCtrl.signal,
      );
      // Guard against stale async completion after user switched symbol/timeframe
      if (backfillCtrl.signal.aborted || activeSeriesKeyRef.current !== requestKey) return;

      const latestCurrent = candlesRef.current;
      const prevEarliestMs = latestCurrent.length > 0 ? latestCurrent[0].openTimeMs : earliest.openTimeMs;
      const { merged: rawMerged } = mergeAndDedupeCandles(
        olderRes.candles,
        latestCurrent,
        MAX_LOADED_CANDLES,
        { timeframe, instrumentId: sym.id },
      );
      const merged = sanitizeAndAlignMobileCandles(rawMerged, sym, timeframe);
      // Measure actual prepended count AFTER sanitization so logical range shift is exact
      let actualPrependedCount = 0;
      for (const bar of merged) {
        if (bar.openTimeMs < prevEarliestMs) actualPrependedCount += 1;
        else break;
      }

      if (actualPrependedCount <= 0) {
        hasMoreHistoryRef.current = false;
        setHasMoreHistory(false);
        return;
      }

      const ctrl = controllerRef.current;
      const prevRange = ctrl?.getVisibleLogicalRange() ?? null;
      candlesRef.current = [...merged];
      setCandles([...merged]);
      ctrl?.setCandles(merged, {
        pricePrecision: sym.pricePrecision,
        pipSize: sym.pipSize,
        chartType: chartTypeRef.current,
        initialLogicalRange: prevRange
          ? { from: prevRange.from + actualPrependedCount, to: prevRange.to + actualPrependedCount }
          : null,
      });
      ctrl?.setIndicators(indicatorsRef.current, sym.provider);
      void saveCachedWebCandles(sym.id, timeframe, merged);
    } catch {
      // Non-fatal backfill retry on next scroll
    } finally {
      if (activeSeriesKeyRef.current === requestKey) {
        backfillInFlightRef.current = false;
        setBackfillingHistory(false);
      }
    }
  }, [timeframe, effectiveWorkerUrl]);

  const loadOlderHistoryRef = useRef(loadOlderHistory);
  loadOlderHistoryRef.current = loadOlderHistory;

  // Mount production CandlestickChartController whenever the chart host is actually rendered
  // (after native Keystore vault hydration AND when Biometric App Lock is unlocked!)
  useEffect(() => {
    if (!isAuthenticated || !vaultReady || appBiometricLocked) return;
    const el = chartHostRef.current;
    if (!el) return;
    const sym = activeSymbolRef.current;
    const ctrl = new CandlestickChartController({
      container: el,
      chartType: chartTypeRef.current,
      appTheme,
      pricePrecision: sym.pricePrecision,
      pipSize: sym.pipSize,
      compactPriceScale: !isDesktopWebRef.current,
      settings: chartSettings,
      onCrosshairMove: (l) => {
        if (isDesktopWebRef.current) setLegend(l);
      },
    });
    controllerRef.current = ctrl;
    setChartController(ctrl);

    const initW = Math.floor(el.clientWidth);
    const initH = Math.floor(el.clientHeight);
    if (initW > 20 && initH > 20) {
      ctrl.resize(initW, initH);
    }
    ctrl.setIndicators(indicatorsRef.current, sym.provider);
    if (candlesRef.current.length > 0) {
      const bars = candlesRef.current;
      const visibleCount = Math.min(Math.max(bars.length, 24), 58);
      const rightPad = Math.max(4, Math.min(8, Math.round(visibleCount * 0.1)));
      ctrl.setCandles(bars, {
        pricePrecision: sym.pricePrecision,
        pipSize: sym.pipSize,
        chartType: chartTypeRef.current,
        initialLogicalRange: {
          from: Math.max(0, bars.length - visibleCount),
          to: bars.length - 1 + rightPad,
        },
        forceInitialLogicalRange: true,
      });
      ctrl.resetPriceScale();
    }

    // Trigger infinite left-scroll historical backfill ONLY after initial chart view settles and user pans near bar 0
    const unsubRange = ctrl.subscribeVisibleRangeChange((range) => {
      if (
        isChartHydratedRef.current &&
        range &&
        Number.isFinite(range.from) &&
        range.from < 15 &&
        range.from > -40 &&
        candlesRef.current.length >= 60
      ) {
        void loadOlderHistoryRef.current();
      }
    });

    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.floor(entry.contentRect.width);
        const h = Math.floor(entry.contentRect.height);
        if (w > 20 && h > 20) ctrl.resize(w, h);
      }
    });
    ro.observe(el);

    return () => {
      unsubRange();
      ro.disconnect();
      ctrl.destroy();
      controllerRef.current = null;
      setChartController(null);
    };
  }, [isAuthenticated, vaultReady, appBiometricLocked]);

  // Sync theme, chartType & indicators to controller
  useEffect(() => {
    controllerRef.current?.setAppTheme(appTheme);
  }, [appTheme]);

  useEffect(() => {
    controllerRef.current?.setChartType(chartType);
  }, [chartType]);

  useEffect(() => {
    controllerRef.current?.setIndicators(indicators, activeSymbol.provider);
  }, [indicators, activeSymbol.provider]);

  useEffect(() => {
    controllerRef.current?.applySettings(chartSettings);
  }, [chartSettings]);

  useEffect(() => {
    controllerRef.current?.setCompactPriceScale(!isDesktopWeb);
  }, [isDesktopWeb]);

  useEffect(() => {
    if (!selectedDrawingId) {
      setDrawingSettingsOpen(false);
      setDrawingAlertModalOpen(false);
    }
  }, [selectedDrawingId]);

  useEffect(() => {
    if (preserveDrawingSelectionRef.current) {
      preserveDrawingSelectionRef.current = false;
      return;
    }
    setSelectedDrawingId(null);
    setDrawingSettingsOpen(false);
    setDrawingAlertModalOpen(false);
  }, [selectedInstrumentId]);

  useEffect(() => {
    if (activeTool !== 'cursor' && activeTool !== 'crosshair') {
      setSelectedDrawingId(null);
      setDrawingSettingsOpen(false);
      setDrawingAlertModalOpen(false);
    }
  }, [activeTool]);

  // Evaluate active price, trendline & indicator alerts on every live candle update (pure & StrictMode-safe)
  const evaluateActiveAlerts = useCallback(
    (latest: CanonicalCandle, series: CanonicalCandle[]) => {
      const prevPx = prevCloseRef.current;
      prevCloseRef.current = latest.close;
      if (prevPx === null || !Number.isFinite(latest.close)) return;

      const curr = alertsRef.current;
      if (curr.length === 0) return;

      let changed = false;
      const toasts: string[] = [];
      let triggeredSound: AlertSoundType | null = null;
      const nowMs = Date.now();
      const barTimeSec = Math.floor(latest.openTimeMs / 1000);
      const next = curr.map((al) => {
        if (al.status !== 'ACTIVE' || !isSameInstrumentId(al.instrumentId, activeSymbol.id)) return al;
        const barKey = lastTriggeredAlertBarRef.current.get(al.id);
        if (al.triggerMode === 'every_time' && barKey === latest.openTimeMs) return al;

        let hit = false;
        let evalVal: number | undefined = indicatorAlertLastValRef.current.get(al.id) ?? al.lastEvaluatedIndicatorValue;
        const kind = normalizeAlertSourceKind(al.sourceKind);
        if (kind === 'price') {
          hit = checkConditionTriggered(al.condition, prevPx, latest.close, al.targetPrice);
        } else if (kind === 'drawing_trendline') {
          const projected = interpolateTrendlinePriceAtTime(al.trendlineAnchor, barTimeSec);
          const effectiveTarget = projected !== null ? projected : al.targetPrice;
          hit = checkConditionTriggered(al.condition, prevPx, latest.close, effectiveTarget);
        } else {
          const evalRes = evaluateIndicatorAlertCondition(
            { ...al, sourceKind: kind, lastEvaluatedIndicatorValue: evalVal },
            series,
          );
          hit = evalRes.triggered;
          if (evalRes.currentValue !== null && Number.isFinite(evalRes.currentValue)) {
            evalVal = evalRes.currentValue;
            // Store ephemeral indicator tracking in ref (prevents 4.5Hz setAlerts -> localStorage & Cloud Sync storms)
            indicatorAlertLastValRef.current.set(al.id, evalRes.currentValue);
          }
        }
        if (!hit) {
          return al;
        }
        changed = true;
        lastTriggeredAlertBarRef.current.set(al.id, latest.openTimeMs);
        if (al.playSound !== false && !triggeredSound) {
          triggeredSound = normalizeAlertSoundType(al.soundType, alertSoundType);
        }
        toasts.push(
          al.message
            ? `${al.symbol}: ${al.message} @ ${latest.close.toFixed(activeSymbol.pricePrecision)}`
            : `${al.symbol} alert triggered @ ${latest.close.toFixed(activeSymbol.pricePrecision)}`,
        );
        return {
          ...al,
          status: al.triggerMode === 'every_time' ? ('ACTIVE' as const) : ('TRIGGERED' as const),
          triggeredAtMs: nowMs,
          triggeredPrice: latest.close,
          updatedAtMs: nowMs,
          lastEvaluatedIndicatorValue: evalVal,
        };
      });

      if (changed) {
        setAlerts(next);
      }
      if (toasts.length > 0) {
        if (triggeredSound) {
          alertAudioManager.playChime(triggeredSound);
        }
        triggerMobileHaptic('success', hapticsEnabled);
        showToast(toasts[0], 6_000);
        void showMobileAlertNotification({
          title: `${activeSymbol.symbol} Alert Triggered`,
          body: toasts[0],
          symbol: activeSymbol.symbol,
        });
      }
    },
    [activeSymbol.id, activeSymbol.symbol, activeSymbol.pricePrecision, alertSoundType, hapticsEnabled, showToast],
  );
  evaluateActiveAlertsRef.current = evaluateActiveAlerts;

  // Also evaluate active price alerts for non-active symbols whenever bulk watchlistQuotes update
  useEffect(() => {
    const curr = alertsRef.current;
    if (curr.length === 0) return;
    let changed = false;
    const toasts: string[] = [];
    let triggeredSound: AlertSoundType | null = null;
    const nowMs = Date.now();
    const nextPrevPrices: Record<string, number> = {};
    const next = curr.map((al) => {
      if (
        al.status !== 'ACTIVE' ||
        isSameInstrumentId(al.instrumentId, activeSymbol.id) ||
        (al.sourceKind && normalizeAlertSourceKind(al.sourceKind) !== 'price')
      ) {
        return al;
      }
      const normId = normalizeInstrumentIdForSync(al.instrumentId);
      let livePx: number | null = watchlistQuotes[al.instrumentId]?.price ?? null;
      if (livePx === null) {
        for (const [k, q] of Object.entries(watchlistQuotes)) {
          if (isSameInstrumentId(k, normId)) {
            livePx = q.price;
            break;
          }
        }
      }
      if (livePx === null || !Number.isFinite(livePx) || livePx <= 0) return al;
      nextPrevPrices[normId] = livePx;
      const prevPx = prevQuotePricesRef.current[normId] ?? null;
      if (prevPx === null) return al;
      if (al.triggerMode === 'every_time') {
        const lastFired = nonActiveAlertCooldownRef.current.get(al.id) ?? 0;
        if (nowMs - lastFired < 60_000) return al;
      }
      if (!checkConditionTriggered(al.condition, prevPx, livePx, al.targetPrice)) return al;
      changed = true;
      nonActiveAlertCooldownRef.current.set(al.id, nowMs);
      if (al.playSound !== false && !triggeredSound) {
        triggeredSound = normalizeAlertSoundType(al.soundType, alertSoundType);
      }
      const symMeta = mobileCatalogRef.current.find((s) => isSameInstrumentId(s.id, al.instrumentId));
      const prec = symMeta?.pricePrecision ?? (livePx < 1 ? 4 : livePx < 10 ? 4 : 2);
      toasts.push(`${al.symbol} alert triggered @ ${livePx.toFixed(prec)}`);
      return {
        ...al,
        status: al.triggerMode === 'every_time' ? ('ACTIVE' as const) : ('TRIGGERED' as const),
        triggeredAtMs: nowMs,
        triggeredPrice: livePx,
        updatedAtMs: nowMs,
      };
    });
    // Update previous quote snapshot AFTER evaluating all alerts so multiple alerts on the same symbol all fire
    for (const [normId, px] of Object.entries(nextPrevPrices)) {
      prevQuotePricesRef.current[normId] = px;
    }
    if (changed) setAlerts(next);
    if (toasts.length > 0) {
      if (triggeredSound) {
        alertAudioManager.playChime(triggeredSound);
      }
      triggerMobileHaptic('success', hapticsEnabled);
      showToast(toasts[0], 6_000);
      void showMobileAlertNotification({
        title: 'Insiderview Price Alert',
        body: toasts[0],
      });
    }
  }, [watchlistQuotes, activeSymbol.id, alertSoundType, hapticsEnabled, showToast]);

  // Hydrate IndexedDB cache -> fetch fresh 500 bars -> open live WS/Edge stream
  const activeOptionFyersContract = activeSymbol.optionMeta?.fyersContractSymbol ?? '';

  useMobileChartDataStream({
    timeframe,
    chartType,
    mobileFullscreenRef,
    isDesktopWebRef,
    watchlistQuotes,
    setLiveActiveQuote,
    mobilePrimaryTabRef,
    candles,
    setCandles,
    setLoadingCandles,
    setBackfillingHistory,
    setHasMoreHistory,
    setFeedError,
    setFeedSource,
    setIsOnline,
    isOnlineRef,
    onlineReconnectTick,
    streamFailStreakRef,
    setLegend,
    setAlertTargetPrice,
    cloudState,
    vaultReady,
    controllerRef,
    livePriceSpanRef,
    liveTickDotRef,
    candlesRef,
    canvasNeedsSyncRef,
    backfillAbortRef,
    evaluateActiveAlertsRef,
    indicatorsRef,
    chartTypeRef,
    prevCloseRef,
    backfillInFlightRef,
    hasMoreHistoryRef,
    activeSeriesKeyRef,
    isChartHydratedRef,
    isAuthenticated,
    effectiveWorkerUrl,
    activeSymbol,
    isMarketOpenRef,
    isLight,
    activeOptionFyersContract,
  });

  const buildCloudSnapshot = useCallback((): CloudSyncLocalSnapshot => {
    const curInstrumentId = selectedInstrumentIdRef.current;
    const curSymbol = activeSymbolRef.current.symbol;
    const curTf = timeframeRef.current;
    const curChartType = chartTypeRef.current;
    const prefSig = `${curInstrumentId}|${curSymbol}|${curTf}|${curChartType}`;
    if (lastPrefSigRef.current && lastPrefSigRef.current !== prefSig) {
      lastPrefChangeMsRef.current = Date.now();
    }
    lastPrefSigRef.current = prefSig;

    const watchlistsPayload: UserWatchlistCollection[] = [
      ...remoteWatchlistsRef.current.filter((w) => w.id !== 'default'),
    ];
    if (favoritesUpdatedAtRef.current > 0) {
      watchlistsPayload.unshift({
        id: 'default',
        name: 'Default Watchlist',
        symbols: favoritesRef.current.map((id) => normalizeInstrumentIdForSync(id)),
        updatedAtMs: favoritesUpdatedAtRef.current,
      });
    }

    const paperAccountsPayload: CloudSyncedPaperAccountsSnapshot | undefined =
      paperAccountsUpdatedAtRef.current > 0
        ? {
            activeAccountId: activePaperAccountIdRef.current,
            accounts: paperWalletsRef.current,
            positions: paperPositionsRef.current.map((p) => {
              const accId =
                p.accountId ??
                resolvePaperAccountIdForInstrument({
                  instrumentId: p.instrumentId,
                  symbol: p.symbol,
                  currency: p.currency,
                });
              return {
                id: p.id,
                accountId: accId,
                currency: getPaperAccountCurrency(accId) === 'INR' || p.currency === 'INR' ? 'INR' : 'USD',
                instrumentId: p.instrumentId,
                symbol: p.symbol,
                displayName: p.displayName,
                side: p.side,
                qty: p.qty,
                lots: p.lots,
                lotSize: p.lotSize,
                entryPrice: p.entryPrice,
                slPrice: p.slPrice ?? null,
                tpPrice: p.tpPrice ?? null,
                marginUsed: p.marginUsed,
                entryFee: p.entryFee,
                isMaker: p.isMaker,
                multiplier: p.multiplier,
                openedAtMs: p.openedAtMs,
                pricePrecision: p.pricePrecision,
                optionMeta: p.optionMeta,
              };
            }),
            closedTrades: closedTradesRef.current.map((t) => {
              const accId =
                t.accountId ??
                resolvePaperAccountIdForInstrument({
                  instrumentId: t.instrumentId,
                  symbol: t.symbol,
                  currency: t.currency,
                });
              return {
                id: t.id,
                accountId: accId,
                currency: getPaperAccountCurrency(accId) === 'INR' || t.currency === 'INR' ? 'INR' : 'USD',
                instrumentId: t.instrumentId,
                symbol: t.symbol,
                side: t.side,
                qty: t.qty,
                lots: t.lots,
                lotSize: t.lotSize,
                entryPrice: t.entryPrice,
                exitPrice: t.exitPrice,
                pnl: t.pnl,
                grossPnl: t.grossPnl,
                feesPaid: t.feesPaid,
                reason: t.reason,
                closedAtMs: t.closedAtMs,
              };
            }),
            updatedAtMs: paperAccountsUpdatedAtRef.current,
          }
        : undefined;

    const hasIndTplPayload =
      indicatorTemplatesUpdatedAtRef.current > 0 ||
      indicatorTemplatesRef.current.length > 0 ||
      Object.keys(indicatorTemplateDeletedIdsRef.current).length > 0;
    const indicatorTemplatesPayload: CloudSyncedIndicatorTemplatesSnapshot | undefined =
      hasIndTplPayload
        ? {
            templates: indicatorTemplatesRef.current,
            deletedIds: indicatorTemplateDeletedIdsRef.current,
            updatedAtMs:
              indicatorTemplatesUpdatedAtRef.current > 1
                ? indicatorTemplatesUpdatedAtRef.current
                : Math.max(
                    2,
                    ...indicatorTemplatesRef.current.map(
                      (t) => Date.parse(t.updatedAt || t.createdAt || '') || 2,
                    ),
                  ),
          }
        : undefined;

    const chartOverlaysPayload: CloudSyncedChartOverlaysSnapshot | undefined =
      chartOverlaysUpdatedAtRef.current > 1
        ? {
            overlays: extractSyncableChartOverlays(chartSettingsRef.current),
            volumeBubbles: volumeBubbleSettingsRef.current,
            orderflowMarkers: {
              hvnProfileEnabled: Boolean(vpConfigRef.current.hvnProfile),
              imbalanceLevelsEnabled: Boolean(vpConfigRef.current.imbalanceLevels),
              heavyAbsorptionEnabled: Boolean(vpConfigRef.current.heavyAbsorption),
            },
            updatedAtMs: chartOverlaysUpdatedAtRef.current,
          }
        : undefined;

    const timeframePrefsPayload: CloudSyncedTimeframePrefsSnapshot | undefined =
      customTimeframesUpdatedAtRef.current > 1
        ? {
            customTimeframes: [...customTimeframesRef.current],
            customTimeframesUpdatedAtMs: customTimeframesUpdatedAtRef.current,
          }
        : undefined;

    return {
      drawings: drawingsRef.current,
      indicators: indicatorsRef.current,
      alerts: alertsRef.current,
      watchlists: watchlistsPayload,
      preferences: {
        selectedInstrumentId: normalizeInstrumentIdForSync(curInstrumentId),
        selectedSymbol: curSymbol,
        activeTimeframe: curTf,
        activeChartType: curChartType,
        updatedAtMs: lastPrefChangeMsRef.current,
      },
      paperAccounts: paperAccountsPayload,
      ...(indicatorTemplatesPayload ? { indicatorTemplates: indicatorTemplatesPayload } : {}),
      ...(chartOverlaysPayload ? { chartOverlays: chartOverlaysPayload } : {}),
      ...(timeframePrefsPayload ? { timeframePrefs: timeframePrefsPayload } : {}),
    };
  }, []);

  const runCloudSync = useCallback(async (opts?: { fullPull?: boolean }) => {
    const cs = sharedCloudSyncClient.getState();
    if (!cs.token && !cs.refreshToken) return null;
    if (cs.syncing) {
      pendingResyncRef.current = true;
      return null;
    }
    lastAutoSyncAttemptMsRef.current = Date.now();
    cloudSyncPollCountRef.current += 1;
    // Always run a full reconciliation pull on cold-start, explicit/manual/focus sync, or every
    // 8th background poll so drawings created on Desktop with clock skew or pushed late from
    // offline sessions can NEVER be skipped by a delta `sinceMs` cutoff!
    const shouldFullPull = Boolean(
      opts?.fullPull ||
        !hasCompletedFullCloudPullRef.current ||
        cloudSyncPollCountRef.current % 8 === 0,
    );
    const hadDirtyAtStart = hasLocalDirtyRef.current;
    const skipPush =
      !hadDirtyAtStart &&
      cs.lastSyncedAtMs !== null &&
      !sharedCloudSyncClient.hasPendingTombstones();
    const res = await sharedCloudSyncClient.syncNow(() => buildCloudSnapshot(), {
      deltaOnly: !shouldFullPull,
      skipPushIfClean: skipPush,
    });
    if (shouldFullPull) {
      hasCompletedFullCloudPullRef.current = true;
    }
    if (hadDirtyAtStart && !pendingResyncRef.current) {
      hasLocalDirtyRef.current = false;
    }
    const seq = ++remoteApplySeqRef.current;
    isApplyingRemoteCloudRef.current = true;
    let appliedRemoteState = false;
    try {
      if (JSON.stringify(drawingsRef.current) !== JSON.stringify(res.merged.drawings)) {
        appliedRemoteState = true;
        setDrawings(res.merged.drawings);
      }
      const nextIndicators = res.merged.indicators.filter(
        (i) => !MOBILE_UNSUPPORTED_INDICATOR_IDS.has(String(i.typeId)),
      );
      if (
        (res.pulledCount > 0 || nextIndicators.length > 0) &&
        JSON.stringify(indicatorsRef.current) !== JSON.stringify(nextIndicators)
      ) {
        appliedRemoteState = true;
        setIndicators(nextIndicators);
      }
      const normalizedMergedAlerts = res.merged.alerts.map((al) => ({
        ...al,
        sourceKind: normalizeAlertSourceKind(al.sourceKind),
      }));
      if (JSON.stringify(alertsRef.current) !== JSON.stringify(normalizedMergedAlerts)) {
        appliedRemoteState = true;
        setAlerts(normalizedMergedAlerts);
      }
      if (res.merged.watchlists.length > 0) {
        remoteWatchlistsRef.current = res.merged.watchlists;
        const catalog = mobileCatalogRef.current;
        const byNormId = new Map<string, string>();
        const bySymbol = new Map<string, string>();
        for (const s of catalog) {
          byNormId.set(normalizeInstrumentIdForSync(s.id), s.id);
          const symKey = s.symbol.toUpperCase();
          if (!bySymbol.has(symKey)) bySymbol.set(symKey, s.id);
        }
        const remoteFavs: string[] = [];
        let maxRemoteWlUpdatedMs = 0;
        for (const wl of res.merged.watchlists) {
          if (typeof wl.updatedAtMs === 'number' && wl.updatedAtMs > maxRemoteWlUpdatedMs) {
            maxRemoteWlUpdatedMs = wl.updatedAtMs;
          }
          for (const entry of wl.symbols || []) {
            const norm = normalizeInstrumentIdForSync(entry);
            const exact = byNormId.get(norm);
            if (exact) {
              remoteFavs.push(exact);
            } else {
              const tail = entry.split(':').pop()?.toUpperCase() || '';
              const matched = bySymbol.get(tail);
              if (matched) remoteFavs.push(matched);
            }
          }
        }
        if (remoteFavs.length > 0 || maxRemoteWlUpdatedMs > favoritesUpdatedAtRef.current) {
          const deduped = Array.from(new Set(remoteFavs));
          const remoteIsNewer =
            favoritesUpdatedAtRef.current === 0 || maxRemoteWlUpdatedMs >= favoritesUpdatedAtRef.current;
          const mergedFavs = remoteIsNewer
            ? deduped
            : Array.from(new Set([...favoritesRef.current, ...deduped]));
          if (remoteIsNewer && maxRemoteWlUpdatedMs > favoritesUpdatedAtRef.current) {
            favoritesUpdatedAtRef.current = maxRemoteWlUpdatedMs;
          }
          if (JSON.stringify(favoritesRef.current) !== JSON.stringify(mergedFavs)) {
            setFavorites(mergedFavs);
          }
        }
      }
      const remotePaper = res.merged.paperAccounts;
      if (
        remotePaper &&
        typeof remotePaper.updatedAtMs === 'number' &&
        remotePaper.updatedAtMs > 0 &&
        (paperAccountsUpdatedAtRef.current === 0 || remotePaper.updatedAtMs > paperAccountsUpdatedAtRef.current)
      ) {
        paperAccountsUpdatedAtRef.current = remotePaper.updatedAtMs;
        if (remotePaper.accounts && typeof remotePaper.accounts === 'object') {
          setPaperWallets(normalizePaperWalletsRecord(remotePaper.accounts));
        }
        if (Array.isArray(remotePaper.positions)) {
          setPaperPositions(remotePaper.positions);
          const syncedOptionEntries = remotePaper.positions
            .filter((p) => p.optionMeta)
            .map((p) => buildMobileOptionSymbolEntry(p.optionMeta!));
          if (syncedOptionEntries.length > 0) {
            setCustomOptionSymbols((prev) => {
              const map = new Map(prev.map((x) => [x.id, x]));
              for (const ent of syncedOptionEntries) map.set(ent.id, ent);
              return Array.from(map.values()).slice(0, 24);
            });
          }
        }
        if (Array.isArray(remotePaper.closedTrades)) {
          appliedRemoteState = true;
          setClosedTrades(remotePaper.closedTrades);
        }
      }

      const remoteIndTpls = res.merged.indicatorTemplates;
      if (remoteIndTpls) {
        const sanitizedTpls = sanitizeIndicatorTemplates(remoteIndTpls.templates);
        const nextDel = {
          ...indicatorTemplateDeletedIdsRef.current,
          ...(remoteIndTpls.deletedIds ?? {}),
        };
        if (
          JSON.stringify(indicatorTemplatesRef.current) !== JSON.stringify(sanitizedTpls) ||
          JSON.stringify(indicatorTemplateDeletedIdsRef.current) !== JSON.stringify(nextDel)
        ) {
          appliedRemoteState = true;
          indicatorTemplateDeletedIdsRef.current = nextDel;
          indicatorTemplatesUpdatedAtRef.current = Math.max(
            indicatorTemplatesUpdatedAtRef.current,
            remoteIndTpls.updatedAtMs || Date.now(),
          );
          setIndicatorTemplates(sanitizedTpls);
        }
      }

      const remoteOverlays = res.merged.chartOverlays;
      if (
        remoteOverlays &&
        typeof remoteOverlays.updatedAtMs === 'number' &&
        remoteOverlays.updatedAtMs > 0 &&
        (chartOverlaysUpdatedAtRef.current === 0 ||
          remoteOverlays.updatedAtMs > chartOverlaysUpdatedAtRef.current) &&
        (Object.keys(remoteOverlays.overlays || {}).length > 0 ||
          Boolean(remoteOverlays.volumeBubbles) ||
          Boolean(remoteOverlays.orderflowMarkers))
      ) {
        const nextSettings = sanitizeChartSettings(remoteOverlays.overlays, chartSettingsRef.current);
        const nextBubbles = remoteOverlays.volumeBubbles
          ? sanitizeVolumeBubbleSettings({
              ...volumeBubbleSettingsRef.current,
              ...remoteOverlays.volumeBubbles,
            })
          : volumeBubbleSettingsRef.current;
        chartOverlaysUpdatedAtRef.current = remoteOverlays.updatedAtMs;
        if (JSON.stringify(chartSettingsRef.current) !== JSON.stringify(nextSettings)) {
          appliedRemoteState = true;
          setChartSettings(nextSettings);
        }
        if (JSON.stringify(volumeBubbleSettingsRef.current) !== JSON.stringify(nextBubbles)) {
          appliedRemoteState = true;
          setVolumeBubbleSettings(nextBubbles);
        }
        if (remoteOverlays.orderflowMarkers) {
          const rOfm = remoteOverlays.orderflowMarkers;
          const nextVp: MobileVolumeProfileConfig = {
            ...vpConfigRef.current,
            ...(typeof rOfm.hvnProfileEnabled === 'boolean' ? { hvnProfile: rOfm.hvnProfileEnabled } : {}),
            ...(typeof rOfm.imbalanceLevelsEnabled === 'boolean'
              ? { imbalanceLevels: rOfm.imbalanceLevelsEnabled }
              : {}),
            ...(typeof rOfm.heavyAbsorptionEnabled === 'boolean'
              ? { heavyAbsorption: rOfm.heavyAbsorptionEnabled }
              : {}),
          };
          if (JSON.stringify(vpConfigRef.current) !== JSON.stringify(nextVp)) {
            appliedRemoteState = true;
            setVpConfigState(nextVp);
          }
        }
      }

      const remoteTfPrefs = res.merged.timeframePrefs;
      const remoteCustomTs = Number(remoteTfPrefs?.customTimeframesUpdatedAtMs ?? 0);
      if (
        remoteTfPrefs &&
        Array.isArray(remoteTfPrefs.customTimeframes) &&
        Number.isFinite(remoteCustomTs) &&
        remoteCustomTs > 0 &&
        (customTimeframesUpdatedAtRef.current === 0 ||
          remoteCustomTs > customTimeframesUpdatedAtRef.current)
      ) {
        const nextCustom = sanitizeMobileCustomTimeframes(remoteTfPrefs.customTimeframes);
        customTimeframesUpdatedAtRef.current = remoteCustomTs;
        persistMobileCustomTimeframes(nextCustom);
        if (JSON.stringify(customTimeframesRef.current) !== JSON.stringify(nextCustom)) {
          appliedRemoteState = true;
          setCustomTimeframes(nextCustom);
        }
      }
    } finally {
      if (remoteApplySeqRef.current === seq) {
        if (!appliedRemoteState) {
          isApplyingRemoteCloudRef.current = false;
        } else {
          // Allow React 18 batched commit effect below to see `isApplyingRemoteCloudRef.current === true`
          // and short-circuit without scheduling an echo push back to Cloudflare Worker.
          window.setTimeout(() => {
            if (remoteApplySeqRef.current === seq) {
              isApplyingRemoteCloudRef.current = false;
            }
          }, 0);
        }
      }
    }
    if (pendingResyncRef.current) {
      pendingResyncRef.current = false;
      window.setTimeout(() => void runCloudSync().catch(() => {}), 50);
    }
    return res;
  }, [buildCloudSnapshot]);

  // Always-on automatic background cloud sync (startup + focus/visibility/online + appState + 15s poll)
  useEffect(() => {
    if (!vaultReady || !isAuthenticated || (!cloudState.token && !cloudState.refreshToken)) return;
    const initTimer = window.setTimeout(() => {
      void runCloudSync({ fullPull: true }).catch(() => {});
    }, 800);
    const handleReturnFocusSync = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (!mobileAppIsActiveRef.current) return;
      if (Date.now() - lastAutoSyncAttemptMsRef.current < 4_000) return;
      // Stamp debounce timestamp immediately before async auth refresh so simultaneous focus + appStateChange coalesce
      lastAutoSyncAttemptMsRef.current = Date.now();
      void coordinateForegroundAuthRefresh().then(() => {
        if (typeof document !== 'undefined' && document.hidden) return;
        if (!mobileAppIsActiveRef.current) return;
        void runCloudSync({ fullPull: true }).catch(() => {});
      });
    };
    window.addEventListener('focus', handleReturnFocusSync);
    window.addEventListener('online', handleReturnFocusSync);
    // registerMobileAppStateChange already handles visibilitychange — avoid duplicate double sync on resume!
    const stopAppState = registerMobileAppStateChange((isActive) => {
      mobileAppIsActiveRef.current = isActive;
      if (isActive) handleReturnFocusSync();
    });
    const id = window.setInterval(() => {
      if (document.hidden || !mobileAppIsActiveRef.current) return;
      void runCloudSync().catch(() => {});
    }, 15_000);
    return () => {
      window.clearTimeout(initTimer);
      window.removeEventListener('focus', handleReturnFocusSync);
      window.removeEventListener('online', handleReturnFocusSync);
      stopAppState();
      window.clearInterval(id);
    };
  }, [vaultReady, isAuthenticated, cloudState.token, cloudState.refreshToken, runCloudSync, coordinateForegroundAuthRefresh]);

  // Debounced auto-push whenever user locally edits drawings, indicators, alerts, favorites or paper accounts
  useEffect(() => {
    if (!hasMountedSyncWatchRef.current) {
      hasMountedSyncWatchRef.current = true;
      return;
    }
    if (!isAuthenticated || (!cloudState.token && !cloudState.refreshToken)) return;
    if (isApplyingRemoteCloudRef.current) {
      isApplyingRemoteCloudRef.current = false;
      return;
    }
    hasLocalDirtyRef.current = true;
    const timer = window.setTimeout(() => {
      void runCloudSync().catch(() => {});
    }, 1_500);
    return () => window.clearTimeout(timer);
  }, [
    isAuthenticated,
    cloudState.token,
    cloudState.refreshToken,
    drawings,
    indicators,
    indicatorTemplates,
    chartOverlaysVersion,
    customTimeframes,
    alerts,
    favorites,
    paperWallets,
    paperPositions,
    closedTrades,
    runCloudSync,
  ]);

  const resetLocalWorkspaceAfterSignOut = useCallback(() => {
    if (mobileFullscreenRef.current) {
      setMobileFullscreen(false);
      void setMobileLandscapeFullscreen(false);
    }
    // Cancel in-flight CoinDCX fetches & settlement timers so Account A balances can never resurrect after sign-out
    coinDcxRefreshSeqRef.current += 1;
    if (coinDcxFollowUpTimerRef.current !== null) {
      clearTimeout(coinDcxFollowUpTimerRef.current);
      coinDcxFollowUpTimerRef.current = null;
    }
    hasLocalDirtyRef.current = false;
    pendingResyncRef.current = false;
    hasCompletedFullCloudPullRef.current = false;
    cloudSyncPollCountRef.current = 0;
    favoritesUpdatedAtRef.current = 0;
    paperAccountsUpdatedAtRef.current = 0;
    indicatorTemplatesUpdatedAtRef.current = 0;
    indicatorTemplateDeletedIdsRef.current = {};
    chartOverlaysUpdatedAtRef.current = 0;
    customTimeframesUpdatedAtRef.current = 0;
    remoteWatchlistsRef.current = [];
    lastTriggeredAlertBarRef.current.clear();
    prevQuotePricesRef.current = {};
    try {
      localStorage.removeItem(LOCAL_MOBILE_STATE_KEY);
      localStorage.removeItem('insiderview_coindcx_script_lev_v1');
    } catch {
      // Non-fatal
    }
    setDrawings([]);
    setSelectedDrawingId(null);
    setIndicatorTemplates([]);
    setActiveIndicatorTemplateId(null);
    setChartSettings({ ...DEFAULT_CHART_SETTINGS });
    setVolumeBubbleSettings({ ...DEFAULT_VOLUME_BUBBLE_SETTINGS });
    setVpConfigState({ ...DEFAULT_MOBILE_VP_CONFIG });
    setAlerts([]);
    setPaperPositions([]);
    setClosedTrades([]);
    setPendingOrders([]);
    setDraftOrderPlan(null);
    setPaperWallets(createDefaultPaperWallets(DEFAULT_GLOBAL_USD_BALANCE, DEFAULT_NSE_INR_BALANCE, 1));
    setActivePaperAccountId('exness_usd');
    setCustomOptionSymbols([]);
    setFavorites([...DEFAULT_MOBILE_FAVORITES]);
    setCoinDcxLiveStatus(null);
    setCoinDcxLiveAccount(null);
    setCoinDcxExecutionMode('PAPER');
    setCoinDcxConnectModalOpen(false);
    setPendingCoinDcxConfirm(null);
    setCloudModalOpen(false);
    setActiveSheet('none');
    setAppBiometricLocked(false);
  }, []);

  const unregisterPushBeforeLogout = useCallback(async () => {
    const cs = sharedCloudSyncClient.getState();
    if (!cs.deviceId || !cs.serverUrl || (!cs.token && !cs.refreshToken)) return;
    const freshToken = await sharedCloudSyncClient.ensureFreshAccessToken();
    if (!freshToken) return;
    await Promise.race([
      unregisterPushDeviceTokenWithCloud({
        serverUrl: cs.serverUrl,
        authToken: freshToken,
        deviceId: cs.deviceId,
      }).catch(() => {}),
      new Promise<void>((resolve) => window.setTimeout(resolve, 2_000)),
    ]);
  }, []);

  const handleSignOut = useCallback(() => {
    setAuthGateNotice(null);
    const cs = sharedCloudSyncClient.getState();
    const captured = {
      serverUrl: cs.serverUrl,
      token: cs.token,
      refreshToken: cs.refreshToken ?? null,
      deviceId: cs.deviceId,
    };
    // Clear local session, Keystore, and workspace synchronously so Sign Out is instant even offline
    sharedCloudSyncClient.logout({ preserveTombstones: false, skipRemoteRevoke: true });
    resetLocalWorkspaceAfterSignOut();
    // Unregister FCM push device first while captured JWT is still valid, then revoke JWT + refresh token
    if (captured.serverUrl && (captured.token || captured.refreshToken)) {
      void (async () => {
        if (captured.deviceId && captured.token) {
          await Promise.race([
            unregisterPushDeviceTokenWithCloud({
              serverUrl: captured.serverUrl,
              authToken: captured.token,
              deviceId: captured.deviceId,
            }).catch(() => {}),
            new Promise<void>((resolve) => window.setTimeout(resolve, 2_000)),
          ]);
        }
        await sharedCloudSyncClient.revokeRemoteSession(captured);
      })();
    }
  }, [resetLocalWorkspaceAfterSignOut]);

  const handleToggleBiometricAppLock = useCallback(async () => {
    if (!biometricStatus.available) {
      showToast('Set up Fingerprint, Face, or Screen Lock in Android Settings first.', 3_500);
      return;
    }
    const next = !biometricAppLockEnabled;
    const auth = await authenticateNativeBiometric({
      title: next ? 'Enable Biometric App Lock' : 'Disable Biometric App Lock',
      subtitle: 'Verify your identity to update security settings',
      allowDeviceCredential: true,
    });
    if (!auth.authenticated) {
      showToast(auth.errorMessage || 'Biometric verification cancelled.', 2_800);
      return;
    }
    setBiometricAppLockEnabled(next);
    try {
      localStorage.setItem('insiderview_mobile_bio_app_lock_v1', next ? '1' : '0');
    } catch {
      // non-fatal
    }
    triggerMobileHaptic('success', hapticsEnabled);
    showToast(next ? 'Biometric App Lock enabled.' : 'Biometric App Lock disabled.', 2_800);
  }, [biometricStatus.available, biometricAppLockEnabled, hapticsEnabled, showToast]);

  const handleToggleBiometricOrderLock = useCallback(async () => {
    if (!biometricStatus.available) {
      showToast('Biometric live-order gate requires Android screen lock.', 3_200);
      return;
    }
    const next = !biometricOrderLockEnabled;
    const auth = await authenticateNativeBiometric({
      title: next ? 'Enable Live Order Biometric Gate' : 'Disable Live Order Biometric Gate',
      subtitle: 'Verify your identity to update live trading protection',
      allowDeviceCredential: true,
    });
    if (!auth.authenticated) {
      showToast(auth.errorMessage || 'Biometric verification cancelled.', 2_800);
      return;
    }
    setBiometricOrderLockEnabled(next);
    try {
      localStorage.setItem('insiderview_mobile_bio_order_lock_v1', next ? '1' : '0');
    } catch {
      // non-fatal
    }
    triggerMobileHaptic('success', hapticsEnabled);
    showToast(
      next ? 'Live orders now require Biometric / PIN confirmation.' : 'Live order biometric gate disabled.',
      3_000,
    );
  }, [biometricStatus.available, biometricOrderLockEnabled, hapticsEnabled, showToast]);

  const handleToggleScreenPrivacy = useCallback(async () => {
    const next = !screenPrivacyEnabled;
    // When Biometric App Lock is active, FLAG_SECURE stays enforced app-wide for Recents safety
    if (!next && biometricAppLockEnabled && biometricStatus.available) {
      showToast('Screen Privacy stays enforced while Biometric App Lock is ON. Disable App Lock first.', 3_600);
      return;
    }
    setScreenPrivacyEnabled(next);
    try {
      localStorage.setItem('insiderview_mobile_screen_privacy_v1', next ? '1' : '0');
    } catch {
      // non-fatal
    }
    triggerMobileHaptic('success', hapticsEnabled);
    showToast(
      next
        ? 'Screen Capture Privacy enabled for login, API keys, Recents & live trades.'
        : 'Screen Capture Privacy disabled for sensitive screens.',
      3_000,
    );
  }, [screenPrivacyEnabled, biometricAppLockEnabled, biometricStatus.available, hapticsEnabled, showToast]);

  const handleSignOutAllDevices = useCallback(async () => {
    await unregisterPushBeforeLogout();
    const res = await sharedCloudSyncClient.logoutAllDevices();
    resetLocalWorkspaceAfterSignOut();
    setAuthGateNotice(
      res.ok
        ? 'Signed out and revoked active sessions on all devices.'
        : `Signed out on this device, but remote revocation failed (${res.error || 'network error'}). Check connection and retry if needed.`,
    );
  }, [unregisterPushBeforeLogout, resetLocalWorkspaceAfterSignOut]);

  const handleAddDrawing = (d: ChartDrawingObject) => {
    const prevTombTs = sharedCloudSyncClient.getTombstoneTimestamp('drawing', d.id);
    if (prevTombTs > 0) {
      sharedCloudSyncClient.clearLocalDeletion('drawing', d.id);
    }
    const nowMs = Math.max(Date.now(), prevTombTs + 1);
    const stamped: ChartDrawingObject = {
      ...d,
      instrumentId: normalizeInstrumentIdForSync(d.instrumentId),
      createdAtMs: typeof d.createdAtMs === 'number' && Number.isFinite(d.createdAtMs) ? d.createdAtMs : nowMs,
      updatedAtMs: Math.max(d.updatedAtMs ?? nowMs, prevTombTs + 1),
    };
    setDrawings((prev) => [...prev, stamped]);
    setActiveTool('cursor');
  };

  const handleUpdateDrawing = (updated: ChartDrawingObject) => {
    const prevTombTs = sharedCloudSyncClient.getTombstoneTimestamp('drawing', updated.id);
    if (prevTombTs > 0) {
      sharedCloudSyncClient.clearLocalDeletion('drawing', updated.id);
    }
    const nowMs = Math.max(Date.now(), prevTombTs + 1, (updated.updatedAtMs ?? updated.createdAtMs ?? 0) + 1);
    const stamped: ChartDrawingObject = {
      ...updated,
      instrumentId: normalizeInstrumentIdForSync(updated.instrumentId),
      updatedAtMs: nowMs,
    };
    setDrawings((prev) => prev.map((d) => (d.id === stamped.id ? stamped : d)));
    // Keep any alert attached to a moved Horizontal Ray / Horizontal Line synced to its new price!
    if ((stamped.tool === 'hray' || stamped.tool === 'hline') && stamped.points[0]) {
      const nextPrice = stamped.points[0].price;
      if (Number.isFinite(nextPrice) && nextPrice > 0) {
        setAlerts((prev) => {
          let changed = false;
          const next = prev.map((al) => {
            if (al.drawingId !== stamped.id || al.targetPrice === nextPrice) return al;
            changed = true;
            return { ...al, targetPrice: nextPrice, updatedAtMs: nowMs };
          });
          return changed ? next : prev;
        });
      }
    }
  };

  const handleDeleteDrawing = (id: string) => {
    sharedCloudSyncClient.recordLocalDeletion('drawing', id);
    setDrawings((prev) => prev.filter((d) => d.id !== id));
    // Also clean up any alert linked to this drawing
    const linkedAlertIds = alertsRef.current.filter((a) => a.drawingId === id).map((a) => a.id);
    if (linkedAlertIds.length > 0) {
      sharedCloudSyncClient.recordLocalDeletions(
        linkedAlertIds.map((entityKey) => ({ entityType: 'alert' as const, entityKey })),
      );
      setAlerts((prev) => prev.filter((a) => a.drawingId !== id));
    }
    if (selectedDrawingId === id) {
      setSelectedDrawingId(null);
      setDrawingAlertModalOpen(false);
    }
  };

  const handleSaveDrawingTemplate = (drawing: ChartDrawingObject, rawName: string) => {
    const cleanName = rawName.trim().slice(0, 48);
    if (!cleanName) return;
    const sanitized = sanitizeDrawingStyleSettings(extractDrawingStylePayload(drawing), drawing.tool);
    setDrawingTemplates((prev) => {
      const existing = prev.find(
        (t) => t.tool === drawing.tool && t.name.toLowerCase() === cleanName.toLowerCase(),
      );
      if (existing) {
        return prev.map((t) =>
          t.id === existing.id
            ? { ...t, name: cleanName, settings: sanitized, updatedAtMs: Date.now() }
            : t,
        );
      }
      return [
        {
          id: `drwtpl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          tool: drawing.tool,
          name: cleanName,
          settings: sanitized,
          updatedAtMs: Date.now(),
        },
        ...prev,
      ].slice(0, 80);
    });
    showToast(`Saved template "${cleanName}"`, 2_200);
  };

  const handleDeleteDrawingTemplate = (templateId: string) => {
    setDrawingTemplates((prev) => prev.filter((t) => t.id !== templateId));
  };

  const handleApplyDefaultDrawingTemplate = (drawing: ChartDrawingObject) => {
    handleUpdateDrawing({
      ...drawing,
      ...getDefaultDrawingStyleForTool(drawing.tool),
    });
    showToast('Applied default drawing template', 2_000);
  };

  const handleClearSymbolDrawings = () => {
    const removedIds = drawings
      .filter((d) => matchesInstrumentDrawing(d.instrumentId, activeSymbol.id, activeSymbol.symbol))
      .map((d) => d.id);
    if (removedIds.length > 0) {
      const removedSet = new Set(removedIds);
      const linkedAlertIds = alertsRef.current
        .filter((a) => a.drawingId && removedSet.has(a.drawingId))
        .map((a) => a.id);
      sharedCloudSyncClient.recordLocalDeletions([
        ...removedIds.map((entityKey) => ({ entityType: 'drawing' as const, entityKey })),
        ...linkedAlertIds.map((entityKey) => ({ entityType: 'alert' as const, entityKey })),
      ]);
      if (linkedAlertIds.length > 0) {
        setAlerts((prev) => prev.filter((a) => !a.drawingId || !removedSet.has(a.drawingId)));
      }
    }
    setDrawings((prev) =>
      prev.filter((d) => !matchesInstrumentDrawing(d.instrumentId, activeSymbol.id, activeSymbol.symbol)),
    );
    setSelectedDrawingId(null);
    setDrawingAlertModalOpen(false);
  };

  const handleClearAllDrawings = () => {
    const removedIds = drawings.map((d) => d.id);
    if (removedIds.length > 0) {
      const removedSet = new Set(removedIds);
      const linkedAlertIds = alertsRef.current
        .filter((a) => a.drawingId && removedSet.has(a.drawingId))
        .map((a) => a.id);
      sharedCloudSyncClient.recordLocalDeletions([
        ...removedIds.map((entityKey) => ({ entityType: 'drawing' as const, entityKey })),
        ...linkedAlertIds.map((entityKey) => ({ entityType: 'alert' as const, entityKey })),
      ]);
      if (linkedAlertIds.length > 0) {
        setAlerts((prev) => prev.filter((a) => !a.drawingId || !removedSet.has(a.drawingId)));
      }
    }
    setDrawings([]);
    setSelectedDrawingId(null);
    setDrawingAlertModalOpen(false);
  };

  const startDrawingBarDrag = (clientX: number, clientY: number, pointerId: number | null) => {
    let originX = drawingBarPos?.x ?? 16;
    let originY = drawingBarPos?.y ?? 120;
    if (drawingBarPos === null && chartMainRef.current && drawingBarRef.current) {
      const mainRect = chartMainRef.current.getBoundingClientRect();
      const barRect = drawingBarRef.current.getBoundingClientRect();
      if (barRect.width > 0 || mainRect.width > 0) {
        originX = barRect.left - mainRect.left;
        originY = barRect.top - mainRect.top;
      }
    }
    drawingBarDragRef.current = {
      active: true,
      startX: clientX,
      startY: clientY,
      originX,
      originY,
      pointerId,
    };
  };

  const applyDrawingBarDragMove = (clientX: number, clientY: number) => {
    const st = drawingBarDragRef.current;
    if (!st.active) return;
    const rawX = st.originX + (clientX - st.startX);
    const rawY = st.originY + (clientY - st.startY);
    const mainRect = chartMainRef.current?.getBoundingClientRect();
    const barRect = drawingBarRef.current?.getBoundingClientRect();
    const maxX =
      mainRect && mainRect.width > 0
        ? Math.max(6, mainRect.width - (barRect && barRect.width > 0 ? barRect.width : 220) - 6)
        : Number.POSITIVE_INFINITY;
    const maxY =
      mainRect && mainRect.height > 0
        ? Math.max(6, mainRect.height - (barRect && barRect.height > 0 ? barRect.height : 44) - 6)
        : Number.POSITIVE_INFINITY;
    const clampedX = Math.max(6, Math.min(maxX, rawX));
    const clampedY = Math.max(6, Math.min(maxY, rawY));
    setDrawingBarPos({ x: Math.round(clampedX), y: Math.round(clampedY) });
  };

  const handleAddIndicator = (tpl: (typeof MOBILE_INDICATOR_TEMPLATES)[number]) => {
    const nowMs = Date.now();
    const next: IndicatorConfig = {
      id: `ind_${tpl.typeId}_${nowMs.toString(36)}`,
      typeId: tpl.typeId,
      name:
        tpl.defaultParams.period !== undefined
          ? `${tpl.name.split(' ')[0]} ${tpl.defaultParams.period}`
          : tpl.name,
      enabled: true,
      updatedAtMs: nowMs,
      params: { ...tpl.defaultParams },
      color: tpl.color,
      mtfTimeframe: 'chart',
    };
    setIndicators((prev) => [...prev, next]);
  };

  const handleDeleteIndicator = (id: string) => {
    sharedCloudSyncClient.recordLocalDeletion('indicator', id);
    setIndicators((prev) => prev.filter((ind) => ind.id !== id));
  };

  const handleToggleIndicatorVisible = (id: string) => {
    setIndicators((prev) =>
      prev.map((ind) => (ind.id === id ? { ...ind, enabled: !ind.enabled, updatedAtMs: Date.now() } : ind)),
    );
  };

  const handleSaveIndicatorTemplate = useCallback(
    (name: string) => {
      const clean = name.trim().slice(0, 48);
      if (!clean) return;
      const nowIso = new Date().toISOString();
      const nowMs = Date.now();
      const cs = chartSettingsRef.current;
      const vb = volumeBubbleSettingsRef.current;
      const overlays: IndicatorTemplateOverlaySnapshot = {
        volumeProfileEnabled: Boolean(vpConfig.vrvp),
        svpEnabled: Boolean(vpConfig.svp),
        pvpEnabled: Boolean(vpConfig.pvp),
        vdpEnabled: Boolean(vpConfig.vdp),
        marketProfileEnabled: Boolean(vpConfig.tpo),
        footprintEnabled: Boolean(vpConfig.footprint),
        hvnProfileEnabled: Boolean(vpConfig.hvnProfile),
        imbalanceLevelsEnabled: Boolean(vpConfig.imbalanceLevels),
        heavyAbsorptionEnabled: Boolean(vpConfig.heavyAbsorption),
        volumeBubblesEnabled: Boolean(vb.enabled && !vb.hidden),
        volumeBubbleMode: vb.mode,
        htfCandlesEnabled: Boolean(cs.showHtfCandles && !cs.htfCandlesHidden),
        economicNewsEnabled: Boolean(cs.eventsShowEconomic && !cs.economicNewsHidden),
        periodSeparatorsEnabled: Boolean(cs.showPeriodSeparators),
        tradingSessionsEnabled: Boolean(cs.showTradingSessions),
        showVolume: Boolean(cs.showVolume),
        htfCandlesMode: cs.htfCandlesMode,
        htfCandlesCustomTimeframes: cs.htfCandlesCustomTimeframes,
        periodSeparatorAutoMode: cs.periodSeparatorAutoMode,
        showDayBreak: cs.showDayBreak,
        showWeekBreak: cs.showWeekBreak,
        showMonthBreak: cs.showMonthBreak,
        showYearBreak: cs.showYearBreak,
        showPrevDayHighLow: cs.showPrevDayHighLow,
        showPrevWeekHighLow: cs.showPrevWeekHighLow,
        showPrevMonthHighLow: cs.showPrevMonthHighLow,
        showPrevYearHighLow: cs.showPrevYearHighLow,
      };
      const clonedIndicators = indicatorsRef.current.map((ind) => ({
        ...ind,
        params: { ...(ind.params ?? {}) },
      }));
      // Compute synchronously outside React state updater (StrictMode & React 18 concurrent-safe)
      const prevList = indicatorTemplatesRef.current;
      const existing = prevList.find((t) => t.name.toLowerCase() === clean.toLowerCase());
      let savedId = '';
      let nextList: IndicatorTemplate[];
      if (existing) {
        const updated: IndicatorTemplate = {
          ...existing,
          name: clean,
          indicators: clonedIndicators,
          overlays,
          updatedAt: nowIso,
        };
        savedId = updated.id;
        nextList = prevList.map((t) => (t.id === existing.id ? updated : t));
      } else {
        const created: IndicatorTemplate = {
          id: `ind-tpl-${nowMs.toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
          name: clean,
          favorite: false,
          indicators: clonedIndicators,
          overlays,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        savedId = created.id;
        nextList = [created, ...prevList].slice(0, 30);
      }
      delete indicatorTemplateDeletedIdsRef.current[savedId];
      indicatorTemplatesUpdatedAtRef.current = nowMs;
      setIndicatorTemplates(nextList);
      if (savedId) setActiveIndicatorTemplateId(savedId);
      triggerMobileHaptic('success', hapticsEnabled);
      showToast(`Saved template "${clean}"`, 2_400);
    },
    [vpConfig, hapticsEnabled, showToast],
  );

  const handleApplyIndicatorTemplate = useCallback(
    (templateId: string) => {
      const found = indicatorTemplatesRef.current.find((t) => t.id === templateId);
      if (!found) return;
      const nowMs = Date.now();
      const restoredIndicators = found.indicators
        .filter((ind) => !MOBILE_UNSUPPORTED_INDICATOR_IDS.has(String(ind.typeId)))
        .map((ind) => ({
          ...ind,
          params: { ...(ind.params ?? {}) },
          updatedAtMs: nowMs,
        }));
      const nextIds = new Set(restoredIndicators.map((i) => i.id));
      for (const cur of indicatorsRef.current) {
        if (!nextIds.has(cur.id)) {
          sharedCloudSyncClient.recordLocalDeletion('indicator', cur.id);
        }
      }
      if (restoredIndicators.length > 0) {
        sharedCloudSyncClient.clearLocalDeletions(
          restoredIndicators
            .filter((i) => Boolean(i.id))
            .map((i) => ({ entityType: 'indicator' as const, entityKey: i.id })),
        );
      }
      setIndicators(restoredIndicators);
      if (found.rememberTimeframe && found.timeframe) {
        setTimeframe(found.timeframe);
      }
      if (found.rememberChartType && found.chartType) {
        setChartType(found.chartType);
      }

      const ov = found.overlays;
      setVpConfig((prev) => ({
        ...prev,
        vrvp: Boolean(ov.volumeProfileEnabled),
        svp: Boolean(ov.svpEnabled),
        pvp: Boolean(ov.pvpEnabled),
        vdp: Boolean(ov.vdpEnabled),
        tpo: Boolean(ov.marketProfileEnabled),
        footprint: Boolean(ov.footprintEnabled),
        hvnProfile: Boolean(ov.hvnProfileEnabled),
        imbalanceLevels: Boolean(ov.imbalanceLevelsEnabled),
        heavyAbsorption: Boolean(ov.heavyAbsorptionEnabled),
      }));

      updateVolumeBubbleSettings({
        enabled: Boolean(ov.volumeBubblesEnabled),
        hidden: false,
        ...(ov.volumeBubbleMode ? { mode: ov.volumeBubbleMode } : {}),
      });

      updateChartSettings({
        showVolume: Boolean(ov.showVolume),
        showHtfCandles: Boolean(ov.htfCandlesEnabled),
        htfCandlesHidden: false,
        ...(ov.htfCandlesMode ? { htfCandlesMode: ov.htfCandlesMode } : {}),
        ...(ov.htfCandlesCustomTimeframes
          ? { htfCandlesCustomTimeframes: ov.htfCandlesCustomTimeframes }
          : {}),
        eventsShowEconomic: Boolean(ov.economicNewsEnabled),
        economicNewsHidden: false,
        showPeriodSeparators: Boolean(ov.periodSeparatorsEnabled),
        ...(typeof ov.periodSeparatorAutoMode === 'boolean'
          ? { periodSeparatorAutoMode: ov.periodSeparatorAutoMode }
          : {}),
        ...(typeof ov.showDayBreak === 'boolean' ? { showDayBreak: ov.showDayBreak } : {}),
        ...(typeof ov.showWeekBreak === 'boolean' ? { showWeekBreak: ov.showWeekBreak } : {}),
        ...(typeof ov.showMonthBreak === 'boolean' ? { showMonthBreak: ov.showMonthBreak } : {}),
        ...(typeof ov.showYearBreak === 'boolean' ? { showYearBreak: ov.showYearBreak } : {}),
        ...(typeof ov.showPrevDayHighLow === 'boolean'
          ? { showPrevDayHighLow: ov.showPrevDayHighLow }
          : {}),
        ...(typeof ov.showPrevWeekHighLow === 'boolean'
          ? { showPrevWeekHighLow: ov.showPrevWeekHighLow }
          : {}),
        ...(typeof ov.showPrevMonthHighLow === 'boolean'
          ? { showPrevMonthHighLow: ov.showPrevMonthHighLow }
          : {}),
        ...(typeof ov.showPrevYearHighLow === 'boolean'
          ? { showPrevYearHighLow: ov.showPrevYearHighLow }
          : {}),
        showTradingSessions: Boolean(ov.tradingSessionsEnabled),
      });
      setActiveIndicatorTemplateId(found.id);
      triggerMobileHaptic('success', hapticsEnabled);
      showToast(`Applied "${found.name}"`, 2_200);
    },
    [updateChartSettings, updateVolumeBubbleSettings, hapticsEnabled, showToast],
  );

  const handleToggleFavoriteIndicatorTemplate = useCallback(
    (templateId: string) => {
      const nowIso = new Date().toISOString();
      indicatorTemplatesUpdatedAtRef.current = Date.now();
      setIndicatorTemplates((prev) =>
        prev.map((t) => (t.id === templateId ? { ...t, favorite: !t.favorite, updatedAt: nowIso } : t)),
      );
      triggerMobileHaptic('light', hapticsEnabled);
    },
    [hapticsEnabled],
  );

  const handleDeleteIndicatorTemplate = useCallback(
    (templateId: string) => {
      const nowMs = Date.now();
      indicatorTemplatesUpdatedAtRef.current = nowMs;
      indicatorTemplateDeletedIdsRef.current[templateId] = nowMs;
      setIndicatorTemplates((prev) => prev.filter((t) => t.id !== templateId));
      setActiveIndicatorTemplateId((prev) => (prev === templateId ? null : prev));
      triggerMobileHaptic('light', hapticsEnabled);
    },
    [hapticsEnabled],
  );

  const handleCreateAlert = (e: React.FormEvent) => {
    e.preventDefault();
    const kind = normalizeAlertSourceKind(alertSourceKind);
    const target = Number(alertTargetPrice);
    const threshold = Number(alertThreshold);
    const period = Math.max(2, Math.min(300, Math.round(Number(alertPeriod) || 14)));
    if (kind === 'price' && (!Number.isFinite(target) || target <= 0)) return;
    if (kind === 'indicator_rsi' && (!Number.isFinite(threshold) || threshold < 0 || threshold > 100)) return;
    if (kind !== 'price' && !Number.isFinite(threshold)) return;
    const nowMs = Date.now();
    const item: PriceAlertItem = {
      id: `al_${nowMs.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      instrumentId: normalizeInstrumentIdForSync(activeSymbol.id),
      symbol: activeSymbol.symbol,
      displayName: activeSymbol.displayName,
      targetPrice: kind === 'price' ? target : threshold,
      condition: alertCondition,
      triggerMode: 'once',
      status: 'ACTIVE',
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
      sourceKind: kind,
      indicatorPeriod: kind !== 'price' ? period : undefined,
      indicatorThreshold: kind !== 'price' ? threshold : undefined,
      playSound: true,
      soundType: alertSoundType,
      showToast: true,
    };
    setAlerts((prev) => [item, ...prev]);
    if (!notificationsEnabled) {
      void requestMobileNotificationPermission().then((res) => {
        if (res.granted) setNotificationsEnabled(true);
      });
    }
  };

  const handleSaveDrawingAlert = (payload: {
    drawing: ChartDrawingObject;
    condition: PriceAlertCondition;
    triggerMode: PriceAlertTriggerMode;
    message: string;
    soundType: AlertSoundType;
  }) => {
    const target = payload.drawing.points[0]?.price;
    if (!Number.isFinite(target) || (target ?? 0) <= 0) return;
    handleSelectAlertSound(payload.soundType, false);
    const nowMs = Date.now();
    const existing = alertsRef.current.find((a) => a.drawingId === payload.drawing.id) ?? null;
    if (existing) {
      setAlerts((prev) =>
        prev.map((a) =>
          a.id === existing.id
            ? {
                ...a,
                targetPrice: target!,
                condition: payload.condition,
                triggerMode: payload.triggerMode,
                message: payload.message || undefined,
                soundType: payload.soundType,
                playSound: true,
                status: 'ACTIVE',
                updatedAtMs: nowMs,
              }
            : a,
        ),
      );
    } else {
      const item: PriceAlertItem = {
        id: `al_${nowMs.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        instrumentId: normalizeInstrumentIdForSync(activeSymbol.id),
        symbol: activeSymbol.symbol,
        displayName: activeSymbol.displayName,
        targetPrice: target!,
        condition: payload.condition,
        triggerMode: payload.triggerMode,
        message: payload.message || undefined,
        drawingId: payload.drawing.id,
        status: 'ACTIVE',
        createdAtMs: nowMs,
        updatedAtMs: nowMs,
        sourceKind: 'price',
        playSound: true,
        soundType: payload.soundType,
        showToast: true,
      };
      setAlerts((prev) => [item, ...prev]);
    }
    setDrawingAlertModalOpen(false);
    triggerMobileHaptic('success', hapticsEnabled);
    const label = payload.drawing.tool === 'hray' ? 'Horizontal Ray' : 'Horizontal Line';
    showToast(`${label} alert set @ ${target!.toFixed(activeSymbol.pricePrecision)}`, 3_000);
    if (!notificationsEnabled) {
      void requestMobileNotificationPermission().then((res) => {
        if (res.granted) setNotificationsEnabled(true);
      });
    }
  };

  const handleDeleteAlert = (id: string) => {
    sharedCloudSyncClient.recordLocalDeletion('alert', id);
    setAlerts((prev) => prev.filter((a) => a.id !== id));
  };

  const resolveOptionUnderlyingInstrument = useCallback(
    (optProvider: 'NSE' | 'COINDCX', underlyingRaw: string): MobileSymbolEntry | null => {
      const und = underlyingRaw.trim().toUpperCase();
      if (optProvider === 'NSE') {
        const candidates =
          und === 'NIFTY'
            ? ['NIFTY50', 'NIFTY', 'NIFTY 50']
            : und === 'BANKNIFTY'
              ? ['BANKNIFTY', 'NIFTYBANK']
              : [und];
        const match = mobileCatalog.find(
          (s) =>
            (s.provider === 'FYERS' || s.provider === 'NSE' || s.category === 'INDIAN') &&
            candidates.includes(s.symbol.toUpperCase().replace(/\s+/g, '')),
        );
        if (match) return match;
        const isIdx = und === 'NIFTY' || und === 'BANKNIFTY' || und === 'FINNIFTY' || und === 'MIDCPNIFTY' || und === 'NIFTYNXT50';
        const normSym = und === 'NIFTY' ? 'NIFTY50' : und;
        const synthetic: MobileSymbolEntry = {
          id: `FYERS:${isIdx ? 'INDEX' : 'STOCK'}:${normSym}`,
          symbol: normSym,
          displayName: `${normSym} (NSE)`,
          category: 'INDIAN',
          provider: 'FYERS',
          productType: isIdx ? 'INDEX' : 'STOCK',
          providerPair: `NSE:${normSym}${isIdx ? '-INDEX' : '-EQ'}`,
          pricePrecision: 2,
          pipSize: 0.05,
        };
        setMobileCatalog((prev) => (prev.some((x) => x.id === synthetic.id) ? prev : [...prev, synthetic]));
        return synthetic;
      }

      const targetSym = `${und}USDT`;
      const cdxMatch =
        mobileCatalog.find(
          (s) =>
            s.provider.startsWith('COINDCX') &&
            s.symbol.toUpperCase() === targetSym,
        ) ??
        mobileCatalog.find(
          (s) =>
            s.provider.startsWith('BINANCE') &&
            s.symbol.toUpperCase() === targetSym,
        );
      if (cdxMatch) return cdxMatch;
      const synthetic: MobileSymbolEntry = {
        id: `COINDCX:FUTURES:${targetSym}`,
        symbol: targetSym,
        displayName: `${und} / USDT Perp (CoinDCX)`,
        category: 'CRYPTO',
        provider: 'COINDCX_FUTURES',
        productType: 'FUTURES',
        providerPair: `B-${und}_USDT`,
        pricePrecision: und === 'BTC' || und === 'ETH' ? 2 : 4,
        pipSize: und === 'BTC' || und === 'ETH' ? 0.01 : 0.0001,
      };
      setMobileCatalog((prev) => (prev.some((x) => x.id === synthetic.id) ? prev : [...prev, synthetic]));
      return synthetic;
    },
    [mobileCatalog],
  );

  const handleOpenOptionUnderlyingChart = useCallback(
    (optProvider: 'NSE' | 'COINDCX', underlyingRaw: string) => {
      const target = resolveOptionUnderlyingInstrument(optProvider, underlyingRaw);
      if (target) {
        setSelectedInstrumentId(target.id);
      }
      setMobilePrimaryTab('chart');
    },
    [resolveOptionUnderlyingInstrument],
  );

  const registerOptionSymbolEntry = useCallback(
    (meta: SyncedOptionContractMeta): MobileSymbolEntry => {
      const entry = buildMobileOptionSymbolEntry(meta);
      setCustomOptionSymbols((prev) => {
        const filtered = prev.filter((s) => s.id !== entry.id);
        return [entry, ...filtered].slice(0, 24);
      });
      setMobileCatalog((prev) => {
        const idx = prev.findIndex((s) => s.id === entry.id);
        if (idx >= 0) {
          const copy = prev.slice();
          copy[idx] = entry;
          return copy;
        }
        return [entry, ...prev];
      });
      if (Number.isFinite(meta.ltp) && meta.ltp > 0) {
        setWatchlistQuotes((prev) => ({
          ...prev,
          [entry.id]: {
            price: meta.ltp,
            bid: meta.bid ?? null,
            ask: meta.ask ?? null,
            changePct: prev[entry.id]?.changePct ?? 0,
          },
        }));
      }
      return entry;
    },
    [],
  );

  const handleOpenOptionStrikeChart = useCallback(
    (payload: {
      provider: MobileOptionsProvider;
      underlying: string;
      leg: MobileOptionLeg;
      lotSize: number;
      spotPrice: number;
    }) => {
      triggerMobileHaptic('light', hapticsEnabled);
      const isNse = payload.provider === 'NSE';
      const nowMs = Date.now();
      const baseMeta: SyncedOptionContractMeta = {
        provider: payload.provider,
        underlying: payload.underlying.toUpperCase(),
        expiry: payload.leg.expiry,
        expiryFormatted: payload.leg.expiryDateFormatted || payload.leg.expiry,
        strike: payload.leg.strike,
        side: payload.leg.side,
        lotSize: isNse
          ? Math.max(1, Math.round(payload.lotSize || getIndianLotSize(payload.underlying, true)))
          : Math.max(1, Math.round(payload.lotSize || 1)),
        ltp: payload.leg.ltp,
        iv: payload.leg.iv,
        delta: payload.leg.delta,
        theta: payload.leg.theta,
        gamma: payload.leg.gamma,
        vega: payload.leg.vega,
        oi: payload.leg.oi,
        volume: payload.leg.volume,
        bid: payload.leg.bid,
        ask: payload.leg.ask,
        entrySpotPrice: Number.isFinite(payload.spotPrice) && payload.spotPrice > 0 ? payload.spotPrice : undefined,
        fyersContractSymbol:
          isNse && /^(?:NSE|BSE|MCX):/i.test(String(payload.leg.symbol || '').trim())
            ? String(payload.leg.symbol).trim().toUpperCase()
            : undefined,
      };
      const meta: SyncedOptionContractMeta = {
        ...baseMeta,
        expiryMs: resolveOptionExpiryMs(baseMeta, nowMs),
      };
      const entry = registerOptionSymbolEntry(meta);
      setActivePaperAccountId(isNse ? 'nse_inr' : 'coindcx_usd');
      setSelectedInstrumentId(entry.id);
      setMobilePrimaryTab('chart');
    },
    [hapticsEnabled, registerOptionSymbolEntry],
  );

  const handlePlaceOptionPaperOrder = useCallback(
    (payload: {
      provider: MobileOptionsProvider;
      underlying: string;
      leg: MobileOptionLeg;
      side: 'LONG' | 'SHORT';
      lots: number;
      lotSize: number;
      spotPrice?: number;
    }): boolean => {
      const px = payload.leg.ltp;
      if (!Number.isFinite(px) || px <= 0) {
        showToast('Live option LTP unavailable for this strike.', 3_000);
        return false;
      }
      const nowMs = Date.now();
      const optSession = getMarketSessionStatus({
        symbol: payload.underlying,
        provider: payload.provider === 'NSE' ? 'FYERS' : 'COINDCX',
        assetCategory: payload.provider === 'NSE' ? 'INDIAN_FNO' : 'CRYPTO_OPTIONS',
        nowMs,
      });
      if (!optSession.isOpen) {
        triggerMobileHaptic('medium', hapticsEnabled);
        showToast(
          optSession.reason || `Market is closed (${optSession.sessionLabel}). Market option orders are paused.`,
          3_800,
        );
        return false;
      }
      const isNse = payload.provider === 'NSE';
      const accountId: PaperAccountId = isNse ? 'nse_inr' : 'coindcx_usd';
      const currency: 'INR' | 'USD' = getPaperAccountCurrency(accountId);
      const safeLots = Math.max(1, Math.round(payload.lots || 1));
      const safeLotSize = isNse
        ? payload.lotSize && payload.lotSize > 1
          ? Math.round(payload.lotSize)
          : getIndianLotSize(payload.underlying, true)
        : 1;
      const totalQty = safeLots * safeLotSize;

      const baseMeta: SyncedOptionContractMeta = {
        provider: payload.provider,
        underlying: payload.underlying.toUpperCase(),
        expiry: payload.leg.expiry,
        expiryFormatted: payload.leg.expiryDateFormatted || payload.leg.expiry,
        strike: payload.leg.strike,
        side: payload.leg.side,
        lotSize: safeLotSize,
        ltp: px,
        iv: payload.leg.iv,
        delta: payload.leg.delta,
        theta: payload.leg.theta,
        gamma: payload.leg.gamma,
        vega: payload.leg.vega,
        oi: payload.leg.oi,
        volume: payload.leg.volume,
        bid: payload.leg.bid,
        ask: payload.leg.ask,
        entrySpotPrice:
          typeof payload.spotPrice === 'number' && Number.isFinite(payload.spotPrice) && payload.spotPrice > 0
            ? payload.spotPrice
            : undefined,
        fyersContractSymbol:
          isNse && /^(?:NSE|BSE|MCX):/i.test(String(payload.leg.symbol || '').trim())
            ? String(payload.leg.symbol).trim().toUpperCase()
            : undefined,
      };
      const meta: SyncedOptionContractMeta = {
        ...baseMeta,
        expiryMs: resolveOptionExpiryMs(baseMeta, nowMs),
      };
      const entry = registerOptionSymbolEntry(meta);

      const { entryFee, marginRequired: marginUsed, displayMultiplier } = calculateMobileEntryFeeAndMargin({
        accountId,
        instrumentId: entry.id,
        symbol: entry.symbol,
        side: payload.side,
        price: px,
        qty: totalQty,
        lots: safeLots,
        lotSize: safeLotSize,
        optionMeta: meta,
      });

      const wallet = paperWalletsRef.current[accountId];
      const usedInAccount = paperPositionsRef.current
        .filter(
          (p) =>
            (p.accountId ??
              resolvePaperAccountIdForInstrument({
                instrumentId: p.instrumentId,
                symbol: p.symbol,
                currency: p.currency,
              })) === accountId,
        )
        .reduce(
          (sum, p) =>
            sum + (typeof p.marginUsed === 'number' && p.marginUsed > 0 ? p.marginUsed : p.entryPrice * p.qty),
          0,
        );
      const avail = Math.max(0, wallet.balance - usedInAccount);
      if (marginUsed > avail) {
        triggerMobileHaptic('medium', hapticsEnabled);
        showToast(
          `Insufficient ${PAPER_ACCOUNT_META[accountId].shortLabel} margin · Need ${formatPaperCurrency(marginUsed, currency)} (Avail ${formatPaperCurrency(avail, currency)})`,
          4_000,
        );
        return false;
      }

      paperAccountsUpdatedAtRef.current = nowMs;
      triggerMobileHaptic('success', hapticsEnabled);
      const pos: WebPaperPosition = {
        id: `pos_${nowMs.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        accountId,
        currency,
        instrumentId: entry.id,
        symbol: entry.symbol,
        displayName: entry.displayName,
        side: payload.side,
        qty: totalQty,
        lots: safeLots,
        lotSize: safeLotSize,
        entryPrice: px,
        marginUsed,
        entryFee,
        multiplier: displayMultiplier,
        openedAtMs: nowMs,
        pricePrecision: entry.pricePrecision,
        optionMeta: meta,
      };
      paperPositionsRef.current = [pos, ...paperPositionsRef.current];
      setActivePaperAccountId(accountId);
      setPaperPositions((prev) => [pos, ...prev]);
      const fillQuoteCurrency: 'INR' | 'USD' = payload.provider === 'NSE' ? 'INR' : 'USD';
      showToast(
        `${payload.side === 'LONG' ? 'Bought' : 'Sold'} ${safeLots}L (${totalQty} qty) ${entry.symbol} @ ${formatPaperCurrency(px, fillQuoteCurrency)} · Fee ${formatPaperCurrency(entryFee, currency)}`,
        3_800,
      );
      return true;
    },
    [hapticsEnabled, registerOptionSymbolEntry, showToast],
  );

  const handleCreateOptionStrikeAlert = useCallback(
    (payload: { provider: 'NSE' | 'COINDCX'; underlying: string; strike: number; spotPrice: number }) => {
      if (!Number.isFinite(payload.strike) || payload.strike <= 0) return;
      const inst = resolveOptionUnderlyingInstrument(payload.provider, payload.underlying);
      const nowMs = Date.now();
      const condition: PriceAlertCondition =
        payload.spotPrice > 0 && payload.strike < payload.spotPrice ? 'crossing_down' : 'crossing_up';
      const item: PriceAlertItem = {
        id: `al_${nowMs.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        instrumentId: normalizeInstrumentIdForSync(inst?.id || `${payload.provider}:${payload.underlying}`),
        symbol: inst?.symbol || payload.underlying,
        displayName: inst?.displayName || `${payload.underlying} (${payload.provider})`,
        targetPrice: payload.strike,
        condition,
        triggerMode: 'once',
        message: `${payload.provider} ${payload.underlying} Option Strike ${payload.strike}`,
        status: 'ACTIVE',
        createdAtMs: nowMs,
        updatedAtMs: nowMs,
        sourceKind: 'price',
        playSound: true,
        soundType: alertSoundType,
        showToast: true,
      };
      setAlerts((prev) => [item, ...prev]);
      showToast(`${payload.underlying} strike alert set @ ${payload.strike}`, 3_000);
      if (!notificationsEnabled) {
        void requestMobileNotificationPermission().then((res) => {
          if (res.granted) setNotificationsEnabled(true);
        });
      }
    },
    [resolveOptionUnderlyingInstrument, notificationsEnabled, alertSoundType, showToast],
  );

  // Simulated Paper Trade handlers + Favorites & Fullscreen helpers
  const handleToggleFavorite = useCallback(
    (instrumentId: string) => {
      triggerMobileHaptic('light', hapticsEnabled);
      favoritesUpdatedAtRef.current = Date.now();
      setFavorites((prev) =>
        prev.includes(instrumentId) ? prev.filter((id) => id !== instrumentId) : [instrumentId, ...prev],
      );
    },
    [hapticsEnabled],
  );

  const handleToggleMobileFullscreen = useCallback(() => {
    triggerMobileHaptic('medium', hapticsEnabled);
    setMobileFullscreen((prev) => {
      const next = !prev;
      setActiveSheet('none');
      setIndicatorsDropdownOpen(false);
      void setMobileLandscapeFullscreen(next);
      return next;
    });
  }, [hapticsEnabled]);

  const handlePlacePaperTrade = (
    side: 'LONG' | 'SHORT',
    qtyOrLotsOverride?: number,
    orderOpts?: {
      slPrice?: number | null;
      tpPrice?: number | null;
      entryPriceOverride?: number;
      symbolOverride?: MobileSymbolEntry;
      silentPrefix?: string;
      isMaker?: boolean;
      leverage?: number;
    },
  ): boolean => {
    const targetSym = orderOpts?.symbolOverride ?? activeSymbol;
    const isOption = targetSym.productType === 'OPTIONS' || Boolean(targetSym.optionMeta);
    const quotePx =
      orderOpts?.entryPriceOverride !== undefined
        ? orderOpts.entryPriceOverride
        : isOption && side === 'LONG' && liveActiveQuote?.ask && liveActiveQuote.ask > 0
          ? liveActiveQuote.ask
          : isOption && side === 'SHORT' && liveActiveQuote?.bid && liveActiveQuote.bid > 0
            ? liveActiveQuote.bid
            : liveQuotePrice;
    const px = quotePx ?? latestBar?.close ?? null;
    const rawQty = qtyOrLotsOverride !== undefined ? qtyOrLotsOverride : mobileOrderQty || Number(paperQtyInput);
    if (px === null || !Number.isFinite(px) || px <= 0 || !Number.isFinite(rawQty) || rawQty <= 0) return false;

    const nowMs = Date.now();
    const tradeSession = getMarketSessionStatus({
      symbol: targetSym.symbol,
      instrumentId: targetSym.id,
      provider: targetSym.provider,
      assetCategory: targetSym.category,
      nowMs,
    });
    if (!tradeSession.isOpen) {
      triggerMobileHaptic('medium', hapticsEnabled);
      showToast(
        tradeSession.reason ||
          `Market is closed (${tradeSession.sessionLabel}). Use Limit/Stop for AMO or wait for market open.`,
        3_800,
      );
      return false;
    }

    const accountId = resolvePaperAccountIdForInstrument({
      instrumentId: targetSym.id,
      symbol: targetSym.symbol,
      provider: targetSym.provider,
      category: targetSym.category,
    });
    const isNse = accountId === 'nse_inr';
    const currency: 'INR' | 'USD' = getPaperAccountCurrency(accountId);
    const lotSize = isOption
      ? isNse
        ? targetSym.optionMeta?.lotSize && targetSym.optionMeta.lotSize > 1
          ? Math.round(targetSym.optionMeta.lotSize)
          : getIndianLotSize(targetSym.optionMeta?.underlying || targetSym.symbol, true)
        : Math.max(1, targetSym.optionMeta?.lotSize || 1)
      : 1;
    const lots = isNse && isOption ? Math.max(1, Math.round(rawQty)) : undefined;
    const totalQty = isNse && isOption ? lots! * lotSize : isNse ? Math.max(1, Math.round(rawQty)) : rawQty;
    const optionMetaWithTiming: SyncedOptionContractMeta | undefined = targetSym.optionMeta
      ? {
          ...targetSym.optionMeta,
          ltp: px,
          expiryMs: resolveOptionExpiryMs(targetSym.optionMeta, nowMs),
          entrySpotPrice:
            targetSym.optionMeta.entrySpotPrice && targetSym.optionMeta.entrySpotPrice > 0
              ? targetSym.optionMeta.entrySpotPrice
              : resolveOptionUnderlyingSpot(targetSym.optionMeta, targetSym.id, px, watchlistQuotesRef.current),
        }
      : undefined;

    const normalizedTargetSymKey = targetSym.symbol.replace(/^COINDCX_(?:FUTURES|SPOT):/i, '').toUpperCase();
    const resolvedPaperLeverage =
      orderOpts?.leverage ??
      (resolveCoinDcxLiveMarketType(targetSym) === 'FUTURES'
        ? coinDcxScriptLeverages[normalizedTargetSymKey]?.leverage ?? coinDcxLiveStatus?.defaultLeverage ?? 5
        : undefined);

    const { entryFee, marginRequired: marginUsed, displayMultiplier } = calculateMobileEntryFeeAndMargin({
      accountId,
      instrumentId: targetSym.id,
      symbol: targetSym.symbol,
      side,
      price: px,
      qty: totalQty,
      lots,
      lotSize: isOption ? lotSize : undefined,
      leverage: resolvedPaperLeverage,
      isMaker: Boolean(orderOpts?.isMaker),
      optionMeta: optionMetaWithTiming,
      quotes: watchlistQuotesRef.current,
      activeSymbolId: activeSymbolRef.current.id,
      activeLivePrice: liveQuotePriceRef.current ?? latestBarCloseRef.current,
    });

    const wallet = paperWalletsRef.current[accountId];
    const usedInAccount = paperPositionsRef.current
      .filter(
        (p) =>
          (p.accountId ??
            resolvePaperAccountIdForInstrument({
              instrumentId: p.instrumentId,
              symbol: p.symbol,
              currency: p.currency,
            })) === accountId,
      )
      .reduce(
        (sum, p) =>
          sum + (typeof p.marginUsed === 'number' && p.marginUsed > 0 ? p.marginUsed : p.entryPrice * p.qty),
        0,
      );
    const avail = Math.max(0, wallet.balance - usedInAccount);
    if (marginUsed > avail) {
      triggerMobileHaptic('medium', hapticsEnabled);
      showToast(
        `Insufficient ${PAPER_ACCOUNT_META[accountId].shortLabel} margin (${formatPaperCurrency(avail, currency)} available)`,
        3_800,
      );
      return false;
    }

    const cleanSl =
      typeof orderOpts?.slPrice === 'number' && Number.isFinite(orderOpts.slPrice) && orderOpts.slPrice > 0
        ? orderOpts.slPrice
        : null;
    const cleanTp =
      typeof orderOpts?.tpPrice === 'number' && Number.isFinite(orderOpts.tpPrice) && orderOpts.tpPrice > 0
        ? orderOpts.tpPrice
        : null;

    paperAccountsUpdatedAtRef.current = nowMs;
    triggerMobileHaptic('success', hapticsEnabled);
    const pos: WebPaperPosition = {
      id: `pos_${nowMs.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      accountId,
      currency,
      instrumentId: targetSym.id,
      symbol: targetSym.symbol,
      displayName: targetSym.displayName,
      side,
      qty: totalQty,
      lots,
      lotSize: isOption ? lotSize : undefined,
      entryPrice: px,
      slPrice: cleanSl,
      tpPrice: cleanTp,
      marginUsed,
      entryFee,
      isMaker: orderOpts?.isMaker ? true : undefined,
      multiplier: displayMultiplier,
      openedAtMs: nowMs,
      pricePrecision: targetSym.pricePrecision,
      optionMeta: optionMetaWithTiming,
    };
    paperPositionsRef.current = [pos, ...paperPositionsRef.current];
    setActivePaperAccountId(accountId);
    setPaperPositions((prev) => [pos, ...prev]);
    const qtyLabel = lots
      ? `${lots}L (${totalQty} qty)`
      : accountId === 'exness_usd'
        ? `${totalQty} Lot`
        : `${totalQty}`;
    const slTpNote = [
      cleanSl ? `SL ${cleanSl.toFixed(targetSym.pricePrecision)}` : '',
      cleanTp ? `TP ${cleanTp.toFixed(targetSym.pricePrecision)}` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    const prefix = orderOpts?.silentPrefix ? `${orderOpts.silentPrefix} · ` : '';
    const fillPriceSym =
      targetSym.provider.startsWith('COINDCX') && !targetSym.symbol.toUpperCase().endsWith('INR')
        ? '$'
        : currency === 'INR'
          ? '₹'
          : '$';
    showToast(
      `${prefix}${PAPER_ACCOUNT_META[accountId].shortLabel} · ${side === 'LONG' ? 'Bought' : 'Sold'} ${qtyLabel} ${targetSym.symbol} @ ${fillPriceSym}${px.toFixed(targetSym.pricePrecision)}${slTpNote ? ` (${slTpNote})` : ''}`,
      3_800,
    );
    return true;
  };

  const refreshCoinDcxLiveAccount = useCallback(async () => {
    const token = await sharedCloudSyncClient.ensureFreshAccessToken();
    const workerUrl = (cloudState.serverUrl || DEFAULT_CLOUD_SYNC_URL).trim();
    if (!allowCoinDcxRealTrading || !token) return;
    const seq = ++coinDcxRefreshSeqRef.current;
    setCoinDcxLiveLoading(true);
    try {
      const spotMarket =
        resolveCoinDcxLiveMarketType(activeSymbolRef.current) === 'SPOT'
          ? activeSymbolRef.current.symbol
          : undefined;
      const acct = await fetchCoinDcxLiveAccountSnapshot(workerUrl, token, { spotMarket });
      if (coinDcxRefreshSeqRef.current === seq && acct) {
        setCoinDcxLiveAccount(acct);
      }
    } catch {
      // Non-fatal refresh error
    } finally {
      if (coinDcxRefreshSeqRef.current === seq) {
        setCoinDcxLiveLoading(false);
      }
    }
  }, [allowCoinDcxRealTrading, cloudState.serverUrl]);

  useEffect(() => {
    if (!vaultReady || !allowCoinDcxRealTrading || (!cloudState.token && !cloudState.refreshToken)) {
      setCoinDcxLiveStatus(null);
      setCoinDcxLiveAccount(null);
      setCoinDcxExecutionMode('PAPER');
      return;
    }
    let active = true;
    const workerUrl = (cloudState.serverUrl || DEFAULT_CLOUD_SYNC_URL).trim();
    void (async () => {
      const freshToken = await sharedCloudSyncClient.ensureFreshAccessToken();
      if (!active || !freshToken) return;
      const st = await fetchCoinDcxLiveStatus(workerUrl, freshToken);
      if (!active) return;
      setCoinDcxLiveStatus(st);
      if (!st?.connected) {
        setCoinDcxExecutionMode('PAPER');
      }
    })();
    return () => {
      active = false;
    };
  }, [vaultReady, allowCoinDcxRealTrading, cloudState.token, cloudState.refreshToken, cloudState.serverUrl]);

  // Cleanup settlement follow-up refresh timer on unmount
  useEffect(() => {
    return () => {
      if (coinDcxFollowUpTimerRef.current !== null) {
        clearTimeout(coinDcxFollowUpTimerRef.current);
        coinDcxFollowUpTimerRef.current = null;
      }
    };
  }, []);

  const scheduleCoinDcxFollowUpRefresh = useCallback(() => {
    if (coinDcxFollowUpTimerRef.current !== null) {
      clearTimeout(coinDcxFollowUpTimerRef.current);
    }
    coinDcxFollowUpTimerRef.current = setTimeout(() => {
      coinDcxFollowUpTimerRef.current = null;
      void refreshCoinDcxLiveAccount();
    }, 1_500);
  }, [refreshCoinDcxLiveAccount]);

  // Poll live CoinDCX positions, wallets & open orders every 7s ONLY while Trade -> CoinDCX Live is visible & foreground
  useEffect(() => {
    if (!allowCoinDcxRealTrading || (!cloudState.token && !cloudState.refreshToken) || !coinDcxLiveStatus?.connected) return;
    if (mobilePrimaryTab !== 'trade' || !coinDcxLiveTabVisible) return;
    let cancelled = false;
    let timer: ReturnType<typeof setInterval> | null = null;
    const isForeground = () =>
      mobileAppIsActiveRef.current && (typeof document === 'undefined' || !document.hidden);
    const stopTimer = () => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    };
    const startTimer = () => {
      if (cancelled || timer !== null || !isForeground()) return;
      timer = setInterval(() => {
        if (!cancelled && isForeground()) {
          void refreshCoinDcxLiveAccount();
        }
      }, 7_000);
    };
    if (isForeground()) {
      void refreshCoinDcxLiveAccount();
      startTimer();
    }
    // registerMobileAppStateChange already wraps visibilitychange — single listener avoids duplicate CoinDCX API calls
    const stopAppState = registerMobileAppStateChange((isActive) => {
      mobileAppIsActiveRef.current = isActive;
      if (cancelled) return;
      if (isActive) {
        startTimer();
        void coordinateForegroundAuthRefresh().then(() => {
          if (!cancelled && isForeground()) {
            void refreshCoinDcxLiveAccount();
          }
        });
      } else {
        stopTimer();
      }
    });
    return () => {
      cancelled = true;
      stopTimer();
      stopAppState();
    };
  }, [
    allowCoinDcxRealTrading,
    cloudState.token,
    cloudState.refreshToken,
    coinDcxLiveStatus?.connected,
    mobilePrimaryTab,
    coinDcxLiveTabVisible,
    refreshCoinDcxLiveAccount,
    coordinateForegroundAuthRefresh,
  ]);

  const activeCoinDcxInstrumentType = useMemo(
    () => resolveCoinDcxLiveMarketType(activeSymbol),
    [activeSymbol],
  );

  const activeCoinDcxLiveMarket = useMemo(() => {
    if (!allowCoinDcxRealTrading || !coinDcxLiveStatus?.connected) return null;
    return activeCoinDcxInstrumentType;
  }, [allowCoinDcxRealTrading, coinDcxLiveStatus?.connected, activeCoinDcxInstrumentType]);

  const isCoinDcxLiveActiveOnChart = activeCoinDcxLiveMarket !== null && coinDcxExecutionMode === 'LIVE';
  const isActiveCoinDcxFuturesChart = activeCoinDcxInstrumentType === 'FUTURES';
  const activeCoinDcxScriptKey = useMemo(
    () => activeSymbol.symbol.replace(/^COINDCX_(?:FUTURES|SPOT):/i, '').toUpperCase(),
    [activeSymbol.symbol],
  );

  // Strict symbol-matched spec guard: prevents previous symbol's 150x spec from leaking onto newly selected pair during fetch!
  const matchedActiveCoinDcxFuturesSpec = useMemo(() => {
    if (!isActiveCoinDcxFuturesChart || !activeCoinDcxFuturesSpec) return null;
    const specSym = activeCoinDcxFuturesSpec.symbol.replace(/^COINDCX_FUTURES:/i, '').toUpperCase();
    return specSym === activeCoinDcxScriptKey ? activeCoinDcxFuturesSpec : null;
  }, [isActiveCoinDcxFuturesChart, activeCoinDcxFuturesSpec, activeCoinDcxScriptKey]);

  const saveCoinDcxScriptLeveragePref = useCallback(
    (opts: {
      symbol: string;
      leverage: number;
      marginCurrency: CoinDcxMarginCurrency;
      marginMode: CoinDcxMarginMode;
      maxLeverage?: number;
    }) => {
      const key = opts.symbol.replace(/^COINDCX_(?:FUTURES|SPOT):/i, '').toUpperCase();
      if (!key) return;
      const numLev = Number(opts.leverage);
      if (!Number.isFinite(numLev)) return;
      const safeLev = Math.max(1, Math.min(200, Math.round(numLev)));
      const safeCcy: CoinDcxMarginCurrency = opts.marginCurrency === 'USDT' ? 'USDT' : 'INR';
      const safeMode: CoinDcxMarginMode = safeCcy === 'USDT' && opts.marginMode === 'crossed' ? 'crossed' : 'isolated';
      const safeMax =
        typeof opts.maxLeverage === 'number' && Number.isFinite(opts.maxLeverage) && opts.maxLeverage >= 1 && opts.maxLeverage <= 200
          ? Math.floor(opts.maxLeverage)
          : undefined;
      setCoinDcxScriptLeverages((prev) => {
        const merged = {
          ...prev,
          [key]: {
            leverage: safeLev,
            marginCurrency: safeCcy,
            marginMode: safeMode,
            maxLeverage: safeMax ?? prev[key]?.maxLeverage,
            updatedAtMs: Date.now(),
          },
        };
        // LRU cap at 80 scripts to bound localStorage memory cleanly
        const entries = Object.entries(merged);
        const bounded =
          entries.length > 80
            ? Object.fromEntries(entries.sort((a, b) => b[1].updatedAtMs - a[1].updatedAtMs).slice(0, 80))
            : merged;
        try {
          window.localStorage.setItem('insiderview_coindcx_script_lev_v1', JSON.stringify(bounded));
        } catch {
          // ignore storage quota
        }
        return bounded;
      });
    },
    [],
  );

  const activeCoinDcxScriptPref = useMemo(() => {
    const saved = coinDcxScriptLeverages[activeCoinDcxScriptKey];
    const fallbackCcy: CoinDcxMarginCurrency = coinDcxLiveStatus?.defaultMarginCurrency || 'INR';
    const fallbackMode: CoinDcxMarginMode = coinDcxLiveStatus?.defaultMarginMode || 'isolated';
    const fallbackLev = coinDcxLiveStatus?.defaultLeverage || 5;
    const rawLev = saved?.leverage ?? fallbackLev;
    const pairMax =
      matchedActiveCoinDcxFuturesSpec && matchedActiveCoinDcxFuturesSpec.marketType === 'FUTURES'
        ? resolveCoinDcxDynamicLeverageInfo(matchedActiveCoinDcxFuturesSpec, 'BUY', 0).pairMaxLeverage
        : null;
    const clampedLev = pairMax !== null ? Math.min(pairMax, Math.max(1, rawLev)) : Math.max(1, rawLev);
    const resolvedCcy = saved?.marginCurrency ?? fallbackCcy;
    const rawMode = saved?.marginMode ?? fallbackMode;
    const resolvedMode: CoinDcxMarginMode = resolvedCcy === 'INR' && rawMode === 'crossed' ? 'isolated' : rawMode;
    return {
      leverage: clampedLev,
      marginCurrency: resolvedCcy,
      marginMode: resolvedMode,
      maxLeverage: pairMax ?? saved?.maxLeverage ?? null,
    };
  }, [
    coinDcxScriptLeverages,
    activeCoinDcxScriptKey,
    coinDcxLiveStatus?.defaultMarginCurrency,
    coinDcxLiveStatus?.defaultMarginMode,
    coinDcxLiveStatus?.defaultLeverage,
    matchedActiveCoinDcxFuturesSpec,
  ]);

  const savedCoinDcxLeverageSummaries = useMemo<SavedCoinDcxScriptLeverageSummary[]>(() => {
    return Object.entries(coinDcxScriptLeverages)
      .sort((a, b) => b[1].updatedAtMs - a[1].updatedAtMs)
      .slice(0, 5)
      .map(([sym, pref]) => ({
        symbol: sym,
        leverage: pref.leverage,
        maxLeverage: pref.maxLeverage,
      }));
  }, [coinDcxScriptLeverages]);

  useEffect(() => {
    if (!isActiveCoinDcxFuturesChart) {
      setActiveCoinDcxFuturesSpec(null);
      setActiveCoinDcxSpecLoading(false);
      return;
    }
    const marginCurrency = activeCoinDcxScriptPref.marginCurrency || 'INR';
    const workerUrl = (cloudState.serverUrl || DEFAULT_CLOUD_SYNC_URL).trim();
    const cached = peekCachedCoinDcxInstrumentSpec({
      marketType: 'FUTURES',
      symbol: activeSymbol.symbol,
      pair: activeSymbol.providerPair,
      marginCurrency,
    });
    if (cached) {
      setActiveCoinDcxFuturesSpec(cached);
      setActiveCoinDcxSpecLoading(false);
      return;
    }
    let active = true;
    // Clear stale spec from previous symbol immediately before async fetch!
    setActiveCoinDcxFuturesSpec(null);
    setActiveCoinDcxSpecLoading(true);
    void fetchCoinDcxInstrumentSpecClient(workerUrl, cloudState.token, {
      marketType: 'FUTURES',
      symbol: activeSymbol.symbol,
      pair: activeSymbol.providerPair,
      marginCurrency,
    })
      .then((spec) => {
        if (active) setActiveCoinDcxFuturesSpec(spec);
      })
      .finally(() => {
        if (active) setActiveCoinDcxSpecLoading(false);
      });
    return () => {
      active = false;
    };
  }, [
    cloudState.token,
    cloudState.serverUrl,
    isActiveCoinDcxFuturesChart,
    activeCoinDcxScriptPref.marginCurrency,
    activeSymbol.symbol,
    activeSymbol.providerPair,
  ]);

  const activeCoinDcxMaxLeverage = activeCoinDcxScriptPref.maxLeverage;

  /**
   * Shared Tier 1 + Tier 2 fail-closed live-trading guard for ALL CoinDCX live mutations
   * (orders, TP/SL edits, order cancels, and emergency exits).
   */
  const assertLiveTradingSecurityGate = useCallback(
    async (opts: {
      title: string;
      subtitle: string;
      allowEmergencyBiometricOverride?: boolean;
    }): Promise<boolean> => {
      let compromisedOnNative = false;
      if (isNativeCapacitorApp()) {
        const liveIntegrity = await getNativeDeviceIntegrityStatus();
        setDeviceIntegrity(liveIntegrity);
        if (!liveIntegrity.ok || liveIntegrity.liveTradingBlocked) {
          compromisedOnNative = true;
          if (!opts.allowEmergencyBiometricOverride) {
            triggerMobileHaptic('medium', hapticsEnabled);
            showToast(
              `Blocked for security: ${liveIntegrity.reasons.map(formatIntegrityReasonLabel).join(', ') || 'device integrity verification failed'}.`,
              5_000,
            );
            return false;
          }
        }
      }
      const needBiometric =
        (biometricOrderLockEnabled && biometricStatus.available) || compromisedOnNative;
      if (needBiometric) {
        if (!biometricStatus.available) {
          triggerMobileHaptic('medium', hapticsEnabled);
          showToast('Blocked: biometric/PIN verification is required on flagged devices.', 4_500);
          return false;
        }
        const bioAuth = await authenticateNativeBiometric({
          title: compromisedOnNative ? `Security Override: ${opts.title}` : opts.title,
          subtitle: compromisedOnNative
            ? 'Device integrity flagged — confirm with biometrics/PIN to close position'
            : opts.subtitle,
          allowDeviceCredential: true,
        });
        if (!bioAuth.authenticated) {
          triggerMobileHaptic('medium', hapticsEnabled);
          showToast(bioAuth.errorMessage || 'Action cancelled — biometric verification required.', 3_400);
          return false;
        }
      }
      return true;
    },
    [biometricOrderLockEnabled, biometricStatus.available, hapticsEnabled, showToast],
  );

  const requestCoinDcxLiveOrderConfirmation = useCallback(
    (req: MobileCoinDcxOrderConfirmRequest) => {
      if (deviceIntegrity && (!deviceIntegrity.ok || deviceIntegrity.liveTradingBlocked)) {
        triggerMobileHaptic('medium', hapticsEnabled);
        showToast(
          `Live trading blocked for security: ${deviceIntegrity.reasons.map(formatIntegrityReasonLabel).join(', ') || 'compromised device detected'}.`,
          5_000,
        );
        return;
      }
      if (!allowCoinDcxRealTrading || !cloudState.token || !coinDcxLiveStatus?.connected) {
        showToast('Connect your CoinDCX API key in Menu first to place real orders.', 3_200);
        return;
      }
      if (!Number.isFinite(req.quantity) || req.quantity <= 0 || !Number.isFinite(req.price) || req.price <= 0) {
        showToast('Enter a valid quantity and price before placing a real order.', 3_000);
        return;
      }
      triggerMobileHaptic('medium', hapticsEnabled);
      setPendingCoinDcxConfirm(req);
      void refreshCoinDcxLiveAccount();
    },
    [
      deviceIntegrity,
      allowCoinDcxRealTrading,
      cloudState.token,
      coinDcxLiveStatus?.connected,
      hapticsEnabled,
      showToast,
      refreshCoinDcxLiveAccount,
    ],
  );

  const handleExecuteConfirmedCoinDcxOrder = useCallback(
    async (opts: {
      marginCurrency: CoinDcxMarginCurrency;
      marginMode: CoinDcxMarginMode;
      leverage: number;
      quantity: number;
      clientOrderId: string;
    }) => {
      const req = pendingCoinDcxConfirm;
      if (!req || (!cloudState.token && !cloudState.refreshToken) || coinDcxSubmittingRef.current) return;
      coinDcxSubmittingRef.current = true;
      setCoinDcxSubmittingOrder(true);
      const workerUrl = (cloudState.serverUrl || DEFAULT_CLOUD_SYNC_URL).trim();
      try {
        const allowed = await assertLiveTradingSecurityGate({
          title: `Authorize Live ${req.side} Order`,
          subtitle: `${opts.quantity} ${req.symbol} · ${req.orderType}${req.marketType === 'FUTURES' ? ` · ${opts.leverage}x` : ''}`,
        });
        if (!allowed) {
          if (isNativeCapacitorApp() && deviceIntegrity?.liveTradingBlocked) {
            setPendingCoinDcxConfirm(null);
          }
          return;
        }
        const token = await sharedCloudSyncClient.ensureFreshAccessToken();
        if (!token) {
          showToast('Cloud session expired. Please sign in again.', 3_800);
          return;
        }
        const integrityHeaders = await buildPlayIntegrityAttestationHeaders(
          workerUrl,
          token,
          '/api/coindcx/order',
        );
        const res = await submitCoinDcxLiveOrder(
          workerUrl,
          token,
          {
            marketType: req.marketType,
            symbol: req.symbol,
            pair: req.pair,
            side: req.side,
            orderType: req.orderType,
            quantity: opts.quantity,
            // Always pass reference price for server-side min_notional/SL-TP validation; Worker omits price on MARKET payload
            price: req.price,
            leverage: req.marketType === 'FUTURES' ? opts.leverage : undefined,
            marginCurrency: req.marketType === 'FUTURES' ? opts.marginCurrency : undefined,
            marginMode: req.marketType === 'FUTURES' ? opts.marginMode : undefined,
            slPrice: req.slPrice ?? null,
            tpPrice: req.tpPrice ?? null,
            clientOrderId: opts.clientOrderId,
          },
          integrityHeaders,
        );
        if (res.ok) {
          triggerMobileHaptic('success', hapticsEnabled);
          setPendingCoinDcxConfirm(null);
          setDraftOrderPlan(null);
          showToast(
            res.tpSlWarning
              ? res.tpSlWarning
              : `CoinDCX LIVE ${req.side} ${res.quantity ?? opts.quantity} ${res.pair || req.symbol} submitted (ID: ${(res.orderId || '').slice(0, 8)})${res.tpSlAttached ? ' · TP/SL attached' : ''}`,
            res.tpSlWarning ? 6_000 : 4_200,
          );
          void refreshCoinDcxLiveAccount();
          scheduleCoinDcxFollowUpRefresh();
        } else if (res.ambiguous || res.code === 'AMBIGUOUS_TIMEOUT') {
          triggerMobileHaptic('medium', hapticsEnabled);
          setPendingCoinDcxConfirm(null);
          showToast(
            res.error || 'Broker response timed out — verifying order book before retrying',
            5_500,
          );
          void refreshCoinDcxLiveAccount();
          scheduleCoinDcxFollowUpRefresh();
        } else if (res.reauthRequired || res.code === 'AUTH_EXPIRED') {
          triggerMobileHaptic('medium', hapticsEnabled);
          setPendingCoinDcxConfirm(null);
          showToast(
            res.error || 'Session expired — please re-authenticate before placing orders.',
            4_800,
          );
        } else {
          triggerMobileHaptic('medium', hapticsEnabled);
          showToast(`CoinDCX Order Failed: ${res.error || 'Rejected by exchange'}`, 4_500);
        }
      } catch (err) {
        triggerMobileHaptic('medium', hapticsEnabled);
        showToast(
          `CoinDCX Order Error: ${err instanceof Error ? err.message : 'Network error submitting order'}`,
          4_500,
        );
      } finally {
        coinDcxSubmittingRef.current = false;
        setCoinDcxSubmittingOrder(false);
      }
    },
    [
      pendingCoinDcxConfirm,
      cloudState.token,
      cloudState.refreshToken,
      cloudState.serverUrl,
      assertLiveTradingSecurityGate,
      deviceIntegrity?.liveTradingBlocked,
      hapticsEnabled,
      showToast,
      refreshCoinDcxLiveAccount,
      scheduleCoinDcxFollowUpRefresh,
    ],
  );

  const handleExitCoinDcxPosition = useCallback(
    async (positionId: string) => {
      if ((!cloudState.token && !cloudState.refreshToken) || inFlightCoinDcxExitIdsRef.current.has(positionId)) return;
      inFlightCoinDcxExitIdsRef.current.add(positionId);
      setExitingCoinDcxPositionIds(new Set(inFlightCoinDcxExitIdsRef.current));
      const workerUrl = (cloudState.serverUrl || DEFAULT_CLOUD_SYNC_URL).trim();
      try {
        // Emergency risk-reducing exit: requires biometric confirmation even if integrity is flagged
        const allowed = await assertLiveTradingSecurityGate({
          title: 'Authorize Live Position Exit',
          subtitle: 'Confirm market close of active CoinDCX position',
          allowEmergencyBiometricOverride: true,
        });
        if (!allowed) return;
        const token = await sharedCloudSyncClient.ensureFreshAccessToken();
        if (!token) {
          showToast('Cloud session expired. Please sign in again.', 3_800);
          return;
        }
        const res = await exitCoinDcxLivePosition(workerUrl, token, positionId);
        if (res.ok) {
          triggerMobileHaptic('success', hapticsEnabled);
          showToast(res.message || 'CoinDCX position exit submitted.', 3_200);
          void refreshCoinDcxLiveAccount();
          scheduleCoinDcxFollowUpRefresh();
        } else if (res.ambiguous || res.code === 'AMBIGUOUS_TIMEOUT') {
          triggerMobileHaptic('medium', hapticsEnabled);
          showToast(res.error || 'Broker response timed out — verifying order book before retrying', 5_000);
          void refreshCoinDcxLiveAccount();
          scheduleCoinDcxFollowUpRefresh();
        } else if (res.reauthRequired || res.code === 'AUTH_EXPIRED') {
          triggerMobileHaptic('medium', hapticsEnabled);
          showToast(res.error || 'Session expired — please re-authenticate before trading.', 4_800);
        } else {
          showToast(`Exit failed: ${res.error || 'Unknown error'}`, 3_800);
        }
      } catch (err) {
        showToast(`Exit failed: ${err instanceof Error ? err.message : 'Network error'}`, 3_800);
      } finally {
        inFlightCoinDcxExitIdsRef.current.delete(positionId);
        setExitingCoinDcxPositionIds(new Set(inFlightCoinDcxExitIdsRef.current));
      }
    },
    [
      cloudState.token,
      cloudState.refreshToken,
      cloudState.serverUrl,
      assertLiveTradingSecurityGate,
      hapticsEnabled,
      showToast,
      refreshCoinDcxLiveAccount,
      scheduleCoinDcxFollowUpRefresh,
    ],
  );

  const handleUpdateCoinDcxPositionTpSl = useCallback(
    async (params: {
      positionId: string;
      pair: string;
      slPrice: number | null;
      tpPrice: number | null;
    }): Promise<boolean> => {
      if ((!cloudState.token && !cloudState.refreshToken) || inFlightCoinDcxTpSlIdsRef.current.has(params.positionId)) return false;
      if (params.slPrice === null && params.tpPrice === null) {
        showToast('Enter at least Stop Loss or Take Profit price.', 3_000);
        return false;
      }
      inFlightCoinDcxTpSlIdsRef.current.add(params.positionId);
      setUpdatingCoinDcxTpSlIds(new Set(inFlightCoinDcxTpSlIdsRef.current));
      const workerUrl = (cloudState.serverUrl || DEFAULT_CLOUD_SYNC_URL).trim();
      try {
        const allowed = await assertLiveTradingSecurityGate({
          title: 'Authorize Live TP/SL Update',
          subtitle: `Update Stop Loss / Take Profit for ${params.pair}`,
        });
        if (!allowed) return false;
        const token = await sharedCloudSyncClient.ensureFreshAccessToken();
        if (!token) {
          showToast('Cloud session expired. Please sign in again.', 3_800);
          return false;
        }
        const integrityHeaders = await buildPlayIntegrityAttestationHeaders(
          workerUrl,
          token,
          '/api/coindcx/position/tpsl',
        );
        const res = await updateCoinDcxLivePositionTpSl(workerUrl, token, params, integrityHeaders);
        if (res.ok) {
          triggerMobileHaptic('success', hapticsEnabled);
          showToast(res.message || 'CoinDCX position TP/SL updated.', 3_200);
          void refreshCoinDcxLiveAccount();
          scheduleCoinDcxFollowUpRefresh();
          return true;
        }
        if (res.ambiguous || res.code === 'AMBIGUOUS_TIMEOUT') {
          showToast(res.error || 'Broker response timed out — verifying order book before retrying', 5_000);
          void refreshCoinDcxLiveAccount();
          scheduleCoinDcxFollowUpRefresh();
          return false;
        }
        if (res.reauthRequired || res.code === 'AUTH_EXPIRED') {
          showToast(res.error || 'Session expired — please re-authenticate before trading.', 4_800);
          return false;
        }
        showToast(`TP/SL failed: ${res.error || 'Rejected by CoinDCX'}`, 4_200);
        return false;
      } catch (err) {
        showToast(`TP/SL failed: ${err instanceof Error ? err.message : 'Network error'}`, 4_000);
        return false;
      } finally {
        inFlightCoinDcxTpSlIdsRef.current.delete(params.positionId);
        setUpdatingCoinDcxTpSlIds(new Set(inFlightCoinDcxTpSlIdsRef.current));
      }
    },
    [
      cloudState.token,
      cloudState.refreshToken,
      cloudState.serverUrl,
      assertLiveTradingSecurityGate,
      hapticsEnabled,
      showToast,
      refreshCoinDcxLiveAccount,
      scheduleCoinDcxFollowUpRefresh,
    ],
  );

  const handleCancelCoinDcxOrder = useCallback(
    async (orderId: string, marketType: CoinDcxMarketType) => {
      if ((!cloudState.token && !cloudState.refreshToken) || inFlightCoinDcxCancelIdsRef.current.has(orderId)) return;
      inFlightCoinDcxCancelIdsRef.current.add(orderId);
      setCancellingCoinDcxOrderIds(new Set(inFlightCoinDcxCancelIdsRef.current));
      const workerUrl = (cloudState.serverUrl || DEFAULT_CLOUD_SYNC_URL).trim();
      try {
        const allowed = await assertLiveTradingSecurityGate({
          title: 'Authorize Order Cancellation',
          subtitle: `Cancel active CoinDCX ${marketType} order`,
        });
        if (!allowed) return;
        const token = await sharedCloudSyncClient.ensureFreshAccessToken();
        if (!token) {
          showToast('Cloud session expired. Please sign in again.', 3_800);
          return;
        }
        const integrityHeaders = await buildPlayIntegrityAttestationHeaders(
          workerUrl,
          token,
          '/api/coindcx/order/cancel',
        );
        const res = await cancelCoinDcxLiveOrderRequest(
          workerUrl,
          token,
          { orderId, marketType },
          integrityHeaders,
        );
        if (res.ok) {
          triggerMobileHaptic('light', hapticsEnabled);
          showToast(res.message || 'CoinDCX order cancelled.', 2_800);
          void refreshCoinDcxLiveAccount();
          scheduleCoinDcxFollowUpRefresh();
        } else if (res.ambiguous || res.code === 'AMBIGUOUS_TIMEOUT') {
          showToast(res.error || 'Broker response timed out — verifying order book before retrying', 5_000);
          void refreshCoinDcxLiveAccount();
          scheduleCoinDcxFollowUpRefresh();
        } else if (res.reauthRequired || res.code === 'AUTH_EXPIRED') {
          showToast(res.error || 'Session expired — please re-authenticate before trading.', 4_800);
        } else {
          showToast(`Cancel failed: ${res.error || 'Unknown error'}`, 3_500);
        }
      } catch (err) {
        showToast(`Cancel failed: ${err instanceof Error ? err.message : 'Network error'}`, 3_500);
      } finally {
        inFlightCoinDcxCancelIdsRef.current.delete(orderId);
        setCancellingCoinDcxOrderIds(new Set(inFlightCoinDcxCancelIdsRef.current));
      }
    },
    [
      cloudState.token,
      cloudState.refreshToken,
      cloudState.serverUrl,
      assertLiveTradingSecurityGate,
      hapticsEnabled,
      showToast,
      refreshCoinDcxLiveAccount,
      scheduleCoinDcxFollowUpRefresh,
    ],
  );

  const handleOpenCoinDcxLeveragePicker = useCallback(() => {
    setCoinDcxLeveragePickerOpen(true);
  }, []);
  const handleCloseCoinDcxLeveragePicker = useCallback(() => {
    setCoinDcxLeveragePickerOpen(false);
  }, []);
  const handleOpenCoinDcxConnect = useCallback(() => {
    setCoinDcxConnectModalOpen(true);
  }, []);
  const handleCloseCoinDcxConnect = useCallback(() => {
    setCoinDcxConnectModalOpen(false);
  }, []);
  const handleCloseCoinDcxOrderConfirm = useCallback(() => {
    if (!coinDcxSubmittingRef.current) setPendingCoinDcxConfirm(null);
  }, []);
  const handleRefreshCoinDcxLiveVoid = useCallback(() => {
    void refreshCoinDcxLiveAccount();
  }, [refreshCoinDcxLiveAccount]);
  const handleCoinDcxStatusUpdated = useCallback(
    (next: CoinDcxLiveStatus | null) => {
      setCoinDcxLiveStatus(next);
      if (next?.connected) {
        void refreshCoinDcxLiveAccount();
      } else {
        setCoinDcxLiveAccount(null);
        setCoinDcxExecutionMode('PAPER');
      }
    },
    [refreshCoinDcxLiveAccount],
  );
  const handleApplyCoinDcxLeveragePicker = useCallback(
    ({
      leverage: nextLev,
      marginCurrency: nextCcy,
      marginMode: nextMode,
    }: {
      leverage: number;
      marginCurrency: CoinDcxMarginCurrency;
      marginMode: CoinDcxMarginMode;
    }) => {
      triggerMobileHaptic('success', hapticsEnabled);
      saveCoinDcxScriptLeveragePref({
        symbol: activeSymbolRef.current.symbol,
        leverage: nextLev,
        marginCurrency: nextCcy,
        marginMode: nextMode,
        maxLeverage: activeCoinDcxMaxLeverage ?? undefined,
      });
      showToast(
        `${activeCoinDcxScriptKey}: ${nextMode.toUpperCase()} ${nextLev}x (${nextCcy}) saved`,
        2_500,
      );
    },
    [hapticsEnabled, saveCoinDcxScriptLeveragePref, activeCoinDcxMaxLeverage, activeCoinDcxScriptKey, showToast],
  );
  const emptyPendingOrdersRef = useRef<MobilePendingOrder[]>([]);
  const emptyPaperPositionsRef = useRef<MobilePaperPosition[]>([]);

  const handleConfirmDraftOrderPlan = (plan: MobileDraftOrderPlan) => {
    const livePx = liveQuotePrice ?? latestBar?.close ?? plan.entryPrice;
    if (!Number.isFinite(livePx) || livePx <= 0 || !Number.isFinite(plan.entryPrice) || plan.entryPrice <= 0) return;

    if (plan.slPrice !== null) {
      const slBad = plan.side === 'LONG' ? plan.slPrice >= plan.entryPrice : plan.slPrice <= plan.entryPrice;
      if (slBad) {
        triggerMobileHaptic('medium', hapticsEnabled);
        showToast(
          plan.side === 'LONG'
            ? 'Stop Loss must be below Entry price for BUY.'
            : 'Stop Loss must be above Entry price for SELL.',
          3_200,
        );
        return;
      }
    }
    if (plan.tpPrice !== null) {
      const tpBad = plan.side === 'LONG' ? plan.tpPrice <= plan.entryPrice : plan.tpPrice >= plan.entryPrice;
      if (tpBad) {
        triggerMobileHaptic('medium', hapticsEnabled);
        showToast(
          plan.side === 'LONG'
            ? 'Take Profit must be above Entry price for BUY.'
            : 'Take Profit must be below Entry price for SELL.',
          3_200,
        );
        return;
      }
    }

    const tick = activeSymbol.pipSize > 0 ? activeSymbol.pipSize : Math.pow(10, -activeSymbol.pricePrecision);
    const draftNowMs = Date.now();
    const draftSession = getMarketSessionStatus({
      symbol: activeSymbol.symbol,
      instrumentId: activeSymbol.id,
      provider: activeSymbol.provider,
      assetCategory: activeSymbol.category,
      nowMs: draftNowMs,
    });
    const isEffectivelyMarket =
      plan.orderMode === 'MARKET' ||
      (draftSession.isOpen && Math.abs(plan.entryPrice - livePx) <= tick * 1.5);

    if (!draftSession.isOpen && isEffectivelyMarket && !(isCoinDcxLiveActiveOnChart && activeCoinDcxLiveMarket)) {
      triggerMobileHaptic('medium', hapticsEnabled);
      showToast(
        draftSession.reason ||
          `Market is closed (${draftSession.sessionLabel}). Use Limit/Stop for AMO or wait for market open.`,
        3_800,
      );
      return;
    }

    if (isCoinDcxLiveActiveOnChart && activeCoinDcxLiveMarket) {
      if (!isEffectivelyMarket) {
        const pendingKind = resolvePendingOrderType(plan.side, plan.entryPrice, livePx);
        if (pendingKind === 'BUY_STOP' || pendingKind === 'SELL_STOP') {
          triggerMobileHaptic('medium', hapticsEnabled);
          showToast(
            `${pendingKind === 'BUY_STOP' ? 'BUY STOP' : 'SELL STOP'} breakout entries are not supported in CoinDCX LIVE mode — drag entry ${plan.side === 'LONG' ? 'below' : 'above'} live price for a true LIMIT order or use MARKET.`,
            4_500,
          );
          return;
        }
      }
      requestCoinDcxLiveOrderConfirmation({
        marketType: activeCoinDcxLiveMarket,
        symbol: activeSymbol.symbol,
        pair: activeSymbol.providerPair,
        side: plan.side === 'LONG' ? 'BUY' : 'SELL',
        orderType: isEffectivelyMarket ? 'MARKET' : 'LIMIT',
        quantity: mobileOrderQty,
        price: isEffectivelyMarket ? livePx : plan.entryPrice,
        pricePrecision: activeSymbol.pricePrecision,
        slPrice: plan.slPrice,
        tpPrice: plan.tpPrice,
      });
      return;
    }

    if (isEffectivelyMarket) {
      const ok = handlePlacePaperTrade(plan.side, mobileOrderQty, {
        slPrice: plan.slPrice,
        tpPrice: plan.tpPrice,
      });
      if (ok) setDraftOrderPlan(null);
      return;
    }

    const accountId = resolvePaperAccountIdForInstrument({
      instrumentId: activeSymbol.id,
      symbol: activeSymbol.symbol,
      provider: activeSymbol.provider,
      category: activeSymbol.category,
    });
    const isNse = accountId === 'nse_inr';
    const isOption = activeSymbol.productType === 'OPTIONS' || Boolean(activeSymbol.optionMeta);
    const lotSize = isOption
      ? isNse
        ? activeSymbol.optionMeta?.lotSize && activeSymbol.optionMeta.lotSize > 1
          ? Math.round(activeSymbol.optionMeta.lotSize)
          : getIndianLotSize(activeSymbol.optionMeta?.underlying || activeSymbol.symbol, true)
        : Math.max(1, activeSymbol.optionMeta?.lotSize || 1)
      : 1;
    const lots = isNse && isOption ? Math.max(1, Math.round(mobileOrderQty)) : undefined;
    const totalQty = isNse && isOption ? lots! * lotSize : isNse ? Math.max(1, Math.round(mobileOrderQty)) : mobileOrderQty;
    const orderType = resolvePendingOrderType(plan.side, plan.entryPrice, livePx);
    const nowMs = draftNowMs;
    const isAmoOrder = !draftSession.isOpen;
    const pending: MobilePendingOrder = {
      id: `ord_${nowMs.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      accountId,
      currency: getPaperAccountCurrency(accountId),
      instrumentId: activeSymbol.id,
      symbol: activeSymbol.symbol,
      displayName: activeSymbol.displayName,
      side: plan.side,
      orderType,
      qty: totalQty,
      lots,
      lotSize: isOption ? lotSize : undefined,
      limitPrice: plan.entryPrice,
      slPrice: plan.slPrice,
      tpPrice: plan.tpPrice,
      leverage: isActiveCoinDcxFuturesChart ? activeCoinDcxScriptPref.leverage : undefined,
      pricePrecision: activeSymbol.pricePrecision,
      createdAtMs: nowMs,
      isAmo: isAmoOrder,
      optionMeta: activeSymbol.optionMeta,
    };
    triggerMobileHaptic('success', hapticsEnabled);
    setActivePaperAccountId(accountId);
    setPendingOrders((prev) => [pending, ...prev]);
    setDraftOrderPlan(null);
    showToast(
      isAmoOrder
        ? 'AMO queued — will activate when market opens'
        : `${PAPER_ACCOUNT_META[accountId].shortLabel} · ${formatPendingOrderTypeLabel(orderType)} ${formatMobileOrderLotSummary(mobileOrderQty, activeOrderSizing)} @ ${plan.entryPrice.toFixed(activeSymbol.pricePrecision)} placed`,
      3_800,
    );
  };

  const handleCancelPendingOrder = useCallback(
    (orderId: string) => {
      triggerMobileHaptic('light', hapticsEnabled);
      setPendingOrders((prev) => prev.filter((o) => o.id !== orderId));
      showToast('Pending limit order cancelled.', 2_200);
    },
    [hapticsEnabled, showToast],
  );

  const findQuotePriceByInstrumentId = (
    quotesMap: Record<string, WatchlistQuoteItem>,
    instrumentId: string,
  ): number | null => {
    const exact = quotesMap[instrumentId]?.price;
    if (typeof exact === 'number' && Number.isFinite(exact) && exact > 0) return exact;
    for (const [k, q] of Object.entries(quotesMap)) {
      if (q && Number.isFinite(q.price) && q.price > 0 && isSameInstrumentId(k, instrumentId)) {
        return q.price;
      }
    }
    return null;
  };

  const handleUpdatePendingOrder = useCallback(
    (orderId: string, patch: Partial<Pick<MobilePendingOrder, 'limitPrice' | 'slPrice' | 'tpPrice'>>) => {
      const target = pendingOrdersRef.current.find((o) => o.id === orderId);
      if (!target) return;
      const nextLimit = patch.limitPrice ?? target.limitPrice;
      const nextSl = patch.slPrice !== undefined ? patch.slPrice : target.slPrice ?? null;
      const nextTp = patch.tpPrice !== undefined ? patch.tpPrice : target.tpPrice ?? null;
      if (typeof nextSl === 'number' && Number.isFinite(nextSl) && nextSl > 0) {
        const slBad = target.side === 'LONG' ? nextSl >= nextLimit : nextSl <= nextLimit;
        if (slBad) {
          triggerMobileHaptic('medium', hapticsEnabled);
          showToast(
            target.side === 'LONG'
              ? 'Pending SL must stay below Entry price for BUY.'
              : 'Pending SL must stay above Entry price for SELL.',
            2_800,
          );
          return;
        }
      }
      if (typeof nextTp === 'number' && Number.isFinite(nextTp) && nextTp > 0) {
        const tpBad = target.side === 'LONG' ? nextTp <= nextLimit : nextTp >= nextLimit;
        if (tpBad) {
          triggerMobileHaptic('medium', hapticsEnabled);
          showToast(
            target.side === 'LONG'
              ? 'Pending TP must stay above Entry price for BUY.'
              : 'Pending TP must stay below Entry price for SELL.',
            2_800,
          );
          return;
        }
      }
      setPendingOrders((prev) =>
        prev.map((o) => {
          if (o.id !== orderId) return o;
          const livePx = isSameInstrumentId(o.instrumentId, activeSymbolRef.current.id)
            ? liveQuotePriceRef.current ?? latestBarCloseRef.current ?? nextLimit
            : findQuotePriceByInstrumentId(watchlistQuotesRef.current, o.instrumentId) ?? nextLimit;
          return {
            ...o,
            ...patch,
            orderType:
              patch.limitPrice !== undefined
                ? resolvePendingOrderType(o.side, nextLimit, livePx)
                : o.orderType,
          };
        }),
      );
    },
    [hapticsEnabled, showToast],
  );

  const handleUpdatePositionSlTp = useCallback(
    (posId: string, patch: { slPrice?: number | null; tpPrice?: number | null }) => {
      const target = paperPositionsRef.current.find((p) => p.id === posId);
      if (!target) return;
      const livePx = isSameInstrumentId(target.instrumentId, activeSymbolRef.current.id)
        ? liveQuotePriceRef.current ?? latestBarCloseRef.current ?? target.entryPrice
        : findQuotePriceByInstrumentId(watchlistQuotesRef.current, target.instrumentId) ?? target.entryPrice;
      if (typeof patch.slPrice === 'number' && Number.isFinite(patch.slPrice) && Number.isFinite(livePx) && livePx > 0) {
        const slCrossed = target.side === 'LONG' ? patch.slPrice >= livePx : patch.slPrice <= livePx;
        if (slCrossed) {
          triggerMobileHaptic('medium', hapticsEnabled);
          showToast(
            target.side === 'LONG'
              ? 'Stop Loss must stay below live price for a BUY position.'
              : 'Stop Loss must stay above live price for a SELL position.',
            2_800,
          );
          return;
        }
      }
      if (typeof patch.tpPrice === 'number' && Number.isFinite(patch.tpPrice) && Number.isFinite(livePx) && livePx > 0) {
        const tpCrossed = target.side === 'LONG' ? patch.tpPrice <= livePx : patch.tpPrice >= livePx;
        if (tpCrossed) {
          triggerMobileHaptic('medium', hapticsEnabled);
          showToast(
            target.side === 'LONG'
              ? 'Take Profit must stay above live price for a BUY position.'
              : 'Take Profit must stay below live price for a SELL position.',
            2_800,
          );
          return;
        }
      }
      paperAccountsUpdatedAtRef.current = Date.now();
      setPaperPositions((prev) =>
        prev.map((p) => (p.id === posId ? { ...p, ...patch } : p)),
      );
    },
    [hapticsEnabled, showToast],
  );

  const handleAddCustomTimeframe = useCallback(() => {
    const res = parseMobileCustomTimeframeInput(customTfInput, customTfUnit);
    if (!res.ok) {
      setCustomTfError(res.error);
      triggerMobileHaptic('medium', hapticsEnabled);
      return;
    }
    const canonical = res.parsed.canonical;
    setCustomTfError(null);
    setCustomTfInput('');
    if (!MOBILE_TIMEFRAMES.includes(canonical)) {
      customTimeframesUpdatedAtRef.current = Date.now();
      setCustomTimeframes((prev) => {
        const next = sanitizeMobileCustomTimeframes([...prev, canonical]);
        persistMobileCustomTimeframes(next);
        return next;
      });
    }
    triggerMobileHaptic('light', hapticsEnabled);
    setTimeframe(canonical);
    setTimeframeDropdownOpen(false);
  }, [customTfInput, customTfUnit, hapticsEnabled]);

  const handleRemoveCustomTimeframe = useCallback(
    (tfToRemove: Timeframe) => {
      triggerMobileHaptic('light', hapticsEnabled);
      customTimeframesUpdatedAtRef.current = Date.now();
      setCustomTimeframes((prev) => {
        const next = prev.filter((item) => item !== tfToRemove);
        persistMobileCustomTimeframes(next);
        return next;
      });
      setTimeframe((cur) => (cur === tfToRemove ? '15m' : cur));
    },
    [hapticsEnabled],
  );


  // Project active CoinDCX LIVE Futures positions matching the current chart symbol onto
  // MobileOrderLinesOverlay so live running trades also show interactive SL/TP lines + live projected P&L!
  const liveCoinDcxChartPositions = useMemo<WebPaperPosition[]>(() => {
    if (!isCoinDcxLiveActiveOnChart || !coinDcxLiveAccount?.positions?.length) {
      return emptyPaperPositionsRef.current;
    }
    const targetNorm = activeSymbol.symbol.replace(/^COINDCX_(?:FUTURES|SPOT):/i, '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
    const matched: WebPaperPosition[] = [];
    for (const lp of coinDcxLiveAccount.positions) {
      const lpNorm = String(lp.symbol || lp.pair || '')
        .replace(/^B-/i, '')
        .replace(/[^A-Z0-9]/gi, '')
        .toUpperCase();
      if (!lpNorm || lpNorm !== targetNorm) continue;
      const isUsdtMargin = String(lp.marginCurrency || '').toUpperCase() === 'USDT';
      matched.push({
        id: lp.id,
        accountId: isUsdtMargin ? 'binance_usd' : 'coindcx_usd',
        currency: isUsdtMargin ? 'USD' : 'INR',
        instrumentId: activeSymbol.id,
        symbol: activeSymbol.symbol,
        side: lp.side,
        qty: Math.abs(lp.quantity),
        entryPrice: lp.avgPrice,
        slPrice: lp.stopLossTrigger ?? null,
        tpPrice: lp.takeProfitTrigger ?? null,
        pricePrecision: activeSymbol.pricePrecision,
        openedAtMs: lp.updatedAtMs || Date.now(),
      });
    }
    return matched.length > 0 ? matched : emptyPaperPositionsRef.current;
  }, [isCoinDcxLiveActiveOnChart, coinDcxLiveAccount?.positions, activeSymbol]);

  // Project active CoinDCX LIVE pending Limit/Stop Buy & Sell orders matching the active chart symbol
  // so shared chart snapshots include live Buy/Sell pending levels as well as open positions.
  const liveCoinDcxChartOrders = useMemo<MobilePendingOrder[]>(() => {
    if (!isCoinDcxLiveActiveOnChart || !coinDcxLiveAccount?.orders?.length) {
      return emptyPendingOrdersRef.current;
    }
    const targetNorm = activeSymbol.symbol
      .replace(/^COINDCX_(?:FUTURES|SPOT):/i, '')
      .replace(/[^A-Z0-9]/gi, '')
      .toUpperCase();
    const matched: MobilePendingOrder[] = [];
    for (const lo of coinDcxLiveAccount.orders) {
      const lpNorm = String(lo.symbol || lo.pair || '')
        .replace(/^B-/i, '')
        .replace(/[^A-Z0-9]/gi, '')
        .toUpperCase();
      if (!lpNorm || lpNorm !== targetNorm) continue;
      const limitPrice =
        typeof lo.price === 'number' && Number.isFinite(lo.price) && lo.price > 0
          ? lo.price
          : typeof lo.stopPrice === 'number' && Number.isFinite(lo.stopPrice) && lo.stopPrice > 0
            ? lo.stopPrice
            : 0;
      if (limitPrice <= 0) continue;
      const side: 'LONG' | 'SHORT' = lo.side === 'SELL' ? 'SHORT' : 'LONG';
      const isStop =
        String(lo.orderType || '').toUpperCase().includes('STOP') ||
        (typeof lo.stopPrice === 'number' && lo.stopPrice > 0 && !(lo.price > 0));
      const orderType =
        side === 'LONG' ? (isStop ? 'BUY_STOP' : 'BUY_LIMIT') : isStop ? 'SELL_STOP' : 'SELL_LIMIT';
      const isUsdtMargin = String(lo.marginCurrency || '').toUpperCase() === 'USDT';
      matched.push({
        id: lo.id,
        accountId: isUsdtMargin ? 'binance_usd' : 'coindcx_usd',
        currency: isUsdtMargin ? 'USD' : 'INR',
        instrumentId: activeSymbol.id,
        symbol: activeSymbol.symbol,
        side,
        orderType,
        qty: Math.abs(lo.remainingQuantity || lo.quantity || 0),
        limitPrice,
        leverage: lo.leverage ?? undefined,
        pricePrecision: activeSymbol.pricePrecision,
        createdAtMs: lo.createdAtMs || Date.now(),
      });
    }
    return matched.length > 0 ? matched : emptyPendingOrdersRef.current;
  }, [isCoinDcxLiveActiveOnChart, coinDcxLiveAccount?.orders, activeSymbol]);

  const handleChartUpdatePositionSlTp = useCallback(
    (posId: string, patch: { slPrice?: number | null; tpPrice?: number | null }) => {
      if (isCoinDcxLiveActiveOnChart) {
        const livePos = coinDcxLiveAccount?.positions?.find((p) => p.id === posId);
        if (!livePos) return;
        const nextSl = patch.slPrice !== undefined ? patch.slPrice : livePos.stopLossTrigger ?? null;
        const nextTp = patch.tpPrice !== undefined ? patch.tpPrice : livePos.takeProfitTrigger ?? null;
        void handleUpdateCoinDcxPositionTpSl({
          positionId: livePos.id,
          pair: livePos.pair,
          slPrice: nextSl,
          tpPrice: nextTp,
        });
        return;
      }
      handleUpdatePositionSlTp(posId, patch);
    },
    [
      isCoinDcxLiveActiveOnChart,
      coinDcxLiveAccount?.positions,
      handleUpdateCoinDcxPositionTpSl,
      handleUpdatePositionSlTp,
    ],
  );

  // Race-condition guards so rapid 120Hz/WS ticks can NEVER double-close a position or double-fill a pending order
  const closingPositionIdsRef = useRef<Set<string>>(new Set());
  const fillingPendingOrderIdsRef = useRef<Set<string>>(new Set());

  const handleClosePaperPosition = (
    pos: WebPaperPosition,
    reason: 'CLOSE_MARKET' | 'SL' | 'TP' = 'CLOSE_MARKET',
    exitPriceOverride?: number,
  ) => {
    if (closingPositionIdsRef.current.has(pos.id)) return;
    if (!paperPositionsRef.current.some((p) => p.id === pos.id)) return;
    const nowMs = Date.now();
    const closeHint = resolveMobileSessionProviderHint(pos.accountId);
    const closeSession = getMarketSessionStatus({
      symbol: pos.symbol,
      instrumentId: pos.instrumentId,
      provider: closeHint.provider,
      assetCategory: closeHint.assetCategory,
      nowMs,
    });
    if (!closeSession.isOpen) {
      if (reason === 'CLOSE_MARKET') {
        triggerMobileHaptic('medium', hapticsEnabled);
        showToast(
          closeSession.reason ||
            `Market is closed (${closeSession.sessionLabel}). Position cannot be closed at market outside trading hours.`,
          3_800,
        );
      }
      return;
    }
    closingPositionIdsRef.current.add(pos.id);
    triggerMobileHaptic('medium', hapticsEnabled);
    const evalRes = evaluateMobilePositionLive(pos, {
      activeSymbolId: activeSymbolRef.current.id,
      // Always pass the ACTIVE chart's live price (never pos's exitPriceOverride!) so FX & underlying spot snapshots stay accurate
      activeLivePrice: liveQuotePriceRef.current ?? latestBarCloseRef.current,
      quotes: watchlistQuotesRef.current,
      nowMs,
      exitPriceOverride,
    });
    const exitPx = exitPriceOverride ?? evalRes.markPrice;
    const roundedNetPnl = evalRes.netPnl;
    const accId = evalRes.accountId;
    const currency = evalRes.accountCurrency;
    paperAccountsUpdatedAtRef.current = nowMs;

    setPaperWallets((prev) => ({
      ...prev,
      [accId]: {
        ...prev[accId],
        balance: Math.round((prev[accId].balance + roundedNetPnl) * 100) / 100,
        updatedAtMs: nowMs,
      },
    }));
    setPaperPositions((prev) => prev.filter((p) => p.id !== pos.id));
    setClosedTrades((prev) => [
      {
        id: `tr_${nowMs.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        accountId: accId,
        currency,
        instrumentId: pos.instrumentId,
        symbol: pos.symbol,
        side: pos.side,
        qty: pos.qty,
        lots: pos.lots,
        lotSize: pos.lotSize,
        entryPrice: pos.entryPrice,
        exitPrice: exitPx,
        pnl: roundedNetPnl,
        grossPnl: evalRes.grossPnl,
        feesPaid: evalRes.totalFees,
        reason: evalRes.optionAnalytics?.isExpired ? 'EXPIRY' : reason,
        closedAtMs: nowMs,
      },
      ...prev.slice(0, 59),
    ]);
    const reasonTag = reason === 'SL' ? 'Stop Loss Hit' : reason === 'TP' ? 'Take Profit Hit' : 'Closed';
    showToast(
      `${reasonTag} ${pos.symbol} · Net P&L ${formatPaperCurrency(roundedNetPnl, currency, true)} (Fees ${formatPaperCurrency(evalRes.totalFees, currency)})`,
      3_500,
    );
  };

  const handleResetPaperAccount = useCallback(
    (accountId: PaperAccountId) => {
      triggerMobileHaptic('medium', hapticsEnabled);
      const nowMs = Date.now();
      paperAccountsUpdatedAtRef.current = nowMs;
      const defaultBal = getPaperAccountDefaultBalance(accountId);
      setPaperWallets((prev) => ({
        ...prev,
        [accountId]: {
          ...prev[accountId],
          initialBalance: defaultBal,
          balance: defaultBal,
          updatedAtMs: nowMs,
        },
      }));
      setPaperPositions((prev) =>
        prev.filter(
          (p) =>
            (p.accountId ??
              resolvePaperAccountIdForInstrument({
                instrumentId: p.instrumentId,
                symbol: p.symbol,
                currency: p.currency,
              })) !== accountId,
        ),
      );
      setPendingOrders((prev) =>
        prev.filter(
          (o) =>
            (o.accountId ??
              resolvePaperAccountIdForInstrument({
                instrumentId: o.instrumentId,
                symbol: o.symbol,
                currency: o.currency,
              })) !== accountId,
        ),
      );
      setDraftOrderPlan((prev) => {
        if (!prev) return null;
        const draftAcc = resolvePaperAccountIdForInstrument({
          instrumentId: prev.instrumentId,
          symbol: activeSymbolRef.current.symbol,
          provider: activeSymbolRef.current.provider,
          category: activeSymbolRef.current.category,
        });
        return draftAcc === accountId ? null : prev;
      });
      setClosedTrades((prev) =>
        prev.filter(
          (t) =>
            (t.accountId ??
              resolvePaperAccountIdForInstrument({
                instrumentId: t.instrumentId,
                symbol: t.symbol,
                currency: t.currency,
              })) !== accountId,
        ),
      );
      showToast(
        `${PAPER_ACCOUNT_META[accountId].label} paper account reset.`,
        2_800,
      );
    },
    [hapticsEnabled, showToast],
  );

  const handleSetPaperAccountBalance = useCallback(
    (accountId: PaperAccountId, newBalance: number) => {
      if (!Number.isFinite(newBalance) || newBalance < 100) return;
      const cleanBal = Math.round(newBalance * 100) / 100;
      const nowMs = Date.now();
      paperAccountsUpdatedAtRef.current = nowMs;
      triggerMobileHaptic('light', hapticsEnabled);
      setPaperWallets((prev) => ({
        ...prev,
        [accountId]: {
          ...prev[accountId],
          initialBalance: cleanBal,
          balance: cleanBal,
          updatedAtMs: nowMs,
        },
      }));
      showToast(
        `Updated ${PAPER_ACCOUNT_META[accountId].shortLabel} funds to ${formatPaperCurrency(cleanBal, PAPER_ACCOUNT_META[accountId].currency)}`,
        2_800,
      );
    },
    [hapticsEnabled, showToast],
  );

  // Live option LTP poller for open NSE_OPT & COINDCX_OPT positions so MTM P&L stays fresh on Trade tab & Drawer
  const openOptionTargetSignature = useMemo(() => {
    const keys = new Set<string>();
    for (const p of paperPositions) {
      if (!p.instrumentId.startsWith('NSE_OPT:') && !p.instrumentId.startsWith('COINDCX_OPT:')) continue;
      const parsed = parseMobileOptionInstrumentId(p.instrumentId);
      const prov = p.optionMeta?.provider || parsed?.provider || (p.instrumentId.startsWith('COINDCX_OPT:') ? 'COINDCX' : 'NSE');
      const und = (p.optionMeta?.underlying || parsed?.underlying || '').toUpperCase();
      const exp = (p.optionMeta?.expiry || parsed?.expiry || '').trim();
      if (und) keys.add(`${prov}|${und}|${exp}`);
    }
    return Array.from(keys).sort().join(';;');
  }, [paperPositions]);

  useEffect(() => {
    if (!isOnline || !effectiveWorkerUrl || !openOptionTargetSignature) return;
    const targetTriples = openOptionTargetSignature.split(';;').filter(Boolean);
    if (targetTriples.length === 0) return;

    let cancelled = false;
    let mtmInFlight = false;
    const abortCtrl = new AbortController();

    const pollOptionMtms = async () => {
      if (mtmInFlight || cancelled) return;
      const openOptionPositions = paperPositionsRef.current.filter(
        (p) => p.instrumentId.startsWith('NSE_OPT:') || p.instrumentId.startsWith('COINDCX_OPT:'),
      );
      if (openOptionPositions.length === 0) return;
      mtmInFlight = true;
      try {

      for (const tripleKey of targetTriples) {
        if (cancelled || abortCtrl.signal.aborted) return;
        const [prov, und, exp] = tripleKey.split('|');
        if (!prov || !und) continue;
        if (prov === 'NSE' && !isNseMarketOpenIst()) continue;
        try {
          const expParam = exp ? `&expiry=${encodeURIComponent(exp)}` : '';
          const url = `${effectiveWorkerUrl}/api/options/chain?provider=${encodeURIComponent(prov)}&underlying=${encodeURIComponent(und)}${expParam}&live=1`;
          const r = await fetch(url, { cache: 'no-store', signal: abortCtrl.signal });
          if (!r.ok || cancelled) continue;
          const json = (await r.json()) as {
            status?: string;
            strikes?: Array<{
              strike?: number;
              call?: { ltp?: number; bid?: number; ask?: number; expiry?: string };
              put?: { ltp?: number; bid?: number; ask?: number; expiry?: string };
            }>;
          };
          if (!json || json.status === 'UNAVAILABLE' || !Array.isArray(json.strikes) || json.strikes.length === 0) {
            continue;
          }
          const updates: Record<string, WatchlistQuoteItem> = {};
          for (const pos of openOptionPositions) {
            const parsed = parseMobileOptionInstrumentId(pos.instrumentId);
            const targetProv =
              pos.optionMeta?.provider || parsed?.provider || (pos.instrumentId.startsWith('COINDCX_OPT:') ? 'COINDCX' : 'NSE');
            const targetUnd = (pos.optionMeta?.underlying || parsed?.underlying || '').toUpperCase();
            const targetExp = (pos.optionMeta?.expiry || parsed?.expiry || '').trim();
            if (targetProv !== prov || targetUnd !== und) continue;
            if (exp && targetExp && targetExp !== exp) continue;
            const targetStrike = pos.optionMeta?.strike ?? parsed?.strike;
            const targetSide = pos.optionMeta?.side ?? parsed?.side;
            const row = json.strikes.find((st) => Math.abs(Number(st.strike) - Number(targetStrike)) < 0.0001);
            const leg = targetSide === 'PUT' ? row?.put : row?.call;
            const ltp = Number(leg?.ltp ?? 0);
            if (Number.isFinite(ltp) && ltp > 0) {
              const pct = pos.entryPrice > 0 ? ((ltp - pos.entryPrice) / pos.entryPrice) * 100 : 0;
              updates[pos.instrumentId] = {
                price: ltp,
                changePct: pct,
              };
            }
          }
          if (!cancelled && Object.keys(updates).length > 0) {
            setWatchlistQuotes((prev) => ({ ...prev, ...updates }));
          }
        } catch {
          // Silent retry next cycle
        }
      }
      } finally {
        mtmInFlight = false;
      }
    };

    void pollOptionMtms();
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void pollOptionMtms();
    }, 3_000);
    return () => {
      cancelled = true;
      abortCtrl.abort();
      window.clearInterval(timer);
    };
  }, [isOnline, effectiveWorkerUrl, openOptionTargetSignature]);

  const handleCloudAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setSyncMsg(null);
    sharedCloudSyncClient.setServerUrl(workerUrlInput);
    try {
      if (authMode === 'reset') {
        if (!otpSent || otpCode.replace(/\D/g, '').length < 6) {
          const sent = await sharedCloudSyncClient.requestEmailOtp(email, 'reset');
          setOtpSent(true);
          setSyncMsg({
            ok: true,
            text: sent.devPreviewCode
              ? `Reset code sent (Dev: ${sent.devPreviewCode})`
              : `6-digit reset code sent to ${sent.email}. Enter code + new password below.`,
          });
          return;
        }
        await sharedCloudSyncClient.resetPasswordWithOtp(email, otpCode.replace(/\D/g, ''), password);
        const res = await runCloudSync({ fullPull: true });
        setSyncMsg({
          ok: true,
          text: res ? `Password reset & Synced (${res.pushedCount} up / ${res.pulledCount} down)` : 'Password reset & Auto-Sync ON',
        });
        setPassword('');
        setOtpCode('');
        setOtpSent(false);
        return;
      }
      if (authMode === 'otp') {
        if (!otpSent || otpCode.replace(/\D/g, '').length < 6) {
          const sent = await sharedCloudSyncClient.requestEmailOtp(email, 'login');
          setOtpSent(true);
          setSyncMsg({
            ok: true,
            text: sent.devPreviewCode
              ? `Code sent (Dev: ${sent.devPreviewCode})`
              : `6-digit code sent to ${sent.email}. Enter it below.`,
          });
          return;
        }
        await sharedCloudSyncClient.verifyEmailOtp(email, otpCode.replace(/\D/g, ''));
        const res = await runCloudSync({ fullPull: true });
        setSyncMsg({
          ok: true,
          text: res ? `Verified & Synced (${res.pushedCount} up / ${res.pulledCount} down)` : 'Verified & Auto-Sync ON',
        });
        setOtpCode('');
        setOtpSent(false);
        return;
      }
      if (authMode === 'register') {
        await sharedCloudSyncClient.register(email, password);
      } else {
        await sharedCloudSyncClient.login(email, password);
      }
      const res = await runCloudSync({ fullPull: true });
      setSyncMsg({
        ok: true,
        text: res ? `Synced (${res.pushedCount} up / ${res.pulledCount} down)` : 'Signed in · Auto-Sync ON',
      });
      setPassword('');
    } catch (err) {
      setSyncMsg({ ok: false, text: err instanceof Error ? err.message : 'Auth failed' });
    }
  };

  const handleMobileGoogleLogin = async () => {
    setSyncMsg(null);
    sharedCloudSyncClient.setServerUrl(workerUrlInput);
    setGooglePending(true);
    oauthAbortRef.current = false;
    try {
      await runMobileGoogleOAuthFlow({
        cloudClient: sharedCloudSyncClient,
        abortRef: oauthAbortRef,
        onInfo: (msg) => setSyncMsg(msg ? { ok: true, text: msg } : null),
        onError: (msg) => setSyncMsg(msg ? { ok: false, text: msg } : null),
        onAuthenticated: () => {
          void runCloudSync({ fullPull: true })
            .then((res) =>
              setSyncMsg({
                ok: true,
                text: res
                  ? `Google Synced (${res.pushedCount} up / ${res.pulledCount} down)`
                  : 'Google Signed In · Auto-Sync ON',
              }),
            )
            .catch((err) =>
              setSyncMsg({ ok: false, text: err instanceof Error ? err.message : 'Sync failed' }),
            );
        },
      });
    } catch (err) {
      setSyncMsg({ ok: false, text: err instanceof Error ? err.message : 'Google Sign-In failed' });
    } finally {
      setGooglePending(false);
    }
  };

  const latestBar = candles.length > 0 ? candles[candles.length - 1] : null;
  const earliestBar = candles.length > 0 ? candles[0] : null;
  const liveQuotePrice = liveActiveQuote?.price ?? watchlistQuotes[activeSymbol.id]?.price ?? null;
  const displayOpen = legend?.open ?? latestBar?.open ?? null;
  const displayPrice = legend?.close ?? liveQuotePrice ?? latestBar?.close ?? null;
  const barDelta = displayOpen !== null && displayPrice !== null ? displayPrice - displayOpen : null;
  const barDeltaPct =
    barDelta !== null && displayOpen && displayOpen > 0 ? (barDelta / displayOpen) * 100 : null;
  const isBullBar = (barDelta ?? 0) >= 0;

  const nseCatalogCount = useMemo(
    () => mobileCatalog.filter((s) => s.provider === 'FYERS' || s.provider === 'NSE').length,
    [mobileCatalog],
  );

  const showSearchSegmentBar =
    symbolExchangeFilter === 'ALL' ||
    symbolExchangeFilter === 'COINDCX' ||
    symbolExchangeFilter === 'BINANCE';

  const searchSegmentCounts = useMemo(() => {
    let all = 0;
    let futures = 0;
    let spot = 0;
    for (const s of mobileCatalog) {
      if (symbolExchangeFilter === 'BINANCE' && !s.provider.startsWith('BINANCE')) continue;
      if (symbolExchangeFilter === 'COINDCX' && !s.provider.startsWith('COINDCX')) continue;
      if (symbolExchangeFilter === 'FOREX' && s.provider !== 'EXNESS_API') continue;
      if (symbolExchangeFilter === 'FYERS' && s.provider !== 'FYERS' && s.provider !== 'NSE') continue;
      all += 1;
      if (s.productType === 'OPTIONS') continue;
      const isFut = s.productType === 'FUTURES' || s.provider === 'COINDCX_FUTURES' || s.provider === 'BINANCE_FUTURES';
      const isSpot = s.productType === 'SPOT' || s.provider === 'COINDCX_SPOT' || s.provider === 'BINANCE_SPOT';
      if (isFut) futures += 1;
      else if (isSpot) spot += 1;
    }
    return { all, futures, spot };
  }, [mobileCatalog, symbolExchangeFilter]);

  const deferredSymbolQuery = useDeferredValue(symbolQuery);
  const filteredSymbolsAll = useMemo(() => {
    if (!symbolPickerOpen) return [];
    const q = deferredSymbolQuery.trim().toUpperCase();
    const list = mobileCatalog.filter((s) => {
      if (symbolExchangeFilter === 'BINANCE' && !s.provider.startsWith('BINANCE')) return false;
      if (symbolExchangeFilter === 'COINDCX' && !s.provider.startsWith('COINDCX')) return false;
      if (symbolExchangeFilter === 'FOREX' && s.provider !== 'EXNESS_API') return false;
      if (symbolExchangeFilter === 'FYERS' && s.provider !== 'FYERS' && s.provider !== 'NSE') return false;
      if (showSearchSegmentBar && symbolSegmentFilter !== 'ALL') {
        const isOption = s.productType === 'OPTIONS';
        const isFut =
          !isOption &&
          (s.productType === 'FUTURES' ||
            s.provider === 'COINDCX_FUTURES' ||
            s.provider === 'BINANCE_FUTURES');
        const isSpot =
          !isOption &&
          (s.productType === 'SPOT' ||
            s.provider === 'COINDCX_SPOT' ||
            s.provider === 'BINANCE_SPOT');
        if (symbolSegmentFilter === 'FUTURES' && !isFut) return false;
        if (symbolSegmentFilter === 'SPOT' && !isSpot) return false;
      }
      if (!q) return true;
      return (
        s.symbol.includes(q) ||
        s.displayName.toUpperCase().includes(q) ||
        s.category.includes(q) ||
        s.provider.includes(q) ||
        (s.productType === 'FUTURES' && ('FUTURES'.includes(q) || 'PERP'.includes(q))) ||
        (s.productType === 'SPOT' && 'SPOT'.includes(q)) ||
        ((s.provider === 'FYERS' || s.provider === 'NSE') && 'NSE'.includes(q)) ||
        (s.provider === 'EXNESS_API' && 'SWISSQUOTE'.includes(q))
      );
    });
    if (!q) return list;
    // Rank exact & prefix matches first so both Futures and Spot for searched coins (e.g. BTC) appear at the top
    return [...list].sort((a, b) => {
      const aExact = a.symbol === q || a.symbol === `${q}USDT` ? 2 : a.symbol.startsWith(q) ? 1 : 0;
      const bExact = b.symbol === q || b.symbol === `${q}USDT` ? 2 : b.symbol.startsWith(q) ? 1 : 0;
      if (aExact !== bExact) return bExact - aExact;
      return 0;
    });
  }, [symbolPickerOpen, mobileCatalog, deferredSymbolQuery, symbolExchangeFilter, symbolSegmentFilter, showSearchSegmentBar]);

  const filteredSymbols = useMemo(
    () => filteredSymbolsAll.slice(0, symbolPickerLimit),
    [filteredSymbolsAll, symbolPickerLimit],
  );

  const dockWatchlistSymbols = useMemo(() => {
    if (!isDesktopWeb) return [];
    const q = watchlistQuery.trim().toUpperCase();
    return mobileCatalog
      .filter((s) => {
        if (watchlistCategory !== 'ALL' && s.category !== watchlistCategory) return false;
        if (!q) return true;
        return s.symbol.includes(q) || s.displayName.toUpperCase().includes(q);
      })
      .slice(0, 100);
  }, [isDesktopWeb, mobileCatalog, watchlistCategory, watchlistQuery]);

  const filteredIndicatorTemplates = useMemo(() => {
    const q = indicatorSearch.trim().toLowerCase();
    if (!q) return MOBILE_INDICATOR_TEMPLATES;
    return MOBILE_INDICATOR_TEMPLATES.filter(
      (t) => t.name.toLowerCase().includes(q) || t.category.toLowerCase().includes(q),
    );
  }, [indicatorSearch]);

  const activeAlertsForSymbol = alerts.filter((a) => isSameInstrumentId(a.instrumentId, activeSymbol.id));
  const symbolDrawings = drawings.filter((d) =>
    matchesInstrumentDrawing(d.instrumentId, activeSymbol.id, activeSymbol.symbol),
  );
  const selectedDrawing = useMemo(() => {
    if (!selectedDrawingId || (drawingsHidden && !drawingSettingsOpen)) return null;
    const found = drawings.find((d) => d.id === selectedDrawingId) ?? null;
    if (!found) return null;
    return matchesInstrumentDrawing(found.instrumentId, activeSymbol.id, activeSymbol.symbol) ? found : null;
  }, [drawings, selectedDrawingId, drawingsHidden, drawingSettingsOpen, activeSymbol.id, activeSymbol.symbol]);

  const alertDrawingIds = useMemo(() => {
    const ids = new Set<string>();
    for (const al of alerts) {
      if (al.drawingId && al.status === 'ACTIVE' && isSameInstrumentId(al.instrumentId, activeSymbol.id)) {
        ids.add(al.drawingId);
      }
    }
    return ids;
  }, [alerts, activeSymbol.id]);

  const selectedDrawingAlert = useMemo(
    () => (selectedDrawing ? alerts.find((a) => a.drawingId === selectedDrawing.id) ?? null : null),
    [alerts, selectedDrawing],
  );
  const activeVpCount =
    (vpConfig.vrvp ? 1 : 0) +
    (vpConfig.svp ? 1 : 0) +
    (vpConfig.pvp ? 1 : 0) +
    (vpConfig.vdp ? 1 : 0) +
    (vpConfig.tpo ? 1 : 0) +
    (vpConfig.footprint ? 1 : 0) +
    (vpConfig.hvnProfile ? 1 : 0) +
    (vpConfig.imbalanceLevels ? 1 : 0) +
    (vpConfig.heavyAbsorption ? 1 : 0);
  const activeProfileOnlyCount =
    (vpConfig.vrvp ? 1 : 0) +
    (vpConfig.svp ? 1 : 0) +
    (vpConfig.pvp ? 1 : 0) +
    (vpConfig.vdp ? 1 : 0) +
    (vpConfig.tpo ? 1 : 0);
  const activeOrderflowOverlay = Boolean(
    vpConfig.footprint || vpConfig.hvnProfile || vpConfig.imbalanceLevels || vpConfig.heavyAbsorption,
  );
  const activeVolumeBubbles = Boolean(volumeBubbleSettings.enabled && !volumeBubbleSettings.hidden);
  const activeChartExtrasOnlyCount =
    (chartSettings.showPeriodSeparators ||
    chartSettings.showDayBreak ||
    chartSettings.showWeekBreak ||
    chartSettings.showMonthBreak
      ? 1
      : 0) +
    (chartSettings.showHtfCandles && !chartSettings.htfCandlesHidden ? 1 : 0) +
    (chartSettings.eventsShowEconomic && !chartSettings.economicNewsHidden ? 1 : 0);
  const activeExtrasCount = activeChartExtrasOnlyCount + (activeVolumeBubbles ? 1 : 0);
  const enabledIndicatorCount = indicators.filter((i) => i.enabled).length + activeVpCount + activeExtrasCount;
  const filteredVpIndicators = useMemo(() => {
    const q = indicatorSearch.trim().toLowerCase();
    if (!q) return MOBILE_VP_INDICATORS;
    return MOBILE_VP_INDICATORS.filter(
      (vp) =>
        vp.name.toLowerCase().includes(q) ||
        vp.subtitle.toLowerCase().includes(q) ||
        vp.keywords.some((kw) => kw.includes(q)),
    );
  }, [indicatorSearch]);

  // Continuous 1-second Black-Scholes Theta time-decay clock + Auto-Expiry Settlement for open option positions
  const hasOpenOptionPositions = useMemo(
    () => paperPositions.some((p) => Boolean(p.optionMeta)),
    [paperPositions],
  );
  const liveQuotePriceRef = useRef<number | null>(liveQuotePrice);
  liveQuotePriceRef.current = liveQuotePrice;
  const latestBarCloseRef = useRef<number | undefined>(latestBar?.close);
  latestBarCloseRef.current = latestBar?.close;
  const watchlistQuotesRef = useRef(watchlistQuotes);
  watchlistQuotesRef.current = watchlistQuotes;

  const handleShareChart = useCallback(async () => {
    if (sharingChartRef.current) return;
    sharingChartRef.current = true;
    setSharingChart(true);
    setTimeframeDropdownOpen(false);
    setChartTypeDropdownOpen(false);
    triggerMobileHaptic('light', hapticsEnabled);

    try {
      const enabledIndLabels = [
        ...indicators.filter((i) => i.enabled).map((i) => i.name || i.typeId || i.id),
        ...(vpConfig.hvnProfile ? ['HVN Profile'] : []),
        ...(vpConfig.imbalanceLevels ? ['Imbalance Levels'] : []),
        ...(vpConfig.heavyAbsorption ? ['Heavy Absorption'] : []),
        ...(vpConfig.footprint ? ['Footprint'] : []),
        ...(vpConfig.vrvp ? ['VRVP'] : []),
        ...(activeVolumeBubbles ? ['Bubbles'] : []),
      ];
      const snapshot = await captureMobileChartWithLevelsSnapshot({
        chartMainEl: chartMainRef.current,
        chartHostEl: chartHostRef.current,
        controller: controllerRef.current,
        activeSymbol,
        timeframe,
        latestBar,
        candles,
        livePrice: displayPrice,
        barDeltaPct,
        indicatorLabels: enabledIndLabels,
        drawings: drawingsHidden ? [] : drawings,
        openPositions: isCoinDcxLiveActiveOnChart ? liveCoinDcxChartPositions : paperPositions,
        pendingOrders: isCoinDcxLiveActiveOnChart ? liveCoinDcxChartOrders : pendingOrders,
        draftPlan: draftOrderPlan,
        alerts,
        quotes: watchlistQuotes,
        palette: {
          bg: P.bg,
          surface: P.surface,
          border: P.borderStrong,
          text: P.text,
          textStrong: P.textStrong,
          muted: P.muted,
          green: P.green,
          red: P.red,
          accent: P.accent,
          isLight,
        },
      });
      setChartShareSheet(snapshot);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not capture chart snapshot.', 3_200);
    } finally {
      sharingChartRef.current = false;
      setSharingChart(false);
    }
  }, [
    activeSymbol,
    alerts,
    barDeltaPct,
    candles,
    displayPrice,
    draftOrderPlan,
    drawings,
    drawingsHidden,
    hapticsEnabled,
    indicators,
    isCoinDcxLiveActiveOnChart,
    isLight,
    latestBar,
    liveCoinDcxChartOrders,
    liveCoinDcxChartPositions,
    P.accent,
    P.bg,
    P.borderStrong,
    P.green,
    P.muted,
    P.red,
    P.surface,
    P.text,
    P.textStrong,
    paperPositions,
    pendingOrders,
    showToast,
    timeframe,
    vpConfig,
    activeVolumeBubbles,
    watchlistQuotes,
  ]);

  const formatShareSummarySuffix = useCallback((snapshot: MobileChartSnapshotResult): string => {
    const summaryParts: string[] = [];
    if (snapshot.drawingsRenderedCount > 0) {
      summaryParts.push(
        `${snapshot.drawingsRenderedCount} drawing${snapshot.drawingsRenderedCount === 1 ? '' : 's'}`,
      );
    }
    if (snapshot.tradingLevelsRenderedCount > 0) {
      summaryParts.push(
        `${snapshot.tradingLevelsRenderedCount} level${snapshot.tradingLevelsRenderedCount === 1 ? '' : 's'}`,
      );
    }
    return summaryParts.length > 0 ? ` (${summaryParts.join(', ')} included)` : '';
  }, []);

  const handleSaveChartToGallery = useCallback(async () => {
    if (!chartShareSheet || chartShareActionBusy) return;
    setChartShareActionBusy('gallery');
    triggerMobileHaptic('light', hapticsEnabled);
    try {
      const res = await saveMobileChartToGallery({
        dataUrl: chartShareSheet.dataUrl,
        fileName: chartShareSheet.fileName,
      });
      if (res.ok) {
        triggerMobileHaptic('success', hapticsEnabled);
        const lvlNote = formatShareSummarySuffix(chartShareSheet);
        if (res.method === 'android_gallery') {
          showToast(`Saved to Gallery (${res.album || 'Pictures/Insiderview'})${lvlNote}.`, 3_000);
        } else {
          showToast(`Chart saved to device${lvlNote}.`, 2_800);
        }
        setChartShareSheet(null);
      } else {
        showToast(res.error || 'Could not save chart to gallery.', 3_200);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not save chart to gallery.', 3_200);
    } finally {
      setChartShareActionBusy(null);
    }
  }, [chartShareActionBusy, chartShareSheet, formatShareSummarySuffix, hapticsEnabled, showToast]);

  const handleConfirmShareChart = useCallback(async () => {
    if (!chartShareSheet || chartShareActionBusy) return;
    setChartShareActionBusy('share');
    triggerMobileHaptic('light', hapticsEnabled);
    try {
      const res = await shareMobileChartSnapshot({
        dataUrl: chartShareSheet.dataUrl,
        fileName: chartShareSheet.fileName,
        title: chartShareSheet.title,
        text: chartShareSheet.caption,
      });
      if (res.ok) {
        triggerMobileHaptic('success', hapticsEnabled);
        const lvlNote = formatShareSummarySuffix(chartShareSheet);
        if (res.method === 'download') {
          showToast(`Chart snapshot saved${lvlNote}.`, 2_800);
        } else if (res.method === 'web_share') {
          showToast(`Chart shared${lvlNote}.`, 2_600);
        }
        setChartShareSheet(null);
      } else if (res.method !== 'cancelled') {
        showToast(res.error || 'Unable to share chart snapshot right now.', 3_200);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to share chart snapshot right now.', 3_200);
    } finally {
      setChartShareActionBusy(null);
    }
  }, [chartShareActionBusy, chartShareSheet, formatShareSummarySuffix, hapticsEnabled, showToast]);

  useEffect(() => {
    if (!hasOpenOptionPositions) return;
    const id = window.setInterval(() => {
      const now = Date.now();
      // Only trigger React re-render for live Theta countdown when Trade UI / Paper Drawer is visible
      const tradeUiVisible =
        (typeof document === 'undefined' || !document.hidden) &&
        (mobilePrimaryTabRef.current === 'trade' || (isDesktopWebRef.current && paperDrawerOpenRef.current));
      if (tradeUiVisible) {
        setPaperEvalNowMs(now);
      }

      // Always run Auto-Expiry settlement every second (guarded against double-close races!)
      const currentPositions = paperPositionsRef.current;
      const expiredPositions = currentPositions.filter(
        (p) =>
          p.optionMeta &&
          !closingPositionIdsRef.current.has(p.id) &&
          now >= resolveOptionExpiryMs(p.optionMeta, p.openedAtMs),
      );
      if (expiredPositions.length > 0) {
        const expiredIds = new Set(expiredPositions.map((p) => p.id));
        for (const eid of expiredIds) closingPositionIdsRef.current.add(eid);
        const walletDeltas: Partial<Record<PaperAccountId, number>> = {};
        const settledTrades: MobileClosedTrade[] = [];
        for (const pos of expiredPositions) {
          const evalRes = evaluateMobilePositionLive(pos, {
            activeSymbolId: activeSymbolRef.current.id,
            activeLivePrice: liveQuotePriceRef.current ?? latestBarCloseRef.current,
            quotes: watchlistQuotesRef.current,
            nowMs: now,
          });
          walletDeltas[evalRes.accountId] = (walletDeltas[evalRes.accountId] ?? 0) + evalRes.netPnl;
          settledTrades.push({
            id: `tr_exp_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
            accountId: evalRes.accountId,
            currency: evalRes.accountCurrency,
            instrumentId: pos.instrumentId,
            symbol: pos.symbol,
            side: pos.side,
            qty: pos.qty,
            lots: pos.lots,
            lotSize: pos.lotSize,
            entryPrice: pos.entryPrice,
            exitPrice: evalRes.markPrice,
            pnl: evalRes.netPnl,
            grossPnl: evalRes.grossPnl,
            feesPaid: evalRes.totalFees,
            reason: 'EXPIRY',
            closedAtMs: now,
          });
        }
        paperAccountsUpdatedAtRef.current = now;
        setPaperPositions((prev) => prev.filter((p) => !expiredIds.has(p.id)));
        setPaperWallets((prev) => {
          const next = { ...prev };
          for (const [aid, delta] of Object.entries(walletDeltas) as Array<[PaperAccountId, number]>) {
            next[aid] = {
              ...next[aid],
              balance: Math.round((next[aid].balance + delta) * 100) / 100,
              updatedAtMs: now,
            };
          }
          return next;
        });
        setClosedTrades((prev) => [...settledTrades, ...prev].slice(0, 60));
        setPaperEvalNowMs(now);
        const first = settledTrades[0];
        showToast(
          `Option expired & settled: ${first.symbol} @ ${first.exitPrice.toFixed(2)} · Net ${formatPaperCurrency(first.pnl, first.currency || 'INR', true)}`,
          4_500,
        );
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [hasOpenOptionPositions, showToast]);

  // Live Pending Limit/Stop Order Fill + Open Position SL / TP Auto-Execution Engine
  const handlePlacePaperTradeRef = useRef(handlePlacePaperTrade);
  handlePlacePaperTradeRef.current = handlePlacePaperTrade;
  const handleClosePaperPositionRef = useRef(handleClosePaperPosition);
  handleClosePaperPositionRef.current = handleClosePaperPosition;

  const handleChartClosePosition = useCallback(
    (pos: WebPaperPosition) => {
      if (isCoinDcxLiveActiveOnChart) {
        void handleExitCoinDcxPosition(pos.id);
        return;
      }
      handleClosePaperPositionRef.current(pos);
    },
    [isCoinDcxLiveActiveOnChart, handleExitCoinDcxPosition],
  );

  useEffect(() => {
    const activePx = liveQuotePrice ?? latestBar?.close ?? null;
    const activeId = activeSymbol.id;

    // Prune completed race-guard IDs once state commits
    const openPosIds = new Set(paperPositionsRef.current.map((p) => p.id));
    for (const id of Array.from(closingPositionIdsRef.current)) {
      if (!openPosIds.has(id)) closingPositionIdsRef.current.delete(id);
    }
    const openPendingIds = new Set(pendingOrdersRef.current.map((o) => o.id));
    for (const id of Array.from(fillingPendingOrderIdsRef.current)) {
      if (!openPendingIds.has(id)) fillingPendingOrderIdsRef.current.delete(id);
    }

    const resolveEvalLivePrice = (instrumentId: string): number | null =>
      isSameInstrumentId(instrumentId, activeId)
        ? activePx
        : findQuotePriceByInstrumentId(watchlistQuotes, instrumentId);
    const evalOutcome = evaluateMobilePendingOrdersAndPositions({
      pendingOrders: pendingOrdersRef.current,
      positions: paperPositionsRef.current,
      resolveLivePrice: resolveEvalLivePrice,
      nowMs: Date.now(),
      skipPendingIds: fillingPendingOrderIdsRef.current,
      skipPositionIds: closingPositionIdsRef.current,
    });

    // 1. Check Pending Limit / Stop / AMO Orders for fill (only when session is open)
    if (evalOutcome.triggeredOrders.length > 0) {
      const triggeredOrders = evalOutcome.triggeredOrders;
      for (const { ord } of triggeredOrders) {
        fillingPendingOrderIdsRef.current.add(ord.id);
      }
      const triggeredIds = new Set(triggeredOrders.map((t) => t.ord.id));
      setPendingOrders((prev) => prev.filter((o) => !triggeredIds.has(o.id)));
      for (const { ord, fillPx } of triggeredOrders) {
          const symEntry =
            customOptionSymbols.find((s) => isSameInstrumentId(s.id, ord.instrumentId)) ??
            mobileCatalogRef.current.find((s) => isSameInstrumentId(s.id, ord.instrumentId)) ?? {
              id: ord.instrumentId,
              symbol: ord.symbol,
              displayName: ord.displayName || ord.symbol,
              provider:
                ord.accountId === 'nse_inr'
                  ? 'FYERS'
                  : ord.accountId === 'exness_usd'
                    ? 'EXNESS_API'
                    : ord.accountId === 'coindcx_usd'
                      ? ord.instrumentId.toUpperCase().includes('FUTURES')
                        ? 'COINDCX_FUTURES'
                        : 'COINDCX_SPOT'
                      : ord.instrumentId.toUpperCase().includes('FUTURES')
                        ? 'BINANCE_FUTURES'
                        : 'BINANCE_SPOT',
              productType: ord.optionMeta
                ? ('OPTIONS' as const)
                : ord.instrumentId.toUpperCase().includes('FUTURES')
                  ? ('FUTURES' as const)
                  : ('SPOT' as const),
              category:
                ord.accountId === 'nse_inr'
                  ? ('INDIAN' as const)
                  : ord.accountId === 'exness_usd'
                    ? ('FOREX' as const)
                    : ('CRYPTO' as const),
              pricePrecision: ord.pricePrecision,
              pipSize: Math.pow(10, -ord.pricePrecision),
              optionMeta: ord.optionMeta,
            };
          const qtyForOrder =
            ord.lots && ord.lotSize && ord.lotSize > 1 ? ord.lots : ord.qty;
          const filledOk = handlePlacePaperTradeRef.current(ord.side, qtyForOrder, {
            slPrice: ord.slPrice ?? null,
            tpPrice: ord.tpPrice ?? null,
            entryPriceOverride: fillPx,
            symbolOverride: symEntry,
            silentPrefix: `${formatPendingOrderTypeLabel(ord.orderType)} Filled`,
            isMaker: ord.orderType === 'BUY_LIMIT' || ord.orderType === 'SELL_LIMIT',
            leverage: ord.leverage,
          });
          if (!filledOk) {
            showToast(
              `Pending ${formatPendingOrderTypeLabel(ord.orderType)} (${ord.symbol}) cancelled — insufficient margin at fill.`,
              4_000,
            );
          }
      }
    }

    // 2. Check Open Positions for Stop Loss / Take Profit auto-exit (only when session is open)
    for (const hit of evalOutcome.triggeredSlTp) {
      handleClosePaperPositionRef.current(hit.pos, hit.reason, hit.exitPrice);
    }
  }, [liveQuotePrice, latestBar?.close, watchlistQuotes, activeSymbol.id, customOptionSymbols, paperPositions.length, pendingOrders.length, showToast]);

  const openUnrealizedPnl = useMemo(() => {
    let total = 0;
    for (const pos of paperPositions) {
      const evalRes = evaluateMobilePositionLive(pos, {
        activeSymbolId: activeSymbol.id,
        activeLivePrice: liveQuotePrice ?? latestBar?.close,
        quotes: watchlistQuotes,
        nowMs: paperEvalNowMs,
      });
      if (evalRes.accountId !== activePaperAccountId) continue;
      total += evalRes.netPnl;
    }
    return Math.round(total * 100) / 100;
  }, [paperPositions, activePaperAccountId, activeSymbol.id, liveQuotePrice, latestBar?.close, watchlistQuotes, paperEvalNowMs]);

  const activeOptionChartRow: MobileOptionStrikeRow | null = useMemo(() => {
    const meta = activeSymbol.optionMeta;
    if (!meta) return null;
    const liveLtp =
      displayPrice !== null && Number.isFinite(displayPrice) && displayPrice > 0
        ? displayPrice
        : meta.ltp;
    const isSubUnit = liveLtp > 0 && liveLtp < 1;
    const tick = isSubUnit ? 0.0005 : liveLtp >= 200 ? 0.5 : liveLtp >= 20 ? 0.1 : 0.05;
    const bid =
      meta.bid && meta.bid > 0
        ? meta.bid
        : isSubUnit
          ? Number(Math.max(0.0001, liveLtp - tick).toFixed(4))
          : Math.max(0.05, Math.round((liveLtp - tick) * 20) / 20);
    const ask =
      meta.ask && meta.ask >= bid
        ? meta.ask
        : isSubUnit
          ? Number((liveLtp + tick).toFixed(4))
          : Math.round((liveLtp + tick) * 20) / 20;
    const expiryMs = resolveOptionExpiryMs(meta, Date.now());
    const computedDte = Math.max(0, Math.round((expiryMs - Date.now()) / 86_400_000));
    const spotEst =
      typeof meta.entrySpotPrice === 'number' && Number.isFinite(meta.entrySpotPrice) && meta.entrySpotPrice > 0
        ? meta.entrySpotPrice
        : meta.strike;
    const activeIsItm = meta.side === 'CALL' ? meta.strike < spotEst : meta.strike > spotEst;
    const activeLeg: MobileOptionLeg = {
      symbol: meta.fyersContractSymbol || activeSymbol.symbol,
      strike: meta.strike,
      side: meta.side,
      expiry: meta.expiry,
      expiryDateFormatted: meta.expiryFormatted || meta.expiry,
      dte: computedDte,
      ltp: liveLtp,
      bid,
      ask,
      iv: meta.iv || 16,
      delta: meta.delta ?? (meta.side === 'CALL' ? 0.5 : -0.5),
      theta: meta.theta ?? -12,
      gamma: meta.gamma ?? 0.0005,
      vega: meta.vega ?? 10,
      oi: meta.oi ?? 0,
      oiChange: 0,
      oiChangePct: 0,
      volume: meta.volume ?? 0,
      isItm: activeIsItm,
    };
    const otherSide: 'CALL' | 'PUT' = meta.side === 'CALL' ? 'PUT' : 'CALL';
    // Never copy the active leg's LTP/bid/ask onto the opposite leg — leave ltp: 0 so opposite tab stays disabled until opened from Option Chain
    const otherLeg: MobileOptionLeg = {
      ...activeLeg,
      side: otherSide,
      symbol: `${meta.underlying} ${meta.strike} ${otherSide === 'CALL' ? 'CE' : 'PE'}`,
      ltp: 0,
      bid: 0,
      ask: 0,
      oi: 0,
      volume: 0,
      delta: otherSide === 'CALL' ? 0.5 : -0.5,
      isItm: otherSide === 'CALL' ? meta.strike < spotEst : meta.strike > spotEst,
    };
    return {
      strike: meta.strike,
      isAtm: Math.abs(meta.strike - spotEst) / Math.max(1, spotEst) <= 0.01,
      distanceFromSpotPct: spotEst > 0 ? Number((((meta.strike - spotEst) / spotEst) * 100).toFixed(2)) : 0,
      call: meta.side === 'CALL' ? activeLeg : otherLeg,
      put: meta.side === 'PUT' ? activeLeg : otherLeg,
    };
  }, [activeSymbol, displayPrice]);

  const historySpanLabel = earliestBar
    ? `${candles.length.toLocaleString()} bars · since ${formatHistoryDate(earliestBar.openTimeMs)}`
    : '';


  const renderTimeframeMenuBody = () => renderMobileTimeframeMenuBody(viewCtx);
  const renderCloudSyncBody = () => renderMobileCloudSyncBody(viewCtx);
  const renderObjectTreeBody = () => renderMobileObjectTreeBody(viewCtx);
  const renderAlertsBody = () => renderMobileAlertsBody(viewCtx);

  const viewCtx: MobileAppViewContext = {
    setSelectedInstrumentId,
    timeframe,
    setTimeframe,
    customTimeframes,
    customTfInput,
    setCustomTfInput,
    customTfUnit,
    setCustomTfUnit,
    customTfError,
    setCustomTfError,
    chartType,
    setChartType,
    setAppTheme,
    drawings,
    drawingsHidden,
    setDrawingsHidden,
    indicators,
    setIndicators,
    chartSettings,
    updateChartSettings,
    volumeBubbleSettings,
    updateVolumeBubbleSettings,
    resetVolumeBubbleSettings,
    indicatorTemplates,
    activeIndicatorTemplateId,
    handleSaveIndicatorTemplate,
    handleApplyIndicatorTemplate,
    handleToggleFavoriteIndicatorTemplate,
    handleDeleteIndicatorTemplate,
    activeExtrasCount,
    alerts,
    mobileFullscreen,
    isDesktopWeb,
    mobileKeyboardOpen,
    rightDockOpen,
    setRightDockOpen,
    rightDockTab,
    setRightDockTab,
    watchlistCategory,
    setWatchlistCategory,
    watchlistQuery,
    setWatchlistQuery,
    watchlistQuotes,
    liveActiveQuote,
    indicatorsModalOpen,
    setIndicatorsModalOpen,
    indicatorSearch,
    setIndicatorSearch,
    cloudModalOpen,
    setCloudModalOpen,
    paperDrawerOpen,
    setPaperDrawerOpen,
    paperWallets,
    activePaperAccountId,
    setActivePaperAccountId,
    paperEquity,
    paperPositions,
    draftOrderPlan,
    setDraftOrderPlan,
    mobileOrderQty,
    setMobileOrderQty,
    mobileOrderQtyText,
    setMobileOrderQtyText,
    paperEvalNowMs,
    customOptionSymbols,
    chartDepthSheetOpen,
    setChartDepthSheetOpen,
    paperQtyInput,
    setPaperQtyInput,
    mobilePrimaryTab,
    setMobilePrimaryTab,
    favorites,
    vpConfig,
    setVpConfig,
    quickTradeCollapsed,
    setQuickTradeCollapsed,
    objectTreeScope,
    setObjectTreeScope,
    drawingBarPos,
    drawingBarRef,
    drawingBarDragRef,
    hapticsEnabled,
    candles,
    loadingCandles,
    backfillingHistory,
    hasMoreHistory,
    feedError,
    setFeedError,
    feedSource,
    isOnline,
    setIsOnline,
    setOnlineReconnectTick,
    activeSheet,
    setActiveSheet,
    symbolPickerOpen,
    setSymbolPickerOpen,
    symbolQuery,
    setSymbolQuery,
    symbolExchangeFilter,
    setSymbolExchangeFilter,
    symbolSegmentFilter,
    setSymbolSegmentFilter,
    setSymbolPickerLimit,
    timeframeDropdownOpen,
    setTimeframeDropdownOpen,
    sharingChart,
    chartTypeDropdownOpen,
    setChartTypeDropdownOpen,
    indicatorsDropdownOpen,
    setIndicatorsDropdownOpen,
    indicatorCatFilter,
    setIndicatorCatFilter,
    catalogRefreshing,
    mobileCatalog,
    activeTool,
    setActiveTool,
    selectedDrawingId,
    setSelectedDrawingId,
    setDrawingSettingsOpen,
    setDrawingAlertModalOpen,
    alertSourceKind,
    setAlertSourceKind,
    alertCondition,
    setAlertCondition,
    alertTargetPrice,
    setAlertTargetPrice,
    alertPeriod,
    setAlertPeriod,
    alertThreshold,
    setAlertThreshold,
    alertSoundType,
    handleSelectAlertSound,
    cloudState,
    workerUrlInput,
    setWorkerUrlInput,
    authMode,
    setAuthMode,
    email,
    setEmail,
    password,
    setPassword,
    otpCode,
    setOtpCode,
    otpSent,
    setOtpSent,
    googlePending,
    syncMsg,
    setSyncMsg,
    allowSelfUpdate,
    activeCoinDcxSpecLoading,
    setCoinDcxLeveragePickerOpen,
    coinDcxExecutionMode,
    setCoinDcxExecutionMode,
    mobileAppUpdate,
    controllerRef,
    livePriceSpanRef,
    liveTickDotRef,
    preserveDrawingSelectionRef,
    loadFullMobileCatalog,
    activeSymbol,
    activeOrderSizing,
    isMarketOpen,
    isLight,
    P,
    bottomSheetSwipe,
    indicatorsSheetSwipe,
    showToast,
    loadOlderHistory,
    handleSignOut,
    handleUpdateDrawing,
    handleDeleteDrawing,
    drawingTemplates,
    handleSaveDrawingTemplate,
    handleDeleteDrawingTemplate,
    handleApplyDefaultDrawingTemplate,
    handleClearSymbolDrawings,
    handleClearAllDrawings,
    startDrawingBarDrag,
    applyDrawingBarDragMove,
    handleAddIndicator,
    handleDeleteIndicator,
    handleToggleIndicatorVisible,
    handleCreateAlert,
    handleDeleteAlert,
    resolveOptionUnderlyingInstrument,
    handleOpenOptionUnderlyingChart,
    handleOpenOptionStrikeChart,
    handlePlaceOptionPaperOrder,
    handleCreateOptionStrikeAlert,
    handleToggleFavorite,
    handleToggleMobileFullscreen,
    handlePlacePaperTrade,
    activeCoinDcxLiveMarket,
    isCoinDcxLiveActiveOnChart,
    isActiveCoinDcxFuturesChart,
    activeCoinDcxScriptPref,
    activeCoinDcxMaxLeverage,
    requestCoinDcxLiveOrderConfirmation,
    handleConfirmDraftOrderPlan,
    handleAddCustomTimeframe,
    handleRemoveCustomTimeframe,
    handleClosePaperPosition,
    handleCloudAuth,
    handleMobileGoogleLogin,
    latestBar,
    liveQuotePrice,
    displayPrice,
    barDeltaPct,
    isBullBar,
    nseCatalogCount,
    showSearchSegmentBar,
    searchSegmentCounts,
    filteredSymbolsAll,
    filteredSymbols,
    dockWatchlistSymbols,
    filteredIndicatorTemplates,
    activeAlertsForSymbol,
    symbolDrawings,
    selectedDrawing,
    selectedDrawingAlert,
    activeVpCount,
    enabledIndicatorCount,
    filteredVpIndicators,
    handleShareChart,
    openUnrealizedPnl,
    activeOptionChartRow,
    historySpanLabel,
    renderTimeframeMenuBody,
    renderCloudSyncBody,
    renderObjectTreeBody,
    renderAlertsBody,
  };


  // Wait briefly for Android Keystore vault hydration on native startup before deciding auth screen
  if (!vaultReady) {
    return (
      <div
        data-testid="mobile-vault-hydrating"
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: '#040508',
          color: '#94A3B8',
          fontFamily: "-apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, Ubuntu, sans-serif",
          fontSize: 13,
          fontWeight: 500,
        }}
      >
        Unlocking secure session…
      </div>
    );
  }

  // Require authentication before opening Mobile/Web charts (matches Insiderview Desktop AuthScreen!)
  if (!isAuthenticated) {
    return (
      <div style={{ position: 'relative', width: '100%', height: '100%' }}>
        {authGateNotice && (
          <div
            data-testid="mobile-auth-gate-notice"
            style={{
              position: 'fixed',
              top: 'calc(12px + env(safe-area-inset-top, 0px))',
              left: 14,
              right: 14,
              zIndex: 100,
              padding: '10px 12px',
              borderRadius: 12,
              backgroundColor: 'rgba(15, 23, 42, 0.96)',
              border: '1px solid rgba(245, 158, 11, 0.5)',
              color: '#fde68a',
              fontSize: 12,
              fontWeight: 700,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
            }}
          >
            <span>{authGateNotice}</span>
            <button
              type="button"
              onClick={() => setAuthGateNotice(null)}
              style={{ background: 'transparent', border: 'none', color: '#fde68a', cursor: 'pointer', fontWeight: 800 }}
            >
              ✕
            </button>
          </div>
        )}
        <MobileAuthGate
          onAuthenticated={() => {
            setAuthGateNotice(null);
            void runCloudSync({ fullPull: true }).catch(() => {});
          }}
        />
      </div>
    );
  }

  // Tier 1 Security: early-return full-screen Biometric Lock so ZERO trading screens, balances, or zIndex:10010 modals exist in DOM while locked!
  if (appBiometricLocked) {
    return (
      <div
        data-testid="mobile-biometric-lock-overlay"
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: 10050,
          backgroundColor: P.bg,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 24,
          gap: 16,
          textAlign: 'center',
        }}
      >
        <div
          style={{
            width: 64,
            height: 64,
            borderRadius: 20,
            backgroundColor: 'rgba(59, 130, 246, 0.14)',
            border: '1px solid rgba(59, 130, 246, 0.4)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Fingerprint size={34} color={P.accentText} />
        </div>
        <div>
          <div style={{ fontSize: 18, fontWeight: 800, color: P.textStrong }}>Insiderview Locked</div>
          <div style={{ fontSize: 12.5, color: P.muted, marginTop: 4 }}>
            Verify with Fingerprint, Face, or Device PIN to resume trading.
          </div>
        </div>
        {biometricUnlockError && (
          <div
            style={{
              fontSize: 11.5,
              color: '#f87171',
              backgroundColor: 'rgba(239, 68, 68, 0.12)',
              border: '1px solid rgba(239, 68, 68, 0.3)',
              borderRadius: 10,
              padding: '8px 12px',
              maxWidth: 300,
            }}
          >
            {biometricUnlockError}
          </div>
        )}
        <button
          type="button"
          data-testid="mobile-biometric-unlock-btn"
          disabled={biometricUnlockBusy}
          onClick={() => void handleUnlockAppWithBiometrics()}
          style={{
            padding: '12px 24px',
            borderRadius: 12,
            border: 'none',
            backgroundColor: P.accent,
            color: '#ffffff',
            fontSize: 13.5,
            fontWeight: 800,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            cursor: biometricUnlockBusy ? 'wait' : 'pointer',
            opacity: biometricUnlockBusy ? 0.65 : 1,
          }}
        >
          <ShieldCheck size={16} />
          {biometricUnlockBusy ? 'Verifying…' : 'Unlock with Biometrics / PIN'}
        </button>
        <button
          type="button"
          onClick={handleSignOut}
          style={{
            background: 'transparent',
            border: 'none',
            color: P.muted,
            fontSize: 12,
            fontWeight: 700,
            cursor: 'pointer',
            marginTop: 6,
          }}
        >
          Sign Out instead
        </button>
      </div>
    );
  }

  return (
    <div
      data-testid="mobile-companion-app"
      data-theme={appTheme}
      data-layout-mode={isDesktopWeb ? 'desktop-web' : 'mobile'}
      style={{
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
        height: '100%',
        backgroundColor: P.bg,
        color: P.text,
        fontFamily: "-apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, Ubuntu, sans-serif",
        fontWeight: 500,
        userSelect: 'none',
      }}
    >
      <style>{`
        @keyframes ivShimmer { 0%, 100% { opacity: 0.38; } 50% { opacity: 0.9; } }
        @keyframes ivSheetSlideUp { from { opacity: 0; transform: translate3d(0, 26px, 0); } to { opacity: 1; transform: translate3d(0, 0, 0); } }
        @keyframes ivBackdropFade { from { opacity: 0; } to { opacity: 1; } }
        @keyframes ivTabEnter { from { opacity: 0.72; transform: translate3d(0, 5px, 0); } to { opacity: 1; transform: translate3d(0, 0, 0); } }
        .iv-sheet-enter { animation: ivSheetSlideUp 200ms cubic-bezier(0.22, 1, 0.36, 1); }
        .iv-backdrop-enter { animation: ivBackdropFade 160ms ease-out; }
        .iv-tab-enter { animation: ivTabEnter 150ms cubic-bezier(0.22, 1, 0.36, 1); }
        @media (prefers-reduced-motion: reduce) {
          .iv-sheet-enter, .iv-backdrop-enter, .iv-tab-enter { animation: none !important; }
        }
      `}</style>
      {triggeredToast && (
        <div
          data-testid="mobile-triggered-toast"
          style={{
            position: 'fixed',
            top: 'calc(12px + env(safe-area-inset-top, 0px))',
            right: 14,
            zIndex: 90,
            maxWidth: 'calc(100vw - 28px)',
            padding: '8px 12px',
            borderRadius: 8,
            backgroundColor: 'rgba(16, 185, 129, 0.94)',
            color: '#06281E',
            fontSize: 12,
            fontWeight: 700,
            boxShadow: '0 8px 24px rgba(0,0,0,0.4)',
            pointerEvents: 'none',
          }}
        >
          🔔 {triggeredToast}
        </div>
      )}

      <MobileTopHeaderBar ctx={viewCtx} />


      {/* ==================== MIDDLE WORKSPACE ROW (Left Rail + Chart + Right Dock OR Mobile Primary Tabs) ==================== */}
      <div style={{ flex: 1, display: 'flex', minHeight: 0, overflow: 'hidden', position: 'relative' }}>
        {!isDesktopWeb && !mobileFullscreen && mobilePrimaryTab === 'watchlist' && (
          <MobileWatchlistScreen
            palette={P}
            symbols={mobileCatalog}
            activeInstrumentId={activeSymbol.id}
            quotes={watchlistQuotes}
            favorites={favorites}
            onToggleFavorite={handleToggleFavorite}
            onSelectSymbol={(id) => {
              triggerMobileHaptic('light', hapticsEnabled);
              setSelectedInstrumentId(id);
              setMobilePrimaryTab('chart');
            }}
            onRefreshQuotes={() => {
              void loadFullMobileCatalog(true);
              void refreshWatchlistQuotesNow(true);
            }}
          />
        )}

        {!isDesktopWeb && !mobileFullscreen && mobilePrimaryTab === 'options' && (
          <MobileErrorBoundary sectionName="Option Chain">
            <Suspense
              fallback={
                <div
                  style={{
                    flex: 1,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: P.bg,
                    color: P.muted,
                    fontSize: 12.5,
                  }}
                >
                  Loading Options…
                </div>
              }
            >
              <LazyMobileOptionChainScreen
                palette={P}
                workerBaseUrl={effectiveWorkerUrl}
                activeSymbol={activeSymbol}
                activeSpotPrice={displayPrice}
                isOnline={isOnline}
                hapticsEnabled={hapticsEnabled}
                favorites={favorites}
                onOpenUnderlyingChart={handleOpenOptionUnderlyingChart}
                onOpenOptionStrikeChart={handleOpenOptionStrikeChart}
                onPlaceOptionPaperOrder={handlePlaceOptionPaperOrder}
                onToggleOptionFavorite={handleToggleFavorite}
                onCreateStrikeAlert={handleCreateOptionStrikeAlert}
              />
            </Suspense>
          </MobileErrorBoundary>
        )}

        {!isDesktopWeb && !mobileFullscreen && mobilePrimaryTab === 'scanner' && (
          <MobileErrorBoundary sectionName="Market Scanner">
            <MobileScannerScreen
              palette={P}
              symbols={mobileCatalog}
              quotes={watchlistQuotes}
              favorites={favorites}
              serverUrl={cloudState.serverUrl}
              initialTab={scannerInitialTab}
              onToggleFavorite={handleToggleFavorite}
              onRefreshQuotes={() => {
                void loadFullMobileCatalog(true);
                void refreshWatchlistQuotesNow(true);
              }}
              onSelectSymbol={(id) => {
                triggerMobileHaptic('light', hapticsEnabled);
                const existing = mobileCatalog.find(
                  (s) => s.id === id || isSameInstrumentId(s.id, id),
                );
                if (existing) {
                  setSelectedInstrumentId(existing.id);
                } else if (id.startsWith('FYERS:STOCK:') || id.startsWith('NSE:')) {
                  const sym = id.replace(/^(FYERS:STOCK:|NSE:)/, '').trim();
                  const resolved = resolveOptionUnderlyingInstrument('NSE', sym);
                  setSelectedInstrumentId(resolved?.id ?? id);
                } else {
                  setSelectedInstrumentId(id);
                }
                setMobilePrimaryTab('chart');
              }}
            />
          </MobileErrorBoundary>
        )}

        {!isDesktopWeb && !mobileFullscreen && mobilePrimaryTab === 'trade' && (
          <MobileTradeAlertsScreen
            palette={P}
            activeSymbol={activeSymbol}
            livePrice={displayPrice}
            activePaperAccountId={activePaperAccountId}
            onSelectPaperAccount={(accId) => {
              triggerMobileHaptic('light', hapticsEnabled);
              setActivePaperAccountId(accId);
            }}
            paperWallets={paperWallets}
            paperEquity={paperEquity}
            openUnrealizedPnl={openUnrealizedPnl}
            positions={paperPositions}
            pendingOrders={pendingOrders}
            closedTrades={closedTrades}
            quotes={watchlistQuotes}
            nowMs={paperEvalNowMs}
            onClosePosition={handleClosePaperPosition}
            onCancelPendingOrder={handleCancelPendingOrder}
            onResetPaperAccount={handleResetPaperAccount}
            onSetPaperAccountBalance={handleSetPaperAccountBalance}
            onOpenChartSymbol={(id) => {
              triggerMobileHaptic('light', hapticsEnabled);
              setSelectedInstrumentId(id);
              setMobilePrimaryTab('chart');
            }}
            alertsCount={alerts.length}
            renderAlertsBody={renderAlertsBody}
            allowCoinDcxRealTrading={allowCoinDcxRealTrading}
            isSignedIn={Boolean(cloudState.token || cloudState.refreshToken)}
            coinDcxLiveStatus={coinDcxLiveStatus}
            coinDcxLiveAccount={coinDcxLiveAccount}
            coinDcxLiveLoading={coinDcxLiveLoading}
            exitingCoinDcxPositionIds={exitingCoinDcxPositionIds}
            cancellingCoinDcxOrderIds={cancellingCoinDcxOrderIds}
            updatingCoinDcxTpSlIds={updatingCoinDcxTpSlIds}
            deviceIntegrityBlocked={Boolean(deviceIntegrity && (!deviceIntegrity.ok || deviceIntegrity.liveTradingBlocked))}
            deviceIntegrityReasons={deviceIntegrity?.reasons}
            onRefreshCoinDcxLive={handleRefreshCoinDcxLiveVoid}
            onOpenCoinDcxConnect={handleOpenCoinDcxConnect}
            onExitCoinDcxPosition={handleExitCoinDcxPosition}
            onUpdateCoinDcxPositionTpSl={handleUpdateCoinDcxPositionTpSl}
            onCancelCoinDcxOrder={handleCancelCoinDcxOrder}
            onCoinDcxLiveVisibilityChange={setCoinDcxLiveTabVisible}
          />
        )}

        {!isDesktopWeb && !mobileFullscreen && mobilePrimaryTab === 'menu' && (
          <MobileMenuScreen
            palette={P}
            cloudState={cloudState}
            activeSymbol={activeSymbol.symbol}
            activeProvider={activeSymbol.provider}
            onSelectPaperTrading={() => {
              setMobilePrimaryTab('trade');
            }}
            onOpenScannerTab={(tab) => {
              triggerMobileHaptic('light', hapticsEnabled);
              setScannerInitialTab(tab);
              setMobilePrimaryTab('scanner');
            }}
            theme={appTheme}
            onChangeTheme={(nextTheme) => {
              triggerMobileHaptic('light', hapticsEnabled);
              setAppTheme(nextTheme);
            }}
            hapticsEnabled={hapticsEnabled}
            onToggleHaptics={() => setHapticsEnabled((v) => !v)}
            notificationsEnabled={notificationsEnabled}
            onRequestNotifications={() => {
              triggerMobileHaptic('light', hapticsEnabled);
              void requestMobileNotificationPermission().then((res) => {
                setNotificationsEnabled(res.granted);
                showToast(
                  res.granted
                    ? 'System price alert notifications enabled.'
                    : 'Enable notifications in Android Settings for alert banners.',
                  3_500,
                );
              });
            }}
            onTestAlertNotification={() => {
              alertAudioManager.playChime(alertSoundType);
              triggerMobileHaptic('success', hapticsEnabled);
              void Promise.all([
                showMobileAlertNotification({
                  title: `Insiderview Test Alert · ${activeSymbol.symbol}`,
                  body: `Alert channel active on ${activeSymbol.symbol} (${timeframe}) · Sound: ${getAlertSoundLabel(alertSoundType)}.`,
                  symbol: activeSymbol.symbol,
                }),
                (async () => {
                  const freshTok = await sharedCloudSyncClient.ensureFreshAccessToken();
                  if (!freshTok) return null;
                  return sendCloudTestPush({
                    serverUrl: cloudState.serverUrl || DEFAULT_CLOUD_SYNC_URL,
                    authToken: freshTok,
                  });
                })(),
              ]).then(([localOk, cloudRes]) => {
                if (cloudRes && cloudRes.ok && cloudRes.sent > 0) {
                  showToast(`Test tray alert + ${cloudRes.sent} FCM background push sent!`, 3_500);
                } else if (localOk) {
                  const cloudHint =
                    cloudRes && cloudRes.reason ? ` (Background FCM: ${cloudRes.reason})` : '';
                  showToast(`Test system notification dispatched${cloudHint}.`, 3_200);
                } else {
                  showToast('Allow notification permission first to receive tray alerts.', 3_000);
                }
              });
            }}
            telemetrySnapshot={getMobileTelemetrySnapshot()}
            appUpdate={allowSelfUpdate ? mobileAppUpdate : null}
            isCheckingUpdate={allowSelfUpdate ? isCheckingMobileUpdate : false}
            onCheckForUpdates={
              allowSelfUpdate
                ? () => {
                    triggerMobileHaptic('light', hapticsEnabled);
                    setIsCheckingMobileUpdate(true);
                    void checkForMobileAppUpdate({
                      currentVersion: nativeVersionRef.current,
                      serverUrl: cloudState.serverUrl,
                      forceRefresh: true,
                    })
                      .then((res) => {
                        if (shouldReplaceDiscoveredUpdate(mobileAppUpdateRef.current, res)) {
                          mobileAppUpdateRef.current = res;
                          setMobileAppUpdate(res);
                        }
                        if (res.status === 'update-available' && res.latestVersion) {
                          dismissedUpdateVersionRef.current = null;
                          setUpdateModalOpen(true);
                          showToast(`Update v${res.latestVersion} is ready to install!`, 4_000);
                        } else if (res.status === 'up-to-date') {
                          showToast(`You are on the latest version (v${res.currentVersion}).`, 2_800);
                        } else if (res.error) {
                          showToast(`Update check failed: ${res.error}`, 3_500);
                        }
                      })
                      .finally(() => setIsCheckingMobileUpdate(false));
                  }
                : undefined
            }
            onInstallAppUpdate={allowSelfUpdate ? handleDirectInAppUpdate : undefined}
            drawingsCount={drawings.length}
            indicatorsCount={indicators.length}
            alertsCount={alerts.length}
            favoritesCount={favorites.length}
            onSignOut={handleSignOut}
            onSignOutAllDevices={handleSignOutAllDevices}
            allowCoinDcxRealTrading={allowCoinDcxRealTrading}
            coinDcxLiveStatus={coinDcxLiveStatus}
            onOpenCoinDcxConnect={() => setCoinDcxConnectModalOpen(true)}
            biometricAvailable={biometricStatus.available}
            biometricAppLockEnabled={biometricAppLockEnabled}
            onToggleBiometricAppLock={() => void handleToggleBiometricAppLock()}
            biometricOrderLockEnabled={biometricOrderLockEnabled}
            onToggleBiometricOrderLock={() => void handleToggleBiometricOrderLock()}
            hardwareKeystoreActive={isNativeSecureVaultAvailable()}
            screenPrivacyEnabled={screenPrivacyEnabled}
            onToggleScreenPrivacy={() => void handleToggleScreenPrivacy()}
            deviceIntegrity={deviceIntegrity}
            onSensitiveModalChange={setMenuSensitiveModalOpen}
            onAccountDeleted={() => {
              try {
                localStorage.removeItem(LOCAL_MOBILE_STATE_KEY);
              } catch {
                // Non-fatal
              }
              handleSignOut();
              showToast('Your account and all cloud data have been permanently deleted.', 4_500);
            }}
            onManualRetrySync={() => {
              void runCloudSync({ fullPull: true });
            }}
          />
        )}

        <MobileDesktopLeftDrawingRail ctx={viewCtx} />


        {/* 2. CENTER FULL-BLEED 60 FPS CHART STAGE + PAPER TRADING DRAWER */}
        <div
          style={{
            flex: 1,
            display: isDesktopWeb || mobileFullscreen || mobilePrimaryTab === 'chart' ? 'flex' : 'none',
            flexDirection: 'column',
            minWidth: 0,
            overflow: 'hidden',
          }}
        >
          <main ref={chartMainRef} style={{ flex: 1, position: 'relative', overflow: 'hidden', minHeight: 220 }}>

            <MobileChartTopAndDrawingHud ctx={viewCtx} />


            <div
              ref={chartHostRef}
              data-testid="mobile-chart-host"
              onPointerDown={() => {
                if (selectedDrawingId !== null || drawingSettingsOpen || drawingAlertModalOpen) {
                  setSelectedDrawingId(null);
                  setDrawingSettingsOpen(false);
                  setDrawingAlertModalOpen(false);
                  chartTouchTapRef.current.lastTapMs = 0;
                  chartTouchTapRef.current.dismissedDrawingAtMs = Date.now();
                }
              }}
              onMouseDown={() => {
                if (selectedDrawingId !== null || drawingSettingsOpen || drawingAlertModalOpen) {
                  setSelectedDrawingId(null);
                  setDrawingSettingsOpen(false);
                  setDrawingAlertModalOpen(false);
                  chartTouchTapRef.current.lastTapMs = 0;
                  chartTouchTapRef.current.dismissedDrawingAtMs = Date.now();
                }
              }}
              onTouchStart={(e) => {
                if (selectedDrawingId !== null || drawingSettingsOpen || drawingAlertModalOpen) {
                  setSelectedDrawingId(null);
                  setDrawingSettingsOpen(false);
                  setDrawingAlertModalOpen(false);
                  chartTouchTapRef.current.moved = true;
                  chartTouchTapRef.current.lastTapMs = 0;
                  chartTouchTapRef.current.dismissedDrawingAtMs = Date.now();
                  return;
                }
                if (e.touches.length !== 1 || (activeTool !== 'cursor' && activeTool !== 'crosshair')) {
                  chartTouchTapRef.current.moved = true;
                  chartTouchTapRef.current.lastTapMs = 0;
                  return;
                }
                const t = e.touches[0];
                chartTouchTapRef.current.startX = t.clientX;
                chartTouchTapRef.current.startY = t.clientY;
                chartTouchTapRef.current.moved = false;
              }}
              onTouchMove={(e) => {
                if (e.touches.length !== 1) {
                  chartTouchTapRef.current.moved = true;
                  chartTouchTapRef.current.lastTapMs = 0;
                  return;
                }
                const t = e.touches[0];
                if (
                  Math.hypot(t.clientX - chartTouchTapRef.current.startX, t.clientY - chartTouchTapRef.current.startY) >
                  14
                ) {
                  chartTouchTapRef.current.moved = true;
                }
              }}
              onTouchCancel={() => {
                chartTouchTapRef.current.moved = true;
                chartTouchTapRef.current.lastTapMs = 0;
              }}
              onTouchEnd={() => {
                const st = chartTouchTapRef.current;
                if (st.moved || (activeTool !== 'cursor' && activeTool !== 'crosshair')) return;
                if (Date.now() - st.dismissedDrawingAtMs < 380) {
                  st.lastTapMs = 0;
                  return;
                }
                const host = chartHostRef.current;
                const ctrl = controllerRef.current;
                if (host && ctrl) {
                  const rect = host.getBoundingClientRect();
                  const bounds = ctrl.getPlotAreaBounds();
                  const relX = st.startX - rect.left;
                  const relY = st.startY - rect.top;
                  const onPriceScale =
                    bounds.width > 60 &&
                    (relX >= bounds.left + bounds.width - 14 || (bounds.left > 14 && relX <= bounds.left + 14));
                  const belowTimeAxis = bounds.height > 40 && relY >= bounds.top + bounds.height;
                  if (onPriceScale || belowTimeAxis) {
                    st.lastTapMs = 0;
                    return;
                  }
                }
                const now = Date.now();
                if (
                  st.lastTapMs > 0 &&
                  now - st.lastTapMs < 340 &&
                  Math.hypot(st.startX - st.lastTapX, st.startY - st.lastTapY) < 34
                ) {
                  st.lastTapMs = 0;
                  st.lastOpenedMs = now;
                  triggerMobileHaptic('light', hapticsEnabled);
                  setCandleSettingsOpen(true);
                } else {
                  st.lastTapMs = now;
                  st.lastTapX = st.startX;
                  st.lastTapY = st.startY;
                }
              }}
              onDoubleClick={(e) => {
                if (activeTool !== 'cursor' && activeTool !== 'crosshair') return;
                if (Date.now() - chartTouchTapRef.current.lastOpenedMs < 380) return;
                if (Date.now() - chartTouchTapRef.current.dismissedDrawingAtMs < 380) return;
                const host = chartHostRef.current;
                const ctrl = controllerRef.current;
                if (host && ctrl) {
                  const rect = host.getBoundingClientRect();
                  const bounds = ctrl.getPlotAreaBounds();
                  const relX = e.clientX - rect.left;
                  const relY = e.clientY - rect.top;
                  const onPriceScale =
                    rect.width > 60 &&
                    bounds.width > 60 &&
                    (relX >= bounds.left + bounds.width - 14 || (bounds.left > 14 && relX <= bounds.left + 14));
                  const belowTimeAxis = rect.height > 40 && bounds.height > 40 && relY >= bounds.top + bounds.height;
                  if (onPriceScale || belowTimeAxis) return;
                }
                triggerMobileHaptic('light', hapticsEnabled);
                setCandleSettingsOpen(true);
              }}
              style={{ width: '100%', height: '100%', touchAction: 'none', contain: 'strict' }}
            />

            {/* Isolated Desktop-Parity Live Candle Closure Countdown Timer Badge (live seconds, pixel-locked to right-corner price pill, paused offline) */}
            <MobileCandleCountdownBadge
              controller={chartController}
              timeframe={timeframe}
              symbol={activeSymbol}
              latestBar={latestBar}
              liveQuotePrice={liveQuotePrice}
              chartType={chartType}
              isOnline={isOnline}
              chartHostRef={chartHostRef}
              green={chartSettings.bullishColor || P.green}
              red={chartSettings.bearishColor || P.red}
              scaleTextSize={chartSettings.scaleTextSize}
              priceScalePosition={chartSettings.priceScalePosition}
            />

            {/* Floating Bottom Arrow to Jump Back to Current Price when Scrolled Far into History */}
            <MobileScrollToLatestButton
              controller={chartController}
              candlesCount={candles.length}
              instrumentId={activeSymbol.id}
              timeframe={timeframe}
              chartHostRef={chartHostRef}
              hapticsEnabled={hapticsEnabled}
              surface={P.surface}
              borderStrong={P.borderStrong}
              textStrong={P.textStrong}
            />

            {/* Chart-Synchronized 60-FPS Volume Profile Suite (Lazy-mounted when any VP mode is enabled) */}
            {activeProfileOnlyCount > 0 && (
              <MobileErrorBoundary sectionName="Volume Profile">
                <Suspense fallback={null}>
                  <LazyMobileVolumeProfileOverlay
                    controller={chartController}
                    candles={candles}
                    config={vpConfig}
                    pricePrecision={activeSymbol.pricePrecision}
                    provider={activeSymbol.provider}
                  />
                </Suspense>
              </MobileErrorBoundary>
            )}

            {/* Mobile Parity Overlays: Period Separators Matrix + HTF Candles + Economic News */}
            {activeChartExtrasOnlyCount > 0 && (
              <MobileErrorBoundary sectionName="Chart Overlays">
                <Suspense fallback={null}>
                  <LazyMobileChartExtrasOverlay
                    controller={chartController}
                    candles={candles}
                    timeframe={timeframe}
                    activeSymbol={activeSymbol}
                    chartSettings={chartSettings}
                    cloudWorkerUrl={effectiveWorkerUrl}
                    isLight={isLight}
                    isOnline={isOnline}
                  />
                </Suspense>
              </MobileErrorBoundary>
            )}

            {/* Mobile Institutional Big Trade Bubbles (Tier 1 Real Orderflow / Tier 2 OHLC Effort + Touch Inspector) */}
            {activeVolumeBubbles && (
              <MobileErrorBoundary sectionName="Big Trade Bubbles">
                <Suspense fallback={null}>
                  <LazyMobileVolumeBubbleOverlay
                    controller={chartController}
                    candles={candles}
                    activeSymbol={activeSymbol}
                    timeframe={timeframe}
                    settings={volumeBubbleSettings}
                    appTheme={appTheme}
                  />
                </Suspense>
              </MobileErrorBoundary>
            )}

            {/* Mobile Orderflow Parity: Auto-LOD Footprint Overlay */}
            {activeOrderflowOverlay && (
              <MobileErrorBoundary sectionName="Orderflow">
                <Suspense fallback={null}>
                  <LazyMobileOrderflowOverlay
                    controller={chartController}
                    candles={candles}
                    instrumentId={activeSymbol.id}
                    symbol={activeSymbol.symbol}
                    provider={activeSymbol.provider}
                    timeframe={timeframe}
                    showFootprint={vpConfig.footprint}
                    showHvnProfile={Boolean(vpConfig.hvnProfile)}
                    showImbalanceLevels={Boolean(vpConfig.imbalanceLevels)}
                    showHeavyAbsorption={Boolean(vpConfig.heavyAbsorption)}
                    isLight={isLight}
                    pricePrecision={activeSymbol.pricePrecision}
                  />
                </Suspense>
              </MobileErrorBoundary>
            )}

            {/* Quick Buy / Sell bar moved to chart top-left overlay stack */}


            <MobileFullscreenLandscapeHud ctx={viewCtx} />

            {/* MetaTrader 5-Style Interactive Limit Order, Pending Order & Open Position SL/TP Chart Lines */}
            <MobileOrderLinesOverlay
              controller={chartController}
              activeSymbol={activeSymbol}
              livePrice={displayPrice}
              orderQty={mobileOrderQty}
              sizing={activeOrderSizing}
              quotes={watchlistQuotes}
              hapticsEnabled={hapticsEnabled}
              draftPlan={draftOrderPlan}
              onUpdateDraftPlan={setDraftOrderPlan}
              onConfirmDraftPlan={handleConfirmDraftOrderPlan}
              pendingOrders={isCoinDcxLiveActiveOnChart ? emptyPendingOrdersRef.current : pendingOrders}
              onUpdatePendingOrder={handleUpdatePendingOrder}
              onCancelPendingOrder={handleCancelPendingOrder}
              openPositions={isCoinDcxLiveActiveOnChart ? liveCoinDcxChartPositions : paperPositions}
              onUpdatePositionSlTp={handleChartUpdatePositionSlTp}
              onClosePosition={handleChartClosePosition}
              activeFuturesLeverage={isActiveCoinDcxFuturesChart ? activeCoinDcxScriptPref.leverage : null}
              activeFuturesMarginMode={isCoinDcxLiveActiveOnChart ? activeCoinDcxScriptPref.marginMode : 'isolated'}
              onOpenFuturesLeveragePicker={
                isActiveCoinDcxFuturesChart ? handleOpenCoinDcxLeveragePicker : undefined
              }
            />

            <MobileDrawingOverlay
              controller={chartController}
              instrumentId={activeSymbol.id}
              symbol={activeSymbol.symbol}
              drawings={drawingsHidden ? [] : drawings}
              candles={candles}
              timeframe={timeframe}
              activeTool={activeTool}
              pricePrecision={activeSymbol.pricePrecision}
              onAddDrawing={handleAddDrawing}
              onUpdateDrawing={handleUpdateDrawing}
              onSelectDrawing={setSelectedDrawingId}
              onOpenDrawingSettings={(id) => {
                setSelectedDrawingId(id);
                setDrawingSettingsOpen(true);
              }}
              selectedDrawingId={selectedDrawingId}
              alertDrawingIds={alertDrawingIds}
            />
          </main>


          <MobileDesktopPaperDrawer ctx={viewCtx} />

        </div>


        <MobileDesktopRightDock ctx={viewCtx} />

      </div>


      <MobileBottomNavigationAndSheets ctx={viewCtx} />

      <MobileWorkspaceModals ctx={viewCtx} />

      <MobileDrawingSettingsModal
        open={drawingSettingsOpen}
        drawing={selectedDrawing}
        palette={P}
        onUpdate={handleUpdateDrawing}
        onDelete={(id) => {
          handleDeleteDrawing(id);
          setDrawingSettingsOpen(false);
        }}
        onClose={() => setDrawingSettingsOpen(false)}
        onBackdropClose={() => {
          setDrawingSettingsOpen(false);
          setSelectedDrawingId(null);
        }}
        hasLinkedAlert={selectedDrawingAlert?.status === 'ACTIVE'}
        onOpenAlert={() => {
          setDrawingSettingsOpen(false);
          setDrawingAlertModalOpen(true);
        }}
      />

      <MobileDrawingAlertModal
        open={drawingAlertModalOpen}
        drawing={selectedDrawing}
        symbol={activeSymbol.symbol}
        pricePrecision={activeSymbol.pricePrecision}
        livePrice={displayPrice}
        existingAlert={selectedDrawingAlert}
        palette={P}
        onSave={handleSaveDrawingAlert}
        onDeleteAlert={handleDeleteAlert}
        onClose={() => setDrawingAlertModalOpen(false)}
        onBackdropClose={() => {
          setDrawingAlertModalOpen(false);
          setSelectedDrawingId(null);
        }}
      />

      <MobileCandleSettingsModal
        open={candleSettingsOpen}
        settings={chartSettings}
        palette={P}
        onChange={updateChartSettings}
        onReset={() => updateChartSettings({ ...DEFAULT_CHART_SETTINGS })}
        onClose={() => setCandleSettingsOpen(false)}
      />

      {/* ==================== AUTOMATIC IN-APP UPDATE BANNER (DIRECT BUILDS ONLY, WHEN MODAL DISMISSED) ==================== */}
      {allowSelfUpdate &&
        mobileAppUpdate?.status === 'update-available' &&
        mobileAppUpdate.latestVersion &&
        (!isNativeCapacitorApp() || Boolean(mobileAppUpdate.apkDownloadUrl)) &&
        !updateModalOpen &&
        !mobileFullscreen && (
          <button
            type="button"
            data-testid="mobile-update-banner"
            onClick={() => {
              triggerMobileHaptic('light', hapticsEnabled);
              setUpdateModalOpen(true);
            }}
            style={{
              position: 'fixed',
              bottom: mobilePrimaryTab === 'chart'
                ? 'calc(102px + env(safe-area-inset-bottom, 0px))'
                : 'calc(64px + env(safe-area-inset-bottom, 0px))',
              left: 12,
              right: 12,
              zIndex: 68,
              padding: '9px 12px',
              borderRadius: 11,
              border: `1px solid ${P.accent}`,
              backgroundColor: P.surface,
              color: P.textStrong,
              boxShadow: '0 10px 28px rgba(0, 0, 0, 0.42)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              cursor: 'pointer',
              textAlign: 'left',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
              <span
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 999,
                  backgroundColor: P.green,
                  flexShrink: 0,
                }}
              />
              <span style={{ fontSize: 12, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                New Update v{mobileAppUpdate.latestVersion} ready
              </span>
            </div>
            <span
              style={{
                padding: '4px 10px',
                borderRadius: 7,
                backgroundColor: P.accent,
                color: '#FFFFFF',
                fontSize: 11,
                fontWeight: 800,
                flexShrink: 0,
              }}
            >
              Update
            </span>
          </button>
        )}

      {/* ==================== AUTOMATIC IN-APP UPDATE POPUP + DIRECT INSTALLER (DIRECT BUILDS ONLY) ==================== */}
      {allowSelfUpdate && updateModalOpen && mobileAppUpdate?.status === 'update-available' && mobileAppUpdate.latestVersion && (
        <div
          data-testid="mobile-update-popup"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 95,
            backgroundColor: 'rgba(6, 10, 18, 0.72)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
        >
          <div
            style={{
              width: '100%',
              maxWidth: 360,
              borderRadius: 16,
              backgroundColor: P.surface,
              border: `1px solid ${P.borderStrong}`,
              padding: 18,
              boxShadow: '0 22px 54px rgba(0, 0, 0, 0.55)',
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
              <div>
                <div
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '2px 8px',
                    borderRadius: 999,
                    backgroundColor: P.accentSoft,
                    color: P.accentText,
                    fontSize: 10,
                    fontWeight: 800,
                    letterSpacing: '0.03em',
                    marginBottom: 6,
                  }}
                >
                  NEW UPDATE AVAILABLE
                </div>
                <div style={{ fontSize: 16, fontWeight: 800, color: P.textStrong }}>
                  Insiderview v{mobileAppUpdate.latestVersion}
                </div>
                <div style={{ fontSize: 11.5, color: P.muted, marginTop: 2 }}>
                  Current: v{mobileAppUpdate.currentVersion}
                  {mobileAppUpdate.apkSizeBytes > 0
                    ? ` · ${(mobileAppUpdate.apkSizeBytes / (1024 * 1024)).toFixed(1)} MB`
                    : ''}
                </div>
              </div>
              {updateDownloadState?.stage !== 'downloading' && (
                <button
                  type="button"
                  aria-label="Dismiss update popup"
                  onClick={() => {
                    dismissedUpdateVersionRef.current = mobileAppUpdate.latestVersion;
                    setUpdateModalOpen(false);
                  }}
                  style={{
                    width: 28,
                    height: 28,
                    borderRadius: 8,
                    border: `1px solid ${P.border}`,
                    backgroundColor: P.surfaceAlt,
                    color: P.muted,
                    display: 'grid',
                    placeItems: 'center',
                    cursor: 'pointer',
                  }}
                >
                  <X size={14} />
                </button>
              )}
            </div>

            <div
              style={{
                padding: '9px 11px',
                borderRadius: 10,
                backgroundColor: P.inputBg,
                border: `1px solid ${P.border}`,
                fontSize: 11.5,
                lineHeight: 1.5,
                color: P.text,
              }}
            >
              Downloads directly inside the app (no File Manager clutter) and launches instant in-place update while keeping your login &amp; charts safe.
            </div>

            {updateDownloadState && updateDownloadState.stage !== 'idle' && (
              <div
                data-testid="mobile-update-progress"
                style={{ display: 'flex', flexDirection: 'column', gap: 6 }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, fontWeight: 700 }}>
                  <span
                    style={{
                      color:
                        updateDownloadState.stage === 'error'
                          ? P.red
                          : updateDownloadState.stage === 'permission_required'
                            ? '#F59E0B'
                            : P.accentText,
                    }}
                  >
                    {updateDownloadState.stage === 'downloading'
                      ? 'Downloading update in-app…'
                      : updateDownloadState.stage === 'verifying'
                        ? 'Verifying package signature…'
                        : updateDownloadState.stage === 'permission_required'
                          ? 'One-time permission needed: Allow Install'
                          : updateDownloadState.stage === 'installing'
                            ? 'Opening Android installer…'
                            : updateDownloadState.error || 'Update failed'}
                  </span>
                  {(updateDownloadState.stage === 'downloading' || updateDownloadState.stage === 'verifying') && (
                    <span style={{ color: P.textStrong, fontVariantNumeric: 'tabular-nums' }}>
                      {updateDownloadState.progress}%
                    </span>
                  )}
                </div>

                {(updateDownloadState.stage === 'downloading' ||
                  updateDownloadState.stage === 'verifying' ||
                  updateDownloadState.stage === 'installing') && (
                  <div
                    style={{
                      height: 7,
                      borderRadius: 999,
                      backgroundColor: P.surfaceAlt,
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        width: `${Math.max(4, updateDownloadState.progress)}%`,
                        height: '100%',
                        backgroundColor: updateDownloadState.stage === 'installing' ? P.green : P.accent,
                        transition: 'width 150ms linear',
                      }}
                    />
                  </div>
                )}

                {updateDownloadState.stage === 'downloading' && updateDownloadState.downloadedBytes > 0 && (
                  <div style={{ fontSize: 10.5, color: P.muted, fontVariantNumeric: 'tabular-nums' }}>
                    {(updateDownloadState.downloadedBytes / (1024 * 1024)).toFixed(1)} MB
                    {updateDownloadState.totalBytes > 0
                      ? ` / ${(updateDownloadState.totalBytes / (1024 * 1024)).toFixed(1)} MB`
                      : ''}
                  </div>
                )}
              </div>
            )}

            <div style={{ display: 'flex', gap: 8, marginTop: 2 }}>
              {updateDownloadState?.stage === 'permission_required' ? (
                <>
                  <button
                    type="button"
                    data-testid="mobile-update-allow-install-btn"
                    onClick={() => {
                      triggerMobileHaptic('light', hapticsEnabled);
                      void openNativeInstallPermissionSettings();
                    }}
                    style={{
                      flex: 1,
                      height: 40,
                      borderRadius: 10,
                      border: 'none',
                      backgroundColor: P.accent,
                      color: '#FFFFFF',
                      fontSize: 12.5,
                      fontWeight: 800,
                      cursor: 'pointer',
                    }}
                  >
                    Allow Install Permission
                  </button>
                  <button
                    type="button"
                    data-testid="mobile-update-install-cached-btn"
                    onClick={() => {
                      triggerMobileHaptic('success', hapticsEnabled);
                      void installCachedNativeApk(
                        mobileAppUpdate.latestVersion || undefined,
                        latestUpdateSha256Ref.current || mobileAppUpdate.apkSha256 || undefined,
                        {
                          sha256Url: mobileAppUpdate.apkSha256Url,
                          apkFileName: mobileAppUpdate.apkFileName,
                        },
                      ).then((res) => {
                        if (res.ok) {
                          setUpdateDownloadState({
                            stage: 'installing',
                            progress: 100,
                            downloadedBytes: 0,
                            totalBytes: 0,
                          });
                        } else if (res.stage === 'not_cached') {
                          handleDirectInAppUpdate();
                        } else if (res.stage === 'error' && res.error) {
                          setUpdateDownloadState({
                            stage: 'error',
                            progress: 0,
                            downloadedBytes: 0,
                            totalBytes: 0,
                            error: res.error,
                          });
                        }
                      });
                    }}
                    style={{
                      height: 40,
                      padding: '0 14px',
                      borderRadius: 10,
                      border: `1px solid ${P.green}`,
                      backgroundColor: 'rgba(16, 185, 129, 0.14)',
                      color: P.green,
                      fontSize: 12.5,
                      fontWeight: 800,
                      cursor: 'pointer',
                    }}
                  >
                    Install
                  </button>
                </>
              ) : (
                <>
                  {updateDownloadState?.stage !== 'downloading' && (
                    <button
                      type="button"
                      data-testid="mobile-update-later-btn"
                      onClick={() => {
                        dismissedUpdateVersionRef.current = mobileAppUpdate.latestVersion;
                        setUpdateModalOpen(false);
                      }}
                      style={{
                        height: 40,
                        padding: '0 16px',
                        borderRadius: 10,
                        border: `1px solid ${P.borderStrong}`,
                        backgroundColor: P.surfaceAlt,
                        color: P.text,
                        fontSize: 12.5,
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      Later
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="mobile-update-now-btn"
                    disabled={
                      updateDownloadState?.stage === 'downloading' ||
                      updateDownloadState?.stage === 'verifying'
                    }
                    onClick={handleDirectInAppUpdate}
                    style={{
                      flex: 1,
                      height: 40,
                      borderRadius: 10,
                      border: 'none',
                      backgroundColor:
                        updateDownloadState?.stage === 'downloading' ||
                        updateDownloadState?.stage === 'verifying'
                          ? P.surfaceAlt
                          : P.accent,
                      color:
                        updateDownloadState?.stage === 'downloading' ||
                        updateDownloadState?.stage === 'verifying'
                          ? P.muted
                          : '#FFFFFF',
                      fontSize: 13,
                      fontWeight: 800,
                      cursor:
                        updateDownloadState?.stage === 'downloading' ||
                        updateDownloadState?.stage === 'verifying'
                          ? 'wait'
                          : 'pointer',
                    }}
                  >
                    {updateDownloadState?.stage === 'downloading'
                      ? `Downloading ${updateDownloadState.progress}%…`
                      : updateDownloadState?.stage === 'verifying'
                        ? 'Verifying…'
                        : updateDownloadState?.stage === 'error'
                          ? 'Retry Update'
                          : 'Update Now'}
                  </button>
                  {updateDownloadState?.stage === 'error' &&
                    (mobileAppUpdate.releaseUrl || mobileAppUpdate.apkDownloadUrl) && (
                      <button
                        type="button"
                        data-testid="mobile-update-browser-btn"
                        onClick={() => {
                          triggerMobileHaptic('light', hapticsEnabled);
                          const fallbackUrl = mobileAppUpdate.releaseUrl || mobileAppUpdate.apkDownloadUrl;
                          if (fallbackUrl) {
                            void openNativeExternalBrowser(fallbackUrl);
                          }
                        }}
                        style={{
                          height: 40,
                          padding: '0 12px',
                          borderRadius: 10,
                          border: `1px solid ${P.borderStrong}`,
                          backgroundColor: P.surfaceAlt,
                          color: P.textStrong,
                          fontSize: 12,
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        Browser
                      </button>
                    )}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      <MobileOptionDepthSheetHost ctx={viewCtx} />

      {/* ==================== CHART SNAPSHOT SHARE / SAVE TO GALLERY SHEET ==================== */}
      {chartShareSheet && (
        <div
          data-testid="mobile-chart-share-sheet"
          role="dialog"
          aria-modal="true"
          aria-label="Chart Snapshot"
          onClick={() => {
            if (!chartShareActionBusy) setChartShareSheet(null);
          }}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9999,
            backgroundColor: 'rgba(2, 6, 23, 0.72)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'flex-end',
            justifyContent: 'center',
            padding: 12,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: 440,
              maxHeight: '92dvh',
              overflowY: 'auto',
              borderRadius: 16,
              border: `1px solid ${P.borderStrong}`,
              backgroundColor: P.surface,
              boxShadow: '0 24px 64px rgba(0, 0, 0, 0.55)',
              padding: 14,
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                <span
                  style={{
                    fontSize: 14,
                    fontWeight: 800,
                    color: P.textStrong,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {chartShareSheet.title}
                </span>
                <span style={{ fontSize: 11, color: P.muted }}>
                  {chartShareSheet.drawingsRenderedCount > 0 || chartShareSheet.tradingLevelsRenderedCount > 0
                    ? `${chartShareSheet.drawingsRenderedCount} drawings · ${chartShareSheet.tradingLevelsRenderedCount} trading levels`
                    : 'HiDPI Chart Snapshot ready'}
                </span>
              </div>
              <button
                type="button"
                aria-label="Close Chart Share"
                disabled={Boolean(chartShareActionBusy)}
                onClick={() => setChartShareSheet(null)}
                style={{
                  width: 30,
                  height: 30,
                  borderRadius: 8,
                  border: `1px solid ${P.borderStrong}`,
                  backgroundColor: P.surfaceAlt,
                  color: P.muted,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                  flexShrink: 0,
                }}
              >
                <X size={15} />
              </button>
            </div>

            <div
              style={{
                width: '100%',
                borderRadius: 10,
                overflow: 'hidden',
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.bg,
                maxHeight: '42dvh',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <img
                src={chartShareSheet.dataUrl}
                alt={chartShareSheet.title}
                style={{
                  width: '100%',
                  maxHeight: '42dvh',
                  objectFit: 'contain',
                  display: 'block',
                }}
              />
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <button
                type="button"
                data-testid="mobile-share-save-gallery-btn"
                disabled={Boolean(chartShareActionBusy)}
                onClick={() => void handleSaveChartToGallery()}
                style={{
                  height: 44,
                  borderRadius: 11,
                  border: `1px solid ${P.borderStrong}`,
                  backgroundColor: P.surfaceAlt,
                  color: P.textStrong,
                  fontSize: 13,
                  fontWeight: 800,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 7,
                  cursor: chartShareActionBusy ? 'wait' : 'pointer',
                  opacity: chartShareActionBusy && chartShareActionBusy !== 'gallery' ? 0.55 : 1,
                }}
              >
                <Download size={15} />
                <span>{chartShareActionBusy === 'gallery' ? 'Saving…' : 'Save to Gallery'}</span>
              </button>
              <button
                type="button"
                data-testid="mobile-share-send-btn"
                disabled={Boolean(chartShareActionBusy)}
                onClick={() => void handleConfirmShareChart()}
                style={{
                  height: 44,
                  borderRadius: 11,
                  border: 'none',
                  backgroundColor: P.accent,
                  color: '#FFFFFF',
                  fontSize: 13,
                  fontWeight: 800,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 7,
                  cursor: chartShareActionBusy ? 'wait' : 'pointer',
                  opacity: chartShareActionBusy && chartShareActionBusy !== 'share' ? 0.55 : 1,
                }}
              >
                <Share2 size={15} />
                <span>{chartShareActionBusy === 'share' ? 'Opening…' : 'Share Chart'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== PER-SCRIPT COINDCX FUTURES LEVERAGE PICKER (LIVE + PAPER + LIMIT LINES) ==================== */}
      {coinDcxLeveragePickerOpen && isActiveCoinDcxFuturesChart && (
        <MobileCoinDcxLeveragePickerModal
          open
          palette={P}
          symbol={activeSymbol.symbol}
          pair={matchedActiveCoinDcxFuturesSpec?.pair || activeSymbol.providerPair || activeSymbol.symbol}
          spec={matchedActiveCoinDcxFuturesSpec}
          loadingSpec={activeCoinDcxSpecLoading}
          workerUrl={cloudState.serverUrl || DEFAULT_CLOUD_SYNC_URL}
          side={draftOrderPlan?.side === 'SHORT' ? 'SELL' : 'BUY'}
          leverage={activeCoinDcxScriptPref.leverage}
          marginCurrency={activeCoinDcxScriptPref.marginCurrency}
          marginMode={activeCoinDcxScriptPref.marginMode}
          showMarginSelectors={allowCoinDcxRealTrading && Boolean(coinDcxLiveStatus?.connected)}
          savedScriptLeverages={savedCoinDcxLeverageSummaries}
          onApply={handleApplyCoinDcxLeveragePicker}
          onClose={handleCloseCoinDcxLeveragePicker}
        />
      )}

      {/* ==================== COINDCX REAL TRADING API CONNECT & ORDER CONFIRM MODALS ==================== */}
      {allowCoinDcxRealTrading && (
        <>
          {coinDcxConnectModalOpen && (
            <MobileCoinDcxConnectModal
              open
              palette={P}
              workerUrl={cloudState.serverUrl || DEFAULT_CLOUD_SYNC_URL}
              authToken={cloudState.token}
              status={coinDcxLiveStatus}
              hapticsEnabled={hapticsEnabled}
              deviceIntegrityBlocked={Boolean(deviceIntegrity && (!deviceIntegrity.ok || deviceIntegrity.liveTradingBlocked))}
              deviceIntegrityReasons={deviceIntegrity?.reasons}
              onBusyChange={(b) => {
                coinDcxConnectBusyRef.current = b;
              }}
              onUpdated={handleCoinDcxStatusUpdated}
              onClose={handleCloseCoinDcxConnect}
            />
          )}
          {pendingCoinDcxConfirm && (
            <MobileCoinDcxOrderConfirmModal
              request={pendingCoinDcxConfirm}
              palette={P}
              workerUrl={cloudState.serverUrl || DEFAULT_CLOUD_SYNC_URL}
              authToken={cloudState.token}
              account={coinDcxLiveAccount}
              defaultMarginCurrency={activeCoinDcxScriptPref.marginCurrency}
              defaultLeverage={activeCoinDcxScriptPref.leverage}
              defaultMarginMode={activeCoinDcxScriptPref.marginMode}
              initialSpec={
                pendingCoinDcxConfirm.marketType === 'FUTURES' &&
                matchedActiveCoinDcxFuturesSpec &&
                matchedActiveCoinDcxFuturesSpec.symbol.toUpperCase() ===
                  pendingCoinDcxConfirm.symbol.replace(/^COINDCX_FUTURES:/i, '').toUpperCase()
                  ? matchedActiveCoinDcxFuturesSpec
                  : null
              }
              savedScriptLeverages={savedCoinDcxLeverageSummaries}
              onLeveragePrefsChange={saveCoinDcxScriptLeveragePref}
              closeNestedPickerRef={closeNestedCoinDcxPickerRef}
              submitting={coinDcxSubmittingOrder}
              onConfirm={handleExecuteConfirmedCoinDcxOrder}
              onClose={handleCloseCoinDcxOrderConfirm}
            />
          )}
        </>
      )}
    </div>
  );
};
