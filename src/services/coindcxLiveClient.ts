/**
 * Frontend Client for CoinDCX Live API Real Trading (Spot & Perpetual Futures)
 * backed by Insiderview Cloud Edge Worker encrypted per-user vault (`/api/coindcx/*`).
 */

import { sharedCloudSyncClient } from './cloudSyncClient';
import type {
  CoinDcxInstrumentSpec,
  CoinDcxMarginCurrency,
  CoinDcxMarginMode,
  CoinDcxMarketType,
} from './trading/CoinDcxRealMath';

function getClientDeviceHeader(): Record<string, string> {
  const deviceId = sharedCloudSyncClient.getState().deviceId;
  return deviceId ? { 'X-Device-Id': deviceId } : {};
}

export type {
  CoinDcxInstrumentSpec,
  CoinDcxMarginCurrency,
  CoinDcxMarginMode,
  CoinDcxMarketType,
};

export interface CoinDcxLiveStatus {
  connected: boolean;
  verified: boolean;
  maskedKey: string | null;
  clientLabel: string | null;
  defaultMarginCurrency: CoinDcxMarginCurrency;
  defaultLeverage: number;
  defaultMarginMode: CoinDcxMarginMode;
  connectedAtMs: number | null;
  updatedAtMs: number | null;
  withdrawOffAttested?: boolean;
}

export interface SecurityTradingRiskCaps {
  enabled: boolean;
  maxOrderNotionalInr: number | null;
  maxDailyOrderNotionalInr: number | null;
  maxDailyOrders: number | null;
  maxLeverage: number | null;
  cooldownUntilMs: number;
  killSwitchActive: boolean;
  withdrawOffAttested: boolean;
  withdrawAttestedAtMs: number | null;
  updatedAtMs: number | null;
  todayOrderCount: number;
  todayNotionalInr: number;
  vaultIsolationMode: 'dedicated_vmk' | 'legacy_jwt_fallback';
}

export interface SecurityAuditLogEntry {
  id: string;
  seq: number;
  eventType: string;
  severity: 'info' | 'warn' | 'critical';
  summary: string;
  metadata: Record<string, unknown> | null;
  ipHash: string | null;
  deviceId: string | null;
  prevHash: string;
  entryHash: string;
  createdAtMs: number;
}

export interface CoinDcxSpotBalance {
  currency: string;
  available: number;
  locked: number;
  total: number;
}

export interface CoinDcxFuturesWallet {
  id: string;
  currency: string;
  balance: number;
  lockedBalance: number;
  crossOrderMargin: number;
  crossUserMargin: number;
}

export interface CoinDcxFuturesPosition {
  id: string;
  pair: string;
  symbol: string;
  side: 'LONG' | 'SHORT';
  quantity: number;
  avgPrice: number;
  markPrice: number;
  liquidationPrice: number | null;
  leverage: number;
  marginMode: CoinDcxMarginMode;
  lockedMargin: number;
  marginCurrency: string;
  settlementRate: number;
  unrealizedPnl: number | null;
  unrealizedPnlUsdt: number | null;
  roePct: number | null;
  takeProfitTrigger: number | null;
  stopLossTrigger: number | null;
  updatedAtMs: number;
}

export interface CoinDcxLiveOrder {
  id: string;
  marketType: CoinDcxMarketType;
  pair: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  orderType: string;
  status: string;
  price: number;
  stopPrice: number | null;
  quantity: number;
  remainingQuantity: number;
  leverage: number | null;
  marginCurrency: string | null;
  createdAtMs: number;
}

export interface CoinDcxLiveAccount {
  ok: boolean;
  connected: boolean;
  usdtInrRate: number | null;
  spotBalances: CoinDcxSpotBalance[];
  futuresWallets: CoinDcxFuturesWallet[];
  positions: CoinDcxFuturesPosition[];
  orders: CoinDcxLiveOrder[];
  fetchedAtMs: number;
  warnings: string[];
  error?: string;
}

export interface CoinDcxPlaceOrderRequest {
  marketType: CoinDcxMarketType;
  symbol: string;
  pair?: string;
  side: 'BUY' | 'SELL';
  orderType: 'MARKET' | 'LIMIT';
  quantity: number;
  price?: number;
  leverage?: number;
  marginCurrency?: CoinDcxMarginCurrency;
  marginMode?: CoinDcxMarginMode;
  slPrice?: number | null;
  tpPrice?: number | null;
  clientOrderId?: string;
}

export interface CoinDcxPlaceOrderResponse {
  ok: boolean;
  orderId?: string;
  clientOrderId?: string;
  marketType?: CoinDcxMarketType;
  pair?: string;
  side?: 'BUY' | 'SELL';
  orderType?: 'MARKET' | 'LIMIT';
  quantity?: number;
  price?: number | null;
  leverage?: number;
  marginCurrency?: CoinDcxMarginCurrency;
  marginMode?: CoinDcxMarginMode;
  statusText?: string;
  tpSlAttached?: boolean;
  tpSlWarning?: string;
  error?: string;
}

export const COINDCX_API_DASHBOARD_URL = 'https://coindcx.com/api-dashboard';

export function resolveCoinDcxLiveMarketType(entry: {
  id?: string;
  provider?: string;
  productType?: string;
}): CoinDcxMarketType | null {
  const id = String(entry.id || '').toUpperCase();
  const prov = String(entry.provider || '').toUpperCase();
  const pt = String(entry.productType || '').toUpperCase();
  if (pt === 'OPTIONS' || id.startsWith('COINDCX_OPT:') || id.startsWith('NSE_OPT:')) {
    return null;
  }
  if (prov === 'COINDCX_FUTURES' || id.startsWith('COINDCX_FUTURES:') || id.startsWith('COINDCX:FUTURES:')) {
    return 'FUTURES';
  }
  if (prov === 'COINDCX_SPOT' || id.startsWith('COINDCX_SPOT:') || id.startsWith('COINDCX:SPOT:')) {
    return 'SPOT';
  }
  return null;
}

function cleanBase(workerUrl: string): string {
  return workerUrl.trim().replace(/\/+$/, '');
}

async function fetchCoinDcxJsonWithTimeout<T>(
  url: string,
  init: RequestInit = {},
  timeoutMs = 12_000,
): Promise<{ ok: boolean; status: number; data: T | null }> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const externalSignal = init.signal;
  const onExternalAbort = () => controller?.abort();
  if (externalSignal && controller) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetch(url, { ...init, signal: controller?.signal ?? externalSignal });
    const data = (await res.json().catch(() => null)) as T | null;
    return { ok: res.ok, status: res.status, data };
  } finally {
    if (timer !== null) clearTimeout(timer);
    if (externalSignal && controller) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

export async function fetchCoinDcxLiveStatus(
  workerUrl: string,
  authToken: string | null | undefined,
): Promise<CoinDcxLiveStatus | null> {
  if (!workerUrl || !authToken) return null;
  try {
    const res = await fetchCoinDcxJsonWithTimeout<{ ok?: boolean; status?: CoinDcxLiveStatus }>(
      `${cleanBase(workerUrl)}/api/coindcx/status`,
      {
        headers: {
          Authorization: `Bearer ${authToken}`,
          Accept: 'application/json',
        },
        cache: 'no-store',
      },
      10_000,
    );
    if (!res.ok) return null;
    return res.data?.ok && res.data.status ? res.data.status : null;
  } catch {
    return null;
  }
}

const INSTRUMENT_SPEC_CACHE_TTL_MS = 45_000;
const MAX_CLIENT_SPEC_CACHE_ENTRIES = 100;
const clientInstrumentSpecCache = new Map<string, { spec: CoinDcxInstrumentSpec; fetchedAtMs: number }>();
const inFlightSpecRequests = new Map<string, Promise<CoinDcxInstrumentSpec | null>>();

function buildSpecCacheKey(params: {
  marketType: CoinDcxMarketType;
  symbol: string;
  pair?: string;
  marginCurrency?: CoinDcxMarginCurrency;
}): string {
  const cleanPair = (params.pair || params.symbol)
    .replace(/^COINDCX_(?:FUTURES|SPOT):/i, '')
    .trim()
    .toUpperCase();
  const ccy = params.marketType === 'FUTURES' ? params.marginCurrency || 'INR' : 'SPOT';
  return `${params.marketType}::${cleanPair}::${ccy}`;
}

export function peekCachedCoinDcxInstrumentSpec(params: {
  marketType: CoinDcxMarketType;
  symbol: string;
  pair?: string;
  marginCurrency?: CoinDcxMarginCurrency;
}): CoinDcxInstrumentSpec | null {
  const key = buildSpecCacheKey(params);
  const hit = clientInstrumentSpecCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.fetchedAtMs >= INSTRUMENT_SPEC_CACHE_TTL_MS) {
    clientInstrumentSpecCache.delete(key);
    return null;
  }
  return hit.spec;
}

export async function fetchCoinDcxInstrumentSpecClient(
  workerUrl: string,
  _authToken: string | null | undefined,
  params: {
    marketType: CoinDcxMarketType;
    symbol: string;
    pair?: string;
    marginCurrency?: CoinDcxMarginCurrency;
  },
): Promise<CoinDcxInstrumentSpec | null> {
  if (!workerUrl) return null;
  const cached = peekCachedCoinDcxInstrumentSpec(params);
  if (cached) return cached;
  const cacheKey = buildSpecCacheKey(params);
  const pending = inFlightSpecRequests.get(cacheKey);
  if (pending) return pending;

  const task = (async () => {
    try {
      const qs = new URLSearchParams({
        marketType: params.marketType,
        symbol: params.symbol,
      });
      if (params.pair) qs.set('pair', params.pair);
      if (params.marketType === 'FUTURES' && params.marginCurrency) {
        qs.set('marginCurrency', params.marginCurrency);
      }
      // Public endpoint — omit Authorization so Cloudflare Edge L1 cache absorbs repeated lookups cleanly
      const res = await fetchCoinDcxJsonWithTimeout<{ ok?: boolean; spec?: CoinDcxInstrumentSpec }>(
        `${cleanBase(workerUrl)}/api/coindcx/instrument?${qs.toString()}`,
        {
          headers: { Accept: 'application/json' },
          cache: 'no-store',
        },
        10_000,
      );
      if (!res.ok) return null;
      const spec = res.data?.ok && res.data.spec ? res.data.spec : null;
      if (spec && spec.source === 'COINDCX_LIVE_SPEC') {
        if (clientInstrumentSpecCache.size >= MAX_CLIENT_SPEC_CACHE_ENTRIES) {
          const oldest = clientInstrumentSpecCache.keys().next().value;
          if (oldest) clientInstrumentSpecCache.delete(oldest);
        }
        clientInstrumentSpecCache.set(cacheKey, { spec, fetchedAtMs: Date.now() });
      }
      return spec;
    } catch {
      return null;
    } finally {
      inFlightSpecRequests.delete(cacheKey);
    }
  })();

  inFlightSpecRequests.set(cacheKey, task);
  return task;
}

export async function connectCoinDcxLiveApi(
  workerUrl: string,
  authToken: string,
  params: {
    apiKey: string;
    apiSecret: string;
    defaultMarginCurrency?: CoinDcxMarginCurrency;
    defaultLeverage?: number;
    defaultMarginMode?: CoinDcxMarginMode;
    withdrawDisabledConfirmed?: boolean;
  },
  extraHeaders?: Record<string, string>,
): Promise<{ ok: boolean; message?: string; error?: string; status?: CoinDcxLiveStatus }> {
  try {
    const res = await fetchCoinDcxJsonWithTimeout<{
      ok?: boolean;
      message?: string;
      error?: string;
      status?: CoinDcxLiveStatus;
    }>(
      `${cleanBase(workerUrl)}/api/coindcx/connect`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
          Accept: 'application/json',
          ...getClientDeviceHeader(),
          ...(extraHeaders || {}),
        },
        body: JSON.stringify(params),
      },
      15_000,
    );
    const json = res.data;
    return {
      ok: Boolean(res.ok && json?.ok),
      message: json?.message,
      error: json?.error || (!res.ok ? `HTTP ${res.status}` : undefined),
      status: json?.status,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error connecting CoinDCX.' };
  }
}

export async function updateCoinDcxLivePrefs(
  workerUrl: string,
  authToken: string,
  params: {
    defaultMarginCurrency?: CoinDcxMarginCurrency;
    defaultLeverage?: number;
    defaultMarginMode?: CoinDcxMarginMode;
  },
  extraHeaders?: Record<string, string>,
): Promise<{ ok: boolean; status?: CoinDcxLiveStatus; error?: string }> {
  try {
    const res = await fetchCoinDcxJsonWithTimeout<{
      ok?: boolean;
      status?: CoinDcxLiveStatus;
      error?: string;
    }>(
      `${cleanBase(workerUrl)}/api/coindcx/preferences`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
          Accept: 'application/json',
          ...(extraHeaders || {}),
        },
        body: JSON.stringify(params),
      },
      10_000,
    );
    const json = res.data;
    return {
      ok: Boolean(res.ok && json?.ok),
      status: json?.status,
      error: json?.error || (!res.ok ? `Failed to update preferences (HTTP ${res.status}).` : undefined),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to update CoinDCX preferences.' };
  }
}

export async function disconnectCoinDcxLiveApi(
  workerUrl: string,
  authToken: string,
): Promise<{ ok: boolean; message?: string; error?: string }> {
  try {
    const res = await fetchCoinDcxJsonWithTimeout<{ ok?: boolean; message?: string; error?: string }>(
      `${cleanBase(workerUrl)}/api/coindcx/disconnect`,
      {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${authToken}`,
          Accept: 'application/json',
          ...getClientDeviceHeader(),
        },
      },
      10_000,
    );
    const json = res.data;
    return {
      ok: Boolean(res.ok && json?.ok),
      message: json?.message,
      error: json?.error || (!res.ok ? `Failed to disconnect CoinDCX (HTTP ${res.status}).` : undefined),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error disconnecting CoinDCX.' };
  }
}

export async function fetchCoinDcxLiveAccountSnapshot(
  workerUrl: string,
  authToken: string | null | undefined,
  opts?: { spotMarket?: string },
): Promise<CoinDcxLiveAccount | null> {
  if (!workerUrl || !authToken) return null;
  try {
    const qs = opts?.spotMarket ? `?spotMarket=${encodeURIComponent(opts.spotMarket)}` : '';
    const res = await fetchCoinDcxJsonWithTimeout<CoinDcxLiveAccount>(
      `${cleanBase(workerUrl)}/api/coindcx/account${qs}`,
      {
        headers: {
          Authorization: `Bearer ${authToken}`,
          Accept: 'application/json',
        },
        cache: 'no-store',
      },
      12_000,
    );
    if (!res.ok || !res.data?.ok) return null;
    return res.data;
  } catch {
    return null;
  }
}

export async function submitCoinDcxLiveOrder(
  workerUrl: string,
  authToken: string,
  order: CoinDcxPlaceOrderRequest,
  extraHeaders?: Record<string, string>,
): Promise<CoinDcxPlaceOrderResponse> {
  try {
    const res = await fetchCoinDcxJsonWithTimeout<CoinDcxPlaceOrderResponse>(
      `${cleanBase(workerUrl)}/api/coindcx/order`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
          Accept: 'application/json',
          ...getClientDeviceHeader(),
          ...(extraHeaders || {}),
        },
        body: JSON.stringify(order),
      },
      16_000,
    );
    const json = res.data || ({} as CoinDcxPlaceOrderResponse);
    return {
      ...json,
      ok: Boolean(res.ok && json.ok),
      error: json.error || (!res.ok ? `Order rejected (HTTP ${res.status})` : undefined),
    };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return {
        ok: false,
        error: 'Order request timed out — check Open Orders & Positions before retrying to avoid duplicate orders.',
      };
    }
    return { ok: false, error: err instanceof Error ? err.message : 'Network error placing CoinDCX order.' };
  }
}

export async function exitCoinDcxLivePosition(
  workerUrl: string,
  authToken: string,
  positionId: string,
): Promise<{ ok: boolean; message?: string; error?: string }> {
  try {
    const res = await fetchCoinDcxJsonWithTimeout<{ ok?: boolean; message?: string; error?: string }>(
      `${cleanBase(workerUrl)}/api/coindcx/position/exit`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
          Accept: 'application/json',
          ...getClientDeviceHeader(),
        },
        body: JSON.stringify({ positionId }),
      },
      15_000,
    );
    const json = res.data;
    return {
      ok: Boolean(res.ok && json?.ok),
      message: json?.message,
      error: json?.error || (!res.ok ? `Failed to exit position (HTTP ${res.status}).` : undefined),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to exit position.' };
  }
}

export async function updateCoinDcxLivePositionTpSl(
  workerUrl: string,
  authToken: string,
  params: { positionId: string; pair?: string; slPrice?: number | null; tpPrice?: number | null },
  extraHeaders?: Record<string, string>,
): Promise<{ ok: boolean; message?: string; error?: string }> {
  try {
    const res = await fetchCoinDcxJsonWithTimeout<{ ok?: boolean; message?: string; error?: string }>(
      `${cleanBase(workerUrl)}/api/coindcx/position/tpsl`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
          Accept: 'application/json',
          ...getClientDeviceHeader(),
          ...(extraHeaders || {}),
        },
        body: JSON.stringify(params),
      },
      15_000,
    );
    const json = res.data;
    return {
      ok: Boolean(res.ok && json?.ok),
      message: json?.message,
      error: json?.error || (!res.ok ? `Failed to update TP/SL (HTTP ${res.status}).` : undefined),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to update TP/SL.' };
  }
}

export async function cancelCoinDcxLiveOrderRequest(
  workerUrl: string,
  authToken: string,
  params: { orderId: string; marketType?: CoinDcxMarketType },
  extraHeaders?: Record<string, string>,
): Promise<{ ok: boolean; message?: string; error?: string }> {
  try {
    const res = await fetchCoinDcxJsonWithTimeout<{ ok?: boolean; message?: string; error?: string }>(
      `${cleanBase(workerUrl)}/api/coindcx/order/cancel`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
          Accept: 'application/json',
          ...getClientDeviceHeader(),
          ...(extraHeaders || {}),
        },
        body: JSON.stringify(params),
      },
      15_000,
    );
    const json = res.data;
    return {
      ok: Boolean(res.ok && json?.ok),
      message: json?.message,
      error: json?.error || (!res.ok ? `Failed to cancel order (HTTP ${res.status}).` : undefined),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to cancel order.' };
  }
}

export type SecurityRiskCapsFetchResult =
  | { ok: true; caps: SecurityTradingRiskCaps }
  | { ok: false; status?: number; error: string };

export async function fetchSecurityRiskCaps(
  workerUrl: string,
  authToken: string | null | undefined,
): Promise<SecurityRiskCapsFetchResult> {
  if (!workerUrl || !authToken) {
    return { ok: false, error: 'Sign in required to load server risk caps.' };
  }
  const exec = (token: string) =>
    fetchCoinDcxJsonWithTimeout<{ ok?: boolean; caps?: SecurityTradingRiskCaps; error?: string }>(
      `${cleanBase(workerUrl)}/api/security/risk-caps`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          ...getClientDeviceHeader(),
        },
        cache: 'no-store',
      },
      10_000,
    );
  try {
    let res = await exec(authToken);
    if (res.status === 401 && sharedCloudSyncClient.getState().refreshToken) {
      const refreshed = await sharedCloudSyncClient.refreshSession();
      if (refreshed) res = await exec(refreshed);
    }
    if (!res.ok || !res.data?.ok || !res.data.caps) {
      return {
        ok: false,
        status: res.status,
        error: res.data?.error || `Failed to load risk caps (HTTP ${res.status}).`,
      };
    }
    return { ok: true, caps: res.data.caps };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error loading risk caps.' };
  }
}

export async function updateSecurityRiskCaps(
  workerUrl: string,
  authToken: string,
  params: {
    enabled?: boolean;
    maxOrderNotionalInr?: number | null;
    maxDailyOrderNotionalInr?: number | null;
    maxDailyOrders?: number | null;
    maxLeverage?: number | null;
    killSwitchHours?: number | null;
  },
  extraHeaders?: Record<string, string>,
): Promise<{ ok: boolean; caps?: SecurityTradingRiskCaps; error?: string }> {
  const exec = (token: string) =>
    fetchCoinDcxJsonWithTimeout<{
      ok?: boolean;
      caps?: SecurityTradingRiskCaps;
      error?: string;
    }>(
      `${cleanBase(workerUrl)}/api/security/risk-caps`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          ...getClientDeviceHeader(),
          ...(extraHeaders || {}),
        },
        body: JSON.stringify(params),
      },
      12_000,
    );
  try {
    let res = await exec(authToken);
    if (res.status === 401 && sharedCloudSyncClient.getState().refreshToken) {
      const refreshed = await sharedCloudSyncClient.refreshSession();
      if (refreshed) res = await exec(refreshed);
    }
    const json = res.data;
    return {
      ok: Boolean(res.ok && json?.ok),
      caps: json?.caps,
      error: json?.error || (!res.ok ? `Failed to update risk caps (HTTP ${res.status}).` : undefined),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error updating risk caps.' };
  }
}

export type SecurityAuditLogFetchResult =
  | {
      ok: true;
      events: SecurityAuditLogEntry[];
      chainValid: boolean;
      verifiedCount: number;
      vaultIsolationMode?: 'dedicated_vmk' | 'legacy_jwt_fallback';
    }
  | {
      ok: false;
      status?: number;
      error: string;
    };

export async function fetchSecurityAuditLog(
  workerUrl: string,
  authToken: string | null | undefined,
  limit = 25,
): Promise<SecurityAuditLogFetchResult> {
  if (!workerUrl || !authToken) {
    return { ok: false, error: 'Sign in required to verify audit log.' };
  }
  const exec = (token: string) =>
    fetchCoinDcxJsonWithTimeout<{
      ok?: boolean;
      events?: SecurityAuditLogEntry[];
      chainValid?: boolean;
      verifiedCount?: number;
      vaultIsolationMode?: 'dedicated_vmk' | 'legacy_jwt_fallback';
      error?: string;
    }>(
      `${cleanBase(workerUrl)}/api/security/audit-log?limit=${encodeURIComponent(String(limit))}`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          ...getClientDeviceHeader(),
        },
        cache: 'no-store',
      },
      10_000,
    );
  try {
    let res = await exec(authToken);
    if (res.status === 401 && sharedCloudSyncClient.getState().refreshToken) {
      const refreshed = await sharedCloudSyncClient.refreshSession();
      if (refreshed) res = await exec(refreshed);
    }
    if (!res.ok || !res.data?.ok) {
      return {
        ok: false,
        status: res.status,
        error: res.data?.error || `Audit log verification failed (HTTP ${res.status}).`,
      };
    }
    return {
      ok: true,
      events: Array.isArray(res.data.events) ? res.data.events : [],
      chainValid: Boolean(res.data.chainValid),
      verifiedCount: Number(res.data.verifiedCount || 0),
      vaultIsolationMode: res.data.vaultIsolationMode,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error loading audit log.' };
  }
}
