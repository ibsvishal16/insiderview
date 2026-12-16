export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[]; success: boolean }>;
  run(): Promise<{ success: boolean; meta?: Record<string, unknown> }>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
  batch<T = unknown>(statements: D1PreparedStatementLike[]): Promise<T[]>;
}

export interface WorkerEnv {
  DB: D1DatabaseLike;
  JWT_SECRET?: string;
  JWT_ISSUER?: string;
  ALLOWED_ORIGINS?: string;
  /** Public Google OAuth 2.0 Web Client ID (safe to expose via /api/auth/providers) */
  GOOGLE_CLIENT_ID?: string;
  /** Cloudflare secret_text: Google OAuth 2.0 Client Secret */
  GOOGLE_CLIENT_SECRET?: string;
  /** Cloudflare secret_text: Resend API key for 6-digit Email OTP delivery (free 3,000/mo) */
  RESEND_API_KEY?: string;
  /** Verified sender address for OTP emails (defaults to onboarding@resend.dev) */
  OTP_FROM_EMAIL?: string;
  /** Public Web PWA origin allowed for OAuth popup postMessage (defaults to https://insiderview-web.pages.dev) */
  WEB_APP_ORIGIN?: string;
  /** Local dev / automated test only — NEVER set to "true" in production */
  ALLOW_DEV_OTP_PREVIEW?: string;
  /** Optional Cloudflare Worker Secrets for centralized FYERS v3 auto-token hub */
  FYERS_APP_ID?: string;
  FYERS_SECRET_KEY?: string;
  FYERS_ID?: string;
  FYERS_PIN?: string;
  FYERS_TOTP_KEY?: string;
  FYERS_REDIRECT_URI?: string;
  FYERS_ACCESS_TOKEN?: string;
  FYERS_REFRESH_TOKEN?: string;
  /** Optional Cloudflare secret_text: Firebase Service Account JSON for FCM HTTP v1 background push alerts */
  FCM_SERVICE_ACCOUNT_JSON?: string;
  /** Optional GitHub PAT for higher GitHub Releases API quota (Worker also falls back to zero-rate-limit releases.atom) */
  GITHUB_TOKEN?: string;
}

export type SyncEntityType = 'drawing' | 'indicator' | 'alert' | 'watchlist' | 'preference';

export interface SyncEntityRecord {
  entityType: SyncEntityType;
  entityKey: string;
  payload: Record<string, unknown>;
  deleted: boolean;
  updatedAtMs: number;
  deviceId?: string;
}

export interface SyncPushPayload {
  deviceId?: string;
  entities: SyncEntityRecord[];
}

export interface SyncPullResponse {
  ok: true;
  serverTimeMs: number;
  sinceMs: number;
  entities: SyncEntityRecord[];
}

export interface CloudOhlcCandle {
  openTimeMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  isComplete: boolean;
}

export interface CloudQuoteResponse {
  ok: true;
  provider: string;
  symbol: string;
  price: number;
  bid: number | null;
  ask: number | null;
  changePercent: number | null;
  updatedAtMs: number;
  source?: string;
}
