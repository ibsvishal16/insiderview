import { create } from 'zustand';
import { getCategoryTabsForExchange } from '../utils/instrument-discovery';
import { alertAudioManager } from '../utils/alert-audio';
import type {
  AppThemeId,
  AuthSessionResponse,
  BackendConnectionState,
  BackendStatus,
  CandleCoverageMetadata,
  CanonicalCandle,
  CategoryFilter,
  ChartSettings,
  ChartSettingsTemplate,
  ChartTabItem,
  ChartType,
  ChartVisiblePriceRange,
  CrosshairLegendData,
  DataGap,
  ExchangeFilter,
  FootprintDisplaySettings,
  IndicatorConfig,
  IndicatorTypeId,
  Instrument,
  InstrumentTickerSnapshot,
  PriceAlertItem,
  RightDockTab,
  PaperAccount,
  PaperOrder,
  PaperOrderSide,
  PaperOrderType,
  PaperPosition,
  PaperTradeRecord,
  StreamConnectionState,
  Timeframe,
  UserProfile,
  UserWatchlistCollection,
  UserWorkspacePreferences,
  VolumeProfileSettings,
  WatchlistViewPrefs,
  WorkspaceLayoutSettings,
  MultiChartLayoutMode,
} from '../types/market';
import {
  DEFAULT_VOLUME_PROFILE_SETTINGS,
  DEFAULT_FRVP_SETTINGS,
  DEFAULT_SVP_SETTINGS,
  DEFAULT_PVP_SETTINGS,
  DEFAULT_AVP_SETTINGS,
  DEFAULT_ADP_SETTINGS,
  DEFAULT_FRDP_SETTINGS,
  DeltaProfileSettings,
} from '../types/market';
import {
  snapshotsNearlyEqual,
  type PriceCoordinateSnapshot,
} from '../chart-engine/price-coordinate-contract';
import {
  cloneDefaultFibLevels,
  getDefaultDrawingStyleForTool,
  sanitizeDrawingVisibility,
  type ChartDrawingObject,
  type ChartPoint,
  type DrawingFontFamily,
  type DrawingLineStyle,
  type DrawingStyleSettings,
  type DrawingTextAlignH,
  type DrawingTextAlignV,
  type DrawingToolTemplate,
  type DrawingToolType,
  type FibLevelConfig,
} from '../chart-engine/drawing-tools';
import {
  getIndicatorMeta,
} from '../chart-engine/indicators';
import {
  DEFAULT_CHART_SETTINGS,
  sanitizeChartSettings,
} from '../chart-engine/chart-settings';
import {
  DEFAULT_FOOTPRINT_SETTINGS,
  sanitizeFootprintSettings,
} from '../chart-engine/footprint';
import {
  isValidCanonicalTimeframe,
  parseTimeframeInput,
  sortTimeframesAscending,
} from '../utils/timeframe';

export { DEFAULT_CHART_SETTINGS };

export const WATCHLIST_MIN_WIDTH = 220;
export const WATCHLIST_MAX_WIDTH = 520;
export const WATCHLIST_DEFAULT_WIDTH = 310;
export const WATCHLIST_COLLAPSED_WIDTH = 48;

export const LEFT_PANEL_MIN_WIDTH = 185;
export const LEFT_PANEL_MAX_WIDTH = 360;
export const LEFT_PANEL_DEFAULT_WIDTH = 236;

export const DEFAULT_WORKSPACE_LAYOUT: WorkspaceLayoutSettings = {
  watchlistWidth: WATCHLIST_DEFAULT_WIDTH,
  watchlistCollapsed: false,
  leftPanelWidth: LEFT_PANEL_DEFAULT_WIDTH,
  leftPanelCollapsed: false,
  multiChartLayout: '1x',
};

function loadInitialChartTabs(): { chartTabs: ChartTabItem[]; activeTabId: string } {
  try {
    const raw =
      typeof window !== 'undefined'
        ? window.localStorage?.getItem('insiderview_chart_tabs')
        : null;
    if (raw) {
      const parsed = JSON.parse(raw) as { tabs?: ChartTabItem[]; activeTabId?: string };
      if (Array.isArray(parsed.tabs) && parsed.tabs.length > 0) {
        const tabs = parsed.tabs.filter(
          (t) => t && typeof t === 'object' && typeof t.id === 'string' && typeof t.symbol === 'string',
        );
        if (tabs.length > 0) {
          const activeTabId =
            parsed.activeTabId && tabs.some((t) => t.id === parsed.activeTabId)
              ? parsed.activeTabId
              : tabs[0].id;
          return { chartTabs: tabs, activeTabId };
        }
      }
    }
  } catch {}

  const defaultTab: ChartTabItem = {
    id: 'tab-1',
    title: 'BTCUSDT · 1h',
    instrumentId: 'COINDCX:SPOT:BTCUSDT',
    symbol: 'BTCUSDT',
    timeframe: '1h',
    chartType: 'candlestick',
  };
  return { chartTabs: [defaultTab], activeTabId: defaultTab.id };
}

function persistChartTabs(tabs: ChartTabItem[], activeTabId: string) {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage?.setItem(
        'insiderview_chart_tabs',
        JSON.stringify({ tabs, activeTabId }),
      );
    }
  } catch {}
}

function loadInitialPriceAlerts(): PriceAlertItem[] {
  try {
    const raw =
      typeof window !== 'undefined'
        ? window.localStorage?.getItem('insiderview_price_alerts')
        : null;
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item) =>
        item &&
        typeof item === 'object' &&
        typeof item.id === 'string' &&
        typeof item.targetPrice === 'number' &&
        Number.isFinite(item.targetPrice),
    );
  } catch {
    return [];
  }
}

function persistPriceAlerts(alerts: PriceAlertItem[]) {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage?.setItem('insiderview_price_alerts', JSON.stringify(alerts));
    }
  } catch {}
}

function loadInitialFavoriteIndicators(): string[] {
  try {
    const raw =
      typeof window !== 'undefined'
        ? window.localStorage?.getItem('insiderview_fav_indicators')
        : null;
    if (!raw) return ['visible_range_vp', 'sma', 'ema', 'rsi'];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return ['visible_range_vp', 'sma', 'ema', 'rsi'];
    return parsed.filter((item) => typeof item === 'string');
  } catch {
    return ['visible_range_vp', 'sma', 'ema', 'rsi'];
  }
}

function persistFavoriteIndicators(favs: string[]) {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage?.setItem('insiderview_fav_indicators', JSON.stringify(favs));
    }
  } catch {}
}

export const DEFAULT_PAPER_ACCOUNT: PaperAccount = {
  initialBalance: 100000,
  balance: 100000,
  equity: 100000,
  currency: 'USD',
};

function loadInitialPaperTrading(): {
  account: PaperAccount;
  positions: PaperPosition[];
  orders: PaperOrder[];
  history: PaperTradeRecord[];
} {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem('insiderview_paper_trading');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          return {
            account: parsed.account ?? DEFAULT_PAPER_ACCOUNT,
            positions: Array.isArray(parsed.positions) ? parsed.positions : [],
            orders: Array.isArray(parsed.orders) ? parsed.orders : [],
            history: Array.isArray(parsed.history) ? parsed.history : [],
          };
        }
      }
    }
  } catch {}
  return {
    account: DEFAULT_PAPER_ACCOUNT,
    positions: [],
    orders: [],
    history: [],
  };
}

function persistPaperTrading(
  account: PaperAccount,
  positions: PaperPosition[],
  orders: PaperOrder[],
  history: PaperTradeRecord[],
) {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(
        'insiderview_paper_trading',
        JSON.stringify({ account, positions, orders, history }),
      );
    }
  } catch {}
}

export const DEFAULT_WATCHLISTS: UserWatchlistCollection[] = [
  {
    id: 'default',
    name: 'Default Watchlist',
    symbols: [],
  },
];

export const DEFAULT_WATCHLIST_VIEW_PREFS: WatchlistViewPrefs = {
  tableView: true,
  showLast: true,
  showChange: false,
  showChangePct: true,
  showVolume: true,
  showLogo: true,
  symbolDisplay: 'ticker',
};

export const DEFAULT_INDICATORS: IndicatorConfig[] = [
  { id: 'ema20', typeId: 'ema', name: 'EMA (20)', enabled: false, params: { period: 20 }, color: '#2962ff' },
  { id: 'rsi14', typeId: 'rsi', name: 'RSI (14)', enabled: false, params: { period: 14 }, color: '#ab47bc' },
];

export const DEFAULT_USER_WORKSPACE_PREFERENCES: UserWorkspacePreferences = {
  theme: 'dark',
  watchlists: DEFAULT_WATCHLISTS,
  activeWatchlistId: 'default',
  watchlistViewPrefs: { ...DEFAULT_WATCHLIST_VIEW_PREFS },
  selectedExchange: 'ALL',
  categoryFilter: 'ALL',
  selectedInstrumentId: 'COINDCX:SPOT:BTCUSDT',
  selectedSymbol: 'BTCUSDT',
  rightDockTab: 'watchlist',
  activeChartType: 'candlestick',
  favoriteChartTypes: ['candlestick', 'line', 'heikin-ashi', 'renko'],
  activeTimeframe: '1h',
  favoriteTimeframes: ['1m', '15m', '1h', '4h', '1D'],
  customTimeframes: [],
  favoriteDrawingTools: [
    'rectangle',
    'frvp',
    'shortPosition',
    'longPosition',
    'brush',
    'path',
    'text',
    'hline',
    'trendline',
    'vline',
    'crosshair',
  ],
  activeDrawingTool: 'crosshair',
  magnetEnabled: false,
  drawingsLocked: false,
  drawingsHidden: false,
  indicators: DEFAULT_INDICATORS,
  footprintSettings: { ...DEFAULT_FOOTPRINT_SETTINGS },
  volumeProfileSettings: { ...DEFAULT_VOLUME_PROFILE_SETTINGS },
  frvpSettings: { ...DEFAULT_FRVP_SETTINGS },
  svpSettings: { ...DEFAULT_SVP_SETTINGS },
  pvpSettings: { ...DEFAULT_PVP_SETTINGS },
  avpSettings: { ...DEFAULT_AVP_SETTINGS },
  adpSettings: { ...DEFAULT_ADP_SETTINGS },
  frdpSettings: { ...DEFAULT_FRDP_SETTINGS },
  chartVisibleLogicalRange: null,
  savedLogicalRanges: {},
};

const ALLOWED_CHART_TYPES_SET = new Set<ChartType>([
  'candlestick',
  'volume-candles',
  'line',
  'area',
  'bar',
  'baseline',
  'hollow-candles',
  'heikin-ashi',
  'renko',
  'footprint',
  'footprint-inner',
]);

const VALID_RIGHT_DOCK_TABS = new Set<RightDockTab>([
  'watchlist',
  'alerts',
  'indicators',
  'orderbook',
  'timesales',
  'papertrading',
  'profile',
]);

function inferIndicatorTypeId(rawId: unknown, rawTypeId: unknown): IndicatorTypeId {
  const validTypes: IndicatorTypeId[] = [
    'sma',
    'ema',
    'wma',
    'hma',
    'bb',
    'vwap',
    'rsi',
    'macd',
    'atr',
    'supertrend',
    'stoch',
    'adx',
    'ichimoku',
    'obv',
    'pivot',
    'volume',
    'cvd',
  ];
  if (typeof rawTypeId === 'string' && validTypes.includes(rawTypeId as IndicatorTypeId)) {
    return rawTypeId as IndicatorTypeId;
  }
  const s = typeof rawId === 'string' ? rawId.toLowerCase() : '';
  if (s.startsWith('sma')) return 'sma';
  if (s.startsWith('wma')) return 'wma';
  if (s.startsWith('hma')) return 'hma';
  if (s.startsWith('bb') || s.includes('bollinger')) return 'bb';
  if (s.startsWith('vwap')) return 'vwap';
  if (s.startsWith('rsi')) return 'rsi';
  if (s.startsWith('macd')) return 'macd';
  if (s.startsWith('atr')) return 'atr';
  if (s.startsWith('supertrend')) return 'supertrend';
  if (s.startsWith('stoch')) return 'stoch';
  if (s.startsWith('adx')) return 'adx';
  if (s.startsWith('ichimoku')) return 'ichimoku';
  if (s.startsWith('obv')) return 'obv';
  if (s.startsWith('pivot')) return 'pivot';
  if (s.startsWith('volume')) return 'volume';
  if (s.startsWith('cvd')) return 'cvd';
  return 'ema';
}

export function sanitizeWatchlistViewPrefs(
  raw: unknown,
  fallback: WatchlistViewPrefs = DEFAULT_WATCHLIST_VIEW_PREFS,
): WatchlistViewPrefs {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...fallback };
  }
  const r = raw as Record<string, unknown>;
  const rawColWidths = r.columnWidths && typeof r.columnWidths === 'object' && !Array.isArray(r.columnWidths)
    ? (r.columnWidths as Record<string, unknown>)
    : undefined;
  const columnWidths = rawColWidths
    ? {
        last: typeof rawColWidths.last === 'number' && Number.isFinite(rawColWidths.last) ? Math.max(30, Math.min(200, rawColWidths.last)) : fallback.columnWidths?.last,
        change: typeof rawColWidths.change === 'number' && Number.isFinite(rawColWidths.change) ? Math.max(30, Math.min(200, rawColWidths.change)) : fallback.columnWidths?.change,
        changePct: typeof rawColWidths.changePct === 'number' && Number.isFinite(rawColWidths.changePct) ? Math.max(30, Math.min(200, rawColWidths.changePct)) : fallback.columnWidths?.changePct,
        volume: typeof rawColWidths.volume === 'number' && Number.isFinite(rawColWidths.volume) ? Math.max(30, Math.min(200, rawColWidths.volume)) : fallback.columnWidths?.volume,
      }
    : fallback.columnWidths;

  return {
    tableView: typeof r.tableView === 'boolean' ? r.tableView : fallback.tableView,
    showLast: typeof r.showLast === 'boolean' ? r.showLast : fallback.showLast,
    showChange: typeof r.showChange === 'boolean' ? r.showChange : fallback.showChange,
    showChangePct: typeof r.showChangePct === 'boolean' ? r.showChangePct : fallback.showChangePct,
    showVolume: typeof r.showVolume === 'boolean' ? r.showVolume : fallback.showVolume,
    showLogo: typeof r.showLogo === 'boolean' ? r.showLogo : fallback.showLogo,
    symbolDisplay: r.symbolDisplay === 'description' ? 'description' : fallback.symbolDisplay === 'description' ? 'ticker' : fallback.symbolDisplay,
    columnWidths,
  };
}

const ALLOWED_DRAWING_TOOLS = new Set<ChartDrawingObject['tool']>([
  'trendline',
  'hline',
  'vline',
  'ray',
  'hray',
  'brush',
  'text',
  'measure',
  'dateRange',
  'rectangle',
  'path',
  'longPosition',
  'shortPosition',
  'fibRetracement',
  'frvp',
  'avp',
  'adp',
  'frdp',
]);

const ALLOWED_LINE_STYLES = new Set<DrawingLineStyle>(['solid', 'dashed', 'dotted']);
const ALLOWED_FONT_FAMILIES = new Set<DrawingFontFamily>([
  'Segoe UI',
  'Bahnschrift',
  'Trebuchet MS',
  'Cascadia Mono',
  'Georgia',
  'Inter',
  'monospace',
  'serif',
]);
const ALLOWED_ALIGN_V = new Set<DrawingTextAlignV>(['top', 'middle', 'bottom']);
const ALLOWED_ALIGN_H = new Set<DrawingTextAlignH>(['left', 'center', 'right']);

export function sanitizeDrawingStyleSettings(
  raw: unknown,
  tool: DrawingToolType,
): DrawingStyleSettings {
  const defaults = getDefaultDrawingStyleForTool(tool);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...defaults };
  }
  const item = raw as Record<string, unknown>;
  const hexOk = (v: unknown): v is string =>
    typeof v === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(v);
  const clampNum = (v: unknown, min: number, max: number, fb: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : fb;

  const lineWidthRaw = clampNum(item.lineWidth, 1, 4, defaults.lineWidth);
  const lineWidth = (Math.round(lineWidthRaw) as 1 | 2 | 3 | 4);

  return {
    color: hexOk(item.color) ? item.color : defaults.color,
    opacity: Number(clampNum(item.opacity, 0.1, 1.0, defaults.opacity).toFixed(2)),
    lineWidth,
    lineStyle: ALLOWED_LINE_STYLES.has(item.lineStyle as DrawingLineStyle)
      ? (item.lineStyle as DrawingLineStyle)
      : defaults.lineStyle,
    fillColor: hexOk(item.fillColor) ? item.fillColor : defaults.fillColor,
    fillOpacity: Number(clampNum(item.fillOpacity, 0.05, 1.0, defaults.fillOpacity).toFixed(2)),
    showFill: typeof item.showFill === 'boolean' ? item.showFill : defaults.showFill,
    textBgColor: hexOk(item.textBgColor) ? item.textBgColor : defaults.textBgColor,
    textBgOpacity: Number(clampNum(item.textBgOpacity, 0.05, 1.0, defaults.textBgOpacity).toFixed(2)),
    showTextBg: typeof item.showTextBg === 'boolean' ? item.showTextBg : defaults.showTextBg,
    extendLeft: typeof item.extendLeft === 'boolean' ? item.extendLeft : defaults.extendLeft,
    extendRight: typeof item.extendRight === 'boolean' ? item.extendRight : defaults.extendRight,
    extendAll: typeof item.extendAll === 'boolean' ? item.extendAll : defaults.extendAll,
    extendTop: typeof item.extendTop === 'boolean' ? item.extendTop : defaults.extendTop,
    extendBottom:
      typeof item.extendBottom === 'boolean' ? item.extendBottom : defaults.extendBottom,
    showMiddleLine:
      typeof item.showMiddleLine === 'boolean' ? item.showMiddleLine : defaults.showMiddleLine,
    arrowStart: typeof item.arrowStart === 'boolean' ? item.arrowStart : defaults.arrowStart,
    arrowEnd: typeof item.arrowEnd === 'boolean' ? item.arrowEnd : defaults.arrowEnd,
    showPriceLabel:
      typeof item.showPriceLabel === 'boolean' ? item.showPriceLabel : defaults.showPriceLabel,
    showStats: typeof item.showStats === 'boolean' ? item.showStats : defaults.showStats,
    accountSize: clampNum(item.accountSize, 1, 1_000_000_000, defaults.accountSize),
    riskValue: clampNum(item.riskValue, 0, 1, defaults.riskValue),
    feesPct: clampNum(item.feesPct, 0, 25, defaults.feesPct),
    compress: typeof item.compress === 'boolean' ? item.compress : defaults.compress,
    targetFillColor: hexOk(item.targetFillColor) ? item.targetFillColor : defaults.targetFillColor,
    targetFillOpacity: Number(
      clampNum(item.targetFillOpacity, 0.05, 1.0, defaults.targetFillOpacity).toFixed(2),
    ),
    stopFillColor: hexOk(item.stopFillColor) ? item.stopFillColor : defaults.stopFillColor,
    stopFillOpacity: Number(
      clampNum(item.stopFillOpacity, 0.05, 1.0, defaults.stopFillOpacity).toFixed(2),
    ),
    ...(Array.isArray(item.fibLevels)
      ? {
          fibLevels: item.fibLevels
            .slice(0, 32)
            .filter((lvl): lvl is Record<string, unknown> => Boolean(lvl && typeof lvl === 'object'))
            .map((lvl, idx): FibLevelConfig => ({
              id: typeof lvl.id === 'string' && lvl.id.trim() ? lvl.id.trim().slice(0, 32) : `fib-${idx}`,
              ratio:
                typeof lvl.ratio === 'number' && Number.isFinite(lvl.ratio)
                  ? Math.max(-20, Math.min(20, Number(lvl.ratio)))
                  : 0,
              color: hexOk(lvl.color) ? lvl.color : '#2962FF',
              lineWidth: ([1, 2, 3, 4].includes(Number(lvl.lineWidth))
                ? (Number(lvl.lineWidth) as 1 | 2 | 3 | 4)
                : 1),
              lineStyle: ALLOWED_LINE_STYLES.has(lvl.lineStyle as DrawingLineStyle)
                ? (lvl.lineStyle as DrawingLineStyle)
                : 'solid',
              enabled: typeof lvl.enabled === 'boolean' ? lvl.enabled : true,
            })),
        }
      : tool === 'fibRetracement'
        ? { fibLevels: cloneDefaultFibLevels() }
        : {}),
    fibShowLevels: typeof item.fibShowLevels === 'boolean' ? item.fibShowLevels : defaults.fibShowLevels,
    fibShowPrice: typeof item.fibShowPrice === 'boolean' ? item.fibShowPrice : defaults.fibShowPrice,
    fibShowPercent: typeof item.fibShowPercent === 'boolean' ? item.fibShowPercent : defaults.fibShowPercent,
    fibTextPosition: ALLOWED_ALIGN_H.has(item.fibTextPosition as DrawingTextAlignH)
      ? (item.fibTextPosition as DrawingTextAlignH)
      : defaults.fibTextPosition,
    fibReverse: typeof item.fibReverse === 'boolean' ? item.fibReverse : defaults.fibReverse,
    fibUnicolor: typeof item.fibUnicolor === 'boolean' ? item.fibUnicolor : defaults.fibUnicolor,
    fibUnicolorColor: hexOk(item.fibUnicolorColor) ? item.fibUnicolorColor : defaults.fibUnicolorColor,
    ...(typeof item.text === 'string' ? { text: item.text.slice(0, 300) } : {}),
    showText: typeof item.showText === 'boolean' ? item.showText : defaults.showText,
    showInterval: typeof item.showInterval === 'boolean' ? item.showInterval : defaults.showInterval,
    textColor: hexOk(item.textColor) ? item.textColor : defaults.textColor,
    fontSize: Math.round(clampNum(item.fontSize, 9, 28, defaults.fontSize)),
    fontFamily: ALLOWED_FONT_FAMILIES.has(item.fontFamily as DrawingFontFamily)
      ? (item.fontFamily as DrawingFontFamily)
      : defaults.fontFamily,
    fontBold: typeof item.fontBold === 'boolean' ? item.fontBold : defaults.fontBold,
    fontItalic: typeof item.fontItalic === 'boolean' ? item.fontItalic : defaults.fontItalic,
    fontUnderline:
      typeof item.fontUnderline === 'boolean' ? item.fontUnderline : defaults.fontUnderline,
    textAlignV: ALLOWED_ALIGN_V.has(item.textAlignV as DrawingTextAlignV)
      ? (item.textAlignV as DrawingTextAlignV)
      : defaults.textAlignV,
    textAlignH: ALLOWED_ALIGN_H.has(item.textAlignH as DrawingTextAlignH)
      ? (item.textAlignH as DrawingTextAlignH)
      : defaults.textAlignH,
    locked: typeof item.locked === 'boolean' ? item.locked : defaults.locked,
    visible: typeof item.visible === 'boolean' ? item.visible : defaults.visible,
    ...(item.visibility ? { visibility: sanitizeDrawingVisibility(item.visibility) } : {}),
  };
}

export function sanitizeDrawingToolDefaults(
  raw: unknown,
): Partial<Record<DrawingToolType, Partial<DrawingStyleSettings>>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const obj = raw as Record<string, unknown>;
  const out: Partial<Record<DrawingToolType, Partial<DrawingStyleSettings>>> = {};
  for (const tool of ALLOWED_DRAWING_TOOLS) {
    if (obj[tool] && typeof obj[tool] === 'object') {
      out[tool] = sanitizeDrawingStyleSettings(obj[tool], tool);
    }
  }
  return out;
}

export function sanitizeDrawingTemplates(raw: unknown): DrawingToolTemplate[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: DrawingToolTemplate[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const tool = obj.tool as DrawingToolType;
    const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim().slice(0, 64) : '';
    const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim().slice(0, 48) : '';
    if (!id || !name || !ALLOWED_DRAWING_TOOLS.has(tool)) continue;
    out.push({
      id,
      tool,
      name,
      settings: sanitizeDrawingStyleSettings(obj.settings, tool),
      updatedAtMs:
        typeof obj.updatedAtMs === 'number' && Number.isFinite(obj.updatedAtMs)
          ? obj.updatedAtMs
          : Date.now(),
    });
    if (out.length >= 60) break;
  }
  return out;
}

export function sanitizeUserDrawings(raw: unknown): ChartDrawingObject[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: ChartDrawingObject[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const item = entry as Record<string, unknown>;
    const tool = item.tool as ChartDrawingObject['tool'];
    if (
      typeof item.id !== 'string' ||
      !item.id.trim() ||
      typeof item.instrumentId !== 'string' ||
      !item.instrumentId.trim() ||
      !ALLOWED_DRAWING_TOOLS.has(tool) ||
      !Array.isArray(item.points)
    ) {
      continue;
    }
    const points: ChartPoint[] = [];
    for (const p of item.points.slice(0, 1000)) {
      if (!p || typeof p !== 'object') continue;
      const pt = p as Record<string, unknown>;
      if (
        typeof pt.timeSec === 'number' &&
        Number.isFinite(pt.timeSec) &&
        typeof pt.price === 'number' &&
        Number.isFinite(pt.price)
      ) {
        // Normalize legacy millisecond values into canonical UTC seconds cleanly
        const normalizedSec =
          pt.timeSec > 1e11 ? Math.round(pt.timeSec / 1000) : pt.timeSec;
        if (normalizedSec > 0) {
          points.push({ timeSec: normalizedSec, price: pt.price });
        }
      }
    }
    if (points.length === 0) continue;
    const styled = sanitizeDrawingStyleSettings(item, tool);
    out.push({
      ...styled,
      id: item.id.trim().slice(0, 80),
      instrumentId: item.instrumentId.trim().toUpperCase(),
      tool,
      points,
      createdAtMs:
        typeof item.createdAtMs === 'number' && Number.isFinite(item.createdAtMs)
          ? item.createdAtMs
          : Date.now(),
    });
    if (out.length >= 500) break;
  }
  return out;
}

export function sanitizeChartTemplates(raw: unknown): ChartSettingsTemplate[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: ChartSettingsTemplate[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim().slice(0, 64) : '';
    const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim().slice(0, 48) : '';
    if (!id || !name || !obj.settings || typeof obj.settings !== 'object') continue;
    out.push({
      id,
      name,
      settings: sanitizeChartSettings(
        obj.settings as Partial<Record<keyof ChartSettings, unknown>>,
        DEFAULT_CHART_SETTINGS,
      ),
      createdAt:
        typeof obj.createdAt === 'string' && obj.createdAt ? obj.createdAt : new Date().toISOString(),
      updatedAt:
        typeof obj.updatedAt === 'string' && obj.updatedAt ? obj.updatedAt : new Date().toISOString(),
    });
    if (out.length >= 25) break;
  }
  return out;
}

export function sanitizeUserWorkspacePreferences(
  raw: Record<string, unknown> | null | undefined,
): UserWorkspacePreferences {
  const d = DEFAULT_USER_WORKSPACE_PREFERENCES;
  if (!raw || typeof raw !== 'object') {
    return {
      ...d,
      watchlists: d.watchlists.map((w) => ({ ...w, symbols: [...w.symbols] })),
      watchlistViewPrefs: { ...DEFAULT_WATCHLIST_VIEW_PREFS },
      indicators: d.indicators.map((ind) => ({ ...ind, params: { ...ind.params } })),
    };
  }

  const theme: AppThemeId =
    raw.theme === 'light'
      ? 'light'
      : raw.theme === 'midnight'
        ? 'midnight'
        : 'dark';
  const selectedExchange: ExchangeFilter =
    raw.selectedExchange === 'BINANCE' ||
    raw.selectedExchange === 'COINDCX' ||
    raw.selectedExchange === 'EXNESS_API'
      ? raw.selectedExchange
      : 'ALL';
  const categoryFilter: CategoryFilter =
    raw.categoryFilter === 'SPOT' ||
    raw.categoryFilter === 'FUTURES' ||
    raw.categoryFilter === 'FOREX' ||
    raw.categoryFilter === 'CRYPTO' ||
    raw.categoryFilter === 'STOCK' ||
    raw.categoryFilter === 'INDEX'
      ? raw.categoryFilter
      : 'ALL';
  const rightDockTab: RightDockTab = VALID_RIGHT_DOCK_TABS.has(raw.rightDockTab as RightDockTab)
    ? (raw.rightDockTab as RightDockTab)
    : 'watchlist';
  const activeChartType: ChartType = ALLOWED_CHART_TYPES_SET.has(raw.activeChartType as ChartType)
    ? (raw.activeChartType as ChartType)
    : d.activeChartType;
  const activeTimeframe: Timeframe = isValidCanonicalTimeframe(raw.activeTimeframe)
    ? (raw.activeTimeframe.trim() as Timeframe)
    : d.activeTimeframe;

  const watchlistsRaw = Array.isArray(raw.watchlists) ? raw.watchlists : d.watchlists;
  const watchlists: UserWatchlistCollection[] = watchlistsRaw
    .filter((w): w is Record<string, unknown> => Boolean(w && typeof w === 'object'))
    .slice(0, 12)
    .map((w, idx) => ({
      id: typeof w.id === 'string' && w.id.trim() ? w.id.trim().slice(0, 32) : `wl-${idx}`,
      name: typeof w.name === 'string' && w.name.trim() ? w.name.trim().slice(0, 40) : `Watchlist ${idx + 1}`,
      symbols: Array.isArray(w.symbols)
        ? Array.from(
            new Set(
              w.symbols.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).map((s) => s.trim().toUpperCase()),
            ),
          ).slice(0, 200)
        : [],
    }));
  if (watchlists.length === 0) {
    watchlists.push(...d.watchlists.map((w) => ({ ...w, symbols: [...w.symbols] })));
  }

  const favoriteTimeframes = sortTimeframesAscending(
    Array.isArray(raw.favoriteTimeframes)
      ? Array.from(
          new Set(
            raw.favoriteTimeframes.filter((t): t is Timeframe => isValidCanonicalTimeframe(t)),
          ),
        )
      : [...d.favoriteTimeframes],
  );
  const favoriteChartTypes = Array.isArray(raw.favoriteChartTypes)
    ? (raw.favoriteChartTypes.filter((c) => ALLOWED_CHART_TYPES_SET.has(c as ChartType)) as ChartType[])
    : [...d.favoriteChartTypes];
  const customTimeframes = Array.isArray(raw.customTimeframes)
    ? Array.from(
        new Set(
          raw.customTimeframes.filter((t): t is string => isValidCanonicalTimeframe(t)),
        ),
      ).slice(0, 12)
    : [];
  const favoriteDrawingTools = Array.isArray(raw.favoriteDrawingTools)
    ? Array.from(
        new Set(raw.favoriteDrawingTools.filter((t): t is string => typeof t === 'string' && t.trim().length > 0)),
      ).slice(0, 32)
    : [...d.favoriteDrawingTools];
  const indicators: IndicatorConfig[] = Array.isArray(raw.indicators)
    ? raw.indicators
        .filter((ind): ind is Record<string, unknown> => Boolean(ind && typeof ind === 'object'))
        .slice(0, 12)
        .map((ind) => {
          const typeId = inferIndicatorTypeId(ind.id, ind.typeId);
          const meta = getIndicatorMeta(typeId);
          return {
            id: typeof ind.id === 'string' && ind.id.trim() ? ind.id : `${typeId}-${Math.random().toString(36).slice(2, 6)}`,
            typeId,
            name: typeof ind.name === 'string' && ind.name.trim() ? ind.name : meta.name,
            enabled: Boolean(ind.enabled),
            color: typeof ind.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(ind.color) ? ind.color : meta.defaultColor,
            params:
              ind.params && typeof ind.params === 'object' && !Array.isArray(ind.params)
                ? Object.fromEntries(
                    Object.entries(ind.params as Record<string, unknown>)
                      .filter(([, v]) => typeof v === 'number' && Number.isFinite(v))
                      .map(([k, v]) => [k, Number(v)]),
                  )
                : { ...meta.defaultParams },
          };
        })
    : d.indicators.map((ind) => ({ ...ind, params: { ...ind.params } }));

  const requestedActiveWatchlist =
    typeof raw.activeWatchlistId === 'string' && raw.activeWatchlistId.trim()
      ? raw.activeWatchlistId.trim()
      : '';
  const activeWatchlistId =
    requestedActiveWatchlist &&
    requestedActiveWatchlist !== 'ALL_CATALOG' &&
    watchlists.some((w) => w.id === requestedActiveWatchlist)
      ? requestedActiveWatchlist
      : watchlists[0].id;

  return {
    theme,
    watchlists,
    activeWatchlistId,
    watchlistViewPrefs: sanitizeWatchlistViewPrefs(raw.watchlistViewPrefs, DEFAULT_WATCHLIST_VIEW_PREFS),
    selectedExchange,
    categoryFilter,
    selectedInstrumentId:
      typeof raw.selectedInstrumentId === 'string' && raw.selectedInstrumentId.trim()
        ? raw.selectedInstrumentId.trim().toUpperCase()
        : d.selectedInstrumentId,
    selectedSymbol:
      typeof raw.selectedSymbol === 'string' && raw.selectedSymbol.trim()
        ? raw.selectedSymbol.trim().toUpperCase()
        : d.selectedSymbol,
    rightDockTab,
    activeChartType,
    favoriteChartTypes,
    activeTimeframe,
    favoriteTimeframes,
    customTimeframes,
    favoriteDrawingTools,
    activeDrawingTool:
      typeof raw.activeDrawingTool === 'string' && raw.activeDrawingTool.trim()
        ? raw.activeDrawingTool.trim()
        : d.activeDrawingTool,
    magnetEnabled: typeof raw.magnetEnabled === 'boolean' ? raw.magnetEnabled : false,
    drawingsLocked: typeof raw.drawingsLocked === 'boolean' ? raw.drawingsLocked : false,
    drawingsHidden: typeof raw.drawingsHidden === 'boolean' ? raw.drawingsHidden : false,
    indicators,
    footprintSettings: sanitizeFootprintSettings(
      (raw.footprintSettings ?? null) as Partial<Record<keyof FootprintDisplaySettings, unknown>>,
      DEFAULT_FOOTPRINT_SETTINGS,
    ),
    volumeProfileSettings:
      raw.volumeProfileSettings && typeof raw.volumeProfileSettings === 'object'
        ? { ...DEFAULT_VOLUME_PROFILE_SETTINGS, ...raw.volumeProfileSettings }
        : { ...DEFAULT_VOLUME_PROFILE_SETTINGS },
    frvpSettings:
      raw.frvpSettings && typeof raw.frvpSettings === 'object'
        ? { ...DEFAULT_FRVP_SETTINGS, ...raw.frvpSettings }
        : { ...DEFAULT_FRVP_SETTINGS },
    adpSettings:
      raw.adpSettings && typeof raw.adpSettings === 'object'
        ? { ...DEFAULT_ADP_SETTINGS, ...raw.adpSettings }
        : { ...DEFAULT_ADP_SETTINGS },
    frdpSettings:
      raw.frdpSettings && typeof raw.frdpSettings === 'object'
        ? { ...DEFAULT_FRDP_SETTINGS, ...raw.frdpSettings }
        : { ...DEFAULT_FRDP_SETTINGS },
    chartVisibleLogicalRange:
      raw.chartVisibleLogicalRange &&
      typeof raw.chartVisibleLogicalRange === 'object' &&
      typeof (raw.chartVisibleLogicalRange as { from?: unknown }).from === 'number' &&
      typeof (raw.chartVisibleLogicalRange as { to?: unknown }).to === 'number' &&
      Number.isFinite((raw.chartVisibleLogicalRange as { from: number }).from) &&
      Number.isFinite((raw.chartVisibleLogicalRange as { to: number }).to)
        ? {
            from: Number((raw.chartVisibleLogicalRange as { from: number }).from),
            to: Number((raw.chartVisibleLogicalRange as { to: number }).to),
          }
        : null,
    savedLogicalRanges:
      raw.savedLogicalRanges && typeof raw.savedLogicalRanges === 'object'
        ? Object.fromEntries(
            Object.entries(raw.savedLogicalRanges as Record<string, unknown>).filter(
              ([, v]) =>
                v &&
                typeof v === 'object' &&
                typeof (v as { from?: unknown }).from === 'number' &&
                typeof (v as { to?: unknown }).to === 'number' &&
                Number.isFinite((v as { from: number }).from) &&
                Number.isFinite((v as { to: number }).to) &&
                (v as { to: number }).to - (v as { from: number }).from >= 5,
            ) as [string, { from: number; to: number }][],
          )
        : {},
  };
}

export function sanitizeWorkspaceLayout(
  raw: Partial<Record<keyof WorkspaceLayoutSettings, unknown>> | null | undefined,
  fallback: WorkspaceLayoutSettings = DEFAULT_WORKSPACE_LAYOUT,
): WorkspaceLayoutSettings {
  const numOr = (v: unknown, min: number, max: number, dflt: number): number => {
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      return dflt;
    }
    return Math.round(Math.max(min, Math.min(max, v)));
  };
  return {
    watchlistWidth: numOr(
      raw?.watchlistWidth,
      WATCHLIST_MIN_WIDTH,
      WATCHLIST_MAX_WIDTH,
      fallback.watchlistWidth,
    ),
    watchlistCollapsed:
      typeof raw?.watchlistCollapsed === 'boolean'
        ? raw.watchlistCollapsed
        : fallback.watchlistCollapsed,
    leftPanelWidth: numOr(
      raw?.leftPanelWidth,
      LEFT_PANEL_MIN_WIDTH,
      LEFT_PANEL_MAX_WIDTH,
      fallback.leftPanelWidth,
    ),
    leftPanelCollapsed:
      typeof raw?.leftPanelCollapsed === 'boolean'
        ? raw.leftPanelCollapsed
        : fallback.leftPanelCollapsed,
    multiChartLayout: (['1x', '2h', '2v', '4x'].includes(raw?.multiChartLayout as string)
      ? raw?.multiChartLayout
      : fallback.multiChartLayout || '1x') as MultiChartLayoutMode,
  };
}

function buildTickerSnapshot(
  instrumentId: string,
  candle: CanonicalCandle,
): InstrumentTickerSnapshot | null {
  if (!Number.isFinite(candle.close) || candle.close <= 0) {
    return null;
  }
  const changeAbs = Number.isFinite(candle.open) ? candle.close - candle.open : 0;
  const changePct =
    Number.isFinite(candle.open) && candle.open > 0
      ? (changeAbs / candle.open) * 100
      : 0;
  return {
    instrumentId,
    lastPrice: candle.close,
    changeAbs,
    changePercent: changePct,
    volume: Number.isFinite(candle.volume) ? candle.volume : 0,
    isPartial: !candle.isComplete,
    updatedAtMs: Date.now(),
  };
}

interface AppState {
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
  customTimeframes: string[];
  favoriteChartTypes: ChartType[];
  favoriteDrawingTools: string[];
  showFavoriteBar: boolean;
  activeDrawingTool: string;
  magnetEnabled: boolean;
  drawingsLocked: boolean;
  drawingsHidden: boolean;
  drawings: ChartDrawingObject[];
  drawingsHistory: ChartDrawingObject[][];
  drawingsFuture: ChartDrawingObject[][];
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
  footprintSettings: FootprintDisplaySettings;
  volumeProfileSettings: VolumeProfileSettings;
  frvpSettings: VolumeProfileSettings;
  svpSettings: VolumeProfileSettings;
  pvpSettings: VolumeProfileSettings;
  avpSettings: VolumeProfileSettings;
  adpSettings: DeltaProfileSettings;
  frdpSettings: DeltaProfileSettings;
  isDeltaProfileSettingsModalOpen: boolean;
  deltaProfileSettingsModalTarget: 'adp' | 'frdp';
  selectedDeltaProfileDrawingId: string | null;
  isFRVPSettingsModalOpen: boolean;
  frvpSettingsModalTarget: 'vrvp' | 'frvp' | 'svp' | 'pvp' | 'avp';
  chartTemplates: ChartSettingsTemplate[];
  isSettingsModalOpen: boolean;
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
  isSamcoSettingsModalOpen: boolean;
  setSamcoSettingsModalOpen: (open: boolean) => void;
  settingsModalSection: string | null;
  isSymbolSearchModalOpen: boolean;
  isHeaderSearchOpen: boolean;
  headerSearchTargetWatchlistId: string | null;

  // Multi-Tab Chart Workspace State
  chartTabs: ChartTabItem[];
  activeTabId: string;

  // Historical Bar Replay State & Actions
  isReplayActive: boolean;
  isReplaySelecting: boolean;
  replayCutIndex: number;
  replaySpeedMs: number;
  isReplayPlaying: boolean;
  replayFullCandles: CanonicalCandle[];

  startReplaySelect: () => void;
  cancelReplaySelect: () => void;
  setReplayCutIndex: (index: number) => void;
  stepReplayForward: () => void;
  stepReplayBackward: () => void;
  toggleReplayPlay: () => void;
  setReplaySpeed: (ms: number) => void;
  exitReplay: () => void;

  // Paper Trading State & Actions
  paperAccount: PaperAccount;
  paperPositions: PaperPosition[];
  paperOrders: PaperOrder[];
  paperTradeHistory: PaperTradeRecord[];
  isPaperBuySellWidgetOpen: boolean;
  paperDefaultQty: number;
  isPaperBottomPanelOpen: boolean;
  paperBottomPanelHeight: number;
  isOrderBookEnabled: boolean;
  isTimeSalesEnabled: boolean;

  setIsOrderBookEnabled: (enabled: boolean) => void;
  setIsTimeSalesEnabled: (enabled: boolean) => void;
  toggleOrderBookEnabled: () => void;
  toggleTimeSalesEnabled: () => void;
  togglePaperBottomPanel: () => void;
  setPaperBottomPanelOpen: (open: boolean) => void;
  setPaperBottomPanelHeight: (height: number) => void;

  placePaperOrder: (order: {
    side: PaperOrderSide;
    type: PaperOrderType;
    price?: number;
    qty: number;
    stopLoss?: number | null;
    takeProfit?: number | null;
  }) => void;
  closePaperPosition: (
    positionId: string,
    exitPrice?: number,
    reason?: 'CLOSE_MARKET' | 'TAKE_PROFIT' | 'STOP_LOSS' | 'MANUAL',
  ) => void;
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
  resetPaperAccount: (initialBalance?: number) => void;
  setPaperAccountBalance: (newBalance: number) => void;
  setPaperDefaultQty: (qty: number) => void;
  togglePaperBuySellWidget: () => void;
  evaluatePaperOrdersAndPositions: (
    priceOrCandle: number | { high: number; low: number; close: number; open?: number },
    timeMs?: number,
  ) => void;

  // Price Alerts State
  alerts: PriceAlertItem[];
  isCreateAlertModalOpen: boolean;
  createAlertTarget: {
    symbol: string;
    instrumentId: string;
    price: number;
    drawingId?: string;
  } | null;
  activeTriggeredAlertToast: PriceAlertItem | null;

  // Live WebSocket stream state (Phase 3.2)
  streamState: StreamConnectionState;
  streamChannel: string | null;
  streamError: string | null;
  liveUpdatesCount: number;
  latestLiveCandle: CanonicalCandle | null;
  tickerSnapshots: Record<string, InstrumentTickerSnapshot>;

  // Resizable/collapsible workspace panels
  workspaceLayout: WorkspaceLayoutSettings;
  multiChartLayout: MultiChartLayoutMode;
  setMultiChartLayout: (layout: MultiChartLayoutMode) => void;

  // Actions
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
  updateAVPSettings: (partial: Partial<VolumeProfileSettings>) => void;
  toggleAVP: () => void;
  updateADPSettings: (partial: Partial<DeltaProfileSettings>) => void;
  updateFRDPSettings: (partial: Partial<DeltaProfileSettings>) => void;
  openDeltaProfileSettingsModal: (target?: 'adp' | 'frdp', drawingId?: string | null) => void;
  closeDeltaProfileSettingsModal: () => void;
  openFRVPSettingsModal: (target?: 'vrvp' | 'frvp' | 'svp' | 'pvp' | 'avp') => void;
  closeFRVPSettingsModal: () => void;
  saveChartTemplate: (name: string) => ChartSettingsTemplate | null;
  applyChartTemplate: (templateId: string) => ChartSettings | null;
  renameChartTemplate: (templateId: string, name: string) => void;
  deleteChartTemplate: (templateId: string) => void;
  setSettingsModalOpen: (open: boolean, section?: string | null) => void;
  setExnessSettingsModalOpen: (open: boolean) => void;
  setSymbolSearchModalOpen: (open: boolean) => void;
  openHeaderSearch: (targetWatchlistId?: string | null) => void;
  closeHeaderSearch: () => void;
  setStreamStatus: (
    state: StreamConnectionState,
    channel?: string | null,
    error?: string | null,
  ) => void;
  recordLiveCandleUpdate: (candle: CanonicalCandle) => void;
  setTickerSnapshot: (key: string, snapshot: InstrumentTickerSnapshot) => void;
  setBatchTickerSnapshots: (batch: Record<string, InstrumentTickerSnapshot>) => void;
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
  toggleMagnet: () => void;
  toggleDrawingsLocked: () => void;
  toggleDrawingsHidden: () => void;

  // Multi-Tab Chart Workspace actions
  addChartTab: (tab?: Partial<ChartTabItem>) => void;
  closeChartTab: (tabId: string) => void;
  setActiveChartTab: (tabId: string) => void;
  updateActiveTabInfo: (updates: Partial<ChartTabItem>) => void;

  // Price Alerts actions
  openCreateAlertModal: (target?: {
    symbol?: string;
    instrumentId?: string;
    price?: number;
    drawingId?: string;
  }) => void;
  closeCreateAlertModal: () => void;
  addPriceAlert: (alert: Omit<PriceAlertItem, 'id' | 'createdAtMs'> & { id?: string }) => PriceAlertItem;
  updatePriceAlert: (id: string, updates: Partial<PriceAlertItem>) => void;
  deletePriceAlert: (id: string) => void;
  togglePriceAlertStatus: (id: string) => void;
  dismissAlertToast: () => void;
  evaluatePriceAlerts: (instrumentId: string, currentPrice: number) => void;

  addDrawing: (drawing: ChartDrawingObject) => void;
  setSelectedDrawingId: (drawingId: string | null) => void;
  setEditingDrawingId: (drawingId: string | null) => void;
  updateDrawing: (drawingId: string, points: ChartPoint[]) => void;
  pushDrawingsHistory: () => void;
  undoDrawings: () => void;
  redoDrawings: () => void;
  updateDrawingObject: (drawingId: string, partial: Partial<ChartDrawingObject>) => void;
  setDrawingToolDefault: (tool: DrawingToolType, settings: Partial<DrawingStyleSettings>) => void;
  resetDrawingToolDefault: (tool: DrawingToolType) => void;
  saveDrawingTemplate: (tool: DrawingToolType, name: string, settings: Partial<DrawingStyleSettings>) => void;
  renameDrawingTemplate: (templateId: string, name: string) => void;
  deleteDrawingTemplate: (templateId: string) => void;
  removeDrawing: (drawingId: string) => void;
  clearDrawings: (instrumentId?: string) => void;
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

export const getInstrumentMultiplier = (
  instrument?: { assetCategory?: string; dataProvider?: string } | null,
  symbol?: string,
): number => {
  if (instrument?.assetCategory === 'FOREX') return 100000;
  if (instrument?.dataProvider === 'EXNESS_API') {
    if (symbol && /^[A-Z]{6}$/.test(symbol) && !symbol.endsWith('USDT')) {
      return 100000;
    }
  }
  if (symbol && /^(EUR|GBP|USD|AUD|NZD|CAD|CHF|JPY)[A-Z]{3}$/.test(symbol)) {
    return 100000;
  }
  return 1;
};

export const formatPnlAmount = (val: number): string => {
  if (val === 0) return '$0.00';
  const abs = Math.abs(val);
  const sign = val > 0 ? '+' : '-';
  if (abs >= 0.01) {
    return `${sign}$${abs.toFixed(2)}`;
  }
  return `${sign}$${abs.toFixed(4)}`;
};

export const formatPnlPercent = (pct: number): string => {
  if (pct === 0) return '0.00%';
  const abs = Math.abs(pct);
  const sign = pct > 0 ? '+' : '-';
  if (abs >= 0.01) {
    return `${sign}${abs.toFixed(2)}%`;
  }
  return `${sign}${abs.toFixed(4)}%`;
};

export const useAppStore = create<AppState>((set) => {
  const initialTabsState = loadInitialChartTabs();
  const initialActiveTab = initialTabsState.chartTabs.find(
    (t) => t.id === initialTabsState.activeTabId,
  ) ?? initialTabsState.chartTabs[0];

  return {
  authState: 'CHECKING',
  currentUser: null,
  authRememberMe: false,
  authSessionExpiresAt: null,
  legacyImportAvailable: false,
  cloudSyncActive: false,

  connectionState: 'STARTING',
  backendStatus: {
    state: 'STARTING',
    port: null,
    uptimeSeconds: null,
    database: null,
    lastCheckedAt: new Date().toISOString(),
    errorMessage: null,
  },
  appTheme: DEFAULT_USER_WORKSPACE_PREFERENCES.theme,
  watchlists: DEFAULT_WATCHLISTS.map((w) => ({ ...w, symbols: [...w.symbols] })),
  activeWatchlistId: DEFAULT_USER_WORKSPACE_PREFERENCES.activeWatchlistId,
  watchlistViewPrefs: { ...DEFAULT_WATCHLIST_VIEW_PREFS },
  selectedExchange: DEFAULT_USER_WORKSPACE_PREFERENCES.selectedExchange,
  rightDockTab: DEFAULT_USER_WORKSPACE_PREFERENCES.rightDockTab,
  favoriteTimeframes: [...DEFAULT_USER_WORKSPACE_PREFERENCES.favoriteTimeframes],
  customTimeframes: [],
  favoriteChartTypes: [...DEFAULT_USER_WORKSPACE_PREFERENCES.favoriteChartTypes],
  favoriteDrawingTools: [...DEFAULT_USER_WORKSPACE_PREFERENCES.favoriteDrawingTools],
  showFavoriteBar: true,
  activeDrawingTool: DEFAULT_USER_WORKSPACE_PREFERENCES.activeDrawingTool,
  magnetEnabled: false,
  drawingsLocked: false,
  drawingsHidden: false,
  drawings: [],
  drawingsHistory: [],
  drawingsFuture: [],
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

  instruments: [],
  selectedInstrumentId: initialActiveTab?.instrumentId || 'COINDCX:SPOT:BTCUSDT',
  selectedSymbol: initialActiveTab?.symbol || 'BTCUSDT',
  categoryFilter: 'ALL',
  searchQuery: '',
  isRefreshingCatalog: false,
  activeTimeframe: (initialActiveTab?.timeframe as Timeframe) || '1h',
  activeChartType: initialActiveTab?.chartType || 'candlestick',
  isCandleVisible: true,
  candles: [],
  dataGaps: [],
  candleCoverage: null,
  candleLoadError: null,
  isLoadingCandles: false,
  crosshairData: null,
  chartVisiblePriceRange: null,
  chartVisibleLogicalRange: null,
  savedLogicalRanges: {},
  chartPriceCoordinateSnapshot: null,
  chartSettings: { ...DEFAULT_CHART_SETTINGS },
  footprintSettings: { ...DEFAULT_FOOTPRINT_SETTINGS },
  volumeProfileSettings: { ...DEFAULT_VOLUME_PROFILE_SETTINGS },
  frvpSettings: { ...DEFAULT_FRVP_SETTINGS },
  svpSettings: { ...DEFAULT_SVP_SETTINGS },
  pvpSettings: { ...DEFAULT_PVP_SETTINGS },
  avpSettings: { ...DEFAULT_AVP_SETTINGS },
  adpSettings: { ...DEFAULT_ADP_SETTINGS },
  frdpSettings: { ...DEFAULT_FRDP_SETTINGS },
  isFRVPSettingsModalOpen: false,
  frvpSettingsModalTarget: 'frvp',
  isDeltaProfileSettingsModalOpen: false,
  deltaProfileSettingsModalTarget: 'adp',
  selectedDeltaProfileDrawingId: null,
  chartTemplates: [],
  isSettingsModalOpen: false,
  isIndicatorsModalOpen: false,
  isOptionChainOpen: false,
  optionChainUnderlying: 'BTC',
  optionChainExpiry: '',
  optionChainProvider: 'BINANCE',
  isExnessSettingsModalOpen: false,
  isFyersSettingsModalOpen: false,
  isSamcoSettingsModalOpen: false,
  settingsModalSection: null,
  isSymbolSearchModalOpen: false,
  isHeaderSearchOpen: false,
  headerSearchTargetWatchlistId: null,
  streamState: 'DISCONNECTED',
  streamChannel: null,
  streamError: null,
  liveUpdatesCount: 0,
  latestLiveCandle: null,
  tickerSnapshots: {},
  workspaceLayout: { ...DEFAULT_WORKSPACE_LAYOUT },
  multiChartLayout: '1x',

  // Bar Replay Initial State
  isReplayActive: false,
  isReplaySelecting: false,
  replayCutIndex: 0,
  replaySpeedMs: 1000,
  isReplayPlaying: false,
  replayFullCandles: [],

  // Paper Trading Initial State
  paperAccount: (() => loadInitialPaperTrading().account)(),
  paperPositions: (() => loadInitialPaperTrading().positions)(),
  paperOrders: (() => loadInitialPaperTrading().orders)(),
  paperTradeHistory: (() => loadInitialPaperTrading().history)(),
  isPaperBuySellWidgetOpen: true,
  paperDefaultQty: 0.1,
  isPaperBottomPanelOpen: false,
  paperBottomPanelHeight: 230,
  isOrderBookEnabled: true,
  isTimeSalesEnabled: true,

  setBackendStatus: (status) =>
    set({
      backendStatus: status,
      connectionState: status.state,
    }),

  setConnectionState: (state, errorMessage = null) =>
    set((prev) => ({
      connectionState: state,
      backendStatus: prev.backendStatus
        ? { ...prev.backendStatus, state, errorMessage }
        : {
            state,
            port: null,
            uptimeSeconds: null,
            database: null,
            lastCheckedAt: new Date().toISOString(),
            errorMessage,
          },
    })),

  setInstruments: (instruments) =>
    set((prev) => {
      // Ensure selectedInstrumentId stays aligned with available catalog if needed
      const currentMatch =
        instruments.find((i) => i.id && i.id === prev.selectedInstrumentId) ||
        instruments.find((i) => i.symbol === prev.selectedSymbol) ||
        instruments[0];
      return {
        instruments,
        selectedInstrumentId:
          currentMatch?.id ?? currentMatch?.symbol ?? prev.selectedInstrumentId,
        selectedSymbol: currentMatch ? currentMatch.symbol : prev.selectedSymbol,
      };
    }),

  setSelectedInstrument: (instrument) =>
    set((prev) => {
      const instId = instrument.id ?? instrument.symbol;
      const symb = instrument.symbol;
      const updatedTabs = prev.chartTabs.map((t) =>
        t.id === prev.activeTabId
          ? {
              ...t,
              instrumentId: instId,
              symbol: symb,
              title: `${symb} · ${t.timeframe}`,
            }
          : t,
      );
      persistChartTabs(updatedTabs, prev.activeTabId);
      return {
        selectedInstrumentId: instId,
        selectedSymbol: symb,
        chartTabs: updatedTabs,
        candleLoadError: null,
        crosshairData: null,
        latestLiveCandle: null,
        chartVisiblePriceRange: null,
        chartVisibleLogicalRange: null,
        chartPriceCoordinateSnapshot: null,
        isReplayActive: false,
        isReplaySelecting: false,
        isReplayPlaying: false,
        replayCutIndex: 0,
        replayFullCandles: [],
      };
    }),

  setSelectedSymbol: (symbolOrId) =>
    set((prev) => {
      const normalized = symbolOrId.trim().toUpperCase();
      const matched =
        prev.instruments.find((i) => (i.id ?? '').toUpperCase() === normalized) ||
        prev.instruments.find(
          (i) => i.symbol.toUpperCase() === normalized && i.productType !== 'FUTURES',
        ) ||
        prev.instruments.find((i) => i.symbol.toUpperCase() === normalized);
      const nextInstId = matched ? (matched.id ?? matched.symbol) : normalized;
      const nextSymb = matched ? matched.symbol : normalized;
      const updatedTabs = prev.chartTabs.map((t) =>
        t.id === prev.activeTabId
          ? {
              ...t,
              instrumentId: nextInstId,
              symbol: nextSymb,
              title: `${nextSymb} · ${t.timeframe}`,
            }
          : t,
      );
      persistChartTabs(updatedTabs, prev.activeTabId);
      return {
        selectedInstrumentId: nextInstId,
        selectedSymbol: nextSymb,
        chartTabs: updatedTabs,
        candleLoadError: null,
        crosshairData: null,
        latestLiveCandle: null,
        chartVisiblePriceRange: null,
        chartPriceCoordinateSnapshot: null,
        isReplayActive: false,
        isReplaySelecting: false,
        isReplayPlaying: false,
        replayCutIndex: 0,
        replayFullCandles: [],
      };
    }),

  setCategoryFilter: (categoryFilter) => set({ categoryFilter }),
  setSearchQuery: (searchQuery) => set({ searchQuery }),
  setIsRefreshingCatalog: (isRefreshingCatalog) => set({ isRefreshingCatalog }),
  setActiveTimeframe: (activeTimeframe) =>
    set((prev) => {
      const updatedTabs = prev.chartTabs.map((t) =>
        t.id === prev.activeTabId
          ? {
              ...t,
              timeframe: activeTimeframe,
              title: `${t.symbol} · ${activeTimeframe}`,
            }
          : t,
      );
      persistChartTabs(updatedTabs, prev.activeTabId);
      return {
        activeTimeframe,
        chartTabs: updatedTabs,
        candleLoadError: null,
        crosshairData: null,
        latestLiveCandle: null,
        isReplayActive: false,
        isReplaySelecting: false,
        isReplayPlaying: false,
        replayCutIndex: 0,
        replayFullCandles: [],
      };
    }),
  setActiveChartType: (activeChartType) =>
    set((prev) => {
      const updatedTabs = prev.chartTabs.map((t) =>
        t.id === prev.activeTabId
          ? {
              ...t,
              chartType: activeChartType,
            }
          : t,
      );
      persistChartTabs(updatedTabs, prev.activeTabId);
      return {
        activeChartType,
        chartTabs: updatedTabs,
        crosshairData: null,
      };
    }),
  toggleCandleVisibility: () =>
    set((prev) => ({ isCandleVisible: !prev.isCandleVisible })),
  setCandleVisibility: (isCandleVisible) => set({ isCandleVisible }),
  setCandlesAndGaps: (candles, dataGaps, coverage = null, error = null) =>
    set((prev) => {
      const last = candles.length > 0 ? candles[candles.length - 1] : null;
      const key = last?.instrumentId ?? prev.selectedInstrumentId ?? prev.selectedSymbol;
      const snap = last && key ? buildTickerSnapshot(key, last) : null;
      return {
        candles,
        dataGaps,
        candleCoverage: coverage,
        candleLoadError: error,
        latestLiveCandle: null,
        tickerSnapshots: snap
          ? {
              ...prev.tickerSnapshots,
              [key]: snap,
            }
          : prev.tickerSnapshots,
      };
    }),
  setCandleLoadError: (candleLoadError) => set({ candleLoadError }),
  setIsLoadingCandles: (isLoadingCandles) => set({ isLoadingCandles }),

  // Historical Bar Replay actions
  startReplaySelect: () =>
    set((prev) => {
      const fullCandles = prev.replayFullCandles.length > 0 ? prev.replayFullCandles : prev.candles;
      const initialCut = Math.max(0, fullCandles.length - 1);
      return {
        isReplayActive: true,
        isReplaySelecting: true,
        isReplayPlaying: false,
        replayFullCandles: fullCandles,
        replayCutIndex: prev.isReplayActive ? prev.replayCutIndex : initialCut,
      };
    }),

  cancelReplaySelect: () =>
    set({
      isReplaySelecting: false,
    }),

  setReplayCutIndex: (index: number) =>
    set((prev) => {
      const full = prev.replayFullCandles.length > 0 ? prev.replayFullCandles : prev.candles;
      if (full.length === 0) {
        return { isReplaySelecting: false };
      }
      const clamped = Math.max(0, Math.min(full.length - 1, Math.floor(index)));
      const sliced = full.slice(0, clamped + 1);
      const currentCandle = full[clamped];
      if (currentCandle && (prev.paperPositions.length > 0 || prev.paperOrders.some((o) => o.status === 'OPEN'))) {
        setTimeout(() => {
          useAppStore.getState().evaluatePaperOrdersAndPositions(currentCandle, currentCandle.openTimeMs);
        }, 0);
      }
      return {
        isReplayActive: true,
        isReplaySelecting: false,
        replayCutIndex: clamped,
        replayFullCandles: full,
        candles: sliced,
      };
    }),

  stepReplayForward: () =>
    set((prev) => {
      const full = prev.replayFullCandles;
      if (!prev.isReplayActive || full.length === 0) return {};
      const nextIdx = prev.replayCutIndex + 1;
      if (nextIdx >= full.length) {
        return { isReplayPlaying: false };
      }
      const nextCandle = full[nextIdx];
      if (nextCandle && (prev.paperPositions.length > 0 || prev.paperOrders.some((o) => o.status === 'OPEN'))) {
        setTimeout(() => {
          useAppStore.getState().evaluatePaperOrdersAndPositions(nextCandle, nextCandle.openTimeMs);
        }, 0);
      }
      return {
        replayCutIndex: nextIdx,
        candles: full.slice(0, nextIdx + 1),
        isReplayPlaying: nextIdx >= full.length - 1 ? false : prev.isReplayPlaying,
      };
    }),

  stepReplayBackward: () =>
    set((prev) => {
      const full = prev.replayFullCandles;
      if (!prev.isReplayActive || full.length === 0) return {};
      const prevIdx = prev.replayCutIndex - 1;
      if (prevIdx < 0) return {};
      const prevCandle = full[prevIdx];
      if (prevCandle && (prev.paperPositions.length > 0 || prev.paperOrders.some((o) => o.status === 'OPEN'))) {
        setTimeout(() => {
          useAppStore.getState().evaluatePaperOrdersAndPositions(prevCandle, prevCandle.openTimeMs);
        }, 0);
      }
      return {
        replayCutIndex: prevIdx,
        candles: full.slice(0, prevIdx + 1),
      };
    }),

  toggleReplayPlay: () =>
    set((prev) => {
      if (!prev.isReplayActive) return {};
      if (!prev.isReplayPlaying && prev.replayCutIndex >= prev.replayFullCandles.length - 1) {
        return {
          isReplayPlaying: true,
          replayCutIndex: 0,
          candles: prev.replayFullCandles.slice(0, 1),
        };
      }
      return { isReplayPlaying: !prev.isReplayPlaying };
    }),

  setReplaySpeed: (ms: number) =>
    set({ replaySpeedMs: Math.max(50, Math.min(10000, ms)) }),

  exitReplay: () =>
    set((prev) => {
      const restored = prev.replayFullCandles.length > 0 ? prev.replayFullCandles : prev.candles;
      return {
        isReplayActive: false,
        isReplaySelecting: false,
        isReplayPlaying: false,
        replayCutIndex: 0,
        replayFullCandles: [],
        candles: restored,
      };
    }),

  // Paper Trading actions
  setPaperDefaultQty: (paperDefaultQty) =>
    set({ paperDefaultQty: Math.max(0.0001, paperDefaultQty) }),

  togglePaperBuySellWidget: () =>
    set((prev) => ({ isPaperBuySellWidgetOpen: !prev.isPaperBuySellWidgetOpen })),

  togglePaperBottomPanel: () =>
    set((prev) => ({ isPaperBottomPanelOpen: !prev.isPaperBottomPanelOpen })),

  setPaperBottomPanelOpen: (isPaperBottomPanelOpen) =>
    set({ isPaperBottomPanelOpen }),

  setPaperBottomPanelHeight: (paperBottomPanelHeight) =>
    set({ paperBottomPanelHeight: Math.max(120, Math.min(600, paperBottomPanelHeight)) }),

  setIsOrderBookEnabled: (isOrderBookEnabled) => set({ isOrderBookEnabled }),
  setIsTimeSalesEnabled: (isTimeSalesEnabled) => set({ isTimeSalesEnabled }),
  toggleOrderBookEnabled: () => set((prev) => ({ isOrderBookEnabled: !prev.isOrderBookEnabled })),
  toggleTimeSalesEnabled: () => set((prev) => ({ isTimeSalesEnabled: !prev.isTimeSalesEnabled })),

  placePaperOrder: (order) =>
    set((prev) => {
      const instrumentId = prev.selectedInstrumentId || prev.selectedSymbol;
      const symbol = prev.selectedSymbol;
      const inst = prev.instruments.find((i) => i.id === instrumentId || i.symbol === symbol);
      const multiplier = getInstrumentMultiplier(inst, symbol);
      const lastCandle = prev.candles.length > 0 ? prev.candles[prev.candles.length - 1] : null;
      const snap = prev.tickerSnapshots[instrumentId];
      const marketPrice = prev.isReplayActive
        ? (lastCandle ? lastCandle.close : 50000)
        : (snap?.lastPrice ?? lastCandle?.close ?? 50000);
      const targetPrice = order.price && order.price > 0 ? order.price : marketPrice;
      const qty = Math.max(0.0001, order.qty);
      const now = prev.isReplayActive && lastCandle ? lastCandle.openTimeMs : Date.now();

      const isMarket = order.type === 'MARKET';
      const isExecutableLimit =
        order.type === 'LIMIT' &&
        ((order.side === 'BUY' && targetPrice >= marketPrice) ||
          (order.side === 'SELL' && targetPrice <= marketPrice));

      if (isMarket || isExecutableLimit) {
        const fillPrice = isMarket ? marketPrice : targetPrice;
        const newPos: PaperPosition = {
          id: `pos-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          instrumentId,
          symbol,
          side: order.side,
          qty,
          entryPrice: fillPrice,
          entryTimeMs: now,
          stopLoss: order.stopLoss ?? null,
          takeProfit: order.takeProfit ?? null,
          currentPrice: fillPrice,
          unrealizedPnl: 0,
          unrealizedPnlPercent: 0,
          multiplier,
          isReplay: prev.isReplayActive,
        };

        const filledOrder: PaperOrder = {
          id: `ord-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          instrumentId,
          symbol,
          side: order.side,
          type: order.type,
          price: fillPrice,
          qty,
          status: 'FILLED',
          stopLoss: order.stopLoss ?? null,
          takeProfit: order.takeProfit ?? null,
          createdAtMs: now,
          filledAtMs: now,
          fillPrice,
          multiplier,
          isReplay: prev.isReplayActive,
        };

        const nextPositions = [newPos, ...prev.paperPositions];
        const nextOrders = [filledOrder, ...prev.paperOrders];
        persistPaperTrading(prev.paperAccount, nextPositions, nextOrders, prev.paperTradeHistory);

        return {
          paperPositions: nextPositions,
          paperOrders: nextOrders,
        };
      }

      const newOrder: PaperOrder = {
        id: `ord-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        instrumentId,
        symbol,
        side: order.side,
        type: order.type,
        price: targetPrice,
        qty,
        status: 'OPEN',
        stopLoss: order.stopLoss ?? null,
        takeProfit: order.takeProfit ?? null,
        createdAtMs: now,
        multiplier,
        isReplay: prev.isReplayActive,
      };

      const nextOrders = [newOrder, ...prev.paperOrders];
      persistPaperTrading(prev.paperAccount, prev.paperPositions, nextOrders, prev.paperTradeHistory);

      return {
        paperOrders: nextOrders,
      };
    }),

  closePaperPosition: (positionId, exitPriceOverride, reason = 'CLOSE_MARKET') =>
    set((prev) => {
      const pos = prev.paperPositions.find((p) => p.id === positionId);
      if (!pos) return {};

      const lastCandle = prev.candles.length > 0 ? prev.candles[prev.candles.length - 1] : null;
      const snap = prev.tickerSnapshots[pos.instrumentId];
      const exitPrice =
        exitPriceOverride && exitPriceOverride > 0
          ? exitPriceOverride
          : (prev.isReplayActive ? (lastCandle?.close ?? pos.currentPrice) : (snap?.lastPrice ?? lastCandle?.close ?? pos.currentPrice));
      const now = prev.isReplayActive && lastCandle ? lastCandle.openTimeMs : Date.now();

      const inst = prev.instruments.find((i) => i.id === pos.instrumentId || i.symbol === pos.symbol);
      const mult = pos.multiplier ?? getInstrumentMultiplier(inst, pos.symbol);

      const realizedPnl =
        pos.side === 'BUY'
          ? (exitPrice - pos.entryPrice) * pos.qty * mult
          : (pos.entryPrice - exitPrice) * pos.qty * mult;

      const realizedPnlPercent =
        pos.entryPrice > 0
          ? (((pos.side === 'BUY' ? exitPrice - pos.entryPrice : pos.entryPrice - exitPrice) / pos.entryPrice) * 100)
          : 0;

      const tradeRecord: PaperTradeRecord = {
        id: `trd-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        instrumentId: pos.instrumentId,
        symbol: pos.symbol,
        side: pos.side,
        qty: pos.qty,
        entryPrice: pos.entryPrice,
        exitPrice,
        entryTimeMs: pos.entryTimeMs,
        exitTimeMs: now,
        realizedPnl,
        realizedPnlPercent,
        reason,
        multiplier: mult,
        isReplay: pos.isReplay ?? prev.isReplayActive,
      };

      const nextPositions = prev.paperPositions.filter((p) => p.id !== positionId);
      const nextHistory = [tradeRecord, ...prev.paperTradeHistory];
      const nextBalance = prev.paperAccount.balance + realizedPnl;
      const totalUnrealized = nextPositions.reduce((acc, p) => acc + p.unrealizedPnl, 0);
      const nextAccount: PaperAccount = {
        ...prev.paperAccount,
        balance: nextBalance,
        equity: nextBalance + totalUnrealized,
      };

      persistPaperTrading(nextAccount, nextPositions, prev.paperOrders, nextHistory);

      return {
        paperPositions: nextPositions,
        paperTradeHistory: nextHistory,
        paperAccount: nextAccount,
      };
    }),

  cancelPaperOrder: (orderId) =>
    set((prev) => {
      const nextOrders = prev.paperOrders.map((o) =>
        o.id === orderId ? { ...o, status: 'CANCELLED' as const } : o,
      );
      persistPaperTrading(prev.paperAccount, prev.paperPositions, nextOrders, prev.paperTradeHistory);
      return { paperOrders: nextOrders };
    }),

  updatePaperOrderPrice: (orderId, newPrice) =>
    set((prev) => {
      const clamped = Math.max(0.000001, Number.isFinite(newPrice) ? newPrice : 0);
      const nextOrders = prev.paperOrders.map((o) =>
        o.id === orderId ? { ...o, price: clamped } : o,
      );
      persistPaperTrading(prev.paperAccount, prev.paperPositions, nextOrders, prev.paperTradeHistory);
      return { paperOrders: nextOrders };
    }),

  updatePaperOrderSlTp: (orderId, stopLoss, takeProfit) =>
    set((prev) => {
      const nextOrders = prev.paperOrders.map((o) =>
        o.id === orderId
          ? {
              ...o,
              stopLoss: stopLoss !== undefined ? stopLoss : o.stopLoss,
              takeProfit: takeProfit !== undefined ? takeProfit : o.takeProfit,
            }
          : o,
      );
      persistPaperTrading(prev.paperAccount, prev.paperPositions, nextOrders, prev.paperTradeHistory);
      return { paperOrders: nextOrders };
    }),

  updatePaperPositionSlTp: (positionId, stopLoss, takeProfit) =>
    set((prev) => {
      const nextPositions = prev.paperPositions.map((p) =>
        p.id === positionId
          ? {
              ...p,
              stopLoss: stopLoss !== undefined ? stopLoss : p.stopLoss,
              takeProfit: takeProfit !== undefined ? takeProfit : p.takeProfit,
            }
          : p,
      );
      persistPaperTrading(prev.paperAccount, nextPositions, prev.paperOrders, prev.paperTradeHistory);
      return { paperPositions: nextPositions };
    }),

  resetPaperAccount: (initialBalance = 100000) =>
    set(() => {
      const nextAccount: PaperAccount = {
        initialBalance,
        balance: initialBalance,
        equity: initialBalance,
        currency: 'USD',
      };
      persistPaperTrading(nextAccount, [], [], []);
      return {
        paperAccount: nextAccount,
        paperPositions: [],
        paperOrders: [],
        paperTradeHistory: [],
      };
    }),

  setPaperAccountBalance: (newBalance: number) =>
    set((prev) => {
      const clamped = Math.max(1, Math.min(100_000_000, Number.isFinite(newBalance) ? newBalance : 100000));
      const diff = clamped - prev.paperAccount.balance;
      const nextAccount: PaperAccount = {
        ...prev.paperAccount,
        balance: clamped,
        equity: prev.paperAccount.equity + diff,
        initialBalance: clamped,
      };
      persistPaperTrading(nextAccount, prev.paperPositions, prev.paperOrders, prev.paperTradeHistory);
      return { paperAccount: nextAccount };
    }),

  evaluatePaperOrdersAndPositions: (priceOrCandle, timeMs) =>
    set((prev) => {
      let closePrice: number;
      let highPrice: number;
      let lowPrice: number;

      if (typeof priceOrCandle === 'number') {
        if (!priceOrCandle || !Number.isFinite(priceOrCandle) || priceOrCandle <= 0) return {};
        closePrice = priceOrCandle;
        highPrice = priceOrCandle;
        lowPrice = priceOrCandle;
      } else if (priceOrCandle && typeof priceOrCandle === 'object') {
        closePrice = priceOrCandle.close;
        highPrice = Number.isFinite(priceOrCandle.high) ? priceOrCandle.high : priceOrCandle.close;
        lowPrice = Number.isFinite(priceOrCandle.low) ? priceOrCandle.low : priceOrCandle.close;
        if (!Number.isFinite(closePrice) || closePrice <= 0) return {};
      } else {
        return {};
      }

      const currentInst = prev.selectedInstrumentId || prev.selectedSymbol;
      const now = timeMs ?? Date.now();

      let positionsChanged = false;
      let ordersChanged = false;
      let accountBalance = prev.paperAccount.balance;
      const newHistory: PaperTradeRecord[] = [];
      const remainingPositions: PaperPosition[] = [];
      const updatedOrders = [...prev.paperOrders];

      // 1. Evaluate open orders
      for (let i = 0; i < updatedOrders.length; i++) {
        const order = updatedOrders[i];
        if (order.status !== 'OPEN') continue;
        if (order.instrumentId !== currentInst && order.symbol !== prev.selectedSymbol) continue;

        let shouldFill = false;
        if (order.type === 'LIMIT') {
          if (order.side === 'BUY' && lowPrice <= order.price) shouldFill = true;
          if (order.side === 'SELL' && highPrice >= order.price) shouldFill = true;
        } else if (order.type === 'STOP') {
          if (order.side === 'BUY' && highPrice >= order.price) shouldFill = true;
          if (order.side === 'SELL' && lowPrice <= order.price) shouldFill = true;
        }

        if (shouldFill) {
          ordersChanged = true;
          updatedOrders[i] = {
            ...order,
            status: 'FILLED',
            filledAtMs: now,
            fillPrice: order.price,
          };
          const inst = prev.instruments.find((ins) => ins.id === order.instrumentId || ins.symbol === order.symbol);
          const mult = order.multiplier ?? getInstrumentMultiplier(inst, order.symbol);
          const pnl =
            order.side === 'BUY'
              ? (closePrice - order.price) * order.qty * mult
              : (order.price - closePrice) * order.qty * mult;
          const pnlPct =
            order.price > 0
              ? (((order.side === 'BUY' ? closePrice - order.price : order.price - closePrice) / order.price) * 100)
              : 0;

          remainingPositions.push({
            id: `pos-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            instrumentId: order.instrumentId,
            symbol: order.symbol,
            side: order.side,
            qty: order.qty,
            entryPrice: order.price,
            entryTimeMs: now,
            stopLoss: order.stopLoss ?? null,
            takeProfit: order.takeProfit ?? null,
            currentPrice: closePrice,
            unrealizedPnl: pnl,
            unrealizedPnlPercent: pnlPct,
            multiplier: mult,
            isReplay: order.isReplay ?? prev.isReplayActive,
          });
          positionsChanged = true;
        }
      }

      // 2. Evaluate existing positions
      for (const pos of prev.paperPositions) {
        if (pos.instrumentId !== currentInst && pos.symbol !== prev.selectedSymbol) {
          remainingPositions.push(pos);
          continue;
        }

        const inst = prev.instruments.find((ins) => ins.id === pos.instrumentId || ins.symbol === pos.symbol);
        const mult = pos.multiplier ?? getInstrumentMultiplier(inst, pos.symbol);

        let closedReason: 'STOP_LOSS' | 'TAKE_PROFIT' | null = null;
        let exitPrice = closePrice;

        if (pos.side === 'BUY') {
          if (pos.stopLoss && lowPrice <= pos.stopLoss) {
            closedReason = 'STOP_LOSS';
            exitPrice = pos.stopLoss;
          } else if (pos.takeProfit && highPrice >= pos.takeProfit) {
            closedReason = 'TAKE_PROFIT';
            exitPrice = pos.takeProfit;
          }
        } else {
          if (pos.stopLoss && highPrice >= pos.stopLoss) {
            closedReason = 'STOP_LOSS';
            exitPrice = pos.stopLoss;
          } else if (pos.takeProfit && lowPrice <= pos.takeProfit) {
            closedReason = 'TAKE_PROFIT';
            exitPrice = pos.takeProfit;
          }
        }

        if (closedReason) {
          positionsChanged = true;
          const pnl =
            pos.side === 'BUY'
              ? (exitPrice - pos.entryPrice) * pos.qty * mult
              : (pos.entryPrice - exitPrice) * pos.qty * mult;
          const pnlPct =
            pos.entryPrice > 0
              ? (((pos.side === 'BUY' ? exitPrice - pos.entryPrice : pos.entryPrice - exitPrice) / pos.entryPrice) * 100)
              : 0;
          accountBalance += pnl;

          newHistory.push({
            id: `trd-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            instrumentId: pos.instrumentId,
            symbol: pos.symbol,
            side: pos.side,
            qty: pos.qty,
            entryPrice: pos.entryPrice,
            exitPrice,
            entryTimeMs: pos.entryTimeMs,
            exitTimeMs: now,
            realizedPnl: pnl,
            realizedPnlPercent: pnlPct,
            reason: closedReason,
            multiplier: mult,
            isReplay: pos.isReplay ?? prev.isReplayActive,
          });
        } else {
          const pnl =
            pos.side === 'BUY'
              ? (closePrice - pos.entryPrice) * pos.qty * mult
              : (pos.entryPrice - closePrice) * pos.qty * mult;
          const pnlPct =
            pos.entryPrice > 0
              ? (((pos.side === 'BUY' ? closePrice - pos.entryPrice : pos.entryPrice - closePrice) / pos.entryPrice) * 100)
              : 0;
          if (pos.currentPrice !== closePrice || pos.unrealizedPnl !== pnl || pos.multiplier !== mult) {
            positionsChanged = true;
          }
          remainingPositions.push({
            ...pos,
            currentPrice: closePrice,
            unrealizedPnl: pnl,
            unrealizedPnlPercent: pnlPct,
            multiplier: mult,
          });
        }
      }

      if (!positionsChanged && !ordersChanged && newHistory.length === 0) {
        return {};
      }

      const totalUnrealized = remainingPositions.reduce((acc, p) => acc + p.unrealizedPnl, 0);
      const nextHistory =
        newHistory.length > 0 ? [...newHistory, ...prev.paperTradeHistory] : prev.paperTradeHistory;
      const nextAccount: PaperAccount = {
        ...prev.paperAccount,
        balance: accountBalance,
        equity: accountBalance + totalUnrealized,
      };

      persistPaperTrading(nextAccount, remainingPositions, updatedOrders, nextHistory);

      return {
        paperPositions: remainingPositions,
        paperOrders: updatedOrders,
        paperTradeHistory: nextHistory,
        paperAccount: nextAccount,
      };
    }),
  setCrosshairData: (crosshairData) => set({ crosshairData }),
  setChartVisiblePriceRange: (next) =>
    set((prev) => {
      const curr = prev.chartVisiblePriceRange;
      if (!next) {
        return curr === null && prev.chartPriceCoordinateSnapshot === null
          ? prev
          : { chartVisiblePriceRange: null, chartPriceCoordinateSnapshot: null };
      }
      const normId = next.instrumentId.trim().toUpperCase();
      if (
        curr &&
        curr.instrumentId === normId &&
        curr.inverted === next.inverted &&
        Number.isFinite(curr.minPrice) &&
        Number.isFinite(curr.maxPrice)
      ) {
        const eps = Math.max(1e-9, Math.abs(next.maxPrice - next.minPrice) * 1e-5);
        if (
          Math.abs(curr.minPrice - next.minPrice) <= eps &&
          Math.abs(curr.maxPrice - next.maxPrice) <= eps
        ) {
          return prev;
        }
      }
      const prevSnap = prev.chartPriceCoordinateSnapshot;
      const syncedSnap =
        prevSnap && prevSnap.instrumentId === normId
          ? {
              ...prevSnap,
              minPrice: next.minPrice,
              maxPrice: next.maxPrice,
              inverted: next.inverted,
              revision: prevSnap.revision + 1,
            }
          : prevSnap;
      return {
        chartVisiblePriceRange: {
          instrumentId: normId,
          minPrice: next.minPrice,
          maxPrice: next.maxPrice,
          inverted: next.inverted,
        },
        chartPriceCoordinateSnapshot: syncedSnap,
      };
    }),
  setChartPriceCoordinateSnapshot: (next) =>
    set((prev) => {
      const curr = prev.chartPriceCoordinateSnapshot;
      if (!next) {
        return curr === null && prev.chartVisiblePriceRange === null
          ? prev
          : { chartPriceCoordinateSnapshot: null, chartVisiblePriceRange: null };
      }
      const normId = next.instrumentId.trim().toUpperCase();
      const normalized: PriceCoordinateSnapshot = {
        ...next,
        instrumentId: normId,
        revision: (curr?.revision ?? 0) + 1,
      };
      if (snapshotsNearlyEqual(curr, normalized)) {
        return prev;
      }
      return {
        chartPriceCoordinateSnapshot: normalized,
        chartVisiblePriceRange: {
          instrumentId: normId,
          minPrice: normalized.minPrice,
          maxPrice: normalized.maxPrice,
          inverted: normalized.inverted,
        },
      };
    }),
  setChartVisibleLogicalRange: (range, seriesKey) =>
    set((state) => {
      const sanitizedRange =
        range && Number.isFinite(range.from) && Number.isFinite(range.to) && range.to > range.from
          ? { from: Number(range.from), to: Number(range.to) }
          : null;
      if (!seriesKey) {
        return { chartVisibleLogicalRange: sanitizedRange };
      }
      const updatedRanges = { ...state.savedLogicalRanges };
      if (sanitizedRange && sanitizedRange.to - sanitizedRange.from >= 5) {
        updatedRanges[seriesKey] = sanitizedRange;
      }
      return {
        chartVisibleLogicalRange: sanitizedRange,
        savedLogicalRanges: updatedRanges,
      };
    }),
  updateChartSettings: (partial) =>
    set((prev) => ({
      chartSettings: sanitizeChartSettings(partial, prev.chartSettings),
    })),
  resetChartSettings: () =>
    set({
      chartSettings: { ...DEFAULT_CHART_SETTINGS },
    }),
  updateFootprintSettings: (partial) =>
    set((prev) => ({
      footprintSettings: sanitizeFootprintSettings(partial, prev.footprintSettings),
    })),
  resetFootprintSettings: () =>
    set({
      footprintSettings: { ...DEFAULT_FOOTPRINT_SETTINGS },
    }),
  toggleFootprintMode: () =>
    set((prev) => {
      if (prev.activeChartType === 'footprint' || prev.activeChartType === 'footprint-inner') {
        return {
          activeChartType: 'candlestick',
          crosshairData: null,
        };
      }
      return {
        activeChartType: 'footprint',
        crosshairData: null,
      };
    }),
  updateVolumeProfileSettings: (partial) =>
    set((prev) => ({
      volumeProfileSettings: { ...prev.volumeProfileSettings, ...partial },
    })),
  toggleVolumeProfile: () =>
    set((prev) => ({
      volumeProfileSettings: {
        ...prev.volumeProfileSettings,
        enabled: !prev.volumeProfileSettings.enabled,
      },
    })),
  updateFRVPSettings: (partial) =>
    set((prev) => ({
      frvpSettings: { ...prev.frvpSettings, ...partial },
    })),
  toggleFRVP: () =>
    set((prev) => ({
      frvpSettings: {
        ...prev.frvpSettings,
        enabled: !prev.frvpSettings.enabled,
      },
    })),
  updateSVPSettings: (partial) =>
    set((prev) => ({
      svpSettings: { ...prev.svpSettings, ...partial },
    })),
  toggleSVP: () =>
    set((prev) => ({
      svpSettings: {
        ...prev.svpSettings,
        enabled: !prev.svpSettings.enabled,
      },
    })),
  updatePVPSettings: (partial) =>
    set((prev) => ({
      pvpSettings: { ...prev.pvpSettings, ...partial },
    })),
  togglePVP: () =>
    set((prev) => ({
      pvpSettings: {
        ...prev.pvpSettings,
        enabled: !prev.pvpSettings.enabled,
      },
    })),
  updateAVPSettings: (partial) =>
    set((prev) => ({
      avpSettings: { ...prev.avpSettings, ...partial },
    })),
  toggleAVP: () =>
    set((prev) => ({
      avpSettings: {
        ...prev.avpSettings,
        enabled: !prev.avpSettings.enabled,
      },
    })),
  updateADPSettings: (partial) =>
    set((prev) => ({
      adpSettings: { ...prev.adpSettings, ...partial },
    })),
  updateFRDPSettings: (partial) =>
    set((prev) => ({
      frdpSettings: { ...prev.frdpSettings, ...partial },
    })),
  openDeltaProfileSettingsModal: (target = 'adp', drawingId = null) =>
    set({
      isDeltaProfileSettingsModalOpen: true,
      deltaProfileSettingsModalTarget: target,
      selectedDeltaProfileDrawingId: drawingId,
    }),
  closeDeltaProfileSettingsModal: () =>
    set({
      isDeltaProfileSettingsModalOpen: false,
      selectedDeltaProfileDrawingId: null,
    }),
  openFRVPSettingsModal: (target = 'frvp') =>
    set({
      isFRVPSettingsModalOpen: true,
      frvpSettingsModalTarget: target,
    }),
  closeFRVPSettingsModal: () =>
    set({
      isFRVPSettingsModalOpen: false,
    }),
  saveChartTemplate: (name) => {
    const clean = name.trim().slice(0, 48);
    if (!clean) return null;
    const now = new Date().toISOString();
    let createdOrUpdated: ChartSettingsTemplate | null = null;
    set((prev) => {
      const existing = prev.chartTemplates.find(
        (t) => t.name.toLowerCase() === clean.toLowerCase(),
      );
      if (existing) {
        createdOrUpdated = {
          ...existing,
          name: clean,
          settings: sanitizeChartSettings(prev.chartSettings, DEFAULT_CHART_SETTINGS),
          updatedAt: now,
        };
        return {
          chartTemplates: prev.chartTemplates.map((t) =>
            t.id === existing.id ? createdOrUpdated! : t,
          ),
        };
      }
      createdOrUpdated = {
        id: `tpl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        name: clean,
        settings: sanitizeChartSettings(prev.chartSettings, DEFAULT_CHART_SETTINGS),
        createdAt: now,
        updatedAt: now,
      };
      return {
        chartTemplates: [createdOrUpdated, ...prev.chartTemplates].slice(0, 25),
      };
    });
    return createdOrUpdated;
  },
  applyChartTemplate: (templateId) => {
    let applied: ChartSettings | null = null;
    set((prev) => {
      const found = prev.chartTemplates.find((t) => t.id === templateId);
      if (!found) return prev;
      applied = sanitizeChartSettings(found.settings, DEFAULT_CHART_SETTINGS);
      return { chartSettings: applied };
    });
    return applied;
  },
  renameChartTemplate: (templateId, name) =>
    set((prev) => {
      const clean = name.trim().slice(0, 48);
      if (!clean) return prev;
      const now = new Date().toISOString();
      return {
        chartTemplates: prev.chartTemplates.map((t) =>
          t.id === templateId ? { ...t, name: clean, updatedAt: now } : t,
        ),
      };
    }),
  deleteChartTemplate: (templateId) =>
    set((prev) => ({
      chartTemplates: prev.chartTemplates.filter((t) => t.id !== templateId),
    })),
  setSettingsModalOpen: (isSettingsModalOpen, section = null) =>
    set({
      isSettingsModalOpen,
      settingsModalSection: isSettingsModalOpen ? section : null,
    }),
  setIndicatorsModalOpen: (isIndicatorsModalOpen) => set({ isIndicatorsModalOpen }),
  openOptionChain: (underlying = 'BTC', provider?: string) =>
    set((prev) => ({
      isOptionChainOpen: true,
      optionChainUnderlying: underlying.toUpperCase().replace('USDT', '').replace('USD', ''),
      optionChainProvider: provider ? (provider.toUpperCase().includes('COINDCX') ? 'COINDCX' : 'BINANCE') : prev.optionChainProvider,
    })),
  closeOptionChain: () => set({ isOptionChainOpen: false }),
  setOptionChainUnderlying: (underlying) =>
    set({ optionChainUnderlying: underlying.toUpperCase().replace('USDT', '') }),
  setOptionChainExpiry: (expiry) => set({ optionChainExpiry: expiry }),
  setOptionChainProvider: (provider) => set({ optionChainProvider: provider }),
  setExnessSettingsModalOpen: (isExnessSettingsModalOpen) => set({ isExnessSettingsModalOpen }),
  setFyersSettingsModalOpen: (isFyersSettingsModalOpen) => set({ isFyersSettingsModalOpen }),
  setSamcoSettingsModalOpen: (isSamcoSettingsModalOpen) => set({ isSamcoSettingsModalOpen }),
  setSymbolSearchModalOpen: (isSymbolSearchModalOpen) => set({ isSymbolSearchModalOpen }),
  openHeaderSearch: (targetWatchlistId = null) =>
    set({
      isHeaderSearchOpen: true,
      headerSearchTargetWatchlistId: targetWatchlistId,
    }),
  closeHeaderSearch: () =>
    set({
      isHeaderSearchOpen: false,
      headerSearchTargetWatchlistId: null,
    }),
  setStreamStatus: (streamState, streamChannel = null, streamError = null) =>
    set((prev) => ({
      streamState,
      streamChannel: streamChannel !== undefined ? streamChannel : prev.streamChannel,
      streamError,
    })),
  recordLiveCandleUpdate: (candle) => {
    set((prev) => {
      const key = candle.instrumentId ?? prev.selectedInstrumentId ?? prev.selectedSymbol;
      const snap = key ? buildTickerSnapshot(key, candle) : null;
      return {
        latestLiveCandle: candle,
        liveUpdatesCount: prev.liveUpdatesCount + 1,
        tickerSnapshots: snap
          ? { ...prev.tickerSnapshots, [key]: snap }
          : prev.tickerSnapshots,
      };
    });
    // Immediately evaluate price alerts for this candle
    const targetKey = candle.instrumentId || candle.symbol;
    if (targetKey && candle.close > 0) {
      useAppStore.getState().evaluatePriceAlerts(targetKey, candle.close);
      useAppStore.getState().evaluatePaperOrdersAndPositions(candle, candle.openTimeMs);
    }
  },
  setTickerSnapshot: (key, snapshot) => {
    set((prev) => ({
      tickerSnapshots: {
        ...prev.tickerSnapshots,
        [key]: snapshot,
      },
    }));
    // Also evaluate price alerts and paper orders/positions for watchlist ticker updates
    if (snapshot.lastPrice > 0) {
      useAppStore.getState().evaluatePriceAlerts(key, snapshot.lastPrice);
      useAppStore.getState().evaluatePaperOrdersAndPositions(snapshot.lastPrice, snapshot.updatedAtMs);
    }
  },
  setBatchTickerSnapshots: (batch) => {
    set((prev) => ({
      tickerSnapshots: {
        ...prev.tickerSnapshots,
        ...batch,
      },
    }));
    const state = useAppStore.getState();
    for (const [key, snap] of Object.entries(batch)) {
      if (snap.lastPrice > 0) {
        state.evaluatePriceAlerts(key, snap.lastPrice);
      }
    }
  },
  setWorkspaceLayout: (partial) =>
    set((prev) => {
      const nextLayout = sanitizeWorkspaceLayout(partial, prev.workspaceLayout);
      return {
        workspaceLayout: nextLayout,
        multiChartLayout: nextLayout.multiChartLayout || prev.multiChartLayout,
      };
    }),
  setMultiChartLayout: (layout) => {
    set((prev) => {
      let nextTabs = [...prev.chartTabs];
      if ((layout === '2h' || layout === '2v') && nextTabs.length < 2) {
        const first = nextTabs[0];
        const newTab: ChartTabItem = {
          id: `tab-${Date.now()}-2`,
          title: first ? `${first.symbol} · 1h` : 'ETHUSDT · 1h',
          instrumentId: first ? first.instrumentId : 'COINDCX:SPOT:ETHUSDT',
          symbol: first ? first.symbol : 'ETHUSDT',
          timeframe: first?.timeframe === '1h' ? '15m' : '1h',
          chartType: first ? first.chartType : 'candlestick',
        };
        nextTabs.push(newTab);
      } else if (layout === '4x' && nextTabs.length < 4) {
        const defaultConfigs: Array<{ symbol: string; id: string; tf: Timeframe }> = [
          { symbol: 'BTCUSDT', id: 'COINDCX:SPOT:BTCUSDT', tf: '15m' },
          { symbol: 'ETHUSDT', id: 'COINDCX:SPOT:ETHUSDT', tf: '1h' },
          { symbol: 'SOLUSDT', id: 'COINDCX:SPOT:SOLUSDT', tf: '4h' },
          { symbol: 'CADCHF', id: 'EXNESS:FOREX:CADCHF', tf: '30m' },
        ];
        while (nextTabs.length < 4) {
          const cfg = defaultConfigs[nextTabs.length] || defaultConfigs[0];
          const newTab: ChartTabItem = {
            id: `tab-${Date.now()}-${nextTabs.length + 1}`,
            title: `${cfg.symbol} · ${cfg.tf}`,
            instrumentId: cfg.id,
            symbol: cfg.symbol,
            timeframe: cfg.tf,
            chartType: 'candlestick',
          };
          nextTabs.push(newTab);
        }
      }

      const nextLayout: WorkspaceLayoutSettings = {
        ...prev.workspaceLayout,
        multiChartLayout: layout,
      };

      persistChartTabs(nextTabs, prev.activeTabId);

      return {
        multiChartLayout: layout,
        chartTabs: nextTabs,
        workspaceLayout: nextLayout,
      };
    });
  },
  setWatchlistWidth: (width) =>
    set((prev) => ({
      workspaceLayout: sanitizeWorkspaceLayout(
        { watchlistWidth: width },
        prev.workspaceLayout,
      ),
    })),
  toggleWatchlistCollapsed: () =>
    set((prev) => ({
      workspaceLayout: {
        ...prev.workspaceLayout,
        watchlistCollapsed: !prev.workspaceLayout.watchlistCollapsed,
      },
    })),
  setLeftPanelWidth: (width) =>
    set((prev) => ({
      workspaceLayout: sanitizeWorkspaceLayout(
        { leftPanelWidth: width },
        prev.workspaceLayout,
      ),
    })),
  toggleLeftPanelCollapsed: () =>
    set((prev) => ({
      workspaceLayout: {
        ...prev.workspaceLayout,
        leftPanelCollapsed: !prev.workspaceLayout.leftPanelCollapsed,
      },
    })),

  setAuthChecking: (checking) =>
    set({
      authState: checking ? 'CHECKING' : 'UNAUTHENTICATED',
    }),

  applyWorkspaceFromServer: (workspace) =>
    set((prev) => {
      const ws = workspace;
      const profileRaw = workspace?.workspace_profile?.value ?? null;
      const chartRaw = workspace?.chart_settings?.value ?? null;
      const layoutRaw = workspace?.workspace_layout?.value ?? null;
      const drawingsObj = workspace?.chart_drawings?.value as
        | { drawings?: unknown; toolDefaults?: unknown; templates?: unknown }
        | undefined;
      const drawingsRaw = drawingsObj?.drawings ?? null;
      const drawingDefaultsRaw = drawingsObj?.toolDefaults ?? null;
      const drawingTemplatesRaw = drawingsObj?.templates ?? null;
      const templatesRaw =
        (workspace?.chart_templates?.value as { templates?: unknown } | undefined)?.templates ?? null;
      const profile = sanitizeUserWorkspacePreferences(profileRaw);
      const chartSettings = {
        ...sanitizeChartSettings(
          chartRaw as Partial<Record<keyof ChartSettings, unknown>>,
          DEFAULT_CHART_SETTINGS,
        ),
        showVolume: false,
      };
      const workspaceLayout = sanitizeWorkspaceLayout(
        layoutRaw as Partial<Record<keyof WorkspaceLayoutSettings, unknown>>,
        DEFAULT_WORKSPACE_LAYOUT,
      );
      const matchingInst =
        prev.instruments.find((i) => i.id === profile.selectedInstrumentId) ||
        prev.instruments.find((i) => i.symbol === profile.selectedSymbol);
      return {
        appTheme: profile.theme,
        watchlists: profile.watchlists,
        activeWatchlistId: profile.activeWatchlistId,
        watchlistViewPrefs: sanitizeWatchlistViewPrefs(profile.watchlistViewPrefs, DEFAULT_WATCHLIST_VIEW_PREFS),
        selectedExchange: profile.selectedExchange,
        categoryFilter: profile.categoryFilter,
        selectedInstrumentId: matchingInst?.id ?? profile.selectedInstrumentId,
        selectedSymbol: matchingInst?.symbol ?? profile.selectedSymbol,
        rightDockTab: profile.rightDockTab,
        activeChartType: profile.activeChartType,
        favoriteChartTypes: profile.favoriteChartTypes,
        activeTimeframe: profile.activeTimeframe,
        favoriteTimeframes: profile.favoriteTimeframes,
        customTimeframes: profile.customTimeframes,
        favoriteDrawingTools: profile.favoriteDrawingTools,
        activeDrawingTool: profile.activeDrawingTool,
        magnetEnabled: Boolean(profile.magnetEnabled),
        drawingsLocked: Boolean(profile.drawingsLocked),
        drawingsHidden: Boolean(profile.drawingsHidden),
        drawings: sanitizeUserDrawings(drawingsRaw),
        drawingToolDefaults: sanitizeDrawingToolDefaults(drawingDefaultsRaw),
        drawingTemplates: sanitizeDrawingTemplates(drawingTemplatesRaw),
        selectedDrawingId: null,
        editingDrawingId: null,
        indicators: profile.indicators,
        chartSettings,
        footprintSettings: profile.footprintSettings ?? { ...DEFAULT_FOOTPRINT_SETTINGS },
        volumeProfileSettings: profile.volumeProfileSettings ?? { ...DEFAULT_VOLUME_PROFILE_SETTINGS },
        frvpSettings: profile.frvpSettings ?? { ...DEFAULT_FRVP_SETTINGS },
        svpSettings: profile.svpSettings ?? { ...DEFAULT_SVP_SETTINGS },
        pvpSettings: profile.pvpSettings ?? { ...DEFAULT_PVP_SETTINGS },
        avpSettings: profile.avpSettings ?? { ...DEFAULT_AVP_SETTINGS },
        isFRVPSettingsModalOpen: false,
        frvpSettingsModalTarget: 'frvp',
        chartVisibleLogicalRange: profile.chartVisibleLogicalRange ?? null,
        savedLogicalRanges: {
          ...profile.savedLogicalRanges,
          ...(((ws?.chart_logical_range?.value as { savedLogicalRanges?: Record<string, { from: number; to: number }> } | undefined)?.savedLogicalRanges) ?? {}),
        },
        chartTemplates: sanitizeChartTemplates(templatesRaw),
        workspaceLayout,
        candles: [],
        dataGaps: [],
        candleCoverage: null,
        candleLoadError: null,
        crosshairData: null,
        latestLiveCandle: null,
        liveUpdatesCount: 0,
      };
    }),

  setAuthenticatedSession: (session) =>
    set((prev) => {
      const ws = session.workspace ?? {};
      const profile = sanitizeUserWorkspacePreferences(ws.workspace_profile?.value ?? null);
      const drawingsObj = ws.chart_drawings?.value as
        | { drawings?: unknown; toolDefaults?: unknown; templates?: unknown }
        | undefined;
      const drawingsRaw = drawingsObj?.drawings ?? null;
      const drawingDefaultsRaw = drawingsObj?.toolDefaults ?? null;
      const drawingTemplatesRaw = drawingsObj?.templates ?? null;
      const templatesRaw =
        (ws.chart_templates?.value as { templates?: unknown } | undefined)?.templates ?? null;
      const chartSettings = {
        ...sanitizeChartSettings(
          (ws.chart_settings?.value ?? null) as Partial<Record<keyof ChartSettings, unknown>>,
          DEFAULT_CHART_SETTINGS,
        ),
        showVolume: false,
      };
      const workspaceLayout = sanitizeWorkspaceLayout(
        (ws.workspace_layout?.value ?? null) as Partial<Record<keyof WorkspaceLayoutSettings, unknown>>,
        DEFAULT_WORKSPACE_LAYOUT,
      );
      const matchingInst =
        prev.instruments.find((i) => i.id === profile.selectedInstrumentId) ||
        prev.instruments.find((i) => i.symbol === profile.selectedSymbol);

      return {
        authState: 'AUTHENTICATED',
        currentUser: session.user ?? null,
        authRememberMe: Boolean(session.rememberMe),
        authSessionExpiresAt: session.expiresAt ?? null,
        legacyImportAvailable: Boolean(session.legacyImportAvailable),
        cloudSyncActive: Boolean(session.cloudSyncActive),
        appTheme: profile.theme,
        watchlists: profile.watchlists,
        activeWatchlistId: profile.activeWatchlistId,
        watchlistViewPrefs: sanitizeWatchlistViewPrefs(profile.watchlistViewPrefs, DEFAULT_WATCHLIST_VIEW_PREFS),
        selectedExchange: profile.selectedExchange,
        categoryFilter: profile.categoryFilter,
        selectedInstrumentId: matchingInst?.id ?? profile.selectedInstrumentId,
        selectedSymbol: matchingInst?.symbol ?? profile.selectedSymbol,
        rightDockTab: profile.rightDockTab,
        activeChartType: profile.activeChartType,
        favoriteChartTypes: profile.favoriteChartTypes,
        activeTimeframe: profile.activeTimeframe,
        favoriteTimeframes: profile.favoriteTimeframes,
        customTimeframes: profile.customTimeframes,
        favoriteDrawingTools: profile.favoriteDrawingTools,
        activeDrawingTool: profile.activeDrawingTool,
        magnetEnabled: Boolean(profile.magnetEnabled),
        drawingsLocked: Boolean(profile.drawingsLocked),
        drawingsHidden: Boolean(profile.drawingsHidden),
        drawings: sanitizeUserDrawings(drawingsRaw),
        drawingToolDefaults: sanitizeDrawingToolDefaults(drawingDefaultsRaw),
        drawingTemplates: sanitizeDrawingTemplates(drawingTemplatesRaw),
        selectedDrawingId: null,
        editingDrawingId: null,
        indicators: profile.indicators,
        chartSettings,
        footprintSettings: profile.footprintSettings ?? { ...DEFAULT_FOOTPRINT_SETTINGS },
        volumeProfileSettings: profile.volumeProfileSettings ?? { ...DEFAULT_VOLUME_PROFILE_SETTINGS },
        frvpSettings: profile.frvpSettings ?? { ...DEFAULT_FRVP_SETTINGS },
        svpSettings: profile.svpSettings ?? { ...DEFAULT_SVP_SETTINGS },
        pvpSettings: profile.pvpSettings ?? { ...DEFAULT_PVP_SETTINGS },
        avpSettings: profile.avpSettings ?? { ...DEFAULT_AVP_SETTINGS },
        isFRVPSettingsModalOpen: false,
        frvpSettingsModalTarget: 'frvp',
        chartVisibleLogicalRange: profile.chartVisibleLogicalRange ?? null,
        savedLogicalRanges: {
          ...profile.savedLogicalRanges,
          ...(((ws?.chart_logical_range?.value as { savedLogicalRanges?: Record<string, { from: number; to: number }> } | undefined)?.savedLogicalRanges) ?? {}),
        },
        chartTemplates: sanitizeChartTemplates(templatesRaw),
        workspaceLayout,
        candles: [],
        dataGaps: [],
        candleCoverage: null,
        candleLoadError: null,
        crosshairData: null,
        latestLiveCandle: null,
        liveUpdatesCount: 0,
        tickerSnapshots: {},
      };
    }),

  setLegacyImportAvailable: (legacyImportAvailable) => set({ legacyImportAvailable }),

  clearAuthSessionAndResetWorkspace: () =>
    set({
      authState: 'UNAUTHENTICATED',
      currentUser: null,
      authRememberMe: false,
      authSessionExpiresAt: null,
      legacyImportAvailable: false,
      cloudSyncActive: false,
      appTheme: DEFAULT_USER_WORKSPACE_PREFERENCES.theme,
      watchlists: DEFAULT_WATCHLISTS.map((w) => ({ ...w, symbols: [...w.symbols] })),
      activeWatchlistId: DEFAULT_USER_WORKSPACE_PREFERENCES.activeWatchlistId,
      watchlistViewPrefs: { ...DEFAULT_WATCHLIST_VIEW_PREFS },
      selectedExchange: DEFAULT_USER_WORKSPACE_PREFERENCES.selectedExchange,
      categoryFilter: DEFAULT_USER_WORKSPACE_PREFERENCES.categoryFilter,
      selectedInstrumentId: DEFAULT_USER_WORKSPACE_PREFERENCES.selectedInstrumentId,
      selectedSymbol: DEFAULT_USER_WORKSPACE_PREFERENCES.selectedSymbol,
      rightDockTab: DEFAULT_USER_WORKSPACE_PREFERENCES.rightDockTab,
      activeChartType: DEFAULT_USER_WORKSPACE_PREFERENCES.activeChartType,
      isCandleVisible: true,
      favoriteChartTypes: [...DEFAULT_USER_WORKSPACE_PREFERENCES.favoriteChartTypes],
      activeTimeframe: DEFAULT_USER_WORKSPACE_PREFERENCES.activeTimeframe,
      favoriteTimeframes: [...DEFAULT_USER_WORKSPACE_PREFERENCES.favoriteTimeframes],
      customTimeframes: [],
      favoriteDrawingTools: [...DEFAULT_USER_WORKSPACE_PREFERENCES.favoriteDrawingTools],
      activeDrawingTool: DEFAULT_USER_WORKSPACE_PREFERENCES.activeDrawingTool,
      magnetEnabled: false,
      drawingsLocked: false,
      drawingsHidden: false,
      drawings: [],
      drawingsHistory: [],
      drawingsFuture: [],
      drawingToolDefaults: {},
      drawingTemplates: [],
      selectedDrawingId: null,
      editingDrawingId: null,
      indicators: DEFAULT_INDICATORS.map((ind) => ({ ...ind, params: { ...ind.params } })),
      selectedIndicatorId: null,
      chartSettings: { ...DEFAULT_CHART_SETTINGS },
      footprintSettings: { ...DEFAULT_FOOTPRINT_SETTINGS },
      volumeProfileSettings: { ...DEFAULT_VOLUME_PROFILE_SETTINGS },
  frvpSettings: { ...DEFAULT_FRVP_SETTINGS },
  svpSettings: { ...DEFAULT_SVP_SETTINGS },
  pvpSettings: { ...DEFAULT_PVP_SETTINGS },
  avpSettings: { ...DEFAULT_AVP_SETTINGS },
  adpSettings: { ...DEFAULT_ADP_SETTINGS },
  frdpSettings: { ...DEFAULT_FRDP_SETTINGS },
  isFRVPSettingsModalOpen: false,
  frvpSettingsModalTarget: 'frvp',
  isDeltaProfileSettingsModalOpen: false,
  deltaProfileSettingsModalTarget: 'adp',
  selectedDeltaProfileDrawingId: null,
      chartTemplates: [],
      workspaceLayout: { ...DEFAULT_WORKSPACE_LAYOUT },
  multiChartLayout: '1x',
      candles: [],
      dataGaps: [],
      candleCoverage: null,
      candleLoadError: null,
      crosshairData: null,
      chartVisiblePriceRange: null,
      chartVisibleLogicalRange: null,
      savedLogicalRanges: {},
      chartPriceCoordinateSnapshot: null,
      isSettingsModalOpen: false,
      isIndicatorsModalOpen: false,
      isExnessSettingsModalOpen: false,
      isFyersSettingsModalOpen: false,
      isSamcoSettingsModalOpen: false,
      settingsModalSection: null,
      isHeaderSearchOpen: false,
      headerSearchTargetWatchlistId: null,
      streamState: 'DISCONNECTED',
      streamChannel: null,
      streamError: null,
      liveUpdatesCount: 0,
      latestLiveCandle: null,
      tickerSnapshots: {},
    }),

  setAppTheme: (appTheme) => set({ appTheme }),
  setRightDockTab: (rightDockTab) => set({ rightDockTab }),
  setSelectedExchange: (selectedExchange) =>
    set((prev) => {
      const allowed = getCategoryTabsForExchange(selectedExchange).map((t) => t.id);
      const categoryFilter = allowed.includes(prev.categoryFilter) ? prev.categoryFilter : 'ALL';
      return { selectedExchange, categoryFilter };
    }),
  setActiveWatchlistId: (activeWatchlistId) => set({ activeWatchlistId }),
  updateWatchlistViewPrefs: (partial) =>
    set((prev) => ({
      watchlistViewPrefs: sanitizeWatchlistViewPrefs(
        { ...prev.watchlistViewPrefs, ...partial },
        prev.watchlistViewPrefs,
      ),
    })),
  createUserWatchlist: (name, initialSymbols = []) =>
    set((prev) => {
      const clean = name.trim().slice(0, 40);
      if (!clean) return prev;
      const id = `wl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      return {
        watchlists: [...prev.watchlists, { id, name: clean, symbols: [...initialSymbols] }],
        activeWatchlistId: id,
      };
    }),
  renameUserWatchlist: (watchlistId, name) =>
    set((prev) => {
      const clean = name.trim().slice(0, 40);
      if (!clean) return prev;
      return {
        watchlists: prev.watchlists.map((wl) =>
          wl.id === watchlistId ? { ...wl, name: clean } : wl,
        ),
      };
    }),
  deleteUserWatchlist: (watchlistId) =>
    set((prev) => {
      if (prev.watchlists.length <= 1) return prev;
      const remaining = prev.watchlists.filter((wl) => wl.id !== watchlistId);
      const nextActive =
        prev.activeWatchlistId === watchlistId
          ? remaining[0]?.id ?? DEFAULT_WATCHLISTS[0].id
          : prev.activeWatchlistId;
      return {
        watchlists: remaining,
        activeWatchlistId: nextActive,
      };
    }),
  addSymbolToWatchlist: (watchlistId, instrumentId) =>
    set((prev) => ({
      watchlists: prev.watchlists.map((wl) => {
        if (wl.id !== watchlistId || wl.symbols.includes(instrumentId)) {
          return wl;
        }
        return {
          ...wl,
          symbols: [...wl.symbols, instrumentId],
        };
      }),
    })),
  removeSymbolFromWatchlist: (watchlistId, instrumentId) =>
    set((prev) => ({
      watchlists: prev.watchlists.map((wl) => {
        if (wl.id !== watchlistId) return wl;
        return {
          ...wl,
          symbols: wl.symbols.filter((s) => s !== instrumentId),
        };
      }),
    })),
  toggleSymbolInWatchlist: (watchlistId, instrumentId) =>
    set((prev) => ({
      watchlists: prev.watchlists.map((wl) => {
        if (wl.id !== watchlistId) return wl;
        const exists = wl.symbols.includes(instrumentId);
        return {
          ...wl,
          symbols: exists
            ? wl.symbols.filter((s) => s !== instrumentId)
            : [...wl.symbols, instrumentId],
        };
      }),
    })),
  reorderSymbolInWatchlist: (watchlistId, fromIndex, toIndex) =>
    set((prev) => ({
      watchlists: prev.watchlists.map((wl) => {
        if (wl.id !== watchlistId) return wl;
        if (
          fromIndex === toIndex ||
          fromIndex < 0 ||
          toIndex < 0 ||
          fromIndex >= wl.symbols.length ||
          toIndex >= wl.symbols.length
        ) {
          return wl;
        }
        const next = [...wl.symbols];
        const [moved] = next.splice(fromIndex, 1);
        next.splice(toIndex, 0, moved);
        return { ...wl, symbols: next };
      }),
    })),
  moveSymbolInWatchlist: (watchlistId, instrumentId, direction) =>
    set((prev) => ({
      watchlists: prev.watchlists.map((wl) => {
        if (wl.id !== watchlistId) return wl;
        const idx = wl.symbols.indexOf(instrumentId);
        if (idx === -1) return wl;
        const swapWith = direction === 'up' ? idx - 1 : idx + 1;
        if (swapWith < 0 || swapWith >= wl.symbols.length) return wl;
        const next = [...wl.symbols];
        [next[idx], next[swapWith]] = [next[swapWith], next[idx]];
        return { ...wl, symbols: next };
      }),
    })),
  toggleFavoriteTimeframe: (tf) =>
    set((prev) => ({
      favoriteTimeframes: sortTimeframesAscending(
        prev.favoriteTimeframes.includes(tf)
          ? prev.favoriteTimeframes.filter((x) => x !== tf)
          : [...prev.favoriteTimeframes, tf],
      ),
    })),
  addCustomTimeframe: (tfLabel) =>
    set((prev) => {
      const parsed = parseTimeframeInput(tfLabel);
      const canonical = parsed?.canonical ?? '';
      if (!canonical || prev.customTimeframes.includes(canonical)) {
        return prev;
      }
      return {
        customTimeframes: sortTimeframesAscending([...prev.customTimeframes, canonical].slice(0, 12)),
      };
    }),
  removeCustomTimeframe: (tfLabel) =>
    set((prev) => ({
      customTimeframes: prev.customTimeframes.filter((t) => t !== tfLabel),
    })),
  toggleFavoriteChartType: (chartType) =>
    set((prev) => ({
      favoriteChartTypes: prev.favoriteChartTypes.includes(chartType)
        ? prev.favoriteChartTypes.filter((x) => x !== chartType)
        : [...prev.favoriteChartTypes, chartType],
    })),
  toggleFavoriteDrawingTool: (toolId) =>
    set((prev) => {
      const exists = prev.favoriteDrawingTools.includes(toolId);
      return {
        favoriteDrawingTools: exists
          ? prev.favoriteDrawingTools.filter((x) => x !== toolId)
          : [...prev.favoriteDrawingTools, toolId],
        ...(exists ? {} : { showFavoriteBar: true }),
      };
    }),
  toggleFavoriteIndicator: (id) =>
    set((prev) => {
      const exists = prev.favoriteIndicators.includes(id);
      const next = exists
        ? prev.favoriteIndicators.filter((x) => x !== id)
        : [...prev.favoriteIndicators, id];
      persistFavoriteIndicators(next);
      return { favoriteIndicators: next };
    }),
  toggleShowFavoriteBar: () => set((prev) => ({ showFavoriteBar: !prev.showFavoriteBar })),
  setShowFavoriteBar: (showFavoriteBar) => set({ showFavoriteBar }),
  setActiveDrawingTool: (activeDrawingTool) => set({ activeDrawingTool }),
  toggleMagnet: () => set((prev) => ({ magnetEnabled: !prev.magnetEnabled })),
  toggleDrawingsLocked: () => set((prev) => ({ drawingsLocked: !prev.drawingsLocked })),
  toggleDrawingsHidden: () => set((prev) => ({ drawingsHidden: !prev.drawingsHidden })),

  addChartTab: (partialTab) => {
    set((prev) => {
      const activeTab = prev.chartTabs.find((t) => t.id === prev.activeTabId);
      const symbol = partialTab?.symbol ?? activeTab?.symbol ?? prev.selectedSymbol ?? 'BTCUSDT';
      const instrumentId =
        partialTab?.instrumentId ?? activeTab?.instrumentId ?? prev.selectedInstrumentId ?? `COINDCX:SPOT:${symbol}`;
      const timeframe = partialTab?.timeframe ?? activeTab?.timeframe ?? prev.activeTimeframe ?? '1h';
      const chartType = partialTab?.chartType ?? activeTab?.chartType ?? prev.activeChartType ?? 'candlestick';

      const newId = `tab-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const newTab: ChartTabItem = {
        id: newId,
        title: partialTab?.title ?? `${symbol} · ${timeframe}`,
        instrumentId,
        symbol,
        timeframe,
        chartType,
      };

      const updatedTabs = [...prev.chartTabs, newTab];
      persistChartTabs(updatedTabs, newId);

      return {
        chartTabs: updatedTabs,
        activeTabId: newId,
        selectedInstrumentId: instrumentId,
        selectedSymbol: symbol,
        activeTimeframe: timeframe,
        activeChartType: chartType,
        candleLoadError: null,
        crosshairData: null,
        latestLiveCandle: null,
        chartVisiblePriceRange: null,
        chartVisibleLogicalRange: null,
        chartPriceCoordinateSnapshot: null,
      };
    });
  },

  closeChartTab: (tabId) => {
    set((prev) => {
      if (prev.chartTabs.length <= 1) {
        return prev; // keep at least one tab open
      }
      const closeIndex = prev.chartTabs.findIndex((t) => t.id === tabId);
      if (closeIndex === -1) return prev;

      const updatedTabs = prev.chartTabs.filter((t) => t.id !== tabId);
      let nextActiveId = prev.activeTabId;

      if (prev.activeTabId === tabId) {
        // Switch to the previous tab or first tab
        const nextActiveTab = updatedTabs[Math.max(0, closeIndex - 1)];
        nextActiveId = nextActiveTab.id;
        persistChartTabs(updatedTabs, nextActiveId);

        return {
          chartTabs: updatedTabs,
          activeTabId: nextActiveId,
          selectedInstrumentId: nextActiveTab.instrumentId,
          selectedSymbol: nextActiveTab.symbol,
          activeTimeframe: nextActiveTab.timeframe,
          activeChartType: nextActiveTab.chartType,
          candleLoadError: null,
          crosshairData: null,
          latestLiveCandle: null,
          chartVisiblePriceRange: null,
          chartVisibleLogicalRange: null,
          chartPriceCoordinateSnapshot: null,
        };
      }

      persistChartTabs(updatedTabs, nextActiveId);
      return {
        chartTabs: updatedTabs,
      };
    });
  },

  setActiveChartTab: (tabId) => {
    set((prev) => {
      if (prev.activeTabId === tabId) return prev;
      const targetTab = prev.chartTabs.find((t) => t.id === tabId);
      if (!targetTab) return prev;

      persistChartTabs(prev.chartTabs, tabId);
      return {
        activeTabId: tabId,
        selectedInstrumentId: targetTab.instrumentId,
        selectedSymbol: targetTab.symbol,
        activeTimeframe: targetTab.timeframe,
        activeChartType: targetTab.chartType,
        candleLoadError: null,
        crosshairData: null,
        latestLiveCandle: null,
        chartVisiblePriceRange: null,
        chartVisibleLogicalRange: null,
        chartPriceCoordinateSnapshot: null,
      };
    });
  },

  updateActiveTabInfo: (updates) => {
    set((prev) => {
      const updatedTabs = prev.chartTabs.map((t) =>
        t.id === prev.activeTabId
          ? {
              ...t,
              ...updates,
            }
          : t,
      );
      persistChartTabs(updatedTabs, prev.activeTabId);
      return { chartTabs: updatedTabs };
    });
  },

  openCreateAlertModal: (target) => {
    set((prev) => {
      const activeTab = prev.chartTabs.find((t) => t.id === prev.activeTabId);
      const symbol = target?.symbol ?? activeTab?.symbol ?? prev.selectedSymbol ?? 'BTCUSDT';
      const instrumentId =
        target?.instrumentId ?? activeTab?.instrumentId ?? prev.selectedInstrumentId ?? `COINDCX:SPOT:${symbol}`;
      const price =
        typeof target?.price === 'number' && Number.isFinite(target.price)
          ? target.price
          : prev.latestLiveCandle?.close ?? 0;

      return {
        isCreateAlertModalOpen: true,
        createAlertTarget: {
          symbol,
          instrumentId,
          price,
          drawingId: target?.drawingId,
        },
      };
    });
  },

  closeCreateAlertModal: () => {
    set({ isCreateAlertModalOpen: false, createAlertTarget: null });
  },

  addPriceAlert: (alertInput) => {
    const newAlert: PriceAlertItem = {
      id: alertInput.id || `alert-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      createdAtMs: Date.now(),
      ...alertInput,
      status: alertInput.status || 'ACTIVE',
      playSound: alertInput.playSound ?? true,
      showToast: alertInput.showToast ?? true,
      soundType: alertInput.soundType || 'thin',
    };

    set((prev) => {
      const updated = [newAlert, ...prev.alerts];
      persistPriceAlerts(updated);
      return {
        alerts: updated,
        isCreateAlertModalOpen: false,
        createAlertTarget: null,
      };
    });

    return newAlert;
  },

  updatePriceAlert: (id, updates) => {
    set((prev) => {
      const updated = prev.alerts.map((a) => (a.id === id ? { ...a, ...updates } : a));
      persistPriceAlerts(updated);
      return { alerts: updated };
    });
  },

  deletePriceAlert: (id) => {
    // Stop continuous alarm if this alert triggered it
    alertAudioManager.stopAlarm();
    set((prev) => {
      const updated = prev.alerts.filter((a) => a.id !== id);
      persistPriceAlerts(updated);
      return {
        alerts: updated,
        activeTriggeredAlertToast:
          prev.activeTriggeredAlertToast?.id === id ? null : prev.activeTriggeredAlertToast,
      };
    });
  },

  togglePriceAlertStatus: (id) => {
    set((prev) => {
      const updated: PriceAlertItem[] = prev.alerts.map((a) => {
        if (a.id !== id) return a;
        const nextStatus: 'ACTIVE' | 'DISABLED' = a.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE';
        return { ...a, status: nextStatus };
      });
      persistPriceAlerts(updated);
      return { alerts: updated };
    });
  },

  dismissAlertToast: () => {
    alertAudioManager.stopAlarm();
    set({ activeTriggeredAlertToast: null });
  },

  evaluatePriceAlerts: (instrumentId, currentPrice) => {
    if (!Number.isFinite(currentPrice) || currentPrice <= 0) return;
    const normInst = instrumentId.trim().toUpperCase();

    set((prev) => {
      let changed = false;
      let toastToTrigger: PriceAlertItem | null = null;

      const nextAlerts = prev.alerts.map((alert) => {
        const matchesSymbol =
          alert.instrumentId.toUpperCase() === normInst ||
          alert.symbol.toUpperCase() === normInst ||
          normInst.includes(alert.symbol.toUpperCase());

        if (!matchesSymbol || alert.status !== 'ACTIVE') {
          return alert;
        }

        const prevPrice = alert.lastEvaluatedPrice ?? currentPrice;
        const target = alert.targetPrice;
        let isTriggered = false;

        switch (alert.condition) {
          case 'crossing':
            isTriggered =
              (prevPrice < target && currentPrice >= target) ||
              (prevPrice > target && currentPrice <= target);
            break;
          case 'crossing_up':
            isTriggered = prevPrice < target && currentPrice >= target;
            break;
          case 'crossing_down':
            isTriggered = prevPrice > target && currentPrice <= target;
            break;
          case 'greater_than':
            isTriggered = currentPrice >= target;
            break;
          case 'less_than':
            isTriggered = currentPrice <= target;
            break;
        }

        if (isTriggered) {
          changed = true;
          const nextStatus = alert.triggerMode === 'once' ? 'TRIGGERED' : 'ACTIVE';
          const triggeredAlert: PriceAlertItem = {
            ...alert,
            status: nextStatus,
            triggeredAtMs: Date.now(),
            lastEvaluatedPrice: currentPrice,
          };
          if (!toastToTrigger) {
            toastToTrigger = triggeredAlert;
          }
          // Play continuous audio cue in background (up to 1 minute or until dismissed/removed)
          if (alert.playSound) {
            try {
              alertAudioManager.startContinuousAlarm(alert.soundType || 'bell', 60000);
            } catch {}
          }
          return triggeredAlert;
        }

        if (alert.lastEvaluatedPrice !== currentPrice) {
          changed = true;
          return { ...alert, lastEvaluatedPrice: currentPrice };
        }

        return alert;
      });

      if (!changed) return prev;
      persistPriceAlerts(nextAlerts);

      return {
        alerts: nextAlerts,
        activeTriggeredAlertToast: toastToTrigger ?? prev.activeTriggeredAlertToast,
      };
    });
  },

  pushDrawingsHistory: () =>
    set((prev) => ({
      drawingsHistory: [...prev.drawingsHistory, prev.drawings].slice(-50),
      drawingsFuture: [],
    })),
  undoDrawings: () =>
    set((prev) => {
      if (prev.drawingsHistory.length === 0) return prev;
      const history = [...prev.drawingsHistory];
      const previousDrawings = history.pop()!;
      const future = [prev.drawings, ...prev.drawingsFuture].slice(0, 50);
      const selectedStillExists = previousDrawings.some((d) => d.id === prev.selectedDrawingId);
      return {
        drawings: previousDrawings,
        drawingsHistory: history,
        drawingsFuture: future,
        selectedDrawingId: selectedStillExists ? prev.selectedDrawingId : null,
        editingDrawingId: null,
      };
    }),
  redoDrawings: () =>
    set((prev) => {
      if (prev.drawingsFuture.length === 0) return prev;
      const future = [...prev.drawingsFuture];
      const nextDrawings = future.shift()!;
      const history = [...prev.drawingsHistory, prev.drawings].slice(-50);
      const selectedStillExists = nextDrawings.some((d) => d.id === prev.selectedDrawingId);
      return {
        drawings: nextDrawings,
        drawingsHistory: history,
        drawingsFuture: future,
        selectedDrawingId: selectedStillExists ? prev.selectedDrawingId : null,
        editingDrawingId: null,
      };
    }),
  addDrawing: (drawing) =>
    set((prev) => ({
      drawingsHistory: [...prev.drawingsHistory, prev.drawings].slice(-50),
      drawingsFuture: [],
      drawings: [...prev.drawings, drawing],
      selectedDrawingId: drawing.id,
    })),
  setSelectedDrawingId: (selectedDrawingId) => set({ selectedDrawingId }),
  setEditingDrawingId: (editingDrawingId) => set({ editingDrawingId }),
  updateDrawing: (drawingId, points) =>
    set((prev) => ({
      drawings: prev.drawings.map((d) => (d.id === drawingId ? { ...d, points } : d)),
    })),
  updateDrawingObject: (drawingId, partial) =>
    set((prev) => {
      const target = prev.drawings.find((d) => d.id === drawingId);
      if (!target) return prev;
      return {
        drawingsHistory: [...prev.drawingsHistory, prev.drawings].slice(-50),
        drawingsFuture: [],
        drawings: prev.drawings.map((d) => {
          if (d.id !== drawingId) return d;
          const nextTool =
            partial.tool && ALLOWED_DRAWING_TOOLS.has(partial.tool) ? partial.tool : d.tool;
          return {
            ...d,
            ...sanitizeDrawingStyleSettings({ ...d, ...partial }, nextTool),
            tool: nextTool,
            ...(Array.isArray(partial.points) ? { points: partial.points } : {}),
          };
        }),
      };
    }),
  setDrawingToolDefault: (tool, settings) =>
    set((prev) => ({
      drawingToolDefaults: {
        ...prev.drawingToolDefaults,
        [tool]: sanitizeDrawingStyleSettings({ ...prev.drawingToolDefaults[tool], ...settings }, tool),
      },
    })),
  resetDrawingToolDefault: (tool) =>
    set((prev) => {
      const next = { ...prev.drawingToolDefaults };
      delete next[tool];
      return { drawingToolDefaults: next };
    }),
  saveDrawingTemplate: (tool, name, settings) =>
    set((prev) => {
      const cleanName = name.trim().slice(0, 48);
      if (!cleanName) return prev;
      const sanitized = sanitizeDrawingStyleSettings(settings, tool);
      const existing = prev.drawingTemplates.find(
        (t) => t.tool === tool && t.name.toLowerCase() === cleanName.toLowerCase(),
      );
      if (existing) {
        return {
          drawingTemplates: prev.drawingTemplates.map((t) =>
            t.id === existing.id
              ? { ...t, name: cleanName, settings: sanitized, updatedAtMs: Date.now() }
              : t,
          ),
        };
      }
      return {
        drawingTemplates: [
          ...prev.drawingTemplates,
          {
            id: `dtpl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            tool,
            name: cleanName,
            settings: sanitized,
            updatedAtMs: Date.now(),
          },
        ].slice(0, 60),
      };
    }),
  renameDrawingTemplate: (templateId, name) =>
    set((prev) => {
      const cleanName = name.trim().slice(0, 48);
      if (!cleanName) return prev;
      return {
        drawingTemplates: prev.drawingTemplates.map((t) =>
          t.id === templateId ? { ...t, name: cleanName, updatedAtMs: Date.now() } : t,
        ),
      };
    }),
  deleteDrawingTemplate: (templateId) =>
    set((prev) => ({
      drawingTemplates: prev.drawingTemplates.filter((t) => t.id !== templateId),
    })),
  removeDrawing: (drawingId) =>
    set((prev) => ({
      drawingsHistory: [...prev.drawingsHistory, prev.drawings].slice(-50),
      drawingsFuture: [],
      drawings: prev.drawings.filter((d) => d.id !== drawingId),
      selectedDrawingId: prev.selectedDrawingId === drawingId ? null : prev.selectedDrawingId,
      editingDrawingId: prev.editingDrawingId === drawingId ? null : prev.editingDrawingId,
    })),
  clearDrawings: (instrumentId) =>
    set((prev) => {
      const nextDrawings = instrumentId
        ? prev.drawings.filter((d) => d.instrumentId !== instrumentId)
        : [];
      if (nextDrawings.length === prev.drawings.length) return prev;
      return {
        drawingsHistory: [...prev.drawingsHistory, prev.drawings].slice(-50),
        drawingsFuture: [],
        drawings: nextDrawings,
        selectedDrawingId: null,
        editingDrawingId: null,
      };
    }),
  toggleIndicator: (indicatorId) =>
    set((prev) => ({
      indicators: prev.indicators.map((ind) =>
        ind.id === indicatorId ? { ...ind, enabled: !ind.enabled } : ind,
      ),
    })),
  setSelectedIndicatorId: (selectedIndicatorId) => set({ selectedIndicatorId }),
  setSelectedVolumeProfileId: (selectedVolumeProfileId) => set({ selectedVolumeProfileId }),
  removeSelectedVolumeProfile: (id) =>
    set((prev) => {
      if (id === 'vrvp') {
        return {
          volumeProfileSettings: { ...prev.volumeProfileSettings, enabled: false },
          selectedVolumeProfileId: null,
        };
      }
      if (id === 'svp') {
        return {
          svpSettings: { ...prev.svpSettings, enabled: false },
          selectedVolumeProfileId: null,
        };
      }
      if (id === 'pvp') {
        return {
          pvpSettings: { ...prev.pvpSettings, enabled: false },
          selectedVolumeProfileId: null,
        };
      }
      if (id === 'avp') {
        return {
          avpSettings: { ...prev.avpSettings, enabled: false },
          selectedVolumeProfileId: null,
        };
      }
      return { selectedVolumeProfileId: null };
    }),
  addIndicator: (typeId) =>
    set((prev) => {
      const meta = getIndicatorMeta(typeId);
      const id = `${typeId}-${Date.now().toString(36)}`;
      const periodText = meta.defaultParams.period ? ` (${meta.defaultParams.period})` : '';
      return {
        selectedIndicatorId: id,
        indicators: [
          ...prev.indicators,
          {
            id,
            typeId,
            name: `${meta.shortLabel}${periodText}`,
            enabled: true,
            params: { ...meta.defaultParams },
            color: meta.defaultColor,
          },
        ].slice(0, 12),
      };
    }),
  removeIndicator: (indicatorId) =>
    set((prev) => ({
      indicators: prev.indicators.filter((ind) => ind.id !== indicatorId),
      selectedIndicatorId:
        prev.selectedIndicatorId === indicatorId ? null : prev.selectedIndicatorId,
    })),
  clearAllIndicators: () => set({ indicators: [], selectedIndicatorId: null }),
  updateIndicatorParams: (indicatorId, params) =>
    set((prev) => ({
      indicators: prev.indicators.map((ind) => {
        if (ind.id !== indicatorId) return ind;
        const nextParams = { ...ind.params, ...params };
        const typeId = ind.typeId ?? inferIndicatorTypeId(ind.id, ind.typeId);
        const meta = getIndicatorMeta(typeId);
        const periodLabel = nextParams.period ? ` (${nextParams.period})` : '';
        return {
          ...ind,
          params: nextParams,
          name: `${meta.shortLabel}${periodLabel}`,
        };
      }),
    })),
  openIndicatorSettingsModal: (indicatorId) =>
    set({
      isIndicatorSettingsModalOpen: true,
      editingIndicatorId: indicatorId,
      selectedIndicatorId: indicatorId,
    }),
  closeIndicatorSettingsModal: () =>
    set({
      isIndicatorSettingsModalOpen: false,
      editingIndicatorId: null,
    }),
  updateIndicator: (indicatorId, updates) =>
    set((prev) => ({
      indicators: prev.indicators.map((ind) =>
        ind.id === indicatorId ? { ...ind, ...updates } : ind,
      ),
    })),
  };
});

if (typeof window !== 'undefined') {
  (window as unknown as { __APP_STORE__?: typeof useAppStore }).__APP_STORE__ = useAppStore;
}
