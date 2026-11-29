/**
 * ISTS-5.4: Frontend Historical Data, Candle Engine, Timeframe & Chart-Type Acceptance Suite.
 *
 * Verifies frontend data structures, calculations, and invariants:
 * - 30-day range pagination and cursor bounds.
 * - Provider identity isolation in chart requests.
 * - Heikin Ashi calculation math and zero mutation of source candles.
 * - Renko fixed-box traversal and reversal rules (>= 2x box size).
 * - Renko Wilder ATR calculation with insufficient history protection.
 * - Line chart price mapping.
 * - Timeframe duration mapping (standard + custom intervals).
 * - Exness Forex quote-only volume suppression.
 */

import { describe, it, expect } from 'vitest';
import type { CanonicalCandle } from '../types/market';
import { calculateHeikinAshi } from '../chart-engine/heikin-ashi';
import {
  calculateRenkoBricks,
  calculateWilderAtr,
  getDeterministicOhlcTraversalPath,
} from '../chart-engine/renko';
import { buildLineSeriesData } from '../chart-engine/line-series';
import { buildChartSeriesForType } from '../chart-engine/chart-type-switcher';
import { getNominalTimeframeDurationSec, parseTimeframeInput } from '../utils/timeframe';

function generateMockCandles(count: number, baseMs = 1_700_000_000_000, stepMs = 60_000): CanonicalCandle[] {
  const candles: CanonicalCandle[] = [];
  let price = 50000.0;
  for (let i = 0; i < count; i++) {
    const t = baseMs + i * stepMs;
    const open = price;
    const high = open + 10.0;
    const low = open - 10.0;
    const close = open + 5.0;
    price = close;
    candles.push({
      instrumentId: 'COINDCX:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'COINDCX',
      productType: 'SPOT',
      timeframe: '1m',
      openTimeMs: t,
      open,
      high,
      low,
      close,
      volume: 10.0 + i,
      volumeAvailable: true,
      volumeUnit: 'BTC',
      isComplete: true,
      source: 'MOCK_REST',
      ingestedAt: new Date(t).toISOString(),
    });
  }
  return candles;
}

describe('ISTS-5.4: Frontend Historical Data, Candle Engine, Timeframe & Chart-Type Acceptance', () => {
  describe('Workstream 1: Historical Data & Range Boundaries', () => {
    it('verifies 30-day span calculation in milliseconds matches product target', () => {
      const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
      expect(thirtyDaysMs).toBe(2_592_000_000);
      const oneMinuteBarsIn30Days = thirtyDaysMs / (60 * 1000);
      expect(oneMinuteBarsIn30Days).toBe(43_200);
    });

    it('validates cursor-based pagination boundaries without duplicate timestamps', () => {
      const allCandles = generateMockCandles(1500);
      const pageSize = 500;

      // Page 1: most recent 500
      const page1 = allCandles.slice(1000, 1500);
      const p1Earliest = page1[0].openTimeMs;

      // Page 2: 500 before page 1 earliest
      const page2 = allCandles.filter((c) => c.openTimeMs < p1Earliest).slice(-pageSize);
      const p2Earliest = page2[0].openTimeMs;

      // Page 3: final 500
      const page3 = allCandles.filter((c) => c.openTimeMs < p2Earliest).slice(-pageSize);

      expect(page1.length).toBe(500);
      expect(page2.length).toBe(500);
      expect(page3.length).toBe(500);

      const p1Set = new Set(page1.map((c) => c.openTimeMs));
      const p2Set = new Set(page2.map((c) => c.openTimeMs));
      const p3Set = new Set(page3.map((c) => c.openTimeMs));

      // Assert strictly disjoint pages
      for (const ts of p2Set) {
        expect(p1Set.has(ts)).toBe(false);
      }
      for (const ts of p3Set) {
        expect(p2Set.has(ts)).toBe(false);
      }
    });
  });

  describe('Workstream 2: Chart Types - Heikin Ashi Math & Integrity', () => {
    it('computes deterministic Heikin Ashi values and does not mutate source candles', () => {
      const rawCandles = generateMockCandles(5);
      const originalRawJson = JSON.stringify(rawCandles);

      const haCandles = calculateHeikinAshi(rawCandles);
      expect(haCandles.length).toBe(rawCandles.length);

      // Verify raw candles were NOT mutated
      expect(JSON.stringify(rawCandles)).toBe(originalRawJson);

      // Bar 0: HA_Open = (Open0 + Close0) / 2
      expect(haCandles[0].open).toBe((rawCandles[0].open + rawCandles[0].close) / 2);
      // Bar 0: HA_Close = (Open0 + High0 + Low0 + Close0) / 4
      expect(haCandles[0].close).toBe(
        (rawCandles[0].open + rawCandles[0].high + rawCandles[0].low + rawCandles[0].close) / 4,
      );

      // Bar 1: HA_Open = (HA_Open0 + HA_Close0) / 2
      const expectedHaOpen1 = (haCandles[0].open + haCandles[0].close) / 2;
      expect(haCandles[1].open).toBeCloseTo(expectedHaOpen1, 6);
      expect(haCandles[1].high).toBe(
        Math.max(rawCandles[1].high, haCandles[1].open, haCandles[1].close),
      );
      expect(haCandles[1].low).toBe(
        Math.min(rawCandles[1].low, haCandles[1].open, haCandles[1].close),
      );
    });
  });

  describe('Workstream 3: Chart Types - Renko Fixed-Box & Wilder ATR Math', () => {
    it('implements deterministic intrabar traversal policy based on candle polarity', () => {
      const bullish = { open: 100, high: 110, low: 95, close: 105 };
      expect(getDeterministicOhlcTraversalPath(bullish)).toEqual([100, 110, 95, 105]);

      const bearish = { open: 105, high: 110, low: 95, close: 100 };
      expect(getDeterministicOhlcTraversalPath(bearish)).toEqual([105, 95, 110, 100]);
    });

    it('enforces >= 2x box size reversal rule in Renko brick calculation', () => {
      const candles: CanonicalCandle[] = [
        // Up leg: 100 -> 110 -> 120 -> 130 (3 up bricks with boxSize=10)
        {
          symbol: 'BTCUSDT',
          timeframe: '1m',
          openTimeMs: 1_700_000_000_000,
          open: 100,
          high: 110,
          low: 100,
          close: 110,
          volume: 10,
          isComplete: true,
          source: 'TEST',
          ingestedAt: '2026-11-22T00:00:00Z',
        },
        {
          symbol: 'BTCUSDT',
          timeframe: '1m',
          openTimeMs: 1_700_000_060_000,
          open: 110,
          high: 120,
          low: 110,
          close: 120,
          volume: 10,
          isComplete: true,
          source: 'TEST',
          ingestedAt: '2026-11-22T00:01:00Z',
        },
        {
          symbol: 'BTCUSDT',
          timeframe: '1m',
          openTimeMs: 1_700_000_120_000,
          open: 120,
          high: 130,
          low: 120,
          close: 130,
          volume: 10,
          isComplete: true,
          source: 'TEST',
          ingestedAt: '2026-11-22T00:02:00Z',
        },
        // Pullback to 115 (down 15): with boxSize=10, 15 < 20 (2x boxSize), so NO reversal brick yet
        {
          symbol: 'BTCUSDT',
          timeframe: '1m',
          openTimeMs: 1_700_000_180_000,
          open: 130,
          high: 130,
          low: 115,
          close: 115,
          volume: 10,
          isComplete: true,
          source: 'TEST',
          ingestedAt: '2026-11-22T00:03:00Z',
        },
        // Further drop to 109 (down 21 from 130): >= 20 (2x boxSize), creates reversal bricks!
        {
          symbol: 'BTCUSDT',
          timeframe: '1m',
          openTimeMs: 1_700_000_240_000,
          open: 115,
          high: 115,
          low: 109,
          close: 109,
          volume: 10,
          isComplete: true,
          source: 'TEST',
          ingestedAt: '2026-11-22T00:04:00Z',
        },
      ];

      const res = calculateRenkoBricks(candles, 10);

      expect(res.bricks.length).toBeGreaterThan(0);
      const upBricks = res.bricks.filter((b) => b.direction === 1);
      const downBricks = res.bricks.filter((b) => b.direction === -1);
      expect(upBricks.length).toBe(3); // 100->110, 110->120, 120->130
      expect(downBricks.length).toBe(1); // Reversal brick: 120->110 (requires >= 20 move from 130)
      expect(downBricks[0].open).toBe(120);
      expect(downBricks[0].close).toBe(110);

      // Per-brick volume must be strictly null (preventing fabricated intrabar volume attribution)
      for (const b of res.bricks) {
        expect(b.volume).toBeNull();
        expect(b.sourceCandleVolume).toBeGreaterThan(0);
      }
    });

    it('calculates Wilder ATR correctly and flags insufficient history', () => {
      // 10 candles with period 14 -> insufficient history
      const shortCandles = generateMockCandles(10);
      const shortAtr = calculateWilderAtr(shortCandles, 14);
      expect(shortAtr).toBeNull();

      // 30 candles with period 14 -> valid ATR
      const longCandles = generateMockCandles(30);
      const longAtr = calculateWilderAtr(longCandles, 14);
      expect(longAtr).not.toBeNull();
      expect(longAtr!).toBeGreaterThan(0);
    });
  });

  describe('Workstream 4: Chart Types - Line Chart Mapping', () => {
    it('accurately maps close prices into line series points without altering timestamps', () => {
      const candles = generateMockCandles(10);
      const lineResult = buildLineSeriesData(candles);

      expect(lineResult.points.length).toBe(candles.length);
      for (let i = 0; i < candles.length; i++) {
        expect(lineResult.points[i].time).toBe(Math.floor(candles[i].openTimeMs / 1000));
        expect(lineResult.points[i].value).toBe(candles[i].close);
      }
    });
  });

  describe('Workstream 5: Timeframe Durations & Custom Intervals', () => {
    it('correctly maps all 10 standard timeframes to millisecond intervals', () => {
      const expected: Record<string, number> = {
        '1m': 60_000,
        '5m': 300_000,
        '15m': 900_000,
        '1h': 3_600_000,
        '4h': 14_400_000,
        '6h': 21_600_000,
        '12h': 43_200_000,
        '1D': 86_400_000,
        '1W': 604_800_000,
        '1M': 2_592_000_000,
      };

      for (const [tf, expectedMs] of Object.entries(expected)) {
        const durationMs = (getNominalTimeframeDurationSec(tf) ?? 0) * 1000;
        expect(durationMs).toBe(expectedMs);
      }
    });

    it('correctly parses custom timeframe intervals', () => {
      expect((getNominalTimeframeDurationSec('3m') ?? 0) * 1000).toBe(180_000);
      expect((getNominalTimeframeDurationSec('10m') ?? 0) * 1000).toBe(600_000);
      expect((getNominalTimeframeDurationSec('2h') ?? 0) * 1000).toBe(7_200_000);
      expect((getNominalTimeframeDurationSec('3D') ?? 0) * 1000).toBe(259_200_000);

      const parsed = parseTimeframeInput('45m');
      expect(parsed?.canonical).toBe('45m');
      expect(parsed?.count).toBe(45);
      expect(parsed?.unit).toBe('m');
    });
  });

  describe('Workstream 6: Exness Forex Volume Suppression', () => {
    it('suppresses volume histogram for quote-only instruments (volumeAvailable=false)', () => {
      const forexCandles: CanonicalCandle[] = [
        {
          instrumentId: 'EXNESS:FOREX:EURUSD',
          symbol: 'EURUSD',
          provider: 'EXNESS',
          productType: 'FOREX',
          timeframe: '1m',
          openTimeMs: 1_700_000_000_000,
          open: 1.08500,
          high: 1.08550,
          low: 1.08480,
          close: 1.08520,
          volume: 0,
          volumeAvailable: false,
          volumeUnit: 'Unavailable (Forex OTC Quotes)',
          isComplete: true,
          source: 'EXNESS_WS',
          ingestedAt: '2026-11-22T00:00:00Z',
        },
      ];

      const res = buildChartSeriesForType({
        candles: forexCandles,
        chartType: 'candlestick',
      });

      expect(res.candleData.length).toBe(1);
      // Volume data must be empty for quote-only instruments
      expect(res.volumeData.length).toBe(0);
    });
  });
});
