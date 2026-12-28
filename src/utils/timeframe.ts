export type TimeframeUnit = 's' | 'm' | 'h' | 'D' | 'W' | 'M' | 'T';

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
  { unit: 'T', label: 'Ticks', singular: 'Tick', plural: 'Ticks', maxCount: 100000 },
];

const MAX_BY_UNIT: Record<TimeframeUnit, number> = {
  T: 100000,
  s: 300,
  m: 1440,
  h: 168,
  D: 365,
  W: 52,
  M: 60,
};

const LABEL_BY_UNIT: Record<TimeframeUnit, { singular: string; plural: string }> = {
  T: { singular: 'Tick', plural: 'Ticks' },
  s: { singular: 'Second', plural: 'Seconds' },
  m: { singular: 'Minute', plural: 'Minutes' },
  h: { singular: 'Hour', plural: 'Hours' },
  D: { singular: 'Day', plural: 'Days' },
  W: { singular: 'Week', plural: 'Weeks' },
  M: { singular: 'Month', plural: 'Months' },
};

const CANONICAL_RE = /^([1-9][0-9]{0,4})([smhDWMT])$/;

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

export function parseSecondsIntervalSec(tf: string): number | null {
  if (!isSecondsTimeframe(tf)) return null;
  const match = /^([1-9][0-9]{0,4})s$/.exec(tf.trim());
  return match ? Number(match[1]) : null;
}

export function isTickTimeframe(tf: string): boolean {
  return isValidCanonicalTimeframe(tf) && tf.trim().endsWith('T');
}

export function parseTickCount(tf: string): number | null {
  if (!isTickTimeframe(tf)) return null;
  const match = /^([1-9][0-9]{0,4})T$/i.exec(tf.trim());
  return match ? Number(match[1]) : null;
}

export function buildCanonicalTimeframe(
  count: number,
  unit: TimeframeUnit,
): ParsedTimeframe | null {
  const maxForUnit = MAX_BY_UNIT[unit];
  const names = LABEL_BY_UNIT[unit];
  if (!names || !maxForUnit || !Number.isInteger(count) || count < 1 || count > maxForUnit) {
    return null;
  }
  const canonical = `${count}${unit}`;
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

  const bareDigits = /^([1-9][0-9]{0,5})$/.exec(trimmed);
  if (bareDigits) {
    const mins = Number(bareDigits[1]);
    if (mins >= 60 && mins % 60 === 0 && mins / 60 <= MAX_BY_UNIT.h) {
      return buildCanonicalTimeframe(mins / 60, 'h');
    }
    return buildCanonicalTimeframe(mins, 'm');
  }

  const withNumber = /^([1-9][0-9]{0,5})([A-Za-z]+)$/.exec(trimmed);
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
  } else if (suffix === 'T' || suffix === 't') {
    unit = 'T';
  } else {
    const lower = suffix.toLowerCase();
    if (lower === 's' || lower === 'sec' || lower === 'secs' || lower === 'second' || lower === 'seconds') {
      unit = 's';
    } else if (lower === 't' || lower === 'tick' || lower === 'ticks') {
      unit = 'T';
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
  T: 1,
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

/**
 * Case-safe timeframe equality check that strictly separates lowercase minutes ('1m')
 * from uppercase months ('1M') while treating D/W/H/S case-insensitively ('1d' === '1D').
 */
export function isSameTimeframe(a: string | undefined | null, b: string | undefined | null): boolean {
  const ta = (a || '').trim();
  const tb = (b || '').trim();
  if (!ta || !tb) return false;
  if (ta === tb) return true;
  const pa = parseTimeframeInput(ta);
  const pb = parseTimeframeInput(tb);
  if (pa && pb) {
    return pa.canonical === pb.canonical;
  }
  if (ta.endsWith('m') !== tb.endsWith('m') || ta.endsWith('M') !== tb.endsWith('M')) {
    return false;
  }
  return ta.toLowerCase() === tb.toLowerCase();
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

export interface CandleCountdownMarketContext {
  symbol?: string | null;
  provider?: string | null;
  instrumentId?: string | null;
  assetCategory?: string | null;
}

const CRYPTO_247_BASES = new Set([
  'BTC', 'ETH', 'SOL', 'XRP', 'BNB', 'LTC', 'DOGE', 'ADA', 'AVAX', 'LINK', 'DOT',
  'MATIC', 'POL', 'BCH', 'XLM', 'UNI', 'ATOM', 'TRX', 'TON', 'NEAR', 'SUI', 'APT',
  'ARB', 'OP', 'SHIB', 'PEPE', 'AAVE', 'FIL', 'ETC', 'ICP',
]);

const KNOWN_FX_FIAT_OR_METAL_CODES = new Set([
  'USD', 'EUR', 'GBP', 'JPY', 'CHF', 'AUD', 'NZD', 'CAD',
  'CNH', 'CNY', 'HKD', 'SGD', 'SEK', 'NOK', 'DKK', 'MXN',
  'ZAR', 'TRY', 'PLN', 'HUF', 'CZK', 'ILS', 'THB',
  'XAU', 'XAG', 'XPT', 'XPD',
]);

const KNOWN_CFD_FOREX_SYMBOLS = new Set([
  'USOIL', 'UKOIL', 'BRENT', 'BRENTUSD', 'WTI', 'WTIUSD', 'XTIUSD', 'XBRUSD', 'NGAS', 'XNGUSD',
  'US30', 'US500', 'USTEC', 'SPX500', 'NAS100', 'US100', 'GER40', 'DE40', 'UK100', 'JP225',
  'FRA40', 'AUS200', 'HK50', 'ESP35', 'EU50', 'EUSTX50', 'USDX', 'DXY',
]);

const FOREX_NY_PROVIDERS = new Set(['EXNESS_API', 'EXNESS', 'SWISSQUOTE', 'DUKASCOPY', 'FOREX', 'OANDA']);

function extractNormalizedBareForexSymbol(symbolOrId: string): string {
  const upper = String(symbolOrId || '').trim().toUpperCase();
  const bare = upper.includes(':') ? upper.split(':').pop() ?? upper : upper;
  return bare.replace(/[^A-Z0-9]/g, '').replace(/[MCZ]$/, '');
}

function isCrypto247IdentityOrSymbol(raw: string): boolean {
  const upper = String(raw || '').trim().toUpperCase();
  if (
    upper.startsWith('BINANCE:') ||
    upper.startsWith('COINDCX:') ||
    upper.startsWith('BYBIT:') ||
    upper.startsWith('OKX:') ||
    upper.startsWith('KUCOIN:') ||
    upper.startsWith('DERIBIT:') ||
    upper.includes(':CRYPTO:')
  ) {
    return true;
  }
  const bare = extractNormalizedBareForexSymbol(upper);
  if (bare.endsWith('USDT') || bare.endsWith('USDC') || bare.endsWith('BUSD') || bare.endsWith('INR')) {
    return true;
  }
  if (bare.endsWith('USD') && bare.length > 3 && CRYPTO_247_BASES.has(bare.slice(0, -3))) {
    return true;
  }
  return false;
}

/**
 * Returns `true` for Forex / Metals / Energy / Index CFD instruments following DST-aware
 * NY 17:00 rollover scheduling (`22:00 UTC` EST / `21:00 UTC` EDT), excluding 24/7 crypto & Indian markets.
 */
export function isForexNyInstrument(
  ctxOrId?: CandleCountdownMarketContext | string | null,
): boolean {
  if (!ctxOrId) return false;
  const ctx: CandleCountdownMarketContext =
    typeof ctxOrId === 'string' ? { instrumentId: ctxOrId, symbol: ctxOrId } : ctxOrId;
  const instUpper = String(ctx.instrumentId || '').trim().toUpperCase();
  const symUpper = String(ctx.symbol || '').trim().toUpperCase();
  const provUpper = String(ctx.provider || '').trim().toUpperCase();
  const catUpper = String(ctx.assetCategory || '').trim().toUpperCase();

  if (
    instUpper.startsWith('FYERS:') ||
    instUpper.startsWith('NSE:') ||
    instUpper.startsWith('BSE:') ||
    instUpper.startsWith('MCX:') ||
    provUpper === 'FYERS'
  ) {
    return false;
  }
  if (catUpper === 'CRYPTO' || isCrypto247IdentityOrSymbol(instUpper) || isCrypto247IdentityOrSymbol(symUpper)) {
    return false;
  }
  if (
    FOREX_NY_PROVIDERS.has(provUpper) ||
    catUpper === 'FOREX' ||
    catUpper === 'METALS' ||
    catUpper === 'COMMODITY' ||
    catUpper === 'ENERGY'
  ) {
    return true;
  }
  if (
    instUpper.startsWith('EXNESS:') ||
    instUpper.startsWith('SWISSQUOTE:') ||
    instUpper.startsWith('DUKASCOPY:') ||
    instUpper.startsWith('FOREX:') ||
    instUpper.startsWith('OANDA:') ||
    instUpper.includes(':FOREX:') ||
    instUpper.includes(':METALS:') ||
    instUpper.includes(':COMMODITY:') ||
    instUpper.includes(':CFD:')
  ) {
    return true;
  }
  const bare = extractNormalizedBareForexSymbol(symUpper || instUpper);
  if (KNOWN_CFD_FOREX_SYMBOLS.has(bare)) return true;
  if (bare.length === 6) {
    return KNOWN_FX_FIAT_OR_METAL_CODES.has(bare.slice(0, 3)) && KNOWN_FX_FIAT_OR_METAL_CODES.has(bare.slice(3, 6));
  }
  return false;
}

export function getForexNyTradingDayStartMs(tsMs: number): number {
  const dt = new Date(tsMs);
  const todayMidUtcMs = Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate());
  const todayRolloverHour = getUsDstNyRolloverUtcHour(todayMidUtcMs + 12 * 3_600_000);
  const todayRolloverMs = todayMidUtcMs + todayRolloverHour * 3_600_000;
  if (tsMs >= todayRolloverMs) {
    return todayRolloverMs;
  }
  const prevMidUtcMs = todayMidUtcMs - 86_400_000;
  const prevRolloverHour = getUsDstNyRolloverUtcHour(prevMidUtcMs + 12 * 3_600_000);
  return prevMidUtcMs + prevRolloverHour * 3_600_000;
}

export function alignForexMultiHourBucketOpenMs(tsMs: number, tfMs: number): number {
  if (!Number.isFinite(tsMs) || tfMs <= 3_600_000 || tfMs >= 86_400_000) {
    return Math.floor(tsMs / Math.max(1, tfMs)) * Math.max(1, tfMs);
  }
  const nyStartMs = getForexNyTradingDayStartMs(tsMs);
  const offset = Math.max(0, tsMs - nyStartMs);
  return nyStartMs + Math.floor(offset / tfMs) * tfMs;
}

export function getForexMultiHourBucketCloseMs(tsMs: number, tfMs: number): number {
  const bucketOpenMs = alignForexMultiHourBucketOpenMs(tsMs, tfMs);
  if (tfMs > 3_600_000 && tfMs < 86_400_000 && 86_400_000 % tfMs !== 0) {
    const nyStartMs = getForexNyTradingDayStartMs(bucketOpenMs);
    const nextMidUtcMs = Date.UTC(
      new Date(nyStartMs).getUTCFullYear(),
      new Date(nyStartMs).getUTCMonth(),
      new Date(nyStartMs).getUTCDate() + 1,
    );
    const nextRolloverHour = getUsDstNyRolloverUtcHour(nextMidUtcMs + 12 * 3_600_000);
    const nextRolloverMs = nextMidUtcMs + nextRolloverHour * 3_600_000;
    if (nextRolloverMs > bucketOpenMs && bucketOpenMs + tfMs > nextRolloverMs) {
      return nextRolloverMs;
    }
  }
  return bucketOpenMs + Math.max(1, tfMs);
}

/**
 * Computes formatted time remaining until the active candle closes.
 * Matches TradingView price scale countdown format (MM:SS for <1h, HH:MM:SS for >=1h),
 * using NY 17:00 DST-aware rollover buckets for Forex/CFD multi-hour and daily charts.
 */
export function formatCandleCloseCountdown(
  timeframe: string,
  latestCandleOpenTimeMs: number | null,
  nowMs: number = Date.now(),
  marketContext?: CandleCountdownMarketContext | string | null,
): string | null {
  const parsed = parseTimeframeInput(timeframe);
  if (!parsed) return null;
  if (parsed.unit === 'T') {
    return `${parsed.count} T`;
  }

  const isForexNy = isForexNyInstrument(marketContext);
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
      isForexNy &&
      parsed.unit === 'h' &&
      intervalMs > 3_600_000 &&
      intervalMs < 86_400_000 &&
      intervalMs % 3_600_000 === 0
    ) {
      nextCloseMs = getForexMultiHourBucketCloseMs(nowMs, intervalMs);
    } else if (
      !isForexNy &&
      parsed.unit === 'h' &&
      intervalMs > 3_600_000 &&
      intervalMs < 86_400_000 &&
      intervalMs % 3_600_000 === 0 &&
      86_400_000 % intervalMs !== 0
    ) {
      // TradingView Crypto standard: sub-daily multi-hour bars reset at 00:00 UTC daily open
      // (e.g. 23h -> 00:00..23:00 UTC [23h] + 23:00..00:00 UTC [1h remainder])
      const utcDayStartMs = Math.floor(nowMs / 86_400_000) * 86_400_000;
      const bucketOpenMs = utcDayStartMs + Math.floor((nowMs - utcDayStartMs) / intervalMs) * intervalMs;
      nextCloseMs = Math.min(bucketOpenMs + intervalMs, utcDayStartMs + 86_400_000);
    } else if (isForexNy && parsed.unit === 'D' && parsed.count === 1) {
      const currentStartMs = getForexNyTradingDayStartMs(nowMs);
      const nextMidUtcMs = Date.UTC(
        new Date(currentStartMs).getUTCFullYear(),
        new Date(currentStartMs).getUTCMonth(),
        new Date(currentStartMs).getUTCDate() + 1,
      );
      nextCloseMs = nextMidUtcMs + getUsDstNyRolloverUtcHour(nextMidUtcMs + 12 * 3_600_000) * 3_600_000;
    } else if (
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
  // Keep Tick intervals cleanly grouped in ascending order after time-based intervals (1s..12M -> 1T..1000T)
  if (parsed.unit === 'T') {
    return 1e12 + parsed.count;
  }
  return parsed.count * UNIT_DURATION_SEC[parsed.unit];
}

export function sortTimeframesAscending<T extends string>(timeframes: readonly T[]): T[] {
  return [...timeframes].sort((a, b) => {
    const diff = getTimeframeSortDurationSec(a) - getTimeframeSortDurationSec(b);
    return diff !== 0 ? diff : a.localeCompare(b);
  });
}

const FOREX_DAILY_BREAK_SYMBOLS = new Set([
  'XAUUSD',
  'XAGUSD',
  'USOIL',
  'UKOIL',
  'NGAS',
  'US500',
  'USTEC',
  'US30',
  'UK100',
  'DE40',
  'JP225',
]);
const CRYPTO_247_SYMBOLS = new Set([
  'BTCUSD',
  'ETHUSD',
  'SOLUSD',
  'XRPUSD',
  'BNBUSD',
  'LTCUSD',
  'DOGEUSD',
  'ADAUSD',
]);

function extractBareSymbol(identityKey: string): string {
  const upper = String(identityKey || '').trim().toUpperCase();
  const parts = upper.split(':');
  return parts[parts.length - 1] || upper;
}

export function getUsDstNyRolloverUtcHour(tsMs: number): 21 | 22 {
  const dt = new Date(tsMs);
  const year = dt.getUTCFullYear();
  const marchFirstDow = new Date(Date.UTC(year, 2, 1)).getUTCDay();
  const secondSunMarch = 1 + ((7 - marchFirstDow) % 7) + 7;
  const novFirstDow = new Date(Date.UTC(year, 10, 1)).getUTCDay();
  const firstSunNov = 1 + ((7 - novFirstDow) % 7);
  const dstStartUtc = Date.UTC(year, 2, secondSunMarch, 7, 0, 0);
  const dstEndUtc = Date.UTC(year, 10, firstSunNov, 6, 0, 0);
  return tsMs >= dstStartUtc && tsMs < dstEndUtc ? 21 : 22;
}

export function isForexMarketClosedAt(nowMs: number, latestCandleMs: number, identityKey: string): boolean {
  const sym = extractBareSymbol(identityKey);
  if (CRYPTO_247_SYMBOLS.has(sym)) return false;
  const rolloverHour = getUsDstNyRolloverUtcHour(nowMs);
  const nowDt = new Date(nowMs);
  const latestDt = new Date(latestCandleMs);
  const dow = nowDt.getUTCDay(); // 0=Sun, 5=Fri, 6=Sat
  const hr = nowDt.getUTCHours();
  const todayMidUtcMs = Date.UTC(nowDt.getUTCFullYear(), nowDt.getUTCMonth(), nowDt.getUTCDate());
  const tradingDateMs =
    nowMs >= todayMidUtcMs + rolloverHour * 3_600_000
      ? todayMidUtcMs + 86_400_000
      : todayMidUtcMs;
  const nyTradingDt = new Date(tradingDateMs);
  const nyMm = nyTradingDt.getUTCMonth() + 1;
  const nyDd = nyTradingDt.getUTCDate();
  const isForexHoliday = (nyMm === 12 && nyDd === 25) || (nyMm === 1 && nyDd === 1);
  if (isForexHoliday) {
    return nowMs - latestCandleMs <= 108 * 3_600_000;
  }
  const inWeekend = (dow === 5 && hr >= rolloverHour) || dow === 6 || (dow === 0 && hr < rolloverHour);
  if (!inWeekend) return false;
  const isFridayBar = latestDt.getUTCDay() === 5;
  const isFridayDailyOrClose = isFridayBar && (latestDt.getUTCHours() === 0 || latestDt.getUTCHours() >= 18);
  return isFridayDailyOrClose && nowMs - latestCandleMs <= 76 * 3_600_000;
}

/**
 * Checks candle series continuity while accounting for expected Forex/CFD weekend
 * closures and daily rollover breaks, instead of skipping gap detection entirely.
 */
export function isCandleSeriesContinuous(
  candles: readonly { openTimeMs: number }[],
  timeframe: string,
  identityKey: string,
  knownGaps?: readonly { gapStartMs: number; gapEndMs: number }[],
): boolean {
  if (candles.length < 2) return true;
  const tfSec = getNominalTimeframeDurationSec(timeframe);
  if (!tfSec || tfSec <= 0) return true;
  const stepMs = tfSec * 1000;
  const parsedTf = parseTimeframeInput(timeframe);
  if (parsedTf?.unit === 'T') return true;

  const upperId = String(identityKey || '').trim().toUpperCase();
  const isExnessOrForex = upperId.startsWith('EXNESS') || upperId.includes('FOREX');
  const isIndianMarket =
    !isExnessOrForex &&
    (upperId.startsWith('FYERS:') ||
      upperId.startsWith('NSE:') ||
      upperId.startsWith('BSE:') ||
      upperId.startsWith('MCX:'));
  const bareSym = extractBareSymbol(upperId);
  const is247 = (!isExnessOrForex && !isIndianMarket) || CRYPTO_247_SYMBOLS.has(bareSym);
  const hasDailyBreak = FOREX_DAILY_BREAK_SYMBOLS.has(bareSym);
  const isCoveredByKnownGap = (prevMs: number, currMs: number): boolean => {
    if (!knownGaps || knownGaps.length === 0) return false;
    return knownGaps.some((g) => g.gapStartMs <= currMs && g.gapEndMs >= prevMs);
  };

  for (let i = 1; i < candles.length; i += 1) {
    const prevMs = candles[i - 1].openTimeMs;
    const currMs = candles[i].openTimeMs;
    const diffMs = currMs - prevMs;
    if (diffMs <= stepMs) continue;

    // Calendar month / year lengths vary (1M: 28..31d, NM: up to 31d/mo + leap buffer)
    if (parsedTf?.unit === 'M' && diffMs <= (parsedTf.count * 31 + 5) * 86_400_000) continue;
    if (isCoveredByKnownGap(prevMs, currMs)) continue;

    if (is247) return false;

    if (isIndianMarket) {
      // NSE/BSE sessions close overnight (15:30 -> 09:15 IST), weekends, and exchange holidays
      if (parsedTf?.unit === 'W' && diffMs <= (parsedTf.count * 7 + 7) * 86_400_000) continue;
      const prevIst = new Date(prevMs + 330 * 60_000);
      const currIst = new Date(currMs + 330 * 60_000);
      if (currIst.getUTCDate() !== prevIst.getUTCDate() || currIst.getUTCMonth() !== prevIst.getUTCMonth()) {
        const maxIndianGapDays = parsedTf?.unit === 'D' ? parsedTf.count + 6 : 6;
        if (diffMs <= maxIndianGapDays * 86_400_000) continue;
      }
      return false;
    }

    const prevDt = new Date(prevMs);
    const currDt = new Date(currMs);
    const prevDow = prevDt.getUTCDay();
    const currDow = currDt.getUTCDay();

    // Daily & weekly Forex/CFD bars open at 00:00 UTC and naturally skip Saturdays/Sundays & exchange holidays
    if (parsedTf?.unit === 'D' && diffMs <= (parsedTf.count + 5) * 86_400_000) {
      continue;
    }
    if (parsedTf?.unit === 'W' && diffMs <= (parsedTf.count * 7 + 7) * 86_400_000) {
      continue;
    }

    // Weekend close: Fri >=16:00 UTC (or Fri 4h bar at 16:00/20:00) -> Sun/Mon <= 60h (covers DST & early holiday closes)
    if (
      prevDow === 5 &&
      (prevDt.getUTCHours() >= 16 || stepMs >= 14_400_000) &&
      (currDow === 0 || currDow === 1) &&
      diffMs <= 60 * 3_600_000
    ) {
      continue;
    }
    // Daily maintenance break around 20:00-23:59 UTC (Metals/Oil 1h CME halt, FX rollover, or US holiday early close)
    const prevHr = prevDt.getUTCHours();
    const currHr = currDt.getUTCHours();
    if (hasDailyBreak) {
      if ((prevHr >= 17 && prevHr <= 22) && (currHr === 22 || currHr === 23 || currHr === 0)) {
        if (diffMs <= Math.max(stepMs * 2, 130 * 60_000)) continue;
      }
      // US holiday early close / full holiday halt for Metals & Oil (e.g. Thanksgiving, Christmas, Good Friday)
      if (prevHr >= 16 && (currHr === 22 || currHr === 23 || currHr === 0) && diffMs <= 30 * 3_600_000) {
        continue;
      }
    } else if (stepMs < 3_600_000 && prevHr >= 21 && (currHr === 21 || currHr === 22 || currHr === 23)) {
      if (diffMs <= Math.max(stepMs * 3, 25 * 60_000)) continue;
    }

    return false;
  }

  return true;
}

/**
 * Computes the inclusive millisecond cutoff timestamp for the active Replay candle bar.
 */
export function computeReplayCutoffTimestampMs(
  candles: readonly { openTimeMs: number }[],
  isReplayActive: boolean,
  timeframe?: string,
): number | null {
  if (!isReplayActive) return null;
  if (candles.length === 0) return 0;
  const last = candles[candles.length - 1];
  const nominalSec = timeframe ? getNominalTimeframeDurationSec(timeframe) : null;
  let intervalMs = nominalSec && nominalSec > 0 ? nominalSec * 1000 : 60_000;
  if (candles.length >= 2) {
    // Use 25th-percentile positive diff over recent bars (immune to weekend/session gaps)
    const diffs: number[] = [];
    const start = Math.max(1, candles.length - 12);
    for (let i = start; i < candles.length; i++) {
      const diff = candles[i].openTimeMs - candles[i - 1].openTimeMs;
      if (diff > 0) diffs.push(diff);
    }
    if (diffs.length > 0) {
      diffs.sort((a, b) => a - b);
      intervalMs = diffs[Math.floor(diffs.length * 0.25)];
    }
  }
  return last.openTimeMs + intervalMs - 1;
}
