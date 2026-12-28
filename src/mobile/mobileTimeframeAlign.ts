/**
 * Mobile-Only Market-Aware Timeframe Bucket Alignment, Countdown, & Spike Sanitization.
 *
 * Aligns every canonical Mobile timeframe (`1m, 3m, 5m, 15m, 30m, 1h, 2h, 4h, 8h, 12h, 1D, 1W, 1M, 12M`)
 * to institutional session boundaries per exchange/asset class without altering Desktop/Web:
 *  - Crypto (`CRYPTO_UTC`): Exact UTC epoch multiples, Monday `1W`, 1st-of-month `1M`, Jan-1 `12M`.
 *  - Forex / Metals (`FOREX_NY`): `1m..1h` UTC, `2h/4h/8h/12h` anchored to NY 17:00 rollover
 *    (`22:00 UTC` EST winter / `21:00 UTC` EDT summer), Mon-Fri `1D`, Monday `1W`, 1st `1M`, Jan-1 `12M`.
 *  - Indian Markets (`NSE_IST`): Intraday `1m..12h` anchored to `09:15 IST` (`03:45 UTC`),
 *    closing at `15:30 IST` (`10:00 UTC`), IST calendar `1D`/`1W`/`1M`/`12M`.
 */

import type { CanonicalCandle, Timeframe } from '../types/market';
import {
  TIMEFRAME_UNIT_OPTIONS,
  parseTimeframeInput,
  sortTimeframesAscending,
  type TimeframeUnit,
} from '../utils/timeframe';

export type MobileMarketAlignKind = 'CRYPTO_UTC' | 'FOREX_NY' | 'NSE_IST';

export const MOBILE_CUSTOM_TF_STORAGE_KEY = 'insiderview_custom_timeframes_v1';
export const MOBILE_ALLOWED_CUSTOM_UNITS: ReadonlyArray<TimeframeUnit> = ['m', 'h', 'D', 'W', 'M'];
export const MOBILE_CUSTOM_UNIT_OPTIONS = TIMEFRAME_UNIT_OPTIONS.filter((opt) =>
  MOBILE_ALLOWED_CUSTOM_UNITS.includes(opt.unit),
);

const MOBILE_NATIVE_TIMEFRAMES = new Set<string>([
  '1m',
  '3m',
  '5m',
  '15m',
  '30m',
  '1h',
  '2h',
  '4h',
  '6h',
  '8h',
  '12h',
  '1D',
  '1W',
  '1M',
  '12M',
]);

export interface MobileParsedCustomTf {
  canonical: Timeframe;
  count: number;
  unit: 'm' | 'h' | 'D' | 'W' | 'M';
  label: string;
}

/**
 * Validates and canonicalizes a Mobile custom timeframe input (either combined string like "45m"/"3h"
 * or numeric value + unit). Strictly rejects seconds ('s'), ticks ('T'), zero, negative, or out-of-range values.
 */
export function parseMobileCustomTimeframeInput(
  rawValue: string,
  fallbackUnit?: TimeframeUnit,
): { ok: true; parsed: MobileParsedCustomTf } | { ok: false; error: string } {
  const trimmed = String(rawValue || '').trim();
  if (!trimmed) {
    return { ok: false, error: 'Enter a number (e.g. 10m, 45m, 3h, 2M).' };
  }
  // Reject explicit seconds or tick suffixes with clear user guidance
  if (/(?:s|sec|secs|second|seconds|t|tick|ticks)$/i.test(trimmed)) {
    return { ok: false, error: 'Seconds and tick intervals are not supported on Mobile. Use m, h, D, W, or M.' };
  }
  if (/^0+(?:[a-zA-Z]*)$/.test(trimmed) || trimmed.startsWith('-')) {
    return { ok: false, error: 'Interval must be a positive whole number (>= 1).' };
  }
  const hasExplicitUnit = /[a-zA-Z]$/.test(trimmed);
  const candidateStr =
    hasExplicitUnit || !fallbackUnit ? trimmed : `${trimmed}${fallbackUnit}`;
  const parsed = parseTimeframeInput(candidateStr);
  if (!parsed) {
    return { ok: false, error: 'Invalid timeframe. Enter a whole number with m, h, D, W, or M.' };
  }
  if (parsed.unit === 's' || parsed.unit === 'T') {
    return { ok: false, error: 'Seconds and tick intervals are not supported on Mobile. Use m, h, D, W, or M.' };
  }
  if (!MOBILE_ALLOWED_CUSTOM_UNITS.includes(parsed.unit)) {
    return { ok: false, error: 'Supported custom units on Mobile are m, h, D, W, and M.' };
  }
  return {
    ok: true,
    parsed: {
      canonical: parsed.canonical as Timeframe,
      count: parsed.count,
      unit: parsed.unit as 'm' | 'h' | 'D' | 'W' | 'M',
      label: parsed.label,
    },
  };
}

export function sanitizeMobileCustomTimeframes(raw: unknown): Timeframe[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const valid: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const res = parseMobileCustomTimeframeInput(item);
    if (!res.ok) continue;
    if (seen.has(res.parsed.canonical)) continue;
    seen.add(res.parsed.canonical);
    valid.push(res.parsed.canonical);
    if (valid.length >= 12) break;
  }
  return sortTimeframesAscending(valid) as Timeframe[];
}

function getSafeWebStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage && typeof window.localStorage.getItem === 'function') {
      return window.localStorage;
    }
    if (typeof localStorage !== 'undefined' && localStorage && typeof localStorage.getItem === 'function') {
      return localStorage;
    }
  } catch {
    // Ignore restricted storage access
  }
  return null;
}

export function loadSavedMobileCustomTimeframes(fallbackList?: unknown): Timeframe[] {
  const fromFallback = sanitizeMobileCustomTimeframes(fallbackList);
  try {
    const store = getSafeWebStorage();
    if (!store) return fromFallback;
    const raw = store.getItem(MOBILE_CUSTOM_TF_STORAGE_KEY);
    if (raw === null) return fromFallback;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return sanitizeMobileCustomTimeframes(parsed);
    }
    return fromFallback;
  } catch {
    return fromFallback;
  }
}

export function persistMobileCustomTimeframes(list: readonly Timeframe[]): void {
  try {
    const store = getSafeWebStorage();
    if (!store) return;
    store.setItem(MOBILE_CUSTOM_TF_STORAGE_KEY, JSON.stringify(sanitizeMobileCustomTimeframes(list)));
  } catch {
    // Ignore storage quota errors
  }
}

export interface MobileBaseFetchPlan {
  baseTf: Timeframe;
  needsResample: boolean;
  multiplier: number;
}

/**
 * Chooses the coarsest native base interval that cleanly divides `timeframe` so Mobile
 * custom timeframes (e.g. `2m`, `7m`, `10m`, `45m`, `3h`, `2D`, `2W`) minimize network payload
 * while preserving exact OHLCV resampling fidelity across Crypto, NSE/MCX, and Forex/CFDs.
 */
export function resolveMobileBaseFetchPlan(tf: Timeframe | string): MobileBaseFetchPlan {
  const trimmed = String(tf || '1h').trim();
  if (MOBILE_NATIVE_TIMEFRAMES.has(trimmed)) {
    return { baseTf: trimmed as Timeframe, needsResample: false, multiplier: 1 };
  }
  const parsed = parseTimeframeInput(trimmed);
  if (!parsed) {
    return { baseTf: '1h', needsResample: false, multiplier: 1 };
  }
  if (parsed.unit === 's') {
    return { baseTf: '1s', needsResample: parsed.count > 1, multiplier: parsed.count };
  }
  if (parsed.unit === 'm') {
    if (parsed.count % 30 === 0) return { baseTf: '30m', needsResample: true, multiplier: parsed.count / 30 };
    if (parsed.count % 15 === 0) return { baseTf: '15m', needsResample: true, multiplier: parsed.count / 15 };
    if (parsed.count % 5 === 0) return { baseTf: '5m', needsResample: true, multiplier: parsed.count / 5 };
    return { baseTf: '1m', needsResample: true, multiplier: parsed.count };
  }
  if (parsed.unit === 'h') {
    return { baseTf: '1h', needsResample: true, multiplier: parsed.count };
  }
  if (parsed.unit === 'D') {
    return { baseTf: '1D', needsResample: true, multiplier: parsed.count };
  }
  if (parsed.unit === 'W') {
    return { baseTf: '1W', needsResample: true, multiplier: parsed.count };
  }
  if (parsed.unit === 'M') {
    return { baseTf: '1M', needsResample: true, multiplier: parsed.count };
  }
  return { baseTf: '1h', needsResample: false, multiplier: 1 };
}

export interface MobileAlignEntryLike {
  id?: string;
  symbol: string;
  provider: string;
}

const IST_OFFSET_MS = 19_800_000; // +05:30 IST
const NSE_OPEN_UTC_MIN_IN_IST_DAY = 9 * 60 + 15; // 09:15 IST
const NSE_CLOSE_UTC_MIN_IN_IST_DAY = 15 * 60 + 30; // 15:30 IST
const MONDAY_EPOCH_MS = Date.UTC(1970, 0, 5, 0, 0, 0);

export const CRYPTO_247_SYMBOLS = new Set([
  'BTCUSD',
  'ETHUSD',
  'SOLUSD',
  'XRPUSD',
  'BNBUSD',
  'LTCUSD',
  'DOGEUSD',
  'ADAUSD',
]);

export function isMobileOptionEntry(
  entry: Partial<Pick<MobileAlignEntryLike, 'id' | 'symbol' | 'provider'>>,
): boolean {
  const upperId = String(entry.id || '').trim().toUpperCase();
  if (upperId.startsWith('NSE_OPT:') || upperId.startsWith('COINDCX_OPT:') || upperId.startsWith('BSE_OPT:')) {
    return true;
  }
  const sym = String(entry.symbol || '').trim().toUpperCase();
  return /\s+(?:CE|PE|CALL|PUT|C|P)$/.test(sym) && /\d/.test(sym);
}

export function resolveMobileMarketAlignKind(
  entry: Pick<MobileAlignEntryLike, 'provider' | 'symbol'>,
): MobileMarketAlignKind {
  const prov = String(entry.provider || '').trim().toUpperCase();
  if (prov === 'FYERS' || prov === 'NSE' || prov === 'BSE') {
    return 'NSE_IST';
  }
  if (prov === 'EXNESS_API' || prov === 'FOREX') {
    const sym = String(entry.symbol || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (CRYPTO_247_SYMBOLS.has(sym)) {
      return 'CRYPTO_UTC';
    }
    return 'FOREX_NY';
  }
  return 'CRYPTO_UTC';
}

export function timeframeToMobileMs(tf: Timeframe | string): number {
  const trimmed = String(tf || '').trim();
  switch (trimmed) {
    case '1s': return 1_000;
    case '5s': return 5_000;
    case '10s': return 10_000;
    case '15s': return 15_000;
    case '30s': return 30_000;
    case '45s': return 45_000;
    case '1m': return 60_000;
    case '2m': return 120_000;
    case '3m': return 180_000;
    case '5m': return 300_000;
    case '10m': return 600_000;
    case '15m': return 900_000;
    case '30m': return 1_800_000;
    case '45m': return 2_700_000;
    case '1h': return 3_600_000;
    case '2h': return 7_200_000;
    case '3h': return 10_800_000;
    case '4h': return 14_400_000;
    case '6h': return 21_600_000;
    case '8h': return 28_800_000;
    case '12h': return 43_200_000;
    case '1D':
    case '1d': return 86_400_000;
    case '1W':
    case '1w': return 604_800_000;
    case '1M': return 2_592_000_000;
    case '3M': return 7_776_000_000;
    case '6M': return 15_552_000_000;
    case '12M': return 31_536_000_000;
    default: {
      const parsed = parseTimeframeInput(trimmed);
      if (!parsed) return 3_600_000;
      if (parsed.unit === 's') return parsed.count * 1_000;
      if (parsed.unit === 'm') return parsed.count * 60_000;
      if (parsed.unit === 'h') return parsed.count * 3_600_000;
      if (parsed.unit === 'D') return parsed.count * 86_400_000;
      if (parsed.unit === 'W') return parsed.count * 604_800_000;
      if (parsed.unit === 'M') return parsed.count * 2_592_000_000;
      return 3_600_000;
    }
  }
}

function getNthSundayOfMonthUtcMs(
  year: number,
  monthZeroBased: number,
  nth: number,
  utcHour: number,
): number {
  const firstDow = new Date(Date.UTC(year, monthZeroBased, 1)).getUTCDay();
  const firstSunDate = 1 + ((7 - firstDow) % 7);
  return Date.UTC(year, monthZeroBased, firstSunDate + (nth - 1) * 7, utcHour, 0, 0, 0);
}

/**
 * NY 17:00 FX rollover hour in UTC:
 *  - `21` during US EDT (2nd Sunday March 07:00 UTC -> 1st Sunday November 06:00 UTC)
 *  - `22` during US EST (rest of year)
 */
export function getForexNyRolloverUtcHour(tsMs: number): 21 | 22 {
  const dt = new Date(tsMs);
  const year = dt.getUTCFullYear();
  const dstStartMs = getNthSundayOfMonthUtcMs(year, 2, 2, 7);
  const dstEndMs = getNthSundayOfMonthUtcMs(year, 10, 1, 6);
  return tsMs >= dstStartMs && tsMs < dstEndMs ? 21 : 22;
}

function getForexNyTradingDayStartMs(tsMs: number): number {
  const d = new Date(tsMs);
  const todayMidnightMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const rolloverToday = getForexNyRolloverUtcHour(todayMidnightMs + 12 * 3_600_000);
  const todayRolloverMs = todayMidnightMs + rolloverToday * 3_600_000;
  if (tsMs >= todayRolloverMs) {
    return todayRolloverMs;
  }
  const prevMidnightMs = todayMidnightMs - 86_400_000;
  const rolloverPrev = getForexNyRolloverUtcHour(prevMidnightMs + 12 * 3_600_000);
  return prevMidnightMs + rolloverPrev * 3_600_000;
}

export function isNseMarketOpenIst(tsMs = Date.now()): boolean {
  const ist = new Date(tsMs + IST_OFFSET_MS);
  const dow = ist.getUTCDay();
  if (dow === 0 || dow === 6) return false;
  const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return mins >= NSE_OPEN_UTC_MIN_IN_IST_DAY && mins < NSE_CLOSE_UTC_MIN_IN_IST_DAY;
}

export function isForexHolidayClosedUtcForAlign(tsMs = Date.now()): boolean {
  const d = new Date(tsMs);
  const todayMidUtcMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const rolloverHour = getForexNyRolloverUtcHour(tsMs);
  const tradingDateMs =
    tsMs >= todayMidUtcMs + rolloverHour * 3_600_000
      ? todayMidUtcMs + 86_400_000
      : todayMidUtcMs;
  const td = new Date(tradingDateMs);
  const m = td.getUTCMonth() + 1;
  const day = td.getUTCDate();
  return (m === 12 && day === 25) || (m === 1 && day === 1);
}

export function isForexWeekendClosedUtcForAlign(tsMs = Date.now()): boolean {
  const d = new Date(tsMs);
  const day = d.getUTCDay();
  const hr = d.getUTCHours();
  const rolloverHour = getForexNyRolloverUtcHour(tsMs);
  if (day === 6) return true;
  if (day === 5 && hr >= rolloverHour) return true;
  if (day === 0 && hr < rolloverHour) return true;
  if (isForexHolidayClosedUtcForAlign(tsMs)) return true;
  return false;
}

/**
 * Returns `true` when the instrument's exchange session is currently open for live trading:
 *  - `CRYPTO_UTC`: 24/7 open
 *  - `NSE_IST`: Mon–Fri 09:15–15:30 IST
 *  - `FOREX_NY`: Sun 17:00 NY – Fri 17:00 NY (closed over weekend)
 */
export function isMobileMarketOpen(
  entry: Pick<MobileAlignEntryLike, 'provider' | 'symbol'>,
  nowMs = Date.now(),
): boolean {
  const kind = resolveMobileMarketAlignKind(entry);
  if (kind === 'NSE_IST') {
    return isNseMarketOpenIst(nowMs);
  }
  if (kind === 'FOREX_NY') {
    return !isForexWeekendClosedUtcForAlign(nowMs);
  }
  return true;
}

function getForexNyTradingDateMidnightUtcMs(tsMs: number): number {
  const d = new Date(tsMs);
  const dow = d.getUTCDay();
  const todayMidnightMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const rolloverHour = getForexNyRolloverUtcHour(tsMs);
  const todayRolloverMs = todayMidnightMs + rolloverHour * 3_600_000;
  if (tsMs >= todayRolloverMs) {
    const nextMid = todayMidnightMs + 86_400_000;
    const nextDow = new Date(nextMid).getUTCDay();
    // Friday evening after NY close or Saturday belongs to Monday's session open
    if (nextDow === 6) return nextMid + 2 * 86_400_000;
    if (nextDow === 0) return nextMid + 86_400_000;
    return nextMid;
  }
  // Saturday 00:00..rollover or Sunday before rollover: snap Saturday to Monday, Sunday pre-rollover to Monday
  if (dow === 6) return todayMidnightMs + 2 * 86_400_000;
  if (dow === 0) return todayMidnightMs + 86_400_000;
  return todayMidnightMs;
}

function snapToMondayUtcMs(midnightUtcMs: number): number {
  const dt = new Date(midnightUtcMs);
  const dow = dt.getUTCDay();
  const diffToMon = dow === 0 ? -6 : 1 - dow;
  return Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate() + diffToMon);
}

function getNseSessionOpenUtcMs(tsMs: number): {
  istDayMidnightUtcMs: number;
  sessionOpenUtcMs: number;
  sessionCloseUtcMs: number;
} {
  const ist = new Date(tsMs + IST_OFFSET_MS);
  const istDayMidnightAsUtc = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate());
  const utcDayBaseMs = istDayMidnightAsUtc - IST_OFFSET_MS;
  return {
    istDayMidnightUtcMs: istDayMidnightAsUtc,
    sessionOpenUtcMs: utcDayBaseMs + NSE_OPEN_UTC_MIN_IN_IST_DAY * 60_000,
    sessionCloseUtcMs: utcDayBaseMs + NSE_CLOSE_UTC_MIN_IN_IST_DAY * 60_000,
  };
}

/**
 * Aligns any epoch timestamp `tsMs` into its exact Mobile chart candle open timestamp
 * according to the instrument's market schedule (`CRYPTO_UTC`, `FOREX_NY`, `NSE_IST`).
 */
export function alignMobileCandleBucketOpenMs(
  tsMs: number,
  timeframe: Timeframe | string,
  entry: Pick<MobileAlignEntryLike, 'provider' | 'symbol'>,
): number {
  const tf = String(timeframe || '1h').trim();
  const kind = resolveMobileMarketAlignKind(entry);
  const parsed = parseTimeframeInput(tf);
  const tfMs = timeframeToMobileMs(tf);
  const isMonthUnit = parsed?.unit === 'M';
  const monthCount = isMonthUnit ? parsed.count : 1;
  const isWeekUnit = parsed?.unit === 'W';
  const weekCount = isWeekUnit ? parsed.count : 1;
  const isDayUnit = parsed?.unit === 'D';
  const dayCount = isDayUnit ? parsed.count : 1;
  const isMultiHourSubDaily =
    parsed?.unit === 'h' && tfMs > 3_600_000 && tfMs < 86_400_000;

  if (kind === 'NSE_IST') {
    const { istDayMidnightUtcMs, sessionOpenUtcMs, sessionCloseUtcMs } = getNseSessionOpenUtcMs(tsMs);
    if (isMonthUnit) {
      const ist = new Date(tsMs + IST_OFFSET_MS);
      const bucketMonth = Math.floor(ist.getUTCMonth() / monthCount) * monthCount;
      return Date.UTC(ist.getUTCFullYear(), bucketMonth, 1);
    }
    if (isWeekUnit) {
      if (weekCount === 1) return snapToMondayUtcMs(istDayMidnightUtcMs);
      const spanMs = weekCount * 604_800_000;
      const monMs = snapToMondayUtcMs(istDayMidnightUtcMs);
      return Math.floor((monMs - MONDAY_EPOCH_MS) / spanMs) * spanMs + MONDAY_EPOCH_MS;
    }
    if (isDayUnit) {
      if (dayCount === 1) return istDayMidnightUtcMs;
      const spanMs = dayCount * 86_400_000;
      return Math.floor(istDayMidnightUtcMs / spanMs) * spanMs;
    }
    if (tfMs >= 7 * 3_600_000 && tfMs < 86_400_000) {
      return sessionOpenUtcMs;
    }
    if (tsMs <= sessionOpenUtcMs) {
      return sessionOpenUtcMs;
    }
    const clampedTs = tsMs >= sessionCloseUtcMs ? sessionCloseUtcMs - 1 : tsMs;
    return sessionOpenUtcMs + Math.floor((clampedTs - sessionOpenUtcMs) / tfMs) * tfMs;
  }

  if (kind === 'FOREX_NY') {
    if (isMonthUnit) {
      const td = new Date(getForexNyTradingDateMidnightUtcMs(tsMs));
      const bucketMonth = Math.floor(td.getUTCMonth() / monthCount) * monthCount;
      return Date.UTC(td.getUTCFullYear(), bucketMonth, 1);
    }
    if (isWeekUnit) {
      const monMs = snapToMondayUtcMs(getForexNyTradingDateMidnightUtcMs(tsMs));
      if (weekCount === 1) return monMs;
      const spanMs = weekCount * 604_800_000;
      return Math.floor((monMs - MONDAY_EPOCH_MS) / spanMs) * spanMs + MONDAY_EPOCH_MS;
    }
    if (isDayUnit) {
      const tradingMid = getForexNyTradingDateMidnightUtcMs(tsMs);
      if (dayCount === 1) return tradingMid;
      const spanMs = dayCount * 86_400_000;
      return Math.floor(tradingMid / spanMs) * spanMs;
    }
    if (isMultiHourSubDaily) {
      const sessionStartMs = getForexNyTradingDayStartMs(tsMs);
      const offset = Math.max(0, tsMs - sessionStartMs);
      return sessionStartMs + Math.floor(offset / tfMs) * tfMs;
    }
    // 1m..1h (including custom minute intervals like 2m, 7m, 10m, 45m) align on UTC multiples
    return Math.floor(tsMs / tfMs) * tfMs;
  }

  // CRYPTO_UTC
  if (isMonthUnit) {
    const d = new Date(tsMs);
    const bucketMonth = Math.floor(d.getUTCMonth() / monthCount) * monthCount;
    return Date.UTC(d.getUTCFullYear(), bucketMonth, 1);
  }
  if (isWeekUnit) {
    const spanMs = weekCount * 604_800_000;
    return Math.floor((tsMs - MONDAY_EPOCH_MS) / spanMs) * spanMs + MONDAY_EPOCH_MS;
  }
  if (isMultiHourSubDaily) {
    const utcDayStartMs = Math.floor(tsMs / 86_400_000) * 86_400_000;
    return utcDayStartMs + Math.floor((tsMs - utcDayStartMs) / tfMs) * tfMs;
  }
  return Math.floor(tsMs / tfMs) * tfMs;
}

/**
 * Returns the exact closing boundary timestamp (exclusive end, ms) for a Mobile candle bucket.
 */
export function getMobileCandleCloseTimeMs(
  bucketOpenMs: number,
  timeframe: Timeframe | string,
  entry: Pick<MobileAlignEntryLike, 'provider' | 'symbol'>,
): number {
  const tf = String(timeframe || '1h').trim();
  const kind = resolveMobileMarketAlignKind(entry);
  const parsed = parseTimeframeInput(tf);
  const tfMs = timeframeToMobileMs(tf);
  const isMonthUnit = parsed?.unit === 'M';
  const monthCount = isMonthUnit ? parsed.count : 1;
  const isWeekUnit = parsed?.unit === 'W';
  const weekCount = isWeekUnit ? parsed.count : 1;
  const isDayUnit = parsed?.unit === 'D';
  const dayCount = isDayUnit ? parsed.count : 1;
  const isMultiHourSubDaily =
    parsed?.unit === 'h' && tfMs > 3_600_000 && tfMs < 86_400_000;

  if (isMonthUnit) {
    const d = new Date(bucketOpenMs);
    const nextMonthStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + monthCount, 1);
    if (kind === 'FOREX_NY') {
      const lastDayMid = nextMonthStart - 86_400_000;
      const rolloverHour = getForexNyRolloverUtcHour(lastDayMid + 12 * 3_600_000);
      return lastDayMid + rolloverHour * 3_600_000;
    }
    return nextMonthStart;
  }
  if (isWeekUnit) {
    if (kind === 'FOREX_NY') {
      const sundayMid = bucketOpenMs + (weekCount * 7 - 1) * 86_400_000;
      const rolloverHour = getForexNyRolloverUtcHour(sundayMid + 12 * 3_600_000);
      return sundayMid + rolloverHour * 3_600_000;
    }
    return bucketOpenMs + weekCount * 604_800_000;
  }
  if (kind === 'FOREX_NY' && isDayUnit) {
    const lastDayMid = bucketOpenMs + (dayCount - 1) * 86_400_000;
    const rolloverHour = getForexNyRolloverUtcHour(lastDayMid + 12 * 3_600_000);
    return lastDayMid + rolloverHour * 3_600_000;
  }
  if (kind === 'FOREX_NY' && isMultiHourSubDaily) {
    // Anchor from bucket's own NY session start so late-session buckets (e.g. 11h/23h near NY 17:00) never jump past two rollovers!
    const sessionStart = getForexNyTradingDayStartMs(bucketOpenMs);
    const nextDayStart = getForexNyTradingDayStartMs(sessionStart + 26 * 3_600_000);
    const nominalEnd = bucketOpenMs + tfMs;
    if (nextDayStart > bucketOpenMs && nextDayStart < nominalEnd && nominalEnd - nextDayStart <= tfMs) {
      return nextDayStart;
    }
    return nominalEnd;
  }
  if (kind === 'NSE_IST') {
    if (isDayUnit) {
      const lastDayMid = bucketOpenMs + (dayCount - 1) * 86_400_000;
      return lastDayMid - IST_OFFSET_MS + NSE_CLOSE_UTC_MIN_IN_IST_DAY * 60_000;
    }
    const { sessionCloseUtcMs } = getNseSessionOpenUtcMs(bucketOpenMs);
    if (tfMs >= 7 * 3_600_000 && tfMs < 86_400_000) {
      return sessionCloseUtcMs;
    }
    return Math.min(bucketOpenMs + tfMs, sessionCloseUtcMs > bucketOpenMs ? sessionCloseUtcMs : bucketOpenMs + tfMs);
  }
  if (kind === 'CRYPTO_UTC' && isMultiHourSubDaily && 86_400_000 % tfMs !== 0) {
    const nextUtcDayStartMs = Math.floor(bucketOpenMs / 86_400_000) * 86_400_000 + 86_400_000;
    return Math.min(bucketOpenMs + tfMs, nextUtcDayStartMs);
  }
  return bucketOpenMs + tfMs;
}

function padTwo(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/**
 * Computes exact Mobile countdown string until the current live candle closes,
 * synced to `CRYPTO_UTC` / `FOREX_NY` / `NSE_IST` session rules.
 */
export function formatMobileCandleCountdown(
  timeframe: Timeframe | string,
  latestCandleOpenTimeMs: number | null,
  entry: Pick<MobileAlignEntryLike, 'provider' | 'symbol'>,
  nowMs = Date.now(),
  options?: { includeSeconds?: boolean },
): string | null {
  const tf = String(timeframe || '').trim();
  if (!tf) return null;

  const kind = resolveMobileMarketAlignKind(entry);
  if (kind === 'FOREX_NY' && isForexWeekendClosedUtcForAlign(nowMs)) {
    return null;
  }
  if (kind === 'NSE_IST' && !isNseMarketOpenIst(nowMs)) {
    return null;
  }

  let activeOpenMs = alignMobileCandleBucketOpenMs(nowMs, tf, entry);
  if (
    latestCandleOpenTimeMs !== null &&
    Number.isFinite(latestCandleOpenTimeMs) &&
    latestCandleOpenTimeMs > 0
  ) {
    const alignedCandidate = alignMobileCandleBucketOpenMs(latestCandleOpenTimeMs, tf, entry);
    const candidateCloseMs = getMobileCandleCloseTimeMs(alignedCandidate, tf, entry);
    if (candidateCloseMs > nowMs && alignedCandidate <= nowMs + 60_000) {
      activeOpenMs = alignedCandidate;
    }
  }

  let nextCloseMs = getMobileCandleCloseTimeMs(activeOpenMs, tf, entry);
  if (nextCloseMs <= nowMs) {
    // Roll forward to active wall-clock bucket if bar is past close
    const freshOpen = alignMobileCandleBucketOpenMs(nowMs, tf, entry);
    const freshClose = getMobileCandleCloseTimeMs(freshOpen, tf, entry);
    nextCloseMs = freshClose > nowMs ? freshClose : nowMs + timeframeToMobileMs(tf);
  }

  const remainSec = Math.max(0, Math.floor((nextCloseMs - nowMs) / 1000));
  const days = Math.floor(remainSec / 86_400);
  const hrs = Math.floor((remainSec % 86_400) / 3_600);
  const mins = Math.floor((remainSec % 3_600) / 60);
  const secs = remainSec % 60;

  if (options?.includeSeconds === false) {
    if (days > 0) {
      return hrs > 0 ? `${days}d ${hrs}h` : `${days}d`;
    }
    if (hrs > 0) {
      return mins > 0 ? `${hrs}h ${padTwo(mins)}m` : `${hrs}h`;
    }
    if (mins > 0) {
      return `${mins}m`;
    }
    return '<1m';
  }

  if (days > 0) {
    return `${days}d ${padTwo(hrs)}:${padTwo(mins)}:${padTwo(secs)}`;
  }
  const intervalSec = Math.round(timeframeToMobileMs(tf) / 1000);
  if (intervalSec >= 3_600 || hrs > 0) {
    return `${padTwo(hrs)}:${padTwo(mins)}:${padTwo(secs)}`;
  }
  return `${padTwo(mins)}:${padTwo(secs)}`;
}

/**
 * Rejects impossible single-tick jumps caused by cross-symbol contamination or malformed feeds.
 */
export function isMobileLiveTickPlausible(
  prevPrice: number | null | undefined,
  nextPrice: number,
  entry: Pick<MobileAlignEntryLike, 'provider' | 'symbol'> & { id?: string },
): boolean {
  if (!Number.isFinite(nextPrice) || nextPrice <= 0) return false;
  if (typeof prevPrice !== 'number' || !Number.isFinite(prevPrice) || prevPrice <= 0) {
    return true;
  }
  // Option strikes (especially expiry-day / low-premium NSE & CoinDCX options) routinely jump >15%-200%
  if (isMobileOptionEntry(entry)) {
    return Math.abs(nextPrice - prevPrice) / prevPrice <= 4.0;
  }
  const kind = resolveMobileMarketAlignKind(entry);
  const maxJumpRatio = kind === 'CRYPTO_UTC' ? 0.40 : 0.15;
  return Math.abs(nextPrice - prevPrice) / prevPrice <= maxJumpRatio;
}

/**
 * Strict Mobile candle cleaner:
 *  1. Drops cross-symbol (`instrumentId`) or cross-timeframe (`timeframe`) stray candles & invalid OHLC.
 *  2. Drops isolated scale-outlier bars (e.g. an XRPUSDT `0.78` bar injected into EURNZD `2.00` cache).
 *  3. Re-aligns bucket timestamps via `alignMobileCandleBucketOpenMs` and collapses overlaps ascending.
 *  4. Self-heals poisoned cross-symbol giant wicks (e.g. open/low = `0.78`, close = `2.00586`) by snapping
 *     abnormal wicks/open onto the healthy neighbor/close band while preserving genuine market volatility.
 */
export function sanitizeAndAlignMobileCandles(
  candles: readonly CanonicalCandle[],
  entry: Pick<MobileAlignEntryLike, 'id' | 'provider' | 'symbol'>,
  timeframe: Timeframe,
): CanonicalCandle[] {
  if (!Array.isArray(candles) || candles.length === 0) return [];
  const kind = resolveMobileMarketAlignKind(entry);
  const isOption = isMobileOptionEntry(entry);
  const isTraditional = kind !== 'CRYPTO_UTC' && !isOption;

  const validOwned: CanonicalCandle[] = [];
  for (const c of candles) {
    if (!c) continue;
    if (entry.id && c.instrumentId && c.instrumentId !== entry.id) continue;
    if (c.timeframe && c.timeframe !== timeframe) continue;
    if (
      !Number.isFinite(c.openTimeMs) ||
      !Number.isFinite(c.open) ||
      !Number.isFinite(c.high) ||
      !Number.isFinite(c.low) ||
      !Number.isFinite(c.close) ||
      c.open <= 0 ||
      c.high <= 0 ||
      c.low <= 0 ||
      c.close <= 0
    ) {
      continue;
    }
    validOwned.push(c);
  }
  if (validOwned.length === 0) return [];

  // Sort ascending first so neighbor checks are deterministic
  const sortedAll = [...validOwned].sort((a, b) => a.openTimeMs - b.openTimeMs);
  const buckets = new Map<number, CanonicalCandle>();

  // Local-neighbor isolated-spike filter (preserves multi-year 1W/1M/12M trend history
  // while rejecting 1-2 bar cross-symbol contaminations like EURNZD 2.005 -> XRP 0.78).
  const spikeLimit = isOption ? 4.0 : isTraditional ? 0.35 : 0.65;
  const isOutlierRatio = (a: number, b: number, limit: number) =>
    a > 0 && b > 0 && (a / b > 1 + limit || b / a > 1 + limit);
  const neighborConsistent = (a: number, b: number) =>
    a > 0 && b > 0 && Math.abs(a - b) / Math.max(a, b) <= 0.35;

  const sorted: CanonicalCandle[] = [];
  for (let i = 0; i < sortedAll.length; i += 1) {
    const bar = sortedAll[i];
    const prev = sorted.length > 0 ? sorted[sorted.length - 1] : null;
    const next = i + 1 < sortedAll.length ? sortedAll[i + 1] : null;
    if (prev && next && isOutlierRatio(bar.close, prev.close, spikeLimit) && isOutlierRatio(bar.close, next.close, spikeLimit) && neighborConsistent(prev.close, next.close)) {
      continue;
    }
    if (!next && prev && isOutlierRatio(bar.close, prev.close, spikeLimit) && sorted.length >= 2) {
      const prev2 = sorted[sorted.length - 2];
      if (neighborConsistent(prev.close, prev2.close)) {
        continue;
      }
    }
    sorted.push(bar);
  }
  if (sorted.length === 0) return [];

  const maxWickDeviation = isOption ? 4.0 : isTraditional ? 0.18 : 0.60;

  for (let i = 0; i < sorted.length; i += 1) {
    const raw = sorted[i];
    const prevNeighborClose = i > 0 ? sorted[i - 1].close : i + 1 < sorted.length ? sorted[i + 1].close : raw.close;
    const refClose = prevNeighborClose;

    let o = raw.open;
    let h = Math.max(raw.high, raw.open, raw.close);
    let l = Math.min(raw.low, raw.open, raw.close);
    const c = raw.close;

    // Detect single-candle poisoned wick/open (like XRP 0.7833 merged into EURNZD 2.00586)
    if (refClose > 0) {
      const lowRatioDev = (refClose - l) / refClose;
      const highRatioDev = (h - refClose) / refClose;
      const closeDevFromRef = Math.abs(c - refClose) / refClose;
      if (closeDevFromRef <= maxWickDeviation && (lowRatioDev > maxWickDeviation || highRatioDev > maxWickDeviation)) {
        if (Math.abs(o - refClose) / refClose > maxWickDeviation) {
          o = prevNeighborClose;
        }
        const safeFloor = refClose * (1 - maxWickDeviation * 0.5);
        const safeCeil = refClose * (1 + maxWickDeviation * 0.5);
        if (l < safeFloor) l = Math.min(o, c);
        if (h > safeCeil) h = Math.max(o, c);
        h = Math.max(h, o, c);
        l = Math.min(l, o, c);
      }
    }

    const bucketOpen = alignMobileCandleBucketOpenMs(raw.openTimeMs, timeframe, entry);
    const existing = buckets.get(bucketOpen);
    if (!existing) {
      buckets.set(bucketOpen, {
        ...raw,
        instrumentId: entry.id ?? raw.instrumentId,
        symbol: entry.symbol,
        timeframe,
        openTimeMs: bucketOpen,
        open: o,
        high: h,
        low: l,
        close: c,
        _lastSubOpenTimeMs: raw.openTimeMs,
      } as CanonicalCandle & { _lastSubOpenTimeMs?: number });
    } else {
      const existingTyped = existing as CanonicalCandle & { _lastSubOpenTimeMs?: number; _subBarCount?: number };
      const preferIncoming =
        raw.source !== 'idb_cache' &&
        (existing.source === 'idb_cache' || raw.ingestedAt >= existing.ingestedAt);
      const isSingleSubBar = (existingTyped._subBarCount ?? 1) <= 1;
      if (raw.openTimeMs === existingTyped._lastSubOpenTimeMs && preferIncoming && isSingleSubBar) {
        buckets.set(bucketOpen, {
          ...raw,
          instrumentId: entry.id ?? raw.instrumentId,
          symbol: entry.symbol,
          timeframe,
          openTimeMs: bucketOpen,
          open: o,
          high: h,
          low: l,
          close: c,
          _lastSubOpenTimeMs: raw.openTimeMs,
          _subBarCount: 1,
        } as CanonicalCandle & { _lastSubOpenTimeMs?: number; _subBarCount?: number });
      } else {
        existing.high = Math.max(existing.high, h);
        existing.low = Math.min(existing.low, l);
        existing.close = c;
        // Sum volumes when collapsing distinct sub-bars into a higher TF bucket (e.g. 12 x 1M -> 12M);
        // keep Math.max when merging duplicate updates for the exact same openTimeMs.
        const rawHasSplit =
          typeof raw.buyVolume === 'number' &&
          typeof raw.sellVolume === 'number' &&
          Number.isFinite(raw.buyVolume) &&
          Number.isFinite(raw.sellVolume);
        if (raw.openTimeMs !== existingTyped._lastSubOpenTimeMs) {
          existing.volume = (Number.isFinite(existing.volume) ? existing.volume : 0) + (Number.isFinite(raw.volume) ? raw.volume : 0);
          if (rawHasSplit) {
            existing.buyVolume = (Number.isFinite(existing.buyVolume) ? existing.buyVolume! : 0) + raw.buyVolume!;
            existing.sellVolume = (Number.isFinite(existing.sellVolume) ? existing.sellVolume! : 0) + raw.sellVolume!;
          }
          existingTyped._lastSubOpenTimeMs = raw.openTimeMs;
          existingTyped._subBarCount = (existingTyped._subBarCount ?? 1) + 1;
        } else {
          const prevVol = Number.isFinite(existing.volume) ? existing.volume : 0;
          const nextVol = Number.isFinite(raw.volume) ? raw.volume : 0;
          existing.volume = Math.max(prevVol, nextVol);
          if (rawHasSplit) {
            existing.buyVolume = Math.max(Number.isFinite(existing.buyVolume) ? existing.buyVolume! : 0, raw.buyVolume!);
            existing.sellVolume = Math.max(Number.isFinite(existing.sellVolume) ? existing.sellVolume! : 0, raw.sellVolume!);
          }
        }
        existing.isComplete = existing.isComplete && raw.isComplete;
        existing.ingestedAt = raw.ingestedAt > existing.ingestedAt ? raw.ingestedAt : existing.ingestedAt;
      }
    }
  }

  const aligned = Array.from(buckets.values())
    .map((b) => {
      const copy = { ...b } as CanonicalCandle & { _lastSubOpenTimeMs?: number; _subBarCount?: number };
      delete copy._lastSubOpenTimeMs;
      delete copy._subBarCount;
      return copy;
    })
    .sort((a, b) => a.openTimeMs - b.openTimeMs);

  const alignTfMs = timeframeToMobileMs(timeframe);
  const nonClosed =
    kind === 'FOREX_NY' && alignTfMs > 0 && alignTfMs < 86_400_000
      ? aligned.filter((bar) => {
          const openClosed = isForexWeekendClosedUtcForAlign(bar.openTimeMs);
          if (!openClosed) return true;
          const endClosed = isForexWeekendClosedUtcForAlign(bar.openTimeMs + alignTfMs - 1);
          return !endClosed;
        })
      : aligned;
  const cleaned =
    kind === 'FOREX_NY' && alignTfMs > 0 && alignTfMs <= 4 * 3_600_000
      ? repairMobileForexRolloverSpikes(nonClosed, alignTfMs)
      : nonClosed;

  return normalizeMobileCandleContinuity(cleaned, entry, timeframe);
}

function isInMobileForexRolloverWindowMs(tsMs: number, tfMs: number): boolean {
  if (!Number.isFinite(tsMs) || tsMs <= 0 || tfMs <= 0 || tfMs > 4 * 3_600_000) return false;
  const rolloverHour = getForexNyRolloverUtcHour(tsMs);
  const dt = new Date(tsMs);
  const dayUtcMs = Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate());
  const rolloverMs = dayUtcMs + rolloverHour * 3_600_000;
  const barEndMs = tsMs + tfMs;
  if (barEndMs >= rolloverMs - 60 * 60_000 && tsMs <= rolloverMs + 75 * 60_000) return true;
  const prevRolloverMs = rolloverMs - 86_400_000;
  return tsMs <= prevRolloverMs + 75 * 60_000;
}

/**
 * Surgically clamps artificial Dukascopy `offer_side=B` (raw BID) downward spread blowouts
 * occurring strictly during the NY 17:00 bank rollover window when price snaps straight back
 * post-rollover, giving TradingView-clean Forex charts across Web & Mobile.
 */
export function repairMobileForexRolloverSpikes(
  candles: readonly CanonicalCandle[],
  tfMs: number,
): CanonicalCandle[] {
  if (candles.length < 5 || tfMs <= 0 || tfMs > 4 * 3_600_000) {
    return candles.slice();
  }
  const out = candles.map((c) => ({ ...c }));
  const inRollover = new Uint8Array(out.length);
  for (let i = 0; i < out.length; i += 1) {
    if (isInMobileForexRolloverWindowMs(out[i].openTimeMs, tfMs)) {
      inRollover[i] = 1;
    }
  }
  const maxAnchorLook = Math.max(4, Math.min(24, Math.ceil((270 * 60_000) / tfMs)));

  for (let i = 1; i < out.length - 1; i += 1) {
    if (!inRollover[i]) continue;
    let prevIdx = -1;
    for (let k = i - 1; k >= Math.max(0, i - maxAnchorLook); k -= 1) {
      if (!inRollover[k]) {
        prevIdx = k;
        break;
      }
    }
    let nextIdx = -1;
    for (let k = i + 1; k <= Math.min(out.length - 1, i + maxAnchorLook); k += 1) {
      if (!inRollover[k]) {
        nextIdx = k;
        break;
      }
    }
    if (prevIdx < 0 || nextIdx < 0) continue;

    const localRanges: number[] = [];
    for (let k = Math.max(0, i - 16); k <= Math.min(out.length - 1, i + 16); k += 1) {
      if (inRollover[k]) continue;
      const r = out[k].high - out[k].low;
      if (Number.isFinite(r) && r > 0) localRanges.push(r);
    }
    if (localRanges.length < 3) continue;
    localRanges.sort((a, b) => a - b);
    const medRange = localRanges[Math.floor(localRanges.length * 0.5)];
    if (!Number.isFinite(medRange) || medRange <= 0) continue;

    const prevBar = out[prevIdx];
    const nextBar = out[nextIdx];
    const bar = out[i];
    const bridgeRefLow = Math.min(prevBar.close, nextBar.open, nextBar.close);
    const bridgeMid = (prevBar.close + nextBar.close) * 0.5;
    if (!(bridgeMid > 0)) continue;

    const downExcursion = bridgeRefLow - bar.low;
    const bodySize = Math.abs(bar.close - bar.open);
    const bodyBottom = Math.min(bar.open, bar.close);
    const lowerWick = bodyBottom - bar.low;
    const neighborLowFloor = Math.min(prevBar.low, nextBar.low);
    const isClassicHourlyRolloverWick =
      tfMs >= 3_600_000 &&
      bodySize <= medRange * 1.15 &&
      bar.low < neighborLowFloor - medRange * 0.55 &&
      lowerWick > Math.max(medRange * 1.5, bridgeMid * 0.0012);
    const minSpikeThreshold = isClassicHourlyRolloverWick
      ? Math.max(medRange * 1.5, bridgeMid * 0.0012)
      : Math.max(medRange * 2.8, bridgeMid * 0.001);
    if (downExcursion <= minSpikeThreshold) continue;

    const netDirectionalMove = Math.abs(nextBar.close - prevBar.close);
    if (netDirectionalMove > downExcursion * 0.45) continue;

    const floorLow = neighborLowFloor - medRange * (isClassicHourlyRolloverWick ? 0.35 : 0.45);
    const clampedLow = Math.max(bar.low, floorLow);
    const clampedOpen = bar.open < floorLow ? Math.max(bar.open, bridgeRefLow - medRange * 0.25) : bar.open;
    const clampedClose = bar.close < floorLow ? Math.max(bar.close, bridgeRefLow - medRange * 0.25) : bar.close;
    bar.open = clampedOpen;
    bar.close = clampedClose;
    bar.low = Math.min(clampedLow, clampedOpen, clampedClose);
    bar.high = Math.max(bar.high, clampedOpen, clampedClose);
  }
  return out;
}

/**
 * Resamples base-interval candles (e.g. `1m`, `5m`, `15m`, `1h`, `1D`, `1W`) into any target
 * custom Mobile timeframe (e.g. `2m`, `7m`, `10m`, `45m`, `3h`, `6h`, `2D`, `2W`) using exact
 * market-aware session boundaries (`CRYPTO_UTC`, DST-aware `FOREX_NY` 17:00 rollover, `NSE_IST` 09:15 open).
 */
export function resampleMobileCandles(
  baseCandles: readonly CanonicalCandle[],
  targetTimeframe: Timeframe,
  entry: Pick<MobileAlignEntryLike, 'id' | 'provider' | 'symbol'>,
  nowMs = Date.now(),
): CanonicalCandle[] {
  if (!Array.isArray(baseCandles) || baseCandles.length === 0) return [];
  const sorted = [...baseCandles]
    .filter(
      (c) =>
        c &&
        Number.isFinite(c.openTimeMs) &&
        Number.isFinite(c.open) &&
        Number.isFinite(c.high) &&
        Number.isFinite(c.low) &&
        Number.isFinite(c.close) &&
        c.open > 0 &&
        c.high > 0 &&
        c.low > 0 &&
        c.close > 0,
    )
    .sort((a, b) => a.openTimeMs - b.openTimeMs);
  if (sorted.length === 0) return [];

  const buckets = new Map<number, CanonicalCandle>();
  for (const bar of sorted) {
    const bucketOpen = alignMobileCandleBucketOpenMs(bar.openTimeMs, targetTimeframe, entry);
    const closeBoundary = getMobileCandleCloseTimeMs(bucketOpen, targetTimeframe, entry);
    const existing = buckets.get(bucketOpen);
    if (!existing) {
      buckets.set(bucketOpen, {
        ...bar,
        instrumentId: entry.id ?? bar.instrumentId,
        symbol: entry.symbol,
        timeframe: targetTimeframe,
        openTimeMs: bucketOpen,
        high: Math.max(bar.high, bar.open, bar.close),
        low: Math.min(bar.low, bar.open, bar.close),
        volume: Number.isFinite(bar.volume) && bar.volume >= 0 ? bar.volume : 0,
        isComplete: closeBoundary <= nowMs && bar.isComplete !== false,
      });
    } else {
      existing.high = Math.max(existing.high, bar.high, bar.open, bar.close);
      existing.low = Math.min(existing.low, bar.low, bar.open, bar.close);
      existing.close = bar.close;
      existing.volume =
        (Number.isFinite(existing.volume) ? existing.volume : 0) +
        (Number.isFinite(bar.volume) && bar.volume >= 0 ? bar.volume : 0);
      if (
        typeof bar.buyVolume === 'number' &&
        typeof bar.sellVolume === 'number' &&
        Number.isFinite(bar.buyVolume) &&
        Number.isFinite(bar.sellVolume)
      ) {
        existing.buyVolume = (Number.isFinite(existing.buyVolume) ? existing.buyVolume! : 0) + bar.buyVolume;
        existing.sellVolume = (Number.isFinite(existing.sellVolume) ? existing.sellVolume! : 0) + bar.sellVolume;
      }
      existing.isComplete = closeBoundary <= nowMs && existing.isComplete && bar.isComplete !== false;
      if (bar.ingestedAt > existing.ingestedAt) {
        existing.ingestedAt = bar.ingestedAt;
      }
    }
  }

  const resampled = Array.from(buckets.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
  return sanitizeAndAlignMobileCandles(resampled, entry, targetTimeframe);
}

/**
 * Eliminates artificial intra-session open gaps (thin-book CoinDCX INR, NY rollover Bid spread
 * widening on Forex/Metals, Yahoo NSE same-day micro-gaps) while STRICTLY preserving genuine
 * market-closed session gaps (NSE overnight/daily gaps & Forex weekend gaps).
 */
export function normalizeMobileCandleContinuity(
  candles: readonly CanonicalCandle[],
  entry: Pick<MobileAlignEntryLike, 'provider' | 'symbol'>,
  timeframe: Timeframe | string,
): CanonicalCandle[] {
  if (candles.length < 2) return [...candles];
  const kind = resolveMobileMarketAlignKind(entry);
  const tf = String(timeframe || '1h').trim();
  const tfMs = timeframeToMobileMs(tf);
  const isMonthlyOrYearly = tf === '1M' || tf === '12M';
  const out: CanonicalCandle[] = [{ ...candles[0] }];

  for (let i = 1; i < candles.length; i += 1) {
    const prev = out[out.length - 1];
    const cur = { ...candles[i] };
    const diffMs = cur.openTimeMs - prev.openTimeMs;
    const prevClose = prev.close;

    if (prevClose > 0 && cur.open > 0 && cur.open !== prevClose && diffMs > 0) {
      const gapRatio = Math.abs(cur.open - prevClose) / prevClose;
      let shouldChain = false;

      if (kind === 'CRYPTO_UTC') {
        const maxContigMs = isMonthlyOrYearly ? 375 * 86_400_000 : tfMs * 1.5;
        shouldChain = diffMs <= maxContigMs && gapRatio <= 0.025;
      } else if (kind === 'FOREX_NY') {
        if (tfMs < 86_400_000) {
          const maxIntraWeekMs = Math.max(tfMs * 1.5, 4 * 3_600_000);
          shouldChain = diffMs <= maxIntraWeekMs && gapRatio <= 0.006;
        } else if (tf === '1D' || tf === '1d') {
          shouldChain = diffMs <= 36 * 3_600_000 && gapRatio <= 0.006;
        }
      } else if (kind === 'NSE_IST') {
        if (tfMs < 86_400_000 && diffMs <= tfMs * 1.5) {
          const prevDay = Math.floor((prev.openTimeMs + IST_OFFSET_MS) / 86_400_000);
          const curDay = Math.floor((cur.openTimeMs + IST_OFFSET_MS) / 86_400_000);
          shouldChain = prevDay === curDay && gapRatio <= 0.008;
        }
      }

      if (shouldChain) {
        cur.open = prevClose;
        cur.high = Math.max(cur.high, prevClose, cur.close);
        cur.low = Math.min(cur.low, prevClose, cur.close);
      }
    }

    out.push(cur);
  }
  return out;
}
