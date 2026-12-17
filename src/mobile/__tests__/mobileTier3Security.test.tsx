import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { permanentlyDeleteUserAccount } from '../../../cloudflare/worker/src/accountCompliance';
import { connectCoinDcxLiveAccount } from '../../../cloudflare/worker/src/coindcxTrading';
import { handleWorkerRequest } from '../../../cloudflare/worker/src/index';
import {
  appendSecurityAuditEvent,
  listSecurityAuditEvents,
  refundPreTradeRiskQuota,
  reservePreTradeRiskQuota,
} from '../../../cloudflare/worker/src/tier3Security';
import {
  decryptBrokerCredentials,
  decryptBrokerCredentialsDetailed,
  encryptBrokerCredentials,
  getVaultEncryptionMode,
  needsVaultReEncryption,
} from '../../../cloudflare/worker/src/userBrokers';
import type { D1DatabaseLike, D1PreparedStatementLike, WorkerEnv } from '../../../cloudflare/worker/src/types';
import { CloudSyncClient, sharedCloudSyncClient } from '../../services/cloudSyncClient';
import { MobileCoinDcxConnectModal } from '../MobileCoinDcxConnectModal';
import { MobileMenuScreen, type MobilePalette } from '../MobileScreens';

function createRealSqliteD1(): { db: D1DatabaseLike; raw: DatabaseSync } {
  const raw = new DatabaseSync(':memory:');
  for (const mig of [
    '0001_init.sql',
    '0002_ohlc_hot_buffer.sql',
    '0003_auth_otp_and_oauth.sql',
    '0004_telemetry_and_push.sql',
    '0005_fyers_token_cache.sql',
    '0006_user_broker_connections.sql',
    '0007_tier1_security.sql',
    '0008_tier2_security.sql',
    '0009_tier3_vault_risk_audit.sql',
  ]) {
    const sql = fs.readFileSync(path.resolve(process.cwd(), 'cloudflare/worker/migrations', mig), 'utf-8');
    raw.exec(sql);
  }
  const db: D1DatabaseLike = {
    prepare(query: string): D1PreparedStatementLike {
      let bound: unknown[] = [];
      const stmt: D1PreparedStatementLike = {
        bind(...values: unknown[]) {
          bound = values;
          return stmt;
        },
        async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
          const row = raw.prepare(query).get(...(bound as never[])) as Record<string, unknown> | undefined;
          if (!row) return null;
          if (colName) return (row[colName] as T) ?? null;
          return row as T;
        },
        async all<T = Record<string, unknown>>() {
          const results = raw.prepare(query).all(...(bound as never[])) as T[];
          return { results, success: true };
        },
        async run() {
          const info = raw.prepare(query).run(...(bound as never[]));
          return { success: true, meta: { changes: Number(info.changes ?? 0) } };
        },
      };
      return stmt;
    },
    async batch<T = unknown>(statements: D1PreparedStatementLike[]): Promise<T[]> {
      const out: T[] = [];
      for (const s of statements) out.push((await s.run()) as T);
      return out;
    },
  };
  return { db, raw };
}

const TEST_PALETTE: MobilePalette = {
  bg: '#0B0F19',
  surface: '#111827',
  surfaceAlt: '#1F2937',
  inputBg: '#0F172A',
  border: '#1F2937',
  borderStrong: '#334155',
  text: '#E2E8F0',
  textStrong: '#F8FAFC',
  muted: '#94A3B8',
  accent: '#3B82F6',
  accentSoft: 'rgba(59,130,246,0.14)',
  accentText: '#60A5FA',
  green: '#10B981',
  red: '#EF4444',
  legendBg: 'rgba(15,23,42,0.85)',
};

const WORKER_ORIGIN = 'https://insiderview-cloud-sync.insiderview-app.workers.dev';
const JWT_SECRET_A = 'tier3-jwt-secret-alpha-0123456789abcdef';
const JWT_SECRET_B = 'tier3-jwt-secret-rotated-fedcba9876543210';
const VMK_A = 'tier3-vault-master-key-alpha-0123456789abcdef';
const VMK_B = 'tier3-vault-master-key-rotated-fedcba9876543210';

describe('Tier 3 Backend Vault Isolation, Risk Caps, Audit Log & CI Security (Deep-Audited)', () => {
  afterEach(() => {
    delete (window as unknown as { Capacitor?: unknown }).Capacitor;
    sharedCloudSyncClient.logout({ skipRemoteRevoke: true });
    try {
      localStorage.clear();
      sessionStorage.clear();
    } catch {
      // ignore in non-DOM envs
    }
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('uses HKDF v3 vault with userId+brokerId AAD, rejects short VMK, handles malformed base64 safely, and flags PREV-key lazy rotation', async () => {
    const legacyEnv = { DB: {} as D1DatabaseLike, JWT_SECRET: JWT_SECRET_A } as WorkerEnv;
    expect(getVaultEncryptionMode(legacyEnv)).toBe('legacy_jwt_fallback');

    const legacyCipher = await encryptBrokerCredentials(
      legacyEnv,
      'user_1',
      { apiKey: 'legacy_key_123456', apiSecret: 'legacy_sec_abcdef' },
      'coindcx_live',
    );
    expect(legacyCipher.startsWith('v1:')).toBe(true);

    // Explicitly misconfigured short VAULT_MASTER_KEY MUST fail loudly instead of silently downgrading
    const weakVmkEnv = { DB: {} as D1DatabaseLike, JWT_SECRET: JWT_SECRET_A, VAULT_MASTER_KEY: 'short' } as WorkerEnv;
    await expect(
      encryptBrokerCredentials(weakVmkEnv, 'user_1', { apiKey: 'a', apiSecret: 'b' }, 'coindcx_live'),
    ).rejects.toThrow(/too short/i);

    // Upgrade env to dedicated VAULT_MASTER_KEY -> legacy v1 rows still decrypt AND flag needsReEncrypt
    const vmkEnv = {
      DB: {} as D1DatabaseLike,
      JWT_SECRET: JWT_SECRET_A,
      VAULT_MASTER_KEY: VMK_A,
    } as WorkerEnv;
    expect(getVaultEncryptionMode(vmkEnv)).toBe('dedicated_vmk');
    expect(needsVaultReEncryption(vmkEnv, legacyCipher)).toBe(true);
    const decryptedLegacy = await decryptBrokerCredentialsDetailed(vmkEnv, 'user_1', legacyCipher, 'coindcx_live');
    expect(decryptedLegacy.data?.apiKey).toBe('legacy_key_123456');
    expect(decryptedLegacy.needsReEncrypt).toBe(true);

    // New encryptions use v3:<kid8>: HKDF-SHA256 with strict userId + brokerId AAD binding
    const v3Cipher = await encryptBrokerCredentials(
      vmkEnv,
      'user_1',
      { apiKey: 'vmk_key_999999', apiSecret: 'vmk_sec_zzzzzz' },
      'coindcx_live',
    );
    expect(/^v3:[0-9a-f]{8}:/.test(v3Cipher)).toBe(true);
    expect(needsVaultReEncryption(vmkEnv, v3Cipher)).toBe(false);

    // Cross-user AND same-user cross-broker ciphertext swaps MUST fail AES-GCM AAD check!
    expect(await decryptBrokerCredentials(vmkEnv, 'user_2', v3Cipher, 'coindcx_live')).toBeNull();
    expect(await decryptBrokerCredentials(vmkEnv, 'user_1', v3Cipher, 'fyers')).toBeNull();

    // Malformed base64 payload returns null cleanly instead of throwing 500
    expect(await decryptBrokerCredentials(vmkEnv, 'user_1', 'v3:deadbeef:!!!bad!!!:!!!ct!!!', 'coindcx_live')).toBeNull();
    expect(await decryptBrokerCredentials(vmkEnv, 'user_1', 'v2:vmk:!!!bad!!!:!!!ct!!!', 'coindcx_live')).toBeNull();

    // Rotating JWT_SECRET does NOT break VAULT_MASTER_KEY-encrypted credentials
    const rotatedJwtEnv = {
      DB: {} as D1DatabaseLike,
      JWT_SECRET: JWT_SECRET_B,
      VAULT_MASTER_KEY: VMK_A,
    } as WorkerEnv;
    const afterJwtRotate = await decryptBrokerCredentialsDetailed(rotatedJwtEnv, 'user_1', v3Cipher, 'coindcx_live');
    expect(afterJwtRotate.data?.apiKey).toBe('vmk_key_999999');
    expect(afterJwtRotate.needsReEncrypt).toBe(false);

    // Zero-downtime VAULT_MASTER_KEY rotation via VAULT_MASTER_KEY_PREV decrypts AND flags needsReEncrypt: true!
    const rotatedVmkEnv = {
      DB: {} as D1DatabaseLike,
      JWT_SECRET: JWT_SECRET_B,
      VAULT_MASTER_KEY: VMK_B,
      VAULT_MASTER_KEY_PREV: VMK_A,
    } as WorkerEnv;
    const afterVmkRotate = await decryptBrokerCredentialsDetailed(rotatedVmkEnv, 'user_1', v3Cipher, 'coindcx_live');
    expect(afterVmkRotate.data?.apiKey).toBe('vmk_key_999999');
    expect(afterVmkRotate.needsReEncrypt).toBe(true);
  });

  it('enforces server Withdraw-OFF, atomic parallel daily quota, fail-closed D1 risk checks, and full-history v2 audit tamper/deletion detection', async () => {
    const { db, raw } = createRealSqliteD1();
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: JWT_SECRET_A,
      VAULT_MASTER_KEY: VMK_A,
      JWT_ISSUER: 'insiderview-cloud',
    };

    const regRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.31', 'X-Device-Id': 'dev-risk-1' },
        body: JSON.stringify({ email: 'riskcap@insiderview.in', password: 'StrongPassword#2026' }),
      }),
      env,
    );
    expect(regRes.status).toBe(201);
    const { token, user } = (await regRes.json()) as { token: string; user: { id: string } };

    // 1. Server-side mandatory Withdraw-OFF attestation rejects missing/false confirmation!
    const unattestedConn = await connectCoinDcxLiveAccount(env, user.id, {
      apiKey: 'valid-api-key-123456',
      apiSecret: 'valid-api-secret-abcdef',
      withdrawDisabledConfirmed: false,
    });
    expect(unattestedConn.status).toBe(400);
    expect(unattestedConn.body.error).toMatch(/Withdrawal permission is DISABLED/i);

    // 2. Configure strict risk caps (also verify invalid boolean/empty killSwitchHours is rejected!)
    const saveCapsRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/security/risk-caps`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'X-Device-Id': 'dev-risk-1' },
        body: JSON.stringify({
          enabled: true,
          maxOrderNotionalInr: 25_000,
          maxDailyOrderNotionalInr: 40_000,
          maxDailyOrders: 2,
          maxLeverage: 15,
        }),
      }),
      env,
    );
    expect(saveCapsRes.status).toBe(200);

    // Invalid perOrder > daily OR boolean killSwitchHours rejected with 400
    const badCapRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/security/risk-caps`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ killSwitchHours: false }),
      }),
      env,
    );
    expect(badCapRes.status).toBe(400);

    // 3. Leverage > 15x, non-finite notional, and per-order > ₹25k all blocked
    const levBlocked = await reservePreTradeRiskQuota(env, user.id, {
      symbol: 'B-BTC_USDT',
      marketType: 'FUTURES',
      side: 'BUY',
      orderNotionalInr: 10_000,
      leverage: 25,
    });
    expect(levBlocked.allowed).toBe(false);
    expect(levBlocked.status).toBe(400);

    const nanBlocked = await reservePreTradeRiskQuota(env, user.id, {
      symbol: 'ETHBTC',
      marketType: 'SPOT',
      side: 'BUY',
      orderNotionalInr: Number.NaN,
      leverage: null,
    });
    expect(nanBlocked.allowed).toBe(false);
    expect(nanBlocked.status).toBe(503);

    // 4. Atomic parallel burst: 5 concurrent ₹15,000 orders against maxDailyOrders=2 & maxDailyNotional=₹40,000 -> ONLY 2 allowed!
    const burstResults = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        reservePreTradeRiskQuota(env, user.id, {
          symbol: 'B-BTC_USDT',
          marketType: 'FUTURES',
          side: 'BUY',
          orderNotionalInr: 15_000,
          leverage: 10,
          deviceId: `dev-burst-${idx}`,
        }),
      ),
    );
    const allowedBurst = burstResults.filter((r) => r.allowed);
    const blockedBurst = burstResults.filter((r) => !r.allowed);
    expect(allowedBurst.length).toBe(2);
    expect(blockedBurst.length).toBe(3);

    // Refund 1 rejected order -> 1 more order of ₹10,000 is allowed (total 2 orders, ₹25k <= ₹40k)
    await refundPreTradeRiskQuota(env, allowedBurst[1].reservation);
    const afterRefund = await reservePreTradeRiskQuota(env, user.id, {
      symbol: 'B-ETH_USDT',
      marketType: 'FUTURES',
      side: 'BUY',
      orderNotionalInr: 10_000,
      leverage: 5,
    });
    expect(afterRefund.allowed).toBe(true);

    // 5. Activate 24h Kill Switch -> blocks even ₹500 order with 403
    const ksRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/security/risk-caps`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ killSwitchHours: 24 }),
      }),
      env,
    );
    expect(ksRes.status).toBe(200);
    const ksBlocked = await reservePreTradeRiskQuota(env, user.id, {
      symbol: 'B-BTC_USDT',
      marketType: 'FUTURES',
      side: 'BUY',
      orderNotionalInr: 500,
      leverage: 2,
    });
    expect(ksBlocked.allowed).toBe(false);
    expect(ksBlocked.status).toBe(403);

    // 6. Fail-closed on real D1 failure during pre-trade risk check!
    const brokenDb: D1DatabaseLike = {
      prepare() {
        return {
          bind() {
            return this;
          },
          async first() {
            throw new Error('D1_ERROR: transient database outage');
          },
          async all() {
            throw new Error('D1_ERROR: transient database outage');
          },
          async run() {
            throw new Error('D1_ERROR: transient database outage');
          },
        };
      },
      async batch() {
        throw new Error('D1_ERROR: transient database outage');
      },
    };
    const brokenEnv: WorkerEnv = { ...env, DB: brokenDb };
    const failClosedRisk = await reservePreTradeRiskQuota(brokenEnv, user.id, {
      symbol: 'B-BTC_USDT',
      marketType: 'FUTURES',
      side: 'BUY',
      orderNotionalInr: 500,
      leverage: 2,
    });
    expect(failClosedRisk.allowed).toBe(false);
    expect(failClosedRisk.status).toBe(503);

    // Audit log DB failure ALSO fails closed (`ok: false, chainValid: false`)!
    const brokenAudit = await listSecurityAuditEvents(brokenEnv, user.id, 20);
    expect(brokenAudit.ok).toBe(false);
    expect(brokenAudit.chainValid).toBe(false);

    // 7. Audit chain v2 verifies VALID before tampering, detects `device_id` tamper, AND detects prefix deletion!
    await appendSecurityAuditEvent(env, {
      userId: user.id,
      eventType: 'COINDCX_ORDER_PLACED',
      summary: 'Pipe | delimiter | safe test',
      metadata: { notionalInr: 10_000 },
      ipHash: 'ip_forensic_1',
      deviceId: 'dev_forensic_1',
    });
    const auditOk = await listSecurityAuditEvents(env, user.id, 20);
    expect(auditOk.ok).toBe(true);
    expect(auditOk.chainValid).toBe(true);
    expect(auditOk.events[0].entryHash.startsWith('v2:')).toBe(true);

    // Tamper forensic `device_id` on latest row -> MUST break v2 chain!
    raw
      .prepare(`UPDATE security_audit_logs SET device_id = 'spoofed-dev' WHERE id = ?`)
      .run(auditOk.events[0].id);
    expect((await listSecurityAuditEvents(env, user.id, 20)).chainValid).toBe(false);

    // Restore device_id, then delete row seq=1 (prefix deletion!) -> MUST STILL fail chain verification!
    raw
      .prepare(`UPDATE security_audit_logs SET device_id = 'dev_forensic_1' WHERE id = ?`)
      .run(auditOk.events[0].id);
    expect((await listSecurityAuditEvents(env, user.id, 20)).chainValid).toBe(true);
    raw.prepare(`DELETE FROM security_audit_logs WHERE user_id = ? AND seq = 1`).run(user.id);
    expect((await listSecurityAuditEvents(env, user.id, 20)).chainValid).toBe(false);
  });

  it('seeds baseline device on registration, rate-limits new-device alert emails, sends X-Device-Id on all auth endpoints, cleans push token on expired-JWT logout, and aborts account erasure safely', async () => {
    const { db, raw } = createRealSqliteD1();
    const sentEmails: Array<{ to: string[]; subject: string }> = [];
    const mockFetch = async (input: string, init?: RequestInit) => {
      if (input.includes('api.resend.com/emails')) {
        sentEmails.push(JSON.parse(String(init?.body || '{}')) as { to: string[]; subject: string });
        return new Response(JSON.stringify({ id: `em_${sentEmails.length}` }), { status: 200 });
      }
      return new Response('ok', { status: 200 });
    };
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: JWT_SECRET_A,
      VAULT_MASTER_KEY: VMK_A,
      RESEND_API_KEY: 're_test_key_12345',
    };

    // Register from Device A -> seeds user_known_devices baseline!
    const regRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/register`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.40',
          'X-Device-Id': 'pixel-9-pro-device-a',
          'X-Client-Platform': 'android-direct',
        },
        body: JSON.stringify({ email: 'alertme@insiderview.in', password: 'StrongPassword#2026', displayName: 'Vishal' }),
      }),
      env,
      mockFetch,
    );
    expect(regRes.status).toBe(201);
    const { refreshToken, user } = (await regRes.json()) as {
      token: string;
      refreshToken: string;
      user: { id: string };
    };
    expect(sentEmails.length).toBe(0);

    // Login from SAME Device A -> 0 alert emails
    const loginSame = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '203.0.113.11',
          'X-Device-Id': 'pixel-9-pro-device-a',
        },
        body: JSON.stringify({ email: 'alertme@insiderview.in', password: 'StrongPassword#2026' }),
      }),
      env,
      mockFetch,
    );
    expect(loginSame.status).toBe(200);
    expect(sentEmails.length).toBe(0);

    // Very first login from UNRECOGNIZED Device B immediately alerts because registration seeded Device A!
    // Also rate-limit: 5 distinct unrecognized devices fire at most 3 Resend alert emails per hour!
    for (let i = 1; i <= 5; i += 1) {
      const r = await handleWorkerRequest(
        new Request(`${WORKER_ORIGIN}/api/auth/login`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'CF-Connecting-IP': `203.0.113.${50 + i}`,
            'X-Device-Id': `attacker-device-${i}`,
          },
          body: JSON.stringify({ email: 'alertme@insiderview.in', password: 'StrongPassword#2026' }),
        }),
        env,
        mockFetch,
      );
      expect(r.status).toBe(200);
    }
    expect(sentEmails.length).toBe(3);

    // Expired-JWT logout with refreshToken + X-Device-Id ALSO cleans push_device_tokens!
    raw
      .prepare(
        `INSERT INTO push_device_tokens (user_id, device_id, platform, push_token, app_version, created_at_ms, updated_at_ms)
         VALUES (?, ?, 'android', 'fcm_tok_123', '0.2.0', ?, ?)`,
      )
      .run(user.id, 'pixel-9-pro-device-a', Date.now(), Date.now());
    const expiredLogoutRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/logout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer invalid.expired.jwt',
          'X-Device-Id': 'pixel-9-pro-device-a',
        },
        body: JSON.stringify({ refreshToken }),
      }),
      env,
      mockFetch,
    );
    expect(expiredLogoutRes.status).toBe(200);
    const remainingPush = raw
      .prepare(`SELECT COUNT(*) AS cnt FROM push_device_tokens WHERE user_id = ? AND device_id = ?`)
      .get(user.id, 'pixel-9-pro-device-a') as { cnt: number };
    expect(Number(remainingPush.cnt)).toBe(0);

    // Client auth header parity (X-Device-Id sent on OTP verify, password reset, Google OAuth init/poll) & offline logoutAllDevices fails honestly
    const seenHeaders: Array<{ url: string; deviceId: string | null }> = [];
    const client = new CloudSyncClient({
      fetchFn: async (input: string, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        seenHeaders.push({ url: String(input), deviceId: headers.get('X-Device-Id') });
        if (String(input).includes('/api/auth/google/init')) {
          return new Response(
            JSON.stringify({
              ok: true,
              state: 'st_1',
              authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
              expiresAtMs: Date.now() + 60_000,
            }),
            { status: 200 },
          );
        }
        if (String(input).includes('/api/auth/google/poll')) {
          return new Response(JSON.stringify({ ok: true, status: 'pending' }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            ok: true,
            token: 'jwt_x',
            refreshToken: 'ivrt_123456789012345678901234',
            user: { id: 'u1', email: 'a@b.com', displayName: 'A' },
          }),
          { status: 200 },
        );
      },
    });
    await client.verifyEmailOtp('a@b.com', '123456');
    await client.resetPasswordWithOtp('a@b.com', '123456', 'StrongPass#2026');
    await client.initGoogleOAuth('mobile');
    await client.pollGoogleOAuth('st_1');
    expect(seenHeaders.every((h) => Boolean(h.deviceId && h.deviceId.length > 0))).toBe(true);

    // Offline / missing session logoutAllDevices MUST return ok: false (never falsely claim revoked!)
    const offlineClient = new CloudSyncClient({
      fetchFn: async () => {
        throw new Error('offline');
      },
    });
    const offlineOut = await offlineClient.logoutAllDevices();
    expect(offlineOut.ok).toBe(false);

    // Account erasure: if a critical child delete fails, MUST abort BEFORE deleting `users`!
    const failingBrokerDb: D1DatabaseLike = {
      ...db,
      prepare(query: string) {
        if (query.includes('DELETE FROM user_broker_connections')) {
          return {
            bind() {
              return this;
            },
            async first() {
              throw new Error('D1 write error');
            },
            async all() {
              throw new Error('D1 write error');
            },
            async run() {
              throw new Error('D1 write error');
            },
          };
        }
        return db.prepare(query);
      },
    };
    const partialDelete = await permanentlyDeleteUserAccount({ ...env, DB: failingBrokerDb }, user.id);
    expect(partialDelete.ok).toBe(false);
    const userStillExists = raw.prepare('SELECT id FROM users WHERE id = ?').get(user.id) as { id?: string } | undefined;
    expect(userStillExists?.id).toBe(user.id);

    // Clean full erasure deletes coindcx_order_idempotency + user_daily_trading_usage + users
    raw
      .prepare(
        `INSERT INTO user_daily_trading_usage (user_id, ist_day, order_count, notional_inr, updated_at_ms)
         VALUES (?, '2026-12-17', 2, 20000, ?)`,
      )
      .run(user.id, Date.now());
    const cleanDelete = await permanentlyDeleteUserAccount(env, user.id);
    expect(cleanDelete.ok).toBe(true);
    expect(cleanDelete.clearedScopes).toContain('user_daily_trading_usage');
    expect(raw.prepare('SELECT id FROM users WHERE id = ?').get(user.id)).toBeUndefined();
  });

  it('hardens MobileCoinDcxConnectModal risk cap validation/gating, MobileMenuScreen Audit Log error/tamper/reset states, and CI security workflows', async () => {
    let auditMode: 'error' | 'tampered' | 'valid' = 'error';
    const riskPostCalls: unknown[] = [];

    const fetchMock = vi.fn().mockImplementation(async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/security/risk-caps') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body || '{}'));
        riskPostCalls.push(body);
        return new Response(
          JSON.stringify({
            ok: true,
            caps: {
              enabled: true,
              maxOrderNotionalInr: 50000,
              maxDailyOrderNotionalInr: 200000,
              maxDailyOrders: 10,
              maxLeverage: 20,
              cooldownUntilMs: body.killSwitchHours > 0 ? Date.now() + 24 * 3600_000 : 0,
              killSwitchActive: Boolean(body.killSwitchHours > 0),
              withdrawOffAttested: true,
              withdrawAttestedAtMs: Date.now(),
              updatedAtMs: Date.now(),
              todayOrderCount: 1,
              todayNotionalInr: 12500,
              vaultIsolationMode: 'dedicated_vmk',
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/api/security/risk-caps')) {
        return new Response(
          JSON.stringify({
            ok: true,
            caps: {
              enabled: true,
              maxOrderNotionalInr: 50000,
              maxDailyOrderNotionalInr: 200000,
              maxDailyOrders: 10,
              maxLeverage: 20,
              cooldownUntilMs: 0,
              killSwitchActive: false,
              withdrawOffAttested: true,
              withdrawAttestedAtMs: Date.now(),
              updatedAtMs: Date.now(),
              todayOrderCount: 1,
              todayNotionalInr: 12500,
              vaultIsolationMode: 'dedicated_vmk',
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/api/security/audit-log')) {
        if (auditMode === 'error') {
          return new Response(JSON.stringify({ ok: false, error: 'Database unavailable' }), { status: 503 });
        }
        return new Response(
          JSON.stringify({
            ok: true,
            chainValid: auditMode === 'valid',
            verifiedCount: 1,
            vaultIsolationMode: 'dedicated_vmk',
            events: [
              {
                id: 'aud_1_abc',
                seq: 1,
                eventType: 'COINDCX_CONNECTED',
                severity: 'warn',
                summary: 'CoinDCX Live API linked (Withdraw-OFF attested: YES)',
                metadata: null,
                ipHash: 'abc',
                deviceId: 'dev_1',
                prevHash: 'GENESIS',
                entryHash: 'v2:hash1',
                createdAtMs: Date.now(),
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: true, connections: [] }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    // 1. CoinDCX Connect Modal: rejects invalid "0" cap input (never silently clears to null!)
    const { unmount } = render(
      <MobileCoinDcxConnectModal
        open
        palette={TEST_PALETTE}
        workerUrl={WORKER_ORIGIN}
        authToken="jwt-token-123"
        status={{
          connected: true,
          verified: true,
          maskedKey: 'cdx***12',
          clientLabel: 'Trader',
          defaultMarginCurrency: 'INR',
          defaultLeverage: 5,
          defaultMarginMode: 'isolated',
          connectedAtMs: Date.now(),
          updatedAtMs: Date.now(),
        }}
        onUpdated={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    // Wait for initial risk caps load
    await waitFor(() => {
      expect(screen.getByText(/1 live orders/i)).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId('mobile-coindcx-risk-caps-toggle'));
    fireEvent.change(screen.getByTestId('coindcx-cap-order-inr'), { target: { value: '0' } });
    fireEvent.click(screen.getByTestId('coindcx-cap-save-btn'));
    expect(screen.getByTestId('coindcx-connect-feedback').textContent).toMatch(/between 100/i);
    expect(riskPostCalls.length).toBe(0);

    // Withdraw-OFF checkbox still enforced
    fireEvent.change(screen.getByTestId('coindcx-api-key-input'), { target: { value: 'valid-api-key-123456' } });
    fireEvent.change(screen.getByTestId('coindcx-api-secret-input'), { target: { value: 'valid-api-secret-abcdef' } });
    fireEvent.click(screen.getByTestId('coindcx-connect-submit-btn'));
    expect(screen.getByTestId('coindcx-connect-feedback').textContent).toMatch(/Withdrawal permission is DISABLED/i);
    unmount();

    // 2. Compromised device: Emergency Kill Switch Pause still works instantly, while Resume is blocked!
    const { unmount: unmountBlocked } = render(
      <MobileCoinDcxConnectModal
        open
        palette={TEST_PALETTE}
        workerUrl={WORKER_ORIGIN}
        authToken="jwt-token-123"
        deviceIntegrityBlocked
        status={{
          connected: true,
          verified: true,
          maskedKey: 'cdx***12',
          clientLabel: 'Trader',
          defaultMarginCurrency: 'INR',
          defaultLeverage: 5,
          defaultMarginMode: 'isolated',
          connectedAtMs: Date.now(),
          updatedAtMs: Date.now(),
        }}
        onUpdated={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    await waitFor(() => {
      expect(screen.getByTestId('mobile-coindcx-killswitch-pause-btn')).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId('mobile-coindcx-killswitch-pause-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('mobile-coindcx-killswitch-resume-btn')).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId('mobile-coindcx-killswitch-resume-btn'));
    expect(screen.getByTestId('coindcx-connect-feedback').textContent).toMatch(/device integrity risks/i);
    unmountBlocked();

    // 3. Menu Audit Log viewer: HTTP 503 MUST show VERIFICATION FAILED (never false green!), tampered shows banner, valid shows verified + VMK badge, and account switch resets state!
    const baseCloud = {
      serverUrl: WORKER_ORIGIN,
      token: 'jwt-token-123',
      refreshToken: 'ivrt_sample',
      user: { id: 'u1', email: 'trader@insiderview.in', displayName: 'Trader' },
      deviceId: 'dev_1',
      autoSyncEnabled: true,
      lastSyncedAtMs: Date.now(),
      lastSyncError: null,
      syncing: false,
      tombstones: {},
    };
    const { rerender } = render(
      <MobileMenuScreen
        palette={TEST_PALETTE}
        cloudState={baseCloud}
        theme="dark"
        onChangeTheme={vi.fn()}
        hapticsEnabled
        onToggleHaptics={vi.fn()}
        drawingsCount={0}
        indicatorsCount={0}
        alertsCount={0}
        favoritesCount={0}
        onSignOut={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('mobile-menu-audit-log-toggle'));
    await waitFor(() => {
      expect(screen.getByTestId('mobile-menu-audit-chain-badge').textContent).toBe('VERIFICATION FAILED');
    });
    expect(screen.getByTestId('mobile-menu-audit-error')).toBeTruthy();

    // Retry with tampered chain -> prominent red banner
    auditMode = 'tampered';
    fireEvent.click(screen.getByTestId('mobile-menu-audit-refresh-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('mobile-menu-audit-chain-badge').textContent).toBe('CHAIN TAMPER ALERT');
    });
    expect(screen.getByTestId('mobile-menu-audit-tamper-banner')).toBeTruthy();

    // Retry with valid chain -> green badge + DEDICATED VMK badge
    auditMode = 'valid';
    fireEvent.click(screen.getByTestId('mobile-menu-audit-refresh-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('mobile-menu-audit-chain-badge').textContent).toBe('SHA-256 CHAIN VERIFIED');
    });
    expect(screen.getByTestId('mobile-menu-vault-mode-badge').textContent).toBe('DEDICATED VMK');

    // Switching account closes & clears Account A's audit panel cleanly
    rerender(
      <MobileMenuScreen
        palette={TEST_PALETTE}
        cloudState={{ ...baseCloud, user: { id: 'u2', email: 'other@insiderview.in', displayName: 'Other' } }}
        theme="dark"
        onChangeTheme={vi.fn()}
        hapticsEnabled
        onToggleHaptics={vi.fn()}
        drawingsCount={0}
        indicatorsCount={0}
        alertsCount={0}
        favoritesCount={0}
        onSignOut={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('mobile-menu-audit-log-panel')).toBeNull();

    // 4. Verify hardened CI Security Automation files & Worker tsconfig
    expect(fs.existsSync(path.resolve(process.cwd(), 'cloudflare/worker/tsconfig.json'))).toBe(true);
    const dependabot = fs.readFileSync(path.resolve(process.cwd(), '.github/dependabot.yml'), 'utf-8');
    expect(dependabot).toContain('"/android/app"');
    expect(dependabot).toContain('directory: "/cloudflare/worker"');

    const secWorkflow = fs.readFileSync(path.resolve(process.cwd(), '.github/workflows/security.yml'), 'utf-8');
    expect(secWorkflow).toContain('node-version: "24"');
    expect(secWorkflow).toContain('npx tsc -p cloudflare/worker/tsconfig.json --noEmit');
    expect(secWorkflow).toContain('platforms;android-37.0');
    expect(secWorkflow).toContain('npm audit --audit-level=high');
    expect(secWorkflow.indexOf('Prepare Mobile Assets')).toBeLessThan(secWorkflow.indexOf('Initialize CodeQL'));
  });
});
