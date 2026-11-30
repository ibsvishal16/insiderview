import { create } from 'zustand';
import { getCategoryTabsForExchange } from '../utils/instrument-discovery';
import { alertAudioManager } from '../utils/alert-audio';
import {
  type ExchangeSpecification,
  getExchangeSpecification,
  getForexQuoteToUsdRate,
  calculateOrderFees,
  calculatePnL,
} from '../services/trading/ExchangeSpecEngine';
import {
  doesPaperTradeMatchChart,
  evaluateOptionWithDecay,
  evaluateAnchoredOptionPrice,
  isIndianOptionSymbol,
  isIndianOptionUnderlying,
  isOptionSymbolLike,
  isSameOptionExpiryWindow,
  normalizeOptionUnderlyingKey,
  normalizeSignedOptionTheta,
  parseOptionContract,
  parseOptionExpiryTimestampMs,
} from '../services/trading/OptionPricingEngine';
import type {
  ScannerConfig,
  ScannerRuntimeStatus,
  UnifiedAlertEvent,
} from '../types/scanner';
import type {
  AppThemeId,
  AppUpdaterState,
  UIStyleId,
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
  DraftVisualOrder,
  ExchangeFilter,
  FootprintDisplaySettings,
  HeatmapDisplaySettings,
  IndicatorConfig,
  IndicatorTypeId,
  Instrument,
  InstrumentTickerSnapshot,
  OptionChainSnapshot,
  OptionContractQuote,
  OptionPositionMeta,
  PriceAlertItem,
  RightDockTab,
  SavedPayoffStrategy,
  DeliverySignalFilter,
  DeliveryUniverse,
  EventCalendarCategory,
  EventCalendarUniverse,
  EventCalendarWindow,
  FiiDiiChartMode,
  FoBanSortBy,
  FoBanViewFilter,
  FoBuildupBucketFilter,
  FoBuildupHorizon,
  FoBuildupScope,
  ScannerDeliveryPrefs,
  ScannerEventCalendarPrefs,
  ScannerFiiDiiPrefs,
  ScannerFoBanPrefs,
  ScannerFoBuildupPrefs,
  ScannerNseMoversPrefs,
  ScannerOptionWallsPrefs,
  ScannerOrderflowPrefs,
  ScannerPayoffLegPref,
  ScannerSectorRotationPrefs,
  ScannerStrategyPayoffPrefs,
  ScannerStrikePickerPrefs,
  ScannerToolId,
  ScannerWorkspacePrefs,
  SectorRotationFilter,
  SectorRotationTimeframe,
  StrategyPayoffTemplateId,
  PaperAccount,
  PaperOrder,
  PaperOrderSide,
  PaperOrderType,
  PaperPosition,
  PaperTradeRecord,
  PythonScriptMarker,
  PythonScriptPlotSeries,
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
  DEFAULT_MARKET_PROFILE_SETTINGS,
  MarketProfileSettings,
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

export const DEFAULT_HEATMAP_SETTINGS: HeatmapDisplaySettings = {
  enabled: false,
  opacity: 0.6,
  colorScheme: 'bid-ask',
  minQuantityThreshold: 0,
  maxDepthLevels: 500,
  showBids: true,
  showAsks: true,
  highlightLiquidityWalls: true,
  heavyWallsOnly: true,
  rightAnchored: true,
  unfilledOnly: true,
  currentCandleOnly: true,
  priceStep: 0,
  minWallAgeSec: 0,
};

export const WATCHLIST_MIN_WIDTH = 190;
export const WATCHLIST_MAX_WIDTH = 520;
export const WATCHLIST_DEFAULT_WIDTH = 310;
export const WATCHLIST_COLLAPSED_WIDTH = 44;

export const LEFT_PANEL_MIN_WIDTH = 185;
export const LEFT_PANEL_MAX_WIDTH = 360;
export const LEFT_PANEL_DEFAULT_WIDTH = 236;

export const DEFAULT_WORKSPACE_LAYOUT: WorkspaceLayoutSettings = {
  watchlistWidth: WATCHLIST_DEFAULT_WIDTH,
  watchlistCollapsed: false,
  leftPanelWidth: LEFT_PANEL_DEFAULT_WIDTH,
  leftPanelCollapsed: false,
  multiChartLayout: '1x',
  paperBuySellWidgetOpen: true,
};

function createDefaultChartTab(): ChartTabItem {
  return {
    id: 'tab-1',
    title: 'BTCUSDT · 1h',
    instrumentId: 'COINDCX:SPOT:BTCUSDT',
    symbol: 'BTCUSDT',
    timeframe: '1h',
    chartType: 'candlestick',
  };
}

function loadInitialChartTabs(): { chartTabs: ChartTabItem[]; activeTabId: string } {
  try {
    if (typeof window !== 'undefined' && window.location?.search) {
      const searchParams = new URLSearchParams(window.location.search);
      if (searchParams.get('popout') === '1') {
        const viewParam = searchParams.get('view');
        const isOpt = viewParam === 'option-chain';
        const isScanner = viewParam === 'scanner';
        const instId = searchParams.get('instrumentId') || '';
        const sym = isScanner
          ? 'SCANNER'
          : searchParams.get('symbol') ||
            (instId.includes(':') ? instId.split(':').pop()! : instId) ||
            'BTCUSDT';
        const finalInstId = isScanner ? 'SCANNER' : instId || sym;
        const exchangeParam =
          searchParams.get('exchange') ||
          deriveExchangeFromInstrumentId(finalInstId, sym);
        const tf = (searchParams.get('timeframe') || '1m') as Timeframe;
        const ct = (searchParams.get('chartType') || 'candlestick') as ChartType;
        const popoutTab: ChartTabItem = {
          id: `tab-popout-${Date.now()}`,
          title: isScanner ? 'Scanner' : isOpt ? `Option Chain · ${sym}` : `${sym} · ${tf}`,
          instrumentId: finalInstId,
          symbol: sym,
          exchange: exchangeParam as ExchangeFilter,
          timeframe: tf,
          chartType: ct,
          tabType: isScanner ? 'scanner' : isOpt ? 'option-chain' : 'chart',
          optionChainUnderlying: searchParams.get('underlying') || sym,
          optionChainProvider: searchParams.get('provider') || 'DERIBIT',
        };
        return { chartTabs: [popoutTab], activeTabId: popoutTab.id };
      }
    }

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

  const defaultTab = createDefaultChartTab();
  return { chartTabs: [defaultTab], activeTabId: defaultTab.id };
}

function persistChartTabs(tabs: ChartTabItem[], activeTabId: string) {
  try {
    if (typeof window !== 'undefined') {
      if (window.location?.search && new URLSearchParams(window.location.search).get('popout') === '1') {
        return;
      }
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

let priceAlertsPersistTimer: ReturnType<typeof setTimeout> | null = null;
function persistPriceAlerts(alerts: PriceAlertItem[]) {
  if (priceAlertsPersistTimer) {
    clearTimeout(priceAlertsPersistTimer);
    priceAlertsPersistTimer = null;
  }
  try {
    if (typeof window !== 'undefined') {
      window.localStorage?.setItem('insiderview_price_alerts', JSON.stringify(alerts));
    }
  } catch {}
}

function schedulePersistPriceAlerts(alerts: PriceAlertItem[]) {
  if (priceAlertsPersistTimer) clearTimeout(priceAlertsPersistTimer);
  priceAlertsPersistTimer = setTimeout(() => {
    priceAlertsPersistTimer = null;
    persistPriceAlerts(alerts);
  }, 1200);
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

let paperTradingPersistTimer: ReturnType<typeof setTimeout> | null = null;
function persistPaperTrading(
  account: PaperAccount,
  positions: PaperPosition[],
  orders: PaperOrder[],
  history: PaperTradeRecord[],
) {
  if (paperTradingPersistTimer) {
    clearTimeout(paperTradingPersistTimer);
    paperTradingPersistTimer = null;
  }
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(
        'insiderview_paper_trading',
        JSON.stringify({ account, positions, orders, history }),
      );
    }
  } catch {}
}

function schedulePersistPaperTrading(
  account: PaperAccount,
  positions: PaperPosition[],
  orders: PaperOrder[],
  history: PaperTradeRecord[],
) {
  if (paperTradingPersistTimer) clearTimeout(paperTradingPersistTimer);
  paperTradingPersistTimer = setTimeout(() => {
    paperTradingPersistTimer = null;
    persistPaperTrading(account, positions, orders, history);
  }, 1200);
}

const PAPER_BUYSELL_WIDGET_STORAGE_KEY = 'insiderview_paper_buysell_widget_open';
const PAPER_HISTORICAL_LEVELS_STORAGE_KEY = 'insiderview_paper_historical_levels_visible';
const TRADING_SHOW_BUYSELL_STORAGE_KEY = 'insiderview_trading_show_buysell';

interface UserScopedBoolPref {
  userId: string | null;
  value: boolean;
}

function readUserScopedBoolPref(storageKey: string): UserScopedBoolPref | null {
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage?.getItem === 'function') {
      const raw = window.localStorage.getItem(storageKey);
      if (raw === 'true' || raw === 'false') {
        return { userId: null, value: raw === 'true' };
      }
      if (raw && raw.startsWith('{')) {
        const parsed = JSON.parse(raw) as { userId?: unknown; value?: unknown };
        if (parsed && typeof parsed === 'object' && typeof parsed.value === 'boolean') {
          return {
            userId: typeof parsed.userId === 'string' && parsed.userId.trim() ? parsed.userId : null,
            value: parsed.value,
          };
        }
      }
    }
  } catch {}
  return null;
}

function persistUserScopedBoolPref(
  storageKey: string,
  value: boolean,
  userId: string | null = null,
): void {
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage?.setItem === 'function') {
      const payload: UserScopedBoolPref = { userId, value };
      window.localStorage.setItem(storageKey, JSON.stringify(payload));
    }
  } catch {}
}

function clearUserScopedBoolPref(storageKey: string): void {
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage?.removeItem === 'function') {
      window.localStorage.removeItem(storageKey);
    }
  } catch {}
}

function resolveUserScopedBoolFallback(
  storageKey: string,
  userId: string | null | undefined,
  defaultValue: boolean,
): boolean {
  if (!userId) return defaultValue;
  const saved = readUserScopedBoolPref(storageKey);
  if (saved && saved.userId === userId) {
    return saved.value;
  }
  return defaultValue;
}

export const DEFAULT_WATCHLISTS: UserWatchlistCollection[] = [
  {
    id: 'default',
    name: 'Default Watchlist',
    symbols: [],
  },
];

export const DEFAULT_WATCHLIST_VIEW_PREFS: WatchlistViewPrefs = {
  tableView: false,
  showLast: true,
  showChange: false,
  showChangePct: true,
  showVolume: false,
  showLogo: true,
  symbolDisplay: 'ticker',
};

export const DEFAULT_INDICATORS: IndicatorConfig[] = [
  { id: 'ema20', typeId: 'ema', name: 'EMA (20)', enabled: false, params: { period: 20 }, color: '#2962ff' },
  { id: 'rsi14', typeId: 'rsi', name: 'RSI (14)', enabled: false, params: { period: 14 }, color: '#ab47bc' },
];

const SCANNER_PREFS_STORAGE_KEY = 'insiderview_scanner_prefs';

export const DEFAULT_SCANNER_PREFERENCES: ScannerWorkspacePrefs = {
  activeTool: 'smart-strike-picker',
  strikePicker: {
    market: 'NSE',
    underlying: 'NIFTY',
    selectedExpiry: '',
    bias: 'BULLISH_BUY',
    style: 'SCALP',
    maxCapital: '',
  },
  nseMovers: {
    universe: 'NIFTY',
  },
  optionWalls: {
    market: 'ALL',
    wallFilter: 'ALL',
    thresholdPct: 1.0,
    onlyMatched: false,
  },
  fiiDii: {
    days: 15,
    chartMode: 'FNO_IDX_NET',
  },
  sectorRotation: {
    timeframe: '1D',
    flowFilter: 'ALL',
  },
  foBuildup: {
    horizon: '1D',
    bucketFilter: 'ALL',
    scope: 'ALL',
  },
  delivery: {
    universe: 'FO',
    minDelivPct: 50,
    minVolRatio: 1.0,
    signalFilter: 'ALL',
  },
  foBan: {
    viewFilter: 'ALL_WATCHLIST',
    sortBy: 'MWPL_PCT',
  },
  eventCalendar: {
    windowDays: 30,
    universe: 'ALL',
    categoryFilter: 'ALL',
  },
  strategyPayoff: {
    market: 'NSE',
    underlying: 'NIFTY',
    selectedExpiry: '',
    template: 'IRON_CONDOR',
    customLegs: [],
    savedStrategies: [],
  },
  orderflow: {
    market: 'CRYPTO',
    signalFilter: 'ALL',
  },
};

export function cloneScannerPreferences(prefs: ScannerWorkspacePrefs): ScannerWorkspacePrefs {
  return {
    activeTool: prefs.activeTool,
    strikePicker: { ...prefs.strikePicker },
    nseMovers: { ...prefs.nseMovers },
    optionWalls: { ...prefs.optionWalls },
    fiiDii: { ...prefs.fiiDii },
    sectorRotation: { ...prefs.sectorRotation },
    foBuildup: { ...prefs.foBuildup },
    delivery: { ...prefs.delivery },
    foBan: { ...prefs.foBan },
    eventCalendar: { ...prefs.eventCalendar },
    strategyPayoff: {
      ...prefs.strategyPayoff,
      customLegs: (prefs.strategyPayoff.customLegs ?? []).map((leg) => ({ ...leg })),
      savedStrategies: (prefs.strategyPayoff.savedStrategies ?? []).map((s) => ({
        ...s,
        legs: s.legs.map((leg) => ({ ...leg })),
      })),
    },
    orderflow: { ...prefs.orderflow },
  };
}

function sanitizePayoffLegs(raw: unknown): ScannerPayoffLegPref[] {
  if (!Array.isArray(raw)) return [];
  const out: ScannerPayoffLegPref[] = [];
  for (let i = 0; i < raw.length && out.length < 20; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const leg = item as Record<string, unknown>;
    const action = leg.action === 'BUY' || leg.action === 'SELL' ? leg.action : null;
    const side = leg.side === 'CALL' || leg.side === 'PUT' ? leg.side : null;
    const strike = typeof leg.strike === 'number' && Number.isFinite(leg.strike) && leg.strike > 0 ? leg.strike : null;
    if (!action || !side || strike === null) continue;
    const lotsRaw = typeof leg.lots === 'number' && Number.isFinite(leg.lots) ? Math.round(leg.lots) : 1;
    const lots = Math.max(1, Math.min(100, lotsRaw));
    const premiumRaw = typeof leg.premium === 'number' && Number.isFinite(leg.premium) && leg.premium >= 0 ? leg.premium : 0;
    const ivRaw = typeof leg.iv === 'number' && Number.isFinite(leg.iv) && leg.iv > 0 ? leg.iv : 20;
    const id =
      typeof leg.id === 'string' && leg.id.trim()
        ? leg.id.trim().slice(0, 64)
        : `leg-${i}-${strike}-${side}`;
    out.push({
      id,
      action,
      side,
      strike,
      lots,
      premium: Number(premiumRaw.toFixed(2)),
      iv: Number(ivRaw.toFixed(2)),
      enabled: leg.enabled !== false,
    });
  }
  return out;
}

function sanitizeSavedPayoffStrategies(raw: unknown): SavedPayoffStrategy[] {
  if (!Array.isArray(raw)) return [];
  const out: SavedPayoffStrategy[] = [];
  for (let i = 0; i < raw.length && out.length < 20; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const s = item as Record<string, unknown>;
    const name = typeof s.name === 'string' ? s.name.trim().slice(0, 40) : '';
    const legs = sanitizePayoffLegs(s.legs);
    if (!name || legs.length === 0) continue;
    const market = s.market === 'CRYPTO' || s.market === 'NSE' ? s.market : 'NSE';
    const underlying =
      typeof s.underlying === 'string' && s.underlying.trim()
        ? s.underlying.trim().toUpperCase().slice(0, 32)
        : market === 'NSE'
          ? 'NIFTY'
          : 'BTC';
    const id =
      typeof s.id === 'string' && s.id.trim()
        ? s.id.trim().slice(0, 64)
        : `strat-${i}-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
    out.push({ id, name, market, underlying, legs });
  }
  return out;
}

export function sanitizeScannerPreferences(
  raw: unknown,
  fallback: ScannerWorkspacePrefs = DEFAULT_SCANNER_PREFERENCES,
): ScannerWorkspacePrefs {
  if (!raw || typeof raw !== 'object') {
    return cloneScannerPreferences(fallback);
  }
  const r = raw as Record<string, unknown>;
  const activeTool: ScannerToolId =
    r.activeTool === 'nse-movers' ||
    r.activeTool === 'option-walls' ||
    r.activeTool === 'fii-dii' ||
    r.activeTool === 'sector-rotation' ||
    r.activeTool === 'fo-buildup' ||
    r.activeTool === 'delivery-scanner' ||
    r.activeTool === 'fo-ban' ||
    r.activeTool === 'event-calendar' ||
    r.activeTool === 'strategy-payoff' ||
    r.activeTool === 'orderflow-scanner' ||
    r.activeTool === 'smart-strike-picker'
      ? r.activeTool
      : fallback.activeTool;

  const spRaw =
    r.strikePicker && typeof r.strikePicker === 'object'
      ? (r.strikePicker as Record<string, unknown>)
      : {};
  const spMarket: ScannerStrikePickerPrefs['market'] =
    spRaw.market === 'CRYPTO' || spRaw.market === 'NSE'
      ? spRaw.market
      : fallback.strikePicker.market;
  const spUnderlyingRaw =
    typeof spRaw.underlying === 'string' && spRaw.underlying.trim()
      ? spRaw.underlying.trim().toUpperCase().slice(0, 32)
      : fallback.strikePicker.underlying;
  const spSelectedExpiry =
    typeof spRaw.selectedExpiry === 'string'
      ? spRaw.selectedExpiry.trim().slice(0, 24)
      : fallback.strikePicker.selectedExpiry;
  const spBias: ScannerStrikePickerPrefs['bias'] =
    spRaw.bias === 'BEARISH_BUY' || spRaw.bias === 'NEUTRAL_SELL' || spRaw.bias === 'BULLISH_BUY'
      ? spRaw.bias
      : fallback.strikePicker.bias;
  const spStyle: ScannerStrikePickerPrefs['style'] =
    spRaw.style === 'SWING' ||
    spRaw.style === 'SAFE_ITM' ||
    spRaw.style === 'LOTTO' ||
    spRaw.style === 'SCALP'
      ? spRaw.style
      : fallback.strikePicker.style;
  const spMaxCapital =
    typeof spRaw.maxCapital === 'string'
      ? spRaw.maxCapital.slice(0, 20)
      : fallback.strikePicker.maxCapital;

  const nmRaw =
    r.nseMovers && typeof r.nseMovers === 'object'
      ? (r.nseMovers as Record<string, unknown>)
      : {};
  const nmUniverse: ScannerNseMoversPrefs['universe'] =
    nmRaw.universe === 'FOSec' ||
    nmRaw.universe === 'BANKNIFTY' ||
    nmRaw.universe === 'NIFTYNEXT50' ||
    nmRaw.universe === 'NIFTY'
      ? nmRaw.universe
      : fallback.nseMovers.universe;

  const owRaw =
    r.optionWalls && typeof r.optionWalls === 'object'
      ? (r.optionWalls as Record<string, unknown>)
      : {};
  const owMarket: ScannerOptionWallsPrefs['market'] =
    owRaw.market === 'NSE' || owRaw.market === 'CRYPTO' || owRaw.market === 'ALL'
      ? owRaw.market
      : fallback.optionWalls.market;
  const owFilter: ScannerOptionWallsPrefs['wallFilter'] =
    owRaw.wallFilter === 'OI_SUPPORT' ||
    owRaw.wallFilter === 'OI_RESISTANCE' ||
    owRaw.wallFilter === 'GEX_PUT_WALL' ||
    owRaw.wallFilter === 'GEX_CALL_WALL' ||
    owRaw.wallFilter === 'ALL'
      ? owRaw.wallFilter
      : fallback.optionWalls.wallFilter;
  const owThreshold =
    typeof owRaw.thresholdPct === 'number' &&
    Number.isFinite(owRaw.thresholdPct) &&
    owRaw.thresholdPct > 0 &&
    owRaw.thresholdPct <= 25
      ? owRaw.thresholdPct
      : fallback.optionWalls.thresholdPct;
  const owOnlyMatched =
    typeof owRaw.onlyMatched === 'boolean'
      ? owRaw.onlyMatched
      : fallback.optionWalls.onlyMatched;

  const fdRaw =
    r.fiiDii && typeof r.fiiDii === 'object'
      ? (r.fiiDii as Record<string, unknown>)
      : {};
  const fdDays: ScannerFiiDiiPrefs['days'] =
    fdRaw.days === 10 || fdRaw.days === 15 || fdRaw.days === 30
      ? fdRaw.days
      : fallback.fiiDii.days;
  const fdChartMode: FiiDiiChartMode =
    fdRaw.chartMode === 'FNO_IDX_NET' ||
    fdRaw.chartMode === 'FNO_IDX_LONG_PCT' ||
    fdRaw.chartMode === 'FNO_OPT_NET' ||
    fdRaw.chartMode === 'CASH_NET'
      ? fdRaw.chartMode
      : fallback.fiiDii.chartMode;

  const srRaw =
    r.sectorRotation && typeof r.sectorRotation === 'object'
      ? (r.sectorRotation as Record<string, unknown>)
      : {};
  const srTf: SectorRotationTimeframe =
    srRaw.timeframe === '1W' || srRaw.timeframe === '1M' || srRaw.timeframe === '1D'
      ? srRaw.timeframe
      : fallback.sectorRotation.timeframe;
  const srFilter: SectorRotationFilter =
    srRaw.flowFilter === 'INFLOW' || srRaw.flowFilter === 'OUTFLOW' || srRaw.flowFilter === 'ALL'
      ? srRaw.flowFilter
      : fallback.sectorRotation.flowFilter;

  const fbRaw =
    r.foBuildup && typeof r.foBuildup === 'object'
      ? (r.foBuildup as Record<string, unknown>)
      : {};
  const fbHorizon: FoBuildupHorizon =
    fbRaw.horizon === '5D' || fbRaw.horizon === '1D'
      ? fbRaw.horizon
      : fallback.foBuildup.horizon;
  const fbBucket: FoBuildupBucketFilter =
    fbRaw.bucketFilter === 'LONG_BUILDUP' ||
    fbRaw.bucketFilter === 'SHORT_COVERING' ||
    fbRaw.bucketFilter === 'SHORT_BUILDUP' ||
    fbRaw.bucketFilter === 'LONG_UNWINDING' ||
    fbRaw.bucketFilter === 'ALL'
      ? fbRaw.bucketFilter
      : fallback.foBuildup.bucketFilter;
  const fbScope: FoBuildupScope =
    fbRaw.scope === 'STOCKS' || fbRaw.scope === 'INDICES' || fbRaw.scope === 'ALL'
      ? fbRaw.scope
      : fallback.foBuildup.scope;

  const dlRaw =
    r.delivery && typeof r.delivery === 'object'
      ? (r.delivery as Record<string, unknown>)
      : {};
  const dlUniv: DeliveryUniverse =
    dlRaw.universe === 'ALL' || dlRaw.universe === 'FO'
      ? dlRaw.universe
      : fallback.delivery.universe;
  const dlMinPct =
    typeof dlRaw.minDelivPct === 'number' &&
    Number.isFinite(dlRaw.minDelivPct) &&
    dlRaw.minDelivPct >= 10 &&
    dlRaw.minDelivPct <= 99
      ? dlRaw.minDelivPct
      : fallback.delivery.minDelivPct;
  const dlMinVol =
    typeof dlRaw.minVolRatio === 'number' &&
    Number.isFinite(dlRaw.minVolRatio) &&
    dlRaw.minVolRatio >= 0.1 &&
    dlRaw.minVolRatio <= 20
      ? dlRaw.minVolRatio
      : fallback.delivery.minVolRatio;
  const dlSignal: DeliverySignalFilter =
    dlRaw.signalFilter === 'STRONG_ACCUMULATION' ||
    dlRaw.signalFilter === 'HIGH_DELIVERY' ||
    dlRaw.signalFilter === 'DISTRIBUTION' ||
    dlRaw.signalFilter === 'ALL'
      ? dlRaw.signalFilter
      : fallback.delivery.signalFilter;

  const fbanRaw =
    r.foBan && typeof r.foBan === 'object'
      ? (r.foBan as Record<string, unknown>)
      : {};
  const fbanFilter: FoBanViewFilter =
    fbanRaw.viewFilter === 'BANNED' ||
    fbanRaw.viewFilter === 'POSSIBLE_ENTRANT' ||
    fbanRaw.viewFilter === 'OI_SPURTS' ||
    fbanRaw.viewFilter === 'ALL_STOCKS' ||
    fbanRaw.viewFilter === 'ALL_WATCHLIST'
      ? fbanRaw.viewFilter
      : fallback.foBan.viewFilter;
  const fbanSort: FoBanSortBy =
    fbanRaw.sortBy === 'OI_SPURT' || fbanRaw.sortBy === 'MWPL_PCT'
      ? fbanRaw.sortBy
      : fallback.foBan.sortBy;

  const ecRaw =
    r.eventCalendar && typeof r.eventCalendar === 'object'
      ? (r.eventCalendar as Record<string, unknown>)
      : {};
  const ecWin: EventCalendarWindow =
    ecRaw.windowDays === 7 || ecRaw.windowDays === 15 || ecRaw.windowDays === 30
      ? ecRaw.windowDays
      : fallback.eventCalendar.windowDays;
  const ecUniv: EventCalendarUniverse =
    ecRaw.universe === 'FO' || ecRaw.universe === 'ALL'
      ? ecRaw.universe
      : fallback.eventCalendar.universe;
  const ecCat: EventCalendarCategory =
    ecRaw.categoryFilter === 'RESULTS' ||
    ecRaw.categoryFilter === 'BONUS_SPLIT' ||
    ecRaw.categoryFilter === 'DIVIDEND' ||
    ecRaw.categoryFilter === 'BOARD_MEETING' ||
    ecRaw.categoryFilter === 'ALL'
      ? ecRaw.categoryFilter
      : fallback.eventCalendar.categoryFilter;

  const payRaw =
    r.strategyPayoff && typeof r.strategyPayoff === 'object'
      ? (r.strategyPayoff as Record<string, unknown>)
      : {};
  const payMarket: ScannerStrategyPayoffPrefs['market'] =
    payRaw.market === 'CRYPTO' || payRaw.market === 'NSE'
      ? payRaw.market
      : fallback.strategyPayoff.market;
  const payUnd =
    typeof payRaw.underlying === 'string' && payRaw.underlying.trim()
      ? payRaw.underlying.trim().toUpperCase().slice(0, 32)
      : fallback.strategyPayoff.underlying;
  const payExp =
    typeof payRaw.selectedExpiry === 'string'
      ? payRaw.selectedExpiry.trim().slice(0, 24)
      : fallback.strategyPayoff.selectedExpiry;
  const payTpl: StrategyPayoffTemplateId =
    payRaw.template === 'SHORT_STRANGLE' ||
    payRaw.template === 'SHORT_STRADDLE' ||
    payRaw.template === 'IRON_CONDOR' ||
    payRaw.template === 'IRON_FLY' ||
    payRaw.template === 'BULL_PUT_SPREAD' ||
    payRaw.template === 'BEAR_CALL_SPREAD' ||
    payRaw.template === 'BULL_CALL_DEBIT' ||
    payRaw.template === 'BEAR_PUT_DEBIT' ||
    payRaw.template === 'CUSTOM'
      ? payRaw.template
      : fallback.strategyPayoff.template;
  const payCustomLegs =
    payRaw.customLegs !== undefined
      ? sanitizePayoffLegs(payRaw.customLegs)
      : sanitizePayoffLegs(fallback.strategyPayoff.customLegs);
  const paySavedStrategies =
    payRaw.savedStrategies !== undefined
      ? sanitizeSavedPayoffStrategies(payRaw.savedStrategies)
      : sanitizeSavedPayoffStrategies(fallback.strategyPayoff.savedStrategies);

  return {
    activeTool,
    strikePicker: {
      market: spMarket,
      underlying: spUnderlyingRaw,
      selectedExpiry: spSelectedExpiry,
      bias: spBias,
      style: spStyle,
      maxCapital: spMaxCapital,
    },
    nseMovers: {
      universe: nmUniverse,
    },
    optionWalls: {
      market: owMarket,
      wallFilter: owFilter,
      thresholdPct: owThreshold,
      onlyMatched: owOnlyMatched,
    },
    fiiDii: {
      days: fdDays,
      chartMode: fdChartMode,
    },
    sectorRotation: {
      timeframe: srTf,
      flowFilter: srFilter,
    },
    foBuildup: {
      horizon: fbHorizon,
      bucketFilter: fbBucket,
      scope: fbScope,
    },
    delivery: {
      universe: dlUniv,
      minDelivPct: dlMinPct,
      minVolRatio: dlMinVol,
      signalFilter: dlSignal,
    },
    foBan: {
      viewFilter: fbanFilter,
      sortBy: fbanSort,
    },
    eventCalendar: {
      windowDays: ecWin,
      universe: ecUniv,
      categoryFilter: ecCat,
    },
    strategyPayoff: {
      market: payMarket,
      underlying: payUnd,
      selectedExpiry: payExp,
      template: payTpl,
      customLegs: payCustomLegs,
      savedStrategies: paySavedStrategies,
    },
    orderflow: (() => {
      const ofRaw =
        r.orderflow && typeof r.orderflow === 'object'
          ? (r.orderflow as Record<string, unknown>)
          : {};
      const ofMkt: ScannerOrderflowPrefs['market'] =
        ofRaw.market === 'NSE' || ofRaw.market === 'CRYPTO'
          ? ofRaw.market
          : fallback.orderflow.market;
      const ofFilter: ScannerOrderflowPrefs['signalFilter'] =
        ofRaw.signalFilter === 'ALL' ||
        ofRaw.signalFilter === 'STACKED' ||
        ofRaw.signalFilter === 'ABSORPTION' ||
        ofRaw.signalFilter === 'CVD' ||
        ofRaw.signalFilter === 'LIQUIDITY_WALL' ||
        ofRaw.signalFilter === 'PACE_BURST'
          ? ofRaw.signalFilter
          : fallback.orderflow.signalFilter;
      return { market: ofMkt, signalFilter: ofFilter };
    })(),
  };
}

function loadInitialScannerPreferences(): ScannerWorkspacePrefs {
  try {
    const raw =
      typeof window !== 'undefined'
        ? window.localStorage?.getItem(SCANNER_PREFS_STORAGE_KEY)
        : null;
    if (raw) {
      return sanitizeScannerPreferences(JSON.parse(raw), DEFAULT_SCANNER_PREFERENCES);
    }
  } catch {}
  return cloneScannerPreferences(DEFAULT_SCANNER_PREFERENCES);
}

function persistScannerPreferences(prefs: ScannerWorkspacePrefs) {
  try {
    if (typeof window !== 'undefined') {
      if (window.location?.search && new URLSearchParams(window.location.search).get('popout') === '1') {
        return;
      }
      window.localStorage?.setItem(SCANNER_PREFS_STORAGE_KEY, JSON.stringify(prefs));
    }
  } catch {}
}

function mergeHydratedScannerAndWorkspace(
  prev: AppState,
  profile: UserWorkspacePreferences,
): Partial<AppState> {
  const scannerPreferences = sanitizeScannerPreferences(
    profile.scannerPreferences,
    loadInitialScannerPreferences(),
  );
  persistScannerPreferences(scannerPreferences);
  let hasStoredTabs = false;
  try {
    hasStoredTabs = Boolean(
      typeof window !== 'undefined' && window.localStorage?.getItem('insiderview_chart_tabs'),
    );
  } catch {}
  if (!hasStoredTabs && profile.activeWorkspace === 'scanner' && prev.activeWorkspace !== 'scanner') {
    const existingScannerTab = prev.chartTabs.find((t) => t.tabType === 'scanner');
    if (existingScannerTab) {
      persistChartTabs(prev.chartTabs, existingScannerTab.id);
      return {
        scannerPreferences,
        activeWorkspace: 'scanner',
        activeTabId: existingScannerTab.id,
      };
    }
    const scannerCount = prev.chartTabs.filter((t) => t.tabType === 'scanner').length + 1;
    const newId = `tab-scan-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const newTab: ChartTabItem = {
      id: newId,
      title: scannerCount === 1 ? 'Scanner' : `Scanner #${scannerCount}`,
      instrumentId: 'SCANNER',
      symbol: 'SCANNER',
      timeframe: '1m',
      chartType: 'candlestick',
      tabType: 'scanner',
    };
    const nextTabs = [...prev.chartTabs, newTab];
    persistChartTabs(nextTabs, newId);
    return {
      scannerPreferences,
      activeWorkspace: 'scanner',
      chartTabs: nextTabs,
      activeTabId: newId,
    };
  }
  return { scannerPreferences };
}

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
  scannerPreferences: cloneScannerPreferences(DEFAULT_SCANNER_PREFERENCES),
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
  'range-bars',
  'volume-bars',
  'delta-bars',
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
    'pace_of_tape',
    'bar_statistics',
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
  if (s.startsWith('pace_of_tape')) return 'pace_of_tape';
  if (s.startsWith('bar_statistics')) return 'bar_statistics';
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
    ...(columnWidths ? { columnWidths } : {}),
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

export function normalizeVolumeProfilePocColor(
  settings?: VolumeProfileSettings | null,
  defaultSettings: VolumeProfileSettings = DEFAULT_VOLUME_PROFILE_SETTINGS,
): VolumeProfileSettings {
  if (!settings || typeof settings !== 'object') return { ...defaultSettings };
  const merged: VolumeProfileSettings = { ...defaultSettings, ...settings };
  const poc = merged.pocColor;
  if (!poc || poc === '#131722' || poc === '#E0E3EB' || poc === '#F23645') {
    merged.pocColor = '#FACC15';
  }
  if (
    !merged.developingPocColor ||
    merged.developingPocColor === '#131722' ||
    merged.developingPocColor === '#E0E3EB' ||
    merged.developingPocColor === '#F23645'
  ) {
    merged.developingPocColor = '#FACC15';
  }
  return merged;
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
      scannerPreferences: loadInitialScannerPreferences(),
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
            ...(ind.plotType === 'candles' || ind.plotType === 'line'
              ? { plotType: ind.plotType }
              : {}),
            ...(typeof ind.upColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(ind.upColor)
              ? { upColor: ind.upColor }
              : {}),
            ...(typeof ind.downColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(ind.downColor)
              ? { downColor: ind.downColor }
              : {}),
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
    volumeProfileSettings: normalizeVolumeProfilePocColor(
      raw.volumeProfileSettings as VolumeProfileSettings | undefined,
      DEFAULT_VOLUME_PROFILE_SETTINGS,
    ),
    frvpSettings: normalizeVolumeProfilePocColor(
      raw.frvpSettings as VolumeProfileSettings | undefined,
      DEFAULT_FRVP_SETTINGS,
    ),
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
    activeWorkspace:
      raw.activeWorkspace === 'scanner' ||
      raw.activeWorkspace === 'options' ||
      raw.activeWorkspace === 'chart'
        ? raw.activeWorkspace
        : undefined,
    scannerPreferences: raw.scannerPreferences
      ? sanitizeScannerPreferences(raw.scannerPreferences, DEFAULT_SCANNER_PREFERENCES)
      : loadInitialScannerPreferences(),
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
    paperBuySellWidgetOpen:
      typeof raw?.paperBuySellWidgetOpen === 'boolean'
        ? raw.paperBuySellWidgetOpen
        : (fallback.paperBuySellWidgetOpen ?? true),
  };
}

function hydrateChartAndLayoutWithBuySellPersistence(
  chartRaw: unknown,
  layoutRaw: unknown,
  userId: string | null | undefined,
): {
  chartSettings: ChartSettings;
  workspaceLayout: WorkspaceLayoutSettings;
  isPaperBuySellWidgetOpen: boolean;
  isHistoricalTradeLevelsVisible: boolean;
} {
  const fallbackShowBuySell = resolveUserScopedBoolFallback(
    TRADING_SHOW_BUYSELL_STORAGE_KEY,
    userId,
    DEFAULT_CHART_SETTINGS.tradingShowBuySellButtons,
  );
  const fallbackHistoricalLevels = resolveUserScopedBoolFallback(
    PAPER_HISTORICAL_LEVELS_STORAGE_KEY,
    userId,
    false,
  );
  const chartSettings: ChartSettings = {
    ...sanitizeChartSettings(
      chartRaw as Partial<Record<keyof ChartSettings, unknown>>,
      {
        ...DEFAULT_CHART_SETTINGS,
        tradingShowBuySellButtons: fallbackShowBuySell,
      },
    ),
    showVolume: false,
    tradingShowExecutedTrades: fallbackHistoricalLevels,
    tradingShowExecutionMarkers: fallbackHistoricalLevels,
  };
  const fallbackWidgetOpen = resolveUserScopedBoolFallback(
    PAPER_BUYSELL_WIDGET_STORAGE_KEY,
    userId,
    DEFAULT_WORKSPACE_LAYOUT.paperBuySellWidgetOpen ?? true,
  );
  const workspaceLayout = sanitizeWorkspaceLayout(
    layoutRaw as Partial<Record<keyof WorkspaceLayoutSettings, unknown>>,
    {
      ...DEFAULT_WORKSPACE_LAYOUT,
      paperBuySellWidgetOpen: fallbackWidgetOpen,
    },
  );
  const isPaperBuySellWidgetOpen = workspaceLayout.paperBuySellWidgetOpen ?? true;
  persistUserScopedBoolPref(
    TRADING_SHOW_BUYSELL_STORAGE_KEY,
    chartSettings.tradingShowBuySellButtons,
    userId ?? null,
  );
  persistUserScopedBoolPref(
    PAPER_BUYSELL_WIDGET_STORAGE_KEY,
    isPaperBuySellWidgetOpen,
    userId ?? null,
  );
  persistUserScopedBoolPref(
    PAPER_HISTORICAL_LEVELS_STORAGE_KEY,
    fallbackHistoricalLevels,
    userId ?? null,
  );
  return {
    chartSettings,
    workspaceLayout,
    isPaperBuySellWidgetOpen,
    isHistoricalTradeLevelsVisible: fallbackHistoricalLevels,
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
  uiStyle: UIStyleId;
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
  drawModeLocked: boolean;
  activeSticker: string | null;
  chartZoomTrigger: { direction: 'in' | 'out'; timestamp: number } | null;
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
  isHeatmapActive: boolean;
  heatmapSettings: HeatmapDisplaySettings;
  isMarketProfileActive: boolean;
  marketProfileSettings: MarketProfileSettings;
  isMarketProfileSettingsOpen: boolean;
  updateMarketProfileSettings: (partial: Partial<MarketProfileSettings>) => void;
  resetMarketProfileSettings: () => void;
  toggleMarketProfile: () => void;
  openMarketProfileSettingsModal: () => void;
  closeMarketProfileSettingsModal: () => void;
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
  isUpdateModalOpen: boolean;
  setUpdateModalOpen: (open: boolean) => void;
  updaterState: AppUpdaterState | null;
  setUpdaterState: (state: AppUpdaterState | null) => void;
  dismissedUpdateVersion: string | null;
  dismissUpdateBanner: (version: string) => void;
  isUserManualModalOpen: boolean;
  setUserManualModalOpen: (open: boolean) => void;
  isPythonStudioOpen: boolean;
  pythonStudioInitialMode: 'indicator' | 'backtest';
  setPythonStudioOpen: (open: boolean, mode?: 'indicator' | 'backtest') => void;
  pythonStudioDraft: { code: string; mode: 'indicator' | 'backtest'; name?: string; nonce: number } | null;
  openPythonStudioWithDraft: (draft: { code: string; mode: 'indicator' | 'backtest'; name?: string }) => void;
  isAiAssistantOpen: boolean;
  setAiAssistantOpen: (open: boolean) => void;
  activePythonOverlays: Array<{ scriptId: string; scriptName: string; plots: PythonScriptPlotSeries[] }>;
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
  isHistoricalTradeLevelsVisible: boolean;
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
  toggleHistoricalTradeLevels: () => void;
  setHistoricalTradeLevelsVisible: (visible: boolean) => void;

  placePaperOrder: (order: {
    side: PaperOrderSide;
    type: PaperOrderType;
    price?: number;
    qty: number;
    stopLoss?: number | null;
    takeProfit?: number | null;
    currency?: string;
    exchange?: string;
    instrumentId?: string;
    symbol?: string;
    multiplier?: number;
    optionDetails?: OptionPositionMeta;
  }) => void;
  closePaperPosition: (
    positionId: string,
    exitPrice?: number,
    reason?: 'CLOSE_MARKET' | 'TAKE_PROFIT' | 'STOP_LOSS' | 'MANUAL' | 'EXPIRED',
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
  setIsHeatmapActive: (active: boolean) => void;
  updateHeatmapSettings: (partial: Partial<HeatmapDisplaySettings>) => void;
  resetHeatmapSettings: () => void;
  toggleHeatmapOverlay: () => void;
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
  setUiStyle: (style: UIStyleId) => void;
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
  }) => void;
  closeCreateAlertModal: () => void;
  addPriceAlert: (alert: Omit<PriceAlertItem, 'id' | 'createdAtMs'> & { id?: string }) => PriceAlertItem;
  updatePriceAlert: (id: string, updates: Partial<PriceAlertItem>) => void;
  deletePriceAlert: (id: string) => void;
  togglePriceAlertStatus: (id: string) => void;
  dismissAlertToast: () => void;
  evaluatePriceAlerts: (instrumentId: string, currentPrice: number) => void;

  // Unified Alert Actions (ISTS-6.4)
  addUnifiedAlert: (alert: UnifiedAlertEvent) => void;
  dismissUnifiedAlert: (alertId: string) => void;
  acknowledgeUnifiedAlert: (alertId: string) => void;
  clearAllUnifiedAlerts: () => void;
  navigateToAlertChart: (alert: UnifiedAlertEvent) => void;

  // Top-Level Workspace Navigation
  activeWorkspace: 'chart' | 'options' | 'scanner';
  setActiveWorkspace: (ws: 'chart' | 'options' | 'scanner') => void;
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
  isScannerConfigModalOpen: boolean;
  setScannerConfigModalOpen: (open: boolean) => void;
  scannerConfigToEdit: ScannerConfig | null;
  setScannerConfigToEdit: (config: ScannerConfig | null) => void;
  inspectedAlertEvent: UnifiedAlertEvent | null;
  setInspectedAlertEvent: (alert: UnifiedAlertEvent | null) => void;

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

export const getInstrumentMultiplier = (
  instrument?: Partial<Instrument> | null,
  symbol?: string,
): number => getExchangeSpecification(instrument, symbol).contractMultiplier;

export const formatPnlAmount = (val: number, currencySymbol = '$'): string => {
  if (val === 0) return `${currencySymbol}0.00`;
  const abs = Math.abs(val);
  const sign = val > 0 ? '+' : '-';
  if (abs >= 0.01) {
    return `${sign}${currencySymbol}${abs.toFixed(2)}`;
  }
  return `${sign}${currencySymbol}${abs.toFixed(4)}`;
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

export function deriveExchangeFromInstrumentId(instrumentId?: string, symbol?: string): ExchangeFilter {
  if (!instrumentId && !symbol) return 'ALL';
  const idUpper = (instrumentId || '').toUpperCase();
  const symUpper = (symbol || '').toUpperCase();
  if (idUpper.startsWith('COINDCX:') || symUpper.startsWith('B-')) return 'COINDCX';
  if (idUpper.startsWith('BINANCE:') || symUpper.includes('BINANCE')) return 'BINANCE';
  if (idUpper.startsWith('EXNESS:') || idUpper.startsWith('EXNESS_API:')) return 'EXNESS_API';
  if (idUpper.startsWith('FYERS:')) return 'FYERS';
  if (idUpper.startsWith('DERIBIT:') || idUpper.startsWith('OPTION:') || symUpper.startsWith('C-') || symUpper.startsWith('P-') || symUpper.includes('-C') || symUpper.includes('-P') || symUpper.includes('-CE') || symUpper.includes('-PE')) return 'DERIBIT';
  return 'ALL';
}

const UI_STYLE_STORAGE_KEY = 'insiderview_ui_style';

function resolveOptionQuoteSnapshot(
  snapshots: Record<string, InstrumentTickerSnapshot>,
  details?: OptionPositionMeta | null,
): InstrumentTickerSnapshot | undefined {
  const cs = details?.contractSymbol;
  if (!cs) return undefined;
  const fyersOpt = snapshots[`FYERS:OPTIONS:${cs}`];
  if (fyersOpt && fyersOpt.lastPrice > 0) return fyersOpt;
  const exactOpt = snapshots[`OPTION:${cs}`];
  if (exactOpt && exactOpt.lastPrice > 0) return exactOpt;
  const bare = snapshots[cs];
  return bare && bare.lastPrice > 0 ? bare : undefined;
}

function resolveUnderlyingSpotFromSnapshots(
  snapshots: Record<string, InstrumentTickerSnapshot>,
  instruments: Instrument[],
  instrumentId: string,
  symbol: string,
  optionDetails?: OptionPositionMeta | null,
): number | undefined {
  const trySnap = (key?: string): number | undefined => {
    if (!key || isOptionSymbolLike(key)) return undefined;
    const val = snapshots[key]?.lastPrice;
    return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : undefined;
  };

  const direct = trySnap(instrumentId) ?? trySnap(symbol);
  if (direct !== undefined) return direct;

  const targetUnd = normalizeOptionUnderlyingKey(optionDetails?.underlyingSymbol || symbol || instrumentId);
  if (!targetUnd) return undefined;

  for (const inst of instruments) {
    if (isOptionSymbolLike(inst.symbol, inst.id)) continue;
    const instUnd = normalizeOptionUnderlyingKey(inst.symbol || inst.baseCurrency || inst.id);
    if (instUnd === targetUnd) {
      const s = trySnap(inst.id) ?? trySnap(inst.symbol);
      if (s !== undefined) return s;
    }
  }

  for (const [key, snap] of Object.entries(snapshots)) {
    if (!snap || !Number.isFinite(snap.lastPrice) || snap.lastPrice <= 0) continue;
    if (isOptionSymbolLike(key)) continue;
    if (normalizeOptionUnderlyingKey(key) === targetUnd) {
      return snap.lastPrice;
    }
  }
  return undefined;
}

function resolveOptionUnderlyingInstrument(
  instruments: Instrument[],
  selectedInstrumentId: string,
  selectedSymbol: string,
  optionDetails?: OptionPositionMeta | null,
  fallbackSymbol?: string,
): Instrument | undefined {
  const targetUnd = normalizeOptionUnderlyingKey(optionDetails?.underlyingSymbol || fallbackSymbol);
  const current = instruments.find((i) => i.id === selectedInstrumentId || i.symbol === selectedSymbol);
  if (!targetUnd) return current;
  if (
    current &&
    !isOptionSymbolLike(current.symbol, current.id) &&
    normalizeOptionUnderlyingKey(current.symbol || current.baseCurrency) === targetUnd
  ) {
    return current;
  }
  return instruments.find(
    (i) =>
      !isOptionSymbolLike(i.symbol, i.id) &&
      (normalizeOptionUnderlyingKey(i.symbol) === targetUnd ||
        normalizeOptionUnderlyingKey(i.baseCurrency) === targetUnd),
  );
}

function doesPaperItemMatchTickTarget(
  targetKey: string | undefined,
  itemInstrumentId: string,
  itemSymbol: string,
  optionDetails: OptionPositionMeta | undefined,
  selectedInstrumentId: string,
  selectedSymbol: string,
): boolean {
  const effTarget = targetKey || selectedInstrumentId || selectedSymbol;
  if (!effTarget) return false;

  if (isOptionSymbolLike(effTarget)) {
    return doesPaperTradeMatchChart(
      { instrumentId: itemInstrumentId, symbol: itemSymbol, optionDetails },
      effTarget,
      effTarget,
    );
  }
  if (!targetKey) {
    const currentInst = selectedInstrumentId || selectedSymbol;
    return itemInstrumentId === currentInst || itemSymbol === selectedSymbol;
  }
  if (itemInstrumentId === targetKey || itemSymbol === targetKey) return true;
  if (optionDetails) {
    const itemUnd = normalizeOptionUnderlyingKey(optionDetails.underlyingSymbol || itemSymbol || itemInstrumentId);
    const tickUnd = normalizeOptionUnderlyingKey(targetKey);
    return Boolean(itemUnd && tickUnd && itemUnd === tickUnd);
  }
  return false;
}

function computePositionPnLMetrics(
  spec: ExchangeSpecification,
  symbol: string,
  side: PaperOrderSide,
  qty: number,
  mult: number,
  entryPrice: number,
  currentPrice: number,
  feesPaid: number,
  snapshots?: Record<string, InstrumentTickerSnapshot>,
): { grossPnl: number; netPnl: number; pnlPercent: number } {
  const points = side === 'BUY' ? currentPrice - entryPrice : entryPrice - currentPrice;
  const fxExit = spec.exchangeType === 'EXNESS' ? getForexQuoteToUsdRate(symbol, currentPrice, snapshots) : 1;
  const fxEntry = spec.exchangeType === 'EXNESS' ? getForexQuoteToUsdRate(symbol, entryPrice, snapshots) : 1;
  const grossPnl = points * qty * mult * fxExit;
  const netPnl = grossPnl - feesPaid;
  const notionalEntry = entryPrice * qty * mult * fxEntry;
  const pnlPercent = notionalEntry > 0 ? (netPnl / notionalEntry) * 100 : 0;
  return { grossPnl, netPnl, pnlPercent };
}

function buildCalibratedOptionDetails(
  details: OptionPositionMeta,
  spotPrice: number,
  quotePrice: number,
  nowMs: number,
  currency?: string,
  preserveExistingAnchor = false,
): OptionPositionMeta {
  const isInd = currency === 'INR' || isIndianOptionUnderlying(details.underlyingSymbol || details.contractSymbol);
  const riskFreeRate = details.riskFreeRate ?? (isInd ? 0.07 : 0.045);
  const entrySpot = details.entrySpotPrice && details.entrySpotPrice > 0 ? details.entrySpotPrice : spotPrice;
  const shouldKeepExistingQuoteTs =
    Boolean(details.lastExchangeQuoteAtMs && details.lastExchangeQuoteAtMs > 0) &&
    (preserveExistingAnchor ||
      !quotePrice ||
      (details.lastExchangeQuote !== undefined && Math.abs(details.lastExchangeQuote - quotePrice) < 1e-9));
  const anchorQuoteAtMs = shouldKeepExistingQuoteTs ? details.lastExchangeQuoteAtMs! : nowMs;
  let nextTheta = normalizeSignedOptionTheta(details.theta);
  const effectiveSpot = spotPrice > 0 ? spotPrice : entrySpot;
  if (effectiveSpot > 0 && details.strike > 0 && details.expiryMs > anchorQuoteAtMs) {
    const bs = evaluateOptionWithDecay(
      { ...details, riskFreeRate },
      effectiveSpot,
      anchorQuoteAtMs,
    );
    if (Number.isFinite(bs.greeks.theta) && nextTheta === undefined) {
      nextTheta = bs.greeks.theta;
    }
  }
  return {
    ...details,
    riskFreeRate,
    theta: nextTheta,
    entrySpotPrice: entrySpot > 0 ? entrySpot : details.entrySpotPrice,
    lastExchangeQuote:
      preserveExistingAnchor && details.lastExchangeQuote && details.lastExchangeQuote > 0
        ? details.lastExchangeQuote
        : quotePrice > 0
          ? quotePrice
          : details.lastExchangeQuote,
    lastExchangeQuoteAtMs: anchorQuoteAtMs,
    lastExchangeSpot:
      preserveExistingAnchor && details.lastExchangeSpot && details.lastExchangeSpot > 0
        ? details.lastExchangeSpot
        : spotPrice > 0
          ? spotPrice
          : entrySpot > 0
            ? entrySpot
            : details.lastExchangeSpot,
  };
}

function evaluateOptionSlTpTrigger(
  side: PaperOrderSide,
  stopLoss: number | null | undefined,
  takeProfit: number | null | undefined,
  currentOptPrice: number,
): { reason: 'STOP_LOSS' | 'TAKE_PROFIT'; exitPrice: number } | null {
  if (side === 'BUY') {
    if (stopLoss && currentOptPrice <= stopLoss) return { reason: 'STOP_LOSS', exitPrice: stopLoss };
    if (takeProfit && currentOptPrice >= takeProfit) return { reason: 'TAKE_PROFIT', exitPrice: takeProfit };
  } else {
    if (stopLoss && currentOptPrice >= stopLoss) return { reason: 'STOP_LOSS', exitPrice: stopLoss };
    if (takeProfit && currentOptPrice <= takeProfit) return { reason: 'TAKE_PROFIT', exitPrice: takeProfit };
  }
  return null;
}

function readSavedUiStyle(): UIStyleId {
  try {
    const saved =
      typeof window !== 'undefined' && typeof window.localStorage?.getItem === 'function'
        ? window.localStorage.getItem(UI_STYLE_STORAGE_KEY)
        : null;
    if (
      saved === 'aura' ||
      saved === 'cockpit' ||
      saved === 'zen' ||
      saved === 'studio' ||
      saved === 'command' ||
      saved === 'bento'
    ) {
      return saved;
    }
  } catch {}
  return 'aura';
}

export const useAppStore = create<AppState>((set) => {
  const initialTabsState = loadInitialChartTabs();
  const initialActiveTab = initialTabsState.chartTabs.find(
    (t) => t.id === initialTabsState.activeTabId,
  ) ?? initialTabsState.chartTabs[0];
  const initialPaperBuySellWidgetOpen =
    readUserScopedBoolPref(PAPER_BUYSELL_WIDGET_STORAGE_KEY)?.value ??
    DEFAULT_WORKSPACE_LAYOUT.paperBuySellWidgetOpen ??
    true;
  const initialHistoricalTradeLevelsVisible =
    readUserScopedBoolPref(PAPER_HISTORICAL_LEVELS_STORAGE_KEY)?.value ?? false;
  const initialTradingShowBuySellButtons =
    readUserScopedBoolPref(TRADING_SHOW_BUYSELL_STORAGE_KEY)?.value ??
    DEFAULT_CHART_SETTINGS.tradingShowBuySellButtons;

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
  appTheme: DEFAULT_USER_WORKSPACE_PREFERENCES.theme,
  uiStyle: readSavedUiStyle(),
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
  drawModeLocked: false,
  activeSticker: null,
  chartZoomTrigger: null,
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
  unifiedAlerts: [],
  activeUnifiedAlertToast: null,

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
  chartSettings: {
    ...DEFAULT_CHART_SETTINGS,
    tradingShowBuySellButtons: initialTradingShowBuySellButtons,
  },
  isHeatmapActive: false,
  heatmapSettings: { ...DEFAULT_HEATMAP_SETTINGS },
  isMarketProfileActive: false,
  marketProfileSettings: { ...DEFAULT_MARKET_PROFILE_SETTINGS },
  isMarketProfileSettingsOpen: false,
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
  optionChainProvider: 'DERIBIT',
  isExnessSettingsModalOpen: false,
  isFyersSettingsModalOpen: false,
  isUpdateModalOpen: false,
  updaterState: null,
  dismissedUpdateVersion: null,
  isUserManualModalOpen: false,
  isPythonStudioOpen: false,
  pythonStudioInitialMode: 'indicator',
  pythonStudioDraft: null,
  isAiAssistantOpen: false,
  activePythonOverlays: [],
  activePythonMarkers: [],
  providerConfigVersion: 0,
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
  workspaceLayout: {
    ...DEFAULT_WORKSPACE_LAYOUT,
    paperBuySellWidgetOpen: initialPaperBuySellWidgetOpen,
  },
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
  isPaperBuySellWidgetOpen: initialPaperBuySellWidgetOpen,
  isHistoricalTradeLevelsVisible: initialHistoricalTradeLevelsVisible,
  paperDefaultQty: 0.1,
  isPaperBottomPanelOpen: false,
  paperBottomPanelHeight: 230,
  isOrderBookEnabled: true,
  isTimeSalesEnabled: true,
  isVisualOrderActive: false,
  draftVisualOrder: null,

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
      // Preserve any dynamically added OPTION instruments from prev.instruments
      const dynamicOptions = prev.instruments.filter(
        (i) => i.id?.startsWith('OPTION:') || i.assetCategory === 'OPTIONS' || i.productType === 'OPTIONS',
      );
      const merged = [...instruments];
      for (const opt of dynamicOptions) {
        if (!merged.some((i) => i.id === opt.id || i.symbol === opt.symbol)) {
          merged.push(opt);
        }
      }

      const activeTab = prev.chartTabs.find((t) => t.id === prev.activeTabId);
      const targetId = activeTab?.instrumentId || prev.selectedInstrumentId;
      const targetSym = activeTab?.symbol || prev.selectedSymbol;

      const currentMatch =
        merged.find((i) => i.id && i.id === targetId) ||
        merged.find((i) => i.symbol === targetSym) ||
        merged.find((i) => i.id && i.id === prev.selectedInstrumentId) ||
        merged.find((i) => i.symbol === prev.selectedSymbol);

      // If the current tab or selection is an Option contract or has a valid symbol, PRESERVE IT and NEVER fall back to instruments[0]!
      const isOptionOrDerived =
        isOptionSymbolLike(targetSym, targetId) ||
        targetSym?.includes('-');
      if ((isOptionOrDerived || currentMatch) && targetSym) {
        const nextInstId = currentMatch?.id ?? targetId ?? prev.selectedInstrumentId;
        const nextSym = currentMatch?.symbol ?? targetSym;
        const sameList =
          merged.length === prev.instruments.length &&
          merged.every((inst, idx) => {
            const old = prev.instruments[idx];
            return (
              old &&
              old.id === inst.id &&
              old.symbol === inst.symbol &&
              old.feedStatus === inst.feedStatus &&
              old.isActive === inst.isActive &&
              old.pipSize === inst.pipSize
            );
          });
        if (sameList && prev.selectedInstrumentId === nextInstId && prev.selectedSymbol === nextSym) {
          return prev;
        }
        return {
          instruments: sameList ? prev.instruments : merged,
          selectedInstrumentId: nextInstId,
          selectedSymbol: nextSym,
        };
      }

      const fallback = currentMatch ?? (prev.selectedSymbol ? null : merged[0]);
      const nextInstId =
        currentMatch?.id ?? currentMatch?.symbol ?? prev.selectedInstrumentId ?? fallback?.id;
      const nextSym = currentMatch ? currentMatch.symbol : (prev.selectedSymbol || fallback?.symbol || 'BTCUSDT');
      const sameList =
        merged.length === prev.instruments.length &&
        merged.every((inst, idx) => {
          const old = prev.instruments[idx];
          return (
            old &&
            old.id === inst.id &&
            old.symbol === inst.symbol &&
            old.feedStatus === inst.feedStatus &&
            old.isActive === inst.isActive
          );
        });
      if (sameList && prev.selectedInstrumentId === nextInstId && prev.selectedSymbol === nextSym) {
        return prev;
      }

      return {
        instruments: sameList ? prev.instruments : merged,
        selectedInstrumentId: nextInstId,
        selectedSymbol: nextSym,
      };
    }),

  setSelectedInstrument: (instrument) =>
    set((prev) => {
      const instId = instrument.id ?? instrument.symbol;
      const symb = instrument.symbol;
      const rawProvider = (instrument.dataProvider || '').toUpperCase();
      const mappedExchange: ExchangeFilter =
        rawProvider === 'BINANCE'
          ? 'BINANCE'
          : rawProvider === 'COINDCX'
            ? 'COINDCX'
            : rawProvider === 'EXNESS' || rawProvider === 'EXNESS_API'
              ? 'EXNESS_API'
              : rawProvider === 'FYERS'
                ? 'FYERS'
                : prev.selectedExchange;

      const updatedTabs = prev.chartTabs.map((t) =>
        t.id === prev.activeTabId && t.tabType !== 'option-chain' && t.tabType !== 'scanner'
          ? {
              ...t,
              instrumentId: instId,
              symbol: symb,
              exchange: mappedExchange,
              title: `${symb} · ${t.timeframe}`,
            }
          : t,
      );
      persistChartTabs(updatedTabs, prev.activeTabId);
      const instrumentChanged = prev.selectedInstrumentId !== instId;
      const shouldRegisterInstrument = !prev.instruments.some(
        (i) => i.id === instId || i.symbol === symb,
      );
      return {
        instruments: shouldRegisterInstrument ? [...prev.instruments, instrument] : prev.instruments,
        selectedInstrumentId: instId,
        selectedSymbol: symb,
        selectedExchange: mappedExchange !== 'ALL' ? mappedExchange : prev.selectedExchange,
        chartTabs: updatedTabs,
        candles: instrumentChanged ? [] : prev.candles,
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
          (i) => i.symbol.toUpperCase() === normalized && i.dataProvider === 'FYERS',
        ) ||
        prev.instruments.find(
          (i) => i.symbol.toUpperCase() === normalized && i.productType !== 'FUTURES',
        ) ||
        prev.instruments.find((i) => i.symbol.toUpperCase() === normalized);
      const nextInstId = matched ? (matched.id ?? matched.symbol) : normalized;
      const nextSymb = matched ? matched.symbol : normalized;
      const updatedTabs = prev.chartTabs.map((t) =>
        t.id === prev.activeTabId && t.tabType !== 'option-chain' && t.tabType !== 'scanner'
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
        t.id === prev.activeTabId && t.tabType !== 'option-chain' && t.tabType !== 'scanner'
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
    set((prev) => {
      const nextOpen = !prev.isPaperBuySellWidgetOpen;
      persistUserScopedBoolPref(
        PAPER_BUYSELL_WIDGET_STORAGE_KEY,
        nextOpen,
        prev.currentUser?.id ?? null,
      );
      return {
        isPaperBuySellWidgetOpen: nextOpen,
        workspaceLayout: {
          ...prev.workspaceLayout,
          paperBuySellWidgetOpen: nextOpen,
        },
      };
    }),

  setPaperBuySellWidgetOpen: (isPaperBuySellWidgetOpen) =>
    set((prev) => {
      persistUserScopedBoolPref(
        PAPER_BUYSELL_WIDGET_STORAGE_KEY,
        isPaperBuySellWidgetOpen,
        prev.currentUser?.id ?? null,
      );
      return {
        isPaperBuySellWidgetOpen,
        workspaceLayout: {
          ...prev.workspaceLayout,
          paperBuySellWidgetOpen: isPaperBuySellWidgetOpen,
        },
      };
    }),

  togglePaperBottomPanel: () =>
    set((prev) => ({ isPaperBottomPanelOpen: !prev.isPaperBottomPanelOpen })),

  setPaperBottomPanelOpen: (isPaperBottomPanelOpen) =>
    set({ isPaperBottomPanelOpen }),

  setPaperBottomPanelHeight: (paperBottomPanelHeight) =>
    set({ paperBottomPanelHeight: Math.max(120, Math.min(600, paperBottomPanelHeight)) }),

  toggleHistoricalTradeLevels: () =>
    set((prev) => {
      const nextVisible = !prev.isHistoricalTradeLevelsVisible;
      persistUserScopedBoolPref(
        PAPER_HISTORICAL_LEVELS_STORAGE_KEY,
        nextVisible,
        prev.currentUser?.id ?? null,
      );
      return {
        isHistoricalTradeLevelsVisible: nextVisible,
        chartSettings: {
          ...prev.chartSettings,
          tradingShowExecutedTrades: nextVisible,
          tradingShowExecutionMarkers: nextVisible,
        },
      };
    }),

  setHistoricalTradeLevelsVisible: (visible) =>
    set((prev) => {
      persistUserScopedBoolPref(
        PAPER_HISTORICAL_LEVELS_STORAGE_KEY,
        visible,
        prev.currentUser?.id ?? null,
      );
      return {
        isHistoricalTradeLevelsVisible: visible,
        chartSettings: {
          ...prev.chartSettings,
          tradingShowExecutedTrades: visible,
          tradingShowExecutionMarkers: visible,
        },
      };
    }),

  setIsOrderBookEnabled: (isOrderBookEnabled) => set({ isOrderBookEnabled }),
  setIsTimeSalesEnabled: (isTimeSalesEnabled) => set({ isTimeSalesEnabled }),
  toggleOrderBookEnabled: () => set((prev) => ({ isOrderBookEnabled: !prev.isOrderBookEnabled })),
  toggleTimeSalesEnabled: () => set((prev) => ({ isTimeSalesEnabled: !prev.isTimeSalesEnabled })),

  placePaperOrder: (order) =>
    set((prev) => {
      let resolvedOptionDetails = order.optionDetails;
      const targetSymHint = order.symbol || prev.selectedSymbol;
      const targetIdHint = order.instrumentId || prev.selectedInstrumentId;
      if (!resolvedOptionDetails && isOptionSymbolLike(targetSymHint, targetIdHint)) {
        const parsedOpt = parseOptionContract(targetSymHint || targetIdHint);
        const rawChartLtp =
          prev.tickerSnapshots[targetIdHint]?.lastPrice ??
          prev.tickerSnapshots[targetSymHint]?.lastPrice ??
          prev.candles[prev.candles.length - 1]?.close;
        const autoSpot = resolveUnderlyingSpotFromSnapshots(
          prev.tickerSnapshots,
          prev.instruments,
          targetIdHint,
          parsedOpt.underlyingLookupSymbol || parsedOpt.underlying,
          {
            strike: parsedOpt.strike,
            optionType: parsedOpt.optionType,
            expiryMs: parsedOpt.expiryMs,
            underlyingSymbol: parsedOpt.underlying,
            contractSymbol: targetSymHint,
          },
        );
        resolvedOptionDetails = {
          strike: parsedOpt.strike,
          optionType: parsedOpt.optionType,
          expiryMs: parsedOpt.expiryMs,
          iv: isIndianOptionSymbol(targetSymHint, targetIdHint) ? 15 : 50,
          underlyingSymbol: parsedOpt.underlying,
          contractSymbol: targetSymHint.replace(/^(?:FYERS:OPTIONS:|OPTION:|NSE:|BSE:)/i, ''),
          entrySpotPrice: autoSpot && autoSpot > 0 ? autoSpot : undefined,
          lastExchangeQuote: rawChartLtp && rawChartLtp > 0 ? rawChartLtp : undefined,
          lastExchangeQuoteAtMs: rawChartLtp && rawChartLtp > 0 ? Date.now() : undefined,
          lastExchangeSpot: autoSpot && autoSpot > 0 ? autoSpot : undefined,
        };
      }

      const underlyingInst = resolveOptionUnderlyingInstrument(
        prev.instruments,
        prev.selectedInstrumentId,
        prev.selectedSymbol,
        resolvedOptionDetails,
        order.symbol,
      );
      const fallbackIndianInstId =
        resolvedOptionDetails && isIndianOptionUnderlying(resolvedOptionDetails.underlyingSymbol || order.symbol)
          ? `FYERS:INDEX:${normalizeOptionUnderlyingKey(resolvedOptionDetails.underlyingSymbol) === 'NIFTY' ? 'NIFTY50' : normalizeOptionUnderlyingKey(resolvedOptionDetails.underlyingSymbol)}`
          : '';
      const instrumentId =
        order.instrumentId ||
        (resolvedOptionDetails
          ? underlyingInst?.id || fallbackIndianInstId || prev.selectedInstrumentId || prev.selectedSymbol
          : prev.selectedInstrumentId || prev.selectedSymbol);
      const symbol =
        order.symbol ||
        (resolvedOptionDetails
          ? `${normalizeOptionUnderlyingKey(resolvedOptionDetails.underlyingSymbol || prev.selectedSymbol) || prev.selectedSymbol} ${resolvedOptionDetails.strike} ${resolvedOptionDetails.optionType === 'CALL' ? 'CE' : 'PE'}`
          : prev.selectedSymbol);
      const inst =
        prev.instruments.find((i) => i.id === instrumentId || i.symbol === symbol) ??
        prev.instruments.find((i) => i.id === prev.selectedInstrumentId || i.symbol === prev.selectedSymbol) ??
        underlyingInst;
      const specInstrumentHint = resolvedOptionDetails
        ? {
            ...(inst || {}),
            productType: 'OPTIONS' as const,
            dataProvider:
              order.exchange === 'INDIAN_MARKET'
                ? (inst?.dataProvider || 'FYERS')
                : (order.exchange || inst?.dataProvider),
          }
        : inst;
      const specSymbolHint = resolvedOptionDetails
        ? (order.instrumentId || resolvedOptionDetails.contractSymbol || symbol || prev.selectedInstrumentId)
        : symbol;
      const spec = getExchangeSpecification(specInstrumentHint, specSymbolHint);
      const multiplier =
        (typeof order.multiplier === 'number' && Number.isFinite(order.multiplier) && order.multiplier > 0
          ? order.multiplier
          : undefined) ||
        spec.contractMultiplier ||
        getInstrumentMultiplier(inst, symbol);
      const effectiveSpec =
        multiplier !== spec.contractMultiplier ? { ...spec, contractMultiplier: multiplier } : spec;
      const lastCandle = prev.candles.length > 0 ? prev.candles[prev.candles.length - 1] : null;
      const nonOptionCandleClose =
        lastCandle && !isOptionSymbolLike(prev.selectedSymbol, prev.selectedInstrumentId)
          ? lastCandle.close
          : undefined;
      const snap = !isOptionSymbolLike(instrumentId)
        ? prev.tickerSnapshots[instrumentId]
        : !isOptionSymbolLike(prev.selectedInstrumentId)
          ? prev.tickerSnapshots[prev.selectedInstrumentId]
          : undefined;
      const resolvedSpot =
        resolveUnderlyingSpotFromSnapshots(
          prev.tickerSnapshots,
          prev.instruments,
          instrumentId,
          symbol,
          resolvedOptionDetails,
        ) ??
        snap?.lastPrice ??
        nonOptionCandleClose;
      const underlyingSpot = prev.isReplayActive
        ? (nonOptionCandleClose ?? resolvedSpot ?? 50000)
        : (resolvedSpot ?? 50000);
      const now = prev.isReplayActive && lastCandle ? lastCandle.openTimeMs : Date.now();

      let marketPrice = underlyingSpot;
      const resolvedCurrency = order.currency ?? spec.currency;
      const resolvedExchange = order.exchange ?? spec.exchangeType;
      if (resolvedOptionDetails) {
        const optSnap = resolveOptionQuoteSnapshot(prev.tickerSnapshots, resolvedOptionDetails);
        const effSpot =
          resolvedOptionDetails.entrySpotPrice && resolvedOptionDetails.entrySpotPrice > 0
            ? resolvedOptionDetails.entrySpotPrice
            : resolvedSpot && resolvedSpot > 0
              ? resolvedSpot
              : underlyingSpot;
        if (resolvedOptionDetails.lastExchangeQuote && resolvedOptionDetails.lastExchangeQuote > 0) {
          marketPrice = resolvedOptionDetails.lastExchangeQuote;
        } else if (optSnap?.lastPrice && optSnap.lastPrice > 0) {
          marketPrice = optSnap.lastPrice;
        } else {
          marketPrice = evaluateAnchoredOptionPrice(
            {
              ...resolvedOptionDetails,
              riskFreeRate:
                resolvedOptionDetails.riskFreeRate ?? (resolvedCurrency === 'INR' ? 0.07 : 0.045),
            },
            effSpot,
            now,
          ).currentMarkPrice;
        }
      }

      const targetPrice = order.price && order.price > 0 ? order.price : marketPrice;
      const qty = Math.max(spec.minStep, order.qty);

      const isMarket = order.type === 'MARKET';
      const isExecutableLimit =
        order.type === 'LIMIT' &&
        ((order.side === 'BUY' && targetPrice >= marketPrice) ||
          (order.side === 'SELL' && targetPrice <= marketPrice));

      if (isMarket || isExecutableLimit) {
        let fillPrice: number;
        if (order.price && order.price > 0) {
          fillPrice = order.price;
        } else if (!resolvedOptionDetails && order.side === 'BUY' && snap && typeof (snap as any).askPrice === 'number') {
          fillPrice = (snap as any).askPrice;
        } else if (!resolvedOptionDetails && order.side === 'SELL' && snap && typeof (snap as any).bidPrice === 'number') {
          fillPrice = (snap as any).bidPrice;
        } else {
          fillPrice = marketPrice;
        }

        const effSpotForAnchor =
          resolvedOptionDetails?.entrySpotPrice && resolvedOptionDetails.entrySpotPrice > 0
            ? resolvedOptionDetails.entrySpotPrice
            : resolvedSpot && resolvedSpot > 0
              ? resolvedSpot
              : resolvedOptionDetails?.strike || underlyingSpot;
        const entryFee = calculateOrderFees(effectiveSpec, order.side, fillPrice, qty, symbol, effSpotForAnchor);
        const normalizedOptionDetails = resolvedOptionDetails
          ? buildCalibratedOptionDetails(
              resolvedOptionDetails,
              effSpotForAnchor,
              fillPrice,
              now,
              resolvedCurrency,
              false,
            )
          : undefined;
        const initialMetrics = computePositionPnLMetrics(
          effectiveSpec,
          symbol,
          order.side,
          qty,
          multiplier,
          fillPrice,
          fillPrice,
          entryFee,
          prev.tickerSnapshots,
        );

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
          unrealizedPnl: initialMetrics.netPnl,
          unrealizedPnlPercent: initialMetrics.pnlPercent,
          multiplier,
          isReplay: prev.isReplayActive,
          currency: resolvedCurrency,
          exchange: resolvedExchange,
          feesPaid: entryFee,
          optionDetails: normalizedOptionDetails,
          theta: normalizedOptionDetails?.theta,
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
          currency: resolvedCurrency,
          exchange: resolvedExchange,
          feesPaid: entryFee,
          optionDetails: normalizedOptionDetails,
        };

        const nextPositions = [newPos, ...prev.paperPositions];
        const nextOrders = [filledOrder, ...prev.paperOrders];
        const nextAccount = {
          ...prev.paperAccount,
          totalFeesPaid: (prev.paperAccount.totalFeesPaid ?? 0) + entryFee,
        };
        persistPaperTrading(nextAccount, nextPositions, nextOrders, prev.paperTradeHistory);

        return {
          paperPositions: nextPositions,
          paperOrders: nextOrders,
          paperAccount: nextAccount,
        };
      }

      const restingOptionDetails = resolvedOptionDetails
        ? buildCalibratedOptionDetails(
            resolvedOptionDetails,
            resolvedOptionDetails.entrySpotPrice && resolvedOptionDetails.entrySpotPrice > 0
              ? resolvedOptionDetails.entrySpotPrice
              : underlyingSpot,
            marketPrice,
            now,
            resolvedCurrency,
            true,
          )
        : undefined;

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
        currency: resolvedCurrency,
        exchange: resolvedExchange,
        optionDetails: restingOptionDetails,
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
      const now = prev.isReplayActive && lastCandle ? lastCandle.openTimeMs : Date.now();

      const inst = prev.instruments.find((i) => i.id === pos.instrumentId || i.symbol === pos.symbol);
      const spec = getExchangeSpecification(inst, pos.symbol);
      const mult = pos.multiplier ?? spec.contractMultiplier ?? getInstrumentMultiplier(inst, pos.symbol);
      const exitSide = pos.side === 'BUY' ? 'SELL' : 'BUY';

      let exitPrice: number;
      if (exitPriceOverride && exitPriceOverride > 0) {
        exitPrice = exitPriceOverride;
      } else if (pos.optionDetails) {
        const optSnap = resolveOptionQuoteSnapshot(prev.tickerSnapshots, pos.optionDetails);
        const liveOptFallback =
          optSnap?.lastPrice && optSnap.lastPrice > 0
            ? optSnap.lastPrice
            : pos.currentPrice > 0
              ? pos.currentPrice
              : pos.entryPrice;
        if (exitSide === 'BUY' && optSnap && typeof (optSnap as any).askPrice === 'number') {
          exitPrice = (optSnap as any).askPrice;
        } else if (exitSide === 'SELL' && optSnap && typeof (optSnap as any).bidPrice === 'number') {
          exitPrice = (optSnap as any).bidPrice;
        } else {
          exitPrice = liveOptFallback;
        }
      } else {
        const rawExit = prev.isReplayActive
          ? (lastCandle?.close ?? pos.currentPrice)
          : (snap?.lastPrice ?? lastCandle?.close ?? pos.currentPrice);
        if (exitSide === 'BUY' && snap && typeof (snap as any).askPrice === 'number') {
          exitPrice = (snap as any).askPrice;
        } else if (exitSide === 'SELL' && snap && typeof (snap as any).bidPrice === 'number') {
          exitPrice = (snap as any).bidPrice;
        } else {
          exitPrice = rawExit;
        }
      }
      const underlyingSpotForFee = pos.optionDetails
        ? resolveUnderlyingSpotFromSnapshots(
            prev.tickerSnapshots,
            prev.instruments,
            pos.instrumentId,
            pos.symbol,
            pos.optionDetails,
          ) ?? pos.optionDetails.lastExchangeSpot ?? pos.optionDetails.entrySpotPrice
        : undefined;
      const exitFee = calculateOrderFees(spec, exitSide, exitPrice, pos.qty, pos.symbol, underlyingSpotForFee);
      const totalFees = (pos.feesPaid ?? 0) + exitFee;

      const closeMetrics = computePositionPnLMetrics(
        spec,
        pos.symbol,
        pos.side,
        pos.qty,
        mult,
        pos.entryPrice,
        exitPrice,
        totalFees,
        prev.tickerSnapshots,
      );
      const realizedPnl = closeMetrics.netPnl;
      const realizedPnlPercent = closeMetrics.pnlPercent;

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
        currency: pos.currency ?? spec.currency,
        exchange: pos.exchange ?? spec.exchangeType,
        feesPaid: totalFees,
        optionDetails: pos.optionDetails,
      };

      const nextPositions = prev.paperPositions.filter((p) => p.id !== positionId);
      const nextHistory = [tradeRecord, ...prev.paperTradeHistory];
      const nextBalance = prev.paperAccount.balance + realizedPnl;
      const totalUnrealized = nextPositions.reduce((acc, p) => acc + p.unrealizedPnl, 0);
      const nextAccount: PaperAccount = {
        ...prev.paperAccount,
        balance: nextBalance,
        equity: nextBalance + totalUnrealized,
        totalFeesPaid: (prev.paperAccount.totalFeesPaid ?? 0) + exitFee,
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

  evaluatePaperOrdersAndPositions: (priceOrCandle, timeMs, targetKey) =>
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

      const now = timeMs ?? Date.now();
      const effectiveTickTarget = targetKey || prev.selectedInstrumentId || prev.selectedSymbol;
      const isDirectOptionTick = Boolean(effectiveTickTarget && isOptionSymbolLike(effectiveTickTarget));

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
        if (
          !doesPaperItemMatchTickTarget(
            targetKey,
            order.instrumentId,
            order.symbol,
            order.optionDetails,
            prev.selectedInstrumentId,
            prev.selectedSymbol,
          )
        ) {
          continue;
        }

        let evalClose = closePrice;
        let evalHigh = highPrice;
        let evalLow = lowPrice;
        if (order.optionDetails && !isDirectOptionTick) {
          const optAtClose = evaluateAnchoredOptionPrice(
            order.optionDetails,
            closePrice,
            now,
            order.optionDetails.lastExchangeQuote,
            order.createdAtMs,
          ).currentMarkPrice;
          const optAtLow =
            lowPrice === closePrice
              ? optAtClose
              : evaluateAnchoredOptionPrice(
                  order.optionDetails,
                  lowPrice,
                  now,
                  order.optionDetails.lastExchangeQuote,
                  order.createdAtMs,
                ).currentMarkPrice;
          const optAtHigh =
            highPrice === closePrice
              ? optAtClose
              : evaluateAnchoredOptionPrice(
                  order.optionDetails,
                  highPrice,
                  now,
                  order.optionDetails.lastExchangeQuote,
                  order.createdAtMs,
                ).currentMarkPrice;
          evalClose = optAtClose;
          evalLow = Math.min(optAtClose, optAtLow, optAtHigh);
          evalHigh = Math.max(optAtClose, optAtLow, optAtHigh);
        }

        let shouldFill = false;
        if (order.type === 'LIMIT') {
          if (order.side === 'BUY' && evalLow <= order.price) shouldFill = true;
          if (order.side === 'SELL' && evalHigh >= order.price) shouldFill = true;
        } else if (order.type === 'STOP') {
          if (order.side === 'BUY' && evalHigh >= order.price) shouldFill = true;
          if (order.side === 'SELL' && evalLow <= order.price) shouldFill = true;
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
          const spec = getExchangeSpecification(inst, order.symbol);
          const mult = order.multiplier ?? spec.contractMultiplier ?? getInstrumentMultiplier(inst, order.symbol);
          const entryFee = calculateOrderFees(spec, order.side, order.price, order.qty, order.symbol);
          const fillCurrency = order.currency ?? spec.currency;
          let pnl: number;
          let pnlPct: number;
          if (order.optionDetails) {
            pnl =
              order.side === 'BUY'
                ? (evalClose - order.price) * order.qty * mult - entryFee
                : (order.price - evalClose) * order.qty * mult - entryFee;
            pnlPct = order.price > 0 ? (pnl / (order.price * order.qty * mult)) * 100 : 0;
          } else {
            const pnlCalc = calculatePnL(order.price, evalClose, order.side, order.qty, spec, order.symbol);
            pnl = pnlCalc.netPnl;
            pnlPct = pnlCalc.pnlPercent;
          }
          const knownUndSpot = order.optionDetails
            ? resolveUnderlyingSpotFromSnapshots(
                prev.tickerSnapshots,
                prev.instruments,
                order.instrumentId,
                order.symbol,
                order.optionDetails,
              )
            : undefined;
          const enrichedOptionDetails = order.optionDetails
            ? buildCalibratedOptionDetails(
                order.optionDetails,
                isDirectOptionTick
                  ? (knownUndSpot ?? order.optionDetails.lastExchangeSpot ?? order.optionDetails.entrySpotPrice ?? 0)
                  : closePrice,
                evalClose,
                now,
                fillCurrency,
                false,
              )
            : undefined;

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
            currentPrice: evalClose,
            unrealizedPnl: pnl,
            unrealizedPnlPercent: pnlPct,
            multiplier: mult,
            isReplay: order.isReplay ?? prev.isReplayActive,
            currency: fillCurrency,
            exchange: order.exchange ?? spec.exchangeType,
            feesPaid: entryFee,
            optionDetails: enrichedOptionDetails,
            theta: enrichedOptionDetails?.theta,
          });
          positionsChanged = true;
        }
      }

      // 2. Evaluate existing positions
      for (const pos of prev.paperPositions) {
        if (
          !doesPaperItemMatchTickTarget(
            targetKey,
            pos.instrumentId,
            pos.symbol,
            pos.optionDetails,
            prev.selectedInstrumentId,
            prev.selectedSymbol,
          )
        ) {
          remainingPositions.push(pos);
          continue;
        }

        const inst = prev.instruments.find((ins) => ins.id === pos.instrumentId || ins.symbol === pos.symbol);
        const spec = getExchangeSpecification(inst, pos.symbol);
        const mult = pos.multiplier ?? spec.contractMultiplier ?? getInstrumentMultiplier(inst, pos.symbol);

        // Check Options Theta Decay & Dynamic Pricing
        if (pos.optionDetails) {
          let currentOptPrice: number;
          let nextTheta = pos.theta;
          let isExpired = now >= pos.optionDetails.expiryMs;
          let nextOptDetails = pos.optionDetails;

          if (isDirectOptionTick) {
            currentOptPrice = closePrice;
            const liveUndSpot = resolveUnderlyingSpotFromSnapshots(
              prev.tickerSnapshots,
              prev.instruments,
              pos.instrumentId,
              pos.symbol,
              pos.optionDetails,
            );
            const effectiveSpot = liveUndSpot ?? pos.optionDetails.lastExchangeSpot ?? pos.optionDetails.entrySpotPrice;
            if (isExpired) {
              if (effectiveSpot && effectiveSpot > 0) {
                const intrinsicRes = evaluateOptionWithDecay(pos.optionDetails, effectiveSpot, now);
                currentOptPrice = intrinsicRes.currentMarkPrice;
              }
            } else {
              if (effectiveSpot && effectiveSpot > 0) {
                const bsAtOptionTick = evaluateOptionWithDecay(
                  {
                    ...pos.optionDetails,
                    riskFreeRate: pos.optionDetails.riskFreeRate ?? (pos.currency === 'INR' ? 0.07 : 0.045),
                  },
                  effectiveSpot,
                  now,
                );
                if (Number.isFinite(bsAtOptionTick.greeks.theta)) {
                  nextTheta = bsAtOptionTick.greeks.theta;
                }
              } else if (nextTheta !== undefined) {
                nextTheta = normalizeSignedOptionTheta(nextTheta);
              }
              nextOptDetails = {
                ...pos.optionDetails,
                lastExchangeQuote: closePrice,
                lastExchangeQuoteAtMs: now,
                lastExchangeSpot:
                  liveUndSpot && liveUndSpot > 0 ? liveUndSpot : pos.optionDetails.lastExchangeSpot,
                theta: nextTheta ?? pos.optionDetails.theta,
              };
            }
          } else {
            const optResult = evaluateAnchoredOptionPrice(
              {
                ...pos.optionDetails,
                riskFreeRate: pos.optionDetails.riskFreeRate ?? (pos.currency === 'INR' ? 0.07 : 0.045),
              },
              closePrice,
              now,
              pos.entryPrice,
              pos.entryTimeMs,
            );
            currentOptPrice = optResult.currentMarkPrice;
            isExpired = optResult.isExpired;
            nextTheta = optResult.greeks.theta;
          }

          const optSlTp = !isExpired
            ? evaluateOptionSlTpTrigger(pos.side, pos.stopLoss, pos.takeProfit, currentOptPrice)
            : null;

          if (isExpired || optSlTp) {
            const settlePrice = optSlTp ? optSlTp.exitPrice : currentOptPrice;
            const settleReason = optSlTp ? optSlTp.reason : ('EXPIRED' as const);
            const exitSide = pos.side === 'BUY' ? 'SELL' : 'BUY';
            const exitFee = isExpired && settlePrice <= 0.05
              ? 0
              : calculateOrderFees(spec, exitSide, settlePrice, pos.qty, pos.symbol);
            const totalFees = (pos.feesPaid ?? 0) + exitFee;
            const settledPnl =
              pos.side === 'BUY'
                ? (settlePrice - pos.entryPrice) * pos.qty * mult - totalFees
                : (pos.entryPrice - settlePrice) * pos.qty * mult - totalFees;
            const settledPnlPct =
              pos.entryPrice > 0 ? (settledPnl / (pos.entryPrice * pos.qty * mult)) * 100 : 0;

            positionsChanged = true;
            accountBalance += settledPnl;
            newHistory.push({
              id: `trd-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
              instrumentId: pos.instrumentId,
              symbol: pos.symbol,
              side: pos.side,
              qty: pos.qty,
              entryPrice: pos.entryPrice,
              exitPrice: settlePrice,
              entryTimeMs: pos.entryTimeMs,
              exitTimeMs: now,
              realizedPnl: settledPnl,
              realizedPnlPercent: settledPnlPct,
              reason: settleReason,
              multiplier: mult,
              isReplay: pos.isReplay ?? prev.isReplayActive,
              currency: pos.currency ?? spec.currency,
              exchange: pos.exchange ?? spec.exchangeType,
              feesPaid: totalFees,
              optionDetails: nextOptDetails,
            });
            continue;
          }

          const optPnl =
            pos.side === 'BUY'
              ? (currentOptPrice - pos.entryPrice) * pos.qty * mult - (pos.feesPaid ?? 0)
              : (pos.entryPrice - currentOptPrice) * pos.qty * mult - (pos.feesPaid ?? 0);
          const optPnlPct =
            pos.entryPrice > 0 ? (optPnl / (pos.entryPrice * pos.qty * mult)) * 100 : 0;

          if (
            pos.currentPrice !== currentOptPrice ||
            pos.unrealizedPnl !== optPnl ||
            pos.multiplier !== mult ||
            pos.theta !== nextTheta ||
            pos.optionDetails.lastExchangeQuote !== nextOptDetails.lastExchangeQuote ||
            pos.optionDetails.lastExchangeSpot !== nextOptDetails.lastExchangeSpot
          ) {
            positionsChanged = true;
          }
          remainingPositions.push({
            ...pos,
            currentPrice: currentOptPrice,
            unrealizedPnl: optPnl,
            unrealizedPnlPercent: optPnlPct,
            multiplier: mult,
            theta: nextTheta,
            optionDetails: nextOptDetails,
          });
          continue;
        }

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
          const exitSide = pos.side === 'BUY' ? 'SELL' : 'BUY';
          const exitFee = calculateOrderFees(spec, exitSide, exitPrice, pos.qty, pos.symbol);
          const totalFees = (pos.feesPaid ?? 0) + exitFee;
          const settledMetrics = computePositionPnLMetrics(
            spec,
            pos.symbol,
            pos.side,
            pos.qty,
            mult,
            pos.entryPrice,
            exitPrice,
            totalFees,
            prev.tickerSnapshots,
          );
          accountBalance += settledMetrics.netPnl;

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
            realizedPnl: settledMetrics.netPnl,
            realizedPnlPercent: settledMetrics.pnlPercent,
            reason: closedReason,
            multiplier: mult,
            isReplay: pos.isReplay ?? prev.isReplayActive,
            currency: pos.currency ?? spec.currency,
            exchange: pos.exchange ?? spec.exchangeType,
            feesPaid: totalFees,
            optionDetails: pos.optionDetails,
          });
        } else {
          const openMetrics = computePositionPnLMetrics(
            spec,
            pos.symbol,
            pos.side,
            pos.qty,
            mult,
            pos.entryPrice,
            closePrice,
            pos.feesPaid ?? 0,
            prev.tickerSnapshots,
          );
          if (pos.currentPrice !== closePrice || pos.unrealizedPnl !== openMetrics.netPnl || pos.multiplier !== mult) {
            positionsChanged = true;
          }
          remainingPositions.push({
            ...pos,
            currentPrice: closePrice,
            unrealizedPnl: openMetrics.netPnl,
            unrealizedPnlPercent: openMetrics.pnlPercent,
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

      if (newHistory.length > 0 || ordersChanged) {
        persistPaperTrading(nextAccount, remainingPositions, updatedOrders, nextHistory);
      } else {
        schedulePersistPaperTrading(nextAccount, remainingPositions, updatedOrders, nextHistory);
      }

      return {
        paperPositions: remainingPositions,
        paperOrders: updatedOrders,
        paperTradeHistory: nextHistory,
        paperAccount: nextAccount,
      };
    }),

  syncPaperOptionsFromChain: (chain) =>
    set((prev) => {
      if (!chain?.strikes?.length) return {};
      const hasOptionOrders = prev.paperOrders.some((o) => o.status === 'OPEN' && o.optionDetails);
      const hasOptionPositions = prev.paperPositions.some((p) => p.optionDetails);
      if (!hasOptionOrders && !hasOptionPositions) return {};

      const chainUnd = normalizeOptionUnderlyingKey(chain.underlying);
      const chainProviderUpper = (chain.provider || '').toUpperCase();
      const isIndianChain =
        isIndianOptionUnderlying(chain.underlying) ||
        chainProviderUpper === 'NSE' ||
        chainProviderUpper === 'FYERS';
      const chainNow = chain.updatedAtMs || Date.now();
      const chainExpMs = parseOptionExpiryTimestampMs(chain.selectedExpiry, {
        isIndian: isIndianChain,
        fallbackDteDays: chain.dte,
        referenceNowMs: chainNow,
      });

      const byContractSymbol = new Map<string, OptionContractQuote>();
      const byStrikeSide = new Map<string, OptionContractQuote>();
      for (const row of chain.strikes) {
        if (row.call && row.call.ltp > 0) {
          if (row.call.symbol) byContractSymbol.set(row.call.symbol.toUpperCase(), row.call);
          byStrikeSide.set(`${row.strike}:CALL`, row.call);
        }
        if (row.put && row.put.ltp > 0) {
          if (row.put.symbol) byContractSymbol.set(row.put.symbol.toUpperCase(), row.put);
          byStrikeSide.set(`${row.strike}:PUT`, row.put);
        }
      }

      const isPrimaryChainExpiry =
        !chain.availableExpiries?.length || chain.availableExpiries[0] === chain.selectedExpiry;

      const matchChainQuote = (
        details: OptionPositionMeta,
        fallbackSym: string,
      ): OptionContractQuote | undefined => {
        if (details.contractSymbol) {
          const exact = byContractSymbol.get(details.contractSymbol.toUpperCase());
          if (exact) return exact;
        }
        const optUnd = normalizeOptionUnderlyingKey(details.underlyingSymbol || fallbackSym);
        if (optUnd && chainUnd && optUnd !== chainUnd) return undefined;
        const expiryMatches =
          isSameOptionExpiryWindow(details.expiryMs, chainExpMs) ||
          (!details.contractSymbol && isPrimaryChainExpiry && details.expiryMs > chainNow - 86400000);
        if (!expiryMatches) return undefined;
        return byStrikeSide.get(`${details.strike}:${details.optionType}`);
      };

      let positionsChanged = false;
      let ordersChanged = false;
      let accountBalance = prev.paperAccount.balance;
      const newHistory: PaperTradeRecord[] = [];
      const remainingPositions: PaperPosition[] = [];
      const updatedOrders = [...prev.paperOrders];

      for (let i = 0; i < updatedOrders.length; i++) {
        const order = updatedOrders[i];
        if (order.status !== 'OPEN' || !order.optionDetails) continue;
        const quote = matchChainQuote(order.optionDetails, order.symbol);
        if (!quote || quote.ltp <= 0) continue;

        let shouldFill = false;
        if (order.type === 'LIMIT') {
          if (order.side === 'BUY' && quote.ltp <= order.price) shouldFill = true;
          if (order.side === 'SELL' && quote.ltp >= order.price) shouldFill = true;
        } else if (order.type === 'STOP') {
          if (order.side === 'BUY' && quote.ltp >= order.price) shouldFill = true;
          if (order.side === 'SELL' && quote.ltp <= order.price) shouldFill = true;
        }

        const normalizedQuoteTheta = normalizeSignedOptionTheta(quote.theta);
        const refreshedDetails: OptionPositionMeta = {
          ...order.optionDetails,
          contractSymbol: quote.symbol || order.optionDetails.contractSymbol,
          expiryMs: chainExpMs,
          iv: quote.iv ?? order.optionDetails.iv,
          delta: quote.delta ?? order.optionDetails.delta,
          gamma: quote.gamma ?? order.optionDetails.gamma,
          theta: normalizedQuoteTheta ?? normalizeSignedOptionTheta(order.optionDetails.theta),
          vega: quote.vega ?? order.optionDetails.vega,
          riskFreeRate: isIndianChain ? 0.07 : (order.optionDetails.riskFreeRate ?? 0.045),
          lastExchangeQuote: quote.ltp,
          lastExchangeQuoteAtMs: chainNow,
          lastExchangeSpot: chain.spotPrice > 0 ? chain.spotPrice : order.optionDetails.lastExchangeSpot,
        };

        if (shouldFill) {
          ordersChanged = true;
          updatedOrders[i] = {
            ...order,
            status: 'FILLED',
            filledAtMs: chainNow,
            fillPrice: order.price,
            optionDetails: refreshedDetails,
          };
          const inst = prev.instruments.find((ins) => ins.id === order.instrumentId || ins.symbol === order.symbol);
          const spec = getExchangeSpecification(inst, order.symbol);
          const mult = order.multiplier ?? spec.contractMultiplier ?? getInstrumentMultiplier(inst, order.symbol);
          const entryFee = calculateOrderFees(spec, order.side, order.price, order.qty, order.symbol);
          const optPnl =
            order.side === 'BUY'
              ? (quote.ltp - order.price) * order.qty * mult - entryFee
              : (order.price - quote.ltp) * order.qty * mult - entryFee;
          const optPnlPct =
            order.price > 0 ? (optPnl / (order.price * order.qty * mult)) * 100 : 0;

          remainingPositions.push({
            id: `pos-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            instrumentId: order.instrumentId,
            symbol: order.symbol,
            side: order.side,
            qty: order.qty,
            entryPrice: order.price,
            entryTimeMs: chainNow,
            stopLoss: order.stopLoss ?? null,
            takeProfit: order.takeProfit ?? null,
            currentPrice: quote.ltp,
            unrealizedPnl: optPnl,
            unrealizedPnlPercent: optPnlPct,
            multiplier: mult,
            isReplay: order.isReplay ?? prev.isReplayActive,
            currency: order.currency ?? spec.currency,
            exchange: order.exchange ?? spec.exchangeType,
            feesPaid: entryFee,
            optionDetails: refreshedDetails,
            theta: normalizedQuoteTheta,
          });
          positionsChanged = true;
        } else if (order.optionDetails.lastExchangeQuote !== quote.ltp || order.optionDetails.contractSymbol !== quote.symbol) {
          ordersChanged = true;
          updatedOrders[i] = {
            ...order,
            optionDetails: refreshedDetails,
          };
        }
      }

      for (const pos of prev.paperPositions) {
        if (!pos.optionDetails) {
          remainingPositions.push(pos);
          continue;
        }
        const quote = matchChainQuote(pos.optionDetails, pos.symbol);
        if (!quote || quote.ltp <= 0) {
          remainingPositions.push(pos);
          continue;
        }

        const inst = prev.instruments.find((ins) => ins.id === pos.instrumentId || ins.symbol === pos.symbol);
        const spec = getExchangeSpecification(inst, pos.symbol);
        const mult = pos.multiplier ?? spec.contractMultiplier ?? getInstrumentMultiplier(inst, pos.symbol);
        const currentOptPrice = quote.ltp;

        const slTp = evaluateOptionSlTpTrigger(pos.side, pos.stopLoss, pos.takeProfit, currentOptPrice);
        if (slTp) {
          const exitSide = pos.side === 'BUY' ? 'SELL' : 'BUY';
          const exitFee = calculateOrderFees(spec, exitSide, slTp.exitPrice, pos.qty, pos.symbol);
          const totalFees = (pos.feesPaid ?? 0) + exitFee;
          const settledPnl =
            pos.side === 'BUY'
              ? (slTp.exitPrice - pos.entryPrice) * pos.qty * mult - totalFees
              : (pos.entryPrice - slTp.exitPrice) * pos.qty * mult - totalFees;
          const settledPnlPct =
            pos.entryPrice > 0 ? (settledPnl / (pos.entryPrice * pos.qty * mult)) * 100 : 0;
          positionsChanged = true;
          accountBalance += settledPnl;
          newHistory.push({
            id: `trd-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            instrumentId: pos.instrumentId,
            symbol: pos.symbol,
            side: pos.side,
            qty: pos.qty,
            entryPrice: pos.entryPrice,
            exitPrice: slTp.exitPrice,
            entryTimeMs: pos.entryTimeMs,
            exitTimeMs: chainNow,
            realizedPnl: settledPnl,
            realizedPnlPercent: settledPnlPct,
            reason: slTp.reason,
            multiplier: mult,
            isReplay: pos.isReplay ?? prev.isReplayActive,
            currency: pos.currency ?? spec.currency,
            exchange: pos.exchange ?? spec.exchangeType,
            feesPaid: totalFees,
            optionDetails: pos.optionDetails,
          });
          continue;
        }

        const optPnl =
          pos.side === 'BUY'
            ? (currentOptPrice - pos.entryPrice) * pos.qty * mult - (pos.feesPaid ?? 0)
            : (pos.entryPrice - currentOptPrice) * pos.qty * mult - (pos.feesPaid ?? 0);
        const optPnlPct =
          pos.entryPrice > 0 ? (optPnl / (pos.entryPrice * pos.qty * mult)) * 100 : 0;
        const nextTheta = normalizeSignedOptionTheta(quote.theta) ?? normalizeSignedOptionTheta(pos.theta);
        const nextDetails: OptionPositionMeta = {
          ...pos.optionDetails,
          contractSymbol: quote.symbol || pos.optionDetails.contractSymbol,
          expiryMs: chainExpMs,
          iv: quote.iv ?? pos.optionDetails.iv,
          delta: quote.delta ?? pos.optionDetails.delta,
          gamma: quote.gamma ?? pos.optionDetails.gamma,
          theta: nextTheta ?? normalizeSignedOptionTheta(pos.optionDetails.theta),
          vega: quote.vega ?? pos.optionDetails.vega,
          riskFreeRate: isIndianChain ? 0.07 : (pos.optionDetails.riskFreeRate ?? 0.045),
          lastExchangeQuote: currentOptPrice,
          lastExchangeQuoteAtMs: chainNow,
          lastExchangeSpot: chain.spotPrice > 0 ? chain.spotPrice : pos.optionDetails.lastExchangeSpot,
        };

        if (
          pos.currentPrice !== currentOptPrice ||
          pos.unrealizedPnl !== optPnl ||
          pos.theta !== nextTheta ||
          pos.optionDetails.contractSymbol !== nextDetails.contractSymbol ||
          pos.optionDetails.expiryMs !== nextDetails.expiryMs
        ) {
          positionsChanged = true;
        }

        remainingPositions.push({
          ...pos,
          currentPrice: currentOptPrice,
          unrealizedPnl: optPnl,
          unrealizedPnlPercent: optPnlPct,
          multiplier: mult,
          theta: nextTheta,
          optionDetails: nextDetails,
        });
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

      if (newHistory.length > 0 || ordersChanged) {
        persistPaperTrading(nextAccount, remainingPositions, updatedOrders, nextHistory);
      } else {
        schedulePersistPaperTrading(nextAccount, remainingPositions, updatedOrders, nextHistory);
      }

      return {
        paperPositions: remainingPositions,
        paperOrders: updatedOrders,
        paperTradeHistory: nextHistory,
        paperAccount: nextAccount,
      };
    }),

  toggleVisualOrder: () =>
    set((prev) => {
      const nextActive = !prev.isVisualOrderActive;
      return {
        isVisualOrderActive: nextActive,
        draftVisualOrder: nextActive ? prev.draftVisualOrder : null,
      };
    }),

  setDraftVisualOrder: (draftVisualOrder) => set({ draftVisualOrder }),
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
    set((prev) => {
      const nextSettings = sanitizeChartSettings(partial, prev.chartSettings);
      if (
        typeof partial?.tradingShowBuySellButtons === 'boolean' ||
        nextSettings.tradingShowBuySellButtons !== prev.chartSettings.tradingShowBuySellButtons
      ) {
        persistUserScopedBoolPref(
          TRADING_SHOW_BUYSELL_STORAGE_KEY,
          nextSettings.tradingShowBuySellButtons,
          prev.currentUser?.id ?? null,
        );
      }
      return {
        chartSettings: nextSettings,
      };
    }),
  resetChartSettings: () =>
    set((prev) => {
      persistUserScopedBoolPref(
        TRADING_SHOW_BUYSELL_STORAGE_KEY,
        DEFAULT_CHART_SETTINGS.tradingShowBuySellButtons,
        prev.currentUser?.id ?? null,
      );
      return {
        chartSettings: { ...DEFAULT_CHART_SETTINGS },
      };
    }),
  setIsHeatmapActive: (active: boolean) => set({ isHeatmapActive: active }),
  updateHeatmapSettings: (partial) =>
    set((prev) => ({
      heatmapSettings: { ...prev.heatmapSettings, ...partial },
    })),
  resetHeatmapSettings: () =>
    set({
      heatmapSettings: { ...DEFAULT_HEATMAP_SETTINGS },
    }),
  toggleHeatmapOverlay: () =>
    set((prev) => ({
      isHeatmapActive: !prev.isHeatmapActive,
    })),
  updateMarketProfileSettings: (partial) =>
    set((prev) => ({
      marketProfileSettings: { ...prev.marketProfileSettings, ...partial },
    })),
  resetMarketProfileSettings: () =>
    set({
      marketProfileSettings: { ...DEFAULT_MARKET_PROFILE_SETTINGS },
    }),
  toggleMarketProfile: () =>
    set((prev) => {
      const nextActive = !prev.isMarketProfileActive;
      return {
        isMarketProfileActive: nextActive,
        marketProfileSettings: {
          ...prev.marketProfileSettings,
          enabled: nextActive,
        },
      };
    }),
  openMarketProfileSettingsModal: () => set({ isMarketProfileSettingsOpen: true }),
  closeMarketProfileSettingsModal: () => set({ isMarketProfileSettingsOpen: false }),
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
    set((prev) => {
      const provUp = (provider || '').toUpperCase();
      const nextProv = provider
        ? provUp.includes('COINDCX') || provUp.includes('DELTA')
          ? 'DELTA'
          : provUp.includes('NSE') || provUp.includes('FYERS')
            ? 'NSE'
            : 'DERIBIT'
        : prev.optionChainProvider === 'BINANCE'
          ? 'DERIBIT'
          : prev.optionChainProvider || 'DERIBIT';
      return {
        activeWorkspace: 'options',
        isOptionChainOpen: true,
        optionChainUnderlying: underlying.toUpperCase().replace(/(?:USDT|USD)$/i, ''),
        optionChainProvider: nextProv,
      };
    }),
  closeOptionChain: () => set({ isOptionChainOpen: false, activeWorkspace: 'chart' }),
  setOptionChainUnderlying: (underlying) =>
    set({ optionChainUnderlying: underlying.toUpperCase().replace(/(?:USDT|USD)$/i, '') }),
  setOptionChainExpiry: (expiry) => set({ optionChainExpiry: expiry }),
  setOptionChainProvider: (provider) => set({ optionChainProvider: provider }),
  setExnessSettingsModalOpen: (isExnessSettingsModalOpen) => set({ isExnessSettingsModalOpen }),
  setFyersSettingsModalOpen: (isFyersSettingsModalOpen) => set({ isFyersSettingsModalOpen }),
  setUpdateModalOpen: (isUpdateModalOpen) => set({ isUpdateModalOpen }),
  setUpdaterState: (updaterState) => set({ updaterState }),
  dismissUpdateBanner: (version) => set({ dismissedUpdateVersion: version }),
  setUserManualModalOpen: (isUserManualModalOpen) => set({ isUserManualModalOpen }),
  setPythonStudioOpen: (isPythonStudioOpen, mode) =>
    set((prev) => ({
      isPythonStudioOpen,
      pythonStudioInitialMode: mode ?? prev.pythonStudioInitialMode,
    })),
  openPythonStudioWithDraft: (draft) =>
    set({
      isAiAssistantOpen: false,
      isPythonStudioOpen: true,
      pythonStudioInitialMode: draft.mode,
      pythonStudioDraft: { ...draft, nonce: Date.now() },
    }),
  setAiAssistantOpen: (isAiAssistantOpen) => set({ isAiAssistantOpen }),
  setActivePythonOverlay: (scriptId, scriptName, plots, markers = []) =>
    set((prev) => ({
      activePythonOverlays: [
        ...prev.activePythonOverlays.filter((o) => o.scriptId !== scriptId),
        { scriptId, scriptName, plots },
      ],
      activePythonMarkers: markers,
    })),
  removeActivePythonOverlay: (scriptId) =>
    set((prev) => ({
      activePythonOverlays: prev.activePythonOverlays.filter((o) => o.scriptId !== scriptId),
    })),
  clearActivePythonOverlays: () => set({ activePythonOverlays: [], activePythonMarkers: [] }),
  bumpProviderConfigVersion: () => set((prev) => ({ providerConfigVersion: prev.providerConfigVersion + 1 })),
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
      useAppStore.getState().evaluatePaperOrdersAndPositions(candle, candle.openTimeMs, targetKey);
    }
  },
  setTickerSnapshot: (key, snapshot) => {
    if (!key || !snapshot) return;
    const prevSnap = useAppStore.getState().tickerSnapshots[key];
    const unchanged =
      prevSnap &&
      prevSnap.lastPrice === snapshot.lastPrice &&
      prevSnap.changeAbs === snapshot.changeAbs &&
      prevSnap.changePercent === snapshot.changePercent &&
      prevSnap.volume === snapshot.volume &&
      prevSnap.isPartial === snapshot.isPartial;
    if (!unchanged) {
      set((prev) => ({
        tickerSnapshots: {
          ...prev.tickerSnapshots,
          [key]: snapshot,
        },
      }));
    }
    // Also evaluate price alerts and paper orders/positions for watchlist ticker updates
    if (typeof snapshot.lastPrice === 'number' && snapshot.lastPrice > 0) {
      useAppStore.getState().evaluatePriceAlerts(key, snapshot.lastPrice);
      useAppStore.getState().evaluatePaperOrdersAndPositions(snapshot.lastPrice, snapshot.updatedAtMs || Date.now(), key);
    }
  },
  setBatchTickerSnapshots: (batch) => {
    const entries = Object.entries(batch);
    if (entries.length === 0) return;
    const prevSnaps = useAppStore.getState().tickerSnapshots;
    let changed = false;
    for (let i = 0; i < entries.length; i++) {
      const [key, nextSnap] = entries[i];
      const oldSnap = prevSnaps[key];
      if (
        !oldSnap ||
        oldSnap.lastPrice !== nextSnap.lastPrice ||
        oldSnap.changeAbs !== nextSnap.changeAbs ||
        oldSnap.changePercent !== nextSnap.changePercent ||
        oldSnap.volume !== nextSnap.volume ||
        oldSnap.isPartial !== nextSnap.isPartial
      ) {
        changed = true;
        break;
      }
    }
    if (changed) {
      set((prev) => ({
        tickerSnapshots: {
          ...prev.tickerSnapshots,
          ...batch,
        },
      }));
    }
    const state = useAppStore.getState();
    if (state.alerts.some((a) => a.status === 'ACTIVE')) {
      for (let i = 0; i < entries.length; i++) {
        const [key, snap] = entries[i];
        if (snap.lastPrice > 0) {
          useAppStore.getState().evaluatePriceAlerts(key, snap.lastPrice);
        }
      }
    }
  },
  setWorkspaceLayout: (partial) =>
    set((prev) => {
      const nextLayout = sanitizeWorkspaceLayout(partial, prev.workspaceLayout);
      const nextOpen = nextLayout.paperBuySellWidgetOpen ?? prev.isPaperBuySellWidgetOpen;
      if (typeof partial?.paperBuySellWidgetOpen === 'boolean') {
        persistUserScopedBoolPref(
          PAPER_BUYSELL_WIDGET_STORAGE_KEY,
          nextOpen,
          prev.currentUser?.id ?? null,
        );
      }
      return {
        workspaceLayout: nextLayout,
        multiChartLayout: nextLayout.multiChartLayout || prev.multiChartLayout,
        isPaperBuySellWidgetOpen: nextOpen,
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
      const { chartSettings, workspaceLayout, isPaperBuySellWidgetOpen, isHistoricalTradeLevelsVisible } =
        hydrateChartAndLayoutWithBuySellPersistence(
          chartRaw,
          layoutRaw,
          prev.currentUser?.id ?? null,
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
        volumeProfileSettings: normalizeVolumeProfilePocColor(profile.volumeProfileSettings, DEFAULT_VOLUME_PROFILE_SETTINGS),
        frvpSettings: normalizeVolumeProfilePocColor(profile.frvpSettings, DEFAULT_FRVP_SETTINGS),
        svpSettings: normalizeVolumeProfilePocColor(profile.svpSettings, DEFAULT_SVP_SETTINGS),
        pvpSettings: normalizeVolumeProfilePocColor(profile.pvpSettings, DEFAULT_PVP_SETTINGS),
        avpSettings: normalizeVolumeProfilePocColor(profile.avpSettings, DEFAULT_AVP_SETTINGS),
        isFRVPSettingsModalOpen: false,
        frvpSettingsModalTarget: 'frvp',
        chartVisibleLogicalRange: profile.chartVisibleLogicalRange ?? null,
        savedLogicalRanges: {
          ...profile.savedLogicalRanges,
          ...(((ws?.chart_logical_range?.value as { savedLogicalRanges?: Record<string, { from: number; to: number }> } | undefined)?.savedLogicalRanges) ?? {}),
        },
        chartTemplates: sanitizeChartTemplates(templatesRaw),
        workspaceLayout,
        isPaperBuySellWidgetOpen,
        isHistoricalTradeLevelsVisible,
        ...mergeHydratedScannerAndWorkspace(prev, profile),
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
      const { chartSettings, workspaceLayout, isPaperBuySellWidgetOpen, isHistoricalTradeLevelsVisible } =
        hydrateChartAndLayoutWithBuySellPersistence(
          ws.chart_settings?.value ?? null,
          ws.workspace_layout?.value ?? null,
          session.user?.id ?? null,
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
        volumeProfileSettings: normalizeVolumeProfilePocColor(profile.volumeProfileSettings, DEFAULT_VOLUME_PROFILE_SETTINGS),
        frvpSettings: normalizeVolumeProfilePocColor(profile.frvpSettings, DEFAULT_FRVP_SETTINGS),
        svpSettings: normalizeVolumeProfilePocColor(profile.svpSettings, DEFAULT_SVP_SETTINGS),
        pvpSettings: normalizeVolumeProfilePocColor(profile.pvpSettings, DEFAULT_PVP_SETTINGS),
        avpSettings: normalizeVolumeProfilePocColor(profile.avpSettings, DEFAULT_AVP_SETTINGS),
        isFRVPSettingsModalOpen: false,
        frvpSettingsModalTarget: 'frvp',
        chartVisibleLogicalRange: profile.chartVisibleLogicalRange ?? null,
        savedLogicalRanges: {
          ...profile.savedLogicalRanges,
          ...(((ws?.chart_logical_range?.value as { savedLogicalRanges?: Record<string, { from: number; to: number }> } | undefined)?.savedLogicalRanges) ?? {}),
        },
        chartTemplates: sanitizeChartTemplates(templatesRaw),
        workspaceLayout,
        isPaperBuySellWidgetOpen,
        isHistoricalTradeLevelsVisible,
        ...mergeHydratedScannerAndWorkspace(prev, profile),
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

  clearAuthSessionAndResetWorkspace: () => {
    clearUserScopedBoolPref(PAPER_BUYSELL_WIDGET_STORAGE_KEY);
    clearUserScopedBoolPref(PAPER_HISTORICAL_LEVELS_STORAGE_KEY);
    clearUserScopedBoolPref(TRADING_SHOW_BUYSELL_STORAGE_KEY);
    const defaultTab = createDefaultChartTab();
    persistChartTabs([defaultTab], defaultTab.id);
    set({
      authState: 'UNAUTHENTICATED',
      currentUser: null,
      authRememberMe: false,
      authSessionExpiresAt: null,
      legacyImportAvailable: false,
      cloudSyncActive: false,
      chartTabs: [defaultTab],
      activeTabId: defaultTab.id,
      appTheme: DEFAULT_USER_WORKSPACE_PREFERENCES.theme,
  uiStyle: readSavedUiStyle(),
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
      isPaperBuySellWidgetOpen: DEFAULT_WORKSPACE_LAYOUT.paperBuySellWidgetOpen ?? true,
      isHistoricalTradeLevelsVisible: false,
      activeWorkspace: 'chart',
      scannerPreferences: cloneScannerPreferences(DEFAULT_SCANNER_PREFERENCES),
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
      isUpdateModalOpen: false,
      isUserManualModalOpen: false,
      isPythonStudioOpen: false,
      isAiAssistantOpen: false,
      pythonStudioDraft: null,
      activePythonOverlays: [],
      activePythonMarkers: [],
      settingsModalSection: null,
      isHeaderSearchOpen: false,
      headerSearchTargetWatchlistId: null,
      streamState: 'DISCONNECTED',
      streamChannel: null,
      streamError: null,
      liveUpdatesCount: 0,
      latestLiveCandle: null,
      tickerSnapshots: {},
    });
  },

  setAppTheme: (appTheme) => set({ appTheme }),
  setUiStyle: (uiStyle) => {
    try {
      if (typeof window !== 'undefined' && typeof window.localStorage?.setItem === 'function') {
        window.localStorage.setItem('insiderview_ui_style', uiStyle);
      }
    } catch {}
    set({ uiStyle });
  },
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
  addSymbolToWatchlist: (watchlistId, instrumentId) => {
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
    }));
  },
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
  toggleSymbolInWatchlist: (watchlistId, instrumentId) => {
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
    }));
  },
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
  toggleDrawModeLocked: () => set((prev) => ({ drawModeLocked: !prev.drawModeLocked })),
  setDrawModeLocked: (drawModeLocked) => set({ drawModeLocked }),
  setActiveSticker: (activeSticker) => set({ activeSticker }),
  triggerChartZoom: (direction) => set({ chartZoomTrigger: { direction, timestamp: Date.now() } }),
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

      const tabExchange = partialTab?.exchange || deriveExchangeFromInstrumentId(instrumentId, symbol);
      const newId = partialTab?.id || `tab-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const newTab: ChartTabItem = {
        id: newId,
        title: partialTab?.title ?? `${symbol} · ${timeframe}`,
        instrumentId,
        symbol,
        exchange: tabExchange,
        timeframe,
        chartType,
        tabType: partialTab?.tabType,
        optionChainUnderlying: partialTab?.optionChainUnderlying,
        optionChainProvider: partialTab?.optionChainProvider,
      };

      const updatedTabs = [...prev.chartTabs, newTab];
      persistChartTabs(updatedTabs, newId);

      // Register option instrument in instruments if not present
      let updatedInstruments = prev.instruments;
      const isOption = isOptionSymbolLike(symbol, instrumentId);
      if (isOption && !prev.instruments.some((i) => i.id === instrumentId || i.symbol === symbol)) {
        const parsedOpt = parseOptionContract(symbol);
        const isIndianOpt = isIndianOptionSymbol(symbol, instrumentId);
        const optInst: Instrument = {
          id: instrumentId,
          symbol,
          displayName: symbol,
          assetCategory: 'OPTIONS',
          dataProvider: isIndianOpt ? 'FYERS' : 'DERIBIT',
          productType: 'OPTIONS',
          baseCurrency: parsedOpt.underlying || 'BTC',
          quoteCurrency: isIndianOpt ? 'INR' : 'USDT',
          pipSize: isIndianOpt ? 0.05 : 0.1,
          pricePrecision: 2,
          isActive: true,
          feedStatus: 'CONNECTED',
        };
        updatedInstruments = [...prev.instruments, optInst];
      }

      return {
        instruments: updatedInstruments,
        chartTabs: updatedTabs,
        activeTabId: newId,
        activeWorkspace:
          partialTab?.tabType === 'option-chain'
            ? 'options'
            : partialTab?.tabType === 'scanner'
              ? 'scanner'
              : 'chart',
        selectedInstrumentId: instrumentId,
        selectedSymbol: symbol,
        selectedExchange: tabExchange !== 'ALL' ? tabExchange : prev.selectedExchange,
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

  openOptionChainTab: (underlying, provider) => {
    set((prev) => {
      const activeTab = prev.chartTabs.find((t) => t.id === prev.activeTabId);
      const rawUnd = underlying || prev.optionChainUnderlying || activeTab?.symbol || 'BTC';
      const targetUnderlying = rawUnd.replace(/USDT|USD|B-|_/g, '').toUpperCase() || 'BTC';
      const targetProvider = provider || (prev.optionChainProvider === 'BINANCE' ? 'DERIBIT' : prev.optionChainProvider) || 'DERIBIT';
      const tabTitle = `Option Chain · ${targetUnderlying}`;

      // Check if an option chain tab already exists for this underlying
      const existingTab = prev.chartTabs.find(
        (t) =>
          t.tabType === 'option-chain' &&
          (t.optionChainUnderlying?.toUpperCase() === targetUnderlying.toUpperCase() ||
            t.symbol?.toUpperCase() === targetUnderlying.toUpperCase()),
      );

      if (existingTab) {
        persistChartTabs(prev.chartTabs, existingTab.id);
        return {
          activeTabId: existingTab.id,
          selectedSymbol: targetUnderlying,
          isOptionChainOpen: false,
          optionChainUnderlying: targetUnderlying,
          optionChainProvider: targetProvider,
        };
      }

      const newId = `tab-opt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const newTab: ChartTabItem = {
        id: newId,
        title: tabTitle,
        instrumentId: `OPTION:${targetUnderlying}`,
        symbol: targetUnderlying,
        timeframe: '1m',
        chartType: 'candlestick',
        tabType: 'option-chain',
        optionChainUnderlying: targetUnderlying,
        optionChainProvider: targetProvider,
      };

      const updatedTabs = [...prev.chartTabs, newTab];
      persistChartTabs(updatedTabs, newId);

      return {
        chartTabs: updatedTabs,
        activeTabId: newId,
        selectedSymbol: targetUnderlying,
        isOptionChainOpen: false,
        optionChainUnderlying: targetUnderlying,
        optionChainProvider: targetProvider,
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

        const nextExchange = nextActiveTab.exchange || deriveExchangeFromInstrumentId(nextActiveTab.instrumentId, nextActiveTab.symbol);

        if (nextActiveTab.tabType === 'option-chain') {
          const und = nextActiveTab.optionChainUnderlying || nextActiveTab.symbol || 'BTC';
          return {
            chartTabs: updatedTabs,
            activeTabId: nextActiveId,
            activeWorkspace: 'options',
            selectedSymbol: und,
            selectedExchange: nextExchange !== 'ALL' ? nextExchange : prev.selectedExchange,
            optionChainUnderlying: und,
            optionChainProvider: nextActiveTab.optionChainProvider || (prev.optionChainProvider === 'BINANCE' ? 'DERIBIT' : prev.optionChainProvider) || 'DERIBIT',
          };
        }

        if (nextActiveTab.tabType === 'scanner') {
          return {
            chartTabs: updatedTabs,
            activeTabId: nextActiveId,
            activeWorkspace: 'scanner',
          };
        }

        return {
          chartTabs: updatedTabs,
          activeTabId: nextActiveId,
          activeWorkspace: 'chart',
          selectedInstrumentId: nextActiveTab.instrumentId,
          selectedSymbol: nextActiveTab.symbol,
          selectedExchange: nextExchange !== 'ALL' ? nextExchange : prev.selectedExchange,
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
      const targetTab = prev.chartTabs.find((t) => t.id === tabId);
      if (!targetTab) return prev;
      const targetWorkspace =
        targetTab.tabType === 'option-chain'
          ? 'options'
          : targetTab.tabType === 'scanner'
            ? 'scanner'
            : 'chart';
      if (
        prev.activeTabId === tabId &&
        prev.selectedSymbol === targetTab.symbol &&
        prev.activeWorkspace === targetWorkspace
      ) {
        return prev;
      }

      persistChartTabs(prev.chartTabs, tabId);

      const targetExchange = targetTab.exchange || deriveExchangeFromInstrumentId(targetTab.instrumentId, targetTab.symbol);

      if (targetTab.tabType === 'option-chain') {
        const und = targetTab.optionChainUnderlying || targetTab.symbol || 'BTC';
        return {
          activeTabId: tabId,
          activeWorkspace: 'options',
          selectedSymbol: und,
          selectedExchange: targetExchange !== 'ALL' ? targetExchange : prev.selectedExchange,
          optionChainUnderlying: und,
          optionChainProvider: targetTab.optionChainProvider || (prev.optionChainProvider === 'BINANCE' ? 'DERIBIT' : prev.optionChainProvider) || 'DERIBIT',
        };
      }

      if (targetTab.tabType === 'scanner') {
        return {
          activeTabId: tabId,
          activeWorkspace: 'scanner',
        };
      }

      // Ensure option instrument is in instruments if not present
      let updatedInstruments = prev.instruments;
      const isOption = isOptionSymbolLike(targetTab.symbol, targetTab.instrumentId);
      if (isOption && !prev.instruments.some((i) => i.id === targetTab.instrumentId || i.symbol === targetTab.symbol)) {
        const parsedOpt = parseOptionContract(targetTab.symbol);
        const isIndianOpt = isIndianOptionSymbol(targetTab.symbol, targetTab.instrumentId);
        const optInst: Instrument = {
          id: targetTab.instrumentId,
          symbol: targetTab.symbol,
          displayName: targetTab.symbol,
          assetCategory: 'OPTIONS',
          dataProvider: isIndianOpt ? 'FYERS' : 'DERIBIT',
          productType: 'OPTIONS',
          baseCurrency: parsedOpt.underlying || 'BTC',
          quoteCurrency: isIndianOpt ? 'INR' : 'USDT',
          pipSize: isIndianOpt ? 0.05 : 0.1,
          pricePrecision: 2,
          isActive: true,
          feedStatus: 'CONNECTED',
        };
        updatedInstruments = [...prev.instruments, optInst];
      }

      return {
        instruments: updatedInstruments,
        activeTabId: tabId,
        activeWorkspace: 'chart',
        selectedInstrumentId: targetTab.instrumentId,
        selectedSymbol: targetTab.symbol,
        selectedExchange: targetExchange !== 'ALL' ? targetExchange : prev.selectedExchange,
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

  reorderChartTabs: (fromIndex, toIndex) => {
    set((prev) => {
      if (
        fromIndex < 0 ||
        fromIndex >= prev.chartTabs.length ||
        toIndex < 0 ||
        toIndex >= prev.chartTabs.length ||
        fromIndex === toIndex
      ) {
        return prev;
      }
      const updatedTabs = [...prev.chartTabs];
      const [movedTab] = updatedTabs.splice(fromIndex, 1);
      updatedTabs.splice(toIndex, 0, movedTab);
      persistChartTabs(updatedTabs, prev.activeTabId);
      return { chartTabs: updatedTabs };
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
      if (toastToTrigger) {
        persistPriceAlerts(nextAlerts);
      } else {
        schedulePersistPriceAlerts(nextAlerts);
      }

      return {
        alerts: nextAlerts,
        activeTriggeredAlertToast: toastToTrigger ?? prev.activeTriggeredAlertToast,
      };
    });
  },

  addUnifiedAlert: (alert) => {
    set((prev) => {
      if (prev.unifiedAlerts.some((a) => a.id === alert.id)) {
        return prev;
      }
      const updated = [alert, ...prev.unifiedAlerts].slice(0, 500);
      return {
        unifiedAlerts: updated,
        activeUnifiedAlertToast: alert,
      };
    });
  },

  dismissUnifiedAlert: (alertId) => {
    set((prev) => ({
      unifiedAlerts: prev.unifiedAlerts.map((a) =>
        a.id === alertId ? { ...a, lifecycleState: 'DISMISSED' as const } : a
      ),
      activeUnifiedAlertToast:
        prev.activeUnifiedAlertToast?.id === alertId ? null : prev.activeUnifiedAlertToast,
    }));
  },

  acknowledgeUnifiedAlert: (alertId) => {
    set((prev) => ({
      unifiedAlerts: prev.unifiedAlerts.map((a) =>
        a.id === alertId ? { ...a, lifecycleState: 'ACKNOWLEDGED' as const } : a
      ),
    }));
  },

  clearAllUnifiedAlerts: () => {
    set({ unifiedAlerts: [], activeUnifiedAlertToast: null });
  },

  navigateToAlertChart: (alert) => {
    const symbolOrId = alert.instrumentId || alert.symbol;
    useAppStore.getState().setSelectedSymbol(symbolOrId);
    useAppStore.getState().dismissUnifiedAlert(alert.id);
    set({ inspectedAlertEvent: alert });
  },

  activeWorkspace:
    initialActiveTab?.tabType === 'scanner'
      ? 'scanner'
      : initialActiveTab?.tabType === 'option-chain'
        ? 'options'
        : 'chart',
  setActiveWorkspace: (activeWorkspace) =>
    set((prev) => {
      if (activeWorkspace === 'options') {
        const activeInst = prev.instruments.find((i) => i.id === prev.selectedInstrumentId);
        const instProv = (activeInst?.dataProvider || '').toUpperCase();
        const idAndSym = activeInst ? `${activeInst.id} ${activeInst.symbol} ${activeInst.providerSymbol || ''}`.toUpperCase() : '';
        const isBse = idAndSym.includes('BSE:') || idAndSym.includes('SENSEX') || idAndSym.includes('BANKEX');
        const isNse = Boolean(activeInst && (instProv === 'FYERS' || idAndSym.includes('NSE:')) && !isBse);

        const cleanNse = isNse
          ? (activeInst!.baseCurrency || activeInst!.symbol || 'NIFTY').toUpperCase().replace(/\s+/g, '')
          : '';
        const targetUnderlying = isNse
          ? (cleanNse === 'NIFTY50' ? 'NIFTY' : cleanNse === 'NIFTYBANK' ? 'BANKNIFTY' : cleanNse || 'NIFTY')
          : (prev.optionChainUnderlying || 'BTC').replace(/USDT|USD|B-|_/g, '').toUpperCase() || 'BTC';
        const targetProvider = isNse
          ? 'NSE'
          : (prev.optionChainProvider === 'BINANCE' ? 'DERIBIT' : prev.optionChainProvider) || 'DERIBIT';

        const existingOptTab = prev.chartTabs.find(
          (t) =>
            t.tabType === 'option-chain' &&
            (t.optionChainUnderlying?.toUpperCase() === targetUnderlying ||
              t.symbol?.toUpperCase() === targetUnderlying) &&
            ((t.optionChainProvider || 'DERIBIT').toUpperCase() === targetProvider.toUpperCase()),
        );

        let nextTabs = prev.chartTabs;
        let nextActiveTabId = prev.activeTabId;
        if (existingOptTab) {
          nextActiveTabId = existingOptTab.id;
        } else {
          const newId = `tab-opt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          const newTab: ChartTabItem = {
            id: newId,
            title: `Option Chain · ${targetUnderlying}`,
            instrumentId: `OPTION:${targetUnderlying}`,
            symbol: targetUnderlying,
            timeframe: '1m',
            chartType: 'candlestick',
            tabType: 'option-chain',
            optionChainUnderlying: targetUnderlying,
            optionChainProvider: targetProvider,
          };
          nextTabs = [...prev.chartTabs, newTab];
          nextActiveTabId = newId;
        }
        persistChartTabs(nextTabs, nextActiveTabId);

        return {
          activeWorkspace,
          chartTabs: nextTabs,
          activeTabId: nextActiveTabId,
          optionChainProvider: targetProvider,
          optionChainUnderlying: targetUnderlying,
          ...(isNse ? { optionChainExpiry: '' } : {}),
        };
      }
      if (activeWorkspace === 'scanner') {
        const scannerCount = prev.chartTabs.filter((t) => t.tabType === 'scanner').length + 1;
        const newId = `tab-scan-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const newTab: ChartTabItem = {
          id: newId,
          title: scannerCount === 1 ? 'Scanner' : `Scanner #${scannerCount}`,
          instrumentId: 'SCANNER',
          symbol: 'SCANNER',
          timeframe: '1m',
          chartType: 'candlestick',
          tabType: 'scanner',
        };
        const nextTabs = [...prev.chartTabs, newTab];
        persistChartTabs(nextTabs, newId);
        return {
          activeWorkspace,
          chartTabs: nextTabs,
          activeTabId: newId,
        };
      }
      return { activeWorkspace };
    }),
  updateScannerPreferences: (partial) =>
    set((prev) => {
      const next = sanitizeScannerPreferences(
        {
          activeTool: partial.activeTool ?? prev.scannerPreferences.activeTool,
          strikePicker: partial.strikePicker
            ? { ...prev.scannerPreferences.strikePicker, ...partial.strikePicker }
            : prev.scannerPreferences.strikePicker,
          nseMovers: partial.nseMovers
            ? { ...prev.scannerPreferences.nseMovers, ...partial.nseMovers }
            : prev.scannerPreferences.nseMovers,
          optionWalls: partial.optionWalls
            ? { ...prev.scannerPreferences.optionWalls, ...partial.optionWalls }
            : prev.scannerPreferences.optionWalls,
          fiiDii: partial.fiiDii
            ? { ...prev.scannerPreferences.fiiDii, ...partial.fiiDii }
            : prev.scannerPreferences.fiiDii,
          sectorRotation: partial.sectorRotation
            ? { ...prev.scannerPreferences.sectorRotation, ...partial.sectorRotation }
            : prev.scannerPreferences.sectorRotation,
          foBuildup: partial.foBuildup
            ? { ...prev.scannerPreferences.foBuildup, ...partial.foBuildup }
            : prev.scannerPreferences.foBuildup,
          delivery: partial.delivery
            ? { ...prev.scannerPreferences.delivery, ...partial.delivery }
            : prev.scannerPreferences.delivery,
          foBan: partial.foBan
            ? { ...prev.scannerPreferences.foBan, ...partial.foBan }
            : prev.scannerPreferences.foBan,
          eventCalendar: partial.eventCalendar
            ? { ...prev.scannerPreferences.eventCalendar, ...partial.eventCalendar }
            : prev.scannerPreferences.eventCalendar,
          strategyPayoff: partial.strategyPayoff
            ? { ...prev.scannerPreferences.strategyPayoff, ...partial.strategyPayoff }
            : prev.scannerPreferences.strategyPayoff,
          orderflow: partial.orderflow
            ? { ...prev.scannerPreferences.orderflow, ...partial.orderflow }
            : prev.scannerPreferences.orderflow,
        },
        prev.scannerPreferences,
      );
      persistScannerPreferences(next);
      return { scannerPreferences: next };
    }),

  scanners: [],
  setScanners: (scanners) => set({ scanners }),
  scannerStatuses: {},
  setScannerStatus: (status) =>
    set((prev) => ({
      scannerStatuses: {
        ...prev.scannerStatuses,
        [status.scanner_id]: status,
      },
    })),
  setAllScannerStatuses: (statuses) =>
    set(() => {
      const map: Record<string, ScannerRuntimeStatus> = {};
      for (const st of statuses) {
        map[st.scanner_id] = st;
      }
      return { scannerStatuses: map };
    }),
  selectedScannerId: null,
  setSelectedScannerId: (selectedScannerId) => set({ selectedScannerId }),
  isScannerConfigModalOpen: false,
  setScannerConfigModalOpen: (isScannerConfigModalOpen) => set({ isScannerConfigModalOpen }),
  scannerConfigToEdit: null,
  setScannerConfigToEdit: (scannerConfigToEdit) => set({ scannerConfigToEdit }),
  inspectedAlertEvent: null,
  setInspectedAlertEvent: (inspectedAlertEvent) => set({ inspectedAlertEvent }),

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
  clearDrawings: (targetIdOrSymbol, secondaryKey) =>
    set((prev) => {
      const t1 = targetIdOrSymbol?.trim().toUpperCase();
      const t2 = secondaryKey?.trim().toUpperCase();
      const nextDrawings = t1 || t2
        ? prev.drawings.filter((d) => {
            const dInst = d.instrumentId?.trim().toUpperCase();
            const dSym = (d as any).symbol?.trim().toUpperCase();
            if (t1 && (dInst === t1 || dSym === t1)) return false;
            if (t2 && (dInst === t2 || dSym === t2)) return false;
            if (t1 && dInst?.replace(/^SYM:/i, '') === t1.replace(/^SYM:/i, '')) return false;
            if (t2 && dInst?.replace(/^SYM:/i, '') === t2.replace(/^SYM:/i, '')) return false;
            if (t1 && dInst?.replace(/^OPTION:/i, '') === t1.replace(/^OPTION:/i, '')) return false;
            if (t2 && dInst?.replace(/^OPTION:/i, '') === t2.replace(/^OPTION:/i, '')) return false;
            return true;
          })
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
