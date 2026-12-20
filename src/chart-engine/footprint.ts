/**
 * Footprint Chart Order-Flow Calculations, Tick Grouping, Imbalance Detection
 * & Rendering Projection Contract (Phase 6.2).
 *
 * Integrity Guarantees:
 * - Never fabricates Footprint cells from OHLCV candles.
 * - Keeps unclassified volume strictly isolated from Bid, Ask, and Imbalances.
 * - Preserves Spot (`BINANCE:SPOT:*`) vs Futures (`BINANCE:FUTURES:*`) isolation.
 */

import type {
  CanonicalCandle,
  ClusterSearchBarDirection,
  ClusterSearchLocation,
  ClusterSearchMatch,
  ClusterSearchMetric,
  FootprintAvailability,
  FootprintAuctionSignal,
  FootprintBlockSizeMode,
  FootprintCandle,
  FootprintClusterLevel,
  FootprintDisplaySettings,
  FootprintLiveUpdateEvent,
  FootprintScalingMode,
  FootprintStyleMode,
  FootprintTickGroupingMode,
  StackedImbalanceZone,
  NakedPocLine,
  UnfinishedBusinessLevel,
} from '../types/market';
import { calculateWilderAtr } from './renko';
import { isSameTimeframe } from '../utils/timeframe';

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
  styleMode: 'bid-ask',
  dataMode: 'all',
  clusterAlignment: 'right',
  blockSizeMode: 'auto',
  manualBlockSize: 0,
  atrMultiplier: 1,
  atrPeriod: 14,
  showBidAskCells: true,
  showDelta: true,
  highlightPoc: true,
  pocColor: '#FACC15',
  highlightImbalance: true,
  bidImbalanceColor: '#FF6B78',
  askImbalanceColor: '#22C55E',
  imbalanceRatio: 3.0,
  imbalanceMinVolume: 0,
  imbalanceMinDiff: 0,
  imbalanceMode: 'diagonal',
  imbalanceIgnoreZeroEdge: true,
  highlightStackedImbalance: true,
  stackedImbalanceMinLevels: 3,
  stackedBuyColor: '#089981',
  stackedSellColor: '#F23645',
  extendStackedZones: true,
  unmitigatedZonesOnly: false,
  showNakedPoc: true,
  nakedPocColor: '#F59E0B',
  stackedZoneOpacity: 0.25,
  showUnfinishedBusiness: true,
  unfinishedBusinessColor: '#A855F7',
  extendUnfinishedLines: true,
  unmitigatedUnfinishedOnly: true,
  showAbsorptionZones: true,
  absorptionColor: '#F97316',
  showExhaustionPrints: true,
  exhaustionColor: '#06B6D4',
  showSinglePrintNodes: true,
  tickMultiplier: 'auto',
  fontSize: 10,
  cellOpacity: 0.85,
  showUnclassifiedBadge: true,
  showCellColor: true,
  showVolumeHistogram: false,
  showValueArea: false,
  showClusterBorder: false,
  buyCellColor: '#089981',
  sellCellColor: '#F23645',
  showBarHeaderStats: true,
  showBarDelta: true,
  showBarTotalVolume: true,
  showBarCvd: true,
  showBarDeltaChange: true,
  showBarMaxMinDelta: true,
  showBarDeltaFinish: true,
  showBarBuySellPct: true,
  showBarTradeCount: false,
  showBarDeltaPct: true,
  showBarCotHighLow: true,
  barStatsFontSize: 10,
  barStatsPlacement: 'table',
  scalingMode: 'per-bar',
  minClusterVolumeFilter: 0,
  whaleClusterThreshold: 0,
  whaleClusterColor: '#F59E0B',
  clusterSearchEnabled: false,
  clusterSearchMetric: 'volume',
  clusterSearchMin: 0,
  clusterSearchMax: 0,
  clusterSearchLocation: 'any',
  clusterSearchBarDirection: 'any',
  clusterSearchColor: '#38BDF8',
  showClusterHoverInspector: true,
  autoLodEnabled: true,
});

/** True only for per-trade data classified with the exchange's aggressor flag. */
export function isExecutedTradeFootprint(candle: FootprintCandle): boolean {
  return (
    candle.isEstimated !== true &&
    (candle.provenance === 'LOCAL_DUCKDB_TRADES' || candle.provenance === 'LIVE_WS_TRADES') &&
    candle.aggressorClassification === 'EXCHANGE_MAKER_FLAG'
  );
}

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

  const styleMode: FootprintStyleMode =
    raw.styleMode === 'bid-ask' ||
    raw.styleMode === 'bid-ask-profile' ||
    raw.styleMode === 'volume' ||
    raw.styleMode === 'delta' ||
    raw.styleMode === 'volume-delta' ||
    raw.styleMode === 'trades' ||
    raw.styleMode === 'profile-bid-ask' ||
    raw.styleMode === 'delta-pct' ||
    raw.styleMode === 'bid-ask-delta'
      ? raw.styleMode
      : fallback.styleMode ?? 'bid-ask';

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

  const parseNonNeg = (val: unknown, fb: number): number => {
    if (val === null || val === undefined || val === '') return fb;
    const n = Number(val);
    return Number.isFinite(n) && n >= 0 ? n : fb;
  };
  const clusterSearchMin = parseNonNeg(raw.clusterSearchMin, fallback.clusterSearchMin ?? 0);
  const rawClusterSearchMax = parseNonNeg(raw.clusterSearchMax, fallback.clusterSearchMax ?? 0);
  const clusterSearchMax =
    rawClusterSearchMax > 0 && rawClusterSearchMax < clusterSearchMin
      ? clusterSearchMin
      : rawClusterSearchMax;

  return {
    styleMode,
    dataMode:
      raw.dataMode === 'executed-trades-only' || raw.dataMode === 'all'
        ? raw.dataMode
        : fallback.dataMode ?? 'all',
    blockSizeMode,
    manualBlockSize,
    atrMultiplier,
    atrPeriod,
    showBidAskCells:
      typeof raw.showBidAskCells === 'boolean' ? raw.showBidAskCells : fallback.showBidAskCells,
    showDelta: typeof raw.showDelta === 'boolean' ? raw.showDelta : fallback.showDelta,
    highlightPoc: typeof raw.highlightPoc === 'boolean' ? raw.highlightPoc : fallback.highlightPoc,
    pocColor: sanitizeHexColor(raw.pocColor, fallback.pocColor ?? '#FACC15'),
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
    imbalanceMinDiff: parseNonNeg(raw.imbalanceMinDiff, fallback.imbalanceMinDiff ?? 0),
    imbalanceMode:
      raw.imbalanceMode === 'horizontal' || raw.imbalanceMode === 'diagonal'
        ? raw.imbalanceMode
        : fallback.imbalanceMode ?? 'diagonal',
    imbalanceIgnoreZeroEdge:
      typeof raw.imbalanceIgnoreZeroEdge === 'boolean'
        ? raw.imbalanceIgnoreZeroEdge
        : fallback.imbalanceIgnoreZeroEdge ?? true,
    highlightStackedImbalance:
      typeof raw.highlightStackedImbalance === 'boolean'
        ? raw.highlightStackedImbalance
        : fallback.highlightStackedImbalance ?? true,
    stackedImbalanceMinLevels:
      Number.isFinite(Number(raw.stackedImbalanceMinLevels))
        ? Math.max(2, Math.min(10, Math.round(Number(raw.stackedImbalanceMinLevels))))
        : fallback.stackedImbalanceMinLevels ?? 3,
    stackedBuyColor: sanitizeHexColor(raw.stackedBuyColor, fallback.stackedBuyColor ?? '#089981'),
    stackedSellColor: sanitizeHexColor(raw.stackedSellColor, fallback.stackedSellColor ?? '#F23645'),
    extendStackedZones:
      typeof raw.extendStackedZones === 'boolean'
        ? raw.extendStackedZones
        : fallback.extendStackedZones ?? true,
    unmitigatedZonesOnly:
      typeof raw.unmitigatedZonesOnly === 'boolean'
        ? raw.unmitigatedZonesOnly
        : fallback.unmitigatedZonesOnly ?? false,
    showNakedPoc:
      typeof raw.showNakedPoc === 'boolean'
        ? raw.showNakedPoc
        : fallback.showNakedPoc ?? true,
    nakedPocColor: sanitizeHexColor(raw.nakedPocColor, fallback.nakedPocColor ?? '#F59E0B'),
    stackedZoneOpacity:
      Number.isFinite(Number(raw.stackedZoneOpacity))
        ? Math.max(0.05, Math.min(1, Math.round(Number(raw.stackedZoneOpacity) * 100) / 100))
        : fallback.stackedZoneOpacity ?? 0.25,
    showUnfinishedBusiness:
      typeof raw.showUnfinishedBusiness === 'boolean'
        ? raw.showUnfinishedBusiness
        : fallback.showUnfinishedBusiness ?? true,
    unfinishedBusinessColor: sanitizeHexColor(
      raw.unfinishedBusinessColor,
      fallback.unfinishedBusinessColor ?? '#A855F7',
    ),
    extendUnfinishedLines:
      typeof raw.extendUnfinishedLines === 'boolean'
        ? raw.extendUnfinishedLines
        : fallback.extendUnfinishedLines ?? true,
    unmitigatedUnfinishedOnly:
      typeof raw.unmitigatedUnfinishedOnly === 'boolean'
        ? raw.unmitigatedUnfinishedOnly
        : fallback.unmitigatedUnfinishedOnly ?? true,
    showAbsorptionZones:
      typeof raw.showAbsorptionZones === 'boolean'
        ? raw.showAbsorptionZones
        : fallback.showAbsorptionZones ?? true,
    absorptionColor: sanitizeHexColor(
      raw.absorptionColor,
      fallback.absorptionColor ?? '#F97316',
    ),
    showExhaustionPrints:
      typeof raw.showExhaustionPrints === 'boolean'
        ? raw.showExhaustionPrints
        : fallback.showExhaustionPrints ?? true,
    exhaustionColor: sanitizeHexColor(
      raw.exhaustionColor,
      fallback.exhaustionColor ?? '#06B6D4',
    ),
    showSinglePrintNodes:
      typeof raw.showSinglePrintNodes === 'boolean'
        ? raw.showSinglePrintNodes
        : fallback.showSinglePrintNodes ?? true,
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
    showValueArea:
      typeof raw.showValueArea === 'boolean'
        ? raw.showValueArea
        : fallback.showValueArea ?? false,
    showClusterBorder:
      typeof raw.showClusterBorder === 'boolean'
        ? raw.showClusterBorder
        : fallback.showClusterBorder ?? false,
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
    showBarMaxMinDelta:
      typeof raw.showBarMaxMinDelta === 'boolean'
        ? raw.showBarMaxMinDelta
        : fallback.showBarMaxMinDelta ?? true,
    showBarDeltaFinish:
      typeof raw.showBarDeltaFinish === 'boolean'
        ? raw.showBarDeltaFinish
        : fallback.showBarDeltaFinish ?? true,
    showBarBuySellPct:
      typeof raw.showBarBuySellPct === 'boolean'
        ? raw.showBarBuySellPct
        : fallback.showBarBuySellPct ?? true,
    showBarTradeCount:
      typeof raw.showBarTradeCount === 'boolean'
        ? raw.showBarTradeCount
        : fallback.showBarTradeCount ?? false,
    showBarDeltaPct:
      typeof raw.showBarDeltaPct === 'boolean'
        ? raw.showBarDeltaPct
        : fallback.showBarDeltaPct ?? true,
    barStatsFontSize:
      Number.isFinite(Number(raw.barStatsFontSize))
        ? Math.max(8, Math.min(16, Math.round(Number(raw.barStatsFontSize))))
        : fallback.barStatsFontSize ?? 10,
    barStatsPlacement:
      raw.barStatsPlacement === 'candle' || raw.barStatsPlacement === 'table'
        ? raw.barStatsPlacement
        : fallback.barStatsPlacement ?? 'table',
    showVolumeHistogram:
      typeof raw.showVolumeHistogram === 'boolean'
        ? raw.showVolumeHistogram
        : fallback.showVolumeHistogram ?? false,
    clusterAlignment:
      raw.clusterAlignment === 'left' ||
      raw.clusterAlignment === 'center' ||
      raw.clusterAlignment === 'right'
        ? raw.clusterAlignment
        : fallback.clusterAlignment ?? 'right',
    showBarCotHighLow:
      typeof raw.showBarCotHighLow === 'boolean'
        ? raw.showBarCotHighLow
        : fallback.showBarCotHighLow ?? true,
    scalingMode:
      raw.scalingMode === 'per-bar' || raw.scalingMode === 'visible-viewport'
        ? (raw.scalingMode as FootprintScalingMode)
        : fallback.scalingMode ?? 'per-bar',
    minClusterVolumeFilter: parseNonNeg(
      raw.minClusterVolumeFilter,
      fallback.minClusterVolumeFilter ?? 0,
    ),
    whaleClusterThreshold: parseNonNeg(
      raw.whaleClusterThreshold,
      fallback.whaleClusterThreshold ?? 0,
    ),
    whaleClusterColor: sanitizeHexColor(raw.whaleClusterColor, fallback.whaleClusterColor ?? '#F59E0B'),
    clusterSearchEnabled:
      typeof raw.clusterSearchEnabled === 'boolean'
        ? raw.clusterSearchEnabled
        : fallback.clusterSearchEnabled ?? false,
    clusterSearchMetric:
      raw.clusterSearchMetric === 'volume' ||
      raw.clusterSearchMetric === 'delta-abs' ||
      raw.clusterSearchMetric === 'delta-pos' ||
      raw.clusterSearchMetric === 'delta-neg' ||
      raw.clusterSearchMetric === 'bid' ||
      raw.clusterSearchMetric === 'ask' ||
      raw.clusterSearchMetric === 'trades' ||
      raw.clusterSearchMetric === 'imbalance'
        ? (raw.clusterSearchMetric as ClusterSearchMetric)
        : fallback.clusterSearchMetric ?? 'volume',
    clusterSearchMin,
    clusterSearchMax,
    clusterSearchLocation:
      raw.clusterSearchLocation === 'any' ||
      raw.clusterSearchLocation === 'body' ||
      raw.clusterSearchLocation === 'upper-wick' ||
      raw.clusterSearchLocation === 'lower-wick' ||
      raw.clusterSearchLocation === 'high-low'
        ? (raw.clusterSearchLocation as ClusterSearchLocation)
        : fallback.clusterSearchLocation ?? 'any',
    clusterSearchBarDirection:
      raw.clusterSearchBarDirection === 'any' ||
      raw.clusterSearchBarDirection === 'bullish' ||
      raw.clusterSearchBarDirection === 'bearish'
        ? (raw.clusterSearchBarDirection as ClusterSearchBarDirection)
        : fallback.clusterSearchBarDirection ?? 'any',
    clusterSearchColor: sanitizeHexColor(raw.clusterSearchColor, fallback.clusterSearchColor ?? '#38BDF8'),
    showClusterHoverInspector:
      typeof raw.showClusterHoverInspector === 'boolean'
        ? raw.showClusterHoverInspector
        : fallback.showClusterHoverInspector ?? true,
    autoLodEnabled:
      typeof raw.autoLodEnabled === 'boolean'
        ? raw.autoLodEnabled
        : fallback.autoLodEnabled ?? true,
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
  isStackedImbalance?: boolean;
  stackedSide?: 'BUY' | 'SELL';
  bidIntensity: number;
  askIntensity: number;
  unclassifiedShare: number;
}

export interface FootprintCandleMetrics {
  candleOpenMs: number;
  tickStep: number;
  levels: FootprintCalculatedLevel[];
  stackedImbalanceZones: StackedImbalanceZone[];
  unfinishedLevels: UnfinishedBusinessLevel[];
  auctionSignals: FootprintAuctionSignal[];
  totalBidVolume: number;
  totalAskVolume: number;
  totalUnclassifiedVolume: number;
  candleDelta: number;
  totalVolume: number;
  maxDelta: number;
  minDelta: number;
  /** ATAS Delta Finish (trapped-traders pullback from intra-bar extreme delta) */
  deltaFinish: number;
  isDeltaTrapped: boolean;
  buyPct: number;
  sellPct: number;
  deltaPct: number;
  tradeCount: number;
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

export function decimalsOfStep(step: number): number {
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
        ? calculateWilderAtr(params.candles, period, { alreadyValidated: true })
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
function resolveFootprintStep(
  sortedLevels: readonly FootprintClusterLevel[],
  tickStep: number,
): number {
  let minPositiveGap = Infinity;
  let positiveGapCount = 0;
  for (let i = 0; i < sortedLevels.length - 1; i++) {
    const gap = sortedLevels[i + 1].priceLevel - sortedLevels[i].priceLevel;
    if (gap > 1e-9) {
      positiveGapCount += 1;
      if (gap < minPositiveGap) {
        minPositiveGap = gap;
      }
    }
  }
  if (!Number.isFinite(tickStep) || tickStep <= 0) {
    return Number.isFinite(minPositiveGap) && minPositiveGap > 0 ? minPositiveGap : 0;
  }
  if (positiveGapCount > 0 && Number.isFinite(minPositiveGap)) {
    const ratioToTick = minPositiveGap / tickStep;
    const nearestMultiple = Math.round(ratioToTick);
    // Recognize uniformly stride-binned bars (e.g., prices spaced every 5x tickStep),
    // without letting a sparse single empty tick hole inflate 1x tickStep bars.
    if (nearestMultiple >= 2 && Math.abs(ratioToTick - nearestMultiple) <= 0.05) {
      const tol = minPositiveGap * 0.05;
      let uniformStrideMatches = 0;
      let allMultiplesOfStride = true;
      for (let i = 0; i < sortedLevels.length - 1; i++) {
        const gap = sortedLevels[i + 1].priceLevel - sortedLevels[i].priceLevel;
        if (gap <= 1e-9) continue;
        const mult = Math.round(gap / minPositiveGap);
        if (mult < 1 || Math.abs(gap - mult * minPositiveGap) > tol) {
          allMultiplesOfStride = false;
          break;
        }
        if (mult === 1) uniformStrideMatches += 1;
      }
      if (
        allMultiplesOfStride &&
        (uniformStrideMatches === positiveGapCount || uniformStrideMatches >= 2)
      ) {
        return minPositiveGap;
      }
    }
  }
  return tickStep;
}

export function detectDiagonalImbalances(
  sortedLevels: readonly FootprintClusterLevel[],
  tickStep: number,
  ratioThreshold = 3.0,
  minVolume = 0,
  options?: {
    mode?: 'diagonal' | 'horizontal';
    minDiff?: number;
    ignoreZeroEdge?: boolean;
  },
): { bidImbalancePrices: Set<number>; askImbalancePrices: Set<number> } {
  const bidImbalancePrices = new Set<number>();
  const askImbalancePrices = new Set<number>();
  const mode = options?.mode === 'horizontal' ? 'horizontal' : 'diagonal';
  const effectiveStep = resolveFootprintStep(sortedLevels, tickStep);
  if (
    sortedLevels.length < (mode === 'horizontal' ? 1 : 2) ||
    !Number.isFinite(effectiveStep) ||
    effectiveStep <= 0
  ) {
    return { bidImbalancePrices, askImbalancePrices };
  }

  const ratio = Number.isFinite(ratioThreshold) && ratioThreshold >= 1.5 ? ratioThreshold : 3.0;
  const minVol = Number.isFinite(minVolume) && minVolume >= 0 ? minVolume : 0;
  const minDiff =
    options?.minDiff !== undefined && Number.isFinite(options.minDiff) && options.minDiff > 0
      ? options.minDiff
      : 0;
  // Default safely to ignoring zero-opposite edges when no volume/diff gate is set;
  // preserve explicit `ignoreZeroEdge: false` opt-in with a meaningful-volume noise floor.
  const ignoreZeroEdge = options?.ignoreZeroEdge !== false;

  let zeroEdgeNoiseFloor = 0;
  if (!ignoreZeroEdge && minVol === 0 && minDiff === 0) {
    let sumSide = 0;
    let countSide = 0;
    let hasFractionalSide = false;
    for (let i = 0; i < sortedLevels.length; i++) {
      const lv = sortedLevels[i];
      if (lv.bidVolume > 0) {
        sumSide += lv.bidVolume;
        countSide += 1;
        if (lv.bidVolume < 1) hasFractionalSide = true;
      }
      if (lv.askVolume > 0) {
        sumSide += lv.askVolume;
        countSide += 1;
        if (lv.askVolume < 1) hasFractionalSide = true;
      }
    }
    const avgSide = countSide > 0 ? sumSide / countSide : 0;
    zeroEdgeNoiseFloor = hasFractionalSide ? avgSide * 0.25 : Math.max(ratio, avgSide * 0.25);
  }

  const passesImbalance = (dominant: number, opposite: number): boolean => {
    if (dominant <= 0 || dominant < minVol) return false;
    if (dominant - opposite < minDiff) return false;
    if (opposite <= 0) {
      if (ignoreZeroEdge) {
        return minVol > 0 || minDiff > 0;
      }
      if (minVol > 0 || minDiff > 0) {
        return true;
      }
      return dominant >= zeroEdgeNoiseFloor;
    }
    return dominant >= ratio * opposite;
  };

  if (mode === 'horizontal') {
    for (let i = 0; i < sortedLevels.length; i++) {
      const lv = sortedLevels[i];
      if (passesImbalance(lv.askVolume, lv.bidVolume)) {
        askImbalancePrices.add(lv.priceLevel);
      }
      if (passesImbalance(lv.bidVolume, lv.askVolume)) {
        bidImbalancePrices.add(lv.priceLevel);
      }
    }
    return { bidImbalancePrices, askImbalancePrices };
  }

  // Diagonal mode: keep adjacency strictly anchored to the bar's base tickStep
  // so sparse missing price levels cannot stretch effectiveStep across multi-tick gaps.
  const tol = effectiveStep * 0.05;

  for (let i = 0; i < sortedLevels.length - 1; i++) {
    const lower = sortedLevels[i];
    const upper = sortedLevels[i + 1];
    if (Math.abs(upper.priceLevel - lower.priceLevel - effectiveStep) > tol) {
      continue;
    }
    if (passesImbalance(upper.askVolume, lower.bidVolume)) {
      askImbalancePrices.add(upper.priceLevel);
    }
    if (passesImbalance(lower.bidVolume, upper.askVolume)) {
      bidImbalancePrices.add(lower.priceLevel);
    }
  }

  return { bidImbalancePrices, askImbalancePrices };
}

/**
 * Detects Stacked Imbalances (contiguous runs of >= minLevels consecutive prices with buy/sell diagonal imbalances).
 */
export function detectStackedImbalances(
  sortedLevels: readonly FootprintClusterLevel[],
  tickStep: number,
  imbalancePrices: Set<number>,
  side: 'BUY' | 'SELL',
  minLevels = 3,
  candleOpenMs = 0,
): StackedImbalanceZone[] {
  const zones: StackedImbalanceZone[] = [];
  const effectiveStep = resolveFootprintStep(sortedLevels, tickStep);
  if (sortedLevels.length < minLevels || !Number.isFinite(effectiveStep) || effectiveStep <= 0) {
    return zones;
  }

  const minCount = Math.max(2, Math.round(minLevels));
  const tol = effectiveStep * 0.05;
  let currentRun: number[] = [];

  for (let i = 0; i < sortedLevels.length; i++) {
    const lvl = sortedLevels[i];
    const hasImbalance = imbalancePrices.has(lvl.priceLevel);

    if (hasImbalance) {
      if (currentRun.length === 0) {
        currentRun.push(lvl.priceLevel);
      } else {
        const prevPrice = currentRun[currentRun.length - 1];
        if (Math.abs(lvl.priceLevel - prevPrice - effectiveStep) <= tol) {
          currentRun.push(lvl.priceLevel);
        } else {
          if (currentRun.length >= minCount) {
            zones.push({
              candleOpenMs,
              side,
              priceBottom: currentRun[0],
              priceTop: currentRun[currentRun.length - 1],
              levelsCount: currentRun.length,
              prices: [...currentRun],
            });
          }
          currentRun = [lvl.priceLevel];
        }
      }
    } else {
      if (currentRun.length >= minCount) {
        zones.push({
          candleOpenMs,
          side,
          priceBottom: currentRun[0],
          priceTop: currentRun[currentRun.length - 1],
          levelsCount: currentRun.length,
          prices: [...currentRun],
        });
      }
      currentRun = [];
    }
  }

  if (currentRun.length >= minCount) {
    zones.push({
      candleOpenMs,
      side,
      priceBottom: currentRun[0],
      priceTop: currentRun[currentRun.length - 1],
      levelsCount: currentRun.length,
      prices: [...currentRun],
    });
  }

  return zones;
}

/**
 * Detects Unfinished Business / Unfinished Auction at candle extremes:
 * - At candle HIGH (`sortedLevels[last]`): finished auction has `bidVolume === 0`. If both `bidVolume > 0` and `askVolume > 0`, it is an Unfinished Business HIGH.
 * - At candle LOW (`sortedLevels[0]`): finished auction has `askVolume === 0`. If both `bidVolume > 0` and `askVolume > 0`, it is an Unfinished Business LOW.
 */
export function detectUnfinishedBusiness(
  sortedLevels: readonly FootprintClusterLevel[],
  candleOpenMs = 0,
): UnfinishedBusinessLevel[] {
  if (sortedLevels.length < 2) return [];
  const out: UnfinishedBusinessLevel[] = [];
  const lowLv = sortedLevels[0];
  const highLv = sortedLevels[sortedLevels.length - 1];

  if (lowLv.bidVolume > 0 && lowLv.askVolume > 0) {
    out.push({
      candleOpenMs,
      extreme: 'LOW',
      price: lowLv.priceLevel,
      bidVolume: lowLv.bidVolume,
      askVolume: lowLv.askVolume,
    });
  }
  if (highLv.priceLevel !== lowLv.priceLevel && highLv.bidVolume > 0 && highLv.askVolume > 0) {
    out.push({
      candleOpenMs,
      extreme: 'HIGH',
      price: highLv.priceLevel,
      bidVolume: highLv.bidVolume,
      askVolume: highLv.askVolume,
    });
  }
  return out;
}

/**
 * Detects institutional Absorption (high-volume passive wall resisting follow-through at extremes),
 * Exhaustion Prints (sharp volume taper across >=3 extreme levels), and interior Single-Print LVNs.
 */
export function detectAuctionSignals(params: {
  sortedLevels: readonly FootprintClusterLevel[];
  totalVolume: number;
  candleDelta: number;
  candleOpenMs: number;
  isBearishClose?: boolean;
}): FootprintAuctionSignal[] {
  const { sortedLevels, totalVolume, candleDelta, candleOpenMs, isBearishClose } = params;
  const n = sortedLevels.length;
  if (n < 3 || totalVolume <= 0) return [];

  const avgVol = totalVolume / n;
  if (!Number.isFinite(avgVol) || avgVol <= 0) return [];

  const signals: FootprintAuctionSignal[] = [];
  const topQuartileStart = Math.max(1, Math.floor(n * 0.7));
  const botQuartileEnd = Math.min(n - 2, Math.floor(n * 0.3));
  const bearishBar = isBearishClose !== undefined ? isBearishClose : candleDelta <= 0;
  const bullishBar = isBearishClose !== undefined ? !isBearishClose : candleDelta >= 0;

  // 1. Absorption at Top (Heavy aggressive Ask hitting passive Sell Limit wall -> bar closes weak/bearish)
  let topAbsBest: FootprintClusterLevel | null = null;
  for (let i = topQuartileStart; i < n; i++) {
    const lv = sortedLevels[i];
    if (
      lv.totalVolume >= avgVol * 1.65 &&
      lv.askVolume > lv.bidVolume &&
      bearishBar &&
      (!topAbsBest || lv.totalVolume > topAbsBest.totalVolume)
    ) {
      topAbsBest = lv;
    }
  }
  if (topAbsBest) {
    signals.push({
      candleOpenMs,
      kind: 'ABSORPTION',
      side: 'SELL',
      priceLevel: topAbsBest.priceLevel,
      volume: topAbsBest.totalVolume,
      delta: topAbsBest.delta,
      ratio: roundQty(topAbsBest.totalVolume / avgVol),
      label: 'ABS',
    });
  }

  // 2. Absorption at Bottom (Heavy aggressive Bid hitting passive Buy Limit wall -> bar closes strong/bullish)
  let botAbsBest: FootprintClusterLevel | null = null;
  for (let i = 0; i <= botQuartileEnd; i++) {
    const lv = sortedLevels[i];
    if (
      lv.totalVolume >= avgVol * 1.65 &&
      lv.bidVolume > lv.askVolume &&
      bullishBar &&
      (!botAbsBest || lv.totalVolume > botAbsBest.totalVolume)
    ) {
      botAbsBest = lv;
    }
  }
  if (botAbsBest) {
    signals.push({
      candleOpenMs,
      kind: 'ABSORPTION',
      side: 'BUY',
      priceLevel: botAbsBest.priceLevel,
      volume: botAbsBest.totalVolume,
      delta: botAbsBest.delta,
      ratio: roundQty(botAbsBest.totalVolume / avgVol),
      label: 'ABS',
    });
  }

  // 3. Exhaustion Prints (monotonic tapering volume into candle High or Low across 3 extreme steps)
  const top0 = sortedLevels[n - 1];
  const top1 = sortedLevels[n - 2];
  const top2 = sortedLevels[n - 3];
  if (
    top0.totalVolume > 0 &&
    top1.totalVolume > top0.totalVolume &&
    top2.totalVolume > top1.totalVolume &&
    top2.totalVolume >= top0.totalVolume * 2.2
  ) {
    signals.push({
      candleOpenMs,
      kind: 'EXHAUSTION',
      side: 'SELL',
      priceLevel: top0.priceLevel,
      volume: top0.totalVolume,
      delta: top0.delta,
      ratio: roundQty(top2.totalVolume / top0.totalVolume),
      label: 'EXH',
    });
  }

  const bot0 = sortedLevels[0];
  const bot1 = sortedLevels[1];
  const bot2 = sortedLevels[2];
  if (
    bot0.totalVolume > 0 &&
    bot1.totalVolume > bot0.totalVolume &&
    bot2.totalVolume > bot1.totalVolume &&
    bot2.totalVolume >= bot0.totalVolume * 2.2
  ) {
    signals.push({
      candleOpenMs,
      kind: 'EXHAUSTION',
      side: 'BUY',
      priceLevel: bot0.priceLevel,
      volume: bot0.totalVolume,
      delta: bot0.delta,
      ratio: roundQty(bot2.totalVolume / bot0.totalVolume),
      label: 'EXH',
    });
  }

  // 4. Single-Print / Low-Volume Rejection Nodes (LVN) flanked by high-volume neighbors
  for (let i = 1; i < n - 1; i++) {
    const lv = sortedLevels[i];
    const prev = sortedLevels[i - 1];
    const next = sortedLevels[i + 1];
    if (
      lv.totalVolume > 0 &&
      lv.totalVolume <= avgVol * 0.28 &&
      prev.totalVolume >= avgVol * 0.85 &&
      next.totalVolume >= avgVol * 0.85
    ) {
      signals.push({
        candleOpenMs,
        kind: 'SINGLE_PRINT',
        side: lv.delta >= 0 ? 'BUY' : 'SELL',
        priceLevel: lv.priceLevel,
        volume: lv.totalVolume,
        delta: lv.delta,
        ratio: roundQty(lv.totalVolume / avgVol),
        label: 'LVN',
      });
    }
  }

  return signals;
}

/**
 * Evaluates whether stacked imbalance zones, Naked POCs, and Unfinished Business levels
 * are mitigated by subsequent price action.
 *
 * For a Buy Stacked Imbalance:
 * Zone is between [priceBottom, priceTop]. If a subsequent bar trades low <= priceTop,
 * the buying support has been tested/mitigated.
 *
 * For a Sell Stacked Imbalance:
 * Zone is between [priceBottom, priceTop]. If a subsequent bar trades high >= priceBottom,
 * the selling resistance has been tested/mitigated.
 *
 * For a Naked POC (nPOC):
 * If a subsequent bar covers the POC price level (low <= pocPrice && high >= pocPrice),
 * the naked POC has been tested/mitigated.
 *
 * For Unfinished Business (UB):
 * - HIGH: mitigated when a subsequent bar trades strictly higher (`bar.high > price + tol`).
 * - LOW: mitigated when a subsequent bar trades strictly lower (`bar.low < price - tol`).
 */
export function evaluateMitigationAndNakedPocs(params: {
  zones: StackedImbalanceZone[];
  pocs: Array<{ candleOpenMs: number; price: number; volume: number }>;
  unfinishedLevels?: UnfinishedBusinessLevel[];
  futureBars: readonly { openTimeMs: number; high: number; low: number }[];
  tickStep: number;
}): {
  zones: StackedImbalanceZone[];
  nakedPocs: NakedPocLine[];
  unfinishedLevels: UnfinishedBusinessLevel[];
} {
  // Fast check if futureBars is already sorted ascending (avoids O(N log N) copy+sort on 43k bars)
  let alreadySorted = true;
  for (let i = 1; i < params.futureBars.length; i++) {
    if (params.futureBars[i].openTimeMs < params.futureBars[i - 1].openTimeMs) {
      alreadySorted = false;
      break;
    }
  }
  const sortedBars = alreadySorted
    ? params.futureBars
    : [...params.futureBars].sort((a, b) => a.openTimeMs - b.openTimeMs);
  const nBars = sortedBars.length;
  const tol = params.tickStep * 0.1;

  // Build O(N) suffix min-low & max-high arrays for O(1) unmitigated short-circuiting
  const suffixMinLow = new Float64Array(nBars);
  const suffixMaxHigh = new Float64Array(nBars);
  if (nBars > 0) {
    suffixMinLow[nBars - 1] = sortedBars[nBars - 1].low;
    suffixMaxHigh[nBars - 1] = sortedBars[nBars - 1].high;
    for (let i = nBars - 2; i >= 0; i--) {
      const b = sortedBars[i];
      suffixMinLow[i] = b.low < suffixMinLow[i + 1] ? b.low : suffixMinLow[i + 1];
      suffixMaxHigh[i] = b.high > suffixMaxHigh[i + 1] ? b.high : suffixMaxHigh[i + 1];
    }
  }

  // O(log N) binary search for first index with openTimeMs > afterMs
  const findFirstAfter = (afterMs: number): number => {
    let lo = 0;
    let hi = nBars;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (sortedBars[mid].openTimeMs <= afterMs) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };

  // 1. Evaluate mitigation for each Stacked Imbalance Zone
  const evaluatedZones: StackedImbalanceZone[] = params.zones.map((zone) => {
    let mitigatedAtMs: number | null = null;
    let isMitigated = false;
    const startIdx = findFirstAfter(zone.candleOpenMs);

    if (startIdx < nBars) {
      if (zone.side === 'BUY') {
        const threshold = zone.priceTop + tol;
        if (suffixMinLow[startIdx] <= threshold) {
          for (let i = startIdx; i < nBars; i++) {
            if (sortedBars[i].low <= threshold) {
              mitigatedAtMs = sortedBars[i].openTimeMs;
              isMitigated = true;
              break;
            }
          }
        }
      } else {
        const threshold = zone.priceBottom - tol;
        if (suffixMaxHigh[startIdx] >= threshold) {
          for (let i = startIdx; i < nBars; i++) {
            if (sortedBars[i].high >= threshold) {
              mitigatedAtMs = sortedBars[i].openTimeMs;
              isMitigated = true;
              break;
            }
          }
        }
      }
    }

    return {
      ...zone,
      mitigatedAtMs,
      isMitigated,
    };
  });

  // 2. Evaluate mitigation for Naked POC lines
  const nakedPocs: NakedPocLine[] = params.pocs.map((poc) => {
    let mitigatedAtMs: number | null = null;
    let isMitigated = false;
    const startIdx = findFirstAfter(poc.candleOpenMs);

    if (startIdx < nBars) {
      const hiBound = poc.price + tol;
      const loBound = poc.price - tol;
      if (suffixMinLow[startIdx] <= hiBound && suffixMaxHigh[startIdx] >= loBound) {
        for (let i = startIdx; i < nBars; i++) {
          const bar = sortedBars[i];
          if (bar.low <= hiBound && bar.high >= loBound) {
            mitigatedAtMs = bar.openTimeMs;
            isMitigated = true;
            break;
          }
        }
      }
    }

    return {
      candleOpenMs: poc.candleOpenMs,
      price: poc.price,
      volume: poc.volume,
      mitigatedAtMs,
      isMitigated,
    };
  });

  // 3. Evaluate mitigation for Unfinished Business levels
  const unfinishedLevels: UnfinishedBusinessLevel[] = (params.unfinishedLevels ?? []).map((ub) => {
    let mitigatedAtMs: number | null = null;
    let isMitigated = false;
    const startIdx = findFirstAfter(ub.candleOpenMs);

    if (startIdx < nBars) {
      if (ub.extreme === 'HIGH') {
        const threshold = ub.price + tol;
        if (suffixMaxHigh[startIdx] > threshold) {
          for (let i = startIdx; i < nBars; i++) {
            if (sortedBars[i].high > threshold) {
              mitigatedAtMs = sortedBars[i].openTimeMs;
              isMitigated = true;
              break;
            }
          }
        }
      } else {
        const threshold = ub.price - tol;
        if (suffixMinLow[startIdx] < threshold) {
          for (let i = startIdx; i < nBars; i++) {
            if (sortedBars[i].low < threshold) {
              mitigatedAtMs = sortedBars[i].openTimeMs;
              isMitigated = true;
              break;
            }
          }
        }
      }
    }

    return {
      ...ub,
      mitigatedAtMs,
      isMitigated,
    };
  });

  return {
    zones: evaluatedZones,
    nakedPocs,
    unfinishedLevels,
  };
}

export function computeCandleOrderFlowMetrics(
  candle: FootprintCandle,
  options?: {
    tickStep?: number;
    imbalanceRatio?: number;
    imbalanceMinVolume?: number;
    imbalanceMinDiff?: number;
    imbalanceMode?: 'diagonal' | 'horizontal';
    imbalanceIgnoreZeroEdge?: boolean;
    highlightStackedImbalance?: boolean;
    stackedImbalanceMinLevels?: number;
    ohlcIsBearish?: boolean;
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
  let totalTradesFromLevels = 0;
  let pocLevel: FootprintClusterLevel | null = null;

  for (const lv of grouped) {
    totalBidVolume += lv.bidVolume;
    totalAskVolume += lv.askVolume;
    totalUnclassifiedVolume += lv.unclassifiedVolume;
    totalTradesFromLevels += lv.tradeCount ?? 0;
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
    {
      mode: options?.imbalanceMode,
      minDiff: options?.imbalanceMinDiff,
      ignoreZeroEdge: options?.imbalanceIgnoreZeroEdge,
    },
  );

  const minStackedLevels = options?.stackedImbalanceMinLevels ?? 3;
  const buyStackedZones = options?.highlightStackedImbalance !== false
    ? detectStackedImbalances(grouped, tickStep, askImbalancePrices, 'BUY', minStackedLevels, candle.candleOpenMs)
    : [];
  const sellStackedZones = options?.highlightStackedImbalance !== false
    ? detectStackedImbalances(grouped, tickStep, bidImbalancePrices, 'SELL', minStackedLevels, candle.candleOpenMs)
    : [];
  const stackedImbalanceZones = [...buyStackedZones, ...sellStackedZones];

  const stackedBuyPriceSet = new Set<number>(buyStackedZones.flatMap((z) => z.prices));
  const stackedSellPriceSet = new Set<number>(sellStackedZones.flatMap((z) => z.prices));

  const calcLevels: FootprintCalculatedLevel[] = grouped.map((lv) => {
    const isStackedBuy = stackedBuyPriceSet.has(lv.priceLevel);
    const isStackedSell = stackedSellPriceSet.has(lv.priceLevel);
    return {
      ...lv,
      isPoc: pocPriceLevel !== null && lv.priceLevel === pocPriceLevel,
      isBidImbalance: bidImbalancePrices.has(lv.priceLevel),
      isAskImbalance: askImbalancePrices.has(lv.priceLevel),
      isStackedImbalance: isStackedBuy || isStackedSell,
      stackedSide: isStackedBuy ? 'BUY' : (isStackedSell ? 'SELL' : undefined),
      bidIntensity: maxSideVolume > 0 ? Math.min(1, lv.bidVolume / maxSideVolume) : 0,
      askIntensity: maxSideVolume > 0 ? Math.min(1, lv.askVolume / maxSideVolume) : 0,
      unclassifiedShare: lv.totalVolume > 0 ? Math.min(1, lv.unclassifiedVolume / lv.totalVolume) : 0,
    };
  });

  totalBidVolume = roundQty(totalBidVolume);
  totalAskVolume = roundQty(totalAskVolume);
  totalUnclassifiedVolume = roundQty(totalUnclassifiedVolume);
  const candleDelta = roundQty(totalAskVolume - totalBidVolume);
  const totalVolume = roundQty(totalBidVolume + totalAskVolume + totalUnclassifiedVolume);

  // Intra-bar cumulative delta sweep excursion (low->high on bullish bar, high->low on bearish bar)
  const isBearish = options?.ohlcIsBearish ?? candleDelta < 0;
  const sweepLevels = isBearish ? [...grouped].reverse() : grouped;
  let runningExcursion = 0;
  let maxDelta = Math.max(0, candleDelta);
  let minDelta = Math.min(0, candleDelta);
  for (const lv of sweepLevels) {
    runningExcursion = roundQty(runningExcursion + lv.delta);
    if (runningExcursion > maxDelta) maxDelta = runningExcursion;
    if (runningExcursion < minDelta) minDelta = runningExcursion;
  }

  const classifiedVol = totalBidVolume + totalAskVolume;
  const buyPct = classifiedVol > 0 ? Math.round((totalAskVolume / classifiedVol) * 100) : 50;
  const sellPct = classifiedVol > 0 ? 100 - buyPct : 50;
  const deltaPct = totalVolume > 0 ? Math.round((candleDelta / totalVolume) * 100) : 0;
  const tradeCount = Math.max(candle.tradeCount ?? 0, totalTradesFromLevels);

  const unfinishedLevels = detectUnfinishedBusiness(grouped, candle.candleOpenMs);
  const auctionSignals = detectAuctionSignals({
    sortedLevels: grouped,
    totalVolume,
    candleDelta,
    candleOpenMs: candle.candleOpenMs,
    isBearishClose: options?.ohlcIsBearish,
  });

  // ATAS Delta Finish: pullback from intra-bar extreme delta (identifies trapped buyers/sellers)
  const deltaFinish =
    candleDelta > 0
      ? roundQty(candleDelta - maxDelta)
      : candleDelta < 0
        ? roundQty(candleDelta - minDelta)
        : Math.abs(minDelta) > Math.abs(maxDelta)
          ? roundQty(-minDelta)
          : roundQty(-maxDelta);
  const isDeltaTrapped = totalVolume > 0 && Math.abs(deltaFinish) >= totalVolume * 0.15;

  return {
    candleOpenMs: candle.candleOpenMs,
    tickStep,
    levels: calcLevels,
    stackedImbalanceZones,
    unfinishedLevels,
    auctionSignals,
    totalBidVolume,
    totalAskVolume,
    totalUnclassifiedVolume,
    candleDelta,
    totalVolume,
    maxDelta: roundQty(maxDelta),
    minDelta: roundQty(minDelta),
    deltaFinish,
    isDeltaTrapped,
    buyPct,
    sellPct,
    deltaPct,
    tradeCount,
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
        candle.completenessStatus === 'BACKFILL_UNAVAILABLE' ||
        candle.completenessStatus === 'DEGRADED_LOCAL_OVERFLOW' ||
        candle.completenessStatus === 'DEGRADED_UNKNOWN_ATTRIBUTION',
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
  if (options?.expectedTimeframe && !isSameTimeframe(event.timeframe, options.expectedTimeframe)) {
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

  // Deduplicate price levels cleanly in case upstream payload contains unsorted or repeated keys.
  // If an incremental delta-only event omits `incoming.levels`, preserve existing levels and apply `event.cluster`.
  // Also protect full intrabar/OHLCV candles from being wiped by tiny partial live trade slices.
  const levelsByPrice = new Map<number, FootprintClusterLevel>();
  const isEstimatedToRealUpgrade = Boolean(
    existing &&
      existing.isEstimated &&
      !incoming.isEstimated &&
      incoming.levels &&
      incoming.levels.length > 0 &&
      (incoming.isComplete ||
        incoming.levels.length >= 2 ||
        incoming.totalVolume >= existing.totalVolume * 0.25),
  );
  const isLegitimateRebin = Boolean(
    existing &&
      existing.tickSize > 0 &&
      incoming.tickSize > existing.tickSize * 1.45 &&
      incoming.totalVolume >= existing.totalVolume * 0.8 &&
      (incoming.levels.length >= 3 || incoming.isComplete),
  );
  const isAuthoritativeRealReplacement = Boolean(
    existing &&
      !incoming.isEstimated &&
      incoming.isComplete &&
      incoming.levels &&
      incoming.levels.length > 0 &&
      incoming.totalVolume >= existing.totalVolume * 0.8,
  );
  const isPartialIncoming = Boolean(
    existing &&
      !isEstimatedToRealUpgrade &&
      !isLegitimateRebin &&
      !isAuthoritativeRealReplacement &&
      existing.levels.length >= 3 &&
      incoming.levels &&
      incoming.levels.length > 0 &&
      ((incoming.levels.length < existing.levels.length && existing.totalVolume > incoming.totalVolume * 2) ||
        incoming.levels.length < Math.max(3, Math.floor(existing.levels.length * 0.5)) ||
        (existing.tickSize > 0 && incoming.tickSize > existing.tickSize * 1.45)),
  );
  const sourceLevels =
    incoming.levels && incoming.levels.length > 0 && !isPartialIncoming
      ? incoming.levels
      : existing?.levels ?? [];
  for (const lv of sourceLevels) {
    if (!Number.isFinite(lv.priceLevel) || lv.priceLevel <= 0) continue;
    levelsByPrice.set(lv.priceLevel, { ...lv });
  }
  let mergedAnyPartialLevel = false;
  if (isPartialIncoming && incoming.levels && existing) {
    const snapStep = existing.tickSize > 0 ? existing.tickSize : 0;
    const tickRatio =
      snapStep > 0 && incoming.tickSize > 0 ? Math.abs(incoming.tickSize - snapStep) / snapStep : 0;
    const sameGrid = tickRatio <= 0.05;
    if (sameGrid) {
      for (const lv of incoming.levels) {
        if (!Number.isFinite(lv.priceLevel) || lv.priceLevel <= 0) continue;
        const prevLv = levelsByPrice.get(lv.priceLevel);
        if (prevLv && prevLv.totalVolume > lv.totalVolume * 2) {
          // Never overwrite an established full-bar cluster level with a tiny partial tail slice
          continue;
        }
        levelsByPrice.set(lv.priceLevel, { ...lv });
        mergedAnyPartialLevel = true;
      }
    }
  }
  if (
    !isPartialIncoming &&
    event.cluster &&
    Number.isFinite(event.cluster.priceLevel) &&
    event.cluster.priceLevel > 0
  ) {
    if (!incoming.levels?.length || !levelsByPrice.has(event.cluster.priceLevel)) {
      levelsByPrice.set(event.cluster.priceLevel, { ...event.cluster });
    }
  }
  const sortedLevels = Array.from(levelsByPrice.values()).sort(
    (a, b) => a.priceLevel - b.priceLevel,
  );

  if (isPartialIncoming && existing) {
    let sumBid = 0;
    let sumAsk = 0;
    let sumUncl = 0;
    let sumTrades = 0;
    if (mergedAnyPartialLevel) {
      for (const lv of sortedLevels) {
        sumBid += lv.bidVolume;
        sumAsk += lv.askVolume;
        sumUncl += lv.unclassifiedVolume;
        sumTrades += lv.tradeCount;
      }
    }
    candleMap.set(openMs, {
      ...existing,
      tickSize: existing.tickSize,
      lastTradeMs: mergedAnyPartialLevel
        ? Math.max(existing.lastTradeMs ?? 0, incoming.lastTradeMs ?? 0)
        : existing.lastTradeMs,
      updatedAtMs: mergedAnyPartialLevel
        ? Math.max(existing.updatedAtMs ?? 0, incoming.updatedAtMs ?? 0)
        : existing.updatedAtMs,
      isComplete: mergedAnyPartialLevel
        ? existing.isComplete || incoming.isComplete
        : existing.isComplete,
      totalBidVolume: mergedAnyPartialLevel ? sumBid : existing.totalBidVolume,
      totalAskVolume: mergedAnyPartialLevel ? sumAsk : existing.totalAskVolume,
      totalUnclassifiedVolume: mergedAnyPartialLevel ? sumUncl : existing.totalUnclassifiedVolume,
      totalVolume: mergedAnyPartialLevel ? sumBid + sumAsk + sumUncl : existing.totalVolume,
      candleDelta: mergedAnyPartialLevel ? sumAsk - sumBid : existing.candleDelta,
      tradeCount: mergedAnyPartialLevel ? Math.max(existing.tradeCount, sumTrades) : existing.tradeCount,
      levels: sortedLevels,
    });
  } else {
    candleMap.set(openMs, {
      ...incoming,
      updatedAtMs: Math.max(existing?.updatedAtMs ?? 0, incoming.updatedAtMs ?? 0),
      levels: sortedLevels,
    });
  }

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

const footprintVolumeCache = new Map<number, string>();
const MAX_FP_VOL_CACHE = 4096;

export function formatFootprintVolume(val: number): string {
  if (!Number.isFinite(val) || Math.abs(val) < 1e-9) {
    return '0';
  }
  const cached = footprintVolumeCache.get(val);
  if (cached !== undefined) return cached;

  const abs = Math.abs(val);
  const sign = val < 0 ? '-' : '';
  let res: string;
  if (abs >= 1_000_000) res = `${sign}${(abs / 1_000_000).toFixed(2)}M`;
  else if (abs >= 10_000) res = `${sign}${(abs / 1_000).toFixed(1)}K`;
  else if (abs >= 1_000) res = `${sign}${(abs / 1_000).toFixed(2)}K`;
  else if (abs >= 100) res = `${sign}${abs.toFixed(0)}`;
  else if (abs >= 10) res = `${sign}${abs.toFixed(1)}`;
  else if (abs >= 1) res = `${sign}${abs.toFixed(2)}`;
  else if (abs >= 0.01) res = `${sign}${abs.toFixed(3)}`;
  else res = `${sign}${abs.toFixed(4)}`;

  if (footprintVolumeCache.size >= MAX_FP_VOL_CACHE) {
    const iter = footprintVolumeCache.keys();
    for (let i = 0; i < 512; i++) {
      const k = iter.next().value;
      if (k !== undefined) footprintVolumeCache.delete(k);
    }
  }
  footprintVolumeCache.set(val, res);
  return res;
}

const footprintCellVolumeCache = new Map<number, string>();
const MAX_FP_CELL_CACHE = 4096;

/**
 * Compact numeric label for inside Volume Footprint cluster cells (omits trailing .0 for whole numbers >= 10).
 */
export function formatFootprintCellVolume(val: number): string {
  if (!Number.isFinite(val) || Math.abs(val) < 1e-9) {
    return '0';
  }
  const cached = footprintCellVolumeCache.get(val);
  if (cached !== undefined) return cached;

  const sign = val < 0 ? '-' : '';
  const abs = Math.abs(val);
  let res: string;
  if (abs >= 10 && Math.abs(abs - Math.round(abs)) < 0.05) {
    if (abs >= 1_000_000) res = `${sign}${(abs / 1_000_000).toFixed(1)}M`;
    else if (abs >= 10_000) res = `${sign}${(abs / 1_000).toFixed(1)}K`;
    else res = `${sign}${Math.round(abs)}`;
  } else {
    res = formatFootprintVolume(val);
  }

  if (footprintCellVolumeCache.size >= MAX_FP_CELL_CACHE) {
    const iter = footprintCellVolumeCache.keys();
    for (let i = 0; i < 512; i++) {
      const k = iter.next().value;
      if (k !== undefined) footprintCellVolumeCache.delete(k);
    }
  }
  footprintCellVolumeCache.set(val, res);
  return res;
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
    !candles.some(
      (c) =>
        c.provenance === '1M_OHLCV_ESTIMATED' ||
        c.provenance === 'EXNESS_1S_INTRABAR' ||
        c.provenance === 'EXNESS_1S_INTRABAR_LIVE' ||
        c.provenance === 'EXNESS_REAL_INTRABAR' ||
        c.provenance === 'SWISS_ECN_TICKS' ||
        c.provenance === 'LIVE_WS_TRADES' ||
        c.provenance === 'HYBRID_REAL_AND_1S_INTRABAR' ||
        c.provenance === 'HYBRID_SWISS_ECN_INTRABAR' ||
        c.provenance === 'LOCAL_DUCKDB_TRADES' ||
        c.provenance === 'DERIVED_ORDERFLOW_BAR_FP' ||
        c.provenance === 'REAL_TICK_DERIVED_BAR_FP',
    )
  ) {
    return {
      kind: 'UNSUPPORTED_INSTRUMENT',
      hasData: false,
      historicalAvailable: false,
      message:
        'Trade Footprint unavailable for Forex OTC quotes. Use Footprint (Intrabar) for 1m-derived intra clusters.',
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

/**
 * ATAS-Grade Big Trades Micro-Window Iceberg Aggregation.
 *
 * Consecutive execution fills occurring within `windowMs` (default 250ms)
 * at the same price level with the same aggressor side ('BUY' or 'SELL')
 * represent fragmented iceberg/block executions. They are merged into a single
 * institutional Big Trade record with accumulated volume and fill counts.
 */
export interface RawTradeRecord {
  tradeId?: string;
  timestampMs?: number;
  price: number;
  quantity: number;
  aggressorSide?: string;
}

export interface AggregatedBigTrade {
  tradeId: string;
  timestamp: number;
  price: number;
  quantity: number;
  aggressorSide: 'BUY' | 'SELL';
  tradeCount: number;
}

export function aggregateMicroWindowTrades(
  trades: readonly RawTradeRecord[],
  windowMs = 250,
  maxPriceDiff = 0.5,
): AggregatedBigTrade[] {
  if (!trades || trades.length === 0) return [];

  // Sort chronologically
  const sorted = [...trades].sort((a, b) => (a.timestampMs || 0) - (b.timestampMs || 0));
  const aggregated: AggregatedBigTrade[] = [];

  for (const t of sorted) {
    if (!t.quantity || t.quantity <= 0) continue;
    const side = t.aggressorSide === 'BUY' || t.aggressorSide === 'SELL' ? t.aggressorSide : null;
    if (!side) continue;

    const tMs = t.timestampMs && t.timestampMs > 0 ? t.timestampMs : Date.now();
    const prev = aggregated.length > 0 ? aggregated[aggregated.length - 1] : null;

    if (
      prev &&
      prev.aggressorSide === side &&
      Math.abs(prev.price - t.price) <= Math.max(0.0000001, maxPriceDiff) &&
      Math.abs(tMs - prev.timestamp) <= windowMs
    ) {
      // Iceberg burst merge: same side, adjacent price, within micro window
      const totalQty = prev.quantity + t.quantity;
      prev.price = (prev.price * prev.quantity + t.price * t.quantity) / totalQty;
      prev.quantity = totalQty;
      prev.timestamp = Math.max(prev.timestamp, tMs);
      prev.tradeCount += 1;
      prev.tradeId = `${prev.tradeId}_m${prev.tradeCount}`;
    } else {
      aggregated.push({
        tradeId:
          t.tradeId && t.tradeId.trim().length > 0
            ? t.tradeId.trim()
            : `agg:${tMs}:${t.price.toFixed(4)}:${t.quantity.toFixed(4)}:${side}`,
        timestamp: tMs,
        price: t.price,
        quantity: t.quantity,
        aggressorSide: side,
        tradeCount: 1,
      });
    }
  }

  return aggregated;
}

/**
 * Computes ATAS-style Commitment of Traders (COT High / COT Low) per bar:
 * - `cotHigh`: net delta transacted in the upper half of the bar (`priceLevel >= midPrice`),
 *   revealing trapped buyers at highs (positive COT High on bearish bar) or breakout conviction.
 * - `cotLow`: net delta transacted in the lower half of the bar (`priceLevel < midPrice`),
 *   revealing trapped sellers at lows (negative COT Low on bullish bar) or breakdown conviction.
 * Always conserves `cotHigh + cotLow === totalBarDelta`.
 */
export function computeBarCotHighLow(
  levels: readonly FootprintClusterLevel[],
  high: number,
  low: number,
): { cotHigh: number; cotLow: number } {
  if (levels.length === 0) {
    return { cotHigh: 0, cotLow: 0 };
  }
  const midPrice = Number.isFinite(high) && Number.isFinite(low) && high > low
    ? (high + low) * 0.5
    : (levels[0].priceLevel + levels[levels.length - 1].priceLevel) * 0.5;

  let cotHigh = 0;
  let cotLow = 0;
  for (let i = 0; i < levels.length; i += 1) {
    const lv = levels[i];
    const d = lv.askVolume - lv.bidVolume;
    if (lv.priceLevel >= midPrice) {
      cotHigh += d;
    } else {
      cotLow += d;
    }
  }
  return { cotHigh, cotLow };
}

/**
 * ATAS Cluster Search Engine:
 * Evaluates every grouped price level inside a candle against custom institutional filters
 * (metric, min/max threshold, candle body/wick/extreme location, and bar direction).
 */
export function evaluateClusterSearchMatches(params: {
  candleOpenMs: number;
  levels: readonly FootprintClusterLevel[];
  effectiveTickStep: number;
  open: number;
  high: number;
  low: number;
  close: number;
  settings: FootprintDisplaySettings;
  imbalanceIndices?: { buyIndices: ReadonlySet<number>; sellIndices: ReadonlySet<number> };
  autoMinThreshold?: number;
}): Map<number, ClusterSearchMatch> {
  const matches = new Map<number, ClusterSearchMatch>();
  const { candleOpenMs, levels, effectiveTickStep, open, high, low, close, settings, imbalanceIndices, autoMinThreshold } = params;
  if (!settings.clusterSearchEnabled || levels.length === 0) {
    return matches;
  }

  const barDir = settings.clusterSearchBarDirection ?? 'any';
  const isBullBar = close >= open;
  if (barDir === 'bullish' && !isBullBar) return matches;
  if (barDir === 'bearish' && isBullBar) return matches;

  const metric: ClusterSearchMetric = settings.clusterSearchMetric ?? 'volume';
  const location: ClusterSearchLocation = settings.clusterSearchLocation ?? 'any';
  const configuredMin = settings.clusterSearchMin ?? 0;
  const effectiveMin = configuredMin > 0 ? configuredMin : Math.max(0, autoMinThreshold ?? 0);
  const effectiveMax = settings.clusterSearchMax && settings.clusterSearchMax > 0 ? settings.clusterSearchMax : Infinity;

  const bodyLow = Math.min(open, close);
  const bodyHigh = Math.max(open, close);
  const halfStep = Math.max(1e-9, effectiveTickStep * 0.55);

  // Determine candle min/max level prices for exact high-low location checks
  let maxLvPrice = -Infinity;
  let minLvPrice = Infinity;
  for (let i = 0; i < levels.length; i += 1) {
    const p = levels[i].priceLevel;
    if (p > maxLvPrice) maxLvPrice = p;
    if (p < minLvPrice) minLvPrice = p;
  }

  for (let i = 0; i < levels.length; i += 1) {
    const lv = levels[i];
    const p = lv.priceLevel;

    // 1. Location filter (evaluate against bin center so upper/lower wick edges are symmetric)
    const binMid = p + effectiveTickStep * 0.5;
    if (location === 'body') {
      if (binMid < bodyLow - halfStep * 0.5 || binMid > bodyHigh + halfStep * 0.5) continue;
    } else if (location === 'upper-wick') {
      if (binMid <= bodyHigh + 1e-9) continue;
    } else if (location === 'lower-wick') {
      if (binMid >= bodyLow - 1e-9) continue;
    } else if (location === 'high-low') {
      const atHigh = Math.abs(p - maxLvPrice) <= halfStep || Math.abs(binMid - high) <= halfStep;
      const atLow = Math.abs(p - minLvPrice) <= halfStep || Math.abs(binMid - low) <= halfStep;
      if (!atHigh && !atLow) continue;
    }

    // 2. Metric value & side
    let val = -Infinity;
    let side: 'BUY' | 'SELL' | 'NEUTRAL' = lv.delta > 0 ? 'BUY' : lv.delta < 0 ? 'SELL' : 'NEUTRAL';

    if (metric === 'volume') {
      val = lv.totalVolume;
    } else if (metric === 'delta-abs') {
      val = Math.abs(lv.delta);
    } else if (metric === 'delta-pos') {
      if (lv.delta <= 0) continue;
      val = lv.delta;
      side = 'BUY';
    } else if (metric === 'delta-neg') {
      if (lv.delta >= 0) continue;
      val = Math.abs(lv.delta);
      side = 'SELL';
    } else if (metric === 'bid') {
      val = lv.bidVolume;
      side = 'SELL';
    } else if (metric === 'ask') {
      val = lv.askVolume;
      side = 'BUY';
    } else if (metric === 'trades') {
      val = lv.tradeCount;
    } else if (metric === 'imbalance') {
      const isBuyImb = imbalanceIndices?.buyIndices.has(i) ?? false;
      const isSellImb = imbalanceIndices?.sellIndices.has(i) ?? false;
      if (!isBuyImb && !isSellImb) continue;
      val = lv.totalVolume;
      side = isBuyImb && !isSellImb ? 'BUY' : isSellImb && !isBuyImb ? 'SELL' : side;
    }

    if (!Number.isFinite(val) || val <= 0) continue;
    if (effectiveMin > 0 && val < effectiveMin) continue;
    if (val > effectiveMax) continue;

    matches.set(p, {
      candleOpenMs,
      priceLevel: p,
      metricValue: val,
      metric,
      side,
    });
  }

  return matches;
}

export interface FootprintProTemplate {
  id: string;
  name: string;
  description: string;
  builtIn?: boolean;
  patch: Partial<FootprintDisplaySettings>;
}

export const FOOTPRINT_PRO_TEMPLATES: readonly FootprintProTemplate[] = [
  {
    id: 'atas-classic',
    name: 'ATAS Classic',
    description: 'Bid×Ask cells + Diagonal 300% Stacked Imbalances + Naked POC',
    builtIn: true,
    patch: {
      styleMode: 'bid-ask',
      imbalanceMode: 'diagonal',
      imbalanceRatio: 3.0,
      highlightImbalance: true,
      highlightStackedImbalance: true,
      extendStackedZones: true,
      showNakedPoc: true,
      showValueArea: false,
      showBarDeltaFinish: true,
      autoLodEnabled: true,
    },
  },
  {
    id: 'pro-profile-bid-ask',
    name: 'Profile + Bid×Ask',
    description: 'ATAS #1 Split: Volume Profile left + Bid×Ask numbers right',
    builtIn: true,
    patch: {
      styleMode: 'profile-bid-ask',
      imbalanceMode: 'diagonal',
      imbalanceRatio: 3.0,
      highlightPoc: true,
      highlightImbalance: true,
      showValueArea: true,
      showBarDeltaFinish: true,
      autoLodEnabled: true,
    },
  },
  {
    id: 'motivewave-delta-pct',
    name: 'MW Delta %',
    description: 'MotiveWave Volume Imprint: Delta Dominance % heatmap ladder',
    builtIn: true,
    patch: {
      styleMode: 'delta-pct',
      imbalanceMode: 'horizontal',
      imbalanceRatio: 2.5,
      highlightPoc: true,
      showCellColor: true,
      showBarDeltaFinish: true,
      showBarDeltaPct: true,
      autoLodEnabled: true,
    },
  },
  {
    id: 'institutional-auction',
    name: 'Auction Pro',
    description: 'Bid×Ask + Delta Split, 70% VA rail, Absorption, Unfinished & Trap Δ',
    builtIn: true,
    patch: {
      styleMode: 'bid-ask-delta',
      imbalanceMode: 'diagonal',
      imbalanceRatio: 3.0,
      highlightPoc: true,
      showValueArea: true,
      showAbsorptionZones: true,
      showExhaustionPrints: true,
      showUnfinishedBusiness: true,
      extendUnfinishedLines: true,
      showBarDeltaFinish: true,
      autoLodEnabled: true,
    },
  },
];

const CUSTOM_TEMPLATES_STORAGE_KEY = 'insiderview_footprint_custom_templates_v1';
let inMemoryCustomTemplates: FootprintProTemplate[] = [];

function hashTemplateKey(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

export function loadCustomFootprintTemplates(): FootprintProTemplate[] {
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage?.getItem === 'function') {
      const raw = window.localStorage.getItem(CUSTOM_TEMPLATES_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          inMemoryCustomTemplates = parsed
            .filter(
              (t): t is FootprintProTemplate =>
                Boolean(
                  t &&
                    typeof t.id === 'string' &&
                    typeof t.name === 'string' &&
                    t.patch &&
                    typeof t.patch === 'object' &&
                    !Array.isArray(t.patch),
                ),
            )
            .map((t) => ({
              id: t.id,
              name: t.name.trim().slice(0, 32),
              description: typeof t.description === 'string' ? t.description : '',
              builtIn: false,
              patch: sanitizeFootprintSettings(t.patch, DEFAULT_FOOTPRINT_SETTINGS),
            }));
          return inMemoryCustomTemplates.slice();
        }
      }
    }
  } catch {
    // Fallback to in-memory cache when localStorage is unavailable
  }
  return inMemoryCustomTemplates.slice();
}

export function saveCustomFootprintTemplate(
  name: string,
  settings: FootprintDisplaySettings,
): FootprintProTemplate[] {
  const cleanName = name.trim().slice(0, 32);
  if (!cleanName) return loadCustomFootprintTemplates();
  const existing = loadCustomFootprintTemplates();
  const lowerName = cleanName.toLowerCase();
  const matched = existing.find((t) => t.name.trim().toLowerCase() === lowerName);
  const slug = lowerName.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const id = matched ? matched.id : `custom-${slug || 'preset'}-${hashTemplateKey(lowerName)}`;
  const sanitizedPatch = sanitizeFootprintSettings(settings, DEFAULT_FOOTPRINT_SETTINGS);
  const entry: FootprintProTemplate = {
    id,
    name: cleanName,
    description: `${sanitizedPatch.styleMode || 'bid-ask'} · ${sanitizedPatch.imbalanceMode || 'diagonal'} ${sanitizedPatch.imbalanceRatio}x`,
    builtIn: false,
    patch: sanitizedPatch,
  };
  const next = [...existing.filter((t) => t.id !== id), entry].slice(-12);
  inMemoryCustomTemplates = next;
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage?.setItem === 'function') {
      window.localStorage.setItem(CUSTOM_TEMPLATES_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // Ignore quota or unavailable storage errors
  }
  return next;
}

export function deleteCustomFootprintTemplate(id: string): FootprintProTemplate[] {
  const next = loadCustomFootprintTemplates().filter((t) => t.id !== id);
  inMemoryCustomTemplates = next;
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage?.setItem === 'function') {
      window.localStorage.setItem(CUSTOM_TEMPLATES_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // Ignore quota or unavailable storage errors
  }
  return next;
}
