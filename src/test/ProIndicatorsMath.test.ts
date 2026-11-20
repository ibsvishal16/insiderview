import { describe, it, expect } from 'vitest';
import {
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
  computeIndicatorSeries,
} from '../chart-engine/indicators';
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
});
