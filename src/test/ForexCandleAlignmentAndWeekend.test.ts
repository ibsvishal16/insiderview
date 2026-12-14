import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  detectForexWeekdayGap,
  getForexNyRolloverUtcHour,
  getLastForexMarketActiveMs,
  isForexMarketClosedAtMs,
  normalizeForexDailyCandlesNoSunday,
  sanitizeForexSeriesCandles,
} from '../../electron/feeds/forex-session-utils';
import { ExnessRestAdapter } from '../../electron/feeds/exness-rest-adapter';
import { MarketFeedManager } from '../../electron/feeds/market-feed-manager';
import { resampleStoredCandles } from '../../electron/feeds/timeframe-utils';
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
    const expected4h = resampleStoredCandles(canonical1h, '4h', 14_400_000, friStart + 22 * 3_600_000);

    // Simulate Screenshot 3: stored 15m stopped early (only first 2 hours of Fri) + fake Sunday weekend stub!
    const broken15m = [
      ...expected15m.slice(0, 8),
      mkCandle(Date.UTC(2026, 11, 13, 12, 0), [1.29154, 1.29154, 1.29154, 1.29154], '15m', 0),
    ];
    // Simulate stale/divergent 4h (only first 2 bars + fake Saturday bar)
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

    // 2. 4h reconciles from canonical 1h AND drops fake Saturday bar, matching 15m & 1h closing price to the pip!
    const res4h = await manager.getCandles({
      instrumentId: 'EXNESS:FOREX:GBPUSD',
      symbol: 'GBPUSD',
      timeframe: '4h',
      limit: 500,
    });
    expect(res4h.candles).toHaveLength(expected4h.length);
    expect(res4h.candles[res4h.candles.length - 1].close).toBe(expected15m[expected15m.length - 1].close);
  });
});
