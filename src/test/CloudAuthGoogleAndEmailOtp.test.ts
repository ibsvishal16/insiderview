// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleWorkerRequest } from '../../cloudflare/worker/src/index';
import type { D1DatabaseLike, D1PreparedStatementLike, WorkerEnv } from '../../cloudflare/worker/src/types';
import { SqliteAppStore } from '../../electron/storage/sqlite-app-store';

function createRealSqliteD1Mock(): { db: D1DatabaseLike; raw: DatabaseSync } {
  const raw = new DatabaseSync(':memory:');
  const mig1 = fs.readFileSync(
    path.resolve(process.cwd(), 'cloudflare/worker/migrations/0001_init.sql'),
    'utf-8',
  );
  const mig2 = fs.readFileSync(
    path.resolve(process.cwd(), 'cloudflare/worker/migrations/0002_ohlc_hot_buffer.sql'),
    'utf-8',
  );
  const mig3 = fs.readFileSync(
    path.resolve(process.cwd(), 'cloudflare/worker/migrations/0003_auth_otp_and_oauth.sql'),
    'utf-8',
  );
  raw.exec(mig1);
  raw.exec(mig2);
  raw.exec(mig3);

  const db: D1DatabaseLike = {
    prepare(query: string): D1PreparedStatementLike {
      let bound: unknown[] = [];
      const stmtObj: D1PreparedStatementLike = {
        bind(...values: unknown[]) {
          bound = values;
          return stmtObj;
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
      return stmtObj;
    },
    async batch<T = unknown>(statements: D1PreparedStatementLike[]): Promise<T[]> {
      const results: T[] = [];
      for (const s of statements) {
        results.push((await s.run()) as T);
      }
      return results;
    },
  };
  return { db, raw };
}

const WORKER_ORIGIN = 'https://insiderview-cloud-sync.insiderview-app.workers.dev';

describe('Cloud Auth — 6-Digit Email OTP & Direct Google OAuth 2.0 (PKCE)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('discovers provider config accurately and cleanly reports unconfigured secrets', async () => {
    const { db } = createRealSqliteD1Mock();
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: 'test-jwt-secret-super-secure-1234567890',
      JWT_ISSUER: 'insiderview-cloud',
    };

    const res = await handleWorkerRequest(new Request(`${WORKER_ORIGIN}/api/auth/providers`), env);
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      ok: boolean;
      google: { enabled: boolean; callbackUrl: string };
      emailOtp: { enabled: boolean; provider: string; codeLength: number };
    };
    expect(data.ok).toBe(true);
    expect(data.google.enabled).toBe(false);
    expect(data.google.callbackUrl).toBe(`${WORKER_ORIGIN}/api/auth/google/callback`);
    expect(data.emailOtp.enabled).toBe(false);
    expect(data.emailOtp.provider).toBe('unconfigured');
    expect(data.emailOtp.codeLength).toBe(6);

    // Unconfigured OTP request returns 503 with explicit setup code
    const otpRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/otp/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'trader@example.com' }),
      }),
      env,
    );
    expect(otpRes.status).toBe(503);
    const otpErr = (await otpRes.json()) as { code?: string };
    expect(otpErr.code).toBe('EMAIL_PROVIDER_NOT_CONFIGURED');
  });

  it('delivers 6-digit Email OTP via Resend, hashes in D1, enforces cooldown & brute-force lock, and verifies single-use JWT', async () => {
    const { db, raw } = createRealSqliteD1Mock();
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: 'test-jwt-secret-super-secure-1234567890',
      JWT_ISSUER: 'insiderview-cloud',
      RESEND_API_KEY: 're_test_mock_key',
      OTP_FROM_EMAIL: 'Insiderview <onboarding@resend.dev>',
    };

    let capturedCode = '';
    const mockFetch = async (input: string, init?: RequestInit): Promise<Response> => {
      if (input === 'https://api.resend.com/emails') {
        const body = JSON.parse(String(init?.body || '{}')) as { text?: string; to?: string[] };
        expect(body.to).toEqual(['vishal@insiderview.io']);
        const match = String(body.text || '').match(/\b(\d{6})\b/);
        capturedCode = match ? match[1] : '';
        return new Response(JSON.stringify({ id: 'email_123' }), { status: 200 });
      }
      throw new Error(`Unexpected fetch URL: ${input}`);
    };

    // 1. Request OTP
    const reqRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/otp/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'Vishal@Insiderview.io' }),
      }),
      env,
      mockFetch,
    );
    expect(reqRes.status).toBe(200);
    expect(capturedCode).toMatch(/^\d{6}$/);

    // Confirm D1 NEVER stored plaintext 6-digit OTP
    const storedRow = raw
      .prepare('SELECT code_hash, salt FROM email_otps WHERE email = ?')
      .get('vishal@insiderview.io') as { code_hash: string; salt: string };
    expect(storedRow.code_hash).not.toContain(capturedCode);
    expect(storedRow.code_hash.length).toBe(64);

    // 2. Immediate resend hits 30s cooldown (429)
    const cooldownRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/otp/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'vishal@insiderview.io' }),
      }),
      env,
      mockFetch,
    );
    expect(cooldownRes.status).toBe(429);

    // 3. Wrong OTP fails with 401 and tracks remaining attempts
    const badCode = capturedCode === '000000' ? '999999' : '000000';
    const badRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/otp/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'vishal@insiderview.io', code: badCode }),
      }),
      env,
    );
    expect(badRes.status).toBe(401);
    const badJson = (await badRes.json()) as { attemptsRemaining?: number };
    expect(badJson.attemptsRemaining).toBe(4);

    // 4. Correct OTP succeeds & issues JWT valid on /api/auth/me
    const verifyRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/otp/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'vishal@insiderview.io', code: capturedCode }),
      }),
      env,
    );
    expect(verifyRes.status).toBe(200);
    const verified = (await verifyRes.json()) as {
      ok: boolean;
      token: string;
      isNewUser: boolean;
      user: { id: string; email: string };
    };
    expect(verified.ok).toBe(true);
    expect(verified.isNewUser).toBe(true);
    expect(verified.user.email).toBe('vishal@insiderview.io');

    const meRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/me`, {
        headers: { Authorization: `Bearer ${verified.token}` },
      }),
      env,
    );
    expect(meRes.status).toBe(200);

    // 5. Replay of same OTP is rejected (single-use)
    const replayRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/otp/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'vishal@insiderview.io', code: capturedCode }),
      }),
      env,
    );
    expect(replayRes.status).toBe(400);
  });

  it('completes Google OAuth 2.0 PKCE flow end-to-end, links to existing email account, and enforces single-use poll', async () => {
    const { db, raw } = createRealSqliteD1Mock();
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: 'test-jwt-secret-super-secure-1234567890',
      JWT_ISSUER: 'insiderview-cloud',
      GOOGLE_CLIENT_ID: '12345.apps.googleusercontent.com',
      GOOGLE_CLIENT_SECRET: 'gsec_mock_secret',
    };

    // Pre-create an existing password user so we verify Google links cleanly to the SAME user ID!
    const regRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'pro.trader@gmail.com',
          password: 'StrongPassword!2026',
          displayName: 'Pro Trader',
        }),
      }),
      env,
    );
    const regJson = (await regRes.json()) as { user: { id: string } };
    const existingUserId = regJson.user.id;

    // 1. Init PKCE OAuth for Web PWA (verifies trusted origin allowlist)
    const initRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/google/init`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientType: 'web',
          returnOrigin: 'https://insiderview-web.pages.dev',
        }),
      }),
      env,
    );
    expect(initRes.status).toBe(200);
    const initData = (await initRes.json()) as { ok: boolean; state: string; authUrl: string };
    expect(initData.ok).toBe(true);
    expect(initData.authUrl).toContain('https://accounts.google.com/o/oauth2/v2/auth');
    expect(initData.authUrl).toContain('code_challenge_method=S256');

    // 2. Poll before callback -> pending
    const poll1 = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/google/poll?state=${encodeURIComponent(initData.state)}`),
      env,
    );
    expect(((await poll1.json()) as { status: string }).status).toBe('pending');

    // 3. Google callback with mocked token + userinfo endpoints
    const mockGoogleFetch = async (input: string, init?: RequestInit): Promise<Response> => {
      if (input === 'https://oauth2.googleapis.com/token') {
        expect(String(init?.body || '')).toContain('code_verifier=');
        return new Response(JSON.stringify({ access_token: 'ya29.mock_access_token' }), { status: 200 });
      }
      if (input === 'https://openidconnect.googleapis.com/v1/userinfo') {
        return new Response(
          JSON.stringify({
            sub: 'google-sub-999',
            email: 'pro.trader@gmail.com',
            email_verified: true,
            name: 'Pro Trader Google',
            picture: 'https://lh3.googleusercontent.com/avatar.png',
          }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected Google fetch URL: ${input}`);
    };

    const cbRes = await handleWorkerRequest(
      new Request(
        `${WORKER_ORIGIN}/api/auth/google/callback?code=mock_auth_code&state=${encodeURIComponent(initData.state)}`,
      ),
      env,
      mockGoogleFetch,
    );
    expect(cbRes.status).toBe(200);
    const cbHtml = await cbRes.text();
    expect(cbHtml).toContain('Signed in to Insiderview');
    expect(cbHtml).toContain('https://insiderview-web.pages.dev');

    // 4. Poll after callback -> completed with linked existingUserId!
    const poll2 = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/google/poll?state=${encodeURIComponent(initData.state)}`),
      env,
    );
    expect(poll2.status).toBe(200);
    const poll2Json = (await poll2.json()) as {
      ok: boolean;
      status: string;
      token: string;
      user: { id: string; email: string };
    };
    expect(poll2Json.status).toBe('completed');
    expect(poll2Json.user.id).toBe(existingUserId);
    expect(poll2Json.user.email).toBe('pro.trader@gmail.com');

    // Confirm oauth_identities row linked cleanly
    const ident = raw
      .prepare("SELECT user_id FROM oauth_identities WHERE provider = 'google' AND provider_user_id = ?")
      .get('google-sub-999') as { user_id: string };
    expect(ident.user_id).toBe(existingUserId);

    // 5. Second poll MUST return 404 expired (single-use token consumption!)
    const poll3 = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/google/poll?state=${encodeURIComponent(initData.state)}`),
      env,
    );
    expect(poll3.status).toBe(404);
  });

  it('persists verified cloud user session in local Electron SQLite with locked non-scrypt password marker', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iv-cloud-sqlite-'));
    tempDirs.push(dir);
    const store = new SqliteAppStore(path.join(dir, 'app_state.sqlite3'));
    store.open();
    try {
      const session = store.upsertCloudVerifiedUserSession({
        email: 'google.user@gmail.com',
        fullName: 'Google Trader',
        provider: 'GOOGLE',
        rememberMe: true,
      });
      expect(session.authenticated).toBe(true);
      expect(session.cloudSyncActive).toBe(true);
      expect(session.authProvider).toBe('GOOGLE');
      expect(typeof session.userSessionToken).toBe('string');

      // Session validates cleanly across restarts
      const validated = store.validateUserSession(String(session.userSessionToken));
      expect(validated).not.toBeNull();
      expect((validated!.payload.user as { email: string }).email).toBe('google.user@gmail.com');

      // Password login against cloud-only account MUST be rejected!
      const badPw = store.loginUser({
        email: 'google.user@gmail.com',
        password: 'AnyPassword!123',
      });
      expect(badPw.authenticated).toBe(false);
    } finally {
      store.close();
    }
  });

  it('resets password via 6-digit Email OTP in Cloudflare D1 AND Electron SQLite, revoking old sessions', async () => {
    const { db } = createRealSqliteD1Mock();
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: 'test-jwt-secret-super-secure-1234567890',
      JWT_ISSUER: 'insiderview-cloud',
      RESEND_API_KEY: 're_test_reset_key',
    };

    // 1. Register user with old password on Cloudflare Worker
    await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'reset.user@insiderview.io',
          password: 'OldPassword!2026',
          displayName: 'Reset Trader',
        }),
      }),
      env,
    );

    // 2. Request 6-digit reset OTP (purpose='reset')
    let resetCode = '';
    let capturedSubject = '';
    const mockFetch = async (input: string, init?: RequestInit): Promise<Response> => {
      if (input === 'https://api.resend.com/emails') {
        const body = JSON.parse(String(init?.body || '{}')) as { subject?: string; text?: string };
        capturedSubject = String(body.subject || '');
        const match = String(body.text || '').match(/\b(\d{6})\b/);
        resetCode = match ? match[1] : '';
        return new Response(JSON.stringify({ id: 'email_reset_1' }), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${input}`);
    };

    const reqRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/otp/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'reset.user@insiderview.io', purpose: 'reset' }),
      }),
      env,
      mockFetch,
    );
    expect(reqRes.status).toBe(200);
    expect(capturedSubject).toContain('Reset your Insiderview password');
    expect(resetCode).toMatch(/^\d{6}$/);

    // 3. Reset password on Cloudflare D1
    const resetRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/password/reset`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'reset.user@insiderview.io',
          code: resetCode,
          newPassword: 'BrandNewPass!2026',
        }),
      }),
      env,
    );
    expect(resetRes.status).toBe(200);
    const resetJson = (await resetRes.json()) as { ok: boolean; passwordReset: boolean; token: string };
    expect(resetJson.ok).toBe(true);
    expect(resetJson.passwordReset).toBe(true);

    // Old password rejected, new password accepted in Cloudflare D1!
    const oldLogin = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'reset.user@insiderview.io', password: 'OldPassword!2026' }),
      }),
      env,
    );
    expect(oldLogin.status).toBe(401);

    const newLogin = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'reset.user@insiderview.io', password: 'BrandNewPass!2026' }),
      }),
      env,
    );
    expect(newLogin.status).toBe(200);

    // 4. Verify local Electron SQLite reset revokes old sessions & accepts new password!
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iv-reset-sqlite-'));
    tempDirs.push(dir);
    const store = new SqliteAppStore(path.join(dir, 'app_state.sqlite3'));
    store.open();
    try {
      const reg = await store.registerUserAsync({
        fullName: 'Reset Trader',
        email: 'reset.user@insiderview.io',
        password: 'OldPassword!2026',
        confirmPassword: 'OldPassword!2026',
        acceptTerms: true,
        rememberMe: true,
      });
      const oldToken = String(reg.userSessionToken);
      expect(store.validateUserSession(oldToken)).not.toBeNull();

      const afterReset = await store.resetPasswordForVerifiedEmailAsync({
        email: 'reset.user@insiderview.io',
        newPassword: 'BrandNewPass!2026',
        rememberMe: true,
      });
      expect(afterReset.authenticated).toBe(true);
      expect(afterReset.passwordReset).toBe(true);
      // Old session revoked!
      expect(store.validateUserSession(oldToken)).toBeNull();
      // New session valid!
      expect(store.validateUserSession(String(afterReset.userSessionToken))).not.toBeNull();
      // Old password rejected, new password accepted!
      const badLocal = await store.loginUserAsync({
        email: 'reset.user@insiderview.io',
        password: 'OldPassword!2026',
      });
      expect(badLocal.authenticated).toBe(false);
      const okLocal = await store.loginUserAsync({
        email: 'reset.user@insiderview.io',
        password: 'BrandNewPass!2026',
      });
      expect(okLocal.authenticated).toBe(true);
    } finally {
      store.close();
    }
  });

  it('desktop Google OAuth issues >128-char stateless state, upserts D1 if init write failed, and renders auto-close HTML', async () => {
    const { db, raw } = createRealSqliteD1Mock();
    let failFirstInsert = true;
    const flakyDb: D1DatabaseLike = {
      prepare(query: string): D1PreparedStatementLike {
        const inner = db.prepare(query);
        if (failFirstInsert && query.includes('INSERT INTO oauth_pending_sessions') && query.includes("'pending'")) {
          const failingStmt: D1PreparedStatementLike = {
            bind(..._values: unknown[]) {
              return failingStmt;
            },
            first: inner.first,
            all: inner.all,
            async run() {
              failFirstInsert = false;
              throw new Error('Simulated transient D1 init write failure');
            },
          };
          return failingStmt;
        }
        return inner;
      },
      batch: db.batch.bind(db),
    };

    const env: WorkerEnv = {
      DB: flakyDb,
      JWT_SECRET: 'test-jwt-secret-super-secure-1234567890',
      JWT_ISSUER: 'insiderview-cloud',
      GOOGLE_CLIENT_ID: '12345.apps.googleusercontent.com',
      GOOGLE_CLIENT_SECRET: 'gsec_mock_secret',
    };

    // 1. Desktop init succeeds with stateless HMAC state (> 128 chars) even if D1 init insert failed
    const initRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/google/init`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientType: 'desktop' }),
      }),
      env,
    );
    expect(initRes.status).toBe(200);
    const initData = (await initRes.json()) as { ok: boolean; state: string; authUrl: string };
    expect(initData.ok).toBe(true);
    expect(initData.state.startsWith('iv2.')).toBe(true);
    expect(initData.state.length).toBeGreaterThan(150);

    // Confirm row did NOT exist after init failure
    const preRow = raw
      .prepare('SELECT state FROM oauth_pending_sessions WHERE state = ?')
      .get(initData.state);
    expect(preRow).toBeUndefined();

    // 2. Poll before callback still reports pending via stateless HMAC verification
    const pollPending = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/google/poll?state=${encodeURIComponent(initData.state)}`),
      env,
    );
    expect(pollPending.status).toBe(200);
    expect(((await pollPending.json()) as { status: string }).status).toBe('pending');

    // 3. Callback renders desktop auto-close script & upserts completed row into D1
    const mockGoogleFetch = async (input: string): Promise<Response> => {
      if (input === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'ya29.desktop_mock' }), { status: 200 });
      }
      if (input === 'https://openidconnect.googleapis.com/v1/userinfo') {
        return new Response(
          JSON.stringify({
            sub: 'google-desktop-sub-777',
            email: 'desktop.trader@gmail.com',
            email_verified: true,
            name: 'Desktop Trader',
          }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected URL: ${input}`);
    };

    const cbRes = await handleWorkerRequest(
      new Request(
        `${WORKER_ORIGIN}/api/auth/google/callback?code=desktop_code&state=${encodeURIComponent(initData.state)}`,
      ),
      env,
      mockGoogleFetch,
    );
    expect(cbRes.status).toBe(200);
    const cbHtml = await cbRes.text();
    expect(cbHtml).toContain('Signed in to Insiderview');
    expect(cbHtml).toContain('window.close()');
    expect(cbHtml).toContain('id="iv-close-btn"');

    // Verify D1 row was upserted as completed even though init INSERT had failed!
    const postRow = raw
      .prepare('SELECT status, token FROM oauth_pending_sessions WHERE state = ?')
      .get(initData.state) as { status: string; token: string } | undefined;
    expect(postRow?.status).toBe('completed');
    expect(Boolean(postRow?.token)).toBe(true);

    // 4. Poll returns completed cleanly
    const pollDone = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/google/poll?state=${encodeURIComponent(initData.state)}`),
      env,
    );
    expect(pollDone.status).toBe(200);
    const pollDoneJson = (await pollDone.json()) as { status: string; user: { email: string } };
    expect(pollDoneJson.status).toBe('completed');
    expect(pollDoneJson.user.email).toBe('desktop.trader@gmail.com');
  });

  it('routes Desktop CloudSyncClient.initGoogleOAuth through window.insiderview.auth.cloudFetch and formats network failures cleanly', async () => {
    const { CloudSyncClient } = await import('../services/cloudSyncClient');
    const prevWindow = (globalThis as { window?: unknown }).window;
    const cloudFetchSpy = vi.fn(async (_params: { url: string; method?: string }) => ({
      ok: true as const,
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'application/json' },
      bodyText: JSON.stringify({
        ok: true,
        state: 'desktop_state_xyz',
        authUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=desktop_state_xyz',
        expiresAtMs: Date.now() + 300_000,
      }),
    }));

    (globalThis as { window?: unknown }).window = {
      insiderview: {
        auth: {
          cloudFetch: cloudFetchSpy,
        },
      },
    };

    try {
      const desktopClient = new CloudSyncClient({
        initialState: { serverUrl: WORKER_ORIGIN },
      });
      const init = await desktopClient.initGoogleOAuth('desktop');
      expect(cloudFetchSpy).toHaveBeenCalledTimes(1);
      expect(cloudFetchSpy.mock.calls[0]?.[0]).toMatchObject({
        url: `${WORKER_ORIGIN}/api/auth/google/init`,
        method: 'POST',
      });
      expect(init.state).toBe('desktop_state_xyz');

      const failingWebClient = new CloudSyncClient({
        initialState: { serverUrl: WORKER_ORIGIN },
        fetchFn: async () => {
          throw new TypeError('Failed to fetch');
        },
      });
      await expect(failingWebClient.initGoogleOAuth('web')).rejects.toThrow(
        /Cannot reach Cloud Auth server/,
      );
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });
});
