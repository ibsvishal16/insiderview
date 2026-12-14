import { describe, expect, it, vi } from 'vitest';
import {
  CandlestickChartController,
  DEFAULT_CHART_SETTINGS,
  buildRenkoAtrLockKey,
  calculateRenkoBricks,
  calculateWilderAtr,
  resolveEffectiveRenkoBoxSize,
  sanitizeChartSettings,
} from '../chart-engine';
import type { CanonicalCandle, RenkoLockedAnchor } from '../types/market';

function makeCandles(
  count: number,
  startMs = 1700000000000,
  instrumentId = 'BINANCE:FUTURES:BTCUSDT',
  basePrice = 78169.5,
): CanonicalCandle[] {
  const out: CanonicalCandle[] = [];
  let price = basePrice;
  for (let i = 0; i < count; i++) {
    const delta = Math.round(Math.sin(i / 6) * 260 + ((i % 7) - 3) * 75);
    const open = price;
    const close = open + delta;
    const high = Math.max(open, close) + 95;
    const low = Math.min(open, close) - 85;
    out.push({
      symbol: 'BTCUSDT',
      instrumentId,
      timeframe: '15m',
      openTimeMs: startMs + i * 900_000,
      open,
      high,
      low,
      close,
      volume: 15 + (i % 5),
      isComplete: true,
      source: 'TEST_FIXTURE',
      ingestedAt: '2026-11-12T00:00:00Z',
    });
    price = close;
  }
  return out;
}

describe('P0 Renko Stability Fix — Strict Regression Audit', () => {
  it('990 -> +510 prepended candles: preserves 100% of overlapping bricks with 0 mismatches via persisted anchor metadata', () => {
    const full1500 = makeCandles(1500);
    const latest990 = full1500.slice(510);

    const container = document.createElement('div');
    document.body.appendChild(container);

    let persistedLocks: Record<string, number> = {};
    let persistedAnchors: Record<string, RenkoLockedAnchor> = {};

    const ctrl = new CandlestickChartController({
      container,
      chartType: 'renko',
      settings: {
        ...DEFAULT_CHART_SETTINGS,
        renkoMethod: 'ATR',
        renkoAtrPeriod: 14,
        renkoAtrMultiplier: 1,
      },
      onRenkoAtrBoxLocked: (lockKey, boxSize, anchor) => {
        persistedLocks = { ...persistedLocks, [lockKey]: boxSize };
        if (anchor) {
          persistedAnchors = { ...persistedAnchors, [lockKey]: anchor };
        }
        ctrl.applySettings({
          renkoLockedAtrBoxes: persistedLocks,
          renkoLockedAnchors: persistedAnchors,
        });
      },
    });

    // 1. Render latest 990 candles
    ctrl.setCandles(latest990, { chartType: 'renko' });
    const boxBefore = ctrl.getEffectiveRenkoBoxSize();
    const bricks990 = ctrl.getRenderedRenkoBricks();
    expect(boxBefore).not.toBeNull();
    expect(bricks990.length).toBeGreaterThan(100);
    expect(Object.keys(persistedAnchors)).toHaveLength(1);
    const [lockKey] = Object.keys(persistedAnchors);
    expect(persistedAnchors[lockKey].anchorTimeMs).toBe(latest990[0].openTimeMs);

    // 2. Prepend 510 older candles (1500 total)
    ctrl.setCandles(full1500, { chartType: 'renko' });
    const boxAfter = ctrl.getEffectiveRenkoBoxSize();
    const bricks1500 = ctrl.getRenderedRenkoBricks();
    expect(boxAfter).toBe(boxBefore);
    expect(bricks1500.length).toBeGreaterThan(bricks990.length);

    // 3. Compare EVERY previously existing overlapping brick (sourceTimeMs >= latest990[0].openTimeMs)
    const overlap1500 = bricks1500.filter((b) => b.sourceTimeMs >= latest990[0].openTimeMs);
    expect(overlap1500.length).toBe(bricks990.length);

    let mismatches = 0;
    for (let i = 0; i < bricks990.length; i++) {
      const a = bricks990[i];
      const b = overlap1500[i];
      if (
        a.sourceTimeMs !== b.sourceTimeMs ||
        a.open !== b.open ||
        a.high !== b.high ||
        a.low !== b.low ||
        a.close !== b.close ||
        a.direction !== b.direction
      ) {
        mismatches += 1;
      }
    }
    expect(mismatches).toBe(0);

    // 4. Simulate 25 live updates to the forming candle
    const formingOpenMs = full1500[full1500.length - 1].openTimeMs + 900_000;
    const baseClose = full1500[full1500.length - 1].close;
    for (let t = 1; t <= 25; t++) {
      ctrl.updateCandle({
        symbol: 'BTCUSDT',
        instrumentId: 'BINANCE:FUTURES:BTCUSDT',
        timeframe: '15m',
        openTimeMs: formingOpenMs,
        open: baseClose,
        high: baseClose + t * 80,
        low: baseClose - t * 60,
        close: baseClose + (t % 2 === 0 ? t * 45 : -t * 35),
        volume: 10 + t,
        isComplete: false,
        source: 'LIVE_WS_TEST',
        ingestedAt: '2026-11-12T00:00:00Z',
      });
      expect(ctrl.getEffectiveRenkoBoxSize()).toBe(boxBefore);
      const liveBricks = ctrl.getRenderedRenkoBricks();
      const confirmedAfterLive = liveBricks.filter((b) => b.sourceTimeMs < formingOpenMs);
      expect(confirmedAfterLive.length).toBe(bricks1500.length);
      for (let i = 0; i < bricks1500.length; i++) {
        expect(confirmedAfterLive[i]).toEqual(bricks1500[i]);
      }
    }

    ctrl.destroy();

    // 5. Simulated restart with persisted locks & anchors
    const ctrlRestart = new CandlestickChartController({
      container,
      chartType: 'renko',
      settings: sanitizeChartSettings({
        ...DEFAULT_CHART_SETTINGS,
        renkoMethod: 'ATR',
        renkoAtrPeriod: 14,
        renkoAtrMultiplier: 1,
        renkoLockedAtrBoxes: persistedLocks,
        renkoLockedAnchors: persistedAnchors,
      }),
    });
    ctrlRestart.setCandles(full1500, { chartType: 'renko' });
    expect(ctrlRestart.getEffectiveRenkoBoxSize()).toBe(boxBefore);
    expect(ctrlRestart.getRenderedRenkoBricks()).toEqual(bricks1500);

    ctrlRestart.destroy();
    container.remove();
  });

  it('isolates Spot vs Futures series identities and rebuilds cleanly on explicit ATR change', () => {
    const futuresCandles = makeCandles(60, 1700000000000, 'BINANCE:FUTURES:BTCUSDT', 78100);
    const spotCandles = makeCandles(60, 1700000000000, 'BINANCE:SPOT:BTCUSDT', 78250).map((c) => ({
      ...c,
      high: c.high + 140,
      low: c.low - 120,
    }));

    const futKey = buildRenkoAtrLockKey(futuresCandles, 14, 1.0);
    const spotKey = buildRenkoAtrLockKey(spotCandles, 14, 1.0);
    expect(futKey).toBe('BINANCE:FUTURES:BTCUSDT|15m|14|1');
    expect(spotKey).toBe('BINANCE:SPOT:BTCUSDT|15m|14|1');
    expect(futKey).not.toBe(spotKey);

    const container = document.createElement('div');
    document.body.appendChild(container);
    const lockedSpy = vi.fn();

    const ctrl = new CandlestickChartController({
      container,
      chartType: 'renko',
      settings: { ...DEFAULT_CHART_SETTINGS, renkoMethod: 'ATR', renkoAtrPeriod: 14, renkoAtrMultiplier: 1 },
      onRenkoAtrBoxLocked: lockedSpy,
    });

    ctrl.setCandles(futuresCandles, { chartType: 'renko' });
    const futBox = ctrl.getEffectiveRenkoBoxSize();
    ctrl.setCandles(spotCandles, { chartType: 'renko' });
    const spotBox = ctrl.getEffectiveRenkoBoxSize();
    expect(futBox).not.toBeNull();
    expect(spotBox).not.toBeNull();
    expect(spotBox).not.toBe(futBox);
    expect(lockedSpy).toHaveBeenCalledTimes(2);

    // Explicit ATR setting change (1*14 -> 2*20) triggers new lock & rebuild
    ctrl.applySettings({ renkoAtrPeriod: 20, renkoAtrMultiplier: 2 });
    const updatedBox = ctrl.getEffectiveRenkoBoxSize();
    expect(updatedBox).not.toBeNull();
    expect(updatedBox).not.toBe(spotBox);
    expect(lockedSpy).toHaveBeenCalledTimes(3);

    ctrl.destroy();
    container.remove();
  });

  it('excludes incomplete live candles from Wilder ATR calculation', () => {
    const candles = makeCandles(30);
    const atrCompleted = calculateWilderAtr(candles, 14);
    expect(atrCompleted).not.toBeNull();
    const withIncomplete = [
      ...candles,
      {
        ...candles[candles.length - 1],
        openTimeMs: candles[candles.length - 1].openTimeMs + 900_000,
        high: candles[candles.length - 1].open + 3000,
        low: candles[candles.length - 1].open - 2500,
        isComplete: false,
      },
    ];
    expect(calculateWilderAtr(withIncomplete, 14)).toBeCloseTo(atrCompleted!, 8);
    expect(
      resolveEffectiveRenkoBoxSize({
        candles: withIncomplete,
        method: 'ATR',
        configuredBoxSize: 100,
        atrPeriod: 14,
        atrMultiplier: 1,
        lockedAtrBoxes: { 'BINANCE:FUTURES:BTCUSDT|15m|14|1': 159.14 },
      }),
    ).toBe(159.14);
    expect(calculateRenkoBricks(candles, 159.14).resolvedAnchor?.anchorTimeMs).toBe(
      candles[0].openTimeMs,
    );
  });

  it('keeps Fixed Renko viewport horizontally stable on live ticks and maps visible range to source candle indices', () => {
    const candles = makeCandles(1200, 1700000000000, 'BINANCE:FUTURES:BTCUSDT', 75000);
    const container = document.createElement('div');
    container.style.width = '1000px';
    container.style.height = '500px';
    document.body.appendChild(container);

    const ctrl = new CandlestickChartController({
      container,
      chartType: 'renko',
      settings: {
        ...DEFAULT_CHART_SETTINGS,
        renkoMethod: 'FIXED',
        renkoBoxSize: 239.3,
        renkoSource: 'CLOSE',
      },
    });

    ctrl.setCandles(candles, { chartType: 'renko' });
    const rangeBefore = ctrl.getVisibleLogicalRange();
    expect(rangeBefore).not.toBeNull();

    // Mapped source candle range should point near the tail of the 1200 source candles, not brick indices
    const sourceRange = ctrl.getSourceCandleVisibleRange();
    expect(sourceRange).not.toBeNull();
    expect(sourceRange!.to).toBeGreaterThan(900);

    // Simulate 10 live ticks on the forming candle; visible logical range must not drift horizontally
    const last = candles[candles.length - 1];
    for (let i = 1; i <= 10; i++) {
      ctrl.updateCandle({
        ...last,
        close: last.close + (i % 2 === 0 ? 12 : -8),
        high: Math.max(last.high, last.close + 15),
        low: Math.min(last.low, last.close - 15),
        isComplete: false,
      });
    }
    const rangeAfter = ctrl.getVisibleLogicalRange();
    expect(rangeAfter).toEqual(rangeBefore);

    ctrl.destroy();
    container.remove();
  });

  it('preserves 100% of overlapping bricks for Mean Renko and UniRenko when older history is prepended', () => {
    const full = makeCandles(1500, 1700000000000, 'COINDCX:BTCUSDT', 48000);
    const initial = full.slice(500);
    const boxSize = 250;

    for (const variant of ['mean', 'unirenko'] as const) {
      const before = calculateRenkoBricks(initial, boxSize, null, 'OHLC', { variant });
      expect(before.bricks.length).toBeGreaterThan(20);
      expect(before.resolvedAnchor).not.toBeNull();

      const after = calculateRenkoBricks(full, boxSize, before.resolvedAnchor, 'OHLC', { variant });
      const anchorMs = before.resolvedAnchor!.anchorTimeMs;
      const beforeFwd = before.bricks.filter((b) => b.sourceTimeMs >= anchorMs);
      const afterFwd = after.bricks.filter((b) => b.sourceTimeMs >= anchorMs);

      expect(afterFwd.length).toBe(beforeFwd.length);
      for (let i = 0; i < beforeFwd.length; i += 1) {
        expect(afterFwd[i].open).toBe(beforeFwd[i].open);
        expect(afterFwd[i].close).toBe(beforeFwd[i].close);
        expect(afterFwd[i].direction).toBe(beforeFwd[i].direction);
        expect(afterFwd[i].sourceTimeMs).toBe(beforeFwd[i].sourceTimeMs);
      }
    }
  });
});
