import { describe, expect, it } from 'vitest';
import type { CanonicalCandle, PriceAlertItem, Timeframe } from '../../types/market';
import { computeIndicatorSeries } from '../../chart-engine/indicators';
import { CandlestickChartController } from '../../chart-engine/CandlestickChartController';
import { checkConditionTriggered } from '../../utils/alertEngine';
import { alignMobileCandleBucketOpenMs, sanitizeAndAlignMobileCandles } from '../mobileTimeframeAlign';
import { filterAndSortWatchlistSymbols } from '../MobileScreens';
import type { MobileSymbolEntry, WatchlistQuoteItem } from '../mobileMarketFeed';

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
});
