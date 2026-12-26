/**
 * Multi-Broker BYO ("Connect Your Own Indian Broker") Encrypted Vault & Direct Login Engine
 * for Insiderview Cloud Edge Worker (Cloudflare Workers + D1).
 *
 * Supported Indian Brokers (8):
 *  1. Dhan        (DhanHQ API v2 — Client ID + Access Token / Direct Dhan Portal)
 *  2. Upstox      (Upstox API v2 — Direct OAuth Login + Code Exchange / Manual Access Token)
 *  3. FYERS       (FYERS API v3 — Direct OAuth Login + Auth Code Exchange / Manual Token)
 *  4. Zerodha     (Kite Connect v3 — Direct Kite OAuth Login + Request Token Checksum / Manual Token)
 *  5. Groww       (Groww Trade API — Direct Portal + API Key / Secret / Access Token)
 *  6. Samco       (StockNote API — Direct UserID + Password + YOB Live Login / Manual Session Token)
 *  7. 5paisa      (XStream OpenAPI — Direct OAuth Login + Request Token / Manual Access Token)
 *  8. Sahi        (Sahi Trading API — Direct Portal + Client ID / API Key / Access Token)
 *
 * Security:
 *  - Every user's broker credentials/tokens are encrypted at rest with AES-256-GCM
 *    using a per-user derived 256-bit key (`SHA-256(JWT_SECRET + "::user-broker-vault::" + userId)`).
 *  - Raw secrets/tokens are NEVER returned to any client response — only masked labels & live status.
 */

import type { CloudQuoteResponse, D1DatabaseLike, WorkerEnv } from './types';
import { resolveFyersSymbolFromCloud } from './fyersCentral';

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

export interface BrokerFieldSpec {
  key: string;
  label: string;
  placeholder: string;
  secret?: boolean;
  requiredForManual?: boolean;
  requiredForOAuth?: boolean;
}

export interface IndianBrokerDescriptor {
  id: IndianBrokerId;
  name: string;
  shortName: string;
  apiLabel: string;
  accentColor: string;
  supportsDirectOAuth: boolean;
  oauthHint: string;
  portalUrl: string;
  codeParamName: string;
  fields: BrokerFieldSpec[];
}

export const INDIAN_BROKER_CATALOG: readonly IndianBrokerDescriptor[] = [
  {
    id: 'dhan',
    name: 'Dhan',
    shortName: 'Dhan',
    apiLabel: 'DhanHQ API v2',
    accentColor: '#00D09C',
    supportsDirectOAuth: true,
    oauthHint: 'Open DhanHQ Web -> generate/copy your 24h Access Token & Client ID, or log in directly.',
    portalUrl: 'https://web.dhan.co/index/profile/dhan-hq-trading-api',
    codeParamName: 'access_token',
    fields: [
      { key: 'clientId', label: 'Dhan Client ID', placeholder: 'e.g. 1100123456', requiredForManual: true },
      { key: 'accessToken', label: 'DhanHQ Access Token', placeholder: 'Paste JWT access token', secret: true, requiredForManual: true },
    ],
  },
  {
    id: 'upstox',
    name: 'Upstox',
    shortName: 'Upstox',
    apiLabel: 'Upstox API v2',
    accentColor: '#8B5CF6',
    supportsDirectOAuth: true,
    oauthHint: 'Enter API Key & Secret, tap Direct Login with Upstox, then paste the redirected URL or auth code.',
    portalUrl: 'https://account.upstox.com/developer/apps',
    codeParamName: 'code',
    fields: [
      { key: 'apiKey', label: 'Upstox API Key', placeholder: 'xxxxxxxx-xxxx-xxxx-xxxx', requiredForOAuth: true },
      { key: 'apiSecret', label: 'Upstox API Secret', placeholder: 'App secret key', secret: true, requiredForOAuth: true },
      { key: 'accessToken', label: 'Access Token (Manual)', placeholder: 'Optional if using Direct OAuth', secret: true, requiredForManual: true },
    ],
  },
  {
    id: 'fyers',
    name: 'FYERS',
    shortName: 'FYERS',
    apiLabel: 'FYERS API v3',
    accentColor: '#2962FF',
    supportsDirectOAuth: true,
    oauthHint: 'Enter App ID (e.g. XXXXX-100) & Secret, tap Direct Login with FYERS, and paste the auth_code or URL.',
    portalUrl: 'https://myapi.fyers.in/dashboard',
    codeParamName: 'auth_code',
    fields: [
      { key: 'appId', label: 'FYERS App ID', placeholder: 'e.g. XXXXXXXXXX-100', requiredForManual: true, requiredForOAuth: true },
      { key: 'secretKey', label: 'FYERS Secret Key', placeholder: 'App secret key', secret: true, requiredForOAuth: true },
      { key: 'accessToken', label: 'Access Token (Manual)', placeholder: 'Optional if using Direct OAuth', secret: true, requiredForManual: true },
    ],
  },
  {
    id: 'zerodha',
    name: 'Zerodha (Kite)',
    shortName: 'Zerodha',
    apiLabel: 'Kite Connect v3',
    accentColor: '#FF5722',
    supportsDirectOAuth: true,
    oauthHint: 'Enter Kite API Key & Secret, tap Direct Login with Zerodha, then paste the redirected URL or request_token.',
    portalUrl: 'https://developers.kite.trade/apps',
    codeParamName: 'request_token',
    fields: [
      { key: 'apiKey', label: 'Kite API Key', placeholder: 'e.g. kite_api_key', requiredForManual: true, requiredForOAuth: true },
      { key: 'apiSecret', label: 'Kite API Secret', placeholder: 'App secret (for OAuth exchange)', secret: true, requiredForOAuth: true },
      { key: 'accessToken', label: 'Access Token (Manual)', placeholder: 'Optional if using Direct OAuth', secret: true, requiredForManual: true },
    ],
  },
  {
    id: 'groww',
    name: 'Groww',
    shortName: 'Groww',
    apiLabel: 'Groww Trade API',
    accentColor: '#10B981',
    supportsDirectOAuth: true,
    oauthHint: 'Open Groww Trade API console to generate your API Key & Access Token, then connect below.',
    portalUrl: 'https://groww.in/trade-api',
    codeParamName: 'access_token',
    fields: [
      { key: 'clientId', label: 'Groww Client / UCC ID', placeholder: 'Optional account label' },
      { key: 'apiKey', label: 'Groww API Key', placeholder: 'Paste API key', requiredForManual: true },
      { key: 'accessToken', label: 'Groww Access Token', placeholder: 'Paste API access token', secret: true, requiredForManual: true },
    ],
  },
  {
    id: 'samco',
    name: 'Samco',
    shortName: 'Samco',
    apiLabel: 'StockNote API',
    accentColor: '#F59E0B',
    supportsDirectOAuth: true,
    oauthHint: 'Sign in directly with your Samco Client ID, Password & Year of Birth to fetch a live StockNote session token.',
    portalUrl: 'https://developers.stocknote.com/',
    codeParamName: 'sessionToken',
    fields: [
      { key: 'userId', label: 'Samco Client ID', placeholder: 'e.g. DP12345', requiredForManual: true, requiredForOAuth: true },
      { key: 'password', label: 'Samco Password (Direct Login)', placeholder: 'Used once to mint session token', secret: true, requiredForOAuth: true },
      { key: 'yob', label: 'Year of Birth (YYYY)', placeholder: 'e.g. 1995', requiredForOAuth: true },
      { key: 'sessionToken', label: 'Session Token (Manual)', placeholder: 'Optional if using Direct Login', secret: true },
    ],
  },
  {
    id: 'fivepaisa',
    name: '5paisa',
    shortName: '5paisa',
    apiLabel: '5paisa XStream API',
    accentColor: '#EF4444',
    supportsDirectOAuth: true,
    oauthHint: 'Enter 5paisa Vendor/App Key, tap Direct Login with 5paisa, or connect manually with Client Code & Access Token.',
    portalUrl: 'https://www.5paisa.com/developerapi',
    codeParamName: 'RequestToken',
    fields: [
      { key: 'clientCode', label: '5paisa Client Code', placeholder: 'e.g. 50123456', requiredForManual: true },
      { key: 'appKey', label: '5paisa Vendor / App Key', placeholder: 'API Vendor Key', requiredForOAuth: true },
      { key: 'accessToken', label: 'Access Token (Manual)', placeholder: 'Paste XStream access token', secret: true, requiredForManual: true },
    ],
  },
  {
    id: 'sahi',
    name: 'Sahi',
    shortName: 'Sahi',
    apiLabel: 'Sahi Trading API',
    accentColor: '#06B6D4',
    supportsDirectOAuth: true,
    oauthHint: 'Open Sahi account portal to copy your Client ID & API Access Token for direct connection.',
    portalUrl: 'https://sahi.com',
    codeParamName: 'access_token',
    fields: [
      { key: 'clientId', label: 'Sahi Client ID', placeholder: 'e.g. SH12345', requiredForManual: true },
      { key: 'apiKey', label: 'Sahi API Key', placeholder: 'Paste API key' },
      { key: 'accessToken', label: 'Sahi Access Token', placeholder: 'Paste access token', secret: true, requiredForManual: true },
    ],
  },
  {
    id: 'angelone',
    name: 'Angel One',
    shortName: 'Angel One',
    apiLabel: 'SmartAPI',
    accentColor: '#2563EB',
    supportsDirectOAuth: true,
    oauthHint: 'Sign in with Angel One Client Code, SmartAPI Key, MPIN & 6-digit TOTP (never stored), or paste a live JWT token.',
    portalUrl: 'https://smartapi.angelbroking.com/',
    codeParamName: 'jwtToken',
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
    supportsDirectOAuth: true,
    oauthHint: 'Sign in with Motilal Oswal Client ID, API Key, Password & 2FA/TOTP (never stored), or paste a live AuthToken.',
    portalUrl: 'https://invest.motilaloswal.com/',
    codeParamName: 'AuthToken',
    fields: [
      { key: 'clientId', label: 'MOFSL Client ID', placeholder: 'e.g. MO12345', requiredForManual: true, requiredForOAuth: true },
      { key: 'apiKey', label: 'MOFSL API Key', placeholder: 'Open API Key', requiredForManual: true, requiredForOAuth: true },
      { key: 'password', label: 'MOFSL Password (Direct Login)', placeholder: 'Used once to mint token', secret: true, requiredForOAuth: true },
      { key: 'totp', label: '2FA / TOTP (DOB DD/MM/YYYY or OTP)', placeholder: 'e.g. 123456 or 01/01/1995', requiredForOAuth: true },
      { key: 'accessToken', label: 'AuthToken (Manual)', placeholder: 'Optional if using Direct Login', secret: true, requiredForManual: true },
    ],
  },
];

const BROKER_MAP = new Map<IndianBrokerId, IndianBrokerDescriptor>(
  INDIAN_BROKER_CATALOG.map((b) => [b.id, b]),
);

export function isValidIndianBrokerId(raw: string): raw is IndianBrokerId {
  return BROKER_MAP.has(raw as IndianBrokerId);
}

export function getIndianBrokerDescriptor(id: string): IndianBrokerDescriptor | null {
  return BROKER_MAP.get(id as IndianBrokerId) ?? null;
}

export interface UserBrokerConnectionView {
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

export type BrokerFetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const encoder = new TextEncoder();
const decoder = new TextDecoder();
let userBrokerSchemaEnsured = false;

export async function ensureUserBrokersSchema(db: D1DatabaseLike): Promise<void> {
  if (userBrokerSchemaEnsured) return;
  await db.batch([
    db.prepare(
      `CREATE TABLE IF NOT EXISTS user_broker_connections (
        user_id TEXT NOT NULL,
        broker_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'connected',
        verified INTEGER NOT NULL DEFAULT 0,
        is_primary INTEGER NOT NULL DEFAULT 0,
        connect_mode TEXT NOT NULL DEFAULT 'manual',
        client_label TEXT NOT NULL DEFAULT '',
        encrypted_payload TEXT NOT NULL,
        token_expires_at_ms INTEGER,
        connected_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL,
        PRIMARY KEY (user_id, broker_id)
      )`,
    ),
  ]);
  userBrokerSchemaEnsured = true;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(input));
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export function getVaultEncryptionMode(env: WorkerEnv): 'dedicated_vmk' | 'legacy_jwt_fallback' {
  return String(env.VAULT_MASTER_KEY || '').trim().length >= 16
    ? 'dedicated_vmk'
    : 'legacy_jwt_fallback';
}

async function computeVaultKeyFingerprint(secret: string): Promise<string> {
  const hex = await sha256Hex(`iv-vault-kid-v3:${secret}`);
  return hex.slice(0, 8);
}

async function deriveVaultAesKeyHkdf(
  secret: string,
  saltLabel: string,
  infoLabel: string,
): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HKDF' }, false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: encoder.encode(saltLabel),
      info: encoder.encode(infoLabel),
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function deriveLegacyVaultAesKeyFromSecret(
  secret: string,
  domain: string,
  userId: string,
): Promise<CryptoKey> {
  const material = await crypto.subtle.digest(
    'SHA-256',
    encoder.encode(`${secret}::${domain}::${userId}`),
  );
  return crypto.subtle.importKey('raw', material, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

function normalizeVaultBrokerScope(brokerId?: string): string {
  const clean = String(brokerId || 'default').trim().toLowerCase();
  return clean || 'default';
}

/**
 * Encrypts per-user broker/exchange credentials using AES-256-GCM.
 * - Tier 3 Audited (v3): uses WebCrypto HKDF-SHA256 with dedicated `VAULT_MASTER_KEY`,
 *   embeds a non-secret 8-hex key-ID (`v3:<kid8>:...`) for zero-downtime rotation detection,
 *   and binds AAD to both `userId` and `brokerId` (blocking cross-row / cross-broker swap attacks).
 * - Fails loudly if `VAULT_MASTER_KEY` is explicitly provided but dangerously short (< 16 chars).
 * - Falls back to `v1:` (`JWT_SECRET`) only when `VAULT_MASTER_KEY` is unset.
 */
export async function encryptBrokerCredentials(
  env: WorkerEnv,
  userId: string,
  payload: Record<string, unknown>,
  brokerId?: string,
): Promise<string> {
  const vmk = String(env.VAULT_MASTER_KEY || '').trim();
  if (vmk.length > 0 && vmk.length < 16) {
    throw new Error('Server VAULT_MASTER_KEY is too short (minimum 16 characters required).');
  }
  const iv = new Uint8Array(new ArrayBuffer(12));
  crypto.getRandomValues(iv);
  const plain = encoder.encode(JSON.stringify(payload));
  const brokerScope = normalizeVaultBrokerScope(brokerId);

  if (vmk.length >= 16) {
    const kid = await computeVaultKeyFingerprint(vmk);
    const key = await deriveVaultAesKeyHkdf(
      vmk,
      'insiderview-broker-vault-hkdf-salt-v3',
      `user-broker-vault-v3|${userId}|${brokerScope}`,
    );
    const aad = encoder.encode(`iv-broker-vault-v3:${userId}:${brokerScope}`);
    const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, plain);
    return `v3:${kid}:${bytesToBase64(iv)}:${bytesToBase64(new Uint8Array(cipherBuf))}`;
  }

  const jwtSecret = String(env.JWT_SECRET || '').trim();
  if (jwtSecret.length < 16) {
    throw new Error('Server VAULT_MASTER_KEY or JWT_SECRET is not configured.');
  }
  const key = await deriveLegacyVaultAesKeyFromSecret(jwtSecret, 'user-broker-vault-v1', userId);
  const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain);
  return `v1:${bytesToBase64(iv)}:${bytesToBase64(new Uint8Array(cipherBuf))}`;
}

export function needsVaultReEncryption(env: WorkerEnv, encoded: string): boolean {
  const vmk = String(env.VAULT_MASTER_KEY || '').trim();
  if (vmk.length < 16) return false;
  return !String(encoded || '').startsWith('v3:');
}

export interface DecryptedBrokerCredentialsResult {
  data: Record<string, unknown> | null;
  needsReEncrypt: boolean;
}

/**
 * Decrypts per-user broker/exchange credentials with zero-downtime key rotation and
 * signals `needsReEncrypt` whenever an older format (`v1:`, `v2:vmk:`) OR previous rotation
 * key (`VAULT_MASTER_KEY_PREV`) was used so callers can lazily upgrade via Compare-And-Swap.
 */
export async function decryptBrokerCredentialsDetailed(
  env: WorkerEnv,
  userId: string,
  encoded: string,
  brokerId?: string,
): Promise<DecryptedBrokerCredentialsResult> {
  const raw = String(encoded || '');
  const parts = raw.split(':');
  const vmk = String(env.VAULT_MASTER_KEY || '').trim();
  const vmkPrev = String(env.VAULT_MASTER_KEY_PREV || '').trim();
  const jwtSecret = String(env.JWT_SECRET || '').trim();
  const brokerScope = normalizeVaultBrokerScope(brokerId);

  if (parts.length === 4 && parts[0] === 'v3') {
    let iv: Uint8Array<ArrayBuffer>;
    let cipher: Uint8Array<ArrayBuffer>;
    try {
      iv = base64ToBytes(parts[2]);
      cipher = base64ToBytes(parts[3]);
    } catch {
      return { data: null, needsReEncrypt: false };
    }
    const aad = encoder.encode(`iv-broker-vault-v3:${userId}:${brokerScope}`);
    const attempts: Array<{ secret: string; isPrev: boolean }> = [];
    if (vmk.length >= 16) attempts.push({ secret: vmk, isPrev: false });
    if (vmkPrev.length >= 16 && vmkPrev !== vmk) attempts.push({ secret: vmkPrev, isPrev: true });

    for (const { secret, isPrev } of attempts) {
      try {
        const key = await deriveVaultAesKeyHkdf(
          secret,
          'insiderview-broker-vault-hkdf-salt-v3',
          `user-broker-vault-v3|${userId}|${brokerScope}`,
        );
        const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, cipher);
        const parsed = JSON.parse(decoder.decode(plainBuf)) as Record<string, unknown>;
        return { data: parsed, needsReEncrypt: isPrev && vmk.length >= 16 };
      } catch {
        // Try next candidate rotation key
      }
    }
    return { data: null, needsReEncrypt: false };
  }

  if (parts.length === 4 && parts[0] === 'v2' && parts[1] === 'vmk') {
    let iv: Uint8Array<ArrayBuffer>;
    let cipher: Uint8Array<ArrayBuffer>;
    try {
      iv = base64ToBytes(parts[2]);
      cipher = base64ToBytes(parts[3]);
    } catch {
      return { data: null, needsReEncrypt: false };
    }
    const aad = encoder.encode(`iv-broker-vault-v2:${userId}`);
    const candidates = [vmk, vmkPrev].filter((s) => s.length >= 16);
    for (const secret of candidates) {
      try {
        const key = await deriveLegacyVaultAesKeyFromSecret(secret, 'user-broker-vault-v2-vmk', userId);
        const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, cipher);
        const parsed = JSON.parse(decoder.decode(plainBuf)) as Record<string, unknown>;
        return { data: parsed, needsReEncrypt: vmk.length >= 16 };
      } catch {
        // Try next candidate rotation key
      }
    }
    return { data: null, needsReEncrypt: false };
  }

  if (parts.length === 3 && parts[0] === 'v1') {
    let iv: Uint8Array<ArrayBuffer>;
    let cipher: Uint8Array<ArrayBuffer>;
    try {
      iv = base64ToBytes(parts[1]);
      cipher = base64ToBytes(parts[2]);
    } catch {
      return { data: null, needsReEncrypt: false };
    }
    const candidates = [jwtSecret, vmk, vmkPrev].filter((s) => s.length >= 16);
    for (const secret of candidates) {
      try {
        const key = await deriveLegacyVaultAesKeyFromSecret(secret, 'user-broker-vault-v1', userId);
        const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, cipher);
        const parsed = JSON.parse(decoder.decode(plainBuf)) as Record<string, unknown>;
        return { data: parsed, needsReEncrypt: vmk.length >= 16 };
      } catch {
        // Try next candidate key
      }
    }
  }
  return { data: null, needsReEncrypt: false };
}

/**
 * Backwards-compatible wrapper returning decrypted credentials or `null`.
 */
export async function decryptBrokerCredentials(
  env: WorkerEnv,
  userId: string,
  encoded: string,
  brokerId?: string,
): Promise<Record<string, unknown> | null> {
  const { data } = await decryptBrokerCredentialsDetailed(env, userId, encoded, brokerId);
  return data;
}

export function maskBrokerLabel(raw: string): string {
  const clean = String(raw || '').trim();
  if (!clean) return 'Connected';
  if (clean.length <= 4) return `${clean[0]}***`;
  return `${clean.slice(0, 3)}***${clean.slice(-2)}`;
}

export function extractAuthCodeFromInput(rawInput: string, paramNames: string[]): string {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return '';
  if (trimmed.includes('://') || trimmed.includes('?') || trimmed.includes('=')) {
    try {
      const normalized = trimmed.startsWith('http') ? trimmed : `https://callback.local/?${trimmed.replace(/^\?/, '')}`;
      const u = new URL(normalized);
      for (const name of paramNames) {
        const v = u.searchParams.get(name);
        if (v && v.trim()) return v.trim();
      }
    } catch {
      // Fall through to raw token
    }
  }
  return trimmed;
}

/**
 * Generates the official direct broker login / OAuth authorization URL for public users.
 */
function isAllowedBrokerRedirectUri(candidate: string, workerOrigin: string): boolean {
  try {
    const parsed = new URL(candidate);
    if (parsed.username || parsed.password) return false;
    const workerUrl = new URL(workerOrigin);
    if (parsed.origin === workerUrl.origin) return true;
    const host = parsed.hostname.toLowerCase();
    if (parsed.protocol === 'http:' && (host === '127.0.0.1' || host === 'localhost')) return true;
    if (
      parsed.protocol === 'https:' &&
      (host === 'insiderview-web.pages.dev' ||
        host === 'insiderview.pages.dev' ||
        host === 'app.insiderview.in' ||
        host === 'insiderview.in')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function buildBrokerDirectLoginUrl(
  brokerId: IndianBrokerId,
  params: { apiKey?: string; appId?: string; redirectUri?: string; state?: string },
  workerOrigin: string,
): { ok: boolean; loginUrl?: string; redirectUri?: string; requiresAppKey?: boolean; error?: string } {
  const desc = getIndianBrokerDescriptor(brokerId);
  if (!desc) return { ok: false, error: 'Unsupported broker.' };

  const cleanOrigin = workerOrigin.replace(/\/+$/, '');
  const defaultRedirect = `${cleanOrigin}/api/brokers/oauth-callback?broker=${brokerId}`;
  const candidateRedirect = (params.redirectUri || '').trim();
  if (candidateRedirect && !isAllowedBrokerRedirectUri(candidateRedirect, cleanOrigin)) {
    return {
      ok: false,
      error: 'Invalid redirectUri: must target the Insiderview callback origin or local 127.0.0.1 loopback.',
    };
  }
  const redirectUri = candidateRedirect || defaultRedirect;
  const state = params.state || `iv_${brokerId}_${Date.now().toString(36)}`;
  const key = (params.apiKey || params.appId || '').trim();

  switch (brokerId) {
    case 'zerodha':
      if (!key) return { ok: true, loginUrl: desc.portalUrl, redirectUri, requiresAppKey: true };
      return {
        ok: true,
        loginUrl: `https://kite.zerodha.com/connect/login?v=3&api_key=${encodeURIComponent(key)}`,
        redirectUri,
      };
    case 'upstox':
      if (!key) return { ok: true, loginUrl: desc.portalUrl, redirectUri, requiresAppKey: true };
      return {
        ok: true,
        loginUrl: `https://api.upstox.com/v2/login/authorization/dialog?response_type=code&client_id=${encodeURIComponent(key)}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(state)}`,
        redirectUri,
      };
    case 'fyers':
      if (!key) return { ok: true, loginUrl: desc.portalUrl, redirectUri, requiresAppKey: true };
      return {
        ok: true,
        loginUrl: `https://api-t1.fyers.in/api/v3/generate-authcode?client_id=${encodeURIComponent(key)}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&state=${encodeURIComponent(state)}`,
        redirectUri,
      };
    case 'fivepaisa':
      if (!key) return { ok: true, loginUrl: desc.portalUrl, redirectUri, requiresAppKey: true };
      return {
        ok: true,
        loginUrl: `https://dev-openapi.5paisa.com/WebVendorLogin/VLogin/Index?VendorKey=${encodeURIComponent(key)}&ResponseURL=${encodeURIComponent(redirectUri)}`,
        redirectUri,
      };
    case 'dhan':
    case 'groww':
    case 'samco':
    case 'sahi':
    case 'angelone':
    case 'motilal':
      return { ok: true, loginUrl: desc.portalUrl, redirectUri };
    default:
      return { ok: false, error: 'Unsupported broker.' };
  }
}

export function renderBrokerOAuthCallbackHtml(
  brokerIdRaw: string,
  searchParams: URLSearchParams,
): string {
  const desc = getIndianBrokerDescriptor(brokerIdRaw);
  const escapeHtml = (str: string) =>
    str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  const rawName = desc?.name || brokerIdRaw.replace(/[^A-Za-z0-9 _-]/g, '').slice(0, 32).toUpperCase() || 'Broker';
  const brokerName = escapeHtml(rawName);
  const code =
    searchParams.get('auth_code') ||
    searchParams.get('request_token') ||
    searchParams.get('RequestToken') ||
    searchParams.get('code') ||
    searchParams.get('access_token') ||
    '';
  const safeCode = escapeHtml(code.replace(/[<>&"']/g, ''));
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${brokerName} Login Complete — Insiderview</title>
  <style>
    body { margin:0; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; background:#0B0F19; color:#F8FAFC; display:grid; place-items:center; min-height:100vh; padding:20px; }
    .box { max-width:420px; width:100%; background:#111827; border:1px solid #334155; border-radius:14px; padding:20px; text-align:center; }
    .code { word-break:break-all; background:#0F172A; border:1px solid #1E293B; border-radius:9px; padding:10px; font-family:monospace; font-size:12px; color:#38BDF8; margin:12px 0; }
    button { width:100%; padding:11px; border-radius:9px; border:none; background:#2962FF; color:#FFF; font-weight:800; font-size:14px; cursor:pointer; }
  </style>
</head>
<body>
  <div class="box">
    <h2 style="margin:0 0 8px;">${brokerName} Authorized</h2>
    <p style="font-size:13px;color:#94A3B8;margin:0 0 10px;">
      ${safeCode ? 'Copy this authorization code and paste it in Insiderview Mobile -> Connect Broker:' : 'Authorization complete. Return to Insiderview Mobile to finish connecting.'}
    </p>
    ${safeCode ? `<div id="codeVal" class="code">${safeCode}</div><button onclick="navigator.clipboard.writeText(document.getElementById('codeVal').textContent);this.textContent='Copied! Return to Insiderview App';">Copy Authorization Code</button>` : ''}
  </div>
</body>
</html>`;
}

export async function listUserBrokerConnections(
  env: WorkerEnv,
  userId: string,
): Promise<UserBrokerConnectionView[]> {
  let rows: Array<{
    broker_id: string;
    status: string;
    verified: number;
    is_primary: number;
    connect_mode: string;
    client_label: string;
    connected_at_ms: number;
    updated_at_ms: number;
  }> = [];

  try {
    await ensureUserBrokersSchema(env.DB);
    const res = await env.DB.prepare(
      `SELECT broker_id, status, verified, is_primary, connect_mode, client_label, connected_at_ms, updated_at_ms
         FROM user_broker_connections
        WHERE user_id = ?`,
    )
      .bind(userId)
      .all<{
        broker_id: string;
        status: string;
        verified: number;
        is_primary: number;
        connect_mode: string;
        client_label: string;
        connected_at_ms: number;
        updated_at_ms: number;
      }>();
    rows = res.results || [];
  } catch {
    rows = [];
  }

  const byId = new Map(rows.map((r) => [r.broker_id, r]));
  return INDIAN_BROKER_CATALOG.map((desc) => {
    const row = byId.get(desc.id);
    return {
      brokerId: desc.id,
      name: desc.name,
      shortName: desc.shortName,
      apiLabel: desc.apiLabel,
      accentColor: desc.accentColor,
      connected: Boolean(row && row.status === 'connected'),
      verified: Boolean(row && row.verified === 1),
      isPrimary: Boolean(row && row.is_primary === 1),
      connectMode: row ? (row.connect_mode === 'oauth' ? 'oauth' : 'manual') : null,
      clientLabel: row?.client_label || null,
      connectedAtMs: row?.connected_at_ms ?? null,
      updatedAtMs: row?.updated_at_ms ?? null,
    };
  });
}

export interface ConnectUserBrokerInput {
  brokerId: string;
  mode?: 'oauth' | 'manual';
  authCodeOrUrl?: string;
  redirectUri?: string;
  credentials?: Record<string, string | undefined>;
}

/**
 * Verifies / exchanges OAuth or manual broker credentials, encrypts with per-user AES-256-GCM,
 * and stores the connection in Cloudflare D1.
 */
export async function connectUserBroker(
  env: WorkerEnv,
  userId: string,
  input: ConnectUserBrokerInput,
  workerOrigin: string,
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
): Promise<{
  status: number;
  body: {
    ok: boolean;
    brokerId?: IndianBrokerId;
    verified?: boolean;
    clientLabel?: string;
    message?: string;
    error?: string;
    connections?: UserBrokerConnectionView[];
  };
}> {
  const brokerIdRaw = String(input?.brokerId || '').trim().toLowerCase();
  if (!isValidIndianBrokerId(brokerIdRaw)) {
    return { status: 400, body: { ok: false, error: 'Unsupported Indian broker selected.' } };
  }
  const brokerId: IndianBrokerId = brokerIdRaw;
  const desc = getIndianBrokerDescriptor(brokerId)!;
  const mode: 'oauth' | 'manual' = input.mode === 'oauth' ? 'oauth' : 'manual';
  const creds = input.credentials || {};
  const clean = (k: string) => String(creds[k] || '').trim();
  const defaultRedirect = `${workerOrigin.replace(/\/+$/, '')}/api/brokers/oauth-callback?broker=${brokerId}`;
  const candidateRedirect = (input.redirectUri || '').trim();
  if (candidateRedirect && !isAllowedBrokerRedirectUri(candidateRedirect, workerOrigin)) {
    return { status: 400, body: { ok: false, error: 'Invalid redirectUri for broker OAuth exchange.' } };
  }
  const redirectUri = candidateRedirect || defaultRedirect;

  let accessToken = clean('accessToken') || clean('sessionToken');
  let clientLabel = clean('clientId') || clean('userId') || clean('clientCode') || clean('apiKey') || clean('appId');
  let verified = false;
  let verifyMessage = `${desc.name} credentials encrypted & saved.`;

  const authCode = extractAuthCodeFromInput(input.authCodeOrUrl || '', [
    desc.codeParamName,
    'auth_code',
    'request_token',
    'RequestToken',
    'code',
    'access_token',
  ]);

  try {
    if (brokerId === 'zerodha') {
      const apiKey = clean('apiKey');
      const apiSecret = clean('apiSecret');
      if (!apiKey) {
        return { status: 400, body: { ok: false, error: 'Zerodha Kite API Key is required.' } };
      }
      if (mode === 'oauth' && authCode) {
        if (!apiSecret) {
          return { status: 400, body: { ok: false, error: 'Zerodha Kite API Secret is required to exchange request_token.' } };
        }
        const checksum = await sha256Hex(`${apiKey}${authCode}${apiSecret}`);
        const r = await fetchFn('https://api.kite.trade/session/token', {
          method: 'POST',
          headers: { 'X-Kite-Version': '3', 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ api_key: apiKey, request_token: authCode, checksum }).toString(),
        });
        const j = (await r.json().catch(() => ({}))) as {
          status?: string;
          message?: string;
          data?: { access_token?: string; user_id?: string; user_name?: string };
        };
        if (!r.ok || !j.data?.access_token) {
          return { status: 400, body: { ok: false, error: j.message || 'Zerodha Kite token exchange failed.' } };
        }
        accessToken = j.data.access_token;
        clientLabel = j.data.user_id || j.data.user_name || apiKey;
        verified = true;
        verifyMessage = `Zerodha Kite live session verified (${maskBrokerLabel(clientLabel)}).`;
      } else if (accessToken) {
        try {
          const r = await fetchFn('https://api.kite.trade/user/profile', {
            headers: { 'X-Kite-Version': '3', Authorization: `token ${apiKey}:${accessToken}` },
          });
          if (r.ok) {
            const j = (await r.json().catch(() => ({}))) as { data?: { user_id?: string } };
            if (j.data?.user_id) clientLabel = j.data.user_id;
            verified = true;
            verifyMessage = `Zerodha Kite live profile verified (${maskBrokerLabel(clientLabel)}).`;
          }
        } catch {
          // Allow saving encrypted manual token if broker API transiently unreachable
        }
      } else {
        return {
          status: 400,
          body: { ok: false, error: 'Provide either Kite request_token (Direct Login) or Access Token (Manual).' },
        };
      }
    } else if (brokerId === 'upstox') {
      const apiKey = clean('apiKey');
      const apiSecret = clean('apiSecret');
      if (mode === 'oauth' && authCode) {
        if (!apiKey || !apiSecret) {
          return { status: 400, body: { ok: false, error: 'Upstox API Key and API Secret are required for Direct OAuth.' } };
        }
        const r = await fetchFn('https://api.upstox.com/v2/login/authorization/token', {
          method: 'POST',
          headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            code: authCode,
            client_id: apiKey,
            client_secret: apiSecret,
            redirect_uri: redirectUri,
            grant_type: 'authorization_code',
          }).toString(),
        });
        const j = (await r.json().catch(() => ({}))) as { access_token?: string; user_id?: string; errors?: Array<{ message?: string }> };
        if (!r.ok || !j.access_token) {
          return { status: 400, body: { ok: false, error: j.errors?.[0]?.message || 'Upstox OAuth token exchange failed.' } };
        }
        accessToken = j.access_token;
        clientLabel = j.user_id || apiKey;
        verified = true;
        verifyMessage = `Upstox live session verified (${maskBrokerLabel(clientLabel)}).`;
      } else if (accessToken) {
        try {
          const r = await fetchFn('https://api.upstox.com/v2/user/profile', {
            headers: { Accept: 'application/json', Authorization: `Bearer ${accessToken}` },
          });
          if (r.ok) {
            const j = (await r.json().catch(() => ({}))) as { data?: { user_id?: string } };
            if (j.data?.user_id) clientLabel = j.data.user_id;
            verified = true;
            verifyMessage = `Upstox live profile verified (${maskBrokerLabel(clientLabel)}).`;
          }
        } catch {
          // Fallback to saved token
        }
      } else {
        return { status: 400, body: { ok: false, error: 'Provide Upstox OAuth code or Access Token.' } };
      }
    } else if (brokerId === 'dhan') {
      const clientId = clean('clientId');
      if (!accessToken && authCode) accessToken = authCode;
      if (!clientId || !accessToken) {
        return { status: 400, body: { ok: false, error: 'Dhan Client ID and DhanHQ Access Token are required.' } };
      }
      clientLabel = clientId;
      try {
        const r = await fetchFn('https://api.dhan.co/v2/profile', {
          headers: { Accept: 'application/json', 'access-token': accessToken, 'client-id': clientId },
        });
        if (r.ok) {
          verified = true;
          verifyMessage = `DhanHQ v2 live session verified (${maskBrokerLabel(clientId)}).`;
        }
      } catch {
        // Save encrypted manual credentials
      }
    } else if (brokerId === 'fyers') {
      const appId = clean('appId');
      const secretKey = clean('secretKey');
      if (!appId) {
        return { status: 400, body: { ok: false, error: 'FYERS App ID (e.g. XXXXX-100) is required.' } };
      }
      clientLabel = appId;
      if (mode === 'oauth' && authCode) {
        if (!secretKey) {
          return { status: 400, body: { ok: false, error: 'FYERS Secret Key is required to exchange auth_code.' } };
        }
        const appIdHash = await sha256Hex(`${appId}:${secretKey}`);
        const r = await fetchFn('https://api-t1.fyers.in/api/v3/validate-authcode', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ grant_type: 'authorization_code', appIdHash, code: authCode }),
        });
        const j = (await r.json().catch(() => ({}))) as { s?: string; access_token?: string; message?: string };
        if (!r.ok || !j.access_token) {
          return { status: 400, body: { ok: false, error: j.message || 'FYERS auth_code validation failed.' } };
        }
        accessToken = j.access_token;
        verified = true;
        verifyMessage = `FYERS v3 live session verified (${maskBrokerLabel(appId)}).`;
      } else if (accessToken) {
        try {
          const r = await fetchFn('https://api-t1.fyers.in/api/v3/profile', {
            headers: { Authorization: `${appId}:${accessToken}` },
          });
          if (r.ok) {
            verified = true;
            verifyMessage = `FYERS v3 live profile verified (${maskBrokerLabel(appId)}).`;
          }
        } catch {
          // Keep encrypted token
        }
      } else {
        return { status: 400, body: { ok: false, error: 'Provide FYERS auth_code (Direct Login) or Access Token.' } };
      }
    } else if (brokerId === 'samco') {
      const samcoUser = clean('userId');
      const samcoPass = clean('password');
      const yob = clean('yob');
      if (!samcoUser) {
        return { status: 400, body: { ok: false, error: 'Samco Client ID is required.' } };
      }
      clientLabel = samcoUser;
      if (samcoPass && yob) {
        const r = await fetchFn('https://api.stocknote.com/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ userId: samcoUser, password: samcoPass, yob }),
        });
        const j = (await r.json().catch(() => ({}))) as {
          status?: string;
          sessionToken?: string;
          statusMessage?: string;
        };
        if (!r.ok || !j.sessionToken) {
          return { status: 400, body: { ok: false, error: j.statusMessage || 'Samco StockNote login failed.' } };
        }
        accessToken = j.sessionToken;
        verified = true;
        verifyMessage = `Samco StockNote live session verified (${maskBrokerLabel(samcoUser)}).`;
      } else if (!accessToken) {
        return {
          status: 400,
          body: { ok: false, error: 'Enter Samco Password + Year of Birth for Direct Login, or paste a Session Token.' },
        };
      }
    } else if (brokerId === 'groww') {
      const apiKey = clean('apiKey');
      if (!accessToken && authCode) accessToken = authCode;
      if (!apiKey || !accessToken) {
        return { status: 400, body: { ok: false, error: 'Groww API Key and Access Token are required.' } };
      }
      const r = await fetchFn('https://api.groww.in/v1/user/detail', {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
          'X-API-VERSION': '1.0',
          'X-API-KEY': apiKey,
        },
      });
      const j = (await r.json().catch(() => ({}))) as {
        status?: string;
        payload?: { ucc?: string; user_id?: string; name?: string };
        ucc?: string;
        message?: string;
        error?: { message?: string };
      };
      if (!r.ok || j.status === 'FAILURE') {
        return {
          status: 400,
          body: {
            ok: false,
            error: j.error?.message || j.message || `Groww Trade API verification failed (HTTP ${r.status}).`,
          },
        };
      }
      clientLabel = j.payload?.ucc || j.payload?.user_id || j.ucc || clean('clientId') || apiKey;
      verified = true;
      verifyMessage = `Groww Trade API live profile verified (${maskBrokerLabel(clientLabel)}).`;
    } else if (brokerId === 'fivepaisa') {
      const clientCode = clean('clientCode');
      const appKey = clean('appKey');
      if (!accessToken && authCode) accessToken = authCode;
      if ((!clientCode && !appKey) || !accessToken) {
        return { status: 400, body: { ok: false, error: '5paisa Client Code/App Key and Access Token (or RequestToken) are required.' } };
      }
      const r = await fetchFn('https://Openapi.5paisa.com/VendorsAPI/Service1.svc/V4/Margin', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `bearer ${accessToken}`,
        },
        body: JSON.stringify({
          head: { key: appKey || clientCode },
          body: { ClientCode: clientCode || appKey },
        }),
      });
      const j = (await r.json().catch(() => ({}))) as {
        body?: { Status?: number; Message?: string };
        Message?: string;
      };
      if (!r.ok || (typeof j.body?.Status === 'number' && j.body.Status !== 0)) {
        return {
          status: 400,
          body: {
            ok: false,
            error: j.body?.Message || j.Message || `5paisa XStream session verification failed (HTTP ${r.status}).`,
          },
        };
      }
      clientLabel = clientCode || appKey;
      verified = true;
      verifyMessage = `5paisa XStream API live session verified (${maskBrokerLabel(clientLabel)}).`;
    } else if (brokerId === 'sahi') {
      const clientId = clean('clientId');
      const apiKey = clean('apiKey');
      if (!accessToken && authCode) accessToken = authCode;
      if (!clientId || !accessToken) {
        return { status: 400, body: { ok: false, error: 'Sahi Client ID and Access Token are required.' } };
      }
      const r = await fetchFn('https://api.sahi.com/v1/profile', {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
          'X-Client-Id': clientId,
          ...(apiKey ? { 'X-Api-Key': apiKey } : {}),
        },
      });
      const j = (await r.json().catch(() => ({}))) as {
        status?: string;
        data?: { client_id?: string; user_id?: string };
        message?: string;
        error?: string;
      };
      if (!r.ok || j.status === 'error') {
        return {
          status: 400,
          body: {
            ok: false,
            error: j.message || j.error || `Sahi Trading API verification failed (HTTP ${r.status}).`,
          },
        };
      }
      clientLabel = j.data?.client_id || j.data?.user_id || clientId;
      verified = true;
      verifyMessage = `Sahi Trading API live profile verified (${maskBrokerLabel(clientLabel)}).`;
    } else if (brokerId === 'angelone') {
      const clientCode = clean('clientId') || clean('userId');
      const apiKey = clean('apiKey');
      const mpinOrPass = clean('password');
      const totp = clean('totp');
      if (!clientCode || !apiKey) {
        return { status: 400, body: { ok: false, error: 'Angel One Client Code and SmartAPI Key are required.' } };
      }
      clientLabel = clientCode;
      const angelHeaders = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-UserType': 'USER',
        'X-SourceID': 'WEB',
        'X-ClientLocalIP': '127.0.0.1',
        'X-ClientPublicIP': '127.0.0.1',
        'X-MACAddress': '00:00:00:00:00:00',
        'X-PrivateKey': apiKey,
      };
      if (mpinOrPass && totp) {
        const r = await fetchFn(
          'https://apiconnect.angelone.in/rest/auth/angelbroking/user/v1/loginByPassword',
          {
            method: 'POST',
            headers: angelHeaders,
            body: JSON.stringify({ clientcode: clientCode, password: mpinOrPass, totp }),
          },
        );
        const j = (await r.json().catch(() => ({}))) as {
          status?: boolean;
          message?: string;
          data?: { jwtToken?: string };
        };
        if (!r.ok || j.status === false || !j.data?.jwtToken) {
          return {
            status: 400,
            body: { ok: false, error: j.message || `Angel One SmartAPI login failed (HTTP ${r.status}).` },
          };
        }
        accessToken = j.data.jwtToken.replace(/^Bearer\s+/i, '').trim();
        verified = true;
        verifyMessage = `Angel One SmartAPI live session verified (${maskBrokerLabel(clientCode)}).`;
      } else if (accessToken) {
        const cleanJwt = accessToken.replace(/^Bearer\s+/i, '').trim();
        const r = await fetchFn(
          'https://apiconnect.angelone.in/rest/secure/angelbroking/user/v1/getProfile',
          {
            method: 'GET',
            headers: { ...angelHeaders, Authorization: `Bearer ${cleanJwt}` },
          },
        );
        const j = (await r.json().catch(() => ({}))) as {
          status?: boolean;
          message?: string;
          data?: { clientcode?: string };
        };
        if (!r.ok || j.status === false) {
          return {
            status: 400,
            body: { ok: false, error: j.message || `Angel One JWT verification failed (HTTP ${r.status}).` },
          };
        }
        accessToken = cleanJwt;
        clientLabel = j.data?.clientcode || clientCode;
        verified = true;
        verifyMessage = `Angel One SmartAPI live profile verified (${maskBrokerLabel(clientLabel)}).`;
      } else {
        return {
          status: 400,
          body: { ok: false, error: 'Enter Angel One MPIN + 6-digit TOTP for Direct Login, or paste a SmartAPI JWT token.' },
        };
      }
    } else if (brokerId === 'motilal') {
      const clientId = clean('clientId') || clean('userId');
      const apiKey = clean('apiKey');
      const password = clean('password');
      const totp = clean('totp');
      if (!clientId || !apiKey) {
        return { status: 400, body: { ok: false, error: 'Motilal Oswal Client ID and API Key are required.' } };
      }
      clientLabel = clientId;
      const mofslHeaders = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        UserAgent: 'MOSL/V.1.1.0',
        ApiKey: apiKey,
        ClientLocalIp: '127.0.0.1',
        ClientPublicIp: '127.0.0.1',
        MacAddress: '00:00:00:00:00:00',
        SourceId: 'WEB',
        vendorinfo: clientId,
        osname: 'Windows',
        osversion: '10',
        devicemodel: 'Desktop',
        manufacturer: 'Insiderview',
        productname: 'Insiderview',
        productversion: '1.0',
        browsername: 'Chrome',
        browserversion: '120',
      };
      if (password && totp) {
        const r = await fetchFn('https://openapi.motilaloswal.com/rest/login/v3/authdirectapi', {
          method: 'POST',
          headers: mofslHeaders,
          body: JSON.stringify({
            userid: clientId,
            password,
            '2FA': totp,
            totp,
          }),
        });
        const j = (await r.json().catch(() => ({}))) as {
          status?: string;
          message?: string;
          AuthToken?: string;
          data?: { AuthToken?: string };
        };
        const minted = j.AuthToken || j.data?.AuthToken || '';
        if (!r.ok || String(j.status || '').toUpperCase() === 'ERROR' || !minted) {
          return {
            status: 400,
            body: { ok: false, error: j.message || `Motilal Oswal MOFSL login failed (HTTP ${r.status}).` },
          };
        }
        accessToken = minted.trim();
        verified = true;
        verifyMessage = `Motilal Oswal Open API live session verified (${maskBrokerLabel(clientId)}).`;
      } else if (accessToken) {
        const r = await fetchFn('https://openapi.motilaloswal.com/rest/report/v1/getreportmarginSummary', {
          method: 'POST',
          headers: { ...mofslHeaders, Authorization: accessToken },
          body: JSON.stringify({ clientcode: clientId }),
        });
        const j = (await r.json().catch(() => ({}))) as { status?: string; message?: string };
        if (!r.ok || String(j.status || '').toUpperCase() === 'ERROR') {
          return {
            status: 400,
            body: { ok: false, error: j.message || `Motilal Oswal AuthToken verification failed (HTTP ${r.status}).` },
          };
        }
        verified = true;
        verifyMessage = `Motilal Oswal Open API live profile verified (${maskBrokerLabel(clientId)}).`;
      } else {
        return {
          status: 400,
          body: { ok: false, error: 'Enter Motilal Oswal Password + 2FA/TOTP for Direct Login, or paste an AuthToken.' },
        };
      }
    }
  } catch (err) {
    return {
      status: 502,
      body: { ok: false, error: err instanceof Error ? err.message : `Unable to connect ${desc.name}.` },
    };
  }

  const nowMs = Date.now();
  const maskedLabel = maskBrokerLabel(clientLabel || desc.shortName);
  // Never store Samco plaintext password once sessionToken is minted
  const storableCreds: Record<string, unknown> = {
    brokerId,
    mode,
    clientLabel: maskedLabel,
    apiKey: clean('apiKey') || clean('appId') || clean('appKey') || undefined,
    clientId: clean('clientId') || clean('userId') || clean('clientCode') || undefined,
    accessToken,
    savedAtMs: nowMs,
  };

  await ensureUserBrokersSchema(env.DB);
  const existingPrimary = await env.DB.prepare(
    'SELECT broker_id FROM user_broker_connections WHERE user_id = ? AND is_primary = 1 LIMIT 1',
  )
    .bind(userId)
    .first<{ broker_id: string }>();
  const shouldBePrimary = !existingPrimary || existingPrimary.broker_id === brokerId ? 1 : 0;

  const encryptedPayload = await encryptBrokerCredentials(env, userId, { ...storableCreds, brokerId }, brokerId);
  await env.DB.prepare(
    `INSERT INTO user_broker_connections
       (user_id, broker_id, status, verified, is_primary, connect_mode, client_label, encrypted_payload, connected_at_ms, updated_at_ms)
     VALUES (?, ?, 'connected', ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, broker_id) DO UPDATE SET
       status = 'connected',
       verified = excluded.verified,
       is_primary = CASE WHEN user_broker_connections.is_primary = 1 THEN 1 ELSE excluded.is_primary END,
       connect_mode = excluded.connect_mode,
       client_label = excluded.client_label,
       encrypted_payload = excluded.encrypted_payload,
       updated_at_ms = excluded.updated_at_ms`,
  )
    .bind(
      userId,
      brokerId,
      verified ? 1 : 0,
      shouldBePrimary,
      mode,
      maskedLabel,
      encryptedPayload,
      nowMs,
      nowMs,
    )
    .run();

  const connections = await listUserBrokerConnections(env, userId);
  return {
    status: 200,
    body: {
      ok: true,
      brokerId,
      verified,
      clientLabel: maskedLabel,
      message: verifyMessage,
      connections,
    },
  };
}

export async function setPrimaryUserBroker(
  env: WorkerEnv,
  userId: string,
  brokerIdRaw: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const brokerId = String(brokerIdRaw || '').trim().toLowerCase();
  if (!isValidIndianBrokerId(brokerId)) {
    return { status: 400, body: { ok: false, error: 'Unsupported brokerId.' } };
  }
  await ensureUserBrokersSchema(env.DB);
  const row = await env.DB.prepare(
    'SELECT broker_id FROM user_broker_connections WHERE user_id = ? AND broker_id = ?',
  )
    .bind(userId, brokerId)
    .first<{ broker_id: string }>();
  if (!row) {
    return { status: 404, body: { ok: false, error: 'Connect this broker before setting it as primary.' } };
  }
  const nowMs = Date.now();
  await env.DB.batch([
    env.DB.prepare('UPDATE user_broker_connections SET is_primary = 0 WHERE user_id = ?').bind(userId),
    env.DB.prepare(
      'UPDATE user_broker_connections SET is_primary = 1, updated_at_ms = ? WHERE user_id = ? AND broker_id = ?',
    ).bind(nowMs, userId, brokerId),
  ]);
  const connections = await listUserBrokerConnections(env, userId);
  return { status: 200, body: { ok: true, primaryBrokerId: brokerId, connections } };
}

export async function disconnectUserBroker(
  env: WorkerEnv,
  userId: string,
  brokerIdRaw: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const brokerId = String(brokerIdRaw || '').trim().toLowerCase();
  if (!isValidIndianBrokerId(brokerId)) {
    return { status: 400, body: { ok: false, error: 'Unsupported brokerId.' } };
  }
  await ensureUserBrokersSchema(env.DB);
  await env.DB.prepare('DELETE FROM user_broker_connections WHERE user_id = ? AND broker_id = ?')
    .bind(userId, brokerId)
    .run();
  const connections = await listUserBrokerConnections(env, userId);
  return { status: 200, body: { ok: true, disconnected: brokerId, connections } };
}

export interface StoredPersonalBrokerSession {
  brokerId: IndianBrokerId;
  apiKey?: string;
  clientId?: string;
  accessToken: string;
}

const DHAN_SECURITY_MAP: Readonly<Record<string, { segment: 'IDX_I' | 'NSE_EQ' | 'BSE_EQ'; securityId: number }>> = {
  NIFTY: { segment: 'IDX_I', securityId: 13 },
  NIFTY50: { segment: 'IDX_I', securityId: 13 },
  'NIFTY 50': { segment: 'IDX_I', securityId: 13 },
  BANKNIFTY: { segment: 'IDX_I', securityId: 25 },
  NIFTYBANK: { segment: 'IDX_I', securityId: 25 },
  'NIFTY BANK': { segment: 'IDX_I', securityId: 25 },
  FINNIFTY: { segment: 'IDX_I', securityId: 27 },
  MIDCPNIFTY: { segment: 'IDX_I', securityId: 442 },
  INDIAVIX: { segment: 'IDX_I', securityId: 21 },
  SENSEX: { segment: 'IDX_I', securityId: 51 },
  RELIANCE: { segment: 'NSE_EQ', securityId: 2885 },
  TCS: { segment: 'NSE_EQ', securityId: 11536 },
  INFY: { segment: 'NSE_EQ', securityId: 1594 },
  HDFCBANK: { segment: 'NSE_EQ', securityId: 1333 },
  ICICIBANK: { segment: 'NSE_EQ', securityId: 4963 },
  SBIN: { segment: 'NSE_EQ', securityId: 3045 },
  ITC: { segment: 'NSE_EQ', securityId: 1660 },
  LT: { segment: 'NSE_EQ', securityId: 11483 },
  AXISBANK: { segment: 'NSE_EQ', securityId: 5900 },
  KOTAKBANK: { segment: 'NSE_EQ', securityId: 1922 },
  BHARTIARTL: { segment: 'NSE_EQ', securityId: 10604 },
  TATAMOTORS: { segment: 'NSE_EQ', securityId: 3456 },
  TATASTEEL: { segment: 'NSE_EQ', securityId: 3499 },
  BAJFINANCE: { segment: 'NSE_EQ', securityId: 317 },
  MARUTI: { segment: 'NSE_EQ', securityId: 10999 },
  SUNPHARMA: { segment: 'NSE_EQ', securityId: 3351 },
  WIPRO: { segment: 'NSE_EQ', securityId: 3787 },
  HCLTECH: { segment: 'NSE_EQ', securityId: 7229 },
  ADANIENT: { segment: 'NSE_EQ', securityId: 25 },
};

export function normalizeIndianRootSymbol(rawSymbol: string): string {
  return String(rawSymbol || '')
    .trim()
    .toUpperCase()
    .replace(/^(?:FYERS|NSE|BSE|MCX|NFO):(?:INDEX|STOCK|EQUITY|SPOT|FUTURES|OPTIONS):/i, '')
    .replace(/^(?:FYERS|NSE|BSE|MCX|NFO):/i, '')
    .replace(/-EQ$/i, '')
    .replace(/-INDEX$/i, '')
    .trim();
}

export function resolveDhanSecuritySpec(
  rawSymbol: string,
  explicitSecurityId?: string | number,
): { segment: 'IDX_I' | 'NSE_EQ' | 'BSE_EQ' | 'NSE_FNO'; securityId: number } | null {
  if (explicitSecurityId !== undefined && explicitSecurityId !== null && String(explicitSecurityId).trim()) {
    const parsed = Number(explicitSecurityId);
    if (Number.isInteger(parsed) && parsed > 0) {
      const upper = String(rawSymbol || '').toUpperCase();
      const seg = upper.includes(':BSE:')
        ? 'BSE_EQ'
        : upper.includes(':NFO:') || /(FUT|CE|PE)$/.test(upper)
          ? 'NSE_FNO'
          : 'NSE_EQ';
      return { segment: seg, securityId: parsed };
    }
  }
  const clean = normalizeIndianRootSymbol(rawSymbol);
  const mapped = DHAN_SECURITY_MAP[clean];
  return mapped ? { ...mapped } : null;
}

const KITE_SYMBOL_MAP: Readonly<Record<string, string>> = {
  NIFTY: 'NSE:NIFTY 50',
  NIFTY50: 'NSE:NIFTY 50',
  'NIFTY 50': 'NSE:NIFTY 50',
  BANKNIFTY: 'NSE:NIFTY BANK',
  NIFTYBANK: 'NSE:NIFTY BANK',
  'NIFTY BANK': 'NSE:NIFTY BANK',
  FINNIFTY: 'NSE:NIFTY FIN SERVICE',
  MIDCPNIFTY: 'NSE:NIFTY MID SELECT',
  INDIAVIX: 'NSE:INDIA VIX',
  SENSEX: 'BSE:SENSEX',
};

const UPSTOX_INDEX_MAP: Readonly<Record<string, string>> = {
  NIFTY: 'NSE_INDEX|Nifty 50',
  NIFTY50: 'NSE_INDEX|Nifty 50',
  'NIFTY 50': 'NSE_INDEX|Nifty 50',
  BANKNIFTY: 'NSE_INDEX|Nifty Bank',
  NIFTYBANK: 'NSE_INDEX|Nifty Bank',
  FINNIFTY: 'NSE_INDEX|Nifty Fin Service',
  INDIAVIX: 'NSE_INDEX|India VIX',
  SENSEX: 'BSE_INDEX|SENSEX',
};

function resolveZerodhaKiteQuoteSymbol(rawSymbol: string): string {
  const clean = String(rawSymbol || '')
    .trim()
    .toUpperCase()
    .replace(/^(?:FYERS|NSE|BSE):(?:INDEX|STOCK|EQUITY|SPOT|FUTURES|OPTIONS):/i, '')
    .replace(/^(?:FYERS|NSE):/i, '')
    .replace(/-EQ$/i, '')
    .replace(/-INDEX$/i, '')
    .trim();
  if (KITE_SYMBOL_MAP[clean]) return KITE_SYMBOL_MAP[clean];
  return `NSE:${clean || 'NIFTY 50'}`;
}

export function resolveUpstoxInstrumentKey(rawSymbol: string): string {
  const clean = normalizeIndianRootSymbol(rawSymbol);
  if (UPSTOX_INDEX_MAP[clean]) return UPSTOX_INDEX_MAP[clean];
  return `NSE_EQ|${clean}`;
}

export async function getConnectedBrokerSessionById(
  env: WorkerEnv,
  userId: string,
  brokerId: IndianBrokerId,
): Promise<StoredPersonalBrokerSession | null> {
  if (!userId || !env.DB || !isValidIndianBrokerId(brokerId)) return null;
  await ensureUserBrokersSchema(env.DB);
  const row = await env.DB.prepare(
    `SELECT broker_id, encrypted_payload
     FROM user_broker_connections
     WHERE user_id = ? AND broker_id = ? AND status = 'connected'
     LIMIT 1`,
  )
    .bind(userId, brokerId)
    .first<{ broker_id: string; encrypted_payload: string }>();
  if (!row || !isValidIndianBrokerId(row.broker_id)) return null;
  const { data: creds, needsReEncrypt } = await decryptBrokerCredentialsDetailed(
    env,
    userId,
    row.encrypted_payload,
    row.broker_id,
  );
  if (!creds) return null;
  if (typeof creds.brokerId === 'string' && creds.brokerId.trim() && creds.brokerId.trim() !== row.broker_id) {
    return null;
  }
  if (needsReEncrypt) {
    try {
      const upgraded = await encryptBrokerCredentials(env, userId, { ...creds, brokerId: row.broker_id }, row.broker_id);
      await env.DB.prepare(
        `UPDATE user_broker_connections
         SET encrypted_payload = ?, updated_at_ms = ?
         WHERE user_id = ? AND broker_id = ? AND encrypted_payload = ?`,
      )
        .bind(upgraded, Date.now(), userId, row.broker_id, row.encrypted_payload)
        .run();
    } catch {
      // Best-effort lazy migration
    }
  }
  const accessToken = typeof creds?.accessToken === 'string' ? creds.accessToken.trim() : '';
  if (!accessToken) return null;
  return {
    brokerId: row.broker_id,
    apiKey: typeof creds?.apiKey === 'string' ? creds.apiKey.trim() : undefined,
    clientId: typeof creds?.clientId === 'string' ? creds.clientId.trim() : undefined,
    accessToken,
  };
}

async function getPrimaryConnectedBrokerSession(
  env: WorkerEnv,
  userId: string,
): Promise<StoredPersonalBrokerSession | null> {
  if (!userId || !env.DB) return null;
  await ensureUserBrokersSchema(env.DB);
  const row = await env.DB.prepare(
    `SELECT broker_id, encrypted_payload
     FROM user_broker_connections
     WHERE user_id = ? AND status = 'connected' AND broker_id NOT IN ('coindcx_live', 'delta_live')
     ORDER BY is_primary DESC, updated_at_ms DESC
     LIMIT 1`,
  )
    .bind(userId)
    .first<{ broker_id: string; encrypted_payload: string }>();
  if (!row || !isValidIndianBrokerId(row.broker_id)) return null;
  const { data: creds, needsReEncrypt } = await decryptBrokerCredentialsDetailed(
    env,
    userId,
    row.encrypted_payload,
    row.broker_id,
  );
  if (!creds) return null;
  if (typeof creds.brokerId === 'string' && creds.brokerId.trim() && creds.brokerId.trim() !== row.broker_id) {
    return null;
  }
  if (needsReEncrypt) {
    try {
      const upgraded = await encryptBrokerCredentials(env, userId, { ...creds, brokerId: row.broker_id }, row.broker_id);
      await env.DB.prepare(
        `UPDATE user_broker_connections
         SET encrypted_payload = ?, updated_at_ms = ?
         WHERE user_id = ? AND broker_id = ? AND encrypted_payload = ?`,
      )
        .bind(upgraded, Date.now(), userId, row.broker_id, row.encrypted_payload)
        .run();
    } catch {
      // Best-effort CAS lazy migration to current VAULT_MASTER_KEY
    }
  }
  const accessToken = typeof creds?.accessToken === 'string' ? creds.accessToken.trim() : '';
  if (!accessToken) return null;
  return {
    brokerId: row.broker_id,
    apiKey: typeof creds?.apiKey === 'string' ? creds.apiKey.trim() : undefined,
    clientId: typeof creds?.clientId === 'string' ? creds.clientId.trim() : undefined,
    accessToken,
  };
}

/**
 * Fetches an NSE live quote directly through the authenticated user's OWN primary
 * connected personal broker session (isolated strictly per user JWT).
 * Returns `null` when unavailable so caller can seamlessly fall back to Central Hub.
 */
export async function fetchPersonalBrokerNseQuote(
  env: WorkerEnv,
  userId: string,
  rawSymbol: string,
  fetchFn: BrokerFetchLike = (input, init) => fetch(input, init),
): Promise<CloudQuoteResponse | null> {
  const session = await getPrimaryConnectedBrokerSession(env, userId);
  if (!session) return null;

  const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ac ? setTimeout(() => ac.abort(), 4_500) : null;
  try {
    if (session.brokerId === 'fyers' && session.apiKey) {
      const fyersSym = resolveFyersSymbolFromCloud(rawSymbol);
      const r = await fetchFn(
        `https://api-t1.fyers.in/data/quotes?symbols=${encodeURIComponent(fyersSym)}`,
        {
          headers: {
            Accept: 'application/json',
            Authorization: `${session.apiKey}:${session.accessToken}`,
          },
          signal: ac?.signal,
        },
      );
      if (!r.ok) return null;
      const json = (await r.json()) as {
        s?: string;
        d?: Array<{ v?: { lp?: number; bid?: number; ask?: number; chp?: number; tt?: number } }>;
      };
      const v = json?.s === 'ok' && Array.isArray(json.d) ? json.d[0]?.v : null;
      if (!v || typeof v.lp !== 'number' || !Number.isFinite(v.lp) || v.lp <= 0) return null;
      return {
        ok: true,
        provider: 'FYERS',
        symbol: rawSymbol.trim().toUpperCase(),
        price: Number(v.lp.toFixed(2)),
        bid: typeof v.bid === 'number' && v.bid > 0 ? Number(v.bid.toFixed(2)) : null,
        ask: typeof v.ask === 'number' && v.ask > 0 ? Number(v.ask.toFixed(2)) : null,
        changePercent: typeof v.chp === 'number' && Number.isFinite(v.chp) ? Number(v.chp.toFixed(2)) : null,
        updatedAtMs: typeof v.tt === 'number' && v.tt > 0 ? v.tt * 1000 : Date.now(),
        source: 'personal_broker:fyers',
      };
    }

    if (session.brokerId === 'zerodha' && session.apiKey) {
      const kiteSym = resolveZerodhaKiteQuoteSymbol(rawSymbol);
      const r = await fetchFn(
        `https://api.kite.trade/quote?i=${encodeURIComponent(kiteSym)}`,
        {
          headers: {
            Accept: 'application/json',
            Authorization: `token ${session.apiKey}:${session.accessToken}`,
            'X-Kite-Version': '3',
          },
          signal: ac?.signal,
        },
      );
      if (!r.ok) return null;
      const json = (await r.json()) as {
        status?: string;
        data?: Record<string, {
          last_price?: number;
          ohlc?: { close?: number };
          depth?: { buy?: Array<{ price?: number }>; sell?: Array<{ price?: number }> };
        }>;
      };
      const item = json?.data?.[kiteSym] ?? Object.values(json?.data || {})[0];
      const lp = Number(item?.last_price);
      if (!Number.isFinite(lp) || lp <= 0) return null;
      const prevClose = Number(item?.ohlc?.close);
      const pct = Number.isFinite(prevClose) && prevClose > 0 ? Number((((lp - prevClose) / prevClose) * 100).toFixed(2)) : null;
      const bid = Number(item?.depth?.buy?.[0]?.price);
      const ask = Number(item?.depth?.sell?.[0]?.price);
      return {
        ok: true,
        provider: 'FYERS',
        symbol: rawSymbol.trim().toUpperCase(),
        price: Number(lp.toFixed(2)),
        bid: Number.isFinite(bid) && bid > 0 ? Number(bid.toFixed(2)) : null,
        ask: Number.isFinite(ask) && ask > 0 ? Number(ask.toFixed(2)) : null,
        changePercent: pct,
        updatedAtMs: Date.now(),
        source: 'personal_broker:zerodha',
      };
    }

    if (session.brokerId === 'upstox') {
      const instKey = resolveUpstoxInstrumentKey(rawSymbol);
      const r = await fetchFn(
        `https://api.upstox.com/v2/market-quote/quotes?instrument_key=${encodeURIComponent(instKey)}`,
        {
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${session.accessToken}`,
          },
          signal: ac?.signal,
        },
      );
      if (!r.ok) return null;
      const json = (await r.json()) as {
        status?: string;
        data?: Record<string, {
          last_price?: number;
          net_change?: number;
          ohlc?: { close?: number };
          depth?: { buy?: Array<{ price?: number }>; sell?: Array<{ price?: number }> };
        }>;
      };
      const item = json?.data?.[instKey] ?? Object.values(json?.data || {})[0];
      const lp = Number(item?.last_price);
      if (!Number.isFinite(lp) || lp <= 0) return null;
      const prevClose = Number(item?.ohlc?.close);
      const pct = Number.isFinite(prevClose) && prevClose > 0 ? Number((((lp - prevClose) / prevClose) * 100).toFixed(2)) : null;
      const bid = Number(item?.depth?.buy?.[0]?.price);
      const ask = Number(item?.depth?.sell?.[0]?.price);
      return {
        ok: true,
        provider: 'FYERS',
        symbol: rawSymbol.trim().toUpperCase(),
        price: Number(lp.toFixed(2)),
        bid: Number.isFinite(bid) && bid > 0 ? Number(bid.toFixed(2)) : null,
        ask: Number.isFinite(ask) && ask > 0 ? Number(ask.toFixed(2)) : null,
        changePercent: pct,
        updatedAtMs: Date.now(),
        source: 'personal_broker:upstox',
      };
    }

    if (session.brokerId === 'dhan' && session.clientId) {
      const spec = resolveDhanSecuritySpec(rawSymbol);
      if (!spec) return null;
      const r = await fetchFn('https://api.dhan.co/v2/marketfeed/quote', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'access-token': session.accessToken,
          'client-id': session.clientId,
        },
        body: JSON.stringify({ [spec.segment]: [spec.securityId] }),
        signal: ac?.signal,
      });
      if (!r.ok) return null;
      const json = (await r.json()) as {
        status?: string;
        data?: Record<string, Record<string, {
          last_price?: number;
          ohlc?: { close?: number };
          depth?: { buy?: Array<{ price?: number }>; sell?: Array<{ price?: number }> };
        }>>;
      };
      const segMap = json?.data?.[spec.segment];
      const item = segMap?.[String(spec.securityId)] ?? (segMap ? Object.values(segMap)[0] : null);
      const lp = Number(item?.last_price);
      if (!Number.isFinite(lp) || lp <= 0) return null;
      const prevClose = Number(item?.ohlc?.close);
      const pct = Number.isFinite(prevClose) && prevClose > 0 ? Number((((lp - prevClose) / prevClose) * 100).toFixed(2)) : null;
      const bid = Number(item?.depth?.buy?.[0]?.price);
      const ask = Number(item?.depth?.sell?.[0]?.price);
      return {
        ok: true,
        provider: 'FYERS',
        symbol: rawSymbol.trim().toUpperCase(),
        price: Number(lp.toFixed(2)),
        bid: Number.isFinite(bid) && bid > 0 ? Number(bid.toFixed(2)) : null,
        ask: Number.isFinite(ask) && ask > 0 ? Number(ask.toFixed(2)) : null,
        changePercent: pct,
        updatedAtMs: Date.now(),
        source: 'personal_broker:dhan',
      };
    }

    if (session.brokerId === 'samco') {
      const cleanSym = normalizeIndianRootSymbol(rawSymbol);
      const r = await fetchFn(
        `https://api.stocknote.com/quote/getQuote?symbolName=${encodeURIComponent(cleanSym)}&exchange=NSE`,
        {
          headers: { Accept: 'application/json', 'x-session-token': session.accessToken },
          signal: ac?.signal,
        },
      );
      if (!r.ok) return null;
      const json = (await r.json()) as {
        status?: string;
        lastTradedPrice?: string | number;
        previousClose?: string | number;
        changePercentage?: string | number;
        bestBids?: Array<{ price?: string | number }>;
        bestAsks?: Array<{ price?: string | number }>;
      };
      const lp = Number(json?.lastTradedPrice);
      if (!Number.isFinite(lp) || lp <= 0) return null;
      const prevClose = Number(json?.previousClose);
      const rawPct = Number(json?.changePercentage);
      const pct = Number.isFinite(rawPct)
        ? Number(rawPct.toFixed(2))
        : Number.isFinite(prevClose) && prevClose > 0
          ? Number((((lp - prevClose) / prevClose) * 100).toFixed(2))
          : null;
      const bid = Number(json?.bestBids?.[0]?.price);
      const ask = Number(json?.bestAsks?.[0]?.price);
      return {
        ok: true,
        provider: 'FYERS',
        symbol: rawSymbol.trim().toUpperCase(),
        price: Number(lp.toFixed(2)),
        bid: Number.isFinite(bid) && bid > 0 ? Number(bid.toFixed(2)) : null,
        ask: Number.isFinite(ask) && ask > 0 ? Number(ask.toFixed(2)) : null,
        changePercent: pct,
        updatedAtMs: Date.now(),
        source: 'personal_broker:samco',
      };
    }

    if (session.brokerId === 'groww') {
      const cleanSym = normalizeIndianRootSymbol(rawSymbol);
      const r = await fetchFn(
        `https://api.groww.in/v1/live-data/quote?exchange=NSE&segment=CASH&trading_symbol=${encodeURIComponent(cleanSym)}`,
        {
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${session.accessToken}`,
            'X-API-VERSION': '1.0',
            ...(session.apiKey ? { 'X-API-KEY': session.apiKey } : {}),
          },
          signal: ac?.signal,
        },
      );
      if (!r.ok) return null;
      const json = (await r.json()) as {
        payload?: {
          last_price?: number;
          day_change_perc?: number;
          ohlc?: { close?: number };
          depth?: { buy?: Array<{ price?: number }>; sell?: Array<{ price?: number }> };
        };
        last_price?: number;
      };
      const p = json?.payload ?? json;
      const lp = Number(p?.last_price);
      if (!Number.isFinite(lp) || lp <= 0) return null;
      const prevClose = Number(json?.payload?.ohlc?.close);
      const rawPct = Number(json?.payload?.day_change_perc);
      const pct = Number.isFinite(rawPct)
        ? Number(rawPct.toFixed(2))
        : Number.isFinite(prevClose) && prevClose > 0
          ? Number((((lp - prevClose) / prevClose) * 100).toFixed(2))
          : null;
      const bid = Number(json?.payload?.depth?.buy?.[0]?.price);
      const ask = Number(json?.payload?.depth?.sell?.[0]?.price);
      return {
        ok: true,
        provider: 'FYERS',
        symbol: rawSymbol.trim().toUpperCase(),
        price: Number(lp.toFixed(2)),
        bid: Number.isFinite(bid) && bid > 0 ? Number(bid.toFixed(2)) : null,
        ask: Number.isFinite(ask) && ask > 0 ? Number(ask.toFixed(2)) : null,
        changePercent: pct,
        updatedAtMs: Date.now(),
        source: 'personal_broker:groww',
      };
    }

    if (session.brokerId === 'fivepaisa') {
      const cleanSym = normalizeIndianRootSymbol(rawSymbol);
      const r = await fetchFn('https://Openapi.5paisa.com/VendorsAPI/Service1.svc/V1/MarketFeed', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `bearer ${session.accessToken}`,
        },
        body: JSON.stringify({
          head: { key: session.apiKey || session.clientId || '' },
          body: {
            Count: 1,
            MarketFeedData: [{ Exch: 'N', ExchType: 'C', Symbol: cleanSym }],
            ClientLoginType: 0,
            RefreshRate: 'H',
          },
        }),
        signal: ac?.signal,
      });
      if (!r.ok) return null;
      const json = (await r.json()) as {
        body?: { Data?: Array<{ LastRate?: number; PClose?: number; ChgPcnt?: number }> };
      };
      const row = json?.body?.Data?.[0];
      const lp = Number(row?.LastRate);
      if (!Number.isFinite(lp) || lp <= 0) return null;
      const prevClose = Number(row?.PClose);
      const rawPct = Number(row?.ChgPcnt);
      const pct = Number.isFinite(rawPct)
        ? Number(rawPct.toFixed(2))
        : Number.isFinite(prevClose) && prevClose > 0
          ? Number((((lp - prevClose) / prevClose) * 100).toFixed(2))
          : null;
      return {
        ok: true,
        provider: 'FYERS',
        symbol: rawSymbol.trim().toUpperCase(),
        price: Number(lp.toFixed(2)),
        bid: null,
        ask: null,
        changePercent: pct,
        updatedAtMs: Date.now(),
        source: 'personal_broker:fivepaisa',
      };
    }

    if (session.brokerId === 'sahi') {
      const cleanSym = normalizeIndianRootSymbol(rawSymbol);
      const r = await fetchFn(
        `https://api.sahi.com/v1/market/quote?exchange=NSE&symbol=${encodeURIComponent(cleanSym)}`,
        {
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${session.accessToken}`,
            ...(session.clientId ? { 'X-Client-Id': session.clientId } : {}),
            ...(session.apiKey ? { 'X-Api-Key': session.apiKey } : {}),
          },
          signal: ac?.signal,
        },
      );
      if (!r.ok) return null;
      const json = (await r.json()) as {
        data?: { ltp?: number; last_price?: number; prev_close?: number; bid?: number; ask?: number };
        ltp?: number;
      };
      const d = json?.data ?? json;
      const lp = Number(d?.ltp ?? json?.data?.last_price);
      if (!Number.isFinite(lp) || lp <= 0) return null;
      const prevClose = Number(json?.data?.prev_close);
      const pct = Number.isFinite(prevClose) && prevClose > 0 ? Number((((lp - prevClose) / prevClose) * 100).toFixed(2)) : null;
      const bid = Number(json?.data?.bid);
      const ask = Number(json?.data?.ask);
      return {
        ok: true,
        provider: 'FYERS',
        symbol: rawSymbol.trim().toUpperCase(),
        price: Number(lp.toFixed(2)),
        bid: Number.isFinite(bid) && bid > 0 ? Number(bid.toFixed(2)) : null,
        ask: Number.isFinite(ask) && ask > 0 ? Number(ask.toFixed(2)) : null,
        changePercent: pct,
        updatedAtMs: Date.now(),
        source: 'personal_broker:sahi',
      };
    }

    if (session.brokerId === 'angelone' && session.apiKey) {
      const spec = resolveDhanSecuritySpec(rawSymbol);
      const token = spec ? String(spec.securityId) : null;
      if (!token) return null;
      const exch = spec?.segment === 'BSE_EQ' ? 'BSE' : 'NSE';
      const r = await fetchFn('https://apiconnect.angelone.in/rest/secure/angelbroking/market/v1/quote/', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${session.accessToken}`,
          'X-UserType': 'USER',
          'X-SourceID': 'WEB',
          'X-ClientLocalIP': '127.0.0.1',
          'X-ClientPublicIP': '127.0.0.1',
          'X-MACAddress': '00:00:00:00:00:00',
          'X-PrivateKey': session.apiKey,
        },
        body: JSON.stringify({ mode: 'FULL', exchangeTokens: { [exch]: [token] } }),
        signal: ac?.signal,
      });
      if (!r.ok) return null;
      const json = (await r.json()) as {
        status?: boolean;
        data?: {
          fetched?: Array<{
            ltp?: number;
            close?: number;
            percentChange?: number;
            depth?: { buy?: Array<{ price?: number }>; sell?: Array<{ price?: number }> };
          }>;
        };
      };
      const row = json?.data?.fetched?.[0];
      const lp = Number(row?.ltp);
      if (!Number.isFinite(lp) || lp <= 0) return null;
      const prevClose = Number(row?.close);
      const rawPct = Number(row?.percentChange);
      const pct = Number.isFinite(rawPct)
        ? Number(rawPct.toFixed(2))
        : Number.isFinite(prevClose) && prevClose > 0
          ? Number((((lp - prevClose) / prevClose) * 100).toFixed(2))
          : null;
      const bid = Number(row?.depth?.buy?.[0]?.price);
      const ask = Number(row?.depth?.sell?.[0]?.price);
      return {
        ok: true,
        provider: 'FYERS',
        symbol: rawSymbol.trim().toUpperCase(),
        price: Number(lp.toFixed(2)),
        bid: Number.isFinite(bid) && bid > 0 ? Number(bid.toFixed(2)) : null,
        ask: Number.isFinite(ask) && ask > 0 ? Number(ask.toFixed(2)) : null,
        changePercent: pct,
        updatedAtMs: Date.now(),
        source: 'personal_broker:angelone',
      };
    }

    if (session.brokerId === 'motilal' && session.apiKey) {
      const spec = resolveDhanSecuritySpec(rawSymbol);
      if (!spec) return null;
      const r = await fetchFn('https://openapi.motilaloswal.com/rest/marketdata/v1/getltpdata', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: session.accessToken,
          ApiKey: session.apiKey,
          UserAgent: 'MOSL/V.1.1.0',
          SourceId: 'WEB',
          ClientLocalIp: '127.0.0.1',
          ClientPublicIp: '127.0.0.1',
          MacAddress: '00:00:00:00:00:00',
          vendorinfo: session.clientId || '',
        },
        body: JSON.stringify({
          exchange: spec.segment === 'BSE_EQ' ? 'BSE' : 'NSE',
          scripcode: spec.securityId,
        }),
        signal: ac?.signal,
      });
      if (!r.ok) return null;
      const json = (await r.json()) as {
        status?: string;
        data?: { ltp?: number; close?: number; bidprice?: number; askprice?: number };
      };
      const lp = Number(json?.data?.ltp);
      if (!Number.isFinite(lp) || lp <= 0) return null;
      const prevClose = Number(json?.data?.close);
      const pct = Number.isFinite(prevClose) && prevClose > 0 ? Number((((lp - prevClose) / prevClose) * 100).toFixed(2)) : null;
      const bid = Number(json?.data?.bidprice);
      const ask = Number(json?.data?.askprice);
      return {
        ok: true,
        provider: 'FYERS',
        symbol: rawSymbol.trim().toUpperCase(),
        price: Number(lp.toFixed(2)),
        bid: Number.isFinite(bid) && bid > 0 ? Number(bid.toFixed(2)) : null,
        ask: Number.isFinite(ask) && ask > 0 ? Number(ask.toFixed(2)) : null,
        changePercent: pct,
        updatedAtMs: Date.now(),
        source: 'personal_broker:motilal',
      };
    }
  } catch {
    return null;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
  return null;
}

/**
 * Batch fetches Watchlist NSE quotes directly via the user's primary connected
 * personal broker session (FYERS / Zerodha Kite) with zero cross-user sharing.
 */
export async function fetchPersonalBrokerNseBulkQuotes(
  env: WorkerEnv,
  userId: string,
  items: ReadonlyArray<{ id: string; symbol: string }>,
  fetchFn: BrokerFetchLike = (input, init) => fetch(input, init),
): Promise<{ tickers: Record<string, [number, number | null]>; source: string } | null> {
  const session = await getPrimaryConnectedBrokerSession(env, userId);
  if (!session || items.length === 0) return null;

  const tickers: Record<string, [number, number | null]> = {};
  const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ac ? setTimeout(() => ac.abort(), 5_500) : null;
  try {
    if (session.brokerId === 'fyers' && session.apiKey) {
      const mapByCanon = new Map<string, string>();
      const canonSyms: string[] = [];
      for (const it of items.slice(0, 50)) {
        const canon = resolveFyersSymbolFromCloud(it.symbol);
        if (!mapByCanon.has(canon)) {
          mapByCanon.set(canon, it.id);
          canonSyms.push(canon);
        }
      }
      const r = await fetchFn(
        `https://api-t1.fyers.in/data/quotes?symbols=${encodeURIComponent(canonSyms.join(','))}`,
        {
          headers: { Accept: 'application/json', Authorization: `${session.apiKey}:${session.accessToken}` },
          signal: ac?.signal,
        },
      );
      if (!r.ok) return null;
      const json = (await r.json()) as {
        s?: string;
        d?: Array<{ n?: string; v?: { lp?: number; chp?: number } }>;
      };
      if (json?.s === 'ok' && Array.isArray(json.d)) {
        for (const row of json.d) {
          const canon = String(row?.n || '').trim().toUpperCase();
          const lp = Number(row?.v?.lp);
          const id = mapByCanon.get(canon);
          if (!id || !Number.isFinite(lp) || lp <= 0) continue;
          const chp = typeof row?.v?.chp === 'number' && Number.isFinite(row.v.chp) ? Number(row.v.chp.toFixed(2)) : null;
          tickers[id] = [Number(lp.toFixed(2)), chp];
        }
      }
      return Object.keys(tickers).length > 0 ? { tickers, source: 'personal_broker:fyers' } : null;
    }

    if (session.brokerId === 'zerodha' && session.apiKey) {
      const mapByKite = new Map<string, string>();
      const qs: string[] = [];
      for (const it of items.slice(0, 50)) {
        const k = resolveZerodhaKiteQuoteSymbol(it.symbol);
        if (!mapByKite.has(k)) {
          mapByKite.set(k, it.id);
          qs.push(`i=${encodeURIComponent(k)}`);
        }
      }
      const r = await fetchFn(
        `https://api.kite.trade/quote?${qs.join('&')}`,
        {
          headers: {
            Accept: 'application/json',
            Authorization: `token ${session.apiKey}:${session.accessToken}`,
            'X-Kite-Version': '3',
          },
          signal: ac?.signal,
        },
      );
      if (!r.ok) return null;
      const json = (await r.json()) as {
        data?: Record<string, { last_price?: number; ohlc?: { close?: number } }>;
      };
      if (json?.data && typeof json.data === 'object') {
        for (const [k, item] of Object.entries(json.data)) {
          const id = mapByKite.get(k);
          const lp = Number(item?.last_price);
          if (!id || !Number.isFinite(lp) || lp <= 0) continue;
          const prevClose = Number(item?.ohlc?.close);
          const pct = Number.isFinite(prevClose) && prevClose > 0 ? Number((((lp - prevClose) / prevClose) * 100).toFixed(2)) : null;
          tickers[id] = [Number(lp.toFixed(2)), pct];
        }
      }
      return Object.keys(tickers).length > 0 ? { tickers, source: 'personal_broker:zerodha' } : null;
    }

    if (session.brokerId === 'upstox') {
      const mapByKey = new Map<string, string>();
      const keys: string[] = [];
      for (const it of items.slice(0, 50)) {
        const k = resolveUpstoxInstrumentKey(it.symbol);
        if (!mapByKey.has(k)) {
          mapByKey.set(k, it.id);
          keys.push(k);
        }
      }
      const r = await fetchFn(
        `https://api.upstox.com/v2/market-quote/quotes?instrument_key=${encodeURIComponent(keys.join(','))}`,
        {
          headers: { Accept: 'application/json', Authorization: `Bearer ${session.accessToken}` },
          signal: ac?.signal,
        },
      );
      if (!r.ok) return null;
      const json = (await r.json()) as {
        data?: Record<string, { instrument_token?: string; last_price?: number; ohlc?: { close?: number } }>;
      };
      if (json?.data && typeof json.data === 'object') {
        for (const [k, item] of Object.entries(json.data)) {
          const id = mapByKey.get(k) ?? (item?.instrument_token ? mapByKey.get(item.instrument_token) : undefined);
          const lp = Number(item?.last_price);
          if (!id || !Number.isFinite(lp) || lp <= 0) continue;
          const prevClose = Number(item?.ohlc?.close);
          const pct = Number.isFinite(prevClose) && prevClose > 0 ? Number((((lp - prevClose) / prevClose) * 100).toFixed(2)) : null;
          tickers[id] = [Number(lp.toFixed(2)), pct];
        }
      }
      return Object.keys(tickers).length > 0 ? { tickers, source: 'personal_broker:upstox' } : null;
    }

    if (session.brokerId === 'dhan' && session.clientId) {
      const bySeg: Record<string, number[]> = {};
      const mapBySegId = new Map<string, string>();
      for (const it of items.slice(0, 50)) {
        const spec = resolveDhanSecuritySpec(it.symbol);
        if (!spec) continue;
        const composite = `${spec.segment}:${spec.securityId}`;
        if (!mapBySegId.has(composite)) {
          mapBySegId.set(composite, it.id);
          if (!bySeg[spec.segment]) bySeg[spec.segment] = [];
          bySeg[spec.segment].push(spec.securityId);
        }
      }
      if (Object.keys(bySeg).length === 0) return null;
      const r = await fetchFn('https://api.dhan.co/v2/marketfeed/quote', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'access-token': session.accessToken,
          'client-id': session.clientId,
        },
        body: JSON.stringify(bySeg),
        signal: ac?.signal,
      });
      if (!r.ok) return null;
      const json = (await r.json()) as {
        data?: Record<string, Record<string, { last_price?: number; ohlc?: { close?: number } }>>;
      };
      if (json?.data && typeof json.data === 'object') {
        for (const [seg, entries] of Object.entries(json.data)) {
          if (!entries || typeof entries !== 'object') continue;
          for (const [secId, item] of Object.entries(entries)) {
            const id = mapBySegId.get(`${seg}:${secId}`);
            const lp = Number(item?.last_price);
            if (!id || !Number.isFinite(lp) || lp <= 0) continue;
            const prevClose = Number(item?.ohlc?.close);
            const pct = Number.isFinite(prevClose) && prevClose > 0 ? Number((((lp - prevClose) / prevClose) * 100).toFixed(2)) : null;
            tickers[id] = [Number(lp.toFixed(2)), pct];
          }
        }
      }
      return Object.keys(tickers).length > 0 ? { tickers, source: 'personal_broker:dhan' } : null;
    }
  } catch {
    return null;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
  return null;
}

// ── Community Broker Integration Requests & Priority Voting (D1 Persistent) ──

export interface BrokerIntegrationRequestItem {
  brokerKey: string;
  brokerName: string;
  voteCount: number;
  lastPlatform: string;
  updatedAtMs: number;
}

const brokerRequestsSchemaEnsured = new WeakSet<object>();

export async function ensureBrokerRequestsSchema(db: D1DatabaseLike): Promise<void> {
  if (brokerRequestsSchemaEnsured.has(db as unknown as object)) return;
  await db.batch([
    db.prepare(
      `CREATE TABLE IF NOT EXISTS broker_integration_requests (
        broker_key TEXT PRIMARY KEY,
        broker_name TEXT NOT NULL,
        vote_count INTEGER NOT NULL DEFAULT 1,
        last_platform TEXT NOT NULL DEFAULT 'web',
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL
      )`,
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS broker_request_votes (
        voter_key TEXT NOT NULL,
        broker_key TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL,
        PRIMARY KEY (voter_key, broker_key)
      )`,
    ),
  ]);
  brokerRequestsSchemaEnsured.add(db as unknown as object);
}

export function normalizeBrokerRequestInput(rawName: string): {
  ok: true;
  brokerKey: string;
  brokerName: string;
} | {
  ok: false;
  error: string;
} {
  const cleaned = String(rawName || '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length < 2) {
    return { ok: false, error: 'Broker name must be at least 2 characters.' };
  }
  if (cleaned.length > 60) {
    return { ok: false, error: 'Broker name must be 60 characters or fewer.' };
  }
  const brokerKey = cleaned
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (brokerKey.length < 2) {
    return { ok: false, error: 'Enter a valid broker or exchange name.' };
  }
  return { ok: true, brokerKey, brokerName: cleaned };
}

export async function submitBrokerIntegrationRequest(
  env: WorkerEnv,
  voterKey: string,
  rawBrokerName: string,
  rawPlatform?: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const normalized = normalizeBrokerRequestInput(rawBrokerName);
  if (!normalized.ok) {
    return { status: 400, body: { ok: false, error: normalized.error } };
  }
  if (!env.DB) {
    return { status: 503, body: { ok: false, error: 'Database unavailable.' } };
  }

  const platformClean = String(rawPlatform || 'web').trim().toLowerCase();
  const platform =
    platformClean === 'desktop' || platformClean === 'mobile' || platformClean === 'web'
      ? platformClean
      : 'web';
  const safeVoter = String(voterKey || 'anon').trim().slice(0, 128) || 'anon';
  const nowMs = Date.now();

  await ensureBrokerRequestsSchema(env.DB);

  const existingVote = await env.DB.prepare(
    'SELECT broker_key FROM broker_request_votes WHERE voter_key = ? AND broker_key = ? LIMIT 1',
  )
    .bind(safeVoter, normalized.brokerKey)
    .first<{ broker_key: string }>();

  let alreadyVoted = Boolean(existingVote);

  if (!alreadyVoted) {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT OR IGNORE INTO broker_request_votes (voter_key, broker_key, created_at_ms)
         VALUES (?, ?, ?)`,
      ).bind(safeVoter, normalized.brokerKey, nowMs),
      env.DB.prepare(
        `INSERT INTO broker_integration_requests
           (broker_key, broker_name, vote_count, last_platform, created_at_ms, updated_at_ms)
         VALUES (?, ?, 1, ?, ?, ?)
         ON CONFLICT(broker_key) DO UPDATE SET
           vote_count = broker_integration_requests.vote_count + 1,
           last_platform = excluded.last_platform,
           updated_at_ms = excluded.updated_at_ms`,
      ).bind(normalized.brokerKey, normalized.brokerName, platform, nowMs, nowMs),
    ]);
  }

  const row = await env.DB.prepare(
    `SELECT broker_key, broker_name, vote_count, last_platform, updated_at_ms
     FROM broker_integration_requests
     WHERE broker_key = ?
     LIMIT 1`,
  )
    .bind(normalized.brokerKey)
    .first<{
      broker_key: string;
      broker_name: string;
      vote_count: number;
      last_platform: string;
      updated_at_ms: number;
    }>();

  const item: BrokerIntegrationRequestItem = row
    ? {
        brokerKey: row.broker_key,
        brokerName: row.broker_name,
        voteCount: Number(row.vote_count) || 1,
        lastPlatform: row.last_platform || platform,
        updatedAtMs: Number(row.updated_at_ms) || nowMs,
      }
    : {
        brokerKey: normalized.brokerKey,
        brokerName: normalized.brokerName,
        voteCount: 1,
        lastPlatform: platform,
        updatedAtMs: nowMs,
      };

  return {
    status: 200,
    body: {
      ok: true,
      alreadyVoted,
      request: item,
      message: alreadyVoted
        ? `Your vote for ${item.brokerName} is already counted (${item.voteCount} total).`
        : `Recorded priority request for ${item.brokerName} (${item.voteCount} ${item.voteCount === 1 ? 'vote' : 'votes'}).`,
    },
  };
}

export async function listTopBrokerRequests(
  env: WorkerEnv,
  limit = 25,
): Promise<BrokerIntegrationRequestItem[]> {
  if (!env.DB) return [];
  const safeLimit = Math.min(100, Math.max(1, Math.floor(Number(limit) || 25)));
  await ensureBrokerRequestsSchema(env.DB);
  const { results } = await env.DB.prepare(
    `SELECT broker_key, broker_name, vote_count, last_platform, updated_at_ms
     FROM broker_integration_requests
     ORDER BY vote_count DESC, updated_at_ms DESC
     LIMIT ?`,
  )
    .bind(safeLimit)
    .all<{
      broker_key: string;
      broker_name: string;
      vote_count: number;
      last_platform: string;
      updated_at_ms: number;
    }>();

  return (results || []).map((r) => ({
    brokerKey: r.broker_key,
    brokerName: r.broker_name,
    voteCount: Number(r.vote_count) || 1,
    lastPlatform: r.last_platform || 'web',
    updatedAtMs: Number(r.updated_at_ms) || 0,
  }));
}
