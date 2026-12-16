/**
 * Typed client for the Centralized FYERS API v3 Auto-Token Cloud Hub
 * hosted on the Insiderview Cloudflare Worker (`/api/fyers/*` and `/api/market/depth`).
 *
 * Shared across Desktop, Web PWA, and Android Mobile APK so connecting FYERS once
 * powers automatic daily TOTP token refresh and live NSE data across all 3 platforms.
 */

export interface FyersCentralStatus {
  configured: boolean;
  source: 'env_secrets' | 'cloud_vault' | 'none';
  connected: boolean;
  fyersIdMasked: string | null;
  appIdMasked: string | null;
  redirectUri?: string | null;
  hasRefreshToken?: boolean;
  refreshTokenExpiresAtIso?: string | null;
  expiresAtIso: string | null;
  generatedAtMs: number | null;
  lastError: string | null;
  rateLimitedUntilMs: number | null;
}

export interface FyersCentralOAuthStartResponse {
  ok: boolean;
  authUrl?: string;
  redirectUri?: string;
  isWorkerCallback?: boolean;
  workerCallbackUrl?: string;
  error?: string;
}

export interface FyersCentralConfigInput {
  appId: string;
  secretKey?: string;
  fyersId?: string;
  pin?: string;
  totpKey?: string;
  redirectUri?: string;
  accessToken?: string;
}

export interface FyersCentralDepthLevel {
  orders: number;
  qty: number;
  price: number;
}

export interface FyersCentralDepthResponse {
  ok: true;
  provider: 'FYERS';
  symbol: string;
  fyersSymbol: string;
  ltp: number;
  open: number;
  high: number;
  low: number;
  prevClose: number;
  change: number;
  changePct: number;
  totalBidQty: number;
  totalAskQty: number;
  bidPct: number;
  askPct: number;
  bids: FyersCentralDepthLevel[];
  asks: FyersCentralDepthLevel[];
  isEstimatedDepth: false;
  source: 'FYERS_V3_L2';
  updatedAtMs: number;
}

function cleanBaseUrl(rawUrl: string): string {
  return String(rawUrl || '').trim().replace(/\/+$/, '');
}

export async function fetchFyersCentralStatus(
  serverUrl: string,
  signal?: AbortSignal,
): Promise<FyersCentralStatus | null> {
  const base = cleanBaseUrl(serverUrl);
  if (!base || typeof fetch !== 'function') return null;
  try {
    const res = await fetch(`${base}/api/fyers/status`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Partial<FyersCentralStatus> & { ok?: boolean };
    if (!data || typeof data.configured !== 'boolean') return null;
    return {
      configured: Boolean(data.configured),
      source: data.source === 'env_secrets' || data.source === 'cloud_vault' ? data.source : 'none',
      connected: Boolean(data.connected),
      fyersIdMasked: data.fyersIdMasked ?? null,
      appIdMasked: data.appIdMasked ?? null,
      redirectUri: data.redirectUri ?? null,
      hasRefreshToken: Boolean(data.hasRefreshToken),
      refreshTokenExpiresAtIso: data.refreshTokenExpiresAtIso ?? null,
      expiresAtIso: data.expiresAtIso ?? null,
      generatedAtMs: typeof data.generatedAtMs === 'number' ? data.generatedAtMs : null,
      lastError: data.lastError ?? null,
      rateLimitedUntilMs: typeof data.rateLimitedUntilMs === 'number' ? data.rateLimitedUntilMs : null,
    };
  } catch {
    return null;
  }
}

export async function saveFyersCentralConfig(
  serverUrl: string,
  jwtToken: string,
  input: FyersCentralConfigInput,
): Promise<{ ok: boolean; message: string; status?: FyersCentralStatus }> {
  const base = cleanBaseUrl(serverUrl);
  if (!base) return { ok: false, message: 'Cloud Sync server URL is not configured.' };
  if (!jwtToken) return { ok: false, message: 'Please sign in to Insiderview Cloud Sync first.' };

  try {
    const res = await fetch(`${base}/api/fyers/central-config`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${jwtToken}`,
      },
      body: JSON.stringify(input),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      message?: string;
      error?: string;
      status?: FyersCentralStatus;
    };
    return {
      ok: Boolean(res.ok && data.ok),
      message: data.message || data.error || (res.ok ? 'Central FYERS Hub connected.' : `HTTP ${res.status}`),
      status: data.status,
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : 'Network error connecting to Central FYERS Hub.',
    };
  }
}

export async function refreshFyersCentralToken(
  serverUrl: string,
  jwtToken: string,
): Promise<{ ok: boolean; message: string; status?: FyersCentralStatus }> {
  const base = cleanBaseUrl(serverUrl);
  if (!base) return { ok: false, message: 'Cloud Sync server URL is not configured.' };
  if (!jwtToken) return { ok: false, message: 'Please sign in to Insiderview Cloud Sync first.' };

  try {
    const res = await fetch(`${base}/api/fyers/refresh`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${jwtToken}`,
      },
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      message?: string;
      error?: string;
      status?: FyersCentralStatus;
    };
    return {
      ok: Boolean(res.ok && data.ok),
      message: data.message || data.error || (res.ok ? 'Daily token refreshed.' : `HTTP ${res.status}`),
      status: data.status,
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : 'Network error refreshing Central FYERS token.',
    };
  }
}

export async function startFyersCentralOAuth(
  serverUrl: string,
  jwtToken: string,
): Promise<FyersCentralOAuthStartResponse> {
  const base = cleanBaseUrl(serverUrl);
  if (!base) return { ok: false, error: 'Cloud Sync server URL is not configured.' };
  if (!jwtToken) return { ok: false, error: 'Please sign in to Insiderview Cloud Sync first.' };

  try {
    const res = await fetch(`${base}/api/fyers/oauth/start`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${jwtToken}`,
      },
    });
    const data = (await res.json().catch(() => ({}))) as FyersCentralOAuthStartResponse;
    return {
      ok: Boolean(res.ok && data.ok && data.authUrl),
      authUrl: data.authUrl,
      redirectUri: data.redirectUri,
      isWorkerCallback: Boolean(data.isWorkerCallback),
      workerCallbackUrl: data.workerCallbackUrl,
      error: data.error || (res.ok ? undefined : `HTTP ${res.status}`),
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Network error starting FYERS OAuth.',
    };
  }
}

export async function exchangeFyersCentralAuthCode(
  serverUrl: string,
  jwtToken: string,
  authCodeOrUrl: string,
): Promise<{ ok: boolean; message: string; hasRefreshToken?: boolean; status?: FyersCentralStatus }> {
  const base = cleanBaseUrl(serverUrl);
  if (!base) return { ok: false, message: 'Cloud Sync server URL is not configured.' };
  if (!jwtToken) return { ok: false, message: 'Please sign in to Insiderview Cloud Sync first.' };

  try {
    const res = await fetch(`${base}/api/fyers/oauth/exchange`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${jwtToken}`,
      },
      body: JSON.stringify({ authCodeOrUrl }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      message?: string;
      error?: string;
      hasRefreshToken?: boolean;
      status?: FyersCentralStatus;
    };
    return {
      ok: Boolean(res.ok && data.ok),
      message: data.message || data.error || (res.ok ? 'Central FYERS Hub connected!' : `HTTP ${res.status}`),
      hasRefreshToken: Boolean(data.hasRefreshToken),
      status: data.status,
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : 'Network error exchanging FYERS auth_code.',
    };
  }
}

export async function disconnectFyersCentralConfig(
  serverUrl: string,
  jwtToken: string,
): Promise<{ ok: boolean; message: string; status?: FyersCentralStatus }> {
  const base = cleanBaseUrl(serverUrl);
  if (!base) return { ok: false, message: 'Cloud Sync server URL is not configured.' };
  if (!jwtToken) return { ok: false, message: 'Please sign in to Insiderview Cloud Sync first.' };

  try {
    const res = await fetch(`${base}/api/fyers/central-config`, {
      method: 'DELETE',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${jwtToken}`,
      },
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      message?: string;
      error?: string;
      status?: FyersCentralStatus;
    };
    return {
      ok: Boolean(res.ok && data.ok),
      message: data.message || data.error || (res.ok ? 'Central FYERS disconnected.' : `HTTP ${res.status}`),
      status: data.status,
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : 'Network error disconnecting Central FYERS.',
    };
  }
}

export async function fetchFyersCentralDepthFromWorker(
  serverUrl: string,
  symbol: string,
  signal?: AbortSignal,
  live = false,
): Promise<FyersCentralDepthResponse | null> {
  const base = cleanBaseUrl(serverUrl);
  const sym = String(symbol || '').trim();
  if (!base || !sym || typeof fetch !== 'function') return null;
  if (signal?.aborted) return null;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 6_000);
  const onParentAbort = () => controller.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });

  try {
    const res = await fetch(
      `${base}/api/market/depth?provider=FYERS&symbol=${encodeURIComponent(sym)}${live ? '&live=1' : ''}`,
      {
        method: 'GET',
        headers: { Accept: 'application/json' },
        cache: live ? 'no-store' : 'default',
        signal: controller.signal,
      },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as Partial<FyersCentralDepthResponse> & { ok?: boolean };
    if (
      data?.ok === true &&
      Array.isArray(data.bids) &&
      Array.isArray(data.asks) &&
      (data.bids.length > 0 || data.asks.length > 0)
    ) {
      return data as FyersCentralDepthResponse;
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutId);
    signal?.removeEventListener('abort', onParentAbort);
  }
}

export function formatFyersExpiryIst(isoStr: string | null | undefined): string {
  if (!isoStr) return '06:00 IST';
  const ms = Date.parse(isoStr);
  if (!Number.isFinite(ms)) return '06:00 IST';
  try {
    return (
      new Date(ms).toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }) + ' IST'
    );
  } catch {
    return '06:00 IST';
  }
}
