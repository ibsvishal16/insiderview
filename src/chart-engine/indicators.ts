/**
 * Pure TypeScript Technical Indicator Engines (Lightweight Charts v5 compatible).
 *
 * Only genuinely implemented mathematical calculations are exposed:
 * - SMA (Simple Moving Average)
 * - EMA (Exponential Moving Average)
 * - BB (Bollinger Bands: upper, basis, lower)
 * - VWAP (UTC Daily Volume-Weighted Average Price)
 * - RSI (Wilder's Relative Strength Index, plotted in dedicated lower pane)
 */

import type { UTCTimestamp } from '../tv-engine';
import type { CanonicalCandle, FootprintCandle, IndicatorConfig, IndicatorTypeId } from '../types/market';
import {
  computeCVD,
  formatSessionDayKeyForMode,
  resolveSessionDayMode,
  type CVDCandlePoint,
  type CVDDivergence,
  type SessionDayMode,
} from './cvd';

export interface IndicatorCatalogItem {
  typeId: IndicatorTypeId;
  name: string;
  shortLabel: string;
  pane: 'overlay' | 'oscillator';
  description: string;
  defaultParams: Record<string, number>;
  defaultColor: string;
}

export const IMPLEMENTED_INDICATORS_CATALOG: readonly IndicatorCatalogItem[] = [
  {
    typeId: 'sma',
    name: 'Simple Moving Average (SMA)',
    shortLabel: 'SMA',
    pane: 'overlay',
    description: 'Arithmetic mean of closing prices over N bars.',
    defaultParams: { period: 20 },
    defaultColor: '#F59E0B',
  },
  {
    typeId: 'ema',
    name: 'Exponential Moving Average (EMA)',
    shortLabel: 'EMA',
    pane: 'overlay',
    description: 'Exponentially weighted moving average giving higher weight to recent closes.',
    defaultParams: { period: 20 },
    defaultColor: '#2962FF',
  },
  {
    typeId: 'bb',
    name: 'Bollinger Bands (BB)',
    shortLabel: 'BB',
    pane: 'overlay',
    description: 'SMA basis with upper and lower standard deviation envelopes.',
    defaultParams: { period: 20, stdDev: 2 },
    defaultColor: '#8B5CF6',
  },
  {
    typeId: 'vwap',
    name: 'Session VWAP (UTC Day)',
    shortLabel: 'VWAP',
    pane: 'overlay',
    description: 'Volume-weighted average typical price anchored to each UTC trading day.',
    defaultParams: {},
    defaultColor: '#06B6D4',
  },
  {
    typeId: 'rsi',
    name: 'Relative Strength Index (RSI)',
    shortLabel: 'RSI',
    pane: 'oscillator',
    description: 'Wilder momentum oscillator (0-100) plotted in lower sub-pane.',
    defaultParams: { period: 14 },
    defaultColor: '#EC4899',
  },
  {
    typeId: 'wma',
    name: 'Weighted Moving Average (WMA)',
    shortLabel: 'WMA',
    pane: 'overlay',
    description: 'Linearly weighted moving average giving linearly increasing weights to newer data.',
    defaultParams: { period: 20 },
    defaultColor: '#10B981',
  },
  {
    typeId: 'hma',
    name: 'Hull Moving Average (HMA)',
    shortLabel: 'HMA',
    pane: 'overlay',
    description: 'Ultra-low lag responsive moving average combining WMA period reductions and square root smoothing.',
    defaultParams: { period: 20 },
    defaultColor: '#06B6D4',
  },
  {
    typeId: 'macd',
    name: 'MACD (Moving Average Convergence Divergence)',
    shortLabel: 'MACD',
    pane: 'oscillator',
    description: 'Trend-following momentum indicator showing the relationship between two exponential moving averages.',
    defaultParams: { fastPeriod: 12, slowPeriod: 26, signalPeriod: 9 },
    defaultColor: '#2962FF',
  },
  {
    typeId: 'atr',
    name: 'Average True Range (ATR)',
    shortLabel: 'ATR',
    pane: 'oscillator',
    description: 'Market volatility indicator measuring the degree of price fluctuation using Wilder smoothing.',
    defaultParams: { period: 14 },
    defaultColor: '#F59E0B',
  },
  {
    typeId: 'supertrend',
    name: 'Supertrend',
    shortLabel: 'Supertrend',
    pane: 'overlay',
    description: 'Dynamic volatility trailing stop indicator based on ATR and price median.',
    defaultParams: { period: 10, multiplier: 3 },
    defaultColor: '#10B981',
  },
  {
    typeId: 'stoch',
    name: 'Stochastic Oscillator',
    shortLabel: 'Stoch',
    pane: 'oscillator',
    description: 'Momentum indicator comparing closing price to high-low range over a chosen lookback period.',
    defaultParams: { kPeriod: 14, dPeriod: 3, smoothK: 3 },
    defaultColor: '#8B5CF6',
  },
  {
    typeId: 'adx',
    name: 'Average Directional Index (ADX)',
    shortLabel: 'ADX',
    pane: 'oscillator',
    description: 'Quantifies trend strength and directional movement using +DI and -DI lines.',
    defaultParams: { period: 14 },
    defaultColor: '#EC4899',
  },
  {
    typeId: 'ichimoku',
    name: 'Ichimoku Cloud (Kinko Hyo)',
    shortLabel: 'Ichimoku',
    pane: 'overlay',
    description: 'Comprehensive indicator defining support/resistance, momentum, and trend direction.',
    defaultParams: { tenkanPeriod: 9, kijunPeriod: 26, senkouBPeriod: 52 },
    defaultColor: '#3B82F6',
  },
  {
    typeId: 'obv',
    name: 'On-Balance Volume (OBV)',
    shortLabel: 'OBV',
    pane: 'oscillator',
    description: 'Cumulative volume indicator relating volume flow to price changes.',
    defaultParams: {},
    defaultColor: '#6366F1',
  },
  {
    typeId: 'pivot',
    name: 'Floor Pivot Points',
    shortLabel: 'Pivots',
    pane: 'overlay',
    description: 'Standard floor pivot levels (P, R1, S1, R2, S2) derived from daily price action.',
    defaultParams: {},
    defaultColor: '#EAB308',
  },
  {
    typeId: 'volume',
    name: 'Volume Histogram',
    shortLabel: 'Volume',
    pane: 'overlay',
    description: 'Real OHLCV candle volume plotted cleanly at the lower chart margin.',
    defaultParams: {},
    defaultColor: '#089981',
  },
  {
    typeId: 'cvd',
    name: 'Cumulative Volume Delta (CVD)',
    shortLabel: 'CVD',
    pane: 'oscillator',
    description: 'Cumulative delta. The standard chart indicator estimates delta from OHLCV candle shape; footprint inputs are available through footprint views.',
    defaultParams: { resetSession: 1, detectDivergence: 0, detectHidden: 1, lookback: 5 },
    defaultColor: '#00BCD4',
  },
  {
    typeId: 'bar_delta',
    name: 'Per-Bar Delta (Max/Min Delta Wicks)',
    shortLabel: 'Delta',
    pane: 'oscillator',
    description: 'ATAS-style per-bar Delta candles anchored at 0 with intra-bar Max Delta / Min Delta wicks showing buyer/seller exhaustion.',
    defaultParams: {},
    defaultColor: '#089981',
  },
  {
    typeId: 'pace_of_tape',
    name: 'Pace of Tape (PoT)',
    shortLabel: 'Pace of Tape',
    pane: 'oscillator',
    description: 'Normalized orderflow volume & trade velocity ratio relative to rolling session median (2.0x = burst alert level).',
    defaultParams: { lookback: 20 },
    defaultColor: '#FACC15',
  },
  {
    typeId: 'bar_statistics',
    name: 'Bar Statistics Matrix',
    shortLabel: 'Bar Stats',
    pane: 'oscillator',
    description: 'ATAS-style bottom grid showing per-bar Delta, Delta %, Max/Min Delta, Cum Delta, and Volume Pace.',
    defaultParams: {},
    defaultColor: '#38BDF8',
  },
] as const;

export interface LinePoint {
  time: UTCTimestamp;
  value: number;
}

export interface HistogramPoint {
  time: UTCTimestamp;
  value: number;
  color?: string;
}

export type IndicatorLineStyle = 'solid' | 'dashed' | 'dotted';

export interface ComputedIndicatorSeries {
  id: string;
  typeId: IndicatorTypeId;
  label: string;
  pane: 'overlay' | 'oscillator';
  lines: Array<{
    key: string;
    color: string;
    lineWidth: 1 | 2 | 3 | 4;
    dashed?: boolean;
    lineStyle?: IndicatorLineStyle;
    isPrimary?: boolean;
    data: LinePoint[];
  }>;
  histograms?: Array<{
    key: string;
    color: string;
    data: HistogramPoint[];
  }>;
  candles?: Array<{
    key: string;
    upColor: string;
    downColor: string;
    data: CVDCandlePoint[];
  }>;
  divergences?: CVDDivergence[];
}

export type CandleClosePoint = Pick<CanonicalCandle, 'openTimeMs' | 'close'>;

function toUtcSec(openTimeMs: number): UTCTimestamp {
  return Math.floor(openTimeMs / 1000) as UTCTimestamp;
}

function clampLineWidth(w?: number, fallback: 1 | 2 | 3 | 4 = 2): 1 | 2 | 3 | 4 {
  if (typeof w !== 'number' || !Number.isFinite(w)) return fallback;
  const n = Math.round(w);
  if (n <= 1) return 1;
  if (n === 2) return 2;
  if (n === 3) return 3;
  return 4;
}

function normalizeLineStyle(style?: string, fallback: IndicatorLineStyle = 'solid'): IndicatorLineStyle {
  if (style === 'dashed' || style === 'dotted' || style === 'solid') return style;
  return fallback;
}

/**
 * Deduplicates duplicate timestamps (keeping latest finite value) and filters non-finite points
 * so Lightweight Charts `setData()` never throws on bad timestamps or NaN/Infinity.
 */
function sanitizeLinePoints(points: readonly LinePoint[]): LinePoint[] {
  const n = points.length;
  if (n === 0) return [];
  // Zero-copy fast path when already finite and strictly ascending (99.99% of calls)
  let isClean = true;
  let prevTime = -Infinity;
  for (let i = 0; i < n; i++) {
    const pt = points[i];
    const t = pt.time as number;
    if (!Number.isFinite(t) || !Number.isFinite(pt.value) || t <= prevTime) {
      isClean = false;
      break;
    }
    prevTime = t;
  }
  if (isClean) return points as LinePoint[];

  const out: LinePoint[] = [];
  for (let i = 0; i < n; i++) {
    const pt = points[i];
    if (!Number.isFinite(pt.time as number) || !Number.isFinite(pt.value)) continue;
    const prev = out.length > 0 ? out[out.length - 1] : null;
    if (prev) {
      if ((pt.time as number) === (prev.time as number)) {
        out[out.length - 1] = pt;
        continue;
      }
      if ((pt.time as number) < (prev.time as number)) {
        continue;
      }
    }
    out.push(pt);
  }
  return out;
}

function sanitizeHistogramPoints(points: readonly HistogramPoint[]): HistogramPoint[] {
  const n = points.length;
  if (n === 0) return [];
  let isClean = true;
  let prevTime = -Infinity;
  for (let i = 0; i < n; i++) {
    const pt = points[i];
    const t = pt.time as number;
    if (!Number.isFinite(t) || !Number.isFinite(pt.value) || t <= prevTime) {
      isClean = false;
      break;
    }
    prevTime = t;
  }
  if (isClean) return points as HistogramPoint[];

  const out: HistogramPoint[] = [];
  for (let i = 0; i < n; i++) {
    const pt = points[i];
    if (!Number.isFinite(pt.time as number) || !Number.isFinite(pt.value)) continue;
    const prev = out.length > 0 ? out[out.length - 1] : null;
    if (prev) {
      if ((pt.time as number) === (prev.time as number)) {
        out[out.length - 1] = pt;
        continue;
      }
      if ((pt.time as number) < (prev.time as number)) {
        continue;
      }
    }
    out.push(pt);
  }
  return out;
}

/**
 * Evaluates whether an indicator should be visible on the active chart timeframe
 * according to its `visibility` settings (View tab in IndicatorSettingsModal).
 */
export function isIndicatorVisibleForTimeframe(
  config: Pick<IndicatorConfig, 'visibility'>,
  timeframe?: string | null,
): boolean {
  const vis = config.visibility;
  if (!vis || !timeframe) return true;
  const match = timeframe.trim().match(/^(\d+)([smhdwMHDW])$/);
  if (!match) return true;
  const qty = Number(match[1]);
  const unit = match[2];
  if (!Number.isFinite(qty) || qty <= 0) return true;

  if (unit === 's') {
    return vis.seconds !== false;
  }
  if (unit === 'm') {
    if (!vis.minutes) return true;
    if (!vis.minutes.enabled) return false;
    return qty >= (vis.minutes.min ?? 1) && qty <= (vis.minutes.max ?? 59);
  }
  if (unit === 'h' || unit === 'H') {
    if (!vis.hours) return true;
    if (!vis.hours.enabled) return false;
    return qty >= (vis.hours.min ?? 1) && qty <= (vis.hours.max ?? 24);
  }
  if (unit === 'd' || unit === 'D') {
    if (!vis.days) return true;
    if (!vis.days.enabled) return false;
    return qty >= (vis.days.min ?? 1) && qty <= (vis.days.max ?? 366);
  }
  if (unit === 'w' || unit === 'W') {
    if (!vis.weeks) return true;
    if (!vis.weeks.enabled) return false;
    return qty >= (vis.weeks.min ?? 1) && qty <= (vis.weeks.max ?? 52);
  }
  if (unit === 'M') {
    if (!vis.months) return true;
    if (!vis.months.enabled) return false;
    return qty >= (vis.months.min ?? 1) && qty <= (vis.months.max ?? 12);
  }
  return true;
}

/**
 * Projects candles to the configured price source (including genuine Heikin Ashi `ha*` sources).
 */
export function extractSourceCandles(
  candles: readonly CanonicalCandle[],
  source?: string,
): readonly CandleClosePoint[] {
  if (!source || source === 'close') return candles;
  const isHeikin =
    source === 'haOpen' || source === 'haHigh' || source === 'haLow' || source === 'haClose';
  if (!isHeikin) {
    return candles.map((c) => ({
      openTimeMs: c.openTimeMs,
      close: getPriceBySource(c, source),
    }));
  }
  const out: CandleClosePoint[] = new Array(candles.length);
  let prevHaOpen = 0;
  let prevHaClose = 0;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const haClose = (c.open + c.high + c.low + c.close) / 4;
    const haOpen = i === 0 ? (c.open + c.close) / 2 : (prevHaOpen + prevHaClose) / 2;
    const haHigh = Math.max(c.high, haOpen, haClose);
    const haLow = Math.min(c.low, haOpen, haClose);
    prevHaOpen = haOpen;
    prevHaClose = haClose;
    out[i] = {
      openTimeMs: c.openTimeMs,
      close:
        source === 'haOpen'
          ? haOpen
          : source === 'haHigh'
            ? haHigh
            : source === 'haLow'
              ? haLow
              : haClose,
    };
  }
  return out;
}

export function calculateSmaPoints(
  candles: readonly CandleClosePoint[],
  period: number,
): LinePoint[] {
  const p = Math.max(1, Math.min(500, Math.floor(period)));
  if (candles.length < p) return [];
  const out: LinePoint[] = [];
  let rolling = 0;
  let invalidCount = 0;
  for (let i = 0; i < candles.length; i++) {
    const raw = candles[i].close;
    const isFin = Number.isFinite(raw);
    if (i >= p - 1 && (i & 511) === 511) {
      rolling = 0;
      invalidCount = 0;
      for (let k = i - p + 1; k <= i; k++) {
        const vk = candles[k].close;
        if (Number.isFinite(vk)) rolling += vk;
        else invalidCount++;
      }
    } else {
      if (isFin) rolling += raw;
      else invalidCount++;
      if (i >= p) {
        const oldRaw = candles[i - p].close;
        if (Number.isFinite(oldRaw)) rolling -= oldRaw;
        else invalidCount--;
      }
    }
    if (i >= p - 1 && invalidCount === 0) {
      out.push({
        time: toUtcSec(candles[i].openTimeMs),
        value: rolling / p,
      });
    }
  }
  return out;
}

export function calculateEmaPoints(
  candles: readonly CandleClosePoint[],
  period: number,
): LinePoint[] {
  const p = Math.max(1, Math.min(500, Math.floor(period)));
  if (candles.length < p) return [];
  const k = 2 / (p + 1);
  let seedSum = 0;
  let validCount = 0;
  for (let i = 0; i < p; i++) {
    const v = candles[i].close;
    if (Number.isFinite(v)) {
      seedSum += v;
      validCount++;
    }
  }
  if (validCount === 0) return [];
  let ema = seedSum / validCount;
  const out: LinePoint[] = new Array(candles.length - p + 1);
  out[0] = { time: toUtcSec(candles[p - 1].openTimeMs), value: ema };
  for (let i = p; i < candles.length; i++) {
    const c = candles[i].close;
    if (Number.isFinite(c)) {
      ema = c * k + ema * (1 - k);
    }
    out[i - p + 1] = { time: toUtcSec(candles[i].openTimeMs), value: ema };
  }
  return out;
}

export function calculateBollingerBands(
  candles: readonly CandleClosePoint[],
  period: number,
  stdDevMult: number,
): { upper: LinePoint[]; basis: LinePoint[]; lower: LinePoint[] } {
  const p = Math.max(2, Math.min(500, Math.floor(period)));
  const mult = Math.max(0.1, Math.min(10, stdDevMult));
  if (candles.length < p) return { upper: [], basis: [], lower: [] };

  const upper: LinePoint[] = [];
  const basis: LinePoint[] = [];
  const lower: LinePoint[] = [];

  // O(N) sliding window with periodic local re-anchoring (eliminates catastrophic cancellation & 43k-bar drift)
  let anchor = Number.isFinite(candles[0].close) ? candles[0].close : 0;
  let sum = 0;
  let sumSq = 0;
  let invalidCount = 0;

  for (let i = 0; i < candles.length; i++) {
    if (i >= p - 1 && (i & 511) === 511) {
      anchor = Number.isFinite(candles[i].close) ? candles[i].close : 0;
      sum = 0;
      sumSq = 0;
      invalidCount = 0;
      for (let k = i - p + 1; k <= i; k++) {
        const ck = candles[k].close;
        if (!Number.isFinite(ck)) {
          invalidCount++;
        } else {
          const xk = ck - anchor;
          sum += xk;
          sumSq += xk * xk;
        }
      }
    } else {
      const ci = candles[i].close;
      if (!Number.isFinite(ci)) {
        invalidCount++;
      } else {
        const x = ci - anchor;
        sum += x;
        sumSq += x * x;
      }

      if (i >= p) {
        const cOld = candles[i - p].close;
        if (!Number.isFinite(cOld)) {
          invalidCount--;
        } else {
          const old = cOld - anchor;
          sum -= old;
          sumSq -= old * old;
        }
      }
    }

    if (i >= p - 1 && invalidCount === 0) {
      const meanShifted = sum / p;
      const mean = anchor + meanShifted;
      const variance = Math.max(0, sumSq / p - meanShifted * meanShifted);
      const sd = Math.sqrt(variance);
      const t = toUtcSec(candles[i].openTimeMs);
      basis.push({ time: t, value: mean });
      upper.push({ time: t, value: mean + mult * sd });
      lower.push({ time: t, value: mean - mult * sd });
    }
  }
  return { upper, basis, lower };
}

export interface VwapSeriesResult {
  vwap: LinePoint[];
  upper1?: LinePoint[];
  lower1?: LinePoint[];
  upper2?: LinePoint[];
  lower2?: LinePoint[];
  upper3?: LinePoint[];
  lower3?: LinePoint[];
}

export function getPriceBySource(c: CanonicalCandle, source?: string): number {
  switch (source) {
    case 'open':
    case 'haOpen':
      return c.open;
    case 'high':
    case 'haHigh':
      return c.high;
    case 'low':
    case 'haLow':
      return c.low;
    case 'close':
    case 'haClose':
      return c.close;
    case 'hl2':
      return (c.high + c.low) / 2;
    case 'ohlc4':
      return (c.open + c.high + c.low + c.close) / 4;
    case 'hlc3':
    default:
      return (c.high + c.low + c.close) / 3;
  }
}

function formatPeriodKeyForMode(
  timeMs: number,
  period: string | undefined,
  mode: SessionDayMode,
): string {
  const dayStr = formatSessionDayKeyForMode(timeMs, mode);
  const p = (period || 'Session').toLowerCase();
  if (p === 'weekly') {
    const [yy, mm, dd] = dayStr.split('-').map(Number);
    const mon = new Date(Date.UTC(yy, mm - 1, dd));
    const day = mon.getUTCDay() || 7;
    mon.setUTCDate(mon.getUTCDate() - day + 1);
    return `W-${mon.toISOString().slice(0, 10)}`;
  }
  if (p === 'monthly') {
    return `M-${dayStr.slice(0, 7)}`;
  }
  if (p === 'quarterly') {
    const [yy, mm] = dayStr.split('-').map(Number);
    const q = Math.floor((mm - 1) / 3) + 1;
    return `Q-${yy}-${q}`;
  }
  if (p === 'yearly') {
    return `Y-${dayStr.slice(0, 4)}`;
  }
  return dayStr;
}

export function getPeriodKey(
  timeMs: number,
  period?: string,
  resetTimezone?: string,
  provider?: string,
  symbol?: string,
  instrumentId?: string,
): string {
  const mode = resolveSessionDayMode(resetTimezone, provider, symbol, instrumentId);
  return formatPeriodKeyForMode(timeMs, period, mode);
}

function runVwapAccumulator(
  candles: readonly CanonicalCandle[],
  source: string,
  bands: Partial<NonNullable<IndicatorConfig['bands']>> | undefined,
  getKey: (c: CanonicalCandle) => string,
  startIndex = 0,
): VwapSeriesResult {
  if (candles.length === 0 || startIndex >= candles.length) return { vwap: [] };
  const vwap: LinePoint[] = [];
  const upper1: LinePoint[] = [];
  const lower1: LinePoint[] = [];
  const upper2: LinePoint[] = [];
  const lower2: LinePoint[] = [];
  const upper3: LinePoint[] = [];
  const lower3: LinePoint[] = [];

  const hasBands = Boolean(bands && (bands.band1Enabled || bands.band2Enabled || bands.band3Enabled));
  const mult1 = bands?.band1Mult ?? 1;
  const mult2 = bands?.band2Mult ?? 2;
  const mult3 = bands?.band3Mult ?? 3;

  // West / Welford numerically stable online volume-weighted mean & variance
  let currentKey = '';
  let cumVol = 0;
  let vwapMean = 0;
  let weightedM2 = 0;

  const isHeikin =
    source === 'haOpen' || source === 'haHigh' || source === 'haLow' || source === 'haClose';
  let prevHaOpen = 0;
  let prevHaClose = 0;

  const loopStart = isHeikin ? 0 : Math.max(0, startIndex);

  for (let idx = loopStart; idx < candles.length; idx++) {
    const c = candles[idx];
    let price: number;
    if (isHeikin) {
      const haClose = (c.open + c.high + c.low + c.close) / 4;
      const haOpen = idx === 0 ? (c.open + c.close) / 2 : (prevHaOpen + prevHaClose) / 2;
      const haHigh = Math.max(c.high, haOpen, haClose);
      const haLow = Math.min(c.low, haOpen, haClose);
      prevHaOpen = haOpen;
      prevHaClose = haClose;
      price =
        source === 'haOpen'
          ? haOpen
          : source === 'haHigh'
            ? haHigh
            : source === 'haLow'
              ? haLow
              : haClose;
    } else {
      price = getPriceBySource(c, source);
    }

    if (idx < startIndex || !Number.isFinite(price)) continue;

    const key = getKey(c);
    if (key !== currentKey) {
      currentKey = key;
      cumVol = 0;
      vwapMean = 0;
      weightedM2 = 0;
    }

    const vol = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 0;
    if (vol > 0) {
      const nextCumVol = cumVol + vol;
      const delta = price - vwapMean;
      vwapMean += (vol / nextCumVol) * delta;
      weightedM2 += vol * delta * (price - vwapMean);
      cumVol = nextCumVol;
    }

    // Never emit NaN/Infinity on zero-volume bars: preserve cumulative VWAP when cumVol > 0,
    // or fallback cleanly to finite typical price with 0 deviation until first positive-volume bar.
    const vwapVal = cumVol > 0 ? vwapMean : price;
    if (Number.isFinite(vwapVal)) {
      const t = toUtcSec(c.openTimeMs);
      vwap.push({ time: t, value: vwapVal });

      if (hasBands) {
        const variance = cumVol > 0 ? Math.max(0, weightedM2 / cumVol) : 0;
        const sd = Math.sqrt(variance);

        if (bands?.band1Enabled) {
          upper1.push({ time: t, value: vwapVal + mult1 * sd });
          lower1.push({ time: t, value: vwapVal - mult1 * sd });
        }
        if (bands?.band2Enabled) {
          upper2.push({ time: t, value: vwapVal + mult2 * sd });
          lower2.push({ time: t, value: vwapVal - mult2 * sd });
        }
        if (bands?.band3Enabled) {
          upper3.push({ time: t, value: vwapVal + mult3 * sd });
          lower3.push({ time: t, value: vwapVal - mult3 * sd });
        }
      }
    }
  }

  return {
    vwap,
    upper1: upper1.length > 0 ? upper1 : undefined,
    lower1: lower1.length > 0 ? lower1 : undefined,
    upper2: upper2.length > 0 ? upper2 : undefined,
    lower2: lower2.length > 0 ? lower2 : undefined,
    upper3: upper3.length > 0 ? upper3 : undefined,
    lower3: lower3.length > 0 ? lower3 : undefined,
  };
}

export function calculateVwapSeries(
  candles: readonly CanonicalCandle[],
  config?: Partial<IndicatorConfig>,
  context?: { provider?: string; symbol?: string; instrumentId?: string },
): VwapSeriesResult {
  const source = config?.source ?? 'hlc3';
  const period = config?.period ?? 'Session';
  const resetTimezone = config?.resetTimezone;
  const provider = context?.provider ?? candles[0]?.provider;
  const symbol = context?.symbol ?? candles[0]?.symbol;
  const instrumentId = context?.instrumentId ?? candles[0]?.instrumentId;
  const dayMode = resolveSessionDayMode(resetTimezone, provider, symbol, instrumentId);
  return runVwapAccumulator(candles, source, config?.bands, (c) =>
    formatPeriodKeyForMode(c.openTimeMs, period, dayMode),
  );
}

/**
 * Computes continuous Anchored VWAP + ±1σ / ±2σ / ±3σ volume-weighted StdDev bands
 * starting from `anchorTimeSec` (closest matching candle or first bar >= `anchorTimeSec`).
 */
export function calculateAnchoredVwapSeries(
  candles: readonly CanonicalCandle[],
  anchorTimeSec: number,
  config?: {
    source?: string;
    bands?: Partial<NonNullable<IndicatorConfig['bands']>>;
  },
): VwapSeriesResult & { anchorCandleIndex: number } {
  if (candles.length === 0) {
    return { vwap: [], anchorCandleIndex: -1 };
  }
  let anchorIdx = candles.findIndex((c) => Math.floor(c.openTimeMs / 1000) >= anchorTimeSec);
  if (anchorIdx === -1) {
    anchorIdx = Math.max(0, candles.length - 1);
  } else if (anchorIdx > 0) {
    const tPrev = Math.floor(candles[anchorIdx - 1].openTimeMs / 1000);
    const tNext = Math.floor(candles[anchorIdx].openTimeMs / 1000);
    if (Math.abs(anchorTimeSec - tPrev) < Math.abs(anchorTimeSec - tNext)) {
      anchorIdx = anchorIdx - 1;
    }
  }
  const res = runVwapAccumulator(
    candles,
    config?.source ?? 'hlc3',
    config?.bands,
    () => 'ANCHORED',
    anchorIdx,
  );
  return { ...res, anchorCandleIndex: anchorIdx };
}

export function calculateVwapPoints(candles: readonly CanonicalCandle[]): LinePoint[] {
  return calculateVwapSeries(candles).vwap;
}

export function calculateRsiPoints(
  candles: readonly CandleClosePoint[],
  period: number,
): LinePoint[] {
  const p = Math.max(2, Math.min(200, Math.floor(period)));
  if (candles.length <= p) return [];

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= p; i++) {
    const delta = candles[i].close - candles[i - 1].close;
    if (!Number.isFinite(delta)) continue;
    if (delta >= 0) gainSum += delta;
    else lossSum += -delta;
  }

  let avgGain = gainSum / p;
  let avgLoss = lossSum / p;
  const toRsi = (g: number, l: number): number => {
    if (l === 0) return g === 0 ? 50 : 100;
    const rs = g / l;
    return 100 - 100 / (1 + rs);
  };

  const out: LinePoint[] = new Array(candles.length - p);
  out[0] = { time: toUtcSec(candles[p].openTimeMs), value: toRsi(avgGain, avgLoss) };
  for (let i = p + 1; i < candles.length; i++) {
    const rawDelta = candles[i].close - candles[i - 1].close;
    const delta = Number.isFinite(rawDelta) ? rawDelta : 0;
    const gain = delta > 0 ? delta : 0;
    const loss = delta < 0 ? -delta : 0;
    avgGain = (avgGain * (p - 1) + gain) / p;
    avgLoss = (avgLoss * (p - 1) + loss) / p;
    out[i - p] = { time: toUtcSec(candles[i].openTimeMs), value: toRsi(avgGain, avgLoss) };
  }
  return out;
}

// ---------------------------------------------------------------------------
// 1. WMA (Weighted Moving Average) — O(N) sliding weighted sum
// ---------------------------------------------------------------------------
export function calculateWmaPoints(
  candles: readonly CandleClosePoint[],
  period: number,
): LinePoint[] {
  const p = Math.max(1, Math.min(500, Math.floor(period)));
  if (candles.length < p) return [];

  const weightSum = (p * (p + 1)) / 2;
  const out: LinePoint[] = [];

  let plainSum = 0;
  let weightedSum = 0;
  let invalidCount = 0;
  for (let i = 0; i < p; i++) {
    const raw = candles[i].close;
    if (!Number.isFinite(raw)) {
      invalidCount++;
    } else {
      plainSum += raw;
      weightedSum += raw * (i + 1);
    }
  }
  if (invalidCount === 0) {
    out.push({
      time: toUtcSec(candles[p - 1].openTimeMs),
      value: weightedSum / weightSum,
    });
  }

  for (let i = p; i < candles.length; i++) {
    if ((i & 511) === 511) {
      plainSum = 0;
      weightedSum = 0;
      invalidCount = 0;
      for (let k = 0; k < p; k++) {
        const ck = candles[i - p + 1 + k].close;
        if (!Number.isFinite(ck)) {
          invalidCount++;
        } else {
          plainSum += ck;
          weightedSum += ck * (k + 1);
        }
      }
    } else {
      const cRaw = candles[i].close;
      const oldRaw = candles[i - p].close;
      if (!Number.isFinite(cRaw)) invalidCount++;
      if (!Number.isFinite(oldRaw)) invalidCount--;
      const c = Number.isFinite(cRaw) ? cRaw : 0;
      const leaving = Number.isFinite(oldRaw) ? oldRaw : 0;
      weightedSum = weightedSum + p * c - plainSum;
      plainSum = plainSum + c - leaving;
    }
    if (invalidCount === 0) {
      out.push({
        time: toUtcSec(candles[i].openTimeMs),
        value: weightedSum / weightSum,
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 2. HMA (Hull Moving Average) — O(N) index-aligned without Map allocations
// ---------------------------------------------------------------------------
export function calculateHmaPoints(
  candles: readonly CandleClosePoint[],
  period: number,
): LinePoint[] {
  const p = Math.max(2, Math.min(500, Math.floor(period)));
  if (candles.length < p) return [];

  const halfP = Math.max(1, Math.floor(p / 2));
  const sqrtP = Math.max(1, Math.round(Math.sqrt(p)));

  const wmaHalf = calculateWmaPoints(candles, halfP);
  const wmaFull = calculateWmaPoints(candles, p);
  const offset = p - halfP;

  const diffCandles: CandleClosePoint[] = new Array(wmaFull.length);
  for (let i = 0; i < wmaFull.length; i++) {
    const fullPt = wmaFull[i];
    const halfPt = wmaHalf[i + offset];
    diffCandles[i] = {
      openTimeMs: candles[i + p - 1].openTimeMs,
      close: 2 * halfPt.value - fullPt.value,
    };
  }

  if (diffCandles.length < sqrtP) return [];

  return calculateWmaPoints(diffCandles, sqrtP);
}

// ---------------------------------------------------------------------------
// 3. MACD (Moving Average Convergence Divergence) — O(N) index-aligned
// ---------------------------------------------------------------------------
export interface MacdResult {
  macd: LinePoint[];
  signal: LinePoint[];
  histogram: LinePoint[];
}

export function calculateMacdSeries(
  candles: readonly CandleClosePoint[],
  fastPeriod = 12,
  slowPeriod = 26,
  signalPeriod = 9,
): MacdResult {
  const fast = Math.max(1, Math.min(200, Math.floor(fastPeriod)));
  const slow = Math.max(fast + 1, Math.min(500, Math.floor(slowPeriod)));
  const signal = Math.max(1, Math.min(100, Math.floor(signalPeriod)));

  if (candles.length < slow) {
    return { macd: [], signal: [], histogram: [] };
  }

  const fastEma = calculateEmaPoints(candles, fast);
  const slowEma = calculateEmaPoints(candles, slow);
  const fastOffset = slow - fast;

  const macdLine: LinePoint[] = new Array(slowEma.length);
  const macdCandles: CandleClosePoint[] = new Array(slowEma.length);

  for (let i = 0; i < slowEma.length; i++) {
    const slowPt = slowEma[i];
    const fastPt = fastEma[i + fastOffset];
    const val = fastPt.value - slowPt.value;
    macdLine[i] = { time: slowPt.time, value: val };
    macdCandles[i] = {
      openTimeMs: candles[i + slow - 1].openTimeMs,
      close: val,
    };
  }

  if (macdCandles.length < signal) {
    return { macd: macdLine, signal: [], histogram: [] };
  }

  const signalLine = calculateEmaPoints(macdCandles, signal);
  const sigOffset = signal - 1;
  const histogram: LinePoint[] = new Array(signalLine.length);

  for (let i = 0; i < signalLine.length; i++) {
    const mPt = macdLine[i + sigOffset];
    histogram[i] = { time: mPt.time, value: mPt.value - signalLine[i].value };
  }

  return { macd: macdLine, signal: signalLine, histogram };
}

// ---------------------------------------------------------------------------
// 4. ATR (Average True Range)
// ---------------------------------------------------------------------------
export function calculateAtrPoints(
  candles: readonly CanonicalCandle[],
  period = 14,
): LinePoint[] {
  const p = Math.max(1, Math.min(200, Math.floor(period)));
  if (candles.length < p) return [];

  // Compute True Range for each bar
  const tr = new Float64Array(candles.length);
  const rawTr0 = candles[0].high - candles[0].low;
  tr[0] = Number.isFinite(rawTr0) && rawTr0 > 0 ? rawTr0 : 0;
  for (let i = 1; i < candles.length; i++) {
    const h = candles[i].high;
    const l = candles[i].low;
    const prevC = candles[i - 1].close;
    const rawTr = Math.max(h - l, Math.abs(h - prevC), Math.abs(l - prevC));
    tr[i] = Number.isFinite(rawTr) && rawTr > 0 ? rawTr : 0;
  }

  // Initial ATR = SMA of first p TRs
  let sumTr = 0;
  for (let i = 0; i < p; i++) {
    sumTr += tr[i];
  }
  let currentAtr = sumTr / p;

  const out: LinePoint[] = new Array(candles.length - p + 1);
  out[0] = { time: toUtcSec(candles[p - 1].openTimeMs), value: currentAtr };

  // Wilder's smoothing
  for (let i = p; i < candles.length; i++) {
    currentAtr = (currentAtr * (p - 1) + tr[i]) / p;
    out[i - p + 1] = { time: toUtcSec(candles[i].openTimeMs), value: currentAtr };
  }

  return out;
}

// ---------------------------------------------------------------------------
// 5. Supertrend — O(N) direct index alignment (no atrMap allocation)
// ---------------------------------------------------------------------------
export interface SupertrendResult {
  supertrend: LinePoint[];
  upperBand: LinePoint[];
  lowerBand: LinePoint[];
  trend: Array<{ time: UTCTimestamp; value: 1 | -1 }>;
}

export function calculateSupertrendSeries(
  candles: readonly CanonicalCandle[],
  period = 10,
  multiplier = 3,
): SupertrendResult {
  const p = Math.max(1, Math.min(100, Math.floor(period)));
  const mult = Math.max(0.1, Math.min(10, multiplier));

  if (candles.length < p) {
    return { supertrend: [], upperBand: [], lowerBand: [], trend: [] };
  }

  const atrPoints = calculateAtrPoints(candles, p);
  const outLen = atrPoints.length;
  const supertrend: LinePoint[] = new Array(outLen);
  const upperBand: LinePoint[] = new Array(outLen);
  const lowerBand: LinePoint[] = new Array(outLen);
  const trend: Array<{ time: UTCTimestamp; value: 1 | -1 }> = new Array(outLen);

  let prevFinalUpper = 0;
  let prevFinalLower = 0;
  let prevTrend: 1 | -1 = -1;
  let initialized = false;

  for (let k = 0; k < outLen; k++) {
    const i = k + p - 1;
    const c = candles[i];
    const t = atrPoints[k].time;
    const atrVal = atrPoints[k].value;

    const hl2 = (c.high + c.low) / 2;
    const basicUpper = hl2 + mult * atrVal;
    const basicLower = hl2 - mult * atrVal;

    let finalUpper = basicUpper;
    let finalLower = basicLower;
    let currTrend: 1 | -1;
    let currSupertrend: number;

    if (!initialized) {
      // Matches TradingView Pine v5 `ta.supertrend`: initial bar when atr[1] is na starts downtrend (`upperBand`)
      currTrend = -1;
      currSupertrend = finalUpper;
      initialized = true;
    } else {
      const rawPrevClose = candles[i - 1].close;
      const prevClose = Number.isFinite(rawPrevClose) ? rawPrevClose : prevFinalUpper;
      finalUpper = basicUpper < prevFinalUpper || prevClose > prevFinalUpper ? basicUpper : prevFinalUpper;
      finalLower = basicLower > prevFinalLower || prevClose < prevFinalLower ? basicLower : prevFinalLower;

      const closeVal = Number.isFinite(c.close) ? c.close : prevClose;
      if (prevTrend === -1) {
        if (closeVal > finalUpper) {
          currTrend = 1;
          currSupertrend = finalLower;
        } else {
          currTrend = -1;
          currSupertrend = finalUpper;
        }
      } else {
        if (closeVal < finalLower) {
          currTrend = -1;
          currSupertrend = finalUpper;
        } else {
          currTrend = 1;
          currSupertrend = finalLower;
        }
      }
    }

    prevFinalUpper = finalUpper;
    prevFinalLower = finalLower;
    prevTrend = currTrend;

    supertrend[k] = { time: t, value: currSupertrend };
    upperBand[k] = { time: t, value: finalUpper };
    lowerBand[k] = { time: t, value: finalLower };
    trend[k] = { time: t, value: currTrend };
  }

  return { supertrend, upperBand, lowerBand, trend };
}

/**
 * O(N) sliding window min/max helper using monotonic deques (replaces O(N*P) nested scans).
 */
function computeSlidingMinMax(
  candles: readonly CanonicalCandle[],
  period: number,
): { mins: Float64Array; maxs: Float64Array } {
  const n = candles.length;
  const mins = new Float64Array(n);
  const maxs = new Float64Array(n);
  const minDeque: number[] = [];
  const maxDeque: number[] = [];
  let minHead = 0;
  let maxHead = 0;

  for (let i = 0; i < n; i++) {
    const lo = candles[i].low;
    const hi = candles[i].high;
    const windowStart = i - period + 1;

    while (minHead < minDeque.length && minDeque[minHead] < windowStart) minHead++;
    while (minDeque.length > minHead && candles[minDeque[minDeque.length - 1]].low >= lo) {
      minDeque.pop();
    }
    minDeque.push(i);
    mins[i] = candles[minDeque[minHead]].low;

    while (maxHead < maxDeque.length && maxDeque[maxHead] < windowStart) maxHead++;
    while (maxDeque.length > maxHead && candles[maxDeque[maxDeque.length - 1]].high <= hi) {
      maxDeque.pop();
    }
    maxDeque.push(i);
    maxs[i] = candles[maxDeque[maxHead]].high;
  }

  return { mins, maxs };
}

// ---------------------------------------------------------------------------
// 6. Stochastic Oscillator (%K, %D) — O(N) monotonic deque
// ---------------------------------------------------------------------------
export interface StochasticResult {
  k: LinePoint[];
  d: LinePoint[];
}

export function calculateStochasticSeries(
  candles: readonly CanonicalCandle[],
  kPeriod = 14,
  dPeriod = 3,
  smoothK = 3,
): StochasticResult {
  const kp = Math.max(1, Math.min(200, Math.floor(kPeriod)));
  const dp = Math.max(1, Math.min(50, Math.floor(dPeriod)));
  const sk = Math.max(1, Math.min(50, Math.floor(smoothK)));

  if (candles.length < kp) return { k: [], d: [] };

  const { mins, maxs } = computeSlidingMinMax(candles, kp);
  const rawKCandles: CandleClosePoint[] = new Array(candles.length - kp + 1);
  for (let i = kp - 1; i < candles.length; i++) {
    const c = candles[i];
    const diff = maxs[i] - mins[i];
    const rawK = diff === 0 ? 50 : ((c.close - mins[i]) / diff) * 100;
    rawKCandles[i - kp + 1] = {
      openTimeMs: c.openTimeMs,
      close: rawK,
    };
  }

  const smoothedK = calculateSmaPoints(rawKCandles, sk);
  if (smoothedK.length === 0) return { k: [], d: [] };

  const smoothedKCandles: CandleClosePoint[] = smoothedK.map((pt) => ({
    openTimeMs: (pt.time as number) * 1000,
    close: pt.value,
  }));

  const d = calculateSmaPoints(smoothedKCandles, dp);
  return { k: smoothedK, d };
}

// ---------------------------------------------------------------------------
// 7. ADX (Average Directional Index)
// ---------------------------------------------------------------------------
export interface AdxResult {
  adx: LinePoint[];
  plusDi: LinePoint[];
  minusDi: LinePoint[];
}

export function calculateAdxSeries(
  candles: readonly CanonicalCandle[],
  period = 14,
): AdxResult {
  const p = Math.max(1, Math.min(100, Math.floor(period)));
  if (candles.length <= p) {
    return { adx: [], plusDi: [], minusDi: [] };
  }

  const dmLen = candles.length - 1;
  const tr = new Float64Array(dmLen);
  const plusDm = new Float64Array(dmLen);
  const minusDm = new Float64Array(dmLen);

  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const prev = candles[i - 1];
    const upMove = c.high - prev.high;
    const downMove = prev.low - c.low;

    const pDm = upMove > downMove && upMove > 0 ? upMove : 0;
    const mDm = downMove > upMove && downMove > 0 ? downMove : 0;
    const rawTr = Math.max(c.high - c.low, Math.abs(c.high - prev.close), Math.abs(c.low - prev.close));

    plusDm[i - 1] = Number.isFinite(pDm) ? pDm : 0;
    minusDm[i - 1] = Number.isFinite(mDm) ? mDm : 0;
    tr[i - 1] = Number.isFinite(rawTr) && rawTr > 0 ? rawTr : 0;
  }

  let smoothedTr = 0;
  let smoothedPlusDm = 0;
  let smoothedMinusDm = 0;
  for (let i = 0; i < p; i++) {
    smoothedTr += tr[i];
    smoothedPlusDm += plusDm[i];
    smoothedMinusDm += minusDm[i];
  }

  const diLen = dmLen - p + 1;
  const plusDiPoints: LinePoint[] = new Array(diLen);
  const minusDiPoints: LinePoint[] = new Array(diLen);
  const dxTimes = new Float64Array(diLen);
  const dxVals = new Float64Array(diLen);

  // Emit initial Wilder seed (+DI, -DI, DX) at candle index `p` before smoothing subsequent bars
  const emitDi = (outIdx: number, candleIdx: number) => {
    const plusDi = smoothedTr === 0 ? 0 : (smoothedPlusDm / smoothedTr) * 100;
    const minusDi = smoothedTr === 0 ? 0 : (smoothedMinusDm / smoothedTr) * 100;
    const diSum = plusDi + minusDi;
    const dx = diSum === 0 ? 0 : (Math.abs(plusDi - minusDi) / diSum) * 100;
    const t = toUtcSec(candles[candleIdx].openTimeMs);
    plusDiPoints[outIdx] = { time: t, value: plusDi };
    minusDiPoints[outIdx] = { time: t, value: minusDi };
    dxTimes[outIdx] = t as number;
    dxVals[outIdx] = dx;
  };

  emitDi(0, p);

  for (let i = p; i < dmLen; i++) {
    smoothedTr = smoothedTr - smoothedTr / p + tr[i];
    smoothedPlusDm = smoothedPlusDm - smoothedPlusDm / p + plusDm[i];
    smoothedMinusDm = smoothedMinusDm - smoothedMinusDm / p + minusDm[i];
    emitDi(i - p + 1, i + 1);
  }

  if (diLen < p) {
    return { adx: [], plusDi: plusDiPoints, minusDi: minusDiPoints };
  }

  let adxSum = 0;
  for (let i = 0; i < p; i++) {
    adxSum += dxVals[i];
  }
  let currentAdx = adxSum / p;
  const adxPoints: LinePoint[] = new Array(diLen - p + 1);
  adxPoints[0] = { time: dxTimes[p - 1] as UTCTimestamp, value: currentAdx };

  for (let i = p; i < diLen; i++) {
    currentAdx = (currentAdx * (p - 1) + dxVals[i]) / p;
    adxPoints[i - p + 1] = { time: dxTimes[i] as UTCTimestamp, value: currentAdx };
  }

  return { adx: adxPoints, plusDi: plusDiPoints, minusDi: minusDiPoints };
}

// ---------------------------------------------------------------------------
// 8. Ichimoku Cloud (Kinko Hyo) — O(N) monotonic deques
// ---------------------------------------------------------------------------
export interface IchimokuResult {
  tenkan: LinePoint[];
  kijun: LinePoint[];
  spanA: LinePoint[];
  spanB: LinePoint[];
  chikou: LinePoint[];
}

export function calculateIchimokuSeries(
  candles: readonly CanonicalCandle[],
  tenkanPeriod = 9,
  kijunPeriod = 26,
  senkouBPeriod = 52,
  displacement?: number,
): IchimokuResult {
  const tp = Math.max(1, Math.floor(tenkanPeriod));
  const kp = Math.max(1, Math.floor(kijunPeriod));
  const sbp = Math.max(1, Math.floor(senkouBPeriod));
  // Hosoda / TradingView standard displacement: 26 periods inclusive => offset = displacement - 1 bars
  const disp = Math.max(1, Math.floor(displacement ?? kp));
  const shift = Math.max(0, disp - 1);

  if (candles.length < Math.min(tp, kp, sbp)) {
    return { tenkan: [], kijun: [], spanA: [], spanB: [], chikou: [] };
  }

  const tenkanMM = candles.length >= tp ? computeSlidingMinMax(candles, tp) : null;
  const kijunMM = candles.length >= kp ? computeSlidingMinMax(candles, kp) : null;
  const spanBMM = candles.length >= sbp ? computeSlidingMinMax(candles, sbp) : null;

  let barIntervalSec = 60;
  if (candles.length >= 2) {
    const sampleStart = Math.max(1, candles.length - 16);
    const diffs: number[] = [];
    for (let k = sampleStart; k < candles.length; k++) {
      const dt = Math.floor(candles[k].openTimeMs / 1000) - Math.floor(candles[k - 1].openTimeMs / 1000);
      if (dt > 0) diffs.push(dt);
    }
    if (diffs.length > 0) {
      diffs.sort((a, b) => a - b);
      barIntervalSec = Math.max(1, diffs[diffs.length >>> 1]);
    }
  }
  const lastIdx = candles.length - 1;
  const lastTimeSec = toUtcSec(candles[lastIdx].openTimeMs) as number;
  const resolveDisplacedTime = (barIdx: number): UTCTimestamp => {
    const targetIdx = barIdx + shift;
    if (targetIdx <= lastIdx) {
      return toUtcSec(candles[targetIdx].openTimeMs);
    }
    return (lastTimeSec + (targetIdx - lastIdx) * barIntervalSec) as UTCTimestamp;
  };

  const tenkan: LinePoint[] = [];
  const kijun: LinePoint[] = [];
  const spanA: LinePoint[] = [];
  const spanB: LinePoint[] = [];
  const chikou: LinePoint[] = [];
  const spanAStart = Math.max(tp, kp) - 1;

  for (let i = 0; i < candles.length; i++) {
    const t = toUtcSec(candles[i].openTimeMs);
    let tenkanVal = 0;
    let kijunVal = 0;

    if (tenkanMM && i >= tp - 1) {
      tenkanVal = (tenkanMM.mins[i] + tenkanMM.maxs[i]) / 2;
      tenkan.push({ time: t, value: tenkanVal });
    }

    if (kijunMM && i >= kp - 1) {
      kijunVal = (kijunMM.mins[i] + kijunMM.maxs[i]) / 2;
      kijun.push({ time: t, value: kijunVal });
    }

    if (tenkanMM && kijunMM && i >= spanAStart) {
      spanA.push({ time: resolveDisplacedTime(i), value: (tenkanVal + kijunVal) / 2 });
    }

    if (spanBMM && i >= sbp - 1) {
      const spanBVal = (spanBMM.mins[i] + spanBMM.maxs[i]) / 2;
      spanB.push({ time: resolveDisplacedTime(i), value: spanBVal });
    }

    if (i >= shift) {
      chikou.push({
        time: toUtcSec(candles[i - shift].openTimeMs),
        value: candles[i].close,
      });
    }
  }

  return { tenkan, kijun, spanA, spanB, chikou };
}

// ---------------------------------------------------------------------------
// 9. OBV (On-Balance Volume)
// ---------------------------------------------------------------------------
export function calculateObvPoints(candles: readonly CanonicalCandle[]): LinePoint[] {
  if (candles.length === 0) return [];

  const firstVol = Number.isFinite(candles[0].volume) ? candles[0].volume : 0;
  const out: LinePoint[] = new Array(candles.length);
  out[0] = { time: toUtcSec(candles[0].openTimeMs), value: firstVol };
  let obv = firstVol;

  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const prevC = candles[i - 1];
    const vol = Number.isFinite(c.volume) ? c.volume : 0;

    if (c.close > prevC.close) {
      obv += vol;
    } else if (c.close < prevC.close) {
      obv -= vol;
    }
    out[i] = { time: toUtcSec(candles[i].openTimeMs), value: obv };
  }

  return out;
}

// ---------------------------------------------------------------------------
// 10. Floor Pivot Points
// ---------------------------------------------------------------------------
export interface PivotPointsResult {
  pivot: LinePoint[];
  r1: LinePoint[];
  s1: LinePoint[];
  r2: LinePoint[];
  s2: LinePoint[];
}

export function calculatePivotPoints(
  candles: readonly CanonicalCandle[],
  options?: { resetTimezone?: string; provider?: string; symbol?: string; instrumentId?: string },
): PivotPointsResult {
  if (candles.length === 0) {
    return { pivot: [], r1: [], s1: [], r2: [], s2: [] };
  }

  interface DayStats {
    high: number;
    low: number;
    close: number;
  }
  const sessionMode = resolveSessionDayMode(
    options?.resetTimezone,
    options?.provider ?? candles[0]?.provider,
    options?.symbol ?? candles[0]?.symbol,
    options?.instrumentId ?? candles[0]?.instrumentId,
  );
  const dayStatsMap = new Map<string, DayStats>();
  const daysInOrder: string[] = [];
  const candleDayKeys: string[] = new Array(candles.length);

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const dayKey = formatSessionDayKeyForMode(c.openTimeMs, sessionMode);
    candleDayKeys[i] = dayKey;
    const h = Number.isFinite(c.high) ? c.high : c.close;
    const l = Number.isFinite(c.low) ? c.low : c.close;
    const cl = Number.isFinite(c.close) ? c.close : c.open;
    const existing = dayStatsMap.get(dayKey);
    if (!existing) {
      dayStatsMap.set(dayKey, { high: h, low: l, close: cl });
      daysInOrder.push(dayKey);
    } else {
      if (h > existing.high) existing.high = h;
      if (l < existing.low) existing.low = l;
      existing.close = cl;
    }
  }

  const dayLevelsMap = new Map<
    string | number,
    { p: number; r1: number; s1: number; r2: number; s2: number }
  >();

  for (let i = 0; i < daysInOrder.length; i++) {
    const dayKey = daysInOrder[i];
    const prevStats = i > 0 ? dayStatsMap.get(daysInOrder[i - 1])! : dayStatsMap.get(dayKey)!;
    const p = (prevStats.high + prevStats.low + prevStats.close) / 3;
    const r1 = 2 * p - prevStats.low;
    const s1 = 2 * p - prevStats.high;
    const r2 = p + (prevStats.high - prevStats.low);
    const s2 = p - (prevStats.high - prevStats.low);
    dayLevelsMap.set(dayKey, { p, r1, s1, r2, s2 });
  }

  const pivot: LinePoint[] = new Array(candles.length);
  const r1: LinePoint[] = new Array(candles.length);
  const s1: LinePoint[] = new Array(candles.length);
  const r2: LinePoint[] = new Array(candles.length);
  const s2: LinePoint[] = new Array(candles.length);

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const levels = dayLevelsMap.get(candleDayKeys[i])!;
    const t = toUtcSec(c.openTimeMs);
    pivot[i] = { time: t, value: levels.p };
    r1[i] = { time: t, value: levels.r1 };
    s1[i] = { time: t, value: levels.s1 };
    r2[i] = { time: t, value: levels.r2 };
    s2[i] = { time: t, value: levels.s2 };
  }

  return { pivot, r1, s1, r2, s2 };
}

export function calculatePaceOfTapeSeries(
  candles: readonly CanonicalCandle[],
  lookback = 20,
): { main: LinePoint[]; threshold: LinePoint[] } {
  const n = candles.length;
  if (n === 0) return { main: [], threshold: [] };
  const safeLookback = Math.max(5, Math.min(100, Math.round(lookback)));
  const main: LinePoint[] = new Array(n);
  const threshold: LinePoint[] = new Array(n);
  const vols = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const v = candles[i].volume;
    vols[i] = Number.isFinite(v) && v > 0 ? v : 0;
  }

  // Maintain sorted positive window via binary insert/delete (avoids N * slice().filter().sort() allocations)
  const sortedWindow: number[] = [];
  const binaryInsert = (val: number) => {
    let lo = 0;
    let hi = sortedWindow.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (sortedWindow[mid] < val) lo = mid + 1;
      else hi = mid;
    }
    sortedWindow.splice(lo, 0, val);
  };
  const binaryRemove = (val: number) => {
    let lo = 0;
    let hi = sortedWindow.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (sortedWindow[mid] < val) lo = mid + 1;
      else if (sortedWindow[mid] > val) hi = mid - 1;
      else {
        sortedWindow.splice(mid, 1);
        return;
      }
    }
  };

  for (let i = 0; i < n; i++) {
    const vIn = vols[i];
    if (vIn > 0) binaryInsert(vIn);
    if (i > safeLookback) {
      const vOut = vols[i - safeLookback - 1];
      if (vOut > 0) binaryRemove(vOut);
    }
    const wLen = sortedWindow.length;
    const median =
      wLen === 0
        ? 1
        : wLen % 2 === 1
          ? sortedWindow[wLen >>> 1]
          : (sortedWindow[(wLen >>> 1) - 1] + sortedWindow[wLen >>> 1]) * 0.5;
    const ratio = median > 0 ? Math.min(10, vIn / median) : 0;
    const t = toUtcSec(candles[i].openTimeMs);
    main[i] = { time: t, value: Math.round(ratio * 100) / 100 };
    threshold[i] = { time: t, value: 2.0 };
  }
  return { main, threshold };
}

export interface BarDeltaSeriesResult {
  candles: CVDCandlePoint[];
  zeroLine: LinePoint[];
  deltaProvenance: 'UNAVAILABLE' | 'ESTIMATED_OHLCV' | 'FOOTPRINT' | 'MIXED';
}

/**
 * ATAS-style Per-Bar Delta Oscillator with Max/Min Delta Wicks.
 * Every bar opens at 0, closes at bar Delta, and projects upper/lower wicks to
 * intra-bar Max Delta and Min Delta (exposing buyer/seller exhaustion & trapped flow).
 */
export function computeBarDeltaSeries(
  candles: readonly CanonicalCandle[],
  footprintMap?: ReadonlyMap<number, FootprintCandle> | null,
): BarDeltaSeriesResult {
  const n = candles.length;
  if (n === 0) {
    return { candles: [], zeroLine: [], deltaProvenance: 'UNAVAILABLE' };
  }

  const out: CVDCandlePoint[] = new Array(n);
  const zeroLine: LinePoint[] = new Array(n);
  let usedReal = false;
  let usedEst = false;
  const round6 = (v: number): number => Math.round(v * 1e6) / 1e6;

  for (let i = 0; i < n; i += 1) {
    const c = candles[i];
    const t = toUtcSec(c.openTimeMs);
    const fp = footprintMap?.get(c.openTimeMs) ?? footprintMap?.get(t as number);
    const cBuyVol = typeof c.buyVolume === 'number' && Number.isFinite(c.buyVolume) ? c.buyVolume : 0;
    const cSellVol = typeof c.sellVolume === 'number' && Number.isFinite(c.sellVolume) ? c.sellVolume : 0;
    const hasTakerSplit = cBuyVol + cSellVol > 0;

    let delta = 0;
    if (fp && Number.isFinite(fp.candleDelta)) {
      delta = round6(fp.candleDelta);
      if (fp.isEstimated) usedEst = true;
      else usedReal = true;
    } else if (hasTakerSplit) {
      delta = round6(cBuyVol - cSellVol);
      usedReal = true;
    } else {
      const range = c.high - c.low;
      const vol = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 100;
      if (range > 0) {
        const factor = (c.close - c.open) / range;
        delta = round6(vol * factor * 0.65);
      } else {
        delta = 0;
      }
      usedEst = true;
    }

    const bodyMax = Math.max(0, delta);
    const bodyMin = Math.min(0, delta);
    let maxDelta = bodyMax;
    let minDelta = bodyMin;

    if (fp && fp.levels && fp.levels.length > 0) {
      let sumPos = 0;
      let sumNeg = 0;
      for (let k = 0; k < fp.levels.length; k += 1) {
        const d = fp.levels[k].delta;
        if (d > 0) sumPos += d;
        else if (d < 0) sumNeg += d;
      }
      maxDelta = round6(Math.max(bodyMax, sumPos));
      minDelta = round6(Math.min(bodyMin, sumNeg));
    } else {
      const range = c.high - c.low;
      if (range > 0) {
        const effVol = fp
          ? fp.totalVolume || Math.abs(delta) || 100
          : Number.isFinite(c.volume) && c.volume > 0
            ? c.volume
            : 100;
        const wickBase = Math.max(Math.abs(delta), effVol * 0.28);
        const upperRatio = Math.max(0, c.high - Math.max(c.open, c.close)) / range;
        const lowerRatio = Math.max(0, Math.min(c.open, c.close) - c.low) / range;
        maxDelta = round6(bodyMax + upperRatio * wickBase * 0.7);
        minDelta = round6(bodyMin - lowerRatio * wickBase * 0.7);
      }
    }

    out[i] = {
      time: t,
      open: 0,
      high: maxDelta,
      low: minDelta,
      close: delta,
    };
    zeroLine[i] = { time: t, value: 0 };
  }

  const deltaProvenance: BarDeltaSeriesResult['deltaProvenance'] =
    usedReal && usedEst
      ? 'MIXED'
      : usedReal
        ? 'FOOTPRINT'
        : usedEst
          ? 'ESTIMATED_OHLCV'
          : 'UNAVAILABLE';

  return { candles: out, zeroLine, deltaProvenance };
}

export function getIndicatorMeta(typeId: IndicatorTypeId): IndicatorCatalogItem {
  return (
    IMPLEMENTED_INDICATORS_CATALOG.find((item) => item.typeId === typeId) ??
    IMPLEMENTED_INDICATORS_CATALOG[1]
  );
}

export const MTF_TIMEFRAME_DURATION_MS: Record<Exclude<import('../types/market').IndicatorMtfTimeframe, 'chart'>, number> = {
  '5m': 5 * 60_000,
  '15m': 15 * 60_000,
  '30m': 30 * 60_000,
  '1h': 60 * 60_000,
  '4h': 4 * 60 * 60_000,
  '1D': 24 * 60 * 60_000,
  '1W': 7 * 24 * 60 * 60_000,
};

function getMtfBucketStartMs(tsMs: number, targetTf: Exclude<import('../types/market').IndicatorMtfTimeframe, 'chart'>): number {
  if (targetTf === '1W') {
    // Align weekly candles to Monday 00:00 UTC
    const d = new Date(tsMs);
    const utcDay = d.getUTCDay();
    const diffToMonday = utcDay === 0 ? 6 : utcDay - 1;
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - diffToMonday);
  }
  const bucketMs = MTF_TIMEFRAME_DURATION_MS[targetTf];
  return Math.floor(tsMs / bucketMs) * bucketMs;
}

function inferBaseTimeframeMs(candles: readonly CanonicalCandle[], timeframe?: string): number {
  if (timeframe) {
    const trimmed = timeframe.trim();
    const m = /^(\d+)([smhDWM])$/.exec(trimmed);
    if (m) {
      const n = Number(m[1]);
      const u = m[2];
      if (u === 's') return n * 1_000;
      if (u === 'm') return n * 60_000;
      if (u === 'h') return n * 3_600_000;
      if (u === 'D') return n * 86_400_000;
      if (u === 'W') return n * 7 * 86_400_000;
      if (u === 'M') return n * 30 * 86_400_000;
    }
  }
  if (candles.length < 2) return 60_000;
  let minStep = Infinity;
  const check = Math.min(20, candles.length - 1);
  for (let i = 1; i <= check; i += 1) {
    const dt = candles[i].openTimeMs - candles[i - 1].openTimeMs;
    if (dt > 0 && dt < minStep) minStep = dt;
  }
  return Number.isFinite(minStep) ? minStep : 60_000;
}

/**
 * Resamples lower-timeframe candles into canonical Higher-Timeframe (HTF) OHLCV candles
 * for Multi-Timeframe (MTF) indicator computation.
 */
export function resampleCandlesToMtf(
  candles: readonly CanonicalCandle[],
  targetTf: Exclude<import('../types/market').IndicatorMtfTimeframe, 'chart'>,
): CanonicalCandle[] {
  if (candles.length === 0) return [];
  const out: CanonicalCandle[] = [];
  for (let i = 0; i < candles.length; i += 1) {
    const c = candles[i];
    if (!Number.isFinite(c.openTimeMs)) continue;
    const bucketMs = getMtfBucketStartMs(c.openTimeMs, targetTf);
    const last = out.length > 0 ? out[out.length - 1] : null;
    if (!last || last.openTimeMs !== bucketMs) {
      out.push({
        ...c,
        timeframe: targetTf,
        openTimeMs: bucketMs,
        buyVolume: c.buyVolume ?? 0,
        sellVolume: c.sellVolume ?? 0,
      });
    } else {
      if (c.high > last.high) last.high = c.high;
      if (c.low < last.low) last.low = c.low;
      last.close = c.close;
      last.volume = (last.volume ?? 0) + (c.volume ?? 0);
      last.buyVolume = (last.buyVolume ?? 0) + (c.buyVolume ?? 0);
      last.sellVolume = (last.sellVolume ?? 0) + (c.sellVolume ?? 0);
      last.isComplete = last.isComplete !== false && c.isComplete !== false;
    }
  }
  return out;
}

function projectPointsToBaseTimes<T extends { time: UTCTimestamp }>(
  htfPoints: readonly T[],
  baseCandles: readonly CanonicalCandle[],
): T[] {
  if (htfPoints.length === 0 || baseCandles.length === 0) return [];
  const projected: T[] = [];
  let hIdx = 0;
  let lastSec = -Infinity;
  for (let i = 0; i < baseCandles.length; i += 1) {
    const rawMs = baseCandles[i].openTimeMs;
    if (!Number.isFinite(rawMs)) continue;
    const baseSec = Math.floor(rawMs / 1000) as UTCTimestamp;
    if (Number(baseSec) <= lastSec) continue;
    while (hIdx + 1 < htfPoints.length && Number(htfPoints[hIdx + 1].time) <= Number(baseSec)) {
      hIdx += 1;
    }
    if (Number(htfPoints[hIdx].time) <= Number(baseSec)) {
      projected.push({ ...htfPoints[hIdx], time: baseSec });
      lastSec = Number(baseSec);
    }
  }
  return projected;
}

export type IndicatorComputeContext = {
  provider?: string;
  timeframe?: string;
  symbol?: string;
  instrumentId?: string;
  datasetGen?: number;
};

interface CandleSnap {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
  bv: number;
  sv: number;
}

type WindowedCheckpoint =
  | {
      kind: 'sma';
      p: number;
      source: string;
      isHeikin: boolean;
      haSeries?: number[];
      prevHaOpen: number;
      prevHaClose: number;
      rolling: number;
      invalidCount: number;
      data: LinePoint[];
    }
  | {
      kind: 'ema';
      p: number;
      k: number;
      source: string;
      isHeikin: boolean;
      prevHaOpen: number;
      prevHaClose: number;
      ema: number;
      data: LinePoint[];
    }
  | {
      kind: 'wma';
      p: number;
      weightSum: number;
      source: string;
      isHeikin: boolean;
      haSeries?: number[];
      prevHaOpen: number;
      prevHaClose: number;
      plainSum: number;
      weightedSum: number;
      invalidCount: number;
      data: LinePoint[];
    }
  | {
      kind: 'bb';
      p: number;
      mult: number;
      source: string;
      isHeikin: boolean;
      haSeries?: number[];
      prevHaOpen: number;
      prevHaClose: number;
      anchor: number;
      sum: number;
      sumSq: number;
      invalidCount: number;
      upper: LinePoint[];
      basis: LinePoint[];
      lower: LinePoint[];
    }
  | {
      kind: 'rsi';
      p: number;
      source: string;
      isHeikin: boolean;
      prevHaOpen: number;
      prevHaClose: number;
      prevCloseVal: number;
      avgGain: number;
      avgLoss: number;
      data: LinePoint[];
    }
  | {
      kind: 'macd';
      fast: number;
      slow: number;
      signal: number;
      kf: number;
      ks: number;
      ksig: number;
      source: string;
      isHeikin: boolean;
      prevHaOpen: number;
      prevHaClose: number;
      fastEma: number;
      slowEma: number;
      sigEma: number;
      prevHistVal: number;
      macd: LinePoint[];
      signalLine: LinePoint[];
      zero: LinePoint[];
      histogram: HistogramPoint[];
    }
  | {
      kind: 'atr';
      p: number;
      atr: number;
      prevClose: number;
      data: LinePoint[];
    }
  | {
      kind: 'supertrend';
      p: number;
      mult: number;
      atr: number;
      prevClose: number;
      finalUpper: number;
      finalLower: number;
      trend: 1 | -1;
      supertrend: LinePoint[];
      upperBand: LinePoint[];
      lowerBand: LinePoint[];
    }
  | {
      kind: 'vwap';
      source: string;
      isHeikin: boolean;
      period: string;
      dayMode: SessionDayMode;
      bands: IndicatorConfig['bands'];
      currentKey: string;
      cumVol: number;
      vwapMean: number;
      weightedM2: number;
      prevHaOpen: number;
      prevHaClose: number;
      vwap: LinePoint[];
      upper1: LinePoint[];
      lower1: LinePoint[];
      upper2: LinePoint[];
      lower2: LinePoint[];
      upper3: LinePoint[];
      lower3: LinePoint[];
    }
  | {
      kind: 'adx';
      p: number;
      smoothedTr: number;
      smoothedPlusDm: number;
      smoothedMinusDm: number;
      adx: number;
      prevHigh: number;
      prevLow: number;
      prevClose: number;
      adxLine: LinePoint[];
      plusDi: LinePoint[];
      minusDi: LinePoint[];
    }
  | {
      kind: 'obv';
      obv: number;
      prevClose: number;
      data: LinePoint[];
    }
  | {
      kind: 'pivot';
      sessionMode: SessionDayMode;
      lastDayKey: string;
      todayLevels: { p: number; r1: number; s1: number; r2: number; s2: number };
      pivot: LinePoint[];
      r1: LinePoint[];
      s1: LinePoint[];
      r2: LinePoint[];
      s2: LinePoint[];
    }
  | {
      kind: 'hma';
      p: number;
      suffixLen: number;
      source: string;
      isHeikin: boolean;
      haSeries?: number[];
      prevHaOpen: number;
      prevHaClose: number;
      data: LinePoint[];
    }
  | {
      kind: 'stoch';
      kp: number;
      dp: number;
      sk: number;
      suffixLen: number;
      k: LinePoint[];
      d: LinePoint[];
    }
  | {
      kind: 'ichimoku';
      tp: number;
      kp: number;
      sbp: number;
      tenkan: LinePoint[];
      kijun: LinePoint[];
      spanA: LinePoint[];
      spanB: LinePoint[];
      chikou: LinePoint[];
    }
  | {
      kind: 'pace_of_tape';
      lookback: number;
      main: LinePoint[];
      threshold: LinePoint[];
    }
  | {
      kind: 'bar_delta';
      upColor: string;
      downColor: string;
      zeroLine: LinePoint[];
      candles: CVDCandlePoint[];
    };

interface IncrementalCacheEntry {
  sourceLen: number;
  datasetGen?: number;
  sampleIndices: number[];
  sampleSnaps: CandleSnap[];
  tailSnap: CandleSnap;
  lastResult: ComputedIndicatorSeries;
  cp: WindowedCheckpoint;
}

const MAX_INCREMENTAL_CACHE_ENTRIES = 64;
const indicatorIncrementalCache = new Map<string, IncrementalCacheEntry>();

export function clearIndicatorComputeCache(): void {
  indicatorIncrementalCache.clear();
}

function captureCandleSnap(c: CanonicalCandle): CandleSnap {
  return {
    t: c.openTimeMs,
    o: c.open,
    h: c.high,
    l: c.low,
    c: c.close,
    v: c.volume,
    bv: typeof c.buyVolume === 'number' ? c.buyVolume : Number.NaN,
    sv: typeof c.sellVolume === 'number' ? c.sellVolume : Number.NaN,
  };
}

function matchesCandleSnap(c: CanonicalCandle | undefined, snap: CandleSnap): boolean {
  if (!c) return false;
  if (
    c.openTimeMs !== snap.t ||
    c.open !== snap.o ||
    c.high !== snap.h ||
    c.low !== snap.l ||
    c.close !== snap.c ||
    c.volume !== snap.v
  ) {
    return false;
  }
  const bv = typeof c.buyVolume === 'number' ? c.buyVolume : Number.NaN;
  const sv = typeof c.sellVolume === 'number' ? c.sellVolume : Number.NaN;
  return (bv === snap.bv || (Number.isNaN(bv) && Number.isNaN(snap.bv))) &&
    (sv === snap.sv || (Number.isNaN(sv) && Number.isNaN(snap.sv)));
}

function getPrefixSampleIndices(cpIdx: number): number[] {
  if (cpIdx <= 0) return [0];
  const raw = [
    0,
    Math.min(1, cpIdx),
    Math.floor(cpIdx / 3),
    Math.floor((cpIdx * 2) / 3),
    Math.max(0, cpIdx - 1),
    cpIdx,
  ];
  const unique: number[] = [];
  for (const idx of raw) {
    if (unique.length === 0 || unique[unique.length - 1] !== idx) {
      unique.push(idx);
    }
  }
  return unique;
}

function resolveIndicatorTypeId(config: IndicatorConfig): IndicatorTypeId {
  return (
    config.typeId ??
    (config.id.startsWith('rsi')
      ? 'rsi'
      : config.id.startsWith('sma')
        ? 'sma'
        : config.id.startsWith('wma')
          ? 'wma'
          : config.id.startsWith('hma')
            ? 'hma'
            : config.id.startsWith('bb')
              ? 'bb'
              : config.id.startsWith('vwap')
                ? 'vwap'
                : config.id.startsWith('macd')
                  ? 'macd'
                  : config.id.startsWith('atr')
                    ? 'atr'
                    : config.id.startsWith('supertrend')
                      ? 'supertrend'
                      : config.id.startsWith('stoch')
                        ? 'stoch'
                        : config.id.startsWith('adx')
                          ? 'adx'
                          : config.id.startsWith('ichimoku')
                            ? 'ichimoku'
                            : config.id.startsWith('obv')
                              ? 'obv'
                              : config.id.startsWith('pivot')
                                ? 'pivot'
                                : config.id.startsWith('cvd')
                                  ? 'cvd'
                                  : config.id.startsWith('bar_delta')
                                    ? 'bar_delta'
                                    : config.id.startsWith('pace_of_tape')
                                      ? 'pace_of_tape'
                                      : config.id.startsWith('bar_statistics')
                                        ? 'bar_statistics'
                                        : 'ema')
  );
}

function isHeikinSource(source?: string): boolean {
  return source === 'haOpen' || source === 'haHigh' || source === 'haLow' || source === 'haClose';
}

function extractHaValueAt(
  c: CanonicalCandle,
  idx: number,
  source: string,
  prevHaOpen: number,
  prevHaClose: number,
): { val: number; haOpen: number; haClose: number } {
  const haClose = (c.open + c.high + c.low + c.close) / 4;
  const haOpen = idx === 0 ? (c.open + c.close) / 2 : (prevHaOpen + prevHaClose) / 2;
  const val =
    source === 'haOpen'
      ? haOpen
      : source === 'haHigh'
        ? Math.max(c.high, haOpen, haClose)
        : source === 'haLow'
          ? Math.min(c.low, haOpen, haClose)
          : haClose;
  return { val, haOpen, haClose };
}

function getSourceValAt(candles: readonly CanonicalCandle[], idx: number, source: string, haSeries?: number[]): number {
  if (haSeries) return haSeries[idx];
  if (!source || source === 'close') return candles[idx].close;
  return getPriceBySource(candles[idx], source);
}

function areRawTimesStrictlyAscendingSec(candles: readonly CanonicalCandle[]): boolean {
  let prev = -Infinity;
  for (let i = 0; i < candles.length; i++) {
    const ms = candles[i].openTimeMs;
    if (!Number.isFinite(ms)) return false;
    const sec = Math.floor(ms / 1000);
    if (sec <= prev) return false;
    prev = sec;
  }
  return true;
}

function cloneResultWithArrays(res: ComputedIndicatorSeries): ComputedIndicatorSeries {
  return {
    ...res,
    lines: res.lines.map((l) => ({ ...l, data: l.data.slice() })),
    ...(res.histograms
      ? { histograms: res.histograms.map((h) => ({ ...h, data: h.data.slice() })) }
      : {}),
    ...(res.candles
      ? { candles: res.candles.map((cs) => ({ ...cs, data: cs.data.slice() })) }
      : {}),
  };
}

function macdHistColor(val: number, prevVal: number): string {
  return val >= 0
    ? val >= prevVal
      ? 'rgba(8, 153, 129, 0.78)'
      : 'rgba(8, 153, 129, 0.42)'
    : val <= prevVal
      ? 'rgba(242, 54, 69, 0.78)'
      : 'rgba(242, 54, 69, 0.42)';
}

function computeBarDeltaAt(c: CanonicalCandle): { candle: CVDCandlePoint; zero: LinePoint } {
  const round6 = (v: number): number => Math.round(v * 1e6) / 1e6;
  const t = toUtcSec(c.openTimeMs);
  const cBuyVol = typeof c.buyVolume === 'number' && Number.isFinite(c.buyVolume) ? c.buyVolume : 0;
  const cSellVol = typeof c.sellVolume === 'number' && Number.isFinite(c.sellVolume) ? c.sellVolume : 0;
  const hasTakerSplit = cBuyVol + cSellVol > 0;
  let delta = 0;
  if (hasTakerSplit) {
    delta = round6(cBuyVol - cSellVol);
  } else {
    const range = c.high - c.low;
    const vol = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 100;
    delta = range > 0 ? round6(vol * ((c.close - c.open) / range) * 0.65) : 0;
  }
  const bodyMax = Math.max(0, delta);
  const bodyMin = Math.min(0, delta);
  let maxDelta = bodyMax;
  let minDelta = bodyMin;
  const range = c.high - c.low;
  if (range > 0) {
    const effVol = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 100;
    const wickBase = Math.max(Math.abs(delta), effVol * 0.28);
    const upperRatio = Math.max(0, c.high - Math.max(c.open, c.close)) / range;
    const lowerRatio = Math.max(0, Math.min(c.open, c.close) - c.low) / range;
    maxDelta = round6(bodyMax + upperRatio * wickBase * 0.7);
    minDelta = round6(bodyMin - lowerRatio * wickBase * 0.7);
  }
  return {
    candle: { time: t, open: 0, high: maxDelta, low: minDelta, close: delta },
    zero: { time: t, value: 0 },
  };
}

function advanceCheckpointAndBuildResult(
  cp: WindowedCheckpoint,
  candles: readonly CanonicalCandle[],
  idx: number,
  config: IndicatorConfig,
  commitIntoCheckpoint: boolean,
): ComputedIndicatorSeries | null {
  const c = candles[idx];
  const t = toUtcSec(c.openTimeMs);
  const color = config.color || '#2962FF';
  const mainWidth = clampLineWidth(config.lineWidth, 2);
  const mainStyle = normalizeLineStyle(config.lineStyle, 'solid');
  const mainDashed = mainStyle === 'dashed' || mainStyle === 'dotted';

  if (cp.kind === 'sma') {
    let valSrc = 0;
    let nextHaOpen = cp.prevHaOpen;
    let nextHaClose = cp.prevHaClose;
    if (cp.isHeikin) {
      const ha = extractHaValueAt(c, idx, cp.source, cp.prevHaOpen, cp.prevHaClose);
      valSrc = ha.val;
      nextHaOpen = ha.haOpen;
      nextHaClose = ha.haClose;
    } else {
      valSrc = getSourceValAt(candles, idx, cp.source);
    }

    let nextRolling = cp.rolling;
    let nextInvalid = cp.invalidCount;
    if ((idx & 511) === 511) {
      nextRolling = 0;
      nextInvalid = 0;
      for (let k = idx - cp.p + 1; k < idx; k++) {
        const vk = getSourceValAt(candles, k, cp.source, cp.haSeries);
        if (Number.isFinite(vk)) nextRolling += vk;
        else nextInvalid++;
      }
      if (Number.isFinite(valSrc)) nextRolling += valSrc;
      else nextInvalid++;
    } else {
      if (Number.isFinite(valSrc)) nextRolling += valSrc;
      else nextInvalid++;
      if (idx >= cp.p) {
        const oldVal = getSourceValAt(candles, idx - cp.p, cp.source, cp.haSeries);
        if (Number.isFinite(oldVal)) nextRolling -= oldVal;
        else nextInvalid--;
      }
    }
    if (nextInvalid !== 0) return null;
    const pt: LinePoint = { time: t, value: nextRolling / cp.p };
    if (commitIntoCheckpoint) {
      cp.rolling = nextRolling;
      cp.invalidCount = nextInvalid;
      cp.prevHaOpen = nextHaOpen;
      cp.prevHaClose = nextHaClose;
      if (cp.haSeries) cp.haSeries.push(valSrc);
      cp.data.push(pt);
      return null;
    }
    const nextData = cp.data.slice();
    nextData.push(pt);
    return {
      id: config.id,
      typeId: 'sma',
      label: `SMA (${cp.p})`,
      pane: 'overlay',
      lines: [
        { key: 'main', color, lineWidth: mainWidth, dashed: mainDashed, lineStyle: mainStyle, isPrimary: true, data: nextData },
      ],
    };
  }

  if (cp.kind === 'ema') {
    let valSrc = 0;
    let nextHaOpen = cp.prevHaOpen;
    let nextHaClose = cp.prevHaClose;
    if (cp.isHeikin) {
      const ha = extractHaValueAt(c, idx, cp.source, cp.prevHaOpen, cp.prevHaClose);
      valSrc = ha.val;
      nextHaOpen = ha.haOpen;
      nextHaClose = ha.haClose;
    } else {
      valSrc = getSourceValAt(candles, idx, cp.source);
    }
    const nextEma = Number.isFinite(valSrc) ? valSrc * cp.k + cp.ema * (1 - cp.k) : cp.ema;
    if (!Number.isFinite(nextEma)) return null;
    const pt: LinePoint = { time: t, value: nextEma };
    if (commitIntoCheckpoint) {
      cp.ema = nextEma;
      cp.prevHaOpen = nextHaOpen;
      cp.prevHaClose = nextHaClose;
      cp.data.push(pt);
      return null;
    }
    const nextData = cp.data.slice();
    nextData.push(pt);
    return {
      id: config.id,
      typeId: 'ema',
      label: `EMA (${cp.p})`,
      pane: 'overlay',
      lines: [
        { key: 'main', color, lineWidth: mainWidth, dashed: mainDashed, lineStyle: mainStyle, isPrimary: true, data: nextData },
      ],
    };
  }

  if (cp.kind === 'wma') {
    let valSrc = 0;
    let nextHaOpen = cp.prevHaOpen;
    let nextHaClose = cp.prevHaClose;
    if (cp.isHeikin) {
      const ha = extractHaValueAt(c, idx, cp.source, cp.prevHaOpen, cp.prevHaClose);
      valSrc = ha.val;
      nextHaOpen = ha.haOpen;
      nextHaClose = ha.haClose;
    } else {
      valSrc = getSourceValAt(candles, idx, cp.source);
    }
    let nextPlain = cp.plainSum;
    let nextWeighted = cp.weightedSum;
    let nextInvalid = cp.invalidCount;
    if ((idx & 511) === 511) {
      nextPlain = 0;
      nextWeighted = 0;
      nextInvalid = 0;
      for (let k = 0; k < cp.p; k++) {
        const srcIdx = idx - cp.p + 1 + k;
        const vk = srcIdx === idx ? valSrc : getSourceValAt(candles, srcIdx, cp.source, cp.haSeries);
        if (!Number.isFinite(vk)) nextInvalid++;
        else {
          nextPlain += vk;
          nextWeighted += vk * (k + 1);
        }
      }
    } else {
      const oldRaw = getSourceValAt(candles, idx - cp.p, cp.source, cp.haSeries);
      if (!Number.isFinite(valSrc)) nextInvalid++;
      if (!Number.isFinite(oldRaw)) nextInvalid--;
      const cv = Number.isFinite(valSrc) ? valSrc : 0;
      const leaving = Number.isFinite(oldRaw) ? oldRaw : 0;
      nextWeighted = nextWeighted + cp.p * cv - nextPlain;
      nextPlain = nextPlain + cv - leaving;
    }
    if (nextInvalid !== 0) return null;
    const pt: LinePoint = { time: t, value: nextWeighted / cp.weightSum };
    if (commitIntoCheckpoint) {
      cp.plainSum = nextPlain;
      cp.weightedSum = nextWeighted;
      cp.invalidCount = nextInvalid;
      cp.prevHaOpen = nextHaOpen;
      cp.prevHaClose = nextHaClose;
      if (cp.haSeries) cp.haSeries.push(valSrc);
      cp.data.push(pt);
      return null;
    }
    const nextData = cp.data.slice();
    nextData.push(pt);
    return {
      id: config.id,
      typeId: 'wma',
      label: `WMA (${cp.p})`,
      pane: 'overlay',
      lines: [
        { key: 'main', color, lineWidth: mainWidth, dashed: mainDashed, lineStyle: mainStyle, isPrimary: true, data: nextData },
      ],
    };
  }

  if (cp.kind === 'bb') {
    let valSrc = 0;
    let nextHaOpen = cp.prevHaOpen;
    let nextHaClose = cp.prevHaClose;
    if (cp.isHeikin) {
      const ha = extractHaValueAt(c, idx, cp.source, cp.prevHaOpen, cp.prevHaClose);
      valSrc = ha.val;
      nextHaOpen = ha.haOpen;
      nextHaClose = ha.haClose;
    } else {
      valSrc = getSourceValAt(candles, idx, cp.source);
    }

    let nextAnchor = cp.anchor;
    let nextSum = cp.sum;
    let nextSumSq = cp.sumSq;
    let nextInvalid = cp.invalidCount;
    if ((idx & 511) === 511) {
      nextAnchor = Number.isFinite(valSrc) ? valSrc : 0;
      nextSum = 0;
      nextSumSq = 0;
      nextInvalid = 0;
      for (let k = idx - cp.p + 1; k <= idx; k++) {
        const vk = k === idx ? valSrc : getSourceValAt(candles, k, cp.source, cp.haSeries);
        if (!Number.isFinite(vk)) nextInvalid++;
        else {
          const xk = vk - nextAnchor;
          nextSum += xk;
          nextSumSq += xk * xk;
        }
      }
    } else {
      if (!Number.isFinite(valSrc)) nextInvalid++;
      else {
        const x = valSrc - nextAnchor;
        nextSum += x;
        nextSumSq += x * x;
      }
      const cOld = getSourceValAt(candles, idx - cp.p, cp.source, cp.haSeries);
      if (!Number.isFinite(cOld)) nextInvalid--;
      else {
        const old = cOld - nextAnchor;
        nextSum -= old;
        nextSumSq -= old * old;
      }
    }
    if (nextInvalid !== 0) return null;
    const meanShifted = nextSum / cp.p;
    const mean = nextAnchor + meanShifted;
    const variance = Math.max(0, nextSumSq / cp.p - meanShifted * meanShifted);
    const sd = Math.sqrt(variance);
    const bPt: LinePoint = { time: t, value: mean };
    const uPt: LinePoint = { time: t, value: mean + cp.mult * sd };
    const lPt: LinePoint = { time: t, value: mean - cp.mult * sd };
    if (commitIntoCheckpoint) {
      cp.anchor = nextAnchor;
      cp.sum = nextSum;
      cp.sumSq = nextSumSq;
      cp.invalidCount = nextInvalid;
      cp.prevHaOpen = nextHaOpen;
      cp.prevHaClose = nextHaClose;
      if (cp.haSeries) cp.haSeries.push(valSrc);
      cp.basis.push(bPt);
      cp.upper.push(uPt);
      cp.lower.push(lPt);
      return null;
    }
    const bandWidth = clampLineWidth(config.lineWidth, 1);
    const nextUpper = cp.upper.slice();
    const nextBasis = cp.basis.slice();
    const nextLower = cp.lower.slice();
    nextUpper.push(uPt);
    nextBasis.push(bPt);
    nextLower.push(lPt);
    return {
      id: config.id,
      typeId: 'bb',
      label: `BB (${cp.p}, ${cp.mult})`,
      pane: 'overlay',
      lines: [
        { key: 'upper', color, lineWidth: bandWidth, lineStyle: mainStyle, dashed: mainDashed, data: nextUpper },
        { key: 'basis', color, lineWidth: bandWidth, dashed: true, lineStyle: 'dashed', isPrimary: true, data: nextBasis },
        { key: 'lower', color, lineWidth: bandWidth, lineStyle: mainStyle, dashed: mainDashed, data: nextLower },
      ],
    };
  }

  if (cp.kind === 'rsi') {
    let valSrc = 0;
    let nextHaOpen = cp.prevHaOpen;
    let nextHaClose = cp.prevHaClose;
    if (cp.isHeikin) {
      const ha = extractHaValueAt(c, idx, cp.source, cp.prevHaOpen, cp.prevHaClose);
      valSrc = ha.val;
      nextHaOpen = ha.haOpen;
      nextHaClose = ha.haClose;
    } else {
      valSrc = getSourceValAt(candles, idx, cp.source);
    }
    const rawDelta = valSrc - cp.prevCloseVal;
    const delta = Number.isFinite(rawDelta) ? rawDelta : 0;
    const gain = delta > 0 ? delta : 0;
    const loss = delta < 0 ? -delta : 0;
    const nextGain = (cp.avgGain * (cp.p - 1) + gain) / cp.p;
    const nextLoss = (cp.avgLoss * (cp.p - 1) + loss) / cp.p;
    const rsiVal = nextLoss === 0 ? (nextGain === 0 ? 50 : 100) : 100 - 100 / (1 + nextGain / nextLoss);
    if (!Number.isFinite(rsiVal)) return null;
    const pt: LinePoint = { time: t, value: rsiVal };
    if (commitIntoCheckpoint) {
      cp.avgGain = nextGain;
      cp.avgLoss = nextLoss;
      cp.prevCloseVal = Number.isFinite(valSrc) ? valSrc : cp.prevCloseVal;
      cp.prevHaOpen = nextHaOpen;
      cp.prevHaClose = nextHaClose;
      cp.data.push(pt);
      return null;
    }
    const nextData = cp.data.slice();
    nextData.push(pt);
    return {
      id: config.id,
      typeId: 'rsi',
      label: `RSI (${cp.p})`,
      pane: 'oscillator',
      lines: [
        { key: 'main', color, lineWidth: mainWidth, dashed: mainDashed, lineStyle: mainStyle, isPrimary: true, data: nextData },
      ],
    };
  }

  if (cp.kind === 'macd') {
    let valSrc = 0;
    let nextHaOpen = cp.prevHaOpen;
    let nextHaClose = cp.prevHaClose;
    if (cp.isHeikin) {
      const ha = extractHaValueAt(c, idx, cp.source, cp.prevHaOpen, cp.prevHaClose);
      valSrc = ha.val;
      nextHaOpen = ha.haOpen;
      nextHaClose = ha.haClose;
    } else {
      valSrc = getSourceValAt(candles, idx, cp.source);
    }
    if (!Number.isFinite(valSrc)) return null;
    const nextFast = valSrc * cp.kf + cp.fastEma * (1 - cp.kf);
    const nextSlow = valSrc * cp.ks + cp.slowEma * (1 - cp.ks);
    const macdVal = nextFast - nextSlow;
    const nextSig = macdVal * cp.ksig + cp.sigEma * (1 - cp.ksig);
    const histVal = macdVal - nextSig;
    const histBar: HistogramPoint = { time: t, value: histVal, color: macdHistColor(histVal, cp.prevHistVal) };
    const mPt: LinePoint = { time: t, value: macdVal };
    const sPt: LinePoint = { time: t, value: nextSig };
    const zPt: LinePoint = { time: t, value: 0 };
    if (commitIntoCheckpoint) {
      cp.fastEma = nextFast;
      cp.slowEma = nextSlow;
      cp.sigEma = nextSig;
      cp.prevHistVal = histVal;
      cp.prevHaOpen = nextHaOpen;
      cp.prevHaClose = nextHaClose;
      cp.macd.push(mPt);
      cp.signalLine.push(sPt);
      cp.zero.push(zPt);
      cp.histogram.push(histBar);
      return null;
    }
    const nextMacd = cp.macd.slice();
    const nextSignal = cp.signalLine.slice();
    const nextZero = cp.zero.slice();
    const nextHist = cp.histogram.slice();
    nextMacd.push(mPt);
    nextSignal.push(sPt);
    nextZero.push(zPt);
    nextHist.push(histBar);
    return {
      id: config.id,
      typeId: 'macd',
      label: `MACD (${cp.fast}, ${cp.slow}, ${cp.signal})`,
      pane: 'oscillator',
      lines: [
        { key: 'main', color, lineWidth: mainWidth, dashed: mainDashed, lineStyle: mainStyle, isPrimary: true, data: nextMacd },
        { key: 'signal', color: '#F59E0B', lineWidth: 1, lineStyle: 'solid', data: nextSignal },
        { key: 'zero', color: 'rgba(120, 123, 134, 0.4)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: nextZero },
      ],
      histograms: [{ key: 'histogram', color: '#089981', data: nextHist }],
    };
  }

  if (cp.kind === 'atr') {
    const rawTr = Math.max(c.high - c.low, Math.abs(c.high - cp.prevClose), Math.abs(c.low - cp.prevClose));
    const trVal = Number.isFinite(rawTr) && rawTr > 0 ? rawTr : 0;
    const nextAtr = (cp.atr * (cp.p - 1) + trVal) / cp.p;
    if (!Number.isFinite(nextAtr)) return null;
    const pt: LinePoint = { time: t, value: nextAtr };
    if (commitIntoCheckpoint) {
      cp.atr = nextAtr;
      cp.prevClose = Number.isFinite(c.close) ? c.close : cp.prevClose;
      cp.data.push(pt);
      return null;
    }
    const nextData = cp.data.slice();
    nextData.push(pt);
    return {
      id: config.id,
      typeId: 'atr',
      label: `ATR (${cp.p})`,
      pane: 'oscillator',
      lines: [
        { key: 'main', color, lineWidth: mainWidth, dashed: mainDashed, lineStyle: mainStyle, isPrimary: true, data: nextData },
      ],
    };
  }

  if (cp.kind === 'supertrend') {
    const rawTr = Math.max(c.high - c.low, Math.abs(c.high - cp.prevClose), Math.abs(c.low - cp.prevClose));
    const trVal = Number.isFinite(rawTr) && rawTr > 0 ? rawTr : 0;
    const nextAtr = (cp.atr * (cp.p - 1) + trVal) / cp.p;
    const hl2 = (c.high + c.low) / 2;
    const basicUpper = hl2 + cp.mult * nextAtr;
    const basicLower = hl2 - cp.mult * nextAtr;
    if (!Number.isFinite(basicUpper) || !Number.isFinite(basicLower)) return null;
    const finalUpper =
      basicUpper < cp.finalUpper || cp.prevClose > cp.finalUpper ? basicUpper : cp.finalUpper;
    const finalLower =
      basicLower > cp.finalLower || cp.prevClose < cp.finalLower ? basicLower : cp.finalLower;
    const closeVal = Number.isFinite(c.close) ? c.close : cp.prevClose;
    let currTrend: 1 | -1;
    let currSupertrend: number;
    if (cp.trend === -1) {
      if (closeVal > finalUpper) {
        currTrend = 1;
        currSupertrend = finalLower;
      } else {
        currTrend = -1;
        currSupertrend = finalUpper;
      }
    } else {
      if (closeVal < finalLower) {
        currTrend = -1;
        currSupertrend = finalUpper;
      } else {
        currTrend = 1;
        currSupertrend = finalLower;
      }
    }
    const stPt: LinePoint = { time: t, value: currSupertrend };
    const uPt: LinePoint = { time: t, value: finalUpper };
    const lPt: LinePoint = { time: t, value: finalLower };
    if (commitIntoCheckpoint) {
      cp.atr = nextAtr;
      cp.prevClose = closeVal;
      cp.finalUpper = finalUpper;
      cp.finalLower = finalLower;
      cp.trend = currTrend;
      cp.supertrend.push(stPt);
      cp.upperBand.push(uPt);
      cp.lowerBand.push(lPt);
      return null;
    }
    const nextSt = cp.supertrend.slice();
    const nextU = cp.upperBand.slice();
    const nextL = cp.lowerBand.slice();
    nextSt.push(stPt);
    nextU.push(uPt);
    nextL.push(lPt);
    return {
      id: config.id,
      typeId: 'supertrend',
      label: `Supertrend (${cp.p}, ${cp.mult})`,
      pane: 'overlay',
      lines: [
        { key: 'main', color, lineWidth: mainWidth, dashed: mainDashed, lineStyle: mainStyle, isPrimary: true, data: nextSt },
        { key: 'upper', color: '#EF4444', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: nextU },
        { key: 'lower', color: '#10B981', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: nextL },
      ],
    };
  }

  if (cp.kind === 'vwap') {
    let price: number;
    let nextHaOpen = cp.prevHaOpen;
    let nextHaClose = cp.prevHaClose;
    if (cp.isHeikin) {
      const ha = extractHaValueAt(c, idx, cp.source, cp.prevHaOpen, cp.prevHaClose);
      price = ha.val;
      nextHaOpen = ha.haOpen;
      nextHaClose = ha.haClose;
    } else {
      price = getPriceBySource(c, cp.source);
    }
    if (!Number.isFinite(price)) return null;
    const key = formatPeriodKeyForMode(c.openTimeMs, cp.period, cp.dayMode);
    let cumVol = cp.cumVol;
    let vwapMean = cp.vwapMean;
    let weightedM2 = cp.weightedM2;
    if (key !== cp.currentKey) {
      cumVol = 0;
      vwapMean = 0;
      weightedM2 = 0;
    }
    const vol = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 0;
    if (vol > 0) {
      const nextCumVol = cumVol + vol;
      const delta = price - vwapMean;
      vwapMean += (vol / nextCumVol) * delta;
      weightedM2 += vol * delta * (price - vwapMean);
      cumVol = nextCumVol;
    }
    const vwapVal = cumVol > 0 ? vwapMean : price;
    if (!Number.isFinite(vwapVal)) return null;
    const bands = cp.bands;
    const hasBands = Boolean(bands && (bands.band1Enabled || bands.band2Enabled || bands.band3Enabled));
    const variance = cumVol > 0 ? Math.max(0, weightedM2 / cumVol) : 0;
    const sd = hasBands ? Math.sqrt(variance) : 0;
    const vPt: LinePoint = { time: t, value: vwapVal };

    if (commitIntoCheckpoint) {
      cp.currentKey = key;
      cp.cumVol = cumVol;
      cp.vwapMean = vwapMean;
      cp.weightedM2 = weightedM2;
      cp.prevHaOpen = nextHaOpen;
      cp.prevHaClose = nextHaClose;
      cp.vwap.push(vPt);
      if (bands?.band1Enabled) {
        const m1 = bands.band1Mult ?? 1;
        cp.upper1.push({ time: t, value: vwapVal + m1 * sd });
        cp.lower1.push({ time: t, value: vwapVal - m1 * sd });
      }
      if (bands?.band2Enabled) {
        const m2 = bands.band2Mult ?? 2;
        cp.upper2.push({ time: t, value: vwapVal + m2 * sd });
        cp.lower2.push({ time: t, value: vwapVal - m2 * sd });
      }
      if (bands?.band3Enabled) {
        const m3 = bands.band3Mult ?? 3;
        cp.upper3.push({ time: t, value: vwapVal + m3 * sd });
        cp.lower3.push({ time: t, value: vwapVal - m3 * sd });
      }
      return null;
    }

    const nextVwap = cp.vwap.slice();
    nextVwap.push(vPt);
    const lines: ComputedIndicatorSeries['lines'] = [
      { key: 'main', color, lineWidth: mainWidth, dashed: mainDashed, lineStyle: mainStyle, isPrimary: true, data: nextVwap },
    ];
    if (bands?.band1Enabled && cp.upper1.length > 0 && cp.lower1.length > 0) {
      const m1 = bands.band1Mult ?? 1;
      const b1Style = normalizeLineStyle(bands.band1Style, 'dashed');
      const b1W = clampLineWidth(bands.band1Width, 1);
      const u1 = cp.upper1.slice();
      const l1 = cp.lower1.slice();
      u1.push({ time: t, value: vwapVal + m1 * sd });
      l1.push({ time: t, value: vwapVal - m1 * sd });
      lines.push(
        { key: 'upper1', color: bands.band1Color || color, lineWidth: b1W, dashed: b1Style !== 'solid', lineStyle: b1Style, data: u1 },
        { key: 'lower1', color: bands.band1Color || color, lineWidth: b1W, dashed: b1Style !== 'solid', lineStyle: b1Style, data: l1 },
      );
    }
    if (bands?.band2Enabled && cp.upper2.length > 0 && cp.lower2.length > 0) {
      const m2 = bands.band2Mult ?? 2;
      const b2Style = normalizeLineStyle(bands.band2Style, 'dashed');
      const b2W = clampLineWidth(bands.band2Width, 1);
      const u2 = cp.upper2.slice();
      const l2 = cp.lower2.slice();
      u2.push({ time: t, value: vwapVal + m2 * sd });
      l2.push({ time: t, value: vwapVal - m2 * sd });
      lines.push(
        { key: 'upper2', color: bands.band2Color || '#8B5CF6', lineWidth: b2W, dashed: b2Style !== 'solid', lineStyle: b2Style, data: u2 },
        { key: 'lower2', color: bands.band2Color || '#8B5CF6', lineWidth: b2W, dashed: b2Style !== 'solid', lineStyle: b2Style, data: l2 },
      );
    }
    if (bands?.band3Enabled && cp.upper3.length > 0 && cp.lower3.length > 0) {
      const m3 = bands.band3Mult ?? 3;
      const b3Style = normalizeLineStyle(bands.band3Style, 'dashed');
      const b3W = clampLineWidth(bands.band3Width, 1);
      const u3 = cp.upper3.slice();
      const l3 = cp.lower3.slice();
      u3.push({ time: t, value: vwapVal + m3 * sd });
      l3.push({ time: t, value: vwapVal - m3 * sd });
      lines.push(
        { key: 'upper3', color: bands.band3Color || '#F59E0B', lineWidth: b3W, dashed: b3Style !== 'solid', lineStyle: b3Style, data: u3 },
        { key: 'lower3', color: bands.band3Color || '#F59E0B', lineWidth: b3W, dashed: b3Style !== 'solid', lineStyle: b3Style, data: l3 },
      );
    }
    return {
      id: config.id,
      typeId: 'vwap',
      label: config.name || `VWAP (${(config.source || 'hlc3').toUpperCase()}, ${config.period || 'Session'})`,
      pane: 'overlay',
      lines,
    };
  }

  if (cp.kind === 'adx') {
    const upMove = c.high - cp.prevHigh;
    const downMove = cp.prevLow - c.low;
    const pDm = upMove > downMove && upMove > 0 && Number.isFinite(upMove) ? upMove : 0;
    const mDm = downMove > upMove && downMove > 0 && Number.isFinite(downMove) ? downMove : 0;
    const rawTr = Math.max(c.high - c.low, Math.abs(c.high - cp.prevClose), Math.abs(c.low - cp.prevClose));
    const trVal = Number.isFinite(rawTr) && rawTr > 0 ? rawTr : 0;
    const smoothedTr = cp.smoothedTr - cp.smoothedTr / cp.p + trVal;
    const smoothedPlusDm = cp.smoothedPlusDm - cp.smoothedPlusDm / cp.p + pDm;
    const smoothedMinusDm = cp.smoothedMinusDm - cp.smoothedMinusDm / cp.p + mDm;
    const plusDi = smoothedTr === 0 ? 0 : (smoothedPlusDm / smoothedTr) * 100;
    const minusDi = smoothedTr === 0 ? 0 : (smoothedMinusDm / smoothedTr) * 100;
    const diSum = plusDi + minusDi;
    const dx = diSum === 0 ? 0 : (Math.abs(plusDi - minusDi) / diSum) * 100;
    const nextAdx = (cp.adx * (cp.p - 1) + dx) / cp.p;
    if (!Number.isFinite(nextAdx)) return null;
    const adxPt: LinePoint = { time: t, value: nextAdx };
    const pPt: LinePoint = { time: t, value: plusDi };
    const mPt: LinePoint = { time: t, value: minusDi };
    if (commitIntoCheckpoint) {
      cp.smoothedTr = smoothedTr;
      cp.smoothedPlusDm = smoothedPlusDm;
      cp.smoothedMinusDm = smoothedMinusDm;
      cp.adx = nextAdx;
      cp.prevHigh = c.high;
      cp.prevLow = c.low;
      cp.prevClose = c.close;
      cp.adxLine.push(adxPt);
      cp.plusDi.push(pPt);
      cp.minusDi.push(mPt);
      return null;
    }
    const nextAdxLine = cp.adxLine.slice();
    const nextPlus = cp.plusDi.slice();
    const nextMinus = cp.minusDi.slice();
    nextAdxLine.push(adxPt);
    nextPlus.push(pPt);
    nextMinus.push(mPt);
    return {
      id: config.id,
      typeId: 'adx',
      label: `ADX (${cp.p})`,
      pane: 'oscillator',
      lines: [
        { key: 'main', color, lineWidth: mainWidth, dashed: mainDashed, lineStyle: mainStyle, isPrimary: true, data: nextAdxLine },
        { key: 'plusDi', color: '#10B981', lineWidth: 1, lineStyle: 'solid', data: nextPlus },
        { key: 'minusDi', color: '#EF4444', lineWidth: 1, lineStyle: 'solid', data: nextMinus },
      ],
    };
  }

  if (cp.kind === 'obv') {
    const vol = Number.isFinite(c.volume) ? c.volume : 0;
    const nextObv = c.close > cp.prevClose ? cp.obv + vol : c.close < cp.prevClose ? cp.obv - vol : cp.obv;
    const pt: LinePoint = { time: t, value: nextObv };
    if (commitIntoCheckpoint) {
      cp.obv = nextObv;
      cp.prevClose = c.close;
      cp.data.push(pt);
      return null;
    }
    const nextData = cp.data.slice();
    nextData.push(pt);
    return {
      id: config.id,
      typeId: 'obv',
      label: 'OBV',
      pane: 'oscillator',
      lines: [
        { key: 'main', color, lineWidth: mainWidth, dashed: mainDashed, lineStyle: mainStyle, isPrimary: true, data: nextData },
      ],
    };
  }

  if (cp.kind === 'pivot') {
    const dayKey = formatSessionDayKeyForMode(c.openTimeMs, cp.sessionMode);
    if (dayKey !== cp.lastDayKey) return null;
    const pPt: LinePoint = { time: t, value: cp.todayLevels.p };
    const r1Pt: LinePoint = { time: t, value: cp.todayLevels.r1 };
    const s1Pt: LinePoint = { time: t, value: cp.todayLevels.s1 };
    const r2Pt: LinePoint = { time: t, value: cp.todayLevels.r2 };
    const s2Pt: LinePoint = { time: t, value: cp.todayLevels.s2 };
    if (commitIntoCheckpoint) {
      cp.pivot.push(pPt);
      cp.r1.push(r1Pt);
      cp.s1.push(s1Pt);
      cp.r2.push(r2Pt);
      cp.s2.push(s2Pt);
      return null;
    }
    const np = cp.pivot.slice();
    const nr1 = cp.r1.slice();
    const ns1 = cp.s1.slice();
    const nr2 = cp.r2.slice();
    const ns2 = cp.s2.slice();
    np.push(pPt);
    nr1.push(r1Pt);
    ns1.push(s1Pt);
    nr2.push(r2Pt);
    ns2.push(s2Pt);
    return {
      id: config.id,
      typeId: 'pivot',
      label: 'Floor Pivots (P, R1/S1, R2/S2)',
      pane: 'overlay',
      lines: [
        { key: 'pivot', color: color || '#EAB308', lineWidth: mainWidth === 2 ? 1 : mainWidth, dashed: mainDashed, lineStyle: mainStyle, isPrimary: true, data: np },
        { key: 'r1', color: '#EF4444', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: nr1 },
        { key: 's1', color: '#10B981', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: ns1 },
        { key: 'r2', color: '#DC2626', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: nr2 },
        { key: 's2', color: '#059669', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: ns2 },
      ],
    };
  }

  if (cp.kind === 'hma') {
    const start = Math.max(0, idx - cp.suffixLen + 1);
    const sliceCandles: CandleClosePoint[] = new Array(idx - start + 1);
    let nextHaOpen = cp.prevHaOpen;
    let nextHaClose = cp.prevHaClose;
    for (let k = start; k <= idx; k++) {
      let closeVal: number;
      if (cp.isHeikin && k === idx) {
        const ha = extractHaValueAt(candles[k], k, cp.source, cp.prevHaOpen, cp.prevHaClose);
        closeVal = ha.val;
        nextHaOpen = ha.haOpen;
        nextHaClose = ha.haClose;
      } else {
        closeVal = getSourceValAt(candles, k, cp.source, cp.haSeries);
      }
      sliceCandles[k - start] = { openTimeMs: candles[k].openTimeMs, close: closeVal };
    }
    const hmaTail = calculateHmaPoints(sliceCandles, cp.p);
    if (hmaTail.length === 0) return null;
    const pt = hmaTail[hmaTail.length - 1];
    if (commitIntoCheckpoint) {
      cp.prevHaOpen = nextHaOpen;
      cp.prevHaClose = nextHaClose;
      if (cp.haSeries) cp.haSeries.push(sliceCandles[sliceCandles.length - 1].close);
      cp.data.push(pt);
      return null;
    }
    const nextData = cp.data.slice();
    nextData.push(pt);
    return {
      id: config.id,
      typeId: 'hma',
      label: `HMA (${cp.p})`,
      pane: 'overlay',
      lines: [
        { key: 'main', color, lineWidth: mainWidth, dashed: mainDashed, lineStyle: mainStyle, isPrimary: true, data: nextData },
      ],
    };
  }

  if (cp.kind === 'stoch') {
    const start = Math.max(0, idx - cp.suffixLen + 1);
    const stochTail = calculateStochasticSeries(candles.slice(start, idx + 1), cp.kp, cp.dp, cp.sk);
    if (stochTail.k.length === 0 || stochTail.d.length === 0) return null;
    const kPt = stochTail.k[stochTail.k.length - 1];
    const dPt = stochTail.d[stochTail.d.length - 1];
    if (commitIntoCheckpoint) {
      cp.k.push(kPt);
      cp.d.push(dPt);
      return null;
    }
    const nextK = cp.k.slice();
    const nextD = cp.d.slice();
    nextK.push(kPt);
    nextD.push(dPt);
    return {
      id: config.id,
      typeId: 'stoch',
      label: `Stoch (${cp.kp}, ${cp.dp}, ${cp.sk})`,
      pane: 'oscillator',
      lines: [
        { key: 'main', color, lineWidth: mainWidth, dashed: mainDashed, lineStyle: mainStyle, isPrimary: true, data: nextK },
        { key: 'signal', color: '#EC4899', lineWidth: 1, lineStyle: 'solid', data: nextD },
      ],
    };
  }

  if (cp.kind === 'ichimoku') {
    if (commitIntoCheckpoint) return null;
    const windowMid = (len: number): number => {
      let lo = Infinity;
      let hi = -Infinity;
      const start = Math.max(0, idx - len + 1);
      for (let i = start; i <= idx; i++) {
        if (candles[i].low < lo) lo = candles[i].low;
        if (candles[i].high > hi) hi = candles[i].high;
      }
      return (lo + hi) / 2;
    };
    const tenkanVal = windowMid(cp.tp);
    const kijunVal = windowMid(cp.kp);
    const spanAVal = (tenkanVal + kijunVal) / 2;
    const spanBVal = windowMid(cp.sbp);
    const nextTenkan = cp.tenkan.slice();
    const nextKijun = cp.kijun.slice();
    const nextSpanA = cp.spanA.slice();
    const nextSpanB = cp.spanB.slice();
    const nextChikou = cp.chikou.slice();
    nextTenkan.push({ time: t, value: tenkanVal });
    nextKijun.push({ time: t, value: kijunVal });
    const saLast = nextSpanA[nextSpanA.length - 1];
    const sbLast = nextSpanB[nextSpanB.length - 1];
    const chLast = nextChikou[nextChikou.length - 1];
    if (saLast) nextSpanA[nextSpanA.length - 1] = { time: saLast.time, value: spanAVal };
    if (sbLast) nextSpanB[nextSpanB.length - 1] = { time: sbLast.time, value: spanBVal };
    if (chLast) nextChikou[nextChikou.length - 1] = { time: chLast.time, value: c.close };
    const tenkanColor = color !== '#3B82F6' ? color : '#06B6D4';
    return {
      id: config.id,
      typeId: 'ichimoku',
      label: `Ichimoku (${cp.tp}, ${cp.kp}, ${cp.sbp})`,
      pane: 'overlay',
      lines: [
        { key: 'tenkan', color: tenkanColor, lineWidth: mainWidth === 2 ? 1 : mainWidth, dashed: mainDashed, lineStyle: mainStyle, isPrimary: true, data: nextTenkan },
        { key: 'kijun', color: '#EC4899', lineWidth: 1, lineStyle: 'solid', data: nextKijun },
        { key: 'spanA', color: '#10B981', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: nextSpanA },
        { key: 'spanB', color: '#EF4444', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: nextSpanB },
        { key: 'chikou', color: '#A855F7', lineWidth: 1, lineStyle: 'solid', data: nextChikou },
      ],
    };
  }

  if (cp.kind === 'pace_of_tape') {
    const start = Math.max(0, idx - cp.lookback);
    const potTail = calculatePaceOfTapeSeries(candles.slice(start, idx + 1), cp.lookback);
    if (potTail.main.length === 0) return null;
    const mPt = potTail.main[potTail.main.length - 1];
    const tPt = potTail.threshold[potTail.threshold.length - 1];
    if (commitIntoCheckpoint) {
      cp.main.push(mPt);
      cp.threshold.push(tPt);
      return null;
    }
    const nextMain = cp.main.slice();
    const nextThresh = cp.threshold.slice();
    nextMain.push(mPt);
    nextThresh.push(tPt);
    return {
      id: config.id,
      typeId: 'pace_of_tape',
      label: `Pace of Tape (${cp.lookback})`,
      pane: 'oscillator',
      lines: [
        { key: 'main', color, lineWidth: mainWidth, dashed: mainDashed, lineStyle: mainStyle, isPrimary: true, data: nextMain },
        { key: 'zero', color: 'rgba(245, 158, 11, 0.55)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: nextThresh },
      ],
    };
  }

  if (cp.kind === 'bar_delta') {
    const bd = computeBarDeltaAt(c);
    if (commitIntoCheckpoint) {
      cp.candles.push(bd.candle);
      cp.zeroLine.push(bd.zero);
      return null;
    }
    const nextCandles = cp.candles.slice();
    const nextZero = cp.zeroLine.slice();
    nextCandles.push(bd.candle);
    nextZero.push(bd.zero);
    const hasTakerSplit =
      typeof c.buyVolume === 'number' &&
      typeof c.sellVolume === 'number' &&
      c.buyVolume + c.sellVolume > 0;
    return {
      id: config.id,
      typeId: 'bar_delta',
      label: `Delta (Max/Min Wicks) · ${hasTakerSplit ? 'Real Δ' : 'OHLCV Δ'}`,
      pane: 'oscillator',
      lines: [
        { key: 'zero', color: 'rgba(120, 123, 134, 0.45)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: nextZero },
      ],
      candles: [
        { key: 'main', upColor: cp.upColor, downColor: cp.downColor, data: nextCandles },
      ],
    };
  }

  return null;
}

function buildIncrementalCheckpoint(
  typeId: IndicatorTypeId,
  candles: readonly CanonicalCandle[],
  config: IndicatorConfig,
  context: IndicatorComputeContext | undefined,
  fullResult: ComputedIndicatorSeries,
): WindowedCheckpoint | null {
  const n = candles.length;
  if (n < 4 || !areRawTimesStrictlyAscendingSec(candles)) return null;
  const cpIdx = n - 2; // Snapshot right before tail bar `n - 1`
  const source = config.source ?? 'close';
  const isHeikin = isHeikinSource(source);

  const computeSourceThrough = (
    endInclusive: number,
  ): { pts: CandleClosePoint[]; haSeries?: number[]; prevHaOpen: number; prevHaClose: number } => {
    if (!isHeikin) {
      if (!config.source || config.source === 'close') {
        return { pts: candles.slice(0, endInclusive + 1), prevHaOpen: 0, prevHaClose: 0 };
      }
      const pts: CandleClosePoint[] = new Array(endInclusive + 1);
      for (let i = 0; i <= endInclusive; i++) {
        pts[i] = { openTimeMs: candles[i].openTimeMs, close: getPriceBySource(candles[i], source) };
      }
      return { pts, prevHaOpen: 0, prevHaClose: 0 };
    }
    const pts: CandleClosePoint[] = new Array(endInclusive + 1);
    const haSeries: number[] = new Array(endInclusive + 1);
    let prevHaOpen = 0;
    let prevHaClose = 0;
    for (let i = 0; i <= endInclusive; i++) {
      const ha = extractHaValueAt(candles[i], i, source, prevHaOpen, prevHaClose);
      prevHaOpen = ha.haOpen;
      prevHaClose = ha.haClose;
      haSeries[i] = ha.val;
      pts[i] = { openTimeMs: candles[i].openTimeMs, close: ha.val };
    }
    return { pts, haSeries, prevHaOpen, prevHaClose };
  };

  if (typeId === 'sma') {
    const p = Math.max(1, Math.min(500, Math.floor(config.params?.period ?? 20)));
    if (n < Math.max(4, p + 1)) return null;
    const baseLine = fullResult.lines[0]?.data;
    if (!baseLine || baseLine.length !== n - p + 1) return null;
    const { pts, haSeries, prevHaOpen, prevHaClose } = computeSourceThrough(cpIdx);
    let rolling = 0;
    let invalidCount = 0;
    for (let i = cpIdx - p + 1; i <= cpIdx; i++) {
      if (Number.isFinite(pts[i].close)) rolling += pts[i].close;
      else invalidCount++;
    }
    if (invalidCount !== 0) return null;
    return {
      kind: 'sma',
      p,
      source,
      isHeikin,
      ...(isHeikin ? { haSeries } : {}),
      prevHaOpen,
      prevHaClose,
      rolling,
      invalidCount: 0,
      data: baseLine.slice(0, -1),
    };
  }

  if (typeId === 'ema') {
    const p = Math.max(1, Math.min(500, Math.floor(config.params?.period ?? 20)));
    if (n < Math.max(4, p + 1)) return null;
    const baseLine = fullResult.lines[0]?.data;
    if (!baseLine || baseLine.length !== n - p + 1) return null;
    const { prevHaOpen, prevHaClose } = computeSourceThrough(cpIdx);
    const dataThroughN2 = baseLine.slice(0, -1);
    return {
      kind: 'ema',
      p,
      k: 2 / (p + 1),
      source,
      isHeikin,
      prevHaOpen,
      prevHaClose,
      ema: dataThroughN2[dataThroughN2.length - 1].value,
      data: dataThroughN2,
    };
  }

  if (typeId === 'wma') {
    const p = Math.max(1, Math.min(500, Math.floor(config.params?.period ?? 20)));
    if (n < Math.max(4, p + 1)) return null;
    const baseLine = fullResult.lines[0]?.data;
    if (!baseLine || baseLine.length !== n - p + 1) return null;
    const { pts, haSeries, prevHaOpen, prevHaClose } = computeSourceThrough(cpIdx);
    let plainSum = 0;
    let weightedSum = 0;
    for (let k = 0; k < p; k++) {
      const vk = pts[cpIdx - p + 1 + k].close;
      if (!Number.isFinite(vk)) return null;
      plainSum += vk;
      weightedSum += vk * (k + 1);
    }
    return {
      kind: 'wma',
      p,
      weightSum: (p * (p + 1)) / 2,
      source,
      isHeikin,
      ...(isHeikin ? { haSeries } : {}),
      prevHaOpen,
      prevHaClose,
      plainSum,
      weightedSum,
      invalidCount: 0,
      data: baseLine.slice(0, -1),
    };
  }

  if (typeId === 'bb') {
    const p = Math.max(2, Math.min(500, Math.floor(config.params?.period ?? 20)));
    const mult = Math.max(0.1, Math.min(10, config.params?.stdDev ?? 2));
    if (n < Math.max(4, p + 1)) return null;
    const uLine = fullResult.lines[0]?.data;
    const bLine = fullResult.lines[1]?.data;
    const lLine = fullResult.lines[2]?.data;
    if (!uLine || !bLine || !lLine || bLine.length !== n - p + 1) return null;
    const { pts, haSeries, prevHaOpen, prevHaClose } = computeSourceThrough(cpIdx);
    // Align anchor exactly to the last 512-bar re-anchor block inside 0..cpIdx
    const reanchorIdx = cpIdx >= p - 1 ? ((cpIdx + 1) & ~511) - 1 : -1;
    const anchorIdx = reanchorIdx >= p - 1 ? reanchorIdx : 0;
    const anchor = Number.isFinite(pts[anchorIdx].close) ? pts[anchorIdx].close : 0;
    let sum = 0;
    let sumSq = 0;
    for (let k = cpIdx - p + 1; k <= cpIdx; k++) {
      const ck = pts[k].close;
      if (!Number.isFinite(ck)) return null;
      const xk = ck - anchor;
      sum += xk;
      sumSq += xk * xk;
    }
    return {
      kind: 'bb',
      p,
      mult,
      source,
      isHeikin,
      ...(isHeikin ? { haSeries } : {}),
      prevHaOpen,
      prevHaClose,
      anchor,
      sum,
      sumSq,
      invalidCount: 0,
      upper: uLine.slice(0, -1),
      basis: bLine.slice(0, -1),
      lower: lLine.slice(0, -1),
    };
  }

  if (typeId === 'rsi') {
    const p = Math.max(2, Math.min(200, Math.floor(config.params?.period ?? 14)));
    if (n < Math.max(4, p + 2)) return null;
    const baseLine = fullResult.lines[0]?.data;
    if (!baseLine || baseLine.length !== n - p) return null;
    const { pts, prevHaOpen, prevHaClose } = computeSourceThrough(cpIdx);
    let gainSum = 0;
    let lossSum = 0;
    for (let i = 1; i <= p; i++) {
      const d = pts[i].close - pts[i - 1].close;
      if (!Number.isFinite(d)) return null;
      if (d >= 0) gainSum += d;
      else lossSum += -d;
    }
    let avgGain = gainSum / p;
    let avgLoss = lossSum / p;
    for (let i = p + 1; i <= cpIdx; i++) {
      const d = pts[i].close - pts[i - 1].close;
      const delta = Number.isFinite(d) ? d : 0;
      avgGain = (avgGain * (p - 1) + (delta > 0 ? delta : 0)) / p;
      avgLoss = (avgLoss * (p - 1) + (delta < 0 ? -delta : 0)) / p;
    }
    return {
      kind: 'rsi',
      p,
      source,
      isHeikin,
      prevHaOpen,
      prevHaClose,
      prevCloseVal: pts[cpIdx].close,
      avgGain,
      avgLoss,
      data: baseLine.slice(0, -1),
    };
  }

  if (typeId === 'macd') {
    const fast = Math.max(1, Math.min(200, Math.floor(config.params?.fastPeriod ?? 12)));
    const slow = Math.max(fast + 1, Math.min(500, Math.floor(config.params?.slowPeriod ?? 26)));
    const signal = Math.max(1, Math.min(100, Math.floor(config.params?.signalPeriod ?? 9)));
    if (n < Math.max(4, slow + signal)) return null;
    const mLine = fullResult.lines[0]?.data;
    const sLine = fullResult.lines[1]?.data;
    const zLine = fullResult.lines[2]?.data;
    const hLine = fullResult.histograms?.[0]?.data;
    if (!mLine || !sLine || !zLine || !hLine || sLine.length === 0) return null;
    const { pts, prevHaOpen, prevHaClose } = computeSourceThrough(cpIdx);
    const fastPts = calculateEmaPoints(pts, fast);
    const slowPts = calculateEmaPoints(pts, slow);
    const sThroughN2 = sLine.slice(0, -1);
    const hThroughN2 = hLine.slice(0, -1);
    return {
      kind: 'macd',
      fast,
      slow,
      signal,
      kf: 2 / (fast + 1),
      ks: 2 / (slow + 1),
      ksig: 2 / (signal + 1),
      source,
      isHeikin,
      prevHaOpen,
      prevHaClose,
      fastEma: fastPts[fastPts.length - 1].value,
      slowEma: slowPts[slowPts.length - 1].value,
      sigEma: sThroughN2[sThroughN2.length - 1].value,
      prevHistVal: hThroughN2[hThroughN2.length - 1].value,
      macd: mLine.slice(0, -1),
      signalLine: sThroughN2,
      zero: zLine.slice(0, -1),
      histogram: hThroughN2,
    };
  }

  if (typeId === 'atr') {
    const p = Math.max(1, Math.min(200, Math.floor(config.params?.period ?? 14)));
    if (n < Math.max(4, p + 1)) return null;
    const baseLine = fullResult.lines[0]?.data;
    if (!baseLine || baseLine.length !== n - p + 1) return null;
    const throughN2 = baseLine.slice(0, -1);
    return {
      kind: 'atr',
      p,
      atr: throughN2[throughN2.length - 1].value,
      prevClose: candles[cpIdx].close,
      data: throughN2,
    };
  }

  if (typeId === 'supertrend') {
    const p = Math.max(1, Math.min(100, Math.floor(config.params?.period ?? 10)));
    const mult = Math.max(0.1, Math.min(10, config.params?.multiplier ?? 3));
    if (n < Math.max(4, p + 1)) return null;
    const stL = fullResult.lines[0]?.data;
    const uL = fullResult.lines[1]?.data;
    const lL = fullResult.lines[2]?.data;
    if (!stL || !uL || !lL || stL.length !== n - p + 1) return null;
    const atrCp = calculateAtrPoints(candles.slice(0, cpIdx + 1), p);
    const stThroughN2 = stL.slice(0, -1);
    const uThroughN2 = uL.slice(0, -1);
    const lThroughN2 = lL.slice(0, -1);
    const lastStVal = stThroughN2[stThroughN2.length - 1].value;
    const lastUVal = uThroughN2[uThroughN2.length - 1].value;
    const lastLVal = lThroughN2[lThroughN2.length - 1].value;
    const trend: 1 | -1 = lastStVal === lastLVal && lastLVal !== lastUVal ? 1 : -1;
    return {
      kind: 'supertrend',
      p,
      mult,
      atr: atrCp[atrCp.length - 1].value,
      prevClose: candles[cpIdx].close,
      finalUpper: lastUVal,
      finalLower: lastLVal,
      trend,
      supertrend: stThroughN2,
      upperBand: uThroughN2,
      lowerBand: lThroughN2,
    };
  }

  if (typeId === 'vwap') {
    const vSource = config.source ?? 'hlc3';
    const vIsHeikin = isHeikinSource(vSource);
    const period = config.period ?? 'Session';
    const dayMode = resolveSessionDayMode(
      config.resetTimezone,
      context?.provider ?? candles[0]?.provider,
      context?.symbol ?? candles[0]?.symbol,
      context?.instrumentId ?? candles[0]?.instrumentId,
    );
    const mainLine = fullResult.lines[0]?.data;
    if (!mainLine || mainLine.length !== n) return null;

    let currentKey = '';
    let cumVol = 0;
    let vwapMean = 0;
    let weightedM2 = 0;
    let prevHaOpen = 0;
    let prevHaClose = 0;
    for (let i = 0; i <= cpIdx; i++) {
      const c = candles[i];
      let price: number;
      if (vIsHeikin) {
        const ha = extractHaValueAt(c, i, vSource, prevHaOpen, prevHaClose);
        price = ha.val;
        prevHaOpen = ha.haOpen;
        prevHaClose = ha.haClose;
      } else {
        price = getPriceBySource(c, vSource);
      }
      if (!Number.isFinite(price)) return null;
      const key = formatPeriodKeyForMode(c.openTimeMs, period, dayMode);
      if (key !== currentKey) {
        currentKey = key;
        cumVol = 0;
        vwapMean = 0;
        weightedM2 = 0;
      }
      const vol = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 0;
      if (vol > 0) {
        const nextCumVol = cumVol + vol;
        const delta = price - vwapMean;
        vwapMean += (vol / nextCumVol) * delta;
        weightedM2 += vol * delta * (price - vwapMean);
        cumVol = nextCumVol;
      }
    }

    const lineByKey = new Map(fullResult.lines.map((l) => [l.key, l.data]));
    return {
      kind: 'vwap',
      source: vSource,
      isHeikin: vIsHeikin,
      period,
      dayMode,
      bands: config.bands,
      currentKey,
      cumVol,
      vwapMean,
      weightedM2,
      prevHaOpen,
      prevHaClose,
      vwap: mainLine.slice(0, -1),
      upper1: (lineByKey.get('upper1') ?? []).slice(0, -1),
      lower1: (lineByKey.get('lower1') ?? []).slice(0, -1),
      upper2: (lineByKey.get('upper2') ?? []).slice(0, -1),
      lower2: (lineByKey.get('lower2') ?? []).slice(0, -1),
      upper3: (lineByKey.get('upper3') ?? []).slice(0, -1),
      lower3: (lineByKey.get('lower3') ?? []).slice(0, -1),
    };
  }

  if (typeId === 'adx') {
    const p = Math.max(1, Math.min(100, Math.floor(config.params?.period ?? 14)));
    if (n < Math.max(4, 2 * p + 1)) return null;
    const adxL = fullResult.lines[0]?.data;
    const pL = fullResult.lines[1]?.data;
    const mL = fullResult.lines[2]?.data;
    if (!adxL || !pL || !mL || adxL.length === 0) return null;
    let smoothedTr = 0;
    let smoothedPlusDm = 0;
    let smoothedMinusDm = 0;
    for (let i = 1; i <= p; i++) {
      const c = candles[i];
      const prev = candles[i - 1];
      const upMove = c.high - prev.high;
      const downMove = prev.low - c.low;
      smoothedPlusDm += upMove > downMove && upMove > 0 && Number.isFinite(upMove) ? upMove : 0;
      smoothedMinusDm += downMove > upMove && downMove > 0 && Number.isFinite(downMove) ? downMove : 0;
      const rawTr = Math.max(c.high - c.low, Math.abs(c.high - prev.close), Math.abs(c.low - prev.close));
      smoothedTr += Number.isFinite(rawTr) && rawTr > 0 ? rawTr : 0;
    }
    for (let i = p + 1; i <= cpIdx; i++) {
      const c = candles[i];
      const prev = candles[i - 1];
      const upMove = c.high - prev.high;
      const downMove = prev.low - c.low;
      const pDm = upMove > downMove && upMove > 0 && Number.isFinite(upMove) ? upMove : 0;
      const mDm = downMove > upMove && downMove > 0 && Number.isFinite(downMove) ? downMove : 0;
      const rawTr = Math.max(c.high - c.low, Math.abs(c.high - prev.close), Math.abs(c.low - prev.close));
      const trVal = Number.isFinite(rawTr) && rawTr > 0 ? rawTr : 0;
      smoothedTr = smoothedTr - smoothedTr / p + trVal;
      smoothedPlusDm = smoothedPlusDm - smoothedPlusDm / p + pDm;
      smoothedMinusDm = smoothedMinusDm - smoothedMinusDm / p + mDm;
    }
    const adxThroughN2 = adxL.slice(0, -1);
    return {
      kind: 'adx',
      p,
      smoothedTr,
      smoothedPlusDm,
      smoothedMinusDm,
      adx: adxThroughN2[adxThroughN2.length - 1].value,
      prevHigh: candles[cpIdx].high,
      prevLow: candles[cpIdx].low,
      prevClose: candles[cpIdx].close,
      adxLine: adxThroughN2,
      plusDi: pL.slice(0, -1),
      minusDi: mL.slice(0, -1),
    };
  }

  if (typeId === 'obv') {
    const baseLine = fullResult.lines[0]?.data;
    if (!baseLine || baseLine.length !== n) return null;
    const throughN2 = baseLine.slice(0, -1);
    return {
      kind: 'obv',
      obv: throughN2[throughN2.length - 1].value,
      prevClose: candles[cpIdx].close,
      data: throughN2,
    };
  }

  if (typeId === 'pivot') {
    const sessionMode = resolveSessionDayMode(
      config.resetTimezone,
      context?.provider ?? candles[0]?.provider,
      context?.symbol ?? candles[0]?.symbol,
      context?.instrumentId ?? candles[0]?.instrumentId,
    );
    const pL = fullResult.lines[0]?.data;
    const r1L = fullResult.lines[1]?.data;
    const s1L = fullResult.lines[2]?.data;
    const r2L = fullResult.lines[3]?.data;
    const s2L = fullResult.lines[4]?.data;
    if (!pL || !r1L || !s1L || !r2L || !s2L || pL.length !== n) return null;
    const lastDayKey = formatSessionDayKeyForMode(candles[cpIdx].openTimeMs, sessionMode);
    const firstDayKey = formatSessionDayKeyForMode(candles[0].openTimeMs, sessionMode);
    if (lastDayKey === firstDayKey) return null; // Single-day dataset still depends on current day high/low
    if (formatSessionDayKeyForMode(candles[n - 1].openTimeMs, sessionMode) !== lastDayKey) return null;
    const idxLast = n - 1;
    return {
      kind: 'pivot',
      sessionMode,
      lastDayKey,
      todayLevels: {
        p: pL[idxLast].value,
        r1: r1L[idxLast].value,
        s1: s1L[idxLast].value,
        r2: r2L[idxLast].value,
        s2: s2L[idxLast].value,
      },
      pivot: pL.slice(0, -1),
      r1: r1L.slice(0, -1),
      s1: s1L.slice(0, -1),
      r2: r2L.slice(0, -1),
      s2: s2L.slice(0, -1),
    };
  }

  if (typeId === 'hma') {
    const p = Math.max(2, Math.min(500, Math.floor(config.params?.period ?? 20)));
    const sqrtP = Math.max(1, Math.round(Math.sqrt(p)));
    const suffixLen = p + sqrtP;
    if (n < Math.max(4, suffixLen + 1)) return null;
    const baseLine = fullResult.lines[0]?.data;
    if (!baseLine || baseLine.length < 2) return null;
    const { haSeries, prevHaOpen, prevHaClose } = computeSourceThrough(cpIdx);
    return {
      kind: 'hma',
      p,
      suffixLen,
      source,
      isHeikin,
      ...(isHeikin ? { haSeries } : {}),
      prevHaOpen,
      prevHaClose,
      data: baseLine.slice(0, -1),
    };
  }

  if (typeId === 'stoch') {
    const kp = Math.max(1, Math.min(200, Math.floor(config.params?.kPeriod ?? 14)));
    const dp = Math.max(1, Math.min(50, Math.floor(config.params?.dPeriod ?? 3)));
    const sk = Math.max(1, Math.min(50, Math.floor(config.params?.smoothK ?? 3)));
    const suffixLen = kp + dp + sk;
    if (n < Math.max(4, suffixLen + 1)) return null;
    const kL = fullResult.lines[0]?.data;
    const dL = fullResult.lines[1]?.data;
    if (!kL || !dL || dL.length < 2) return null;
    return {
      kind: 'stoch',
      kp,
      dp,
      sk,
      suffixLen,
      k: kL.slice(0, -1),
      d: dL.slice(0, -1),
    };
  }

  if (typeId === 'ichimoku') {
    const tp = Math.max(1, Math.floor(config.params?.tenkanPeriod ?? config.params?.conversionPeriod ?? 9));
    const kp = Math.max(1, Math.floor(config.params?.kijunPeriod ?? config.params?.basePeriod ?? 26));
    const sbp = Math.max(1, Math.floor(config.params?.senkouBPeriod ?? config.params?.spanBPeriod ?? 52));
    if (n < Math.max(4, Math.max(tp, kp, sbp) + 2)) return null;
    const tenkan = fullResult.lines[0]?.data;
    const kijun = fullResult.lines[1]?.data;
    const spanA = fullResult.lines[2]?.data;
    const spanB = fullResult.lines[3]?.data;
    const chikou = fullResult.lines[4]?.data;
    if (!tenkan || !kijun || !spanA || !spanB || !chikou || chikou.length === 0) return null;
    return {
      kind: 'ichimoku',
      tp,
      kp,
      sbp,
      tenkan: tenkan.slice(0, -1),
      kijun: kijun.slice(0, -1),
      spanA,
      spanB,
      chikou,
    };
  }

  if (typeId === 'pace_of_tape') {
    const lookback = Math.max(5, Math.min(100, Math.round(config.params?.lookback ?? config.params?.period ?? 20)));
    const mL = fullResult.lines[0]?.data;
    const tL = fullResult.lines[1]?.data;
    if (!mL || !tL || mL.length !== n) return null;
    return {
      kind: 'pace_of_tape',
      lookback,
      main: mL.slice(0, -1),
      threshold: tL.slice(0, -1),
    };
  }

  if (typeId === 'bar_delta') {
    const cArr = fullResult.candles?.[0]?.data;
    const zL = fullResult.lines[0]?.data;
    if (!cArr || !zL || cArr.length !== n) return null;
    return {
      kind: 'bar_delta',
      upColor: config.upColor || '#089981',
      downColor: config.downColor || '#F23645',
      zeroLine: zL.slice(0, -1),
      candles: cArr.slice(0, -1),
    };
  }

  return null;
}

export function computeIndicatorSeries(
  candles: readonly CanonicalCandle[],
  config: IndicatorConfig,
  context?: IndicatorComputeContext,
): ComputedIndicatorSeries | null {
  if (!config.enabled || candles.length === 0) {
    return null;
  }
  if (context?.timeframe && !isIndicatorVisibleForTimeframe(config, context.timeframe)) {
    return null;
  }

  const mtfTf = config.mtfTimeframe;
  const isMtfActive = Boolean(mtfTf && mtfTf !== 'chart' && mtfTf in MTF_TIMEFRAME_DURATION_MS);
  const typeId = resolveIndicatorTypeId(config);
  if (typeId === 'bar_statistics') {
    return null;
  }

  const n = candles.length;
  const cacheContextProvider = context?.provider ?? candles[0]?.provider ?? '';
  const cacheContextSymbol = context?.symbol ?? candles[0]?.symbol ?? '';
  const cacheContextInstId = context?.instrumentId ?? candles[0]?.instrumentId ?? '';
  const cacheContextTf = context?.timeframe ?? candles[0]?.timeframe ?? '';
  const cacheKey = isMtfActive
    ? ''
    : JSON.stringify([
        config.id,
        typeId,
        config.name ?? '',
        config.source ?? '',
        config.period ?? '',
        config.resetTimezone ?? '',
        config.plotType ?? '',
        config.color ?? '',
        config.lineWidth ?? '',
        config.lineStyle ?? '',
        config.upColor ?? '',
        config.downColor ?? '',
        config.showName ?? '',
        config.showLastValue ?? '',
        config.params ?? null,
        config.bands
          ? [
              config.bands.band1Enabled,
              config.bands.band1Mult,
              config.bands.band1Color,
              config.bands.band1Width,
              config.bands.band1Style,
              config.bands.band2Enabled,
              config.bands.band2Mult,
              config.bands.band2Color,
              config.bands.band2Width,
              config.bands.band2Style,
              config.bands.band3Enabled,
              config.bands.band3Mult,
              config.bands.band3Color,
              config.bands.band3Width,
              config.bands.band3Style,
            ]
          : null,
        cacheContextProvider,
        cacheContextTf,
        cacheContextInstId || cacheContextSymbol,
      ]);

  if (!isMtfActive && n >= 4) {
    const cached = indicatorIncrementalCache.get(cacheKey);
    if (
      cached &&
      (context?.datasetGen === undefined || cached.datasetGen === context.datasetGen)
    ) {
      const prefixMatches = cached.sampleIndices.every((idx, sIdx) =>
        matchesCandleSnap(candles[idx], cached.sampleSnaps[sIdx]),
      );
      if (prefixMatches) {
        if (n === cached.sourceLen) {
          if (matchesCandleSnap(candles[n - 1], cached.tailSnap)) {
            return cloneResultWithArrays(cached.lastResult);
          }
          const updatedTail = advanceCheckpointAndBuildResult(cached.cp, candles, n - 1, config, false);
          if (updatedTail) {
            cached.tailSnap = captureCandleSnap(candles[n - 1]);
            cached.lastResult = updatedTail;
            // LRU touch
            indicatorIncrementalCache.delete(cacheKey);
            indicatorIncrementalCache.set(cacheKey, cached);
            return updatedTail;
          }
        } else if (
          n === cached.sourceLen + 1 &&
          cached.cp.kind !== 'ichimoku' &&
          matchesCandleSnap(candles[n - 2], cached.tailSnap) &&
          toUtcSec(candles[n - 1].openTimeMs) > toUtcSec(candles[n - 2].openTimeMs)
        ) {
          // Bar rollover: commit formerly live bar `n - 2` into checkpoint in O(1), then evaluate `n - 1`
          advanceCheckpointAndBuildResult(cached.cp, candles, n - 2, config, true);
          const updatedRollover = advanceCheckpointAndBuildResult(cached.cp, candles, n - 1, config, false);
          if (updatedRollover) {
            const nextIndices = getPrefixSampleIndices(n - 2);
            cached.sourceLen = n;
            cached.sampleIndices = nextIndices;
            cached.sampleSnaps = nextIndices.map((idx) => captureCandleSnap(candles[idx]));
            cached.tailSnap = captureCandleSnap(candles[n - 1]);
            cached.lastResult = updatedRollover;
            indicatorIncrementalCache.delete(cacheKey);
            indicatorIncrementalCache.set(cacheKey, cached);
            return updatedRollover;
          }
        }
      }
    }
  }

  const fullResult = computeIndicatorSeriesUncached(candles, config, context, typeId);
  if (!fullResult) return null;

  if (!isMtfActive && n >= 4) {
    const cp = buildIncrementalCheckpoint(typeId, candles, config, context, fullResult);
    if (cp) {
      if (indicatorIncrementalCache.size >= MAX_INCREMENTAL_CACHE_ENTRIES) {
        const oldestKey = indicatorIncrementalCache.keys().next().value;
        if (oldestKey !== undefined) indicatorIncrementalCache.delete(oldestKey);
      }
      const sampleIndices = getPrefixSampleIndices(n - 2);
      indicatorIncrementalCache.set(cacheKey, {
        sourceLen: n,
        datasetGen: context?.datasetGen,
        sampleIndices,
        sampleSnaps: sampleIndices.map((idx) => captureCandleSnap(candles[idx])),
        tailSnap: captureCandleSnap(candles[n - 1]),
        lastResult: fullResult,
        cp,
      });
    }
  }

  return fullResult;
}

function computeIndicatorSeriesUncached(
  candles: readonly CanonicalCandle[],
  config: IndicatorConfig,
  context: IndicatorComputeContext | undefined,
  typeId: IndicatorTypeId,
): ComputedIndicatorSeries | null {
  // Multi-Timeframe (MTF) higher-timeframe resampling & causal step-projection
  const mtfTf = config.mtfTimeframe;
  if (mtfTf && mtfTf !== 'chart' && mtfTf in MTF_TIMEFRAME_DURATION_MS) {
    const targetMs = MTF_TIMEFRAME_DURATION_MS[mtfTf];
    const baseMs = inferBaseTimeframeMs(candles, context?.timeframe ?? candles[0]?.timeframe);
    if (targetMs > baseMs) {
      const htfCandles = resampleCandlesToMtf(candles, mtfTf);
      if (htfCandles.length >= 2) {
        const htfComputed = computeIndicatorSeries(
          htfCandles,
          { ...config, mtfTimeframe: 'chart', visibility: undefined },
          { ...context, timeframe: mtfTf, datasetGen: undefined },
        );
        if (!htfComputed) return null;
        return {
          ...htfComputed,
          label: `${htfComputed.label} [${mtfTf}]`,
          lines: htfComputed.lines.map((line) => ({
            ...line,
            data: sanitizeLinePoints(projectPointsToBaseTimes(line.data, candles)),
          })),
          histograms: htfComputed.histograms?.map((hist) => ({
            ...hist,
            data: projectPointsToBaseTimes(hist.data, candles),
          })),
          candles: htfComputed.candles?.map((cs) => ({
            ...cs,
            data: projectPointsToBaseTimes(cs.data, candles),
          })),
        };
      }
    }
  }
  const color = config.color || '#2962FF';
  const mainWidth = clampLineWidth(config.lineWidth, 2);
  const mainStyle = normalizeLineStyle(config.lineStyle, 'solid');
  const mainDashed = mainStyle === 'dashed' || mainStyle === 'dotted';

  if (typeId === 'sma') {
    const period = config.params?.period ?? 20;
    const src = extractSourceCandles(candles, config.source);
    return {
      id: config.id,
      typeId,
      label: `SMA (${period})`,
      pane: 'overlay',
      lines: [
        {
          key: 'main',
          color,
          lineWidth: mainWidth,
          dashed: mainDashed,
          lineStyle: mainStyle,
          isPrimary: true,
          data: sanitizeLinePoints(calculateSmaPoints(src, period)),
        },
      ],
    };
  }
  if (typeId === 'ema') {
    const period = config.params?.period ?? 20;
    const src = extractSourceCandles(candles, config.source);
    return {
      id: config.id,
      typeId,
      label: `EMA (${period})`,
      pane: 'overlay',
      lines: [
        {
          key: 'main',
          color,
          lineWidth: mainWidth,
          dashed: mainDashed,
          lineStyle: mainStyle,
          isPrimary: true,
          data: sanitizeLinePoints(calculateEmaPoints(src, period)),
        },
      ],
    };
  }
  if (typeId === 'bb') {
    const period = config.params?.period ?? 20;
    const stdDev = config.params?.stdDev ?? 2;
    const src = extractSourceCandles(candles, config.source);
    const bands = calculateBollingerBands(src, period, stdDev);
    const bandWidth = clampLineWidth(config.lineWidth, 1);
    return {
      id: config.id,
      typeId,
      label: `BB (${period}, ${stdDev})`,
      pane: 'overlay',
      lines: [
        { key: 'upper', color, lineWidth: bandWidth, lineStyle: mainStyle, dashed: mainDashed, data: sanitizeLinePoints(bands.upper) },
        { key: 'basis', color, lineWidth: bandWidth, dashed: true, lineStyle: 'dashed', isPrimary: true, data: sanitizeLinePoints(bands.basis) },
        { key: 'lower', color, lineWidth: bandWidth, lineStyle: mainStyle, dashed: mainDashed, data: sanitizeLinePoints(bands.lower) },
      ],
    };
  }
  if (typeId === 'vwap') {
    const series = calculateVwapSeries(candles, config, context);
    const lines: ComputedIndicatorSeries['lines'] = [
      {
        key: 'main',
        color,
        lineWidth: mainWidth,
        dashed: mainDashed,
        lineStyle: mainStyle,
        isPrimary: true,
        data: sanitizeLinePoints(series.vwap),
      },
    ];
    if (config.bands?.band1Enabled && series.upper1 && series.lower1) {
      const b1Style = normalizeLineStyle(config.bands.band1Style, 'dashed');
      const b1W = clampLineWidth(config.bands.band1Width, 1);
      lines.push(
        { key: 'upper1', color: config.bands.band1Color || color, lineWidth: b1W, dashed: b1Style !== 'solid', lineStyle: b1Style, data: sanitizeLinePoints(series.upper1) },
        { key: 'lower1', color: config.bands.band1Color || color, lineWidth: b1W, dashed: b1Style !== 'solid', lineStyle: b1Style, data: sanitizeLinePoints(series.lower1) },
      );
    }
    if (config.bands?.band2Enabled && series.upper2 && series.lower2) {
      const b2Style = normalizeLineStyle(config.bands.band2Style, 'dashed');
      const b2W = clampLineWidth(config.bands.band2Width, 1);
      lines.push(
        { key: 'upper2', color: config.bands.band2Color || '#8B5CF6', lineWidth: b2W, dashed: b2Style !== 'solid', lineStyle: b2Style, data: sanitizeLinePoints(series.upper2) },
        { key: 'lower2', color: config.bands.band2Color || '#8B5CF6', lineWidth: b2W, dashed: b2Style !== 'solid', lineStyle: b2Style, data: sanitizeLinePoints(series.lower2) },
      );
    }
    if (config.bands?.band3Enabled && series.upper3 && series.lower3) {
      const b3Style = normalizeLineStyle(config.bands.band3Style, 'dashed');
      const b3W = clampLineWidth(config.bands.band3Width, 1);
      lines.push(
        { key: 'upper3', color: config.bands.band3Color || '#F59E0B', lineWidth: b3W, dashed: b3Style !== 'solid', lineStyle: b3Style, data: sanitizeLinePoints(series.upper3) },
        { key: 'lower3', color: config.bands.band3Color || '#F59E0B', lineWidth: b3W, dashed: b3Style !== 'solid', lineStyle: b3Style, data: sanitizeLinePoints(series.lower3) },
      );
    }
    return {
      id: config.id,
      typeId,
      label: config.name || `VWAP (${(config.source || 'hlc3').toUpperCase()}, ${config.period || 'Session'})`,
      pane: 'overlay',
      lines,
    };
  }
  if (typeId === 'rsi') {
    const period = config.params?.period ?? 14;
    const src = extractSourceCandles(candles, config.source);
    return {
      id: config.id,
      typeId,
      label: `RSI (${period})`,
      pane: 'oscillator',
      lines: [
        {
          key: 'main',
          color,
          lineWidth: mainWidth,
          dashed: mainDashed,
          lineStyle: mainStyle,
          isPrimary: true,
          data: sanitizeLinePoints(calculateRsiPoints(src, period)),
        },
      ],
    };
  }
  if (typeId === 'wma') {
    const period = config.params?.period ?? 20;
    const src = extractSourceCandles(candles, config.source);
    return {
      id: config.id,
      typeId,
      label: `WMA (${period})`,
      pane: 'overlay',
      lines: [
        {
          key: 'main',
          color,
          lineWidth: mainWidth,
          dashed: mainDashed,
          lineStyle: mainStyle,
          isPrimary: true,
          data: sanitizeLinePoints(calculateWmaPoints(src, period)),
        },
      ],
    };
  }
  if (typeId === 'hma') {
    const period = config.params?.period ?? 20;
    const src = extractSourceCandles(candles, config.source);
    return {
      id: config.id,
      typeId,
      label: `HMA (${period})`,
      pane: 'overlay',
      lines: [
        {
          key: 'main',
          color,
          lineWidth: mainWidth,
          dashed: mainDashed,
          lineStyle: mainStyle,
          isPrimary: true,
          data: sanitizeLinePoints(calculateHmaPoints(src, period)),
        },
      ],
    };
  }
  if (typeId === 'macd') {
    const fast = config.params?.fastPeriod ?? 12;
    const slow = config.params?.slowPeriod ?? 26;
    const signal = config.params?.signalPeriod ?? 9;
    const src = extractSourceCandles(candles, config.source);
    const res = calculateMacdSeries(src, fast, slow, signal);
    const macdSan = sanitizeLinePoints(res.macd);
    const sigSan = sanitizeLinePoints(res.signal);
    const zeroLine: LinePoint[] = macdSan.map((pt) => ({ time: pt.time, value: 0 }));
    const histColored: HistogramPoint[] = sanitizeHistogramPoints(
      res.histogram.map((pt, idx) => {
        const prev = idx > 0 ? res.histogram[idx - 1].value : 0;
        const barColor =
          pt.value >= 0
            ? pt.value >= prev
              ? 'rgba(8, 153, 129, 0.78)'
              : 'rgba(8, 153, 129, 0.42)'
            : pt.value <= prev
              ? 'rgba(242, 54, 69, 0.78)'
              : 'rgba(242, 54, 69, 0.42)';
        return { time: pt.time, value: pt.value, color: barColor };
      }),
    );
    return {
      id: config.id,
      typeId,
      label: `MACD (${fast}, ${slow}, ${signal})`,
      pane: 'oscillator',
      lines: [
        { key: 'main', color, lineWidth: mainWidth, dashed: mainDashed, lineStyle: mainStyle, isPrimary: true, data: macdSan },
        { key: 'signal', color: '#F59E0B', lineWidth: 1, lineStyle: 'solid', data: sigSan },
        { key: 'zero', color: 'rgba(120, 123, 134, 0.4)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: zeroLine },
      ],
      histograms:
        histColored.length > 0
          ? [{ key: 'histogram', color: '#089981', data: histColored }]
          : undefined,
    };
  }
  if (typeId === 'atr') {
    const period = config.params?.period ?? 14;
    return {
      id: config.id,
      typeId,
      label: `ATR (${period})`,
      pane: 'oscillator',
      lines: [
        {
          key: 'main',
          color,
          lineWidth: mainWidth,
          dashed: mainDashed,
          lineStyle: mainStyle,
          isPrimary: true,
          data: sanitizeLinePoints(calculateAtrPoints(candles, period)),
        },
      ],
    };
  }
  if (typeId === 'supertrend') {
    const period = config.params?.period ?? 10;
    const mult = config.params?.multiplier ?? 3;
    const res = calculateSupertrendSeries(candles, period, mult);
    return {
      id: config.id,
      typeId,
      label: `Supertrend (${period}, ${mult})`,
      pane: 'overlay',
      lines: [
        { key: 'main', color, lineWidth: mainWidth, dashed: mainDashed, lineStyle: mainStyle, isPrimary: true, data: sanitizeLinePoints(res.supertrend) },
        { key: 'upper', color: '#EF4444', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: sanitizeLinePoints(res.upperBand) },
        { key: 'lower', color: '#10B981', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: sanitizeLinePoints(res.lowerBand) },
      ],
    };
  }
  if (typeId === 'stoch') {
    const kp = config.params?.kPeriod ?? 14;
    const dp = config.params?.dPeriod ?? 3;
    const sk = config.params?.smoothK ?? 3;
    const res = calculateStochasticSeries(candles, kp, dp, sk);
    return {
      id: config.id,
      typeId,
      label: `Stoch (${kp}, ${dp}, ${sk})`,
      pane: 'oscillator',
      lines: [
        { key: 'main', color, lineWidth: mainWidth, dashed: mainDashed, lineStyle: mainStyle, isPrimary: true, data: sanitizeLinePoints(res.k) },
        { key: 'signal', color: '#EC4899', lineWidth: 1, lineStyle: 'solid', data: sanitizeLinePoints(res.d) },
      ],
    };
  }
  if (typeId === 'adx') {
    const period = config.params?.period ?? 14;
    const res = calculateAdxSeries(candles, period);
    return {
      id: config.id,
      typeId,
      label: `ADX (${period})`,
      pane: 'oscillator',
      lines: [
        { key: 'main', color, lineWidth: mainWidth, dashed: mainDashed, lineStyle: mainStyle, isPrimary: true, data: sanitizeLinePoints(res.adx) },
        { key: 'plusDi', color: '#10B981', lineWidth: 1, lineStyle: 'solid', data: sanitizeLinePoints(res.plusDi) },
        { key: 'minusDi', color: '#EF4444', lineWidth: 1, lineStyle: 'solid', data: sanitizeLinePoints(res.minusDi) },
      ],
    };
  }
  if (typeId === 'ichimoku') {
    const tenkan = config.params?.tenkanPeriod ?? config.params?.conversionPeriod ?? 9;
    const kijun = config.params?.kijunPeriod ?? config.params?.basePeriod ?? 26;
    const senkouB = config.params?.senkouBPeriod ?? config.params?.spanBPeriod ?? 52;
    const displacement = config.params?.displacement;
    const res = calculateIchimokuSeries(candles, tenkan, kijun, senkouB, displacement);
    const tenkanColor = color !== '#3B82F6' ? color : '#06B6D4';
    return {
      id: config.id,
      typeId,
      label: `Ichimoku (${tenkan}, ${kijun}, ${senkouB})`,
      pane: 'overlay',
      lines: [
        { key: 'tenkan', color: tenkanColor, lineWidth: mainWidth === 2 ? 1 : mainWidth, dashed: mainDashed, lineStyle: mainStyle, isPrimary: true, data: sanitizeLinePoints(res.tenkan) },
        { key: 'kijun', color: '#EC4899', lineWidth: 1, lineStyle: 'solid', data: sanitizeLinePoints(res.kijun) },
        { key: 'spanA', color: '#10B981', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: sanitizeLinePoints(res.spanA) },
        { key: 'spanB', color: '#EF4444', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: sanitizeLinePoints(res.spanB) },
        { key: 'chikou', color: '#A855F7', lineWidth: 1, lineStyle: 'solid', data: sanitizeLinePoints(res.chikou) },
      ],
    };
  }
  if (typeId === 'obv') {
    return {
      id: config.id,
      typeId,
      label: 'OBV',
      pane: 'oscillator',
      lines: [
        {
          key: 'main',
          color,
          lineWidth: mainWidth,
          dashed: mainDashed,
          lineStyle: mainStyle,
          isPrimary: true,
          data: sanitizeLinePoints(calculateObvPoints(candles)),
        },
      ],
    };
  }
  if (typeId === 'pivot') {
    const res = calculatePivotPoints(candles, {
      resetTimezone: config.resetTimezone,
      provider: context?.provider,
      symbol: context?.symbol,
      instrumentId: context?.instrumentId,
    });
    return {
      id: config.id,
      typeId,
      label: 'Floor Pivots (P, R1/S1, R2/S2)',
      pane: 'overlay',
      lines: [
        { key: 'pivot', color: color || '#EAB308', lineWidth: mainWidth === 2 ? 1 : mainWidth, dashed: mainDashed, lineStyle: mainStyle, isPrimary: true, data: sanitizeLinePoints(res.pivot) },
        { key: 'r1', color: '#EF4444', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: sanitizeLinePoints(res.r1) },
        { key: 's1', color: '#10B981', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: sanitizeLinePoints(res.s1) },
        { key: 'r2', color: '#DC2626', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: sanitizeLinePoints(res.r2) },
        { key: 's2', color: '#059669', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: sanitizeLinePoints(res.s2) },
      ],
    };
  }
  if (typeId === 'cvd') {
    const resetOnSession = (config.params?.resetSession ?? 1) === 1;
    const sessionTimezone = config.resetTimezone;
    const detectDivergence = (config.params?.detectDivergence ?? 0) === 1;
    const detectHidden = (config.params?.detectHidden ?? 1) === 1;
    const lookback = config.params?.lookback ?? 5;
    const isCandles = config.plotType === 'candles';
    const upColor = config.upColor || '#089981';
    const downColor = config.downColor || '#F23645';
    const res = computeCVD(candles, undefined, {
      resetOnSession,
      sessionTimezone,
      provider: context?.provider,
      symbol: context?.symbol,
      instrumentId: context?.instrumentId,
      detectDivergence,
      detectHidden,
      lookback,
      color,
    });
    const provenanceLabel =
      res.deltaProvenance === 'ESTIMATED_OHLCV'
        ? 'Estimated OHLCV Δ'
        : res.deltaProvenance === 'MIXED'
          ? 'Mixed OHLCV / Footprint Δ'
          : res.deltaProvenance === 'FOOTPRINT'
            ? 'Footprint Δ'
            : 'Unavailable Δ';
    const baseZero = {
      key: 'zero',
      color: 'rgba(120, 123, 134, 0.4)',
      lineWidth: 1 as const,
      dashed: true,
      lineStyle: 'dashed' as const,
      data: sanitizeLinePoints(res.zeroLine),
    };
    return {
      id: config.id,
      typeId,
      label: `CVD${isCandles ? ' Candles' : ''} ${resetOnSession ? '(Session)' : '(Cumulative)'} · ${provenanceLabel}`,
      pane: 'oscillator',
      lines: isCandles
        ? [baseZero]
        : [
            {
              key: 'main',
              color,
              lineWidth: mainWidth,
              dashed: mainDashed,
              lineStyle: mainStyle,
              isPrimary: true,
              data: sanitizeLinePoints(res.cvdLine),
            },
            baseZero,
          ],
      candles: isCandles
        ? [
            {
              key: 'main',
              upColor,
              downColor,
              data: res.cvdCandles,
            },
          ]
        : undefined,
      divergences: res.divergences,
    };
  }
  if (typeId === 'bar_delta') {
    const upColor = config.upColor || '#089981';
    const downColor = config.downColor || '#F23645';
    const res = computeBarDeltaSeries(candles);
    const provenanceLabel =
      res.deltaProvenance === 'FOOTPRINT'
        ? 'Real Δ'
        : res.deltaProvenance === 'MIXED'
          ? 'Mixed Δ'
          : 'OHLCV Δ';
    return {
      id: config.id,
      typeId,
      label: `Delta (Max/Min Wicks) · ${provenanceLabel}`,
      pane: 'oscillator',
      lines: [
        {
          key: 'zero',
          color: 'rgba(120, 123, 134, 0.45)',
          lineWidth: 1,
          dashed: true,
          lineStyle: 'dashed',
          data: sanitizeLinePoints(res.zeroLine),
        },
      ],
      candles: [
        {
          key: 'main',
          upColor,
          downColor,
          data: res.candles,
        },
      ],
    };
  }
  if (typeId === 'pace_of_tape') {
    const lookback = config.params?.lookback ?? config.params?.period ?? 20;
    const res = calculatePaceOfTapeSeries(candles, lookback);
    return {
      id: config.id,
      typeId,
      label: `Pace of Tape (${lookback})`,
      pane: 'oscillator',
      lines: [
        { key: 'main', color, lineWidth: mainWidth, dashed: mainDashed, lineStyle: mainStyle, isPrimary: true, data: sanitizeLinePoints(res.main) },
        { key: 'zero', color: 'rgba(245, 158, 11, 0.55)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: sanitizeLinePoints(res.threshold) },
      ],
    };
  }
  if (typeId === 'bar_statistics') {
    // Rendered natively by BarStatsMatrixOverlay aligned below the chart plot.
    return null;
  }
  return null;
}
