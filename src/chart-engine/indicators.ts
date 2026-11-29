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

import type { UTCTimestamp } from 'lightweight-charts';
import type { CanonicalCandle, IndicatorConfig, IndicatorTypeId } from '../types/market';
import { computeCVD, getSessionDayKey, type CVDCandlePoint, type CVDDivergence } from './cvd';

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

export interface ComputedIndicatorSeries {
  id: string;
  typeId: IndicatorTypeId;
  label: string;
  pane: 'overlay' | 'oscillator';
  lines: Array<{
    key: string;
    color: string;
    lineWidth: 1 | 2;
    dashed?: boolean;
    data: LinePoint[];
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

export function calculateSmaPoints(
  candles: readonly CandleClosePoint[],
  period: number,
): LinePoint[] {
  const p = Math.max(1, Math.min(500, Math.floor(period)));
  if (candles.length < p) return [];
  const out: LinePoint[] = [];
  let rolling = 0;
  for (let i = 0; i < candles.length; i++) {
    rolling += candles[i].close;
    if (i >= p) {
      rolling -= candles[i - p].close;
    }
    if (i >= p - 1) {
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
  for (let i = 0; i < p; i++) {
    seedSum += candles[i].close;
  }
  let ema = seedSum / p;
  const out: LinePoint[] = [{ time: toUtcSec(candles[p - 1].openTimeMs), value: ema }];
  for (let i = p; i < candles.length; i++) {
    ema = candles[i].close * k + ema * (1 - k);
    out.push({ time: toUtcSec(candles[i].openTimeMs), value: ema });
  }
  return out;
}

export function calculateBollingerBands(
  candles: readonly CanonicalCandle[],
  period: number,
  stdDevMult: number,
): { upper: LinePoint[]; basis: LinePoint[]; lower: LinePoint[] } {
  const p = Math.max(2, Math.min(500, Math.floor(period)));
  const mult = Math.max(0.1, Math.min(10, stdDevMult));
  if (candles.length < p) return { upper: [], basis: [], lower: [] };

  const upper: LinePoint[] = [];
  const basis: LinePoint[] = [];
  const lower: LinePoint[] = [];

  for (let i = p - 1; i < candles.length; i++) {
    let sum = 0;
    for (let j = i - p + 1; j <= i; j++) {
      sum += candles[j].close;
    }
    const mean = sum / p;
    let sqDiff = 0;
    for (let j = i - p + 1; j <= i; j++) {
      const diff = candles[j].close - mean;
      sqDiff += diff * diff;
    }
    const sd = Math.sqrt(sqDiff / p);
    const t = toUtcSec(candles[i].openTimeMs);
    basis.push({ time: t, value: mean });
    upper.push({ time: t, value: mean + mult * sd });
    lower.push({ time: t, value: mean - mult * sd });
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

export function getPeriodKey(
  timeMs: number,
  period?: string,
  resetTimezone?: string,
  provider?: string,
): string {
  const dayStr = getSessionDayKey(timeMs, resetTimezone, provider);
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

function runVwapAccumulator(
  candles: readonly CanonicalCandle[],
  source: string,
  bands: Partial<NonNullable<IndicatorConfig['bands']>> | undefined,
  getKey: (c: CanonicalCandle) => string,
): VwapSeriesResult {
  if (candles.length === 0) return { vwap: [] };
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

  let currentKey = '';
  let cumPV = 0;
  let cumVol = 0;
  let cumP2V = 0;

  for (const c of candles) {
    const key = getKey(c);
    if (key !== currentKey) {
      currentKey = key;
      cumPV = 0;
      cumVol = 0;
      cumP2V = 0;
    }
    const price = getPriceBySource(c, source);
    const vol = Math.max(0, c.volume);
    cumPV += price * vol;
    cumVol += vol;
    cumP2V += price * price * vol;

    if (cumVol > 0) {
      const vwapVal = cumPV / cumVol;
      const t = toUtcSec(c.openTimeMs);
      vwap.push({ time: t, value: vwapVal });

      if (hasBands) {
        const variance = Math.max(0, cumP2V / cumVol - vwapVal * vwapVal);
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
  context?: { provider?: string },
): VwapSeriesResult {
  const source = config?.source ?? 'hlc3';
  const period = config?.period ?? 'Session';
  const resetTimezone = config?.resetTimezone;
  return runVwapAccumulator(candles, source, config?.bands, (c) =>
    getPeriodKey(c.openTimeMs, period, resetTimezone, context?.provider),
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
  const sliced = candles.slice(anchorIdx);
  const res = runVwapAccumulator(
    sliced,
    config?.source ?? 'hlc3',
    config?.bands,
    () => 'ANCHORED',
  );
  return { ...res, anchorCandleIndex: anchorIdx };
}

export function calculateVwapPoints(candles: readonly CanonicalCandle[]): LinePoint[] {
  return calculateVwapSeries(candles).vwap;
}

export function calculateRsiPoints(
  candles: readonly CanonicalCandle[],
  period: number,
): LinePoint[] {
  const p = Math.max(2, Math.min(200, Math.floor(period)));
  if (candles.length <= p) return [];

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= p; i++) {
    const delta = candles[i].close - candles[i - 1].close;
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

  const out: LinePoint[] = [
    { time: toUtcSec(candles[p].openTimeMs), value: toRsi(avgGain, avgLoss) },
  ];
  for (let i = p + 1; i < candles.length; i++) {
    const delta = candles[i].close - candles[i - 1].close;
    const gain = delta > 0 ? delta : 0;
    const loss = delta < 0 ? -delta : 0;
    avgGain = (avgGain * (p - 1) + gain) / p;
    avgLoss = (avgLoss * (p - 1) + loss) / p;
    out.push({ time: toUtcSec(candles[i].openTimeMs), value: toRsi(avgGain, avgLoss) });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 1. WMA (Weighted Moving Average)
// ---------------------------------------------------------------------------
export function calculateWmaPoints(
  candles: readonly CandleClosePoint[],
  period: number,
): LinePoint[] {
  const p = Math.max(1, Math.min(500, Math.floor(period)));
  if (candles.length < p) return [];

  const weightSum = (p * (p + 1)) / 2;
  const out: LinePoint[] = [];

  for (let i = p - 1; i < candles.length; i++) {
    let wSum = 0;
    for (let j = 0; j < p; j++) {
      const weight = j + 1;
      const candle = candles[i - p + 1 + j];
      wSum += candle.close * weight;
    }
    out.push({
      time: toUtcSec(candles[i].openTimeMs),
      value: wSum / weightSum,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 2. HMA (Hull Moving Average)
// ---------------------------------------------------------------------------
export function calculateHmaPoints(
  candles: readonly CanonicalCandle[],
  period: number,
): LinePoint[] {
  const p = Math.max(2, Math.min(500, Math.floor(period)));
  if (candles.length < p) return [];

  const halfP = Math.max(1, Math.floor(p / 2));
  const sqrtP = Math.max(1, Math.floor(Math.sqrt(p)));

  // Calculate WMA(close, halfP) and WMA(close, p)
  const wmaHalf = calculateWmaPoints(candles, halfP);
  const wmaFull = calculateWmaPoints(candles, p);

  // wmaHalf starts earlier than wmaFull. Align them by time.
  const wmaHalfMap = new Map<number, number>();
  for (const pt of wmaHalf) {
    wmaHalfMap.set(pt.time as number, pt.value);
  }

  // synthetic series = 2 * WMA(halfP) - WMA(p)
  const diffCandles: CandleClosePoint[] = [];
  for (const fullPt of wmaFull) {
    const halfVal = wmaHalfMap.get(fullPt.time as number);
    if (halfVal !== undefined) {
      const diffVal = 2 * halfVal - fullPt.value;
      diffCandles.push({
        openTimeMs: (fullPt.time as number) * 1000,
        close: diffVal,
      });
    }
  }

  if (diffCandles.length < sqrtP) return [];

  // Final HMA = WMA(diff, sqrtP)
  return calculateWmaPoints(diffCandles, sqrtP);
}

// ---------------------------------------------------------------------------
// 3. MACD (Moving Average Convergence Divergence)
// ---------------------------------------------------------------------------
export interface MacdResult {
  macd: LinePoint[];
  signal: LinePoint[];
  histogram: LinePoint[];
}

export function calculateMacdSeries(
  candles: readonly CanonicalCandle[],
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

  const fastMap = new Map<number, number>();
  for (const pt of fastEma) {
    fastMap.set(pt.time as number, pt.value);
  }

  const macdLine: LinePoint[] = [];
  const macdCandles: CandleClosePoint[] = [];

  for (const slowPt of slowEma) {
    const fastVal = fastMap.get(slowPt.time as number);
    if (fastVal !== undefined) {
      const val = fastVal - slowPt.value;
      macdLine.push({ time: slowPt.time, value: val });
      macdCandles.push({
        openTimeMs: (slowPt.time as number) * 1000,
        close: val,
      });
    }
  }

  if (macdCandles.length < signal) {
    return { macd: macdLine, signal: [], histogram: [] };
  }

  const signalLine = calculateEmaPoints(macdCandles, signal);
  const signalMap = new Map<number, number>();
  for (const pt of signalLine) {
    signalMap.set(pt.time as number, pt.value);
  }

  const histogram: LinePoint[] = [];
  for (const mPt of macdLine) {
    const sigVal = signalMap.get(mPt.time as number);
    if (sigVal !== undefined) {
      histogram.push({ time: mPt.time, value: mPt.value - sigVal });
    }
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
  if (candles.length <= p) return [];

  // Compute True Range for each bar
  const tr: number[] = [candles[0].high - candles[0].low];
  for (let i = 1; i < candles.length; i++) {
    const h = candles[i].high;
    const l = candles[i].low;
    const prevC = candles[i - 1].close;
    const currentTr = Math.max(h - l, Math.abs(h - prevC), Math.abs(l - prevC));
    tr.push(currentTr);
  }

  // Initial ATR = SMA of first p TRs
  let sumTr = 0;
  for (let i = 0; i < p; i++) {
    sumTr += tr[i];
  }
  let currentAtr = sumTr / p;

  const out: LinePoint[] = [
    { time: toUtcSec(candles[p - 1].openTimeMs), value: currentAtr },
  ];

  // Wilder's smoothing
  for (let i = p; i < candles.length; i++) {
    currentAtr = (currentAtr * (p - 1) + tr[i]) / p;
    out.push({ time: toUtcSec(candles[i].openTimeMs), value: currentAtr });
  }

  return out;
}

// ---------------------------------------------------------------------------
// 5. Supertrend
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

  if (candles.length <= p) {
    return { supertrend: [], upperBand: [], lowerBand: [], trend: [] };
  }

  const atrPoints = calculateAtrPoints(candles, p);
  const atrMap = new Map<number, number>();
  for (const pt of atrPoints) {
    atrMap.set(pt.time as number, pt.value);
  }

  const supertrend: LinePoint[] = [];
  const upperBand: LinePoint[] = [];
  const lowerBand: LinePoint[] = [];
  const trend: Array<{ time: UTCTimestamp; value: 1 | -1 }> = [];

  let prevFinalUpper = 0;
  let prevFinalLower = 0;
  let prevSupertrend = 0;
  let initialized = false;

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const t = toUtcSec(c.openTimeMs);
    const atrVal = atrMap.get(t as number);
    if (atrVal === undefined) continue;

    const hl2 = (c.high + c.low) / 2;
    const basicUpper = hl2 + mult * atrVal;
    const basicLower = hl2 - mult * atrVal;

    let finalUpper = basicUpper;
    let finalLower = basicLower;

    if (!initialized) {
      prevFinalUpper = basicUpper;
      prevFinalLower = basicLower;
      prevSupertrend = basicUpper;
      initialized = true;
    } else {
      const prevClose = candles[i - 1].close;
      finalUpper = basicUpper < prevFinalUpper || prevClose > prevFinalUpper ? basicUpper : prevFinalUpper;
      finalLower = basicLower > prevFinalLower || prevClose < prevFinalLower ? basicLower : prevFinalLower;
    }

    let currSupertrend: number;
    let currTrend: 1 | -1;

    if (prevSupertrend === prevFinalUpper) {
      if (c.close > finalUpper) {
        currSupertrend = finalLower;
        currTrend = 1;
      } else {
        currSupertrend = finalUpper;
        currTrend = -1;
      }
    } else {
      if (c.close < finalLower) {
        currSupertrend = finalUpper;
        currTrend = -1;
      } else {
        currSupertrend = finalLower;
        currTrend = 1;
      }
    }

    prevFinalUpper = finalUpper;
    prevFinalLower = finalLower;
    prevSupertrend = currSupertrend;

    supertrend.push({ time: t, value: currSupertrend });
    upperBand.push({ time: t, value: finalUpper });
    lowerBand.push({ time: t, value: finalLower });
    trend.push({ time: t, value: currTrend });
  }

  return { supertrend, upperBand, lowerBand, trend };
}

// ---------------------------------------------------------------------------
// 6. Stochastic Oscillator (%K, %D)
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

  // Calculate Fast %K
  const rawKCandles: CandleClosePoint[] = [];
  for (let i = kp - 1; i < candles.length; i++) {
    let minLow = Infinity;
    let maxHigh = -Infinity;
    for (let j = i - kp + 1; j <= i; j++) {
      if (candles[j].low < minLow) minLow = candles[j].low;
      if (candles[j].high > maxHigh) maxHigh = candles[j].high;
    }
    const c = candles[i];
    const diff = maxHigh - minLow;
    const rawK = diff === 0 ? 50 : ((c.close - minLow) / diff) * 100;
    rawKCandles.push({
      openTimeMs: c.openTimeMs,
      close: rawK,
    });
  }

  // Smooth %K
  const smoothedK = calculateSmaPoints(rawKCandles, sk);
  if (smoothedK.length === 0) return { k: [], d: [] };

  // Calculate %D = SMA(%K, dp)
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
  if (candles.length <= p * 2) {
    return { adx: [], plusDi: [], minusDi: [] };
  }

  const tr: number[] = [];
  const plusDm: number[] = [];
  const minusDm: number[] = [];

  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const prev = candles[i - 1];
    const upMove = c.high - prev.high;
    const downMove = prev.low - c.low;

    plusDm.push(upMove > downMove && upMove > 0 ? upMove : 0);
    minusDm.push(downMove > upMove && downMove > 0 ? downMove : 0);
    tr.push(Math.max(c.high - c.low, Math.abs(c.high - prev.close), Math.abs(c.low - prev.close)));
  }

  let smoothedTr = 0;
  let smoothedPlusDm = 0;
  let smoothedMinusDm = 0;
  for (let i = 0; i < p; i++) {
    smoothedTr += tr[i];
    smoothedPlusDm += plusDm[i];
    smoothedMinusDm += minusDm[i];
  }

  const plusDiPoints: LinePoint[] = [];
  const minusDiPoints: LinePoint[] = [];
  const dxValues: Array<{ time: UTCTimestamp; dx: number }> = [];

  for (let i = p; i < tr.length; i++) {
    smoothedTr = smoothedTr - smoothedTr / p + tr[i];
    smoothedPlusDm = smoothedPlusDm - smoothedPlusDm / p + plusDm[i];
    smoothedMinusDm = smoothedMinusDm - smoothedMinusDm / p + minusDm[i];

    const plusDi = smoothedTr === 0 ? 0 : (smoothedPlusDm / smoothedTr) * 100;
    const minusDi = smoothedTr === 0 ? 0 : (smoothedMinusDm / smoothedTr) * 100;
    const diSum = plusDi + minusDi;
    const dx = diSum === 0 ? 0 : (Math.abs(plusDi - minusDi) / diSum) * 100;

    const t = toUtcSec(candles[i + 1].openTimeMs);
    plusDiPoints.push({ time: t, value: plusDi });
    minusDiPoints.push({ time: t, value: minusDi });
    dxValues.push({ time: t, dx });
  }

  if (dxValues.length < p) {
    return { adx: [], plusDi: plusDiPoints, minusDi: minusDiPoints };
  }

  let adxSum = 0;
  for (let i = 0; i < p; i++) {
    adxSum += dxValues[i].dx;
  }
  let currentAdx = adxSum / p;
  const adxPoints: LinePoint[] = [
    { time: dxValues[p - 1].time, value: currentAdx },
  ];

  for (let i = p; i < dxValues.length; i++) {
    currentAdx = (currentAdx * (p - 1) + dxValues[i].dx) / p;
    adxPoints.push({ time: dxValues[i].time, value: currentAdx });
  }

  return { adx: adxPoints, plusDi: plusDiPoints, minusDi: minusDiPoints };
}

// ---------------------------------------------------------------------------
// 8. Ichimoku Cloud (Kinko Hyo)
// ---------------------------------------------------------------------------
export interface IchimokuResult {
  tenkan: LinePoint[];
  kijun: LinePoint[];
  spanA: LinePoint[];
  spanB: LinePoint[];
}

export function calculateIchimokuSeries(
  candles: readonly CanonicalCandle[],
  tenkanPeriod = 9,
  kijunPeriod = 26,
  senkouBPeriod = 52,
): IchimokuResult {
  const tp = Math.max(1, Math.floor(tenkanPeriod));
  const kp = Math.max(tp + 1, Math.floor(kijunPeriod));
  const sbp = Math.max(kp + 1, Math.floor(senkouBPeriod));

  if (candles.length < tp) {
    return { tenkan: [], kijun: [], spanA: [], spanB: [] };
  }

  const getMidpoint = (start: number, end: number): number => {
    let minL = Infinity;
    let maxH = -Infinity;
    for (let i = start; i <= end; i++) {
      if (candles[i].low < minL) minL = candles[i].low;
      if (candles[i].high > maxH) maxH = candles[i].high;
    }
    return (minL + maxH) / 2;
  };

  const tenkan: LinePoint[] = [];
  const kijun: LinePoint[] = [];
  const spanA: LinePoint[] = [];
  const spanB: LinePoint[] = [];

  const tenkanMap = new Map<number, number>();
  const kijunMap = new Map<number, number>();

  for (let i = tp - 1; i < candles.length; i++) {
    const t = toUtcSec(candles[i].openTimeMs);
    const tenkanVal = getMidpoint(i - tp + 1, i);
    tenkan.push({ time: t, value: tenkanVal });
    tenkanMap.set(t as number, tenkanVal);

    if (i >= kp - 1) {
      const kijunVal = getMidpoint(i - kp + 1, i);
      kijun.push({ time: t, value: kijunVal });
      kijunMap.set(t as number, kijunVal);

      // Span A = (Tenkan + Kijun) / 2
      spanA.push({ time: t, value: (tenkanVal + kijunVal) / 2 });
    }

    if (i >= sbp - 1) {
      const spanBVal = getMidpoint(i - sbp + 1, i);
      spanB.push({ time: t, value: spanBVal });
    }
  }

  return { tenkan, kijun, spanA, spanB };
}

// ---------------------------------------------------------------------------
// 9. OBV (On-Balance Volume)
// ---------------------------------------------------------------------------
export function calculateObvPoints(candles: readonly CanonicalCandle[]): LinePoint[] {
  if (candles.length === 0) return [];

  const out: LinePoint[] = [
    { time: toUtcSec(candles[0].openTimeMs), value: candles[0].volume ?? 0 },
  ];
  let obv = candles[0].volume ?? 0;

  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const prevC = candles[i - 1];
    const vol = c.volume ?? 0;

    if (c.close > prevC.close) {
      obv += vol;
    } else if (c.close < prevC.close) {
      obv -= vol;
    }
    out.push({ time: toUtcSec(c.openTimeMs), value: obv });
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
): PivotPointsResult {
  if (candles.length === 0) {
    return { pivot: [], r1: [], s1: [], r2: [], s2: [] };
  }

  // Group candles by UTC Day (YYYY-MM-DD)
  interface DayStats {
    high: number;
    low: number;
    close: number;
  }
  const dayStatsMap = new Map<string, DayStats>();
  const daysInOrder: string[] = [];

  for (const c of candles) {
    const dayKey = new Date(c.openTimeMs).toISOString().slice(0, 10);
    const existing = dayStatsMap.get(dayKey);
    if (!existing) {
      dayStatsMap.set(dayKey, { high: c.high, low: c.low, close: c.close });
      daysInOrder.push(dayKey);
    } else {
      if (c.high > existing.high) existing.high = c.high;
      if (c.low < existing.low) existing.low = c.low;
      existing.close = c.close; // Last close in day
    }
  }

  // For each day, use previous day stats if available, else first day stats
  const dayLevelsMap = new Map<
    string,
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

  const pivot: LinePoint[] = [];
  const r1: LinePoint[] = [];
  const s1: LinePoint[] = [];
  const r2: LinePoint[] = [];
  const s2: LinePoint[] = [];

  for (const c of candles) {
    const dayKey = new Date(c.openTimeMs).toISOString().slice(0, 10);
    const levels = dayLevelsMap.get(dayKey);
    if (!levels) continue;
    const t = toUtcSec(c.openTimeMs);
    pivot.push({ time: t, value: levels.p });
    r1.push({ time: t, value: levels.r1 });
    s1.push({ time: t, value: levels.s1 });
    r2.push({ time: t, value: levels.r2 });
    s2.push({ time: t, value: levels.s2 });
  }

  return { pivot, r1, s1, r2, s2 };
}

export function calculatePaceOfTapeSeries(
  candles: readonly CanonicalCandle[],
  lookback = 20,
): { main: LinePoint[]; threshold: LinePoint[] } {
  const main: LinePoint[] = [];
  const threshold: LinePoint[] = [];
  if (candles.length === 0) return { main, threshold };
  const safeLookback = Math.max(5, Math.min(100, Math.round(lookback)));
  const vols = candles.map((c) => Math.max(0, c.volume || 0));

  for (let i = 0; i < candles.length; i++) {
    const start = Math.max(0, i - safeLookback);
    const window = vols.slice(start, i + 1).filter((v) => v > 0).sort((a, b) => a - b);
    const median = window.length > 0 ? window[Math.floor(window.length / 2)] : 1;
    const ratio = median > 0 ? Math.min(10, vols[i] / median) : 0;
    const t = toUtcSec(candles[i].openTimeMs);
    main.push({ time: t, value: Number(ratio.toFixed(2)) });
    threshold.push({ time: t, value: 2.0 });
  }
  return { main, threshold };
}

export function getIndicatorMeta(typeId: IndicatorTypeId): IndicatorCatalogItem {
  return (
    IMPLEMENTED_INDICATORS_CATALOG.find((item) => item.typeId === typeId) ??
    IMPLEMENTED_INDICATORS_CATALOG[1]
  );
}

export function computeIndicatorSeries(
  candles: readonly CanonicalCandle[],
  config: IndicatorConfig,
  context?: { provider?: string },
): ComputedIndicatorSeries | null {
  if (!config.enabled || candles.length === 0) {
    return null;
  }
  const color = config.color || '#2962FF';
  const typeId: IndicatorTypeId =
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
                                  : config.id.startsWith('pace_of_tape')
                                    ? 'pace_of_tape'
                                    : config.id.startsWith('bar_statistics')
                                      ? 'bar_statistics'
                                      : 'ema');

  if (typeId === 'sma') {
    const period = config.params?.period ?? 20;
    return {
      id: config.id,
      typeId,
      label: `SMA (${period})`,
      pane: 'overlay',
      lines: [{ key: 'main', color, lineWidth: 2, data: calculateSmaPoints(candles, period) }],
    };
  }
  if (typeId === 'ema') {
    const period = config.params?.period ?? 20;
    return {
      id: config.id,
      typeId,
      label: `EMA (${period})`,
      pane: 'overlay',
      lines: [{ key: 'main', color, lineWidth: 2, data: calculateEmaPoints(candles, period) }],
    };
  }
  if (typeId === 'bb') {
    const period = config.params?.period ?? 20;
    const stdDev = config.params?.stdDev ?? 2;
    const bands = calculateBollingerBands(candles, period, stdDev);
    return {
      id: config.id,
      typeId,
      label: `BB (${period}, ${stdDev})`,
      pane: 'overlay',
      lines: [
        { key: 'upper', color, lineWidth: 1, data: bands.upper },
        { key: 'basis', color, lineWidth: 1, dashed: true, data: bands.basis },
        { key: 'lower', color, lineWidth: 1, data: bands.lower },
      ],
    };
  }
  if (typeId === 'vwap') {
    const series = calculateVwapSeries(candles, config, context);
    const lines: ComputedIndicatorSeries['lines'] = [
      {
        key: 'main',
        color,
        lineWidth: (config.lineWidth as 1 | 2) ?? 2,
        dashed: config.lineStyle === 'dashed' || config.lineStyle === 'dotted',
        data: series.vwap,
      },
    ];
    if (config.bands?.band1Enabled && series.upper1 && series.lower1) {
      lines.push(
        { key: 'upper1', color: config.bands.band1Color || color, lineWidth: 1, dashed: true, data: series.upper1 },
        { key: 'lower1', color: config.bands.band1Color || color, lineWidth: 1, dashed: true, data: series.lower1 },
      );
    }
    if (config.bands?.band2Enabled && series.upper2 && series.lower2) {
      lines.push(
        { key: 'upper2', color: config.bands.band2Color || '#8B5CF6', lineWidth: 1, dashed: true, data: series.upper2 },
        { key: 'lower2', color: config.bands.band2Color || '#8B5CF6', lineWidth: 1, dashed: true, data: series.lower2 },
      );
    }
    if (config.bands?.band3Enabled && series.upper3 && series.lower3) {
      lines.push(
        { key: 'upper3', color: config.bands.band3Color || '#F59E0B', lineWidth: 1, dashed: true, data: series.upper3 },
        { key: 'lower3', color: config.bands.band3Color || '#F59E0B', lineWidth: 1, dashed: true, data: series.lower3 },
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
    return {
      id: config.id,
      typeId,
      label: `RSI (${period})`,
      pane: 'oscillator',
      lines: [{ key: 'main', color, lineWidth: 2, data: calculateRsiPoints(candles, period) }],
    };
  }
  if (typeId === 'wma') {
    const period = config.params?.period ?? 20;
    return {
      id: config.id,
      typeId,
      label: `WMA (${period})`,
      pane: 'overlay',
      lines: [{ key: 'main', color, lineWidth: 2, data: calculateWmaPoints(candles, period) }],
    };
  }
  if (typeId === 'hma') {
    const period = config.params?.period ?? 20;
    return {
      id: config.id,
      typeId,
      label: `HMA (${period})`,
      pane: 'overlay',
      lines: [{ key: 'main', color, lineWidth: 2, data: calculateHmaPoints(candles, period) }],
    };
  }
  if (typeId === 'macd') {
    const fast = config.params?.fastPeriod ?? 12;
    const slow = config.params?.slowPeriod ?? 26;
    const signal = config.params?.signalPeriod ?? 9;
    const res = calculateMacdSeries(candles, fast, slow, signal);
    const zeroLine: LinePoint[] = res.macd.map((pt) => ({ time: pt.time, value: 0 }));
    return {
      id: config.id,
      typeId,
      label: `MACD (${fast}, ${slow}, ${signal})`,
      pane: 'oscillator',
      lines: [
        { key: 'main', color, lineWidth: 2, data: res.macd },
        { key: 'signal', color: '#F59E0B', lineWidth: 1, data: res.signal },
        { key: 'zero', color: 'rgba(120, 123, 134, 0.4)', lineWidth: 1, dashed: true, data: zeroLine },
      ],
    };
  }
  if (typeId === 'atr') {
    const period = config.params?.period ?? 14;
    return {
      id: config.id,
      typeId,
      label: `ATR (${period})`,
      pane: 'oscillator',
      lines: [{ key: 'main', color, lineWidth: 2, data: calculateAtrPoints(candles, period) }],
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
        { key: 'main', color, lineWidth: 2, data: res.supertrend },
        { key: 'upper', color: '#EF4444', lineWidth: 1, dashed: true, data: res.upperBand },
        { key: 'lower', color: '#10B981', lineWidth: 1, dashed: true, data: res.lowerBand },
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
        { key: 'main', color, lineWidth: 2, data: res.k },
        { key: 'signal', color: '#EC4899', lineWidth: 1, data: res.d },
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
        { key: 'main', color, lineWidth: 2, data: res.adx },
        { key: 'plusDi', color: '#10B981', lineWidth: 1, data: res.plusDi },
        { key: 'minusDi', color: '#EF4444', lineWidth: 1, data: res.minusDi },
      ],
    };
  }
  if (typeId === 'ichimoku') {
    const tenkan = config.params?.tenkanPeriod ?? 9;
    const kijun = config.params?.kijunPeriod ?? 26;
    const senkouB = config.params?.senkouBPeriod ?? 52;
    const res = calculateIchimokuSeries(candles, tenkan, kijun, senkouB);
    return {
      id: config.id,
      typeId,
      label: `Ichimoku (${tenkan}, ${kijun}, ${senkouB})`,
      pane: 'overlay',
      lines: [
        { key: 'tenkan', color: '#06B6D4', lineWidth: 1, data: res.tenkan },
        { key: 'kijun', color: '#EC4899', lineWidth: 1, data: res.kijun },
        { key: 'spanA', color: '#10B981', lineWidth: 1, dashed: true, data: res.spanA },
        { key: 'spanB', color: '#EF4444', lineWidth: 1, dashed: true, data: res.spanB },
      ],
    };
  }
  if (typeId === 'obv') {
    return {
      id: config.id,
      typeId,
      label: 'OBV',
      pane: 'oscillator',
      lines: [{ key: 'main', color, lineWidth: 2, data: calculateObvPoints(candles) }],
    };
  }
  if (typeId === 'pivot') {
    const res = calculatePivotPoints(candles);
    return {
      id: config.id,
      typeId,
      label: 'Floor Pivots (P, R1/S1, R2/S2)',
      pane: 'overlay',
      lines: [
        { key: 'pivot', color: '#EAB308', lineWidth: 1, data: res.pivot },
        { key: 'r1', color: '#EF4444', lineWidth: 1, dashed: true, data: res.r1 },
        { key: 's1', color: '#10B981', lineWidth: 1, dashed: true, data: res.s1 },
        { key: 'r2', color: '#DC2626', lineWidth: 1, dashed: true, data: res.r2 },
        { key: 's2', color: '#059669', lineWidth: 1, dashed: true, data: res.s2 },
      ],
    };
  }
  if (typeId === 'cvd') {
    const resetOnSession = (config.params?.resetSession ?? 1) === 1;
    const sessionTimezone = config.resetTimezone || 'UTC';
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
      data: res.zeroLine,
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
              lineWidth: ((config.lineWidth && config.lineWidth <= 2 ? config.lineWidth : 2) as 1 | 2),
              dashed: config.lineStyle === 'dashed' || config.lineStyle === 'dotted',
              data: res.cvdLine,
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
  if (typeId === 'pace_of_tape') {
    const lookback = config.params?.lookback ?? 20;
    const res = calculatePaceOfTapeSeries(candles, lookback);
    return {
      id: config.id,
      typeId,
      label: `Pace of Tape (${lookback})`,
      pane: 'oscillator',
      lines: [
        { key: 'main', color, lineWidth: 2, data: res.main },
        { key: 'zero', color: 'rgba(245, 158, 11, 0.55)', lineWidth: 1, dashed: true, data: res.threshold },
      ],
    };
  }
  if (typeId === 'bar_statistics') {
    // Rendered natively by BarStatsMatrixOverlay aligned below the chart plot.
    return null;
  }
  return null;
}
