import { beforeEach, describe, expect, it } from 'vitest';
import {
  generateTotpCodeWebCrypto,
  resetFyersCentralIsolateCacheForTests,
  resolveFyersSymbolFromCloud,
} from '../../cloudflare/worker/src/fyersCentral';
import { handleWorkerRequest } from '../../cloudflare/worker/src/index';
import { signJwt } from '../../cloudflare/worker/src/auth';
import type { D1DatabaseLike, WorkerEnv } from '../../cloudflare/worker/src/types';
import { FyersRestAdapter } from '../../electron/feeds/fyers-rest-adapter';

function createInMemoryKvD1(): { db: D1DatabaseLike; store: Map<string, string> } {
  const store = new Map<string, string>();
  const db: D1DatabaseLike = {
    prepare(query: string) {
      let bound: unknown[] = [];
      const q = query.trim().toUpperCase();
      const stmt = {
        bind(...values: unknown[]) {
          bound = values;
          return stmt;
        },
        async first<T = Record<string, unknown>>() {
          if (q.startsWith('SELECT VALUE_JSON FROM SYSTEM_KV_CACHE')) {
            const key = String(bound[0] ?? '');
            const val = store.get(key);
            return (val ? { value_json: val } : null) as T | null;
          }
          return null;
        },
        async all<T = Record<string, unknown>>() {
          return { results: [] as T[], success: true };
        },
        async run() {
          if (q.startsWith('INSERT INTO SYSTEM_KV_CACHE')) {
            store.set(String(bound[0] ?? ''), String(bound[1] ?? ''));
          } else if (q.startsWith('DELETE FROM SYSTEM_KV_CACHE')) {
            store.delete(String(bound[0] ?? ''));
          }
          return { success: true };
        },
      };
      return stmt;
    },
    async batch() {
      return [];
    },
  };
  return { db, store };
}

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Centralized FYERS API v3 Auto-Token Cloud Hub', () => {
  beforeEach(() => {
    resetFyersCentralIsolateCacheForTests();
  });

  it('generates exact RFC 6238 HMAC-SHA1 TOTP codes via pure Web Crypto API', async () => {
    // Official RFC 6238 Appendix B test vector: ASCII "12345678901234567890" -> Base32 GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ
    const rfcSecretBase32 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
    // T = 59s -> expected 6-digit TOTP = 287082
    expect(await generateTotpCodeWebCrypto(rfcSecretBase32, 59_000)).toBe('287082');
    // T = 1111111109s -> expected 6-digit TOTP = 081804
    expect(await generateTotpCodeWebCrypto(rfcSecretBase32, 1_111_111_109_000)).toBe('081804');
  });

  it('resolves NSE indices, equities, and canonical option contracts to official FYERS symbols', () => {
    expect(resolveFyersSymbolFromCloud('NIFTY')).toBe('NSE:NIFTY50-INDEX');
    expect(resolveFyersSymbolFromCloud('BANKNIFTY')).toBe('NSE:NIFTYBANK-INDEX');
    expect(resolveFyersSymbolFromCloud('SENSEX')).toBe('BSE:SENSEX-INDEX');
    expect(resolveFyersSymbolFromCloud('RELIANCE')).toBe('NSE:RELIANCE-EQ');
    expect(resolveFyersSymbolFromCloud('NSE:BANKNIFTY26DEC64300PE')).toBe('NSE:BANKNIFTY26DEC64300PE');
    expect(resolveFyersSymbolFromCloud('NIFTY26DEC26000CE')).toBe('NSE:NIFTY26DEC26000CE');
  });

  it('runs 5-step TOTP auto-login, encrypts vault in D1, caches daily token, and serves live L2 depth, candles & option chain', async () => {
    const { db, store } = createInMemoryKvD1();
    const jwtSecret = 'test-insiderview-jwt-secret-key-2026';
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: jwtSecret,
      JWT_ISSUER: 'insiderview-cloud',
      ALLOWED_ORIGINS: '*',
    };

    const userJwt = await signJwt(
      { sub: 'usr_1', email: 'trader@insiderview.in', name: 'Trader', iss: 'insiderview-cloud' },
      jwtSecret,
    );

    let loginStep1Calls = 0;
    const baseSec = Math.floor(Date.now() / 300_000) * 300;
    const mockFetch = async (url: string, init?: RequestInit): Promise<Response> => {
      if (url.includes('/vagator/v2/send_login_otp_v2')) {
        loginStep1Calls += 1;
        return jsonResp({ s: 'ok', request_key: 'req_step1' });
      }
      if (url.includes('/vagator/v2/verify_otp')) {
        return jsonResp({ s: 'ok', request_key: 'req_step2' });
      }
      if (url.includes('/vagator/v2/verify_pin_v2')) {
        return jsonResp({ s: 'ok', data: { access_token: 'trade_bearer_tok' } });
      }
      if (url.includes('/api/v3/token')) {
        return jsonResp({
          s: 'ok',
          Url: 'https://trade.fyers.in/api-login/redirect-uri/index.html?s=ok&auth_code=auth_code_xyz',
        });
      }
      if (url.includes('/api/v3/validate-authcode')) {
        return jsonResp({ s: 'ok', access_token: 'eyJ_DAILY_FYERS_TOKEN' });
      }

      const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
      if (url.includes('api-t1.fyers.in/data/depth')) {
        expect(auth).toBe('MYAPP999-100:eyJ_DAILY_FYERS_TOKEN');
        return jsonResp({
          s: 'ok',
          d: {
            'NSE:BANKNIFTY26DEC64300PE': {
              ltp: 815.2,
              o: 660.0,
              h: 1001.1,
              l: 635.0,
              c: 733.45,
              ch: 81.75,
              chp: 11.15,
              totalbuyqty: 7950,
              totalsellqty: 15390,
              ltt: baseSec,
              bids: [
                { price: 815.8, volume: 30, ord: 1 },
                { price: 814.3, volume: 30, ord: 1 },
              ],
              ask: [
                { price: 822.8, volume: 30, ord: 1 },
                { price: 822.9, volume: 90, ord: 1 },
              ],
            },
          },
        });
      }

      if (url.includes('api-t1.fyers.in/data/history')) {
        expect(auth).toBe('MYAPP999-100:eyJ_DAILY_FYERS_TOKEN');
        return jsonResp({
          s: 'ok',
          candles: [
            [baseSec - 600, 780, 810, 770, 800, 1200],
            [baseSec - 300, 800, 825, 795, 812, 1850],
            [baseSec, 812, 830, 808, 815.2, 2100],
          ],
        });
      }

      if (url.includes('api-t1.fyers.in/data/options-chain-v3')) {
        expect(auth).toBe('MYAPP999-100:eyJ_DAILY_FYERS_TOKEN');
        return jsonResp({
          s: 'ok',
          data: {
            expiryData: [{ date: '29-12-2026', expiry: '1798539000', expiry_flag: 'M' }],
            optionsChain: [
              { strike_price: -1, option_type: '', ltp: 25950.5, ltpchp: 0.42 },
              {
                symbol: 'NSE:NIFTY26DEC26000CE',
                strike_price: 26000,
                option_type: 'CE',
                ltp: 145.5,
                bid: 145.0,
                ask: 146.0,
                iv: 13.8,
                oi: 1250000,
                oich: 45000,
                volume: 85000,
              },
              {
                symbol: 'NSE:NIFTY26DEC26000PE',
                strike_price: 26000,
                option_type: 'PE',
                ltp: 172.25,
                bid: 171.8,
                ask: 172.7,
                iv: 14.2,
                oi: 1520000,
                oich: 62000,
                volume: 92000,
              },
            ],
          },
        });
      }

      return jsonResp({ s: 'error', message: `unexpected ${url}` }, 404);
    };

    // 1. Unconfigured initial status
    const st0 = await handleWorkerRequest(new Request('https://edge.test/api/fyers/status'), env, mockFetch);
    expect(st0.status).toBe(200);
    expect(await st0.json()).toMatchObject({ ok: true, configured: false, connected: false, source: 'none' });

    // 2. Unauthenticated config POST must be rejected with 401
    const unauthPost = await handleWorkerRequest(
      new Request('https://edge.test/api/fyers/central-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ appId: 'MYAPP999-100' }),
      }),
      env,
      mockFetch,
    );
    expect(unauthPost.status).toBe(401);

    // 3. Authenticated config POST saves encrypted AES-GCM vault & generates daily token once
    const cfgPost = await handleWorkerRequest(
      new Request('https://edge.test/api/fyers/central-config', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${userJwt}`,
        },
        body: JSON.stringify({
          appId: 'MYAPP999',
          secretKey: 'SUPER_SECRET_KEY_XYZ',
          fyersId: 'XB98765',
          pin: '4321',
          totpKey: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
        }),
      }),
      env,
      mockFetch,
    );
    expect(cfgPost.status).toBe(200);
    const cfgJson = (await cfgPost.json()) as {
      ok: boolean;
      status: { configured: boolean; connected: boolean; source: string; fyersIdMasked: string };
    };
    expect(cfgJson.ok).toBe(true);
    expect(cfgJson.status).toMatchObject({
      configured: true,
      connected: true,
      source: 'cloud_vault',
      fyersIdMasked: 'XB***65',
    });
    expect(loginStep1Calls).toBe(1);

    // Ensure raw secrets NEVER appear in plaintext inside D1 vault row or HTTP response!
    const rawVaultRow = store.get('fyers_central_creds_v1') || '';
    expect(rawVaultRow).not.toContain('SUPER_SECRET_KEY_XYZ');
    expect(rawVaultRow).not.toContain('4321');
    expect(rawVaultRow).not.toContain('GEZDGNBVGY3TQOJQ');
    expect(JSON.stringify(cfgJson)).not.toContain('eyJ_DAILY_FYERS_TOKEN');

    // 4. Subsequent Depth, Option Candles, and Option Chain calls reuse cached D1 token (0 extra logins!)
    const depthRes = await handleWorkerRequest(
      new Request('https://edge.test/api/market/depth?provider=FYERS&symbol=NSE:BANKNIFTY26DEC64300PE'),
      env,
      mockFetch,
    );
    const depthJson = (await depthRes.json()) as {
      ok: boolean;
      ltp: number;
      source: string;
      isEstimatedDepth: boolean;
      bids: Array<{ price: number }>;
    };
    expect(depthJson).toMatchObject({
      ok: true,
      ltp: 815.2,
      source: 'FYERS_V3_L2',
      isEstimatedDepth: false,
    });
    expect(depthJson.bids[0].price).toBe(815.8);

    const candleRes = await handleWorkerRequest(
      new Request('https://edge.test/api/market/candles?provider=FYERS&symbol=NSE:BANKNIFTY26DEC64300PE&timeframe=5m&align=mobile'),
      env,
      mockFetch,
    );
    const candleJson = (await candleRes.json()) as { ok: boolean; candles: Array<{ close: number }> };
    expect(candleJson.ok).toBe(true);
    expect(candleJson.candles.length).toBeGreaterThanOrEqual(3);
    expect(candleJson.candles[candleJson.candles.length - 1].close).toBe(815.2);

    const ocRes = await handleWorkerRequest(
      new Request('https://edge.test/api/options/chain?provider=NSE&underlying=NIFTY'),
      env,
      mockFetch,
    );
    const ocJson = (await ocRes.json()) as {
      status: string;
      source: string;
      spotPrice: number;
      strikes: Array<{ strike: number; call: { symbol: string; ltp: number }; put: { symbol: string; ltp: number } }>;
    };
    expect(ocJson.status).toBe('LIVE');
    expect(ocJson.source).toBe('FYERS_V3_CENTRAL_LIVE');
    expect(ocJson.spotPrice).toBe(25950.5);
    expect(ocJson.strikes[0].call.symbol).toBe('NSE:NIFTY26DEC26000CE');
    expect(ocJson.strikes[0].put.symbol).toBe('NSE:NIFTY26DEC26000PE');

    // Still only 1 TOTP login across ALL endpoints!
    expect(loginStep1Calls).toBe(1);

    // 5. DELETE disconnects cleanly
    const delRes = await handleWorkerRequest(
      new Request('https://edge.test/api/fyers/central-config', {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${userJwt}` },
      }),
      env,
      mockFetch,
    );
    expect(delRes.status).toBe(200);
    expect(store.has('fyers_central_creds_v1')).toBe(false);
    expect(store.has('fyers_central_token_v1')).toBe(false);
  });

  it('transparently streams live candles and 5-level L2 OrderBook on Desktop FyersRestAdapter via Central Cloud Hub when local creds are absent', async () => {
    const baseMs = Math.floor(Date.now() / 300_000) * 300_000;
    const mockFetch = async (url: string): Promise<Response> => {
      if (url.endsWith('/api/fyers/status')) {
        return jsonResp({ ok: true, configured: true, connected: true, source: 'cloud_vault' });
      }
      if (url.includes('/api/market/candles')) {
        expect(url).toContain(encodeURIComponent('NSE:RELIANCE-EQ'));
        return jsonResp({
          ok: true,
          candles: [
            { openTimeMs: baseMs - 300_000, open: 1340, high: 1345, low: 1338, close: 1344, volume: 22000, isComplete: true },
            { openTimeMs: baseMs, open: 1344, high: 1352, low: 1342, close: 1350.5, volume: 31000, isComplete: false },
          ],
        });
      }
      if (url.includes('/api/market/depth')) {
        return jsonResp({
          ok: true,
          ltp: 1350.5,
          totalBidQty: 5000,
          totalAskQty: 4200,
          updatedAtMs: baseMs,
          bids: [{ price: 1350.4, qty: 200, orders: 2 }],
          asks: [{ price: 1350.6, qty: 180, orders: 3 }],
        });
      }
      return jsonResp({ ok: false }, 404);
    };

    const adapter = new FyersRestAdapter({
      fetchFn: mockFetch,
      centralCloudWorkerUrl: 'https://insiderview-cloud-sync.insiderview-app.workers.dev',
    });

    const candles = await adapter.fetchCandles({
      instrumentId: 'FYERS:STOCK:RELIANCE',
      symbol: 'RELIANCE',
      timeframe: '5m',
      limit: 50,
    });
    expect(candles).toHaveLength(2);
    expect(candles[1]).toMatchObject({ source: 'fyers_cloud_hub', close: 1350.5 });

    const depth = await adapter.fetchOrderBook({
      instrumentId: 'FYERS:STOCK:RELIANCE',
      symbol: 'RELIANCE',
      depth: 5,
    });
    expect(depth.status).toBe('SYNCHRONIZED');
    expect(depth.bestBid).toBe(1350.4);
    expect(depth.bestAsk).toBe(1350.6);
  });
});
