import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { handleWorkerRequest } from '../../cloudflare/worker/src/index';
import type {
  D1DatabaseLike,
  D1PreparedStatementLike,
  WorkerEnv,
} from '../../cloudflare/worker/src/types';
import {
  CloudSyncClient,
  type CloudSyncLocalSnapshot,
} from '../services/cloudSyncClient';
import {
  MOBILE_DEFAULT_SYMBOLS,
  fetchMobileOhlcCandles,
} from '../mobile/mobileMarketFeed';
import { getDefaultDrawingStyleForTool } from '../chart-engine/drawing-tools';

/**
 * Real SQLite-backed D1Database adapter (`node:sqlite` in-memory running exact `0001_init.sql`)
 * so Cloudflare Worker SQL queries, PRIMARY KEY constraints, and `ON CONFLICT ... WHERE` LWW clauses
 * are tested against genuine SQLite execution rather than mocks!
 */
function createInMemoryD1(): D1DatabaseLike {
  const db = new DatabaseSync(':memory:');
  const migrationSql = fs.readFileSync(
    path.resolve(process.cwd(), 'cloudflare/worker/migrations/0001_init.sql'),
    'utf8',
  );
  db.exec(migrationSql);

  const wrapStmt = (sql: string, bound: unknown[] = []): D1PreparedStatementLike => ({
    bind(...values: unknown[]) {
      return wrapStmt(sql, values);
    },
    async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
      const stmt = db.prepare(sql);
      const row = stmt.get(...(bound as never[])) as Record<string, unknown> | undefined;
      if (!row) return null;
      if (colName) return (row[colName] as T) ?? null;
      return row as T;
    },
    async all<T = Record<string, unknown>>() {
      const stmt = db.prepare(sql);
      const rows = stmt.all(...(bound as never[])) as T[];
      return { results: rows, success: true };
    },
    async run() {
      const stmt = db.prepare(sql);
      stmt.run(...(bound as never[]));
      return { success: true };
    },
  });

  return {
    prepare(sql: string) {
      return wrapStmt(sql);
    },
    async batch<T = unknown>(statements: D1PreparedStatementLike[]): Promise<T[]> {
      const out: T[] = [];
      for (const s of statements) {
        out.push((await s.run()) as T);
      }
      return out;
    },
  };
}

function createWorkerFetchBridge(
  env: WorkerEnv,
  upstreamFetch?: (input: string, init?: RequestInit) => Promise<Response>,
) {
  return async (input: string, init?: RequestInit): Promise<Response> => {
    // Strip jsdom AbortSignal before constructing Node undici Request
    const req = new Request(input, {
      method: init?.method,
      headers: init?.headers,
      body: init?.body,
    });
    return handleWorkerRequest(req, env, upstreamFetch);
  };
}

describe('Cloudflare Worker + D1 Cloud Sync & Mobile/Web Companion E2E', () => {
  it('authenticates users with PBKDF2-SHA256 + HS256 JWT and rejects bad credentials / tampered tokens', async () => {
    const env: WorkerEnv = {
      DB: createInMemoryD1(),
      JWT_SECRET: 'test-super-secret-key-for-cloudflare-worker-256bit',
      JWT_ISSUER: 'insiderview-cloud',
      ALLOWED_ORIGINS: '*',
    };
    const workerFetch = createWorkerFetchBridge(env);

    // Health check
    const health = await workerFetch('https://sync.test/api/health');
    expect(health.status).toBe(200);
    expect((await health.json()).ok).toBe(true);

    // Reject weak password
    const badReg = await workerFetch('https://sync.test/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'trader@example.com', password: '123' }),
    });
    expect(badReg.status).toBe(400);

    // Register valid user
    const reg = await workerFetch('https://sync.test/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'Trader@Example.com',
        password: 'StrongPassword#2026',
        displayName: 'Pro Trader',
      }),
    });
    expect(reg.status).toBe(201);
    const regJson = (await reg.json()) as { ok: boolean; token: string; user: { email: string } };
    expect(regJson.ok).toBe(true);
    expect(regJson.user.email).toBe('trader@example.com');
    expect(regJson.token.split('.')).toHaveLength(3);

    // Duplicate email -> 409
    const dupReg = await workerFetch('https://sync.test/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'trader@example.com', password: 'StrongPassword#2026' }),
    });
    expect(dupReg.status).toBe(409);

    // Wrong password -> 401
    const badLogin = await workerFetch('https://sync.test/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'trader@example.com', password: 'WrongPassword!' }),
    });
    expect(badLogin.status).toBe(401);

    // Valid login + /api/auth/me + tampered token rejection
    const goodLogin = await workerFetch('https://sync.test/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'trader@example.com', password: 'StrongPassword#2026' }),
    });
    expect(goodLogin.status).toBe(200);
    const { token } = (await goodLogin.json()) as { token: string };

    const meOk = await workerFetch('https://sync.test/api/auth/me', {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(meOk.status).toBe(200);

    const meBad = await workerFetch('https://sync.test/api/auth/me', {
      headers: { Authorization: `Bearer ${token}tampered` },
    });
    expect(meBad.status).toBe(401);
  });

  it('converges Desktop <-> Mobile two-way sync across drawings, indicators, alerts & tombstone deletes via LWW', async () => {
    const env: WorkerEnv = {
      DB: createInMemoryD1(),
      JWT_SECRET: 'test-super-secret-key-for-cloudflare-worker-256bit',
      JWT_ISSUER: 'insiderview-cloud',
      ALLOWED_ORIGINS: '*',
    };
    const workerFetch = createWorkerFetchBridge(env);

    const desktopClient = new CloudSyncClient({
      initialState: { serverUrl: 'https://sync.test', deviceId: 'desktop_win11', token: null, user: null, tombstones: {} },
      fetchFn: workerFetch,
    });
    const mobileClient = new CloudSyncClient({
      initialState: { serverUrl: 'https://sync.test', deviceId: 'mobile_android', token: null, user: null, tombstones: {} },
      fetchFn: workerFetch,
    });

    await desktopClient.register('sync@insiderview.app', 'CloudSyncPass99!', 'Desktop');
    await mobileClient.login('sync@insiderview.app', 'CloudSyncPass99!');

    const t1 = Date.now() - 5_000;
    const desktopSnap1: CloudSyncLocalSnapshot = {
      drawings: [
        {
          ...getDefaultDrawingStyleForTool('trendline'),
          id: 'drw_desk_1',
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          tool: 'trendline',
          points: [
            { timeSec: 1797000000, price: 47500 },
            { timeSec: 1797010000, price: 48200 },
          ],
          createdAtMs: t1,
        },
      ],
      indicators: [
        {
          id: 'ind_ema_1',
          typeId: 'ema',
          name: 'EMA 20',
          enabled: true,
          params: { period: 20 },
          color: '#38BDF8',
          mtfTimeframe: '1h',
        },
      ],
      alerts: [
        {
          id: 'al_desk_1',
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          displayName: 'BTC/USDT',
          targetPrice: 50000,
          condition: 'crossing_up',
          triggerMode: 'once',
          status: 'ACTIVE',
          createdAtMs: t1,
          playSound: true,
          showToast: true,
        },
      ],
      watchlists: [
        { id: 'wl_main', name: 'Core Swings', symbols: ['BINANCE_SPOT:BTCUSDT', 'EXNESS:FOREX:XAUUSD'] },
      ],
      preferences: {
        selectedInstrumentId: 'BINANCE_SPOT:BTCUSDT',
        selectedSymbol: 'BTCUSDT',
        activeTimeframe: '15m',
        activeChartType: 'candlestick',
        updatedAtMs: t1,
      },
    };

    // 1. Desktop pushes initial state
    const deskRes1 = await desktopClient.syncNow(desktopSnap1);
    expect(deskRes1.pushedCount).toBeGreaterThanOrEqual(5);

    // 2. Mobile starts empty and pulls Desktop state cleanly
    const mobileEmpty: CloudSyncLocalSnapshot = {
      drawings: [],
      indicators: [],
      alerts: [],
      watchlists: [],
      preferences: {
        selectedInstrumentId: 'BINANCE_SPOT:BTCUSDT',
        selectedSymbol: 'BTCUSDT',
        activeTimeframe: '1h',
        activeChartType: 'candlestick',
        updatedAtMs: 1,
      },
    };
    const mobRes1 = await mobileClient.syncNow(mobileEmpty);
    expect(mobRes1.merged.drawings.map((d) => d.id)).toEqual(['drw_desk_1']);
    expect(mobRes1.merged.indicators[0]?.mtfTimeframe).toBe('1h');
    expect(mobRes1.merged.alerts.map((a) => a.id)).toEqual(['al_desk_1']);
    expect(mobRes1.merged.preferences.activeTimeframe).toBe('15m');

    // 3. Mobile adds an H-Line + RSI alert and DELETES `al_desk_1` with a newer timestamp!
    const t2 = Date.now();
    mobileClient.recordLocalDeletion('alert', 'al_desk_1', t2);
    const mobileSnap2: CloudSyncLocalSnapshot = {
      ...mobRes1.merged,
      drawings: [
        ...mobRes1.merged.drawings,
        {
          ...getDefaultDrawingStyleForTool('hline'),
          id: 'drw_mob_2',
          instrumentId: 'EXNESS:FOREX:XAUUSD',
          tool: 'hline',
          points: [{ timeSec: 1797012000, price: 2650.5 }],
          createdAtMs: t2,
        },
      ],
      alerts: [
        {
          id: 'al_mob_rsi',
          instrumentId: 'EXNESS:FOREX:XAUUSD',
          symbol: 'XAUUSD',
          displayName: 'Gold',
          targetPrice: 70,
          condition: 'crossing_up',
          triggerMode: 'once',
          status: 'ACTIVE',
          sourceKind: 'indicator_rsi',
          indicatorPeriod: 14,
          indicatorThreshold: 70,
          createdAtMs: t2,
          playSound: true,
          showToast: true,
        },
      ],
    };
    await mobileClient.syncNow(mobileSnap2);

    // 4. Desktop syncs back -> receives Mobile's H-Line & RSI alert AND cleanly deletes `al_desk_1`!
    const deskRes2 = await desktopClient.syncNow(desktopSnap1);
    expect(deskRes2.merged.drawings.map((d) => d.id).sort()).toEqual(['drw_desk_1', 'drw_mob_2']);
    expect(deskRes2.merged.alerts.map((a) => a.id)).toEqual(['al_mob_rsi']);
  });

  it('serves CORS-free OHLC & Swissquote BBO via Worker proxy (with Forex weekend filtering & direct Binance fallback)', async () => {
    const env: WorkerEnv = {
      DB: createInMemoryD1(),
      JWT_SECRET: 'test-super-secret-key-for-cloudflare-worker-256bit',
      ALLOWED_ORIGINS: '*',
    };

    const friOpenMs = Date.UTC(2026, 11, 11, 20, 0, 0); // Fri 20:00 UTC (open)
    const satClosedMs = Date.UTC(2026, 11, 12, 12, 0, 0); // Sat 12:00 UTC (closed - must be stripped!)

    const mockUpstream = async (url: string): Promise<Response> => {
      if (url.includes('freeserv.dukascopy.com')) {
        // Includes numeric `30.429` volume (must NOT false-429!) + Saturday bar (must be stripped!)
        return new Response(
          `cb([[${friOpenMs},43.80,43.90,43.70,43.85,30.429],[${satClosedMs},43.85,43.85,43.85,43.85,0]])`,
          { status: 200 },
        );
      }
      if (url.includes('swissquote.com')) {
        return new Response(
          JSON.stringify([{ ts: friOpenMs, spreadProfilePrices: [{ bid: 1.0782, ask: 1.0784 }] }]),
          { status: 200 },
        );
      }
      if (url.includes('binance.vision') || url.includes('api.binance.com')) {
        return new Response(
          JSON.stringify([[friOpenMs, '48000', '48200', '47900', '48150', '12.5', friOpenMs + 3_599_999]]),
          { status: 200 },
        );
      }
      return new Response('[]', { status: 404 });
    };

    const workerFetch = createWorkerFetchBridge(env, mockUpstream);

    // 1. Mobile OHLC client through Cloudflare Worker for Silver (`EXNESS_API`)
    const xag = MOBILE_DEFAULT_SYMBOLS.find((s) => s.symbol === 'XAGUSD')!;
    const xagRes = await fetchMobileOhlcCandles(xag, '1h', 'https://sync.test', 100, workerFetch);
    expect(xagRes.source).toBe('cloudflare_proxy');
    expect(xagRes.candles).toHaveLength(1); // Saturday bar cleanly stripped!
    expect(xagRes.candles[0].close).toBe(43.85);

    // 2. Worker Swissquote live BBO quote endpoint
    const quoteRes = await workerFetch('https://sync.test/api/market/quote?provider=EXNESS_API&symbol=EURUSD');
    expect(quoteRes.status).toBe(200);
    const quoteJson = (await quoteRes.json()) as { ok: boolean; price: number; bid: number; ask: number };
    expect(quoteJson.ok).toBe(true);
    expect(quoteJson.price).toBeCloseTo(1.0783, 5);

    // 3. Direct Binance fallback when Cloudflare Worker URL is unreachable
    const btc = MOBILE_DEFAULT_SYMBOLS.find((s) => s.id === 'BINANCE_SPOT:BTCUSDT')!;
    const btcFallback = await fetchMobileOhlcCandles(
      btc,
      '1h',
      'https://offline-worker.invalid',
      50,
      async (url) => {
        if (url.includes('offline-worker.invalid')) throw new Error('Network unreachable');
        return mockUpstream(url);
      },
    );
    expect(btcFallback.source).toBe('binance_direct');
    expect(btcFallback.candles).toHaveLength(1);
    expect(btcFallback.candles[0].close).toBe(48150);
  });
});
