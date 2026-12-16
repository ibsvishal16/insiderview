import { describe, expect, it, vi } from 'vitest';
import type { CanonicalCandle, PriceAlertItem, Timeframe } from '../../types/market';
import { computeIndicatorSeries } from '../../chart-engine/indicators';
import { CandlestickChartController } from '../../chart-engine/CandlestickChartController';
import { checkConditionTriggered } from '../../utils/alertEngine';
import {
  alignMobileCandleBucketOpenMs,
  isMobileLiveTickPlausible,
  sanitizeAndAlignMobileCandles,
} from '../mobileTimeframeAlign';
import { sanitizeCachedCandlesForSeries } from '../webHistoryCache';
import { filterAndSortWatchlistSymbols } from '../MobileScreens';
import type { MobileSymbolEntry, WatchlistQuoteItem } from '../mobileMarketFeed';
import {
  evaluateMobilePositionLive,
  type MobilePaperPositionLike,
} from '../../services/trading/MobilePaperBrokerEngine';
import {
  computeDefaultOrderPlan,
  estimateProjectedOrderPnl,
  getMobileSymbolOrderSizing,
} from '../MobileOrderLinesOverlay';
import {
  __resetMobileTelemetryForTests,
  flushMobileTelemetry,
  getMobileTelemetrySnapshot,
  initMobileTelemetry,
  recordTelemetryError,
  scrubTelemetryText,
} from '../mobileTelemetry';

const ALL_TIMEFRAMES: readonly Timeframe[] = [
  '1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '8h', '12h', '1D', '1W', '1M', '12M',
];

function generateCandles(count: number, startMs = Date.UTC(2024, 0, 1, 0, 0, 0)): CanonicalCandle[] {
  const out: CanonicalCandle[] = [];
  let px = 42_000;
  for (let i = 0; i < count; i += 1) {
    const drift = ((i % 7) - 3) * 18;
    const close = Math.max(1_000, px + drift);
    out.push({
      instrumentId: 'BINANCE_SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE_SPOT',
      productType: 'SPOT',
      timeframe: '15m',
      openTimeMs: startMs + i * 900_000,
      open: px,
      high: Math.max(px, close) + 25,
      low: Math.min(px, close) - 25,
      close,
      volume: 120 + (i % 50) * 4,
      isComplete: i < count - 1,
      source: 'bench',
      ingestedAt: '2026-12-14T00:00:00.000Z',
    });
    px = close;
  }
  return out;
}

describe('Mobile Performance & Throughput Benchmarks', () => {
  it('Benchmark 1: 1,000 live intra-bar candle ticks on 5,000-bar dataset + skipIndicatorSync', () => {
    const bars = generateCandles(5_000);
    const emaCfg = {
      id: 'ind_ema_bench',
      typeId: 'ema' as const,
      name: 'EMA 20',
      enabled: true,
      params: { period: 20 },
      color: '#38BDF8',
    };

    // Baseline cost if recomputing indicator across 5,000 bars on every interpolated animation frame
    const tFullStart = performance.now();
    for (let i = 0; i < 120; i += 1) {
      bars[4_999] = { ...bars[4_999], close: bars[4_999].close + ((i % 3) - 1) * 2 };
      computeIndicatorSeries(bars, emaCfg);
    }
    const full120Ms = performance.now() - tFullStart;

    // Optimized controller tail lookup + { skipIndicatorSync: true } for 1,000 ticks
    const host = document.createElement('div');
    Object.defineProperty(host, 'clientWidth', { value: 390, configurable: true });
    Object.defineProperty(host, 'clientHeight', { value: 640, configurable: true });
    const ctrl = new CandlestickChartController({
      container: host,
      chartType: 'candlestick',
      appTheme: 'dark',
      pricePrecision: 2,
      pipSize: 0.01,
    });
    ctrl.setCandles(bars, { pricePrecision: 2, pipSize: 0.01 });
    ctrl.setIndicators([emaCfg], 'BINANCE_SPOT');

    const t0 = performance.now();
    const baseTail = { ...bars[bars.length - 1] };
    for (let i = 0; i < 1_000; i += 1) {
      baseTail.close += i % 2 === 0 ? 1.5 : -1.2;
      baseTail.high = Math.max(baseTail.high, baseTail.close);
      baseTail.low = Math.min(baseTail.low, baseTail.close);
      ctrl.updateCandle(baseTail, { skipIndicatorSync: i % 10 !== 0 });
    }
    const elapsedMs = performance.now() - t0;
    ctrl.destroy();

    const perTickUs = (elapsedMs * 1000) / 1_000;
    console.log(
      `[BENCH] 1,000 live ticks (5k bars, O(1) tail + skipIndicatorSync): ${elapsedMs.toFixed(2)} ms (${perTickUs.toFixed(1)} us/tick) | full-recompute 120 frames ref: ${full120Ms.toFixed(2)} ms`,
    );
    expect(elapsedMs).toBeLessThan(1_500);
  });

  it('Benchmark 2: 10,000 timeframe alignments across 14 timeframes x 3 market calendars', () => {
    const entries = [
      { id: 'BINANCE_SPOT:BTCUSDT', symbol: 'BTCUSDT', provider: 'BINANCE_SPOT' },
      { id: 'EXNESS:FOREX:EURNZD', symbol: 'EURNZD', provider: 'EXNESS_API' },
      { id: 'FYERS:INDEX:NIFTY50', symbol: 'NIFTY', provider: 'FYERS' },
    ] as const;
    const baseTs = Date.UTC(2026, 6, 15, 7, 37, 19);

    const t0 = performance.now();
    let acc = 0;
    for (let i = 0; i < 10_000; i += 1) {
      const tf = ALL_TIMEFRAMES[i % ALL_TIMEFRAMES.length];
      const entry = entries[i % entries.length];
      acc += alignMobileCandleBucketOpenMs(baseTs + i * 61_000, tf, entry);
    }
    const elapsedMs = performance.now() - t0;
    expect(acc).toBeGreaterThan(0);
    console.log(
      `[BENCH] 10,000 TF alignments (14 TFs x 3 calendars): ${elapsedMs.toFixed(2)} ms (${Math.round(10_000 / Math.max(0.0001, elapsedMs / 1000)).toLocaleString('en-US')} ops/s)`,
    );
    expect(elapsedMs).toBeLessThan(600);
  });

  it('Benchmark 3: 5,000-bar multi-year candle sanitizeAndAlignMobileCandles', () => {
    const bars = generateCandles(5_000);
    const entry = { id: 'BINANCE_SPOT:BTCUSDT', symbol: 'BTCUSDT', provider: 'BINANCE_SPOT' };

    const t0 = performance.now();
    const cleaned = sanitizeAndAlignMobileCandles(bars, entry, '15m');
    const elapsedMs = performance.now() - t0;

    expect(cleaned.length).toBeGreaterThan(4_900);
    console.log(`[BENCH] 5,000-bar candle sanitizer: ${elapsedMs.toFixed(2)} ms`);
    expect(elapsedMs).toBeLessThan(400);
  });

  it('Benchmark 4: 2,500-symbol Watchlist / Scanner filter & sort pass', () => {
    const symbols: MobileSymbolEntry[] = [];
    const quotes: Record<string, WatchlistQuoteItem> = {};
    const providers = ['BINANCE_SPOT', 'COINDCX_SPOT', 'EXNESS_API', 'FYERS'] as const;
    const cats = ['CRYPTO', 'CRYPTO', 'FOREX', 'INDIAN'] as const;
    for (let i = 0; i < 2_500; i += 1) {
      const id = `SYM:ID:${i}`;
      symbols.push({
        id,
        symbol: i % 12 === 0 ? `USDPAIR${i}` : `ASSET${i}`,
        displayName: `Asset Pair ${i}`,
        provider: providers[i % providers.length],
        productType: 'SPOT',
        category: cats[i % cats.length],
        pricePrecision: 2,
        pipSize: 0.01,
      });
      quotes[id] = {
        price: 100 + (i % 500),
        bid: null,
        ask: null,
        changePct: ((i % 21) - 10) * 0.45,
      };
    }

    const favs = new Set<string>(['SYM:ID:5', 'SYM:ID:42']);
    const t0 = performance.now();
    const res = filterAndSortWatchlistSymbols(
      symbols,
      quotes,
      favs,
      'ALL',
      'USD',
      'gainers',
    );
    const elapsedMs = performance.now() - t0;

    expect(res.length).toBeGreaterThan(100);
    console.log(`[BENCH] 2,500-symbol Watchlist filter + sort: ${elapsedMs.toFixed(2)} ms (${res.length} matches)`);
    expect(elapsedMs).toBeLessThan(200);
  });

  it('Benchmark 5: 50 active price alerts evaluated across 500 live ticks', () => {
    const alerts: PriceAlertItem[] = [];
    for (let i = 0; i < 50; i += 1) {
      alerts.push({
        id: `al_${i}`,
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        displayName: 'BTC/USDT',
        targetPrice: 50_000 + i * 15,
        condition: i % 2 === 0 ? 'crossing_up' : 'crossing_down',
        triggerMode: 'once',
        sourceKind: 'price',
        status: 'ACTIVE',
        playSound: false,
        showToast: false,
        createdAtMs: 1_700_000_000_000,
      });
    }

    const t0 = performance.now();
    let prev = 49_950;
    let triggers = 0;
    for (let tick = 0; tick < 500; tick += 1) {
      const curr = 49_950 + tick * 2;
      for (const al of alerts) {
        if (checkConditionTriggered(al.condition, prev, curr, al.targetPrice)) {
          triggers += 1;
        }
      }
      prev = curr;
    }
    const elapsedMs = performance.now() - t0;
    expect(triggers).toBeGreaterThan(0);
    console.log(`[BENCH] 50 alerts x 500 live ticks (25,000 evaluations): ${elapsedMs.toFixed(2)} ms`);
    expect(elapsedMs).toBeLessThan(150);
  });

  it('Benchmark 6: 120-strike Option Chain live slicing, ATM detection & PCR/Greeks pass', () => {
    const spot = 25_420;
    const strikes = Array.from({ length: 120 }, (_, i) => {
      const strike = 22_500 + i * 50;
      const dist = Math.abs(strike - spot);
      const callOi = Math.max(10_000, Math.round(900_000 - dist * 180));
      const putOi = Math.max(10_000, Math.round(850_000 - dist * 165));
      return {
        strike,
        call: { ltp: Math.max(1.5, spot - strike + 120), oi: callOi, iv: 14.2 + (i % 7) * 0.4, delta: 0.5 },
        put: { ltp: Math.max(1.5, strike - spot + 110), oi: putOi, iv: 15.1 + (i % 6) * 0.35, delta: -0.5 },
      };
    });

    const t0 = performance.now();
    let checksum = 0;
    for (let iter = 0; iter < 50; iter += 1) {
      let atmIdx = 0;
      let bestDist = Infinity;
      for (let i = 0; i < strikes.length; i += 1) {
        const d = Math.abs(strikes[i].strike - spot);
        if (d < bestDist) {
          bestDist = d;
          atmIdx = i;
        }
      }
      const win = strikes.slice(Math.max(0, atmIdx - 15), Math.min(strikes.length, atmIdx + 16));
      let callTotal = 0;
      let putTotal = 0;
      for (const r of win) {
        callTotal += r.call.oi;
        putTotal += r.put.oi;
        checksum += r.put.oi / Math.max(1, r.call.oi);
      }
      checksum += putTotal / Math.max(1, callTotal);
    }
    const elapsedMs = performance.now() - t0;
    expect(checksum).toBeGreaterThan(0);
    console.log(`[BENCH] 50x 120-strike Option Chain ATM slice + PCR pass: ${elapsedMs.toFixed(2)} ms`);
    expect(elapsedMs).toBeLessThan(50);
  });

  it('Benchmark 7: 1,000 Real-Broker P&L + Black-Scholes Theta Decay evaluations across 4 accounts', () => {
    const nowMs = Date.UTC(2026, 11, 16, 6, 0, 0);
    const expiryMs = Date.UTC(2026, 11, 18, 10, 0, 0);
    const positions: MobilePaperPositionLike[] = [
      {
        id: 'bench_pos_nse',
        accountId: 'nse_inr',
        currency: 'INR',
        instrumentId: 'NSE_OPT:NIFTY:2026-12-18:25400:CE',
        symbol: 'NIFTY 25400 CE',
        side: 'LONG',
        qty: 150,
        lots: 2,
        lotSize: 75,
        entryPrice: 185.5,
        openedAtMs: nowMs - 3_600_000,
        optionMeta: {
          provider: 'NSE',
          underlying: 'NIFTY',
          expiry: '2026-12-18',
          strike: 25_400,
          side: 'CALL',
          lotSize: 75,
          ltp: 185.5,
          iv: 16.5,
          delta: 0.52,
          theta: -18.4,
          entrySpotPrice: 25_410,
          expiryMs,
        },
      },
      {
        id: 'bench_pos_cdx',
        accountId: 'coindcx_usd',
        currency: 'INR',
        instrumentId: 'COINDCX_OPT:BTC:2026-12-18:95000:PE',
        symbol: 'BTC 95000 PE',
        side: 'SHORT',
        qty: 2,
        lots: 2,
        lotSize: 1,
        entryPrice: 1_240,
        openedAtMs: nowMs - 7_200_000,
        optionMeta: {
          provider: 'COINDCX',
          underlying: 'BTC',
          expiry: '2026-12-18',
          strike: 95_000,
          side: 'PUT',
          lotSize: 1,
          ltp: 1_240,
          iv: 54,
          delta: -0.41,
          theta: -42,
          entrySpotPrice: 96_200,
          expiryMs,
        },
      },
      {
        id: 'bench_pos_exn',
        accountId: 'exness_usd',
        currency: 'USD',
        instrumentId: 'EXNESS:FOREX:EURUSD',
        symbol: 'EURUSD',
        side: 'LONG',
        qty: 0.2,
        entryPrice: 1.0842,
        openedAtMs: nowMs - 1_800_000,
      },
      {
        id: 'bench_pos_bin',
        accountId: 'binance_usd',
        currency: 'USD',
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        side: 'LONG',
        qty: 0.05,
        entryPrice: 96_100,
        openedAtMs: nowMs - 1_200_000,
      },
    ];
    const quotes: Record<string, WatchlistQuoteItem> = {
      'FYERS:INDEX:NIFTY50': { price: 25_465, changePct: 0.45 },
      'COINDCX_SPOT:BTCINR': { price: 96_500, changePct: 1.1 },
      'EXNESS:FOREX:EURUSD': { price: 1.0861, changePct: 0.18 },
      'BINANCE_SPOT:BTCUSDT': { price: 96_450, changePct: 0.36 },
    };

    const t0 = performance.now();
    let netAcc = 0;
    for (let i = 0; i < 1_000; i += 1) {
      const p = positions[i % positions.length];
      const val = evaluateMobilePositionLive(p, {
        activeSymbolId: 'BINANCE_SPOT:BTCUSDT',
        activeLivePrice: 96_450,
        quotes,
        nowMs: nowMs + i * 1_000,
      });
      netAcc += val.netPnl;
    }
    const elapsedMs = performance.now() - t0;
    expect(Number.isFinite(netAcc)).toBe(true);
    console.log(`[BENCH] 1,000 Real-Broker P&L + BS Theta evaluations (4 accounts): ${elapsedMs.toFixed(2)} ms`);
    expect(elapsedMs).toBeLessThan(150);
  });

  it('Reliability 8: NSE Option >30% expiry move is preserved & prior-day NSE_OPT cache survives', () => {
    const nseOptEntry = {
      id: 'NSE_OPT:NIFTY:2026-12-18:25400:CE',
      symbol: 'NIFTY 25400 CE',
      provider: 'FYERS',
    };
    // Expiry-day +65% option premium jump must NOT be rejected by live tick plausibility filter
    expect(isMobileLiveTickPlausible(100, 165, nseOptEntry)).toBe(true);
    expect(isMobileLiveTickPlausible(100, 35, nseOptEntry)).toBe(true);
    // Extreme 10x poison tick still blocked
    expect(isMobileLiveTickPlausible(100, 950, nseOptEntry)).toBe(false);

    // Multi-day intraday NSE_OPT cache must NOT clip prior-day bars or +60% option candles
    const day1 = Date.UTC(2026, 11, 14, 4, 0, 0); // Mon 09:30 IST
    const day2 = Date.UTC(2026, 11, 15, 4, 0, 0); // Tue 09:30 IST
    const optBars: CanonicalCandle[] = [
      {
        instrumentId: nseOptEntry.id,
        symbol: nseOptEntry.symbol,
        provider: 'FYERS',
        productType: 'OPTIONS',
        timeframe: '15m',
        openTimeMs: day1,
        open: 80,
        high: 112,
        low: 75,
        close: 105,
        volume: 25_000,
        isComplete: true,
        source: 'fyers',
        ingestedAt: '2026-12-14T04:15:00.000Z',
      },
      {
        instrumentId: nseOptEntry.id,
        symbol: nseOptEntry.symbol,
        provider: 'FYERS',
        productType: 'OPTIONS',
        timeframe: '15m',
        openTimeMs: day2,
        open: 105,
        high: 190,
        low: 100,
        close: 175,
        volume: 65_000,
        isComplete: true,
        source: 'fyers',
        ingestedAt: '2026-12-15T04:15:00.000Z',
      },
    ];
    const cached = sanitizeCachedCandlesForSeries(optBars, nseOptEntry.id, '15m');
    expect(cached).toHaveLength(2);
    expect(cached[0].openTimeMs).toBe(day1);
    expect(cached[1].high).toBe(190);
    expect(cached[1].close).toBe(175);
  });

  it('Reliability 9: Telemetry enforces <=8KB payload budget, preserves JS identifiers, and drops HTTP 413', async () => {
    __resetMobileTelemetryForTests();
    // JS identifiers starting with re/sk/pk must NOT be redacted while real API keys MUST be redacted
    const cleanStack = scrubTelemetryText(
      'Error at renderChartFrame (MobileApp.tsx:221) with key sk_live_1234567890abcdef123456',
    );
    expect(cleanStack).toContain('renderChartFrame');
    expect(cleanStack).not.toContain('sk_live_');
    expect(cleanStack).toContain('[REDACTED_KEY]');

    initMobileTelemetry({ serverUrl: 'https://edge.test', appVersion: '0.2.0-beta.24' });
    // Queue 12 large crash events (unbounded 10-event batch would exceed Cloudflare 8,192-byte cap)
    for (let i = 0; i < 12; i += 1) {
      recordTelemetryError(
        'runtime_warn',
        `Err-${i}: ${'x'.repeat(280)}`,
        `at renderChartFrame_${i}\n${'y'.repeat(850)}`,
      );
    }

    const observedByteSizes: number[] = [];
    const mockFetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const bodyStr = String(init?.body ?? '');
      observedByteSizes.push(new TextEncoder().encode(bodyStr).byteLength);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const ok1 = await flushMobileTelemetry(mockFetch as unknown as typeof fetch);
    expect(ok1).toBe(true);
    expect(observedByteSizes.length).toBe(1);
    expect(observedByteSizes[0]).toBeLessThanOrEqual(8_192);

    // Simulate HTTP 413 poison batch — queue must drain instead of deadlocking forever
    const beforeRemaining = getMobileTelemetrySnapshot().queuedCount;
    expect(beforeRemaining).toBeGreaterThan(0);
    const mock413 = vi.fn(async () => new Response('Payload Too Large', { status: 413 }));
    const ok413 = await flushMobileTelemetry(mock413 as unknown as typeof fetch);
    expect(ok413).toBe(false);
    expect(getMobileTelemetrySnapshot().queuedCount).toBeLessThan(beforeRemaining);
    __resetMobileTelemetryForTests();
  });

  it('Benchmark 10: 120Hz (8.33ms/frame) frame-budget test — 240 frames of live tick + MT5 SL/TP P&L + order-line math', () => {
    const symbol: MobileSymbolEntry = {
      id: 'NSE_OPT:NIFTY:2026-12-18:25400:CE',
      symbol: 'NIFTY 25400 CE',
      displayName: 'NIFTY 25400 CALL (Lot 75)',
      provider: 'NSE',
      productType: 'OPTIONS',
      category: 'INDIAN',
      pricePrecision: 2,
      pipSize: 0.05,
      optionMeta: {
        provider: 'NSE',
        underlying: 'NIFTY',
        expiry: '2026-12-18',
        strike: 25_400,
        side: 'CALL',
        lotSize: 75,
        ltp: 185.5,
        iv: 16.5,
      },
    };
    const sizing = getMobileSymbolOrderSizing(symbol, 185.5);
    const plan = computeDefaultOrderPlan(symbol, 'LONG', 185.5, 'LIMIT');
    const quotes: Record<string, WatchlistQuoteItem> = {
      [symbol.id]: { price: 185.5, changePct: 1.2 },
    };

    const FRAMES = 240; // 2 full seconds at 120 FPS
    const t0 = performance.now();
    let checksum = 0;
    for (let f = 0; f < FRAMES; f += 1) {
      const candidateSl = Math.max(1, (plan.slPrice ?? 170) - (f % 15) * 0.25);
      const candidateTp = (plan.tpPrice ?? 215) + (f % 15) * 0.5;
      const slEst = estimateProjectedOrderPnl({
        symbol,
        side: 'LONG',
        entryPrice: plan.entryPrice,
        targetPrice: candidateSl,
        qtyInput: 2,
        sizing,
        quotes,
      });
      const tpEst = estimateProjectedOrderPnl({
        symbol,
        side: 'LONG',
        entryPrice: plan.entryPrice,
        targetPrice: candidateTp,
        qtyInput: 2,
        sizing,
        quotes,
      });
      checksum += Math.abs(slEst.netPnl) + Math.abs(tpEst.netPnl);
    }
    const elapsedMs = performance.now() - t0;
    const msPerFrame = elapsedMs / FRAMES;
    expect(Number.isFinite(checksum)).toBe(true);
    expect(checksum).toBeGreaterThan(0);
    console.log(
      `[BENCH] 120Hz frame-budget (240 frames MT5 SL/TP + order sizing): ${elapsedMs.toFixed(2)} ms total (${msPerFrame.toFixed(3)} ms/frame vs 8.33 ms 120Hz budget)`,
    );
    // Must stay far below 8.33ms/frame (leaves >6ms for GPU WebView/Canvas paint on 120Hz phones)
    expect(msPerFrame).toBeLessThan(2.5);
  });
});
