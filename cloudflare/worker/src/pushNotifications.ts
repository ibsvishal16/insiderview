/**
 * Firebase Cloud Messaging (FCM HTTP v1) Push Dispatcher & Background Alert Evaluator
 * for Insiderview Cloud Edge Worker (Cloudflare Workers + D1).
 *
 * Uses pure Web Crypto API (RSASSA-PKCS1-v1_5 SHA-256) to mint short-lived Google OAuth2
 * access tokens from `env.FCM_SERVICE_ACCOUNT_JSON` — zero Node SDK dependencies!
 *
 * Free-Tier Safety:
 *  - Exits in 1 tiny D1 read if FCM is not configured or zero devices have push tokens
 *  - Deduplicates symbols across users and caps live quote lookups to 20 per 5-min cron tick
 *  - Auto-prunes stale/unregistered FCM device tokens from `push_device_tokens`
 */

import { fetchCloudQuote, type FetchLike } from './marketProxy';
import type { WorkerEnv } from './types';

export interface FcmServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
  token_uri?: string;
}

export interface PushMessagePayload {
  title: string;
  body: string;
  symbol?: string;
  instrumentId?: string;
  alertId?: string;
  kind?: 'price_alert' | 'test_push' | 'order_fill';
}

export interface PushDispatchResult {
  ok: boolean;
  sent: number;
  failed: number;
  pruned: number;
  reason?: string;
}

interface CachedAccessToken {
  projectId: string;
  clientEmail: string;
  accessToken: string;
  expiresAtMs: number;
}

let cachedOAuthToken: CachedAccessToken | null = null;
const FCM_OAUTH_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const MAX_BG_ALERT_SYMBOLS_PER_TICK = 20;
const REPEAT_ALERT_COOLDOWN_MS = 10 * 60_000;

export function parseFcmServiceAccount(raw?: string): FcmServiceAccount | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as Partial<FcmServiceAccount>;
    if (
      typeof parsed.project_id === 'string' &&
      parsed.project_id.trim().length > 0 &&
      typeof parsed.client_email === 'string' &&
      parsed.client_email.includes('@') &&
      typeof parsed.private_key === 'string' &&
      parsed.private_key.includes('PRIVATE KEY')
    ) {
      return {
        project_id: parsed.project_id.trim(),
        client_email: parsed.client_email.trim(),
        private_key: parsed.private_key.replace(/\\n/g, '\n'),
        token_uri:
          parsed.token_uri === 'https://oauth2.googleapis.com/token' ||
          parsed.token_uri === 'https://accounts.google.com/o/oauth2/token'
            ? parsed.token_uri
            : 'https://oauth2.googleapis.com/token',
      };
    }
  } catch {
    // Invalid JSON secret
  }
  return null;
}

export function isFcmConfigured(env: WorkerEnv): boolean {
  return parseFcmServiceAccount(env.FCM_SERVICE_ACCOUNT_JSON) !== null;
}

function base64UrlEncodeBytes(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlEncodeJson(obj: Record<string, unknown>): string {
  return base64UrlEncodeBytes(new TextEncoder().encode(JSON.stringify(obj)));
}

function pemToPkcs8Bytes(pem: string): ArrayBuffer {
  const b64 = pem
    .replace(/-----BEGIN [^-]+-----/g, '')
    .replace(/-----END [^-]+-----/g, '')
    .replace(/\s+/g, '');
  const raw = atob(b64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    bytes[i] = raw.charCodeAt(i);
  }
  return bytes.buffer;
}

async function fetchFcmWithTimeout(
  fetchFn: FetchLike,
  url: string,
  init: RequestInit,
  timeoutMs = 10_000,
): Promise<Response> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    return await fetchFn(url, { ...init, signal: controller?.signal });
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

async function getFcmOAuthAccessToken(
  sa: FcmServiceAccount,
  fetchFn: FetchLike,
  forceRefresh = false,
): Promise<string> {
  const nowMs = Date.now();
  if (
    !forceRefresh &&
    cachedOAuthToken &&
    cachedOAuthToken.projectId === sa.project_id &&
    cachedOAuthToken.clientEmail === sa.client_email &&
    cachedOAuthToken.expiresAtMs - nowMs > 120_000
  ) {
    return cachedOAuthToken.accessToken;
  }

  const nowSec = Math.floor(nowMs / 1000);
  const headerB64 = base64UrlEncodeJson({ alg: 'RS256', typ: 'JWT' });
  const claimB64 = base64UrlEncodeJson({
    iss: sa.client_email,
    scope: FCM_OAUTH_SCOPE,
    aud: sa.token_uri || 'https://oauth2.googleapis.com/token',
    iat: nowSec,
    exp: nowSec + 3600,
  });
  const signingInput = `${headerB64}.${claimB64}`;

  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    pemToPkcs8Bytes(sa.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sigBuf = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    new TextEncoder().encode(signingInput),
  );
  const assertion = `${signingInput}.${base64UrlEncodeBytes(new Uint8Array(sigBuf))}`;

  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion,
  }).toString();

  const res = await fetchFcmWithTimeout(fetchFn, sa.token_uri || 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`FCM OAuth token error (${res.status}): ${errText.slice(0, 180)}`);
  }
  const json = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!json.access_token) {
    throw new Error('FCM OAuth response missing access_token');
  }
  const ttlSec = typeof json.expires_in === 'number' && json.expires_in > 300 ? json.expires_in : 3300;
  cachedOAuthToken = {
    projectId: sa.project_id,
    clientEmail: sa.client_email,
    accessToken: json.access_token,
    expiresAtMs: nowMs + ttlSec * 1000,
  };
  return json.access_token;
}

export async function getPushStatusForUser(
  env: WorkerEnv,
  userId: string,
): Promise<{
  ok: true;
  fcmConfigured: boolean;
  registeredDevices: number;
  platforms: string[];
}> {
  const fcmConfigured = isFcmConfigured(env);
  try {
    const rows = await env.DB.prepare(
      `SELECT platform, device_id
         FROM push_device_tokens
        WHERE user_id = ?
        ORDER BY updated_at_ms DESC
        LIMIT 25`,
    )
      .bind(userId)
      .all<{ platform: string; device_id: string }>();
    const list = rows.results || [];
    const platforms = Array.from(new Set(list.map((r) => String(r.platform || 'android'))));
    return {
      ok: true,
      fcmConfigured,
      registeredDevices: list.length,
      platforms,
    };
  } catch {
    return {
      ok: true,
      fcmConfigured,
      registeredDevices: 0,
      platforms: [],
    };
  }
}

export async function sendPushToUserDevices(
  env: WorkerEnv,
  userId: string,
  payload: PushMessagePayload,
  fetchFn: FetchLike = (input, init) => fetch(input, init),
): Promise<PushDispatchResult> {
  const sa = parseFcmServiceAccount(env.FCM_SERVICE_ACCOUNT_JSON);
  if (!sa) {
    return {
      ok: false,
      sent: 0,
      failed: 0,
      pruned: 0,
      reason: 'fcm_not_configured',
    };
  }

  let devices: Array<{ device_id: string; push_token: string; platform: string }> = [];
  try {
    const res = await env.DB.prepare(
      `SELECT device_id, push_token, platform
         FROM push_device_tokens
        WHERE user_id = ?
        ORDER BY updated_at_ms DESC
        LIMIT 12`,
    )
      .bind(userId)
      .all<{ device_id: string; push_token: string; platform: string }>();
    devices = res.results || [];
  } catch {
    return { ok: false, sent: 0, failed: 0, pruned: 0, reason: 'no_push_table' };
  }

  if (devices.length === 0) {
    return { ok: false, sent: 0, failed: 0, pruned: 0, reason: 'no_registered_devices' };
  }

  let accessToken: string;
  try {
    accessToken = await getFcmOAuthAccessToken(sa, fetchFn);
  } catch (err) {
    return {
      ok: false,
      sent: 0,
      failed: devices.length,
      pruned: 0,
      reason: err instanceof Error ? err.message : 'fcm_oauth_error',
    };
  }
  const endpoint = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(sa.project_id)}/messages:send`;

  let sent = 0;
  let failed = 0;
  let pruned = 0;

  const dispatchDevice = async (dev: { device_id: string; push_token: string; platform: string }) => {
    const dataMap: Record<string, string> = {
      kind: typeof payload.kind === 'string' && payload.kind ? payload.kind.slice(0, 48) : 'price_alert',
    };
    if (typeof payload.symbol === 'string' && payload.symbol) {
      dataMap.symbol = payload.symbol.slice(0, 48);
    }
    if (typeof payload.instrumentId === 'string' && payload.instrumentId) {
      dataMap.instrumentId = payload.instrumentId.slice(0, 96);
    }
    if (typeof payload.alertId === 'string' && payload.alertId) {
      dataMap.alertId = payload.alertId.slice(0, 64);
    }

    const bodyJson = JSON.stringify({
      message: {
        token: dev.push_token,
        notification: {
          title: String(payload.title || '').slice(0, 120),
          body: String(payload.body || '').slice(0, 320),
        },
        data: dataMap,
        android: {
          priority: 'high',
          ttl: '300s',
          notification: {
            channel_id: 'insiderview_price_alerts',
            sound: 'default',
            default_vibrate_timings: true,
          },
        },
      },
    });

    const postOnce = (tok: string) =>
      fetchFcmWithTimeout(fetchFn, endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tok}`,
          'Content-Type': 'application/json',
        },
        body: bodyJson,
      });

    try {
      let resp = await postOnce(accessToken);
      if (resp.status === 401) {
        await resp.body?.cancel?.().catch(() => {});
        cachedOAuthToken = null;
        try {
          accessToken = await getFcmOAuthAccessToken(sa, fetchFn, true);
          resp = await postOnce(accessToken);
        } catch {
          // keep original 401
        }
      }
      if (resp.ok) {
        await resp.body?.cancel?.().catch(() => {});
        sent += 1;
      } else {
        failed += 1;
        const errText = await resp.text().catch(() => '');
        const isStaleToken =
          resp.status === 404 ||
          errText.includes('UNREGISTERED') ||
          errText.includes('SENDER_ID_MISMATCH') ||
          errText.includes('registration-token-not-registered') ||
          errText.includes('not a valid FCM registration token');
        if (isStaleToken) {
          try {
            await env.DB.prepare('DELETE FROM push_device_tokens WHERE user_id = ? AND device_id = ?')
              .bind(userId, dev.device_id)
              .run();
            pruned += 1;
          } catch {
            // Non-fatal cleanup error
          }
        }
      }
    } catch {
      failed += 1;
    }
  };

  // Chunk device dispatches to concurrency <= 4 to respect Cloudflare Workers' 6-connection pool
  for (let i = 0; i < devices.length; i += 4) {
    await Promise.allSettled(devices.slice(i, i + 4).map((dev) => dispatchDevice(dev)));
  }

  return { ok: sent > 0, sent, failed, pruned };
}

export async function sendTestPushToUser(
  env: WorkerEnv,
  userId: string,
  fetchFn: FetchLike = (input, init) => fetch(input, init),
): Promise<PushDispatchResult> {
  return sendPushToUserDevices(
    env,
    userId,
    {
      title: 'Insiderview Background Push Active',
      body: 'Real-time Firebase Cloud Messaging alerts are connected for this device.',
      kind: 'test_push',
    },
    fetchFn,
  );
}

interface ParsedAlertTarget {
  userId: string;
  entityKey: string;
  payload: Record<string, unknown>;
  instrumentId: string;
  provider: string;
  symbol: string;
  condition: string;
  targetPrice: number;
  triggerMode: 'once' | 'every_time';
  message: string;
  lastEvalPrice: number | null;
  lastTriggeredAtMs: number;
}

export function parseProviderAndSymbolForAlert(instrumentId: string, fallbackSymbol: string): {
  provider: string;
  symbol: string;
} {
  const parts = String(instrumentId || '').split(':').filter(Boolean);
  const fallbackSym = fallbackSymbol.trim().toUpperCase();
  if (parts.length >= 2) {
    const rawProv = parts[0].toUpperCase();
    const rawSeg = parts.length >= 3 ? parts[1].toUpperCase() : '';
    const sym = parts[parts.length - 1].toUpperCase();
    if (rawProv === 'EXNESS' || rawProv === 'SWISSQUOTE' || rawProv === 'FOREX' || rawProv === 'EXNESS_API') {
      return { provider: 'EXNESS_API', symbol: sym };
    }
    if (rawProv === 'NSE' || rawProv === 'FYERS' || rawProv === 'BSE' || rawProv === 'MCX') {
      return { provider: 'FYERS', symbol: fallbackSym || sym };
    }
    if (rawProv === 'BINANCE') {
      const isFut = rawSeg === 'FUTURES' || rawSeg === 'PERP';
      return { provider: isFut ? 'BINANCE_FUTURES' : 'BINANCE_SPOT', symbol: sym };
    }
    if (rawProv === 'COINDCX') {
      const isFut = rawSeg === 'FUTURES' || rawSeg === 'PERP';
      return { provider: isFut ? 'COINDCX_FUTURES' : 'COINDCX_SPOT', symbol: sym };
    }
    return { provider: rawProv, symbol: sym };
  }
  return {
    provider: 'BINANCE_SPOT',
    symbol: fallbackSym,
  };
}

export function checkBackgroundAlertHit(
  condition: string,
  price: number,
  targetPrice: number,
  lastEvalPrice: number | null,
): boolean {
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(targetPrice) || targetPrice <= 0) {
    return false;
  }
  switch (condition) {
    case 'greater_than':
      return price >= targetPrice;
    case 'crossing_up':
      // Require an observed baseline prior price so newly synced alerts never false-fire on first tick
      return lastEvalPrice !== null && lastEvalPrice < targetPrice && price >= targetPrice;
    case 'less_than':
      return price <= targetPrice;
    case 'crossing_down':
      return lastEvalPrice !== null && lastEvalPrice > targetPrice && price <= targetPrice;
    case 'crossing':
      if (lastEvalPrice === null) return false;
      return (
        (lastEvalPrice < targetPrice && price >= targetPrice) ||
        (lastEvalPrice > targetPrice && price <= targetPrice)
      );
    default:
      return false;
  }
}

/**
 * Evaluates active cloud-synced price alerts for users with registered FCM devices
 * and dispatches background push notifications via FCM HTTP v1.
 */
export async function evaluateBackgroundAlertsAndPush(
  env: WorkerEnv,
  fetchFn: FetchLike = (input, init) => fetch(input, init),
  nowMs = Date.now(),
): Promise<{ checkedUsers: number; checkedAlerts: number; triggered: number; pushesSent: number }> {
  if (!isFcmConfigured(env)) {
    return { checkedUsers: 0, checkedAlerts: 0, triggered: 0, pushesSent: 0 };
  }

  let userRows: Array<{ user_id: string }> = [];
  try {
    const res = await env.DB.prepare(
      `SELECT user_id
         FROM push_device_tokens
        GROUP BY user_id
        ORDER BY MAX(updated_at_ms) DESC
        LIMIT 90`,
    ).all<{ user_id: string }>();
    userRows = res.results || [];
  } catch {
    return { checkedUsers: 0, checkedAlerts: 0, triggered: 0, pushesSent: 0 };
  }

  if (userRows.length === 0) {
    return { checkedUsers: 0, checkedAlerts: 0, triggered: 0, pushesSent: 0 };
  }

  const userIds = userRows.map((r) => r.user_id).filter(Boolean);
  if (userIds.length === 0) {
    return { checkedUsers: 0, checkedAlerts: 0, triggered: 0, pushesSent: 0 };
  }
  const placeholders = userIds.map(() => '?').join(', ');
  let alertRows: Array<{ user_id: string; entity_key: string; payload_json: string }> = [];
  try {
    // Filter ACTIVE price alerts in SQL so triggered/disabled/indicator alerts never starve the LIMIT 400 cap
    const res = await env.DB.prepare(
      `SELECT user_id, entity_key, payload_json
         FROM sync_entities
        WHERE entity_type = 'alert'
          AND deleted = 0
          AND UPPER(COALESCE(json_extract(payload_json, '$.status'), 'ACTIVE')) = 'ACTIVE'
          AND LOWER(COALESCE(json_extract(payload_json, '$.sourceKind'), 'price')) IN ('price', '')
          AND user_id IN (${placeholders})
        ORDER BY updated_at_ms DESC
        LIMIT 400`,
    )
      .bind(...userIds)
      .all<{ user_id: string; entity_key: string; payload_json: string }>();
    alertRows = res.results || [];
  } catch {
    return { checkedUsers: userIds.length, checkedAlerts: 0, triggered: 0, pushesSent: 0 };
  }

  const activeAlerts: ParsedAlertTarget[] = [];
  const uniqueQuoteTargets = new Map<string, { provider: string; symbol: string }>();

  for (const row of alertRows) {
    try {
      const p = JSON.parse(row.payload_json) as Record<string, unknown>;
      if (String(p.status || 'ACTIVE').toUpperCase() !== 'ACTIVE') continue;
      const src = String(p.sourceKind || 'price').toLowerCase();
      if (src !== 'price' && src !== '') continue;
      const targetPrice = Number(p.targetPrice);
      if (!Number.isFinite(targetPrice) || targetPrice <= 0) continue;
      const instrumentId = String(p.instrumentId || '');
      const instUpper = instrumentId.trim().toUpperCase();
      // Skip option contract alerts — underlying spot quotes cannot evaluate option strike premiums
      if (instUpper.startsWith('OPTION:') || instUpper.includes(':OPTIONS:')) continue;
      const fallbackSym = String(p.symbol || '');
      const { provider, symbol } = parseProviderAndSymbolForAlert(instrumentId, fallbackSym);
      if (!symbol) continue;
      const quoteKey = `${provider}|${symbol}`;
      if (!uniqueQuoteTargets.has(quoteKey) && uniqueQuoteTargets.size < MAX_BG_ALERT_SYMBOLS_PER_TICK) {
        uniqueQuoteTargets.set(quoteKey, { provider, symbol });
      }
      if (!uniqueQuoteTargets.has(quoteKey)) continue;

      activeAlerts.push({
        userId: row.user_id,
        entityKey: row.entity_key,
        payload: p,
        instrumentId: instrumentId || `${provider}:${symbol}`,
        provider,
        symbol,
        condition: String(p.condition || 'crossing_up'),
        targetPrice,
        triggerMode: p.triggerMode === 'every_time' ? 'every_time' : 'once',
        message: typeof p.message === 'string' ? p.message : '',
        lastEvalPrice:
          typeof p.lastBgEvalPrice === 'number' && Number.isFinite(p.lastBgEvalPrice)
            ? p.lastBgEvalPrice
            : typeof p.lastEvaluatedPrice === 'number' && Number.isFinite(p.lastEvaluatedPrice)
              ? p.lastEvaluatedPrice
              : null,
        lastTriggeredAtMs:
          typeof p.lastTriggeredAtMs === 'number' && Number.isFinite(p.lastTriggeredAtMs)
            ? p.lastTriggeredAtMs
            : typeof p.triggeredAtMs === 'number' && Number.isFinite(p.triggeredAtMs)
              ? p.triggeredAtMs
              : 0,
      });
    } catch {
      // Skip malformed alert JSON
    }
  }

  if (activeAlerts.length === 0) {
    return { checkedUsers: userIds.length, checkedAlerts: 0, triggered: 0, pushesSent: 0 };
  }

  const priceByKey = new Map<string, number>();
  const targetEntries = Array.from(uniqueQuoteTargets.entries());
  const QUOTE_BATCH_SIZE = 5;
  for (let i = 0; i < targetEntries.length; i += QUOTE_BATCH_SIZE) {
    const batch = targetEntries.slice(i, i + QUOTE_BATCH_SIZE);
    const settled = await Promise.allSettled(
      batch.map(async ([key, target]) => {
        const q = await fetchCloudQuote(target, fetchFn, env);
        return { key, price: q.price };
      }),
    );
    for (const item of settled) {
      if (item.status === 'fulfilled' && Number.isFinite(item.value.price) && item.value.price > 0) {
        priceByKey.set(item.value.key, item.value.price);
      }
    }
  }

  let triggered = 0;
  let pushesSent = 0;
  const pendingDbUpdates: ReturnType<WorkerEnv['DB']['prepare']>[] = [];

  for (const al of activeAlerts) {
    const livePx = priceByKey.get(`${al.provider}|${al.symbol}`);
    if (livePx === undefined) continue;
    const prevSide = al.lastEvalPrice === null ? 0 : Math.sign(al.lastEvalPrice - al.targetPrice);
    const currSide = Math.sign(livePx - al.targetPrice);

    // During `every_time` cooldown, still update baseline if price flips sides so subsequent crossings aren't missed
    if (al.triggerMode === 'every_time' && nowMs - al.lastTriggeredAtMs < REPEAT_ALERT_COOLDOWN_MS) {
      if (currSide !== 0 && currSide !== prevSide) {
        pendingDbUpdates.push(
          env.DB.prepare(
            `UPDATE sync_entities
                SET payload_json = ?
              WHERE user_id = ? AND entity_type = 'alert' AND entity_key = ? AND deleted = 0`,
          ).bind(JSON.stringify({ ...al.payload, lastBgEvalPrice: livePx }), al.userId, al.entityKey),
        );
      }
      continue;
    }

    const hit = checkBackgroundAlertHit(al.condition, livePx, al.targetPrice, al.lastEvalPrice);
    if (!hit) {
      if (al.lastEvalPrice === null || (currSide !== 0 && currSide !== prevSide)) {
        pendingDbUpdates.push(
          env.DB.prepare(
            `UPDATE sync_entities
                SET payload_json = ?
              WHERE user_id = ? AND entity_type = 'alert' AND entity_key = ? AND deleted = 0`,
          ).bind(JSON.stringify({ ...al.payload, lastBgEvalPrice: livePx }), al.userId, al.entityKey),
        );
      }
      continue;
    }

    triggered += 1;
    const condLabel = al.condition.replace(/_/g, ' ');
    const pushRes = await sendPushToUserDevices(
      env,
      al.userId,
      {
        title: `Alert: ${al.symbol} @ ${livePx}`,
        body: al.message
          ? `${al.symbol} ${condLabel} ${al.targetPrice} — ${al.message}`
          : `${al.symbol} ${condLabel} ${al.targetPrice} (Live ${livePx})`,
        symbol: al.symbol,
        instrumentId: al.instrumentId,
        alertId: al.entityKey,
        kind: 'price_alert',
      },
      fetchFn,
    );
    pushesSent += pushRes.sent;

    // Only advance status/lastBgEvalPrice when delivery succeeded so transient FCM failures can retry next cron tick!
    if (pushRes.sent > 0) {
      const updatedPayload: Record<string, unknown> = {
        ...al.payload,
        status: al.triggerMode === 'once' ? 'TRIGGERED' : 'ACTIVE',
        triggeredAtMs: nowMs,
        lastTriggeredAtMs: nowMs,
        lastBgEvalPrice: livePx,
        updatedAtMs: nowMs,
      };
      pendingDbUpdates.push(
        env.DB.prepare(
          `UPDATE sync_entities
              SET payload_json = ?, updated_at_ms = ?
            WHERE user_id = ? AND entity_type = 'alert' AND entity_key = ? AND deleted = 0`,
        ).bind(JSON.stringify(updatedPayload), nowMs, al.userId, al.entityKey),
      );
    }
  }

  if (pendingDbUpdates.length > 0) {
    try {
      for (let i = 0; i < pendingDbUpdates.length; i += 25) {
        await env.DB.batch(pendingDbUpdates.slice(i, i + 25));
      }
    } catch {
      // Non-fatal batch update error
    }
  }

  return {
    checkedUsers: userIds.length,
    checkedAlerts: activeAlerts.length,
    triggered,
    pushesSent,
  };
}

export function __resetFcmTokenCacheForTests(): void {
  cachedOAuthToken = null;
}
