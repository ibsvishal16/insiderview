/**
 * 52-Week High / Low Institutional Indicator Engine
 *
 * Pure, deterministic, replay-safe computation of rolling 52-week (or custom N-week)
 * High, Low, and optional 50% Midpoint coordinates, distance percentages, timeframe
 * visibility checks, and stroke dash formatting.
 */

import type {
  CanonicalCandle,
  FiftyTwoWeekHighLowSettings,
  FiftyTwoWeekLineStyle,
  FiftyTwoWeekTimeframeVisibility,
  Timeframe,
} from '../types/market';
import { parseTimeframeInput } from '../utils/timeframe';

const MS_PER_DAY = 86_400_000;
const MS_PER_WEEK = 7 * MS_PER_DAY;

export interface FiftyTwoWeekComputedLevels {
  /** Auto-computed 52W High price from historical/live candles */
  autoHighPrice: number;
  /** Auto-computed 52W High timestamp (UTC seconds) */
  autoHighTimeSec: number;
  /** Auto-computed 52W Low price from historical/live candles */
  autoLowPrice: number;
  /** Auto-computed 52W Low timestamp (UTC seconds) */
  autoLowTimeSec: number;
  /** Effective High price rendered on chart (respects custom coordinate override) */
  highPrice: number;
  /** Effective High timestamp (UTC seconds) rendered on chart */
  highTimeSec: number;
  /** Effective Low price rendered on chart (respects custom coordinate override) */
  lowPrice: number;
  /** Effective Low timestamp (UTC seconds) rendered on chart */
  lowTimeSec: number;
  /** Effective 50% Midpoint price between High and Low */
  midPrice: number;
  /** Latest reference close/LTP used for % distance calculations */
  referencePrice: number;
  /** Signed % difference of current price vs 52W High (e.g. -2.4% below high) */
  highDistancePct: number;
  /** Signed % difference of current price vs 52W Low (e.g. +18.6% above low) */
  lowDistancePct: number;
  /** Current price position inside 52W range (0..100%) */
  rangePositionPct: number;
  /** Lookback window start timestamp (UTC ms) */
  windowStartMs: number;
  /** Lookback window end timestamp (UTC ms) */
  windowEndMs: number;
  /** Actual span of available data in days */
  coverageDays: number;
  /** Number of candles evaluated */
  barsEvaluated: number;
  /** True when available history spans fewer days than lookbackWeeks * 7 * 0.8 */
  isPartialHistory: boolean;
  /** True when 1D higher-timeframe history was included */
  usedDailyHistory: boolean;
}

export const FIFTY_TWO_WEEK_VISIBILITY_BANDS: ReadonlyArray<{
  key: keyof FiftyTwoWeekTimeframeVisibility;
  label: string;
  min: number;
  max: number;
}> = [
  { key: 'seconds', label: 'Seconds', min: 1, max: 59 },
  { key: 'minutes', label: 'Minutes', min: 1, max: 59 },
  { key: 'hours', label: 'Hours', min: 1, max: 24 },
  { key: 'days', label: 'Days', min: 1, max: 366 },
  { key: 'weeks', label: 'Weeks', min: 1, max: 52 },
  { key: 'months', label: 'Months', min: 1, max: 12 },
] as const;

export function createDefaultFiftyTwoWeekVisibility(): FiftyTwoWeekTimeframeVisibility {
  return {
    seconds: { enabled: true, min: 1, max: 59 },
    minutes: { enabled: true, min: 1, max: 59 },
    hours: { enabled: true, min: 1, max: 24 },
    days: { enabled: true, min: 1, max: 366 },
    weeks: { enabled: true, min: 1, max: 52 },
    months: { enabled: true, min: 1, max: 12 },
  };
}

export function sanitizeFiftyTwoWeekVisibility(
  raw: unknown,
  fallback?: FiftyTwoWeekTimeframeVisibility,
): FiftyTwoWeekTimeframeVisibility {
  const base = fallback
    ? {
        seconds: { ...fallback.seconds },
        minutes: { ...fallback.minutes },
        hours: { ...fallback.hours },
        days: { ...fallback.days },
        weeks: { ...fallback.weeks },
        months: { ...fallback.months },
      }
    : createDefaultFiftyTwoWeekVisibility();

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return base;
  }

  const obj = raw as Record<string, unknown>;
  for (const band of FIFTY_TWO_WEEK_VISIBILITY_BANDS) {
    const entry = obj[band.key];
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const rec = entry as Record<string, unknown>;
      const fb = base[band.key];
      const enabled = typeof rec.enabled === 'boolean' ? rec.enabled : fb.enabled;
      const rawMin =
        typeof rec.min === 'number' && Number.isFinite(rec.min) ? Math.round(rec.min) : fb.min;
      const rawMax =
        typeof rec.max === 'number' && Number.isFinite(rec.max) ? Math.round(rec.max) : fb.max;
      const clampedMin = Math.max(band.min, Math.min(band.max, rawMin));
      const clampedMax = Math.max(clampedMin, Math.min(band.max, rawMax));
      base[band.key] = { enabled, min: clampedMin, max: clampedMax };
    }
  }
  return base;
}

/**
 * Evaluates whether the 52-Week High/Low indicator lines should be displayed on the active timeframe.
 */
export function isFiftyTwoWeekVisibleOnTimeframe(
  visibility: FiftyTwoWeekTimeframeVisibility | undefined,
  timeframe: Timeframe | string,
): boolean {
  if (!visibility) return true;
  const parsed = parseTimeframeInput(timeframe);
  if (!parsed || parsed.unit === 'T') {
    return true;
  }
  const unitMap: Record<'s' | 'm' | 'h' | 'D' | 'W' | 'M', keyof FiftyTwoWeekTimeframeVisibility> = {
    s: 'seconds',
    m: 'minutes',
    h: 'hours',
    D: 'days',
    W: 'weeks',
    M: 'months',
  };
  const band = visibility[unitMap[parsed.unit]];
  if (!band) return true;
  return band.enabled && parsed.count >= band.min && parsed.count <= band.max;
}

export function getFiftyTwoWeekLineDash(style: FiftyTwoWeekLineStyle, lineWidth: number): number[] {
  const w = Math.max(1, lineWidth);
  if (style === 'dashed') return [Math.max(6, w * 4), Math.max(4, w * 2.5)];
  if (style === 'dotted') return [Math.max(1.5, w * 1.1), Math.max(3, w * 2.2)];
  return [];
}

export function formatShortLevelDate(timeSec: number): string {
  if (!Number.isFinite(timeSec) || timeSec <= 0) return '';
  const d = new Date(timeSec * 1000);
  if (Number.isNaN(d.getTime())) return '';
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const day = String(d.getUTCDate()).padStart(2, '0');
  const mon = months[d.getUTCMonth()] ?? '';
  const yr = String(d.getUTCFullYear()).slice(-2);
  return `${day} ${mon} '${yr}`;
}

export function formatDatetimeLocalInput(timeSec: number | null): string {
  if (timeSec === null || !Number.isFinite(timeSec) || timeSec <= 0) return '';
  const d = new Date(timeSec * 1000);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

export function parseDatetimeLocalInput(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const iso = trimmed.endsWith('Z') ? trimmed : `${trimmed}:00Z`;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return Math.floor(ms / 1000);
}

/**
 * Computes 52-Week (or custom N-week) High, Low & Midpoint from 1D history + active chart candles.
 * Replay-safe: when `isReplayActive` is true, ignores `dailyCandles` and evaluates only `chartCandles`
 * up to the latest visible replay candle so there is zero lookahead leakage.
 */
export function computeFiftyTwoWeekHighLow(params: {
  dailyCandles: readonly CanonicalCandle[];
  chartCandles: readonly CanonicalCandle[];
  settings: FiftyTwoWeekHighLowSettings;
  livePrice?: number | null;
  isReplayActive?: boolean;
}): FiftyTwoWeekComputedLevels | null {
  const { dailyCandles, chartCandles, settings, livePrice, isReplayActive = false } = params;

  const lookbackWeeks = Math.max(1, Math.min(260, Math.round(settings.lookbackWeeks || 52)));
  const windowMs = lookbackWeeks * MS_PER_WEEK;

  const usableDaily = isReplayActive ? [] : dailyCandles;

  // Determine the anchor end timestamp (strictly bounded by replay cut when replaying)
  let referenceEndMs = 0;
  let referencePrice = 0;
  let lastChartTimeMs = 0;

  for (let i = chartCandles.length - 1; i >= 0; i -= 1) {
    const c = chartCandles[i];
    if (c && Number.isFinite(c.openTimeMs) && Number.isFinite(c.close) && c.close > 0) {
      lastChartTimeMs = c.openTimeMs;
      referenceEndMs = c.openTimeMs;
      referencePrice = c.close;
      break;
    }
  }

  for (let i = usableDaily.length - 1; i >= 0; i -= 1) {
    const c = usableDaily[i];
    if (c && Number.isFinite(c.openTimeMs) && Number.isFinite(c.close) && c.close > 0) {
      if (c.openTimeMs > referenceEndMs) {
        referenceEndMs = c.openTimeMs;
      }
      if (referencePrice <= 0) {
        referencePrice = c.close;
      }
      break;
    }
  }

  if (typeof livePrice === 'number' && Number.isFinite(livePrice) && livePrice > 0 && !isReplayActive) {
    referencePrice = livePrice;
  }

  if (referenceEndMs <= 0) {
    // Allow custom coordinates even if no candles are loaded yet
    if (
      settings.coordinateMode === 'custom' &&
      typeof settings.customHighPrice === 'number' &&
      Number.isFinite(settings.customHighPrice) &&
      typeof settings.customLowPrice === 'number' &&
      Number.isFinite(settings.customLowPrice)
    ) {
      const nowSec = Math.floor(Date.now() / 1000);
      const hi = settings.customHighPrice;
      const lo = settings.customLowPrice;
      const ref = referencePrice > 0 ? referencePrice : (hi + lo) / 2;
      const span = hi - lo;
      return {
        autoHighPrice: hi,
        autoHighTimeSec: settings.customHighTimeSec ?? nowSec,
        autoLowPrice: lo,
        autoLowTimeSec: settings.customLowTimeSec ?? nowSec,
        highPrice: hi,
        highTimeSec: settings.customHighTimeSec ?? nowSec,
        lowPrice: lo,
        lowTimeSec: settings.customLowTimeSec ?? nowSec,
        midPrice: (hi + lo) / 2,
        referencePrice: ref,
        highDistancePct: hi > 0 ? ((ref - hi) / hi) * 100 : 0,
        lowDistancePct: lo > 0 ? ((ref - lo) / lo) * 100 : 0,
        rangePositionPct: span > 0 ? ((ref - lo) / span) * 100 : 50,
        windowStartMs: nowSec * 1000 - windowMs,
        windowEndMs: nowSec * 1000,
        coverageDays: 0,
        barsEvaluated: 0,
        isPartialHistory: true,
        usedDailyHistory: false,
      };
    }
    return null;
  }

  const windowStartMs = referenceEndMs - windowMs;
  const useClose = settings.source === 'close';

  let autoHighPrice = -Infinity;
  let autoHighTimeMs = 0;
  let autoLowPrice = Infinity;
  let autoLowTimeMs = 0;
  let earliestMs = Infinity;
  let latestMs = -Infinity;
  let barsEvaluated = 0;
  let usedDailyHistory = false;

  const evaluateCandle = (c: CanonicalCandle, isDaily: boolean) => {
    if (!c || !Number.isFinite(c.openTimeMs)) return;
    if (c.openTimeMs < windowStartMs || c.openTimeMs > referenceEndMs) return;
    const hi = useClose ? c.close : c.high;
    const lo = useClose ? c.close : c.low;
    if (!Number.isFinite(hi) || !Number.isFinite(lo) || hi <= 0 || lo <= 0) return;

    barsEvaluated += 1;
    if (isDaily) usedDailyHistory = true;
    if (c.openTimeMs < earliestMs) earliestMs = c.openTimeMs;
    if (c.openTimeMs > latestMs) latestMs = c.openTimeMs;

    // Prefer >= / <= on strictly newer timestamps or exact higher extreme so recent breakout timestamp wins
    if (hi > autoHighPrice || (hi === autoHighPrice && c.openTimeMs > autoHighTimeMs)) {
      autoHighPrice = hi;
      autoHighTimeMs = c.openTimeMs;
    }
    if (lo < autoLowPrice || (lo === autoLowPrice && c.openTimeMs > autoLowTimeMs)) {
      autoLowPrice = lo;
      autoLowTimeMs = c.openTimeMs;
    }
  };

  for (let i = 0; i < usableDaily.length; i += 1) {
    evaluateCandle(usableDaily[i], true);
  }
  for (let i = 0; i < chartCandles.length; i += 1) {
    evaluateCandle(chartCandles[i], false);
  }

  // Incorporate live tick breakout if active
  if (
    !isReplayActive &&
    typeof livePrice === 'number' &&
    Number.isFinite(livePrice) &&
    livePrice > 0
  ) {
    const tickTimeMs = Math.max(lastChartTimeMs, referenceEndMs);
    if (livePrice > autoHighPrice) {
      autoHighPrice = livePrice;
      autoHighTimeMs = tickTimeMs;
    }
    if (livePrice < autoLowPrice) {
      autoLowPrice = livePrice;
      autoLowTimeMs = tickTimeMs;
    }
  }

  if (!Number.isFinite(autoHighPrice) || !Number.isFinite(autoLowPrice) || barsEvaluated === 0) {
    return null;
  }

  const autoHighTimeSec = Math.floor(autoHighTimeMs / 1000);
  const autoLowTimeSec = Math.floor(autoLowTimeMs / 1000);

  const isCustom = settings.coordinateMode === 'custom';
  const highPrice =
    isCustom && typeof settings.customHighPrice === 'number' && Number.isFinite(settings.customHighPrice) && settings.customHighPrice > 0
      ? settings.customHighPrice
      : autoHighPrice;
  const lowPrice =
    isCustom && typeof settings.customLowPrice === 'number' && Number.isFinite(settings.customLowPrice) && settings.customLowPrice > 0
      ? settings.customLowPrice
      : autoLowPrice;
  const highTimeSec =
    isCustom && typeof settings.customHighTimeSec === 'number' && Number.isFinite(settings.customHighTimeSec) && settings.customHighTimeSec > 0
      ? settings.customHighTimeSec
      : autoHighTimeSec;
  const lowTimeSec =
    isCustom && typeof settings.customLowTimeSec === 'number' && Number.isFinite(settings.customLowTimeSec) && settings.customLowTimeSec > 0
      ? settings.customLowTimeSec
      : autoLowTimeSec;

  const midPrice = (highPrice + lowPrice) / 2;
  const ref = referencePrice > 0 ? referencePrice : midPrice;
  const highDistancePct = highPrice > 0 ? ((ref - highPrice) / highPrice) * 100 : 0;
  const lowDistancePct = lowPrice > 0 ? ((ref - lowPrice) / lowPrice) * 100 : 0;
  const span = highPrice - lowPrice;
  const rangePositionPct = span > 0 ? Math.max(0, Math.min(100, ((ref - lowPrice) / span) * 100)) : 50;

  const coverageDays =
    Number.isFinite(earliestMs) && Number.isFinite(latestMs) && latestMs >= earliestMs
      ? Math.max(1, Math.round((latestMs - earliestMs) / MS_PER_DAY))
      : 0;
  const expectedDays = lookbackWeeks * 7;
  const isPartialHistory = coverageDays < Math.round(expectedDays * 0.75);

  return {
    autoHighPrice,
    autoHighTimeSec,
    autoLowPrice,
    autoLowTimeSec,
    highPrice,
    highTimeSec,
    lowPrice,
    lowTimeSec,
    midPrice,
    referencePrice: ref,
    highDistancePct,
    lowDistancePct,
    rangePositionPct,
    windowStartMs,
    windowEndMs: referenceEndMs,
    coverageDays,
    barsEvaluated,
    isPartialHistory,
    usedDailyHistory,
  };
}
