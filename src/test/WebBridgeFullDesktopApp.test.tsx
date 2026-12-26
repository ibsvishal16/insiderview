import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleWorkerRequest } from '../../cloudflare/worker/src/index';
import type {
  D1DatabaseLike,
  D1PreparedStatementLike,
  WorkerEnv,
} from '../../cloudflare/worker/src/types';
import { App } from '../App';
import { backendClient } from '../services/backend-client';
import { sharedCloudSyncClient } from '../services/cloudSyncClient';
import { useAppStore } from '../store/useAppStore';
import { createWebBridge, installWebBridgeIfNeeded } from '../web/installWebBridge';

function createInMemoryD1(): D1DatabaseLike {
  const db = new DatabaseSync(':memory:');
  for (const file of ['0001_init.sql', '0002_ohlc_hot_buffer.sql', '0003_auth_otp_and_oauth.sql']) {
    const sql = fs.readFileSync(path.resolve(process.cwd(), 'cloudflare/worker/migrations', file), 'utf8');
    db.exec(sql);
  }
  const wrapStmt = (sql: string, bound: unknown[] = []): D1PreparedStatementLike => ({
    bind(...values: unknown[]) {
      return wrapStmt(sql, values);
    },
    async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
      const row = db.prepare(sql).get(...(bound as never[])) as Record<string, unknown> | undefined;
      if (!row) return null;
      return colName ? ((row[colName] as T) ?? null) : (row as T);
    },
    async all<T = Record<string, unknown>>() {
      const rows = db.prepare(sql).all(...(bound as never[])) as T[];
      return { results: rows, success: true };
    },
    async run() {
      db.prepare(sql).run(...(bound as never[]));
      return { success: true };
    },
  });
  return {
    prepare: (sql) => wrapStmt(sql),
    async batch<T = unknown>(stmts: D1PreparedStatementLike[]): Promise<T[]> {
      const out: T[] = [];
      for (const s of stmts) out.push((await s.run()) as T);
      return out;
    },
  };
}

describe('Full Insiderview Desktop App Running Natively on Web Browser (TradingView Web == Desktop Parity)', () => {
  beforeEach(() => {
    delete window.insiderview;
    sharedCloudSyncClient.logout();
    backendClient.invalidateCache();
    useAppStore.setState({
      authState: 'CHECKING',
      currentUser: null,
      authRememberMe: false,
      authSessionExpiresAt: null,
      connectionState: 'CONNECTED',
      instruments: [],
      candles: [],
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete window.insiderview;
    sharedCloudSyncClient.logout();
  });

  it('installs Web Bridge with 50+ instruments, Cloudflare auth, historical candles, volume/delta profile & offline AI', async () => {
    const env: WorkerEnv = {
      DB: createInMemoryD1(),
      JWT_SECRET: 'test-jwt-secret-key-for-web-desktop-parity-256bit',
      JWT_ISSUER: 'insiderview-cloud',
      ALLOWED_ORIGINS: '*',
    };

    const upstreamFetch = async (input: string): Promise<Response> => {
      if (input.includes('binance') || input.includes('coindcx') || input.includes('kucoin')) {
        const now = Math.floor(Date.now() / 900_000) * 900_000;
        const rows = Array.from({ length: 20 }, (_, i) => {
          const ts = now - (20 - i) * 900_000;
          const o = 48000 + i * 20;
          return [ts, String(o), String(o + 40), String(o - 30), String(o + 15), '150.5', ts + 899_999];
        });
        return new Response(JSON.stringify(rows), { status: 200 });
      }
      return new Response('[]', { status: 200 });
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/')) {
        return handleWorkerRequest(
          new Request(url, { method: init?.method, headers: init?.headers, body: init?.body }),
          env,
          upstreamFetch,
        );
      }
      return upstreamFetch(url);
    });

    sharedCloudSyncClient.setServerUrl('https://sync.test');
    expect(installWebBridgeIfNeeded()).toBe(true);
    expect(window.insiderview?.__isWebRuntime).toBe(true);

    const bridge = window.insiderview!;
    const catalog = await bridge.instruments.list();
    expect(catalog.count).toBeGreaterThanOrEqual(50);
    expect(catalog.instruments.some((i) => i.id === 'BINANCE:SPOT:BTCUSDT')).toBe(true);
    expect(catalog.instruments.some((i) => i.id === 'EXNESS:FOREX:XAUUSD')).toBe(true);

    // Cloud Register -> Login -> Workspace Persistence
    const reg = await bridge.auth!.register({
      fullName: 'Web Pro Trader',
      email: 'webpro@insiderview.app',
      password: 'WebStrong#2026',
      confirmPassword: 'WebStrong#2026',
      acceptTerms: true,
      rememberMe: true,
      serverUrl: 'https://sync.test',
    });
    expect(reg.authenticated).toBe(true);
    expect(reg.user?.email).toBe('webpro@insiderview.app');

    await bridge.workspace!.saveKey({
      key: 'workspace_profile',
      value: { theme: 'light', activeTimeframe: '1h' },
    });
    const ws = await bridge.workspace!.getAll();
    expect(ws.settings.workspace_profile?.value).toEqual({ theme: 'light', activeTimeframe: '1h' });

    // Candles + Browser Volume Profile + Delta Profile
    const candlesRes = await bridge.candles.get({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '15m',
      limit: 20,
    });
    expect(candlesRes.candles.length).toBe(20);
    expect(candlesRes.hasMoreBefore).toBe(true);

    const vp = (await bridge.volumeProfile!.get({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '15m',
      rows: 24,
    })) as { hasData: boolean; pocPrice: number; rows: unknown[] };
    expect(vp.hasData).toBe(true);
    expect(vp.pocPrice).toBeGreaterThan(40_000);
    expect(vp.rows).toHaveLength(24);

    // Offline AI Assistant works natively in browser
    const aiReply = await bridge.ai!.chat!({ message: 'How does Compare Symbol Overlay work?', mode: 'normal' });
    expect(aiReply.ok).toBe(true);
    expect(aiReply.reply.length).toBeGreaterThan(20);
  });

  it('boots the exact Desktop App (<App />) cleanly in Web mode without OS caption buttons and signs into full workspace', async () => {
    const env: WorkerEnv = {
      DB: createInMemoryD1(),
      JWT_SECRET: 'test-jwt-secret-key-for-web-app-boot-256bit',
      JWT_ISSUER: 'insiderview-cloud',
      ALLOWED_ORIGINS: '*',
    };

    // Pre-create user in Cloudflare D1
    await handleWorkerRequest(
      new Request('https://sync.test/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'deskweb@insiderview.app',
          password: 'DeskWeb#2026',
          displayName: 'Desk Web Trader',
        }),
      }),
      env,
    );

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('sync.test')) {
        return handleWorkerRequest(
          new Request(url, { method: init?.method, headers: init?.headers, body: init?.body }),
          env,
          async () => new Response('[]', { status: 200 }),
        );
      }
      return new Response('[]', { status: 200 });
    });

    sharedCloudSyncClient.setServerUrl('https://sync.test');
    window.insiderview = createWebBridge();

    const { unmount } = render(<App />);

    // 1. Boots straight to exact Desktop AuthScreen without Windows caption buttons
    await waitFor(() => {
      expect(screen.getByTestId('auth-screen')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('titlebar-controls')).not.toBeInTheDocument();

    // 2. Sign in with Cloudflare account -> opens full Insiderview Desktop workspace!
    fireEvent.change(screen.getByTestId('login-email-input'), {
      target: { value: 'deskweb@insiderview.app' },
    });
    fireEvent.change(screen.getByTestId('login-password-input'), {
      target: { value: 'DeskWeb#2026' },
    });
    fireEvent.click(screen.getByTestId('login-submit-btn'));

    await waitFor(
      () => {
        expect(useAppStore.getState().authState).toBe('AUTHENTICATED');
        expect(useAppStore.getState().currentUser?.email).toBe('deskweb@insiderview.app');
      },
      { timeout: 5_000 },
    );
    unmount();
  });

  it('auto-clears expired JWT in auth.getSession(), emits valid L1 bid/ask/mid quotes, and keeps hasMoreBefore true on transient backfill errors', async () => {
    const { buildQuoteTickerSnapshot } = await import('../utils/live-price');
    const bridge = createWebBridge();

    // 1. Expired JWT token must be rejected cleanly on boot (zero network needed)
    const expiredPayload = btoa(JSON.stringify({ sub: 'u1', exp: Math.floor(Date.now() / 1000) - 60 }));
    sharedCloudSyncClient.adoptSession(`eyJhbGciOiJIUzI1NiJ9.${expiredPayload}.sig`, {
      id: 'u1',
      email: 'expired@insiderview.app',
      displayName: 'Expired',
    });
    const sessionRes = await bridge.auth!.getSession();
    expect(sessionRes.authenticated).toBe(false);
    expect(sharedCloudSyncClient.getState().token).toBeNull();

    // 2. Transient historical backfill error must preserve hasMoreBefore: true so user can retry on next scroll
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Temporary Wi-Fi drop'));
    const failedHist = await bridge.candles.get({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '15m',
      limit: 100,
      endTimeMs: Date.UTC(2025, 0, 1),
    });
    expect(failedHist.count).toBe(0);
    expect(failedHist.hasMoreBefore).toBe(true);

    // 3. Dispatched live_quote_update payload must parse cleanly via buildQuoteTickerSnapshot (non-null!)
    let receivedPayload: Record<string, unknown> | null = null;
    const unsub = bridge.stream!.onEvent((ev) => {
      if (ev.type === 'live_quote_update') receivedPayload = ev.payload;
    });
    bridge.stream!.dispatchStreamEvent!({
      type: 'live_quote_update',
      payload: {
        instrumentId: 'EXNESS:FOREX:XAUUSD',
        symbol: 'XAUUSD',
        mid: 2642.5,
        bid: 2642.4,
        ask: 2642.6,
        timestampMs: Date.now(),
      },
    });
    unsub();
    expect(receivedPayload).not.toBeNull();
    const snap = buildQuoteTickerSnapshot(receivedPayload!);
    expect(snap).not.toBeNull();
    expect(snap?.lastPrice).toBe(2642.5);
    expect(snap?.bidPrice).toBe(2642.4);
    expect(snap?.askPrice).toBe(2642.6);
  });

  it('prevents fresh Web sync from wiping Cloud watchlists, blocks 127.0.0.1 calls, ref-counts streams, aligns 1W to Monday, and preserves AI followUps', async () => {
    const { CloudSyncClient } = await import('../services/cloudSyncClient');
    const { alignCandleBucketOpenMs, timeframeToMs } = await import('../mobile/mobileMarketFeed');

    // 1. Fresh Web login pull-first sync must NEVER wipe populated Desktop 'default' watchlist
    const env: WorkerEnv = {
      DB: createInMemoryD1(),
      JWT_SECRET: 'test-pull-first-sync-secret-256bit-key',
      JWT_ISSUER: 'insiderview-cloud',
      ALLOWED_ORIGINS: '*',
    };
    const workerFetch = async (input: string, init?: RequestInit) =>
      handleWorkerRequest(
        new Request(input, { method: init?.method, headers: init?.headers, body: init?.body }),
        env,
      );

    const desktopSync = new CloudSyncClient({
      initialState: { serverUrl: 'https://sync.test', deviceId: 'desktop_1', token: null, user: null, tombstones: {} },
      fetchFn: workerFetch,
    });
    await desktopSync.register('watchlist.safe@insiderview.app', 'SafePass#2026', 'Safe Trader');
    await desktopSync.syncNow({
      drawings: [],
      indicators: [],
      alerts: [],
      watchlists: [
        { id: 'default', name: 'Default Watchlist', symbols: ['BINANCE:SPOT:BTCUSDT', 'EXNESS:FOREX:XAUUSD'] },
      ],
      preferences: {
        selectedInstrumentId: 'EXNESS:FOREX:XAUUSD',
        selectedSymbol: 'XAUUSD',
        activeTimeframe: '4h',
        activeChartType: 'candlestick',
        updatedAtMs: Date.now() - 10_000,
      },
    });

    // Fresh Web browser logs in with empty default watchlist & untouched preferences (updatedAtMs = 1)
    const freshWebSync = new CloudSyncClient({
      initialState: { serverUrl: 'https://sync.test', deviceId: 'web_1', token: null, user: null, tombstones: {} },
      fetchFn: workerFetch,
    });
    await freshWebSync.login('watchlist.safe@insiderview.app', 'SafePass#2026');
    const webRes = await freshWebSync.syncNow({
      drawings: [],
      indicators: [],
      alerts: [],
      watchlists: [{ id: 'default', name: 'Default Watchlist', symbols: [] }],
      preferences: {
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        selectedSymbol: 'BTCUSDT',
        activeTimeframe: '15m',
        activeChartType: 'candlestick',
        updatedAtMs: 1,
      },
    });
    const mergedDefault = webRes.merged.watchlists.find((w) => w.id === 'default');
    expect(mergedDefault?.symbols).toEqual(['BINANCE:SPOT:BTCUSDT', 'EXNESS:FOREX:XAUUSD']);
    expect(webRes.merged.preferences.selectedSymbol).toBe('XAUUSD');

    // 2. Zero http://127.0.0.1 calls on Web runtime across Scanner/Options/Alerts APIs
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('127.0.0.1')) {
        throw new Error(`Unexpected localhost call on Web: ${url}`);
      }
      return new Response('[]', { status: 200 });
    });
    window.insiderview = createWebBridge();
    const [scriptsRes, aiCfg, wallScan, optChain] = await Promise.all([
      backendClient.fetchPythonScripts(),
      backendClient.fetchAiConfig(),
      backendClient.fetchOptionWallScan({ market: 'ALL' }),
      backendClient.fetchOptionChain({ underlying: 'BTC', provider: 'DERIBIT' }),
    ]);
    expect(Array.isArray(scriptsRes.scripts)).toBe(true);
    expect(aiCfg.defaultMode).toBe('normal');
    expect(wallScan.results).toEqual([]);
    expect(optChain.status).toBe('UNAVAILABLE');
    const localhostCalls = fetchSpy.mock.calls.filter((c) => String(c[0]).includes('127.0.0.1'));
    expect(localhostCalls).toHaveLength(0);

    // 3. Stream ref-counting: subscribe returns streamState + channelName, and OrderBook/secondary unmount keeps primary stream alive
    const sub1 = await window.insiderview.stream!.subscribe({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '15m',
      ownerId: 'primary-chart',
    });
    expect(sub1.ok).toBe(true);
    expect(sub1.streamState).toBe('CONNECTING');
    expect(sub1.channelName).toBe('BTCUSDT@kline_15m');

    await window.insiderview.stream!.subscribe({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1m',
      ownerId: 'orderbook-panel',
    });
    await window.insiderview.stream!.unsubscribe({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      ownerId: 'orderbook-panel',
    });
    const leasesAfterOrderbook = await window.insiderview.stream!.getLeases!();
    expect(leasesAfterOrderbook.count).toBe(1);

    // 4. Timeframe duration & Monday-aligned 1W / 1M buckets
    expect(timeframeToMs('2h')).toBe(7_200_000);
    expect(timeframeToMs('6h')).toBe(21_600_000);
    expect(timeframeToMs('12h')).toBe(43_200_000);
    expect(timeframeToMs('1M')).toBe(2_592_000_000);
    // Thursday Dec 10, 2026 12:00 UTC -> must align to Monday Dec 7, 2026 00:00 UTC (getUTCDay() === 1)
    const alignedWeek = alignCandleBucketOpenMs(Date.UTC(2026, 11, 10, 12, 0, 0), '1W');
    expect(new Date(alignedWeek).getUTCDay()).toBe(1);
    expect(alignedWeek).toBe(Date.UTC(2026, 11, 7, 0, 0, 0));
    expect(alignCandleBucketOpenMs(Date.UTC(2026, 11, 18, 9, 30, 0), '1M')).toBe(Date.UTC(2026, 11, 1, 0, 0, 0));

    // 5. AI followUps preserved through backendClient.sendAiChat in default auto mode
    const aiAuto = await backendClient.sendAiChat({ message: 'Explain ETH vs RTH', mode: 'auto' });
    expect(aiAuto.ok).toBe(true);
    expect(Array.isArray(aiAuto.followUps)).toBe(true);
    expect((aiAuto.followUps || []).length).toBeGreaterThan(0);

    // 6. Clean release of primary stream
    await window.insiderview.stream!.releaseOwner!({ ownerId: 'primary-chart' });
    expect((await window.insiderview.stream!.getLeases!()).count).toBe(0);
  });
});
