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

export interface WorkersAiBindingLike {
  run(
    model: string,
    inputs: Record<string, unknown>,
  ): Promise<{
    response?: string;
    choices?: Array<{ message?: { content?: string } }>;
    result?: {
      response?: string;
      choices?: Array<{ message?: { content?: string } }>;
    };
    [key: string]: unknown;
  }>;
}

export interface WorkerEnv {
  DB: D1DatabaseLike;
  /** Cloudflare Workers AI binding (isolated Market-Tape-Only analyst; never receives DB/secrets) */
  AI?: WorkersAiBindingLike;
  /** Optional override for daily free Market-Tape AI requests per user/IP (default "15") */
  AI_DAILY_FREE_LIMIT?: string;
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
  /** Optional comma-separated admin emails allowed to mutate global Central FYERS Hub credentials */
  ADMIN_USER_EMAILS?: string;
  /** Optional Tier 2 Play Integrity enforcement flag ("true" enables server-side attestation checks) */
  PLAY_INTEGRITY_ENABLED?: string;
  /** Optional Tier 2 flag ("true" requires Play Integrity even for non-Play clients on live order endpoints) */
  PLAY_INTEGRITY_REQUIRE_ALL?: string;
  /** Expected Android package name for Play Integrity verification (defaults to com.insiderview.mobile) */
  PLAY_INTEGRITY_PACKAGE_NAME?: string;
  /** Public numeric Google Cloud project number linked to Play Console Integrity API */
  PLAY_INTEGRITY_CLOUD_PROJECT_NUMBER?: string;
  /** Cloudflare secret_text: Google Service Account JSON with playintegrity scope */
  PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON?: string;
  /** Optional comma-separated pinned release signing certificate SHA-256 digests (64-hex or Base64URL) */
  PLAY_INTEGRITY_CERT_SHA256?: string;
  /** Optional "true" flag to require Google Play appLicensingVerdict === "LICENSED" */
  PLAY_INTEGRITY_REQUIRE_LICENSED?: string;
  /** Tier 3: Dedicated AES-256-GCM master secret isolating broker/exchange vaults from JWT_SECRET */
  VAULT_MASTER_KEY?: string;
  /** Tier 3: Optional previous VAULT_MASTER_KEY for zero-downtime key rotation */
  VAULT_MASTER_KEY_PREV?: string;
  /** Optional sender email for new-device security login alerts (defaults to OTP_FROM_EMAIL) */
  SECURITY_ALERT_FROM_EMAIL?: string;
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
  buyVolume?: number;
  sellVolume?: number;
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
