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
  signJwt,
  verifyJwt,
  verifyPassword,
} from './auth';
import { resolveLatestReleasePayload } from './latestRelease';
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
  listUserBrokerConnections,
  renderBrokerOAuthCallbackHtml,
  setPrimaryUserBroker,
} from './userBrokers';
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
  const configured = (env.ALLOWED_ORIGINS || '*').trim();
  const reqOrigin = request.headers.get('Origin') || '*';
  const allowOrigin =
    configured === '*'
      ? '*'
      : configured
          .split(',')
          .map((o) => o.trim())
          .includes(reqOrigin)
        ? reqOrigin
        : configured.split(',')[0].trim();

  const headers: Record<string, string> = {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Device-Id',
    'Access-Control-Max-Age': '86400',
  };
  if (allowOrigin !== '*') {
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
      ...corsHeaders,
      ...extraHeaders,
    },
  });
}

async function readJsonBody<T>(request: Request): Promise<T | null> {
  try {
    return (await request.json()) as T;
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
  const authHeader = request.headers.get('Authorization') || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  return verifyJwt(match[1], getJwtSecret(env), getJwtIssuer(env));
}

export async function handleWorkerRequest(
  request: Request,
  env: WorkerEnv,
  customFetchFn?: FetchLike,
): Promise<Response> {
  const fetchFn: FetchLike = customFetchFn ?? ((input, init) => fetch(input, init));
  const cors = buildCorsHeaders(env, request);
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: cors });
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
    const body = await readJsonBody<{ email?: string; password?: string; displayName?: string }>(request);
    const email = normalizeEmail(body?.email || '');
    const password = String(body?.password || '');
    const displayName = String(body?.displayName || email.split('@')[0] || 'Trader').trim().slice(0, 64);

    if (!isValidEmail(email)) {
      return jsonResponse({ ok: false, error: 'Please enter a valid email address.' }, 400, cors);
    }
    if (password.length < 8 || password.length > 128) {
      return jsonResponse({ ok: false, error: 'Password must be between 8 and 128 characters.' }, 400, cors);
    }

    const existing = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first<{ id: string }>();
    if (existing) {
      return jsonResponse({ ok: false, error: 'An account with this email already exists. Please sign in.' }, 409, cors);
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
        return jsonResponse({ ok: false, error: 'An account with this email already exists. Please sign in.' }, 409, cors);
      }
      throw err;
    }

    const token = await signJwt(
      { sub: userId, email, name: displayName, iss: getJwtIssuer(env) },
      getJwtSecret(env),
    );
    return jsonResponse(
      {
        ok: true,
        token,
        user: { id: userId, email, displayName },
      },
      201,
      cors,
    );
  }

  // 3. Auth: Login
  if (pathname === '/api/auth/login' && request.method === 'POST') {
    const body = await readJsonBody<{ email?: string; password?: string }>(request);
    const email = normalizeEmail(body?.email || '');
    const password = String(body?.password || '');
    if (!email || !password) {
      return jsonResponse({ ok: false, error: 'Email and password are required.' }, 400, cors);
    }

    const user = await env.DB.prepare(
      'SELECT id, email, password_hash, display_name FROM users WHERE email = ?',
    )
      .bind(email)
      .first<{ id: string; email: string; password_hash: string; display_name: string }>();

    if (!user || !(await verifyPassword(password, user.password_hash))) {
      return jsonResponse({ ok: false, error: 'Invalid email or password.' }, 401, cors);
    }

    const token = await signJwt(
      { sub: user.id, email: user.email, name: user.display_name, iss: getJwtIssuer(env) },
      getJwtSecret(env),
    );
    return jsonResponse(
      {
        ok: true,
        token,
        user: { id: user.id, email: user.email, displayName: user.display_name },
      },
      200,
      cors,
    );
  }

  // 4. Auth: Current User
  if (pathname === '/api/auth/me' && request.method === 'GET') {
    const claims = await authenticateRequest(request, env);
    if (!claims) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    return jsonResponse(
      {
        ok: true,
        user: { id: claims.sub, email: claims.email, displayName: claims.name },
      },
      200,
      cors,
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
    const body = await readJsonBody<{ email?: string; purpose?: string }>(request);
    const out = await handleEmailOtpRequest(env, body, fetchFn);
    return jsonResponse(out.payload, out.status, cors);
  }

  if (pathname === '/api/auth/otp/verify' && request.method === 'POST') {
    const body = await readJsonBody<{ email?: string; code?: string; displayName?: string }>(request);
    const out = await handleEmailOtpVerify(env, body, getJwtSecret(env), getJwtIssuer(env));
    return jsonResponse(out.payload, out.status, cors);
  }

  if (pathname === '/api/auth/password/reset' && request.method === 'POST') {
    const body = await readJsonBody<{ email?: string; code?: string; newPassword?: string }>(request);
    const out = await handlePasswordResetWithOtp(env, body, getJwtSecret(env), getJwtIssuer(env));
    return jsonResponse(out.payload, out.status, cors);
  }

  // 4d. Auth: Direct Google OAuth 2.0 + PKCE (Desktop system browser + Web PWA popup + Mobile APK)
  if (pathname === '/api/auth/google/init' && request.method === 'POST') {
    const body = await readJsonBody<{ clientType?: string; returnOrigin?: string }>(request);
    const out = await handleGoogleOAuthInit(env, url.origin, body, Date.now(), getJwtSecret(env));
    return jsonResponse(out.payload, out.status, cors);
  }

  if (pathname === '/api/auth/google/callback' && request.method === 'GET') {
    return handleGoogleOAuthCallback(env, url, getJwtSecret(env), getJwtIssuer(env), fetchFn);
  }

  if (pathname === '/api/auth/google/poll' && request.method === 'GET') {
    const state = url.searchParams.get('state') || '';
    const out = await handleGoogleOAuthPoll(env, state, Date.now(), getJwtSecret(env));
    return jsonResponse(out.payload, out.status, cors, { 'Cache-Control': 'no-store' });
  }

  // 5. Cloud Sync: Pull (Full or Delta by sinceMs)
  if (pathname === '/api/sync/pull' && request.method === 'GET') {
    const claims = await authenticateRequest(request, env);
    if (!claims) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const sinceMs = Math.max(0, Number(url.searchParams.get('sinceMs') || '0') || 0);
    const typeFilter = url.searchParams.get('entityType') as SyncEntityType | null;

    const query =
      typeFilter && VALID_ENTITY_TYPES.has(typeFilter)
        ? env.DB.prepare(
            'SELECT entity_type, entity_key, payload_json, deleted, updated_at_ms, device_id FROM sync_entities WHERE user_id = ? AND entity_type = ? AND updated_at_ms >= ? ORDER BY updated_at_ms ASC',
          ).bind(claims.sub, typeFilter, sinceMs)
        : env.DB.prepare(
            'SELECT entity_type, entity_key, payload_json, deleted, updated_at_ms, device_id FROM sync_entities WHERE user_id = ? AND updated_at_ms >= ? ORDER BY updated_at_ms ASC',
          ).bind(claims.sub, sinceMs);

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

  // 6. Cloud Sync: Push (Per-Entity Last-Write-Wins Upsert)
  if (pathname === '/api/sync/push' && request.method === 'POST') {
    const claims = await authenticateRequest(request, env);
    if (!claims) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const body = await readJsonBody<SyncPushPayload>(request);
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
              OR excluded.deleted != sync_entities.deleted`,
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
    try {
      const stats = await getHotOhlcBufferStats(env.DB);
      return jsonResponse({ ok: true, ...stats }, 200, cors);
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
    const useWorkerCallback = url.searchParams.get('useWorkerCallback') === '1';
    const out = await buildFyersCentralOAuthStart(env, url.origin, { useWorkerCallback });
    return jsonResponse(out, out.ok ? 200 : 400, cors, { 'Cache-Control': 'no-store' });
  }

  if (pathname === '/api/fyers/oauth/callback' && request.method === 'GET') {
    return handleFyersCentralOAuthCallback(env, url, fetchFn);
  }

  if (pathname === '/api/fyers/oauth/exchange' && request.method === 'POST') {
    const claims = await authenticateRequest(request, env);
    if (!claims) {
      return jsonResponse({ ok: false, error: 'Sign in to Insiderview Cloud Sync first.' }, 401, cors);
    }
    const body = await readJsonBody<{ authCodeOrUrl?: string }>(request);
    const raw = String(body?.authCodeOrUrl || '').trim();
    const out = await exchangeFyersAuthCodeForCentralHub(env, raw, fetchFn);
    return jsonResponse(out, out.ok ? 200 : 400, cors, { 'Cache-Control': 'no-store' });
  }

  if (pathname === '/api/fyers/central-config' && request.method === 'POST') {
    const claims = await authenticateRequest(request, env);
    if (!claims) {
      return jsonResponse({ ok: false, error: 'Sign in to Insiderview Cloud Sync first.' }, 401, cors);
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
    return jsonResponse(result, result.ok ? 200 : 400, cors, { 'Cache-Control': 'no-store' });
  }

  if (pathname === '/api/fyers/refresh' && request.method === 'POST') {
    const claims = await authenticateRequest(request, env);
    if (!claims) {
      return jsonResponse({ ok: false, error: 'Sign in to Insiderview Cloud Sync first.' }, 401, cors);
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
      { 'Cache-Control': 'no-store' },
    );
  }

  if (pathname === '/api/fyers/central-config' && request.method === 'DELETE') {
    const claims = await authenticateRequest(request, env);
    if (!claims) {
      return jsonResponse({ ok: false, error: 'Sign in to Insiderview Cloud Sync first.' }, 401, cors);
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
        { 'Cache-Control': 'no-store' },
      );
    }
    const status = await clearFyersCentralVaultConfig(env);
    return jsonResponse({ ok: true, message: 'Central FYERS Cloud Hub disconnected.', status }, 200, cors, {
      'Cache-Control': 'no-store',
    });
  }

  // Live Server-Sent Events (SSE) real-time quote push stream (packs ~36 ticks into 1 Worker request = ultra-fast & Free-Tier safe!)
  if (pathname === '/api/market/stream' && request.method === 'GET') {
    const provider = (url.searchParams.get('provider') || 'EXNESS_API').trim().toUpperCase();
    const symbol = (url.searchParams.get('symbol') || 'XAUUSD').trim().toUpperCase();
    const pair = url.searchParams.get('pair') || undefined;
    const isNse = provider === 'FYERS' || provider === 'NSE';
    const requestedInterval = Number(url.searchParams.get('intervalMs') || (isNse ? '1500' : '400'));
    const baseIntervalMs = Math.max(isNse ? 1_200 : 350, Math.min(3_000, Number.isFinite(requestedInterval) ? requestedInterval : 400));
    // Stay safely inside Cloudflare Free Tier 50-subrequest limit per invocation (each quote = 1 subrequest for Swissquote/Yahoo)
    const maxTicks = isNse ? 18 : 36;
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
              const timer = setTimeout(resolve, sleepMs);
              if (request.signal) {
                request.signal.addEventListener(
                  'abort',
                  () => {
                    clearTimeout(timer);
                    resolve();
                  },
                  { once: true },
                );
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
    const provider = url.searchParams.get('provider') || 'DERIBIT';
    const expiry = url.searchParams.get('expiry') || '';
    const spotRaw = Number(url.searchParams.get('spot_price') || url.searchParams.get('spotPrice') || '0');
    const spotPrice = Number.isFinite(spotRaw) && spotRaw > 0 ? spotRaw : undefined;
    const snap = await fetchEdgeOptionChain({ underlying, provider, expiry, spotPrice }, fetchFn, undefined, env);
    const isCryptoOpt =
      provider.trim().toUpperCase() === 'DERIBIT' || provider.trim().toUpperCase().startsWith('COINDCX');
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

  // 9. Production Crash/Vitals Telemetry & Background Alert Push Token Registry
  if (pathname === '/api/telemetry/report' && request.method === 'POST') {
    try {
      const rawText = await request.text();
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
    const body = await readJsonBody<{
      title?: string;
      body?: string;
      symbol?: string;
      instrumentId?: string;
      alertId?: string;
    }>(request);
    const title = String(body?.title || '').trim();
    const messageBody = String(body?.body || '').trim();
    if (!title || !messageBody) {
      return jsonResponse({ ok: false, error: 'title and body are required.' }, 400, cors);
    }
    try {
      const res = await sendPushToUserDevices(env, session.sub, {
        title,
        body: messageBody,
        symbol: body?.symbol,
        instrumentId: body?.instrumentId,
        alertId: body?.alertId,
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

  // 9b. Google Play Compliance: Public Legal Pages & Permanent Account Deletion
  if (pathname === '/privacy' && request.method === 'GET') {
    return new Response(renderPrivacyPolicyHtml(url.origin), {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
    });
  }
  if (pathname === '/terms' && request.method === 'GET') {
    return new Response(renderTermsAndDisclaimerHtml(), {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
    });
  }
  if (pathname === '/account-delete' && request.method === 'GET') {
    return new Response(renderWebAccountDeletionHtml(url.origin), {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }
  if (pathname === '/api/auth/account' && request.method === 'DELETE') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const body = await readJsonBody<{ confirmText?: string }>(request);
    if (String(body?.confirmText || '').trim().toUpperCase() !== 'DELETE') {
      return jsonResponse(
        { ok: false, error: 'Please pass confirmText: "DELETE" to permanently erase your account.' },
        400,
        cors,
      );
    }
    const res = await permanentlyDeleteUserAccount(env, session.sub, session.email);
    return jsonResponse(res, res.ok ? 200 : 500, cors);
  }
  if (pathname === '/api/auth/account/delete-by-credentials' && request.method === 'POST') {
    const body = await readJsonBody<{ email?: string; password?: string; confirmText?: string }>(request);
    if (String(body?.confirmText || '').trim().toUpperCase() !== 'DELETE') {
      return jsonResponse({ ok: false, error: 'Type DELETE to confirm permanent account deletion.' }, 400, cors);
    }
    const res = await deleteAccountByEmailAndPassword(
      env,
      String(body?.email || ''),
      String(body?.password || ''),
    );
    return jsonResponse(res.body, res.status, cors);
  }

  // 9c. Public Multi-Broker BYO Direct Connect Vault (Dhan, Upstox, FYERS, Zerodha, Groww, Samco, 5paisa, Sahi)
  if (pathname === '/api/brokers/catalog' && request.method === 'GET') {
    return jsonResponse(
      { ok: true, brokers: INDIAN_BROKER_CATALOG },
      200,
      cors,
      { 'Cache-Control': 'public, max-age=3600' },
    );
  }
  if (pathname === '/api/brokers/oauth-callback' && request.method === 'GET') {
    const brokerParam = url.searchParams.get('broker') || '';
    return new Response(renderBrokerOAuthCallbackHtml(brokerParam, url.searchParams), {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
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
    return jsonResponse(res.body, res.status, cors);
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
    const body = await readJsonBody<{
      apiKey?: string;
      apiSecret?: string;
      defaultMarginCurrency?: string;
      defaultLeverage?: number;
      defaultMarginMode?: string;
    }>(request);
    if (!body) {
      return jsonResponse({ ok: false, error: 'Invalid JSON request body.' }, 400, cors, { 'Cache-Control': 'no-store' });
    }
    const res = await connectCoinDcxLiveAccount(env, session.sub, body, fetchFn);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/coindcx/preferences' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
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
    const res = await disconnectCoinDcxLiveAccount(env, session.sub);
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
    );
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/coindcx/position/exit' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
    }
    const body = await readJsonBody<{ positionId?: string }>(request);
    const res = await exitCoinDcxFuturesPosition(env, session.sub, String(body?.positionId || ''), fetchFn);
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/coindcx/position/tpsl' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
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
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/coindcx/order/cancel' && request.method === 'POST') {
    const session = await authenticateRequest(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors, { 'Cache-Control': 'no-store' });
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
    return jsonResponse(res.body, res.status, cors, { 'Cache-Control': 'no-store' });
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
    return jsonResponse(
      resolved.payload,
      resolved.status,
      cors,
      {
        'Cache-Control':
          resolved.status === 200 ? 'public, max-age=30, s-maxage=30' : 'no-store',
      },
    );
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
      const isLiveBypass =
        url.searchParams.get('live') === '1' || url.searchParams.get('live') === 'true';
      const hasAuthHeader = Boolean(request.headers.get('Authorization'));
      const isCacheableMarketGet =
        request.method === 'GET' &&
        !isLiveBypass &&
        !hasAuthHeader &&
        (url.pathname === '/api/market/candles' ||
          url.pathname === '/api/market/quote' ||
          url.pathname === '/api/market/depth' ||
          url.pathname === '/api/market/tickers' ||
          url.pathname === '/api/market/symbols' ||
          url.pathname === '/api/market/instruments' ||
          url.pathname === '/api/options/chain' ||
          url.pathname === '/api/app/latest-release' ||
          url.pathname === '/api/coindcx/instrument' ||
          url.pathname.startsWith('/api/scanner/'));

      const edgeCache =
        isCacheableMarketGet &&
        typeof caches !== 'undefined' &&
        (caches as unknown as { default?: Cache }).default
          ? (caches as unknown as { default: Cache }).default
          : null;

      if (edgeCache) {
        const bypassRead =
          url.searchParams.get('refresh') === 'true' || url.searchParams.get('forceRefresh') === 'true';
        const cacheUrl = new URL(url.toString());
        cacheUrl.searchParams.delete('refresh');
        cacheUrl.searchParams.delete('forceRefresh');
        const cacheKey = new Request(cacheUrl.toString(), { method: 'GET' });
        if (!bypassRead) {
          const cached = await edgeCache.match(cacheKey);
          if (cached) {
            const cors = buildCorsHeaders(env, request);
            const patchedHeaders = new Headers(cached.headers);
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
        const fresh = await handleWorkerRequest(request, env);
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

      return await handleWorkerRequest(request, env);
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
      tasks.push(
        pruneExpiredOhlcBuffer(env.DB),
        pruneExpiredAuthArtifacts(env.DB),
        pruneExpiredTelemetryEvents(env.DB),
        ensureCentralFyersTokenFresh(env),
        evaluateBackgroundAlertsAndPush(env),
      );
    }
    const task = Promise.allSettled(tasks);
    if (ctx?.waitUntil) {
      ctx.waitUntil(task);
    } else {
      await task;
    }
  },
};
