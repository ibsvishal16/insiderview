-- Insiderview Cloud Sync D1 Schema (Migration 0001)
-- Serverless SQLite at Cloudflare Edge: Users + Last-Write-Wins Synced Workspace Entities

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);

-- Unified per-item Last-Write-Wins (LWW) sync table:
-- entity_type: 'drawing' | 'indicator' | 'alert' | 'watchlist' | 'preference'
-- entity_key: unique item ID (e.g. drawing.id, indicator.id, alert.id, watchlist.id, or 'workspace')
CREATE TABLE IF NOT EXISTS sync_entities (
  user_id TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_key TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  updated_at_ms INTEGER NOT NULL,
  device_id TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (user_id, entity_type, entity_key),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_sync_entities_user_updated
  ON sync_entities(user_id, updated_at_ms);

CREATE INDEX IF NOT EXISTS idx_sync_entities_user_type
  ON sync_entities(user_id, entity_type);
