// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  fetchCloudCandles,
  fetchCloudQuote,
  resetCloudUpstreamCooldowns,
} from '../../cloudflare/worker/src/marketProxy';
import { ExnessRestAdapter } from '../../electron/feeds/exness-rest-adapter';
import {
  alignTimeframeBucketOpenMs,
  computeTimeframeBucketCloseMs,
  normalizeTimeframeAlias,
} from '../../electron/feeds/timeframe-utils';
import type { StoredCandle } from '../../electron/storage/types';
import { CandlestickChartController } from '../chart-engine/CandlestickChartController';
import { CandlestickSeries, createChart } from '../tv-engine';
import type { CanonicalCandle } from '../types/market';
import { mergeCandlePreservingRange } from '../utils/candle-merge';

function makeCanvas2dMock(): CanvasRenderingContext2D {
  return {
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    fill: vi.fn(),
    arc: vi.fn(),
    setLineDash: vi.fn(),
    fillText: vi.fn(),
    drawImage: vi.fn(),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    measureText: vi.fn((text: string) => ({ width: text.length * 7 })),
    canvas: { width: 1000, height: 600 },
  } as unknown as CanvasRenderingContext2D;
}

function makeCanonicalCandle(
  openTimeMs: number,
  ohlc: [number, number, number, number],
  overrides: Partial<CanonicalCandle> = {},
): CanonicalCandle {
  return {
    instrumentId: 'EXNESS:FOREX:USOIL',
    symbol: 'USOIL',
    provider: 'EXNESS_API',
    productType: 'FOREX',
    timeframe: '1D',
    openTimeMs,
    open: ohlc[0],
    high: ohlc[1],
    low: ohlc[2],
    close: ohlc[3],
    volume: 100,
    isComplete: true,
    source: 'cloudflare_edge',
    ingestedAt: new Date(openTimeMs).toISOString(),
    ...overrides,
  };
}

describe('USOIL & Candlestick Engine Deep Audit Regressions', () => {
  afterEach(() => {
    resetCloudUpstreamCooldowns();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('prevents infinite fetchCloudQuote <-> fetchCloudCandles recursion when USOIL TICK fails and falls back cleanly', async () => {
    vi.useFakeTimers();
    const nowMs = Date.UTC(2026, 11, 22, 16, 30, 0);
    vi.setSystemTime(nowMs);

    // Case 1: TICK returns empty/503, 1MIN succeeds -> must invoke TICK once & 1MIN once (NO recursion!)
    let tickCalls = 0;
    let minCalls = 0;
    const mockFetch1mFallback = async (url: string) => {
      const u = new URL(url);
      if (u.hostname === 'freeserv.dukascopy.com') {
        const iv = u.searchParams.get('interval');
        if (iv === 'TICK') {
          tickCalls += 1;
          return new Response('cb([]);', { status: 200 });
        }
        if (iv === '1MIN') {
          minCalls += 1;
          return new Response(
            `cb([[${Date.UTC(2026, 11, 22, 16, 29, 0)}, 84.10, 84.55, 84.05, 84.51, 12.5]]);`,
            { status: 200 },
          );
        }
      }
      return new Response('not found', { status: 404 });
    };

    const q1 = await fetchCloudQuote({ provider: 'EXNESS_API', symbol: 'USOIL' }, mockFetch1mFallback as never);
    expect(q1.ok).toBe(true);
    expect(q1.price).toBe(84.51);
    expect(tickCalls).toBe(1);
    expect(minCalls).toBe(1);

    // Case 2: Dukascopy TICK returns HTTP 429 -> skips 1MIN during cooldown & falls back gracefully to Yahoo WTI Futures (CL=F)
    let yahooCalls = 0;
    const mockFetchYahooFallback = async (url: string) => {
      const u = new URL(url);
      if (u.hostname === 'freeserv.dukascopy.com') {
        return new Response('Too Many Requests', { status: 429 });
      }
      if (u.hostname.includes('yahoo.com') && u.pathname.includes('CL%3DF')) {
        yahooCalls += 1;
        return new Response(
          JSON.stringify({
            chart: {
              result: [
                {
                  meta: { regularMarketPrice: 84.62, regularMarketTime: Math.floor(nowMs / 1000) },
                  timestamp: [Math.floor(nowMs / 1000)],
                  indicators: { quote: [{ open: [84.2], high: [84.7], low: [84.1], close: [84.62], volume: [500] }] },
                },
              ],
            },
          }),
          { status: 200 },
        );
      }
      return new Response('not found', { status: 404 });
    };

    const q2 = await fetchCloudQuote({ provider: 'EXNESS_API', symbol: 'USOIL' }, mockFetchYahooFallback as never);
    expect(q2.ok).toBe(true);
    expect(q2.price).toBe(84.62);
    expect(yahooCalls).toBe(1);
  });

  it('marks historical USOIL daily-open 4h bars (3 hourly bars due to 1h CME break) as isComplete: true', async () => {
    vi.useFakeTimers();
    // Tue Dec 22, 2026 04:15 UTC (EST rollover = 22:00 UTC)
    // First 4h bar of the day: 22:00 UTC -> 02:00 UTC, with CME maintenance halt 22:00-23:00 UTC
    // so only 3 hourly bars exist (23:00, 00:00, 01:00). Next 4h bar (02:00 -> 06:00) is forming!
    const nowMs = Date.UTC(2026, 11, 22, 4, 15, 0);
    vi.setSystemTime(nowMs);

    const duka1h = [
      [Date.UTC(2026, 11, 21, 23, 0, 0), 82.0, 82.5, 81.8, 82.3, 10],
      [Date.UTC(2026, 11, 22, 0, 0, 0), 82.3, 82.8, 82.1, 82.6, 12],
      [Date.UTC(2026, 11, 22, 1, 0, 0), 82.6, 83.0, 82.4, 82.9, 14],
      [Date.UTC(2026, 11, 22, 2, 0, 0), 82.9, 83.4, 82.7, 83.2, 15],
      [Date.UTC(2026, 11, 22, 3, 0, 0), 83.2, 83.7, 83.0, 83.5, 16],
    ];

    const mockFetch = async (url: string) => {
      const u = new URL(url);
      if (u.hostname === 'freeserv.dukascopy.com') {
        const iv = u.searchParams.get('interval');
        if (iv === '1HOUR') return new Response(`cb(${JSON.stringify(duka1h)});`, { status: 200 });
        if (iv === '1MIN') {
          return new Response(
            `cb([[${Date.UTC(2026, 11, 22, 4, 14, 0)}, 83.5, 83.8, 83.4, 83.7, 2]]);`,
            { status: 200 },
          );
        }
        if (iv === 'TICK') {
          return new Response(`cb([[${nowMs}, 83.69, 83.73, 1, 1]]);`, { status: 200 });
        }
      }
      return new Response('[]', { status: 404 });
    };

    const bars4h = await fetchCloudCandles(
      { provider: 'EXNESS_API', symbol: 'USOIL', timeframe: '4h', limit: 10 },
      mockFetch as never,
    );
    expect(bars4h.length).toBe(2);
    expect(bars4h[0].openTimeMs).toBe(Date.UTC(2026, 11, 21, 22, 0, 0));
    expect(bars4h[0].isComplete).toBe(true);
    expect(bars4h[1].openTimeMs).toBe(Date.UTC(2026, 11, 22, 2, 0, 0));
    expect(bars4h[1].isComplete).toBe(false);
  });

  it('normalizes lowercase and Dukascopy timeframe aliases for exact FOREX_NY daily and calendar-month close times', () => {
    expect(normalizeTimeframeAlias('1d')).toBe('1D');
    expect(normalizeTimeframeAlias('1DAY')).toBe('1D');
    expect(normalizeTimeframeAlias('1WEEK')).toBe('1W');
    expect(normalizeTimeframeAlias('1MONTH')).toBe('1M');
    expect(normalizeTimeframeAlias('1HOUR')).toBe('1h');
    expect(normalizeTimeframeAlias('15MIN')).toBe('15m');

    // Dec 22, 2026 (EST winter): FOREX_NY 1D closes at 22:00 UTC - 1ms regardless of '1D' / '1d' / '1DAY'
    const dec22Mid = Date.UTC(2026, 11, 22, 0, 0, 0);
    const expectedDec22Close = Date.UTC(2026, 11, 22, 22, 0, 0) - 1;
    expect(computeTimeframeBucketCloseMs(dec22Mid, '1D', 86_400_000, 'FOREX_NY')).toBe(expectedDec22Close);
    expect(computeTimeframeBucketCloseMs(dec22Mid, '1d', 86_400_000, 'FOREX_NY')).toBe(expectedDec22Close);
    expect(computeTimeframeBucketCloseMs(dec22Mid, '1DAY', 86_400_000, 'FOREX_NY')).toBe(expectedDec22Close);

    // Feb 2026 (28 days): '1MONTH' closes at Mar 1 00:00 UTC - 1ms (not 30 days later!)
    const feb1 = Date.UTC(2026, 1, 1, 0, 0, 0);
    expect(computeTimeframeBucketCloseMs(feb1, '1MONTH', 2_592_000_000, 'FOREX_NY')).toBe(
      Date.UTC(2026, 2, 1, 0, 0, 0) - 1,
    );
    expect(alignTimeframeBucketOpenMs(Date.UTC(2026, 1, 18, 12, 0, 0), '1MONTH', 2_592_000_000, 0, 'FOREX_NY')).toBe(
      feb1,
    );
  });

  it('ticks Desktop USOIL via lightweight Dukascopy interval=TICK BBO with real spread and rejects 0-spread rows', async () => {
    vi.useFakeTimers();
    const nowMs = Date.UTC(2026, 11, 22, 15, 20, 0);
    vi.setSystemTime(nowMs);

    const seedDaily: StoredCandle[] = [
      {
        instrumentId: 'EXNESS:FOREX:USOIL',
        symbol: 'USOIL',
        provider: 'EXNESS_API',
        productType: 'FOREX',
        timeframe: '1D',
        openTimeMs: Date.UTC(2026, 11, 22, 0, 0, 0),
        open: 81.73,
        high: 84.6,
        low: 81.16,
        close: 84.4,
        volume: 15.19,
        tradeCount: 0,
        isComplete: false,
        source: 'dukascopy_ecn',
        updatedAtMs: nowMs - 10_000,
      },
    ];

    let tickCallCount = 0;
    const adapter = new ExnessRestAdapter({
      minPollIntervalMs: 0,
      fetchFn: (async (url: string) => {
        const u = new URL(url);
        if (u.searchParams.get('interval') === 'TICK' && u.searchParams.get('instrument') === 'LIGHT.CMD/USD') {
          tickCallCount += 1;
          return new Response(`cb([[${nowMs}, 84.98, 85.04, 1.5, 2.0]]);`, { status: 200 });
        }
        return new Response('[]', { status: 404 });
      }) as never,
    });

    const ticked = await adapter.tickCandleWithSwissquote('EXNESS:FOREX:USOIL', '1D', seedDaily);
    expect(tickCallCount).toBe(1);
    expect(ticked).not.toBeNull();
    expect(ticked![0].close).toBe(85.01);
    expect(ticked![0].high).toBe(85.01);

    const book = await adapter.fetchOrderBook({ instrumentId: 'EXNESS:FOREX:USOIL', symbol: 'USOIL' });
    expect(book.bestBid).toBe(84.98);
    expect(book.bestAsk).toBe(85.04);
    expect(book.spread).toBeCloseTo(0.06, 5);

    // Reject fabricated 0-spread rows (bid === ask)
    const zeroSpreadAdapter = new ExnessRestAdapter({
      minPollIntervalMs: 0,
      fetchFn: (async () => new Response(`cb([[${nowMs}, 85.0, 85.0, 1, 1]]);`, { status: 200 })) as never,
    });
    const rejected = await zeroSpreadAdapter.tickCandleWithSwissquote('EXNESS:FOREX:USOIL', '1D', seedDaily);
    expect(rejected).toBeNull();
  });

  it('keeps TimeScale plotWidth synchronized immediately when price-axis width changes across symbols', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => makeCanvas2dMock() as never);
    const container = document.createElement('div');
    Object.defineProperty(container, 'clientWidth', { value: 900, configurable: true });
    Object.defineProperty(container, 'clientHeight', { value: 500, configurable: true });
    document.body.appendChild(container);

    const chart = createChart(container, { width: 900, height: 500 });
    const series = chart.addSeries(CandlestickSeries, {
      priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
    });

    const t0 = Math.floor(Date.UTC(2026, 11, 1) / 1000);
    // Start with 2-digit USOIL prices (~84.50)
    series.setData([
      { time: t0, open: 82.0, high: 85.0, low: 81.0, close: 84.5 },
      { time: t0 + 86400, open: 84.5, high: 86.0, low: 83.5, close: 85.2 },
    ]);
    const narrowPlotW = chart.timeScale().width();
    const narrowRightW = chart.priceScale('right').width();
    expect(narrowPlotW + narrowRightW).toBe(900);

    // Switch to wide 7-digit price (~1250000.00) -> right price axis widens & timeScale.width() shrinks immediately!
    series.setData([
      { time: t0, open: 1200000.0, high: 1260000.0, low: 1190000.0, close: 1250000.0 },
      { time: t0 + 86400, open: 1250000.0, high: 1280000.0, low: 1240000.0, close: 1275000.0 },
    ]);
    const widePlotW = chart.timeScale().width();
    const wideRightW = chart.priceScale('right').width();
    expect(wideRightW).toBeGreaterThan(narrowRightW);
    expect(widePlotW + wideRightW).toBe(900);

    chart.remove();
    container.remove();
  });

  it('advances live-edge viewport when new right-tail candles arrive on setCandles so live candle never clips behind price axis', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => makeCanvas2dMock() as never);
    const container = document.createElement('div');
    Object.defineProperty(container, 'clientWidth', { value: 1000, configurable: true });
    Object.defineProperty(container, 'clientHeight', { value: 500, configurable: true });
    document.body.appendChild(container);

    const ctrl = new CandlestickChartController({ container, pricePrecision: 2, pipSize: 0.01 });
    const startMs = Date.UTC(2026, 4, 18, 0, 0, 0);

    // Initial stale cached slice: 140 bars
    const cached140: CanonicalCandle[] = [];
    for (let i = 0; i < 140; i += 1) {
      const px = 80 + Math.sin(i * 0.1) * 4;
      cached140.push(makeCanonicalCandle(startMs + i * 86_400_000, [px, px + 1, px - 1, px + 0.5]));
    }
    ctrl.setCandles(cached140, { pricePrecision: 2, pipSize: 0.01 });
    const rangeBefore = ctrl.getVisibleLogicalRange();
    expect(rangeBefore).not.toBeNull();
    expect(rangeBefore!.to).toBeGreaterThanOrEqual(139);

    // Network refresh returns 15 new daily bars appended at the right tail (155 total)
    const fresh155 = [...cached140];
    for (let i = 140; i < 155; i += 1) {
      const px = 82 + (i - 140) * 0.2;
      fresh155.push(
        makeCanonicalCandle(startMs + i * 86_400_000, [px, px + 1.2, px - 0.8, px + 0.6], {
          isComplete: i < 154,
        }),
      );
    }
    ctrl.setCandles(fresh155, { pricePrecision: 2, pipSize: 0.01 });
    const rangeAfter = ctrl.getVisibleLogicalRange();
    expect(rangeAfter).not.toBeNull();
    // Latest live candle (index 154) MUST remain strictly visible inside the plot with right margin!
    expect(rangeAfter!.to).toBeGreaterThan(154 + 5);

    ctrl.destroy();
    container.remove();
  });

  it('enforces OHLC high/low envelope integrity in mergeCandlePreservingRange', () => {
    const prev = makeCanonicalCandle(Date.UTC(2026, 11, 22, 0, 0, 0), [81.73, 84.5, 81.16, 84.4], {
      isComplete: false,
      source: 'cloudflare_edge',
    });
    // Simulate incoming tick whose close exceeds prev.high while high was equal to incoming.open
    const incoming = makeCanonicalCandle(Date.UTC(2026, 11, 22, 0, 0, 0), [85.2, 85.2, 84.9, 85.1], {
      isComplete: false,
      source: 'DUKASCOPY_ECN',
    });
    const merged = mergeCandlePreservingRange(prev, incoming);
    expect(merged.open).toBe(81.73);
    expect(merged.close).toBe(85.1);
    expect(merged.high).toBeGreaterThanOrEqual(Math.max(merged.open, merged.close));
    expect(merged.low).toBeLessThanOrEqual(Math.min(merged.open, merged.close));
  });
});
