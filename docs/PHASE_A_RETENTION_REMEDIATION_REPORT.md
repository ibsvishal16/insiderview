# INSIDERVIEW — PHASE A RETENTION REMEDIATION REPORT

**Workspace:** `E:\Insiderview-Desktop`  
**Overall Project Baseline:** **46% — FROZEN**

---

## 1. Summary of Retention Policy Changes Applied

| Data Class | Previous Behavior | Remediated Behavior | Modified Location |
|---|---|---|---|
| **OHLCV Candles (`candles`)** | Default `candle_retention_days = 90`; automatically pruned `10s` after boot by `_footprint_retention_loop` | **Lifetime retention (`None` default)**; automatic candle pruning removed completely from `_footprint_retention_loop`. `prune_candle_retention()` kept strictly for explicit manual storage management | [`backend/app/config/__init__.py#L30-L32`](file:///E:/Insiderview-Desktop/backend/app/config/__init__.py#L30-L32), [`backend/app/server.py#L60-L89`](file:///E:/Insiderview-Desktop/backend/app/server.py#L60-L89) |
| **Large Trades (`event_kind = 'FILLED'` in `large_order_events`)** | Pruned after **`24 hours`** (`LARGE_ORDER_RETENTION_HOURS = 24`) | Rolling **30-day retention** (`LARGE_TRADE_RETENTION_DAYS = 30`, `720 hours`) when `prune_expired_large_order_events()` runs | [`backend/app/db/__init__.py#L78-L80`](file:///E:/Insiderview-Desktop/backend/app/db/__init__.py#L78-L80), [`#L4365-L4426`](file:///E:/Insiderview-Desktop/backend/app/db/__init__.py#L4365-L4426) |
| **Exness Forex Large Trades** | Rejected at `BigExecutedOrderEngine`, no DB insertion filter | Explicitly excluded inside `DatabaseManager.insert_large_order_events()` (`provider in ('EXNESS', 'EXNESS_API') or product_type == 'FOREX'`) — strictly **live-only, zero SQLite archive** | [`backend/app/db/__init__.py#L4250-L4295`](file:///E:/Insiderview-Desktop/backend/app/db/__init__.py#L4250-L4295) |
| **Pending Liquidity Walls (`event_kind = 'PENDING'`)** | 24h rolling retention (`LARGE_ORDER_RETENTION_HOURS = 24`) | Preserved at `24h` rolling retention cleanly separated from `FILLED` Large Trades | [`backend/app/db/__init__.py#L4365-L4426`](file:///E:/Insiderview-Desktop/backend/app/db/__init__.py#L4365-L4426) |
| **Footprint Clusters & Normal Trades** | `60d` footprint rolling retention; `TimeSalesStore` in-memory RAM ring buffer only | Preserved `60d` footprint retention (`prune_footprint_retention`) independent from OHLCV candles; zero DB archival of normal trades | [`backend/app/db/__init__.py#L3941`](file:///E:/Insiderview-Desktop/backend/app/db/__init__.py#L3941), [`orderbook_engine.py#L1449`](file:///E:/Insiderview-Desktop/backend/app/market_data/orderbook_engine.py#L1449) |
| **Historical Data Gaps** | Non-fabricated | Unchanged — zero synthetic gap creation or candle deletion | Confirmed |

---

## 2. Cloned Production Database Beyond-10s Verification

Executed against a `sqlite3.backup()` clone of live `market.sqlite3` inside an isolated `%TEMP%\iv_phase_a_final_*` sandbox using rebuilt [`Insiderview Desktop.exe`](file:///E:/Insiderview-Desktop/release/win-unpacked/Insiderview%20Desktop.exe) held running `16` full seconds past `CONNECTED` (`uptimeSeconds: 48.14` + `16s`):

| Metric | BEFORE Launch | AFTER Launch (`>10s` retention window) | Delta / Verdict |
|---|---:|---:|---|
| **Total OHLCV Candles** | **`2,825,363`** | **`2,825,363`** | **`0` deleted (`PASS`)** |
| **Candles Older Than `90` Days** | **`86`** | **`86`** | **`0` deleted (`PASS`)** |
| **Oldest Candle (`minOpenTimeMs`)** | `1788332400000` (`2026-09-02T07:00:00+00:00`) | `1788332400000` (`2026-09-02T07:00:00+00:00`) | **Exact match (`PASS`)** |
| **Newest Candle (`maxOpenTimeMs`)** | `1796108700000` (`2026-12-01T07:05:00+00:00`) | `1796108700000` (`2026-12-01T07:05:00+00:00`) | **Exact match (`PASS`)** |
| **Production DB (`%APPDATA%\InsiderviewDesktop`)** | Untouched by sandbox | Untouched by sandbox | **PASS** |
