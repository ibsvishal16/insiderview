-- Insiderview Central FYERS v3 Token & Encrypted Vault KV Cache (Migration 0005)
-- Stores daily auto-generated FYERS v3 access tokens (expiring 06:00 IST next trading morning)
-- and optional AES-256-GCM encrypted central FYERS credentials shared across Desktop, Web & Mobile.

CREATE TABLE IF NOT EXISTS system_kv_cache (
  cache_key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  expires_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_system_kv_expires
  ON system_kv_cache (expires_at_ms);
