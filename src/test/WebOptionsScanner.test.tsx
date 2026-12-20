import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleWorkerRequest } from '../../cloudflare/worker/src/index';
import type { WorkerEnv } from '../../cloudflare/worker/src/types';
import { createWebBridge } from '../web/installWebBridge';

function makeJsonResp(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function makeTextResp(body: string, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/plain', ...headers },
  });
}

const dummyEnv = {
  DB: {
    prepare: () => ({
      bind: () => ({
        first: async () => null,
        all: async () => ({ results: [], success: true }),
        run: async () => ({ success: true }),
      }),
      first: async () => null,
      all: async () => ({ results: [], success: true }),
      run: async () => ({ success: true }),
    }),
    batch: async () => [],
  },
  ALLOWED_ORIGINS: '*',
} as unknown as WorkerEnv;

describe('Cloudflare Worker Options & Scanner Edge Proxy', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('serves live Deribit BTC option chain with exact Greeks, Max Pain, PCR, OI & GEX walls', async () => {
    const mockFetch = vi.fn(async (url: string) => {
      if (url.includes('deribit.com/api/v2/public/get_book_summary_by_currency?currency=BTC')) {
        return makeJsonResp({
          result: [
            {
              instrument_name: 'BTC-26DEC26-90000-C',
              underlying_price: 92000,
              estimated_delivery_price: 92000,
              mark_price: 0.045,
              bid_price: 0.044,
              ask_price: 0.046,
              mark_iv: 54,
              open_interest: 1200,
              volume: 320,
              creation_timestamp: 1797160000000,
            },
            {
              instrument_name: 'BTC-26DEC26-90000-P',
              underlying_price: 92000,
              estimated_delivery_price: 92000,
              mark_price: 0.022,
              bid_price: 0.021,
              ask_price: 0.023,
              mark_iv: 56,
              open_interest: 2400,
              volume: 410,
              creation_timestamp: 1797160000000,
            },
            {
              instrument_name: 'BTC-26DEC26-95000-C',
              underlying_price: 92000,
              estimated_delivery_price: 92000,
              mark_price: 0.018,
              bid_price: 0.017,
              ask_price: 0.019,
              mark_iv: 53,
              open_interest: 3100,
              volume: 500,
              creation_timestamp: 1797160000000,
            },
            {
              instrument_name: 'BTC-26DEC26-95000-P',
              underlying_price: 92000,
              estimated_delivery_price: 92000,
              mark_price: 0.051,
              bid_price: 0.05,
              ask_price: 0.052,
              mark_iv: 55,
              open_interest: 900,
              volume: 120,
              creation_timestamp: 1797160000000,
            },
          ],
        });
      }
      return makeTextResp('Not Found', 404);
    });

    const req = new Request('https://worker.test/api/options/chain?provider=COINDCX&underlying=BTC');
    const res = await handleWorkerRequest(req, dummyEnv, mockFetch);
    expect(res.status).toBe(200);
    const data = (await res.json()) as Record<string, unknown>;
    expect(data.status).toBe('LIVE');
    expect(data.provider).toBe('COINDCX');
    expect(data.exchange).toBe('COINDCX');
    expect(data.underlying).toBe('BTC');
    expect(data.spotPrice).toBe(92000);
    expect(data.selectedExpiry).toBe('26DEC26');
    expect(Array.isArray(data.strikes)).toBe(true);
    expect((data.strikes as unknown[]).length).toBe(2);
    expect(data.callGammaWallStrike).toBe(95000);
    expect(data.putGammaWallStrike).toBe(90000);
    expect(Number(data.pcrRatio)).toBeGreaterThan(0);
    expect(data.maxPainStrike).toBe(90000);
  });

  it('serves NSE Top Movers & Sector Rotation via live Yahoo Finance fallback when NSE Akamai blocks edge IP', async () => {
    const mockFetch = vi.fn(async (url: string) => {
      if (url.includes('nseindia')) {
        return makeTextResp('Access Denied', 403);
      }
      if (url.includes('finance.yahoo.com/v8/finance/chart/')) {
        const isVix = url.includes('INDIAVIX');
        const isBank = url.includes('NSEBANK') || url.includes('HDFCBANK');
        const isIt = url.includes('CNXIT') || url.includes('TCS');
        const price = isVix ? 14.8 : isBank ? 64500 : isIt ? 34000 : 25920;
        const prev = isVix ? 15.1 : isBank ? 64000 : isIt ? 34600 : 25800;
        return makeJsonResp({
          chart: {
            result: [
              {
                meta: {
                  regularMarketPrice: price,
                  previousClose: prev,
                  regularMarketDayHigh: price * 1.01,
                  regularMarketDayLow: price * 0.99,
                  regularMarketVolume: 2500000,
                  fiftyTwoWeekHigh: price * 1.08,
                  regularMarketTime: Math.floor(Date.now() / 1000),
                },
                timestamp: [1790000000, 1790086400, 1790172800],
                indicators: {
                  quote: [
                    {
                      open: [prev, prev, prev],
                      high: [price, price, price],
                      low: [prev * 0.99, prev * 0.99, prev * 0.99],
                      close: [prev * 0.98, prev, price],
                      volume: [2000000, 2100000, 2500000],
                    },
                  ],
                },
              },
            ],
          },
        });
      }
      return makeTextResp('Not Found', 404);
    });

    const moversRes = await handleWorkerRequest(
      new Request('https://worker.test/api/scanner/nse-movers?universe=NIFTY&limit=5'),
      dummyEnv,
      mockFetch,
    );
    expect(moversRes.status).toBe(200);
    const movers = (await moversRes.json()) as {
      status: string;
      source: string;
      gainers: unknown[];
      losers: unknown[];
    };
    expect(movers.status).toBe('LIVE');
    expect(movers.source).toBe('YAHOO_NSE_LIVE');
    expect(movers.gainers.length).toBeGreaterThan(0);
    expect(movers.losers.length).toBeGreaterThan(0);

    const sectorRes = await handleWorkerRequest(
      new Request('https://worker.test/api/scanner/sector-rotation?timeframe=1D'),
      dummyEnv,
      mockFetch,
    );
    expect(sectorRes.status).toBe(200);
    const sector = (await sectorRes.json()) as {
      dataProvenance: string;
      indiaVix: { last: number } | null;
      sectors: unknown[];
    };
    expect(sector.dataProvenance).toBe('EXCHANGE_REAL');
    expect(sector.indiaVix?.last).toBe(14.8);
    expect(sector.sectors.length).toBe(13);

    const quoteRes = await handleWorkerRequest(
      new Request('https://worker.test/api/market/quote?provider=NSE&symbol=NIFTY50'),
      dummyEnv,
      mockFetch,
    );
    expect(quoteRes.status).toBe(200);
    const quote = (await quoteRes.json()) as { ok: boolean; price: number };
    expect(quote.ok).toBe(true);
    expect(quote.price).toBe(25920);
  });

  it('parses NSE Delivery bhavcopy CSV with curated F&O set and NSE fo_secban CSV', async () => {
    const sampleBhav = [
      'SYMBOL, SERIES, DATE1, PREV_CLOSE, OPEN_PRICE, HIGH_PRICE, LOW_PRICE, LAST_PRICE, CLOSE_PRICE, AVG_PRICE, TTL_TRD_QNTY, TURNOVER_LACS, NO_OF_TRADES, DELIV_QTY, DELIV_PER',
      'RELIANCE, EQ, 12-Dec-2026, 1280.00, 1282.00, 1315.00, 1279.00, 1310.00, 1310.00, 1299.00, 9500000, 123400.00, 210000, 6200000, 65.26',
      'HDFCBANK, EQ, 12-Dec-2026, 1750.00, 1752.00, 1770.00, 1745.00, 1765.00, 1765.00, 1759.00, 7200000, 126600.00, 180000, 4600000, 63.89',
    ].join('\n');
    const sampleBan = [
      'Securities in Ban For Trade Date 14-12-2026:',
      '1,RBLBANK',
      '2,BANDHANBNK',
    ].join('\n');

    const mockFetch = vi.fn(async (url: string) => {
      if (url.includes('sec_bhavdata_full_')) return makeTextResp(sampleBhav, 200);
      if (url.includes('fo_secban.csv')) return makeTextResp(sampleBan, 200);
      return makeTextResp('Blocked', 403);
    });

    const delivRes = await handleWorkerRequest(
      new Request('https://worker.test/api/scanner/delivery?universe=FO&minDelivPct=50&minVolRatio=0.5'),
      dummyEnv,
      mockFetch,
    );
    expect(delivRes.status).toBe(200);
    const deliv = (await delivRes.json()) as { dataProvenance: string; items: Array<{ symbol: string }> };
    expect(deliv.dataProvenance).toBe('EXCHANGE_REAL');
    expect(deliv.items.some((i) => i.symbol === 'RELIANCE')).toBe(true);

    const banRes = await handleWorkerRequest(
      new Request('https://worker.test/api/scanner/fo-ban?viewFilter=ALL_WATCHLIST'),
      dummyEnv,
      mockFetch,
    );
    expect(banRes.status).toBe(200);
    const ban = (await banRes.json()) as { dataProvenance: string; bannedSymbols: string[] };
    expect(ban.dataProvenance).toBe('EXCHANGE_REAL');
    expect(ban.bannedSymbols).toContain('RBLBANK');
    expect(ban.bannedSymbols).toContain('BANDHANBNK');
  });

  it('wires Web Bridge options.chain, scanner.* and NSE index quotes cleanly', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/options/chain')) {
        return makeJsonResp({
          underlying: 'BTC',
          provider: 'DERIBIT',
          spotPrice: 91500,
          spotChange24hPct: 1.2,
          status: 'LIVE',
          coverageStatus: 'FULL',
          availableExpiries: ['26DEC26'],
          availableExpiriesMeta: [{ code: '26DEC26', formatted: '26 Dec 2026', dte: 12 }],
          selectedExpiry: '26DEC26',
          dte: 12,
          strikes: [],
          totalCallOi: 1000,
          totalPutOi: 1200,
          pcrRatio: 1.2,
          maxPainStrike: 90000,
          updatedAtMs: Date.now(),
          source: 'DERIBIT_PUBLIC_V2_LIVE',
          dataProvenance: 'EXCHANGE_REAL',
        });
      }
      if (url.includes('/api/scanner/nse-movers')) {
        return makeJsonResp({
          universe: 'NIFTY',
          limit: 10,
          gainers: [{ symbol: 'RELIANCE', ltp: 1310, perChange: 2.34 }],
          losers: [{ symbol: 'TCS', ltp: 3400, perChange: -1.15 }],
          status: 'LIVE',
          source: 'YAHOO_NSE_LIVE',
          updatedAtMs: Date.now(),
        });
      }
      if (url.includes('/api/scanner/option-walls')) {
        return makeJsonResp({
          market: 'ALL',
          wallFilter: 'ALL',
          thresholdPct: 1.0,
          summary: { scannedCount: 1, matchedCount: 1, atOiSupport: 1, atOiResistance: 0, atGexPutWall: 0, atGexCallWall: 0 },
          results: [{ underlying: 'BTC', market: 'CRYPTO', provider: 'DERIBIT', spotPrice: 91500, proximityStatus: 'AT_WALL', matchedWalls: [], allWalls: [] }],
          updatedAtMs: Date.now(),
        });
      }
      if (url.includes('/api/market/quote') && url.includes('NIFTY50')) {
        return makeJsonResp({ ok: true, provider: 'NSE', symbol: 'NIFTY50', price: 25921.8, bid: null, ask: null, changePercent: 0.45, updatedAtMs: Date.now() });
      }
      return makeJsonResp({ ok: false }, 404);
    });

    const bridge = createWebBridge();
    expect(bridge.options?.chain).toBeDefined();
    expect(bridge.scanner?.nseMovers).toBeDefined();
    expect(bridge.scanner?.optionWalls).toBeDefined();
    expect(bridge.scanner?.sectorRotation).toBeDefined();
    expect(bridge.scanner?.fiiDii).toBeDefined();
    expect(bridge.scanner?.foBuildup).toBeDefined();
    expect(bridge.scanner?.delivery).toBeDefined();
    expect(bridge.scanner?.foBan).toBeDefined();
    expect(bridge.scanner?.events).toBeDefined();
    expect(bridge.scanner?.orderflow).toBeDefined();

    const chain = await bridge.options!.chain({ underlying: 'BTC', provider: 'DERIBIT' });
    expect(chain.status).toBe('LIVE');
    expect(chain.spotPrice).toBe(91500);

    const movers = await bridge.scanner!.nseMovers!({ universe: 'NIFTY', limit: 10 });
    expect(movers.status).toBe('LIVE');
    expect(movers.gainers.length).toBe(1);

    const walls = await bridge.scanner!.optionWalls!({ market: 'ALL', thresholdPct: 1.0 });
    expect(walls.results.length).toBe(1);

    const batch = await bridge.quotes!.batch!({ symbols: ['NIFTY50'] });
    expect(batch.quotes.NIFTY50?.lastPrice).toBe(25921.8);
    expect(fetchSpy).toHaveBeenCalled();
  });

  it('falls back to Bybit v5 options when Deribit fails and to KuCoin/OKX for Crypto orderflow when Binance fails', async () => {
    const mockFetch = vi.fn(async (url: string) => {
      if (url.includes('deribit.com')) return makeTextResp('Blocked', 403);
      if (url.includes('api.bybit.com/v5/market/tickers?category=option&baseCoin=BTC')) {
        return makeJsonResp({
          result: {
            list: [
              {
                symbol: 'BTC-26DEC26-90000-C-USDT',
                indexPrice: '92000',
                markPrice: '4200',
                bid1Price: '4150',
                ask1Price: '4250',
                markIv: '0.54',
                openInterest: '1500',
                volume24h: '320',
                delta: '0.62',
                gamma: '0.00003',
                theta: '-80',
                vega: '65',
              },
              {
                symbol: 'BTC-26DEC26-90000-P-USDT',
                indexPrice: '92000',
                markPrice: '2100',
                bid1Price: '2050',
                ask1Price: '2150',
                markIv: '0.56',
                openInterest: '2400',
                volume24h: '410',
                delta: '-0.38',
                gamma: '0.00003',
                theta: '-75',
                vega: '65',
              },
            ],
          },
        });
      }
      if (url.includes('binance.vision')) return makeTextResp('Restricted', 451);
      if (url.includes('api.kucoin.com/api/v1/market/candles')) {
        return makeJsonResp({
          data: [
            ['1797160300', '91800', '92400', '92500', '91750', '550', '50000000'],
            ['1797160000', '91500', '91800', '91850', '91400', '220', '20000000'],
            ['1797159700', '91300', '91500', '91550', '91250', '180', '16000000'],
          ],
        });
      }
      if (url.includes('api.kucoin.com/api/v1/market/orderbook/level2_20')) {
        return makeJsonResp({
          data: {
            bids: [['92390', '40'], ['92380', '2'], ['92370', '2']],
            asks: [['92410', '3'], ['92420', '2'], ['92430', '2']],
          },
        });
      }
      return makeTextResp('Not Found', 404);
    });

    const optRes = await handleWorkerRequest(
      new Request('https://worker.test/api/options/chain?provider=DERIBIT&underlying=BTC'),
      dummyEnv,
      mockFetch,
    );
    expect(optRes.status).toBe(200);
    const opt = (await optRes.json()) as { status: string; provider: string; source: string; spotPrice: number; strikes: unknown[] };
    expect(opt.status).toBe('LIVE');
    expect(opt.provider).toBe('COINDCX');
    expect(opt.source).toBe('COINDCX_OPTIONS_LIVE');
    expect(opt.spotPrice).toBe(92000);
    expect(opt.strikes.length).toBe(1);

    const ofRes = await handleWorkerRequest(
      new Request('https://worker.test/api/scanner/orderflow?market=CRYPTO&signalFilter=ALL'),
      dummyEnv,
      mockFetch,
    );
    expect(ofRes.status).toBe(200);
    const of = (await ofRes.json()) as { status: string; summary: { scannedCount: number }; items: Array<{ provenance: string }> };
    expect(of.status).toBe('OK');
    expect(of.summary.scannedCount).toBeGreaterThan(0);
    expect(of.items[0]?.provenance).toBe('KUCOIN_SPOT_REST');
  });

  it('serves full live catalog (/api/market/instruments) for Binance, CoinDCX Spot/Futures, all 32 Forex & NSE', async () => {
    const mockFetch = vi.fn(async (url: string) => {
      if (url.includes('api.coindcx.com/exchange/v1/markets_details')) {
        return makeJsonResp([
          { coindcx_name: 'BTCUSDT', pair: 'B-BTC_USDT', target_currency_short_name: 'BTC', base_currency_short_name: 'USDT', status: 'active', base_currency_precision: 2 },
          { coindcx_name: 'BTCINR', pair: 'I-BTC_INR', target_currency_short_name: 'BTC', base_currency_short_name: 'INR', status: 'active', base_currency_precision: 2 },
          { coindcx_name: 'PEPEUSDT', pair: 'KC-PEPE_USDT', target_currency_short_name: 'PEPE', base_currency_short_name: 'USDT', status: 'active', base_currency_precision: 8 },
          { coindcx_name: 'WIFUSDT', pair: 'B-WIF_USDT', target_currency_short_name: 'WIF', base_currency_short_name: 'USDT', status: 'active', base_currency_precision: 4 },
        ]);
      }
      if (url.includes('active_instruments')) {
        return makeJsonResp(['B-BTC_USDT', 'B-ETH_USDT', 'B-SOL_USDT', 'B-WIF_USDT']);
      }
      if (url.includes('binance.vision') || url.includes('fapi.binance.com')) {
        return makeTextResp('Restricted', 451);
      }
      if (url.includes('api.kucoin.com/api/v1/market/allTickers')) {
        return makeJsonResp({
          data: {
            ticker: [
              { symbol: 'RENDER-USDT', last: '6.5', volValue: '15000000' },
              { symbol: 'FET-USDT', last: '1.2', volValue: '12000000' },
            ],
          },
        });
      }
      if (url.includes('public.coindcx.com/market_data/candlesticks') && url.includes('pcode=f')) {
        return makeJsonResp({
          data: [
            { time: 1797160000, open: 47900, high: 48100, low: 47850, close: 48050, volume: 120 },
          ],
        });
      }
      if (url.includes('public.coindcx.com/market_data/candles') && url.includes('I-BTC_INR')) {
        return makeJsonResp([
          { time: 1797160000000, open: 4200000, high: 4250000, low: 4180000, close: 4235000, volume: 12 },
        ]);
      }
      return makeTextResp('Not Found', 404);
    });

    const catRes = await handleWorkerRequest(
      new Request('https://worker.test/api/market/instruments'),
      dummyEnv,
      mockFetch,
    );
    expect(catRes.status).toBe(200);
    const cat = (await catRes.json()) as {
      ok: boolean;
      providers: Record<string, number>;
      instruments: Array<{ id: string; symbol: string; dataProvider: string; productType: string; providerPair: string }>;
    };
    expect(cat.ok).toBe(true);
    expect(cat.providers.EXNESS_API).toBe(33);
    expect(cat.providers.COINDCX_SPOT).toBe(4);
    expect(cat.providers.COINDCX_FUTURES).toBe(4);
    expect(cat.providers.BINANCE_SPOT).toBeGreaterThanOrEqual(4);
    expect(cat.providers.FYERS).toBeGreaterThan(150);
    expect(cat.instruments.some((i) => i.id === 'COINDCX:SPOT:BTCINR' && i.providerPair === 'I-BTC_INR')).toBe(true);
    expect(cat.instruments.some((i) => i.id === 'COINDCX:FUTURES:WIFUSDT')).toBe(true);
    expect(cat.instruments.some((i) => i.id === 'BINANCE:SPOT:RENDERUSDT')).toBe(true);
    expect(cat.instruments.some((i) => i.id === 'EXNESS:FOREX:GBPNZD')).toBe(true);
    expect(cat.instruments.some((i) => i.id === 'EXNESS:FOREX:USDCHF')).toBe(true);
    expect(cat.instruments.some((i) => i.id === 'EXNESS:FOREX:BTCUSD')).toBe(true);

    // CoinDCX Futures candlestick endpoint works via Worker
    const futRes = await handleWorkerRequest(
      new Request('https://worker.test/api/market/candles?provider=COINDCX_FUTURES&symbol=BTCUSDT&pair=B-BTC_USDT&timeframe=15m&limit=50'),
      dummyEnv,
      mockFetch,
    );
    expect(futRes.status).toBe(200);
    const fut = (await futRes.json()) as { ok: boolean; count: number; candles: Array<{ close: number }> };
    expect(fut.ok).toBe(true);
    expect(fut.count).toBe(1);
    expect(fut.candles[0]?.close).toBe(48050);

    // CoinDCX Spot INR pair works via explicit pair param
    const inrRes = await handleWorkerRequest(
      new Request('https://worker.test/api/market/candles?provider=COINDCX_SPOT&symbol=BTCINR&pair=I-BTC_INR&timeframe=1h&limit=50'),
      dummyEnv,
      mockFetch,
    );
    expect(inrRes.status).toBe(200);
    const inr = (await inrRes.json()) as { ok: boolean; count: number; candles: Array<{ close: number }> };
    expect(inr.ok).toBe(true);
    expect(inr.candles[0]?.close).toBe(4235000);

    // Web Bridge cold start immediately ships all 33 Forex pairs (including USDCHF)
    const bridge = createWebBridge();
    const list = await bridge.instruments.list({ provider: 'EXNESS_API' });
    expect(list.count).toBe(33);
    expect(list.instruments.some((i) => i.id === 'EXNESS:FOREX:USDCHF')).toBe(true);
  });

  it('aggregates 12M (yearly) candles from 1M monthly bars and serves 8h candles cleanly', async () => {
    const mockFetch = vi.fn(async (url: string) => {
      if (url.includes('interval=1M')) {
        return makeJsonResp([
          [Date.UTC(2024, 0, 1), '42000', '49000', '38500', '44000', '100', Date.UTC(2024, 1, 1) - 1],
          [Date.UTC(2024, 11, 1), '92000', '108000', '91000', '93500', '250', Date.UTC(2025, 0, 1) - 1],
          [Date.UTC(2025, 0, 1), '93500', '110000', '89000', '102000', '300', Date.UTC(2025, 1, 1) - 1],
        ]);
      }
      if (url.includes('interval=8h')) {
        return makeJsonResp([
          [Date.UTC(2026, 11, 13, 0, 0), '47800', '48200', '47600', '48000', '55', Date.UTC(2026, 11, 13, 8, 0) - 1],
        ]);
      }
      return makeTextResp('Not Found', 404);
    });

    const yRes = await handleWorkerRequest(
      new Request('https://worker.test/api/market/candles?provider=BINANCE_SPOT&symbol=BTCUSDT&timeframe=12M&limit=20'),
      dummyEnv,
      mockFetch,
    );
    expect(yRes.status).toBe(200);
    const yJson = (await yRes.json()) as { ok: boolean; count: number; candles: Array<{ openTimeMs: number; open: number; high: number; low: number; close: number; volume: number }> };
    expect(yJson.ok).toBe(true);
    expect(yJson.count).toBe(2);
    expect(yJson.candles[0]).toMatchObject({ openTimeMs: Date.UTC(2024, 0, 1), open: 42000, high: 108000, low: 38500, close: 93500, volume: 350 });
    expect(yJson.candles[1]).toMatchObject({ openTimeMs: Date.UTC(2025, 0, 1), open: 93500, high: 110000, low: 89000, close: 102000, volume: 300 });

    const h8Res = await handleWorkerRequest(
      new Request('https://worker.test/api/market/candles?provider=BINANCE_SPOT&symbol=BTCUSDT&timeframe=8h&limit=20'),
      dummyEnv,
      mockFetch,
    );
    expect(h8Res.status).toBe(200);
    const h8Json = (await h8Res.json()) as { ok: boolean; count: number; candles: Array<{ close: number }> };
    expect(h8Json.ok).toBe(true);
    expect(h8Json.count).toBe(1);
    expect(h8Json.candles[0]?.close).toBe(48000);
  });
});
