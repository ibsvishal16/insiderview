/**
 * Tier 4 Pro Oscillator Math Engines
 *
 * Self-contained, O(N) TradingView-parity mathematical implementations for:
 * 1. Relative Volume (RVOL — Same Time-of-Day or Rolling Window)
 * 2. Chaikin Money Flow (CMF)
 * 3. Accumulation / Distribution Line (A/D Line + Signal SMA)
 * 4. Awesome Oscillator (AO — 5/34 HL2 SMA Histogram)
 * 5. Rate of Change (ROC %)
 * 6. Bollinger Band Width (BBW %)
 * 7. Bollinger %B (%B)
 */

import type { UTCTimestamp } from '../tv-engine';
import type { CanonicalCandle } from '../types/market';

export interface Tier4LinePoint {
  time: UTCTimestamp;
  value: number;
}

export interface Tier4HistogramPoint {
  time: UTCTimestamp;
  value: number;
  color?: string;
}

export type Tier4ClosePoint = Pick<CanonicalCandle, 'openTimeMs' | 'close'>;

function toUtcSec(openTimeMs: number): UTCTimestamp {
  return Math.floor(openTimeMs / 1000) as UTCTimestamp;
}

function smaOfLinePoints(pts: readonly Tier4LinePoint[], period: number): Tier4LinePoint[] {
  const p = Math.max(1, Math.floor(period));
  if (pts.length < p) return [];
  if (p === 1) return pts.slice();
  const out: Tier4LinePoint[] = [];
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
// 1. Relative Volume (RVOL) — Same Time-of-Day average with rolling fallback
//    Uses O(1) circular ring buffers per time-of-day bucket (zero Array.shift)
// ---------------------------------------------------------------------------
export interface RvolColorOptions {
  surgeColor?: string;
  aboveBullColor?: string;
  aboveBearColor?: string;
  belowColor?: string;
}

export interface RvolSeriesResult {
  histogram: Tier4HistogramPoint[];
  ratio: Tier4LinePoint[];
  baseline: Tier4LinePoint[];
  thresholdLine: Tier4LinePoint[];
}

export function resolveRvolBarColor(
  ratio: number,
  threshold: number,
  isBull: boolean,
  colors?: RvolColorOptions,
): string {
  if (ratio >= threshold) return colors?.surgeColor || '#F59E0B';
  if (ratio >= 1.0) {
    return isBull
      ? (colors?.aboveBullColor || 'rgba(8, 153, 129, 0.82)')
      : (colors?.aboveBearColor || 'rgba(242, 54, 69, 0.82)');
  }
  return colors?.belowColor || 'rgba(120, 123, 134, 0.45)';
}

export function calculateRvolSeries(
  candles: readonly CanonicalCandle[],
  lookback = 20,
  threshold = 2.0,
  useTimeOfDay = true,
  colors?: RvolColorOptions,
): RvolSeriesResult {
  const n = candles.length;
  if (n === 0) {
    return { histogram: [], ratio: [], baseline: [], thresholdLine: [] };
  }
  const lb = Math.max(2, Math.min(200, Math.floor(lookback)));
  const thresh = Math.max(1.1, Math.min(10, Number.isFinite(threshold) ? threshold : 2.0));

  const histogram: Tier4HistogramPoint[] = new Array(n);
  const ratio: Tier4LinePoint[] = new Array(n);
  const baseline: Tier4LinePoint[] = new Array(n);
  const thresholdLine: Tier4LinePoint[] = new Array(n);

  const vols = new Float64Array(n);
  const todBuckets = new Map<number, { ring: Float64Array; head: number; count: number; sum: number }>();

  let rollingSum = 0;
  let rollingCount = 0;

  for (let i = 0; i < n; i += 1) {
    const c = candles[i];
    const v = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 0;
    vols[i] = v;

    let avgVol = 0;
    if (useTimeOfDay) {
      const modMs = ((c.openTimeMs % 86_400_000) + 86_400_000) % 86_400_000;
      const bucketKey = Math.floor(modMs / 60_000);
      const bucket = todBuckets.get(bucketKey);
      if (bucket && bucket.count >= 3) {
        avgVol = bucket.sum / bucket.count;
      } else if (rollingCount > 0) {
        avgVol = rollingSum / rollingCount;
      }
      if (!bucket) {
        const ring = new Float64Array(lb);
        ring[0] = v;
        todBuckets.set(bucketKey, { ring, head: 1 % lb, count: 1, sum: v });
      } else if (bucket.count < lb) {
        bucket.ring[bucket.head] = v;
        bucket.head = (bucket.head + 1) % lb;
        bucket.count += 1;
        bucket.sum += v;
      } else {
        const evicted = bucket.ring[bucket.head];
        bucket.ring[bucket.head] = v;
        bucket.head = (bucket.head + 1) % lb;
        bucket.sum += v - evicted;
        if (bucket.head === 0) {
          let exact = 0;
          for (let k = 0; k < lb; k += 1) exact += bucket.ring[k];
          bucket.sum = exact;
        }
      }
    } else if (rollingCount > 0) {
      avgVol = rollingSum / rollingCount;
    }

    // Update rolling prior-volume window AFTER evaluating bar i (strictly causal)
    rollingSum += v;
    if (rollingCount < lb) {
      rollingCount += 1;
    } else {
      rollingSum -= vols[i - lb];
    }
    if (i >= lb && ((i + 1) & 511) === 0) {
      let exact = 0;
      for (let k = i - lb + 1; k <= i; k += 1) exact += vols[k];
      rollingSum = exact;
    }

    const rawRatio = avgVol > 1e-12 ? Math.min(20, v / avgVol) : i === 0 && v > 0 ? 1 : 0;
    const rounded = Math.round(rawRatio * 100) / 100;
    const t = toUtcSec(c.openTimeMs);
    const isBull = Number.isFinite(c.close) && Number.isFinite(c.open) ? c.close >= c.open : true;

    const barColor = resolveRvolBarColor(rounded, thresh, isBull, colors);

    histogram[i] = { time: t, value: rounded, color: barColor };
    ratio[i] = { time: t, value: rounded };
    baseline[i] = { time: t, value: 1.0 };
    thresholdLine[i] = { time: t, value: thresh };
  }

  return { histogram, ratio, baseline, thresholdLine };
}

// ---------------------------------------------------------------------------
// 2. Chaikin Money Flow (CMF) — O(N) with 512-bar re-anchor
// ---------------------------------------------------------------------------
export function calculateCmfPoints(
  candles: readonly CanonicalCandle[],
  period = 20,
): Tier4LinePoint[] {
  const p = Math.max(2, Math.min(500, Math.floor(period)));
  const n = candles.length;
  if (n < p) return [];

  const mfv = new Float64Array(n);
  const vols = new Float64Array(n);

  for (let i = 0; i < n; i += 1) {
    const c = candles[i];
    const h = c.high;
    const l = c.low;
    const cl = c.close;
    const v = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 0;
    vols[i] = v;
    if (Number.isFinite(h) && Number.isFinite(l) && Number.isFinite(cl)) {
      const range = h - l;
      const mfm = range > 1e-12 ? (cl - l - (h - cl)) / range : 0;
      mfv[i] = mfm * v;
    } else {
      mfv[i] = 0;
    }
  }

  const out: Tier4LinePoint[] = [];
  let sumMfv = 0;
  let sumVol = 0;

  for (let i = 0; i < n; i += 1) {
    sumMfv += mfv[i];
    sumVol += vols[i];
    if (i >= p) {
      sumMfv -= mfv[i - p];
      sumVol -= vols[i - p];
    }
    if (i >= p - 1) {
      if (((i + 1) & 511) === 0) {
        let em = 0;
        let ev = 0;
        for (let k = i - p + 1; k <= i; k += 1) {
          em += mfv[k];
          ev += vols[k];
        }
        sumMfv = em;
        sumVol = ev;
      }
      const val = sumVol > 1e-12 ? Math.max(-1, Math.min(1, sumMfv / sumVol)) : 0;
      out.push({ time: toUtcSec(candles[i].openTimeMs), value: val });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 3. Accumulation / Distribution Line (A/D Line) + Optional Signal SMA
// ---------------------------------------------------------------------------
export interface AdLineSeriesResult {
  adLine: Tier4LinePoint[];
  signal: Tier4LinePoint[];
}

export function calculateAdLineSeries(
  candles: readonly CanonicalCandle[],
  smaPeriod = 20,
): AdLineSeriesResult {
  const n = candles.length;
  if (n === 0) return { adLine: [], signal: [] };

  const adLine: Tier4LinePoint[] = [];
  let cum = 0;
  for (let i = 0; i < n; i += 1) {
    const c = candles[i];
    if (!Number.isFinite(c.high) || !Number.isFinite(c.low) || !Number.isFinite(c.close)) {
      continue;
    }
    const v = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 0;
    const range = c.high - c.low;
    const mfm = range > 1e-12 ? (c.close - c.low - (c.high - c.close)) / range : 0;
    cum += mfm * v;
    adLine.push({ time: toUtcSec(c.openTimeMs), value: cum });
  }

  const sp = Math.max(0, Math.min(200, Math.floor(smaPeriod)));
  const signal = sp >= 2 ? smaOfLinePoints(adLine, sp) : [];
  return { adLine, signal };
}

// ---------------------------------------------------------------------------
// 4. Awesome Oscillator (AO) — SMA(HL2, fast) - SMA(HL2, slow) Histogram
// ---------------------------------------------------------------------------
export interface AoColorOptions {
  upColor?: string;
  downColor?: string;
}

export interface AwesomeOscillatorResult {
  histogram: Tier4HistogramPoint[];
  ao: Tier4LinePoint[];
  zero: Tier4LinePoint[];
}

export function resolveAoBarColor(
  isRising: boolean,
  colors?: AoColorOptions,
): string {
  return isRising
    ? (colors?.upColor || 'rgba(8, 153, 129, 0.85)')
    : (colors?.downColor || 'rgba(242, 54, 69, 0.85)');
}

export function calculateAwesomeOscillator(
  candles: readonly CanonicalCandle[],
  fastPeriod = 5,
  slowPeriod = 34,
  colors?: AoColorOptions,
): AwesomeOscillatorResult {
  const fast = Math.max(1, Math.min(200, Math.floor(fastPeriod)));
  const slow = Math.max(fast + 1, Math.min(500, Math.floor(slowPeriod)));
  const n = candles.length;
  if (n < slow) return { histogram: [], ao: [], zero: [] };

  const hl2 = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    hl2[i] = (candles[i].high + candles[i].low) / 2;
  }

  const histogram: Tier4HistogramPoint[] = [];
  const ao: Tier4LinePoint[] = [];
  const zero: Tier4LinePoint[] = [];

  let fastSum = 0;
  let fastInvalid = 0;
  let slowSum = 0;
  let slowInvalid = 0;
  let prevVal = 0;
  let hasPrev = false;

  for (let i = 0; i < n; i += 1) {
    const v = hl2[i];
    if (Number.isFinite(v)) {
      fastSum += v;
      slowSum += v;
    } else {
      fastInvalid += 1;
      slowInvalid += 1;
    }
    if (i >= fast) {
      const oldF = hl2[i - fast];
      if (Number.isFinite(oldF)) fastSum -= oldF;
      else fastInvalid -= 1;
    }
    if (i >= slow) {
      const oldS = hl2[i - slow];
      if (Number.isFinite(oldS)) slowSum -= oldS;
      else slowInvalid -= 1;
    }
    if (i >= slow - 1 && fastInvalid === 0 && slowInvalid === 0) {
      if (((i + 1) & 511) === 0) {
        let ef = 0;
        let es = 0;
        for (let k = i - fast + 1; k <= i; k += 1) ef += hl2[k];
        for (let k = i - slow + 1; k <= i; k += 1) es += hl2[k];
        fastSum = ef;
        slowSum = es;
      }
      const val = fastSum / fast - slowSum / slow;
      const t = toUtcSec(candles[i].openTimeMs);
      const color = resolveAoBarColor(!hasPrev || val >= prevVal, colors);
      prevVal = val;
      hasPrev = true;
      histogram.push({ time: t, value: val, color });
      ao.push({ time: t, value: val });
      zero.push({ time: t, value: 0 });
    }
  }

  return { histogram, ao, zero };
}

// ---------------------------------------------------------------------------
// 5. Rate of Change (ROC %) — ((src[i] - src[i-p]) / src[i-p]) * 100
// ---------------------------------------------------------------------------
export function calculateRocPoints(
  sourceCandles: readonly Tier4ClosePoint[],
  period = 9,
): Tier4LinePoint[] {
  const p = Math.max(1, Math.min(500, Math.floor(period)));
  const n = sourceCandles.length;
  if (n <= p) return [];

  const out: Tier4LinePoint[] = [];
  for (let i = p; i < n; i += 1) {
    const cur = sourceCandles[i].close;
    const prev = sourceCandles[i - p].close;
    if (!Number.isFinite(cur) || !Number.isFinite(prev) || Math.abs(prev) <= 1e-12) continue;
    out.push({
      time: toUtcSec(sourceCandles[i].openTimeMs),
      value: ((cur - prev) / prev) * 100,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 6 & 7. Bollinger Band Width (BBW %) & Bollinger %B (%B) — O(N) anchored
// ---------------------------------------------------------------------------
export interface BollingerWidthPctBResult {
  bbw: Tier4LinePoint[];
  pctB: Tier4LinePoint[];
}

export function calculateBollingerWidthAndPctB(
  sourceCandles: readonly Tier4ClosePoint[],
  period = 20,
  stdDev = 2.0,
): BollingerWidthPctBResult {
  const p = Math.max(2, Math.min(500, Math.floor(period)));
  const mult = Math.max(0.1, Math.min(10, Number.isFinite(stdDev) ? stdDev : 2.0));
  const n = sourceCandles.length;
  if (n < p) return { bbw: [], pctB: [] };

  const bbw: Tier4LinePoint[] = [];
  const pctB: Tier4LinePoint[] = [];

  let anchor = Number.isFinite(sourceCandles[0].close) ? sourceCandles[0].close : 0;
  let sum = 0;
  let sumSq = 0;
  let invalid = 0;
  let needExact = true;

  for (let i = 0; i < n; i += 1) {
    const v = sourceCandles[i].close;
    if (!Number.isFinite(v)) invalid += 1;
    if (i >= p && !Number.isFinite(sourceCandles[i - p].close)) invalid -= 1;
    if (i < p - 1) continue;
    if (invalid > 0) {
      needExact = true;
      continue;
    }

    if (needExact || ((i + 1) & 511) === 0) {
      anchor = v;
      sum = 0;
      sumSq = 0;
      for (let k = i - p + 1; k <= i; k += 1) {
        const dx = sourceCandles[k].close - anchor;
        sum += dx;
        sumSq += dx * dx;
      }
      needExact = false;
    } else {
      const oldDx = sourceCandles[i - p].close - anchor;
      const newDx = v - anchor;
      sum += newDx - oldDx;
      sumSq += newDx * newDx - oldDx * oldDx;
    }

    const meanDx = sum / p;
    const basis = anchor + meanDx;
    const std = Math.sqrt(Math.max(0, sumSq / p - meanDx * meanDx));
    const upper = basis + mult * std;
    const lower = basis - mult * std;
    const bandWidth = upper - lower;
    const t = toUtcSec(sourceCandles[i].openTimeMs);

    bbw.push({
      time: t,
      value: Math.abs(basis) > 1e-12 ? (bandWidth / Math.abs(basis)) * 100 : 0,
    });
    pctB.push({
      time: t,
      value: bandWidth > 1e-12 ? (v - lower) / bandWidth : 0.5,
    });
  }

  return { bbw, pctB };
}
