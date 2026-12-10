import { describe, expect, it } from 'vitest';
import {
  buildDeltaBars,
  buildDerivedBarFootprintCandles,
  buildKagiBars,
  buildPointAndFigureBars,
  buildRangeBars,
  buildReversalBars,
  buildTickBars,
  buildVolumeBars,
} from '../chart-engine/orderflow-bars';
import {
  buildChartSeriesForType,
  isNonTimeOrderflowBarType,
  supportsOrderflowFootprintOverlay,
  usesLogicalOrderflowTimeMap,
} from '../chart-engine/chart-type-switcher';
import { resolveFootprintAvailabilityState } from '../chart-engine/footprint';
import type { CanonicalCandle, FootprintCandle } from '../types/market';

const BASE_MS = Date.UTC(2026, 5, 1, 10, 0, 0);

function makeCandle(idx: number, o: number, h: number, l: number, c: number, v = 100, extra: Partial<CanonicalCandle> = {}): CanonicalCandle {
  return {
    instrumentId: 'BINANCE_SPOT:BTCUSDT',
    symbol: 'BTCUSDT',
    timeframe: '1m',
    openTimeMs: BASE_MS + idx * 60_000,
    open: o,
    high: h,
    low: l,
    close: c,
    volume: v,
    buyVolume: extra.buyVolume,
    sellVolume: extra.sellVolume,
    tradeCount: extra.tradeCount,
    isComplete: true,
    source: 'binance_rest',
    ingestedAt: '',
    ...extra,
  };
}

describe('ATAS Non-Time Orderflow Bar Engine & Bar Footprint Overlay', () => {
  it('builds ATAS Range US, Range X, and Range Z bars without inverted-polarity chop artifacts', () => {
    // Establish uptrend (+10), then pull back -15 (inside Range Z 2x=20 chop filter), then bounce back up
    const chopCandles: CanonicalCandle[] = [
      makeCandle(0, 100, 110, 100, 110, 120),
      makeCandle(1, 110, 110, 95, 111, 150), // pullback 15 (< 20 reversal threshold), recovers to 111
      makeCandle(2, 111, 122, 111, 122, 180), // continuation up past 120
      makeCandle(3, 122, 122, 96, 98, 220),   // reversal drop >= 20 triggers Range Z flip
    ];

    for (const variant of ['range-us', 'range-x', 'range-z'] as const) {
      const res = buildRangeBars(chopCandles, 10, 0.01, false, true, variant, 2.0);
      expect(res.bars.length).toBeGreaterThanOrEqual(2);
      expect(res.timeMap.size).toBe(res.bars.length);

      for (const b of res.bars) {
        expect(b.high).toBeGreaterThanOrEqual(Math.max(b.open, b.close) - 1e-8);
        expect(b.low).toBeLessThanOrEqual(Math.min(b.open, b.close) + 1e-8);
        if (b.isBullish) {
          expect(b.close).toBeGreaterThanOrEqual(b.open - 1e-8);
        } else {
          expect(b.close).toBeLessThanOrEqual(b.open + 1e-8);
        }
      }
    }

    // Specifically verify Range Z filters out the -15 chop pullback (needs 20 to reverse) and preserves uptrend
    const rz = buildRangeBars(chopCandles, 10, 0.01, false, true, 'range-z', 2.0);
    expect(rz.bars[0].isBullish).toBe(true);
    expect(rz.bars[1].isBullish).toBe(true);
    expect(rz.bars.some((b) => !b.isBullish)).toBe(true);
  });

  it('builds ATAS Reversal Bars without wick pollution on trigger overshoot or phantom bars on monotonic drops', () => {
    const revCandles: CanonicalCandle[] = [
      makeCandle(0, 100, 130, 100, 130, 200), // extends +30 (>= minMove 20)
      makeCandle(1, 130, 130, 90, 90, 250),   // drops to 90 -> triggers bull close at 120 (revSize=10), NEVER pollutes bull bar low to 90!
      makeCandle(2, 90, 90, 65, 65, 220),     // continues straight down -> must NOT emit phantom upward reversal bar
      makeCandle(3, 65, 80, 65, 80, 180),     // bounces +15 (>= revSize 10) -> triggers bear close at 75
    ];

    const res = buildReversalBars(revCandles, 20, 10, 0.01, true);
    expect(res.bars.length).toBeGreaterThanOrEqual(2);

    // First bar closed at triggerPrice 120 with clean low = 100 (NOT polluted by target 90!)
    expect(res.bars[0].open).toBe(100);
    expect(res.bars[0].high).toBe(130);
    expect(res.bars[0].close).toBe(120);
    expect(res.bars[0].low).toBe(100);

    // Second bar runs down from 120 to low 65 and closes at reversal trigger 75
    expect(res.bars[1].open).toBe(120);
    expect(res.bars[1].low).toBe(65);
    expect(res.bars[1].close).toBe(75);
    expect(res.bars[1].isBullish).toBe(false);
  });

  it('splits oversized Volume, Delta, and Tick candles cleanly with 100% conservation and exact High/Low extrema', () => {
    const bigCandle = makeCandle(0, 100, 125, 92, 118, 500, {
      buyVolume: 380,
      sellVolume: 120,
      tradeCount: 600,
    });
    const nextCandle = makeCandle(1, 118, 122, 114, 120, 100, {
      buyVolume: 40,
      sellVolume: 60,
      tradeCount: 200,
    });

    // Volume Bars: 500 + 100 = 600 total volume with threshold 100 -> 6 exact bars!
    const volRes = buildVolumeBars([bigCandle, nextCandle], 100);
    expect(volRes.bars.length).toBe(6);
    const totalVol = volRes.bars.reduce((acc, b) => acc + b.volume, 0);
    expect(totalVol).toBeCloseTo(600, 6);
    // True extrema (low 92, high 125) preserved across splits!
    expect(Math.max(...volRes.bars.map((b) => b.high))).toBeCloseTo(125, 6);
    expect(Math.min(...volRes.bars.map((b) => b.low))).toBeCloseTo(92, 6);

    // Delta Bars: opposite-sign carryover (-70 followed by +180 with threshold 100 -> net +110)
    const d1 = makeCandle(0, 100, 102, 95, 96, 100, { buyVolume: 15, sellVolume: 85 }); // delta = -70
    const d2 = makeCandle(1, 96, 112, 95, 110, 200, { buyVolume: 190, sellVolume: 10 }); // delta = +180
    const deltaRes = buildDeltaBars([d1, d2], 100);
    expect(deltaRes.bars.length).toBeGreaterThanOrEqual(2);
    const sumDelta = deltaRes.bars.reduce((acc, b) => acc + b.delta, 0);
    expect(sumDelta).toBeCloseTo(110, 6);

    // Tick Bars: 600 + 200 = 800 trades with threshold 200 -> 4 exact bars!
    const tickRes = buildTickBars([bigCandle, nextCandle], 200);
    expect(tickRes.bars.length).toBe(4);
    const sumTrades = tickRes.bars.reduce((acc, b) => acc + b.tradeCount, 0);
    expect(sumTrades).toBe(800);
  });

  it('synthesizes non-time Bar Footprint clusters without stale leakage or N-counting and wires all chart types', () => {
    expect(isNonTimeOrderflowBarType('tick-bars')).toBe(true);
    expect(isNonTimeOrderflowBarType('reversal-bars')).toBe(true);
    expect(usesLogicalOrderflowTimeMap('tick-bars')).toBe(true);
    expect(usesLogicalOrderflowTimeMap('reversal-bars')).toBe(true);

    const candles: CanonicalCandle[] = [
      makeCandle(0, 100, 112, 98, 110, 300, { buyVolume: 210, sellVolume: 90, tradeCount: 300 }),
      makeCandle(1, 110, 120, 108, 118, 200, { buyVolume: 130, sellVolume: 70, tradeCount: 200 }),
    ];

    // Switcher hides base bars when orderflowBarFootprintOverlay is enabled and populates derivedOrderflowBars
    const pipe = buildChartSeriesForType({
      candles,
      chartType: 'volume-bars',
      pipSize: 1,
      settings: { volumeBarSize: 100, orderflowBarFootprintOverlay: true },
    });
    expect(pipe.derivedOrderflowBars?.length).toBe(5);
    expect(pipe.candleData[0].color).toBe('rgba(0, 0, 0, 0)');
    expect(pipe.derivedIndicatorCandles?.length).toBe(5);

    // Provide 1 stale old footprint (older than bar 0) + 1 real footprint matching candle 0 (volume 300 split across 3 bars!)
    const sourceMap = new Map<number, FootprintCandle>();
    const staleOpenMs = BASE_MS - 10 * 60_000;
    sourceMap.set(staleOpenMs, {
      instrumentId: 'BINANCE_SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      timeframe: '1m',
      candleOpenMs: staleOpenMs,
      tickSize: 1,
      captureStartMs: staleOpenMs,
      lastTradeMs: staleOpenMs + 50_000,
      totalBidVolume: 500,
      totalAskVolume: 500,
      totalUnclassifiedVolume: 0,
      candleDelta: 0,
      totalVolume: 1000,
      tradeCount: 100,
      unclassifiedTradeCount: 0,
      provenance: 'LIVE_WS_TRADES',
      aggressorClassification: 'EXCHANGE_MAKER_FLAG',
      completenessStatus: 'COMPLETE',
      isComplete: true,
      hasMissingData: false,
      isEstimated: false,
      updatedAtMs: Date.now(),
      levels: [{ priceLevel: 105, bidVolume: 500, askVolume: 500, unclassifiedVolume: 0, delta: 0, totalVolume: 1000, tradeCount: 100, unclassifiedTradeCount: 0 }],
    });
    sourceMap.set(candles[0].openTimeMs, {
      instrumentId: 'BINANCE_SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      timeframe: '1m',
      candleOpenMs: candles[0].openTimeMs,
      tickSize: 1,
      captureStartMs: candles[0].openTimeMs,
      lastTradeMs: candles[0].openTimeMs + 59_000,
      totalBidVolume: 90,
      totalAskVolume: 210,
      totalUnclassifiedVolume: 0,
      candleDelta: 120,
      totalVolume: 300,
      tradeCount: 300,
      unclassifiedTradeCount: 0,
      provenance: 'LIVE_WS_TRADES',
      aggressorClassification: 'EXCHANGE_MAKER_FLAG',
      completenessStatus: 'COMPLETE',
      isComplete: true,
      hasMissingData: false,
      isEstimated: false,
      updatedAtMs: Date.now(),
      levels: [
        { priceLevel: 100, bidVolume: 40, askVolume: 60, unclassifiedVolume: 0, delta: 20, totalVolume: 100, tradeCount: 100, unclassifiedTradeCount: 0 },
        { priceLevel: 105, bidVolume: 30, askVolume: 70, unclassifiedVolume: 0, delta: 40, totalVolume: 100, tradeCount: 100, unclassifiedTradeCount: 0 },
        { priceLevel: 110, bidVolume: 20, askVolume: 80, unclassifiedVolume: 0, delta: 60, totalVolume: 100, tradeCount: 100, unclassifiedTradeCount: 0 },
      ],
    });

    const derivedFps = buildDerivedBarFootprintCandles({
      bars: pipe.derivedOrderflowBars!,
      instrumentId: 'BINANCE_SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      timeframe: '1m',
      tickSize: 1,
      sourceFootprints: sourceMap,
    });

    expect(derivedFps.length).toBe(5);
    // Split bars from candle 0 must each normalize to ~100 volume (NOT 300x3 = 900!)
    expect(derivedFps[0].totalVolume).toBeCloseTo(100, 1);
    expect(derivedFps[0].provenance).toBe('REAL_TICK_DERIVED_BAR_FP');
    // Candle 1 bars have no matching source footprint -> must NOT copy staleOpenMs footprint (1000 vol)!
    expect(derivedFps[4].totalVolume).toBeCloseTo(100, 1);
    expect(derivedFps[4].provenance).toBe('DERIVED_ORDERFLOW_BAR_FP');

    // Forex availability check allows DERIVED_ORDERFLOW_BAR_FP without reporting UNSUPPORTED_INSTRUMENT
    const fxState = resolveFootprintAvailabilityState({
      candles: [{ ...derivedFps[4], productType: 'FOREX' }],
      availability: null,
      productType: 'FOREX',
      innerCandle: false,
    });
    expect(fxState.hasData).toBe(true);
    expect(fxState.kind).not.toBe('UNSUPPORTED_INSTRUMENT');
  });

  it('builds ATAS Range XV (Range + Volume hybrid) closing only when BOTH range and volume thresholds are met', () => {
    const candles: CanonicalCandle[] = [
      // Wide range (10) but thin volume (30 < 100) -> must NOT close yet
      makeCandle(0, 100, 110, 100, 108, 30),
      // Still under 100 cumulative volume (30+40 = 70 < 100)
      makeCandle(1, 108, 112, 107, 111, 40),
      // Crosses minVolume (70+50 = 120 >= 100) AND range >= 10 -> closes Bar 0!
      makeCandle(2, 111, 115, 110, 114, 50),
      // Heavy volume (200 >= 100) but narrow range (4 < 10) -> must NOT close yet
      makeCandle(3, 114, 116, 112, 115, 200),
      // Range reaches 12 >= 10 AND volume >= 100 -> closes Bar 1!
      makeCandle(4, 115, 124, 114, 123, 80),
    ];

    const res = buildRangeBars(candles, 10, 1, false, true, 'range-xv', 2.0, 100);
    expect(res.bars.length).toBe(2);
    expect(res.bars[0].volume).toBeCloseTo(120, 6);
    expect(res.bars[0].high - res.bars[0].low).toBeGreaterThanOrEqual(10);
    expect(res.bars[1].volume).toBeCloseTo(280, 6);
    expect(res.bars[1].high - res.bars[1].low).toBeGreaterThanOrEqual(10);
    const totalVol = res.bars.reduce((acc, b) => acc + b.volume, 0);
    expect(totalVol).toBeCloseTo(400, 6);
  });

  it('builds classic Institutional Point & Figure (X / O) columns with exact 3-box reversal and Footprint support', () => {
    // Box size = 10, 3-box reversal:
    // X column [100..140] (4 boxes) -> new O column starts 1 box below 140 (at 130),
    // so 3 full O boxes [120-130, 110-120, 100-110] require price <= 100!
    const candles: CanonicalCandle[] = [
      makeCandle(0, 100, 105, 100, 100, 50),
      makeCandle(1, 100, 132, 100, 130, 80), // X column rises to 130
      makeCandle(2, 130, 145, 125, 140, 70), // X column extends to 140
      makeCandle(3, 140, 142, 112, 115, 40), // pullback only reaches 112 (2 O boxes < 3) -> stays in X
      makeCandle(4, 115, 118, 98, 100, 90),  // drops to 98 (ceilBox=100 -> 3 full O boxes from 130 down to 100!)
      makeCandle(5, 100, 102, 88, 90, 60),   // O column extends down to 90
      makeCandle(6, 90, 135, 89, 132, 110),  // rises to 135 (floorBox=130 -> 3 full X boxes from 100 up to 130!)
    ];

    const res = buildPointAndFigureBars(candles, {
      boxMethod: 'FIXED',
      configuredBoxSize: 10,
      reversalBoxes: 3,
      source: 'HL',
      pipSize: 1,
      alreadyValidated: true,
    });

    expect(res.bars.length).toBe(3);
    expect(res.bars[0].pnfColumnType).toBe('X');
    expect(res.bars[0].low).toBe(100);
    expect(res.bars[0].high).toBe(140);
    expect(res.bars[1].pnfColumnType).toBe('O');
    expect(res.bars[1].high).toBe(130); // starts 1 box below prior X high (140)
    expect(res.bars[1].low).toBe(90);
    expect(res.bars[2].pnfColumnType).toBe('X');
    expect(res.bars[2].low).toBe(100);  // starts 1 box above prior O low (90)
    expect(res.bars[2].high).toBe(130);
    expect(Math.round((res.bars[2].high - res.bars[2].low) / 10)).toBe(3);

    // 100% volume conservation across all columns
    const totalVol = res.bars.reduce((acc, b) => acc + b.volume, 0);
    expect(totalVol).toBeCloseTo(500, 6);

    // Regression: 1-box reversal must NEVER fabricate a phantom box when price hasn't traversed the full O box
    const oneBoxCandles: CanonicalCandle[] = [
      makeCandle(0, 100, 105, 100, 100, 50),
      makeCandle(1, 100, 142, 100, 140, 80), // X column [100..140]
      makeCandle(2, 140, 140, 128, 129, 40), // low 128 -> ceilBox=130 -> has NOT traversed [120..130] -> stays X!
      makeCandle(3, 129, 130, 118, 120, 60), // low 118 -> ceilBox=120 -> traverses [120..130] -> flips to 1-box O!
    ];
    const oneBoxRes = buildPointAndFigureBars(oneBoxCandles, {
      boxMethod: 'FIXED',
      configuredBoxSize: 10,
      reversalBoxes: 1,
      source: 'HL',
      pipSize: 1,
      alreadyValidated: true,
    });
    expect(oneBoxRes.bars.length).toBe(2);
    expect(oneBoxRes.bars[1].pnfColumnType).toBe('O');
    expect(oneBoxRes.bars[1].high).toBe(130);
    expect(oneBoxRes.bars[1].low).toBe(120);

    // Switcher hides base LWC bodies for vector PnF renderer & supports Footprint overlay
    const pipe = buildChartSeriesForType({
      candles,
      chartType: 'point-and-figure',
      pipSize: 1,
      settings: { pnfBoxMethod: 'FIXED', pnfBoxSize: 10, pnfReversalBoxes: 3, pnfSource: 'HL' },
    });
    expect(pipe.derivedOrderflowBars?.length).toBe(3);
    expect(pipe.candleData[0].color).toBe('rgba(0, 0, 0, 0)');
    expect(supportsOrderflowFootprintOverlay('point-and-figure')).toBe(true);
  });

  it('builds Japanese Kagi chart with Yang/Yin shoulder-waist flips and full volume conservation', () => {
    // Fixed reversal = 10
    const candles: CanonicalCandle[] = [
      makeCandle(0, 100, 102, 99, 100, 50),
      makeCandle(1, 100, 122, 100, 120, 60), // Up leg -> 120 (Yang), waist=100
      makeCandle(2, 120, 121, 105, 108, 70), // Reversal down >=10 -> shoulder=120, down leg to 108 (still Yang since 108 > waist 100)
      makeCandle(3, 108, 109, 92, 94, 80),   // Breaks below waist 100 -> flips to Yin with flipPrice = 100!
      makeCandle(4, 94, 112, 93, 110, 90),   // Reversal up >=10 -> waist=94, up leg to 110 (still Yin since 110 < shoulder 120)
      makeCandle(5, 110, 128, 110, 126, 100),// Breaks above shoulder 120 -> flips to Yang with flipPrice = 120!
    ];

    const res = buildKagiBars(candles, {
      reversalMode: 'FIXED',
      configuredReversalAmount: 10,
      pipSize: 1,
      alreadyValidated: true,
    });

    expect(res.bars.length).toBe(3);
    expect(res.bars[0].kagiIsYang).toBe(true);
    expect(res.bars[0].close).toBe(120);
    expect(res.bars[1].kagiIsYang).toBe(false);
    expect(res.bars[1].kagiFlipPrice).toBe(100);
    expect(res.bars[1].close).toBe(94);
    expect(res.bars[2].kagiIsYang).toBe(true);
    expect(res.bars[2].kagiFlipPrice).toBe(120);
    expect(res.bars[2].close).toBe(126);

    const totalVol = res.bars.reduce((acc, b) => acc + b.volume, 0);
    expect(totalVol).toBeCloseTo(450, 6);
    expect(isNonTimeOrderflowBarType('kagi')).toBe(true);
    expect(usesLogicalOrderflowTimeMap('kagi')).toBe(true);

    // Regression: single-candle or sub-threshold Kagi preserves non-zero open->close range and sanitizes NaN volumes
    const singleKagi = buildKagiBars([makeCandle(0, 100, 106, 99, 105, Number.NaN)], {
      reversalMode: 'FIXED',
      configuredReversalAmount: 20,
      pipSize: 1,
      alreadyValidated: true,
    });
    expect(singleKagi.bars.length).toBe(1);
    expect(singleKagi.bars[0].open).toBe(100);
    expect(singleKagi.bars[0].close).toBe(105);
    expect(Number.isFinite(singleKagi.bars[0].volume)).toBe(true);
    expect(singleKagi.bars[0].volume).toBe(0);
  });

  it('enables 1-click Footprint overlay across ALL non-time bar types including Renko and Line Break', () => {
    const candles: CanonicalCandle[] = Array.from({ length: 12 }, (_, i) => {
      const base = 100 + i * 15;
      return makeCandle(i, base, base + 18, base - 2, base + 15, 120);
    });

    expect(supportsOrderflowFootprintOverlay('renko')).toBe(true);
    expect(supportsOrderflowFootprintOverlay('line-break')).toBe(true);

    const renkoPipe = buildChartSeriesForType({
      candles,
      chartType: 'renko',
      pipSize: 1,
      settings: { renkoMethod: 'FIXED', renkoBoxSize: 10, orderflowBarFootprintOverlay: true },
    });
    expect(renkoPipe.derivedOrderflowBars && renkoPipe.derivedOrderflowBars.length).toBeGreaterThan(3);
    expect(renkoPipe.candleData[0].color).toBe('rgba(0, 0, 0, 0)');

    const lbPipe = buildChartSeriesForType({
      candles,
      chartType: 'line-break',
      pipSize: 1,
      settings: { lineBreakCount: 3, orderflowBarFootprintOverlay: true },
    });
    expect(lbPipe.derivedOrderflowBars && lbPipe.derivedOrderflowBars.length).toBeGreaterThan(3);
    expect(lbPipe.candleData[0].color).toBe('rgba(0, 0, 0, 0)');
  });
});
