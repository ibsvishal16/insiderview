import { create } from 'zustand';
import { backendClient } from '../services/backend-client';
import { isSameInstrumentId, sharedCloudSyncClient } from '../services/cloudSyncClient';
import { getCategoryTabsForExchange } from '../utils/instrument-discovery';
import { alertAudioManager } from '../utils/alert-audio';
import {
  ATM_PRESETS,
  DEFAULT_ATM_CONFIG,
  DEFAULT_RISK_MANAGER_CONFIG,
  createInitialRiskManagerState,
  evaluateAtmPositionUpdate,
  evaluateRiskManager,
  getUtcTradingDayKey,
  sanitizeAtmConfig,
  sanitizeRiskManagerConfig,
  type AtmPositionRuntime,
  type AtmPresetId,
  type AtmStrategyConfig,
  type RiskManagerConfig,
  type RiskManagerState,
} from '../utils/smartDomAtm';
import {
  VALID_CHART_TIMEZONES,
  resolveExchangeIanaTimezone,
  toChartTimezoneId,
  toV2TimezoneSelection,
} from '../utils/timezones';
import { v2Bridge } from '../services/v2-bridge';
import { getMarketSessionStatus } from '../utils/marketHours';
import {
  findBestTickerSnapshot,
  isCandleMatchingChart,
  resolveActiveInstrument,
} from '../utils/live-price';
import {
  DEFAULT_GLOBAL_USD_BALANCE,
  DEFAULT_NSE_INR_BALANCE,
  PAPER_ACCOUNT_IDS,
  PAPER_ACCOUNT_META,
  getPaperAccountCurrency,
  getPaperAccountDefaultBalance,
  normalizePaperAccountId,
  type PaperAccountId,
} from '../services/trading/DualPaperAccounts';
import {
  type ExchangeSpecification,
  getExchangeSpecification,
  getBrokerSpecification,
  getForexQuoteToUsdRate,
  convertAmountToAccountCurrency,
  calculateOrderFees,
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
  FeedStatusBadgeState,
  RightPanelViewModel,
  TimezoneDisplaySelection,
} from '@v2/index';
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
  BottomTradingMode,
  CandleCoverageMetadata,
  CanonicalCandle,
  CategoryFilter,
  ChartSettings,
  ChartSettingsTemplate,
  ChartTabItem,
  ChartType,
  ChartVisiblePriceRange,
  ConnectedTradingAccount,
  CrosshairLegendData,
  JournalTradeEntry,
  LiveBrokerId,
  LiveOrderRecord,
  PaperBrokerProfile,
  DataGap,
  DraftVisualOrder,
  ExchangeFilter,
  FootprintDisplaySettings,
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
  PaperOrderActionResult,
  PaperOrderNotice,
  PaperOrderSide,
  PaperOrderType,
  PaperPosition,
  PaperTradeRecord,
  PythonScriptDefinition,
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
  DEFAULT_AVP_SETTINGS,
  DEFAULT_ADP_SETTINGS,
  DEFAULT_FRDP_SETTINGS,
  DEFAULT_VDP_SETTINGS,
  DeltaProfileSettings,
  DEFAULT_MARKET_PROFILE_SETTINGS,
  MarketProfileSettings,
  DEFAULT_ORDERFLOW_MARKERS_SETTINGS,
  type OrderflowMarkersSettings,
  DEFAULT_COMPARE_OVERLAY_CONFIG,
  type CompareOverlayConfig,
  DEFAULT_TELEGRAM_ALERT_CONFIG,
  type TelegramAlertConfig,
  type AlertSourceKind,
  type AlertTrendlineAnchor,
  type ChartIcebergMarker,
  type ChartSweepMarker,
} from '../types/market';
import {
  sanitizeOrderflowMarkersSettings,
  upsertChartIcebergMarker,
  upsertChartSweepMarker,
} from '../utils/orderflowChartMarkers';
import {
  checkConditionTriggered,
  dispatchAlertNotifications,
  evaluateIndicatorAlertCondition,
  interpolateTrendlinePriceAtTime,
} from '../utils/alertEngine';
import {
  buildIntraBarTicks,
  type ReplayGranularity,
  type ReplayMicroTick,
} from '../utils/tickReplayEngine';
import { multiChartSyncBus } from '../utils/multiChartSyncBus';
import {
  DEFAULT_HOTKEY_BINDINGS,
  normalizeComboString,
  sanitizeHotkeyBindings,
  type HotkeyActionId,
  type HotkeyBindingMap,
} from '../utils/hotkeyManager';
import {
  multiWindowLinkBus,
  type WindowLinkGroup,
} from '../utils/multiWindowLinkBus';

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
  areChartSettingsEqual,
  sanitizeChartSettings,
} from '../chart-engine/chart-settings';

const smartDomAtmRuntimeMap = new Map<string, AtmPositionRuntime>();
import {
  DEFAULT_FOOTPRINT_SETTINGS,
  sanitizeFootprintSettings,
} from '../chart-engine/footprint';
import {
  isSecondsTimeframe,
  isTickTimeframe,
  isValidCanonicalTimeframe,
  parseTimeframeInput,
  sortTimeframesAscending,
} from '../utils/timeframe';

export { DEFAULT_CHART_SETTINGS };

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
    instrumentId: 'BINANCE:SPOT:BTCUSDT',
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
        const rawCt = searchParams.get('chartType') || 'candlestick';
        const ct = (rawCt === 'footprint-inner' ? 'footprint' : rawCt) as ChartType;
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
          optionChainProvider: normalizeStoredOptionProvider(searchParams.get('provider')),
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
        const tabs = parsed.tabs
          .filter(
            (t) => t && typeof t === 'object' && typeof t.id === 'string' && typeof t.symbol === 'string',
          )
          .map((t) => {
            const migratedChartType =
              (t.chartType as string) === 'footprint-inner' ? ('footprint' as ChartType) : t.chartType;
            const rawInst = typeof t.instrumentId === 'string' ? t.instrumentId : '';
            const rawInstUpper = rawInst.toUpperCase();
            if (rawInstUpper.startsWith('DELTA:') || rawInstUpper.startsWith('DELTA_INDIA:')) {
              const cleanSym = (t.symbol || 'BTCUSDT').replace(/^B-/, '').replace(/_/g, '');
              return {
                ...t,
                chartType: migratedChartType,
                instrumentId: `BINANCE:SPOT:${cleanSym}`,
                exchange: 'BINANCE' as ExchangeFilter,
              };
            }
            return migratedChartType !== t.chartType ? { ...t, chartType: migratedChartType } : t;
          });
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

export const UI_SESSION_SNAPSHOT_STORAGE_KEY = 'insiderview_ui_session_snapshot_v1';

interface UiSessionSnapshot {
  activeWorkspace?: 'chart' | 'options' | 'scanner' | 'journal';
  appTheme?: AppThemeId;
  multiChartLayout?: MultiChartLayoutMode;
  workspaceLayout?: WorkspaceLayoutSettings;
  rightDockTab?: RightDockTab;
  showFavoriteBar?: boolean;
  isCandleVisible?: boolean;
  drawModeLocked?: boolean;
  isZenMode?: boolean;
  magnetEnabled?: boolean;
  drawingsLocked?: boolean;
  drawingsHidden?: boolean;
  isMarketProfileActive?: boolean;
  marketProfileSettings?: MarketProfileSettings;
  footprintSettings?: FootprintDisplaySettings;
  volumeProfileSettings?: VolumeProfileSettings;
  frvpSettings?: VolumeProfileSettings;
  svpSettings?: VolumeProfileSettings;
  avpSettings?: VolumeProfileSettings;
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

function isPopoutWindowContext(): boolean {
  try {
    return (
      typeof window !== 'undefined' &&
      Boolean(window.location?.search) &&
      new URLSearchParams(window.location.search).get('popout') === '1'
    );
  } catch {
    return false;
  }
}

export function loadInitialUiSessionSnapshot(): UiSessionSnapshot | null {
  try {
    if (isPopoutWindowContext()) return null;
    if (typeof window === 'undefined' || typeof window.localStorage?.getItem !== 'function') {
      return null;
    }
    const raw = window.localStorage.getItem(UI_SESSION_SNAPSHOT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as UiSessionSnapshot | null;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

const MAX_SAVED_LOGICAL_RANGES = 100;
const MAX_TICKER_SNAPSHOTS = 500;
const MAX_TERMINAL_PAPER_ORDERS = 500;
const MAX_PAPER_TRADE_HISTORY = 1_000;
const MAX_PRICE_ALERT_HISTORY = 500;

const STORAGE_WARN_COOLDOWN_MS = 30_000;
const storageWarnLastLoggedMs = new Map<string, number>();

function logStoragePersistWarning(storageKey: string, err: unknown): void {
  const now = Date.now();
  const prev = storageWarnLastLoggedMs.get(storageKey) ?? 0;
  if (now - prev < STORAGE_WARN_COOLDOWN_MS) return;
  storageWarnLastLoggedMs.set(storageKey, now);
  const msg = err instanceof Error ? err.message : String(err);
  console.warn(`[AppStore] Failed to persist "${storageKey}": ${msg}`);
}

function tryWriteLocalStorageJson(storageKey: string, value: unknown): void {
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage?.setItem === 'function') {
      window.localStorage.setItem(storageKey, JSON.stringify(value));
    }
  } catch (err) {
    logStoragePersistWarning(storageKey, err);
  }
}

function isQuotaExceededStorageError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: unknown; code?: unknown };
  return (
    e.name === 'QuotaExceededError' ||
    e.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    e.code === 22 ||
    e.code === 1014
  );
}

function capLogicalRangesRecord(
  ranges: Record<string, { from: number; to: number }>,
  maxEntries = MAX_SAVED_LOGICAL_RANGES,
): Record<string, { from: number; to: number }> {
  const keys = Object.keys(ranges);
  if (keys.length <= maxEntries) return ranges;
  const keep = keys.slice(-maxEntries);
  const next: Record<string, { from: number; to: number }> = {};
  for (let i = 0; i < keep.length; i += 1) {
    const k = keep[i];
    next[k] = ranges[k];
  }
  return next;
}

const UI_LIVE_ORDER_IN_FLIGHT = new Set<string>();
const UI_LIVE_ORDER_RECENT = new Map<string, number>();
const UI_LIVE_CLOSE_IN_FLIGHT = new Set<string>();
const LIVE_DUPLICATE_TAP_WINDOW_MS = 1_200;

function buildLiveOrderLockKey(params: {
  broker: string;
  symbol: string;
  side: string;
  orderType: string;
  qty: number;
  price?: number;
}): string {
  const sym = String(params.symbol || '').trim().toUpperCase();
  const pxKey = params.orderType === 'MARKET' ? 'MARKET' : String(Number(params.price ?? 0));
  return `${params.broker}::${sym}::${params.side}::${params.orderType}::${params.qty}::${pxKey}`;
}

function createDeterministicLiveClientOrderId(broker: LiveBrokerId, lockKey: string, nowMs = Date.now()): string {
  const bucket = Math.floor(nowMs / LIVE_DUPLICATE_TAP_WINDOW_MS).toString(36).slice(-5);
  let hash = 2166136261;
  for (let i = 0; i < lockKey.length; i += 1) {
    hash ^= lockKey.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const hex = (hash >>> 0).toString(36);
  const pfx = broker === 'FYERS' ? 'ivf' : broker === 'COINDCX' ? 'ivc' : 'ive';
  return `${pfx}${bucket}${hex}`.replace(/[^a-zA-Z0-9]/g, '').slice(0, 20);
}

function isLiveOrderTimeoutMessage(msg: string): boolean {
  return /timeout|timed out|abort|econnreset|etimedout|network|fetch failed|disconnected/i.test(msg);
}

function reconcileAmbiguousLiveOrder(
  broker: LiveBrokerId,
  liveOrderId: string,
  clientOrderId: string,
  timeoutMessage: string,
): void {
  const getOpenOrders =
    typeof window !== 'undefined' ? window.insiderview?.tradingBroker?.getOpenOrders : undefined;
  if (!getOpenOrders) return;
  void getOpenOrders(broker)
    .then((syncRes) => {
      if (!syncRes) return;
      if (syncRes.reauthRequired || syncRes.code === 'AUTH_EXPIRED') {
        const st = useAppStore.getState();
        st.updateLiveOrderExecution(liveOrderId, {
          executionState: 'AUTH_EXPIRED',
          status: 'CANCELLED',
          note: syncRes.message || `${broker} session expired — please re-authenticate before trading.`,
        });
        st.bumpTradingBrokerVaultVersion();
        return;
      }
      if (!syncRes.ok) return;
      const matched = syncRes.orders.find(
        (o) => o.clientOrderId && o.clientOrderId === clientOrderId,
      );
      if (matched) {
        useAppStore.getState().updateLiveOrderExecution(liveOrderId, {
          executionState: 'ACCEPTED',
          brokerOrderId: matched.brokerOrderId || undefined,
          status: 'OPEN',
          note: `Confirmed on ${broker} open-orders check after timeout (${timeoutMessage}).`,
        });
      } else {
        useAppStore.getState().updateLiveOrderExecution(liveOrderId, {
          executionState: 'AMBIGUOUS_PENDING',
          status: 'OPEN',
          note: `${timeoutMessage} — open-orders sync found no matching open order; verify filled positions before retrying.`,
        });
      }
    })
    .catch(() => {
      // Read-only reconciliation failure leaves AMBIGUOUS_PENDING intact cleanly
    });
}

function capPaperOrders(orders: PaperOrder[], maxTerminal = MAX_TERMINAL_PAPER_ORDERS): PaperOrder[] {
  if (orders.length <= maxTerminal) return orders;
  let terminalSeen = 0;
  const next: PaperOrder[] = [];
  for (let i = 0; i < orders.length; i += 1) {
    const ord = orders[i];
    if (ord.status === 'OPEN') {
      next.push(ord);
    } else if (terminalSeen < maxTerminal) {
      next.push(ord);
      terminalSeen += 1;
    }
  }
  return next.length === orders.length ? orders : next;
}

function persistJournalEntriesSafely(entries: JournalTradeEntry[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem('insiderview_trading_journal_v1', JSON.stringify(entries));
  } catch {
    // Quota fallback: retain screenshots only on the 25 newest entries and retry
    try {
      let retainedSnapshots = 0;
      const compacted = entries.map((e) => {
        if (!e.screenshotDataUrl) return e;
        retainedSnapshots += 1;
        if (retainedSnapshots <= 25) return e;
        return { ...e, screenshotDataUrl: null };
      });
      window.localStorage.setItem('insiderview_trading_journal_v1', JSON.stringify(compacted));
    } catch {
      // Ignore storage quota errors
    }
  }
}

function inferJournalCurrency(symbol: string, rawCurrency?: string | null, exchange?: string | null): 'INR' | 'USD' {
  const c = String(rawCurrency || '').trim().toUpperCase();
  if (c === 'INR' || c === '₹') return 'INR';
  if (c === 'USD' || c === 'USDT' || c === '$') return 'USD';
  const ex = String(exchange || '').trim().toUpperCase();
  const sym = String(symbol || '').trim().toUpperCase();
  if (
    ex.includes('FYERS') ||
    ex.includes('NSE') ||
    ex.includes('BSE') ||
    ex.includes('MCX') ||
    sym.endsWith('INR') ||
    sym.startsWith('NSE:') ||
    sym.startsWith('BSE:') ||
    sym.startsWith('MCX:') ||
    sym.includes('NIFTY') ||
    sym.includes('SENSEX')
  ) {
    return 'INR';
  }
  return 'USD';
}

function computePlannedRiskAndR(
  entryPrice: number,
  stopLossPrice: number | null | undefined,
  qty: number,
  multiplier: number,
  netPnl: number,
): { plannedRisk: number | null; rMultiple: number | null } {
  if (
    typeof stopLossPrice !== 'number' ||
    !Number.isFinite(stopLossPrice) ||
    stopLossPrice <= 0 ||
    !Number.isFinite(entryPrice) ||
    entryPrice <= 0 ||
    !Number.isFinite(qty) ||
    qty <= 0
  ) {
    return { plannedRisk: null, rMultiple: null };
  }
  const dist = Math.abs(entryPrice - stopLossPrice);
  if (dist <= 1e-9) return { plannedRisk: null, rMultiple: null };
  const mult = Number.isFinite(multiplier) && multiplier > 0 ? multiplier : 1;
  const plannedRisk = Number((dist * qty * mult).toFixed(2));
  if (plannedRisk <= 0) return { plannedRisk: null, rMultiple: null };
  const rMultiple = Number((netPnl / plannedRisk).toFixed(2));
  return { plannedRisk, rMultiple };
}

function buildJournalEntryFromPaperTrade(
  pt: PaperTradeRecord,
  fallbackCurrency: string,
  notePrefix = 'Imported from Paper Trading',
): JournalTradeEntry {
  const entrySec = Math.floor((pt.entryTimeMs || Date.now()) / 1000);
  const exitSec = Math.floor((pt.exitTimeMs || Date.now()) / 1000);
  const net = Number(pt.realizedPnl ?? 0);
  const mult = pt.multiplier && pt.multiplier > 0 ? pt.multiplier : 1;
  const { plannedRisk, rMultiple } = computePlannedRiskAndR(
    pt.entryPrice,
    pt.stopLossPrice,
    pt.qty,
    mult,
    net,
  );
  const setupTag = pt.optionDetails
    ? 'Options'
    : pt.reason === 'TAKE_PROFIT'
      ? 'Breakout'
      : pt.reason === 'STOP_LOSS'
        ? 'Pullback'
        : 'Scalp';
  return {
    id: `jnl-p-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    source: 'paper',
    paperTradeId: pt.id,
    symbol: pt.symbol.toUpperCase(),
    side: pt.side === 'BUY' ? 'LONG' : 'SHORT',
    qty: pt.qty,
    entryPrice: pt.entryPrice,
    exitPrice: pt.exitPrice,
    entryTime: entrySec,
    exitTime: Math.max(entrySec, exitSec),
    fees: Number(pt.feesPaid ?? 0),
    netPnl: net,
    pnlPct: Number(pt.realizedPnlPercent ?? 0),
    currency: inferJournalCurrency(pt.symbol, pt.currency || fallbackCurrency, pt.exchange),
    stopLossPrice: pt.stopLossPrice ?? null,
    plannedRisk,
    rMultiple,
    setup: setupTag,
    emotion: net >= 0 ? 'Calm' : 'Neutral',
    rating: net >= 0 ? 4 : 3,
    notes: `${notePrefix} (${pt.reason || 'CLOSED'}).`,
    createdAt: Math.floor(Date.now() / 1000),
  };
}

function buildJournalEntryFromLiveOrder(
  lo: LiveOrderRecord,
  notePrefix = 'Imported from',
): JournalTradeEntry | null {
  if (lo.status !== 'CLOSED' || typeof lo.exitPrice !== 'number') return null;
  const entrySec = Math.floor(lo.createdAtMs / 1000);
  const exitSec = Math.floor((lo.closedAtMs || lo.createdAtMs) / 1000);
  const net = Number(lo.realizedPnl ?? 0);
  const mult = lo.multiplier && lo.multiplier > 0 ? lo.multiplier : 1;
  const notional = Math.max(1e-9, lo.price * lo.qty * mult);
  const pct =
    typeof lo.realizedPnlPercent === 'number' && Number.isFinite(lo.realizedPnlPercent)
      ? lo.realizedPnlPercent
      : Number(((net / notional) * 100).toFixed(2));
  const { plannedRisk, rMultiple } = computePlannedRiskAndR(
    lo.price,
    lo.stopLoss ?? null,
    lo.qty,
    mult,
    net,
  );
  return {
    id: `jnl-l-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    source: 'live',
    liveOrderId: lo.id,
    symbol: lo.symbol.toUpperCase(),
    side: lo.side === 'BUY' ? 'LONG' : 'SHORT',
    qty: lo.qty,
    entryPrice: lo.price,
    exitPrice: lo.exitPrice,
    entryTime: entrySec,
    exitTime: Math.max(entrySec, exitSec),
    fees: Number(lo.feesPaid ?? 0),
    netPnl: net,
    pnlPct: pct,
    currency: inferJournalCurrency(lo.symbol, lo.currency, lo.broker),
    stopLossPrice: lo.stopLoss ?? null,
    plannedRisk,
    rMultiple,
    setup: 'Live Execution',
    emotion: net >= 0 ? 'Confident' : 'Neutral',
    rating: net >= 0 ? 4 : 3,
    notes: `${notePrefix} ${lo.broker} Live Desk.`,
    createdAt: Math.floor(Date.now() / 1000),
  };
}

function appendAutoLoggedJournalEntries(
  prevEntries: JournalTradeEntry[],
  autoLogEnabled: boolean,
  fallbackCurrency: string,
  newPaperTrades: readonly PaperTradeRecord[],
  newClosedLiveOrders: readonly LiveOrderRecord[] = [],
): JournalTradeEntry[] | null {
  if (!autoLogEnabled || (newPaperTrades.length === 0 && newClosedLiveOrders.length === 0)) {
    return null;
  }
  const existingPaperIds = new Set(
    prevEntries.filter((j) => j.source === 'paper' && j.paperTradeId).map((j) => j.paperTradeId!),
  );
  const existingLiveIds = new Set(
    prevEntries.filter((j) => j.source === 'live' && j.liveOrderId).map((j) => j.liveOrderId!),
  );
  const additions: JournalTradeEntry[] = [];
  for (const pt of newPaperTrades) {
    if (!pt.id || existingPaperIds.has(pt.id)) continue;
    existingPaperIds.add(pt.id);
    additions.push(buildJournalEntryFromPaperTrade(pt, fallbackCurrency, 'Auto-logged from Paper Trading'));
  }
  for (const lo of newClosedLiveOrders) {
    if (!lo.id || existingLiveIds.has(lo.id)) continue;
    const built = buildJournalEntryFromLiveOrder(lo, 'Auto-logged from');
    if (built) {
      existingLiveIds.add(lo.id);
      additions.push(built);
    }
  }
  if (additions.length === 0) return null;
  const next = [...additions, ...prevEntries].slice(0, 2000);
  persistJournalEntriesSafely(next);
  return next;
}

function capPaperTradeHistory(
  history: PaperTradeRecord[],
  maxEntries = MAX_PAPER_TRADE_HISTORY,
): PaperTradeRecord[] {
  return history.length > maxEntries ? history.slice(0, maxEntries) : history;
}

function capPriceAlerts(alerts: PriceAlertItem[], maxTotal = MAX_PRICE_ALERT_HISTORY): PriceAlertItem[] {
  if (alerts.length <= maxTotal) return alerts;
  let activeCount = 0;
  for (let i = 0; i < alerts.length; i += 1) {
    if (alerts[i].status === 'ACTIVE') activeCount += 1;
  }
  const maxInactive = Math.max(0, maxTotal - activeCount);
  let inactiveSeen = 0;
  const next: PriceAlertItem[] = [];
  for (let i = 0; i < alerts.length; i += 1) {
    const alert = alerts[i];
    if (alert.status === 'ACTIVE') {
      next.push(alert);
    } else if (inactiveSeen < maxInactive) {
      next.push(alert);
      inactiveSeen += 1;
    }
  }
  return next.length === alerts.length ? alerts : next;
}

const CUSTOM_SCRIPTS_STORAGE_KEY = 'insiderview.customScripts.v1';
let sessionCustomScriptsCache: PythonScriptDefinition[] | null = null;

function loadStoredCustomScripts(): PythonScriptDefinition[] {
  if (sessionCustomScriptsCache) return sessionCustomScriptsCache;
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage?.getItem === 'function') {
      const raw = window.localStorage.getItem(CUSTOM_SCRIPTS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          const clean = parsed.filter(
            (s): s is PythonScriptDefinition =>
              Boolean(s && typeof s.id === 'string' && typeof s.name === 'string' && typeof s.code === 'string'),
          );
          sessionCustomScriptsCache = clean;
          return clean;
        }
      }
    }
  } catch {
    // Ignore storage read error
  }
  return [];
}

function persistStoredCustomScripts(scripts: PythonScriptDefinition[]): void {
  sessionCustomScriptsCache = scripts;
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage?.setItem === 'function') {
      window.localStorage.setItem(CUSTOM_SCRIPTS_STORAGE_KEY, JSON.stringify(scripts.slice(0, 120)));
    }
  } catch {
    // Ignore storage write error
  }
}

interface AlertEvalBaseline {
  lastEvaluatedPrice?: number;
  lastEvaluatedBarMs?: number;
  lastEvaluatedIndicatorValue?: number;
  lastTriggeredAtMs?: number;
}
const REPEAT_PRICE_ALERT_COOLDOWN_MS = 60_000;
// Non-UI crossing baselines kept in memory so non-triggering live ticks do not clone Zustand arrays or hit localStorage
const alertEvalBaselineMap = new Map<string, AlertEvalBaseline>();

function doesAlertMatchInstrument(alert: PriceAlertItem, incomingInstrumentId: string): boolean {
  const normIncoming = incomingInstrumentId.trim().toUpperCase();
  if (!normIncoming) return false;
  const alertInstUpper = alert.instrumentId.trim().toUpperCase();
  const alertSymUpper = alert.symbol.trim().toUpperCase();
  const isIncomingOption = normIncoming.startsWith('OPTION:');
  const isAlertOption = alertInstUpper.startsWith('OPTION:');
  if (isIncomingOption !== isAlertOption) return false;
  if (alertInstUpper === normIncoming || alertSymUpper === normIncoming) return true;
  if (isSameInstrumentId(alertInstUpper, normIncoming)) return true;
  const incomingTrailing = normIncoming.split(':').pop() || normIncoming;
  return Boolean(alertSymUpper && incomingTrailing === alertSymUpper);
}

function pruneAlertEvalBaselines(alerts: readonly PriceAlertItem[]): void {
  if (alertEvalBaselineMap.size === 0) return;
  const liveIds = new Set<string>();
  for (let i = 0; i < alerts.length; i += 1) {
    liveIds.add(alerts[i].id);
  }
  for (const id of alertEvalBaselineMap.keys()) {
    if (!liveIds.has(id)) {
      alertEvalBaselineMap.delete(id);
    }
  }
}

export function persistUiSessionSnapshot(state: AppState): void {
  try {
    if (isPopoutWindowContext()) return;
    if (typeof window === 'undefined' || typeof window.localStorage?.setItem !== 'function') {
      return;
    }
    const cappedRanges = capLogicalRangesRecord(state.savedLogicalRanges);
    const buildSnapshot = (ranges: Record<string, { from: number; to: number }>): UiSessionSnapshot => ({
      activeWorkspace: state.activeWorkspace,
      appTheme: state.appTheme,
      multiChartLayout: state.multiChartLayout,
      workspaceLayout: state.workspaceLayout,
      rightDockTab: state.rightDockTab,
      showFavoriteBar: state.showFavoriteBar,
      isCandleVisible: state.isCandleVisible,
      drawModeLocked: state.drawModeLocked,
      isZenMode: state.isZenMode,
      magnetEnabled: state.magnetEnabled,
      drawingsLocked: state.drawingsLocked,
      drawingsHidden: state.drawingsHidden,
      isMarketProfileActive: state.isMarketProfileActive,
      marketProfileSettings: state.marketProfileSettings,
      footprintSettings: state.footprintSettings,
      volumeProfileSettings: state.volumeProfileSettings,
      frvpSettings: state.frvpSettings,
      svpSettings: state.svpSettings,
      avpSettings: state.avpSettings,
      adpSettings: state.adpSettings,
      frdpSettings: state.frdpSettings,
      vdpSettings: state.vdpSettings,
      isPaperBottomPanelOpen: state.isPaperBottomPanelOpen,
      bottomTradingMode: state.bottomTradingMode,
      paperBottomPanelHeight: state.paperBottomPanelHeight,
      paperDefaultQty: state.paperDefaultQty,
      optionChainUnderlying: state.optionChainUnderlying,
      optionChainExpiry: state.optionChainExpiry,
      optionChainProvider: state.optionChainProvider,
      oneClickRequireConfirmation: state.oneClickRequireConfirmation,
      v2TimezoneSelection: state.v2TimezoneSelection,
      chartTimezone: state.chartSettings.timezone,
      savedLogicalRanges: ranges,
      chartVisibleLogicalRange: state.chartVisibleLogicalRange,
    });
    try {
      window.localStorage.setItem(UI_SESSION_SNAPSHOT_STORAGE_KEY, JSON.stringify(buildSnapshot(cappedRanges)));
    } catch (err) {
      logStoragePersistWarning(UI_SESSION_SNAPSHOT_STORAGE_KEY, err);
      if (isQuotaExceededStorageError(err)) {
        try {
          const trimmedRanges = capLogicalRangesRecord(cappedRanges, 20);
          window.localStorage.setItem(
            UI_SESSION_SNAPSHOT_STORAGE_KEY,
            JSON.stringify(buildSnapshot(trimmedRanges)),
          );
        } catch (retryErr) {
          logStoragePersistWarning(UI_SESSION_SNAPSHOT_STORAGE_KEY, retryErr);
        }
      }
    }
  } catch (err) {
    logStoragePersistWarning(UI_SESSION_SNAPSHOT_STORAGE_KEY, err);
  }
}

export function clearUiSessionSnapshot(): void {
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage?.removeItem === 'function') {
      window.localStorage.removeItem(UI_SESSION_SNAPSHOT_STORAGE_KEY);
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
    const valid = parsed.filter(
      (item) =>
        item &&
        typeof item === 'object' &&
        typeof item.id === 'string' &&
        typeof item.targetPrice === 'number' &&
        Number.isFinite(item.targetPrice),
    );
    return capPriceAlerts(valid);
  } catch {
    return [];
  }
}

function persistPriceAlerts(alerts: PriceAlertItem[]) {
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage?.setItem === 'function') {
      const bounded = capPriceAlerts(alerts);
      pruneAlertEvalBaselines(bounded);
      try {
        window.localStorage.setItem('insiderview_price_alerts', JSON.stringify(bounded));
      } catch (err) {
        logStoragePersistWarning('insiderview_price_alerts', err);
        if (isQuotaExceededStorageError(err)) {
          try {
            const trimmed = capPriceAlerts(bounded, 100);
            window.localStorage.setItem('insiderview_price_alerts', JSON.stringify(trimmed));
          } catch (retryErr) {
            logStoragePersistWarning('insiderview_price_alerts', retryErr);
          }
        }
      }
    }
  } catch (err) {
    logStoragePersistWarning('insiderview_price_alerts', err);
  }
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
  initialBalance: DEFAULT_GLOBAL_USD_BALANCE,
  balance: DEFAULT_GLOBAL_USD_BALANCE,
  equity: DEFAULT_GLOBAL_USD_BALANCE,
  currency: 'USD',
};

export const DEFAULT_NSE_PAPER_ACCOUNT: PaperAccount = {
  initialBalance: DEFAULT_NSE_INR_BALANCE,
  balance: DEFAULT_NSE_INR_BALANCE,
  equity: DEFAULT_NSE_INR_BALANCE,
  currency: 'INR',
};

function createDefaultDesktopPaperAccounts(): Record<PaperAccountId, PaperAccount> {
  return {
    nse_inr: { ...DEFAULT_NSE_PAPER_ACCOUNT },
    exness_usd: { ...DEFAULT_PAPER_ACCOUNT },
    coindcx_usd: { ...DEFAULT_NSE_PAPER_ACCOUNT },
    binance_usd: { ...DEFAULT_PAPER_ACCOUNT },
  };
}

function resolveDesktopPaperAccountId(item: {
  accountId?: unknown;
  instrumentId?: string;
  symbol?: string;
  currency?: string;
  exchange?: string;
}): PaperAccountId {
  return normalizePaperAccountId(item.accountId, {
    instrumentId: item.instrumentId,
    symbol: item.symbol,
    currency: item.currency,
    provider: item.exchange,
  });
}

function loadInitialPaperTrading(): {
  account: PaperAccount;
  activePaperAccountId: PaperAccountId;
  paperAccountsById: Record<PaperAccountId, PaperAccount>;
  paperAccountsUpdatedAtMs: number;
  positions: PaperPosition[];
  orders: PaperOrder[];
  history: PaperTradeRecord[];
} {
  const defaults = createDefaultDesktopPaperAccounts();
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem('insiderview_paper_trading');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          const legacyGlobal: PaperAccount | undefined =
            parsed.accountsById?.global_usd ??
            (parsed.account && parsed.account.currency !== 'INR' ? parsed.account : undefined);
          const accountsById: Record<PaperAccountId, PaperAccount> = { ...defaults };
          for (const id of PAPER_ACCOUNT_IDS) {
            const meta = PAPER_ACCOUNT_META[id];
            const src =
              parsed.accountsById?.[id] ??
              (id === 'nse_inr' && parsed.account?.currency === 'INR'
                ? parsed.account
                : id === 'exness_usd'
                  ? legacyGlobal
                  : undefined);
            if (src && typeof src.balance === 'number') {
              const isUntouchedLegacyCoinDcxUsd =
                id === 'coindcx_usd' &&
                src.currency === 'USD' &&
                src.balance === DEFAULT_GLOBAL_USD_BALANCE &&
                (src.initialBalance === undefined || src.initialBalance === DEFAULT_GLOBAL_USD_BALANCE);
              accountsById[id] = isUntouchedLegacyCoinDcxUsd
                ? { ...defaults[id] }
                : {
                    ...defaults[id],
                    ...src,
                    currency: meta.currency,
                  };
            }
          }
          const activeId: PaperAccountId = normalizePaperAccountId(parsed.activePaperAccountId);
          const positions: PaperPosition[] = Array.isArray(parsed.positions)
            ? parsed.positions.map((p: PaperPosition) => ({
                ...p,
                accountId: resolveDesktopPaperAccountId(p),
              }))
            : [];
          const orders: PaperOrder[] = Array.isArray(parsed.orders)
            ? parsed.orders.map((o: PaperOrder) => ({
                ...o,
                isAmo: Boolean(o.isAmo),
                accountId: resolveDesktopPaperAccountId(o),
              }))
            : [];
          const history: PaperTradeRecord[] = Array.isArray(parsed.history)
            ? parsed.history.map((h: PaperTradeRecord) => ({
                ...h,
                accountId: resolveDesktopPaperAccountId(h),
              }))
            : [];
          return {
            account: accountsById[activeId],
            activePaperAccountId: activeId,
            paperAccountsById: accountsById,
            paperAccountsUpdatedAtMs:
              typeof parsed.updatedAtMs === 'number' && Number.isFinite(parsed.updatedAtMs)
                ? parsed.updatedAtMs
                : 0,
            positions,
            orders: capPaperOrders(orders),
            history: capPaperTradeHistory(history),
          };
        }
      }
    }
  } catch {}
  return {
    account: defaults.binance_usd,
    activePaperAccountId: 'binance_usd',
    paperAccountsById: defaults,
    paperAccountsUpdatedAtMs: 0,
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
  activePaperAccountId?: PaperAccountId,
  accountsById?: Record<PaperAccountId, PaperAccount>,
  updatedAtMs?: number,
) {
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage?.setItem === 'function') {
      const resolvedActive: PaperAccountId =
        activePaperAccountId ?? (account.currency === 'INR' ? 'nse_inr' : 'binance_usd');
      const fallbackMap = createDefaultDesktopPaperAccounts();
      fallbackMap[resolvedActive] = account;
      const resolvedMap: Record<PaperAccountId, PaperAccount> = accountsById ?? fallbackMap;
      const boundedOrders = capPaperOrders(orders);
      const boundedHistory = capPaperTradeHistory(history);
      const serializePayload = (ord: PaperOrder[], hist: PaperTradeRecord[]) =>
        JSON.stringify({
          account,
          activePaperAccountId: resolvedActive,
          accountsById: resolvedMap,
          updatedAtMs: updatedAtMs ?? Date.now(),
          positions,
          orders: ord,
          history: hist,
        });
      try {
        window.localStorage.setItem(
          'insiderview_paper_trading',
          serializePayload(boundedOrders, boundedHistory),
        );
      } catch (err) {
        logStoragePersistWarning('insiderview_paper_trading', err);
        if (isQuotaExceededStorageError(err)) {
          try {
            window.localStorage.setItem(
              'insiderview_paper_trading',
              serializePayload(
                capPaperOrders(boundedOrders, 100),
                capPaperTradeHistory(boundedHistory, 200),
              ),
            );
          } catch (retryErr) {
            logStoragePersistWarning('insiderview_paper_trading', retryErr);
          }
        }
      }
    }
  } catch (err) {
    logStoragePersistWarning('insiderview_paper_trading', err);
  }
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

export const DEFAULT_INDICATORS: IndicatorConfig[] = [];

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
  }

  return patch;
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
  avpSettings: { ...DEFAULT_AVP_SETTINGS },
  adpSettings: { ...DEFAULT_ADP_SETTINGS },
  frdpSettings: { ...DEFAULT_FRDP_SETTINGS },
  vdpSettings: { ...DEFAULT_VDP_SETTINGS },
  chartVisibleLogicalRange: null,
  savedLogicalRanges: {},
  scannerPreferences: cloneScannerPreferences(DEFAULT_SCANNER_PREFERENCES),
};

const ALLOWED_CHART_TYPES_SET = new Set<ChartType>([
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

const VALID_RIGHT_DOCK_TABS = new Set<RightDockTab>([
  'watchlist',
  'alerts',
  'objects',
  'indicators',
  'papertrading',
  'profile',
]);

const REMOVED_LEGACY_INDICATOR_TYPES = new Set([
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

function inferIndicatorTypeId(rawId: unknown, rawTypeId: unknown): IndicatorTypeId {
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
  'avwap',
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

function mergeSameUserHydratedDrawings(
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

function reconcileUndoRedoDrawingsForSync(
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

  const favoriteTimeframes = sortTimeframesAscending(
    Array.isArray(raw.favoriteTimeframes)
      ? Array.from(
          new Set(
            raw.favoriteTimeframes.filter(
              (t): t is Timeframe =>
                isValidCanonicalTimeframe(t) && !isSecondsTimeframe(t) && !isTickTimeframe(t),
            ),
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
          raw.customTimeframes.filter(
            (t): t is string =>
              isValidCanonicalTimeframe(t) && !isSecondsTimeframe(t) && !isTickTimeframe(t),
          ),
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
    svpSettings: normalizeVolumeProfilePocColor(
      raw.svpSettings as VolumeProfileSettings | undefined,
      DEFAULT_SVP_SETTINGS,
    ),
    avpSettings: normalizeVolumeProfilePocColor(
      raw.avpSettings as VolumeProfileSettings | undefined,
      DEFAULT_AVP_SETTINGS,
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
      raw.activeWorkspace === 'chart'
        ? raw.activeWorkspace
        : undefined,
    scannerPreferences: raw.scannerPreferences
      ? sanitizeScannerPreferences(raw.scannerPreferences, DEFAULT_SCANNER_PREFERENCES)
      : loadInitialScannerPreferences(),
    uiStyle: raw.uiStyle === 'aura' || raw.uiStyle === 'bento' ? raw.uiStyle : undefined,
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
      : undefined,
    activeTabId:
      typeof raw.activeTabId === 'string' && raw.activeTabId.trim()
        ? raw.activeTabId.trim()
        : undefined,
    multiChartLayout:
      raw.multiChartLayout === '1x' ||
      raw.multiChartLayout === '2h' ||
      raw.multiChartLayout === '2v' ||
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

function areTickerSnapshotsEqual(
  a: InstrumentTickerSnapshot | undefined,
  b: InstrumentTickerSnapshot | null | undefined,
): boolean {
  if (!a || !b) return false;
  return (
    a.lastPrice === b.lastPrice &&
    a.bidPrice === b.bidPrice &&
    a.askPrice === b.askPrice &&
    a.changeAbs === b.changeAbs &&
    a.changePercent === b.changePercent &&
    a.volume === b.volume &&
    a.isPartial === b.isPartial
  );
}

function collectProtectedTickerKeys(prev: AppState): Set<string> {
  const protectedSet = new Set<string>();
  if (prev.selectedInstrumentId) protectedSet.add(prev.selectedInstrumentId);
  if (prev.selectedSymbol) protectedSet.add(prev.selectedSymbol);
  for (let i = 0; i < prev.paperPositions.length; i += 1) {
    const p = prev.paperPositions[i];
    if (p.instrumentId) protectedSet.add(p.instrumentId);
    if (p.symbol) protectedSet.add(p.symbol);
  }
  for (let i = 0; i < prev.paperOrders.length; i += 1) {
    const o = prev.paperOrders[i];
    if (o.status === 'OPEN') {
      if (o.instrumentId) protectedSet.add(o.instrumentId);
      if (o.symbol) protectedSet.add(o.symbol);
    }
  }
  const activeWl = prev.watchlists.find((w) => w.id === prev.activeWatchlistId);
  if (activeWl) {
    for (let i = 0; i < activeWl.symbols.length; i += 1) {
      protectedSet.add(activeWl.symbols[i]);
    }
  }
  return protectedSet;
}

function mergeBoundedTickerSnapshots(
  prevSnapshots: Record<string, InstrumentTickerSnapshot>,
  updates: Array<[string, InstrumentTickerSnapshot]>,
  protectedKeys?: Set<string>,
  maxEntries = MAX_TICKER_SNAPSHOTS,
): Record<string, InstrumentTickerSnapshot> {
  if (updates.length === 0) return prevSnapshots;
  const next: Record<string, InstrumentTickerSnapshot> = { ...prevSnapshots };
  const updatedSet = new Set<string>();
  for (let i = 0; i < updates.length; i += 1) {
    const [k, snap] = updates[i];
    if (k in next) {
      delete next[k];
    }
    next[k] = snap;
    updatedSet.add(k);
  }
  const keys = Object.keys(next);
  if (keys.length <= maxEntries) {
    return next;
  }
  let toRemove = keys.length - maxEntries;
  for (let i = 0; i < keys.length && toRemove > 0; i += 1) {
    const k = keys[i];
    if (updatedSet.has(k) || protectedKeys?.has(k)) continue;
    delete next[k];
    toRemove -= 1;
  }
  if (toRemove > 0) {
    const remKeys = Object.keys(next);
    for (let i = 0; i < remKeys.length && toRemove > 0; i += 1) {
      const k = remKeys[i];
      if (updatedSet.has(k)) continue;
      delete next[k];
      toRemove -= 1;
    }
  }
  return next;
}

function hasPaperEvaluationTargetsForTick(state: AppState, targetKey?: string): boolean {
  const hasPositions = state.paperPositions.length > 0;
  const hasLiveOrders = state.liveOrders.length > 0;
  let hasOpenPaperOrder = false;
  for (let i = 0; i < state.paperOrders.length; i += 1) {
    if (state.paperOrders[i].status === 'OPEN') {
      hasOpenPaperOrder = true;
      break;
    }
  }
  if (!hasPositions && !hasOpenPaperOrder && !hasLiveOrders) {
    return false;
  }
  const effectiveTickTarget = targetKey || state.selectedInstrumentId || state.selectedSymbol;
  const isDirectOptionTick = Boolean(effectiveTickTarget && isOptionSymbolLike(effectiveTickTarget));
  for (let i = 0; i < state.paperPositions.length; i += 1) {
    const pos = state.paperPositions[i];
    if (
      doesPaperItemMatchTickTarget(
        targetKey,
        pos.instrumentId,
        pos.symbol,
        pos.optionDetails,
        state.selectedInstrumentId,
        state.selectedSymbol,
      )
    ) {
      return true;
    }
  }
  if (hasOpenPaperOrder) {
    for (let i = 0; i < state.paperOrders.length; i += 1) {
      const order = state.paperOrders[i];
      if (
        order.status === 'OPEN' &&
        doesPaperItemMatchTickTarget(
          targetKey,
          order.instrumentId,
          order.symbol,
          order.optionDetails,
          state.selectedInstrumentId,
          state.selectedSymbol,
        )
      ) {
        return true;
      }
    }
  }
  if (hasLiveOrders && !isDirectOptionTick) {
    for (let i = 0; i < state.liveOrders.length; i += 1) {
      const lo = state.liveOrders[i];
      if (
        (lo.status === 'OPEN' || lo.status === 'FILLED') &&
        doesPaperItemMatchTickTarget(
          targetKey,
          lo.instrumentId,
          lo.symbol,
          undefined,
          state.selectedInstrumentId,
          state.selectedSymbol,
        )
      ) {
        return true;
      }
    }
  }
  return false;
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
  selectedVolumeProfileId: 'vrvp' | 'svp' | 'avp' | null;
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
  footprintSettings: FootprintDisplaySettings;
  volumeProfileSettings: VolumeProfileSettings;
  frvpSettings: VolumeProfileSettings;
  svpSettings: VolumeProfileSettings;
  avpSettings: VolumeProfileSettings;
  adpSettings: DeltaProfileSettings;
  frdpSettings: DeltaProfileSettings;
  vdpSettings: DeltaProfileSettings;
  isDeltaProfileSettingsModalOpen: boolean;
  deltaProfileSettingsModalTarget: 'vdp' | 'adp' | 'frdp';
  selectedDeltaProfileDrawingId: string | null;
  isFRVPSettingsModalOpen: boolean;
  frvpSettingsModalTarget: 'vrvp' | 'frvp' | 'svp' | 'avp';
  chartTemplates: ChartSettingsTemplate[];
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

  startReplaySelect: () => void;
  cancelReplaySelect: () => void;
  setReplayCutIndex: (index: number) => void;
  stepReplayForward: () => void;
  stepReplayBackward: () => void;
  toggleReplayPlay: () => void;
  setReplaySpeed: (ms: number) => void;
  setReplayGranularity: (mode: ReplayGranularity) => void;
  setReplayTicksPerBar: (ticksPerBar: number) => void;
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

  // Live Broker Desk, TradingView-Style Connected Account & Trading Journal State
  connectedTradingAccount: ConnectedTradingAccount;
  paperBrokerProfile: PaperBrokerProfile;
  isLiveChartOrderArmed: boolean;
  tradingBrokerLoginModalBroker: LiveBrokerId | null;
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
    patch: Partial<Pick<LiveOrderRecord, 'executionState' | 'brokerOrderId' | 'note' | 'status'>>,
  ) => void;
  cancelLiveOrder: (id: string) => void;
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
  v2FeedStatus: FeedStatusBadgeState | null;
  v2RightPanel: RightPanelViewModel | null;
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
  setV2FeedStatus: (status: FeedStatusBadgeState | null) => void;
  setV2RightPanel: (viewModel: RightPanelViewModel | null) => void;
  setV2TimezoneSelection: (selection: TimezoneDisplaySelection) => void;
  setOneClickRequireConfirmation: (requireConfirmation: boolean) => void;
  applyV2PaperOrder: (order: PaperOrder) => void;
  applyV2PaperPosition: (position: PaperPosition) => void;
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
  updateAVPSettings: (partial: Partial<VolumeProfileSettings>) => void;
  toggleAVP: () => void;
  updateADPSettings: (partial: Partial<DeltaProfileSettings>) => void;
  updateFRDPSettings: (partial: Partial<DeltaProfileSettings>) => void;
  updateVDPSettings: (partial: Partial<DeltaProfileSettings>) => void;
  toggleVDP: () => void;
  openDeltaProfileSettingsModal: (target?: 'vdp' | 'adp' | 'frdp', drawingId?: string | null) => void;
  closeDeltaProfileSettingsModal: () => void;
  openFRVPSettingsModal: (target?: 'vrvp' | 'frvp' | 'svp' | 'avp') => void;
  closeFRVPSettingsModal: () => void;
  saveChartTemplate: (name: string) => ChartSettingsTemplate | null;
  applyChartTemplate: (templateId: string) => ChartSettings | null;
  renameChartTemplate: (templateId: string, name: string) => void;
  deleteChartTemplate: (templateId: string) => void;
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
  activeWorkspace: 'chart' | 'options' | 'scanner' | 'journal';
  setActiveWorkspace: (ws: 'chart' | 'options' | 'scanner' | 'journal') => void;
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
  setSelectedVolumeProfileId: (id: 'vrvp' | 'svp' | 'avp' | null) => void;
  removeSelectedVolumeProfile: (id: 'vrvp' | 'svp' | 'avp') => void;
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

export function normalizeStoredOptionProvider(raw?: string | null): 'NSE' | 'FYERS' | 'COINDCX' {
  const up = String(raw || '').trim().toUpperCase();
  if (up === 'FYERS') return 'FYERS';
  if (up === 'NSE' || up.includes('NSE')) return 'NSE';
  return 'COINDCX';
}

export function deriveExchangeFromInstrumentId(instrumentId?: string, symbol?: string): ExchangeFilter {
  if (!instrumentId && !symbol) return 'ALL';
  const idUpper = (instrumentId || '').toUpperCase();
  const symUpper = (symbol || '').toUpperCase();
  if (idUpper.startsWith('DELTA:') || idUpper.startsWith('DELTA_INDIA:')) return 'ALL';
  if (idUpper.startsWith('COINDCX:') || idUpper.startsWith('COINDCX_')) return 'COINDCX';
  if (idUpper.startsWith('BINANCE:') || idUpper.startsWith('BINANCE_') || symUpper.includes('BINANCE')) return 'BINANCE';
  if (idUpper.startsWith('EXNESS:') || idUpper.startsWith('EXNESS_API:')) return 'EXNESS_API';
  if (idUpper.startsWith('FYERS:')) return 'FYERS';
  if (idUpper.startsWith('DERIBIT:') || idUpper.startsWith('OPTION:') || symUpper.startsWith('C-') || symUpper.startsWith('P-') || symUpper.includes('-C') || symUpper.includes('-P') || symUpper.includes('-CE') || symUpper.includes('-PE')) return 'COINDCX';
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
  const cdxOpt = snapshots[`COINDCX:OPTIONS:${cs}`];
  if (cdxOpt && cdxOpt.lastPrice > 0) return cdxOpt;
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

function resolveEffectivePaperSpec(params: {
  instrument?: Partial<Instrument> | null;
  symbol: string;
  multiplierOverride?: number;
  exchangeHint?: string;
  brokerProfile?: PaperBrokerProfile;
  isOption?: boolean;
}): { spec: ExchangeSpecification; multiplier: number } {
  const { instrument, symbol, multiplierOverride, exchangeHint, brokerProfile, isOption } = params;
  let baseSpec: ExchangeSpecification;
  if (isOption) {
    baseSpec = getExchangeSpecification(
      {
        ...(instrument || {}),
        productType: 'OPTIONS',
        ...(exchangeHint === 'INDIAN_MARKET' ? { dataProvider: 'FYERS' } : {}),
      },
      symbol,
    );
  } else if (brokerProfile && brokerProfile !== 'AUTO') {
    baseSpec = getBrokerSpecification(brokerProfile, instrument, symbol);
  } else if (exchangeHint === 'INDIAN_MARKET' || exchangeHint === 'FYERS') {
    baseSpec = getBrokerSpecification('FYERS', instrument, symbol);
  } else if (exchangeHint === 'COINDCX_SPOT' || exchangeHint === 'COINDCX_FUTURES' || exchangeHint === 'COINDCX') {
    baseSpec = getBrokerSpecification('COINDCX', instrument, symbol);
  } else if (exchangeHint === 'EXNESS' || exchangeHint === 'EXNESS_API') {
    baseSpec = getBrokerSpecification('EXNESS', instrument, symbol);
  } else {
    baseSpec = getExchangeSpecification(instrument, symbol);
  }

  const mult =
    typeof multiplierOverride === 'number' && Number.isFinite(multiplierOverride) && multiplierOverride > 0
      ? multiplierOverride
      : baseSpec.contractMultiplier || getInstrumentMultiplier(instrument as Instrument | undefined, symbol);
  const spec = mult !== baseSpec.contractMultiplier ? { ...baseSpec, contractMultiplier: mult } : baseSpec;
  return { spec, multiplier: mult };
}

function sumPositionsUnrealizedInAccountCurrency(
  positions: PaperPosition[],
  accountCurrency: string,
  snapshots?: Record<string, InstrumentTickerSnapshot>,
): number {
  let total = 0;
  for (const p of positions) {
    total += convertAmountToAccountCurrency(p.unrealizedPnl, p.currency, accountCurrency, snapshots);
  }
  return total;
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
    if (saved === 'aura' || saved === 'bento') {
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
  uiStyle: readSavedUiStyle(),
  watchlists: DEFAULT_WATCHLISTS.map((w) => ({ ...w, symbols: [...w.symbols] })),
  activeWatchlistId: DEFAULT_USER_WORKSPACE_PREFERENCES.activeWatchlistId,
  watchlistViewPrefs: { ...DEFAULT_WATCHLIST_VIEW_PREFS },
  selectedExchange: DEFAULT_USER_WORKSPACE_PREFERENCES.selectedExchange,
  rightDockTab: initialUiSnapshot?.rightDockTab ?? DEFAULT_USER_WORKSPACE_PREFERENCES.rightDockTab,
  favoriteTimeframes: [...DEFAULT_USER_WORKSPACE_PREFERENCES.favoriteTimeframes],
  customTimeframes: [],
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
  avpSettings: normalizeVolumeProfilePocColor(
    initialUiSnapshot?.avpSettings,
    DEFAULT_AVP_SETTINGS,
  ),
  adpSettings: { ...DEFAULT_ADP_SETTINGS, ...(initialUiSnapshot?.adpSettings ?? {}) },
  frdpSettings: { ...DEFAULT_FRDP_SETTINGS, ...(initialUiSnapshot?.frdpSettings ?? {}) },
  vdpSettings: { ...DEFAULT_VDP_SETTINGS, ...(initialUiSnapshot?.vdpSettings ?? {}) },
  isFRVPSettingsModalOpen: false,
  frvpSettingsModalTarget: 'frvp',
  isDeltaProfileSettingsModalOpen: false,
  deltaProfileSettingsModalTarget: 'adp',
  selectedDeltaProfileDrawingId: null,
  chartTemplates: [],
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
  v2FeedStatus: null,
  v2RightPanel: null,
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
  dismissPaperOrderNotice: () => set({ paperOrderNotice: null }),
  isPaperBuySellWidgetOpen: initialPaperBuySellWidgetOpen,
  isHistoricalTradeLevelsVisible: initialHistoricalTradeLevelsVisible,
  paperDefaultQty: initialUiSnapshot?.paperDefaultQty ?? 0.1,
  isPaperBottomPanelOpen: initialUiSnapshot?.isPaperBottomPanelOpen ?? false,
  bottomTradingMode: initialUiSnapshot?.bottomTradingMode ?? 'paper',
  paperBottomPanelHeight: initialUiSnapshot?.paperBottomPanelHeight ?? 250,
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
  setJournalAutoLog: (enabled) => {
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.setItem('insiderview_journal_autolog_v1', enabled ? 'true' : 'false');
      }
    } catch {
      // Ignore storage error
    }
    set({ journalAutoLog: enabled });
  },
  isVisualOrderActive: false,
  draftVisualOrder: null,

  setV2FeedStatus: (v2FeedStatus) => set({ v2FeedStatus }),
  setV2RightPanel: (v2RightPanel) => set({ v2RightPanel }),
  setV2TimezoneSelection: (v2TimezoneSelection) =>
    set((prev) => {
      const mappedTz = toChartTimezoneId(v2TimezoneSelection);
      if (mappedTz && mappedTz !== prev.chartSettings.timezone) {
        return {
          v2TimezoneSelection,
          chartSettings: {
            ...prev.chartSettings,
            timezone: mappedTz,
          },
        };
      }
      return { v2TimezoneSelection };
    }),
  setOneClickRequireConfirmation: (oneClickRequireConfirmation) => set({ oneClickRequireConfirmation }),
  applyV2PaperOrder: (order) =>
    set((prev) => {
      const idx = prev.paperOrders.findIndex((o) => o.id === order.id);
      const nextOrders =
        idx >= 0
          ? prev.paperOrders.map((o, i) => (i === idx ? order : o))
          : [order, ...prev.paperOrders];
      persistPaperTrading(prev.paperAccount, prev.paperPositions, nextOrders, prev.paperTradeHistory);
      return { paperOrders: nextOrders };
    }),
  applyV2PaperPosition: (position) =>
    set((prev) => {
      const idx = prev.paperPositions.findIndex((p) => p.id === position.id);
      const nextPositions =
        idx >= 0
          ? prev.paperPositions.map((p, i) => (i === idx ? position : p))
          : [position, ...prev.paperPositions];
      persistPaperTrading(prev.paperAccount, nextPositions, prev.paperOrders, prev.paperTradeHistory);
      return { paperPositions: nextPositions };
    }),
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
        rawProvider === 'BINANCE' || rawProvider.startsWith('BINANCE_')
          ? 'BINANCE'
          : rawProvider === 'COINDCX' || rawProvider.startsWith('COINDCX_') || rawProvider === 'DERIBIT'
            ? 'COINDCX'
            : rawProvider === 'EXNESS' || rawProvider === 'EXNESS_API'
              ? 'EXNESS_API'
              : rawProvider === 'FYERS'
                ? 'FYERS'
                : prev.selectedExchange;

      const slotCount = prev.multiChartLayout === '4x' ? 4 : prev.multiChartLayout === '1x' ? 1 : 2;
      const syncAllSlots = prev.multiChartLayout !== '1x' && prev.multiChartSync.symbol;
      const updatedTabs = prev.chartTabs.map((t, idx) =>
        (t.id === prev.activeTabId || (syncAllSlots && idx < slotCount)) &&
        t.tabType !== 'option-chain' &&
        t.tabType !== 'scanner'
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
      if (instrumentChanged && prev.windowLinkGroup !== 'NONE') {
        multiWindowLinkBus.publishSymbolChange({
          linkGroup: prev.windowLinkGroup,
          instrumentId: instId,
          symbol: symb,
        });
      }
      const shouldRegisterInstrument = !prev.instruments.some(
        (i) => i.id === instId || i.symbol === symb,
      );
      const exchangeTzSync =
        prev.chartSettings.timezone === 'EXCHANGE'
          ? {
              v2TimezoneSelection: toV2TimezoneSelection(
                'EXCHANGE',
                new Date(),
                resolveExchangeIanaTimezone(instrument),
              ),
            }
          : {};
      return {
        instruments: shouldRegisterInstrument ? [...prev.instruments, instrument] : prev.instruments,
        selectedInstrumentId: instId,
        selectedSymbol: symb,
        selectedExchange: mappedExchange !== 'ALL' ? mappedExchange : prev.selectedExchange,
        chartTabs: updatedTabs,
        ...exchangeTzSync,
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
        replayTickIndex: 0,
        replayCurrentTicks: [],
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
      const slotCount = prev.multiChartLayout === '4x' ? 4 : prev.multiChartLayout === '1x' ? 1 : 2;
      const syncAllSlots = prev.multiChartLayout !== '1x' && prev.multiChartSync.symbol;
      const updatedTabs = prev.chartTabs.map((t, idx) =>
        (t.id === prev.activeTabId || (syncAllSlots && idx < slotCount)) &&
        t.tabType !== 'option-chain' &&
        t.tabType !== 'scanner'
          ? {
              ...t,
              instrumentId: nextInstId,
              symbol: nextSymb,
              title: `${nextSymb} · ${t.timeframe}`,
            }
          : t,
      );
      persistChartTabs(updatedTabs, prev.activeTabId);
      if (prev.selectedInstrumentId !== nextInstId && prev.windowLinkGroup !== 'NONE') {
        multiWindowLinkBus.publishSymbolChange({
          linkGroup: prev.windowLinkGroup,
          instrumentId: nextInstId,
          symbol: nextSymb,
        });
      }
      const exchangeTzSync =
        prev.chartSettings.timezone === 'EXCHANGE'
          ? {
              v2TimezoneSelection: toV2TimezoneSelection(
                'EXCHANGE',
                new Date(),
                resolveExchangeIanaTimezone(matched ?? { id: nextInstId }),
              ),
            }
          : {};
      return {
        selectedInstrumentId: nextInstId,
        selectedSymbol: nextSymb,
        chartTabs: updatedTabs,
        ...exchangeTzSync,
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
        replayTickIndex: 0,
        replayCurrentTicks: [],
      };
    }),

  setCategoryFilter: (categoryFilter) => set({ categoryFilter }),
  setSearchQuery: (searchQuery) => set({ searchQuery }),
  setIsRefreshingCatalog: (isRefreshingCatalog) => set({ isRefreshingCatalog }),
  setActiveTimeframe: (activeTimeframe) =>
    set((prev) => {
      const slotCount = prev.multiChartLayout === '4x' ? 4 : prev.multiChartLayout === '1x' ? 1 : 2;
      const syncAllSlots = prev.multiChartLayout !== '1x' && prev.multiChartSync.timeframe;
      const updatedTabs = prev.chartTabs.map((t, idx) =>
        (t.id === prev.activeTabId || (syncAllSlots && idx < slotCount)) &&
        t.tabType !== 'option-chain' &&
        t.tabType !== 'scanner'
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
        replayTickIndex: 0,
        replayCurrentTicks: [],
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
      const rawKey =
        last && typeof last.instrumentId === 'string' ? last.instrumentId.trim() : '';
      const key = rawKey || prev.selectedInstrumentId || prev.selectedSymbol;
      const snap = last && key ? buildTickerSnapshot(key, last) : null;
      const snapshotUpdates: Array<[string, InstrumentTickerSnapshot]> = [];
      if (snap && !areTickerSnapshotsEqual(prev.tickerSnapshots[key], snap)) {
        snapshotUpdates.push([key, snap]);
      }
      if (
        last &&
        prev.selectedInstrumentId &&
        prev.selectedInstrumentId !== key &&
        isCandleMatchingChart(last, prev.selectedInstrumentId, prev.selectedSymbol, prev.selectedInstrumentId)
      ) {
        const activeSnap = buildTickerSnapshot(prev.selectedInstrumentId, last);
        if (activeSnap && !areTickerSnapshotsEqual(prev.tickerSnapshots[prev.selectedInstrumentId], activeSnap)) {
          snapshotUpdates.push([prev.selectedInstrumentId, activeSnap]);
        }
      }
      const nextSnapshots =
        snapshotUpdates.length > 0
          ? mergeBoundedTickerSnapshots(prev.tickerSnapshots, snapshotUpdates, collectProtectedTickerKeys(prev))
          : prev.tickerSnapshots;
      return {
        candles,
        dataGaps,
        candleCoverage: coverage,
        candleLoadError: error,
        latestLiveCandle: null,
        tickerSnapshots: nextSnapshots,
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
      const expectedInstId = prev.selectedInstrumentId;
      if (currentCandle && (prev.paperPositions.length > 0 || prev.paperOrders.some((o) => o.status === 'OPEN'))) {
        setTimeout(() => {
          const s = useAppStore.getState();
          if (!s.isReplayActive || s.selectedInstrumentId !== expectedInstId) return;
          s.evaluatePaperOrdersAndPositions(currentCandle, currentCandle.openTimeMs);
        }, 0);
      }
      return {
        isReplayActive: true,
        isReplaySelecting: false,
        replayCutIndex: clamped,
        replayFullCandles: full,
        replayTickIndex: 0,
        replayCurrentTicks: [],
        candles: sliced,
      };
    }),

  stepReplayForward: () =>
    set((prev) => {
      const full = prev.replayFullCandles;
      if (!prev.isReplayActive || full.length === 0) return {};
      const expectedInstId = prev.selectedInstrumentId;

      if (prev.replayGranularity === 'tick') {
        // Continue within current bar's micro-tick sequence if ticks remain
        if (prev.replayCurrentTicks.length > 0 && prev.replayTickIndex < prev.replayCurrentTicks.length - 1) {
          const nextTickIdx = prev.replayTickIndex + 1;
          const tick = prev.replayCurrentTicks[nextTickIdx];
          const updatedCandles = prev.candles.slice();
          if (updatedCandles.length > 0) {
            updatedCandles[updatedCandles.length - 1] = tick.formingCandle;
          } else {
            updatedCandles.push(tick.formingCandle);
          }
          if (prev.paperPositions.length > 0 || prev.paperOrders.some((o) => o.status === 'OPEN')) {
            setTimeout(() => {
              const s = useAppStore.getState();
              if (!s.isReplayActive || s.selectedInstrumentId !== expectedInstId) return;
              s.evaluatePaperOrdersAndPositions(tick.formingCandle, tick.timestampMs);
            }, 0);
          }
          const isEndOfSeries =
            prev.replayCutIndex >= full.length - 1 && nextTickIdx >= prev.replayCurrentTicks.length - 1;
          return {
            replayTickIndex: nextTickIdx,
            candles: updatedCandles,
            isReplayPlaying: isEndOfSeries ? false : prev.isReplayPlaying,
          };
        }

        // Advance to next bar and start its micro-tick sequence at tick 0
        const nextIdx = prev.replayCutIndex + 1;
        if (nextIdx >= full.length) {
          return { isReplayPlaying: false };
        }
        const nextBar = full[nextIdx];
        const prevBar = nextIdx > 0 ? full[nextIdx - 1] : null;
        const barDurMs = prevBar ? Math.max(1_000, nextBar.openTimeMs - prevBar.openTimeMs) : 60_000;
        const ticks = buildIntraBarTicks(nextBar, prev.replayTicksPerBar, barDurMs);
        const firstTick = ticks[0];
        const sliced = full.slice(0, nextIdx);
        sliced.push(firstTick.formingCandle);
        if (prev.paperPositions.length > 0 || prev.paperOrders.some((o) => o.status === 'OPEN')) {
          setTimeout(() => {
            const s = useAppStore.getState();
            if (!s.isReplayActive || s.selectedInstrumentId !== expectedInstId) return;
            s.evaluatePaperOrdersAndPositions(firstTick.formingCandle, firstTick.timestampMs);
          }, 0);
        }
        return {
          replayCutIndex: nextIdx,
          replayTickIndex: 0,
          replayCurrentTicks: ticks,
          candles: sliced,
        };
      }

      // Standard Bar-by-Bar stepping
      const nextIdx = prev.replayCutIndex + 1;
      if (nextIdx >= full.length) {
        return { isReplayPlaying: false };
      }
      const nextCandle = full[nextIdx];
      if (nextCandle && (prev.paperPositions.length > 0 || prev.paperOrders.some((o) => o.status === 'OPEN'))) {
        setTimeout(() => {
          const s = useAppStore.getState();
          if (!s.isReplayActive || s.selectedInstrumentId !== expectedInstId) return;
          s.evaluatePaperOrdersAndPositions(nextCandle, nextCandle.openTimeMs);
        }, 0);
      }
      return {
        replayCutIndex: nextIdx,
        replayTickIndex: 0,
        replayCurrentTicks: [],
        candles: full.slice(0, nextIdx + 1),
        isReplayPlaying: nextIdx >= full.length - 1 ? false : prev.isReplayPlaying,
      };
    }),

  stepReplayBackward: () =>
    set((prev) => {
      const full = prev.replayFullCandles;
      if (!prev.isReplayActive || full.length === 0) return {};
      const expectedInstId = prev.selectedInstrumentId;

      // In tick mode, step back 1 micro-tick within the current bar before stepping to previous bar
      if (prev.replayGranularity === 'tick' && prev.replayCurrentTicks.length > 0 && prev.replayTickIndex > 0) {
        const prevTickIdx = prev.replayTickIndex - 1;
        const tick = prev.replayCurrentTicks[prevTickIdx];
        const updatedCandles = prev.candles.slice();
        if (updatedCandles.length > 0) {
          updatedCandles[updatedCandles.length - 1] = tick.formingCandle;
        }
        if (prev.paperPositions.length > 0 || prev.paperOrders.some((o) => o.status === 'OPEN')) {
          setTimeout(() => {
            const s = useAppStore.getState();
            if (!s.isReplayActive || s.selectedInstrumentId !== expectedInstId) return;
            s.evaluatePaperOrdersAndPositions(tick.formingCandle, tick.timestampMs);
          }, 0);
        }
        return {
          replayTickIndex: prevTickIdx,
          candles: updatedCandles,
        };
      }

      const prevIdx = prev.replayCutIndex - 1;
      if (prevIdx < 0) return {};
      const prevCandle = full[prevIdx];
      if (prevCandle && (prev.paperPositions.length > 0 || prev.paperOrders.some((o) => o.status === 'OPEN'))) {
        setTimeout(() => {
          const s = useAppStore.getState();
          if (!s.isReplayActive || s.selectedInstrumentId !== expectedInstId) return;
          s.evaluatePaperOrdersAndPositions(prevCandle, prevCandle.openTimeMs);
        }, 0);
      }
      return {
        replayCutIndex: prevIdx,
        replayTickIndex: 0,
        replayCurrentTicks: [],
        candles: full.slice(0, prevIdx + 1),
      };
    }),

  toggleReplayPlay: () =>
    set((prev) => {
      if (!prev.isReplayActive) return {};
      const hasRemainingTicks =
        prev.replayGranularity === 'tick' &&
        prev.replayCurrentTicks.length > 0 &&
        prev.replayTickIndex < prev.replayCurrentTicks.length - 1;
      if (!prev.isReplayPlaying && prev.replayCutIndex >= prev.replayFullCandles.length - 1 && !hasRemainingTicks) {
        if (prev.replayGranularity === 'tick' && prev.replayFullCandles.length > 0) {
          const firstBar = prev.replayFullCandles[0];
          const nextBar = prev.replayFullCandles[1];
          const barDurMs = nextBar ? Math.max(1_000, nextBar.openTimeMs - firstBar.openTimeMs) : 60_000;
          const ticks = buildIntraBarTicks(firstBar, prev.replayTicksPerBar, barDurMs);
          return {
            isReplayPlaying: true,
            replayCutIndex: 0,
            replayTickIndex: 0,
            replayCurrentTicks: ticks,
            candles: [ticks[0].formingCandle],
          };
        }
        return {
          isReplayPlaying: true,
          replayCutIndex: 0,
          replayTickIndex: 0,
          replayCurrentTicks: [],
          candles: prev.replayFullCandles.slice(0, 1),
        };
      }
      return { isReplayPlaying: !prev.isReplayPlaying };
    }),

  setReplaySpeed: (ms: number) =>
    set({ replaySpeedMs: Math.max(50, Math.min(10000, ms)) }),

  setReplayGranularity: (mode: ReplayGranularity) =>
    set((prev) => ({
      replayGranularity: mode,
      replayTickIndex: 0,
      replayCurrentTicks: [],
      ...(prev.isReplayActive && prev.replayFullCandles.length > 0
        ? { candles: prev.replayFullCandles.slice(0, prev.replayCutIndex + 1) }
        : {}),
    })),

  setReplayTicksPerBar: (ticksPerBar: number) =>
    set((prev) => ({
      replayTicksPerBar: Math.max(4, Math.min(60, Math.round(ticksPerBar))),
      replayTickIndex: 0,
      replayCurrentTicks: [],
      ...(prev.isReplayActive && prev.replayFullCandles.length > 0
        ? { candles: prev.replayFullCandles.slice(0, prev.replayCutIndex + 1) }
        : {}),
    })),

  exitReplay: () =>
    set((prev) => {
      const restored = prev.replayFullCandles.length > 0 ? prev.replayFullCandles : prev.candles;
      return {
        isReplayActive: false,
        isReplaySelecting: false,
        isReplayPlaying: false,
        replayCutIndex: 0,
        replayTickIndex: 0,
        replayCurrentTicks: [],
        replayFullCandles: [],
        candles: restored,
      };
    }),

  setMultiChartSync: (patch) =>
    set((prev) => {
      const next: MultiChartSyncConfig = { ...prev.multiChartSync, ...patch };
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem('insiderview_multichart_sync_v1', JSON.stringify(next));
        }
      } catch {
        // Ignore storage quota errors
      }
      if (patch.crosshair === false) {
        multiChartSyncBus.clearAll();
      }
      // Immediately align visible multi-chart tabs if symbol or timeframe sync was just enabled
      const slotCount = prev.multiChartLayout === '4x' ? 4 : prev.multiChartLayout === '1x' ? 1 : 2;
      if (prev.multiChartLayout !== '1x' && (patch.symbol === true || patch.timeframe === true)) {
        const updatedTabs = prev.chartTabs.map((t, idx) => {
          if (idx >= slotCount || t.tabType === 'option-chain' || t.tabType === 'scanner') return t;
          const nextSym = patch.symbol === true ? prev.selectedSymbol : t.symbol;
          const nextInst = patch.symbol === true ? prev.selectedInstrumentId : t.instrumentId;
          const nextTf = patch.timeframe === true ? prev.activeTimeframe : t.timeframe;
          return {
            ...t,
            instrumentId: nextInst,
            symbol: nextSym,
            timeframe: nextTf,
            title: `${nextSym} · ${nextTf}`,
          };
        });
        persistChartTabs(updatedTabs, prev.activeTabId);
        return { multiChartSync: next, chartTabs: updatedTabs };
      }
      return { multiChartSync: next };
    }),

  setWindowLinkGroup: (group) => set({ windowLinkGroup: group }),

  applyRemoteLinkedSymbol: (instrumentId, symbol) =>
    set((prev) => {
      if (prev.selectedInstrumentId === instrumentId && prev.selectedSymbol === symbol) {
        return {};
      }
      const normalizedId = (instrumentId || symbol || '').trim().toUpperCase();
      const normalizedSym = (symbol || instrumentId || '').trim().toUpperCase();
      const matched =
        prev.instruments.find((i) => (i.id ?? '').toUpperCase() === normalizedId) ||
        prev.instruments.find((i) => i.symbol.toUpperCase() === normalizedSym);
      const nextInstId = matched ? (matched.id ?? matched.symbol) : instrumentId || symbol;
      const nextSymb = matched ? matched.symbol : symbol || instrumentId;
      const instrumentChanged = prev.selectedInstrumentId !== nextInstId;

      const rawProvider = (matched?.dataProvider || '').toUpperCase();
      const mappedExchange: ExchangeFilter =
        rawProvider === 'BINANCE'
          ? 'BINANCE'
          : rawProvider === 'COINDCX' || rawProvider === 'DERIBIT'
            ? 'COINDCX'
            : rawProvider === 'EXNESS' || rawProvider === 'EXNESS_API'
              ? 'EXNESS_API'
              : rawProvider === 'FYERS'
                ? 'FYERS'
                : prev.selectedExchange;

      const slotCount = prev.multiChartLayout === '4x' ? 4 : prev.multiChartLayout === '1x' ? 1 : 2;
      const syncAllSlots = prev.multiChartLayout !== '1x' && prev.multiChartSync.symbol;
      const updatedTabs = prev.chartTabs.map((t, idx) =>
        (t.id === prev.activeTabId || (syncAllSlots && idx < slotCount)) &&
        t.tabType !== 'option-chain' &&
        t.tabType !== 'scanner'
          ? {
              ...t,
              instrumentId: nextInstId,
              symbol: nextSymb,
              exchange: mappedExchange,
              title: `${nextSymb} · ${t.timeframe}`,
            }
          : t,
      );
      const exchangeTzSync =
        prev.chartSettings.timezone === 'EXCHANGE'
          ? {
              v2TimezoneSelection: toV2TimezoneSelection(
                'EXCHANGE',
                new Date(),
                resolveExchangeIanaTimezone(matched ?? { id: nextInstId }),
              ),
            }
          : {};
      return {
        selectedInstrumentId: nextInstId,
        selectedSymbol: nextSymb,
        selectedExchange: mappedExchange !== 'ALL' ? mappedExchange : prev.selectedExchange,
        chartTabs: updatedTabs,
        ...exchangeTzSync,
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
        replayTickIndex: 0,
        replayCurrentTicks: [],
        replayFullCandles: [],
      };
    }),

  setHotkeysEnabled: (enabled) => {
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.setItem('insiderview_hotkeys_enabled_v1', String(enabled));
      }
    } catch {
      // Ignore storage quota errors
    }
    set({ hotkeysEnabled: enabled });
  },

  setHotkeyBinding: (actionId, combo) =>
    set((prev) => {
      const normalized = combo === '' ? '' : normalizeComboString(combo);
      const next: HotkeyBindingMap = {
        ...prev.hotkeyBindings,
        [actionId]: normalized,
      };
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem('insiderview_hotkeys_v1', JSON.stringify(next));
        }
      } catch {
        // Ignore storage quota errors
      }
      return { hotkeyBindings: next };
    }),

  resetHotkeyBindings: () => {
    const next = { ...DEFAULT_HOTKEY_BINDINGS };
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.setItem('insiderview_hotkeys_v1', JSON.stringify(next));
      }
    } catch {
      // Ignore storage quota errors
    }
    set({ hotkeyBindings: next });
  },

  setHotkeyModalOpen: (open) => set({ isHotkeyModalOpen: open }),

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

  setBottomTradingMode: (bottomTradingMode) =>
    set((prev) => ({
      bottomTradingMode,
      isAiAssistantOpen: false,
      isPythonStudioOpen: false,
      ...(prev.activeWorkspace === 'journal' ? { activeWorkspace: 'chart' as const } : {}),
    })),

  openBottomTradingMode: (mode) =>
    set((prev) => {
      if (mode === 'python') {
        const nextOpen = !prev.isPythonStudioOpen;
        return {
          isPythonStudioOpen: nextOpen,
          ...(nextOpen
            ? {
                isAiAssistantOpen: false,
                workspaceLayout: { ...prev.workspaceLayout, watchlistCollapsed: true },
              }
            : {}),
          ...(nextOpen && prev.activeWorkspace !== 'chart' ? { activeWorkspace: 'chart' as const } : {}),
        };
      }
      if (mode === 'ai') {
        const nextOpen = !prev.isAiAssistantOpen;
        return {
          isAiAssistantOpen: nextOpen,
          ...(nextOpen
            ? {
                isPythonStudioOpen: false,
                workspaceLayout: { ...prev.workspaceLayout, watchlistCollapsed: true },
              }
            : {}),
          ...(nextOpen && prev.activeWorkspace !== 'chart' ? { activeWorkspace: 'chart' as const } : {}),
        };
      }
      if (prev.isPaperBottomPanelOpen && prev.bottomTradingMode === mode) {
        return {
          isPaperBottomPanelOpen: false,
        };
      }
      const nextHeight =
        mode === 'journal'
          ? Math.max(prev.paperBottomPanelHeight, 360)
          : prev.paperBottomPanelHeight;
      return {
        isPaperBottomPanelOpen: true,
        bottomTradingMode: mode,
        paperBottomPanelHeight: nextHeight,
        ...(prev.activeWorkspace === 'journal' ? { activeWorkspace: 'chart' as const } : {}),
      };
    }),

  connectTradingAccount: (account) => {
    try {
      window.localStorage.setItem('insiderview_connected_trading_account_v1', account);
    } catch {
      // Ignore storage failures
    }
    set((prev) => {
      const nextMode: BottomTradingMode =
        account === 'PAPER'
          ? 'paper'
          : account === 'FYERS' || account === 'EXNESS' || account === 'COINDCX'
            ? 'live'
            : 'connect';
      return {
        connectedTradingAccount: account,
        bottomTradingMode: nextMode,
        isPaperBottomPanelOpen: true,
        isLiveChartOrderArmed: account === 'PAPER' || account === 'NONE' ? false : prev.isLiveChartOrderArmed,
        isAiAssistantOpen: false,
        isPythonStudioOpen: false,
        ...(prev.activeWorkspace === 'journal' ? { activeWorkspace: 'chart' as const } : {}),
      };
    });
  },

  disconnectTradingAccount: () => {
    useAppStore.getState().connectTradingAccount('NONE');
  },

  openBrokerConnectPanel: () =>
    set((prev) => ({
      isPaperBottomPanelOpen: true,
      bottomTradingMode: 'connect',
      isAiAssistantOpen: false,
      isPythonStudioOpen: false,
      ...(prev.activeWorkspace === 'journal' ? { activeWorkspace: 'chart' as const } : {}),
    })),

  toggleTradingPanelFromDock: () =>
    set((prev) => {
      const isShowingTradingTab =
        prev.isPaperBottomPanelOpen &&
        (prev.bottomTradingMode === 'paper' ||
          prev.bottomTradingMode === 'live' ||
          prev.bottomTradingMode === 'connect');
      if (isShowingTradingTab) {
        return {
          isPaperBottomPanelOpen: false,
          isAiAssistantOpen: false,
          isPythonStudioOpen: false,
        };
      }
      const targetMode: BottomTradingMode =
        prev.connectedTradingAccount === 'PAPER'
          ? 'paper'
          : prev.connectedTradingAccount === 'FYERS' ||
              prev.connectedTradingAccount === 'EXNESS' ||
              prev.connectedTradingAccount === 'COINDCX'
            ? 'live'
            : 'connect';
      return {
        isPaperBottomPanelOpen: true,
        bottomTradingMode: targetMode,
        isAiAssistantOpen: false,
        isPythonStudioOpen: false,
        ...(prev.activeWorkspace === 'journal' ? { activeWorkspace: 'chart' as const } : {}),
      };
    }),

  setLiveChartOrderArmed: (isLiveChartOrderArmed) => set({ isLiveChartOrderArmed }),
  setPaperBrokerProfile: (paperBrokerProfile) => {
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.setItem('insiderview_paper_broker_profile_v1', paperBrokerProfile);
      }
    } catch {
      // Ignore storage failures
    }
    set({ paperBrokerProfile });
  },
  openTradingBrokerLoginModal: (broker) => set({ tradingBrokerLoginModalBroker: broker }),
  closeTradingBrokerLoginModal: () => set({ tradingBrokerLoginModalBroker: null }),
  bumpTradingBrokerVaultVersion: () =>
    set((prev) => ({ tradingBrokerVaultVersion: prev.tradingBrokerVaultVersion + 1 })),

  setSmartDomAtmConfig: (patch) =>
    set((prev) => {
      const next = sanitizeAtmConfig({
        ...prev.smartDomAtmConfig,
        ...patch,
        preset: patch.preset ?? 'CUSTOM',
      });
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem('insiderview_smartdom_atm_v1', JSON.stringify(next));
        }
      } catch {
        // Ignore storage quota errors
      }
      return { smartDomAtmConfig: next };
    }),
  applySmartDomAtmPreset: (preset) =>
    set((prev) => {
      const next = sanitizeAtmConfig({
        ...ATM_PRESETS[preset],
        enabled: prev.smartDomAtmConfig.enabled,
        preset,
      });
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem('insiderview_smartdom_atm_v1', JSON.stringify(next));
        }
      } catch {
        // Ignore storage quota errors
      }
      return { smartDomAtmConfig: next };
    }),
  setRiskManagerConfig: (patch) =>
    set((prev) => {
      const next = sanitizeRiskManagerConfig({ ...prev.riskManagerConfig, ...patch });
      const clearOverride = prev.riskManagerState.manualUnlockOverride && (patch.enabled === true || patch.maxDailyLoss !== undefined || patch.maxDailyTrades !== undefined || patch.maxConsecutiveLosses !== undefined);
      const nextRiskState = clearOverride
        ? { ...prev.riskManagerState, manualUnlockOverride: false }
        : prev.riskManagerState;
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem('insiderview_risk_mgr_cfg_v1', JSON.stringify(next));
          if (clearOverride) {
            window.localStorage.setItem('insiderview_risk_mgr_state_v1', JSON.stringify(nextRiskState));
          }
        }
      } catch {
        // Ignore storage quota errors
      }
      return clearOverride
        ? { riskManagerConfig: next, riskManagerState: nextRiskState }
        : { riskManagerConfig: next };
    }),
  updateOrderflowMarkersSettings: (patch) =>
    set((prev) => {
      const next: OrderflowMarkersSettings = sanitizeOrderflowMarkersSettings({
        ...prev.orderflowMarkersSettings,
        ...patch,
      });
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem('insiderview_orderflow_markers_v1', JSON.stringify(next));
        }
      } catch {
        // Ignore storage quota errors
      }
      return { orderflowMarkersSettings: next };
    }),
  toggleOrderflowMarkerLayer: (layer) =>
    set((prev) => {
      const cur = prev.orderflowMarkersSettings;
      let patch: Partial<OrderflowMarkersSettings>;
      if (layer === 'dynamicLevels') {
        patch = { dynamicLevelsEnabled: false, dynamicLevelsHidden: false };
      } else if (layer === 'absorption' || layer === 'iceberg') {
        patch = {
          absorptionMarkersEnabled: false,
          absorptionMarkersHidden: false,
          icebergMarkersEnabled: false,
        };
      } else if (layer === 'sweep') {
        patch = { sweepMarkersEnabled: !cur.sweepMarkersEnabled };
      } else if (layer === 'divergence') {
        patch = { divergenceMarkersEnabled: !cur.divergenceMarkersEnabled };
      } else {
        patch = { speedBurstEnabled: !cur.speedBurstEnabled };
      }
      const next: OrderflowMarkersSettings = { ...cur, ...patch };
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem('insiderview_orderflow_markers_v1', JSON.stringify(next));
        }
      } catch {
        // Ignore storage quota errors
      }
      return { orderflowMarkersSettings: next };
    }),
  recordChartIcebergMarker: (marker) =>
    set((prev) => ({
      chartIcebergMarkers: upsertChartIcebergMarker(prev.chartIcebergMarkers, marker, 200),
    })),
  clearChartIcebergMarkers: (instrumentId) =>
    set((prev) => ({
      chartIcebergMarkers: instrumentId
        ? prev.chartIcebergMarkers.filter((m) => m.instrumentId !== instrumentId)
        : [],
    })),
  recordChartSweepMarker: (marker) =>
    set((prev) => ({
      chartSweepMarkers: upsertChartSweepMarker(prev.chartSweepMarkers, marker, 200),
    })),
  clearChartSweepMarkers: (instrumentId) =>
    set((prev) => ({
      chartSweepMarkers: instrumentId
        ? prev.chartSweepMarkers.filter((m) => m.instrumentId !== instrumentId)
        : [],
    })),
  toggleDepthHeatmap: () =>
    set((prev) => ({ depthHeatmapEnabled: !prev.depthHeatmapEnabled })),
  setDepthHeatmapEnabled: (enabled) => set({ depthHeatmapEnabled: Boolean(enabled) }),
  setOrderflowMarkersSettingsModalOpen: (open) =>
    set({ isOrderflowMarkersSettingsModalOpen: Boolean(open) }),
  updateCompareOverlayConfig: (patch) =>
    set((prev) => {
      const next: CompareOverlayConfig = { ...prev.compareOverlayConfig, ...patch };
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem('insiderview_compare_overlay_v1', JSON.stringify(next));
        }
      } catch {
        // Ignore storage errors
      }
      return { compareOverlayConfig: next };
    }),
  setCompareModalOpen: (open) => set({ isCompareModalOpen: Boolean(open) }),
  updateTelegramAlertConfig: (patch) =>
    set((prev) => {
      const next: TelegramAlertConfig = {
        enabled: patch.enabled ?? prev.telegramAlertConfig.enabled,
        botToken: (patch.botToken ?? prev.telegramAlertConfig.botToken).trim(),
        chatId: (patch.chatId ?? prev.telegramAlertConfig.chatId).trim(),
      };
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem('insiderview_telegram_alerts_v1', JSON.stringify(next));
        }
      } catch {
        // Ignore storage errors
      }
      return { telegramAlertConfig: next };
    }),
  unlockRiskManager: () =>
    set((prev) => {
      const next: RiskManagerState = {
        ...prev.riskManagerState,
        locked: false,
        manualUnlockOverride: true,
        breachCode: null,
        reason: null,
        lockedAtMs: null,
      };
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem('insiderview_risk_mgr_state_v1', JSON.stringify(next));
        }
      } catch {
        // Ignore
      }
      return { riskManagerState: next };
    }),
  resetDailyRiskStats: () =>
    set(() => {
      const next = createInitialRiskManagerState();
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem('insiderview_risk_mgr_state_v1', JSON.stringify(next));
        }
      } catch {
        // Ignore
      }
      return { riskManagerState: next };
    }),

  placeChartRoutedOrder: (order): {
    ok: boolean;
    routedTo: ConnectedTradingAccount | 'BLOCKED';
    isAmo?: boolean;
    code?: import('../types/market').TradingBrokerOrderErrorCode;
    message?: string;
    reason?: string;
  } => {
    const state: AppState = useAppStore.getState();
    const acct: ConnectedTradingAccount = state.connectedTradingAccount;

    // Prop-Firm Risk Manager Pre-Trade Guard
    if (state.riskManagerConfig.enabled) {
      const todayUtc = getUtcTradingDayKey();
      const dayRiskState =
        state.riskManagerState.tradingDayUtc === todayUtc
          ? state.riskManagerState
          : createInitialRiskManagerState();
      const acctCurr = state.paperAccount.currency || 'USD';
      const openUnreal = sumPositionsUnrealizedInAccountCurrency(
        state.paperPositions,
        acctCurr,
        state.tickerSnapshots,
      );
      const currSym = acctCurr === 'INR' ? '₹' : '$';
      const check = evaluateRiskManager(state.riskManagerConfig, dayRiskState, openUnreal, currSym);
      if (check.breached) {
        if (!dayRiskState.locked) {
          const nowMs = Date.now();
          let lockedState: RiskManagerState = {
            ...dayRiskState,
            locked: true,
            breachCode: check.code,
            reason: check.reason,
            lockedAtMs: nowMs,
          };
          if (check.shouldAutoFlatten && state.paperPositions.length > 0) {
            let nextBalance = state.paperAccount.balance;
            let flattenedPnlAcct = 0;
            let streak = lockedState.consecutiveLosses;
            const flatHistory: PaperTradeRecord[] = [];
            for (const fp of state.paperPositions) {
              const posCurr = fp.currency ?? acctCurr;
              const pnlAcct = convertAmountToAccountCurrency(fp.unrealizedPnl, posCurr, acctCurr, state.tickerSnapshots);
              nextBalance += pnlAcct;
              flattenedPnlAcct += pnlAcct;
              streak = pnlAcct < 0 ? streak + 1 : 0;
              flatHistory.push({
                id: `trd-risk-${nowMs}-${Math.random().toString(36).slice(2, 7)}`,
                instrumentId: fp.instrumentId,
                symbol: fp.symbol,
                side: fp.side,
                qty: fp.qty,
                entryPrice: fp.entryPrice,
                exitPrice: fp.currentPrice,
                entryTimeMs: fp.entryTimeMs,
                exitTimeMs: nowMs,
                realizedPnl: fp.unrealizedPnl,
                realizedPnlPercent: fp.unrealizedPnlPercent,
                reason: 'STOP_LOSS',
                multiplier: fp.multiplier ?? 1,
                isReplay: fp.isReplay ?? state.isReplayActive,
                currency: posCurr,
                exchange: fp.exchange,
                feesPaid: fp.feesPaid ?? 0,
              });
              smartDomAtmRuntimeMap.delete(fp.id);
            }
            const cancelledOrders = capPaperOrders(
              state.paperOrders.map((o) =>
                o.status === 'OPEN' ? { ...o, status: 'CANCELLED' as const } : o,
              ),
            );
            const nextHistory = capPaperTradeHistory([...flatHistory, ...state.paperTradeHistory]);
            const nextAccount: PaperAccount = {
              ...state.paperAccount,
              balance: nextBalance,
              equity: nextBalance,
            };
            lockedState = {
              ...lockedState,
              dailyRealizedPnl: Number((lockedState.dailyRealizedPnl + flattenedPnlAcct).toFixed(2)),
              dailyTradeCount: lockedState.dailyTradeCount + flatHistory.length,
              consecutiveLosses: streak,
            };
            persistPaperTrading(nextAccount, [], cancelledOrders, nextHistory);
            set({
              paperPositions: [],
              paperOrders: cancelledOrders,
              paperTradeHistory: nextHistory,
              paperAccount: nextAccount,
              riskManagerState: lockedState,
            });
          } else {
            set({ riskManagerState: lockedState });
          }
          tryWriteLocalStorageJson('insiderview_risk_mgr_state_v1', lockedState);
        }
        return {
          ok: false,
          routedTo: 'BLOCKED',
          reason: check.reason || 'Risk Manager trading lock is active.',
        };
      }
    }

    if (acct === 'NONE') {
      state.openBrokerConnectPanel();
      return {
        ok: false,
        routedTo: 'BLOCKED',
        reason: 'Connect Paper Trading, FYERS, or Exness account first.',
      };
    }

    if (acct === 'PAPER') {
      const paperRes = state.placePaperOrder({
        side: order.side,
        type: order.type,
        qty: order.qty,
        price: order.price,
        stopPrice: order.stopPrice,
        stopLoss: order.stopLoss,
        takeProfit: order.takeProfit,
        symbol: order.symbol,
        instrumentId: order.instrumentId,
        currency: order.currency,
        nowMs: order.nowMs,
      });
      if (!paperRes.ok) {
        return { ok: false, routedTo: 'BLOCKED', reason: paperRes.reason };
      }
      return { ok: true, routedTo: 'PAPER', isAmo: paperRes.isAmo, message: paperRes.message };
    }

    // Live Broker Account (FYERS / EXNESS)
    if (!state.isLiveChartOrderArmed) {
      set({
        isPaperBottomPanelOpen: true,
        bottomTradingMode: 'live',
        isAiAssistantOpen: false,
        isPythonStudioOpen: false,
      });
      return {
        ok: false,
        routedTo: 'BLOCKED',
        reason: `Arm Live Orders before placing ${acct} orders from chart.`,
      };
    }

    const latestClose =
      state.candles.length > 0 ? state.candles[state.candles.length - 1].close : 0;
    const execPrice =
      order.type === 'MARKET'
        ? order.entryReferencePrice && order.entryReferencePrice > 0
          ? order.entryReferencePrice
          : latestClose
        : order.price && order.price > 0
          ? order.price
          : order.entryReferencePrice || latestClose;

    const resolvedSymbol = order.symbol || state.selectedSymbol;
    const resolvedInstrumentId = order.instrumentId || state.selectedInstrumentId || state.selectedSymbol;
    const normalizedBrokerOrderType: 'MARKET' | 'LIMIT' | 'STOP' =
      order.type === 'LIMIT' ? 'LIMIT' : order.type === 'STOP' || order.type === 'STOP_LIMIT' ? 'STOP' : 'MARKET';
    const lockKey = buildLiveOrderLockKey({
      broker: acct,
      symbol: resolvedInstrumentId || resolvedSymbol,
      side: order.side,
      orderType: normalizedBrokerOrderType,
      qty: order.qty,
      price: execPrice,
    });
    const nowSubmitMs = Date.now();
    if (UI_LIVE_ORDER_IN_FLIGHT.has(lockKey)) {
      return {
        ok: false,
        routedTo: 'BLOCKED',
        code: 'ORDER_IN_FLIGHT',
        reason: 'Order already submitting — please wait for broker confirmation.',
      };
    }
    const lastRecentMs = UI_LIVE_ORDER_RECENT.get(lockKey);
    if (
      !order.allowDuplicateTap &&
      typeof lastRecentMs === 'number' &&
      nowSubmitMs - lastRecentMs < LIVE_DUPLICATE_TAP_WINDOW_MS
    ) {
      return {
        ok: false,
        routedTo: 'BLOCKED',
        code: 'DUPLICATE_TAP_GUARD',
        reason: 'Duplicate order tap blocked — wait a moment before submitting the exact same order again.',
      };
    }

    const clientOrderId = createDeterministicLiveClientOrderId(acct, lockKey, nowSubmitMs);
    const resolvedCurrency =
      order.currency ||
      (acct === 'FYERS'
        ? 'INR'
        : acct === 'COINDCX' && resolvedSymbol.toUpperCase().endsWith('INR')
          ? 'INR'
          : state.paperAccount.currency || 'USD');

    const liveOrderId = state.recordLiveOrder({
      broker: acct,
      symbol: resolvedSymbol,
      instrumentId: resolvedInstrumentId,
      side: order.side,
      orderType: order.type,
      qty: order.qty,
      price: execPrice,
      stopLoss: order.stopLoss ?? null,
      takeProfit: order.takeProfit ?? null,
      status: 'OPEN',
      executionState: 'SUBMITTING',
      clientOrderId,
      currency: resolvedCurrency,
    });

    // Dispatch asynchronously to isolated Electron Trading Broker REST Adapter (separate from Chart Data APIs)
    if (typeof window !== 'undefined' && window.insiderview?.tradingBroker?.placeOrder) {
      UI_LIVE_ORDER_IN_FLIGHT.add(lockKey);
      void window.insiderview.tradingBroker
        .placeOrder({
          broker: acct,
          symbol: resolvedSymbol,
          instrumentId: resolvedInstrumentId,
          side: order.side,
          orderType: normalizedBrokerOrderType,
          qty: order.qty,
          price: execPrice,
          stopLoss: order.stopLoss ?? null,
          takeProfit: order.takeProfit ?? null,
          clientOrderId,
          ...(order.allowDuplicateTap ? { allowDuplicateTap: true } : {}),
        })
        .then((result) => {
          UI_LIVE_ORDER_IN_FLIGHT.delete(lockKey);
          if (result.ok || result.ambiguous || result.code === 'AMBIGUOUS_TIMEOUT') {
            if (UI_LIVE_ORDER_RECENT.size >= 128) {
              const oldest = UI_LIVE_ORDER_RECENT.keys().next().value;
              if (oldest !== undefined) UI_LIVE_ORDER_RECENT.delete(oldest);
            }
            UI_LIVE_ORDER_RECENT.set(lockKey, Date.now());
          }
          if (result.reauthRequired || result.code === 'AUTH_EXPIRED') {
            state.updateLiveOrderExecution(liveOrderId, {
              executionState: 'AUTH_EXPIRED',
              brokerOrderId: result.brokerOrderId,
              note: result.message || `${acct} session expired — please re-authenticate.`,
              status: 'CANCELLED',
            });
            state.bumpTradingBrokerVaultVersion();
            return;
          }
          if (result.ambiguous || result.code === 'AMBIGUOUS_TIMEOUT') {
            const warnMsg = result.message || 'Broker response timed out — verifying order book before retrying';
            state.updateLiveOrderExecution(liveOrderId, {
              executionState: 'AMBIGUOUS_PENDING',
              brokerOrderId: result.brokerOrderId,
              note: warnMsg,
              status: 'OPEN',
            });
            reconcileAmbiguousLiveOrder(acct, liveOrderId, result.clientOrderId || clientOrderId, warnMsg);
            return;
          }
          state.updateLiveOrderExecution(liveOrderId, {
            executionState: !result.ok
              ? 'REJECTED'
              : result.executionMode === 'LOCAL_DESK'
                ? 'LOCAL_DESK'
                : 'ACCEPTED',
            brokerOrderId: result.brokerOrderId,
            note: result.message,
            status: result.ok ? 'OPEN' : 'CANCELLED',
          });
        })
        .catch((err) => {
          UI_LIVE_ORDER_IN_FLIGHT.delete(lockKey);
          const msg = err instanceof Error ? err.message : String(err);
          if (isLiveOrderTimeoutMessage(msg)) {
            UI_LIVE_ORDER_RECENT.set(lockKey, Date.now());
            const warnMsg = 'Broker response timed out — verifying order book before retrying';
            state.updateLiveOrderExecution(liveOrderId, {
              executionState: 'AMBIGUOUS_PENDING',
              note: `${warnMsg} (${msg})`,
              status: 'OPEN',
            });
            reconcileAmbiguousLiveOrder(acct, liveOrderId, clientOrderId, warnMsg);
            return;
          }
          state.updateLiveOrderExecution(liveOrderId, {
            executionState: 'REJECTED',
            note: msg,
            status: 'CANCELLED',
          });
        });
    } else {
      state.updateLiveOrderExecution(liveOrderId, {
        executionState: 'LOCAL_DESK',
        note: 'Trading broker IPC is unavailable; order was recorded locally only.',
      });
    }

    return { ok: true, routedTo: acct };
  },

  setPaperBottomPanelHeight: (paperBottomPanelHeight) =>
    set({ paperBottomPanelHeight: Math.max(120, Math.min(760, paperBottomPanelHeight)) }),

  recordLiveOrder: (order) => {
    const state = useAppStore.getState();
    const inst =
      resolveActiveInstrument(state.instruments, order.instrumentId, order.symbol, state.selectedExchange) ??
      state.instruments.find((i) => i.id === order.instrumentId || i.symbol === order.symbol);
    const brokerSpec = getBrokerSpecification(order.broker, inst, order.symbol);
    const mult =
      typeof order.multiplier === 'number' && Number.isFinite(order.multiplier) && order.multiplier > 0
        ? order.multiplier
        : brokerSpec.contractMultiplier || 1;
    const effectiveSpec = mult !== brokerSpec.contractMultiplier ? { ...brokerSpec, contractMultiplier: mult } : brokerSpec;
    const entryFee =
      order.status === 'FILLED'
        ? calculateOrderFees(effectiveSpec, order.side, order.price, order.qty, order.symbol)
        : 0;
    const initialMetrics =
      order.status === 'FILLED'
        ? computePositionPnLMetrics(
            effectiveSpec,
            order.symbol,
            order.side,
            order.qty,
            mult,
            order.price,
            order.price,
            entryFee,
            state.tickerSnapshots,
          )
        : { netPnl: 0, pnlPercent: 0 };

    const id = `live-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const nowMs = Date.now();
    const nextOrder: LiveOrderRecord = {
      ...order,
      id,
      multiplier: mult,
      currency: order.currency || effectiveSpec.currency,
      currentPrice: order.price,
      feesPaid: entryFee,
      unrealizedPnl: order.status === 'FILLED' ? Number(initialMetrics.netPnl.toFixed(2)) : 0,
      unrealizedPnlPercent: order.status === 'FILLED' ? Number(initialMetrics.pnlPercent.toFixed(2)) : 0,
      filledAtMs: order.status === 'FILLED' ? nowMs : null,
      createdAtMs: nowMs,
    };
    set((prev) => {
      const next = [nextOrder, ...prev.liveOrders].slice(0, 300);
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem('insiderview_live_orders_v1', JSON.stringify(next));
        }
      } catch {
        // Ignore storage quota errors
      }
      return { liveOrders: next };
    });
    return id;
  },

  updateLiveOrderExecution: (id, patch) =>
    set((prev) => {
      const next = prev.liveOrders.map((order) => order.id === id ? { ...order, ...patch } : order);
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem('insiderview_live_orders_v1', JSON.stringify(next));
        }
      } catch {
        // Keep the current session state if persistence is unavailable.
      }
      return { liveOrders: next };
    }),

  cancelLiveOrder: (id) =>
    set((prev) => {
      const target = prev.liveOrders.find((o) => o.id === id && o.status === 'OPEN');
      if (!target) return prev;
      // Never locally overwrite an order while submission or remote cancellation is already in flight
      if (target.executionState === 'CANCEL_PENDING' || target.executionState === 'SUBMITTING') {
        return prev;
      }
      if (target.executionState === 'ACCEPTED' || target.executionState === 'AMBIGUOUS_PENDING') {
        if (
          target.brokerOrderId &&
          typeof window !== 'undefined' &&
          window.insiderview?.tradingBroker?.cancelOrder
        ) {
          void window.insiderview.tradingBroker
            .cancelOrder(target.broker, target.brokerOrderId)
            .then((result) => {
              const st = useAppStore.getState();
              if (result.reauthRequired || result.code === 'AUTH_EXPIRED') {
                st.updateLiveOrderExecution(id, {
                  executionState: 'AUTH_EXPIRED',
                  note: result.message || `${target.broker} session expired — please re-authenticate.`,
                });
                st.bumpTradingBrokerVaultVersion();
                return;
              }
              if (result.ambiguous || result.code === 'AMBIGUOUS_TIMEOUT') {
                const warnMsg =
                  result.message || 'Broker response timed out — verifying order book before retrying';
                st.updateLiveOrderExecution(id, {
                  executionState: 'AMBIGUOUS_PENDING',
                  note: warnMsg,
                });
                if (target.clientOrderId) {
                  reconcileAmbiguousLiveOrder(target.broker, id, target.clientOrderId, warnMsg);
                }
                return;
              }
              st.updateLiveOrderExecution(
                id,
                result.ok
                  ? { executionState: 'CANCELLED', status: 'CANCELLED', note: result.message }
                  : { executionState: 'ACCEPTED', note: result.message },
              );
            })
            .catch((err) => {
              const msg = err instanceof Error ? err.message : String(err);
              const st = useAppStore.getState();
              if (isLiveOrderTimeoutMessage(msg)) {
                const warnMsg = 'Broker response timed out — verifying order book before retrying';
                st.updateLiveOrderExecution(id, {
                  executionState: 'AMBIGUOUS_PENDING',
                  note: `${warnMsg} (${msg})`,
                });
                if (target.clientOrderId) {
                  reconcileAmbiguousLiveOrder(target.broker, id, target.clientOrderId, warnMsg);
                }
                return;
              }
              st.updateLiveOrderExecution(id, {
                executionState: 'ACCEPTED',
                note: msg,
              });
            });
          const pending = prev.liveOrders.map((o) =>
            o.id === id ? { ...o, executionState: 'CANCEL_PENDING' as const } : o,
          );
          try {
            if (typeof window !== 'undefined') {
              window.localStorage.setItem('insiderview_live_orders_v1', JSON.stringify(pending));
            }
          } catch {
            // Keep the current session state if persistence is unavailable.
          }
          return { liveOrders: pending };
        }
        const note =
          target.executionState === 'AMBIGUOUS_PENDING'
            ? 'Order status is pending broker reconciliation — refresh open orders before cancelling.'
            : target.brokerOrderId
              ? 'Broker cancellation is unavailable in this session.'
              : 'Broker did not return an order ID; remote cancellation is unavailable.';
        const unchanged = prev.liveOrders.map((o) => (o.id === id ? { ...o, note } : o));
        try {
          if (typeof window !== 'undefined') {
            window.localStorage.setItem('insiderview_live_orders_v1', JSON.stringify(unchanged));
          }
        } catch {
          // Keep the current session state if persistence is unavailable.
        }
        return { liveOrders: unchanged };
      }
      const next = prev.liveOrders.map((o) =>
        o.id === id && o.status === 'OPEN' ? { ...o, status: 'CANCELLED' as const } : o,
      );
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem('insiderview_live_orders_v1', JSON.stringify(next));
        }
      } catch {
        // Ignore storage quota errors
      }
      return { liveOrders: next };
    }),

  closeLiveOrder: (id, exitPriceOverride) =>
    set((prev) => {
      const nowMs = Date.now();
      const next = prev.liveOrders.map((o) => {
        if (o.id !== id || o.status !== 'FILLED') return o;
        const inst = prev.instruments.find((i) => i.id === o.instrumentId || i.symbol === o.symbol);
        const brokerSpec = getBrokerSpecification(o.broker, inst, o.symbol);
        const mult = o.multiplier ?? brokerSpec.contractMultiplier ?? 1;
        const effectiveSpec = mult !== brokerSpec.contractMultiplier ? { ...brokerSpec, contractMultiplier: mult } : brokerSpec;
        const exitSide: PaperOrderSide = o.side === 'BUY' ? 'SELL' : 'BUY';

        // Resolve accurate per-symbol exit price (never contaminate with another chart's candle!)
        const snap = findBestTickerSnapshot(prev.tickerSnapshots, o.instrumentId, o.symbol, inst?.id);
        const lastCandle = prev.candles.length > 0 ? prev.candles[prev.candles.length - 1] : null;
        const matchingCandleClose =
          lastCandle && isCandleMatchingChart(lastCandle, o.instrumentId, o.symbol, inst?.id)
            ? lastCandle.close
            : undefined;
        let resolvedExit =
          exitPriceOverride && Number.isFinite(exitPriceOverride) && exitPriceOverride > 0
            ? exitPriceOverride
            : exitSide === 'BUY' && snap && typeof (snap as any).askPrice === 'number'
              ? (snap as any).askPrice
              : exitSide === 'SELL' && snap && typeof (snap as any).bidPrice === 'number'
                ? (snap as any).bidPrice
                : snap?.lastPrice ?? matchingCandleClose ?? o.currentPrice ?? o.price;
        if (!Number.isFinite(resolvedExit) || resolvedExit <= 0) {
          resolvedExit = o.price;
        }

        const entryFee =
          typeof o.feesPaid === 'number'
            ? o.feesPaid
            : calculateOrderFees(effectiveSpec, o.side, o.price, o.qty, o.symbol);
        const exitFee = calculateOrderFees(effectiveSpec, exitSide, resolvedExit, o.qty, o.symbol);
        const totalFees = entryFee + exitFee;
        const metrics = computePositionPnLMetrics(
          effectiveSpec,
          o.symbol,
          o.side,
          o.qty,
          mult,
          o.price,
          resolvedExit,
          totalFees,
          prev.tickerSnapshots,
        );

        // Dispatch reverse market order to live broker vault if active (deduplicated per position ID)
        if (
          typeof window !== 'undefined' &&
          window.insiderview?.tradingBroker?.placeOrder &&
          !UI_LIVE_CLOSE_IN_FLIGHT.has(o.id)
        ) {
          UI_LIVE_CLOSE_IN_FLIGHT.add(o.id);
          const closeClientId = createDeterministicLiveClientOrderId(o.broker, `close:${o.id}`, nowMs);
          void window.insiderview.tradingBroker
            .placeOrder({
              broker: o.broker,
              symbol: o.symbol,
              instrumentId: o.instrumentId,
              side: exitSide,
              orderType: 'MARKET',
              qty: o.qty,
              price: resolvedExit,
              clientOrderId: closeClientId,
              allowDuplicateTap: true,
            })
            .then((res) => {
              const st = useAppStore.getState();
              if (res?.reauthRequired || res?.code === 'AUTH_EXPIRED') {
                st.updateLiveOrderExecution(o.id, {
                  executionState: 'AUTH_EXPIRED',
                  note: res.message || `${o.broker} session expired while closing position — please re-authenticate.`,
                });
                st.bumpTradingBrokerVaultVersion();
              } else if (res?.ambiguous || res?.code === 'AMBIGUOUS_TIMEOUT') {
                const warnMsg =
                  res.message || 'Broker response timed out — verifying order book before retrying';
                st.updateLiveOrderExecution(o.id, {
                  executionState: 'AMBIGUOUS_PENDING',
                  note: warnMsg,
                });
                void window.insiderview?.tradingBroker?.getOpenOrders?.(o.broker).catch(() => {});
              } else if (res && !res.ok) {
                st.updateLiveOrderExecution(o.id, {
                  note: res.message || `${o.broker} close order rejected.`,
                });
              }
            })
            .catch((err) => {
              const msg = err instanceof Error ? err.message : String(err);
              const st = useAppStore.getState();
              if (isLiveOrderTimeoutMessage(msg)) {
                st.updateLiveOrderExecution(o.id, {
                  executionState: 'AMBIGUOUS_PENDING',
                  note: `Broker response timed out — verifying order book before retrying (${msg})`,
                });
                void window.insiderview?.tradingBroker?.getOpenOrders?.(o.broker).catch(() => {});
              } else {
                st.updateLiveOrderExecution(o.id, { note: msg });
              }
            })
            .finally(() => {
              UI_LIVE_CLOSE_IN_FLIGHT.delete(o.id);
            });
        }

        return {
          ...o,
          status: 'CLOSED' as const,
          multiplier: mult,
          currency: o.currency || effectiveSpec.currency,
          currentPrice: resolvedExit,
          exitPrice: resolvedExit,
          feesPaid: Number(totalFees.toFixed(2)),
          realizedPnl: Number(metrics.netPnl.toFixed(2)),
          realizedPnlPercent: Number(metrics.pnlPercent.toFixed(2)),
          unrealizedPnl: 0,
          unrealizedPnlPercent: 0,
          closedAtMs: nowMs,
        };
      });
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem('insiderview_live_orders_v1', JSON.stringify(next));
        }
      } catch {
        // Ignore storage quota errors
      }
      const justClosed = next.filter((o) => o.id === id && o.status === 'CLOSED');
      const autoJournal = appendAutoLoggedJournalEntries(
        prev.journalEntries,
        prev.journalAutoLog,
        prev.paperAccount.currency || 'USD',
        [],
        justClosed,
      );
      return {
        liveOrders: next,
        ...(autoJournal ? { journalEntries: autoJournal } : {}),
      };
    }),

  addJournalEntry: (entry) => {
    const id = `jnl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const computedR =
      typeof entry.rMultiple === 'number' && Number.isFinite(entry.rMultiple)
        ? entry.rMultiple
        : typeof entry.plannedRisk === 'number' && Number.isFinite(entry.plannedRisk) && entry.plannedRisk > 0
          ? Number((entry.netPnl / entry.plannedRisk).toFixed(2))
          : null;
    const fullEntry: JournalTradeEntry = {
      ...entry,
      currency: inferJournalCurrency(entry.symbol, entry.currency),
      rMultiple: computedR,
      id,
      createdAt: Math.floor(Date.now() / 1000),
    };
    set((prev) => {
      const next = [fullEntry, ...prev.journalEntries].slice(0, 2000);
      persistJournalEntriesSafely(next);
      return { journalEntries: next };
    });
    return id;
  },

  updateJournalEntry: (id, patch) =>
    set((prev) => {
      const next = prev.journalEntries.map((e) => {
        if (e.id !== id) return e;
        const merged: JournalTradeEntry = { ...e, ...patch };
        if ('plannedRisk' in patch && !('rMultiple' in patch)) {
          merged.rMultiple =
            typeof merged.plannedRisk === 'number' &&
            Number.isFinite(merged.plannedRisk) &&
            merged.plannedRisk > 0
              ? Number((merged.netPnl / merged.plannedRisk).toFixed(2))
              : null;
        }
        return merged;
      });
      persistJournalEntriesSafely(next);
      return { journalEntries: next };
    }),

  deleteJournalEntry: (id) =>
    set((prev) => {
      const next = prev.journalEntries.filter((e) => e.id !== id);
      persistJournalEntriesSafely(next);
      return { journalEntries: next };
    }),

  clearJournalEntries: () =>
    set(() => {
      persistJournalEntriesSafely([]);
      return { journalEntries: [] };
    }),

  importPaperTradesToJournal: () => {
    const state = useAppStore.getState();
    const existingPaperKeys = new Set(
      state.journalEntries
        .filter((j) => j.source === 'paper')
        .map((j) => `${j.paperTradeId ?? ''}:${j.entryTime}:${j.exitTime}:${j.symbol}`),
    );
    const existingLiveKeys = new Set(
      state.journalEntries
        .filter((j) => j.source === 'live')
        .map((j) => `${j.liveOrderId ?? ''}:${j.exitTime}:${j.symbol}`),
    );

    const added: JournalTradeEntry[] = [];
    let skipped = 0;

    for (const pt of state.paperTradeHistory) {
      const entrySec = Math.floor((pt.entryTimeMs || Date.now()) / 1000);
      const exitSec = Math.floor((pt.exitTimeMs || Date.now()) / 1000);
      const dedupeKey = `${pt.id}:${entrySec}:${exitSec}:${pt.symbol.toUpperCase()}`;
      if (existingPaperKeys.has(dedupeKey)) {
        skipped += 1;
        continue;
      }
      existingPaperKeys.add(dedupeKey);
      added.push(buildJournalEntryFromPaperTrade(pt, state.paperAccount.currency || 'USD'));
    }

    for (const lo of state.liveOrders) {
      if (lo.status !== 'CLOSED' || typeof lo.exitPrice !== 'number') continue;
      const exitSec = Math.floor((lo.closedAtMs || lo.createdAtMs) / 1000);
      const dedupeKey = `${lo.id}:${exitSec}:${lo.symbol.toUpperCase()}`;
      if (existingLiveKeys.has(dedupeKey)) {
        skipped += 1;
        continue;
      }
      existingLiveKeys.add(dedupeKey);
      const entry = buildJournalEntryFromLiveOrder(lo);
      if (entry) added.push(entry);
    }

    if (added.length > 0) {
      const next = [...added, ...state.journalEntries].slice(0, 2000);
      persistJournalEntriesSafely(next);
      set({ journalEntries: next });
    }
    return { imported: added.length, skipped };
  },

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

  placePaperOrder: (order) => {
    let outcome: PaperOrderActionResult = { ok: true };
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
        resolveActiveInstrument(prev.instruments, instrumentId, symbol, prev.selectedExchange) ??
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
      const { spec: effectiveSpec, multiplier } = resolveEffectivePaperSpec({
        instrument: specInstrumentHint,
        symbol: specSymbolHint,
        multiplierOverride: order.multiplier,
        exchangeHint: order.exchange,
        brokerProfile: resolvedOptionDetails ? 'AUTO' : prev.paperBrokerProfile,
        isOption: Boolean(resolvedOptionDetails),
      });
      const spec = effectiveSpec;
      const histLastCandle = prev.candles.length > 0 ? prev.candles[prev.candles.length - 1] : null;
      const matchingLiveCandle =
        !prev.isReplayActive &&
        isCandleMatchingChart(prev.latestLiveCandle, instrumentId, symbol, inst?.id)
          ? prev.latestLiveCandle
          : null;
      const lastCandle =
        matchingLiveCandle && (!histLastCandle || matchingLiveCandle.openTimeMs >= histLastCandle.openTimeMs)
          ? matchingLiveCandle
          : histLastCandle;
      const nonOptionCandleClose =
        lastCandle && !isOptionSymbolLike(prev.selectedSymbol, prev.selectedInstrumentId)
          ? lastCandle.close
          : undefined;
      const snap = !isOptionSymbolLike(instrumentId)
        ? findBestTickerSnapshot(prev.tickerSnapshots, instrumentId, symbol, inst?.id)
        : !isOptionSymbolLike(prev.selectedInstrumentId)
          ? findBestTickerSnapshot(
              prev.tickerSnapshots,
              prev.selectedInstrumentId,
              prev.selectedSymbol,
              inst?.id,
            )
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
      const explicitNow =
        typeof order.nowMs === 'number' && Number.isFinite(order.nowMs) && order.nowMs > 0
          ? order.nowMs
          : null;
      const now = explicitNow ?? (prev.isReplayActive && lastCandle ? lastCandle.openTimeMs : Date.now());
      const sessionInst =
        prev.instruments.find((i) => i.id === instrumentId || i.symbol === symbol) ??
        underlyingInst ??
        null;
      const sessionStatus = getMarketSessionStatus({
        symbol,
        instrumentId,
        provider: sessionInst?.dataProvider || order.exchange || effectiveSpec.exchangeType,
        exchange: order.exchange ?? effectiveSpec.exchangeType,
        assetCategory: sessionInst?.assetCategory,
        nowMs: now,
      });
      const isSessionOpen = prev.isReplayActive || sessionStatus.isOpen;

      if (!isSessionOpen && order.type === 'MARKET') {
        const rejectReason =
          sessionStatus.reason ||
          `Market is closed (${sessionStatus.sessionLabel}). Use Limit/Stop for AMO or enable Replay Mode.`;
        outcome = { ok: false, reason: rejectReason };
        return {
          paperOrderNotice: { kind: 'error', text: rejectReason, timestampMs: now },
        };
      }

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
        isSessionOpen &&
        order.type === 'LIMIT' &&
        ((order.side === 'BUY' && targetPrice >= marketPrice) ||
          (order.side === 'SELL' && targetPrice <= marketPrice));

      if (isSessionOpen && (isMarket || isExecutableLimit)) {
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

        const orderAccountId: PaperAccountId = resolveDesktopPaperAccountId({
          instrumentId,
          symbol,
          currency: resolvedCurrency,
          exchange: resolvedExchange,
        });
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
          accountId: orderAccountId,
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
          accountId: orderAccountId,
        };

        const nextPositions = [newPos, ...prev.paperPositions];
        const nextOrders = capPaperOrders([filledOrder, ...prev.paperOrders]);
        const baseTargetAcct =
          orderAccountId === prev.activePaperAccountId
            ? prev.paperAccount
            : (prev.paperAccountsById[orderAccountId] ?? prev.paperAccount);
        const acctCurr = baseTargetAcct.currency || getPaperAccountCurrency(orderAccountId);
        const feeInAcctCurr = convertAmountToAccountCurrency(entryFee, resolvedCurrency, acctCurr, prev.tickerSnapshots);
        const scopedPositions = nextPositions.filter((p) => resolveDesktopPaperAccountId(p) === orderAccountId);
        const totalUnrealizedAcct = sumPositionsUnrealizedInAccountCurrency(
          scopedPositions,
          acctCurr,
          prev.tickerSnapshots,
        );
        const updatedTargetAcct: PaperAccount = {
          ...baseTargetAcct,
          equity: baseTargetAcct.balance + totalUnrealizedAcct,
          totalFeesPaid: (baseTargetAcct.totalFeesPaid ?? 0) + feeInAcctCurr,
        };
        const nextAccountsById: Record<PaperAccountId, PaperAccount> = {
          ...prev.paperAccountsById,
          [orderAccountId]: updatedTargetAcct,
        };
        const nextActiveId = orderAccountId;
        const nextAccount = nextAccountsById[nextActiveId];
        persistPaperTrading(
          nextAccount,
          nextPositions,
          nextOrders,
          prev.paperTradeHistory,
          nextActiveId,
          nextAccountsById,
          now,
        );

        outcome = { ok: true, isAmo: false, orderId: filledOrder.id };

        return {
          paperPositions: nextPositions,
          paperOrders: nextOrders,
          activePaperAccountId: nextActiveId,
          paperAccountsById: nextAccountsById,
          paperAccountsUpdatedAtMs: now,
          paperAccount: nextAccount,
          paperOrderNotice: null,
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

      const restingAccountId: PaperAccountId = resolveDesktopPaperAccountId({
        instrumentId,
        symbol,
        currency: resolvedCurrency,
        exchange: resolvedExchange,
      });

      const isAmoOrder = !isSessionOpen;
      const stopLimitTrigger =
        order.type === 'STOP_LIMIT'
          ? order.stopPrice && order.stopPrice > 0
            ? order.stopPrice
            : targetPrice
          : null;

      const newOrder: PaperOrder = {
        id: `ord-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        instrumentId,
        symbol,
        side: order.side,
        type: order.type,
        price: targetPrice,
        stopPrice: stopLimitTrigger,
        stopTriggered: false,
        qty,
        status: 'OPEN',
        stopLoss: order.stopLoss ?? null,
        takeProfit: order.takeProfit ?? null,
        createdAtMs: now,
        multiplier,
        isReplay: prev.isReplayActive,
        isAmo: isAmoOrder,
        currency: resolvedCurrency,
        exchange: resolvedExchange,
        optionDetails: restingOptionDetails,
        accountId: restingAccountId,
      };

      const nextOrders = capPaperOrders([newOrder, ...prev.paperOrders]);
      persistPaperTrading(
        prev.paperAccount,
        prev.paperPositions,
        nextOrders,
        prev.paperTradeHistory,
        prev.activePaperAccountId,
        prev.paperAccountsById,
        now,
      );

      if (isAmoOrder) {
        const amoMsg = 'AMO queued — will activate when market opens';
        outcome = { ok: true, isAmo: true, orderId: newOrder.id, message: amoMsg };
        return {
          paperOrders: nextOrders,
          paperAccountsUpdatedAtMs: now,
          paperOrderNotice: { kind: 'info', text: amoMsg, timestampMs: now },
        };
      }

      outcome = { ok: true, isAmo: false, orderId: newOrder.id };
      return {
        paperOrders: nextOrders,
        paperAccountsUpdatedAtMs: now,
        paperOrderNotice: null,
      };
    });
    return outcome;
  },

  closePaperPosition: (positionId, exitPriceOverride, reason = 'CLOSE_MARKET', nowMsOverride) => {
    let outcome: PaperOrderActionResult = { ok: true };
    set((prev) => {
      const pos = prev.paperPositions.find((p) => p.id === positionId);
      if (!pos) {
        outcome = { ok: false, reason: 'Position not found' };
        return {};
      }

      const lastCandle = prev.candles.length > 0 ? prev.candles[prev.candles.length - 1] : null;
      const inst = prev.instruments.find((i) => i.id === pos.instrumentId || i.symbol === pos.symbol);
      const snap = findBestTickerSnapshot(prev.tickerSnapshots, pos.instrumentId, pos.symbol, inst?.id);
      const matchingCandle =
        lastCandle && isCandleMatchingChart(lastCandle, pos.instrumentId, pos.symbol, inst?.id)
          ? lastCandle
          : null;
      const explicitCloseNow =
        typeof nowMsOverride === 'number' && Number.isFinite(nowMsOverride) && nowMsOverride > 0
          ? nowMsOverride
          : null;
      const now = explicitCloseNow ?? (prev.isReplayActive && matchingCandle ? matchingCandle.openTimeMs : Date.now());

      const closeSessionStatus = getMarketSessionStatus({
        symbol: pos.symbol,
        instrumentId: pos.instrumentId,
        provider: inst?.dataProvider || pos.exchange,
        exchange: pos.exchange,
        assetCategory: inst?.assetCategory,
        nowMs: now,
      });
      if (!prev.isReplayActive && !closeSessionStatus.isOpen && reason !== 'EXPIRED') {
        const rejectReason =
          closeSessionStatus.reason ||
          `Market is closed (${closeSessionStatus.sessionLabel}). Position cannot be closed at market outside trading hours.`;
        outcome = { ok: false, reason: rejectReason };
        return {
          paperOrderNotice: { kind: 'error', text: rejectReason, timestampMs: now },
        };
      }

      const { spec: effectiveSpec, multiplier: mult } = resolveEffectivePaperSpec({
        instrument: inst,
        symbol: pos.symbol,
        multiplierOverride: pos.multiplier,
        exchangeHint: pos.exchange,
        brokerProfile: pos.optionDetails ? 'AUTO' : prev.paperBrokerProfile,
        isOption: Boolean(pos.optionDetails),
      });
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
          ? (matchingCandle?.close ?? pos.currentPrice)
          : (snap?.lastPrice ?? matchingCandle?.close ?? pos.currentPrice);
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
      const exitFee = calculateOrderFees(effectiveSpec, exitSide, exitPrice, pos.qty, pos.symbol, underlyingSpotForFee);
      const totalFees = (pos.feesPaid ?? 0) + exitFee;

      const closeMetrics = computePositionPnLMetrics(
        effectiveSpec,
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
      const posCurrency = pos.currency ?? effectiveSpec.currency;

      const posAccountId: PaperAccountId = resolveDesktopPaperAccountId({
        accountId: pos.accountId,
        instrumentId: pos.instrumentId,
        symbol: pos.symbol,
        currency: posCurrency,
        exchange: pos.exchange,
      });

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
        stopLossPrice: pos.stopLoss ?? null,
        currency: posCurrency,
        exchange: pos.exchange ?? effectiveSpec.exchangeType,
        feesPaid: totalFees,
        optionDetails: pos.optionDetails,
        accountId: posAccountId,
      };

      const nextPositions = prev.paperPositions.filter((p) => p.id !== positionId);
      const nextHistory = capPaperTradeHistory([tradeRecord, ...prev.paperTradeHistory]);
      const basePosAccount =
        posAccountId === prev.activePaperAccountId
          ? prev.paperAccount
          : (prev.paperAccountsById[posAccountId] ?? prev.paperAccount);
      const acctCurr = basePosAccount.currency || getPaperAccountCurrency(posAccountId);
      const realizedInAcctCurr = convertAmountToAccountCurrency(
        realizedPnl,
        posCurrency,
        acctCurr,
        prev.tickerSnapshots,
      );
      const exitFeeInAcctCurr = convertAmountToAccountCurrency(
        exitFee,
        posCurrency,
        acctCurr,
        prev.tickerSnapshots,
      );
      const nextBalance = basePosAccount.balance + realizedInAcctCurr;
      const scopedPositions = nextPositions.filter((p) => resolveDesktopPaperAccountId(p) === posAccountId);
      const totalUnrealized = sumPositionsUnrealizedInAccountCurrency(
        scopedPositions,
        acctCurr,
        prev.tickerSnapshots,
      );
      const updatedPosAccount: PaperAccount = {
        ...basePosAccount,
        balance: nextBalance,
        equity: nextBalance + totalUnrealized,
        totalFeesPaid: (basePosAccount.totalFeesPaid ?? 0) + exitFeeInAcctCurr,
      };
      const nextAccountsById: Record<PaperAccountId, PaperAccount> = {
        ...prev.paperAccountsById,
        [posAccountId]: updatedPosAccount,
      };
      const nextAccount: PaperAccount = nextAccountsById[prev.activePaperAccountId] ?? updatedPosAccount;

      persistPaperTrading(
        nextAccount,
        nextPositions,
        prev.paperOrders,
        nextHistory,
        prev.activePaperAccountId,
        nextAccountsById,
        now,
      );
      smartDomAtmRuntimeMap.delete(positionId);

      // Update Prop-Firm Risk Manager daily realized PnL, trade count, and loss streak
      const todayUtc = getUtcTradingDayKey(now);
      const baseRisk =
        prev.riskManagerState.tradingDayUtc === todayUtc
          ? prev.riskManagerState
          : createInitialRiskManagerState(now);
      let nextRiskState: RiskManagerState = {
        ...baseRisk,
        dailyRealizedPnl: Number((baseRisk.dailyRealizedPnl + realizedInAcctCurr).toFixed(2)),
        dailyTradeCount: baseRisk.dailyTradeCount + 1,
        consecutiveLosses: realizedInAcctCurr < 0 ? baseRisk.consecutiveLosses + 1 : 0,
      };
      let finalPositions = nextPositions;
      let finalOrders = prev.paperOrders;
      let finalHistory = nextHistory;
      let finalAccount = nextAccount;
      if (prev.riskManagerConfig.enabled && !nextRiskState.locked) {
        const currSym = acctCurr === 'INR' ? '₹' : '$';
        const riskCheck = evaluateRiskManager(prev.riskManagerConfig, nextRiskState, totalUnrealized, currSym);
        if (riskCheck.breached) {
          nextRiskState = {
            ...nextRiskState,
            locked: true,
            breachCode: riskCheck.code,
            reason: riskCheck.reason,
            lockedAtMs: now,
          };
          if (riskCheck.shouldAutoFlatten && finalPositions.length > 0) {
            let flatBal = finalAccount.balance;
            let flatPnlAcct = 0;
            let streak = nextRiskState.consecutiveLosses;
            const flatRecords: PaperTradeRecord[] = [];
            for (const fp of finalPositions) {
              const fpCurr = fp.currency ?? acctCurr;
              const pnlAcct = convertAmountToAccountCurrency(fp.unrealizedPnl, fpCurr, acctCurr, prev.tickerSnapshots);
              flatBal += pnlAcct;
              flatPnlAcct += pnlAcct;
              streak = pnlAcct < 0 ? streak + 1 : 0;
              flatRecords.push({
                id: `trd-risk-${now}-${Math.random().toString(36).slice(2, 7)}`,
                instrumentId: fp.instrumentId,
                symbol: fp.symbol,
                side: fp.side,
                qty: fp.qty,
                entryPrice: fp.entryPrice,
                exitPrice: fp.currentPrice,
                entryTimeMs: fp.entryTimeMs,
                exitTimeMs: now,
                realizedPnl: fp.unrealizedPnl,
                realizedPnlPercent: fp.unrealizedPnlPercent,
                reason: 'STOP_LOSS',
                multiplier: fp.multiplier ?? 1,
                isReplay: fp.isReplay ?? prev.isReplayActive,
                currency: fpCurr,
                exchange: fp.exchange,
                feesPaid: fp.feesPaid ?? 0,
              });
              smartDomAtmRuntimeMap.delete(fp.id);
            }
            finalPositions = [];
            finalOrders = capPaperOrders(
              finalOrders.map((o) => (o.status === 'OPEN' ? { ...o, status: 'CANCELLED' as const } : o)),
            );
            finalHistory = capPaperTradeHistory([...flatRecords, ...finalHistory]);
            finalAccount = { ...finalAccount, balance: flatBal, equity: flatBal };
            nextRiskState = {
              ...nextRiskState,
              dailyRealizedPnl: Number((nextRiskState.dailyRealizedPnl + flatPnlAcct).toFixed(2)),
              dailyTradeCount: nextRiskState.dailyTradeCount + flatRecords.length,
              consecutiveLosses: streak,
            };
            persistPaperTrading(finalAccount, finalPositions, finalOrders, finalHistory);
          }
        }
      }
      tryWriteLocalStorageJson('insiderview_risk_mgr_state_v1', nextRiskState);

      const finalAccountsById: Record<PaperAccountId, PaperAccount> = {
        ...nextAccountsById,
        [prev.activePaperAccountId]: finalAccount,
      };

      const autoLoggedFromClose = appendAutoLoggedJournalEntries(
        prev.journalEntries,
        prev.journalAutoLog,
        acctCurr,
        finalHistory.slice(0, Math.max(1, finalHistory.length - prev.paperTradeHistory.length)),
      );

      outcome = { ok: true };
      return {
        paperPositions: finalPositions,
        paperOrders: finalOrders,
        paperTradeHistory: finalHistory,
        paperAccountsById: finalAccountsById,
        paperAccountsUpdatedAtMs: now,
        paperAccount: finalAccount,
        riskManagerState: nextRiskState,
        paperOrderNotice: null,
        ...(autoLoggedFromClose ? { journalEntries: autoLoggedFromClose } : {}),
      };
    });
    return outcome;
  },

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

  switchPaperAccount: (accountId: PaperAccountId) =>
    set((prev) => {
      const targetId: PaperAccountId = normalizePaperAccountId(accountId);
      const baseAcct =
        prev.paperAccountsById[targetId] ??
        (getPaperAccountCurrency(targetId) === 'INR' ? DEFAULT_NSE_PAPER_ACCOUNT : DEFAULT_PAPER_ACCOUNT);
      const scopedPositions = prev.paperPositions.filter((p) => resolveDesktopPaperAccountId(p) === targetId);
      const totalUnrealized = sumPositionsUnrealizedInAccountCurrency(
        scopedPositions,
        baseAcct.currency,
        prev.tickerSnapshots,
      );
      const nextAcct: PaperAccount = {
        ...baseAcct,
        equity: baseAcct.balance + totalUnrealized,
      };
      const nextMap: Record<PaperAccountId, PaperAccount> = {
        ...prev.paperAccountsById,
        [targetId]: nextAcct,
      };
      persistPaperTrading(
        nextAcct,
        prev.paperPositions,
        prev.paperOrders,
        prev.paperTradeHistory,
        targetId,
        nextMap,
        prev.paperAccountsUpdatedAtMs,
      );
      return {
        activePaperAccountId: targetId,
        paperAccountsById: nextMap,
        paperAccount: nextAcct,
      };
    }),

  resetPaperAccount: (initialBalance, accountId) =>
    set((prev) => {
      const targetId: PaperAccountId = accountId ?? prev.activePaperAccountId;
      const targetCurrency = getPaperAccountCurrency(targetId);
      const defaultBal =
        typeof initialBalance === 'number' && Number.isFinite(initialBalance)
          ? initialBalance
          : getPaperAccountDefaultBalance(targetId);
      const now = Date.now();
      smartDomAtmRuntimeMap.clear();
      const resetAcct: PaperAccount = {
        initialBalance: defaultBal,
        balance: defaultBal,
        equity: defaultBal,
        currency: targetCurrency,
      };
      const nextPositions = prev.paperPositions.filter((p) => resolveDesktopPaperAccountId(p) !== targetId);
      const nextOrders = prev.paperOrders.filter((o) => resolveDesktopPaperAccountId(o) !== targetId);
      const nextHistory = prev.paperTradeHistory.filter((h) => resolveDesktopPaperAccountId(h) !== targetId);
      const nextMap: Record<PaperAccountId, PaperAccount> = {
        ...prev.paperAccountsById,
        [targetId]: resetAcct,
      };
      const activeAcct = nextMap[prev.activePaperAccountId];
      persistPaperTrading(activeAcct, nextPositions, nextOrders, nextHistory, prev.activePaperAccountId, nextMap, now);
      return {
        paperAccount: activeAcct,
        paperAccountsById: nextMap,
        paperAccountsUpdatedAtMs: now,
        paperPositions: nextPositions,
        paperOrders: nextOrders,
        paperTradeHistory: nextHistory,
      };
    }),

  setPaperAccountBalance: (newBalance: number, accountId) =>
    set((prev) => {
      const targetId: PaperAccountId = accountId ?? prev.activePaperAccountId;
      const baseAcct =
        targetId === prev.activePaperAccountId
          ? prev.paperAccount
          : (prev.paperAccountsById[targetId] ?? prev.paperAccount);
      const fallbackVal = getPaperAccountDefaultBalance(targetId);
      const clamped = Math.max(1, Math.min(100_000_000, Number.isFinite(newBalance) ? newBalance : fallbackVal));
      const diff = clamped - baseAcct.balance;
      const now = Date.now();
      const updatedAcct: PaperAccount = {
        ...baseAcct,
        balance: clamped,
        equity: baseAcct.equity + diff,
        initialBalance: clamped,
      };
      const nextMap: Record<PaperAccountId, PaperAccount> = {
        ...prev.paperAccountsById,
        [targetId]: updatedAcct,
      };
      const activeAcct = nextMap[prev.activePaperAccountId];
      persistPaperTrading(
        activeAcct,
        prev.paperPositions,
        prev.paperOrders,
        prev.paperTradeHistory,
        prev.activePaperAccountId,
        nextMap,
        now,
      );
      return {
        paperAccount: activeAcct,
        paperAccountsById: nextMap,
        paperAccountsUpdatedAtMs: now,
      };
    }),

  evaluatePaperOrdersAndPositions: (priceOrCandle, timeMs, targetKey) =>
    set((prev) => {
      if (!hasPaperEvaluationTargetsForTick(prev, targetKey)) {
        return {};
      }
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
      let persistentPaperChanged = false;
      let ordersChanged = false;
      let liveOrdersChanged = false;
      let liveOrdersPersistentChanged = false;
      let accountBalance = prev.paperAccount.balance;
      let addedFeesInAcctCurr = 0;
      const acctCurr = prev.paperAccount.currency || 'USD';
      const newHistory: PaperTradeRecord[] = [];
      const remainingPositions: PaperPosition[] = [];
      let updatedOrders = prev.paperOrders;
      const ensureMutableOrders = () => {
        if (updatedOrders === prev.paperOrders) {
          updatedOrders = prev.paperOrders.slice();
        }
        return updatedOrders;
      };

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
        const orderInst = prev.instruments.find(
          (ins) => ins.id === order.instrumentId || ins.symbol === order.symbol,
        );
        if (!prev.isReplayActive) {
          const orderSession = getMarketSessionStatus({
            symbol: order.symbol,
            instrumentId: order.instrumentId,
            provider: orderInst?.dataProvider || order.exchange,
            exchange: order.exchange,
            assetCategory: orderInst?.assetCategory,
            nowMs: now,
          });
          if (!orderSession.isOpen) {
            continue;
          }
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
        let stopTriggeredNow = false;
        if (order.type === 'LIMIT') {
          if (order.side === 'BUY' && evalLow <= order.price) shouldFill = true;
          if (order.side === 'SELL' && evalHigh >= order.price) shouldFill = true;
        } else if (order.type === 'STOP') {
          if (order.side === 'BUY' && evalHigh >= order.price) shouldFill = true;
          if (order.side === 'SELL' && evalLow <= order.price) shouldFill = true;
        } else if (order.type === 'STOP_LIMIT') {
          const triggerPx =
            typeof order.stopPrice === 'number' && Number.isFinite(order.stopPrice) && order.stopPrice > 0
              ? order.stopPrice
              : order.price;
          const isTriggered =
            Boolean(order.stopTriggered) ||
            (order.side === 'BUY' ? evalHigh >= triggerPx : evalLow <= triggerPx);
          if (isTriggered) {
            if (!order.stopTriggered) stopTriggeredNow = true;
            if (order.side === 'BUY' && evalLow <= order.price) shouldFill = true;
            if (order.side === 'SELL' && evalHigh >= order.price) shouldFill = true;
          }
        }

        if (!shouldFill && stopTriggeredNow) {
          ordersChanged = true;
          persistentPaperChanged = true;
          ensureMutableOrders()[i] = { ...order, stopTriggered: true };
        }

        if (shouldFill) {
          ordersChanged = true;
          persistentPaperChanged = true;
          ensureMutableOrders()[i] = {
            ...order,
            status: 'FILLED',
            filledAtMs: now,
            fillPrice: order.price,
            ...(stopTriggeredNow ? { stopTriggered: true } : {}),
          };
          const inst = orderInst;
          const { spec, multiplier: mult } = resolveEffectivePaperSpec({
            instrument: inst,
            symbol: order.symbol,
            multiplierOverride: order.multiplier,
            exchangeHint: order.exchange,
            brokerProfile: order.optionDetails ? 'AUTO' : prev.paperBrokerProfile,
            isOption: Boolean(order.optionDetails),
          });
          const entryFee = calculateOrderFees(spec, order.side, order.price, order.qty, order.symbol);
          const fillCurrency = order.currency ?? spec.currency;
          addedFeesInAcctCurr += convertAmountToAccountCurrency(entryFee, fillCurrency, acctCurr, prev.tickerSnapshots);
          let pnl: number;
          let pnlPct: number;
          if (order.optionDetails) {
            pnl =
              order.side === 'BUY'
                ? (evalClose - order.price) * order.qty * mult - entryFee
                : (order.price - evalClose) * order.qty * mult - entryFee;
            pnlPct = order.price > 0 ? (pnl / (order.price * order.qty * mult)) * 100 : 0;
          } else {
            const pnlCalc = computePositionPnLMetrics(
              spec,
              order.symbol,
              order.side,
              order.qty,
              mult,
              order.price,
              evalClose,
              entryFee,
              prev.tickerSnapshots,
            );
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
        if (!prev.isReplayActive) {
          const posSession = getMarketSessionStatus({
            symbol: pos.symbol,
            instrumentId: pos.instrumentId,
            provider: inst?.dataProvider || pos.exchange,
            exchange: pos.exchange,
            assetCategory: inst?.assetCategory,
            nowMs: now,
          });
          if (!posSession.isOpen) {
            remainingPositions.push(pos);
            continue;
          }
        }
        const { spec, multiplier: mult } = resolveEffectivePaperSpec({
          instrument: inst,
          symbol: pos.symbol,
          multiplierOverride: pos.multiplier,
          exchangeHint: pos.exchange,
          brokerProfile: pos.optionDetails ? 'AUTO' : prev.paperBrokerProfile,
          isOption: Boolean(pos.optionDetails),
        });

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
            persistentPaperChanged = true;
            const posCurr = pos.currency ?? spec.currency;
            accountBalance += convertAmountToAccountCurrency(settledPnl, posCurr, acctCurr, prev.tickerSnapshots);
            addedFeesInAcctCurr += convertAmountToAccountCurrency(exitFee, posCurr, acctCurr, prev.tickerSnapshots);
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
          persistentPaperChanged = true;
          smartDomAtmRuntimeMap.delete(pos.id);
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
          const posCurr = pos.currency ?? spec.currency;
          accountBalance += convertAmountToAccountCurrency(settledMetrics.netPnl, posCurr, acctCurr, prev.tickerSnapshots);
          addedFeesInAcctCurr += convertAmountToAccountCurrency(exitFee, posCurr, acctCurr, prev.tickerSnapshots);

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
            stopLossPrice: pos.stopLoss ?? null,
            currency: pos.currency ?? spec.currency,
            exchange: pos.exchange ?? spec.exchangeType,
            feesPaid: totalFees,
            optionDetails: pos.optionDetails,
          });
        } else {
          // Run ATAS Smart DOM ATM Strategy (Auto-Breakeven, Trailing Stop, Partial Take-Profit)
          let effectivePos = pos;
          if (prev.smartDomAtmConfig.enabled && !pos.optionDetails) {
            const instForAtm = prev.instruments.find(
              (ins) => ins.id === pos.instrumentId || ins.symbol === pos.symbol,
            );
            const atmPipSize =
              instForAtm?.pipSize && instForAtm.pipSize > 0
                ? instForAtm.pipSize
                : pos.symbol.toUpperCase().includes('BTC')
                  ? 0.5
                  : pos.entryPrice >= 100
                    ? 0.05
                    : 0.0001;
            const atmEval = evaluateAtmPositionUpdate(
              {
                side: pos.side,
                entryPrice: pos.entryPrice,
                qty: pos.qty,
                stopLoss: pos.stopLoss ?? null,
              },
              closePrice,
              atmPipSize,
              prev.smartDomAtmConfig,
              smartDomAtmRuntimeMap.get(pos.id) ?? null,
            );
            smartDomAtmRuntimeMap.set(pos.id, atmEval.nextRuntime);

            if (atmEval.slChanged && atmEval.nextStopLoss !== null) {
              effectivePos = { ...effectivePos, stopLoss: atmEval.nextStopLoss };
              positionsChanged = true;
              persistentPaperChanged = true;
            }
            if (atmEval.partialCloseQty > 0 && atmEval.partialCloseQty < effectivePos.qty) {
              persistentPaperChanged = true;
              const exitSide = effectivePos.side === 'BUY' ? 'SELL' : 'BUY';
              const partialFee = calculateOrderFees(spec, exitSide, closePrice, atmEval.partialCloseQty, effectivePos.symbol);
              const partialMetrics = computePositionPnLMetrics(
                spec,
                effectivePos.symbol,
                effectivePos.side,
                atmEval.partialCloseQty,
                mult,
                effectivePos.entryPrice,
                closePrice,
                partialFee,
                prev.tickerSnapshots,
              );
              const posCurr = effectivePos.currency ?? spec.currency;
              accountBalance += convertAmountToAccountCurrency(partialMetrics.netPnl, posCurr, acctCurr, prev.tickerSnapshots);
              addedFeesInAcctCurr += convertAmountToAccountCurrency(partialFee, posCurr, acctCurr, prev.tickerSnapshots);
              newHistory.push({
                id: `trd-ptp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                instrumentId: effectivePos.instrumentId,
                symbol: effectivePos.symbol,
                side: effectivePos.side,
                qty: atmEval.partialCloseQty,
                entryPrice: effectivePos.entryPrice,
                exitPrice: closePrice,
                entryTimeMs: effectivePos.entryTimeMs,
                exitTimeMs: now,
                realizedPnl: partialMetrics.netPnl,
                realizedPnlPercent: partialMetrics.pnlPercent,
                reason: 'TAKE_PROFIT',
                multiplier: mult,
                isReplay: effectivePos.isReplay ?? prev.isReplayActive,
                currency: posCurr,
                exchange: effectivePos.exchange ?? spec.exchangeType,
                feesPaid: partialFee,
              });
              const prevQty = effectivePos.qty;
              const remainingQty = Number((prevQty - atmEval.partialCloseQty).toFixed(6));
              const proratedFees =
                prevQty > 0 ? Number(((effectivePos.feesPaid ?? 0) * (remainingQty / prevQty)).toFixed(4)) : 0;
              effectivePos = {
                ...effectivePos,
                qty: remainingQty,
                feesPaid: proratedFees,
              };
              positionsChanged = true;
            }
          }

          const openMetrics = computePositionPnLMetrics(
            spec,
            effectivePos.symbol,
            effectivePos.side,
            effectivePos.qty,
            mult,
            effectivePos.entryPrice,
            closePrice,
            effectivePos.feesPaid ?? 0,
            prev.tickerSnapshots,
          );
          if (
            effectivePos.currentPrice !== closePrice ||
            effectivePos.unrealizedPnl !== openMetrics.netPnl ||
            effectivePos.multiplier !== mult
          ) {
            positionsChanged = true;
          }
          remainingPositions.push({
            ...effectivePos,
            currentPrice: closePrice,
            unrealizedPnl: openMetrics.netPnl,
            unrealizedPnlPercent: openMetrics.pnlPercent,
            multiplier: mult,
          });
        }
      }

      // 3. Evaluate Live Broker Orders & Positions (broker-specific multipliers, FX cross rates & fees)
      let nextLiveOrders = prev.liveOrders;
      if (prev.liveOrders.length > 0 && !isDirectOptionTick) {
        const clonedLive: LiveOrderRecord[] = [];
        for (let i = 0; i < prev.liveOrders.length; i++) {
          const lo = prev.liveOrders[i];
          if (lo.status !== 'OPEN' && lo.status !== 'FILLED') {
            clonedLive.push(lo);
            continue;
          }
          if (
            !doesPaperItemMatchTickTarget(
              targetKey,
              lo.instrumentId,
              lo.symbol,
              undefined,
              prev.selectedInstrumentId,
              prev.selectedSymbol,
            )
          ) {
            clonedLive.push(lo);
            continue;
          }

          const inst = prev.instruments.find((ins) => ins.id === lo.instrumentId || ins.symbol === lo.symbol);
          const brokerSpec = getBrokerSpecification(lo.broker, inst, lo.symbol);
          const mult = lo.multiplier ?? brokerSpec.contractMultiplier ?? 1;
          const effSpec = mult !== brokerSpec.contractMultiplier ? { ...brokerSpec, contractMultiplier: mult } : brokerSpec;

          if (lo.status === 'OPEN') {
            const shouldFillLive =
              (lo.orderType === 'LIMIT' &&
                ((lo.side === 'BUY' && lowPrice <= lo.price) || (lo.side === 'SELL' && highPrice >= lo.price))) ||
              (lo.orderType === 'STOP' &&
                ((lo.side === 'BUY' && highPrice >= lo.price) || (lo.side === 'SELL' && lowPrice <= lo.price)));
            if (shouldFillLive) {
              const entryFee = calculateOrderFees(effSpec, lo.side, lo.price, lo.qty, lo.symbol);
              const m = computePositionPnLMetrics(
                effSpec,
                lo.symbol,
                lo.side,
                lo.qty,
                mult,
                lo.price,
                closePrice,
                entryFee,
                prev.tickerSnapshots,
              );
              liveOrdersChanged = true;
              liveOrdersPersistentChanged = true;
              clonedLive.push({
                ...lo,
                status: 'FILLED',
                multiplier: mult,
                currency: lo.currency || effSpec.currency,
                currentPrice: closePrice,
                feesPaid: Number(entryFee.toFixed(2)),
                unrealizedPnl: Number(m.netPnl.toFixed(2)),
                unrealizedPnlPercent: Number(m.pnlPercent.toFixed(2)),
                filledAtMs: now,
              });
            } else {
              clonedLive.push(lo);
            }
            continue;
          }

          // FILLED live position: check SL / TP and refresh live Unrealized P&L
          let liveClosedExit: number | null = null;
          if (lo.side === 'BUY') {
            if (lo.stopLoss && lowPrice <= lo.stopLoss) liveClosedExit = lo.stopLoss;
            else if (lo.takeProfit && highPrice >= lo.takeProfit) liveClosedExit = lo.takeProfit;
          } else {
            if (lo.stopLoss && highPrice >= lo.stopLoss) liveClosedExit = lo.stopLoss;
            else if (lo.takeProfit && lowPrice <= lo.takeProfit) liveClosedExit = lo.takeProfit;
          }

          if (liveClosedExit !== null) {
            const exitSide: PaperOrderSide = lo.side === 'BUY' ? 'SELL' : 'BUY';
            const entryFee =
              typeof lo.feesPaid === 'number'
                ? lo.feesPaid
                : calculateOrderFees(effSpec, lo.side, lo.price, lo.qty, lo.symbol);
            const exitFee = calculateOrderFees(effSpec, exitSide, liveClosedExit, lo.qty, lo.symbol);
            const totalFees = entryFee + exitFee;
            const m = computePositionPnLMetrics(
              effSpec,
              lo.symbol,
              lo.side,
              lo.qty,
              mult,
              lo.price,
              liveClosedExit,
              totalFees,
              prev.tickerSnapshots,
            );
            liveOrdersChanged = true;
            liveOrdersPersistentChanged = true;
            clonedLive.push({
              ...lo,
              status: 'CLOSED',
              multiplier: mult,
              currency: lo.currency || effSpec.currency,
              currentPrice: liveClosedExit,
              exitPrice: liveClosedExit,
              feesPaid: Number(totalFees.toFixed(2)),
              realizedPnl: Number(m.netPnl.toFixed(2)),
              realizedPnlPercent: Number(m.pnlPercent.toFixed(2)),
              unrealizedPnl: 0,
              unrealizedPnlPercent: 0,
              closedAtMs: now,
            });
          } else {
            const entryFee =
              typeof lo.feesPaid === 'number'
                ? lo.feesPaid
                : calculateOrderFees(effSpec, lo.side, lo.price, lo.qty, lo.symbol);
            const m = computePositionPnLMetrics(
              effSpec,
              lo.symbol,
              lo.side,
              lo.qty,
              mult,
              lo.price,
              closePrice,
              entryFee,
              prev.tickerSnapshots,
            );
            const nextUnreal = Number(m.netPnl.toFixed(2));
            const nextUnrealPct = Number(m.pnlPercent.toFixed(2));
            if (lo.currentPrice !== closePrice || lo.unrealizedPnl !== nextUnreal || lo.multiplier !== mult) {
              liveOrdersChanged = true;
              clonedLive.push({
                ...lo,
                multiplier: mult,
                currency: lo.currency || effSpec.currency,
                currentPrice: closePrice,
                feesPaid: Number(entryFee.toFixed(2)),
                unrealizedPnl: nextUnreal,
                unrealizedPnlPercent: nextUnrealPct,
              });
            } else {
              clonedLive.push(lo);
            }
          }
        }
        if (liveOrdersChanged) {
          nextLiveOrders = clonedLive;
          if (liveOrdersPersistentChanged) {
            tryWriteLocalStorageJson('insiderview_live_orders_v1', nextLiveOrders);
          }
        }
      }

      if (!positionsChanged && !ordersChanged && newHistory.length === 0 && !liveOrdersChanged) {
        return {};
      }

      if (!positionsChanged && !ordersChanged && newHistory.length === 0 && liveOrdersChanged) {
        return { liveOrders: nextLiveOrders };
      }

      let totalUnrealized = sumPositionsUnrealizedInAccountCurrency(
        remainingPositions,
        acctCurr,
        prev.tickerSnapshots,
      );

      // Update Prop-Firm Risk Manager on closed trades + live unrealized drawdown (with optional Auto-Flatten)
      let nextRiskState = prev.riskManagerState;
      let riskStateChanged = false;
      const todayUtc = getUtcTradingDayKey(now);
      if (nextRiskState.tradingDayUtc !== todayUtc) {
        nextRiskState = createInitialRiskManagerState(now);
        riskStateChanged = true;
      }
      if (newHistory.length > 0) {
        let realizedDelta = 0;
        let fullCloseCount = 0;
        let streak = nextRiskState.consecutiveLosses;
        for (const rec of newHistory) {
          const pnlAcct = convertAmountToAccountCurrency(
            rec.realizedPnl,
            rec.currency ?? acctCurr,
            acctCurr,
            prev.tickerSnapshots,
          );
          realizedDelta += pnlAcct;
          const isPartialTp = rec.id.startsWith('trd-ptp-');
          if (!isPartialTp) {
            fullCloseCount += 1;
            streak = pnlAcct < 0 ? streak + 1 : 0;
          }
        }
        nextRiskState = {
          ...nextRiskState,
          dailyRealizedPnl: Number((nextRiskState.dailyRealizedPnl + realizedDelta).toFixed(2)),
          dailyTradeCount: nextRiskState.dailyTradeCount + fullCloseCount,
          consecutiveLosses: streak,
        };
        riskStateChanged = true;
      }
      if (prev.riskManagerConfig.enabled && !nextRiskState.locked) {
        const currSym = acctCurr === 'INR' ? '₹' : '$';
        const rCheck = evaluateRiskManager(prev.riskManagerConfig, nextRiskState, totalUnrealized, currSym);
        if (rCheck.breached) {
          nextRiskState = {
            ...nextRiskState,
            locked: true,
            breachCode: rCheck.code,
            reason: rCheck.reason,
            lockedAtMs: now,
          };
          riskStateChanged = true;
          if (rCheck.shouldAutoFlatten && remainingPositions.length > 0) {
            // Auto-flatten all open paper positions & cancel open orders on daily loss breach
            let flattenedPnlAcct = 0;
            let flattenedCount = 0;
            let flattenedStreak = nextRiskState.consecutiveLosses;
            for (const fp of remainingPositions) {
              const posCurr = fp.currency ?? acctCurr;
              const pnlAcct = convertAmountToAccountCurrency(fp.unrealizedPnl, posCurr, acctCurr, prev.tickerSnapshots);
              accountBalance += pnlAcct;
              flattenedPnlAcct += pnlAcct;
              flattenedCount += 1;
              flattenedStreak = pnlAcct < 0 ? flattenedStreak + 1 : 0;
              newHistory.push({
                id: `trd-risk-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                instrumentId: fp.instrumentId,
                symbol: fp.symbol,
                side: fp.side,
                qty: fp.qty,
                entryPrice: fp.entryPrice,
                exitPrice: fp.currentPrice,
                entryTimeMs: fp.entryTimeMs,
                exitTimeMs: now,
                realizedPnl: fp.unrealizedPnl,
                realizedPnlPercent: fp.unrealizedPnlPercent,
                reason: 'STOP_LOSS',
                multiplier: fp.multiplier ?? 1,
                isReplay: fp.isReplay ?? prev.isReplayActive,
                currency: posCurr,
                exchange: fp.exchange,
                feesPaid: fp.feesPaid ?? 0,
              });
              smartDomAtmRuntimeMap.delete(fp.id);
            }
            remainingPositions.length = 0;
            for (let oi = 0; oi < updatedOrders.length; oi += 1) {
              if (updatedOrders[oi].status === 'OPEN') {
                ensureMutableOrders()[oi] = { ...updatedOrders[oi], status: 'CANCELLED' };
                ordersChanged = true;
              }
            }
            positionsChanged = true;
            persistentPaperChanged = true;
            totalUnrealized = 0;
            nextRiskState = {
              ...nextRiskState,
              dailyRealizedPnl: Number((nextRiskState.dailyRealizedPnl + flattenedPnlAcct).toFixed(2)),
              dailyTradeCount: nextRiskState.dailyTradeCount + flattenedCount,
              consecutiveLosses: flattenedStreak,
            };
          }
        }
      }
      if (riskStateChanged) {
        tryWriteLocalStorageJson('insiderview_risk_mgr_state_v1', nextRiskState);
      }

      const finalPositions = positionsChanged ? remainingPositions : prev.paperPositions;
      const finalOrders = ordersChanged ? capPaperOrders(updatedOrders) : prev.paperOrders;
      const nextHistory =
        newHistory.length > 0
          ? capPaperTradeHistory([...newHistory, ...prev.paperTradeHistory])
          : prev.paperTradeHistory;
      const nextTotalFees = (prev.paperAccount.totalFeesPaid ?? 0) + addedFeesInAcctCurr;
      const nextEquity = accountBalance + totalUnrealized;
      const accountObjChanged =
        accountBalance !== prev.paperAccount.balance ||
        nextEquity !== prev.paperAccount.equity ||
        nextTotalFees !== (prev.paperAccount.totalFeesPaid ?? 0);
      const nextAccount: PaperAccount = accountObjChanged
        ? {
            ...prev.paperAccount,
            balance: accountBalance,
            equity: nextEquity,
            totalFeesPaid: nextTotalFees,
          }
        : prev.paperAccount;

      const nextAccountsById: Record<PaperAccountId, PaperAccount> = accountObjChanged
        ? {
            ...prev.paperAccountsById,
            [prev.activePaperAccountId]: nextAccount,
          }
        : prev.paperAccountsById;
      const hasPersistentPaperMutation = persistentPaperChanged || newHistory.length > 0 || ordersChanged;
      const updatedStamp = hasPersistentPaperMutation ? Date.now() : undefined;
      if (hasPersistentPaperMutation) {
        persistPaperTrading(
          nextAccount,
          finalPositions,
          finalOrders,
          nextHistory,
          prev.activePaperAccountId,
          nextAccountsById,
          updatedStamp,
        );
      }

      const newlyClosedLiveOrders = liveOrdersChanged
        ? nextLiveOrders.filter((lo) => {
            if (lo.status !== 'CLOSED') return false;
            const before = prev.liveOrders.find((p) => p.id === lo.id);
            return before && before.status !== 'CLOSED';
          })
        : [];
      const autoLoggedEval = appendAutoLoggedJournalEntries(
        prev.journalEntries,
        prev.journalAutoLog,
        acctCurr,
        newHistory,
        newlyClosedLiveOrders,
      );

      return {
        ...(positionsChanged ? { paperPositions: finalPositions } : {}),
        ...(ordersChanged ? { paperOrders: finalOrders } : {}),
        ...(newHistory.length > 0 ? { paperTradeHistory: nextHistory } : {}),
        ...(accountObjChanged ? { paperAccountsById: nextAccountsById, paperAccount: nextAccount } : {}),
        ...(hasPersistentPaperMutation && updatedStamp !== undefined ? { paperAccountsUpdatedAtMs: updatedStamp } : {}),
        ...(riskStateChanged ? { riskManagerState: nextRiskState } : {}),
        ...(liveOrdersChanged ? { liveOrders: nextLiveOrders } : {}),
        ...(autoLoggedEval ? { journalEntries: autoLoggedEval } : {}),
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
      const chainSession = prev.isReplayActive
        ? null
        : getMarketSessionStatus({
            symbol: chain.underlying,
            provider: chainProviderUpper || (isIndianChain ? 'FYERS' : 'COINDCX'),
            assetCategory: isIndianChain ? 'INDIAN_FNO' : 'CRYPTO_OPTIONS',
            nowMs: chainNow,
          });
      const isChainSessionOpen =
        prev.isReplayActive ||
        (String(chain.status || '').toUpperCase() !== 'CLOSED' && (chainSession?.isOpen ?? true));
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
      let addedFeesInAcctCurr = 0;
      const acctCurr = prev.paperAccount.currency || 'USD';
      const newHistory: PaperTradeRecord[] = [];
      const remainingPositions: PaperPosition[] = [];
      const updatedOrders = [...prev.paperOrders];

      for (let i = 0; i < updatedOrders.length; i++) {
        const order = updatedOrders[i];
        if (order.status !== 'OPEN' || !order.optionDetails) continue;
        const quote = matchChainQuote(order.optionDetails, order.symbol);
        if (!quote || quote.ltp <= 0) continue;

        let shouldFill = false;
        if (isChainSessionOpen) {
          if (order.type === 'LIMIT') {
            if (order.side === 'BUY' && quote.ltp <= order.price) shouldFill = true;
            if (order.side === 'SELL' && quote.ltp >= order.price) shouldFill = true;
          } else if (order.type === 'STOP') {
            if (order.side === 'BUY' && quote.ltp >= order.price) shouldFill = true;
            if (order.side === 'SELL' && quote.ltp <= order.price) shouldFill = true;
          } else if (order.type === 'STOP_LIMIT') {
            const trig =
              typeof order.stopPrice === 'number' && Number.isFinite(order.stopPrice) && order.stopPrice > 0
                ? order.stopPrice
                : order.price;
            const triggered =
              Boolean(order.stopTriggered) ||
              (order.side === 'BUY' ? quote.ltp >= trig : quote.ltp <= trig);
            if (triggered) {
              if (order.side === 'BUY' && quote.ltp <= order.price) shouldFill = true;
              if (order.side === 'SELL' && quote.ltp >= order.price) shouldFill = true;
            }
          }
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
          const { spec, multiplier: mult } = resolveEffectivePaperSpec({
            instrument: inst,
            symbol: order.symbol,
            multiplierOverride: order.multiplier,
            exchangeHint: order.exchange,
            brokerProfile: 'AUTO',
            isOption: true,
          });
          const entryFee = calculateOrderFees(spec, order.side, order.price, order.qty, order.symbol);
          const fillCurr = order.currency ?? spec.currency;
          addedFeesInAcctCurr += convertAmountToAccountCurrency(entryFee, fillCurr, acctCurr, prev.tickerSnapshots);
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
        if (!prev.isReplayActive && !isChainSessionOpen) {
          remainingPositions.push(pos);
          continue;
        }
        const { spec, multiplier: mult } = resolveEffectivePaperSpec({
          instrument: inst,
          symbol: pos.symbol,
          multiplierOverride: pos.multiplier,
          exchangeHint: pos.exchange,
          brokerProfile: pos.optionDetails ? 'AUTO' : prev.paperBrokerProfile,
          isOption: Boolean(pos.optionDetails),
        });
        const currentOptPrice = quote.ltp;

        const slTp = isChainSessionOpen
          ? evaluateOptionSlTpTrigger(pos.side, pos.stopLoss, pos.takeProfit, currentOptPrice)
          : null;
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
          const posCurr = pos.currency ?? spec.currency;
          accountBalance += convertAmountToAccountCurrency(settledPnl, posCurr, acctCurr, prev.tickerSnapshots);
          addedFeesInAcctCurr += convertAmountToAccountCurrency(exitFee, posCurr, acctCurr, prev.tickerSnapshots);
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
            stopLossPrice: pos.stopLoss ?? null,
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

      const totalUnrealized = sumPositionsUnrealizedInAccountCurrency(
        remainingPositions,
        acctCurr,
        prev.tickerSnapshots,
      );
      const nextOrders = ordersChanged ? capPaperOrders(updatedOrders) : prev.paperOrders;
      const nextHistory =
        newHistory.length > 0
          ? capPaperTradeHistory([...newHistory, ...prev.paperTradeHistory])
          : prev.paperTradeHistory;
      const nextAccount: PaperAccount = {
        ...prev.paperAccount,
        balance: accountBalance,
        equity: accountBalance + totalUnrealized,
        totalFeesPaid: (prev.paperAccount.totalFeesPaid ?? 0) + addedFeesInAcctCurr,
      };

      const nextAccountsById: Record<PaperAccountId, PaperAccount> = {
        ...prev.paperAccountsById,
        [prev.activePaperAccountId]: nextAccount,
      };
      const hasPersistentOptionMutation = newHistory.length > 0 || ordersChanged;
      const optionUpdatedStamp = hasPersistentOptionMutation ? Date.now() : undefined;
      if (hasPersistentOptionMutation) {
        persistPaperTrading(
          nextAccount,
          remainingPositions,
          nextOrders,
          nextHistory,
          prev.activePaperAccountId,
          nextAccountsById,
          optionUpdatedStamp,
        );
      }

      const autoLoggedOpt = appendAutoLoggedJournalEntries(
        prev.journalEntries,
        prev.journalAutoLog,
        acctCurr,
        newHistory,
      );

      return {
        paperPositions: remainingPositions,
        ...(ordersChanged ? { paperOrders: nextOrders } : {}),
        ...(newHistory.length > 0 ? { paperTradeHistory: nextHistory } : {}),
        paperAccountsById: nextAccountsById,
        paperAccount: nextAccount,
        ...(hasPersistentOptionMutation && optionUpdatedStamp !== undefined
          ? { paperAccountsUpdatedAtMs: optionUpdatedStamp }
          : {}),
        ...(autoLoggedOpt ? { journalEntries: autoLoggedOpt } : {}),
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
      if (!sanitizedRange || sanitizedRange.to - sanitizedRange.from < 5) {
        return { chartVisibleLogicalRange: sanitizedRange };
      }
      const updatedRanges = { ...state.savedLogicalRanges };
      delete updatedRanges[seriesKey];
      updatedRanges[seriesKey] = sanitizedRange;
      return {
        chartVisibleLogicalRange: sanitizedRange,
        savedLogicalRanges: capLogicalRangesRecord(updatedRanges),
      };
    }),
  updateChartSettings: (partial) =>
    set((prev) => {
      const nextSettings = sanitizeChartSettings(partial, prev.chartSettings);
      if (areChartSettingsEqual(prev.chartSettings, nextSettings)) {
        return prev;
      }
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
      const scaleTabChanged =
        nextSettings.priceScaleMode !== prev.chartSettings.priceScaleMode ||
        nextSettings.logScale !== prev.chartSettings.logScale ||
        nextSettings.autoScale !== prev.chartSettings.autoScale;
      let nextTabsPatch: { chartTabs?: ChartTabItem[] } = {};
      if (scaleTabChanged && prev.activeTabId && prev.chartTabs.length > 0) {
        const updatedTabs = prev.chartTabs.map((t) =>
          t.id === prev.activeTabId
            ? {
                ...t,
                priceScaleMode: nextSettings.priceScaleMode,
                autoScale: nextSettings.autoScale,
              }
            : t,
        );
        persistChartTabs(updatedTabs, prev.activeTabId);
        nextTabsPatch = { chartTabs: updatedTabs };
      }

      const tzChanged = nextSettings.timezone !== prev.chartSettings.timezone;
      if (tzChanged) {
        const activeInst = resolveActiveInstrument(
          prev.instruments,
          prev.selectedInstrumentId,
          prev.selectedSymbol,
        );
        const exchangeIana = resolveExchangeIanaTimezone(activeInst);
        const nextV2Tz = toV2TimezoneSelection(nextSettings.timezone, new Date(), exchangeIana);
        v2Bridge.client?.workspaceStore.setActiveTimezone(
          nextSettings.timezone === 'UTC' ? 'UTC' : nextV2Tz.label || nextSettings.timezone,
        );
        return {
          chartSettings: nextSettings,
          v2TimezoneSelection: nextV2Tz,
          ...nextTabsPatch,
        };
      }
      return {
        chartSettings: nextSettings,
        ...nextTabsPatch,
      };
    }),
  resetChartSettings: () =>
    set((prev) => {
      persistUserScopedBoolPref(
        TRADING_SHOW_BUYSELL_STORAGE_KEY,
        DEFAULT_CHART_SETTINGS.tradingShowBuySellButtons,
        prev.currentUser?.id ?? null,
      );
      const activeInst = resolveActiveInstrument(
        prev.instruments,
        prev.selectedInstrumentId,
        prev.selectedSymbol,
      );
      const nextV2Tz = toV2TimezoneSelection(
        DEFAULT_CHART_SETTINGS.timezone,
        new Date(),
        resolveExchangeIanaTimezone(activeInst),
      );
      v2Bridge.client?.workspaceStore.setActiveTimezone(
        DEFAULT_CHART_SETTINGS.timezone === 'UTC'
          ? 'UTC'
          : nextV2Tz.label || DEFAULT_CHART_SETTINGS.timezone,
      );
      return {
        chartSettings: { ...DEFAULT_CHART_SETTINGS },
        v2TimezoneSelection: nextV2Tz,
      };
    }),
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
      if (prev.activeChartType === 'footprint') {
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
  updateVDPSettings: (partial) =>
    set((prev) => ({
      vdpSettings: { ...prev.vdpSettings, ...partial },
    })),
  toggleVDP: () =>
    set((prev) => ({
      vdpSettings: {
        ...prev.vdpSettings,
        enabled: !prev.vdpSettings.enabled,
      },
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
  setZenMode: (isZenMode) => set({ isZenMode }),
  toggleZenMode: () => set((prev) => ({ isZenMode: !prev.isZenMode })),
  setCommandPaletteOpen: (isCommandPaletteOpen) => set({ isCommandPaletteOpen }),
  toggleCommandPalette: () =>
    set((prev) => ({ isCommandPaletteOpen: !prev.isCommandPaletteOpen })),
  setIndicatorsModalOpen: (isIndicatorsModalOpen) => set({ isIndicatorsModalOpen }),
  openOptionChain: (underlying = 'BTC', provider?: string) =>
    set((prev) => {
      const nextProv = provider
        ? normalizeStoredOptionProvider(provider)
        : normalizeStoredOptionProvider(prev.optionChainProvider);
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
  setOptionChainProvider: (provider) =>
    set({ optionChainProvider: normalizeStoredOptionProvider(provider) }),
  setExnessSettingsModalOpen: (isExnessSettingsModalOpen) => set({ isExnessSettingsModalOpen }),
  setFyersSettingsModalOpen: (isFyersSettingsModalOpen) => set({ isFyersSettingsModalOpen }),
  setUpdateModalOpen: (isUpdateModalOpen) => set({ isUpdateModalOpen }),
  setUpdaterState: (updaterState) => set({ updaterState }),
  dismissUpdateBanner: (version) => set({ dismissedUpdateVersion: version }),
  setAboutModalOpen: (isAboutModalOpen) => set({ isAboutModalOpen }),
  setPythonStudioOpen: (isPythonStudioOpen, mode) =>
    set((prev) => ({
      isPythonStudioOpen,
      pythonStudioInitialMode: mode ?? prev.pythonStudioInitialMode,
      ...(isPythonStudioOpen
        ? {
            isAiAssistantOpen: false,
            workspaceLayout: { ...prev.workspaceLayout, watchlistCollapsed: true },
          }
        : {}),
      ...(isPythonStudioOpen && prev.activeWorkspace !== 'chart' ? { activeWorkspace: 'chart' as const } : {}),
    })),
  openPythonStudioWithDraft: (draft) =>
    set((prev) => ({
      isAiAssistantOpen: false,
      isPythonStudioOpen: true,
      workspaceLayout: { ...prev.workspaceLayout, watchlistCollapsed: true },
      ...(prev.activeWorkspace !== 'chart' ? { activeWorkspace: 'chart' as const } : {}),
      pythonStudioInitialMode: draft.mode,
      pythonStudioDraft: { ...draft, nonce: Date.now() },
    })),
  setCustomScriptPanelWidth: (width) =>
    set({
      customScriptPanelWidth: Math.max(340, Math.min(860, Math.round(Number(width) || 500))),
    }),
  upsertCustomScript: (script) => {
    const cleanName = script.name.trim() || 'Untitled script';
    const cleanMode: 'indicator' | 'backtest' = script.mode === 'backtest' ? 'backtest' : 'indicator';
    const existingList = useAppStore.getState().customScripts;
    const rawId =
      script.id && !script.id.startsWith('draft_') && !script.id.startsWith('tpl_')
        ? script.id
        : undefined;
    const rawIdDifferentMode =
      rawId ? existingList.some((s) => s.id === rawId && s.mode !== cleanMode) : false;
    const matched = existingList.find(
      (s) =>
        (rawId && s.id === rawId && s.mode === cleanMode) ||
        (s.mode === cleanMode && s.name.trim().toLowerCase() === cleanName.toLowerCase()),
    );
    const saved: PythonScriptDefinition = {
      id:
        matched?.id ??
        (rawId && !rawIdDifferentMode ? rawId : undefined) ??
        `cs_${cleanMode === 'backtest' ? 'strat' : 'ind'}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: cleanName,
      mode: cleanMode,
      overlay: script.overlay !== false,
      builtin: false,
      description: script.description,
      code: script.code,
      updatedAt: new Date().toISOString(),
    };
    const nextList = [saved, ...existingList.filter((s) => s.id !== saved.id)].slice(0, 120);
    persistStoredCustomScripts(nextList);
    set({ customScripts: nextList });
    return saved;
  },
  removeCustomScript: (id) =>
    set((prev) => {
      const nextList = prev.customScripts.filter((s) => s.id !== id);
      persistStoredCustomScripts(nextList);
      return {
        customScripts: nextList,
        activePythonOverlays: prev.activePythonOverlays.filter((o) => o.scriptId !== id),
      };
    }),
  setAiAssistantOpen: (isAiAssistantOpen) =>
    set((prev) => ({
      isAiAssistantOpen,
      ...(isAiAssistantOpen
        ? {
            isPythonStudioOpen: false,
            workspaceLayout: { ...prev.workspaceLayout, watchlistCollapsed: true },
          }
        : {}),
      ...(isAiAssistantOpen && prev.activeWorkspace !== 'chart' ? { activeWorkspace: 'chart' as const } : {}),
    })),
  setAiAssistantPanelWidth: (width) =>
    set({
      aiAssistantPanelWidth: Math.max(340, Math.min(780, Math.round(Number(width) || 440))),
    }),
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
  openHeaderSearch: (targetWatchlistId = null, initialQuery = '') =>
    set({
      isHeaderSearchOpen: true,
      headerSearchTargetWatchlistId: targetWatchlistId,
      headerSearchInitialQuery: initialQuery,
    }),
  closeHeaderSearch: () =>
    set({
      isHeaderSearchOpen: false,
      headerSearchTargetWatchlistId: null,
      headerSearchInitialQuery: '',
    }),
  setStreamStatus: (streamState, streamChannel = null, streamError = null) =>
    set((prev) => ({
      streamState,
      streamChannel: streamChannel !== undefined ? streamChannel : prev.streamChannel,
      streamError,
    })),
  recordLiveCandleUpdate: (candle) => {
    let matchedActiveKey: string | null = null;
    set((prev) => {
      const rawKey = typeof candle.instrumentId === 'string' ? candle.instrumentId.trim() : '';
      const key = rawKey || prev.selectedInstrumentId || prev.selectedSymbol;
      const snap = key ? buildTickerSnapshot(key, candle) : null;
      const snapshotUpdates: Array<[string, InstrumentTickerSnapshot]> = [];
      if (snap && !areTickerSnapshotsEqual(prev.tickerSnapshots[key], snap)) {
        snapshotUpdates.push([key, snap]);
      }
      const activeInstId = prev.selectedInstrumentId;
      if (
        activeInstId &&
        activeInstId !== key &&
        isCandleMatchingChart(candle, activeInstId, prev.selectedSymbol, activeInstId)
      ) {
        matchedActiveKey = activeInstId;
        const activeSnap = buildTickerSnapshot(activeInstId, candle);
        if (activeSnap && !areTickerSnapshotsEqual(prev.tickerSnapshots[activeInstId], activeSnap)) {
          snapshotUpdates.push([activeInstId, activeSnap]);
        }
      }
      const isForActiveChart =
        Boolean(matchedActiveKey) ||
        (activeInstId ? key.toUpperCase() === activeInstId.toUpperCase() : false) ||
        isCandleMatchingChart(candle, activeInstId || prev.selectedSymbol, prev.selectedSymbol, activeInstId);
      const shouldAutoHealStream =
        isForActiveChart &&
        (prev.streamState === 'RECONNECTING' ||
          prev.streamState === 'DISCONNECTED' ||
          prev.streamState === 'ERROR');
      const prevCandle = prev.latestLiveCandle;
      const sameCandle =
        prevCandle !== null &&
        prevCandle.instrumentId === candle.instrumentId &&
        prevCandle.symbol === candle.symbol &&
        prevCandle.timeframe === candle.timeframe &&
        prevCandle.openTimeMs === candle.openTimeMs &&
        prevCandle.open === candle.open &&
        prevCandle.high === candle.high &&
        prevCandle.low === candle.low &&
        prevCandle.close === candle.close &&
        prevCandle.volume === candle.volume &&
        prevCandle.isComplete === candle.isComplete;
      if (sameCandle && snapshotUpdates.length === 0 && !shouldAutoHealStream) {
        return prev;
      }
      const nextSnapshots =
        snapshotUpdates.length > 0
          ? mergeBoundedTickerSnapshots(prev.tickerSnapshots, snapshotUpdates, collectProtectedTickerKeys(prev))
          : prev.tickerSnapshots;
      return {
        ...(sameCandle ? {} : { latestLiveCandle: candle, liveUpdatesCount: prev.liveUpdatesCount + 1 }),
        ...(snapshotUpdates.length > 0 ? { tickerSnapshots: nextSnapshots } : {}),
        ...(shouldAutoHealStream
          ? {
              streamState: 'CONNECTED' as const,
              streamError: null,
            }
          : {}),
      };
    });
    // Immediately evaluate price, trendline & indicator alerts for this candle
    const targetKey = matchedActiveKey || candle.instrumentId || candle.symbol;
    if (targetKey && candle.close > 0) {
      const storeState = useAppStore.getState();
      const candleSec = Number.isFinite(candle.openTimeMs) ? Math.floor(candle.openTimeMs / 1000) : undefined;
      storeState.evaluatePriceAlerts(targetKey, candle.close, candleSec);
      if (storeState.candles.length >= 3) {
        storeState.evaluateIndicatorAlerts(targetKey, storeState.candles);
      }
      if (hasPaperEvaluationTargetsForTick(storeState, targetKey)) {
        storeState.evaluatePaperOrdersAndPositions(candle, candle.openTimeMs, targetKey);
      }
    }
  },
  setTickerSnapshot: (key, snapshot) => {
    if (!key || !snapshot) return;
    const prevState = useAppStore.getState();
    const prevSnap = prevState.tickerSnapshots[key];
    const unchanged = areTickerSnapshotsEqual(prevSnap, snapshot);
    if (!unchanged) {
      set((prev) => {
        const snapshotUpdates: Array<[string, InstrumentTickerSnapshot]> = [[key, snapshot]];
        const activeInstId = prev.selectedInstrumentId;
        if (
          activeInstId &&
          activeInstId !== key &&
          isCandleMatchingChart(
            {
              instrumentId: key,
              symbol: key,
              timeframe: prev.activeTimeframe,
              openTimeMs: snapshot.updatedAtMs || Date.now(),
              open: snapshot.lastPrice,
              high: snapshot.lastPrice,
              low: snapshot.lastPrice,
              close: snapshot.lastPrice,
              volume: snapshot.volume,
              isComplete: !snapshot.isPartial,
              source: 'TICKER_SNAPSHOT',
              ingestedAt: new Date(snapshot.updatedAtMs || Date.now()).toISOString(),
            },
            activeInstId,
            prev.selectedSymbol,
            activeInstId,
          )
        ) {
          snapshotUpdates.push([
            activeInstId,
            {
              ...snapshot,
              instrumentId: activeInstId,
            },
          ]);
        }
        return {
          tickerSnapshots: mergeBoundedTickerSnapshots(
            prev.tickerSnapshots,
            snapshotUpdates,
            collectProtectedTickerKeys(prev),
          ),
        };
      });
    }
    // Also evaluate price alerts and paper orders/positions for watchlist ticker updates
    if (typeof snapshot.lastPrice === 'number' && snapshot.lastPrice > 0) {
      const storeState = useAppStore.getState();
      storeState.evaluatePriceAlerts(key, snapshot.lastPrice);
      if (hasPaperEvaluationTargetsForTick(storeState, key)) {
        storeState.evaluatePaperOrdersAndPositions(snapshot.lastPrice, snapshot.updatedAtMs || Date.now(), key);
      }
    }
  },
  setBatchTickerSnapshots: (batch, options) => {
    const entries = Object.entries(batch);
    if (entries.length === 0) return;
    const stateBefore = useAppStore.getState();
    const prevSnaps = stateBefore.tickerSnapshots;
    const activeIdBefore = stateBefore.selectedInstrumentId;
    let changed = Boolean(activeIdBefore && !prevSnaps[activeIdBefore]);
    if (!changed) {
      for (let i = 0; i < entries.length; i++) {
        const [key, nextSnap] = entries[i];
        const oldSnap = prevSnaps[key];
        if (!areTickerSnapshotsEqual(oldSnap, nextSnap)) {
          changed = true;
          break;
        }
      }
    }
    if (changed) {
      set((prev) => {
        const snapshotUpdates: Array<[string, InstrumentTickerSnapshot]> = [];
        for (let i = 0; i < entries.length; i++) {
          const [k, s] = entries[i];
          if (!areTickerSnapshotsEqual(prev.tickerSnapshots[k], s)) {
            snapshotUpdates.push([k, s]);
          }
        }
        const activeInstId = prev.selectedInstrumentId;
        if (activeInstId && !batch[activeInstId]) {
          for (let i = 0; i < entries.length; i++) {
            const [key, snapshot] = entries[i];
            if (
              key !== activeInstId &&
              isCandleMatchingChart(
                {
                  instrumentId: key,
                  symbol: key,
                  timeframe: prev.activeTimeframe,
                  openTimeMs: snapshot.updatedAtMs || Date.now(),
                  open: snapshot.lastPrice,
                  high: snapshot.lastPrice,
                  low: snapshot.lastPrice,
                  close: snapshot.lastPrice,
                  volume: snapshot.volume,
                  isComplete: !snapshot.isPartial,
                  source: 'TICKER_SNAPSHOT',
                  ingestedAt: new Date(snapshot.updatedAtMs || Date.now()).toISOString(),
                },
                activeInstId,
                prev.selectedSymbol,
                activeInstId,
              )
            ) {
              const mirrored: InstrumentTickerSnapshot = {
                ...snapshot,
                instrumentId: activeInstId,
              };
              if (!areTickerSnapshotsEqual(prev.tickerSnapshots[activeInstId], mirrored)) {
                snapshotUpdates.push([activeInstId, mirrored]);
              }
              break;
            }
          }
        }
        if (snapshotUpdates.length === 0) return prev;
        return {
          tickerSnapshots: mergeBoundedTickerSnapshots(
            prev.tickerSnapshots,
            snapshotUpdates,
            collectProtectedTickerKeys(prev),
          ),
        };
      });
    }
    if (options?.skipAlertEvaluation) return;
    const state = useAppStore.getState();
    const activeAlerts = state.alerts.filter((a) => a.status === 'ACTIVE');
    if (activeAlerts.length > 0) {
      for (let i = 0; i < entries.length; i++) {
        const [key, snap] = entries[i];
        if (snap.lastPrice <= 0) continue;
        const normKey = key.trim().toUpperCase();
        if (
          activeAlerts.some(
            (a) =>
              a.instrumentId.toUpperCase() === normKey ||
              a.symbol.toUpperCase() === normKey ||
              (!normKey.startsWith('OPTION:') && normKey.endsWith(`:${a.symbol.toUpperCase()}`)),
          )
        ) {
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
          instrumentId: first ? first.instrumentId : 'BINANCE:SPOT:ETHUSDT',
          symbol: first ? first.symbol : 'ETHUSDT',
          timeframe: first?.timeframe === '1h' ? '15m' : '1h',
          chartType: first ? first.chartType : 'candlestick',
        };
        nextTabs.push(newTab);
      } else if (layout === '4x' && nextTabs.length < 4) {
        const defaultConfigs: Array<{ symbol: string; id: string; tf: Timeframe }> = [
          { symbol: 'BTCUSDT', id: 'BINANCE:SPOT:BTCUSDT', tf: '15m' },
          { symbol: 'ETHUSDT', id: 'BINANCE:SPOT:ETHUSDT', tf: '1h' },
          { symbol: 'SOLUSDT', id: 'BINANCE:SPOT:SOLUSDT', tf: '4h' },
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

      if (layout !== '1x' && (prev.multiChartSync.symbol || prev.multiChartSync.timeframe)) {
        const slotCount = layout === '4x' ? 4 : 2;
        nextTabs = nextTabs.map((t, idx) => {
          if (idx >= slotCount || t.tabType === 'option-chain' || t.tabType === 'scanner') return t;
          const nextSym = prev.multiChartSync.symbol ? prev.selectedSymbol : t.symbol;
          const nextInst = prev.multiChartSync.symbol ? prev.selectedInstrumentId : t.instrumentId;
          const nextTf = prev.multiChartSync.timeframe ? prev.activeTimeframe : t.timeframe;
          return {
            ...t,
            instrumentId: nextInst,
            symbol: nextSym,
            timeframe: nextTf,
            title: `${nextSym} · ${nextTf}`,
          };
        });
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
      const resolvedMultiLayout: MultiChartLayoutMode =
        profile.multiChartLayout ?? workspaceLayout.multiChartLayout ?? '1x';
      const syncedWorkspaceLayout: WorkspaceLayoutSettings = {
        ...workspaceLayout,
        multiChartLayout: resolvedMultiLayout,
      };
      return {
        appTheme: profile.theme,
        ...(profile.uiStyle ? { uiStyle: profile.uiStyle } : {}),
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
        drawModeLocked: Boolean(profile.drawModeLocked),
        showFavoriteBar: profile.showFavoriteBar !== false,
        isCandleVisible: profile.isCandleVisible !== false,
        isZenMode: Boolean(profile.isZenMode),
        drawings: sanitizeUserDrawings(drawingsRaw),
        drawingToolDefaults: sanitizeDrawingToolDefaults(drawingDefaultsRaw),
        drawingTemplates: sanitizeDrawingTemplates(drawingTemplatesRaw),
        selectedDrawingId: null,
        editingDrawingId: null,
        indicators: profile.indicators,
        chartSettings,
        footprintSettings: sanitizeFootprintSettings(profile.footprintSettings, DEFAULT_FOOTPRINT_SETTINGS),
        isMarketProfileActive: Boolean(profile.isMarketProfileActive),
        marketProfileSettings: profile.marketProfileSettings ?? { ...DEFAULT_MARKET_PROFILE_SETTINGS },
        volumeProfileSettings: normalizeVolumeProfilePocColor(profile.volumeProfileSettings, DEFAULT_VOLUME_PROFILE_SETTINGS),
        frvpSettings: normalizeVolumeProfilePocColor(profile.frvpSettings, DEFAULT_FRVP_SETTINGS),
        svpSettings: normalizeVolumeProfilePocColor(profile.svpSettings, DEFAULT_SVP_SETTINGS),
        avpSettings: normalizeVolumeProfilePocColor(profile.avpSettings, DEFAULT_AVP_SETTINGS),
        adpSettings: profile.adpSettings ? { ...DEFAULT_ADP_SETTINGS, ...profile.adpSettings } : { ...DEFAULT_ADP_SETTINGS },
        frdpSettings: profile.frdpSettings ? { ...DEFAULT_FRDP_SETTINGS, ...profile.frdpSettings } : { ...DEFAULT_FRDP_SETTINGS },
        vdpSettings: profile.vdpSettings ? { ...DEFAULT_VDP_SETTINGS, ...profile.vdpSettings } : { ...DEFAULT_VDP_SETTINGS },
        isFRVPSettingsModalOpen: false,
        frvpSettingsModalTarget: 'frvp',
        chartVisibleLogicalRange: profile.chartVisibleLogicalRange ?? null,
        savedLogicalRanges: capLogicalRangesRecord({
          ...profile.savedLogicalRanges,
          ...(((ws?.chart_logical_range?.value as { savedLogicalRanges?: Record<string, { from: number; to: number }> } | undefined)?.savedLogicalRanges) ?? {}),
        }),
        chartTemplates: sanitizeChartTemplates(templatesRaw),
        workspaceLayout: syncedWorkspaceLayout,
        multiChartLayout: resolvedMultiLayout,
        isPaperBuySellWidgetOpen,
        isHistoricalTradeLevelsVisible,
        isPaperBottomPanelOpen: Boolean(profile.isPaperBottomPanelOpen),
        bottomTradingMode: profile.bottomTradingMode ?? 'paper',
        paperBottomPanelHeight: profile.paperBottomPanelHeight ?? 250,
        paperDefaultQty: profile.paperDefaultQty ?? 0.1,
        optionChainUnderlying: profile.optionChainUnderlying || 'BTC',
        optionChainExpiry: profile.optionChainExpiry || '',
        optionChainProvider: normalizeStoredOptionProvider(profile.optionChainProvider),
        oneClickRequireConfirmation: Boolean(profile.oneClickRequireConfirmation),
        ...(profile.v2TimezoneSelection
          ? { v2TimezoneSelection: profile.v2TimezoneSelection as TimezoneDisplaySelection }
          : {}),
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
      const hasSavedProfile = Boolean(
        ws.workspace_profile?.value &&
          typeof ws.workspace_profile.value === 'object' &&
          Object.keys(ws.workspace_profile.value).length > 0,
      );
      const profile = sanitizeUserWorkspacePreferences(ws.workspace_profile?.value ?? null);
      const prevActiveTab =
        prev.chartTabs.find((t) => t.id === prev.activeTabId) ?? prev.chartTabs[0];
      const effectiveChartType: ChartType = hasSavedProfile
        ? profile.activeChartType
        : prevActiveTab?.chartType ?? prev.activeChartType;
      const effectiveTimeframe: Timeframe = hasSavedProfile
        ? profile.activeTimeframe
        : (prevActiveTab?.timeframe as Timeframe) ?? prev.activeTimeframe;
      const effectiveInstrumentId = hasSavedProfile
        ? profile.selectedInstrumentId
        : prevActiveTab?.instrumentId || prev.selectedInstrumentId;
      const effectiveSymbol = hasSavedProfile
        ? profile.selectedSymbol
        : prevActiveTab?.symbol || prev.selectedSymbol;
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
        prev.instruments.find((i) => i.id === effectiveInstrumentId) ||
        prev.instruments.find((i) => i.symbol === effectiveSymbol);
      const resolvedMultiLayout: MultiChartLayoutMode = hasSavedProfile
        ? profile.multiChartLayout ?? workspaceLayout.multiChartLayout ?? '1x'
        : prev.multiChartLayout ?? workspaceLayout.multiChartLayout ?? '1x';
      const syncedWorkspaceLayout: WorkspaceLayoutSettings = {
        ...workspaceLayout,
        multiChartLayout: resolvedMultiLayout,
      };

      return {
        authState: 'AUTHENTICATED',
        currentUser: session.user ?? null,
        authRememberMe: Boolean(session.rememberMe),
        authSessionExpiresAt: session.expiresAt ?? null,
        legacyImportAvailable: Boolean(session.legacyImportAvailable),
        cloudSyncActive: Boolean(session.cloudSyncActive),
        appTheme: hasSavedProfile ? profile.theme : prev.appTheme,
        ...(profile.uiStyle ? { uiStyle: profile.uiStyle } : {}),
        watchlists: profile.watchlists,
        activeWatchlistId: profile.activeWatchlistId,
        watchlistViewPrefs: sanitizeWatchlistViewPrefs(profile.watchlistViewPrefs, DEFAULT_WATCHLIST_VIEW_PREFS),
        selectedExchange: profile.selectedExchange,
        categoryFilter: profile.categoryFilter,
        selectedInstrumentId: matchingInst?.id ?? effectiveInstrumentId,
        selectedSymbol: matchingInst?.symbol ?? effectiveSymbol,
        rightDockTab: hasSavedProfile ? profile.rightDockTab : prev.rightDockTab,
        activeChartType: effectiveChartType,
        favoriteChartTypes: profile.favoriteChartTypes,
        activeTimeframe: effectiveTimeframe,
        favoriteTimeframes: profile.favoriteTimeframes,
        customTimeframes: profile.customTimeframes,
        favoriteDrawingTools: profile.favoriteDrawingTools,
        activeDrawingTool: profile.activeDrawingTool,
        magnetEnabled: Boolean(profile.magnetEnabled),
        drawingsLocked: Boolean(profile.drawingsLocked),
        drawingsHidden: Boolean(profile.drawingsHidden),
        drawModeLocked: Boolean(profile.drawModeLocked),
        showFavoriteBar: profile.showFavoriteBar !== false,
        isCandleVisible: profile.isCandleVisible !== false,
        isZenMode: Boolean(profile.isZenMode),
        drawings:
          prev.authState === 'AUTHENTICATED' &&
          prev.currentUser?.id &&
          session.user?.id &&
          prev.currentUser.id === session.user.id &&
          prev.drawings.length > 0
            ? mergeSameUserHydratedDrawings(prev.drawings, sanitizeUserDrawings(drawingsRaw))
            : sanitizeUserDrawings(drawingsRaw),
        drawingToolDefaults: sanitizeDrawingToolDefaults(drawingDefaultsRaw),
        drawingTemplates: sanitizeDrawingTemplates(drawingTemplatesRaw),
        selectedDrawingId: null,
        editingDrawingId: null,
        indicators: profile.indicators,
        chartSettings,
        footprintSettings: sanitizeFootprintSettings(profile.footprintSettings, DEFAULT_FOOTPRINT_SETTINGS),
        isMarketProfileActive: Boolean(profile.isMarketProfileActive),
        marketProfileSettings: profile.marketProfileSettings ?? { ...DEFAULT_MARKET_PROFILE_SETTINGS },
        volumeProfileSettings: normalizeVolumeProfilePocColor(profile.volumeProfileSettings, DEFAULT_VOLUME_PROFILE_SETTINGS),
        frvpSettings: normalizeVolumeProfilePocColor(profile.frvpSettings, DEFAULT_FRVP_SETTINGS),
        svpSettings: normalizeVolumeProfilePocColor(profile.svpSettings, DEFAULT_SVP_SETTINGS),
        avpSettings: normalizeVolumeProfilePocColor(profile.avpSettings, DEFAULT_AVP_SETTINGS),
        adpSettings: profile.adpSettings ? { ...DEFAULT_ADP_SETTINGS, ...profile.adpSettings } : { ...DEFAULT_ADP_SETTINGS },
        frdpSettings: profile.frdpSettings ? { ...DEFAULT_FRDP_SETTINGS, ...profile.frdpSettings } : { ...DEFAULT_FRDP_SETTINGS },
        vdpSettings: profile.vdpSettings ? { ...DEFAULT_VDP_SETTINGS, ...profile.vdpSettings } : { ...DEFAULT_VDP_SETTINGS },
        isFRVPSettingsModalOpen: false,
        frvpSettingsModalTarget: 'frvp',
        chartVisibleLogicalRange: profile.chartVisibleLogicalRange ?? null,
        savedLogicalRanges: capLogicalRangesRecord({
          ...profile.savedLogicalRanges,
          ...(((ws?.chart_logical_range?.value as { savedLogicalRanges?: Record<string, { from: number; to: number }> } | undefined)?.savedLogicalRanges) ?? {}),
        }),
        chartTemplates: sanitizeChartTemplates(templatesRaw),
        workspaceLayout: syncedWorkspaceLayout,
        multiChartLayout: resolvedMultiLayout,
        isPaperBuySellWidgetOpen,
        isHistoricalTradeLevelsVisible,
        isPaperBottomPanelOpen: Boolean(profile.isPaperBottomPanelOpen),
        bottomTradingMode: profile.bottomTradingMode ?? 'paper',
        paperBottomPanelHeight: profile.paperBottomPanelHeight ?? 250,
        paperDefaultQty: profile.paperDefaultQty ?? 0.1,
        optionChainUnderlying: profile.optionChainUnderlying || 'BTC',
        optionChainExpiry: profile.optionChainExpiry || '',
        optionChainProvider: normalizeStoredOptionProvider(profile.optionChainProvider),
        oneClickRequireConfirmation: Boolean(profile.oneClickRequireConfirmation),
        ...(profile.v2TimezoneSelection
          ? { v2TimezoneSelection: profile.v2TimezoneSelection as TimezoneDisplaySelection }
          : {}),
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
    UI_LIVE_ORDER_IN_FLIGHT.clear();
    UI_LIVE_ORDER_RECENT.clear();
    UI_LIVE_CLOSE_IN_FLIGHT.clear();
    sharedCloudSyncClient.logout();
    clearUserScopedBoolPref(PAPER_BUYSELL_WIDGET_STORAGE_KEY);
    clearUserScopedBoolPref(PAPER_HISTORICAL_LEVELS_STORAGE_KEY);
    clearUserScopedBoolPref(TRADING_SHOW_BUYSELL_STORAGE_KEY);
    clearUiSessionSnapshot();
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
      magnetMode: 'off',
      drawingsLocked: false,
      drawingsHidden: false,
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
      chartSettings: { ...DEFAULT_CHART_SETTINGS },
      footprintSettings: { ...DEFAULT_FOOTPRINT_SETTINGS },
      volumeProfileSettings: { ...DEFAULT_VOLUME_PROFILE_SETTINGS },
  frvpSettings: { ...DEFAULT_FRVP_SETTINGS },
  svpSettings: { ...DEFAULT_SVP_SETTINGS },
  avpSettings: { ...DEFAULT_AVP_SETTINGS },
  adpSettings: { ...DEFAULT_ADP_SETTINGS },
  frdpSettings: { ...DEFAULT_FRDP_SETTINGS },
  vdpSettings: { ...DEFAULT_VDP_SETTINGS },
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
      isAboutModalOpen: false,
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
  setRightDockTab: (rightDockTab) =>
    set({
      rightDockTab: VALID_RIGHT_DOCK_TABS.has(rightDockTab) ? rightDockTab : 'watchlist',
    }),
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
        watchlists: [...prev.watchlists, { id, name: clean, symbols: [...initialSymbols], updatedAtMs: Date.now() }],
        activeWatchlistId: id,
      };
    }),
  renameUserWatchlist: (watchlistId, name) =>
    set((prev) => {
      const clean = name.trim().slice(0, 40);
      if (!clean) return prev;
      return {
        watchlists: prev.watchlists.map((wl) =>
          wl.id === watchlistId ? { ...wl, name: clean, updatedAtMs: Date.now() } : wl,
        ),
      };
    }),
  deleteUserWatchlist: (watchlistId) =>
    set((prev) => {
      if (prev.watchlists.length <= 1) return prev;
      const existed = prev.watchlists.some((wl) => wl.id === watchlistId);
      const remaining = prev.watchlists.filter((wl) => wl.id !== watchlistId);
      if (existed && sharedCloudSyncClient.hasActiveSession()) {
        sharedCloudSyncClient.recordLocalDeletion('watchlist', watchlistId, Date.now());
      }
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
          updatedAtMs: Date.now(),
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
          updatedAtMs: Date.now(),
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
          updatedAtMs: Date.now(),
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
  toggleMagnet: () =>
    set((prev) => {
      const nextEnabled = !prev.magnetEnabled;
      return {
        magnetEnabled: nextEnabled,
        magnetMode: nextEnabled ? (prev.magnetMode === 'strong' ? 'strong' : 'weak') : 'off',
      };
    }),
  setMagnetMode: (mode) =>
    set({
      magnetMode: mode,
      magnetEnabled: mode !== 'off',
    }),
  toggleDrawingsLocked: () => set((prev) => ({ drawingsLocked: !prev.drawingsLocked })),
  toggleDrawingsHidden: () => set((prev) => ({ drawingsHidden: !prev.drawingsHidden })),

  addChartTab: (partialTab) => {
    set((prev) => {
      const activeTab = prev.chartTabs.find((t) => t.id === prev.activeTabId);
      const symbol = partialTab?.symbol ?? activeTab?.symbol ?? prev.selectedSymbol ?? 'BTCUSDT';
      const instrumentId =
        partialTab?.instrumentId ?? activeTab?.instrumentId ?? prev.selectedInstrumentId ?? `BINANCE:SPOT:${symbol}`;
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
          dataProvider: isIndianOpt ? 'FYERS' : 'COINDCX',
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
      const targetProvider = normalizeStoredOptionProvider(provider || prev.optionChainProvider);
      const tabTitle = `Option Chain · ${targetUnderlying}`;

      // Check if an option chain tab already exists for this underlying
      const existingTab = prev.chartTabs.find(
        (t) =>
          t.tabType === 'option-chain' &&
          (t.optionChainUnderlying?.toUpperCase() === targetUnderlying.toUpperCase() ||
            t.symbol?.toUpperCase() === targetUnderlying.toUpperCase()),
      );

      if (existingTab) {
        const updatedExistingTabs = prev.chartTabs.map((t) =>
          t.id === existingTab.id ? { ...t, optionChainProvider: targetProvider } : t,
        );
        persistChartTabs(updatedExistingTabs, existingTab.id);
        return {
          chartTabs: updatedExistingTabs,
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
    let didRemoveTab = false;
    set((prev) => {
      if (prev.chartTabs.length <= 1) {
        return prev; // keep at least one tab open
      }
      const closeIndex = prev.chartTabs.findIndex((t) => t.id === tabId);
      if (closeIndex === -1) return prev;
      didRemoveTab = true;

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
            optionChainProvider: normalizeStoredOptionProvider(nextActiveTab.optionChainProvider || prev.optionChainProvider),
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
    if (didRemoveTab && typeof window !== 'undefined' && window.insiderview?.stream?.releaseOwner) {
      void backendClient.releaseOwnerLeases({ ownerId: `chart-primary:${tabId}` }).catch(() => {});
      void backendClient.releaseOwnerLeases({ ownerId: `chart-slot:${tabId}` }).catch(() => {});
    }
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
          optionChainProvider: normalizeStoredOptionProvider(targetTab.optionChainProvider || prev.optionChainProvider),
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
          dataProvider: isIndianOpt ? 'FYERS' : 'COINDCX',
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

      const targetInst =
        updatedInstruments.find((i) => i.id === targetTab.instrumentId) ??
        updatedInstruments.find((i) => i.symbol === targetTab.symbol) ??
        { id: targetTab.instrumentId };
      const exchangeTzSync =
        prev.chartSettings.timezone === 'EXCHANGE'
          ? {
              v2TimezoneSelection: toV2TimezoneSelection(
                'EXCHANGE',
                new Date(),
                resolveExchangeIanaTimezone(targetInst),
              ),
            }
          : {};

      if (
        prev.selectedInstrumentId !== targetTab.instrumentId &&
        prev.windowLinkGroup !== 'NONE'
      ) {
        multiWindowLinkBus.publishSymbolChange({
          linkGroup: prev.windowLinkGroup,
          instrumentId: targetTab.instrumentId,
          symbol: targetTab.symbol,
          timeframe: targetTab.timeframe,
        });
      }

      const restoredScaleSettings =
        targetTab.priceScaleMode || typeof targetTab.autoScale === 'boolean'
          ? {
              chartSettings: sanitizeChartSettings(
                {
                  ...(targetTab.priceScaleMode ? { priceScaleMode: targetTab.priceScaleMode } : {}),
                  ...(typeof targetTab.autoScale === 'boolean'
                    ? { autoScale: targetTab.autoScale }
                    : {}),
                },
                prev.chartSettings,
              ),
            }
          : {};

      return {
        instruments: updatedInstruments,
        activeTabId: tabId,
        activeWorkspace: 'chart',
        selectedInstrumentId: targetTab.instrumentId,
        selectedSymbol: targetTab.symbol,
        selectedExchange: targetExchange !== 'ALL' ? targetExchange : prev.selectedExchange,
        ...exchangeTzSync,
        ...restoredScaleSettings,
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
        target?.instrumentId ?? activeTab?.instrumentId ?? prev.selectedInstrumentId ?? `BINANCE:SPOT:${symbol}`;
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
          sourceKind: target?.sourceKind,
          trendlineAnchor: target?.trendlineAnchor,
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
      const updated = capPriceAlerts([newAlert, ...prev.alerts]);
      pruneAlertEvalBaselines(updated);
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
    if (
      'lastEvaluatedPrice' in updates ||
      'lastEvaluatedBarMs' in updates ||
      'lastEvaluatedIndicatorValue' in updates ||
      'targetPrice' in updates ||
      'condition' in updates ||
      updates.status === 'ACTIVE'
    ) {
      alertEvalBaselineMap.delete(id);
    }
    set((prev) => {
      const updated = capPriceAlerts(prev.alerts.map((a) => (a.id === id ? { ...a, ...updates } : a)));
      persistPriceAlerts(updated);
      return { alerts: updated };
    });
  },

  deletePriceAlert: (id) => {
    // Stop continuous alarm if this alert triggered it
    alertAudioManager.stopAlarm();
    alertEvalBaselineMap.delete(id);
    set((prev) => {
      const existed = prev.alerts.some((a) => a.id === id);
      const updated = prev.alerts.filter((a) => a.id !== id);
      if (existed && sharedCloudSyncClient.hasActiveSession()) {
        sharedCloudSyncClient.recordLocalDeletion('alert', id, Date.now());
      }
      persistPriceAlerts(updated);
      return {
        alerts: updated,
        activeTriggeredAlertToast:
          prev.activeTriggeredAlertToast?.id === id ? null : prev.activeTriggeredAlertToast,
      };
    });
  },

  togglePriceAlertStatus: (id) => {
    alertEvalBaselineMap.delete(id);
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

  evaluatePriceAlerts: (instrumentId, currentPrice, currentTimeSec) => {
    if (!Number.isFinite(currentPrice) || currentPrice <= 0) return;
    // Never fire live alerts or Telegram notifications during historical Bar Replay
    if (useAppStore.getState().isReplayActive) return;

    const matchesPriceAlert = (alert: PriceAlertItem) => {
      if (alert.status !== 'ACTIVE' || alert.sourceKind?.startsWith('indicator_')) {
        return false;
      }
      return doesAlertMatchInstrument(alert, instrumentId);
    };

    // Fast read-only bailout when zero active price alerts match this instrument
    const preAlerts = useAppStore.getState().alerts;
    let hasMatchingAlert = false;
    for (let i = 0; i < preAlerts.length; i += 1) {
      if (matchesPriceAlert(preAlerts[i])) {
        hasMatchingAlert = true;
        break;
      }
    }
    if (!hasMatchingAlert) return;

    const nowMs = Date.now();
    const evalSec =
      typeof currentTimeSec === 'number' && Number.isFinite(currentTimeSec)
        ? currentTimeSec
        : Math.floor(nowMs / 1000);
    const triggeredDispatches: Array<{ alert: PriceAlertItem; detail?: string }> = [];

    set((prev) => {
      if (prev.isReplayActive) return prev;
      let nextAlerts: PriceAlertItem[] | null = null;
      let toastToTrigger: PriceAlertItem | null = null;

      for (let i = 0; i < prev.alerts.length; i += 1) {
        const alert = prev.alerts[i];
        if (!matchesPriceAlert(alert)) {
          continue;
        }

        const baseline = alertEvalBaselineMap.get(alert.id);
        const prevPrice = baseline?.lastEvaluatedPrice ?? alert.lastEvaluatedPrice ?? currentPrice;
        const target =
          alert.sourceKind === 'drawing_trendline' && alert.trendlineAnchor
            ? interpolateTrendlinePriceAtTime(alert.trendlineAnchor, evalSec) ?? alert.targetPrice
            : alert.targetPrice;

        const isTriggered = checkConditionTriggered(alert.condition, prevPrice, currentPrice, target);
        const lastFiredMs = baseline?.lastTriggeredAtMs ?? alert.triggeredAtMs ?? 0;
        const inRepeatCooldown =
          alert.triggerMode === 'every_time' &&
          lastFiredMs > 0 &&
          nowMs - lastFiredMs < REPEAT_PRICE_ALERT_COOLDOWN_MS;

        if (isTriggered && !inRepeatCooldown) {
          alertEvalBaselineMap.set(alert.id, {
            ...baseline,
            lastEvaluatedPrice: currentPrice,
            lastTriggeredAtMs: nowMs,
          });
          const nextStatus = alert.triggerMode === 'once' ? 'TRIGGERED' : 'ACTIVE';
          const triggeredAlert: PriceAlertItem = {
            ...alert,
            targetPrice: target,
            status: nextStatus,
            triggeredAtMs: nowMs,
            updatedAtMs: nowMs,
            lastEvaluatedPrice: currentPrice,
          };
          if (!nextAlerts) {
            nextAlerts = prev.alerts.slice();
          }
          nextAlerts[i] = triggeredAlert;
          if (!toastToTrigger) {
            toastToTrigger = triggeredAlert;
          }
          triggeredDispatches.push({
            alert: triggeredAlert,
            detail:
              alert.sourceKind === 'drawing_trendline'
                ? `Trendline @ ${target.toFixed(2)}`
                : undefined,
          });
          if (alert.playSound) {
            try {
              alertAudioManager.startContinuousAlarm(alert.soundType || 'bell', 60000);
            } catch {}
          }
        } else {
          alertEvalBaselineMap.set(alert.id, { ...baseline, lastEvaluatedPrice: currentPrice });
        }
      }

      if (!nextAlerts) return prev;
      const bounded = capPriceAlerts(nextAlerts);
      persistPriceAlerts(bounded);

      return {
        alerts: bounded,
        activeTriggeredAlertToast: toastToTrigger ?? prev.activeTriggeredAlertToast,
      };
    });

    if (triggeredDispatches.length > 0) {
      const tgConfig = useAppStore.getState().telegramAlertConfig;
      for (const item of triggeredDispatches) {
        void dispatchAlertNotifications(item.alert, currentPrice, tgConfig, item.detail);
      }
    }
  },

  evaluateIndicatorAlerts: (instrumentId, candles) => {
    if (!Array.isArray(candles) || candles.length < 3) return;
    // Never fire live indicator alerts during historical Bar Replay
    if (useAppStore.getState().isReplayActive) return;

    const matchesIndicatorAlert = (alert: PriceAlertItem) => {
      if (alert.status !== 'ACTIVE' || !alert.sourceKind?.startsWith('indicator_')) {
        return false;
      }
      return doesAlertMatchInstrument(alert, instrumentId);
    };

    const preAlerts = useAppStore.getState().alerts;
    let hasMatchingIndicatorAlert = false;
    for (let i = 0; i < preAlerts.length; i += 1) {
      if (matchesIndicatorAlert(preAlerts[i])) {
        hasMatchingIndicatorAlert = true;
        break;
      }
    }
    if (!hasMatchingIndicatorAlert) return;

    const nowMs = Date.now();
    const lastCandle = candles[candles.length - 1];
    const barMs = lastCandle.openTimeMs;
    const currentPrice = lastCandle.close;
    const triggeredDispatches: Array<{ alert: PriceAlertItem; detail?: string }> = [];

    set((prev) => {
      if (prev.isReplayActive) return prev;
      let nextAlerts: PriceAlertItem[] | null = null;
      let toastToTrigger: PriceAlertItem | null = null;

      for (let i = 0; i < prev.alerts.length; i += 1) {
        const alert = prev.alerts[i];
        if (!matchesIndicatorAlert(alert)) continue;

        const baseline = alertEvalBaselineMap.get(alert.id);
        const prevBarMs = baseline?.lastEvaluatedBarMs ?? alert.lastEvaluatedBarMs;
        // Bar-level dedup prevents intra-bar alert spam on `every_time` mode
        if (prevBarMs === barMs && alert.triggeredAtMs && alert.triggeredAtMs >= barMs) {
          continue;
        }

        const baselineVal = baseline?.lastEvaluatedIndicatorValue ?? alert.lastEvaluatedIndicatorValue;
        const alertForEval =
          baselineVal !== alert.lastEvaluatedIndicatorValue
            ? { ...alert, lastEvaluatedIndicatorValue: baselineVal }
            : alert;
        const evaluation = evaluateIndicatorAlertCondition(alertForEval, candles);
        if (evaluation.currentValue === null) continue;

        alertEvalBaselineMap.set(alert.id, {
          lastEvaluatedPrice: currentPrice,
          lastEvaluatedBarMs: barMs,
          lastEvaluatedIndicatorValue: evaluation.currentValue,
          lastTriggeredAtMs: evaluation.triggered ? nowMs : baseline?.lastTriggeredAtMs,
        });

        if (evaluation.triggered) {
          const nextStatus = alert.triggerMode === 'once' ? 'TRIGGERED' : 'ACTIVE';
          const triggeredAlert: PriceAlertItem = {
            ...alert,
            status: nextStatus,
            triggeredAtMs: nowMs,
            updatedAtMs: nowMs,
            lastEvaluatedPrice: currentPrice,
            lastEvaluatedBarMs: barMs,
            lastEvaluatedIndicatorValue: evaluation.currentValue,
            message: alert.message || `${alert.displayName}: ${evaluation.detail}`,
          };
          if (!nextAlerts) {
            nextAlerts = prev.alerts.slice();
          }
          nextAlerts[i] = triggeredAlert;
          if (!toastToTrigger) {
            toastToTrigger = triggeredAlert;
          }
          triggeredDispatches.push({ alert: triggeredAlert, detail: evaluation.detail });
          if (alert.playSound) {
            try {
              alertAudioManager.startContinuousAlarm(alert.soundType || 'bell', 60000);
            } catch {}
          }
        }
      }

      if (!nextAlerts) return prev;
      const bounded = capPriceAlerts(nextAlerts);
      persistPriceAlerts(bounded);

      return {
        alerts: bounded,
        activeTriggeredAlertToast: toastToTrigger ?? prev.activeTriggeredAlertToast,
      };
    });

    if (triggeredDispatches.length > 0) {
      const tgConfig = useAppStore.getState().telegramAlertConfig;
      for (const item of triggeredDispatches) {
        void dispatchAlertNotifications(item.alert, currentPrice, tgConfig, item.detail);
      }
    }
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
        : initialUiSnapshot?.activeWorkspace ?? 'chart',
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
          : normalizeStoredOptionProvider(prev.optionChainProvider);

        const existingOptTab = prev.chartTabs.find(
          (t) =>
            t.tabType === 'option-chain' &&
            (t.optionChainUnderlying?.toUpperCase() === targetUnderlying ||
              t.symbol?.toUpperCase() === targetUnderlying) &&
            (normalizeStoredOptionProvider(t.optionChainProvider) === targetProvider),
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

  pushDrawingsHistory: (scopeInstrumentId) =>
    set((prev) => {
      const scopeKey = scopeInstrumentId?.trim().toUpperCase();
      if (!scopeKey) {
        return {
          drawingsHistory: [...prev.drawingsHistory, prev.drawings].slice(-50),
          drawingsFuture: [],
        };
      }
      const scoped = prev.drawings.filter(
        (d) => d.instrumentId?.trim().toUpperCase() === scopeKey,
      );
      const prevHist = prev.drawingsHistoryBySymbol[scopeKey] ?? [];
      return {
        drawingsHistory: [...prev.drawingsHistory, prev.drawings].slice(-50),
        drawingsFuture: [],
        drawingsHistoryBySymbol: {
          ...prev.drawingsHistoryBySymbol,
          [scopeKey]: [...prevHist, scoped].slice(-50),
        },
        drawingsFutureBySymbol: {
          ...prev.drawingsFutureBySymbol,
          [scopeKey]: [],
        },
      };
    }),
  undoDrawings: (scopeInstrumentId) =>
    set((prev) => {
      const scopeKey = scopeInstrumentId?.trim().toUpperCase();
      if (scopeKey) {
        const scopedHist = prev.drawingsHistoryBySymbol[scopeKey] ?? [];
        if (scopedHist.length > 0) {
          const nextScopedHist = [...scopedHist];
          const prevScopedDrawings = nextScopedHist.pop()!;
          const curScopedDrawings = prev.drawings.filter(
            (d) => d.instrumentId?.trim().toUpperCase() === scopeKey,
          );
          const otherDrawings = prev.drawings.filter(
            (d) => d.instrumentId?.trim().toUpperCase() !== scopeKey,
          );
          const merged = reconcileUndoRedoDrawingsForSync(prev.drawings, [
            ...otherDrawings,
            ...prevScopedDrawings,
          ]);
          const prevScopedFuture = prev.drawingsFutureBySymbol[scopeKey] ?? [];
          const nextScopedFuture = [curScopedDrawings, ...prevScopedFuture].slice(0, 50);
          const selectedStillExists = merged.some((d) => d.id === prev.selectedDrawingId);
          return {
            drawings: merged,
            drawingsHistoryBySymbol: {
              ...prev.drawingsHistoryBySymbol,
              [scopeKey]: nextScopedHist,
            },
            drawingsFutureBySymbol: {
              ...prev.drawingsFutureBySymbol,
              [scopeKey]: nextScopedFuture,
            },
            selectedDrawingId: selectedStillExists ? prev.selectedDrawingId : null,
            editingDrawingId: null,
          };
        }
        return prev;
      }
      if (prev.drawingsHistory.length === 0) return prev;
      const history = [...prev.drawingsHistory];
      const previousDrawings = reconcileUndoRedoDrawingsForSync(prev.drawings, history.pop()!);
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
  redoDrawings: (scopeInstrumentId) =>
    set((prev) => {
      const scopeKey = scopeInstrumentId?.trim().toUpperCase();
      if (scopeKey) {
        const scopedFuture = prev.drawingsFutureBySymbol[scopeKey] ?? [];
        if (scopedFuture.length > 0) {
          const nextScopedFuture = [...scopedFuture];
          const restoredScoped = nextScopedFuture.shift()!;
          const curScopedDrawings = prev.drawings.filter(
            (d) => d.instrumentId?.trim().toUpperCase() === scopeKey,
          );
          const otherDrawings = prev.drawings.filter(
            (d) => d.instrumentId?.trim().toUpperCase() !== scopeKey,
          );
          const merged = reconcileUndoRedoDrawingsForSync(prev.drawings, [
            ...otherDrawings,
            ...restoredScoped,
          ]);
          const prevScopedHist = prev.drawingsHistoryBySymbol[scopeKey] ?? [];
          const nextScopedHist = [...prevScopedHist, curScopedDrawings].slice(-50);
          const selectedStillExists = merged.some((d) => d.id === prev.selectedDrawingId);
          return {
            drawings: merged,
            drawingsHistoryBySymbol: {
              ...prev.drawingsHistoryBySymbol,
              [scopeKey]: nextScopedHist,
            },
            drawingsFutureBySymbol: {
              ...prev.drawingsFutureBySymbol,
              [scopeKey]: nextScopedFuture,
            },
            selectedDrawingId: selectedStillExists ? prev.selectedDrawingId : null,
            editingDrawingId: null,
          };
        }
        return prev;
      }
      if (prev.drawingsFuture.length === 0) return prev;
      const future = [...prev.drawingsFuture];
      const nextDrawings = reconcileUndoRedoDrawingsForSync(prev.drawings, future.shift()!);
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
    set((prev) => {
      const prevTombTs = sharedCloudSyncClient.getTombstoneTimestamp('drawing', drawing.id);
      if (prevTombTs > 0) {
        sharedCloudSyncClient.clearLocalDeletion('drawing', drawing.id);
      }
      const nowMs = Math.max(Date.now(), prevTombTs + 1);
      const stampedDrawing: ChartDrawingObject = {
        ...drawing,
        createdAtMs:
          typeof drawing.createdAtMs === 'number' && Number.isFinite(drawing.createdAtMs)
            ? drawing.createdAtMs
            : nowMs,
        updatedAtMs: Math.max(
          typeof drawing.updatedAtMs === 'number' && Number.isFinite(drawing.updatedAtMs)
            ? drawing.updatedAtMs
            : nowMs,
          prevTombTs + 1,
        ),
      };
      const scopeKey = stampedDrawing.instrumentId?.trim().toUpperCase();
      const scopedPrev = scopeKey
        ? prev.drawings.filter((d) => d.instrumentId?.trim().toUpperCase() === scopeKey)
        : null;
      return {
        drawingsHistory: [...prev.drawingsHistory, prev.drawings].slice(-50),
        drawingsFuture: [],
        ...(scopeKey && scopedPrev
          ? {
              drawingsHistoryBySymbol: {
                ...prev.drawingsHistoryBySymbol,
                [scopeKey]: [...(prev.drawingsHistoryBySymbol[scopeKey] ?? []), scopedPrev].slice(-50),
              },
              drawingsFutureBySymbol: {
                ...prev.drawingsFutureBySymbol,
                [scopeKey]: [],
              },
            }
          : {}),
        drawings: [...prev.drawings, stampedDrawing],
        selectedDrawingId: stampedDrawing.id,
      };
    }),
  setSelectedDrawingId: (selectedDrawingId) => set({ selectedDrawingId }),
  setEditingDrawingId: (editingDrawingId) => set({ editingDrawingId }),
  updateDrawing: (drawingId, points) =>
    set((prev) => {
      const prevTombTs = sharedCloudSyncClient.getTombstoneTimestamp('drawing', drawingId);
      if (prevTombTs > 0) {
        sharedCloudSyncClient.clearLocalDeletion('drawing', drawingId);
      }
      const nextTs = Math.max(Date.now(), prevTombTs + 1);
      return {
        drawings: prev.drawings.map((d) =>
          d.id === drawingId
            ? { ...d, points, updatedAtMs: Math.max(nextTs, (d.updatedAtMs ?? d.createdAtMs ?? 0) + 1) }
            : d,
        ),
      };
    }),
  updateDrawingObject: (drawingId, partial) =>
    set((prev) => {
      const target = prev.drawings.find((d) => d.id === drawingId);
      if (!target) return prev;
      const prevTombTs = sharedCloudSyncClient.getTombstoneTimestamp('drawing', drawingId);
      if (prevTombTs > 0) {
        sharedCloudSyncClient.clearLocalDeletion('drawing', drawingId);
      }
      const nextTs = Math.max(Date.now(), prevTombTs + 1, (target.updatedAtMs ?? target.createdAtMs ?? 0) + 1);
      const scopeKey = target.instrumentId?.trim().toUpperCase();
      const scopedPrev = scopeKey
        ? prev.drawings.filter((d) => d.instrumentId?.trim().toUpperCase() === scopeKey)
        : null;
      return {
        drawingsHistory: [...prev.drawingsHistory, prev.drawings].slice(-50),
        drawingsFuture: [],
        ...(scopeKey && scopedPrev
          ? {
              drawingsHistoryBySymbol: {
                ...prev.drawingsHistoryBySymbol,
                [scopeKey]: [...(prev.drawingsHistoryBySymbol[scopeKey] ?? []), scopedPrev].slice(-50),
              },
              drawingsFutureBySymbol: {
                ...prev.drawingsFutureBySymbol,
                [scopeKey]: [],
              },
            }
          : {}),
        drawings: prev.drawings.map((d) => {
          if (d.id !== drawingId) return d;
          const nextTool =
            partial.tool && ALLOWED_DRAWING_TOOLS.has(partial.tool) ? partial.tool : d.tool;
          return {
            ...d,
            ...sanitizeDrawingStyleSettings({ ...d, ...partial }, nextTool),
            tool: nextTool,
            ...(Array.isArray(partial.points) ? { points: partial.points } : {}),
            updatedAtMs: nextTs,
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
    set((prev) => {
      const target = prev.drawings.find((d) => d.id === drawingId);
      if (target && sharedCloudSyncClient.hasActiveSession()) {
        sharedCloudSyncClient.recordLocalDeletion('drawing', drawingId, Date.now());
      }
      const scopeKey = target?.instrumentId?.trim().toUpperCase();
      const scopedPrev = scopeKey
        ? prev.drawings.filter((d) => d.instrumentId?.trim().toUpperCase() === scopeKey)
        : null;
      return {
        drawingsHistory: [...prev.drawingsHistory, prev.drawings].slice(-50),
        drawingsFuture: [],
        ...(scopeKey && scopedPrev
          ? {
              drawingsHistoryBySymbol: {
                ...prev.drawingsHistoryBySymbol,
                [scopeKey]: [...(prev.drawingsHistoryBySymbol[scopeKey] ?? []), scopedPrev].slice(-50),
              },
              drawingsFutureBySymbol: {
                ...prev.drawingsFutureBySymbol,
                [scopeKey]: [],
              },
            }
          : {}),
        drawings: prev.drawings.filter((d) => d.id !== drawingId),
        selectedDrawingId: prev.selectedDrawingId === drawingId ? null : prev.selectedDrawingId,
        editingDrawingId: prev.editingDrawingId === drawingId ? null : prev.editingDrawingId,
      };
    }),
  clearDrawings: (targetIdOrSymbol, secondaryKey) =>
    set((prev) => {
      const t1 = targetIdOrSymbol?.trim().toUpperCase();
      const t2 = secondaryKey?.trim().toUpperCase();
      const matchesLegacyTwoPart = (a: string, b: string): boolean => {
        const pa = a.split(':');
        const pb = b.split(':');
        if (pa.length === 2 && pb.length === 3) return pa[0] === pb[0] && pa[1] === pb[2];
        if (pa.length === 3 && pb.length === 2) return pa[0] === pb[0] && pa[2] === pb[1];
        return false;
      };
      const nextDrawings = t1 || t2
        ? prev.drawings.filter((d) => {
            const dInst = d.instrumentId?.trim().toUpperCase();
            const dSym = (d as any).symbol?.trim().toUpperCase();
            if (t1 && (dInst === t1 || dSym === t1)) return false;
            if (t2 && (dInst === t2 || dSym === t2)) return false;
            if (t1 && dInst && (isSameInstrumentId(dInst, t1) || matchesLegacyTwoPart(dInst, t1))) return false;
            if (t2 && dInst && (isSameInstrumentId(dInst, t2) || matchesLegacyTwoPart(dInst, t2))) return false;
            if (t1 && dInst?.replace(/^SYM:/i, '') === t1.replace(/^SYM:/i, '')) return false;
            if (t2 && dInst?.replace(/^SYM:/i, '') === t2.replace(/^SYM:/i, '')) return false;
            if (t1 && dInst?.replace(/^OPTION:/i, '') === t1.replace(/^OPTION:/i, '')) return false;
            if (t2 && dInst?.replace(/^OPTION:/i, '') === t2.replace(/^OPTION:/i, '')) return false;
            return true;
          })
        : [];
      if (nextDrawings.length === prev.drawings.length) return prev;
      const nextSet = new Set(nextDrawings.map((d) => d.id));
      const removedDrawingIds = prev.drawings
        .filter((d) => !nextSet.has(d.id))
        .map((d) => d.id);
      if (removedDrawingIds.length > 0 && sharedCloudSyncClient.hasActiveSession()) {
        const nowMs = Date.now();
        sharedCloudSyncClient.recordLocalDeletions(
          removedDrawingIds.map((entityKey) => ({
            entityType: 'drawing' as const,
            entityKey,
            deletedAtMs: nowMs,
          })),
        );
      }
      const nextHistBySym = { ...prev.drawingsHistoryBySymbol };
      const nextFutBySym = { ...prev.drawingsFutureBySymbol };
      const affectedKeys = new Set<string>();
      for (const d of prev.drawings) {
        if (!nextDrawings.includes(d) && d.instrumentId) {
          affectedKeys.add(d.instrumentId.trim().toUpperCase());
        }
      }
      for (const k of affectedKeys) {
        const scopedPrev = prev.drawings.filter((d) => d.instrumentId?.trim().toUpperCase() === k);
        nextHistBySym[k] = [...(nextHistBySym[k] ?? []), scopedPrev].slice(-50);
        nextFutBySym[k] = [];
      }
      return {
        drawingsHistory: [...prev.drawingsHistory, prev.drawings].slice(-50),
        drawingsFuture: [],
        drawingsHistoryBySymbol: nextHistBySym,
        drawingsFutureBySymbol: nextFutBySym,
        drawings: nextDrawings,
        selectedDrawingId: null,
        editingDrawingId: null,
      };
    }),
  toggleIndicator: (indicatorId) =>
    set((prev) => ({
      indicators: prev.indicators.map((ind) =>
        ind.id === indicatorId ? { ...ind, enabled: !ind.enabled, updatedAtMs: Date.now() } : ind,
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
      if (prev.indicators.length >= 20) {
        return prev;
      }
      const meta = getIndicatorMeta(typeId);
      let seq = 0;
      let id = `${typeId}-${Date.now().toString(36)}`;
      while (prev.indicators.some((ind) => ind.id === id)) {
        seq += 1;
        id = `${typeId}-${Date.now().toString(36)}-${seq}`;
      }
      const periodText = meta.defaultParams.period
        ? ` (${meta.defaultParams.period})`
        : meta.defaultParams.lookback && typeId === 'pace_of_tape'
          ? ` (${meta.defaultParams.lookback})`
          : '';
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
        ],
      };
    }),
  removeIndicator: (indicatorId) =>
    set((prev) => {
      const existed = prev.indicators.some((ind) => ind.id === indicatorId);
      if (existed && sharedCloudSyncClient.hasActiveSession()) {
        sharedCloudSyncClient.recordLocalDeletion('indicator', indicatorId, Date.now());
      }
      return {
        indicators: prev.indicators.filter((ind) => ind.id !== indicatorId),
        selectedIndicatorId:
          prev.selectedIndicatorId === indicatorId ? null : prev.selectedIndicatorId,
      };
    }),
  clearAllIndicators: () =>
    set((prev) => {
      const nextOrderflowMarkers: OrderflowMarkersSettings = {
        ...prev.orderflowMarkersSettings,
        dynamicLevelsEnabled: false,
        absorptionMarkersEnabled: false,
        icebergMarkersEnabled: false,
        sweepMarkersEnabled: false,
        divergenceMarkersEnabled: false,
        speedBurstEnabled: false,
      };
      const nextCompare: CompareOverlayConfig = {
        ...prev.compareOverlayConfig,
        enabled: false,
      };
      // Also remove indicator-anchored tools added from IndicatorsModal (AVWAP / FRVP / AVP / FRDP / ADP)
      // on the active chart while preserving regular user drawings (trendlines, rectangles, etc.).
      const INDICATOR_ANCHORED_TOOLS = new Set(['avwap', 'frvp', 'avp', 'frdp', 'adp']);
      const activeId = prev.selectedInstrumentId?.trim().toUpperCase() || '';
      const activeSym = prev.selectedSymbol?.trim().toUpperCase() || '';
      const matchesLegacyTwoPart = (a: string, b: string): boolean => {
        const pa = a.split(':');
        const pb = b.split(':');
        if (pa.length === 2 && pb.length === 3) return pa[0] === pb[0] && pa[1] === pb[2];
        if (pa.length === 3 && pb.length === 2) return pa[0] === pb[0] && pa[2] === pb[1];
        return false;
      };
      const nextDrawings = prev.drawings.filter((d) => {
        if (!INDICATOR_ANCHORED_TOOLS.has(d.tool)) return true;
        if (!activeId && !activeSym) return false;
        const dInst = d.instrumentId?.trim().toUpperCase() || '';
        const dSym = ((d as any).symbol as string | undefined)?.trim().toUpperCase() || '';
        const matchesActive =
          (activeId && (dInst === activeId || dSym === activeId || (dInst && (isSameInstrumentId(dInst, activeId) || matchesLegacyTwoPart(dInst, activeId))))) ||
          (activeSym && (dInst === activeSym || dSym === activeSym || (dInst && (isSameInstrumentId(dInst, activeSym) || matchesLegacyTwoPart(dInst, activeSym))))) ||
          (activeSym && dInst.replace(/^SYM:/i, '') === activeSym.replace(/^SYM:/i, ''));
        return !matchesActive;
      });
      const drawingsChanged = nextDrawings.length !== prev.drawings.length;
      if (sharedCloudSyncClient.hasActiveSession()) {
        const nowMs = Date.now();
        const delEntries: Array<{ entityType: 'indicator' | 'drawing'; entityKey: string; deletedAtMs: number }> = [];
        for (const ind of prev.indicators) {
          if (ind?.id) delEntries.push({ entityType: 'indicator', entityKey: ind.id, deletedAtMs: nowMs });
        }
        if (drawingsChanged) {
          const keptIds = new Set(nextDrawings.map((d) => d.id));
          for (const d of prev.drawings) {
            if (d?.id && !keptIds.has(d.id)) {
              delEntries.push({ entityType: 'drawing', entityKey: d.id, deletedAtMs: nowMs });
            }
          }
        }
        if (delEntries.length > 0) {
          sharedCloudSyncClient.recordLocalDeletions(delEntries);
        }
      }
      const selectedDrawingRemoved =
        drawingsChanged &&
        prev.selectedDrawingId !== null &&
        !nextDrawings.some((d) => d.id === prev.selectedDrawingId);
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem(
            'insiderview_orderflow_markers_v1',
            JSON.stringify(nextOrderflowMarkers),
          );
          window.localStorage.setItem('insiderview_compare_overlay_v1', JSON.stringify(nextCompare));
        }
      } catch {
        // Ignore storage quota errors
      }
      return {
        indicators: [],
        selectedIndicatorId: null,
        selectedVolumeProfileId: null,
        isIndicatorSettingsModalOpen: false,
        editingIndicatorId: null,
        activePythonOverlays: [],
        activePythonMarkers: [],
        orderflowMarkersSettings: nextOrderflowMarkers,
        compareOverlayConfig: nextCompare,
        depthHeatmapEnabled: false,
        volumeProfileSettings: { ...prev.volumeProfileSettings, enabled: false },
        svpSettings: { ...prev.svpSettings, enabled: false },
        vdpSettings: { ...prev.vdpSettings, enabled: false },
        isMarketProfileActive: false,
        marketProfileSettings: { ...prev.marketProfileSettings, enabled: false },
        chartSettings: {
          ...prev.chartSettings,
          showLargeOrderBubbles: false,
          showOiLevels: false,
          showGexLevels: false,
          showVolume: false,
          orderflowBarFootprintOverlay: false,
        },
        ...(drawingsChanged
          ? {
              drawings: nextDrawings,
              ...(selectedDrawingRemoved ? { selectedDrawingId: null, editingDrawingId: null } : {}),
            }
          : {}),
      };
    }),
  updateIndicatorParams: (indicatorId, params) =>
    set((prev) => ({
      indicators: prev.indicators.map((ind) => {
        if (ind.id !== indicatorId) return ind;
        const nextParams = { ...ind.params, ...params };
        const typeId = ind.typeId ?? inferIndicatorTypeId(ind.id, ind.typeId);
        const meta = getIndicatorMeta(typeId);
        const periodLabel = nextParams.period
          ? ` (${nextParams.period})`
          : nextParams.lookback && typeId === 'pace_of_tape'
            ? ` (${nextParams.lookback})`
            : '';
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
      indicators: prev.indicators.map((ind) => {
        if (ind.id !== indicatorId) return ind;
        const merged = { ...ind, ...updates, updatedAtMs: Date.now() };
        if (updates.params && (!updates.name || updates.name === ind.name)) {
          const typeId = merged.typeId ?? inferIndicatorTypeId(merged.id, merged.typeId);
          const meta = getIndicatorMeta(typeId);
          if (merged.params?.period && typeId !== 'vwap' && typeId !== 'cvd') {
            merged.name = `${meta.shortLabel} (${merged.params.period})`;
          } else if (typeId === 'pace_of_tape' && merged.params?.lookback) {
            merged.name = `${meta.shortLabel} (${merged.params.lookback})`;
          }
        }
        return merged;
      }),
    })),
  };
});

if (typeof window !== 'undefined') {
  (window as unknown as { __APP_STORE__?: typeof useAppStore }).__APP_STORE__ = useAppStore;
}
