import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  alignForexMultiHourBucketOpenMs as alignBackendForexMultiHourOpenMs,
  detectForexWeekdayGap,
  getForexMultiHourBucketCloseMs as getBackendForexMultiHourCloseMs,
  getForexNyRolloverUtcHour,
  getLastForexMarketActiveMs,
  isAlignedForexMultiHourOpenMs,
  isForexMarketClosedAtMs,
  isForexNySeries,
  normalizeForexDailyCandlesNoSunday,
  sanitizeForexSeriesCandles,
} from '../../electron/feeds/forex-session-utils';
import { ExnessRestAdapter } from '../../electron/feeds/exness-rest-adapter';
import { MarketFeedManager } from '../../electron/feeds/market-feed-manager';
import { resampleStoredCandles } from '../../electron/feeds/timeframe-utils';
import { fetchCloudCandles } from '../../cloudflare/worker/src/marketProxy';
import { getExchangeSpecification } from '../services/trading/ExchangeSpecEngine';
import { sanitizeAndAlignMobileCandles } from '../mobile/mobileTimeframeAlign';
import { buildQuoteTickerSnapshot, resolveRealtimeExecutionPrices } from '../utils/live-price';
import {
  alignForexMultiHourBucketOpenMs,
  formatCandleCloseCountdown,
  getForexMultiHourBucketCloseMs,
  isForexNyInstrument,
} from '../utils/timeframe';
import type { StoredCandle } from '../../electron/storage/types';
import type { StorageEngine } from '../../electron/storage/storage-engine';

function mkCandle(
  openTimeMs: number,
  ohlc: [number, number, number, number],
  timeframe = '1h',
  volume = 100,
  symbol = 'GBPUSD',
): StoredCandle {
  return {
    instrumentId: `EXNESS:FOREX:${symbol}`,
    symbol,
    provider: 'EXNESS_API',
    productType: 'FOREX',
    timeframe,
    openTimeMs,
    open: ohlc[0],
    high: ohlc[1],
    low: ohlc[2],
    close: ohlc[3],
    volume,
    tradeCount: 10,
    isComplete: true,
    source: 'dukascopy_ecn',
    updatedAtMs: openTimeMs,
  };
}

describe('Forex Multi-Timeframe Alignment, Weekend Closure & No-Sunday Daily Candles', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('enforces exact DST-aware NY 17:00 weekend closure while exempting 24/7 BTCUSD/ETHUSD', () => {
    // Winter EST (Dec 2026): Rollover = 22:00 UTC
    const friDec11_2130 = Date.UTC(2026, 11, 11, 21, 30, 0); // Friday 21:30 UTC -> OPEN
    const friDec11_2205 = Date.UTC(2026, 11, 11, 22, 5, 0);  // Friday 22:05 UTC -> CLOSED
    const satDec12_1200 = Date.UTC(2026, 11, 12, 12, 0, 0);  // Saturday -> CLOSED
    const sunDec13_1225 = Date.UTC(2026, 11, 13, 12, 25, 0); // Sunday 17:55 IST -> CLOSED
    const sunDec13_2205 = Date.UTC(2026, 11, 13, 22, 5, 0);  // Sunday 22:05 UTC -> OPEN

    expect(getForexNyRolloverUtcHour(friDec11_2130)).toBe(22);
    expect(isForexMarketClosedAtMs(friDec11_2130, 'GBPUSD')).toBe(false);
    expect(isForexMarketClosedAtMs(friDec11_2205, 'GBPUSD')).toBe(true);
    expect(isForexMarketClosedAtMs(satDec12_1200, 'GBPUSD')).toBe(true);
    expect(isForexMarketClosedAtMs(sunDec13_1225, 'GBPUSD')).toBe(true);
    expect(isForexMarketClosedAtMs(sunDec13_2205, 'GBPUSD')).toBe(false);

    // 24/7 Crypto CFD never closes on weekends
    expect(isForexMarketClosedAtMs(satDec12_1200, 'BTCUSD')).toBe(false);
    expect(isForexMarketClosedAtMs(sunDec13_1225, 'ETHUSD')).toBe(false);

    // Summer EDT (July 2026): Rollover = 21:00 UTC
    const friJul10_2110 = Date.UTC(2026, 6, 10, 21, 10, 0);
    const sunJul12_2110 = Date.UTC(2026, 6, 12, 21, 10, 0);
    expect(getForexNyRolloverUtcHour(friJul10_2110)).toBe(21);
    expect(isForexMarketClosedAtMs(friJul10_2110, 'EURUSD')).toBe(true);
    expect(isForexMarketClosedAtMs(sunJul12_2110, 'EURUSD')).toBe(false);

    // Weekend snap-back resolves exact Friday 22:00 UTC close
    expect(getLastForexMarketActiveMs(sunDec13_1225, 'GBPUSD')).toBe(Date.UTC(2026, 11, 11, 22, 0, 0));
  });

  it('eliminates fake Saturday/Sunday flat candles on 1h/4h/15m and merges tiny Sunday 1D candle into Monday', () => {
    // 1. Sub-daily 1h series polluted with 3 flat Saturday/Sunday weekend candles (exact Screenshot 2 bug)
    const hourly: StoredCandle[] = [
      mkCandle(Date.UTC(2026, 11, 11, 20, 0), [1.2912, 1.2918, 1.2910, 1.2915], '1h', 500), // Fri 20:00 OPEN
      mkCandle(Date.UTC(2026, 11, 11, 21, 0), [1.2915, 1.2921, 1.2912, 1.29154], '1h', 400), // Fri 21:00 OPEN
      mkCandle(Date.UTC(2026, 11, 12, 0, 0), [1.29154, 1.29154, 1.29154, 1.29154], '1h', 0), // Sat 00:00 FAKE
      mkCandle(Date.UTC(2026, 11, 12, 1, 0), [1.29154, 1.29154, 1.29154, 1.29154], '1h', 0), // Sat 01:00 FAKE
      mkCandle(Date.UTC(2026, 11, 13, 12, 0), [1.29154, 1.29154, 1.29154, 1.29154], '1h', 0), // Sun 12:00 FAKE
    ];
    const clean1h = sanitizeForexSeriesCandles(hourly, '1h', 3_600_000, 'GBPUSD');
    expect(clean1h.candles).toHaveLength(2);
    expect(clean1h.removedOrMergedCount).toBe(3);

    // 2. Daily 1D series with a tiny 2-hour Sunday candle + Saturday artifact -> clean 5 Mon-Fri candles!
    const daily: StoredCandle[] = [
      mkCandle(Date.UTC(2026, 11, 4, 0, 0), [1.3000, 1.3050, 1.2980, 1.3010], '1D', 1000), // Fri Dec 4
      mkCandle(Date.UTC(2026, 11, 5, 0, 0), [1.3010, 1.3010, 1.3010, 1.3010], '1D', 0),    // Sat Dec 5 (drop)
      mkCandle(Date.UTC(2026, 11, 6, 0, 0), [1.3015, 1.3030, 1.3005, 1.3020], '1D', 45),   // Sun Dec 6 (2h stub -> roll into Mon!)
      mkCandle(Date.UTC(2026, 11, 7, 0, 0), [1.3020, 1.3080, 1.2990, 1.3060], '1D', 1200), // Mon Dec 7
      mkCandle(Date.UTC(2026, 11, 13, 0, 0), [1.29154, 1.29154, 1.29154, 1.29154], '1D', 0), // Sun Dec 13 flat stub (drop)
    ];
    const clean1d = normalizeForexDailyCandlesNoSunday(daily, 'GBPUSD');
    expect(clean1d).toHaveLength(2); // Only Fri Dec 4 & Mon Dec 7 — ZERO Saturday/Sunday candles!
    expect(new Date(clean1d[0].openTimeMs).getUTCDay()).toBe(5); // Friday
    expect(new Date(clean1d[1].openTimeMs).getUTCDay()).toBe(1); // Monday
    expect(clean1d[1].open).toBe(1.3015); // Preserved Sunday evening open!
    expect(clean1d[1].high).toBe(1.3080);
    expect(clean1d[1].low).toBe(1.2990);
    expect(clean1d[1].close).toBe(1.3060);
    expect(clean1d[1].volume).toBe(1245); // Rolled Sunday volume into Monday
  });

  it('blocks Swissquote live weekend candle synthesis AND blocks orphan candles across multi-day weekday gaps', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [{ ts: Date.now(), spreadProfilePrices: [{ bid: 1.29154, ask: 1.29174 }] }],
    });
    const adapter = new ExnessRestAdapter({ fetchFn: fetchMock as never });

    // A. Sunday afternoon (market closed) -> tickCandleWithSwissquote MUST return null (never push fake weekend bar!)
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 11, 13, 12, 25, 0)); // Sunday 17:55 IST
    const seedFri = [mkCandle(Date.UTC(2026, 11, 11, 21, 45), [1.2915, 1.2916, 1.2914, 1.29154], '15m', 20)];
    const weekendRes = await adapter.tickCandleWithSwissquote('EXNESS:FOREX:GBPUSD', '15m', seedFri);
    expect(weekendRes).toBeNull();

    // B. Weekday (Friday 16:00 UTC) with stale Wednesday seed -> MUST return null instead of creating a 2-day cliff!
    vi.setSystemTime(Date.UTC(2026, 11, 11, 16, 0, 0));
    const staleWed = [mkCandle(Date.UTC(2026, 11, 9, 14, 0), [1.2960, 1.2965, 1.2955, 1.2960], '15m', 20)];
    const gapRes = await adapter.tickCandleWithSwissquote('EXNESS:FOREX:GBPUSD', '15m', staleWed);
    expect(gapRes).toBeNull();

    // C. Contiguous weekday live tick -> updates live forming candle smoothly
    const contiguousSeed = [mkCandle(Date.UTC(2026, 11, 11, 15, 45), [1.2914, 1.2916, 1.2913, 1.2915], '15m', 20)];
    const liveRes = await adapter.tickCandleWithSwissquote('EXNESS:FOREX:GBPUSD', '15m', contiguousSeed);
    expect(liveRes).not.toBeNull();
    expect(liveRes![liveRes!.length - 1].close).toBeCloseTo(1.29164, 5);
  });

  it('detects weekday gaps in 15m and reconciles 15m from 1m & 4h from 1h so all timeframes match to the pip', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 11, 13, 12, 25, 0)); // Sunday Dec 13 (weekend)

    // Build 24 hours of canonical 1m bars on Fri Dec 11 (00:00 -> 21:59 UTC)
    const friStart = Date.UTC(2026, 11, 11, 0, 0, 0);
    const canonical1m: StoredCandle[] = [];
    for (let m = 0; m < 22 * 60; m += 1) {
      const px = 1.3000 - m * 0.000005 + Math.sin(m / 15) * 0.0005;
      canonical1m.push(
        mkCandle(
          friStart + m * 60_000,
          [Number(px.toFixed(5)), Number((px + 0.0003).toFixed(5)), Number((px - 0.0003).toFixed(5)), Number(px.toFixed(5))],
          '1m',
          5,
        ),
      );
    }
    const canonical1h = resampleStoredCandles(canonical1m, '1h', 3_600_000, friStart + 22 * 3_600_000);
    const expected15m = resampleStoredCandles(canonical1m, '15m', 900_000, friStart + 22 * 3_600_000);
    // Dec 11 is winter EST (NY 17:00 = 22:00 UTC), so complete NY-rollover 4h buckets span
    // 02:00, 06:00, 10:00, 14:00, and 18:00 UTC (the partial 00:00-01:59 Thu 22:00 stub is excluded).
    const nyEstShiftMs = 2 * 3_600_000;
    const completeCanonical1h = canonical1h.slice(2); // 02:00 -> 21:00 UTC (5 x 4h complete NY buckets)
    const expected4h = resampleStoredCandles(
      completeCanonical1h.map((c) => ({ ...c, openTimeMs: c.openTimeMs + nyEstShiftMs })),
      '4h',
      14_400_000,
      friStart + 22 * 3_600_000 + nyEstShiftMs,
    ).map((c) => ({ ...c, openTimeMs: c.openTimeMs - nyEstShiftMs }));

    // Simulate Screenshot 3: stored 15m stopped early (only first 2 hours of Fri) + fake Sunday weekend stub!
    const broken15m = [
      ...expected15m.slice(0, 8),
      mkCandle(Date.UTC(2026, 11, 13, 12, 0), [1.29154, 1.29154, 1.29154, 1.29154], '15m', 0),
    ];
    // Simulate stale/divergent 4h (only first 2 NY-aligned bars + fake Saturday bar)
    const broken4h = [
      ...expected4h.slice(0, 2),
      mkCandle(Date.UTC(2026, 11, 12, 4, 0), [1.29154, 1.29154, 1.29154, 1.29154], '4h', 0),
    ];

    // Verify weekday gap detector flags missing 12h weekday stretch cleanly
    const gappedWeekday = [...expected15m.slice(0, 4), ...expected15m.slice(60, 65)];
    expect(detectForexWeekdayGap(gappedWeekday, 900_000, 'GBPUSD').hasGap).toBe(true);

    const storeData: Record<string, StoredCandle[]> = {
      '1m': canonical1m,
      '1h': canonical1h,
      '15m': broken15m,
      '4h': broken4h,
    };

    const fakeStorage = {
      isStarted: () => true,
      hotCache: {
        getRecentCandles: () => null,
        upsertQuote: () => {},
      },
      getCandles: async (f: { timeframe: string; startTimeMs?: number; limit?: number }) => {
        let rows = storeData[f.timeframe] ?? [];
        if (f.startTimeMs) rows = rows.filter((c) => c.openTimeMs >= f.startTimeMs!);
        if (f.limit) rows = rows.slice(-f.limit);
        return { candles: rows, source: 'duckdb' as const };
      },
      ingestCandles: (bars: StoredCandle[]) => {
        if (bars.length === 0) return;
        const tf = bars[0].timeframe;
        const map = new Map<number, StoredCandle>((storeData[tf] ?? []).map((b) => [b.openTimeMs, b]));
        for (const b of bars) map.set(b.openTimeMs, b);
        storeData[tf] = Array.from(map.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
      },
    } as unknown as StorageEngine;

    // Rate-limited adapter (simulates active 429 cooldown like the user's screenshot!)
    const rateLimitedAdapter = new ExnessRestAdapter({
      fetchFn: (async () => ({
        ok: false,
        status: 429,
        text: async () => 'Too Many Requests',
        headers: { get: () => '60' },
      })) as never,
    });
    const manager = new MarketFeedManager({
      storage: fakeStorage,
      adapters: [rateLimitedAdapter],
    });

    // 1. 15m heals all missing bars from canonical 1m AND drops fake Sunday bar!
    const res15m = await manager.getCandles({
      instrumentId: 'EXNESS:FOREX:GBPUSD',
      symbol: 'GBPUSD',
      timeframe: '15m',
      limit: 500,
    });
    expect(res15m.candles).toHaveLength(expected15m.length);
    expect(res15m.candles[res15m.candles.length - 1].close).toBe(expected15m[expected15m.length - 1].close);

    // 2. 4h reconciles complete NY-rollover 4h buckets from canonical 1h AND drops fake Saturday bar, matching 15m & 1h closing price to the pip!
    const res4h = await manager.getCandles({
      instrumentId: 'EXNESS:FOREX:GBPUSD',
      symbol: 'GBPUSD',
      timeframe: '4h',
      limit: 500,
    });
    expect(res4h.candles).toHaveLength(expected4h.length);
    expect(res4h.candles.slice(2).map((c) => c.openTimeMs)).toEqual(expected4h.slice(2).map((c) => c.openTimeMs));
    expect(res4h.candles[res4h.candles.length - 1].close).toBe(expected15m[expected15m.length - 1].close);
  });

  it('aligns live Dec 18 14:08:40 UTC EURUSD 4h bar to 14:00 UTC (matching 1h open) and countdown 03:51:20 to 18:00 UTC', async () => {
    vi.useFakeTimers();
    const nowMs = Date.UTC(2026, 11, 18, 14, 8, 40); // Dec 18, 2026 14:08:40 UTC (EST: NY rollover 22:00 UTC)
    vi.setSystemTime(nowMs);

    const open14 = Date.UTC(2026, 11, 18, 14, 0, 0);
    const close18 = Date.UTC(2026, 11, 18, 18, 0, 0);

    // 1. Both backend & frontend NY rollover helpers map 14:08:40Z -> [14:00Z, 18:00Z)
    expect(alignBackendForexMultiHourOpenMs(nowMs, 14_400_000)).toBe(open14);
    expect(getBackendForexMultiHourCloseMs(nowMs, 14_400_000)).toBe(close18);
    expect(alignForexMultiHourBucketOpenMs(nowMs, 14_400_000)).toBe(open14);
    expect(getForexMultiHourBucketCloseMs(nowMs, 14_400_000)).toBe(close18);
    expect(isAlignedForexMultiHourOpenMs(open14, 14_400_000)).toBe(true);
    expect(isAlignedForexMultiHourOpenMs(Date.UTC(2026, 11, 18, 12, 0, 0), 14_400_000)).toBe(false);

    // 2. Price-scale countdown at 14:08:40Z shows 03:51:20 (to 18:00 UTC) even if latest bar had stale 12:00 UTC openTimeMs,
    // while 24/7 crypto BTCUSDT retains 01:51:20 (to 16:00 UTC).
    expect(
      formatCandleCloseCountdown('4h', Date.UTC(2026, 11, 18, 12, 0, 0), nowMs, {
        symbol: 'EURUSD',
        provider: 'EXNESS_API',
        instrumentId: 'EXNESS:FOREX:EURUSD',
        assetCategory: 'FOREX',
      }),
    ).toBe('03:51:20');
    expect(
      formatCandleCloseCountdown('4h', Date.UTC(2026, 11, 18, 12, 0, 0), nowMs, {
        symbol: 'BTCUSDT',
        provider: 'BINANCE',
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        assetCategory: 'CRYPTO',
      }),
    ).toBe('01:51:20');

    // 3. ExnessRestAdapter fetches 1HOUR for Forex 4h, builds 10:00 + 14:00 bars (matching 1h 14:00 open 1.06905),
    // and overlays live Swissquote tick onto the 14:00 UTC bucket (never creating a 12:00 UTC bar).
    const requestedIntervals: string[] = [];
    const dukaHourlyRows = [
      [Date.UTC(2026, 11, 18, 10, 0, 0), 1.07124, 1.0716, 1.0708, 1.071, 100],
      [Date.UTC(2026, 11, 18, 11, 0, 0), 1.071, 1.0712, 1.0701, 1.0704, 100],
      [Date.UTC(2026, 11, 18, 12, 0, 0), 1.0704, 1.0706, 1.0692, 1.0695, 100],
      [Date.UTC(2026, 11, 18, 13, 0, 0), 1.0695, 1.0698, 1.0689, 1.06905, 100],
      [Date.UTC(2026, 11, 18, 14, 0, 0), 1.06905, 1.06918, 1.06895, 1.06908, 40],
    ];
    const mockFetch = async (url: string) => {
      if (url.includes('freeserv.dukascopy.com')) {
        const parsedUrl = new URL(url);
        requestedIntervals.push(parsedUrl.searchParams.get('interval') ?? '');
        return new Response(`cb(${JSON.stringify(dukaHourlyRows)});`, { status: 200 });
      }
      if (url.includes('swissquote.com')) {
        return new Response(
          JSON.stringify([
            {
              topo: { platform: 'MT5', server: 'Live1' },
              spreadProfilePrices: [{ spreadProfile: 'standard', bid: 1.0691, ask: 1.06912 }],
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('[]', { status: 404 });
    };

    const adapter = new ExnessRestAdapter({ fetchFn: mockFetch as never, minPollIntervalMs: 0 });
    const live4h = await adapter.fetchCandles({
      instrumentId: 'EXNESS:FOREX:EURUSD',
      symbol: 'EURUSD',
      timeframe: '4h',
      limit: 10,
    });
    expect(requestedIntervals.every((i) => i === '1HOUR')).toBe(true);
    expect(live4h.map((c) => c.openTimeMs)).toEqual([Date.UTC(2026, 11, 18, 10, 0, 0), open14]);
    expect(live4h[1].open).toBe(1.06905);
    expect(live4h[1].close).toBeGreaterThanOrEqual(1.0691);
    expect(live4h[1].close).toBeGreaterThan(live4h[1].open); // GREEN matching 1h 14:00 bar
  });

  it('purges pre-fix UTC-aligned 4h DuckDB rows instead of mixing 04:00 UTC with 10:00 UTC NY bars', async () => {
    vi.useFakeTimers();
    const nowMs = Date.UTC(2026, 11, 18, 14, 8, 40);
    vi.setSystemTime(nowMs);

    const dec18Hourly: StoredCandle[] = [];
    for (let hr = 2; hr <= 14; hr += 1) {
      const openPx = hr === 14 ? 1.06905 : Number((1.072 - hr * 0.0002).toFixed(5));
      const closePx = hr === 14 ? 1.0691 : Number((openPx - 0.0001).toFixed(5));
      dec18Hourly.push(
        mkCandle(
          Date.UTC(2026, 11, 18, hr, 0, 0),
          [openPx, Math.max(openPx, closePx) + 0.0002, Math.min(openPx, closePx) - 0.0002, closePx],
          '1h',
          100,
          'EURUSD',
        ),
      );
    }

    // Legacy corrupted DuckDB cache: stale UTC-midnight bars (04:00, 08:00, 12:00 UTC) mixed with 1 old NY bar (02:00 UTC)
    const staleMixed4h: StoredCandle[] = [
      mkCandle(Date.UTC(2026, 11, 18, 2, 0, 0), [1.0716, 1.0719, 1.0708, 1.0711], '4h', 400, 'EURUSD'),
      mkCandle(Date.UTC(2026, 11, 18, 4, 0, 0), [1.0712, 1.0715, 1.0702, 1.0705], '4h', 400, 'EURUSD'),
      mkCandle(Date.UTC(2026, 11, 18, 8, 0, 0), [1.0704, 1.0707, 1.0695, 1.0699], '4h', 400, 'EURUSD'),
      mkCandle(Date.UTC(2026, 11, 18, 12, 0, 0), [1.07124, 1.0714, 1.0689, 1.06911], '4h', 240, 'EURUSD'),
    ];

    const purgedTimestamps: number[] = [];
    const storeData: Record<string, StoredCandle[]> = {
      '1h': dec18Hourly,
      '4h': staleMixed4h,
    };

    const fakeStorage = {
      isStarted: () => true,
      hotCache: {
        getRecentCandles: () => null,
        getQuote: () => null,
        setQuote: () => {},
        upsertQuote: () => {},
        clearSeries: () => true,
      },
      purgeMisalignedSeriesCandles: async (_inst: string, tf: string, openTimesMs: readonly number[]) => {
        const dropSet = new Set(openTimesMs);
        for (const t of openTimesMs) purgedTimestamps.push(t);
        storeData[tf] = (storeData[tf] ?? []).filter((c) => !dropSet.has(c.openTimeMs));
        return openTimesMs.length;
      },
      getCandles: async (f: { timeframe: string; startTimeMs?: number; limit?: number }) => {
        let rows = storeData[f.timeframe] ?? [];
        if (f.startTimeMs) rows = rows.filter((c) => c.openTimeMs >= f.startTimeMs!);
        if (f.limit) rows = rows.slice(-f.limit);
        return { candles: rows, source: 'duckdb' as const };
      },
      ingestCandles: (bars: StoredCandle[]) => {
        if (bars.length === 0) return;
        const tf = bars[0].timeframe;
        const map = new Map<number, StoredCandle>((storeData[tf] ?? []).map((b) => [b.openTimeMs, b]));
        for (const b of bars) map.set(b.openTimeMs, b);
        storeData[tf] = Array.from(map.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
      },
    } as unknown as StorageEngine;

    const rateLimitedAdapter = new ExnessRestAdapter({
      fetchFn: (async () => ({
        ok: false,
        status: 429,
        text: async () => 'Too Many Requests',
        headers: { get: () => '60' },
      })) as never,
    });
    const manager = new MarketFeedManager({
      storage: fakeStorage,
      adapters: [rateLimitedAdapter],
    });

    const res4h = await manager.getCandles({
      instrumentId: 'EXNESS:FOREX:EURUSD',
      symbol: 'EURUSD',
      timeframe: '4h',
      limit: 200,
    });

    expect(purgedTimestamps).toEqual([
      Date.UTC(2026, 11, 18, 4, 0, 0),
      Date.UTC(2026, 11, 18, 8, 0, 0),
      Date.UTC(2026, 11, 18, 12, 0, 0),
    ]);
    expect(res4h.candles.map((c) => c.openTimeMs)).toEqual([
      Date.UTC(2026, 11, 18, 2, 0, 0),
      Date.UTC(2026, 11, 18, 6, 0, 0),
      Date.UTC(2026, 11, 18, 10, 0, 0),
      Date.UTC(2026, 11, 18, 14, 0, 0),
    ]);
    // 14:00 4h candle open strictly equals 14:00 1h candle open (1.06905) and is GREEN!
    const live4hBar = res4h.candles[res4h.candles.length - 1];
    expect(live4hBar.open).toBe(1.06905);
    expect(live4hBar.close).toBe(1.0691);
    expect(live4hBar.isComplete).toBe(false);
  });

  it('stitches USOIL 1MIN onto 15m/1h/4h on Dukascopy so 4h opens at 14:00Z, matches 1h OHLCV, preserves H(4h)>=H(1h)>=H(15m), and avoids 0-spread BBO', async () => {
    vi.useFakeTimers();
    const nowMs = Date.UTC(2026, 11, 18, 14, 33, 23); // Dec 18, 2026 14:33:23 UTC (EST)
    vi.setSystemTime(nowMs);

    expect(
      formatCandleCloseCountdown('4h', Date.UTC(2026, 11, 18, 14, 0, 0), nowMs, {
        symbol: 'USOIL',
        provider: 'EXNESS_API',
        instrumentId: 'EXNESS:FOREX:USOIL',
        assetCategory: 'METALS',
      }),
    ).toBe('03:26:37');

    // Exact Dukascopy behavior: 1HOUR stops at 13:00Z, 15MIN stops at 14:15Z, while 1MIN streams through 14:33Z!
    const duka1h = [
      [Date.UTC(2026, 11, 18, 10, 0, 0), 80.31, 80.455, 79.994, 80.0, 0.605359],
      [Date.UTC(2026, 11, 18, 11, 0, 0), 80.01, 80.215, 79.835, 80.156, 0.440415],
      [Date.UTC(2026, 11, 18, 12, 0, 0), 80.165, 80.365, 80.025, 80.324, 0.429345],
      [Date.UTC(2026, 11, 18, 13, 0, 0), 80.32, 80.865, 80.255, 80.675, 0.829979],
    ];
    const duka15m = [
      [Date.UTC(2026, 11, 18, 13, 45, 0), 80.61, 80.865, 80.585, 80.675, 0.227385],
      [Date.UTC(2026, 11, 18, 14, 0, 0), 80.68, 81.105, 80.68, 80.995, 0.374398],
      [Date.UTC(2026, 11, 18, 14, 15, 0), 80.995, 81.084, 80.764, 80.785, 0.279585],
    ];
    const duka1m: Array<[number, number, number, number, number, number]> = [];
    for (let m = 0; m <= 33; m += 1) {
      const ts = Date.UTC(2026, 11, 18, 14, m, 0);
      const o = m === 0 ? 80.68 : m < 15 ? 80.85 : m < 30 ? 80.995 : 80.785;
      const h = m === 10 ? 81.105 : m === 20 ? 81.084 : Math.max(o, 80.85);
      const l = m < 15 ? 80.68 : m === 25 ? 80.764 : 80.72;
      const c = m === 14 ? 80.995 : m === 29 ? 80.785 : m === 33 ? 80.76 : 80.81;
      duka1m.push([ts, o, h, l, c, 0.02]);
    }

    const requestedInstruments: string[] = [];
    const requestedOfferSides: string[] = [];
    const mockFetch = async (url: string) => {
      if (url.includes('freeserv.dukascopy.com')) {
        const u = new URL(url);
        requestedInstruments.push(u.searchParams.get('instrument') ?? '');
        requestedOfferSides.push(u.searchParams.get('offer_side') ?? '');
        const iv = u.searchParams.get('interval');
        if (iv === '1HOUR') return new Response(`cb(${JSON.stringify(duka1h)});`, { status: 200 });
        if (iv === '15MIN') return new Response(`cb(${JSON.stringify(duka15m)});`, { status: 200 });
        if (iv === '1MIN') return new Response(`cb(${JSON.stringify(duka1m)});`, { status: 200 });
      }
      return new Response('[]', { status: 404 });
    };

    const adapter = new ExnessRestAdapter({ fetchFn: mockFetch as never, minPollIntervalMs: 0 });
    const [bars15m, bars1h, bars4h] = await Promise.all([
      adapter.fetchCandles({ instrumentId: 'EXNESS:FOREX:USOIL', symbol: 'USOIL', timeframe: '15m', limit: 10 }),
      adapter.fetchCandles({ instrumentId: 'EXNESS:FOREX:USOIL', symbol: 'USOIL', timeframe: '1h', limit: 10 }),
      adapter.fetchCandles({ instrumentId: 'EXNESS:FOREX:USOIL', symbol: 'USOIL', timeframe: '4h', limit: 10 }),
    ]);

    expect(requestedInstruments.every((i) => i === 'LIGHT.CMD/USD')).toBe(true);
    expect(requestedOfferSides.every((s) => s === 'B')).toBe(true);

    const t14 = Date.UTC(2026, 11, 18, 14, 0, 0);
    const bar1hLive = bars1h[bars1h.length - 1];
    const bar4hLive = bars4h[bars4h.length - 1];
    const bar15mLive = bars15m[bars15m.length - 1];
    const bars15mIn14 = bars15m.filter((b) => b.openTimeMs >= t14);

    // 4h & 1h BOTH opened fresh 14:00Z bar matching 1m (never stopping on 10:00Z/13:00Z or 79.83 low!)
    expect(bar4hLive.openTimeMs).toBe(t14);
    expect(bar1hLive.openTimeMs).toBe(t14);
    expect(bar15mLive.openTimeMs).toBe(Date.UTC(2026, 11, 18, 14, 30, 0));
    expect(bar4hLive.open).toBe(bar1hLive.open);
    expect(bar4hLive.high).toBe(bar1hLive.high);
    expect(bar4hLive.low).toBe(bar1hLive.low);
    expect(bar4hLive.close).toBe(bar1hLive.close);
    expect(bar4hLive.volume).toBeCloseTo(bar1hLive.volume, 6);
    expect(bar4hLive.low).toBeGreaterThan(79.83);

    // Cross-timeframe envelope invariants across 14:00..14:33Z
    const max15mHigh = Math.max(...bars15mIn14.map((b) => b.high));
    const min15mLow = Math.min(...bars15mIn14.map((b) => b.low));
    expect(bar4hLive.high).toBeGreaterThanOrEqual(bar1hLive.high);
    expect(bar1hLive.high).toBeGreaterThanOrEqual(max15mHigh);
    expect(bar4hLive.low).toBeLessThanOrEqual(bar1hLive.low);
    expect(bar1hLive.low).toBeLessThanOrEqual(min15mLow);

    // fetchOrderBook must NOT fabricate a fake 0-spread BBO quote when USOIL lacks real L1 bid/ask
    const book = await adapter.fetchOrderBook({ instrumentId: 'EXNESS:FOREX:USOIL', symbol: 'USOIL' });
    expect(book.bestBid).toBeNull();
    expect(book.bestAsk).toBeNull();
    expect(book.spread).toBeNull();
    expect(book.midpoint).toBe(bar4hLive.close);
  });

  it('reconciles USOIL local 1m/15m bounds into 1h and 4h during 429 cooldown while purging off-grid 12:00Z bars', async () => {
    vi.useFakeTimers();
    const nowMs = Date.UTC(2026, 11, 18, 14, 33, 23);
    vi.setSystemTime(nowMs);

    const t14 = Date.UTC(2026, 11, 18, 14, 0, 0);
    const closed1h = [
      mkCandle(Date.UTC(2026, 11, 18, 10, 0, 0), [80.31, 80.46, 79.99, 80.0], '1h', 0.61, 'USOIL'),
      mkCandle(Date.UTC(2026, 11, 18, 11, 0, 0), [80.01, 80.22, 79.83, 80.16], '1h', 0.44, 'USOIL'),
      mkCandle(Date.UTC(2026, 11, 18, 12, 0, 0), [80.17, 80.37, 80.03, 80.32], '1h', 0.43, 'USOIL'),
      mkCandle(Date.UTC(2026, 11, 18, 13, 0, 0), [80.32, 80.86, 80.26, 80.68], '1h', 0.83, 'USOIL'),
    ];
    const cached15m = [
      mkCandle(t14, [80.68, 81.11, 80.68, 81.0], '15m', 0.37, 'USOIL'),
      mkCandle(Date.UTC(2026, 11, 18, 14, 15, 0), [81.0, 81.08, 80.76, 80.79], '15m', 0.28, 'USOIL'),
    ];
    const stale4h = [
      mkCandle(Date.UTC(2026, 11, 18, 10, 0, 0), [80.31, 80.86, 79.83, 80.68], '4h', 2.31, 'USOIL'),
      mkCandle(Date.UTC(2026, 11, 18, 12, 0, 0), [80.17, 80.86, 80.03, 80.68], '4h', 1.26, 'USOIL'), // off-grid UTC bar
    ];

    const storeData: Record<string, StoredCandle[]> = {
      '1h': closed1h,
      '15m': cached15m,
      '4h': stale4h,
    };
    const purged: number[] = [];
    const fakeStorage = {
      isStarted: () => true,
      hotCache: {
        getRecentCandles: () => null,
        getQuote: () => null,
        setQuote: () => {},
        upsertQuote: () => {},
        clearSeries: () => true,
      },
      purgeMisalignedSeriesCandles: async (_inst: string, tf: string, times: readonly number[]) => {
        const drop = new Set(times);
        purged.push(...times);
        storeData[tf] = (storeData[tf] ?? []).filter((c) => !drop.has(c.openTimeMs));
        return times.length;
      },
      getCandles: async (f: { timeframe: string; startTimeMs?: number; limit?: number }) => {
        let rows = storeData[f.timeframe] ?? [];
        if (f.startTimeMs) rows = rows.filter((c) => c.openTimeMs >= f.startTimeMs!);
        if (f.limit) rows = rows.slice(-f.limit);
        return { candles: rows, source: 'duckdb' as const };
      },
      ingestCandles: (bars: StoredCandle[]) => {
        if (bars.length === 0) return;
        const tf = bars[0].timeframe;
        const map = new Map<number, StoredCandle>((storeData[tf] ?? []).map((b) => [b.openTimeMs, b]));
        for (const b of bars) map.set(b.openTimeMs, b);
        storeData[tf] = Array.from(map.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
      },
    } as unknown as StorageEngine;

    const rateLimited = new ExnessRestAdapter({
      fetchFn: (async () => ({
        ok: false,
        status: 429,
        text: async () => 'Too Many Requests',
        headers: { get: () => '60' },
      })) as never,
    });
    const manager = new MarketFeedManager({
      storage: fakeStorage,
      adapters: [rateLimited],
    });

    const [res1h, res4h] = await Promise.all([
      manager.getCandles({ instrumentId: 'EXNESS:FOREX:USOIL', symbol: 'USOIL', timeframe: '1h', limit: 20 }),
      manager.getCandles({ instrumentId: 'EXNESS:FOREX:USOIL', symbol: 'USOIL', timeframe: '4h', limit: 20 }),
    ]);

    expect(purged).toContain(Date.UTC(2026, 11, 18, 12, 0, 0));
    const bar1hTail = res1h.candles[res1h.candles.length - 1];
    const bar4hTail = res4h.candles[res4h.candles.length - 1];
    expect(bar1hTail.openTimeMs).toBe(t14);
    expect(bar4hTail.openTimeMs).toBe(t14);
    expect(bar1hTail.high).toBeGreaterThanOrEqual(81.11);
    expect(bar4hTail.high).toBeGreaterThanOrEqual(bar1hTail.high);
    expect(bar4hTail.low).toBeLessThanOrEqual(bar1hTail.low);
    expect(bar4hTail.open).toBe(bar1hTail.open);
    expect(bar4hTail.close).toBe(bar1hTail.close);
    expect(bar4hTail.low).toBeGreaterThan(79.83);
    expect(bar4hTail.volume).toBeCloseTo(0.65, 5);
  });

  it('classifies commodity/index CFDs (USOIL, UKOIL, XNGUSD, US30, US500, NAS100) as NY-rollover series in both backend and frontend', () => {
    for (const sym of ['USOIL', 'DUKASCOPY:USOIL', 'EXNESS:USOIL', 'UKOIL', 'XNGUSD', 'US30', 'US500', 'NAS100']) {
      expect(isForexNySeries(sym)).toBe(true);
      expect(isForexNyInstrument(sym)).toBe(true);
    }
    expect(isForexNySeries('BTCUSD')).toBe(false);
    expect(isForexNyInstrument('BTCUSD')).toBe(false);
  });

  it('falls back to 15MIN when Dukascopy 1MIN returns empty on USOIL 1h/4h and backfills cached 4h stopping at 10:00Z (<1.5*tfMs)', async () => {
    vi.useFakeTimers();
    const nowMs = Date.UTC(2026, 11, 18, 14, 33, 23); // 4h33m after 10:00Z, 33m after 14:00Z (< 1.5 * 4h)
    vi.setSystemTime(nowMs);

    const t10 = Date.UTC(2026, 11, 18, 10, 0, 0);
    const t14 = Date.UTC(2026, 11, 18, 14, 0, 0);
    const duka1h = [
      [t10, 80.31, 80.455, 79.994, 80.0, 0.61],
      [Date.UTC(2026, 11, 18, 11, 0, 0), 80.01, 80.215, 79.835, 80.156, 0.44],
      [Date.UTC(2026, 11, 18, 12, 0, 0), 80.165, 80.365, 80.025, 80.324, 0.43],
      [Date.UTC(2026, 11, 18, 13, 0, 0), 80.32, 80.865, 80.255, 80.675, 0.83],
    ];
    const duka15m = [
      [t14, 80.68, 81.105, 80.68, 80.995, 0.37],
      [Date.UTC(2026, 11, 18, 14, 15, 0), 80.995, 81.084, 80.764, 80.785, 0.28],
    ];

    const seenIntervals: string[] = [];
    const mockFetch = async (url: string) => {
      if (url.includes('freeserv.dukascopy.com')) {
        const iv = new URL(url).searchParams.get('interval') ?? '';
        seenIntervals.push(iv);
        if (iv === '1HOUR') return new Response(`cb(${JSON.stringify(duka1h)});`, { status: 200 });
        if (iv === '1MIN') return new Response('cb([]);', { status: 200 }); // empty 1MIN forces 15MIN fallback
        if (iv === '15MIN') return new Response(`cb(${JSON.stringify(duka15m)});`, { status: 200 });
      }
      return new Response('[]', { status: 404 });
    };

    const adapter = new ExnessRestAdapter({ fetchFn: mockFetch as never, minPollIntervalMs: 0 });
    const direct4h = await adapter.fetchCandles({
      instrumentId: 'EXNESS:FOREX:USOIL',
      symbol: 'USOIL',
      timeframe: '4h',
      limit: 10,
    });
    expect(seenIntervals).toContain('1MIN');
    expect(seenIntervals).toContain('15MIN');
    const tailDirect4h = direct4h[direct4h.length - 1];
    expect(tailDirect4h.openTimeMs).toBe(t14);
    expect(tailDirect4h.open).toBe(80.68);
    expect(tailDirect4h.high).toBe(81.11);
    expect(tailDirect4h.low).toBe(80.68);
    expect(tailDirect4h.close).toBe(80.79);

    // Also verify MarketFeedManager triggers backfill when DuckDB only holds 10:00Z (< 1.5*4h = 6h threshold)
    const cached4h: StoredCandle[] = [];
    for (let i = 0; i < 25; i += 1) {
      const open = t10 - (24 - i) * 14_400_000;
      cached4h.push(mkCandle(open, [80.31, 80.86, 79.83, 80.68], '4h', 2.31, 'USOIL'));
    }
    const storeData: Record<string, StoredCandle[]> = { '4h': cached4h };
    const fakeStorage = {
      isStarted: () => true,
      hotCache: {
        getRecentCandles: () => null,
        getQuote: () => null,
        setQuote: () => {},
        upsertQuote: () => {},
        clearSeries: () => true,
      },
      purgeMisalignedSeriesCandles: async () => 0,
      getCandles: async (f: { timeframe: string; limit?: number }) => {
        const rows = storeData[f.timeframe] ?? [];
        return { candles: f.limit ? rows.slice(-f.limit) : rows, source: 'duckdb' as const };
      },
      ingestCandles: (bars: StoredCandle[]) => {
        if (bars.length === 0) return;
        const tf = bars[0].timeframe;
        const map = new Map<number, StoredCandle>((storeData[tf] ?? []).map((b) => [b.openTimeMs, b]));
        for (const b of bars) map.set(b.openTimeMs, b);
        storeData[tf] = Array.from(map.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
      },
    } as unknown as StorageEngine;

    const manager = new MarketFeedManager({ storage: fakeStorage, adapters: [adapter] });
    const res4h = await manager.getCandles({
      instrumentId: 'EXNESS:FOREX:USOIL',
      symbol: 'USOIL',
      timeframe: '4h',
      limit: 20,
    });
    // SWR returns warm cached 10:00Z bars immediately without blocking on backfill,
    // while refreshing asynchronously in the background and updating to 14:00Z.
    expect(res4h.perf?.path).toBe('SWR_CACHE');
    expect(res4h.candles[res4h.candles.length - 1].openTimeMs).toBe(t10);
    await manager.waitForBackgroundRefreshes();
    const res4hAfterRefresh = await manager.getCandles({
      instrumentId: 'EXNESS:FOREX:USOIL',
      symbol: 'USOIL',
      timeframe: '4h',
      limit: 20,
    });
    expect(res4hAfterRefresh.candles[res4hAfterRefresh.candles.length - 1].openTimeMs).toBe(t14);
  });

  it('synthesizes active Dec 18 1D (and propagates to 1W/1M) from NY 22:00Z 1HOUR + 1MIN tail on Desktop & Worker', async () => {
    vi.useFakeTimers();
    const nowMs = Date.UTC(2026, 11, 18, 16, 48, 26); // 2026-12-18T16:48:26Z (EST)
    vi.setSystemTime(nowMs);

    const dec17DayMs = Date.UTC(2026, 11, 17, 0, 0, 0);
    const dec18DayMs = Date.UTC(2026, 11, 18, 0, 0, 0);
    const dec17Rollover22 = Date.UTC(2026, 11, 17, 22, 0, 0);
    const dec18Hour15 = Date.UTC(2026, 11, 18, 15, 0, 0);
    const dec18Hour16 = Date.UTC(2026, 11, 18, 16, 0, 0);

    const dailyRows = [
      [Date.UTC(2026, 11, 16, 0, 0, 0), 77.9, 79.1, 77.4, 78.8, 12000],
      [dec17DayMs, 78.8, 82.04, 78.65, 80.43, 15000],
    ];
    const weeklyRows = [
      [Date.UTC(2026, 11, 7, 0, 0, 0), 76.2, 82.04, 75.8, 80.43, 60000],
    ];
    const monthlyRows = [
      [Date.UTC(2026, 10, 1, 0, 0, 0), 72.1, 79.5, 71.0, 77.4, 240000],
    ];
    // Session 1HOUR bars starting at NY rollover 2026-12-17T22:00:00Z through 2026-12-18T15:00:00Z
    const hourRows: Array<[number, number, number, number, number, number]> = [
      [dec17Rollover22, 80.44, 80.62, 80.35, 80.58, 120],
      [Date.UTC(2026, 11, 18, 2, 0, 0), 80.58, 80.60, 80.25, 80.41, 110],
      [Date.UTC(2026, 11, 18, 10, 0, 0), 80.41, 81.50, 80.38, 80.85, 190],
      [dec18Hour15, 80.85, 80.95, 80.66, 80.78, 140],
    ];
    // Live active-hour 1MIN tail inside 16:00Z..16:48Z
    const minRows: Array<[number, number, number, number, number, number]> = [
      [dec18Hour16, 80.78, 80.92, 80.70, 80.86, 18],
      [Date.UTC(2026, 11, 18, 16, 48, 0), 80.86, 80.94, 80.82, 80.89, 22],
    ];

    const mockFetch = async (input: string) => {
      const url = new URL(input);
      if (url.hostname === 'freeserv.dukascopy.com') {
        const iv = url.searchParams.get('interval');
        const body =
          iv === '1DAY'
            ? dailyRows
            : iv === '1WEEK'
              ? weeklyRows
              : iv === '1MONTH'
                ? monthlyRows
                : iv === '1HOUR'
                  ? hourRows
                  : iv === '1MIN'
                    ? minRows
                    : iv === 'TICK'
                      ? [[nowMs, 80.88, 80.91, 1]]
                      : [];
        return new Response(JSON.stringify(body), { status: 200 });
      }
      return new Response('[]', { status: 404 });
    };

    const adapter = new ExnessRestAdapter({ fetchFn: mockFetch as never, minPollIntervalMs: 0 });
    const bars1d = await adapter.fetchCandles({
      instrumentId: 'EXNESS:FOREX:USOIL',
      symbol: 'USOIL',
      timeframe: '1D',
      limit: 10,
    });
    const last1d = bars1d[bars1d.length - 1];
    expect(last1d.openTimeMs).toBe(dec18DayMs);
    expect(last1d.isComplete).toBe(false);
    expect(last1d.open).toBe(80.44);
    expect(last1d.high).toBe(81.50);
    expect(last1d.low).toBe(80.25);
    expect(last1d.close).toBe(80.89);

    const bars1w = await adapter.fetchCandles({
      instrumentId: 'EXNESS:FOREX:USOIL',
      symbol: 'USOIL',
      timeframe: '1W',
      limit: 10,
    });
    const last1w = bars1w[bars1w.length - 1];
    expect(last1w.openTimeMs).toBe(Date.UTC(2026, 11, 14, 0, 0, 0));
    expect(last1w.isComplete).toBe(false);
    expect(last1w.high).toBe(82.04); // Dec 17 high (82.04) >= Dec 18 high (81.50)
    expect(last1w.low).toBe(77.4); // Dec 16 low (77.4) <= Dec 18 low (80.25)
    expect(last1w.close).toBe(80.89);

    const bars1m = await adapter.fetchCandles({
      instrumentId: 'EXNESS:FOREX:USOIL',
      symbol: 'USOIL',
      timeframe: '1M',
      limit: 10,
    });
    const last1m = bars1m[bars1m.length - 1];
    expect(last1m.openTimeMs).toBe(Date.UTC(2026, 11, 1, 0, 0, 0));
    expect(last1m.isComplete).toBe(false);
    expect(last1m.high).toBe(82.04);
    expect(last1m.close).toBe(80.89);

    // Worker marketProxy consistency check for 1D & 1W
    const worker1d = await fetchCloudCandles(
      { provider: 'EXNESS_API', symbol: 'USOIL', timeframe: '1D', limit: 10 },
      mockFetch as never,
    );
    const workerTail1d = worker1d[worker1d.length - 1];
    expect(workerTail1d.openTimeMs).toBe(dec18DayMs);
    expect(workerTail1d.isComplete).toBe(false);
    expect(workerTail1d.high).toBeGreaterThanOrEqual(81.50);
    expect(workerTail1d.low).toBeLessThanOrEqual(80.25);

    const worker1w = await fetchCloudCandles(
      { provider: 'EXNESS_API', symbol: 'USOIL', timeframe: '1W', limit: 10 },
      mockFetch as never,
    );
    const workerTail1w = worker1w[worker1w.length - 1];
    expect(workerTail1w.openTimeMs).toBe(Date.UTC(2026, 11, 14, 0, 0, 0));
    expect(workerTail1w.isComplete).toBe(false);
    expect(workerTail1w.high).toBeGreaterThanOrEqual(81.50);
  });

  it('triggers missing-active-bucket 1D backfill and reconciles 1D locally from 1h/4h during 429 cooldown', async () => {
    vi.useFakeTimers();
    const nowMs = Date.UTC(2026, 11, 18, 16, 48, 26);
    vi.setSystemTime(nowMs);

    const dec17DayMs = Date.UTC(2026, 11, 17, 0, 0, 0);
    const dec18DayMs = Date.UTC(2026, 11, 18, 0, 0, 0);

    // Case A: Upstream online -> MarketFeedManager detects missing active Dec 18 1D bar immediately
    let fetchedDailyCount = 0;
    const onlineAdapter = new ExnessRestAdapter({
      minPollIntervalMs: 0,
      fetchFn: (async (input: string) => {
        const iv = new URL(input).searchParams.get('interval');
        if (iv === '1DAY') {
          fetchedDailyCount += 1;
          return new Response(JSON.stringify([[dec17DayMs, 78.8, 82.04, 78.65, 80.43, 15000]]), { status: 200 });
        }
        if (iv === '1HOUR') {
          return new Response(
            JSON.stringify([[Date.UTC(2026, 11, 17, 22, 0, 0), 80.44, 81.50, 80.25, 80.85, 220]]),
            { status: 200 },
          );
        }
        if (iv === '1MIN') {
          return new Response(
            JSON.stringify([[Date.UTC(2026, 11, 18, 16, 48, 0), 80.85, 80.92, 80.80, 80.89, 14]]),
            { status: 200 },
          );
        }
        return new Response('[]', { status: 404 });
      }) as never,
    });

    const storeOnline: Record<string, StoredCandle[]> = {
      '1D': [mkCandle(dec17DayMs, [78.8, 82.04, 78.65, 80.43], '1D', 15000, 'USOIL')],
    };
    const mkFakeStorage = (data: Record<string, StoredCandle[]>) =>
      ({
        isStarted: () => true,
        hotCache: {
          getRecentCandles: () => null,
          getQuote: () => undefined,
          setQuote: () => {},
          clearSeries: () => true,
        },
        purgeMisalignedSeriesCandles: async () => 0,
        getCandles: async (f: { timeframe: string; limit?: number; startTimeMs?: number }) => {
          let rows = data[f.timeframe] ?? [];
          if (f.startTimeMs) rows = rows.filter((r) => r.openTimeMs >= f.startTimeMs!);
          return { candles: f.limit ? rows.slice(-f.limit) : rows, source: 'duckdb' as const };
        },
        ingestCandles: (bars: StoredCandle[]) => {
          if (bars.length === 0) return;
          const tf = bars[0].timeframe;
          const map = new Map<number, StoredCandle>((data[tf] ?? []).map((b) => [b.openTimeMs, b]));
          for (const b of bars) map.set(b.openTimeMs, b);
          data[tf] = Array.from(map.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
        },
      }) as unknown as StorageEngine;

    const mgrOnline = new MarketFeedManager({ storage: mkFakeStorage(storeOnline), adapters: [onlineAdapter] });
    const resOnline = await mgrOnline.getCandles({
      instrumentId: 'EXNESS:FOREX:USOIL',
      symbol: 'USOIL',
      timeframe: '1D',
      limit: 20,
    });
    expect(fetchedDailyCount).toBeGreaterThanOrEqual(1);
    const tailOnline = resOnline.candles[resOnline.candles.length - 1];
    expect(tailOnline.openTimeMs).toBe(dec18DayMs);
    expect(tailOnline.close).toBe(80.89);

    // Case B: Upstream HTTP 429 cooldown -> local 1h/4h reconciliation keeps H(1D)>=H(4h), L(1D)<=L(4h), C(1D)===C(4h)
    const rateLimitedAdapter = new ExnessRestAdapter({
      minPollIntervalMs: 0,
      fetchFn: (async () => new Response('rate limit', { status: 429 })) as never,
    });
    const storeCooldown: Record<string, StoredCandle[]> = {
      '1D': [mkCandle(dec17DayMs, [78.8, 82.04, 78.65, 80.43], '1D', 15000, 'USOIL')],
      '1h': [
        mkCandle(Date.UTC(2026, 11, 17, 22, 0, 0), [80.44, 80.70, 80.32, 80.66], '1h', 100, 'USOIL'),
        mkCandle(Date.UTC(2026, 11, 18, 15, 0, 0), [80.70, 81.10, 80.68, 80.85], '1h', 120, 'USOIL'),
      ],
      '4h': [
        {
          ...mkCandle(Date.UTC(2026, 11, 18, 14, 0, 0), [80.68, 81.50, 80.66, 80.89], '4h', 300, 'USOIL'),
          isComplete: false,
          updatedAtMs: nowMs,
        },
      ],
    };
    const mgrCooldown = new MarketFeedManager({
      storage: mkFakeStorage(storeCooldown),
      adapters: [rateLimitedAdapter],
    });
    const resCooldown = await mgrCooldown.getCandles({
      instrumentId: 'EXNESS:FOREX:USOIL',
      symbol: 'USOIL',
      timeframe: '1D',
      limit: 20,
    });
    const tailCooldown = resCooldown.candles[resCooldown.candles.length - 1];
    expect(tailCooldown.openTimeMs).toBe(dec18DayMs);
    expect(tailCooldown.isComplete).toBe(false);
    expect(tailCooldown.high).toBeGreaterThanOrEqual(81.50);
    expect(tailCooldown.low).toBeLessThanOrEqual(80.32);
    expect(tailCooldown.close).toBe(80.89);
  });

  it('prevents 0-spread Quick Buy/Sell quotes and prevents stale 1D closes from overwriting fresher live USOIL quotes', async () => {
    vi.useFakeTimers();
    const nowMs = Date.UTC(2026, 11, 18, 16, 48, 26);
    vi.setSystemTime(nowMs);

    const spec = getExchangeSpecification(
      {
        id: 'EXNESS_API:FOREX:USOIL',
        symbol: 'USOIL',
        displayName: 'USOIL',
        assetCategory: 'FOREX',
        baseCurrency: 'USOIL',
        quoteCurrency: 'USD',
        dataProvider: 'EXNESS_API',
        productType: 'FOREX',
        pipSize: 0.01,
        pricePrecision: 2,
      },
      'USOIL',
    );

    // 1. A 0-spread quote payload (bid === ask) must NOT suppress ExchangeSpecEngine execution spread ($0.03)
    const zeroSpreadSnap = buildQuoteTickerSnapshot({
      instrumentId: 'EXNESS_API:FOREX:USOIL',
      bid: 80.43,
      ask: 80.43,
      mid: 80.43,
      timestampMs: nowMs,
    });
    expect(zeroSpreadSnap?.bidPrice).toBeUndefined();
    expect(zeroSpreadSnap?.askPrice).toBeUndefined();

    const pricesFromMid = resolveRealtimeExecutionPrices({
      isReplayActive: false,
      spec,
      currentSnap: {
        instrumentId: 'EXNESS_API:FOREX:USOIL',
        lastPrice: 80.89,
        bidPrice: 80.89,
        askPrice: 80.89,
        changeAbs: 0,
        changePercent: 0,
        volume: 10,
        isPartial: false,
        updatedAtMs: nowMs,
      },
      candles: [],
    });
    expect(pricesFromMid.spreadDiff).toBeCloseTo(0.03, 5);
    expect(pricesFromMid.bidPrice).toBeCloseTo(80.875, 5);
    expect(pricesFromMid.askPrice).toBeCloseTo(80.905, 5);

    // 2. MarketFeedManager.upsertHotQuote & getCandles must NEVER emit bid === ask or stomp 80.89 with stale Dec 17 80.43
    const pushedQuotes: Array<Record<string, unknown>> = [];
    let currentHotQuote: {
      instrumentId: string;
      symbol: string;
      lastPrice: number;
      bid?: number;
      ask?: number;
      changeAbs: number;
      changePercent: number;
      volume24h: number;
      updatedAtMs: number;
    } | undefined;

    const fakeStorage = {
      isStarted: () => true,
      hotCache: {
        getRecentCandles: () => null,
        getQuote: () => currentHotQuote,
        setQuote: (q: typeof currentHotQuote) => {
          currentHotQuote = q;
        },
        clearSeries: () => true,
      },
      purgeMisalignedSeriesCandles: async () => 0,
      getCandles: async () => ({
        candles: [
          {
            ...mkCandle(Date.UTC(2026, 11, 17, 0, 0, 0), [78.8, 82.04, 78.65, 80.43], '1D', 15000, 'USOIL'),
            isComplete: true,
          },
        ],
        source: 'duckdb' as const,
      }),
      ingestCandles: () => {},
    } as unknown as StorageEngine;

    // Pre-seed fresher live quote from 4h chart (80.89)
    currentHotQuote = {
      instrumentId: 'EXNESS:FOREX:USOIL',
      symbol: 'USOIL',
      lastPrice: 80.89,
      changeAbs: 0,
      changePercent: 0,
      volume24h: 0,
      updatedAtMs: nowMs - 2_000,
    };

    const rateLimitedAdapter = new ExnessRestAdapter({
      minPollIntervalMs: 0,
      fetchFn: (async () => new Response('rate limit', { status: 429 })) as never,
    });
    const fakeBatcher = {
      setBeforeFlushHook: () => {},
      pushQuoteUpdate: (q: Record<string, unknown>) => pushedQuotes.push(q),
    };
    const mgr = new MarketFeedManager({
      storage: fakeStorage,
      adapters: [rateLimitedAdapter],
      liveBatcher: fakeBatcher as never,
    });

    await mgr.getCandles({
      instrumentId: 'EXNESS:FOREX:USOIL',
      symbol: 'USOIL',
      timeframe: '1D',
      limit: 20,
    });

    // Existing fresher live price (80.89) was NOT overwritten by stale Dec 17 80.43 close
    expect(currentHotQuote?.lastPrice).toBe(80.89);

    // Even when a live tick updates hotCache without L1 BBO, pushed quote omits bid/ask rather than copying bid === ask
    const mgrAny = mgr as unknown as {
      upsertHotQuote: (p: { instrumentId: string; symbol: string; lastPrice: number }) => void;
    };
    mgrAny.upsertHotQuote({ instrumentId: 'EXNESS:FOREX:USOIL', symbol: 'USOIL', lastPrice: 80.89 });
    expect(pushedQuotes.length).toBeGreaterThanOrEqual(1);
    const emitted = pushedQuotes[pushedQuotes.length - 1];
    expect(emitted.lastPrice).toBe(80.89);
    expect(emitted.bid).toBeUndefined();
    expect(emitted.ask).toBeUndefined();
  });

  it('SWR returns warm cached 4h candles in <150ms despite a 1500ms slow Dukascopy upstream, then emits candles_reconciled', async () => {
    vi.useFakeTimers({
      now: Date.UTC(2026, 11, 18, 14, 33, 23), // EST Friday open session
      shouldAdvanceTime: true,
    });
    try {
      const t10 = Date.UTC(2026, 11, 18, 10, 0, 0);
      const t14 = Date.UTC(2026, 11, 18, 14, 0, 0);
      let upstreamStarted = 0;
      let upstreamCompleted = 0;

      const slowAdapter = new ExnessRestAdapter({
        minPollIntervalMs: 0,
        fetchFn: (async (input: RequestInfo | URL) => {
          const url = new URL(typeof input === 'string' ? input : input.toString());
          const iv = url.searchParams.get('interval');
          if (iv === '1HOUR' || iv === '1MIN') {
            upstreamStarted += 1;
            await new Promise((r) => setTimeout(r, 1500));
            upstreamCompleted += 1;
          }
          if (iv === '1HOUR') {
            return new Response(
              JSON.stringify([
                [t10, 80.31, 80.86, 79.83, 80.68, 2.31],
                [t10 + 3_600_000, 80.68, 80.75, 80.50, 80.60, 0.5],
                [t10 + 7_200_000, 80.60, 80.72, 80.40, 80.55, 0.5],
                [t10 + 10_800_000, 80.55, 80.69, 80.35, 80.45, 0.5],
              ]),
              { status: 200 },
            );
          }
          if (iv === '1MIN') {
            return new Response(
              JSON.stringify([
                [Date.UTC(2026, 11, 18, 14, 0, 0), 80.45, 80.90, 80.40, 80.82, 0.3],
                [Date.UTC(2026, 11, 18, 14, 33, 0), 80.82, 81.08, 80.76, 80.79, 0.25],
              ]),
              { status: 200 },
            );
          }
          return new Response('[]', { status: 404 });
        }) as never,
      });

      const cached4h: StoredCandle[] = [];
      for (let i = 0; i < 25; i += 1) {
        const open = t10 - (24 - i) * 14_400_000;
        cached4h.push(mkCandle(open, [80.31, 80.86, 79.83, 80.68], '4h', 2.31, 'USOIL'));
      }
      const storeData: Record<string, StoredCandle[]> = { '4h': cached4h };
      const fakeStorage = {
        isStarted: () => true,
        hotCache: {
          getRecentCandles: () => null,
          getQuote: () => null,
          setQuote: () => {},
          upsertQuote: () => {},
          clearSeries: () => true,
          removeCandleOpenTimes: () => 0,
        },
        purgeMisalignedSeriesCandles: async () => 0,
        getCandles: async (f: { timeframe: string; limit?: number }) => {
          const rows = storeData[f.timeframe] ?? [];
          return { candles: f.limit ? rows.slice(-f.limit) : rows, source: 'duckdb' as const };
        },
        ingestCandles: (bars: StoredCandle[]) => {
          if (bars.length === 0) return;
          const tf = bars[0].timeframe;
          const map = new Map<number, StoredCandle>((storeData[tf] ?? []).map((b) => [b.openTimeMs, b]));
          for (const b of bars) map.set(b.openTimeMs, b);
          storeData[tf] = Array.from(map.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
        },
      } as unknown as StorageEngine;

      const reconciledEvents: Array<{
        instrumentId: string;
        symbol: string;
        timeframe: string;
        candles: StoredCandle[];
      }> = [];
      const fakeBatcher = {
        setBeforeFlushHook: () => {},
        pushQuoteUpdate: () => {},
        pushCandlesReconciled: (evt: {
          instrumentId: string;
          symbol: string;
          timeframe: string;
          candles: StoredCandle[];
        }) => {
          reconciledEvents.push(evt);
        },
      };

      const manager = new MarketFeedManager({
        storage: fakeStorage,
        adapters: [slowAdapter],
        liveBatcher: fakeBatcher as never,
      });

      const t0 = performance.now();
      const swrRes = await manager.getCandles({
        instrumentId: 'EXNESS:FOREX:USOIL',
        symbol: 'USOIL',
        timeframe: '4h',
        limit: 20,
      });
      const elapsedMs = performance.now() - t0;

      expect(elapsedMs).toBeLessThan(150);
      expect(swrRes.perf?.path).toBe('SWR_CACHE');
      expect(swrRes.candles[swrRes.candles.length - 1].openTimeMs).toBe(t10);
      // Upstream 1500ms slow request must NOT have resolved yet when SWR returned
      expect(upstreamCompleted).toBe(0);
      expect(reconciledEvents.length).toBe(0);

      await manager.waitForBackgroundRefreshes();
      expect(upstreamStarted).toBeGreaterThanOrEqual(1);
      expect(upstreamCompleted).toBe(upstreamStarted);
      expect(reconciledEvents.length).toBeGreaterThanOrEqual(1);
      const reconciledTail =
        reconciledEvents[reconciledEvents.length - 1].candles[
          reconciledEvents[reconciledEvents.length - 1].candles.length - 1
        ];
      expect(reconciledTail.openTimeMs).toBe(t14);
      expect(reconciledTail.high).toBe(81.08);
      expect(reconciledTail.close).toBe(80.79);

      const postRefresh = await manager.getCandles({
        instrumentId: 'EXNESS:FOREX:USOIL',
        symbol: 'USOIL',
        timeframe: '4h',
        limit: 20,
      });
      expect(postRefresh.candles[postRefresh.candles.length - 1].openTimeMs).toBe(t14);
    } finally {
      vi.useRealTimers();
    }
  });

  it('coalesces and shares 1HOUR/1MIN caches across rapid 15m -> 1h -> 4h switches without breaking NY 4h alignment or AbortSignal', async () => {
    vi.useFakeTimers();
    const nowMs = Date.UTC(2026, 11, 18, 14, 33, 0); // 2026-12-18T14:33:00Z (EST)
    vi.setSystemTime(nowMs);
    try {
      const counts: Record<string, number> = {
        '15MIN': 0,
        '1HOUR': 0,
        '1MIN': 0,
        '1DAY': 0,
      };

      const hourRows: Array<[number, number, number, number, number, number]> = [];
      const baseHour = Date.UTC(2026, 11, 17, 22, 0, 0);
      for (let i = 0; i < 16; i += 1) {
        const ts = baseHour + i * 3_600_000; // through 13:00Z
        hourRows.push([ts, 1.068 + i * 0.0001, 1.0695 + i * 0.0001, 1.0675, 1.0685 + i * 0.0001, 100]);
      }

      const adapter = new ExnessRestAdapter({
        minPollIntervalMs: 0,
        fetchFn: (async (input: RequestInfo | URL) => {
          const url = new URL(typeof input === 'string' ? input : input.toString());
          const iv = url.searchParams.get('interval') || '';
          counts[iv] = (counts[iv] || 0) + 1;
          if (iv === '15MIN') {
            return new Response(
              JSON.stringify([
                [Date.UTC(2026, 11, 18, 14, 0, 0), 1.06905, 1.0695, 1.0688, 1.0692, 40],
                [Date.UTC(2026, 11, 18, 14, 15, 0), 1.0692, 1.0698, 1.0690, 1.0694, 45],
              ]),
              { status: 200 },
            );
          }
          if (iv === '1HOUR') {
            return new Response(JSON.stringify(hourRows), { status: 200 });
          }
          if (iv === '1MIN') {
            return new Response(
              JSON.stringify([
                [Date.UTC(2026, 11, 18, 14, 0, 0), 1.06905, 1.0694, 1.0689, 1.0691, 12],
                [Date.UTC(2026, 11, 18, 14, 32, 0), 1.0691, 1.0702, 1.0690, 1.0699, 18],
              ]),
              { status: 200 },
            );
          }
          if (iv === '1DAY') {
            return new Response(
              JSON.stringify([[Date.UTC(2026, 11, 17, 0, 0, 0), 1.062, 1.069, 1.061, 1.068, 5000]]),
              { status: 200 },
            );
          }
          return new Response('[]', { status: 404 });
        }) as never,
      });

      // Fire rapid parallel timeframe loads across 15m -> 1h -> 4h -> 1D
      const [res15m, res1h, res4h, res1d] = await Promise.all([
        adapter.fetchCandles({ instrumentId: 'EXNESS:FOREX:EURUSD', symbol: 'EURUSD', timeframe: '15m', limit: 20 }),
        adapter.fetchCandles({ instrumentId: 'EXNESS:FOREX:EURUSD', symbol: 'EURUSD', timeframe: '1h', limit: 20 }),
        adapter.fetchCandles({ instrumentId: 'EXNESS:FOREX:EURUSD', symbol: 'EURUSD', timeframe: '4h', limit: 20 }),
        adapter.fetchCandles({ instrumentId: 'EXNESS:FOREX:EURUSD', symbol: 'EURUSD', timeframe: '1d', limit: 20 }),
      ]);

      // 1HOUR and 1MIN tail fetches must be coalesced/shared (1 fetch each instead of 3-4 duplicate HTTP calls)
      expect(counts['1HOUR']).toBe(1);
      expect(counts['1MIN']).toBe(1);
      expect(counts['15MIN']).toBe(1);
      expect(counts['1DAY']).toBe(1);

      // Verify NY 17:00 rollover alignment and shared 1MIN tail consistency
      const tail15m = res15m[res15m.length - 1];
      const tail1h = res1h[res1h.length - 1];
      const tail4h = res4h[res4h.length - 1];
      const tail1d = res1d[res1d.length - 1];

      expect(tail1h.openTimeMs).toBe(Date.UTC(2026, 11, 18, 14, 0, 0));
      expect(tail4h.openTimeMs).toBe(Date.UTC(2026, 11, 18, 14, 0, 0));
      expect(tail1d.openTimeMs).toBe(Date.UTC(2026, 11, 18, 0, 0, 0));
      expect(tail4h.close).toBe(1.0699);
      expect(tail1h.close).toBe(1.0699);
      expect(tail15m.close).toBe(1.0699);
      expect(tail1d.close).toBe(1.0699);
      expect(tail4h.high).toBe(1.0702);

      // Verify superseded timeframe switch aborts cleanly when AbortSignal fires
      const ac = new AbortController();
      ac.abort();
      await expect(
        adapter.fetchCandles({
          instrumentId: 'EXNESS:FOREX:GBPUSD',
          symbol: 'GBPUSD',
          timeframe: '4h',
          limit: 20,
          signal: ac.signal,
        }),
      ).rejects.toMatchObject({ name: 'AbortError' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('bypasses SWR fast-path when local EURJPY 1h cache is 25h stale, prevents pollCache 3-bar collision on gap-heal, and keeps 23h remainder + live forming bars intact', async () => {
    vi.useFakeTimers({
      now: Date.UTC(2026, 11, 22, 8, 55, 36), // Tue 22 Dec 2026 14:25:36 IST
      shouldAdvanceTime: true,
    });
    try {
      const mon08Utc = Date.UTC(2026, 11, 21, 8, 0, 0); // Mon 21 Dec 13:30 IST (25h stale!)
      const tue08Utc = Date.UTC(2026, 11, 22, 8, 0, 0); // Tue 22 Dec 13:30 IST (live forming hour!)

      const full1hRows: Array<[number, number, number, number, number, number]> = [];
      for (let i = 0; i <= 34; i += 1) {
        const ts = Date.UTC(2026, 11, 20, 22, 0, 0) + i * 3_600_000;
        const isLive = ts === tue08Utc;
        full1hRows.push([ts, 172.85, 173.12, 172.526, isLive ? 172.901 : 172.906, 2500]);
      }

      let duka1hCalls = 0;
      const adapter = new ExnessRestAdapter({
        minPollIntervalMs: 180_000,
        fetchFn: (async (input: RequestInfo | URL) => {
          const url = new URL(typeof input === 'string' ? input : input.toString());
          const iv = url.searchParams.get('interval');
          const reqLimit = Number(url.searchParams.get('limit') || '350');
          if (iv === '1HOUR') {
            duka1hCalls += 1;
            return new Response(JSON.stringify(full1hRows.slice(-reqLimit)), { status: 200 });
          }
          if (iv === '1MIN') {
            return new Response(
              JSON.stringify([[Date.UTC(2026, 11, 22, 8, 55, 0), 172.906, 172.92, 172.89, 172.901, 45]]),
              { status: 200 },
            );
          }
          return new Response('[]', { status: 404 });
        }) as never,
      });

      // 1. Verify pollCache depth guard: a 3-bar poll must NOT satisfy a subsequent 28-bar gap-heal fetch!
      const poll3 = await adapter.fetchCandles({
        instrumentId: 'EXNESS:FOREX:EURJPY',
        symbol: 'EURJPY',
        timeframe: '1h',
        limit: 3,
      });
      expect(poll3).toHaveLength(3);
      const callsAfterPoll3 = duka1hCalls;
      const bridge28 = await adapter.fetchCandles({
        instrumentId: 'EXNESS:FOREX:EURJPY',
        symbol: 'EURJPY',
        timeframe: '1h',
        limit: 28,
      });
      expect(bridge28).toHaveLength(28);
      expect(duka1hCalls).toBeGreaterThan(callsAfterPoll3);

      // 2. Seed local storage with 120 EURJPY 1h bars stopping 25 hours ago (Mon 21 Dec 13:30 IST)
      const stale1h: StoredCandle[] = [];
      for (let i = 119; i >= 0; i -= 1) {
        const ts = mon08Utc - i * 3_600_000;
        stale1h.push(mkCandle(ts, [172.962, 172.966, 172.622, 172.646], '1h', 11163.79, 'EURJPY'));
      }
      const storeData: Record<string, StoredCandle[]> = { '1h': stale1h };
      const fakeStorage = {
        isStarted: () => true,
        hotCache: {
          getRecentCandles: () => null,
          getQuote: () => null,
          setQuote: () => {},
          upsertQuote: () => {},
          clearSeries: () => true,
          removeCandleOpenTimes: () => 0,
        },
        purgeMisalignedSeriesCandles: async () => 0,
        getCandles: async (f: { timeframe: string; limit?: number; startTimeMs?: number }) => {
          let rows = storeData[f.timeframe] ?? [];
          if (f.startTimeMs) rows = rows.filter((r) => r.openTimeMs >= f.startTimeMs!);
          return { candles: f.limit ? rows.slice(-f.limit) : rows, source: 'duckdb' as const };
        },
        ingestCandles: (bars: StoredCandle[]) => {
          if (bars.length === 0) return;
          const tf = bars[0].timeframe;
          const map = new Map<number, StoredCandle>((storeData[tf] ?? []).map((b) => [b.openTimeMs, b]));
          for (const b of bars) map.set(b.openTimeMs, b);
          storeData[tf] = Array.from(map.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
        },
      } as unknown as StorageEngine;

      const manager = new MarketFeedManager({
        storage: fakeStorage,
        adapters: [adapter],
      });

      const res1h = await manager.getCandles({
        instrumentId: 'EXNESS:FOREX:EURJPY',
        symbol: 'EURJPY',
        timeframe: '1h',
        limit: 100,
        staleWhileRevalidate: true,
      });

      // Must NOT use SWR_CACHE for a 25-hour-stale 1h series! Must return live Tue 22 Dec candles immediately.
      expect(res1h.perf?.path).toBe('COLD_NETWORK');
      const tail1h = res1h.candles[res1h.candles.length - 1];
      expect(tail1h.openTimeMs).toBe(tue08Utc);
      expect(tail1h.close).toBe(172.901);

      // 3. Verify 23h reconcileForexLocalSlice keeps completed 1h remainder bar AND never overwrites
      // a live forming 23h bar with stale local 1h bars!
      const monNyOpen = Date.UTC(2026, 11, 20, 22, 0, 0); // Sun 20 Dec 22:00 UTC (23h bar)
      const tueRemainder = Date.UTC(2026, 11, 21, 21, 0, 0); // Mon 21 Dec 21:00 UTC (1h remainder bar!)
      const tueNyOpen = Date.UTC(2026, 11, 21, 22, 0, 0); // Mon 21 Dec 22:00 UTC (active 23h bar)
      // Put 24 full hours of Mon + ONLY 3 stale hours of Tue into local 1h
      const partial1h: StoredCandle[] = [];
      for (let h = 0; h < 27; h += 1) {
        partial1h.push(mkCandle(monNyOpen + h * 3_600_000, [172.80, 172.95, 172.70, 172.75], '1h', 1000, 'EURJPY'));
      }
      storeData['1h'] = partial1h;
      const live23hSeed: StoredCandle[] = [
        mkCandle(monNyOpen, [172.50, 173.30, 172.37, 172.97], '23h', 50000, 'EURJPY'),
        { ...mkCandle(tueNyOpen, [172.906, 173.120, 172.526, 172.901], '23h', 81649.58, 'EURJPY'), isComplete: false },
      ];
      storeData['23h'] = live23hSeed;

      const reconciled23h = await (
        manager as unknown as {
          reconcileForexLocalSlice: (p: {
            candles: StoredCandle[];
            instrumentId: string;
            symbol: string;
            timeframe: string;
            tfMs: number;
            limit: number;
            nowForHeal: number;
          }) => Promise<StoredCandle[]>;
        }
      ).reconcileForexLocalSlice({
        candles: live23hSeed,
        instrumentId: 'EXNESS:FOREX:EURJPY',
        symbol: 'EURJPY',
        timeframe: '23h',
        tfMs: 23 * 3_600_000,
        limit: 50,
        nowForHeal: Date.UTC(2026, 11, 22, 8, 55, 36),
      });

      // Completed 1h remainder bar MUST be derived & preserved (not dropped by expectedHours=23!)
      expect(reconciled23h.some((c) => c.openTimeMs === tueRemainder && c.isComplete)).toBe(true);
      // Live forming 23h bar MUST keep its fresher close 172.901 & range instead of regressing to stale 1h close 172.75!
      const live23hOut = reconciled23h.find((c) => c.openTimeMs === tueNyOpen);
      expect(live23hOut).toBeDefined();
      expect(live23hOut!.close).toBe(172.901);
      expect(live23hOut!.high).toBe(173.12);
      expect(live23hOut!.low).toBe(172.526);
    } finally {
      vi.useRealTimers();
    }
  });

  it('prevents stitching a 17-day stale DuckDB island (Dec 5) onto Dec 22 when paginating older XAUUSD 5m candles', async () => {
    // Reproduce exact user screenshot: DuckDB has stale Dec 4-5 XAUUSD 5m bars ($3795) and fresh Dec 22-23 bars ($3625),
    // with Dec 6-21 missing. Scrolling left requests endTimeMs = Dec 22 00:30 UTC.
    const dec5Start = Date.UTC(2026, 11, 4, 20, 0, 0);
    const staleDec5Bars: StoredCandle[] = Array.from({ length: 100 }, (_, i) =>
      mkCandle(dec5Start + i * 300_000, [3790, 3796, 3788, 3794], '5m', 0.8, 'XAUUSD'),
    );
    const dec22Boundary = Date.UTC(2026, 11, 22, 0, 30, 0); // Tue Dec 22 00:30 UTC
    const bridgedDec21Bars: StoredCandle[] = Array.from({ length: 60 }, (_, i) =>
      mkCandle(dec22Boundary - (60 - i) * 300_000, [3624, 3628, 3622, 3626], '5m', 0.9, 'XAUUSD'),
    );

    const storeData: Record<string, StoredCandle[]> = {
      '5m': [...staleDec5Bars],
      '1m': [],
    };
    const fakeStorage = {
      isStarted: () => true,
      hotCache: {
        getRecentCandles: () => null,
        getCandlesInRange: () => null,
        getQuote: () => null,
        setQuote: () => {},
        upsertQuote: () => {},
        clearSeries: () => true,
      },
      getCandles: async (f: { timeframe: string; startTimeMs?: number; endTimeMs?: number; limit?: number }) => {
        let rows = storeData[f.timeframe] ?? [];
        if (f.startTimeMs) rows = rows.filter((c) => c.openTimeMs >= f.startTimeMs!);
        if (f.endTimeMs) rows = rows.filter((c) => c.openTimeMs <= f.endTimeMs!);
        if (f.limit) rows = rows.slice(-f.limit);
        return { candles: rows, source: 'duckdb' as const };
      },
      ingestCandles: (bars: StoredCandle[]) => {
        if (bars.length === 0) return;
        const tf = bars[0].timeframe;
        const map = new Map<number, StoredCandle>((storeData[tf] ?? []).map((b) => [b.openTimeMs, b]));
        for (const b of bars) map.set(b.openTimeMs, b);
        storeData[tf] = Array.from(map.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
      },
    } as unknown as StorageEngine;

    // Case 1: Adapter is available -> MUST detect trailing 17-day gap to endTimeMs, fetch Dec 21-22 bars,
    // and return ONLY the continuous bridged page (NEVER mixing stale Dec 5 bars in front!)
    let adapterFetchCalls = 0;
    const mockAdapter = {
      id: 'EXNESS_API',
      canHandle: () => true,
      getDefaultInstruments: () => [],
      fetchInstruments: async () => [],
      getStatus: () => ({ id: 'EXNESS_API', status: 'OK' }),
      fetchCandles: async () => {
        adapterFetchCalls += 1;
        return bridgedDec21Bars;
      },
    };
    const manager = new MarketFeedManager({
      storage: fakeStorage,
      adapters: [mockAdapter as never],
    });

    const healedPage = await manager.getCandles({
      instrumentId: 'EXNESS:FOREX:XAUUSD',
      symbol: 'XAUUSD',
      timeframe: '5m',
      endTimeMs: dec22Boundary,
      limit: 100,
    });
    expect(adapterFetchCalls).toBe(1);
    expect(healedPage.candles.length).toBe(60);
    expect(healedPage.candles[0].openTimeMs).toBe(bridgedDec21Bars[0].openTimeMs);
    expect(healedPage.candles[healedPage.candles.length - 1].openTimeMs).toBe(
      bridgedDec21Bars[bridgedDec21Bars.length - 1].openTimeMs,
    );

    // Case 2: Adapter rate-limited/empty -> MUST NOT return disconnected Dec 5 island glued onto Dec 22!
    storeData['5m'] = [...staleDec5Bars];
    const emptyAdapter = {
      ...mockAdapter,
      fetchCandles: async () => [],
    };
    const offlineManager = new MarketFeedManager({
      storage: fakeStorage,
      adapters: [emptyAdapter as never],
    });
    const blockedPage = await offlineManager.getCandles({
      instrumentId: 'EXNESS:FOREX:XAUUSD',
      symbol: 'XAUUSD',
      timeframe: '5m',
      endTimeMs: dec22Boundary,
      limit: 100,
    });
    expect(blockedPage.candles).toHaveLength(0);
    expect(blockedPage.hasMoreBefore).toBe(true);
  });

  it('eliminates Christmas/New Year NY-rollover Forex holiday barcode candles (NZDCHF 5m regression) and rejects >50 bps Swissquote spread blowouts', async () => {
    // 1. Build 6 clean pre-holiday NZDCHF 5m bars (Thu Dec 24 21:30–21:55 UTC = Dec 25 03:00–03:25 IST)
    //    followed by 12 corrupted 250-pip Christmas holiday barcode bars (Dec 24 22:00 UTC -> Dec 25 07:35 UTC)
    const preHolidayStart = Date.UTC(2026, 11, 24, 21, 30, 0);
    const cleanBars: StoredCandle[] = Array.from({ length: 6 }, (_, i) =>
      mkCandle(
        preHolidayStart + i * 300_000,
        [0.4648, 0.4650, 0.4646, 0.4649],
        '5m',
        85,
        'NZDCHF',
      ),
    );
    const christmasStart = Date.UTC(2026, 11, 24, 22, 0, 0); // Exact NY 17:00 rollover (Dec 25 03:30 IST)
    const holidayBarcodeBars: StoredCandle[] = Array.from({ length: 12 }, (_, i) =>
      mkCandle(
        christmasStart + i * 300_000,
        [0.4638, 0.46493, 0.46235, 0.4649], // 250-pip thin-book holiday barcode
        '5m',
        2,
        'NZDCHF',
      ),
    );
    const lateChristmasBar = mkCandle(
      Date.UTC(2026, 11, 25, 7, 35, 0), // Dec 25 13:05 IST
      [0.46379, 0.46493, 0.46245, 0.46493],
      '5m',
      1,
      'NZDCHF',
    );
    const combined = [...cleanBars, ...holidayBarcodeBars, lateChristmasBar];

    // Desktop sanitizer MUST drop all 13 Christmas holiday barcode bars while keeping all 6 clean bars
    const desktopRes = sanitizeForexSeriesCandles(combined, '5m', 300_000, 'NZDCHF');
    expect(desktopRes.candles).toHaveLength(6);
    expect(desktopRes.removedOrMergedCount).toBe(13);
    expect(desktopRes.candles[desktopRes.candles.length - 1].openTimeMs).toBe(
      Date.UTC(2026, 11, 24, 21, 55, 0),
    );

    // Mobile sanitizer MUST also drop all 13 Christmas holiday barcode bars
    const mobileRes = sanitizeAndAlignMobileCandles(
      combined.map((c) => ({
        instrumentId: c.instrumentId,
        symbol: c.symbol,
        timeframe: '5m' as const,
        openTimeMs: c.openTimeMs,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
        isComplete: c.isComplete,
        source: c.source,
        ingestedAt: new Date(c.openTimeMs).toISOString(),
      })),
      { id: 'EXNESS:FOREX:NZDCHF', provider: 'EXNESS_API', symbol: 'NZDCHF' },
      '5m',
    );
    expect(mobileRes).toHaveLength(6);

    // 2. Swissquote live tick MUST block during Christmas NY-rollover session (Dec 24 22:05 UTC & Dec 25 07:38 UTC)
    vi.useFakeTimers();
    const normalFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [{ ts: Date.now(), spreadProfilePrices: [{ bid: 0.46485, ask: 0.46495 }] }],
    });
    const adapter = new ExnessRestAdapter({ fetchFn: normalFetch as never });

    vi.setSystemTime(Date.UTC(2026, 11, 24, 22, 5, 0)); // Dec 25 03:35 IST (Christmas rollover just started)
    expect(await adapter.tickCandleWithSwissquote('EXNESS:FOREX:NZDCHF', '5m', cleanBars)).toBeNull();

    vi.setSystemTime(Date.UTC(2026, 11, 25, 7, 38, 0)); // Dec 25 13:08 IST (exact screenshot timestamp)
    expect(await adapter.tickCandleWithSwissquote('EXNESS:FOREX:NZDCHF', '5m', cleanBars)).toBeNull();

    // 3. On a regular open weekday (Tue Dec 22 14:00 UTC), Swissquote MUST reject >50 bps spread blowouts
    //    AND select the tightest valid spread tier when multiple profiles exist
    vi.setSystemTime(Date.UTC(2026, 11, 22, 14, 0, 0));
    const tuesdaySeed = [
      mkCandle(Date.UTC(2026, 11, 22, 13, 55, 0), [0.4648, 0.4650, 0.4647, 0.4649], '5m', 90, 'NZDCHF'),
    ];
    const blowoutFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [
        { ts: Date.now(), spreadProfilePrices: [{ bid: 0.4623, ask: 0.4675 }] }, // ~112 bps blowout!
      ],
    });
    const blowoutAdapter = new ExnessRestAdapter({ fetchFn: blowoutFetch as never });
    expect(await blowoutAdapter.tickCandleWithSwissquote('EXNESS:FOREX:NZDCHF', '5m', tuesdaySeed)).toBeNull();

    const multiTierFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [
        {
          ts: Date.now(),
          spreadProfilePrices: [
            { bid: 0.4610, ask: 0.4690 }, // wide broken tier
            { bid: 0.46486, ask: 0.46496 }, // tight valid prime tier (~2 bps)
          ],
        },
      ],
    });
    const multiTierAdapter = new ExnessRestAdapter({ fetchFn: multiTierFetch as never });
    const goodTick = await multiTierAdapter.tickCandleWithSwissquote('EXNESS:FOREX:NZDCHF', '5m', tuesdaySeed);
    expect(goodTick).not.toBeNull();
    expect(goodTick![goodTick!.length - 1].close).toBeCloseTo(0.46491, 5);
  });
});
