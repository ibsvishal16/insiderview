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
import type { CanonicalCandle, IndicatorConfig, IndicatorTypeId } from '../types/market';
import {
  computeCVD,
  computeSessionDayIndexForMode,
  formatSessionDayKeyForMode,
  resolveSessionDayMode,
  type CVDCandlePoint,
  type CVDDivergence,
  type SessionDayMode,
} from './cvd';
import {
  calculateCciPoints,
  calculateChandelierExit,
  calculateDemaPoints,
  calculateDonchianChannels,
  calculateHmaPoints,
  calculateKeltnerChannels,
  calculateMfiPoints,
  calculateObvSeries,
  calculateTtmSqueeze,
  calculateWilliamsRPoints,
  calculateWmaPoints,
  type ChandelierExitResult,
  type DonchianChannelResult,
  type KeltnerChannelResult,
  type ObvSeriesResult,
  type TtmSqueezeResult,
} from './tier3-indicators';

export {
  calculateCciPoints,
  calculateChandelierExit,
  calculateDemaPoints,
  calculateDonchianChannels,
  calculateHmaPoints,
  calculateKeltnerChannels,
  calculateMfiPoints,
  calculateObvSeries,
  calculateTtmSqueeze,
  calculateWilliamsRPoints,
  calculateWmaPoints,
  type ChandelierExitResult,
  type DonchianChannelResult,
  type KeltnerChannelResult,
  type ObvSeriesResult,
  type TtmSqueezeResult,
};

import {
  calculateAdLineSeries,
  calculateAwesomeOscillator,
  calculateBollingerWidthAndPctB,
  calculateCmfPoints,
  calculateRocPoints,
  calculateRvolSeries,
  resolveAoBarColor,
  resolveRvolBarColor,
  type AdLineSeriesResult,
  type AoColorOptions,
  type AwesomeOscillatorResult,
  type BollingerWidthPctBResult,
  type RvolColorOptions,
  type RvolSeriesResult,
} from './tier4-indicators';

export {
  calculateAdLineSeries,
  calculateAwesomeOscillator,
  calculateBollingerWidthAndPctB,
  calculateCmfPoints,
  calculateRocPoints,
  calculateRvolSeries,
  resolveAoBarColor,
  resolveRvolBarColor,
  type AdLineSeriesResult,
  type AoColorOptions,
  type AwesomeOscillatorResult,
  type BollingerWidthPctBResult,
  type RvolColorOptions,
  type RvolSeriesResult,
};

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
    typeId: 'ema_ribbon',
    name: 'Multi-EMA Ribbon (9 / 20 / 50 / 200)',
    shortLabel: 'EMA Ribbon',
    pane: 'overlay',
    description: 'Plots 4 customizable Exponential Moving Averages (default 9, 20, 50, 200) together on one clean overlay.',
    defaultParams: { ema1: 9, ema2: 20, ema3: 50, ema4: 200 },
    defaultColor: '#22D3EE',
  },
  {
    typeId: 'ichimoku',
    name: 'Ichimoku Cloud (Ichimoku Kinko Hyo)',
    shortLabel: 'Ichimoku',
    pane: 'overlay',
    description: 'Full 5-line Ichimoku system: Tenkan-sen, Kijun-sen, forward-shifted Senkou Span A/B cloud & Chikou Span.',
    defaultParams: { conversionPeriods: 9, basePeriods: 26, laggingSpan2Periods: 52, displacement: 26 },
    defaultColor: '#2962FF',
  },
  {
    typeId: 'psar',
    name: 'Parabolic SAR (PSAR)',
    shortLabel: 'PSAR',
    pane: 'overlay',
    description: 'Wilder Parabolic Stop-And-Reverse trailing stop indicator.',
    defaultParams: { start: 0.02, increment: 0.02, maximum: 0.2 },
    defaultColor: '#22D3EE',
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
    typeId: 'adx',
    name: 'ADX + DI (Average Directional Index)',
    shortLabel: 'ADX',
    pane: 'oscillator',
    description: 'Wilder trend-strength oscillator with ADX, +DI and -DI directional lines.',
    defaultParams: { diLength: 14, adxSmoothing: 14, trendLevel: 25 },
    defaultColor: '#F59E0B',
  },
  {
    typeId: 'stoch',
    name: 'Stochastic Oscillator (%K / %D)',
    shortLabel: 'Stoch',
    pane: 'oscillator',
    description: 'Classic momentum oscillator comparing close to N-bar High–Low range with 80/20 bands.',
    defaultParams: { kPeriod: 14, smoothK: 3, dPeriod: 3, overbought: 80, oversold: 20 },
    defaultColor: '#2962FF',
  },
  {
    typeId: 'stoch_rsi',
    name: 'Stochastic RSI (Stoch RSI)',
    shortLabel: 'Stoch RSI',
    pane: 'oscillator',
    description: 'Applies Stochastic formula to Wilder RSI for responsive overbought/oversold momentum turns.',
    defaultParams: { rsiPeriod: 14, stochPeriod: 14, smoothK: 3, smoothD: 3, overbought: 80, oversold: 20 },
    defaultColor: '#06B6D4',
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
  // Tier 3 Pro Technical Overlays & Oscillators
  {
    typeId: 'keltner',
    name: 'Keltner Channels (KC)',
    shortLabel: 'KC',
    pane: 'overlay',
    description: 'EMA/SMA basis with ATR-based upper and lower volatility envelopes.',
    defaultParams: { period: 20, atrPeriod: 10, multiplier: 2, useEma: 1 },
    defaultColor: '#0EA5E9',
  },
  {
    typeId: 'donchian',
    name: 'Donchian Channels (DC)',
    shortLabel: 'DC',
    pane: 'overlay',
    description: 'N-bar Highest High, Lowest Low & Midline breakout channel.',
    defaultParams: { period: 20 },
    defaultColor: '#3B82F6',
  },
  {
    typeId: 'chandelier',
    name: 'Chandelier Exit (CE)',
    shortLabel: 'Chandelier',
    pane: 'overlay',
    description: 'ATR-based volatility trailing stop for Long and Short trend management.',
    defaultParams: { period: 22, multiplier: 3, useClose: 1 },
    defaultColor: '#22D3EE',
  },
  {
    typeId: 'hma',
    name: 'Hull Moving Average (HMA)',
    shortLabel: 'HMA',
    pane: 'overlay',
    description: 'Ultra-low-lag weighted moving average designed for fast trend turns.',
    defaultParams: { period: 9 },
    defaultColor: '#14B8A6',
  },
  {
    typeId: 'wma',
    name: 'Weighted Moving Average (WMA)',
    shortLabel: 'WMA',
    pane: 'overlay',
    description: 'Linearly weighted moving average giving higher weight to recent bars.',
    defaultParams: { period: 20 },
    defaultColor: '#EC4899',
  },
  {
    typeId: 'dema',
    name: 'Double Exponential Moving Average (DEMA)',
    shortLabel: 'DEMA',
    pane: 'overlay',
    description: 'Lag-reduced double EMA (2·EMA − EMA(EMA)) for responsive trend tracking.',
    defaultParams: { period: 20 },
    defaultColor: '#A855F7',
  },
  {
    typeId: 'ttm_squeeze',
    name: 'TTM Squeeze (Momentum + Compression Dots)',
    shortLabel: 'TTM Squeeze',
    pane: 'oscillator',
    description: 'Bollinger-inside-Keltner volatility compression dots with Linear Regression momentum histogram.',
    defaultParams: { bbLength: 20, bbMult: 2, kcLength: 20, kcMult: 1.5 },
    defaultColor: '#26A69A',
  },
  {
    typeId: 'mfi',
    name: 'Money Flow Index (MFI)',
    shortLabel: 'MFI',
    pane: 'oscillator',
    description: 'Volume-weighted momentum oscillator (0–100) with 80/20 overbought/oversold guides.',
    defaultParams: { period: 14, overbought: 80, oversold: 20 },
    defaultColor: '#10B981',
  },
  {
    typeId: 'obv',
    name: 'On-Balance Volume (OBV)',
    shortLabel: 'OBV',
    pane: 'oscillator',
    description: 'Cumulative signed volume flow indicator with optional Signal SMA.',
    defaultParams: { smaPeriod: 20 },
    defaultColor: '#3B82F6',
  },
  {
    typeId: 'cci',
    name: 'Commodity Channel Index (CCI)',
    shortLabel: 'CCI',
    pane: 'oscillator',
    description: 'Mean-deviation cyclical oscillator with +100 / 0 / -100 reference bands.',
    defaultParams: { period: 20, upperBand: 100, lowerBand: -100 },
    defaultColor: '#F59E0B',
  },
  {
    typeId: 'williams_r',
    name: 'Williams %R (%R)',
    shortLabel: '%R',
    pane: 'oscillator',
    description: 'Fast momentum oscillator (-100 to 0) with -20 / -80 overbought/oversold guides.',
    defaultParams: { period: 14, overbought: -20, oversold: -80 },
    defaultColor: '#A855F7',
  },
  // Tier 4 Pro Oscillators
  {
    typeId: 'rvol',
    name: 'Relative Volume (RVOL — Time-of-Day Surge)',
    shortLabel: 'RVOL',
    pane: 'oscillator',
    description: 'Compares live bar volume to same time-of-day historical average with 2.0x breakout spike threshold.',
    defaultParams: { lookback: 20, threshold: 2, useTimeOfDay: 1 },
    defaultColor: '#F59E0B',
  },
  {
    typeId: 'cmf',
    name: 'Chaikin Money Flow (CMF)',
    shortLabel: 'CMF',
    pane: 'oscillator',
    description: 'Volume-weighted accumulation/distribution pressure oscillator (-1 to +1).',
    defaultParams: { period: 20, upperBand: 0.1, lowerBand: -0.1 },
    defaultColor: '#10B981',
  },
  {
    typeId: 'ad_line',
    name: 'Accumulation / Distribution (A/D Line)',
    shortLabel: 'A/D',
    pane: 'oscillator',
    description: 'Cumulative Money Flow Volume tracking institutional buying vs distribution with Signal SMA.',
    defaultParams: { smaPeriod: 20 },
    defaultColor: '#06B6D4',
  },
  {
    typeId: 'ao',
    name: 'Awesome Oscillator (AO)',
    shortLabel: 'AO',
    pane: 'oscillator',
    description: 'Bill Williams 5/34 HL2 SMA momentum histogram around the zero line.',
    defaultParams: { fastPeriod: 5, slowPeriod: 34 },
    defaultColor: '#089981',
  },
  {
    typeId: 'roc',
    name: 'Rate of Change (ROC %)',
    shortLabel: 'ROC',
    pane: 'oscillator',
    description: 'Percentage price velocity oscillator measuring momentum speed over N bars.',
    defaultParams: { period: 9 },
    defaultColor: '#3B82F6',
  },
  {
    typeId: 'bbw',
    name: 'Bollinger Band Width (BBW %)',
    shortLabel: 'BBW',
    pane: 'oscillator',
    description: 'Normalized percentage width between Upper and Lower Bollinger Bands to spot volatility squeezes.',
    defaultParams: { period: 20, stdDev: 2 },
    defaultColor: '#8B5CF6',
  },
  {
    typeId: 'bb_pct_b',
    name: 'Bollinger %B (%B)',
    shortLabel: '%B',
    pane: 'oscillator',
    description: 'Price position relative to Bollinger Bands (0 = Lower Band, 0.5 = Basis, 1 = Upper Band).',
    defaultParams: { period: 20, stdDev: 2 },
    defaultColor: '#EC4899',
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
    pointMarkersOnly?: boolean;
    pointMarkersRadius?: number;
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
  getKey: (c: CanonicalCandle) => string | number,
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
  let currentKey: string | number = '';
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
  const isSessionPeriod = (period || 'Session').toLowerCase() === 'session';
  const useFastNumericDay =
    isSessionPeriod && dayMode !== 'AMERICA_NY' && dayMode !== 'EUROPE_LON';
  return runVwapAccumulator(
    candles,
    source,
    config?.bands,
    useFastNumericDay
      ? (c) => computeSessionDayIndexForMode(c.openTimeMs, dayMode)!
      : (c) => formatPeriodKeyForMode(c.openTimeMs, period, dayMode),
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
  let lastFiniteClose = Number.isFinite(candles[p].close) ? candles[p].close : Number.NaN;
  if (!Number.isFinite(lastFiniteClose)) {
    for (let k = p - 1; k >= 0; k--) {
      if (Number.isFinite(candles[k].close)) {
        lastFiniteClose = candles[k].close;
        break;
      }
    }
  }
  for (let i = p + 1; i < candles.length; i++) {
    const curClose = candles[i].close;
    const rawDelta = Number.isFinite(curClose) && Number.isFinite(lastFiniteClose) ? curClose - lastFiniteClose : 0;
    if (Number.isFinite(curClose)) lastFiniteClose = curClose;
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
// MACD (Moving Average Convergence Divergence) — O(N) index-aligned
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

export function getIndicatorMeta(typeId: IndicatorTypeId): IndicatorCatalogItem {
  return (
    IMPLEMENTED_INDICATORS_CATALOG.find((item) => item.typeId === typeId) ??
    IMPLEMENTED_INDICATORS_CATALOG[1]
  );
}

/**
 * Canonical indicator display name incorporating live parameter tuples so legend rows,
 * Object Tree entries, and settings titles stay in sync after parameter edits or resets.
 */
export function formatIndicatorDisplayName(
  typeId: IndicatorTypeId,
  params?: Record<string, number> | null,
  shortLabelOverride?: string,
): string {
  const meta = getIndicatorMeta(typeId);
  const label = shortLabelOverride || meta.shortLabel;
  const p = params ?? meta.defaultParams;
  if (typeId === 'ema_ribbon') {
    const vals = [p.ema1 ?? 9, p.ema2 ?? 20, p.ema3 ?? 50, p.ema4 ?? 200]
      .map((v) => Math.round(v))
      .filter((v) => v > 0);
    return vals.length > 0 ? `${label} (${vals.join('/')})` : label;
  }
  if (typeId === 'ichimoku') {
    const c = Math.round(p.conversionPeriods ?? 9);
    const b = Math.round(p.basePeriods ?? 26);
    const s2 = Math.round(p.laggingSpan2Periods ?? 52);
    return `${label} (${c}, ${b}, ${s2})`;
  }
  if (typeId === 'psar') {
    const st = Number(p.start ?? 0.02);
    const inc = Number(p.increment ?? 0.02);
    const mx = Number(p.maximum ?? 0.2);
    return `${label} (${st}, ${inc}, ${mx})`;
  }
  if (typeId === 'adx') {
    const d = Math.round(p.diLength ?? 14);
    const s = Math.round(p.adxSmoothing ?? 14);
    return d === s ? `${label} (${d})` : `${label} (${d}, ${s})`;
  }
  if (typeId === 'stoch') {
    const k = Math.round(p.kPeriod ?? 14);
    const sk = Math.round(p.smoothK ?? 3);
    const d = Math.round(p.dPeriod ?? 3);
    return `${label} (${k}, ${sk}, ${d})`;
  }
  if (typeId === 'stoch_rsi') {
    const r = Math.round(p.rsiPeriod ?? 14);
    const sp = Math.round(p.stochPeriod ?? 14);
    const sk = Math.round(p.smoothK ?? 3);
    const sd = Math.round(p.smoothD ?? 3);
    return `${label} (${r}, ${sp}, ${sk}, ${sd})`;
  }
  if (typeId === 'macd') {
    const f = Math.round(p.fastPeriod ?? 12);
    const s = Math.round(p.slowPeriod ?? 26);
    const sig = Math.round(p.signalPeriod ?? 9);
    return `${label} (${f}, ${s}, ${sig})`;
  }
  if (typeId === 'bb') {
    const per = Math.round(p.period ?? 20);
    const sd = Number(p.stdDev ?? 2);
    return `${label} (${per}, ${sd})`;
  }
  if (typeId === 'supertrend') {
    const per = Math.round(p.period ?? 10);
    const m = Number(p.multiplier ?? 3);
    return `${label} (${per}, ${m})`;
  }
  if (typeId === 'pace_of_tape') {
    const lb = Math.round(p.lookback ?? 20);
    return `${label} (${lb})`;
  }
  if (typeId === 'keltner') {
    const per = Math.round(p.period ?? 20);
    const atrP = Math.round(p.atrPeriod ?? 10);
    const m = Number(p.multiplier ?? 2);
    return `${label} (${per}, ${atrP}, ${m})`;
  }
  if (typeId === 'donchian') {
    const per = Math.round(p.period ?? 20);
    return `${label} (${per})`;
  }
  if (typeId === 'chandelier') {
    const per = Math.round(p.period ?? 22);
    const m = Number(p.multiplier ?? 3);
    return `${label} (${per}, ${m})`;
  }
  if (typeId === 'ttm_squeeze') {
    const bbL = Math.round(p.bbLength ?? 20);
    const kcL = Math.round(p.kcLength ?? 20);
    return `${label} (${bbL}, ${kcL})`;
  }
  if (typeId === 'obv') {
    const sp = Math.round(p.smaPeriod ?? 20);
    return sp >= 2 ? `${label} (${sp})` : label;
  }
  if (typeId === 'ad_line') {
    const sp = Math.round(p.smaPeriod ?? 20);
    return sp >= 2 ? `${label} (${sp})` : label;
  }
  if (typeId === 'rvol') {
    const lb = Math.round(p.lookback ?? 20);
    const th = Number(p.threshold ?? 2);
    return `${label} (${lb}, ${th}x)`;
  }
  if (typeId === 'ao') {
    const f = Math.round(p.fastPeriod ?? 5);
    const s = Math.round(p.slowPeriod ?? 34);
    return `${label} (${f}, ${s})`;
  }
  if (typeId === 'bbw' || typeId === 'bb_pct_b') {
    const per = Math.round(p.period ?? 20);
    const sd = Number(p.stdDev ?? 2);
    return `${label} (${per}, ${sd})`;
  }
  if (typeId === 'vwap' || typeId === 'cvd' || typeId === 'volume') {
    return label;
  }
  const per = p.period;
  return typeof per === 'number' && Number.isFinite(per) && per > 0
    ? `${label} (${Math.round(per)})`
    : label;
}

const STATIC_GUIDE_LINE_KEYS = new Set([
  'zero',
  'guide',
  'ob',
  'os',
  'mid',
  'baseline',
  'threshold',
  'sqzOn',
  'sqzOff',
  'sqzNo',
]);

function ensurePrimaryLine(lines: ComputedIndicatorSeries['lines']): ComputedIndicatorSeries['lines'] {
  if (lines.length === 0 || lines.some((l) => l.isPrimary)) return lines;
  const firstDataLine = lines.find((l) => !STATIC_GUIDE_LINE_KEYS.has(l.key));
  if (firstDataLine) firstDataLine.isPrimary = true;
  return lines;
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
    if (
      !Number.isFinite(c.openTimeMs) ||
      !Number.isFinite(c.open) ||
      !Number.isFinite(c.high) ||
      !Number.isFinite(c.low) ||
      !Number.isFinite(c.close)
    ) {
      continue;
    }
    const bucketMs = getMtfBucketStartMs(c.openTimeMs, targetTf);
    const hasBuySell =
      typeof c.buyVolume === 'number' &&
      Number.isFinite(c.buyVolume) &&
      typeof c.sellVolume === 'number' &&
      Number.isFinite(c.sellVolume);
    const safeVol = Number.isFinite(c.volume) && c.volume >= 0 ? c.volume : 0;
    const last = out.length > 0 ? out[out.length - 1] : null;
    if (!last || last.openTimeMs !== bucketMs) {
      out.push({
        ...c,
        timeframe: targetTf,
        openTimeMs: bucketMs,
        volume: safeVol,
        ...(hasBuySell ? { buyVolume: c.buyVolume, sellVolume: c.sellVolume } : {}),
      });
    } else {
      if (c.high > last.high) last.high = c.high;
      if (c.low < last.low) last.low = c.low;
      last.close = c.close;
      last.volume = (last.volume ?? 0) + safeVol;
      if (hasBuySell) {
        last.buyVolume = (last.buyVolume ?? 0) + c.buyVolume!;
        last.sellVolume = (last.sellVolume ?? 0) + c.sellVolume!;
      }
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
      kind: 'pace_of_tape';
      lookback: number;
      main: LinePoint[];
      threshold: LinePoint[];
    }
  | {
      kind: 'ema_ribbon';
      source: string;
      isHeikin: boolean;
      prevHaOpen: number;
      prevHaClose: number;
      label: string;
      slots: Array<{
        key: string;
        period: number;
        k: number;
        color: string;
        lineWidth: 1 | 2 | 3 | 4;
        lineStyle: IndicatorLineStyle;
        isPrimary: boolean;
        ema: number;
        data: LinePoint[];
      }>;
    }
  | {
      kind: 'psar';
      start: number;
      increment: number;
      maximum: number;
      isBull: boolean;
      ep: number;
      currSar: number;
      af: number;
      sar: LinePoint[];
    }
  | {
      kind: 'adx';
      diLen: number;
      adxSmooth: number;
      trendLvl: number;
      smTr: number;
      smPlus: number;
      smMinus: number;
      prevAdx: number;
      adx: LinePoint[];
      plusDi: LinePoint[];
      minusDi: LinePoint[];
      guide: LinePoint[];
    }
  | {
      kind: 'stoch';
      kP: number;
      smoothK: number;
      dP: number;
      ob: number;
      os: number;
      rawKRing: number[];
      kRing: number[];
      k: LinePoint[];
      d: LinePoint[];
      obLine: LinePoint[];
      osLine: LinePoint[];
    }
  | {
      kind: 'stoch_rsi';
      rsiP: number;
      stochP: number;
      smoothK: number;
      smoothD: number;
      ob: number;
      os: number;
      source: string;
      isHeikin: boolean;
      prevHaOpen: number;
      prevHaClose: number;
      prevCloseVal: number;
      avgGain: number;
      avgLoss: number;
      rsiTail: number[];
      rawKRing: number[];
      kRing: number[];
      k: LinePoint[];
      d: LinePoint[];
      obLine: LinePoint[];
      osLine: LinePoint[];
    }
  | {
      kind: 'ichimoku';
      convP: number;
      baseP: number;
      span2P: number;
      disp: number;
      stepSec: number;
      tenkan: LinePoint[];
      kijun: LinePoint[];
      spanA: LinePoint[];
      spanB: LinePoint[];
      chikou: LinePoint[];
    }
  | {
      kind: 'wma';
      p: number;
      source: string;
      isHeikin: boolean;
      haSeries?: number[];
      prevHaOpen: number;
      prevHaClose: number;
      data: LinePoint[];
    }
  | {
      kind: 'hma';
      p: number;
      half: number;
      sqrtP: number;
      source: string;
      isHeikin: boolean;
      haSeries?: number[];
      prevHaOpen: number;
      prevHaClose: number;
      diffTail: number[];
      data: LinePoint[];
    }
  | {
      kind: 'dema';
      p: number;
      k: number;
      source: string;
      isHeikin: boolean;
      prevHaOpen: number;
      prevHaClose: number;
      ema1: number;
      ema2: number;
      data: LinePoint[];
    }
  | {
      kind: 'keltner';
      p: number;
      ap: number;
      mult: number;
      useEma: boolean;
      k: number;
      source: string;
      isHeikin: boolean;
      haSeries?: number[];
      prevHaOpen: number;
      prevHaClose: number;
      basisEma: number;
      atr: number;
      prevClose: number;
      upper: LinePoint[];
      basis: LinePoint[];
      lower: LinePoint[];
    }
  | {
      kind: 'donchian';
      p: number;
      upper: LinePoint[];
      basis: LinePoint[];
      lower: LinePoint[];
    }
  | {
      kind: 'chandelier';
      p: number;
      mult: number;
      useClose: boolean;
      atr: number;
      prevClose: number;
      prevLong: number;
      prevShort: number;
      prevDir: 1 | -1;
      main: LinePoint[];
      longStop: LinePoint[];
      shortStop: LinePoint[];
    }
  | {
      kind: 'ttm_squeeze';
      bbL: number;
      bbM: number;
      kcL: number;
      kcM: number;
      deltaTail: number[];
      prevMom: number;
      histogram: HistogramPoint[];
      zero: LinePoint[];
      sqzOn: LinePoint[];
      sqzOff: LinePoint[];
      sqzNo: LinePoint[];
    }
  | {
      kind: 'mfi';
      p: number;
      ob: number;
      os: number;
      prevTp: number;
      posTail: number[];
      negTail: number[];
      data: LinePoint[];
      obLine: LinePoint[];
      osLine: LinePoint[];
    }
  | {
      kind: 'obv';
      smaPeriod: number;
      cum: number;
      prevClose: number;
      obv: LinePoint[];
      signal: LinePoint[];
    }
  | {
      kind: 'cci';
      p: number;
      source: string;
      isHeikin: boolean;
      haSeries?: number[];
      prevHaOpen: number;
      prevHaClose: number;
      upperBand: number;
      lowerBand: number;
      data: LinePoint[];
      upperLine: LinePoint[];
      zeroLine: LinePoint[];
      lowerLine: LinePoint[];
    }
  | {
      kind: 'williams_r';
      p: number;
      ob: number;
      os: number;
      data: LinePoint[];
      obLine: LinePoint[];
      osLine: LinePoint[];
    }
  | {
      kind: 'rvol';
      lookback: number;
      threshold: number;
      useTimeOfDay: boolean;
      rollingRing: Float64Array;
      rollingHead: number;
      rollingCount: number;
      rollingSum: number;
      todBuckets: Map<number, { ring: Float64Array; head: number; count: number; sum: number }>;
      histogram: HistogramPoint[];
      baseline: LinePoint[];
      thresholdLine: LinePoint[];
    }
  | {
      kind: 'cmf';
      p: number;
      upperBand: number;
      lowerBand: number;
      data: LinePoint[];
      upperLine: LinePoint[];
      zeroLine: LinePoint[];
      lowerLine: LinePoint[];
    }
  | {
      kind: 'ad_line';
      smaPeriod: number;
      cum: number;
      adLine: LinePoint[];
      signal: LinePoint[];
    }
  | {
      kind: 'ao';
      fast: number;
      slow: number;
      prevVal: number;
      histogram: HistogramPoint[];
      zero: LinePoint[];
    }
  | {
      kind: 'roc';
      p: number;
      source: string;
      isHeikin: boolean;
      haSeries?: number[];
      prevHaOpen: number;
      prevHaClose: number;
      data: LinePoint[];
      zeroLine: LinePoint[];
    }
  | {
      kind: 'bbw' | 'bb_pct_b';
      p: number;
      stdDev: number;
      source: string;
      isHeikin: boolean;
      haSeries?: number[];
      prevHaOpen: number;
      prevHaClose: number;
      data: LinePoint[];
      obLine?: LinePoint[];
      midLine?: LinePoint[];
      osLine?: LinePoint[];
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
    (config.id.startsWith('ema_ribbon')
      ? 'ema_ribbon'
      : config.id.startsWith('keltner')
        ? 'keltner'
        : config.id.startsWith('donchian')
          ? 'donchian'
          : config.id.startsWith('chandelier')
            ? 'chandelier'
            : config.id.startsWith('ttm_squeeze')
              ? 'ttm_squeeze'
              : config.id.startsWith('williams_r')
                ? 'williams_r'
                : config.id.startsWith('bb_pct_b')
                  ? 'bb_pct_b'
                  : config.id.startsWith('bbw')
                    ? 'bbw'
                    : config.id.startsWith('ad_line')
                      ? 'ad_line'
                      : config.id.startsWith('rvol')
                        ? 'rvol'
                        : config.id.startsWith('cmf')
                          ? 'cmf'
                          : config.id.startsWith('roc')
                            ? 'roc'
                            : config.id === 'ao' || config.id.startsWith('ao-')
                              ? 'ao'
                              : config.id.startsWith('dema')
                  ? 'dema'
                  : config.id.startsWith('hma')
                    ? 'hma'
                    : config.id.startsWith('wma')
                      ? 'wma'
                      : config.id.startsWith('mfi')
                        ? 'mfi'
                        : config.id.startsWith('obv')
                          ? 'obv'
                          : config.id.startsWith('cci')
                            ? 'cci'
                            : config.id.startsWith('ichimoku')
                              ? 'ichimoku'
                              : config.id.startsWith('psar')
                                ? 'psar'
                                : config.id.startsWith('stoch_rsi')
                                  ? 'stoch_rsi'
                                  : config.id.startsWith('stoch')
                                    ? 'stoch'
                                    : config.id.startsWith('adx')
                                      ? 'adx'
                                      : config.id.startsWith('rsi')
                                        ? 'rsi'
                                        : config.id.startsWith('sma')
                                          ? 'sma'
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
                                                    : config.id.startsWith('cvd')
                                                      ? 'cvd'
                                                      : config.id.startsWith('pace_of_tape')
                                                        ? 'pace_of_tape'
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

  if (cp.kind === 'ema_ribbon') {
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
    if (commitIntoCheckpoint) {
      cp.prevHaOpen = nextHaOpen;
      cp.prevHaClose = nextHaClose;
      for (const s of cp.slots) {
        const nextEma = valSrc * s.k + s.ema * (1 - s.k);
        s.ema = nextEma;
        s.data.push({ time: t, value: nextEma });
      }
      return null;
    }
    const lines: ComputedIndicatorSeries['lines'] = cp.slots.map((s) => {
      const nextEma = valSrc * s.k + s.ema * (1 - s.k);
      const nextData = s.data.slice();
      nextData.push({ time: t, value: nextEma });
      return {
        key: s.key,
        color: s.color,
        lineWidth: s.lineWidth,
        lineStyle: s.lineStyle,
        dashed: s.lineStyle !== 'solid',
        isPrimary: s.isPrimary,
        data: nextData,
      };
    });
    return {
      id: config.id,
      typeId: 'ema_ribbon',
      label: cp.label,
      pane: 'overlay',
      lines: ensurePrimaryLine(lines),
    };
  }

  if (cp.kind === 'psar') {
    if (idx < 2) return null;
    const prev1 = candles[idx - 1];
    const prev2 = candles[idx - 2];
    if (
      !Number.isFinite(c.high) ||
      !Number.isFinite(c.low) ||
      !Number.isFinite(prev1.high) ||
      !Number.isFinite(prev1.low) ||
      !Number.isFinite(prev2.high) ||
      !Number.isFinite(prev2.low)
    ) {
      return null;
    }
    let isBull = cp.isBull;
    let ep = cp.ep;
    let af = cp.af;
    let nextSar = cp.currSar + af * (ep - cp.currSar);
    if (isBull) {
      nextSar = Math.min(nextSar, prev1.low, prev2.low);
      if (c.low < nextSar) {
        isBull = false;
        nextSar = Math.max(ep, prev1.high, c.high);
        ep = c.low;
        af = cp.start;
      } else if (c.high > ep) {
        ep = c.high;
        af = Math.min(cp.maximum, af + cp.increment);
      }
    } else {
      nextSar = Math.max(nextSar, prev1.high, prev2.high);
      if (c.high > nextSar) {
        isBull = true;
        nextSar = Math.min(ep, prev1.low, c.low);
        ep = c.high;
        af = cp.start;
      } else if (c.low < ep) {
        ep = c.low;
        af = Math.min(cp.maximum, af + cp.increment);
      }
    }
    const pt: LinePoint = { time: t, value: nextSar };
    if (commitIntoCheckpoint) {
      cp.isBull = isBull;
      cp.ep = ep;
      cp.currSar = nextSar;
      cp.af = af;
      cp.sar.push(pt);
      return null;
    }
    const nextSarArr = cp.sar.slice();
    nextSarArr.push(pt);
    const sarStyle = normalizeLineStyle(config.lineStyle, 'dotted');
    return {
      id: config.id,
      typeId: 'psar',
      label: `PSAR (${cp.start}, ${cp.increment}, ${cp.maximum})`,
      pane: 'overlay',
      lines: [
        {
          key: 'main',
          color: config.color || '#22D3EE',
          lineWidth: clampLineWidth(config.lineWidth, 2),
          lineStyle: sarStyle,
          dashed: sarStyle !== 'solid',
          isPrimary: true,
          data: nextSarArr,
        },
      ],
    };
  }

  if (cp.kind === 'adx') {
    if (idx < 1) return null;
    const prev = candles[idx - 1];
    if (
      !Number.isFinite(c.high) ||
      !Number.isFinite(c.low) ||
      !Number.isFinite(prev.high) ||
      !Number.isFinite(prev.low) ||
      !Number.isFinite(prev.close)
    ) {
      return null;
    }
    const tr = Math.max(
      c.high - c.low,
      Math.abs(c.high - prev.close),
      Math.abs(c.low - prev.close),
    );
    const upMove = c.high - prev.high;
    const downMove = prev.low - c.low;
    const plusDm = upMove > downMove && upMove > 0 ? upMove : 0;
    const minusDm = downMove > upMove && downMove > 0 ? downMove : 0;
    const smTr = cp.smTr - cp.smTr / cp.diLen + tr;
    const smPlus = cp.smPlus - cp.smPlus / cp.diLen + plusDm;
    const smMinus = cp.smMinus - cp.smMinus / cp.diLen + minusDm;
    const pdi = smTr > 0 ? (100 * smPlus) / smTr : 0;
    const mdi = smTr > 0 ? (100 * smMinus) / smTr : 0;
    const sum = pdi + mdi;
    const dx = sum > 0 ? (100 * Math.abs(pdi - mdi)) / sum : 0;
    const nextAdx = (cp.prevAdx * (cp.adxSmooth - 1) + dx) / cp.adxSmooth;

    const adxPt: LinePoint = { time: t, value: nextAdx };
    const pdiPt: LinePoint = { time: t, value: pdi };
    const mdiPt: LinePoint = { time: t, value: mdi };
    const guidePt: LinePoint = { time: t, value: cp.trendLvl };

    if (commitIntoCheckpoint) {
      cp.smTr = smTr;
      cp.smPlus = smPlus;
      cp.smMinus = smMinus;
      cp.prevAdx = nextAdx;
      cp.adx.push(adxPt);
      cp.plusDi.push(pdiPt);
      cp.minusDi.push(mdiPt);
      cp.guide.push(guidePt);
      return null;
    }

    const adxSt = config.lineStyles?.adx;
    const plusSt = config.lineStyles?.plusDi;
    const minusSt = config.lineStyles?.minusDi;
    const lines: ComputedIndicatorSeries['lines'] = [];
    if (adxSt?.enabled !== false) {
      const lStyle = normalizeLineStyle(adxSt?.lineStyle, mainStyle);
      const arr = cp.adx.slice();
      arr.push(adxPt);
      lines.push({
        key: 'main',
        color: adxSt?.color || color || '#F59E0B',
        lineWidth: clampLineWidth(adxSt?.lineWidth, mainWidth),
        lineStyle: lStyle,
        dashed: lStyle !== 'solid',
        isPrimary: true,
        data: arr,
      });
    }
    if (plusSt?.enabled !== false) {
      const lStyle = normalizeLineStyle(plusSt?.lineStyle, 'solid');
      const arr = cp.plusDi.slice();
      arr.push(pdiPt);
      lines.push({
        key: 'plusDi',
        color: plusSt?.color || '#10B981',
        lineWidth: clampLineWidth(plusSt?.lineWidth, 1),
        lineStyle: lStyle,
        dashed: lStyle !== 'solid',
        data: arr,
      });
    }
    if (minusSt?.enabled !== false) {
      const lStyle = normalizeLineStyle(minusSt?.lineStyle, 'solid');
      const arr = cp.minusDi.slice();
      arr.push(mdiPt);
      lines.push({
        key: 'minusDi',
        color: minusSt?.color || '#EF4444',
        lineWidth: clampLineWidth(minusSt?.lineWidth, 1),
        lineStyle: lStyle,
        dashed: lStyle !== 'solid',
        data: arr,
      });
    }
    const gArr = cp.guide.slice();
    gArr.push(guidePt);
    lines.push({
      key: 'guide',
      color: 'rgba(120, 123, 134, 0.45)',
      lineWidth: 1,
      dashed: true,
      lineStyle: 'dashed',
      data: gArr,
    });
    return {
      id: config.id,
      typeId: 'adx',
      label: `ADX (${cp.diLen}, ${cp.adxSmooth})`,
      pane: 'oscillator',
      lines: ensurePrimaryLine(lines),
    };
  }

  if (cp.kind === 'stoch') {
    if (idx < cp.kP - 1 || !Number.isFinite(c.close)) return null;
    let hi = -Infinity;
    let lo = Infinity;
    for (let j = idx - cp.kP + 1; j <= idx; j += 1) {
      const cj = candles[j];
      if (Number.isFinite(cj.high) && cj.high > hi) hi = cj.high;
      if (Number.isFinite(cj.low) && cj.low < lo) lo = cj.low;
    }
    if (!Number.isFinite(hi) || !Number.isFinite(lo)) return null;
    const denom = hi - lo;
    const rawK = Math.max(0, Math.min(100, denom > 0 ? ((c.close - lo) / denom) * 100 : 50));

    let kVal = rawK;
    if (cp.smoothK > 1) {
      let sum = rawK;
      const need = cp.smoothK - 1;
      for (let j = cp.rawKRing.length - need; j < cp.rawKRing.length; j += 1) {
        sum += cp.rawKRing[j];
      }
      kVal = sum / cp.smoothK;
    }
    let dVal = kVal;
    if (cp.dP > 1) {
      let sum = kVal;
      const need = cp.dP - 1;
      for (let j = cp.kRing.length - need; j < cp.kRing.length; j += 1) {
        sum += cp.kRing[j];
      }
      dVal = sum / cp.dP;
    }
    const kPt: LinePoint = { time: t, value: kVal };
    const dPt: LinePoint = { time: t, value: dVal };
    const obPt: LinePoint = { time: t, value: cp.ob };
    const osPt: LinePoint = { time: t, value: cp.os };

    if (commitIntoCheckpoint) {
      cp.rawKRing.push(rawK);
      if (cp.rawKRing.length > cp.smoothK) cp.rawKRing.shift();
      cp.kRing.push(kVal);
      if (cp.kRing.length > cp.dP) cp.kRing.shift();
      cp.k.push(kPt);
      cp.d.push(dPt);
      cp.obLine.push(obPt);
      cp.osLine.push(osPt);
      return null;
    }

    const kSt = config.lineStyles?.k;
    const dSt = config.lineStyles?.d;
    const lines: ComputedIndicatorSeries['lines'] = [];
    if (kSt?.enabled !== false) {
      const lStyle = normalizeLineStyle(kSt?.lineStyle, mainStyle);
      const arr = cp.k.slice();
      arr.push(kPt);
      lines.push({
        key: 'main',
        color: kSt?.color || color || '#2962FF',
        lineWidth: clampLineWidth(kSt?.lineWidth, mainWidth),
        lineStyle: lStyle,
        dashed: lStyle !== 'solid',
        isPrimary: true,
        data: arr,
      });
    }
    if (dSt?.enabled !== false) {
      const lStyle = normalizeLineStyle(dSt?.lineStyle, 'solid');
      const arr = cp.d.slice();
      arr.push(dPt);
      lines.push({
        key: 'd',
        color: dSt?.color || '#F59E0B',
        lineWidth: clampLineWidth(dSt?.lineWidth, 1),
        lineStyle: lStyle,
        dashed: lStyle !== 'solid',
        data: arr,
      });
    }
    const obArr = cp.obLine.slice();
    const osArr = cp.osLine.slice();
    obArr.push(obPt);
    osArr.push(osPt);
    lines.push(
      { key: 'ob', color: 'rgba(239, 68, 68, 0.4)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: obArr },
      { key: 'os', color: 'rgba(16, 185, 129, 0.4)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: osArr },
    );
    return {
      id: config.id,
      typeId: 'stoch',
      label: `Stoch (${cp.kP}, ${cp.smoothK}, ${cp.dP})`,
      pane: 'oscillator',
      lines: ensurePrimaryLine(lines),
    };
  }

  if (cp.kind === 'stoch_rsi') {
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
    const diff = valSrc - cp.prevCloseVal;
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    const nextGain = (cp.avgGain * (cp.rsiP - 1) + gain) / cp.rsiP;
    const nextLoss = (cp.avgLoss * (cp.rsiP - 1) + loss) / cp.rsiP;
    const rsiVal = nextLoss === 0 ? 100 : 100 - 100 / (1 + nextGain / nextLoss);

    let hi = rsiVal;
    let lo = rsiVal;
    const needRsi = cp.stochP - 1;
    for (let j = cp.rsiTail.length - needRsi; j < cp.rsiTail.length; j += 1) {
      const rv = cp.rsiTail[j];
      if (rv > hi) hi = rv;
      if (rv < lo) lo = rv;
    }
    const denom = hi - lo;
    const rawK = Math.max(0, Math.min(100, denom > 0 ? ((rsiVal - lo) / denom) * 100 : 50));

    let kVal = rawK;
    if (cp.smoothK > 1) {
      let sum = rawK;
      const need = cp.smoothK - 1;
      for (let j = cp.rawKRing.length - need; j < cp.rawKRing.length; j += 1) {
        sum += cp.rawKRing[j];
      }
      kVal = sum / cp.smoothK;
    }
    let dVal = kVal;
    if (cp.smoothD > 1) {
      let sum = kVal;
      const need = cp.smoothD - 1;
      for (let j = cp.kRing.length - need; j < cp.kRing.length; j += 1) {
        sum += cp.kRing[j];
      }
      dVal = sum / cp.smoothD;
    }

    const kPt: LinePoint = { time: t, value: kVal };
    const dPt: LinePoint = { time: t, value: dVal };
    const obPt: LinePoint = { time: t, value: cp.ob };
    const osPt: LinePoint = { time: t, value: cp.os };

    if (commitIntoCheckpoint) {
      cp.prevHaOpen = nextHaOpen;
      cp.prevHaClose = nextHaClose;
      cp.prevCloseVal = valSrc;
      cp.avgGain = nextGain;
      cp.avgLoss = nextLoss;
      cp.rsiTail.push(rsiVal);
      if (cp.rsiTail.length > cp.stochP) cp.rsiTail.shift();
      cp.rawKRing.push(rawK);
      if (cp.rawKRing.length > cp.smoothK) cp.rawKRing.shift();
      cp.kRing.push(kVal);
      if (cp.kRing.length > cp.smoothD) cp.kRing.shift();
      cp.k.push(kPt);
      cp.d.push(dPt);
      cp.obLine.push(obPt);
      cp.osLine.push(osPt);
      return null;
    }

    const kSt = config.lineStyles?.k;
    const dSt = config.lineStyles?.d;
    const lines: ComputedIndicatorSeries['lines'] = [];
    if (kSt?.enabled !== false) {
      const lStyle = normalizeLineStyle(kSt?.lineStyle, mainStyle);
      const arr = cp.k.slice();
      arr.push(kPt);
      lines.push({
        key: 'main',
        color: kSt?.color || color || '#06B6D4',
        lineWidth: clampLineWidth(kSt?.lineWidth, mainWidth),
        lineStyle: lStyle,
        dashed: lStyle !== 'solid',
        isPrimary: true,
        data: arr,
      });
    }
    if (dSt?.enabled !== false) {
      const lStyle = normalizeLineStyle(dSt?.lineStyle, 'solid');
      const arr = cp.d.slice();
      arr.push(dPt);
      lines.push({
        key: 'd',
        color: dSt?.color || '#F97316',
        lineWidth: clampLineWidth(dSt?.lineWidth, 1),
        lineStyle: lStyle,
        dashed: lStyle !== 'solid',
        data: arr,
      });
    }
    const obArr = cp.obLine.slice();
    const osArr = cp.osLine.slice();
    obArr.push(obPt);
    osArr.push(osPt);
    lines.push(
      { key: 'ob', color: 'rgba(239, 68, 68, 0.4)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: obArr },
      { key: 'os', color: 'rgba(16, 185, 129, 0.4)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: osArr },
    );
    return {
      id: config.id,
      typeId: 'stoch_rsi',
      label: `Stoch RSI (${cp.rsiP}, ${cp.stochP}, ${cp.smoothK}, ${cp.smoothD})`,
      pane: 'oscillator',
      lines: ensurePrimaryLine(lines),
    };
  }

  if (cp.kind === 'ichimoku') {
    const donchianAt = (len: number): number | null => {
      if (idx < len - 1) return null;
      let hi = -Infinity;
      let lo = Infinity;
      for (let j = idx - len + 1; j <= idx; j += 1) {
        const cj = candles[j];
        if (Number.isFinite(cj.high) && cj.high > hi) hi = cj.high;
        if (Number.isFinite(cj.low) && cj.low < lo) lo = cj.low;
      }
      return Number.isFinite(hi) && Number.isFinite(lo) ? (hi + lo) / 2 : null;
    };
    const tk = donchianAt(cp.convP);
    const kj = donchianAt(cp.baseP);
    const sb = donchianAt(cp.span2P);
    if (tk === null || kj === null || sb === null || !Number.isFinite(c.close)) return null;
    const fwdTime = ((t as number) + (cp.disp - 1) * cp.stepSec) as UTCTimestamp;
    const backIdx = idx - (cp.disp - 1);
    if (backIdx < 0) return null;
    const chikouTime = toUtcSec(candles[backIdx].openTimeMs);

    const tkPt: LinePoint = { time: t, value: tk };
    const kjPt: LinePoint = { time: t, value: kj };
    const saPt: LinePoint = { time: fwdTime, value: (tk + kj) / 2 };
    const sbPt: LinePoint = { time: fwdTime, value: sb };
    const ckPt: LinePoint = { time: chikouTime, value: c.close };

    if (commitIntoCheckpoint) {
      cp.tenkan.push(tkPt);
      cp.kijun.push(kjPt);
      cp.spanA.push(saPt);
      cp.spanB.push(sbPt);
      cp.chikou.push(ckPt);
      return null;
    }

    const lineDefs: Array<{
      key: 'tenkan' | 'kijun' | 'spanA' | 'spanB' | 'chikou';
      defColor: string;
      defWidth: 1 | 2 | 3 | 4;
      defStyle: IndicatorLineStyle;
      isPrimary?: boolean;
      base: LinePoint[];
      tail: LinePoint;
    }> = [
      { key: 'tenkan', defColor: '#2962FF', defWidth: 2, defStyle: 'solid', isPrimary: true, base: cp.tenkan, tail: tkPt },
      { key: 'kijun', defColor: '#EF4444', defWidth: 2, defStyle: 'solid', base: cp.kijun, tail: kjPt },
      { key: 'spanA', defColor: '#10B981', defWidth: 1, defStyle: 'dashed', base: cp.spanA, tail: saPt },
      { key: 'spanB', defColor: '#F43F5E', defWidth: 1, defStyle: 'dashed', base: cp.spanB, tail: sbPt },
      { key: 'chikou', defColor: '#A855F7', defWidth: 1, defStyle: 'dotted', base: cp.chikou, tail: ckPt },
    ];
    const lines: ComputedIndicatorSeries['lines'] = [];
    for (const d of lineDefs) {
      const st = config.lineStyles?.[d.key];
      if (st?.enabled === false) continue;
      const lStyle = normalizeLineStyle(st?.lineStyle, d.defStyle);
      const nextArr = d.base.slice();
      nextArr.push(d.tail);
      lines.push({
        key: d.key,
        color: st?.color || d.defColor,
        lineWidth: clampLineWidth(st?.lineWidth, d.defWidth),
        lineStyle: lStyle,
        dashed: lStyle !== 'solid',
        isPrimary: d.isPrimary,
        data: nextArr,
      });
    }
    return {
      id: config.id,
      typeId: 'ichimoku',
      label: `Ichimoku (${cp.convP}, ${cp.baseP}, ${cp.span2P})`,
      pane: 'overlay',
      lines: ensurePrimaryLine(lines),
    };
  }

  if (cp.kind === 'wma') {
    if (idx < cp.p - 1) return null;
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
    let wSum = 0;
    for (let k = 0; k < cp.p; k += 1) {
      const j = idx - cp.p + 1 + k;
      const vj = j === idx ? valSrc : getSourceValAt(candles, j, cp.source, cp.haSeries);
      if (!Number.isFinite(vj)) return null;
      wSum += (k + 1) * vj;
    }
    const val = wSum / ((cp.p * (cp.p + 1)) / 2);
    const pt: LinePoint = { time: t, value: val };
    if (commitIntoCheckpoint) {
      if (cp.isHeikin) {
        cp.prevHaOpen = nextHaOpen;
        cp.prevHaClose = nextHaClose;
        cp.haSeries?.push(valSrc);
      }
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

  if (cp.kind === 'hma') {
    if (idx < cp.p - 1) return null;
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
    const wmaAt = (len: number): number | null => {
      let ws = 0;
      for (let k = 0; k < len; k += 1) {
        const j = idx - len + 1 + k;
        const vj = j === idx ? valSrc : getSourceValAt(candles, j, cp.source, cp.haSeries);
        if (!Number.isFinite(vj)) return null;
        ws += (k + 1) * vj;
      }
      return ws / ((len * (len + 1)) / 2);
    };
    const wHalf = wmaAt(cp.half);
    const wFull = wmaAt(cp.p);
    if (wHalf === null || wFull === null) return null;
    const curDiff = 2 * wHalf - wFull;
    const needPrev = cp.sqrtP - 1;
    if (cp.diffTail.length < needPrev) return null;
    let hmaSum = cp.sqrtP * curDiff;
    const baseStart = cp.diffTail.length - needPrev;
    for (let k = 0; k < needPrev; k += 1) {
      hmaSum += (k + 1) * cp.diffTail[baseStart + k];
    }
    const hmaVal = hmaSum / ((cp.sqrtP * (cp.sqrtP + 1)) / 2);
    const pt: LinePoint = { time: t, value: hmaVal };
    if (commitIntoCheckpoint) {
      if (cp.isHeikin) {
        cp.prevHaOpen = nextHaOpen;
        cp.prevHaClose = nextHaClose;
        cp.haSeries?.push(valSrc);
      }
      cp.diffTail.push(curDiff);
      if (cp.diffTail.length > cp.sqrtP) cp.diffTail.shift();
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

  if (cp.kind === 'dema') {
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
    const nextEma1 = (valSrc - cp.ema1) * cp.k + cp.ema1;
    const nextEma2 = (nextEma1 - cp.ema2) * cp.k + cp.ema2;
    const pt: LinePoint = { time: t, value: 2 * nextEma1 - nextEma2 };
    if (commitIntoCheckpoint) {
      cp.prevHaOpen = nextHaOpen;
      cp.prevHaClose = nextHaClose;
      cp.ema1 = nextEma1;
      cp.ema2 = nextEma2;
      cp.data.push(pt);
      return null;
    }
    const nextData = cp.data.slice();
    nextData.push(pt);
    return {
      id: config.id,
      typeId: 'dema',
      label: `DEMA (${cp.p})`,
      pane: 'overlay',
      lines: [
        { key: 'main', color, lineWidth: mainWidth, dashed: mainDashed, lineStyle: mainStyle, isPrimary: true, data: nextData },
      ],
    };
  }

  if (cp.kind === 'keltner') {
    if (!Number.isFinite(c.high) || !Number.isFinite(c.low) || !Number.isFinite(c.close)) return null;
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
    const tr = Math.max(c.high - c.low, Math.abs(c.high - cp.prevClose), Math.abs(c.low - cp.prevClose));
    const nextAtr = (cp.atr * (cp.ap - 1) + (Number.isFinite(tr) && tr > 0 ? tr : 0)) / cp.ap;
    let nextBasis = 0;
    if (cp.useEma) {
      nextBasis = (valSrc - cp.basisEma) * cp.k + cp.basisEma;
    } else {
      if (idx < cp.p - 1) return null;
      let sum = valSrc;
      for (let j = idx - cp.p + 1; j < idx; j += 1) {
        const vj = getSourceValAt(candles, j, cp.source, cp.haSeries);
        if (!Number.isFinite(vj)) return null;
        sum += vj;
      }
      nextBasis = sum / cp.p;
    }
    const uPt: LinePoint = { time: t, value: nextBasis + cp.mult * nextAtr };
    const bPt: LinePoint = { time: t, value: nextBasis };
    const lPt: LinePoint = { time: t, value: nextBasis - cp.mult * nextAtr };
    if (commitIntoCheckpoint) {
      if (cp.isHeikin) {
        cp.prevHaOpen = nextHaOpen;
        cp.prevHaClose = nextHaClose;
        cp.haSeries?.push(valSrc);
      }
      cp.basisEma = nextBasis;
      cp.atr = nextAtr;
      cp.prevClose = c.close;
      cp.upper.push(uPt);
      cp.basis.push(bPt);
      cp.lower.push(lPt);
      return null;
    }
    const defs: Array<{
      key: 'upper' | 'basis' | 'lower';
      defColor: string;
      defWidth: 1 | 2 | 3 | 4;
      defStyle: IndicatorLineStyle;
      isPrimary?: boolean;
      base: LinePoint[];
      tail: LinePoint;
    }> = [
      { key: 'upper', defColor: '#38BDF8', defWidth: 1, defStyle: 'solid', base: cp.upper, tail: uPt },
      { key: 'basis', defColor: color || '#0EA5E9', defWidth: mainWidth, defStyle: mainStyle, isPrimary: true, base: cp.basis, tail: bPt },
      { key: 'lower', defColor: '#38BDF8', defWidth: 1, defStyle: 'solid', base: cp.lower, tail: lPt },
    ];
    const lines: ComputedIndicatorSeries['lines'] = [];
    for (const d of defs) {
      const st = config.lineStyles?.[d.key];
      if (st?.enabled === false) continue;
      const lStyle = normalizeLineStyle(st?.lineStyle, d.defStyle);
      const arr = d.base.slice();
      arr.push(d.tail);
      lines.push({
        key: d.key,
        color: st?.color || d.defColor,
        lineWidth: clampLineWidth(st?.lineWidth, d.defWidth),
        lineStyle: lStyle,
        dashed: lStyle !== 'solid',
        isPrimary: d.isPrimary,
        data: arr,
      });
    }
    return {
      id: config.id,
      typeId: 'keltner',
      label: `KC (${cp.p}, ${cp.ap}, ${cp.mult})`,
      pane: 'overlay',
      lines: ensurePrimaryLine(lines),
    };
  }

  if (cp.kind === 'donchian') {
    if (idx < cp.p - 1) return null;
    let hi = -Infinity;
    let lo = Infinity;
    for (let j = idx - cp.p + 1; j <= idx; j += 1) {
      const cj = candles[j];
      if (Number.isFinite(cj.high) && cj.high > hi) hi = cj.high;
      if (Number.isFinite(cj.low) && cj.low < lo) lo = cj.low;
    }
    if (!Number.isFinite(hi) || !Number.isFinite(lo)) return null;
    const uPt: LinePoint = { time: t, value: hi };
    const bPt: LinePoint = { time: t, value: (hi + lo) / 2 };
    const lPt: LinePoint = { time: t, value: lo };
    if (commitIntoCheckpoint) {
      cp.upper.push(uPt);
      cp.basis.push(bPt);
      cp.lower.push(lPt);
      return null;
    }
    const defs: Array<{
      key: 'upper' | 'basis' | 'lower';
      defColor: string;
      defWidth: 1 | 2 | 3 | 4;
      defStyle: IndicatorLineStyle;
      isPrimary?: boolean;
      base: LinePoint[];
      tail: LinePoint;
    }> = [
      { key: 'upper', defColor: '#10B981', defWidth: 1, defStyle: 'solid', base: cp.upper, tail: uPt },
      { key: 'basis', defColor: color || '#3B82F6', defWidth: 1, defStyle: 'dashed', isPrimary: true, base: cp.basis, tail: bPt },
      { key: 'lower', defColor: '#EF4444', defWidth: 1, defStyle: 'solid', base: cp.lower, tail: lPt },
    ];
    const lines: ComputedIndicatorSeries['lines'] = [];
    for (const d of defs) {
      const st = config.lineStyles?.[d.key];
      if (st?.enabled === false) continue;
      const lStyle = normalizeLineStyle(st?.lineStyle, d.defStyle);
      const arr = d.base.slice();
      arr.push(d.tail);
      lines.push({
        key: d.key,
        color: st?.color || d.defColor,
        lineWidth: clampLineWidth(st?.lineWidth, d.defWidth),
        lineStyle: lStyle,
        dashed: lStyle !== 'solid',
        isPrimary: d.isPrimary,
        data: arr,
      });
    }
    return {
      id: config.id,
      typeId: 'donchian',
      label: `DC (${cp.p})`,
      pane: 'overlay',
      lines: ensurePrimaryLine(lines),
    };
  }

  if (cp.kind === 'chandelier') {
    if (idx < cp.p - 1 || !Number.isFinite(c.high) || !Number.isFinite(c.low) || !Number.isFinite(c.close)) {
      return null;
    }
    const tr = Math.max(c.high - c.low, Math.abs(c.high - cp.prevClose), Math.abs(c.low - cp.prevClose));
    const nextAtr = (cp.atr * (cp.p - 1) + (Number.isFinite(tr) && tr > 0 ? tr : 0)) / cp.p;
    let hi = -Infinity;
    let lo = Infinity;
    for (let j = idx - cp.p + 1; j <= idx; j += 1) {
      const hv = cp.useClose ? candles[j].close : candles[j].high;
      const lv = cp.useClose ? candles[j].close : candles[j].low;
      if (Number.isFinite(hv) && hv > hi) hi = hv;
      if (Number.isFinite(lv) && lv < lo) lo = lv;
    }
    if (!Number.isFinite(hi) || !Number.isFinite(lo)) return null;
    const rawLong = hi - cp.mult * nextAtr;
    const rawShort = lo + cp.mult * nextAtr;
    const curLong = cp.prevClose > cp.prevLong ? Math.max(rawLong, cp.prevLong) : rawLong;
    const curShort = cp.prevClose < cp.prevShort ? Math.min(rawShort, cp.prevShort) : rawShort;
    const curDir: 1 | -1 = c.close > cp.prevShort ? 1 : c.close < cp.prevLong ? -1 : cp.prevDir;
    const mPt: LinePoint = { time: t, value: curDir === 1 ? curLong : curShort };
    const lPt: LinePoint = { time: t, value: curLong };
    const sPt: LinePoint = { time: t, value: curShort };
    if (commitIntoCheckpoint) {
      cp.atr = nextAtr;
      cp.prevClose = c.close;
      cp.prevLong = curLong;
      cp.prevShort = curShort;
      cp.prevDir = curDir;
      cp.main.push(mPt);
      cp.longStop.push(lPt);
      cp.shortStop.push(sPt);
      return null;
    }
    const defs: Array<{
      key: 'main' | 'longStop' | 'shortStop';
      defColor: string;
      defWidth: 1 | 2 | 3 | 4;
      defStyle: IndicatorLineStyle;
      isPrimary?: boolean;
      base: LinePoint[];
      tail: LinePoint;
    }> = [
      { key: 'main', defColor: color || '#22D3EE', defWidth: mainWidth, defStyle: mainStyle, isPrimary: true, base: cp.main, tail: mPt },
      { key: 'longStop', defColor: '#10B981', defWidth: 1, defStyle: 'dashed', base: cp.longStop, tail: lPt },
      { key: 'shortStop', defColor: '#EF4444', defWidth: 1, defStyle: 'dashed', base: cp.shortStop, tail: sPt },
    ];
    const lines: ComputedIndicatorSeries['lines'] = [];
    for (const d of defs) {
      const st = config.lineStyles?.[d.key];
      if (st?.enabled === false) continue;
      const lStyle = normalizeLineStyle(st?.lineStyle, d.defStyle);
      const arr = d.base.slice();
      arr.push(d.tail);
      lines.push({
        key: d.key,
        color: st?.color || d.defColor,
        lineWidth: clampLineWidth(st?.lineWidth, d.defWidth),
        lineStyle: lStyle,
        dashed: lStyle !== 'solid',
        isPrimary: d.isPrimary,
        data: arr,
      });
    }
    return {
      id: config.id,
      typeId: 'chandelier',
      label: `Chandelier (${cp.p}, ${cp.mult})`,
      pane: 'overlay',
      lines: ensurePrimaryLine(lines),
    };
  }

  if (cp.kind === 'ttm_squeeze') {
    if (idx < Math.max(cp.bbL, cp.kcL) - 1 || !Number.isFinite(c.close)) return null;
    // BB over idx - bbL + 1 .. idx
    let bbSum = 0;
    for (let j = idx - cp.bbL + 1; j <= idx; j += 1) {
      if (!Number.isFinite(candles[j].close)) return null;
      bbSum += candles[j].close;
    }
    const bbMean = bbSum / cp.bbL;
    let bbSq = 0;
    for (let j = idx - cp.bbL + 1; j <= idx; j += 1) {
      const d = candles[j].close - bbMean;
      bbSq += d * d;
    }
    const bbStd = Math.sqrt(Math.max(0, bbSq / cp.bbL));
    const upperBB = bbMean + cp.bbM * bbStd;
    const lowerBB = bbMean - cp.bbM * bbStd;

    // KC over idx - kcL + 1 .. idx
    let kcSum = 0;
    let trSum = 0;
    let hh = -Infinity;
    let ll = Infinity;
    for (let j = idx - cp.kcL + 1; j <= idx; j += 1) {
      const cj = candles[j];
      if (!Number.isFinite(cj.close) || !Number.isFinite(cj.high) || !Number.isFinite(cj.low)) return null;
      kcSum += cj.close;
      if (cj.high > hh) hh = cj.high;
      if (cj.low < ll) ll = cj.low;
      if (j > 0 && !Number.isFinite(candles[j - 1].close)) return null;
      const prevC = j > 0 ? candles[j - 1].close : cj.close;
      const trj = j === 0 ? cj.high - cj.low : Math.max(cj.high - cj.low, Math.abs(cj.high - prevC), Math.abs(cj.low - prevC));
      trSum += Number.isFinite(trj) && trj > 0 ? trj : 0;
    }
    const kcMa = kcSum / cp.kcL;
    const kcRange = trSum / cp.kcL;
    const upperKC = kcMa + cp.kcM * kcRange;
    const lowerKC = kcMa - cp.kcM * kcRange;

    const curDelta = c.close - ((hh + ll) / 2 + kcMa) / 2;
    const needPrev = cp.kcL - 1;
    if (cp.deltaTail.length < needPrev) return null;
    const m = cp.kcL;
    const meanX = (m - 1) / 2;
    const varX = (m * (m * m - 1)) / 12;
    let sumY = curDelta;
    let sumXY = (m - 1) * curDelta;
    const startOff = cp.deltaTail.length - needPrev;
    for (let x = 0; x < needPrev; x += 1) {
      const y = cp.deltaTail[startOff + x];
      sumY += y;
      sumXY += x * y;
    }
    const slope = varX > 0 ? (sumXY - meanX * sumY) / varX : 0;
    const val = sumY / m + slope * (m - 1 - meanX);

    const barColor =
      val >= 0
        ? val >= cp.prevMom
          ? '#26A69A'
          : 'rgba(38, 166, 154, 0.45)'
        : val <= cp.prevMom
          ? '#EF5350'
          : 'rgba(239, 83, 80, 0.45)';
    const hPt: HistogramPoint = { time: t, value: val, color: barColor };
    const zPt: LinePoint = { time: t, value: 0 };
    const isOn = lowerBB > lowerKC && upperBB < upperKC;
    const isOff = lowerBB < lowerKC && upperBB > upperKC;

    if (commitIntoCheckpoint) {
      cp.deltaTail.push(curDelta);
      if (cp.deltaTail.length > cp.kcL) cp.deltaTail.shift();
      cp.prevMom = val;
      cp.histogram.push(hPt);
      cp.zero.push(zPt);
      if (isOn) cp.sqzOn.push(zPt);
      else if (isOff) cp.sqzOff.push(zPt);
      else cp.sqzNo.push(zPt);
      return null;
    }

    const nextHist = cp.histogram.slice();
    nextHist.push(hPt);
    const nextZero = cp.zero.slice();
    nextZero.push(zPt);
    const nextOn = cp.sqzOn.slice();
    const nextOff = cp.sqzOff.slice();
    const nextNo = cp.sqzNo.slice();
    if (isOn) nextOn.push(zPt);
    else if (isOff) nextOff.push(zPt);
    else nextNo.push(zPt);

    const lines: ComputedIndicatorSeries['lines'] = [
      { key: 'zero', color: 'rgba(120, 123, 134, 0.35)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: nextZero },
    ];
    if (nextOn.length > 0 && config.lineStyles?.sqzOn?.enabled !== false) {
      lines.push({
        key: 'sqzOn',
        color: config.lineStyles?.sqzOn?.color || '#EF4444',
        lineWidth: 2,
        lineStyle: 'dotted',
        pointMarkersOnly: true,
        pointMarkersRadius: 2.8,
        data: nextOn,
      });
    }
    if (nextOff.length > 0 && config.lineStyles?.sqzOff?.enabled !== false) {
      lines.push({
        key: 'sqzOff',
        color: config.lineStyles?.sqzOff?.color || '#10B981',
        lineWidth: 2,
        lineStyle: 'dotted',
        pointMarkersOnly: true,
        pointMarkersRadius: 2.8,
        data: nextOff,
      });
    }
    if (nextNo.length > 0 && config.lineStyles?.sqzNo?.enabled !== false) {
      lines.push({
        key: 'sqzNo',
        color: config.lineStyles?.sqzNo?.color || '#64748B',
        lineWidth: 2,
        lineStyle: 'dotted',
        pointMarkersOnly: true,
        pointMarkersRadius: 2.3,
        data: nextNo,
      });
    }
    return {
      id: config.id,
      typeId: 'ttm_squeeze',
      label: `TTM Squeeze (${cp.bbL}, ${cp.kcL})`,
      pane: 'oscillator',
      lines,
      histograms: [{ key: 'momentum', color: '#26A69A', data: nextHist }],
    };
  }

  if (cp.kind === 'mfi') {
    const tp = (c.high + c.low + c.close) / 3;
    if (!Number.isFinite(tp)) return null;
    const vol = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 0;
    const rmf = tp * vol;
    const curPos = tp > cp.prevTp ? rmf : 0;
    const curNeg = tp < cp.prevTp ? rmf : 0;
    const needPrev = cp.p - 1;
    if (cp.posTail.length < needPrev || cp.negTail.length < needPrev) return null;
    let posSum = curPos;
    let negSum = curNeg;
    const pOff = cp.posTail.length - needPrev;
    const nOff = cp.negTail.length - needPrev;
    for (let k = 0; k < needPrev; k += 1) {
      posSum += cp.posTail[pOff + k];
      negSum += cp.negTail[nOff + k];
    }
    const mfiVal =
      negSum <= 1e-12
        ? posSum <= 1e-12
          ? 50
          : 100
        : Math.max(0, Math.min(100, 100 - 100 / (1 + posSum / negSum)));
    const pt: LinePoint = { time: t, value: mfiVal };
    const obPt: LinePoint = { time: t, value: cp.ob };
    const osPt: LinePoint = { time: t, value: cp.os };
    if (commitIntoCheckpoint) {
      cp.prevTp = tp;
      cp.posTail.push(curPos);
      if (cp.posTail.length > cp.p) cp.posTail.shift();
      cp.negTail.push(curNeg);
      if (cp.negTail.length > cp.p) cp.negTail.shift();
      cp.data.push(pt);
      cp.obLine.push(obPt);
      cp.osLine.push(osPt);
      return null;
    }
    const nextData = cp.data.slice();
    nextData.push(pt);
    const nextOb = cp.obLine.slice();
    nextOb.push(obPt);
    const nextOs = cp.osLine.slice();
    nextOs.push(osPt);
    return {
      id: config.id,
      typeId: 'mfi',
      label: `MFI (${cp.p})`,
      pane: 'oscillator',
      lines: [
        { key: 'main', color, lineWidth: mainWidth, dashed: mainDashed, lineStyle: mainStyle, isPrimary: true, data: nextData },
        { key: 'ob', color: 'rgba(239, 68, 68, 0.4)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: nextOb },
        { key: 'os', color: 'rgba(16, 185, 129, 0.4)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: nextOs },
      ],
    };
  }

  if (cp.kind === 'obv') {
    if (!Number.isFinite(c.close)) return null;
    const vol = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 0;
    const nextCum = c.close > cp.prevClose ? cp.cum + vol : c.close < cp.prevClose ? cp.cum - vol : cp.cum;
    const obvPt: LinePoint = { time: t, value: nextCum };
    let sigPt: LinePoint | null = null;
    if (cp.smaPeriod >= 2 && cp.obv.length >= cp.smaPeriod - 1) {
      let s = nextCum;
      for (let j = cp.obv.length - (cp.smaPeriod - 1); j < cp.obv.length; j += 1) {
        s += cp.obv[j].value;
      }
      sigPt = { time: t, value: s / cp.smaPeriod };
    }
    if (commitIntoCheckpoint) {
      cp.cum = nextCum;
      cp.prevClose = c.close;
      cp.obv.push(obvPt);
      if (sigPt) cp.signal.push(sigPt);
      return null;
    }
    const obvSt = config.lineStyles?.obv;
    const sigSt = config.lineStyles?.signal;
    const lines: ComputedIndicatorSeries['lines'] = [];
    if (obvSt?.enabled !== false) {
      const lStyle = normalizeLineStyle(obvSt?.lineStyle, mainStyle);
      const arr = cp.obv.slice();
      arr.push(obvPt);
      lines.push({
        key: 'main',
        color: obvSt?.color || color || '#3B82F6',
        lineWidth: clampLineWidth(obvSt?.lineWidth, mainWidth),
        lineStyle: lStyle,
        dashed: lStyle !== 'solid',
        isPrimary: true,
        data: arr,
      });
    }
    if (cp.smaPeriod >= 2 && sigPt && sigSt?.enabled !== false) {
      const lStyle = normalizeLineStyle(sigSt?.lineStyle, 'solid');
      const arr = cp.signal.slice();
      arr.push(sigPt);
      lines.push({
        key: 'signal',
        color: sigSt?.color || '#F59E0B',
        lineWidth: clampLineWidth(sigSt?.lineWidth, 1),
        lineStyle: lStyle,
        dashed: lStyle !== 'solid',
        data: arr,
      });
    }
    return {
      id: config.id,
      typeId: 'obv',
      label: cp.smaPeriod >= 2 ? `OBV (${cp.smaPeriod})` : 'OBV',
      pane: 'oscillator',
      lines: ensurePrimaryLine(lines),
    };
  }

  if (cp.kind === 'cci') {
    if (idx < cp.p - 1) return null;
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
    const win: number[] = new Array(cp.p);
    let sum = 0;
    for (let k = 0; k < cp.p; k += 1) {
      const j = idx - cp.p + 1 + k;
      const vj = j === idx ? valSrc : getSourceValAt(candles, j, cp.source, cp.haSeries);
      if (!Number.isFinite(vj)) return null;
      win[k] = vj;
      sum += vj;
    }
    const mean = sum / cp.p;
    let devSum = 0;
    for (let k = 0; k < cp.p; k += 1) devSum += Math.abs(win[k] - mean);
    const meanDev = devSum / cp.p;
    const cciVal = meanDev > 1e-12 ? (valSrc - mean) / (0.015 * meanDev) : 0;
    const pt: LinePoint = { time: t, value: cciVal };
    const uPt: LinePoint = { time: t, value: cp.upperBand };
    const zPt: LinePoint = { time: t, value: 0 };
    const lPt: LinePoint = { time: t, value: cp.lowerBand };
    if (commitIntoCheckpoint) {
      if (cp.isHeikin) {
        cp.prevHaOpen = nextHaOpen;
        cp.prevHaClose = nextHaClose;
        cp.haSeries?.push(valSrc);
      }
      cp.data.push(pt);
      cp.upperLine.push(uPt);
      cp.zeroLine.push(zPt);
      cp.lowerLine.push(lPt);
      return null;
    }
    const nextData = cp.data.slice();
    nextData.push(pt);
    const nextU = cp.upperLine.slice();
    nextU.push(uPt);
    const nextZ = cp.zeroLine.slice();
    nextZ.push(zPt);
    const nextL = cp.lowerLine.slice();
    nextL.push(lPt);
    return {
      id: config.id,
      typeId: 'cci',
      label: `CCI (${cp.p})`,
      pane: 'oscillator',
      lines: [
        { key: 'main', color, lineWidth: mainWidth, dashed: mainDashed, lineStyle: mainStyle, isPrimary: true, data: nextData },
        { key: 'ob', color: 'rgba(239, 68, 68, 0.4)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: nextU },
        { key: 'zero', color: 'rgba(120, 123, 134, 0.35)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: nextZ },
        { key: 'os', color: 'rgba(16, 185, 129, 0.4)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: nextL },
      ],
    };
  }

  if (cp.kind === 'williams_r') {
    if (idx < cp.p - 1 || !Number.isFinite(c.close)) return null;
    let hi = -Infinity;
    let lo = Infinity;
    for (let j = idx - cp.p + 1; j <= idx; j += 1) {
      if (Number.isFinite(candles[j].high) && candles[j].high > hi) hi = candles[j].high;
      if (Number.isFinite(candles[j].low) && candles[j].low < lo) lo = candles[j].low;
    }
    if (!Number.isFinite(hi) || !Number.isFinite(lo)) return null;
    const denom = hi - lo;
    const wrVal = Math.max(-100, Math.min(0, denom > 0 ? ((hi - c.close) / denom) * -100 : -50));
    const pt: LinePoint = { time: t, value: wrVal };
    const obPt: LinePoint = { time: t, value: cp.ob };
    const osPt: LinePoint = { time: t, value: cp.os };
    if (commitIntoCheckpoint) {
      cp.data.push(pt);
      cp.obLine.push(obPt);
      cp.osLine.push(osPt);
      return null;
    }
    const nextData = cp.data.slice();
    nextData.push(pt);
    const nextOb = cp.obLine.slice();
    nextOb.push(obPt);
    const nextOs = cp.osLine.slice();
    nextOs.push(osPt);
    return {
      id: config.id,
      typeId: 'williams_r',
      label: `%R (${cp.p})`,
      pane: 'oscillator',
      lines: [
        { key: 'main', color, lineWidth: mainWidth, dashed: mainDashed, lineStyle: mainStyle, isPrimary: true, data: nextData },
        { key: 'ob', color: 'rgba(239, 68, 68, 0.4)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: nextOb },
        { key: 'os', color: 'rgba(16, 185, 129, 0.4)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: nextOs },
      ],
    };
  }

  if (cp.kind === 'rvol') {
    const v = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 0;
    const modMs = ((c.openTimeMs % 86_400_000) + 86_400_000) % 86_400_000;
    const bucketKey = Math.floor(modMs / 60_000);
    let avgVol = 0;
    if (cp.useTimeOfDay) {
      const bucket = cp.todBuckets.get(bucketKey);
      if (bucket && bucket.count >= 3) {
        avgVol = bucket.sum / bucket.count;
      } else if (cp.rollingCount > 0) {
        avgVol = cp.rollingSum / cp.rollingCount;
      }
    } else if (cp.rollingCount > 0) {
      avgVol = cp.rollingSum / cp.rollingCount;
    }

    const rawRatio = avgVol > 1e-12 ? Math.min(20, v / avgVol) : idx === 0 && v > 0 ? 1 : 0;
    const rounded = Math.round(rawRatio * 100) / 100;
    const isBull = Number.isFinite(c.close) && Number.isFinite(c.open) ? c.close >= c.open : true;
    const rvolColors: RvolColorOptions = {
      surgeColor: config.lineStyles?.surge?.color || config.color || '#F59E0B',
      aboveBullColor: config.lineStyles?.above?.color,
      aboveBearColor: config.lineStyles?.aboveBear?.color,
      belowColor: config.lineStyles?.below?.color,
    };
    const barColor = resolveRvolBarColor(rounded, cp.threshold, isBull, rvolColors);
    const hPt: HistogramPoint = { time: t, value: rounded, color: barColor };
    const bPt: LinePoint = { time: t, value: 1.0 };
    const thPt: LinePoint = { time: t, value: cp.threshold };

    if (commitIntoCheckpoint) {
      if (cp.useTimeOfDay) {
        const bucket = cp.todBuckets.get(bucketKey);
        if (!bucket) {
          const ring = new Float64Array(cp.lookback);
          ring[0] = v;
          cp.todBuckets.set(bucketKey, { ring, head: 1 % cp.lookback, count: 1, sum: v });
        } else if (bucket.count < cp.lookback) {
          bucket.ring[bucket.head] = v;
          bucket.head = (bucket.head + 1) % cp.lookback;
          bucket.count += 1;
          bucket.sum += v;
        } else {
          const evicted = bucket.ring[bucket.head];
          bucket.ring[bucket.head] = v;
          bucket.head = (bucket.head + 1) % cp.lookback;
          bucket.sum += v - evicted;
          if (bucket.head === 0) {
            let exact = 0;
            for (let k = 0; k < cp.lookback; k += 1) exact += bucket.ring[k];
            bucket.sum = exact;
          }
        }
      }
      if (cp.rollingCount < cp.lookback) {
        cp.rollingRing[cp.rollingHead] = v;
        cp.rollingHead = (cp.rollingHead + 1) % cp.lookback;
        cp.rollingCount += 1;
        cp.rollingSum += v;
      } else {
        const evicted = cp.rollingRing[cp.rollingHead];
        cp.rollingRing[cp.rollingHead] = v;
        cp.rollingHead = (cp.rollingHead + 1) % cp.lookback;
        cp.rollingSum += v - evicted;
        if (cp.rollingHead === 0) {
          let exact = 0;
          for (let k = 0; k < cp.lookback; k += 1) exact += cp.rollingRing[k];
          cp.rollingSum = exact;
        }
      }
      cp.histogram.push(hPt);
      cp.baseline.push(bPt);
      cp.thresholdLine.push(thPt);
      return null;
    }

    const nextHist = cp.histogram.slice();
    nextHist.push(hPt);
    const nextBase = cp.baseline.slice();
    nextBase.push(bPt);
    const nextThresh = cp.thresholdLine.slice();
    nextThresh.push(thPt);
    return {
      id: config.id,
      typeId: 'rvol',
      label: `RVOL (${cp.lookback}, ${cp.threshold}x)`,
      pane: 'oscillator',
      lines: [
        { key: 'baseline', color: 'rgba(120, 123, 134, 0.4)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: nextBase },
        { key: 'threshold', color: 'rgba(245, 158, 11, 0.55)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: nextThresh },
      ],
      histograms: [{ key: 'rvol', color: rvolColors.surgeColor || '#F59E0B', data: nextHist }],
    };
  }

  if (cp.kind === 'cmf') {
    if (idx < cp.p - 1 || !Number.isFinite(c.high) || !Number.isFinite(c.low) || !Number.isFinite(c.close)) {
      return null;
    }
    let sumMfv = 0;
    let sumVol = 0;
    for (let j = idx - cp.p + 1; j <= idx; j += 1) {
      const cj = candles[j];
      const v = Number.isFinite(cj.volume) && cj.volume > 0 ? cj.volume : 0;
      sumVol += v;
      if (Number.isFinite(cj.high) && Number.isFinite(cj.low) && Number.isFinite(cj.close)) {
        const range = cj.high - cj.low;
        const mfm = range > 1e-12 ? (cj.close - cj.low - (cj.high - cj.close)) / range : 0;
        sumMfv += mfm * v;
      }
    }
    const cmfVal = sumVol > 1e-12 ? Math.max(-1, Math.min(1, sumMfv / sumVol)) : 0;
    const pt: LinePoint = { time: t, value: cmfVal };
    const uPt: LinePoint = { time: t, value: cp.upperBand };
    const zPt: LinePoint = { time: t, value: 0 };
    const lPt: LinePoint = { time: t, value: cp.lowerBand };
    if (commitIntoCheckpoint) {
      cp.data.push(pt);
      cp.upperLine.push(uPt);
      cp.zeroLine.push(zPt);
      cp.lowerLine.push(lPt);
      return null;
    }
    const nextData = cp.data.slice();
    nextData.push(pt);
    const nextU = cp.upperLine.slice();
    nextU.push(uPt);
    const nextZ = cp.zeroLine.slice();
    nextZ.push(zPt);
    const nextL = cp.lowerLine.slice();
    nextL.push(lPt);
    return {
      id: config.id,
      typeId: 'cmf',
      label: `CMF (${cp.p})`,
      pane: 'oscillator',
      lines: [
        { key: 'main', color: config.color || '#10B981', lineWidth: mainWidth, dashed: mainDashed, lineStyle: mainStyle, isPrimary: true, data: nextData },
        { key: 'ob', color: 'rgba(16, 185, 129, 0.4)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: nextU },
        { key: 'zero', color: 'rgba(120, 123, 134, 0.35)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: nextZ },
        { key: 'os', color: 'rgba(239, 68, 68, 0.4)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: nextL },
      ],
    };
  }

  if (cp.kind === 'ad_line') {
    if (!Number.isFinite(c.high) || !Number.isFinite(c.low) || !Number.isFinite(c.close)) return null;
    const v = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 0;
    const range = c.high - c.low;
    const mfm = range > 1e-12 ? (c.close - c.low - (c.high - c.close)) / range : 0;
    const nextCum = cp.cum + mfm * v;
    const adPt: LinePoint = { time: t, value: nextCum };
    let sigPt: LinePoint | null = null;
    if (cp.smaPeriod >= 2 && cp.adLine.length >= cp.smaPeriod - 1) {
      let s = nextCum;
      for (let j = cp.adLine.length - (cp.smaPeriod - 1); j < cp.adLine.length; j += 1) {
        s += cp.adLine[j].value;
      }
      sigPt = { time: t, value: s / cp.smaPeriod };
    }
    if (commitIntoCheckpoint) {
      cp.cum = nextCum;
      cp.adLine.push(adPt);
      if (sigPt) cp.signal.push(sigPt);
      return null;
    }
    const adSt = config.lineStyles?.ad;
    const sigSt = config.lineStyles?.signal;
    const lines: ComputedIndicatorSeries['lines'] = [];
    if (adSt?.enabled !== false) {
      const lStyle = normalizeLineStyle(adSt?.lineStyle, mainStyle);
      const arr = cp.adLine.slice();
      arr.push(adPt);
      lines.push({
        key: 'main',
        color: adSt?.color || color || '#06B6D4',
        lineWidth: clampLineWidth(adSt?.lineWidth, mainWidth),
        lineStyle: lStyle,
        dashed: lStyle !== 'solid',
        isPrimary: true,
        data: arr,
      });
    }
    if (cp.smaPeriod >= 2 && sigPt && sigSt?.enabled !== false) {
      const lStyle = normalizeLineStyle(sigSt?.lineStyle, 'solid');
      const arr = cp.signal.slice();
      arr.push(sigPt);
      lines.push({
        key: 'signal',
        color: sigSt?.color || '#F59E0B',
        lineWidth: clampLineWidth(sigSt?.lineWidth, 1),
        lineStyle: lStyle,
        dashed: lStyle !== 'solid',
        data: arr,
      });
    }
    return {
      id: config.id,
      typeId: 'ad_line',
      label: cp.smaPeriod >= 2 ? `A/D (${cp.smaPeriod})` : 'A/D',
      pane: 'oscillator',
      lines: ensurePrimaryLine(lines),
    };
  }

  if (cp.kind === 'ao') {
    if (idx < cp.slow - 1) return null;
    let fastSum = 0;
    let slowSum = 0;
    for (let j = idx - cp.slow + 1; j <= idx; j += 1) {
      const hl2 = (candles[j].high + candles[j].low) / 2;
      if (!Number.isFinite(hl2)) return null;
      slowSum += hl2;
      if (j >= idx - cp.fast + 1) fastSum += hl2;
    }
    const val = fastSum / cp.fast - slowSum / cp.slow;
    const aoColors: AoColorOptions = {
      upColor: config.lineStyles?.up?.color || (config.color && config.color !== '#089981' ? config.color : undefined),
      downColor: config.lineStyles?.down?.color,
    };
    const barColor = resolveAoBarColor(val >= cp.prevVal, aoColors);
    const hPt: HistogramPoint = { time: t, value: val, color: barColor };
    const zPt: LinePoint = { time: t, value: 0 };
    if (commitIntoCheckpoint) {
      cp.prevVal = val;
      cp.histogram.push(hPt);
      cp.zero.push(zPt);
      return null;
    }
    const nextHist = cp.histogram.slice();
    nextHist.push(hPt);
    const nextZero = cp.zero.slice();
    nextZero.push(zPt);
    return {
      id: config.id,
      typeId: 'ao',
      label: `AO (${cp.fast}, ${cp.slow})`,
      pane: 'oscillator',
      lines: [
        { key: 'zero', color: 'rgba(120, 123, 134, 0.35)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: nextZero },
      ],
      histograms: [{ key: 'ao', color: aoColors.upColor || '#089981', data: nextHist }],
    };
  }

  if (cp.kind === 'roc') {
    if (idx < cp.p) return null;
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
    const prevVal = getSourceValAt(candles, idx - cp.p, cp.source, cp.haSeries);
    if (!Number.isFinite(valSrc) || !Number.isFinite(prevVal) || Math.abs(prevVal) <= 1e-12) return null;
    const pt: LinePoint = { time: t, value: ((valSrc - prevVal) / prevVal) * 100 };
    const zPt: LinePoint = { time: t, value: 0 };
    if (commitIntoCheckpoint) {
      if (cp.isHeikin) {
        cp.prevHaOpen = nextHaOpen;
        cp.prevHaClose = nextHaClose;
        cp.haSeries?.push(valSrc);
      }
      cp.data.push(pt);
      cp.zeroLine.push(zPt);
      return null;
    }
    const nextData = cp.data.slice();
    nextData.push(pt);
    const nextZ = cp.zeroLine.slice();
    nextZ.push(zPt);
    return {
      id: config.id,
      typeId: 'roc',
      label: `ROC (${cp.p})`,
      pane: 'oscillator',
      lines: [
        { key: 'main', color: config.color || '#3B82F6', lineWidth: mainWidth, dashed: mainDashed, lineStyle: mainStyle, isPrimary: true, data: nextData },
        { key: 'zero', color: 'rgba(120, 123, 134, 0.35)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: nextZ },
      ],
    };
  }

  if (cp.kind === 'bbw' || cp.kind === 'bb_pct_b') {
    if (idx < cp.p - 1) return null;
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
    let sum = valSrc;
    const vals: number[] = new Array(cp.p);
    vals[cp.p - 1] = valSrc;
    for (let k = 0; k < cp.p - 1; k += 1) {
      const vj = getSourceValAt(candles, idx - cp.p + 1 + k, cp.source, cp.haSeries);
      if (!Number.isFinite(vj)) return null;
      vals[k] = vj;
      sum += vj;
    }
    const basis = sum / cp.p;
    let sq = 0;
    for (let k = 0; k < cp.p; k += 1) {
      const d = vals[k] - basis;
      sq += d * d;
    }
    const std = Math.sqrt(Math.max(0, sq / cp.p));
    const upper = basis + cp.stdDev * std;
    const lower = basis - cp.stdDev * std;
    const bw = upper - lower;
    const outVal =
      cp.kind === 'bbw'
        ? Math.abs(basis) > 1e-12
          ? (bw / Math.abs(basis)) * 100
          : 0
        : bw > 1e-12
          ? (valSrc - lower) / bw
          : 0.5;
    const pt: LinePoint = { time: t, value: outVal };
    if (commitIntoCheckpoint) {
      if (cp.isHeikin) {
        cp.prevHaOpen = nextHaOpen;
        cp.prevHaClose = nextHaClose;
        cp.haSeries?.push(valSrc);
      }
      cp.data.push(pt);
      if (cp.kind === 'bb_pct_b') {
        cp.obLine?.push({ time: t, value: 1 });
        cp.midLine?.push({ time: t, value: 0.5 });
        cp.osLine?.push({ time: t, value: 0 });
      }
      return null;
    }
    const nextData = cp.data.slice();
    nextData.push(pt);
    const lines: ComputedIndicatorSeries['lines'] = [
      {
        key: 'main',
        color: config.color || (cp.kind === 'bbw' ? '#8B5CF6' : '#EC4899'),
        lineWidth: mainWidth,
        dashed: mainDashed,
        lineStyle: mainStyle,
        isPrimary: true,
        data: nextData,
      },
    ];
    if (cp.kind === 'bb_pct_b' && cp.obLine && cp.midLine && cp.osLine) {
      const nOb = cp.obLine.slice();
      nOb.push({ time: t, value: 1 });
      const nMid = cp.midLine.slice();
      nMid.push({ time: t, value: 0.5 });
      const nOs = cp.osLine.slice();
      nOs.push({ time: t, value: 0 });
      lines.push(
        { key: 'ob', color: 'rgba(239, 68, 68, 0.4)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: nOb },
        { key: 'mid', color: 'rgba(120, 123, 134, 0.35)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: nMid },
        { key: 'os', color: 'rgba(16, 185, 129, 0.4)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: nOs },
      );
    }
    return {
      id: config.id,
      typeId: cp.kind,
      label: cp.kind === 'bbw' ? `BBW (${cp.p}, ${cp.stdDev})` : `%B (${cp.p}, ${cp.stdDev})`,
      pane: 'oscillator',
      lines,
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
    // Bail out of incremental checkpoint if ATR collapsed to 0 (upper === lower -> ambiguous trend)
    if (lastLVal === lastUVal) return null;
    const trend: 1 | -1 = lastStVal === lastLVal ? 1 : -1;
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

  if (typeId === 'ema_ribbon') {
    const p1 = Math.max(0, Math.min(500, Math.round(config.params?.ema1 ?? 9)));
    const p2 = Math.max(0, Math.min(500, Math.round(config.params?.ema2 ?? 20)));
    const p3 = Math.max(0, Math.min(500, Math.round(config.params?.ema3 ?? 50)));
    const p4 = Math.max(0, Math.min(500, Math.round(config.params?.ema4 ?? 200)));
    const periodByKey: Record<string, number> = { ema1: p1, ema2: p2, ema3: p3, ema4: p4 };
    if (fullResult.lines.length === 0) return null;
    // Require every active slot to have warmed up through at least cpIdx (so incremental update applies to all slots)
    const { prevHaOpen, prevHaClose } = computeSourceThrough(cpIdx);
    const slots: Extract<WindowedCheckpoint, { kind: 'ema_ribbon' }>['slots'] = [];
    for (const line of fullResult.lines) {
      const p = periodByKey[line.key] ?? 0;
      if (p < 1 || line.data.length < 2 || n - 1 < p) return null;
      const baseData = line.data.slice(0, -1);
      const lastPrev = baseData[baseData.length - 1];
      if (!lastPrev || !Number.isFinite(lastPrev.value)) return null;
      slots.push({
        key: line.key,
        period: p,
        k: 2 / (p + 1),
        color: line.color,
        lineWidth: line.lineWidth,
        lineStyle: line.lineStyle ?? 'solid',
        isPrimary: Boolean(line.isPrimary),
        ema: lastPrev.value,
        data: baseData,
      });
    }
    return {
      kind: 'ema_ribbon',
      source,
      isHeikin,
      prevHaOpen,
      prevHaClose,
      label: fullResult.label,
      slots,
    };
  }

  if (typeId === 'psar') {
    const start = Math.max(0.001, Math.min(0.5, Number(config.params?.start ?? 0.02)));
    const inc = Math.max(0.001, Math.min(0.5, Number(config.params?.increment ?? 0.02)));
    const maxAf = Math.max(start, Math.min(1, Number(config.params?.maximum ?? 0.2)));
    const sarLine = fullResult.lines[0]?.data;
    if (!sarLine || sarLine.length < 3 || n < 4) return null;
    // Replay state through cpIdx to capture exact (isBull, ep, currSar, af)
    let isBull = candles[1].close >= candles[0].close;
    let ep = isBull ? Math.max(candles[0].high, candles[1].high) : Math.min(candles[0].low, candles[1].low);
    let currSar = isBull ? Math.min(candles[0].low, candles[1].low) : Math.max(candles[0].high, candles[1].high);
    let af = start;
    for (let i = 2; i <= cpIdx; i += 1) {
      const prev1 = candles[i - 1];
      const prev2 = candles[i - 2];
      const cur = candles[i];
      if (
        !Number.isFinite(cur.high) ||
        !Number.isFinite(cur.low) ||
        !Number.isFinite(prev1.high) ||
        !Number.isFinite(prev1.low) ||
        !Number.isFinite(prev2.high) ||
        !Number.isFinite(prev2.low)
      ) {
        return null;
      }
      let nextSar = currSar + af * (ep - currSar);
      if (isBull) {
        nextSar = Math.min(nextSar, prev1.low, prev2.low);
        if (cur.low < nextSar) {
          isBull = false;
          nextSar = Math.max(ep, prev1.high, cur.high);
          ep = cur.low;
          af = start;
        } else if (cur.high > ep) {
          ep = cur.high;
          af = Math.min(maxAf, af + inc);
        }
      } else {
        nextSar = Math.max(nextSar, prev1.high, prev2.high);
        if (cur.high > nextSar) {
          isBull = true;
          nextSar = Math.min(ep, prev1.low, cur.low);
          ep = cur.high;
          af = start;
        } else if (cur.low < ep) {
          ep = cur.low;
          af = Math.min(maxAf, af + inc);
        }
      }
      currSar = nextSar;
    }
    return {
      kind: 'psar',
      start,
      increment: inc,
      maximum: maxAf,
      isBull,
      ep,
      currSar,
      af,
      sar: sarLine.slice(0, -1),
    };
  }

  if (typeId === 'adx') {
    const diLen = Math.max(2, Math.min(100, Math.round(config.params?.diLength ?? 14)));
    const adxSmooth = Math.max(2, Math.min(100, Math.round(config.params?.adxSmoothing ?? 14)));
    const trendLvl = Math.max(5, Math.min(80, Number(config.params?.trendLevel ?? 25)));
    if (n < diLen + adxSmooth + 2) return null;
    let smTr = 0;
    let smPlus = 0;
    let smMinus = 0;
    const dxVals: number[] = [];
    for (let i = 1; i <= cpIdx; i += 1) {
      const cur = candles[i];
      const prev = candles[i - 1];
      if (
        !Number.isFinite(cur.high) ||
        !Number.isFinite(cur.low) ||
        !Number.isFinite(prev.high) ||
        !Number.isFinite(prev.low) ||
        !Number.isFinite(prev.close)
      ) {
        return null;
      }
      const tr = Math.max(cur.high - cur.low, Math.abs(cur.high - prev.close), Math.abs(cur.low - prev.close));
      const upMove = cur.high - prev.high;
      const downMove = prev.low - cur.low;
      const plusDm = upMove > downMove && upMove > 0 ? upMove : 0;
      const minusDm = downMove > upMove && downMove > 0 ? downMove : 0;
      if (i <= diLen) {
        smTr += tr;
        smPlus += plusDm;
        smMinus += minusDm;
        if (i < diLen) continue;
      } else {
        smTr = smTr - smTr / diLen + tr;
        smPlus = smPlus - smPlus / diLen + plusDm;
        smMinus = smMinus - smMinus / diLen + minusDm;
      }
      const pdi = smTr > 0 ? (100 * smPlus) / smTr : 0;
      const mdi = smTr > 0 ? (100 * smMinus) / smTr : 0;
      const sum = pdi + mdi;
      dxVals.push(sum > 0 ? (100 * Math.abs(pdi - mdi)) / sum : 0);
    }
    if (dxVals.length < adxSmooth) return null;
    let sumDx = 0;
    for (let i = 0; i < adxSmooth; i += 1) sumDx += dxVals[i];
    let prevAdx = sumDx / adxSmooth;
    for (let i = adxSmooth; i < dxVals.length; i += 1) {
      prevAdx = (prevAdx * (adxSmooth - 1) + dxVals[i]) / adxSmooth;
    }
    const baseRes = calculateAdxSeries(candles.slice(0, cpIdx + 1), diLen, adxSmooth);
    if (baseRes.adx.length === 0) return null;
    return {
      kind: 'adx',
      diLen,
      adxSmooth,
      trendLvl,
      smTr,
      smPlus,
      smMinus,
      prevAdx,
      adx: baseRes.adx,
      plusDi: baseRes.plusDi,
      minusDi: baseRes.minusDi,
      guide: baseRes.adx.map((pt) => ({ time: pt.time, value: trendLvl })),
    };
  }

  if (typeId === 'stoch') {
    const kP = Math.max(2, Math.min(200, Math.round(config.params?.kPeriod ?? 14)));
    const smoothK = Math.max(1, Math.min(50, Math.round(config.params?.smoothK ?? 3)));
    const dP = Math.max(1, Math.min(50, Math.round(config.params?.dPeriod ?? 3)));
    const ob = Math.max(50, Math.min(99, Number(config.params?.overbought ?? 80)));
    const os = Math.max(1, Math.min(50, Number(config.params?.oversold ?? 20)));
    if (cpIdx < kP + smoothK + dP) return null;
    const baseSlice = candles.slice(0, cpIdx + 1);
    const baseRes = calculateStochasticSeries(baseSlice, kP, smoothK, dP);
    if (baseRes.k.length < dP || baseRes.d.length < 1) return null;
    const rawKRing: number[] = [];
    for (let i = Math.max(kP - 1, cpIdx - smoothK + 1); i <= cpIdx; i += 1) {
      let hi = -Infinity;
      let lo = Infinity;
      for (let j = i - kP + 1; j <= i; j += 1) {
        if (candles[j].high > hi) hi = candles[j].high;
        if (candles[j].low < lo) lo = candles[j].low;
      }
      const denom = hi - lo;
      rawKRing.push(Math.max(0, Math.min(100, denom > 0 ? ((candles[i].close - lo) / denom) * 100 : 50)));
    }
    if (rawKRing.length < smoothK) return null;
    const kRing = baseRes.k.slice(-dP).map((pt) => pt.value);
    return {
      kind: 'stoch',
      kP,
      smoothK,
      dP,
      ob,
      os,
      rawKRing,
      kRing,
      k: baseRes.k,
      d: baseRes.d,
      obLine: baseRes.k.map((pt) => ({ time: pt.time, value: ob })),
      osLine: baseRes.k.map((pt) => ({ time: pt.time, value: os })),
    };
  }

  if (typeId === 'stoch_rsi') {
    const rsiP = Math.max(2, Math.min(200, Math.round(config.params?.rsiPeriod ?? 14)));
    const stochP = Math.max(2, Math.min(200, Math.round(config.params?.stochPeriod ?? 14)));
    const smoothK = Math.max(1, Math.min(50, Math.round(config.params?.smoothK ?? 3)));
    const smoothD = Math.max(1, Math.min(50, Math.round(config.params?.smoothD ?? 3)));
    const ob = Math.max(50, Math.min(99, Number(config.params?.overbought ?? 80)));
    const os = Math.max(1, Math.min(50, Number(config.params?.oversold ?? 20)));
    if (cpIdx < rsiP + stochP + smoothK + smoothD + 1) return null;
    const { pts, prevHaOpen, prevHaClose } = computeSourceThrough(cpIdx);
    let gains = 0;
    let losses = 0;
    for (let i = 1; i <= rsiP; i += 1) {
      const diff = pts[i].close - pts[i - 1].close;
      if (!Number.isFinite(diff)) return null;
      if (diff > 0) gains += diff;
      else losses -= diff;
    }
    let avgGain = gains / rsiP;
    let avgLoss = losses / rsiP;
    const rsiAll: number[] = [avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss)];
    for (let i = rsiP + 1; i <= cpIdx; i += 1) {
      const diff = pts[i].close - pts[i - 1].close;
      if (!Number.isFinite(diff)) return null;
      avgGain = (avgGain * (rsiP - 1) + (diff > 0 ? diff : 0)) / rsiP;
      avgLoss = (avgLoss * (rsiP - 1) + (diff < 0 ? -diff : 0)) / rsiP;
      rsiAll.push(avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss));
    }
    if (rsiAll.length < stochP + smoothK + smoothD) return null;
    const baseRes = calculateStochRsiSeries(pts, rsiP, stochP, smoothK, smoothD);
    if (baseRes.k.length < smoothD || baseRes.d.length < 1) return null;
    const rawKRing: number[] = [];
    for (let i = rsiAll.length - smoothK; i < rsiAll.length; i += 1) {
      let hi = -Infinity;
      let lo = Infinity;
      for (let j = i - stochP + 1; j <= i; j += 1) {
        if (rsiAll[j] > hi) hi = rsiAll[j];
        if (rsiAll[j] < lo) lo = rsiAll[j];
      }
      const denom = hi - lo;
      rawKRing.push(Math.max(0, Math.min(100, denom > 0 ? ((rsiAll[i] - lo) / denom) * 100 : 50)));
    }
    return {
      kind: 'stoch_rsi',
      rsiP,
      stochP,
      smoothK,
      smoothD,
      ob,
      os,
      source,
      isHeikin,
      prevHaOpen,
      prevHaClose,
      prevCloseVal: pts[cpIdx].close,
      avgGain,
      avgLoss,
      rsiTail: rsiAll.slice(-stochP),
      rawKRing,
      kRing: baseRes.k.slice(-smoothD).map((pt) => pt.value),
      k: baseRes.k,
      d: baseRes.d,
      obLine: baseRes.k.map((pt) => ({ time: pt.time, value: ob })),
      osLine: baseRes.k.map((pt) => ({ time: pt.time, value: os })),
    };
  }

  if (typeId === 'ichimoku') {
    const convP = Math.max(2, Math.min(120, Math.round(config.params?.conversionPeriods ?? 9)));
    const baseP = Math.max(2, Math.min(200, Math.round(config.params?.basePeriods ?? 26)));
    const span2P = Math.max(2, Math.min(300, Math.round(config.params?.laggingSpan2Periods ?? 52)));
    const disp = Math.max(1, Math.min(120, Math.round(config.params?.displacement ?? 26)));
    const minNeeded = Math.max(convP, baseP, span2P, disp) + 2;
    if (n < minNeeded) return null;
    let stepSec = 60;
    const diffs: number[] = [];
    for (let i = Math.max(1, n - 25); i < n; i += 1) {
      const d = Math.round((candles[i].openTimeMs - candles[i - 1].openTimeMs) / 1000);
      if (d > 0) diffs.push(d);
    }
    if (diffs.length > 0) {
      diffs.sort((a, b) => a - b);
      stepSec = diffs[Math.floor(diffs.length / 2)];
    }
    const baseRes = calculateIchimokuSeries(candles.slice(0, cpIdx + 1), convP, baseP, span2P, disp);
    if (baseRes.tenkan.length === 0 || baseRes.spanB.length === 0 || baseRes.chikou.length === 0) {
      return null;
    }
    return {
      kind: 'ichimoku',
      convP,
      baseP,
      span2P,
      disp,
      stepSec,
      tenkan: baseRes.tenkan,
      kijun: baseRes.kijun,
      spanA: baseRes.spanA,
      spanB: baseRes.spanB,
      chikou: baseRes.chikou,
    };
  }

  if (typeId === 'wma') {
    const p = Math.max(1, Math.min(500, Math.floor(config.params?.period ?? 20)));
    if (n < Math.max(4, p + 1)) return null;
    const baseLine = fullResult.lines[0]?.data;
    if (!baseLine || baseLine.length !== n - p + 1) return null;
    const { haSeries, prevHaOpen, prevHaClose } = computeSourceThrough(cpIdx);
    return {
      kind: 'wma',
      p,
      source,
      isHeikin,
      ...(isHeikin ? { haSeries } : {}),
      prevHaOpen,
      prevHaClose,
      data: baseLine.slice(0, -1),
    };
  }

  if (typeId === 'hma') {
    const p = Math.max(2, Math.min(500, Math.floor(config.params?.period ?? 9)));
    const half = Math.max(1, Math.floor(p / 2));
    const sqrtP = Math.max(1, Math.floor(Math.sqrt(p)));
    if (cpIdx < p + sqrtP) return null;
    const baseLine = fullResult.lines[0]?.data;
    if (!baseLine || baseLine.length < 2) return null;
    const { pts, haSeries, prevHaOpen, prevHaClose } = computeSourceThrough(cpIdx);
    const wHalf = calculateWmaPoints(pts, half);
    const wFull = calculateWmaPoints(pts, p);
    if (wFull.length < sqrtP) return null;
    const halfByTime = new Map<number, number>();
    for (let i = 0; i < wHalf.length; i += 1) halfByTime.set(Number(wHalf[i].time), wHalf[i].value);
    const diffTail: number[] = [];
    for (let i = Math.max(0, wFull.length - sqrtP); i < wFull.length; i += 1) {
      const hv = halfByTime.get(Number(wFull[i].time));
      if (hv === undefined) return null;
      diffTail.push(2 * hv - wFull[i].value);
    }
    if (diffTail.length < sqrtP) return null;
    return {
      kind: 'hma',
      p,
      half,
      sqrtP,
      source,
      isHeikin,
      ...(isHeikin ? { haSeries } : {}),
      prevHaOpen,
      prevHaClose,
      diffTail,
      data: baseLine.slice(0, -1),
    };
  }

  if (typeId === 'dema') {
    const p = Math.max(1, Math.min(500, Math.floor(config.params?.period ?? 20)));
    if (n < Math.max(4, p * 2 + 1)) return null;
    const baseLine = fullResult.lines[0]?.data;
    if (!baseLine || baseLine.length < 2) return null;
    const { pts, prevHaOpen, prevHaClose } = computeSourceThrough(cpIdx);
    const e1 = calculateEmaPoints(pts, p);
    if (e1.length < p) return null;
    const e1Candles: CandleClosePoint[] = e1.map((pt) => ({
      openTimeMs: Number(pt.time) * 1000,
      close: pt.value,
    }));
    const e2 = calculateEmaPoints(e1Candles, p);
    if (e2.length === 0) return null;
    return {
      kind: 'dema',
      p,
      k: 2 / (p + 1),
      source,
      isHeikin,
      prevHaOpen,
      prevHaClose,
      ema1: e1[e1.length - 1].value,
      ema2: e2[e2.length - 1].value,
      data: baseLine.slice(0, -1),
    };
  }

  if (typeId === 'keltner') {
    const p = Math.max(1, Math.min(500, Math.floor(config.params?.period ?? 20)));
    const ap = Math.max(1, Math.min(200, Math.floor(config.params?.atrPeriod ?? 10)));
    const mult = Math.max(0.1, Math.min(20, Number(config.params?.multiplier ?? 2)));
    const useEma = (config.params?.useEma ?? 1) !== 0;
    if (n < Math.max(4, p + 1, ap + 1)) return null;
    const cpCandle = candles[cpIdx];
    if (!Number.isFinite(cpCandle.high) || !Number.isFinite(cpCandle.low) || !Number.isFinite(cpCandle.close)) {
      return null;
    }
    const { pts, haSeries, prevHaOpen, prevHaClose } = computeSourceThrough(cpIdx);
    const baseSlice = candles.slice(0, cpIdx + 1);
    const baseRes = calculateKeltnerChannels(baseSlice, pts, p, ap, mult, useEma);
    const atrCp = calculateAtrPoints(baseSlice, ap);
    if (
      baseRes.basis.length === 0 ||
      atrCp.length === 0 ||
      Number(baseRes.basis[baseRes.basis.length - 1].time) !== Number(toUtcSec(cpCandle.openTimeMs))
    ) {
      return null;
    }
    return {
      kind: 'keltner',
      p,
      ap,
      mult,
      useEma,
      k: 2 / (p + 1),
      source,
      isHeikin,
      ...(isHeikin ? { haSeries } : {}),
      prevHaOpen,
      prevHaClose,
      basisEma: baseRes.basis[baseRes.basis.length - 1].value,
      atr: atrCp[atrCp.length - 1].value,
      prevClose: cpCandle.close,
      upper: baseRes.upper,
      basis: baseRes.basis,
      lower: baseRes.lower,
    };
  }

  if (typeId === 'donchian') {
    const p = Math.max(2, Math.min(500, Math.floor(config.params?.period ?? 20)));
    if (n < Math.max(4, p + 1)) return null;
    const baseRes = calculateDonchianChannels(candles.slice(0, cpIdx + 1), p);
    if (
      baseRes.basis.length === 0 ||
      Number(baseRes.basis[baseRes.basis.length - 1].time) !== Number(toUtcSec(candles[cpIdx].openTimeMs))
    ) {
      return null;
    }
    return {
      kind: 'donchian',
      p,
      upper: baseRes.upper,
      basis: baseRes.basis,
      lower: baseRes.lower,
    };
  }

  if (typeId === 'chandelier') {
    const p = Math.max(1, Math.min(200, Math.floor(config.params?.period ?? 22)));
    const mult = Math.max(0.1, Math.min(20, Number(config.params?.multiplier ?? 3)));
    const useClose = (config.params?.useClose ?? 1) !== 0;
    if (n < Math.max(4, p + 1)) return null;
    const cpCandle = candles[cpIdx];
    if (!Number.isFinite(cpCandle.high) || !Number.isFinite(cpCandle.low) || !Number.isFinite(cpCandle.close)) {
      return null;
    }
    const baseSlice = candles.slice(0, cpIdx + 1);
    const baseRes = calculateChandelierExit(baseSlice, p, mult, useClose);
    const atrCp = calculateAtrPoints(baseSlice, p);
    if (
      baseRes.main.length === 0 ||
      atrCp.length === 0 ||
      baseRes.trend.length === 0 ||
      Number(baseRes.main[baseRes.main.length - 1].time) !== Number(toUtcSec(cpCandle.openTimeMs))
    ) {
      return null;
    }
    return {
      kind: 'chandelier',
      p,
      mult,
      useClose,
      atr: atrCp[atrCp.length - 1].value,
      prevClose: cpCandle.close,
      prevLong: baseRes.longStop[baseRes.longStop.length - 1].value,
      prevShort: baseRes.shortStop[baseRes.shortStop.length - 1].value,
      prevDir: baseRes.trend[baseRes.trend.length - 1].value,
      main: baseRes.main,
      longStop: baseRes.longStop,
      shortStop: baseRes.shortStop,
    };
  }

  if (typeId === 'ttm_squeeze') {
    const bbL = Math.max(2, Math.min(200, Math.floor(config.params?.bbLength ?? 20)));
    const bbM = Math.max(0.1, Math.min(10, Number(config.params?.bbMult ?? 2)));
    const kcL = Math.max(2, Math.min(200, Math.floor(config.params?.kcLength ?? 20)));
    const kcM = Math.max(0.1, Math.min(10, Number(config.params?.kcMult ?? 1.5)));
    if (cpIdx < Math.max(bbL, kcL * 2)) return null;
    const baseSlice = candles.slice(0, cpIdx + 1);
    const baseRes = calculateTtmSqueeze(baseSlice, bbL, bbM, kcL, kcM);
    if (
      baseRes.histogram.length === 0 ||
      Number(baseRes.histogram[baseRes.histogram.length - 1].time) !== Number(toUtcSec(candles[cpIdx].openTimeMs))
    ) {
      return null;
    }
    const deltaTail: number[] = [];
    for (let i = cpIdx - kcL + 1; i <= cpIdx; i += 1) {
      let kcSum = 0;
      let hh = -Infinity;
      let ll = Infinity;
      for (let j = i - kcL + 1; j <= i; j += 1) {
        const cj = candles[j];
        if (!Number.isFinite(cj.close) || !Number.isFinite(cj.high) || !Number.isFinite(cj.low)) return null;
        kcSum += cj.close;
        if (cj.high > hh) hh = cj.high;
        if (cj.low < ll) ll = cj.low;
      }
      deltaTail.push(candles[i].close - ((hh + ll) / 2 + kcSum / kcL) / 2);
    }
    return {
      kind: 'ttm_squeeze',
      bbL,
      bbM,
      kcL,
      kcM,
      deltaTail,
      prevMom: baseRes.histogram[baseRes.histogram.length - 1].value,
      histogram: baseRes.histogram,
      zero: baseRes.histogram.map((pt) => ({ time: pt.time, value: 0 })),
      sqzOn: baseRes.sqzOn,
      sqzOff: baseRes.sqzOff,
      sqzNo: baseRes.sqzNo,
    };
  }

  if (typeId === 'mfi') {
    const p = Math.max(2, Math.min(200, Math.floor(config.params?.period ?? 14)));
    const ob = Math.max(50, Math.min(99, Number(config.params?.overbought ?? 80)));
    const os = Math.max(1, Math.min(50, Number(config.params?.oversold ?? 20)));
    if (cpIdx < p + 1) return null;
    const baseRes = calculateMfiPoints(candles.slice(0, cpIdx + 1), p);
    if (
      baseRes.length === 0 ||
      Number(baseRes[baseRes.length - 1].time) !== Number(toUtcSec(candles[cpIdx].openTimeMs))
    ) {
      return null;
    }
    const posTail: number[] = [];
    const negTail: number[] = [];
    for (let i = cpIdx - p + 1; i <= cpIdx; i += 1) {
      const tp = (candles[i].high + candles[i].low + candles[i].close) / 3;
      const pTp = (candles[i - 1].high + candles[i - 1].low + candles[i - 1].close) / 3;
      if (!Number.isFinite(tp) || !Number.isFinite(pTp)) return null;
      const vol = Number.isFinite(candles[i].volume) && candles[i].volume > 0 ? candles[i].volume : 0;
      const rmf = tp * vol;
      posTail.push(tp > pTp ? rmf : 0);
      negTail.push(tp < pTp ? rmf : 0);
    }
    const prevTp = (candles[cpIdx].high + candles[cpIdx].low + candles[cpIdx].close) / 3;
    if (!Number.isFinite(prevTp)) return null;
    return {
      kind: 'mfi',
      p,
      ob,
      os,
      prevTp,
      posTail,
      negTail,
      data: baseRes,
      obLine: baseRes.map((pt) => ({ time: pt.time, value: ob })),
      osLine: baseRes.map((pt) => ({ time: pt.time, value: os })),
    };
  }

  if (typeId === 'obv') {
    const smaPeriod = Math.max(0, Math.min(200, Math.floor(config.params?.smaPeriod ?? 20)));
    if (cpIdx < Math.max(2, smaPeriod)) return null;
    const baseRes = calculateObvSeries(candles.slice(0, cpIdx + 1), smaPeriod);
    if (
      baseRes.obv.length === 0 ||
      Number(baseRes.obv[baseRes.obv.length - 1].time) !== Number(toUtcSec(candles[cpIdx].openTimeMs))
    ) {
      return null;
    }
    const prevClose = candles[cpIdx].close;
    if (!Number.isFinite(prevClose)) return null;
    return {
      kind: 'obv',
      smaPeriod,
      cum: baseRes.obv[baseRes.obv.length - 1].value,
      prevClose,
      obv: baseRes.obv,
      signal: baseRes.signal,
    };
  }

  if (typeId === 'cci') {
    const p = Math.max(2, Math.min(500, Math.floor(config.params?.period ?? 20)));
    const upperBand = Number.isFinite(config.params?.upperBand) ? Number(config.params!.upperBand) : 100;
    const lowerBand = Number.isFinite(config.params?.lowerBand) ? Number(config.params!.lowerBand) : -100;
    if (n < Math.max(4, p + 1)) return null;
    const cciSource = config.source ?? 'hlc3';
    const cciIsHeikin = isHeikinSource(cciSource);
    let pts: CandleClosePoint[];
    let haSeries: number[] | undefined;
    let prevHaOpen = 0;
    let prevHaClose = 0;
    if (cciIsHeikin) {
      pts = new Array(cpIdx + 1);
      haSeries = new Array(cpIdx + 1);
      for (let i = 0; i <= cpIdx; i += 1) {
        const ha = extractHaValueAt(candles[i], i, cciSource, prevHaOpen, prevHaClose);
        prevHaOpen = ha.haOpen;
        prevHaClose = ha.haClose;
        haSeries[i] = ha.val;
        pts[i] = { openTimeMs: candles[i].openTimeMs, close: ha.val };
      }
    } else {
      pts = new Array(cpIdx + 1);
      for (let i = 0; i <= cpIdx; i += 1) {
        pts[i] = { openTimeMs: candles[i].openTimeMs, close: getPriceBySource(candles[i], cciSource) };
      }
    }
    const baseRes = calculateCciPoints(pts, p);
    if (
      baseRes.length === 0 ||
      Number(baseRes[baseRes.length - 1].time) !== Number(toUtcSec(candles[cpIdx].openTimeMs))
    ) {
      return null;
    }
    return {
      kind: 'cci',
      p,
      source: cciSource,
      isHeikin: cciIsHeikin,
      ...(cciIsHeikin ? { haSeries } : {}),
      prevHaOpen,
      prevHaClose,
      upperBand,
      lowerBand,
      data: baseRes,
      upperLine: baseRes.map((pt) => ({ time: pt.time, value: upperBand })),
      zeroLine: baseRes.map((pt) => ({ time: pt.time, value: 0 })),
      lowerLine: baseRes.map((pt) => ({ time: pt.time, value: lowerBand })),
    };
  }

  if (typeId === 'williams_r') {
    const p = Math.max(2, Math.min(500, Math.floor(config.params?.period ?? 14)));
    const ob = Number.isFinite(config.params?.overbought) ? Number(config.params!.overbought) : -20;
    const os = Number.isFinite(config.params?.oversold) ? Number(config.params!.oversold) : -80;
    if (n < Math.max(4, p + 1)) return null;
    const baseRes = calculateWilliamsRPoints(candles.slice(0, cpIdx + 1), p);
    if (
      baseRes.length === 0 ||
      Number(baseRes[baseRes.length - 1].time) !== Number(toUtcSec(candles[cpIdx].openTimeMs))
    ) {
      return null;
    }
    return {
      kind: 'williams_r',
      p,
      ob,
      os,
      data: baseRes,
      obLine: baseRes.map((pt) => ({ time: pt.time, value: ob })),
      osLine: baseRes.map((pt) => ({ time: pt.time, value: os })),
    };
  }

  if (typeId === 'rvol') {
    const lookback = Math.max(2, Math.min(200, Math.floor(config.params?.lookback ?? 20)));
    const threshold = Math.max(1.1, Math.min(10, Number(config.params?.threshold ?? 2)));
    const useTimeOfDay = (config.params?.useTimeOfDay ?? 1) !== 0;
    const rvolColors: RvolColorOptions = {
      surgeColor: config.lineStyles?.surge?.color || config.color || '#F59E0B',
      aboveBullColor: config.lineStyles?.above?.color,
      aboveBearColor: config.lineStyles?.aboveBear?.color,
      belowColor: config.lineStyles?.below?.color,
    };
    const baseRes = calculateRvolSeries(candles.slice(0, cpIdx + 1), lookback, threshold, useTimeOfDay, rvolColors);
    if (
      baseRes.histogram.length === 0 ||
      Number(baseRes.histogram[baseRes.histogram.length - 1].time) !== Number(toUtcSec(candles[cpIdx].openTimeMs))
    ) {
      return null;
    }
    const rollingRing = new Float64Array(lookback);
    let rollingHead = 0;
    let rollingCount = 0;
    let rollingSum = 0;
    const todBuckets = new Map<number, { ring: Float64Array; head: number; count: number; sum: number }>();
    for (let i = 0; i <= cpIdx; i += 1) {
      const ci = candles[i];
      const v = Number.isFinite(ci.volume) && ci.volume > 0 ? ci.volume : 0;
      if (useTimeOfDay) {
        const modMs = ((ci.openTimeMs % 86_400_000) + 86_400_000) % 86_400_000;
        const bk = Math.floor(modMs / 60_000);
        const b = todBuckets.get(bk);
        if (!b) {
          const ring = new Float64Array(lookback);
          ring[0] = v;
          todBuckets.set(bk, { ring, head: 1 % lookback, count: 1, sum: v });
        } else if (b.count < lookback) {
          b.ring[b.head] = v;
          b.head = (b.head + 1) % lookback;
          b.count += 1;
          b.sum += v;
        } else {
          const ev = b.ring[b.head];
          b.ring[b.head] = v;
          b.head = (b.head + 1) % lookback;
          b.sum += v - ev;
        }
      }
      if (rollingCount < lookback) {
        rollingRing[rollingHead] = v;
        rollingHead = (rollingHead + 1) % lookback;
        rollingCount += 1;
        rollingSum += v;
      } else {
        const ev = rollingRing[rollingHead];
        rollingRing[rollingHead] = v;
        rollingHead = (rollingHead + 1) % lookback;
        rollingSum += v - ev;
      }
    }
    return {
      kind: 'rvol',
      lookback,
      threshold,
      useTimeOfDay,
      rollingRing,
      rollingHead,
      rollingCount,
      rollingSum,
      todBuckets,
      histogram: baseRes.histogram,
      baseline: baseRes.baseline,
      thresholdLine: baseRes.thresholdLine,
    };
  }

  if (typeId === 'cmf') {
    const p = Math.max(2, Math.min(500, Math.floor(config.params?.period ?? 20)));
    const upperBand = Number.isFinite(config.params?.upperBand) ? Number(config.params!.upperBand) : 0.1;
    const lowerBand = Number.isFinite(config.params?.lowerBand) ? Number(config.params!.lowerBand) : -0.1;
    if (n < Math.max(4, p + 1)) return null;
    const baseRes = calculateCmfPoints(candles.slice(0, cpIdx + 1), p);
    if (
      baseRes.length === 0 ||
      Number(baseRes[baseRes.length - 1].time) !== Number(toUtcSec(candles[cpIdx].openTimeMs))
    ) {
      return null;
    }
    return {
      kind: 'cmf',
      p,
      upperBand,
      lowerBand,
      data: baseRes,
      upperLine: baseRes.map((pt) => ({ time: pt.time, value: upperBand })),
      zeroLine: baseRes.map((pt) => ({ time: pt.time, value: 0 })),
      lowerLine: baseRes.map((pt) => ({ time: pt.time, value: lowerBand })),
    };
  }

  if (typeId === 'ad_line') {
    const smaPeriod = Math.max(0, Math.min(200, Math.floor(config.params?.smaPeriod ?? 20)));
    if (cpIdx < Math.max(2, smaPeriod)) return null;
    const baseRes = calculateAdLineSeries(candles.slice(0, cpIdx + 1), smaPeriod);
    if (
      baseRes.adLine.length === 0 ||
      Number(baseRes.adLine[baseRes.adLine.length - 1].time) !== Number(toUtcSec(candles[cpIdx].openTimeMs))
    ) {
      return null;
    }
    return {
      kind: 'ad_line',
      smaPeriod,
      cum: baseRes.adLine[baseRes.adLine.length - 1].value,
      adLine: baseRes.adLine,
      signal: baseRes.signal,
    };
  }

  if (typeId === 'ao') {
    const fast = Math.max(1, Math.min(200, Math.floor(config.params?.fastPeriod ?? 5)));
    const slow = Math.max(fast + 1, Math.min(500, Math.floor(config.params?.slowPeriod ?? 34)));
    if (cpIdx < slow + 1) return null;
    const aoColors: AoColorOptions = {
      upColor: config.lineStyles?.up?.color || (config.color && config.color !== '#089981' ? config.color : undefined),
      downColor: config.lineStyles?.down?.color,
    };
    const baseRes = calculateAwesomeOscillator(candles.slice(0, cpIdx + 1), fast, slow, aoColors);
    if (
      baseRes.histogram.length === 0 ||
      Number(baseRes.histogram[baseRes.histogram.length - 1].time) !== Number(toUtcSec(candles[cpIdx].openTimeMs))
    ) {
      return null;
    }
    return {
      kind: 'ao',
      fast,
      slow,
      prevVal: baseRes.histogram[baseRes.histogram.length - 1].value,
      histogram: baseRes.histogram,
      zero: baseRes.zero,
    };
  }

  if (typeId === 'roc') {
    const p = Math.max(1, Math.min(500, Math.floor(config.params?.period ?? 9)));
    if (n < Math.max(4, p + 2)) return null;
    const { pts, haSeries, prevHaOpen, prevHaClose } = computeSourceThrough(cpIdx);
    const baseRes = calculateRocPoints(pts, p);
    if (
      baseRes.length === 0 ||
      Number(baseRes[baseRes.length - 1].time) !== Number(toUtcSec(candles[cpIdx].openTimeMs))
    ) {
      return null;
    }
    return {
      kind: 'roc',
      p,
      source,
      isHeikin,
      ...(isHeikin ? { haSeries } : {}),
      prevHaOpen,
      prevHaClose,
      data: baseRes,
      zeroLine: baseRes.map((pt) => ({ time: pt.time, value: 0 })),
    };
  }

  if (typeId === 'bbw' || typeId === 'bb_pct_b') {
    const p = Math.max(2, Math.min(500, Math.floor(config.params?.period ?? 20)));
    const stdDev = Math.max(0.1, Math.min(10, Number(config.params?.stdDev ?? 2)));
    if (n < Math.max(4, p + 1)) return null;
    const { pts, haSeries, prevHaOpen, prevHaClose } = computeSourceThrough(cpIdx);
    const baseAll = calculateBollingerWidthAndPctB(pts, p, stdDev);
    const baseRes = typeId === 'bbw' ? baseAll.bbw : baseAll.pctB;
    if (
      baseRes.length === 0 ||
      Number(baseRes[baseRes.length - 1].time) !== Number(toUtcSec(candles[cpIdx].openTimeMs))
    ) {
      return null;
    }
    return {
      kind: typeId,
      p,
      stdDev,
      source,
      isHeikin,
      ...(isHeikin ? { haSeries } : {}),
      prevHaOpen,
      prevHaClose,
      data: baseRes,
      ...(typeId === 'bb_pct_b'
        ? {
            obLine: baseRes.map((pt) => ({ time: pt.time, value: 1 })),
            midLine: baseRes.map((pt) => ({ time: pt.time, value: 0.5 })),
            osLine: baseRes.map((pt) => ({ time: pt.time, value: 0 })),
          }
        : {}),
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
        config.lineStyles ?? null,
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
            return cloneResultWithArrays(updatedTail);
          }
        } else if (
          n === cached.sourceLen + 1 &&
          matchesCandleSnap(candles[n - 2], cached.tailSnap) &&
          toUtcSec(candles[n - 1].openTimeMs) > toUtcSec(candles[n - 2].openTimeMs)
        ) {
          // Bar rollover: verify commit of `n - 2` actually appended before evaluating `n - 1`;
          // otherwise evict poisoned checkpoint and fall through to full recompute!
          const getCheckpointLen = (cp: WindowedCheckpoint): number => {
            if (cp.kind === 'bb' || cp.kind === 'keltner' || cp.kind === 'donchian') return cp.basis.length;
            if (cp.kind === 'macd') return cp.macd.length;
            if (cp.kind === 'supertrend') return cp.supertrend.length;
            if (cp.kind === 'chandelier') return cp.main.length;
            if (cp.kind === 'ttm_squeeze' || cp.kind === 'ao' || cp.kind === 'rvol') return cp.histogram.length;
            if (cp.kind === 'obv') return cp.obv.length;
            if (cp.kind === 'ad_line') return cp.adLine.length;
            if (cp.kind === 'vwap') return cp.vwap.length;
            if (cp.kind === 'pace_of_tape') return cp.main.length;
            if (cp.kind === 'ema_ribbon') return cp.slots[0]?.data.length ?? 0;
            if (cp.kind === 'psar') return cp.sar.length;
            if (cp.kind === 'adx') return cp.adx.length;
            if (cp.kind === 'stoch' || cp.kind === 'stoch_rsi') return cp.k.length;
            if (cp.kind === 'ichimoku') return cp.tenkan.length;
            return cp.data.length;
          };
          const lenBeforeCommit = getCheckpointLen(cached.cp);
          advanceCheckpointAndBuildResult(cached.cp, candles, n - 2, config, true);
          const lenAfterCommit = getCheckpointLen(cached.cp);
          if (lenAfterCommit === lenBeforeCommit + 1) {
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
              return cloneResultWithArrays(updatedRollover);
            }
          }
          indicatorIncrementalCache.delete(cacheKey);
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
        // For mutually-exclusive sparse state dot series (TTM Squeeze sqzOn/sqzOff/sqzNo),
        // project the unified state timeline first so red/green dots never overlap on MTF bars.
        let projectedSqzByKey: Map<string, LinePoint[]> | null = null;
        if (typeId === 'ttm_squeeze') {
          const stateKeys = new Set(['sqzOn', 'sqzOff', 'sqzNo']);
          const combinedStates: Array<{ time: UTCTimestamp; key: string }> = [];
          for (const l of htfComputed.lines) {
            if (!stateKeys.has(l.key)) continue;
            for (const pt of l.data) {
              combinedStates.push({ time: pt.time, key: l.key });
            }
          }
          combinedStates.sort((a, b) => Number(a.time) - Number(b.time));
          const projectedStates = projectPointsToBaseTimes(combinedStates, candles);
          projectedSqzByKey = new Map<string, LinePoint[]>([
            ['sqzOn', []],
            ['sqzOff', []],
            ['sqzNo', []],
          ]);
          for (const ps of projectedStates) {
            projectedSqzByKey.get(ps.key)?.push({ time: ps.time, value: 0 });
          }
        }
        return {
          ...htfComputed,
          label: `${htfComputed.label} [${mtfTf}]`,
          lines: htfComputed.lines.map((line) => ({
            ...line,
            data: sanitizeLinePoints(
              projectedSqzByKey && projectedSqzByKey.has(line.key)
                ? projectedSqzByKey.get(line.key)!
                : projectPointsToBaseTimes(line.data, candles),
            ),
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
      includeCandles: isCandles,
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
  if (typeId === 'ema_ribbon') {
    const p1 = Math.max(0, Math.min(500, Math.round(config.params?.ema1 ?? 9)));
    const p2 = Math.max(0, Math.min(500, Math.round(config.params?.ema2 ?? 20)));
    const p3 = Math.max(0, Math.min(500, Math.round(config.params?.ema3 ?? 50)));
    const p4 = Math.max(0, Math.min(500, Math.round(config.params?.ema4 ?? 200)));
    const src = extractSourceCandles(candles, config.source);
    const defs: Array<{ key: string; period: number; defColor: string; isPrimary?: boolean }> = [
      { key: 'ema1', period: p1, defColor: '#22D3EE', isPrimary: true },
      { key: 'ema2', period: p2, defColor: '#F59E0B' },
      { key: 'ema3', period: p3, defColor: '#A855F7' },
      { key: 'ema4', period: p4, defColor: '#EF4444' },
    ];
    const lines: ComputedIndicatorSeries['lines'] = [];
    const activePeriods: number[] = [];
    for (const d of defs) {
      const st = config.lineStyles?.[d.key];
      if (d.period <= 0 || st?.enabled === false) continue;
      activePeriods.push(d.period);
      const lStyle = normalizeLineStyle(st?.lineStyle, mainStyle);
      lines.push({
        key: d.key,
        color: st?.color || d.defColor,
        lineWidth: clampLineWidth(st?.lineWidth, mainWidth),
        lineStyle: lStyle,
        dashed: lStyle !== 'solid',
        isPrimary: d.isPrimary,
        data: sanitizeLinePoints(calculateEmaPoints(src, d.period)),
      });
    }
    return {
      id: config.id,
      typeId,
      label: `EMA Ribbon (${activePeriods.join('/') || '—'})`,
      pane: 'overlay',
      lines: ensurePrimaryLine(lines),
    };
  }
  if (typeId === 'ichimoku') {
    const convP = Math.max(2, Math.min(120, Math.round(config.params?.conversionPeriods ?? 9)));
    const baseP = Math.max(2, Math.min(200, Math.round(config.params?.basePeriods ?? 26)));
    const span2P = Math.max(2, Math.min(300, Math.round(config.params?.laggingSpan2Periods ?? 52)));
    const disp = Math.max(1, Math.min(120, Math.round(config.params?.displacement ?? 26)));
    const res = calculateIchimokuSeries(candles, convP, baseP, span2P, disp);
    const lineDefs: Array<{
      key: 'tenkan' | 'kijun' | 'spanA' | 'spanB' | 'chikou';
      defColor: string;
      defWidth: 1 | 2 | 3 | 4;
      defStyle: IndicatorLineStyle;
      isPrimary?: boolean;
      data: LinePoint[];
    }> = [
      { key: 'tenkan', defColor: '#2962FF', defWidth: 2, defStyle: 'solid', isPrimary: true, data: res.tenkan },
      { key: 'kijun', defColor: '#EF4444', defWidth: 2, defStyle: 'solid', data: res.kijun },
      { key: 'spanA', defColor: '#10B981', defWidth: 1, defStyle: 'dashed', data: res.spanA },
      { key: 'spanB', defColor: '#F43F5E', defWidth: 1, defStyle: 'dashed', data: res.spanB },
      { key: 'chikou', defColor: '#A855F7', defWidth: 1, defStyle: 'dotted', data: res.chikou },
    ];
    const lines: ComputedIndicatorSeries['lines'] = [];
    for (const d of lineDefs) {
      const st = config.lineStyles?.[d.key];
      if (st?.enabled === false) continue;
      const lStyle = normalizeLineStyle(st?.lineStyle, d.defStyle);
      lines.push({
        key: d.key,
        color: st?.color || d.defColor,
        lineWidth: clampLineWidth(st?.lineWidth, d.defWidth),
        lineStyle: lStyle,
        dashed: lStyle !== 'solid',
        isPrimary: d.isPrimary,
        data: sanitizeLinePoints(d.data),
      });
    }
    return {
      id: config.id,
      typeId,
      label: `Ichimoku (${convP}, ${baseP}, ${span2P})`,
      pane: 'overlay',
      lines: ensurePrimaryLine(lines),
    };
  }
  if (typeId === 'psar') {
    const start = Math.max(0.001, Math.min(0.5, Number(config.params?.start ?? 0.02)));
    const inc = Math.max(0.001, Math.min(0.5, Number(config.params?.increment ?? 0.02)));
    const maxAf = Math.max(start, Math.min(1, Number(config.params?.maximum ?? 0.2)));
    const res = calculateParabolicSarSeries(candles, start, inc, maxAf);
    const sarStyle = normalizeLineStyle(config.lineStyle, 'dotted');
    return {
      id: config.id,
      typeId,
      label: `PSAR (${start}, ${inc}, ${maxAf})`,
      pane: 'overlay',
      lines: [
        {
          key: 'main',
          color: config.color || '#22D3EE',
          lineWidth: clampLineWidth(config.lineWidth, 2),
          lineStyle: sarStyle,
          dashed: sarStyle !== 'solid',
          isPrimary: true,
          data: sanitizeLinePoints(res.sar),
        },
      ],
    };
  }
  if (typeId === 'adx') {
    const diLen = Math.max(2, Math.min(100, Math.round(config.params?.diLength ?? 14)));
    const adxSmooth = Math.max(2, Math.min(100, Math.round(config.params?.adxSmoothing ?? 14)));
    const trendLvl = Math.max(5, Math.min(80, Number(config.params?.trendLevel ?? 25)));
    const res = calculateAdxSeries(candles, diLen, adxSmooth);
    const adxSan = sanitizeLinePoints(res.adx);
    const plusSan = sanitizeLinePoints(res.plusDi);
    const minusSan = sanitizeLinePoints(res.minusDi);
    const guideData = adxSan.map((pt) => ({ time: pt.time, value: trendLvl }));
    const adxSt = config.lineStyles?.adx;
    const plusSt = config.lineStyles?.plusDi;
    const minusSt = config.lineStyles?.minusDi;
    const lines: ComputedIndicatorSeries['lines'] = [];
    if (adxSt?.enabled !== false) {
      const lStyle = normalizeLineStyle(adxSt?.lineStyle, mainStyle);
      lines.push({
        key: 'main',
        color: adxSt?.color || color || '#F59E0B',
        lineWidth: clampLineWidth(adxSt?.lineWidth, mainWidth),
        lineStyle: lStyle,
        dashed: lStyle !== 'solid',
        isPrimary: true,
        data: adxSan,
      });
    }
    if (plusSt?.enabled !== false) {
      const lStyle = normalizeLineStyle(plusSt?.lineStyle, 'solid');
      lines.push({
        key: 'plusDi',
        color: plusSt?.color || '#10B981',
        lineWidth: clampLineWidth(plusSt?.lineWidth, 1),
        lineStyle: lStyle,
        dashed: lStyle !== 'solid',
        data: plusSan,
      });
    }
    if (minusSt?.enabled !== false) {
      const lStyle = normalizeLineStyle(minusSt?.lineStyle, 'solid');
      lines.push({
        key: 'minusDi',
        color: minusSt?.color || '#EF4444',
        lineWidth: clampLineWidth(minusSt?.lineWidth, 1),
        lineStyle: lStyle,
        dashed: lStyle !== 'solid',
        data: minusSan,
      });
    }
    if (guideData.length > 0) {
      lines.push({
        key: 'guide',
        color: 'rgba(120, 123, 134, 0.45)',
        lineWidth: 1,
        dashed: true,
        lineStyle: 'dashed',
        data: guideData,
      });
    }
    return {
      id: config.id,
      typeId,
      label: `ADX (${diLen}, ${adxSmooth})`,
      pane: 'oscillator',
      lines: ensurePrimaryLine(lines),
    };
  }
  if (typeId === 'stoch') {
    const kP = Math.max(2, Math.min(200, Math.round(config.params?.kPeriod ?? 14)));
    const smoothK = Math.max(1, Math.min(50, Math.round(config.params?.smoothK ?? 3)));
    const dP = Math.max(1, Math.min(50, Math.round(config.params?.dPeriod ?? 3)));
    const ob = Math.max(50, Math.min(99, Number(config.params?.overbought ?? 80)));
    const os = Math.max(1, Math.min(50, Number(config.params?.oversold ?? 20)));
    const res = calculateStochasticSeries(candles, kP, smoothK, dP);
    const kSan = sanitizeLinePoints(res.k);
    const dSan = sanitizeLinePoints(res.d);
    const kSt = config.lineStyles?.k;
    const dSt = config.lineStyles?.d;
    const lines: ComputedIndicatorSeries['lines'] = [];
    if (kSt?.enabled !== false) {
      const lStyle = normalizeLineStyle(kSt?.lineStyle, mainStyle);
      lines.push({
        key: 'main',
        color: kSt?.color || color || '#2962FF',
        lineWidth: clampLineWidth(kSt?.lineWidth, mainWidth),
        lineStyle: lStyle,
        dashed: lStyle !== 'solid',
        isPrimary: true,
        data: kSan,
      });
    }
    if (dSt?.enabled !== false) {
      const lStyle = normalizeLineStyle(dSt?.lineStyle, 'solid');
      lines.push({
        key: 'd',
        color: dSt?.color || '#F59E0B',
        lineWidth: clampLineWidth(dSt?.lineWidth, 1),
        lineStyle: lStyle,
        dashed: lStyle !== 'solid',
        data: dSan,
      });
    }
    if (kSan.length > 0) {
      lines.push(
        { key: 'ob', color: 'rgba(239, 68, 68, 0.4)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: kSan.map((p) => ({ time: p.time, value: ob })) },
        { key: 'os', color: 'rgba(16, 185, 129, 0.4)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: kSan.map((p) => ({ time: p.time, value: os })) },
      );
    }
    return {
      id: config.id,
      typeId,
      label: `Stoch (${kP}, ${smoothK}, ${dP})`,
      pane: 'oscillator',
      lines: ensurePrimaryLine(lines),
    };
  }
  if (typeId === 'stoch_rsi') {
    const rsiP = Math.max(2, Math.min(200, Math.round(config.params?.rsiPeriod ?? 14)));
    const stochP = Math.max(2, Math.min(200, Math.round(config.params?.stochPeriod ?? 14)));
    const smoothK = Math.max(1, Math.min(50, Math.round(config.params?.smoothK ?? 3)));
    const smoothD = Math.max(1, Math.min(50, Math.round(config.params?.smoothD ?? 3)));
    const ob = Math.max(50, Math.min(99, Number(config.params?.overbought ?? 80)));
    const os = Math.max(1, Math.min(50, Number(config.params?.oversold ?? 20)));
    const src = extractSourceCandles(candles, config.source);
    const res = calculateStochRsiSeries(src, rsiP, stochP, smoothK, smoothD);
    const kSan = sanitizeLinePoints(res.k);
    const dSan = sanitizeLinePoints(res.d);
    const kSt = config.lineStyles?.k;
    const dSt = config.lineStyles?.d;
    const lines: ComputedIndicatorSeries['lines'] = [];
    if (kSt?.enabled !== false) {
      const lStyle = normalizeLineStyle(kSt?.lineStyle, mainStyle);
      lines.push({
        key: 'main',
        color: kSt?.color || color || '#06B6D4',
        lineWidth: clampLineWidth(kSt?.lineWidth, mainWidth),
        lineStyle: lStyle,
        dashed: lStyle !== 'solid',
        isPrimary: true,
        data: kSan,
      });
    }
    if (dSt?.enabled !== false) {
      const lStyle = normalizeLineStyle(dSt?.lineStyle, 'solid');
      lines.push({
        key: 'd',
        color: dSt?.color || '#F97316',
        lineWidth: clampLineWidth(dSt?.lineWidth, 1),
        lineStyle: lStyle,
        dashed: lStyle !== 'solid',
        data: dSan,
      });
    }
    if (kSan.length > 0) {
      lines.push(
        { key: 'ob', color: 'rgba(239, 68, 68, 0.4)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: kSan.map((p) => ({ time: p.time, value: ob })) },
        { key: 'os', color: 'rgba(16, 185, 129, 0.4)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: kSan.map((p) => ({ time: p.time, value: os })) },
      );
    }
    return {
      id: config.id,
      typeId,
      label: `Stoch RSI (${rsiP}, ${stochP}, ${smoothK}, ${smoothD})`,
      pane: 'oscillator',
      lines: ensurePrimaryLine(lines),
    };
  }
  // Tier 3 Pro Technical Overlays & Oscillators
  if (typeId === 'wma') {
    const period = Math.max(1, Math.min(500, Math.floor(config.params?.period ?? 20)));
    const src = extractSourceCandles(candles, config.source);
    return {
      id: config.id,
      typeId,
      label: `WMA (${period})`,
      pane: 'overlay',
      lines: [
        {
          key: 'main',
          color: config.color || '#EC4899',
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
    const period = Math.max(1, Math.min(500, Math.floor(config.params?.period ?? 9)));
    const src = extractSourceCandles(candles, config.source);
    return {
      id: config.id,
      typeId,
      label: `HMA (${period})`,
      pane: 'overlay',
      lines: [
        {
          key: 'main',
          color: config.color || '#14B8A6',
          lineWidth: mainWidth,
          dashed: mainDashed,
          lineStyle: mainStyle,
          isPrimary: true,
          data: sanitizeLinePoints(calculateHmaPoints(src, period)),
        },
      ],
    };
  }
  if (typeId === 'dema') {
    const period = Math.max(1, Math.min(500, Math.floor(config.params?.period ?? 20)));
    const src = extractSourceCandles(candles, config.source);
    return {
      id: config.id,
      typeId,
      label: `DEMA (${period})`,
      pane: 'overlay',
      lines: [
        {
          key: 'main',
          color: config.color || '#A855F7',
          lineWidth: mainWidth,
          dashed: mainDashed,
          lineStyle: mainStyle,
          isPrimary: true,
          data: sanitizeLinePoints(calculateDemaPoints(src, period)),
        },
      ],
    };
  }
  if (typeId === 'keltner') {
    const period = Math.max(1, Math.min(500, Math.floor(config.params?.period ?? 20)));
    const atrPeriod = Math.max(1, Math.min(200, Math.floor(config.params?.atrPeriod ?? 10)));
    const mult = Math.max(0.1, Math.min(20, Number(config.params?.multiplier ?? 2)));
    const useEma = (config.params?.useEma ?? 1) !== 0;
    const src = extractSourceCandles(candles, config.source);
    const res = calculateKeltnerChannels(candles, src, period, atrPeriod, mult, useEma);
    const defs: Array<{
      key: 'upper' | 'basis' | 'lower';
      defColor: string;
      defWidth: 1 | 2 | 3 | 4;
      defStyle: IndicatorLineStyle;
      isPrimary?: boolean;
      data: LinePoint[];
    }> = [
      { key: 'upper', defColor: '#38BDF8', defWidth: 1, defStyle: 'solid', data: res.upper },
      { key: 'basis', defColor: config.color || '#0EA5E9', defWidth: mainWidth, defStyle: mainStyle, isPrimary: true, data: res.basis },
      { key: 'lower', defColor: '#38BDF8', defWidth: 1, defStyle: 'solid', data: res.lower },
    ];
    const lines: ComputedIndicatorSeries['lines'] = [];
    for (const d of defs) {
      const st = config.lineStyles?.[d.key];
      if (st?.enabled === false) continue;
      const lStyle = normalizeLineStyle(st?.lineStyle, d.defStyle);
      lines.push({
        key: d.key,
        color: st?.color || d.defColor,
        lineWidth: clampLineWidth(st?.lineWidth, d.defWidth),
        lineStyle: lStyle,
        dashed: lStyle !== 'solid',
        isPrimary: d.isPrimary,
        data: sanitizeLinePoints(d.data),
      });
    }
    return {
      id: config.id,
      typeId,
      label: `KC (${period}, ${atrPeriod}, ${mult})`,
      pane: 'overlay',
      lines: ensurePrimaryLine(lines),
    };
  }
  if (typeId === 'donchian') {
    const period = Math.max(2, Math.min(500, Math.floor(config.params?.period ?? 20)));
    const res = calculateDonchianChannels(candles, period);
    const defs: Array<{
      key: 'upper' | 'basis' | 'lower';
      defColor: string;
      defWidth: 1 | 2 | 3 | 4;
      defStyle: IndicatorLineStyle;
      isPrimary?: boolean;
      data: LinePoint[];
    }> = [
      { key: 'upper', defColor: '#10B981', defWidth: 1, defStyle: 'solid', data: res.upper },
      { key: 'basis', defColor: config.color || '#3B82F6', defWidth: 1, defStyle: 'dashed', isPrimary: true, data: res.basis },
      { key: 'lower', defColor: '#EF4444', defWidth: 1, defStyle: 'solid', data: res.lower },
    ];
    const lines: ComputedIndicatorSeries['lines'] = [];
    for (const d of defs) {
      const st = config.lineStyles?.[d.key];
      if (st?.enabled === false) continue;
      const lStyle = normalizeLineStyle(st?.lineStyle, d.defStyle);
      lines.push({
        key: d.key,
        color: st?.color || d.defColor,
        lineWidth: clampLineWidth(st?.lineWidth, d.defWidth),
        lineStyle: lStyle,
        dashed: lStyle !== 'solid',
        isPrimary: d.isPrimary,
        data: sanitizeLinePoints(d.data),
      });
    }
    return {
      id: config.id,
      typeId,
      label: `DC (${period})`,
      pane: 'overlay',
      lines: ensurePrimaryLine(lines),
    };
  }
  if (typeId === 'chandelier') {
    const period = Math.max(1, Math.min(200, Math.floor(config.params?.period ?? 22)));
    const mult = Math.max(0.1, Math.min(20, Number(config.params?.multiplier ?? 3)));
    const useClose = (config.params?.useClose ?? 1) !== 0;
    const res = calculateChandelierExit(candles, period, mult, useClose);
    const defs: Array<{
      key: 'main' | 'longStop' | 'shortStop';
      defColor: string;
      defWidth: 1 | 2 | 3 | 4;
      defStyle: IndicatorLineStyle;
      isPrimary?: boolean;
      data: LinePoint[];
    }> = [
      { key: 'main', defColor: config.color || '#22D3EE', defWidth: mainWidth, defStyle: mainStyle, isPrimary: true, data: res.main },
      { key: 'longStop', defColor: '#10B981', defWidth: 1, defStyle: 'dashed', data: res.longStop },
      { key: 'shortStop', defColor: '#EF4444', defWidth: 1, defStyle: 'dashed', data: res.shortStop },
    ];
    const lines: ComputedIndicatorSeries['lines'] = [];
    for (const d of defs) {
      const st = config.lineStyles?.[d.key];
      if (st?.enabled === false) continue;
      const lStyle = normalizeLineStyle(st?.lineStyle, d.defStyle);
      lines.push({
        key: d.key,
        color: st?.color || d.defColor,
        lineWidth: clampLineWidth(st?.lineWidth, d.defWidth),
        lineStyle: lStyle,
        dashed: lStyle !== 'solid',
        isPrimary: d.isPrimary,
        data: sanitizeLinePoints(d.data),
      });
    }
    return {
      id: config.id,
      typeId,
      label: `Chandelier (${period}, ${mult})`,
      pane: 'overlay',
      lines: ensurePrimaryLine(lines),
    };
  }
  if (typeId === 'ttm_squeeze') {
    const bbL = Math.max(2, Math.min(200, Math.floor(config.params?.bbLength ?? 20)));
    const bbM = Math.max(0.1, Math.min(10, Number(config.params?.bbMult ?? 2)));
    const kcL = Math.max(2, Math.min(200, Math.floor(config.params?.kcLength ?? 20)));
    const kcM = Math.max(0.1, Math.min(10, Number(config.params?.kcMult ?? 1.5)));
    const res = calculateTtmSqueeze(candles, bbL, bbM, kcL, kcM);
    const histSan = sanitizeHistogramPoints(res.histogram);
    const zeroLine: LinePoint[] = histSan.map((pt) => ({ time: pt.time, value: 0 }));
    const lines: ComputedIndicatorSeries['lines'] = [];
    if (zeroLine.length > 0) {
      lines.push({
        key: 'zero',
        color: 'rgba(120, 123, 134, 0.35)',
        lineWidth: 1,
        dashed: true,
        lineStyle: 'dashed',
        data: zeroLine,
      });
    }
    const onSan = sanitizeLinePoints(res.sqzOn);
    const offSan = sanitizeLinePoints(res.sqzOff);
    const noSan = sanitizeLinePoints(res.sqzNo);
    if (onSan.length > 0 && config.lineStyles?.sqzOn?.enabled !== false) {
      lines.push({
        key: 'sqzOn',
        color: config.lineStyles?.sqzOn?.color || '#EF4444',
        lineWidth: 2,
        lineStyle: 'dotted',
        pointMarkersOnly: true,
        pointMarkersRadius: 2.8,
        data: onSan,
      });
    }
    if (offSan.length > 0 && config.lineStyles?.sqzOff?.enabled !== false) {
      lines.push({
        key: 'sqzOff',
        color: config.lineStyles?.sqzOff?.color || '#10B981',
        lineWidth: 2,
        lineStyle: 'dotted',
        pointMarkersOnly: true,
        pointMarkersRadius: 2.8,
        data: offSan,
      });
    }
    if (noSan.length > 0 && config.lineStyles?.sqzNo?.enabled !== false) {
      lines.push({
        key: 'sqzNo',
        color: config.lineStyles?.sqzNo?.color || '#64748B',
        lineWidth: 2,
        lineStyle: 'dotted',
        pointMarkersOnly: true,
        pointMarkersRadius: 2.3,
        data: noSan,
      });
    }
    return {
      id: config.id,
      typeId,
      label: `TTM Squeeze (${bbL}, ${kcL})`,
      pane: 'oscillator',
      lines,
      histograms: histSan.length > 0 ? [{ key: 'momentum', color: '#26A69A', data: histSan }] : undefined,
    };
  }
  if (typeId === 'mfi') {
    const period = Math.max(2, Math.min(200, Math.floor(config.params?.period ?? 14)));
    const ob = Math.max(50, Math.min(99, Number(config.params?.overbought ?? 80)));
    const os = Math.max(1, Math.min(50, Number(config.params?.oversold ?? 20)));
    const mainSan = sanitizeLinePoints(calculateMfiPoints(candles, period));
    const lines: ComputedIndicatorSeries['lines'] = [
      {
        key: 'main',
        color: config.color || '#10B981',
        lineWidth: mainWidth,
        dashed: mainDashed,
        lineStyle: mainStyle,
        isPrimary: true,
        data: mainSan,
      },
    ];
    if (mainSan.length > 0) {
      lines.push(
        { key: 'ob', color: 'rgba(239, 68, 68, 0.4)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: mainSan.map((p) => ({ time: p.time, value: ob })) },
        { key: 'os', color: 'rgba(16, 185, 129, 0.4)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: mainSan.map((p) => ({ time: p.time, value: os })) },
      );
    }
    return {
      id: config.id,
      typeId,
      label: `MFI (${period})`,
      pane: 'oscillator',
      lines,
    };
  }
  if (typeId === 'obv') {
    const smaPeriod = Math.max(0, Math.min(200, Math.floor(config.params?.smaPeriod ?? 20)));
    const res = calculateObvSeries(candles, smaPeriod);
    const obvSan = sanitizeLinePoints(res.obv);
    const sigSan = sanitizeLinePoints(res.signal);
    const obvSt = config.lineStyles?.obv;
    const sigSt = config.lineStyles?.signal;
    const lines: ComputedIndicatorSeries['lines'] = [];
    if (obvSt?.enabled !== false) {
      const lStyle = normalizeLineStyle(obvSt?.lineStyle, mainStyle);
      lines.push({
        key: 'main',
        color: obvSt?.color || config.color || '#3B82F6',
        lineWidth: clampLineWidth(obvSt?.lineWidth, mainWidth),
        lineStyle: lStyle,
        dashed: lStyle !== 'solid',
        isPrimary: true,
        data: obvSan,
      });
    }
    if (smaPeriod >= 2 && sigSan.length > 0 && sigSt?.enabled !== false) {
      const lStyle = normalizeLineStyle(sigSt?.lineStyle, 'solid');
      lines.push({
        key: 'signal',
        color: sigSt?.color || '#F59E0B',
        lineWidth: clampLineWidth(sigSt?.lineWidth, 1),
        lineStyle: lStyle,
        dashed: lStyle !== 'solid',
        data: sigSan,
      });
    }
    return {
      id: config.id,
      typeId,
      label: smaPeriod >= 2 ? `OBV (${smaPeriod})` : 'OBV',
      pane: 'oscillator',
      lines: ensurePrimaryLine(lines),
    };
  }
  if (typeId === 'cci') {
    const period = Math.max(2, Math.min(500, Math.floor(config.params?.period ?? 20)));
    const upperBand = Number.isFinite(config.params?.upperBand) ? Number(config.params!.upperBand) : 100;
    const lowerBand = Number.isFinite(config.params?.lowerBand) ? Number(config.params!.lowerBand) : -100;
    const src = extractSourceCandles(candles, config.source ?? 'hlc3');
    const mainSan = sanitizeLinePoints(calculateCciPoints(src, period));
    const lines: ComputedIndicatorSeries['lines'] = [
      {
        key: 'main',
        color: config.color || '#F59E0B',
        lineWidth: mainWidth,
        dashed: mainDashed,
        lineStyle: mainStyle,
        isPrimary: true,
        data: mainSan,
      },
    ];
    if (mainSan.length > 0) {
      lines.push(
        { key: 'ob', color: 'rgba(239, 68, 68, 0.4)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: mainSan.map((p) => ({ time: p.time, value: upperBand })) },
        { key: 'zero', color: 'rgba(120, 123, 134, 0.35)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: mainSan.map((p) => ({ time: p.time, value: 0 })) },
        { key: 'os', color: 'rgba(16, 185, 129, 0.4)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: mainSan.map((p) => ({ time: p.time, value: lowerBand })) },
      );
    }
    return {
      id: config.id,
      typeId,
      label: `CCI (${period})`,
      pane: 'oscillator',
      lines,
    };
  }
  if (typeId === 'williams_r') {
    const period = Math.max(2, Math.min(500, Math.floor(config.params?.period ?? 14)));
    const ob = Number.isFinite(config.params?.overbought) ? Number(config.params!.overbought) : -20;
    const os = Number.isFinite(config.params?.oversold) ? Number(config.params!.oversold) : -80;
    const mainSan = sanitizeLinePoints(calculateWilliamsRPoints(candles, period));
    const lines: ComputedIndicatorSeries['lines'] = [
      {
        key: 'main',
        color: config.color || '#A855F7',
        lineWidth: mainWidth,
        dashed: mainDashed,
        lineStyle: mainStyle,
        isPrimary: true,
        data: mainSan,
      },
    ];
    if (mainSan.length > 0) {
      lines.push(
        { key: 'ob', color: 'rgba(239, 68, 68, 0.4)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: mainSan.map((p) => ({ time: p.time, value: ob })) },
        { key: 'os', color: 'rgba(16, 185, 129, 0.4)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: mainSan.map((p) => ({ time: p.time, value: os })) },
      );
    }
    return {
      id: config.id,
      typeId,
      label: `%R (${period})`,
      pane: 'oscillator',
      lines,
    };
  }
  // Tier 4 Pro Oscillators
  if (typeId === 'rvol') {
    const lookback = Math.max(2, Math.min(200, Math.floor(config.params?.lookback ?? 20)));
    const threshold = Math.max(1.1, Math.min(10, Number(config.params?.threshold ?? 2)));
    const useTimeOfDay = (config.params?.useTimeOfDay ?? 1) !== 0;
    const rvolColors: RvolColorOptions = {
      surgeColor: config.lineStyles?.surge?.color || config.color || '#F59E0B',
      aboveBullColor: config.lineStyles?.above?.color,
      aboveBearColor: config.lineStyles?.aboveBear?.color,
      belowColor: config.lineStyles?.below?.color,
    };
    const res = calculateRvolSeries(candles, lookback, threshold, useTimeOfDay, rvolColors);
    const histSan = sanitizeHistogramPoints(res.histogram);
    const baseSan = sanitizeLinePoints(res.baseline);
    const threshSan = sanitizeLinePoints(res.thresholdLine);
    return {
      id: config.id,
      typeId,
      label: `RVOL (${lookback}, ${threshold}x)`,
      pane: 'oscillator',
      lines:
        baseSan.length > 0
          ? [
              { key: 'baseline', color: 'rgba(120, 123, 134, 0.4)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: baseSan },
              { key: 'threshold', color: 'rgba(245, 158, 11, 0.55)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: threshSan },
            ]
          : [],
      histograms: histSan.length > 0 ? [{ key: 'rvol', color: rvolColors.surgeColor || '#F59E0B', data: histSan }] : undefined,
    };
  }
  if (typeId === 'cmf') {
    const period = Math.max(2, Math.min(500, Math.floor(config.params?.period ?? 20)));
    const upperBand = Number.isFinite(config.params?.upperBand) ? Number(config.params!.upperBand) : 0.1;
    const lowerBand = Number.isFinite(config.params?.lowerBand) ? Number(config.params!.lowerBand) : -0.1;
    const mainSan = sanitizeLinePoints(calculateCmfPoints(candles, period));
    const lines: ComputedIndicatorSeries['lines'] = [
      {
        key: 'main',
        color: config.color || '#10B981',
        lineWidth: mainWidth,
        dashed: mainDashed,
        lineStyle: mainStyle,
        isPrimary: true,
        data: mainSan,
      },
    ];
    if (mainSan.length > 0) {
      lines.push(
        { key: 'ob', color: 'rgba(16, 185, 129, 0.4)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: mainSan.map((p) => ({ time: p.time, value: upperBand })) },
        { key: 'zero', color: 'rgba(120, 123, 134, 0.35)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: mainSan.map((p) => ({ time: p.time, value: 0 })) },
        { key: 'os', color: 'rgba(239, 68, 68, 0.4)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: mainSan.map((p) => ({ time: p.time, value: lowerBand })) },
      );
    }
    return {
      id: config.id,
      typeId,
      label: `CMF (${period})`,
      pane: 'oscillator',
      lines,
    };
  }
  if (typeId === 'ad_line') {
    const smaPeriod = Math.max(0, Math.min(200, Math.floor(config.params?.smaPeriod ?? 20)));
    const res = calculateAdLineSeries(candles, smaPeriod);
    const adSan = sanitizeLinePoints(res.adLine);
    const sigSan = sanitizeLinePoints(res.signal);
    const adSt = config.lineStyles?.ad;
    const sigSt = config.lineStyles?.signal;
    const lines: ComputedIndicatorSeries['lines'] = [];
    if (adSt?.enabled !== false) {
      const lStyle = normalizeLineStyle(adSt?.lineStyle, mainStyle);
      lines.push({
        key: 'main',
        color: adSt?.color || config.color || '#06B6D4',
        lineWidth: clampLineWidth(adSt?.lineWidth, mainWidth),
        lineStyle: lStyle,
        dashed: lStyle !== 'solid',
        isPrimary: true,
        data: adSan,
      });
    }
    if (smaPeriod >= 2 && sigSan.length > 0 && sigSt?.enabled !== false) {
      const lStyle = normalizeLineStyle(sigSt?.lineStyle, 'solid');
      lines.push({
        key: 'signal',
        color: sigSt?.color || '#F59E0B',
        lineWidth: clampLineWidth(sigSt?.lineWidth, 1),
        lineStyle: lStyle,
        dashed: lStyle !== 'solid',
        data: sigSan,
      });
    }
    return {
      id: config.id,
      typeId,
      label: smaPeriod >= 2 ? `A/D (${smaPeriod})` : 'A/D',
      pane: 'oscillator',
      lines: ensurePrimaryLine(lines),
    };
  }
  if (typeId === 'ao') {
    const fast = Math.max(1, Math.min(200, Math.floor(config.params?.fastPeriod ?? 5)));
    const slow = Math.max(fast + 1, Math.min(500, Math.floor(config.params?.slowPeriod ?? 34)));
    const aoColors: AoColorOptions = {
      upColor: config.lineStyles?.up?.color || (config.color && config.color !== '#089981' ? config.color : undefined),
      downColor: config.lineStyles?.down?.color,
    };
    const res = calculateAwesomeOscillator(candles, fast, slow, aoColors);
    const histSan = sanitizeHistogramPoints(res.histogram);
    const zeroSan = sanitizeLinePoints(res.zero);
    return {
      id: config.id,
      typeId,
      label: `AO (${fast}, ${slow})`,
      pane: 'oscillator',
      lines:
        zeroSan.length > 0
          ? [{ key: 'zero', color: 'rgba(120, 123, 134, 0.35)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: zeroSan }]
          : [],
      histograms: histSan.length > 0 ? [{ key: 'ao', color: aoColors.upColor || '#089981', data: histSan }] : undefined,
    };
  }
  if (typeId === 'roc') {
    const period = Math.max(1, Math.min(500, Math.floor(config.params?.period ?? 9)));
    const src = extractSourceCandles(candles, config.source);
    const mainSan = sanitizeLinePoints(calculateRocPoints(src, period));
    const lines: ComputedIndicatorSeries['lines'] = [
      {
        key: 'main',
        color: config.color || '#3B82F6',
        lineWidth: mainWidth,
        dashed: mainDashed,
        lineStyle: mainStyle,
        isPrimary: true,
        data: mainSan,
      },
    ];
    if (mainSan.length > 0) {
      lines.push({
        key: 'zero',
        color: 'rgba(120, 123, 134, 0.35)',
        lineWidth: 1,
        dashed: true,
        lineStyle: 'dashed',
        data: mainSan.map((p) => ({ time: p.time, value: 0 })),
      });
    }
    return {
      id: config.id,
      typeId,
      label: `ROC (${period})`,
      pane: 'oscillator',
      lines,
    };
  }
  if (typeId === 'bbw' || typeId === 'bb_pct_b') {
    const period = Math.max(2, Math.min(500, Math.floor(config.params?.period ?? 20)));
    const stdDev = Math.max(0.1, Math.min(10, Number(config.params?.stdDev ?? 2)));
    const src = extractSourceCandles(candles, config.source);
    const res = calculateBollingerWidthAndPctB(src, period, stdDev);
    const mainSan = sanitizeLinePoints(typeId === 'bbw' ? res.bbw : res.pctB);
    const lines: ComputedIndicatorSeries['lines'] = [
      {
        key: 'main',
        color: config.color || (typeId === 'bbw' ? '#8B5CF6' : '#EC4899'),
        lineWidth: mainWidth,
        dashed: mainDashed,
        lineStyle: mainStyle,
        isPrimary: true,
        data: mainSan,
      },
    ];
    if (typeId === 'bb_pct_b' && mainSan.length > 0) {
      lines.push(
        { key: 'ob', color: 'rgba(239, 68, 68, 0.4)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: mainSan.map((p) => ({ time: p.time, value: 1 })) },
        { key: 'mid', color: 'rgba(120, 123, 134, 0.35)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: mainSan.map((p) => ({ time: p.time, value: 0.5 })) },
        { key: 'os', color: 'rgba(16, 185, 129, 0.4)', lineWidth: 1, dashed: true, lineStyle: 'dashed', data: mainSan.map((p) => ({ time: p.time, value: 0 })) },
      );
    }
    return {
      id: config.id,
      typeId,
      label: typeId === 'bbw' ? `BBW (${period}, ${stdDev})` : `%B (${period}, ${stdDev})`,
      pane: 'oscillator',
      lines,
    };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Tier 1 Pure Math Implementations: Ichimoku, Parabolic SAR, ADX, Stoch, Stoch RSI
// ---------------------------------------------------------------------------

export interface IchimokuSeriesResult {
  tenkan: LinePoint[];
  kijun: LinePoint[];
  spanA: LinePoint[];
  spanB: LinePoint[];
  chikou: LinePoint[];
}

export function calculateIchimokuSeries(
  candles: readonly CanonicalCandle[],
  conversionPeriods = 9,
  basePeriods = 26,
  laggingSpan2Periods = 52,
  displacement = 26,
): IchimokuSeriesResult {
  const n = candles.length;
  if (n === 0) return { tenkan: [], kijun: [], spanA: [], spanB: [], chikou: [] };

  const convP = Math.max(2, Math.round(conversionPeriods));
  const baseP = Math.max(2, Math.round(basePeriods));
  const span2P = Math.max(2, Math.round(laggingSpan2Periods));
  const disp = Math.max(1, Math.round(displacement));

  // Estimate stepSec from median recent delta so forward-shifted cloud projects cleanly into future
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

  const donchianMid = (endIdx: number, len: number): number | null => {
    if (endIdx < len - 1) return null;
    let hi = -Infinity;
    let lo = Infinity;
    for (let j = endIdx - len + 1; j <= endIdx; j += 1) {
      const c = candles[j];
      if (Number.isFinite(c.high) && c.high > hi) hi = c.high;
      if (Number.isFinite(c.low) && c.low < lo) lo = c.low;
    }
    return Number.isFinite(hi) && Number.isFinite(lo) ? (hi + lo) / 2 : null;
  };

  const shiftedTimeAt = (targetIdx: number): UTCTimestamp => {
    if (targetIdx >= 0 && targetIdx < n) return toUtcSec(candles[targetIdx].openTimeMs);
    const lastSec = toUtcSec(candles[n - 1].openTimeMs) as number;
    return (lastSec + (targetIdx - (n - 1)) * stepSec) as UTCTimestamp;
  };

  const tenkan: LinePoint[] = [];
  const kijun: LinePoint[] = [];
  const spanA: LinePoint[] = [];
  const spanB: LinePoint[] = [];
  const chikou: LinePoint[] = [];

  for (let i = 0; i < n; i += 1) {
    const t = toUtcSec(candles[i].openTimeMs);
    const tk = donchianMid(i, convP);
    const kj = donchianMid(i, baseP);
    const sb = donchianMid(i, span2P);
    if (tk !== null) tenkan.push({ time: t, value: tk });
    if (kj !== null) kijun.push({ time: t, value: kj });

    const fwdTime = shiftedTimeAt(i + disp - 1);
    if (tk !== null && kj !== null) {
      spanA.push({ time: fwdTime, value: (tk + kj) / 2 });
    }
    if (sb !== null) {
      spanB.push({ time: fwdTime, value: sb });
    }
    const backIdx = i - (disp - 1);
    if (backIdx >= 0 && Number.isFinite(candles[i].close)) {
      chikou.push({ time: toUtcSec(candles[backIdx].openTimeMs), value: candles[i].close });
    }
  }

  return { tenkan, kijun, spanA, spanB, chikou };
}

export interface ParabolicSarResult {
  sar: LinePoint[];
  trend: Array<{ time: UTCTimestamp; value: 1 | -1 }>;
}

export function calculateParabolicSarSeries(
  candles: readonly CanonicalCandle[],
  start = 0.02,
  increment = 0.02,
  maximum = 0.2,
): ParabolicSarResult {
  const n = candles.length;
  if (n < 2) return { sar: [], trend: [] };

  const sar: LinePoint[] = [];
  const trend: Array<{ time: UTCTimestamp; value: 1 | -1 }> = [];

  let isBull = candles[1].close >= candles[0].close;
  let ep = isBull ? Math.max(candles[0].high, candles[1].high) : Math.min(candles[0].low, candles[1].low);
  let currSar = isBull ? Math.min(candles[0].low, candles[1].low) : Math.max(candles[0].high, candles[1].high);
  if (!Number.isFinite(ep) || !Number.isFinite(currSar)) return { sar: [], trend: [] };
  let af = start;

  sar.push({ time: toUtcSec(candles[1].openTimeMs), value: currSar });
  trend.push({ time: toUtcSec(candles[1].openTimeMs), value: isBull ? 1 : -1 });

  for (let i = 2; i < n; i += 1) {
    const prev1 = candles[i - 1];
    const prev2 = candles[i - 2];
    const cur = candles[i];
    if (
      !Number.isFinite(cur.high) ||
      !Number.isFinite(cur.low) ||
      !Number.isFinite(prev1.high) ||
      !Number.isFinite(prev1.low) ||
      !Number.isFinite(prev2.high) ||
      !Number.isFinite(prev2.low)
    ) {
      continue;
    }

    let nextSar = currSar + af * (ep - currSar);
    if (isBull) {
      nextSar = Math.min(nextSar, prev1.low, prev2.low);
      if (cur.low < nextSar) {
        isBull = false;
        nextSar = Math.max(ep, prev1.high, cur.high);
        ep = cur.low;
        af = start;
      } else {
        if (cur.high > ep) {
          ep = cur.high;
          af = Math.min(maximum, af + increment);
        }
      }
    } else {
      nextSar = Math.max(nextSar, prev1.high, prev2.high);
      if (cur.high > nextSar) {
        isBull = true;
        nextSar = Math.min(ep, prev1.low, cur.low);
        ep = cur.high;
        af = start;
      } else {
        if (cur.low < ep) {
          ep = cur.low;
          af = Math.min(maximum, af + increment);
        }
      }
    }

    currSar = nextSar;
    const t = toUtcSec(cur.openTimeMs);
    sar.push({ time: t, value: currSar });
    trend.push({ time: t, value: isBull ? 1 : -1 });
  }

  return { sar, trend };
}

export interface AdxSeriesResult {
  adx: LinePoint[];
  plusDi: LinePoint[];
  minusDi: LinePoint[];
}

export function calculateAdxSeries(
  candles: readonly CanonicalCandle[],
  diLength = 14,
  adxSmoothing = 14,
): AdxSeriesResult {
  const n = candles.length;
  const p = Math.max(2, Math.round(diLength));
  const s = Math.max(2, Math.round(adxSmoothing));
  if (n < p + 2) return { adx: [], plusDi: [], minusDi: [] };

  const plusDi: LinePoint[] = [];
  const minusDi: LinePoint[] = [];
  const dxList: Array<{ time: UTCTimestamp; value: number }> = [];

  let smTr = 0;
  let smPlus = 0;
  let smMinus = 0;

  for (let i = 1; i < n; i += 1) {
    const cur = candles[i];
    const prev = candles[i - 1];
    if (
      !Number.isFinite(cur.high) ||
      !Number.isFinite(cur.low) ||
      !Number.isFinite(prev.high) ||
      !Number.isFinite(prev.low) ||
      !Number.isFinite(prev.close)
    ) {
      continue;
    }
    const tr = Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prev.close),
      Math.abs(cur.low - prev.close),
    );
    const upMove = cur.high - prev.high;
    const downMove = prev.low - cur.low;
    const plusDm = upMove > downMove && upMove > 0 ? upMove : 0;
    const minusDm = downMove > upMove && downMove > 0 ? downMove : 0;

    if (i <= p) {
      smTr += tr;
      smPlus += plusDm;
      smMinus += minusDm;
      if (i < p) continue;
    } else {
      smTr = smTr - smTr / p + tr;
      smPlus = smPlus - smPlus / p + plusDm;
      smMinus = smMinus - smMinus / p + minusDm;
    }

    const pdi = smTr > 0 ? (100 * smPlus) / smTr : 0;
    const mdi = smTr > 0 ? (100 * smMinus) / smTr : 0;
    const sum = pdi + mdi;
    const dx = sum > 0 ? (100 * Math.abs(pdi - mdi)) / sum : 0;
    const t = toUtcSec(cur.openTimeMs);

    plusDi.push({ time: t, value: pdi });
    minusDi.push({ time: t, value: mdi });
    dxList.push({ time: t, value: dx });
  }

  const adx: LinePoint[] = [];
  if (dxList.length >= s) {
    let sumDx = 0;
    for (let i = 0; i < s; i += 1) sumDx += dxList[i].value;
    let prevAdx = sumDx / s;
    adx.push({ time: dxList[s - 1].time, value: prevAdx });
    for (let i = s; i < dxList.length; i += 1) {
      prevAdx = (prevAdx * (s - 1) + dxList[i].value) / s;
      adx.push({ time: dxList[i].time, value: prevAdx });
    }
  }

  return { adx, plusDi, minusDi };
}

export interface StochasticSeriesResult {
  k: LinePoint[];
  d: LinePoint[];
}

function smaOfLinePoints(pts: readonly LinePoint[], period: number): LinePoint[] {
  const p = Math.max(1, Math.round(period));
  if (pts.length < p) return [];
  if (p === 1) return pts.slice();
  const out: LinePoint[] = [];
  let sum = 0;
  for (let i = 0; i < pts.length; i += 1) {
    sum += pts[i].value;
    if (i >= p) sum -= pts[i - p].value;
    if (i >= p - 1) {
      out.push({ time: pts[i].time, value: sum / p });
    }
  }
  return out;
}

export function calculateStochasticSeries(
  candles: readonly CanonicalCandle[],
  kPeriod = 14,
  smoothK = 3,
  dPeriod = 3,
): StochasticSeriesResult {
  const p = Math.max(2, Math.round(kPeriod));
  if (candles.length < p) return { k: [], d: [] };

  const rawK: LinePoint[] = [];
  for (let i = p - 1; i < candles.length; i += 1) {
    if (!Number.isFinite(candles[i].close)) continue;
    let hi = -Infinity;
    let lo = Infinity;
    for (let j = i - p + 1; j <= i; j += 1) {
      if (Number.isFinite(candles[j].high) && candles[j].high > hi) hi = candles[j].high;
      if (Number.isFinite(candles[j].low) && candles[j].low < lo) lo = candles[j].low;
    }
    if (!Number.isFinite(hi) || !Number.isFinite(lo)) continue;
    const denom = hi - lo;
    const val = denom > 0 ? ((candles[i].close - lo) / denom) * 100 : 50;
    rawK.push({ time: toUtcSec(candles[i].openTimeMs), value: Math.max(0, Math.min(100, val)) });
  }

  const k = smaOfLinePoints(rawK, smoothK);
  const d = smaOfLinePoints(k, dPeriod);
  return { k, d };
}

export function calculateStochRsiSeries(
  candles: readonly CandleClosePoint[],
  rsiPeriod = 14,
  stochPeriod = 14,
  smoothK = 3,
  smoothD = 3,
): StochasticSeriesResult {
  const rsiPts = calculateRsiPoints(candles, rsiPeriod);
  const sp = Math.max(2, Math.round(stochPeriod));
  if (rsiPts.length < sp) return { k: [], d: [] };

  const rawK: LinePoint[] = [];
  for (let i = sp - 1; i < rsiPts.length; i += 1) {
    let hi = -Infinity;
    let lo = Infinity;
    for (let j = i - sp + 1; j <= i; j += 1) {
      const v = rsiPts[j].value;
      if (v > hi) hi = v;
      if (v < lo) lo = v;
    }
    const denom = hi - lo;
    const val = denom > 0 ? ((rsiPts[i].value - lo) / denom) * 100 : 50;
    rawK.push({ time: rsiPts[i].time, value: Math.max(0, Math.min(100, val)) });
  }

  const k = smaOfLinePoints(rawK, smoothK);
  const d = smaOfLinePoints(k, smoothD);
  return { k, d };
}
