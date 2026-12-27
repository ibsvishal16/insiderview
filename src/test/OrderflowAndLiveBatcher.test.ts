import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  evaluateMitigationAndNakedPocs,
  mergeLiveFootprintUpdate,
} from '../chart-engine/footprint';
import type { FootprintCandle } from '../types/market';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StorageEngine, type StoredCandle, type TimeSalesTick } from '../../electron/storage';
import {
  BinanceRestAdapter,
  LiveEventBatcher,
  MarketFeedManager,
  resolveBinanceTarget,
  type FeedFetchFn,
  type RendererStreamEvent,
} from '../../electron/feeds';
import { OrderflowEngine } from '../../electron/orderflow';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore Windows temp lock
    }
  }
});

describe('Step 2: Batched Live IPC Emitter & DuckDB Orderflow Compute Engine', () => {
  it('resolves 3-segment BINANCE:SPOT:BTCUSDT and BINANCE:FUTURES:BTCUSDT IDs accurately', () => {
    expect(resolveBinanceTarget('BINANCE:SPOT:BTCUSDT')).toEqual({
      productType: 'SPOT',
      provider: 'BINANCE_SPOT',
      symbol: 'BTCUSDT',
      instrumentId: 'BINANCE_SPOT:BTCUSDT',
    });
    expect(resolveBinanceTarget('BINANCE:FUTURES:ETHUSDT')).toEqual({
      productType: 'FUTURES',
      provider: 'BINANCE_FUTURES',
      symbol: 'ETHUSDT',
      instrumentId: 'BINANCE_FUTURES:ETHUSDT',
    });
  });

  it('LiveEventBatcher coalesces high-frequency candles & orderbooks, bounds trade bursts, and preserves every Whale alert', () => {
    const emitted: RendererStreamEvent[] = [];
    const batcher = new LiveEventBatcher({
      sink: (evt) => emitted.push(evt),
      flushIntervalMs: 50,
      maxTradesPerFlush: 5,
    });

    try {
      // 10 rapid updates on the same active 1m candle -> coalesced to 1 event with latest close
      const baseCandle: StoredCandle = {
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE_SPOT',
        productType: 'SPOT',
        timeframe: '1m',
        openTimeMs: 1_700_000_040_000,
        open: 90_000,
        high: 90_050,
        low: 89_990,
        close: 90_000,
        volume: 1,
        isComplete: false,
        source: 'binance_rest',
        updatedAtMs: 1_700_000_041_000,
      };
      for (let i = 1; i <= 10; i++) {
        batcher.pushCandleUpdate({ ...baseCandle, close: 90_000 + i * 5, volume: i });
      }

      // 8 rapid trades with maxTradesPerFlush=5 -> keeps 5 newest trades
      for (let i = 1; i <= 8; i++) {
        batcher.pushTradeUpdate({
          tradeId: `t-${i}`,
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE_SPOT',
          timestampMs: 1_700_000_040_000 + i * 100,
          price: 90_000 + i,
          qty: 0.5,
          quoteValue: (90_000 + i) * 0.5,
          side: i % 2 === 0 ? 'BUY' : 'SELL',
        });
      }

      // 2 whale alerts -> never coalesced away
      batcher.pushLargeOrderAlert({
        eventId: 'whale-1',
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE_SPOT',
        timestampMs: 1_700_000_041_000,
        price: 90_050,
        qty: 3,
        notionalValue: 270_150,
        side: 'BUY',
        eventType: 'WHALE_TRADE',
        thresholdUsed: 50_000,
      });
      batcher.pushLargeOrderAlert({
        eventId: 'whale-2',
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE_SPOT',
        timestampMs: 1_700_000_041_500,
        price: 90_040,
        qty: 2,
        notionalValue: 180_080,
        side: 'SELL',
        eventType: 'WHALE_TRADE',
        thresholdUsed: 50_000,
      });

      const flushed = batcher.flushNow();
      expect(flushed).toBe(1 + 5 + 2); // 1 coalesced candle + 5 newest trades + 2 whale alerts

      const candleEvts = emitted.filter((e) => e.type === 'live_candle_update');
      const tradeEvts = emitted.filter((e) => e.type === 'live_trade_update');
      const whaleEvts = emitted.filter((e) => e.type === 'live_large_order_alert');

      expect(candleEvts).toHaveLength(1);
      expect((candleEvts[0].payload.candle as { close: number }).close).toBe(90_050);

      expect(tradeEvts).toHaveLength(5);
      expect(tradeEvts[0].payload.tradeId).toBe('t-4');
      expect(tradeEvts[4].payload.tradeId).toBe('t-8');

      expect(whaleEvts).toHaveLength(2);
      expect(emitted.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
      expect(batcher.stats().totalCoalescedDrops).toBe(9 + 3);
    } finally {
      batcher.stop();
    }
  });

  it('OrderflowEngine computes real Footprint, Volume Profile (POC/VAH/VAL), Delta Profile (4-tier POC), and OHLCV fallback', async () => {
    const dir = makeTempDir('iv-orderflow-');
    const storage = new StorageEngine({ baseDir: dir, flushIntervalMs: 50 });
    await storage.start();
    const orderflow = new OrderflowEngine(storage);

    try {
      const baseMs = 1_700_000_100_000 - (1_700_000_100_000 % 60_000);
      const ticks: TimeSalesTick[] = [
        // Price 90000: heavy aggressive BUY (askVolume = 10), small SELL (bidVolume = 2) -> +8 delta, 12 vol (POC)
        { tradeId: 'a1', instrumentId: 'BINANCE_SPOT:BTCUSDT', symbol: 'BTCUSDT', provider: 'BINANCE_SPOT', timestampMs: baseMs + 1_000, price: 90_000, qty: 10, quoteValue: 900_000, side: 'BUY' },
        { tradeId: 'a2', instrumentId: 'BINANCE_SPOT:BTCUSDT', symbol: 'BTCUSDT', provider: 'BINANCE_SPOT', timestampMs: baseMs + 2_000, price: 90_000, qty: 2, quoteValue: 180_000, side: 'SELL' },
        // Price 90010: aggressive SELL (bidVolume = 6), BUY (askVolume = 1) -> -5 delta, 7 vol
        { tradeId: 'a3', instrumentId: 'BINANCE_SPOT:BTCUSDT', symbol: 'BTCUSDT', provider: 'BINANCE_SPOT', timestampMs: baseMs + 5_000, price: 90_010, qty: 6, quoteValue: 540_060, side: 'SELL' },
        { tradeId: 'a4', instrumentId: 'BINANCE_SPOT:BTCUSDT', symbol: 'BTCUSDT', provider: 'BINANCE_SPOT', timestampMs: baseMs + 8_000, price: 90_010, qty: 1, quoteValue: 90_010, side: 'BUY' },
        // Price 90020: light BUY (askVolume = 3) -> +3 delta, 3 vol
        { tradeId: 'a5', instrumentId: 'BINANCE_SPOT:BTCUSDT', symbol: 'BTCUSDT', provider: 'BINANCE_SPOT', timestampMs: baseMs + 12_000, price: 90_020, qty: 3, quoteValue: 270_060, side: 'BUY' },
      ];
      storage.ingestTimeSales(ticks);
      await storage.flushWriteBuffer();

      // 1. Real Execution Footprint
      const fp = await orderflow.computeFootprint({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1m',
        limit: 10,
      });
      expect(fp.hasData).toBe(true);
      expect(fp.provenance).toBe('LOCAL_DUCKDB_TRADES');
      const fpCandles = fp.candles as Array<{
        totalAskVolume: number;
        totalBidVolume: number;
        candleDelta: number;
        isEstimated: boolean;
        levels: unknown[];
      }>;
      expect(fpCandles).toHaveLength(1);
      expect(fpCandles[0].isEstimated).toBe(false);
      expect(fpCandles[0].totalAskVolume).toBeCloseTo(14);
      expect(fpCandles[0].totalBidVolume).toBeCloseTo(8);
      expect(fpCandles[0].candleDelta).toBeCloseTo(6);
      expect(fpCandles[0].levels.length).toBeGreaterThanOrEqual(3);

      // 2. Latest Footprint + Availability
      const latestFp = await orderflow.getLatestFootprint({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1m',
      });
      expect(latestFp.available).toBe(true);

      const avail = await orderflow.getFootprintAvailability({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1m',
      });
      expect(avail.hasCapturedFootprint).toBe(true);
      expect(avail.capturedCandleCount).toBe(1);

      // 3. Volume Profile (POC + 70% Value Area)
      const vp = await orderflow.computeVolumeProfile({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1m',
        rows: 10,
        valueAreaPercent: 70,
      });
      expect(vp.hasData).toBe(true);
      expect(vp.volumeType).toBe('REAL_VOLUME');
      expect(vp.totalVolume).toBeCloseTo(22);
      expect(Number(vp.valPrice)).toBeLessThanOrEqual(Number(vp.pocPrice));
      expect(Number(vp.pocPrice)).toBeLessThanOrEqual(Number(vp.vahPrice));

      // 4. Delta Profile (4-tier Delta POC -> 90000 with +8 delta)
      const dp = await orderflow.computeDeltaProfile({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1m',
      });
      expect(dp.hasData).toBe(true);
      expect(dp.dataCoverageStatus).toBe('COMPLETE');
      const stats = dp.statistics as {
        netDelta: number;
        deltaPocPrice: number;
        deltaPocDelta: number;
        maxPositiveDeltaPrice: number;
        maxNegativeDeltaPrice: number;
      };
      expect(stats.netDelta).toBeCloseTo(6);
      expect(stats.deltaPocDelta).toBeCloseTo(8);
      expect(stats.deltaPocPrice).toBeCloseTo(90_000, 0);
      expect(stats.maxNegativeDeltaPrice).toBeGreaterThan(stats.deltaPocPrice);

      // 5. OHLCV Estimated Fallback on symbol with candles only (no ticks yet)
      storage.ingestCandles([
        {
          instrumentId: 'BINANCE_SPOT:ETHUSDT',
          symbol: 'ETHUSDT',
          provider: 'BINANCE_SPOT',
          productType: 'SPOT',
          timeframe: '1m',
          openTimeMs: baseMs,
          open: 3000,
          high: 3020,
          low: 2990,
          close: 3015,
          volume: 100,
          buyVolume: 65,
          sellVolume: 35,
          tradeCount: 50,
          isComplete: true,
          source: 'binance_rest',
          updatedAtMs: baseMs + 59_000,
        },
      ]);
      const estFp = await orderflow.computeFootprint({
        instrumentId: 'BINANCE_SPOT:ETHUSDT',
        symbol: 'ETHUSDT',
        timeframe: '1m',
        limit: 5,
      });
      expect(estFp.hasData).toBe(true);
      expect(estFp.provenance).toBe('CANDLE_TAKER_VOLUME_ESTIMATE');
      const estCandles = estFp.candles as Array<{ isEstimated: boolean; candleDelta: number }>;
      expect(estCandles[0].isEstimated).toBe(true);
      expect(estCandles[0].candleDelta).toBeCloseTo(30);
    } finally {
      await storage.stop();
    }
  });

  it('MarketFeedManager pushes batched live_candle_update, live_trade_update, and live_large_order_alert during poll sweep', async () => {
    const dir = makeTempDir('iv-live-push-');
    const storage = new StorageEngine({ baseDir: dir, flushIntervalMs: 50 });
    await storage.start();

    const pushed: RendererStreamEvent[] = [];
    const batcher = new LiveEventBatcher({
      sink: (e) => pushed.push(e),
      flushIntervalMs: 50,
    });

    const nowMs = Date.now();
    const mockFetch: FeedFetchFn = async (url) => {
      if (url.includes('/api/v3/klines')) {
        return new Response(
          JSON.stringify([
            [nowMs - 120_000, '90000', '90020', '89990', '90010', '5', nowMs - 60_001, '450000', 10, '3'],
            [nowMs - 60_000, '90010', '90080', '90005', '90075', '8', nowMs + 10_000, '720000', 22, '5'],
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/v3/aggTrades')) {
        return new Response(
          JSON.stringify([
            { a: 501, p: '90075.00', q: '1.50', T: nowMs - 100, m: false }, // $135,112.50 Whale BUY
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    };

    const adapter = new BinanceRestAdapter({ fetchFn: mockFetch });
    const manager = new MarketFeedManager({
      storage,
      adapters: [adapter],
      liveBatcher: batcher,
      largeOrderThresholdUsd: 50_000,
      enableAutoPoll: false,
    });
    manager.start();

    try {
      const subRes = manager.subscribe({
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1m',
        ownerId: 'pane-1',
      });
      expect(subRes.streamState).toBe('CONNECTED');
      expect(subRes.channelName).toBe('btcusdt@kline_1m');
      await manager.pollActiveSubscriptions();
      batcher.flushNow();

      expect(pushed.some((e) => e.type === 'stream_status_changed')).toBe(true);
      expect(pushed.some((e) => e.type === 'live_candle_update')).toBe(true);
      expect(pushed.some((e) => e.type === 'live_quote_update')).toBe(true);
      expect(pushed.some((e) => e.type === 'live_trade_update')).toBe(true);
      expect(pushed.some((e) => e.type === 'live_large_order_alert')).toBe(true);
    } finally {
      manager.stop();
      batcher.stop();
      await storage.stop();
    }
  });

  it('OrderflowEngine.computeInnerFootprint aggregates 1m sub-bars strictly onto parent 1h candles with zero sub-timeframe timestamp leakage', async () => {
    const dir = makeTempDir('iv-inner-fp-');
    const storage = new StorageEngine({ baseDir: dir, flushIntervalMs: 50 });
    await storage.start();
    const orderflow = new OrderflowEngine(storage);

    try {
      const hour1 = Date.UTC(2026, 10, 10, 9, 0, 0);
      const hour2 = Date.UTC(2026, 10, 10, 10, 0, 0);
      const hour3 = Date.UTC(2026, 10, 10, 11, 0, 0);

      // Ingest 3 parent 1h candles
      storage.ingestCandles([
        {
          instrumentId: 'BINANCE_FUTURES:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE_FUTURES',
          productType: 'FUTURES',
          timeframe: '1h',
          openTimeMs: hour1,
          open: 60000,
          high: 60200,
          low: 59900,
          close: 60120,
          volume: 600,
          buyVolume: 360,
          sellVolume: 240,
          tradeCount: 1200,
          isComplete: true,
          source: 'binance_rest',
          updatedAtMs: hour1 + 3_599_000,
        },
        {
          instrumentId: 'BINANCE_FUTURES:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE_FUTURES',
          productType: 'FUTURES',
          timeframe: '1h',
          openTimeMs: hour2,
          open: 60120,
          high: 60250,
          low: 59850,
          close: 59950,
          volume: 900,
          buyVolume: 380,
          sellVolume: 520,
          tradeCount: 1800,
          isComplete: true,
          source: 'binance_rest',
          updatedAtMs: hour2 + 3_599_000,
        },
        {
          instrumentId: 'BINANCE_FUTURES:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE_FUTURES',
          productType: 'FUTURES',
          timeframe: '1h',
          openTimeMs: hour3,
          open: 59950,
          high: 60300,
          low: 59900,
          close: 60260,
          volume: 500,
          buyVolume: 310,
          sellVolume: 190,
          tradeCount: 950,
          isComplete: false,
          source: 'binance_rest',
          updatedAtMs: hour3 + 1_200_000,
        },
      ]);

      // Ingest 60 x 1m intrabar candles for hour2 only (hour1 & hour3 test fallback/blending)
      const sub1m: StoredCandle[] = Array.from({ length: 60 }, (_, idx) => {
        const p = 59900 + (idx % 10) * 30;
        return {
          instrumentId: 'BINANCE_FUTURES:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE_FUTURES',
          productType: 'FUTURES',
          timeframe: '1m',
          openTimeMs: hour2 + idx * 60_000,
          open: p,
          high: p + 25,
          low: p - 15,
          close: p + (idx % 2 === 0 ? 10 : -10),
          volume: 15,
          buyVolume: 6,
          sellVolume: 9,
          tradeCount: 30,
          isComplete: true,
          source: 'binance_rest',
          updatedAtMs: hour2 + idx * 60_000 + 59_000,
        };
      });
      storage.ingestCandles(sub1m);
      await storage.flushWriteBuffer();

      const innerRes = await orderflow.computeInnerFootprint({
        instrumentId: 'BINANCE:FUTURES:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1h',
        limit: 10,
      });

      expect(innerRes.hasData).toBe(true);
      expect(innerRes.timeframe).toBe('1h');
      const bars = innerRes.candles as Array<{
        timeframe: string;
        candleOpenMs: number;
        totalVolume: number;
        totalAskVolume: number;
        totalBidVolume: number;
        observedInnerCount?: number;
        expectedInnerCount?: number;
        levels: Array<{ totalVolume: number }>;
      }>;

      // Must return strictly 3 parent 1h candles (never 60 raw 1m candles!)
      expect(bars).toHaveLength(3);
      expect(bars.map((b) => b.candleOpenMs)).toEqual([hour1, hour2, hour3]);
      for (const b of bars) {
        expect(b.timeframe).toBe('1h');
        expect(b.levels.length).toBeGreaterThanOrEqual(3);
        expect(b.totalVolume).toBeGreaterThan(0);
      }

      // hour2 aggregated from 60 real 1m candles: 60 * 6 ask = 360, 60 * 9 bid = 540, total = 900
      expect(bars[1].observedInnerCount).toBe(60);
      expect(bars[1].expectedInnerCount).toBe(60);
      expect(bars[1].totalAskVolume).toBeCloseTo(360, 2);
      expect(bars[1].totalBidVolume).toBeCloseTo(540, 2);
      expect(bars[1].totalVolume).toBeCloseTo(900, 2);

      // hour1 (no 1m sub-bars) still renders realistic parent OHLCV intrabar profile
      expect(bars[0].totalAskVolume).toBeCloseTo(360, 2);
      expect(bars[0].totalBidVolume).toBeCloseTo(240, 2);
    } finally {
      await storage.stop();
    }
  });

  it('OrderflowEngine.computeFootprint returns full 30-day range merging historical taker-volume candles with live ticks', async () => {
    const dir = makeTempDir('iv-30d-fp-');
    const storage = new StorageEngine({ baseDir: dir, flushIntervalMs: 50 });
    await storage.start();

    const nowHour = Math.floor(Date.now() / 3_600_000) * 3_600_000;
    const start30d = nowHour - 719 * 3_600_000;
    const candles30d: StoredCandle[] = Array.from({ length: 720 }, (_, i) => ({
      instrumentId: 'BINANCE_SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE_SPOT',
      productType: 'SPOT',
      timeframe: '1h',
      openTimeMs: start30d + i * 3_600_000,
      open: 90_000 + (i % 10) * 20,
      high: 90_150 + (i % 10) * 20,
      low: 89_900 + (i % 10) * 20,
      close: 90_080 + (i % 10) * 20,
      volume: 120,
      buyVolume: 70,
      sellVolume: 50,
      tradeCount: 200,
      isComplete: true,
      source: 'binance_rest',
      updatedAtMs: start30d + i * 3_600_000 + 3_500_000,
    }));

    const fetchSubCandlesMock = vi.fn().mockResolvedValue(candles30d);
    const orderflow = new OrderflowEngine(storage, { fetchSubCandles: fetchSubCandlesMock });

    try {
      // Only 1 latest bar has full real live ticks across the bar's price range — older 719 bars must still backfill & merge for full 30 days
      storage.ingestTimeSales([
        {
          tradeId: 'live-30d-1',
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE_SPOT',
          timestampMs: nowHour + 5_000,
          price: 90_080,
          qty: 30,
          quoteValue: 2_702_400,
          side: 'BUY',
        },
        {
          tradeId: 'live-30d-2',
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE_SPOT',
          timestampMs: nowHour + 15_000,
          price: 90_140,
          qty: 22,
          quoteValue: 1_983_080,
          side: 'BUY',
        },
        {
          tradeId: 'live-30d-3',
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE_SPOT',
          timestampMs: nowHour + 25_000,
          price: 89_920,
          qty: 20,
          quoteValue: 1_798_400,
          side: 'SELL',
        },
        {
          tradeId: 'live-30d-4',
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE_SPOT',
          timestampMs: nowHour + 35_000,
          price: 90_020,
          qty: 20,
          quoteValue: 1_800_400,
          side: 'SELL',
        },
      ]);
      await storage.flushWriteBuffer();

      const fp = await orderflow.computeFootprint({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1h',
        startTimeMs: start30d,
        limit: 720,
      });

      const parentCalls = fetchSubCandlesMock.mock.calls.filter(([req]) => req?.timeframe === '1h');
      expect(parentCalls).toHaveLength(1);
      const fpCandles = fp.candles as Array<{ candleOpenMs: number; isEstimated: boolean; candleDelta: number }>;
      expect(fpCandles).toHaveLength(720);
      expect(fpCandles[0].candleOpenMs).toBe(start30d);
      expect(fpCandles[0].isEstimated).toBe(true);
      expect(fpCandles[719].candleOpenMs).toBe(nowHour);
      expect(fpCandles[719].isEstimated).toBe(false);
      // 30 + 22 BUY - (20 + 20 SELL) = +12 real tick delta
      expect(fpCandles[719].candleDelta).toBeCloseTo(12);
    } finally {
      await storage.stop();
    }
  });

  it('populates full OHLCV volume on Footprint & Volume Profile when stored candles have default buyVolume=0, sellVolume=0 (CoinDCX/Exness/Fyers)', async () => {
    const tmpDir = makeTempDir('iv-fp-zero-split-');
    const storage = new StorageEngine({ baseDir: tmpDir });
    await storage.start();
    try {
      const nowHour = Math.floor(Date.now() / 3_600_000) * 3_600_000;
      await storage.marketStore.upsertCandlesBatch([
        {
          instrumentId: 'COINDCX_FUTURES:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'COINDCX_FUTURES',
          productType: 'FUTURES',
          timeframe: '1h',
          openTimeMs: nowHour - 3_600_000,
          open: 45_000,
          high: 45_600,
          low: 44_900,
          close: 45_450,
          volume: 15_000,
          buyVolume: 0,
          sellVolume: 0,
          tradeCount: 0,
          isComplete: true,
          source: 'coindcx_rest',
          updatedAtMs: Date.now(),
        },
      ]);

      const engine = new OrderflowEngine(storage);
      const fp = await engine.computeFootprint({
        instrumentId: 'COINDCX_FUTURES:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1h',
        limit: 10,
      });

      const candles = fp.candles as Array<{ totalVolume: number; totalAskVolume: number; totalBidVolume: number; levels: unknown[] }>;
      expect(candles).toHaveLength(1);
      expect(candles[0].totalVolume).toBeCloseTo(15_000, 0);
      expect(candles[0].totalAskVolume).toBeGreaterThan(7_500);
      expect(candles[0].totalBidVolume).toBeGreaterThan(2_000);
      expect(candles[0].levels.length).toBeGreaterThan(0);
    } finally {
      await storage.stop();
    }
  });

  it('evaluates Stacked Imbalance, Naked POC, and Unfinished Business mitigation accurately in O(N log N) and preserves delta-only live clusters', () => {
    const baseMs = 1_700_000_000_000;
    const futureBars = Array.from({ length: 10_000 }, (_, i) => ({
      openTimeMs: baseMs + i * 60_000,
      high: i === 5000 ? 120 : 105,
      low: i === 7000 ? 85 : 95,
    }));

    const t0 = performance.now();
    const res = evaluateMitigationAndNakedPocs({
      zones: [
        { candleOpenMs: baseMs, side: 'BUY', priceBottom: 88, priceTop: 90, levelsCount: 3, prices: [88, 89, 90] },
        { candleOpenMs: baseMs, side: 'BUY', priceBottom: 70, priceTop: 72, levelsCount: 3, prices: [70, 71, 72] },
        { candleOpenMs: baseMs, side: 'SELL', priceBottom: 118, priceTop: 122, levelsCount: 3, prices: [118, 120, 122] },
      ],
      pocs: [
        { candleOpenMs: baseMs, price: 100, volume: 500 },
        { candleOpenMs: baseMs, price: 60, volume: 500 },
      ],
      unfinishedLevels: [
        { candleOpenMs: baseMs, extreme: 'HIGH', price: 115, bidVolume: 10, askVolume: 20 },
        { candleOpenMs: baseMs, extreme: 'LOW', price: 80, bidVolume: 10, askVolume: 20 },
      ],
      futureBars,
      tickStep: 1,
    });
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(200);
    expect(res.zones[0]).toMatchObject({ isMitigated: true, mitigatedAtMs: baseMs + 7000 * 60_000 });
    expect(res.zones[1]).toMatchObject({ isMitigated: false, mitigatedAtMs: null });
    expect(res.zones[2]).toMatchObject({ isMitigated: true, mitigatedAtMs: baseMs + 5000 * 60_000 });
    expect(res.nakedPocs[0]).toMatchObject({ isMitigated: true, mitigatedAtMs: baseMs + 60_000 });
    expect(res.nakedPocs[1]).toMatchObject({ isMitigated: false, mitigatedAtMs: null });
    expect(res.unfinishedLevels[0]).toMatchObject({ isMitigated: true, mitigatedAtMs: baseMs + 5000 * 60_000 });
    expect(res.unfinishedLevels[1]).toMatchObject({ isMitigated: false, mitigatedAtMs: null });

    const fpMap = new Map<number, FootprintCandle>();
    fpMap.set(baseMs, {
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      timeframe: '1m',
      candleOpenMs: baseMs,
      tickSize: 10,
      captureStartMs: baseMs,
      lastTradeMs: baseMs + 1000,
      totalBidVolume: 10,
      totalAskVolume: 20,
      totalUnclassifiedVolume: 0,
      candleDelta: 10,
      totalVolume: 30,
      tradeCount: 5,
      unclassifiedTradeCount: 0,
      provenance: 'LIVE',
      aggressorClassification: 'EXCHANGE_MAKER_FLAG',
      completenessStatus: 'COMPLETE',
      isComplete: false,
      hasMissingData: false,
      updatedAtMs: baseMs + 1000,
      levels: [
        { priceLevel: 50000, bidVolume: 10, askVolume: 20, unclassifiedVolume: 0, delta: 10, totalVolume: 30, tradeCount: 5, unclassifiedTradeCount: 0 },
      ],
    });
    const merged = mergeLiveFootprintUpdate(fpMap, {
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      productType: 'SPOT',
      timeframe: '1m',
      candleOpenMs: baseMs,
      priceLevel: 50010,
      tickSize: 10,
      wasRollover: false,
      wasOutOfOrder: false,
      cluster: {
        priceLevel: 50010,
        bidVolume: 4,
        askVolume: 16,
        unclassifiedVolume: 0,
        delta: 12,
        totalVolume: 20,
        tradeCount: 3,
        unclassifiedTradeCount: 0,
      },
      candle: {
        ...fpMap.get(baseMs)!,
        updatedAtMs: baseMs + 2000,
        levels: [],
      },
    });
    expect(merged).toBe(true);
    expect(fpMap.get(baseMs)?.levels).toHaveLength(2);
  });

  it('OrderflowEngine uses 3-tier Exness intrabar hierarchy (Tier 1 live 1s -> Tier 2 real 1m/5m -> Tier 3 fallback) with sharp breakout imbalances', async () => {
    const dir = makeTempDir('iv-exness-3tier-');
    const storage = new StorageEngine({ baseDir: dir, flushIntervalMs: 50 });
    await storage.start();
    try {
      const orderflow = new OrderflowEngine(storage);
      const tfMs = 15 * 60_000;
      // Anchor to a deterministic Forex market-open weekday (Wed 14:00 UTC) so weekend runs never drop bars
      const bar1Open = Date.UTC(2026, 11, 23, 14, 0, 0);
      const bar2Open = bar1Open + tfMs;

      // Two 15m Exness EURUSD parent candles
      storage.ingestCandles([
        {
          instrumentId: 'EXNESS:FOREX:EURUSD',
          symbol: 'EURUSD',
          provider: 'EXNESS_API',
          productType: 'FOREX',
          timeframe: '15m',
          openTimeMs: bar1Open,
          open: 1.085,
          high: 1.087,
          low: 1.0848,
          close: 1.0868,
          volume: 150,
          isComplete: true,
          source: 'exness_rest',
          updatedAtMs: bar1Open + tfMs,
        },
        {
          instrumentId: 'EXNESS:FOREX:EURUSD',
          symbol: 'EURUSD',
          provider: 'EXNESS_API',
          productType: 'FOREX',
          timeframe: '15m',
          openTimeMs: bar2Open,
          open: 1.0868,
          high: 1.0874,
          low: 1.0864,
          close: 1.0869,
          volume: 120,
          isComplete: false,
          source: 'exness_rest',
          updatedAtMs: bar2Open + 60_000,
        },
      ]);

      // Real 1m intrabar candles for bar1: sharp bullish breakout with strong directional bodies
      storage.ingestCandles([
        {
          instrumentId: 'EXNESS:FOREX:EURUSD',
          symbol: 'EURUSD',
          provider: 'EXNESS_API',
          productType: 'FOREX',
          timeframe: '1m',
          openTimeMs: bar1Open,
          open: 1.085,
          high: 1.0858,
          low: 1.0849,
          close: 1.0857,
          volume: 50,
          isComplete: true,
          source: 'exness_rest',
          updatedAtMs: bar1Open + 60_000,
        },
        {
          instrumentId: 'EXNESS:FOREX:EURUSD',
          symbol: 'EURUSD',
          provider: 'EXNESS_API',
          productType: 'FOREX',
          timeframe: '1m',
          openTimeMs: bar1Open + 60_000,
          open: 1.0857,
          high: 1.0869,
          low: 1.0856,
          close: 1.0868,
          volume: 100,
          isComplete: true,
          source: 'exness_rest',
          updatedAtMs: bar1Open + 120_000,
        },
      ]);

      // Tier 1 live 1s bars for bar2 (covering bar2's active price range & volume)
      storage.ingestCandles([
        {
          instrumentId: 'EXNESS:FOREX:EURUSD',
          symbol: 'EURUSD',
          provider: 'EXNESS_API',
          productType: 'FOREX',
          timeframe: '1s',
          openTimeMs: bar2Open,
          open: 1.0865,
          high: 1.0873,
          low: 1.0865,
          close: 1.0872,
          volume: 60,
          isComplete: true,
          source: 'exness_live_1s',
          updatedAtMs: bar2Open + 1_000,
        },
        {
          instrumentId: 'EXNESS:FOREX:EURUSD',
          symbol: 'EURUSD',
          provider: 'EXNESS_API',
          productType: 'FOREX',
          timeframe: '1s',
          openTimeMs: bar2Open + 1_000,
          open: 1.0872,
          high: 1.0873,
          low: 1.0866,
          close: 1.0869,
          volume: 60,
          isComplete: true,
          source: 'exness_live_1s',
          updatedAtMs: bar2Open + 2_000,
        },
      ]);

      const fp = await orderflow.computeFootprint({
        instrumentId: 'EXNESS:FOREX:EURUSD',
        symbol: 'EURUSD',
        timeframe: '15m',
        limit: 10,
      });

      expect(fp.hasData).toBe(true);
      expect(fp.provenance).toBe('EXNESS_1S_INTRABAR_LIVE');
      const candles = fp.candles as Array<{
        candleOpenMs: number;
        provenance: string;
        aggressorClassification: string;
        totalAskVolume: number;
        totalBidVolume: number;
        levels: Array<{ priceLevel: number; askVolume: number; bidVolume: number }>;
      }>;
      expect(candles).toHaveLength(2);
      // Bar 1 uses Tier 2 real 1m intrabar candles with sharp Buy aggression (> 3x Ask vs Bid)
      expect(candles[0].provenance).toBe('EXNESS_REAL_INTRABAR');
      expect(candles[0].aggressorClassification).toBe('INTRABAR_1M_REAL_POLARITY');
      expect(candles[0].totalAskVolume).toBeGreaterThan(candles[0].totalBidVolume * 3);
      // Bar 2 uses Tier 1 real live 1s bars
      expect(candles[1].provenance).toBe('EXNESS_1S_INTRABAR_LIVE');
      expect(candles[1].aggressorClassification).toBe('INTRABAR_1S_TICK_POLARITY');
    } finally {
      await storage.stop();
    }
  });

  it('preserves full forming 1D candle Footprint levels when only partial live trades exist in Time & Sales', async () => {
    const tmpDir = makeTempDir('iv-fp-forming-1d-');
    const storage = new StorageEngine({ baseDir: tmpDir, flushIntervalMs: 50 });
    await storage.start();
    try {
      const todayOpen = Math.floor(Date.now() / 86_400_000) * 86_400_000;
      await storage.marketStore.upsertCandlesBatch([
        {
          instrumentId: 'COINDCX_FUTURES:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'COINDCX_FUTURES',
          productType: 'FUTURES',
          timeframe: '1D',
          openTimeMs: todayOpen - 86_400_000,
          open: 47_800,
          high: 48_900,
          low: 47_100,
          close: 47_300,
          volume: 90_000,
          buyVolume: 0,
          sellVolume: 0,
          tradeCount: 0,
          isComplete: true,
          source: 'coindcx_rest',
          updatedAtMs: Date.now(),
        },
        {
          instrumentId: 'COINDCX_FUTURES:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'COINDCX_FUTURES',
          productType: 'FUTURES',
          timeframe: '1D',
          openTimeMs: todayOpen,
          open: 47_306.6,
          high: 49_217.0,
          low: 46_815.1,
          close: 48_570.1,
          volume: 128_535.44,
          buyVolume: 0,
          sellVolume: 0,
          tradeCount: 0,
          isComplete: false,
          source: 'coindcx_rest',
          updatedAtMs: Date.now(),
        },
      ]);

      storage.ingestTimeSales([
        {
          tradeId: 'tail-1',
          instrumentId: 'COINDCX_FUTURES:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'COINDCX_FUTURES',
          timestampMs: todayOpen + 3_600_000,
          price: 48_900,
          qty: 162,
          quoteValue: 48_900 * 162,
          side: 'BUY',
        },
        {
          tradeId: 'tail-2',
          instrumentId: 'COINDCX_FUTURES:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'COINDCX_FUTURES',
          timestampMs: todayOpen + 3_600_500,
          price: 48_900,
          qty: 151,
          quoteValue: 48_900 * 151,
          side: 'SELL',
        },
      ]);
      await storage.flushWriteBuffer();

      const engine = new OrderflowEngine(storage);
      const fp = await engine.computeFootprint({
        instrumentId: 'COINDCX_FUTURES:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1D',
        limit: 10,
      });

      const bars = fp.candles as Array<{
        candleOpenMs: number;
        totalVolume: number;
        hasMissingData: boolean;
        levels: Array<{ priceLevel: number }>;
      }>;
      expect(bars).toHaveLength(2);
      const currentDayBar = bars[1];
      expect(currentDayBar.candleOpenMs).toBe(todayOpen);
      expect(currentDayBar.levels.length).toBeGreaterThanOrEqual(4);
      expect(currentDayBar.totalVolume).toBeGreaterThan(100_000);
      expect(currentDayBar.hasMissingData).toBe(false);
    } finally {
      await storage.stop();
    }
  });
});
