/**
 * Frontend Client for CoinDCX Live API Real Trading (Spot & Perpetual Futures)
 * backed by Insiderview Cloud Edge Worker encrypted per-user vault (`/api/coindcx/*`).
 */

import type {
  CoinDcxInstrumentSpec,
  CoinDcxMarginCurrency,
  CoinDcxMarginMode,
  CoinDcxMarketType,
} from './trading/CoinDcxRealMath';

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

async function fetchCoinDcxClientWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = 12_000,
): Promise<Response> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    return await fetch(url, { ...init, signal: controller?.signal });
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

export async function fetchCoinDcxLiveStatus(
  workerUrl: string,
  authToken: string | null | undefined,
): Promise<CoinDcxLiveStatus | null> {
  if (!workerUrl || !authToken) return null;
  try {
    const res = await fetchCoinDcxClientWithTimeout(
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
    const json = (await res.json()) as { ok?: boolean; status?: CoinDcxLiveStatus };
    return json.ok && json.status ? json.status : null;
  } catch {
    return null;
  }
}

const INSTRUMENT_SPEC_CACHE_TTL_MS = 45_000;
const clientInstrumentSpecCache = new Map<string, { spec: CoinDcxInstrumentSpec; fetchedAtMs: number }>();

export function peekCachedCoinDcxInstrumentSpec(params: {
  marketType: CoinDcxMarketType;
  symbol: string;
  pair?: string;
  marginCurrency?: CoinDcxMarginCurrency;
}): CoinDcxInstrumentSpec | null {
  const key = `${params.marketType}::${(params.pair || params.symbol).toUpperCase()}::${params.marginCurrency || 'INR'}`;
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
  authToken: string | null | undefined,
  params: {
    marketType: CoinDcxMarketType;
    symbol: string;
    pair?: string;
    marginCurrency?: CoinDcxMarginCurrency;
  },
): Promise<CoinDcxInstrumentSpec | null> {
  if (!workerUrl || !authToken) return null;
  const cached = peekCachedCoinDcxInstrumentSpec(params);
  if (cached) return cached;
  const cacheKey = `${params.marketType}::${(params.pair || params.symbol).toUpperCase()}::${params.marginCurrency || 'INR'}`;
  try {
    const qs = new URLSearchParams({
      marketType: params.marketType,
      symbol: params.symbol,
    });
    if (params.pair) qs.set('pair', params.pair);
    if (params.marginCurrency) qs.set('marginCurrency', params.marginCurrency);
    const res = await fetchCoinDcxClientWithTimeout(
      `${cleanBase(workerUrl)}/api/coindcx/instrument?${qs.toString()}`,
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
    const json = (await res.json()) as { ok?: boolean; spec?: CoinDcxInstrumentSpec };
    if (json.ok && json.spec) {
      clientInstrumentSpecCache.set(cacheKey, { spec: json.spec, fetchedAtMs: Date.now() });
      return json.spec;
    }
    return null;
  } catch {
    return null;
  }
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
  },
): Promise<{ ok: boolean; message?: string; error?: string; status?: CoinDcxLiveStatus }> {
  try {
    const res = await fetchCoinDcxClientWithTimeout(
      `${cleanBase(workerUrl)}/api/coindcx/connect`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
          Accept: 'application/json',
        },
        body: JSON.stringify(params),
      },
      15_000,
    );
    const json = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      message?: string;
      error?: string;
      status?: CoinDcxLiveStatus;
    };
    return {
      ok: Boolean(res.ok && json.ok),
      message: json.message,
      error: json.error || (!res.ok ? `HTTP ${res.status}` : undefined),
      status: json.status,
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
): Promise<{ ok: boolean; status?: CoinDcxLiveStatus; error?: string }> {
  try {
    const res = await fetchCoinDcxClientWithTimeout(
      `${cleanBase(workerUrl)}/api/coindcx/preferences`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
          Accept: 'application/json',
        },
        body: JSON.stringify(params),
      },
      10_000,
    );
    const json = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      status?: CoinDcxLiveStatus;
      error?: string;
    };
    return { ok: Boolean(res.ok && json.ok), status: json.status, error: json.error };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to update CoinDCX preferences.' };
  }
}

export async function disconnectCoinDcxLiveApi(
  workerUrl: string,
  authToken: string,
): Promise<{ ok: boolean; message?: string; error?: string }> {
  try {
    const res = await fetchCoinDcxClientWithTimeout(
      `${cleanBase(workerUrl)}/api/coindcx/disconnect`,
      {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${authToken}`,
          Accept: 'application/json',
        },
      },
      10_000,
    );
    const json = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string; error?: string };
    return { ok: Boolean(res.ok && json.ok), message: json.message, error: json.error };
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
    const res = await fetchCoinDcxClientWithTimeout(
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
    if (!res.ok) return null;
    return (await res.json()) as CoinDcxLiveAccount;
  } catch {
    return null;
  }
}

export async function submitCoinDcxLiveOrder(
  workerUrl: string,
  authToken: string,
  order: CoinDcxPlaceOrderRequest,
): Promise<CoinDcxPlaceOrderResponse> {
  try {
    const res = await fetchCoinDcxClientWithTimeout(
      `${cleanBase(workerUrl)}/api/coindcx/order`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
          Accept: 'application/json',
        },
        body: JSON.stringify(order),
      },
      16_000,
    );
    const json = (await res.json().catch(() => ({}))) as CoinDcxPlaceOrderResponse;
    return {
      ...json,
      ok: Boolean(res.ok && json.ok),
      error: json.error || (!res.ok ? `Order rejected (HTTP ${res.status})` : undefined),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error placing CoinDCX order.' };
  }
}

export async function exitCoinDcxLivePosition(
  workerUrl: string,
  authToken: string,
  positionId: string,
): Promise<{ ok: boolean; message?: string; error?: string }> {
  try {
    const res = await fetchCoinDcxClientWithTimeout(
      `${cleanBase(workerUrl)}/api/coindcx/position/exit`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
          Accept: 'application/json',
        },
        body: JSON.stringify({ positionId }),
      },
      15_000,
    );
    const json = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string; error?: string };
    return { ok: Boolean(res.ok && json.ok), message: json.message, error: json.error };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to exit position.' };
  }
}

export async function updateCoinDcxLivePositionTpSl(
  workerUrl: string,
  authToken: string,
  params: { positionId: string; slPrice?: number | null; tpPrice?: number | null },
): Promise<{ ok: boolean; message?: string; error?: string }> {
  try {
    const res = await fetchCoinDcxClientWithTimeout(
      `${cleanBase(workerUrl)}/api/coindcx/position/tpsl`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
          Accept: 'application/json',
        },
        body: JSON.stringify(params),
      },
      15_000,
    );
    const json = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string; error?: string };
    return { ok: Boolean(res.ok && json.ok), message: json.message, error: json.error };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to update TP/SL.' };
  }
}

export async function cancelCoinDcxLiveOrderRequest(
  workerUrl: string,
  authToken: string,
  params: { orderId: string; marketType?: CoinDcxMarketType },
): Promise<{ ok: boolean; message?: string; error?: string }> {
  try {
    const res = await fetchCoinDcxClientWithTimeout(
      `${cleanBase(workerUrl)}/api/coindcx/order/cancel`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
          Accept: 'application/json',
        },
        body: JSON.stringify(params),
      },
      15_000,
    );
    const json = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string; error?: string };
    return { ok: Boolean(res.ok && json.ok), message: json.message, error: json.error };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to cancel order.' };
  }
}
