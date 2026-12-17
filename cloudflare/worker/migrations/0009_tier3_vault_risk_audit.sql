-- Tier 3 Security Hardening:
-- 1. User-configurable live trading risk caps & emergency 24h kill switch
-- 2. Immutable append-only hash-chained security & trade audit log
-- 3. Known login device registry for new-device security email alerts

CREATE TABLE IF NOT EXISTS user_trading_risk_caps (
  user_id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 1,
  max_order_notional_inr REAL,
  max_daily_order_notional_inr REAL,
  max_daily_orders INTEGER,
  max_leverage INTEGER,
  cooldown_until_ms INTEGER NOT NULL DEFAULT 0,
  withdraw_off_attested INTEGER NOT NULL DEFAULT 0,
  withdraw_attested_at_ms INTEGER,
  updated_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS security_audit_logs (
  id TEXT PRIMARY KEY,
  seq INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  severity TEXT NOT NULL,
  summary TEXT NOT NULL,
  metadata_json TEXT,
  ip_hash TEXT,
  device_id TEXT,
  prev_hash TEXT NOT NULL,
  entry_hash TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_security_audit_logs_user_seq
  ON security_audit_logs (user_id, seq);

CREATE INDEX IF NOT EXISTS idx_security_audit_logs_user_time
  ON security_audit_logs (user_id, created_at_ms DESC);

CREATE INDEX IF NOT EXISTS idx_security_audit_logs_type_time
  ON security_audit_logs (user_id, event_type, created_at_ms);

CREATE TABLE IF NOT EXISTS user_known_devices (
  user_id TEXT NOT NULL,
  device_hash TEXT NOT NULL,
  device_label TEXT NOT NULL,
  ip_hash TEXT,
  first_seen_ms INTEGER NOT NULL,
  last_seen_ms INTEGER NOT NULL,
  PRIMARY KEY (user_id, device_hash)
);

CREATE INDEX IF NOT EXISTS idx_user_known_devices_user
  ON user_known_devices (user_id, last_seen_ms DESC);

-- Atomic per-user daily live trading usage ledger (prevents concurrent order bursts from bypassing daily caps)
CREATE TABLE IF NOT EXISTS user_daily_trading_usage (
  user_id TEXT NOT NULL,
  ist_day TEXT NOT NULL,
  order_count INTEGER NOT NULL DEFAULT 0,
  notional_inr REAL NOT NULL DEFAULT 0,
  updated_at_ms INTEGER NOT NULL,
  PRIMARY KEY (user_id, ist_day)
);
