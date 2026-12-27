import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleWorkerRequest } from '../../cloudflare/worker/src/index';
import workerDefault from '../../cloudflare/worker/src/index';
import { signJwt } from '../../cloudflare/worker/src/auth';
import type { D1DatabaseLike, WorkerEnv } from '../../cloudflare/worker/src/types';
import { useAppStore } from '../store/useAppStore';
import { scrubSensitiveDiagnosticData, scrubSensitiveString } from '../utils/diagnosticsExport';
import { isMobileJwtExpired } from '../mobile/MobileAuthGate';
import { evaluateIndicatorAlertCondition } from '../utils/alertEngine';
import type { CanonicalCandle, PriceAlertItem } from '../types/market';

function createWave2MockDb() {
  const executedSqls: Array<{ query: string; binds: unknown[] }> = [];
  const db: D1DatabaseLike = {
    prepare(query: string) {
      let bound: unknown[] = [];
      const stmt: ReturnType<D1DatabaseLike['prepare']> = {
        bind(...values: unknown[]) {
          bound = values;
          return stmt;
        },
        async first<T>() {
          if (query.includes('SELECT id, email, display_name, created_at_ms FROM users')) {
            return {
              id: bound[0],
              email: 'trader@example.com',
              display_name: 'Trader One',
              created_at_ms: 1700000000000,
              password_hash: 'SECRET_HASH_MUST_NEVER_BE_EXPORTED',
            } as T;
          }
          if (query.includes('SELECT email FROM users WHERE id = ?')) {
            return { email: 'trader@example.com' } as T;
          }
          return null as T | null;
        },
        async all<T>() {
          if (query.includes('FROM sync_entities WHERE user_id = ?')) {
            return {
              results: [
                {
                  entity_type: 'watchlist',
                  entity_key: 'default',
                  payload_json: JSON.stringify({ symbols: ['BTCUSDT', 'RELIANCE'] }),
                  deleted: 0,
                  updated_at_ms: 1700000001000,
                },
              ] as T[],
              success: true,
            };
          }
          if (query.includes('FROM user_broker_connections WHERE user_id = ?')) {
            return {
              results: [
                {
                  broker_id: 'dhan',
                  status: 'connected',
                  verified: 1,
                  is_primary: 1,
                  connect_mode: 'manual',
                  client_label: '1100****56',
                  connected_at_ms: 1700000002000,
                  updated_at_ms: 1700000002000,
                },
              ] as T[],
              success: true,
            };
          }
          return { results: [] as T[], success: true };
        },
        async run() {
          executedSqls.push({ query, binds: bound });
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
  return { db, executedSqls };
}

function makeFakeJwt(payloadObj: Record<string, unknown>): string {
  const toB64Url = (s: string) =>
    Buffer.from(s, 'utf-8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${toB64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${toB64Url(JSON.stringify(payloadObj))}.sig`;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Wave 2 — Cloud Worker, Web Terminal, Logout Isolation, Desktop Flows & DPDP/SEBI Compliance', () => {
  it('enforces CSP on legal HTML routes, exports DPDP data without secrets, and erases all auth/rate-limit/vote tables on deletion', async () => {
    const { db, executedSqls } = createWave2MockDb();
    const secret = 'wave2-test-jwt-secret-32-chars-min';
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: secret,
      JWT_ISSUER: 'insiderview-cloud',
    };
    const jwt = await signJwt(
      { sub: 'usr_w2_1', email: 'trader@example.com', name: 'Trader One', iss: 'insiderview-cloud' },
      secret,
    );

    // 1. /privacy, /terms, /account-delete include strict CSP + DPDP Grievance Officer & export info
    const privRes = await handleWorkerRequest(new Request('https://api.insiderview.dev/privacy'), env);
    expect(privRes.status).toBe(200);
    expect(privRes.headers.get('Content-Security-Policy')).toContain("default-src 'none'");
    expect(privRes.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'");
    const privHtml = await privRes.text();
    expect(privHtml).toContain('DPDP');
    expect(privHtml).toContain('grievance@insiderview.app');
    expect(privHtml).toContain('/api/auth/account/export');

    const termsRes = await handleWorkerRequest(new Request('https://api.insiderview.dev/terms'), env);
    expect(termsRes.status).toBe(200);
    expect(termsRes.headers.get('Content-Security-Policy')).toContain("default-src 'none'");

    const delHtmlRes = await handleWorkerRequest(new Request('https://api.insiderview.dev/account-delete'), env);
    expect(delHtmlRes.status).toBe(200);
    expect(delHtmlRes.headers.get('Content-Security-Policy')).toContain("connect-src 'self'");

    // 2. GDPR / DPDP data portability export returns user data with ZERO password_hash or encrypted_payload
    const expRes = await handleWorkerRequest(
      new Request('https://api.insiderview.dev/api/auth/account/export', {
        method: 'GET',
        headers: { Authorization: `Bearer ${jwt}` },
      }),
      env,
    );
    expect(expRes.status).toBe(200);
    const expJson = (await expRes.json()) as Record<string, unknown>;
    expect(expJson.ok).toBe(true);
    const serialized = JSON.stringify(expJson);
    expect(serialized).toContain('trader@example.com');
    expect(serialized).toContain('1100****56');
    expect(serialized).not.toContain('password_hash');
    expect(serialized).not.toContain('SECRET_HASH_MUST_NEVER_BE_EXPORTED');
    expect(serialized).not.toContain('encrypted_payload');

    // 3. Permanent account deletion wipes oauth_pending_sessions, oauth_session_refresh_tokens, broker_request_votes & security_rate_limits
    const delRes = await handleWorkerRequest(
      new Request('https://api.insiderview.dev/api/auth/account', {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmText: 'DELETE' }),
      }),
      env,
    );
    expect(delRes.status).toBe(200);
    const sqlList = executedSqls.map((s) => s.query).join('\n');
    expect(sqlList).toContain('DELETE FROM oauth_pending_sessions');
    expect(sqlList).toContain('DELETE FROM oauth_session_refresh_tokens');
    expect(sqlList).toContain('DELETE FROM broker_request_votes');
    expect(sqlList).toContain('DELETE FROM security_rate_limits');
  });

  it('prevents cron alert duplication on 6-hour tick, bounds JSON payloads, and adds D1 indexes migration', async () => {
    const { db, executedSqls } = createWave2MockDb();
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: 'wave2-test-jwt-secret-32-chars-min',
      JWT_ISSUER: 'insiderview-cloud',
      FCM_SERVICE_ACCOUNT_JSON: JSON.stringify({
        project_id: 'test-proj',
        client_email: 'fcm@test.iam.gserviceaccount.com',
        private_key: 'fake',
      }),
    };

    // 0 */6 * * * cron must NOT query push_device_tokens for background alerts (*/5 * * * * owns it);
    // 90-day stale token DELETE cleanup is permitted.
    await workerDefault.scheduled({ scheduledTime: Date.now(), cron: '0 */6 * * *' }, env);
    const sixHourQueries = executedSqls.map((s) => s.query).join('\n');
    expect(sixHourQueries).not.toMatch(/SELECT[\s\S]*FROM push_device_tokens/i);

    // Oversized JSON payload (>1 MB on non-sync endpoint) is safely rejected instead of OOM-parsing
    const hugeBody = JSON.stringify({ confirmText: 'DELETE', pad: 'x'.repeat(1_200_000) });
    const jwt = await signJwt(
      { sub: 'usr_w2_big', email: 'big@example.com', name: 'Big', iss: 'insiderview-cloud' },
      env.JWT_SECRET!,
    );
    const bigRes = await handleWorkerRequest(
      new Request('https://api.insiderview.dev/api/auth/account', {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' },
        body: hugeBody,
      }),
      env,
    );
    expect(bigRes.status).toBe(400);

    // Verify 0013 migration & wrangler.toml trace sampling
    const mig0013 = fs.readFileSync(
      path.resolve(process.cwd(), 'cloudflare/worker/migrations/0013_wave2_hardening_indexes.sql'),
      'utf-8',
    );
    expect(mig0013).toContain('CREATE TABLE IF NOT EXISTS coindcx_order_idempotency');
    expect(mig0013).toContain('idx_push_device_tokens_token');
    expect(mig0013).toContain('idx_sync_entities_user_type_updated');

    const wranglerToml = fs.readFileSync(
      path.resolve(process.cwd(), 'cloudflare/worker/wrangler.toml'),
      'utf-8',
    );
    expect(wranglerToml).toContain('head_sampling_rate = 0.1');
  });

  it('wipes all user-local trading/journal/alert/Telegram state on logout and scrubs PII/paths/Bearer tokens in diagnostics', () => {
    // Seed User A local trading & Telegram state
    useAppStore.setState({
      connectedTradingAccount: 'FYERS',
      telegramAlertConfig: { enabled: true, botToken: '999:SECRET_TG', chatId: '123456' },
      alerts: [
        {
          id: 'al-1',
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          displayName: 'BTC Alert',
          targetPrice: 100000,
          condition: 'crossing_up',
          triggerMode: 'once',
          playSound: true,
          showToast: true,
          status: 'ACTIVE',
          createdAtMs: Date.now(),
        },
      ],
      liveOrders: [
        {
          id: 'ord-1',
          broker: 'FYERS',
          symbol: 'RELIANCE',
          instrumentId: 'FYERS:RELIANCE',
          side: 'BUY',
          orderType: 'MARKET',
          qty: 1,
          price: 2900,
          stopLoss: null,
          takeProfit: null,
          currency: 'INR',
          status: 'OPEN',
          createdAtMs: Date.now(),
        },
      ],
    });

    // Logout must wipe all in-memory user trading/alert/Telegram data cleanly
    useAppStore.getState().clearAuthSessionAndResetWorkspace();
    const after = useAppStore.getState();
    expect(after.connectedTradingAccount).toBe('NONE');
    expect(after.telegramAlertConfig.botToken).toBe('');
    expect(after.telegramAlertConfig.chatId).toBe('');
    expect(after.alerts).toHaveLength(0);
    expect(after.liveOrders).toHaveLength(0);

    // Diagnostics scrubber must redact PII keys AND inline secrets/emails/OS user paths
    const scrubbed = scrubSensitiveDiagnosticData({
      email: 'alice@example.com',
      userId: 'u_12345',
      accountId: 'ACC_999',
      logLine:
        'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abc.def failed reading C:\\Users\\Vishal143\\AppData\\file.db for bob@test.io?access_token=topsecret123',
      posixPath: '/Users/alice/Documents/keys.json',
    });
    expect(scrubbed.email).toBe('[REDACTED]');
    expect(scrubbed.userId).toBe('[REDACTED]');
    expect(scrubbed.accountId).toBe('[REDACTED]');
    expect(scrubbed.logLine).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(scrubbed.logLine).not.toContain('Vishal143');
    expect(scrubbed.logLine).not.toContain('bob@test.io');
    expect(scrubbed.logLine).not.toContain('topsecret123');
    expect(scrubbed.posixPath).not.toContain('/Users/alice/');
    expect(scrubSensitiveString('Bearer my.jwt.tok')).toBe('Bearer [REDACTED]');
  });

  it('decodes UTF-8 display names cleanly in isMobileJwtExpired, fails closed on missing exp, and enforces indicator alert repeat cooldown', () => {
    const futureSec = Math.floor(Date.now() / 1000) + 3600;
    const pastSec = Math.floor(Date.now() / 1000) - 60;

    // Non-ASCII UTF-8 display name (Devanagari / emoji) must NOT throw or false-expire
    const utf8ValidJwt = makeFakeJwt({ sub: 'u1', name: 'विशाल 🚀', exp: futureSec });
    expect(isMobileJwtExpired(utf8ValidJwt)).toBe(false);

    const utf8ExpiredJwt = makeFakeJwt({ sub: 'u1', name: 'विशाल', exp: pastSec });
    expect(isMobileJwtExpired(utf8ExpiredJwt)).toBe(true);

    // Missing exp claim must fail closed (expired = true)
    const missingExpJwt = makeFakeJwt({ sub: 'u1', name: 'NoExp' });
    expect(isMobileJwtExpired(missingExpJwt)).toBe(true);

    // Indicator repeat `every_time` alert must respect 60s forming-bar cooldown
    const candles: CanonicalCandle[] = Array.from({ length: 30 }, (_, i) => ({
      symbol: 'BTCUSDT',
      timeframe: '1m',
      openTimeMs: 1700000000000 + i * 60_000,
      closeTimeMs: 1700000059999 + i * 60_000,
      open: 100 + i,
      high: 102 + i,
      low: 99 + i,
      close: 101 + i,
      volume: 1000,
      isComplete: true,
      source: 'REST_HISTORY',
      ingestedAt: new Date(1700000059999 + i * 60_000).toISOString(),
    }));
    const now = Date.now();
    const recentAlert: PriceAlertItem = {
      id: 'ind-1',
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      displayName: 'RSI 70',
      targetPrice: 70,
      condition: 'crossing_up',
      triggerMode: 'every_time',
      playSound: true,
      showToast: true,
      sourceKind: 'indicator_rsi',
      indicatorPeriod: 14,
      indicatorThreshold: 70,
      status: 'ACTIVE',
      createdAtMs: now - 120_000,
      triggeredAtMs: now - 5_000, // triggered 5s ago -> must be in cooldown!
    };
    const evalRes = evaluateIndicatorAlertCondition(recentAlert, candles, now);
    expect(evalRes.triggered).toBe(false);
    expect(evalRes.detail).toBe('cooldown_active');
  });

  it('verifies hardened Web headers/SW/WebBridge, Desktop IPC fixes, SEBI disclaimers, and THIRD-PARTY-NOTICES', () => {
    const headersFile = fs.readFileSync(path.resolve(process.cwd(), 'public/_headers'), 'utf-8');
    expect(headersFile).toContain("form-action 'self'");
    expect(headersFile).not.toContain("connect-src 'self' https: wss:;");
    expect(headersFile).toContain('https://fapi.binance.com');

    const swFile = fs.readFileSync(path.resolve(process.cwd(), 'public/sw.js'), 'utf-8');
    expect(swFile).toContain("event.data.type === 'SKIP_WAITING'");
    expect(swFile).toContain('MAX_SHELL_CACHE_ENTRIES');
    expect(swFile).toContain('vendor-react');

    const webBridge = fs.readFileSync(path.resolve(process.cwd(), 'src/web/installWebBridge.ts'), 'utf-8');
    expect(webBridge).toContain('https://fapi.binance.com/fapi/v1/depth');
    expect(webBridge).toContain('/api/market/depth?symbol=');
    expect(webBridge).toContain('linkChannel?.close()');
    expect(webBridge).toContain('existing[existing.length - 1] = merged;');

    const ipcHandlers = fs.readFileSync(path.resolve(process.cwd(), 'electron/ipc-handlers.ts'), 'utf-8');
    expect(ipcHandlers).toContain('setStorageQuotaGb(clampedQuotaGb)');
    expect(ipcHandlers).toContain("params?.tabType === 'calendar'");
    expect(ipcHandlers).toContain("params?.tabType === 'cot'");

    const securityTs = fs.readFileSync(path.resolve(process.cwd(), 'electron/security.ts'), 'utf-8');
    expect(securityTs).toContain('https://api.telegram.org');

    const quantReport = fs.readFileSync(path.resolve(process.cwd(), 'src/components/ai/QuantReportModal.tsx'), 'utf-8');
    expect(quantReport).toContain('quant-report-disclaimer');
    expect(quantReport).toContain('SEBI-registered');

    const quantPanel = fs.readFileSync(path.resolve(process.cwd(), 'src/components/ai/QuantAgentPanel.tsx'), 'utf-8');
    expect(quantPanel).toContain('quant-panel-disclaimer');

    const aiModal = fs.readFileSync(path.resolve(process.cwd(), 'src/components/ai/AiAssistantModal.tsx'), 'utf-8');
    expect(aiModal).toContain('ai-assistant-disclaimer');

    const testerPanel = fs.readFileSync(path.resolve(process.cwd(), 'src/components/ai/BottomStrategyTesterPanel.tsx'), 'utf-8');
    expect(testerPanel).toContain('strategy-tester-disclaimer');

    const notices = fs.readFileSync(path.resolve(process.cwd(), 'THIRD-PARTY-NOTICES.md'), 'utf-8');
    expect(notices).toContain('DuckDB');
    expect(notices).toContain('Electron');
  });
});
