-- Migration 0010: Server-side 30-day Cloud Tick Archive (Whale Prints + Footprint Bars)
-- Packed 1-row-per-(instrument, day_bucket) design keeps D1 free-tier reads/writes minimal
-- (reading 30 days = at most 30 rows in 1 indexed SQL query) with automated 30-day TTL purge.

CREATE TABLE IF NOT EXISTS cloud_whale_archive (
  archive_key TEXT PRIMARY KEY,
  instrument_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  provider TEXT NOT NULL,
  day_bucket TEXT NOT NULL,
  events_json TEXT NOT NULL,
  event_count INTEGER NOT NULL DEFAULT 0,
  oldest_ts_ms INTEGER NOT NULL,
  newest_ts_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  expires_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cloud_whale_archive_inst_ts
  ON cloud_whale_archive (instrument_id, newest_ts_ms);

CREATE INDEX IF NOT EXISTS idx_cloud_whale_archive_expires
  ON cloud_whale_archive (expires_at_ms);

CREATE TABLE IF NOT EXISTS cloud_footprint_archive (
  archive_key TEXT PRIMARY KEY,
  instrument_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  provider TEXT NOT NULL,
  timeframe TEXT NOT NULL,
  day_bucket TEXT NOT NULL,
  tick_size REAL NOT NULL DEFAULT 0.01,
  bars_json TEXT NOT NULL,
  bar_count INTEGER NOT NULL DEFAULT 0,
  oldest_bar_ms INTEGER NOT NULL,
  newest_bar_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  expires_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cloud_fp_archive_inst_tf_ts
  ON cloud_footprint_archive (instrument_id, timeframe, newest_bar_ms);

CREATE INDEX IF NOT EXISTS idx_cloud_fp_archive_expires
  ON cloud_footprint_archive (expires_at_ms);
