import { sharedCloudSyncClient } from '../services/cloudSyncClient';
import {
  type AppThemeId,
  type CategoryFilter,
  type ChartSettings,
  type ChartSettingsTemplate,
  type ChartTabItem,
  type ChartType,
  type ExchangeFilter,
  type FootprintDisplaySettings,
  type IndicatorConfig,
  type IndicatorTemplate,
  type IndicatorTemplateOverlaySnapshot,
  type IndicatorTypeId,
  type RightDockTab,
  type SavedPayoffStrategy,
  type DeliverySignalFilter,
  type DeliveryUniverse,
  type EventCalendarCategory,
  type EventCalendarUniverse,
  type EventCalendarWindow,
  type FiiDiiChartMode,
  type FoBanSortBy,
  type FoBanViewFilter,
  type FoBuildupBucketFilter,
  type FoBuildupHorizon,
  type FoBuildupScope,
  type ScannerFiiDiiPrefs,
  type ScannerNseMoversPrefs,
  type ScannerOptionWallsPrefs,
  type ScannerOrderflowPrefs,
  type ScannerPayoffLegPref,
  type ScannerStrategyPayoffPrefs,
  type ScannerStrikePickerPrefs,
  type ScannerToolId,
  type ScannerWorkspacePrefs,
  type SectorRotationFilter,
  type SectorRotationTimeframe,
  type StrategyPayoffTemplateId,
  type Timeframe,
  type UserWatchlistCollection,
  type UserWorkspacePreferences,
  type InstitutionalVolumeBubbleSettings,
  type VolumeBubbleMode,
  type VolumeProfileSettings,
  type WatchlistViewPrefs,
  type WorkspaceLayoutSettings,
  type MultiChartLayoutMode,
  DEFAULT_VOLUME_PROFILE_SETTINGS,
  DEFAULT_FRVP_SETTINGS,
  DEFAULT_SVP_SETTINGS,
  DEFAULT_PVP_SETTINGS,
  DEFAULT_AVP_SETTINGS,
  DEFAULT_VOLUME_BUBBLE_SETTINGS,
  DEFAULT_ADP_SETTINGS,
  DEFAULT_FRDP_SETTINGS,
  DEFAULT_VDP_SETTINGS,
  DEFAULT_MARKET_PROFILE_SETTINGS,
  MarketProfileSettings,
  DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS,
  type VdtPeriodicPeriod,
  type VdtTripleProfileScopeMode,
  type VdtTripleProfileSettings,
  DEFAULT_LIQUIDITY_RADAR_SETTINGS,
  type LiquidityRadarGhostWindowSec,
  type LiquidityRadarSensitivity,
  type LiquidityRadarSettings,
} from '../types/market';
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
import { getIndicatorMeta } from '../chart-engine/indicators';
import { DEFAULT_CHART_SETTINGS, sanitizeChartSettings } from '../chart-engine/chart-settings';
import { DEFAULT_FOOTPRINT_SETTINGS, sanitizeFootprintSettings } from '../chart-engine/footprint';
import {
  isSecondsTimeframe,
  isTickTimeframe,
  isValidCanonicalTimeframe,
  sortTimeframesAscending,
} from '../utils/timeframe';
import type { AppState } from './types';
import {
  WATCHLIST_MIN_WIDTH,
  WATCHLIST_MAX_WIDTH,
  LEFT_PANEL_MIN_WIDTH,
  LEFT_PANEL_MAX_WIDTH,
  DEFAULT_WORKSPACE_LAYOUT,
  persistChartTabs,
  isPopoutWindowContext,
  capLogicalRangesRecord,
  PAPER_BUYSELL_WIDGET_STORAGE_KEY,
  PAPER_HISTORICAL_LEVELS_STORAGE_KEY,
  TRADING_SHOW_BUYSELL_STORAGE_KEY,
  persistUserScopedBoolPref,
  resolveUserScopedBoolFallback,
  DEFAULT_WATCHLISTS,
  DEFAULT_WATCHLIST_VIEW_PREFS,
  DEFAULT_INDICATORS,
  normalizeStoredOptionProvider,
} from './storageHelpers';

export const SCANNER_PREFS_STORAGE_KEY = 'insiderview_scanner_prefs';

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

export function sanitizePayoffLegs(raw: unknown): ScannerPayoffLegPref[] {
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

export function sanitizeSavedPayoffStrategies(raw: unknown): SavedPayoffStrategy[] {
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
    r.activeTool === 'insider-pulse' ||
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

export function loadInitialScannerPreferences(): ScannerWorkspacePrefs {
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

export function persistScannerPreferences(prefs: ScannerWorkspacePrefs) {
  try {
    if (typeof window !== 'undefined') {
      if (window.location?.search && new URLSearchParams(window.location.search).get('popout') === '1') {
        return;
      }
      window.localStorage?.setItem(SCANNER_PREFS_STORAGE_KEY, JSON.stringify(prefs));
    }
  } catch {}
}

export function mergeHydratedScannerAndWorkspace(
  prev: AppState,
  profile: UserWorkspacePreferences,
): Partial<AppState> {
  const scannerPreferences = sanitizeScannerPreferences(
    profile.scannerPreferences,
    loadInitialScannerPreferences(),
  );
  persistScannerPreferences(scannerPreferences);

  const patch: Partial<AppState> = { scannerPreferences };

  if (Array.isArray(profile.chartTabs) && profile.chartTabs.length > 0 && !isPopoutWindowContext()) {
    const resolvedActiveId =
      profile.activeTabId && profile.chartTabs.some((t) => t.id === profile.activeTabId)
        ? profile.activeTabId
        : profile.chartTabs[0].id;
    patch.chartTabs = profile.chartTabs;
    patch.activeTabId = resolvedActiveId;
    persistChartTabs(profile.chartTabs, resolvedActiveId);
  }

  if (
    profile.activeWorkspace === 'chart' ||
    profile.activeWorkspace === 'options' ||
    profile.activeWorkspace === 'scanner' ||
    profile.activeWorkspace === 'journal'
  ) {
    patch.activeWorkspace = profile.activeWorkspace;
  }

  const tabsToInspect = patch.chartTabs ?? prev.chartTabs;
  if (profile.activeWorkspace === 'scanner' && !tabsToInspect.some((t) => t.tabType === 'scanner')) {
    const scannerCount = tabsToInspect.filter((t) => t.tabType === 'scanner').length + 1;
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
    const nextTabs = [...tabsToInspect, newTab];
    persistChartTabs(nextTabs, newId);
    patch.chartTabs = nextTabs;
    patch.activeTabId = newId;
  } else if (profile.activeWorkspace === 'calendar' && !tabsToInspect.some((t) => t.tabType === 'calendar')) {
    const newId = `tab-calendar-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const newTab: ChartTabItem = {
      id: newId,
      title: 'Economic Calendar',
      instrumentId: 'CALENDAR',
      symbol: 'CALENDAR',
      timeframe: '1D',
      chartType: 'candlestick',
      tabType: 'calendar',
    };
    const nextTabs = [...tabsToInspect, newTab];
    persistChartTabs(nextTabs, newId);
    patch.chartTabs = nextTabs;
    patch.activeTabId = newId;
  } else if (profile.activeWorkspace === 'cot' && !tabsToInspect.some((t) => t.tabType === 'cot')) {
    const newId = `tab-cot-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const newTab: ChartTabItem = {
      id: newId,
      title: 'COT Report',
      instrumentId: 'COT',
      symbol: 'COT',
      timeframe: '1W',
      chartType: 'candlestick',
      tabType: 'cot',
    };
    const nextTabs = [...tabsToInspect, newTab];
    persistChartTabs(nextTabs, newId);
    patch.chartTabs = nextTabs;
    patch.activeTabId = newId;
  } else if (profile.activeWorkspace === 'journal' && !tabsToInspect.some((t) => t.tabType === 'journal')) {
    const newId = `tab-journal-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const newTab: ChartTabItem = {
      id: newId,
      title: 'Trading Journal',
      instrumentId: 'JOURNAL',
      symbol: 'JOURNAL',
      timeframe: '1D',
      chartType: 'candlestick',
      tabType: 'journal',
    };
    const nextTabs = [...tabsToInspect, newTab];
    persistChartTabs(nextTabs, newId);
    patch.chartTabs = nextTabs;
    patch.activeTabId = newId;
  }

  return patch;
}

export function sanitizeVdtTripleProfileSettings(
  raw: unknown,
  fallback: VdtTripleProfileSettings = DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS,
): VdtTripleProfileSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...fallback };
  }
  const r = raw as Record<string, unknown>;
  const scope: VdtTripleProfileScopeMode =
    r.scope === 'visible' ||
    r.scope === 'session' ||
    r.scope === 'periodic' ||
    r.scope === 'last_n'
      ? r.scope
      : fallback.scope;
  const periodicPeriod: VdtPeriodicPeriod =
    r.periodicPeriod === '15m' ||
    r.periodicPeriod === '1h' ||
    r.periodicPeriod === '4h' ||
    r.periodicPeriod === '1D' ||
    r.periodicPeriod === '1W' ||
    r.periodicPeriod === '1M' ||
    r.periodicPeriod === '3M'
      ? r.periodicPeriod
      : fallback.periodicPeriod;
  const clampInt = (v: unknown, min: number, max: number, fb: number) =>
    typeof v === 'number' && Number.isFinite(v)
      ? Math.max(min, Math.min(max, Math.round(v)))
      : fb;
  const clampFloat = (v: unknown, min: number, max: number, fb: number) =>
    typeof v === 'number' && Number.isFinite(v)
      ? Number(Math.max(min, Math.min(max, v)).toFixed(2))
      : fb;

  return {
    enabled: typeof r.enabled === 'boolean' ? r.enabled : fallback.enabled,
    hidden: typeof r.hidden === 'boolean' ? r.hidden : Boolean(fallback.hidden),
    scope,
    periodicPeriod,
    lookbackBars: clampInt(r.lookbackBars, 40, 600, fallback.lookbackBars),
    rowCount: clampInt(r.rowCount, 16, 96, fallback.rowCount),
    widthPercent: clampInt(r.widthPercent, 14, 40, fallback.widthPercent),
    confluenceThreshold: clampFloat(r.confluenceThreshold, 0.35, 0.9, fallback.confluenceThreshold),
    showTopHud: typeof r.showTopHud === 'boolean' ? r.showTopHud : fallback.showTopHud,
    showConfluenceZones:
      typeof r.showConfluenceZones === 'boolean'
        ? r.showConfluenceZones
        : fallback.showConfluenceZones,
    showTimeBracket:
      typeof r.showTimeBracket === 'boolean' ? r.showTimeBracket : fallback.showTimeBracket,
    showVwapLine: typeof r.showVwapLine === 'boolean' ? r.showVwapLine : fallback.showVwapLine,
    dimLvnRows: typeof r.dimLvnRows === 'boolean' ? r.dimLvnRows : fallback.dimLvnRows,
  };
}

export function sanitizeLiquidityRadarSettings(
  raw: unknown,
  fallback: LiquidityRadarSettings = DEFAULT_LIQUIDITY_RADAR_SETTINGS,
): LiquidityRadarSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...fallback };
  }
  const r = raw as Record<string, unknown>;
  const sensitivity: LiquidityRadarSensitivity =
    r.sensitivity === 'conservative' ||
    r.sensitivity === 'balanced' ||
    r.sensitivity === 'aggressive'
      ? r.sensitivity
      : fallback.sensitivity;
  const ghostWindowSec: LiquidityRadarGhostWindowSec =
    r.ghostWindowSec === 30 ||
    r.ghostWindowSec === 60 ||
    r.ghostWindowSec === 90 ||
    r.ghostWindowSec === 180
      ? r.ghostWindowSec
      : fallback.ghostWindowSec;
  const clampInt = (v: unknown, min: number, max: number, fb: number) =>
    typeof v === 'number' && Number.isFinite(v)
      ? Math.max(min, Math.min(max, Math.round(v)))
      : fb;

  return {
    enabled: typeof r.enabled === 'boolean' ? r.enabled : fallback.enabled,
    hidden: typeof r.hidden === 'boolean' ? r.hidden : Boolean(fallback.hidden),
    showGhostDom:
      typeof r.showGhostDom === 'boolean' ? r.showGhostDom : fallback.showGhostDom,
    showWhaleRails:
      typeof r.showWhaleRails === 'boolean' ? r.showWhaleRails : fallback.showWhaleRails,
    showSpoofAlerts:
      typeof r.showSpoofAlerts === 'boolean' ? r.showSpoofAlerts : fallback.showSpoofAlerts,
    showIcebergBadges:
      typeof r.showIcebergBadges === 'boolean'
        ? r.showIcebergBadges
        : fallback.showIcebergBadges,
    multiVenueWideRange:
      typeof r.multiVenueWideRange === 'boolean'
        ? r.multiVenueWideRange
        : (fallback.multiVenueWideRange ?? true),
    showHistoricalHeatmapRibbon:
      typeof r.showHistoricalHeatmapRibbon === 'boolean'
        ? r.showHistoricalHeatmapRibbon
        : (fallback.showHistoricalHeatmapRibbon ?? true),
    ribbonOpacity:
      typeof r.ribbonOpacity === 'number' && Number.isFinite(r.ribbonOpacity)
        ? Math.max(0.15, Math.min(0.85, Number(r.ribbonOpacity.toFixed(2))))
        : (fallback.ribbonOpacity ?? 0.38),
    showLiquidations:
      typeof r.showLiquidations === 'boolean'
        ? r.showLiquidations
        : (fallback.showLiquidations ?? true),
    sensitivity,
    ghostWindowSec,
    domWidthPx: clampInt(r.domWidthPx, 52, 130, fallback.domWidthPx),
    maxRailsPerSide: clampInt(r.maxRailsPerSide, 2, 10, fallback.maxRailsPerSide),
  };
}

export const DEFAULT_USER_WORKSPACE_PREFERENCES: UserWorkspacePreferences = {
  theme: 'dark',
  watchlists: DEFAULT_WATCHLISTS,
  activeWatchlistId: 'default',
  watchlistViewPrefs: { ...DEFAULT_WATCHLIST_VIEW_PREFS },
  selectedExchange: 'ALL',
  categoryFilter: 'ALL',
  selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
  selectedSymbol: 'BTCUSDT',
  rightDockTab: 'watchlist',
  activeChartType: 'candlestick',
  favoriteChartTypes: ['candlestick', 'line', 'heikin-ashi', 'renko'],
  activeTimeframe: '1h',
  favoriteTimeframes: ['1m', '15m', '1h', '4h', '1D'],
  customTimeframes: [],
  favoriteDrawingTools: [
    'trendline',
    'hline',
    'vline',
    'rectangle',
    'path',
    'text',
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
  volumeBubbleSettings: { ...DEFAULT_VOLUME_BUBBLE_SETTINGS },
  adpSettings: { ...DEFAULT_ADP_SETTINGS },
  frdpSettings: { ...DEFAULT_FRDP_SETTINGS },
  vdpSettings: { ...DEFAULT_VDP_SETTINGS },
  vdtProfileSettings: { ...DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS },
  liquidityRadarSettings: { ...DEFAULT_LIQUIDITY_RADAR_SETTINGS },
  chartVisibleLogicalRange: null,
  savedLogicalRanges: {},
  scannerPreferences: cloneScannerPreferences(DEFAULT_SCANNER_PREFERENCES),
};

export const ALLOWED_CHART_TYPES_SET = new Set<ChartType>([
  'candlestick',
  'volume-candles',
  'line',
  'hollow-candles',
  'heikin-ashi',
  'renko',
  'line-break',
  'range-bars',
  'point-and-figure',
  'footprint',
]);

export const VALID_RIGHT_DOCK_TABS = new Set<RightDockTab>([
  'watchlist',
  'orderbook',
  'timesales',
  'alerts',
  'pulse',
  'calendar',
  'objects',
  'indicators',
  'papertrading',
  'profile',
]);

export const REMOVED_LEGACY_INDICATOR_TYPES = new Set([
  'bar_delta',
  'wma',
  'hma',
  'stoch',
  'adx',
  'ichimoku',
  'obv',
  'pivot',
  'bar_statistics',
]);

export function inferIndicatorTypeId(rawId: unknown, rawTypeId: unknown): IndicatorTypeId {
  const validTypes: IndicatorTypeId[] = [
    'sma',
    'ema',
    'bb',
    'vwap',
    'rsi',
    'macd',
    'atr',
    'supertrend',
    'volume',
    'cvd',
    'pace_of_tape',
  ];
  if (typeof rawTypeId === 'string' && validTypes.includes(rawTypeId as IndicatorTypeId)) {
    return rawTypeId as IndicatorTypeId;
  }
  const s = typeof rawId === 'string' ? rawId.toLowerCase() : '';
  if (s.startsWith('sma')) return 'sma';
  if (s.startsWith('bb') || s.includes('bollinger')) return 'bb';
  if (s.startsWith('vwap')) return 'vwap';
  if (s.startsWith('rsi')) return 'rsi';
  if (s.startsWith('macd')) return 'macd';
  if (s.startsWith('atr')) return 'atr';
  if (s.startsWith('supertrend')) return 'supertrend';
  if (s.startsWith('volume')) return 'volume';
  if (s.startsWith('cvd')) return 'cvd';
  if (s.startsWith('pace_of_tape')) return 'pace_of_tape';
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

export const ALLOWED_DRAWING_TOOLS = new Set<ChartDrawingObject['tool']>([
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
  'avwap',
  'adp',
  'frdp',
  'frvdt',
]);

export const ALLOWED_LINE_STYLES = new Set<DrawingLineStyle>(['solid', 'dashed', 'dotted']);
export const ALLOWED_FONT_FAMILIES = new Set<DrawingFontFamily>([
  'Segoe UI',
  'Bahnschrift',
  'Trebuchet MS',
  'Cascadia Mono',
  'Georgia',
  'Inter',
  'monospace',
  'serif',
]);
export const ALLOWED_ALIGN_V = new Set<DrawingTextAlignV>(['top', 'middle', 'bottom']);
export const ALLOWED_ALIGN_H = new Set<DrawingTextAlignH>(['left', 'center', 'right']);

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
    alwaysShowStats:
      typeof item.alwaysShowStats === 'boolean' ? item.alwaysShowStats : defaults.alwaysShowStats,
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
    infoOpacity: Number(
      clampNum(item.infoOpacity, 0.05, 1.0, defaults.infoOpacity).toFixed(2),
    ),
    avwapSource:
      item.avwapSource === 'hlc3' ||
      item.avwapSource === 'close' ||
      item.avwapSource === 'hl2' ||
      item.avwapSource === 'ohlc4'
        ? item.avwapSource
        : defaults.avwapSource,
    avwapBand1Enabled:
      typeof item.avwapBand1Enabled === 'boolean'
        ? item.avwapBand1Enabled
        : defaults.avwapBand1Enabled,
    avwapBand2Enabled:
      typeof item.avwapBand2Enabled === 'boolean'
        ? item.avwapBand2Enabled
        : defaults.avwapBand2Enabled,
    avwapBand3Enabled:
      typeof item.avwapBand3Enabled === 'boolean'
        ? item.avwapBand3Enabled
        : defaults.avwapBand3Enabled,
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
    const createdAtMs =
      typeof item.createdAtMs === 'number' && Number.isFinite(item.createdAtMs)
        ? item.createdAtMs
        : Date.now();
    const updatedAtMs =
      typeof item.updatedAtMs === 'number' && Number.isFinite(item.updatedAtMs) && item.updatedAtMs > 0
        ? item.updatedAtMs
        : undefined;
    out.push({
      ...styled,
      id: item.id.trim().slice(0, 80),
      instrumentId: item.instrumentId.trim().toUpperCase(),
      tool,
      points,
      createdAtMs,
      ...(updatedAtMs !== undefined ? { updatedAtMs } : {}),
    });
  }
  // Keep newest 2,000 drawings if cap is ever exceeded (never silently drop newest tail)
  return out.length > 2000 ? out.slice(-2000) : out;
}

export function mergeSameUserHydratedDrawings(
  existing: readonly ChartDrawingObject[],
  hydrated: readonly ChartDrawingObject[],
): ChartDrawingObject[] {
  const byId = new Map<string, ChartDrawingObject>();
  const getTs = (d: ChartDrawingObject): number =>
    Number(d.updatedAtMs ?? d.createdAtMs ?? 0) || 0;
  for (const d of hydrated) {
    const tombTs = sharedCloudSyncClient.getTombstoneTimestamp('drawing', d.id);
    if (tombTs > 0 && tombTs >= getTs(d)) continue;
    byId.set(d.id, d);
  }
  for (const d of existing) {
    const tombTs = sharedCloudSyncClient.getTombstoneTimestamp('drawing', d.id);
    if (tombTs > 0 && tombTs >= getTs(d)) continue;
    const prev = byId.get(d.id);
    if (!prev || getTs(d) >= getTs(prev)) {
      byId.set(d.id, d);
    }
  }
  return Array.from(byId.values());
}

export function reconcileUndoRedoDrawingsForSync(
  prevDrawings: readonly ChartDrawingObject[],
  nextDrawings: readonly ChartDrawingObject[],
): ChartDrawingObject[] {
  const nowMs = Date.now();
  const prevById = new Map(prevDrawings.map((d) => [d.id, d]));
  const nextIds = new Set(nextDrawings.map((d) => d.id));
  const removedEntries: Array<{ entityType: 'drawing'; entityKey: string; deletedAtMs: number }> = [];
  const clearedEntries: Array<{ entityType: 'drawing'; entityKey: string }> = [];

  for (const d of prevDrawings) {
    if (!nextIds.has(d.id)) {
      removedEntries.push({ entityType: 'drawing', entityKey: d.id, deletedAtMs: nowMs });
    }
  }

  const stampedNext = nextDrawings.map((d) => {
    const prevD = prevById.get(d.id);
    const tombTs = sharedCloudSyncClient.getTombstoneTimestamp('drawing', d.id);
    if (tombTs > 0) {
      clearedEntries.push({ entityType: 'drawing', entityKey: d.id });
    }
    const isRestoredOrChanged = !prevD || prevD !== d || tombTs > 0;
    if (!isRestoredOrChanged) return d;
    const prevTs = Number(d.updatedAtMs ?? d.createdAtMs ?? 0) || 0;
    return {
      ...d,
      updatedAtMs: Math.max(nowMs, tombTs + 1, prevTs + 1),
    };
  });

  if (clearedEntries.length > 0) {
    sharedCloudSyncClient.clearLocalDeletions(clearedEntries);
  }
  if (removedEntries.length > 0 && sharedCloudSyncClient.hasActiveSession()) {
    sharedCloudSyncClient.recordLocalDeletions(removedEntries);
  }
  return stampedNext;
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

export function sanitizeIndicatorTemplates(raw: unknown): IndicatorTemplate[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: IndicatorTemplate[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim().slice(0, 64) : '';
    const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim().slice(0, 48) : '';
    if (!id || !name) continue;
    const rawIndicators = Array.isArray(obj.indicators)
      ? (obj.indicators as IndicatorConfig[]).filter(
          (ind) => ind && typeof ind === 'object' && typeof ind.typeId === 'string',
        )
      : [];
    const rawOv =
      obj.overlays && typeof obj.overlays === 'object' && !Array.isArray(obj.overlays)
        ? (obj.overlays as Partial<IndicatorTemplateOverlaySnapshot>)
        : {};
    const overlays: IndicatorTemplateOverlaySnapshot = {
      volumeProfileEnabled: Boolean(rawOv.volumeProfileEnabled),
      svpEnabled: Boolean(rawOv.svpEnabled),
      pvpEnabled: Boolean(rawOv.pvpEnabled),
      vdpEnabled: Boolean(rawOv.vdpEnabled),
      marketProfileEnabled: Boolean(rawOv.marketProfileEnabled),
      vdtProfileEnabled: Boolean(rawOv.vdtProfileEnabled),
      volumeBubblesEnabled: Boolean(rawOv.volumeBubblesEnabled),
      htfCandlesEnabled: Boolean(rawOv.htfCandlesEnabled),
      economicNewsEnabled: Boolean(rawOv.economicNewsEnabled),
      periodSeparatorsEnabled: Boolean(rawOv.periodSeparatorsEnabled),
      tradingSessionsEnabled: Boolean(rawOv.tradingSessionsEnabled),
      showVolume: Boolean(rawOv.showVolume),
      ...(rawOv.htfCandlesMode === 'single' ||
      rawOv.htfCandlesMode === 'custom' ||
      rawOv.htfCandlesMode === 'auto'
        ? { htfCandlesMode: rawOv.htfCandlesMode }
        : {}),
      ...(typeof rawOv.htfCandlesCustomTimeframes === 'string'
        ? { htfCandlesCustomTimeframes: rawOv.htfCandlesCustomTimeframes }
        : {}),
      ...(typeof rawOv.periodSeparatorAutoMode === 'boolean'
        ? { periodSeparatorAutoMode: rawOv.periodSeparatorAutoMode }
        : {}),
      ...(typeof rawOv.showDayBreak === 'boolean' ? { showDayBreak: rawOv.showDayBreak } : {}),
      ...(typeof rawOv.showWeekBreak === 'boolean' ? { showWeekBreak: rawOv.showWeekBreak } : {}),
      ...(typeof rawOv.showMonthBreak === 'boolean' ? { showMonthBreak: rawOv.showMonthBreak } : {}),
      ...(typeof rawOv.showYearBreak === 'boolean' ? { showYearBreak: rawOv.showYearBreak } : {}),
      ...(typeof rawOv.showPrevDayHighLow === 'boolean'
        ? { showPrevDayHighLow: rawOv.showPrevDayHighLow }
        : {}),
      ...(typeof rawOv.showPrevWeekHighLow === 'boolean'
        ? { showPrevWeekHighLow: rawOv.showPrevWeekHighLow }
        : {}),
      ...(typeof rawOv.showPrevMonthHighLow === 'boolean'
        ? { showPrevMonthHighLow: rawOv.showPrevMonthHighLow }
        : {}),
      ...(typeof rawOv.showPrevYearHighLow === 'boolean'
        ? { showPrevYearHighLow: rawOv.showPrevYearHighLow }
        : {}),
      ...(rawOv.pvpPeriod ? { pvpPeriod: rawOv.pvpPeriod } : {}),
      ...(typeof rawOv.pvpPeriodMultiplier === 'number' && Number.isFinite(rawOv.pvpPeriodMultiplier)
        ? { pvpPeriodMultiplier: rawOv.pvpPeriodMultiplier }
        : {}),
      ...(rawOv.volumeBubbleMode ? { volumeBubbleMode: rawOv.volumeBubbleMode } : {}),
      ...(typeof rawOv.hvnProfileEnabled === 'boolean'
        ? { hvnProfileEnabled: rawOv.hvnProfileEnabled }
        : {}),
      ...(typeof rawOv.imbalanceLevelsEnabled === 'boolean'
        ? { imbalanceLevelsEnabled: rawOv.imbalanceLevelsEnabled }
        : {}),
      ...(typeof rawOv.heavyAbsorptionEnabled === 'boolean'
        ? { heavyAbsorptionEnabled: rawOv.heavyAbsorptionEnabled }
        : {}),
      ...(typeof rawOv.divergenceMarkersEnabled === 'boolean'
        ? { divergenceMarkersEnabled: rawOv.divergenceMarkersEnabled }
        : {}),
      ...(typeof rawOv.footprintEnabled === 'boolean'
        ? { footprintEnabled: rawOv.footprintEnabled }
        : {}),
    };
    out.push({
      id,
      name,
      favorite: Boolean(obj.favorite),
      indicators: rawIndicators.map((ind) => ({
        ...ind,
        params: { ...(ind.params ?? {}) },
      })),
      overlays,
      rememberTimeframe: Boolean(obj.rememberTimeframe),
      ...(typeof obj.timeframe === 'string' ? { timeframe: obj.timeframe as Timeframe } : {}),
      rememberChartType: Boolean(obj.rememberChartType),
      ...(typeof obj.chartType === 'string' ? { chartType: obj.chartType as ChartType } : {}),
      createdAt:
        typeof obj.createdAt === 'string' && obj.createdAt ? obj.createdAt : new Date().toISOString(),
      updatedAt:
        typeof obj.updatedAt === 'string' && obj.updatedAt ? obj.updatedAt : new Date().toISOString(),
    });
    if (out.length >= 30) break;
  }
  return out;
}

const VALID_BUBBLE_MODES = new Set<VolumeBubbleMode>(['auto', 'scalp', 'day', 'swing']);

export function sanitizeVolumeBubbleSettings(
  raw?: Partial<InstitutionalVolumeBubbleSettings> | null,
): InstitutionalVolumeBubbleSettings {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_VOLUME_BUBBLE_SETTINGS };
  const d = DEFAULT_VOLUME_BUBBLE_SETTINGS;
  const clampNum = (v: unknown, min: number, max: number, fallback: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : fallback;
  const mode: VolumeBubbleMode =
    typeof raw.mode === 'string' && VALID_BUBBLE_MODES.has(raw.mode as VolumeBubbleMode)
      ? (raw.mode as VolumeBubbleMode)
      : d.mode;
  const minR = Math.round(clampNum(raw.minRadiusPx, 3, 14, d.minRadiusPx));
  const maxR = Math.round(clampNum(raw.maxRadiusPx, Math.max(minR + 4, 12), 40, d.maxRadiusPx));
  return {
    enabled: Boolean(raw.enabled),
    hidden: Boolean(raw.hidden),
    mode,
    percentileCutoff: clampNum(raw.percentileCutoff, 80, 99.8, d.percentileCutoff),
    minRelativeVolume: clampNum(raw.minRelativeVolume, 1.0, 6.0, d.minRelativeVolume),
    useTimeOfDayNorm: raw.useTimeOfDayNorm !== false,
    useNotionalUsd: raw.useNotionalUsd !== false,
    maxVisibleBubbles: Math.round(clampNum(raw.maxVisibleBubbles, 8, 100, d.maxVisibleBubbles)),
    minRadiusPx: minR,
    maxRadiusPx: maxR,
    collisionMergeRatio: clampNum(raw.collisionMergeRatio, 0.35, 0.95, d.collisionMergeRatio),
    showDeltaSplit: raw.showDeltaSplit !== false,
    showTrappedRing: raw.showTrappedRing !== false,
    showInstitutionalRays: raw.showInstitutionalRays !== false,
    contextKeyLevelDimming: Boolean(raw.contextKeyLevelDimming),
    showVolumeText: raw.showVolumeText !== false,
    opacity: clampNum(raw.opacity, 0.2, 1.0, d.opacity),
    buyColor: typeof raw.buyColor === 'string' && raw.buyColor.trim() ? raw.buyColor : d.buyColor,
    sellColor: typeof raw.sellColor === 'string' && raw.sellColor.trim() ? raw.sellColor : d.sellColor,
    neutralColor:
      typeof raw.neutralColor === 'string' && raw.neutralColor.trim() ? raw.neutralColor : d.neutralColor,
    trappedColor:
      typeof raw.trappedColor === 'string' && raw.trappedColor.trim() ? raw.trappedColor : d.trappedColor,
    rayColor: typeof raw.rayColor === 'string' && raw.rayColor.trim() ? raw.rayColor : d.rayColor,
  };
}

const VALID_PVP_PERIODS = new Set([
  '15m',
  '30m',
  '1h',
  '2h',
  '4h',
  '1D',
  '1W',
  '1M',
  '3M',
]);
const VALID_PVP_BOUNDARIES = new Set(['auto', 'utc', 'ny_close', 'ist']);

export function normalizeVolumeProfilePocColor(
  settings?: VolumeProfileSettings | null,
  defaultSettings: VolumeProfileSettings = DEFAULT_VOLUME_PROFILE_SETTINGS,
): VolumeProfileSettings {
  if (!settings || typeof settings !== 'object') {
    return {
      ...defaultSettings,
      visibility: { ...defaultSettings.visibility },
    };
  }
  const merged: VolumeProfileSettings = {
    ...defaultSettings,
    ...settings,
    visibility:
      settings.visibility && typeof settings.visibility === 'object'
        ? { ...defaultSettings.visibility, ...settings.visibility }
        : { ...defaultSettings.visibility },
  };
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
  if (typeof merged.rowSize !== 'number' || !Number.isFinite(merged.rowSize)) {
    merged.rowSize = defaultSettings.rowSize;
  } else {
    merged.rowSize = Math.max(10, Math.min(300, Math.round(merged.rowSize)));
  }
  if (typeof merged.valueAreaPercent !== 'number' || !Number.isFinite(merged.valueAreaPercent)) {
    merged.valueAreaPercent = defaultSettings.valueAreaPercent;
  } else {
    merged.valueAreaPercent = Math.max(1, Math.min(100, Math.round(merged.valueAreaPercent)));
  }
  if (typeof merged.widthPercent !== 'number' || !Number.isFinite(merged.widthPercent)) {
    merged.widthPercent = defaultSettings.widthPercent;
  } else {
    merged.widthPercent = Math.max(5, Math.min(100, Math.round(merged.widthPercent)));
  }
  if (typeof merged.valueAreaOpacity !== 'number' || !Number.isFinite(merged.valueAreaOpacity)) {
    merged.valueAreaOpacity = defaultSettings.valueAreaOpacity;
  } else {
    merged.valueAreaOpacity = Math.max(0.05, Math.min(1, merged.valueAreaOpacity));
  }
  if (
    typeof merged.outsideValueAreaOpacity !== 'number' ||
    !Number.isFinite(merged.outsideValueAreaOpacity)
  ) {
    merged.outsideValueAreaOpacity = defaultSettings.outsideValueAreaOpacity;
  } else {
    merged.outsideValueAreaOpacity = Math.max(0.02, Math.min(1, merged.outsideValueAreaOpacity));
  }
  if (merged.period !== undefined && !VALID_PVP_PERIODS.has(merged.period)) {
    merged.period = defaultSettings.period ?? '1W';
  }
  if (merged.periodMultiplier !== undefined) {
    merged.periodMultiplier =
      typeof merged.periodMultiplier === 'number' && Number.isFinite(merged.periodMultiplier)
        ? Math.max(1, Math.min(12, Math.round(merged.periodMultiplier)))
        : defaultSettings.periodMultiplier ?? 1;
  }
  if (merged.periodBoundary !== undefined && !VALID_PVP_BOUNDARIES.has(merged.periodBoundary)) {
    merged.periodBoundary = defaultSettings.periodBoundary ?? 'auto';
  }
  if (merged.maxPeriods !== undefined) {
    merged.maxPeriods =
      typeof merged.maxPeriods === 'number' && Number.isFinite(merged.maxPeriods)
        ? Math.max(0, Math.min(100, Math.round(merged.maxPeriods)))
        : defaultSettings.maxPeriods ?? 20;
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
        : raw.theme === 'nebula'
          ? 'nebula'
          : 'dark';
  const selectedExchange: ExchangeFilter =
    raw.selectedExchange === 'BINANCE' ||
    raw.selectedExchange === 'COINDCX' ||
    raw.selectedExchange === 'EXNESS_API' ||
    raw.selectedExchange === 'FYERS'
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
  const rawChartType = raw.activeChartType === 'footprint-inner' ? 'footprint' : raw.activeChartType;
  const activeChartType: ChartType = ALLOWED_CHART_TYPES_SET.has(rawChartType as ChartType)
    ? (rawChartType as ChartType)
    : d.activeChartType;
  const activeTimeframe: Timeframe =
    isValidCanonicalTimeframe(raw.activeTimeframe) &&
    !isSecondsTimeframe(raw.activeTimeframe) &&
    !isTickTimeframe(raw.activeTimeframe)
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
              w.symbols
                .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
                .map((s) => s.trim().toUpperCase())
                .filter((s) => !s.startsWith('DELTA:') && !s.startsWith('DELTA_INDIA:')),
            ),
          ).slice(0, 200)
        : [],
    }));
  if (watchlists.length === 0) {
    watchlists.push(...d.watchlists.map((w) => ({ ...w, symbols: [...w.symbols] })));
  }

  const BUILTIN_TIMEFRAME_SET = new Set<string>([
    '1m',
    '3m',
    '5m',
    '15m',
    '30m',
    '1h',
    '2h',
    '4h',
    '6h',
    '12h',
    '1D',
    '1W',
    '1M',
  ]);
  const customTimeframes = sortTimeframesAscending(
    Array.isArray(raw.customTimeframes)
      ? Array.from(
          new Set(
            raw.customTimeframes.filter(
              (t): t is string =>
                isValidCanonicalTimeframe(t) && !isSecondsTimeframe(t) && !isTickTimeframe(t),
            ),
          ),
        ).slice(0, 12)
      : [],
  );
  const customTimeframeSet = new Set(customTimeframes);
  const favoriteTimeframes = sortTimeframesAscending(
    Array.isArray(raw.favoriteTimeframes)
      ? Array.from(
          new Set(
            raw.favoriteTimeframes.filter(
              (t): t is Timeframe =>
                isValidCanonicalTimeframe(t) &&
                !isSecondsTimeframe(t) &&
                !isTickTimeframe(t) &&
                (BUILTIN_TIMEFRAME_SET.has(t) || customTimeframeSet.has(t)),
            ),
          ),
        )
      : [...d.favoriteTimeframes],
  );
  const favoriteTimeframesUpdatedAtMs =
    typeof raw.favoriteTimeframesUpdatedAtMs === 'number' &&
    Number.isFinite(raw.favoriteTimeframesUpdatedAtMs) &&
    raw.favoriteTimeframesUpdatedAtMs >= 0
      ? Math.floor(raw.favoriteTimeframesUpdatedAtMs)
      : 0;
  const customTimeframesUpdatedAtMs =
    typeof raw.customTimeframesUpdatedAtMs === 'number' &&
    Number.isFinite(raw.customTimeframesUpdatedAtMs) &&
    raw.customTimeframesUpdatedAtMs >= 0
      ? Math.floor(raw.customTimeframesUpdatedAtMs)
      : 0;
  const favoriteChartTypes = Array.isArray(raw.favoriteChartTypes)
    ? (raw.favoriteChartTypes.filter((c) => ALLOWED_CHART_TYPES_SET.has(c as ChartType)) as ChartType[])
    : [...d.favoriteChartTypes];
  const favoriteDrawingTools = Array.isArray(raw.favoriteDrawingTools)
    ? Array.from(
        new Set(raw.favoriteDrawingTools.filter((t): t is string => typeof t === 'string' && t.trim().length > 0)),
      ).slice(0, 32)
    : [...d.favoriteDrawingTools];
  const indicators: IndicatorConfig[] = Array.isArray(raw.indicators)
    ? raw.indicators
        .filter((ind): ind is Record<string, unknown> => {
          if (!ind || typeof ind !== 'object') return false;
          // Auto-clean removed legacy indicator records from older workspaces
          const rawType = String(ind.typeId || '').toLowerCase();
          const rawId = typeof ind.id === 'string' ? ind.id.toLowerCase() : '';
          if (
            REMOVED_LEGACY_INDICATOR_TYPES.has(rawType) ||
            Array.from(REMOVED_LEGACY_INDICATOR_TYPES).some((legacy) => rawId.startsWith(legacy))
          ) {
            return false;
          }
          // Auto-clean legacy default EMA (20) / RSI (14) disabled stubs from older saved workspaces
          if ((ind.id === 'ema20' || ind.id === 'rsi14') && !ind.enabled) {
            return false;
          }
          return true;
        })
        .slice(0, 20)
        .map((ind) => {
          const typeId = inferIndicatorTypeId(ind.id, ind.typeId);
          const meta = getIndicatorMeta(typeId);
          return {
            id: typeof ind.id === 'string' && ind.id.trim() ? ind.id : `${typeId}-${Math.random().toString(36).slice(2, 6)}`,
            typeId,
            name: typeof ind.name === 'string' && ind.name.trim() ? ind.name : meta.name,
            enabled: Boolean(ind.enabled),
            color: typeof ind.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(ind.color) ? ind.color : meta.defaultColor,
            ...(typeof ind.lineWidth === 'number' && Number.isFinite(ind.lineWidth)
              ? { lineWidth: Math.max(1, Math.min(4, Math.round(ind.lineWidth))) as 1 | 2 | 3 | 4 }
              : {}),
            ...(ind.lineStyle === 'solid' || ind.lineStyle === 'dashed' || ind.lineStyle === 'dotted'
              ? { lineStyle: ind.lineStyle }
              : {}),
            ...(typeof ind.source === 'string' && ind.source.trim()
              ? { source: ind.source as IndicatorConfig['source'] }
              : {}),
            ...(ind.mtfTimeframe === 'chart' ||
            ind.mtfTimeframe === '5m' ||
            ind.mtfTimeframe === '15m' ||
            ind.mtfTimeframe === '30m' ||
            ind.mtfTimeframe === '1h' ||
            ind.mtfTimeframe === '4h' ||
            ind.mtfTimeframe === '1D' ||
            ind.mtfTimeframe === '1W'
              ? { mtfTimeframe: ind.mtfTimeframe }
              : {}),
            ...(typeof ind.period === 'string' && ind.period.trim()
              ? { period: ind.period as IndicatorConfig['period'] }
              : {}),
            ...(typeof ind.resetTimezone === 'string' && ind.resetTimezone.trim()
              ? { resetTimezone: ind.resetTimezone }
              : {}),
            ...(typeof ind.showLastValue === 'boolean' ? { showLastValue: ind.showLastValue } : {}),
            ...(typeof ind.showName === 'boolean' ? { showName: ind.showName } : {}),
            ...(ind.bands && typeof ind.bands === 'object' && !Array.isArray(ind.bands)
              ? { bands: ind.bands as IndicatorConfig['bands'] }
              : {}),
            ...(ind.visibility && typeof ind.visibility === 'object' && !Array.isArray(ind.visibility)
              ? { visibility: ind.visibility as IndicatorConfig['visibility'] }
              : {}),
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
      typeof raw.selectedInstrumentId === 'string' &&
      raw.selectedInstrumentId.trim() &&
      !raw.selectedInstrumentId.trim().toUpperCase().startsWith('DELTA:') &&
      !raw.selectedInstrumentId.trim().toUpperCase().startsWith('DELTA_INDIA:')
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
    favoriteTimeframesUpdatedAtMs,
    customTimeframes,
    customTimeframesUpdatedAtMs,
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
    svpSettings: normalizeVolumeProfilePocColor(
      raw.svpSettings as VolumeProfileSettings | undefined,
      DEFAULT_SVP_SETTINGS,
    ),
    pvpSettings: normalizeVolumeProfilePocColor(
      raw.pvpSettings as VolumeProfileSettings | undefined,
      DEFAULT_PVP_SETTINGS,
    ),
    avpSettings: normalizeVolumeProfilePocColor(
      raw.avpSettings as VolumeProfileSettings | undefined,
      DEFAULT_AVP_SETTINGS,
    ),
    volumeBubbleSettings: sanitizeVolumeBubbleSettings(
      raw.volumeBubbleSettings as Partial<InstitutionalVolumeBubbleSettings> | undefined,
    ),
    adpSettings:
      raw.adpSettings && typeof raw.adpSettings === 'object'
        ? { ...DEFAULT_ADP_SETTINGS, ...raw.adpSettings }
        : { ...DEFAULT_ADP_SETTINGS },
    frdpSettings:
      raw.frdpSettings && typeof raw.frdpSettings === 'object'
        ? { ...DEFAULT_FRDP_SETTINGS, ...raw.frdpSettings }
        : { ...DEFAULT_FRDP_SETTINGS },
    vdpSettings:
      raw.vdpSettings && typeof raw.vdpSettings === 'object'
        ? { ...DEFAULT_VDP_SETTINGS, ...raw.vdpSettings }
        : { ...DEFAULT_VDP_SETTINGS },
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
        ? capLogicalRangesRecord(
            Object.fromEntries(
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
            ),
          )
        : {},
    activeWorkspace:
      raw.activeWorkspace === 'scanner' ||
      raw.activeWorkspace === 'options' ||
      raw.activeWorkspace === 'journal' ||
      raw.activeWorkspace === 'calendar' ||
      raw.activeWorkspace === 'cot' ||
      raw.activeWorkspace === 'chart'
        ? raw.activeWorkspace
        : undefined,
    scannerPreferences: raw.scannerPreferences
      ? sanitizeScannerPreferences(raw.scannerPreferences, DEFAULT_SCANNER_PREFERENCES)
      : loadInitialScannerPreferences(),
    indicatorTemplates: Array.isArray(raw.indicatorTemplates)
      ? sanitizeIndicatorTemplates(raw.indicatorTemplates)
      : undefined,
    drawModeLocked: typeof raw.drawModeLocked === 'boolean' ? raw.drawModeLocked : false,
    showFavoriteBar: typeof raw.showFavoriteBar === 'boolean' ? raw.showFavoriteBar : true,
    isCandleVisible: typeof raw.isCandleVisible === 'boolean' ? raw.isCandleVisible : true,
    isZenMode: typeof raw.isZenMode === 'boolean' ? raw.isZenMode : false,
    isMarketProfileActive:
      typeof raw.isMarketProfileActive === 'boolean' ? raw.isMarketProfileActive : false,
    marketProfileSettings:
      raw.marketProfileSettings && typeof raw.marketProfileSettings === 'object'
        ? {
            ...DEFAULT_MARKET_PROFILE_SETTINGS,
            ...(raw.marketProfileSettings as Partial<MarketProfileSettings>),
          }
        : { ...DEFAULT_MARKET_PROFILE_SETTINGS },
    vdtProfileSettings: sanitizeVdtTripleProfileSettings(raw.vdtProfileSettings),
    liquidityRadarSettings: sanitizeLiquidityRadarSettings(raw.liquidityRadarSettings),
    chartTabs: Array.isArray(raw.chartTabs)
      ? (raw.chartTabs as unknown[])
          .filter(
            (t): t is ChartTabItem =>
              Boolean(
                t &&
                  typeof t === 'object' &&
                  typeof (t as ChartTabItem).id === 'string' &&
                  typeof (t as ChartTabItem).symbol === 'string',
              ),
          )
          .slice(0, 24)
          .map((t) => {
            if (t.tabType === 'cot') {
              return { ...t, title: 'COT Report', instrumentId: 'COT', symbol: 'COT', timeframe: '1W' as Timeframe };
            }
            if (t.tabType === 'calendar') {
              return { ...t, title: 'Economic Calendar', instrumentId: 'CALENDAR', symbol: 'CALENDAR', timeframe: '1D' as Timeframe };
            }
            if (t.tabType === 'journal') {
              return { ...t, title: 'Trading Journal', instrumentId: 'JOURNAL', symbol: 'JOURNAL', timeframe: '1D' as Timeframe };
            }
            return t;
          })
      : undefined,
    activeTabId:
      typeof raw.activeTabId === 'string' && raw.activeTabId.trim()
        ? raw.activeTabId.trim()
        : undefined,
    multiChartLayout:
      raw.multiChartLayout === '1x' ||
      raw.multiChartLayout === '2h' ||
      raw.multiChartLayout === '2v' ||
      raw.multiChartLayout === '3l' ||
      raw.multiChartLayout === '3c' ||
      raw.multiChartLayout === '4x'
        ? raw.multiChartLayout
        : undefined,
    isPaperBottomPanelOpen:
      typeof raw.isPaperBottomPanelOpen === 'boolean' ? raw.isPaperBottomPanelOpen : false,
    bottomTradingMode:
      raw.bottomTradingMode === 'paper' ||
      raw.bottomTradingMode === 'live' ||
      raw.bottomTradingMode === 'connect' ||
      raw.bottomTradingMode === 'journal' ||
      raw.bottomTradingMode === 'ai' ||
      raw.bottomTradingMode === 'python'
        ? raw.bottomTradingMode
        : 'paper',
    paperBottomPanelHeight:
      typeof raw.paperBottomPanelHeight === 'number' && Number.isFinite(raw.paperBottomPanelHeight)
        ? Math.max(140, Math.min(600, Math.round(raw.paperBottomPanelHeight)))
        : 250,
    paperDefaultQty:
      typeof raw.paperDefaultQty === 'number' &&
      Number.isFinite(raw.paperDefaultQty) &&
      raw.paperDefaultQty > 0
        ? raw.paperDefaultQty
        : 0.1,
    optionChainUnderlying:
      typeof raw.optionChainUnderlying === 'string' && raw.optionChainUnderlying.trim()
        ? raw.optionChainUnderlying.trim().toUpperCase()
        : 'BTC',
    optionChainExpiry:
      typeof raw.optionChainExpiry === 'string' ? raw.optionChainExpiry.trim() : '',
    optionChainProvider: normalizeStoredOptionProvider(
      typeof raw.optionChainProvider === 'string' ? raw.optionChainProvider : undefined,
    ),
    oneClickRequireConfirmation:
      typeof raw.oneClickRequireConfirmation === 'boolean' ? raw.oneClickRequireConfirmation : false,
    v2TimezoneSelection:
      raw.v2TimezoneSelection &&
      typeof raw.v2TimezoneSelection === 'object' &&
      typeof (raw.v2TimezoneSelection as { mode?: unknown }).mode === 'string'
        ? (raw.v2TimezoneSelection as { mode: string; label?: string; offsetMinutes?: number })
        : undefined,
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
    multiChartLayout: (['1x', '2h', '2v', '3l', '3c', '4x'].includes(raw?.multiChartLayout as string)
      ? raw?.multiChartLayout
      : fallback.multiChartLayout || '1x') as MultiChartLayoutMode,
    paperBuySellWidgetOpen:
      typeof raw?.paperBuySellWidgetOpen === 'boolean'
        ? raw.paperBuySellWidgetOpen
        : (fallback.paperBuySellWidgetOpen ?? true),
  };
}

export function hydrateChartAndLayoutWithBuySellPersistence(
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
    orderflowBarFootprintOverlay: false,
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

