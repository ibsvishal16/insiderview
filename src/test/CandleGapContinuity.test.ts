import { describe, expect, it, vi } from 'vitest';
import {
  hasUnexpectedCandleTimeGap,
  mergeAndDedupeCandles,
  sanitizeCachedCandlesForSeries,
} from '../mobile/webHistoryCache';
import { normalizeMobileCandleContinuity } from '../mobile/mobileTimeframeAlign';
import {
  alignTimeframeBucketOpenMs,
  computeTimeframeBucketCloseMs,
  resampleStoredCandles,
} from '../../electron/feeds/timeframe-utils';
import { formatCandleCloseCountdown } from '../utils/timeframe';
import { fetchCloudCandles } from '../../cloudflare/worker/src/marketProxy';
import type { CanonicalCandle } from '../types/market';

function makeCandle(overrides: Partial<CanonicalCandle> & { openTimeMs: number; open: number; close: number }): CanonicalCandle {
  const { openTimeMs, open, close, ...rest } = overrides;
  return {
    instrumentId: 'BINANCE_SPOT:BTCUSDT',
    symbol: 'BTCUSDT',
    provider: 'BINANCE_SPOT',
    productType: 'SPOT',
    timeframe: '1h',
    openTimeMs,
    open,
    high: Math.max(open, close, rest.high ?? open),
    low: Math.min(open, close, rest.low ?? open),
    close,
    volume: rest.volume ?? 100,
    isComplete: rest.isComplete ?? true,
    source: rest.source ?? 'cloudflare_edge',
    ingestedAt: rest.ingestedAt ?? new Date(openTimeMs).toISOString(),
    ...rest,
  };
}

describe('Candle Gap-Up / Gap-Down Continuity & Alignment Fixes', () => {
  it('drops disconnected stale IndexedDB cache across a multi-day Crypto hole instead of stitching a fake gap', () => {
    // Day 1 cached bars (Dec 2) vs Day 5 fresh bars (Dec 6) — 4-day hole!
    const dec2 = Date.UTC(2026, 11, 2, 15, 0, 0);
    const dec6 = Date.UTC(2026, 11, 6, 10, 0, 0);
    const olderCached = [
      makeCandle({ openTimeMs: dec2, open: 59500, close: 59550 }),
      makeCandle({ openTimeMs: dec2 + 3_600_000, open: 59550, close: 59578 }),
    ];
    const fresh = [
      makeCandle({ openTimeMs: dec6, open: 44956, close: 45100 }),
      makeCandle({ openTimeMs: dec6 + 3_600_000, open: 45100, close: 45220 }),
    ];

    const { merged } = mergeAndDedupeCandles(olderCached, fresh, 5000, {
      timeframe: '1h',
      instrumentId: 'BINANCE_SPOT:BTCUSDT',
    });

    expect(merged.map((c) => c.openTimeMs)).toEqual([dec6, dec6 + 3_600_000]);
  });

  it('preserves legitimate Forex Fri->Sun weekend closures and NSE overnight opens while rejecting midweek holes', () => {
    // Forex Fri 2026-12-11 21:00 UTC -> Sun 2026-12-13 22:00 UTC (49h weekend): VALID
    const friClose = Date.UTC(2026, 11, 11, 21, 0, 0);
    const sunOpen = Date.UTC(2026, 11, 13, 22, 0, 0);
    expect(hasUnexpectedCandleTimeGap(friClose, sunOpen, '1h', 'EXNESS:FOREX:EURUSD')).toBe(false);

    // Forex midweek Tue 10:00 -> Wed 16:00 (30h? wait: >4h on Tue->Thu): 2-day midweek hole -> GAP!
    const tue10 = Date.UTC(2026, 11, 8, 10, 0, 0);
    const thu10 = Date.UTC(2026, 11, 10, 10, 0, 0);
    expect(hasUnexpectedCandleTimeGap(tue10, thu10, '1h', 'EXNESS:FOREX:EURUSD')).toBe(true);

    // NSE Thu 15:15 IST (09:45 UTC) -> Fri 09:15 IST (03:45 UTC): VALID overnight
    const nseThuClose = Date.UTC(2026, 11, 10, 9, 45, 0);
    const nseFriOpen = Date.UTC(2026, 11, 11, 3, 45, 0);
    expect(hasUnexpectedCandleTimeGap(nseThuClose, nseFriOpen, '15m', 'FYERS:STOCK:RELIANCE')).toBe(false);

    // NSE 2-year hole on 1D -> GAP!
    const mar2024 = Date.UTC(2024, 2, 13, 0, 0, 0);
    const dec2026 = Date.UTC(2026, 11, 3, 0, 0, 0);
    expect(hasUnexpectedCandleTimeGap(mar2024, dec2026, '1D', 'FYERS:STOCK:ICICIBANK')).toBe(true);
  });

  it('auto-heals already-poisoned cached arrays via sanitizeCachedCandlesForSeries', () => {
    const dec2 = Date.UTC(2026, 11, 2, 10, 0, 0);
    const dec6 = Date.UTC(2026, 11, 6, 10, 0, 0);
    const poisoned = [
      makeCandle({ openTimeMs: dec2, open: 59000, close: 59100 }),
      makeCandle({ openTimeMs: dec2 + 3_600_000, open: 59100, close: 59200 }),
      makeCandle({ openTimeMs: dec6, open: 45000, close: 45100 }),
      makeCandle({ openTimeMs: dec6 + 3_600_000, open: 45100, close: 45200 }),
    ];
    const cleaned = sanitizeCachedCandlesForSeries(poisoned, 'BINANCE_SPOT:BTCUSDT', '1h');
    expect(cleaned).toHaveLength(2);
    expect(cleaned[0].openTimeMs).toBe(dec6);
  });

  it('smooths thin-book CoinDCX INR, intra-week Forex Bid rollover, and same-day NSE micro-gaps while preserving real overnight & weekend gaps', () => {
    // 1. CoinDCX INR thin-book 0.64% gap -> smoothed seamlessly
    const t0 = Date.UTC(2026, 11, 14, 12, 15, 0);
    const inr = normalizeMobileCandleContinuity(
      [
        makeCandle({ instrumentId: 'COINDCX_SPOT:BTCINR', symbol: 'BTCINR', provider: 'COINDCX_SPOT', timeframe: '5m', openTimeMs: t0, open: 4740000, close: 4747581 }),
        makeCandle({ instrumentId: 'COINDCX_SPOT:BTCINR', symbol: 'BTCINR', provider: 'COINDCX_SPOT', timeframe: '5m', openTimeMs: t0 + 300_000, open: 4717349, high: 4746000, low: 4715000, close: 4745071 }),
      ],
      { provider: 'COINDCX_SPOT', symbol: 'BTCINR' },
      '5m',
    );
    expect(inr[1].open).toBe(4747581);
    expect(inr[1].high).toBe(4747581);

    // 2. Forex XAUUSD: intra-week Mon 18:00 -> 22:00 smoothed, Fri 18:00 -> Sun 22:00 weekend gap PRESERVED
    const mon18 = Date.UTC(2026, 11, 7, 18, 0, 0);
    const mon22 = Date.UTC(2026, 11, 7, 22, 0, 0);
    const fri18 = Date.UTC(2026, 11, 11, 18, 0, 0);
    const sun22 = Date.UTC(2026, 11, 13, 22, 0, 0);
    const gold = normalizeMobileCandleContinuity(
      [
        makeCandle({ instrumentId: 'EXNESS:FOREX:XAUUSD', symbol: 'XAUUSD', provider: 'EXNESS_API', timeframe: '4h', openTimeMs: mon18, open: 3770, close: 3780.39 }),
        makeCandle({ instrumentId: 'EXNESS:FOREX:XAUUSD', symbol: 'XAUUSD', provider: 'EXNESS_API', timeframe: '4h', openTimeMs: mon22, open: 3774.74, close: 3778 }),
        makeCandle({ instrumentId: 'EXNESS:FOREX:XAUUSD', symbol: 'XAUUSD', provider: 'EXNESS_API', timeframe: '4h', openTimeMs: fri18, open: 3720, close: 3730.25 }),
        makeCandle({ instrumentId: 'EXNESS:FOREX:XAUUSD', symbol: 'XAUUSD', provider: 'EXNESS_API', timeframe: '4h', openTimeMs: sun22, open: 3735.50, close: 3740 }),
      ],
      { provider: 'EXNESS_API', symbol: 'XAUUSD' },
      '4h',
    );
    expect(gold[1].open).toBe(3780.39); // intra-week rollover smoothed
    expect(gold[3].open).toBe(3735.50); // real weekend gap preserved!

    // 3. NSE RELIANCE: same-day 08:45 -> 09:45 smoothed, overnight 09:45 -> next day 03:45 PRESERVED
    const nse0845 = Date.UTC(2026, 11, 2, 8, 45, 0);
    const nse0945 = Date.UTC(2026, 11, 2, 9, 45, 0);
    const nseNext0345 = Date.UTC(2026, 11, 3, 3, 45, 0);
    const nse = normalizeMobileCandleContinuity(
      [
        makeCandle({ instrumentId: 'FYERS:STOCK:RELIANCE', symbol: 'RELIANCE', provider: 'FYERS', timeframe: '1h', openTimeMs: nse0845, open: 1342, close: 1343.5 }),
        makeCandle({ instrumentId: 'FYERS:STOCK:RELIANCE', symbol: 'RELIANCE', provider: 'FYERS', timeframe: '1h', openTimeMs: nse0945, open: 1349.1, close: 1349.1 }),
        makeCandle({ instrumentId: 'FYERS:STOCK:RELIANCE', symbol: 'RELIANCE', provider: 'FYERS', timeframe: '1h', openTimeMs: nseNext0345, open: 1358.1, close: 1360 }),
      ],
      { provider: 'FYERS', symbol: 'RELIANCE' },
      '1h',
    );
    expect(nse[1].open).toBe(1343.5); // same-day Yahoo glitch smoothed
    expect(nse[2].open).toBe(1358.1); // real overnight NSE gap preserved!
  });

  it('aligns Desktop NSE intraday 2h & 4h buckets to 09:15 IST (03:45 UTC) instead of UTC midnight', () => {
    // 09:15 IST = 03:45 UTC, 10:15 IST = 04:45 UTC -> BOTH belong in 09:15 IST 2h/4h bucket (03:45 UTC)!
    const ist0915 = Date.UTC(2026, 11, 14, 3, 45, 0);
    const ist1015 = Date.UTC(2026, 11, 14, 4, 45, 0);
    const ist1315 = Date.UTC(2026, 11, 14, 7, 45, 0);
    expect(alignTimeframeBucketOpenMs(ist0915, '4h', 14_400_000, 19_800_000)).toBe(ist0915);
    expect(alignTimeframeBucketOpenMs(ist1015, '4h', 14_400_000, 19_800_000)).toBe(ist0915);
    expect(alignTimeframeBucketOpenMs(ist1315, '4h', 14_400_000, 19_800_000)).toBe(ist1315);
  });

  it('Worker BINANCE_FUTURES never falls back to Spot when fapi returns HTTP 451', async () => {
    const calledUrls: string[] = [];
    const mockFetch = vi.fn(async (url: string) => {
      calledUrls.push(url);
      if (url.includes('fapi.binance.com')) {
        return new Response('geo blocked', { status: 451 });
      }
      if (url.includes('public.coindcx.com/market_data/candlesticks')) {
        return new Response(
          JSON.stringify({
            data: [
              { time: 1797260400, open: 46620, high: 46650, low: 46600, close: 46640, volume: 120 },
              { time: 1797264000, open: 46640, high: 46690, low: 46630, close: 46680, volume: 140 },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response('unexpected', { status: 500 });
    });

    const bars = await fetchCloudCandles(
      { provider: 'BINANCE_FUTURES', symbol: 'BTCUSDT', timeframe: '1h', limit: 20, alignMode: 'mobile' },
      mockFetch,
    );

    expect(bars).toHaveLength(2);
    expect(bars[0].close).toBe(46640);
    expect(calledUrls.some((u) => u.includes('/market_data/candles?'))).toBe(false);
    expect(calledUrls.some((u) => u.includes('pcode=f'))).toBe(true);
  });

  it('Worker NSE drops Yahoo synthetic flat zero-volume 15:30 IST post-close stub bar', async () => {
    const t0955 = Math.floor(Date.UTC(2026, 11, 14, 9, 55, 0) / 1000);
    const t1000 = Math.floor(Date.UTC(2026, 11, 14, 10, 0, 0) / 1000);
    const mockFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          chart: {
            result: [
              {
                meta: { regularMarketPrice: 1283.7 },
                timestamp: [t0955 - 300, t0955, t1000],
                indicators: {
                  quote: [
                    {
                      open: [1280.1, 1281.1, 1283.7],
                      high: [1281.4, 1282.8, 1283.7],
                      low: [1280.1, 1280.8, 1283.7],
                      close: [1281.1, 1281.9, 1283.7],
                      volume: [160000, 403545, 0],
                    },
                  ],
                },
              },
            ],
          },
        }),
        { status: 200 },
      ),
    );

    const bars = await fetchCloudCandles(
      { provider: 'FYERS', symbol: 'RELIANCE', timeframe: '5m', limit: 20, alignMode: 'mobile' },
      mockFetch,
    );

    expect(bars).toHaveLength(2);
    expect(bars[bars.length - 1].openTimeMs).toBe(t0955 * 1000);
  });

  it('aligns Crypto 23h to 00:00 UTC daily reset (23h + 1h remainder) identically across Desktop, Countdown, and Worker', async () => {
    const tf23hMs = 23 * 3_600_000;
    const day1Start = Date.UTC(2026, 11, 21, 0, 0, 0);
    const day1H23 = Date.UTC(2026, 11, 21, 23, 0, 0);
    const day2Start = Date.UTC(2026, 11, 22, 0, 0, 0);
    const day2H23 = Date.UTC(2026, 11, 22, 23, 0, 0);

    // 1. Desktop timeframe-utils alignment & close boundary
    expect(alignTimeframeBucketOpenMs(Date.UTC(2026, 11, 21, 14, 0, 0), '23h', tf23hMs, 0, 'UTC')).toBe(day1Start);
    expect(alignTimeframeBucketOpenMs(day1H23, '23h', tf23hMs, 0, 'UTC')).toBe(day1H23);
    expect(alignTimeframeBucketOpenMs(day2Start, '23h', tf23hMs, 0, 'UTC')).toBe(day2Start);
    expect(computeTimeframeBucketCloseMs(day1Start, '23h', tf23hMs, 'UTC')).toBe(day1H23 - 1);
    expect(computeTimeframeBucketCloseMs(day1H23, '23h', tf23hMs, 'UTC')).toBe(day2Start - 1);

    // 48 hourly bars -> 4 alternating candles: Day1 00:00 (23h), Day1 23:00 (1h), Day2 00:00 (23h), Day2 23:00 (1h)
    const rawHourly = Array.from({ length: 48 }, (_, i) => ({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE_SPOT',
      productType: 'SPOT' as const,
      timeframe: '1h',
      openTimeMs: day1Start + i * 3_600_000,
      open: 45000 + i,
      high: 45010 + i,
      low: 44990 + i,
      close: 45005 + i,
      volume: 10,
      isComplete: true,
      source: 'binance_rest',
      updatedAtMs: day1Start + (i + 1) * 3_600_000,
    }));
    const desktop23h = resampleStoredCandles(rawHourly, '23h', tf23hMs, day2Start + 25 * 3_600_000, 0, 'UTC');
    expect(desktop23h.map((c) => c.openTimeMs)).toEqual([day1Start, day1H23, day2Start, day2H23]);
    expect(desktop23h.map((c) => c.volume)).toEqual([230, 10, 230, 10]);
    expect(desktop23h.every((c) => c.isComplete)).toBe(true);

    // 2. Desktop/Web countdown timer during 23h bar vs 1h remainder bar
    expect(
      formatCandleCloseCountdown('23h', day1Start, Date.UTC(2026, 11, 21, 12, 0, 0), {
        symbol: 'BTCUSDT',
        provider: 'BINANCE_SPOT',
      }),
    ).toBe('11:00:00');
    expect(
      formatCandleCloseCountdown('23h', day1H23, Date.UTC(2026, 11, 21, 23, 15, 0), {
        symbol: 'BTCUSDT',
        provider: 'BINANCE_SPOT',
      }),
    ).toBe('00:45:00');

    // 3. Cloudflare Worker Binance Spot 23h resampling produces the exact same 4 alternating candles
    const mockBinanceRows = rawHourly.map((c) => [
      c.openTimeMs,
      String(c.open),
      String(c.high),
      String(c.low),
      String(c.close),
      String(c.volume),
      c.openTimeMs + 3_599_999,
    ]);
    const mockFetch = vi.fn(async () => new Response(JSON.stringify(mockBinanceRows), { status: 200 }));
    const workerBars = await fetchCloudCandles(
      { provider: 'BINANCE_SPOT', symbol: 'BTCUSDT', timeframe: '23h', limit: 20, alignMode: 'mobile' },
      mockFetch,
    );
    expect(workerBars.map((c) => c.openTimeMs)).toEqual([day1Start, day1H23, day2Start, day2H23]);
    expect(workerBars.map((c) => c.volume)).toEqual([230, 10, 230, 10]);
  });
});
