import { isSameInstrumentId } from '../services/cloudSyncClient';
import {
  DEFAULT_GLOBAL_USD_BALANCE,
  DEFAULT_NSE_INR_BALANCE,
  PAPER_ACCOUNT_IDS,
  PAPER_ACCOUNT_META,
  normalizePaperAccountId,
  type PaperAccountId,
} from '../services/trading/DualPaperAccounts';
import type {
  ChartTabItem,
  ChartType,
  JournalTradeEntry,
  ExchangeFilter,
  IndicatorConfig,
  IndicatorTemplate,
  PriceAlertItem,
  PaperAccount,
  PaperOrder,
  PaperPosition,
  PaperTradeRecord,
  PythonScriptDefinition,
  Timeframe,
  UserWatchlistCollection,
  WatchlistViewPrefs,
  WorkspaceLayoutSettings,
} from '../types/market';
import type {
  UiSessionSnapshot,
  AlertEvalBaseline,
  UserScopedBoolPref,
  AppState,
} from './types';

export const WATCHLIST_MIN_WIDTH = 190;
export const WATCHLIST_MAX_WIDTH = 720;
export const WATCHLIST_DEFAULT_WIDTH = 310;
export const WATCHLIST_COLLAPSED_WIDTH = 40;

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

export function loadStoredIndicatorTemplates(userId?: string | null): IndicatorTemplate[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const scopedKey = userId
      ? `insiderview_indicator_templates::${userId}`
      : 'insiderview_indicator_templates::guest';
    const raw =
      window.localStorage.getItem(scopedKey) ??
      window.localStorage.getItem('insiderview_indicator_templates');
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as IndicatorTemplate[]) : [];
  } catch {
    return [];
  }
}

export function persistIndicatorTemplates(
  templates: readonly IndicatorTemplate[],
  userId?: string | null,
): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const serialized = JSON.stringify(templates);
    const scopedKey = userId
      ? `insiderview_indicator_templates::${userId}`
      : 'insiderview_indicator_templates::guest';
    window.localStorage.setItem(scopedKey, serialized);
  } catch {
    // ignore storage quota errors
  }
}

export function createDefaultChartTab(): ChartTabItem {
  return {
    id: 'tab-1',
    title: 'BTCUSDT · 1h',
    instrumentId: 'BINANCE:SPOT:BTCUSDT',
    symbol: 'BTCUSDT',
    timeframe: '1h',
    chartType: 'candlestick',
  };
}

export function loadInitialChartTabs(): { chartTabs: ChartTabItem[]; activeTabId: string } {
  try {
    if (typeof window !== 'undefined' && window.location?.search) {
      const searchParams = new URLSearchParams(window.location.search);
      if (searchParams.get('popout') === '1') {
        const viewParam = searchParams.get('view');
        const isOpt = viewParam === 'option-chain';
        const isScanner = viewParam === 'scanner';
        const isJournal = viewParam === 'journal';
        const isCalendar = viewParam === 'calendar';
        const isCot = viewParam === 'cot';
        const instId = searchParams.get('instrumentId') || '';
        const sym = isJournal
          ? 'JOURNAL'
          : isCalendar
            ? 'CALENDAR'
            : isCot
              ? 'COT'
              : isScanner
                ? 'SCANNER'
                : searchParams.get('symbol') ||
                  (instId.includes(':') ? instId.split(':').pop()! : instId) ||
                  'BTCUSDT';
        const finalInstId = isJournal
          ? 'JOURNAL'
          : isCalendar
            ? 'CALENDAR'
            : isCot
              ? 'COT'
              : isScanner
                ? 'SCANNER'
                : instId || sym;
        const exchangeParam =
          searchParams.get('exchange') ||
          deriveExchangeFromInstrumentId(finalInstId, sym);
        const tf = (searchParams.get('timeframe') || '1m') as Timeframe;
        const rawCt = searchParams.get('chartType') || 'candlestick';
        const ct = (rawCt === 'footprint-inner' ? 'footprint' : rawCt) as ChartType;
        const popoutTab: ChartTabItem = {
          id: `tab-popout-${Date.now()}`,
          title: isJournal
            ? 'Trading Journal'
            : isCalendar
              ? 'Economic Calendar'
              : isCot
                ? 'COT Report'
                : isScanner
                  ? 'Scanner'
                  : isOpt
                    ? `Option Chain · ${sym}`
                    : `${sym} · ${tf}`,
          instrumentId: finalInstId,
          symbol: sym,
          exchange: exchangeParam as ExchangeFilter,
          timeframe: tf,
          chartType: ct,
          tabType: isJournal
            ? 'journal'
            : isCalendar
              ? 'calendar'
              : isCot
                ? 'cot'
                : isScanner
                  ? 'scanner'
                  : isOpt
                    ? 'option-chain'
                    : 'chart',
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
            // Auto-heal any legacy special workspace tabs whose title/symbol was previously overwritten
            if (t.tabType === 'cot') {
              return { ...t, title: 'COT Report', instrumentId: 'COT', symbol: 'COT', timeframe: '1W' as Timeframe };
            }
            if (t.tabType === 'calendar') {
              return { ...t, title: 'Economic Calendar', instrumentId: 'CALENDAR', symbol: 'CALENDAR', timeframe: '1D' as Timeframe };
            }
            if (t.tabType === 'journal') {
              return { ...t, title: 'Trading Journal', instrumentId: 'JOURNAL', symbol: 'JOURNAL', timeframe: '1D' as Timeframe };
            }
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

export function persistChartTabs(tabs: ChartTabItem[], activeTabId: string) {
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


export function isPopoutWindowContext(): boolean {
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

export const MAX_SAVED_LOGICAL_RANGES = 100;
export const MAX_TICKER_SNAPSHOTS = 500;
export const MAX_TERMINAL_PAPER_ORDERS = 500;
export const MAX_PAPER_TRADE_HISTORY = 1_000;
export const MAX_PRICE_ALERT_HISTORY = 500;

export const STORAGE_WARN_COOLDOWN_MS = 30_000;
export const storageWarnLastLoggedMs = new Map<string, number>();

export function logStoragePersistWarning(storageKey: string, err: unknown): void {
  const now = Date.now();
  const prev = storageWarnLastLoggedMs.get(storageKey) ?? 0;
  if (now - prev < STORAGE_WARN_COOLDOWN_MS) return;
  storageWarnLastLoggedMs.set(storageKey, now);
  const msg = err instanceof Error ? err.message : String(err);
  console.warn(`[AppStore] Failed to persist "${storageKey}": ${msg}`);
}

export function tryWriteLocalStorageJson(storageKey: string, value: unknown): void {
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage?.setItem === 'function') {
      window.localStorage.setItem(storageKey, JSON.stringify(value));
    }
  } catch (err) {
    logStoragePersistWarning(storageKey, err);
  }
}

export function isQuotaExceededStorageError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: unknown; code?: unknown };
  return (
    e.name === 'QuotaExceededError' ||
    e.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    e.code === 22 ||
    e.code === 1014
  );
}

export function capLogicalRangesRecord(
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


export function capPaperOrders(orders: PaperOrder[], maxTerminal = MAX_TERMINAL_PAPER_ORDERS): PaperOrder[] {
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

export function persistJournalEntriesSafely(entries: JournalTradeEntry[]): void {
  if (typeof window === 'undefined' || typeof window.localStorage?.setItem !== 'function') return;
  try {
    window.localStorage.setItem('insiderview_trading_journal_v1', JSON.stringify(entries));
  } catch {
    // Quota fallback 1: retain screenshots only on the 25 newest entries and retry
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
      // Quota fallback 2: strip all embedded screenshots so core trade records are never lost
      try {
        const stripped = entries.map((e) => (e.screenshotDataUrl ? { ...e, screenshotDataUrl: null } : e));
        window.localStorage.setItem('insiderview_trading_journal_v1', JSON.stringify(stripped));
      } catch (err) {
        logStoragePersistWarning('insiderview_trading_journal_v1', err);
      }
    }
  }
}


export function capPaperTradeHistory(
  history: PaperTradeRecord[],
  maxEntries = MAX_PAPER_TRADE_HISTORY,
): PaperTradeRecord[] {
  return history.length > maxEntries ? history.slice(0, maxEntries) : history;
}

export function capPriceAlerts(alerts: PriceAlertItem[], maxTotal = MAX_PRICE_ALERT_HISTORY): PriceAlertItem[] {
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

export const CUSTOM_SCRIPTS_STORAGE_KEY = 'insiderview.customScripts.v1';
export let sessionCustomScriptsCache: PythonScriptDefinition[] | null = null;

export function loadStoredCustomScripts(): PythonScriptDefinition[] {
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

export function persistStoredCustomScripts(scripts: PythonScriptDefinition[]): void {
  sessionCustomScriptsCache = scripts;
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage?.setItem === 'function') {
      window.localStorage.setItem(CUSTOM_SCRIPTS_STORAGE_KEY, JSON.stringify(scripts.slice(0, 120)));
    }
  } catch {
    // Ignore storage write error
  }
}


export const REPEAT_PRICE_ALERT_COOLDOWN_MS = 60_000;
// Non-UI crossing baselines kept in memory so non-triggering live ticks do not clone Zustand arrays or hit localStorage
export const alertEvalBaselineMap = new Map<string, AlertEvalBaseline>();

export function doesAlertMatchInstrument(alert: PriceAlertItem, incomingInstrumentId: string): boolean {
  const normIncoming = incomingInstrumentId.trim().toUpperCase();
  if (!normIncoming) return false;
  const alertInstUpper = alert.instrumentId.trim().toUpperCase();
  const alertSymUpper = alert.symbol.trim().toUpperCase();
  const isIncomingOption = normIncoming.startsWith('OPTION:') || normIncoming.includes(':OPTIONS:');
  const isAlertOption = alertInstUpper.startsWith('OPTION:') || alertInstUpper.includes(':OPTIONS:');
  if (isIncomingOption !== isAlertOption) return false;
  if (alertInstUpper === normIncoming || alertSymUpper === normIncoming) return true;
  if (isSameInstrumentId(alertInstUpper, normIncoming)) return true;
  // When both IDs are provider-qualified (e.g. BINANCE:SPOT:BTCUSDT vs BINANCE:FUTURES:BTCUSDT),
  // NEVER fall back to bare-symbol matching or diverging venue ticks corrupt crossing baselines!
  if (alertInstUpper.includes(':') && normIncoming.includes(':')) {
    return false;
  }
  const incomingTrailing = normIncoming.split(':').pop() || normIncoming;
  return Boolean(alertSymUpper && incomingTrailing === alertSymUpper);
}

export function pruneAlertEvalBaselines(alerts: readonly PriceAlertItem[]): void {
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
      favoriteTimeframes: state.favoriteTimeframes,
      customTimeframes: state.customTimeframes,
      showFavoriteBar: state.showFavoriteBar,
      isCandleVisible: state.isCandleVisible,
      drawModeLocked: state.drawModeLocked,
      isZenMode: state.isZenMode,
      magnetEnabled: state.magnetEnabled,
      drawingsLocked: state.drawingsLocked,
      drawingsHidden: state.drawingsHidden,
      isMarketProfileActive: state.isMarketProfileActive,
      marketProfileSettings: state.marketProfileSettings,
      vdtProfileSettings: state.vdtProfileSettings,
      liquidityRadarSettings: state.liquidityRadarSettings,
      fiftyTwoWeekSettings: state.fiftyTwoWeekSettings,
      cprPivotsSettings: state.cprPivotsSettings,
      prevHighLowSettings: state.prevHighLowSettings,
      orbSettings: state.orbSettings,
      bosChochSettings: state.bosChochSettings,
      fvgSettings: state.fvgSettings,
      obEqhlSettings: state.obEqhlSettings,
      autoSrSettings: state.autoSrSettings,
      autoFibSettings: state.autoFibSettings,
      candlePatternsSettings: state.candlePatternsSettings,
      linRegChannelSettings: state.linRegChannelSettings,
      zigZagSettings: state.zigZagSettings,
      footprintSettings: state.footprintSettings,
      volumeProfileSettings: state.volumeProfileSettings,
      frvpSettings: state.frvpSettings,
      svpSettings: state.svpSettings,
      pvpSettings: state.pvpSettings,
      avpSettings: state.avpSettings,
      volumeBubbleSettings: state.volumeBubbleSettings,
      adpSettings: state.adpSettings,
      frdpSettings: state.frdpSettings,
      vdpSettings: state.vdpSettings,
      isPaperBottomPanelOpen:
        state.bottomTradingMode === 'strategy_tester' ? false : state.isPaperBottomPanelOpen,
      bottomTradingMode:
        state.bottomTradingMode === 'strategy_tester' ? 'paper' : state.bottomTradingMode,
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

export function loadInitialPriceAlerts(): PriceAlertItem[] {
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

export function persistPriceAlerts(alerts: PriceAlertItem[]) {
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

export function loadInitialFavoriteIndicators(): string[] {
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

export function persistFavoriteIndicators(favs: string[]) {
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

export function createDefaultDesktopPaperAccounts(): Record<PaperAccountId, PaperAccount> {
  return {
    nse_inr: { ...DEFAULT_NSE_PAPER_ACCOUNT },
    exness_usd: { ...DEFAULT_PAPER_ACCOUNT },
    coindcx_usd: { ...DEFAULT_NSE_PAPER_ACCOUNT },
    binance_usd: { ...DEFAULT_PAPER_ACCOUNT },
  };
}

export function resolveDesktopPaperAccountId(item: {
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

export function loadInitialPaperTrading(): {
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

export function persistPaperTrading(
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

export const PAPER_BUYSELL_WIDGET_STORAGE_KEY = 'insiderview_paper_buysell_widget_open';
export const PAPER_HISTORICAL_LEVELS_STORAGE_KEY = 'insiderview_paper_historical_levels_visible';
export const TRADING_SHOW_BUYSELL_STORAGE_KEY = 'insiderview_trading_show_buysell';


export function readUserScopedBoolPref(storageKey: string): UserScopedBoolPref | null {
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

export function persistUserScopedBoolPref(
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

export function clearUserScopedBoolPref(storageKey: string): void {
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage?.removeItem === 'function') {
      window.localStorage.removeItem(storageKey);
    }
  } catch {}
}

export function resolveUserScopedBoolFallback(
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

