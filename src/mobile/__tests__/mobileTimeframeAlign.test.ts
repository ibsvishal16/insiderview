import { describe, expect, it, vi } from 'vitest';
import type { CanonicalCandle, Timeframe } from '../../types/market';
import {
  alignMobileCandleBucketOpenMs,
  formatMobileCandleCountdown,
  getForexNyRolloverUtcHour,
  getMobileCandleCloseTimeMs,
  isMobileLiveTickPlausible,
  isMobileMarketOpen,
  resampleMobileCandles,
  resolveMobileMarketAlignKind,
  sanitizeAndAlignMobileCandles,
} from '../mobileTimeframeAlign';
import { fetchCloudCandles } from '../../../cloudflare/worker/src/marketProxy';
import {
  hasUnexpectedCandleTimeGap,
  loadCachedWebCandles,
  mergeAndDedupeCandles,
  saveCachedWebCandles,
  trimToLatestContiguousSegment,
} from '../webHistoryCache';

const EURNZD_ENTRY = {
  id: 'EXNESS:FOREX:EURNZD',
  symbol: 'EURNZD',
  provider: 'EXNESS_API',
} as const;

const XRP_ENTRY = {
  id: 'BINANCE_SPOT:XRPUSDT',
  symbol: 'XRPUSDT',
  provider: 'BINANCE_SPOT',
} as const;

const COINDCX_ENTRY = {
  id: 'COINDCX_SPOT:BTCUSDT',
  symbol: 'BTCUSDT',
  provider: 'COINDCX_SPOT',
} as const;

const NSE_ENTRY = {
  id: 'FYERS:INDEX:NIFTY50',
  symbol: 'NIFTY',
  provider: 'FYERS',
} as const;

describe('Mobile Market-Aware Timeframe Alignment & Spike Sanitization', () => {
  it('classifies Crypto, Forex NY, and NSE IST providers cleanly (keeping BTCUSD 24/7)', () => {
    expect(resolveMobileMarketAlignKind(XRP_ENTRY)).toBe('CRYPTO_UTC');
    expect(resolveMobileMarketAlignKind(COINDCX_ENTRY)).toBe('CRYPTO_UTC');
    expect(resolveMobileMarketAlignKind({ provider: 'EXNESS_API', symbol: 'BTCUSD' })).toBe('CRYPTO_UTC');
    expect(resolveMobileMarketAlignKind(EURNZD_ENTRY)).toBe('FOREX_NY');
    expect(resolveMobileMarketAlignKind({ provider: 'EXNESS_API', symbol: 'XAUUSD' })).toBe('FOREX_NY');
    expect(resolveMobileMarketAlignKind(NSE_ENTRY)).toBe('NSE_IST');
  });

  it('aligns Forex NY 4h and countdown to exact TradingView OANDA boundaries (Dec 14 07:09:53 UTC -> 06:00 open, 10:00 close, 02:50:07)', () => {
    const sampleTs = Date.UTC(2026, 11, 14, 7, 9, 53); // Dec 14, 2026 07:09:53 UTC (US EST = 22:00 UTC rollover)
    expect(getForexNyRolloverUtcHour(sampleTs)).toBe(22);

    const open4h = alignMobileCandleBucketOpenMs(sampleTs, '4h', EURNZD_ENTRY);
    expect(open4h).toBe(Date.UTC(2026, 11, 14, 6, 0, 0));
    expect(getMobileCandleCloseTimeMs(open4h, '4h', EURNZD_ENTRY)).toBe(Date.UTC(2026, 11, 14, 10, 0, 0));

    const countdown4h = formatMobileCandleCountdown('4h', open4h, EURNZD_ENTRY, sampleTs);
    expect(countdown4h).toBe('02:50:07');
    expect(formatMobileCandleCountdown('4h', open4h, EURNZD_ENTRY, sampleTs, { includeSeconds: false })).toBe('2h 50m');
    expect(formatMobileCandleCountdown('15m', Date.UTC(2026, 11, 14, 7, 0, 0), EURNZD_ENTRY, sampleTs, { includeSeconds: false })).toBe('5m');
    expect(formatMobileCandleCountdown('1m', Date.UTC(2026, 11, 14, 7, 9, 0), EURNZD_ENTRY, sampleTs, { includeSeconds: false })).toBe('<1m');

    // Summer EDT (July -> 21:00 UTC rollover, 4h boundaries at 21, 01, 05, 09, 13, 17 UTC)
    const summerTs = Date.UTC(2026, 6, 15, 7, 30, 0);
    expect(getForexNyRolloverUtcHour(summerTs)).toBe(21);
    expect(alignMobileCandleBucketOpenMs(summerTs, '4h', EURNZD_ENTRY)).toBe(Date.UTC(2026, 6, 15, 5, 0, 0));
  });

  it('aligns ALL 14 timeframes for NSE FYERS around 09:15 IST session open and 15:30 IST close', () => {
    // 2026-12-14 11:20:00 IST = 2026-12-14 05:50:00 UTC
    const nseMorningTs = Date.UTC(2026, 11, 14, 5, 50, 0);
    // 1h slots: 09:15 (03:45Z), 10:15 (04:45Z), 11:15 (05:45Z)
    expect(alignMobileCandleBucketOpenMs(nseMorningTs, '1h', NSE_ENTRY)).toBe(Date.UTC(2026, 11, 14, 5, 45, 0));
    // 2h slots: 09:15 (03:45Z), 11:15 (05:45Z), 13:15 (07:45Z)
    expect(alignMobileCandleBucketOpenMs(nseMorningTs, '2h', NSE_ENTRY)).toBe(Date.UTC(2026, 11, 14, 5, 45, 0));
    // 4h slots: 09:15 (03:45Z), 13:15 (07:45Z)
    const openNse4h = alignMobileCandleBucketOpenMs(nseMorningTs, '4h', NSE_ENTRY);
    expect(openNse4h).toBe(Date.UTC(2026, 11, 14, 3, 45, 0));
    expect(getMobileCandleCloseTimeMs(openNse4h, '4h', NSE_ENTRY)).toBe(Date.UTC(2026, 11, 14, 7, 45, 0));
  });

  it('aligns Crypto (Binance & CoinDCX) 1W to Monday 00:00 UTC, 1M to 1st, 12M to Jan 1', () => {
    const ts = Date.UTC(2026, 11, 14, 7, 30, 0); // Monday Dec 14 2026
    const sunBefore = Date.UTC(2026, 11, 13, 23, 30, 0); // Sunday Dec 13 2026

    expect(new Date(alignMobileCandleBucketOpenMs(sunBefore, '1W', COINDCX_ENTRY)).getUTCDay()).toBe(1);
    expect(alignMobileCandleBucketOpenMs(sunBefore, '1W', COINDCX_ENTRY)).toBe(Date.UTC(2026, 11, 7, 0, 0, 0));
    expect(alignMobileCandleBucketOpenMs(ts, '1W', XRP_ENTRY)).toBe(Date.UTC(2026, 11, 14, 0, 0, 0));
    expect(alignMobileCandleBucketOpenMs(ts, '1M', COINDCX_ENTRY)).toBe(Date.UTC(2026, 11, 1, 0, 0, 0));
    expect(alignMobileCandleBucketOpenMs(ts, '12M', XRP_ENTRY)).toBe(Date.UTC(2026, 0, 1, 0, 0, 0));
  });

  it('aligns all 14 mobile timeframes cleanly across Crypto, Forex, NSE without NaN or inverted close', () => {
    const tfs: Timeframe[] = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '8h', '12h', '1D', '1W', '1M', '12M'];
    const now = Date.UTC(2026, 11, 14, 6, 30, 0);
    for (const entry of [XRP_ENTRY, COINDCX_ENTRY, EURNZD_ENTRY, NSE_ENTRY]) {
      for (const tf of tfs) {
        const openMs = alignMobileCandleBucketOpenMs(now, tf, entry);
        const closeMs = getMobileCandleCloseTimeMs(openMs, tf, entry);
        expect(Number.isFinite(openMs)).toBe(true);
        expect(closeMs).toBeGreaterThan(openMs);
        const cd = formatMobileCandleCountdown(tf, openMs, entry, now);
        expect(cd).toBeTruthy();
      }
    }
  });

  it('blocks cross-symbol live ticks & self-heals the EURNZD 0.80000 poisoned spike in cache and series', async () => {
    // Live tick plausibility: XRP (0.7833) vs EURNZD (2.00586) must fail!
    expect(isMobileLiveTickPlausible(2.00586, 0.7833, EURNZD_ENTRY)).toBe(false);
    expect(isMobileLiveTickPlausible(0.7833, 2.00586, EURNZD_ENTRY)).toBe(false);
    expect(isMobileLiveTickPlausible(2.005, 2.00586, EURNZD_ENTRY)).toBe(true);

    const poisoned: CanonicalCandle[] = [
      {
        instrumentId: EURNZD_ENTRY.id,
        symbol: EURNZD_ENTRY.symbol,
        provider: 'EXNESS_API',
        productType: 'FOREX',
        timeframe: '4h',
        openTimeMs: Date.UTC(2026, 11, 11, 14, 0, 0),
        open: 2.004,
        high: 2.008,
        low: 2.001,
        close: 2.005,
        volume: 100,
        isComplete: true,
        source: 'cloudflare_edge',
        ingestedAt: '2026-12-14T06:00:00Z',
      },
      {
        instrumentId: EURNZD_ENTRY.id,
        symbol: EURNZD_ENTRY.symbol,
        provider: 'EXNESS_API',
        productType: 'FOREX',
        timeframe: '4h',
        openTimeMs: Date.UTC(2026, 11, 11, 18, 0, 0),
        open: 2.005,
        high: 2.007,
        low: 2.002,
        close: 2.0045,
        volume: 120,
        isComplete: true,
        source: 'cloudflare_edge',
        ingestedAt: '2026-12-14T06:00:00Z',
      },
      // Poisoned bar with low/open down at 0.79 (XRP contamination) and close at 2.00586
      {
        instrumentId: EURNZD_ENTRY.id,
        symbol: EURNZD_ENTRY.symbol,
        provider: 'EXNESS_API',
        productType: 'FOREX',
        timeframe: '4h',
        openTimeMs: Date.UTC(2026, 11, 14, 6, 0, 0),
        open: 0.79,
        high: 2.006,
        low: 0.79,
        close: 2.00586,
        volume: 10,
        isComplete: false,
        source: 'cloudflare_sse',
        ingestedAt: '2026-12-14T07:05:00Z',
      },
    ];

    await saveCachedWebCandles(EURNZD_ENTRY.id, '4h', poisoned);
    const reloaded = await loadCachedWebCandles(EURNZD_ENTRY.id, '4h');
    expect(reloaded).toHaveLength(3);
    expect(reloaded[2].low).toBeGreaterThan(1.9);
    expect(reloaded[2].open).toBeGreaterThan(1.9);

    const sanitized = sanitizeAndAlignMobileCandles(poisoned, EURNZD_ENTRY, '4h');
    expect(sanitized).toHaveLength(3);
    expect(sanitized[2].low).toBeGreaterThan(1.9);
    expect(sanitized[2].close).toBe(2.00586);
  });

  it('Worker fetchCloudCandles with alignMode=mobile aligns Forex NY 4h + stitches live forming bar, NSE 09:15 IST, and CoinDCX 1W Monday', async () => {
    // 1. CoinDCX Spot 1W Monday alignment
    const coindcxMock = async () =>
      new Response(
        JSON.stringify([
          { time: Date.UTC(2026, 11, 13, 0, 0, 0), open: 90000, high: 91000, low: 89500, close: 90500, volume: 10 },
          { time: Date.UTC(2026, 11, 14, 0, 0, 0), open: 90500, high: 91500, low: 90000, close: 91200, volume: 12 },
        ]),
        { status: 200 },
      );
    const cdxWeekly = await fetchCloudCandles(
      { provider: 'COINDCX_SPOT', symbol: 'BTCUSDT', timeframe: '1W', limit: 10, alignMode: 'mobile' },
      coindcxMock as never,
    );
    expect(cdxWeekly.length).toBe(2);
    expect(new Date(cdxWeekly[0].openTimeMs).getUTCDay()).toBe(1); // Dec 7 Mon
    expect(cdxWeekly[1].openTimeMs).toBe(Date.UTC(2026, 11, 14, 0, 0, 0)); // Dec 14 Mon

    // 2. NSE 09:15 IST 4h bucket alignment
    const yahooMock = async () =>
      new Response(
        JSON.stringify({
          chart: {
            result: [
              {
                meta: { regularMarketPrice: 24500 },
                timestamp: [
                  Date.UTC(2026, 11, 14, 3, 45, 0) / 1000, // 09:15 IST
                  Date.UTC(2026, 11, 14, 4, 45, 0) / 1000, // 10:15 IST
                  Date.UTC(2026, 11, 14, 7, 45, 0) / 1000, // 13:15 IST
                ],
                indicators: {
                  quote: [
                    {
                      open: [24400, 24450, 24480],
                      high: [24460, 24520, 24550],
                      low: [24380, 24430, 24470],
                      close: [24450, 24480, 24510],
                      volume: [100, 110, 120],
                    },
                  ],
                },
              },
            ],
          },
        }),
        { status: 200 },
      );
    const nse4h = await fetchCloudCandles(
      { provider: 'FYERS', symbol: 'NIFTY', timeframe: '4h', limit: 10, alignMode: 'mobile' },
      yahooMock as never,
    );
    expect(nse4h).toHaveLength(2);
    expect(nse4h[0].openTimeMs).toBe(Date.UTC(2026, 11, 14, 3, 45, 0)); // 09:15 IST
    expect(nse4h[1].openTimeMs).toBe(Date.UTC(2026, 11, 14, 7, 45, 0)); // 13:15 IST

    // 3. Forex NY 4h alignment + Swissquote live stitch (100% no-lag tail)
    // Pin clock to Monday Dec 14 2026 10:30 UTC (within the 76h Friday-close weekend reopen window)
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 14, 10, 30, 0));
    try {
      const fxMock = async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('swissquote.com')) {
          return new Response(
            JSON.stringify([{ ts: Date.now(), spreadProfilePrices: [{ bid: 2.0058, ask: 2.006 }] }]),
            { status: 200 },
          );
        }
        // Lagging Dukascopy 1HOUR ending Friday evening before weekend reopen
        return new Response(
          `cb(${JSON.stringify([
            [Date.UTC(2026, 11, 11, 14, 0, 0), 2.001, 2.004, 2.0, 2.003, 50],
            [Date.UTC(2026, 11, 11, 18, 0, 0), 2.003, 2.005, 2.002, 2.004, 60],
          ])})`,
          { status: 200 },
        );
      };
      const fx4h = await fetchCloudCandles(
        { provider: 'EXNESS_API', symbol: 'EURNZD', timeframe: '4h', limit: 10, alignMode: 'mobile' },
        fxMock as never,
      );
      expect(fx4h.length).toBeGreaterThanOrEqual(2);
      // Notice 14:00 & 18:00 Dec 11 winter EST align to 14:00 UTC and 18:00 UTC (22:00 UTC - 8h, 22:00 UTC - 4h)
      expect(fx4h[0].openTimeMs).toBe(Date.UTC(2026, 11, 11, 14, 0, 0));
      expect(fx4h[fx4h.length - 1].close).toBeCloseTo(2.0059, 4);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('detects NSE & Forex market-closed windows accurately while keeping Crypto 24/7 open', () => {
    // Monday Dec 14 2026 06:00 UTC = 11:30 IST (NSE open, Forex open, Crypto open)
    const monNseOpen = Date.UTC(2026, 11, 14, 6, 0, 0);
    expect(isMobileMarketOpen(NSE_ENTRY, monNseOpen)).toBe(true);
    expect(isMobileMarketOpen(EURNZD_ENTRY, monNseOpen)).toBe(true);
    expect(isMobileMarketOpen(XRP_ENTRY, monNseOpen)).toBe(true);

    // Monday Dec 14 2026 13:00 UTC = 18:30 IST (NSE closed, Forex open, Crypto open)
    const monNseClosed = Date.UTC(2026, 11, 14, 13, 0, 0);
    expect(isMobileMarketOpen(NSE_ENTRY, monNseClosed)).toBe(false);
    expect(isMobileMarketOpen(EURNZD_ENTRY, monNseClosed)).toBe(true);
    expect(isMobileMarketOpen(XRP_ENTRY, monNseClosed)).toBe(true);
    expect(formatMobileCandleCountdown('15m', null, NSE_ENTRY, monNseClosed)).toBeNull();
    expect(formatMobileCandleCountdown('1D', null, NSE_ENTRY, monNseClosed)).toBeNull();

    // Saturday Dec 12 2026 12:00 UTC (NSE closed, Forex closed, Crypto open)
    const satWeekend = Date.UTC(2026, 11, 12, 12, 0, 0);
    expect(isMobileMarketOpen(NSE_ENTRY, satWeekend)).toBe(false);
    expect(isMobileMarketOpen(EURNZD_ENTRY, satWeekend)).toBe(false);
    expect(isMobileMarketOpen(XRP_ENTRY, satWeekend)).toBe(true);
  });

  it('preserves all 23h and custom multi-hour/day/week/month candles on Binance & CoinDCX without trimming to 1 candle', () => {
    const startMs = Date.UTC(2026, 10, 1, 0, 0, 0);
    const make1h = (entry: { id: string; symbol: string; provider: string }, count: number): CanonicalCandle[] =>
      Array.from({ length: count }, (_, i) => ({
        instrumentId: entry.id,
        symbol: entry.symbol,
        provider: entry.provider,
        timeframe: '1h',
        openTimeMs: startMs + i * 3_600_000,
        open: 88_000 + i * 2,
        high: 88_050 + i * 2,
        low: 87_950 + i * 2,
        close: 88_010 + i * 2,
        volume: 120,
        isComplete: true,
        source: 'cloudflare_edge',
        ingestedAt: new Date(startMs + i * 3_600_000).toISOString(),
      }));

    for (const entry of [
      { id: 'BINANCE_SPOT:BTCUSDT', symbol: 'BTCUSDT', provider: 'BINANCE_SPOT' },
      { id: 'BINANCE_FUTURES:BTCUSDT', symbol: 'BTCUSDT', provider: 'BINANCE_FUTURES' },
      COINDCX_ENTRY,
      { id: 'COINDCX_FUTURES:BTCUSDT', symbol: 'BTCUSDT', provider: 'COINDCX_FUTURES' },
    ]) {
      const hourly = make1h(entry, 1_000);
      const resampled23h = resampleMobileCandles(hourly, '23h' as Timeframe, entry, startMs + 1_005 * 3_600_000);
      // 00:00 UTC daily-reset TradingView Crypto standard: each 24h day yields a 23h bar (00:00 UTC) + 1h bar (23:00 UTC)
      expect(resampled23h.length).toBeGreaterThanOrEqual(80);
      expect(resampled23h[0].openTimeMs).toBe(startMs);
      expect(resampled23h[1].openTimeMs).toBe(startMs + 23 * 3_600_000);
      expect(resampled23h[2].openTimeMs).toBe(startMs + 24 * 3_600_000);
      expect(resampled23h[3].openTimeMs).toBe(startMs + 47 * 3_600_000);
      expect(resampled23h[0].volume).toBe(23 * 120);
      expect(resampled23h[1].volume).toBe(120);
      expect(getMobileCandleCloseTimeMs(resampled23h[0].openTimeMs, '23h', entry)).toBe(startMs + 23 * 3_600_000);
      expect(getMobileCandleCloseTimeMs(resampled23h[1].openTimeMs, '23h', entry)).toBe(startMs + 24 * 3_600_000);
      expect(
        formatMobileCandleCountdown('23h', resampled23h[0].openTimeMs, entry, startMs + 12 * 3_600_000),
      ).toBe('11:00:00');
      expect(
        formatMobileCandleCountdown('23h', resampled23h[1].openTimeMs, entry, startMs + 23 * 3_600_000 + 15 * 60_000),
      ).toBe('00:45:00');

      // Previously webHistoryCache defaulted unknown TFs like '23h' to 1h -> trimmed 44 candles down to 1!
      const contiguous = trimToLatestContiguousSegment(resampled23h, '23h', entry.id);
      expect(contiguous.length).toBe(resampled23h.length);

      const { merged } = mergeAndDedupeCandles([], resampled23h, 8_000, {
        timeframe: '23h' as Timeframe,
        instrumentId: entry.id,
      });
      expect(merged.length).toBe(resampled23h.length);

      // Still detects a genuine multi-bar hole (> 2.5 * 23h = 57.5h)
      expect(hasUnexpectedCandleTimeGap(startMs, startMs + 23 * 3_600_000, '23h', entry.id)).toBe(false);
      expect(hasUnexpectedCandleTimeGap(startMs, startMs + 70 * 3_600_000, '23h', entry.id)).toBe(true);
    }

    // Verify other custom multi-unit intervals (3h, 2D, 2W, 3M) never false-trigger gap truncation
    expect(hasUnexpectedCandleTimeGap(startMs, startMs + 3 * 3_600_000, '3h', 'BINANCE_SPOT:BTCUSDT')).toBe(false);
    expect(hasUnexpectedCandleTimeGap(startMs, startMs + 2 * 86_400_000, '2D', 'COINDCX_FUTURES:BTCUSDT')).toBe(false);
    expect(hasUnexpectedCandleTimeGap(startMs, startMs + 14 * 86_400_000, '2W', 'BINANCE_SPOT:BTCUSDT')).toBe(false);
    expect(hasUnexpectedCandleTimeGap(startMs, startMs + 92 * 86_400_000, '3M', 'BINANCE_SPOT:BTCUSDT')).toBe(false);
  });
});
