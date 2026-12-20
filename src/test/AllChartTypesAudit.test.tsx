import { describe, expect, it, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { CandlestickChartController } from '../chart-engine/CandlestickChartController';
import { buildChartSeriesForType, usesLogicalOrderflowTimeMap } from '../chart-engine/chart-type-switcher';
import { buildLineBreakBars } from '../chart-engine/line-break';
import { buildRangeBars, buildVolumeBars, buildDeltaBars } from '../chart-engine/orderflow-bars';
import { calculateRenkoBricks } from '../chart-engine/renko';
import { TickAggregatorEngine } from '../chart-engine/tick-aggregator';
import { DEFAULT_CHART_SETTINGS, sanitizeChartSettings } from '../chart-engine/chart-settings';
import { ChartSettingsModal } from '../components/chart/ChartSettingsModal';
import { useAppStore } from '../store/useAppStore';
import type { CanonicalCandle, ChartType } from '../types/market';

function makeCandles(count: number, opts?: { zeroVolume?: boolean; basePrice?: number }): CanonicalCandle[] {
  const baseMs = 1_700_000_040_000;
  const basePrice = opts?.basePrice ?? 100;
  return Array.from({ length: count }, (_, i) => {
    const wave = Math.sin(i * 0.6) * 4;
    const open = basePrice + i * 0.5 + wave;
    const close = open + (i % 2 === 0 ? 1.8 : -1.2);
    const high = Math.max(open, close) + 1.5;
    const low = Math.min(open, close) - 1.5;
    return {
      instrumentId: 'BINANCE_SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE_SPOT',
      productType: 'SPOT',
      timeframe: '1m',
      openTimeMs: baseMs + i * 60_000,
      open,
      high,
      low,
      close,
      volume: opts?.zeroVolume ? 0 : 10 + (i % 5) * 4,
      isComplete: true,
      source: 'test',
      ingestedAt: new Date(baseMs + i * 60_000).toISOString(),
    };
  });
}

describe('All 14 Chart Types Audit Fixes & Context-Aware Double-Click Settings', () => {
  beforeEach(() => {
    useAppStore.setState({
      isSettingsModalOpen: false,
      settingsModalSection: null,
      activeChartType: 'candlestick',
      chartSettings: { ...DEFAULT_CHART_SETTINGS },
    });
  });

  it('transforms all 14 chart types cleanly with strictly ascending timestamps and zero NaN', () => {
    const allTypes: ChartType[] = [
      'candlestick',
      'hollow-candles',
      'bar',
      'line',
      'area',
      'baseline',
      'volume-candles',
      'heikin-ashi',
      'renko',
      'line-break',
      'range-bars',
      'volume-bars',
      'delta-bars',
      'footprint',
    ];
    const candles = makeCandles(30);

    for (const chartType of allTypes) {
      const pipe = buildChartSeriesForType({
        candles,
        chartType,
        settings: DEFAULT_CHART_SETTINGS,
        pipSize: 0.01,
      });

      const isLine = chartType === 'line' || chartType === 'area' || chartType === 'baseline';
      const data = isLine ? pipe.lineData : pipe.candleData;
      expect(data.length, `Chart type ${chartType} should produce data`).toBeGreaterThan(0);

      for (let i = 1; i < data.length; i++) {
        expect(Number(data[i].time), `${chartType} timestamps must be strictly ascending`).toBeGreaterThan(
          Number(data[i - 1].time),
        );
      }
    }
  });

  it('fixes hollow-candles fill vs prev-close color, volume-candles zero-vol opacity, volume-bars zero-vol data loss, range-bars wicks, delta-bars doji bias, and renko large-box anchor', () => {
    // 1. Hollow Candles: down-body candle (close < open) with close >= prevClose renders FILLED GREEN (not hollow)
    const hollowCandles: CanonicalCandle[] = [
      { ...makeCandles(1)[0], openTimeMs: 1_700_000_040_000, open: 100, high: 102, low: 99, close: 100 },
      { ...makeCandles(1)[0], openTimeMs: 1_700_000_100_000, open: 105, high: 106, low: 101, close: 102 }, // close < open (filled), close >= prevClose (green)
    ];
    const hollowPipe = buildChartSeriesForType({
      candles: hollowCandles,
      chartType: 'hollow-candles',
      settings: { ...DEFAULT_CHART_SETTINGS, colorBarsBasedOnPreviousClose: true },
    });
    expect(hollowPipe.candleData[1].color).not.toBe('rgba(0, 0, 0, 0)');
    expect(hollowPipe.candleData[1].borderColor).toBe(DEFAULT_CHART_SETTINGS.bullishBorderColor);

    // 2. Volume Candles on zero-volume Forex feed: must NOT dim to 42.5% opacity
    const forexCandles = makeCandles(5, { zeroVolume: true, basePrice: 1.08 });
    const volCandlePipe = buildChartSeriesForType({
      candles: forexCandles,
      chartType: 'volume-candles',
      settings: DEFAULT_CHART_SETTINGS,
    });
    expect(volCandlePipe.candleData[0].color).toContain('1.00)');

    // 3. Volume Bars with zero-volume candles must preserve open/high/low across all candles (not overwrite with final bar)
    const zeroVolBars = buildVolumeBars(forexCandles, 100);
    expect(zeroVolBars.bars).toHaveLength(1);
    expect(zeroVolBars.bars[0].open).toBeCloseTo(forexCandles[0].open);
    expect(zeroVolBars.bars[0].high).toBeCloseTo(Math.max(...forexCandles.map((c) => c.high)));
    expect(zeroVolBars.bars[0].low).toBeCloseTo(Math.min(...forexCandles.map((c) => c.low)));

    // 4. Range Bars with wickless=false preserves intrabar high/low wick excursions
    const rangeInput: CanonicalCandle[] = [
      { ...makeCandles(1)[0], openTimeMs: 1_700_000_040_000, open: 100, high: 108, low: 96, close: 106 },
      { ...makeCandles(1)[0], openTimeMs: 1_700_000_100_000, open: 106, high: 112, low: 105, close: 111 },
    ];
    const wickedRange = buildRangeBars(rangeInput, 5, 0.01, false);
    expect(wickedRange.bars.length).toBeGreaterThan(0);
    expect(wickedRange.bars.some((b) => b.high > Math.max(b.open, b.close) || b.low < Math.min(b.open, b.close))).toBe(
      true,
    );

    // 5. Delta Bars flat-doji candle (O=H=L=C) produces 0 delta (no artificial positive bias)
    const doji: CanonicalCandle[] = [
      { ...makeCandles(1)[0], open: 100, high: 100, low: 100, close: 100, volume: 50 },
    ];
    const deltaRes = buildDeltaBars(doji, 10);
    expect(deltaRes.bars[0].delta).toBe(0);

    // 6. Renko FIXED mode when boxSize > price (e.g. default boxSize=100 on EURUSD 1.08) never sets anchorPrice=0
    const renkoRes = calculateRenkoBricks(forexCandles, 100, undefined, 'CLOSE');
    expect(renkoRes.resolvedAnchor?.anchorPrice).toBeGreaterThan(0);
  });

  it('ChartSettingsModal shows dedicated chart-style controls for Line, Area, Baseline, Bar, Candles, Renko, Range, Volume, and Delta Bars', () => {
    const cases: Array<{ chartType: ChartType; section: string; expectedTestId: string }> = [
      { chartType: 'line', section: 'symbol', expectedTestId: 'settings-style-line' },
      { chartType: 'area', section: 'symbol', expectedTestId: 'settings-style-area' },
      { chartType: 'baseline', section: 'symbol', expectedTestId: 'settings-style-baseline' },
      { chartType: 'bar', section: 'symbol', expectedTestId: 'settings-style-bar' },
      { chartType: 'hollow-candles', section: 'symbol', expectedTestId: 'settings-style-hollow-candles' },
      { chartType: 'heikin-ashi', section: 'symbol', expectedTestId: 'settings-style-heikin-ashi' },
      { chartType: 'volume-candles', section: 'symbol', expectedTestId: 'settings-style-volume-candles' },
      { chartType: 'candlestick', section: 'symbol', expectedTestId: 'settings-style-candlestick' },
      { chartType: 'renko', section: 'renko', expectedTestId: 'settings-section-renko' },
      { chartType: 'line-break', section: 'line-break', expectedTestId: 'settings-section-line-break' },
      { chartType: 'range-bars', section: 'range-bars', expectedTestId: 'settings-section-range-bars' },
      { chartType: 'volume-bars', section: 'volume-bars', expectedTestId: 'settings-section-volume-bars' },
      { chartType: 'delta-bars', section: 'delta-bars', expectedTestId: 'settings-section-delta-bars' },
    ];

    for (const tc of cases) {
      useAppStore.setState({
        activeChartType: tc.chartType,
        isSettingsModalOpen: true,
        settingsModalSection: tc.section,
      });
      const { unmount } = render(<ChartSettingsModal />);
      expect(screen.getByTestId(tc.expectedTestId), `Expected ${tc.expectedTestId} for ${tc.chartType}`).toBeInTheDocument();
      unmount();
    }

    // Verify sanitizeChartSettings preserves new per-chart-style fields
    const sanitized = sanitizeChartSettings({
      lineColor: '#FF00AA',
      lineWidth: 3,
      baselineBasePrice: 59500,
      barThinBars: true,
      barOpenVisible: false,
    });
    expect(sanitized.lineColor).toBe('#FF00AA');
    expect(sanitized.lineWidth).toBe(3);
    expect(sanitized.baselineBasePrice).toBe(59500);
    expect(sanitized.barThinBars).toBe(true);
    expect(sanitized.barOpenVisible).toBe(false);
  });

  it('computes genuine Three-Line Break reversals, honors real buyVolume/sellVolume delta, and pro-rates multi-brick Range Bar volume/delta', () => {
    const baseMs = 1_700_000_000_000;
    const mk = (i: number, open: number, high: number, low: number, close: number, extra?: Partial<CanonicalCandle>): CanonicalCandle => ({
      symbol: 'BTCUSDT',
      timeframe: '1m',
      openTimeMs: baseMs + i * 60_000,
      open,
      high,
      low,
      close,
      volume: 100,
      isComplete: true,
      source: 'test',
      ingestedAt: new Date(baseMs + i * 60_000).toISOString(),
      ...extra,
    });

    // 1. Three-Line Break: 3 up lines [100->105], [105->110], [110->115]; pullback to 106 stays inside 3-line low (100) -> NO reversal; drop to 98 (< 100) -> bearish reversal [110->98]!
    const lbCandles = [
      mk(0, 100, 106, 99, 105, { volume: 50 }),
      mk(1, 105, 111, 104, 110, { volume: 60 }),
      mk(2, 110, 116, 109, 115, { volume: 70 }),
      mk(3, 115, 115, 105, 106, { volume: 40 }), // inside 3-line channel [100..115], must NOT emit a line
      mk(4, 106, 107, 97, 98, { volume: 80 }),   // breaks below min(100, 105, 110) = 100 -> emits reversal down line accumulating 40+80=120 vol!
    ];
    const lb3 = buildLineBreakBars(lbCandles, 3);
    expect(usesLogicalOrderflowTimeMap('line-break')).toBe(true);
    expect(lb3.bars).toHaveLength(4);
    expect(lb3.bars[0]).toMatchObject({ open: 100, close: 105, direction: 1, volume: 50 });
    expect(lb3.bars[1]).toMatchObject({ open: 105, close: 110, direction: 1, volume: 60 });
    expect(lb3.bars[2]).toMatchObject({ open: 110, close: 115, direction: 1, volume: 70 });
    expect(lb3.bars[3]).toMatchObject({ open: 110, close: 98, direction: -1, volume: 120 });

    // With 2-line break, pullback to 104 (< min(105, 110) = 105) already triggers reversal!
    const lb2 = buildLineBreakBars([lbCandles[0], lbCandles[1], lbCandles[2], mk(3, 115, 115, 103, 104)], 2);
    expect(lb2.bars).toHaveLength(4);
    expect(lb2.bars[3].direction).toBe(-1);

    // 2. Real exchange buyVolume/sellVolume overrides synthetic candle-body heuristic on absorption candles
    const absorptionCandle = mk(0, 105, 106, 99, 101, {
      volume: 220,
      buyVolume: 180,
      sellVolume: 40, // +140 net aggressive buying despite red close < open!
    });
    const realDeltaRes = buildDeltaBars([absorptionCandle], 50);
    const totalRealDelta = realDeltaRes.bars.reduce((acc, b) => acc + b.delta, 0);
    expect(totalRealDelta).toBeCloseTo(140, 6);
    expect(realDeltaRes.bars.every((b) => b.isBullish)).toBe(true);
    const singleBarDeltaRes = buildDeltaBars([absorptionCandle], 200);
    expect(singleBarDeltaRes.bars[0].delta).toBeCloseTo(140, 6);
    expect(singleBarDeltaRes.bars[0].isBullish).toBe(true);

    // 3. Multi-brick Range Bar pro-rates volume & delta across all spawned bricks (zero 0-volume phantom bricks)
    const impulseCandle = mk(0, 100, 115, 100, 115, {
      volume: 300,
      buyVolume: 240,
      sellVolume: 60, // +180 delta across 3 bricks of size 5
    });
    const multiBrickRange = buildRangeBars([impulseCandle], 5, 0.01, true);
    expect(multiBrickRange.bars).toHaveLength(3);
    for (const b of multiBrickRange.bars) {
      expect(b.volume).toBeCloseTo(100, 5);
      expect(b.delta).toBeCloseTo(60, 5);
    }

    // 4. Sub-second TickAggregatorEngine bars never collide on integer UTCTimestamp seconds
    const agg = new TickAggregatorEngine();
    const sameSecMs = 1_700_000_500_100;
    for (let t = 0; t < 200; t++) {
      agg.processTick('BTCUSDT', '100T', {
        price: 50_000 + (t % 5),
        quantity: 1,
        timestampMs: sameSecMs + t, // 200 ticks within 200ms -> 2 completed 100T bars!
        side: t % 2 === 0 ? 'BUY' : 'SELL',
      });
    }
    const tickBars = agg.getCandles('BTCUSDT', '100T');
    expect(tickBars).toHaveLength(2);
    expect(Math.floor(tickBars[1].openTimeMs / 1000)).toBeGreaterThan(
      Math.floor(tickBars[0].openTimeMs / 1000),
    );
  });

  it('supports indicators, live updateCandle, and style applySettings across derived logical-time & Baseline charts', () => {
    const container = document.createElement('div');
    Object.defineProperty(container, 'clientWidth', { value: 900 });
    Object.defineProperty(container, 'clientHeight', { value: 600 });
    document.body.appendChild(container);

    // Build 400 candles where ancient candle[0] is at 100 while recent 280 candles trade around 500
    const shiftedCandles = makeCandles(400).map((c, idx) =>
      idx < 50
        ? c
        : {
            ...c,
            open: c.open + 400,
            high: c.high + 400,
            low: c.low + 400,
            close: c.close + 400,
          },
    );

    const ctrl = new CandlestickChartController({
      container,
      chartType: 'baseline',
    });

    try {
      ctrl.setCandles(shiftedCandles, { chartType: 'baseline' });
      // Auto baseline price must anchor to visible recent window (~500+), NOT ancient candle[0] (~100)
      expect((ctrl as any).lastAutoBaselinePrice).toBeGreaterThan(350);

      // Enable EMA indicator and verify derived logical-time chart types compute indicator series cleanly
      ctrl.setIndicators([
        {
          id: 'ema-fast',
          typeId: 'ema',
          name: 'EMA 9',
          enabled: true,
          params: { period: 9 },
          color: '#2962FF',
        },
      ]);

      for (const derivedType of ['heikin-ashi', 'renko', 'line-break', 'range-bars', 'volume-bars', 'delta-bars'] as const) {
        ctrl.setChartType(derivedType);
        expect((ctrl as any).indicatorSeriesMap.size, `Indicator should stay active on ${derivedType}`).toBeGreaterThan(0);

        const last = shiftedCandles[shiftedCandles.length - 1];
        const ok = ctrl.updateCandle({
          ...last,
          close: last.close + 3,
          high: Math.max(last.high, last.close + 3),
          volume: last.volume + 25,
        });
        expect(ok).toBe(true);
      }

      // Changing lineBreakCount via applySettings recomputes line-break series immediately
      ctrl.setChartType('line-break');
      ctrl.applySettings({ lineBreakCount: 1 });
      const count1Bars = (ctrl as any).renderedTimeSecs.length;
      ctrl.applySettings({ lineBreakCount: 6 });
      const count6Bars = (ctrl as any).renderedTimeSecs.length;
      expect(count1Bars).toBeGreaterThanOrEqual(count6Bars);
    } finally {
      ctrl.dispose();
      container.remove();
    }
  });
});
