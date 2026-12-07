# INSIDERVIEW — PHASE A RETENTION ROOT CAUSE AUDIT

**Audit Scope:** Full SQLite deletion, retention loop, configuration defaults, Large Trades archival, and startup migration inventory  
**Overall Project Baseline:** **46% — FROZEN**

---

## 1. Root Cause of the `-141` Historical Candle Deletion (`Sandbox 2` Finding)

During packaged EXE verification on a cloned production database (`2,825,694 -> 2,825,553` candles, `-141` rows), tracing every deletion path identified the exact root cause:

1. [`backend/app/config/__init__.py#L31`](file:///E:/Insiderview-Desktop/backend/app/config/__init__.py#L31) defaulted `BackendSettings.candle_retention_days` to `90`.
2. [`backend/app/server.py#L151-L157`](file:///E:/Insiderview-Desktop/backend/app/server.py#L151-L157) started [`_footprint_retention_loop`](file:///E:/Insiderview-Desktop/backend/app/server.py#L60-L88) with `initial_delay_sec=10.0`.
3. `10` seconds after backend startup, `_footprint_retention_loop` invoked `("candles", lambda: db_manager.prune_candle_retention(retention_days=candle_retention_days))`, executing `DELETE FROM candles WHERE open_time_ms < cutoff_ms;` (`cutoff_ms = now - 90d`) and deleting `141` valid OHLCV candles older than 90 days.
4. This mistakenly conflated rolling derived orderflow storage (`footprint_clusters` 60d, `orderbook_heatmap_snapshots` 24h) with canonical OHLCV `candles`, which require **lifetime retention**.

---

## 2. Full Inventory of SQL `DELETE`, Pruning & Migration Paths

| Location | SQL / Operation | Classification & Audit Finding | Action Taken |
|---|---|---|---|
| [`server.py#L72`](file:///E:/Insiderview-Desktop/backend/app/server.py#L72), [`db/__init__.py#L4011`](file:///E:/Insiderview-Desktop/backend/app/db/__init__.py#L4011) | `prune_candle_retention()` called automatically `10s` after boot | **ROOT CAUSE DEFECT:** Auto-deleted historical OHLCV `candles` older than 90d | **Removed automatic call** from `_footprint_retention_loop`; defaulted `candle_retention_days = None` (lifetime; `prune_candle_retention()` retained strictly for explicit storage management) |
| [`db/__init__.py#L743,3941`](file:///E:/Insiderview-Desktop/backend/app/db/__init__.py#L3941) | `prune_footprint_retention()` (`DELETE FROM footprint_clusters / footprint_candle_status` >60d) | **Intended Policy (`60d` Footprint):** Never touches `candles` | **Preserved** (`60d` footprint rolling retention) |
| [`db/__init__.py#L4196`](file:///E:/Insiderview-Desktop/backend/app/db/__init__.py#L4196) | `prune_expired_heatmap_snapshots()` (`24h`) | **Intended Policy (`24h` Heatmap):** Never touches `candles` | **Preserved** |
| [`db/__init__.py#L78,4355`](file:///E:/Insiderview-Desktop/backend/app/db/__init__.py#L4355) | `prune_expired_large_order_events()` (`DELETE FROM large_order_events`) | **POLICY GAP:** Pruned ALL `large_order_events` (including `event_kind = 'FILLED'` Large Trades) after **24 hours** (`LARGE_ORDER_RETENTION_HOURS = 24`) instead of rolling **30 days** for Large Trades, and lacked a DB-layer filter excluding Exness Forex | **Remediated:** `FILLED` Large Trades now retain rolling **30 days** (`LARGE_TRADE_RETENTION_DAYS = 30`); `PENDING` resting walls retain `24h`; `insert_large_order_events()` excludes Exness Forex (live-only, zero SQLite archival) |
| [`db/__init__.py#L4872`](file:///E:/Insiderview-Desktop/backend/app/db/__init__.py#L4872) | `prune_expired_alerts()` (`72h`) | Alert notifications retention (`72h`); never touches `candles` | **Preserved** |
| [`db/__init__.py#L680`](file:///E:/Insiderview-Desktop/backend/app/db/__init__.py#L680) | Startup `DELETE FROM candles WHERE instrument_id LIKE 'FYERS:%' AND source='fyers_rest' AND timeframe NOT IN (...)` | Legacy corrupted non-native FYERS `fyers_rest` cleanup only (`1m..1M` excluded) | Audited safe for valid historical candles |
| [`db/__init__.py#L1874,1904`](file:///E:/Insiderview-Desktop/backend/app/db/__init__.py#L1874) | `sync_binance_catalog()` legacy `%USDT -> %USD` dedup | Migrates `%USDT` via `UPDATE OR IGNORE` before deleting leftover duplicate keys | Audited safe; does not run on `USD` records |
| [`orderbook_engine.py#L1449`](file:///E:/Insiderview-Desktop/backend/app/market_data/orderbook_engine.py#L1449) | `TimeSalesStore` (normal trades) | Strictly bounded RAM ring buffer (`max_trades_per_instrument=300`), **never** archived to SQLite | Verified **0** normal trade DB archival tables exist |
| `schema.sql` / `db/__init__.py` migrations | Schema v6 & `'OPTIONS'` CHECK upgrade | Non-destructive table rebuilds copying all existing rows (`INSERT INTO ... SELECT * FROM ...`) | Verified `0` deleted candles on `1.54 GiB` DB clone |
