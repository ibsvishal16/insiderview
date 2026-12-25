/**
 * Exchange Holiday Calendar (Zero-Allocation Hot-Path Lookup)
 *
 * Central, extensible holiday schedule keyed by exchange (`NSE`, `BSE`, `MCX`, `FOREX`).
 * - Crypto (`CRYPTO`, `BINANCE`, `COINDCX`) is strictly 24/7 with zero holidays.
 * - Dates are evaluated in the exchange's local timezone:
 *   - NSE / BSE / MCX: Asia/Kolkata (IST, UTC+05:30)
 *   - FOREX / Global CFDs (Exness, Dukascopy, Swissquote): America/New_York (DST-aware ET)
 * - Circular-announced lunar/variable holidays (Holi, Diwali, Eid, Good Friday, etc.) can be
 *   appended per year into `EXCHANGE_HOLIDAYS_BY_YEAR` without touching any trading or feed logic.
 */

import { getUsDstNyRolloverUtcHour } from './timeframe';

export type HolidayExchangeKey = 'NSE' | 'BSE' | 'MCX' | 'FOREX' | 'CRYPTO';

export interface ExchangeHolidayInfo {
  exchange: Exclude<HolidayExchangeKey, 'CRYPTO'>;
  /** Exchange-local calendar date in `YYYY-MM-DD` format. */
  dateKey: string;
  /** Human-readable holiday name (e.g. `"Christmas"`, `"Republic Day"`). */
  name: string;
}

const IST_OFFSET_MS = 330 * 60_000;

/**
 * Recurring fixed full-day exchange holidays (`MM-DD` in exchange local timezone).
 */
export const RECURRING_EXCHANGE_HOLIDAYS: Readonly<
  Record<Exclude<HolidayExchangeKey, 'CRYPTO'>, Readonly<Record<string, string>>>
> = {
  NSE: {
    '01-26': 'Republic Day',
    '05-01': 'Maharashtra Day',
    '08-15': 'Independence Day',
    '10-02': 'Gandhi Jayanti',
    '12-25': 'Christmas',
  },
  BSE: {
    '01-26': 'Republic Day',
    '05-01': 'Maharashtra Day',
    '08-15': 'Independence Day',
    '10-02': 'Gandhi Jayanti',
    '12-25': 'Christmas',
  },
  MCX: {
    '01-26': 'Republic Day',
    '08-15': 'Independence Day',
    '10-02': 'Gandhi Jayanti',
    '12-25': 'Christmas',
  },
  FOREX: {
    '01-01': "New Year's Day",
    '12-25': 'Christmas',
  },
};

/**
 * Explicit verified per-year exchange holiday dates (`YYYY-MM-DD` -> Holiday Name).
 * Add exchange circular-announced lunar/variable holidays here in one place.
 */
export const EXCHANGE_HOLIDAYS_BY_YEAR: Readonly<
  Record<Exclude<HolidayExchangeKey, 'CRYPTO'>, Readonly<Record<string, string>>>
> = {
  NSE: {
    '2026-12-25': 'Christmas',
    '2027-01-26': 'Republic Day',
    '2027-05-01': 'Maharashtra Day',
    '2027-08-15': 'Independence Day',
    '2027-10-02': 'Gandhi Jayanti',
    '2027-12-25': 'Christmas',
  },
  BSE: {
    '2026-12-25': 'Christmas',
    '2027-01-26': 'Republic Day',
    '2027-05-01': 'Maharashtra Day',
    '2027-08-15': 'Independence Day',
    '2027-10-02': 'Gandhi Jayanti',
    '2027-12-25': 'Christmas',
  },
  MCX: {
    '2026-12-25': 'Christmas',
    '2027-01-26': 'Republic Day',
    '2027-08-15': 'Independence Day',
    '2027-10-02': 'Gandhi Jayanti',
    '2027-12-25': 'Christmas',
  },
  FOREX: {
    '2026-12-25': 'Christmas',
    '2027-01-01': "New Year's Day",
    '2027-12-25': 'Christmas',
  },
};

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/**
 * Formats `nowMs` as `YYYY-MM-DD` in the exchange's local timezone:
 * - `NSE` / `BSE` / `MCX`: `Asia/Kolkata` (UTC+05:30)
 * - `FOREX`: `America/New_York` (UTC-05:00 EST / UTC-04:00 EDT via DST rollover)
 * - `CRYPTO`: UTC
 */
export function formatExchangeLocalDateKey(
  exchange: HolidayExchangeKey,
  nowMs: number = Date.now(),
): string {
  const safeMs = Number.isFinite(nowMs) && nowMs > 0 ? nowMs : Date.now();
  if (exchange === 'FOREX') {
    // Institutional Forex trading day runs from 17:00 NY rollover (21:00 UTC EDT / 22:00 UTC EST)
    // through 17:00 NY the next day (e.g. Christmas Dec 25 runs Dec 24 22:00 UTC -> Dec 25 22:00 UTC).
    const baseDt = new Date(safeMs);
    const todayMidUtcMs = Date.UTC(baseDt.getUTCFullYear(), baseDt.getUTCMonth(), baseDt.getUTCDate());
    const rolloverHour = getUsDstNyRolloverUtcHour(safeMs);
    const tradingDateMs =
      safeMs >= todayMidUtcMs + rolloverHour * 3_600_000
        ? todayMidUtcMs + 86_400_000
        : todayMidUtcMs;
    const td = new Date(tradingDateMs);
    return `${td.getUTCFullYear()}-${pad2(td.getUTCMonth() + 1)}-${pad2(td.getUTCDate())}`;
  }
  const offsetMs =
    exchange === 'NSE' || exchange === 'BSE' || exchange === 'MCX' ? IST_OFFSET_MS : 0;
  const dt = new Date(safeMs + offsetMs);
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

/**
 * Resolves whether `nowMs` falls on a full-day exchange holiday for the given exchange.
 * Crypto (`CRYPTO`) is 24/7 and ALWAYS returns `null`.
 */
export function getExchangeHoliday(
  exchange: HolidayExchangeKey,
  nowMs: number = Date.now(),
): ExchangeHolidayInfo | null {
  if (exchange === 'CRYPTO') return null;

  const dateKey = formatExchangeLocalDateKey(exchange, nowMs);
  const explicitName = EXCHANGE_HOLIDAYS_BY_YEAR[exchange][dateKey];
  if (explicitName) {
    return { exchange, dateKey, name: explicitName };
  }

  const mmDd = dateKey.slice(5);
  const recurringName = RECURRING_EXCHANGE_HOLIDAYS[exchange][mmDd];
  if (recurringName) {
    return { exchange, dateKey, name: recurringName };
  }

  return null;
}

/**
 * Convenience boolean check for full-day exchange holidays.
 */
export function isExchangeHoliday(
  exchange: HolidayExchangeKey,
  nowMs: number = Date.now(),
): boolean {
  return getExchangeHoliday(exchange, nowMs) !== null;
}
