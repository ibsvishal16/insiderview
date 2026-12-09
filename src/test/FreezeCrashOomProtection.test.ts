import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { calculateRenkoBricks, resolveEffectiveRenkoBoxSize } from '../chart-engine/renko';
import { buildRangeBars } from '../chart-engine/orderflow-bars';
import { MarketHotCache } from '../../electron/storage/hot-ring-buffer';
import { StorageEngine } from '../../electron/storage';
import type { CanonicalCandle } from '../types/market';

function makeSyntheticCandles(count: number, startPrice: number, stepMs = 1_200_000): CanonicalCandle[] {
  const baseMs = Date.UTC(2026, 5, 1, 0, 0, 0);
  const out: CanonicalCandle[] = new Array(count);
  let price = startPrice;
  for (let i = 0; i < count; i += 1) {
    const wave = Math.sin(i / 25) * (startPrice * 0.04);
    const open = Math.max(0.01, price);
    const close = Math.max(0.01, startPrice + wave + ((i % 7) - 3) * (startPrice * 0.005));
    const high = Math.max(open, close) * 1.015;
    const low = Math.max(0.005, Math.min(open, close) * 0.985);
    out[i] = {
      instrumentId: 'COINDCX_FUTURES:ALICEUSDT',
      symbol: 'ALICEUSDT',
      timeframe: '20m',
      openTimeMs: baseMs + i * stepMs,
      open,
      high,
      low,
      close,
      volume: 15_000 + (i % 500),
      isComplete: i < count - 1,
      source: 'coindcx_rest',
      ingestedAt: '',
    };
    price = close;
  }
  return out;
}

describe('Startup Freeze, Renko/Range OOM & Storage Stall Protection', () => {
  it('bounds Renko bricks and ignores corrupted tiny locked ATR boxes without OOM or multi-second freeze', () => {
    const candles = makeSyntheticCandles(12_000, 1.25);

    // 1. Corrupted tiny locked ATR (e.g. legacy 1m ATR or PEPE box 0.00001 locked under 20m ALICEUSDT) must be rejected
    const effectiveAtr = resolveEffectiveRenkoBoxSize({
      candles,
      method: 'ATR',
      configuredBoxSize: 0.00001,
      atrPeriod: 14,
      atrMultiplier: 1,
      lockedAtrBoxes: {
        'COINDCX_FUTURES:ALICEUSDT|20m|14|1': 0.00001,
      },
      alreadyValidated: true,
    });
    expect(effectiveAtr).not.toBeNull();
    expect(effectiveAtr!).toBeGreaterThan(0.005);

    // 2. Even an explicit tiny FIXED box size (e.g. 0.0001 from PEPE applied to 12,000 ALICEUSDT bars) must stay bounded & fast
    const t0 = performance.now();
    const res = calculateRenkoBricks(candles, 0.0001, null, 'OHLC', { alreadyValidated: true });
    const elapsedMs = performance.now() - t0;

    expect(res.bricks.length).toBeGreaterThan(0);
    expect(res.bricks.length).toBeLessThanOrEqual(10_000);
    expect(res.logicalTimeMap.size).toBeLessThanOrEqual(10_000);
    expect(elapsedMs).toBeLessThan(1_000);
  });

  it('bounds Range Bars on pathological tiny fixed rangeSize without OOM or freeze', () => {
    const candles = makeSyntheticCandles(12_000, 1.25);
    const t0 = performance.now();
    const res = buildRangeBars(candles, 0.0001, 0.0001, true, true);
    const elapsedMs = performance.now() - t0;

    expect(res.bars.length).toBeGreaterThan(0);
    expect(res.bars.length).toBeLessThanOrEqual(10_000);
    expect(res.timeMap.size).toBeLessThanOrEqual(10_000);
    expect(elapsedMs).toBeLessThan(1_000);
  });

  it('ingests 12,000 older historical candles into MarketHotCache after live tail bars in O((N+M) log(N+M)) without stalling Main', () => {
    const cache = new MarketHotCache({ candleRingCapacity: 4_500 });
    const baseMs = Date.UTC(2026, 5, 1, 0, 0, 0);
    const stepMs = 1_200_000;

    // Live poll populates newest 3 bars first (the exact startup sequence that previously triggered O(N * 4500) stall)
    const liveTail = Array.from({ length: 3 }, (_, idx) => ({
      instrumentId: 'COINDCX_FUTURES:ALICEUSDT',
      symbol: 'ALICEUSDT',
      provider: 'COINDCX_FUTURES',
      productType: 'FUTURES',
      timeframe: '20m',
      openTimeMs: baseMs + (12_000 + idx) * stepMs,
      open: 1.2,
      high: 1.25,
      low: 1.18,
      close: 1.22,
      volume: 1000,
      isComplete: idx < 2,
      source: 'coindcx_rest',
      updatedAtMs: Date.now(),
    }));
    cache.upsertCandlesBatch(liveTail);

    const historyBatch = Array.from({ length: 12_000 }, (_, idx) => ({
      instrumentId: 'COINDCX_FUTURES:ALICEUSDT',
      symbol: 'ALICEUSDT',
      provider: 'COINDCX_FUTURES',
      productType: 'FUTURES',
      timeframe: '20m',
      openTimeMs: baseMs + idx * stepMs,
      open: 1.1,
      high: 1.2,
      low: 1.05,
      close: 1.15,
      volume: 500,
      isComplete: true,
      source: 'coindcx_rest',
      updatedAtMs: Date.now() - 1000,
    }));

    const t0 = performance.now();
    cache.upsertCandlesBatch(historyBatch);
    const elapsedMs = performance.now() - t0;

    const recent = cache.getRecentCandles('COINDCX_FUTURES:ALICEUSDT', '20m', 4_500);
    expect(recent).not.toBeNull();
    expect(recent!.length).toBe(4_500);
    // Newest live tail bar must still be preserved at the end in sorted order
    expect(recent![recent!.length - 1].openTimeMs).toBe(liveTail[2].openTimeMs);
    expect(recent![0].openTimeMs).toBeLessThan(recent![1].openTimeMs);
    expect(elapsedMs).toBeLessThan(500);
  });

  it('opens DuckDB with bounded memory_limit and purges legacy off-grid 20m rows while keeping aligned 20m and FYERS bars', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'iv-oom-mig-'));
    const storage = new StorageEngine({ baseDir: tmpDir, flushIntervalMs: 50 });
    await storage.start();
    try {
      const alignedMs = Date.UTC(2026, 11, 8, 10, 0, 0); // divisible by 20m (1_200_000)
      const offGridMs = alignedMs + 60_000; // 10:01 (legacy v0.2.0-beta.2 1m bar stored as 20m!)
      const fyersIstMs = Date.UTC(2026, 11, 8, 3, 45, 0); // 09:15 IST (valid FYERS 20m bar, not divisible by 20m UTC)

      storage.ingestCandles([
        {
          instrumentId: 'COINDCX_FUTURES:ALICEUSDT',
          symbol: 'ALICEUSDT',
          provider: 'COINDCX_FUTURES',
          productType: 'FUTURES',
          timeframe: '20m',
          openTimeMs: alignedMs,
          open: 1.2,
          high: 1.22,
          low: 1.19,
          close: 1.21,
          volume: 1000,
          isComplete: true,
          source: 'coindcx_rest',
          updatedAtMs: Date.now(),
        },
        {
          instrumentId: 'COINDCX_FUTURES:ALICEUSDT',
          symbol: 'ALICEUSDT',
          provider: 'COINDCX_FUTURES',
          productType: 'FUTURES',
          timeframe: '20m',
          openTimeMs: offGridMs,
          open: 1.21,
          high: 1.23,
          low: 1.2,
          close: 1.22,
          volume: 500,
          isComplete: true,
          source: 'coindcx_rest',
          updatedAtMs: Date.now(),
        },
        {
          instrumentId: 'FYERS:INDEX:NIFTY50',
          symbol: 'NIFTY 50',
          provider: 'FYERS',
          productType: 'INDEX',
          timeframe: '20m',
          openTimeMs: fyersIstMs,
          open: 25800,
          high: 25850,
          low: 25780,
          close: 25820,
          volume: 50000,
          isComplete: true,
          source: 'fyers_rest',
          updatedAtMs: Date.now(),
        },
      ]);
      await storage.flushWriteBuffer();

      const purged = await storage.marketStore.purgeOffGridCustomTimeframeCandles();
      expect(purged.deletedRows).toBe(1);

      const coinDcxRes = await storage.marketStore.queryCandles({
        instrumentId: 'COINDCX_FUTURES:ALICEUSDT',
        timeframe: '20m',
        limit: 50,
      });
      expect(coinDcxRes).toHaveLength(1);
      expect(coinDcxRes[0].openTimeMs).toBe(alignedMs);

      const fyersRes = await storage.marketStore.queryCandles({
        instrumentId: 'FYERS:INDEX:NIFTY50',
        timeframe: '20m',
        limit: 50,
      });
      expect(fyersRes).toHaveLength(1);
      expect(fyersRes[0].openTimeMs).toBe(fyersIstMs);
    } finally {
      await storage.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
