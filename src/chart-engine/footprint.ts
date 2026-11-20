/**
 * Footprint Chart Order-Flow Calculations, Tick Grouping, Imbalance Detection
 * & Rendering Projection Contract (Phase 6.2).
 *
 * Integrity Guarantees:
 * - Never fabricates Footprint cells from OHLCV candles.
 * - Keeps unclassified volume strictly isolated from Bid, Ask, and Imbalances.
 * - Preserves Spot (`COINDCX:SPOT:*`) vs Futures (`COINDCX:FUTURES:*`) isolation.
 */

import type {
  CanonicalCandle,
  FootprintAvailability,
  FootprintBlockSizeMode,
  FootprintCandle,
  FootprintClusterLevel,
  FootprintDisplaySettings,
  FootprintLiveUpdateEvent,
  FootprintTickGroupingMode,
} from '../types/market';
import { calculateWilderAtr } from './renko';

export const FOOTPRINT_RENDERING_ENABLED = true;

export const ALLOWED_TICK_MULTIPLIERS: ReadonlySet<FootprintTickGroupingMode> = new Set([
  'auto',
  1,
  2,
  5,
  10,
  25,
  50,
  100,
  250,
  500,
  1000,
]);

export const DEFAULT_FOOTPRINT_SETTINGS: Readonly<FootprintDisplaySettings> = Object.freeze({
  styleMode: 'volume',
  blockSizeMode: 'auto',
  manualBlockSize: 0,
  atrMultiplier: 1,
  atrPeriod: 14,
  showBidAskCells: true,
  showDelta: true,
  highlightPoc: true,
  pocColor: '#F59E0B',
  highlightImbalance: true,
  bidImbalanceColor: '#FF6B78',
  askImbalanceColor: '#2DD4BF',
  imbalanceRatio: 3.0,
  imbalanceMinVolume: 0,
  tickMultiplier: 'auto',
  fontSize: 10,
  cellOpacity: 0.85,
  showUnclassifiedBadge: true,
  showCellColor: true,
  buyCellColor: '#089981',
  sellCellColor: '#F23645',
  showBarHeaderStats: true,
  showBarDelta: true,
  showBarTotalVolume: true,
  showBarCvd: true,
  showBarDeltaChange: true,
  barStatsFontSize: 10,
});

function sanitizeHexColor(val: unknown, fallback: string): string {
  if (typeof val === 'string' && /^#[0-9a-fA-F]{6}$/.test(val.trim())) {
    return val.trim().toUpperCase();
  }
  return fallback;
}

export function sanitizeFootprintSettings(
  raw?: Partial<Record<keyof FootprintDisplaySettings, unknown>> | null,
  fallback: FootprintDisplaySettings = DEFAULT_FOOTPRINT_SETTINGS,
): FootprintDisplaySettings {
  if (!raw || typeof raw !== 'object') {
    return { ...fallback };
  }
  const ratioRaw = Number(raw.imbalanceRatio);
  const ratio = Number.isFinite(ratioRaw)
    ? Math.max(1.5, Math.min(10, Math.round(ratioRaw * 10) / 10))
    : fallback.imbalanceRatio;

  const minVolRaw = Number(raw.imbalanceMinVolume);
  const minVol = Number.isFinite(minVolRaw) && minVolRaw >= 0 ? minVolRaw : fallback.imbalanceMinVolume;

  const multRaw = raw.tickMultiplier as FootprintTickGroupingMode | undefined;
  const tickMultiplier: FootprintTickGroupingMode =
    multRaw !== undefined && ALLOWED_TICK_MULTIPLIERS.has(multRaw)
      ? multRaw
      : fallback.tickMultiplier;

  const fontRaw = Number(raw.fontSize);
  const fontSize = Number.isFinite(fontRaw)
    ? Math.max(8, Math.min(14, Math.round(fontRaw)))
    : fallback.fontSize;

  const opacityRaw = Number(raw.cellOpacity);
  const cellOpacity = Number.isFinite(opacityRaw)
    ? Math.max(0.2, Math.min(1, Math.round(opacityRaw * 100) / 100))
    : fallback.cellOpacity;

  const styleMode =
    raw.styleMode === 'bid-ask' || raw.styleMode === 'volume' || raw.styleMode === 'delta'
      ? raw.styleMode
      : fallback.styleMode ?? 'volume';

  const blockSizeMode: FootprintBlockSizeMode =
    raw.blockSizeMode === 'auto' || raw.blockSizeMode === 'manual' || raw.blockSizeMode === 'atr'
      ? raw.blockSizeMode
      : fallback.blockSizeMode ?? 'auto';

  const manualRaw = Number(raw.manualBlockSize);
  const manualBlockSize =
    Number.isFinite(manualRaw) && manualRaw >= 0
      ? Math.min(1_000_000, manualRaw)
      : fallback.manualBlockSize ?? 0;

  const atrMultRaw = Number(raw.atrMultiplier);
  const atrMultiplier =
    Number.isFinite(atrMultRaw) && atrMultRaw > 0
      ? Math.max(0.05, Math.min(20, Math.round(atrMultRaw * 100) / 100))
      : fallback.atrMultiplier ?? 1;

  const atrPeriodRaw = Number(raw.atrPeriod);
  const atrPeriod =
    Number.isFinite(atrPeriodRaw) && atrPeriodRaw >= 2
      ? Math.max(2, Math.min(200, Math.round(atrPeriodRaw)))
      : fallback.atrPeriod ?? 14;

  return {
    styleMode,
    blockSizeMode,
    manualBlockSize,
    atrMultiplier,
    atrPeriod,
    showBidAskCells:
      typeof raw.showBidAskCells === 'boolean' ? raw.showBidAskCells : fallback.showBidAskCells,
    showDelta: typeof raw.showDelta === 'boolean' ? raw.showDelta : fallback.showDelta,
    highlightPoc: typeof raw.highlightPoc === 'boolean' ? raw.highlightPoc : fallback.highlightPoc,
    pocColor: sanitizeHexColor(raw.pocColor, fallback.pocColor ?? '#F59E0B'),
    highlightImbalance:
      typeof raw.highlightImbalance === 'boolean'
        ? raw.highlightImbalance
        : fallback.highlightImbalance,
    bidImbalanceColor: sanitizeHexColor(
      raw.bidImbalanceColor,
      fallback.bidImbalanceColor ?? '#FF6B78',
    ),
    askImbalanceColor: sanitizeHexColor(
      raw.askImbalanceColor,
      fallback.askImbalanceColor ?? '#2DD4BF',
    ),
    imbalanceRatio: ratio,
    imbalanceMinVolume: minVol,
    tickMultiplier,
    fontSize,
    cellOpacity,
    showUnclassifiedBadge:
      typeof raw.showUnclassifiedBadge === 'boolean'
        ? raw.showUnclassifiedBadge
        : fallback.showUnclassifiedBadge,
    showCellColor:
      typeof raw.showCellColor === 'boolean'
        ? raw.showCellColor
        : fallback.showCellColor ?? true,
    buyCellColor: sanitizeHexColor(raw.buyCellColor, fallback.buyCellColor ?? '#089981'),
    sellCellColor: sanitizeHexColor(raw.sellCellColor, fallback.sellCellColor ?? '#F23645'),
    showBarHeaderStats:
      typeof raw.showBarHeaderStats === 'boolean'
        ? raw.showBarHeaderStats
        : fallback.showBarHeaderStats ?? true,
    showBarDelta:
      typeof raw.showBarDelta === 'boolean'
        ? raw.showBarDelta
        : fallback.showBarDelta ?? true,
    showBarTotalVolume:
      typeof raw.showBarTotalVolume === 'boolean'
        ? raw.showBarTotalVolume
        : fallback.showBarTotalVolume ?? true,
    showBarCvd:
      typeof raw.showBarCvd === 'boolean'
        ? raw.showBarCvd
        : fallback.showBarCvd ?? true,
    showBarDeltaChange:
      typeof raw.showBarDeltaChange === 'boolean'
        ? raw.showBarDeltaChange
        : fallback.showBarDeltaChange ?? true,
    barStatsFontSize:
      Number.isFinite(Number(raw.barStatsFontSize))
        ? Math.max(8, Math.min(16, Math.round(Number(raw.barStatsFontSize))))
        : fallback.barStatsFontSize ?? 10,
  };
}

export type FootprintUiStateKind =
  | 'UNSUPPORTED_INSTRUMENT'
  | 'UNAVAILABLE_EMPTY'
  | 'PARTIAL_LIVE_ONLY'
  | 'PARTIAL_GAP'
  | 'READY';

export interface FootprintAvailabilityUiState {
  kind: FootprintUiStateKind;
  hasData: boolean;
  historicalAvailable: boolean;
  message: string;
}

export interface FootprintProjectedClusterRow {
  priceLevel: number;
  yPx: number;
  bidVolume: number;
  askVolume: number;
  unclassifiedVolume: number;
  delta: number;
  totalVolume: number;
  tradeCount: number;
  bidShare: number;
  askShare: number;
}

export interface FootprintCalculatedLevel extends FootprintClusterLevel {
  isPoc: boolean;
  isBidImbalance: boolean;
  isAskImbalance: boolean;
  bidIntensity: number;
  askIntensity: number;
  unclassifiedShare: number;
}

export interface FootprintCandleMetrics {
  candleOpenMs: number;
  tickStep: number;
  levels: FootprintCalculatedLevel[];
  totalBidVolume: number;
  totalAskVolume: number;
  totalUnclassifiedVolume: number;
  candleDelta: number;
  totalVolume: number;
  pocPriceLevel: number | null;
  maxSideVolume: number;
  buyImbalanceCount: number;
  sellImbalanceCount: number;
  hasGapOrIncomplete: boolean;
  hasUnclassified: boolean;
}

function roundQty(v: number): number {
  return Math.round(v * 1e10) / 1e10;
}

function decimalsOfStep(step: number): number {
  if (!Number.isFinite(step) || step <= 0) return 2;
  const s = step.toExponential();
  if (s.includes('e-')) {
    const [mantissa, expStr] = s.split('e-');
    const exp = parseInt(expStr, 10);
    const frac = mantissa.includes('.') ? mantissa.split('.')[1].replace(/0+$/, '').length : 0;
    return Math.min(10, Math.max(0, exp + frac));
  }
  const plain = String(step);
  const dot = plain.indexOf('.');
  return dot >= 0 ? Math.min(10, plain.length - dot - 1) : 0;
}

export function normalizeStepFloat(value: number, step: number): number {
  const decs = decimalsOfStep(step);
  const factor = Math.pow(10, decs);
  return Math.round(value * factor) / factor;
}

export function snapPriceToTickStep(price: number, tickStep: number): number {
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(tickStep) || tickStep <= 0) {
    return price;
  }
  const idx = Math.floor(price / tickStep + 1e-9);
  const snapped = idx * tickStep;
  return Math.max(tickStep, normalizeStepFloat(snapped, tickStep));
}

const AUTO_STEP_MULTIPLIERS = [
  1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000, 25000, 50000,
] as const;

export function resolveEffectiveTickStep(params: {
  baseTickSize: number;
  tickMultiplier: FootprintTickGroupingMode;
  blockSizeMode?: FootprintBlockSizeMode;
  manualBlockSize?: number;
  atrMultiplier?: number;
  atrPeriod?: number;
  candles?: readonly CanonicalCandle[];
  priceToCoordinate?: ((price: number) => number | null) | null;
  referencePrice?: number | null;
  minRowHeightPx?: number;
}): number {
  const base =
    Number.isFinite(params.baseTickSize) && params.baseTickSize > 0 ? params.baseTickSize : 0.01;
  const mode: FootprintBlockSizeMode = params.blockSizeMode ?? 'auto';

  if (mode === 'manual') {
    if (
      typeof params.manualBlockSize === 'number' &&
      Number.isFinite(params.manualBlockSize) &&
      params.manualBlockSize > 0
    ) {
      const snappedMult = Math.max(1, Math.round(params.manualBlockSize / base));
      return normalizeStepFloat(base * snappedMult, base);
    }
    if (typeof params.tickMultiplier === 'number' && params.tickMultiplier >= 1) {
      return normalizeStepFloat(base * params.tickMultiplier, base * params.tickMultiplier);
    }
    return base;
  }

  if (mode === 'atr') {
    const period = Math.max(2, Math.round(params.atrPeriod ?? 14));
    const mult =
      typeof params.atrMultiplier === 'number' && Number.isFinite(params.atrMultiplier) && params.atrMultiplier > 0
        ? params.atrMultiplier
        : 1;
    const atrVal =
      params.candles && params.candles.length >= period
        ? calculateWilderAtr(params.candles, period)
        : null;
    if (atrVal !== null && Number.isFinite(atrVal) && atrVal > 0) {
      const rawStep = atrVal * mult;
      const tickMult = Math.max(1, Math.round(rawStep / base));
      return normalizeStepFloat(base * tickMult, base);
    }
    // Fall back to zoom-adaptive step cleanly until enough candles exist for ATR(period)
  }

  if (mode === 'auto' && typeof params.tickMultiplier === 'number' && params.tickMultiplier >= 1) {
    return normalizeStepFloat(base * params.tickMultiplier, base * params.tickMultiplier);
  }
  const p2c = params.priceToCoordinate;
  const ref = params.referencePrice;
  const minH = params.minRowHeightPx ?? 14;
  if (!p2c || ref === null || ref === undefined || !Number.isFinite(ref) || ref <= 0) {
    return base;
  }
  const y0 = p2c(ref);
  if (y0 === null || !Number.isFinite(y0)) {
    return base;
  }
  for (const m of AUTO_STEP_MULTIPLIERS) {
    const candidate = normalizeStepFloat(base * m, base);
    const y1 = p2c(ref + candidate);
    if (y1 !== null && Number.isFinite(y1) && Math.abs(y1 - y0) >= minH) {
      return candidate;
    }
  }
  return normalizeStepFloat(base * 50000, base);
}

export function groupFootprintLevelsByTickStep(
  levels: readonly FootprintClusterLevel[],
  tickStep: number,
): FootprintClusterLevel[] {
  if (!levels.length) {
    return [];
  }
  const safeStep = Number.isFinite(tickStep) && tickStep > 0 ? tickStep : 0.01;
  const grouped = new Map<number, FootprintClusterLevel>();
  for (const lv of levels) {
    if (!Number.isFinite(lv.priceLevel) || lv.priceLevel <= 0) continue;
    const key = snapPriceToTickStep(lv.priceLevel, safeStep);
    const existing = grouped.get(key);
    const bid = Number.isFinite(lv.bidVolume) ? Math.max(0, lv.bidVolume) : 0;
    const ask = Number.isFinite(lv.askVolume) ? Math.max(0, lv.askVolume) : 0;
    const uncl = Number.isFinite(lv.unclassifiedVolume) ? Math.max(0, lv.unclassifiedVolume) : 0;
    if (!existing) {
      const nextBid = roundQty(bid);
      const nextAsk = roundQty(ask);
      const nextUncl = roundQty(uncl);
      grouped.set(key, {
        priceLevel: key,
        bidVolume: nextBid,
        askVolume: nextAsk,
        unclassifiedVolume: nextUncl,
        delta: roundQty(nextAsk - nextBid),
        totalVolume: roundQty(nextBid + nextAsk + nextUncl),
        tradeCount: lv.tradeCount ?? 0,
        unclassifiedTradeCount: lv.unclassifiedTradeCount ?? 0,
      });
    } else {
      existing.bidVolume = roundQty(existing.bidVolume + bid);
      existing.askVolume = roundQty(existing.askVolume + ask);
      existing.unclassifiedVolume = roundQty(existing.unclassifiedVolume + uncl);
      existing.delta = roundQty(existing.askVolume - existing.bidVolume);
      existing.totalVolume = roundQty(
        existing.bidVolume + existing.askVolume + existing.unclassifiedVolume,
      );
      existing.tradeCount += lv.tradeCount ?? 0;
      existing.unclassifiedTradeCount += lv.unclassifiedTradeCount ?? 0;
    }
  }
  return Array.from(grouped.values()).sort((a, b) => a.priceLevel - b.priceLevel);
}

/**
 * Diagonal Imbalance detection across adjacent price steps (`lower` at `p`, `upper` at `p + tickStep`):
 * - Ask (Buy) Imbalance at `upper`: `upper.askVolume >= threshold * lower.bidVolume`
 * - Bid (Sell) Imbalance at `lower`: `lower.bidVolume >= threshold * upper.askVolume`
 * Unclassified volume is NEVER treated as Bid or Ask imbalance.
 */
export function detectDiagonalImbalances(
  sortedLevels: readonly FootprintClusterLevel[],
  tickStep: number,
  ratioThreshold = 3.0,
  minVolume = 0,
): { bidImbalancePrices: Set<number>; askImbalancePrices: Set<number> } {
  const bidImbalancePrices = new Set<number>();
  const askImbalancePrices = new Set<number>();
  if (sortedLevels.length < 2 || !Number.isFinite(tickStep) || tickStep <= 0) {
    return { bidImbalancePrices, askImbalancePrices };
  }

  const ratio = Number.isFinite(ratioThreshold) && ratioThreshold >= 1.5 ? ratioThreshold : 3.0;
  const minVol = Number.isFinite(minVolume) && minVolume >= 0 ? minVolume : 0;
  const tol = tickStep * 1e-3;

  for (let i = 0; i < sortedLevels.length - 1; i++) {
    const lower = sortedLevels[i];
    const upper = sortedLevels[i + 1];
    if (Math.abs(upper.priceLevel - lower.priceLevel - tickStep) > tol) {
      continue;
    }
    if (
      upper.askVolume > 0 &&
      upper.askVolume >= minVol &&
      (lower.bidVolume > 0 ? upper.askVolume >= ratio * lower.bidVolume : true)
    ) {
      askImbalancePrices.add(upper.priceLevel);
    }
    if (
      lower.bidVolume > 0 &&
      lower.bidVolume >= minVol &&
      (upper.askVolume > 0 ? lower.bidVolume >= ratio * upper.askVolume : true)
    ) {
      bidImbalancePrices.add(lower.priceLevel);
    }
  }

  return { bidImbalancePrices, askImbalancePrices };
}

export function computeCandleOrderFlowMetrics(
  candle: FootprintCandle,
  options?: {
    tickStep?: number;
    imbalanceRatio?: number;
    imbalanceMinVolume?: number;
  },
): FootprintCandleMetrics {
  const tickStep =
    options?.tickStep && Number.isFinite(options.tickStep) && options.tickStep > 0
      ? options.tickStep
      : Number.isFinite(candle.tickSize) && candle.tickSize > 0
        ? candle.tickSize
        : 0.01;

  const grouped = groupFootprintLevelsByTickStep(candle.levels, tickStep);

  let totalBidVolume = 0;
  let totalAskVolume = 0;
  let totalUnclassifiedVolume = 0;
  let maxSideVolume = 0;
  let pocLevel: FootprintClusterLevel | null = null;

  for (const lv of grouped) {
    totalBidVolume += lv.bidVolume;
    totalAskVolume += lv.askVolume;
    totalUnclassifiedVolume += lv.unclassifiedVolume;
    if (lv.bidVolume > maxSideVolume) maxSideVolume = lv.bidVolume;
    if (lv.askVolume > maxSideVolume) maxSideVolume = lv.askVolume;

    if (lv.totalVolume > 0) {
      if (
        !pocLevel ||
        lv.totalVolume > pocLevel.totalVolume + 1e-12 ||
        (Math.abs(lv.totalVolume - pocLevel.totalVolume) <= 1e-12 &&
          (lv.tradeCount > pocLevel.tradeCount ||
            (lv.tradeCount === pocLevel.tradeCount && lv.priceLevel > pocLevel.priceLevel)))
      ) {
        pocLevel = lv;
      }
    }
  }

  const pocPriceLevel = pocLevel ? pocLevel.priceLevel : null;
  const { bidImbalancePrices, askImbalancePrices } = detectDiagonalImbalances(
    grouped,
    tickStep,
    options?.imbalanceRatio ?? 3.0,
    options?.imbalanceMinVolume ?? 0,
  );

  const calcLevels: FootprintCalculatedLevel[] = grouped.map((lv) => ({
    ...lv,
    isPoc: pocPriceLevel !== null && lv.priceLevel === pocPriceLevel,
    isBidImbalance: bidImbalancePrices.has(lv.priceLevel),
    isAskImbalance: askImbalancePrices.has(lv.priceLevel),
    bidIntensity: maxSideVolume > 0 ? Math.min(1, lv.bidVolume / maxSideVolume) : 0,
    askIntensity: maxSideVolume > 0 ? Math.min(1, lv.askVolume / maxSideVolume) : 0,
    unclassifiedShare: lv.totalVolume > 0 ? Math.min(1, lv.unclassifiedVolume / lv.totalVolume) : 0,
  }));

  totalBidVolume = roundQty(totalBidVolume);
  totalAskVolume = roundQty(totalAskVolume);
  totalUnclassifiedVolume = roundQty(totalUnclassifiedVolume);
  const candleDelta = roundQty(totalAskVolume - totalBidVolume);
  const totalVolume = roundQty(totalBidVolume + totalAskVolume + totalUnclassifiedVolume);

  return {
    candleOpenMs: candle.candleOpenMs,
    tickStep,
    levels: calcLevels,
    totalBidVolume,
    totalAskVolume,
    totalUnclassifiedVolume,
    candleDelta,
    totalVolume,
    pocPriceLevel,
    maxSideVolume,
    buyImbalanceCount: askImbalancePrices.size,
    sellImbalanceCount: bidImbalancePrices.size,
    hasGapOrIncomplete: Boolean(
      candle.hasMissingData ||
        !candle.isComplete ||
        candle.completenessStatus === 'PARTIAL_RECONNECT_GAP' ||
        candle.completenessStatus === 'RECENT_TRADES_ONLY' ||
        candle.completenessStatus === 'GAP_DETECTED' ||
        candle.completenessStatus === 'BACKFILL_UNAVAILABLE',
    ),
    hasUnclassified: totalUnclassifiedVolume > 0,
  };
}

/**
 * Deterministically merges a `live_footprint_update` event into a Map keyed by `candleOpenMs`
 * without duplicating candles or price levels, enforcing instrument/timeframe match and pruning old tail.
 */
export function mergeLiveFootprintUpdate(
  candleMap: Map<number, FootprintCandle>,
  event: FootprintLiveUpdateEvent,
  options?: {
    expectedInstrumentId?: string;
    expectedTimeframe?: string;
    maxCandles?: number;
  },
): boolean {
  if (
    options?.expectedInstrumentId &&
    event.instrumentId.trim().toUpperCase() !== options.expectedInstrumentId.trim().toUpperCase()
  ) {
    return false;
  }
  if (options?.expectedTimeframe && event.timeframe !== options.expectedTimeframe) {
    return false;
  }
  const incoming = event.candle;
  if (!incoming || !Number.isFinite(incoming.candleOpenMs)) {
    return false;
  }
  const openMs = incoming.candleOpenMs;
  const existing = candleMap.get(openMs);
  if (existing && (existing.updatedAtMs ?? 0) > (incoming.updatedAtMs ?? 0)) {
    return false;
  }

  // Deduplicate price levels cleanly in case upstream payload contains unsorted or repeated keys
  const levelsByPrice = new Map<number, FootprintClusterLevel>();
  for (const lv of incoming.levels ?? []) {
    if (!Number.isFinite(lv.priceLevel) || lv.priceLevel <= 0) continue;
    levelsByPrice.set(lv.priceLevel, { ...lv });
  }
  if (event.cluster && Number.isFinite(event.cluster.priceLevel) && event.cluster.priceLevel > 0) {
    if (!levelsByPrice.has(event.cluster.priceLevel)) {
      levelsByPrice.set(event.cluster.priceLevel, { ...event.cluster });
    }
  }
  const sortedLevels = Array.from(levelsByPrice.values()).sort(
    (a, b) => a.priceLevel - b.priceLevel,
  );

  candleMap.set(openMs, {
    ...incoming,
    levels: sortedLevels,
  });

  const maxCandles = options?.maxCandles ?? 500;
  if (candleMap.size > maxCandles) {
    const sortedKeys = Array.from(candleMap.keys()).sort((a, b) => a - b);
    const excess = sortedKeys.length - maxCandles;
    for (let i = 0; i < excess; i++) {
      candleMap.delete(sortedKeys[i]);
    }
  }

  return true;
}

export function formatFootprintVolume(val: number): string {
  if (!Number.isFinite(val) || Math.abs(val) < 1e-9) {
    return '0';
  }
  const abs = Math.abs(val);
  const sign = val < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 10_000) return `${sign}${(abs / 1_000).toFixed(1)}K`;
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(2)}K`;
  if (abs >= 100) return `${sign}${abs.toFixed(0)}`;
  if (abs >= 10) return `${sign}${abs.toFixed(1)}`;
  if (abs >= 1) return `${sign}${abs.toFixed(2)}`;
  if (abs >= 0.01) return `${sign}${abs.toFixed(3)}`;
  return `${sign}${abs.toFixed(4)}`;
}

/**
 * Compact numeric label for inside Volume Footprint cluster cells (omits trailing .0 for whole numbers >= 10).
 */
export function formatFootprintCellVolume(val: number): string {
  if (!Number.isFinite(val) || Math.abs(val) < 1e-9) {
    return '0';
  }
  const abs = Math.abs(val);
  if (abs >= 10 && Math.abs(abs - Math.round(abs)) < 0.05) {
    if (abs >= 1_000_000) return `${(abs / 1_000_000).toFixed(1)}M`;
    if (abs >= 10_000) return `${(abs / 1_000).toFixed(1)}K`;
    return String(Math.round(abs));
  }
  return formatFootprintVolume(val);
}

export function resolveFootprintAvailabilityState(params: {
  candles: readonly FootprintCandle[];
  availability?: FootprintAvailability | null;
  productType?: string;
  innerCandle?: boolean;
}): FootprintAvailabilityUiState {
  const { candles, availability, productType, innerCandle } = params;
  if (
    productType === 'FOREX' &&
    !innerCandle &&
    !candles.some((c) => c.provenance === '1M_OHLCV_ESTIMATED')
  ) {
    return {
      kind: 'UNSUPPORTED_INSTRUMENT',
      hasData: false,
      historicalAvailable: false,
      message:
        'Trade Footprint unavailable for Forex OTC quotes. Use Footprint (Inner Candle) for 1m-derived intra clusters.',
    };
  }
  if (!candles.length) {
    return {
      kind: 'UNAVAILABLE_EMPTY',
      hasData: false,
      historicalAvailable: false,
      message:
        availability?.historicalLimitation ||
        'No captured Footprint clusters yet. Live Footprint accumulates as executed trades arrive.',
    };
  }
  const hasReconnectGap = candles.some(
    (c) =>
      c.completenessStatus === 'PARTIAL_RECONNECT_GAP' ||
      c.completenessStatus === 'GAP_DETECTED' ||
      c.completenessStatus === 'BACKFILL_UNAVAILABLE',
  );
  if (hasReconnectGap) {
    return {
      kind: 'PARTIAL_GAP',
      hasData: true,
      historicalAvailable: Boolean(availability?.historicalFootprintAvailable),
      message:
        'Partial Footprint with WebSocket reconnect gap detected (missing intervals marked amber; older OHLCV has no reconstructible clusters).',
    };
  }
  const hasPartial = candles.some((c) => !c.isComplete || c.hasMissingData);
  return {
    kind: hasPartial ? 'PARTIAL_LIVE_ONLY' : 'READY',
    hasData: true,
    historicalAvailable: Boolean(availability?.historicalFootprintAvailable),
    message: hasPartial
      ? 'Live/recent Footprint captured (older OHLCV history has no reconstructible Bid/Ask clusters).'
      : 'Live Footprint clusters synchronized.',
  };
}

export function buildFootprintRenderRows(
  levels: readonly FootprintClusterLevel[],
  priceToCoordinate: (price: number) => number | null,
): FootprintProjectedClusterRow[] {
  if (!levels.length) {
    return [];
  }
  const rows: FootprintProjectedClusterRow[] = [];
  for (const lv of levels) {
    const y = priceToCoordinate(lv.priceLevel);
    if (y === null || !Number.isFinite(y)) {
      continue;
    }
    const denom = lv.bidVolume + lv.askVolume + lv.unclassifiedVolume;
    rows.push({
      priceLevel: lv.priceLevel,
      yPx: y,
      bidVolume: lv.bidVolume,
      askVolume: lv.askVolume,
      unclassifiedVolume: lv.unclassifiedVolume,
      delta: lv.delta,
      totalVolume: lv.totalVolume,
      tradeCount: lv.tradeCount,
      bidShare: denom > 0 ? lv.bidVolume / denom : 0,
      askShare: denom > 0 ? lv.askVolume / denom : 0,
    });
  }
  return rows;
}
