/**
 * Frontend Client for Public Multi-Broker BYO Direct Connect (8 Indian Brokers)
 * & Google Play Compliance (In-App Account Deletion + Hosted Legal URLs).
 */

export type IndianBrokerId =
  | 'dhan'
  | 'upstox'
  | 'fyers'
  | 'zerodha'
  | 'groww'
  | 'samco'
  | 'fivepaisa'
  | 'sahi'
  | 'angelone'
  | 'motilal';

export interface IndianBrokerFieldDef {
  key: string;
  label: string;
  placeholder: string;
  secret?: boolean;
  requiredForManual?: boolean;
  requiredForOAuth?: boolean;
}

export interface IndianBrokerMeta {
  id: IndianBrokerId;
  name: string;
  shortName: string;
  apiLabel: string;
  accentColor: string;
  oauthHint: string;
  portalUrl: string;
  supportsCodeExchange: boolean;
  directLoginButtonLabel: string;
  fields: IndianBrokerFieldDef[];
}

export const INDIAN_BROKERS_LIST: readonly IndianBrokerMeta[] = [
  {
    id: 'dhan',
    name: 'Dhan',
    shortName: 'Dhan',
    apiLabel: 'DhanHQ v2',
    accentColor: '#00D09C',
    oauthHint: 'Open DhanHQ Web -> generate/copy your Access Token & Client ID and paste below.',
    portalUrl: 'https://web.dhan.co/index/profile/dhan-hq-trading-api',
    supportsCodeExchange: false,
    directLoginButtonLabel: 'Open DhanHQ Login',
    fields: [
      { key: 'clientId', label: 'Dhan Client ID', placeholder: 'e.g. 1100123456', requiredForManual: true },
      { key: 'accessToken', label: 'DhanHQ Access Token', placeholder: 'Paste DhanHQ JWT token', secret: true, requiredForManual: true },
    ],
  },
  {
    id: 'upstox',
    name: 'Upstox',
    shortName: 'Upstox',
    apiLabel: 'Upstox API v2',
    accentColor: '#8B5CF6',
    oauthHint: 'Enter API Key & Secret, tap Direct Login with Upstox, then paste redirected URL or auth code.',
    portalUrl: 'https://account.upstox.com/developer/apps',
    supportsCodeExchange: true,
    directLoginButtonLabel: 'Direct Login with Upstox',
    fields: [
      { key: 'apiKey', label: 'Upstox API Key', placeholder: 'Upstox app client_id', requiredForOAuth: true },
      { key: 'apiSecret', label: 'Upstox API Secret', placeholder: 'App secret key', secret: true, requiredForOAuth: true },
      { key: 'accessToken', label: 'Access Token (Manual)', placeholder: 'Or paste live Bearer token', secret: true, requiredForManual: true },
    ],
  },
  {
    id: 'fyers',
    name: 'FYERS',
    shortName: 'FYERS',
    apiLabel: 'FYERS API v3',
    accentColor: '#2962FF',
    oauthHint: 'Enter App ID (e.g. XXXXX-100) & Secret, tap Direct Login with FYERS, then paste auth_code or URL.',
    portalUrl: 'https://myapi.fyers.in/dashboard',
    supportsCodeExchange: true,
    directLoginButtonLabel: 'Direct Login with FYERS',
    fields: [
      { key: 'appId', label: 'FYERS App ID', placeholder: 'e.g. XXXXXXXXXX-100', requiredForManual: true, requiredForOAuth: true },
      { key: 'secretKey', label: 'FYERS Secret Key', placeholder: 'App secret key', secret: true, requiredForOAuth: true },
      { key: 'accessToken', label: 'Access Token (Manual)', placeholder: 'Or paste FYERS v3 access token', secret: true, requiredForManual: true },
    ],
  },
  {
    id: 'zerodha',
    name: 'Zerodha (Kite)',
    shortName: 'Zerodha',
    apiLabel: 'Kite Connect v3',
    accentColor: '#FF5722',
    oauthHint: 'Enter Kite API Key & Secret, tap Direct Login with Zerodha, then paste redirected URL or request_token.',
    portalUrl: 'https://developers.kite.trade/apps',
    supportsCodeExchange: true,
    directLoginButtonLabel: 'Direct Login with Zerodha',
    fields: [
      { key: 'apiKey', label: 'Kite API Key', placeholder: 'Kite Connect API Key', requiredForManual: true, requiredForOAuth: true },
      { key: 'apiSecret', label: 'Kite API Secret', placeholder: 'API Secret (for OAuth exchange)', secret: true, requiredForOAuth: true },
      { key: 'accessToken', label: 'Access Token (Manual)', placeholder: 'Or paste live Kite access token', secret: true, requiredForManual: true },
    ],
  },
  {
    id: 'groww',
    name: 'Groww',
    shortName: 'Groww',
    apiLabel: 'Groww Trade API',
    accentColor: '#10B981',
    oauthHint: 'Open Groww Trade API console to copy your API Key & Access Token for direct connection.',
    portalUrl: 'https://groww.in/trade-api',
    supportsCodeExchange: false,
    directLoginButtonLabel: 'Open Groww Trade API',
    fields: [
      { key: 'clientId', label: 'Groww UCC / Client ID', placeholder: 'Optional label' },
      { key: 'apiKey', label: 'Groww API Key', placeholder: 'Paste Groww API key', requiredForManual: true },
      { key: 'accessToken', label: 'Groww Access Token', placeholder: 'Paste Groww access token', secret: true, requiredForManual: true },
    ],
  },
  {
    id: 'samco',
    name: 'Samco',
    shortName: 'Samco',
    apiLabel: 'StockNote API',
    accentColor: '#F59E0B',
    oauthHint: 'Log in directly with your Samco Client ID, Password & Year of Birth (YYYY) to mint a live session token.',
    portalUrl: 'https://developers.stocknote.com/',
    supportsCodeExchange: false,
    directLoginButtonLabel: 'Open Samco StockNote Portal',
    fields: [
      { key: 'userId', label: 'Samco Client ID', placeholder: 'e.g. DP12345', requiredForManual: true, requiredForOAuth: true },
      { key: 'password', label: 'Samco Password (Direct Login)', placeholder: 'Used once to mint token', secret: true, requiredForOAuth: true },
      { key: 'yob', label: 'Year of Birth (YYYY)', placeholder: 'e.g. 1995', requiredForOAuth: true },
      { key: 'sessionToken', label: 'Session Token (Manual)', placeholder: 'Optional if using password login', secret: true },
    ],
  },
  {
    id: 'fivepaisa',
    name: '5paisa',
    shortName: '5paisa',
    apiLabel: 'XStream OpenAPI',
    accentColor: '#EF4444',
    oauthHint: 'Enter 5paisa Vendor/App Key for Direct OAuth Login, or paste your Client Code & Access Token manually.',
    portalUrl: 'https://www.5paisa.com/developerapi',
    supportsCodeExchange: true,
    directLoginButtonLabel: 'Direct Login with 5paisa',
    fields: [
      { key: 'clientCode', label: '5paisa Client Code', placeholder: 'e.g. 50123456', requiredForManual: true },
      { key: 'appKey', label: '5paisa Vendor / App Key', placeholder: 'API Vendor Key', requiredForOAuth: true },
      { key: 'accessToken', label: 'Access Token / RequestToken', placeholder: 'Paste token', secret: true, requiredForManual: true },
    ],
  },
  {
    id: 'sahi',
    name: 'Sahi',
    shortName: 'Sahi',
    apiLabel: 'Sahi Trading API',
    accentColor: '#06B6D4',
    oauthHint: 'Log in to your Sahi account portal to get your Client ID & API Access Token, then connect below.',
    portalUrl: 'https://sahi.com',
    supportsCodeExchange: false,
    directLoginButtonLabel: 'Open Sahi Portal',
    fields: [
      { key: 'clientId', label: 'Sahi Client ID', placeholder: 'e.g. SH12345', requiredForManual: true },
      { key: 'apiKey', label: 'Sahi API Key', placeholder: 'Optional API key' },
      { key: 'accessToken', label: 'Sahi Access Token', placeholder: 'Paste access token', secret: true, requiredForManual: true },
    ],
  },
  {
    id: 'angelone',
    name: 'Angel One',
    shortName: 'Angel One',
    apiLabel: 'SmartAPI',
    accentColor: '#2563EB',
    oauthHint: 'Log in directly with Angel One Client Code, SmartAPI Key, MPIN & 6-digit TOTP (never stored), or paste a live JWT token.',
    portalUrl: 'https://smartapi.angelbroking.com/',
    supportsCodeExchange: false,
    directLoginButtonLabel: 'Open Angel One SmartAPI',
    fields: [
      { key: 'clientId', label: 'Angel One Client Code', placeholder: 'e.g. A123456', requiredForManual: true, requiredForOAuth: true },
      { key: 'apiKey', label: 'SmartAPI Key', placeholder: 'SmartAPI Private Key', requiredForManual: true, requiredForOAuth: true },
      { key: 'password', label: 'MPIN / Password (Direct Login)', placeholder: 'Used once to mint JWT', secret: true, requiredForOAuth: true },
      { key: 'totp', label: '6-Digit TOTP (Authenticator)', placeholder: 'e.g. 123456', requiredForOAuth: true },
      { key: 'accessToken', label: 'SmartAPI JWT Token (Manual)', placeholder: 'Optional if using Direct Login', secret: true, requiredForManual: true },
    ],
  },
  {
    id: 'motilal',
    name: 'Motilal Oswal',
    shortName: 'Motilal Oswal',
    apiLabel: 'MOFSL Open API',
    accentColor: '#F59E0B',
    oauthHint: 'Log in directly with Motilal Oswal Client ID, API Key, Password & 2FA/TOTP (never stored), or paste a live AuthToken.',
    portalUrl: 'https://invest.motilaloswal.com/',
    supportsCodeExchange: false,
    directLoginButtonLabel: 'Open Motilal Oswal Portal',
    fields: [
      { key: 'clientId', label: 'MOFSL Client ID', placeholder: 'e.g. MO12345', requiredForManual: true, requiredForOAuth: true },
      { key: 'apiKey', label: 'MOFSL API Key', placeholder: 'Open API Key', requiredForManual: true, requiredForOAuth: true },
      { key: 'password', label: 'MOFSL Password (Direct Login)', placeholder: 'Used once to mint token', secret: true, requiredForOAuth: true },
      { key: 'totp', label: '2FA / TOTP (DOB or OTP)', placeholder: 'e.g. 123456 or 01/01/1995', requiredForOAuth: true },
      { key: 'accessToken', label: 'AuthToken (Manual)', placeholder: 'Optional if using Direct Login', secret: true, requiredForManual: true },
    ],
  },
];

export interface UserBrokerConnectionItem {
  brokerId: IndianBrokerId;
  name: string;
  shortName: string;
  apiLabel: string;
  accentColor: string;
  connected: boolean;
  verified: boolean;
  isPrimary: boolean;
  connectMode: 'oauth' | 'manual' | null;
  clientLabel: string | null;
  connectedAtMs: number | null;
  updatedAtMs: number | null;
}

function cleanBase(workerUrl: string): string {
  return workerUrl.trim().replace(/\/+$/, '');
}

export function getLegalUrls(workerUrl: string): {
  privacyUrl: string;
  termsUrl: string;
  deleteAccountUrl: string;
} {
  const base = cleanBase(workerUrl);
  return {
    privacyUrl: `${base}/privacy`,
    termsUrl: `${base}/terms`,
    deleteAccountUrl: `${base}/account-delete`,
  };
}

export async function fetchUserBrokerConnections(
  workerUrl: string,
  authToken: string,
  fetchFn: typeof fetch = fetch,
): Promise<UserBrokerConnectionItem[]> {
  if (!workerUrl || !authToken) return [];
  try {
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/brokers/connections`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${authToken}`, Accept: 'application/json' },
    });
    if (!r.ok) return [];
    const j = (await r.json()) as { ok?: boolean; connections?: UserBrokerConnectionItem[] };
    return Array.isArray(j.connections) ? j.connections : [];
  } catch {
    return [];
  }
}

export async function requestBrokerDirectLoginUrl(
  workerUrl: string,
  authToken: string,
  params: { brokerId: IndianBrokerId; apiKey?: string; appId?: string },
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; loginUrl?: string; redirectUri?: string; requiresAppKey?: boolean; error?: string }> {
  try {
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/brokers/oauth-url`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${authToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(params),
    });
    return (await r.json()) as {
      ok: boolean;
      loginUrl?: string;
      redirectUri?: string;
      requiresAppKey?: boolean;
      error?: string;
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Unable to generate broker login URL.' };
  }
}

export async function connectUserBrokerAccount(
  workerUrl: string,
  authToken: string,
  payload: {
    brokerId: IndianBrokerId;
    mode: 'oauth' | 'manual';
    authCodeOrUrl?: string;
    credentials: Record<string, string>;
  },
  fetchFn: typeof fetch = fetch,
): Promise<{
  ok: boolean;
  verified?: boolean;
  message?: string;
  error?: string;
  connections?: UserBrokerConnectionItem[];
}> {
  try {
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/brokers/connect`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${authToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    const j = (await r.json().catch(() => ({}))) as {
      ok?: boolean;
      verified?: boolean;
      message?: string;
      error?: string;
      connections?: UserBrokerConnectionItem[];
    };
    return {
      ok: Boolean(r.ok && j.ok),
      verified: j.verified,
      message: j.message,
      error: j.error || (!r.ok ? `HTTP ${r.status}` : undefined),
      connections: j.connections,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Broker connection failed.' };
  }
}

export async function setPrimaryBrokerAccount(
  workerUrl: string,
  authToken: string,
  brokerId: IndianBrokerId,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; connections?: UserBrokerConnectionItem[]; error?: string }> {
  try {
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/brokers/set-primary`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${authToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ brokerId }),
    });
    const j = (await r.json().catch(() => ({}))) as {
      ok?: boolean;
      connections?: UserBrokerConnectionItem[];
      error?: string;
    };
    return { ok: Boolean(r.ok && j.ok), connections: j.connections, error: j.error };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Unable to switch primary broker.' };
  }
}

export async function disconnectUserBrokerAccount(
  workerUrl: string,
  authToken: string,
  brokerId: IndianBrokerId,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; connections?: UserBrokerConnectionItem[]; error?: string }> {
  try {
    const r = await fetchFn(
      `${cleanBase(workerUrl)}/api/brokers/disconnect?brokerId=${encodeURIComponent(brokerId)}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${authToken}` },
      },
    );
    const j = (await r.json().catch(() => ({}))) as {
      ok?: boolean;
      connections?: UserBrokerConnectionItem[];
      error?: string;
    };
    return { ok: Boolean(r.ok && j.ok), connections: j.connections, error: j.error };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Disconnect failed.' };
  }
}

export async function deleteCloudUserAccount(
  workerUrl: string,
  authToken: string,
  confirmText: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/auth/account`, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${authToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ confirmText }),
    });
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    return { ok: Boolean(r.ok && j.ok), error: j.error || (!r.ok ? `HTTP ${r.status}` : undefined) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Unable to delete account.' };
  }
}

export type LiveIndianExecutionBrokerId =
  | 'fyers'
  | 'dhan'
  | 'zerodha'
  | 'upstox'
  | 'angelone'
  | 'motilal'
  | 'groww'
  | 'samco'
  | 'fivepaisa'
  | 'sahi';

export interface IndianBrokerOrderPayload {
  brokerId: LiveIndianExecutionBrokerId;
  symbol: string;
  side: 'BUY' | 'SELL';
  orderType: 'MARKET' | 'LIMIT' | 'STOP';
  qty: number;
  price?: number;
  triggerPrice?: number;
  product?: 'INTRADAY' | 'DELIVERY' | 'MARGIN';
  exchange?: 'NSE' | 'BSE' | 'NFO' | 'MCX';
  securityId?: string | number;
  instrumentToken?: string;
  clientOrderId?: string;
}

export interface IndianBrokerOrderItem {
  orderId: string;
  brokerId: LiveIndianExecutionBrokerId;
  symbol: string;
  side: 'BUY' | 'SELL';
  orderType: string;
  qty: number;
  filledQty: number;
  price: number;
  status: string;
  product?: string;
  tag?: string;
  updatedAt?: string;
}

export interface IndianBrokerPositionItem {
  positionId: string;
  brokerId: LiveIndianExecutionBrokerId;
  symbol: string;
  side: 'BUY' | 'SELL';
  qty: number;
  avgPrice: number;
  ltp?: number;
  unrealizedPnl?: number;
  realizedPnl?: number;
  product?: string;
  exchange?: string;
  currency: 'INR';
}

export async function placeIndianBrokerOrder(
  workerUrl: string,
  authToken: string,
  payload: IndianBrokerOrderPayload,
  fetchFn: typeof fetch = fetch,
): Promise<{
  ok: boolean;
  orderId?: string;
  orderStatus?: string;
  message?: string;
  reauthRequired?: boolean;
  error?: string;
}> {
  try {
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/brokers/order`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const j = (await r.json().catch(() => ({}))) as {
      ok?: boolean;
      orderId?: string;
      orderStatus?: string;
      message?: string;
      reauthRequired?: boolean;
      error?: string;
    };
    return {
      ok: Boolean(r.ok && j.ok),
      orderId: j.orderId,
      orderStatus: j.orderStatus,
      message: j.message,
      reauthRequired: j.reauthRequired,
      error: j.error || (!r.ok ? `HTTP ${r.status}` : undefined),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Indian broker order failed.' };
  }
}

export async function modifyIndianBrokerOrder(
  workerUrl: string,
  authToken: string,
  payload: {
    brokerId: LiveIndianExecutionBrokerId;
    orderId: string;
    qty?: number;
    price?: number;
    triggerPrice?: number;
    orderType?: 'MARKET' | 'LIMIT' | 'STOP';
  },
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; orderId?: string; message?: string; reauthRequired?: boolean; error?: string }> {
  try {
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/brokers/order`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const j = (await r.json().catch(() => ({}))) as {
      ok?: boolean;
      orderId?: string;
      message?: string;
      reauthRequired?: boolean;
      error?: string;
    };
    return {
      ok: Boolean(r.ok && j.ok),
      orderId: j.orderId,
      message: j.message,
      reauthRequired: j.reauthRequired,
      error: j.error || (!r.ok ? `HTTP ${r.status}` : undefined),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Modify order failed.' };
  }
}

export async function cancelIndianBrokerOrder(
  workerUrl: string,
  authToken: string,
  brokerId: LiveIndianExecutionBrokerId,
  orderId: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; message?: string; reauthRequired?: boolean; error?: string }> {
  try {
    const r = await fetchFn(
      `${cleanBase(workerUrl)}/api/brokers/order?brokerId=${encodeURIComponent(brokerId)}&orderId=${encodeURIComponent(orderId)}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${authToken}` },
      },
    );
    const j = (await r.json().catch(() => ({}))) as {
      ok?: boolean;
      message?: string;
      reauthRequired?: boolean;
      error?: string;
    };
    return {
      ok: Boolean(r.ok && j.ok),
      message: j.message,
      reauthRequired: j.reauthRequired,
      error: j.error || (!r.ok ? `HTTP ${r.status}` : undefined),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Cancel order failed.' };
  }
}

export async function fetchIndianBrokerOrders(
  workerUrl: string,
  authToken: string,
  brokerId: LiveIndianExecutionBrokerId,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; orders: IndianBrokerOrderItem[]; reauthRequired?: boolean; error?: string }> {
  try {
    const r = await fetchFn(
      `${cleanBase(workerUrl)}/api/brokers/orders?brokerId=${encodeURIComponent(brokerId)}`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${authToken}`, Accept: 'application/json' },
      },
    );
    const j = (await r.json().catch(() => ({}))) as {
      ok?: boolean;
      orders?: IndianBrokerOrderItem[];
      reauthRequired?: boolean;
      error?: string;
    };
    return {
      ok: Boolean(r.ok && j.ok),
      orders: Array.isArray(j.orders) ? j.orders : [],
      reauthRequired: j.reauthRequired,
      error: j.error || (!r.ok ? `HTTP ${r.status}` : undefined),
    };
  } catch (err) {
    return { ok: false, orders: [], error: err instanceof Error ? err.message : 'Failed to fetch orders.' };
  }
}

export async function fetchIndianBrokerPositions(
  workerUrl: string,
  authToken: string,
  brokerId: LiveIndianExecutionBrokerId,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; positions: IndianBrokerPositionItem[]; reauthRequired?: boolean; error?: string }> {
  try {
    const r = await fetchFn(
      `${cleanBase(workerUrl)}/api/brokers/positions?brokerId=${encodeURIComponent(brokerId)}`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${authToken}`, Accept: 'application/json' },
      },
    );
    const j = (await r.json().catch(() => ({}))) as {
      ok?: boolean;
      positions?: IndianBrokerPositionItem[];
      reauthRequired?: boolean;
      error?: string;
    };
    return {
      ok: Boolean(r.ok && j.ok),
      positions: Array.isArray(j.positions) ? j.positions : [],
      reauthRequired: j.reauthRequired,
      error: j.error || (!r.ok ? `HTTP ${r.status}` : undefined),
    };
  } catch (err) {
    return { ok: false, positions: [], error: err instanceof Error ? err.message : 'Failed to fetch positions.' };
  }
}

export interface BrokerIntegrationRequestItem {
  brokerKey: string;
  brokerName: string;
  voteCount: number;
  lastPlatform: string;
  updatedAtMs: number;
}

export async function submitBrokerIntegrationRequest(
  workerUrl: string,
  payload: { brokerName: string; platform?: 'desktop' | 'web' | 'mobile' },
  authToken?: string | null,
  fetchFn: typeof fetch = fetch,
): Promise<{
  ok: boolean;
  alreadyVoted?: boolean;
  request?: BrokerIntegrationRequestItem;
  message?: string;
  error?: string;
}> {
  if (!workerUrl) return { ok: false, error: 'Missing worker URL.' };
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (authToken) headers.Authorization = `Bearer ${authToken}`;
    const r = await fetchFn(`${cleanBase(workerUrl)}/api/brokers/request`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    const j = (await r.json().catch(() => ({}))) as {
      ok?: boolean;
      alreadyVoted?: boolean;
      request?: BrokerIntegrationRequestItem;
      message?: string;
      error?: string;
    };
    return {
      ok: Boolean(r.ok && j.ok),
      alreadyVoted: j.alreadyVoted,
      request: j.request,
      message: j.message,
      error: j.error || (!r.ok ? `HTTP ${r.status}` : undefined),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Unable to submit broker request.' };
  }
}

export async function fetchBrokerIntegrationRequests(
  workerUrl: string,
  limit = 25,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; requests: BrokerIntegrationRequestItem[]; error?: string }> {
  if (!workerUrl) return { ok: false, requests: [], error: 'Missing worker URL.' };
  try {
    const r = await fetchFn(
      `${cleanBase(workerUrl)}/api/brokers/requests?limit=${encodeURIComponent(String(limit))}`,
      {
        method: 'GET',
        headers: { Accept: 'application/json' },
      },
    );
    const j = (await r.json().catch(() => ({}))) as {
      ok?: boolean;
      requests?: BrokerIntegrationRequestItem[];
      error?: string;
    };
    return {
      ok: Boolean(r.ok && j.ok),
      requests: Array.isArray(j.requests) ? j.requests : [],
      error: j.error || (!r.ok ? `HTTP ${r.status}` : undefined),
    };
  } catch (err) {
    return { ok: false, requests: [], error: err instanceof Error ? err.message : 'Failed to fetch broker requests.' };
  }
}
