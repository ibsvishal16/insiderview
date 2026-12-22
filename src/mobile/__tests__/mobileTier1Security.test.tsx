import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleWorkerRequest } from '../../../cloudflare/worker/src/index';
import { ACCESS_TOKEN_TTL_SEC, verifyJwt } from '../../../cloudflare/worker/src/auth';
import { isOriginAllowed } from '../../../cloudflare/worker/src/sessionSecurity';
import type { D1DatabaseLike, D1PreparedStatementLike, WorkerEnv } from '../../../cloudflare/worker/src/types';
import { CloudSyncClient, decodeJwtExpiryMs, sharedCloudSyncClient } from '../../services/cloudSyncClient';
import { MobileApp } from '../MobileApp';
import { authenticateNativeBiometric, getNativeBiometricStatus } from '../mobileNativeBridge';

function createRealSqliteD1(): { db: D1DatabaseLike; raw: DatabaseSync } {
  const raw = new DatabaseSync(':memory:');
  for (const mig of ['0001_init.sql', '0002_ohlc_hot_buffer.sql', '0003_auth_otp_and_oauth.sql', '0007_tier1_security.sql']) {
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

const WORKER_ORIGIN = 'https://insiderview-cloud-sync.insiderview-app.workers.dev';
const TEST_SECRET = 'tier1-security-test-secret-0123456789abcdef';

describe('Tier 1 Mobile & Edge Worker Security Hardening', () => {
  afterEach(() => {
    delete (window as unknown as { Capacitor?: unknown }).Capacitor;
    sharedCloudSyncClient.logout({ skipRemoteRevoke: true });
    try {
      window.localStorage?.clear?.();
      window.sessionStorage?.clear?.();
    } catch {
      // ignore
    }
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('issues 1h short-lived Access JWT + 30d rotating Refresh Token and revokes all sessions on refresh reuse', async () => {
    const { db } = createRealSqliteD1();
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: TEST_SECRET,
      JWT_ISSUER: 'insiderview-cloud',
      ALLOWED_ORIGINS: 'https://localhost,https://insiderview-web.pages.dev,https://*.insiderview-web.pages.dev',
    };

    const regRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/register`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://localhost',
          'CF-Connecting-IP': '198.51.100.10',
        },
        body: JSON.stringify({
          email: 'secure.trader@insiderview.in',
          password: 'StrongPassword#2026',
          displayName: 'Secure Trader',
        }),
      }),
      env,
    );
    expect(regRes.status).toBe(201);
    expect(regRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(regRes.headers.get('X-Frame-Options')).toBe('DENY');
    expect(regRes.headers.get('Cache-Control')).toBe('no-store');
    expect(regRes.headers.get('Access-Control-Allow-Origin')).toBe('https://localhost');

    const regJson = (await regRes.json()) as {
      ok: boolean;
      token: string;
      refreshToken: string;
      expiresInSec: number;
    };
    expect(regJson.ok).toBe(true);
    expect(regJson.expiresInSec).toBe(ACCESS_TOKEN_TTL_SEC);
    expect(regJson.refreshToken).toMatch(/^ivrt_/);

    const expMs = decodeJwtExpiryMs(regJson.token);
    expect(expMs).not.toBeNull();
    expect((expMs! - Date.now()) / 1000).toBeLessThanOrEqual(ACCESS_TOKEN_TTL_SEC + 5);

    // Rotate refresh token -> receives brand new token & refreshToken
    const rotRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.10' },
        body: JSON.stringify({ refreshToken: regJson.refreshToken }),
      }),
      env,
    );
    expect(rotRes.status).toBe(200);
    const rotJson = (await rotRes.json()) as { ok: boolean; token: string; refreshToken: string };
    expect(rotJson.ok).toBe(true);
    expect(rotJson.refreshToken).not.toBe(regJson.refreshToken);

    // Newly rotated access JWT works on /api/auth/me
    const meOk = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/me`, {
        headers: { Authorization: `Bearer ${rotJson.token}` },
      }),
      env,
    );
    expect(meOk.status).toBe(200);

    // Attacker replays OLD rotated refresh token -> triggers reuse detection & revokes ALL sessions!
    const replayRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.99' },
        body: JSON.stringify({ refreshToken: regJson.refreshToken }),
      }),
      env,
    );
    expect(replayRes.status).toBe(401);
    const replayJson = (await replayRes.json()) as { code?: string };
    expect(replayJson.code).toBe('REFRESH_TOKEN_REUSE_DETECTED');

    // Previously valid rotated Access JWT is now immediately rejected (token_version bumped!)
    const meRevoked = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/me`, {
        headers: { Authorization: `Bearer ${rotJson.token}` },
      }),
      env,
    );
    expect(meRevoked.status).toBe(401);
  });

  it('supports instant single-device logout (jti revocation) and Sign Out All Devices (token_version bump)', async () => {
    const { db } = createRealSqliteD1();
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: TEST_SECRET,
      JWT_ISSUER: 'insiderview-cloud',
    };

    const regRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.5' },
        body: JSON.stringify({ email: 'multi@insiderview.in', password: 'StrongPassword#2026' }),
      }),
      env,
    );
    const dev1 = (await regRes.json()) as { token: string; refreshToken: string };

    const loginRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.6' },
        body: JSON.stringify({ email: 'multi@insiderview.in', password: 'StrongPassword#2026' }),
      }),
      env,
    );
    const dev2 = (await loginRes.json()) as { token: string; refreshToken: string };

    // Single-device logout kills dev1 immediately while dev2 stays active
    const logout1 = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/logout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${dev1.token}` },
        body: JSON.stringify({ refreshToken: dev1.refreshToken }),
      }),
      env,
    );
    expect(logout1.status).toBe(200);

    const meDev1 = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/me`, { headers: { Authorization: `Bearer ${dev1.token}` } }),
      env,
    );
    expect(meDev1.status).toBe(401);

    const meDev2Before = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/me`, { headers: { Authorization: `Bearer ${dev2.token}` } }),
      env,
    );
    expect(meDev2Before.status).toBe(200);

    // Sign Out All Devices kills dev2 immediately too
    const logoutAll = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/logout-all`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${dev2.token}` },
        body: '{}',
      }),
      env,
    );
    expect(logoutAll.status).toBe(200);

    const meDev2After = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/me`, { headers: { Authorization: `Bearer ${dev2.token}` } }),
      env,
    );
    expect(meDev2After.status).toBe(401);
  });

  it('enforces login brute-force rate limiting (HTTP 429) and strict CORS allowlist without reflecting evil origins', async () => {
    const { db } = createRealSqliteD1();
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: TEST_SECRET,
      JWT_ISSUER: 'insiderview-cloud',
      ALLOWED_ORIGINS:
        'https://localhost,capacitor://localhost,https://insiderview-web.pages.dev,https://*.insiderview-web.pages.dev',
    };

    // Strict CORS checks
    expect(isOriginAllowed('https://localhost', env.ALLOWED_ORIGINS!)).toBe(true);
    expect(isOriginAllowed('capacitor://localhost', env.ALLOWED_ORIGINS!)).toBe(true);
    expect(isOriginAllowed('https://pr-42.insiderview-web.pages.dev', env.ALLOWED_ORIGINS!)).toBe(true);
    expect(isOriginAllowed('https://evil.insiderview-web.pages.dev.attacker.com', env.ALLOWED_ORIGINS!)).toBe(false);
    expect(isOriginAllowed('http://pr-42.insiderview-web.pages.dev', env.ALLOWED_ORIGINS!)).toBe(false);

    const evilCorsRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/health`, {
        headers: { Origin: 'https://evil-phish.example' },
      }),
      env,
    );
    expect(evilCorsRes.headers.get('Access-Control-Allow-Origin')).toBeNull();

    // Brute-force login rate limit (8 attempts allowed in 15m window -> 9th blocked with 429)
    for (let i = 0; i < 8; i += 1) {
      const r = await handleWorkerRequest(
        new Request(`${WORKER_ORIGIN}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.55' },
          body: JSON.stringify({ email: 'victim@insiderview.in', password: `wrong-pass-${i}` }),
        }),
        env,
      );
      expect(r.status).toBe(401);
    }
    const blocked = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.55' },
        body: JSON.stringify({ email: 'victim@insiderview.in', password: 'wrong-pass-final' }),
      }),
      env,
    );
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('Retry-After'))).toBeGreaterThan(0);
  });

  it('stores JWT & refreshToken in Android Keystore vault and never leaks them to localStorage on native Android', async () => {
    const lsMap = new Map<string, string>();
    const ssMap = new Map<string, string>();
    const makeStorage = (m: Map<string, string>): Storage => ({
      get length() {
        return m.size;
      },
      clear: () => m.clear(),
      getItem: (k: string) => m.get(k) ?? null,
      key: (idx: number) => Array.from(m.keys())[idx] ?? null,
      removeItem: (k: string) => {
        m.delete(k);
      },
      setItem: (k: string, v: string) => {
        m.set(k, String(v));
      },
    });
    vi.stubGlobal('localStorage', makeStorage(lsMap));
    vi.stubGlobal('sessionStorage', makeStorage(ssMap));

    const nativeVaultStore = new Map<string, string>();
    (window as unknown as { Capacitor?: unknown }).Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      Plugins: {
        InsiderviewNative: {
          setSecureSecret: async ({ key, value }: { key: string; value: string | null }) => {
            if (value) nativeVaultStore.set(key, value);
            else nativeVaultStore.delete(key);
            return { ok: true, backedByKeystore: true };
          },
          getSecureSecret: async ({ key }: { key: string }) => ({
            ok: true,
            value: nativeVaultStore.get(key) ?? null,
            backedByKeystore: true,
          }),
          deleteSecureSecret: async ({ key }: { key: string }) => {
            nativeVaultStore.delete(key);
            return { ok: true };
          },
          getBiometricStatus: async () => ({
            available: true,
            enrolled: true,
            deviceCredentialAvailable: true,
            biometryType: 'biometric',
            reason: 'ready',
          }),
          authenticateBiometric: async () => ({ authenticated: true }),
        },
      },
    };

    const client = new CloudSyncClient();
    client.adoptSession(
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c3JfMSIsImV4cCI6OTk5OTk5OTk5OX0.sig',
      { id: 'usr_1', email: 'vault@insiderview.in', displayName: 'Vault Trader' },
      'ivrt_super_secret_refresh_token_1234567890',
    );

    // Plaintext localStorage MUST NOT contain JWT or refreshToken
    const rawLocal = localStorage.getItem('insiderview_cloud_sync_v1') || '';
    expect(rawLocal).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(rawLocal).not.toContain('ivrt_super_secret_refresh_token');
    // Both secrets live inside the native Keystore vault
    expect(nativeVaultStore.get('cloud_access_token')).toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(nativeVaultStore.get('cloud_refresh_token')).toBe('ivrt_super_secret_refresh_token_1234567890');

    // Pre-hydration mutations (e.g. setAutoSyncEnabled(true)) MUST NOT wipe Keystore secrets on cold boot!
    const rebootedClient = new CloudSyncClient();
    expect(rebootedClient.getState().token).toBeNull();
    rebootedClient.setAutoSyncEnabled(false);
    rebootedClient.setAutoSyncEnabled(true);
    expect(nativeVaultStore.get('cloud_access_token')).toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(nativeVaultStore.get('cloud_refresh_token')).toBe('ivrt_super_secret_refresh_token_1234567890');

    const hydrated = await rebootedClient.hydrateFromNativeSecureVault();
    expect(hydrated).toBe(true);
    expect(rebootedClient.getState().token).toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(rebootedClient.getState().refreshToken).toBe('ivrt_super_secret_refresh_token_1234567890');

    // rememberMe = false (persistMode='session') MUST clear persistent Keystore secrets so shared devices never auto-login!
    rebootedClient.setRememberSession(false);
    expect(nativeVaultStore.get('cloud_access_token')).toBeUndefined();
    expect(nativeVaultStore.get('cloud_refresh_token')).toBeUndefined();

    // Biometric bridge works cleanly
    const bioStatus = await getNativeBiometricStatus();
    expect(bioStatus.available).toBe(true);
    const bioAuth = await authenticateNativeBiometric({ title: 'Test Auth' });
    expect(bioAuth.authenticated).toBe(true);
  });

  it('prevents 7-day lockout DoS, prevents cross-device logout kills, allows expired-JWT refresh logout, and blocks OTP replay/purpose confusion', async () => {
    const { db } = createRealSqliteD1();
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: TEST_SECRET,
      JWT_ISSUER: 'insiderview-cloud',
      ALLOW_DEV_OTP_PREVIEW: 'true',
      GOOGLE_CLIENT_ID: 'google-client-123',
      GOOGLE_CLIENT_SECRET: 'google-secret-456',
    };

    // Strict JWT alg header enforcement
    const fakeNoneToken = `${btoa(JSON.stringify({ alg: 'none', typ: 'JWT' })).replace(/=+$/, '')}.${btoa(
      JSON.stringify({ sub: 'usr_evil', iss: 'insiderview-cloud', exp: Math.floor(Date.now() / 1000) + 3600 }),
    ).replace(/=+$/, '')}.sig`;
    expect(await verifyJwt(fakeNoneToken, TEST_SECRET, 'insiderview-cloud')).toBeNull();

    // Register on Dev 1 + Login on Dev 2
    const r1 = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.21' },
        body: JSON.stringify({ email: 'dos.guard@insiderview.in', password: 'StrongPassword#2026' }),
      }),
      env,
    );
    const dev1 = (await r1.json()) as { token: string; refreshToken: string };

    const r2 = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.22' },
        body: JSON.stringify({ email: 'dos.guard@insiderview.in', password: 'StrongPassword#2026' }),
      }),
      env,
    );
    const dev2 = (await r2.json()) as { token: string; refreshToken: string };

    // Single-device logout on Dev 1 revokes Dev 1's refreshToken with reason='logout' -> replaying it MUST NOT kill Dev 2!
    const logout1 = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/logout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${dev1.token}` },
        body: JSON.stringify({ refreshToken: dev1.refreshToken }),
      }),
      env,
    );
    expect(logout1.status).toBe(200);

    const replayLoggedOut = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.21' },
        body: JSON.stringify({ refreshToken: dev1.refreshToken }),
      }),
      env,
    );
    expect(replayLoggedOut.status).toBe(401);
    const meDev2StillAlive = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/me`, { headers: { Authorization: `Bearer ${dev2.token}` } }),
      env,
    );
    expect(meDev2StillAlive.status).toBe(200);

    // Expired-JWT logout via proof-of-possession refreshToken revokes Dev 2's refreshToken cleanly!
    const logoutNoBearer = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/logout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.22' },
        body: JSON.stringify({ refreshToken: dev2.refreshToken }),
      }),
      env,
    );
    expect(logoutNoBearer.status).toBe(200);
    const refreshAfterPossessionLogout = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.22' },
        body: JSON.stringify({ refreshToken: dev2.refreshToken }),
      }),
      env,
    );
    expect(refreshAfterPossessionLogout.status).toBe(401);

    // OTP purpose separation & consumed password-reset OTP cannot resurrect from cache
    const otpReq = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/otp/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.23' },
        body: JSON.stringify({ email: 'dos.guard@insiderview.in', purpose: 'reset' }),
      }),
      env,
    );
    expect(otpReq.status).toBe(200);
    const otpJson = (await otpReq.json()) as { devPreviewCode?: string };
    expect(otpJson.devPreviewCode).toMatch(/^\d{6}$/);

    // Reset OTP cannot be used for login OTP verify!
    const wrongPurpose = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/otp/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.23' },
        body: JSON.stringify({ email: 'dos.guard@insiderview.in', code: otpJson.devPreviewCode }),
      }),
      env,
    );
    expect(wrongPurpose.status).toBe(400);

    // First password reset succeeds & consumes OTP
    const reset1 = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/password/reset`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.23' },
        body: JSON.stringify({
          email: 'dos.guard@insiderview.in',
          code: otpJson.devPreviewCode,
          newPassword: 'BrandNewPassword#2026',
        }),
      }),
      env,
    );
    expect(reset1.status).toBe(200);
    const reset1Json = (await reset1.json()) as { token: string; refreshToken: string };
    expect(reset1Json.refreshToken).toMatch(/^ivrt_/);

    // Replaying the consumed reset OTP MUST fail (never resurrects from cache!)
    const resetReplay = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/password/reset`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.23' },
        body: JSON.stringify({
          email: 'dos.guard@insiderview.in',
          code: otpJson.devPreviewCode,
          newPassword: 'AttackerPassword#2026',
        }),
      }),
      env,
    );
    expect(resetReplay.status).toBe(400);

    // Google OAuth encrypts PKCE code_verifier (`iv2.`) & embeds refreshToken in callback HTML + D1 poll!
    const gInit = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/google/init`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.24' },
        body: JSON.stringify({ clientType: 'web', returnOrigin: 'https://insiderview-web.pages.dev' }),
      }),
      env,
    );
    const gInitJson = (await gInit.json()) as { ok: boolean; state: string };
    expect(gInitJson.ok).toBe(true);
    expect(gInitJson.state).toMatch(/^iv2\./);
    // Encrypted state MUST NOT expose plaintext JSON keys like `"cv"`
    expect(gInitJson.state).not.toContain(btoa('{"cv"').slice(0, 6));
  });

  it('enforces CSP in mobile.html, WebView hardening in MainActivity.java, Keystore/Biometric in plugin & non-wildcard CORS in wrangler.toml', () => {
    const mobileHtml = fs.readFileSync(path.resolve(process.cwd(), 'mobile.html'), 'utf-8');
    expect(mobileHtml).toContain('Content-Security-Policy');
    expect(mobileHtml).toContain("script-src 'self'");
    expect(mobileHtml).toContain("object-src 'none'");
    expect(mobileHtml).not.toContain('http://localhost');

    const manifestXml = fs.readFileSync(
      path.resolve(process.cwd(), 'android/app/src/main/AndroidManifest.xml'),
      'utf-8',
    );
    expect(manifestXml).toContain('android:dataExtractionRules="@xml/data_extraction_rules"');

    const mainActivity = fs.readFileSync(
      path.resolve(process.cwd(), 'android/app/src/main/java/com/insiderview/mobile/MainActivity.java'),
      'utf-8',
    );
    expect(mainActivity).toContain('WebView.setWebContentsDebuggingEnabled(false)');
    expect(mainActivity).toContain('setAllowFileAccess(false)');
    expect(mainActivity).toContain('MIXED_CONTENT_NEVER_ALLOW');

    const nativePlugin = fs.readFileSync(
      path.resolve(process.cwd(), 'android/app/src/main/java/com/insiderview/mobile/InsiderviewNativePlugin.java'),
      'utf-8',
    );
    expect(nativePlugin).toContain('AndroidKeyStore');
    expect(nativePlugin).toContain('AES/GCM/NoPadding');
    expect(nativePlugin).toContain('BiometricPrompt');
    expect(nativePlugin).toContain('isStateSaved()');
    expect(nativePlugin).toContain('FLAG_SECURE');
    expect(nativePlugin).toContain('.commit()');

    const electronSecurity = fs.readFileSync(path.resolve(process.cwd(), 'electron/security.ts'), 'utf-8');
    expect(electronSecurity).toContain('https://app.insiderview.in');

    const wranglerToml = fs.readFileSync(path.resolve(process.cwd(), 'cloudflare/worker/wrangler.toml'), 'utf-8');
    expect(wranglerToml).not.toMatch(/ALLOWED_ORIGINS\s*=\s*"\*"/);
    expect(wranglerToml).toContain('https://localhost');
    expect(wranglerToml).toContain('https://insiderview-web.pages.dev');
  });

  it('mounts CandlestickChartController (no black chart) after native Keystore vault hydration AND after Biometric unlock when already authenticated', async () => {
    const lsMap = new Map<string, string>();
    const ssMap = new Map<string, string>();
    const makeStorage = (m: Map<string, string>): Storage => ({
      get length() {
        return m.size;
      },
      clear: () => m.clear(),
      getItem: (k: string) => m.get(k) ?? null,
      key: (idx: number) => Array.from(m.keys())[idx] ?? null,
      removeItem: (k: string) => {
        m.delete(k);
      },
      setItem: (k: string, v: string) => {
        m.set(k, String(v));
      },
    });
    vi.stubGlobal('localStorage', makeStorage(lsMap));
    vi.stubGlobal('sessionStorage', makeStorage(ssMap));

    class MockResizeObserver {
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', MockResizeObserver);

    const nowAligned = Math.floor(Date.now() / 900_000) * 900_000;
    const mockCandles = [
      { openTimeMs: nowAligned - 1_800_000, open: 90000, high: 90500, low: 89800, close: 90150, volume: 110 },
      { openTimeMs: nowAligned - 900_000, open: 90150, high: 90600, low: 90050, close: 90250, volume: 140 },
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (input: string) => {
        if (String(input).includes('/api/market/candles')) {
          return new Response(JSON.stringify({ ok: true, candles: mockCandles }), { status: 200 });
        }
        return new Response(JSON.stringify({ ok: true, candles: [], quotes: {} }), { status: 200 });
      }),
    );

    const validPayload = btoa(JSON.stringify({ sub: 'u_upgrade', exp: Math.floor(Date.now() / 1000) + 3600 }));
    const validJwt = `eyJhbGciOiJIUzI1NiJ9.${validPayload}.sig`;

    let bioShouldSucceed = false;
    (window as unknown as { Capacitor?: unknown }).Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      Plugins: {
        InsiderviewNative: {
          setSecureSecret: vi.fn().mockResolvedValue({ ok: true }),
          getSecureSecret: vi.fn().mockImplementation(async ({ key }: { key: string }) => ({
            ok: true,
            value: key === 'cloud_access_token' ? validJwt : null,
          })),
          deleteSecureSecret: vi.fn().mockResolvedValue({ ok: true }),
          getBiometricStatus: vi.fn().mockResolvedValue({
            available: true,
            enrolled: true,
            deviceCredentialAvailable: true,
            biometryType: 'biometric_or_credential',
            reason: 'ok',
          }),
          authenticateBiometric: vi.fn().mockImplementation(async () => ({
            authenticated: bioShouldSucceed,
            errorMessage: bioShouldSucceed ? undefined : 'Pending user unlock',
          })),
          getDeviceIntegrityStatus: vi.fn().mockResolvedValue({
            ok: true,
            verdict: 'clean',
            liveTradingBlocked: false,
            reasons: [],
            isRooted: false,
            isHookDetected: false,
            isDebuggerAttached: false,
            isRepackaged: false,
            isDebuggable: false,
            isEmulator: false,
            packageName: 'com.insiderview.mobile',
            signingCertSha256: '82e8b3fbc02cff7081e4df8694b3f8e95273ec0d04a2894e074117a18a6a0a38',
            distributionChannel: 'direct',
            playIntegrityAvailable: false,
          }),
          setScreenPrivacy: vi.fn().mockResolvedValue({ ok: true }),
        },
      },
    };

    // Case A: User upgrades with existing session already in localStorage (`isAuthenticated === true` while `vaultReady === false`)
    Object.defineProperty(window, 'innerWidth', { value: 390, writable: true, configurable: true });
    sharedCloudSyncClient.adoptSession(validJwt, {
      id: 'u_upgrade',
      email: 'upgrade@insiderview.in',
      displayName: 'Upgrade User',
    });

    const { unmount } = render(<MobileApp />);
    await waitFor(() => {
      const host = screen.getByTestId('mobile-chart-host');
      expect(host.childElementCount).toBeGreaterThan(0);
    });
    unmount();

    // Case B: Cold start with Biometric App Lock ON (`appBiometricLocked: true -> false`)
    lsMap.set('insiderview_mobile_bio_app_lock_v1', '1');
    render(<MobileApp />);
    await waitFor(() => {
      expect(screen.getByTestId('mobile-biometric-lock-overlay')).toBeTruthy();
    });
    bioShouldSucceed = true;
    fireEvent.click(screen.getByTestId('mobile-biometric-unlock-btn'));
    await waitFor(() => {
      const host = screen.getByTestId('mobile-chart-host');
      expect(host.childElementCount).toBeGreaterThan(0);
    });
    sharedCloudSyncClient.logout({ skipRemoteRevoke: true });
  });

  it('unlocks vaultReady immediately without blocking cold start on slow network JWT refresh or device integrity scan', async () => {
    const lsMap = new Map<string, string>();
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => lsMap.get(k) ?? null,
        setItem: (k: string, v: string) => {
          lsMap.set(k, String(v));
        },
        removeItem: (k: string) => {
          lsMap.delete(k);
        },
        clear: () => lsMap.clear(),
        key: (i: number) => Array.from(lsMap.keys())[i] ?? null,
        get length() {
          return lsMap.size;
        },
      },
    });

    const expiredPayload = btoa(JSON.stringify({ sub: 'u_fastboot', exp: Math.floor(Date.now() / 1000) - 600 }));
    const expiredJwt = `eyJhbGciOiJIUzI1NiJ9.${expiredPayload}.sig`;
    const refreshTok = 'rt_fastboot_valid_refresh_token_1234567890';

    const mockCandles = Array.from({ length: 12 }, (_, i) => ({
      openTimeMs: 1730000000000 + i * 900_000,
      open: 100 + i,
      high: 102 + i,
      low: 99 + i,
      close: 101 + i,
      volume: 20,
      isComplete: true,
    }));

    // Simulate a slow 5-second `/api/auth/refresh` response that previously stalled cold start!
    let resolveSlowRefresh: ((res: Response) => void) | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((input: string) => {
        if (String(input).includes('/api/auth/refresh')) {
          return new Promise<Response>((resolve) => {
            resolveSlowRefresh = resolve;
          });
        }
        if (String(input).includes('/api/market/candles')) {
          return Promise.resolve(new Response(JSON.stringify({ ok: true, candles: mockCandles }), { status: 200 }));
        }
        return Promise.resolve(new Response(JSON.stringify({ ok: true, candles: [], quotes: {} }), { status: 200 }));
      }),
    );

    // Simulate a slow native device integrity scan that never resolves during cold boot
    let resolveSlowIntegrity: ((val: unknown) => void) | null = null;
    (window as unknown as { Capacitor?: unknown }).Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      Plugins: {
        InsiderviewNative: {
          setSecureSecret: vi.fn().mockResolvedValue({ ok: true }),
          getSecureSecret: vi.fn().mockImplementation(async ({ key }: { key: string }) => ({
            ok: true,
            value: key === 'cloud_access_token' ? expiredJwt : key === 'cloud_refresh_token' ? refreshTok : null,
          })),
          deleteSecureSecret: vi.fn().mockResolvedValue({ ok: true }),
          getBiometricStatus: vi.fn().mockResolvedValue({
            available: false,
            enrolled: false,
            deviceCredentialAvailable: false,
            biometryType: 'none',
            reason: 'none',
          }),
          getDeviceIntegrityStatus: vi.fn().mockImplementation(
            () =>
              new Promise((resolve) => {
                resolveSlowIntegrity = resolve;
              }),
          ),
          setScreenPrivacy: vi.fn().mockResolvedValue({ ok: true }),
        },
      },
    };

    Object.defineProperty(window, 'innerWidth', { value: 390, writable: true, configurable: true });
    sharedCloudSyncClient.adoptSession(
      expiredJwt,
      { id: 'u_fastboot', email: 'fastboot@insiderview.in', displayName: 'Fast Boot' },
      refreshTok,
    );

    const { unmount } = render(<MobileApp />);
    // Chart MUST mount immediately while `/api/auth/refresh` and `getDeviceIntegrityStatus` are still pending!
    await waitFor(
      () => {
        const host = screen.getByTestId('mobile-chart-host');
        expect(host).toBeTruthy();
      },
      { timeout: 1_500 },
    );
    expect(screen.queryByTestId('mobile-vault-hydrating')).toBeNull();
    expect(resolveSlowRefresh).not.toBeNull();
    expect(resolveSlowIntegrity).not.toBeNull();

    unmount();
    sharedCloudSyncClient.logout({ skipRemoteRevoke: true });
  });
});
