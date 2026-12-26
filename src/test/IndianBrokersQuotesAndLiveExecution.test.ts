import { describe, expect, it, vi } from 'vitest';
import { handleWorkerRequest } from '../../cloudflare/worker/src/index';
import { signJwt } from '../../cloudflare/worker/src/auth';
import {
  buildBrokerDirectLoginUrl,
  connectUserBroker,
  fetchPersonalBrokerNseBulkQuotes,
  fetchPersonalBrokerNseQuote,
} from '../../cloudflare/worker/src/userBrokers';
import type { D1DatabaseLike, WorkerEnv } from '../../cloudflare/worker/src/types';
import {
  cancelIndianBrokerOrder,
  fetchIndianBrokerOrders,
  fetchIndianBrokerPositions,
  modifyIndianBrokerOrder,
  placeIndianBrokerOrder,
} from '../services/userBrokerClient';

function createBrokerMockDb() {
  const brokerStore = new Map<string, Record<string, unknown>>();
  const rateLimits = new Map<string, { attempts: number; window_start_ms: number; blocked_until_ms: number }>();

  const db: D1DatabaseLike = {
    prepare(query: string) {
      let bound: unknown[] = [];
      const stmt: ReturnType<D1DatabaseLike['prepare']> = {
        bind(...values: unknown[]) {
          bound = values;
          return stmt;
        },
        async first<T>() {
          if (query.includes('FROM security_rate_limits')) {
            return (rateLimits.get(String(bound[0])) as T | undefined) ?? null;
          }
          if (query.includes('SELECT broker_id FROM user_broker_connections') && query.includes('is_primary = 1')) {
            for (const row of brokerStore.values()) {
              if (row.user_id === bound[0] && row.is_primary === 1) {
                return { broker_id: row.broker_id } as T;
              }
            }
          }
          if (query.includes('SELECT broker_id, encrypted_payload') && query.includes('broker_id = ?')) {
            const hit = brokerStore.get(`${bound[0]}:${bound[1]}`);
            return hit && hit.status === 'connected' ? (hit as T) : null;
          }
          if (query.includes('SELECT broker_id, encrypted_payload') && query.includes('FROM user_broker_connections')) {
            const rows = Array.from(brokerStore.values())
              .filter((r) => r.user_id === bound[0] && r.status === 'connected')
              .sort(
                (a, b) =>
                  Number(b.is_primary || 0) - Number(a.is_primary || 0) ||
                  Number(b.updated_at_ms || 0) - Number(a.updated_at_ms || 0),
              );
            return (rows[0] as T | undefined) ?? null;
          }
          return null as T | null;
        },
        async all<T>() {
          if (query.includes('FROM user_broker_connections')) {
            const rows = Array.from(brokerStore.values()).filter((r) => r.user_id === bound[0]);
            return { results: rows as T[], success: true };
          }
          return { results: [] as T[], success: true };
        },
        async run() {
          if (query.includes('INSERT INTO user_broker_connections')) {
            const [userId, brokerId, verified, isPrimary, connectMode, clientLabel, encPayload, connectedAt, updatedAt] =
              bound;
            brokerStore.set(`${userId}:${brokerId}`, {
              user_id: userId,
              broker_id: brokerId,
              status: 'connected',
              verified,
              is_primary: isPrimary,
              connect_mode: connectMode,
              client_label: clientLabel,
              encrypted_payload: encPayload,
              connected_at_ms: connectedAt,
              updated_at_ms: updatedAt,
            });
          }
          if (query.includes('UPDATE user_broker_connections SET is_primary = 0 WHERE user_id = ?')) {
            for (const row of brokerStore.values()) {
              if (row.user_id === bound[0]) row.is_primary = 0;
            }
          }
          if (query.includes('UPDATE user_broker_connections SET is_primary = 1')) {
            const hit = brokerStore.get(`${bound[1]}:${bound[2]}`);
            if (hit) {
              hit.is_primary = 1;
              hit.updated_at_ms = bound[0];
            }
          }
          return { success: true };
        },
      };
      return stmt;
    },
    async batch(stmts: Array<{ run: () => Promise<unknown> }>) {
      for (const s of stmts) {
        await s.run();
      }
      return [];
    },
  };

  return { db, brokerStore };
}

describe('Bucket 2: All 8 Indian Brokers Verification/Quotes + Dhan/Zerodha/Upstox Live Order Execution', () => {
  it('enforces real API verification for Groww, 5paisa & Sahi and blocks untrusted OAuth redirectUris', async () => {
    const { db } = createBrokerMockDb();
    const env: WorkerEnv = { DB: db, JWT_SECRET: 'bucket2-test-secret' };

    // Redirect URI hijack guard
    const evilRedirect = buildBrokerDirectLoginUrl(
      'zerodha',
      { apiKey: 'kite_k', redirectUri: 'https://evil.attacker.tld/steal' },
      'https://edge.test',
    );
    expect(evilRedirect.ok).toBe(false);

    const safeRedirect = buildBrokerDirectLoginUrl(
      'zerodha',
      { apiKey: 'kite_k', redirectUri: 'http://127.0.0.1:41937/callback/zerodha' },
      'https://edge.test',
    );
    expect(safeRedirect.ok).toBe(true);

    // Reject forged Groww / 5paisa / Sahi tokens when upstream API returns 401 (no length-only fake verify!)
    const failFetch = vi.fn(async () => new Response(JSON.stringify({ message: 'Invalid token' }), { status: 401 }));
    const badGroww = await connectUserBroker(
      env,
      'u_verify',
      { brokerId: 'groww', mode: 'manual', credentials: { apiKey: 'gk_123', accessToken: 'fake_long_token_1234567890' } },
      'https://edge.test',
      failFetch,
    );
    expect(badGroww.status).toBe(400);
    expect(badGroww.body.ok).toBe(false);

    const bad5p = await connectUserBroker(
      env,
      'u_verify',
      { brokerId: 'fivepaisa', mode: 'manual', credentials: { clientCode: '501234', accessToken: 'fake_long_token_1234567890' } },
      'https://edge.test',
      failFetch,
    );
    expect(bad5p.status).toBe(400);

    const badSahi = await connectUserBroker(
      env,
      'u_verify',
      { brokerId: 'sahi', mode: 'manual', credentials: { clientId: 'SH12345', accessToken: 'fake_long_token_1234567890' } },
      'https://edge.test',
      failFetch,
    );
    expect(badSahi.status).toBe(400);

    // Succeed when real upstream APIs confirm profile/margin
    const okFetch = vi.fn(async (url: string) => {
      if (url.includes('api.groww.in/v1/user/detail')) {
        return new Response(JSON.stringify({ status: 'SUCCESS', payload: { ucc: 'GRW9981' } }), { status: 200 });
      }
      if (url.includes('Openapi.5paisa.com/VendorsAPI/Service1.svc/V4/Margin')) {
        return new Response(JSON.stringify({ body: { Status: 0, Message: 'Success' } }), { status: 200 });
      }
      if (url.includes('api.sahi.com/v1/profile')) {
        return new Response(JSON.stringify({ status: 'ok', data: { client_id: 'SH99001' } }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });

    const okGroww = await connectUserBroker(
      env,
      'u_verify',
      { brokerId: 'groww', mode: 'manual', credentials: { apiKey: 'gk_123', accessToken: 'real_groww_tok_123456' } },
      'https://edge.test',
      okFetch,
    );
    expect(okGroww.status).toBe(200);
    expect(okGroww.body.verified).toBe(true);

    const ok5p = await connectUserBroker(
      env,
      'u_verify',
      { brokerId: 'fivepaisa', mode: 'manual', credentials: { clientCode: '501234', accessToken: 'real_5p_tok_12345678' } },
      'https://edge.test',
      okFetch,
    );
    expect(ok5p.status).toBe(200);
    expect(ok5p.body.verified).toBe(true);

    const okSahi = await connectUserBroker(
      env,
      'u_verify',
      { brokerId: 'sahi', mode: 'manual', credentials: { clientId: 'SH99001', accessToken: 'real_sahi_tok_123456' } },
      'https://edge.test',
      okFetch,
    );
    expect(okSahi.status).toBe(200);
    expect(okSahi.body.verified).toBe(true);
  });

  it('routes personal NSE live quotes through Dhan, Samco, Groww, 5paisa, Sahi & bulk quotes through Dhan and Upstox', async () => {
    const envSecret = 'bucket2-quote-secret';
    const mockFetch = vi.fn(async (url: string) => {
      if (url.includes('api.dhan.co/v2/profile')) return new Response(JSON.stringify({ dhanClientId: '110055' }), { status: 200 });
      if (url.includes('api.dhan.co/v2/marketfeed/quote')) {
        return new Response(
          JSON.stringify({
            status: 'success',
            data: {
              IDX_I: { '13': { last_price: 24910.5, ohlc: { close: 24800 }, depth: { buy: [{ price: 24910 }], sell: [{ price: 24911 }] } } },
              NSE_EQ: { '2885': { last_price: 2945.25, ohlc: { close: 2920 } } },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('api.stocknote.com/login')) return new Response(JSON.stringify({ sessionToken: 'samco_tok' }), { status: 200 });
      if (url.includes('api.stocknote.com/quote/getQuote')) {
        return new Response(JSON.stringify({ lastTradedPrice: '2955.40', previousClose: '2930.00' }), { status: 200 });
      }
      if (url.includes('api.groww.in/v1/user/detail')) return new Response(JSON.stringify({ status: 'SUCCESS' }), { status: 200 });
      if (url.includes('api.groww.in/v1/live-data/quote')) {
        return new Response(JSON.stringify({ payload: { last_price: 2960.1, day_change_perc: 1.05 } }), { status: 200 });
      }
      if (url.includes('Openapi.5paisa.com/VendorsAPI/Service1.svc/V4/Margin')) return new Response(JSON.stringify({ body: { Status: 0 } }), { status: 200 });
      if (url.includes('Openapi.5paisa.com/VendorsAPI/Service1.svc/V1/MarketFeed')) {
        return new Response(JSON.stringify({ body: { Data: [{ LastRate: 2970.8, PClose: 2940 }] } }), { status: 200 });
      }
      if (url.includes('api.sahi.com/v1/profile')) return new Response(JSON.stringify({ status: 'ok' }), { status: 200 });
      if (url.includes('api.sahi.com/v1/market/quote')) {
        return new Response(JSON.stringify({ data: { ltp: 2980.0, prev_close: 2950.0 } }), { status: 200 });
      }
      if (url.includes('api.upstox.com/v2/user/profile')) return new Response(JSON.stringify({ data: { user_id: 'UP99' } }), { status: 200 });
      if (url.includes('api.upstox.com/v2/market-quote/quotes')) {
        return new Response(
          JSON.stringify({
            data: {
              'NSE_INDEX|Nifty 50': { instrument_token: 'NSE_INDEX|Nifty 50', last_price: 24999.0, ohlc: { close: 24900 } },
            },
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    });

    // Test each broker as isolated user's primary quote provider
    const cases: Array<{
      broker: 'dhan' | 'samco' | 'groww' | 'fivepaisa' | 'sahi';
      creds: Record<string, string>;
      mode: 'oauth' | 'manual';
      symbol: string;
      expectedPrice: number;
    }> = [
      { broker: 'dhan', mode: 'manual', creds: { clientId: '110055', accessToken: 'dhan_tok_123456' }, symbol: 'NIFTY50', expectedPrice: 24910.5 },
      { broker: 'samco', mode: 'oauth', creds: { userId: 'SM11', password: 'pw', yob: '1994' }, symbol: 'RELIANCE', expectedPrice: 2955.4 },
      { broker: 'groww', mode: 'manual', creds: { apiKey: 'gk', accessToken: 'groww_tok_123456' }, symbol: 'RELIANCE', expectedPrice: 2960.1 },
      { broker: 'fivepaisa', mode: 'manual', creds: { clientCode: '501', accessToken: '5p_tok_123456789' }, symbol: 'RELIANCE', expectedPrice: 2970.8 },
      { broker: 'sahi', mode: 'manual', creds: { clientId: 'SH1', accessToken: 'sahi_tok_123456' }, symbol: 'RELIANCE', expectedPrice: 2980.0 },
    ];

    for (const c of cases) {
      const { db } = createBrokerMockDb();
      const env: WorkerEnv = { DB: db, JWT_SECRET: envSecret };
      const conn = await connectUserBroker(env, `u_${c.broker}`, { brokerId: c.broker, mode: c.mode, credentials: c.creds }, 'https://edge.test', mockFetch);
      expect(conn.status).toBe(200);
      const q = await fetchPersonalBrokerNseQuote(env, `u_${c.broker}`, c.symbol, mockFetch);
      expect(q?.ok).toBe(true);
      expect(q?.price).toBe(c.expectedPrice);
      expect(q?.source).toBe(`personal_broker:${c.broker}`);

      if (c.broker === 'dhan') {
        const bulk = await fetchPersonalBrokerNseBulkQuotes(
          env,
          'u_dhan',
          [
            { id: 'FYERS:INDEX:NIFTY50', symbol: 'NIFTY50' },
            { id: 'FYERS:STOCK:RELIANCE', symbol: 'RELIANCE' },
          ],
          mockFetch,
        );
        expect(bulk?.source).toBe('personal_broker:dhan');
        expect(bulk?.tickers['FYERS:INDEX:NIFTY50']?.[0]).toBe(24910.5);
        expect(bulk?.tickers['FYERS:STOCK:RELIANCE']?.[0]).toBe(2945.25);
      }
    }

    // Upstox bulk quotes
    const { db: upDb } = createBrokerMockDb();
    const upEnv: WorkerEnv = { DB: upDb, JWT_SECRET: envSecret };
    await connectUserBroker(upEnv, 'u_upstox', { brokerId: 'upstox', mode: 'manual', credentials: { accessToken: 'upx_tok' } }, 'https://edge.test', mockFetch);
    const upBulk = await fetchPersonalBrokerNseBulkQuotes(upEnv, 'u_upstox', [{ id: 'FYERS:INDEX:NIFTY50', symbol: 'NIFTY50' }], mockFetch);
    expect(upBulk?.source).toBe('personal_broker:upstox');
    expect(upBulk?.tickers['FYERS:INDEX:NIFTY50']?.[0]).toBe(24999);
  });

  it('executes full live Place, Modify, Cancel, Orders & Positions lifecycle via Worker routes and userBrokerClient for Dhan, Zerodha, and Upstox', async () => {
    const { db } = createBrokerMockDb();
    const secret = 'bucket2-live-exec-secret';
    const env: WorkerEnv = { DB: db, JWT_SECRET: secret, JWT_ISSUER: 'insiderview-cloud' };
    const jwt = await signJwt({ sub: 'trader_live_1', email: 'live@test.dev', name: 'Live', iss: 'insiderview-cloud' }, secret);

    const upstreamFetch = vi.fn(async (url: string, init?: RequestInit) => {
      // Profile verifications
      if (url.includes('api.dhan.co/v2/profile')) return new Response(JSON.stringify({ dhanClientId: '110077' }), { status: 200 });
      if (url.includes('api.kite.trade/user/profile')) return new Response(JSON.stringify({ status: 'success', data: { user_id: 'ZK77' } }), { status: 200 });
      if (url.includes('api.upstox.com/v2/user/profile')) return new Response(JSON.stringify({ data: { user_id: 'UP77' } }), { status: 200 });

      // Dhan execution
      if (url === 'https://api.dhan.co/v2/orders' && init?.method === 'POST') {
        const b = JSON.parse(String(init.body));
        expect(b.securityId).toBe('2885');
        return new Response(JSON.stringify({ orderId: 'DH-ORD-1', orderStatus: 'PENDING' }), { status: 200 });
      }
      if (url === 'https://api.dhan.co/v2/orders/DH-ORD-1' && init?.method === 'PUT') {
        return new Response(JSON.stringify({ orderId: 'DH-ORD-1', orderStatus: 'TRANSIT' }), { status: 200 });
      }
      if (url === 'https://api.dhan.co/v2/orders/DH-ORD-1' && init?.method === 'DELETE') {
        return new Response(JSON.stringify({ orderId: 'DH-ORD-1', orderStatus: 'CANCELLED' }), { status: 200 });
      }
      if (url === 'https://api.dhan.co/v2/orders' && init?.method === 'GET') {
        return new Response(JSON.stringify([{ orderId: 'DH-ORD-1', tradingSymbol: 'RELIANCE', transactionType: 'BUY', orderType: 'LIMIT', quantity: 5, filledQty: 0, price: 2900, orderStatus: 'PENDING' }]), { status: 200 });
      }
      if (url === 'https://api.dhan.co/v2/positions') {
        return new Response(JSON.stringify([{ securityId: '2885', tradingSymbol: 'RELIANCE', netQty: 10, costPrice: 2910, unrealizedProfit: 350, productType: 'INTRADAY' }]), { status: 200 });
      }

      // Zerodha Kite execution
      if (url === 'https://api.kite.trade/orders/regular' && init?.method === 'POST') {
        expect(String(init.body)).toContain('tradingsymbol=RELIANCE');
        return new Response(JSON.stringify({ status: 'success', data: { order_id: 'ZK-ORD-2' } }), { status: 200 });
      }
      if (url === 'https://api.kite.trade/orders/regular/ZK-ORD-2' && init?.method === 'PUT') {
        return new Response(JSON.stringify({ status: 'success', data: { order_id: 'ZK-ORD-2' } }), { status: 200 });
      }
      if (url === 'https://api.kite.trade/orders/regular/ZK-ORD-2' && init?.method === 'DELETE') {
        return new Response(JSON.stringify({ status: 'success' }), { status: 200 });
      }
      if (url === 'https://api.kite.trade/orders' && init?.method === 'GET') {
        return new Response(JSON.stringify({ status: 'success', data: [{ order_id: 'ZK-ORD-2', tradingsymbol: 'RELIANCE', transaction_type: 'SELL', order_type: 'LIMIT', quantity: 3, filled_quantity: 0, price: 2990, status: 'OPEN' }] }), { status: 200 });
      }
      if (url === 'https://api.kite.trade/portfolio/positions') {
        return new Response(JSON.stringify({ status: 'success', data: { net: [{ tradingsymbol: 'INFY', quantity: -4, average_price: 1850, last_price: 1840, unrealised: 40, product: 'MIS' }] } }), { status: 200 });
      }

      // Upstox execution
      if (url === 'https://api-hft.upstox.com/v2/order/place' && init?.method === 'POST') {
        return new Response(JSON.stringify({ status: 'success', data: { order_id: 'UP-ORD-3' } }), { status: 200 });
      }
      if (url === 'https://api-hft.upstox.com/v2/order/modify' && init?.method === 'PUT') {
        return new Response(JSON.stringify({ status: 'success', data: { order_id: 'UP-ORD-3' } }), { status: 200 });
      }
      if (url.includes('api-hft.upstox.com/v2/order/cancel') && init?.method === 'DELETE') {
        return new Response(JSON.stringify({ status: 'success' }), { status: 200 });
      }
      if (url === 'https://api.upstox.com/v2/order/retrieve-all') {
        return new Response(JSON.stringify({ status: 'success', data: [{ order_id: 'UP-ORD-3', trading_symbol: 'SBIN', transaction_type: 'BUY', order_type: 'MARKET', quantity: 2, filled_quantity: 2, average_price: 820, status: 'complete' }] }), { status: 200 });
      }
      if (url === 'https://api.upstox.com/v2/portfolio/short-term-positions') {
        return new Response(JSON.stringify({ status: 'success', data: [{ instrument_token: 'NSE_EQ|SBIN', trading_symbol: 'SBIN', quantity: 2, average_price: 820, last_price: 828, unrealised: 16, product: 'I' }] }), { status: 200 });
      }

      return new Response('{}', { status: 404 });
    });

    // Connect all 3 brokers into the user's encrypted vault
    await connectUserBroker(env, 'trader_live_1', { brokerId: 'dhan', mode: 'manual', credentials: { clientId: '110077', accessToken: 'dhan_live_tok' } }, 'https://edge.test', upstreamFetch);
    await connectUserBroker(env, 'trader_live_1', { brokerId: 'zerodha', mode: 'manual', credentials: { apiKey: 'kite_k1', accessToken: 'kite_live_tok' } }, 'https://edge.test', upstreamFetch);
    await connectUserBroker(env, 'trader_live_1', { brokerId: 'upstox', mode: 'manual', credentials: { accessToken: 'upx_live_tok' } }, 'https://edge.test', upstreamFetch);

    // Bridge frontend userBrokerClient directly into Cloudflare Worker handleWorkerRequest
    const workerFetchBridge = ((input: RequestInfo | URL, init?: RequestInit) => {
      return handleWorkerRequest(new Request(String(input), init), env, upstreamFetch as unknown as typeof fetch);
    }) as typeof fetch;

    for (const [brokerId, expectedOrderId] of [
      ['dhan', 'DH-ORD-1'],
      ['zerodha', 'ZK-ORD-2'],
      ['upstox', 'UP-ORD-3'],
    ] as const) {
      const placed = await placeIndianBrokerOrder(
        'https://edge.test',
        jwt,
        { brokerId, symbol: 'RELIANCE', side: 'BUY', orderType: 'LIMIT', qty: 5, price: 2900, product: 'INTRADAY' },
        workerFetchBridge,
      );
      expect(placed.ok).toBe(true);
      expect(placed.orderId).toBe(expectedOrderId);

      const modified = await modifyIndianBrokerOrder(
        'https://edge.test',
        jwt,
        { brokerId, orderId: expectedOrderId, qty: 6, price: 2905, orderType: 'LIMIT' },
        workerFetchBridge,
      );
      expect(modified.ok).toBe(true);

      const orders = await fetchIndianBrokerOrders('https://edge.test', jwt, brokerId, workerFetchBridge);
      expect(orders.ok).toBe(true);
      expect(orders.orders).toHaveLength(1);
      expect(orders.orders[0].orderId).toBe(expectedOrderId);

      const positions = await fetchIndianBrokerPositions('https://edge.test', jwt, brokerId, workerFetchBridge);
      expect(positions.ok).toBe(true);
      expect(positions.positions).toHaveLength(1);
      expect(positions.positions[0].currency).toBe('INR');

      const cancelled = await cancelIndianBrokerOrder('https://edge.test', jwt, brokerId, expectedOrderId, workerFetchBridge);
      expect(cancelled.ok).toBe(true);
    }

    // Reject invalid negative qty cleanly
    const invalidRes = await placeIndianBrokerOrder(
      'https://edge.test',
      jwt,
      { brokerId: 'dhan', symbol: 'RELIANCE', side: 'BUY', orderType: 'MARKET', qty: 0 },
      workerFetchBridge,
    );
    expect(invalidRes.ok).toBe(false);
  });
});
