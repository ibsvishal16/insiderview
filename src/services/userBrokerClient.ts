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
  | 'sahi';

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
