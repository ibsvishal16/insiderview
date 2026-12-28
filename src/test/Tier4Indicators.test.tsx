import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  calculateAdLineSeries,
  calculateAwesomeOscillator,
  calculateBollingerWidthAndPctB,
  calculateCmfPoints,
  calculateRocPoints,
  calculateRvolSeries,
  clearIndicatorComputeCache,
  computeAutoFib,
  computeCandlePatterns,
  computeIndicatorSeries,
  computeLinRegChannel,
  computeZigZag,
  formatIndicatorDisplayName,
} from '../chart-engine';
import { IndicatorQuickToolbar } from '../components/chart/IndicatorQuickToolbar';
import { IndicatorSettingsModal } from '../components/chart/IndicatorSettingsModal';
import { IndicatorsModal } from '../components/chart/IndicatorsModal';
import {
  Tier4ProOverlay,
  type Tier4ProOverlayHandle,
} from '../components/chart/Tier4ProOverlay';
import { Tier4ProSettingsModal } from '../components/chart/Tier4ProSettingsModal';
import { MOBILE_UNSUPPORTED_INDICATOR_IDS } from '../mobile/app/mobileAppConstants';
import {
  sanitizeAutoFibSettings,
  sanitizeCandlePatternsSettings,
  sanitizeLinRegChannelSettings,
  sanitizeUserWorkspacePreferences,
  sanitizeZigZagSettings,
} from '../store/sanitizers';
import { useAppStore } from '../store/useAppStore';
import {
  DEFAULT_AUTO_FIB_SETTINGS,
  DEFAULT_CANDLE_PATTERNS_SETTINGS,
  DEFAULT_LINREG_CHANNEL_SETTINGS,
  DEFAULT_ZIGZAG_SETTINGS,
  type CanonicalCandle,
  type IndicatorConfig,
  type IndicatorTypeId,
} from '../types/market';

const MS_PER_MIN = 60_000;
const BASE_MS = Date.UTC(2026, 4, 1, 9, 30);

function makeCandle(
  openTimeMs: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume = 1000,
  timeframe = '15m',
): CanonicalCandle {
  return {
    symbol: 'BTCUSDT',
    timeframe,
    openTimeMs,
    open,
    high,
    low,
    close,
    volume,
    isComplete: true,
    source: 'test',
    ingestedAt: new Date(openTimeMs).toISOString(),
  };
}

function makeMultiSwingCandles(count = 160, startMs = BASE_MS): CanonicalCandle[] {
  const out: CanonicalCandle[] = [];
  let price = 100;
  for (let i = 0; i < count; i += 1) {
    // Deterministic multi-swing price path with volume bursts
    const wave = Math.sin(i * 0.14) * 2.4 + Math.cos(i * 0.05) * 1.1;
    const open = price;
    const close = Math.max(20, open + wave);
    const high = Math.max(open, close) + 1.2 + (i % 4) * 0.25;
    const low = Math.max(5, Math.min(open, close) - 1.2 - (i % 3) * 0.25);
    const vol = 900 + (i % 9) * 220 + (i % 17 === 0 ? 3200 : 0);
    out.push(makeCandle(startMs + i * 15 * MS_PER_MIN, open, high, low, close, vol, '15m'));
    price = close;
  }
  return out;
}

function makeMockCtx(): CanvasRenderingContext2D {
  return {
    save: vi.fn(),
    restore: vi.fn(),
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    arc: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    closePath: vi.fn(),
    stroke: vi.fn(),
    fill: vi.fn(),
    setLineDash: vi.fn(),
    fillText: vi.fn(),
    measureText: vi.fn().mockReturnValue({ width: 58 }),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'middle',
  } as unknown as CanvasRenderingContext2D;
}

describe('Tier 4 Pro Indicators (7 Oscillators + 4 Geometric Canvas Overlays)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    clearIndicatorComputeCache();
    useAppStore.getState().closeIndicatorSettingsModal();
    useAppStore.setState({
      indicators: [],
      indicatorTemplates: [],
      isIndicatorsModalOpen: false,
      selectedIndicatorId: null,
      autoFibSettings: sanitizeAutoFibSettings(DEFAULT_AUTO_FIB_SETTINGS),
      candlePatternsSettings: sanitizeCandlePatternsSettings(DEFAULT_CANDLE_PATTERNS_SETTINGS),
      linRegChannelSettings: sanitizeLinRegChannelSettings(DEFAULT_LINREG_CHANNEL_SETTINGS),
      zigZagSettings: sanitizeZigZagSettings(DEFAULT_ZIGZAG_SETTINGS),
      tier4OverlaySettingsTarget: null,
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('verifies exact mathematical formulas for all 7 Tier 4 oscillators (RVOL, CMF, A/D Line, AO, ROC, BBW, %B)', () => {
    // 1. RVOL — Same Time-of-Day mode (4 prior days at 09:30 UTC with vol=1000, day 5 with vol=3000 => RVOL = 3.00x surge)
    const rvolTodCandles: CanonicalCandle[] = [0, 1, 2, 3, 4].map((day) => {
      const ts = Date.UTC(2026, 4, 1 + day, 9, 30);
      const vol = day === 4 ? 3000 : 1000;
      return makeCandle(ts, 100, 102, 99, 101, vol, '15m');
    });
    const rvolTod = calculateRvolSeries(rvolTodCandles, 20, 2.0, true);
    expect(rvolTod.ratio).toHaveLength(5);
    expect(rvolTod.ratio[4].value).toBeCloseTo(3.0, 2);
    expect(rvolTod.histogram[4].color).toBe('#F59E0B'); // Surge color >= 2.0x
    expect(rvolTod.baseline[4].value).toBe(1.0);
    expect(rvolTod.thresholdLine[4].value).toBe(2.0);

    // RVOL — Rolling mode (prior 4 bars vol=500, bar 5 vol=250 => RVOL = 0.50x neutral)
    const rvolRollCandles: CanonicalCandle[] = [500, 500, 500, 500, 250].map((vol, i) =>
      makeCandle(BASE_MS + i * 15 * MS_PER_MIN, 100, 102, 99, 101, vol),
    );
    const rvolRoll = calculateRvolSeries(rvolRollCandles, 4, 2.0, false);
    expect(rvolRoll.ratio[4].value).toBeCloseTo(0.5, 2);
    expect(rvolRoll.histogram[4].color).toContain('rgba(120, 123, 134');

    // 2. CMF — closes at exact High (+1.0 MFM) vs closes at exact Low (-1.0 MFM)
    const allHighCloses = Array.from({ length: 22 }, (_, i) =>
      makeCandle(BASE_MS + i * 60_000, 100, 110, 90, 110, 500),
    );
    const cmfPos = calculateCmfPoints(allHighCloses, 20);
    expect(cmfPos).toHaveLength(3);
    expect(cmfPos[cmfPos.length - 1].value).toBeCloseTo(1.0, 8);

    const allLowCloses = Array.from({ length: 22 }, (_, i) =>
      makeCandle(BASE_MS + i * 60_000, 100, 110, 90, 90, 500),
    );
    const cmfNeg = calculateCmfPoints(allLowCloses, 20);
    expect(cmfNeg[cmfNeg.length - 1].value).toBeCloseTo(-1.0, 8);

    // 3. A/D Line + Signal SMA — exact hand-verified values
    // Bar 0: H=110, L=90, C=110 (MFM=+1), V=100 -> AD=100
    // Bar 1: H=110, L=90, C=100 (MFM=0),  V=500 -> AD=100
    // Bar 2: H=110, L=90, C=90  (MFM=-1), V=40 -> AD=60
    const adCandles = [
      makeCandle(BASE_MS, 100, 110, 90, 110, 100),
      makeCandle(BASE_MS + 60_000, 100, 110, 90, 100, 500),
      makeCandle(BASE_MS + 120_000, 100, 110, 90, 90, 40),
    ];
    const adRes = calculateAdLineSeries(adCandles, 2);
    expect(adRes.adLine.map((p) => p.value)).toEqual([100, 100, 60]);
    expect(adRes.signal.map((p) => p.value)).toEqual([100, 80]);

    // 4. Awesome Oscillator (5/34 HL2 SMA) — rising ramp gives positive AO, reversal flips histogram red
    const aoCandles: CanonicalCandle[] = [];
    for (let i = 0; i < 45; i += 1) {
      const mid = i < 38 ? 100 + i * 2 : 174 - (i - 37) * 6;
      aoCandles.push(makeCandle(BASE_MS + i * 60_000, mid - 1, mid + 2, mid - 2, mid + 1, 1000));
    }
    const aoRes = calculateAwesomeOscillator(aoCandles, 5, 34);
    expect(aoRes.ao).toHaveLength(45 - 33);
    expect(aoRes.ao[0].value).toBeGreaterThan(0);
    expect(aoRes.histogram[0].color).toBe('rgba(8, 153, 129, 0.85)');
    expect(aoRes.histogram[aoRes.histogram.length - 1].color).toBe('rgba(242, 54, 69, 0.85)');
    expect(aoRes.zero[0].value).toBe(0);

    // 5. ROC (%) — 100 -> 125 over 5 bars = +25%
    const rocCandles = [100, 102, 105, 110, 118, 125].map((c, i) =>
      makeCandle(BASE_MS + i * 60_000, c - 1, c + 1, c - 1, c, 1000),
    );
    const roc = calculateRocPoints(rocCandles, 5);
    expect(roc).toHaveLength(1);
    expect(roc[0].value).toBeCloseTo(25.0, 8);

    // 6 & 7. BBW (%) & %B — flat series gives BBW=0, %B=0.5; breakout above upper band gives %B > 1
    const flatCandles = Array.from({ length: 25 }, (_, i) =>
      makeCandle(BASE_MS + i * 60_000, 100, 100, 100, 100, 1000),
    );
    const bbFlat = calculateBollingerWidthAndPctB(flatCandles, 20, 2);
    expect(bbFlat.bbw).toHaveLength(6);
    expect(bbFlat.bbw[0].value).toBeCloseTo(0, 8);
    expect(bbFlat.pctB[0].value).toBeCloseTo(0.5, 8);

    const spikeCandles = [
      ...Array.from({ length: 24 }, (_, i) =>
        makeCandle(BASE_MS + i * 60_000, 100, 101, 99, 100 + (i % 2 === 0 ? 0.5 : -0.5), 1000),
      ),
      makeCandle(BASE_MS + 24 * 60_000, 100, 125, 100, 120, 2000),
    ];
    const bbSpike = calculateBollingerWidthAndPctB(spikeCandles, 20, 2);
    expect(bbSpike.bbw[bbSpike.bbw.length - 1].value).toBeGreaterThan(10);
    expect(bbSpike.pctB[bbSpike.pctB.length - 1].value).toBeGreaterThan(1.0);
  });

  it('maintains < 1e-8 incremental checkpoint parity on live tail ticks & bar rollovers for ALL 7 Tier 4 oscillators', () => {
    const fullCandles = makeMultiSwingCandles(140);
    const configs: IndicatorConfig[] = [
      { id: 't4-rvol', typeId: 'rvol', name: 'RVOL (20)', enabled: true, color: '#F59E0B', params: { period: 20, threshold: 2, timeOfDay: 1 } },
      { id: 't4-cmf', typeId: 'cmf', name: 'CMF (20)', enabled: true, color: '#10B981', params: { period: 20 } },
      { id: 't4-ad', typeId: 'ad_line', name: 'A/D Line (20)', enabled: true, color: '#22D3EE', params: { smaPeriod: 20 } },
      { id: 't4-ao', typeId: 'ao', name: 'AO (5, 34)', enabled: true, color: '#089981', params: { fastPeriod: 5, slowPeriod: 34 } },
      { id: 't4-roc', typeId: 'roc', name: 'ROC (9)', enabled: true, color: '#3B82F6', params: { period: 9 } },
      { id: 't4-bbw', typeId: 'bbw', name: 'BBW (20, 2)', enabled: true, color: '#A855F7', params: { period: 20, stdDev: 2 } },
      { id: 't4-bbpct', typeId: 'bb_pct_b', name: '%B (20, 2)', enabled: true, color: '#06B6D4', params: { period: 20, stdDev: 2 } },
    ];

    const assertSeriesParity = (
      a: NonNullable<ReturnType<typeof computeIndicatorSeries>>,
      b: NonNullable<ReturnType<typeof computeIndicatorSeries>>,
      label: string,
    ) => {
      expect(a.lines.map((l) => l.key), `${label} line keys`).toEqual(b.lines.map((l) => l.key));
      for (let li = 0; li < a.lines.length; li += 1) {
        const la = a.lines[li].data;
        const lb = b.lines[li].data;
        const k = a.lines[li].key;
        expect(la.length, `${label} line[${k}] length`).toBe(lb.length);
        for (let i = Math.max(0, la.length - 5); i < la.length; i += 1) {
          expect(la[i].time, `${label} line[${k}][${i}].time`).toBe(lb[i].time);
          expect(Math.abs(la[i].value - lb[i].value), `${label} line[${k}][${i}].value`).toBeLessThan(1e-8);
        }
      }
      if (a.histograms || b.histograms) {
        expect(a.histograms?.length, `${label} hist count`).toBe(b.histograms?.length);
        const ha = a.histograms?.[0]?.data ?? [];
        const hb = b.histograms?.[0]?.data ?? [];
        expect(ha.length, `${label} hist len`).toBe(hb.length);
        for (let i = Math.max(0, ha.length - 5); i < ha.length; i += 1) {
          expect(Math.abs(ha[i].value - hb[i].value), `${label} hist[${i}]`).toBeLessThan(1e-8);
          expect(ha[i].color, `${label} hist[${i}].color`).toBe(hb[i].color);
        }
      }
    };

    const baseSlice = fullCandles.slice(0, 120);
    // Warm checkpoint cache on first 120 bars
    for (const cfg of configs) {
      expect(computeIndicatorSeries(baseSlice, cfg), `${cfg.id} initial`).not.toBeNull();
    }

    // Step A: Intra-bar live tick update on bar 119
    const tickUpdate = baseSlice.slice();
    const last = tickUpdate[119];
    tickUpdate[119] = {
      ...last,
      high: last.high + 4.5,
      close: last.close + 3.2,
      volume: last.volume + 1850,
    };
    const incA = new Map(configs.map((c) => [c.id, computeIndicatorSeries(tickUpdate, c)!]));

    // Step B: Bar rollover to 121 bars
    const rolled = [...tickUpdate, fullCandles[120]];
    const incB = new Map(configs.map((c) => [c.id, computeIndicatorSeries(rolled, c)!]));

    // Step C: Live tick on newly rolled bar 120
    const rolledTick = rolled.slice();
    rolledTick[120] = {
      ...rolledTick[120],
      low: rolledTick[120].low - 3.8,
      close: rolledTick[120].close - 2.9,
      volume: rolledTick[120].volume + 920,
    };
    const incC = new Map(configs.map((c) => [c.id, computeIndicatorSeries(rolledTick, c)!]));

    // Compare all 3 against completely fresh uncached recomputations
    clearIndicatorComputeCache();
    for (const cfg of configs) {
      assertSeriesParity(incA.get(cfg.id)!, computeIndicatorSeries(tickUpdate, cfg)!, `${cfg.typeId} intra-bar tick`);
      clearIndicatorComputeCache();
      assertSeriesParity(incB.get(cfg.id)!, computeIndicatorSeries(rolled, cfg)!, `${cfg.typeId} bar rollover`);
      clearIndicatorComputeCache();
      assertSeriesParity(incC.get(cfg.id)!, computeIndicatorSeries(rolledTick, cfg)!, `${cfg.typeId} rolled tick`);
      clearIndicatorComputeCache();
    }
  });

  it('computes Auto Fibonacci Retracement & Extensions accurately (bullish/bearish, Golden Pocket, reverse, custom coords)', () => {
    // Bullish impulse: Low=100 at bar 2, High=200 at bar 14
    const candles = Array.from({ length: 20 }, (_, i) => {
      const price = i <= 2 ? 110 - i * 5 : i <= 14 ? 100 + ((i - 2) / 12) * 100 : 200 - (i - 14) * 4;
      return makeCandle(
        BASE_MS + i * 15 * MS_PER_MIN,
        price,
        i === 14 ? 200 : Math.min(198, price + 1),
        i === 2 ? 100 : Math.max(102, price - 1),
        price,
        1000,
      );
    });

    const bullFib = computeAutoFib(
      candles,
      sanitizeAutoFibSettings({
        ...DEFAULT_AUTO_FIB_SETTINGS,
        enabled: true,
        lookbackBars: 50,
        showExtensions: true,
      }),
    );
    expect(bullFib).not.toBeNull();
    expect(bullFib!.direction).toBe('bullish');
    expect(bullFib!.anchorHighPrice).toBe(200);
    expect(bullFib!.anchorLowPrice).toBe(100);
    expect(bullFib!.levels).toHaveLength(9); // 7 base + 2 extensions
    expect(bullFib!.levels.find((l) => l.ratio === 0)?.price).toBeCloseTo(200, 6);
    expect(bullFib!.levels.find((l) => l.ratio === 0.5)?.price).toBeCloseTo(150, 6);
    expect(bullFib!.levels.find((l) => l.ratio === 0.618)?.price).toBeCloseTo(138.2, 6);
    expect(bullFib!.levels.find((l) => l.ratio === 1)?.price).toBeCloseTo(100, 6);
    expect(bullFib!.levels.find((l) => l.ratio === 1.618)?.price).toBeCloseTo(38.2, 6);
    expect(bullFib!.goldenPocketTop).toBeCloseTo(138.2, 6);
    expect(bullFib!.goldenPocketBottom).toBeCloseTo(135.0, 6);

    // Reverse direction flips 0 to Low=100 and 1 to High=200
    const revFib = computeAutoFib(
      candles,
      sanitizeAutoFibSettings({
        ...DEFAULT_AUTO_FIB_SETTINGS,
        enabled: true,
        reverseDirection: true,
        showExtensions: false,
      }),
    );
    expect(revFib!.direction).toBe('bearish');
    expect(revFib!.levels).toHaveLength(7);
    expect(revFib!.levels.find((l) => l.ratio === 0)?.price).toBeCloseTo(100, 6);
    expect(revFib!.levels.find((l) => l.ratio === 0.618)?.price).toBeCloseTo(161.8, 6);

    // Custom manual coordinates override anchor High & Low
    const customFib = computeAutoFib(
      candles,
      sanitizeAutoFibSettings({
        ...DEFAULT_AUTO_FIB_SETTINGS,
        enabled: true,
        coordinateMode: 'custom',
        customHighPrice: 500,
        customLowPrice: 300,
      }),
    );
    expect(customFib!.isCustomCoords).toBe(true);
    expect(customFib!.anchorHighPrice).toBe(500);
    expect(customFib!.anchorLowPrice).toBe(300);
    expect(customFib!.levels.find((l) => l.ratio === 0.5)?.price).toBeCloseTo(400, 6);
  });

  it('detects all 8 Candlestick Patterns accurately with direction filtering and maxLabels cap', () => {
    const candles: CanonicalCandle[] = [];
    let t = BASE_MS;
    const push = (o: number, h: number, l: number, c: number) => {
      candles.push(makeCandle(t, o, h, l, c, 1000));
      t += 15 * MS_PER_MIN;
    };

    // Baseline moderate bars (ATR ~ 4)
    for (let i = 0; i < 10; i += 1) {
      push(100, 102, 98, 100.5);
    }
    // 1. Bullish Engulfing
    push(101, 101.5, 98.5, 99); // bear body=2
    push(98.5, 103.5, 98, 103); // bull body=4.5 engulfs prev
    // 2. Bearish Engulfing
    push(103, 105.5, 102.5, 105); // bull body=2
    push(105.5, 106, 100.5, 101); // bear body=4.5 engulfs prev
    // 3. Hammer (long lower wick >= 2*body, small upper wick)
    push(100, 100.2, 93, 99); // body=1, lowerWick=6, upperWick=0.2
    // 4. Shooting Star (long upper wick >= 2*body, small lower wick)
    push(102, 109, 101.8, 103); // body=1, upperWick=6, lowerWick=0.2
    // 5. Morning Star (3-bar: big bear, tiny middle, big bull closing >= midpoint)
    push(105, 105.5, 98.5, 99); // p2 bear body=6, mid=102
    push(98.8, 99.6, 98.2, 99.1); // p1 tiny body=0.3
    push(99.2, 104.5, 99, 104); // c bull close=104 >= 102
    // 6. Evening Star (3-bar: big bull, tiny middle, big bear closing <= midpoint)
    push(100, 106.5, 99.5, 106); // p2 bull body=6, mid=103
    push(106.1, 106.8, 105.7, 105.9); // p1 tiny body=0.2
    push(105.8, 106, 100.5, 101); // c bear close=101 <= 103
    // 7. Inside Bar (strictly inside prior wide range)
    push(100, 108, 96, 105); // wide mother bar (range=12)
    push(102, 105, 100, 103.5); // inside bar (high<108, low>96)
    // 8. Doji (tiny body <= 10% of range)
    push(103, 107, 99, 103.2); // range=8, body=0.2

    const allRes = computeCandlePatterns(
      candles,
      sanitizeCandlePatternsSettings({
        ...DEFAULT_CANDLE_PATTERNS_SETTINGS,
        enabled: true,
        trendFilter: false,
        directionFilter: 'all',
        maxLabels: 50,
      }),
    );
    expect(allRes).not.toBeNull();
    const kinds = new Set(allRes!.patterns.map((p) => p.kind));
    expect(kinds.has('bull_engulfing')).toBe(true);
    expect(kinds.has('bear_engulfing')).toBe(true);
    expect(kinds.has('hammer')).toBe(true);
    expect(kinds.has('shooting_star')).toBe(true);
    expect(kinds.has('morning_star')).toBe(true);
    expect(kinds.has('evening_star')).toBe(true);
    expect(kinds.has('inside_bar')).toBe(true);
    expect(kinds.has('doji')).toBe(true);

    // Direction filter: bullish only
    const bullOnly = computeCandlePatterns(
      candles,
      sanitizeCandlePatternsSettings({
        ...DEFAULT_CANDLE_PATTERNS_SETTINGS,
        enabled: true,
        trendFilter: false,
        directionFilter: 'bullish',
      }),
    );
    expect(bullOnly!.bearishCount).toBe(0);
    expect(bullOnly!.neutralCount).toBe(0);
    expect(bullOnly!.bullishCount).toBeGreaterThanOrEqual(3);

    // maxLabels cap (clamped min 5)
    const capped = computeCandlePatterns(
      candles,
      sanitizeCandlePatternsSettings({
        ...DEFAULT_CANDLE_PATTERNS_SETTINGS,
        enabled: true,
        trendFilter: false,
        maxLabels: 5,
      }),
    );
    expect(capped!.patterns.length).toBeLessThanOrEqual(5);
  });

  it('computes exact OLS Linear Regression Channel, Pearson R² and ZigZag (Percent & ATR modes)', () => {
    // 1. Perfect linear ramp y = 100 + 2*x => slope=2, stdDev=0, R²=1.0
    const linearCandles = Array.from({ length: 40 }, (_, i) => {
      const close = 100 + 2 * i;
      return makeCandle(BASE_MS + i * 15 * MS_PER_MIN, close - 1, close + 1, close - 1, close, 1000);
    });
    const exactLr = computeLinRegChannel(
      linearCandles,
      sanitizeLinRegChannelSettings({
        ...DEFAULT_LINREG_CHANNEL_SETTINGS,
        enabled: true,
        length: 30,
        source: 'close',
      }),
    );
    expect(exactLr).not.toBeNull();
    expect(exactLr!.lengthUsed).toBe(30);
    expect(exactLr!.slope).toBeCloseTo(2.0, 8);
    expect(exactLr!.stdDev).toBeCloseTo(0, 8);
    expect(exactLr!.rSquared).toBeCloseTo(1.0, 8);
    expect(exactLr!.midStart).toBeCloseTo(120, 6);
    expect(exactLr!.midEnd).toBeCloseTo(178, 6);

    // Noisy ramp with asymmetric ±2.5σ / ±1.5σ rails + custom length override
    const noisyCandles = linearCandles.map((c, i) => ({
      ...c,
      close: c.close + (i % 2 === 0 ? 3 : -3),
    }));
    const noisyLr = computeLinRegChannel(
      noisyCandles,
      sanitizeLinRegChannelSettings({
        ...DEFAULT_LINREG_CHANNEL_SETTINGS,
        enabled: true,
        coordinateMode: 'custom',
        customLength: 20,
        upperMult: 2.5,
        lowerMult: 1.5,
      }),
    );
    expect(noisyLr!.lengthUsed).toBe(20);
    expect(noisyLr!.stdDev).toBeGreaterThan(2);
    expect(noisyLr!.rSquared).toBeGreaterThan(0.8);
    expect(noisyLr!.rSquared).toBeLessThan(1.0);
    expect(noisyLr!.upperEnd - noisyLr!.midEnd).toBeCloseTo(2.5 * noisyLr!.stdDev, 6);
    expect(noisyLr!.midEnd - noisyLr!.lowerEnd).toBeCloseTo(1.5 * noisyLr!.stdDev, 6);

    // 2. ZigZag — Percent mode with clear +/-15% swings
    const waypoints = [100, 104, 108, 114, 120, 116, 110, 104, 98, 105, 113, 122, 132, 126, 118, 110, 102, 109, 117, 125];
    const zzCandles = waypoints.map((p, i) =>
      makeCandle(BASE_MS + i * 15 * MS_PER_MIN, p, p + 1, p - 1, p, 1000),
    );
    const zzPct = computeZigZag(
      zzCandles,
      sanitizeZigZagSettings({
        ...DEFAULT_ZIGZAG_SETTINGS,
        enabled: true,
        mode: 'percent',
        deviationPct: 5,
        depth: 2,
        showUnconfirmedLeg: true,
      }),
    );
    expect(zzPct).not.toBeNull();
    expect(zzPct!.pivots.length).toBeGreaterThanOrEqual(4);
    expect(zzPct!.legs.length).toBe(zzPct!.pivots.length - 1);
    // Strict alternation of High & Low pivots
    for (let i = 1; i < zzPct!.pivots.length; i += 1) {
      expect(zzPct!.pivots[i].kind).not.toBe(zzPct!.pivots[i - 1].kind);
    }
    expect(zzPct!.pivots[zzPct!.pivots.length - 1].confirmed).toBe(false);

    // showUnconfirmedLeg = false drops trailing unconfirmed pivot
    const zzConfirmedOnly = computeZigZag(
      zzCandles,
      sanitizeZigZagSettings({
        ...DEFAULT_ZIGZAG_SETTINGS,
        enabled: true,
        mode: 'percent',
        deviationPct: 5,
        depth: 2,
        showUnconfirmedLeg: false,
      }),
    );
    expect(zzConfirmedOnly!.pivots.every((p) => p.confirmed)).toBe(true);

    // ATR adaptive mode
    const zzAtr = computeZigZag(
      makeMultiSwingCandles(120),
      sanitizeZigZagSettings({
        ...DEFAULT_ZIGZAG_SETTINGS,
        enabled: true,
        mode: 'atr',
        atrMult: 2.0,
        depth: 3,
      }),
    );
    expect(zzAtr).not.toBeNull();
    expect(zzAtr!.legs.length).toBeGreaterThanOrEqual(2);
  });

  it('renders Tier4ProOverlay canvas, executes two-pass hitTestPoint (lines/badges vs shaded regions) and HUD double-click', () => {
    const mockCtx = makeMockCtx();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(mockCtx);

    const candles = makeMultiSwingCandles(80);
    const t0 = Math.floor(candles[0].openTimeMs / 1000);
    const tEnd = Math.floor(candles[candles.length - 1].openTimeMs / 1000);
    const minP = Math.min(...candles.map((c) => c.low));
    const maxP = Math.max(...candles.map((c) => c.high));

    const mockController = {
      timeToCoordinate: (sec: number) => 40 + ((sec - t0) / Math.max(1, tEnd - t0)) * 720,
      priceToCoordinate: (price: number) => 380 - ((price - minP) / Math.max(1e-6, maxP - minP)) * 340,
      subscribeViewportChange: () => () => undefined,
    };

    const overlayRef = React.createRef<Tier4ProOverlayHandle>();
    const onOpenSettings = vi.fn();
    const hudContainer = document.createElement('div');
    document.body.appendChild(hudContainer);

    const fibSettings = sanitizeAutoFibSettings({
      ...DEFAULT_AUTO_FIB_SETTINGS,
      enabled: true,
      lookbackBars: 80,
      showGoldenPocket: true,
    });
    const lrSettings = sanitizeLinRegChannelSettings({
      ...DEFAULT_LINREG_CHANNEL_SETTINGS,
      enabled: true,
      length: 50,
    });
    const zzSettings = sanitizeZigZagSettings({
      ...DEFAULT_ZIGZAG_SETTINGS,
      enabled: true,
      mode: 'percent',
      deviationPct: 3,
      depth: 3,
    });
    const patSettings = sanitizeCandlePatternsSettings({
      ...DEFAULT_CANDLE_PATTERNS_SETTINGS,
      enabled: true,
      trendFilter: false,
    });

    render(
      <Tier4ProOverlay
        ref={overlayRef}
        controllerRef={{ current: mockController as never }}
        plotBounds={{ left: 0, top: 0, width: 800, height: 420 }}
        candles={candles}
        selectedSymbol="BTCUSDT"
        activeTimeframe="15m"
        effectivePrecision={2}
        autoFibSettings={fibSettings}
        candlePatternsSettings={patSettings}
        linRegChannelSettings={lrSettings}
        zigZagSettings={zzSettings}
        appTheme="dark"
        onOpenSettings={onOpenSettings}
        hudPortalContainer={hudContainer}
      />,
    );

    expect(screen.getByTestId('tier4-pro-overlay-canvas')).toBeTruthy();
    expect(mockCtx.stroke).toHaveBeenCalled();

    const bundle = overlayRef.current!.getComputedBundle();
    expect(bundle.autoFib).not.toBeNull();
    expect(bundle.linRegChannel).not.toBeNull();
    expect(bundle.zigZag).not.toBeNull();

    // Pass 1 hit-test: directly on Auto Fib 0.5 level line
    const fib50 = bundle.autoFib!.levels.find((l) => l.ratio === 0.5)!;
    const fibY = mockController.priceToCoordinate(fib50.price);
    const fibHit = overlayRef.current!.hitTestPoint(650, fibY, false);
    expect(fibHit).toBe('auto_fib');

    // Pass 1 vs Pass 2 hit-test: Golden Pocket interior (midpoint between 0.618 and 0.65, far from both rails)
    // Enable ONLY Auto Fib in a dedicated render to guarantee clean Pass 1 (null) vs Pass 2 ('auto_fib') check
    cleanup();
    const fibOnlyRef = React.createRef<Tier4ProOverlayHandle>();
    const wideFib = sanitizeAutoFibSettings({
      ...DEFAULT_AUTO_FIB_SETTINGS,
      enabled: true,
      coordinateMode: 'custom',
      customHighPrice: 1100,
      customLowPrice: 100,
      showGoldenPocket: true,
      showDiagonalLeg: false,
    });
    const wideCtrl = {
      timeToCoordinate: (sec: number) => 40 + ((sec - t0) / Math.max(1, tEnd - t0)) * 720,
      priceToCoordinate: (price: number) => 1100 - price,
      subscribeViewportChange: () => () => undefined,
    };
    render(
      <Tier4ProOverlay
        ref={fibOnlyRef}
        controllerRef={{ current: wideCtrl as never }}
        plotBounds={{ left: 0, top: 0, width: 800, height: 1000 }}
        candles={candles}
        selectedSymbol="BTCUSDT"
        activeTimeframe="15m"
        effectivePrecision={2}
        autoFibSettings={wideFib}
        candlePatternsSettings={DEFAULT_CANDLE_PATTERNS_SETTINGS}
        linRegChannelSettings={DEFAULT_LINREG_CHANNEL_SETTINGS}
        zigZagSettings={DEFAULT_ZIGZAG_SETTINGS}
        appTheme="dark"
        onOpenSettings={onOpenSettings}
        hudPortalContainer={hudContainer}
      />,
    );
    const gpBundle = fibOnlyRef.current!.getComputedBundle().autoFib!;
    expect(gpBundle.isCustomCoords).toBe(true);
    // Golden pocket span = 0.032 * 1000 = 32px => center is 16px from 0.618 line (> 8px line tolerance)
    const gpCenterY = 1100 - (gpBundle.goldenPocketTop + gpBundle.goldenPocketBottom) / 2;
    expect(fibOnlyRef.current!.hitTestPoint(600, gpCenterY, false)).toBeNull();
    expect(fibOnlyRef.current!.hitTestPoint(600, gpCenterY, true)).toBe('auto_fib');

    // HUD legend row double-click opens settings
    const fibRow = hudContainer.querySelector('[data-testid="auto-fib-legend-row"]') as HTMLElement;
    expect(fibRow).toBeTruthy();
    fireEvent.doubleClick(fibRow);
    expect(onOpenSettings).toHaveBeenCalledWith('auto_fib');

    document.body.removeChild(hudContainer);
  });

  it('supports Tier4ProSettingsModal movable header drag, portaled dropdowns, Escape-first close, and Reset Defaults', () => {
    const onUpdateAutoFib = vi.fn();
    const onResetAutoFib = vi.fn();
    const onClose = vi.fn();

    render(
      <Tier4ProSettingsModal
        target="auto_fib"
        autoFibSettings={sanitizeAutoFibSettings({ ...DEFAULT_AUTO_FIB_SETTINGS, enabled: true })}
        candlePatternsSettings={DEFAULT_CANDLE_PATTERNS_SETTINGS}
        linRegChannelSettings={DEFAULT_LINREG_CHANNEL_SETTINGS}
        zigZagSettings={DEFAULT_ZIGZAG_SETTINGS}
        activeTimeframe="15m"
        effectivePrecision={2}
        appTheme="dark"
        onUpdateAutoFib={onUpdateAutoFib}
        onResetAutoFib={onResetAutoFib}
        onUpdateCandlePatterns={vi.fn()}
        onResetCandlePatterns={vi.fn()}
        onUpdateLinRegChannel={vi.fn()}
        onResetLinRegChannel={vi.fn()}
        onUpdateZigZag={vi.fn()}
        onResetZigZag={vi.fn()}
        onClose={onClose}
      />,
    );

    const modal = screen.getByTestId('tier4-pro-settings-modal');
    const header = screen.getByTestId('tier4-pro-settings-header');
    expect(modal).toBeTruthy();

    // Movable header drag (applies translate3d transform via useDraggableModal)
    fireEvent.mouseDown(header, { button: 0, clientX: 200, clientY: 120 });
    fireEvent.mouseMove(window, { clientX: 290, clientY: 180 });
    fireEvent.mouseUp(window);
    expect(modal.style.transform).toContain('translate3d(');

    // Portaled dropdown: change Fib lookback from 120 to 200
    fireEvent.click(screen.getByTestId('tier4-fib-lookback-dropdown'));
    fireEvent.click(screen.getByText('Last 200 Bars (Swing)'));
    expect(onUpdateAutoFib).toHaveBeenCalledWith({ lookbackBars: 200 });

    // Escape-first behavior: open dropdown -> 1st Escape closes dropdown only, 2nd Escape closes modal
    fireEvent.click(screen.getByTestId('tier4-fib-labelpos-dropdown'));
    expect(screen.getByText('Left Edge')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByText('Left Edge')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    // Visibility tab + preset dropdown
    fireEvent.click(screen.getByTestId('tier4-tab-visibility'));
    fireEvent.click(screen.getByTestId('tier4-vis-preset-dropdown'));
    fireEvent.click(screen.getByText('Daily & Above (≥ 1D)'));
    expect(onUpdateAutoFib).toHaveBeenCalledWith(
      expect.objectContaining({
        visibility: expect.objectContaining({
          minutes: expect.objectContaining({ enabled: false }),
          days: expect.objectContaining({ enabled: true }),
        }),
      }),
    );

    // Reset Defaults button
    fireEvent.click(screen.getByTestId('tier4-pro-reset-btn'));
    expect(onResetAutoFib).toHaveBeenCalledTimes(1);

    // 2nd Escape closes modal
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('lists all 11 Tier 4 indicators in IndicatorsModal, wires IndicatorSettingsModal, QuickToolbar, Templates, Persistence & clearAllIndicators', () => {
    // 1. IndicatorsModal lists all 4 Overlays and 7 Oscillators and toggles them
    useAppStore.setState({ isIndicatorsModalOpen: true });
    render(<IndicatorsModal />);

    // Overlays sub-tab
    fireEvent.click(screen.getByTestId('indicators-subtab-overlays'));
    for (const id of ['auto_fib', 'candle_patterns', 'linreg_channel', 'zigzag']) {
      expect(screen.getByTestId(`script-row-${id}`), `${id} in Overlays`).toBeTruthy();
    }
    fireEvent.click(screen.getByTestId('script-row-auto_fib'));
    fireEvent.click(screen.getByTestId('script-row-zigzag'));
    expect(useAppStore.getState().autoFibSettings.enabled).toBe(true);
    expect(useAppStore.getState().zigZagSettings.enabled).toBe(true);

    // Oscillators sub-tab
    fireEvent.click(screen.getByTestId('indicators-subtab-oscillators'));
    for (const id of ['rvol', 'cmf', 'ad_line', 'ao', 'roc', 'bbw', 'bb_pct_b']) {
      expect(screen.getByTestId(`script-row-${id}`), `${id} in Oscillators`).toBeTruthy();
    }
    fireEvent.click(screen.getByTestId('script-row-rvol'));
    fireEvent.click(screen.getByTestId('script-row-ad_line'));
    expect(useAppStore.getState().indicators.some((i) => i.typeId === 'rvol')).toBe(true);
    expect(useAppStore.getState().indicators.some((i) => i.typeId === 'ad_line')).toBe(true);
    cleanup();

    // 2. Display name formatting for all 7 Tier 4 oscillators
    const typeIds: IndicatorTypeId[] = ['rvol', 'cmf', 'ad_line', 'ao', 'roc', 'bbw', 'bb_pct_b'];
    for (const tid of typeIds) {
      const label = formatIndicatorDisplayName(tid, {});
      expect(label.length).toBeGreaterThan(2);
    }

    // 3. IndicatorSettingsModal opens for A/D Line with multi-line 'ad' & 'signal' Appearance rows
    const adInd = useAppStore.getState().indicators.find((i) => i.typeId === 'ad_line')!;
    render(<IndicatorSettingsModal />);
    act(() => {
      useAppStore.getState().openIndicatorSettingsModal(adInd.id);
    });
    expect(screen.getByTestId('indicator-settings-modal')).toBeTruthy();
    fireEvent.click(screen.getByTestId('indicator-tab-appearance'));
    expect(screen.getByTestId('indicator-subline-ad')).toBeTruthy();
    expect(screen.getByTestId('indicator-subline-signal')).toBeTruthy();
    cleanup();

    // 4. IndicatorQuickToolbar syncs lineStyles.ad on ad_line when sub-line styles are configured
    const onUpdateMock = vi.fn();
    const adIndWithStyles: IndicatorConfig = {
      ...adInd,
      lineStyles: {
        ad: { enabled: true, color: '#22D3EE', lineWidth: 2, lineStyle: 'solid' },
        signal: { enabled: true, color: '#F59E0B', lineWidth: 1, lineStyle: 'dashed' },
      },
    };
    render(
      <IndicatorQuickToolbar
        indicator={adIndWithStyles}
        onUpdate={onUpdateMock}
        onOpenSettings={vi.fn()}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('indicator-quick-width-btn'));
    fireEvent.click(screen.getByTestId('indicator-width-opt-3'));
    expect(onUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        lineWidth: 3,
        lineStyles: expect.objectContaining({
          ad: expect.objectContaining({ lineWidth: 3 }),
        }),
      }),
    );
    cleanup();

    // 5. Workspace preference sanitizer preserves & clamps all 4 Tier 4 overlay settings
    const prefs = sanitizeUserWorkspacePreferences({
      autoFibSettings: { ...DEFAULT_AUTO_FIB_SETTINGS, enabled: true, lookbackBars: 9999 },
      candlePatternsSettings: { ...DEFAULT_CANDLE_PATTERNS_SETTINGS, enabled: true, maxLabels: 500 },
      linRegChannelSettings: { ...DEFAULT_LINREG_CHANNEL_SETTINGS, enabled: true, length: 150, upperMult: 2.5 },
      zigZagSettings: { ...DEFAULT_ZIGZAG_SETTINGS, enabled: true, mode: 'atr', atrMult: 3.5 },
    });
    expect(prefs.autoFibSettings!.enabled).toBe(true);
    expect(prefs.autoFibSettings!.lookbackBars).toBe(2000);
    expect(prefs.candlePatternsSettings!.enabled).toBe(true);
    expect(prefs.candlePatternsSettings!.maxLabels).toBeLessThanOrEqual(100);
    expect(prefs.linRegChannelSettings!.length).toBe(150);
    expect(prefs.linRegChannelSettings!.upperMult).toBe(2.5);
    expect(prefs.zigZagSettings!.mode).toBe('atr');
    expect(prefs.zigZagSettings!.atrMult).toBe(3.5);

    // 6. Indicator Template save -> clearAllIndicators -> applyTemplate restores everything
    act(() => {
      useAppStore.getState().updateLinRegChannelSettings({ enabled: true });
      useAppStore.getState().openTier4OverlaySettingsModal('auto_fib');
      useAppStore.getState().saveIndicatorTemplate('Tier4 Pro Pack');
    });
    const savedTpl = useAppStore.getState().indicatorTemplates.find((t) => t.name === 'Tier4 Pro Pack')!;
    expect(savedTpl).toBeTruthy();
    expect(savedTpl.overlays?.autoFibEnabled).toBe(true);
    expect(savedTpl.overlays?.linRegChannelEnabled).toBe(true);
    expect(savedTpl.overlays?.zigZagEnabled).toBe(true);

    act(() => {
      useAppStore.getState().clearAllIndicators();
    });
    expect(useAppStore.getState().indicators).toHaveLength(0);
    expect(useAppStore.getState().autoFibSettings.enabled).toBe(false);
    expect(useAppStore.getState().candlePatternsSettings.enabled).toBe(false);
    expect(useAppStore.getState().linRegChannelSettings.enabled).toBe(false);
    expect(useAppStore.getState().zigZagSettings.enabled).toBe(false);
    expect(useAppStore.getState().tier4OverlaySettingsTarget).toBeNull();

    act(() => {
      useAppStore.getState().applyIndicatorTemplate(savedTpl.id);
    });
    expect(useAppStore.getState().autoFibSettings.enabled).toBe(true);
    expect(useAppStore.getState().linRegChannelSettings.enabled).toBe(true);
    expect(useAppStore.getState().zigZagSettings.enabled).toBe(true);
    expect(useAppStore.getState().indicators.some((i) => i.typeId === 'rvol')).toBe(true);
  });

  it('handles NaN / zero-volume candles safely and executes all 11 Tier 4 engines on 800 bars in < 150ms', () => {
    // NaN & zero-volume resilience
    const dirty = makeMultiSwingCandles(60);
    dirty[15] = { ...dirty[15], high: Number.NaN, low: Number.NaN, close: Number.NaN, volume: 0 };
    dirty[30] = { ...dirty[30], volume: 0 };

    const oscConfigs: IndicatorConfig[] = [
      { id: 'd-rvol', typeId: 'rvol', name: 'RVOL', enabled: true, color: '#F59E0B', params: { period: 20 } },
      { id: 'd-cmf', typeId: 'cmf', name: 'CMF', enabled: true, color: '#10B981', params: { period: 20 } },
      { id: 'd-ad', typeId: 'ad_line', name: 'AD', enabled: true, color: '#22D3EE', params: { smaPeriod: 10 } },
      { id: 'd-ao', typeId: 'ao', name: 'AO', enabled: true, color: '#089981', params: { fastPeriod: 5, slowPeriod: 34 } },
      { id: 'd-roc', typeId: 'roc', name: 'ROC', enabled: true, color: '#3B82F6', params: { period: 9 } },
      { id: 'd-bbw', typeId: 'bbw', name: 'BBW', enabled: true, color: '#A855F7', params: { period: 20, stdDev: 2 } },
      { id: 'd-pctb', typeId: 'bb_pct_b', name: '%B', enabled: true, color: '#06B6D4', params: { period: 20, stdDev: 2 } },
    ];

    for (const cfg of oscConfigs) {
      const res = computeIndicatorSeries(dirty, cfg);
      expect(res, `${cfg.typeId} should not be null`).not.toBeNull();
      for (const line of res!.lines) {
        for (const p of line.data) {
          expect(Number.isFinite(p.value), `${cfg.typeId} NaN line ${line.key}`).toBe(true);
        }
      }
      for (const hist of res!.histograms ?? []) {
        for (const p of hist.data) {
          expect(Number.isFinite(p.value), `${cfg.typeId} NaN hist ${hist.key}`).toBe(true);
        }
      }
    }
    expect(computeAutoFib(dirty, { ...DEFAULT_AUTO_FIB_SETTINGS, enabled: true })).not.toBeNull();
    expect(computeCandlePatterns(dirty, { ...DEFAULT_CANDLE_PATTERNS_SETTINGS, enabled: true })).not.toBeNull();
    expect(computeLinRegChannel(dirty, { ...DEFAULT_LINREG_CHANNEL_SETTINGS, enabled: true })).not.toBeNull();
    expect(computeZigZag(dirty, { ...DEFAULT_ZIGZAG_SETTINGS, enabled: true })).not.toBeNull();

    // 800-bar performance benchmark (< 150ms across all 11 engines)
    const bigCandles = makeMultiSwingCandles(800);
    clearIndicatorComputeCache();
    const t0 = performance.now();
    for (const cfg of oscConfigs) {
      computeIndicatorSeries(bigCandles, cfg);
    }
    computeAutoFib(bigCandles, { ...DEFAULT_AUTO_FIB_SETTINGS, enabled: true });
    computeCandlePatterns(bigCandles, { ...DEFAULT_CANDLE_PATTERNS_SETTINGS, enabled: true });
    computeLinRegChannel(bigCandles, { ...DEFAULT_LINREG_CHANNEL_SETTINGS, enabled: true });
    computeZigZag(bigCandles, { ...DEFAULT_ZIGZAG_SETTINGS, enabled: true });
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(150);
  });

  it('deep audit regressions: RVOL O(1) ring checkpoint + custom histogram colors, offscreen LinReg/ZigZag/Fib zoom resilience, ZigZag intra-depth peak, Engulfing trendFilter & Mobile parity', () => {
    // 1. RVOL O(1) circular ring eviction + custom surge color live-tick & rollover parity
    const multiDayRvol: CanonicalCandle[] = [];
    for (let day = 0; day < 8; day += 1) {
      const ts = Date.UTC(2026, 4, 1 + day, 9, 30);
      const vol = day === 6 ? 4500 : day === 7 ? 5000 : 1000 + day * 50;
      multiDayRvol.push(makeCandle(ts, 100, 103, 98, 102, vol, '15m'));
    }
    const customRvolCfg: IndicatorConfig = {
      id: 'audit-rvol',
      typeId: 'rvol',
      name: 'RVOL (3, 2x)',
      enabled: true,
      color: '#EC4899',
      params: { lookback: 3, threshold: 2, useTimeOfDay: 1 },
      lineStyles: {
        surge: { enabled: true, color: '#EC4899', lineWidth: 2, lineStyle: 'solid' },
        above: { enabled: true, color: '#22C55E', lineWidth: 2, lineStyle: 'solid' },
        aboveBear: { enabled: true, color: '#F43F5E', lineWidth: 2, lineStyle: 'solid' },
        below: { enabled: true, color: '#64748B', lineWidth: 2, lineStyle: 'solid' },
      },
    };
    const rvolBase = multiDayRvol.slice(0, 7);
    const rvolInit = computeIndicatorSeries(rvolBase, customRvolCfg)!;
    expect(rvolInit.histograms![0].data[6].color).toBe('#EC4899'); // custom surge color applied!

    // Intra-bar live tick followed by rollover onto day 8 -> compare against uncached fresh compute
    const rvolTicked = rvolBase.map((c, i) => (i === 6 ? { ...c, volume: 4800 } : c));
    const incRvolTick = computeIndicatorSeries(rvolTicked, customRvolCfg)!;
    const rvolRolled = [...rvolTicked, multiDayRvol[7]];
    const incRvolRoll = computeIndicatorSeries(rvolRolled, customRvolCfg)!;
    clearIndicatorComputeCache();
    const freshRvolTick = computeIndicatorSeries(rvolTicked, customRvolCfg)!;
    clearIndicatorComputeCache();
    const freshRvolRoll = computeIndicatorSeries(rvolRolled, customRvolCfg)!;
    expect(incRvolTick.histograms![0].data[6].value).toBeCloseTo(freshRvolTick.histograms![0].data[6].value, 8);
    expect(incRvolRoll.histograms![0].data[7].value).toBeCloseTo(freshRvolRoll.histograms![0].data[7].value, 8);
    expect(incRvolRoll.histograms![0].data[7].color).toBe('#EC4899');

    // 2. AO custom rising/falling colors + IndicatorSettingsModal hides width/style & QuickToolbar hides width
    const aoCfg: IndicatorConfig = {
      id: 'audit-ao',
      typeId: 'ao',
      name: 'AO (5, 34)',
      enabled: true,
      color: '#38BDF8',
      params: { fastPeriod: 5, slowPeriod: 34 },
      lineStyles: {
        up: { enabled: true, color: '#38BDF8', lineWidth: 2, lineStyle: 'solid' },
        down: { enabled: true, color: '#A855F7', lineWidth: 2, lineStyle: 'solid' },
      },
    };
    const aoSeries = computeIndicatorSeries(makeMultiSwingCandles(80), aoCfg)!;
    const aoColors = new Set(aoSeries.histograms![0].data.map((p) => p.color));
    expect(aoColors.has('#38BDF8')).toBe(true);
    expect(aoColors.has('#A855F7')).toBe(true);

    useAppStore.setState({ indicators: [customRvolCfg, aoCfg] });
    render(<IndicatorSettingsModal />);
    act(() => {
      useAppStore.getState().openIndicatorSettingsModal('audit-rvol');
    });
    fireEvent.click(screen.getByTestId('indicator-tab-appearance'));
    expect(screen.getByTestId('indicator-subline-surge')).toBeTruthy();
    expect(screen.getByTestId('indicator-subline-above')).toBeTruthy();
    expect(screen.queryByTestId('indicator-subline-width-surge')).toBeNull();
    expect(screen.queryByTestId('indicator-subline-style-surge')).toBeNull();
    cleanup();

    render(
      <IndicatorQuickToolbar
        indicator={aoCfg}
        onUpdate={vi.fn()}
        onOpenSettings={vi.fn()}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('indicator-quick-width-btn')).toBeNull();
    cleanup();

    // 3. Zoomed-in offscreen resilience: only bars 60..79 return non-null timeToCoordinate!
    // Linear Regression Channel (length=50, startIndex=30 -> OFFSCREEN) and ZigZag leg crossing left edge MUST STILL RENDER & HIT-TEST!
    const mockCtx = makeMockCtx();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(mockCtx);
    const candles80 = makeMultiSwingCandles(80);
    const visStartSec = Math.floor(candles80[60].openTimeMs / 1000);
    const visEndSec = Math.floor(candles80[79].openTimeMs / 1000);
    const minP = Math.min(...candles80.map((c) => c.low));
    const maxP = Math.max(...candles80.map((c) => c.high));

    const zoomedCtrl = {
      timeToCoordinate: (sec: number) => {
        if (sec < visStartSec || sec > visEndSec) return null; // Offscreen returns null like real tv-engine!
        return 40 + ((sec - visStartSec) / Math.max(1, visEndSec - visStartSec)) * 720;
      },
      priceToCoordinate: (price: number) => 380 - ((price - minP) / Math.max(1e-6, maxP - minP)) * 340,
      subscribeViewportChange: () => () => undefined,
    };

    const zoomOverlayRef = React.createRef<Tier4ProOverlayHandle>();
    render(
      <Tier4ProOverlay
        ref={zoomOverlayRef}
        controllerRef={{ current: zoomedCtrl as never }}
        plotBounds={{ left: 0, top: 0, width: 800, height: 420 }}
        candles={candles80}
        selectedSymbol="BTCUSDT"
        activeTimeframe="15m"
        effectivePrecision={2}
        autoFibSettings={DEFAULT_AUTO_FIB_SETTINGS}
        candlePatternsSettings={DEFAULT_CANDLE_PATTERNS_SETTINGS}
        linRegChannelSettings={sanitizeLinRegChannelSettings({
          ...DEFAULT_LINREG_CHANNEL_SETTINGS,
          enabled: true,
          length: 50,
          extendRight: false,
        })}
        zigZagSettings={DEFAULT_ZIGZAG_SETTINGS}
        appTheme="dark"
      />,
    );
    const zoomLr = zoomOverlayRef.current!.getComputedBundle().linRegChannel!;
    expect(zoomLr.startIndex).toBe(30); // Offscreen!
    expect(mockCtx.stroke).toHaveBeenCalled();
    const yMidEnd = zoomedCtrl.priceToCoordinate(zoomLr.midEnd);
    expect(zoomOverlayRef.current!.hitTestPoint(760, yMidEnd, false)).toBe('linreg_channel');
    cleanup();

    // 4. ZigZag intra-depth extreme accuracy: sharp peak at bar 6 inside minDepth=4 must be captured, not bar 9!
    const zzPeakCandles: CanonicalCandle[] = [
      makeCandle(BASE_MS + 0 * 60_000, 100, 101, 99, 100),
      makeCandle(BASE_MS + 1 * 60_000, 100, 102, 95, 96), // low 95 at idx 1
      makeCandle(BASE_MS + 2 * 60_000, 96, 130, 96, 128), // sharp surge peak 130 at idx 2 (within minDepth=4!)
      makeCandle(BASE_MS + 3 * 60_000, 128, 125, 118, 120),
      makeCandle(BASE_MS + 4 * 60_000, 120, 122, 116, 118),
      makeCandle(BASE_MS + 5 * 60_000, 118, 120, 115, 119), // bar 5 satisfies i - extLowIdx >= 4 && reversalMet(95, 120)
      makeCandle(BASE_MS + 6 * 60_000, 119, 119, 104, 105),
      makeCandle(BASE_MS + 7 * 60_000, 105, 106, 100, 101),
      makeCandle(BASE_MS + 8 * 60_000, 101, 102, 97, 98),
      makeCandle(BASE_MS + 9 * 60_000, 98, 99, 92, 93), // confirms peak at idx 2 (130), not idx 5 (120)!
    ];
    const zzExact = computeZigZag(
      zzPeakCandles,
      sanitizeZigZagSettings({
        ...DEFAULT_ZIGZAG_SETTINGS,
        enabled: true,
        mode: 'percent',
        deviationPct: 10,
        depth: 4,
        showUnconfirmedLeg: false,
      }),
    );
    expect(zzExact!.pivots.some((p) => p.kind === 'high' && p.barIndex === 2 && p.price === 130)).toBe(true);

    // 5. Candlestick Patterns: trendFilter suppresses Bullish Engulfing at top of steady uptrend, & equal-tick Inside Bar is detected
    const upEngCandles: CanonicalCandle[] = [];
    for (let i = 0; i < 10; i += 1) {
      const base = 100 + i * 4;
      upEngCandles.push(makeCandle(BASE_MS + i * 60_000, base, base + 2, base - 1, base + 1.5));
    }
    // Small red pause bar at the peak (140), then Bullish Engulfing at the TOP of the rally (NOT a bottom reversal!)
    upEngCandles.push(makeCandle(BASE_MS + 10 * 60_000, 141, 141.5, 138.5, 139));
    upEngCandles.push(makeCandle(BASE_MS + 11 * 60_000, 138.8, 143.5, 138.5, 143));
    // Equal-tick high Inside Bar
    upEngCandles.push(makeCandle(BASE_MS + 12 * 60_000, 143, 152, 140, 150)); // mother bar range=12
    upEngCandles.push(makeCandle(BASE_MS + 13 * 60_000, 149, 152, 144, 147)); // equal high 152, higher low 144

    const filteredRes = computeCandlePatterns(
      upEngCandles,
      sanitizeCandlePatternsSettings({ ...DEFAULT_CANDLE_PATTERNS_SETTINGS, enabled: true, trendFilter: true }),
    )!;
    expect(filteredRes.patterns.some((p) => p.kind === 'bull_engulfing')).toBe(false);
    expect(filteredRes.patterns.some((p) => p.kind === 'inside_bar')).toBe(true);

    const unfilteredRes = computeCandlePatterns(
      upEngCandles,
      sanitizeCandlePatternsSettings({ ...DEFAULT_CANDLE_PATTERNS_SETTINGS, enabled: true, trendFilter: false }),
    )!;
    expect(unfilteredRes.patterns.some((p) => p.kind === 'bull_engulfing')).toBe(true);

    // 6. Mobile workspace filter preserves ALL 7 Tier 4 oscillators
    for (const id of ['rvol', 'cmf', 'ad_line', 'ao', 'roc', 'bbw', 'bb_pct_b']) {
      expect(MOBILE_UNSUPPORTED_INDICATOR_IDS.has(id), `${id} should be supported on mobile`).toBe(false);
    }
  });
});
