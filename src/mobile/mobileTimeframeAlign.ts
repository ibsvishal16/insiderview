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

export type MobileMarketAlignKind = 'CRYPTO_UTC' | 'FOREX_NY' | 'NSE_IST';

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
  switch (String(tf).trim()) {
    case '1m': return 60_000;
    case '3m': return 180_000;
    case '5m': return 300_000;
    case '15m': return 900_000;
    case '30m': return 1_800_000;
    case '1h': return 3_600_000;
    case '2h': return 7_200_000;
    case '4h': return 14_400_000;
    case '6h': return 21_600_000;
    case '8h': return 28_800_000;
    case '12h': return 43_200_000;
    case '1D':
    case '1d': return 86_400_000;
    case '1W':
    case '1w': return 604_800_000;
    case '1M': return 2_592_000_000;
    case '12M': return 31_536_000_000;
    default: return 3_600_000;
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

export function isForexWeekendClosedUtcForAlign(tsMs = Date.now()): boolean {
  const d = new Date(tsMs);
  const day = d.getUTCDay();
  const hr = d.getUTCHours();
  const rolloverHour = getForexNyRolloverUtcHour(tsMs);
  if (day === 6) return true;
  if (day === 5 && hr >= rolloverHour) return true;
  if (day === 0 && hr < rolloverHour) return true;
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
  const tfMs = timeframeToMobileMs(tf);

  if (kind === 'NSE_IST') {
    const { istDayMidnightUtcMs, sessionOpenUtcMs, sessionCloseUtcMs } = getNseSessionOpenUtcMs(tsMs);
    if (tf === '12M') {
      const ist = new Date(tsMs + IST_OFFSET_MS);
      return Date.UTC(ist.getUTCFullYear(), 0, 1);
    }
    if (tf === '1M') {
      const ist = new Date(tsMs + IST_OFFSET_MS);
      return Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1);
    }
    if (tf === '1W' || tf === '1w') {
      return snapToMondayUtcMs(istDayMidnightUtcMs);
    }
    if (tf === '1D' || tf === '1d') {
      return istDayMidnightUtcMs;
    }
    if (tf === '8h' || tf === '12h') {
      return sessionOpenUtcMs;
    }
    if (tsMs <= sessionOpenUtcMs) {
      return sessionOpenUtcMs;
    }
    const clampedTs = tsMs >= sessionCloseUtcMs ? sessionCloseUtcMs - 1 : tsMs;
    return sessionOpenUtcMs + Math.floor((clampedTs - sessionOpenUtcMs) / tfMs) * tfMs;
  }

  if (kind === 'FOREX_NY') {
    if (tf === '12M') {
      const td = new Date(getForexNyTradingDateMidnightUtcMs(tsMs));
      return Date.UTC(td.getUTCFullYear(), 0, 1);
    }
    if (tf === '1M') {
      const td = new Date(getForexNyTradingDateMidnightUtcMs(tsMs));
      return Date.UTC(td.getUTCFullYear(), td.getUTCMonth(), 1);
    }
    if (tf === '1W' || tf === '1w') {
      return snapToMondayUtcMs(getForexNyTradingDateMidnightUtcMs(tsMs));
    }
    if (tf === '1D' || tf === '1d') {
      return getForexNyTradingDateMidnightUtcMs(tsMs);
    }
    if (tf === '2h' || tf === '4h' || tf === '6h' || tf === '8h' || tf === '12h') {
      const sessionStartMs = getForexNyTradingDayStartMs(tsMs);
      const offset = Math.max(0, tsMs - sessionStartMs);
      return sessionStartMs + Math.floor(offset / tfMs) * tfMs;
    }
    // 1m, 3m, 5m, 15m, 30m, 1h align identically on UTC boundaries
    return Math.floor(tsMs / tfMs) * tfMs;
  }

  // CRYPTO_UTC
  if (tf === '12M') {
    const d = new Date(tsMs);
    return Date.UTC(d.getUTCFullYear(), 0, 1);
  }
  if (tf === '1M') {
    const d = new Date(tsMs);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  }
  if (tf === '1W' || tf === '1w') {
    const WEEK_MS = 604_800_000;
    return Math.floor((tsMs - MONDAY_EPOCH_MS) / WEEK_MS) * WEEK_MS + MONDAY_EPOCH_MS;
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
  const tfMs = timeframeToMobileMs(tf);

  if (tf === '12M') {
    const d = new Date(bucketOpenMs);
    const nextJan1 = Date.UTC(d.getUTCFullYear() + 1, 0, 1);
    if (kind === 'FOREX_NY') {
      // Previous Dec 31 NY rollover closes the year in Forex
      const prevMid = nextJan1 - 86_400_000;
      const rolloverHour = getForexNyRolloverUtcHour(prevMid + 12 * 3_600_000);
      return prevMid + rolloverHour * 3_600_000;
    }
    return nextJan1;
  }
  if (tf === '1M') {
    const d = new Date(bucketOpenMs);
    const nextMonth1 = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
    if (kind === 'FOREX_NY') {
      const lastDayMid = nextMonth1 - 86_400_000;
      const rolloverHour = getForexNyRolloverUtcHour(lastDayMid + 12 * 3_600_000);
      return lastDayMid + rolloverHour * 3_600_000;
    }
    return nextMonth1;
  }
  if (tf === '1W' || tf === '1w') {
    if (kind === 'FOREX_NY') {
      // Weekly bar (bucketOpenMs = Monday 00:00) rolls into next Monday's week at Sunday NY 17:00
      const sundayMid = bucketOpenMs + 6 * 86_400_000;
      const rolloverHour = getForexNyRolloverUtcHour(sundayMid + 12 * 3_600_000);
      return sundayMid + rolloverHour * 3_600_000;
    }
    return bucketOpenMs + 604_800_000;
  }
  if (kind === 'FOREX_NY' && (tf === '1D' || tf === '1d')) {
    const rolloverHour = getForexNyRolloverUtcHour(bucketOpenMs + 12 * 3_600_000);
    return bucketOpenMs + rolloverHour * 3_600_000;
  }
  if (kind === 'FOREX_NY' && (tf === '2h' || tf === '4h' || tf === '6h' || tf === '8h' || tf === '12h')) {
    // Cap at next NY trading day rollover (handles EST<->EDT 23h/25h transitions cleanly)
    const nextDayStart = getForexNyTradingDayStartMs(bucketOpenMs + 26 * 3_600_000);
    const nominalEnd = bucketOpenMs + tfMs;
    if (nextDayStart > bucketOpenMs && nextDayStart < nominalEnd && nominalEnd - nextDayStart <= 3_600_000) {
      return nextDayStart;
    }
    return nominalEnd;
  }
  if (kind === 'NSE_IST') {
    if (tf === '1D' || tf === '1d') {
      return bucketOpenMs - IST_OFFSET_MS + NSE_CLOSE_UTC_MIN_IN_IST_DAY * 60_000;
    }
    const { sessionCloseUtcMs } = getNseSessionOpenUtcMs(bucketOpenMs);
    if (tf === '8h' || tf === '12h') {
      return sessionCloseUtcMs;
    }
    return Math.min(bucketOpenMs + tfMs, sessionCloseUtcMs > bucketOpenMs ? sessionCloseUtcMs : bucketOpenMs + tfMs);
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
        if (raw.openTimeMs !== existingTyped._lastSubOpenTimeMs) {
          existing.volume = (Number.isFinite(existing.volume) ? existing.volume : 0) + (Number.isFinite(raw.volume) ? raw.volume : 0);
          existingTyped._lastSubOpenTimeMs = raw.openTimeMs;
          existingTyped._subBarCount = (existingTyped._subBarCount ?? 1) + 1;
        } else {
          const prevVol = Number.isFinite(existing.volume) ? existing.volume : 0;
          const nextVol = Number.isFinite(raw.volume) ? raw.volume : 0;
          existing.volume = Math.max(prevVol, nextVol);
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

  return normalizeMobileCandleContinuity(aligned, entry, timeframe);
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
