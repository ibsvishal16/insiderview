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

function formatForexNyTradingMmDd(tsMs: number): string {
  const dt = new Date(tsMs);
  const todayMidUtcMs = Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate());
  const rolloverHour = getForexNyRolloverUtcHour(tsMs);
  const tradingDateUtcMs =
    tsMs >= todayMidUtcMs + rolloverHour * 3_600_000
      ? todayMidUtcMs + 86_400_000
      : todayMidUtcMs;
  const td = new Date(tradingDateUtcMs);
  const m = td.getUTCMonth() + 1;
  const d = td.getUTCDate();
  return `${m < 10 ? `0${m}` : String(m)}-${d < 10 ? `0${d}` : String(d)}`;
}

/**
 * Returns true if `tsMs` falls on a major global Forex / CFD exchange holiday trading day
 * aligned to the institutional NY 17:00 rollover session boundary (e.g. Christmas Dec 25 runs
 * from Dec 24 22:00 UTC [Dec 25 03:30 IST] to Dec 25 22:00 UTC; New Year's Day Jan 1 runs
 * from Dec 31 22:00 UTC to Jan 1 22:00 UTC). Always false for 24/7 crypto.
 */
export function isForexHolidayAtMs(tsMs: number, symbolOrId: string): boolean {
  if (!Number.isFinite(tsMs) || tsMs <= 0) return false;
  if (isForexCrypto247Symbol(symbolOrId)) return false;
  return FOREX_FIXED_HOLIDAY_MMDD.has(formatForexNyTradingMmDd(tsMs));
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
 * Returns true if a sub-daily Forex bar lies entirely inside a closed weekend window OR a
 * major global Forex exchange holiday (Christmas Dec 25 / New Year's Day Jan 1 NY-rollover day,
 * where thin-book Dukascopy raw BID quotes produce 100–250 pip barcode spikes), or is a
 * zero-volume flat stub sitting on a closure boundary.
 */
export function isForexWeekendSubDailyBar(
  candle: Pick<StoredCandle, 'openTimeMs' | 'open' | 'high' | 'low' | 'close' | 'volume'>,
  tfMs: number,
  symbolOrId: string,
): boolean {
  if (isForexCrypto247Symbol(symbolOrId)) return false;
  if (tfMs <= 0 || tfMs >= 86_400_000) return false;

  const openClosed = isForexClosedOrHolidayAtMs(candle.openTimeMs, symbolOrId);
  if (!openClosed) return false;

  // Bar opens inside closed weekend/holiday. Check if the bar's end extends past reopen
  // (e.g. a 4h bar opening Sun 20:00 UTC spans 20:00-24:00, which covers the 21:00/22:00 Sunday open).
  const endMinus1Ms = candle.openTimeMs + tfMs - 1;
  const endClosed = isForexClosedOrHolidayAtMs(endMinus1Ms, symbolOrId);
  if (endClosed) {
    // Entire bar is inside weekend/holiday closure -> strictly invalid!
    return true;
  }

  // Bar straddles session reopen: keep ONLY if it has genuine market movement or volume (drop flat 0-vol stubs)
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

    if (isForexHolidayAtMs(dayStartMs + 12 * 3_600_000, symbolOrId)) {
      // Major global Forex holiday (Christmas Dec 25 / New Year's Day Jan 1) -> drop thin-book holiday artifact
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
 * Returns true if a sub-daily Forex bar falls within the NY 17:00 bank rollover window
 * (`±75 min` around 21:00 UTC EDT / 22:00 UTC EST, or the final 60 min before Friday NY close),
 * where OTC BID-only feeds (`offer_side=B`) suffer artificial 15–40 pip downward spread blowouts
 * that do not exist on Midpoint `(Bid + Ask) / 2` institutional charts.
 */
export function isInForexNyRolloverWindowMs(tsMs: number, tfMs: number): boolean {
  if (!Number.isFinite(tsMs) || tsMs <= 0 || tfMs <= 0 || tfMs > 4 * 3_600_000) return false;
  const rolloverHour = getForexNyRolloverUtcHour(tsMs);
  const dt = new Date(tsMs);
  const dayUtcMs = Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate());
  const rolloverMs = dayUtcMs + rolloverHour * 3_600_000;
  const barEndMs = tsMs + tfMs;
  // Window covers [rollover - 60m, rollover + 75m] (and handles midnight wrap when rollover is 22:00 UTC)
  const winStart = rolloverMs - 60 * 60_000;
  const winEnd = rolloverMs + 75 * 60_000;
  if (barEndMs >= winStart && tsMs <= winEnd) return true;
  // Also catch 00:00 UTC bar immediately after a 22:00 UTC winter rollover if tfMs overlaps
  const prevRolloverMs = rolloverMs - 86_400_000;
  return tsMs <= prevRolloverMs + 75 * 60_000;
}

/**
 * Surgically removes artificial Dukascopy `offer_side=B` (raw BID) downward spread spikes
 * occurring strictly during the NY 17:00 rollover window when price immediately snaps right back
 * to the pre-rollover level within 1–4 bars.
 *
 * Guarantees:
 *  - NEVER touches bars outside the NY 17:00 rollover liquidity window (real CPI/NFP/FOMC moves untouched).
 *  - NEVER touches a genuine directional selloff during rollover (requires clean post-rollover snapback).
 */
export function repairForexRolloverSpreadSpikes(
  candles: readonly StoredCandle[],
  tfMs: number,
  symbolOrId: string,
): { candles: StoredCandle[]; repairedCount: number } {
  if (
    candles.length < 5 ||
    tfMs <= 0 ||
    tfMs > 4 * 3_600_000 ||
    isForexCrypto247Symbol(symbolOrId)
  ) {
    return { candles: candles.slice(), repairedCount: 0 };
  }

  const out = candles.map((c) => ({ ...c }));
  let repairedCount = 0;

  // Pre-flag rollover-window bars so neighbor anchors always come from clean liquid bars
  const inRollover = new Uint8Array(out.length);
  for (let i = 0; i < out.length; i += 1) {
    if (isInForexNyRolloverWindowMs(out[i].openTimeMs, tfMs)) {
      inRollover[i] = 1;
    }
  }

  const maxAnchorLook = Math.max(4, Math.min(24, Math.ceil((270 * 60_000) / tfMs)));

  for (let i = 1; i < out.length - 1; i += 1) {
    if (!inRollover[i]) continue;

    // Locate nearest clean liquid bar immediately before and after this rollover window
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

    // Compute local median true bar range from up to 16 nearby non-rollover bars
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
    if (bar.source === 'dukascopy_ecn_midpoint') continue;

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
    // Spike must be abnormally deep (either >= 2.8x typical range OR a classic isolated 1h/4h NY rollover BID wick)
    const minSpikeThreshold = isClassicHourlyRolloverWick
      ? Math.max(medRange * 1.5, bridgeMid * 0.0012)
      : Math.max(medRange * 2.8, bridgeMid * 0.001);
    if (downExcursion <= minSpikeThreshold) continue;

    // Post-rollover price must snap back near pre-rollover level (proves temporary Bid-spread blowout, not a real crash!)
    const netDirectionalMove = Math.abs(nextBar.close - prevBar.close);
    if (netDirectionalMove > downExcursion * 0.45) continue;

    // Clamp distorted downward Bid-spread excursion smoothly into the bridged liquid envelope
    const floorLow = neighborLowFloor - medRange * (isClassicHourlyRolloverWick ? 0.35 : 0.45);
    const clampedLow = Math.max(bar.low, floorLow);
    const clampedOpen = bar.open < floorLow ? Math.max(bar.open, bridgeRefLow - medRange * 0.25) : bar.open;
    const clampedClose = bar.close < floorLow ? Math.max(bar.close, bridgeRefLow - medRange * 0.25) : bar.close;
    const nextLow = Math.min(clampedLow, clampedOpen, clampedClose);
    const nextHigh = Math.max(bar.high, clampedOpen, clampedClose);

    if (
      nextLow > bar.low ||
      clampedOpen !== bar.open ||
      clampedClose !== bar.close
    ) {
      bar.open = clampedOpen;
      bar.close = clampedClose;
      bar.low = nextLow;
      bar.high = nextHigh;
      repairedCount += 1;
    }
  }

  return { candles: out, repairedCount };
}

/**
 * Sanitizes any Forex candle array across all timeframes:
 * - Sub-daily (< 1D): drops pure weekend bars & flat weekend stubs, and cleans NY-rollover BID spread spikes
 * - Daily (1D): drops Saturday & rolls Sunday's 2-hour session into Monday (5 clean Mon-Fri bars/week)
 * - 24/7 Crypto (BTCUSD/ETHUSD): untouched
 */
export function sanitizeForexSeriesCandles(
  candles: readonly StoredCandle[],
  timeframe: string,
  tfMs: number,
  symbolOrId: string,
): { candles: StoredCandle[]; removedOrMergedCount: number; repairedSpikeCount?: number } {
  if (candles.length === 0 || isForexCrypto247Symbol(symbolOrId)) {
    return { candles: candles.slice(), removedOrMergedCount: 0, repairedSpikeCount: 0 };
  }

  const tfNorm = timeframe.trim();
  if (tfNorm === '1D' || tfNorm === '1d' || tfMs === 86_400_000) {
    const normalized = normalizeForexDailyCandlesNoSunday(candles, symbolOrId);
    return {
      candles: normalized,
      removedOrMergedCount: Math.max(0, candles.length - normalized.length),
      repairedSpikeCount: 0,
    };
  }

  if (tfMs > 0 && tfMs < 86_400_000) {
    const filtered = candles.filter((c) => !isForexWeekendSubDailyBar(c, tfMs, symbolOrId));
    const repaired = repairForexRolloverSpreadSpikes(filtered, tfMs, symbolOrId);
    return {
      candles: repaired.candles,
      // Keep `removedOrMergedCount` strictly for dropped weekend/grid bars so in-place rollover
      // spike repairs never trigger redundant `hadOffGrid` cold-network backfills.
      removedOrMergedCount: Math.max(0, candles.length - filtered.length),
      repairedSpikeCount: repaired.repairedCount,
    };
  }

  return { candles: candles.slice(), removedOrMergedCount: 0, repairedSpikeCount: 0 };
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
