import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StorageEngine } from '../../electron/storage';
import {
  CoinDcxRestAdapter,
  LiveEventBatcher,
  MarketFeedManager,
  resolveCoinDcxTarget,
  type FeedFetchFn,
  type RendererStreamEvent,
} from '../../electron/feeds';
import { OrderflowEngine } from '../../electron/orderflow';
import {
  EXCHANGE_PILLS,
  filterDiscoveryInstruments,
  formatInstrumentFeedMeta,
  getCategoryTabsForExchange,
} from '../utils/instrument-discovery';
import { deriveExchangeFromInstrumentId, sanitizeUserWorkspacePreferences } from '../store/useAppStore';
import { getExchangeSpecification } from '../services/trading/ExchangeSpecEngine';
import type { Instrument } from '../types/market';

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

describe('CoinDCX Pure TypeScript HTTP REST Feed & UI Integration', () => {
  it('resolves CoinDCX Spot & Futures identifiers and pairs accurately', () => {
    expect(resolveCoinDcxTarget('COINDCX:SPOT:BTCUSDT')).toEqual({
      productType: 'SPOT',
      provider: 'COINDCX_SPOT',
      symbol: 'BTCUSDT',
      pair: 'B-BTC_USDT',
      instrumentId: 'COINDCX_SPOT:BTCUSDT',
    });
    expect(resolveCoinDcxTarget('COINDCX_SPOT:BTCINR')).toEqual({
      productType: 'SPOT',
      provider: 'COINDCX_SPOT',
      symbol: 'BTCINR',
      pair: 'I-BTC_INR',
      instrumentId: 'COINDCX_SPOT:BTCINR',
    });
    expect(resolveCoinDcxTarget('COINDCX:FUTURES:B-ETH_USDT')).toEqual({
      productType: 'FUTURES',
      provider: 'COINDCX_FUTURES',
      symbol: 'ETHUSDT',
      pair: 'B-ETH_USDT',
      instrumentId: 'COINDCX_FUTURES:ETHUSDT',
    });
  });

  it('fetches Spot & Futures catalog, candles, trades, orderbook, and streams live updates into 3-tier storage + OrderflowEngine', async () => {
    const dir = makeTempDir('iv-coindcx-');
    const storage = new StorageEngine({ baseDir: dir, flushIntervalMs: 50 });
    await storage.start();

    const pushed: RendererStreamEvent[] = [];
    const batcher = new LiveEventBatcher({
      sink: (e) => pushed.push(e),
      flushIntervalMs: 50,
    });

    const nowMs = Date.now();
    const baseMinMs = nowMs - (nowMs % 60_000);
    const mockFetch: FeedFetchFn = async (url) => {
      if (url.includes('/exchange/v1/markets_details')) {
        return new Response(
          JSON.stringify([
            {
              coindcx_name: 'BTCUSDT',
              target_currency_short_name: 'BTC',
              base_currency_short_name: 'USDT',
              pair: 'B-BTC_USDT',
              status: 'active',
              base_currency_precision: 2,
              target_currency_precision: 5,
            },
            {
              coindcx_name: 'BTCINR',
              target_currency_short_name: 'BTC',
              base_currency_short_name: 'INR',
              pair: 'I-BTC_INR',
              status: 'active',
              base_currency_precision: 0,
              target_currency_precision: 5,
            },
            {
              coindcx_name: 'DEADUSDT',
              target_currency_short_name: 'DEAD',
              base_currency_short_name: 'USDT',
              pair: 'B-DEAD_USDT',
              status: 'inactive',
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/derivatives/futures/data/active_instruments')) {
        return new Response(JSON.stringify(['B-BTC_USDT', 'B-SOL_USDT']), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/market_data/candlesticks')) {
        return new Response(
          JSON.stringify({
            data: [
              { time: baseMinMs - 60_000, open: 90000, high: 90120, low: 89950, close: 90100, volume: 12.5 },
              { time: baseMinMs, open: 90100, high: 90250, low: 90050, close: 90220, volume: 8.4 },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/market_data/candles')) {
        return new Response(
          JSON.stringify([
            { time: baseMinMs, open: 90050, high: 90180, low: 90010, close: 90150, volume: 6.2 },
            { time: baseMinMs - 60_000, open: 89980, high: 90090, low: 89940, close: 90050, volume: 9.1 },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/derivatives/futures/data/trades') || url.includes('/market_data/trade_history')) {
        return new Response(
          JSON.stringify([
            { p: 90150, q: 1.2, T: baseMinMs + 2_000, m: false }, // Whale BUY ($108k)
            { p: 90140, q: 0.4, T: baseMinMs + 5_000, m: true }, // SELL
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/market_data/v3/orderbook/') || url.includes('/market_data/orderbook')) {
        return new Response(
          JSON.stringify({
            ts: nowMs,
            vs: 42,
            bids: { '90140.00': '2.5', '90130.00': '4.0' },
            asks: { '90150.00': '1.8', '90160.00': '3.2' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    };

    const adapter = new CoinDcxRestAdapter({ fetchFn: mockFetch });
    const manager = new MarketFeedManager({
      storage,
      adapters: [adapter],
      liveBatcher: batcher,
      largeOrderThresholdUsd: 50_000,
      enableAutoPoll: false,
    });
    const orderflow = new OrderflowEngine(storage);
    manager.start();

    try {
      // 1. Seeded + Remote catalog refresh
      const refreshRes = await manager.refreshInstruments();
      expect(refreshRes.count).toBeGreaterThanOrEqual(4);
      const coindcxList = manager.listInstruments({ provider: 'COINDCX' });
      expect(coindcxList.instruments.some((i) => i.id === 'COINDCX_SPOT:BTCINR')).toBe(true);
      expect(coindcxList.instruments.some((i) => i.id === 'COINDCX_FUTURES:SOLUSDT')).toBe(true);
      expect(coindcxList.instruments.some((i) => i.symbol === 'DEADUSDT')).toBe(false);

      // 2. Historical candles for both Spot & Futures (sorted ascending)
      const spotCandles = await manager.getCandles({
        instrumentId: 'COINDCX_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1m',
        limit: 10,
      });
      expect(spotCandles.candles).toHaveLength(2);
      expect(spotCandles.candles[0].openTimeMs).toBeLessThan(spotCandles.candles[1].openTimeMs);
      expect(spotCandles.candles[1].close).toBe(90150);

      const futCandles = await manager.getCandles({
        instrumentId: 'COINDCX_FUTURES:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1m',
        limit: 10,
      });
      expect(futCandles.candles).toHaveLength(2);
      expect(futCandles.candles[1].close).toBe(90220);

      // 3. L2 Order Book
      const book = await manager.getOrderBook({
        instrumentId: 'COINDCX_FUTURES:BTCUSDT',
        symbol: 'BTCUSDT',
        depth: 10,
      });
      expect(book.status).toBe('SYNCHRONIZED');
      expect(book.bestBid).toBe(90140);
      expect(book.bestAsk).toBe(90150);
      expect(book.spread).toBeCloseTo(10);

      // 4. Live REST Subscribe + Poll + Whale alert + Orderflow Footprint
      const sub = manager.subscribe({
        instrumentId: 'COINDCX_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1m',
        ownerId: 'pane-coindcx',
      });
      expect(sub.streamState).toBe('CONNECTED');
      await manager.pollActiveSubscriptions();
      await storage.flushWriteBuffer();
      batcher.flushNow();

      expect(pushed.some((e) => e.type === 'live_candle_update')).toBe(true);
      expect(pushed.some((e) => e.type === 'live_trade_update')).toBe(true);
      expect(pushed.some((e) => e.type === 'live_large_order_alert')).toBe(true);

      const fp = await orderflow.computeFootprint({
        instrumentId: 'COINDCX_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1m',
        limit: 5,
      });
      expect(fp.hasData).toBe(true);
    } finally {
      manager.stop();
      batcher.stop();
      await storage.stop();
    }
  });

  it('enables CoinDCX across EXCHANGE_PILLS, discovery filtering, metadata badges, and workspace sanitization', () => {
    expect(EXCHANGE_PILLS.map((p) => p.id)).toContain('COINDCX');
    expect(getCategoryTabsForExchange('COINDCX').map((t) => t.id)).toEqual(['ALL', 'SPOT', 'FUTURES']);
    expect(deriveExchangeFromInstrumentId('COINDCX_SPOT:BTCUSDT', 'BTCUSDT')).toBe('COINDCX');
    expect(deriveExchangeFromInstrumentId('COINDCX_FUTURES:ETHUSDT', 'ETHUSDT')).toBe('COINDCX');

    const sampleInsts: Instrument[] = [
      {
        id: 'COINDCX_SPOT:BTCINR',
        symbol: 'BTCINR',
        displayName: 'BTC/INR Spot (CoinDCX)',
        assetCategory: 'CRYPTO',
        baseCurrency: 'BTC',
        quoteCurrency: 'INR',
        dataProvider: 'COINDCX_SPOT',
        productType: 'SPOT',
        pipSize: 1,
        pricePrecision: 0,
        isActive: true,
        feedStatus: 'LIVE',
      },
      {
        id: 'COINDCX_FUTURES:BTCUSDT',
        symbol: 'BTCUSDT',
        displayName: 'BTC/USDT Perp (CoinDCX)',
        assetCategory: 'CRYPTO',
        baseCurrency: 'BTC',
        quoteCurrency: 'USDT',
        dataProvider: 'COINDCX_FUTURES',
        productType: 'FUTURES',
        pipSize: 0.01,
        pricePrecision: 2,
        isActive: true,
        feedStatus: 'LIVE',
      },
    ];

    expect(formatInstrumentFeedMeta(sampleInsts[0]).badgeText).toBe('CoinDCX Spot');
    expect(formatInstrumentFeedMeta(sampleInsts[1]).badgeText).toBe('CoinDCX Futures');

    const futOnly = filterDiscoveryInstruments(sampleInsts, {
      query: 'btc',
      exchange: 'COINDCX',
      category: 'FUTURES',
    });
    expect(futOnly.items).toHaveLength(1);
    expect(futOnly.items[0].id).toBe('COINDCX_FUTURES:BTCUSDT');

    const sanitized = sanitizeUserWorkspacePreferences({
      selectedExchange: 'COINDCX',
      selectedInstrumentId: 'COINDCX_SPOT:BTCINR',
      watchlists: [
        {
          id: 'wl-1',
          name: 'Crypto',
          symbols: ['COINDCX_SPOT:BTCINR', 'DELTA:BTCUSD'],
        },
      ],
    });
    expect(sanitized.selectedExchange).toBe('COINDCX');
    expect(sanitized.selectedInstrumentId).toBe('COINDCX_SPOT:BTCINR');
    expect(sanitized.watchlists[0].symbols).toEqual(['COINDCX_SPOT:BTCINR']);
  });

  it('verifies audit fixes: clean futures URL (no 403 WAF params), spot book timestamp, cold-start pair hydration, 3m resampling, and INR paper-trading spec', async () => {
    const requestedUrls: string[] = [];
    const base3m = Math.floor(Date.now() / 180_000) * 180_000 - 180_000;
    const spotBookTs = 1796215182014;

    const mockFetch: FeedFetchFn = async (url) => {
      requestedUrls.push(url);
      if (url.includes('/derivatives/futures/data/active_instruments')) {
        // Must NOT send margin_currency_short_name[] query params that trigger Cloudflare HTTP 403
        expect(url.includes('margin_currency_short_name')).toBe(false);
        return new Response(JSON.stringify(['B-BTC_USDT']), { status: 200 });
      }
      if (url.includes('/exchange/v1/markets_details')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes('/market_data/candles')) {
        // Verify hydrated KC-PEPE_USDT pair and 1m source interval for 3m resampling
        expect(url).toContain('pair=KC-PEPE_USDT');
        expect(url).toContain('interval=1m');
        return new Response(
          JSON.stringify([
            { time: base3m, open: 10, high: 12, low: 9, close: 11, volume: 100 },
            { time: base3m + 60_000, open: 11, high: 15, low: 10.5, close: 14, volume: 200 },
            { time: base3m + 120_000, open: 14, high: 14.5, low: 8.5, close: 13, volume: 150 },
          ]),
          { status: 200 },
        );
      }
      if (url.includes('/market_data/orderbook')) {
        return new Response(
          JSON.stringify({
            timestamp: spotBookTs,
            bids: { '13.0': '50' },
            asks: { '13.1': '40' },
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    };

    const adapter = new CoinDcxRestAdapter({ fetchFn: mockFetch });
    await adapter.fetchInstruments();

    // Hydrate non-B- prefix pair as done on cold start from SQLite
    adapter.hydratePairs([{ id: 'COINDCX_SPOT:PEPEUSDT', providerPair: 'KC-PEPE_USDT' }]);

    const resampled3m = await adapter.fetchCandles({
      instrumentId: 'COINDCX_SPOT:PEPEUSDT',
      symbol: 'PEPEUSDT',
      timeframe: '3m',
      limit: 5,
    });
    expect(resampled3m).toHaveLength(1);
    expect(resampled3m[0].openTimeMs).toBe(base3m);
    expect(resampled3m[0].open).toBe(10);
    expect(resampled3m[0].high).toBe(15);
    expect(resampled3m[0].low).toBe(8.5);
    expect(resampled3m[0].close).toBe(13);
    expect(resampled3m[0].volume).toBeCloseTo(450);

    // Spot orderbook reads `timestamp` field accurately
    const spotBook = await adapter.fetchOrderBook({
      instrumentId: 'COINDCX_SPOT:PEPEUSDT',
      symbol: 'PEPEUSDT',
      depth: 10,
    });
    expect(spotBook.exchangeTimestampMs).toBe(spotBookTs);

    // INR-quoted CoinDCX pair gets ₹ currency and clean BTC base unit in Paper Trading
    const inrSpec = getExchangeSpecification({
      id: 'COINDCX_SPOT:BTCINR',
      symbol: 'BTCINR',
      displayName: 'BTC/INR Spot (CoinDCX)',
      assetCategory: 'CRYPTO',
      baseCurrency: 'BTC',
      quoteCurrency: 'INR',
      dataProvider: 'COINDCX_SPOT',
      productType: 'SPOT',
      pipSize: 1,
      pricePrecision: 0,
      isActive: true,
      feedStatus: 'LIVE',
    });
    expect(inrSpec.currency).toBe('INR');
    expect(inrSpec.currencySymbol).toBe('₹');
    expect(inrSpec.unitLabel).toBe('BTC');
  });
});
