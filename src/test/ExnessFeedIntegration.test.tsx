import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StorageEngine } from '../../electron/storage';
import {
  EXNESS_ALLOWED_SCRIPTS,
  ExnessRestAdapter,
  LiveEventBatcher,
  MarketFeedManager,
  resolveExnessTarget,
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
import { formatPipMovement } from '../utils/pip-calculator';
import type { Instrument } from '../types/market';

const EXPECTED_31_SYMBOLS = [
  'BTCUSD',
  'ETHUSD',
  'XAUUSD',
  'XAGUSD',
  'USOIL',
  'EURUSD',
  'GBPUSD',
  'NZDUSD',
  'AUDUSD',
  'EURGBP',
  'EURAUD',
  'GBPAUD',
  'USDCAD',
  'NZDCAD',
  'GBPCAD',
  'EURCAD',
  'AUDCAD',
  'EURJPY',
  'NZDJPY',
  'GBPJPY',
  'USDJPY',
  'CADJPY',
  'CHFJPY',
  'AUDJPY',
  'USDCHF',
  'EURCHF',
  'CADCHF',
  'GBPCHF',
  'AUDCHF',
  'NZDCHF',
  'GBPNZD',
  'EURNZD',
  'AUDNZD',
] as const;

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

beforeEach(() => {
  // Pin deterministic Forex open-market weekday (Wed Dec 9, 2026 14:00 UTC) so live tests never flake on weekends
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.UTC(2026, 11, 9, 14, 0, 0));
});

afterEach(() => {
  vi.useRealTimers();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore transient Windows cleanup locks
    }
  }
});

describe('Exness Pure TypeScript HTTP REST Feed — Exact 33 Scripts', () => {
  it('exposes ONLY the exact 33 user-approved scripts with accurate broker precisions', () => {
    expect(EXNESS_ALLOWED_SCRIPTS).toHaveLength(33);
    expect(EXNESS_ALLOWED_SCRIPTS.map((s) => s.symbol)).toEqual([...EXPECTED_31_SYMBOLS]);

    const bySym = new Map(EXNESS_ALLOWED_SCRIPTS.map((s) => [s.symbol, s]));
    expect(bySym.get('BTCUSD')).toMatchObject({ dukascopySymbol: 'BTC/USD', binanceSpotSymbol: 'BTCUSDT', pipSize: 0.01, pricePrecision: 2 });
    expect(bySym.get('XAUUSD')).toMatchObject({ dukascopySymbol: 'XAU/USD', pipSize: 0.01, pricePrecision: 2 });
    expect(bySym.get('XAGUSD')).toMatchObject({ dukascopySymbol: 'XAG/USD', pipSize: 0.001, pricePrecision: 3 });
    expect(bySym.get('USOIL')).toMatchObject({ dukascopySymbol: 'LIGHT.CMD/USD', pipSize: 0.01, pricePrecision: 2 });
    expect(bySym.get('EURUSD')).toMatchObject({ dukascopySymbol: 'EUR/USD', pipSize: 0.0001, pricePrecision: 5 });
    expect(bySym.get('NZDUSD')).toMatchObject({ dukascopySymbol: 'NZD/USD', pipSize: 0.0001, pricePrecision: 5 });
    expect(bySym.get('USDJPY')).toMatchObject({ dukascopySymbol: 'USD/JPY', pipSize: 0.01, pricePrecision: 3 });
    expect(bySym.get('AUDJPY')).toMatchObject({ dukascopySymbol: 'AUD/JPY', swissquotePair: 'AUD/JPY', pipSize: 0.01, pricePrecision: 3 });
    expect(bySym.get('USDCHF')).toMatchObject({ dukascopySymbol: 'USD/CHF', swissquotePair: 'USD/CHF', pipSize: 0.0001, pricePrecision: 5 });
    expect(bySym.get('GBPNZD')).toMatchObject({ dukascopySymbol: 'GBP/NZD', pipSize: 0.0001, pricePrecision: 5 });

    // Verify 10-pip moves compute exact pips (never 10x inflated pipette counts)
    const defaults = new ExnessRestAdapter().getDefaultInstruments() as unknown as Instrument[];
    const eur = defaults.find((i) => i.symbol === 'EURUSD')!;
    const jpy = defaults.find((i) => i.symbol === 'USDJPY')!;
    const btc = defaults.find((i) => i.symbol === 'BTCUSD')!;
    expect(formatPipMovement(0.001, eur).pipsStr).toBe('+10.0 pips');
    expect(formatPipMovement(0.1, jpy).pipsStr).toBe('+10.0 pips');
    expect(formatPipMovement(1.0, btc).pipsStr).toBe('+100.0 pips');
    expect(formatPipMovement(1.0, null, 'BTCUSD', 'EXNESS_API').pipsStr).toBe('+100.0 pips');
  });

  it('normalizes Exness instrument IDs and strips broker suffixes cleanly', () => {
    expect(resolveExnessTarget('EXNESS:FOREX:EURUSD')).toMatchObject({
      instrumentId: 'EXNESS:FOREX:EURUSD',
      provider: 'EXNESS_API',
      productType: 'FOREX',
      symbol: 'EURUSD',
    });
    expect(resolveExnessTarget('EXNESS_API:XAUUSD')).toMatchObject({
      instrumentId: 'EXNESS:FOREX:XAUUSD',
      symbol: 'XAUUSD',
    });
    expect(resolveExnessTarget('XAUUSDm')).toMatchObject({
      instrumentId: 'EXNESS:FOREX:XAUUSD',
      symbol: 'XAUUSD',
    });
  });

  it('seeds exactly 33 Exness scripts into SQLite and prunes any extraneous pre-existing Exness symbols', async () => {
    const dir = makeTempDir('iv-exness-prune-');
    const storage = new StorageEngine({ baseDir: dir, flushIntervalMs: 50 });
    await storage.start();

    // Pre-populate stale / unauthorized Exness symbols in SQLite
    storage.appStore.upsertInstrumentsBatch([
      {
        id: 'EXNESS:STOCK:AAPL',
        symbol: 'AAPL',
        displayName: 'Apple Inc.',
        assetCategory: 'STOCK',
        baseCurrency: 'AAPL',
        quoteCurrency: 'USD',
        dataProvider: 'EXNESS_API',
        productType: 'STOCK',
        providerSymbol: 'AAPL',
        providerPair: 'AAPL',
        marginCurrency: 'USD',
        pipSize: 0.01,
        pricePrecision: 2,
        quantityPrecision: 2,
        isActive: true,
        feedStatus: 'LIVE',
        lastDiscoveredAt: new Date().toISOString(),
      },
      {
        id: 'EXNESS:FOREX:USDTRY',
        symbol: 'USDTRY',
        displayName: 'US Dollar / Turkish Lira',
        assetCategory: 'FOREX',
        baseCurrency: 'USD',
        quoteCurrency: 'TRY',
        dataProvider: 'EXNESS_API',
        productType: 'FOREX',
        providerSymbol: 'USDTRY',
        providerPair: 'USDTRY=X',
        marginCurrency: 'USD',
        pipSize: 0.0001,
        pricePrecision: 4,
        quantityPrecision: 2,
        isActive: true,
        feedStatus: 'LIVE',
        lastDiscoveredAt: new Date().toISOString(),
      },
    ]);

    const adapter = new ExnessRestAdapter();
    const manager = new MarketFeedManager({
      storage,
      adapters: [adapter],
      enableAutoPoll: false,
    });
    manager.start();

    try {
      const listed = manager.listInstruments({ provider: 'EXNESS_API' });
      expect(listed.count).toBe(33);
      expect(listed.instruments.map((i) => i.symbol).sort()).toEqual([...EXPECTED_31_SYMBOLS].sort());
      expect(listed.instruments.some((i) => i.symbol === 'AAPL')).toBe(false);
      expect(listed.instruments.some((i) => i.symbol === 'USDTRY')).toBe(false);

      const refreshed = await manager.refreshInstruments();
      expect(refreshed.refreshed).toBe(true);
      expect(refreshed.count).toBe(33);
    } finally {
      manager.stop();
      await storage.stop();
    }
  });

  it('fetches live candles with query1->query2 mirror fallback, resamples 4h from 60m, and supports custom authenticated REST gateway', async () => {
    const requestedUrls: string[] = [];
    const baseHourSec = Math.floor(Date.now() / 14_400_000) * 14_400; // aligned to 4h boundary

    const mockFetch: FeedFetchFn = async (url, init) => {
      requestedUrls.push(url);
      if (url.startsWith('https://custom-exness.example.com/candles')) {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        expect(headers['X-API-KEY']).toBe('test-key');
        expect(headers['X-API-SECRET']).toBe('test-secret');
        return jsonResponse({
          candles: [
            {
              openTimeMs: (baseHourSec - 3600) * 1000,
              open: 3650.1,
              high: 3665.5,
              low: 3648.0,
              close: 3664.7,
              volume: 420,
            },
          ],
        });
      }
      if (url.startsWith('https://freeserv.dukascopy.com/2.0/index.php') && url.includes('EUR%2FUSD')) {
        return new Response(
          `cb([[${baseHourSec * 1000},1.085,1.0872,1.0848,1.0865,570]]);`,
          { status: 200, headers: { 'Content-Type': 'text/javascript' } },
        );
      }
      return jsonResponse({ error: 'not found' }, 404);
    };

    const adapter = new ExnessRestAdapter({ fetchFn: mockFetch });
    const candles4h = await adapter.fetchCandles({
      instrumentId: 'EXNESS:FOREX:EURUSD',
      symbol: 'EURUSD',
      timeframe: '4h',
      limit: 50,
    });

    expect(requestedUrls.some((u) => u.startsWith('https://freeserv.dukascopy.com'))).toBe(true);
    expect(candles4h).toHaveLength(1);
    expect(candles4h[0]).toMatchObject({
      instrumentId: 'EXNESS:FOREX:EURUSD',
      symbol: 'EURUSD',
      provider: 'EXNESS_API',
      timeframe: '4h',
      open: 1.085,
      high: 1.0872,
      low: 1.0848,
      close: 1.0865,
      volume: 570,
    });

    // Honest quote-only OrderBook DTO
    const book = await adapter.fetchOrderBook({
      instrumentId: 'EXNESS:FOREX:EURUSD',
      symbol: 'EURUSD',
    });
    expect(book.status).toBe('UNAVAILABLE');
    expect(book.bids).toEqual([]);
    expect(book.asks).toEqual([]);

    // Non-allowlisted symbol rejected cleanly
    await expect(
      adapter.fetchCandles({
        instrumentId: 'EXNESS:FOREX:USDTRY',
        symbol: 'USDTRY',
        timeframe: '1m',
      }),
    ).rejects.toThrow(/33-script allowlist/i);

    // Authenticated Exness REST gateway mode takes precedence when configured
    const authedAdapter = new ExnessRestAdapter({
      fetchFn: mockFetch,
      getCredentials: () => ({
        restBaseUrl: 'https://custom-exness.example.com',
        apiKey: 'test-key',
        apiSecret: 'test-secret',
        accountId: '991234',
        symbolSuffix: 'm',
      }),
    });
    const goldCandles = await authedAdapter.fetchCandles({
      instrumentId: 'EXNESS:FOREX:XAUUSD',
      symbol: 'XAUUSD',
      timeframe: '1h',
      limit: 10,
    });
    expect(goldCandles).toHaveLength(1);
    expect(goldCandles[0].close).toBe(3664.7);
  });

  it('streams live Exness polls, exposes quote-only Time & Sales honesty, and computes 1m Intrabar Footprint on XAUUSD', async () => {
    const dir = makeTempDir('iv-exness-live-');
    const storage = new StorageEngine({ baseDir: dir, flushIntervalMs: 50 });
    await storage.start();

    const nowSec = Math.floor(Date.now() / 60_000) * 60;
    const hourStartSec = Math.floor(nowSec / 3600) * 3600;

    const mockFetch: FeedFetchFn = async (url) => {
      if (url.includes('GC%3DF') && url.includes('interval=1m')) {
        return jsonResponse({
          chart: {
            result: [
              {
                meta: { regularMarketPrice: 3664.7 },
                timestamp: [hourStartSec, hourStartSec + 60, hourStartSec + 120],
                indicators: {
                  quote: [
                    {
                      open: [3660.0, 3662.0, 3663.5],
                      high: [3662.5, 3664.0, 3665.2],
                      low: [3659.5, 3661.5, 3663.0],
                      close: [3662.0, 3663.5, 3664.7],
                      volume: [120, 180, 210],
                    },
                  ],
                },
              },
            ],
            error: null,
          },
        });
      }
      return new Response(
        `cb([[${hourStartSec * 1000},3660.0,3665.2,3659.5,3664.7,510]]);`,
        { status: 200, headers: { 'Content-Type': 'text/javascript' } },
      );
    };

    const events: RendererStreamEvent[] = [];
    const batcher = new LiveEventBatcher({
      sink: (evt) => events.push(evt),
      flushIntervalMs: 10,
    });
    const adapter = new ExnessRestAdapter({ fetchFn: mockFetch });
    const manager = new MarketFeedManager({
      storage,
      adapters: [adapter],
      liveBatcher: batcher,
      enableAutoPoll: false,
    });
    manager.start();

    try {
      const sub = manager.subscribe({
        instrumentId: 'EXNESS:FOREX:XAUUSD',
        symbol: 'XAUUSD',
        timeframe: '1h',
      });
      expect(sub.streamState).toBe('CONNECTED');
      expect(sub.provider).toBe('EXNESS_API');
      expect(sub.productType).toBe('FOREX');

      const fetched = await manager.getCandles({
        instrumentId: 'EXNESS:FOREX:XAUUSD',
        symbol: 'XAUUSD',
        timeframe: '1h',
        limit: 50,
      });
      expect(fetched.source).toBe('exness_rest');
      expect(fetched.candles[0].source).toBe('dukascopy_ecn');
      expect(fetched.count).toBe(1);
      expect(fetched.candles[0].close).toBe(3664.7);

      const polled = await manager.pollActiveSubscriptions();
      expect(polled).toBe(1);
      batcher.flushNow();
      expect(events.some((e) => e.type === 'live_candle_update')).toBe(true);
      expect(events.some((e) => e.type === 'live_quote_update')).toBe(true);

      const ts = await manager.getTimeSales({
        instrumentId: 'EXNESS:FOREX:XAUUSD',
        symbol: 'XAUUSD',
      });
      expect(ts.available).toBe(false);
      expect(String(ts.reason)).toMatch(/quote-only/i);

      // Compute 1m Intrabar Footprint on XAUUSD 1h candle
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
        instrumentId: 'EXNESS:FOREX:XAUUSD',
        symbol: 'XAUUSD',
        timeframe: '1h',
        limit: 10,
      });
      const fpCandles = innerFp.candles as Array<{ levels: unknown[] }>;
      expect(fpCandles.length).toBeGreaterThanOrEqual(1);
      expect(fpCandles[0].levels.length).toBeGreaterThan(0);
    } finally {
      batcher.stop();
      manager.stop();
      await storage.stop();
    }
  });

  it('integrates with UI discovery ordering and Paper Trading Exness contract specs', () => {
    expect(EXCHANGE_PILLS.some((p) => p.id === 'EXNESS_API' && p.label === 'Swissquote · Dukascopy')).toBe(true);
    expect(getCategoryTabsForExchange('EXNESS_API').map((t) => t.id)).toEqual(['ALL', 'FOREX']);

    const adapter = new ExnessRestAdapter();
    const uiInstruments = adapter.getDefaultInstruments().reverse() as unknown as Instrument[];

    const discovery = filterDiscoveryInstruments(uiInstruments, {
      query: '',
      exchange: 'EXNESS_API',
      category: 'ALL',
      limit: 80,
    });
    expect(discovery.totalMatches).toBe(33);
    expect(discovery.items.map((i) => i.symbol)).toEqual([...EXPECTED_31_SYMBOLS]);

    const goldMeta = formatInstrumentFeedMeta(discovery.items.find((i) => i.symbol === 'XAUUSD'));
    expect(goldMeta).toMatchObject({ provider: 'Swissquote · Dukascopy', product: 'Forex', isLiveSupported: true });
    const btcMeta = formatInstrumentFeedMeta(discovery.items.find((i) => i.symbol === 'BTCUSD'));
    expect(btcMeta).toMatchObject({ provider: 'Binance Spot', product: 'Forex', isLiveSupported: true });
    const oilMeta = formatInstrumentFeedMeta(discovery.items.find((i) => i.symbol === 'USOIL'));
    expect(oilMeta).toMatchObject({ provider: 'Dukascopy', product: 'Forex', isLiveSupported: true });

    expect(getExchangeSpecification(discovery.items.find((i) => i.symbol === 'XAUUSD'))).toMatchObject({
      exchangeType: 'EXNESS',
      currency: 'USD',
      unitLabel: 'Lots',
      contractMultiplier: 100,
      pipSize: 0.01,
    });
    expect(getExchangeSpecification(discovery.items.find((i) => i.symbol === 'USOIL'))).toMatchObject({
      exchangeType: 'EXNESS',
      contractMultiplier: 1000,
      pipSize: 0.01,
    });
    expect(getExchangeSpecification(discovery.items.find((i) => i.symbol === 'BTCUSD'))).toMatchObject({
      exchangeType: 'EXNESS',
      contractMultiplier: 1,
      pipSize: 0.01,
    });
    expect(getExchangeSpecification(discovery.items.find((i) => i.symbol === 'EURUSD'))).toMatchObject({
      exchangeType: 'EXNESS',
      contractMultiplier: 100000,
      pipSize: 0.0001,
    });
    expect(getExchangeSpecification(discovery.items.find((i) => i.symbol === 'USDJPY'))).toMatchObject({
      exchangeType: 'EXNESS',
      contractMultiplier: 100000,
      pipSize: 0.01,
    });
  });

  it('optimizes live polling via compact ranges, 4s micro-cache, Binance fast-path for BTCUSD/ETHUSD, and regularMarketPrice merge', async () => {
    const yahooCalls: string[] = [];
    const binanceCalls: string[] = [];
    const nowSec = Math.floor(Date.now() / 3600_000) * 3600;

    const mockFetch: FeedFetchFn = async (url) => {
      if (url.includes('/api/v3/klines')) {
        binanceCalls.push(url);
        return jsonResponse([
          [nowSec * 1000, '59800.00', '59950.00', '59750.00', '59912.50', '42.5', nowSec * 1000 + 59_999, '0', 120],
        ]);
      }
      if (url.includes('freeserv.dukascopy.com') && url.includes('EUR%2FUSD')) {
        yahooCalls.push(url);
        return new Response(
          `cb([[${nowSec * 1000},1.085,1.08715,1.0848,1.08715,320],[${nowSec * 1000},1.085,1.0862,1.0848,1.086,320]]);`,
          { status: 200, headers: { 'Content-Type': 'text/javascript' } },
        );
      }
      if (url.startsWith('https://gw.exness.local/candles')) {
        return jsonResponse({ candles: [] });
      }
      return jsonResponse({ error: 'unexpected' }, 404);
    };

    const adapter = new ExnessRestAdapter({ fetchFn: mockFetch, minPollIntervalMs: 4_000 });

    // 1. BTCUSD uses zero-delay Binance Spot fast-path (~0.4 KB)
    const btcBars = await adapter.fetchCandles({
      instrumentId: 'EXNESS:FOREX:BTCUSD',
      symbol: 'BTCUSD',
      timeframe: '1m',
      limit: 3,
    });
    expect(binanceCalls).toHaveLength(1);
    expect(binanceCalls[0]).toContain('symbol=BTCUSDT');
    expect(btcBars[0]).toMatchObject({ symbol: 'BTCUSD', close: 59912.5, volume: 42.5 });

    // 2. EURUSD 1h live poll uses Dukascopy ECN json3, deduplicates timestamps, and serves 2nd rapid poll from 4s micro-cache!
    const poll1 = await adapter.fetchCandles({
      instrumentId: 'EXNESS:FOREX:EURUSD',
      symbol: 'EURUSD',
      timeframe: '1h',
      limit: 3,
    });
    const poll2 = await adapter.fetchCandles({
      instrumentId: 'EXNESS:FOREX:EURUSD',
      symbol: 'EURUSD',
      timeframe: '1h',
      limit: 3,
    });
    expect(yahooCalls).toHaveLength(1);
    expect(yahooCalls[0]).toContain('interval=1HOUR');
    expect(poll1).toHaveLength(1);
    expect(poll1[0].close).toBe(1.086);
    expect(poll2[0].close).toBe(1.086);

    // 3. Custom REST gateway test validates reachability cleanly
    const gwOk = await adapter.testGatewayConnection({
      restBaseUrl: 'https://gw.exness.local',
      apiKey: 'k',
      apiSecret: 's',
    });
    expect(gwOk.success).toBe(true);
    expect(gwOk.state).toBe('AUTHENTICATED');
  });

  it('merges Yahoo trailing unaligned mid-hour live ticks into the forming bar and self-heals polluted cache rows', async () => {
    const dir = makeTempDir('iv-exness-align-');
    const storage = new StorageEngine({ baseDir: dir, flushIntervalMs: 50 });
    await storage.start();

    const hourSec = Math.floor(Date.now() / 3_600_000) * 3600;
    const hourMs = hourSec * 1000;

    // Seed previously polluted off-grid 1h ticks (like 13:22, 13:30) into storage
    storage.ingestCandles([
      {
        instrumentId: 'EXNESS:FOREX:EURUSD',
        symbol: 'EURUSD',
        provider: 'EXNESS_API',
        productType: 'FOREX',
        timeframe: '1h',
        openTimeMs: hourMs + 22 * 60_000,
        open: 1.0861,
        high: 1.0861,
        low: 1.0861,
        close: 1.0861,
        volume: 0,
        isComplete: false,
        source: 'exness_rest',
        updatedAtMs: Date.now() - 10_000,
      },
      {
        instrumentId: 'EXNESS:FOREX:EURUSD',
        symbol: 'EURUSD',
        provider: 'EXNESS_API',
        productType: 'FOREX',
        timeframe: '1h',
        openTimeMs: hourMs + 30 * 60_000,
        open: 1.086,
        high: 1.086,
        low: 1.086,
        close: 1.086,
        volume: 0,
        isComplete: false,
        source: 'exness_rest',
        updatedAtMs: Date.now() - 5_000,
      },
    ]);

    const mockFetch: FeedFetchFn = async () =>
      new Response(
        `cb([[${hourMs},1.0866,1.08672,1.08589,1.08625,180],[${hourMs - 3_600_000},1.0873,1.0874,1.0862,1.0866,220]]);`,
        { status: 200, headers: { 'Content-Type': 'text/javascript' } },
      );

    const adapter = new ExnessRestAdapter({ fetchFn: mockFetch, minPollIntervalMs: 0 });
    const manager = new MarketFeedManager({
      storage,
      adapters: [adapter],
      enableAutoPoll: false,
    });
    manager.start();

    try {
      const res = await manager.getCandles({
        instrumentId: 'EXNESS:FOREX:EURUSD',
        symbol: 'EURUSD',
        timeframe: '1h',
        limit: 50,
      });

      // Every returned candle must be strictly aligned to 1h boundary (zero 13:22 / 13:30 / 13:38 dashes!)
      expect(res.candles.every((c) => c.openTimeMs % 3_600_000 === 0)).toBe(true);
      expect(res.candles).toHaveLength(2);
      const forming = res.candles[1];
      expect(forming.openTimeMs).toBe(hourMs);
      expect(forming.open).toBe(1.0866);
      expect(forming.high).toBe(1.08672);
      expect(forming.low).toBe(1.08589);
      expect(forming.close).toBe(1.08625);
    } finally {
      manager.stop();
      await storage.stop();
    }
  });

  it('chains flat Yahoo 1m Forex snapshot bars into real candlestick bodies and ticks live via Swissquote BBO', async () => {
    const baseMinSec = Math.floor(Date.now() / 60_000) * 60 - 180;
    let yahooHits = 0;
    let swissquoteHits = 0;

    const mockFetch: FeedFetchFn = async (url) => {
      if (url.includes('swissquote.com/public-quotes/bboquotes/instrument/GBP/USD')) {
        swissquoteHits += 1;
        return jsonResponse([
          {
            ts: Date.now(),
            spreadProfilePrices: [{ bid: 1.3022, ask: 1.3023 }],
          },
        ]);
      }
      if (url.includes('GBP%2FUSD')) {
        yahooHits += 1;
        return new Response(
          `cb([[${(baseMinSec + 180) * 1000},1.3024,1.3024,1.3019,1.3019,95],[${(baseMinSec + 120) * 1000},1.3022,1.3024,1.3022,1.3024,80],[${(baseMinSec + 60) * 1000},1.3025,1.3025,1.3022,1.3022,70],[${baseMinSec * 1000},1.3025,1.3026,1.3024,1.3025,65]]);`,
          { status: 200, headers: { 'Content-Type': 'text/javascript' } },
        );
      }
      return jsonResponse({ error: 'unexpected' }, 404);
    };

    const adapter = new ExnessRestAdapter({ fetchFn: mockFetch, minPollIntervalMs: 4_000 });

    const bars = await adapter.fetchCandles({
      instrumentId: 'EXNESS:FOREX:GBPUSD',
      symbol: 'GBPUSD',
      timeframe: '1m',
      limit: 10,
    });
    expect(yahooHits).toBe(1);
    expect(bars).toHaveLength(4);
    // Bar 1: bearish body from 1.3025 -> 1.3022
    expect(bars[1]).toMatchObject({ open: 1.3025, high: 1.3025, low: 1.3022, close: 1.3022 });
    // Bar 2: bullish body from 1.3022 -> 1.3024
    expect(bars[2]).toMatchObject({ open: 1.3022, high: 1.3024, low: 1.3022, close: 1.3024 });
    // Bar 3: updated with live Swissquote BBO mid (1.30225)
    expect(bars[3].close).toBe(1.30225);

    // Second rapid live poll uses 1 KB Swissquote live BBO (no 2nd Dukascopy hit!) and updates forming candle + Bid/Ask
    const livePoll = await adapter.fetchCandles({
      instrumentId: 'EXNESS:FOREX:GBPUSD',
      symbol: 'GBPUSD',
      timeframe: '1m',
      limit: 3,
    });
    expect(yahooHits).toBe(1);
    expect(swissquoteHits).toBe(2);
    expect(livePoll[livePoll.length - 1].close).toBe(1.30225);

    const book = await adapter.fetchOrderBook({
      instrumentId: 'EXNESS:FOREX:GBPUSD',
      symbol: 'GBPUSD',
    });
    expect(book.bestBid).toBe(1.3022);
    expect(book.bestAsk).toBe(1.3023);
  });
});
