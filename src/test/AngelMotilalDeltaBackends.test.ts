import { describe, expect, it, vi } from 'vitest';
import { handleWorkerRequest } from '../../cloudflare/worker/src/index';
import { signJwt } from '../../cloudflare/worker/src/auth';
import {
  connectUserBroker,
  decryptBrokerCredentials,
  fetchPersonalBrokerNseQuote,
} from '../../cloudflare/worker/src/userBrokers';
import { signDeltaV2Request } from '../../cloudflare/worker/src/deltaExchangeTrading';
import type { D1DatabaseLike, WorkerEnv } from '../../cloudflare/worker/src/types';
import {
  cancelIndianBrokerOrder,
  fetchIndianBrokerOrders,
  fetchIndianBrokerPositions,
  modifyIndianBrokerOrder,
  placeIndianBrokerOrder,
} from '../services/userBrokerClient';
import {
  cancelDeltaExchangeOrder,
  connectDeltaExchangeApi,
  disconnectDeltaExchangeApi,
  fetchDeltaBalances,
  fetchDeltaLiveStatus,
  fetchDeltaOrders,
  fetchDeltaPositionsList,
  modifyDeltaExchangeOrder,
  placeDeltaExchangeOrder,
} from '../services/deltaExchangeClient';

function createBucket3MockDb() {
  const brokerStore = new Map<string, Record<string, unknown>>();
  const db: D1DatabaseLike = {
    prepare(query: string) {
      let bound: unknown[] = [];
      const stmt: ReturnType<D1DatabaseLike['prepare']> = {
        bind(...values: unknown[]) {
          bound = values;
          return stmt;
        },
        async first<T>() {
          if (query.includes('SELECT broker_id FROM user_broker_connections') && query.includes('is_primary = 1')) {
            for (const row of brokerStore.values()) {
              if (row.user_id === bound[0] && row.is_primary === 1) {
                return { broker_id: row.broker_id } as T;
              }
            }
          }
          if (query.includes('FROM user_broker_connections') && query.includes('broker_id = ?')) {
            const hit = brokerStore.get(`${bound[0]}:${bound[1]}`);
            return hit ? (hit as T) : null;
          }
          if (query.includes('FROM user_broker_connections') && query.includes("NOT IN ('coindcx_live', 'delta_live')")) {
            const rows = Array.from(brokerStore.values())
              .filter(
                (r) =>
                  r.user_id === bound[0] &&
                  r.status === 'connected' &&
                  r.broker_id !== 'coindcx_live' &&
                  r.broker_id !== 'delta_live',
              )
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
            const isDelta = query.includes('VALUES (?, ?, \'connected\', 1, 0, \'manual\'');
            if (isDelta) {
              const [userId, brokerId, clientLabel, encPayload, connectedAt, updatedAt] = bound;
              brokerStore.set(`${userId}:${brokerId}`, {
                user_id: userId,
                broker_id: brokerId,
                status: 'connected',
                verified: 1,
                is_primary: 0,
                connect_mode: 'manual',
                client_label: clientLabel,
                encrypted_payload: encPayload,
                connected_at_ms: connectedAt,
                updated_at_ms: updatedAt,
              });
            } else {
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
          }
          if (query.includes('DELETE FROM user_broker_connections WHERE user_id = ? AND broker_id = ?')) {
            brokerStore.delete(`${bound[0]}:${bound[1]}`);
          }
          return { success: true };
        },
      };
      return stmt;
    },
    async batch(stmts: Array<{ run: () => Promise<unknown> }>) {
      for (const s of stmts) await s.run();
      return [];
    },
  };
  return { db, brokerStore };
}

describe('Bucket 3: Angel One SmartAPI, Motilal Oswal MOFSL & Delta Exchange India v2 Backends', () => {
  it('connects Angel One SmartAPI & Motilal Oswal without persisting passwords/TOTP, routes personal NSE quotes, and executes live orders', async () => {
    const { db, brokerStore } = createBucket3MockDb();
    const secret = 'bucket3-indian-secret';
    const env: WorkerEnv = { DB: db, JWT_SECRET: secret, JWT_ISSUER: 'insiderview-cloud' };
    const jwt = await signJwt({ sub: 'u_b3', email: 'b3@test.dev', name: 'B3', iss: 'insiderview-cloud' }, secret);

    const mockFetch = vi.fn(async (url: string, init?: RequestInit) => {
      // Angel One SmartAPI endpoints
      if (url.includes('apiconnect.angelone.in/rest/auth/angelbroking/user/v1/loginByPassword')) {
        return new Response(JSON.stringify({ status: true, data: { jwtToken: 'Bearer angel_live_jwt_999' } }), { status: 200 });
      }
      if (url.includes('apiconnect.angelone.in/rest/secure/angelbroking/market/v1/quote/')) {
        return new Response(
          JSON.stringify({ status: true, data: { fetched: [{ ltp: 2948.5, close: 2920, percentChange: 0.98 }] } }),
          { status: 200 },
        );
      }
      if (url.includes('/order/v1/placeOrder')) {
        return new Response(JSON.stringify({ status: true, data: { orderid: 'ANG-ORD-101' } }), { status: 200 });
      }
      if (url.includes('/order/v1/modifyOrder')) {
        return new Response(JSON.stringify({ status: true, data: { orderid: 'ANG-ORD-101' } }), { status: 200 });
      }
      if (url.includes('/order/v1/cancelOrder')) {
        return new Response(JSON.stringify({ status: true }), { status: 200 });
      }
      if (url.includes('/order/v1/getOrderBook')) {
        return new Response(
          JSON.stringify({
            status: true,
            data: [{ orderid: 'ANG-ORD-101', tradingsymbol: 'RELIANCE-EQ', transactiontype: 'BUY', ordertype: 'LIMIT', quantity: '4', filledshares: '0', price: '2910', orderstatus: 'open' }],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/order/v1/getPosition')) {
        return new Response(
          JSON.stringify({
            status: true,
            data: [{ symboltoken: '2885', tradingsymbol: 'RELIANCE-EQ', netqty: '4', avgnetprice: '2910', ltp: '2948.5', unrealised: '154' }],
          }),
          { status: 200 },
        );
      }

      // Motilal Oswal MOFSL Open API endpoints
      if (url.includes('openapi.motilaloswal.com/rest/login/v3/authdirectapi')) {
        return new Response(JSON.stringify({ status: 'SUCCESS', AuthToken: 'mofsl_live_tok_888' }), { status: 200 });
      }
      if (url.includes('openapi.motilaloswal.com/rest/marketdata/v1/getltpdata')) {
        return new Response(JSON.stringify({ status: 'SUCCESS', data: { ltp: 2952.0, close: 2920 } }), { status: 200 });
      }
      if (url.includes('/rest/trans/v1/placeorder')) {
        return new Response(JSON.stringify({ status: 'SUCCESS', uniqueorderid: 'MO-ORD-202' }), { status: 200 });
      }
      if (url.includes('/rest/trans/v1/modifyorder')) {
        return new Response(JSON.stringify({ status: 'SUCCESS' }), { status: 200 });
      }
      if (url.includes('/rest/trans/v1/cancelorder')) {
        return new Response(JSON.stringify({ status: 'SUCCESS' }), { status: 200 });
      }
      if (url.includes('/rest/book/v2/getorderbook')) {
        return new Response(
          JSON.stringify({
            status: 'SUCCESS',
            data: [{ uniqueorderid: 'MO-ORD-202', symbol: 'RELIANCE', buyorsell: 'SELL', ordertype: 'LIMIT', orderqty: 2, qtytradedtoday: 0, price: 2990, orderstatus: 'Open' }],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/rest/book/v1/getposition')) {
        return new Response(
          JSON.stringify({
            status: 'SUCCESS',
            data: [{ symboltoken: '2885', symbol: 'RELIANCE', buyquantity: 2, sellquantity: 0, actualbuyavgprice: 2920, LTP: 2952, marktomarket: 64 }],
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404, statusText: String(init?.method || 'GET') });
    });

    // 1. Angel One SmartAPI Direct Login — verify MPIN & TOTP are NEVER stored in encrypted vault
    const angConn = await connectUserBroker(
      env,
      'u_b3',
      {
        brokerId: 'angelone',
        mode: 'oauth',
        credentials: { clientId: 'A99881', apiKey: 'ang_priv_key', password: 'MySecretMPIN!', totp: '654321' },
      },
      'https://edge.test',
      mockFetch,
    );
    expect(angConn.status).toBe(200);
    expect(angConn.body.verified).toBe(true);
    const decAng = await decryptBrokerCredentials(env, 'u_b3', String(brokerStore.get('u_b3:angelone')?.encrypted_payload || ''), 'angelone');
    expect(decAng?.accessToken).toBe('angel_live_jwt_999');
    expect(decAng?.password).toBeUndefined();
    expect(decAng?.totp).toBeUndefined();

    // Personal NSE quote via Angel One
    const angQuote = await fetchPersonalBrokerNseQuote(env, 'u_b3', 'RELIANCE', mockFetch);
    expect(angQuote?.ok).toBe(true);
    expect(angQuote?.price).toBe(2948.5);
    expect(angQuote?.source).toBe('personal_broker:angelone');

    // 2. Motilal Oswal MOFSL Direct Login — verify password & 2FA are NEVER stored
    const moConn = await connectUserBroker(
      env,
      'u_b3',
      {
        brokerId: 'motilal',
        mode: 'oauth',
        credentials: { clientId: 'MO5544', apiKey: 'mofsl_api_key', password: 'MofslSecretPassword!', totp: '123456' },
      },
      'https://edge.test',
      mockFetch,
    );
    expect(moConn.status).toBe(200);
    expect(moConn.body.verified).toBe(true);
    const decMo = await decryptBrokerCredentials(env, 'u_b3', String(brokerStore.get('u_b3:motilal')?.encrypted_payload || ''), 'motilal');
    expect(decMo?.accessToken).toBe('mofsl_live_tok_888');
    expect(decMo?.password).toBeUndefined();
    expect(decMo?.totp).toBeUndefined();

    // Separate user with Motilal as primary gets personal NSE quote
    const { db: moDb } = createBucket3MockDb();
    const moEnv: WorkerEnv = { DB: moDb, JWT_SECRET: secret };
    await connectUserBroker(
      moEnv,
      'u_mo',
      { brokerId: 'motilal', mode: 'oauth', credentials: { clientId: 'MO5544', apiKey: 'mofsl_api_key', password: 'pw', totp: '123456' } },
      'https://edge.test',
      mockFetch,
    );
    const moQuote = await fetchPersonalBrokerNseQuote(moEnv, 'u_mo', 'RELIANCE', mockFetch);
    expect(moQuote?.price).toBe(2952.0);
    expect(moQuote?.source).toBe('personal_broker:motilal');

    // 3. Full live Place / Modify / Orders / Positions / Cancel lifecycle through Worker HTTP routes for Angel One & Motilal
    const workerFetchBridge = ((input: RequestInfo | URL, init?: RequestInit) =>
      handleWorkerRequest(new Request(String(input), init), env, mockFetch as unknown as typeof fetch)) as typeof fetch;

    for (const [brokerId, expectedOrderId] of [
      ['angelone', 'ANG-ORD-101'],
      ['motilal', 'MO-ORD-202'],
    ] as const) {
      const placed = await placeIndianBrokerOrder(
        'https://edge.test',
        jwt,
        { brokerId, symbol: 'RELIANCE', side: 'BUY', orderType: 'LIMIT', qty: 4, price: 2910 },
        workerFetchBridge,
      );
      expect(placed.ok).toBe(true);
      expect(placed.orderId).toBe(expectedOrderId);

      expect(
        (await modifyIndianBrokerOrder('https://edge.test', jwt, { brokerId, orderId: expectedOrderId, qty: 5, price: 2915 }, workerFetchBridge)).ok,
      ).toBe(true);
      expect((await fetchIndianBrokerOrders('https://edge.test', jwt, brokerId, workerFetchBridge)).orders).toHaveLength(1);
      expect((await fetchIndianBrokerPositions('https://edge.test', jwt, brokerId, workerFetchBridge)).positions).toHaveLength(1);
      expect((await cancelIndianBrokerOrder('https://edge.test', jwt, brokerId, expectedOrderId, workerFetchBridge)).ok).toBe(true);
    }
  });

  it('signs Delta Exchange India v2 HMAC-SHA256 requests, connects/isolates delta_live vault, and executes full Futures/Options lifecycle', async () => {
    // Deterministic HMAC-SHA256 signature verification
    const sig = await signDeltaV2Request('my_delta_secret', 'GET', '1700000000', '/v2/wallet/balances', '', '');
    expect(sig).toMatch(/^[0-9a-f]{64}$/);

    const { db } = createBucket3MockDb();
    const secret = 'bucket3-delta-secret';
    const env: WorkerEnv = { DB: db, JWT_SECRET: secret, JWT_ISSUER: 'insiderview-cloud' };
    const jwt = await signJwt({ sub: 'u_delta', email: 'delta@test.dev', name: 'DeltaTrader', iss: 'insiderview-cloud' }, secret);

    const deltaUpstreamFetch = vi.fn(async (url: string, init?: RequestInit) => {
      const headers = (init?.headers || {}) as Record<string, string>;
      if (url.startsWith('https://api.india.delta.exchange/v2/wallet/balances')) {
        expect(headers['api-key']).toBe('delta_key_india_1');
        expect(headers.signature).toMatch(/^[0-9a-f]{64}$/);
        expect(headers.timestamp).toMatch(/^\d+$/);
        return new Response(
          JSON.stringify({
            success: true,
            result: [{ asset_symbol: 'USD', balance: '2500.50', available_balance: '2100.00', blocked_margin: '400.50' }],
          }),
          { status: 200 },
        );
      }
      if (url === 'https://api.india.delta.exchange/v2/products/BTCUSD') {
        return new Response(JSON.stringify({ success: true, result: { id: 27, symbol: 'BTCUSD' } }), { status: 200 });
      }
      if (url === 'https://api.india.delta.exchange/v2/orders' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        expect(body.product_id).toBe(27);
        expect(body.bracket_stop_loss_price).toBe('89000');
        expect(body.bracket_take_profit_price).toBe('97000');
        return new Response(JSON.stringify({ success: true, result: { id: 987654, state: 'open' } }), { status: 200 });
      }
      if (url === 'https://api.india.delta.exchange/v2/orders' && init?.method === 'PUT') {
        return new Response(JSON.stringify({ success: true, result: { id: 987654 } }), { status: 200 });
      }
      if (url === 'https://api.india.delta.exchange/v2/orders' && init?.method === 'DELETE') {
        return new Response(JSON.stringify({ success: true, result: { id: 987654, state: 'cancelled' } }), { status: 200 });
      }
      if (url === 'https://api.india.delta.exchange/v2/orders?state=open') {
        return new Response(
          JSON.stringify({
            success: true,
            result: [{ id: 987654, product_id: 27, product_symbol: 'BTCUSD', side: 'buy', order_type: 'limit_order', size: 5, unfilled_size: 5, limit_price: '91500', state: 'open' }],
          }),
          { status: 200 },
        );
      }
      if (url === 'https://api.india.delta.exchange/v2/positions/margined') {
        return new Response(
          JSON.stringify({
            success: true,
            result: [{ product_id: 27, product_symbol: 'BTCUSD', size: 5, entry_price: '91200', mark_price: '92500', unrealized_pnl: '65.0', margin: '450' }],
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    });

    const workerFetchBridge = ((input: RequestInfo | URL, init?: RequestInit) =>
      handleWorkerRequest(new Request(String(input), init), env, deltaUpstreamFetch as unknown as typeof fetch)) as typeof fetch;

    // 1. Connect & verify live balance
    const conn = await connectDeltaExchangeApi(
      'https://edge.test',
      jwt,
      { apiKey: 'delta_key_india_1', apiSecret: 'delta_sec_india_1', environment: 'india', defaultLeverage: 20 },
      workerFetchBridge,
    );
    expect(conn.ok).toBe(true);
    expect(conn.status?.connected).toBe(true);
    expect(conn.status?.environment).toBe('india');

    // Delta live vault row must NEVER hijack NSE personal quote routing
    expect(await fetchPersonalBrokerNseQuote(env, 'u_delta', 'NIFTY50', deltaUpstreamFetch)).toBeNull();

    // 2. Status + Balances + Place (with BTCUSDT -> BTCUSD normalization + SL/TP brackets) + Modify + Orders + Positions + Cancel
    const st = await fetchDeltaLiveStatus('https://edge.test', jwt, workerFetchBridge);
    expect(st?.connected).toBe(true);
    expect(st?.defaultLeverage).toBe(20);

    const bals = await fetchDeltaBalances('https://edge.test', jwt, workerFetchBridge);
    expect(bals.ok).toBe(true);
    expect(bals.balances[0].availableBalance).toBe(2100);

    const placed = await placeDeltaExchangeOrder(
      'https://edge.test',
      jwt,
      { symbol: 'BTCUSDT', side: 'BUY', orderType: 'LIMIT', size: 5, limitPrice: 91500, stopLoss: 89000, takeProfit: 97000 },
      workerFetchBridge,
    );
    expect(placed.ok).toBe(true);
    expect(placed.orderId).toBe('987654');
    expect(placed.productId).toBe(27);

    expect(
      (await modifyDeltaExchangeOrder('https://edge.test', jwt, { orderId: '987654', productId: 27, size: 6, limitPrice: 91600 }, workerFetchBridge)).ok,
    ).toBe(true);

    const orders = await fetchDeltaOrders('https://edge.test', jwt, workerFetchBridge);
    expect(orders.ok).toBe(true);
    expect(orders.orders[0].symbol).toBe('BTCUSD');

    const positions = await fetchDeltaPositionsList('https://edge.test', jwt, workerFetchBridge);
    expect(positions.ok).toBe(true);
    expect(positions.positions[0].unrealizedPnl).toBe(65);

    expect((await cancelDeltaExchangeOrder('https://edge.test', jwt, '987654', 27, workerFetchBridge)).ok).toBe(true);

    // 3. Disconnect wipes vault cleanly
    expect((await disconnectDeltaExchangeApi('https://edge.test', jwt, workerFetchBridge)).ok).toBe(true);
    expect((await fetchDeltaLiveStatus('https://edge.test', jwt, workerFetchBridge))?.connected).toBe(false);
  });
});
