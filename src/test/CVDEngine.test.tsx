import { describe, it, expect } from 'vitest';
import { computeCVD } from '../chart-engine/cvd';
import { computeIndicatorSeries } from '../chart-engine/indicators';
import type { CanonicalCandle, FootprintCandle, IndicatorConfig } from '../types/market';

describe('Cumulative Volume Delta (CVD) Engine & Auto-Divergence Detector', () => {
  const makeCandle = (
    openTimeMs: number,
    o: number,
    h: number,
    l: number,
    c: number,
    vol: number = 1000
  ): CanonicalCandle => ({
    symbol: 'AUDCAD',
    timeframe: '15m',
    openTimeMs,
    open: o,
    high: h,
    low: l,
    close: c,
    volume: vol,
    isComplete: true,
    source: 'LIVE',
    ingestedAt: new Date().toISOString(),
  });

  it('accumulates cumulative volume delta sequentially across bars', () => {
    const candles: CanonicalCandle[] = [
      // Candle 1: Bullish candle (close > open) -> positive delta
      makeCandle(1000000, 100, 105, 95, 104, 1000),
      // Candle 2: Bullish candle -> positive delta
      makeCandle(1000000 + 900000, 104, 110, 103, 109, 1000),
      // Candle 3: Bearish candle -> negative delta
      makeCandle(1000000 + 1800000, 109, 110, 101, 102, 1000),
    ];

    const result = computeCVD(candles, undefined, { resetOnSession: false });

    expect(result.cvdLine.length).toBe(3);
    expect(result.zeroLine.length).toBe(3);
    // Candle 1 has positive delta
    expect(result.cvdLine[0].value).toBeGreaterThan(0);
    // Candle 2 adds more positive delta
    expect(result.cvdLine[1].value).toBeGreaterThan(result.cvdLine[0].value);
    // Candle 3 subtracts delta
    expect(result.cvdLine[2].value).toBeLessThan(result.cvdLine[1].value);
    expect(result.deltaProvenance).toBe('ESTIMATED_OHLCV');
  });

  it('uses exact Footprint delta when footprint candles are provided', () => {
    const timeMs = 1700000000000;
    const candles: CanonicalCandle[] = [
      makeCandle(timeMs, 100, 105, 95, 102, 500),
    ];

    const fpMap = new Map<number, FootprintCandle>();
    fpMap.set(timeMs, {
      instrumentId: 'AUDCAD',
      symbol: 'AUDCAD',
      provider: 'EXNESS_API',
      productType: 'FOREX',
      timeframe: '15m',
      candleOpenMs: timeMs,
      tickSize: 0.0001,
      captureStartMs: 0,
      lastTradeMs: 0,
      totalBidVolume: 200,
      totalAskVolume: 550,
      totalUnclassifiedVolume: 0,
      candleDelta: 350,
      totalVolume: 750,
      tradeCount: 80,
      unclassifiedTradeCount: 0,
      provenance: 'REAL',
      aggressorClassification: 'REAL',
      completenessStatus: 'COMPLETE',
      isComplete: true,
      hasMissingData: false,
      updatedAtMs: 0,
      levels: [],
    });

    const result = computeCVD(candles, fpMap);

    expect(result.cvdLine[0].value).toBe(350);
    expect(result.latestDelta).toBe(350);
    expect(result.deltaProvenance).toBe('FOOTPRINT');
  });

  it('reports mixed provenance when footprint and estimated bars are both used', () => {
    const timeMs = 1700000000000;
    const candles: CanonicalCandle[] = [
      makeCandle(timeMs, 100, 105, 95, 102, 500),
      makeCandle(timeMs + 900000, 102, 106, 100, 105, 600),
    ];
    const fpMap = new Map<number, FootprintCandle>();
    fpMap.set(timeMs, {
      instrumentId: 'AUDCAD',
      symbol: 'AUDCAD',
      provider: 'EXNESS_API',
      productType: 'FOREX',
      timeframe: '15m',
      candleOpenMs: timeMs,
      tickSize: 0.0001,
      captureStartMs: 0,
      lastTradeMs: 0,
      totalBidVolume: 200,
      totalAskVolume: 550,
      totalUnclassifiedVolume: 0,
      candleDelta: 350,
      totalVolume: 750,
      tradeCount: 80,
      unclassifiedTradeCount: 0,
      provenance: 'REAL_TRADE_STREAM',
      aggressorClassification: 'REAL',
      completenessStatus: 'COMPLETE',
      isComplete: true,
      hasMissingData: false,
      updatedAtMs: 0,
      levels: [],
    });

    expect(computeCVD(candles, fpMap).deltaProvenance).toBe('MIXED');
  });

  it('detects Regular Bearish Divergence (Price Higher High + CVD Lower High)', () => {
    // Construct series of candles forming two peaks:
    // Peak 1: High 105, strong buying
    // Peak 2: High 110, weak buying / lower delta
    const candles: CanonicalCandle[] = [];
    const baseTime = 1700000000000;
    const step = 900000; // 15m

    // Bars leading to Peak 1 at index 3
    candles.push(makeCandle(baseTime + 0 * step, 100, 102, 99, 101, 1000));
    candles.push(makeCandle(baseTime + 1 * step, 101, 104, 100, 103, 1500));
    candles.push(makeCandle(baseTime + 2 * step, 103, 106, 102, 105, 2000)); // Peak 1
    candles.push(makeCandle(baseTime + 3 * step, 105, 105, 101, 102, 1000)); // Pullback
    candles.push(makeCandle(baseTime + 4 * step, 102, 103, 99, 100, 1000));  // Valley
    candles.push(makeCandle(baseTime + 5 * step, 100, 102, 99, 101, 500));
    candles.push(makeCandle(baseTime + 6 * step, 101, 108, 100, 107, 300));  // Peak 2: Higher price, but low volume
    candles.push(makeCandle(baseTime + 7 * step, 107, 107, 102, 103, 800));  // Rejection
    candles.push(makeCandle(baseTime + 8 * step, 103, 104, 100, 101, 500));

    const result = computeCVD(candles, undefined, {
      lookback: 2,
      detectDivergence: true,
      resetOnSession: false,
    });

    const bearDiv = result.divergences.find((d) => d.type === 'REGULAR_BEARISH');
    expect(bearDiv).toBeDefined();
    expect(bearDiv?.label).toBe('Bearish Div');
  });

  it('detects Regular Bullish Divergence (Price Lower Low + CVD Higher Low)', () => {
    // Construct series of candles forming two valleys:
    // Valley 1: Low 90, heavy selling
    // Valley 2: Low 85, light selling / delta absorbs
    const candles: CanonicalCandle[] = [];
    const baseTime = 1700000000000;
    const step = 900000;

    candles.push(makeCandle(baseTime + 0 * step, 100, 101, 98, 99, 1000));
    candles.push(makeCandle(baseTime + 1 * step, 99, 100, 93, 94, 2000));
    candles.push(makeCandle(baseTime + 2 * step, 94, 96, 90, 91, 2500));   // Valley 1 (heavy negative delta)
    candles.push(makeCandle(baseTime + 3 * step, 91, 95, 90, 94, 800));    // Bounce
    candles.push(makeCandle(baseTime + 4 * step, 94, 97, 93, 96, 800));    // High
    candles.push(makeCandle(baseTime + 5 * step, 96, 97, 91, 92, 400));
    candles.push(makeCandle(baseTime + 6 * step, 92, 93, 85, 87, 200));    // Valley 2: Lower low in price, but weak delta
    candles.push(makeCandle(baseTime + 7 * step, 87, 92, 86, 91, 1000));   // Bounce
    candles.push(makeCandle(baseTime + 8 * step, 91, 94, 90, 93, 800));

    const result = computeCVD(candles, undefined, {
      lookback: 2,
      detectDivergence: true,
      resetOnSession: false,
    });

    const bullDiv = result.divergences.find((d) => d.type === 'REGULAR_BULLISH');
    expect(bullDiv).toBeDefined();
    expect(bullDiv?.label).toBe('Bullish Div');
  });

  it('ensures all detected divergences are strictly sorted ascending by time', () => {
    // Generate a multi-swing dataset with multiple tops and bottoms
    const candles: CanonicalCandle[] = [];
    const baseTime = 1700000000000;
    const step = 900000;

    // Swing 1 Low
    candles.push(makeCandle(baseTime + 0 * step, 100, 101, 95, 96, 2000));
    candles.push(makeCandle(baseTime + 1 * step, 96, 98, 90, 91, 3000));
    candles.push(makeCandle(baseTime + 2 * step, 91, 95, 90, 94, 1000));
    // Swing 1 High
    candles.push(makeCandle(baseTime + 3 * step, 94, 105, 93, 104, 3000));
    candles.push(makeCandle(baseTime + 4 * step, 104, 106, 102, 105, 3000));
    candles.push(makeCandle(baseTime + 5 * step, 105, 105, 99, 100, 1000));
    // Swing 2 Low (Bullish divergence: lower price, higher CVD)
    candles.push(makeCandle(baseTime + 6 * step, 100, 101, 85, 87, 500));
    candles.push(makeCandle(baseTime + 7 * step, 87, 92, 86, 91, 1000));
    // Swing 2 High (Bearish divergence: higher price, lower CVD)
    candles.push(makeCandle(baseTime + 8 * step, 91, 110, 90, 109, 500));
    candles.push(makeCandle(baseTime + 9 * step, 109, 111, 107, 108, 400));
    candles.push(makeCandle(baseTime + 10 * step, 108, 108, 102, 103, 1000));

    const result = computeCVD(candles, undefined, {
      lookback: 2,
      detectDivergence: true,
      detectHidden: true,
      resetOnSession: false,
    });

    expect(result.divergences.length).toBeGreaterThanOrEqual(1);

    // Verify strict monotonic ascending order of time
    for (let i = 1; i < result.divergences.length; i++) {
      expect(Number(result.divergences[i].time)).toBeGreaterThanOrEqual(
        Number(result.divergences[i - 1].time)
      );
    }
  });

  it('filters out noisy hidden divergences by default when detectHidden is false', () => {
    const candles: CanonicalCandle[] = [];
    const baseTime = 1700000000000;
    const step = 900000;

    candles.push(makeCandle(baseTime + 0 * step, 100, 102, 99, 101, 1000));
    candles.push(makeCandle(baseTime + 1 * step, 101, 104, 100, 103, 1500));
    candles.push(makeCandle(baseTime + 2 * step, 103, 106, 102, 105, 2000));
    candles.push(makeCandle(baseTime + 3 * step, 105, 105, 101, 102, 1000));
    candles.push(makeCandle(baseTime + 4 * step, 102, 103, 99, 100, 1000));
    candles.push(makeCandle(baseTime + 5 * step, 100, 102, 99, 101, 500));
    candles.push(makeCandle(baseTime + 6 * step, 101, 108, 100, 107, 300));
    candles.push(makeCandle(baseTime + 7 * step, 107, 107, 102, 103, 800));
    candles.push(makeCandle(baseTime + 8 * step, 103, 104, 100, 101, 500));

    const resDefault = computeCVD(candles, undefined, {
      lookback: 2,
      detectDivergence: true,
      detectHidden: false,
      resetOnSession: false,
    });

    const hiddenDivs = resDefault.divergences.filter((d) => d.type.startsWith('HIDDEN_'));
    expect(hiddenDivs.length).toBe(0);
  });

  it('integrates seamlessly with computeIndicatorSeries', () => {
    const candles: CanonicalCandle[] = [
      makeCandle(1000000, 100, 105, 95, 104, 1000),
      makeCandle(1900000, 104, 110, 103, 109, 1000),
    ];

    const config: IndicatorConfig = {
      id: 'cvd_1',
      typeId: 'cvd',
      name: 'Cumulative Volume Delta (CVD)',
      color: '#00BCD4',
      lineWidth: 2,
      enabled: true,
      params: { resetSession: 1, detectDivergence: 1, lookback: 5 },
    };

    const computed = computeIndicatorSeries(candles, config);
    expect(computed).not.toBeNull();
    expect(computed?.typeId).toBe('cvd');
    expect(computed?.pane).toBe('oscillator');
    expect(computed?.lines.length).toBe(2); // main cvd line + zero baseline
    expect(computed?.lines[0].key).toBe('main');
    expect(computed?.lines[1].key).toBe('zero');
    expect(computed?.label).toContain('Estimated OHLCV Δ');
  });

  it('defaults to divergence signals OFF so chart is clean by default', () => {
    const candles: CanonicalCandle[] = [];
    const baseTime = 1700000000000;
    const step = 900000;
    for (let i = 0; i < 20; i++) {
      candles.push(makeCandle(baseTime + i * step, 100 + (i % 3), 105 + (i % 3), 95, 104, 1000));
    }

    // Default call without detectDivergence
    const resDefault = computeCVD(candles);
    expect(resDefault.divergences.length).toBe(0);

    // Explicitly enabled
    const resEnabled = computeCVD(candles, undefined, { detectDivergence: true, lookback: 2 });
    expect(resEnabled.cvdLine.length).toBe(20);
  });

  it('computes bounded values without NaN or overflow', () => {
    const candles: CanonicalCandle[] = [];
    for (let i = 0; i < 50; i++) {
      candles.push(
        makeCandle(1700000000000 + i * 60000, 100 + i, 102 + i, 99 + i, 101 + i, 1500)
      );
    }
    const result = computeCVD(candles, undefined, { resetOnSession: true });
    expect(result.cvdLine.length).toBe(50);
    for (const pt of result.cvdLine) {
      expect(Number.isFinite(pt.value)).toBe(true);
      expect(Number.isNaN(pt.value)).toBe(false);
    }
  });

  it('builds consistent OHLC cvdCandles with session resets', () => {
    const day0Ms = Date.UTC(2026, 10, 26, 23, 0, 0);
    const day1Ms = Date.UTC(2026, 10, 27, 0, 0, 0);
    const mk = (openTimeMs: number, open: number, high: number, low: number, close: number, volume: number): CanonicalCandle => ({
      symbol: 'BTCUSDT',
      timeframe: '1h',
      source: 'TEST',
      ingestedAt: '2026-11-26T00:00:00Z',
      isComplete: true,
      openTimeMs,
      open,
      high,
      low,
      close,
      volume,
    });

    const candles: CanonicalCandle[] = [
      mk(day0Ms, 100, 106, 98, 104, 1000),
      mk(day1Ms, 104, 105, 95, 97, 800),
      mk(day1Ms + 3600000, 97, 103, 96, 101, 500),
    ];

    const res = computeCVD(candles, undefined, { resetOnSession: true });
    expect(res.cvdCandles).toHaveLength(3);
    res.cvdCandles.forEach((bar, i) => {
      expect(bar.close).toBeCloseTo(res.cvdLine[i].value, 6);
      expect(bar.low).toBeLessThanOrEqual(Math.min(bar.open, bar.close));
      expect(bar.high).toBeGreaterThanOrEqual(Math.max(bar.open, bar.close));
    });
    // Day 0 opens at 0; Day 1 resets running CVD to 0 before delta; bar 2 opens at bar 1 close
    expect(res.cvdCandles[0].open).toBe(0);
    expect(res.cvdCandles[1].open).toBe(0);
    expect(res.cvdCandles[2].open).toBeCloseTo(res.cvdCandles[1].close, 6);
  });

  it('outputs candlestick series and custom colors when computeIndicatorSeries uses plotType candles', () => {
    const baseMs = Date.UTC(2026, 10, 26, 10, 0, 0);
    const candles: CanonicalCandle[] = [
      makeCandle(baseMs, 100, 108, 99, 106, 1000),
      makeCandle(baseMs + 3600000, 106, 107, 98, 100, 900),
    ];

    const config: IndicatorConfig = {
      id: 'cvd_candles',
      typeId: 'cvd',
      name: 'Cumulative Volume Delta (CVD)',
      color: '#00BCD4',
      upColor: '#11AA77',
      downColor: '#EE3344',
      lineWidth: 2,
      plotType: 'candles',
      enabled: true,
      params: { resetSession: 1, detectDivergence: 0, lookback: 5 },
    };

    const computed = computeIndicatorSeries(candles, config);
    expect(computed).not.toBeNull();
    expect(computed?.pane).toBe('oscillator');
    expect(computed?.label).toContain('CVD Candles');
    expect(computed?.lines.map((l) => l.key)).toEqual(['zero']);
    expect(computed?.candles).toHaveLength(1);
    expect(computed?.candles?.[0].key).toBe('main');
    expect(computed?.candles?.[0].upColor).toBe('#11AA77');
    expect(computed?.candles?.[0].downColor).toBe('#EE3344');
    expect(computed?.candles?.[0].data).toHaveLength(2);
  });

  it('preserves fractional crypto volume delta without rounding to 0, uses real candle buyVolume/sellVolume, and skips cross-session false divergences', () => {
    const baseMs = Date.UTC(2026, 10, 26, 23, 30, 0);
    // 1. Fractional BTC volume (0.35 BTC) must NOT round to 0
    const fracBars: CanonicalCandle[] = [
      makeCandle(baseMs, 95_000, 95_100, 94_900, 95_080, 0.35),
    ];
    const fracRes = computeCVD(fracBars, undefined, { resetOnSession: false });
    expect(fracRes.cvdLine[0].value).toBeCloseTo(0.091, 5);

    // 2. Bullish price candle with genuine negative exchange taker delta (buyVolume < sellVolume => absorption!)
    const realSplitBars: CanonicalCandle[] = [
      {
        ...makeCandle(baseMs, 95_000, 95_100, 94_980, 95_090, 12.5),
        buyVolume: 3.0,
        sellVolume: 9.5,
      },
    ];
    const realSplitRes = computeCVD(realSplitBars, undefined, { resetOnSession: false });
    expect(realSplitRes.cvdLine[0].value).toBeCloseTo(-6.5, 5);
    expect(realSplitRes.deltaProvenance).toBe('FOOTPRINT');

    // 3. Session reset at 00:00 UTC must NOT trigger false bearish divergence between yesterday's high CVD and today's reset CVD
    const crossSessionBars: CanonicalCandle[] = [
      makeCandle(Date.UTC(2026, 10, 26, 23, 0, 0), 100, 102, 99, 101, 5000),
      makeCandle(Date.UTC(2026, 10, 26, 23, 15, 0), 101, 105, 100, 104, 8000),
      makeCandle(Date.UTC(2026, 10, 26, 23, 30, 0), 104, 108, 103, 107, 9000), // Session 1 Swing High (huge +CVD)
      makeCandle(Date.UTC(2026, 10, 26, 23, 45, 0), 107, 107, 102, 103, 1000),
      makeCandle(Date.UTC(2026, 10, 27, 0, 0, 0), 103, 104, 101, 102, 500),    // 00:00 UTC Session 2 Reset!
      makeCandle(Date.UTC(2026, 10, 27, 0, 15, 0), 102, 105, 101, 104, 800),
      makeCandle(Date.UTC(2026, 10, 27, 0, 30, 0), 104, 112, 103, 111, 2000),  // Session 2 Higher High (smaller reset CVD)
      makeCandle(Date.UTC(2026, 10, 27, 0, 45, 0), 111, 111, 106, 107, 800),
      makeCandle(Date.UTC(2026, 10, 27, 1, 0, 0), 107, 108, 104, 105, 600),
    ];
    const resetDivRes = computeCVD(crossSessionBars, undefined, {
      resetOnSession: true,
      detectDivergence: true,
      lookback: 2,
    });
    expect(resetDivRes.divergences).toHaveLength(0);
  });
});
