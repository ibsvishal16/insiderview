/**
 * Delta Exchange India v2 Live Crypto Futures & Options Execution Engine
 * for Insiderview Cloud Edge Worker (Cloudflare Workers + D1).
 *
 * Security & Architecture:
 *  - Stores each user's Delta Exchange API Key & Secret in `user_broker_connections`
 *    under isolated `broker_id = 'delta_live'`, encrypted with per-user AES-256-GCM HKDF.
 *  - Signs every private request with official Delta v2 HMAC-SHA256:
 *      `signature = hex(HMAC-SHA256(apiSecret, METHOD + timestampSec + path + queryString + body))`
 *  - Enforces official Delta host allowlist (`api.india.delta.exchange` / `api.delta.exchange`),
 *    10s AbortController timeouts, strict order parameter checks, and zero secret echoes.
 */

import type { WorkerEnv } from './types';
import {
  decryptBrokerCredentialsDetailed,
  encryptBrokerCredentials,
  ensureUserBrokersSchema,
  maskBrokerLabel,
  type BrokerFetchLike,
} from './userBrokers';

const DELTA_BROKER_ID = 'delta_live';
const DELTA_INDIA_API_BASE = 'https://api.india.delta.exchange';
const DELTA_GLOBAL_API_BASE = 'https://api.delta.exchange';
const DELTA_TIMEOUT_MS = 10_000;
const encoder = new TextEncoder();

export type DeltaEnvironment = 'india' | 'global';

export interface DeltaLiveStatusView {
  connected: boolean;
  verified: boolean;
  maskedKey: string | null;
  environment: DeltaEnvironment;
  defaultLeverage: number;
  connectedAtMs: number | null;
  updatedAtMs: number | null;
}

export interface DeltaStoredCredentials {
  brokerId: typeof DELTA_BROKER_ID;
  apiKey: string;
  apiSecret: string;
  environment: DeltaEnvironment;
  defaultLeverage: number;
  maskedKey: string;
  savedAtMs: number;
}

export interface DeltaWalletBalanceItem {
  assetSymbol: string;
  balance: number;
  availableBalance: number;
  blockedMargin: number;
}

export interface DeltaOrderItem {
  orderId: string;
  productId: number;
  symbol: string;
  side: 'BUY' | 'SELL';
  orderType: string;
  size: number;
  unfilledSize: number;
  limitPrice: number | null;
  stopPrice: number | null;
  state: string;
  clientOrderId?: string;
}

export interface DeltaPositionItem {
  positionId: string;
  productId: number;
  symbol: string;
  side: 'BUY' | 'SELL';
  size: number;
  entryPrice: number;
  markPrice?: number;
  unrealizedPnl?: number;
  realizedPnl?: number;
  margin?: number;
  liquidationPrice?: number;
}

function resolveDeltaApiBase(envMode?: string): { environment: DeltaEnvironment; baseUrl: string } {
  if (String(envMode || '').toLowerCase() === 'global') {
    return { environment: 'global', baseUrl: DELTA_GLOBAL_API_BASE };
  }
  return { environment: 'india', baseUrl: DELTA_INDIA_API_BASE };
}

export async function signDeltaV2Request(
  apiSecret: string,
  method: string,
  timestampSec: string,
  path: string,
  queryString = '',
  payload = '',
): Promise<string> {
  const prehash = `${method.toUpperCase()}${timestampSec}${path}${queryString}${payload}`;
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(apiSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sigBuf = await crypto.subtle.sign('HMAC', key, encoder.encode(prehash));
  const bytes = new Uint8Array(sigBuf);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function withTimeout(): { signal?: AbortSignal; clear: () => void } {
  if (typeof AbortController === 'undefined') return { clear: () => {} };
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), DELTA_TIMEOUT_MS);
  return { signal: ac.signal, clear: () => clearTimeout(timer) };
}

async function deltaSignedRequest<T = Record<string, unknown>>(
  creds: { apiKey: string; apiSecret: string; environment: DeltaEnvironment },
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  opts?: { queryString?: string; body?: Record<string, unknown> },
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
): Promise<{ ok: boolean; status: number; data: T | null; error?: string; reauthRequired?: boolean }> {
  const { baseUrl } = resolveDeltaApiBase(creds.environment);
  const queryString = opts?.queryString ? (opts.queryString.startsWith('?') ? opts.queryString : `?${opts.queryString}`) : '';
  const payload = opts?.body ? JSON.stringify(opts.body) : '';
  const timestampSec = String(Math.floor(Date.now() / 1000));
  const signature = await signDeltaV2Request(creds.apiSecret, method, timestampSec, path, queryString, payload);

  const { signal, clear } = withTimeout();
  try {
    const resp = await fetchFn(`${baseUrl}${path}${queryString}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': 'Insiderview/1.0',
        'api-key': creds.apiKey,
        timestamp: timestampSec,
        signature,
      },
      ...(method === 'GET' ? {} : { body: payload || '{}' }),
      signal,
    });
    const json = (await resp.json().catch(() => ({}))) as {
      success?: boolean;
      result?: T;
      error?: { code?: string; message?: string } | string;
      message?: string;
    };
    if (!resp.ok || json.success === false) {
      const authExp = resp.status === 401 || resp.status === 403;
      const errMsg =
        (typeof json.error === 'object' && json.error?.message) ||
        (typeof json.error === 'string' && json.error) ||
        json.message ||
        `Delta Exchange API failed (HTTP ${resp.status}).`;
      return { ok: false, status: resp.status, data: null, error: errMsg, reauthRequired: authExp };
    }
    return { ok: true, status: resp.status, data: (json.result ?? (json as unknown as T)) as T };
  } catch (err) {
    return {
      ok: false,
      status: 504,
      data: null,
      error: err instanceof Error ? err.message : 'Delta Exchange request timed out.',
    };
  } finally {
    clear();
  }
}

async function getStoredDeltaCredentials(
  env: WorkerEnv,
  userId: string,
): Promise<DeltaStoredCredentials | null> {
  if (!userId || !env.DB) return null;
  await ensureUserBrokersSchema(env.DB);
  const row = await env.DB.prepare(
    `SELECT encrypted_payload FROM user_broker_connections
     WHERE user_id = ? AND broker_id = ? AND status = 'connected' LIMIT 1`,
  )
    .bind(userId, DELTA_BROKER_ID)
    .first<{ encrypted_payload: string }>();
  if (!row?.encrypted_payload) return null;
  const { data, needsReEncrypt } = await decryptBrokerCredentialsDetailed(
    env,
    userId,
    row.encrypted_payload,
    DELTA_BROKER_ID,
  );
  if (!data || typeof data.apiKey !== 'string' || typeof data.apiSecret !== 'string') return null;
  if (needsReEncrypt) {
    try {
      const upgraded = await encryptBrokerCredentials(env, userId, { ...data, brokerId: DELTA_BROKER_ID }, DELTA_BROKER_ID);
      await env.DB.prepare(
        `UPDATE user_broker_connections SET encrypted_payload = ?, updated_at_ms = ?
         WHERE user_id = ? AND broker_id = ? AND encrypted_payload = ?`,
      )
        .bind(upgraded, Date.now(), userId, DELTA_BROKER_ID, row.encrypted_payload)
        .run();
    } catch {
      // Best-effort CAS re-encryption
    }
  }
  return {
    brokerId: DELTA_BROKER_ID,
    apiKey: data.apiKey.trim(),
    apiSecret: data.apiSecret.trim(),
    environment: data.environment === 'global' ? 'global' : 'india',
    defaultLeverage: Math.min(100, Math.max(1, Number(data.defaultLeverage) || 10)),
    maskedKey: typeof data.maskedKey === 'string' ? data.maskedKey : maskBrokerLabel(data.apiKey),
    savedAtMs: Number(data.savedAtMs) || Date.now(),
  };
}

export async function getDeltaLiveStatus(env: WorkerEnv, userId: string): Promise<DeltaLiveStatusView> {
  if (!userId || !env.DB) {
    return {
      connected: false,
      verified: false,
      maskedKey: null,
      environment: 'india',
      defaultLeverage: 10,
      connectedAtMs: null,
      updatedAtMs: null,
    };
  }
  await ensureUserBrokersSchema(env.DB);
  const row = await env.DB.prepare(
    `SELECT status, verified, client_label, connected_at_ms, updated_at_ms, encrypted_payload
     FROM user_broker_connections WHERE user_id = ? AND broker_id = ? LIMIT 1`,
  )
    .bind(userId, DELTA_BROKER_ID)
    .first<{
      status: string;
      verified: number;
      client_label: string;
      connected_at_ms: number;
      updated_at_ms: number;
      encrypted_payload: string;
    }>();
  if (!row || row.status !== 'connected') {
    return {
      connected: false,
      verified: false,
      maskedKey: null,
      environment: 'india',
      defaultLeverage: 10,
      connectedAtMs: null,
      updatedAtMs: null,
    };
  }
  const creds = await getStoredDeltaCredentials(env, userId);
  return {
    connected: true,
    verified: row.verified === 1,
    maskedKey: creds?.maskedKey || row.client_label || null,
    environment: creds?.environment || 'india',
    defaultLeverage: creds?.defaultLeverage || 10,
    connectedAtMs: row.connected_at_ms || null,
    updatedAtMs: row.updated_at_ms || null,
  };
}

export async function connectDeltaLiveApi(
  env: WorkerEnv,
  userId: string,
  input: { apiKey: string; apiSecret: string; environment?: DeltaEnvironment; defaultLeverage?: number },
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
): Promise<{ status: number; body: Record<string, unknown> }> {
  const apiKey = String(input?.apiKey || '').trim();
  const apiSecret = String(input?.apiSecret || '').trim();
  if (!apiKey || !apiSecret) {
    return { status: 400, body: { ok: false, error: 'Delta Exchange API Key and API Secret are required.' } };
  }
  const { environment } = resolveDeltaApiBase(input?.environment);
  const defaultLeverage = Math.min(100, Math.max(1, Math.round(Number(input?.defaultLeverage) || 10)));

  // Verify live key & signature against official Delta Exchange wallet balances endpoint
  const verifyRes = await deltaSignedRequest<Array<Record<string, unknown>>>(
    { apiKey, apiSecret, environment },
    'GET',
    '/v2/wallet/balances',
    undefined,
    fetchFn,
  );
  if (!verifyRes.ok) {
    return {
      status: verifyRes.reauthRequired ? 401 : 400,
      body: { ok: false, error: verifyRes.error || 'Delta Exchange API key verification failed.' },
    };
  }

  const nowMs = Date.now();
  const maskedKey = maskBrokerLabel(apiKey);
  const payload: DeltaStoredCredentials = {
    brokerId: DELTA_BROKER_ID,
    apiKey,
    apiSecret,
    environment,
    defaultLeverage,
    maskedKey,
    savedAtMs: nowMs,
  };

  await ensureUserBrokersSchema(env.DB);
  const encrypted = await encryptBrokerCredentials(env, userId, payload as unknown as Record<string, unknown>, DELTA_BROKER_ID);
  await env.DB.prepare(
    `INSERT INTO user_broker_connections
       (user_id, broker_id, status, verified, is_primary, connect_mode, client_label, encrypted_payload, connected_at_ms, updated_at_ms)
     VALUES (?, ?, 'connected', 1, 0, 'manual', ?, ?, ?, ?)
     ON CONFLICT(user_id, broker_id) DO UPDATE SET
       status = 'connected',
       verified = 1,
       client_label = excluded.client_label,
       encrypted_payload = excluded.encrypted_payload,
       updated_at_ms = excluded.updated_at_ms`,
  )
    .bind(userId, DELTA_BROKER_ID, maskedKey, encrypted, nowMs, nowMs)
    .run();

  const statusView = await getDeltaLiveStatus(env, userId);
  return {
    status: 200,
    body: {
      ok: true,
      verified: true,
      message: `Delta Exchange ${environment === 'india' ? 'India' : 'Global'} API verified & encrypted (${maskedKey}).`,
      status: statusView,
    },
  };
}

export async function disconnectDeltaLiveApi(
  env: WorkerEnv,
  userId: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  await ensureUserBrokersSchema(env.DB);
  await env.DB.prepare('DELETE FROM user_broker_connections WHERE user_id = ? AND broker_id = ?')
    .bind(userId, DELTA_BROKER_ID)
    .run();
  return { status: 200, body: { ok: true, disconnected: true } };
}

export async function fetchDeltaWalletBalances(
  env: WorkerEnv,
  userId: string,
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
): Promise<{ status: number; body: Record<string, unknown> }> {
  const creds = await getStoredDeltaCredentials(env, userId);
  if (!creds) {
    return { status: 401, body: { ok: false, balances: [], reauthRequired: true, error: 'Delta Exchange is not connected.' } };
  }
  const res = await deltaSignedRequest<Array<Record<string, unknown>>>(creds, 'GET', '/v2/wallet/balances', undefined, fetchFn);
  if (!res.ok) {
    return { status: res.reauthRequired ? 401 : 400, body: { ok: false, balances: [], reauthRequired: res.reauthRequired, error: res.error } };
  }
  const rows = Array.isArray(res.data) ? res.data : [];
  const balances: DeltaWalletBalanceItem[] = rows.map((r) => ({
    assetSymbol: String(r.asset_symbol || 'USD'),
    balance: Number(r.balance ?? 0),
    availableBalance: Number(r.available_balance ?? 0),
    blockedMargin: Number(r.blocked_margin ?? r.order_margin ?? 0),
  }));
  return { status: 200, body: { ok: true, balances } };
}

function normalizeDeltaProductSymbol(rawSymbol: string): string {
  const clean = String(rawSymbol || '')
    .trim()
    .toUpperCase()
    .replace(/^DELTA:/i, '')
    .replace(/^BINANCE:(?:SPOT|FUTURES):/i, '')
    .replace(/^COINDCX(?:_FUTURES)?:/i, '');
  if (/^[CP]-[A-Z]+-\d+-\d+$/.test(clean)) return clean;
  if (clean.endsWith('USDT')) return `${clean.slice(0, -4)}USD`;
  if (clean.endsWith('USD')) return clean;
  return `${clean}USD`;
}

export async function placeDeltaOrder(
  env: WorkerEnv,
  userId: string,
  input: {
    symbol: string;
    productId?: number;
    side: 'BUY' | 'SELL';
    orderType: 'MARKET' | 'LIMIT' | 'STOP';
    size: number;
    limitPrice?: number;
    stopPrice?: number;
    stopLoss?: number;
    takeProfit?: number;
    reduceOnly?: boolean;
    clientOrderId?: string;
  },
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
): Promise<{ status: number; body: Record<string, unknown> }> {
  const creds = await getStoredDeltaCredentials(env, userId);
  if (!creds) {
    return { status: 401, body: { ok: false, reauthRequired: true, error: 'Delta Exchange API is not connected.' } };
  }
  const symbol = normalizeDeltaProductSymbol(input?.symbol || '');
  if (!symbol && !input?.productId) {
    return { status: 400, body: { ok: false, error: 'Delta product symbol or productId is required.' } };
  }
  const size = Number(input?.size);
  if (!Number.isInteger(size) || size < 1 || size > 1_000_000) {
    return { status: 400, body: { ok: false, error: 'Delta contract size must be a positive integer (>= 1).' } };
  }
  const side = String(input?.side || '').toUpperCase() === 'SELL' ? 'sell' : 'buy';
  const orderTypeRaw = String(input?.orderType || 'MARKET').toUpperCase();
  const orderType = orderTypeRaw === 'LIMIT' ? 'limit_order' : orderTypeRaw === 'STOP' ? 'limit_order' : 'market_order';
  if ((orderTypeRaw === 'LIMIT' || orderTypeRaw === 'STOP') && (!Number.isFinite(Number(input?.limitPrice)) || Number(input?.limitPrice) <= 0)) {
    return { status: 400, body: { ok: false, error: `${orderTypeRaw} order requires a positive limitPrice.` } };
  }

  let productId = Number.isInteger(Number(input?.productId)) && Number(input?.productId) > 0 ? Number(input?.productId) : 0;
  if (!productId) {
    const { baseUrl } = resolveDeltaApiBase(creds.environment);
    const { signal, clear } = withTimeout();
    try {
      const pr = await fetchFn(`${baseUrl}/v2/products/${encodeURIComponent(symbol)}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal,
      });
      const pj = (await pr.json().catch(() => ({}))) as { result?: { id?: number } };
      productId = Number(pj?.result?.id || 0);
    } finally {
      clear();
    }
    if (!productId) {
      return { status: 400, body: { ok: false, error: `Delta product "${symbol}" not found. Provide productId or valid Delta symbol (e.g. BTCUSD).` } };
    }
  }

  const clientOrderId =
    String(input?.clientOrderId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) ||
    `ivd${Date.now().toString(36)}`;

  const orderBody: Record<string, unknown> = {
    product_id: productId,
    size,
    side,
    order_type: orderType,
    time_in_force: orderType === 'market_order' ? 'ioc' : 'gtc',
    client_order_id: clientOrderId,
    ...(input?.reduceOnly ? { reduce_only: true } : {}),
  };
  if (orderType === 'limit_order' && input?.limitPrice) {
    orderBody.limit_price = String(input.limitPrice);
  }
  if (orderTypeRaw === 'STOP') {
    orderBody.stop_order_type = 'stop_loss_order';
    orderBody.stop_price = String(input?.stopPrice ?? input?.limitPrice);
  }
  if (input?.stopLoss !== undefined && Number.isFinite(Number(input.stopLoss)) && Number(input.stopLoss) > 0) {
    orderBody.bracket_stop_loss_price = String(input.stopLoss);
  }
  if (input?.takeProfit !== undefined && Number.isFinite(Number(input.takeProfit)) && Number(input.takeProfit) > 0) {
    orderBody.bracket_take_profit_price = String(input.takeProfit);
  }

  const res = await deltaSignedRequest<Record<string, unknown>>(creds, 'POST', '/v2/orders', { body: orderBody }, fetchFn);
  if (!res.ok) {
    return {
      status: res.reauthRequired ? 401 : 400,
      body: { ok: false, reauthRequired: res.reauthRequired, error: res.error || 'Delta Exchange order rejected.' },
    };
  }
  return {
    status: 200,
    body: {
      ok: true,
      orderId: String(res.data?.id || ''),
      productId,
      symbol,
      state: String(res.data?.state || 'open'),
      clientOrderId,
      message: `Delta Exchange ${side.toUpperCase()} ${size} ${symbol} submitted.`,
    },
  };
}

export async function modifyDeltaOrder(
  env: WorkerEnv,
  userId: string,
  input: { orderId: string; productId: number; size?: number; limitPrice?: number; stopPrice?: number },
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
): Promise<{ status: number; body: Record<string, unknown> }> {
  const creds = await getStoredDeltaCredentials(env, userId);
  if (!creds) {
    return { status: 401, body: { ok: false, reauthRequired: true, error: 'Delta Exchange API is not connected.' } };
  }
  const orderId = Number(input?.orderId);
  const productId = Number(input?.productId);
  if (!Number.isInteger(orderId) || orderId <= 0 || !Number.isInteger(productId) || productId <= 0) {
    return { status: 400, body: { ok: false, error: 'Valid numeric orderId and productId are required.' } };
  }
  const body: Record<string, unknown> = {
    id: orderId,
    product_id: productId,
    ...(input.size !== undefined ? { size: Number(input.size) } : {}),
    ...(input.limitPrice !== undefined ? { limit_price: String(input.limitPrice) } : {}),
    ...(input.stopPrice !== undefined ? { stop_price: String(input.stopPrice) } : {}),
  };
  const res = await deltaSignedRequest<Record<string, unknown>>(creds, 'PUT', '/v2/orders', { body }, fetchFn);
  if (!res.ok) {
    return { status: res.reauthRequired ? 401 : 400, body: { ok: false, reauthRequired: res.reauthRequired, error: res.error } };
  }
  return { status: 200, body: { ok: true, orderId: String(orderId), message: `Delta order ${orderId} modified.` } };
}

export async function cancelDeltaOrder(
  env: WorkerEnv,
  userId: string,
  orderIdRaw: string,
  productIdRaw: string | number,
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
): Promise<{ status: number; body: Record<string, unknown> }> {
  const creds = await getStoredDeltaCredentials(env, userId);
  if (!creds) {
    return { status: 401, body: { ok: false, reauthRequired: true, error: 'Delta Exchange API is not connected.' } };
  }
  const orderId = Number(orderIdRaw);
  const productId = Number(productIdRaw);
  if (!Number.isInteger(orderId) || orderId <= 0 || !Number.isInteger(productId) || productId <= 0) {
    return { status: 400, body: { ok: false, error: 'Valid numeric orderId and productId are required to cancel.' } };
  }
  const res = await deltaSignedRequest<Record<string, unknown>>(
    creds,
    'DELETE',
    '/v2/orders',
    { body: { id: orderId, product_id: productId } },
    fetchFn,
  );
  if (!res.ok) {
    return { status: res.reauthRequired ? 401 : 400, body: { ok: false, reauthRequired: res.reauthRequired, error: res.error } };
  }
  return { status: 200, body: { ok: true, orderId: String(orderId), message: `Delta order ${orderId} cancelled.` } };
}

export async function fetchDeltaOpenOrders(
  env: WorkerEnv,
  userId: string,
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
): Promise<{ status: number; body: Record<string, unknown> }> {
  const creds = await getStoredDeltaCredentials(env, userId);
  if (!creds) {
    return { status: 401, body: { ok: false, orders: [], reauthRequired: true, error: 'Delta Exchange is not connected.' } };
  }
  const res = await deltaSignedRequest<Array<Record<string, unknown>>>(
    creds,
    'GET',
    '/v2/orders',
    { queryString: '?state=open' },
    fetchFn,
  );
  if (!res.ok) {
    return { status: res.reauthRequired ? 401 : 400, body: { ok: false, orders: [], reauthRequired: res.reauthRequired, error: res.error } };
  }
  const rows = Array.isArray(res.data) ? res.data : [];
  const orders: DeltaOrderItem[] = rows.map((r) => ({
    orderId: String(r.id || ''),
    productId: Number(r.product_id ?? 0),
    symbol: String(r.product_symbol || ''),
    side: String(r.side || 'buy').toLowerCase() === 'sell' ? 'SELL' : 'BUY',
    orderType: String(r.order_type || 'limit_order'),
    size: Number(r.size ?? 0),
    unfilledSize: Number(r.unfilled_size ?? 0),
    limitPrice: r.limit_price ? Number(r.limit_price) : null,
    stopPrice: r.stop_price ? Number(r.stop_price) : null,
    state: String(r.state || 'open'),
    clientOrderId: r.client_order_id ? String(r.client_order_id) : undefined,
  }));
  return { status: 200, body: { ok: true, orders } };
}

export async function fetchDeltaPositions(
  env: WorkerEnv,
  userId: string,
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
): Promise<{ status: number; body: Record<string, unknown> }> {
  const creds = await getStoredDeltaCredentials(env, userId);
  if (!creds) {
    return { status: 401, body: { ok: false, positions: [], reauthRequired: true, error: 'Delta Exchange is not connected.' } };
  }
  const res = await deltaSignedRequest<Array<Record<string, unknown>>>(
    creds,
    'GET',
    '/v2/positions/margined',
    undefined,
    fetchFn,
  );
  if (!res.ok) {
    return { status: res.reauthRequired ? 401 : 400, body: { ok: false, positions: [], reauthRequired: res.reauthRequired, error: res.error } };
  }
  const rows = Array.isArray(res.data) ? res.data : [];
  const positions: DeltaPositionItem[] = rows
    .filter((r) => Number(r.size ?? 0) !== 0)
    .map((r, idx) => {
      const sz = Number(r.size ?? 0);
      return {
        positionId: String(r.product_id || `delta-pos-${idx}`),
        productId: Number(r.product_id ?? 0),
        symbol: String(r.product_symbol || ''),
        side: sz >= 0 ? 'BUY' : 'SELL',
        size: Math.abs(sz),
        entryPrice: Number(r.entry_price ?? 0),
        markPrice: Number.isFinite(Number(r.mark_price)) ? Number(r.mark_price) : undefined,
        unrealizedPnl: Number.isFinite(Number(r.unrealized_pnl)) ? Number(r.unrealized_pnl) : undefined,
        realizedPnl: Number.isFinite(Number(r.realized_pnl)) ? Number(r.realized_pnl) : undefined,
        margin: Number.isFinite(Number(r.margin)) ? Number(r.margin) : undefined,
        liquidationPrice: Number.isFinite(Number(r.liquidation_price)) ? Number(r.liquidation_price) : undefined,
      };
    });
  return { status: 200, body: { ok: true, positions } };
}
