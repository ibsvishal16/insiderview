/**
 * Tier 4 Pro Geometric & Price-Action Overlay Pure Math Engines
 *
 * 1. Auto Fibonacci Retracement & Extensions (`computeAutoFib`)
 * 2. Candlestick Pattern Recognition (`computeCandlePatterns`)
 * 3. Linear Regression Channel + R² Correlation (`computeLinRegChannel`)
 * 4. ZigZag with % Change, Point Delta & Unconfirmed Trailing Leg (`computeZigZag`)
 */

import type {
  AutoFibSettings,
  CandlePatternsSettings,
  CanonicalCandle,
  LinRegChannelSettings,
  LinRegSourceMode,
  ZigZagSettings,
} from '../types/market';

function toSec(openTimeMs: number): number {
  return Math.floor(openTimeMs / 1000);
}

function getLinRegSource(c: CanonicalCandle, mode: LinRegSourceMode): number {
  if (mode === 'hlc3') return (c.high + c.low + c.close) / 3;
  if (mode === 'hl2') return (c.high + c.low) / 2;
  if (mode === 'ohlc4') return (c.open + c.high + c.low + c.close) / 4;
  return c.close;
}

function computeWilderAtrWindow(
  candles: readonly CanonicalCandle[],
  windowStart: number,
  period = 14,
): { offset: number; atr: Float64Array } {
  const n = candles.length;
  if (n === 0) return { offset: 0, atr: new Float64Array(0) };
  const p = Math.max(1, Math.min(200, Math.floor(period)));
  const offset = Math.max(0, Math.min(n - 1, windowStart - Math.max(30, p * 2)));
  const len = n - offset;
  const out = new Float64Array(len);
  const tr = new Float64Array(len);
  const c0 = candles[offset];
  const r0 = c0.high - c0.low;
  tr[0] = Number.isFinite(r0) && r0 > 0 ? r0 : 0;
  let prevClose = Number.isFinite(c0.close) ? c0.close : 0;
  for (let j = 1; j < len; j += 1) {
    const c = candles[offset + j];
    if (Number.isFinite(c.high) && Number.isFinite(c.low)) {
      const raw = Math.max(c.high - c.low, Math.abs(c.high - prevClose), Math.abs(c.low - prevClose));
      tr[j] = Number.isFinite(raw) && raw > 0 ? raw : 0;
    }
    if (Number.isFinite(c.close)) prevClose = c.close;
  }
  let sum = 0;
  for (let j = 0; j < len; j += 1) {
    if (j < p) {
      sum += tr[j];
      out[j] = sum / (j + 1);
    } else {
      out[j] = (out[j - 1] * (p - 1) + tr[j]) / p;
    }
  }
  return { offset, atr: out };
}

// ============================================================================
// 1. AUTO FIBONACCI RETRACEMENT & EXTENSIONS
// ============================================================================

export interface AutoFibLevel {
  ratio: number;
  label: string;
  price: number;
  kind: 'anchor' | 'golden' | 'retracement' | 'extension';
}

export interface AutoFibComputedResult {
  direction: 'bullish' | 'bearish';
  anchorHighPrice: number;
  anchorHighIndex: number;
  anchorHighTimeSec: number;
  anchorLowPrice: number;
  anchorLowIndex: number;
  anchorLowTimeSec: number;
  startIndex: number;
  endIndex: number;
  startTimeSec: number;
  endTimeSec: number;
  goldenPocketTop: number;
  goldenPocketBottom: number;
  levels: AutoFibLevel[];
  isCustomCoords: boolean;
}

const FIB_BASE_RATIOS: ReadonlyArray<{
  ratio: number;
  label: string;
  kind: AutoFibLevel['kind'];
}> = [
  { ratio: 0, label: '0', kind: 'anchor' },
  { ratio: 0.236, label: '0.236', kind: 'retracement' },
  { ratio: 0.382, label: '0.382', kind: 'retracement' },
  { ratio: 0.5, label: '0.5', kind: 'golden' },
  { ratio: 0.618, label: '0.618', kind: 'golden' },
  { ratio: 0.786, label: '0.786', kind: 'retracement' },
  { ratio: 1, label: '1', kind: 'anchor' },
];

const FIB_EXTENSION_RATIOS: ReadonlyArray<{
  ratio: number;
  label: string;
  kind: AutoFibLevel['kind'];
}> = [
  { ratio: 1.272, label: '1.272', kind: 'extension' },
  { ratio: 1.618, label: '1.618', kind: 'extension' },
];

export function computeAutoFib(
  candles: readonly CanonicalCandle[],
  settings: AutoFibSettings,
): AutoFibComputedResult | null {
  const n = candles.length;
  if (n < 5) return null;

  const lookback = Math.max(10, Math.min(n, Math.round(settings.lookbackBars || 120)));
  const startIdx = n - lookback;

  let hiPrice = -Infinity;
  let hiIdx = startIdx;
  let loPrice = Infinity;
  let loIdx = startIdx;

  for (let i = startIdx; i < n; i += 1) {
    const c = candles[i];
    if (Number.isFinite(c.high) && c.high > hiPrice) {
      hiPrice = c.high;
      hiIdx = i;
    }
    if (Number.isFinite(c.low) && c.low < loPrice) {
      loPrice = c.low;
      loIdx = i;
    }
  }

  let isCustomCoords = false;
  if (
    settings.coordinateMode === 'custom' &&
    typeof settings.customHighPrice === 'number' &&
    typeof settings.customLowPrice === 'number' &&
    Number.isFinite(settings.customHighPrice) &&
    Number.isFinite(settings.customLowPrice) &&
    settings.customHighPrice > 0 &&
    settings.customLowPrice > 0
  ) {
    hiPrice = Math.max(settings.customHighPrice, settings.customLowPrice);
    loPrice = Math.min(settings.customHighPrice, settings.customLowPrice);
    isCustomCoords = true;
  }

  if (!Number.isFinite(hiPrice) || !Number.isFinite(loPrice) || hiPrice - loPrice <= 1e-12) {
    return null;
  }

  // Bullish impulse: Low occurred before High (retracement measured down from High toward Low)
  // Bearish impulse: High occurred before Low (retracement measured up from Low toward High)
  let direction: 'bullish' | 'bearish' = loIdx <= hiIdx ? 'bullish' : 'bearish';
  if (settings.reverseDirection) {
    direction = direction === 'bullish' ? 'bearish' : 'bullish';
  }

  const range = hiPrice - loPrice;
  const priceForRatio = (ratio: number): number =>
    direction === 'bullish' ? hiPrice - range * ratio : loPrice + range * ratio;

  const ratios = settings.showExtensions
    ? [...FIB_BASE_RATIOS, ...FIB_EXTENSION_RATIOS]
    : FIB_BASE_RATIOS;

  const levels: AutoFibLevel[] = ratios.map((r) => ({
    ratio: r.ratio,
    label: r.label,
    price: priceForRatio(r.ratio),
    kind: r.kind,
  }));

  const gpA = priceForRatio(0.618);
  const gpB = priceForRatio(0.65);

  const firstIdx = Math.min(hiIdx, loIdx);
  const secondIdx = Math.max(hiIdx, loIdx);
  const endIdx = Math.max(secondIdx, n - 1);

  return {
    direction,
    anchorHighPrice: hiPrice,
    anchorHighIndex: hiIdx,
    anchorHighTimeSec: toSec(candles[hiIdx].openTimeMs),
    anchorLowPrice: loPrice,
    anchorLowIndex: loIdx,
    anchorLowTimeSec: toSec(candles[loIdx].openTimeMs),
    startIndex: firstIdx,
    endIndex: endIdx,
    startTimeSec: toSec(candles[firstIdx].openTimeMs),
    endTimeSec: toSec(candles[endIdx].openTimeMs),
    goldenPocketTop: Math.max(gpA, gpB),
    goldenPocketBottom: Math.min(gpA, gpB),
    levels,
    isCustomCoords,
  };
}

// ============================================================================
// 2. CANDLESTICK PATTERN RECOGNITION
// ============================================================================

export type CandlePatternKind =
  | 'bull_engulfing'
  | 'bear_engulfing'
  | 'hammer'
  | 'shooting_star'
  | 'doji'
  | 'morning_star'
  | 'evening_star'
  | 'inside_bar';

export interface DetectedCandlePattern {
  id: string;
  kind: CandlePatternKind;
  shortTag: string;
  fullName: string;
  direction: 'bullish' | 'bearish' | 'neutral';
  barIndex: number;
  timeSec: number;
  anchorPrice: number; // low for bullish (badge below), high for bearish/neutral (badge above)
}

export interface CandlePatternsComputedResult {
  patterns: DetectedCandlePattern[];
  bullishCount: number;
  bearishCount: number;
  neutralCount: number;
}

export function computeCandlePatterns(
  candles: readonly CanonicalCandle[],
  settings: CandlePatternsSettings,
): CandlePatternsComputedResult | null {
  const n = candles.length;
  if (n < 5) return null;

  const lookback =
    settings.coordinateMode === 'custom' && settings.customLookbackBars
      ? Math.min(n, Math.max(20, settings.customLookbackBars))
      : Math.min(n, 400);
  const startIdx = Math.max(2, n - lookback);
  const { offset: atrOffset, atr } = computeWilderAtrWindow(candles, startIdx, 14);

  const detected: DetectedCandlePattern[] = [];

  for (let i = startIdx; i < n; i += 1) {
    const c = candles[i];
    const p1 = candles[i - 1];
    const p2 = candles[i - 2];
    if (
      !Number.isFinite(c.open) ||
      !Number.isFinite(c.high) ||
      !Number.isFinite(c.low) ||
      !Number.isFinite(c.close) ||
      !Number.isFinite(p1.open) ||
      !Number.isFinite(p1.high) ||
      !Number.isFinite(p1.low) ||
      !Number.isFinite(p1.close)
    ) {
      continue;
    }

    const range = c.high - c.low;
    const body = Math.abs(c.close - c.open);
    const upperWick = c.high - Math.max(c.open, c.close);
    const lowerWick = Math.min(c.open, c.close) - c.low;
    const isBull = c.close > c.open;
    const isBear = c.close < c.open;
    const atrVal = atr[i - atrOffset] ?? 0;
    const barAtr = atrVal > 0 ? atrVal : range || 1;
    const timeSec = toSec(c.openTimeMs);

    // Local short-term trend context (compare close vs 5-bar prior close)
    const refClose = i >= 5 && Number.isFinite(candles[i - 5].close) ? candles[i - 5].close : p1.close;
    const inDowntrend = !settings.trendFilter || c.low <= Math.min(p1.low, refClose) || p1.close < refClose;
    const inUptrend = !settings.trendFilter || c.high >= Math.max(p1.high, refClose) || p1.close > refClose;

    const p1Body = Math.abs(p1.close - p1.open);
    const p1Range = p1.high - p1.low;
    const p1Bear = p1.close < p1.open;
    const p1Bull = p1.close > p1.open;

    let match: Omit<DetectedCandlePattern, 'id' | 'barIndex' | 'timeSec'> | null = null;

    // Priority 1: 3-bar Morning Star / Evening Star (respects trendFilter when enabled)
    if (
      settings.showMorningEveningStar &&
      Number.isFinite(p2.open) &&
      Number.isFinite(p2.close) &&
      Number.isFinite(p2.high) &&
      Number.isFinite(p2.low)
    ) {
      const p2Body = Math.abs(p2.close - p2.open);
      const p2Range = p2.high - p2.low;
      const p2Mid = (p2.open + p2.close) / 2;
      const p1Small = p1Range > 0 && p1Body <= p2Body * 0.45 && p1Body <= barAtr * 0.55;
      const priorRefStar = i >= 6 && Number.isFinite(candles[i - 6].close) ? candles[i - 6].close : p2.open;
      const starDowntrend = !settings.trendFilter || p2.close < priorRefStar || p1.low <= p2.low;
      const starUptrend = !settings.trendFilter || p2.close > priorRefStar || p1.high >= p2.high;
      if (
        starDowntrend &&
        p2.close < p2.open &&
        p2Body >= Math.max(p2Range * 0.45, barAtr * 0.4) &&
        p1Small &&
        isBull &&
        c.close >= p2Mid &&
        body >= barAtr * 0.35
      ) {
        match = {
          kind: 'morning_star',
          shortTag: 'M★',
          fullName: 'Morning Star',
          direction: 'bullish',
          anchorPrice: c.low,
        };
      } else if (
        starUptrend &&
        p2.close > p2.open &&
        p2Body >= Math.max(p2Range * 0.45, barAtr * 0.4) &&
        p1Small &&
        isBear &&
        c.close <= p2Mid &&
        body >= barAtr * 0.35
      ) {
        match = {
          kind: 'evening_star',
          shortTag: 'E★',
          fullName: 'Evening Star',
          direction: 'bearish',
          anchorPrice: c.high,
        };
      }
    }

    // Priority 2: Bullish / Bearish Engulfing (respects trendFilter when enabled)
    if (!match && settings.showEngulfing && p1Body >= barAtr * 0.15 && body >= barAtr * 0.35) {
      if (inDowntrend && p1Bear && isBull && c.open <= p1.close && c.close >= p1.open && body > p1Body * 1.05) {
        match = {
          kind: 'bull_engulfing',
          shortTag: 'ENG↑',
          fullName: 'Bullish Engulfing',
          direction: 'bullish',
          anchorPrice: c.low,
        };
      } else if (inUptrend && p1Bull && isBear && c.open >= p1.close && c.close <= p1.open && body > p1Body * 1.05) {
        match = {
          kind: 'bear_engulfing',
          shortTag: 'ENG↓',
          fullName: 'Bearish Engulfing',
          direction: 'bearish',
          anchorPrice: c.high,
        };
      }
    }

    // Priority 3: Hammer / Shooting Star (Pin Bars)
    if (!match && settings.showHammerStar && range >= barAtr * 0.55 && body > 0) {
      if (
        inDowntrend &&
        lowerWick >= body * 2.0 &&
        upperWick <= Math.max(body * 0.5, range * 0.18)
      ) {
        match = {
          kind: 'hammer',
          shortTag: 'HAM',
          fullName: 'Hammer',
          direction: 'bullish',
          anchorPrice: c.low,
        };
      } else if (
        inUptrend &&
        upperWick >= body * 2.0 &&
        lowerWick <= Math.max(body * 0.5, range * 0.18)
      ) {
        match = {
          kind: 'shooting_star',
          shortTag: 'STAR',
          fullName: 'Shooting Star',
          direction: 'bearish',
          anchorPrice: c.high,
        };
      }
    }

    // Priority 4: Inside Bar (allows equal-tick high or low while strictly compressing range)
    if (
      !match &&
      settings.showInsideBar &&
      p1Range >= barAtr * 0.6 &&
      c.high <= p1.high &&
      c.low >= p1.low &&
      (c.high < p1.high || c.low > p1.low) &&
      range <= p1Range * 0.85
    ) {
      match = {
        kind: 'inside_bar',
        shortTag: 'IB',
        fullName: 'Inside Bar',
        direction: 'neutral',
        anchorPrice: c.high,
      };
    }

    // Priority 5: Doji
    if (!match && settings.showDoji && range >= barAtr * 0.45 && body <= range * 0.1) {
      match = {
        kind: 'doji',
        shortTag: 'DOJI',
        fullName: 'Doji',
        direction: 'neutral',
        anchorPrice: c.high,
      };
    }

    if (!match) continue;
    if (settings.directionFilter === 'bullish' && match.direction !== 'bullish') continue;
    if (settings.directionFilter === 'bearish' && match.direction !== 'bearish') continue;
    if (match.direction === 'bullish' && !settings.bullishStyle.enabled) continue;
    if (match.direction === 'bearish' && !settings.bearishStyle.enabled) continue;
    if (match.direction === 'neutral' && !settings.neutralStyle.enabled) continue;

    detected.push({
      id: `${match.kind}-${i}`,
      barIndex: i,
      timeSec,
      ...match,
    });
  }

  const maxLabels = Math.max(5, Math.min(100, Math.round(settings.maxLabels || 25)));
  const trimmed = detected.length > maxLabels ? detected.slice(detected.length - maxLabels) : detected;

  let bullishCount = 0;
  let bearishCount = 0;
  let neutralCount = 0;
  for (const p of trimmed) {
    if (p.direction === 'bullish') bullishCount += 1;
    else if (p.direction === 'bearish') bearishCount += 1;
    else neutralCount += 1;
  }

  return {
    patterns: trimmed,
    bullishCount,
    bearishCount,
    neutralCount,
  };
}

// ============================================================================
// 3. LINEAR REGRESSION CHANNEL (+ PEARSON R² CORRELATION)
// ============================================================================

export interface LinRegChannelComputedResult {
  startIndex: number;
  endIndex: number;
  startTimeSec: number;
  endTimeSec: number;
  lengthUsed: number;
  slope: number;
  stdDev: number;
  rSquared: number;
  midStart: number;
  midEnd: number;
  upperStart: number;
  upperEnd: number;
  lowerStart: number;
  lowerEnd: number;
  innerUpperStart: number;
  innerUpperEnd: number;
  innerLowerStart: number;
  innerLowerEnd: number;
  stepSec: number;
}

export function computeLinRegChannel(
  candles: readonly CanonicalCandle[],
  settings: LinRegChannelSettings,
): LinRegChannelComputedResult | null {
  const n = candles.length;
  if (n < 5) return null;

  const requestedLen =
    settings.coordinateMode === 'custom' && settings.customLength
      ? settings.customLength
      : settings.length;
  const len = Math.max(5, Math.min(n, Math.round(requestedLen || 100)));
  const startIdx = n - len;
  const endIdx = n - 1;

  // Compute exact OLS y = a + b * x for x = 0 .. m-1
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = startIdx; i <= endIdx; i += 1) {
    const y = getLinRegSource(candles[i], settings.source);
    if (!Number.isFinite(y)) continue;
    xs.push(i - startIdx);
    ys.push(y);
  }
  const m = ys.length;
  if (m < 4) return null;

  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < m; i += 1) {
    sumX += xs[i];
    sumY += ys[i];
  }
  const meanX = sumX / m;
  const meanY = sumY / m;

  let covXY = 0;
  let varX = 0;
  let varY = 0;
  for (let i = 0; i < m; i += 1) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    covXY += dx * dy;
    varX += dx * dx;
    varY += dy * dy;
  }

  const slope = varX > 1e-12 ? covXY / varX : 0;
  const intercept = meanY - slope * meanX;

  let residSqSum = 0;
  for (let i = 0; i < m; i += 1) {
    const fitted = intercept + slope * xs[i];
    const err = ys[i] - fitted;
    residSqSum += err * err;
  }
  const stdDev = Math.sqrt(Math.max(0, residSqSum / m));
  const rSquared =
    varX > 1e-12 && varY > 1e-12
      ? Math.max(0, Math.min(1, (covXY * covXY) / (varX * varY)))
      : 0;

  const xLast = endIdx - startIdx;
  const midStart = intercept;
  const midEnd = intercept + slope * xLast;

  const uMult = Math.max(0.25, Math.min(5, settings.upperMult || 2));
  const lMult = Math.max(0.25, Math.min(5, settings.lowerMult || 2));

  // Estimate stepSec from median recent delta for clean right-extension projection
  let stepSec = 60;
  if (n >= 2) {
    const diffs: number[] = [];
    for (let i = Math.max(1, n - 25); i < n; i += 1) {
      const d = Math.round((candles[i].openTimeMs - candles[i - 1].openTimeMs) / 1000);
      if (d > 0) diffs.push(d);
    }
    if (diffs.length > 0) {
      diffs.sort((a, b) => a - b);
      stepSec = diffs[Math.floor(diffs.length / 2)];
    }
  }

  return {
    startIndex: startIdx,
    endIndex: endIdx,
    startTimeSec: toSec(candles[startIdx].openTimeMs),
    endTimeSec: toSec(candles[endIdx].openTimeMs),
    lengthUsed: len,
    slope,
    stdDev,
    rSquared,
    midStart,
    midEnd,
    upperStart: midStart + uMult * stdDev,
    upperEnd: midEnd + uMult * stdDev,
    lowerStart: midStart - lMult * stdDev,
    lowerEnd: midEnd - lMult * stdDev,
    innerUpperStart: midStart + stdDev,
    innerUpperEnd: midEnd + stdDev,
    innerLowerStart: midStart - stdDev,
    innerLowerEnd: midEnd - stdDev,
    stepSec,
  };
}

// ============================================================================
// 4. ZIGZAG WITH % MOVE, POINT DELTA & LIVE TRAILING LEG
// ============================================================================

export interface ZigZagPivot {
  barIndex: number;
  timeSec: number;
  price: number;
  kind: 'high' | 'low';
  confirmed: boolean;
}

export interface ZigZagLeg {
  from: ZigZagPivot;
  to: ZigZagPivot;
  direction: 'bullish' | 'bearish';
  deltaPrice: number;
  deltaPct: number;
  bars: number;
  confirmed: boolean;
}

export interface ZigZagComputedResult {
  pivots: ZigZagPivot[];
  legs: ZigZagLeg[];
  lastDirection: 'bullish' | 'bearish' | 'neutral';
  lastLegPct: number;
}

export function computeZigZag(
  candles: readonly CanonicalCandle[],
  settings: ZigZagSettings,
): ZigZagComputedResult | null {
  const n = candles.length;
  if (n < 5) return null;

  const lookback =
    settings.coordinateMode === 'custom' && settings.customLookbackBars
      ? Math.min(n, Math.max(20, settings.customLookbackBars))
      : n;
  const startIdx = n - lookback;

  const devFrac = Math.max(0.002, Math.min(0.3, (settings.deviationPct || 3) / 100));
  const atrMult = Math.max(0.5, Math.min(12, settings.atrMult || 2.5));
  const minDepth = Math.max(2, Math.min(25, Math.round(settings.depth || 5)));
  const atrWin = settings.mode === 'atr' ? computeWilderAtrWindow(candles, startIdx, 14) : null;

  const reversalMet = (fromPrice: number, toPrice: number, barIdx: number): boolean => {
    const move = Math.abs(toPrice - fromPrice);
    if (settings.mode === 'atr' && atrWin) {
      const thresh = (atrWin.atr[barIdx - atrWin.offset] ?? 0) * atrMult;
      return thresh > 1e-12 ? move >= thresh : false;
    }
    return fromPrice > 1e-12 ? move / fromPrice >= devFrac : false;
  };

  // Scan (fromExclusive .. toInclusive] to seed exact swing extreme without missing intra-depth peaks/troughs
  const findBestHighInRange = (fromExcl: number, toIncl: number): { idx: number; price: number } => {
    let bestIdx = toIncl;
    let bestPrice = candles[toIncl].high;
    for (let k = fromExcl + 1; k <= toIncl; k += 1) {
      const h = candles[k].high;
      if (Number.isFinite(h) && h >= bestPrice) {
        bestPrice = h;
        bestIdx = k;
      }
    }
    return { idx: bestIdx, price: bestPrice };
  };
  const findBestLowInRange = (fromExcl: number, toIncl: number): { idx: number; price: number } => {
    let bestIdx = toIncl;
    let bestPrice = candles[toIncl].low;
    for (let k = fromExcl + 1; k <= toIncl; k += 1) {
      const l = candles[k].low;
      if (Number.isFinite(l) && l <= bestPrice) {
        bestPrice = l;
        bestIdx = k;
      }
    }
    return { idx: bestIdx, price: bestPrice };
  };

  // Seed initial pivot from first finite bar
  let firstValid = startIdx;
  while (
    firstValid < n &&
    (!Number.isFinite(candles[firstValid].high) || !Number.isFinite(candles[firstValid].low))
  ) {
    firstValid += 1;
  }
  if (firstValid >= n - 2) return null;

  const pivots: ZigZagPivot[] = [];
  let trend: 1 | -1 | 0 = 0; // 1 = seeking higher high, -1 = seeking lower low
  let extIdx = firstValid;
  let extPriceHigh = candles[firstValid].high;
  let extPriceLow = candles[firstValid].low;
  let extHighIdx = firstValid;
  let extLowIdx = firstValid;

  for (let i = firstValid + 1; i < n; i += 1) {
    const c = candles[i];
    if (!Number.isFinite(c.high) || !Number.isFinite(c.low)) continue;

    if (trend === 0) {
      if (c.high > extPriceHigh) {
        extPriceHigh = c.high;
        extHighIdx = i;
      }
      if (c.low < extPriceLow) {
        extPriceLow = c.low;
        extLowIdx = i;
      }
      if (i - extLowIdx >= minDepth && reversalMet(extPriceLow, c.high, i)) {
        pivots.push({
          barIndex: extLowIdx,
          timeSec: toSec(candles[extLowIdx].openTimeMs),
          price: extPriceLow,
          kind: 'low',
          confirmed: true,
        });
        trend = 1;
        const bestH = findBestHighInRange(extLowIdx, i);
        extIdx = bestH.idx;
        extPriceHigh = bestH.price;
      } else if (i - extHighIdx >= minDepth && reversalMet(extPriceHigh, c.low, i)) {
        pivots.push({
          barIndex: extHighIdx,
          timeSec: toSec(candles[extHighIdx].openTimeMs),
          price: extPriceHigh,
          kind: 'high',
          confirmed: true,
        });
        trend = -1;
        const bestL = findBestLowInRange(extHighIdx, i);
        extIdx = bestL.idx;
        extPriceLow = bestL.price;
      }
    } else if (trend === 1) {
      if (c.high >= extPriceHigh) {
        extPriceHigh = c.high;
        extIdx = i;
      } else if (i - extIdx >= minDepth && reversalMet(extPriceHigh, c.low, i)) {
        pivots.push({
          barIndex: extIdx,
          timeSec: toSec(candles[extIdx].openTimeMs),
          price: extPriceHigh,
          kind: 'high',
          confirmed: true,
        });
        trend = -1;
        const bestL = findBestLowInRange(extIdx, i);
        extIdx = bestL.idx;
        extPriceLow = bestL.price;
      }
    } else {
      if (c.low <= extPriceLow) {
        extPriceLow = c.low;
        extIdx = i;
      } else if (i - extIdx >= minDepth && reversalMet(extPriceLow, c.high, i)) {
        pivots.push({
          barIndex: extIdx,
          timeSec: toSec(candles[extIdx].openTimeMs),
          price: extPriceLow,
          kind: 'low',
          confirmed: true,
        });
        trend = 1;
        const bestH = findBestHighInRange(extIdx, i);
        extIdx = bestH.idx;
        extPriceHigh = bestH.price;
      }
    }
  }

  // Append unconfirmed trailing extreme pivot if enabled and distinct from last confirmed
  if (settings.showUnconfirmedLeg && pivots.length > 0 && trend !== 0) {
    const lastConf = pivots[pivots.length - 1];
    const trailingPrice = trend === 1 ? extPriceHigh : extPriceLow;
    if (extIdx > lastConf.barIndex) {
      pivots.push({
        barIndex: extIdx,
        timeSec: toSec(candles[extIdx].openTimeMs),
        price: trailingPrice,
        kind: trend === 1 ? 'high' : 'low',
        confirmed: false,
      });
    }
  }

  if (pivots.length < 2) {
    return { pivots, legs: [], lastDirection: 'neutral', lastLegPct: 0 };
  }

  const legs: ZigZagLeg[] = [];
  for (let i = 1; i < pivots.length; i += 1) {
    const from = pivots[i - 1];
    const to = pivots[i];
    const deltaPrice = to.price - from.price;
    const deltaPct = from.price > 1e-12 ? (deltaPrice / from.price) * 100 : 0;
    legs.push({
      from,
      to,
      direction: deltaPrice >= 0 ? 'bullish' : 'bearish',
      deltaPrice,
      deltaPct,
      bars: Math.max(1, to.barIndex - from.barIndex),
      confirmed: to.confirmed,
    });
  }

  const lastLeg = legs[legs.length - 1];
  return {
    pivots,
    legs,
    lastDirection: lastLeg ? lastLeg.direction : 'neutral',
    lastLegPct: lastLeg ? lastLeg.deltaPct : 0,
  };
}
