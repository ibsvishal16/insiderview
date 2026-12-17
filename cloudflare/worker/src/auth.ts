/**
 * Zero-dependency WebCrypto Auth Utilities for Cloudflare Workers (and Node 22+).
 * - Password hashing: PBKDF2-HMAC-SHA256 (100,000 iterations, 16-byte random salt)
 * - Access tokens: Standard HS256 JWT (30-day default TTL)
 */

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const PBKDF2_ITERATIONS = 100_000;
export const ACCESS_TOKEN_TTL_SEC = 60 * 60; // 1 hour short-lived access JWT
export const REFRESH_TOKEN_TTL_SEC = 30 * 24 * 3600; // 30 days rotating refresh token
const DEFAULT_JWT_TTL_SEC = ACCESS_TOKEN_TTL_SEC;

function toHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function fromHex(hex: string): Uint8Array<ArrayBuffer> | null {
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return null;
  const out = new Uint8Array(new ArrayBuffer(hex.length / 2));
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

function base64UrlEncode(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlDecode(str: string): Uint8Array<ArrayBuffer> | null {
  try {
    const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
    const bin = atob(padded);
    const out = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i += 1) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

export function normalizeEmail(raw: string): string {
  return String(raw || '').trim().toLowerCase();
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) && email.length <= 160;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const derived = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    keyMaterial,
    256,
  );
  return `pbkdf2_sha256$${PBKDF2_ITERATIONS}$${toHex(salt)}$${toHex(new Uint8Array(derived))}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = String(storedHash || '').split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2_sha256') return false;
  const iterations = Number(parts[1]);
  const salt = fromHex(parts[2]);
  const expected = fromHex(parts[3]);
  if (!Number.isFinite(iterations) || iterations < 10_000 || iterations > 500_000 || !salt || !expected) {
    return false;
  }
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const derived = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt,
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    expected.length * 8,
  );
  return timingSafeEqual(new Uint8Array(derived), expected);
}

export interface JwtClaims {
  sub: string;
  email: string;
  name: string;
  iss: string;
  iat: number;
  exp: number;
  /** Unique JWT ID for single-device logout revocation */
  jti?: string;
  /** User session token version for instant all-device revocation */
  tv?: number;
}

export function generateJwtId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return `jti_${toHex(bytes)}`;
}

export function generateOpaqueRefreshToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return `ivrt_${base64UrlEncode(bytes)}`;
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', textEncoder.encode(input));
  return toHex(new Uint8Array(digest));
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

export async function signJwt(
  claims: Omit<JwtClaims, 'iat' | 'exp'>,
  secret: string,
  ttlSec = DEFAULT_JWT_TTL_SEC,
): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000);
  const fullClaims: JwtClaims = {
    ...claims,
    jti: claims.jti || generateJwtId(),
    tv: typeof claims.tv === 'number' && Number.isFinite(claims.tv) ? Math.max(1, Math.floor(claims.tv)) : 1,
    iat: nowSec,
    exp: nowSec + ttlSec,
  };
  const headerB64 = base64UrlEncode(textEncoder.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const payloadB64 = base64UrlEncode(textEncoder.encode(JSON.stringify(fullClaims)));
  const signingInput = `${headerB64}.${payloadB64}`;
  const key = await importHmacKey(secret);
  const sig = await crypto.subtle.sign('HMAC', key, textEncoder.encode(signingInput));
  return `${signingInput}.${base64UrlEncode(new Uint8Array(sig))}`;
}

export async function verifyJwt(
  token: string,
  secret: string,
  expectedIssuer?: string,
): Promise<JwtClaims | null> {
  const parts = String(token || '').trim().split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;
  const headerBytes = base64UrlDecode(headerB64);
  const sigBytes = base64UrlDecode(sigB64);
  const payloadBytes = base64UrlDecode(payloadB64);
  if (!headerBytes || !sigBytes || !payloadBytes) return null;

  try {
    const header = JSON.parse(textDecoder.decode(headerBytes)) as { alg?: unknown; typ?: unknown };
    if (!header || header.alg !== 'HS256') return null;
    if (header.typ !== undefined && header.typ !== 'JWT') return null;
  } catch {
    return null;
  }

  const key = await importHmacKey(secret);
  const validSig = await crypto.subtle.verify(
    'HMAC',
    key,
    sigBytes,
    textEncoder.encode(`${headerB64}.${payloadB64}`),
  );
  if (!validSig) return null;

  try {
    const parsed = JSON.parse(textDecoder.decode(payloadBytes)) as JwtClaims & { nbf?: unknown };
    if (!parsed || typeof parsed.sub !== 'string' || !parsed.sub.trim()) return null;
    if (typeof parsed.exp !== 'number' || !Number.isFinite(parsed.exp)) return null;
    const nowSec = Math.floor(Date.now() / 1000);
    if (parsed.exp <= nowSec) return null;
    if (typeof parsed.iat === 'number' && parsed.iat > nowSec + 60) return null;
    if (parsed.nbf !== undefined && (typeof parsed.nbf !== 'number' || parsed.nbf > nowSec + 60)) return null;
    if (parsed.jti !== undefined && (typeof parsed.jti !== 'string' || !parsed.jti.trim())) return null;
    if (
      parsed.tv !== undefined &&
      (typeof parsed.tv !== 'number' || !Number.isInteger(parsed.tv) || parsed.tv < 1)
    ) {
      return null;
    }
    if (expectedIssuer && parsed.iss !== expectedIssuer) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function generateUserId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return `usr_${toHex(bytes)}`;
}
