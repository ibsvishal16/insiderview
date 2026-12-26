-- Wave 2 Security & Performance Hardening: Missing Idempotency Table DDL + Production Indexes
-- Eliminates runtime DDL hot-path overhead and full-table D1 scans during cron pruning & live trading.

CREATE TABLE IF NOT EXISTS coindcx_order_idempotency (
  user_id TEXT NOT NULL,
  client_order_id TEXT NOT NULL,
  market_type TEXT NOT NULL,
  response_json TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  PRIMARY KEY (user_id, client_order_id)
);

CREATE INDEX IF NOT EXISTS idx_coindcx_order_idempotency_created
  ON coindcx_order_idempotency(created_at_ms);

CREATE INDEX IF NOT EXISTS idx_push_device_tokens_token
  ON push_device_tokens(push_token);

CREATE INDEX IF NOT EXISTS idx_user_daily_trading_usage_updated
  ON user_daily_trading_usage(updated_at_ms);

CREATE INDEX IF NOT EXISTS idx_user_security_state_updated
  ON user_security_state(updated_at_ms);

CREATE INDEX IF NOT EXISTS idx_ohlc_hot_buffer_oldest
  ON ohlc_hot_buffer(oldest_bar_ms);

CREATE INDEX IF NOT EXISTS idx_ohlc_hot_buffer_newest
  ON ohlc_hot_buffer(newest_bar_ms);

CREATE INDEX IF NOT EXISTS idx_sync_entities_user_type_updated
  ON sync_entities(user_id, entity_type, updated_at_ms);
