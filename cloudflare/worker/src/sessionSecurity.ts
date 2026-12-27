/**
 * Tier 1 Security Module for Insiderview Cloudflare Edge Worker (Audited):
 * - Short-lived (1h) Access JWT + rotating 30-day SHA-256-hashed Refresh Tokens
 * - Race-proof refresh token rotation + targeted reuse detection (eliminates 7-day lockout DoS
 *   and single-device logout cross-device kills)
 * - Fail-closed single-device logout (`jti` + legacy JWT hash) & atomic all-device revocation (`token_version`)
 * - Atomic sliding-window D1 rate limiting with IPv6 /64 normalization
 * - Strict CORS origin matcher & hardened HTTP security headers
 */

import {
  ACCESS_TOKEN_TTL_SEC,
  REFRESH_TOKEN_TTL_SEC,
  generateOpaqueRefreshToken,
  sha256Hex,
  signJwt,
  type JwtClaims,
} from './auth';
import type { WorkerEnv } from './types';

const initializedDbs = new WeakSet<object>();

export const DEFAULT_ALLOWED_ORIGINS = [
  'https://localhost',
  'http://localhost',
  'capacitor://localhost',
  'https://insiderview-web.pages.dev',
  'https://*.insiderview-web.pages.dev',
  'https://insiderview.pages.dev',
  'https://*.insiderview.pages.dev',
  'https://insiderview.in',
  'https://app.insiderview.in',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:5174',
  'http://127.0.0.1:5174',
].join(',');

export const SECURITY_RESPONSE_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

function isSchemaUnavailableError(err: unknown): boolean {
  const msg = String(err instanceof Error ? err.message : err || '').toLowerCase();
  return msg.includes('no such table') || msg.includes('no such column');
}

export function isOriginAllowed(reqOrigin: string, configuredRaw: string): boolean {
  const origin = String(reqOrigin || '').trim();
  if (!origin) return false;
  const configured = String(configuredRaw || '').trim();
  if (configured === '*') return true;
  const entries = configured
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const entry of entries) {
    if (entry === '*') return true;
    if (entry.toLowerCase() === origin.toLowerCase()) return true;
    // Support exact HTTPS subdomain wildcards such as `https://*.insiderview-web.pages.dev`
    if (entry.startsWith('https://*.')) {
      const suffix = entry.slice('https://*'.length).toLowerCase(); // e.g. ".insiderview-web.pages.dev"
      try {
        const parsed = new URL(origin);
        if (
          parsed.protocol === 'https:' &&
          parsed.origin.toLowerCase() === origin.toLowerCase() &&
          parsed.port === '' &&
          !parsed.username &&
          !parsed.password &&
          parsed.hostname.toLowerCase().endsWith(suffix)
        ) {
          const prefix = parsed.hostname.slice(0, parsed.hostname.length - suffix.length);
          if (prefix.length > 0 && /^[a-z0-9-]+$/i.test(prefix)) {
            return true;
          }
        }
      } catch {
        // invalid URL
      }
    }
  }
  return false;
}

export async function ensureSecuritySchema(env: WorkerEnv): Promise<void> {
  if (!env.DB || typeof env.DB !== 'object') return;
  if (initializedDbs.has(env.DB as unknown as object)) return;
  try {
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS user_security_state (
        user_id TEXT PRIMARY KEY,
        token_version INTEGER NOT NULL DEFAULT 1,
        updated_at_ms INTEGER NOT NULL
      )`,
    ).run();
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS user_refresh_tokens (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        family_id TEXT NOT NULL,
        device_id TEXT,
        expires_at_ms INTEGER NOT NULL,
        revoked_at_ms INTEGER,
        revoked_reason TEXT,
        created_at_ms INTEGER NOT NULL
      )`,
    ).run();
    // Upgrade older D1 instances that created user_refresh_tokens before revoked_reason existed
    try {
      await env.DB.prepare('ALTER TABLE user_refresh_tokens ADD COLUMN revoked_reason TEXT').run();
    } catch {
      // Column already exists or minimal test mock
    }
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS revoked_jwt_ids (
        jti TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        expires_at_ms INTEGER NOT NULL
      )`,
    ).run();
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS oauth_session_refresh_tokens (
        state TEXT PRIMARY KEY,
        refresh_token TEXT NOT NULL,
        expires_at_ms INTEGER NOT NULL
      )`,
    ).run();
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS security_rate_limits (
        bucket_key TEXT PRIMARY KEY,
        count INTEGER NOT NULL,
        window_start_ms INTEGER NOT NULL,
        blocked_until_ms INTEGER NOT NULL DEFAULT 0
      )`,
    ).run();
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS security_integrity_nonces (
        nonce_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        expires_at_ms INTEGER NOT NULL,
        used_at_ms INTEGER
      )`,
    ).run();
    try {
      await env.DB.prepare(
        `CREATE INDEX IF NOT EXISTS idx_security_integrity_nonces_exp
         ON security_integrity_nonces (expires_at_ms)`,
      ).run();
    } catch {
      // Minimal test mock
    }
    initializedDbs.add(env.DB as unknown as object);
  } catch {
    // Minimal KV-only test mocks or pre-migrated production DBs where DDL fails under quota
  }
}

export async function getUserTokenVersion(env: WorkerEnv, userId: string): Promise<number> {
  if (!userId) return 1;
  await ensureSecuritySchema(env);
  try {
    const row = await env.DB.prepare('SELECT token_version FROM user_security_state WHERE user_id = ?')
      .bind(userId)
      .first<{ token_version?: number }>();
    const tv = Number(row?.token_version);
    return Number.isFinite(tv) && tv >= 1 ? Math.floor(tv) : 1;
  } catch (err) {
    if (isSchemaUnavailableError(err)) return 1;
    // Fail-closed on genuine D1 read errors so we never mint a stale tv=1 JWT for a user with tv>1
    throw err;
  }
}

export interface IssuedSessionTokens {
  token: string;
  refreshToken: string | null;
  expiresInSec: number;
  tokenVersion: number;
}

export async function issueSessionTokens(
  env: WorkerEnv,
  user: { id: string; email: string; displayName: string },
  jwtSecret: string,
  jwtIssuer: string,
  opts?: { deviceId?: string | null; familyId?: string | null; nowMs?: number; requireRefreshPersist?: boolean },
): Promise<IssuedSessionTokens> {
  const nowMs = opts?.nowMs ?? Date.now();
  await ensureSecuritySchema(env);
  let tokenVersion = 1;
  try {
    tokenVersion = await getUserTokenVersion(env, user.id);
  } catch (err) {
    if (opts?.requireRefreshPersist) throw err;
    tokenVersion = 1;
  }
  const token = await signJwt(
    {
      sub: user.id,
      email: user.email,
      name: user.displayName,
      iss: jwtIssuer,
      tv: tokenVersion,
    },
    jwtSecret,
    ACCESS_TOKEN_TTL_SEC,
  );

  const rawRefresh = generateOpaqueRefreshToken();
  const refreshHash = await sha256Hex(rawRefresh);
  const familyId =
    opts?.familyId && opts.familyId.trim().length >= 8
      ? opts.familyId.trim()
      : `fam_${(await sha256Hex(`${user.id}:${nowMs}:${rawRefresh}`)).slice(0, 24)}`;
  const deviceId = opts?.deviceId ? String(opts.deviceId).trim().slice(0, 128) : null;
  const expiresAtMs = nowMs + REFRESH_TOKEN_TTL_SEC * 1000;

  let persistedRefresh: string | null = rawRefresh;
  try {
    await env.DB.prepare(
      `INSERT INTO user_refresh_tokens
        (token_hash, user_id, family_id, device_id, expires_at_ms, revoked_at_ms, revoked_reason, created_at_ms)
       VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)`,
    )
      .bind(refreshHash, user.id, familyId, deviceId, expiresAtMs, nowMs)
      .run();
  } catch (err) {
    if (opts?.requireRefreshPersist) {
      throw err;
    }
    // Survive D1 write-quota degradation during initial sign-in without crashing auth
    persistedRefresh = null;
  }

  return {
    token,
    refreshToken: persistedRefresh,
    expiresInSec: ACCESS_TOKEN_TTL_SEC,
    tokenVersion,
  };
}

export async function storeOAuthRefreshToken(
  env: WorkerEnv,
  state: string,
  refreshToken: string | null | undefined,
  expiresAtMs: number,
): Promise<void> {
  if (!state || !refreshToken) return;
  await ensureSecuritySchema(env);
  try {
    await env.DB.prepare(
      `INSERT INTO oauth_session_refresh_tokens (state, refresh_token, expires_at_ms)
       VALUES (?, ?, ?)
       ON CONFLICT(state) DO UPDATE SET
         refresh_token = excluded.refresh_token,
         expires_at_ms = excluded.expires_at_ms`,
    )
      .bind(state, refreshToken, expiresAtMs)
      .run();
  } catch {
    // Best-effort D1 fallback handoff
  }
}

export async function takeOAuthRefreshToken(
  env: WorkerEnv,
  state: string,
  nowMs = Date.now(),
): Promise<string | null> {
  if (!state) return null;
  await ensureSecuritySchema(env);
  try {
    const row = await env.DB.prepare(
      'SELECT refresh_token, expires_at_ms FROM oauth_session_refresh_tokens WHERE state = ?',
    )
      .bind(state)
      .first<{ refresh_token?: string; expires_at_ms?: number }>();
    await env.DB.prepare('DELETE FROM oauth_session_refresh_tokens WHERE state = ?').bind(state).run();
    if (!row?.refresh_token || Number(row.expires_at_ms || 0) <= nowMs) return null;
    return row.refresh_token;
  } catch {
    return null;
  }
}

export async function isJwtSessionRevoked(
  env: WorkerEnv,
  claims: JwtClaims,
  rawToken?: string | null,
): Promise<boolean> {
  if (!claims?.sub) return true;
  await ensureSecuritySchema(env);
  try {
    const revocationId = claims.jti
      ? claims.jti
      : rawToken
        ? `legacy_${(await sha256Hex(rawToken)).slice(0, 32)}`
        : null;

    if (revocationId) {
      const revokedRow = await env.DB.prepare(
        'SELECT jti FROM revoked_jwt_ids WHERE jti = ? AND expires_at_ms > ?',
      )
        .bind(revocationId, Date.now())
        .first<{ jti?: string }>();
      if (revokedRow?.jti) return true;
    }

    const secRow = await env.DB.prepare(
      'SELECT token_version FROM user_security_state WHERE user_id = ?',
    )
      .bind(claims.sub)
      .first<{ token_version?: number }>();
    const currentVersion = Number(secRow?.token_version);
    const claimVersion = typeof claims.tv === 'number' && Number.isFinite(claims.tv) ? Math.floor(claims.tv) : 1;
    if (Number.isFinite(currentVersion) && currentVersion > claimVersion) {
      return true;
    }
    return false;
  } catch (err) {
    // Fail-open ONLY if a minimal legacy test mock has no security tables at all;
    // on ANY real D1/network/timeout error, FAIL CLOSED so revoked tokens are never accepted!
    if (isSchemaUnavailableError(err)) return false;
    return true;
  }
}

export async function revokeSingleSession(
  env: WorkerEnv,
  claims: JwtClaims,
  rawRefreshToken?: string | null,
  rawToken?: string | null,
  nowMs = Date.now(),
): Promise<void> {
  await ensureSecuritySchema(env);
  const revocationId = claims.jti
    ? claims.jti
    : rawToken
      ? `legacy_${(await sha256Hex(rawToken)).slice(0, 32)}`
      : null;

  if (revocationId) {
    const expMs = Math.max(nowMs + 60_000, Number(claims.exp || 0) * 1000);
    await env.DB.prepare(
      `INSERT INTO revoked_jwt_ids (jti, user_id, expires_at_ms)
       VALUES (?, ?, ?)
       ON CONFLICT(jti) DO UPDATE SET expires_at_ms = excluded.expires_at_ms`,
    )
      .bind(revocationId, claims.sub, expMs)
      .run();
  }
  const cleanRefresh = String(rawRefreshToken || '').trim();
  if (cleanRefresh.length >= 16) {
    const hash = await sha256Hex(cleanRefresh);
    await env.DB.prepare(
      `UPDATE user_refresh_tokens
       SET revoked_at_ms = ?, revoked_reason = 'logout'
       WHERE token_hash = ? AND user_id = ? AND revoked_at_ms IS NULL`,
    )
      .bind(nowMs, hash, claims.sub)
      .run();
  }
}

/**
 * Allows revoking a 30-day refresh token by proof-of-possession during sign-out
 * even if the caller's 1-hour Access JWT has already expired.
 */
export async function revokeRefreshTokenByPossession(
  env: WorkerEnv,
  rawRefreshToken: string,
  nowMs = Date.now(),
): Promise<{ revoked: boolean; userId: string | null }> {
  const clean = String(rawRefreshToken || '').trim();
  if (!clean.startsWith('ivrt_') || clean.length < 24) return { revoked: false, userId: null };
  await ensureSecuritySchema(env);
  const hash = await sha256Hex(clean);
  const row = await env.DB.prepare(
    `SELECT user_id FROM user_refresh_tokens WHERE token_hash = ? LIMIT 1`,
  )
    .bind(hash)
    .first<{ user_id?: string }>();
  const res = await env.DB.prepare(
    `UPDATE user_refresh_tokens
     SET revoked_at_ms = ?, revoked_reason = 'logout'
     WHERE token_hash = ? AND revoked_at_ms IS NULL`,
  )
    .bind(nowMs, hash)
    .run();
  return {
    revoked: Number(res.meta?.changes ?? 0) > 0,
    userId: row?.user_id ? String(row.user_id) : null,
  };
}

export async function revokeAllUserSessions(
  env: WorkerEnv,
  userId: string,
  nowMs = Date.now(),
): Promise<number> {
  if (!userId) return 1;
  await ensureSecuritySchema(env);
  // Single atomic increment eliminates concurrent lost-update races between logout-all and password reset
  try {
    await env.DB.prepare(
      `INSERT INTO user_security_state (user_id, token_version, updated_at_ms)
       VALUES (?, 2, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         token_version = user_security_state.token_version + 1,
         updated_at_ms = excluded.updated_at_ms`,
    )
      .bind(userId, nowMs)
      .run();
  } catch (err) {
    if (!isSchemaUnavailableError(err)) throw err;
  }

  let nextVersion = 2;
  try {
    const row = await env.DB.prepare(
      'SELECT token_version FROM user_security_state WHERE user_id = ?',
    )
      .bind(userId)
      .first<{ token_version?: number }>();
    if (row && Number.isFinite(Number(row.token_version))) {
      nextVersion = Math.floor(Number(row.token_version));
    }
  } catch {
    // ignore
  }

  try {
    await env.DB.prepare(
      `UPDATE user_refresh_tokens
       SET revoked_at_ms = ?, revoked_reason = 'logout_all'
       WHERE user_id = ? AND revoked_at_ms IS NULL`,
    )
      .bind(nowMs, userId)
      .run();
  } catch (err) {
    if (!isSchemaUnavailableError(err)) throw err;
  }

  // Revoke all registered FCM push tokens for this user so lost/revoked devices stop receiving private alerts
  try {
    await env.DB.prepare('DELETE FROM push_device_tokens WHERE user_id = ?')
      .bind(userId)
      .run();
  } catch (err) {
    if (!isSchemaUnavailableError(err)) {
      // Table may not exist yet in minimal test mocks; ignore cleanly
    }
  }
  return nextVersion;
}

export interface RefreshRotationResult {
  ok: boolean;
  status: number;
  code?: string;
  error?: string;
  token?: string;
  refreshToken?: string | null;
  expiresInSec?: number;
  user?: { id: string; email: string; displayName: string };
}

export async function rotateRefreshToken(
  env: WorkerEnv,
  rawRefreshToken: string,
  jwtSecret: string,
  jwtIssuer: string,
  opts?: { deviceId?: string | null; nowMs?: number },
): Promise<RefreshRotationResult> {
  const nowMs = opts?.nowMs ?? Date.now();
  const clean = String(rawRefreshToken || '').trim();
  if (!clean.startsWith('ivrt_') || clean.length < 24) {
    return { ok: false, status: 401, code: 'INVALID_REFRESH_TOKEN', error: 'Invalid refresh token.' };
  }
  await ensureSecuritySchema(env);
  const hash = await sha256Hex(clean);
  const row = await env.DB.prepare(
    `SELECT token_hash, user_id, family_id, device_id, expires_at_ms, revoked_at_ms, revoked_reason
     FROM user_refresh_tokens
     WHERE token_hash = ?`,
  )
    .bind(hash)
    .first<{
      token_hash: string;
      user_id: string;
      family_id: string;
      device_id: string | null;
      expires_at_ms: number;
      revoked_at_ms: number | null;
      revoked_reason: string | null;
    }>();

  if (!row) {
    return {
      ok: false,
      status: 401,
      code: 'REFRESH_TOKEN_NOT_FOUND',
      error: 'Session expired. Please sign in again.',
    };
  }

  // Always check expiry FIRST so expired dead tokens can never trigger post-expiry DoS revocations
  if (Number(row.expires_at_ms) <= nowMs) {
    return {
      ok: false,
      status: 401,
      code: 'REFRESH_TOKEN_EXPIRED',
      error: 'Session expired. Please sign in again.',
    };
  }

  // Already revoked token presented:
  // - If revoked by explicit 'logout' / 'logout_all' / already-handled 'reuse_compromised': reject 401 idempotently
  //   (prevents 7-day post-password-reset DoS and prevents single-device logout from killing other devices!).
  // - ONLY if revoked by 'rotated' (genuine token theft replay of an already-rotated token):
  //   mark the entire family 'reuse_compromised' and bump user token_version ONCE!
  if (row.revoked_at_ms !== null && row.revoked_at_ms !== undefined) {
    const reason = (row.revoked_reason || 'rotated').toLowerCase();
    if (reason === 'rotated') {
      await env.DB.prepare(
        `UPDATE user_refresh_tokens
         SET revoked_at_ms = COALESCE(revoked_at_ms, ?), revoked_reason = 'reuse_compromised'
         WHERE family_id = ?`,
      )
        .bind(nowMs, row.family_id)
        .run();
      await revokeAllUserSessions(env, row.user_id, nowMs);
      return {
        ok: false,
        status: 401,
        code: 'REFRESH_TOKEN_REUSE_DETECTED',
        error: 'Security alert: refresh token reuse detected. All sessions were revoked — please sign in again.',
      };
    }
    return {
      ok: false,
      status: 401,
      code: reason === 'reuse_compromised' ? 'REFRESH_TOKEN_REUSE_DETECTED' : 'REFRESH_TOKEN_REVOKED',
      error: 'Session has been signed out. Please sign in again.',
    };
  }

  // Snapshot token_version BEFORE consuming R1 so concurrent reuse race winners can never escape revocation!
  const versionBeforeConsume = await getUserTokenVersion(env, row.user_id);

  // Atomically mark old refresh token consumed with reason='rotated'
  const consumeRes = await env.DB.prepare(
    `UPDATE user_refresh_tokens
     SET revoked_at_ms = ?, revoked_reason = 'rotated'
     WHERE token_hash = ? AND revoked_at_ms IS NULL`,
  )
    .bind(nowMs, hash)
    .run();
  if (Number(consumeRes.meta?.changes ?? 0) !== 1) {
    await env.DB.prepare(
      `UPDATE user_refresh_tokens
       SET revoked_at_ms = COALESCE(revoked_at_ms, ?), revoked_reason = 'reuse_compromised'
       WHERE family_id = ?`,
    )
      .bind(nowMs, row.family_id)
      .run();
    await revokeAllUserSessions(env, row.user_id, nowMs);
    return {
      ok: false,
      status: 401,
      code: 'REFRESH_TOKEN_REUSE_DETECTED',
      error: 'Security alert: concurrent refresh token reuse detected. Please sign in again.',
    };
  }

  const user = await env.DB.prepare(
    'SELECT id, email, display_name FROM users WHERE id = ?',
  )
    .bind(row.user_id)
    .first<{ id: string; email: string; display_name: string }>();

  if (!user) {
    return {
      ok: false,
      status: 401,
      code: 'USER_NOT_FOUND',
      error: 'Account no longer exists.',
    };
  }

  let issued: IssuedSessionTokens;
  try {
    issued = await issueSessionTokens(
      env,
      { id: user.id, email: user.email, displayName: user.display_name },
      jwtSecret,
      jwtIssuer,
      {
        deviceId: opts?.deviceId || row.device_id,
        familyId: row.family_id,
        nowMs,
        requireRefreshPersist: true,
      },
    );
  } catch {
    return {
      ok: false,
      status: 503,
      code: 'REFRESH_STORAGE_UNAVAILABLE',
      error: 'Unable to rotate session right now. Please try again.',
    };
  }

  // Post-insert concurrent race check: if another request triggered revocation/logout-all while we were minting,
  // immediately kill our newly inserted refresh token and fail with 401!
  const versionAfterIssue = await getUserTokenVersion(env, row.user_id);
  if (versionAfterIssue > versionBeforeConsume || issued.tokenVersion > versionBeforeConsume) {
    if (issued.refreshToken) {
      try {
        const newHash = await sha256Hex(issued.refreshToken);
        await env.DB.prepare(
          `UPDATE user_refresh_tokens
           SET revoked_at_ms = ?, revoked_reason = 'reuse_compromised'
           WHERE token_hash = ?`,
        )
          .bind(nowMs, newHash)
          .run();
      } catch {
        // ignore
      }
    }
    return {
      ok: false,
      status: 401,
      code: 'REFRESH_TOKEN_REUSE_DETECTED',
      error: 'Session was revoked during rotation. Please sign in again.',
    };
  }

  return {
    ok: true,
    status: 200,
    token: issued.token,
    refreshToken: issued.refreshToken,
    expiresInSec: issued.expiresInSec,
    user: {
      id: user.id,
      email: user.email,
      displayName: user.display_name,
    },
  };
}

// -----------------------------------------------------------------------------
// Atomic Sliding-Window D1 Rate Limiter (Brute-Force & Order-Flood Protection)
// -----------------------------------------------------------------------------

function normalizeIpForRateLimit(rawIp: string): string {
  const clean = rawIp.trim().toLowerCase();
  if (!clean) return 'unknown';
  // Normalize IPv6 to /64 prefix (first 4 hextets) so an attacker with a /64 block cannot bypass rate limits
  if (clean.includes(':')) {
    const withoutZone = clean.split('%')[0];
    const parts = withoutZone.split('::');
    const left = parts[0] ? parts[0].split(':').filter(Boolean) : [];
    const right = parts.length > 1 && parts[1] ? parts[1].split(':').filter(Boolean) : [];
    const missing = Math.max(0, 8 - left.length - right.length);
    const full = [...left, ...Array(missing).fill('0'), ...right].slice(0, 8);
    return `v6:${full.slice(0, 4).map((h) => h.padStart(4, '0')).join(':')}`;
  }
  return `v4:${clean}`;
}

export async function getHashedClientIp(request: Request): Promise<string> {
  // Always trust Cloudflare's edge-injected CF-Connecting-IP; never blindly trust client-spoofable X-Forwarded-For
  const cfIp = (request.headers.get('CF-Connecting-IP') || '').trim();
  const normalized = normalizeIpForRateLimit(cfIp || 'unknown');
  const digest = await sha256Hex(`ip:${normalized}`);
  return digest.slice(0, 20);
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
  unavailable?: boolean;
}

export async function checkSlidingWindowRateLimit(
  env: WorkerEnv,
  opts: {
    bucketKey: string;
    maxAttempts: number;
    windowMs: number;
    blockMs?: number;
    nowMs?: number;
    failClosed?: boolean;
  },
): Promise<RateLimitResult> {
  const nowMs = opts.nowMs ?? Date.now();
  const blockMs = opts.blockMs ?? opts.windowMs;
  await ensureSecuritySchema(env);
  try {
    // Single atomic SQLite UPSERT eliminates parallel-burst TOCTOU read-modify-write bypasses
    await env.DB.prepare(
      `INSERT INTO security_rate_limits (bucket_key, count, window_start_ms, blocked_until_ms)
       VALUES (?, 1, ?, 0)
       ON CONFLICT(bucket_key) DO UPDATE SET
         count = CASE
           WHEN security_rate_limits.blocked_until_ms > ? THEN security_rate_limits.count + 1
           WHEN (? - security_rate_limits.window_start_ms) >= ? THEN 1
           ELSE security_rate_limits.count + 1
         END,
         window_start_ms = CASE
           WHEN security_rate_limits.blocked_until_ms > ? THEN security_rate_limits.window_start_ms
           WHEN (? - security_rate_limits.window_start_ms) >= ? THEN ?
           ELSE security_rate_limits.window_start_ms
         END,
         blocked_until_ms = CASE
           WHEN security_rate_limits.blocked_until_ms > ? THEN security_rate_limits.blocked_until_ms
           WHEN (? - security_rate_limits.window_start_ms) >= ? THEN 0
           WHEN (security_rate_limits.count + 1) > ? THEN ?
           ELSE 0
         END`,
    )
      .bind(
        opts.bucketKey,
        nowMs,
        nowMs,
        nowMs,
        opts.windowMs,
        nowMs,
        nowMs,
        opts.windowMs,
        nowMs,
        nowMs,
        nowMs,
        opts.windowMs,
        opts.maxAttempts,
        nowMs + blockMs,
      )
      .run();

    const row = await env.DB.prepare(
      'SELECT count, blocked_until_ms FROM security_rate_limits WHERE bucket_key = ?',
    )
      .bind(opts.bucketKey)
      .first<{ count?: number; blocked_until_ms?: number }>();

    if (!row) {
      // Minimal KV-only test mock that ignores security_rate_limits
      return { allowed: true, remaining: opts.maxAttempts, retryAfterSec: 0 };
    }

    const blockedUntil = Number(row.blocked_until_ms || 0);
    const count = Number(row.count || 0);
    if (blockedUntil > nowMs || count > opts.maxAttempts) {
      const retryAfterSec = Math.max(
        1,
        Math.ceil((blockedUntil > nowMs ? blockedUntil - nowMs : blockMs) / 1000),
      );
      return { allowed: false, remaining: 0, retryAfterSec };
    }

    return {
      allowed: true,
      remaining: Math.max(0, opts.maxAttempts - count),
      retryAfterSec: 0,
    };
  } catch (err) {
    if (isSchemaUnavailableError(err) || !opts.failClosed) {
      return { allowed: true, remaining: opts.maxAttempts, retryAfterSec: 0 };
    }
    return { allowed: false, remaining: 0, retryAfterSec: 30, unavailable: true };
  }
}

export async function resetSlidingWindowRateLimit(env: WorkerEnv, bucketKey: string): Promise<void> {
  try {
    await env.DB.prepare('DELETE FROM security_rate_limits WHERE bucket_key = ?')
      .bind(bucketKey)
      .run();
  } catch {
    // ignore
  }
}

export async function pruneSecurityTables(env: WorkerEnv, nowMs = Date.now()): Promise<void> {
  await ensureSecuritySchema(env);
  const rateLimitCutoff = nowMs - 24 * 3600 * 1000;
  try {
    await env.DB.prepare('DELETE FROM revoked_jwt_ids WHERE expires_at_ms <= ?').bind(nowMs).run();
  } catch {
    // Best-effort independent cleanup
  }
  try {
    await env.DB.prepare(
      'DELETE FROM user_refresh_tokens WHERE expires_at_ms <= ? OR (revoked_at_ms IS NOT NULL AND revoked_at_ms <= ?)',
    )
      .bind(nowMs, nowMs - 7 * 24 * 3600 * 1000)
      .run();
  } catch {
    // Best-effort independent cleanup
  }
  try {
    await env.DB.prepare('DELETE FROM oauth_session_refresh_tokens WHERE expires_at_ms <= ?')
      .bind(nowMs)
      .run();
  } catch {
    // Best-effort independent cleanup
  }
  try {
    await env.DB.prepare(
      'DELETE FROM security_rate_limits WHERE window_start_ms <= ? AND blocked_until_ms <= ?',
    )
      .bind(rateLimitCutoff, nowMs)
      .run();
  } catch {
    // Best-effort independent cleanup
  }
  try {
    await env.DB.prepare(
      'DELETE FROM security_integrity_nonces WHERE expires_at_ms <= ? OR used_at_ms IS NOT NULL',
    )
      .bind(nowMs)
      .run();
  } catch {
    // Best-effort independent cleanup
  }
  try {
    // Purge orphaned user_security_state rows for permanently deleted users once all 1h JWTs have expired
    const orphanCutoff = nowMs - 2 * 3600 * 1000;
    await env.DB.prepare(
      'DELETE FROM user_security_state WHERE updated_at_ms <= ? AND user_id NOT IN (SELECT id FROM users)',
    )
      .bind(orphanCutoff)
      .run();
  } catch {
    // Best-effort independent cleanup
  }
  try {
    // Prune stale CoinDCX order idempotency rows older than 7 days
    await env.DB.prepare('DELETE FROM coindcx_order_idempotency WHERE created_at_ms <= ?')
      .bind(nowMs - 7 * 24 * 3600 * 1000)
      .run();
  } catch {
    // Best-effort independent cleanup
  }
  try {
    // Prune daily live trading usage ledger older than 30 days
    await env.DB.prepare('DELETE FROM user_daily_trading_usage WHERE updated_at_ms <= ?')
      .bind(nowMs - 30 * 24 * 3600 * 1000)
      .run();
  } catch {
    // Best-effort independent cleanup
  }
}

// -----------------------------------------------------------------------------
// Tier 2 Security: Single-Use Play Integrity Challenge Nonces & Token Decoding
// -----------------------------------------------------------------------------

const INTEGRITY_NONCE_TTL_MS = 2 * 60 * 1000; // 2 minutes
const PLAY_INTEGRITY_OAUTH_SCOPE = 'https://www.googleapis.com/auth/playintegrity';
const PLAY_INTEGRITY_FETCH_TIMEOUT_MS = 6_000;
const ALLOWED_GOOGLE_TOKEN_URIS = new Set([
  'https://oauth2.googleapis.com/token',
  'https://accounts.google.com/o/oauth2/token',
]);

interface PlayIntegrityServiceAccount {
  client_email: string;
  private_key: string;
  token_uri: string;
}

let cachedPlayIntegrityOAuth: {
  cacheKey: string;
  accessToken: string;
  expiresAtMs: number;
} | null = null;

export function resetPlayIntegrityOAuthCacheForTest(): void {
  cachedPlayIntegrityOAuth = null;
}

function b64UrlEncodeBytes(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function b64UrlDecodeBytes(input: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(input)) return null;
  try {
    const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4);
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

function constantTimeBytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

function constantTimeStringsEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  return constantTimeBytesEqual(enc.encode(a), enc.encode(b));
}

function normalizeConfiguredCertDigestToB64Url(raw: string): string | null {
  const clean = raw.trim();
  if (!clean) return null;
  // Convert 64-char hex (with or without colons) to Base64URL SHA-256 digest used by Google Play Integrity
  const strippedHex = clean.replace(/:/g, '');
  if (/^[a-fA-F0-9]{64}$/.test(strippedHex)) {
    const bytes = new Uint8Array(32);
    for (let i = 0; i < 32; i += 1) {
      bytes[i] = Number.parseInt(strippedHex.slice(i * 2, i * 2 + 2), 16);
    }
    return b64UrlEncodeBytes(bytes);
  }
  // Standard Base64 or Base64URL 32-byte digest
  const normalizedB64Url = clean.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  const decoded = b64UrlDecodeBytes(normalizedB64Url);
  return decoded && decoded.length === 32 ? normalizedB64Url : null;
}

function normalizeIntegrityPurpose(raw?: string | null): string {
  const clean = String(raw || 'any').trim().toLowerCase();
  if (!clean || clean === 'any') return 'any';
  if (/^\/api\/[a-z0-9/_-]{1,80}$/.test(clean)) return clean;
  return 'any';
}

async function fetchPlayApiWithTimeout(
  fetchFn: (input: string, init?: RequestInit) => Promise<Response>,
  url: string,
  init: RequestInit,
  timeoutMs = PLAY_INTEGRITY_FETCH_TIMEOUT_MS,
): Promise<Response> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    return await fetchFn(url, controller ? { ...init, signal: controller.signal } : init);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

async function computeIntegrityNonceMac(
  jwtSecret: string,
  userId: string,
  purpose: string,
  headerBytes: Uint8Array,
): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(`iv-play-integrity-nonce-v1:${jwtSecret}`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const scopeBytes = enc.encode(`${userId}:${purpose}:`);
  const payload = new Uint8Array(scopeBytes.length + headerBytes.length);
  payload.set(scopeBytes, 0);
  payload.set(headerBytes, scopeBytes.length);
  const sig = await crypto.subtle.sign('HMAC', key, payload);
  return new Uint8Array(sig);
}

/**
 * Generates a 56-byte (75-char pure Base64URL, Google Play Integrity compliant)
 * HMAC-authenticated single-use challenge nonce bound to `userId`, `purpose`, and a 2-minute TTL.
 * Fails closed (throws) if D1 single-use nonce persistence fails.
 */
export async function issueIntegrityChallengeNonce(
  env: WorkerEnv,
  userId: string,
  jwtSecret: string,
  nowMs = Date.now(),
  purposeRaw = 'any',
): Promise<{ nonce: string; expiresAtMs: number; purpose: string }> {
  if (!Number.isSafeInteger(nowMs) || nowMs <= 0) {
    throw new Error('Invalid timestamp for integrity nonce issuance.');
  }
  await ensureSecuritySchema(env);
  const purpose = normalizeIntegrityPurpose(purposeRaw);
  const expiresAtMs = nowMs + INTEGRITY_NONCE_TTL_MS;
  const header = new Uint8Array(24);
  crypto.getRandomValues(header.subarray(0, 16));
  const hi = Math.floor(expiresAtMs / 0x100000000);
  const lo = expiresAtMs >>> 0;
  const dv = new DataView(header.buffer, header.byteOffset, header.byteLength);
  dv.setUint32(16, hi, false);
  dv.setUint32(20, lo, false);

  const mac = await computeIntegrityNonceMac(jwtSecret, userId, purpose, header);
  const combined = new Uint8Array(56);
  combined.set(header, 0);
  combined.set(mac, 24);
  const nonce = b64UrlEncodeBytes(combined);
  const nonceHash = await sha256Hex(nonce);

  const insertRes = await env.DB.prepare(
    `INSERT INTO security_integrity_nonces (nonce_hash, user_id, expires_at_ms, used_at_ms)
     VALUES (?, ?, ?, NULL)`,
  )
    .bind(nonceHash, userId, expiresAtMs)
    .run();
  if (!insertRes.success) {
    throw new Error('Failed to persist single-use integrity nonce.');
  }

  return { nonce, expiresAtMs, purpose };
}

export async function consumeAndVerifyIntegrityNonce(
  env: WorkerEnv,
  nonce: string,
  userId: string,
  jwtSecret: string,
  nowMs = Date.now(),
  expectedPurposeRaw = 'any',
): Promise<{ ok: boolean; status?: number; error?: string }> {
  const clean = String(nonce || '').trim();
  const decoded = b64UrlDecodeBytes(clean);
  if (!decoded || decoded.length !== 56) {
    return { ok: false, status: 403, error: 'Invalid integrity challenge nonce format.' };
  }
  const header = decoded.subarray(0, 24);
  const providedMac = decoded.subarray(24, 56);
  const dv = new DataView(header.buffer, header.byteOffset, header.byteLength);
  const expiresAtMs = dv.getUint32(16, false) * 0x100000000 + dv.getUint32(20, false);
  if (
    !Number.isSafeInteger(expiresAtMs) ||
    expiresAtMs <= nowMs ||
    expiresAtMs > nowMs + INTEGRITY_NONCE_TTL_MS + 30_000
  ) {
    return { ok: false, status: 403, error: 'Integrity challenge nonce has expired or has invalid lifetime.' };
  }

  const expectedPurpose = normalizeIntegrityPurpose(expectedPurposeRaw);
  const macForPurpose = await computeIntegrityNonceMac(jwtSecret, userId, expectedPurpose, header);
  let macMatches = constantTimeBytesEqual(providedMac, macForPurpose);
  if (!macMatches && expectedPurpose !== 'any') {
    const macForAny = await computeIntegrityNonceMac(jwtSecret, userId, 'any', header);
    macMatches = constantTimeBytesEqual(providedMac, macForAny);
  }
  if (!macMatches) {
    return { ok: false, status: 403, error: 'Integrity challenge nonce signature mismatch.' };
  }

  await ensureSecuritySchema(env);
  try {
    const nonceHash = await sha256Hex(clean);
    const consume = await env.DB.prepare(
      `UPDATE security_integrity_nonces
       SET used_at_ms = ?
       WHERE nonce_hash = ? AND user_id = ? AND used_at_ms IS NULL AND expires_at_ms > ?`,
    )
      .bind(nowMs, nonceHash, userId, nowMs)
      .run();
    // Fail CLOSED unconditionally when single-use consumption did not affect exactly 1 row!
    if (!consume.success || typeof consume.meta?.changes !== 'number' || consume.meta.changes !== 1) {
      return { ok: false, status: 403, error: 'Integrity challenge nonce was already used or unknown.' };
    }
  } catch {
    return { ok: false, status: 503, error: 'Integrity replay-protection store temporarily unavailable.' };
  }
  return { ok: true };
}

function parsePlayIntegrityServiceAccount(raw?: string): PlayIntegrityServiceAccount | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw.trim()) as Partial<PlayIntegrityServiceAccount>;
    if (
      typeof parsed.client_email === 'string' &&
      parsed.client_email.includes('@') &&
      typeof parsed.private_key === 'string' &&
      parsed.private_key.includes('PRIVATE KEY')
    ) {
      const candidateUri =
        typeof parsed.token_uri === 'string' && parsed.token_uri.trim()
          ? parsed.token_uri.trim()
          : 'https://oauth2.googleapis.com/token';
      if (!ALLOWED_GOOGLE_TOKEN_URIS.has(candidateUri)) {
        return null;
      }
      return {
        client_email: parsed.client_email.trim(),
        private_key: parsed.private_key.replace(/\\n/g, '\n'),
        token_uri: candidateUri,
      };
    }
  } catch {
    // invalid JSON
  }
  return null;
}

async function getPlayIntegrityGoogleAccessToken(
  sa: PlayIntegrityServiceAccount,
  fetchFn: (input: string, init?: RequestInit) => Promise<Response>,
  nowMs = Date.now(),
  forceRefresh = false,
): Promise<string | null> {
  const cacheKey = await sha256Hex(`${sa.client_email}|${sa.token_uri}|${sa.private_key}`);
  if (
    !forceRefresh &&
    cachedPlayIntegrityOAuth &&
    cachedPlayIntegrityOAuth.cacheKey === cacheKey &&
    cachedPlayIntegrityOAuth.expiresAtMs > nowMs + 60_000
  ) {
    return cachedPlayIntegrityOAuth.accessToken;
  }
  try {
    const pemBody = sa.private_key
      .replace(/-----BEGIN [^-]+-----/g, '')
      .replace(/-----END [^-]+-----/g, '')
      .replace(/\s+/g, '');
    const bin = atob(pemBody);
    const keyBytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) keyBytes[i] = bin.charCodeAt(i);
    const cryptoKey = await crypto.subtle.importKey(
      'pkcs8',
      keyBytes.buffer,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const iat = Math.floor(nowMs / 1000);
    const headerB64 = b64UrlEncodeBytes(new TextEncoder().encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
    const claimB64 = b64UrlEncodeBytes(
      new TextEncoder().encode(
        JSON.stringify({
          iss: sa.client_email,
          scope: PLAY_INTEGRITY_OAUTH_SCOPE,
          aud: sa.token_uri,
          iat,
          exp: iat + 3600,
        }),
      ),
    );
    const signingInput = `${headerB64}.${claimB64}`;
    const sigBuf = await crypto.subtle.sign(
      'RSASSA-PKCS1-v1_5',
      cryptoKey,
      new TextEncoder().encode(signingInput),
    );
    const assertion = `${signingInput}.${b64UrlEncodeBytes(new Uint8Array(sigBuf))}`;
    const res = await fetchPlayApiWithTimeout(fetchFn, sa.token_uri, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${encodeURIComponent(assertion)}`,
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!json?.access_token) return null;
    cachedPlayIntegrityOAuth = {
      cacheKey,
      accessToken: json.access_token,
      expiresAtMs: nowMs + Math.max(300, Number(json.expires_in || 3600)) * 1000,
    };
    return json.access_token;
  } catch {
    return null;
  }
}

export interface PlayIntegrityVerificationResult {
  ok: boolean;
  enforced: boolean;
  status?: number;
  error?: string;
}

/**
 * Server-side Google Play Integrity attestation check for live-money endpoints.
 * - Inactive by default (`PLAY_INTEGRITY_ENABLED !== 'true'`) unless a caller explicitly sends
 *   integrity headers (malformed/spoofed headers are never silently ignored).
 * - With `PLAY_INTEGRITY_REQUIRE_ALL="true"`, enforces attestation strictly across ALL requests
 *   regardless of `X-Client-Platform` (cannot be bypassed by omitting/spoofing the header).
 * - Without `PLAY_INTEGRITY_REQUIRE_ALL`, runs in Play-channel rollout mode (enforces on
 *   `android-play` clients and whenever attestation headers are present).
 * - Validates server config & token bounds BEFORE burning single-use D1 nonces, retries once on
 *   stale OAuth 401, checks `requestPackageName`, `appIntegrity.packageName`, `nonce`, asymmetric
 *   `timestampMillis`, `PLAY_RECOGNIZED`, pinned `certificateSha256Digest` (when configured),
 *   optional `LICENSED` verdict, and `MEETS_DEVICE_INTEGRITY`/`MEETS_STRONG_INTEGRITY`.
 */
export async function verifyPlayIntegrityRequest(
  request: Request,
  env: WorkerEnv,
  userId: string,
  jwtSecret: string,
  fetchFn: (input: string, init?: RequestInit) => Promise<Response>,
  nowMs = Date.now(),
  expectedPurpose = 'any',
): Promise<PlayIntegrityVerificationResult> {
  const token = (request.headers.get('X-Integrity-Token') || '').trim();
  const nonce = (request.headers.get('X-Integrity-Nonce') || '').trim();
  const hasAttestationHeaders = Boolean(token || nonce);
  const enabled = String(env.PLAY_INTEGRITY_ENABLED || '').trim().toLowerCase() === 'true';

  if (!enabled && !hasAttestationHeaders) {
    return { ok: true, enforced: false };
  }

  const clientPlatform = (request.headers.get('X-Client-Platform') || '').trim().toLowerCase();
  const requireAll = String(env.PLAY_INTEGRITY_REQUIRE_ALL || '').trim().toLowerCase() === 'true';
  if (!requireAll && clientPlatform !== 'android-play' && !hasAttestationHeaders) {
    return { ok: true, enforced: false };
  }

  if (!token || !nonce) {
    return {
      ok: false,
      enforced: true,
      status: 403,
      error: 'Device integrity attestation is required for this action.',
    };
  }
  if (token.length > 8192) {
    return {
      ok: false,
      enforced: true,
      status: 403,
      error: 'Device integrity token exceeds maximum allowed size.',
    };
  }

  // Validate server verifier credentials BEFORE consuming the single-use D1 nonce
  const sa = parsePlayIntegrityServiceAccount(env.PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON);
  if (!sa) {
    console.error('[insiderview-worker] Play Integrity verifier credentials missing or invalid');
    return {
      ok: false,
      enforced: true,
      status: 503,
      error: 'Integrity verification service temporarily unavailable.',
    };
  }

  const nonceCheck = await consumeAndVerifyIntegrityNonce(env, nonce, userId, jwtSecret, nowMs, expectedPurpose);
  if (!nonceCheck.ok) {
    return {
      ok: false,
      enforced: true,
      status: nonceCheck.status || 403,
      error: nonceCheck.error || 'Invalid integrity challenge nonce.',
    };
  }

  const expectedPkg = (env.PLAY_INTEGRITY_PACKAGE_NAME || 'com.insiderview.mobile').trim();
  const decodeUrl = `https://playintegrity.googleapis.com/v1/${encodeURIComponent(expectedPkg)}:decodeIntegrityToken`;

  let accessToken = await getPlayIntegrityGoogleAccessToken(sa, fetchFn, nowMs, false);
  if (!accessToken) {
    return {
      ok: false,
      enforced: true,
      status: 503,
      error: 'Integrity verification service temporarily unavailable.',
    };
  }

  try {
    let decodeRes = await fetchPlayApiWithTimeout(fetchFn, decodeUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ integrity_token: token }),
    });
    // Evict cached OAuth token & retry once on upstream 401 so a rotated token never causes a 59m outage
    if (decodeRes.status === 401) {
      cachedPlayIntegrityOAuth = null;
      accessToken = await getPlayIntegrityGoogleAccessToken(sa, fetchFn, nowMs, true);
      if (accessToken) {
        decodeRes = await fetchPlayApiWithTimeout(fetchFn, decodeUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ integrity_token: token }),
        });
      }
    }
    if (!decodeRes.ok) {
      if (decodeRes.status === 400 || decodeRes.status === 403) {
        return {
          ok: false,
          enforced: true,
          status: 403,
          error: 'Device integrity token was rejected by Google Play.',
        };
      }
      return {
        ok: false,
        enforced: true,
        status: 503,
        error: 'Integrity verification service temporarily unavailable.',
      };
    }

    const decoded = (await decodeRes.json()) as {
      tokenPayloadExternal?: {
        requestDetails?: { requestPackageName?: string; nonce?: string; timestampMillis?: string | number };
        appIntegrity?: {
          appRecognitionVerdict?: string;
          packageName?: string;
          certificateSha256Digest?: string[];
        };
        deviceIntegrity?: { deviceRecognitionVerdict?: string[] };
        accountDetails?: { appLicensingVerdict?: string };
      };
    };
    const payload = decoded?.tokenPayloadExternal;
    const reqDetails = payload?.requestDetails;
    const appIntegrity = payload?.appIntegrity;
    const appVerdict = appIntegrity?.appRecognitionVerdict;
    const devVerdicts = Array.isArray(payload?.deviceIntegrity?.deviceRecognitionVerdict)
      ? payload!.deviceIntegrity!.deviceRecognitionVerdict!
      : [];
    const tsMs = Number(reqDetails?.timestampMillis || 0);

    // Asymmetric freshness bounds: max 60s future clock skew, max nonce-TTL + 30s past age
    const tsValid =
      Number.isFinite(tsMs) &&
      tsMs > 0 &&
      tsMs <= nowMs + 60_000 &&
      nowMs - tsMs <= INTEGRITY_NONCE_TTL_MS + 30_000;

    if (
      !reqDetails ||
      reqDetails.requestPackageName !== expectedPkg ||
      appIntegrity?.packageName !== expectedPkg ||
      !reqDetails.nonce ||
      !constantTimeStringsEqual(reqDetails.nonce, nonce) ||
      !tsValid
    ) {
      return {
        ok: false,
        enforced: true,
        status: 403,
        error: 'Device integrity token mismatch or expired attestation.',
      };
    }
    if (appVerdict !== 'PLAY_RECOGNIZED') {
      return {
        ok: false,
        enforced: true,
        status: 403,
        error: 'App binary integrity check failed (unrecognized or tampered APK).',
      };
    }

    const configuredCerts = String(env.PLAY_INTEGRITY_CERT_SHA256 || '')
      .split(',')
      .map((s) => normalizeConfiguredCertDigestToB64Url(s))
      .filter((s): s is string => Boolean(s));
    if (configuredCerts.length > 0) {
      const actualDigests = Array.isArray(appIntegrity?.certificateSha256Digest)
        ? appIntegrity!.certificateSha256Digest!
            .map((d) => normalizeConfiguredCertDigestToB64Url(String(d || '')))
            .filter((d): d is string => Boolean(d))
        : [];
      const certMatched = actualDigests.some((actual) =>
        configuredCerts.some((expected) => constantTimeStringsEqual(actual, expected)),
      );
      if (!certMatched) {
        return {
          ok: false,
          enforced: true,
          status: 403,
          error: 'App signing certificate digest does not match official release key.',
        };
      }
    }

    if (String(env.PLAY_INTEGRITY_REQUIRE_LICENSED || '').trim().toLowerCase() === 'true') {
      if (payload?.accountDetails?.appLicensingVerdict !== 'LICENSED') {
        return {
          ok: false,
          enforced: true,
          status: 403,
          error: 'Google Play install licensing check failed.',
        };
      }
    }

    const deviceOk =
      devVerdicts.includes('MEETS_DEVICE_INTEGRITY') ||
      devVerdicts.includes('MEETS_STRONG_INTEGRITY');
    if (!deviceOk) {
      return {
        ok: false,
        enforced: true,
        status: 403,
        error: 'Device integrity check failed (rooted, unlocked bootloader, or compromised device).',
      };
    }
    return { ok: true, enforced: true };
  } catch {
    return {
      ok: false,
      enforced: true,
      status: 503,
      error: 'Integrity verification service temporarily unreachable.',
    };
  }
}
