/**
 * Centralized FYERS API v3 Auto-Token & Market Data Engine for Cloudflare Workers.
 *
 * Powers Desktop, Web PWA, and Mobile APK from ONE central auto-refreshing FYERS session:
 *  - Pure Web Crypto API (RFC 6238 HMAC-SHA1 TOTP + SHA-256 appIdHash + AES-256-GCM vault).
 *  - Credentials come from Cloudflare Worker Secrets (`FYERS_APP_ID`, `FYERS_SECRET_KEY`,
 *    `FYERS_ID`, `FYERS_PIN`, `FYERS_TOTP_KEY`) OR encrypted D1 Central Vault (configured once).
 *  - Daily access_token cached in Cloudflare D1 (`system_kv_cache`) until 06:00 IST next morning
 *    with strict 5-min retry spacing & 35-min lockout protection so FYERS is never hammered.
 *  - Never exposes raw secrets or raw access tokens to any client response.
 */

import type { CloudOhlcCandle, CloudQuoteResponse, D1DatabaseLike, WorkerEnv } from './types';

export type FyersFetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const FYERS_API_BASE = 'https://api-t1.fyers.in';
const FYERS_VAGATOR_BASE = 'https://api-t2.fyers.in';
const DEFAULT_REDIRECT_URI = 'https://trade.fyers.in/api-login/redirect-uri/index.html';
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const KV_TOKEN_KEY = 'fyers_central_token_v1';
const KV_CREDS_KEY = 'fyers_central_creds_v1';
const KV_REFRESH_KEY = 'fyers_central_refresh_v1';
const MIN_REFRESH_RETRY_MS = 5 * 60_000;
const RATE_LIMIT_COOLDOWN_MS = 35 * 60_000;
const FYERS_REFRESH_TOKEN_TTL_MS = 14 * 86_400_000; // Conservative 14d (FYERS official refresh_token lasts 15 days)

export interface FyersCentralCredentials {
  appId: string;
  secretKey: string;
  fyersId: string;
  pin: string;
  totpKey: string;
  redirectUri: string;
  accessToken?: string;
  refreshToken?: string;
  source: 'env_secrets' | 'cloud_vault';
}

export interface FyersCachedTokenState {
  appId: string;
  accessToken: string;
  generatedAtMs: number;
  expiresAtMs: number;
  lastAttemptMs: number;
  rateLimitedUntilMs: number;
  lastError: string | null;
}

interface FyersStoredRefreshToken {
  appId: string;
  refreshToken: string;
  savedAtMs: number;
  expiresAtMs: number;
}

export interface FyersCentralStatusView {
  configured: boolean;
  source: 'env_secrets' | 'cloud_vault' | 'none';
  connected: boolean;
  fyersIdMasked: string | null;
  appIdMasked: string | null;
  redirectUri: string | null;
  hasRefreshToken: boolean;
  refreshTokenExpiresAtIso: string | null;
  expiresAtIso: string | null;
  generatedAtMs: number | null;
  lastError: string | null;
  rateLimitedUntilMs: number | null;
}

export interface FyersDepthLevelOut {
  orders: number;
  qty: number;
  price: number;
}

export interface FyersCentralDepthResult {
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
  bids: FyersDepthLevelOut[];
  asks: FyersDepthLevelOut[];
  isEstimatedDepth: false;
  source: 'FYERS_V3_L2';
  updatedAtMs: number;
}

export interface FyersV3OptionChainRaw {
  fyersSymbol: string;
  resolvedExpiryCode?: string;
  expiryData: Array<{ date?: string; expiry?: string | number; expiry_flag?: string }>;
  optionsChain: Array<{
    symbol?: string;
    strike_price?: number;
    option_type?: string;
    ltp?: number;
    ltpchp?: number;
    bid?: number;
    ask?: number;
    iv?: number;
    oi?: number;
    oich?: number;
    oichp?: number;
    volume?: number;
  }>;
}

const CORE_INDEX_TO_FYERS: Readonly<Record<string, string>> = {
  NIFTY: 'NSE:NIFTY50-INDEX',
  NIFTY50: 'NSE:NIFTY50-INDEX',
  'NIFTY 50': 'NSE:NIFTY50-INDEX',
  BANKNIFTY: 'NSE:NIFTYBANK-INDEX',
  NIFTYBANK: 'NSE:NIFTYBANK-INDEX',
  'NIFTY BANK': 'NSE:NIFTYBANK-INDEX',
  FINNIFTY: 'NSE:FINNIFTY-INDEX',
  MIDCPNIFTY: 'NSE:MIDCPNIFTY-INDEX',
  NIFTYNXT50: 'NSE:NIFTYNXT50-INDEX',
  'NIFTY NEXT 50': 'NSE:NIFTYNXT50-INDEX',
  SENSEX: 'BSE:SENSEX-INDEX',
  BANKEX: 'BSE:BANKEX-INDEX',
  INDIAVIX: 'NSE:INDIAVIX-INDEX',
  'INDIA VIX': 'NSE:INDIAVIX-INDEX',
  NIFTYIT: 'NSE:NIFTYIT-INDEX',
  NIFTYAUTO: 'NSE:NIFTYAUTO-INDEX',
  NIFTYPHARMA: 'NSE:NIFTYPHARMA-INDEX',
  NIFTYFMCG: 'NSE:NIFTYFMCG-INDEX',
  NIFTYMETAL: 'NSE:NIFTYMETAL-INDEX',
  NIFTYENERGY: 'NSE:NIFTYENERGY-INDEX',
  NIFTYREALTY: 'NSE:NIFTYREALTY-INDEX',
  NIFTYPSUBANK: 'NSE:NIFTYPSUBANK-INDEX',
  NIFTYMEDIA: 'NSE:NIFTYMEDIA-INDEX',
};

const FYERS_TF_MAP: Readonly<Record<string, { resolution: string; lookbackDays: number; bucketMs: number }>> = {
  '1m': { resolution: '1', lookbackDays: 5, bucketMs: 60_000 },
  '2m': { resolution: '2', lookbackDays: 8, bucketMs: 120_000 },
  '3m': { resolution: '3', lookbackDays: 10, bucketMs: 180_000 },
  '5m': { resolution: '5', lookbackDays: 25, bucketMs: 300_000 },
  '10m': { resolution: '10', lookbackDays: 40, bucketMs: 600_000 },
  '15m': { resolution: '15', lookbackDays: 55, bucketMs: 900_000 },
  '30m': { resolution: '30', lookbackDays: 75, bucketMs: 1_800_000 },
  '1h': { resolution: '60', lookbackDays: 95, bucketMs: 3_600_000 },
  '2h': { resolution: '120', lookbackDays: 95, bucketMs: 7_200_000 },
  '4h': { resolution: '240', lookbackDays: 95, bucketMs: 14_400_000 },
  '6h': { resolution: '60', lookbackDays: 95, bucketMs: 3_600_000 },
  '8h': { resolution: '60', lookbackDays: 95, bucketMs: 3_600_000 },
  '12h': { resolution: '60', lookbackDays: 95, bucketMs: 3_600_000 },
  '1D': { resolution: 'D', lookbackDays: 360, bucketMs: 86_400_000 },
  '1d': { resolution: 'D', lookbackDays: 360, bucketMs: 86_400_000 },
  '1W': { resolution: 'D', lookbackDays: 365, bucketMs: 86_400_000 },
  '1w': { resolution: 'D', lookbackDays: 365, bucketMs: 86_400_000 },
  '1M': { resolution: 'D', lookbackDays: 365, bucketMs: 86_400_000 },
};

// Lightweight per-isolate cache (re-checked against D1 on expiry)
let isolateTokenCache: FyersCachedTokenState | null = null;
let ensuredKvDbs = new WeakSet<object>();
const consumedFyersOAuthStates = new Map<string, number>();

function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function readStoredTokenState(env: WorkerEnv): Promise<FyersCachedTokenState | null> {
  const raw = await readKvJson<Record<string, unknown>>(env.DB, KV_TOKEN_KEY);
  if (!raw) return null;
  if (typeof raw.ct === 'string' && typeof raw.iv === 'string') {
    const { data, needsReEncrypt } = await decryptVaultJsonDetailed<FyersCachedTokenState>(
      JSON.stringify(raw),
      env,
      KV_TOKEN_KEY,
    );
    if (data && needsReEncrypt && data.expiresAtMs > Date.now()) {
      await writeStoredTokenState(env, data, data.expiresAtMs);
    }
    return data;
  }
  if (typeof raw.appId === 'string' && typeof raw.accessToken === 'string') {
    const legacy = raw as unknown as FyersCachedTokenState;
    if (legacy.expiresAtMs > Date.now()) {
      await writeStoredTokenState(env, legacy, legacy.expiresAtMs);
    }
    return legacy;
  }
  return null;
}

async function writeStoredTokenState(
  env: WorkerEnv,
  state: FyersCachedTokenState,
  expiresAtMs: number,
): Promise<void> {
  try {
    const encrypted = await encryptVaultJson(state, env, KV_TOKEN_KEY);
    await writeKvJson(env.DB, KV_TOKEN_KEY, JSON.parse(encrypted), expiresAtMs);
  } catch {
    if (!state.accessToken) {
      await writeKvJson(env.DB, KV_TOKEN_KEY, state, expiresAtMs);
    }
  }
}

export function normalizeFyersAppId(raw: string): string {
  const cleaned = String(raw || '').trim().toUpperCase();
  if (!cleaned) return '';
  return cleaned.includes('-') ? cleaned : `${cleaned}-100`;
}

export function computeNextFyersTokenExpiryMs(nowMs = Date.now()): number {
  // FYERS daily tokens expire at 06:00 IST (00:30 UTC) next trading morning
  const d = new Date(nowMs);
  const nextExpiry = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, 30, 0, 0);
  return nextExpiry <= nowMs ? nextExpiry + 86_400_000 : nextExpiry;
}

export function maskSecretIdentifier(raw: string | undefined | null): string | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (s.length <= 4) return '****';
  return `${s.slice(0, 2)}***${s.slice(-2)}`;
}

export function resolveFyersSymbolFromCloud(rawSymbol: string): string {
  const trimmed = String(rawSymbol || '').trim().toUpperCase();
  if (!trimmed) return 'NSE:NIFTY50-INDEX';

  // Already a canonical FYERS symbol (e.g. NSE:RELIANCE-EQ, NSE:NIFTY50-INDEX, NSE:BANKNIFTY26DEC64300PE)
  if (/^(?:NSE|BSE|MCX):[A-Z0-9&._-]+$/.test(trimmed)) {
    return trimmed;
  }

  const stripped = trimmed
    .replace(/^(?:FYERS|NSE|BSE|MCX):(?:INDEX|STOCK|EQUITY|SPOT|FUTURES|OPTIONS):/i, '')
    .replace(/^(?:FYERS):/i, '')
    .replace(/\.NS$/i, '')
    .replace(/\.BO$/i, '')
    .trim();

  if (CORE_INDEX_TO_FYERS[stripped]) return CORE_INDEX_TO_FYERS[stripped];
  const compact = stripped.replace(/\s+/g, '');
  if (CORE_INDEX_TO_FYERS[compact]) return CORE_INDEX_TO_FYERS[compact];

  // Option / Futures raw contract without exchange prefix (e.g. NIFTY26DEC26000CE)
  if (/(?:CE|PE|FUT)$/.test(compact) && /\d/.test(compact)) {
    return `NSE:${compact}`;
  }

  return `NSE:${compact.replace(/-EQ$/i, '')}-EQ`;
}

function decodeBase32(secret: string): Uint8Array<ArrayBuffer> {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const cleaned = secret.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (let i = 0; i < cleaned.length; i += 1) {
    const idx = alphabet.indexOf(cleaned[i]);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  const out = new Uint8Array(new ArrayBuffer(bytes.length));
  out.set(bytes);
  return out;
}

/**
 * RFC 6238 6-digit TOTP generator using pure Web Crypto HMAC-SHA1 (Cloudflare Workers native).
 */
export async function generateTotpCodeWebCrypto(
  base32Secret: string,
  nowMs = Date.now(),
): Promise<string> {
  const keyBytes = decodeBase32(base32Secret);
  if (keyBytes.length === 0) {
    throw new Error('Invalid FYERS TOTP 2FA secret key (must be Base32).');
  }
  const counter = Math.floor(nowMs / 1000 / 30);
  const counterBuf = new Uint8Array(8);
  const view = new DataView(counterBuf.buffer);
  view.setUint32(0, Math.floor(counter / 0x100000000), false);
  view.setUint32(4, counter >>> 0, false);

  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign'],
  );
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, counterBuf));
  const offset = sig[sig.length - 1] & 0x0f;
  const code =
    (((sig[offset] & 0x7f) << 24) |
      ((sig[offset + 1] & 0xff) << 16) |
      ((sig[offset + 2] & 0xff) << 8) |
      (sig[offset + 3] & 0xff)) %
    1_000_000;
  return String(code).padStart(6, '0');
}

async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function toBase64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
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

async function deriveFyersVaultKeyHkdf(secret: string, cacheKey: string): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HKDF' }, false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: enc.encode('insiderview-fyers-central-vault-salt-v3'),
      info: enc.encode(`fyers-central-vault-v3|${cacheKey}`),
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function deriveLegacyFyersVaultKey(secret: string, domain: string): Promise<CryptoKey> {
  const keyMaterial = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`${domain}:${secret}`),
  );
  return crypto.subtle.importKey('raw', keyMaterial, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

async function encryptVaultJson(obj: unknown, env: WorkerEnv, cacheKey: string): Promise<string> {
  const vmk = String(env.VAULT_MASTER_KEY || '').trim();
  if (vmk.length > 0 && vmk.length < 16) {
    throw new Error('Server VAULT_MASTER_KEY is too short (minimum 16 characters required).');
  }
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const enc = new TextEncoder();
  const plain = enc.encode(JSON.stringify(obj));

  if (vmk.length >= 16) {
    const kid = (await sha256Hex(`iv-fyers-kid-v3:${vmk}`)).slice(0, 8);
    const key = await deriveFyersVaultKeyHkdf(vmk, cacheKey);
    const aad = enc.encode(`fyers-central-vault-v3:${cacheKey}`);
    const cipher = new Uint8Array(
      await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, plain),
    );
    return JSON.stringify({
      v: 3,
      kid,
      iv: bytesToBase64(iv),
      ct: bytesToBase64(cipher),
    });
  }

  const rawSecret = String(env.JWT_SECRET || '').trim();
  if (rawSecret.length < 16) {
    throw new Error('Server VAULT_MASTER_KEY or JWT_SECRET is not configured for Central FYERS Vault.');
  }
  const key = await deriveLegacyFyersVaultKey(rawSecret, 'fyers-vault-v1');
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain));
  return JSON.stringify({
    v: 1,
    iv: bytesToBase64(iv),
    ct: bytesToBase64(cipher),
  });
}

async function decryptVaultJsonDetailed<T>(
  packedJson: string,
  env: WorkerEnv,
  cacheKey: string,
): Promise<{ data: T | null; needsReEncrypt: boolean }> {
  try {
    const parsed = JSON.parse(packedJson) as { v?: number; kid?: string; iv?: string; ct?: string };
    if (!parsed?.iv || !parsed?.ct) return { data: null, needsReEncrypt: false };
    const iv = base64ToBytes(parsed.iv);
    const ct = base64ToBytes(parsed.ct);
    const vmk = String(env.VAULT_MASTER_KEY || '').trim();
    const vmkPrev = String(env.VAULT_MASTER_KEY_PREV || '').trim();
    const jwtSecret = String(env.JWT_SECRET || '').trim();
    const enc = new TextEncoder();

    if (parsed.v === 3) {
      const aad = enc.encode(`fyers-central-vault-v3:${cacheKey}`);
      const attempts: Array<{ secret: string; isPrev: boolean }> = [];
      if (vmk.length >= 16) attempts.push({ secret: vmk, isPrev: false });
      if (vmkPrev.length >= 16 && vmkPrev !== vmk) attempts.push({ secret: vmkPrev, isPrev: true });
      for (const { secret, isPrev } of attempts) {
        try {
          const key = await deriveFyersVaultKeyHkdf(secret, cacheKey);
          const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, ct);
          return { data: JSON.parse(new TextDecoder().decode(plain)) as T, needsReEncrypt: isPrev && vmk.length >= 16 };
        } catch {
          // Try previous rotation key
        }
      }
      return { data: null, needsReEncrypt: false };
    }

    if (parsed.v === 2 && parsed.kid === 'vmk') {
      const aad = enc.encode('fyers-central-vault-v2');
      for (const secret of [vmk, vmkPrev].filter((s) => s.length >= 16)) {
        try {
          const key = await deriveLegacyFyersVaultKey(secret, 'fyers-vault-v2-vmk');
          const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, ct);
          return { data: JSON.parse(new TextDecoder().decode(plain)) as T, needsReEncrypt: vmk.length >= 16 };
        } catch {
          // Try previous rotation key
        }
      }
      return { data: null, needsReEncrypt: false };
    }

    for (const secret of [jwtSecret, vmk, vmkPrev].filter((s) => s.length >= 16)) {
      try {
        const key = await deriveLegacyFyersVaultKey(secret, 'fyers-vault-v1');
        const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
        return { data: JSON.parse(new TextDecoder().decode(plain)) as T, needsReEncrypt: vmk.length >= 16 };
      } catch {
        // Try next candidate
      }
    }
    return { data: null, needsReEncrypt: false };
  } catch {
    return { data: null, needsReEncrypt: false };
  }
}

async function ensureKvTable(db: D1DatabaseLike | undefined): Promise<boolean> {
  if (!db) return false;
  if (ensuredKvDbs.has(db as unknown as object)) return true;
  try {
    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS system_kv_cache (
          cache_key TEXT PRIMARY KEY,
          value_json TEXT NOT NULL,
          expires_at_ms INTEGER NOT NULL,
          updated_at_ms INTEGER NOT NULL
        )`,
      )
      .run();
    ensuredKvDbs.add(db as unknown as object);
    return true;
  } catch {
    return false;
  }
}

async function readKvJson<T>(db: D1DatabaseLike | undefined, key: string): Promise<T | null> {
  if (!db) return null;
  if (!(await ensureKvTable(db))) return null;
  try {
    const row = await db
      .prepare('SELECT value_json FROM system_kv_cache WHERE cache_key = ?1')
      .bind(key)
      .first<{ value_json?: string }>();
    if (!row?.value_json) return null;
    return JSON.parse(row.value_json) as T;
  } catch {
    return null;
  }
}

async function writeKvJson(
  db: D1DatabaseLike | undefined,
  key: string,
  value: unknown,
  expiresAtMs: number,
): Promise<void> {
  if (!db) return;
  if (!(await ensureKvTable(db))) return;
  try {
    await db
      .prepare(
        `INSERT INTO system_kv_cache (cache_key, value_json, expires_at_ms, updated_at_ms)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(cache_key) DO UPDATE SET
           value_json = excluded.value_json,
           expires_at_ms = excluded.expires_at_ms,
           updated_at_ms = excluded.updated_at_ms`,
      )
      .bind(key, JSON.stringify(value), expiresAtMs, Date.now())
      .run();
  } catch {
    // Non-fatal
  }
}

async function deleteKvKey(db: D1DatabaseLike | undefined, key: string): Promise<void> {
  if (!db) return;
  if (!(await ensureKvTable(db))) return;
  try {
    await db.prepare('DELETE FROM system_kv_cache WHERE cache_key = ?1').bind(key).run();
  } catch {
    // Non-fatal
  }
}

export function resetFyersCentralIsolateCacheForTests(): void {
  isolateTokenCache = null;
  ensuredKvDbs = new WeakSet<object>();
  consumedFyersOAuthStates.clear();
}

export async function resolveCentralFyersCredentials(
  env: WorkerEnv,
): Promise<FyersCentralCredentials | null> {
  // Priority 1: Cloudflare Worker Secrets (immutable & highest security)
  const envAppId = normalizeFyersAppId(env.FYERS_APP_ID || '');
  const envSecret = (env.FYERS_SECRET_KEY || '').trim();
  const envFyersId = (env.FYERS_ID || '').trim().toUpperCase();
  const envPin = (env.FYERS_PIN || '').trim();
  const envTotp = (env.FYERS_TOTP_KEY || '').trim();
  const envToken = (env.FYERS_ACCESS_TOKEN || '').trim();
  const envRefreshToken = (env.FYERS_REFRESH_TOKEN || '').trim();
  const envRedirect = (env.FYERS_REDIRECT_URI || DEFAULT_REDIRECT_URI).trim();

  if (envAppId && ((envSecret && envFyersId && envPin && envTotp) || (envSecret && envPin && envRefreshToken) || envToken)) {
    return {
      appId: envAppId,
      secretKey: envSecret,
      fyersId: envFyersId,
      pin: envPin,
      totpKey: envTotp,
      redirectUri: envRedirect || DEFAULT_REDIRECT_URI,
      accessToken: envToken || undefined,
      refreshToken: envRefreshToken || undefined,
      source: 'env_secrets',
    };
  }

  // Priority 2: Encrypted Central Vault stored in Cloudflare D1
  if (env.DB) {
    if (await ensureKvTable(env.DB)) {
      try {
        const row = await env.DB.prepare('SELECT value_json FROM system_kv_cache WHERE cache_key = ?1')
          .bind(KV_CREDS_KEY)
          .first<{ value_json?: string }>();
        if (row?.value_json) {
          const { data: decrypted, needsReEncrypt } = await decryptVaultJsonDetailed<
            Omit<FyersCentralCredentials, 'source'>
          >(row.value_json, env, KV_CREDS_KEY);
          if (decrypted?.appId) {
            if (needsReEncrypt) {
              try {
                const upgraded = await encryptVaultJson(decrypted, env, KV_CREDS_KEY);
                await env.DB.prepare(
                  `UPDATE system_kv_cache SET value_json = ?1, updated_at_ms = ?2
                   WHERE cache_key = ?3 AND value_json = ?4`,
                )
                  .bind(upgraded, Date.now(), KV_CREDS_KEY, row.value_json)
                  .run();
              } catch {
                // Best-effort CAS lazy upgrade to current VAULT_MASTER_KEY
              }
            }
            return {
              appId: normalizeFyersAppId(decrypted.appId),
              secretKey: (decrypted.secretKey || '').trim(),
              fyersId: (decrypted.fyersId || '').trim().toUpperCase(),
              pin: (decrypted.pin || '').trim(),
              totpKey: (decrypted.totpKey || '').trim(),
              redirectUri: (decrypted.redirectUri || DEFAULT_REDIRECT_URI).trim(),
              accessToken: decrypted.accessToken?.trim() || undefined,
              source: 'cloud_vault',
            };
          }
        }
      } catch {
        // Ignore corrupt vault row
      }
    }
  }

  return null;
}

function isRateLimitMessage(status: number, msg?: string): boolean {
  if (status === 429) return true;
  const lower = String(msg || '').toLowerCase();
  return (
    lower.includes('limit') ||
    lower.includes('too many') ||
    lower.includes('blocked') ||
    lower.includes('wait') ||
    lower.includes('-360') ||
    lower.includes('429')
  );
}

function isAuthFailure(status: number, code?: number, msg?: string): boolean {
  if (status === 401 || status === 403) return true;
  if (code === -8 || code === -15 || code === -16 || code === -17) return true;
  const lower = String(msg || '').toLowerCase();
  return lower.includes('token') || lower.includes('unauth') || lower.includes('expired') || lower.includes('invalid auth');
}

/**
 * Extracts FYERS OAuth v3 `auth_code` from either a raw code or a full pasted Redirect URL.
 */
export function extractFyersAuthCode(rawInput: string): string {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed) || trimmed.includes('auth_code=')) {
    try {
      const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `https://dummy.local/?${trimmed.replace(/^\?/, '')}`;
      const code = new URL(normalized).searchParams.get('auth_code');
      if (code && code.trim()) return code.trim();
    } catch {
      const m = /[?&]auth_code=([^&\s]+)/i.exec(trimmed);
      if (m?.[1]) return decodeURIComponent(m[1]).trim();
    }
  }
  return trimmed;
}

async function readStoredRefreshToken(
  env: WorkerEnv,
  expectedAppId: string,
): Promise<FyersStoredRefreshToken | null> {
  if (!env.DB) return null;
  if (!(await ensureKvTable(env.DB))) return null;
  try {
    const row = await env.DB.prepare('SELECT value_json FROM system_kv_cache WHERE cache_key = ?1')
      .bind(KV_REFRESH_KEY)
      .first<{ value_json?: string }>();
    if (!row?.value_json) return null;
    const { data: dec, needsReEncrypt } = await decryptVaultJsonDetailed<FyersStoredRefreshToken>(
      row.value_json,
      env,
      KV_REFRESH_KEY,
    );
    if (!dec?.refreshToken || dec.appId !== expectedAppId) return null;
    if (dec.expiresAtMs <= Date.now()) return null;
    if (needsReEncrypt) {
      try {
        const upgraded = await encryptVaultJson(dec, env, KV_REFRESH_KEY);
        await env.DB.prepare(
          `UPDATE system_kv_cache SET value_json = ?1, updated_at_ms = ?2
           WHERE cache_key = ?3 AND value_json = ?4`,
        )
          .bind(upgraded, Date.now(), KV_REFRESH_KEY, row.value_json)
          .run();
      } catch {
        // Best-effort CAS lazy upgrade
      }
    }
    return dec;
  } catch {
    return null;
  }
}

async function writeStoredRefreshToken(
  env: WorkerEnv,
  appId: string,
  refreshToken: string,
): Promise<FyersStoredRefreshToken> {
  const nowMs = Date.now();
  const payload: FyersStoredRefreshToken = {
    appId,
    refreshToken: refreshToken.trim(),
    savedAtMs: nowMs,
    expiresAtMs: nowMs + FYERS_REFRESH_TOKEN_TTL_MS,
  };
  const encrypted = await encryptVaultJson(payload, env, KV_REFRESH_KEY);
  await writeKvJson(env.DB, KV_REFRESH_KEY, JSON.parse(encrypted), payload.expiresAtMs);
  return payload;
}

/**
 * Official FYERS API v3 `validate-refresh-token` endpoint (`api-t1.fyers.in`).
 * Generates a brand-new daily `access_token` using the saved 15-day `refresh_token` + 4-digit PIN,
 * completely bypassing Vagator web-login datacenter IP rate limits!
 */
export async function executeFyersV3RefreshToken(
  creds: FyersCentralCredentials,
  refreshToken: string,
  fetchFn: FyersFetchLike = (i, init) => fetch(i, init),
): Promise<{
  ok: boolean;
  accessToken?: string;
  refreshToken?: string;
  message: string;
  expired?: boolean;
  rateLimited?: boolean;
}> {
  const fullAppId = normalizeFyersAppId(creds.appId);
  if (!fullAppId || !creds.secretKey || !creds.pin || !refreshToken.trim()) {
    return {
      ok: false,
      message: 'FYERS App ID, Secret Key, PIN, and active 15-day refresh_token are required.',
    };
  }
  const appIdHash = await sha256Hex(`${fullAppId}:${creds.secretKey}`);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const res = await fetchFn(`${FYERS_API_BASE}/api/v3/validate-refresh-token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
      },
      body: JSON.stringify({
        grant_type: 'refresh_token',
        appIdHash,
        refresh_token: refreshToken.trim(),
        pin: creds.pin.trim(),
      }),
      signal: controller.signal,
    });
    const text = await res.text();
    let data: { s?: string; code?: number; message?: string; access_token?: string; refresh_token?: string } = {};
    try {
      data = text ? (JSON.parse(text) as typeof data) : {};
    } catch {
      data = { message: text.slice(0, 200) };
    }
    if (res.ok && data.access_token) {
      return {
        ok: true,
        accessToken: data.access_token,
        refreshToken: data.refresh_token?.trim() || undefined,
        message: 'Daily FYERS v3 access token refreshed automatically via official 15-day refresh_token.',
      };
    }
    const msg = data.message || `HTTP ${res.status}`;
    const lower = msg.toLowerCase();
    const expired =
      lower.includes('expired') ||
      lower.includes('invalid refresh') ||
      lower.includes('invalid token') ||
      data.code === -16 ||
      data.code === -17;
    return {
      ok: false,
      message: `FYERS refresh_token failed: ${msg}`,
      expired,
      rateLimited: isRateLimitMessage(res.status, msg),
    };
  } catch (err) {
    return {
      ok: false,
      message: `FYERS validate-refresh-token network error: ${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function signOAuthState(payload: string, env: WorkerEnv): Promise<string> {
  const secret = String(env.JWT_SECRET || env.VAULT_MASTER_KEY || '').trim();
  if (secret.length < 16) {
    throw new Error('Server JWT_SECRET is not configured for FYERS OAuth state signing.');
  }
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sigBuf = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(`fyers-oauth-state:${payload}`),
  );
  const sigHex = Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `${payload}.${sigHex.slice(0, 32)}`;
}

async function verifyAndConsumeOAuthState(state: string, env: WorkerEnv): Promise<boolean> {
  const clean = String(state || '').trim();
  const parts = clean.split('.');
  if ((parts.length !== 3 && parts.length !== 4) || parts[0] !== 'ivf1') return false;
  const tsMs = Number(parts[1]);
  const nowMs = Date.now();
  if (!Number.isFinite(tsMs) || tsMs > nowMs + 60_000 || nowMs - tsMs > 15 * 60_000) return false;
  const payload = parts.slice(0, -1).join('.');
  const expected = await signOAuthState(payload, env);
  if (expected.length !== clean.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i += 1) {
    diff |= expected.charCodeAt(i) ^ clean.charCodeAt(i);
  }
  if (diff !== 0) return false;
  for (const [k, exp] of consumedFyersOAuthStates.entries()) {
    if (exp <= nowMs) consumedFyersOAuthStates.delete(k);
  }
  if (consumedFyersOAuthStates.has(clean)) return false;
  consumedFyersOAuthStates.set(clean, nowMs + 15 * 60_000);
  if (consumedFyersOAuthStates.size > 200) {
    const oldest = consumedFyersOAuthStates.keys().next().value;
    if (oldest) consumedFyersOAuthStates.delete(oldest);
  }
  return true;
}

/**
 * Generates official FYERS API v3 OAuth login URL using stored `FYERS_APP_ID` + `FYERS_REDIRECT_URI`.
 */
export async function buildFyersCentralOAuthStart(
  env: WorkerEnv,
  workerOrigin: string,
  opts?: { useWorkerCallback?: boolean },
): Promise<{
  ok: boolean;
  authUrl?: string;
  redirectUri?: string;
  isWorkerCallback?: boolean;
  workerCallbackUrl?: string;
  error?: string;
}> {
  const creds = await resolveCentralFyersCredentials(env);
  if (!creds?.appId || !creds.secretKey) {
    return {
      ok: false,
      error: 'Configure FYERS App ID and Secret Key first (Cloudflare Secrets or Cloud Vault).',
    };
  }
  const cleanOrigin = workerOrigin.replace(/\/+$/, '');
  const workerCallbackUrl = `${cleanOrigin}/api/fyers/oauth/callback`;
  const redirectUri = opts?.useWorkerCallback ? workerCallbackUrl : (creds.redirectUri || DEFAULT_REDIRECT_URI);
  const isWorkerCallback = redirectUri.toLowerCase().startsWith(workerCallbackUrl.toLowerCase());
  const nonceBytes = new Uint8Array(12);
  crypto.getRandomValues(nonceBytes);
  const nonceHex = Array.from(nonceBytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  const state = await signOAuthState(`ivf1.${Date.now()}.${nonceHex}`, env);
  const qs = new URLSearchParams({
    client_id: creds.appId,
    redirect_uri: redirectUri,
    response_type: 'code',
    state,
  });
  return {
    ok: true,
    authUrl: `${FYERS_API_BASE}/api/v3/generate-authcode?${qs.toString()}`,
    redirectUri,
    isWorkerCallback,
    workerCallbackUrl,
  };
}

/**
 * Exchanges an official FYERS OAuth `auth_code` (or full Redirect URL) on `api-t1.fyers.in/api/v3/validate-authcode`,
 * stores today's `access_token` + encrypted 15-day `refresh_token` in Cloudflare D1, and immediately activates all 3 devices!
 */
export async function exchangeFyersAuthCodeForCentralHub(
  env: WorkerEnv,
  authCodeOrUrl: string,
  fetchFn: FyersFetchLike = (i, init) => fetch(i, init),
): Promise<{ ok: boolean; message: string; hasRefreshToken: boolean; status: FyersCentralStatusView }> {
  const creds = await resolveCentralFyersCredentials(env);
  if (!creds?.appId || !creds.secretKey) {
    return {
      ok: false,
      message: 'FYERS App ID & Secret Key are not configured on Cloudflare Worker.',
      hasRefreshToken: false,
      status: await getFyersCentralStatus(env),
    };
  }

  const authCode = extractFyersAuthCode(authCodeOrUrl);
  if (!authCode || authCode.length < 10) {
    return {
      ok: false,
      message: 'Invalid FYERS auth_code or Redirect URL. Paste the full URL from your browser address bar after FYERS login.',
      hasRefreshToken: false,
      status: await getFyersCentralStatus(env),
    };
  }

  const appIdHash = await sha256Hex(`${creds.appId}:${creds.secretKey}`);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const res = await fetchFn(`${FYERS_API_BASE}/api/v3/validate-authcode`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
      },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        appIdHash,
        code: authCode,
      }),
      signal: controller.signal,
    });
    const text = await res.text();
    let data: { s?: string; message?: string; access_token?: string; refresh_token?: string } = {};
    try {
      data = text ? (JSON.parse(text) as typeof data) : {};
    } catch {
      data = { message: text.slice(0, 200) };
    }
    if (!res.ok || !data.access_token) {
      return {
        ok: false,
        message: `FYERS auth_code exchange failed: ${data.message || `HTTP ${res.status}`}. Note: auth_code expires quickly, generate a fresh login if needed.`,
        hasRefreshToken: false,
        status: await getFyersCentralStatus(env),
      };
    }

    const nowMs = Date.now();
    const expiresAtMs = computeNextFyersTokenExpiryMs(nowMs);
    const nextState: FyersCachedTokenState = {
      appId: creds.appId,
      accessToken: data.access_token,
      generatedAtMs: nowMs,
      expiresAtMs,
      lastAttemptMs: nowMs,
      rateLimitedUntilMs: 0,
      lastError: null,
    };
    isolateTokenCache = nextState;
    await writeStoredTokenState(env, nextState, expiresAtMs);

    let savedRefresh = false;
    if (data.refresh_token && data.refresh_token.trim().length > 10) {
      await writeStoredRefreshToken(env, creds.appId, data.refresh_token);
      savedRefresh = true;
    }

    return {
      ok: true,
      hasRefreshToken: savedRefresh,
      message: savedRefresh
        ? 'FYERS Central Hub LIVE! 15-Day automatic daily token refresh is now active for Desktop, Mobile & Web.'
        : 'FYERS Central Hub LIVE for today across Desktop, Mobile & Web.',
      status: await getFyersCentralStatus(env),
    };
  } catch (err) {
    return {
      ok: false,
      message: `FYERS auth_code network error: ${err instanceof Error ? err.message : String(err)}`,
      hasRefreshToken: false,
      status: await getFyersCentralStatus(env),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Handles direct browser redirect from FYERS OAuth (`GET /api/fyers/oauth/callback?auth_code=...&state=...`)
 * and renders an auto-closing confirmation page.
 */
export async function handleFyersCentralOAuthCallback(
  env: WorkerEnv,
  url: URL,
  fetchFn: FyersFetchLike = (i, init) => fetch(i, init),
): Promise<Response> {
  const renderHtml = (ok: boolean, title: string, detail: string) => {
    const safeTitle = escapeHtml(title);
    const safeDetail = escapeHtml(detail);
    return new Response(
      `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${safeTitle} — Insiderview</title>
<style>
  body { margin:0; min-height:100vh; display:grid; place-items:center; background:#0B101B; color:#E5E7EB; font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif; }
  .card { max-width:420px; width:calc(100% - 32px); background:#111827; border:1px solid #1F2937; border-radius:16px; padding:26px; text-align:center; box-shadow:0 20px 50px rgba(0,0,0,0.5); }
  .badge { width:48px; height:48px; border-radius:999px; margin:0 auto 14px; display:grid; place-items:center; font-size:24px; font-weight:800; background:${ok ? 'rgba(16,185,129,0.18)' : 'rgba(239,68,68,0.18)'}; color:${ok ? '#10B981' : '#EF4444'}; }
  h1 { margin:0 0 8px; font-size:19px; color:#FFFFFF; }
  p { margin:0; font-size:13px; color:#9CA3AF; line-height:1.5; }
</style>
</head>
<body>
  <div class="card">
    <div class="badge">${ok ? '✓' : '!'}</div>
    <h1>${safeTitle}</h1>
    <p>${safeDetail}</p>
  </div>
  ${ok ? '<script>setTimeout(function(){ try{window.close();}catch(e){} }, 1200);</script>' : ''}
</body>
</html>`,
      {
        status: ok ? 200 : 400,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'X-Frame-Options': 'DENY',
          'Referrer-Policy': 'no-referrer',
          'Content-Security-Policy':
            "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'",
        },
      },
    );
  };

  const state = url.searchParams.get('state') || '';
  const authCode = url.searchParams.get('auth_code') || '';
  if (!(await verifyAndConsumeOAuthState(state, env))) {
    return renderHtml(false, 'FYERS Session Expired', 'OAuth state expired or invalid. Please click Authorize FYERS again from Insiderview.');
  }
  if (!authCode) {
    return renderHtml(false, 'FYERS Authorization Cancelled', 'No auth_code returned by FYERS. Please retry from Insiderview.');
  }

  const exchanged = await exchangeFyersAuthCodeForCentralHub(env, authCode, fetchFn);
  if (!exchanged.ok) {
    return renderHtml(false, 'FYERS Connection Failed', exchanged.message);
  }
  return renderHtml(
    true,
    'FYERS Central Hub Connected',
    'Desktop, Mobile & Web are now LIVE with 15-day automatic daily token refresh. You can close this tab.',
  );
}

/**
 * Executes the official 5-step FYERS API v3 automated TOTP login flow using Web Crypto.
 */
export async function executeFyersV3TotpLogin(
  creds: FyersCentralCredentials,
  fetchFn: FyersFetchLike = (i, init) => fetch(i, init),
): Promise<{
  ok: boolean;
  accessToken?: string;
  refreshToken?: string;
  message: string;
  rateLimited?: boolean;
}> {
  const fullAppId = normalizeFyersAppId(creds.appId);
  if (!fullAppId || !creds.secretKey || !creds.fyersId || !creds.pin || !creds.totpKey) {
    return {
      ok: false,
      message: 'All 5 FYERS fields (App ID, Secret Key, FYERS ID, 4-digit PIN, TOTP Key) are required for auto-token.',
    };
  }

  const postJson = async <T>(
    url: string,
    body: Record<string, unknown>,
    extraHeaders: Record<string, string> = {},
  ): Promise<{ data: T; status: number; serverDateMs: number | null; location: string | null }> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      const res = await fetchFn(url, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/plain, */*',
          'Accept-Language': 'en-US,en;q=0.9',
          Origin: 'https://login.fyers.in',
          Referer: 'https://login.fyers.in/',
          'User-Agent': USER_AGENT,
          ...extraHeaders,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const dateHeader = res.headers?.get?.('date');
      const parsedDate = dateHeader ? Date.parse(dateHeader) : Number.NaN;
      const serverDateMs = Number.isFinite(parsedDate) ? parsedDate : null;
      const location = res.headers?.get?.('location') ?? null;
      const text = await res.text();
      let parsed: T = {} as T;
      try {
        parsed = text ? (JSON.parse(text) as T) : ({} as T);
      } catch {
        parsed = { message: text.slice(0, 200) } as unknown as T;
      }
      return { data: parsed, status: res.status, serverDateMs, location };
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    // Step 1: Send login OTP request + sync server clock
    const step1 = await postJson<{ request_key?: string; message?: string }>(
      `${FYERS_VAGATOR_BASE}/vagator/v2/send_login_otp_v2`,
      {
        fy_id: toBase64Utf8(creds.fyersId),
        app_id: '2',
      },
    );
    if (!step1.data?.request_key) {
      const msg = `FYERS Step 1 (FYERS ID) failed: ${step1.data?.message || `HTTP ${step1.status}`}`;
      return { ok: false, message: msg, rateLimited: isRateLimitMessage(step1.status, step1.data?.message) };
    }

    // Step 2: Verify RFC 6238 6-digit TOTP
    const clockMs =
      step1.serverDateMs && Math.abs(step1.serverDateMs - Date.now()) > 15_000
        ? step1.serverDateMs
        : Date.now();
    const totpCode = await generateTotpCodeWebCrypto(creds.totpKey, clockMs);
    const step2 = await postJson<{ request_key?: string; message?: string }>(
      `${FYERS_VAGATOR_BASE}/vagator/v2/verify_otp`,
      {
        request_key: step1.data.request_key,
        otp: totpCode,
      },
    );
    if (!step2.data?.request_key) {
      const msg = `FYERS Step 2 (TOTP) failed: ${step2.data?.message || 'Invalid TOTP 2FA Key'}`;
      return { ok: false, message: msg, rateLimited: isRateLimitMessage(step2.status, step2.data?.message) };
    }

    // Step 3: Verify 4-digit PIN
    const step3 = await postJson<{ message?: string; data?: { access_token?: string } }>(
      `${FYERS_VAGATOR_BASE}/vagator/v2/verify_pin_v2`,
      {
        request_key: step2.data.request_key,
        identity_type: 'pin',
        identifier: toBase64Utf8(creds.pin),
      },
    );
    const tradeAccessToken = step3.data?.data?.access_token;
    if (!tradeAccessToken) {
      const msg = `FYERS Step 3 (PIN) failed: ${step3.data?.message || 'Invalid 4-digit PIN'}`;
      return { ok: false, message: msg, rateLimited: isRateLimitMessage(step3.status, step3.data?.message) };
    }

    // Step 4: Obtain OAuth auth_code
    const [appIdPrefix, appTypeRaw] = fullAppId.includes('-') ? fullAppId.split('-') : [fullAppId, '100'];
    const appType = appTypeRaw || '100';
    const candidateRedirects = Array.from(
      new Set(
        [
          creds.redirectUri?.trim(),
          DEFAULT_REDIRECT_URI,
          'http://127.0.0.1:41937/callback/fyers',
          'http://127.0.0.1:41937',
          'https://www.google.com',
        ].filter((u): u is string => Boolean(u)),
      ),
    );

    let authCode = '';
    let lastTokenErr = '';
    for (const redirectUri of candidateRedirects) {
      const step4 = await postJson<{ Url?: string; url?: string; message?: string }>(
        `${FYERS_API_BASE}/api/v3/token`,
        {
          fyers_id: creds.fyersId,
          app_id: appIdPrefix,
          redirect_uri: redirectUri,
          appType,
          code_challenge: '',
          state: 'insiderview_cloud',
          scope: '',
          nonce: '',
          response_type: 'code',
          create_cookie: true,
        },
        { Authorization: `Bearer ${tradeAccessToken}` },
      );
      const targetUrl = step4.data?.Url || step4.data?.url || step4.location || '';
      if (targetUrl) {
        try {
          const code = new URL(targetUrl).searchParams.get('auth_code');
          if (code) {
            authCode = code;
            break;
          }
        } catch {
          // Try next redirectUri
        }
      }
      lastTokenErr = step4.data?.message || `HTTP ${step4.status}`;
      if (isRateLimitMessage(step4.status, step4.data?.message)) {
        return {
          ok: false,
          message: `FYERS Step 4 (Auth Code) rate limited: ${lastTokenErr}`,
          rateLimited: true,
        };
      }
    }

    if (!authCode) {
      return {
        ok: false,
        message: `FYERS Step 4 (App Auth Code) failed: ${lastTokenErr || 'Verify Redirect URL on myapi.fyers.in'}`,
      };
    }

    // Step 5: Exchange auth_code for final v3 access_token (+ 15-day refresh_token)
    const appIdHash = await sha256Hex(`${fullAppId}:${creds.secretKey}`);
    const step5 = await postJson<{ access_token?: string; refresh_token?: string; message?: string }>(
      `${FYERS_API_BASE}/api/v3/validate-authcode`,
      {
        grant_type: 'authorization_code',
        appIdHash,
        code: authCode,
      },
    );
    const finalToken = step5.data?.access_token;
    if (!finalToken) {
      const msg = `FYERS Step 5 (Secret Key) failed: ${step5.data?.message || 'Invalid App Secret Key'}`;
      return { ok: false, message: msg, rateLimited: isRateLimitMessage(step5.status, step5.data?.message) };
    }

    return {
      ok: true,
      accessToken: finalToken,
      refreshToken: step5.data?.refresh_token?.trim() || undefined,
      message: 'Central FYERS v3 auto-token generated successfully.',
    };
  } catch (err) {
    return {
      ok: false,
      message: `FYERS TOTP login error: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * Returns a valid FYERS v3 Authorization header (`<appId>:<accessToken>`) from cache or
 * auto-generates a fresh daily token via TOTP (respecting cooldown & rate-limit guards).
 */
export async function getCentralFyersAuthHeader(
  env: WorkerEnv,
  fetchFn: FyersFetchLike = (i, init) => fetch(i, init),
  opts?: { forceRefresh?: boolean },
): Promise<string | null> {
  const creds = await resolveCentralFyersCredentials(env);
  if (!creds) return null;

  const nowMs = Date.now();
  const forceRefresh = Boolean(opts?.forceRefresh);

  // 1. Check isolate memory cache
  if (
    !forceRefresh &&
    isolateTokenCache &&
    isolateTokenCache.appId === creds.appId &&
    isolateTokenCache.accessToken &&
    isolateTokenCache.expiresAtMs > nowMs + 60_000
  ) {
    return `${creds.appId}:${isolateTokenCache.accessToken}`;
  }

  // 2. Check shared Cloudflare D1 encrypted token cache
  const stored = await readStoredTokenState(env);
  if (stored && stored.appId === creds.appId) {
    isolateTokenCache = stored;
    if (!forceRefresh && stored.accessToken && stored.expiresAtMs > nowMs + 60_000) {
      return `${creds.appId}:${stored.accessToken}`;
    }
  }

  // 2b. Priority #1 Auto-Refresh: Official FYERS API v3 15-Day `validate-refresh-token` (`api-t1.fyers.in`)
  //     Works reliably from Cloudflare Edge IPs with ZERO Vagator web-login IP blocks!
  const storedRefresh = await readStoredRefreshToken(env, creds.appId);
  const activeRefreshToken = creds.refreshToken || storedRefresh?.refreshToken || '';
  if (activeRefreshToken && creds.secretKey && creds.pin) {
    const recentlyFailedRefresh =
      !forceRefresh &&
      stored &&
      stored.appId === creds.appId &&
      !stored.accessToken &&
      stored.lastError?.includes('refresh_token') &&
      nowMs - stored.lastAttemptMs < 60_000;
    if (!recentlyFailedRefresh) {
      const refRes = await executeFyersV3RefreshToken(creds, activeRefreshToken, fetchFn);
      if (refRes.ok && refRes.accessToken) {
        const expiresAtMs = computeNextFyersTokenExpiryMs(nowMs);
        const nextState: FyersCachedTokenState = {
          appId: creds.appId,
          accessToken: refRes.accessToken,
          generatedAtMs: nowMs,
          expiresAtMs,
          lastAttemptMs: nowMs,
          rateLimitedUntilMs: 0,
          lastError: null,
        };
        isolateTokenCache = nextState;
        await writeStoredTokenState(env, nextState, expiresAtMs);
        if (refRes.refreshToken && !creds.refreshToken) {
          await writeStoredRefreshToken(env, creds.appId, refRes.refreshToken);
        }
        return `${creds.appId}:${refRes.accessToken}`;
      }
      const hasTotpFallback = Boolean(creds.totpKey && creds.pin && creds.secretKey && creds.fyersId);
      if (refRes.expired && !creds.refreshToken) {
        await deleteKvKey(env.DB, KV_REFRESH_KEY);
      }
      if (!(refRes.expired && hasTotpFallback)) {
        const failedRefState: FyersCachedTokenState = {
          appId: creds.appId,
          accessToken: '',
          generatedAtMs: stored?.generatedAtMs ?? 0,
          expiresAtMs: 0,
          lastAttemptMs: nowMs,
          rateLimitedUntilMs: refRes.rateLimited ? nowMs + 5 * 60_000 : 0,
          lastError: refRes.message,
        };
        isolateTokenCache = failedRefState;
        await writeStoredTokenState(env, failedRefState, nowMs + 10 * 60_000);
        return null;
      }
    } else {
      return null;
    }
  }

  // Enforce Vagator rate-limit lockout cooldown & retry spacing for TOTP fallback
  if (stored && stored.appId === creds.appId) {
    if (stored.rateLimitedUntilMs > nowMs) {
      return null;
    }
    if (!forceRefresh && stored.lastAttemptMs > 0 && nowMs - stored.lastAttemptMs < MIN_REFRESH_RETRY_MS) {
      return null;
    }
  }

  // 3. Static direct access token fallback if TOTP credentials weren't supplied
  if (!creds.totpKey || !creds.pin || !creds.secretKey || !creds.fyersId) {
    if (creds.accessToken) {
      return creds.accessToken.includes(':') ? creds.accessToken : `${creds.appId}:${creds.accessToken}`;
    }
    return null;
  }

  // 4. Fallback: Auto-generate today's FYERS v3 access token via 5-step TOTP
  const loginRes = await executeFyersV3TotpLogin(creds, fetchFn);
  if (loginRes.ok && loginRes.accessToken) {
    const expiresAtMs = computeNextFyersTokenExpiryMs(nowMs);
    const nextState: FyersCachedTokenState = {
      appId: creds.appId,
      accessToken: loginRes.accessToken,
      generatedAtMs: nowMs,
      expiresAtMs,
      lastAttemptMs: nowMs,
      rateLimitedUntilMs: 0,
      lastError: null,
    };
    isolateTokenCache = nextState;
    await writeStoredTokenState(env, nextState, expiresAtMs);
    if (loginRes.refreshToken) {
      await writeStoredRefreshToken(env, creds.appId, loginRes.refreshToken);
    }
    return `${creds.appId}:${loginRes.accessToken}`;
  }

  const failedState: FyersCachedTokenState = {
    appId: creds.appId,
    accessToken: '',
    generatedAtMs: stored?.generatedAtMs ?? 0,
    expiresAtMs: 0,
    lastAttemptMs: nowMs,
    rateLimitedUntilMs: loginRes.rateLimited ? nowMs + RATE_LIMIT_COOLDOWN_MS : 0,
    lastError: loginRes.message,
  };
  isolateTokenCache = failedState;
  await writeStoredTokenState(env, failedState, nowMs + RATE_LIMIT_COOLDOWN_MS);
  return null;
}

/**
 * Proactive cron helper: ensures central FYERS token is fresh before NSE market open.
 */
export async function ensureCentralFyersTokenFresh(
  env: WorkerEnv,
  fetchFn: FyersFetchLike = (i, init) => fetch(i, init),
): Promise<{ refreshed: boolean; connected: boolean }> {
  const creds = await resolveCentralFyersCredentials(env);
  if (!creds) return { refreshed: false, connected: false };
  const stored = await readStoredTokenState(env);
  const nowMs = Date.now();
  // Refresh if missing or expiring within the next 2 hours
  const needsRefresh = !stored?.accessToken || stored.expiresAtMs <= nowMs + 2 * 3_600_000;
  if (!needsRefresh) {
    return { refreshed: false, connected: true };
  }
  const auth = await getCentralFyersAuthHeader(env, fetchFn, { forceRefresh: false });
  return { refreshed: Boolean(auth), connected: Boolean(auth) };
}

export async function getFyersCentralStatus(env: WorkerEnv): Promise<FyersCentralStatusView> {
  const creds = await resolveCentralFyersCredentials(env);
  if (!creds) {
    return {
      configured: false,
      source: 'none',
      connected: false,
      fyersIdMasked: null,
      appIdMasked: null,
      redirectUri: null,
      hasRefreshToken: false,
      refreshTokenExpiresAtIso: null,
      expiresAtIso: null,
      generatedAtMs: null,
      lastError: null,
      rateLimitedUntilMs: null,
    };
  }

  const stored =
    (isolateTokenCache && isolateTokenCache.appId === creds.appId ? isolateTokenCache : null) ??
    (await readStoredTokenState(env));
  const storedRefresh = await readStoredRefreshToken(env, creds.appId);
  const nowMs = Date.now();
  const hasValidStored = Boolean(
    stored && stored.appId === creds.appId && stored.accessToken && stored.expiresAtMs > nowMs + 60_000,
  );
  const connected = hasValidStored || Boolean(creds.accessToken);
  const hasRefreshToken = Boolean(creds.refreshToken || storedRefresh?.refreshToken);

  return {
    configured: true,
    source: creds.source,
    connected,
    fyersIdMasked: maskSecretIdentifier(creds.fyersId),
    appIdMasked: maskSecretIdentifier(creds.appId),
    redirectUri: creds.redirectUri || DEFAULT_REDIRECT_URI,
    hasRefreshToken,
    refreshTokenExpiresAtIso: storedRefresh ? new Date(storedRefresh.expiresAtMs).toISOString() : null,
    expiresAtIso: hasValidStored && stored ? new Date(stored.expiresAtMs).toISOString() : null,
    generatedAtMs: hasValidStored && stored ? stored.generatedAtMs : null,
    lastError: hasValidStored ? null : stored?.lastError ?? null,
    rateLimitedUntilMs:
      stored && stored.rateLimitedUntilMs > nowMs ? stored.rateLimitedUntilMs : null,
  };
}

export async function saveFyersCentralVaultConfig(
  env: WorkerEnv,
  input: {
    appId: string;
    secretKey?: string;
    fyersId?: string;
    pin?: string;
    totpKey?: string;
    redirectUri?: string;
    accessToken?: string;
  },
  fetchFn: FyersFetchLike = (i, init) => fetch(i, init),
): Promise<{ ok: boolean; message: string; status: FyersCentralStatusView }> {
  const existing = await resolveCentralFyersCredentials(env);
  if (existing?.source === 'env_secrets') {
    return {
      ok: false,
      message: 'Central FYERS is locked to Cloudflare Worker Secrets. Update secrets in Cloudflare Dashboard.',
      status: await getFyersCentralStatus(env),
    };
  }

  const appId = normalizeFyersAppId(input.appId || existing?.appId || '');
  const secretKey = (input.secretKey || existing?.secretKey || '').trim();
  const fyersId = (input.fyersId || existing?.fyersId || '').trim().toUpperCase();
  const pin = (input.pin || existing?.pin || '').trim();
  const totpKey = (input.totpKey || existing?.totpKey || '').trim();
  const redirectUri = (input.redirectUri || existing?.redirectUri || DEFAULT_REDIRECT_URI).trim();
  const accessToken = (input.accessToken || '').trim() || undefined;

  if (!appId) {
    return {
      ok: false,
      message: 'FYERS App ID is required (e.g. XXXXXXXXXX-100).',
      status: await getFyersCentralStatus(env),
    };
  }

  const credsPayload: FyersCentralCredentials = {
    appId,
    secretKey,
    fyersId,
    pin,
    totpKey,
    redirectUri,
    accessToken,
    source: 'cloud_vault',
  };

  // Validate immediately BEFORE persisting so broken credentials never overwrite a working vault
  let generatedToken = accessToken || '';
  if (secretKey && fyersId && pin && totpKey) {
    const res = await executeFyersV3TotpLogin(credsPayload, fetchFn);
    if (!res.ok || !res.accessToken) {
      return {
        ok: false,
        message: res.message,
        status: await getFyersCentralStatus(env),
      };
    }
    generatedToken = res.accessToken;
  } else if (!generatedToken) {
    return {
      ok: false,
      message: 'Enter App ID + Secret Key + FYERS ID + PIN + TOTP 2FA Key for automatic daily token generation.',
      status: await getFyersCentralStatus(env),
    };
  }

  const encrypted = await encryptVaultJson(
    {
      appId,
      secretKey,
      fyersId,
      pin,
      totpKey,
      redirectUri,
      accessToken: secretKey && fyersId && pin && totpKey ? undefined : generatedToken,
    },
    env,
    KV_CREDS_KEY,
  );
  const nowMs = Date.now();
  const expiresAtMs = computeNextFyersTokenExpiryMs(nowMs);
  await writeKvJson(env.DB, KV_CREDS_KEY, JSON.parse(encrypted), nowMs + 365 * 86_400_000);

  const tokenState: FyersCachedTokenState = {
    appId,
    accessToken: generatedToken,
    generatedAtMs: nowMs,
    expiresAtMs,
    lastAttemptMs: nowMs,
    rateLimitedUntilMs: 0,
    lastError: null,
  };
  isolateTokenCache = tokenState;
  await writeStoredTokenState(env, tokenState, expiresAtMs);

  return {
    ok: true,
    message: 'Central FYERS Cloud Hub connected! Desktop, Mobile & Web now share live auto-refreshing FYERS data.',
    status: await getFyersCentralStatus(env),
  };
}

export async function clearFyersCentralVaultConfig(env: WorkerEnv): Promise<FyersCentralStatusView> {
  isolateTokenCache = null;
  await deleteKvKey(env.DB, KV_CREDS_KEY);
  await deleteKvKey(env.DB, KV_TOKEN_KEY);
  await deleteKvKey(env.DB, KV_REFRESH_KEY);
  return getFyersCentralStatus(env);
}

async function fetchFyersAuthedJson<T>(
  env: WorkerEnv,
  url: string,
  fetchFn: FyersFetchLike,
  timeoutMs = 9_000,
): Promise<T | null> {
  let authHeader = await getCentralFyersAuthHeader(env, fetchFn);
  if (!authHeader) return null;

  const callOnce = async (auth: string) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchFn(url, {
        headers: {
          Authorization: auth,
          Accept: 'application/json',
          'User-Agent': USER_AGENT,
        },
        signal: controller.signal,
      });
      const json = (await res.json().catch(() => null)) as (T & { s?: string; code?: number; message?: string }) | null;
      return { status: res.status, ok: res.ok, json };
    } finally {
      clearTimeout(timer);
    }
  };

  let first = await callOnce(authHeader);
  if (!first.ok || isAuthFailure(first.status, first.json?.code, first.json?.message)) {
    if (isAuthFailure(first.status, first.json?.code, first.json?.message)) {
      const refreshed = await getCentralFyersAuthHeader(env, fetchFn, { forceRefresh: true });
      if (refreshed && refreshed !== authHeader) {
        authHeader = refreshed;
        first = await callOnce(authHeader);
      }
    }
  }
  if (!first.ok || !first.json) return null;
  return first.json;
}

/**
 * Fetches live OHLCV candles from official FYERS API v3 `/data/history`
 * (supports NSE/BSE Equities, Indices, Futures & Option Contracts).
 */
export async function fetchFyersCentralCandles(
  env: WorkerEnv,
  params: {
    symbol: string;
    timeframe: string;
    limit: number;
    endTimeMs?: number;
  },
  fetchFn: FyersFetchLike = (i, init) => fetch(i, init),
): Promise<CloudOhlcCandle[] | null> {
  const fyersSymbol = resolveFyersSymbolFromCloud(params.symbol);
  const plan = FYERS_TF_MAP[params.timeframe] ?? FYERS_TF_MAP['5m'];
  const nowMs = Date.now();
  const endSec = Math.floor((params.endTimeMs && params.endTimeMs > 0 ? params.endTimeMs : nowMs) / 1000);
  const lookbackSec = plan.lookbackDays * 86_400;
  const startSec = Math.max(0, endSec - lookbackSec);

  const qs = new URLSearchParams({
    symbol: fyersSymbol,
    resolution: plan.resolution,
    date_format: '0',
    range_from: String(startSec),
    range_to: String(endSec),
    cont_flag: '1',
  });
  const payload = await fetchFyersAuthedJson<{
    s?: string;
    code?: number;
    message?: string;
    candles?: Array<[number, number, number, number, number, number]>;
  }>(env, `${FYERS_API_BASE}/data/history?${qs.toString()}`, fetchFn, 10_000);

  if (!payload || payload.s !== 'ok' || !Array.isArray(payload.candles) || payload.candles.length === 0) {
    return null;
  }

  const bars: CloudOhlcCandle[] = [];
  for (const row of payload.candles) {
    if (!Array.isArray(row) || row.length < 6) continue;
    const [ts, o, h, l, c, v] = row;
    if (![ts, o, h, l, c].every((n) => typeof n === 'number' && Number.isFinite(n))) continue;
    if (c <= 0) continue;
    const openTimeMs = ts < 1e12 ? ts * 1000 : ts;
    if (params.endTimeMs && openTimeMs > params.endTimeMs) continue;
    bars.push({
      openTimeMs,
      open: o,
      high: Math.max(o, h, l, c),
      low: Math.min(o, h, l, c),
      close: c,
      volume: typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0,
      isComplete: openTimeMs + plan.bucketMs <= nowMs,
    });
  }
  bars.sort((a, b) => a.openTimeMs - b.openTimeMs);
  return bars.slice(-Math.max(10, Math.min(1_000, params.limit || 300)));
}

/**
 * Fetches real-time LTP/Bid/Ask/% change from official FYERS API v3 `/data/quotes`.
 */
export async function fetchFyersCentralQuote(
  env: WorkerEnv,
  rawSymbol: string,
  fetchFn: FyersFetchLike = (i, init) => fetch(i, init),
): Promise<CloudQuoteResponse | null> {
  const fyersSymbol = resolveFyersSymbolFromCloud(rawSymbol);
  const url = `${FYERS_API_BASE}/data/quotes?symbols=${encodeURIComponent(fyersSymbol)}`;
  const payload = await fetchFyersAuthedJson<{
    s?: string;
    d?: Array<{
      n?: string;
      v?: {
        lp?: number;
        bid?: number;
        ask?: number;
        chp?: number;
        tt?: number;
      };
    }>;
  }>(env, url, fetchFn, 6_000);

  const v = payload?.s === 'ok' && Array.isArray(payload.d) ? payload.d[0]?.v : null;
  if (!v || typeof v.lp !== 'number' || !Number.isFinite(v.lp) || v.lp <= 0) {
    return null;
  }
  return {
    ok: true,
    provider: 'FYERS',
    symbol: rawSymbol.trim().toUpperCase(),
    price: Number(v.lp.toFixed(2)),
    bid: typeof v.bid === 'number' && v.bid > 0 ? Number(v.bid.toFixed(2)) : null,
    ask: typeof v.ask === 'number' && v.ask > 0 ? Number(v.ask.toFixed(2)) : null,
    changePercent: typeof v.chp === 'number' && Number.isFinite(v.chp) ? Number(v.chp.toFixed(2)) : null,
    updatedAtMs: typeof v.tt === 'number' && v.tt > 0 ? v.tt * 1000 : Date.now(),
  };
}

/**
 * Fetches batch real-time quotes from official FYERS API v3 `/data/quotes` (up to 50 symbols in 1 call).
 * Returns a map keyed by canonical FYERS symbol -> `[ltp, changePct | null]`.
 */
export async function fetchFyersCentralBulkQuotes(
  env: WorkerEnv,
  fyersSymbols: readonly string[],
  fetchFn: FyersFetchLike = (i, init) => fetch(i, init),
): Promise<Map<string, [number, number | null]> | null> {
  const unique = Array.from(new Set(fyersSymbols.map((s) => resolveFyersSymbolFromCloud(s)).filter(Boolean))).slice(0, 50);
  if (unique.length === 0) return null;
  const url = `${FYERS_API_BASE}/data/quotes?symbols=${encodeURIComponent(unique.join(','))}`;
  const payload = await fetchFyersAuthedJson<{
    s?: string;
    d?: Array<{
      n?: string;
      v?: {
        lp?: number;
        chp?: number;
      };
    }>;
  }>(env, url, fetchFn, 7_500);

  if (!payload || payload.s !== 'ok' || !Array.isArray(payload.d) || payload.d.length === 0) {
    return null;
  }
  const out = new Map<string, [number, number | null]>();
  for (const row of payload.d) {
    const key = String(row?.n || '').trim().toUpperCase();
    const lp = Number(row?.v?.lp);
    if (!key || !Number.isFinite(lp) || lp <= 0) continue;
    const chpRaw = row?.v?.chp;
    const chp = typeof chpRaw === 'number' && Number.isFinite(chpRaw) ? Number(chpRaw.toFixed(2)) : null;
    out.set(key, [Number(lp.toFixed(2)), chp]);
  }
  return out.size > 0 ? out : null;
}

/**
 * Fetches genuine 5-level Exchange L2 Market Depth from official FYERS API v3 `/data/depth`.
 */
export async function fetchFyersCentralDepth(
  env: WorkerEnv,
  rawSymbol: string,
  fetchFn: FyersFetchLike = (i, init) => fetch(i, init),
): Promise<FyersCentralDepthResult | null> {
  const fyersSymbol = resolveFyersSymbolFromCloud(rawSymbol);
  const url = `${FYERS_API_BASE}/data/depth?symbol=${encodeURIComponent(fyersSymbol)}&ohlcv_flag=1`;
  const payload = await fetchFyersAuthedJson<{
    s?: string;
    d?: Record<
      string,
      {
        ltp?: number;
        o?: number;
        h?: number;
        l?: number;
        c?: number;
        ch?: number;
        chp?: number;
        totalbuyqty?: number;
        totalsellqty?: number;
        ltt?: number;
        bids?: Array<{ price?: number; volume?: number; ord?: number }>;
        ask?: Array<{ price?: number; volume?: number; ord?: number }>;
        asks?: Array<{ price?: number; volume?: number; ord?: number }>;
      }
    >;
  }>(env, url, fetchFn, 6_500);

  if (!payload || payload.s !== 'ok' || !payload.d) return null;
  const entry = payload.d[fyersSymbol] ?? Object.values(payload.d)[0];
  if (!entry) return null;

  const bids: FyersDepthLevelOut[] = (entry.bids ?? [])
    .filter((b) => typeof b.price === 'number' && b.price > 0 && typeof b.volume === 'number' && b.volume > 0)
    .sort((a, b) => (b.price ?? 0) - (a.price ?? 0))
    .slice(0, 5)
    .map((b) => ({
      price: Number(b.price!.toFixed(2)),
      qty: Math.round(b.volume!),
      orders: Math.max(1, Math.round(b.ord ?? 1)),
    }));

  const asks: FyersDepthLevelOut[] = (entry.ask ?? entry.asks ?? [])
    .filter((a) => typeof a.price === 'number' && a.price > 0 && typeof a.volume === 'number' && a.volume > 0)
    .sort((a, b) => (a.price ?? 0) - (b.price ?? 0))
    .slice(0, 5)
    .map((a) => ({
      price: Number(a.price!.toFixed(2)),
      qty: Math.round(a.volume!),
      orders: Math.max(1, Math.round(a.ord ?? 1)),
    }));

  const ltp = Number(entry.ltp ?? 0);
  if (!Number.isFinite(ltp) || ltp <= 0) return null;

  const totalBidQty = Math.round(
    Number(entry.totalbuyqty) > 0 ? Number(entry.totalbuyqty) : bids.reduce((s, b) => s + b.qty, 0),
  );
  const totalAskQty = Math.round(
    Number(entry.totalsellqty) > 0 ? Number(entry.totalsellqty) : asks.reduce((s, a) => s + a.qty, 0),
  );
  const denom = Math.max(1, totalBidQty + totalAskQty);
  const bidPct = Math.round((totalBidQty / denom) * 10000) / 100;
  const askPct = Math.round((100 - bidPct) * 100) / 100;
  const prevClose = Number(entry.c) > 0 ? Number(entry.c) : ltp;
  const change = Number.isFinite(Number(entry.ch)) ? Number(Number(entry.ch).toFixed(2)) : Number((ltp - prevClose).toFixed(2));
  const changePct = Number.isFinite(Number(entry.chp))
    ? Number(Number(entry.chp).toFixed(2))
    : prevClose > 0
      ? Number(((change / prevClose) * 100).toFixed(2))
      : 0;

  return {
    ok: true,
    provider: 'FYERS',
    symbol: rawSymbol.trim().toUpperCase(),
    fyersSymbol,
    ltp: Number(ltp.toFixed(2)),
    open: Number(entry.o) > 0 ? Number(entry.o) : ltp,
    high: Number(entry.h) > 0 ? Number(entry.h) : ltp,
    low: Number(entry.l) > 0 ? Number(entry.l) : ltp,
    prevClose,
    change,
    changePct,
    totalBidQty,
    totalAskQty,
    bidPct,
    askPct,
    bids,
    asks,
    isEstimatedDepth: false,
    source: 'FYERS_V3_L2',
    updatedAtMs: entry.ltt && entry.ltt > 0 ? entry.ltt * 1000 : Date.now(),
  };
}

/**
 * Fetches live NSE Option Chain from official FYERS API v3 `/data/options-chain-v3`
 * (bypasses NSE Akamai firewall cleanly from Cloudflare Edge!).
 */
export async function fetchFyersCentralOptionChainRaw(
  env: WorkerEnv,
  underlying: string,
  requestedExpiry = '',
  fetchFn: FyersFetchLike = (i, init) => fetch(i, init),
): Promise<FyersV3OptionChainRaw | null> {
  const fyersSymbol = resolveFyersSymbolFromCloud(underlying);
  const buildUrl = (ts?: string | number) => {
    const q = new URLSearchParams({
      symbol: fyersSymbol,
      strikecount: '30',
    });
    if (ts !== undefined && String(ts).trim()) {
      q.set('timestamp', String(ts).trim());
    }
    return `${FYERS_API_BASE}/data/options-chain-v3?${q.toString()}`;
  };

  const first = await fetchFyersAuthedJson<{
    s?: string;
    data?: {
      expiryData?: FyersV3OptionChainRaw['expiryData'];
      optionsChain?: FyersV3OptionChainRaw['optionsChain'];
    };
  }>(env, buildUrl(), fetchFn, 9_500);

  if (!first?.data || !Array.isArray(first.data.optionsChain) || first.data.optionsChain.length === 0) {
    return null;
  }

  let activeChain = first.data.optionsChain;
  const expiryData = Array.isArray(first.data.expiryData) ? first.data.expiryData : [];
  let resolvedExpiryCode = String(expiryData[0]?.date || '').trim();
  if (requestedExpiry && expiryData.length > 0) {
    const reqUp = requestedExpiry.trim().toUpperCase();
    const monthNames = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
    const formatDateCode = (raw: string): string => {
      const m = raw.trim().match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);
      if (!m) return raw.trim().toUpperCase();
      const dd = m[1].padStart(2, '0');
      const mon = monthNames[Number.parseInt(m[2], 10) - 1] ?? m[2];
      return `${dd} ${mon} ${m[3]}`;
    };
    const matched = expiryData.find((e) => {
      const rawCode = String(e.date || '').trim().toUpperCase();
      if (!rawCode) return false;
      return rawCode === reqUp || formatDateCode(rawCode) === reqUp;
    });
    if (matched?.expiry !== undefined && matched !== expiryData[0]) {
      const second = await fetchFyersAuthedJson<{
        s?: string;
        data?: { optionsChain?: FyersV3OptionChainRaw['optionsChain'] };
      }>(env, buildUrl(matched.expiry), fetchFn, 9_500);
      if (second?.data?.optionsChain?.length) {
        activeChain = second.data.optionsChain;
        resolvedExpiryCode = String(matched.date || '').trim();
      }
    }
  }

  return {
    fyersSymbol,
    resolvedExpiryCode,
    expiryData,
    optionsChain: activeChain,
  };
}
