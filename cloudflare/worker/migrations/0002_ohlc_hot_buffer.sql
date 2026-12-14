-- Insiderview Cloud Sync D1 Schema (Migration 0002)
-- Rolling 48-Hour (2-Day) Hot OHLC Buffer — 1 compact tuple row per (provider, symbol, timeframe).
-- Free-Tier Safe: 1 D1 row read/write per series (up to 2,880x fewer D1 ops than row-per-candle),
-- strictly trimmed to 48h retention and auto-purged once archived locally by Desktop DuckDB.

CREATE TABLE IF NOT EXISTS ohlc_hot_buffer (
  buffer_key TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  symbol TEXT NOT NULL,
  timeframe TEXT NOT NULL,
  candles_json TEXT NOT NULL,
  bar_count INTEGER NOT NULL DEFAULT 0,
  oldest_bar_ms INTEGER NOT NULL DEFAULT 0,
  newest_bar_ms INTEGER NOT NULL DEFAULT 0,
  updated_at_ms INTEGER NOT NULL,
  expires_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ohlc_hot_buffer_expires
  ON ohlc_hot_buffer(expires_at_ms);

CREATE INDEX IF NOT EXISTS idx_ohlc_hot_buffer_updated
  ON ohlc_hot_buffer(updated_at_ms);
