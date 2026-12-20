import { describe, expect, it, vi } from 'vitest';
import {
  OptionChainService,
  computeBlackScholesGreeks,
  computeChainAnalytics,
  computeMaxPainStrike,
  solveImpliedVolatilityPct,
} from '../../electron/feeds/option-chain-service';

function mockJsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  const hdrs = new Headers({ 'content-type': 'application/json', ...headers });
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: hdrs,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

describe('OptionChainService — NSE/FYERS, Deribit, CoinDCX & Math Accuracy', () => {
  it('satisfies Black-Scholes put-call parity, Greeks bounds, and recovers exact IV via solver', () => {
    const spot = 25000;
    const strike = 25000;
    const dte = 30;
    const ivPct = 18.5;
    const r = 0.065;

    const call = computeBlackScholesGreeks(spot, strike, dte, ivPct, true, r);
    const put = computeBlackScholesGreeks(spot, strike, dte, ivPct, false, r);

    // Put-Call Parity: C - P = S - K * exp(-rT)
    const T = dte / 365;
    const parityRhs = spot - strike * Math.exp(-r * T);
    expect(Math.abs((call.price - put.price) - parityRhs)).toBeLessThan(0.5);

    // ATM Call Delta ~ 0.50..0.60, Put Delta = Call Delta - 1
    expect(call.delta).toBeGreaterThan(0.5);
    expect(call.delta).toBeLessThan(0.6);
    expect(Math.abs(call.delta - put.delta - 1)).toBeLessThan(0.002);
    expect(call.gamma).toBeGreaterThan(0);
    expect(Math.abs(call.gamma - put.gamma)).toBeLessThan(0.0001);
    expect(call.vega).toBeGreaterThan(0);
    expect(call.theta).toBeLessThan(0);

    // IV solver recovers exact 18.5% from call & put model prices
    const solvedCallIv = solveImpliedVolatilityPct(call.price, spot, strike, dte, true, r);
    const solvedPutIv = solveImpliedVolatilityPct(put.price, spot, strike, dte, false, r);
    expect(Math.abs(solvedCallIv - ivPct)).toBeLessThan(0.15);
    expect(Math.abs(solvedPutIv - ivPct)).toBeLessThan(0.15);
  });

  it('computes exact Max Pain, PCR, OI Walls, and GEX Gamma Flip', () => {
    // 3 strikes: 24900, 25000, 25100
    // Test payout at 24900: Put@25000 (100*500) + Put@25100 (200*100) = 70,000
    // Test payout at 25000: Call@24900 (100*100) + Put@25100 (100*100) = 20,000 -> MIN!
    // Test payout at 25100: Call@24900 (200*100) + Call@25000 (100*400) = 60,000
    const mp = computeMaxPainStrike(
      [
        { strike: 24900, callOi: 100, putOi: 50 },
        { strike: 25000, callOi: 400, putOi: 500 },
        { strike: 25100, callOi: 300, putOi: 100 },
      ],
      25010,
    );
    expect(mp).toBe(25000);

    const rows = [
      {
        strike: 24900,
        isAtm: false,
        distanceFromSpotPct: -0.4,
        call: { oi: 100, gamma: 0.0002 } as any,
        put: { oi: 800, gamma: 0.0002 } as any,
      },
      {
        strike: 25000,
        isAtm: true,
        distanceFromSpotPct: 0,
        call: { oi: 400, gamma: 0.0004 } as any,
        put: { oi: 400, gamma: 0.0004 } as any,
      },
      {
        strike: 25100,
        isAtm: false,
        distanceFromSpotPct: 0.4,
        call: { oi: 900, gamma: 0.0002 } as any,
        put: { oi: 100, gamma: 0.0002 } as any,
      },
    ];
    const analytics = computeChainAnalytics(rows, 25000, 75);
    expect(analytics.totalCallOi).toBe(1400);
    expect(analytics.totalPutOi).toBe(1300);
    expect(analytics.pcrRatio).toBe(0.93);
    expect(analytics.callOiWallStrike).toBe(25100);
    expect(analytics.putOiWallStrike).toBe(24900);
    expect(analytics.callGexWallStrike).toBe(25100);
    expect(analytics.putGexWallStrike).toBe(24900);
    expect(analytics.gammaFlipStrike).toBeGreaterThanOrEqual(24900);
    expect(analytics.gammaFlipStrike).toBeLessThanOrEqual(25100);
  });

  it('fetches authenticated FYERS v3 option chain first when credentials exist', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('api-t1.fyers.in/data/options-chain-v3')) {
        return mockJsonResponse({
          s: 'ok',
          code: 200,
          data: {
            callOi: 1000,
            putOi: 1200,
            expiryData: [{ date: '29-12-2026', expiry: 1798531200, expiry_flag: 'M' }],
            optionsChain: [
              { symbol: 'NSE:NIFTY50-INDEX', option_type: '', strike_price: -1, ltp: 25500, ltpchp: 0.45 },
              { symbol: 'NSE:NIFTY26DEC25500CE', option_type: 'CE', strike_price: 25500, ltp: 280, bid: 279.5, ask: 280.5, oi: 600, oich: 50, volume: 2000 },
              { symbol: 'NSE:NIFTY26DEC25500PE', option_type: 'PE', strike_price: 25500, ltp: 220, bid: 219.5, ask: 220.5, oi: 750, oich: 80, volume: 1800 },
            ],
          },
        });
      }
      return mockJsonResponse({}, 404);
    });

    const svc = new OptionChainService({
      fetchFn: fetchMock as any,
      getFyersCredentials: () => ({ appId: 'APP123-100', accessToken: 'TOKEN_XYZ' }),
    });

    const snap = await svc.getOptionChain({ underlying: 'NIFTY', provider: 'FYERS' });
    expect(snap.status).toBe('LIVE');
    expect(snap.source).toBe('FYERS_V3_OPTIONS_API');
    expect(snap.spotPrice).toBe(25500);
    expect(snap.spotChange24hPct).toBe(0.45);
    expect(snap.strikes).toHaveLength(1);
    expect(snap.strikes[0].call.bid).toBe(279.5);
    expect(snap.strikes[0].call.ask).toBe(280.5);
    expect(snap.strikes[0].call.iv).toBeGreaterThan(0);
    expect(snap.pcrRatio).toBe(1.25);
    expect(snap.contractMultiplier).toBe(1);
  });

  it('fetches zero-auth NSE India v3 option chain when FYERS is not logged in', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/option-chain')) {
        return mockJsonResponse('ok', 200, { 'set-cookie': 'nsit=abc123; Path=/' });
      }
      if (url.includes('option-chain-contract-info')) {
        return mockJsonResponse({ expiryDates: ['08-Dec-2026', '15-Dec-2026'] });
      }
      if (url.includes('option-chain-v3')) {
        return mockJsonResponse({
          records: {
            underlyingValue: 25525,
            data: [
              {
                strikePrice: 25500,
                CE: { identifier: 'OPTIDXNIFTY08-12-2026CE25500.00', lastPrice: 210, buyPrice1: 209.5, sellPrice1: 210.5, impliedVolatility: 16.2, openInterest: 10000, changeinOpenInterest: 1200, totalTradedVolume: 45000 },
                PE: { identifier: 'OPTIDXNIFTY08-12-2026PE25500.00', lastPrice: 185, buyPrice1: 184.5, sellPrice1: 185.5, impliedVolatility: 15.8, openInterest: 14000, changeinOpenInterest: 2100, totalTradedVolume: 51000 },
              },
            ],
          },
        });
      }
      return mockJsonResponse({}, 404);
    });

    const svc = new OptionChainService({ fetchFn: fetchMock as any });
    const snap = await svc.getOptionChain({ underlying: 'NIFTY', provider: 'NSE' });

    expect(snap.status).toBe('LIVE');
    expect(snap.source).toBe('NSE_INDIA_V3_LIVE');
    expect(snap.spotPrice).toBe(25525);
    expect(snap.selectedExpiry).toBe('08-Dec-2026');
    expect(snap.availableExpiries).toEqual(['08-Dec-2026', '15-Dec-2026']);
    expect(snap.strikes[0].call.iv).toBe(16.2);
    expect(snap.strikes[0].call.bid).toBe(209.5);
    expect(snap.pcrRatio).toBe(1.4);
  });

  it('fetches CoinDCX crypto options BTC (inverse USD conversion) and SOL (USDC-linear) with single-flight dedup', async () => {
    let optionsFeedCalls = 0;
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('currency=BTC')) {
        optionsFeedCalls += 1;
        return mockJsonResponse({
          result: [
            { instrument_name: 'BTC-26DEC26-60000-C', underlying_price: 60000, estimated_delivery_price: 60000, bid_price: 0.05, ask_price: 0.052, mark_price: 0.051, mark_iv: 54.2, open_interest: 120, volume: 45 },
            { instrument_name: 'BTC-26DEC26-60000-P', underlying_price: 60000, estimated_delivery_price: 60000, bid_price: 0.048, ask_price: 0.05, mark_price: 0.049, mark_iv: 55.1, open_interest: 180, volume: 60 },
          ],
        });
      }
      if (url.includes('currency=USDC')) {
        optionsFeedCalls += 1;
        return mockJsonResponse({
          result: [
            { instrument_name: 'SOL_USDC-26DEC26-140-C', underlying_price: 142, estimated_delivery_price: 142, bid_price: 8.5, ask_price: 9.0, mark_price: 8.75, mark_iv: 72.0, open_interest: 500, volume: 80 },
            { instrument_name: 'SOL_USDC-26DEC26-140-P', underlying_price: 142, estimated_delivery_price: 142, bid_price: 6.5, ask_price: 7.0, mark_price: 6.75, mark_iv: 71.0, open_interest: 600, volume: 90 },
          ],
        });
      }
      return mockJsonResponse({ result: [] });
    });

    const svc = new OptionChainService({ fetchFn: fetchMock as any, cacheTtlMs: 5000 });

    // Fire 5 concurrent BTC requests -> MUST coalesce into exactly 1 options-feed network call!
    const [btc1, btc2, btc3, btc4, btc5] = await Promise.all([
      svc.getOptionChain({ underlying: 'BTC', provider: 'COINDCX' }),
      svc.getOptionChain({ underlying: 'BTC', provider: 'COINDCX' }),
      svc.getOptionChain({ underlying: 'BTC', provider: 'COINDCX' }),
      svc.getOptionChain({ underlying: 'BTC', provider: 'COINDCX' }),
      svc.getOptionChain({ underlying: 'BTC', provider: 'COINDCX' }),
    ]);

    expect(optionsFeedCalls).toBe(1);
    expect(btc1.provider).toBe('COINDCX');
    expect(btc1.exchange).toBe('COINDCX');
    expect(btc1.spotPrice).toBe(60000);
    expect(btc1.strikes[0].call.bid).toBe(3000); // 0.05 BTC * $60,000
    expect(btc1.strikes[0].call.ask).toBe(3120); // 0.052 BTC * $60,000
    expect(btc1.pcrRatio).toBe(1.5);
    expect(btc5.spotPrice).toBe(btc2.spotPrice);
    expect(btc3.pcrRatio).toBe(btc4.pcrRatio);

    // SOL routes automatically to currency=USDC linear quotes (NOT multiplied by spot!)
    const sol = await svc.getOptionChain({ underlying: 'SOL', provider: 'COINDCX' });
    expect(sol.status).toBe('LIVE');
    expect(sol.provider).toBe('COINDCX');
    expect(sol.quoteCurrency).toBe('USDC');
    expect(sol.strikes[0].call.bid).toBe(8.5);
    expect(sol.strikes[0].call.ask).toBe(9.0);
    expect(sol.pcrRatio).toBe(1.2);
  });

  it('fetches CoinDCX live underlying spot + 24h change paired with live crypto option strikes', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('public.coindcx.com')) {
        return mockJsonResponse({
          prices: {
            'B-BTC_USDT': { ls: '60125.5', mp: '60120.0', pc: '2.35' },
          },
        });
      }
      if (url.includes('deribit.com')) {
        return mockJsonResponse({
          result: [
            { instrument_name: 'BTC-26DEC26-60000-C', underlying_price: 60100, estimated_delivery_price: 60100, bid_price: 0.05, ask_price: 0.052, mark_price: 0.051, mark_iv: 52.0, open_interest: 200, volume: 40 },
            { instrument_name: 'BTC-26DEC26-60000-P', underlying_price: 60100, estimated_delivery_price: 60100, bid_price: 0.045, ask_price: 0.047, mark_price: 0.046, mark_iv: 53.0, open_interest: 240, volume: 55 },
          ],
        });
      }
      return mockJsonResponse({}, 404);
    });

    const svc = new OptionChainService({ fetchFn: fetchMock as any });
    const cdx = await svc.getOptionChain({ underlying: 'BTC', provider: 'COINDCX' });

    expect(cdx.status).toBe('LIVE');
    expect(cdx.provider).toBe('COINDCX');
    expect(cdx.exchange).toBe('COINDCX');
    expect(cdx.spotPrice).toBe(60125.5);
    expect(cdx.spotChange24hPct).toBe(2.35);
    expect(cdx.pcrRatio).toBe(1.2);
    expect(cdx.strikes).toHaveLength(1);
  });
});
