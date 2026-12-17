-- Tier 1 Security Hardening (Audited):
-- 1. Server-side JWT session version & revocation (logout-all / password reset / reuse detection)
-- 2. Rotating opaque refresh tokens (SHA-256 hashed, family + reason tracking for safe reuse detection)
-- 3. Single-device JWT ID (jti) & legacy JWT hash revocation table
-- 4. Short-lived OAuth refresh token handoff store (for cross-PoP D1 fallback)
-- 5. Sliding-window D1 rate limiter for auth, broker & live trading endpoints

CREATE TABLE IF NOT EXISTS user_security_state (
  user_id TEXT PRIMARY KEY,
  token_version INTEGER NOT NULL DEFAULT 1,
  updated_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS user_refresh_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  family_id TEXT NOT NULL,
  device_id TEXT,
  expires_at_ms INTEGER NOT NULL,
  revoked_at_ms INTEGER,
  revoked_reason TEXT,
  created_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_user_refresh_tokens_user
  ON user_refresh_tokens (user_id, expires_at_ms);

CREATE INDEX IF NOT EXISTS idx_user_refresh_tokens_family
  ON user_refresh_tokens (family_id);

CREATE INDEX IF NOT EXISTS idx_user_refresh_tokens_exp
  ON user_refresh_tokens (expires_at_ms);

CREATE INDEX IF NOT EXISTS idx_user_refresh_tokens_revoked
  ON user_refresh_tokens (revoked_at_ms);

CREATE TABLE IF NOT EXISTS revoked_jwt_ids (
  jti TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_revoked_jwt_ids_exp
  ON revoked_jwt_ids (expires_at_ms);

CREATE TABLE IF NOT EXISTS oauth_session_refresh_tokens (
  state TEXT PRIMARY KEY,
  refresh_token TEXT NOT NULL,
  expires_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_oauth_session_refresh_tokens_exp
  ON oauth_session_refresh_tokens (expires_at_ms);

CREATE TABLE IF NOT EXISTS security_rate_limits (
  bucket_key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  window_start_ms INTEGER NOT NULL,
  blocked_until_ms INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_security_rate_limits_cleanup
  ON security_rate_limits (window_start_ms, blocked_until_ms);
