-- Per-User Encrypted Indian Broker Direct-Connect Vault (Migration 0006)
-- Supports Dhan, Upstox, FYERS, Zerodha, Groww, Samco, 5paisa, and Sahi (AES-256-GCM encrypted)

CREATE TABLE IF NOT EXISTS user_broker_connections (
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
  PRIMARY KEY (user_id, broker_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_user_brokers_user
  ON user_broker_connections(user_id, is_primary DESC, updated_at_ms DESC);
