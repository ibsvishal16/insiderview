import type { CanonicalCandle } from '../types/market';
import {
  getNominalTimeframeDurationSec,
  isForexNyInstrument,
  type CandleCountdownMarketContext,
} from '../utils/timeframe';

export type PeriodMarketMode = 'CRYPTO_UTC' | 'FOREX_NY' | 'INDIA_IST';
export type PeriodMarketContext = CandleCountdownMarketContext | string | null | undefined;
export type PeriodAlignmentOverride = 'auto' | 'utc' | 'ny' | 'ist';
export type PeriodTierKind = 'day' | 'week' | 'month' | 'year';

const PERIOD_TIER_DURATION_SEC: Readonly<Record<PeriodTierKind, number>> = {
  day: 86_400, // 1D (24h)
  week: 604_800, // 1W (7D)
  month: 2_592_000, // 1M (30D)
  year: 31_104_000, // 12M (1Y)
};

/**
 * Returns true ONLY when the active chart timeframe is STRICTLY LOWER than the
 * requested period tier (never renders lines on the same or higher timeframe):
 * - Day   (< 1D): visible on 1s..12h; hidden on 1D, 2D, 1W, 1M+
 * - Week  (< 1W): visible on 1s..1D, 3D; hidden on 1W, 2W, 1M+
 * - Month (< 1M): visible on 1s..1W, 2W; hidden on 1M, 3M, 12M+
 * - Year  (< 1Y): visible on 1s..6M; hidden on 12M+
 */
export function isPeriodTierAllowedForTimeframe(
  kind: PeriodTierKind,
  timeframe?: string | null,
): boolean {
  const raw = String(timeframe || '').trim();
  if (!raw) return true;
  const tfSec = getNominalTimeframeDurationSec(raw);
  if (tfSec === null || !Number.isFinite(tfSec) || tfSec <= 0) {
    return true;
  }
  return tfSec < PERIOD_TIER_DURATION_SEC[kind];
}

export function resolveEffectivePeriodMarketMode(
  alignment: PeriodAlignmentOverride | undefined,
  marketContext?: PeriodMarketContext | PeriodMarketMode,
): PeriodMarketMode {
  if (alignment === 'utc') return 'CRYPTO_UTC';
  if (alignment === 'ny') return 'FOREX_NY';
  if (alignment === 'ist') return 'INDIA_IST';
  return resolvePeriodMarketMode(marketContext);
}

export interface VerticalSeparatorRenderItem {
  id: string;
  timeMs: number;
  x: number;
  kind: 'day' | 'week' | 'month' | 'year';
  label: string;
  color: string;
  dashArray: string;
  strokeWidth: number;
}

export type PeriodLevelKind =
  | 'DO'
  | 'WO'
  | 'MO'
  | 'YO'
  | 'PDH'
  | 'PDL'
  | 'PWH'
  | 'PWL'
  | 'PMH'
  | 'PML'
  | 'PYH'
  | 'PYL';

export interface PeriodOpenLevelRenderItem {
  id: string;
  kind: PeriodLevelKind;
  label: string;
  price: number;
  priceText: string;
  y: number;
  startX: number;
  endX: number;
  color: string;
  dashArray: string;
  strokeWidth: number;
  isCurrent: boolean;
}

export interface PeriodSeparatorsRenderData {
  verticalSeparators: VerticalSeparatorRenderItem[];
  openLevels: PeriodOpenLevelRenderItem[];
}

export interface PeriodAnchorOpens {
  dayOpen?: number;
  dayOpenTimeSec?: number;
  dayKey?: number;
  weekOpen?: number;
  weekOpenTimeSec?: number;
  weekKey?: number;
  monthOpen?: number;
  monthOpenTimeSec?: number;
  monthKey?: number;
  yearOpen?: number;
  yearOpenTimeSec?: number;
  yearKey?: number;
  prevDayHigh?: number;
  prevDayLow?: number;
  prevDayTimeSec?: number;
  prevWeekHigh?: number;
  prevWeekLow?: number;
  prevWeekTimeSec?: number;
  prevMonthHigh?: number;
  prevMonthLow?: number;
  prevMonthTimeSec?: number;
  prevYearHigh?: number;
  prevYearLow?: number;
  prevYearTimeSec?: number;
  marketMode?: PeriodMarketMode;
}

export interface PeriodKeys {
  dayKey: number;
  weekKey: number;
  monthKey: number;
  year: number;
  month: number; // 0-indexed (0=Jan..11=Dec)
  day: number; // 1..31
  dowMon0: number; // 0=Mon..6=Sun
}

export interface PeriodBoundaryEntry {
  index: number;
  openTimeMs: number;
  timeSec: number;
  openPrice: number;
  highPrice: number;
  lowPrice: number;
  dayKey: number;
  weekKey: number;
  monthKey: number;
  year: number;
  month: number;
  day: number;
  dowMon0: number;
  dayLabel: string;
  weekLabel: string;
  monthLabel: string;
  yearLabel: string;
}

export interface PeriodBoundaryIndex {
  length: number;
  firstMs: number;
  lastMs: number;
  lastOpen: number;
  lastHigh: number;
  lastLow: number;
  mode: PeriodMarketMode;
  latestKeys: PeriodKeys;
  dayBoundaries: PeriodBoundaryEntry[];
  weekBoundaries: PeriodBoundaryEntry[];
  monthBoundaries: PeriodBoundaryEntry[];
  yearBoundaries: PeriodBoundaryEntry[];
}

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const IST_OFFSET_MS = 330 * 60_000; // UTC+5:30

const MONTH_NAMES = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

// Indexed by dowMon0: 0=Mon..6=Sun
const DAY_NAMES_MON0 = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

/**
 * Exact O(1) allocation-free Gregorian civil calendar conversion from Unix day number
 * (`dayKey = Math.floor(utcMs / 86_400_000)`, where 1970-01-01 => 0).
 * Howard Hinnant's civil-from-days algorithm.
 */
function utcCivilFromDayKey(dayKey: number): { year: number; month: number; day: number } {
  const z = dayKey + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097; // [0, 146096]
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365,
  );
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100)); // [0, 365]
  const mp = Math.floor((5 * doy + 2) / 153); // [0, 11]
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1; // [1, 31]
  const month = mp + (mp < 10 ? 3 : -9) - 1; // [0, 11]
  const year = y + (month <= 1 ? 1 : 0);
  return { year, month, day };
}

function periodKeysFromUtcDayKey(dayKey: number): PeriodKeys {
  const dowMon0 = (((dayKey + 3) % 7) + 7) % 7; // 1970-01-01 (day 0) was Thursday (3)
  const weekKey = dayKey - dowMon0;
  const { year, month, day } = utcCivilFromDayKey(dayKey);
  const monthKey = year * 12 + month;
  return { dayKey, weekKey, monthKey, year, month, day, dowMon0 };
}

// Per-year US DST transition cache (2nd Sunday in March 07:00 UTC -> 1st Sunday in Nov 06:00 UTC)
// Eliminates all Date allocations inside Forex NY rollover calculations.
const US_DST_BOUNDS_CACHE = new Map<number, { startUtcMs: number; endUtcMs: number }>();

function getUsDstBoundsForYear(year: number): { startUtcMs: number; endUtcMs: number } {
  let bounds = US_DST_BOUNDS_CACHE.get(year);
  if (!bounds) {
    const marchFirstDow = new Date(Date.UTC(year, 2, 1)).getUTCDay();
    const secondSunMarch = 1 + ((7 - marchFirstDow) % 7) + 7;
    const novFirstDow = new Date(Date.UTC(year, 10, 1)).getUTCDay();
    const firstSunNov = 1 + ((7 - novFirstDow) % 7);
    bounds = {
      startUtcMs: Date.UTC(year, 2, secondSunMarch, 7, 0, 0),
      endUtcMs: Date.UTC(year, 10, firstSunNov, 6, 0, 0),
    };
    US_DST_BOUNDS_CACHE.set(year, bounds);
  }
  return bounds;
}

function getUsDstNyRolloverUtcHourFast(tsMs: number): 21 | 22 {
  const { year } = utcCivilFromDayKey(Math.floor(tsMs / DAY_MS));
  const { startUtcMs, endUtcMs } = getUsDstBoundsForYear(year);
  return tsMs >= startUtcMs && tsMs < endUtcMs ? 21 : 22;
}

function getForexNyTradingDayStartMsFast(tsMs: number): number {
  const utcDay = Math.floor(tsMs / DAY_MS);
  const todayMidUtcMs = utcDay * DAY_MS;
  const todayRolloverHour = getUsDstNyRolloverUtcHourFast(todayMidUtcMs + 12 * HOUR_MS);
  const todayRolloverMs = todayMidUtcMs + todayRolloverHour * HOUR_MS;
  if (tsMs >= todayRolloverMs) {
    return todayRolloverMs;
  }
  const prevMidUtcMs = todayMidUtcMs - DAY_MS;
  const prevRolloverHour = getUsDstNyRolloverUtcHourFast(prevMidUtcMs + 12 * HOUR_MS);
  return prevMidUtcMs + prevRolloverHour * HOUR_MS;
}

/**
 * Resolves the trading-day rollover calendar for period separators & periodic breaks:
 * - `'INDIA_IST'` for FYERS / NSE / BSE / MCX (IST UTC+5:30 trading calendar)
 * - `'FOREX_NY'` for Forex / Metals / Energy / Index CFDs (DST-aware NY 17:00 rollover:
 *   Sunday 22:00 UTC EST / 21:00 UTC EDT opens Monday's trading day & week)
 * - `'CRYPTO_UTC'` for 24/7 Crypto & default UTC markets (00:00 UTC, Monday–Sunday week)
 */
export function resolvePeriodMarketMode(
  marketContext?: PeriodMarketContext | PeriodMarketMode,
): PeriodMarketMode {
  if (marketContext === 'CRYPTO_UTC' || marketContext === 'FOREX_NY' || marketContext === 'INDIA_IST') {
    return marketContext;
  }
  if (!marketContext) return 'CRYPTO_UTC';

  const ctx: CandleCountdownMarketContext =
    typeof marketContext === 'string'
      ? { instrumentId: marketContext, symbol: marketContext }
      : marketContext;

  const instUpper = String(ctx.instrumentId || '').trim().toUpperCase();
  const symUpper = String(ctx.symbol || '').trim().toUpperCase();
  const provUpper = String(ctx.provider || '').trim().toUpperCase();

  if (
    provUpper === 'FYERS' ||
    provUpper === 'NSE' ||
    provUpper === 'BSE' ||
    provUpper === 'MCX' ||
    instUpper.startsWith('FYERS:') ||
    instUpper.startsWith('NSE:') ||
    instUpper.startsWith('BSE:') ||
    instUpper.startsWith('MCX:') ||
    symUpper.startsWith('NSE:') ||
    symUpper.startsWith('BSE:') ||
    symUpper.startsWith('MCX:')
  ) {
    return 'INDIA_IST';
  }

  if (isForexNyInstrument(ctx)) {
    return 'FOREX_NY';
  }

  return 'CRYPTO_UTC';
}

export function getUtcPeriodKeys(timeMs: number): {
  dayKey: number;
  weekKey: number;
  monthKey: number;
} {
  const { dayKey, weekKey, monthKey } = periodKeysFromUtcDayKey(Math.floor(timeMs / DAY_MS));
  return { dayKey, weekKey, monthKey };
}

/**
 * Computes market-aware Day, Monday-anchored Week, and Month period keys
 * with zero `Date` object allocations per call.
 */
export function getMarketPeriodKeys(
  timeMs: number,
  marketContextOrMode?: PeriodMarketContext | PeriodMarketMode,
): PeriodKeys {
  const mode = resolvePeriodMarketMode(marketContextOrMode);
  if (mode === 'INDIA_IST') {
    return periodKeysFromUtcDayKey(Math.floor((timeMs + IST_OFFSET_MS) / DAY_MS));
  }
  if (mode === 'FOREX_NY') {
    // NY trading day opens at 21:00 UTC (EDT) / 22:00 UTC (EST) the evening BEFORE
    // its calendar trading date (e.g., Sunday 22:00 UTC = Monday's trading session).
    // Adding +12h lands squarely at 09:00/10:00 UTC on the canonical NY trading date
    // for BOTH intraday bars AND 00:00 UTC or 21:00/22:00 UTC Forex 1D bars.
    const nyStartMs = getForexNyTradingDayStartMsFast(timeMs);
    return periodKeysFromUtcDayKey(Math.floor((nyStartMs + 12 * HOUR_MS) / DAY_MS));
  }
  return periodKeysFromUtcDayKey(Math.floor(timeMs / DAY_MS));
}

function formatBoundaryLabels(keys: PeriodKeys): {
  dayLabel: string;
  weekLabel: string;
  monthLabel: string;
  yearLabel: string;
} {
  return {
    dayLabel: `${DAY_NAMES_MON0[keys.dowMon0]} ${keys.day}`,
    weekLabel: `Week ${keys.day} ${MONTH_NAMES[keys.month]}`,
    monthLabel: `${MONTH_NAMES[keys.month]} ${keys.year}`,
    yearLabel: `${keys.year}`,
  };
}

function isDailyOrHigherTimeframe(timeframe: string): boolean {
  const tfSec = getNominalTimeframeDurationSec(timeframe);
  if (tfSec !== null && Number.isFinite(tfSec)) {
    return tfSec >= 86_400;
  }
  const tf = String(timeframe || '').trim();
  return tf.endsWith('D') || tf.endsWith('d') || tf.endsWith('W') || tf.endsWith('w') || tf.endsWith('M');
}

function isNaturalDayStart(timeMs: number, mode: PeriodMarketMode): boolean {
  if (mode === 'FOREX_NY') {
    const nyStartMs = getForexNyTradingDayStartMsFast(timeMs);
    const offsetMs = timeMs - nyStartMs;
    // Within 60m of NY 17:00 rollover (covers 22:00 UTC FX & 23:00 UTC Metals CME reopen)
    // OR exact 00:00 UTC normalized daily bar
    return (
      (offsetMs >= 0 && offsetMs <= HOUR_MS) ||
      (((timeMs % DAY_MS) + DAY_MS) % DAY_MS) === 0
    );
  }
  if (mode === 'INDIA_IST') {
    const istMsOfDay = (((timeMs + IST_OFFSET_MS) % DAY_MS) + DAY_MS) % DAY_MS;
    // Covers 00:00 IST, 05:30 IST (00:00 UTC daily bars), MCX 09:00 IST, NSE/BSE 09:15 IST
    return istMsOfDay <= (9 * 60 + 30) * 60_000;
  }
  return (((timeMs % DAY_MS) + DAY_MS) % DAY_MS) === 0;
}

function isNaturalPeriodStart(
  timeMs: number,
  keys: PeriodKeys,
  mode: PeriodMarketMode,
  kind: 'day' | 'week' | 'month' | 'year',
  timeframe: string,
): boolean {
  if (isDailyOrHigherTimeframe(timeframe)) {
    if (kind === 'day') return true;
    if (kind === 'week') return keys.dowMon0 === 0;
    if (kind === 'year') return keys.month === 0 && keys.day <= 3;
    return keys.day === 1;
  }
  const dayStart = isNaturalDayStart(timeMs, mode);
  if (kind === 'day') return dayStart;
  if (kind === 'week') return keys.dowMon0 === 0 && dayStart;
  if (kind === 'year') return keys.month === 0 && keys.day <= 3 && dayStart;
  return keys.day === 1 && dayStart;
}

// Per-array WeakMap cache: scans candles ONCE per array + market mode, making every
// 60–120fps pan/zoom frame O(1) for Period Separators and O(K_boundaries) for Periodic/Session Breaks.
const PERIOD_BOUNDARY_CACHE = new WeakMap<
  readonly CanonicalCandle[],
  Map<PeriodMarketMode, PeriodBoundaryIndex>
>();

export function getOrBuildPeriodBoundaryIndex(
  candles: readonly CanonicalCandle[],
  marketContextOrMode?: PeriodMarketContext | PeriodMarketMode,
): PeriodBoundaryIndex | null {
  if (!candles || candles.length === 0) return null;
  const mode = resolvePeriodMarketMode(marketContextOrMode);

  const first = candles[0];
  const last = candles[candles.length - 1];
  const firstMs = first?.openTimeMs ?? NaN;
  const lastMs = last?.openTimeMs ?? NaN;
  const lastOpen = last?.open ?? NaN;
  const lastHigh = last?.high ?? NaN;
  const lastLow = last?.low ?? NaN;

  let perModeMap = PERIOD_BOUNDARY_CACHE.get(candles);
  const cached = perModeMap?.get(mode);
  if (
    cached &&
    cached.length === candles.length &&
    cached.firstMs === firstMs &&
    cached.lastMs === lastMs &&
    cached.lastOpen === lastOpen &&
    cached.lastHigh === lastHigh &&
    cached.lastLow === lastLow
  ) {
    return cached;
  }

  const dayBoundaries: PeriodBoundaryEntry[] = [];
  const weekBoundaries: PeriodBoundaryEntry[] = [];
  const monthBoundaries: PeriodBoundaryEntry[] = [];
  const yearBoundaries: PeriodBoundaryEntry[] = [];

  let prevDayKey = Number.NaN;
  let prevWeekKey = Number.NaN;
  let prevMonthKey = Number.NaN;
  let prevYear = Number.NaN;
  let curDayEntry: PeriodBoundaryEntry | null = null;
  let curWeekEntry: PeriodBoundaryEntry | null = null;
  let curMonthEntry: PeriodBoundaryEntry | null = null;
  let curYearEntry: PeriodBoundaryEntry | null = null;
  let latestKeys: PeriodKeys | null = null;

  const makeEntry = (
    idx: number,
    tMs: number,
    c: CanonicalCandle,
    keys: PeriodKeys,
    labels: ReturnType<typeof formatBoundaryLabels>,
  ): PeriodBoundaryEntry => ({
    index: idx,
    openTimeMs: tMs,
    timeSec: Math.floor(tMs / 1000),
    openPrice: c.open,
    highPrice: Number.isFinite(c.high) ? c.high : c.open,
    lowPrice: Number.isFinite(c.low) ? c.low : c.open,
    dayKey: keys.dayKey,
    weekKey: keys.weekKey,
    monthKey: keys.monthKey,
    year: keys.year,
    month: keys.month,
    day: keys.day,
    dowMon0: keys.dowMon0,
    dayLabel: labels.dayLabel,
    weekLabel: labels.weekLabel,
    monthLabel: labels.monthLabel,
    yearLabel: labels.yearLabel,
  });

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (!c || !Number.isFinite(c.openTimeMs)) continue;
    const tMs = c.openTimeMs;
    const keys = getMarketPeriodKeys(tMs, mode);
    latestKeys = keys;

    const isFirst = Number.isNaN(prevDayKey);
    const isNewDay = isFirst || keys.dayKey !== prevDayKey;
    const isNewWeek = isFirst || keys.weekKey !== prevWeekKey;
    const isNewMonth = isFirst || keys.monthKey !== prevMonthKey;
    const isNewYear = isFirst || keys.year !== prevYear;

    if (isNewDay || isNewWeek || isNewMonth || isNewYear) {
      const labels = formatBoundaryLabels(keys);
      if (isNewDay) {
        curDayEntry = makeEntry(i, tMs, c, keys, labels);
        dayBoundaries.push(curDayEntry);
      }
      if (isNewWeek) {
        curWeekEntry = makeEntry(i, tMs, c, keys, labels);
        weekBoundaries.push(curWeekEntry);
      }
      if (isNewMonth) {
        curMonthEntry = makeEntry(i, tMs, c, keys, labels);
        monthBoundaries.push(curMonthEntry);
      }
      if (isNewYear) {
        curYearEntry = makeEntry(i, tMs, c, keys, labels);
        yearBoundaries.push(curYearEntry);
      }
    }

    const hi = Number.isFinite(c.high) ? c.high : c.open;
    const lo = Number.isFinite(c.low) ? c.low : c.open;
    if (curDayEntry) {
      if (hi > curDayEntry.highPrice) curDayEntry.highPrice = hi;
      if (lo < curDayEntry.lowPrice) curDayEntry.lowPrice = lo;
    }
    if (curWeekEntry) {
      if (hi > curWeekEntry.highPrice) curWeekEntry.highPrice = hi;
      if (lo < curWeekEntry.lowPrice) curWeekEntry.lowPrice = lo;
    }
    if (curMonthEntry) {
      if (hi > curMonthEntry.highPrice) curMonthEntry.highPrice = hi;
      if (lo < curMonthEntry.lowPrice) curMonthEntry.lowPrice = lo;
    }
    if (curYearEntry) {
      if (hi > curYearEntry.highPrice) curYearEntry.highPrice = hi;
      if (lo < curYearEntry.lowPrice) curYearEntry.lowPrice = lo;
    }

    prevDayKey = keys.dayKey;
    prevWeekKey = keys.weekKey;
    prevMonthKey = keys.monthKey;
    prevYear = keys.year;
  }

  if (!latestKeys) return null;

  const built: PeriodBoundaryIndex = {
    length: candles.length,
    firstMs,
    lastMs,
    lastOpen,
    lastHigh,
    lastLow,
    mode,
    latestKeys,
    dayBoundaries,
    weekBoundaries,
    monthBoundaries,
    yearBoundaries,
  };

  if (!perModeMap) {
    perModeMap = new Map();
    PERIOD_BOUNDARY_CACHE.set(candles, perModeMap);
  }
  perModeMap.set(mode, built);
  return built;
}

export function formatPriceLevel(price: number, precision: number): string {
  if (!Number.isFinite(price)) return '0.00';
  const prec = Math.max(0, Math.min(8, precision));
  return price.toLocaleString('en-US', {
    minimumFractionDigits: Math.min(prec, 2),
    maximumFractionDigits: prec,
  });
}

/**
 * Extracts authentic Day Open (DO), Week Open (WO), and Month Open (MO)
 * anchors from a chronological array of Daily (1D) candles using market-aware period keys.
 */
export function extractPeriodAnchorOpens(
  dailyCandles: readonly CanonicalCandle[],
  marketContext?: PeriodMarketContext | PeriodMarketMode,
): PeriodAnchorOpens {
  if (!dailyCandles || dailyCandles.length === 0) return {};
  const mode = resolvePeriodMarketMode(marketContext);
  const index = getOrBuildPeriodBoundaryIndex(dailyCandles, mode);
  if (!index) return {};

  const lastDay = index.dayBoundaries[index.dayBoundaries.length - 1];
  const prevDay = index.dayBoundaries.length >= 2 ? index.dayBoundaries[index.dayBoundaries.length - 2] : undefined;
  const lastWeek = index.weekBoundaries[index.weekBoundaries.length - 1];
  const prevWeek = index.weekBoundaries.length >= 2 ? index.weekBoundaries[index.weekBoundaries.length - 2] : undefined;
  const lastMonth = index.monthBoundaries[index.monthBoundaries.length - 1];
  const prevMonth = index.monthBoundaries.length >= 2 ? index.monthBoundaries[index.monthBoundaries.length - 2] : undefined;
  const lastYear = index.yearBoundaries[index.yearBoundaries.length - 1];
  const prevYear = index.yearBoundaries.length >= 2 ? index.yearBoundaries[index.yearBoundaries.length - 2] : undefined;

  const hasTrueWeek =
    lastWeek !== undefined &&
    (lastWeek.index > 0 || isNaturalPeriodStart(lastWeek.openTimeMs, lastWeek, mode, 'week', '1D'));
  const hasTrueMonth =
    lastMonth !== undefined &&
    (lastMonth.index > 0 || isNaturalPeriodStart(lastMonth.openTimeMs, lastMonth, mode, 'month', '1D'));
  const hasTrueYear =
    lastYear !== undefined &&
    (lastYear.index > 0 || isNaturalPeriodStart(lastYear.openTimeMs, lastYear, mode, 'year', '1D'));

  return {
    dayOpen: lastDay?.openPrice,
    dayOpenTimeSec: lastDay?.timeSec,
    dayKey: lastDay?.dayKey,
    weekOpen: hasTrueWeek ? lastWeek.openPrice : undefined,
    weekOpenTimeSec: hasTrueWeek ? lastWeek.timeSec : undefined,
    weekKey: hasTrueWeek ? lastWeek.weekKey : undefined,
    monthOpen: hasTrueMonth ? lastMonth.openPrice : undefined,
    monthOpenTimeSec: hasTrueMonth ? lastMonth.timeSec : undefined,
    monthKey: hasTrueMonth ? lastMonth.monthKey : undefined,
    yearOpen: hasTrueYear ? lastYear.openPrice : undefined,
    yearOpenTimeSec: hasTrueYear ? lastYear.timeSec : undefined,
    yearKey: hasTrueYear ? lastYear.year : undefined,
    prevDayHigh: prevDay?.highPrice,
    prevDayLow: prevDay?.lowPrice,
    prevDayTimeSec: prevDay?.timeSec,
    prevWeekHigh: prevWeek?.highPrice,
    prevWeekLow: prevWeek?.lowPrice,
    prevWeekTimeSec: prevWeek?.timeSec,
    prevMonthHigh: prevMonth?.highPrice,
    prevMonthLow: prevMonth?.lowPrice,
    prevMonthTimeSec: prevMonth?.timeSec,
    prevYearHigh: prevYear?.highPrice,
    prevYearLow: prevYear?.lowPrice,
    prevYearTimeSec: prevYear?.timeSec,
    marketMode: mode,
  };
}

export function buildPeriodSeparators(params: {
  candles: readonly CanonicalCandle[];
  timeframe: string;
  plotWidth: number;
  plotHeight: number;
  pricePrecision: number;
  anchorOpens?: PeriodAnchorOpens;
  marketContext?: PeriodMarketContext | PeriodMarketMode;
  showMonthVertical?: boolean;
  showMonthHorizontal?: boolean;
  showWeekVertical?: boolean;
  showWeekHorizontal?: boolean;
  showDayVertical?: boolean;
  showDayHorizontal?: boolean;
  showYearVertical?: boolean;
  showYearHorizontal?: boolean;
  showDayOpen?: boolean;
  showWeekOpen?: boolean;
  showMonthOpen?: boolean;
  showPrevDayHighLow?: boolean;
  showPrevWeekHighLow?: boolean;
  showPrevMonthHighLow?: boolean;
  showPrevYearHighLow?: boolean;
  dayColor?: string;
  weekColor?: string;
  monthColor?: string;
  yearColor?: string;
  dayWidth?: number;
  weekWidth?: number;
  monthWidth?: number;
  dayDashArray?: string;
  weekDashArray?: string;
  monthDashArray?: string;
  lineDashArray?: string;
  timeToCoordinate: (timeSec: number) => number | null;
  priceToCoordinate: (price: number) => number | null;
}): PeriodSeparatorsRenderData {
  const {
    candles,
    timeframe,
    plotWidth,
    plotHeight,
    pricePrecision,
    anchorOpens,
    marketContext,
    showMonthVertical,
    showMonthHorizontal,
    showWeekVertical,
    showWeekHorizontal,
    showDayVertical,
    showDayHorizontal,
    showYearVertical = false,
    showYearHorizontal = false,
    showDayOpen = true,
    showWeekOpen = true,
    showMonthOpen = true,
    showPrevDayHighLow = false,
    showPrevWeekHighLow = false,
    showPrevMonthHighLow = false,
    showPrevYearHighLow = false,
    dayColor = '#F23645',
    weekColor = '#089981',
    monthColor = '#2962FF',
    yearColor = '#F59E0B',
    dayWidth = 1.5,
    weekWidth = 1.5,
    monthWidth = 1.5,
    dayDashArray,
    weekDashArray,
    monthDashArray,
    lineDashArray = '',
    timeToCoordinate,
    priceToCoordinate,
  } = params;

  if (!candles.length || !Number.isFinite(plotWidth) || !Number.isFinite(plotHeight) || plotWidth <= 0 || plotHeight <= 0) {
    return { verticalSeparators: [], openLevels: [] };
  }

  // Strictly show each period tier ONLY on lower timeframes (never on same or higher timeframe):
  // Day (< 1D), Week (< 1W), Month (< 1M), Year (< 1Y).
  const effectiveTf = timeframe || candles[0]?.timeframe || '';
  const allowYear = isPeriodTierAllowedForTimeframe('year', effectiveTf);
  const allowMonth = isPeriodTierAllowedForTimeframe('month', effectiveTf);
  const allowWeek = isPeriodTierAllowedForTimeframe('week', effectiveTf);
  const allowDay = isPeriodTierAllowedForTimeframe('day', effectiveTf);

  const showYearV = allowYear && Boolean(showYearVertical);
  const showYearH = allowYear && Boolean(showYearHorizontal);
  const showYearHL = allowYear && Boolean(showPrevYearHighLow);

  const showMonthV = allowMonth && (showMonthVertical ?? showMonthOpen ?? true);
  const showMonthH = allowMonth && (showMonthHorizontal ?? showMonthOpen ?? true);
  const showMonthHL = allowMonth && Boolean(showPrevMonthHighLow);

  const showWeekV = allowWeek && (showWeekVertical ?? showWeekOpen ?? true);
  const showWeekH = allowWeek && (showWeekHorizontal ?? showWeekOpen ?? true);
  const showWeekHL = allowWeek && Boolean(showPrevWeekHighLow);

  const showDayV = allowDay && (showDayVertical ?? showDayOpen ?? true);
  const showDayH = allowDay && (showDayHorizontal ?? showDayOpen ?? true);
  const showDayHL = allowDay && Boolean(showPrevDayHighLow);

  if (
    !showYearV && !showYearH && !showYearHL &&
    !showMonthV && !showMonthH && !showMonthHL &&
    !showWeekV && !showWeekH && !showWeekHL &&
    !showDayV && !showDayH && !showDayHL
  ) {
    return { verticalSeparators: [], openLevels: [] };
  }

  const mode = resolvePeriodMarketMode(marketContext);
  const index = getOrBuildPeriodBoundaryIndex(candles, mode);
  if (!index) {
    return { verticalSeparators: [], openLevels: [] };
  }

  const firstCandleSec = Math.floor(index.firstMs / 1000);
  const latestKeys = index.latestKeys;

  const verticalSeparators: VerticalSeparatorRenderItem[] = [];
  const openLevels: PeriodOpenLevelRenderItem[] = [];

  interface TierConfig {
    kind: 'day' | 'week' | 'month' | 'year';
    levelKind: 'DO' | 'WO' | 'MO' | 'YO';
    highKind: 'PDH' | 'PWH' | 'PMH' | 'PYH';
    lowKind: 'PDL' | 'PWL' | 'PML' | 'PYL';
    color: string;
    strokeWidth: number;
    dashArray: string;
    showV: boolean;
    showH: boolean;
    showHL: boolean;
    grp: PeriodBoundaryEntry | undefined;
    prevGrp: PeriodBoundaryEntry | undefined;
    latestKey: number;
    anchorPrice: number | undefined;
    anchorTimeSec: number | undefined;
    anchorKeyExplicit: number | undefined;
    anchorPrevHigh: number | undefined;
    anchorPrevLow: number | undefined;
    anchorPrevTimeSec: number | undefined;
  }

  const tiers: TierConfig[] = [
    {
      kind: 'year',
      levelKind: 'YO',
      highKind: 'PYH',
      lowKind: 'PYL',
      color: yearColor || '#F59E0B',
      strokeWidth: monthWidth || 1.5,
      dashArray: lineDashArray,
      showV: showYearV,
      showH: showYearH,
      showHL: showYearHL,
      grp: index.yearBoundaries[index.yearBoundaries.length - 1],
      prevGrp: index.yearBoundaries.length >= 2 ? index.yearBoundaries[index.yearBoundaries.length - 2] : undefined,
      latestKey: latestKeys.year,
      anchorPrice: anchorOpens?.yearOpen,
      anchorTimeSec: anchorOpens?.yearOpenTimeSec,
      anchorKeyExplicit: anchorOpens?.yearKey,
      anchorPrevHigh: anchorOpens?.prevYearHigh,
      anchorPrevLow: anchorOpens?.prevYearLow,
      anchorPrevTimeSec: anchorOpens?.prevYearTimeSec,
    },
    {
      kind: 'month',
      levelKind: 'MO',
      highKind: 'PMH',
      lowKind: 'PML',
      color: monthColor || '#2962FF',
      strokeWidth: monthWidth || 1.5,
      dashArray: monthDashArray ?? lineDashArray,
      showV: showMonthV,
      showH: showMonthH,
      showHL: showMonthHL,
      grp: index.monthBoundaries[index.monthBoundaries.length - 1],
      prevGrp: index.monthBoundaries.length >= 2 ? index.monthBoundaries[index.monthBoundaries.length - 2] : undefined,
      latestKey: latestKeys.monthKey,
      anchorPrice: anchorOpens?.monthOpen,
      anchorTimeSec: anchorOpens?.monthOpenTimeSec,
      anchorKeyExplicit: anchorOpens?.monthKey,
      anchorPrevHigh: anchorOpens?.prevMonthHigh,
      anchorPrevLow: anchorOpens?.prevMonthLow,
      anchorPrevTimeSec: anchorOpens?.prevMonthTimeSec,
    },
    {
      kind: 'week',
      levelKind: 'WO',
      highKind: 'PWH',
      lowKind: 'PWL',
      color: weekColor || '#089981',
      strokeWidth: weekWidth || 1.5,
      dashArray: weekDashArray ?? lineDashArray,
      showV: showWeekV,
      showH: showWeekH,
      showHL: showWeekHL,
      grp: index.weekBoundaries[index.weekBoundaries.length - 1],
      prevGrp: index.weekBoundaries.length >= 2 ? index.weekBoundaries[index.weekBoundaries.length - 2] : undefined,
      latestKey: latestKeys.weekKey,
      anchorPrice: anchorOpens?.weekOpen,
      anchorTimeSec: anchorOpens?.weekOpenTimeSec,
      anchorKeyExplicit: anchorOpens?.weekKey,
      anchorPrevHigh: anchorOpens?.prevWeekHigh,
      anchorPrevLow: anchorOpens?.prevWeekLow,
      anchorPrevTimeSec: anchorOpens?.prevWeekTimeSec,
    },
    {
      kind: 'day',
      levelKind: 'DO',
      highKind: 'PDH',
      lowKind: 'PDL',
      color: dayColor || '#F23645',
      strokeWidth: dayWidth || 1.5,
      dashArray: dayDashArray ?? lineDashArray,
      showV: showDayV,
      showH: showDayH,
      showHL: showDayHL,
      grp: index.dayBoundaries[index.dayBoundaries.length - 1],
      prevGrp: index.dayBoundaries.length >= 2 ? index.dayBoundaries[index.dayBoundaries.length - 2] : undefined,
      latestKey: latestKeys.dayKey,
      anchorPrice: anchorOpens?.dayOpen,
      anchorTimeSec: anchorOpens?.dayOpenTimeSec,
      anchorKeyExplicit: anchorOpens?.dayKey,
      anchorPrevHigh: anchorOpens?.prevDayHigh,
      anchorPrevLow: anchorOpens?.prevDayLow,
      anchorPrevTimeSec: anchorOpens?.prevDayTimeSec,
    },
  ];

  for (let i = 0; i < tiers.length; i++) {
    const tier = tiers[i];
    if (!tier.showV && !tier.showH && !tier.showHL) continue;

    const grp = tier.grp;
    const grpHasTrueBoundary =
      grp !== undefined &&
      (grp.index > 0 || isNaturalPeriodStart(grp.openTimeMs, grp, mode, tier.kind, timeframe));

    // Validate 1D anchor against the active chart's latest period key so stale 1D cache
    // (e.g., Sunday/Friday 1D vs live Monday intraday) or Bar Replay never marks the wrong week/day/month.
    const anchorModeCompatible =
      anchorOpens?.marketMode === undefined || anchorOpens.marketMode === mode;
    const hasFiniteAnchorTime =
      typeof tier.anchorTimeSec === 'number' && Number.isFinite(tier.anchorTimeSec);
    const hasFiniteAnchorPrice =
      typeof tier.anchorPrice === 'number' && Number.isFinite(tier.anchorPrice);

    let derivedAnchorKeys: PeriodKeys | null = null;
    if (hasFiniteAnchorTime) {
      derivedAnchorKeys = getMarketPeriodKeys(tier.anchorTimeSec! * 1000, mode);
    }

    const anchorKey =
      anchorModeCompatible && tier.anchorKeyExplicit !== undefined
        ? tier.anchorKeyExplicit
        : derivedAnchorKeys
          ? tier.kind === 'year'
            ? derivedAnchorKeys.year
            : tier.kind === 'month'
              ? derivedAnchorKeys.monthKey
              : tier.kind === 'week'
                ? derivedAnchorKeys.weekKey
                : derivedAnchorKeys.dayKey
          : undefined;

    const anchorMatchesCurrent =
      anchorModeCompatible &&
      (hasFiniteAnchorPrice || hasFiniteAnchorTime) &&
      (anchorKey !== undefined ? anchorKey === tier.latestKey : hasFiniteAnchorPrice);

    // Handle holiday-shifted first candle at candles[0] (e.g. NSE Monday holiday where
    // Tuesday 09:15 IST is the true Week Open confirmed by 1D anchor on the same dayKey).
    const isHolidayShiftedFirstBar =
      !grpHasTrueBoundary &&
      grp !== undefined &&
      anchorMatchesCurrent &&
      derivedAnchorKeys !== null &&
      derivedAnchorKeys.dayKey === grp.dayKey &&
      isNaturalDayStart(grp.openTimeMs, mode);

    const hasOnChartOpeningBar = grpHasTrueBoundary || isHolidayShiftedFirstBar;

    // 1. Vertical Separator
    if (tier.showV && (hasOnChartOpeningBar || anchorMatchesCurrent)) {
      let verticalTimeSec: number | undefined;
      let verticalTimeMs: number | undefined;
      let verticalLabel: string | undefined;

      if (hasOnChartOpeningBar && grp) {
        verticalTimeSec = grp.timeSec;
        verticalTimeMs = grp.openTimeMs;
        verticalLabel =
          tier.kind === 'year'
            ? grp.yearLabel
            : tier.kind === 'month'
              ? grp.monthLabel
              : tier.kind === 'week'
                ? grp.weekLabel
                : grp.dayLabel;
      } else if (
        anchorMatchesCurrent &&
        hasFiniteAnchorTime &&
        tier.anchorTimeSec! >= firstCandleSec
      ) {
        verticalTimeSec = tier.anchorTimeSec!;
        verticalTimeMs = verticalTimeSec * 1000;
        const labels = formatBoundaryLabels(derivedAnchorKeys!);
        verticalLabel =
          tier.kind === 'year'
            ? labels.yearLabel
            : tier.kind === 'month'
              ? labels.monthLabel
              : tier.kind === 'week'
                ? labels.weekLabel
                : labels.dayLabel;
      }

      if (verticalTimeSec !== undefined && verticalTimeMs !== undefined && verticalLabel) {
        const x = timeToCoordinate(verticalTimeSec);
        if (x !== null && Number.isFinite(x) && x >= -20 && x <= plotWidth + 20) {
          verticalSeparators.push({
            id: `sep-${tier.kind}-${verticalTimeMs}`,
            timeMs: verticalTimeMs,
            x: Math.round(x) + 0.5,
            kind: tier.kind,
            label: verticalLabel,
            color: tier.color,
            dashArray: tier.dashArray,
            strokeWidth: tier.strokeWidth,
          });
        }
      }
    }

    // 2. Horizontal Open Level (YO / MO / WO / DO)
    let openStartX = 0;
    if (hasOnChartOpeningBar && grp) {
      const xRaw = timeToCoordinate(grp.timeSec);
      openStartX = xRaw !== null && Number.isFinite(xRaw) ? Math.max(0, Math.round(xRaw)) : 0;
    } else if (anchorMatchesCurrent && hasFiniteAnchorTime && tier.anchorTimeSec! >= firstCandleSec) {
      const xRaw = timeToCoordinate(tier.anchorTimeSec!);
      openStartX = xRaw !== null && Number.isFinite(xRaw) ? Math.max(0, Math.round(xRaw)) : 0;
    }

    if (tier.showH && (hasOnChartOpeningBar || anchorMatchesCurrent)) {
      const effectivePrice =
        anchorMatchesCurrent && hasFiniteAnchorPrice
          ? tier.anchorPrice!
          : hasOnChartOpeningBar && grp && Number.isFinite(grp.openPrice)
            ? grp.openPrice
            : undefined;

      if (effectivePrice !== undefined && Number.isFinite(effectivePrice)) {
        const y = priceToCoordinate(effectivePrice);
        if (y !== null && Number.isFinite(y) && y >= -20 && y <= plotHeight + 20) {
          const openTimeMs =
            hasOnChartOpeningBar && grp
              ? grp.openTimeMs
              : hasFiniteAnchorTime
                ? tier.anchorTimeSec! * 1000
                : 0;
          const priceText = formatPriceLevel(effectivePrice, pricePrecision);
          openLevels.push({
            id: `lvl-${tier.levelKind}-${openTimeMs}`,
            kind: tier.levelKind,
            label: `${tier.levelKind} ${priceText}`,
            price: effectivePrice,
            priceText,
            y: Math.round(y) + 0.5,
            startX: openStartX,
            endX: plotWidth,
            color: tier.color,
            dashArray: tier.dashArray,
            strokeWidth: tier.strokeWidth,
            isCurrent: true,
          });
        }
      }
    }

    // 3. Previous Period High / Low (PDH/PDL, PWH/PWL, PMH/PML, PYH/PYL)
    if (tier.showHL) {
      const useAnchorHL =
        anchorMatchesCurrent &&
        typeof tier.anchorPrevHigh === 'number' &&
        Number.isFinite(tier.anchorPrevHigh) &&
        typeof tier.anchorPrevLow === 'number' &&
        Number.isFinite(tier.anchorPrevLow);

      const prevHigh = useAnchorHL
        ? tier.anchorPrevHigh!
        : tier.prevGrp && Number.isFinite(tier.prevGrp.highPrice)
          ? tier.prevGrp.highPrice
          : undefined;
      const prevLow = useAnchorHL
        ? tier.anchorPrevLow!
        : tier.prevGrp && Number.isFinite(tier.prevGrp.lowPrice)
          ? tier.prevGrp.lowPrice
          : undefined;

      if (prevHigh !== undefined && prevLow !== undefined) {
        const hlStartX = hasOnChartOpeningBar ? openStartX : 0;
        const hlDash = lineDashArray || '4,3';
        const pushHL = (hlKind: PeriodLevelKind, priceVal: number) => {
          const y = priceToCoordinate(priceVal);
          if (y === null || !Number.isFinite(y) || y < -20 || y > plotHeight + 20) return;
          const priceText = formatPriceLevel(priceVal, pricePrecision);
          openLevels.push({
            id: `lvl-${hlKind}-${tier.latestKey}`,
            kind: hlKind,
            label: `${hlKind} ${priceText}`,
            price: priceVal,
            priceText,
            y: Math.round(y) + 0.5,
            startX: hlStartX,
            endX: plotWidth,
            color: tier.color,
            dashArray: hlDash,
            strokeWidth: 1.15,
            isCurrent: false,
          });
        };
        pushHL(tier.highKind, prevHigh);
        pushHL(tier.lowKind, prevLow);
      }
    }
  }

  return { verticalSeparators, openLevels };
}
