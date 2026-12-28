import type { StoredCandle } from '../storage/types';
import {
  alignForexMultiHourBucketOpenMs,
  getForexMultiHourBucketCloseMs,
  getForexNyRolloverUtcHour,
  getForexNyTradingDateUtcMs,
  isForexCrypto247Symbol,
  isForexNySeries,
} from './forex-session-utils';

export type BucketScheduleMode = 'UTC' | 'NSE_IST' | 'FOREX_NY';

export type BaseResolutionTf = '1m' | '1h' | '1D';

export type CanonicalTfUnit = 's' | 'm' | 'h' | 'D' | 'W' | 'M' | 'T';

export interface ParsedCanonicalTimeframe {
  canonical: string;
  count: number;
  unit: CanonicalTfUnit;
  durationMs: number;
}

export const TIMEFRAME_UNIT_MS: Record<CanonicalTfUnit, number> = {
  T: 1_000,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  D: 86_400_000,
  W: 604_800_000,
  M: 2_592_000_000,
};

export const TIMEFRAME_MAX_COUNT: Record<CanonicalTfUnit, number> = {
  T: 100_000,
  s: 300,
  m: 1_440,
  h: 168,
  D: 365,
  W: 52,
  M: 60,
};

const CANONICAL_TF_RE = /^([1-9][0-9]{0,5})([smhDWMT])$/;
const MONDAY_EPOCH_MS = Date.UTC(1970, 0, 5, 0, 0, 0); // 1970-01-05 was Monday

export function parseCanonicalTimeframe(raw: unknown): ParsedCanonicalTimeframe | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const match = CANONICAL_TF_RE.exec(trimmed);
  if (!match) return null;
  const count = Number(match[1]);
  const unit = match[2] as CanonicalTfUnit;
  if (!Number.isInteger(count) || count < 1 || count > TIMEFRAME_MAX_COUNT[unit]) {
    return null;
  }
  return {
    canonical: `${count}${unit}`,
    count,
    unit,
    durationMs: count * TIMEFRAME_UNIT_MS[unit],
  };
}

const DUKASCOPY_OR_ALIAS_TF_MAP: Readonly<Record<string, string>> = {
  '1MIN': '1m',
  '5MIN': '5m',
  '15MIN': '15m',
  '30MIN': '30m',
  '1HOUR': '1h',
  '4HOUR': '4h',
  '1DAY': '1D',
  '1WEEK': '1W',
  '1MONTH': '1M',
};

export function normalizeTimeframeAlias(timeframe: string): string {
  const tf = String(timeframe || '').trim();
  if (!tf) return tf;
  const mapped = DUKASCOPY_OR_ALIAS_TF_MAP[tf.toUpperCase()];
  if (mapped && (tf.length > 2 || tf === tf.toUpperCase())) {
    return mapped;
  }
  const lowerDayWeek = /^([1-9][0-9]{0,5})([dw])$/.exec(tf);
  if (lowerDayWeek) {
    return `${lowerDayWeek[1]}${lowerDayWeek[2].toUpperCase()}`;
  }
  return tf;
}

export function getTimeframeDurationMs(timeframe: string): number {
  const norm = normalizeTimeframeAlias(timeframe);
  const parsed = parseCanonicalTimeframe(norm);
  return parsed ? parsed.durationMs : 60_000;
}

/**
 * Maps any derived timeframe to its single canonical base resolution in the
 * 3-Base-Resolution Engine (`1m` -> sub-hour, `1h` -> multi-hour, `1D` -> multi-day/W/M).
 * Returns `null` for base resolutions themselves (`1m`, `1h`, `1D`) and sub-minute/tick series.
 */
export function resolveCanonicalBaseTimeframe(timeframe: string): BaseResolutionTf | null {
  const norm = normalizeTimeframeAlias(timeframe);
  const parsed = parseCanonicalTimeframe(norm);
  if (!parsed) return null;
  if (parsed.unit === 'T' || parsed.unit === 's') return null;
  if (parsed.unit === 'm') {
    if (parsed.count === 1) return null;
    if (parsed.durationMs < 3_600_000) return '1m';
    if (parsed.durationMs % 3_600_000 === 0 && parsed.durationMs < 86_400_000) return '1h';
    return '1m';
  }
  if (parsed.unit === 'h') {
    if (parsed.count === 1) return null;
    if (parsed.durationMs < 86_400_000) return '1h';
    return '1D';
  }
  if (parsed.unit === 'D') {
    return parsed.count === 1 ? null : '1D';
  }
  if (parsed.unit === 'W' || parsed.unit === 'M') {
    return '1D';
  }
  return null;
}

export function resolveScheduleModeForInstrument(
  instrumentId: string,
  symbol?: string,
): { scheduleMode: BucketScheduleMode; tzOffsetMs: number } {
  const upperId = String(instrumentId || '').trim().toUpperCase();
  const upperSym = String(symbol || upperId.split(':').pop() || upperId).trim().toUpperCase();
  if ((isForexNySeries(upperId) || isForexNySeries(upperSym)) && !isForexCrypto247Symbol(upperSym)) {
    return { scheduleMode: 'FOREX_NY', tzOffsetMs: 0 };
  }
  if (
    upperId.startsWith('FYERS:') ||
    upperId.startsWith('NSE:') ||
    upperId.startsWith('BSE:') ||
    upperId.startsWith('MCX:')
  ) {
    return { scheduleMode: 'NSE_IST', tzOffsetMs: 19_800_000 };
  }
  return { scheduleMode: 'UTC', tzOffsetMs: 0 };
}

/**
 * Align any timestamp to the target timeframe bucket open boundary:
 * - Weekly (`W`): aligns cleanly to Monday 00:00 (multi-week anchored to Monday 1970-01-05)
 * - Monthly (`M`): aligns to exact calendar month multiples (`1M` = 1st of month, `3M` = quarters, `12M` = Jan 1)
 * - `tzOffsetMs`: use `19_800_000` (+05:30 IST) for NSE/BSE daily candles whose timestamps encode 00:00 IST.
 */
export function alignTimeframeBucketOpenMs(
  openTimeMs: number,
  timeframe: string,
  bucketMs: number,
  tzOffsetMs = 0,
  scheduleMode?: BucketScheduleMode,
): number {
  const normTf = normalizeTimeframeAlias(timeframe);
  const parsed = parseCanonicalTimeframe(normTf);
  const effectiveMode: BucketScheduleMode =
    scheduleMode ?? (tzOffsetMs === 19_800_000 ? 'NSE_IST' : 'UTC');

  if (parsed?.unit === 'W') {
    const shiftedMs =
      effectiveMode === 'FOREX_NY'
        ? getForexNyTradingDateUtcMs(openTimeMs)
        : openTimeMs + tzOffsetMs;
    const dt = new Date(shiftedMs);
    const dow = dt.getUTCDay();
    const diffToMonday = dow === 0 ? -6 : 1 - dow;
    const mondayMs = Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate() + diffToMonday);
    if (parsed.count === 1) return mondayMs;
    const weeksSinceEpoch = Math.floor((mondayMs - MONDAY_EPOCH_MS) / 604_800_000);
    const alignedWeeks = Math.floor(weeksSinceEpoch / parsed.count) * parsed.count;
    return MONDAY_EPOCH_MS + alignedWeeks * 604_800_000;
  }

  if (parsed?.unit === 'M') {
    const shiftedMs =
      effectiveMode === 'FOREX_NY'
        ? getForexNyTradingDateUtcMs(openTimeMs)
        : openTimeMs + tzOffsetMs;
    const dt = new Date(shiftedMs);
    const totalMonths = dt.getUTCFullYear() * 12 + dt.getUTCMonth();
    const bucketMonths = Math.floor(totalMonths / parsed.count) * parsed.count;
    const year = Math.floor(bucketMonths / 12);
    const month = bucketMonths % 12;
    return Date.UTC(year, month, 1);
  }

  if (parsed?.unit === 'D' && effectiveMode === 'FOREX_NY') {
    const dayStartUtcMs = getForexNyTradingDateUtcMs(openTimeMs);
    if (parsed.count === 1) return dayStartUtcMs;
    const dayIndex = Math.floor(dayStartUtcMs / 86_400_000);
    return Math.floor(dayIndex / parsed.count) * parsed.count * 86_400_000;
  }

  if (parsed?.unit === 'D' && tzOffsetMs !== 0) {
    const dt = new Date(openTimeMs + tzOffsetMs);
    const dayStartUtcMs = Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate());
    if (parsed.count === 1) return dayStartUtcMs;
    const dayIndex = Math.floor(dayStartUtcMs / 86_400_000);
    return Math.floor(dayIndex / parsed.count) * parsed.count * 86_400_000;
  }

  if (
    effectiveMode === 'FOREX_NY' &&
    bucketMs > 3_600_000 &&
    bucketMs < 86_400_000 &&
    bucketMs % 3_600_000 === 0
  ) {
    return alignForexMultiHourBucketOpenMs(openTimeMs, bucketMs);
  }

  // Indian NSE/BSE intraday alignment (+05:30 IST): anchor intraday m/h buckets to 09:15 IST (03:45 UTC)
  // without collapsing post-15:30 IST bars (preserves MCX 09:00-23:30 IST & extended sessions cleanly).
  if (tzOffsetMs === 19_800_000 && parsed && (parsed.unit === 'h' || parsed.unit === 'm')) {
    const ist = new Date(openTimeMs + tzOffsetMs);
    const istMid = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate());
    const openUtc = istMid - tzOffsetMs + (9 * 60 + 15) * 60_000;
    const step = Math.max(1, bucketMs);
    if (openTimeMs >= openUtc) {
      return openUtc + Math.floor((openTimeMs - openUtc) / step) * step;
    }
    return openUtc - Math.ceil((openUtc - openTimeMs) / step) * step;
  }

  if (
    effectiveMode === 'UTC' &&
    bucketMs > 3_600_000 &&
    bucketMs < 86_400_000 &&
    bucketMs % 3_600_000 === 0
  ) {
    // TradingView Crypto standard: anchor sub-daily multi-hour bars (2h..23h) to 00:00 UTC daily open
    // (identical for 24h divisors like 2h/3h/4h/6h/8h/12h; produces exact daily reset + remainder bar for 5h/7h/23h).
    const utcDayStartMs = Math.floor(openTimeMs / 86_400_000) * 86_400_000;
    return utcDayStartMs + Math.floor((openTimeMs - utcDayStartMs) / bucketMs) * bucketMs;
  }

  return Math.floor(openTimeMs / Math.max(1, bucketMs)) * Math.max(1, bucketMs);
}

export function computeTimeframeBucketCloseMs(
  bucketOpenMs: number,
  timeframe: string,
  bucketMs: number,
  scheduleMode?: BucketScheduleMode,
): number {
  const normTf = normalizeTimeframeAlias(timeframe);
  const parsed = parseCanonicalTimeframe(normTf);
  if (parsed?.unit === 'M') {
    const dt = new Date(bucketOpenMs);
    return Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + parsed.count, 1) - 1;
  }
  if (scheduleMode === 'FOREX_NY' && parsed?.unit === 'D' && parsed.count === 1) {
    return bucketOpenMs + getForexNyRolloverUtcHour(bucketOpenMs + 12 * 3_600_000) * 3_600_000 - 1;
  }
  if (
    scheduleMode === 'FOREX_NY' &&
    bucketMs > 3_600_000 &&
    bucketMs < 86_400_000 &&
    bucketMs % 3_600_000 === 0
  ) {
    return getForexMultiHourBucketCloseMs(bucketOpenMs, bucketMs) - 1;
  }
  if (
    (!scheduleMode || scheduleMode === 'UTC') &&
    bucketMs > 3_600_000 &&
    bucketMs < 86_400_000 &&
    bucketMs % 3_600_000 === 0 &&
    86_400_000 % bucketMs !== 0
  ) {
    const nextUtcDayStartMs = Math.floor(bucketOpenMs / 86_400_000) * 86_400_000 + 86_400_000;
    return Math.min(bucketOpenMs + bucketMs, nextUtcDayStartMs) - 1;
  }
  return bucketOpenMs + bucketMs - 1;
}

export function resampleStoredCandles(
  candles: readonly StoredCandle[],
  targetTimeframe: string,
  bucketMs: number,
  nowMs: number,
  tzOffsetMs = 0,
  scheduleMode?: BucketScheduleMode,
): StoredCandle[] {
  if (candles.length === 0) return [];
  const sorted = [...candles].sort((a, b) => a.openTimeMs - b.openTimeMs);
  const buckets = new Map<number, StoredCandle>();

  for (const c of sorted) {
    const bucketOpen = alignTimeframeBucketOpenMs(c.openTimeMs, targetTimeframe, bucketMs, tzOffsetMs, scheduleMode);
    const closeMs = computeTimeframeBucketCloseMs(bucketOpen, targetTimeframe, bucketMs, scheduleMode);
    const existing = buckets.get(bucketOpen);
    if (!existing) {
      buckets.set(bucketOpen, {
        ...c,
        timeframe: targetTimeframe,
        openTimeMs: bucketOpen,
        isComplete: closeMs <= nowMs,
        updatedAtMs: nowMs,
      });
    } else {
      existing.high = Math.max(existing.high, c.high);
      existing.low = Math.min(existing.low, c.low);
      existing.close = c.close;
      existing.volume += c.volume;
      if (typeof c.buyVolume === 'number') {
        existing.buyVolume = (existing.buyVolume ?? 0) + c.buyVolume;
      }
      if (typeof c.sellVolume === 'number') {
        existing.sellVolume = (existing.sellVolume ?? 0) + c.sellVolume;
      }
      if (typeof c.tradeCount === 'number' || typeof existing.tradeCount === 'number') {
        existing.tradeCount = (existing.tradeCount ?? 0) + (c.tradeCount ?? 0);
      }
      existing.isComplete = closeMs <= nowMs;
      existing.updatedAtMs = nowMs;
    }
  }

  return Array.from(buckets.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
}

/**
 * Deterministic 1m -> 1s -> Ns seed expander for Electron providers without native
 * historical 1-second REST klines (Dukascopy Forex, FYERS NSE, CoinDCX).
 */
export function expandMinuteCandlesToSeconds(
  minuteCandles: readonly StoredCandle[],
  targetTimeframe: string,
  limit: number,
): StoredCandle[] {
  const parsed = parseCanonicalTimeframe(targetTimeframe);
  if (!parsed || parsed.unit !== 's' || minuteCandles.length === 0) return [];
  const stepSec = parsed.count;
  const totalSecNeeded = Math.max(60, limit * stepSec + stepSec);
  const minutesNeeded = Math.max(2, Math.min(minuteCandles.length, Math.ceil(totalSecNeeded / 60) + 2));
  const slice = [...minuteCandles]
    .sort((a, b) => a.openTimeMs - b.openTimeMs)
    .slice(-minutesNeeded);

  const nowSecMs = Math.floor(Date.now() / 1_000) * 1_000;
  const oneSecBars: StoredCandle[] = [];
  for (let mIdx = 0; mIdx < slice.length; mIdx += 1) {
    const m = slice[mIdx];
    const open = m.open;
    const high = m.high;
    const low = m.low;
    const close = m.close;
    const bullish = close >= open;
    const firstExt = bullish ? low : high;
    const secondExt = bullish ? high : low;
    const maxSec = m.isComplete
      ? 60
      : Math.max(1, Math.min(60, Math.floor((nowSecMs - m.openTimeMs) / 1_000) + 1));
    const perSecVol = m.volume > 0 ? m.volume / maxSec : 0;
    let prevPx = open;
    for (let s = 0; s < maxSec; s += 1) {
      const frac = maxSec <= 1 ? 1 : s / (maxSec - 1);
      let target: number;
      if (frac <= 0.3) {
        target = open + (firstExt - open) * (frac / 0.3);
      } else if (frac <= 0.72) {
        target = firstExt + (secondExt - firstExt) * ((frac - 0.3) / 0.42);
      } else {
        target = secondExt + (close - secondExt) * ((frac - 0.72) / 0.28);
      }
      const barOpen = prevPx;
      const barClose = s === maxSec - 1 ? close : target;
      const barHigh = Math.min(high, Math.max(barOpen, barClose));
      const barLow = Math.max(low, Math.min(barOpen, barClose));
      prevPx = barClose;
      const openTimeMs = m.openTimeMs + s * 1_000;
      oneSecBars.push({
        ...m,
        timeframe: '1s',
        openTimeMs,
        open: barOpen,
        high: barHigh,
        low: barLow,
        close: barClose,
        volume: Number(perSecVol.toFixed(6)),
        buyVolume: typeof m.buyVolume === 'number' ? Number((m.buyVolume / maxSec).toFixed(6)) : undefined,
        sellVolume: typeof m.sellVolume === 'number' ? Number((m.sellVolume / maxSec).toFixed(6)) : undefined,
        isComplete: m.isComplete || s < maxSec - 1,
        source: `${m.source || 'derived'}_1s_seed`,
        updatedAtMs: m.updatedAtMs,
      });
    }
  }

  if (stepSec === 1) {
    return oneSecBars.slice(-limit);
  }
  return resampleStoredCandles(oneSecBars, targetTimeframe, parsed.durationMs, Date.now()).slice(-limit);
}
