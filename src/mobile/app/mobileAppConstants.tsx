import React, {
  memo,
  useEffect,
  useRef,
  useState,
} from 'react';
import { ChevronsRight } from 'lucide-react';
import { CandlestickChartController } from '../../chart-engine/CandlestickChartController';
import { DEFAULT_CHART_SETTINGS, sanitizeChartSettings } from '../../chart-engine/chart-settings';
import type { ChartDrawingObject, DrawingToolTemplate } from '../../chart-engine/drawing-tools';
import {
  sanitizeDrawingTemplates,
  sanitizeIndicatorTemplates,
  sanitizeVolumeBubbleSettings,
} from '../../store/sanitizers';
import { formatMobileCandleCountdown, loadSavedMobileCustomTimeframes } from '../mobileTimeframeAlign';
import {
  AVPToolIcon,
  AVWAPToolIcon,
  BrushToolIcon,
  CrosshairToolIcon,
  CursorToolIcon,
  DateRangeToolIcon,
  FibBarsToolIcon,
  FRVPToolIcon,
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
} from '../../components/layout/DrawingToolIcons';
import {
  DEFAULT_VOLUME_BUBBLE_SETTINGS,
  type AlertSourceKind,
  type CanonicalCandle,
  type ChartSettings,
  type ChartType,
  type IndicatorConfig,
  type IndicatorTemplate,
  type IndicatorTypeId,
  type InstitutionalVolumeBubbleSettings,
  type PriceAlertItem,
  type Timeframe,
} from '../../types/market';
import { MOBILE_DEFAULT_SYMBOLS, type MobileSymbolEntry } from '../mobileMarketFeed';
import {
  DEFAULT_GLOBAL_USD_BALANCE,
  DEFAULT_NSE_INR_BALANCE,
  createDefaultPaperWallets,
  getPaperAccountCurrency,
  normalizePaperAccountId,
  normalizePaperWalletsRecord,
  type PaperAccountId,
  type PaperAccountWallet,
} from '../../services/trading/DualPaperAccounts';
import type { MobileDrawingToolId } from '../MobileDrawingOverlay';
import type { MobilePendingOrder } from '../MobileOrderLinesOverlay';
import { DEFAULT_MOBILE_VP_CONFIG, type MobileVolumeProfileConfig } from '../mobileVolumeProfileConfig';
import type { MobileClosedTrade, MobilePaperPosition, MobileThemeMode } from '../MobileScreens';
import { triggerMobileHaptic } from '../mobileNativeBridge';

export type BottomSheetTab = 'none' | 'draw' | 'indicators' | 'alerts' | 'objects';
export type RightDockTab = 'watchlist' | 'alerts' | 'objects';
export type WebTheme = MobileThemeMode;

export type WebPaperPosition = MobilePaperPosition;

export const MOBILE_TIMEFRAMES: readonly Timeframe[] = [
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

export const MOBILE_CATALOG_CACHE_KEY = 'insiderview_mobile_catalog_v5';
export const MOBILE_CATALOG_CACHE_TTL_MS = 30 * 60_000;

export const ChartTypeGlyph: React.FC<{ type: ChartType; size?: number; color?: string }> = ({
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

export const DEFAULT_MOBILE_FAVORITES: readonly string[] = [
  'BINANCE_SPOT:BTCUSDT',
  'BINANCE_SPOT:ETHUSDT',
  'BINANCE_SPOT:SOLUSDT',
  'EXNESS:FOREX:XAUUSD',
  'EXNESS:FOREX:EURUSD',
];

export const MOBILE_CHART_TYPES: ReadonlyArray<{ id: ChartType; label: string }> = [
  { id: 'candlestick', label: 'Candles' },
  { id: 'hollow-candles', label: 'Hollow Candles' },
  { id: 'heikin-ashi', label: 'Heikin-Ashi' },
  { id: 'renko', label: 'Renko' },
  { id: 'line', label: 'Line' },
];

export const MOBILE_INDICATOR_TEMPLATES: ReadonlyArray<{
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

export const MOBILE_VP_INDICATORS: ReadonlyArray<{
  id: string;
  name: string;
  subtitle: string;
  color: string;
  keywords: readonly string[];
  toggleKey?: keyof MobileVolumeProfileConfig;
  drawingTool?: MobileDrawingToolId;
}> = [
  { id: 'vrvp', name: 'Visible Range Volume Profile (VRVP)', subtitle: 'Synced to visible bars · POC + VAH/VAL', color: '#F59E0B', keywords: ['vrvp', 'volume profile', 'poc', 'vah', 'val'], toggleKey: 'vrvp' },
  { id: 'svp', name: 'Session Volume Profile (SVP)', subtitle: 'Per-day trading session profile · POC + VA', color: '#38BDF8', keywords: ['svp', 'session', 'volume profile', 'poc'], toggleKey: 'svp' },
  { id: 'pvp', name: 'Periodic Volume Profile (PVP)', subtitle: 'Weekly multi-session periodic profile · POC + VA', color: '#A855F7', keywords: ['pvp', 'periodic', 'volume profile', 'weekly'], toggleKey: 'pvp' },
  { id: 'vdp', name: 'Visible Range Delta Profile (VDP)', subtitle: 'Net Buy/Sell Delta histogram · Δ-POC', color: '#10B981', keywords: ['vdp', 'delta', 'delta profile', 'orderflow'], toggleKey: 'vdp' },
  { id: 'tpo', name: 'Market Profile (TPO Profile)', subtitle: 'Session TPO distribution · POC + 70% VA', color: '#14B8A6', keywords: ['tpo', 'market profile', 'profile'], toggleKey: 'tpo' },
  { id: 'footprint', name: 'Footprint (Bid × Ask Ladder)', subtitle: 'Auto-LOD Bid×Ask cells, POC & Bar Delta · 30d Archive', color: '#F97316', keywords: ['footprint', 'orderflow', 'bid', 'ask', 'cluster', 'ladder'], toggleKey: 'footprint' },
  { id: 'hvn_profile', name: 'HVN Profile (Orderflow Zones)', subtitle: 'Unmitigated High Volume Node bars · Vol | % split', color: '#3B82F6', keywords: ['atas', 'trio', 'orderflow', 'hvn', 'high volume node', 'zones', 'mitigated'], toggleKey: 'hvnProfile' },
  { id: 'imbalance_levels', name: 'Imbalance Levels (Stacked Rays)', subtitle: 'Untested Stacked Buy/Sell Imbalance rays (5x | 29)', color: '#EF4444', keywords: ['atas', 'trio', 'orderflow', 'imbalance', 'stacked', 'rays', 'untested'], toggleKey: 'imbalanceLevels' },
  { id: 'heavy_absorption', name: 'Heavy Absorption (Wick Circles)', subtitle: 'Glowing passive limit absorption circles on rejection wicks', color: '#10B981', keywords: ['atas', 'trio', 'orderflow', 'absorption', 'heavy', 'wick', 'circles', 'passive'], toggleKey: 'heavyAbsorption' },
  { id: 'frvp', name: 'Fixed Range Volume Profile (FRVP)', subtitle: 'Tap 2 points on chart to draw range profile', color: '#60A5FA', keywords: ['frvp', 'fixed range', 'volume profile'], drawingTool: 'frvp' },
  { id: 'avp', name: 'Anchored Volume Profile (AVP)', subtitle: 'Tap any bar to anchor profile forward', color: '#34D399', keywords: ['avp', 'anchored', 'volume profile'], drawingTool: 'avp' },
];

export const MOBILE_UNSUPPORTED_INDICATOR_IDS = new Set<string>([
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

export const DRAWING_RAIL_ITEMS: ReadonlyArray<{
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

export const LOCAL_MOBILE_STATE_KEY = 'insiderview_mobile_workspace_v1';
export const DESKTOP_BREAKPOINT_PX = 960;
export const INITIAL_CANDLE_LIMIT = 500;
export const BACKFILL_CHUNK_LIMIT = 500;
export const MAX_LOADED_CANDLES = 8_000;

export interface LocalMobileWorkspace {
  instrumentId: string;
  timeframe: Timeframe;
  customTimeframes?: Timeframe[];
  customTimeframesUpdatedAtMs?: number;
  chartType: ChartType;
  theme: WebTheme;
  drawings: ChartDrawingObject[];
  drawingTemplates?: DrawingToolTemplate[];
  indicators: IndicatorConfig[];
  indicatorTemplates?: IndicatorTemplate[];
  indicatorTemplatesUpdatedAtMs?: number;
  indicatorTemplateDeletedIds?: Record<string, number>;
  chartOverlaysUpdatedAtMs?: number;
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
  volumeBubbleSettings: InstitutionalVolumeBubbleSettings;
}

export function normalizeAlertSourceKind(rawKind: unknown): AlertSourceKind {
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

export function loadLocalMobileWorkspace(): LocalMobileWorkspace {
  const fallback: LocalMobileWorkspace = {
    instrumentId: MOBILE_DEFAULT_SYMBOLS[0].id,
    timeframe: '15m',
    customTimeframes: loadSavedMobileCustomTimeframes(),
    chartType: 'candlestick',
    theme: 'dark',
    drawings: [],
    drawingTemplates: [],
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
    volumeBubbleSettings: { ...DEFAULT_VOLUME_BUBBLE_SETTINGS },
    indicatorTemplates: [],
    indicatorTemplatesUpdatedAtMs: 0,
    indicatorTemplateDeletedIds: {},
    chartOverlaysUpdatedAtMs: 0,
  };
  try {
    const raw = localStorage.getItem(LOCAL_MOBILE_STATE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<LocalMobileWorkspace>;
    const savedVp = parsed.vpConfig;
    const vpConfig: MobileVolumeProfileConfig = {
      vrvp: savedVp ? Boolean(savedVp.vrvp) : Boolean(parsed.showMobileVolumeProfile),
      svp: Boolean(savedVp?.svp),
      pvp: Boolean(savedVp?.pvp),
      vdp: Boolean(savedVp?.vdp),
      developingLevels: false,
      tpo: Boolean(savedVp?.tpo),
      footprint: Boolean(savedVp?.footprint),
      hvnProfile: Boolean(savedVp?.hvnProfile),
      imbalanceLevels: Boolean(savedVp?.imbalanceLevels),
      heavyAbsorption: Boolean(savedVp?.heavyAbsorption),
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
      customTimeframesUpdatedAtMs:
        typeof parsed.customTimeframesUpdatedAtMs === 'number' &&
        Number.isFinite(parsed.customTimeframesUpdatedAtMs)
          ? parsed.customTimeframesUpdatedAtMs
          : 0,
      chartType: parsed.chartType || fallback.chartType,
      theme:
        parsed.theme === 'light' || parsed.theme === 'midnight' || parsed.theme === 'nebula'
          ? parsed.theme
          : 'dark',
      drawings: Array.isArray(parsed.drawings) ? parsed.drawings : [],
      drawingTemplates: sanitizeDrawingTemplates(parsed.drawingTemplates),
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
      volumeBubbleSettings: sanitizeVolumeBubbleSettings(parsed.volumeBubbleSettings),
      indicatorTemplates: sanitizeIndicatorTemplates(parsed.indicatorTemplates),
      indicatorTemplatesUpdatedAtMs:
        typeof parsed.indicatorTemplatesUpdatedAtMs === 'number' &&
        Number.isFinite(parsed.indicatorTemplatesUpdatedAtMs)
          ? parsed.indicatorTemplatesUpdatedAtMs
          : 0,
      indicatorTemplateDeletedIds:
        parsed.indicatorTemplateDeletedIds && typeof parsed.indicatorTemplateDeletedIds === 'object'
          ? (parsed.indicatorTemplateDeletedIds as Record<string, number>)
          : {},
      chartOverlaysUpdatedAtMs:
        typeof parsed.chartOverlaysUpdatedAtMs === 'number' &&
        Number.isFinite(parsed.chartOverlaysUpdatedAtMs)
          ? parsed.chartOverlaysUpdatedAtMs
          : 0,
    };
  } catch {
    return fallback;
  }
}

export function formatHistoryDate(ms: number): string {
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

export function formatIstClock(now: Date): string {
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

export const DesktopIstClock: React.FC<{ color: string }> = memo(({ color }) => {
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

export const MobileCandleCountdownBadge: React.FC<{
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
  scaleTextSize?: number;
  priceScalePosition?: string;
}> = memo(
  ({
    controller,
    timeframe,
    symbol,
    latestBar,
    liveQuotePrice,
    chartType,
    isOnline,
    chartHostRef,
    green,
    red,
    scaleTextSize = 11,
    priceScalePosition = 'right',
  }) => {
    const [nowMs, setNowMs] = useState<number>(() => Date.now());
    const badgeRef = useRef<HTMLDivElement | null>(null);
    const latestCloseRef = useRef<number | null>(liveQuotePrice ?? latestBar?.close ?? null);
    latestCloseRef.current = liveQuotePrice ?? latestBar?.close ?? null;
    const scaleTextSizeRef = useRef<number>(scaleTextSize);
    scaleTextSizeRef.current = scaleTextSize;
    const priceScalePositionRef = useRef<string>(priceScalePosition);
    priceScalePositionRef.current = priceScalePosition;

    useEffect(() => {
      if (!isOnline) return;
      const syncNow = () => {
        if (typeof document === 'undefined' || !document.hidden) {
          setNowMs(Date.now());
        }
      };
      syncNow();
      const id = window.setInterval(syncNow, 1_000);
      const onVisibility = () => {
        if (!document.hidden) setNowMs(Date.now());
      };
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', onVisibility);
      }
      return () => {
        window.clearInterval(id);
        if (typeof document !== 'undefined') {
          document.removeEventListener('visibilitychange', onVisibility);
        }
      };
    }, [isOnline, timeframe, symbol.id]);

    // Zero-lag same-frame DOM positioning identical to Desktop CandleCloseCountdownBadge:
    // locks flush under the canvas price pill at the screen corner during zoom, pan & scaling.
    useEffect(() => {
      if (!controller) return;
      const syncDom = () => {
        const el = badgeRef.current;
        const closePx = latestCloseRef.current;
        if (!el || closePx === null || !Number.isFinite(closePx)) return;
        const bounds = controller.getPlotAreaBounds();
        const py = controller.priceToCoordinate(closePx);
        const hostW = chartHostRef.current?.clientWidth || bounds.left + bounds.width + 54;
        const hostH = chartHostRef.current?.clientHeight || bounds.height || 320;
        const plotH = bounds.height || hostH;
        if (py === null || !Number.isFinite(py) || py < 0 || py > plotH + 8) {
          el.style.visibility = 'hidden';
          return;
        }
        const pillH = Math.max(18, scaleTextSizeRef.current + 7);
        const halfPill = pillH * 0.5;
        const clampedCenterY = Math.max(halfPill, Math.min(plotH - halfPill, py));
        const nextTop = Math.min(
          Math.max(4, bounds.top + plotH - 19),
          Math.max(4, Math.round(bounds.top + clampedCenterY + halfPill)),
        );
        el.style.visibility = 'visible';
        el.style.top = `${nextTop}px`;
        if (priceScalePositionRef.current === 'left') {
          const leftAxisW = Math.max(48, bounds.left || 54);
          el.style.minWidth = `${Math.max(46, leftAxisW - 1)}px`;
        } else {
          const rightAxisX = bounds.left + bounds.width;
          const rightAxisW = Math.max(48, hostW - rightAxisX);
          el.style.minWidth = `${Math.max(46, rightAxisW - 1)}px`;
        }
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

    if (!isOnline || !latestBar || chartType === 'renko' || priceScalePosition === 'none') return null;
    const countdownText = formatMobileCandleCountdown(timeframe, latestBar.openTimeMs, symbol, nowMs);
    if (!countdownText) return null;
    const bounds = controller?.getPlotAreaBounds() ?? { left: 0, top: 0, width: 300, height: 320 };
    const liveClosePx = liveQuotePrice ?? latestBar.close;
    const priceY = controller ? controller.priceToCoordinate(liveClosePx) : null;
    const hostW = chartHostRef.current?.clientWidth || bounds.left + bounds.width + 54;
    const hostH = chartHostRef.current?.clientHeight || bounds.height || 320;
    const plotH = bounds.height || hostH;
    if (priceY === null || !Number.isFinite(priceY)) {
      return null;
    }
    const isInitiallyVisible = priceY >= 0 && priceY <= plotH + 8;
    const isLeftOnly = priceScalePosition === 'left';
    const rightAxisX = bounds.left + bounds.width;
    const rightAxisW = Math.max(48, hostW - rightAxisX);
    const leftAxisW = Math.max(48, bounds.left || 54);
    const pillH = Math.max(18, scaleTextSize + 7);
    const halfPill = pillH * 0.5;
    const clampedCenterY = Math.max(halfPill, Math.min(plotH - halfPill, priceY));
    const topPx = Math.min(
      Math.max(4, bounds.top + plotH - 19),
      Math.max(4, Math.round(bounds.top + clampedCenterY + halfPill)),
    );
    const badgeBg = liveClosePx >= latestBar.open ? green : red;
    return (
      <div
        ref={badgeRef}
        data-testid="mobile-candle-countdown"
        title={`Candle closes in ${countdownText} (${timeframe})`}
        style={{
          position: 'absolute',
          top: `${topPx}px`,
          visibility: isInitiallyVisible ? 'visible' : 'hidden',
          ...(isLeftOnly ? { left: '0px' } : { right: '0px' }),
          minWidth: `${Math.max(46, (isLeftOnly ? leftAxisW : rightAxisW) - 1)}px`,
          width: 'max-content',
          boxSizing: 'border-box',
          zIndex: 14,
          pointerEvents: 'none',
          backgroundColor: badgeBg,
          color: '#FFFFFF',
          fontSize: `${Math.max(10.5, Math.min(12, scaleTextSize))}px`,
          fontWeight: 700,
          lineHeight: '18px',
          minHeight: '18px',
          padding: '0 3px',
          borderRadius: isLeftOnly ? '0 0 3px 0' : '0 0 0 3px',
          borderTop: '1px solid rgba(255, 255, 255, 0.24)',
          textAlign: isLeftOnly ? 'left' : 'right',
          whiteSpace: 'nowrap',
          fontVariantNumeric: 'tabular-nums',
          letterSpacing: '0.01em',
          boxShadow: '0 2px 6px rgba(0, 0, 0, 0.28)',
        }}
      >
        {countdownText}
      </div>
    );
  },
);

export const MobileScrollToLatestButton: React.FC<{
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

