export type TimeframeUnit = 's' | 'm' | 'h' | 'D' | 'W' | 'M';

export interface ParsedTimeframe {
  canonical: string;
  count: number;
  unit: TimeframeUnit;
  label: string;
}

export const TIMEFRAME_UNIT_OPTIONS: ReadonlyArray<{
  unit: TimeframeUnit;
  label: string;
  singular: string;
  plural: string;
  maxCount: number;
}> = [
  { unit: 's', label: 'Seconds', singular: 'Second', plural: 'Seconds', maxCount: 300 },
  { unit: 'm', label: 'Minutes', singular: 'Minute', plural: 'Minutes', maxCount: 1440 },
  { unit: 'h', label: 'Hours', singular: 'Hour', plural: 'Hours', maxCount: 168 },
  { unit: 'D', label: 'Days', singular: 'Day', plural: 'Days', maxCount: 365 },
  { unit: 'W', label: 'Weeks', singular: 'Week', plural: 'Weeks', maxCount: 52 },
  { unit: 'M', label: 'Months', singular: 'Month', plural: 'Months', maxCount: 60 },
];

const MAX_BY_UNIT: Record<TimeframeUnit, number> = {
  s: 300,
  m: 1440,
  h: 168,
  D: 365,
  W: 52,
  M: 60,
};

const LABEL_BY_UNIT: Record<TimeframeUnit, { singular: string; plural: string }> = {
  s: { singular: 'Second', plural: 'Seconds' },
  m: { singular: 'Minute', plural: 'Minutes' },
  h: { singular: 'Hour', plural: 'Hours' },
  D: { singular: 'Day', plural: 'Days' },
  W: { singular: 'Week', plural: 'Weeks' },
  M: { singular: 'Month', plural: 'Months' },
};

const CANONICAL_RE = /^([1-9][0-9]{0,2})([smhDWM])$/;

export function isValidCanonicalTimeframe(tf: unknown): tf is string {
  if (typeof tf !== 'string') return false;
  const match = CANONICAL_RE.exec(tf.trim());
  if (!match) return false;
  const count = Number(match[1]);
  const unit = match[2] as TimeframeUnit;
  return Number.isInteger(count) && count >= 1 && count <= MAX_BY_UNIT[unit];
}

export function isSecondsTimeframe(tf: string): boolean {
  return isValidCanonicalTimeframe(tf) && tf.trim().endsWith('s');
}

export function buildCanonicalTimeframe(
  count: number,
  unit: TimeframeUnit,
): ParsedTimeframe | null {
  if (!Number.isInteger(count) || count < 1 || count > MAX_BY_UNIT[unit]) {
    return null;
  }
  const canonical = `${count}${unit}`;
  const names = LABEL_BY_UNIT[unit];
  const label = `${count} ${count === 1 ? names.singular : names.plural}`;
  return { canonical, count, unit, label };
}

/**
 * Parse user-entered chart/customization timeframe expressions:
 * - Bare number ('1', '5', '15') -> minutes ('1m', '5m', '15m')
 * - '1s', '1sec', '1second' -> '1s'
 * - '1m', '1min', '1minute' -> '1m'
 * - '1h', '1hr', '1hour' -> '1h'
 * - '1d', '1day', '2D' -> '1D', '2D'
 * - '1w', '1week', '2W' -> '1W', '2W'
 * - '1M' (uppercase M), '1mo', '1mon', '1month' -> '1M'
 * - Unit-only ('s', 'sec', 'second', 'h', 'hour', 'd', 'day', 'w', 'week', 'month') -> 1 * unit
 */
export function parseTimeframeInput(raw: string): ParsedTimeframe | null {
  const trimmed = raw.trim().replace(/\s+/g, '');
  if (!trimmed) return null;

  const bareDigits = /^([1-9][0-9]{0,3})$/.exec(trimmed);
  if (bareDigits) {
    return buildCanonicalTimeframe(Number(bareDigits[1]), 'm');
  }

  const withNumber = /^([1-9][0-9]{0,3})([A-Za-z]+)$/.exec(trimmed);
  let count = 1;
  let suffix = trimmed;
  if (withNumber) {
    count = Number(withNumber[1]);
    suffix = withNumber[2];
  } else if (!/^[A-Za-z]+$/.test(trimmed)) {
    return null;
  }

  let unit: TimeframeUnit | null = null;
  if (suffix === 'M') {
    unit = 'M';
  } else if (suffix === 'm') {
    unit = 'm';
  } else {
    const lower = suffix.toLowerCase();
    if (lower === 's' || lower === 'sec' || lower === 'secs' || lower === 'second' || lower === 'seconds') {
      unit = 's';
    } else if (lower === 'min' || lower === 'mins' || lower === 'minute' || lower === 'minutes') {
      unit = 'm';
    } else if (lower === 'h' || lower === 'hr' || lower === 'hrs' || lower === 'hour' || lower === 'hours') {
      unit = 'h';
    } else if (lower === 'd' || lower === 'day' || lower === 'days') {
      unit = 'D';
    } else if (lower === 'w' || lower === 'wk' || lower === 'wks' || lower === 'week' || lower === 'weeks') {
      unit = 'W';
    } else if (lower === 'mo' || lower === 'mos' || lower === 'mon' || lower === 'month' || lower === 'months') {
      unit = 'M';
    }
  }

  if (!unit) return null;
  return buildCanonicalTimeframe(count, unit);
}

const UNIT_DURATION_SEC: Record<TimeframeUnit, number> = {
  s: 1,
  m: 60,
  h: 3600,
  D: 86400,
  W: 604800,
  M: 2592000,
};

const MAX_BAR_EXTRAPOLATION = 100_000;

/**
 * Return nominal duration in UTC seconds for any valid canonical timeframe string.
 */
export function getNominalTimeframeDurationSec(timeframe: string): number | null {
  const parsed = parseTimeframeInput(timeframe);
  if (!parsed) return null;
  return parsed.count * UNIT_DURATION_SEC[parsed.unit];
}

function addWholeUtcMonthsSec(baseTimeSec: number, wholeMonths: number): number {
  const d = new Date(baseTimeSec * 1000);
  const secWithinDay =
    d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds();
  const shiftedStartMs = Date.UTC(
    d.getUTCFullYear(),
    d.getUTCMonth() + wholeMonths,
    d.getUTCDate(),
  );
  return Math.floor(shiftedStartMs / 1000) + secWithinDay;
}

/**
 * Compute continuous bar offset between `anchorTimeSec` and `targetTimeSec`
 * using exact UTC month boundaries for monthly (`M`) timeframes or fixed duration otherwise.
 */
export function computeTimeframeBarOffset(
  anchorTimeSec: number,
  targetTimeSec: number,
  timeframe: string | undefined,
  fallbackStepSec: number,
): number {
  const clampOffset = (v: number): number =>
    Math.max(-MAX_BAR_EXTRAPOLATION, Math.min(MAX_BAR_EXTRAPOLATION, v));

  if (targetTimeSec === anchorTimeSec) {
    return 0;
  }

  const parsed = timeframe ? parseTimeframeInput(timeframe) : null;
  if (parsed?.unit === 'M') {
    const a = new Date(anchorTimeSec * 1000);
    const t = new Date(targetTimeSec * 1000);
    const rawMonthDiff =
      (t.getUTCFullYear() - a.getUTCFullYear()) * 12 +
      (t.getUTCMonth() - a.getUTCMonth());
    let periodIdx = Math.trunc(rawMonthDiff / parsed.count);

    // Adjust so [bucketStart, bucketEnd) strictly brackets targetTimeSec
    let guard = 0;
    while (guard < 24) {
      const startSec = addWholeUtcMonthsSec(anchorTimeSec, periodIdx * parsed.count);
      const nextSec = addWholeUtcMonthsSec(anchorTimeSec, (periodIdx + 1) * parsed.count);
      if (targetTimeSec < startSec) {
        periodIdx -= 1;
      } else if (targetTimeSec >= nextSec) {
        periodIdx += 1;
      } else {
        const span = Math.max(86400, nextSec - startSec);
        return clampOffset(periodIdx + (targetTimeSec - startSec) / span);
      }
      guard += 1;
    }
  }

  const stepSec = parsed
    ? Math.max(1, parsed.count * UNIT_DURATION_SEC[parsed.unit])
    : Math.max(1, fallbackStepSec);
  return clampOffset((targetTimeSec - anchorTimeSec) / stepSec);
}

/**
 * Convert a continuous bar offset relative to `anchorTimeSec` back into a UTC timestamp (seconds).
 */
export function addTimeframeBarOffsetSec(
  anchorTimeSec: number,
  barOffset: number,
  timeframe: string | undefined,
  fallbackStepSec: number,
): number {
  const parsed = timeframe ? parseTimeframeInput(timeframe) : null;
  if (parsed?.unit === 'M') {
    const floorPeriod = Math.floor(barOffset);
    const frac = barOffset - floorPeriod;
    const startSec = addWholeUtcMonthsSec(anchorTimeSec, floorPeriod * parsed.count);
    if (Math.abs(frac) < 1e-9) {
      return startSec;
    }
    const nextSec = addWholeUtcMonthsSec(anchorTimeSec, (floorPeriod + 1) * parsed.count);
    return Math.round(startSec + frac * (nextSec - startSec));
  }

  const stepSec = parsed
    ? Math.max(1, parsed.count * UNIT_DURATION_SEC[parsed.unit])
    : Math.max(1, fallbackStepSec);
  return Math.round(anchorTimeSec + barOffset * stepSec);
}

function padTwo(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/**
 * Computes formatted time remaining until the active candle closes.
 * Matches TradingView price scale countdown format (MM:SS for <1h, HH:MM:SS for >=1h).
 */
export function formatCandleCloseCountdown(
  timeframe: string,
  latestCandleOpenTimeMs: number | null,
  nowMs: number = Date.now(),
): string | null {
  const parsed = parseTimeframeInput(timeframe);
  if (!parsed) return null;

  let nextCloseMs: number;
  if (parsed.unit === 'M') {
    const baseDate =
      latestCandleOpenTimeMs !== null && Number.isFinite(latestCandleOpenTimeMs)
        ? new Date(latestCandleOpenTimeMs)
        : new Date(nowMs);
    let targetMs = Date.UTC(baseDate.getUTCFullYear(), baseDate.getUTCMonth() + parsed.count, 1);
    if (targetMs <= nowMs) {
      const nowDate = new Date(nowMs);
      targetMs = Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth() + parsed.count, 1);
    }
    nextCloseMs = targetMs;
  } else {
    const intervalMs = parsed.count * UNIT_DURATION_SEC[parsed.unit] * 1000;
    if (
      latestCandleOpenTimeMs !== null &&
      Number.isFinite(latestCandleOpenTimeMs) &&
      latestCandleOpenTimeMs > 0 &&
      latestCandleOpenTimeMs + intervalMs > nowMs
    ) {
      nextCloseMs = latestCandleOpenTimeMs + intervalMs;
    } else {
      nextCloseMs = (Math.floor(nowMs / intervalMs) + 1) * intervalMs;
    }
  }

  const remainSec = Math.max(0, Math.floor((nextCloseMs - nowMs) / 1000));
  const days = Math.floor(remainSec / 86400);
  const hrs = Math.floor((remainSec % 86400) / 3600);
  const mins = Math.floor((remainSec % 3600) / 60);
  const secs = remainSec % 60;

  if (days > 0) {
    return `${days}d ${padTwo(hrs)}:${padTwo(mins)}:${padTwo(secs)}`;
  }
  const intervalSec = parsed.count * UNIT_DURATION_SEC[parsed.unit];
  if (intervalSec >= 3600 || hrs > 0) {
    return `${padTwo(hrs)}:${padTwo(mins)}:${padTwo(secs)}`;
  }
  return `${padTwo(mins)}:${padTwo(secs)}`;
}

/**
 * Returns the approximate duration in seconds for a canonical timeframe string
 * so timeframes can be sorted deterministically in ascending order (1s -> 1M).
 */
export function getTimeframeSortDurationSec(tf: string): number {
  const parsed = parseTimeframeInput(tf);
  if (!parsed) return Number.MAX_SAFE_INTEGER;
  return parsed.count * UNIT_DURATION_SEC[parsed.unit];
}

export function sortTimeframesAscending<T extends string>(timeframes: readonly T[]): T[] {
  return [...timeframes].sort((a, b) => {
    const diff = getTimeframeSortDurationSec(a) - getTimeframeSortDurationSec(b);
    return diff !== 0 ? diff : a.localeCompare(b);
  });
}
