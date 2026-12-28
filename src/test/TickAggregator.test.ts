import { describe, it, expect, beforeEach } from 'vitest';
import {
  TickAggregatorEngine,
  tickAggregator,
} from '../chart-engine/tick-aggregator';
import {
  buildCanonicalTimeframe,
  isTickTimeframe,
  parseTickCount,
  parseTimeframeInput,
  formatCandleCloseCountdown,
  TIMEFRAME_UNIT_OPTIONS,
} from '../utils/timeframe';

describe('Institutional Tick Aggregator Engine', () => {
  let engine: TickAggregatorEngine;

  beforeEach(() => {
    engine = new TickAggregatorEngine(500);
    tickAggregator.reset();
  });

  describe('Timeframe Utils - Tick Timeframe Parsing', () => {
    it('recognizes tick timeframes correctly', () => {
      expect(isTickTimeframe('100T')).toBe(true);
      expect(isTickTimeframe('250T')).toBe(true);
      expect(isTickTimeframe('500T')).toBe(true);
      expect(isTickTimeframe('1000T')).toBe(true);
      expect(isTickTimeframe('1m')).toBe(false);
      expect(isTickTimeframe('15s')).toBe(false);
    });

    it('parses target tick count accurately', () => {
      expect(parseTickCount('100T')).toBe(100);
      expect(parseTickCount('500T')).toBe(500);
      expect(parseTickCount('1000T')).toBe(1000);
      expect(parseTickCount('1m')).toBeNull();
    });

    it('parses user input with tick expressions', () => {
      const parsed1 = parseTimeframeInput('500T');
      expect(parsed1).not.toBeNull();
      expect(parsed1?.unit).toBe('T');
      expect(parsed1?.count).toBe(500);

      const parsed2 = parseTimeframeInput('250ticks');
      expect(parsed2).not.toBeNull();
      expect(parsed2?.unit).toBe('T');
      expect(parsed2?.count).toBe(250);

      const parsed3 = parseTimeframeInput('100t');
      expect(parsed3).not.toBeNull();
      expect(parsed3?.unit).toBe('T');
      expect(parsed3?.count).toBe(100);
    });

    it('exposes Seconds, Intraday/Positional, and Ticks units cleanly in TIMEFRAME_UNIT_OPTIONS', () => {
      expect(TIMEFRAME_UNIT_OPTIONS.map((opt) => opt.unit)).toEqual(['s', 'm', 'h', 'D', 'W', 'M', 'T']);
      const builtTick = buildCanonicalTimeframe(500, 'T');
      expect(builtTick).not.toBeNull();
      expect(builtTick?.canonical).toBe('500T');
      expect(builtTick?.label).toBe('500 Ticks');
    });

    it('formats countdown as tick counter for tick timeframes', () => {
      const countdown = formatCandleCloseCountdown('500T', 1700000000000);
      expect(countdown).toBe('500 T');
    });
  });

  describe('Tick Aggregation & Candle Formation', () => {
    it('aggregates individual ticks into OHLCV candle and updates running progress', () => {
      const baseMs = 1700000000000;

      // Tick 1
      const res1 = engine.processTick('BTCUSDT', '3T', {
        price: 100,
        quantity: 1.5,
        timestampMs: baseMs,
      });
      expect(res1).not.toBeNull();
      if (!res1) return;

      expect(res1.completedCandle).toBeUndefined();
      expect(res1.updatedCandle.open).toBe(100);
      expect(res1.updatedCandle.high).toBe(100);
      expect(res1.updatedCandle.low).toBe(100);
      expect(res1.updatedCandle.close).toBe(100);
      expect(res1.updatedCandle.volume).toBe(1.5);
      expect(res1.updatedCandle.isComplete).toBe(false);
      expect(res1.progress.currentTicks).toBe(1);
      expect(res1.progress.targetTicks).toBe(3);
      expect(res1.progress.progressPercent).toBe(33);

      // Tick 2 (Higher price)
      const res2 = engine.processTick('BTCUSDT', '3T', {
        price: 105,
        quantity: 2.0,
        timestampMs: baseMs + 100,
      });
      expect(res2).not.toBeNull();
      if (!res2) return;

      expect(res2.completedCandle).toBeUndefined();
      expect(res2.updatedCandle.open).toBe(100);
      expect(res2.updatedCandle.high).toBe(105);
      expect(res2.updatedCandle.low).toBe(100);
      expect(res2.updatedCandle.close).toBe(105);
      expect(res2.updatedCandle.volume).toBe(3.5);
      expect(res2.progress.currentTicks).toBe(2);
      expect(res2.progress.progressPercent).toBe(67);

      // Tick 3 (Lower price, reaching 3/3 target ticks)
      const res3 = engine.processTick('BTCUSDT', '3T', {
        price: 98,
        quantity: 0.5,
        timestampMs: baseMs + 200,
      });
      expect(res3).not.toBeNull();
      if (!res3) return;

      // Candle should now be completed!
      expect(res3.completedCandle).toBeDefined();
      expect(res3.completedCandle?.isComplete).toBe(true);
      expect(res3.completedCandle?.open).toBe(100);
      expect(res3.completedCandle?.high).toBe(105);
      expect(res3.completedCandle?.low).toBe(98);
      expect(res3.completedCandle?.close).toBe(98);
      expect(res3.completedCandle?.volume).toBe(4.0);

      // History should now contain the completed candle
      const history = engine.getCandles('BTCUSDT', '3T');
      expect(history.length).toBe(1);
      expect(history[0].isComplete).toBe(true);

      // Next tick (Tick 4) starts fresh new candle
      const res4 = engine.processTick('BTCUSDT', '3T', {
        price: 99,
        quantity: 1.0,
        timestampMs: baseMs + 300,
      });
      expect(res4?.completedCandle).toBeUndefined();
      expect(res4?.updatedCandle.open).toBe(99);
      expect(res4?.updatedCandle.close).toBe(99);
      expect(res4?.progress.currentTicks).toBe(1);

      // Total candles in getCandles: 1 completed + 1 partial = 2
      const allCandles = engine.getCandles('BTCUSDT', '3T');
      expect(allCandles.length).toBe(2);
      expect(allCandles[0].isComplete).toBe(true);
      expect(allCandles[1].isComplete).toBe(false);
    });

    it('seeds tick history proportionally: 100T produces more bars than 1000T from same data', () => {
      const baseMs = 1700000000000;
      const manyCandles = Array.from({ length: 50 }, (_, i) => ({
        symbol: 'BTCUSDT',
        timeframe: '1m',
        openTimeMs: baseMs + i * 60000,
        open: 100 + i,
        high: 102 + i,
        low: 99 + i,
        close: 101 + i,
        volume: 10,
        isComplete: true,
        source: 'TEST',
        ingestedAt: new Date(baseMs + i * 60000).toISOString(),
      }));

      const engine100 = new TickAggregatorEngine();
      engine100.seedFromCandles('BTCUSDT', '100T', manyCandles as any);
      const candles100 = engine100.getCandles('BTCUSDT', '100T');

      const engine1000 = new TickAggregatorEngine();
      engine1000.seedFromCandles('BTCUSDT', '1000T', manyCandles as any);
      const candles1000 = engine1000.getCandles('BTCUSDT', '1000T');

      // 100T should have significantly more granular bars than 1000T
      expect(candles100.length).toBeGreaterThan(candles1000.length);
      expect(candles1000.length).toBeLessThanOrEqual(candles100.length / 2);
    });
  });
});
