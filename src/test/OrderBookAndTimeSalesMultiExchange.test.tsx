import { describe, it, expect, beforeEach, vi } from 'vitest';
import { matchesOrderflowTarget, normalizeOrderflowProvider } from '../utils/orderflowTarget';
import { CoinDcxRestAdapter } from '../../electron/feeds/coindcx-rest-adapter';
import { FyersRestAdapter } from '../../electron/feeds/fyers-rest-adapter';
import { LiveEventBatcher } from '../../electron/feeds/live-event-batcher';

describe('Multi-Exchange Order Book & Time & Sales Adapters (Binance, CoinDCX, FYERS)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    delete (window as any).insiderview;
  });

  it('prevents cross-exchange and cross-segment BTCUSDT leakage in target matching', () => {
    expect(normalizeOrderflowProvider('COINDCX_FUTURES', 'COINDCX_FUTURES:BTCUSDT')).toBe('COINDCX');
    expect(normalizeOrderflowProvider('BINANCE_FUTURES', 'BINANCE_FUTURES:BTCUSDT')).toBe('BINANCE');
    expect(normalizeOrderflowProvider('FYERS', 'FYERS:STOCK:RELIANCE')).toBe('FYERS');

    // CoinDCX Spot target must reject Binance Spot BTCUSDT and CoinDCX Futures BTCUSDT
    const target = {
      instrumentId: 'COINDCX_SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'COINDCX' as const,
      productType: 'SPOT',
    };

    expect(
      matchesOrderflowTarget(
        {
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE_SPOT',
          productType: 'SPOT',
        },
        target,
      ),
    ).toBe(false);

    expect(
      matchesOrderflowTarget(
        {
          instrumentId: 'COINDCX_FUTURES:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'COINDCX_FUTURES',
          productType: 'FUTURES',
        },
        target,
      ),
    ).toBe(false);

    expect(
      matchesOrderflowTarget(
        {
          instrumentId: 'COINDCX:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'COINDCX',
          productType: 'SPOT',
        },
        target,
      ),
    ).toBe(true);
  });

  it('CoinDcxRestAdapter uses pcode=f for Futures trades and v3 orderbook for Futures depth', async () => {
    const requestedUrls: string[] = [];
    const mockFetch = vi.fn(async (url: string) => {
      requestedUrls.push(url);
      if (url.includes('/market_data/v3/orderbook/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ts: 1_760_000_000_000,
            vs: 55,
            bids: { '89100.5': '2.4', '89099.0': '1.6' },
            asks: { '89101.0': '1.2', '89102.5': '3.0' },
          }),
        } as unknown as Response;
      }
      if (url.includes('/market_data/trade_history')) {
        return {
          ok: true,
          status: 200,
          json: async () => [
            { p: 89101.0, q: 0.5, T: 1_760_000_001_000, m: false },
            { p: 89100.5, q: 0.3, T: 1_760_000_000_500, m: true },
          ],
        } as unknown as Response;
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const adapter = new CoinDcxRestAdapter({ fetchFn: mockFetch as unknown as typeof fetch });

    const book = await adapter.fetchOrderBook({
      instrumentId: 'COINDCX_FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      depth: 50,
    });
    expect(book.status).toBe('SYNCHRONIZED');
    expect(book.provider).toBe('COINDCX_FUTURES');
    expect(book.bestBid).toBe(89100.5);
    expect(book.bestAsk).toBe(89101.0);
    expect(requestedUrls.some((u) => u.includes('/market_data/v3/orderbook/B-BTC_USDT-futures/50'))).toBe(true);

    const trades = await adapter.fetchRecentTrades({
      instrumentId: 'COINDCX_FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      limit: 10,
    });
    expect(trades).toHaveLength(2);
    expect(trades[0].side).toBe('SELL');
    expect(trades[1].side).toBe('BUY');
    expect(requestedUrls.some((u) => u.includes('market_data/trade_history?pair=B-BTC_USDT&pcode=f&limit=10'))).toBe(true);
  });

  it('FyersRestAdapter builds 5-level DOM and Lee-Ready Quote-Rule Time & Sales ticks when authenticated', async () => {
    let callNum = 0;
    const mockFetch = vi.fn(async (url: string) => {
      if (!url.includes('/data/depth')) {
        throw new Error(`Unexpected FYERS URL: ${url}`);
      }
      callNum += 1;
      const isSecond = callNum >= 2;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          s: 'ok',
          d: {
            'NSE:RELIANCE-EQ': {
              ltp: isSecond ? 1280.1 : 1280.0,
              ltq: isSecond ? 75 : 50,
              v: isSecond ? 10075 : 10000,
              ltt: isSecond ? 1_760_000_005 : 1_760_000_001,
              totalbuyqty: 1500,
              totalsellqty: 1800,
              bids: [
                { price: 1280.0, volume: 100, ord: 2 },
                { price: 1279.95, volume: 200, ord: 4 },
              ],
              ask: [
                { price: 1280.1, volume: 120, ord: 3 },
                { price: 1280.15, volume: 240, ord: 5 },
              ],
            },
          },
        }),
      } as unknown as Response;
    });

    const adapter = new FyersRestAdapter({
      fetchFn: mockFetch as unknown as typeof fetch,
      getCredentials: () => ({ appId: 'APP12345-100', accessToken: 'test-token-123' }),
    });

    expect(adapter.hasActiveAuth()).toBe(true);

    // 1. Order book returns real 5-level DOM
    const book = await adapter.fetchOrderBook({
      instrumentId: 'FYERS:STOCK:RELIANCE',
      symbol: 'RELIANCE',
      depth: 50,
    });
    expect(book.status).toBe('SYNCHRONIZED');
    expect(book.bids[0].price).toBe(1280.0);
    expect(book.asks[0].price).toBe(1280.1);

    // 2. First trade read shares the 450ms raw cache and classifies ltp === bestBid as SELL
    const ticks1 = await adapter.fetchRecentTrades({
      instrumentId: 'FYERS:STOCK:RELIANCE',
      symbol: 'RELIANCE',
      limit: 20,
    });
    expect(ticks1).toHaveLength(1);
    expect(ticks1[0].side).toBe('SELL');
    expect(ticks1[0].qty).toBe(50);

    // 3. Expire 450ms cache to trigger second depth snapshot with volume delta +75 at bestAsk -> BUY
    (adapter as any).lastDepthRawCache.clear();
    const ticks2 = await adapter.fetchRecentTrades({
      instrumentId: 'FYERS:STOCK:RELIANCE',
      symbol: 'RELIANCE',
      limit: 20,
    });
    expect(ticks2).toHaveLength(1);
    expect(ticks2[0].side).toBe('BUY');
    expect(ticks2[0].qty).toBe(75);
    expect(ticks2[0].price).toBe(1280.1);

    // 4. Verify LiveEventBatcher preserves FYERS STOCK productType on emitted live_trade_update
    const emitted: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const batcher = new LiveEventBatcher({
      sink: (event) => emitted.push({ type: event.type, payload: event.payload }),
    });
    batcher.pushTradeUpdate(ticks2[0], 'fyers_rest');
    batcher.flushNow();
    expect(emitted).toHaveLength(1);
    expect(emitted[0].type).toBe('live_trade_update');
    expect(emitted[0].payload.productType).toBe('STOCK');
    expect(emitted[0].payload.provider).toBe('FYERS');
  });
});
