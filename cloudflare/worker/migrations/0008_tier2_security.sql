-- Tier 2 Security Hardening:
-- Single-use server-issued Play Integrity challenge nonces (replay protection)

CREATE TABLE IF NOT EXISTS security_integrity_nonces (
  nonce_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at_ms INTEGER NOT NULL,
  used_at_ms INTEGER
);

CREATE INDEX IF NOT EXISTS idx_security_integrity_nonces_exp
  ON security_integrity_nonces (expires_at_ms);
