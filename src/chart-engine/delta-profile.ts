/**
 * Institutional Quantitative Delta Profile Engine
 * (Visible Range, Session, Periodic, Anchored & Fixed Range Delta Profile)
 *
 * Advanced Mathematical & Microstructure Formulas Implemented:
 * 1. Hybrid Executed Trade + Asymmetric Gaussian/Rejection-Wick Intrabar Kernel:
 *    - Exact conservation of volume & net bar delta: Σ V_i = V_bar, Σ Δ_i = Δ_bar.
 *    - Models time-at-price Gaussian acceptance inside candle body [min(O,C), max(O,C)]
 *      and passive limit absorption / exhaustion skew across upper & lower rejection wicks.
 * 2. Cross-Level Z-Score & Robust Huber/Iglewicz-Hoaglin MAD Z-Score:
 *    - Z_i = (Δ_i - μ_Δ) / σ_Δ
 *    - Z_MAD,i = 0.67448975 * (Δ_i - median(Δ)) / median(|Δ - median(Δ)|)
 *    - Flags Institutional Climax / Whale Anomaly levels (|Z_i| >= zScoreThreshold).
 * 3. ATAS Diagonal Bid-Ask Orderflow Imbalance & Stacked Imbalance Zones:
 *    - Ask Imbalance at level i: A_i / max(B_{i-1}, ε) >= imbalanceRatio
 *    - Bid Imbalance at level i: B_i / max(A_{i+1}, ε) >= imbalanceRatio
 *    - Contiguous >= 3 diagonal imbalances => Stacked Institutional Support/Resistance Zone.
 * 4. Passive Limit Absorption Score (A_i ∈ [0, 1]):
 *    - Detects high-volume iceberg absorption where aggressive market orders fail to displace price.
 * 5. Steidlmayer Dual-Row Expanding Absolute Delta Value Area (Δ-VAH, Δ-VAL, Δ-POC):
 *    - Accumulates |Δ_i| outward from 4-tier Δ-POC until Σ_{VA} |Δ_i| >= α * Σ_all |Δ_i|.
 * 6. Higher-Order Distribution Moments & Information-Theoretic Regime Metrics:
 *    - Buying Centroid (P̄_+), Selling Centroid (P̄_-), |Δ|-Weighted Center of Gravity (COG),
 *      Trapped Traders Regime, Normalized Orderflow Imbalance Index (OFI ∈ [-1, 1]),
 *      Fisher-Pearson Skewness, Excess Kurtosis, and Normalized Shannon Entropy (H_Δ ∈ [0, 1]).
 */

import type {
  CanonicalCandle,
  DeltaProfileCalculationMode,
  DeltaProfileRowLayout,
  FootprintCandle,
  ProductType,
} from '../types/market';

export type TrappedTradersRegime =
  | 'TRAPPED_BUYERS'
  | 'TRAPPED_SELLERS'
  | 'BULLISH_INITIATION'
  | 'BEARISH_INITIATION'
  | 'BALANCED';

export interface StackedDeltaImbalanceZone {
  side: 'ASK' | 'BID';
  lowPrice: number;
  highPrice: number;
  count: number;
  totalDelta: number;
}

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
  inDeltaValueArea?: boolean;
  cumulativeDelta?: number;
  zScore?: number;
  madZScore?: number;
  isInstitutionalAnomaly?: boolean;
  diagonalAskImbalance?: number;
  diagonalBidImbalance?: number;
  hasAskImbalance?: boolean;
  hasBidImbalance?: boolean;
  inStackedImbalance?: 'ASK' | 'BID' | null;
  absorptionScore?: number;
  absorptionType?: 'SUPPORT' | 'RESISTANCE' | null;
  nodeType?: 'HDN' | 'LDN' | null;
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
  // Advanced Quantitative Metrics
  deltaVahPrice?: number;
  deltaValPrice?: number;
  deltaValueAreaAbsDelta?: number;
  orderflowImbalanceIndex?: number;
  buyingCentroidPrice?: number | null;
  sellingCentroidPrice?: number | null;
  deltaCogPrice?: number;
  trappedTradersRegime?: TrappedTradersRegime;
  deltaMean?: number;
  deltaStdDev?: number;
  maxAbsZScore?: number;
  deltaSkewness?: number;
  deltaKurtosis?: number;
  shannonEntropy?: number;
  anomalyLevelCount?: number;
  askImbalanceCount?: number;
  bidImbalanceCount?: number;
  stackedImbalanceZones?: StackedDeltaImbalanceZone[];
  highDeltaNodes?: number[];
  lowDeltaNodes?: number[];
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
  maxRowVolume?: number;
  priceStep?: number;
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
  provenance?: 'REAL_EXECUTION' | 'ESTIMATED_1M' | 'ESTIMATED_CANDLE' | 'HYBRID_REAL_AND_CANDLE';
  isEstimated?: boolean;
}

export interface DeltaProfileComputeOptions {
  ticksPerRow?: number;
  rowLayout?: DeltaProfileRowLayout;
  rowsCount?: number;
  valueAreaPercent?: number;
  imbalanceRatio?: number;
  zScoreThreshold?: number;
  pricePrecision?: number;
  tickSize?: number;
  provider?: string;
  productType?: ProductType;
  rangeCandles?: CanonicalCandle[];
  calculationMode?: DeltaProfileCalculationMode;
}

const MAD_NORMAL_CONSISTENCY = 0.6744897501960817; // Φ⁻¹(0.75) for unbiased Gaussian σ estimation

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

function computeMedianFloat(values: Float64Array, len: number): number {
  if (len <= 0) return 0;
  const copy = values.slice(0, len).sort();
  const mid = len >>> 1;
  return len % 2 === 1 ? copy[mid] : (copy[mid - 1] + copy[mid]) * 0.5;
}

/**
 * Snaps an auto-computed ticksPerRow to clean institutional ladder multiples (1, 2, 5, 10, 20, 25, 50, 100...).
 */
function snapAutoTicksPerRow(rawTicks: number): number {
  if (!Number.isFinite(rawTicks) || rawTicks <= 1) return 1;
  const mag = Math.pow(10, Math.floor(Math.log10(rawTicks)));
  const norm = rawTicks / mag;
  let nice = 1;
  if (norm >= 7.5) nice = 10;
  else if (norm >= 3.5) nice = 5;
  else if (norm >= 2.25) nice = 2.5;
  else if (norm >= 1.4) nice = 2;
  return Math.max(1, Math.round(nice * mag));
}

/**
 * Compute an institutional quantitative Delta Profile from Footprint clusters and/or OHLCV candles.
 */
export function computeDeltaProfileFromFootprintCandles(
  candles: FootprintCandle[],
  options: DeltaProfileComputeOptions = {},
): DeltaProfileResult {
  const precision = options.pricePrecision ?? 2;
  const tickSize = options.tickSize && options.tickSize > 0 ? options.tickSize : 0.01;
  const rowLayout: DeltaProfileRowLayout = options.rowLayout ?? 'ticks_per_row';
  const targetRowsCount = Math.max(12, Math.min(180, Math.floor(options.rowsCount ?? 48)));
  const vaRatio = Math.max(0.1, Math.min(0.98, (options.valueAreaPercent ?? 70) / 100));
  const imbRatio = Math.max(1.5, Math.min(20, options.imbalanceRatio ?? 3.0));
  const zThresh = Math.max(1.0, Math.min(5.0, options.zScoreThreshold ?? 2.0));
  let ticksPerRow = Math.max(1, Math.min(100_000, Math.floor(options.ticksPerRow ?? 1)));
  const calcMode = options.calculationMode ?? 'auto';

  const provUpper = (options.provider || '').toUpperCase();
  const isForex =
    options.productType === 'FOREX' || provUpper === 'EXNESS_API' || provUpper === 'EXNESS';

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
    deltaVahPrice: 0,
    deltaValPrice: 0,
    deltaValueAreaAbsDelta: 0,
    orderflowImbalanceIndex: 0,
    buyingCentroidPrice: null,
    sellingCentroidPrice: null,
    deltaCogPrice: 0,
    trappedTradersRegime: 'BALANCED',
    deltaMean: 0,
    deltaStdDev: 0,
    maxAbsZScore: 0,
    deltaSkewness: 0,
    deltaKurtosis: 0,
    shannonEntropy: 0,
    anomalyLevelCount: 0,
    askImbalanceCount: 0,
    bidImbalanceCount: 0,
    stackedImbalanceZones: [],
    highDeltaNodes: [],
    lowDeltaNodes: [],
  };

  if (calcMode === 'real_volume' && isForex) {
    return {
      rows: [],
      statistics: emptyStats,
      maxAbsoluteDelta: 0,
      maxRowVolume: 0,
      priceStep: tickSize * ticksPerRow,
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

  const useFootprint = calcMode !== 'intrabar_1m' && Boolean(candles && candles.length > 0);
  const useRangeCandles = calcMode === 'intrabar_1m' || calcMode === 'auto';

  const effectiveFootprintCandles = useFootprint ? candles : [];
  const effectiveRangeCandles = useRangeCandles ? (options.rangeCandles ?? []) : [];

  const hasFootprintCandles = effectiveFootprintCandles.length > 0;
  const hasRangeCandles = effectiveRangeCandles.length > 0;

  if (calcMode === 'real_volume' && !hasFootprintCandles) {
    return {
      rows: [],
      statistics: emptyStats,
      maxAbsoluteDelta: 0,
      maxRowVolume: 0,
      priceStep: tickSize * ticksPerRow,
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

  if (isForex && !hasRangeCandles && !hasFootprintCandles) {
    return {
      rows: [],
      statistics: emptyStats,
      maxAbsoluteDelta: 0,
      maxRowVolume: 0,
      priceStep: tickSize * ticksPerRow,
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
      maxRowVolume: 0,
      priceStep: tickSize * ticksPerRow,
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

  // Auto-calibrate ticksPerRow when rowLayout === 'auto_rows' so any asset/zoom yields crisp discrete rows
  if (rowLayout === 'auto_rows') {
    let rawMin = Infinity;
    let rawMax = -Infinity;
    for (const fc of effectiveFootprintCandles) {
      if (!fc.levels) continue;
      for (const lvl of fc.levels) {
        if (lvl.priceLevel > 0) {
          if (lvl.priceLevel < rawMin) rawMin = lvl.priceLevel;
          if (lvl.priceLevel > rawMax) rawMax = lvl.priceLevel;
        }
      }
    }
    for (const rc of effectiveRangeCandles) {
      if (Number.isFinite(rc.low) && rc.low > 0 && rc.low < rawMin) rawMin = rc.low;
      if (Number.isFinite(rc.high) && rc.high > 0 && rc.high > rawMax) rawMax = rc.high;
    }
    if (Number.isFinite(rawMin) && Number.isFinite(rawMax) && rawMax > rawMin) {
      const rawSpan = rawMax - rawMin;
      const desiredTicks = rawSpan / (targetRowsCount * tickSize);
      ticksPerRow = snapAutoTicksPerRow(desiredTicks);
    }
  } else {
    // Hard safety cap for `ticks_per_row` mode: prevent unbounded 65k+ row allocations on wide ranges
    let rawMin = Infinity;
    let rawMax = -Infinity;
    for (const c of effectiveFootprintCandles) {
      if (!c.levels) continue;
      for (const lvl of c.levels) {
        const p = Number(lvl.priceLevel);
        if (Number.isFinite(p) && p > 0) {
          if (p < rawMin) rawMin = p;
          if (p > rawMax) rawMax = p;
        }
      }
    }
    for (const rc of effectiveRangeCandles) {
      if (Number.isFinite(rc.low) && rc.low > 0 && rc.low < rawMin) rawMin = rc.low;
      if (Number.isFinite(rc.high) && rc.high > 0 && rc.high > rawMax) rawMax = rc.high;
    }
    if (Number.isFinite(rawMin) && Number.isFinite(rawMax) && rawMax > rawMin) {
      const maxSafeBuckets = 300;
      const estimatedBuckets = (rawMax - rawMin) / Math.max(1e-12, ticksPerRow * tickSize);
      if (estimatedBuckets > maxSafeBuckets) {
        ticksPerRow = snapAutoTicksPerRow((rawMax - rawMin) / (maxSafeBuckets * tickSize));
      }
    }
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
  let hasRealTrades = false;
  let usedRangeFallback = false;
  let lastObservedClose: number | null = null;
  let lastObservedTimeMs = -Infinity;
  const coveredCandleOpenMs = new Set<number>();

  // A. Process genuine real executed trade footprint clusters (Binance, CoinDCX & FYERS)
  if (hasFootprintCandles) {
    for (const c of effectiveFootprintCandles) {
      if (!c.levels || c.levels.length === 0) continue;
      coveredCandleOpenMs.add(c.candleOpenMs);
      if (!c.isEstimated) {
        hasRealTrades = true;
      }
      for (const lvl of c.levels) {
        const rawPrice = Number(lvl.priceLevel);
        if (!Number.isFinite(rawPrice) || rawPrice <= 0) continue;
        hasAnyLevels = true;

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
      }
    }
  }

  // B. Process Range Candlesticks using Asymmetric Gaussian-Body & Rejection-Wick Microstructure Kernel
  if (hasRangeCandles) {
    const MAX_LEVEL_SLOTS = 256;
    const reusableLevelPrices = new Float64Array(MAX_LEVEL_SLOTS);
    const reusableVolWeights = new Float64Array(MAX_LEVEL_SLOTS);
    const reusableAskSkew = new Float64Array(MAX_LEVEL_SLOTS);

    for (const c of effectiveRangeCandles) {
      if (c.openTimeMs >= lastObservedTimeMs && Number.isFinite(c.close)) {
        lastObservedTimeMs = c.openTimeMs;
        lastObservedClose = c.close;
      }
      if (coveredCandleOpenMs.has(c.openTimeMs)) continue;

      const cHigh = Number(c.high);
      const cLow = Number(c.low);
      const cOpen = Number(c.open);
      const cClose = Number(c.close);
      if (
        !Number.isFinite(cHigh) ||
        !Number.isFinite(cLow) ||
        !Number.isFinite(cOpen) ||
        !Number.isFinite(cClose) ||
        cHigh <= 0 ||
        cLow <= 0 ||
        cHigh < cLow
      ) {
        continue;
      }

      const span = Math.max(0, cHigh - cLow);
      let cVol = Number(c.volume) || 0;
      if (cVol <= 0 && isForex) {
        cVol = Math.max(1, Math.round(Math.max(span, tickSize) / tickSize));
      }
      if (cVol <= 0) continue;

      usedRangeFallback = true;
      hasAnyLevels = true;

      const cBuy = typeof c.buyVolume === 'number' && Number.isFinite(c.buyVolume) ? c.buyVolume : 0;
      const cSell = typeof c.sellVolume === 'number' && Number.isFinite(c.sellVolume) ? c.sellVolume : 0;
      const hasCandleSplit = !isForex && cBuy + cSell > 0;
      if (hasCandleSplit) {
        hasRealTrades = true;
      }

      if (span <= 0) {
        const tickIdx = Math.round(cClose / tickSize);
        const bucketIdx = Math.floor(tickIdx / ticksPerRow);
        let b = buckets.get(bucketIdx);
        if (!b) {
          b = { bid: 0, ask: 0, unclassified: 0, tradeCount: 0 };
          buckets.set(bucketIdx, b);
        }
        const buyFracFlat = hasCandleSplit
          ? Math.max(0, Math.min(1, cBuy / (cBuy + cSell)))
          : cClose >= cOpen
            ? 0.55
            : 0.45;
        const askVol = cVol * buyFracFlat;
        const bidVol = cVol - askVol;
        b.ask += askVol;
        b.bid += bidVol;
        b.tradeCount += Math.max(1, c.tradeCount ?? 1);
        continue;
      }

      const baseStep = tickSize * ticksPerRow;
      const maxLevels = 96;
      const step =
        span / baseStep > maxLevels
          ? Math.ceil(span / (maxLevels * baseStep)) * baseStep
          : baseStep;

      const bodyMin = Math.min(cOpen, cClose);
      const bodyMax = Math.max(cOpen, cClose);
      const bodyMid = (cOpen + cClose) * 0.5;
      const bodyHalf = Math.max(step * 0.5, (bodyMax - bodyMin) * 0.5);
      const sigma = Math.max(step, span * 0.32);

      // Net bar buy fraction (exact from exchange split when present, else displacement + close location value)
      const bodyRatio = (cClose - cOpen) / span;
      const closeLocation = ((cClose - cLow) / span) * 2.0 - 1.0;
      const barBuyFrac = hasCandleSplit
        ? Math.max(0, Math.min(1, cBuy / (cBuy + cSell)))
        : Math.max(0.05, Math.min(0.95, 0.5 + 0.35 * bodyRatio + 0.15 * closeLocation));

      const targetBarAsk = cVol * barBuyFrac;

      // Build Gaussian-Auction volume weights + intrabar wick exhaustion ask-skew per price level
      let levelCount = 0;
      let sumW = 0;
      let p = Math.floor(cLow / step) * step;
      while (p <= cHigh + step * 0.001 && levelCount < MAX_LEVEL_SLOTS) {
        if (p >= cLow - step * 0.001) {
          const z = (p - bodyMid) / sigma;
          const gauss = Math.exp(-0.5 * z * z);
          const inBody = p >= bodyMin - step * 0.001 && p <= bodyMax + step * 0.001;
          // Body acceptance carries 2.1x density + Gaussian bell concentration
          const w = (inBody ? 1.65 : 0.75) * (0.45 + 0.55 * gauss);

          // Auction rejection skew:
          // - Upper rejection wick (p > bodyMax): aggressive buyers absorbed by passive sellers -> slight negative/sell pushback
          // - Lower rejection wick (p < bodyMin): aggressive sellers absorbed by passive buyers -> slight positive/buy pushback
          // - Inside body: directional impulse aligned with close - open
          let localAskBias = barBuyFrac;
          if (p > bodyMax + step * 0.1 && cHigh > bodyMax) {
            const uProg = Math.min(1, (p - bodyMax) / (cHigh - bodyMax));
            localAskBias = Math.max(0.08, barBuyFrac - 0.18 * uProg);
          } else if (p < bodyMin - step * 0.1 && bodyMin > cLow) {
            const lProg = Math.min(1, (bodyMin - p) / (bodyMin - cLow));
            localAskBias = Math.min(0.92, barBuyFrac + 0.18 * lProg);
          } else if (bodyHalf > 0) {
            const bodySigned = ((p - bodyMid) / bodyHalf) * (cClose >= cOpen ? 0.06 : -0.06);
            localAskBias = Math.max(0.05, Math.min(0.95, barBuyFrac + bodySigned));
          }

          reusableLevelPrices[levelCount] = p;
          reusableVolWeights[levelCount] = w;
          reusableAskSkew[levelCount] = localAskBias;
          sumW += w;
          levelCount++;
        }
        p += step;
      }

      if (sumW === 0 || levelCount === 0) {
        reusableLevelPrices[0] = cClose;
        reusableVolWeights[0] = 1.0;
        reusableAskSkew[0] = barBuyFrac;
        sumW = 1.0;
        levelCount = 1;
      }

      // Normalize local ask fractions so Σ_i V_i === cVol AND Σ_i Ask_i === targetBarAsk (exact delta conservation!)
      let rawAskSum = 0;
      for (let i = 0; i < levelCount; i++) {
        const lvlVol = cVol * (reusableVolWeights[i] / sumW);
        rawAskSum += lvlVol * reusableAskSkew[i];
      }
      const askScale = rawAskSum > 1e-12 ? targetBarAsk / rawAskSum : 1.0;
      const perLvlTrades = Math.max(1, Math.round((c.tradeCount ?? levelCount) / levelCount));

      for (let i = 0; i < levelCount; i++) {
        const lvlP = reusableLevelPrices[i];
        const lvlVol = cVol * (reusableVolWeights[i] / sumW);
        const lvlAsk = Math.max(0, Math.min(lvlVol, lvlVol * reusableAskSkew[i] * askScale));
        const lvlBid = Math.max(0, lvlVol - lvlAsk);

        const tickIdx = Math.round(lvlP / tickSize);
        const bucketIdx = Math.floor(tickIdx / ticksPerRow);

        let b = buckets.get(bucketIdx);
        if (!b) {
          b = { bid: 0, ask: 0, unclassified: 0, tradeCount: 0 };
          buckets.set(bucketIdx, b);
        }
        b.ask += lvlAsk;
        b.bid += lvlBid;
        b.tradeCount += perLvlTrades;
      }
    }
  }

  const priceStep = tickSize * ticksPerRow;

  if (!hasAnyLevels || buckets.size === 0) {
    return {
      rows: [],
      statistics: emptyStats,
      maxAbsoluteDelta: 0,
      maxRowVolume: 0,
      priceStep,
      minPrice: 0,
      maxPrice: 0,
      tickSize,
      ticksPerRow,
      pricePrecision: precision,
      dataCoverageStatus: 'EMPTY',
      limitation: null,
      candleCount: effectiveFootprintCandles.length + effectiveRangeCandles.length,
      actualStartTimeMs: null,
      actualEndTimeMs: null,
      hasData: false,
    };
  }

  // 2. Canonical sorted rows (ascending from minPrice to maxPrice)
  const sortedBucketKeys = Array.from(buckets.keys()).sort((a, b) => a - b);
  const rowCount = sortedBucketKeys.length;
  const rows: DeltaProfileRow[] = new Array(rowCount);
  const rowDeltas = new Float64Array(rowCount);
  const rowAbsDeltas = new Float64Array(rowCount);
  const rowVols = new Float64Array(rowCount);

  let maxAbsDelta = 0;
  let maxRowVolume = 0;
  let runningCumDelta = 0;
  let sumDelta = 0;
  let sumAbsDelta = 0;

  for (let i = 0; i < rowCount; i++) {
    const bIdx = sortedBucketKeys[i];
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

    runningCumDelta = Math.round((runningCumDelta + delta) * 1e8) / 1e8;

    const absDelta = Math.abs(delta);
    if (absDelta > maxAbsDelta) maxAbsDelta = absDelta;
    if (totalVol > maxRowVolume) maxRowVolume = totalVol;

    rowDeltas[i] = delta;
    rowAbsDeltas[i] = absDelta;
    rowVols[i] = totalVol;
    sumDelta += delta;
    sumAbsDelta += absDelta;

    rows[i] = {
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
      inDeltaValueArea: false,
      cumulativeDelta: runningCumDelta,
      zScore: 0,
      madZScore: 0,
      isInstitutionalAnomaly: false,
      diagonalAskImbalance: 0,
      diagonalBidImbalance: 0,
      hasAskImbalance: false,
      hasBidImbalance: false,
      inStackedImbalance: null,
      absorptionScore: 0,
      absorptionType: null,
      nodeType: null,
    };
  }

  // 3. Deterministic 4-Tier Delta POC Tie-Breaking:
  // Tier 1: Maximum absolute Net Delta (|Delta|)
  // Tier 2: Positive Delta over Negative Delta
  // Tier 3: Higher total volume at price level
  // Tier 4: Lowest canonical price level
  let pocIdx = 0;
  for (let i = 1; i < rowCount; i++) {
    const best = rows[pocIdx];
    const cur = rows[i];
    const bestAbs = Math.abs(best.delta);
    const curAbs = Math.abs(cur.delta);
    if (curAbs > bestAbs) {
      pocIdx = i;
      continue;
    }
    if (curAbs < bestAbs) continue;
    if (cur.delta > 0 && !(best.delta > 0)) {
      pocIdx = i;
      continue;
    }
    if (!(cur.delta > 0) && best.delta > 0) continue;
    if (cur.totalVolume > best.totalVolume) {
      pocIdx = i;
      continue;
    }
    if (cur.totalVolume < best.totalVolume) continue;
    if (cur.price < best.price) {
      pocIdx = i;
    }
  }
  const pocRow = rows[pocIdx];
  pocRow.isPoc = true;

  // 4. Steidlmayer Dual-Row Expanding Absolute Delta Value Area (Δ-VAH / Δ-VAL)
  const targetVaAbsDelta = sumAbsDelta * vaRatio;
  let accVaAbsDelta = rowAbsDeltas[pocIdx];
  let minVaIdx = pocIdx;
  let maxVaIdx = pocIdx;
  let upIdx = pocIdx + 1;
  let downIdx = pocIdx - 1;

  while (accVaAbsDelta < targetVaAbsDelta && (upIdx < rowCount || downIdx >= 0)) {
    const upPair =
      (upIdx < rowCount ? rowAbsDeltas[upIdx] : -1) +
      (upIdx + 1 < rowCount ? rowAbsDeltas[upIdx + 1] : 0);
    const downPair =
      (downIdx >= 0 ? rowAbsDeltas[downIdx] : -1) +
      (downIdx - 1 >= 0 ? rowAbsDeltas[downIdx - 1] : 0);

    if (upIdx < rowCount && (downIdx < 0 || upPair >= downPair)) {
      for (let step = 0; step < 2 && upIdx < rowCount && accVaAbsDelta < targetVaAbsDelta; step++) {
        accVaAbsDelta += rowAbsDeltas[upIdx];
        maxVaIdx = upIdx;
        upIdx++;
      }
    } else if (downIdx >= 0) {
      for (let step = 0; step < 2 && downIdx >= 0 && accVaAbsDelta < targetVaAbsDelta; step++) {
        accVaAbsDelta += rowAbsDeltas[downIdx];
        minVaIdx = downIdx;
        downIdx--;
      }
    } else {
      break;
    }
  }
  for (let i = minVaIdx; i <= maxVaIdx; i++) {
    rows[i].inDeltaValueArea = true;
  }
  const deltaValPrice = rows[minVaIdx].price;
  const deltaVahPrice = rows[maxVaIdx].price;

  // 5. Cross-Row Z-Score, Robust MAD Z-Score, Skewness, Kurtosis & Shannon Entropy
  const deltaMean = rowCount > 0 ? sumDelta / rowCount : 0;
  let m2 = 0;
  for (let i = 0; i < rowCount; i++) {
    const diff = rowDeltas[i] - deltaMean;
    m2 += diff * diff;
  }
  const deltaStdDev = rowCount > 1 ? Math.sqrt(m2 / rowCount) : 0;

  const medianDelta = computeMedianFloat(rowDeltas, rowCount);
  const absDevs = new Float64Array(rowCount);
  for (let i = 0; i < rowCount; i++) {
    absDevs[i] = Math.abs(rowDeltas[i] - medianDelta);
  }
  const madVal = computeMedianFloat(absDevs, rowCount);
  const medianVol = computeMedianFloat(rowVols, rowCount);
  const minSigImbalanceVol = Math.max(1e-8, medianVol * 0.2);

  let m3 = 0;
  let m4 = 0;
  let entropySum = 0;
  let maxAbsZScore = 0;
  let anomalyLevelCount = 0;

  for (let i = 0; i < rowCount; i++) {
    const z = deltaStdDev > 1e-12 ? (rowDeltas[i] - deltaMean) / deltaStdDev : 0;
    const madZ =
      madVal > 1e-12
        ? (MAD_NORMAL_CONSISTENCY * (rowDeltas[i] - medianDelta)) / madVal
        : z;
    rows[i].zScore = Number(z.toFixed(3));
    rows[i].madZScore = Number(madZ.toFixed(3));

    const absZ = Math.abs(z);
    if (absZ > maxAbsZScore) maxAbsZScore = absZ;

    if (
      rowCount >= 4 &&
      rowVols[i] >= minSigImbalanceVol &&
      (absZ >= zThresh || Math.abs(madZ) >= zThresh + 0.5)
    ) {
      rows[i].isInstitutionalAnomaly = true;
      anomalyLevelCount++;
    }

    if (deltaStdDev > 1e-12) {
      const z2 = z * z;
      m3 += z2 * z;
      m4 += z2 * z2;
    }

    if (sumAbsDelta > 1e-12 && rowAbsDeltas[i] > 0) {
      const p = rowAbsDeltas[i] / sumAbsDelta;
      entropySum -= p * Math.log(p);
    }
  }

  const deltaSkewness = rowCount >= 3 && deltaStdDev > 1e-12 ? Number((m3 / rowCount).toFixed(3)) : 0;
  const deltaKurtosis =
    rowCount >= 4 && deltaStdDev > 1e-12 ? Number((m4 / rowCount - 3).toFixed(3)) : 0;
  const shannonEntropy =
    rowCount >= 2 && sumAbsDelta > 1e-12
      ? Number(Math.min(1, Math.max(0, entropySum / Math.log(rowCount))).toFixed(3))
      : 0;

  // 6. ATAS Diagonal Bid-Ask Imbalances (Ask[i] vs Bid[i-1], Bid[i] vs Ask[i+1]) & Stacked Zones
  let askImbalanceCount = 0;
  let bidImbalanceCount = 0;
  const epsVol = Math.max(1e-8, maxRowVolume * 0.005);

  for (let i = 0; i < rowCount; i++) {
    if (i > 0 && sortedBucketKeys[i] - sortedBucketKeys[i - 1] === 1) {
      const diagBidBelow = Math.max(rows[i - 1].bidVolume, epsVol);
      const ratioAsk = rows[i].askVolume / diagBidBelow;
      rows[i].diagonalAskImbalance = Number(ratioAsk.toFixed(2));
      if (rows[i].askVolume >= minSigImbalanceVol && ratioAsk >= imbRatio) {
        rows[i].hasAskImbalance = true;
        askImbalanceCount++;
      }
    }
    if (i + 1 < rowCount && sortedBucketKeys[i + 1] - sortedBucketKeys[i] === 1) {
      const diagAskAbove = Math.max(rows[i + 1].askVolume, epsVol);
      const ratioBid = rows[i].bidVolume / diagAskAbove;
      rows[i].diagonalBidImbalance = Number(ratioBid.toFixed(2));
      if (rows[i].bidVolume >= minSigImbalanceVol && ratioBid >= imbRatio) {
        rows[i].hasBidImbalance = true;
        bidImbalanceCount++;
      }
    }
  }

  // Detect >= 3 contiguous price-adjacent diagonal imbalances (Stacked Imbalance Zones)
  const stackedImbalanceZones: StackedDeltaImbalanceZone[] = [];
  const scanStacks = (side: 'ASK' | 'BID') => {
    let runStart = -1;
    const flushRun = (endExclusive: number) => {
      if (runStart < 0) return;
      const len = endExclusive - runStart;
      if (len >= 3) {
        let zoneDelta = 0;
        for (let k = runStart; k < endExclusive; k++) {
          rows[k].inStackedImbalance = side;
          zoneDelta += rows[k].delta;
        }
        stackedImbalanceZones.push({
          side,
          lowPrice: rows[runStart].price,
          highPrice: rows[endExclusive - 1].price,
          count: len,
          totalDelta: Math.round(zoneDelta * 1e6) / 1e6,
        });
      }
      runStart = -1;
    };

    for (let i = 0; i < rowCount; i++) {
      const active = side === 'ASK' ? rows[i].hasAskImbalance : rows[i].hasBidImbalance;
      const isContiguous = runStart >= 0 && sortedBucketKeys[i] === sortedBucketKeys[i - 1] + 1;
      if (active) {
        if (runStart < 0) {
          runStart = i;
        } else if (!isContiguous) {
          flushRun(i);
          runStart = i;
        }
      } else {
        flushRun(i);
      }
    }
    flushRun(rowCount);
  };
  scanStacks('ASK');
  scanStacks('BID');

  // 7. Passive Limit Absorption Score & High/Low Delta Structural Nodes (HDN / LDN)
  const minP = rows[0].price;
  const maxP = rows[rowCount - 1].price;
  const profileSpan = Math.max(priceStep, maxP - minP);
  const smoothedAbs = new Float64Array(rowCount);
  for (let i = 0; i < rowCount; i++) {
    const prev = i > 0 ? rowAbsDeltas[i - 1] : rowAbsDeltas[i];
    const curr = rowAbsDeltas[i];
    const next = i + 1 < rowCount ? rowAbsDeltas[i + 1] : rowAbsDeltas[i];
    smoothedAbs[i] = 0.25 * prev + 0.5 * curr + 0.25 * next;
  }

  const highDeltaNodes: number[] = [];
  const lowDeltaNodes: number[] = [];

  for (let i = 0; i < rowCount; i++) {
    const r = rows[i];
    const volNorm = maxRowVolume > 0 ? r.totalVolume / maxRowVolume : 0;
    const absDeltaFrac = r.totalVolume > 0 ? Math.abs(r.delta) / r.totalVolume : 0;
    const relPos = (r.price - minP) / profileSpan; // 0 = low, 1 = high

    // Passive absorption: heavy volume with either two-way limit absorption (1 - |Δ|/V)
    // OR aggressive delta trapped at extreme boundary (negative delta at low = limit bid support; positive delta at high = limit ask resistance)
    const lowerTrapBonus = relPos <= 0.25 && r.delta < 0 ? 0.25 * volNorm : 0;
    const upperTrapBonus = relPos >= 0.75 && r.delta > 0 ? 0.25 * volNorm : 0;
    const absScore = Math.min(
      1,
      Math.max(0, volNorm * (1 - 0.6 * absDeltaFrac) + lowerTrapBonus + upperTrapBonus),
    );
    r.absorptionScore = Number(absScore.toFixed(3));

    if (volNorm >= 0.55 && absScore >= 0.52) {
      if (relPos <= 0.32 && r.delta <= 0) {
        r.absorptionType = 'SUPPORT';
      } else if (relPos >= 0.68 && r.delta >= 0) {
        r.absorptionType = 'RESISTANCE';
      }
    }

    if (i > 0 && i + 1 < rowCount && rowCount >= 5) {
      if (
        smoothedAbs[i] > smoothedAbs[i - 1] &&
        smoothedAbs[i] >= smoothedAbs[i + 1] &&
        smoothedAbs[i] >= maxAbsDelta * 0.35
      ) {
        r.nodeType = 'HDN';
        highDeltaNodes.push(r.price);
      } else if (
        smoothedAbs[i] < smoothedAbs[i - 1] &&
        smoothedAbs[i] <= smoothedAbs[i + 1] &&
        smoothedAbs[i] <= maxAbsDelta * 0.25
      ) {
        r.nodeType = 'LDN';
        lowDeltaNodes.push(r.price);
      }
    }
  }

  // 8. Profile Totals, Buying/Selling Centroids, COG & Trapped Traders Regime
  let totalAsk = 0;
  let totalBid = 0;
  let totalUnclassifiedVol = 0;
  let posLevels = 0;
  let negLevels = 0;
  let zeroLevels = 0;

  let posPriceWeightSum = 0;
  let posWeightSum = 0;
  let negPriceWeightSum = 0;
  let negWeightSum = 0;
  let cogPriceWeightSum = 0;

  let maxPosRow: DeltaProfileRow | null = null;
  let maxNegRow: DeltaProfileRow | null = null;

  for (const r of rows) {
    totalAsk += r.askVolume;
    totalBid += r.bidVolume;
    totalUnclassifiedVol += r.unclassifiedVolume;
    const absD = Math.abs(r.delta);
    cogPriceWeightSum += r.price * absD;

    if (r.delta > 0) {
      posLevels++;
      posPriceWeightSum += r.price * r.delta;
      posWeightSum += r.delta;
      if (
        !maxPosRow ||
        r.delta > maxPosRow.delta ||
        (r.delta === maxPosRow.delta && r.price < maxPosRow.price)
      ) {
        maxPosRow = r;
      }
    } else if (r.delta < 0) {
      negLevels++;
      negPriceWeightSum += r.price * absD;
      negWeightSum += absD;
      if (
        !maxNegRow ||
        r.delta < maxNegRow.delta ||
        (r.delta === maxNegRow.delta && r.price < maxNegRow.price)
      ) {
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
  const classifiedSum = totalAsk + totalBid;
  const ofi = classifiedSum > 0 ? Number((netDelta / classifiedSum).toFixed(4)) : 0;
  const deltaPct = classifiedSum > 0 ? Number(((netDelta / classifiedSum) * 100).toFixed(2)) : 0;

  const buyingCentroidPrice =
    posWeightSum > 0 ? Number((posPriceWeightSum / posWeightSum).toFixed(precision)) : null;
  const sellingCentroidPrice =
    negWeightSum > 0 ? Number((negPriceWeightSum / negWeightSum).toFixed(precision)) : null;
  const deltaCogPrice =
    sumAbsDelta > 0 ? Number((cogPriceWeightSum / sumAbsDelta).toFixed(precision)) : pocRow.price;

  const refClose = lastObservedClose ?? pocRow.price;
  let trappedTradersRegime: TrappedTradersRegime = 'BALANCED';
  if (
    buyingCentroidPrice !== null &&
    refClose < buyingCentroidPrice - priceStep * 1.5 &&
    (sellingCentroidPrice === null || buyingCentroidPrice > sellingCentroidPrice) &&
    (refClose - minP) / profileSpan <= 0.42
  ) {
    trappedTradersRegime = 'TRAPPED_BUYERS';
  } else if (
    sellingCentroidPrice !== null &&
    refClose > sellingCentroidPrice + priceStep * 1.5 &&
    (buyingCentroidPrice === null || sellingCentroidPrice < buyingCentroidPrice) &&
    (refClose - minP) / profileSpan >= 0.58
  ) {
    trappedTradersRegime = 'TRAPPED_SELLERS';
  } else if (ofi >= 0.15 && refClose >= deltaCogPrice) {
    trappedTradersRegime = 'BULLISH_INITIATION';
  } else if (ofi <= -0.15 && refClose <= deltaCogPrice) {
    trappedTradersRegime = 'BEARISH_INITIATION';
  }

  const statistics: DeltaProfileStatistics = {
    totalAskVolume: totalAsk,
    totalBidVolume: totalBid,
    totalUnclassifiedVolume: totalUnclassifiedVol,
    netDelta,
    deltaPercentage: deltaPct,
    maxPositiveDeltaPrice: maxPosRow ? maxPosRow.price : null,
    maxNegativeDeltaPrice: maxNegRow ? maxNegRow.price : null,
    deltaPocPrice: pocRow.price,
    deltaPocDelta: pocRow.delta,
    deltaPocVolume: pocRow.totalVolume,
    positiveDeltaLevels: posLevels,
    negativeDeltaLevels: negLevels,
    zeroDeltaLevels: zeroLevels,
    deltaVahPrice,
    deltaValPrice,
    deltaValueAreaAbsDelta: Math.round(accVaAbsDelta * 1e8) / 1e8,
    orderflowImbalanceIndex: ofi,
    buyingCentroidPrice,
    sellingCentroidPrice,
    deltaCogPrice,
    trappedTradersRegime,
    deltaMean: Number(deltaMean.toFixed(4)),
    deltaStdDev: Number(deltaStdDev.toFixed(4)),
    maxAbsZScore: Number(maxAbsZScore.toFixed(2)),
    deltaSkewness,
    deltaKurtosis,
    shannonEntropy,
    anomalyLevelCount,
    askImbalanceCount,
    bidImbalanceCount,
    stackedImbalanceZones,
    highDeltaNodes,
    lowDeltaNodes,
  };

  const fpStart =
    hasFootprintCandles && effectiveFootprintCandles[0]
      ? effectiveFootprintCandles[0].candleOpenMs
      : null;
  const rcStart =
    hasRangeCandles && effectiveRangeCandles[0]
      ? effectiveRangeCandles[0].openTimeMs
      : null;
  const startMs =
    fpStart !== null && rcStart !== null ? Math.min(fpStart, rcStart) : (fpStart ?? rcStart);

  const fpEnd =
    hasFootprintCandles && effectiveFootprintCandles[effectiveFootprintCandles.length - 1]
      ? effectiveFootprintCandles[effectiveFootprintCandles.length - 1].candleOpenMs
      : null;
  const rcEnd =
    hasRangeCandles && effectiveRangeCandles[effectiveRangeCandles.length - 1]
      ? effectiveRangeCandles[effectiveRangeCandles.length - 1].openTimeMs
      : null;
  const endMs =
    fpEnd !== null && rcEnd !== null ? Math.max(fpEnd, rcEnd) : (fpEnd ?? rcEnd);

  const isEstimated = calcMode === 'intrabar_1m' || isForex || !hasRealTrades;

  const coverageStatus: DeltaProfileCoverageStatus =
    calcMode === 'intrabar_1m' || isForex ? 'ESTIMATED_1M' : 'COMPLETE';

  const provenance =
    calcMode === 'intrabar_1m' || isForex
      ? 'ESTIMATED_1M'
      : hasRealTrades && usedRangeFallback && hasFootprintCandles
        ? 'HYBRID_REAL_AND_CANDLE'
        : hasRealTrades
          ? 'REAL_EXECUTION'
          : 'ESTIMATED_CANDLE';

  const limitation =
    calcMode === 'intrabar_1m'
      ? 'Profile computed from 1-minute intrabar Gaussian-wick volume breakdown.'
      : isForex
        ? 'Forex OTC volume is tick/quote volume. Delta profile is estimated from OHLCV auction microstructure.'
        : null;

  return {
    rows,
    statistics,
    maxAbsoluteDelta: Math.max(maxAbsDelta, 1e-9),
    maxRowVolume: Math.max(maxRowVolume, 1e-9),
    priceStep,
    minPrice: minP,
    maxPrice: maxP,
    tickSize,
    ticksPerRow,
    pricePrecision: precision,
    dataCoverageStatus: coverageStatus,
    limitation,
    candleCount: Math.max(
      effectiveRangeCandles.length,
      coveredCandleOpenMs.size +
        effectiveRangeCandles.filter((c) => !coveredCandleOpenMs.has(c.openTimeMs)).length,
    ),
    actualStartTimeMs: startMs,
    actualEndTimeMs: endMs,
    hasData: true,
    provenance,
    isEstimated,
  };
}
