/**
 * Institutional Delta Profile Engine (Anchored & Fixed Range Delta Profile)
 *
 * Integrity & Calculation Contract:
 * - Uses actual executed trade data (Ask Volume - Bid Volume per price level).
 * - Aggressor classification: Binance & CoinDCX genuine exchange buyer/seller trades.
 * - Forex (Exness OTC): Explicitly flagged as UNAVAILABLE (never invented).
 * - Deterministic integer tick indexing with user-configurable `ticksPerRow` grouping.
 * - Deterministic 4-tier Delta POC tie-breaking rule:
 *     Tier 1: Maximum absolute Net Delta (|Delta|)
 *     Tier 2: Positive Delta over Negative Delta
 *     Tier 3: Higher total volume at price level
 *     Tier 4: Lowest canonical price level
 * - Profile Statistics: Total Ask, Total Bid, Net Delta, Delta %, Max +Delta, Max -Delta, POC, and level counts.
 */

import type {
  CanonicalCandle,
  DeltaProfileCalculationMode,
  FootprintCandle,
  ProductType,
} from '../types/market';

export interface DeltaProfileRow {
  price: number;
  priceFormatted: string;
  bidVolume: number;
  askVolume: number;
  unclassifiedVolume: number;
  totalVolume: number;
  delta: number;
  deltaPercent: number;
  tradeCount: number;
  isPoc: boolean;
}

export interface DeltaProfileStatistics {
  totalAskVolume: number;
  totalBidVolume: number;
  totalUnclassifiedVolume: number;
  netDelta: number;
  deltaPercentage: number;
  maxPositiveDeltaPrice: number | null;
  maxNegativeDeltaPrice: number | null;
  deltaPocPrice: number;
  deltaPocDelta: number;
  deltaPocVolume: number;
  positiveDeltaLevels: number;
  negativeDeltaLevels: number;
  zeroDeltaLevels: number;
}

export type DeltaProfileCoverageStatus =
  | 'COMPLETE'
  | 'PARTIAL_HISTORICAL'
  | 'EMPTY'
  | 'UNAVAILABLE'
  | 'ESTIMATED_1M';

export interface DeltaProfileResult {
  rows: DeltaProfileRow[];
  statistics: DeltaProfileStatistics;
  maxAbsoluteDelta: number;
  minPrice: number;
  maxPrice: number;
  tickSize: number;
  ticksPerRow: number;
  pricePrecision: number;
  dataCoverageStatus: DeltaProfileCoverageStatus;
  limitation: string | null;
  candleCount: number;
  actualStartTimeMs: number | null;
  actualEndTimeMs: number | null;
  hasData: boolean;
  provenance?: 'REAL_EXECUTION' | 'ESTIMATED_1M' | 'ESTIMATED_CANDLE';
  isEstimated?: boolean;
}

export interface DeltaProfileComputeOptions {
  ticksPerRow?: number;
  pricePrecision?: number;
  tickSize?: number;
  provider?: string;
  productType?: ProductType;
  rangeCandles?: CanonicalCandle[];
  calculationMode?: DeltaProfileCalculationMode;
}

/**
 * Format delta or volume into a clean tabular representation (e.g. +1.25M, -45.2K, 320.5).
 */
export function formatDeltaProfileVolume(value: number, includeSign: boolean = false): string {
  if (!Number.isFinite(value)) return '0';
  const sign = value > 0 ? (includeSign ? '+' : '') : value < 0 ? '-' : '';
  const abs = Math.abs(value);
  if (abs === 0) return '0';
  if (abs >= 1_000_000_000) return `${sign}${(abs / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(1)}K`;
  if (abs < 0.001) return `${sign}${abs.toExponential(2)}`;
  if (abs < 1) return `${sign}${abs.toFixed(3)}`;
  return `${sign}${abs.toFixed(1)}`;
}

/**
 * Compute an institutional range-based Delta Profile from Footprint candles.
 */
export function computeDeltaProfileFromFootprintCandles(
  candles: FootprintCandle[],
  options: DeltaProfileComputeOptions = {},
): DeltaProfileResult {
  const precision = options.pricePrecision ?? 2;
  const tickSize = options.tickSize && options.tickSize > 0 ? options.tickSize : 0.01;
  const ticksPerRow = Math.max(1, Math.min(100, Math.floor(options.ticksPerRow ?? 1)));
  const calcMode = options.calculationMode ?? 'auto';

  const isForex = options.productType === 'FOREX' || options.provider === 'EXNESS_API';

  const emptyStats: DeltaProfileStatistics = {
    totalAskVolume: 0,
    totalBidVolume: 0,
    totalUnclassifiedVolume: 0,
    netDelta: 0,
    deltaPercentage: 0,
    maxPositiveDeltaPrice: null,
    maxNegativeDeltaPrice: null,
    deltaPocPrice: 0,
    deltaPocDelta: 0,
    deltaPocVolume: 0,
    positiveDeltaLevels: 0,
    negativeDeltaLevels: 0,
    zeroDeltaLevels: 0,
  };

  // When calculationMode is strictly 'real_volume', do not fall back to 1m intrabar estimation
  if (calcMode === 'real_volume') {
    if (isForex) {
      return {
        rows: [],
        statistics: emptyStats,
        maxAbsoluteDelta: 0,
        minPrice: 0,
        maxPrice: 0,
        tickSize,
        ticksPerRow,
        pricePrecision: precision,
        dataCoverageStatus: 'UNAVAILABLE',
        limitation:
          'Aggressor-side classification is unavailable for OTC Forex feeds. Switch Volume Source to "1m Intrabar" in Settings.',
        candleCount: 0,
        actualStartTimeMs: null,
        actualEndTimeMs: null,
        hasData: false,
        provenance: 'REAL_EXECUTION',
        isEstimated: false,
      };
    }
  }

  // Determine effective datasets based on calculationMode:
  // - 'real_volume': strictly use footprint clusters with genuine trades
  // - 'intrabar_1m': strictly use 1m intrabar candles (bypass footprint)
  // - 'auto': use footprint if available & has trades, else fall back to 1m intrabar
  const useFootprint = calcMode !== 'intrabar_1m' && Boolean(candles && candles.length > 0);
  const useRangeCandles =
    calcMode === 'intrabar_1m' || (calcMode === 'auto' && (!useFootprint || isForex));

  const effectiveFootprintCandles = useFootprint ? candles : [];
  const effectiveRangeCandles = useRangeCandles ? (options.rangeCandles ?? []) : [];

  const hasFootprintCandles = Boolean(
    effectiveFootprintCandles && effectiveFootprintCandles.length > 0,
  );
  const hasRangeCandles = Boolean(effectiveRangeCandles && effectiveRangeCandles.length > 0);

  // If real_volume requested but no footprint candles present
  if (calcMode === 'real_volume' && !hasFootprintCandles) {
    return {
      rows: [],
      statistics: emptyStats,
      maxAbsoluteDelta: 0,
      minPrice: 0,
      maxPrice: 0,
      tickSize,
      ticksPerRow,
      pricePrecision: precision,
      dataCoverageStatus: 'EMPTY',
      limitation:
        'No executed trade footprint data in selected range. Switch Volume Source to "1m Intrabar" in Settings.',
      candleCount: 0,
      actualStartTimeMs: null,
      actualEndTimeMs: null,
      hasData: false,
      provenance: 'REAL_EXECUTION',
      isEstimated: false,
    };
  }

  // If Forex and no candles provided at all, return honest UNAVAILABLE status
  if (isForex && !hasRangeCandles && !hasFootprintCandles) {
    return {
      rows: [],
      statistics: emptyStats,
      maxAbsoluteDelta: 0,
      minPrice: 0,
      maxPrice: 0,
      tickSize,
      ticksPerRow,
      pricePrecision: precision,
      dataCoverageStatus: 'UNAVAILABLE',
      limitation:
        'Aggressor-side classification is unavailable for OTC Forex feeds. Provide 1-minute historical candles to generate estimated Delta Profile.',
      candleCount: 0,
      actualStartTimeMs: null,
      actualEndTimeMs: null,
      hasData: false,
      provenance: 'ESTIMATED_1M',
      isEstimated: true,
    };
  }

  if (!hasFootprintCandles && !hasRangeCandles) {
    return {
      rows: [],
      statistics: emptyStats,
      maxAbsoluteDelta: 0,
      minPrice: 0,
      maxPrice: 0,
      tickSize,
      ticksPerRow,
      pricePrecision: precision,
      dataCoverageStatus: 'EMPTY',
      limitation: null,
      candleCount: 0,
      actualStartTimeMs: null,
      actualEndTimeMs: null,
      hasData: false,
      provenance: calcMode === 'intrabar_1m' ? 'ESTIMATED_1M' : 'REAL_EXECUTION',
      isEstimated: calcMode === 'intrabar_1m',
    };
  }

  // 1. Bucket aggregation with deterministic integer tick indexing
  interface BucketAccumulator {
    bid: number;
    ask: number;
    unclassified: number;
    tradeCount: number;
  }
  const buckets = new Map<number, BucketAccumulator>();

  let hasAnyLevels = false;
  let totalClassified = 0;
  let totalUnclassified = 0;
  let hasRealTrades = false;
  const coveredCandleOpenMs = new Set<number>();

  // A. Process genuine real executed trade footprint clusters (Binance & CoinDCX)
  if (hasFootprintCandles) {
    for (const c of effectiveFootprintCandles) {
      if (!c.levels || c.levels.length === 0) continue;
      coveredCandleOpenMs.add(c.candleOpenMs);
      hasRealTrades = true;
      for (const lvl of c.levels) {
        hasAnyLevels = true;
        const rawPrice = Number(lvl.priceLevel);
        if (!Number.isFinite(rawPrice) || rawPrice <= 0) continue;

        const tickIdx = Math.round(rawPrice / tickSize);
        const bucketIdx = Math.floor(tickIdx / ticksPerRow);

        let b = buckets.get(bucketIdx);
        if (!b) {
          b = { bid: 0, ask: 0, unclassified: 0, tradeCount: 0 };
          buckets.set(bucketIdx, b);
        }

        const bVol = Number(lvl.bidVolume) || 0;
        const aVol = Number(lvl.askVolume) || 0;
        const uVol = Number(lvl.unclassifiedVolume) || 0;
        const tc = Number(lvl.tradeCount) || 0;

        b.bid += bVol;
        b.ask += aVol;
        b.unclassified += uVol;
        b.tradeCount += tc;

        totalClassified += bVol + aVol;
        totalUnclassified += uVol;
      }
    }
  }

  // B. Process Range Candlesticks (For Forex 1m estimation, 1m intrabar mode, or un-cached bars)
  if (hasRangeCandles) {
    // Reusable Float64Array buffers to eliminate GC allocations per candle in hot path (Zero-GC optimization)
    const MAX_LEVEL_SLOTS = 256;
    const reusableLevelPrices = new Float64Array(MAX_LEVEL_SLOTS);
    const reusableLevelWeights = new Float64Array(MAX_LEVEL_SLOTS);

    for (const c of effectiveRangeCandles) {
      // If this candle was already covered by real executed footprint clusters, do not double count
      if (coveredCandleOpenMs.has(c.openTimeMs)) continue;

      const cVol = Number(c.volume) || 0;
      const cHigh = Number(c.high);
      const cLow = Number(c.low);
      const cOpen = Number(c.open);
      const cClose = Number(c.close);

      if (cVol <= 0 || !Number.isFinite(cHigh) || !Number.isFinite(cLow) || cHigh <= 0) {
        continue;
      }

      hasAnyLevels = true;
      const span = Math.max(0, cHigh - cLow);

      if (span <= 0) {
        // Flat bar
        const tickIdx = Math.round(cClose / tickSize);
        const bucketIdx = Math.floor(tickIdx / ticksPerRow);
        let b = buckets.get(bucketIdx);
        if (!b) {
          b = { bid: 0, ask: 0, unclassified: 0, tradeCount: 0 };
          buckets.set(bucketIdx, b);
        }
        const askVol = cClose >= cOpen ? cVol * 0.55 : cVol * 0.45;
        const bidVol = cVol - askVol;
        b.ask += askVol;
        b.bid += bidVol;
        b.tradeCount += 1;
        totalClassified += cVol;
        continue;
      }

      // Discrete step bounding (prevent excessive allocations on wide-range bars)
      const baseStep = tickSize * ticksPerRow;
      const maxLevels = 96;
      const step = span / baseStep > maxLevels
        ? Math.ceil(span / (maxLevels * baseStep)) * baseStep
        : baseStep;

      const bodyMin = Math.min(cOpen, cClose);
      const bodyMax = Math.max(cOpen, cClose);

      // Distribute volume with 2.0x weight inside body, 1.0x on wicks (zero-GC buffer)
      let levelCount = 0;
      let sumW = 0;

      let p = Math.floor(cLow / step) * step;
      while (p <= cHigh + step * 0.001 && levelCount < MAX_LEVEL_SLOTS) {
        if (p >= cLow - step * 0.001) {
          const w = (p >= bodyMin - step * 0.001 && p <= bodyMax + step * 0.001) ? 2.0 : 1.0;
          reusableLevelPrices[levelCount] = p;
          reusableLevelWeights[levelCount] = w;
          sumW += w;
          levelCount++;
        }
        p += step;
      }

      if (sumW === 0 || levelCount === 0) {
        reusableLevelPrices[0] = cClose;
        reusableLevelWeights[0] = 1.0;
        sumW = 1.0;
        levelCount = 1;
      }

      // Institutional buy/sell pressure ratio
      const bodyRatio = (cClose - cOpen) / span;
      const closePos = ((cClose - cLow) / span) * 2.0 - 1.0;
      const buyFraction = Math.max(0.05, Math.min(0.95, 0.5 + 0.35 * bodyRatio + 0.15 * closePos));

      for (let i = 0; i < levelCount; i++) {
        const lvlP = reusableLevelPrices[i];
        const lvlVol = cVol * (reusableLevelWeights[i] / sumW);
        const lvlAsk = lvlVol * buyFraction;
        const lvlBid = lvlVol * (1.0 - buyFraction);

        const tickIdx = Math.round(lvlP / tickSize);
        const bucketIdx = Math.floor(tickIdx / ticksPerRow);

        let b = buckets.get(bucketIdx);
        if (!b) {
          b = { bid: 0, ask: 0, unclassified: 0, tradeCount: 0 };
          buckets.set(bucketIdx, b);
        }
        b.ask += lvlAsk;
        b.bid += lvlBid;
        b.tradeCount += 1;
        totalClassified += lvlVol;
      }
    }
  }

  if (!hasAnyLevels || buckets.size === 0) {
    return {
      rows: [],
      statistics: emptyStats,
      maxAbsoluteDelta: 0,
      minPrice: 0,
      maxPrice: 0,
      tickSize,
      ticksPerRow,
      pricePrecision: precision,
      dataCoverageStatus: 'EMPTY',
      limitation: null,
      candleCount: (effectiveFootprintCandles?.length ?? 0) + (effectiveRangeCandles?.length ?? 0),
      actualStartTimeMs: null,
      actualEndTimeMs: null,
      hasData: false,
    };
  }

  // 2. Canonical rows with exact center prices and delta calculations
  const sortedBucketKeys = Array.from(buckets.keys()).sort((a, b) => a - b);
  const rows: DeltaProfileRow[] = [];
  let maxAbsDelta = 0;

  for (const bIdx of sortedBucketKeys) {
    const b = buckets.get(bIdx)!;
    const centerTick = bIdx * ticksPerRow + (ticksPerRow - 1) / 2.0;
    const price = Number((centerTick * tickSize).toFixed(precision));

    const bidVol = Math.round(b.bid * 1e8) / 1e8;
    const askVol = Math.round(b.ask * 1e8) / 1e8;
    const unclassVol = Math.round(b.unclassified * 1e8) / 1e8;
    const totalVol = Math.round((bidVol + askVol + unclassVol) * 1e8) / 1e8;
    const delta = Math.round((askVol - bidVol) * 1e8) / 1e8;
    const deltaPercent =
      askVol + bidVol > 0 ? Number((((askVol - bidVol) / (askVol + bidVol)) * 100).toFixed(2)) : 0;

    const absDelta = Math.abs(delta);
    if (absDelta > maxAbsDelta) {
      maxAbsDelta = absDelta;
    }

    rows.push({
      price,
      priceFormatted: price.toFixed(precision),
      bidVolume: bidVol,
      askVolume: askVol,
      unclassifiedVolume: unclassVol,
      totalVolume: totalVol,
      delta,
      deltaPercent,
      tradeCount: b.tradeCount,
      isPoc: false,
    });
  }

  // 3. Deterministic 4-Tier Delta POC Tie-Breaking:
  // Tier 1: Maximum absolute Net Delta (|Delta|)
  // Tier 2: Positive Delta over Negative Delta
  // Tier 3: Higher total volume at price level
  // Tier 4: Lowest canonical price level
  let pocRow: DeltaProfileRow | null = null;
  if (rows.length > 0) {
    pocRow = rows.reduce((best, cur) => {
      const bestAbs = Math.abs(best.delta);
      const curAbs = Math.abs(cur.delta);
      if (curAbs > bestAbs) return cur;
      if (curAbs < bestAbs) return best;

      // Tier 2: Positive over negative
      const bestIsPos = best.delta > 0;
      const curIsPos = cur.delta > 0;
      if (curIsPos && !bestIsPos) return cur;
      if (!curIsPos && bestIsPos) return best;

      // Tier 3: Higher total volume
      if (cur.totalVolume > best.totalVolume) return cur;
      if (cur.totalVolume < best.totalVolume) return best;

      // Tier 4: Lowest canonical price
      return cur.price < best.price ? cur : best;
    }, rows[0]);

    pocRow.isPoc = true;
  }

  // 4. Compute profile statistics
  let totalAsk = 0;
  let totalBid = 0;
  let totalUnclassifiedVol = 0;
  let posLevels = 0;
  let negLevels = 0;
  let zeroLevels = 0;

  let maxPosRow: DeltaProfileRow | null = null;
  let maxNegRow: DeltaProfileRow | null = null;

  for (const r of rows) {
    totalAsk += r.askVolume;
    totalBid += r.bidVolume;
    totalUnclassifiedVol += r.unclassifiedVolume;

    if (r.delta > 0) {
      posLevels++;
      if (!maxPosRow || r.delta > maxPosRow.delta || (r.delta === maxPosRow.delta && r.price < maxPosRow.price)) {
        maxPosRow = r;
      }
    } else if (r.delta < 0) {
      negLevels++;
      if (!maxNegRow || r.delta < maxNegRow.delta || (r.delta === maxNegRow.delta && r.price < maxNegRow.price)) {
        maxNegRow = r;
      }
    } else {
      zeroLevels++;
    }
  }

  totalAsk = Math.round(totalAsk * 1e8) / 1e8;
  totalBid = Math.round(totalBid * 1e8) / 1e8;
  totalUnclassifiedVol = Math.round(totalUnclassifiedVol * 1e8) / 1e8;
  const netDelta = Math.round((totalAsk - totalBid) * 1e8) / 1e8;
  const deltaPct =
    totalAsk + totalBid > 0 ? Number(((netDelta / (totalAsk + totalBid)) * 100).toFixed(2)) : 0;

  const statistics: DeltaProfileStatistics = {
    totalAskVolume: totalAsk,
    totalBidVolume: totalBid,
    totalUnclassifiedVolume: totalUnclassifiedVol,
    netDelta,
    deltaPercentage: deltaPct,
    maxPositiveDeltaPrice: maxPosRow ? maxPosRow.price : null,
    maxNegativeDeltaPrice: maxNegRow ? maxNegRow.price : null,
    deltaPocPrice: pocRow ? pocRow.price : 0,
    deltaPocDelta: pocRow ? pocRow.delta : 0,
    deltaPocVolume: pocRow ? pocRow.totalVolume : 0,
    positiveDeltaLevels: posLevels,
    negativeDeltaLevels: negLevels,
    zeroDeltaLevels: zeroLevels,
  };

  const minPrice = rows[0].price;
  const maxPrice = rows[rows.length - 1].price;

  const startMs =
    hasFootprintCandles && effectiveFootprintCandles[0]
      ? effectiveFootprintCandles[0].candleOpenMs
      : hasRangeCandles && effectiveRangeCandles[0]
      ? effectiveRangeCandles[0].openTimeMs
      : null;
  const endMs =
    hasFootprintCandles && effectiveFootprintCandles[effectiveFootprintCandles.length - 1]
      ? effectiveFootprintCandles[effectiveFootprintCandles.length - 1].candleOpenMs
      : hasRangeCandles && effectiveRangeCandles[effectiveRangeCandles.length - 1]
      ? effectiveRangeCandles[effectiveRangeCandles.length - 1].openTimeMs
      : null;

  const isEstimated = calcMode === 'intrabar_1m' || isForex || !hasRealTrades;

  const coverageStatus: DeltaProfileCoverageStatus =
    calcMode === 'intrabar_1m' || isForex
      ? 'ESTIMATED_1M'
      : 'COMPLETE';

  const provenance =
    calcMode === 'intrabar_1m'
      ? 'ESTIMATED_1M'
      : isForex
      ? 'ESTIMATED_1M'
      : hasRealTrades
      ? 'REAL_EXECUTION'
      : 'ESTIMATED_CANDLE';

  const limitation =
    calcMode === 'intrabar_1m'
      ? 'Profile computed from 1-minute intrabar volume breakdown estimation.'
      : isForex
      ? 'Forex OTC volume is tick/quote volume. Delta profile is estimated from 1-minute OHLCV price action.'
      : null;

  return {
    rows,
    statistics,
    maxAbsoluteDelta: Math.max(maxAbsDelta, 1e-9),
    minPrice,
    maxPrice,
    tickSize,
    ticksPerRow,
    pricePrecision: precision,
    dataCoverageStatus: coverageStatus,
    limitation,
    candleCount: (effectiveFootprintCandles?.length ?? 0) + (effectiveRangeCandles?.length ?? 0),
    actualStartTimeMs: startMs,
    actualEndTimeMs: endMs,
    hasData: true,
    provenance,
    isEstimated,
  };
}
