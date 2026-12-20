import type { StoredCandle } from '../storage/types';

const CRYPTO_247_SYMBOLS = new Set([
  'BTCUSD',
  'ETHUSD',
  'BTCUSDT',
  'ETHUSDT',
  'SOLUSDT',
  'BNBUSDT',
  'XRPUSDT',
  'SOLUSD',
  'BNBUSD',
  'XRPUSD',
]);

const CRYPTO_247_BASES = new Set([
  'BTC',
  'ETH',
  'SOL',
  'BNB',
  'XRP',
  'ADA',
  'DOGE',
  'LTC',
  'AVAX',
  'LINK',
  'DOT',
  'MATIC',
  'POL',
  'BCH',
  'XLM',
  'UNI',
  'ATOM',
  'TRX',
  'TON',
  'NEAR',
  'SUI',
  'APT',
  'ARB',
  'OP',
  'SHIB',
  'PEPE',
  'AAVE',
  'FIL',
  'ETC',
  'ICP',
]);

const KNOWN_FX_FIAT_OR_METAL_CODES = new Set([
  'USD', 'EUR', 'GBP', 'JPY', 'CHF', 'AUD', 'NZD', 'CAD',
  'CNH', 'CNY', 'HKD', 'SGD', 'SEK', 'NOK', 'DKK', 'MXN',
  'ZAR', 'TRY', 'PLN', 'HUF', 'CZK', 'ILS', 'THB',
  'XAU', 'XAG', 'XPT', 'XPD',
]);

const KNOWN_CFD_FOREX_SYMBOLS = new Set([
  'USOIL',
  'UKOIL',
  'BRENT',
  'BRENTUSD',
  'WTI',
  'WTIUSD',
  'XTIUSD',
  'XBRUSD',
  'NGAS',
  'XNGUSD',
  'US30',
  'US500',
  'USTEC',
  'SPX500',
  'NAS100',
  'US100',
  'GER40',
  'DE40',
  'UK100',
  'JP225',
  'FRA40',
  'AUS200',
  'HK50',
  'ESP35',
  'EU50',
  'EUSTX50',
  'USDX',
  'DXY',
]);

const FOREX_NY_PROVIDER_HINTS = new Set([
  'EXNESS_API',
  'EXNESS',
  'SWISSQUOTE',
  'DUKASCOPY',
  'FOREX',
  'OANDA',
]);

function extractBareForexSymbol(symbolOrId: string): string {
  const upper = String(symbolOrId || '').trim().toUpperCase();
  const bare = upper.includes(':') ? upper.split(':').pop() ?? upper : upper;
  return bare.replace(/[^A-Z0-9]/g, '').replace(/[MCZ]$/, '');
}

/** Returns true for 24/7 crypto instruments listed under Exness (BTCUSD, ETHUSD) or any crypto symbol/exchange. */
export function isForexCrypto247Symbol(symbolOrId: string): boolean {
  const upper = String(symbolOrId || '').trim().toUpperCase();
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
  const bare = extractBareForexSymbol(upper);
  if (CRYPTO_247_SYMBOLS.has(bare)) return true;
  if (bare.endsWith('USDT') || bare.endsWith('USDC') || bare.endsWith('BUSD') || bare.endsWith('INR')) {
    return true;
  }
  if (bare.endsWith('USD') && bare.length > 3) {
    const base = bare.slice(0, -3);
    if (CRYPTO_247_BASES.has(base)) return true;
  }
  return false;
}

/**
 * Returns true for any Forex / Metals / Energy / CFD series that follows New York 17:00
 * DST-aware rollover scheduling (22:00 UTC EST, 21:00 UTC EDT) rather than UTC midnight.
 * Covers Exness, Swissquote, Dukascopy, generic FOREX feeds, and bare FX pairs (e.g. EURUSD, XAUUSD).
 */
export function isForexNySeries(
  symbolOrId: string,
  provider?: string,
  productType?: string,
): boolean {
  const upper = String(symbolOrId || '').trim().toUpperCase();
  const prov = String(provider || '').trim().toUpperCase();
  const prod = String(productType || '').trim().toUpperCase();

  if (
    upper.startsWith('FYERS:') ||
    upper.startsWith('NSE:') ||
    upper.startsWith('BSE:') ||
    upper.startsWith('MCX:') ||
    prov === 'FYERS'
  ) {
    return false;
  }
  if (prod === 'CRYPTO' || isForexCrypto247Symbol(upper)) {
    return false;
  }
  if (FOREX_NY_PROVIDER_HINTS.has(prov)) {
    return true;
  }
  if (
    upper.startsWith('EXNESS:') ||
    upper.startsWith('SWISSQUOTE:') ||
    upper.startsWith('DUKASCOPY:') ||
    upper.startsWith('FOREX:') ||
    upper.startsWith('OANDA:') ||
    upper.includes(':FOREX:') ||
    upper.includes(':METALS:') ||
    upper.includes(':COMMODITY:') ||
    upper.includes(':CFD:')
  ) {
    return true;
  }
  if (prod === 'FOREX' || prod === 'FX' || prod === 'METALS' || prod === 'COMMODITY' || prod === 'CFD') {
    return true;
  }
  const bare = extractBareForexSymbol(upper);
  if (KNOWN_CFD_FOREX_SYMBOLS.has(bare)) return true;
  if (bare.length === 6) {
    const base = bare.slice(0, 3);
    const quote = bare.slice(3, 6);
    return KNOWN_FX_FIAT_OR_METAL_CODES.has(base) && KNOWN_FX_FIAT_OR_METAL_CODES.has(quote);
  }
  return false;
}

function getNthSundayOfMonthUtcMs(year: number, monthZeroBased: number, nth: number, utcHour: number): number {
  const firstDayDow = new Date(Date.UTC(year, monthZeroBased, 1)).getUTCDay();
  const firstSundayDate = 1 + ((7 - firstDayDow) % 7);
  const targetDate = firstSundayDate + (nth - 1) * 7;
  return Date.UTC(year, monthZeroBased, targetDate, utcHour, 0, 0, 0);
}

/**
 * Exact US Eastern Daylight Saving Time check (2nd Sunday March 02:00 EST = 07:00 UTC
 * to 1st Sunday November 02:00 EDT = 06:00 UTC).
 * Returns NY 17:00 market rollover hour in UTC: `21` during EDT (summer), `22` during EST (winter).
 */
export function getForexNyRolloverUtcHour(tsMs: number): 21 | 22 {
  const dt = new Date(tsMs);
  const year = dt.getUTCFullYear();
  const dstStartUtcMs = getNthSundayOfMonthUtcMs(year, 2, 2, 7); // 2nd Sunday of March, 07:00 UTC
  const dstEndUtcMs = getNthSundayOfMonthUtcMs(year, 10, 1, 6); // 1st Sunday of November, 06:00 UTC
  return tsMs >= dstStartUtcMs && tsMs < dstEndUtcMs ? 21 : 22;
}

/**
 * Exact institutional Forex Spot / Metals / Energy weekend closure check:
 * Closed strictly from Friday 17:00 New York (21:00 UTC EDT / 22:00 UTC EST)
 * until Sunday 17:00 New York (21:00 UTC EDT / 22:00 UTC EST).
 */
export function isForexMarketClosedAtMs(tsMs: number, symbolOrId: string): boolean {
  if (!Number.isFinite(tsMs) || tsMs <= 0) return false;
  if (isForexCrypto247Symbol(symbolOrId)) return false;

  const rolloverHour = getForexNyRolloverUtcHour(tsMs);
  const dt = new Date(tsMs);
  const dow = dt.getUTCDay(); // 0=Sun, 5=Fri, 6=Sat
  const hour = dt.getUTCHours();

  if (dow === 6) return true; // All Saturday UTC
  if (dow === 5 && hour >= rolloverHour) return true; // Friday after NY 17:00 close
  if (dow === 0 && hour < rolloverHour) return true; // Sunday before NY 17:00 open
  return false;
}

const FOREX_FIXED_HOLIDAY_MMDD = new Set(['01-01', '12-25']);
const INDIAN_NSE_FIXED_HOLIDAY_MMDD = new Set(['01-26', '05-01', '08-15', '10-02', '12-25']);
const INDIAN_MCX_FIXED_HOLIDAY_MMDD = new Set(['01-26', '08-15', '10-02', '12-25']);
const IST_OFFSET_MS = 330 * 60_000;

function formatMmDdWithOffset(tsMs: number, offsetMs: number): string {
  const dt = new Date(tsMs + offsetMs);
  const m = dt.getUTCMonth() + 1;
  const d = dt.getUTCDate();
  return `${m < 10 ? `0${m}` : String(m)}-${d < 10 ? `0${d}` : String(d)}`;
}

/**
 * Returns true if `tsMs` falls on a major global Forex / CFD exchange holiday
 * (Christmas Dec 25, New Year's Day Jan 1 in NY local timezone). Always false for 24/7 crypto.
 */
export function isForexHolidayAtMs(tsMs: number, symbolOrId: string): boolean {
  if (!Number.isFinite(tsMs) || tsMs <= 0) return false;
  if (isForexCrypto247Symbol(symbolOrId)) return false;
  const rolloverHour = getForexNyRolloverUtcHour(tsMs);
  const nyOffsetMs = (rolloverHour === 21 ? -4 : -5) * 3_600_000;
  return FOREX_FIXED_HOLIDAY_MMDD.has(formatMmDdWithOffset(tsMs, nyOffsetMs));
}

/**
 * Returns true if Forex / CFD market is closed for EITHER weekend OR a major exchange holiday.
 * Used by staleness & live backfill checks so upstream REST feeds never thrash on holidays.
 */
export function isForexClosedOrHolidayAtMs(tsMs: number, symbolOrId: string): boolean {
  return isForexMarketClosedAtMs(tsMs, symbolOrId) || isForexHolidayAtMs(tsMs, symbolOrId);
}

/**
 * Returns true if `tsMs` falls on an Indian NSE/BSE or MCX full-day fixed exchange holiday (IST).
 */
export function isIndianExchangeHolidayAtMs(tsMs: number, isMcx = false): boolean {
  if (!Number.isFinite(tsMs) || tsMs <= 0) return false;
  const mmDd = formatMmDdWithOffset(tsMs, IST_OFFSET_MS);
  return isMcx ? INDIAN_MCX_FIXED_HOLIDAY_MMDD.has(mmDd) : INDIAN_NSE_FIXED_HOLIDAY_MMDD.has(mmDd);
}

/**
 * If `nowMs` falls during the Forex weekend closure or a major Forex exchange holiday,
 * snaps backward to the last active market timestamp so staleness checks never mistake
 * a weekend or holiday closure for missing live data.
 */
export function getLastForexMarketActiveMs(nowMs: number, symbolOrId: string): number {
  if (!isForexClosedOrHolidayAtMs(nowMs, symbolOrId)) {
    return nowMs;
  }
  let cursor = nowMs;
  // Step back at most 5 calendar days (handles holiday adjacent to weekend, e.g. Fri Dec 25 -> Sun Dec 27)
  for (let steps = 0; steps < 6; steps += 1) {
    if (isForexMarketClosedAtMs(cursor, symbolOrId)) {
      const dt = new Date(cursor);
      const dow = dt.getUTCDay();
      const daysBackToFriday = dow === 5 ? 0 : dow === 6 ? 1 : 2;
      const fridayNoonUtc = Date.UTC(
        dt.getUTCFullYear(),
        dt.getUTCMonth(),
        dt.getUTCDate() - daysBackToFriday,
        12,
        0,
        0,
      );
      const fridayCloseHour = getForexNyRolloverUtcHour(fridayNoonUtc);
      cursor = Date.UTC(
        dt.getUTCFullYear(),
        dt.getUTCMonth(),
        dt.getUTCDate() - daysBackToFriday,
        fridayCloseHour,
        0,
        0,
      );
      if (!isForexHolidayAtMs(cursor - 60_000, symbolOrId)) {
        return cursor;
      }
      cursor -= 60_000;
    }
    if (isForexHolidayAtMs(cursor, symbolOrId)) {
      // Snap back to start of this NY trading day (rollover close of preceding active session)
      cursor = getForexNyTradingDayStartMs(cursor) - 60_000;
      continue;
    }
    return cursor;
  }
  return cursor;
}

/**
 * Checks whether the interval `(prevOpenMs, nextOpenMs)` spans purely across a standard
 * Forex weekend closure (Friday afternoon/close -> Sunday open/Monday morning) with at most
 * a small tolerance (`<= 3h` extra around rollover), rather than missing weekday trading hours.
 */
export function isGapPurelyForexWeekend(
  prevOpenMs: number,
  nextOpenMs: number,
  tfMs: number,
  symbolOrId: string,
): boolean {
  if (isForexCrypto247Symbol(symbolOrId)) return false;
  const deltaMs = nextOpenMs - prevOpenMs;
  if (deltaMs <= tfMs) return false;
  // Standard weekend closure is 48h (Fri 21/22 UTC -> Sun 21/22 UTC); allow up to 54h + 2*tfMs for quiet reopen
  if (deltaMs > 54 * 3_600_000 + Math.max(tfMs * 2, 3_600_000)) return false;
  const prevDow = new Date(prevOpenMs).getUTCDay();
  const nextDow = new Date(nextOpenMs).getUTCDay();
  return prevDow === 5 && (nextDow === 0 || nextDow === 1);
}

/**
 * Returns true if a sub-daily Forex bar lies entirely inside the closed weekend window,
 * or is a zero-volume flat stub sitting on the weekend closure boundary.
 */
export function isForexWeekendSubDailyBar(
  candle: Pick<StoredCandle, 'openTimeMs' | 'open' | 'high' | 'low' | 'close' | 'volume'>,
  tfMs: number,
  symbolOrId: string,
): boolean {
  if (isForexCrypto247Symbol(symbolOrId)) return false;
  if (tfMs <= 0 || tfMs >= 86_400_000) return false;

  const openClosed = isForexMarketClosedAtMs(candle.openTimeMs, symbolOrId);
  if (!openClosed) return false;

  // Bar opens inside closed weekend. Check if the bar's end extends past Sunday open
  // (e.g. a 4h bar opening Sun 20:00 UTC spans 20:00-24:00, which covers the 21:00/22:00 Sunday open).
  const endMinus1Ms = candle.openTimeMs + tfMs - 1;
  const endClosed = isForexMarketClosedAtMs(endMinus1Ms, symbolOrId);
  if (endClosed) {
    // Entire bar is inside weekend closure -> strictly invalid!
    return true;
  }

  // Bar straddles Sunday open: keep ONLY if it has genuine market movement or volume (drop flat 0-vol stubs)
  const isFlatZeroVol =
    candle.open === candle.high &&
    candle.high === candle.low &&
    candle.low === candle.close &&
    (!Number.isFinite(candle.volume) || candle.volume <= 0);
  return isFlatZeroVol;
}

/**
 * Eliminates tiny 2-hour Sunday daily Forex candles (Dukascopy UTC midnight split) by rolling
 * Sunday (`getUTCDay() === 0`) OHLCV cleanly into Monday (`openTimeMs + 86_400_000`), matching
 * TradingView / Institutional NY-Close 5-day Forex daily candles (Mon-Fri).
 * Also removes any erroneous Saturday (`getUTCDay() === 6`) daily candles.
 */
export function normalizeForexDailyCandlesNoSunday(
  candles: readonly StoredCandle[],
  symbolOrId: string,
): StoredCandle[] {
  if (candles.length === 0 || isForexCrypto247Symbol(symbolOrId)) {
    return candles.slice();
  }

  const sorted = [...candles].sort((a, b) => a.openTimeMs - b.openTimeMs);
  const byDayMs = new Map<number, StoredCandle>();
  const pendingSundays: StoredCandle[] = [];

  for (const bar of sorted) {
    const dayStartMs = getForexNyTradingDateUtcMs(bar.openTimeMs);
    const dow = new Date(dayStartMs).getUTCDay();

    if (dow === 6) {
      // Saturday daily bar is pure weekend artifact -> drop
      continue;
    }

    if (dow === 0) {
      // Hold Sunday bar to roll into Monday (dayStartMs + 86_400_000)
      pendingSundays.push({ ...bar, openTimeMs: dayStartMs });
      continue;
    }

    const existing = byDayMs.get(dayStartMs);
    if (!existing) {
      byDayMs.set(dayStartMs, { ...bar, openTimeMs: dayStartMs });
    } else if (bar.updatedAtMs >= existing.updatedAtMs || (bar.isComplete && !existing.isComplete)) {
      byDayMs.set(dayStartMs, { ...bar, openTimeMs: dayStartMs });
    }
  }

  // Merge every Sunday 2-hour stub into Monday's canonical daily bar
  for (const sunBar of pendingSundays) {
    // Skip pure flat zero-volume weekend stubs (e.g. stale Swissquote Sunday daytime polls)
    const isFlatZeroVol =
      sunBar.open === sunBar.high &&
      sunBar.high === sunBar.low &&
      sunBar.low === sunBar.close &&
      (!Number.isFinite(sunBar.volume) || sunBar.volume <= 0);
    if (isFlatZeroVol) continue;

    const mondayMs = sunBar.openTimeMs + 86_400_000;
    const monday = byDayMs.get(mondayMs);
    if (monday) {
      // Roll Sunday open/high/low/volume into Monday
      monday.open = sunBar.open;
      monday.high = Math.max(monday.high, sunBar.high);
      monday.low = Math.min(monday.low, sunBar.low);
      monday.volume = (Number.isFinite(monday.volume) ? monday.volume : 0) + (Number.isFinite(sunBar.volume) ? sunBar.volume : 0);
      if (typeof sunBar.buyVolume === 'number' || typeof monday.buyVolume === 'number') {
        monday.buyVolume = (monday.buyVolume ?? 0) + (sunBar.buyVolume ?? 0);
      }
      if (typeof sunBar.sellVolume === 'number' || typeof monday.sellVolume === 'number') {
        monday.sellVolume = (monday.sellVolume ?? 0) + (sunBar.sellVolume ?? 0);
      }
      monday.tradeCount = (monday.tradeCount ?? 0) + (sunBar.tradeCount ?? 0);
    } else {
      // Live Sunday evening (after NY 17:00 open, before Monday 00:00 UTC): stamp directly as Monday's forming candle
      byDayMs.set(mondayMs, {
        ...sunBar,
        openTimeMs: mondayMs,
        isComplete: false,
      });
    }
  }

  return Array.from(byDayMs.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
}

/**
 * Sanitizes any Forex candle array across all timeframes:
 * - Sub-daily (< 1D): drops pure weekend bars & flat weekend stubs
 * - Daily (1D): drops Saturday & rolls Sunday's 2-hour session into Monday (5 clean Mon-Fri bars/week)
 * - 24/7 Crypto (BTCUSD/ETHUSD): untouched
 */
export function sanitizeForexSeriesCandles(
  candles: readonly StoredCandle[],
  timeframe: string,
  tfMs: number,
  symbolOrId: string,
): { candles: StoredCandle[]; removedOrMergedCount: number } {
  if (candles.length === 0 || isForexCrypto247Symbol(symbolOrId)) {
    return { candles: candles.slice(), removedOrMergedCount: 0 };
  }

  const tfNorm = timeframe.trim();
  if (tfNorm === '1D' || tfNorm === '1d' || tfMs === 86_400_000) {
    const normalized = normalizeForexDailyCandlesNoSunday(candles, symbolOrId);
    return {
      candles: normalized,
      removedOrMergedCount: Math.max(0, candles.length - normalized.length),
    };
  }

  if (tfMs > 0 && tfMs < 86_400_000) {
    const filtered = candles.filter((c) => !isForexWeekendSubDailyBar(c, tfMs, symbolOrId));
    return {
      candles: filtered,
      removedOrMergedCount: Math.max(0, candles.length - filtered.length),
    };
  }

  return { candles: candles.slice(), removedOrMergedCount: 0 };
}

export interface ForexWeekdayGapInfo {
  hasGap: boolean;
  earliestGapStartMs: number;
  latestGapEndMs: number;
  missingBarsEstimate: number;
}

/**
 * Scans the recent tail of a Forex sub-daily series for abnormal weekday gaps
 * (like missing 1-2 trading days on 15m while 1h/4h have data), ignoring expected
 * Fri 17:00 NY -> Sun 17:00 NY weekend closures.
 */
export function detectForexWeekdayGap(
  candles: readonly StoredCandle[],
  tfMs: number,
  symbolOrId: string,
  scanWindowBars = 120,
): ForexWeekdayGapInfo {
  const none: ForexWeekdayGapInfo = {
    hasGap: false,
    earliestGapStartMs: 0,
    latestGapEndMs: 0,
    missingBarsEstimate: 0,
  };
  if (candles.length < 2 || tfMs <= 0 || tfMs >= 86_400_000 || isForexCrypto247Symbol(symbolOrId)) {
    return none;
  }

  const startIdx = Math.max(1, candles.length - scanWindowBars);
  // Allow small daily maintenance breaks (up to 90 min on 1m-15m, or 2.5 * tfMs on 30m-4h)
  const maxAllowedWeekdayGapMs = Math.max(tfMs * 3, 95 * 60_000);
  let earliestGapStartMs = Infinity;
  let latestGapEndMs = 0;
  let missingBarsEstimate = 0;

  for (let i = startIdx; i < candles.length; i += 1) {
    const prevMs = candles[i - 1].openTimeMs;
    const nextMs = candles[i].openTimeMs;
    const diff = nextMs - prevMs;
    if (diff <= maxAllowedWeekdayGapMs) continue;
    if (isGapPurelyForexWeekend(prevMs, nextMs, tfMs, symbolOrId)) continue;
    // Do not flag gaps that span a major global Forex holiday (Christmas / New Year's Day),
    // including holiday + weekend stretches (e.g. Thu Dec 24 -> Mon Dec 28).
    if (diff <= 120 * 3_600_000) {
      let spansHoliday = false;
      for (let probeMs = prevMs + 6 * 3_600_000; probeMs < nextMs; probeMs += 12 * 3_600_000) {
        if (isForexHolidayAtMs(probeMs, symbolOrId)) {
          spansHoliday = true;
          break;
        }
      }
      if (spansHoliday) continue;
    }

    if (prevMs < earliestGapStartMs) earliestGapStartMs = prevMs;
    if (nextMs > latestGapEndMs) latestGapEndMs = nextMs;
    missingBarsEstimate += Math.max(1, Math.floor(diff / tfMs) - 1);
  }

  if (!Number.isFinite(earliestGapStartMs)) {
    return none;
  }
  return {
    hasGap: true,
    earliestGapStartMs,
    latestGapEndMs,
    missingBarsEstimate,
  };
}

/**
 * Maps any timestamp to its canonical NY-rollover trading calendar date at `00:00 UTC`.
 * Timestamps on/after NY 17:00 rollover (`21:00 UTC` EDT / `22:00 UTC` EST) advance to the
 * next trading calendar date (skipping Saturday onto Monday), while `00:00 UTC` inputs map
 * to their own calendar date cleanly.
 */
export function getForexNyTradingDateUtcMs(tsMs: number): number {
  const dt = new Date(tsMs);
  const todayMidUtcMs = Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate());
  const todayRolloverMs = todayMidUtcMs + getForexNyRolloverUtcHour(tsMs) * 3_600_000;
  if (tsMs >= todayRolloverMs) {
    const nextMidUtcMs = todayMidUtcMs + 86_400_000;
    return new Date(nextMidUtcMs).getUTCDay() === 6 ? nextMidUtcMs + 2 * 86_400_000 : nextMidUtcMs;
  }
  return todayMidUtcMs;
}

/**
 * Returns the exact NY 17:00 rollover start timestamp (`21:00 UTC` EDT / `22:00 UTC` EST)
 * of the Forex trading day containing `tsMs`.
 */
export function getForexNyTradingDayStartMs(tsMs: number): number {
  const dt = new Date(tsMs);
  const todayMidUtcMs = Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate());
  const todayRolloverHour = getForexNyRolloverUtcHour(todayMidUtcMs + 12 * 3_600_000);
  const todayRolloverMs = todayMidUtcMs + todayRolloverHour * 3_600_000;
  if (tsMs >= todayRolloverMs) {
    return todayRolloverMs;
  }
  const prevMidUtcMs = todayMidUtcMs - 86_400_000;
  const prevRolloverHour = getForexNyRolloverUtcHour(prevMidUtcMs + 12 * 3_600_000);
  return prevMidUtcMs + prevRolloverHour * 3_600_000;
}

/**
 * Returns true if `tfMs` is a multi-hour sub-daily Forex interval (`2h`, `4h`, `6h`, `8h`, `12h`, etc.)
 * that anchors to New York 17:00 rollover rather than UTC midnight.
 */
export function isForexMultiHourIntervalMs(tfMs: number): boolean {
  return tfMs > 3_600_000 && tfMs < 86_400_000 && tfMs % 3_600_000 === 0;
}

/**
 * Aligns multi-hour Forex timeframes (`2h`, `4h`, `6h`, `8h`, `12h`) to the active NY 17:00
 * DST-aware rollover session grid (`22:00 UTC` base in EST -> `22, 02, 06, 10, 14, 18` for 4h;
 * `21:00 UTC` base in EDT -> `21, 01, 05, 09, 13, 17` for 4h).
 */
export function alignForexMultiHourBucketOpenMs(tsMs: number, tfMs: number): number {
  if (!Number.isFinite(tsMs) || tfMs <= 3_600_000 || tfMs >= 86_400_000) {
    return Math.floor(tsMs / Math.max(1, tfMs)) * Math.max(1, tfMs);
  }
  const nyStartMs = getForexNyTradingDayStartMs(tsMs);
  const offset = Math.max(0, tsMs - nyStartMs);
  return nyStartMs + Math.floor(offset / tfMs) * tfMs;
}

/**
 * Computes the NY-rollover-aligned exclusive close timestamp (when countdown reaches `00:00:00`)
 * for multi-hour Forex timeframes (`2h`, `4h`, `6h`, `8h`, `12h`).
 */
export function getForexMultiHourBucketCloseMs(tsMs: number, tfMs: number): number {
  const bucketOpenMs = alignForexMultiHourBucketOpenMs(tsMs, tfMs);
  if (tfMs > 3_600_000 && tfMs < 86_400_000 && 86_400_000 % tfMs !== 0) {
    const nyStartMs = getForexNyTradingDayStartMs(bucketOpenMs);
    const nextMidUtcMs = Date.UTC(
      new Date(nyStartMs).getUTCFullYear(),
      new Date(nyStartMs).getUTCMonth(),
      new Date(nyStartMs).getUTCDate() + 1,
    );
    const nextRolloverHour = getForexNyRolloverUtcHour(nextMidUtcMs + 12 * 3_600_000);
    const nextRolloverMs = nextMidUtcMs + nextRolloverHour * 3_600_000;
    if (nextRolloverMs > bucketOpenMs && bucketOpenMs + tfMs > nextRolloverMs) {
      return nextRolloverMs;
    }
  }
  return bucketOpenMs + Math.max(1, tfMs);
}

/**
 * Returns `true` iff `openTimeMs` falls strictly on a valid NY-rollover multi-hour bucket open.
 * Stale UTC-midnight `4h` rows (e.g. `00:00/04:00/08:00/12:00/16:00/20:00 UTC`) return `false`.
 */
export function isAlignedForexMultiHourOpenMs(openTimeMs: number, tfMs: number): boolean {
  if (!isForexMultiHourIntervalMs(tfMs)) return true;
  return alignForexMultiHourBucketOpenMs(openTimeMs, tfMs) === openTimeMs;
}
