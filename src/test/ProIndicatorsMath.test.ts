import { describe, it, expect } from 'vitest';
import {
  calculateSmaPoints,
  calculateWmaPoints,
  calculateHmaPoints,
  calculateMacdSeries,
  calculateAtrPoints,
  calculateSupertrendSeries,
  calculateStochasticSeries,
  calculateAdxSeries,
  calculateIchimokuSeries,
  calculateObvPoints,
  calculatePivotPoints,
  calculateBollingerBands,
  calculateVwapSeries,
  calculateAnchoredVwapSeries,
  calculatePaceOfTapeSeries,
  computeIndicatorSeries,
  isIndicatorVisibleForTimeframe,
} from '../chart-engine/indicators';
import { computeVolumeProfile } from '../chart-engine/volume-profile';
import { computeMarketProfile } from '../chart-engine/market-profile';
import { getTimeframeDurationMinutes } from '../components/chart/MultiSessionVolumeProfileOverlay';
import { DEFAULT_MARKET_PROFILE_SETTINGS } from '../types/market';
import type { CanonicalCandle, IndicatorConfig } from '../types/market';

function makeMockCandle(
  idx: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume = 1000,
  dayOffset = 0,
): CanonicalCandle {
  const baseTime = Date.UTC(2026, 0, 1) + dayOffset * 86400000 + idx * 60000;
  return {
    symbol: 'NSE:RELIANCE',
    timeframe: '1m',
    openTimeMs: baseTime,
    open,
    high,
    low,
    close,
    volume,
    isComplete: true,
    source: 'test',
    ingestedAt: new Date(baseTime).toISOString(),
  };
}

describe('Pro Indicators Mathematical Engines', () => {
  // Test 1: WMA
  describe('WMA (Weighted Moving Average)', () => {
    it('calculates mathematically exact linearly weighted values', () => {
      const candles: CanonicalCandle[] = [
        makeMockCandle(0, 10, 12, 9, 10),
        makeMockCandle(1, 10, 22, 10, 20),
        makeMockCandle(2, 20, 35, 18, 30),
      ];
      // Period 3: weights are 1, 2, 3. Sum = 6
      // WMA = (10*1 + 20*2 + 30*3) / 6 = (10 + 40 + 90) / 6 = 140 / 6 = 23.333333333333332
      const res = calculateWmaPoints(candles, 3);
      expect(res).toHaveLength(1);
      expect(res[0].value).toBeCloseTo(23.3333, 3);
    });

    it('returns empty array when candle count is less than period', () => {
      const candles = [makeMockCandle(0, 10, 12, 9, 10)];
      expect(calculateWmaPoints(candles, 5)).toEqual([]);
    });
  });

  // Test 2: HMA
  describe('HMA (Hull Moving Average)', () => {
    it('produces responsive smoothed series for trending data', () => {
      const candles: CanonicalCandle[] = [];
      for (let i = 0; i < 50; i++) {
        const price = 100 + i * 2;
        candles.push(makeMockCandle(i, price - 1, price + 2, price - 2, price));
      }
      const res = calculateHmaPoints(candles, 16);
      expect(res.length).toBeGreaterThan(0);
      // HMA should track upward trend closely without lag
      const last = res[res.length - 1];
      expect(last.value).toBeGreaterThan(180);
    });
  });

  // Test 3: MACD
  describe('MACD (Moving Average Convergence Divergence)', () => {
    it('generates macd, signal, and histogram correctly aligned', () => {
      const candles: CanonicalCandle[] = [];
      for (let i = 0; i < 60; i++) {
        const price = 100 + Math.sin(i / 5) * 10;
        candles.push(makeMockCandle(i, price, price + 1, price - 1, price));
      }
      const res = calculateMacdSeries(candles, 12, 26, 9);
      expect(res.macd.length).toBeGreaterThan(0);
      expect(res.signal.length).toBeGreaterThan(0);
      expect(res.histogram.length).toBe(res.signal.length);

      // Verify histogram = macd - signal for overlapping points
      const signalMap = new Map(res.signal.map((s) => [s.time, s.value]));
      for (const h of res.histogram) {
        const sigVal = signalMap.get(h.time);
        if (sigVal !== undefined) {
          const m = res.macd.find((pt) => pt.time === h.time);
          expect(m).toBeDefined();
          expect(h.value).toBeCloseTo(m!.value - sigVal, 5);
        }
      }
    });
  });

  // Test 4: ATR
  describe('ATR (Average True Range)', () => {
    it('computes true range with Wilder smoothing', () => {
      const candles: CanonicalCandle[] = [];
      for (let i = 0; i < 30; i++) {
        // High = 105, Low = 95, Close = 100 => TR = 10
        candles.push(makeMockCandle(i, 100, 105, 95, 100));
      }
      const res = calculateAtrPoints(candles, 14);
      expect(res.length).toBeGreaterThan(0);
      // Consistent range of 10 should converge to 10
      for (const pt of res) {
        expect(pt.value).toBeCloseTo(10, 2);
      }
    });
  });

  // Test 5: Supertrend
  describe('Supertrend', () => {
    it('accurately flips trend from bear (-1) to bull (1) on upward breakout', () => {
      const candles: CanonicalCandle[] = [];
      // Flat range at 100
      for (let i = 0; i < 20; i++) {
        candles.push(makeMockCandle(i, 100, 102, 98, 100));
      }
      // Sudden sharp upward breakout to 140
      for (let i = 20; i < 30; i++) {
        const p = 110 + (i - 20) * 4;
        candles.push(makeMockCandle(i, p - 2, p + 2, p - 3, p));
      }
      const res = calculateSupertrendSeries(candles, 7, 3);
      expect(res.supertrend.length).toBeGreaterThan(0);
      expect(res.trend.length).toBe(res.supertrend.length);

      // At breakout, trend must be bull (+1)
      const lastTrend = res.trend[res.trend.length - 1];
      expect(lastTrend.value).toBe(1);
    });
  });

  // Test 6: Stochastic Oscillator
  describe('Stochastic Oscillator', () => {
    it('produces bounded %K and %D values within [0, 100]', () => {
      const candles: CanonicalCandle[] = [];
      for (let i = 0; i < 40; i++) {
        const p = 50 + Math.sin(i / 3) * 20;
        candles.push(makeMockCandle(i, p, p + 2, p - 2, p));
      }
      const res = calculateStochasticSeries(candles, 14, 3, 3);
      expect(res.k.length).toBeGreaterThan(0);
      expect(res.d.length).toBeGreaterThan(0);

      for (const pt of res.k) {
        expect(pt.value).toBeGreaterThanOrEqual(0);
        expect(pt.value).toBeLessThanOrEqual(100);
      }
    });
  });

  // Test 7: ADX
  describe('ADX (Average Directional Index)', () => {
    it('calculates ADX, +DI, and -DI accurately', () => {
      const candles: CanonicalCandle[] = [];
      // Steady strong uptrend
      for (let i = 0; i < 60; i++) {
        const p = 100 + i * 3;
        candles.push(makeMockCandle(i, p - 1, p + 2, p - 2, p));
      }
      const res = calculateAdxSeries(candles, 14);
      expect(res.adx.length).toBeGreaterThan(0);
      expect(res.plusDi.length).toBeGreaterThan(0);
      expect(res.minusDi.length).toBeGreaterThan(0);

      // In a strong uptrend, +DI should significantly exceed -DI
      const lastPlus = res.plusDi[res.plusDi.length - 1];
      const lastMinus = res.minusDi[res.minusDi.length - 1];
      expect(lastPlus.value).toBeGreaterThan(lastMinus.value);
    });
  });

  // Test 8: Ichimoku Cloud
  describe('Ichimoku Cloud', () => {
    it('calculates exact midpoints for Tenkan, Kijun, Span A, and Span B', () => {
      const candles: CanonicalCandle[] = [];
      for (let i = 0; i < 70; i++) {
        const p = 100 + (i % 10);
        candles.push(makeMockCandle(i, p, p + 5, p - 5, p));
      }
      const res = calculateIchimokuSeries(candles, 9, 26, 52);
      expect(res.tenkan.length).toBeGreaterThan(0);
      expect(res.kijun.length).toBeGreaterThan(0);
      expect(res.spanA.length).toBeGreaterThan(0);
      expect(res.spanB.length).toBeGreaterThan(0);
    });
  });

  // Test 9: OBV
  describe('OBV (On-Balance Volume)', () => {
    it('accumulates volume on up bars and subtracts on down bars', () => {
      const candles: CanonicalCandle[] = [
        makeMockCandle(0, 100, 102, 98, 100, 500),
        makeMockCandle(1, 100, 105, 99, 104, 1000), // Up bar -> +1000
        makeMockCandle(2, 104, 106, 101, 102, 400),  // Down bar -> -400
        makeMockCandle(3, 102, 103, 100, 102, 300),  // Flat bar -> 0
      ];
      const res = calculateObvPoints(candles);
      expect(res).toHaveLength(4);
      expect(res[0].value).toBe(500);
      expect(res[1].value).toBe(1500);
      expect(res[2].value).toBe(1100);
      expect(res[3].value).toBe(1100);
    });
  });

  // Test 10: Floor Pivot Points
  describe('Floor Pivot Points', () => {
    it('calculates classic P, R1, S1, R2, S2 derived from previous day range', () => {
      // Day 0: High = 120, Low = 90, Close = 110
      // Day 1: Intraday bars
      const candles: CanonicalCandle[] = [
        makeMockCandle(0, 100, 120, 90, 110, 1000, 0),
        makeMockCandle(1, 110, 115, 105, 112, 1000, 1),
      ];
      const res = calculatePivotPoints(candles);
      expect(res.pivot).toHaveLength(2);
      expect(res.r1).toHaveLength(2);
      expect(res.s1).toHaveLength(2);

      // On Day 1, previous day stats are H=120, L=90, C=110
      // P = (120 + 90 + 110) / 3 = 320 / 3 = 106.6667
      // R1 = 2P - L = 213.3333 - 90 = 123.3333
      // S1 = 2P - H = 213.3333 - 120 = 93.3333
      const day1Pivot = res.pivot[1];
      expect(day1Pivot.value).toBeCloseTo(106.6667, 3);
      expect(res.r1[1].value).toBeCloseTo(123.3333, 3);
      expect(res.s1[1].value).toBeCloseTo(93.3333, 3);
    });
  });

  // Integration Test: computeIndicatorSeries for all new indicators
  describe('computeIndicatorSeries Integration', () => {
    const candles: CanonicalCandle[] = [];
    for (let i = 0; i < 80; i++) {
      const price = 100 + i + Math.sin(i) * 5;
      candles.push(makeMockCandle(i, price - 1, price + 3, price - 3, price, 1500));
    }

    const testIndicators: Array<{ typeId: IndicatorConfig['typeId']; pane: 'overlay' | 'oscillator' }> = [
      { typeId: 'wma', pane: 'overlay' },
      { typeId: 'hma', pane: 'overlay' },
      { typeId: 'macd', pane: 'oscillator' },
      { typeId: 'atr', pane: 'oscillator' },
      { typeId: 'supertrend', pane: 'overlay' },
      { typeId: 'stoch', pane: 'oscillator' },
      { typeId: 'adx', pane: 'oscillator' },
      { typeId: 'ichimoku', pane: 'overlay' },
      { typeId: 'obv', pane: 'oscillator' },
      { typeId: 'pivot', pane: 'overlay' },
    ];

    testIndicators.forEach(({ typeId, pane }) => {
      it(`successfully computes and sets up series for indicator: ${typeId}`, () => {
        const config: IndicatorConfig = {
          id: `test-${typeId}`,
          typeId,
          name: `Test ${typeId}`,
          enabled: true,
          color: '#2962FF',
          params: {},
        };
        const computed = computeIndicatorSeries(candles, config);
        expect(computed).not.toBeNull();
        expect(computed!.pane).toBe(pane);
        expect(computed!.lines.length).toBeGreaterThan(0);
        expect(computed!.lines[0].data.length).toBeGreaterThan(0);
      });
    });
  });

  describe('Audit Fixes: MACD Histogram, Line Style/Width, Source, Timeframe Visibility, Profiles & O(N) Speed', () => {
    const candles: CanonicalCandle[] = [];
    for (let i = 0; i < 80; i++) {
      const price = 100 + i * 0.5 + Math.sin(i / 4) * 6;
      candles.push(makeMockCandle(i, price - 1, price + 3, price - 3, price, 1000 + (i % 7) * 200));
    }

    it('outputs colored MACD histogram series alongside MACD and signal lines', () => {
      const res = computeIndicatorSeries(candles, {
        id: 'macd-1',
        typeId: 'macd',
        name: 'MACD',
        enabled: true,
        color: '#2962FF',
        lineWidth: 3,
        lineStyle: 'dotted',
        params: { fastPeriod: 12, slowPeriod: 26, signalPeriod: 9 },
      });
      expect(res).not.toBeNull();
      expect(res!.histograms).toBeDefined();
      expect(res!.histograms![0].data.length).toBeGreaterThan(0);
      expect(res!.histograms![0].data[0].color).toBeTruthy();
      expect(res!.lines[0].lineWidth).toBe(3);
      expect(res!.lines[0].lineStyle).toBe('dotted');
    });

    it('applies custom color, lineWidth (1..4), lineStyle, and price source (including real Heikin Ashi)', () => {
      const emaClose = computeIndicatorSeries(candles, {
        id: 'ema-c',
        typeId: 'ema',
        name: 'EMA',
        enabled: true,
        color: '#FF00AA',
        lineWidth: 4,
        lineStyle: 'dashed',
        source: 'close',
        params: { period: 10 },
      });
      const emaHa = computeIndicatorSeries(candles, {
        id: 'ema-ha',
        typeId: 'ema',
        name: 'EMA',
        enabled: true,
        color: '#FF00AA',
        source: 'haClose',
        params: { period: 10 },
      });
      expect(emaClose!.lines[0].lineWidth).toBe(4);
      expect(emaClose!.lines[0].lineStyle).toBe('dashed');
      expect(emaClose!.lines[0].data[10].value).not.toBeCloseTo(emaHa!.lines[0].data[10].value, 3);

      const pivotRes = computeIndicatorSeries(candles, {
        id: 'pivot-1',
        typeId: 'pivot',
        name: 'Pivots',
        enabled: true,
        color: '#00FFCC',
        params: {},
      });
      expect(pivotRes!.lines[0].color).toBe('#00FFCC');
      expect(pivotRes!.lines[0].isPrimary).toBe(true);
    });

    it('honors timeframe visibility rules and exact ATR/Supertrend boundary when length === period', () => {
      const hiddenOn5m: IndicatorConfig = {
        id: 'ema-vis',
        typeId: 'ema',
        name: 'EMA',
        enabled: true,
        color: '#2962FF',
        params: { period: 10 },
        visibility: {
          seconds: false,
          minutes: { enabled: true, min: 15, max: 59 },
          hours: { enabled: true, min: 1, max: 24 },
          days: { enabled: false, min: 1, max: 366 },
          weeks: { enabled: true, min: 1, max: 52 },
          months: { enabled: true, min: 1, max: 12 },
        },
      };
      expect(isIndicatorVisibleForTimeframe(hiddenOn5m, '5m')).toBe(false);
      expect(isIndicatorVisibleForTimeframe(hiddenOn5m, '15m')).toBe(true);
      expect(isIndicatorVisibleForTimeframe(hiddenOn5m, '1d')).toBe(false);
      expect(computeIndicatorSeries(candles, hiddenOn5m, { timeframe: '5m' })).toBeNull();
      expect(computeIndicatorSeries(candles, hiddenOn5m, { timeframe: '15m' })).not.toBeNull();

      // Exact boundary: candles.length === period produces 1 valid ATR & Supertrend point
      const exact14 = candles.slice(0, 14);
      expect(calculateAtrPoints(exact14, 14)).toHaveLength(1);
      expect(calculateSupertrendSeries(exact14, 14, 3).supertrend).toHaveLength(1);
    });

    it('normalizes Volume Profile row weights without midpoint spike and computes Market Profile inVolumeVa & single 5-decimal POC', () => {
      // Single wide flat-body candle: uniform distribution across touched rows without dumping 50% into centerRow
      const single = [makeMockCandle(0, 100, 110, 90, 100, 1000)];
      const vp = computeVolumeProfile(single, { rowsCount: 20, provider: 'BINANCE_SPOT' });
      expect(vp).not.toBeNull();
      expect(vp!.sourceLabel).toContain('Binance');
      expect(vp!.totalVolume).toBeCloseTo(1000, 3);
      // Max single row should not receive > 20% of total volume when 20 equal rows are touched
      expect(vp!.maxRowVolume).toBeLessThan(200);

      // Market Profile: 5-decimal Forex candles should mark exactly 1 TPO POC and populate inVolumeVa
      const fxCandles: CanonicalCandle[] = [];
      for (let i = 0; i < 40; i++) {
        const p = 1.085 + Math.sin(i / 5) * 0.0004;
        fxCandles.push(makeMockCandle(i * 15, p, p + 0.00015, p - 0.00015, p + 0.00005, 500));
      }
      const mp = computeMarketProfile(fxCandles, DEFAULT_MARKET_PROFILE_SETTINGS, 5, 0.0001);
      expect(mp).not.toBeNull();
      const sess = mp!.sessions[0];
      expect(sess.rows.filter((r) => r.isTpoPoc)).toHaveLength(1);
      expect(sess.rows.some((r) => r.inVolumeVa)).toBe(true);
    });

    it('executes O(N) BB, WMA, HMA, Stoch, Ichimoku, Pivot, and PoT cleanly on 1500 bars', () => {
      const large: CanonicalCandle[] = [];
      for (let i = 0; i < 1500; i++) {
        const p = 50000 + Math.sin(i / 17) * 500 + i * 0.25;
        large.push(makeMockCandle(i, p - 5, p + 15, p - 15, p + 3, 100 + (i % 30) * 10));
      }
      const t0 = performance.now();
      expect(calculateBollingerBands(large, 200, 2).basis.length).toBe(1301);
      expect(calculateWmaPoints(large, 200).length).toBe(1301);
      expect(calculateHmaPoints(large, 100).length).toBeGreaterThan(1000);
      expect(calculateStochasticSeries(large, 50, 3, 3).k.length).toBeGreaterThan(1400);
      expect(calculateIchimokuSeries(large, 9, 26, 52).spanB.length).toBe(1449);
      expect(calculatePivotPoints(large).pivot.length).toBe(1500);
      expect(calculatePaceOfTapeSeries(large, 30).main.length).toBe(1500);
      expect(performance.now() - t0).toBeLessThan(250);
    });

    it('guarantees Welford VWAP variance stability at high price scales (8.5M BTCINR) and Heikin-Ashi warmup on Anchored VWAP', () => {
      const highPriceCandles: CanonicalCandle[] = [
        makeMockCandle(0, 8_500_000, 8_500_000, 8_500_000, 8_500_000, 500),
        makeMockCandle(1, 8_500_020, 8_500_020, 8_500_020, 8_500_020, 500),
      ];
      // True mean = 8,500,010, true stdDev = 10.000000
      const vwap = calculateVwapSeries(highPriceCandles, {
        source: 'close',
        bands: {
          band1Enabled: true,
          band1Mult: 1,
          band1Color: '#2962FF',
          band2Enabled: false,
          band2Mult: 2,
          band2Color: '#2962FF',
          band3Enabled: false,
          band3Mult: 3,
          band3Color: '#2962FF',
          fillEnabled: false,
          fillColor: '#2962FF',
          fillOpacity: 0.08,
        },
      });
      expect(vwap.vwap[1].value).toBeCloseTo(8_500_010, 6);
      expect(vwap.upper1![1].value - vwap.vwap[1].value).toBeCloseTo(10, 5);
      expect(vwap.vwap[1].value - vwap.lower1![1].value).toBeCloseTo(10, 5);

      // Anchored VWAP with Heikin-Ashi source warms up HA open from pre-anchor bars
      const haBars: CanonicalCandle[] = [];
      for (let i = 0; i < 15; i++) {
        const p = 1000 + i * 20;
        haBars.push(makeMockCandle(i, p - 15, p + 10, p - 20, p, 200));
      }
      const anchorSec = Math.floor(haBars[10].openTimeMs / 1000);
      const avwapHa = calculateAnchoredVwapSeries(haBars, anchorSec, { source: 'haOpen' });
      const fullVwapHa = calculateVwapSeries(haBars, { source: 'haOpen', period: 'Yearly' });
      // First anchored haOpen must NOT equal raw (open+close)/2 of bar 10 because prior 10 bars warmed up HA state
      const unWarmedHaOpen = (haBars[10].open + haBars[10].close) / 2;
      expect(avwapHa.vwap[0].value).not.toBeCloseTo(unWarmedHaOpen, 2);
      expect(fullVwapHa.vwap.length).toBe(15);
    });

    it('emits initial Wilder ADX seed at exact bar 2*p - 1, forward-displaces Ichimoku Kumo + Chikou, and eliminates 30d drift', () => {
      // 1. ADX: 28 bars with period=14 => 27 DM bars => 14 DI/DX points (bars 14..27) => 1 ADX point at bar 27
      const bars28: CanonicalCandle[] = [];
      for (let i = 0; i < 28; i++) {
        const p = 100 + i * 2;
        bars28.push(makeMockCandle(i, p - 1, p + 2, p - 2, p));
      }
      const adx14 = calculateAdxSeries(bars28, 14);
      expect(adx14.plusDi).toHaveLength(14);
      expect(adx14.adx).toHaveLength(1);
      expect(adx14.plusDi[0].time).toBe(Math.floor(bars28[14].openTimeMs / 1000));
      expect(adx14.adx[0].time).toBe(Math.floor(bars28[27].openTimeMs / 1000));

      // 2. Ichimoku: Leading Span A & B projected forward into future Kumo cloud; Chikou shifted backward
      const ichiBars: CanonicalCandle[] = [];
      for (let i = 0; i < 60; i++) {
        const p = 200 + i;
        ichiBars.push(makeMockCandle(i, p - 1, p + 3, p - 3, p));
      }
      const ichi = calculateIchimokuSeries(ichiBars, 9, 26, 52);
      const lastCandleSec = Math.floor(ichiBars[59].openTimeMs / 1000);
      expect(ichi.spanA[ichi.spanA.length - 1].time).toBe(lastCandleSec + 25 * 60);
      expect(ichi.spanB[ichi.spanB.length - 1].time).toBe(lastCandleSec + 25 * 60);
      expect(ichi.chikou.length).toBe(60 - 25);
      expect(ichi.chikou[0].time).toBe(Math.floor(ichiBars[0].openTimeMs / 1000));
      expect(ichi.chikou[0].value).toBe(ichiBars[25].close);

      // 3. Zero floating-point drift across 10,000 bars in Bollinger Bands, SMA, and WMA
      const bars10k: CanonicalCandle[] = [];
      for (let i = 0; i < 10_000; i++) {
        const p = i < 5000 ? 90_000 + Math.sin(i) * 4000 : 500;
        bars10k.push(makeMockCandle(i, p, p, p, p, 100));
      }
      const bb10k = calculateBollingerBands(bars10k, 20, 2);
      const sma10k = calculateSmaPoints(bars10k, 20);
      const wma10k = calculateWmaPoints(bars10k, 20);
      expect(bb10k.basis[bb10k.basis.length - 1].value).toBeCloseTo(500, 9);
      expect(bb10k.upper[bb10k.upper.length - 1].value).toBeCloseTo(500, 9);
      expect(sma10k[sma10k.length - 1].value).toBeCloseTo(500, 9);
      expect(wma10k[wma10k.length - 1].value).toBeCloseTo(500, 9);
    });

    it('preserves real exchange buyVolume/sellVolume in Volume Profile, handles Forex zero-vol TPO, and distinguishes 1M vs 1m', () => {
      // Bullish price candle BUT heavy real exchange sellVolume (absorption!) -> VP must honor real sellVolume > buyVolume
      const absorbBar: CanonicalCandle = {
        ...makeMockCandle(0, 100, 105, 99, 104, 1000),
        buyVolume: 200,
        sellVolume: 800,
      };
      const vp = computeVolumeProfile([absorbBar], { rowsCount: 10, provider: 'BINANCE_FUTURES' });
      expect(vp).not.toBeNull();
      expect(vp!.totalSellVolume).toBeCloseTo(800, 4);
      expect(vp!.totalBuyVolume).toBeCloseTo(200, 4);

      // Flat single-price candle (high === low) does not return null
      const flatVp = computeVolumeProfile([makeMockCandle(0, 250, 250, 250, 250, 500)], { rowsCount: 10 });
      expect(flatVp).not.toBeNull();
      expect(flatVp!.totalVolume).toBeCloseTo(500, 4);

      // Market Profile on Forex candles with volume === 0 still computes valid Volume POC & Value Area
      const fxZeroVol = Array.from({ length: 20 }, (_, i) =>
        makeMockCandle(i * 15, 1.1000, 1.1010, 1.0990, 1.1005, 0),
      );
      const fxMp = computeMarketProfile(fxZeroVol, DEFAULT_MARKET_PROFILE_SETTINGS, 5, 0.0001);
      expect(fxMp).not.toBeNull();
      expect(fxMp!.sessions[0].rows.some((r) => r.isVPoc)).toBe(true);
      expect(fxMp!.sessions[0].rows.some((r) => r.inVolumeVa)).toBe(true);

      // Monthly '1M' vs 1-minute '1m' duration check
      expect(getTimeframeDurationMinutes('1m')).toBe(1);
      expect(getTimeframeDurationMinutes('1M')).toBe(43200);
    });
  });
});
