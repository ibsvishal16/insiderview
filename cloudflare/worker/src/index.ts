/**
 * Insiderview Cloud Sync & OHLC Edge Worker (Cloudflare Workers + D1 SQLite).
 *
 * Endpoints:
 *  - GET  /api/health
 *  - POST /api/auth/register        (Email + Password -> PBKDF2-SHA256 + HS256 JWT)
 *  - POST /api/auth/login           (Email + Password -> HS256 JWT)
 *  - GET  /api/auth/me              (Verify JWT)
 *  - GET  /api/sync/pull?sinceMs=0  (Fetch LWW synced drawings, indicators, alerts, watchlists, prefs)
 *  - POST /api/sync/push            (Upsert LWW synced entities with conflict-free updatedAtMs guard)
 *  - GET  /api/market/symbols       (Curated Crypto + Forex/Metals catalog for Web/Mobile)
 *  - GET  /api/market/candles       (CORS-free Edge-cached OHLC proxy)
 *  - GET  /api/market/quote         (CORS-free Live Quote / Swissquote BBO proxy)
 */

import {
  generateUserId,
  hashPassword,
  isValidEmail,
  normalizeEmail,
  verifyJwt,
  verifyPassword,
} from './auth';
import {
  DEFAULT_ALLOWED_ORIGINS,
  SECURITY_RESPONSE_HEADERS,
  checkSlidingWindowRateLimit,
  getHashedClientIp,
  isJwtSessionRevoked,
  isOriginAllowed,
  issueIntegrityChallengeNonce,
  issueSessionTokens,
  pruneSecurityTables,
  resetSlidingWindowRateLimit,
  revokeAllUserSessions,
  revokeRefreshTokenByPossession,
  revokeSingleSession,
  rotateRefreshToken,
  verifyPlayIntegrityRequest,
} from './sessionSecurity';
import {
  appendSecurityAuditEvent,
  getUserTradingRiskCaps,
  listSecurityAuditEvents,
  recordLoginDeviceAndAlertIfNew,
  updateUserTradingRiskCaps,
  type UpdateRiskCapsInput,
} from './tier3Security';
import { fetchTrustedGithubAssetResponse, resolveLatestReleasePayload } from './latestRelease';
import { fetchMultiVenueDeepOrderBook } from './deepOrderBook';
import {
  getAuthProvidersInfo,
  handleEmailOtpRequest,
  handleEmailOtpVerify,
  handleGoogleOAuthCallback,
  handleGoogleOAuthInit,
  handleGoogleOAuthPoll,
  handlePasswordResetWithOtp,
  pruneExpiredAuthArtifacts,
} from './authOAuthOtp';
import {
  buildFyersCentralOAuthStart,
  clearFyersCentralVaultConfig,
  ensureCentralFyersTokenFresh,
  exchangeFyersAuthCodeForCentralHub,
  fetchFyersCentralDepth,
  getCentralFyersAuthHeader,
  getFyersCentralStatus,
  handleFyersCentralOAuthCallback,
  resolveCentralFyersCredentials,
  saveFyersCentralVaultConfig,
} from './fyersCentral';
import {
  CLOUD_MARKET_CATALOG,
  TOP_NSE_WATCHLIST_SYMBOLS,
  fetchCloudBulkTickers,
  fetchCloudCandles,
  fetchCloudFullInstruments,
  fetchCloudQuote,
  type FetchLike,
} from './marketProxy';
import {
  getEdgeCacheTtlSec,
  getHotOhlcBufferStats,
  getOrRefreshHotOhlcBuffer,
  OHLC_HOT_RETENTION_HOURS,
  pruneExpiredOhlcBuffer,
} from './ohlcBuffer';
import {
  pruneExpiredTickArchive,
  queryCloudFootprintArchive,
  queryCloudWhaleArchive,
  TICK_ARCHIVE_RETENTION_DAYS,
  upsertCloudFootprintArchive,
  upsertCloudWhaleArchive,
} from './tickArchive';
import { fetchEdgeCotReport } from './cotReport';
import { fetchEdgeEconomicNews } from './economicNews';
import {
  fetchEdgeDelivery,
  fetchEdgeEvents,
  fetchEdgeFiiDii,
  fetchEdgeFoBan,
  fetchEdgeFoBuildup,
  fetchEdgeNseMovers,
  fetchEdgeOptionChain,
  fetchEdgeOptionWalls,
  fetchEdgeOrderflow,
  fetchEdgeSectorRotation,
} from './optionsScannerProxy';
import {
  getTelemetryHealthSummary,
  ingestTelemetryBatch,
  pruneExpiredTelemetryEvents,
  registerPushDeviceToken,
  unregisterPushDeviceToken,
} from './telemetryPush';
import {
  evaluateBackgroundAlertsAndPush,
  getPushStatusForUser,
  sendPushToUserDevices,
  sendTestPushToUser,
} from './pushNotifications';
import {
  deleteAccountByEmailAndPassword,
  exportUserAccountData,
  permanentlyDeleteUserAccount,
  renderPrivacyPolicyHtml,
  renderTermsAndDisclaimerHtml,
  renderWebAccountDeletionHtml,
} from './accountCompliance';
import {
  INDIAN_BROKER_CATALOG,
  buildBrokerDirectLoginUrl,
  connectUserBroker,
  disconnectUserBroker,
  fetchPersonalBrokerNseBulkQuotes,
  fetchPersonalBrokerNseQuote,
  isValidIndianBrokerId,
  listTopBrokerRequests,
  listUserBrokerConnections,
  renderBrokerOAuthCallbackHtml,
  setPrimaryUserBroker,
  submitBrokerIntegrationRequest,
} from './userBrokers';
import {
  cancelIndianBrokerOrder,
  fetchIndianBrokerOrders,
  fetchIndianBrokerPositions,
  modifyIndianBrokerOrder,
  placeIndianBrokerOrder,
} from './indianBrokerTrading';
import {
  cancelDeltaOrder,
  connectDeltaLiveApi,
  disconnectDeltaLiveApi,
  fetchDeltaOpenOrders,
  fetchDeltaPositions,
  fetchDeltaWalletBalances,
  getDeltaLiveStatus,
  modifyDeltaOrder,
  placeDeltaOrder,
} from './deltaExchangeTrading';
import {
  cancelCoinDcxLiveOrder,
  connectCoinDcxLiveAccount,
  disconnectCoinDcxLiveAccount,
  exitCoinDcxFuturesPosition,
  fetchCoinDcxInstrumentSpec,
  fetchCoinDcxLiveAccount,
  getCoinDcxLiveStatus,
  placeCoinDcxLiveOrder,
  setCoinDcxFuturesPositionTpSl,
  updateCoinDcxLivePreferences,
  type CoinDcxMarginCurrency,
  type CoinDcxMarginMode,
  type CoinDcxMarketType,
} from './coindcxTrading';
import {
  MAX_AI_MESSAGE_CHARS,
  SECURITY_REFUSAL_REPLY,
  consumeAiQuotaOrCredit,
  getAiQuotaStatus,
  inspectSecurityFirewall,
  inspectTapeSnapshotSecurity,
  isValidStrategyCoderPrompt,
  pruneExpiredAiQuotaRows,
  refundAiQuotaOrCredit,
  resolveDailyFreeAiLimit,
  runIsolatedStrategyCoderAi,
  runIsolatedTapeAi,
  sanitizeMarketTapeSnapshot,
} from './tapeAiAnalyst';
import type {
  SyncEntityRecord,
  SyncEntityType,
  SyncPushPayload,
  WorkerEnv,
} from './types';

const VALID_ENTITY_TYPES = new Set<SyncEntityType>([
  'drawing',
  'indicator',
  'alert',
  'watchlist',
  'preference',
]);

function buildCorsHeaders(env: WorkerEnv, request: Request): Record<string, string> {
  const configured = (env.ALLOWED_ORIGINS || DEFAULT_ALLOWED_ORIGINS).trim();
  const reqOrigin = (request.headers.get('Origin') || '').trim();

  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers':
      'Content-Type, Authorization, X-Device-Id, X-Integrity-Token, X-Integrity-Nonce, X-Client-Platform',
    'Access-Control-Max-Age': '86400',
  };

  if (configured === '*') {
    headers['Access-Control-Allow-Origin'] = '*';
  } else if (reqOrigin && isOriginAllowed(reqOrigin, configured)) {
    headers['Access-Control-Allow-Origin'] = reqOrigin;
    headers['Vary'] = 'Origin';
  } else if (!reqOrigin) {
    // Non-browser native / curl / Electron backend requests carry no Origin header; omit wildcard reflection
    headers['Vary'] = 'Origin';
  } else {
    // Untrusted browser Origin: intentionally omit Access-Control-Allow-Origin so browser blocks cross-origin reads
    headers['Vary'] = 'Origin';
  }

  return headers;
}

function jsonResponse(
  body: unknown,
  status: number,
  corsHeaders: Record<string, string>,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...SECURITY_RESPONSE_HEADERS,
      ...corsHeaders,
      ...extraHeaders,
    },
  });
}

function isCentralHubAdmin(env: WorkerEnv, claims: { email?: string }): boolean {
  const configured = String(env.ADMIN_USER_EMAILS || '').trim();
  // Fail closed when ADMIN_USER_EMAILS is unset/empty so arbitrary users cannot hijack global admin routes
  if (!configured) return false;
  const allowSet = new Set(
    configured
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean),
  );
  if (allowSet.size === 0) return false;
  return allowSet.has(String(claims.email || '').trim().toLowerCase());
}

const LOGIN_TIMING_DUMMY_HASH =
  'pbkdf2_sha256$100000$00112233445566778899aabbccddeeff$00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';

async function readBoundedText(request: Request, maxBytes: number): Promise<string | null> {
  const contentLen = Number(request.headers.get('Content-Length') || '0');
  if (Number.isFinite(contentLen) && contentLen > maxBytes) {
    return null;
  }
  if (!request.body) {
    const t = await request.text();
    return new TextEncoder().encode(t).byteLength <= maxBytes ? t : null;
  }
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let totalBytes = 0;
  let out = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        out += decoder.decode();
        break;
      }
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          void reader.cancel().catch(() => {});
          return null;
        }
        out += decoder.decode(value, { stream: true });
      }
    }
    return out;
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
}

function extractBearerToken(request: Request): string | null {
  const authHeader = request.headers.get('Authorization') || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

async function readJsonBody<T>(request: Request, maxBytes = 1_048_576): Promise<T | null> {
  try {
    const text = await readBoundedText(request, maxBytes);
    if (text === null || !text.trim()) return null;
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

function getJwtSecret(env: WorkerEnv): string {
  const secret = String(env.JWT_SECRET || '').trim();
  if (secret.length < 16) {
    throw new Error('Server JWT_SECRET is not configured.');
  }
  return secret;
}

function getJwtIssuer(env: WorkerEnv): string {
  return (env.JWT_ISSUER || 'insiderview-cloud').trim();
}

async function authenticateRequest(request: Request, env: WorkerEnv) {
  const rawToken = extractBearerToken(request);
  if (!rawToken) return null;
  const claims = await verifyJwt(rawToken, getJwtSecret(env), getJwtIssuer(env));
  if (!claims) return null;
  if (await isJwtSessionRevoked(env, claims, rawToken)) {
    return null;
  }
  return claims;
}

export async function handleWorkerRequest(
  request: Request,
  env: WorkerEnv,
  customFetchFn?: FetchLike,
  ctx?: { waitUntil?: (promise: Promise<unknown>) => void },
): Promise<Response> {
  const fetchFn: FetchLike = customFetchFn ?? ((input, init) => fetch(input, init));
  const waitUntilFn = ctx?.waitUntil ? (p: Promise<unknown>) => ctx.waitUntil?.(p) : undefined;
  const cors = buildCorsHeaders(env, request);
  if (request.method === 'OPTIONS') {
    const reqOrigin = (request.headers.get('Origin') || '').trim();
    const configured = (env.ALLOWED_ORIGINS || DEFAULT_ALLOWED_ORIGINS).trim();
    if (reqOrigin && configured !== '*' && !isOriginAllowed(reqOrigin, configured)) {
      return new Response(null, {
        status: 403,
        headers: { ...SECURITY_RESPONSE_HEADERS, Vary: 'Origin' },
      });
    }
    return new Response(null, { status: 204, headers: { ...SECURITY_RESPONSE_HEADERS, ...cors } });
  }

  const url = new URL(request.url);
  const pathname = url.pathname.replace(/\/+$/, '') || '/';

  // 1. Health Check
  if (pathname === '/api/health' && request.method === 'GET') {
    return jsonResponse(
      {
        ok: true,
        service: 'insiderview-cloud-sync',
        timestampMs: Date.now(),
      },
      200,
      cors,
    );
  }

  // 2. Auth: Register
  if (pathname === '/api/auth/register' && request.method === 'POST') {
    const ipHash = await getHashedClientIp(request);
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `auth:register:${ipHash}`,
      maxAttempts: 5,
      windowMs: 60 * 60 * 1000,
      blockMs: 60 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse(
        { ok: false, error: 'Too many registration attempts. Please try again later.' },
        429,
        cors,
        { 'Cache-Control': 'no-store', 'Retry-After': String(rl.retryAfterSec) },
      );
    }

    const body = await readJsonBody<{ email?: string; password?: string; displayName?: string }>(request);
    const email = normalizeEmail(body?.email || '');
    const password = String(body?.password || '');
    const displayName = String(body?.displayName || email.split('@')[0] || 'Trader').trim().slice(0, 64);

    if (!isValidEmail(email)) {
      return jsonResponse({ ok: false, error: 'Please enter a valid email address.' }, 400, cors, { 'Cache-Control': 'no-store' });
    }
    if (password.length < 8 || password.length > 128) {
      return jsonResponse({ ok: false, error: 'Password must be between 8 and 128 characters.' }, 400, cors, { 'Cache-Control': 'no-store' });
    }

    const existing = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first<{ id: string }>();
    if (existing) {
      return jsonResponse({ ok: false, error: 'An account with this email already exists. Please sign in.' }, 409, cors, { 'Cache-Control': 'no-store' });
    }

    const userId = generateUserId();
    const passwordHash = await hashPassword(password);
    const nowMs = Date.now();
    try {
      await env.DB.prepare(
        'INSERT INTO users (id, email, password_hash, display_name, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?)',
      )
        .bind(userId, email, passwordHash, displayName, nowMs, nowMs)
        .run();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (/UNIQUE constraint failed/i.test(msg)) {
        return jsonResponse({ ok: false, error: 'An account with this email already exists. Please sign in.' }, 409, cors, { 'Cache-Control': 'no-store' });
      }
      throw err;
    }

    const deviceId = (request.headers.get('X-Device-Id') || '').trim() || null;
    const issued = await issueSessionTokens(
      env,
      { id: userId, email, displayName },
      getJwtSecret(env),
      getJwtIssuer(env),
      { deviceId, nowMs },
    );
    // Seed initial baseline known device so any subsequent login from an unrecognized device triggers alert!
    await recordLoginDeviceAndAlertIfNew(env, {
      userId,
      email,
      displayName,
      request,
      deviceId,
      loginMethod: 'register',
      fetchFn,
      nowMs,
      seedOnly: true,
      waitUntil: waitUntilFn,
    });
    return jsonResponse(
      {
        ok: true,
        token: issued.token,
        refreshToken: issued.refreshToken,
        expiresInSec: issued.expiresInSec,
        user: { id: userId, email, displayName },
      },
      201,
      cors,
      { 'Cache-Control': 'no-store' },
    );
  }

  // 3. Auth: Login
  if (pathname === '/api/auth/login' && request.method === 'POST') {
    const body = await readJsonBody<{ email?: string; password?: string }>(request);
    const email = normalizeEmail(body?.email || '');
    const password = String(body?.password || '');
    if (!email || !password) {
      return jsonResponse({ ok: false, error: 'Email and password are required.' }, 400, cors, { 'Cache-Control': 'no-store' });
    }

    const ipHash = await getHashedClientIp(request);
    const loginBucket = `auth:login:${ipHash}:${email}`;
    const [rlPair, rlIp, rlEmail] = await Promise.all([
      checkSlidingWindowRateLimit(env, {
        bucketKey: loginBucket,
        maxAttempts: 8,
        windowMs: 15 * 60 * 1000,
        blockMs: 15 * 60 * 1000,
        failClosed: true,
      }),
      checkSlidingWindowRateLimit(env, {
        bucketKey: `auth:login:ip:${ipHash}`,
        maxAttempts: 30,
        windowMs: 15 * 60 * 1000,
        blockMs: 15 * 60 * 1000,
        failClosed: true,
      }),
      checkSlidingWindowRateLimit(env, {
        bucketKey: `auth:login:email:${email}`,
        maxAttempts: 25,
        windowMs: 15 * 60 * 1000,
        blockMs: 15 * 60 * 1000,
        failClosed: true,
      }),
    ]);
    const blockedRl = !rlPair.allowed ? rlPair : !rlIp.allowed ? rlIp : !rlEmail.allowed ? rlEmail : null;
    if (blockedRl) {
      return jsonResponse(
        {
          ok: false,
          error: blockedRl.unavailable
            ? 'Authentication temporarily unavailable. Please retry in a moment.'
            : `Too many failed login attempts. Try again in ${Math.ceil(blockedRl.retryAfterSec / 60)} min.`,
        },
        blockedRl.unavailable ? 503 : 429,
        cors,
        { 'Cache-Control': 'no-store', 'Retry-After': String(blockedRl.retryAfterSec) },
      );
    }

    const user = await env.DB.prepare(
      'SELECT id, email, password_hash, display_name FROM users WHERE email = ?',
    )
      .bind(email)
      .first<{ id: string; email: string; password_hash: string; display_name: string }>();

    const isPbkdf2 = Boolean(user && typeof user.password_hash === 'string' && user.password_hash.startsWith('pbkdf2_sha256$'));
    const passwordOk = await verifyPassword(
      password,
      isPbkdf2 ? user!.password_hash : LOGIN_TIMING_DUMMY_HASH,
    );
    if (!user || !isPbkdf2 || !passwordOk) {
      return jsonResponse({ ok: false, error: 'Invalid email or password.' }, 401, cors, { 'Cache-Control': 'no-store' });
    }

    await resetSlidingWindowRateLimit(env, loginBucket);
    const deviceId = (request.headers.get('X-Device-Id') || '').trim() || null;
    const issued = await issueSessionTokens(
      env,
      { id: user.id, email: user.email, displayName: user.display_name },
      getJwtSecret(env),
      getJwtIssuer(env),
      { deviceId },
    );
    await recordLoginDeviceAndAlertIfNew(env, {
      userId: user.id,
      email: user.email,
      displayName: user.display_name,
      request,
      deviceId,
      loginMethod: 'password',
      fetchFn,
      waitUntil: waitUntilFn,
    });
    return jsonResponse(
      {
        ok: true,
        token: issued.token,
        refreshToken: issued.refreshToken,
        expiresInSec: issued.expiresInSec,
        user: { id: user.id, email: user.email, displayName: user.display_name },
      },
      200,
      cors,
      { 'Cache-Control': 'no-store' },
    );
  }

  // 3b. Auth: Rotate Refresh Token -> fresh 1h Access JWT + new Refresh Token
  if (pathname === '/api/auth/refresh' && request.method === 'POST') {
    const ipHash = await getHashedClientIp(request);
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `auth:refresh:${ipHash}`,
      maxAttempts: 30,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse(
        { ok: false, error: 'Too many token refresh requests. Please try again later.' },
        429,
        cors,
        { 'Cache-Control': 'no-store', 'Retry-After': String(rl.retryAfterSec) },
      );
    }
    const body = await readJsonBody<{ refreshToken?: string }>(request);
    const rawRefresh = String(body?.refreshToken || '').trim();
    if (!rawRefresh) {
      return jsonResponse({ ok: false, error: 'refreshToken is required.' }, 400, cors, { 'Cache-Control': 'no-store' });
    }
    const deviceId = (request.headers.get('X-Device-Id') || '').trim() || null;
    const rotated = await rotateRefreshToken(env, rawRefresh, getJwtSecret(env), getJwtIssuer(env), { deviceId });
    return jsonResponse(
      rotated.ok
        ? {
            ok: true,
            token: rotated.token,
            refreshToken: rotated.refreshToken,
            expiresInSec: rotated.expiresInSec,
            user: rotated.user,
          }
        : { ok: false, code: rotated.code, error: rotated.error || 'Refresh failed.' },
      rotated.status,
      cors,
      { 'Cache-Control': 'no-store' },
    );
  }

  // 3c. Auth: Single-Device Logout (revokes current Access JWT jti/hash + refreshToken + device push token; also supports expired-JWT refresh revocation)
  if (pathname === '/api/auth/logout' && request.method === 'POST') {
    const body = await readJsonBody<{ refreshToken?: string }>(request);
    const rawRefresh = String(body?.refreshToken || '').trim();
    const rawToken = extractBearerToken(request);
    const reqDeviceId = (request.headers.get('X-Device-Id') || '').trim();
    const cleanupDevicePushToken = async (uid: string | null) => {
      if (!uid || !reqDeviceId) return;
      try {
        await env.DB.prepare('DELETE FROM push_device_tokens WHERE user_id = ? AND device_id = ?')
          .bind(uid, reqDeviceId)
          .run();
      } catch {
        // Best-effort push token cleanup on sign-out
      }
    };
    const claims = await authenticateRequest(request, env);
    if (!claims) {
      // Allow revoking a valid 30-day refreshToken by proof-of-possession even if 1h Access JWT expired!
      if (rawRefresh.startsWith('ivrt_') && rawRefresh.length >= 24) {
        const ipHash = await getHashedClientIp(request);
        const rl = await checkSlidingWindowRateLimit(env, {
          bucketKey: `auth:logout:${ipHash}`,
          maxAttempts: 30,
          windowMs: 15 * 60 * 1000,
          blockMs: 15 * 60 * 1000,
        });
        if (!rl.allowed) {
          return jsonResponse({ ok: false, error: 'Too many logout requests.' }, 429, cors, {
            'Retry-After': String(rl.retryAfterSec),
          });
        }
        try {
          const res = await revokeRefreshTokenByPossession(env, rawRefresh);
          if (res.revoked && res.userId) {
            await cleanupDevicePushToken(res.userId);
          }
          return jsonResponse({ ok: true, revoked: 'refresh_token' }, 200, cors, { 'Cache-Control': 'no-store' });
        } catch {
          return jsonResponse({ ok: false, error: 'Unable to revoke session right now.' }, 503, cors, { 'Cache-Control': 'no-store' });
        }
      }
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    try {
      await revokeSingleSession(env, claims, rawRefresh || null, rawToken);
      await cleanupDevicePushToken(claims.sub);
      return jsonResponse({ ok: true, revoked: 'current_session' }, 200, cors, { 'Cache-Control': 'no-store' });
    } catch {
      return jsonResponse({ ok: false, error: 'Unable to revoke session right now.' }, 503, cors, { 'Cache-Control': 'no-store' });
    }
  }

  // 3d. Auth: Sign Out All Devices (bumps user token_version & revokes all refresh tokens immediately)
  if (pathname === '/api/auth/logout-all' && request.method === 'POST') {
    const claims = await authenticateRequest(request, env);
    if (!claims) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    try {
      const nextVersion = await revokeAllUserSessions(env, claims.sub);
      const ipHash = await getHashedClientIp(request);
      await appendSecurityAuditEvent(env, {
        userId: claims.sub,
        eventType: 'AUTH_LOGOUT_ALL',
        severity: 'warn',
        summary: 'Revoked active sessions on all devices',
        metadata: { tokenVersion: nextVersion },
        ipHash,
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      });
      return jsonResponse({ ok: true, revoked: 'all_sessions', tokenVersion: nextVersion }, 200, cors, { 'Cache-Control': 'no-store' });
    } catch {
      return jsonResponse({ ok: false, error: 'Unable to revoke all sessions right now.' }, 503, cors, { 'Cache-Control': 'no-store' });
    }
  }

  // 4. Auth: Current User
  if (pathname === '/api/auth/me' && request.method === 'GET') {
    const claims = await authenticateRequest(request, env);
    if (!claims) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    return jsonResponse(
      {
        ok: true,
        user: { id: claims.sub, email: claims.email, displayName: claims.name },
      },
      200,
      cors,
      { 'Cache-Control': 'no-store' },
    );
  }

  // 4b. Auth Providers Discovery (Google OAuth + 6-Digit Email OTP status)
  if (pathname === '/api/auth/providers' && request.method === 'GET') {
    return jsonResponse(
      { ok: true, ...getAuthProvidersInfo(env, url.origin) },
      200,
      cors,
      { 'Cache-Control': 'public, max-age=60' },
    );
  }

  // 4c. Auth: 6-Digit Email OTP Request & Verify
  if (pathname === '/api/auth/otp/request' && request.method === 'POST') {
    const ipHash = await getHashedClientIp(request);
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `auth:otp:req:${ipHash}`,
      maxAttempts: 15,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Too many verification code requests from this network.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
      });
    }
    const body = await readJsonBody<{ email?: string; purpose?: string }>(request);
    const out = await handleEmailOtpRequest(env, body, fetchFn);
    return jsonResponse(out.payload, out.status, cors, { 'Cache-Control': 'no-store' });
  }

  if (pathname === '/api/auth/otp/verify' && request.method === 'POST') {
    const ipHash = await getHashedClientIp(request);
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `auth:otp:verify:${ipHash}`,
      maxAttempts: 15,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Too many OTP verification attempts. Please wait and try again.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
        'Cache-Control': 'no-store',
      });
    }
    const body = await readJsonBody<{ email?: string; code?: string; displayName?: string }>(request);
    const reqDeviceId = (request.headers.get('X-Device-Id') || '').trim() || null;
    const out = await handleEmailOtpVerify(env, body, getJwtSecret(env), getJwtIssuer(env), Date.now(), reqDeviceId);
    if (out.status === 200 && out.payload?.ok && out.payload?.user) {
      const u = out.payload.user as { id?: string; email?: string; displayName?: string };
      if (u.id && u.email) {
        await recordLoginDeviceAndAlertIfNew(env, {
          userId: u.id,
          email: u.email,
          displayName: u.displayName || 'Trader',
          request,
          deviceId: reqDeviceId,
          loginMethod: 'email_otp',
          fetchFn,
          waitUntil: waitUntilFn,
        });
      }
    }
    return jsonResponse(out.payload, out.status, cors, { 'Cache-Control': 'no-store' });
  }

  if (pathname === '/api/auth/password/reset' && request.method === 'POST') {
    const ipHash = await getHashedClientIp(request);
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `auth:pwreset:${ipHash}`,
      maxAttempts: 10,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Too many password reset attempts. Please try again later.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
        'Cache-Control': 'no-store',
      });
    }
    const body = await readJsonBody<{ email?: string; code?: string; newPassword?: string }>(request);
    const reqDeviceId = (request.headers.get('X-Device-Id') || '').trim() || null;
    const out = await handlePasswordResetWithOtp(env, body, getJwtSecret(env), getJwtIssuer(env), Date.now(), reqDeviceId);
    if (out.status === 200 && out.payload?.ok && out.payload?.user) {
      const u = out.payload.user as { id?: string; email?: string; displayName?: string };
      if (u.id) {
        await appendSecurityAuditEvent(env, {
          userId: u.id,
          eventType: 'AUTH_PASSWORD_RESET',
          severity: 'warn',
          summary: 'Account password reset completed via Email OTP; old sessions revoked',
          ipHash,
          deviceId: reqDeviceId,
        });
        if (u.email) {
          await recordLoginDeviceAndAlertIfNew(env, {
            userId: u.id,
            email: u.email,
            displayName: u.displayName || 'Trader',
            request,
            deviceId: reqDeviceId,
            loginMethod: 'password_reset',
            fetchFn,
            waitUntil: waitUntilFn,
          });
        }
      }
    }
    return jsonResponse(out.payload, out.status, cors, { 'Cache-Control': 'no-store' });
  }

  // 4d. Auth: Direct Google OAuth 2.0 + PKCE (Desktop system browser + Web PWA popup + Mobile APK)
  if (pathname === '/api/auth/google/init' && request.method === 'POST') {
    const ipHash = await getHashedClientIp(request);
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `auth:google:init:${ipHash}`,
      maxAttempts: 20,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Too many sign-in attempts. Please wait a moment.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
        'Cache-Control': 'no-store',
      });
    }
    const body = await readJsonBody<{ clientType?: string; returnOrigin?: string }>(request);
    const reqDeviceId = (request.headers.get('X-Device-Id') || '').trim() || null;
    const out = await handleGoogleOAuthInit(env, url.origin, body, Date.now(), getJwtSecret(env), reqDeviceId);
    return jsonResponse(out.payload, out.status, cors, { 'Cache-Control': 'no-store' });
  }

  if (pathname === '/api/auth/google/callback' && request.method === 'GET') {
    return handleGoogleOAuthCallback(
      env,
      url,
      getJwtSecret(env),
      getJwtIssuer(env),
      fetchFn,
      Date.now(),
      async (info) => {
        await recordLoginDeviceAndAlertIfNew(env, {
          userId: info.userId,
          email: info.email,
          displayName: info.displayName,
          request,
          deviceId: info.deviceId,
          loginMethod: 'google_oauth',
          fetchFn,
          waitUntil: waitUntilFn,
        });
      },
    );
  }

  if (pathname === '/api/auth/google/poll' && request.method === 'GET') {
    const ipHash = await getHashedClientIp(request);
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `auth:google:poll:${ipHash}`,
      maxAttempts: 180,
      windowMs: 5 * 60 * 1000,
      blockMs: 5 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, status: 'error', error: 'Too many OAuth poll requests.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
        'Cache-Control': 'no-store',
      });
    }
    const state = url.searchParams.get('state') || '';
    const out = await handleGoogleOAuthPoll(env, state, Date.now(), getJwtSecret(env));
    return jsonResponse(out.payload, out.status, cors, { 'Cache-Control': 'no-store' });
  }

  // 5. Cloud Sync: Pull (Full or Delta by sinceMs, bounded pagination + rate-limited)
  if (pathname === '/api/sync/pull' && request.method === 'GET') {
    const claims = await authenticateRequest(request, env);
    if (!claims) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const pullRl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `sync:pull:${claims.sub}`,
      maxAttempts: 120,
      windowMs: 60 * 1000,
      blockMs: 60 * 1000,
    });
    if (!pullRl.allowed) {
      return jsonResponse({ ok: false, error: 'Sync pull rate limit exceeded.' }, 429, cors, {
        'Retry-After': String(pullRl.retryAfterSec),
      });
    }
    const sinceMs = Math.max(0, Number(url.searchParams.get('sinceMs') || '0') || 0);
    const typeFilter = url.searchParams.get('entityType') as SyncEntityType | null;
    const rawLimit = Number(url.searchParams.get('limit') || '2000');
    const pageLimit = Math.min(2000, Math.max(1, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 2000));

    const query =
      typeFilter && VALID_ENTITY_TYPES.has(typeFilter)
        ? env.DB.prepare(
            'SELECT entity_type, entity_key, payload_json, deleted, updated_at_ms, device_id FROM sync_entities WHERE user_id = ? AND entity_type = ? AND updated_at_ms >= ? ORDER BY updated_at_ms ASC LIMIT ?',
          ).bind(claims.sub, typeFilter, sinceMs, pageLimit)
        : env.DB.prepare(
            'SELECT entity_type, entity_key, payload_json, deleted, updated_at_ms, device_id FROM sync_entities WHERE user_id = ? AND updated_at_ms >= ? ORDER BY updated_at_ms ASC LIMIT ?',
          ).bind(claims.sub, sinceMs, pageLimit);

    const rows = await query.all<{
      entity_type: SyncEntityType;
      entity_key: string;
      payload_json: string;
      deleted: number;
      updated_at_ms: number;
      device_id: string;
    }>();

    const entities: SyncEntityRecord[] = (rows.results || []).map((r) => {
      let payload: Record<string, unknown> = {};
      try {
        payload = JSON.parse(r.payload_json) as Record<string, unknown>;
      } catch {
        payload = {};
      }
      return {
        entityType: r.entity_type,
        entityKey: r.entity_key,
        payload,
        deleted: Boolean(r.deleted),
        updatedAtMs: Number(r.updated_at_ms),
        deviceId: r.device_id || undefined,
      };
    });

    return jsonResponse(
      {
        ok: true,
        serverTimeMs: Date.now(),
        sinceMs,
        entities,
      },
      200,
      cors,
    );
  }

  // 6. Cloud Sync: Push (Per-Entity Last-Write-Wins Upsert, bounded & rate-limited)
  if (pathname === '/api/sync/push' && request.method === 'POST') {
    const claims = await authenticateRequest(request, env);
    if (!claims) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const pushRl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `sync:push:${claims.sub}`,
      maxAttempts: 60,
      windowMs: 60 * 1000,
      blockMs: 60 * 1000,
    });
    if (!pushRl.allowed) {
      return jsonResponse({ ok: false, error: 'Sync push rate limit exceeded.' }, 429, cors, {
        'Retry-After': String(pushRl.retryAfterSec),
      });
    }
    const body = await readJsonBody<SyncPushPayload>(request, 4 * 1024 * 1024);
    if (!body || !Array.isArray(body.entities)) {
      return jsonResponse({ ok: false, error: 'Expected { entities: [...] } payload.' }, 400, cors);
    }
    if (body.entities.length > 500) {
      return jsonResponse({ ok: false, error: 'Max 500 entities per push batch.' }, 413, cors);
    }

    const deviceId = String(body.deviceId || request.headers.get('X-Device-Id') || '').slice(0, 64);
    const nowMs = Date.now();
    const statements = [];

    for (const item of body.entities) {
      if (!item || !VALID_ENTITY_TYPES.has(item.entityType)) continue;
      const entityKey = String(item.entityKey || '').trim().slice(0, 160);
      if (!entityKey) continue;
      const payloadJson = JSON.stringify(item.payload && typeof item.payload === 'object' ? item.payload : {});
      if (payloadJson.length > 100_000) continue; // Bound individual entity size
      const updatedAtMs =
        typeof item.updatedAtMs === 'number' && Number.isFinite(item.updatedAtMs) && item.updatedAtMs > 0
          ? Math.min(nowMs + 60_000, Math.floor(item.updatedAtMs))
          : nowMs;
      const deletedFlag = item.deleted ? 1 : 0;

      statements.push(
        env.DB.prepare(
          `INSERT INTO sync_entities (user_id, entity_type, entity_key, payload_json, deleted, updated_at_ms, device_id)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id, entity_type, entity_key) DO UPDATE SET
             payload_json = excluded.payload_json,
             deleted = excluded.deleted,
             updated_at_ms = excluded.updated_at_ms,
             device_id = excluded.device_id
           WHERE excluded.updated_at_ms > sync_entities.updated_at_ms
              OR (excluded.updated_at_ms = sync_entities.updated_at_ms AND excluded.deleted > sync_entities.deleted)`,
        ).bind(claims.sub, item.entityType, entityKey, payloadJson, deletedFlag, updatedAtMs, deviceId),
      );
    }

    if (statements.length > 0) {
      try {
        await env.DB.batch(statements);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err || '');
        if (msg.includes('7500') || msg.toLowerCase().includes('daily row write limit')) {
          return jsonResponse(
            {
              ok: true,
              accepted: 0,
              deferred: true,
              serverTimeMs: Date.now(),
            },
            202,
            cors,
          );
        }
        throw err;
      }
    }

    return jsonResponse(
      {
        ok: true,
        accepted: statements.length,
        serverTimeMs: Date.now(),
      },
      200,
      cors,
    );
  }

  // 7. Public Market Data Edge Proxy (OHLC Candles, Live Quotes, Full Live Catalog)
  if (pathname === '/api/market/symbols' && request.method === 'GET') {
    return jsonResponse(
      { ok: true, instruments: CLOUD_MARKET_CATALOG },
      200,
      cors,
      { 'Cache-Control': 'public, max-age=300' },
    );
  }

  if (pathname === '/api/market/instruments' && request.method === 'GET') {
    try {
      const catalog = await fetchCloudFullInstruments(fetchFn);
      return jsonResponse(catalog, 200, cors, {
        'Cache-Control': 'public, max-age=1800',
      });
    } catch (err) {
      return jsonResponse(
        { ok: false, error: err instanceof Error ? err.message : 'Instrument catalog fetch failed' },
        502,
        cors,
      );
    }
  }

  if (pathname === '/api/market/candles' && request.method === 'GET') {
    const provider = url.searchParams.get('provider') || 'BINANCE_SPOT';
    const symbol = url.searchParams.get('symbol') || 'BTCUSDT';
    const pair = url.searchParams.get('pair') || undefined;
    const timeframe = url.searchParams.get('timeframe') || '1h';
    const limit = Number(url.searchParams.get('limit') || '300');
    const sinceMsParam = Number(url.searchParams.get('sinceMs') || '0');
    const sinceMs = Number.isFinite(sinceMsParam) && sinceMsParam > 0 ? sinceMsParam : undefined;
    const endTimeMsParam = Number(url.searchParams.get('endTimeMs') || '0');
    const endTimeMs =
      Number.isFinite(endTimeMsParam) && endTimeMsParam > 0 ? Math.floor(endTimeMsParam) : undefined;
    const windowMode = (url.searchParams.get('window') || '').trim().toLowerCase();
    const alignMode: 'default' | 'mobile' =
      (url.searchParams.get('align') || '').trim().toLowerCase() === 'mobile' ? 'mobile' : 'default';
    const isIntradayTf =
      timeframe === '1m' ||
      timeframe === '3m' ||
      timeframe === '5m' ||
      timeframe === '15m' ||
      timeframe === '30m';
    const upperProv = provider.trim().toUpperCase();
    const use48hHotBuffer =
      alignMode !== 'mobile' &&
      !endTimeMs &&
      !pair &&
      upperProv !== 'COINDCX_FUTURES' &&
      (windowMode === '48h' || (windowMode !== 'full' && isIntradayTf));

    try {
      const cacheSec = getEdgeCacheTtlSec(timeframe);

      if (use48hHotBuffer) {
        const hot = await getOrRefreshHotOhlcBuffer(
          env.DB,
          { provider, symbol, timeframe, limit, sinceMs },
          fetchFn,
          env,
        );
        // If weekend-closed symbol has 0 bars inside strict 48h and caller did not demand strict 48h-only,
        // return edge-cached upstream candles without polluting D1 past the 48h retention window.
        if (hot.candles.length === 0 && windowMode !== '48h') {
          const fallbackCandles = await fetchCloudCandles({ provider, symbol, pair, timeframe, limit }, fetchFn, env);
          return jsonResponse(
            {
              ok: true,
              provider: provider.toUpperCase(),
              symbol: symbol.toUpperCase(),
              timeframe,
              window: 'edge_fallback',
              retentionHours: OHLC_HOT_RETENTION_HOURS,
              count: fallbackCandles.length,
              candles: fallbackCandles,
            },
            200,
            cors,
            { 'Cache-Control': `public, max-age=${cacheSec}`, 'X-OHLC-Cache': 'EDGE_FALLBACK' },
          );
        }

        return jsonResponse(
          {
            ok: true,
            provider: provider.toUpperCase(),
            symbol: symbol.toUpperCase(),
            timeframe,
            window: '48h',
            retentionHours: hot.retentionHours,
            cutoffMs: hot.cutoffMs,
            expiresAtMs: hot.expiresAtMs,
            cacheStatus: hot.cacheStatus,
            count: hot.candles.length,
            candles: hot.candles,
          },
          200,
          cors,
          { 'Cache-Control': `public, max-age=${cacheSec}`, 'X-OHLC-Cache': hot.cacheStatus },
        );
      }

      const candles = await fetchCloudCandles(
        { provider, symbol, pair, timeframe, limit, endTimeMs, alignMode },
        fetchFn,
        env,
      );
      const histCacheSec = endTimeMs && endTimeMs < Date.now() - 3_600_000 ? 3_600 : cacheSec;
      return jsonResponse(
        {
          ok: true,
          provider: provider.toUpperCase(),
          symbol: symbol.toUpperCase(),
          timeframe,
          align: alignMode,
          window: endTimeMs ? 'history' : 'full',
          endTimeMs: endTimeMs ?? null,
          count: candles.length,
          candles,
        },
        200,
        cors,
        {
          'Cache-Control': `public, max-age=${histCacheSec}`,
          'X-OHLC-Cache': endTimeMs ? 'HISTORY_EDGE' : 'EDGE_FULL',
        },
      );
    } catch (err) {
      return jsonResponse(
        { ok: false, error: err instanceof Error ? err.message : 'Market proxy fetch failed' },
        502,
        cors,
      );
    }
  }

  if (pathname === '/api/market/buffer-stats' && request.method === 'GET') {
    const ipHash = await getHashedClientIp(request);
    const statsRl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `market:buffer_stats:${ipHash}`,
      maxAttempts: 30,
      windowMs: 5 * 60 * 1000,
      blockMs: 5 * 60 * 1000,
    });
    if (!statsRl.allowed) {
      return jsonResponse({ ok: false, error: 'Too many buffer-stats requests.' }, 429, cors, {
        'Retry-After': String(statsRl.retryAfterSec),
      });
    }
    try {
      const stats = await getHotOhlcBufferStats(env.DB);
      return jsonResponse({ ok: true, ...stats }, 200, cors, { 'Cache-Control': 'public, max-age=60' });
    } catch (err) {
      return jsonResponse(
        { ok: false, error: err instanceof Error ? err.message : 'Buffer stats unavailable' },
        500,
        cors,
      );
    }
  }

  if (pathname === '/api/market/buffer/prune' && request.method === 'POST') {
    const claims = await authenticateRequest(request, env);
    if (!claims) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    if (!isCentralHubAdmin(env, claims)) {
      return jsonResponse({ ok: false, error: 'Forbidden: admin access required.' }, 403, cors);
    }
    try {
      const report = await pruneExpiredOhlcBuffer(env.DB);
      return jsonResponse({ ok: true, ...report }, 200, cors);
    } catch (err) {
      return jsonResponse(
        { ok: false, error: err instanceof Error ? err.message : 'Buffer prune failed' },
        500,
        cors,
      );
    }
  }

  if (pathname === '/api/market/tickers' && request.method === 'GET') {
    const scope = (url.searchParams.get('scope') || 'CRYPTO').trim().toUpperCase();
    try {
      if (scope === 'NSE') {
        const claims = await authenticateRequest(request, env);
        if (claims?.sub) {
          const personal = await fetchPersonalBrokerNseBulkQuotes(
            env,
            claims.sub,
            TOP_NSE_WATCHLIST_SYMBOLS,
            fetchFn,
          );
          if (personal && Object.keys(personal.tickers).length >= 5) {
            return jsonResponse(
              {
                ok: true,
                scope: 'NSE',
                source: personal.source,
                count: Object.keys(personal.tickers).length,
                tickers: personal.tickers,
                updatedAtMs: Date.now(),
              },
              200,
              cors,
              { 'Cache-Control': 'private, no-store, max-age=0' },
            );
          }
        }
      }
      const data = await fetchCloudBulkTickers(scope, fetchFn, env);
      const maxAge = scope === 'NSE' ? 20 : scope === 'FOREX' ? 10 : 8;
      return jsonResponse(data, 200, cors, { 'Cache-Control': `public, max-age=${maxAge}` });
    } catch (err) {
      return jsonResponse(
        { ok: false, error: err instanceof Error ? err.message : 'Bulk tickers fetch failed' },
        502,
        cors,
      );
    }
  }

  if (pathname === '/api/market/quote' && request.method === 'GET') {
    const provider = url.searchParams.get('provider') || 'BINANCE_SPOT';
    const symbol = url.searchParams.get('symbol') || 'BTCUSDT';
    const pair = url.searchParams.get('pair') || undefined;
    const isLiveBypass = url.searchParams.get('live') === '1' || url.searchParams.get('live') === 'true';
    try {
      const upperProv = provider.trim().toUpperCase();
      if (upperProv === 'FYERS' || upperProv === 'NSE') {
        const claims = await authenticateRequest(request, env);
        if (claims?.sub) {
          const personalQuote = await fetchPersonalBrokerNseQuote(env, claims.sub, symbol, fetchFn);
          if (personalQuote) {
            return jsonResponse(personalQuote, 200, cors, {
              'Cache-Control': 'private, no-store, max-age=0',
            });
          }
        }
      }
      const quote = await fetchCloudQuote({ provider, symbol, pair }, fetchFn, env);
      return jsonResponse(quote, 200, cors, {
        'Cache-Control': isLiveBypass ? 'no-store, no-cache, max-age=0' : 'public, max-age=1',
      });
    } catch (err) {
      return jsonResponse(
        { ok: false, error: err instanceof Error ? err.message : 'Quote proxy fetch failed' },
        502,
        cors,
      );
    }
  }

  // 7c. Multi-Venue Wide-Range Crypto Order Book (5 Free Public Exchanges: Binance + Coinbase + Kraken + OKX + Bitfinex P2)
  if (pathname === '/api/market/deep-book' && request.method === 'GET') {
    const symbol = (url.searchParams.get('symbol') || '').trim();
    if (!symbol || symbol.length > 48 || !/^[A-Za-z0-9:_-]+$/.test(symbol)) {
      return jsonResponse({ ok: false, error: 'Invalid or missing symbol parameter.' }, 400, cors);
    }
    try {
      const payload = await fetchMultiVenueDeepOrderBook(symbol, fetchFn);
      if (!payload) {
        return jsonResponse(
          { ok: false, available: false, reason: 'Multi-venue deep order book is unavailable for this symbol.' },
          200,
          cors,
          { 'Cache-Control': 'public, max-age=15' },
        );
      }
      return jsonResponse(payload, 200, cors, {
        'Cache-Control': 'public, max-age=8',
      });
    } catch (err) {
      return jsonResponse(
        { ok: false, available: false, reason: err instanceof Error ? err.message : 'Deep book fetch error' },
        200,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
  }

  // 7b. Genuine 5-Level Exchange L2 Market Depth via Central FYERS Auto-Token Hub
  if (pathname === '/api/market/depth' && request.method === 'GET') {
    const symbol = (url.searchParams.get('symbol') || '').trim();
    const isLiveBypass = url.searchParams.get('live') === '1' || url.searchParams.get('live') === 'true';
    if (!symbol) {
      return jsonResponse({ ok: false, available: false, reason: 'Missing symbol parameter.' }, 400, cors);
    }
    try {
      const depth = await fetchFyersCentralDepth(env, symbol, fetchFn);
      if (!depth) {
        return jsonResponse(
          {
            ok: false,
            available: false,
            reason: 'FYERS Central Hub is not connected or L2 depth is unavailable for this contract.',
          },
          200,
          cors,
          { 'Cache-Control': isLiveBypass ? 'no-store' : 'public, max-age=5' },
        );
      }
      return jsonResponse(depth, 200, cors, {
        'Cache-Control': isLiveBypass ? 'no-store, no-cache, max-age=0' : 'public, max-age=2',
      });
    } catch (err) {
      return jsonResponse(
        { ok: false, available: false, reason: err instanceof Error ? err.message : 'Depth fetch error' },
        200,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
  }

  // 7c. Centralized FYERS Auto-Token Cloud Hub Management (Desktop + Mobile + Web shared)
  if (pathname === '/api/fyers/status' && request.method === 'GET') {
    const status = await getFyersCentralStatus(env);
    return jsonResponse({ ok: true, ...status }, 200, cors, { 'Cache-Control': 'no-store' });
  }

  if (pathname === '/api/fyers/oauth/start' && request.method === 'GET') {
    const claims = await authenticateRequest(request, env);
    if (!claims) {
      return jsonResponse({ ok: false, error: 'Sign in to Insiderview Cloud Sync first.' }, 401, cors);
    }
    if (!isCentralHubAdmin(env, claims)) {
      return jsonResponse({ ok: false, error: 'Admin permission required for Central FYERS Hub.' }, 403, cors);
    }
    const useWorkerCallback = url.searchParams.get('useWorkerCallback') === '1';
    const out = await buildFyersCentralOAuthStart(env, url.origin, { useWorkerCallback });
    return jsonResponse(out, out.ok ? 200 : 400, cors);
  }

  if (pathname === '/api/fyers/oauth/callback' && request.method === 'GET') {
    return handleFyersCentralOAuthCallback(env, url, fetchFn);
  }

  if (pathname === '/api/fyers/oauth/exchange' && request.method === 'POST') {
    const claims = await authenticateRequest(request, env);
    if (!claims) {
      return jsonResponse({ ok: false, error: 'Sign in to Insiderview Cloud Sync first.' }, 401, cors);
    }
    if (!isCentralHubAdmin(env, claims)) {
      return jsonResponse({ ok: false, error: 'Admin permission required for Central FYERS Hub.' }, 403, cors);
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `fyers:central:${claims.sub}`,
      maxAttempts: 10,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Too many FYERS Hub changes. Please wait.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
      });
    }
    const body = await readJsonBody<{ authCodeOrUrl?: string }>(request);
    const raw = String(body?.authCodeOrUrl || '').trim();
    const out = await exchangeFyersAuthCodeForCentralHub(env, raw, fetchFn);
    return jsonResponse(out, out.ok ? 200 : 400, cors);
  }

  if (pathname === '/api/fyers/central-config' && request.method === 'POST') {
    const claims = await authenticateRequest(request, env);
    if (!claims) {
      return jsonResponse({ ok: false, error: 'Sign in to Insiderview Cloud Sync first.' }, 401, cors);
    }
    if (!isCentralHubAdmin(env, claims)) {
      return jsonResponse({ ok: false, error: 'Admin permission required for Central FYERS Hub.' }, 403, cors);
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `fyers:central:${claims.sub}`,
      maxAttempts: 10,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Too many FYERS Hub changes. Please wait.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
      });
    }
    const body = await readJsonBody<{
      appId?: string;
      secretKey?: string;
      fyersId?: string;
      pin?: string;
      totpKey?: string;
      redirectUri?: string;
      accessToken?: string;
    }>(request);
    if (!body) {
      return jsonResponse({ ok: false, error: 'Invalid JSON body.' }, 400, cors);
    }
    const result = await saveFyersCentralVaultConfig(
      env,
      {
        appId: String(body.appId || ''),
        secretKey: body.secretKey ? String(body.secretKey) : undefined,
        fyersId: body.fyersId ? String(body.fyersId) : undefined,
        pin: body.pin ? String(body.pin) : undefined,
        totpKey: body.totpKey ? String(body.totpKey) : undefined,
        redirectUri: body.redirectUri ? String(body.redirectUri) : undefined,
        accessToken: body.accessToken ? String(body.accessToken) : undefined,
      },
      fetchFn,
    );
    return jsonResponse(result, result.ok ? 200 : 400, cors);
  }

  if (pathname === '/api/fyers/refresh' && request.method === 'POST') {
    const claims = await authenticateRequest(request, env);
    if (!claims) {
      return jsonResponse({ ok: false, error: 'Sign in to Insiderview Cloud Sync first.' }, 401, cors);
    }
    if (!isCentralHubAdmin(env, claims)) {
      return jsonResponse({ ok: false, error: 'Admin permission required for Central FYERS Hub.' }, 403, cors);
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `fyers:central:${claims.sub}`,
      maxAttempts: 10,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Too many FYERS refresh attempts. Please wait.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
      });
    }
    const authHeader = await getCentralFyersAuthHeader(env, fetchFn, { forceRefresh: true });
    const status = await getFyersCentralStatus(env);
    return jsonResponse(
      {
        ok: Boolean(authHeader),
        message: authHeader
          ? 'Central FYERS daily token refreshed and active for Desktop, Mobile & Web.'
          : status.lastError || 'Could not refresh FYERS token. Check credentials.',
        status,
      },
      authHeader ? 200 : 400,
      cors,
    );
  }

  if (pathname === '/api/fyers/central-config' && request.method === 'DELETE') {
    const claims = await authenticateRequest(request, env);
    if (!claims) {
      return jsonResponse({ ok: false, error: 'Sign in to Insiderview Cloud Sync first.' }, 401, cors);
    }
    if (!isCentralHubAdmin(env, claims)) {
      return jsonResponse({ ok: false, error: 'Admin permission required for Central FYERS Hub.' }, 403, cors);
    }
    const existing = await resolveCentralFyersCredentials(env);
    if (existing?.source === 'env_secrets') {
      return jsonResponse(
        {
          ok: false,
          error: 'Central FYERS is managed by Cloudflare Worker Secrets. Remove secrets in Cloudflare Dashboard.',
          status: await getFyersCentralStatus(env),
        },
        400,
        cors,
      );
    }
    const status = await clearFyersCentralVaultConfig(env);
    return jsonResponse({ ok: true, message: 'Central FYERS Cloud Hub disconnected.', status }, 200, cors);
  }

  // Live Server-Sent Events (SSE) real-time quote push stream (packs ~36 ticks into 1 Worker request = ultra-fast & Free-Tier safe!)
  if (pathname === '/api/market/stream' && request.method === 'GET') {
    const provider = (url.searchParams.get('provider') || 'EXNESS_API').trim().toUpperCase();
    const symbol = (url.searchParams.get('symbol') || 'XAUUSD').trim().toUpperCase();
    const pair = url.searchParams.get('pair') || undefined;
    const isNse = provider === 'FYERS' || provider === 'NSE';
    // Non-Swissquote Dukascopy commodities (USOIL / UKOIL) hit freeserv.dukascopy.com interval=TICK;
    // throttle SSE interval >= 2.5s so live viewing never trips Dukascopy HTTP 429 rate-limits.
    const isDukascopyTickCommodity =
      (provider === 'EXNESS_API' || provider === 'FOREX') && (symbol === 'USOIL' || symbol === 'UKOIL');
    const minStreamIntervalMs = isDukascopyTickCommodity ? 2_500 : isNse ? 1_200 : 350;
    const requestedInterval = Number(
      url.searchParams.get('intervalMs') || (isDukascopyTickCommodity ? '2500' : isNse ? '1500' : '400'),
    );
    const baseIntervalMs = Math.max(
      minStreamIntervalMs,
      Math.min(5_000, Number.isFinite(requestedInterval) ? requestedInterval : minStreamIntervalMs),
    );
    // Stay safely inside Cloudflare Free Tier 50-subrequest limit per invocation (each quote = 1 subrequest for Swissquote/Yahoo)
    const maxTicks = isDukascopyTickCommodity ? 12 : isNse ? 18 : 36;
    const encoder = new TextEncoder();

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let aborted = false;
        const onAbort = () => {
          aborted = true;
          try {
            controller.close();
          } catch {
            // Already closed
          }
        };
        if (request.signal) {
          if (request.signal.aborted) {
            onAbort();
            return;
          }
          request.signal.addEventListener('abort', onAbort, { once: true });
        }

        const enqueueText = (txt: string) => {
          if (aborted) return false;
          try {
            controller.enqueue(encoder.encode(txt));
            return true;
          } catch {
            aborted = true;
            return false;
          }
        };

        enqueueText('retry: 350\n\n');
        let delayMs = baseIntervalMs;
        let consecutiveErrors = 0;

        for (let i = 0; i < maxTicks && !aborted; i += 1) {
          const tickStart = Date.now();
          try {
            const quote = await fetchCloudQuote({ provider, symbol, pair }, fetchFn, env);
            consecutiveErrors = 0;
            delayMs = baseIntervalMs;
            if (!enqueueText(`data: ${JSON.stringify(quote)}\n\n`)) break;
          } catch (err) {
            consecutiveErrors += 1;
            const msg = err instanceof Error ? err.message : '';
            if (msg.includes('429')) {
              delayMs = Math.min(2_500, Math.max(1_500, delayMs * 2));
            } else {
              delayMs = Math.min(2_000, baseIntervalMs + consecutiveErrors * 350);
            }
            if (consecutiveErrors >= 4) break;
          }
          if (i < maxTicks - 1 && !aborted) {
            const spent = Date.now() - tickStart;
            const sleepMs = Math.max(120, delayMs - spent);
            await new Promise<void>((resolve) => {
              let settled = false;
              const onAbort = () => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve();
              };
              const timer = setTimeout(() => {
                if (settled) return;
                settled = true;
                request.signal?.removeEventListener('abort', onAbort);
                resolve();
              }, sleepMs);
              if (request.signal) {
                if (request.signal.aborted) {
                  onAbort();
                } else {
                  request.signal.addEventListener('abort', onAbort, { once: true });
                }
              }
            });
          }
        }

        if (!aborted) {
          enqueueText('event: rollover\ndata: {"reconnect":true}\n\n');
          try {
            controller.close();
          } catch {
            // Already closed
          }
        }
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        ...SECURITY_RESPONSE_HEADERS,
        ...cors,
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, no-transform',
        'X-Accel-Buffering': 'no',
      },
    });
  }

  // 8. Real-Time Option Chain & Institutional Scanner Edge Endpoints (0 D1 reads/writes)
  if (pathname === '/api/options/chain' && request.method === 'GET') {
    const underlying = url.searchParams.get('underlying') || 'BTC';
    const rawProvider = (url.searchParams.get('provider') || 'COINDCX').trim().toUpperCase();
    const provider = rawProvider === 'NSE' || rawProvider === 'FYERS' ? rawProvider : 'COINDCX';
    const expiry = url.searchParams.get('expiry') || '';
    const spotRaw = Number(url.searchParams.get('spot_price') || url.searchParams.get('spotPrice') || '0');
    const spotPrice = Number.isFinite(spotRaw) && spotRaw > 0 ? spotRaw : undefined;
    const snap = await fetchEdgeOptionChain({ underlying, provider, expiry, spotPrice }, fetchFn, undefined, env);
    const isCryptoOpt = provider === 'COINDCX';
    const maxAge = snap.status === 'UNAVAILABLE' ? 5 : isCryptoOpt ? 1 : 2;
    return jsonResponse(snap, 200, cors, { 'Cache-Control': `public, max-age=${maxAge}` });
  }

  if (pathname === '/api/scanner/option-walls' && request.method === 'GET') {
    const market = url.searchParams.get('market') || 'ALL';
    const thresholdPct = Number(url.searchParams.get('thresholdPct') || '1.0');
    const wallFilter = url.searchParams.get('wallFilter') || 'ALL';
    const data = await fetchEdgeOptionWalls({ market, thresholdPct, wallFilter }, fetchFn, env);
    const hasRows = Array.isArray(data.results) && data.results.length > 0;
    return jsonResponse(data, 200, cors, { 'Cache-Control': `public, max-age=${hasRows ? 15 : 5}` });
  }

  if (pathname === '/api/scanner/nse-movers' && request.method === 'GET') {
    const universe = url.searchParams.get('universe') || 'NIFTY';
    const limit = Number(url.searchParams.get('limit') || '10');
    const data = await fetchEdgeNseMovers({ universe, limit }, fetchFn);
    return jsonResponse(data, 200, cors, { 'Cache-Control': `public, max-age=${data.status === 'LIVE' ? 30 : 5}` });
  }

  if (pathname === '/api/scanner/sector-rotation' && request.method === 'GET') {
    const timeframe = url.searchParams.get('timeframe') || '1D';
    const data = await fetchEdgeSectorRotation({ timeframe }, fetchFn);
    return jsonResponse(data, 200, cors, {
      'Cache-Control': `public, max-age=${data.dataProvenance === 'EXCHANGE_REAL' ? 30 : 5}`,
    });
  }

  if (pathname === '/api/scanner/fii-dii' && request.method === 'GET') {
    const days = Number(url.searchParams.get('days') || '10');
    const data = await fetchEdgeFiiDii({ days }, fetchFn);
    return jsonResponse(data, 200, cors, {
      'Cache-Control': `public, max-age=${data.dataProvenance === 'EXCHANGE_REAL' ? 300 : 15}`,
    });
  }

  if (pathname === '/api/scanner/fo-buildup' && request.method === 'GET') {
    const horizon = url.searchParams.get('horizon') || '1D';
    const bucketFilter = url.searchParams.get('bucketFilter') || 'ALL';
    const scope = url.searchParams.get('scope') || 'ALL';
    const data = await fetchEdgeFoBuildup({ horizon, bucketFilter, scope }, fetchFn);
    return jsonResponse(data, 200, cors, {
      'Cache-Control': `public, max-age=${data.dataProvenance === 'EXCHANGE_REAL' ? 30 : 10}`,
    });
  }

  if (pathname === '/api/scanner/delivery' && request.method === 'GET') {
    const universe = url.searchParams.get('universe') || 'FO';
    const minDelivPct = Number(url.searchParams.get('minDelivPct') ?? '50');
    const rawMinVol = url.searchParams.get('minVolRatio');
    const minVolRatio = rawMinVol !== null && rawMinVol !== '' && Number.isFinite(Number(rawMinVol)) ? Number(rawMinVol) : 1.0;
    const signalFilter = url.searchParams.get('signalFilter') || 'ALL';
    const data = await fetchEdgeDelivery({ universe, minDelivPct, minVolRatio, signalFilter }, fetchFn);
    return jsonResponse(data, 200, cors, {
      'Cache-Control': `public, max-age=${data.dataProvenance === 'EXCHANGE_REAL' ? 600 : 15}`,
    });
  }

  if (pathname === '/api/scanner/fo-ban' && request.method === 'GET') {
    const viewFilter = url.searchParams.get('viewFilter') || 'ALL_WATCHLIST';
    const sortBy = url.searchParams.get('sortBy') || 'MWPL_PCT';
    const data = await fetchEdgeFoBan({ viewFilter, sortBy }, fetchFn);
    return jsonResponse(data, 200, cors, {
      'Cache-Control': `public, max-age=${data.dataProvenance === 'EXCHANGE_REAL' ? 45 : 15}`,
    });
  }

  if (pathname === '/api/scanner/events' && request.method === 'GET') {
    const windowDays = Number(url.searchParams.get('windowDays') || '30');
    const universe = url.searchParams.get('universe') || 'ALL';
    const categoryFilter = url.searchParams.get('categoryFilter') || 'ALL';
    const data = await fetchEdgeEvents({ windowDays, universe, categoryFilter }, fetchFn);
    return jsonResponse(data, 200, cors, {
      'Cache-Control': `public, max-age=${data.dataProvenance === 'EXCHANGE_REAL' ? 300 : 15}`,
    });
  }

  if (pathname === '/api/scanner/orderflow' && request.method === 'GET') {
    const market = url.searchParams.get('market') || 'CRYPTO';
    const signalFilter = url.searchParams.get('signalFilter') || 'ALL';
    const data = await fetchEdgeOrderflow({ market, signalFilter }, fetchFn);
    return jsonResponse(data, 200, cors, { 'Cache-Control': 'public, max-age=10' });
  }

  if (pathname === '/api/scanner/economic-news' && request.method === 'GET') {
    const refresh = url.searchParams.get('refresh') === 'true';
    const items = await fetchEdgeEconomicNews(fetchFn, { refresh });
    const payload = {
      ok: true,
      items,
      source: items.length > 0 ? ('LIVE_FEED' as const) : ('UNAVAILABLE' as const),
      updatedAtMs: Date.now(),
    };
    return jsonResponse(payload, 200, cors, {
      'Cache-Control': refresh
        ? 'no-cache'
        : `public, max-age=${items.length > 0 ? 300 : 20}`,
    });
  }

  if (pathname === '/api/scanner/cot-report' && request.method === 'GET') {
    const refresh = url.searchParams.get('refresh') === 'true';
    const data = await fetchEdgeCotReport(fetchFn, { refresh });
    return jsonResponse({ ok: true, ...data }, 200, cors, {
      'Cache-Control': refresh
        ? 'no-cache'
        : `public, max-age=${data.markets.length > 0 ? 1800 : 20}`,
    });
  }

  // 9. Production Crash/Vitals Telemetry & Background Alert Push Token Registry
  if (pathname === '/api/telemetry/report' && request.method === 'POST') {
    const ipHash = await getHashedClientIp(request);
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `telemetry:${ipHash}`,
      maxAttempts: 12,
      windowMs: 60 * 1000,
      blockMs: 5 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, accepted: 0, error: 'Telemetry rate limit reached.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
      });
    }
    try {
      const rawText = await readBoundedText(request, 8_192);
      if (rawText === null) {
        return jsonResponse({ ok: false, accepted: 0, error: 'Telemetry payload too large.' }, 413, cors);
      }
      const res = await ingestTelemetryBatch(env.DB, rawText);
      return jsonResponse(res.body, res.status, cors);
    } catch (err) {
      return jsonResponse(
        { ok: false, accepted: 0, error: err instanceof Error ? err.message : 'Telemetry ingest error' },
        500,
        cors,
      );
    }
  }

  if (pathname === '/api/telemetry/summary' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    if (!isCentralHubAdmin(env, session)) {
      return jsonResponse({ ok: false, error: 'Forbidden: admin access required.' }, 403, cors);
    }
    const windowHours = Number(url.searchParams.get('hours') || '24');
    try {
      const summary = await getTelemetryHealthSummary(env.DB, windowHours);
      return jsonResponse(summary, 200, cors);
    } catch (err) {
      return jsonResponse(
        { ok: false, error: err instanceof Error ? err.message : 'Telemetry summary error' },
        500,
        cors,
      );
    }
  }

  if (pathname === '/api/push/register' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `push:reg:${session.sub}`,
      maxAttempts: 20,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Push registration rate limit reached.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
      });
    }
    const body = await readJsonBody<{
      deviceId?: string;
      platform?: string;
      token?: string;
      appVersion?: string;
    }>(request);
    try {
      const res = await registerPushDeviceToken(env, session.sub, body);
      return jsonResponse(res.body, res.status, cors);
    } catch (err) {
      return jsonResponse(
        { ok: false, error: err instanceof Error ? err.message : 'Push token registration error' },
        500,
        cors,
      );
    }
  }

  if (pathname === '/api/push/register' && request.method === 'DELETE') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `push:reg:${session.sub}`,
      maxAttempts: 20,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Push unregistration rate limit reached.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
      });
    }
    const deviceId = url.searchParams.get('deviceId') || request.headers.get('X-Device-Id') || '';
    try {
      const res = await unregisterPushDeviceToken(env, session.sub, deviceId);
      return jsonResponse(res.body, res.status, cors);
    } catch (err) {
      return jsonResponse(
        { ok: false, error: err instanceof Error ? err.message : 'Push token deletion error' },
        500,
        cors,
      );
    }
  }

  if (pathname === '/api/push/status' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const status = await getPushStatusForUser(env, session.sub);
    return jsonResponse(status, 200, cors);
  }

  if (pathname === '/api/push/test' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `push:test:${session.sub}`,
      maxAttempts: 15,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Push notification rate limit reached.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
      });
    }
    try {
      const res = await sendTestPushToUser(env, session.sub);
      return jsonResponse(res, res.ok ? 200 : 400, cors);
    } catch (err) {
      return jsonResponse(
        { ok: false, error: err instanceof Error ? err.message : 'Push test failed' },
        500,
        cors,
      );
    }
  }

  if (pathname === '/api/push/send-alert' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `push:alert:${session.sub}`,
      maxAttempts: 30,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Push alert rate limit reached.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
      });
    }
    const body = await readJsonBody<{
      title?: unknown;
      body?: unknown;
      symbol?: unknown;
      instrumentId?: unknown;
      alertId?: unknown;
    }>(request);
    const title = typeof body?.title === 'string' ? body.title.trim() : '';
    const messageBody = typeof body?.body === 'string' ? body.body.trim() : '';
    if (!title || !messageBody) {
      return jsonResponse({ ok: false, error: 'title and body are required.' }, 400, cors);
    }
    try {
      const res = await sendPushToUserDevices(env, session.sub, {
        title,
        body: messageBody,
        symbol: typeof body?.symbol === 'string' ? body.symbol : undefined,
        instrumentId: typeof body?.instrumentId === 'string' ? body.instrumentId : undefined,
        alertId: typeof body?.alertId === 'string' ? body.alertId : undefined,
        kind: 'price_alert',
      });
      return jsonResponse(res, 200, cors);
    } catch (err) {
      return jsonResponse(
        { ok: false, error: err instanceof Error ? err.message : 'Push alert dispatch failed' },
        500,
        cors,
      );
    }
  }

  // 9b. Google Play / GDPR / DPDP Compliance: Public Legal Pages, Data Export & Permanent Account Deletion
  if (pathname === '/privacy' && request.method === 'GET') {
    return new Response(renderPrivacyPolicyHtml(url.origin), {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'public, max-age=3600',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        ...SECURITY_RESPONSE_HEADERS,
      },
    });
  }
  if (pathname === '/terms' && request.method === 'GET') {
    return new Response(renderTermsAndDisclaimerHtml(), {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'public, max-age=3600',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        ...SECURITY_RESPONSE_HEADERS,
      },
    });
  }
  if (pathname === '/account-delete' && request.method === 'GET') {
    return new Response(renderWebAccountDeletionHtml(url.origin), {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
        ...SECURITY_RESPONSE_HEADERS,
      },
    });
  }
  if (pathname === '/api/auth/account/export' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const expRl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `auth:export:${session.sub}`,
      maxAttempts: 5,
      windowMs: 60 * 60 * 1000,
      blockMs: 60 * 60 * 1000,
    });
    if (!expRl.allowed) {
      return jsonResponse({ ok: false, error: 'Account export rate limit exceeded. Please try again later.' }, 429, cors, {
        'Retry-After': String(expRl.retryAfterSec),
        'Cache-Control': 'no-store',
      });
    }
    const res = await exportUserAccountData(env, session.sub);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/auth/account' && request.method === 'DELETE') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const delRl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `auth:delacct:${session.sub}`,
      maxAttempts: 5,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!delRl.allowed) {
      return jsonResponse({ ok: false, error: 'Too many account deletion attempts. Please wait.' }, 429, cors, {
        'Retry-After': String(delRl.retryAfterSec),
        'Cache-Control': 'no-store',
      });
    }
    const body = await readJsonBody<{ confirmText?: string }>(request);
    if (String(body?.confirmText || '').trim().toUpperCase() !== 'DELETE') {
      return jsonResponse(
        { ok: false, error: 'Please pass confirmText: "DELETE" to permanently erase your account.' },
        400,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const res = await permanentlyDeleteUserAccount(env, session.sub, session.email);
    return jsonResponse(res, res.ok ? 200 : 500, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/auth/account/delete-by-credentials' && request.method === 'POST') {
    const ipHash = await getHashedClientIp(request);
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `auth:delcred:${ipHash}`,
      maxAttempts: 6,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
      failClosed: true,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Too many account deletion attempts. Please wait and try again.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
        'Cache-Control': 'no-store',
      });
    }
    const body = await readJsonBody<{ email?: string; password?: string; confirmText?: string }>(request);
    if (String(body?.confirmText || '').trim().toUpperCase() !== 'DELETE') {
      return jsonResponse({ ok: false, error: 'Type DELETE to confirm permanent account deletion.' }, 400, cors, {
        'Cache-Control': 'no-store',
      });
    }
    const res = await deleteAccountByEmailAndPassword(
      env,
      String(body?.email || ''),
      String(body?.password || ''),
    );
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }

  // 9c. Public Multi-Broker BYO Direct Connect Vault (Dhan, Upstox, FYERS, Zerodha, Groww, Samco, 5paisa, Sahi, Angel One, Motilal Oswal)
  if (pathname === '/api/brokers/catalog' && request.method === 'GET') {
    return jsonResponse(
      { ok: true, brokers: INDIAN_BROKER_CATALOG },
      200,
      cors,
      { 'Cache-Control': 'public, max-age=3600' },
    );
  }
  if (pathname === '/api/brokers/requests' && request.method === 'GET') {
    const limitParam = Number(url.searchParams.get('limit') || '25');
    const requests = await listTopBrokerRequests(env, limitParam);
    return jsonResponse(
      { ok: true, requests },
      200,
      cors,
      { 'Cache-Control': 'public, max-age=30' },
    );
  }
  if (pathname === '/api/brokers/request' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    const voterKey = session
      ? `user:${session.sub}`
      : `ip:${await getHashedClientIp(request)}`;
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `broker:request:${voterKey}`,
      maxAttempts: 12,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse(
        { ok: false, error: 'Too many broker requests. Please wait a few minutes.' },
        429,
        cors,
        { 'Retry-After': String(rl.retryAfterSec) },
      );
    }
    const body = await readJsonBody<{ brokerName?: string; platform?: string }>(request);
    const res = await submitBrokerIntegrationRequest(
      env,
      voterKey,
      String(body?.brokerName || ''),
      body?.platform,
    );
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/brokers/oauth-callback' && request.method === 'GET') {
    const brokerParam = url.searchParams.get('broker') || '';
    return new Response(renderBrokerOAuthCallbackHtml(brokerParam, url.searchParams), {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        ...SECURITY_RESPONSE_HEADERS,
      },
    });
  }
  if (pathname === '/api/brokers/connections' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const connections = await listUserBrokerConnections(env, session.sub);
    return jsonResponse({ ok: true, connections }, 200, cors);
  }
  if (pathname === '/api/brokers/oauth-url' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const body = await readJsonBody<{
      brokerId?: string;
      apiKey?: string;
      appId?: string;
      redirectUri?: string;
    }>(request);
    const brokerId = String(body?.brokerId || '').trim().toLowerCase();
    if (!isValidIndianBrokerId(brokerId)) {
      return jsonResponse({ ok: false, error: 'Unsupported Indian broker.' }, 400, cors);
    }
    const built = buildBrokerDirectLoginUrl(
      brokerId,
      { apiKey: body?.apiKey, appId: body?.appId, redirectUri: body?.redirectUri },
      url.origin,
    );
    return jsonResponse(built, built.ok ? 200 : 400, cors);
  }
  if (pathname === '/api/brokers/connect' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `brokers:connect:${session.sub}`,
      maxAttempts: 8,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Too many broker connection attempts. Please wait.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
      });
    }
    const brokerIntegrity = await verifyPlayIntegrityRequest(
      request,
      env,
      session.sub,
      getJwtSecret(env),
      fetchFn,
      Date.now(),
      '/api/brokers/connect',
    );
    if (!brokerIntegrity.ok) {
      return jsonResponse(
        { ok: false, error: brokerIntegrity.error || 'Device integrity check failed.' },
        brokerIntegrity.status || 403,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const body = await readJsonBody<{
      brokerId?: string;
      mode?: 'oauth' | 'manual';
      authCodeOrUrl?: string;
      redirectUri?: string;
      credentials?: Record<string, string | undefined>;
    }>(request);
    const res = await connectUserBroker(
      env,
      session.sub,
      {
        brokerId: String(body?.brokerId || ''),
        mode: body?.mode,
        authCodeOrUrl: body?.authCodeOrUrl,
        redirectUri: body?.redirectUri,
        credentials: body?.credentials,
      },
      url.origin,
      fetchFn,
    );
    if (res.body.ok) {
      await appendSecurityAuditEvent(env, {
        userId: session.sub,
        eventType: 'BROKER_CONNECTED',
        severity: 'info',
        summary: `Connected Indian broker vault (${String(body?.brokerId || 'broker').toUpperCase()})`,
        metadata: { brokerId: String(body?.brokerId || '') },
        ipHash: await getHashedClientIp(request),
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      });
    }
    return jsonResponse(res.body, res.status, cors);
  }
  if (pathname === '/api/brokers/set-primary' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const body = await readJsonBody<{ brokerId?: string }>(request);
    const res = await setPrimaryUserBroker(env, session.sub, String(body?.brokerId || ''));
    return jsonResponse(res.body, res.status, cors);
  }
  if (pathname === '/api/brokers/disconnect' && request.method === 'DELETE') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const brokerId = url.searchParams.get('brokerId') || '';
    const res = await disconnectUserBroker(env, session.sub, brokerId);
    if (res.body.ok) {
      await appendSecurityAuditEvent(env, {
        userId: session.sub,
        eventType: 'BROKER_DISCONNECTED',
        severity: 'warn',
        summary: `Disconnected & erased Indian broker vault (${brokerId.toUpperCase()})`,
        metadata: { brokerId },
        ipHash: await getHashedClientIp(request),
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      });
    }
    return jsonResponse(res.body, res.status, cors);
  }

  // 9c-ii. Live Order Execution, Modify, Cancel, Order Book & Positions for Top Indian Brokers (Dhan, Zerodha, Upstox)
  if (pathname === '/api/brokers/order' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `brokers:order:${session.sub}`,
      maxAttempts: 15,
      windowMs: 60 * 1000,
      blockMs: 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, code: 'RATE_LIMITED', error: 'Order rate limit reached. Please wait.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
      });
    }
    const integrity = await verifyPlayIntegrityRequest(
      request,
      env,
      session.sub,
      getJwtSecret(env),
      fetchFn,
      Date.now(),
      '/api/brokers/order',
    );
    if (!integrity.ok) {
      return jsonResponse(
        { ok: false, error: integrity.error || 'Device integrity check failed.' },
        integrity.status || 403,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const body = await readJsonBody<{
      brokerId?: string;
      symbol?: string;
      side?: 'BUY' | 'SELL';
      orderType?: 'MARKET' | 'LIMIT' | 'STOP';
      qty?: number;
      price?: number;
      triggerPrice?: number;
      product?: 'INTRADAY' | 'DELIVERY' | 'MARGIN';
      exchange?: 'NSE' | 'BSE' | 'NFO' | 'MCX';
      securityId?: string | number;
      instrumentToken?: string;
      clientOrderId?: string;
    }>(request);
    const res = await placeIndianBrokerOrder(
      env,
      session.sub,
      {
        brokerId: String(body?.brokerId || ''),
        symbol: String(body?.symbol || ''),
        side: body?.side === 'SELL' ? 'SELL' : 'BUY',
        orderType: body?.orderType === 'LIMIT' ? 'LIMIT' : body?.orderType === 'STOP' ? 'STOP' : 'MARKET',
        qty: Number(body?.qty ?? 0),
        price: body?.price,
        triggerPrice: body?.triggerPrice,
        product: body?.product,
        exchange: body?.exchange,
        securityId: body?.securityId,
        instrumentToken: body?.instrumentToken,
        clientOrderId: body?.clientOrderId,
      },
      fetchFn,
    );
    if (res.body.ok) {
      await appendSecurityAuditEvent(env, {
        userId: session.sub,
        eventType: 'INDIAN_BROKER_ORDER_PLACED',
        severity: 'info',
        summary: `Placed live order via ${String(body?.brokerId || '').toUpperCase()} (${String(body?.side || 'BUY')} ${String(body?.qty || 0)} ${String(body?.symbol || '')})`,
        metadata: { brokerId: String(body?.brokerId || ''), orderId: String(res.body.orderId || '') },
        ipHash: await getHashedClientIp(request),
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      });
    }
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/brokers/order' && request.method === 'PUT') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `brokers:order:${session.sub}`,
      maxAttempts: 20,
      windowMs: 60 * 1000,
      blockMs: 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, code: 'RATE_LIMITED', error: 'Modify rate limit reached. Please wait.' }, 429, cors);
    }
    const body = await readJsonBody<{
      brokerId?: string;
      orderId?: string;
      qty?: number;
      price?: number;
      triggerPrice?: number;
      orderType?: 'MARKET' | 'LIMIT' | 'STOP';
    }>(request);
    const res = await modifyIndianBrokerOrder(
      env,
      session.sub,
      {
        brokerId: String(body?.brokerId || ''),
        orderId: String(body?.orderId || ''),
        qty: body?.qty,
        price: body?.price,
        triggerPrice: body?.triggerPrice,
        orderType: body?.orderType,
      },
      fetchFn,
    );
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/brokers/order' && request.method === 'DELETE') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const brokerId = url.searchParams.get('brokerId') || '';
    const orderId = url.searchParams.get('orderId') || '';
    const res = await cancelIndianBrokerOrder(env, session.sub, brokerId, orderId, fetchFn);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/brokers/orders' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, orders: [], error: 'Unauthorized' }, 401, cors);
    }
    const brokerId = url.searchParams.get('brokerId') || '';
    const res = await fetchIndianBrokerOrders(env, session.sub, brokerId, fetchFn);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/brokers/positions' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, positions: [], error: 'Unauthorized' }, 401, cors);
    }
    const brokerId = url.searchParams.get('brokerId') || '';
    const res = await fetchIndianBrokerPositions(env, session.sub, brokerId, fetchFn);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }

  // 9c-iii. Delta Exchange India v2 Live Crypto Futures & Options API (Encrypted Per-User Vault + HMAC-SHA256)
  if (pathname === '/api/delta/status' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const status = await getDeltaLiveStatus(env, session.sub);
    return jsonResponse({ ok: true, status }, 200, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/delta/connect' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `delta:connect:${session.sub}`,
      maxAttempts: 8,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Too many Delta connect attempts. Please wait.' }, 429, cors);
    }
    const integrity = await verifyPlayIntegrityRequest(
      request,
      env,
      session.sub,
      getJwtSecret(env),
      fetchFn,
      Date.now(),
      '/api/delta/connect',
    );
    if (!integrity.ok) {
      return jsonResponse({ ok: false, error: integrity.error || 'Device integrity check failed.' }, integrity.status || 403, cors);
    }
    const body = await readJsonBody<{
      apiKey?: string;
      apiSecret?: string;
      environment?: 'india' | 'global';
      defaultLeverage?: number;
    }>(request);
    const res = await connectDeltaLiveApi(
      env,
      session.sub,
      {
        apiKey: String(body?.apiKey || ''),
        apiSecret: String(body?.apiSecret || ''),
        environment: body?.environment,
        defaultLeverage: body?.defaultLeverage,
      },
      fetchFn,
    );
    if (res.body.ok) {
      await appendSecurityAuditEvent(env, {
        userId: session.sub,
        eventType: 'DELTA_CONNECTED',
        severity: 'info',
        summary: `Connected Delta Exchange (${body?.environment === 'global' ? 'Global' : 'India'}) API vault`,
        ipHash: await getHashedClientIp(request),
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      });
    }
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/delta/disconnect' && request.method === 'DELETE') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const res = await disconnectDeltaLiveApi(env, session.sub);
    if (res.body.ok) {
      await appendSecurityAuditEvent(env, {
        userId: session.sub,
        eventType: 'DELTA_DISCONNECTED',
        severity: 'warn',
        summary: 'Disconnected & wiped Delta Exchange API vault',
        ipHash: await getHashedClientIp(request),
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      });
    }
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/delta/balances' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, balances: [], error: 'Unauthorized' }, 401, cors);
    }
    const res = await fetchDeltaWalletBalances(env, session.sub, fetchFn);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/delta/orders' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, orders: [], error: 'Unauthorized' }, 401, cors);
    }
    const res = await fetchDeltaOpenOrders(env, session.sub, fetchFn);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/delta/positions' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, positions: [], error: 'Unauthorized' }, 401, cors);
    }
    const res = await fetchDeltaPositions(env, session.sub, fetchFn);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/delta/order' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `delta:order:${session.sub}`,
      maxAttempts: 15,
      windowMs: 60 * 1000,
      blockMs: 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, code: 'RATE_LIMITED', error: 'Delta order rate limit reached.' }, 429, cors);
    }
    const integrity = await verifyPlayIntegrityRequest(
      request,
      env,
      session.sub,
      getJwtSecret(env),
      fetchFn,
      Date.now(),
      '/api/delta/order',
    );
    if (!integrity.ok) {
      return jsonResponse({ ok: false, error: integrity.error || 'Device integrity check failed.' }, integrity.status || 403, cors);
    }
    const body = await readJsonBody<{
      symbol?: string;
      productId?: number;
      side?: 'BUY' | 'SELL';
      orderType?: 'MARKET' | 'LIMIT' | 'STOP';
      size?: number;
      limitPrice?: number;
      stopPrice?: number;
      stopLoss?: number;
      takeProfit?: number;
      reduceOnly?: boolean;
      clientOrderId?: string;
    }>(request);
    const res = await placeDeltaOrder(
      env,
      session.sub,
      {
        symbol: String(body?.symbol || ''),
        productId: body?.productId,
        side: body?.side === 'SELL' ? 'SELL' : 'BUY',
        orderType: body?.orderType === 'LIMIT' ? 'LIMIT' : body?.orderType === 'STOP' ? 'STOP' : 'MARKET',
        size: Number(body?.size ?? 0),
        limitPrice: body?.limitPrice,
        stopPrice: body?.stopPrice,
        stopLoss: body?.stopLoss,
        takeProfit: body?.takeProfit,
        reduceOnly: body?.reduceOnly,
        clientOrderId: body?.clientOrderId,
      },
      fetchFn,
    );
    if (res.body.ok) {
      await appendSecurityAuditEvent(env, {
        userId: session.sub,
        eventType: 'DELTA_ORDER_PLACED',
        severity: 'info',
        summary: `Placed Delta Exchange order (${String(body?.side || 'BUY')} ${String(body?.size || 0)} ${String(body?.symbol || '')})`,
        metadata: { orderId: String(res.body.orderId || '') },
        ipHash: await getHashedClientIp(request),
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      });
    }
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/delta/order' && request.method === 'PUT') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const body = await readJsonBody<{
      orderId?: string;
      productId?: number;
      size?: number;
      limitPrice?: number;
      stopPrice?: number;
    }>(request);
    const res = await modifyDeltaOrder(
      env,
      session.sub,
      {
        orderId: String(body?.orderId || ''),
        productId: Number(body?.productId ?? 0),
        size: body?.size,
        limitPrice: body?.limitPrice,
        stopPrice: body?.stopPrice,
      },
      fetchFn,
    );
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/delta/order' && request.method === 'DELETE') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const orderId = url.searchParams.get('orderId') || '';
    const productId = url.searchParams.get('productId') || '';
    const res = await cancelDeltaOrder(env, session.sub, orderId, productId, fetchFn);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }

  // 9c. CoinDCX Live Trading API (Encrypted Per-User Vault + HMAC-SHA256 Spot & Futures Execution)
  if (pathname === '/api/coindcx/status' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const status = await getCoinDcxLiveStatus(env, session.sub);
    return jsonResponse({ ok: true, status }, 200, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/coindcx/connect' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `coindcx:connect:${session.sub}`,
      maxAttempts: 6,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse(
        { ok: false, error: 'Too many CoinDCX connection attempts. Please wait before trying again.' },
        429,
        cors,
        { 'Cache-Control': 'no-store', 'Retry-After': String(rl.retryAfterSec) },
      );
    }
    const integrityCheck = await verifyPlayIntegrityRequest(
      request,
      env,
      session.sub,
      getJwtSecret(env),
      fetchFn,
      Date.now(),
      '/api/coindcx/connect',
    );
    if (!integrityCheck.ok) {
      return jsonResponse(
        { ok: false, error: integrityCheck.error || 'Device integrity check failed.' },
        integrityCheck.status || 403,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const body = await readJsonBody<{
      apiKey?: string;
      apiSecret?: string;
      defaultMarginCurrency?: string;
      defaultLeverage?: number;
      defaultMarginMode?: string;
      withdrawDisabledConfirmed?: boolean;
    }>(request);
    if (!body) {
      return jsonResponse({ ok: false, error: 'Invalid JSON request body.' }, 400, cors, { 'Cache-Control': 'no-store' });
    }
    const res = await connectCoinDcxLiveAccount(env, session.sub, body, fetchFn);
    if (res.body.ok) {
      await appendSecurityAuditEvent(env, {
        userId: session.sub,
        eventType: 'COINDCX_CONNECTED',
        severity: 'warn',
        summary: `CoinDCX Live API linked (${res.body.status?.maskedKey || 'verified'}; Withdraw-OFF attested: ${body.withdrawDisabledConfirmed ? 'YES' : 'NO'})`,
        metadata: {
          maskedKey: res.body.status?.maskedKey || null,
          withdrawOffAttested: Boolean(body.withdrawDisabledConfirmed),
        },
        ipHash: await getHashedClientIp(request),
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      });
    }
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/coindcx/preferences' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `coindcx:prefs:${session.sub}`,
      maxAttempts: 20,
      windowMs: 60 * 1000,
      blockMs: 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse(
        { ok: false, error: 'Too many preference updates. Please pause briefly.' },
        429,
        cors,
        { 'Cache-Control': 'no-store', 'Retry-After': String(rl.retryAfterSec) },
      );
    }
    const integrityCheck = await verifyPlayIntegrityRequest(
      request,
      env,
      session.sub,
      getJwtSecret(env),
      fetchFn,
      Date.now(),
      '/api/coindcx/preferences',
    );
    if (!integrityCheck.ok) {
      return jsonResponse(
        { ok: false, error: integrityCheck.error || 'Device integrity check failed.' },
        integrityCheck.status || 403,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const body = await readJsonBody<{
      defaultMarginCurrency?: string;
      defaultLeverage?: number;
      defaultMarginMode?: string;
    }>(request);
    if (!body || typeof body !== 'object') {
      return jsonResponse({ ok: false, error: 'Invalid JSON request body.' }, 400, cors, { 'Cache-Control': 'no-store' });
    }
    const res = await updateCoinDcxLivePreferences(env, session.sub, body);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/coindcx/instrument' && request.method === 'GET') {
    // Public CoinDCX exchange contract metadata (leverage tiers, tick/step, FX) — safe to serve for both Live & Paper Futures
    const marketType: CoinDcxMarketType =
      (url.searchParams.get('marketType') || 'FUTURES').toUpperCase() === 'SPOT' ? 'SPOT' : 'FUTURES';
    const symbol = (url.searchParams.get('symbol') || '').trim();
    const pair = (url.searchParams.get('pair') || '').trim() || undefined;
    if (!symbol && !pair) {
      return jsonResponse({ ok: false, error: 'symbol or pair query parameter is required.' }, 400, cors, {
        'Cache-Control': 'no-store',
      });
    }
    const marginCurrency: CoinDcxMarginCurrency =
      (url.searchParams.get('marginCurrency') || 'INR').toUpperCase() === 'USDT' ? 'USDT' : 'INR';
    const spec = await fetchCoinDcxInstrumentSpec({ marketType, symbol, pair, marginCurrency }, fetchFn);
    return jsonResponse(
      { ok: true, spec },
      200,
      cors,
      { 'Cache-Control': spec.source === 'COINDCX_LIVE_SPEC' ? 'public, max-age=20' : 'no-store' },
    );
  }
  if (pathname === '/api/coindcx/disconnect' && request.method === 'DELETE') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `coindcx:disconnect:${session.sub}`,
      maxAttempts: 10,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse(
        { ok: false, error: 'Too many disconnect requests. Please wait briefly.' },
        429,
        cors,
        { 'Cache-Control': 'no-store', 'Retry-After': String(rl.retryAfterSec) },
      );
    }
    const res = await disconnectCoinDcxLiveAccount(env, session.sub);
    if (res.body.ok) {
      await appendSecurityAuditEvent(env, {
        userId: session.sub,
        eventType: 'COINDCX_DISCONNECTED',
        severity: 'warn',
        summary: 'CoinDCX Live API credentials permanently erased',
        ipHash: await getHashedClientIp(request),
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      });
    }
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/coindcx/account' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const spotMarket = url.searchParams.get('spotMarket') || undefined;
    const res = await fetchCoinDcxLiveAccount(env, session.sub, customFetchFn, { spotMarket });
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/coindcx/order' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `coindcx:order:${session.sub}`,
      maxAttempts: 25,
      windowMs: 60 * 1000,
      blockMs: 60 * 1000,
      failClosed: true,
    });
    if (!rl.allowed) {
      return jsonResponse(
        {
          ok: false,
          error: rl.unavailable
            ? 'Order rate-limiter temporarily unavailable. Please retry in a moment.'
            : 'Order rate limit reached. Please pause briefly before sending more orders.',
        },
        rl.unavailable ? 503 : 429,
        cors,
        { 'Cache-Control': 'no-store', 'Retry-After': String(rl.retryAfterSec) },
      );
    }
    const integrityCheck = await verifyPlayIntegrityRequest(
      request,
      env,
      session.sub,
      getJwtSecret(env),
      fetchFn,
      Date.now(),
      '/api/coindcx/order',
    );
    if (!integrityCheck.ok) {
      return jsonResponse(
        { ok: false, error: integrityCheck.error || 'Device integrity check failed.' },
        integrityCheck.status || 403,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const body = await readJsonBody<{
      marketType?: CoinDcxMarketType;
      symbol?: string;
      pair?: string;
      side?: 'BUY' | 'SELL';
      orderType?: 'MARKET' | 'LIMIT';
      quantity?: number;
      price?: number;
      leverage?: number;
      marginCurrency?: CoinDcxMarginCurrency;
      marginMode?: CoinDcxMarginMode;
      slPrice?: number | string | null;
      tpPrice?: number | string | null;
      clientOrderId?: string;
    }>(request);
    if (!body) {
      return jsonResponse({ ok: false, error: 'Invalid JSON request body.' }, 400, cors, { 'Cache-Control': 'no-store' });
    }
    const rawMkt = String(body.marketType ?? '').trim().toUpperCase();
    const rawSide = String(body.side ?? '').trim().toUpperCase();
    const rawOrderType = String(body.orderType ?? '').trim().toUpperCase();
    if (rawMkt !== 'SPOT' && rawMkt !== 'FUTURES') {
      return jsonResponse({ ok: false, error: 'Invalid marketType: must be SPOT or FUTURES.' }, 400, cors, { 'Cache-Control': 'no-store' });
    }
    if (rawSide !== 'BUY' && rawSide !== 'SELL') {
      return jsonResponse({ ok: false, error: 'Invalid side: must be BUY or SELL.' }, 400, cors, { 'Cache-Control': 'no-store' });
    }
    if (rawOrderType !== 'MARKET' && rawOrderType !== 'LIMIT') {
      return jsonResponse({ ok: false, error: 'Invalid orderType: must be MARKET or LIMIT.' }, 400, cors, { 'Cache-Control': 'no-store' });
    }
    let validatedMarginCcy: CoinDcxMarginCurrency | undefined;
    if (body.marginCurrency !== undefined && body.marginCurrency !== null && String(body.marginCurrency).trim() !== '') {
      const ccyUp = String(body.marginCurrency).trim().toUpperCase();
      if (ccyUp !== 'INR' && ccyUp !== 'USDT') {
        return jsonResponse({ ok: false, error: 'Invalid marginCurrency: must be INR or USDT.' }, 400, cors, { 'Cache-Control': 'no-store' });
      }
      validatedMarginCcy = ccyUp;
    }
    let validatedMarginMode: CoinDcxMarginMode | undefined;
    if (body.marginMode !== undefined && body.marginMode !== null && String(body.marginMode).trim() !== '') {
      const mmLow = String(body.marginMode).trim().toLowerCase();
      if (mmLow !== 'isolated' && mmLow !== 'crossed' && mmLow !== 'cross') {
        return jsonResponse({ ok: false, error: 'Invalid marginMode: must be isolated or crossed.' }, 400, cors, { 'Cache-Control': 'no-store' });
      }
      validatedMarginMode = mmLow === 'isolated' ? 'isolated' : 'crossed';
    }
    let parsedSl: number | null = null;
    if (body.slPrice !== undefined && body.slPrice !== null && String(body.slPrice).trim() !== '') {
      const n = Number(body.slPrice);
      if (!Number.isFinite(n) || n <= 0) {
        return jsonResponse({ ok: false, error: 'Invalid slPrice: must be a positive number.' }, 400, cors, { 'Cache-Control': 'no-store' });
      }
      parsedSl = n;
    }
    let parsedTp: number | null = null;
    if (body.tpPrice !== undefined && body.tpPrice !== null && String(body.tpPrice).trim() !== '') {
      const n = Number(body.tpPrice);
      if (!Number.isFinite(n) || n <= 0) {
        return jsonResponse({ ok: false, error: 'Invalid tpPrice: must be a positive number.' }, 400, cors, { 'Cache-Control': 'no-store' });
      }
      parsedTp = n;
    }
    const res = await placeCoinDcxLiveOrder(
      env,
      session.sub,
      {
        marketType: rawMkt,
        symbol: String(body.symbol || ''),
        pair: body.pair,
        side: rawSide,
        orderType: rawOrderType,
        quantity: Number(body.quantity ?? 0),
        price: body.price !== undefined ? Number(body.price) : undefined,
        leverage: body.leverage !== undefined ? Number(body.leverage) : undefined,
        marginCurrency: validatedMarginCcy,
        marginMode: validatedMarginMode,
        slPrice: parsedSl,
        tpPrice: parsedTp,
        clientOrderId: body.clientOrderId,
      },
      fetchFn,
      {
        ipHash: await getHashedClientIp(request),
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      },
    );
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/coindcx/position/exit' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    // Separate higher-burst risk-reducing bucket so emergency exits are never blocked by order bursts
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `coindcx:risk_reduce:${session.sub}`,
      maxAttempts: 60,
      windowMs: 60 * 1000,
      blockMs: 30 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse(
        { ok: false, error: 'Position exit rate limit reached. Please pause briefly.' },
        429,
        cors,
        { 'Cache-Control': 'no-store', 'Retry-After': String(rl.retryAfterSec) },
      );
    }
    const body = await readJsonBody<{ positionId?: string }>(request);
    const res = await exitCoinDcxFuturesPosition(env, session.sub, String(body?.positionId || ''), fetchFn);
    if (res.body.ok) {
      await appendSecurityAuditEvent(env, {
        userId: session.sub,
        eventType: 'COINDCX_POSITION_EXIT',
        severity: 'info',
        summary: `Exited CoinDCX Futures position (${String(body?.positionId || '').slice(0, 12)})`,
        metadata: { positionId: String(body?.positionId || '') },
        ipHash: await getHashedClientIp(request),
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      });
    }
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/coindcx/position/tpsl' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `coindcx:risk_reduce:${session.sub}`,
      maxAttempts: 60,
      windowMs: 60 * 1000,
      blockMs: 30 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse(
        { ok: false, error: 'TP/SL rate limit reached. Please pause briefly.' },
        429,
        cors,
        { 'Cache-Control': 'no-store', 'Retry-After': String(rl.retryAfterSec) },
      );
    }
    const tpSlIntegrity = await verifyPlayIntegrityRequest(
      request,
      env,
      session.sub,
      getJwtSecret(env),
      fetchFn,
      Date.now(),
      '/api/coindcx/position/tpsl',
    );
    if (!tpSlIntegrity.ok) {
      return jsonResponse(
        { ok: false, error: tpSlIntegrity.error || 'Device integrity check failed.' },
        tpSlIntegrity.status || 403,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const body = await readJsonBody<{
      positionId?: string;
      pair?: string;
      slPrice?: number | string | null;
      tpPrice?: number | string | null;
    }>(request);
    if (!body) {
      return jsonResponse({ ok: false, error: 'Invalid JSON request body.' }, 400, cors, { 'Cache-Control': 'no-store' });
    }
    let parsedSl: number | null = null;
    if (body.slPrice !== undefined && body.slPrice !== null && String(body.slPrice).trim() !== '') {
      const n = Number(body.slPrice);
      if (!Number.isFinite(n) || n <= 0) {
        return jsonResponse({ ok: false, error: 'Invalid slPrice: must be a positive number.' }, 400, cors, { 'Cache-Control': 'no-store' });
      }
      parsedSl = n;
    }
    let parsedTp: number | null = null;
    if (body.tpPrice !== undefined && body.tpPrice !== null && String(body.tpPrice).trim() !== '') {
      const n = Number(body.tpPrice);
      if (!Number.isFinite(n) || n <= 0) {
        return jsonResponse({ ok: false, error: 'Invalid tpPrice: must be a positive number.' }, 400, cors, { 'Cache-Control': 'no-store' });
      }
      parsedTp = n;
    }
    const res = await setCoinDcxFuturesPositionTpSl(
      env,
      session.sub,
      {
        positionId: String(body.positionId || ''),
        pair: typeof body.pair === 'string' ? body.pair : undefined,
        slPrice: parsedSl,
        tpPrice: parsedTp,
      },
      fetchFn,
    );
    if (res.body.ok) {
      await appendSecurityAuditEvent(env, {
        userId: session.sub,
        eventType: 'COINDCX_TPSL_UPDATED',
        severity: 'info',
        summary: `Updated CoinDCX TP/SL on ${body.pair || body.positionId} (SL: ${parsedSl ?? '—'}, TP: ${parsedTp ?? '—'})`,
        metadata: { positionId: String(body.positionId || ''), pair: body.pair || null, slPrice: parsedSl, tpPrice: parsedTp },
        ipHash: await getHashedClientIp(request),
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      });
    }
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/coindcx/order/cancel' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `coindcx:risk_reduce:${session.sub}`,
      maxAttempts: 60,
      windowMs: 60 * 1000,
      blockMs: 30 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse(
        { ok: false, error: 'Order cancel rate limit reached. Please pause briefly.' },
        429,
        cors,
        { 'Cache-Control': 'no-store', 'Retry-After': String(rl.retryAfterSec) },
      );
    }
    const cancelIntegrity = await verifyPlayIntegrityRequest(
      request,
      env,
      session.sub,
      getJwtSecret(env),
      fetchFn,
      Date.now(),
      '/api/coindcx/order/cancel',
    );
    if (!cancelIntegrity.ok) {
      return jsonResponse(
        { ok: false, error: cancelIntegrity.error || 'Device integrity check failed.' },
        cancelIntegrity.status || 403,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const body = await readJsonBody<{ orderId?: string; marketType?: CoinDcxMarketType }>(request);
    const cancelMktRaw = String(body?.marketType ?? 'FUTURES').trim().toUpperCase();
    if (cancelMktRaw !== 'SPOT' && cancelMktRaw !== 'FUTURES') {
      return jsonResponse({ ok: false, error: 'Invalid marketType: must be SPOT or FUTURES.' }, 400, cors, { 'Cache-Control': 'no-store' });
    }
    const res = await cancelCoinDcxLiveOrder(
      env,
      session.sub,
      { orderId: String(body?.orderId || ''), marketType: cancelMktRaw },
      fetchFn,
    );
    if (res.body.ok) {
      await appendSecurityAuditEvent(env, {
        userId: session.sub,
        eventType: 'COINDCX_ORDER_CANCELLED',
        severity: 'info',
        summary: `Cancelled CoinDCX ${cancelMktRaw} order (${String(body?.orderId || '').slice(0, 12)})`,
        metadata: { orderId: String(body?.orderId || ''), marketType: cancelMktRaw },
        ipHash: await getHashedClientIp(request),
        deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
      });
    }
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }

  // 9d. Tier 2 Security: Single-Use Play Integrity Challenge Nonce
  if (pathname === '/api/security/integrity/nonce' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const ipHash = await getHashedClientIp(request);
    const [userRl, ipRl] = await Promise.all([
      checkSlidingWindowRateLimit(env, {
        bucketKey: `security:integrity_nonce:u:${session.sub}`,
        maxAttempts: 15,
        windowMs: 60 * 1000,
        blockMs: 60 * 1000,
        failClosed: true,
      }),
      checkSlidingWindowRateLimit(env, {
        bucketKey: `security:integrity_nonce:ip:${ipHash}`,
        maxAttempts: 30,
        windowMs: 60 * 1000,
        blockMs: 60 * 1000,
        failClosed: true,
      }),
    ]);
    if (!userRl.allowed || !ipRl.allowed) {
      const unavailable = Boolean(userRl.unavailable || ipRl.unavailable);
      return jsonResponse(
        {
          ok: false,
          error: unavailable
            ? 'Integrity challenge service temporarily unavailable.'
            : 'Too many integrity challenge requests. Please wait briefly.',
        },
        unavailable ? 503 : 429,
        cors,
        {
          'Cache-Control': 'no-store',
          'Retry-After': String(Math.max(userRl.retryAfterSec, ipRl.retryAfterSec, 1)),
        },
      );
    }
    const body = await readJsonBody<{ purpose?: string }>(request).catch(() => null);
    try {
      const challenge = await issueIntegrityChallengeNonce(
        env,
        session.sub,
        getJwtSecret(env),
        Date.now(),
        body?.purpose || 'any',
      );
      return jsonResponse(
        {
          ok: true,
          nonce: challenge.nonce,
          expiresAtMs: challenge.expiresAtMs,
          purpose: challenge.purpose,
          playIntegrityEnabled: String(env.PLAY_INTEGRITY_ENABLED || '').trim().toLowerCase() === 'true',
          cloudProjectNumber: (env.PLAY_INTEGRITY_CLOUD_PROJECT_NUMBER || '').trim() || null,
        },
        200,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    } catch {
      return jsonResponse(
        { ok: false, error: 'Integrity challenge service temporarily unavailable.' },
        503,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
  }

  // 9e. Tier 3 Security: Per-User Trading Risk Caps, Kill Switch & Immutable Audit Log
  if (pathname === '/api/security/risk-caps' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    try {
      const caps = await getUserTradingRiskCaps(env, session.sub);
      return jsonResponse({ ok: true, caps }, 200, cors, { 'Cache-Control': 'no-store' });
    } catch {
      return jsonResponse(
        { ok: false, error: 'Trading risk controls are temporarily unavailable. Please retry.' },
        503,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
  }
  if (pathname === '/api/security/risk-caps' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `security:risk_caps:${session.sub}`,
      maxAttempts: 20,
      windowMs: 60 * 1000,
      blockMs: 60 * 1000,
      failClosed: true,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Too many risk-cap updates. Please pause briefly.' }, 429, cors, {
        'Cache-Control': 'no-store',
        'Retry-After': String(rl.retryAfterSec),
      });
    }
    const integrityCheck = await verifyPlayIntegrityRequest(
      request,
      env,
      session.sub,
      getJwtSecret(env),
      fetchFn,
      Date.now(),
      '/api/security/risk-caps',
    );
    if (!integrityCheck.ok) {
      return jsonResponse(
        { ok: false, error: integrityCheck.error || 'Device integrity check failed.' },
        integrityCheck.status || 403,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const body = await readJsonBody<UpdateRiskCapsInput>(request);
    if (!body || typeof body !== 'object') {
      return jsonResponse({ ok: false, error: 'Invalid JSON request body.' }, 400, cors, { 'Cache-Control': 'no-store' });
    }
    const out = await updateUserTradingRiskCaps(env, session.sub, body, {
      ipHash: await getHashedClientIp(request),
      deviceId: (request.headers.get('X-Device-Id') || '').trim() || null,
    });
    return jsonResponse(out.body, out.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/security/audit-log' && request.method === 'GET') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `security:audit_log:${session.sub}`,
      maxAttempts: 30,
      windowMs: 60 * 1000,
      blockMs: 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Too many audit log requests. Please pause briefly.' }, 429, cors, {
        'Cache-Control': 'no-store',
        'Retry-After': String(rl.retryAfterSec),
      });
    }
    const limit = Number(url.searchParams.get('limit') || '30');
    const audit = await listSecurityAuditEvents(env, session.sub, limit);
    return jsonResponse(audit, audit.ok ? 200 : 503, cors, { 'Cache-Control': 'no-store' });
  }

  // 10. Unified Multi-Platform Latest Release Metadata (Web + Windows Desktop + Android APK)
  // Rate-limit-proof (GitHub API -> zero-limit releases.atom + HEAD probe -> D1 monotonic snapshot)
  if (pathname === '/api/app/latest-release' && request.method === 'GET') {
    const platform = url.searchParams.get('platform');
    const resolved = await resolveLatestReleasePayload(env, fetchFn, {
      owner: 'ibsvishal16',
      repo: 'insiderview',
      platform,
    });
    let responsePayload = resolved.payload;
    if (
      resolved.status === 200 &&
      resolved.payload.ok &&
      (platform || '').trim().toLowerCase() === 'android' &&
      url.hostname.toLowerCase() === 'insiderview-cloud-sync.insiderview-app.workers.dev' &&
      resolved.payload.android?.downloadUrl?.startsWith('https://github.com/ibsvishal16/insiderview/releases/download/')
    ) {
      const tag = resolved.payload.tagName;
      const version = tag.replace(/^v/i, '').trim();
      const expectedApkName = `Insiderview-Mobile-${version}.apk`;
      if (
        /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/i.test(tag) &&
        tag.length <= 64 &&
        resolved.payload.android.fileName === expectedApkName
      ) {
        // Serve zero-redirect same-origin Worker download URLs on production Workers host so older APKs
        // (beta.40/beta.41) whose native allowlist tripped on signed CDN `%2F` query strings can
        // still self-update 1-tap cleanly, while still enforcing SHA-256 + signing-cert pins.
        responsePayload = {
          ...resolved.payload,
          android: {
            ...resolved.payload.android,
            downloadUrl: `${url.origin}/api/app/android-apk?tag=${tag}&file=${expectedApkName}`,
            sha256Url: resolved.payload.android.sha256Url
              ? `${url.origin}/api/app/android-sha256?tag=${tag}&asset=SHA256SUMS.txt`
              : null,
          },
        };
      }
    }
    const androidMeta = responsePayload.ok ? responsePayload.android : null;
    const missingSha = Boolean(androidMeta?.sha256Url && !androidMeta?.sha256);
    return jsonResponse(
      responsePayload,
      resolved.status,
      cors,
      {
        'Cache-Control':
          resolved.status === 200
            ? missingSha
              ? 'public, max-age=5, s-maxage=5'
              : 'public, max-age=30, s-maxage=30'
            : 'no-store',
      },
    );
  }

  // 10b. Zero-redirect signed Android release APK & checksum manifest relay (official tag-locked release files only)
  if ((pathname === '/api/app/android-apk' || pathname === '/api/app/android-sha256') && request.method === 'GET') {
    const tag = (url.searchParams.get('tag') || '').trim();
    if (!/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/i.test(tag) || tag.length > 64) {
      return jsonResponse({ ok: false, error: 'Invalid release tag.' }, 400, cors, { 'Cache-Control': 'no-store' });
    }
    const version = tag.replace(/^v/i, '').trim();
    const expectedApkName = `Insiderview-Mobile-${version}.apk`;
    if (pathname === '/api/app/android-apk') {
      const requestedFile = (url.searchParams.get('file') || expectedApkName).trim();
      if (requestedFile !== expectedApkName) {
        return jsonResponse({ ok: false, error: 'Invalid APK filename.' }, 400, cors, { 'Cache-Control': 'no-store' });
      }
    }
    const ipHash = await getHashedClientIp(request);
    const dlRl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `release:asset:${ipHash}`,
      maxAttempts: 40,
      windowMs: 10 * 60 * 1000,
      blockMs: 10 * 60 * 1000,
    });
    if (!dlRl.allowed) {
      return jsonResponse({ ok: false, error: 'Too many download requests. Please retry shortly.' }, 429, cors, {
        'Cache-Control': 'no-store',
      });
    }

    const assetName = pathname === '/api/app/android-apk' ? expectedApkName : 'SHA256SUMS.txt';
    const upstreamUrl = `https://github.com/ibsvishal16/insiderview/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(assetName)}`;
    const upstreamRes = await fetchTrustedGithubAssetResponse(fetchFn, upstreamUrl, 'ibsvishal16', 'insiderview', {
      accept: pathname === '/api/app/android-apk' ? 'application/vnd.android.package-archive, */*' : 'text/plain, */*',
      timeoutMs: 15_000,
    });
    if (!upstreamRes || !upstreamRes.ok) {
      return jsonResponse(
        { ok: false, error: 'Release asset unavailable.' },
        upstreamRes?.status === 404 ? 404 : 502,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }

    if (pathname === '/api/app/android-sha256') {
      const cl = Number(upstreamRes.headers.get('content-length') || 0);
      if (Number.isFinite(cl) && cl > 64 * 1024) {
        return jsonResponse({ ok: false, error: 'Checksum manifest exceeds size limit.' }, 502, cors, {
          'Cache-Control': 'no-store',
        });
      }
      const text = await upstreamRes.text();
      if (text.length > 64 * 1024) {
        return jsonResponse({ ok: false, error: 'Checksum manifest exceeds size limit.' }, 502, cors, {
          'Cache-Control': 'no-store',
        });
      }
      return new Response(text, {
        status: 200,
        headers: {
          ...cors,
          ...SECURITY_RESPONSE_HEADERS,
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'public, max-age=300, s-maxage=300',
        },
      });
    }

    const clRaw = upstreamRes.headers.get('content-length');
    const clNum = clRaw ? Number(clRaw) : 0;
    if (clNum > 80 * 1024 * 1024) {
      return jsonResponse({ ok: false, error: 'APK exceeds maximum allowed size.' }, 502, cors, {
        'Cache-Control': 'no-store',
      });
    }
    const headers: Record<string, string> = {
      ...cors,
      ...SECURITY_RESPONSE_HEADERS,
      'Content-Type': 'application/vnd.android.package-archive',
      'Content-Disposition': `attachment; filename="${expectedApkName}"`,
      'Cache-Control': 'public, max-age=300, s-maxage=300',
    };
    if (clRaw && Number.isFinite(clNum) && clNum > 0) {
      headers['Content-Length'] = clRaw;
    }
    return new Response(upstreamRes.body, {
      status: 200,
      headers,
    });
  }

  // Server-Side 30-Day Cloud Tick Archive (Whale Prints & Tick-Exact Footprint Bars)
  if (pathname === '/api/archive/whales' && request.method === 'GET') {
    const instrumentId = (url.searchParams.get('instrumentId') || '').trim();
    if (!instrumentId) {
      return jsonResponse({ ok: false, error: 'Missing instrumentId query parameter.' }, 400, cors);
    }
    const startTimeMsParam = Number(url.searchParams.get('startTimeMs') || '0');
    const endTimeMsParam = Number(url.searchParams.get('endTimeMs') || '0');
    const minNotionalParam = Number(url.searchParams.get('minNotionalValue') || '0');
    const limitParam = Number(url.searchParams.get('limit') || '200');
    const rawSide = (url.searchParams.get('side') || '').trim().toUpperCase();
    const side = rawSide === 'BUY' || rawSide === 'SELL' ? rawSide : undefined;
    const isLiveBypass =
      url.searchParams.get('live') === '1' || url.searchParams.get('live') === 'true';

    const result = await queryCloudWhaleArchive(env.DB, {
      instrumentId,
      startTimeMs: Number.isFinite(startTimeMsParam) && startTimeMsParam > 0 ? startTimeMsParam : undefined,
      endTimeMs: Number.isFinite(endTimeMsParam) && endTimeMsParam > 0 ? endTimeMsParam : undefined,
      minNotionalValue: Number.isFinite(minNotionalParam) && minNotionalParam > 0 ? minNotionalParam : undefined,
      side,
      limit: Number.isFinite(limitParam) && limitParam > 0 ? limitParam : 200,
    });

    return jsonResponse(
      { ok: true, ...result },
      200,
      cors,
      { 'Cache-Control': isLiveBypass ? 'no-store' : 'public, max-age=30' },
    );
  }

  if (pathname === '/api/archive/whales' && request.method === 'POST') {
    const claims = await authenticateRequest(request, env);
    if (!claims) {
      return jsonResponse({ ok: false, error: 'Authentication required to archive whale ticks.' }, 401, cors);
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `archive:whales:${claims.sub}`,
      maxAttempts: 30,
      windowMs: 60 * 1000,
      blockMs: 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Archive write rate limit exceeded.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
      });
    }
    const body = await readJsonBody<{ events?: unknown[] }>(request);
    if (!body || !Array.isArray(body.events)) {
      return jsonResponse({ ok: false, error: 'Expected JSON body with events array.' }, 400, cors);
    }
    const result = await upsertCloudWhaleArchive(env.DB, body.events);
    return jsonResponse({ ok: true, ...result, retentionDays: TICK_ARCHIVE_RETENTION_DAYS }, 200, cors);
  }

  if (pathname === '/api/archive/footprint' && request.method === 'GET') {
    const instrumentId = (url.searchParams.get('instrumentId') || '').trim();
    if (!instrumentId) {
      return jsonResponse({ ok: false, error: 'Missing instrumentId query parameter.' }, 400, cors);
    }
    const timeframe = (url.searchParams.get('timeframe') || '1m').trim();
    const startTimeMsParam = Number(url.searchParams.get('startTimeMs') || '0');
    const endTimeMsParam = Number(url.searchParams.get('endTimeMs') || '0');
    const limitParam = Number(url.searchParams.get('limit') || '250');
    const isLiveBypass =
      url.searchParams.get('live') === '1' || url.searchParams.get('live') === 'true';

    const result = await queryCloudFootprintArchive(env.DB, {
      instrumentId,
      timeframe,
      startTimeMs: Number.isFinite(startTimeMsParam) && startTimeMsParam > 0 ? startTimeMsParam : undefined,
      endTimeMs: Number.isFinite(endTimeMsParam) && endTimeMsParam > 0 ? endTimeMsParam : undefined,
      limit: Number.isFinite(limitParam) && limitParam > 0 ? limitParam : 250,
    });

    return jsonResponse(
      { ok: true, ...result },
      200,
      cors,
      { 'Cache-Control': isLiveBypass ? 'no-store' : 'public, max-age=30' },
    );
  }

  if (pathname === '/api/archive/footprint' && request.method === 'POST') {
    const claims = await authenticateRequest(request, env);
    if (!claims) {
      return jsonResponse({ ok: false, error: 'Authentication required to archive footprint bars.' }, 401, cors);
    }
    const rl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `archive:footprint:${claims.sub}`,
      maxAttempts: 30,
      windowMs: 60 * 1000,
      blockMs: 60 * 1000,
    });
    if (!rl.allowed) {
      return jsonResponse({ ok: false, error: 'Archive write rate limit exceeded.' }, 429, cors, {
        'Retry-After': String(rl.retryAfterSec),
      });
    }
    const body = await readJsonBody<{ bars?: unknown[] }>(request);
    if (!body || !Array.isArray(body.bars)) {
      return jsonResponse({ ok: false, error: 'Expected JSON body with bars array.' }, 400, cors);
    }
    const result = await upsertCloudFootprintArchive(env.DB, body.bars);
    return jsonResponse({ ok: true, ...result, retentionDays: TICK_ARCHIVE_RETENTION_DAYS }, 200, cors);
  }

  // =========================================================================
  // Isolated Market-Tape-Only Cloudflare Workers AI + 5-Layer Security Guard
  // =========================================================================
  if (pathname === '/api/ai/quota' && request.method === 'GET') {
    const hasBearer = Boolean(extractBearerToken(request));
    const claims = await authenticateRequest(request, env);
    if (hasBearer && !claims) {
      return jsonResponse(
        { ok: false, code: 'AUTH_TOKEN_INVALID', error: 'Session expired. Please sign in again.' },
        401,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const ipHash = await getHashedClientIp(request);
    const subjectKey = claims ? `user:${claims.sub}` : `ip:${ipHash}`;
    const quotaRl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `ai:quota:${subjectKey}`,
      maxAttempts: 60,
      windowMs: 60 * 1000,
      blockMs: 60 * 1000,
    });
    if (!quotaRl.allowed) {
      return jsonResponse(
        { ok: false, error: 'Too many quota checks. Please wait a moment.' },
        429,
        cors,
        { 'Retry-After': String(quotaRl.retryAfterSec), 'Cache-Control': 'no-store' },
      );
    }
    const dailyLimit = resolveDailyFreeAiLimit(env.AI_DAILY_FREE_LIMIT);
    const quota = await getAiQuotaStatus(env.DB, subjectKey, claims?.sub ?? null, dailyLimit);
    return jsonResponse(
      { ok: true, aiAvailable: Boolean(env.AI), quota },
      200,
      cors,
      { 'Cache-Control': 'no-store' },
    );
  }

  if (pathname === '/api/ai/tape' && request.method === 'POST') {
    const hasBearer = Boolean(extractBearerToken(request));
    const claims = await authenticateRequest(request, env);
    if (hasBearer && !claims) {
      return jsonResponse(
        { ok: false, code: 'AUTH_TOKEN_INVALID', error: 'Session expired. Please sign in again.' },
        401,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const ipHash = await getHashedClientIp(request);
    const subjectKey = claims ? `user:${claims.sub}` : `ip:${ipHash}`;
    const dailyLimit = resolveDailyFreeAiLimit(env.AI_DAILY_FREE_LIMIT);

    // Burst rate limit protection against automated spam (fail-closed on D1 errors)
    const burstRl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `ai:tape:burst:${subjectKey}`,
      maxAttempts: 12,
      windowMs: 60 * 1000,
      blockMs: 60 * 1000,
      failClosed: true,
    });
    if (!burstRl.allowed) {
      return jsonResponse(
        { ok: false, error: 'Too many AI requests. Please wait a few seconds.' },
        429,
        cors,
        { 'Retry-After': String(burstRl.retryAfterSec), 'Cache-Control': 'no-store' },
      );
    }

    // Bounded body read (24 KB max) prevents oversized payload memory DoS
    const rawBodyText = await readBoundedText(request, 24 * 1024);
    if (rawBodyText === null) {
      return jsonResponse({ ok: false, error: 'Payload too large (max 24 KB).' }, 413, cors, {
        'Cache-Control': 'no-store',
      });
    }
    type TapeReqBody = {
      message?: string;
      history?: Array<{ role: 'user' | 'assistant'; text: string }>;
      tapeSnapshot?: unknown;
      depth?: 'fast' | 'deep';
    };
    let body: TapeReqBody | null = null;
    try {
      body = JSON.parse(rawBodyText) as TapeReqBody;
    } catch {
      return jsonResponse({ ok: false, error: 'Invalid JSON body.' }, 400, cors, {
        'Cache-Control': 'no-store',
      });
    }

    const rawMessage = typeof body?.message === 'string' ? body.message.trim() : '';
    if (!rawMessage) {
      return jsonResponse({ ok: false, error: 'Missing message field.' }, 400, cors, {
        'Cache-Control': 'no-store',
      });
    }
    const safeMessage = rawMessage.slice(0, MAX_AI_MESSAGE_CHARS);

    // Layer 2: Pre-LLM Deterministic Security Firewall (checks current message, prior USER turns ONLY
    // so assistant security refusals / offline docs never poison the session, cross-turn split strings,
    // AND all raw tapeSnapshot text fields; 0 AI neurons & 0 quota consumed!)
    const recentHistoryTexts = Array.isArray(body?.history)
      ? body.history
          .slice(-6)
          .filter((h) => h && h.role === 'user' && typeof h.text === 'string')
          .slice(-4)
          .map((h) => h.text)
          .filter(Boolean)
      : [];
    const fw = inspectSecurityFirewall(safeMessage);
    const historyAttack = !fw.blocked
      ? recentHistoryTexts.map((t) => inspectSecurityFirewall(t)).find((r) => r.blocked)
      : undefined;
    const crossTurnAttack =
      !fw.blocked && !historyAttack?.blocked && recentHistoryTexts.length > 0
        ? inspectSecurityFirewall(`${recentHistoryTexts.join(' ')} ${safeMessage}`)
        : undefined;
    const tapeAttack =
      !fw.blocked && !historyAttack?.blocked && !crossTurnAttack?.blocked
        ? inspectTapeSnapshotSecurity(body?.tapeSnapshot)
        : undefined;
    const effectiveFw = fw.blocked
      ? fw
      : historyAttack?.blocked
        ? historyAttack
        : crossTurnAttack?.blocked
          ? crossTurnAttack
          : tapeAttack;
    if (effectiveFw?.blocked) {
      const quota = await getAiQuotaStatus(env.DB, subjectKey, claims?.sub ?? null, dailyLimit);
      return jsonResponse(
        {
          ok: true,
          blockedBySecurity: true,
          securityCategory: effectiveFw.category,
          reply: effectiveFw.refusalText || SECURITY_REFUSAL_REPLY,
          quota,
        },
        200,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }

    if (!env.AI) {
      const quota = await getAiQuotaStatus(env.DB, subjectKey, claims?.sub ?? null, dailyLimit);
      return jsonResponse(
        {
          ok: false,
          aiUnavailable: true,
          error: 'Cloudflare Workers AI binding is not configured on this edge node yet.',
          quota,
        },
        503,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }

    // Layer 5: Tamper-Proof Server-Side Daily Free Quota + Paid Wallet Credits Check
    const tapeDepth = body?.depth === 'deep' ? 'deep' : 'fast';
    const budget = await consumeAiQuotaOrCredit(
      env.DB,
      subjectKey,
      claims?.sub ?? null,
      dailyLimit,
      Date.now(),
      tapeDepth === 'deep' ? 'tape_ai_deep' : 'tape_ai_chat',
    );
    if (budget.storageError) {
      return jsonResponse(
        {
          ok: false,
          error: 'AI quota service temporarily unavailable. Please try again.',
          quota: budget.quota,
        },
        503,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    if (!budget.allowed) {
      return jsonResponse(
        {
          ok: false,
          quotaExceeded: true,
          error: `Daily free limit (${budget.quota.dailyLimit}/day) reached. Buy AI Credits or connect your Gemini API Key to continue.`,
          quota: budget.quota,
        },
        402,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }

    // Layer 1 + 3 + 4: Strictly Isolated Workers AI (ONLY sanitized 6-channel Market Tape JSON)
    let aiRes: { ok: boolean; reply: string; modelUsed: string; redacted: boolean; error?: string };
    try {
      const sanitizedTape = sanitizeMarketTapeSnapshot(body?.tapeSnapshot);
      aiRes = await runIsolatedTapeAi({
        ai: env.AI,
        message: safeMessage,
        history: Array.isArray(body?.history) ? body.history : undefined,
        tapeSnapshot: sanitizedTape,
        depth: tapeDepth,
      });
    } catch (err) {
      aiRes = {
        ok: false,
        reply: '',
        modelUsed: 'workers-ai',
        redacted: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }

    if (!aiRes.ok) {
      console.error(
        JSON.stringify({
          event: 'tape_ai_upstream_failed',
          model: aiRes.modelUsed,
          reason: aiRes.error || 'unknown',
        }),
      );
      // Automatically refund reserved free message / paid credit on upstream Workers AI failure
      await refundAiQuotaOrCredit(
        env.DB,
        subjectKey,
        claims?.sub ?? null,
        budget.consumedFrom,
        budget.quota.dayUtc,
      );
      const refundedQuota = await getAiQuotaStatus(env.DB, subjectKey, claims?.sub ?? null, dailyLimit);
      return jsonResponse(
        {
          ok: false,
          error: 'Market Tape AI is temporarily unavailable. Please try again.',
          quota: refundedQuota,
        },
        502,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }

    return jsonResponse(
      {
        ok: true,
        reply: aiRes.reply,
        modelUsed: aiRes.modelUsed,
        consumedFrom: budget.consumedFrom,
        redacted: aiRes.redacted,
        quota: budget.quota,
      },
      200,
      cors,
      { 'Cache-Control': 'no-store' },
    );
  }

  // Isolated Cloudflare Qwen 2.5 Coder 32B Strategy Synthesizer (Free quota + 5-Layer Security)
  if (pathname === '/api/ai/strategy' && request.method === 'POST') {
    const hasBearer = Boolean(extractBearerToken(request));
    const claims = await authenticateRequest(request, env);
    if (hasBearer && !claims) {
      return jsonResponse(
        { ok: false, code: 'AUTH_TOKEN_INVALID', error: 'Session expired. Please sign in again.' },
        401,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const ipHash = await getHashedClientIp(request);
    const subjectKey = claims ? `user:${claims.sub}` : `ip:${ipHash}`;
    const dailyLimit = resolveDailyFreeAiLimit(env.AI_DAILY_FREE_LIMIT);

    const burstRl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `ai:strategy:burst:${subjectKey}`,
      maxAttempts: 4,
      windowMs: 60 * 1000,
      blockMs: 60 * 1000,
      failClosed: true,
    });
    if (!burstRl.allowed) {
      return jsonResponse(
        { ok: false, error: 'Too many AI strategy requests. Please wait a few seconds.' },
        429,
        cors,
        { 'Retry-After': String(burstRl.retryAfterSec), 'Cache-Control': 'no-store' },
      );
    }

    const rawBodyText = await readBoundedText(request, 16 * 1024);
    if (rawBodyText === null) {
      return jsonResponse({ ok: false, error: 'Payload too large (max 16 KB).' }, 413, cors, {
        'Cache-Control': 'no-store',
      });
    }
    type StrategyReqBody = {
      prompt?: string;
      symbol?: string;
      timeframe?: string;
      avgAtrPct?: number;
      brokenCode?: string;
      errorHint?: string;
    };
    let body: StrategyReqBody | null = null;
    try {
      body = JSON.parse(rawBodyText) as StrategyReqBody;
    } catch {
      return jsonResponse({ ok: false, error: 'Invalid JSON body.' }, 400, cors, {
        'Cache-Control': 'no-store',
      });
    }

    const rawPrompt = typeof body?.prompt === 'string' ? body.prompt.trim() : '';
    if (!rawPrompt) {
      return jsonResponse({ ok: false, error: 'Missing prompt field.' }, 400, cors, {
        'Cache-Control': 'no-store',
      });
    }
    const safePrompt = rawPrompt.slice(0, MAX_AI_MESSAGE_CHARS);
    const brokenCode = typeof body?.brokenCode === 'string' ? body.brokenCode.slice(0, 3000) : undefined;
    const errorHint = typeof body?.errorHint === 'string' ? body.errorHint.slice(0, 350) : undefined;

    // Layer 2: Pre-LLM Security Firewall on prompt, brokenCode, errorHint AND cross-field concatenation (0 neurons, 0 quota)
    const fwPrompt = inspectSecurityFirewall(safePrompt);
    const fwCode = !fwPrompt.blocked && brokenCode ? inspectSecurityFirewall(brokenCode) : { blocked: false, category: null };
    const fwErr = !fwPrompt.blocked && !fwCode.blocked && errorHint ? inspectSecurityFirewall(errorHint) : { blocked: false, category: null };
    const fwCombined =
      !fwPrompt.blocked && !fwCode.blocked && !fwErr.blocked && (brokenCode || errorHint)
        ? inspectSecurityFirewall(`${safePrompt} ${brokenCode || ''} ${errorHint || ''}`)
        : { blocked: false, category: null };
    const effectiveFw = fwPrompt.blocked
      ? fwPrompt
      : fwCode.blocked
        ? fwCode
        : fwErr.blocked
          ? fwErr
          : fwCombined;
    if (effectiveFw.blocked) {
      const quota = await getAiQuotaStatus(env.DB, subjectKey, claims?.sub ?? null, dailyLimit);
      return jsonResponse(
        {
          ok: true,
          blockedBySecurity: true,
          securityCategory: effectiveFw.category,
          reply: effectiveFw.refusalText || SECURITY_REFUSAL_REPLY,
          quota,
        },
        200,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }

    // Domain gate: reject non-trading coding/prose abuse before consuming Neurons or quota
    if (!isValidStrategyCoderPrompt(safePrompt, brokenCode, errorHint)) {
      const quota = await getAiQuotaStatus(env.DB, subjectKey, claims?.sub ?? null, dailyLimit);
      return jsonResponse(
        {
          ok: false,
          error: 'Please describe a trading strategy or technical indicator rule (e.g. VWAP, RSI, EMA, Bollinger, Supertrend).',
          quota,
        },
        400,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }

    if (!env.AI) {
      const quota = await getAiQuotaStatus(env.DB, subjectKey, claims?.sub ?? null, dailyLimit);
      return jsonResponse(
        {
          ok: false,
          aiUnavailable: true,
          error: 'Cloudflare Workers AI binding is not configured on this edge node yet.',
          quota,
        },
        503,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }

    // Layer 5: Shared Tamper-Proof Server-Side Daily Free Quota + Paid Wallet
    const budget = await consumeAiQuotaOrCredit(
      env.DB,
      subjectKey,
      claims?.sub ?? null,
      dailyLimit,
      Date.now(),
      'strategy_coder_ai',
    );
    if (budget.storageError) {
      return jsonResponse(
        { ok: false, error: 'AI quota service temporarily unavailable.', quota: budget.quota },
        503,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    if (!budget.allowed) {
      return jsonResponse(
        {
          ok: false,
          quotaExceeded: true,
          error: `Daily free limit (${budget.quota.dailyLimit}/day) reached.`,
          quota: budget.quota,
        },
        402,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }

    let coderRes: {
      ok: boolean;
      code: string;
      modelUsed: string;
      redacted: boolean;
      failureKind?: 'upstream_error' | 'invalid_output' | 'redacted';
      error?: string;
    };
    try {
      coderRes = await runIsolatedStrategyCoderAi({
        ai: env.AI,
        prompt: safePrompt,
        symbol: typeof body?.symbol === 'string' ? body.symbol : 'CHART',
        timeframe: typeof body?.timeframe === 'string' ? body.timeframe : '15m',
        avgAtrPct: typeof body?.avgAtrPct === 'number' ? body.avgAtrPct : undefined,
        brokenCode,
        errorHint,
      });
    } catch (err) {
      coderRes = {
        ok: false,
        code: '',
        modelUsed: 'workers-ai-coder',
        redacted: false,
        failureKind: 'upstream_error',
        error: err instanceof Error ? err.message : String(err),
      };
    }

    if (coderRes.failureKind === 'redacted') {
      return jsonResponse(
        {
          ok: true,
          blockedBySecurity: true,
          securityCategory: 'output_redacted',
          reply: SECURITY_REFUSAL_REPLY,
          quota: budget.quota,
        },
        200,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }

    if (coderRes.failureKind === 'invalid_output') {
      return jsonResponse(
        {
          ok: false,
          error: coderRes.error || 'Could not synthesize valid Insiderview Python-DSL strategy code.',
          quota: budget.quota,
        },
        422,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }

    if (!coderRes.ok || !coderRes.code) {
      console.error(
        JSON.stringify({
          event: 'strategy_coder_ai_failed',
          model: coderRes.modelUsed,
          reason: coderRes.error || 'upstream_error',
        }),
      );
      // Refund ONLY on genuine upstream model outage/error (never on abuse/refusal!)
      await refundAiQuotaOrCredit(
        env.DB,
        subjectKey,
        claims?.sub ?? null,
        budget.consumedFrom,
        budget.quota.dayUtc,
      );
      const refundedQuota = await getAiQuotaStatus(env.DB, subjectKey, claims?.sub ?? null, dailyLimit);
      return jsonResponse(
        {
          ok: false,
          error: 'Strategy Coder AI is temporarily unavailable. Please try again.',
          quota: refundedQuota,
        },
        502,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }

    return jsonResponse(
      {
        ok: true,
        code: coderRes.code,
        modelUsed: coderRes.modelUsed,
        consumedFrom: budget.consumedFrom,
        redacted: coderRes.redacted,
        quota: budget.quota,
      },
      200,
      cors,
      { 'Cache-Control': 'no-store' },
    );
  }

  // Isolated Cloudflare Whisper Voice-to-Text for Hands-Free Trader Talk (Desktop/Web/Mobile)
  if (pathname === '/api/ai/transcribe' && request.method === 'POST') {
    const hasBearer = Boolean(extractBearerToken(request));
    const claims = await authenticateRequest(request, env);
    if (hasBearer && !claims) {
      return jsonResponse(
        { ok: false, code: 'AUTH_TOKEN_INVALID', error: 'Session expired. Please sign in again.' },
        401,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
    const ipHash = await getHashedClientIp(request);
    const subjectKey = claims ? `user:${claims.sub}` : `ip:${ipHash}`;

    const burstRl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `ai:voice:burst:${subjectKey}`,
      maxAttempts: 5,
      windowMs: 60 * 1000,
      blockMs: 60 * 1000,
      failClosed: true,
    });
    if (!burstRl.allowed) {
      return jsonResponse(
        { ok: false, error: 'Too many voice requests. Please wait a few seconds.' },
        429,
        cors,
        { 'Retry-After': String(burstRl.retryAfterSec), 'Cache-Control': 'no-store' },
      );
    }

    const dailyVoiceRl = await checkSlidingWindowRateLimit(env, {
      bucketKey: `ai:voice:daily:${subjectKey}`,
      maxAttempts: claims ? 30 : 12,
      windowMs: 24 * 60 * 60 * 1000,
      blockMs: 60 * 60 * 1000,
      failClosed: true,
    });
    if (!dailyVoiceRl.allowed) {
      return jsonResponse(
        {
          ok: false,
          quotaExceeded: true,
          error: 'Daily free voice transcription limit reached. Connect your Gemini API Key for direct voice talk.',
        },
        429,
        cors,
        { 'Retry-After': String(dailyVoiceRl.retryAfterSec), 'Cache-Control': 'no-store' },
      );
    }

    const rawBodyText = await readBoundedText(request, 1_000_000);
    if (rawBodyText === null) {
      return jsonResponse({ ok: false, error: 'Voice clip too large (max ~45 seconds / 700 KB).' }, 413, cors, {
        'Cache-Control': 'no-store',
      });
    }
    let body: { audioBase64?: string; audioMimeType?: string } | null = null;
    try {
      body = JSON.parse(rawBodyText) as { audioBase64?: string; audioMimeType?: string };
    } catch {
      return jsonResponse({ ok: false, error: 'Invalid JSON body.' }, 400, cors, {
        'Cache-Control': 'no-store',
      });
    }

    const rawAudio = typeof body?.audioBase64 === 'string' ? body.audioBase64.trim() : '';
    const cleanBase64 = rawAudio.replace(/^data:audio\/[^;]+;base64,/i, '').replace(/\s+/g, '');
    if (
      !cleanBase64 ||
      cleanBase64.length < 64 ||
      cleanBase64.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(cleanBase64)
    ) {
      return jsonResponse({ ok: false, error: 'Missing or invalid audioBase64 payload.' }, 400, cors, {
        'Cache-Control': 'no-store',
      });
    }

    // Validate audio container header magic bytes before spending Workers AI neurons
    let headerBytes = '';
    try {
      headerBytes = atob(cleanBase64.slice(0, 24));
    } catch {
      return jsonResponse({ ok: false, error: 'Malformed base64 audio payload.' }, 400, cors, {
        'Cache-Control': 'no-store',
      });
    }
    const b0 = headerBytes.charCodeAt(0);
    const b1 = headerBytes.charCodeAt(1);
    const b2 = headerBytes.charCodeAt(2);
    const b3 = headerBytes.charCodeAt(3);
    const isValidAudioMagic =
      // WebM / Matroska (EBML: 1A 45 DF A3)
      (b0 === 0x1a && b1 === 0x45 && b2 === 0xdf && b3 === 0xa3) ||
      // Ogg (OggS)
      headerBytes.startsWith('OggS') ||
      // WAV (RIFF)
      headerBytes.startsWith('RIFF') ||
      // FLAC (fLaC)
      headerBytes.startsWith('fLaC') ||
      // MP3 (ID3 or MPEG frame sync)
      headerBytes.startsWith('ID3') ||
      (b0 === 0xff && (b1 & 0xe0) === 0xe0) ||
      // MP4 / M4A (....ftyp)
      headerBytes.slice(4, 8) === 'ftyp';
    if (!isValidAudioMagic) {
      return jsonResponse({ ok: false, error: 'Unsupported audio container format.' }, 400, cors, {
        'Cache-Control': 'no-store',
      });
    }

    if (!env.AI) {
      return jsonResponse(
        { ok: false, aiUnavailable: true, error: 'Cloudflare Workers AI binding is not configured yet.' },
        503,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }

    try {
      let transcript = '';
      try {
        const res = (await env.AI.run('@cf/openai/whisper-large-v3-turbo', {
          audio: cleanBase64,
          task: 'transcribe',
          vad_filter: true,
        })) as { text?: string } | null;
        transcript = typeof res?.text === 'string' ? res.text.trim() : '';
      } catch (turboErr) {
        const turboMsg = turboErr instanceof Error ? turboErr.message : String(turboErr);
        const isModelUnavailable = /not found|unavailable|unknown model|no such model|5006|5007/i.test(turboMsg);
        const estimatedDecodedBytes = Math.floor((cleanBase64.length * 3) / 4);
        if (!isModelUnavailable || estimatedDecodedBytes > 524_288) {
          throw turboErr;
        }
        // Fallback to standard Whisper ONLY when turbo model is unavailable on this POP and clip <= 512 KB
        const bin = atob(cleanBase64);
        const bytes = new Array<number>(bin.length);
        for (let i = 0; i < bin.length; i += 1) {
          bytes[i] = bin.charCodeAt(i);
        }
        const fallbackRes = (await env.AI.run('@cf/openai/whisper', {
          audio: bytes,
        })) as { text?: string } | null;
        transcript = typeof fallbackRes?.text === 'string' ? fallbackRes.text.trim() : '';
      }

      transcript = transcript.slice(0, MAX_AI_MESSAGE_CHARS).trim();
      if (!transcript) {
        return jsonResponse(
          { ok: false, error: 'Could not detect clear speech. Please try speaking again.' },
          422,
          cors,
          { 'Cache-Control': 'no-store' },
        );
      }

      // Layer 2: Run the exact same Security Firewall on voice transcripts
      const fw = inspectSecurityFirewall(transcript);
      if (fw.blocked) {
        return jsonResponse(
          {
            ok: true,
            blockedBySecurity: true,
            text: '',
            reply: fw.refusalText || SECURITY_REFUSAL_REPLY,
          },
          200,
          cors,
          { 'Cache-Control': 'no-store' },
        );
      }

      return jsonResponse({ ok: true, text: transcript }, 200, cors, {
        'Cache-Control': 'no-store',
      });
    } catch (err) {
      console.error(
        JSON.stringify({
          event: 'voice_transcribe_ai_failed',
          reason: err instanceof Error ? err.message : String(err),
        }),
      );
      return jsonResponse(
        { ok: false, error: 'Voice transcription temporarily unavailable. Please try again.' },
        502,
        cors,
        { 'Cache-Control': 'no-store' },
      );
    }
  }

  return jsonResponse({ ok: false, error: `Route not found: ${pathname}` }, 404, cors);
}

export default {
  async fetch(
    request: Request,
    env: WorkerEnv,
    ctx?: { waitUntil?: (promise: Promise<unknown>) => void },
  ): Promise<Response> {
    // Cloudflare Edge Cache (L1) in front of D1 & upstream APIs for public GET market/options/scanner endpoints:
    // Absorbs repeated polls with 0 D1 row reads & 0 upstream calls so Free Tier stays virtually untouched!
    // Never serve shared edge cache for authenticated requests (preserves personal Indian broker quote routing!).
    try {
      const url = new URL(request.url);
      const normPath = url.pathname.replace(/\/+$/, '') || '/';
      const isLiveBypass =
        url.searchParams.get('live') === '1' || url.searchParams.get('live') === 'true';
      const hasAuthHeader = Boolean(request.headers.get('Authorization'));
      const providerParam = (url.searchParams.get('provider') || '').trim().toUpperCase();
      const scopeParam = (url.searchParams.get('scope') || '').trim().toUpperCase();
      // Only bypass L1 shared edge cache when Authorization actually routes personal Indian broker quotes/tickers
      const isPersonalBrokerRoute =
        hasAuthHeader &&
        ((normPath === '/api/market/quote' && (providerParam === 'FYERS' || providerParam === 'NSE')) ||
          (normPath === '/api/market/tickers' && (scopeParam === 'NSE' || scopeParam === 'ALL' || !scopeParam)));
      const isCacheableMarketGet =
        request.method === 'GET' &&
        !isPersonalBrokerRoute &&
        (normPath === '/api/market/candles' ||
          normPath === '/api/market/quote' ||
          normPath === '/api/market/depth' ||
          normPath === '/api/market/deep-book' ||
          normPath === '/api/market/tickers' ||
          normPath === '/api/market/symbols' ||
          normPath === '/api/market/instruments' ||
          normPath === '/api/market/buffer-stats' ||
          normPath === '/api/options/chain' ||
          normPath === '/api/app/latest-release' ||
          normPath === '/api/coindcx/instrument' ||
          normPath === '/api/archive/whales' ||
          normPath === '/api/archive/footprint' ||
          normPath.startsWith('/api/scanner/'));

      const edgeCache =
        isCacheableMarketGet &&
        typeof caches !== 'undefined' &&
        (caches as unknown as { default?: Cache }).default
          ? (caches as unknown as { default: Cache }).default
          : null;

      if (edgeCache) {
        let bypassRead =
          isLiveBypass ||
          url.searchParams.get('refresh') === 'true' ||
          url.searchParams.get('forceRefresh') === 'true';
        const cacheUrl = new URL(url.toString());
        cacheUrl.pathname = normPath;
        if (normPath === '/api/options/chain') {
          // Canonicalize strictly to provider/underlying/expiry so ticking spot_price or junk params never bust L1 cache
          const cProv = (url.searchParams.get('provider') || 'COINDCX').trim().toUpperCase();
          const cNormProv = cProv === 'NSE' || cProv === 'FYERS' ? cProv : 'COINDCX';
          const cUnd = (url.searchParams.get('underlying') || (cNormProv === 'COINDCX' ? 'BTC' : 'NIFTY'))
            .trim()
            .toUpperCase()
            .slice(0, 32);
          const cExp = (url.searchParams.get('expiry') || '').trim().toUpperCase().slice(0, 32);
          const canonQs = new URLSearchParams({ provider: cNormProv, underlying: cUnd });
          if (cExp) canonQs.set('expiry', cExp);
          cacheUrl.search = `?${canonQs.toString()}`;
        } else if (normPath === '/api/app/latest-release') {
          // Canonicalize query params to prevent cache-busting DoS against GitHub API & D1
          const rawPlat = (url.searchParams.get('platform') || '').trim().toLowerCase();
          const canonPlat =
            rawPlat === 'android' || rawPlat === 'windows' || rawPlat === 'web' ? rawPlat : 'all';
          cacheUrl.search = `?platform=${canonPlat}`;
          if (bypassRead) {
            const ipHash = await getHashedClientIp(request);
            const refreshRl = await checkSlidingWindowRateLimit(env, {
              bucketKey: `release:refresh:${ipHash}`,
              maxAttempts: 3,
              windowMs: 60 * 1000,
              blockMs: 60 * 1000,
            });
            if (!refreshRl.allowed) {
              bypassRead = false;
            }
          }
        } else {
          cacheUrl.searchParams.delete('refresh');
          cacheUrl.searchParams.delete('forceRefresh');
          cacheUrl.searchParams.delete('live');
          if (bypassRead) {
            const ipHash = await getHashedClientIp(request);
            const bypassRl = await checkSlidingWindowRateLimit(env, {
              bucketKey: `edge:bypass:${ipHash}`,
              maxAttempts: 15,
              windowMs: 60 * 1000,
              blockMs: 60 * 1000,
            });
            if (!bypassRl.allowed) {
              bypassRead = false;
            }
          }
        }
        const cacheKey = new Request(cacheUrl.toString(), { method: 'GET' });
        if (!bypassRead) {
          const cached = await edgeCache.match(cacheKey);
          if (cached) {
            const cors = buildCorsHeaders(env, request);
            const patchedHeaders = new Headers(cached.headers);
            patchedHeaders.delete('Access-Control-Allow-Origin');
            for (const [hk, hv] of Object.entries(SECURITY_RESPONSE_HEADERS)) {
              patchedHeaders.set(hk, hv);
            }
            for (const [hk, hv] of Object.entries(cors)) {
              patchedHeaders.set(hk, hv);
            }
            return new Response(cached.body, {
              status: cached.status,
              statusText: cached.statusText,
              headers: patchedHeaders,
            });
          }
        }
        const fresh = await handleWorkerRequest(request, env, undefined, ctx);
        const cc = (fresh.headers.get('Cache-Control') || '').toLowerCase();
        const cacheAllowed = fresh.status === 200 && !cc.includes('no-store') && !cc.includes('private');
        if (cacheAllowed) {
          const putPromise = edgeCache.put(cacheKey, fresh.clone()).catch(() => undefined);
          if (ctx?.waitUntil) {
            ctx.waitUntil(putPromise);
          } else {
            await putPromise;
          }
        }
        return fresh;
      }

      return await handleWorkerRequest(request, env, undefined, ctx);
    } catch (err) {
      console.error('[insiderview-worker] unhandled error:', err instanceof Error ? err.message : err);
      return jsonResponse({ ok: false, error: 'Internal server error.' }, 500, buildCorsHeaders(env, request), {
        'Cache-Control': 'no-store',
      });
    }
  },

  /**
   * Cloudflare Cron Triggers:
   *  - every 5 min (`*\/5 * * * *`): Evaluates synced alerts for devices with FCM push tokens & sends background pushes
   *  - every 6 hrs (`0 *\/6 * * *`): Purges expired D1 OHLC/auth/telemetry rows & refreshes central FYERS token
   */
  async scheduled(
    controller: { scheduledTime: number; cron: string },
    env: WorkerEnv,
    ctx?: { waitUntil?: (promise: Promise<unknown>) => void },
  ): Promise<void> {
    const cronExpr = String(controller?.cron || '');
    const tasks: Promise<unknown>[] = [];
    if (cronExpr === '*/5 * * * *') {
      tasks.push(evaluateBackgroundAlertsAndPush(env));
    } else {
      // Do NOT duplicate evaluateBackgroundAlertsAndPush here: `*/5 * * * *` already runs at
      // 00:00 / 06:00 / 12:00 / 18:00 UTC, so running it in both causes duplicate FCM pushes & D1 races.
      tasks.push(
        pruneExpiredOhlcBuffer(env.DB),
        pruneExpiredTickArchive(env.DB),
        pruneExpiredAuthArtifacts(env.DB),
        pruneExpiredTelemetryEvents(env.DB),
        pruneSecurityTables(env),
        pruneExpiredAiQuotaRows(env.DB),
        ensureCentralFyersTokenFresh(env),
      );
    }
    const task = Promise.allSettled(tasks).then((results) => {
      for (let idx = 0; idx < results.length; idx += 1) {
        const r = results[idx];
        if (r.status === 'rejected') {
          console.error(
            JSON.stringify({
              event: 'cron_task_failed',
              cron: cronExpr,
              taskIndex: idx,
              error: r.reason instanceof Error ? r.reason.message : String(r.reason),
            }),
          );
        }
      }
    });
    if (ctx?.waitUntil) {
      ctx.waitUntil(task);
    } else {
      await task;
    }
  },
};
