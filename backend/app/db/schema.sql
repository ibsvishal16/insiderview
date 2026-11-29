-- Insiderview Desktop Canonical SQLite Schema (Version 4)
-- Enforces WAL mode, foreign keys, composite Spot/Futures/Forex identity, strict OHLCV integrity,
-- isolated per-user accounts/sessions/workspace settings, and 60-day Footprint cluster storage.

CREATE TABLE IF NOT EXISTS application_metadata (
    key TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS instruments (
    id TEXT PRIMARY KEY NOT NULL,
    symbol TEXT NOT NULL,
    display_name TEXT NOT NULL,
    asset_category TEXT NOT NULL CHECK (asset_category IN ('FOREX', 'CRYPTO', 'STOCK', 'INDEX')),
    base_currency TEXT NOT NULL,
    quote_currency TEXT NOT NULL,
    data_provider TEXT NOT NULL,
    product_type TEXT NOT NULL DEFAULT 'SPOT' CHECK (product_type IN ('FOREX', 'SPOT', 'FUTURES', 'STOCK', 'INDEX')),
    provider_symbol TEXT NOT NULL DEFAULT '',
    provider_pair TEXT NOT NULL DEFAULT '',
    margin_currency TEXT,
    pip_size REAL NOT NULL CHECK (pip_size > 0),
    price_precision INTEGER NOT NULL CHECK (price_precision >= 0),
    quantity_precision INTEGER NOT NULL DEFAULT 4 CHECK (quantity_precision >= 0),
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    feed_status TEXT NOT NULL DEFAULT 'OFFLINE_CATALOG',
    last_discovered_at TEXT,
    provider_metadata_json TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (data_provider, product_type, symbol)
);

CREATE INDEX IF NOT EXISTS idx_instruments_category_product
    ON instruments (asset_category, data_provider, product_type, symbol);

CREATE TABLE IF NOT EXISTS candles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    instrument_id TEXT NOT NULL,
    symbol TEXT NOT NULL,
    provider TEXT NOT NULL DEFAULT 'COINDCX',
    product_type TEXT NOT NULL DEFAULT 'SPOT' CHECK (product_type IN ('FOREX', 'SPOT', 'FUTURES', 'STOCK', 'INDEX')),
    timeframe TEXT NOT NULL CHECK (length(timeframe) BETWEEN 2 AND 8),
    open_time_ms INTEGER NOT NULL CHECK (open_time_ms > 0),
    open REAL NOT NULL CHECK (open > 0),
    high REAL NOT NULL CHECK (high > 0 AND high >= open AND high >= close AND high >= low),
    low REAL NOT NULL CHECK (low > 0 AND low <= open AND low <= close AND low <= high),
    close REAL NOT NULL CHECK (close > 0),
    volume REAL NOT NULL CHECK (volume >= 0),
    is_complete INTEGER NOT NULL DEFAULT 1 CHECK (is_complete IN (0, 1)),
    source TEXT NOT NULL,
    ingested_at TEXT NOT NULL,
    FOREIGN KEY (instrument_id) REFERENCES instruments(id) ON DELETE RESTRICT,
    UNIQUE (instrument_id, timeframe, open_time_ms)
);

CREATE INDEX IF NOT EXISTS idx_candles_inst_tf_time
    ON candles (instrument_id, timeframe, open_time_ms DESC);

CREATE TABLE IF NOT EXISTS data_gaps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    instrument_id TEXT NOT NULL,
    symbol TEXT NOT NULL,
    timeframe TEXT NOT NULL,
    gap_start_ms INTEGER NOT NULL CHECK (gap_start_ms > 0),
    gap_end_ms INTEGER NOT NULL CHECK (gap_end_ms > gap_start_ms),
    detected_at TEXT NOT NULL,
    resolved INTEGER NOT NULL DEFAULT 0 CHECK (resolved IN (0, 1)),
    notes TEXT,
    FOREIGN KEY (instrument_id) REFERENCES instruments(id) ON DELETE CASCADE,
    UNIQUE (instrument_id, timeframe, gap_start_ms, gap_end_ms)
);

CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY NOT NULL,
    value_json TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'general',
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY NOT NULL,
    full_name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    terms_accepted_at TEXT NOT NULL,
    terms_version TEXT NOT NULL DEFAULT '1.0',
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_login_at TEXT,
    version INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS idx_users_email ON users (email);

CREATE TABLE IF NOT EXISTS user_sessions (
    id TEXT PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    remember_me INTEGER NOT NULL DEFAULT 0 CHECK (remember_me IN (0, 1)),
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    revoked_at TEXT,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_user_sessions_expires ON user_sessions (expires_at);

CREATE TABLE IF NOT EXISTS user_workspace_settings (
    user_id TEXT NOT NULL,
    setting_key TEXT NOT NULL,
    value_json TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'workspace',
    version INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL,
    sync_status TEXT NOT NULL DEFAULT 'LOCAL_ONLY',
    PRIMARY KEY (user_id, setting_key),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_user_workspace_updated
    ON user_workspace_settings (user_id, updated_at);

-- Footprint Cluster Storage (Schema v4 — 60-day rolling retention)
CREATE TABLE IF NOT EXISTS footprint_clusters (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    instrument_id TEXT NOT NULL,
    symbol TEXT NOT NULL,
    provider TEXT NOT NULL DEFAULT 'COINDCX',
    product_type TEXT NOT NULL CHECK (product_type IN ('FOREX', 'SPOT', 'FUTURES', 'STOCK', 'OPTIONS', 'INDEX')),
    timeframe TEXT NOT NULL CHECK (length(timeframe) BETWEEN 2 AND 8),
    candle_open_ms INTEGER NOT NULL CHECK (candle_open_ms > 0),
    price_level REAL NOT NULL CHECK (price_level > 0),
    tick_size REAL NOT NULL CHECK (tick_size > 0),
    bid_volume REAL NOT NULL DEFAULT 0 CHECK (bid_volume >= 0),
    ask_volume REAL NOT NULL DEFAULT 0 CHECK (ask_volume >= 0),
    unclassified_volume REAL NOT NULL DEFAULT 0 CHECK (unclassified_volume >= 0),
    delta REAL NOT NULL,
    total_volume REAL NOT NULL CHECK (total_volume >= 0),
    trade_count INTEGER NOT NULL DEFAULT 0 CHECK (trade_count >= 0),
    unclassified_trade_count INTEGER NOT NULL DEFAULT 0 CHECK (unclassified_trade_count >= 0),
    provenance TEXT NOT NULL,
    aggressor_classification TEXT NOT NULL DEFAULT 'EXCHANGE_MAKER_FLAG'
        CHECK (aggressor_classification IN ('EXCHANGE_MAKER_FLAG', 'PARTIAL_UNCLASSIFIED', 'UNAVAILABLE')),
    is_complete INTEGER NOT NULL DEFAULT 0 CHECK (is_complete IN (0, 1)),
    has_missing_data INTEGER NOT NULL DEFAULT 0 CHECK (has_missing_data IN (0, 1)),
    updated_at_ms INTEGER NOT NULL CHECK (updated_at_ms > 0),
    updated_at TEXT NOT NULL,
    FOREIGN KEY (instrument_id) REFERENCES instruments(id) ON DELETE RESTRICT,
    UNIQUE (instrument_id, timeframe, candle_open_ms, price_level)
);

CREATE INDEX IF NOT EXISTS idx_footprint_inst_tf_time
    ON footprint_clusters (instrument_id, timeframe, candle_open_ms DESC, price_level ASC);

CREATE INDEX IF NOT EXISTS idx_footprint_retention
    ON footprint_clusters (candle_open_ms ASC, instrument_id);

CREATE TABLE IF NOT EXISTS footprint_candle_status (
    instrument_id TEXT NOT NULL,
    symbol TEXT NOT NULL,
    provider TEXT NOT NULL DEFAULT 'COINDCX',
    product_type TEXT NOT NULL CHECK (product_type IN ('FOREX', 'SPOT', 'FUTURES', 'STOCK', 'OPTIONS', 'INDEX')),
    timeframe TEXT NOT NULL CHECK (length(timeframe) BETWEEN 2 AND 8),
    candle_open_ms INTEGER NOT NULL CHECK (candle_open_ms > 0),
    tick_size REAL NOT NULL CHECK (tick_size > 0),
    capture_start_ms INTEGER,
    last_trade_ms INTEGER,
    total_bid_volume REAL NOT NULL DEFAULT 0 CHECK (total_bid_volume >= 0),
    total_ask_volume REAL NOT NULL DEFAULT 0 CHECK (total_ask_volume >= 0),
    total_unclassified_volume REAL NOT NULL DEFAULT 0 CHECK (total_unclassified_volume >= 0),
    candle_delta REAL NOT NULL DEFAULT 0,
    total_volume REAL NOT NULL DEFAULT 0 CHECK (total_volume >= 0),
    trade_count INTEGER NOT NULL DEFAULT 0 CHECK (trade_count >= 0),
    unclassified_trade_count INTEGER NOT NULL DEFAULT 0 CHECK (unclassified_trade_count >= 0),
    provenance TEXT NOT NULL,
    aggressor_classification TEXT NOT NULL DEFAULT 'EXCHANGE_MAKER_FLAG'
        CHECK (aggressor_classification IN ('EXCHANGE_MAKER_FLAG', 'PARTIAL_UNCLASSIFIED', 'UNAVAILABLE')),
    completeness_status TEXT NOT NULL DEFAULT 'PARTIAL_LIVE_SESSION',
    is_complete INTEGER NOT NULL DEFAULT 0 CHECK (is_complete IN (0, 1)),
    has_missing_data INTEGER NOT NULL DEFAULT 0 CHECK (has_missing_data IN (0, 1)),
    updated_at_ms INTEGER NOT NULL CHECK (updated_at_ms > 0),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (instrument_id, timeframe, candle_open_ms),
    FOREIGN KEY (instrument_id) REFERENCES instruments(id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_footprint_status_retention
    ON footprint_candle_status (candle_open_ms ASC, instrument_id);

-- Historical Order Book Liquidity Heatmap Snapshots (Schema v5 — bounded rolling retention)
CREATE TABLE IF NOT EXISTS orderbook_heatmap_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    instrument_id TEXT NOT NULL,
    symbol TEXT NOT NULL,
    provider TEXT NOT NULL DEFAULT 'COINDCX',
    product_type TEXT NOT NULL CHECK (product_type IN ('FOREX', 'SPOT', 'FUTURES', 'STOCK', 'OPTIONS', 'INDEX')),
    timestamp_ms INTEGER NOT NULL CHECK (timestamp_ms > 0),
    tick_size REAL NOT NULL CHECK (tick_size > 0),
    best_bid REAL,
    best_ask REAL,
    midpoint REAL,
    sequence_vs INTEGER,
    bids_json TEXT NOT NULL DEFAULT '[]',
    asks_json TEXT NOT NULL DEFAULT '[]',
    provenance TEXT NOT NULL,
    completeness_status TEXT NOT NULL DEFAULT 'COMPLETE',
    has_missing_data INTEGER NOT NULL DEFAULT 0 CHECK (has_missing_data IN (0, 1)),
    gap_start_ms INTEGER,
    gap_end_ms INTEGER,
    created_at TEXT NOT NULL,
    FOREIGN KEY (instrument_id) REFERENCES instruments(id) ON DELETE RESTRICT,
    UNIQUE (instrument_id, timestamp_ms)
);

CREATE INDEX IF NOT EXISTS idx_heatmap_inst_time
    ON orderbook_heatmap_snapshots (instrument_id, timestamp_ms DESC);

CREATE INDEX IF NOT EXISTS idx_heatmap_retention
    ON orderbook_heatmap_snapshots (timestamp_ms ASC, instrument_id);

-- Phase 9.2 Large Order Detection & Candle Buy/Sell Trade Counts (Schema v6)
CREATE TABLE IF NOT EXISTS large_order_events (
    event_id TEXT PRIMARY KEY NOT NULL,
    instrument_id TEXT NOT NULL,
    symbol TEXT NOT NULL,
    provider TEXT NOT NULL DEFAULT 'COINDCX',
    product_type TEXT NOT NULL CHECK (product_type IN ('FOREX', 'SPOT', 'FUTURES', 'STOCK', 'OPTIONS', 'INDEX')),
    event_kind TEXT NOT NULL CHECK (event_kind IN ('FILLED', 'PENDING')),
    side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
    pending_action TEXT CHECK (pending_action IN ('APPEARED', 'INCREASED', 'REDUCED', 'DISAPPEARED', 'REPLENISHED')),
    price REAL NOT NULL CHECK (price > 0),
    quantity REAL NOT NULL CHECK (quantity >= 0),
    previous_quantity REAL,
    timestamp_ms INTEGER NOT NULL CHECK (timestamp_ms > 0),
    threshold_mode TEXT NOT NULL,
    threshold_value REAL NOT NULL,
    baseline_value REAL,
    relative_ratio REAL,
    event_source TEXT NOT NULL,
    provenance TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (instrument_id) REFERENCES instruments(id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_large_orders_inst_time
    ON large_order_events (instrument_id, timestamp_ms DESC);

CREATE INDEX IF NOT EXISTS idx_large_orders_retention
    ON large_order_events (timestamp_ms ASC, instrument_id);

CREATE TABLE IF NOT EXISTS candle_trade_counts (
    instrument_id TEXT NOT NULL,
    timeframe TEXT NOT NULL CHECK (length(timeframe) BETWEEN 2 AND 8),
    candle_open_ms INTEGER NOT NULL CHECK (candle_open_ms > 0),
    buy_trade_count INTEGER NOT NULL DEFAULT 0 CHECK (buy_trade_count >= 0),
    sell_trade_count INTEGER NOT NULL DEFAULT 0 CHECK (sell_trade_count >= 0),
    updated_at_ms INTEGER NOT NULL CHECK (updated_at_ms > 0),
    PRIMARY KEY (instrument_id, timeframe, candle_open_ms),
    FOREIGN KEY (instrument_id) REFERENCES instruments(id) ON DELETE RESTRICT
);

-- Phase 6 Declarative Scanner Configurations (ISTS-6.2)
CREATE TABLE IF NOT EXISTS scanner_configs (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    schema_version INTEGER NOT NULL DEFAULT 1 CHECK (schema_version = 1),
    provider TEXT NOT NULL CHECK (provider IN ('BINANCE', 'COINDCX', 'EXNESS')),
    product_type TEXT NOT NULL CHECK (product_type IN ('SPOT', 'FUTURES', 'FOREX')),
    instruments_json TEXT NOT NULL,
    conditions_json TEXT NOT NULL,
    evaluation_config_json TEXT NOT NULL DEFAULT '{}',
    enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
    auto_start INTEGER NOT NULL DEFAULT 0 CHECK (auto_start IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_scanner_configs_provider_product
    ON scanner_configs (provider, product_type);

-- Phase 6 Unified Alert Events & Lifecycle Delivery (ISTS-6.4)
CREATE TABLE IF NOT EXISTS alert_events (
    id TEXT PRIMARY KEY NOT NULL,
    source_event_id TEXT NOT NULL,
    source_type TEXT NOT NULL,
    scanner_id TEXT,
    instrument_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    product_type TEXT NOT NULL,
    symbol TEXT NOT NULL,
    timestamp_ms INTEGER NOT NULL CHECK (timestamp_ms > 0),
    ingested_at_ms INTEGER NOT NULL CHECK (ingested_at_ms > 0),
    category TEXT NOT NULL,
    lifecycle_state TEXT NOT NULL,
    severity TEXT NOT NULL,
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    trigger_price REAL,
    threshold_value REAL,
    executed_quantity REAL,
    quote_notional REAL,
    aggressor_side TEXT,
    wall_side TEXT,
    wall_price REAL,
    wall_action TEXT,
    depth_ratio REAL,
    data_quality_state TEXT NOT NULL DEFAULT 'HEALTHY',
    provenance TEXT NOT NULL,
    chart_context_json TEXT NOT NULL DEFAULT '{}',
    fingerprint TEXT NOT NULL,
    suppression_count INTEGER NOT NULL DEFAULT 0,
    delivered_at_ms INTEGER,
    acknowledged_at_ms INTEGER,
    dismissed_at_ms INTEGER,
    created_at TEXT NOT NULL,
    FOREIGN KEY (instrument_id) REFERENCES instruments(id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_alert_events_inst_time
    ON alert_events (instrument_id, timestamp_ms DESC);

CREATE INDEX IF NOT EXISTS idx_alert_events_state_time
    ON alert_events (lifecycle_state, timestamp_ms DESC);

CREATE INDEX IF NOT EXISTS idx_alert_events_fingerprint
    ON alert_events (fingerprint);
