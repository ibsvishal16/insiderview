import {
  ACCESS_TOKEN_TTL_SEC,
  generateUserId,
  hashPassword,
  isValidEmail,
  normalizeEmail,
} from './auth';
import {
  DEFAULT_ALLOWED_ORIGINS,
  SECURITY_RESPONSE_HEADERS,
  isOriginAllowed,
  issueSessionTokens,
  revokeAllUserSessions,
  storeOAuthRefreshToken,
  takeOAuthRefreshToken,
} from './sessionSecurity';
import type { D1DatabaseLike, WorkerEnv } from './types';

export type AuthFetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const encoder = new TextEncoder();

export const EMAIL_OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const EMAIL_OTP_COOLDOWN_MS = 30 * 1000; // 30 seconds between resends
export const EMAIL_OTP_MAX_PER_15M = 5;
export const EMAIL_OTP_MAX_ATTEMPTS = 5;
export const OAUTH_SESSION_TTL_MS = 5 * 60 * 1000; // 5 minutes

function toHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function base64UrlEncode(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlDecodeToString(b64u: string): string {
  const padded = b64u.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64u.length % 4)) % 4);
  return atob(padded);
}

async function hmacSha256Base64Url(input: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(input));
  return base64UrlEncode(new Uint8Array(sig));
}

interface StatelessOAuthStatePayload {
  cv: string;
  ct: 'desktop' | 'web' | 'mobile';
  ro: string | null;
  exp: number;
  n: string;
  did?: string | null;
}

async function deriveOAuthStateAesKey(secret: string): Promise<CryptoKey> {
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode(`iv_oauth_state_aes_v2:${secret}`));
  return crypto.subtle.importKey('raw', hash, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

function base64UrlDecodeBytes(b64u: string): Uint8Array<ArrayBuffer> {
  const bin = base64UrlDecodeToString(b64u);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

async function signStatelessOAuthState(
  payload: StatelessOAuthStatePayload,
  secret: string,
): Promise<string> {
  // Encrypt PKCE code_verifier & metadata with AES-256-GCM so code_verifier never travels in plaintext URLs
  const key = await deriveOAuthStateAesKey(secret);
  const iv = new Uint8Array(new ArrayBuffer(12));
  crypto.getRandomValues(iv);
  const plain = encoder.encode(JSON.stringify(payload));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain);
  return `iv2.${base64UrlEncode(iv)}.${base64UrlEncode(new Uint8Array(ct))}`;
}

async function verifyStatelessOAuthState(
  state: string,
  secret: string,
): Promise<StatelessOAuthStatePayload | null> {
  if (!secret) return null;
  if (state.startsWith('iv2.')) {
    const parts = state.split('.');
    if (parts.length !== 3) return null;
    const [, ivB64, ctB64] = parts;
    if (!ivB64 || !ctB64) return null;
    try {
      const key = await deriveOAuthStateAesKey(secret);
      const iv = base64UrlDecodeBytes(ivB64);
      const ct = base64UrlDecodeBytes(ctB64);
      if (iv.length !== 12 || ct.length < 16) return null;
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
      const parsed = JSON.parse(new TextDecoder().decode(plain)) as StatelessOAuthStatePayload;
      if (!parsed || typeof parsed.cv !== 'string' || typeof parsed.exp !== 'number') return null;
      return parsed;
    } catch {
      return null;
    }
  }
  if (!state.startsWith('iv1.')) return null;
  const parts = state.split('.');
  if (parts.length !== 3) return null;
  const [, encoded, sig] = parts;
  if (!encoded || !sig) return null;
  const expected = await hmacSha256Base64Url(`iv_oauth_v1.${encoded}`, secret);
  if (!timingSafeEqualStrings(sig, expected)) return null;
  try {
    const parsed = JSON.parse(base64UrlDecodeToString(encoded)) as StatelessOAuthStatePayload;
    if (!parsed || typeof parsed.cv !== 'string' || typeof parsed.exp !== 'number') return null;
    return parsed;
  } catch {
    return null;
  }
}

const memoryOAuthPollStore = new Map<string, { exp: number; payload: Record<string, unknown> }>();
const consumedOAuthStates = new Map<string, number>();

function markOAuthStateConsumed(state: string, nowMs = Date.now()): void {
  consumedOAuthStates.set(state, nowMs + OAUTH_SESSION_TTL_MS);
  if (consumedOAuthStates.size > 300) {
    for (const [k, exp] of consumedOAuthStates) {
      if (exp <= nowMs) consumedOAuthStates.delete(k);
    }
  }
}

function isOAuthStateConsumed(state: string, nowMs = Date.now()): boolean {
  const exp = consumedOAuthStates.get(state);
  if (exp === undefined) return false;
  if (exp <= nowMs) {
    consumedOAuthStates.delete(state);
    return false;
  }
  return true;
}

function getWorkerEdgeCache(): Cache | null {
  try {
    if (typeof caches !== 'undefined' && (caches as unknown as { default?: Cache }).default) {
      return (caches as unknown as { default: Cache }).default;
    }
  } catch {
    // Non-Worker test runtime
  }
  return null;
}

function buildOAuthCacheKey(state: string): Request {
  return new Request(`https://insiderview-oauth-poll.internal/v1/${encodeURIComponent(state)}`, {
    method: 'GET',
  });
}

async function putOAuthPollCache(
  state: string,
  payload: Record<string, unknown>,
  nowMs = Date.now(),
): Promise<void> {
  memoryOAuthPollStore.set(state, { exp: nowMs + OAUTH_SESSION_TTL_MS, payload });
  if (memoryOAuthPollStore.size > 200) {
    for (const [k, v] of memoryOAuthPollStore) {
      if (v.exp <= nowMs) memoryOAuthPollStore.delete(k);
    }
  }
  const cache = getWorkerEdgeCache();
  if (!cache) return;
  try {
    await cache.put(
      buildOAuthCacheKey(state),
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'public, max-age=300',
        },
      }),
    );
  } catch {
    // Best-effort cache write
  }
}

async function takeOAuthPollCache(
  state: string,
  nowMs = Date.now(),
): Promise<Record<string, unknown> | null> {
  const mem = memoryOAuthPollStore.get(state);
  if (mem) {
    memoryOAuthPollStore.delete(state);
    if (mem.exp > nowMs) {
      const cache = getWorkerEdgeCache();
      if (cache) {
        await cache.delete(buildOAuthCacheKey(state)).catch(() => {});
      }
      return mem.payload;
    }
  }
  const cache = getWorkerEdgeCache();
  if (!cache) return null;
  try {
    const key = buildOAuthCacheKey(state);
    const hit = await cache.match(key);
    if (!hit) return null;
    const data = (await hit.json()) as Record<string, unknown>;
    await cache.delete(key).catch(() => {});
    return data;
  } catch {
    return null;
  }
}

function buildOtpCacheKey(email: string): Request {
  return new Request(`https://insiderview-otp.internal/v1/${encodeURIComponent(email)}`, {
    method: 'GET',
  });
}

interface CachedOtpRecord {
  id: string;
  purpose?: string;
  code_hash: string;
  salt: string;
  attempts: number;
  max_attempts: number;
  expires_at_ms: number;
}

const memoryOtpStore = new Map<string, CachedOtpRecord>();
const MAX_MEMORY_OTP_ENTRIES = 300;

async function putOtpCache(email: string, row: CachedOtpRecord): Promise<void> {
  const nowMs = Date.now();
  // Sweep expired entries and bound isolate Map size to prevent OOM
  if (memoryOtpStore.size >= MAX_MEMORY_OTP_ENTRIES) {
    for (const [k, v] of memoryOtpStore.entries()) {
      if (v.expires_at_ms <= nowMs) memoryOtpStore.delete(k);
    }
    while (memoryOtpStore.size >= MAX_MEMORY_OTP_ENTRIES) {
      const oldest = memoryOtpStore.keys().next().value;
      if (!oldest) break;
      memoryOtpStore.delete(oldest);
    }
  }
  memoryOtpStore.set(email, row);
  const cache = getWorkerEdgeCache();
  if (!cache) return;
  try {
    await cache.put(
      buildOtpCacheKey(email),
      new Response(JSON.stringify(row), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=600' },
      }),
    );
  } catch {
    // Best-effort
  }
}

async function getOtpCache(email: string): Promise<CachedOtpRecord | null> {
  const mem = memoryOtpStore.get(email);
  if (mem) return mem;
  const cache = getWorkerEdgeCache();
  if (!cache) return null;
  try {
    const hit = await cache.match(buildOtpCacheKey(email));
    if (!hit) return null;
    return (await hit.json()) as CachedOtpRecord;
  } catch {
    return null;
  }
}

export async function deleteOtpCache(email: string): Promise<void> {
  if (!email) return;
  memoryOtpStore.delete(email);
  const cache = getWorkerEdgeCache();
  if (cache) await cache.delete(buildOtpCacheKey(email)).catch(() => {});
}

function randomBase64Url(numBytes: number): string {
  const bytes = new Uint8Array(numBytes);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

function randomHex(numBytes: number): string {
  const bytes = new Uint8Array(numBytes);
  crypto.getRandomValues(bytes);
  return toHex(bytes);
}

function timingSafeEqualStrings(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function sha256Bytes(input: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(input));
  return new Uint8Array(digest);
}

export function generateSecureSixDigitOtp(): string {
  // Rejection-sampled uniform integer in [0, 999999] (no modulo bias)
  const limit = 4_294_000_000; // largest multiple of 1_000_000 below 2^32
  const buf = new Uint32Array(1);
  let value = 0;
  do {
    crypto.getRandomValues(buf);
    value = buf[0];
  } while (value >= limit);
  return String(value % 1_000_000).padStart(6, '0');
}

export async function hashOtpCode(email: string, code: string, salt: string): Promise<string> {
  const bytes = await sha256Bytes(`insiderview_otp_v1|${normalizeEmail(email)}|${salt}|${code}`);
  return toHex(bytes);
}

export function getAuthProvidersInfo(env: WorkerEnv, workerOrigin: string): {
  google: {
    enabled: boolean;
    clientId: string | null;
    callbackUrl: string;
  };
  emailOtp: {
    enabled: boolean;
    provider: 'resend' | 'dev_preview' | 'unconfigured';
    codeLength: number;
    ttlMinutes: number;
  };
} {
  const googleClientId = (env.GOOGLE_CLIENT_ID || '').trim();
  const googleClientSecret = (env.GOOGLE_CLIENT_SECRET || '').trim();
  const googleEnabled = Boolean(googleClientId && googleClientSecret);

  const resendKey = (env.RESEND_API_KEY || '').trim();
  const allowDevPreview = (env.ALLOW_DEV_OTP_PREVIEW || '').trim().toLowerCase() === 'true';
  const otpProvider: 'resend' | 'dev_preview' | 'unconfigured' = resendKey
    ? 'resend'
    : allowDevPreview
      ? 'dev_preview'
      : 'unconfigured';

  return {
    google: {
      enabled: googleEnabled,
      clientId: googleEnabled ? googleClientId : null,
      callbackUrl: `${workerOrigin.replace(/\/+$/, '')}/api/auth/google/callback`,
    },
    emailOtp: {
      enabled: otpProvider !== 'unconfigured',
      provider: otpProvider,
      codeLength: 6,
      ttlMinutes: Math.round(EMAIL_OTP_TTL_MS / 60_000),
    },
  };
}

function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isAllowedWebReturnOrigin(rawOrigin: string, env: WorkerEnv): boolean {
  try {
    const u = new URL(rawOrigin);
    const configured = [env.WEB_APP_ORIGIN || '', env.ALLOWED_ORIGINS || '', DEFAULT_ALLOWED_ORIGINS]
      .filter(Boolean)
      .join(',');
    if (configured && isOriginAllowed(u.origin, configured)) return true;
    if (
      (u.protocol === 'http:' || u.protocol === 'https:') &&
      (u.hostname === 'localhost' || u.hostname === '127.0.0.1')
    ) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

async function sendOtpViaResend(
  params: {
    apiKey: string;
    fromEmail: string;
    toEmail: string;
    code: string;
    ttlMinutes: number;
    purpose?: 'login' | 'register' | 'reset';
  },
  fetchFn: AuthFetchLike,
): Promise<void> {
  const isReset = params.purpose === 'reset';
  const heading = isReset ? 'Reset Your Insiderview Password' : 'Insiderview Verification Code';
  const subtitle = isReset
    ? 'Use this 6-digit security code to verify your email and set a new Insiderview password.'
    : 'Use this 6-digit code to sign in and sync your charts, drawings &amp; alerts.';
  const subject = isReset
    ? `${params.code} — Reset your Insiderview password`
    : `${params.code} is your Insiderview sign-in code`;
  const plain = isReset
    ? `Your Insiderview 6-digit password reset code is: ${params.code}\n\nThis code expires in ${params.ttlMinutes} minutes. If you did not request a password reset, you can safely ignore this email.`
    : `Your Insiderview 6-digit verification code is: ${params.code}\n\nThis code expires in ${params.ttlMinutes} minutes. Never share it with anyone.`;

  const html = `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#0B0F19;color:#E2E8F0;padding:28px;border-radius:12px;max-width:480px;margin:0 auto;border:1px solid #1E293B;">
      <div style="font-size:18px;font-weight:700;color:#FFFFFF;margin-bottom:6px;">${heading}</div>
      <div style="font-size:13px;color:#94A3B8;margin-bottom:20px;">${subtitle}</div>
      <div style="background:#111827;border:1px solid #2962FF;border-radius:10px;padding:18px;text-align:center;letter-spacing:10px;font-size:32px;font-weight:800;color:#38BDF8;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">
        ${escapeHtml(params.code)}
      </div>
      <div style="font-size:12px;color:#64748B;margin-top:18px;line-height:1.5;">
        This code expires in <strong>${params.ttlMinutes} minutes</strong>. Never share this code with anyone. If you did not request it, you can safely ignore this email.
      </div>
    </div>
  `.trim();

  const res = await fetchFn('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: params.fromEmail,
      to: [params.toEmail],
      subject,
      html,
      text: plain,
    }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Email provider rejected request (HTTP ${res.status}): ${errText.slice(0, 180)}`);
  }
}

export async function handleEmailOtpRequest(
  env: WorkerEnv,
  body: { email?: string; purpose?: string } | null,
  fetchFn: AuthFetchLike,
  nowMs = Date.now(),
): Promise<{ status: number; payload: Record<string, unknown> }> {
  const email = normalizeEmail(body?.email || '');
  const purpose: 'login' | 'register' | 'reset' =
    body?.purpose === 'reset'
      ? 'reset'
      : body?.purpose === 'register'
        ? 'register'
        : 'login';

  if (!isValidEmail(email)) {
    return {
      status: 400,
      payload: { ok: false, error: 'Please enter a valid email address.' },
    };
  }

  const resendKey = (env.RESEND_API_KEY || '').trim();
  const allowDevPreview = (env.ALLOW_DEV_OTP_PREVIEW || '').trim().toLowerCase() === 'true';
  if (!resendKey && !allowDevPreview) {
    return {
      status: 503,
      payload: {
        ok: false,
        code: 'EMAIL_PROVIDER_NOT_CONFIGURED',
        error:
          'Email OTP delivery is not configured on the Cloudflare Worker yet. Add your free RESEND_API_KEY secret (resend.com — 3,000 free emails/mo) to enable instant 6-digit inbox delivery.',
      },
    };
  }

  // Single combined D1 query for both 30s cooldown & 15m rolling window (saves 1 full D1 round-trip!)
  const rl = await env.DB.prepare(
    `SELECT MAX(created_at_ms) AS last_created_ms,
            COALESCE(SUM(CASE WHEN created_at_ms >= ? THEN 1 ELSE 0 END), 0) AS count_15m
     FROM email_otps WHERE email = ?`,
  )
    .bind(nowMs - 15 * 60 * 1000, email)
    .first<{ last_created_ms: number | null; count_15m: number }>();

  if (rl?.last_created_ms && nowMs - Number(rl.last_created_ms) < EMAIL_OTP_COOLDOWN_MS) {
    const retryAfterSec = Math.max(
      1,
      Math.ceil((EMAIL_OTP_COOLDOWN_MS - (nowMs - Number(rl.last_created_ms))) / 1000),
    );
    return {
      status: 429,
      payload: {
        ok: false,
        retryAfterSec,
        error: `Please wait ${retryAfterSec}s before requesting another verification code.`,
      },
    };
  }

  if (Number(rl?.count_15m ?? 0) >= EMAIL_OTP_MAX_PER_15M) {
    return {
      status: 429,
      payload: {
        ok: false,
        retryAfterSec: 120,
        error: 'Too many verification code requests. Please wait a few minutes and try again.',
      },
    };
  }

  const code = generateSecureSixDigitOtp();
  const salt = randomHex(16);
  const codeHash = await hashOtpCode(email, code, salt);
  const otpId = `otp_${randomHex(12)}`;
  const expiresAtMs = nowMs + EMAIL_OTP_TTL_MS;

  const otpRecord: CachedOtpRecord = {
    id: otpId,
    purpose,
    code_hash: codeHash,
    salt,
    attempts: 0,
    max_attempts: EMAIL_OTP_MAX_ATTEMPTS,
    expires_at_ms: expiresAtMs,
  };
  await putOtpCache(email, otpRecord);
  try {
    await env.DB.prepare(
      `INSERT INTO email_otps (id, email, purpose, code_hash, salt, attempts, max_attempts, expires_at_ms, consumed_at_ms, created_at_ms)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?, NULL, ?)`,
    )
      .bind(otpId, email, purpose, codeHash, salt, EMAIL_OTP_MAX_ATTEMPTS, expiresAtMs, nowMs)
      .run();
  } catch {
    // Edge Cache holds the OTP record if D1 Free-Tier daily write quota is exhausted!
  }

  if (resendKey) {
    try {
      const fromEmail = (env.OTP_FROM_EMAIL || 'Insiderview <onboarding@resend.dev>').trim();
      await sendOtpViaResend(
        {
          apiKey: resendKey,
          fromEmail,
          toEmail: email,
          code,
          ttlMinutes: Math.round(EMAIL_OTP_TTL_MS / 60_000),
          purpose,
        },
        fetchFn,
      );
    } catch (err) {
      // Remove un-delivered OTP so user isn't penalized by cooldown if delivery failed
      await deleteOtpCache(email);
      try {
        await env.DB.prepare('DELETE FROM email_otps WHERE id = ?').bind(otpId).run();
      } catch {
        // Non-fatal
      }
      return {
        status: 502,
        payload: {
          ok: false,
          error:
            err instanceof Error
              ? err.message
              : 'Could not send verification email right now. Please try again.',
        },
      };
    }
  }

  const payload: Record<string, unknown> = {
    ok: true,
    email,
    expiresInSec: Math.round(EMAIL_OTP_TTL_MS / 1000),
    cooldownSec: Math.round(EMAIL_OTP_COOLDOWN_MS / 1000),
    delivery: resendKey ? 'resend' : 'dev_preview',
  };
  if (!resendKey && allowDevPreview) {
    payload.devPreviewCode = code;
  }
  return { status: 200, payload };
}

export async function handleEmailOtpVerify(
  env: WorkerEnv,
  body: { email?: string; code?: string; displayName?: string } | null,
  jwtSecret: string,
  jwtIssuer: string,
  nowMs = Date.now(),
  deviceId?: string | null,
): Promise<{ status: number; payload: Record<string, unknown> }> {
  const email = normalizeEmail(body?.email || '');
  const code = String(body?.code || '').replace(/\D/g, '').trim();

  if (!isValidEmail(email)) {
    return { status: 400, payload: { ok: false, error: 'Please enter a valid email address.' } };
  }
  if (!/^\d{6}$/.test(code)) {
    return { status: 400, payload: { ok: false, error: 'Please enter the 6-digit verification code.' } };
  }

  // Query latest OTP row WITHOUT filtering consumed_at_ms so a consumed D1 row NEVER falls back
  // to stale isolate/Edge cache (prevents cross-PoP consumed-OTP resurrection!)
  const latestDbRow = await env.DB.prepare(
    `SELECT id, purpose, code_hash, salt, attempts, max_attempts, expires_at_ms, consumed_at_ms
     FROM email_otps
     WHERE email = ?
     ORDER BY created_at_ms DESC
     LIMIT 1`,
  )
    .bind(email)
    .first<{
      id: string;
      purpose?: string | null;
      code_hash: string;
      salt: string;
      attempts: number;
      max_attempts: number;
      expires_at_ms: number;
      consumed_at_ms: number | null;
    }>()
    .catch(() => null);

  let row: (CachedOtpRecord & { fromDb?: boolean }) | null = null;
  if (latestDbRow) {
    if (latestDbRow.consumed_at_ms !== null && latestDbRow.consumed_at_ms !== undefined) {
      // Check whether Edge/memory cache holds a NEWER OTP issued while D1 was temporarily write-limited
      const cached = await getOtpCache(email);
      if (cached && cached.id !== latestDbRow.id && Number(cached.expires_at_ms) > Number(latestDbRow.expires_at_ms)) {
        row = cached;
      } else {
        await deleteOtpCache(email);
        return {
          status: 400,
          payload: { ok: false, error: 'No active verification code found. Please request a new code.' },
        };
      }
    } else {
      row = {
        id: latestDbRow.id,
        purpose: latestDbRow.purpose || 'login',
        code_hash: latestDbRow.code_hash,
        salt: latestDbRow.salt,
        attempts: latestDbRow.attempts,
        max_attempts: latestDbRow.max_attempts,
        expires_at_ms: latestDbRow.expires_at_ms,
        fromDb: true,
      };
    }
  } else {
    row = await getOtpCache(email);
  }

  if (!row) {
    return {
      status: 400,
      payload: { ok: false, error: 'No active verification code found. Please request a new code.' },
    };
  }

  if (row.purpose === 'reset') {
    return {
      status: 400,
      payload: { ok: false, error: 'This code was issued for password reset. Please request a sign-in code.' },
    };
  }

  if (Number(row.expires_at_ms) <= nowMs) {
    return {
      status: 400,
      payload: { ok: false, error: 'This verification code has expired. Please request a new code.' },
    };
  }

  const attempts = Number(row.attempts ?? 0);
  const maxAttempts = Number(row.max_attempts ?? EMAIL_OTP_MAX_ATTEMPTS);
  if (attempts >= maxAttempts) {
    return {
      status: 429,
      payload: {
        ok: false,
        error: 'Too many incorrect attempts. Please request a fresh 6-digit code.',
      },
    };
  }

  // Atomically reserve an attempt slot in D1 BEFORE checking candidateHash (blocks parallel burst brute-force TOCTOU)
  const nextAttempts = attempts + 1;
  await putOtpCache(email, { ...row, attempts: nextAttempts });
  if (row.fromDb) {
    try {
      const claim = await env.DB.prepare(
        'UPDATE email_otps SET attempts = attempts + 1 WHERE id = ? AND attempts < max_attempts AND consumed_at_ms IS NULL',
      )
        .bind(row.id)
        .run();
      if (typeof claim?.meta?.changes === 'number' && claim.meta.changes === 0) {
        return {
          status: 429,
          payload: {
            ok: false,
            error: 'Too many incorrect attempts or code already used. Please request a fresh 6-digit code.',
          },
        };
      }
    } catch {
      // Edge cache already incremented
    }
  }

  const candidateHash = await hashOtpCode(email, code, row.salt);
  if (!timingSafeEqualStrings(candidateHash, row.code_hash)) {
    const remaining = Math.max(0, maxAttempts - nextAttempts);
    return {
      status: 401,
      payload: {
        ok: false,
        attemptsRemaining: remaining,
        error:
          remaining > 0
            ? `Invalid verification code. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`
            : 'Invalid verification code. Please request a fresh 6-digit code.',
      },
    };
  }

  // Atomically consume OTP (prevents parallel double-consume race) & lookup existing user
  await deleteOtpCache(email);
  const [consumeRes, foundUser] = await Promise.all([
    env.DB.prepare('UPDATE email_otps SET consumed_at_ms = ? WHERE id = ? AND consumed_at_ms IS NULL')
      .bind(nowMs, row.id)
      .run()
      .catch(() => null),
    env.DB.prepare('SELECT id, email, display_name FROM users WHERE email = ?')
      .bind(email)
      .first<{ id: string; email: string; display_name: string }>(),
  ]);
  if (row.fromDb && consumeRes && consumeRes.meta && typeof consumeRes.meta.changes === 'number' && consumeRes.meta.changes === 0) {
    return {
      status: 400,
      payload: { ok: false, error: 'This verification code has already been used. Please request a new code.' },
    };
  }
  let existing = foundUser;

  let isNewUser = false;
  if (!existing) {
    isNewUser = true;
    const emailHash = toHex(await sha256Bytes(`email:${email}`)).slice(0, 16);
    const userId = `usr_e_${emailHash}`;
    const displayName = String(body?.displayName || email.split('@')[0] || 'Trader')
      .trim()
      .slice(0, 64);
    try {
      await env.DB.prepare(
        'INSERT INTO users (id, email, password_hash, display_name, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?)',
      )
        .bind(userId, email, `otp_only$${randomHex(16)}`, displayName, nowMs, nowMs)
        .run();
    } catch {
      // Survive D1 write quota gracefully
    }
    existing = { id: userId, email, display_name: displayName };
  }

  const issued = await issueSessionTokens(
    env,
    { id: existing.id, email: existing.email, displayName: existing.display_name },
    jwtSecret,
    jwtIssuer,
    { deviceId: deviceId || null, nowMs },
  );

  return {
    status: 200,
    payload: {
      ok: true,
      token: issued.token,
      refreshToken: issued.refreshToken,
      expiresInSec: issued.expiresInSec,
      isNewUser,
      authProvider: 'email_otp',
      user: {
        id: existing.id,
        email: existing.email,
        displayName: existing.display_name,
      },
    },
  };
}

/**
 * Verifies a 6-digit Email OTP and resets the user's password in Cloudflare D1 (PBKDF2-SHA256),
 * returning a fresh signed 30-day JWT so Desktop, Web, and Mobile sign in immediately.
 */
export async function handlePasswordResetWithOtp(
  env: WorkerEnv,
  body: { email?: string; code?: string; newPassword?: string } | null,
  jwtSecret: string,
  jwtIssuer: string,
  nowMs = Date.now(),
  deviceId?: string | null,
): Promise<{ status: number; payload: Record<string, unknown> }> {
  const email = normalizeEmail(body?.email || '');
  const code = String(body?.code || '').replace(/\D/g, '').trim();
  const newPassword = String(body?.newPassword || '');

  if (!isValidEmail(email)) {
    return { status: 400, payload: { ok: false, error: 'Please enter a valid email address.' } };
  }
  if (!/^\d{6}$/.test(code)) {
    return { status: 400, payload: { ok: false, error: 'Please enter the 6-digit reset code.' } };
  }
  if (newPassword.length < 8 || newPassword.length > 128) {
    return {
      status: 400,
      payload: { ok: false, error: 'New password must be between 8 and 128 characters.' },
    };
  }

  // Query latest OTP row WITHOUT filtering consumed_at_ms so consumed reset codes NEVER resurrect from cache!
  const latestDbRow = await env.DB.prepare(
    `SELECT id, purpose, code_hash, salt, attempts, max_attempts, expires_at_ms, consumed_at_ms
     FROM email_otps
     WHERE email = ?
     ORDER BY created_at_ms DESC
     LIMIT 1`,
  )
    .bind(email)
    .first<{
      id: string;
      purpose?: string | null;
      code_hash: string;
      salt: string;
      attempts: number;
      max_attempts: number;
      expires_at_ms: number;
      consumed_at_ms: number | null;
    }>()
    .catch(() => null);

  let row: (CachedOtpRecord & { fromDb?: boolean }) | null = null;
  if (latestDbRow) {
    if (latestDbRow.consumed_at_ms !== null && latestDbRow.consumed_at_ms !== undefined) {
      const cached = await getOtpCache(email);
      if (cached && cached.id !== latestDbRow.id && Number(cached.expires_at_ms) > Number(latestDbRow.expires_at_ms)) {
        row = cached;
      } else {
        await deleteOtpCache(email);
        return {
          status: 400,
          payload: { ok: false, error: 'No active reset code found. Please request a new 6-digit code.' },
        };
      }
    } else {
      row = {
        id: latestDbRow.id,
        purpose: latestDbRow.purpose || 'reset',
        code_hash: latestDbRow.code_hash,
        salt: latestDbRow.salt,
        attempts: latestDbRow.attempts,
        max_attempts: latestDbRow.max_attempts,
        expires_at_ms: latestDbRow.expires_at_ms,
        fromDb: true,
      };
    }
  } else {
    row = await getOtpCache(email);
  }

  if (!row) {
    return {
      status: 400,
      payload: { ok: false, error: 'No active reset code found. Please request a new 6-digit code.' },
    };
  }
  if (row.purpose && row.purpose !== 'reset') {
    return {
      status: 400,
      payload: { ok: false, error: 'Please request a dedicated password reset code.' },
    };
  }
  if (Number(row.expires_at_ms) <= nowMs) {
    return {
      status: 400,
      payload: { ok: false, error: 'This reset code has expired. Please request a new code.' },
    };
  }

  const attempts = Number(row.attempts ?? 0);
  const maxAttempts = Number(row.max_attempts ?? EMAIL_OTP_MAX_ATTEMPTS);
  if (attempts >= maxAttempts) {
    return {
      status: 429,
      payload: { ok: false, error: 'Too many incorrect attempts. Please request a fresh 6-digit code.' },
    };
  }

  // Atomically reserve attempt slot in D1 BEFORE checking candidateHash
  const nextAttempts = attempts + 1;
  await putOtpCache(email, { ...row, attempts: nextAttempts });
  if (row.fromDb) {
    try {
      const claim = await env.DB.prepare(
        'UPDATE email_otps SET attempts = attempts + 1 WHERE id = ? AND attempts < max_attempts AND consumed_at_ms IS NULL',
      )
        .bind(row.id)
        .run();
      if (typeof claim?.meta?.changes === 'number' && claim.meta.changes === 0) {
        return {
          status: 429,
          payload: { ok: false, error: 'Too many incorrect attempts or code already used. Please request a fresh 6-digit code.' },
        };
      }
    } catch {
      // Cache already incremented
    }
  }

  const candidateHash = await hashOtpCode(email, code, row.salt);
  if (!timingSafeEqualStrings(candidateHash, row.code_hash)) {
    const remaining = Math.max(0, maxAttempts - nextAttempts);
    return {
      status: 401,
      payload: {
        ok: false,
        attemptsRemaining: remaining,
        error:
          remaining > 0
            ? `Invalid reset code. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`
            : 'Invalid reset code. Please request a fresh 6-digit code.',
      },
    };
  }

  // Delete OTP cache immediately AND atomically consume in D1 to prevent replay or double-consume!
  await deleteOtpCache(email);
  const [newPasswordHash, consumeRes, foundUser] = await Promise.all([
    hashPassword(newPassword),
    env.DB.prepare('UPDATE email_otps SET consumed_at_ms = ? WHERE id = ? AND consumed_at_ms IS NULL')
      .bind(nowMs, row.id)
      .run()
      .catch(() => null),
    env.DB.prepare('SELECT id, email, display_name FROM users WHERE email = ?')
      .bind(email)
      .first<{ id: string; email: string; display_name: string }>(),
  ]);
  if (row.fromDb && consumeRes && consumeRes.meta && typeof consumeRes.meta.changes === 'number' && consumeRes.meta.changes === 0) {
    return {
      status: 400,
      payload: { ok: false, error: 'This reset code has already been used. Please request a new code.' },
    };
  }

  let userRecord = foundUser;
  if (userRecord) {
    await env.DB.prepare('UPDATE users SET password_hash = ?, updated_at_ms = ? WHERE id = ?')
      .bind(newPasswordHash, nowMs, userRecord.id)
      .run();
  } else {
    const userId = generateUserId();
    const displayName = (email.split('@')[0] || 'Trader').trim().slice(0, 64);
    await env.DB.prepare(
      'INSERT INTO users (id, email, password_hash, display_name, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?)',
    )
      .bind(userId, email, newPasswordHash, displayName, nowMs, nowMs)
      .run();
    userRecord = { id: userId, email, display_name: displayName };
  }

  // Immediately invalidate all previously issued access JWTs & refresh tokens before issuing fresh session
  await revokeAllUserSessions(env, userRecord.id, nowMs);
  const issued = await issueSessionTokens(
    env,
    { id: userRecord.id, email: userRecord.email, displayName: userRecord.display_name },
    jwtSecret,
    jwtIssuer,
    { deviceId: deviceId || null, nowMs },
  );

  return {
    status: 200,
    payload: {
      ok: true,
      passwordReset: true,
      token: issued.token,
      refreshToken: issued.refreshToken,
      expiresInSec: issued.expiresInSec,
      user: {
        id: userRecord.id,
        email: userRecord.email,
        displayName: userRecord.display_name,
      },
    },
  };
}

export async function handleGoogleOAuthInit(
  env: WorkerEnv,
  workerOrigin: string,
  body: { clientType?: string; returnOrigin?: string } | null,
  nowMs = Date.now(),
  jwtSecret = '',
  deviceId?: string | null,
): Promise<{ status: number; payload: Record<string, unknown> }> {
  const clientId = (env.GOOGLE_CLIENT_ID || '').trim();
  const clientSecret = (env.GOOGLE_CLIENT_SECRET || '').trim();
  const callbackUrl = `${workerOrigin.replace(/\/+$/, '')}/api/auth/google/callback`;

  if (!clientId || !clientSecret) {
    return {
      status: 503,
      payload: {
        ok: false,
        code: 'GOOGLE_OAUTH_NOT_CONFIGURED',
        callbackUrl,
        error: `Google OAuth is not configured on this Cloudflare Worker yet. Add GOOGLE_CLIENT_ID & GOOGLE_CLIENT_SECRET with authorized redirect URI: ${callbackUrl}`,
      },
    };
  }

  const clientType =
    body?.clientType === 'desktop'
      ? 'desktop'
      : body?.clientType === 'mobile'
        ? 'mobile'
        : 'web';
  const rawReturnOrigin = typeof body?.returnOrigin === 'string' ? body.returnOrigin.trim() : '';
  const safeReturnOrigin =
    clientType === 'web' && rawReturnOrigin && isAllowedWebReturnOrigin(rawReturnOrigin, env)
      ? new URL(rawReturnOrigin).origin
      : null;

  const codeVerifier = randomBase64Url(32);
  const codeChallenge = base64UrlEncode(await sha256Bytes(codeVerifier));
  const expiresAtMs = nowMs + OAUTH_SESSION_TTL_MS;
  const effectiveSecret = (jwtSecret || env.JWT_SECRET || '').trim();
  const cleanDid = String(deviceId || '').trim().slice(0, 128) || null;
  const state = effectiveSecret
    ? await signStatelessOAuthState(
        {
          cv: codeVerifier,
          ct: clientType,
          ro: safeReturnOrigin,
          exp: expiresAtMs,
          n: randomBase64Url(12),
          did: cleanDid,
        },
        effectiveSecret,
      )
    : randomBase64Url(32);

  try {
    await env.DB.prepare(
      `INSERT INTO oauth_pending_sessions (state, code_verifier, client_type, return_origin, status, token, user_json, error_message, created_at_ms, expires_at_ms)
       VALUES (?, ?, ?, ?, 'pending', NULL, NULL, NULL, ?, ?)`,
    )
      .bind(state, codeVerifier, clientType, safeReturnOrigin, nowMs, expiresAtMs)
      .run();
  } catch {
    // Stateless HMAC-signed state works with 0 D1 writes even if D1 Free-Tier write quota is exhausted!
    if (!effectiveSecret) {
      return {
        status: 503,
        payload: { ok: false, error: 'OAuth session storage temporarily unavailable. Please try again.' },
      };
    }
  }

  const googleParams = new URLSearchParams({
    client_id: clientId,
    redirect_uri: callbackUrl,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
    access_type: 'online',
  });

  return {
    status: 200,
    payload: {
      ok: true,
      state,
      authUrl: `https://accounts.google.com/o/oauth2/v2/auth?${googleParams.toString()}`,
      expiresAtMs,
    },
  };
}

function renderOAuthCallbackHtml(opts: {
  ok: boolean;
  title: string;
  message: string;
  clientType: string;
  returnOrigin: string | null;
  token?: string;
  refreshToken?: string | null;
  expiresInSec?: number;
  user?: { id: string; email: string; displayName: string; avatarUrl?: string | null };
}): Response {
  const mobileDeepLink = `com.insiderview.mobile://oauth-done?ok=${opts.ok ? '1' : '0'}`;
  const desktopFallbackMsg =
    opts.clientType === 'desktop' && opts.ok
      ? `${opts.message.replace(/Closing this window and returning to Insiderview Desktop\.?\.?\.?$/i, '').trim()} You can close this tab and return to Insiderview Desktop.`.trim()
      : opts.message;
  const safePayloadScript =
    opts.clientType === 'web' && opts.returnOrigin
      ? `<script>
          (function(){
            try {
              var msg = ${JSON.stringify({
                type: 'insiderview-google-auth',
                ok: opts.ok,
                token: opts.token || null,
                refreshToken: opts.refreshToken || null,
                expiresInSec: opts.expiresInSec || null,
                user: opts.user || null,
                error: opts.ok ? null : opts.message,
              }).replace(/</g, '\\u003c')};
              if (window.opener && typeof window.opener.postMessage === 'function') {
                window.opener.postMessage(msg, ${JSON.stringify(opts.returnOrigin)});
                setTimeout(function(){ window.close(); }, 350);
              }
            } catch (e) {}
          })();
        </script>`
      : opts.clientType === 'mobile'
        ? `<script>
          (function(){
            try {
              setTimeout(function(){ window.location.href = ${JSON.stringify(mobileDeepLink)}; }, 250);
            } catch (e) {}
          })();
        </script>`
        : opts.clientType === 'desktop' && opts.ok
          ? `<script>
          (function(){
            function tryClose() {
              try { window.open('', '_self'); } catch (e) {}
              try { window.close(); } catch (e) {}
            }
            setTimeout(tryClose, 250);
            setTimeout(tryClose, 750);
            setTimeout(function(){
              var p = document.getElementById('iv-oauth-msg');
              if (p) p.textContent = ${JSON.stringify(desktopFallbackMsg).replace(/</g, '\\u003c')};
              var btn = document.getElementById('iv-close-btn');
              if (btn) {
                btn.style.display = 'inline-block';
                btn.addEventListener('click', function(){
                  tryClose();
                  setTimeout(function(){
                    if (!window.closed) {
                      btn.textContent = 'Close Tab / Alt+F4';
                      if (p) p.textContent = 'Your browser blocked automatic closing. Click the X at the top-right (or press Alt+F4 / Ctrl+W) and return to Insiderview Desktop.';
                    }
                  }, 120);
                });
              }
            }, 1600);
          })();
        </script>`
          : '';

  const accent = opts.ok ? '#089981' : '#F23645';
  const icon = opts.ok ? '✓' : '!';
  const mobileReturnBtn =
    opts.clientType === 'mobile'
      ? `<a href="${escapeHtml(mobileDeepLink)}" style="display:inline-block;margin-top:18px;padding:10px 18px;border-radius:10px;background:#2962FF;color:#fff;font-size:13px;font-weight:600;text-decoration:none;">Return to Insiderview App</a>`
      : opts.clientType === 'desktop'
        ? `<button id="iv-close-btn" type="button" onclick="try{window.open('','_self');}catch(e){}try{window.close();}catch(e){}" style="display:${opts.ok ? 'none' : 'inline-block'};margin-top:18px;padding:10px 18px;border:0;border-radius:10px;background:#2962FF;color:#fff;font-size:13px;font-weight:600;cursor:pointer;">Close Window</button>`
        : '';
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(opts.title)} — Insiderview</title>
  <style>
    body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:radial-gradient(ellipse 68% 42% at 50% 40%,rgba(41,98,255,0.09) 0%,#05060A 56%,#040508 100%);color:#B6C0D2;font-family:-apple-system,BlinkMacSystemFont,'Trebuchet MS',Roboto,Ubuntu,sans-serif;padding:24px;box-sizing:border-box;}
    .card{max-width:420px;width:100%;background:#0B0D14;border:1px solid rgba(255,255,255,0.08);border-radius:14px;padding:28px;text-align:center;box-shadow:0 24px 60px rgba(0,0,0,.72);}
    .badge{width:52px;height:52px;border-radius:50%;margin:0 auto 16px;display:flex;align-items:center;justify-content:center;font-size:24px;font-weight:700;color:#fff;background:${accent};}
    h1{margin:0 0 8px;font-size:19px;font-weight:600;color:#E5EBF5;}
    p{margin:0;font-size:13.5px;line-height:1.55;color:#8B94A7;}
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">${icon}</div>
    <h1>${escapeHtml(opts.title)}</h1>
    <p id="iv-oauth-msg">${escapeHtml(opts.message)}</p>
    ${mobileReturnBtn}
  </div>
  ${safePayloadScript}
</body>
</html>`;

  return new Response(html, {
    status: opts.ok ? 200 : 400,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "frame-ancestors 'none'",
      ...SECURITY_RESPONSE_HEADERS,
    },
  });
}

export async function handleGoogleOAuthCallback(
  env: WorkerEnv,
  url: URL,
  jwtSecret: string,
  jwtIssuer: string,
  fetchFn: AuthFetchLike,
  nowMs = Date.now(),
  onAuthCompleted?: (info: {
    userId: string;
    email: string;
    displayName: string;
    deviceId: string | null;
  }) => Promise<void>,
): Promise<Response> {
  const state = (url.searchParams.get('state') || '').trim();
  const code = (url.searchParams.get('code') || '').trim();
  const oauthError = (url.searchParams.get('error') || '').trim();

  if (!state) {
    return renderOAuthCallbackHtml({
      ok: false,
      title: 'Invalid Sign-In Request',
      message: 'Missing OAuth state parameter. Please start Google Sign-In again from Insiderview.',
      clientType: 'desktop',
      returnOrigin: null,
    });
  }

  let session: {
    state: string;
    code_verifier: string;
    client_type: string;
    return_origin: string | null;
    status: string;
    expires_at_ms: number;
  } | null = null;

  const stateless = await verifyStatelessOAuthState(state, jwtSecret);
  if (stateless) {
    if (isOAuthStateConsumed(state, nowMs) || memoryOAuthPollStore.has(state)) {
      return renderOAuthCallbackHtml({
        ok: false,
        title: 'Sign-In Session Expired',
        message: 'This Google sign-in link was already used. Please try again from Insiderview.',
        clientType: stateless.ct,
        returnOrigin: stateless.ro,
      });
    }
    // Check D1 so a finalized/completed session can never be overwritten by a forged error callback
    let existingDbStatus: string | null = null;
    try {
      const dbRow = await env.DB.prepare('SELECT status FROM oauth_pending_sessions WHERE state = ?')
        .bind(state)
        .first<{ status?: string }>();
      existingDbStatus = dbRow?.status || null;
    } catch {
      existingDbStatus = null;
    }
    if (existingDbStatus && existingDbStatus !== 'pending') {
      return renderOAuthCallbackHtml({
        ok: false,
        title: 'Sign-In Session Expired',
        message: 'This Google sign-in session was already completed. Please return to Insiderview.',
        clientType: stateless.ct,
        returnOrigin: stateless.ro,
      });
    }
    session = {
      state,
      code_verifier: stateless.cv,
      client_type: stateless.ct,
      return_origin: stateless.ro,
      status: 'pending',
      expires_at_ms: stateless.exp,
    };
  } else {
    try {
      session = await env.DB.prepare(
        `SELECT state, code_verifier, client_type, return_origin, status, expires_at_ms
         FROM oauth_pending_sessions WHERE state = ?`,
      )
        .bind(state)
        .first<{
          state: string;
          code_verifier: string;
          client_type: string;
          return_origin: string | null;
          status: string;
          expires_at_ms: number;
        }>();
    } catch {
      session = null;
    }
  }

  if (!session || session.status !== 'pending' || Number(session.expires_at_ms) <= nowMs) {
    return renderOAuthCallbackHtml({
      ok: false,
      title: 'Sign-In Session Expired',
      message: 'This Google sign-in link has expired or was already used. Please try again from Insiderview.',
      clientType: session?.client_type || 'desktop',
      returnOrigin: session?.return_origin || null,
    });
  }

  if (oauthError || !code) {
    const errText = oauthError === 'access_denied' ? 'Google sign-in was cancelled.' : `Google OAuth failed (${oauthError || 'missing_code'}).`;
    await putOAuthPollCache(state, { ok: false, status: 'error', error: errText }, nowMs);
    try {
      await env.DB.prepare(
        `INSERT INTO oauth_pending_sessions (state, code_verifier, client_type, return_origin, status, token, user_json, error_message, created_at_ms, expires_at_ms)
         VALUES (?, ?, ?, ?, 'error', NULL, NULL, ?, ?, ?)
         ON CONFLICT(state) DO UPDATE SET
           status = 'error',
           error_message = excluded.error_message`,
      )
        .bind(
          state,
          session.code_verifier,
          session.client_type,
          session.return_origin,
          errText,
          nowMs,
          session.expires_at_ms,
        )
        .run();
    } catch {
      // Edge cache already stores poll error
    }
    return renderOAuthCallbackHtml({
      ok: false,
      title: 'Google Sign-In Cancelled',
      message: errText,
      clientType: session.client_type,
      returnOrigin: session.return_origin,
    });
  }

  const clientId = (env.GOOGLE_CLIENT_ID || '').trim();
  const clientSecret = (env.GOOGLE_CLIENT_SECRET || '').trim();
  const callbackUrl = `${url.origin.replace(/\/+$/, '')}/api/auth/google/callback`;

  try {
    const tokenRes = await fetchFn('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: callbackUrl,
        grant_type: 'authorization_code',
        code_verifier: session.code_verifier,
      }).toString(),
    });
    if (!tokenRes.ok) {
      throw new Error(`Google token exchange failed (HTTP ${tokenRes.status})`);
    }
    const tokenJson = (await tokenRes.json()) as { access_token?: string };
    const accessToken = String(tokenJson?.access_token || '').trim();
    if (!accessToken) {
      throw new Error('Google token response missing access_token');
    }

    const profileRes = await fetchFn('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!profileRes.ok) {
      throw new Error(`Google profile lookup failed (HTTP ${profileRes.status})`);
    }
    const profile = (await profileRes.json()) as {
      sub?: string;
      email?: string;
      email_verified?: boolean;
      name?: string;
      picture?: string;
    };

    const googleSub = String(profile?.sub || '').trim();
    const email = normalizeEmail(profile?.email || '');
    const emailVerified = profile?.email_verified === true;
    if (!googleSub || !isValidEmail(email) || !emailVerified) {
      throw new Error('Google account must have a verified email address.');
    }

    const displayName = String(profile?.name || email.split('@')[0] || 'Trader')
      .trim()
      .slice(0, 64);
    const avatarUrl = typeof profile?.picture === 'string' ? profile.picture.slice(0, 512) : null;

    // 1. Check existing linked oauth_identity first
    let userRow: { id: string; email: string; display_name: string } | null = null;
    const identity = await env.DB.prepare(
      "SELECT user_id FROM oauth_identities WHERE provider = 'google' AND provider_user_id = ?",
    )
      .bind(googleSub)
      .first<{ user_id: string }>();

    if (identity?.user_id) {
      userRow = await env.DB.prepare('SELECT id, email, display_name FROM users WHERE id = ?')
        .bind(identity.user_id)
        .first<{ id: string; email: string; display_name: string }>();
    }

    // 2. Otherwise link to existing verified email user or create new account
    if (!userRow) {
      userRow = await env.DB.prepare('SELECT id, email, display_name FROM users WHERE email = ?')
        .bind(email)
        .first<{ id: string; email: string; display_name: string }>();
    }

    if (!userRow) {
      const subHash = toHex(await sha256Bytes(`google:${googleSub}`)).slice(0, 16);
      const userId = `usr_g_${subHash}`;
      try {
        await env.DB.prepare(
          'INSERT INTO users (id, email, password_hash, display_name, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?)',
        )
          .bind(userId, email, `oauth_google$${randomHex(16)}`, displayName, nowMs, nowMs)
          .run();
      } catch {
        // Survive D1 daily write quota cleanly; deterministic userId remains stable across logins
      }
      userRow = { id: userId, email, display_name: displayName };
    }

    try {
      await env.DB.prepare(
        `INSERT INTO oauth_identities (provider, provider_user_id, user_id, email, display_name, avatar_url, created_at_ms, updated_at_ms)
         VALUES ('google', ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(provider, provider_user_id) DO UPDATE SET
           email = excluded.email,
           display_name = excluded.display_name,
           avatar_url = excluded.avatar_url,
           updated_at_ms = excluded.updated_at_ms`,
      )
        .bind(googleSub, userRow.id, email, displayName, avatarUrl, nowMs, nowMs)
        .run();
    } catch {
      // Best-effort profile metadata refresh — never block Google Sign-In on D1 write quota!
    }

    const callbackDeviceId = stateless?.did || null;
    const issued = await issueSessionTokens(
      env,
      { id: userRow.id, email: userRow.email, displayName: userRow.display_name },
      jwtSecret,
      jwtIssuer,
      { deviceId: callbackDeviceId, nowMs },
    );
    const jwt = issued.token;
    if (onAuthCompleted) {
      await onAuthCompleted({
        userId: userRow.id,
        email: userRow.email,
        displayName: userRow.display_name,
        deviceId: callbackDeviceId,
      });
    }

    const userPayload = {
      id: userRow.id,
      email: userRow.email,
      displayName: userRow.display_name,
      avatarUrl,
    };

    // Always store completed session in Edge Cache + isolate memory (0 D1 writes!) AND best-effort D1
    await putOAuthPollCache(
      state,
      {
        ok: true,
        status: 'completed',
        authProvider: 'google',
        token: jwt,
        refreshToken: issued.refreshToken,
        expiresInSec: issued.expiresInSec,
        user: userPayload,
      },
      nowMs,
    );

    try {
      await env.DB.prepare(
        `INSERT INTO oauth_pending_sessions (state, code_verifier, client_type, return_origin, status, token, user_json, error_message, created_at_ms, expires_at_ms)
         VALUES (?, ?, ?, ?, 'completed', ?, ?, NULL, ?, ?)
         ON CONFLICT(state) DO UPDATE SET
           status = 'completed',
           token = excluded.token,
           user_json = excluded.user_json,
           error_message = NULL`,
      )
        .bind(
          state,
          session.code_verifier,
          session.client_type,
          session.return_origin,
          jwt,
          JSON.stringify(userPayload),
          nowMs,
          session.expires_at_ms,
        )
        .run();
    } catch {
      // Edge cache delivers completed session to Mobile/Desktop poll with 0 D1 writes!
    }
    await storeOAuthRefreshToken(env, state, issued.refreshToken, session.expires_at_ms);

    return renderOAuthCallbackHtml({
      ok: true,
      title: 'Signed in to Insiderview',
      message:
        session.client_type === 'desktop'
          ? `Verified as ${userRow.email}. Closing this window and returning to Insiderview Desktop...`
          : session.client_type === 'mobile'
            ? `Verified as ${userRow.email}. Returning to Insiderview Mobile...`
            : `Verified as ${userRow.email}. Returning to Insiderview Web...`,
      clientType: session.client_type,
      returnOrigin: session.return_origin,
      token: jwt,
      refreshToken: issued.refreshToken,
      expiresInSec: issued.expiresInSec,
      user: userPayload,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Google authentication failed.';
    await putOAuthPollCache(state, { ok: false, status: 'error', error: msg.slice(0, 240) }, nowMs);
    try {
      await env.DB.prepare(
        `INSERT INTO oauth_pending_sessions (state, code_verifier, client_type, return_origin, status, token, user_json, error_message, created_at_ms, expires_at_ms)
         VALUES (?, ?, ?, ?, 'error', NULL, NULL, ?, ?, ?)
         ON CONFLICT(state) DO UPDATE SET
           status = 'error',
           error_message = excluded.error_message`,
      )
        .bind(
          state,
          session.code_verifier,
          session.client_type,
          session.return_origin,
          msg.slice(0, 240),
          nowMs,
          session.expires_at_ms,
        )
        .run();
    } catch {
      // Never throw Error 1101 inside OAuth catch handler!
    }
    return renderOAuthCallbackHtml({
      ok: false,
      title: 'Google Sign-In Failed',
      message: msg,
      clientType: session.client_type,
      returnOrigin: session.return_origin,
    });
  }
}

export async function handleGoogleOAuthPoll(
  env: WorkerEnv,
  state: string,
  nowMs = Date.now(),
  jwtSecret = '',
): Promise<{ status: number; payload: Record<string, unknown> }> {
  const cleanState = String(state || '').trim();
  if (!cleanState || cleanState.length < 16 || cleanState.length > 1024) {
    return { status: 400, payload: { ok: false, status: 'invalid', error: 'Invalid OAuth state.' } };
  }

  // 1. Check single-use consumption guard & zero-D1-write Edge Cache / isolate store first
  if (isOAuthStateConsumed(cleanState, nowMs)) {
    return {
      status: 404,
      payload: { ok: false, status: 'expired', error: 'Google sign-in session already used. Please try again.' },
    };
  }
  const cachedResult = await takeOAuthPollCache(cleanState, nowMs);
  if (cachedResult) {
    markOAuthStateConsumed(cleanState, nowMs);
    try {
      await env.DB.prepare('DELETE FROM oauth_pending_sessions WHERE state = ?')
        .bind(cleanState)
        .run();
    } catch {
      // Best-effort cleanup
    }
    return { status: 200, payload: cachedResult };
  }

  // 2. Fallback to D1 read for cross-PoP or legacy sessions
  let row: {
    state: string;
    status: string;
    token: string | null;
    user_json: string | null;
    error_message: string | null;
    expires_at_ms: number;
  } | null = null;
  try {
    row = await env.DB.prepare(
      `SELECT state, status, token, user_json, error_message, expires_at_ms
       FROM oauth_pending_sessions WHERE state = ?`,
    )
      .bind(cleanState)
      .first<{
        state: string;
        status: string;
        token: string | null;
        user_json: string | null;
        error_message: string | null;
        expires_at_ms: number;
      }>();
  } catch {
    row = null;
  }

  if (!row) {
    const effectiveSecret = (jwtSecret || env.JWT_SECRET || '').trim();
    const stateless = await verifyStatelessOAuthState(cleanState, effectiveSecret);
    if (stateless && stateless.exp > nowMs) {
      return { status: 200, payload: { ok: true, status: 'pending' } };
    }
    return {
      status: 404,
      payload: { ok: false, status: 'expired', error: 'Google sign-in session expired. Please try again.' },
    };
  }

  if (Number(row.expires_at_ms) <= nowMs) {
    try {
      await env.DB.prepare('DELETE FROM oauth_pending_sessions WHERE state = ?')
        .bind(cleanState)
        .run();
    } catch {
      // Non-fatal
    }
    return {
      status: 404,
      payload: { ok: false, status: 'expired', error: 'Google sign-in session expired. Please try again.' },
    };
  }

  if (row.status === 'pending') {
    return { status: 200, payload: { ok: true, status: 'pending' } };
  }

  // Single-use consume (best-effort if D1 write cap reached)
  markOAuthStateConsumed(cleanState, nowMs);
  try {
    await env.DB.prepare('DELETE FROM oauth_pending_sessions WHERE state = ?')
      .bind(cleanState)
      .run();
  } catch {
    // Non-fatal
  }

  if (row.status === 'error') {
    return {
      status: 200,
      payload: {
        ok: false,
        status: 'error',
        error: row.error_message || 'Google sign-in was cancelled.',
      },
    };
  }

  let parsedUser: Record<string, unknown> | null = null;
  try {
    parsedUser = row.user_json ? (JSON.parse(row.user_json) as Record<string, unknown>) : null;
  } catch {
    parsedUser = null;
  }

  if (!row.token || !parsedUser) {
    return {
      status: 500,
      payload: { ok: false, status: 'error', error: 'Completed Google session payload was corrupted.' },
    };
  }

  const d1RefreshToken = await takeOAuthRefreshToken(env, cleanState, nowMs);
  return {
    status: 200,
    payload: {
      ok: true,
      status: 'completed',
      authProvider: 'google',
      token: row.token,
      refreshToken: d1RefreshToken,
      expiresInSec: ACCESS_TOKEN_TTL_SEC,
      user: parsedUser,
    },
  };
}

export async function pruneExpiredAuthArtifacts(
  db: D1DatabaseLike,
  nowMs = Date.now(),
): Promise<{ prunedOtps: number; prunedOAuthSessions: number }> {
  const consumedCutoff = nowMs - 24 * 60 * 60 * 1000;
  let prunedOtps = 0;
  let prunedOAuthSessions = 0;
  try {
    const r1 = await db
      .prepare('DELETE FROM email_otps WHERE expires_at_ms <= ? OR (consumed_at_ms IS NOT NULL AND consumed_at_ms <= ?)')
      .bind(nowMs, consumedCutoff)
      .run();
    prunedOtps = Number((r1.meta as { changes?: number } | undefined)?.changes ?? 0);
  } catch {
    // Table may not exist yet on older test mocks
  }
  try {
    const r2 = await db
      .prepare('DELETE FROM oauth_pending_sessions WHERE expires_at_ms <= ?')
      .bind(nowMs)
      .run();
    prunedOAuthSessions = Number((r2.meta as { changes?: number } | undefined)?.changes ?? 0);
  } catch {
    // Table may not exist yet on older test mocks
  }
  return { prunedOtps, prunedOAuthSessions };
}
