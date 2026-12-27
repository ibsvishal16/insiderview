import type { AtmPositionRuntime } from '../utils/smartDomAtm';
import {
  type ExchangeSpecification,
  getExchangeSpecification,
  getBrokerSpecification,
  getForexQuoteToUsdRate,
  convertAmountToAccountCurrency,
} from '../services/trading/ExchangeSpecEngine';
import {
  doesPaperTradeMatchChart,
  evaluateOptionWithDecay,
  isIndianOptionUnderlying,
  isOptionSymbolLike,
  normalizeOptionUnderlyingKey,
  normalizeSignedOptionTheta,
} from '../services/trading/OptionPricingEngine';
import type {
  CanonicalCandle,
  JournalTradeEntry,
  LiveBrokerId,
  LiveOrderRecord,
  PaperBrokerProfile,
  Instrument,
  InstrumentTickerSnapshot,
  OptionPositionMeta,
  PaperOrderSide,
  PaperPosition,
  PaperTradeRecord,
} from '../types/market';
import type { AppState, StoreGet } from './types';
import { MAX_TICKER_SNAPSHOTS, persistJournalEntriesSafely } from './storageHelpers';

export const smartDomAtmRuntimeMap = new Map<string, AtmPositionRuntime>();

export const UI_LIVE_ORDER_IN_FLIGHT = new Set<string>();
export const UI_LIVE_ORDER_RECENT = new Map<string, number>();
export const UI_LIVE_CLOSE_IN_FLIGHT = new Set<string>();
export const LIVE_DUPLICATE_TAP_WINDOW_MS = 1_200;

export function buildLiveOrderLockKey(params: {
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

export function createDeterministicLiveClientOrderId(broker: LiveBrokerId, lockKey: string, nowMs = Date.now()): string {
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

export function isLiveOrderTimeoutMessage(msg: string): boolean {
  return /timeout|timed out|abort|econnreset|etimedout|network|fetch failed|disconnected/i.test(msg);
}

export function reconcileAmbiguousLiveOrder(
  get: StoreGet,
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
        const st = get();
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
        get().updateLiveOrderExecution(liveOrderId, {
          executionState: 'ACCEPTED',
          brokerOrderId: matched.brokerOrderId || undefined,
          status: 'OPEN',
          note: `Confirmed on ${broker} open-orders check after timeout (${timeoutMessage}).`,
        });
      } else {
        get().updateLiveOrderExecution(liveOrderId, {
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


export function inferJournalCurrency(symbol: string, rawCurrency?: string | null, exchange?: string | null): 'INR' | 'USD' {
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
    ex.includes('INDIAN') ||
    sym.endsWith('INR') ||
    sym.startsWith('NSE:') ||
    sym.startsWith('BSE:') ||
    sym.startsWith('MCX:') ||
    sym.includes('NIFTY') ||
    sym.includes('SENSEX') ||
    sym.includes('BANKEX')
  ) {
    return 'INR';
  }
  return 'USD';
}

export interface JournalImportDedupeIndex {
  paperIds: Set<string>;
  paperFallbackKeys: Set<string>;
  liveIds: Set<string>;
  liveFallbackKeys: Set<string>;
}

export function buildJournalImportDedupeIndex(
  entries: readonly JournalTradeEntry[],
): JournalImportDedupeIndex {
  const paperIds = new Set<string>();
  const paperFallbackKeys = new Set<string>();
  const liveIds = new Set<string>();
  const liveFallbackKeys = new Set<string>();
  for (const j of entries) {
    const sym = String(j.symbol || '').trim().toUpperCase();
    if (j.source === 'paper') {
      if (j.paperTradeId) paperIds.add(j.paperTradeId);
      paperFallbackKeys.add(`${j.entryTime}:${j.exitTime}:${sym}`);
    } else if (j.source === 'live') {
      if (j.liveOrderId) liveIds.add(j.liveOrderId);
      liveFallbackKeys.add(`${j.exitTime}:${sym}`);
    }
  }
  return { paperIds, paperFallbackKeys, liveIds, liveFallbackKeys };
}

export function isPaperTradeInJournalIndex(
  pt: PaperTradeRecord,
  index: JournalImportDedupeIndex,
): boolean {
  if (pt.id && index.paperIds.has(pt.id)) return true;
  const entrySec = Math.floor((pt.entryTimeMs || 0) / 1000);
  const exitSec = Math.max(entrySec, Math.floor((pt.exitTimeMs || pt.entryTimeMs || 0) / 1000));
  return index.paperFallbackKeys.has(`${entrySec}:${exitSec}:${String(pt.symbol || '').trim().toUpperCase()}`);
}

export function markPaperTradeInJournalIndex(
  pt: PaperTradeRecord,
  index: JournalImportDedupeIndex,
): void {
  if (pt.id) index.paperIds.add(pt.id);
  const entrySec = Math.floor((pt.entryTimeMs || 0) / 1000);
  const exitSec = Math.max(entrySec, Math.floor((pt.exitTimeMs || pt.entryTimeMs || 0) / 1000));
  index.paperFallbackKeys.add(`${entrySec}:${exitSec}:${String(pt.symbol || '').trim().toUpperCase()}`);
}

export function isLiveOrderInJournalIndex(
  lo: LiveOrderRecord,
  index: JournalImportDedupeIndex,
): boolean {
  if (lo.id && index.liveIds.has(lo.id)) return true;
  const entrySec = Math.floor((lo.createdAtMs || 0) / 1000);
  const exitSec = Math.max(entrySec, Math.floor((lo.closedAtMs || lo.createdAtMs || 0) / 1000));
  return index.liveFallbackKeys.has(`${exitSec}:${String(lo.symbol || '').trim().toUpperCase()}`);
}

export function markLiveOrderInJournalIndex(
  lo: LiveOrderRecord,
  index: JournalImportDedupeIndex,
): void {
  if (lo.id) index.liveIds.add(lo.id);
  const entrySec = Math.floor((lo.createdAtMs || 0) / 1000);
  const exitSec = Math.max(entrySec, Math.floor((lo.closedAtMs || lo.createdAtMs || 0) / 1000));
  index.liveFallbackKeys.add(`${exitSec}:${String(lo.symbol || '').trim().toUpperCase()}`);
}

export function computePlannedRiskAndR(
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
    qty <= 0 ||
    !Number.isFinite(netPnl)
  ) {
    return { plannedRisk: null, rMultiple: null };
  }
  const dist = Math.abs(entryPrice - stopLossPrice);
  if (dist <= 1e-9) return { plannedRisk: null, rMultiple: null };
  const mult = Number.isFinite(multiplier) && multiplier > 0 ? multiplier : 1;
  const plannedRisk = Number((dist * qty * mult).toFixed(2));
  if (!Number.isFinite(plannedRisk) || plannedRisk <= 0) return { plannedRisk: null, rMultiple: null };
  const rRaw = netPnl / plannedRisk;
  const rMultiple = Number.isFinite(rRaw) ? Number(rRaw.toFixed(2)) : null;
  return { plannedRisk, rMultiple };
}

export function buildJournalEntryFromPaperTrade(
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

export function buildJournalEntryFromLiveOrder(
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

export function appendAutoLoggedJournalEntries(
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


export function buildTickerSnapshot(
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

export function areTickerSnapshotsEqual(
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

export function collectProtectedTickerKeys(prev: AppState): Set<string> {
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

export function mergeBoundedTickerSnapshots(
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

export function hasPaperEvaluationTargetsForTick(state: AppState, targetKey?: string): boolean {
  const isReplay = Boolean(state.isReplayActive);
  const hasPositions = state.paperPositions.length > 0;
  // Never evaluate live broker orders against historical Replay candles
  const hasLiveOrders = !isReplay && state.liveOrders.length > 0;
  let hasOpenPaperOrder = false;
  for (let i = 0; i < state.paperOrders.length; i += 1) {
    const o = state.paperOrders[i];
    if (o.status === 'OPEN' && Boolean(o.isReplay) === isReplay) {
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
    if (Boolean(pos.isReplay) !== isReplay) continue;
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
        Boolean(order.isReplay) === isReplay &&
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


export function resolveOptionQuoteSnapshot(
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

export function resolveUnderlyingSpotFromSnapshots(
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

export function resolveOptionUnderlyingInstrument(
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

export function doesPaperItemMatchTickTarget(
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

export function computePositionPnLMetrics(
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

export function resolveEffectivePaperSpec(params: {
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

export function sumPositionsUnrealizedInAccountCurrency(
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

export function buildCalibratedOptionDetails(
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

export function evaluateOptionSlTpTrigger(
  side: PaperOrderSide,
  stopLoss: number | null | undefined,
  takeProfit: number | null | undefined,
  currentOptPrice: number,
  lowOptPrice?: number,
  highOptPrice?: number,
): { reason: 'STOP_LOSS' | 'TAKE_PROFIT'; exitPrice: number } | null {
  const lowPx = typeof lowOptPrice === 'number' && Number.isFinite(lowOptPrice) ? lowOptPrice : currentOptPrice;
  const highPx = typeof highOptPrice === 'number' && Number.isFinite(highOptPrice) ? highOptPrice : currentOptPrice;
  if (side === 'BUY') {
    if (stopLoss && lowPx <= stopLoss) return { reason: 'STOP_LOSS', exitPrice: stopLoss };
    if (takeProfit && highPx >= takeProfit) return { reason: 'TAKE_PROFIT', exitPrice: takeProfit };
  } else {
    if (stopLoss && highPx >= stopLoss) return { reason: 'STOP_LOSS', exitPrice: stopLoss };
    if (takeProfit && lowPx <= takeProfit) return { reason: 'TAKE_PROFIT', exitPrice: takeProfit };
  }
  return null;
}

