/**
 * Tier 3 Technical Indicator Pure Math Engines
 *
 * Self-contained, O(N) TradingView-parity mathematical implementations for:
 * - Overlays:
 *   1. Keltner Channels (KC)
 *   2. Donchian Channels (DC)
 *   3. Hull Moving Average (HMA)
 *   4. Weighted Moving Average (WMA)
 *   5. Double Exponential Moving Average (DEMA)
 *   6. Chandelier Exit (CE)
 * - Oscillators:
 *   7. TTM Squeeze (Momentum Histogram + Squeeze ON/OFF/Neutral Dots)
 *   8. Money Flow Index (MFI)
 *   9. On-Balance Volume (OBV + Signal SMA)
 *  10. Commodity Channel Index (CCI)
 *  11. Williams %R (%R)
 */

import type { UTCTimestamp } from '../tv-engine';
import type { CanonicalCandle } from '../types/market';

export interface Tier3LinePoint {
  time: UTCTimestamp;
  value: number;
}

export interface Tier3HistogramPoint {
  time: UTCTimestamp;
  value: number;
  color?: string;
}

export type Tier3ClosePoint = Pick<CanonicalCandle, 'openTimeMs' | 'close'>;

function toUtcSec(openTimeMs: number): UTCTimestamp {
  return Math.floor(openTimeMs / 1000) as UTCTimestamp;
}

// ---------------------------------------------------------------------------
// Internal helpers (zero circular dependency with indicators.ts)
// ---------------------------------------------------------------------------

function computeSmaLocal(candles: readonly Tier3ClosePoint[], period: number): Tier3LinePoint[] {
  const p = Math.max(1, Math.min(500, Math.floor(period)));
  const n = candles.length;
  if (n < p) return [];
  const out: Tier3LinePoint[] = [];
  let sum = 0;
  let invalid = 0;
  for (let i = 0; i < n; i += 1) {
    const v = candles[i].close;
    if (Number.isFinite(v)) sum += v;
    else invalid += 1;
    if (i >= p) {
      const old = candles[i - p].close;
      if (Number.isFinite(old)) sum -= old;
      else invalid -= 1;
    }
    if (i >= p - 1 && invalid === 0) {
      // Periodic exact re-anchor every 512 bars to prevent floating-point drift
      if (((i + 1) & 511) === 0) {
        let exact = 0;
        for (let k = i - p + 1; k <= i; k += 1) exact += candles[k].close;
        sum = exact;
      }
      out.push({ time: toUtcSec(candles[i].openTimeMs), value: sum / p });
    }
  }
  return out;
}

function computeEmaLocal(candles: readonly Tier3ClosePoint[], period: number): Tier3LinePoint[] {
  const p = Math.max(1, Math.min(500, Math.floor(period)));
  const n = candles.length;
  if (n < p) return [];
  const k = 2 / (p + 1);
  // Seed from first p finite values starting at index 0..p-1
  let seedSum = 0;
  let validCount = 0;
  let seedEnd = -1;
  for (let i = 0; i < n; i += 1) {
    const v = candles[i].close;
    if (!Number.isFinite(v)) continue;
    seedSum += v;
    validCount += 1;
    if (validCount === p) {
      seedEnd = i;
      break;
    }
  }
  if (seedEnd < 0) return [];
  let ema = seedSum / p;
  const out: Tier3LinePoint[] = [{ time: toUtcSec(candles[seedEnd].openTimeMs), value: ema }];
  for (let i = seedEnd + 1; i < n; i += 1) {
    const v = candles[i].close;
    if (!Number.isFinite(v)) continue;
    ema = (v - ema) * k + ema;
    out.push({ time: toUtcSec(candles[i].openTimeMs), value: ema });
  }
  return out;
}

function computeTrueRangeArray(candles: readonly CanonicalCandle[]): Float64Array {
  const n = candles.length;
  const tr = new Float64Array(n);
  if (n === 0) return tr;
  const r0 = candles[0].high - candles[0].low;
  tr[0] = Number.isFinite(r0) && r0 > 0 ? r0 : 0;
  let prevClose = Number.isFinite(candles[0].close) ? candles[0].close : 0;
  for (let i = 1; i < n; i += 1) {
    const c = candles[i];
    const h = c.high;
    const l = c.low;
    if (Number.isFinite(h) && Number.isFinite(l)) {
      const raw = Math.max(h - l, Math.abs(h - prevClose), Math.abs(l - prevClose));
      tr[i] = Number.isFinite(raw) && raw > 0 ? raw : 0;
    } else {
      tr[i] = 0;
    }
    if (Number.isFinite(c.close)) prevClose = c.close;
  }
  return tr;
}

function computeAtrLocal(candles: readonly CanonicalCandle[], period: number): Tier3LinePoint[] {
  const p = Math.max(1, Math.min(200, Math.floor(period)));
  const n = candles.length;
  if (n < p) return [];
  const tr = computeTrueRangeArray(candles);
  let sum = 0;
  for (let i = 0; i < p; i += 1) sum += tr[i];
  let atr = sum / p;
  const out: Tier3LinePoint[] = new Array(n - p + 1);
  out[0] = { time: toUtcSec(candles[p - 1].openTimeMs), value: atr };
  for (let i = p; i < n; i += 1) {
    atr = (atr * (p - 1) + tr[i]) / p;
    out[i - p + 1] = { time: toUtcSec(candles[i].openTimeMs), value: atr };
  }
  return out;
}

/**
 * O(N) sliding window maximum/minimum via monotonic deque.
 * Falls back cleanly on non-finite elements without polluting the deque.
 */
function slidingExtremes(
  values: readonly number[],
  period: number,
  mode: 'max' | 'min',
): Float64Array {
  const n = values.length;
  const p = Math.max(1, Math.floor(period));
  const out = new Float64Array(n);
  out.fill(Number.NaN);
  if (n < p) return out;

  const dq = new Int32Array(n);
  let head = 0;
  let tail = 0;
  const isMax = mode === 'max';

  for (let i = 0; i < n; i += 1) {
    const v = values[i];
    if (Number.isFinite(v)) {
      while (tail > head) {
        const backVal = values[dq[tail - 1]];
        if (isMax ? backVal <= v : backVal >= v) tail -= 1;
        else break;
      }
      dq[tail++] = i;
    }
    const winStart = i - p + 1;
    while (head < tail && dq[head] < winStart) head += 1;
    if (i >= p - 1 && head < tail) {
      out[i] = values[dq[head]];
    }
  }
  return out;
}

function smaOfLinePointsLocal(pts: readonly Tier3LinePoint[], period: number): Tier3LinePoint[] {
  const p = Math.max(1, Math.floor(period));
  if (pts.length < p) return [];
  if (p === 1) return pts.slice();
  const out: Tier3LinePoint[] = [];
  let sum = 0;
  for (let i = 0; i < pts.length; i += 1) {
    sum += pts[i].value;
    if (i >= p) sum -= pts[i - p].value;
    if (i >= p - 1) {
      if (((i + 1) & 511) === 0) {
        let exact = 0;
        for (let k = i - p + 1; k <= i; k += 1) exact += pts[k].value;
        sum = exact;
      }
      out.push({ time: pts[i].time, value: sum / p });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 1. Weighted Moving Average (WMA) — O(N) with 512-bar drift re-anchoring
// ---------------------------------------------------------------------------
export function calculateWmaPoints(
  candles: readonly Tier3ClosePoint[],
  period = 20,
): Tier3LinePoint[] {
  const p = Math.max(1, Math.min(500, Math.floor(period)));
  const n = candles.length;
  if (n < p) return [];
  if (p === 1) {
    const out: Tier3LinePoint[] = [];
    for (let i = 0; i < n; i += 1) {
      if (Number.isFinite(candles[i].close)) {
        out.push({ time: toUtcSec(candles[i].openTimeMs), value: candles[i].close });
      }
    }
    return out;
  }

  const denom = (p * (p + 1)) / 2;
  const out: Tier3LinePoint[] = [];

  let plainSum = 0;
  let weightedSum = 0;
  let invalid = 0;
  let needExact = true;

  for (let i = 0; i < n; i += 1) {
    const v = candles[i].close;
    if (!Number.isFinite(v)) invalid += 1;
    if (i >= p && !Number.isFinite(candles[i - p].close)) invalid -= 1;

    if (i < p - 1) {
      continue;
    }

    if (invalid > 0) {
      needExact = true;
      continue;
    }

    if (needExact || ((i + 1) & 511) === 0) {
      plainSum = 0;
      weightedSum = 0;
      for (let k = 0; k < p; k += 1) {
        const val = candles[i - p + 1 + k].close;
        plainSum += val;
        weightedSum += (k + 1) * val;
      }
      needExact = false;
    } else {
      const oldVal = candles[i - p].close;
      weightedSum = weightedSum - plainSum + p * v;
      plainSum = plainSum - oldVal + v;
    }

    out.push({ time: toUtcSec(candles[i].openTimeMs), value: weightedSum / denom });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 2. Hull Moving Average (HMA) — TradingView `ta.hma(src, len)` parity
//    HMA(n) = WMA(2 * WMA(n/2) - WMA(n), floor(sqrt(n)))
// ---------------------------------------------------------------------------
export function calculateHmaPoints(
  candles: readonly Tier3ClosePoint[],
  period = 9,
): Tier3LinePoint[] {
  const p = Math.max(1, Math.min(500, Math.floor(period)));
  if (candles.length < p) return [];
  if (p === 1) return calculateWmaPoints(candles, 1);

  const half = Math.max(1, Math.floor(p / 2));
  const sqrtP = Math.max(1, Math.floor(Math.sqrt(p)));

  const wmaHalf = calculateWmaPoints(candles, half);
  const wmaFull = calculateWmaPoints(candles, p);
  if (wmaFull.length === 0 || wmaHalf.length === 0) return [];

  // O(N) two-pointer merge scan (both arrays are strictly ascending by time; zero Map allocation)
  const diffSeries: Tier3ClosePoint[] = [];
  let hIdx = 0;
  for (let i = 0; i < wmaFull.length; i += 1) {
    const tSec = Number(wmaFull[i].time);
    while (hIdx < wmaHalf.length && Number(wmaHalf[hIdx].time) < tSec) {
      hIdx += 1;
    }
    if (hIdx < wmaHalf.length && Number(wmaHalf[hIdx].time) === tSec) {
      diffSeries.push({
        openTimeMs: tSec * 1000,
        close: 2 * wmaHalf[hIdx].value - wmaFull[i].value,
      });
    }
  }

  return calculateWmaPoints(diffSeries, sqrtP);
}

// ---------------------------------------------------------------------------
// 3. Double Exponential Moving Average (DEMA) — 2 * EMA(n) - EMA(EMA(n))
// ---------------------------------------------------------------------------
export function calculateDemaPoints(
  candles: readonly Tier3ClosePoint[],
  period = 20,
): Tier3LinePoint[] {
  const p = Math.max(1, Math.min(500, Math.floor(period)));
  if (candles.length < p * 2 - 1) return [];

  const ema1 = computeEmaLocal(candles, p);
  if (ema1.length < p) return [];

  const ema1Candles: Tier3ClosePoint[] = new Array(ema1.length);
  for (let i = 0; i < ema1.length; i += 1) {
    ema1Candles[i] = { openTimeMs: Number(ema1[i].time) * 1000, close: ema1[i].value };
  }
  const ema2 = computeEmaLocal(ema1Candles, p);
  if (ema2.length === 0) return [];

  const offset = ema1.length - ema2.length;
  const out: Tier3LinePoint[] = [];
  for (let i = 0; i < ema2.length; i += 1) {
    const e1 = ema1[i + offset];
    const e2 = ema2[i];
    if (!e1 || e1.time !== e2.time) continue;
    out.push({ time: e2.time, value: 2 * e1.value - e2.value });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 4. Keltner Channels (KC) — EMA/SMA Basis ± Multiplier * Wilder ATR
// ---------------------------------------------------------------------------
export interface KeltnerChannelResult {
  upper: Tier3LinePoint[];
  basis: Tier3LinePoint[];
  lower: Tier3LinePoint[];
}

export function calculateKeltnerChannels(
  candles: readonly CanonicalCandle[],
  sourceCandles: readonly Tier3ClosePoint[],
  period = 20,
  atrPeriod = 10,
  multiplier = 2.0,
  useEma = true,
): KeltnerChannelResult {
  const p = Math.max(1, Math.min(500, Math.floor(period)));
  const ap = Math.max(1, Math.min(200, Math.floor(atrPeriod)));
  const mult = Math.max(0.1, Math.min(20, Number.isFinite(multiplier) ? multiplier : 2.0));
  if (candles.length < Math.max(p, ap)) {
    return { upper: [], basis: [], lower: [] };
  }

  const basisPts = useEma ? computeEmaLocal(sourceCandles, p) : computeSmaLocal(sourceCandles, p);
  const atrPts = computeAtrLocal(candles, ap);
  if (basisPts.length === 0 || atrPts.length === 0) {
    return { upper: [], basis: [], lower: [] };
  }

  // O(N) two-pointer merge scan (strictly ascending timestamps; zero Map allocation)
  const upper: Tier3LinePoint[] = [];
  const basis: Tier3LinePoint[] = [];
  const lower: Tier3LinePoint[] = [];

  let aIdx = 0;
  for (let i = 0; i < basisPts.length; i += 1) {
    const bp = basisPts[i];
    const tSec = Number(bp.time);
    while (aIdx < atrPts.length && Number(atrPts[aIdx].time) < tSec) {
      aIdx += 1;
    }
    if (aIdx >= atrPts.length || Number(atrPts[aIdx].time) !== tSec) continue;
    const band = mult * atrPts[aIdx].value;
    upper.push({ time: bp.time, value: bp.value + band });
    basis.push(bp);
    lower.push({ time: bp.time, value: bp.value - band });
  }

  return { upper, basis, lower };
}

// ---------------------------------------------------------------------------
// 5. Donchian Channels (DC) — O(N) Monotonic Deque Highest High / Lowest Low
// ---------------------------------------------------------------------------
export interface DonchianChannelResult {
  upper: Tier3LinePoint[];
  basis: Tier3LinePoint[];
  lower: Tier3LinePoint[];
}

export function calculateDonchianChannels(
  candles: readonly CanonicalCandle[],
  period = 20,
): DonchianChannelResult {
  const p = Math.max(2, Math.min(500, Math.floor(period)));
  const n = candles.length;
  if (n < p) return { upper: [], basis: [], lower: [] };

  const highs = new Array<number>(n);
  const lows = new Array<number>(n);
  for (let i = 0; i < n; i += 1) {
    highs[i] = candles[i].high;
    lows[i] = candles[i].low;
  }
  const hh = slidingExtremes(highs, p, 'max');
  const ll = slidingExtremes(lows, p, 'min');

  const upper: Tier3LinePoint[] = [];
  const basis: Tier3LinePoint[] = [];
  const lower: Tier3LinePoint[] = [];

  for (let i = p - 1; i < n; i += 1) {
    const c = candles[i];
    if (!Number.isFinite(c.high) || !Number.isFinite(c.low)) continue;
    const hVal = hh[i];
    const lVal = ll[i];
    if (!Number.isFinite(hVal) || !Number.isFinite(lVal)) continue;
    const t = toUtcSec(c.openTimeMs);
    upper.push({ time: t, value: hVal });
    lower.push({ time: t, value: lVal });
    basis.push({ time: t, value: (hVal + lVal) / 2 });
  }

  return { upper, basis, lower };
}

// ---------------------------------------------------------------------------
// 6. Chandelier Exit (CE) — Chuck LeBeau / TradingView ATR Trailing Stop
// ---------------------------------------------------------------------------
export interface ChandelierExitResult {
  main: Tier3LinePoint[];
  longStop: Tier3LinePoint[];
  shortStop: Tier3LinePoint[];
  trend: Array<{ time: UTCTimestamp; value: 1 | -1 }>;
}

export function calculateChandelierExit(
  candles: readonly CanonicalCandle[],
  period = 22,
  multiplier = 3.0,
  useClose = true,
): ChandelierExitResult {
  const p = Math.max(1, Math.min(200, Math.floor(period)));
  const mult = Math.max(0.1, Math.min(20, Number.isFinite(multiplier) ? multiplier : 3.0));
  const n = candles.length;
  if (n < p) {
    return { main: [], longStop: [], shortStop: [], trend: [] };
  }

  const atrPts = computeAtrLocal(candles, p);
  if (atrPts.length === 0) {
    return { main: [], longStop: [], shortStop: [], trend: [] };
  }

  const hiSrc = new Array<number>(n);
  const loSrc = new Array<number>(n);
  for (let i = 0; i < n; i += 1) {
    hiSrc[i] = useClose ? candles[i].close : candles[i].high;
    loSrc[i] = useClose ? candles[i].close : candles[i].low;
  }
  const hh = slidingExtremes(hiSrc, p, 'max');
  const ll = slidingExtremes(loSrc, p, 'min');

  const main: Tier3LinePoint[] = [];
  const longStop: Tier3LinePoint[] = [];
  const shortStop: Tier3LinePoint[] = [];
  const trend: Array<{ time: UTCTimestamp; value: 1 | -1 }> = [];

  let prevLong = Number.NaN;
  let prevShort = Number.NaN;
  let prevDir: 1 | -1 = 1;
  let lastFiniteClose = Number.NaN;
  let initialized = false;

  for (let k = 0; k < atrPts.length; k += 1) {
    const i = k + p - 1;
    const hVal = hh[i];
    const lVal = ll[i];
    const closeVal = candles[i].close;
    if (
      !Number.isFinite(hVal) ||
      !Number.isFinite(lVal) ||
      !Number.isFinite(closeVal) ||
      !Number.isFinite(candles[i].high) ||
      !Number.isFinite(candles[i].low)
    ) {
      continue;
    }

    const atrBand = mult * atrPts[k].value;
    const rawLong = hVal - atrBand;
    const rawShort = lVal + atrBand;

    let curLong = rawLong;
    let curShort = rawShort;
    let curDir: 1 | -1 = 1;

    if (!initialized) {
      curDir = 1;
      initialized = true;
    } else {
      const prevClose = Number.isFinite(lastFiniteClose) ? lastFiniteClose : closeVal;
      curLong = prevClose > prevLong ? Math.max(rawLong, prevLong) : rawLong;
      curShort = prevClose < prevShort ? Math.min(rawShort, prevShort) : rawShort;
      if (closeVal > prevShort) curDir = 1;
      else if (closeVal < prevLong) curDir = -1;
      else curDir = prevDir;
    }

    prevLong = curLong;
    prevShort = curShort;
    prevDir = curDir;
    lastFiniteClose = closeVal;

    const t = atrPts[k].time;
    longStop.push({ time: t, value: curLong });
    shortStop.push({ time: t, value: curShort });
    main.push({ time: t, value: curDir === 1 ? curLong : curShort });
    trend.push({ time: t, value: curDir });
  }

  return { main, longStop, shortStop, trend };
}

// ---------------------------------------------------------------------------
// 7. TTM Squeeze — John Carter / LazyBear BB-inside-KC + LinReg Momentum
// ---------------------------------------------------------------------------
export interface TtmSqueezeResult {
  histogram: Tier3HistogramPoint[];
  momentum: Tier3LinePoint[];
  sqzOn: Tier3LinePoint[];
  sqzOff: Tier3LinePoint[];
  sqzNo: Tier3LinePoint[];
  squeezeState: Array<{ time: UTCTimestamp; state: 'on' | 'off' | 'no' }>;
}

export function calculateTtmSqueeze(
  candles: readonly CanonicalCandle[],
  bbLength = 20,
  bbMult = 2.0,
  kcLength = 20,
  kcMult = 1.5,
): TtmSqueezeResult {
  const bbL = Math.max(2, Math.min(200, Math.floor(bbLength)));
  const bbM = Math.max(0.1, Math.min(10, Number.isFinite(bbMult) ? bbMult : 2.0));
  const kcL = Math.max(2, Math.min(200, Math.floor(kcLength)));
  const kcM = Math.max(0.1, Math.min(10, Number.isFinite(kcMult) ? kcMult : 1.5));
  const n = candles.length;
  const minBars = Math.max(bbL, kcL);
  if (n < minBars) {
    return { histogram: [], momentum: [], sqzOn: [], sqzOff: [], sqzNo: [], squeezeState: [] };
  }

  const closes = new Float64Array(n);
  const highs = new Array<number>(n);
  const lows = new Array<number>(n);
  for (let i = 0; i < n; i += 1) {
    closes[i] = candles[i].close;
    highs[i] = candles[i].high;
    lows[i] = candles[i].low;
  }

  const tr = computeTrueRangeArray(candles);
  const hhKc = slidingExtremes(highs, kcL, 'max');
  const llKc = slidingExtremes(lows, kcL, 'min');

  // Precompute BB upper/lower and KC upper/lower arrays indexed by bar i
  const upperBB = new Float64Array(n).fill(Number.NaN);
  const lowerBB = new Float64Array(n).fill(Number.NaN);
  const upperKC = new Float64Array(n).fill(Number.NaN);
  const lowerKC = new Float64Array(n).fill(Number.NaN);
  const delta = new Float64Array(n).fill(Number.NaN);

  // O(N) Shifted-Anchor Sliding Variance for BB (re-anchored every 512 bars; zero float cancellation)
  let bbAnchor = Number.isFinite(closes[0]) ? closes[0] : 0;
  let bbSum = 0;
  let bbSumSq = 0;
  let bbInvalid = 0;
  let bbNeedExact = true;
  for (let i = 0; i < n; i += 1) {
    const c = closes[i];
    if (!Number.isFinite(c)) bbInvalid += 1;
    if (i >= bbL && !Number.isFinite(closes[i - bbL])) bbInvalid -= 1;
    if (i < bbL - 1) continue;
    if (bbInvalid > 0) {
      bbNeedExact = true;
      continue;
    }
    if (bbNeedExact || ((i + 1) & 511) === 0) {
      bbAnchor = closes[i];
      bbSum = 0;
      bbSumSq = 0;
      for (let k = i - bbL + 1; k <= i; k += 1) {
        const dx = closes[k] - bbAnchor;
        bbSum += dx;
        bbSumSq += dx * dx;
      }
      bbNeedExact = false;
    } else {
      const oldDx = closes[i - bbL] - bbAnchor;
      const newDx = c - bbAnchor;
      bbSum += newDx - oldDx;
      bbSumSq += newDx * newDx - oldDx * oldDx;
    }
    const meanDx = bbSum / bbL;
    const variance = Math.max(0, bbSumSq / bbL - meanDx * meanDx);
    const mean = bbAnchor + meanDx;
    const std = Math.sqrt(variance);
    upperBB[i] = mean + bbM * std;
    lowerBB[i] = mean - bbM * std;
  }

  // Rolling KC (SMA(close, kcL) ± kcMult * SMA(TR, kcL)) + LazyBear delta source
  let kcCloseSum = 0;
  let kcTrSum = 0;
  let kcInvalid = 0;
  for (let i = 0; i < n; i += 1) {
    const c = closes[i];
    if (Number.isFinite(c)) kcCloseSum += c;
    else kcInvalid += 1;
    kcTrSum += tr[i];
    if (i >= kcL) {
      const old = closes[i - kcL];
      if (Number.isFinite(old)) kcCloseSum -= old;
      else kcInvalid -= 1;
      kcTrSum -= tr[i - kcL];
    }
    if (i >= kcL - 1 && kcInvalid === 0) {
      if (((i + 1) & 511) === 0) {
        let exactC = 0;
        let exactT = 0;
        for (let k = i - kcL + 1; k <= i; k += 1) {
          exactC += closes[k];
          exactT += tr[k];
        }
        kcCloseSum = exactC;
        kcTrSum = exactT;
      }
      const ma = kcCloseSum / kcL;
      const rangeMa = kcTrSum / kcL;
      upperKC[i] = ma + kcM * rangeMa;
      lowerKC[i] = ma - kcM * rangeMa;

      const hVal = hhKc[i];
      const lVal = llKc[i];
      if (Number.isFinite(hVal) && Number.isFinite(lVal)) {
        const donchMid = (hVal + lVal) / 2;
        delta[i] = c - (donchMid + ma) / 2;
      }
    }
  }

  // O(N) Sliding OLS Linear Regression endpoint over window `kcL`:
  // S_XY(i) = S_XY(i-1) - (S_Y(i-1) - y_old) + (m - 1) * y_new
  // Re-anchored every 512 bars (or after any NaN gap) for exact numerical stability.
  const m = kcL;
  const meanX = (m - 1) / 2;
  const varX = (m * (m * m - 1)) / 12;

  const histogram: Tier3HistogramPoint[] = [];
  const momentum: Tier3LinePoint[] = [];
  const sqzOn: Tier3LinePoint[] = [];
  const sqzOff: Tier3LinePoint[] = [];
  const sqzNo: Tier3LinePoint[] = [];
  const squeezeState: Array<{ time: UTCTimestamp; state: 'on' | 'off' | 'no' }> = [];

  let prevMom = 0;
  let hasPrevMom = false;
  let deltaInvalid = 0;
  let sumY = 0;
  let sumXY = 0;
  let linregNeedExact = true;

  const firstDeltaBar = kcL - 1;
  const startBar = Math.max(bbL - 1, kcL * 2 - 2);
  for (let i = firstDeltaBar; i < n; i += 1) {
    const yNew = delta[i];
    if (!Number.isFinite(yNew)) deltaInvalid += 1;
    if (i >= firstDeltaBar + m && !Number.isFinite(delta[i - m])) deltaInvalid -= 1;

    if (i < firstDeltaBar + m - 1) continue;
    if (deltaInvalid > 0) {
      linregNeedExact = true;
      continue;
    }

    if (linregNeedExact || ((i + 1) & 511) === 0) {
      sumY = 0;
      sumXY = 0;
      for (let x = 0; x < m; x += 1) {
        const y = delta[i - m + 1 + x];
        sumY += y;
        sumXY += x * y;
      }
      linregNeedExact = false;
    } else {
      const yOld = delta[i - m];
      sumXY = sumXY - (sumY - yOld) + (m - 1) * yNew;
      sumY = sumY - yOld + yNew;
    }

    if (
      i < startBar ||
      !Number.isFinite(upperBB[i]) ||
      !Number.isFinite(lowerBB[i]) ||
      !Number.isFinite(upperKC[i]) ||
      !Number.isFinite(lowerKC[i])
    ) {
      continue;
    }

    const meanY = sumY / m;
    const slope = varX > 0 ? (sumXY - meanX * sumY) / varX : 0;
    const val = meanY + slope * (m - 1 - meanX);

    const t = toUtcSec(candles[i].openTimeMs);
    const barColor =
      val >= 0
        ? !hasPrevMom || val >= prevMom
          ? '#26A69A' // Positive & rising (bright teal)
          : 'rgba(38, 166, 154, 0.45)' // Positive & falling (muted teal)
        : !hasPrevMom || val <= prevMom
          ? '#EF5350' // Negative & falling (bright red)
          : 'rgba(239, 83, 80, 0.45)'; // Negative & rising (muted red)

    prevMom = val;
    hasPrevMom = true;

    histogram.push({ time: t, value: val, color: barColor });
    momentum.push({ time: t, value: val });

    const isOn = lowerBB[i] > lowerKC[i] && upperBB[i] < upperKC[i];
    const isOff = lowerBB[i] < lowerKC[i] && upperBB[i] > upperKC[i];
    if (isOn) {
      sqzOn.push({ time: t, value: 0 });
      squeezeState.push({ time: t, state: 'on' });
    } else if (isOff) {
      sqzOff.push({ time: t, value: 0 });
      squeezeState.push({ time: t, state: 'off' });
    } else {
      sqzNo.push({ time: t, value: 0 });
      squeezeState.push({ time: t, state: 'no' });
    }
  }

  return { histogram, momentum, sqzOn, sqzOff, sqzNo, squeezeState };
}

// ---------------------------------------------------------------------------
// 8. Money Flow Index (MFI) — Volume-Weighted Momentum Oscillator (0–100)
// ---------------------------------------------------------------------------
export function calculateMfiPoints(
  candles: readonly CanonicalCandle[],
  period = 14,
): Tier3LinePoint[] {
  const p = Math.max(2, Math.min(200, Math.floor(period)));
  const n = candles.length;
  if (n <= p) return [];

  const posFlow = new Float64Array(n);
  const negFlow = new Float64Array(n);

  let prevTp = (candles[0].high + candles[0].low + candles[0].close) / 3;
  for (let i = 1; i < n; i += 1) {
    const c = candles[i];
    const tp = (c.high + c.low + c.close) / 3;
    const vol = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 0;
    if (Number.isFinite(tp) && Number.isFinite(prevTp)) {
      const rmf = tp * vol;
      if (tp > prevTp) posFlow[i] = rmf;
      else if (tp < prevTp) negFlow[i] = rmf;
    }
    if (Number.isFinite(tp)) prevTp = tp;
  }

  const out: Tier3LinePoint[] = [];
  let posSum = 0;
  let negSum = 0;
  for (let i = 1; i < n; i += 1) {
    posSum += posFlow[i];
    negSum += negFlow[i];
    if (i > p) {
      posSum -= posFlow[i - p];
      negSum -= negFlow[i - p];
    }
    if (i >= p) {
      if (((i + 1) & 511) === 0) {
        let ep = 0;
        let en = 0;
        for (let k = i - p + 1; k <= i; k += 1) {
          ep += posFlow[k];
          en += negFlow[k];
        }
        posSum = ep;
        negSum = en;
      }
      let mfi: number;
      if (negSum <= 1e-12) {
        mfi = posSum <= 1e-12 ? 50 : 100;
      } else {
        const ratio = posSum / negSum;
        mfi = 100 - 100 / (1 + ratio);
      }
      out.push({
        time: toUtcSec(candles[i].openTimeMs),
        value: Math.max(0, Math.min(100, mfi)),
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 9. On-Balance Volume (OBV) + Optional Signal SMA
// ---------------------------------------------------------------------------
export interface ObvSeriesResult {
  obv: Tier3LinePoint[];
  signal: Tier3LinePoint[];
}

export function calculateObvSeries(
  candles: readonly CanonicalCandle[],
  smaPeriod = 20,
): ObvSeriesResult {
  const n = candles.length;
  if (n === 0) return { obv: [], signal: [] };

  const obv: Tier3LinePoint[] = [];
  let cum = 0;
  let prevClose = Number.NaN;

  for (let i = 0; i < n; i += 1) {
    const c = candles[i];
    const close = c.close;
    const vol = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 0;
    if (!Number.isFinite(close)) continue;
    if (Number.isFinite(prevClose)) {
      if (close > prevClose) cum += vol;
      else if (close < prevClose) cum -= vol;
    }
    prevClose = close;
    obv.push({ time: toUtcSec(c.openTimeMs), value: cum });
  }

  const sp = Math.max(0, Math.min(200, Math.floor(smaPeriod)));
  const signal = sp >= 2 ? smaOfLinePointsLocal(obv, sp) : [];
  return { obv, signal };
}

// ---------------------------------------------------------------------------
// 10. Commodity Channel Index (CCI) — Lambert Mean Deviation Oscillator
// ---------------------------------------------------------------------------
export function calculateCciPoints(
  sourceCandles: readonly Tier3ClosePoint[],
  period = 20,
): Tier3LinePoint[] {
  const p = Math.max(2, Math.min(500, Math.floor(period)));
  const n = sourceCandles.length;
  if (n < p) return [];

  const out: Tier3LinePoint[] = [];
  let sum = 0;
  let invalid = 0;

  for (let i = 0; i < n; i += 1) {
    const v = sourceCandles[i].close;
    if (Number.isFinite(v)) sum += v;
    else invalid += 1;
    if (i >= p) {
      const old = sourceCandles[i - p].close;
      if (Number.isFinite(old)) sum -= old;
      else invalid -= 1;
    }
    if (i >= p - 1 && invalid === 0) {
      if (((i + 1) & 511) === 0) {
        let exact = 0;
        for (let k = i - p + 1; k <= i; k += 1) exact += sourceCandles[k].close;
        sum = exact;
      }
      const mean = sum / p;
      let devSum = 0;
      for (let k = i - p + 1; k <= i; k += 1) {
        devSum += Math.abs(sourceCandles[k].close - mean);
      }
      const meanDev = devSum / p;
      const cci = meanDev > 1e-12 ? (v - mean) / (0.015 * meanDev) : 0;
      out.push({ time: toUtcSec(sourceCandles[i].openTimeMs), value: cci });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 11. Williams %R (%R) — Larry Williams Momentum Oscillator (-100 to 0)
// ---------------------------------------------------------------------------
export function calculateWilliamsRPoints(
  candles: readonly CanonicalCandle[],
  period = 14,
): Tier3LinePoint[] {
  const p = Math.max(2, Math.min(500, Math.floor(period)));
  const n = candles.length;
  if (n < p) return [];

  const highs = new Array<number>(n);
  const lows = new Array<number>(n);
  for (let i = 0; i < n; i += 1) {
    highs[i] = candles[i].high;
    lows[i] = candles[i].low;
  }
  const hh = slidingExtremes(highs, p, 'max');
  const ll = slidingExtremes(lows, p, 'min');

  const out: Tier3LinePoint[] = [];
  for (let i = p - 1; i < n; i += 1) {
    const c = candles[i];
    const hVal = hh[i];
    const lVal = ll[i];
    const closeVal = c.close;
    if (
      !Number.isFinite(c.high) ||
      !Number.isFinite(c.low) ||
      !Number.isFinite(hVal) ||
      !Number.isFinite(lVal) ||
      !Number.isFinite(closeVal)
    ) {
      continue;
    }
    const denom = hVal - lVal;
    const raw = denom > 0 ? ((hVal - closeVal) / denom) * -100 : -50;
    out.push({
      time: toUtcSec(c.openTimeMs),
      value: Math.max(-100, Math.min(0, raw)),
    });
  }
  return out;
}
