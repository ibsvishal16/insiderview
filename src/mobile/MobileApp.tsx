import React, { Suspense, lazy, memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BarChart3,
  Bell,
  Briefcase,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ChevronsRight,
  Cloud,
  CloudOff,
  Eye,
  EyeOff,
  Fingerprint,
  Flame,
  GripVertical,
  History,
  Layers,
  List,
  ListTree,
  Lock,
  LogOut,
  Maximize2,
  Menu,
  Minimize2,
  Minus,
  Moon,
  PanelRight,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Share2,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
  Trash2,
  TrendingUp,
  Undo2,
  Unlock,
  Volume2,
  WifiOff,
  X,
} from 'lucide-react';
import { CandlestickChartController } from '../chart-engine/CandlestickChartController';
import { DEFAULT_CHART_SETTINGS, sanitizeChartSettings } from '../chart-engine/chart-settings';
import { mergeCandlePreservingRange } from '../utils/candle-merge';
import {
  formatDrawingInstrumentBadge,
  getDrawingSummaryText,
  getDrawingToolLabel,
  type ChartDrawingObject,
} from '../chart-engine/drawing-tools';
import {
  DEFAULT_CLOUD_SYNC_URL,
  isSameInstrumentId,
  matchesInstrumentDrawing,
  normalizeInstrumentIdForSync,
  sharedCloudSyncClient,
  type CloudSyncLocalSnapshot,
  type CloudSyncState,
} from '../services/cloudSyncClient';
import {
  checkConditionTriggered,
  evaluateIndicatorAlertCondition,
  interpolateTrendlinePriceAtTime,
} from '../utils/alertEngine';
import {
  ALERT_SOUND_OPTIONS,
  alertAudioManager,
  getAlertSoundLabel,
  normalizeAlertSoundType,
} from '../utils/alert-audio';
import {
  MOBILE_CUSTOM_UNIT_OPTIONS,
  alignMobileCandleBucketOpenMs,
  formatMobileCandleCountdown,
  getMobileCandleCloseTimeMs,
  isMobileLiveTickPlausible,
  isMobileMarketOpen,
  isNseMarketOpenIst,
  loadSavedMobileCustomTimeframes,
  parseMobileCustomTimeframeInput,
  persistMobileCustomTimeframes,
  sanitizeAndAlignMobileCandles,
  sanitizeMobileCustomTimeframes,
  timeframeToMobileMs,
} from './mobileTimeframeAlign';
import type { TimeframeUnit } from '../utils/timeframe';
import {
  AVPToolIcon,
  AVWAPToolIcon,
  BrushToolIcon,
  CrosshairToolIcon,
  CursorToolIcon,
  DateRangeToolIcon,
  FibBarsToolIcon,
  FRVPToolIcon,
  HideDrawingsToolIcon,
  HLineToolIcon,
  HRayToolIcon,
  LongPositionToolIcon,
  PathToolIcon,
  PriceRangeToolIcon,
  RayToolIcon,
  RectangleToolIcon,
  ShortPositionToolIcon,
  TextToolIcon,
  TrendLineToolIcon,
  VLineToolIcon,
} from '../components/layout/DrawingToolIcons';
import type {
  AlertSoundType,
  AlertSourceKind,
  CanonicalCandle,
  ChartSettings,
  ChartType,
  CrosshairLegendData,
  IndicatorConfig,
  IndicatorMtfTimeframe,
  IndicatorTypeId,
  PriceAlertCondition,
  PriceAlertItem,
  PriceAlertTriggerMode,
  Timeframe,
  UserWatchlistCollection,
} from '../types/market';
import {
  MOBILE_DEFAULT_SYMBOLS,
  buildMobileOptionSymbolEntry,
  clearFailedQuoteCache,
  fetchMobileOhlcCandles,
  fetchWatchlistLiveQuotes,
  subscribeMobileLiveCandle,
  type MobileSymbolEntry,
  type WatchlistQuoteItem,
} from './mobileMarketFeed';
import { pruneRecordWithPriorityKeys, useMobileKeyboardVisible } from './mobileViewportGuard';
import {
  DEFAULT_GLOBAL_USD_BALANCE,
  DEFAULT_NSE_INR_BALANCE,
  PAPER_ACCOUNT_IDS,
  PAPER_ACCOUNT_META,
  buildMobileOptionInstrumentId,
  createDefaultPaperWallets,
  formatPaperCurrency,
  getIndianLotSize,
  getPaperAccountCurrency,
  getPaperAccountDefaultBalance,
  normalizePaperAccountId,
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
import { MobileOptionStrikeSheet } from './MobileOptionStrikeSheet';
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
import {
  resolveCoinDcxDynamicLeverageInfo,
  type CoinDcxInstrumentSpec,
} from '../services/trading/CoinDcxRealMath';
import type {
  MobileOptionLeg,
  MobileOptionStrikeRow,
  MobileOptionsProvider,
} from './MobileOptionChainScreen';
import { MobileDrawingOverlay, type MobileDrawingToolId } from './MobileDrawingOverlay';
import {
  MobileOrderLinesOverlay,
  computeDefaultOrderPlan,
  formatMobileOrderLotSummary,
  formatMobileOrderQtyDisplay,
  formatPendingOrderTypeLabel,
  getMobileSymbolOrderSizing,
  resolvePendingOrderType,
  stepMobileOrderQty,
  type MobileDraftOrderPlan,
  type MobilePendingOrder,
} from './MobileOrderLinesOverlay';
import {
  MobileCandleSettingsModal,
  MobileDrawingAlertModal,
  MobileDrawingSettingsModal,
} from './MobileSettingsModals';
import {
  DEFAULT_MOBILE_VP_CONFIG,
  type MobileVolumeProfileConfig,
} from './mobileVolumeProfileConfig';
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
const LazyMobileOptionChainScreen = lazy(() =>
  import('./MobileOptionChainScreen').then((m) => ({
    default: m.MobileOptionChainScreen,
  })),
);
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
  type MobileThemeMode,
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
  shareMobileChartSnapshot,
  showMobileAlertNotification,
  supportsNativeInAppApkUpdate,
  syncMobileStatusBarTheme,
  triggerMobileHaptic,
  type MobileApkUpdateProgress,
  type NativeBiometricStatus,
  type NativeDeviceIntegrityStatus,
} from './mobileNativeBridge';
import { captureMobileChartWithLevelsSnapshot } from './mobileChartSnapshot';
import {
  checkForMobileAppUpdate,
  resolveExpectedApkSha256,
  shouldReplaceDiscoveredUpdate,
  triggerWebAppReloadForUpdate,
  type MobileUpdateCheckResult,
} from './mobileAppUpdater';
import {
  getMobileTelemetrySnapshot,
  markMobileChartFirstRender,
  registerPushDeviceTokenWithCloud,
  sendCloudTestPush,
  unregisterPushDeviceTokenWithCloud,
} from './mobileTelemetry';
import {
  loadCachedWebCandles,
  mergeAndDedupeCandles,
  saveCachedWebCandles,
} from './webHistoryCache';

type BottomSheetTab = 'none' | 'draw' | 'indicators' | 'alerts' | 'objects';
type RightDockTab = 'watchlist' | 'alerts' | 'objects';
type WebTheme = MobileThemeMode;

type WebPaperPosition = MobilePaperPosition;

const MOBILE_TIMEFRAMES: readonly Timeframe[] = [
  '1m',
  '3m',
  '5m',
  '15m',
  '30m',
  '1h',
  '2h',
  '4h',
  '8h',
  '12h',
  '1D',
  '1W',
  '1M',
  '12M',
];

const MOBILE_CATALOG_CACHE_KEY = 'insiderview_mobile_catalog_v5';
const MOBILE_CATALOG_CACHE_TTL_MS = 30 * 60_000;

const ChartTypeGlyph: React.FC<{ type: ChartType; size?: number; color?: string }> = ({
  type,
  size = 15,
  color = 'currentColor',
}) => {
  if (type === 'hollow-candles') {
    return (
      <svg width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <line x1="5.5" y1="2" x2="5.5" y2="5" stroke={color} strokeWidth="1.5" strokeLinecap="round" />
        <rect x="3.5" y="5" width="4" height="7" rx="0.8" stroke={color} strokeWidth="1.5" />
        <line x1="5.5" y1="12" x2="5.5" y2="16" stroke={color} strokeWidth="1.5" strokeLinecap="round" />
        <line x1="12.5" y1="3" x2="12.5" y2="6.5" stroke={color} strokeWidth="1.5" strokeLinecap="round" />
        <rect x="10.5" y="6.5" width="4" height="6" rx="0.8" stroke={color} strokeWidth="1.5" />
        <line x1="12.5" y1="12.5" x2="12.5" y2="15.5" stroke={color} strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    );
  }
  if (type === 'heikin-ashi') {
    return (
      <svg width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <line x1="4.5" y1="7" x2="4.5" y2="15" stroke={color} strokeWidth="1.4" strokeLinecap="round" />
        <rect x="3" y="9" width="3" height="4.5" rx="0.7" fill={color} />
        <line x1="9" y1="4.5" x2="9" y2="12.5" stroke={color} strokeWidth="1.4" strokeLinecap="round" />
        <rect x="7.5" y="6" width="3" height="5" rx="0.7" fill={color} />
        <line x1="13.5" y1="2.5" x2="13.5" y2="10" stroke={color} strokeWidth="1.4" strokeLinecap="round" />
        <rect x="12" y="3.5" width="3" height="5" rx="0.7" fill={color} />
      </svg>
    );
  }
  if (type === 'renko') {
    return (
      <svg width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <rect x="2.5" y="11" width="4" height="4" rx="0.6" stroke={color} strokeWidth="1.5" />
        <rect x="7" y="7" width="4" height="4" rx="0.6" fill={color} />
        <rect x="11.5" y="3" width="4" height="4" rx="0.6" stroke={color} strokeWidth="1.5" />
      </svg>
    );
  }
  if (type === 'line') {
    return (
      <svg width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <path d="M2 13L6.5 8.5L10.5 11L16 4.5" stroke={color} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  // Default: Candlesticks
  return (
    <svg width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <line x1="5.5" y1="2.5" x2="5.5" y2="15.5" stroke="#10B981" strokeWidth="1.5" strokeLinecap="round" />
      <rect x="3.7" y="5.5" width="3.6" height="6.8" rx="0.7" fill="#10B981" />
      <line x1="12.5" y1="3" x2="12.5" y2="15" stroke="#F43F5E" strokeWidth="1.5" strokeLinecap="round" />
      <rect x="10.7" y="6.5" width="3.6" height="5.5" rx="0.7" fill="#F43F5E" />
    </svg>
  );
};

const DEFAULT_MOBILE_FAVORITES: readonly string[] = [
  'BINANCE_SPOT:BTCUSDT',
  'BINANCE_SPOT:ETHUSDT',
  'BINANCE_SPOT:SOLUSDT',
  'EXNESS:FOREX:XAUUSD',
  'EXNESS:FOREX:EURUSD',
];

const MOBILE_CHART_TYPES: ReadonlyArray<{ id: ChartType; label: string }> = [
  { id: 'candlestick', label: 'Candles' },
  { id: 'hollow-candles', label: 'Hollow Candles' },
  { id: 'heikin-ashi', label: 'Heikin-Ashi' },
  { id: 'renko', label: 'Renko' },
  { id: 'line', label: 'Line' },
];

const MOBILE_INDICATOR_TEMPLATES: ReadonlyArray<{
  typeId: IndicatorTypeId;
  name: string;
  category: 'Trend' | 'Momentum' | 'Volatility' | 'Volume';
  defaultParams: Record<string, number>;
  color: string;
}> = [
  // Trend
  { typeId: 'ema', name: 'EMA (Exponential MA)', category: 'Trend', defaultParams: { period: 20 }, color: '#38BDF8' },
  { typeId: 'sma', name: 'SMA (Simple MA)', category: 'Trend', defaultParams: { period: 50 }, color: '#F59E0B' },
  { typeId: 'supertrend', name: 'Supertrend', category: 'Trend', defaultParams: { period: 10, multiplier: 3 }, color: '#10B981' },
  // Momentum
  { typeId: 'rsi', name: 'RSI (Relative Strength)', category: 'Momentum', defaultParams: { period: 14 }, color: '#A855F7' },
  { typeId: 'macd', name: 'MACD (12, 26, 9)', category: 'Momentum', defaultParams: { fastPeriod: 12, slowPeriod: 26, signalPeriod: 9 }, color: '#22C55E' },
  // Volatility
  { typeId: 'bb', name: 'Bollinger Bands (20, 2)', category: 'Volatility', defaultParams: { period: 20, stdDev: 2 }, color: '#60A5FA' },
  { typeId: 'atr', name: 'ATR (Average True Range)', category: 'Volatility', defaultParams: { period: 14 }, color: '#FB923C' },
  // Volume (100% OHLC-native working indicators — Desktop-only tick-footprint tools excluded)
  { typeId: 'vwap', name: 'Session VWAP', category: 'Volume', defaultParams: {}, color: '#F472B6' },
  { typeId: 'volume', name: 'Volume Histogram', category: 'Volume', defaultParams: { maPeriod: 20 }, color: '#38BDF8' },
];

const MOBILE_VP_INDICATORS: ReadonlyArray<{
  id: string;
  name: string;
  subtitle: string;
  color: string;
  toggleKey?: keyof MobileVolumeProfileConfig;
  drawingTool?: MobileDrawingToolId;
}> = [
  { id: 'vrvp', name: 'Visible Range Volume Profile (VRVP)', subtitle: 'Synced to visible bars · POC + VAH/VAL', color: '#F59E0B', toggleKey: 'vrvp' },
  { id: 'svp', name: 'Session Volume Profile (SVP)', subtitle: 'Per-day trading session profile · POC + VA', color: '#38BDF8', toggleKey: 'svp' },
  { id: 'vdp', name: 'Visible Range Delta Profile (VDP)', subtitle: 'Net Buy/Sell Delta histogram · Δ-POC', color: '#10B981', toggleKey: 'vdp' },
  { id: 'tpo', name: 'Market Profile (TPO Profile)', subtitle: 'Session TPO distribution · POC + 70% VA', color: '#14B8A6', toggleKey: 'tpo' },
  { id: 'volume_bubbles', name: 'Volume Bubbles (Big Trades)', subtitle: 'Institutional prints · Split Buy/Sell Ring · 30d Archive', color: '#22C55E', toggleKey: 'volumeBubbles' },
  { id: 'footprint', name: 'Footprint (Bid × Ask Ladder)', subtitle: 'Auto-LOD Bid×Ask cells, POC & Bar Delta · 30d Archive', color: '#F97316', toggleKey: 'footprint' },
  { id: 'frvp', name: 'Fixed Range Volume Profile (FRVP)', subtitle: 'Tap 2 points on chart to draw range profile', color: '#60A5FA', drawingTool: 'frvp' },
  { id: 'avp', name: 'Anchored Volume Profile (AVP)', subtitle: 'Tap any bar to anchor profile forward', color: '#34D399', drawingTool: 'avp' },
];

const MOBILE_UNSUPPORTED_INDICATOR_IDS = new Set<string>([
  'bar_statistics',
  'pace_of_tape',
  'bar_delta',
  'cvd',
  'wma',
  'hma',
  'stoch',
  'adx',
  'ichimoku',
  'obv',
  'pivot',
]);

const DRAWING_RAIL_ITEMS: ReadonlyArray<{
  id: MobileDrawingToolId;
  label: string;
  icon: React.ComponentType<{ size?: number; strokeWidth?: number }>;
}> = [
  { id: 'crosshair', label: 'Crosshair', icon: CrosshairToolIcon },
  { id: 'cursor', label: 'Pointer / Cursor', icon: CursorToolIcon },
  { id: 'trendline', label: 'Trend Line', icon: TrendLineToolIcon },
  { id: 'ray', label: 'Ray', icon: RayToolIcon },
  { id: 'hray', label: 'Horizontal Ray', icon: HRayToolIcon },
  { id: 'hline', label: 'Horizontal Line', icon: HLineToolIcon },
  { id: 'vline', label: 'Vertical Line', icon: VLineToolIcon },
  { id: 'fibRetracement', label: 'Fib Retracement', icon: FibBarsToolIcon },
  { id: 'rectangle', label: 'Rectangle / Zone', icon: RectangleToolIcon },
  { id: 'path', label: 'Multi-Point Path', icon: PathToolIcon },
  { id: 'longPosition', label: 'Long Position (R:R)', icon: LongPositionToolIcon },
  { id: 'shortPosition', label: 'Short Position (R:R)', icon: ShortPositionToolIcon },
  { id: 'measure', label: 'Price Range Ruler', icon: PriceRangeToolIcon },
  { id: 'dateRange', label: 'Date Range', icon: DateRangeToolIcon },
  { id: 'brush', label: 'Freehand Brush', icon: BrushToolIcon },
  { id: 'text', label: 'Text Note', icon: TextToolIcon },
  { id: 'frvp', label: 'Fixed Range Volume Profile', icon: FRVPToolIcon },
  { id: 'avp', label: 'Anchored Volume Profile', icon: AVPToolIcon },
  { id: 'avwap', label: 'Anchored VWAP', icon: AVWAPToolIcon },
];

const LOCAL_MOBILE_STATE_KEY = 'insiderview_mobile_workspace_v1';
const DESKTOP_BREAKPOINT_PX = 960;
const INITIAL_CANDLE_LIMIT = 500;
const BACKFILL_CHUNK_LIMIT = 500;
const MAX_LOADED_CANDLES = 8_000;

interface LocalMobileWorkspace {
  instrumentId: string;
  timeframe: Timeframe;
  customTimeframes?: Timeframe[];
  chartType: ChartType;
  theme: WebTheme;
  drawings: ChartDrawingObject[];
  indicators: IndicatorConfig[];
  alerts: PriceAlertItem[];
  paperEquity: number;
  paperWallets: Record<PaperAccountId, PaperAccountWallet>;
  activePaperAccountId: PaperAccountId;
  paperAccountsUpdatedAtMs: number;
  paperPositions: WebPaperPosition[];
  pendingOrders?: MobilePendingOrder[];
  closedTrades: MobileClosedTrade[];
  customOptionSymbols: MobileSymbolEntry[];
  favorites: string[];
  favoritesUpdatedAtMs: number;
  showMobileVolumeProfile: boolean;
  vpConfig: MobileVolumeProfileConfig;
  quickTradeCollapsed?: boolean;
  hapticsEnabled: boolean;
  chartSettings: ChartSettings;
}

function normalizeAlertSourceKind(rawKind: unknown): AlertSourceKind {
  switch (rawKind) {
    case 'rsi':
    case 'indicator_rsi':
      return 'indicator_rsi';
    case 'ema':
    case 'indicator_ema':
      return 'indicator_ema';
    case 'supertrend':
    case 'indicator_supertrend':
      return 'indicator_supertrend';
    case 'indicator_vwap':
      return 'indicator_vwap';
    case 'indicator_macd':
      return 'indicator_macd';
    case 'drawing_trendline':
      return 'drawing_trendline';
    default:
      return 'price';
  }
}

function loadLocalMobileWorkspace(): LocalMobileWorkspace {
  const fallback: LocalMobileWorkspace = {
    instrumentId: MOBILE_DEFAULT_SYMBOLS[0].id,
    timeframe: '15m',
    customTimeframes: loadSavedMobileCustomTimeframes(),
    chartType: 'candlestick',
    theme: 'dark',
    drawings: [],
    indicators: [
      {
        id: 'ind_ema_20',
        typeId: 'ema',
        name: 'EMA 20',
        enabled: true,
        updatedAtMs: 1,
        params: { period: 20 },
        color: '#38BDF8',
      },
    ],
    alerts: [],
    paperEquity: DEFAULT_GLOBAL_USD_BALANCE,
    paperWallets: createDefaultPaperWallets(DEFAULT_GLOBAL_USD_BALANCE, DEFAULT_NSE_INR_BALANCE, 1),
    activePaperAccountId: 'exness_usd',
    paperAccountsUpdatedAtMs: 0,
    paperPositions: [],
    pendingOrders: [],
    closedTrades: [],
    customOptionSymbols: [],
    favorites: [...DEFAULT_MOBILE_FAVORITES],
    favoritesUpdatedAtMs: 0,
    showMobileVolumeProfile: false,
    vpConfig: { ...DEFAULT_MOBILE_VP_CONFIG },
    quickTradeCollapsed: false,
    hapticsEnabled: true,
    chartSettings: { ...DEFAULT_CHART_SETTINGS },
  };
  try {
    const raw = localStorage.getItem(LOCAL_MOBILE_STATE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<LocalMobileWorkspace>;
    const savedVp = parsed.vpConfig;
    const vpConfig: MobileVolumeProfileConfig = {
      vrvp: savedVp ? Boolean(savedVp.vrvp) : Boolean(parsed.showMobileVolumeProfile),
      svp: Boolean(savedVp?.svp),
      pvp: false,
      vdp: Boolean(savedVp?.vdp),
      developingLevels: false,
      tpo: Boolean(savedVp?.tpo),
      volumeBubbles: Boolean(savedVp?.volumeBubbles),
      footprint: Boolean(savedVp?.footprint),
    };
    const cleanedIndicators = Array.isArray(parsed.indicators)
      ? parsed.indicators.filter((i) => !MOBILE_UNSUPPORTED_INDICATOR_IDS.has(String(i.typeId)))
      : fallback.indicators;
    const normalizedAlerts = Array.isArray(parsed.alerts)
      ? parsed.alerts.map((al) => ({
          ...al,
          sourceKind: normalizeAlertSourceKind(al.sourceKind),
        }))
      : [];
    const legacyUsdBalance =
      typeof parsed.paperEquity === 'number' && Number.isFinite(parsed.paperEquity)
        ? parsed.paperEquity
        : DEFAULT_GLOBAL_USD_BALANCE;
    const mergedWallets = normalizePaperWalletsRecord(
      parsed.paperWallets,
      legacyUsdBalance,
      DEFAULT_NSE_INR_BALANCE,
    );
    const activePaperAccountId: PaperAccountId = normalizePaperAccountId(parsed.activePaperAccountId);
    const normalizedPositions: WebPaperPosition[] = Array.isArray(parsed.paperPositions)
      ? parsed.paperPositions.map((p) => {
          const accountId = normalizePaperAccountId(p.accountId, {
            instrumentId: p.instrumentId,
            symbol: p.symbol,
            currency: p.currency,
          });
          return {
            ...p,
            accountId,
            currency: getPaperAccountCurrency(accountId),
          };
        })
      : [];
    const normalizedClosedTrades: MobileClosedTrade[] = Array.isArray(parsed.closedTrades)
      ? parsed.closedTrades.map((t) => {
          const accountId = normalizePaperAccountId(t.accountId, {
            instrumentId: t.instrumentId,
            symbol: t.symbol,
            currency: t.currency,
          });
          return {
            ...t,
            accountId,
            currency: getPaperAccountCurrency(accountId),
          };
        })
      : [];
    return {
      instrumentId: parsed.instrumentId || fallback.instrumentId,
      timeframe: parsed.timeframe || fallback.timeframe,
      customTimeframes: loadSavedMobileCustomTimeframes(parsed.customTimeframes),
      chartType: parsed.chartType || fallback.chartType,
      theme: parsed.theme === 'light' || parsed.theme === 'midnight' ? parsed.theme : 'dark',
      drawings: Array.isArray(parsed.drawings) ? parsed.drawings : [],
      indicators: cleanedIndicators,
      alerts: normalizedAlerts,
      paperEquity: mergedWallets[activePaperAccountId].balance,
      paperWallets: mergedWallets,
      activePaperAccountId,
      paperAccountsUpdatedAtMs:
        typeof parsed.paperAccountsUpdatedAtMs === 'number' && Number.isFinite(parsed.paperAccountsUpdatedAtMs)
          ? parsed.paperAccountsUpdatedAtMs
          : 0,
      paperPositions: normalizedPositions,
      pendingOrders: Array.isArray(parsed.pendingOrders)
        ? parsed.pendingOrders.map((o: MobilePendingOrder) => ({ ...o, isAmo: Boolean(o.isAmo) }))
        : [],
      closedTrades: normalizedClosedTrades,
      customOptionSymbols: Array.isArray(parsed.customOptionSymbols) ? parsed.customOptionSymbols.slice(0, 24) : [],
      favorites: Array.isArray(parsed.favorites) ? parsed.favorites : fallback.favorites,
      favoritesUpdatedAtMs:
        typeof parsed.favoritesUpdatedAtMs === 'number' && Number.isFinite(parsed.favoritesUpdatedAtMs)
          ? parsed.favoritesUpdatedAtMs
          : 0,
      showMobileVolumeProfile: vpConfig.vrvp,
      vpConfig,
      quickTradeCollapsed: Boolean(parsed.quickTradeCollapsed),
      hapticsEnabled: parsed.hapticsEnabled !== false,
      chartSettings: sanitizeChartSettings(parsed.chartSettings, DEFAULT_CHART_SETTINGS),
    };
  } catch {
    return fallback;
  }
}

function formatHistoryDate(ms: number): string {
  try {
    return new Date(ms).toLocaleDateString('en-US', {
      day: '2-digit',
      month: 'short',
      year: '2-digit',
    });
  } catch {
    return '';
  }
}

function formatIstClock(now: Date): string {
  try {
    return now.toLocaleTimeString('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return now.toTimeString().slice(0, 8);
  }
}

const DesktopIstClock: React.FC<{ color: string }> = memo(({ color }) => {
  const [istTimeStr, setIstTimeStr] = useState<string>(() => formatIstClock(new Date()));
  useEffect(() => {
    const id = window.setInterval(() => {
      if (!document.hidden) setIstTimeStr(formatIstClock(new Date()));
    }, 1_000);
    return () => window.clearInterval(id);
  }, []);
  return (
    <span style={{ fontVariantNumeric: 'tabular-nums', color, fontWeight: 600 }}>
      {istTimeStr} IST (UTC+5:30)
    </span>
  );
});

const MobileCandleCountdownBadge: React.FC<{
  controller: CandlestickChartController | null;
  timeframe: Timeframe;
  symbol: MobileSymbolEntry;
  latestBar: CanonicalCandle | null;
  liveQuotePrice: number | null;
  chartType: ChartType;
  isOnline: boolean;
  chartHostRef: React.RefObject<HTMLDivElement | null>;
  green: string;
  red: string;
}> = memo(({ controller, timeframe, symbol, latestBar, liveQuotePrice, chartType, isOnline, chartHostRef, green, red }) => {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const badgeRef = useRef<HTMLDivElement | null>(null);
  const latestCloseRef = useRef<number | null>(liveQuotePrice ?? latestBar?.close ?? null);
  latestCloseRef.current = liveQuotePrice ?? latestBar?.close ?? null;

  useEffect(() => {
    if (!isOnline) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => {
      if (!document.hidden) setNowMs(Date.now());
    }, 5_000);
    return () => window.clearInterval(id);
  }, [isOnline]);

  // Same-frame DOM position sync so countdown pill stays pixel-locked to the right-axis price pill during zoom/pan
  useEffect(() => {
    if (!controller) return;
    const syncDom = () => {
      const el = badgeRef.current;
      const closePx = latestCloseRef.current;
      if (!el || closePx === null || !Number.isFinite(closePx)) return;
      const bounds = controller.getPlotAreaBounds();
      const py = controller.priceToCoordinate(closePx);
      const hostW = chartHostRef.current?.clientWidth || bounds.left + bounds.width + 62;
      const hostH = chartHostRef.current?.clientHeight || bounds.height || 320;
      const plotH = bounds.height || hostH;
      if (py === null || !Number.isFinite(py) || py < -4 || py > plotH - 6) {
        el.style.visibility = 'hidden';
        return;
      }
      const rightAxisX = bounds.left + bounds.width;
      const rightAxisW = Math.max(42, hostW - rightAxisX);
      const nextTop = Math.min(
        Math.max(4, bounds.top + plotH - 18),
        Math.max(4, Math.round(bounds.top + py + 10)),
      );
      el.style.visibility = 'visible';
      el.style.top = `${nextTop}px`;
      el.style.left = `${rightAxisX + 1}px`;
      el.style.width = `${Math.max(40, rightAxisW - 2)}px`;
    };
    syncDom();
    const unsubAfterPaint =
      typeof controller.subscribeAfterPaint === 'function'
        ? controller.subscribeAfterPaint(syncDom)
        : () => {};
    const unsubRange = controller.subscribeVisibleRangeChange(syncDom);
    return () => {
      unsubAfterPaint();
      unsubRange();
    };
  }, [controller, chartHostRef]);

  if (!isOnline || !latestBar || chartType === 'renko') return null;
  const countdownText = formatMobileCandleCountdown(timeframe, latestBar.openTimeMs, symbol, nowMs, {
    includeSeconds: false,
  });
  if (!countdownText) return null;
  const bounds = controller?.getPlotAreaBounds() ?? { left: 0, top: 0, width: 300, height: 320 };
  const liveClosePx = liveQuotePrice ?? latestBar.close;
  const priceY = controller ? controller.priceToCoordinate(liveClosePx) : null;
  const hostW = chartHostRef.current?.clientWidth || bounds.left + bounds.width + 62;
  const hostH = chartHostRef.current?.clientHeight || bounds.height || 320;
  const plotH = bounds.height || hostH;
  if (priceY === null || !Number.isFinite(priceY)) {
    return null;
  }
  const isInitiallyVisible = priceY >= -4 && priceY <= plotH - 6;
  const rightAxisX = bounds.left + bounds.width;
  const rightAxisW = Math.max(42, hostW - rightAxisX);
  const topPx = Math.min(
    Math.max(4, bounds.top + plotH - 18),
    Math.max(4, Math.round(bounds.top + priceY + 10)),
  );
  const badgeBg = latestBar.close >= latestBar.open ? green : red;
  return (
    <div
      ref={badgeRef}
      data-testid="mobile-candle-countdown"
      title={`Candle closes in ${countdownText} (${timeframe})`}
      style={{
        position: 'absolute',
        top: `${topPx}px`,
        visibility: isInitiallyVisible ? 'visible' : 'hidden',
        left: `${rightAxisX + 1}px`,
        width: `${Math.max(40, rightAxisW - 2)}px`,
        boxSizing: 'border-box',
        zIndex: 14,
        pointerEvents: 'none',
        backgroundColor: badgeBg,
        color: '#FFFFFF',
        fontSize: 9.5,
        fontWeight: 700,
        lineHeight: '16px',
        padding: '0 2px',
        borderRadius: '0 0 4px 4px',
        borderTop: '1px solid rgba(255,255,255,0.28)',
        textAlign: 'center',
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'clip',
        fontVariantNumeric: 'tabular-nums',
        letterSpacing: '0.01em',
        boxShadow: '0 2px 5px rgba(0,0,0,0.28)',
      }}
    >
      {countdownText}
    </div>
  );
});

const MobileScrollToLatestButton: React.FC<{
  controller: CandlestickChartController | null;
  candlesCount: number;
  instrumentId: string;
  timeframe: Timeframe;
  chartHostRef: React.RefObject<HTMLDivElement | null>;
  hapticsEnabled: boolean;
  surface: string;
  borderStrong: string;
  textStrong: string;
}> = memo(
  ({
    controller,
    candlesCount,
    instrumentId,
    timeframe,
    chartHostRef,
    hapticsEnabled,
    surface,
    borderStrong,
    textStrong,
  }) => {
    const [showJump, setShowJump] = useState(false);
    const candlesCountRef = useRef(candlesCount);
    candlesCountRef.current = candlesCount;

    useEffect(() => {
      setShowJump(false);
    }, [instrumentId, timeframe]);

    useEffect(() => {
      if (!controller) return;
      const checkRange = (range?: { from: number; to: number } | null) => {
        const effectiveRange = range ?? controller.getVisibleLogicalRange();
        const total = candlesCountRef.current;
        if (!effectiveRange || total < 16) {
          setShowJump(false);
          return;
        }
        const lastIdx = total - 1;
        setShowJump((prev) => {
          // Show arrow once user has scrolled >12 bars back into history; hide when back within 5 bars of live price
          if (effectiveRange.to < lastIdx - 12) return true;
          if (effectiveRange.to >= lastIdx - 5) return false;
          return prev;
        });
      };
      return controller.subscribeVisibleRangeChange(checkRange);
    }, [controller]);

    if (!showJump || !controller || candlesCount <= 0) return null;

    const bounds = controller.getPlotAreaBounds();
    const hostW = chartHostRef.current?.clientWidth || bounds.left + bounds.width + 62;
    const rightAxisW = Math.max(52, hostW - (bounds.left + bounds.width));

    const handleJumpToCurrent = () => {
      const total = candlesCountRef.current;
      if (!controller || total <= 0) return;
      triggerMobileHaptic('light', hapticsEnabled);
      const diag = controller.getTimeScaleDiagnostics();
      const visibleSpan =
        diag && diag.from !== null && diag.to !== null && diag.to > diag.from
          ? Math.max(20, Math.min(200, diag.to - diag.from))
          : 60;
      const rightOffset = Math.max(4, diag?.rightOffset ?? 8);
      const to = total - 1 + rightOffset;
      const from = to - visibleSpan;
      controller.setVisibleLogicalRange({ from, to });
      controller.resetPriceScale(0);
      setShowJump(false);
    };

    return (
      <button
        type="button"
        data-testid="mobile-jump-to-latest-btn"
        aria-label="Jump to Current Price"
        title="Jump to Current Price"
        onPointerDown={(e) => e.stopPropagation()}
        onTouchStart={(e) => e.stopPropagation()}
        onClick={handleJumpToCurrent}
        style={{
          position: 'absolute',
          bottom: 34,
          right: rightAxisW + 10,
          zIndex: 20,
          width: 36,
          height: 36,
          borderRadius: 999,
          backgroundColor: surface,
          border: `1px solid ${borderStrong}`,
          color: textStrong,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: 'pointer',
          boxShadow: '0 6px 18px rgba(0,0,0,0.45)',
        }}
      >
        <ChevronsRight size={17} />
      </button>
    );
  },
);

export const MobileApp: React.FC = () => {
  const initial = useMemo(() => loadLocalMobileWorkspace(), []);
  const [selectedInstrumentId, setSelectedInstrumentId] = useState(initial.instrumentId);
  const [timeframe, setTimeframe] = useState<Timeframe>(initial.timeframe);
  const [customTimeframes, setCustomTimeframes] = useState<Timeframe[]>(
    () => initial.customTimeframes ?? [],
  );
  const [customTfInput, setCustomTfInput] = useState('');
  const [customTfUnit, setCustomTfUnit] = useState<TimeframeUnit>('m');
  const [customTfError, setCustomTfError] = useState<string | null>(null);
  const [chartType, setChartType] = useState<ChartType>(initial.chartType);
  const [appTheme, setAppTheme] = useState<WebTheme>(initial.theme);
  const [drawings, setDrawings] = useState<ChartDrawingObject[]>(initial.drawings);
  const [drawingsHidden, setDrawingsHidden] = useState(false);
  const [indicators, setIndicators] = useState<IndicatorConfig[]>(initial.indicators);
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
  const mobilePrimaryTabRef = useRef<MobilePrimaryTab>(mobilePrimaryTab);
  mobilePrimaryTabRef.current = mobilePrimaryTab;
  const [favorites, setFavorites] = useState<string[]>(initial.favorites);
  const [vpConfig, setVpConfig] = useState<MobileVolumeProfileConfig>(initial.vpConfig);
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
  const [chartTypeDropdownOpen, setChartTypeDropdownOpen] = useState(false);
  const [indicatorsDropdownOpen, setIndicatorsDropdownOpen] = useState(false);
  const [indicatorCatFilter, setIndicatorCatFilter] = useState<
    'ALL' | 'ACTIVE' | 'VolumeProfile' | 'Trend' | 'Momentum' | 'Volatility' | 'Volume'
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
          }, 700);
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
  }, [cloudState.token, cloudState.user, cloudState.serverUrl, cloudState.deviceId, notificationsEnabled]);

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

  // Hydrate encrypted auth tokens from Android Keystore on native boot + enforce cold-start Biometric Lock
  useEffect(() => {
    let active = true;
    void (async () => {
      if (isNativeSecureVaultAvailable()) {
        await sharedCloudSyncClient.hydrateFromNativeSecureVault();
        const st = sharedCloudSyncClient.getState();
        if (st.refreshToken && (!st.token || isMobileJwtExpired(st.token))) {
          await sharedCloudSyncClient.refreshSession();
        }
      }
      const [bio, integrity] = await Promise.all([
        getNativeBiometricStatus(),
        getNativeDeviceIntegrityStatus(),
      ]);
      if (!active) return;
      setBiometricStatus(bio);
      setDeviceIntegrity(integrity);
      const latestSt = sharedCloudSyncClient.getState();
      const hasActiveSession = Boolean(latestSt.user && (latestSt.token || latestSt.refreshToken));
      const shouldLockColdStart = Boolean(biometricAppLockRef.current && bio.available && hasActiveSession);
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
    void loadFullMobileCatalog(false);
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

  // Theme palette tokens (exact Insiderview Dark, Light & Midnight OLED themes)
  const isLight = appTheme === 'light';
  const isMidnight = appTheme === 'midnight';
  const P = useMemo(
    () => ({
      bg: isLight ? '#F8FAFC' : isMidnight ? '#05070B' : '#0B0F19',
      surface: isLight ? '#FFFFFF' : isMidnight ? '#0B0E14' : '#131722',
      surfaceAlt: isLight ? '#F1F5F9' : isMidnight ? '#131823' : '#1A2030',
      inputBg: isLight ? '#FFFFFF' : isMidnight ? '#070A10' : '#0B0F19',
      border: isLight ? '#E2E8F0' : isMidnight ? '#181E2B' : '#1E2536',
      borderStrong: isLight ? '#CBD5E1' : isMidnight ? '#242D40' : '#2A3245',
      text: isLight ? '#0F172A' : '#E5E7EB',
      textStrong: isLight ? '#020617' : '#F8FAFC',
      muted: isLight ? '#64748B' : '#94A3B8',
      accent: '#2962FF',
      accentSoft: isLight ? 'rgba(41, 98, 255, 0.10)' : 'rgba(41, 98, 255, 0.18)',
      accentText: isLight ? '#1D4ED8' : '#93C5FD',
      green: isLight ? '#059669' : '#26A69A',
      red: isLight ? '#DC2626' : '#EF5350',
      legendBg: isLight ? 'rgba(255, 255, 255, 0.88)' : isMidnight ? 'rgba(5, 7, 11, 0.82)' : 'rgba(11, 15, 25, 0.78)',
      dangerText: isLight ? '#B91C1C' : '#FCA5A5',
      warningText: isLight ? '#B45309' : '#F59E0B',
      infoIcon: isLight ? '#0284C7' : '#38BDF8',
    }),
    [isLight, isMidnight],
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
      chartType,
      theme: appTheme,
      drawings,
      indicators,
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
    }),
    [
      selectedInstrumentId,
      timeframe,
      customTimeframes,
      chartType,
      appTheme,
      drawings,
      indicators,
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
    void run();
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
  useEffect(() => {
    if (!isAuthenticated || !vaultReady) return;
    let cancelled = false;
    let hydrateUnlockTimer: number | null = null;
    const seriesKey = `${activeSymbol.id}::${timeframe}`;
    activeSeriesKeyRef.current = seriesKey;
    streamFailStreakRef.current = 0;
    isChartHydratedRef.current = false;
    hasMoreHistoryRef.current = true;
    backfillAbortRef.current?.abort();
    backfillAbortRef.current = null;
    backfillInFlightRef.current = false;
    canvasNeedsSyncRef.current = false;
    // Synchronously purge previous symbol/timeframe candles so live ticks can never contaminate a new series
    const abortController = new AbortController();
    candlesRef.current = [];
    setCandles([]);
    setLiveActiveQuote(null);
    setLegend(null);
    setHasMoreHistory(true);
    setBackfillingHistory(false);
    setLoadingCandles(true);
    setFeedError(null);
    prevCloseRef.current = null;

    const latestViewportRange = (len: number) => {
      const visibleCount = Math.min(Math.max(len, 24), 58);
      const rightPad = Math.max(4, Math.min(8, Math.round(visibleCount * 0.1)));
      return {
        from: Math.max(0, len - visibleCount),
        to: len - 1 + rightPad,
      };
    };

    // 60-FPS smooth live candle animator + decoupled React state throttle:
    //  - Canvas & header live price update at full 60 FPS with zero React re-render jank
    //  - React `candles` / `watchlistQuotes` state syncs at 4Hz (or immediately on bar rollover)
    let animRafId: number | null = null;
    let reactSyncTimer: number | null = null;
    let pendingReactBar: CanonicalCandle | null = null;
    let pendingQuoteTick: { price: number; bid: number | null; ask: number | null } | null = null;
    let targetBar: CanonicalCandle | null = null;
    let paintedOpenTimeMs: number | null = null;
    let visualClose: number | null = null;
    let animFromClose: number | null = null;
    let animStartMs = 0;
    let animDurationMs = 70;
    let lastRealPrice: number | null = null;
    let lastTickArrivedMs = 0;

    const updateHeaderPriceDom = (price: number, dir: 'up' | 'down' | 'flat') => {
      const span = livePriceSpanRef.current;
      const dot = liveTickDotRef.current;
      const showLiveColor = isOnlineRef.current && isMarketOpenRef.current;
      if (span) {
        span.textContent = price.toFixed(activeSymbol.pricePrecision);
        if (!showLiveColor) {
          span.style.color = isLight ? '#64748B' : '#94A3B8';
          span.style.textShadow = 'none';
        } else if (dir === 'up') {
          span.style.color = '#10B981';
          span.style.textShadow = '0 0 10px rgba(16,185,129,0.55)';
        } else if (dir === 'down') {
          span.style.color = '#F43F5E';
          span.style.textShadow = '0 0 10px rgba(244,63,94,0.55)';
        }
      }
      if (dot) {
        if (!showLiveColor) {
          dot.style.backgroundColor = '#64748B';
          dot.style.boxShadow = 'none';
        } else {
          dot.style.backgroundColor = dir === 'down' ? '#F43F5E' : '#10B981';
          dot.style.boxShadow =
            dir === 'down' ? '0 0 8px rgba(244,63,94,0.85)' : '0 0 8px rgba(16,185,129,0.85)';
        }
      }
    };

    const flushReactState = () => {
      reactSyncTimer = null;
      if (cancelled) return;
      const bar = pendingReactBar;
      const qTick = pendingQuoteTick;
      pendingReactBar = null;
      pendingQuoteTick = null;
      if (bar) {
        setCandles((prev) => {
          if (prev.length === 0) return [bar];
          const last = prev[prev.length - 1];
          if (bar.openTimeMs < last.openTimeMs) return prev;
          if (last.openTimeMs === bar.openTimeMs) {
            const mergedBar = mergeCandlePreservingRange(last, bar);
            if (mergedBar === last) return prev;
            return [...prev.slice(0, -1), mergedBar];
          }
          return [...prev, bar].slice(-MAX_LOADED_CANDLES);
        });
        // Run alert side effects strictly OUTSIDE React state updater (StrictMode-pure)
        evaluateActiveAlertsRef.current(bar, candlesRef.current);
      }
      const latestPx = qTick?.price ?? bar?.close ?? null;
      if (latestPx !== null && Number.isFinite(latestPx) && latestPx > 0) {
        setLiveActiveQuote((prev) => ({
          price: latestPx,
          bid: qTick?.bid ?? prev?.bid ?? null,
          ask: qTick?.ask ?? prev?.ask ?? null,
          changePct: prev?.changePct ?? null,
        }));
      }
    };

    const scheduleReactFlush = (immediate = false) => {
      if (immediate) {
        if (reactSyncTimer !== null) {
          window.clearTimeout(reactSyncTimer);
          reactSyncTimer = null;
        }
        flushReactState();
        return;
      }
      if (reactSyncTimer === null && typeof window !== 'undefined') {
        reactSyncTimer = window.setTimeout(flushReactState, 220);
      }
    };

    const isChartVisibleNow = () =>
      isDesktopWebRef.current || mobileFullscreenRef.current || mobilePrimaryTabRef.current === 'chart';

    const runCandleAnimFrame = (nowPerf: number) => {
      animRafId = null;
      if (cancelled || !targetBar) return;
      if (typeof document !== 'undefined' && (document.hidden || !isChartVisibleNow())) {
        canvasNeedsSyncRef.current = true;
        return;
      }
      const ctrl = controllerRef.current;
      if (!ctrl) return;

      const t =
        animDurationMs > 0 && animFromClose !== null
          ? Math.min(1, Math.max(0, (nowPerf - animStartMs) / animDurationMs))
          : 1;
      // Smooth cubic ease-out between two consecutive real exchange prices
      const eased = 1 - Math.pow(1 - t, 3);
      const rawInterp =
        animFromClose !== null
          ? animFromClose + (targetBar.close - animFromClose) * eased
          : targetBar.close;
      const clampedClose = Math.min(targetBar.high, Math.max(targetBar.low, rawInterp));
      visualClose = t >= 1 ? targetBar.close : clampedClose;
      paintedOpenTimeMs = targetBar.openTimeMs;

      ctrl.updateCandle(
        t >= 1
          ? targetBar
          : {
              ...targetBar,
              close: visualClose,
            },
        t < 1 ? { skipIndicatorSync: true } : undefined,
      );

      if (t < 1 && typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        animRafId = window.requestAnimationFrame(runCandleAnimFrame);
      }
    };

    const scheduleCanvasCandlePaint = (liveBar: CanonicalCandle) => {
      targetBar = liveBar;
      if (typeof document !== 'undefined' && (document.hidden || !isChartVisibleNow())) {
        canvasNeedsSyncRef.current = true;
        return;
      }
      const nowPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const sameBar = paintedOpenTimeMs === liveBar.openTimeMs && visualClose !== null;
      const tickGapMs = lastTickArrivedMs > 0 ? nowPerf - lastTickArrivedMs : 400;
      lastTickArrivedMs = nowPerf;

      const isHighFreqWs =
        liveBar.source === 'binance_ws' ||
        liveBar.source === 'bybit_ws' ||
        liveBar.source === 'coindcx_ws' ||
        liveBar.source === 'okx_ws';

      if (!sameBar || typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
        animFromClose = null;
        animDurationMs = 0;
        visualClose = liveBar.close;
        paintedOpenTimeMs = liveBar.openTimeMs;
        controllerRef.current?.updateCandle(liveBar);
        return;
      }

      // Fast WS bursts (<120ms apart): crisp 45ms micro-glide; Forex/SSE ticks (~400ms): smooth 140ms glide
      animFromClose = visualClose;
      animStartMs = nowPerf;
      animDurationMs = isHighFreqWs ? (tickGapMs < 90 ? 40 : 65) : 145;
      if (animRafId === null) {
        animRafId = window.requestAnimationFrame(runCandleAnimFrame);
      }
    };

    let gapHealInFlight = false;
    let lastGapHealMs = 0;

    let stopLive = subscribeMobileLiveCandle(
      activeSymbol,
      timeframe,
      effectiveWorkerUrl,
      () => {
        const arr = candlesRef.current;
        if (arr.length === 0) return null;
        const last = arr[arr.length - 1];
        return last.instrumentId === activeSymbol.id && last.timeframe === timeframe ? last : null;
      },
      (liveBar) => {
        if (cancelled || liveBar.instrumentId !== activeSymbol.id || liveBar.timeframe !== timeframe) return;
        const curr = candlesRef.current;
        const currLast = curr.length > 0 ? curr[curr.length - 1] : null;
        if (currLast && !isMobileLiveTickPlausible(currLast.close, liveBar.close, activeSymbol)) {
          return;
        }
        if (currLast) {
          if (liveBar.openTimeMs < currLast.openTimeMs) {
            // Drop stale out-of-order live bar so it never corrupts canvas or candles state
            return;
          }
          if (currLast.openTimeMs === liveBar.openTimeMs && currLast.isComplete && !liveBar.isComplete) {
            return;
          }
        }
        const dir: 'up' | 'down' | 'flat' =
          lastRealPrice === null
            ? 'flat'
            : liveBar.close > lastRealPrice
              ? 'up'
              : liveBar.close < lastRealPrice
                ? 'down'
                : 'flat';
        lastRealPrice = liveBar.close;
        updateHeaderPriceDom(liveBar.close, dir);

        // Keep candlesRef 100% up-to-date via shallow clone (never mutate React state arrays in place)
        let mergedLiveBar = liveBar;
        let isRollover = false;
        if (curr.length === 0) {
          candlesRef.current = [liveBar];
          isRollover = true;
        } else {
          const last = curr[curr.length - 1];
          if (last.openTimeMs === liveBar.openTimeMs) {
            mergedLiveBar = mergeCandlePreservingRange(last, liveBar);
            candlesRef.current = [...curr.slice(0, -1), mergedLiveBar];
          } else if (liveBar.openTimeMs > last.openTimeMs) {
            candlesRef.current = [...curr, liveBar].slice(-MAX_LOADED_CANDLES);
            isRollover = true;
          }
        }

        scheduleCanvasCandlePaint(mergedLiveBar);
        pendingReactBar = mergedLiveBar;
        scheduleReactFlush(isRollover);
      },
      {
        authToken: cloudState.token,
        onQuoteTick: (tick) => {
          if (cancelled || !Number.isFinite(tick.price) || tick.price <= 0) return;
          const tailClose = candlesRef.current.length > 0 ? candlesRef.current[candlesRef.current.length - 1].close : null;
          if (tailClose !== null && !isMobileLiveTickPlausible(tailClose, tick.price, activeSymbol)) {
            return;
          }
          const dir: 'up' | 'down' | 'flat' =
            lastRealPrice === null
              ? 'flat'
              : tick.price > lastRealPrice
                ? 'up'
                : tick.price < lastRealPrice
                  ? 'down'
                  : 'flat';
          lastRealPrice = tick.price;
          updateHeaderPriceDom(tick.price, dir);
          pendingQuoteTick = { price: tick.price, bid: tick.bid, ask: tick.ask };
          scheduleReactFlush(false);
        },
        onStateChange: (state, transport) => {
          if (cancelled) return;
          if (state === 'CONNECTED') {
            streamFailStreakRef.current = 0;
            setIsOnline(true);
            setFeedSource(transport === 'WEBSOCKET' ? 'Live Push WS' : 'Cloudflare Live');
          } else {
            streamFailStreakRef.current += 1;
            // Only flip global offline state when OS actually reports offline; transient WS endpoint
            // failovers must never lock out Option Chain, L2 Depth, or MTM pollers while online!
            if (typeof navigator !== 'undefined' && navigator.onLine === false) {
              setIsOnline(false);
            }
          }
        },
        onGapDetected: () => {
          if (cancelled || gapHealInFlight) return;
          const nowTs = Date.now();
          if (nowTs - lastGapHealMs < 8_000) return;
          lastGapHealMs = nowTs;
          gapHealInFlight = true;
          void fetchMobileOhlcCandles(
            activeSymbol,
            timeframe,
            effectiveWorkerUrl,
            INITIAL_CANDLE_LIMIT,
            undefined,
            undefined,
            abortController.signal,
          )
            .then((freshRes) => {
              if (cancelled || freshRes.candles.length === 0) return;
              const existing = candlesRef.current;
              const older = existing.filter((b) => b.openTimeMs < freshRes.candles[0].openTimeMs);
              const { merged: healedRaw } = mergeAndDedupeCandles(older, freshRes.candles, MAX_LOADED_CANDLES, {
                timeframe,
                instrumentId: activeSymbol.id,
              });
              const healed = sanitizeAndAlignMobileCandles(healedRaw, activeSymbol, timeframe);
              if (healed.length === 0) return;
              candlesRef.current = [...healed];
              const tail = healed[healed.length - 1];
              paintedOpenTimeMs = tail.openTimeMs;
              visualClose = tail.close;
              setCandles([...healed]);
              controllerRef.current?.setCandles(healed, {
                pricePrecision: activeSymbol.pricePrecision,
                pipSize: activeSymbol.pipSize,
                chartType: chartTypeRef.current,
              });
              controllerRef.current?.setIndicators(indicatorsRef.current, activeSymbol.provider);
              void saveCachedWebCandles(activeSymbol.id, timeframe, healed);
            })
            .catch(() => {
              // Non-fatal silent gap heal
            })
            .finally(() => {
              gapHealInFlight = false;
            });
        },
      },
    );

    void (async () => {
      // 1. Start IndexedDB cache & fresh network fetch IN PARALLEL (eliminates IDB-before-network waterfall!)
      const cachePromise = loadCachedWebCandles(activeSymbol.id, timeframe).catch(() => []);
      const networkPromise = fetchMobileOhlcCandles(
        activeSymbol,
        timeframe,
        effectiveWorkerUrl,
        INITIAL_CANDLE_LIMIT,
        undefined,
        undefined,
        abortController.signal,
      );

      let cachedBars: CanonicalCandle[] = [];
      try {
        const rawCached = await cachePromise;
        cachedBars = sanitizeAndAlignMobileCandles(rawCached, activeSymbol, timeframe);
        if (!cancelled && cachedBars.length > 0) {
          candlesRef.current = [...cachedBars];
          setCandles([...cachedBars]);
          controllerRef.current?.setCandles(cachedBars, {
            pricePrecision: activeSymbol.pricePrecision,
            pipSize: activeSymbol.pipSize,
            chartType: chartTypeRef.current,
            initialLogicalRange: latestViewportRange(cachedBars.length),
            forceInitialLogicalRange: true,
          });
          controllerRef.current?.setIndicators(indicatorsRef.current, activeSymbol.provider);
          setLoadingCandles(false);
          markMobileChartFirstRender(activeSymbol.symbol, cachedBars.length);
        }
      } catch {
        // Non-fatal cache miss
      }

      // 2. Await fresh latest candles from Cloudflare Edge / Binance
      try {
        const res = await networkPromise;
        if (cancelled) return;
        const olderCached =
          res.candles.length > 0
            ? cachedBars.filter((b) => b.openTimeMs < res.candles[0].openTimeMs)
            : cachedBars;
        const { merged: rawMerged } = mergeAndDedupeCandles(olderCached, res.candles, MAX_LOADED_CANDLES, {
          timeframe,
          instrumentId: activeSymbol.id,
        });
        const merged = sanitizeAndAlignMobileCandles(rawMerged, activeSymbol, timeframe);
        if (
          merged.length > 0 &&
          lastRealPrice !== null &&
          Number.isFinite(lastRealPrice) &&
          lastRealPrice > 0 &&
          isMobileMarketOpen(activeSymbol)
        ) {
          const tail = merged[merged.length - 1];
          if (isMobileLiveTickPlausible(tail.close, lastRealPrice, activeSymbol)) {
            const activeBucketMs = alignMobileCandleBucketOpenMs(Date.now(), timeframe, activeSymbol);
            const tailAligned = alignMobileCandleBucketOpenMs(tail.openTimeMs, timeframe, activeSymbol);
            const tailCloseBoundary = getMobileCandleCloseTimeMs(tailAligned, timeframe, activeSymbol);
            const tfMs = timeframeToMobileMs(timeframe);
            if (activeBucketMs > tailAligned) {
              // Only append a new live bar when contiguous with tail (never stitch across a multi-bar hole!)
              if (activeBucketMs <= tailCloseBoundary + Math.max(tfMs * 0.5, 60_000)) {
                const openPx = tail.close > 0 ? tail.close : lastRealPrice;
                merged.push({
                  ...tail,
                  openTimeMs: activeBucketMs,
                  open: openPx,
                  high: Math.max(openPx, lastRealPrice),
                  low: Math.min(openPx, lastRealPrice),
                  close: lastRealPrice,
                  volume: 0,
                  isComplete: false,
                });
              }
            } else {
              merged[merged.length - 1] = {
                ...tail,
                openTimeMs: tailAligned,
                high: Math.max(tail.high, lastRealPrice),
                low: Math.min(tail.low, lastRealPrice),
                close: lastRealPrice,
              };
            }
          }
        }
        candlesRef.current = [...merged];
        if (merged.length > 0) {
          const tail = merged[merged.length - 1];
          paintedOpenTimeMs = tail.openTimeMs;
          visualClose = tail.close;
        }
        setCandles([...merged]);
        setFeedSource(res.source === 'cloudflare_proxy' ? 'Cloudflare Edge' : 'Binance Live');
        controllerRef.current?.setCandles(merged, {
          pricePrecision: activeSymbol.pricePrecision,
          pipSize: activeSymbol.pipSize,
          chartType: chartTypeRef.current,
          initialLogicalRange: latestViewportRange(merged.length),
          forceInitialLogicalRange: true,
        });
        controllerRef.current?.resetPriceScale();
        controllerRef.current?.setIndicators(indicatorsRef.current, activeSymbol.provider);
        if (merged.length > 0) {
          markMobileChartFirstRender(activeSymbol.symbol, merged.length);
        }
        void saveCachedWebCandles(activeSymbol.id, timeframe, merged);
        hydrateUnlockTimer = window.setTimeout(() => {
          if (!cancelled && activeSeriesKeyRef.current === seriesKey) {
            isChartHydratedRef.current = true;
          }
        }, 450);

        if (merged.length > 0) {
          const last = merged[merged.length - 1];
          prevCloseRef.current = last.close;
          setAlertTargetPrice(last.close.toFixed(activeSymbol.pricePrecision));
          setLiveActiveQuote((prev) => ({
            price: prev?.price ?? last.close,
            bid: prev?.bid ?? null,
            ask: prev?.ask ?? null,
            changePct: prev?.changePct ?? watchlistQuotes[activeSymbol.id]?.changePct ?? null,
          }));
        }
      } catch (err) {
        if (!cancelled && !(err instanceof DOMException && err.name === 'AbortError')) {
          if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            setIsOnline(false);
            setFeedError(null);
          } else {
            setFeedError(err instanceof Error ? err.message : 'Unable to load OHLC candles');
          }
        }
      } finally {
        if (!cancelled) setLoadingCandles(false);
      }
    })();

    return () => {
      cancelled = true;
      abortController.abort();
      backfillAbortRef.current?.abort();
      backfillAbortRef.current = null;
      if (hydrateUnlockTimer !== null) window.clearTimeout(hydrateUnlockTimer);
      if (animRafId !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(animRafId);
      }
      if (reactSyncTimer !== null && typeof window !== 'undefined') {
        window.clearTimeout(reactSyncTimer);
      }
      stopLive();
    };
  }, [isAuthenticated, vaultReady, activeSymbol.id, activeOptionFyersContract, timeframe, effectiveWorkerUrl, onlineReconnectTick]);

  // Build live snapshot dynamically at push time & run delta Two-Way Cloud Sync across Desktop, Web & Mobile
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
      void coordinateForegroundAuthRefresh().then(() => {
        if (typeof document !== 'undefined' && document.hidden) return;
        if (!mobileAppIsActiveRef.current) return;
        void runCloudSync({ fullPull: true }).catch(() => {});
      });
    };
    window.addEventListener('focus', handleReturnFocusSync);
    window.addEventListener('online', handleReturnFocusSync);
    document.addEventListener('visibilitychange', handleReturnFocusSync);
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
      document.removeEventListener('visibilitychange', handleReturnFocusSync);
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
    showToast(
      `${prefix}${PAPER_ACCOUNT_META[accountId].shortLabel} · ${side === 'LONG' ? 'Bought' : 'Sold'} ${qtyLabel} ${targetSym.symbol} @ ${currency === 'INR' ? '₹' : '$'}${px.toFixed(targetSym.pricePrecision)}${slTpNote ? ` (${slTpNote})` : ''}`,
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
    if (!allowCoinDcxRealTrading || !cloudState.token || !coinDcxLiveStatus?.connected) return;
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
    const onVisibility = () => {
      if (cancelled) return;
      if (isForeground()) {
        startTimer();
        void coordinateForegroundAuthRefresh().then(() => {
          if (!cancelled && isForeground()) {
            void refreshCoinDcxLiveAccount();
          }
        });
      } else {
        stopTimer();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }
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
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };
  }, [
    allowCoinDcxRealTrading,
    cloudState.token,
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
      setCustomTimeframes((prev) => {
        const next = prev.filter((item) => item !== tfToRemove);
        persistMobileCustomTimeframes(next);
        return next;
      });
      setTimeframe((cur) => (cur === tfToRemove ? '15m' : cur));
    },
    [hapticsEnabled],
  );

  const renderTimeframeMenuBody = () => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(3, 1fr)',
          gap: 5,
        }}
      >
        {MOBILE_TIMEFRAMES.map((tf) => {
          const active = timeframe === tf;
          return (
            <button
              key={tf}
              type="button"
              data-testid={`mobile-tf-opt-${tf}`}
              onClick={() => {
                triggerMobileHaptic('light', hapticsEnabled);
                setTimeframe(tf);
                setTimeframeDropdownOpen(false);
              }}
              style={{
                padding: '7px 4px',
                borderRadius: 7,
                border: `1px solid ${active ? P.accent : P.border}`,
                backgroundColor: active ? P.accent : P.surfaceAlt,
                color: active ? '#FFFFFF' : P.text,
                fontSize: 12,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              {tf}
            </button>
          );
        })}
      </div>

      {customTimeframes.length > 0 && (
        <div
          data-testid="mobile-custom-tf-chips"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 5,
            paddingTop: 6,
            borderTop: `1px solid ${P.border}`,
          }}
        >
          {customTimeframes.map((tf) => {
            const active = timeframe === tf;
            return (
              <div
                key={tf}
                data-testid={`mobile-custom-tf-chip-${tf}`}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  borderRadius: 7,
                  border: `1px solid ${active ? P.accent : P.borderStrong}`,
                  backgroundColor: active ? P.accent : P.surfaceAlt,
                  overflow: 'hidden',
                }}
              >
                <button
                  type="button"
                  data-testid={`mobile-tf-opt-${tf}`}
                  onClick={() => {
                    triggerMobileHaptic('light', hapticsEnabled);
                    setTimeframe(tf);
                    setTimeframeDropdownOpen(false);
                  }}
                  style={{
                    padding: '5px 7px',
                    border: 'none',
                    backgroundColor: 'transparent',
                    color: active ? '#FFFFFF' : P.text,
                    fontSize: 11.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  {tf}
                </button>
                <button
                  type="button"
                  data-testid={`mobile-custom-tf-remove-${tf}`}
                  aria-label={`Remove custom timeframe ${tf}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleRemoveCustomTimeframe(tf);
                  }}
                  style={{
                    padding: '5px 5px 5px 2px',
                    border: 'none',
                    backgroundColor: 'transparent',
                    color: active ? 'rgba(255,255,255,0.85)' : P.muted,
                    display: 'inline-flex',
                    alignItems: 'center',
                    cursor: 'pointer',
                  }}
                >
                  <X size={11} />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Touch-Friendly + Custom Timeframe Builder */}
      <div
        data-testid="mobile-custom-tf-section"
        onPointerDown={(e) => e.stopPropagation()}
        onTouchStart={(e) => e.stopPropagation()}
        style={{
          paddingTop: 6,
          borderTop: `1px solid ${P.border}`,
          display: 'flex',
          flexDirection: 'column',
          gap: 5,
        }}
      >
        <div style={{ fontSize: 10, fontWeight: 700, color: P.muted, letterSpacing: '0.03em' }}>
          + CUSTOM TIMEFRAME
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <input
            type="text"
            inputMode="numeric"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            data-testid="mobile-custom-tf-input"
            aria-label="Custom timeframe value"
            placeholder="e.g. 10, 3M"
            value={customTfInput}
            onPointerDown={(e) => e.stopPropagation()}
            onTouchStart={(e) => e.stopPropagation()}
            onChange={(e) => {
              setCustomTfInput(e.target.value);
              if (customTfError) setCustomTfError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleAddCustomTimeframe();
              }
            }}
            style={{
              flex: 1,
              minWidth: 0,
              height: 32,
              padding: '0 8px',
              borderRadius: 7,
              border: `1px solid ${customTfError ? P.red : P.borderStrong}`,
              backgroundColor: P.inputBg,
              color: P.textStrong,
              fontSize: 12,
              fontWeight: 700,
              outline: 'none',
            }}
          />
          <select
            data-testid="mobile-custom-tf-unit"
            aria-label="Custom timeframe unit"
            value={customTfUnit}
            onPointerDown={(e) => e.stopPropagation()}
            onTouchStart={(e) => e.stopPropagation()}
            onChange={(e) => {
              setCustomTfUnit(e.target.value as TimeframeUnit);
              if (customTfError) setCustomTfError(null);
            }}
            style={{
              height: 32,
              padding: '0 6px',
              borderRadius: 7,
              border: `1px solid ${P.borderStrong}`,
              backgroundColor: P.surfaceAlt,
              color: P.textStrong,
              fontSize: 11.5,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            {MOBILE_CUSTOM_UNIT_OPTIONS.map((opt) => {
              const shortUnitTag =
                opt.unit === 'm'
                  ? 'Min'
                  : opt.unit === 'h'
                    ? 'Hr'
                    : opt.unit === 'D'
                      ? 'Day'
                      : opt.unit === 'W'
                        ? 'Wk'
                        : 'Mo';
              return (
                <option key={opt.unit} value={opt.unit}>
                  {`${opt.unit} (${shortUnitTag})`}
                </option>
              );
            })}
          </select>
          <button
            type="button"
            data-testid="mobile-custom-tf-add-btn"
            onClick={handleAddCustomTimeframe}
            style={{
              height: 32,
              padding: '0 10px',
              borderRadius: 7,
              border: 'none',
              backgroundColor: P.accent,
              color: '#FFFFFF',
              fontSize: 11.5,
              fontWeight: 800,
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            Add
          </button>
        </div>
        {customTfError && (
          <div
            data-testid="mobile-custom-tf-error"
            role="alert"
            style={{ fontSize: 10.5, fontWeight: 600, color: P.red, lineHeight: 1.3 }}
          >
            {customTfError}
          </div>
        )}
      </div>
    </div>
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
    if (!selectedDrawingId || drawingsHidden) return null;
    const found = drawings.find((d) => d.id === selectedDrawingId) ?? null;
    if (!found) return null;
    return matchesInstrumentDrawing(found.instrumentId, activeSymbol.id, activeSymbol.symbol) ? found : null;
  }, [drawings, selectedDrawingId, drawingsHidden, activeSymbol.id, activeSymbol.symbol]);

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
    (vpConfig.vdp ? 1 : 0) +
    (vpConfig.tpo ? 1 : 0) +
    (vpConfig.volumeBubbles ? 1 : 0) +
    (vpConfig.footprint ? 1 : 0);
  const activeProfileOnlyCount =
    (vpConfig.vrvp ? 1 : 0) +
    (vpConfig.svp ? 1 : 0) +
    (vpConfig.vdp ? 1 : 0) +
    (vpConfig.tpo ? 1 : 0);
  const activeOrderflowOverlay = Boolean(vpConfig.volumeBubbles || vpConfig.footprint);
  const enabledIndicatorCount = indicators.filter((i) => i.enabled).length + activeVpCount;
  const filteredVpIndicators = useMemo(() => {
    const q = indicatorSearch.trim().toLowerCase();
    if (!q) return MOBILE_VP_INDICATORS;
    return MOBILE_VP_INDICATORS.filter(
      (vp) =>
        vp.name.toLowerCase().includes(q) ||
        vp.subtitle.toLowerCase().includes(q) ||
        'volume profile delta tpo bubbles big trades footprint orderflow'.includes(q),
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
      const enabledIndLabels = indicators
        .filter((i) => i.enabled)
        .map((i) => i.name || i.typeId || i.id);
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

      const res = await shareMobileChartSnapshot({
        dataUrl: snapshot.dataUrl,
        fileName: snapshot.fileName,
        title: snapshot.title,
        text: snapshot.caption,
      });

      if (res.ok) {
        triggerMobileHaptic('success', hapticsEnabled);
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
        const lvlNote = summaryParts.length > 0 ? ` (${summaryParts.join(', ')} included)` : '';
        if (res.method === 'download') {
          showToast(`Chart snapshot saved${lvlNote}.`, 2_800);
        } else if (res.method === 'web_share') {
          showToast(`Chart shared${lvlNote}.`, 2_600);
        }
      } else if (res.method !== 'cancelled') {
        showToast(res.error || 'Unable to share chart snapshot right now.', 3_200);
      }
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
    watchlistQuotes,
  ]);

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

  // Reusable Cloud Sync Auth/Connected Panel (used inside Desktop Modal & Mobile Bottom Sheet)
  const renderCloudSyncBody = () => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <input
        type="text"
        value={workerUrlInput}
        onChange={(e) => setWorkerUrlInput(e.target.value)}
        placeholder="Cloudflare Worker URL (https://insiderview-cloud-sync...workers.dev)"
        style={{
          backgroundColor: P.inputBg,
          border: `1px solid ${P.borderStrong}`,
          borderRadius: 7,
          padding: '7px 10px',
          color: P.text,
          fontSize: 11.5,
        }}
      />
      {!cloudState.user ? (
        <form onSubmit={handleCloudAuth} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <button
            type="button"
            disabled={googlePending}
            onClick={() => void handleMobileGoogleLogin()}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
              padding: '9px 12px',
              borderRadius: 7,
              border: `1px solid ${P.borderStrong}`,
              backgroundColor: P.surfaceAlt,
              color: P.textStrong,
              fontSize: 12.5,
              fontWeight: 600,
              cursor: googlePending ? 'wait' : 'pointer',
            }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
              <path fill="#EA4335" d="M12 10.2v3.9h5.5c-.2 1.3-1.5 3.9-5.5 3.9-3.3 0-6-2.7-6-6s2.7-6 6-6c1.9 0 3.1.8 3.9 1.5l2.7-2.6C16.9 3.3 14.7 2.4 12 2.4 6.7 2.4 2.4 6.7 2.4 12s4.3 9.6 9.6 9.6c5.5 0 9.2-3.9 9.2-9.4 0-.6-.1-1.1-.2-1.6H12z" />
            </svg>
            <span>{googlePending ? 'Waiting for Google Sign-In...' : 'Continue with Google'}</span>
          </button>

          <div style={{ display: 'flex', gap: 5 }}>
            {(['login', 'otp', 'register', 'reset'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => {
                  setAuthMode(m);
                  setOtpSent(false);
                  setSyncMsg(null);
                }}
                style={{
                  flex: 1,
                  padding: '6px 0',
                  borderRadius: 6,
                  border: `1px solid ${authMode === m ? P.accent : P.borderStrong}`,
                  backgroundColor: authMode === m ? P.accentSoft : P.inputBg,
                  color: authMode === m ? P.accentText : P.muted,
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                {m === 'login' ? 'Password' : m === 'otp' ? 'Email OTP' : m === 'register' ? 'Register' : 'Reset'}
              </button>
            ))}
          </div>
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="Email address"
            style={{
              backgroundColor: P.inputBg,
              border: `1px solid ${P.borderStrong}`,
              borderRadius: 7,
              padding: '8px 10px',
              color: P.text,
              fontSize: 12,
            }}
          />
          {authMode === 'otp' || authMode === 'reset' ? (
            otpSent && (
              <>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder={authMode === 'reset' ? 'Enter 6-digit reset code' : 'Enter 6-digit email code'}
                  style={{
                    backgroundColor: P.inputBg,
                    border: `1px solid ${P.accent}`,
                    borderRadius: 7,
                    padding: '8px 10px',
                    color: '#38BDF8',
                    fontSize: 14,
                    fontWeight: 700,
                    letterSpacing: 6,
                    textAlign: 'center',
                  }}
                />
                {authMode === 'reset' && (
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="New Password (min 8 chars)"
                    style={{
                      backgroundColor: P.inputBg,
                      border: `1px solid ${P.borderStrong}`,
                      borderRadius: 7,
                      padding: '8px 10px',
                      color: P.text,
                      fontSize: 12,
                    }}
                  />
                )}
              </>
            )
          ) : (
            <input
              type="password"
              required
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Password (min 8 chars)"
              style={{
                backgroundColor: P.inputBg,
                border: `1px solid ${P.borderStrong}`,
                borderRadius: 7,
                padding: '8px 10px',
                color: P.text,
                fontSize: 12,
              }}
            />
          )}
          <button
            type="submit"
            style={{
              padding: '9px 12px',
              borderRadius: 7,
              border: 'none',
              backgroundColor: P.accent,
              color: '#FFFFFF',
              fontSize: 12.5,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {authMode === 'reset'
              ? otpSent && otpCode.length === 6
                ? 'Reset Password & Sync'
                : 'Send 6-Digit Reset Code'
              : authMode === 'otp'
                ? otpSent && otpCode.length === 6
                  ? 'Verify 6-Digit Code & Sync'
                  : 'Send 6-Digit Email Code'
                : authMode === 'login'
                  ? 'Sign In & Sync With Desktop'
                  : 'Create Account & Sync'}
          </button>
        </form>
      ) : (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            padding: '10px 12px',
            borderRadius: 8,
            backgroundColor: isLight ? '#ECFDF5' : 'rgba(16, 185, 129, 0.1)',
            border: `1px solid ${isLight ? '#6EE7B7' : 'rgba(16, 185, 129, 0.35)'}`,
          }}
        >
          <div style={{ fontSize: 12 }}>
            <div style={{ color: isLight ? '#047857' : '#34D399', fontWeight: 700 }}>{cloudState.user.email}</div>
            <div style={{ fontSize: 11, color: P.muted }}>
              {drawings.length} drawings · {indicators.length} indicators · {alerts.length} alerts
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '5px 9px',
                borderRadius: 999,
                border: '1px solid rgba(16,185,129,0.4)',
                backgroundColor: 'rgba(16,185,129,0.14)',
                color: isLight ? '#047857' : '#34D399',
                fontSize: 11,
                fontWeight: 700,
              }}
            >
              <CheckCircle2 size={12} />
              Auto-Sync ON
            </span>
            <button
              type="button"
              onClick={handleSignOut}
              title="Sign Out"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '6px 9px',
                borderRadius: 6,
                border: '1px solid rgba(239,68,68,0.45)',
                backgroundColor: 'rgba(239,68,68,0.12)',
                color: '#FCA5A5',
                fontSize: 11.5,
                cursor: 'pointer',
              }}
            >
              <LogOut size={12} />
            </button>
          </div>
        </div>
      )}

      {syncMsg && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            fontSize: 11.5,
            color: syncMsg.ok ? (isLight ? '#047857' : '#34D399') : '#FCA5A5',
          }}
        >
          {syncMsg.ok ? <CheckCircle2 size={13} /> : <CloudOff size={13} />}
          <span>{syncMsg.text}</span>
        </div>
      )}
    </div>
  );

  // Reusable Object Tree Panel (used inside Desktop Web Right Dock & Mobile Object Tree Sheet)
  const renderObjectTreeBody = () => {
    const displayedDrawings = (objectTreeScope === 'all' ? drawings : symbolDrawings)
      .slice()
      .sort((a, b) => (b.updatedAtMs ?? b.createdAtMs ?? 0) - (a.updatedAtMs ?? a.createdAtMs ?? 0));

    const handleSelectObjectTreeDrawing = (d: ChartDrawingObject) => {
      triggerMobileHaptic('light', hapticsEnabled);
      if (!isSameInstrumentId(d.instrumentId, activeSymbol.id)) {
        // Preserve selected drawing across instrument switch so the tapped object stays highlighted
        preserveDrawingSelectionRef.current = true;
        const targetEntry =
          customOptionSymbols.find((s) => isSameInstrumentId(s.id, d.instrumentId)) ??
          mobileCatalog.find((s) => isSameInstrumentId(s.id, d.instrumentId));
        if (targetEntry) {
          setSelectedInstrumentId(targetEntry.id);
        } else {
          setSelectedInstrumentId(d.instrumentId);
        }
      }
      setSelectedDrawingId(d.id);
      if (!isDesktopWeb) {
        setActiveSheet('none');
      }
    };

    return (
      <div
        data-testid="object-tree-panel-body"
        style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
      >
        {/* Scope Switcher: This Chart vs All Charts */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: 4,
            padding: 3,
            borderRadius: 8,
            backgroundColor: P.inputBg,
            border: `1px solid ${P.borderStrong}`,
          }}
        >
          <button
            type="button"
            data-testid="mobile-object-tree-scope-chart"
            onClick={() => setObjectTreeScope('chart')}
            style={{
              padding: '5px 6px',
              borderRadius: 6,
              border: 'none',
              backgroundColor: objectTreeScope === 'chart' ? P.accentSoft : 'transparent',
              color: objectTreeScope === 'chart' ? P.accentText : P.muted,
              fontSize: 11,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            This Chart ({symbolDrawings.length})
          </button>
          <button
            type="button"
            data-testid="mobile-object-tree-scope-all"
            onClick={() => setObjectTreeScope('all')}
            style={{
              padding: '5px 6px',
              borderRadius: 6,
              border: 'none',
              backgroundColor: objectTreeScope === 'all' ? P.accentSoft : 'transparent',
              color: objectTreeScope === 'all' ? P.accentText : P.muted,
              fontSize: 11,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            All Charts ({drawings.length})
          </button>
        </div>

        {/* Drawings List Section */}
        <div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6, gap: 6 }}>
            <span style={{ fontSize: 11, fontWeight: 700, color: P.muted }}>
              DRAWINGS ({displayedDrawings.length})
            </span>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <button
                type="button"
                data-testid="mobile-object-tree-toggle-hide-all"
                onClick={() => {
                  triggerMobileHaptic('light', hapticsEnabled);
                  setDrawingsHidden((h) => !h);
                }}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '2px 7px',
                  borderRadius: 6,
                  border: `1px solid ${drawingsHidden ? '#F59E0B' : P.borderStrong}`,
                  backgroundColor: drawingsHidden ? 'rgba(245,158,11,0.16)' : P.surfaceAlt,
                  color: drawingsHidden ? '#FBBF24' : P.text,
                  fontSize: 10.5,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                {drawingsHidden ? <EyeOff size={11} /> : <Eye size={11} />}
                <span>{drawingsHidden ? 'Hidden' : 'Visible'}</span>
              </button>
              {displayedDrawings.length > 0 && (
                <button
                  type="button"
                  data-testid="mobile-object-tree-clear-all"
                  onClick={() => {
                    triggerMobileHaptic('medium', hapticsEnabled);
                    if (objectTreeScope === 'all') handleClearAllDrawings();
                    else handleClearSymbolDrawings();
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 3,
                    padding: '2px 7px',
                    borderRadius: 6,
                    border: '1px solid rgba(239,68,68,0.45)',
                    backgroundColor: 'rgba(239,68,68,0.12)',
                    color: '#F87171',
                    fontSize: 10.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  <Trash2 size={11} />
                  <span>Clear All</span>
                </button>
              )}
            </div>
          </div>

          {displayedDrawings.length === 0 ? (
            <div
              data-testid="mobile-object-tree-empty"
              style={{
                padding: '12px 10px',
                borderRadius: 8,
                backgroundColor: P.inputBg,
                border: `1px dashed ${P.borderStrong}`,
                fontSize: 11.5,
                color: P.muted,
                textAlign: 'center',
              }}
            >
              <div>
                {objectTreeScope === 'chart'
                  ? `No drawings on ${activeSymbol.symbol}.`
                  : 'No drawings saved yet.'}
              </div>
              {objectTreeScope === 'chart' && drawings.length > 0 && (
                <button
                  type="button"
                  onClick={() => setObjectTreeScope('all')}
                  style={{
                    marginTop: 6,
                    border: 'none',
                    background: 'transparent',
                    color: P.accentText,
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: 'pointer',
                    textDecoration: 'underline',
                  }}
                >
                  View all {drawings.length} drawing{drawings.length > 1 ? 's' : ''}
                </button>
              )}
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              {displayedDrawings.map((d) => {
                const isSelected = selectedDrawingId === d.id;
                const isVisible = d.visible !== false;
                const summary = getDrawingSummaryText(d);
                const symBadge = formatDrawingInstrumentBadge(d.instrumentId);
                return (
                  <div
                    key={d.id}
                    data-testid={`object-tree-drawing-${d.id}`}
                    onClick={() => handleSelectObjectTreeDrawing(d)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 6,
                      padding: '7px 8px',
                      borderRadius: 8,
                      backgroundColor: isSelected ? P.accentSoft : P.inputBg,
                      border: `1px solid ${isSelected ? P.accent : P.borderStrong}`,
                      opacity: isVisible ? 1 : 0.55,
                      fontSize: 11.5,
                      cursor: 'pointer',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0, flex: 1 }}>
                      <span
                        style={{
                          width: 8,
                          height: 8,
                          borderRadius: 999,
                          backgroundColor: d.color || '#38BDF8',
                          flexShrink: 0,
                        }}
                      />
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 5,
                            fontWeight: 700,
                            color: P.textStrong,
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {getDrawingToolLabel(d.tool)}
                          </span>
                          {objectTreeScope === 'all' && (
                            <span
                              style={{
                                fontSize: 9.5,
                                fontWeight: 700,
                                padding: '1px 5px',
                                borderRadius: 4,
                                backgroundColor: P.surfaceAlt,
                                color: P.muted,
                                flexShrink: 0,
                              }}
                            >
                              {symBadge}
                            </span>
                          )}
                        </div>
                        {summary && (
                          <div
                            style={{
                              fontSize: 10,
                              color: P.muted,
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              fontVariantNumeric: 'tabular-nums',
                            }}
                          >
                            {summary}
                          </div>
                        )}
                      </div>
                    </div>

                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
                      <button
                        type="button"
                        data-testid={`object-tree-visible-${d.id}`}
                        aria-label={isVisible ? 'Hide Drawing' : 'Show Drawing'}
                        title={isVisible ? 'Hide Drawing' : 'Show Drawing'}
                        onClick={(e) => {
                          e.stopPropagation();
                          triggerMobileHaptic('light', hapticsEnabled);
                          handleUpdateDrawing({ ...d, visible: !isVisible });
                        }}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: isVisible ? P.muted : '#FBBF24',
                          cursor: 'pointer',
                          padding: 4,
                        }}
                      >
                        {isVisible ? <Eye size={13} /> : <EyeOff size={13} />}
                      </button>
                      <button
                        type="button"
                        data-testid={`object-tree-lock-${d.id}`}
                        aria-label={d.locked ? 'Unlock Drawing' : 'Lock Drawing'}
                        title={d.locked ? 'Unlock Drawing' : 'Lock Drawing'}
                        onClick={(e) => {
                          e.stopPropagation();
                          triggerMobileHaptic('light', hapticsEnabled);
                          handleUpdateDrawing({ ...d, locked: !d.locked });
                        }}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: d.locked ? '#FBBF24' : P.muted,
                          cursor: 'pointer',
                          padding: 4,
                        }}
                      >
                        {d.locked ? <Lock size={13} /> : <Unlock size={13} />}
                      </button>
                      <button
                        type="button"
                        data-testid={`object-tree-settings-${d.id}`}
                        aria-label="Drawing Settings"
                        title="Drawing Settings"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleSelectObjectTreeDrawing(d);
                          setDrawingSettingsOpen(true);
                        }}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: P.accentText,
                          cursor: 'pointer',
                          padding: 4,
                        }}
                      >
                        <Settings size={13} />
                      </button>
                      <button
                        type="button"
                        data-testid={`object-tree-delete-${d.id}`}
                        aria-label="Delete Drawing"
                        title="Delete Drawing"
                        onClick={(e) => {
                          e.stopPropagation();
                          triggerMobileHaptic('light', hapticsEnabled);
                          handleDeleteDrawing(d.id);
                        }}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: '#F87171',
                          cursor: 'pointer',
                          padding: 4,
                        }}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Active Indicators Section */}
        <div style={{ paddingTop: 10, borderTop: `1px solid ${P.border}` }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
            <span style={{ fontSize: 11, fontWeight: 700, color: P.muted }}>ACTIVE INDICATORS ({indicators.length})</span>
            <button
              type="button"
              onClick={() => {
                if (isDesktopWeb) {
                  setIndicatorsModalOpen(true);
                } else {
                  setActiveSheet('none');
                  setIndicatorsDropdownOpen(true);
                }
              }}
              style={{
                border: 'none',
                background: 'transparent',
                color: P.accentText,
                fontSize: 11,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              + Add
            </button>
          </div>
          {indicators.length === 0 ? (
            <div style={{ fontSize: 11, color: P.muted }}>No active indicators on this chart.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              {indicators.map((ind) => (
                <div
                  key={ind.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 6,
                    padding: '6px 8px',
                    borderRadius: 6,
                    backgroundColor: P.inputBg,
                    border: `1px solid ${P.borderStrong}`,
                    fontSize: 11.5,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                    <span style={{ width: 7, height: 7, borderRadius: 999, backgroundColor: ind.color || '#38BDF8', flexShrink: 0 }} />
                    <span style={{ fontWeight: 600, color: ind.enabled ? P.textStrong : P.muted }}>{ind.name}</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    {isDesktopWeb && (
                      <select
                        aria-label={`MTF for ${ind.name}`}
                        value={ind.mtfTimeframe || 'chart'}
                        onChange={(e) => {
                          const nextTf = e.target.value as IndicatorMtfTimeframe;
                          const nowMs = Date.now();
                          setIndicators((prev) =>
                            prev.map((it) => (it.id === ind.id ? { ...it, mtfTimeframe: nextTf, updatedAtMs: nowMs } : it)),
                          );
                        }}
                        style={{
                          backgroundColor: P.surfaceAlt,
                          border: `1px solid ${P.borderStrong}`,
                          borderRadius: 4,
                          color: P.text,
                          fontSize: 10,
                          padding: '2px 4px',
                        }}
                      >
                        <option value="chart">Chart</option>
                        <option value="15m">15m</option>
                        <option value="1h">1h</option>
                        <option value="4h">4h</option>
                        <option value="1D">1D</option>
                      </select>
                    )}
                    <button
                      type="button"
                      onClick={() => handleToggleIndicatorVisible(ind.id)}
                      style={{ background: 'transparent', border: 'none', color: P.muted, cursor: 'pointer', padding: 2 }}
                    >
                      {ind.enabled ? <Eye size={12} /> : <EyeOff size={12} />}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteIndicator(ind.id)}
                      style={{ background: 'transparent', border: 'none', color: '#F87171', cursor: 'pointer', padding: 2 }}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  };

  // Reusable Alerts Panel (used inside Desktop Right Dock & Mobile Alerts Sheet)
  const renderAlertsBody = () => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <form onSubmit={handleCreateAlert} style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
          <select
            value={normalizeAlertSourceKind(alertSourceKind)}
            onChange={(e) => {
              const nextKind = e.target.value as AlertSourceKind;
              setAlertSourceKind(nextKind);
              if (nextKind === 'indicator_rsi') {
                setAlertPeriod('14');
                setAlertThreshold('70');
              } else if (nextKind === 'indicator_ema') {
                setAlertPeriod('20');
                setAlertThreshold('0');
              } else if (nextKind === 'indicator_supertrend') {
                setAlertPeriod('10');
                setAlertThreshold('0');
              } else {
                setAlertThreshold('0');
              }
            }}
            style={{
              backgroundColor: P.inputBg,
              border: `1px solid ${P.borderStrong}`,
              borderRadius: 6,
              padding: '6px 8px',
              color: P.text,
              fontSize: 11.5,
            }}
          >
            <option value="price">Price Alert</option>
            <option value="indicator_rsi">RSI Alert</option>
            <option value="indicator_ema">EMA Cross</option>
            <option value="indicator_supertrend">Supertrend</option>
            <option value="indicator_vwap">VWAP Cross</option>
            <option value="indicator_macd">MACD Cross</option>
          </select>
          <select
            value={alertCondition}
            onChange={(e) => setAlertCondition(e.target.value as PriceAlertCondition)}
            style={{
              backgroundColor: P.inputBg,
              border: `1px solid ${P.borderStrong}`,
              borderRadius: 6,
              padding: '6px 8px',
              color: P.text,
              fontSize: 11.5,
            }}
          >
            <option value="crossing_up">Crossing Up</option>
            <option value="crossing_down">Crossing Down</option>
            <option value="crossing">Crossing Either</option>
            <option value="greater_than">Greater Than</option>
            <option value="less_than">Less Than</option>
          </select>
        </div>

        {alertSourceKind === 'price' ? (
          <input
            type="number"
            step="any"
            value={alertTargetPrice}
            onChange={(e) => setAlertTargetPrice(e.target.value)}
            placeholder={`Target price (${activeSymbol.symbol})`}
            style={{
              backgroundColor: P.inputBg,
              border: `1px solid ${P.borderStrong}`,
              borderRadius: 6,
              padding: '7px 9px',
              color: P.text,
              fontSize: 12,
            }}
          />
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
            <input
              type="number"
              value={alertPeriod}
              onChange={(e) => setAlertPeriod(e.target.value)}
              placeholder="Period"
              style={{
                backgroundColor: P.inputBg,
                border: `1px solid ${P.borderStrong}`,
                borderRadius: 6,
                padding: '6px 8px',
                color: P.text,
                fontSize: 12,
              }}
            />
            <input
              type="number"
              step="any"
              value={alertThreshold}
              onChange={(e) => setAlertThreshold(e.target.value)}
              placeholder="Level"
              style={{
                backgroundColor: P.inputBg,
                border: `1px solid ${P.borderStrong}`,
                borderRadius: 6,
                padding: '6px 8px',
                color: P.text,
                fontSize: 12,
              }}
            />
          </div>
        )}

        {/* Alert Sound Selector (4 distinct chimes with instant live preview) */}
        <div
          data-testid="mobile-alert-sound-picker"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 5,
            padding: '7px 8px',
            borderRadius: 7,
            backgroundColor: P.inputBg,
            border: `1px solid ${P.border}`,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span style={{ fontSize: 10.5, fontWeight: 700, color: P.muted, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <Volume2 size={12} color={P.accentText} /> Alert Sound
            </span>
            <button
              type="button"
              data-testid="mobile-alert-sound-preview-btn"
              onClick={() => alertAudioManager.playChime(alertSoundType)}
              style={{
                padding: '2px 7px',
                borderRadius: 5,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.surface,
                color: P.accentText,
                fontSize: 10,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Test Tone
            </button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 5 }}>
            {ALERT_SOUND_OPTIONS.map((opt) => {
              const active = alertSoundType === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  data-testid={`mobile-alert-sound-${opt.id}`}
                  onClick={() => handleSelectAlertSound(opt.id, true)}
                  style={{
                    padding: '5px 4px',
                    borderRadius: 6,
                    border: `1px solid ${active ? P.accent : P.borderStrong}`,
                    backgroundColor: active ? P.accentSoft : P.surface,
                    color: active ? P.accentText : P.text,
                    fontSize: 10.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  {opt.shortLabel}
                </button>
              );
            })}
          </div>
        </div>

        <button
          type="submit"
          style={{
            padding: '7px 10px',
            borderRadius: 6,
            border: 'none',
            backgroundColor: P.accent,
            color: '#FFFFFF',
            fontSize: 12,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          + Create Alert ({activeSymbol.symbol})
        </button>
      </form>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {alerts.length === 0 ? (
          <div style={{ fontSize: 11.5, color: P.muted, textAlign: 'center', padding: '14px 6px' }}>
            No active alerts yet. Create one above — alerts sync with Desktop automatically.
          </div>
        ) : (
          alerts.map((al) => (
            <div
              key={al.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 6,
                padding: '7px 9px',
                borderRadius: 7,
                backgroundColor: P.inputBg,
                border: `1px solid ${al.status === 'TRIGGERED' ? 'rgba(16,185,129,0.5)' : P.borderStrong}`,
                fontSize: 11.5,
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 700, color: P.textStrong }}>
                  {al.symbol} · {al.drawingId ? 'H-RAY ALERT' : (al.sourceKind || 'price').toUpperCase()}
                </div>
                <div style={{ fontSize: 10.5, color: P.muted }}>
                  {al.condition.replace('_', ' ')} @ {al.targetPrice}
                  {' · '}
                  {getAlertSoundLabel(al.soundType || alertSoundType)}
                  {al.message ? ` · ${al.message}` : ''}
                  {al.status === 'TRIGGERED' ? ' · Triggered' : ''}
                </div>
              </div>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
                <button
                  type="button"
                  onClick={() => alertAudioManager.playChime(normalizeAlertSoundType(al.soundType, alertSoundType))}
                  style={{ background: 'transparent', border: 'none', color: P.accentText, cursor: 'pointer', padding: 3 }}
                  aria-label="Preview Alert Sound"
                  title="Preview Alert Sound"
                >
                  <Volume2 size={13} />
                </button>
                <button
                  type="button"
                  onClick={() => handleDeleteAlert(al.id)}
                  style={{ background: 'transparent', border: 'none', color: '#F87171', cursor: 'pointer', padding: 3 }}
                  aria-label="Delete Alert"
                >
                  <Trash2 size={13} />
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );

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
          backgroundColor: P.bg,
          color: P.muted,
          fontSize: 12,
          fontWeight: 700,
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
      data-layout-mode={isDesktopWeb ? 'desktop-web' : 'mobile'}
      style={{
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
        height: '100%',
        backgroundColor: P.bg,
        color: P.text,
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
      {/* ==================== TOP HEADER BAR (Desktop Pro Toolbar / Mobile Compact Bar) ==================== */}
      {(isDesktopWeb || (!mobileFullscreen && mobilePrimaryTab === 'chart')) && (
      <header
        data-testid={isDesktopWeb ? 'web-desktop-shell' : 'web-mobile-header'}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: isDesktopWeb ? 8 : 6,
          padding: isDesktopWeb ? '0 10px' : '7px 8px',
          paddingTop: isDesktopWeb ? 0 : 'calc(7px + env(safe-area-inset-top, 0px))',
          height: isDesktopWeb ? 44 : 'auto',
          minHeight: 44,
          backgroundColor: P.surface,
          borderBottom: `1px solid ${P.border}`,
          flexWrap: isDesktopWeb ? 'nowrap' : 'wrap',
          zIndex: 30,
        }}
      >
        {/* Brand Logo (Desktop Web) */}
        {isDesktopWeb && (
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 7,
              paddingRight: 8,
              borderRight: `1px solid ${P.border}`,
              flexShrink: 0,
            }}
          >
            <div
              style={{
                width: 24,
                height: 24,
                borderRadius: 6,
                background: 'linear-gradient(135deg, #2962FF 0%, #3B82F6 100%)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#FFFFFF',
                boxShadow: '0 2px 8px rgba(41,98,255,0.35)',
              }}
            >
              <Activity size={14} strokeWidth={2.5} />
            </div>
            <span style={{ fontSize: 13.5, fontWeight: 800, color: P.textStrong, letterSpacing: '-0.02em' }}>
              Insiderview
            </span>
            <span
              style={{
                fontSize: 9.5,
                fontWeight: 700,
                padding: '1px 5px',
                borderRadius: 4,
                backgroundColor: P.accentSoft,
                color: P.accentText,
                letterSpacing: '0.04em',
              }}
            >
              WEB
            </span>
          </div>
        )}

        {/* Symbol Picker Button (Enlarged spacious search bar on Mobile since Chart Type moved to Bottom Strip!) */}
        <button
          type="button"
          data-testid="mobile-symbol-btn"
          onClick={() => setSymbolPickerOpen(true)}
          title="Search Symbol (Ctrl+K)"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: isDesktopWeb ? 'center' : 'flex-start',
            gap: isDesktopWeb ? 6 : 8,
            padding: isDesktopWeb ? '5px 10px' : '7px 12px',
            minHeight: isDesktopWeb ? undefined : 36,
            borderRadius: isDesktopWeb ? 7 : 10,
            border: `1px solid ${P.borderStrong}`,
            backgroundColor: P.surfaceAlt,
            color: P.textStrong,
            fontSize: isDesktopWeb ? 12.5 : 13.5,
            fontWeight: 800,
            cursor: 'pointer',
            flex: isDesktopWeb ? undefined : '1 1 auto',
            minWidth: isDesktopWeb ? undefined : 132,
            maxWidth: isDesktopWeb ? undefined : 240,
            flexShrink: isDesktopWeb ? 0 : 1,
            overflow: 'hidden',
          }}
        >
          <Search size={isDesktopWeb ? 13 : 15} color={P.infoIcon} style={{ flexShrink: 0 }} />
          <span
            style={{
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              flex: isDesktopWeb ? undefined : 1,
              textAlign: 'left',
            }}
          >
            {activeSymbol.symbol}
          </span>
          {isDesktopWeb && (
            <span style={{ fontSize: 10, color: P.muted, fontWeight: 600 }}>
              {activeSymbol.category}
            </span>
          )}
        </button>

        {/* Timeframe Compact Dropdown (Desktop Web Top Bar — shifted to Bottom Bar on Mobile!) */}
        {isDesktopWeb && (
        <div style={{ position: 'relative', flexShrink: 0 }}>
          <button
            type="button"
            data-testid="mobile-timeframe-btn"
            aria-label="Select Timeframe"
            onClick={() => {
              setTimeframeDropdownOpen((o) => !o);
              setChartTypeDropdownOpen(false);
              setIndicatorsDropdownOpen(false);
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '5px 9px',
              borderRadius: 7,
              border: `1px solid ${timeframeDropdownOpen ? P.accent : P.borderStrong}`,
              backgroundColor: timeframeDropdownOpen ? P.accentSoft : P.surfaceAlt,
              color: timeframeDropdownOpen ? P.accentText : P.textStrong,
              fontSize: 12,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            <span>{timeframe}</span>
            <span style={{ fontSize: 9, opacity: 0.75 }}>▾</span>
          </button>

          {timeframeDropdownOpen && (
            <>
              <div
                onClick={() => setTimeframeDropdownOpen(false)}
                style={{ position: 'fixed', inset: 0, zIndex: 54 }}
              />
              <div
                data-testid="mobile-timeframe-menu"
                style={{
                  position: 'absolute',
                  top: 'calc(100% + 6px)',
                  left: 0,
                  zIndex: 55,
                  width: 274,
                  padding: 9,
                  borderRadius: 10,
                  backgroundColor: P.surface,
                  border: `1px solid ${P.borderStrong}`,
                  boxShadow: '0 14px 36px rgba(0,0,0,0.48)',
                }}
              >
                {renderTimeframeMenuBody()}
              </div>
            </>
          )}
        </div>
        )}

        {/* Chart / Candle Type Icon Button + Dropdown (Desktop Web Top Bar — shifted to Bottom Bar on Mobile!) */}
        {isDesktopWeb && (
        <div style={{ position: 'relative', flexShrink: 0 }}>
          <button
            type="button"
            data-testid="mobile-chart-type-btn"
            aria-label="Chart Type"
            title={MOBILE_CHART_TYPES.find((c) => c.id === chartType)?.label || 'Candles'}
            onClick={() => {
              setChartTypeDropdownOpen((o) => !o);
              setTimeframeDropdownOpen(false);
              setIndicatorsDropdownOpen(false);
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 3,
              padding: '5px 8px',
              borderRadius: 7,
              border: `1px solid ${chartTypeDropdownOpen ? P.accent : P.borderStrong}`,
              backgroundColor: chartTypeDropdownOpen ? P.accentSoft : P.surfaceAlt,
              color: P.textStrong,
              cursor: 'pointer',
            }}
          >
            <ChartTypeGlyph type={chartType} size={15} color={P.textStrong} />
            <span style={{ fontSize: 9, opacity: 0.75 }}>▾</span>
          </button>

          {chartTypeDropdownOpen && (
            <>
              <div
                onClick={() => setChartTypeDropdownOpen(false)}
                style={{ position: 'fixed', inset: 0, zIndex: 54 }}
              />
              <div
                data-testid="mobile-chart-type-menu"
                style={{
                  position: 'absolute',
                  top: 'calc(100% + 6px)',
                  left: 0,
                  zIndex: 55,
                  minWidth: 168,
                  padding: 6,
                  borderRadius: 10,
                  backgroundColor: P.surface,
                  border: `1px solid ${P.borderStrong}`,
                  boxShadow: '0 14px 36px rgba(0,0,0,0.48)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 3,
                }}
              >
                {MOBILE_CHART_TYPES.map((ct) => {
                  const active = chartType === ct.id;
                  return (
                    <button
                      key={ct.id}
                      type="button"
                      data-testid={`mobile-ct-opt-${ct.id}`}
                      onClick={() => {
                        triggerMobileHaptic('light', hapticsEnabled);
                        setChartType(ct.id);
                        setChartTypeDropdownOpen(false);
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 9,
                        padding: '7px 10px',
                        borderRadius: 7,
                        border: 'none',
                        backgroundColor: active ? P.accentSoft : 'transparent',
                        color: active ? P.accentText : P.text,
                        fontSize: 12,
                        fontWeight: active ? 700 : 600,
                        textAlign: 'left',
                        cursor: 'pointer',
                      }}
                    >
                      <ChartTypeGlyph type={ct.id} size={15} color={active ? P.accentText : P.text} />
                      <span>{ct.label}</span>
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>
        )}

        {/* Mobile Indicators & Timeframe moved cleanly to Bottom Chart Bar */}

        {/* Desktop Pro Action Controls: Indicators · Load History · Fit View · Theme */}
        {isDesktopWeb && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 5,
              paddingLeft: 8,
              borderLeft: `1px solid ${P.border}`,
              flexShrink: 0,
            }}
          >
            <button
              type="button"
              data-testid="web-indicators-btn"
              onClick={() => setIndicatorsModalOpen(true)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '5px 9px',
                borderRadius: 7,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.surfaceAlt,
                color: P.text,
                fontSize: 11.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <SlidersHorizontal size={12} color="#38BDF8" />
              <span>Indicators</span>
              {enabledIndicatorCount > 0 && (
                <span
                  style={{
                    fontSize: 10,
                    padding: '0 5px',
                    borderRadius: 999,
                    backgroundColor: P.accentSoft,
                    color: P.accentText,
                    fontWeight: 700,
                  }}
                >
                  {enabledIndicatorCount}
                </span>
              )}
            </button>

            <button
              type="button"
              data-testid="web-load-history-btn"
              disabled={backfillingHistory || !hasMoreHistory}
              onClick={() => void loadOlderHistory()}
              title={
                hasMoreHistory
                  ? 'Load 500 older historical candles (also auto-loads as you scroll left)'
                  : 'All available historical candles loaded'
              }
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '5px 9px',
                borderRadius: 7,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.surfaceAlt,
                color: hasMoreHistory ? P.text : P.muted,
                fontSize: 11.5,
                fontWeight: 600,
                cursor: backfillingHistory || !hasMoreHistory ? 'default' : 'pointer',
                opacity: hasMoreHistory ? 1 : 0.6,
              }}
            >
              <History size={12} color={backfillingHistory ? '#FBBF24' : '#38BDF8'} />
              <span>{backfillingHistory ? 'Loading...' : hasMoreHistory ? '+History' : 'Full History'}</span>
            </button>

            <button
              type="button"
              onClick={() => controllerRef.current?.fitContent()}
              title="Reset / Fit Chart View"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 28,
                height: 28,
                borderRadius: 7,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.surfaceAlt,
                color: P.muted,
                cursor: 'pointer',
              }}
            >
              <Maximize2 size={13} />
            </button>

            <button
              type="button"
              data-testid="web-share-chart-btn"
              disabled={sharingChart}
              onClick={() => void handleShareChart()}
              title="Share / Download Chart Snapshot with Levels"
              aria-label="Share Chart"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 28,
                height: 28,
                borderRadius: 7,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.surfaceAlt,
                color: P.text,
                cursor: sharingChart ? 'wait' : 'pointer',
                opacity: sharingChart ? 0.6 : 1,
              }}
            >
              <Share2 size={13} />
            </button>

            <button
              type="button"
              data-testid="web-theme-toggle-btn"
              onClick={() => setAppTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
              title={`Switch to ${isLight ? 'Dark' : 'Light'} Theme`}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 28,
                height: 28,
                borderRadius: 7,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.surfaceAlt,
                color: isLight ? '#D97706' : '#FBBF24',
                cursor: 'pointer',
              }}
            >
              {isLight ? <Moon size={13} /> : <Sun size={13} />}
            </button>
          </div>
        )}

        {/* Right Side: Live Price + Market Closed Badge + Cloud Sync Badge + Right Dock Toggle */}
        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 7, flexShrink: 0 }}>
          {displayPrice !== null && (() => {
            const showLivePriceColor = isOnline && isMarketOpen;
            const headerPriceColor = !showLivePriceColor ? P.muted : isBullBar ? P.green : P.red;
            return (
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <span
                  ref={liveTickDotRef}
                  data-testid="mobile-header-price-dot"
                  aria-hidden="true"
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: 999,
                    backgroundColor: !showLivePriceColor ? '#64748B' : isBullBar ? P.green : P.red,
                    boxShadow: !showLivePriceColor
                      ? 'none'
                      : isBullBar
                        ? '0 0 7px rgba(16,185,129,0.75)'
                        : '0 0 7px rgba(244,63,94,0.75)',
                    transition: 'background-color 120ms ease, box-shadow 120ms ease',
                    flexShrink: 0,
                  }}
                />
                <span
                  ref={livePriceSpanRef}
                  data-testid="mobile-header-price"
                  style={{
                    fontSize: 13,
                    fontWeight: 700,
                    color: headerPriceColor,
                    textShadow: 'none',
                    fontVariantNumeric: 'tabular-nums',
                    transition: 'color 90ms ease',
                  }}
                >
                  {displayPrice.toFixed(activeSymbol.pricePrecision)}
                </span>
                {!isMarketOpen && (
                  <span
                    data-testid="mobile-market-closed-badge"
                    style={{
                      fontSize: 9,
                      fontWeight: 800,
                      letterSpacing: '0.03em',
                      padding: '1.5px 5px',
                      borderRadius: 4,
                      backgroundColor: isLight ? '#E2E8F0' : 'rgba(100, 116, 139, 0.24)',
                      color: isLight ? '#475569' : '#94A3B8',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    CLOSED
                  </span>
                )}
                {isDesktopWeb && barDeltaPct !== null && (
                  <span
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      color: headerPriceColor,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {barDeltaPct >= 0 ? '+' : ''}
                    {barDeltaPct.toFixed(2)}%
                  </span>
                )}
              </div>
            );
          })()}

          {isDesktopWeb && (
            <button
              type="button"
              data-testid="mobile-cloud-badge"
              onClick={() => setCloudModalOpen((o) => !o)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '5px 10px',
                borderRadius: 999,
                border: `1px solid ${cloudState.user ? 'rgba(16,185,129,0.5)' : P.borderStrong}`,
                backgroundColor: cloudState.user
                  ? isLight
                    ? '#ECFDF5'
                    : 'rgba(16,185,129,0.14)'
                  : P.surfaceAlt,
                color: cloudState.user ? (isLight ? '#047857' : '#6EE7B7') : P.muted,
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <Cloud size={12} />
              <span>
                {cloudState.user
                  ? cloudState.user.displayName || 'Synced'
                  : 'Sign In · Sync'}
              </span>
            </button>
          )}

          {!isDesktopWeb && mobilePrimaryTab === 'chart' && (
            <button
              type="button"
              data-testid="mobile-header-share-btn"
              title="Share Chart with Levels"
              aria-label="Share Chart"
              disabled={sharingChart}
              onClick={() => void handleShareChart()}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 34,
                height: 34,
                borderRadius: 9,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.surfaceAlt,
                color: P.infoIcon,
                cursor: sharingChart ? 'wait' : 'pointer',
                opacity: sharingChart ? 0.6 : 1,
                flexShrink: 0,
              }}
            >
              <Share2 size={14} />
            </button>
          )}

          {!isDesktopWeb && (
            <button
              type="button"
              data-testid="mobile-header-fullscreen-btn"
              title="Landscape Fullscreen Chart"
              aria-label="Landscape Fullscreen Chart"
              onClick={handleToggleMobileFullscreen}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 34,
                height: 34,
                borderRadius: 9,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.surfaceAlt,
                color: P.text,
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              <Maximize2 size={14} />
            </button>
          )}

          {isDesktopWeb && (
            <button
              type="button"
              data-testid="web-toggle-dock-btn"
              onClick={() => setRightDockOpen((o) => !o)}
              title={rightDockOpen ? 'Collapse Right Watchlist Dock' : 'Expand Right Watchlist Dock'}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 28,
                height: 28,
                borderRadius: 7,
                border: `1px solid ${rightDockOpen ? P.accent : P.borderStrong}`,
                backgroundColor: rightDockOpen ? P.accentSoft : P.surfaceAlt,
                color: rightDockOpen ? P.accentText : P.muted,
                cursor: 'pointer',
              }}
            >
              <PanelRight size={14} />
            </button>
          )}
        </div>
      </header>
      )}

      {/* Offline / No Internet Connection Banner */}
      {!isOnline && (
        <div
          data-testid="mobile-offline-banner"
          role="status"
          aria-live="assertive"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 7,
            padding: '6px 12px',
            backgroundColor: 'rgba(239, 68, 68, 0.16)',
            borderBottom: '1px solid rgba(239, 68, 68, 0.42)',
            color: isLight ? '#B91C1C' : '#FCA5A5',
            fontSize: 11.5,
            fontWeight: 700,
            letterSpacing: '0.01em',
            flexShrink: 0,
            zIndex: 35,
          }}
        >
          <WifiOff size={13} aria-hidden="true" />
          <span>No internet connection · Showing cached data</span>
          <button
            type="button"
            data-testid="mobile-offline-retry-btn"
            onClick={() => {
              clearFailedQuoteCache();
              if (typeof navigator === 'undefined' || navigator.onLine !== false) {
                setIsOnline(true);
                setFeedError(null);
              }
              setOnlineReconnectTick((t) => t + 1);
            }}
            style={{
              marginLeft: 4,
              padding: '2px 8px',
              borderRadius: 6,
              border: '1px solid rgba(239, 68, 68, 0.5)',
              backgroundColor: 'rgba(239, 68, 68, 0.16)',
              color: isLight ? '#991B1B' : '#FECACA',
              fontSize: 10.5,
              fontWeight: 800,
              cursor: 'pointer',
            }}
          >
            Retry
          </button>
        </div>
      )}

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
            isSignedIn={Boolean(cloudState.token)}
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
        {/* 1. LEFT VERTICAL DRAWING TOOLS RAIL (Desktop Web >= 960px) */}
        {isDesktopWeb && (
          <aside
            data-testid="web-left-drawing-rail"
            style={{
              width: 44,
              flexShrink: 0,
              backgroundColor: P.surface,
              borderRight: `1px solid ${P.border}`,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              padding: '8px 0',
              gap: 4,
              zIndex: 25,
            }}
          >
            {DRAWING_RAIL_ITEMS.map((item) => {
              const Icon = item.icon;
              const isActive = activeTool === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  title={item.label}
                  onClick={() => setActiveTool(item.id)}
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: 7,
                    border: `1px solid ${isActive ? P.accent : 'transparent'}`,
                    backgroundColor: isActive ? P.accentSoft : 'transparent',
                    color: isActive ? P.accentText : P.muted,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                  }}
                >
                  <Icon size={15} />
                </button>
              );
            })}

            <div style={{ width: 22, height: 1, backgroundColor: P.border, margin: '4px 0' }} />

            <button
              type="button"
              title={drawingsHidden ? 'Show All Drawings' : 'Hide All Drawings'}
              onClick={() => setDrawingsHidden((h) => !h)}
              style={{
                width: 32,
                height: 32,
                borderRadius: 7,
                border: 'none',
                backgroundColor: drawingsHidden ? P.accentSoft : 'transparent',
                color: drawingsHidden ? P.accentText : P.muted,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
              }}
            >
              {drawingsHidden ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>

            <button
              type="button"
              title="Undo Last Drawing"
              onClick={() => {
                const last = symbolDrawings[symbolDrawings.length - 1];
                if (last) handleDeleteDrawing(last.id);
              }}
              style={{
                width: 32,
                height: 32,
                borderRadius: 7,
                border: 'none',
                backgroundColor: 'transparent',
                color: P.muted,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
              }}
            >
              <Undo2 size={15} />
            </button>

            <button
              type="button"
              title="Clear Drawings on Symbol"
              onClick={handleClearSymbolDrawings}
              style={{
                width: 32,
                height: 32,
                borderRadius: 7,
                border: 'none',
                backgroundColor: 'transparent',
                color: '#F87171',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
              }}
            >
              <Trash2 size={15} />
            </button>
          </aside>
        )}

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
            {/* Clean Chart Top-Left: FIXED Quick Buy/Sell + Symbol Lot Size + MT5 Order Line Bar + Active Indicator Chips */}
            {((!isDesktopWeb && !mobileFullscreen && displayPrice !== null) ||
              (activeTool !== 'cursor' && activeTool !== 'crosshair') ||
              indicators.length > 0) && (
              <div
                style={{
                  position: 'absolute',
                  top: !isDesktopWeb && mobileFullscreen ? 50 : 8,
                  left: !isDesktopWeb && mobileFullscreen ? 56 : 10,
                  zIndex: 23,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'flex-start',
                  gap: 5,
                  maxWidth: !isDesktopWeb && mobileFullscreen ? 'calc(100% - 70px)' : 'calc(100% - 76px)',
                  pointerEvents: 'none',
                }}
              >
                {/* Collapsible Mobile Top Sell | Lot Stepper | Buy | Limit (MT5 Chart Lines) Bar — Hide & Show Right on Chart */}
                {!isDesktopWeb && !mobileFullscreen && displayPrice !== null && (
                  quickTradeCollapsed ? (
                    <button
                      type="button"
                      data-testid="mobile-quick-trade-expand-btn"
                      aria-label="Show Buy/Sell Trade Bar"
                      title="Show Buy/Sell Trade Bar"
                      onPointerDown={(e) => e.stopPropagation()}
                      onTouchStart={(e) => e.stopPropagation()}
                      onClick={() => {
                        triggerMobileHaptic('light', hapticsEnabled);
                        setQuickTradeCollapsed(false);
                      }}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                        minHeight: 34,
                        padding: '6px 10px',
                        borderRadius: 999,
                        backgroundColor: P.surface,
                        border: `1px solid ${P.borderStrong}`,
                        color: P.textStrong,
                        fontSize: 10.5,
                        fontWeight: 800,
                        letterSpacing: '0.02em',
                        cursor: 'pointer',
                        pointerEvents: 'auto',
                        boxShadow: '0 4px 12px rgba(0,0,0,0.34)',
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                        <span style={{ width: 6, height: 6, borderRadius: 99, backgroundColor: '#F23645' }} />
                        <span style={{ width: 6, height: 6, borderRadius: 99, backgroundColor: '#2962FF' }} />
                      </span>
                      <span>B/S</span>
                      <ChevronRight size={13} color={P.muted} />
                    </button>
                  ) : (
                  <div
                    data-testid="mobile-quick-trade-bar"
                    onPointerDown={(e) => e.stopPropagation()}
                    onTouchStart={(e) => e.stopPropagation()}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      padding: 4,
                      borderRadius: 10,
                      backgroundColor: P.surface,
                      border: `1px solid ${isCoinDcxLiveActiveOnChart ? '#F59E0B' : P.borderStrong}`,
                      pointerEvents: 'auto',
                      boxShadow: isLight ? '0 4px 14px rgba(15,23,42,0.14)' : '0 4px 14px rgba(0,0,0,0.34)',
                      maxWidth: 'calc(100vw - 16px)',
                      overflowX: 'auto',
                      scrollbarWidth: 'none',
                    }}
                  >
                    {activeCoinDcxLiveMarket && (
                      <button
                        type="button"
                        data-testid="mobile-coindcx-exec-mode-btn"
                        aria-label="Toggle Paper or Live CoinDCX Trading"
                        onClick={() => {
                          triggerMobileHaptic('medium', hapticsEnabled);
                          const next = coinDcxExecutionMode === 'LIVE' ? 'PAPER' : 'LIVE';
                          setCoinDcxExecutionMode(next);
                          showToast(
                            next === 'LIVE'
                              ? 'CoinDCX LIVE REAL MONEY mode active (confirmation required per order).'
                              : 'Switched back to Paper Trading mode.',
                            2_800,
                          );
                        }}
                        style={{
                          display: 'inline-flex',
                          flexDirection: 'column',
                          alignItems: 'center',
                          justifyContent: 'center',
                          minHeight: 36,
                          padding: '4px 7px',
                          borderRadius: 7,
                          border: `1px solid ${isCoinDcxLiveActiveOnChart ? '#F59E0B' : P.borderStrong}`,
                          backgroundColor: isCoinDcxLiveActiveOnChart ? 'rgba(245,158,11,0.2)' : P.surfaceAlt,
                          color: isCoinDcxLiveActiveOnChart ? '#F59E0B' : P.muted,
                          fontSize: 9,
                          fontWeight: 900,
                          lineHeight: 1.15,
                          cursor: 'pointer',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        <span>{isCoinDcxLiveActiveOnChart ? 'LIVE' : 'PAPER'}</span>
                        <span style={{ fontSize: 8, opacity: 0.9 }}>
                          {isCoinDcxLiveActiveOnChart ? 'REAL' : 'SIM'}
                        </span>
                      </button>
                    )}
                    {isActiveCoinDcxFuturesChart && (
                      <button
                        type="button"
                        data-testid="mobile-coindcx-leverage-pill"
                        aria-label="Set Leverage for this CoinDCX Futures Symbol"
                        onClick={() => {
                          triggerMobileHaptic('light', hapticsEnabled);
                          setCoinDcxLeveragePickerOpen(true);
                        }}
                        style={{
                          display: 'inline-flex',
                          flexDirection: 'column',
                          alignItems: 'center',
                          justifyContent: 'center',
                          minHeight: 36,
                          padding: '4px 7px',
                          borderRadius: 7,
                          border: '1px solid rgba(245,158,11,0.55)',
                          backgroundColor: 'rgba(245,158,11,0.16)',
                          color: '#F59E0B',
                          fontSize: 9.5,
                          fontWeight: 900,
                          lineHeight: 1.15,
                          cursor: 'pointer',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                          <span>
                            {isCoinDcxLiveActiveOnChart
                              ? `${activeCoinDcxScriptPref.marginMode === 'crossed' ? 'X' : 'ISO'} ${activeCoinDcxScriptPref.leverage}x`
                              : `${activeCoinDcxScriptPref.leverage}x`}
                          </span>
                          <Pencil size={9} />
                        </span>
                        <span style={{ fontSize: 7.5, opacity: 0.9 }}>
                          {activeCoinDcxSpecLoading
                            ? 'LOAD...'
                            : activeCoinDcxMaxLeverage
                              ? `MAX ${activeCoinDcxMaxLeverage}x`
                              : isCoinDcxLiveActiveOnChart
                                ? activeCoinDcxScriptPref.marginCurrency
                                : 'LEV'}
                        </span>
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid="mobile-quick-sell-btn"
                      onClick={() => {
                        setSelectedDrawingId(null);
                        setDrawingSettingsOpen(false);
                        if (draftOrderPlan && isSameInstrumentId(draftOrderPlan.instrumentId, activeSymbol.id)) {
                          if (draftOrderPlan.side === 'SHORT') {
                            handleConfirmDraftOrderPlan(draftOrderPlan);
                            return;
                          }
                          const ep = draftOrderPlan.entryPrice;
                          const slDist = draftOrderPlan.slPrice !== null ? Math.abs(ep - draftOrderPlan.slPrice) : null;
                          const tpDist = draftOrderPlan.tpPrice !== null ? Math.abs(draftOrderPlan.tpPrice - ep) : null;
                          const f = Math.pow(10, Math.min(6, Math.max(0, activeSymbol.pricePrecision)));
                          const roundP = (v: number) => Math.max(1 / f, Math.round(v * f) / f);
                          setDraftOrderPlan({
                            ...draftOrderPlan,
                            side: 'SHORT',
                            slPrice: slDist !== null ? roundP(ep + slDist) : null,
                            tpPrice: tpDist !== null ? roundP(ep - tpDist) : null,
                          });
                          return;
                        }
                        if (isCoinDcxLiveActiveOnChart && activeCoinDcxLiveMarket) {
                          requestCoinDcxLiveOrderConfirmation({
                            marketType: activeCoinDcxLiveMarket,
                            symbol: activeSymbol.symbol,
                            pair: activeSymbol.providerPair,
                            side: 'SELL',
                            orderType: 'MARKET',
                            quantity: mobileOrderQty,
                            price:
                              liveActiveQuote?.bid && liveActiveQuote.bid > 0
                                ? liveActiveQuote.bid
                                : displayPrice,
                            pricePrecision: activeSymbol.pricePrecision,
                          });
                          return;
                        }
                        handlePlacePaperTrade('SHORT', mobileOrderQty);
                      }}
                      style={{
                        display: 'inline-flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        minWidth: 54,
                        minHeight: 36,
                        padding: '4px 8px',
                        borderRadius: 7,
                        border: 'none',
                        backgroundColor: '#F23645',
                        color: '#FFFFFF',
                        cursor: 'pointer',
                        lineHeight: 1.15,
                      }}
                    >
                      <span style={{ fontSize: 9.5, fontWeight: 900, opacity: 0.95, letterSpacing: '0.04em' }}>
                        SELL
                      </span>
                      <span style={{ fontSize: 11, fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}>
                        {(liveActiveQuote?.bid && liveActiveQuote.bid > 0
                          ? liveActiveQuote.bid
                          : activeSymbol.optionMeta?.bid && activeSymbol.optionMeta.bid > 0
                            ? activeSymbol.optionMeta.bid
                            : displayPrice
                        ).toFixed(activeSymbol.pricePrecision)}
                      </span>
                    </button>

                    {/* Symbol-Aware Lot / Qty Stepper */}
                    <div
                      data-testid="mobile-quick-lot-stepper"
                      style={{
                        display: 'inline-flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        gap: 2,
                        padding: '2px 4px',
                        borderRadius: 7,
                        backgroundColor: P.inputBg,
                        border: `1px solid ${P.border}`,
                      }}
                    >
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                        <button
                          type="button"
                          data-testid="mobile-quick-lot-minus"
                          aria-label="Decrease Lot Size"
                          onClick={() => {
                            triggerMobileHaptic('light', hapticsEnabled);
                            const next = stepMobileOrderQty(mobileOrderQty, -1, activeOrderSizing);
                            setMobileOrderQty(next);
                            setMobileOrderQtyText(formatMobileOrderQtyDisplay(next, activeOrderSizing));
                          }}
                          style={{
                            width: 24,
                            height: 22,
                            borderRadius: 5,
                            border: 'none',
                            backgroundColor: P.surfaceAlt,
                            color: P.textStrong,
                            display: 'grid',
                            placeItems: 'center',
                            cursor: 'pointer',
                            padding: 0,
                          }}
                        >
                          <Minus size={11} />
                        </button>
                        <input
                          type="text"
                          inputMode="decimal"
                          data-testid="mobile-quick-lot-input"
                          aria-label="Order Lot Size"
                          value={mobileOrderQtyText}
                          onChange={(e) => {
                            const raw = e.target.value;
                            setMobileOrderQtyText(raw);
                            const parsed = parseFloat(raw);
                            if (Number.isFinite(parsed) && parsed > 0) {
                              setMobileOrderQty(Math.max(activeOrderSizing.min, Math.min(activeOrderSizing.max, parsed)));
                            }
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
                          }}
                          onBlur={() => {
                            const parsed = parseFloat(mobileOrderQtyText);
                            const safe =
                              Number.isFinite(parsed) && parsed > 0
                                ? Math.max(activeOrderSizing.min, Math.min(activeOrderSizing.max, parsed))
                                : activeOrderSizing.defaultQty;
                            setMobileOrderQty(safe);
                            setMobileOrderQtyText(formatMobileOrderQtyDisplay(safe, activeOrderSizing));
                          }}
                          style={{
                            width: 38,
                            height: 22,
                            border: 'none',
                            background: 'transparent',
                            color: P.textStrong,
                            fontSize: 11,
                            fontWeight: 800,
                            textAlign: 'center',
                            fontVariantNumeric: 'tabular-nums',
                            outline: 'none',
                            padding: 0,
                          }}
                        />
                        <button
                          type="button"
                          data-testid="mobile-quick-lot-plus"
                          aria-label="Increase Lot Size"
                          onClick={() => {
                            triggerMobileHaptic('light', hapticsEnabled);
                            const next = stepMobileOrderQty(mobileOrderQty, 1, activeOrderSizing);
                            setMobileOrderQty(next);
                            setMobileOrderQtyText(formatMobileOrderQtyDisplay(next, activeOrderSizing));
                          }}
                          style={{
                            width: 24,
                            height: 22,
                            borderRadius: 5,
                            border: 'none',
                            backgroundColor: P.surfaceAlt,
                            color: P.textStrong,
                            display: 'grid',
                            placeItems: 'center',
                            cursor: 'pointer',
                            padding: 0,
                          }}
                        >
                          <Plus size={11} />
                        </button>
                      </div>
                      <span
                        data-testid="mobile-quick-lot-unit"
                        style={{
                          fontSize: 9,
                          fontWeight: 700,
                          color: P.muted,
                          lineHeight: 1.05,
                          paddingBottom: 1,
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {formatMobileOrderLotSummary(mobileOrderQty, activeOrderSizing)} · {activeOrderSizing.exchangeShortLabel}
                      </span>
                    </div>

                    <button
                      type="button"
                      data-testid="mobile-quick-buy-btn"
                      onClick={() => {
                        setSelectedDrawingId(null);
                        setDrawingSettingsOpen(false);
                        if (draftOrderPlan && isSameInstrumentId(draftOrderPlan.instrumentId, activeSymbol.id)) {
                          if (draftOrderPlan.side === 'LONG') {
                            handleConfirmDraftOrderPlan(draftOrderPlan);
                            return;
                          }
                          const ep = draftOrderPlan.entryPrice;
                          const slDist = draftOrderPlan.slPrice !== null ? Math.abs(ep - draftOrderPlan.slPrice) : null;
                          const tpDist = draftOrderPlan.tpPrice !== null ? Math.abs(draftOrderPlan.tpPrice - ep) : null;
                          const f = Math.pow(10, Math.min(6, Math.max(0, activeSymbol.pricePrecision)));
                          const roundP = (v: number) => Math.max(1 / f, Math.round(v * f) / f);
                          setDraftOrderPlan({
                            ...draftOrderPlan,
                            side: 'LONG',
                            slPrice: slDist !== null ? roundP(ep - slDist) : null,
                            tpPrice: tpDist !== null ? roundP(ep + tpDist) : null,
                          });
                          return;
                        }
                        if (isCoinDcxLiveActiveOnChart && activeCoinDcxLiveMarket) {
                          requestCoinDcxLiveOrderConfirmation({
                            marketType: activeCoinDcxLiveMarket,
                            symbol: activeSymbol.symbol,
                            pair: activeSymbol.providerPair,
                            side: 'BUY',
                            orderType: 'MARKET',
                            quantity: mobileOrderQty,
                            price:
                              liveActiveQuote?.ask && liveActiveQuote.ask > 0
                                ? liveActiveQuote.ask
                                : displayPrice,
                            pricePrecision: activeSymbol.pricePrecision,
                          });
                          return;
                        }
                        handlePlacePaperTrade('LONG', mobileOrderQty);
                      }}
                      style={{
                        display: 'inline-flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        minWidth: 54,
                        minHeight: 36,
                        padding: '4px 8px',
                        borderRadius: 7,
                        border: 'none',
                        backgroundColor: '#2962FF',
                        color: '#FFFFFF',
                        cursor: 'pointer',
                        lineHeight: 1.15,
                      }}
                    >
                      <span style={{ fontSize: 9.5, fontWeight: 900, opacity: 0.95, letterSpacing: '0.04em' }}>
                        BUY
                      </span>
                      <span style={{ fontSize: 11, fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}>
                        {(liveActiveQuote?.ask && liveActiveQuote.ask > 0
                          ? liveActiveQuote.ask
                          : activeSymbol.optionMeta?.ask && activeSymbol.optionMeta.ask > 0
                            ? activeSymbol.optionMeta.ask
                            : displayPrice
                        ).toFixed(activeSymbol.pricePrecision)}
                      </span>
                    </button>

                    {/* MT5-Style Interactive Limit + SL/TP Chart Order Lines Toggle */}
                    <button
                      type="button"
                      data-testid="mobile-order-line-btn"
                      aria-label="Plot Limit Order with SL and TP Lines"
                      title="Plot Limit Order + SL/TP Lines on Chart"
                      onClick={() => {
                        triggerMobileHaptic('light', hapticsEnabled);
                        setSelectedDrawingId(null);
                        setDrawingSettingsOpen(false);
                        setDraftOrderPlan((prev) => {
                          if (prev && isSameInstrumentId(prev.instrumentId, activeSymbol.id)) {
                            return null;
                          }
                          return computeDefaultOrderPlan(activeSymbol, 'LONG', displayPrice, 'LIMIT');
                        });
                      }}
                      style={{
                        display: 'inline-flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        padding: '4px 8px',
                        minHeight: 36,
                        borderRadius: 7,
                        border: `1px solid ${draftOrderPlan ? P.infoIcon : P.borderStrong}`,
                        backgroundColor: draftOrderPlan ? (isLight ? 'rgba(2,132,199,0.12)' : 'rgba(56,189,248,0.22)') : P.surfaceAlt,
                        color: draftOrderPlan ? P.infoIcon : P.textStrong,
                        fontSize: 9.5,
                        fontWeight: 800,
                        lineHeight: 1.12,
                        cursor: 'pointer',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      <span>LIMIT</span>
                      <span style={{ fontSize: 8.5, opacity: 0.88 }}>SL·TP</span>
                    </button>

                    {activeSymbol.optionMeta && (
                      <button
                        type="button"
                        data-testid="mobile-option-depth-pill"
                        aria-label="Option Market Depth"
                        title="Option Market Depth"
                        onClick={() => {
                          triggerMobileHaptic('light', hapticsEnabled);
                          setChartDepthSheetOpen(true);
                        }}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          padding: '4px 8px',
                          minHeight: 36,
                          borderRadius: 7,
                          border: `1px solid ${chartDepthSheetOpen ? P.accent : P.borderStrong}`,
                          backgroundColor: chartDepthSheetOpen ? P.accentSoft : P.surfaceAlt,
                          color: chartDepthSheetOpen ? P.accentText : P.muted,
                          fontSize: 10,
                          fontWeight: 800,
                          cursor: 'pointer',
                        }}
                      >
                        L2
                      </button>
                    )}

                    <button
                      type="button"
                      data-testid="mobile-quick-trade-collapse-btn"
                      aria-label="Collapse Buy/Sell Bar"
                      title="Collapse Buy/Sell Bar"
                      onClick={() => {
                        triggerMobileHaptic('light', hapticsEnabled);
                        setQuickTradeCollapsed(true);
                      }}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        width: 24,
                        minHeight: 36,
                        padding: 0,
                        borderRadius: 7,
                        border: `1px solid ${P.border}`,
                        backgroundColor: P.inputBg,
                        color: P.muted,
                        cursor: 'pointer',
                        flexShrink: 0,
                      }}
                    >
                      <ChevronLeft size={14} />
                    </button>
                  </div>
                  )
                )}
                {activeTool !== 'cursor' && activeTool !== 'crosshair' && (
                  <div
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 8,
                      fontSize: 11,
                      color: '#FBBF24',
                      fontWeight: 700,
                      backgroundColor: P.surface,
                      padding: '4px 9px',
                      borderRadius: 6,
                      border: `1px solid ${P.border}`,
                      pointerEvents: 'auto',
                    }}
                  >
                    <span>
                      {activeTool === 'brush'
                        ? 'Drag on chart to draw'
                        : `Tap chart to place ${DRAWING_RAIL_ITEMS.find((t) => t.id === activeTool)?.label || activeTool}`}
                    </span>
                    <button
                      type="button"
                      onClick={() => setActiveTool('cursor')}
                      aria-label="Cancel drawing tool"
                      style={{
                        background: 'transparent',
                        border: 'none',
                        color: P.muted,
                        padding: 0,
                        display: 'inline-flex',
                        cursor: 'pointer',
                      }}
                    >
                      <X size={12} />
                    </button>
                  </div>
                )}

                {/* Active Indicators with 1-Click Hide/Show Eye + Remove */}
                {indicators.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, pointerEvents: 'auto' }}>
                    {indicators.map((ind) => (
                      <div
                        key={ind.id}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          padding: '2px 7px',
                          borderRadius: 5,
                          backgroundColor: P.legendBg,
                          border: `1px solid ${P.border}`,
                          fontSize: 10.5,
                          color: ind.enabled ? P.text : P.muted,
                          opacity: ind.enabled ? 1 : 0.62,
                        }}
                      >
                        <span
                          style={{
                            width: 7,
                            height: 7,
                            borderRadius: 999,
                            backgroundColor: ind.color || '#38BDF8',
                            display: 'inline-block',
                          }}
                        />
                        <span style={{ fontWeight: 600 }}>{ind.name}</span>
                        <button
                          type="button"
                          onClick={() => handleToggleIndicatorVisible(ind.id)}
                          title={ind.enabled ? 'Hide indicator from chart' : 'Show indicator on chart'}
                          style={{
                            background: 'transparent',
                            border: 'none',
                            color: P.muted,
                            cursor: 'pointer',
                            padding: 1,
                            display: 'inline-flex',
                          }}
                        >
                          {ind.enabled ? <Eye size={11} /> : <EyeOff size={11} />}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteIndicator(ind.id)}
                          title="Remove indicator"
                          style={{
                            background: 'transparent',
                            border: 'none',
                            color: P.muted,
                            cursor: 'pointer',
                            padding: 1,
                            display: 'inline-flex',
                          }}
                        >
                          <X size={11} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Silent TradingView-style left-scroll historical backfill + Initial Candle Shimmer Skeleton */}
            {void backfillingHistory}
            {loadingCandles && candles.length === 0 && (
              <div
                data-testid="mobile-chart-loading-skeleton"
                style={{
                  position: 'absolute',
                  inset: 0,
                  zIndex: 9,
                  pointerEvents: 'none',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 14,
                  padding: '24px 36px',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'flex-end',
                    gap: 8,
                    height: 92,
                  }}
                >
                  {[36, 54, 42, 68, 52, 74, 62, 84, 58, 70, 48, 64, 78, 56].map((barH, idx) => (
                    <div
                      key={idx}
                      style={{
                        width: 7,
                        height: barH,
                        borderRadius: 3,
                        marginBottom: (idx % 4) * 7,
                        backgroundColor: idx % 3 === 1 ? 'rgba(242, 54, 69, 0.24)' : 'rgba(8, 153, 129, 0.28)',
                        animation: 'ivShimmer 1.3s ease-in-out infinite',
                        animationDelay: `${idx * 65}ms`,
                      }}
                    />
                  ))}
                </div>
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    color: P.muted,
                    padding: '4px 10px',
                    borderRadius: 999,
                    backgroundColor: P.surfaceAlt,
                    border: `1px solid ${P.border}`,
                  }}
                >
                  Loading {activeSymbol.symbol} candles…
                </span>
              </div>
            )}

            {/* Subtle Desktop-Style Bottom-Left Insiderview Watermark */}
            <div
              style={{
                position: 'absolute',
                bottom: 34,
                left: 12,
                zIndex: 8,
                pointerEvents: 'none',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                opacity: 0.36,
                fontSize: 11.5,
                fontWeight: 700,
                color: P.muted,
              }}
            >
              <Activity size={13} color={P.accent} />
              <span>Insiderview</span>
            </div>

            {feedError && isOnline && (
              <div
                style={{
                  position: 'absolute',
                  top: 60,
                  left: 10,
                  right: 10,
                  zIndex: 25,
                  padding: '8px 12px',
                  borderRadius: 8,
                  backgroundColor: 'rgba(239, 68, 68, 0.16)',
                  border: '1px solid rgba(239, 68, 68, 0.45)',
                  color: isLight ? '#B91C1C' : '#FCA5A5',
                  fontSize: 12,
                }}
              >
                {feedError}
              </div>
            )}

            {selectedDrawing && (
              <div
                ref={drawingBarRef}
                data-testid="mobile-selected-drawing-bar"
                onPointerDown={(e) => e.stopPropagation()}
                onTouchStart={(e) => e.stopPropagation()}
                style={{
                  position: 'absolute',
                  ...(drawingBarPos
                    ? { left: drawingBarPos.x, top: drawingBarPos.y, bottom: 'auto', transform: 'none' }
                    : { bottom: 84, left: '50%', transform: 'translateX(-50%)' }),
                  zIndex: 25,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  padding: '4px 6px',
                  borderRadius: 11,
                  backgroundColor: P.surface,
                  border: `1px solid ${P.borderStrong}`,
                  boxShadow: '0 8px 24px rgba(0,0,0,0.48)',
                }}
              >
                {/* Touch Drag Handle — Movable anywhere across chart */}
                <div
                  data-testid="mobile-drawing-bar-drag-handle"
                  role="slider"
                  aria-label="Drag to move tool settings bar"
                  aria-valuetext={drawingBarPos ? `${drawingBarPos.x}, ${drawingBarPos.y}` : 'default'}
                  title="Drag to move toolbar"
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    startDrawingBarDrag(e.clientX, e.clientY, e.pointerId);
                    try {
                      e.currentTarget.setPointerCapture(e.pointerId);
                    } catch {
                      // Non-fatal in synthetic environments
                    }
                  }}
                  onPointerMove={(e) => {
                    if (!drawingBarDragRef.current.active) return;
                    e.stopPropagation();
                    applyDrawingBarDragMove(e.clientX, e.clientY);
                  }}
                  onPointerUp={(e) => {
                    if (!drawingBarDragRef.current.active) return;
                    e.stopPropagation();
                    drawingBarDragRef.current.active = false;
                    try {
                      e.currentTarget.releasePointerCapture(e.pointerId);
                    } catch {
                      // Non-fatal
                    }
                  }}
                  onPointerCancel={() => {
                    drawingBarDragRef.current.active = false;
                  }}
                  onTouchStart={(e) => {
                    const t = e.touches[0];
                    if (!t) return;
                    e.stopPropagation();
                    startDrawingBarDrag(t.clientX, t.clientY, null);
                  }}
                  onTouchMove={(e) => {
                    const t = e.touches[0];
                    if (!t || !drawingBarDragRef.current.active) return;
                    e.stopPropagation();
                    applyDrawingBarDragMove(t.clientX, t.clientY);
                  }}
                  onTouchEnd={() => {
                    drawingBarDragRef.current.active = false;
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    width: 22,
                    height: 32,
                    borderRadius: 7,
                    backgroundColor: P.surfaceAlt,
                    border: `1px solid ${P.border}`,
                    color: P.muted,
                    cursor: 'grab',
                    touchAction: 'none',
                    userSelect: 'none',
                    flexShrink: 0,
                  }}
                >
                  <GripVertical size={14} aria-hidden="true" />
                </div>

                {/* Color Swatch Icon */}
                <button
                  type="button"
                  data-testid="mobile-drawing-quick-color-btn"
                  onClick={() => {
                    triggerMobileHaptic('light', hapticsEnabled);
                    setDrawingSettingsOpen(true);
                  }}
                  aria-label="Drawing Color"
                  title="Drawing Color"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    width: 32,
                    height: 32,
                    borderRadius: 8,
                    border: `1px solid ${P.borderStrong}`,
                    backgroundColor: P.surfaceAlt,
                    cursor: 'pointer',
                  }}
                >
                  <span
                    style={{
                      width: 14,
                      height: 14,
                      borderRadius: 999,
                      backgroundColor: selectedDrawing.color || '#38BDF8',
                      border: '1.8px solid rgba(255,255,255,0.6)',
                    }}
                  />
                </button>

                {/* Line Width Quick Cycle Icon (1px -> 2px -> 3px -> 4px) */}
                <button
                  type="button"
                  data-testid="mobile-drawing-quick-width-btn"
                  onClick={() => {
                    triggerMobileHaptic('light', hapticsEnabled);
                    const curW = selectedDrawing.lineWidth || 2;
                    const nextW = ((curW % 4) + 1) as 1 | 2 | 3 | 4;
                    handleUpdateDrawing({ ...selectedDrawing, lineWidth: nextW });
                  }}
                  aria-label="Line Width"
                  title={`Line Width (${selectedDrawing.lineWidth || 2}px)`}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    width: 32,
                    height: 32,
                    borderRadius: 8,
                    border: `1px solid ${P.borderStrong}`,
                    backgroundColor: P.surfaceAlt,
                    color: P.textStrong,
                    cursor: 'pointer',
                  }}
                >
                  <span
                    style={{
                      width: 16,
                      height: Math.max(1, Math.min(4, selectedDrawing.lineWidth || 2)),
                      borderRadius: 2,
                      backgroundColor: 'currentColor',
                    }}
                  />
                </button>

                {/* Line Style Quick Cycle Icon (Solid -> Dashed -> Dotted) */}
                <button
                  type="button"
                  data-testid="mobile-drawing-quick-style-btn"
                  onClick={() => {
                    triggerMobileHaptic('light', hapticsEnabled);
                    const curS = selectedDrawing.lineStyle || 'solid';
                    const nextS = curS === 'solid' ? 'dashed' : curS === 'dashed' ? 'dotted' : 'solid';
                    handleUpdateDrawing({ ...selectedDrawing, lineStyle: nextS });
                  }}
                  aria-label="Line Style"
                  title={`Line Style (${selectedDrawing.lineStyle || 'solid'})`}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    width: 32,
                    height: 32,
                    borderRadius: 8,
                    border: `1px solid ${P.borderStrong}`,
                    backgroundColor: P.surfaceAlt,
                    color: P.textStrong,
                    cursor: 'pointer',
                  }}
                >
                  <svg width="18" height="6" viewBox="0 0 18 6" aria-hidden="true">
                    <line
                      x1="1"
                      y1="3"
                      x2="17"
                      y2="3"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeDasharray={
                        selectedDrawing.lineStyle === 'dashed'
                          ? '5 3'
                          : selectedDrawing.lineStyle === 'dotted'
                            ? '2 2.5'
                            : undefined
                      }
                    />
                  </svg>
                </button>

                {/* Full Drawing Settings Icon */}
                <button
                  type="button"
                  data-testid="mobile-drawing-settings-btn"
                  onClick={() => {
                    triggerMobileHaptic('light', hapticsEnabled);
                    setDrawingSettingsOpen(true);
                  }}
                  aria-label="Drawing Settings"
                  title="Drawing Settings"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    width: 32,
                    height: 32,
                    borderRadius: 8,
                    border: `1px solid ${P.accent}`,
                    backgroundColor: P.accentSoft,
                    color: P.accentText,
                    cursor: 'pointer',
                  }}
                >
                  <Settings size={15} />
                </button>

                {/* Alert Bell Icon (Horizontal Ray & Horizontal Line) */}
                {(selectedDrawing.tool === 'hray' || selectedDrawing.tool === 'hline') && (
                  <button
                    type="button"
                    data-testid="mobile-drawing-alert-btn"
                    onClick={() => {
                      triggerMobileHaptic('light', hapticsEnabled);
                      setDrawingAlertModalOpen(true);
                    }}
                    aria-label={selectedDrawingAlert ? 'Edit Horizontal Ray Alert' : 'Set Horizontal Ray Alert'}
                    title={selectedDrawingAlert ? 'Edit Alert on Ray' : 'Set Alert on Ray'}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      width: 32,
                      height: 32,
                      borderRadius: 8,
                      border: `1px solid ${selectedDrawingAlert?.status === 'ACTIVE' ? '#F59E0B' : P.borderStrong}`,
                      backgroundColor:
                        selectedDrawingAlert?.status === 'ACTIVE' ? 'rgba(245,158,11,0.18)' : P.surfaceAlt,
                      color: selectedDrawingAlert?.status === 'ACTIVE' ? '#FBBF24' : P.textStrong,
                      cursor: 'pointer',
                    }}
                  >
                    <Bell size={14} />
                  </button>
                )}

                {/* Lock / Unlock Icon */}
                <button
                  type="button"
                  data-testid="mobile-drawing-lock-btn"
                  onClick={() => {
                    triggerMobileHaptic('light', hapticsEnabled);
                    handleUpdateDrawing({
                      ...selectedDrawing,
                      locked: !selectedDrawing.locked,
                    });
                  }}
                  aria-label={selectedDrawing.locked ? 'Unlock Drawing' : 'Lock Drawing'}
                  title={selectedDrawing.locked ? 'Unlock Drawing' : 'Lock Drawing'}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    width: 32,
                    height: 32,
                    borderRadius: 8,
                    border: `1px solid ${selectedDrawing.locked ? '#F59E0B' : P.borderStrong}`,
                    backgroundColor: selectedDrawing.locked ? 'rgba(245,158,11,0.16)' : P.surfaceAlt,
                    color: selectedDrawing.locked ? '#FBBF24' : P.muted,
                    cursor: 'pointer',
                  }}
                >
                  {selectedDrawing.locked ? <Lock size={14} /> : <Unlock size={14} />}
                </button>

                {/* Delete Icon */}
                <button
                  type="button"
                  data-testid="mobile-drawing-delete-btn"
                  onClick={() => {
                    triggerMobileHaptic('light', hapticsEnabled);
                    handleDeleteDrawing(selectedDrawing.id);
                  }}
                  aria-label="Delete Drawing"
                  title="Delete Drawing"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    width: 32,
                    height: 32,
                    borderRadius: 8,
                    border: '1px solid rgba(239,68,68,0.55)',
                    backgroundColor: 'rgba(239,68,68,0.18)',
                    color: isLight ? '#B91C1C' : '#FCA5A5',
                    cursor: 'pointer',
                  }}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            )}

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

            {/* Isolated Live Candle Closure Countdown Timer Badge (no seconds, pinned strictly inside Right Price Scale border, paused offline) */}
            <MobileCandleCountdownBadge
              controller={chartController}
              timeframe={timeframe}
              symbol={activeSymbol}
              latestBar={latestBar}
              liveQuotePrice={liveQuotePrice}
              chartType={chartType}
              isOnline={isOnline}
              chartHostRef={chartHostRef}
              green={P.green}
              red={P.red}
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

            {/* Mobile Orderflow Parity: HiDPI Volume Bubbles & Auto-LOD Footprint Overlay */}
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
                    showVolumeBubbles={vpConfig.volumeBubbles}
                    showFootprint={vpConfig.footprint}
                    pricePrecision={activeSymbol.pricePrecision}
                  />
                </Suspense>
              </MobileErrorBoundary>
            )}

            {/* Quick Buy / Sell bar moved to chart top-left overlay stack */}

            {/* Mobile Landscape Fullscreen HUD: Symbol Search Box + Timeframes + Draw/Objects/Indicators + Exit + Left Vertical Drawing Rail */}
            {!isDesktopWeb && mobileFullscreen && (
              <>
                <div
                  style={{
                    position: 'absolute',
                    top: 'calc(8px + env(safe-area-inset-top, 0px))',
                    left: 'calc(8px + env(safe-area-inset-left, 0px))',
                    right: 'calc(10px + env(safe-area-inset-right, 0px))',
                    zIndex: 31,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    pointerEvents: 'none',
                  }}
                >
                  {/* Fullscreen Symbol Search Box */}
                  <button
                    type="button"
                    data-testid="mobile-fullscreen-symbol-btn"
                    title="Search Symbol"
                    aria-label="Search Symbol in Fullscreen"
                    onPointerDown={(e) => e.stopPropagation()}
                    onTouchStart={(e) => e.stopPropagation()}
                    onClick={() => {
                      triggerMobileHaptic('light', hapticsEnabled);
                      setSymbolPickerOpen(true);
                    }}
                    style={{
                      pointerEvents: 'auto',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 7,
                      minWidth: 118,
                      maxWidth: 196,
                      minHeight: 34,
                      padding: '5px 10px',
                      borderRadius: 9,
                      backgroundColor: P.surface,
                      border: `1px solid ${P.borderStrong}`,
                      color: P.textStrong,
                      fontSize: 12.5,
                      fontWeight: 800,
                      cursor: 'pointer',
                      boxShadow: isLight ? '0 4px 12px rgba(15,23,42,0.12)' : '0 4px 14px rgba(0,0,0,0.42)',
                      flexShrink: 0,
                      overflow: 'hidden',
                    }}
                  >
                    <Search size={13} color={P.infoIcon} style={{ flexShrink: 0 }} />
                    <span
                      style={{
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {activeSymbol.symbol}
                    </span>
                    <span
                      style={{
                        fontSize: 9.5,
                        fontWeight: 600,
                        color: P.muted,
                        whiteSpace: 'nowrap',
                        marginLeft: 'auto',
                      }}
                    >
                      Search
                    </span>
                  </button>

                  {/* Fullscreen Right Floating Controls: Timeframes + Draw + Objects + Indicators + Exit */}
                  <div
                    data-testid="mobile-fullscreen-controls"
                    onPointerDown={(e) => e.stopPropagation()}
                    onTouchStart={(e) => e.stopPropagation()}
                    style={{
                      pointerEvents: 'auto',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      padding: '3px 6px',
                      borderRadius: 9,
                      backgroundColor: P.surface,
                      border: `1px solid ${P.borderStrong}`,
                      boxShadow: isLight ? '0 4px 12px rgba(15,23,42,0.12)' : '0 4px 14px rgba(0,0,0,0.42)',
                      maxWidth: 'calc(100% - 128px)',
                      overflowX: 'auto',
                      scrollbarWidth: 'none',
                    }}
                  >
                    {(['1m', '5m', '15m', '1h', '4h', '8h', '12h', '1D', '12M', ...customTimeframes] as const)
                      .filter((tf, idx, arr) => arr.indexOf(tf) === idx)
                      .map((tf) => (
                      <button
                        key={tf}
                        type="button"
                        onClick={() => setTimeframe(tf)}
                        style={{
                          padding: '4px 7px',
                          borderRadius: 6,
                          border: 'none',
                          backgroundColor: timeframe === tf ? P.accent : 'transparent',
                          color: timeframe === tf ? '#FFFFFF' : P.text,
                          fontSize: 11,
                          fontWeight: 700,
                          cursor: 'pointer',
                          flexShrink: 0,
                        }}
                      >
                        {tf}
                      </button>
                    ))}
                    <div style={{ width: 1, height: 16, backgroundColor: P.borderStrong, margin: '0 2px', flexShrink: 0 }} />
                    <button
                      type="button"
                      data-testid="mobile-fullscreen-draw-btn"
                      aria-label="Drawing Tools"
                      onClick={() => {
                        triggerMobileHaptic('light', hapticsEnabled);
                        setIndicatorsDropdownOpen(false);
                        setActiveSheet((prev) => (prev === 'draw' ? 'none' : 'draw'));
                      }}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        padding: '4px 8px',
                        borderRadius: 6,
                        border: `1px solid ${activeSheet === 'draw' ? P.accent : 'transparent'}`,
                        backgroundColor: activeSheet === 'draw' ? P.accentSoft : 'transparent',
                        color: activeSheet === 'draw' ? P.accentText : P.text,
                        fontSize: 11,
                        fontWeight: 700,
                        cursor: 'pointer',
                        flexShrink: 0,
                      }}
                    >
                      <Pencil size={12} />
                      <span>Draw</span>
                    </button>
                    <button
                      type="button"
                      data-testid="mobile-fullscreen-objects-btn"
                      aria-label="Object Tree"
                      onClick={() => {
                        triggerMobileHaptic('light', hapticsEnabled);
                        setIndicatorsDropdownOpen(false);
                        setActiveSheet((prev) => (prev === 'objects' ? 'none' : 'objects'));
                      }}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        padding: '4px 8px',
                        borderRadius: 6,
                        border: `1px solid ${activeSheet === 'objects' ? P.accent : 'transparent'}`,
                        backgroundColor: activeSheet === 'objects' ? P.accentSoft : 'transparent',
                        color: activeSheet === 'objects' ? P.accentText : P.text,
                        fontSize: 11,
                        fontWeight: 700,
                        cursor: 'pointer',
                        flexShrink: 0,
                      }}
                    >
                      <ListTree size={12} />
                      <span>Obj{symbolDrawings.length > 0 ? ` (${symbolDrawings.length})` : ''}</span>
                    </button>
                    <button
                      type="button"
                      data-testid="mobile-fullscreen-indicators-btn"
                      aria-label="Indicators"
                      onClick={() => {
                        triggerMobileHaptic('light', hapticsEnabled);
                        setActiveSheet('none');
                        setIndicatorsDropdownOpen((o) => !o);
                      }}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        padding: '4px 7px',
                        borderRadius: 6,
                        border: `1px solid ${indicatorsDropdownOpen ? P.accent : 'transparent'}`,
                        backgroundColor: indicatorsDropdownOpen ? P.accentSoft : 'transparent',
                        color: indicatorsDropdownOpen ? P.accentText : P.infoIcon,
                        fontSize: 11,
                        fontWeight: 700,
                        cursor: 'pointer',
                        flexShrink: 0,
                      }}
                    >
                      <SlidersHorizontal size={12} />
                      <span>{enabledIndicatorCount > 0 ? enabledIndicatorCount : 'Ind'}</span>
                    </button>
                    <button
                      type="button"
                      data-testid="mobile-fullscreen-share-btn"
                      title="Share Chart with Levels"
                      aria-label="Share Chart"
                      disabled={sharingChart}
                      onClick={() => void handleShareChart()}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        padding: '4px 8px',
                        borderRadius: 6,
                        border: `1px solid ${P.borderStrong}`,
                        backgroundColor: P.surfaceAlt,
                        color: P.infoIcon,
                        fontSize: 11,
                        fontWeight: 700,
                        cursor: sharingChart ? 'wait' : 'pointer',
                        opacity: sharingChart ? 0.6 : 1,
                        flexShrink: 0,
                      }}
                    >
                      <Share2 size={12} />
                      Share
                    </button>
                    <button
                      type="button"
                      data-testid="mobile-exit-fullscreen-btn"
                      onClick={handleToggleMobileFullscreen}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        padding: '4px 8px',
                        borderRadius: 6,
                        border: `1px solid ${P.borderStrong}`,
                        backgroundColor: P.surfaceAlt,
                        color: P.textStrong,
                        fontSize: 11,
                        fontWeight: 700,
                        cursor: 'pointer',
                        flexShrink: 0,
                      }}
                    >
                      <Minimize2 size={12} />
                      Exit
                    </button>
                  </div>
                </div>

                {/* Fullscreen Left Vertical Drawing Tools Rail */}
                <aside
                  data-testid="mobile-fullscreen-drawing-rail"
                  aria-label="Fullscreen Drawing Tools"
                  onPointerDown={(e) => e.stopPropagation()}
                  onTouchStart={(e) => e.stopPropagation()}
                  style={{
                    position: 'absolute',
                    top: 'calc(50px + env(safe-area-inset-top, 0px))',
                    bottom: 'calc(18px + env(safe-area-inset-bottom, 0px))',
                    left: 'calc(8px + env(safe-area-inset-left, 0px))',
                    width: 40,
                    maxHeight: 'calc(100dvh - 76px)',
                    overflowY: 'auto',
                    scrollbarWidth: 'none',
                    zIndex: 31,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: 4,
                    padding: '5px 3px',
                    borderRadius: 10,
                    backgroundColor: P.surface,
                    border: `1px solid ${P.borderStrong}`,
                    boxShadow: isLight ? '0 4px 12px rgba(15,23,42,0.12)' : '0 6px 18px rgba(0,0,0,0.44)',
                  }}
                >
                  {DRAWING_RAIL_ITEMS.map((item) => {
                    const ToolIcon = item.icon;
                    const isActive = activeTool === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        data-testid={`mobile-fs-tool-${item.id}`}
                        aria-label={item.label}
                        title={item.label}
                        onClick={() => {
                          triggerMobileHaptic('light', hapticsEnabled);
                          setActiveTool(item.id);
                        }}
                        style={{
                          width: 32,
                          height: 32,
                          flexShrink: 0,
                          borderRadius: 7,
                          border: `1px solid ${isActive ? P.accent : 'transparent'}`,
                          backgroundColor: isActive ? P.accentSoft : 'transparent',
                          color: isActive ? P.accentText : P.muted,
                          display: 'grid',
                          placeItems: 'center',
                          cursor: 'pointer',
                        }}
                      >
                        <ToolIcon size={15} />
                      </button>
                    );
                  })}

                  <div style={{ width: 22, height: 1, backgroundColor: P.border, margin: '2px 0', flexShrink: 0 }} />

                  <button
                    type="button"
                    data-testid="mobile-fs-toggle-drawings-btn"
                    title={drawingsHidden ? 'Show All Drawings' : 'Hide All Drawings'}
                    aria-label={drawingsHidden ? 'Show All Drawings' : 'Hide All Drawings'}
                    onClick={() => {
                      triggerMobileHaptic('light', hapticsEnabled);
                      setDrawingsHidden((h) => !h);
                    }}
                    style={{
                      width: 32,
                      height: 32,
                      flexShrink: 0,
                      borderRadius: 7,
                      border: 'none',
                      backgroundColor: drawingsHidden ? P.accentSoft : 'transparent',
                      color: drawingsHidden ? P.accentText : P.muted,
                      display: 'grid',
                      placeItems: 'center',
                      cursor: 'pointer',
                    }}
                  >
                    {drawingsHidden ? <EyeOff size={15} /> : <Eye size={15} />}
                  </button>

                  <button
                    type="button"
                    data-testid="mobile-fs-undo-btn"
                    title="Undo Last Drawing"
                    aria-label="Undo Last Drawing"
                    onClick={() => {
                      triggerMobileHaptic('light', hapticsEnabled);
                      const last = symbolDrawings[symbolDrawings.length - 1];
                      if (last) handleDeleteDrawing(last.id);
                    }}
                    style={{
                      width: 32,
                      height: 32,
                      flexShrink: 0,
                      borderRadius: 7,
                      border: 'none',
                      backgroundColor: 'transparent',
                      color: P.muted,
                      display: 'grid',
                      placeItems: 'center',
                      cursor: 'pointer',
                    }}
                  >
                    <Undo2 size={15} />
                  </button>

                  <button
                    type="button"
                    data-testid="mobile-fs-clear-drawings-btn"
                    title="Clear Drawings on Symbol"
                    aria-label="Clear Drawings on Symbol"
                    onClick={() => {
                      triggerMobileHaptic('medium', hapticsEnabled);
                      handleClearSymbolDrawings();
                    }}
                    style={{
                      width: 32,
                      height: 32,
                      flexShrink: 0,
                      borderRadius: 7,
                      border: 'none',
                      backgroundColor: 'transparent',
                      color: P.dangerText,
                      display: 'grid',
                      placeItems: 'center',
                      cursor: 'pointer',
                    }}
                  >
                    <Trash2 size={15} />
                  </button>
                </aside>
              </>
            )}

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

          {/* Optional Simulated Paper Trading Bottom Drawer (Desktop Web) */}
          {isDesktopWeb && paperDrawerOpen && (
            <section
              data-testid="web-paper-trading-drawer"
              style={{
                height: 175,
                flexShrink: 0,
                backgroundColor: P.surface,
                borderTop: `1px solid ${P.borderStrong}`,
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '6px 12px',
                  borderBottom: `1px solid ${P.border}`,
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 12 }}>
                  <div style={{ display: 'inline-flex', gap: 4 }}>
                    {PAPER_ACCOUNT_IDS.map((accId) => {
                      const meta = PAPER_ACCOUNT_META[accId];
                      const isSel = activePaperAccountId === accId;
                      return (
                        <button
                          key={accId}
                          type="button"
                          onClick={() => setActivePaperAccountId(accId)}
                          style={{
                            padding: '3px 7px',
                            borderRadius: 5,
                            border: `1px solid ${isSel ? meta.accent : P.borderStrong}`,
                            backgroundColor: isSel ? meta.accentSoft : P.surfaceAlt,
                            color: isSel ? meta.accent : P.muted,
                            fontSize: 10.5,
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
                        >
                          {meta.shortLabel}
                        </button>
                      );
                    })}
                  </div>
                  <strong style={{ color: P.textStrong }}>{activeSymbol.symbol}</strong>
                  <span style={{ color: P.muted }}>
                    Equity:{' '}
                    <b style={{ color: P.textStrong }}>
                      {formatPaperCurrency(
                        paperEquity + openUnrealizedPnl,
                        paperWallets[activePaperAccountId].currency,
                      )}
                    </b>
                  </span>
                  <span style={{ color: openUnrealizedPnl >= 0 ? P.green : P.red, fontWeight: 600 }}>
                    Open P&amp;L:{' '}
                    {formatPaperCurrency(openUnrealizedPnl, paperWallets[activePaperAccountId].currency, true)}
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <input
                    type="number"
                    step="any"
                    min="0.001"
                    value={paperQtyInput}
                    onChange={(e) => setPaperQtyInput(e.target.value)}
                    aria-label="Order Quantity"
                    style={{
                      width: 72,
                      backgroundColor: P.inputBg,
                      border: `1px solid ${P.borderStrong}`,
                      borderRadius: 6,
                      padding: '4px 7px',
                      color: P.text,
                      fontSize: 11.5,
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => handlePlacePaperTrade('LONG')}
                    style={{
                      padding: '4px 10px',
                      borderRadius: 6,
                      border: 'none',
                      backgroundColor: '#089981',
                      color: '#FFFFFF',
                      fontSize: 11.5,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    Buy / Long
                  </button>
                  <button
                    type="button"
                    onClick={() => handlePlacePaperTrade('SHORT')}
                    style={{
                      padding: '4px 10px',
                      borderRadius: 6,
                      border: 'none',
                      backgroundColor: '#F23645',
                      color: '#FFFFFF',
                      fontSize: 11.5,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    Sell / Short
                  </button>
                  <button
                    type="button"
                    onClick={() => setPaperDrawerOpen(false)}
                    style={{ background: 'transparent', border: 'none', color: P.muted, cursor: 'pointer' }}
                  >
                    <X size={14} />
                  </button>
                </div>
              </div>
              <div style={{ flex: 1, overflowY: 'auto', padding: '6px 12px' }}>
                {(() => {
                  const activeDrawerPositions = paperPositions.filter(
                    (p) =>
                      (p.accountId ??
                        resolvePaperAccountIdForInstrument({
                          instrumentId: p.instrumentId,
                          symbol: p.symbol,
                          currency: p.currency,
                        })) === activePaperAccountId,
                  );
                  if (activeDrawerPositions.length === 0) {
                    return (
                      <div style={{ fontSize: 11.5, color: P.muted, padding: '20px 0', textAlign: 'center' }}>
                        No open paper positions in {paperWallets[activePaperAccountId].label}. Place a simulated Buy or Sell order above.
                      </div>
                    );
                  }
                  return (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      {activeDrawerPositions.map((pos) => {
                        const evalRes = evaluateMobilePositionLive(pos, {
                          activeSymbolId: activeSymbol.id,
                          activeLivePrice: liveQuotePrice ?? latestBar?.close,
                          quotes: watchlistQuotes,
                          nowMs: paperEvalNowMs,
                        });
                        const dec = pos.pricePrecision ?? 2;
                        const posCurr = evalRes.accountCurrency;
                        const opt = evalRes.optionAnalytics;
                        return (
                          <div
                            key={pos.id}
                            style={{
                              display: 'grid',
                              gridTemplateColumns: '150px 58px 90px 92px 92px 1fr auto',
                              alignItems: 'center',
                              gap: 8,
                              padding: '5px 8px',
                              borderRadius: 6,
                              backgroundColor: P.inputBg,
                              border: `1px solid ${P.border}`,
                              fontSize: 11.5,
                            }}
                          >
                            <strong style={{ color: P.textStrong, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {pos.symbol}
                            </strong>
                            <span style={{ color: pos.side === 'LONG' ? P.green : P.red, fontWeight: 700 }}>
                              {pos.side}
                            </span>
                            <span>{pos.lots ? `${pos.lots}L (${pos.qty})` : `Qty ${pos.qty}`}</span>
                            <span>Entry {pos.entryPrice.toFixed(dec)}</span>
                            <span>Mark {evalRes.markPrice.toFixed(dec)}</span>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                              <span style={{ color: evalRes.netPnl >= 0 ? P.green : P.red, fontWeight: 700 }}>
                                {formatPaperCurrency(evalRes.netPnl, posCurr, true)}
                              </span>
                              <span style={{ fontSize: 10, color: P.muted }}>
                                Fees {formatPaperCurrency(evalRes.totalFees, posCurr)}
                              </span>
                              {opt && (
                                <span
                                  style={{
                                    fontSize: 10,
                                    color: opt.thetaDecayPnl >= 0 ? P.green : '#F59E0B',
                                    fontWeight: 600,
                                  }}
                                >
                                  Θ {formatPaperCurrency(opt.positionThetaPerDay, posCurr, true)}/d · Decay {formatPaperCurrency(opt.thetaDecayPnl, posCurr, true)}
                                </span>
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={() => handleClosePaperPosition(pos)}
                              style={{
                                padding: '3px 8px',
                                borderRadius: 5,
                                border: `1px solid ${P.borderStrong}`,
                                backgroundColor: P.surfaceAlt,
                                color: P.text,
                                fontSize: 11,
                                cursor: 'pointer',
                              }}
                            >
                              Close
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  );
                })()}
              </div>
            </section>
          )}
        </div>

        {/* 3. RIGHT COLLAPSIBLE PRO DOCK (Watchlist · Alerts · Objects — Desktop Web >= 960px) */}
        {isDesktopWeb && rightDockOpen && (
          <aside
            data-testid="web-right-dock"
            style={{
              width: 284,
              flexShrink: 0,
              backgroundColor: P.surface,
              borderLeft: `1px solid ${P.border}`,
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              zIndex: 24,
            }}
          >
            {/* Dock Tabs */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(3, 1fr)',
                borderBottom: `1px solid ${P.border}`,
              }}
            >
              {(
                [
                  { id: 'watchlist', label: 'Watchlist', icon: TrendingUp },
                  { id: 'alerts', label: `Alerts (${alerts.length})`, icon: Bell },
                  { id: 'objects', label: 'Objects', icon: Layers },
                ] as const
              ).map((tab) => {
                const Icon = tab.icon;
                const active = rightDockTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setRightDockTab(tab.id)}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 4,
                      padding: '9px 4px',
                      border: 'none',
                      borderBottom: `2px solid ${active ? P.accent : 'transparent'}`,
                      backgroundColor: 'transparent',
                      color: active ? P.accentText : P.muted,
                      fontSize: 11,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    <Icon size={12} />
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </div>

            {/* TAB 1: WATCHLIST */}
            {rightDockTab === 'watchlist' && (
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                <div style={{ padding: 8, display: 'flex', flexDirection: 'column', gap: 6, borderBottom: `1px solid ${P.border}` }}>
                  <input
                    type="text"
                    value={watchlistQuery}
                    onChange={(e) => setWatchlistQuery(e.target.value)}
                    placeholder="Filter Crypto, Forex, Gold..."
                    style={{
                      backgroundColor: P.inputBg,
                      border: `1px solid ${P.borderStrong}`,
                      borderRadius: 6,
                      padding: '6px 8px',
                      color: P.text,
                      fontSize: 11.5,
                    }}
                  />
                  <div style={{ display: 'flex', gap: 4 }}>
                    {(['ALL', 'CRYPTO', 'FOREX', 'METALS'] as const).map((cat) => (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setWatchlistCategory(cat)}
                        style={{
                          flex: 1,
                          padding: '4px 0',
                          borderRadius: 5,
                          border: `1px solid ${watchlistCategory === cat ? P.accent : P.border}`,
                          backgroundColor: watchlistCategory === cat ? P.accentSoft : 'transparent',
                          color: watchlistCategory === cat ? P.accentText : P.muted,
                          fontSize: 10,
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        {cat}
                      </button>
                    ))}
                  </div>
                </div>

                <div style={{ flex: 1, overflowY: 'auto', padding: '4px 6px', display: 'flex', flexDirection: 'column', gap: 2 }}>
                  {dockWatchlistSymbols.map((s) => {
                    const isSelected = s.id === activeSymbol.id;
                    const q = watchlistQuotes[s.id];
                    const pct = q?.changePct ?? null;
                    return (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => setSelectedInstrumentId(s.id)}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                          padding: '7px 8px',
                          borderRadius: 7,
                          border: `1px solid ${isSelected ? P.accent : 'transparent'}`,
                          backgroundColor: isSelected ? P.accentSoft : 'transparent',
                          color: P.text,
                          textAlign: 'left',
                          cursor: 'pointer',
                        }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 12, fontWeight: 700, color: P.textStrong, display: 'flex', alignItems: 'center', gap: 5 }}>
                            <span>{s.symbol}</span>
                            {s.productType === 'FUTURES' && (
                              <span style={{ fontSize: 9, padding: '1px 4px', borderRadius: 3, backgroundColor: P.surfaceAlt, color: '#F59E0B' }}>
                                PERP
                              </span>
                            )}
                          </div>
                          <div style={{ fontSize: 10, color: P.muted, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {s.displayName}
                          </div>
                        </div>
                        <div style={{ textAlign: 'right', flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>
                          <div style={{ fontSize: 11.5, fontWeight: 700, color: P.textStrong }}>
                            {q ? q.price.toFixed(s.pricePrecision) : '—'}
                          </div>
                          <div
                            style={{
                              fontSize: 10,
                              fontWeight: 600,
                              color: pct === null ? P.muted : pct >= 0 ? P.green : P.red,
                            }}
                          >
                            {pct !== null ? `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%` : s.category}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* TAB 2: ALERTS */}
            {rightDockTab === 'alerts' && (
              <div style={{ flex: 1, overflowY: 'auto', padding: 10 }}>
                {renderAlertsBody()}
              </div>
            )}

            {/* TAB 3: OBJECTS (Drawings + Active Indicators Object Tree) */}
            {rightDockTab === 'objects' && (
              <div style={{ flex: 1, overflowY: 'auto', padding: 10 }}>
                {renderObjectTreeBody()}
              </div>
            )}
          </aside>
        )}
      </div>

      {/* ==================== BOTTOM BAR: DESKTOP PRO STATUS BAR vs MOBILE 4-TAB DOCK ==================== */}
      {isDesktopWeb ? (
        <footer
          data-testid="web-desktop-status-bar"
          style={{
            height: 28,
            flexShrink: 0,
            backgroundColor: P.surface,
            borderTop: `1px solid ${P.border}`,
            padding: '0 10px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: 11,
            color: P.muted,
            zIndex: 30,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: P.green, fontWeight: 600 }}>
              <span style={{ width: 6, height: 6, borderRadius: 999, backgroundColor: P.green }} />
              Connected · {feedSource || 'Live'}
            </span>
            <span data-testid="web-history-span" style={{ color: P.muted }}>
              {historySpanLabel}
            </span>
            <button
              type="button"
              onClick={() => setPaperDrawerOpen((o) => !o)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                border: 'none',
                backgroundColor: paperDrawerOpen ? P.accentSoft : 'transparent',
                color: paperDrawerOpen ? P.accentText : P.text,
                borderRadius: 4,
                padding: '2px 7px',
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <Briefcase size={11} />
              <span>Paper ({getPaperAccountCurrency(activePaperAccountId) === 'INR' ? '₹' : '$'})</span>
              {paperPositions.length > 0 && (
                <span style={{ color: openUnrealizedPnl >= 0 ? P.green : P.red }}>
                  ({formatPaperCurrency(openUnrealizedPnl, paperWallets[activePaperAccountId].currency, true)})
                </span>
              )}
            </button>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <button
              type="button"
              onClick={() => setCloudModalOpen(true)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                border: 'none',
                background: 'transparent',
                color: cloudState.user ? P.green : P.muted,
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <Cloud size={11} />
              <span>{cloudState.user ? `Cloud Synced · ${cloudState.user.email}` : 'Cloud Sync'}</span>
            </button>
            <DesktopIstClock color={P.text} />
          </div>
        </footer>
      ) : (
        <>
          {/* Mobile Expandable Fixed Bottom Overlay Drawer (Portrait & Fullscreen) */}
          {activeSheet !== 'none' && (mobileFullscreen || mobilePrimaryTab === 'chart') && (
            <>
              <div
                className="iv-backdrop-enter"
                onClick={() => setActiveSheet('none')}
                style={{ position: 'fixed', inset: 0, zIndex: 53, backgroundColor: isLight ? 'rgba(15, 23, 42, 0.28)' : 'rgba(2, 6, 23, 0.36)' }}
              />
              <section
                data-testid={`mobile-sheet-${activeSheet}`}
                className="iv-sheet-enter"
                {...bottomSheetSwipe.containerTouchHandlers}
                style={{
                  position: 'fixed',
                  bottom: mobileFullscreen
                    ? 'calc(10px + env(safe-area-inset-bottom, 0px))'
                    : 'calc(94px + env(safe-area-inset-bottom, 0px))',
                  left: mobileFullscreen ? 56 : 0,
                  right: mobileFullscreen ? 12 : 0,
                  maxWidth: mobileFullscreen ? 520 : undefined,
                  margin: mobileFullscreen ? '0 auto' : undefined,
                  maxHeight: '78dvh',
                  overflowY: 'auto',
                  overscrollBehavior: 'contain',
                  backgroundColor: P.surface,
                  borderTop: `1px solid ${P.borderStrong}`,
                  borderRadius: '16px 16px 0 0',
                  boxShadow: isLight ? '0 -10px 30px rgba(15,23,42,0.16)' : '0 -12px 36px rgba(0,0,0,0.48)',
                  padding: '6px 14px 14px',
                  zIndex: 55,
                  ...bottomSheetSwipe.dragStyle,
                }}
              >
                <div
                  {...bottomSheetSwipe.handleTouchHandlers}
                  data-testid="mobile-sheet-drag-handle"
                  style={{ padding: '4px 0 8px', cursor: 'grab', touchAction: 'none' }}
                >
                  <div
                    aria-hidden="true"
                    style={{
                      width: 38,
                      height: 4,
                      borderRadius: 999,
                      backgroundColor: P.borderStrong,
                      margin: '0 auto 8px',
                    }}
                  />
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <strong style={{ fontSize: 13.5, fontWeight: 800, color: P.textStrong }}>
                      {activeSheet === 'draw'
                        ? 'Drawing Tools'
                        : activeSheet === 'objects'
                          ? `Object Tree (${drawings.length})`
                          : `Alerts (${activeAlertsForSymbol.length})`}
                    </strong>
                    <button
                      type="button"
                      aria-label="Close Sheet"
                      onClick={() => setActiveSheet('none')}
                      style={{
                        width: 32,
                        height: 32,
                        borderRadius: 8,
                        backgroundColor: P.surfaceAlt,
                        border: `1px solid ${P.border}`,
                        color: P.muted,
                        display: 'grid',
                        placeItems: 'center',
                        cursor: 'pointer',
                      }}
                    >
                      <X size={15} />
                    </button>
                  </div>
                </div>

                {activeSheet === 'draw' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {/* All Desktop Drawing Tools — Compact Icon-Only Grid */}
                    <div
                      data-testid="mobile-drawing-icons-grid"
                      style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 7 }}
                    >
                      {DRAWING_RAIL_ITEMS.map((tool) => {
                        const ToolIcon = tool.icon;
                        const isActive = activeTool === tool.id;
                        return (
                          <button
                            key={tool.id}
                            type="button"
                            data-testid={`mobile-draw-tool-${tool.id}`}
                            aria-label={tool.label}
                            title={tool.label}
                            onClick={() => {
                              triggerMobileHaptic('light', hapticsEnabled);
                              setActiveTool(tool.id);
                              if (tool.id !== 'cursor' && tool.id !== 'crosshair') setActiveSheet('none');
                            }}
                            style={{
                              height: 40,
                              borderRadius: 9,
                              border: `1px solid ${isActive ? P.accent : P.borderStrong}`,
                              backgroundColor: isActive ? P.accentSoft : P.inputBg,
                              color: isActive ? P.accentText : P.textStrong,
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              cursor: 'pointer',
                            }}
                          >
                            <ToolIcon size={19} strokeWidth={1.35} />
                          </button>
                        );
                      })}
                    </div>

                    {/* Icon-Only Drawing Utility Row: Object Tree · Hide/Show · Undo · Load History · Clear All */}
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 7 }}>
                      <button
                        type="button"
                        data-testid="mobile-draw-open-objects-btn"
                        aria-label="Open Object Tree"
                        title="Object Tree (All Drawings)"
                        onClick={() => {
                          triggerMobileHaptic('light', hapticsEnabled);
                          setActiveSheet('objects');
                        }}
                        style={{
                          height: 36,
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 4,
                          borderRadius: 8,
                          border: `1px solid ${P.accent}`,
                          backgroundColor: P.accentSoft,
                          color: P.accentText,
                          fontSize: 11,
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        <ListTree size={16} />
                        {drawings.length > 0 && <span>{drawings.length}</span>}
                      </button>
                      <button
                        type="button"
                        aria-label={drawingsHidden ? 'Show Drawings' : 'Hide Drawings'}
                        title={drawingsHidden ? 'Show Drawings' : 'Hide Drawings'}
                        onClick={() => setDrawingsHidden((h) => !h)}
                        style={{
                          height: 36,
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          borderRadius: 8,
                          border: `1px solid ${drawingsHidden ? P.accent : P.borderStrong}`,
                          backgroundColor: drawingsHidden ? P.accentSoft : P.surfaceAlt,
                          color: drawingsHidden ? P.accentText : P.text,
                          cursor: 'pointer',
                        }}
                      >
                        <HideDrawingsToolIcon size={18} strokeWidth={1.4} />
                      </button>
                      <button
                        type="button"
                        aria-label="Undo Last Drawing"
                        title="Undo Last Drawing"
                        onClick={() => {
                          const last = symbolDrawings[symbolDrawings.length - 1];
                          if (last) handleDeleteDrawing(last.id);
                        }}
                        style={{
                          height: 36,
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          borderRadius: 8,
                          border: `1px solid ${P.borderStrong}`,
                          backgroundColor: P.surfaceAlt,
                          color: P.text,
                          cursor: 'pointer',
                        }}
                      >
                        <Undo2 size={16} />
                      </button>
                      <button
                        type="button"
                        aria-label="Load Older History"
                        title="Load Older History"
                        onClick={() => void loadOlderHistory()}
                        disabled={backfillingHistory || !hasMoreHistory}
                        style={{
                          height: 36,
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          borderRadius: 8,
                          border: `1px solid ${P.borderStrong}`,
                          backgroundColor: P.surfaceAlt,
                          color: P.accentText,
                          cursor: 'pointer',
                        }}
                      >
                        <History size={16} />
                      </button>
                      <button
                        type="button"
                        aria-label="Clear All Drawings"
                        title="Clear All Drawings"
                        onClick={handleClearSymbolDrawings}
                        style={{
                          height: 36,
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          borderRadius: 8,
                          border: '1px solid rgba(239,68,68,0.45)',
                          backgroundColor: 'rgba(239,68,68,0.12)',
                          color: P.dangerText,
                          cursor: 'pointer',
                        }}
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                  </div>
                )}

                {activeSheet === 'objects' && renderObjectTreeBody()}
                {activeSheet === 'alerts' && renderAlertsBody()}
              </section>
            </>
          )}

          {/* Mobile Searchable Indicators + Volume Profile Popover (Portrait & Fullscreen) */}
          {(mobileFullscreen || mobilePrimaryTab === 'chart') && indicatorsDropdownOpen && (
            <>
              <div
                className="iv-backdrop-enter"
                onClick={() => setIndicatorsDropdownOpen(false)}
                style={{ position: 'fixed', inset: 0, zIndex: 54 }}
              />
              <div
                data-testid="mobile-indicators-menu"
                className="iv-sheet-enter"
                style={{
                  position: 'fixed',
                  bottom: mobileFullscreen
                    ? 'calc(10px + env(safe-area-inset-bottom, 0px))'
                    : 'calc(98px + env(safe-area-inset-bottom, 0px))',
                  left: 8,
                  right: 8,
                  maxWidth: 390,
                  margin: '0 auto',
                  maxHeight: '64vh',
                  zIndex: 56,
                  borderRadius: '16px 16px 0 0',
                  backgroundColor: P.surface,
                  border: `1px solid ${P.borderStrong}`,
                  boxShadow: isLight ? '0 -10px 30px rgba(15,23,42,0.16)' : '0 -12px 36px rgba(0,0,0,0.55)',
                  display: 'flex',
                  flexDirection: 'column',
                  overflow: 'hidden',
                  ...indicatorsSheetSwipe.dragStyle,
                }}
              >
                <div style={{ padding: '6px 10px 8px', borderBottom: `1px solid ${P.border}`, display: 'flex', flexDirection: 'column', gap: 7 }}>
                  <div
                    {...indicatorsSheetSwipe.handleTouchHandlers}
                    style={{ padding: '4px 0', touchAction: 'none', cursor: 'grab' }}
                  >
                    <div
                      aria-hidden="true"
                      style={{
                        width: 38,
                        height: 4,
                        borderRadius: 999,
                        backgroundColor: P.borderStrong,
                        margin: '0 auto',
                      }}
                    />
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <div
                      style={{
                        flex: 1,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        padding: '6px 9px',
                        borderRadius: 8,
                        backgroundColor: P.inputBg,
                        border: `1px solid ${P.borderStrong}`,
                      }}
                    >
                      <Search size={13} color={P.muted} />
                      <input
                        type="text"
                        value={indicatorSearch}
                        onChange={(e) => setIndicatorSearch(e.target.value)}
                        placeholder="Search indicators & Volume Profiles..."
                        style={{
                          flex: 1,
                          background: 'transparent',
                          border: 'none',
                          outline: 'none',
                          color: P.textStrong,
                          fontSize: 12,
                        }}
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => setIndicatorsDropdownOpen(false)}
                      aria-label="Close Indicators"
                      style={{ background: 'transparent', border: 'none', color: P.muted, padding: 4, cursor: 'pointer' }}
                    >
                      <X size={15} />
                    </button>
                  </div>
                  <div style={{ display: 'flex', gap: 5, overflowX: 'auto', paddingBottom: 1 }}>
                    {(
                      [
                        { id: 'ALL', label: `All (${MOBILE_INDICATOR_TEMPLATES.length + MOBILE_VP_INDICATORS.length})` },
                        { id: 'VolumeProfile', label: `Volume Profile (${MOBILE_VP_INDICATORS.length})` },
                        { id: 'ACTIVE', label: `Active (${indicators.length + activeVpCount})` },
                        { id: 'Trend', label: 'Trend' },
                        { id: 'Momentum', label: 'Momentum' },
                        { id: 'Volatility', label: 'Volatility' },
                        { id: 'Volume', label: 'Volume' },
                      ] as const
                    ).map((cat) => {
                      const active = indicatorCatFilter === cat.id;
                      return (
                        <button
                          key={cat.id}
                          type="button"
                          onClick={() => setIndicatorCatFilter(cat.id)}
                          style={{
                            padding: '4px 9px',
                            borderRadius: 999,
                            border: `1px solid ${active ? P.accent : P.border}`,
                            backgroundColor: active ? P.accentSoft : P.surfaceAlt,
                            color: active ? P.accentText : P.muted,
                            fontSize: 10.5,
                            fontWeight: 700,
                            whiteSpace: 'nowrap',
                            cursor: 'pointer',
                          }}
                        >
                          {cat.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div
                  {...indicatorsSheetSwipe.containerTouchHandlers}
                  style={{ flex: 1, overflowY: 'auto', padding: 8, display: 'flex', flexDirection: 'column', gap: 5 }}
                >
                  {(indicatorCatFilter === 'ALL' || indicatorCatFilter === 'VolumeProfile' || indicatorCatFilter === 'Volume') &&
                    filteredVpIndicators.map((vp) => {
                      const isOn = vp.toggleKey ? vpConfig[vp.toggleKey] : activeTool === vp.drawingTool;
                      return (
                        <button
                          key={vp.id}
                          type="button"
                          data-testid={`mobile-vp-opt-${vp.id}`}
                          onClick={() => {
                            triggerMobileHaptic('light', hapticsEnabled);
                            if (vp.toggleKey) {
                              const k = vp.toggleKey;
                              setVpConfig((prev) => ({ ...prev, [k]: !prev[k] }));
                            } else if (vp.drawingTool) {
                              setActiveTool(vp.drawingTool);
                              setIndicatorsDropdownOpen(false);
                            }
                          }}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                            padding: '8px 10px',
                            borderRadius: 8,
                            border: `1px solid ${isOn ? P.accent : P.border}`,
                            backgroundColor: isOn ? P.accentSoft : P.inputBg,
                            color: P.textStrong,
                            fontSize: 12,
                            fontWeight: 600,
                            textAlign: 'left',
                            cursor: 'pointer',
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                            <BarChart3 size={14} color={vp.color} style={{ flexShrink: 0 }} />
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontWeight: 700, fontSize: 12, color: P.textStrong }}>{vp.name}</div>
                              <div style={{ fontSize: 10, color: P.muted }}>{vp.subtitle}</div>
                            </div>
                          </div>
                          <span
                            style={{
                              fontSize: 10,
                              fontWeight: 700,
                              padding: '2px 7px',
                              borderRadius: 999,
                              flexShrink: 0,
                              backgroundColor: isOn ? 'rgba(16,185,129,0.2)' : P.surfaceAlt,
                              color: isOn ? P.green : P.muted,
                            }}
                          >
                            {vp.toggleKey ? (isOn ? 'ON ✓' : 'OFF') : 'Draw'}
                          </span>
                        </button>
                      );
                    })}

                  {indicatorCatFilter === 'ACTIVE' ? (
                    indicators.length === 0 && activeVpCount === 0 ? (
                      <div style={{ padding: 20, textAlign: 'center', color: P.muted, fontSize: 12 }}>
                        No active indicators yet. Switch to All or Volume Profile to add.
                      </div>
                    ) : (
                      <>
                        {MOBILE_VP_INDICATORS.filter((vp) => vp.toggleKey && vpConfig[vp.toggleKey]).map((vp) => (
                          <div
                            key={vp.id}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              padding: '7px 10px',
                              borderRadius: 8,
                              backgroundColor: P.inputBg,
                              border: `1px solid ${P.accent}`,
                            }}
                          >
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: 12, fontWeight: 700, color: P.textStrong }}>
                              <BarChart3 size={13} color={vp.color} />
                              {vp.name}
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                if (vp.toggleKey) {
                                  const k = vp.toggleKey;
                                  setVpConfig((prev) => ({ ...prev, [k]: false }));
                                }
                              }}
                              style={{ background: 'transparent', border: 'none', color: '#F87171', cursor: 'pointer', padding: 3 }}
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        ))}
                        {indicators.map((ind) => (
                          <div
                            key={ind.id}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              padding: '7px 10px',
                              borderRadius: 8,
                              backgroundColor: P.inputBg,
                              border: `1px solid ${P.border}`,
                            }}
                          >
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: 12, fontWeight: 700, color: P.textStrong }}>
                              <span style={{ width: 8, height: 8, borderRadius: 999, backgroundColor: ind.color || '#38BDF8' }} />
                              {ind.name}
                            </span>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <button
                                type="button"
                                onClick={() => handleToggleIndicatorVisible(ind.id)}
                                style={{ background: 'transparent', border: 'none', color: P.muted, cursor: 'pointer', padding: 3 }}
                              >
                                {ind.enabled ? <Eye size={14} /> : <EyeOff size={14} />}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteIndicator(ind.id)}
                                style={{ background: 'transparent', border: 'none', color: '#F87171', cursor: 'pointer', padding: 3 }}
                              >
                                <Trash2 size={14} />
                              </button>
                            </div>
                          </div>
                        ))}
                      </>
                    )
                  ) : indicatorCatFilter !== 'VolumeProfile' ? (
                    filteredIndicatorTemplates
                      .filter((t) => indicatorCatFilter === 'ALL' || t.category === indicatorCatFilter)
                      .map((tpl) => {
                        const existing = indicators.find((i) => i.typeId === tpl.typeId);
                        return (
                          <button
                            key={tpl.typeId}
                            type="button"
                            data-testid={`mobile-ind-opt-${tpl.typeId}`}
                            onClick={() => {
                              triggerMobileHaptic('light', hapticsEnabled);
                              if (existing) {
                                handleDeleteIndicator(existing.id);
                              } else {
                                handleAddIndicator(tpl);
                              }
                            }}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              padding: '8px 10px',
                              borderRadius: 8,
                              border: `1px solid ${existing ? P.accent : P.border}`,
                              backgroundColor: existing ? P.accentSoft : P.inputBg,
                              color: P.textStrong,
                              fontSize: 12,
                              fontWeight: 600,
                              textAlign: 'left',
                              cursor: 'pointer',
                            }}
                          >
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                              <span style={{ width: 8, height: 8, borderRadius: 999, backgroundColor: tpl.color, flexShrink: 0 }} />
                              <span>{tpl.name}</span>
                            </span>
                            <span
                              style={{
                                fontSize: 10,
                                fontWeight: 700,
                                padding: '2px 7px',
                                borderRadius: 999,
                                backgroundColor: existing ? 'rgba(16,185,129,0.2)' : P.surfaceAlt,
                                color: existing ? P.green : P.muted,
                              }}
                            >
                              {existing ? 'Active ✓' : '+ Add'}
                            </span>
                          </button>
                        );
                      })
                  ) : null}
                </div>
              </div>
            </>
          )}

          {/* Hoisted Mobile Timeframe Menu Overlay: kept mounted even while Android soft keyboard is open so custom TF input never blurs/dismisses keypad */}
          {!isDesktopWeb && !mobileFullscreen && mobilePrimaryTab === 'chart' && timeframeDropdownOpen && (
            <>
              <div
                data-testid="mobile-timeframe-backdrop"
                onClick={() => setTimeframeDropdownOpen(false)}
                style={{
                  position: 'fixed',
                  inset: 0,
                  zIndex: 74,
                  backgroundColor: 'rgba(2, 6, 23, 0.28)',
                }}
              />
              <div
                data-testid="mobile-timeframe-menu"
                onPointerDown={(e) => e.stopPropagation()}
                onTouchStart={(e) => e.stopPropagation()}
                style={{
                  position: 'fixed',
                  bottom: mobileKeyboardOpen
                    ? '12px'
                    : 'calc(102px + env(safe-area-inset-bottom, 0px))',
                  left: 8,
                  zIndex: 75,
                  width: 274,
                  maxWidth: 'calc(100vw - 16px)',
                  maxHeight: 'calc(100dvh - 24px)',
                  overflowY: 'auto',
                  padding: 10,
                  borderRadius: 12,
                  backgroundColor: P.surface,
                  border: `1px solid ${P.borderStrong}`,
                  boxShadow: '0 -12px 32px rgba(0,0,0,0.52)',
                }}
              >
                {renderTimeframeMenuBody()}
              </div>
            </>
          )}

          {/* Mobile Chart Quick Action Strip: Timeframe · Chart Type · Indicators (with VP) · Draw · Objects · Alerts */}
          {!mobileFullscreen && !mobileKeyboardOpen && mobilePrimaryTab === 'chart' && (
            <div
              data-testid="mobile-chart-tools-strip"
              style={{
                position: 'relative',
                display: 'grid',
                gridTemplateColumns: 'repeat(6, 1fr)',
                backgroundColor: P.surfaceAlt,
                borderTop: `1px solid ${P.border}`,
                zIndex: 39,
              }}
            >
              {/* 1. Bottom Timeframe Selector (opens upward with 1m..12M including 8h, 12h, 12M & custom TF builder) */}
              <div style={{ position: 'relative', display: 'flex' }}>
                <button
                  type="button"
                  data-testid="mobile-timeframe-btn"
                  aria-label="Select Timeframe"
                  onClick={() => {
                    triggerMobileHaptic('light', hapticsEnabled);
                    setActiveSheet('none');
                    setIndicatorsDropdownOpen(false);
                    setChartTypeDropdownOpen(false);
                    setTimeframeDropdownOpen((o) => !o);
                  }}
                  style={{
                    flex: 1,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 3,
                    minHeight: 40,
                    padding: '8px 2px',
                    border: 'none',
                    backgroundColor: timeframeDropdownOpen ? P.accentSoft : 'transparent',
                    color: timeframeDropdownOpen ? P.accentText : P.textStrong,
                    fontSize: 12,
                    fontWeight: 800,
                    cursor: 'pointer',
                  }}
                >
                  <span>{timeframe}</span>
                  <span style={{ fontSize: 8.5, opacity: 0.75 }}>▴</span>
                </button>
              </div>

              {/* 2. Bottom Chart / Candle Type Selector (Moved from Top Bar, opens upward!) */}
              <div style={{ position: 'relative', display: 'flex' }}>
                <button
                  type="button"
                  data-testid="mobile-chart-type-btn"
                  aria-label="Chart Type"
                  title={MOBILE_CHART_TYPES.find((c) => c.id === chartType)?.label || 'Candles'}
                  onClick={() => {
                    triggerMobileHaptic('light', hapticsEnabled);
                    setActiveSheet('none');
                    setTimeframeDropdownOpen(false);
                    setIndicatorsDropdownOpen(false);
                    setChartTypeDropdownOpen((o) => !o);
                  }}
                  style={{
                    flex: 1,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 3,
                    minHeight: 40,
                    padding: '8px 2px',
                    border: 'none',
                    backgroundColor: chartTypeDropdownOpen ? P.accentSoft : 'transparent',
                    color: chartTypeDropdownOpen ? P.accentText : P.textStrong,
                    cursor: 'pointer',
                  }}
                >
                  <ChartTypeGlyph type={chartType} size={15} color={chartTypeDropdownOpen ? P.accentText : P.textStrong} />
                  <span style={{ fontSize: 8.5, opacity: 0.75 }}>▴</span>
                </button>

                {chartTypeDropdownOpen && (
                  <>
                    <div
                      onClick={() => setChartTypeDropdownOpen(false)}
                      style={{ position: 'fixed', inset: 0, zIndex: 54 }}
                    />
                    <div
                      data-testid="mobile-chart-type-menu"
                      style={{
                        position: 'absolute',
                        bottom: 'calc(100% + 8px)',
                        left: -12,
                        zIndex: 56,
                        minWidth: 168,
                        padding: 6,
                        borderRadius: 11,
                        backgroundColor: P.surface,
                        border: `1px solid ${P.borderStrong}`,
                        boxShadow: '0 -12px 32px rgba(0,0,0,0.5)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 3,
                      }}
                    >
                      {MOBILE_CHART_TYPES.map((ct) => {
                        const active = chartType === ct.id;
                        return (
                          <button
                            key={ct.id}
                            type="button"
                            data-testid={`mobile-ct-opt-${ct.id}`}
                            onClick={() => {
                              triggerMobileHaptic('light', hapticsEnabled);
                              setChartType(ct.id);
                              setChartTypeDropdownOpen(false);
                            }}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 9,
                              padding: '7px 10px',
                              borderRadius: 7,
                              border: 'none',
                              backgroundColor: active ? P.accentSoft : 'transparent',
                              color: active ? P.accentText : P.text,
                              fontSize: 12,
                              fontWeight: active ? 700 : 600,
                              textAlign: 'left',
                              cursor: 'pointer',
                            }}
                          >
                            <ChartTypeGlyph type={ct.id} size={15} color={active ? P.accentText : P.text} />
                            <span>{ct.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>

              {/* 3. Bottom Indicators Icon Button (Includes full Volume Profile suite inside!) */}
              <button
                type="button"
                data-testid="mobile-nav-indicators"
                aria-label="Indicators"
                title="Indicators & Volume Profile"
                onClick={() => {
                  triggerMobileHaptic('light', hapticsEnabled);
                  setActiveSheet('none');
                  setTimeframeDropdownOpen(false);
                  setChartTypeDropdownOpen(false);
                  setIndicatorsDropdownOpen((o) => !o);
                }}
                style={{
                  position: 'relative',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  minHeight: 40,
                  padding: '8px 2px',
                  border: 'none',
                  backgroundColor: indicatorsDropdownOpen ? P.accentSoft : 'transparent',
                  color: indicatorsDropdownOpen ? P.accentText : P.infoIcon,
                  cursor: 'pointer',
                }}
              >
                <SlidersHorizontal size={16} color={indicatorsDropdownOpen ? P.accentText : P.infoIcon} />
                {enabledIndicatorCount > 0 && (
                  <span
                    style={{
                      position: 'absolute',
                      top: 3,
                      right: '20%',
                      minWidth: 14,
                      height: 14,
                      padding: '0 3.5px',
                      borderRadius: 999,
                      backgroundColor: P.accent,
                      color: '#FFFFFF',
                      fontSize: 9,
                      fontWeight: 800,
                      display: 'grid',
                      placeItems: 'center',
                      lineHeight: 1,
                    }}
                  >
                    {enabledIndicatorCount}
                  </span>
                )}
              </button>

              {/* 4. Draw · 5. Objects · 6. Alerts */}
              {(
                [
                  { id: 'draw', label: 'Draw', icon: Pencil, badge: 0 },
                  { id: 'objects', label: 'Objects', icon: ListTree, badge: symbolDrawings.length },
                  { id: 'alerts', label: 'Alerts', icon: Bell, badge: 0 },
                ] as const
              ).map((tool) => {
                const Icon = tool.icon;
                const active = activeSheet === tool.id;
                return (
                  <button
                    key={tool.id}
                    type="button"
                    data-testid={`mobile-nav-${tool.id}`}
                    onClick={() => {
                      triggerMobileHaptic('light', hapticsEnabled);
                      setIndicatorsDropdownOpen(false);
                      setTimeframeDropdownOpen(false);
                      setChartTypeDropdownOpen(false);
                      setActiveSheet((prev) => (prev === tool.id ? 'none' : tool.id));
                    }}
                    style={{
                      position: 'relative',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 4,
                      minHeight: 40,
                      padding: '8px 2px',
                      border: 'none',
                      backgroundColor: active ? P.accentSoft : 'transparent',
                      color: active ? P.accentText : P.muted,
                      fontSize: 10.5,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    <Icon size={13} />
                    <span>{tool.label}</span>
                    {tool.badge > 0 && (
                      <span
                        style={{
                          minWidth: 14,
                          height: 14,
                          padding: '0 3px',
                          borderRadius: 999,
                          backgroundColor: P.accent,
                          color: '#FFFFFF',
                          fontSize: 8.5,
                          fontWeight: 800,
                          display: 'inline-grid',
                          placeItems: 'center',
                          lineHeight: 1,
                        }}
                      >
                        {tool.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {/* TradingView-Style 6-Tab Primary Bottom Navigation Bar (auto-hides while soft keyboard is open) */}
          {!mobileFullscreen && !mobileKeyboardOpen && (
            <nav
              data-testid="mobile-tv-tabbar"
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(6, 1fr)',
                backgroundColor: P.surface,
                borderTop: `1px solid ${P.border}`,
                paddingBottom: 'env(safe-area-inset-bottom, 0px)',
                zIndex: 40,
              }}
            >
              {(
                [
                  { id: 'watchlist', label: 'Watchlist', icon: List, badge: 0 },
                  { id: 'chart', label: 'Chart', icon: Activity, badge: 0 },
                  { id: 'options', label: 'Options', icon: Layers, badge: 0 },
                  { id: 'scanner', label: 'Scanner', icon: Flame, badge: 0 },
                  { id: 'trade', label: 'Trade', icon: Briefcase, badge: paperPositions.length },
                  { id: 'menu', label: 'Menu', icon: Menu, badge: allowSelfUpdate && mobileAppUpdate?.status === 'update-available' ? 1 : 0 },
                ] as const
              ).map((tab) => {
                const Icon = tab.icon;
                const active = mobilePrimaryTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    data-testid={`mobile-tab-${tab.id}`}
                    onClick={() => {
                      triggerMobileHaptic('light', hapticsEnabled);
                      setActiveSheet('none');
                      setIndicatorsDropdownOpen(false);
                      setTimeframeDropdownOpen(false);
                      setChartTypeDropdownOpen(false);
                      setSymbolPickerOpen(false);
                      setMobilePrimaryTab(tab.id);
                    }}
                    style={{
                      position: 'relative',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 3,
                      minHeight: 54,
                      padding: '8px 2px',
                      border: 'none',
                      borderTop: `2.5px solid ${active ? P.accent : 'transparent'}`,
                      backgroundColor: 'transparent',
                      color: active ? P.accentText : P.muted,
                      fontSize: 10,
                      fontWeight: active ? 700 : 600,
                      cursor: 'pointer',
                    }}
                  >
                    <Icon size={17} />
                    <span>{tab.label}</span>
                    {tab.badge > 0 && (
                      <span
                        style={{
                          position: 'absolute',
                          top: 4,
                          right: '22%',
                          minWidth: 15,
                          height: 15,
                          padding: '0 4px',
                          borderRadius: 999,
                          backgroundColor: P.accent,
                          color: '#FFFFFF',
                          fontSize: 9.5,
                          fontWeight: 800,
                          display: 'grid',
                          placeItems: 'center',
                        }}
                      >
                        {tab.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
          )}
        </>
      )}

      {/* ==================== DESKTOP INDICATORS CATALOG MODAL ==================== */}
      {indicatorsModalOpen && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 60,
            backgroundColor: 'rgba(6, 10, 18, 0.72)',
            backdropFilter: 'blur(3px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
          onClick={() => setIndicatorsModalOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: 460,
              maxHeight: '78vh',
              backgroundColor: P.surface,
              border: `1px solid ${P.borderStrong}`,
              borderRadius: 12,
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              boxShadow: '0 24px 64px rgba(0,0,0,0.55)',
            }}
          >
            <div
              style={{
                padding: '12px 14px',
                borderBottom: `1px solid ${P.border}`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <strong style={{ fontSize: 14, color: P.textStrong }}>Indicators &amp; Overlays</strong>
              <button
                type="button"
                onClick={() => setIndicatorsModalOpen(false)}
                style={{ background: 'transparent', border: 'none', color: P.muted, cursor: 'pointer' }}
              >
                <X size={16} />
              </button>
            </div>
            <div style={{ padding: '10px 14px', borderBottom: `1px solid ${P.border}` }}>
              <input
                type="text"
                autoFocus
                value={indicatorSearch}
                onChange={(e) => setIndicatorSearch(e.target.value)}
                placeholder="Search EMA, VWAP, RSI, Supertrend, Ichimoku..."
                style={{
                  width: '100%',
                  backgroundColor: P.inputBg,
                  border: `1px solid ${P.borderStrong}`,
                  borderRadius: 7,
                  padding: '8px 10px',
                  color: P.text,
                  fontSize: 12.5,
                }}
              />
            </div>
            <div style={{ overflowY: 'auto', padding: 10, display: 'flex', flexDirection: 'column', gap: 5 }}>
              {filteredIndicatorTemplates.map((tpl) => (
                <button
                  key={tpl.typeId}
                  type="button"
                  onClick={() => handleAddIndicator(tpl)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '9px 12px',
                    borderRadius: 8,
                    border: `1px solid ${P.border}`,
                    backgroundColor: P.inputBg,
                    color: P.textStrong,
                    cursor: 'pointer',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ width: 8, height: 8, borderRadius: 999, backgroundColor: tpl.color }} />
                    <span style={{ fontSize: 12.5, fontWeight: 600 }}>{tpl.name}</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 10, color: P.muted }}>{tpl.category}</span>
                    <Plus size={14} color={P.accentText} />
                  </div>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ==================== DESKTOP CLOUD SYNC & ACCOUNT MODAL ==================== */}
      {cloudModalOpen && (
        <div
          data-testid="web-cloud-sync-modal"
          className="iv-backdrop-enter"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 62,
            backgroundColor: isLight ? 'rgba(15, 23, 42, 0.36)' : 'rgba(6, 10, 18, 0.72)',
            backdropFilter: 'blur(3px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
          onClick={() => setCloudModalOpen(false)}
        >
          <div
            className="iv-sheet-enter"
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: 420,
              backgroundColor: P.surface,
              border: `1px solid ${P.borderStrong}`,
              borderRadius: 12,
              overflow: 'hidden',
              boxShadow: isLight ? '0 20px 48px rgba(15,23,42,0.18)' : '0 24px 64px rgba(0,0,0,0.55)',
            }}
          >
            <div
              style={{
                padding: '12px 16px',
                borderBottom: `1px solid ${P.border}`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Cloud size={16} color={P.infoIcon} />
                <div>
                  <div style={{ fontSize: 13.5, fontWeight: 700, color: P.textStrong }}>
                    Insiderview Cloud Sync
                  </div>
                  <div style={{ fontSize: 10.5, color: P.muted }}>
                    Sync Drawings, Indicators &amp; Alerts with Insiderview Desktop
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setCloudModalOpen(false)}
                style={{ background: 'transparent', border: 'none', color: P.muted, cursor: 'pointer' }}
              >
                <X size={16} />
              </button>
            </div>
            <div style={{ padding: 16 }}>{renderCloudSyncBody()}</div>
          </div>
        </div>
      )}

      {/* ==================== SYMBOL SEARCH MODAL ==================== */}
      {symbolPickerOpen && (
        <div
          className="iv-backdrop-enter"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 65,
            backgroundColor: isLight ? 'rgba(15, 23, 42, 0.36)' : 'rgba(6, 10, 18, 0.78)',
            backdropFilter: 'blur(3px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 14,
          }}
          onClick={() => setSymbolPickerOpen(false)}
        >
          <div
            className="iv-sheet-enter"
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: 460,
              maxHeight: '80vh',
              backgroundColor: P.surface,
              border: `1px solid ${P.borderStrong}`,
              borderRadius: 16,
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              boxShadow: isLight ? '0 20px 48px rgba(15,23,42,0.18)' : '0 24px 64px rgba(0,0,0,0.55)',
            }}
          >
            <div style={{ padding: '12px 12px 10px', borderBottom: `1px solid ${P.border}`, display: 'flex', flexDirection: 'column', gap: 9 }}>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input
                  type="text"
                  autoFocus
                  value={symbolQuery}
                  onChange={(e) => setSymbolQuery(e.target.value)}
                  placeholder={`Search ${mobileCatalog.length.toLocaleString()} scripts (Binance, CoinDCX, Forex, NSE)...`}
                  style={{
                    flex: 1,
                    minHeight: 40,
                    backgroundColor: P.inputBg,
                    border: `1px solid ${P.borderStrong}`,
                    borderRadius: 10,
                    padding: '9px 12px',
                    color: P.textStrong,
                    fontSize: 13.5,
                  }}
                />
                <button
                  type="button"
                  title="Refresh Full Catalog"
                  onClick={() => void loadFullMobileCatalog(true)}
                  style={{
                    background: P.surfaceAlt,
                    border: `1px solid ${P.borderStrong}`,
                    borderRadius: 9,
                    width: 36,
                    height: 36,
                    display: 'grid',
                    placeItems: 'center',
                    color: catalogRefreshing ? P.accentText : P.muted,
                    cursor: 'pointer',
                    flexShrink: 0,
                  }}
                >
                  <RefreshCw size={15} />
                </button>
                <button
                  type="button"
                  aria-label="Close Symbol Search"
                  onClick={() => setSymbolPickerOpen(false)}
                  style={{
                    width: 36,
                    height: 36,
                    borderRadius: 9,
                    border: `1px solid ${P.border}`,
                    backgroundColor: P.inputBg,
                    color: P.muted,
                    display: 'grid',
                    placeItems: 'center',
                    cursor: 'pointer',
                    flexShrink: 0,
                  }}
                >
                  <X size={17} />
                </button>
              </div>
              <div style={{ display: 'flex', gap: 5, overflowX: 'auto', alignItems: 'center' }}>
                {(
                  [
                    { id: 'ALL', label: `All (${mobileCatalog.length})` },
                    { id: 'BINANCE', label: 'Binance' },
                    { id: 'COINDCX', label: 'CoinDCX' },
                    { id: 'FOREX', label: 'Forex' },
                    { id: 'FYERS', label: `NSE (${nseCatalogCount})` },
                  ] as const
                ).map((ex) => {
                  const active = symbolExchangeFilter === ex.id;
                  return (
                    <button
                      key={ex.id}
                      type="button"
                      data-testid={`mobile-search-exchange-${ex.id}`}
                      onClick={() => {
                        setSymbolExchangeFilter(ex.id);
                        setSymbolPickerLimit(150);
                        if (ex.id === 'FOREX' || ex.id === 'FYERS') {
                          setSymbolSegmentFilter('ALL');
                        }
                      }}
                      style={{
                        padding: '4px 9px',
                        borderRadius: 999,
                        border: `1px solid ${active ? P.accent : P.border}`,
                        backgroundColor: active ? P.accent : P.surfaceAlt,
                        color: active ? '#FFFFFF' : P.text,
                        fontSize: 11,
                        fontWeight: 700,
                        whiteSpace: 'nowrap',
                        cursor: 'pointer',
                      }}
                    >
                      {ex.label}
                    </button>
                  );
                })}
              </div>
              {showSearchSegmentBar && (
                <div
                  data-testid="mobile-search-segment-bar"
                  style={{ display: 'flex', gap: 5, alignItems: 'center' }}
                >
                  {(
                    [
                      { id: 'ALL', label: `All (${searchSegmentCounts.all})` },
                      { id: 'FUTURES', label: `Futures (${searchSegmentCounts.futures})` },
                      { id: 'SPOT', label: `Spot (${searchSegmentCounts.spot})` },
                    ] as const
                  ).map((seg) => {
                    const active = symbolSegmentFilter === seg.id;
                    const segColor =
                      seg.id === 'FUTURES'
                        ? '#A855F7'
                        : seg.id === 'SPOT'
                          ? '#0EA5E9'
                          : P.accent;
                    return (
                      <button
                        key={seg.id}
                        type="button"
                        data-testid={`mobile-search-segment-${seg.id}`}
                        onClick={() => {
                          setSymbolSegmentFilter(seg.id);
                          setSymbolPickerLimit(150);
                        }}
                        style={{
                          flex: 1,
                          padding: '5px 8px',
                          borderRadius: 7,
                          border: `1px solid ${active ? segColor : P.border}`,
                          backgroundColor: active ? `${segColor}24` : P.inputBg,
                          color: active ? segColor : P.muted,
                          fontSize: 11,
                          fontWeight: 800,
                          whiteSpace: 'nowrap',
                          cursor: 'pointer',
                        }}
                      >
                        {seg.label}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
            <div style={{ overflowY: 'auto', padding: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
              {filteredSymbols.map((s) => {
                const isCdxFut = s.provider === 'COINDCX_FUTURES';
                const isBinFut = s.provider === 'BINANCE_FUTURES';
                const badgeText =
                  s.provider === 'EXNESS_API'
                    ? 'SWISSQUOTE'
                    : s.provider === 'FYERS' || s.provider === 'NSE'
                      ? 'NSE'
                      : isCdxFut
                        ? 'COINDCX FUTURES'
                        : s.provider === 'COINDCX_SPOT'
                          ? 'COINDCX SPOT'
                          : isBinFut
                            ? 'BINANCE FUTURES'
                            : s.provider.replace('_API', '').replace('_', ' ');
                const badgeColor = isCdxFut
                  ? '#C084FC'
                  : isBinFut
                    ? '#FACC15'
                    : '#38BDF8';
                return (
                <button
                  key={s.id}
                  type="button"
                  data-testid={`mobile-search-row-${s.id}`}
                  onClick={() => {
                    setSelectedInstrumentId(s.id);
                    setSymbolPickerOpen(false);
                    setSymbolQuery('');
                  }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    minHeight: 48,
                    padding: '10px 12px',
                    borderRadius: 10,
                    border: `1px solid ${s.id === activeSymbol.id ? P.accent : P.border}`,
                    backgroundColor: s.id === activeSymbol.id ? P.accentSoft : P.inputBg,
                    color: P.textStrong,
                    textAlign: 'left',
                    cursor: 'pointer',
                  }}
                >
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 700 }}>{s.symbol}</div>
                    <div style={{ fontSize: 11, color: P.muted }}>{s.displayName}</div>
                  </div>
                  <span
                    style={{
                      fontSize: 10,
                      padding: '2px 6px',
                      borderRadius: 4,
                      backgroundColor: isCdxFut
                        ? 'rgba(168,85,247,0.16)'
                        : isBinFut
                          ? 'rgba(234,179,8,0.16)'
                          : P.surfaceAlt,
                      color: badgeColor,
                      fontWeight: 700,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {badgeText}
                  </span>
                </button>
                );
              })}
              {filteredSymbolsAll.length > filteredSymbols.length && (
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, padding: '8px 4px' }}>
                  <div style={{ fontSize: 11, color: P.muted }}>
                    Showing {filteredSymbols.length} of {filteredSymbolsAll.length.toLocaleString()} scripts — type above to search any script
                  </div>
                  <button
                    type="button"
                    data-testid="mobile-symbol-load-more-btn"
                    onClick={() => setSymbolPickerLimit((n) => n + 200)}
                    style={{
                      padding: '6px 14px',
                      borderRadius: 7,
                      border: `1px solid ${P.borderStrong}`,
                      backgroundColor: P.surfaceAlt,
                      color: P.textStrong,
                      fontSize: 11.5,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    Load More ({(filteredSymbolsAll.length - filteredSymbols.length).toLocaleString()} remaining)
                  </button>
                </div>
              )}
              {(() => {
                const cleanQ = symbolQuery.trim().toUpperCase();
                const hasExact = filteredSymbolsAll.some((x) => x.symbol.toUpperCase() === cleanQ);
                if (
                  (symbolExchangeFilter === 'FYERS' || symbolExchangeFilter === 'ALL') &&
                  /^[A-Z0-9&-]{2,20}$/.test(cleanQ) &&
                  !hasExact
                ) {
                  return (
                    <button
                      type="button"
                      data-testid="mobile-symbol-direct-nse-btn"
                      onClick={() => {
                        const target = resolveOptionUnderlyingInstrument('NSE', cleanQ);
                        if (target) setSelectedInstrumentId(target.id);
                        setSymbolPickerOpen(false);
                        setSymbolQuery('');
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '9px 12px',
                        borderRadius: 8,
                        border: `1px dashed ${P.accent}`,
                        backgroundColor: P.accentSoft,
                        color: P.accentText,
                        textAlign: 'left',
                        cursor: 'pointer',
                      }}
                    >
                      <div>
                        <div style={{ fontSize: 12.5, fontWeight: 800 }}>Open {cleanQ} on NSE</div>
                        <div style={{ fontSize: 10.5, color: P.muted }}>Load NSE equity directly</div>
                      </div>
                      <span style={{ fontSize: 10, fontWeight: 800 }}>NSE →</span>
                    </button>
                  );
                }
                return null;
              })()}
            </div>
          </div>
        </div>
      )}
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
        onChange={(partial) =>
          setChartSettings((prev) => sanitizeChartSettings(partial, prev))
        }
        onReset={() => setChartSettings({ ...DEFAULT_CHART_SETTINGS })}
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
      {/* ==================== ON-CHART OPTION STRIKE DEPTH & ORDER SHEET ==================== */}
      {chartDepthSheetOpen && activeSymbol.optionMeta && activeOptionChartRow && (() => {
        const sheetProvider: MobileOptionsProvider =
          activeSymbol.optionMeta.provider === 'COINDCX' || activeSymbol.id.startsWith('COINDCX_OPT:')
            ? 'COINDCX'
            : 'NSE';
        const resolvedSpot = resolveOptionUnderlyingSpot(
          activeSymbol.optionMeta,
          activeSymbol.id,
          displayPrice ?? activeSymbol.optionMeta.ltp,
          watchlistQuotes,
        );
        return (
          <MobileOptionStrikeSheet
            palette={P}
            provider={sheetProvider}
            underlying={activeSymbol.optionMeta.underlying}
            row={activeOptionChartRow}
            initialSide={activeSymbol.optionMeta.side}
            spotPrice={resolvedSpot > 0 ? resolvedSpot : activeSymbol.optionMeta.strike}
            lotSize={activeSymbol.optionMeta.lotSize}
            workerBaseUrl={cloudState.serverUrl || DEFAULT_CLOUD_SYNC_URL}
            isLiveMarket={isMarketOpen}
            isOnline={isOnline}
            hapticsEnabled={hapticsEnabled}
            isFavorite={favorites.includes(
              buildMobileOptionInstrumentId({
                provider: sheetProvider,
                underlying: activeSymbol.optionMeta.underlying,
                expiry: activeSymbol.optionMeta.expiry,
                strike: activeSymbol.optionMeta.strike,
                side: activeSymbol.optionMeta.side,
              }),
            )}
            isFavoriteForId={(id) => favorites.includes(id)}
            onClose={() => setChartDepthSheetOpen(false)}
            onOpenStrikeChart={(leg, lotSize) => {
              setChartDepthSheetOpen(false);
              handleOpenOptionStrikeChart({
                provider: sheetProvider,
                underlying: activeSymbol.optionMeta!.underlying,
                leg,
                lotSize,
                spotPrice: resolvedSpot > 0 ? resolvedSpot : activeSymbol.optionMeta!.strike,
              });
            }}
            onOpenUnderlyingChart={() => {
              setChartDepthSheetOpen(false);
              handleOpenOptionUnderlyingChart(sheetProvider, activeSymbol.optionMeta!.underlying);
            }}
            onPlacePaperOrder={({ leg, side, lots, lotSize }) =>
              handlePlaceOptionPaperOrder({
                provider: sheetProvider,
                underlying: activeSymbol.optionMeta!.underlying,
                leg,
                side,
                lots,
                lotSize,
                spotPrice: resolvedSpot > 0 ? resolvedSpot : activeSymbol.optionMeta!.strike,
              })
            }
            onCreateStrikeAlert={(strike) => {
              handleCreateOptionStrikeAlert({
                provider: sheetProvider,
                underlying: activeSymbol.optionMeta!.underlying,
                strike,
                spotPrice: resolvedSpot > 0 ? resolvedSpot : activeSymbol.optionMeta!.strike,
              });
            }}
            onToggleFavorite={handleToggleFavorite}
          />
        );
      })()}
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
