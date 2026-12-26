/**
 * Frontend Client for Delta Exchange India v2 Live Crypto Futures & Options
 * (HMAC-SHA256 signed via Cloudflare Worker per-user AES-256-GCM Vault).
 */

export type DeltaEnvironment = 'india' | 'global';

export interface DeltaLiveStatus {
  connected: boolean;
  verified: boolean;
  maskedKey: string | null;
  environment: DeltaEnvironment;
  defaultLeverage: number;
  connectedAtMs: number | null;
  updatedAtMs: number | null;
}

export interface DeltaWalletBalance {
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

function cleanBase(workerUrl: string): string {
  return workerUrl.trim().replace(/\/+$/, '');
}

export async function fetchDeltaLiveStatus(
  workerUrl: string,
  authToken: string,
  fetchFn: typeof fetch = fetch,
): Promise<DeltaLiveStatus | null> {
  if (!workerUrl || !authToken) return null;
  try {
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/delta/status`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${authToken}`, Accept: 'application/json' },
    });
    if (!r.ok) return null;
    const j = (await r.json()) as { ok?: boolean; status?: DeltaLiveStatus };
    return j.ok && j.status ? j.status : null;
  } catch {
    return null;
  }
}

export async function connectDeltaExchangeApi(
  workerUrl: string,
  authToken: string,
  payload: {
    apiKey: string;
    apiSecret: string;
    environment?: DeltaEnvironment;
    defaultLeverage?: number;
  },
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; status?: DeltaLiveStatus; message?: string; error?: string }> {
  try {
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/delta/connect`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const j = (await r.json().catch(() => ({}))) as {
      ok?: boolean;
      status?: DeltaLiveStatus;
      message?: string;
      error?: string;
    };
    return {
      ok: Boolean(r.ok && j.ok),
      status: j.status,
      message: j.message,
      error: j.error || (!r.ok ? `HTTP ${r.status}` : undefined),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Delta connection failed.' };
  }
}

export async function disconnectDeltaExchangeApi(
  workerUrl: string,
  authToken: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/delta/disconnect`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${authToken}` },
    });
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    return { ok: Boolean(r.ok && j.ok), error: j.error };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Delta disconnect failed.' };
  }
}

export async function fetchDeltaBalances(
  workerUrl: string,
  authToken: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; balances: DeltaWalletBalance[]; error?: string }> {
  try {
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/delta/balances`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${authToken}`, Accept: 'application/json' },
    });
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; balances?: DeltaWalletBalance[]; error?: string };
    return { ok: Boolean(r.ok && j.ok), balances: Array.isArray(j.balances) ? j.balances : [], error: j.error };
  } catch (err) {
    return { ok: false, balances: [], error: err instanceof Error ? err.message : 'Failed to fetch Delta balances.' };
  }
}

export async function placeDeltaExchangeOrder(
  workerUrl: string,
  authToken: string,
  payload: {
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
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; orderId?: string; productId?: number; message?: string; error?: string }> {
  try {
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/delta/order`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const j = (await r.json().catch(() => ({}))) as {
      ok?: boolean;
      orderId?: string;
      productId?: number;
      message?: string;
      error?: string;
    };
    return {
      ok: Boolean(r.ok && j.ok),
      orderId: j.orderId,
      productId: j.productId,
      message: j.message,
      error: j.error || (!r.ok ? `HTTP ${r.status}` : undefined),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Delta order failed.' };
  }
}

export async function modifyDeltaExchangeOrder(
  workerUrl: string,
  authToken: string,
  payload: { orderId: string; productId: number; size?: number; limitPrice?: number; stopPrice?: number },
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; orderId?: string; message?: string; error?: string }> {
  try {
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/delta/order`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; orderId?: string; message?: string; error?: string };
    return { ok: Boolean(r.ok && j.ok), orderId: j.orderId, message: j.message, error: j.error };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Delta modify failed.' };
  }
}

export async function cancelDeltaExchangeOrder(
  workerUrl: string,
  authToken: string,
  orderId: string,
  productId: number,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; message?: string; error?: string }> {
  try {
    const r = await fetchFn(
      `${cleanBase(workerUrl)}/api/delta/order?orderId=${encodeURIComponent(orderId)}&productId=${encodeURIComponent(String(productId))}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${authToken}` },
      },
    );
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; message?: string; error?: string };
    return { ok: Boolean(r.ok && j.ok), message: j.message, error: j.error };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Delta cancel failed.' };
  }
}

export async function fetchDeltaOrders(
  workerUrl: string,
  authToken: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; orders: DeltaOrderItem[]; error?: string }> {
  try {
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/delta/orders`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${authToken}`, Accept: 'application/json' },
    });
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; orders?: DeltaOrderItem[]; error?: string };
    return { ok: Boolean(r.ok && j.ok), orders: Array.isArray(j.orders) ? j.orders : [], error: j.error };
  } catch (err) {
    return { ok: false, orders: [], error: err instanceof Error ? err.message : 'Failed to fetch Delta orders.' };
  }
}

export async function fetchDeltaPositionsList(
  workerUrl: string,
  authToken: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; positions: DeltaPositionItem[]; error?: string }> {
  try {
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/delta/positions`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${authToken}`, Accept: 'application/json' },
    });
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; positions?: DeltaPositionItem[]; error?: string };
    return { ok: Boolean(r.ok && j.ok), positions: Array.isArray(j.positions) ? j.positions : [], error: j.error };
  } catch (err) {
    return { ok: false, positions: [], error: err instanceof Error ? err.message : 'Failed to fetch Delta positions.' };
  }
}
