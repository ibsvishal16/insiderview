import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StorageEngine } from '../../electron/storage';
import {
  FyersRestAdapter,
  LiveEventBatcher,
  MarketFeedManager,
  resolveFyersTarget,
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
import { getExchangeSpecification } from '../services/trading/ExchangeSpecEngine';
import type { Instrument } from '../types/market';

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

function textResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/plain' },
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

describe('FYERS (NSE & BSE) Pure TypeScript HTTP REST Feed', () => {
  it('resolves canonical FYERS instrument IDs across Indices, Equities, Futures, and Options', () => {
    expect(resolveFyersTarget('FYERS:INDEX:NIFTY50')).toMatchObject({
      instrumentId: 'FYERS:INDEX:NIFTY50',
      symbol: 'NIFTY 50',
      productType: 'INDEX',
      fyersSymbol: 'NSE:NIFTY50-INDEX',
      yahooSymbol: '^NSEI',
    });
    expect(resolveFyersTarget('NSE:NIFTYBANK-INDEX')).toMatchObject({
      instrumentId: 'FYERS:INDEX:BANKNIFTY',
      symbol: 'BANKNIFTY',
      fyersSymbol: 'NSE:NIFTYBANK-INDEX',
      yahooSymbol: '^NSEBANK',
    });
    expect(resolveFyersTarget('FYERS:STOCK:RELIANCE')).toMatchObject({
      instrumentId: 'FYERS:STOCK:RELIANCE',
      symbol: 'RELIANCE',
      productType: 'STOCK',
      fyersSymbol: 'NSE:RELIANCE-EQ',
      yahooSymbol: 'RELIANCE.NS',
    });
    expect(resolveFyersTarget('FYERS:FUTURES:NIFTY26DECFUT')).toMatchObject({
      instrumentId: 'FYERS:FUTURES:NIFTY26DECFUT',
      symbol: 'NIFTY26DECFUT',
      productType: 'FUTURES',
      fyersSymbol: 'NSE:NIFTY26DECFUT',
      yahooSymbol: null,
    });
    expect(resolveFyersTarget('FYERS:OPTIONS:NIFTY26DEC25500CE')).toMatchObject({
      instrumentId: 'FYERS:OPTIONS:NIFTY26DEC25500CE',
      symbol: 'NIFTY26DEC25500CE',
      productType: 'OPTIONS',
      fyersSymbol: 'NSE:NIFTY26DEC25500CE',
      yahooSymbol: null,
    });
  });

  it('parses official FYERS NSE_CM, BSE_CM, and NSE_FO CSVs into SQLite while indexing Options on-demand', async () => {
    const dir = makeTempDir('iv-fyers-csv-');
    const storage = new StorageEngine({ baseDir: dir, flushIntervalMs: 50 });
    await storage.start();

    const mockFetch: FeedFetchFn = async (url) => {
      if (url.endsWith('/NSE_CM.csv')) {
        return textResponse(
          [
            '10100000002885,RELIANCE INDUSTRIES LTD,0,1,0.1,INE002A01018,0915-1530:,2026-12-01,,NSE:RELIANCE-EQ,10,10,2885,RELIANCE,2885,-1.0,XX',
            '10100000009999,ZOMATO LIMITED,0,1,0.05,INE758T01015,0915-1530:,2026-12-01,,NSE:ETERNAL-EQ,10,10,9999,ETERNAL,9999,-1.0,XX',
            '10100000000001,NIFTY50-INDEX,10,1,0.05,,0915-1530:,2026-12-01,,NSE:NIFTY50-INDEX,10,10,26000,NIFTY,26000,-1.0,XX',
            '10100000000002,BHARATBOND-APR30-INDEX,10,1,0.05,,0915-1530:,2026-12-01,,NSE:BHARATBOND-APR30-INDEX,10,10,26001,BHARATBOND-APR30,26001,-1.0,XX',
          ].join('\n'),
        );
      }
      if (url.endsWith('/BSE_CM.csv')) {
        return textResponse(
          '12100000000001,SENSEX-INDEX,10,1,0.01,,0915-1530:,2026-12-01,,BSE:SENSEX-INDEX,12,10,1,SENSEX,1,-1.0,XX',
        );
      }
      if (url.endsWith('/NSE_FO.csv')) {
        return textResponse(
          [
            '101126122958872,BANKNIFTY 29 Dec 26 FUT,11,30,0.2,,0915-1540:,2026-12-01,1798539000,NSE:BANKNIFTY26DECFUT,10,11,58872,BANKNIFTY,26009,-1.0,XX',
            '101126122959001,NIFTY 29 Dec 26 25500 CE,14,75,0.05,,0915-1540:,2026-12-01,1798539000,NSE:NIFTY26DEC25500CE,10,11,59001,NIFTY,26000,25500.0,CE',
            '101126122959002,NIFTY 29 Dec 26 25500 PE,14,75,0.05,,0915-1540:,2026-12-01,1798539000,NSE:NIFTY26DEC25500PE,10,11,59002,NIFTY,26000,25500.0,PE',
          ].join('\n'),
        );
      }
      return jsonResponse({ error: 'unexpected url' }, 404);
    };

    const adapter = new FyersRestAdapter({ fetchFn: mockFetch });
    const manager = new MarketFeedManager({
      storage,
      adapters: [adapter],
      enableAutoPoll: false,
    });
    manager.start();

    try {
      const refreshed = await manager.refreshInstruments();
      expect(refreshed.refreshed).toBe(true);

      const stocks = manager.listInstruments({ provider: 'FYERS', category: 'STOCK' });
      expect(stocks.instruments.some((i) => i.symbol === 'ETERNAL')).toBe(true);
      expect(stocks.instruments.some((i) => i.productType === 'FUTURES')).toBe(false);

      const futures = manager.listInstruments({ provider: 'FYERS', category: 'FUTURES' });
      expect(futures.instruments.some((i) => i.id === 'FYERS:FUTURES:BANKNIFTY26DECFUT')).toBe(true);

      const indices = manager.listInstruments({ provider: 'FYERS', category: 'INDEX' });
      expect(indices.instruments.some((i) => i.id === 'FYERS:INDEX:NIFTY50')).toBe(true);
      expect(indices.instruments.some((i) => i.id === 'FYERS:INDEX:SENSEX')).toBe(true);
      expect(indices.instruments.some((i) => i.symbol.includes('BHARATBOND'))).toBe(false);

      // Options are NOT dumped into SQLite main catalog, but searchable instantaneously via searchOptions
      const optionsInMain = manager.listInstruments({ provider: 'FYERS', category: 'OPTIONS' });
      expect(optionsInMain.count).toBe(0);

      const optSearch = await adapter.searchOptions({ underlying: 'NIFTY', search: '25500', limit: 20 });
      expect(optSearch.totalMatches).toBe(2);
      expect(optSearch.instruments.map((i) => i.symbol)).toEqual([
        'NIFTY26DEC25500CE',
        'NIFTY26DEC25500PE',
      ]);
    } finally {
      manager.stop();
      await storage.stop();
    }
  });

  it('uses official FYERS API v3 REST for candles, 5-level depth, and live profile verification when authenticated', async () => {
    const baseSec = Math.floor(Date.now() / 300_000) * 300;
    const mockFetch: FeedFetchFn = async (url, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      expect(headers.Authorization).toBe('MYAPP123-100:eyJtoken');

      if (url.includes('/api/v3/profile')) {
        return jsonResponse({
          s: 'ok',
          code: 200,
          data: { name: 'Aarav Trader', fy_id: 'FY12345' },
        });
      }
      if (url.includes('/data/history')) {
        expect(url).toContain(encodeURIComponent('NSE:RELIANCE-EQ'));
        return jsonResponse({
          s: 'ok',
          candles: [
            [baseSec - 300, 1345.0, 1350.0, 1344.2, 1348.5, 125000],
            [baseSec, 1348.5, 1352.4, 1347.9, 1351.2, 98400],
          ],
        });
      }
      if (url.includes('/data/depth')) {
        return jsonResponse({
          s: 'ok',
          d: {
            'NSE:RELIANCE-EQ': {
              ltp: 1351.2,
              ltt: baseSec,
              tick_Size: 0.05,
              totalbuyqty: 1200,
              totalsellqty: 900,
              bids: [
                { price: 1351.1, volume: 300, ord: 4 },
                { price: 1351.0, volume: 450, ord: 6 },
              ],
              ask: [
                { price: 1351.3, volume: 250, ord: 3 },
                { price: 1351.4, volume: 350, ord: 5 },
              ],
            },
          },
        });
      }
      return jsonResponse({ s: 'error', message: 'unexpected' }, 404);
    };

    const adapter = new FyersRestAdapter({
      fetchFn: mockFetch,
      getCredentials: () => ({ appId: 'MYAPP123-100', accessToken: 'eyJtoken' }),
    });

    const verified = await adapter.verifyCredentials({
      appId: 'MYAPP123-100',
      accessToken: 'eyJtoken',
    });
    expect(verified).toMatchObject({
      success: true,
      authenticated: true,
      profileName: 'Aarav Trader',
    });

    const candles = await adapter.fetchCandles({
      instrumentId: 'FYERS:STOCK:RELIANCE',
      symbol: 'RELIANCE',
      timeframe: '5m',
      limit: 50,
    });
    expect(candles).toHaveLength(2);
    expect(candles[1]).toMatchObject({
      instrumentId: 'FYERS:STOCK:RELIANCE',
      provider: 'FYERS',
      productType: 'STOCK',
      source: 'fyers_rest',
      close: 1351.2,
      volume: 98400,
    });

    const depth = await adapter.fetchOrderBook({
      instrumentId: 'FYERS:STOCK:RELIANCE',
      symbol: 'RELIANCE',
      depth: 5,
    });
    expect(depth.status).toBe('SYNCHRONIZED');
    expect(depth.bestBid).toBe(1351.1);
    expect(depth.bestAsk).toBe(1351.3);
    expect(depth.bids).toHaveLength(2);
    expect(depth.asks).toHaveLength(2);
  });

  it('serves zero-auth public NSE/BSE candles with live polling, Intrabar Footprint, and INR Paper Trading specs', async () => {
    const dir = makeTempDir('iv-fyers-public-');
    const storage = new StorageEngine({ baseDir: dir, flushIntervalMs: 50 });
    await storage.start();

    const nowSec = Math.floor(Date.now() / 60_000) * 60;
    const hourStartSec = Math.floor(nowSec / 3600) * 3600;

    const mockFetch: FeedFetchFn = async (url) => {
      if (url.includes('RELIANCE.NS') && url.includes('interval=1m')) {
        return jsonResponse({
          chart: {
            result: [
              {
                meta: { regularMarketPrice: 1349.1 },
                timestamp: [hourStartSec, hourStartSec + 60, hourStartSec + 120],
                indicators: {
                  quote: [
                    {
                      open: [1345.0, 1346.5, 1348.0],
                      high: [1347.0, 1348.5, 1349.8],
                      low: [1344.5, 1346.0, 1347.5],
                      close: [1346.5, 1348.0, 1349.1],
                      volume: [12000, 15000, 18500],
                    },
                  ],
                },
              },
            ],
            error: null,
          },
        });
      }
      if (url.includes('RELIANCE.NS')) {
        return jsonResponse({
          chart: {
            result: [
              {
                meta: { regularMarketPrice: 1349.1 },
                timestamp: [hourStartSec],
                indicators: {
                  quote: [
                    {
                      open: [1345.0],
                      high: [1349.8],
                      low: [1344.5],
                      close: [1349.1],
                      volume: [45500],
                    },
                  ],
                },
              },
            ],
            error: null,
          },
        });
      }
      return jsonResponse({ error: 'not found' }, 404);
    };

    const events: RendererStreamEvent[] = [];
    const batcher = new LiveEventBatcher({
      sink: (evt) => events.push(evt),
      flushIntervalMs: 10,
    });
    const adapter = new FyersRestAdapter({ fetchFn: mockFetch });
    const manager = new MarketFeedManager({
      storage,
      adapters: [adapter],
      liveBatcher: batcher,
      enableAutoPoll: false,
    });
    manager.start();

    try {
      const sub = manager.subscribe({
        instrumentId: 'FYERS:STOCK:RELIANCE',
        symbol: 'RELIANCE',
        timeframe: '1h',
      });
      expect(sub.streamState).toBe('CONNECTED');
      expect(sub.provider).toBe('FYERS');
      expect(sub.productType).toBe('STOCK');

      const candles = await manager.getCandles({
        instrumentId: 'FYERS:STOCK:RELIANCE',
        symbol: 'RELIANCE',
        timeframe: '1h',
        limit: 50,
      });
      expect(candles.count).toBe(1);
      expect(candles.source).toBe('fyers_public_rest');
      expect(candles.candles[0].close).toBe(1349.1);

      const polled = await manager.pollActiveSubscriptions();
      expect(polled).toBe(1);
      batcher.flushNow();
      expect(events.some((e) => e.type === 'live_candle_update')).toBe(true);
      expect(events.some((e) => e.type === 'live_quote_update')).toBe(true);

      // Futures require FYERS OAuth token — clear actionable error
      await expect(
        adapter.fetchCandles({
          instrumentId: 'FYERS:FUTURES:NIFTY26DECFUT',
          symbol: 'NIFTY26DECFUT',
          timeframe: '5m',
        }),
      ).rejects.toThrow(/FYERS Settings/i);

      // Orderflow 1m Intrabar Footprint works on NSE Stocks out of the box
      const ofEngine = new OrderflowEngine(storage, {
        fetchSubCandles: async (req) => {
          const res = await manager.getCandles({
            instrumentId: req.instrumentId,
            symbol: req.symbol,
            timeframe: req.timeframe,
            limit: req.limit,
            startTimeMs: req.startTimeMs,
            endTimeMs: req.endTimeMs,
            autoBackfill: true,
          });
          return res.candles;
        },
      });
      const innerFp = await ofEngine.computeInnerFootprint({
        instrumentId: 'FYERS:STOCK:RELIANCE',
        symbol: 'RELIANCE',
        timeframe: '1h',
        limit: 10,
      });
      const fpCandles = innerFp.candles as Array<{ levels: unknown[] }>;
      expect(fpCandles.length).toBeGreaterThanOrEqual(1);
      expect(fpCandles[0].levels.length).toBeGreaterThan(0);

      // UI Discovery & INR Paper Trading Specs
      expect(EXCHANGE_PILLS.some((p) => p.id === 'FYERS')).toBe(true);
      expect(getCategoryTabsForExchange('FYERS').map((t) => t.id)).toEqual([
        'ALL',
        'STOCK',
        'INDEX',
        'FUTURES',
        'OPTIONS',
      ]);

      const uiInstruments = adapter.getDefaultInstruments() as unknown as Instrument[];
      const discovery = filterDiscoveryInstruments(uiInstruments, {
        query: '',
        exchange: 'FYERS',
        category: 'ALL',
        limit: 50,
      });
      expect(discovery.items[0].symbol).toBe('NIFTY 50');
      expect(discovery.items[1].symbol).toBe('BANKNIFTY');

      const relInst = discovery.items.find((i) => i.symbol === 'RELIANCE');
      expect(formatInstrumentFeedMeta(relInst)).toMatchObject({
        provider: 'FYERS',
        product: 'Stock',
        isLiveSupported: true,
      });
      expect(getExchangeSpecification(relInst)).toMatchObject({
        exchangeType: 'INDIAN_MARKET',
        currency: 'INR',
        currencySymbol: '₹',
        unitLabel: 'Shares',
        contractMultiplier: 1,
      });
    } finally {
      batcher.stop();
      manager.stop();
      await storage.stop();
    }
  });
});
