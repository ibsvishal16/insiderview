-- Insiderview Production Telemetry (Crash / Vitals) & Push Device Tokens
-- Bounded 14-day retention for telemetry via the existing 6-hour cron trigger
-- so Cloudflare D1 remains tiny and well inside Free-Tier limits.

CREATE TABLE IF NOT EXISTS client_telemetry_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  platform TEXT NOT NULL,
  app_version TEXT NOT NULL,
  message TEXT NOT NULL,
  stack TEXT,
  metrics_json TEXT,
  created_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_client_telemetry_created
  ON client_telemetry_events (created_at_ms);

CREATE INDEX IF NOT EXISTS idx_client_telemetry_kind_created
  ON client_telemetry_events (kind, created_at_ms);

CREATE TABLE IF NOT EXISTS push_device_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  platform TEXT NOT NULL,
  push_token TEXT NOT NULL,
  app_version TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  UNIQUE(user_id, device_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_push_tokens_user
  ON push_device_tokens (user_id, updated_at_ms);
