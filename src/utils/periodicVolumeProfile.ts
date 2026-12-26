import {
  getMarketPeriodKeys,
  type PeriodMarketMode,
} from '../chart-engine/period-separators';
import type {
  PeriodicVolumeProfileBoundary,
  PeriodicVolumeProfilePeriod,
  VolumeProfileSettings,
  VolumeProfileVisibilitySettings,
} from '../types/market';
import {
  alignForexMultiHourBucketOpenMs,
  getForexNyTradingDayStartMs,
  parseTimeframeInput,
} from './timeframe';

const MONTH_SHORT_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

export function getTimeframeDurationMinutes(tf: string = '1D'): number {
  const trimmed = tf.trim();
  if (trimmed.endsWith('M')) {
    return (parseInt(trimmed, 10) || 1) * 43200;
  }
  const clean = trimmed.toLowerCase();
  if (clean.endsWith('mo')) {
    return (parseInt(clean, 10) || 1) * 43200;
  }
  if (clean.endsWith('t')) {
    return 0.01;
  }
  if (clean.endsWith('s')) {
    const sec = parseInt(clean, 10) || 1;
    return sec / 60;
  }
  if (clean.endsWith('m')) {
    return (parseInt(clean, 10) || 1);
  }
  if (clean.endsWith('h')) {
    return (parseInt(clean, 10) || 1) * 60;
  }
  if (clean.endsWith('d')) {
    return (parseInt(clean, 10) || 1) * 1440;
  }
  if (clean.endsWith('w')) {
    return (parseInt(clean, 10) || 1) * 10080;
  }
  return 1440;
}

/**
 * Evaluates Volume Profile Visibility Tab rules against the active chart timeframe.
 */
export function isVolumeProfileVisibleOnTimeframe(
  timeframe: string | undefined,
  visibility?: VolumeProfileVisibilitySettings,
): boolean {
  if (!visibility || !timeframe) return true;
  const parsed = parseTimeframeInput(timeframe);
  if (!parsed) return true;
  switch (parsed.unit) {
    case 'T':
      return visibility.ticks !== false;
    case 's':
      return (
        visibility.seconds.enabled &&
        parsed.count >= visibility.seconds.min &&
        parsed.count <= visibility.seconds.max
      );
    case 'm':
      return (
        visibility.minutes.enabled &&
        parsed.count >= visibility.minutes.min &&
        parsed.count <= visibility.minutes.max
      );
    case 'h':
      return (
        visibility.hours.enabled &&
        parsed.count >= visibility.hours.min &&
        parsed.count <= visibility.hours.max
      );
    case 'D':
      return (
        visibility.days.enabled &&
        parsed.count >= visibility.days.min &&
        parsed.count <= visibility.days.max
      );
    case 'W':
      return (
        visibility.weeks.enabled &&
        parsed.count >= visibility.weeks.min &&
        parsed.count <= visibility.weeks.max
      );
    case 'M':
      return (
        visibility.months.enabled &&
        parsed.count >= visibility.months.min &&
        parsed.count <= visibility.months.max
      );
    default:
      return true;
  }
}

export function formatPeriodicPeriodLabel(
  settings: Pick<VolumeProfileSettings, 'period' | 'periodMultiplier'>,
): string {
  const period = settings.period ?? '1W';
  const mult = Math.max(1, Math.min(12, Math.round(settings.periodMultiplier ?? 1)));
  if (mult === 1) return period;
  const m = /^(\d+)([a-zA-Z]+)$/.exec(period);
  if (!m) return `${mult}×${period}`;
  const num = Number(m[1]) || 1;
  return `${num * mult}${m[2]}`;
}

export function getPeriodDurationMinutes(
  period: PeriodicVolumeProfilePeriod = '1W',
  multiplier = 1,
): number {
  const mult = Math.max(1, Math.min(12, Math.round(multiplier || 1)));
  switch (period) {
    case '15m':
      return 15 * mult;
    case '30m':
      return 30 * mult;
    case '1h':
      return 60 * mult;
    case '2h':
      return 120 * mult;
    case '4h':
      return 240 * mult;
    case '1D':
      return 1440 * mult;
    case '1W':
      return 10080 * mult;
    case '1M':
      return 43200 * mult;
    case '3M':
      return 129600 * mult;
    default:
      return 10080 * mult;
  }
}

export function resolvePeriodicMarketMode(
  boundary: PeriodicVolumeProfileBoundary,
  autoForexNy: boolean,
  autoIndianMarket: boolean,
): PeriodMarketMode {
  if (boundary === 'ny_close') return 'FOREX_NY';
  if (boundary === 'ist') return 'INDIA_IST';
  if (boundary === 'utc') return 'CRYPTO_UTC';
  if (autoIndianMarket) return 'INDIA_IST';
  if (autoForexNy) return 'FOREX_NY';
  return 'CRYPTO_UTC';
}

export function getSessionKey(
  timestampMs: number,
  options?: { isForexNy?: boolean; isIndianMarket?: boolean },
): string {
  if (options?.isForexNy) {
    return `NY:${getForexNyTradingDayStartMs(timestampMs)}`;
  }
  if (options?.isIndianMarket) {
    // IST (+5:30) trading day boundary for NSE/BSE/MCX
    return `IST:${Math.floor((timestampMs + 5.5 * 3_600_000) / 86_400_000)}`;
  }
  // Fast integer UTC day index (zero Date object allocation per bar across 43,200 bars)
  return `D:${Math.floor(timestampMs / 86_400_000)}`;
}

/**
 * Computes market-aware, DST-proof periodic bucket keys with O(1) zero-Date-allocation calendar math
 * aligned identically with Period Separators (`period-separators.ts`).
 */
export function getPeriodicKey(
  timestampMs: number,
  period: PeriodicVolumeProfilePeriod = '1W',
  isForexNy = false,
  isIndianMarket = false,
  multiplier = 1,
  boundary: PeriodicVolumeProfileBoundary = 'auto',
): string {
  const mult = Math.max(1, Math.min(12, Math.round(multiplier || 1)));
  const marketMode = resolvePeriodicMarketMode(boundary, isForexNy, isIndianMarket);

  if (period === '15m' || period === '30m' || period === '1h' || period === '2h' || period === '4h') {
    const baseMin =
      period === '15m' ? 15 : period === '30m' ? 30 : period === '1h' ? 60 : period === '2h' ? 120 : 240;
    const stepMin = baseMin * mult;
    const stepMs = stepMin * 60_000;
    if (marketMode === 'FOREX_NY' && stepMin >= 60) {
      if (stepMin <= 1440) {
        const dayStart = getForexNyTradingDayStartMs(timestampMs);
        const slot = Math.floor(Math.max(0, timestampMs - dayStart) / stepMs);
        return `PNY${stepMin}:${dayStart}:${slot}`;
      }
      const aligned = alignForexMultiHourBucketOpenMs(timestampMs, stepMs);
      return `PNY${stepMin}:${aligned}`;
    }
    if (marketMode === 'INDIA_IST' && stepMin >= 60 && stepMin <= 1440) {
      const istShift = 5.5 * 3_600_000;
      const dayIdx = Math.floor((timestampMs + istShift) / 86_400_000);
      const dayStartUtc = dayIdx * 86_400_000 - istShift;
      const slot = Math.floor(Math.max(0, timestampMs - dayStartUtc) / stepMs);
      return `PIST${stepMin}:${dayIdx}:${slot}`;
    }
    const bucketOpen = Math.floor(timestampMs / stepMs) * stepMs;
    return `PM${stepMin}:${bucketOpen}`;
  }

  // Exact DST-aware & calendar-exact Day / Monday-Week / Month / Quarter keys
  const keys = getMarketPeriodKeys(timestampMs, marketMode);

  if (period === '1D') {
    return mult === 1 ? `PD1:${keys.dayKey}` : `PD${mult}:${Math.floor(keys.dayKey / mult)}`;
  }

  if (period === '1W') {
    // keys.weekKey is Monday's dayKey (incrementing by 7 every Monday)
    const weekNumber = Math.floor((keys.weekKey + 3) / 7);
    return `PW${mult}:${Math.floor(weekNumber / mult)}`;
  }

  const unitMonths = period === '3M' ? 3 : 1;
  const stepMonths = unitMonths * mult;
  return `PMO${stepMonths}:${Math.floor(keys.monthKey / stepMonths)}`;
}

export function formatPeriodicHeaderTag(
  firstCandleMs: number,
  period: PeriodicVolumeProfilePeriod,
  marketMode: PeriodMarketMode,
  compact = false,
): string {
  const keys = getMarketPeriodKeys(firstCandleMs, marketMode);
  const mon = MONTH_SHORT_NAMES[keys.month] ?? '';
  const yrShort = String(keys.year).slice(-2);

  if (period === '3M') {
    const q = Math.floor(keys.month / 3) + 1;
    return compact ? `Q${q}` : `Q${q} '${yrShort}`;
  }
  if (period === '1M') {
    return compact ? mon : `${mon} '${yrShort}`;
  }
  if (period === '1W') {
    const jan1DayKey = Math.floor(Date.UTC(keys.year, 0, 1) / 86_400_000);
    const dayOfYear = Math.max(1, keys.dayKey - jan1DayKey + 1);
    const weekNum = Math.max(1, Math.min(53, Math.ceil(dayOfYear / 7)));
    return compact ? `W${weekNum}` : `W${weekNum} · ${keys.day} ${mon}`;
  }
  if (period === '1D') {
    return `${keys.day} ${mon}`;
  }
  const shiftMs = marketMode === 'INDIA_IST' ? 5.5 * 3_600_000 : 0;
  const d = new Date(firstCandleMs + shiftMs);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return compact ? `${hh}:${mm}` : `${keys.day} ${mon} ${hh}:${mm}`;
}
