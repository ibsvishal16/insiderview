import { afterEach, describe, expect, it, vi } from 'vitest';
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
      if (url.includes('/data/history') && url.includes('RELIANCE')) {
        return jsonResponse({
          s: 'ok',
          candles: [[hourStartSec, 1345.0, 1349.8, 1344.5, 1349.1, 45500]],
        });
      }
      return jsonResponse({ error: 'not found' }, 404);
    };

    const events: RendererStreamEvent[] = [];
    const batcher = new LiveEventBatcher({
      sink: (evt) => events.push(evt),
      flushIntervalMs: 10,
    });
    const adapter = new FyersRestAdapter({
      fetchFn: mockFetch,
      getCredentials: () => ({ appId: 'TESTAPP-100', accessToken: 'TEST_TOKEN' }),
    });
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
      expect(candles.source).toBe('fyers_rest');
      expect(candles.candles[0].close).toBe(1349.1);

      const polled = await manager.pollActiveSubscriptions();
      expect(polled).toBe(1);
      batcher.flushNow();
      expect(events.some((e) => e.type === 'live_candle_update')).toBe(true);
      expect(events.some((e) => e.type === 'live_quote_update')).toBe(true);

      // Unauthenticated FYERS adapter fails cleanly with actionable error (zero Yahoo fallback)
      const unauthAdapter = new FyersRestAdapter({ fetchFn: mockFetch });
      await expect(
        unauthAdapter.fetchCandles({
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

  it('deduplicates concurrent poller/chart requests, falls back 4h to 60m resampling, and aligns IST 1W/1M buckets', async () => {
    let historyCalls = 0;
    const nowSec = Math.floor(Date.now() / 3_600_000) * 3600;
    const sixtyMinCandles = Array.from({ length: 48 }, (_, idx) => {
      const ts = nowSec - (47 - idx) * 3600;
      const base = 25700 + idx * 4;
      return [ts, base, base + 12, base - 8, base + 5, 10_000 + idx] as [
        number,
        number,
        number,
        number,
        number,
        number,
      ];
    });

    const dec1IstUtcSec = Math.floor(Date.UTC(2026, 10, 30, 18, 30, 0) / 1000); // 2026-12-01 00:00 IST
    const dec7IstUtcSec = Math.floor(Date.UTC(2026, 11, 6, 18, 30, 0) / 1000); // 2026-12-07 00:00 IST (Monday)

    const mockFetch: FeedFetchFn = async (url) => {
      historyCalls += 1;
      const parsedUrl = new URL(url);
      const resolution = parsedUrl.searchParams.get('resolution');
      const contFlag = parsedUrl.searchParams.get('cont_flag');
      // Indices must send cont_flag=0 (only futures use continuous cont_flag=1)
      expect(contFlag).toBe('0');

      if (resolution === '240') {
        // Simulate FYERS returning sparse 2 bars on native 240m -> triggers 60m fallback
        return jsonResponse({
          s: 'ok',
          candles: sixtyMinCandles.slice(-2),
        });
      }
      if (resolution === '60') {
        return jsonResponse({
          s: 'ok',
          candles: sixtyMinCandles,
        });
      }
      if (resolution === 'D') {
        return jsonResponse({
          s: 'ok',
          candles: [
            [dec1IstUtcSec, 25500, 25650, 25480, 25600, 50000],
            [dec7IstUtcSec, 25600, 25921, 25590, 25921, 70000],
          ],
        });
      }
      return jsonResponse({ s: 'no_data', candles: [] });
    };

    const adapter = new FyersRestAdapter({
      fetchFn: mockFetch,
      getCredentials: () => ({ appId: 'TESTAPP-100', accessToken: 'TEST_TOKEN' }),
    });

    // Fire concurrent limit=3 (live poller) and limit=350 (initial chart load) on 4h
    const [pollerSlice, chartFull] = await Promise.all([
      adapter.fetchCandles({
        instrumentId: 'FYERS:INDEX:NIFTY50',
        symbol: 'NIFTY 50',
        timeframe: '4h',
        limit: 3,
      }),
      adapter.fetchCandles({
        instrumentId: 'FYERS:INDEX:NIFTY50',
        symbol: 'NIFTY 50',
        timeframe: '4h',
        limit: 350,
      }),
    ]);

    // Shared by both concurrent callers (deduplicated into one multi-window flight, stops once no older bars exist)
    expect(historyCalls).toBeLessThanOrEqual(4);
    expect(pollerSlice).toHaveLength(3);
    expect(chartFull.length).toBeGreaterThan(5);

    // 1M & 1W align IST midnight (18:30 UTC prior day) to exact IST month & Monday start
    const monthly = await adapter.fetchCandles({
      instrumentId: 'FYERS:INDEX:NIFTY50',
      symbol: 'NIFTY 50',
      timeframe: '1M',
      limit: 50,
    });
    expect(monthly).toHaveLength(1);
    expect(monthly[0].openTimeMs).toBe(Date.UTC(2026, 11, 1, 0, 0, 0));

    const weekly = await adapter.fetchCandles({
      instrumentId: 'FYERS:INDEX:NIFTY50',
      symbol: 'NIFTY 50',
      timeframe: '1W',
      limit: 50,
    });
    expect(weekly).toHaveLength(2);
    expect(weekly[0].openTimeMs).toBe(Date.UTC(2026, 10, 30, 0, 0, 0)); // Mon Nov 30
    expect(weekly[1].openTimeMs).toBe(Date.UTC(2026, 11, 7, 0, 0, 0));  // Mon Dec 7
  });

  it('loads deep multi-window history across 4h, 1D, 1W, 1M and supports scroll-left pagination without splitting boundary bars', async () => {
    const nowSec = Math.floor(Date.now() / 86_400_000) * 86_400;
    // Synthesize 4 years of daily IST-midnight bars (250/yr ~ 1000 bars) and 1.2 years of 4h bars (2/trading day)
    const dailyDataset: Array<[number, number, number, number, number, number]> = [];
    for (let d = 1460; d >= 0; d -= 1) {
      const tsSec = nowSec - d * 86_400 - 19_800; // 00:00 IST
      const dt = new Date((tsSec + 19_800) * 1000);
      if (dt.getUTCDay() === 0 || dt.getUTCDay() === 6) continue;
      const px = 20000 + (1460 - d) * 4;
      dailyDataset.push([tsSec, px, px + 80, px - 60, px + 30, 100_000]);
    }

    const fourHourDataset: Array<[number, number, number, number, number, number]> = [];
    for (let d = 450; d >= 0; d -= 1) {
      const dayBase = nowSec - d * 86_400;
      const dt = new Date(dayBase * 1000);
      if (dt.getUTCDay() === 0 || dt.getUTCDay() === 6) continue;
      const px = 24000 + (450 - d) * 4;
      fourHourDataset.push([dayBase + 3 * 3600 + 45 * 60, px, px + 50, px - 30, px + 20, 50_000]);
      fourHourDataset.push([dayBase + 7 * 3600 + 45 * 60, px + 20, px + 70, px, px + 40, 60_000]);
    }

    const mockFetch: FeedFetchFn = async (url) => {
      const u = new URL(url);
      const res = u.searchParams.get('resolution');
      const fromSec = Number(u.searchParams.get('range_from') ?? '0');
      const toSec = Number(u.searchParams.get('range_to') ?? '0');
      // Verify every single request stays strictly inside FYERS API limits (<= 100d intraday, <= 366d daily)
      const spanDays = (toSec - fromSec) / 86_400;
      if (res === 'D') {
        expect(spanDays).toBeLessThanOrEqual(360);
        const rows = dailyDataset.filter((r) => r[0] >= fromSec && r[0] <= toSec);
        return jsonResponse(rows.length > 0 ? { s: 'ok', candles: rows } : { s: 'no_data', candles: [] });
      }
      if (res === '240') {
        expect(spanDays).toBeLessThanOrEqual(95);
        const rows = fourHourDataset.filter((r) => r[0] >= fromSec && r[0] <= toSec);
        return jsonResponse(rows.length > 0 ? { s: 'ok', candles: rows } : { s: 'no_data', candles: [] });
      }
      return jsonResponse({ s: 'no_data', candles: [] });
    };

    const adapter = new FyersRestAdapter({
      fetchFn: mockFetch,
      getCredentials: () => ({ appId: 'TESTAPP-100', accessToken: 'TEST_TOKEN' }),
    });

    // 1. 4h initial load fetches multiple 90d windows to satisfy 350 bars (> 300 bars, not truncated at 130)
    const bars4h = await adapter.fetchCandles({
      instrumentId: 'FYERS:INDEX:NIFTY50',
      symbol: 'NIFTY 50',
      timeframe: '4h',
      limit: 350,
    });
    expect(bars4h.length).toBeGreaterThanOrEqual(350);

    // 2. Scroll-left on 4h fetches older bars strictly before oldest loaded bar
    const oldest4hMs = bars4h[0].openTimeMs;
    const older4h = await adapter.fetchCandles({
      instrumentId: 'FYERS:INDEX:NIFTY50',
      symbol: 'NIFTY 50',
      timeframe: '4h',
      limit: 350,
      endTimeMs: oldest4hMs - 1,
    });
    expect(older4h.length).toBeGreaterThan(50);
    expect(older4h[older4h.length - 1].openTimeMs).toBeLessThan(oldest4hMs);

    // 3. 1D initial load fetches multi-year daily history (> 900 trading days)
    const bars1D = await adapter.fetchCandles({
      instrumentId: 'FYERS:INDEX:NIFTY50',
      symbol: 'NIFTY 50',
      timeframe: '1D',
      limit: 1100,
    });
    expect(bars1D.length).toBeGreaterThan(900);

    // 4. 1M fetches multi-year monthly bars (~48 months) with full merged monthly volume (no split boundary months)
    const bars1M = await adapter.fetchCandles({
      instrumentId: 'FYERS:INDEX:NIFTY50',
      symbol: 'NIFTY 50',
      timeframe: '1M',
      limit: 96,
    });
    expect(bars1M.length).toBeGreaterThanOrEqual(45);
    // Every full interior month should have ~20-23 trading days of volume (>= 1,800,000), never split in half
    const interiorMonths = bars1M.slice(1, -1);
    expect(interiorMonths.every((m) => m.volume >= 1_800_000)).toBe(true);
  });

  it('guards lightweight 1M polls against overwriting completed history, chooses exact divisor base for 7m, and rejects 15s/100T cleanly', async () => {
    const requestedResolutions: string[] = [];
    const now = new Date();
    const nowIst = new Date(now.getTime() + 19_800_000);
    const curYr = nowIst.getUTCFullYear();
    const curMo = nowIst.getUTCMonth();
    const prevMonthDaySec = Math.floor(Date.UTC(curYr, curMo, 0, 0, 0, 0) / 1000) - 19_800; // last day of previous month 00:00 IST
    const curMonthDaySec = Math.floor(Date.UTC(curYr, curMo, 1, 0, 0, 0) / 1000) - 19_800; // 1st of current month 00:00 IST

    const mockFetch: FeedFetchFn = async (url) => {
      const u = new URL(url);
      const res = u.searchParams.get('resolution') || '';
      requestedResolutions.push(res);
      if (res === 'D') {
        return jsonResponse({
          s: 'ok',
          candles: [
            [prevMonthDaySec, 24000, 24100, 23900, 24050, 50_000],
            [curMonthDaySec, 24050, 24250, 24000, 24200, 75_000],
          ],
        });
      }
      if (res === '1') {
        const baseSec = Math.floor(Date.now() / 60_000) * 60;
        const rows = Array.from({ length: 21 }, (_, idx) => [
          baseSec - (20 - idx) * 60,
          25000 + idx,
          25005 + idx,
          24995 + idx,
          25002 + idx,
          1000,
        ]);
        return jsonResponse({ s: 'ok', candles: rows });
      }
      return jsonResponse({ s: 'no_data', candles: [] });
    };

    const adapter = new FyersRestAdapter({
      fetchFn: mockFetch,
      getCredentials: () => ({ appId: 'TESTAPP-100', accessToken: 'TEST_TOKEN' }),
    });

    // 1. Warm history cache first, then advance past 1.5s poll TTL so lightweight live poll runs
    const nowSpy = vi.spyOn(Date, 'now');
    const t0 = now.getTime();
    nowSpy.mockReturnValue(t0);
    try {
      const initial1M = await adapter.fetchCandles({
        instrumentId: 'FYERS:INDEX:NIFTY50',
        symbol: 'NIFTY 50',
        timeframe: '1M',
        limit: 50,
      });
      expect(initial1M).toHaveLength(2);

      // Advance 5 seconds so historyCacheKey is warm (>1.5s old) -> triggers useLightweightPoll
      nowSpy.mockReturnValue(t0 + 5_000);
      const live1mPoll = await adapter.fetchCandles({
        instrumentId: 'FYERS:INDEX:NIFTY50',
        symbol: 'NIFTY 50',
        timeframe: '1M',
        limit: 3,
      });
      // Lightweight live poll on 1M must ONLY return the forming current month (never the partial prior-month day)
      expect(live1mPoll).toHaveLength(1);
      expect(live1mPoll[0].openTimeMs).toBe(Date.UTC(curYr, curMo, 1, 0, 0, 0));
    } finally {
      nowSpy.mockRestore();
    }

    // 2. 7m custom timeframe must pick base resolution '1' (not '5')
    const bars7m = await adapter.fetchCandles({
      instrumentId: 'FYERS:INDEX:NIFTY50',
      symbol: 'NIFTY 50',
      timeframe: '7m',
      limit: 20,
    });
    expect(requestedResolutions).toContain('1');
    expect(requestedResolutions).not.toContain('5');
    expect(bars7m.length).toBeGreaterThanOrEqual(2);

    // 3. Seconds & Tick timeframes must be rejected cleanly with zero upstream API calls
    const beforeCalls = requestedResolutions.length;
    const bars15s = await adapter.fetchCandles({
      instrumentId: 'FYERS:INDEX:NIFTY50',
      symbol: 'NIFTY 50',
      timeframe: '15s',
      limit: 20,
    });
    const bars100T = await adapter.fetchCandles({
      instrumentId: 'FYERS:INDEX:NIFTY50',
      symbol: 'NIFTY 50',
      timeframe: '100T',
      limit: 20,
    });
    expect(bars15s).toEqual([]);
    expect(bars100T).toEqual([]);
    expect(requestedResolutions.length).toBe(beforeCalls);
  });

  it('deduplicates concurrent TOTP logins and enforces persistent 20-minute cooldown on Too many requests (429)', async () => {
    let step1Calls = 0;
    let lastUserAgent = '';
    let persistedCooldownUntilMs = 0;

    const mockFetch: FeedFetchFn = async (url, init) => {
      if (url.includes('send_login_otp_v2')) {
        step1Calls += 1;
        const headers = (init?.headers ?? {}) as Record<string, string>;
        lastUserAgent = headers['User-Agent'] || '';
        await new Promise((r) => setTimeout(r, 25));
        return jsonResponse(
          { s: 'error', code: -429, message: 'Too many requests. Please try again later.' },
          429,
        );
      }
      return jsonResponse({ s: 'error', message: 'unexpected' }, 404);
    };

    const totpCreds = {
      appId: 'TESTAPP-100',
      secretKey: 'TESTSECRET',
      fyersId: 'AB12345',
      pin: '1234',
      totpKey: 'JBSWY3DPEHPK3PXP',
    };

    const adapter = new FyersRestAdapter({
      fetchFn: mockFetch,
      getCredentials: () => totpCreds,
      getTotpCooldownUntilMs: () => persistedCooldownUntilMs,
      onTotpRateLimit: (untilMs) => {
        persistedCooldownUntilMs = untilMs;
      },
    });

    // 1. Concurrent startup + chart + Save TOTP requests must deduplicate to ONE network call
    const [r1, r2, r3] = await Promise.all([
      adapter.generateAccessTokenWithTotp({ ...totpCreds, source: 'auto' }),
      adapter.generateAccessTokenWithTotp({ ...totpCreds, source: 'auto' }),
      adapter.generateAccessTokenWithTotp({ ...totpCreds, source: 'manual' }),
    ]);

    expect(step1Calls).toBe(1);
    expect(lastUserAgent).toMatch(/Mozilla\/5\.0/i);
    expect(r1.success).toBe(false);
    expect(r1.error).toBe('TOTP_RATE_LIMITED');
    expect(r2.error).toBe('TOTP_RATE_LIMITED');
    expect(r3.error).toBe('TOTP_RATE_LIMITED');
    expect(persistedCooldownUntilMs).toBeGreaterThan(Date.now() + 15 * 60_000);

    // 2. resetCircuitBreakers & clearRuntimeCaches MUST NOT wipe active TOTP 429 cooldown
    adapter.resetCircuitBreakers();
    adapter.clearRuntimeCaches();
    expect(adapter.getTotpCooldownState('AB12345').blocked).toBe(true);

    // 3. Subsequent manual TOTP call & background fetchCandles auto-refresh must make ZERO network calls
    const r4 = await adapter.generateAccessTokenWithTotp({ ...totpCreds, source: 'manual' });
    expect(r4.success).toBe(false);
    expect(r4.error).toBe('TOTP_RATE_LIMITED');
    await expect(
      adapter.fetchCandles({
        instrumentId: 'FYERS:INDEX:NIFTY50',
        symbol: 'NIFTY 50',
        timeframe: '5m',
      }),
    ).rejects.toThrow(/paused|Too many requests|Browser/i);
    expect(step1Calls).toBe(1);

    // 4. A fresh adapter instance after app restart MUST honor persisted cooldown
    const restartedAdapter = new FyersRestAdapter({
      fetchFn: mockFetch,
      getCredentials: () => totpCreds,
      getTotpCooldownUntilMs: () => persistedCooldownUntilMs,
    });
    expect(restartedAdapter.getTotpCooldownState('AB12345').blocked).toBe(true);
    const r5 = await restartedAdapter.generateAccessTokenWithTotp({ ...totpCreds, source: 'auto' });
    expect(r5.success).toBe(false);
    expect(r5.error).toBe('TOTP_RATE_LIMITED');
    expect(step1Calls).toBe(1);

    // 5. Explicit clearTotpCooldown (after Browser Login or Disconnect) unblocks cleanly
    persistedCooldownUntilMs = 0;
    restartedAdapter.clearTotpCooldown();
    expect(restartedAdapter.getTotpCooldownState('AB12345').blocked).toBe(false);
  });
});
