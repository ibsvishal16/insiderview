import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StorageEngine } from '../../electron/storage';
import {
  BinanceRestAdapter,
  MarketFeedManager,
  resolveBinanceTarget,
  type FeedFetchFn,
} from '../../electron/feeds';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore transient Windows cleanup locks
    }
  }
});

describe('Step 1: TypeScript Market Data Ingestion, Backfill & Instrument Catalog (Zero-WebSocket HTTP REST)', () => {
  it('resolves Binance Spot/Futures canonical instrument IDs cleanly', () => {
    expect(resolveBinanceTarget('BTCUSDT')).toEqual({
      productType: 'SPOT',
      provider: 'BINANCE_SPOT',
      symbol: 'BTCUSDT',
      instrumentId: 'BINANCE_SPOT:BTCUSDT',
    });
    expect(resolveBinanceTarget('BINANCE_FUTURES:ethusdt')).toEqual({
      productType: 'FUTURES',
      provider: 'BINANCE_FUTURES',
      symbol: 'ETHUSDT',
      instrumentId: 'BINANCE_FUTURES:ETHUSDT',
    });
    expect(resolveBinanceTarget('BINANCE:SOLUSDT.P')).toEqual({
      productType: 'FUTURES',
      provider: 'BINANCE_FUTURES',
      symbol: 'SOLUSDT',
      instrumentId: 'BINANCE_FUTURES:SOLUSDT',
    });
  });

  it('seeds SQLite WAL instrument catalog offline, syncs live exchangeInfo, and supports filters', async () => {
    const dir = makeTempDir('iv-feed-catalog-');
    const storage = new StorageEngine({ baseDir: dir, flushIntervalMs: 50 });
    await storage.start();

    const mockFetch: FeedFetchFn = async (url) => {
      if (url.includes('/api/v3/exchangeInfo')) {
        return jsonResponse({
          symbols: [
            {
              symbol: 'BTCUSDT',
              status: 'TRADING',
              baseAsset: 'BTC',
              quoteAsset: 'USDT',
              filters: [
                { filterType: 'PRICE_FILTER', tickSize: '0.01000000' },
                { filterType: 'LOT_SIZE', stepSize: '0.00001000' },
              ],
            },
            {
              symbol: 'PEPEUSDT',
              status: 'TRADING',
              baseAsset: 'PEPE',
              quoteAsset: 'USDT',
              filters: [
                { filterType: 'PRICE_FILTER', tickSize: '0.00000001' },
                { filterType: 'LOT_SIZE', stepSize: '1.00000000' },
              ],
            },
          ],
        });
      }
      if (url.includes('/fapi/v1/exchangeInfo')) {
        return jsonResponse({
          symbols: [
            {
              symbol: 'BTCUSDT',
              status: 'TRADING',
              contractType: 'PERPETUAL',
              baseAsset: 'BTC',
              quoteAsset: 'USDT',
              marginAsset: 'USDT',
              filters: [
                { filterType: 'PRICE_FILTER', tickSize: '0.10' },
                { filterType: 'LOT_SIZE', stepSize: '0.001' },
              ],
            },
          ],
        });
      }
      return jsonResponse({ error: 'unexpected url' }, 404);
    };

    const adapter = new BinanceRestAdapter({ fetchFn: mockFetch });
    const manager = new MarketFeedManager({ storage, adapters: [adapter], enableAutoPoll: false });
    manager.start();

    try {
      // Immediate offline seed provides 20 core Spot + Futures symbols
      const initial = manager.listInstruments();
      expect(initial.count).toBe(20);
      expect(initial.instruments[0].symbol).toBe('BTCUSDT');

      // Remote exchangeInfo sync persists new symbols into SQLite WAL
      const refreshed = await manager.refreshInstruments();
      expect(refreshed.refreshed).toBe(true);
      expect(refreshed.count).toBeGreaterThanOrEqual(21);

      const pepe = manager.listInstruments({ search: 'PEPE' });
      expect(pepe.count).toBe(1);
      expect(pepe.instruments[0].id).toBe('BINANCE_SPOT:PEPEUSDT');
      expect(pepe.instruments[0].pricePrecision).toBe(8);

      const futuresOnly = manager.listInstruments({ productType: 'FUTURES', search: 'BTC' });
      expect(futuresOnly.count).toBe(1);
      expect(futuresOnly.instruments[0].dataProvider).toBe('BINANCE_FUTURES');

      const status = manager.getProvidersStatus();
      expect(status.mode).toBe('local_http_rest_3tier');
      expect(status.catalogSyncedFromRemote).toBe(true);
    } finally {
      manager.stop();
      await storage.stop();
    }
  });

  it('dedupes concurrent REST candle backfills, ingests Time & Sales with Whale detection, aggregates OrderBook, and polls active leases', async () => {
    const dir = makeTempDir('iv-feed-pipeline-');
    const storage = new StorageEngine({ baseDir: dir, flushIntervalMs: 50 });
    await storage.start();

    const nowMs = Date.now();
    // 5 bars ending on the current forming 1m bucket so cache freshness is deterministic at any second of the minute
    const baseMs = nowMs - (nowMs % 60_000) - 4 * 60_000;
    let klinesCalls = 0;
    let depthCalls = 0;
    let aggTradesCalls = 0;
    let pollRound = 0;

    const mockFetch: FeedFetchFn = async (url) => {
      if (url.includes('/api/v3/klines')) {
        klinesCalls += 1;
        // Slight delay to prove concurrent callers share a single-flight HTTP promise
        await new Promise((r) => setTimeout(r, 15));
        const rows = Array.from({ length: 5 }, (_, i) => {
          const openTs = baseMs + (i + pollRound) * 60_000;
          return [
            openTs,
            String(90_000 + i * 20),
            String(90_050 + i * 20),
            String(89_980 + i * 20),
            String(90_030 + i * 20 + pollRound * 5),
            String(12.5 + i),
            openTs + 59_999,
            '1125000',
            45,
          ];
        });
        return jsonResponse(rows);
      }

      if (url.includes('/api/v3/aggTrades')) {
        aggTradesCalls += 1;
        return jsonResponse([
          { a: 1001 + pollRound * 10, p: '90010.50', q: '0.10', T: nowMs - 2_000 + pollRound * 500, m: true },
          // Whale trade: 90,050 * 1.2 = $108,060 (>= $50,000 threshold)
          { a: 1002 + pollRound * 10, p: '90050.00', q: '1.20', T: nowMs - 1_000 + pollRound * 500, m: false },
        ]);
      }

      if (url.includes('/api/v3/depth')) {
        depthCalls += 1;
        return jsonResponse({
          lastUpdateId: 778899 + depthCalls,
          bids: [
            ['90000.50', '1.5'],
            ['90000.00', '2.0'],
            ['89999.00', '3.0'],
          ],
          asks: [
            ['90001.00', '1.0'],
            ['90001.50', '2.5'],
            ['90002.00', '4.0'],
          ],
        });
      }

      return jsonResponse({ error: 'not mocked' }, 404);
    };

    const adapter = new BinanceRestAdapter({ fetchFn: mockFetch });
    const manager = new MarketFeedManager({
      storage,
      adapters: [adapter],
      largeOrderThresholdUsd: 50_000,
      orderBookTtlMs: 5_000,
      enableAutoPoll: false,
    });
    manager.start();

    try {
      // 1. Concurrent getCandles triggers exactly 1 single-flight HTTP klines call
      const [c1, c2] = await Promise.all([
        manager.getCandles({ instrumentId: 'BINANCE_SPOT:BTCUSDT', symbol: 'BTCUSDT', timeframe: '1m', limit: 5 }),
        manager.getCandles({ instrumentId: 'BINANCE_SPOT:BTCUSDT', symbol: 'BTCUSDT', timeframe: '1m', limit: 5 }),
      ]);
      expect(klinesCalls).toBe(1);
      expect(c1.count).toBe(5);
      expect(c2.count).toBe(5);
      expect(c1.candles[0].open).toBe(90_000);

      // 2. Subsequent call hits hot Ring-Buffer with 0 extra HTTP requests
      const cHot = await manager.getCandles({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1m',
        limit: 5,
      });
      expect(klinesCalls).toBe(1);
      expect(cHot.source).toBe('ring_buffer');

      // 3. Time & Sales maps aggressorSide properly AND auto-detects Whale large order into StorageEngine
      const tsResp = await manager.getTimeSales({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        limit: 20,
      });
      expect(aggTradesCalls).toBe(1);
      expect(tsResp.available).toBe(true);
      const trades = tsResp.trades as Array<Record<string, unknown>>;
      expect(trades).toHaveLength(2);
      expect(trades[0].aggressorSide).toBe('BUY'); // newest trade (m: false)
      expect(trades[0].quantity).toBe(1.2);
      expect(trades[1].aggressorSide).toBe('SELL'); // older trade (m: true)

      const whales = await storage.getLargeOrders({ instrumentId: 'BINANCE_SPOT:BTCUSDT', limit: 10 });
      expect(whales.events).toHaveLength(1);
      expect(whales.events[0].eventType).toBe('WHALE_TRADE');
      expect(whales.events[0].notionalValue).toBeCloseTo(108_060);

      // 4. OrderBook computes spread/midpoint, supports aggregationStep, and caches within TTL
      const ob1 = await manager.getOrderBook({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        depth: 10,
      });
      expect(depthCalls).toBe(1);
      expect(ob1.status).toBe('SYNCHRONIZED');
      expect(ob1.bestBid).toBe(90_000.5);
      expect(ob1.bestAsk).toBe(90_001);
      expect(ob1.spread).toBeCloseTo(0.5);
      expect(ob1.totalBidQty).toBeCloseTo(6.5);

      // Cached hit within TTL
      await manager.getOrderBook({ instrumentId: 'BINANCE_SPOT:BTCUSDT', symbol: 'BTCUSDT', depth: 10 });
      expect(depthCalls).toBe(1);

      // Aggregation step bucketing + force refresh
      const obAgg = await manager.getOrderBook({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        depth: 10,
        aggregationStep: 1,
        forceRefresh: true,
      });
      expect(depthCalls).toBe(2);
      expect(obAgg.bids[0].price).toBe(90_000);
      expect(obAgg.bids[0].quantity).toBeCloseTo(3.5); // 1.5 + 2.0 merged into 90000 bucket

      // 5. Lease-based active HTTP polling ingests new candles & ticks, then cleans up on release
      const subRes = manager.subscribe({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1m',
        ownerId: 'chart-slot-1',
      });
      expect(subRes.activeLeases).toBe(1);

      pollRound = 1;
      const polled = await manager.pollActiveSubscriptions();
      expect(polled).toBe(1);
      await storage.flushWriteBuffer();

      const afterPoll = await storage.getCandles({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        timeframe: '1m',
        limit: 10,
      });
      expect(afterPoll.candles.length).toBeGreaterThanOrEqual(6);

      manager.releaseOwnerLeases({ ownerId: 'chart-slot-1' });
      expect((manager.getStreamLeases().count as number)).toBe(0);
    } finally {
      manager.stop();
      await storage.stop();
    }
  });
});
