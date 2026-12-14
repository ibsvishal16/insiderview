-- Insiderview Cloud Auth Upgrade: 6-Digit Email OTP + Direct Google OAuth (PKCE)
-- Free-tier friendly: short TTL rows auto-pruned by the existing 6-hour Cron trigger.

CREATE TABLE IF NOT EXISTS email_otps (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  purpose TEXT NOT NULL DEFAULT 'login',
  code_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  expires_at_ms INTEGER NOT NULL,
  consumed_at_ms INTEGER,
  created_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_email_otps_email_created
  ON email_otps (email, created_at_ms DESC);

CREATE INDEX IF NOT EXISTS idx_email_otps_expires
  ON email_otps (expires_at_ms);

CREATE TABLE IF NOT EXISTS oauth_identities (
  provider TEXT NOT NULL,
  provider_user_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  email TEXT NOT NULL,
  display_name TEXT NOT NULL,
  avatar_url TEXT,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  PRIMARY KEY (provider, provider_user_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_oauth_identities_user
  ON oauth_identities (user_id);

CREATE INDEX IF NOT EXISTS idx_oauth_identities_email
  ON oauth_identities (email);

CREATE TABLE IF NOT EXISTS oauth_pending_sessions (
  state TEXT PRIMARY KEY,
  code_verifier TEXT NOT NULL,
  client_type TEXT NOT NULL DEFAULT 'web',
  return_origin TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  token TEXT,
  user_json TEXT,
  error_message TEXT,
  created_at_ms INTEGER NOT NULL,
  expires_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_oauth_pending_expires
  ON oauth_pending_sessions (expires_at_ms);
