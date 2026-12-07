# Phase 2 — Wave 1: Independent Acceptance Audit

**Audit Type:** Read-Only Independent Source, Git Diff, and Test Verification Audit  
**Baseline Reviewed Against:** `a1e82d41ea84399ccb09adf9c37b2d1329b2dd5a` (`122 files changed, 2670 insertions(+), 6000 deletions(-)` across tracked Wave 1 diffs + working-tree deliverables)  
**Reports Audited:**
- `docs/PHASE_2_WAVE_1_SCOPE_VERIFICATION.md`
- `docs/PHASE_2_WAVE_1_FINAL_REPAIR_REPORT.md`
- `docs/PHASE_2_WAVE_1_FINAL_TEST_REPORT.md`
- `docs/PHASE_2_WAVE_1_REMAINING_DEFECTS.md`

---

## Executive Audit Summary

| Mandatory Audit Item | Status | Highest Severity | Key Finding |
| :--- | :--- | :--- | :--- |
| 1. WebSocket Queue Overflow | **DEFECT** | **HIGH** | Unconditional FIFO oldest-frame eviction can silently drop `ALERT_TRIGGERED`, `stream_incident`, `candles_reconciled`, and `live_trade_update`; zero client `seq` gap detection or server drop notice; no candle/quote coalescing. |
| 2. SQLite Concurrency | **DEFECT** | **HIGH** | Only 7 read methods gained `async with self._db_lock:`; 14+ shared-connection read methods (`get_footprint_candles`, `query_heatmap_snapshots`, `query_large_order_events`, `query_alert_events`, `get_setting`, auth/scanner queries) still execute unlocked on the single `aiosqlite` connection. |
| 3. Exness Lifecycle | **PARTIAL** | **MEDIUM** | `PytestUnraisableExceptionWarning` reproduced deterministically (`2.52s` in `test_phase4_1_exness.py`): test skips `provider.stop()`, leaving `_overflow_consumer_loop` suspended on `asyncio.wait_for(_overflow_queue.get(), timeout=0.1)` past loop teardown. Normal `server.py` / `TestClient` lifespan awaits `stop()`, but `0.35s` / `1.2s` shutdown timeouts risk abandoning slow callbacks. |
| 4. Binance Daily Footprint (`limit=30`) | **DEFECT** | **MEDIUM** | Raising `1D` `safe_limit` to `30` requires `43,200` `1m` bars (`44` REST chunks), but `fetch_binance_klines_range(..., max_bars=35_000)` silently truncates at `~24.3` days (`~8,200` `1m` bars omitted on cold cache). |
| 5. Provider Capability Matrix | **PARTIAL** | **MEDIUM** | `/api/v1/providers/status` emits only `{"SPOT", "FOREX"}`; NSE Futures and Deribit Futures/Options are absent from `capabilityMatrix` and Scanner `PROVIDER_CAPABILITY_REGISTRY` (`src/` does not read `capabilityMatrix`). Deribit Options is implemented; Deribit Futures has no backend adapter/stream. |
| 6. Exchange Scope (`SCOPE-001/002/003`) | **PARTIAL** | **LOW** | CoinDCX, Delta Exchange, and Binance Futures cannot be activated and legacy DB records are preserved (`is_active=0`). Live feeds are `NOT VERIFIED` offline; Deribit Futures has no backend runtime; minor stale text/enum (`UserManualModal.tsx:389`, `ExchangeSpecEngine.ts:17,369`). |
| 7. Verification Suite Re-Run | **PASS** *(Offline)* | — | `typecheck` (`0`), `vitest` (`101/101` files, `883/883`), `pytest` (`783/783`, `3` warnings), targeted suites (`53/53`, `3` warnings). Live external feeds: `NOT VERIFIED`. |

---

## Detailed Audit Findings by Mandatory Item

### 1. WebSocket Queue Overflow — Status: `DEFECT` (Severity: `HIGH`)

- **Inspected Files:** `backend/app/ws/__init__.py` (`L16-331`), `backend/app/market_data/__init__.py` (`L349-4013`), `backend/app/scanner/alert_engine.py` (`L154-162`), `electron/backend-supervisor.ts` (`L1920-1954`), `electron/preload.ts` (`L273-305`), `src/components/chart/CandlestickChartWorkspace.tsx` (`L1524-1590`).
- **Observed Broadcast Event Types (11 types):**
  - *Critical / State-Changing / Discrete:* `"ALERT_TRIGGERED"` (`alert_engine.py:156`), `"stream_incident"`, `"stream_overflow_incident"`, `"stream_status_changed"`, `"candles_reconciled"`, `"live_trade_update"`, `"live_footprint_update"`, `"live_heatmap_update"`.
  - *Coalescable Latest-State:* `"live_orderbook_update"` (throttled upstream by `_schedule_orderbook_broadcast` at `market_data/__init__.py:3735-3765`), `"live_candle_update"`, `"live_quote_update"`.
- **Audit Results:**
  1. **Critical Event & Trade Eviction (`DEFECT` — `HIGH`):** `WebSocketConnectionManager.broadcast()` (`ws/__init__.py:151-190`) enqueues every `event_type` into a single `asyncio.Queue(maxsize=256)`. On `q.full()`, `q.get_nowait()` unconditionally evicts the **oldest** queued frame regardless of criticality (`L175-183`). A burst of `live_quote_update` or `live_candle_update` can evict `"ALERT_TRIGGERED"`, `"stream_incident"`, `"stream_overflow_incident"`, `"candles_reconciled"`, or `"live_trade_update"`. Moreover, `AlertEngine._emit_alert` (`alert_engine.py:156-158`) marks `event.lifecycle_state = AlertLifecycleState.DELIVERED` immediately when `broadcast()` returns (`put_nowait()`), before `_client_writer_loop` delivers it and without visibility into later eviction.
  2. **Sequence Gaps & Client Notification (`DEFECT` — `MEDIUM`):** `broadcast()` assigns monotonic global `seq = self.next_sequence()` (`ws/__init__.py:157`). When a slow client's queue evicts frames, the server increments `_dropped_messages_total` and `_client_drop_counts[cid]` passively for polling (`get_metrics()`), but **never emits a drop/resync notice to the affected client**. On the client side, `electron/backend-supervisor.ts:1924-1943` forwards `seq` without checking continuity; dropped `seq` gaps go completely undetected.
  3. **Candle/Quote Coalescing (`DEFECT` — `MEDIUM`):** Only `live_orderbook_update` is throttled/coalesced upstream (`_schedule_orderbook_broadcast`). Neither `WebSocketConnectionManager` nor `MarketDataService` coalesces queued `live_candle_update` (by `(instrumentId, timeframe)`) or `live_quote_update` (by `instrumentId`), causing stale intermediate frames to occupy the 256-slot FIFO queue.
  4. **Slow-Client Isolation & Cleanup (`PASS` with `LOW` concurrency note):** Bounded per-client queues and `_client_writer_loop` (`send_timeout_sec=2.0`) prevent slow consumers from stalling ingestion or fast clients (`test_phase3_2_websocket.py`), and `disconnect()` / `close_all()` cleanly cancel writer tasks and close sockets. However, `websocket_endpoint()` (`ws/__init__.py:233-331`) sends `connection_ready`, `pong`, `subscription_ack`, `unsubscription_ack`, and `error` directly via `await websocket.send_json(...)` on the same socket that `_client_writer_loop` writes via `websocket.send_text(...)`, without routing control frames through the writer queue or per-socket lock (`LOW`).

---

### 2. SQLite Concurrency — Status: `DEFECT` (Severity: `HIGH`)

- **Inspected File:** `backend/app/db/__init__.py` (full AST audit of every `DatabaseManager` method touching `self.connection`/`self._conn` or `self._db_lock`).
- **Lock Coverage Findings:**
  - **Protected Writes (`PASS`):** All mutating write paths (`insert_candle`, `insert_candles_batch`, `upsert_footprint_batch`, `prune_footprint_retention`, `prune_candle_retention`, `insert_heatmap_snapshots`, `prune_expired_heatmap_snapshots`, `insert_large_order_events`, `upsert_candle_trade_counts`, `touch_user_session`, `revoke_session_by_token_hash`, scanner/alert writes) route through `execute_write_with_retry()` (`db/__init__.py:373-443`), which acquires `async with self._db_lock:`.
  - **Protected Reads Added in Wave 1 (`7` methods):** `get_instrument_by_id_or_symbol`, `list_instruments`, `get_candles`, `has_candles_before`, `get_data_gaps`, `get_candle_count`, and `get_gap_count` wrap `self.connection.execute(...)` inside `async with self._db_lock:`.
  - **Unlocked Shared-Connection Reads Still Remaining (`DEFECT` — `HIGH`):** Because `DatabaseManager` uses a **single** shared `aiosqlite.Connection` (`self.connection`), any unlocked async query running concurrently with an active write transaction inside `_db_lock` shares connection state and risks interleaved cursors / SQLite transaction errors. AST inspection confirms **14+ async read methods still execute `self.connection.execute(...)` without `self._db_lock`**:
    - `get_footprint_candles` (`L3294`, multiple sequential `SELECT`s!)
    - `get_footprint_availability` (`L3465`)
    - `query_heatmap_snapshots` (`L3684`, two sequential queries)
    - `query_large_order_events` (`L3876`)
    - `query_candle_trade_counts` (`L4003`)
    - `get_setting` (`L2671`)
    - `get_user_by_email` (`L2813`), `get_user_by_id` (`L2827`)
    - `get_scanner_config` (`L4086`), `list_scanner_configs` (`L4122`)
    - `get_alert_event` (`L4324`), `query_alert_events` (`L4344`), `get_alert_stats` (`L4393`), `prune_expired_alerts` (`L4432`)
    - Plus initialization/metadata inspection helpers (`get_pragma_values`, `get_journal_mode`, `get_foreign_keys_enabled`, `get_schema_version`, `get_tables`, `get_instrument_count`, `get_catalog_counts_by_product`).
- **Deadlock / Head-of-Line Contention & Historical Read Impact (`PARTIAL` — `MEDIUM` / Performance `NOT VERIFIED`):**
  - No lock-inversion deadlock was found in the Wave 1 read wrappers: `_resolve_candle_identity()` (`L2518`) calls `get_instrument_by_id_or_symbol()` *before* `get_candles` acquires `self._db_lock` (`L2531`), avoiding self-reentrant lock deadlock (Python `asyncio.Lock` is non-reentrant).
  - However, sharing one global `self._db_lock` across both writes and locked historical reads (`get_candles(limit=...)`) means large historical reads serialize directly against live ingestion writes (`insert_candle`, `insert_candles_batch`, `upsert_footprint_batch`) and can delay live persistence. Latency impact was **not benchmarked** during this read-only audit (`NOT VERIFIED`).

---

### 3. Exness Lifecycle — Status: `PARTIAL` (Severity: `MEDIUM`)

- **Reproduced Deterministically:** Running `backend\.venv\Scripts\pytest.exe backend/tests/test_phase4_1_exness.py -v --tb=short` reproduces `PytestUnraisableExceptionWarning` (`7 passed, 3 warnings in 2.52s`), attributed during GC inside `test_market_service_and_fastapi_routing_preserve_coindcx_isolation` (and also observed under `test_exness_config_endpoints_and_persistence` in full suite runs).
- **Exact Root Cause (`test_phase4_1_exness.py:247-271` + `exness/live.py:1596-1617`):**
  1. `test_exness_discovery_historical_candles_and_live_quote_isolation` calls `await provider.live_market_data.subscribe(...)` (`L247`), which triggers `_ensure_ws_running()` -> `_ensure_consumer_running()` -> `self._overflow_task = asyncio.create_task(self._overflow_consumer_loop())` (`exness/live.py:1648`).
  2. That test exits without calling `await provider.stop()` or `await provider.live_market_data.stop()`.
  3. `pytest-asyncio` closes the per-test event loop while `_overflow_consumer_loop` is suspended at `await asyncio.wait_for(self._overflow_queue.get(), timeout=0.1)` (`L1601`).
  4. When Python GC later collects the coroutine, `GeneratorExit` is injected into `asyncio/queues.py:158`, causing `asyncio.wait_for` (`tasks.py:520 -> queues.py:160`) to invoke `getter.cancel()` -> `loop.call_soon()` on the already-closed loop -> `RuntimeError: Event loop is closed`.
- **Production Application & `TestClient` Shutdown (`PASS` under normal fast teardown, `MEDIUM` timeout caveat):**
  - Under `server.py:179` (`TestClient` lifespan & production backend exit), `market_service.stop_live_streams()` (`market_data/__init__.py:1019`) calls `exness_provider.stop()` -> `ExnessLiveMarketData.stop()` (`exness/live.py:1975-2004`), which sets `self._is_running = False`, cancels `(self._ws_task, self._consumer_task, self._overflow_task, self._watchdog_task)`, and awaits completion while the event loop is open (direct `TestClient` probe completed with `0` warnings).
  - Risk caveat (`MEDIUM`): `exness/live.py:2001` caps task join at `timeout=0.35`, `stop_live_streams()` at `1.2s`, and `server.py:182` at `1.5s`. If an `on_overflow_callback` or coroutine hangs past `0.35s`, `stop()` returns with unawaited tasks before loop closure.

---

### 4. Binance Daily Footprint (`limit=30`) — Status: `DEFECT` (Severity: `MEDIUM`)

- **Inspected Files:** `backend/app/market_data/__init__.py` (`L4172-4467`), `backend/app/market_data/binance/client.py` (`L498-588`).
- **Audit Findings:**
  1. **Silent 1m Backfill Truncation (`DEFECT` — `MEDIUM`):** `get_inner_footprint_data()` raises `1D` `safe_limit` from `5` to `min(30, safe_limit)` (`L4188-4189`). On a cold cache, `30` full daily buckets require `30 × 1,440 = 43,200` `1m` bars (`needed_1m` at `L4253` computes `~43,264`). However, `fetch_binance_klines_range()` at `L4341` hard-codes `max_bars=35_000` (and Exness at `L4310` hard-codes `35,000`). In `client.py:543` (`while cur_t <= end_time_ms and len(chunk_windows) * 1000 < max_bars`), only `35` chunks (`35,000` `1m` bars ≈ `24.3` days) are queried, **silently omitting the oldest ~5.7 days (`~8,200` minutes)** when backfilling a cold 30-day request! Note `test_binance_daily_inner_footprint_15_candles` only tests `15` days (`21,600` bars < `35,000`) with mocked REST transport, so this 30-day truncation was not caught by tests.
  2. **Provider Constraint / Requests / Latency / Memory:**
     - Up to `35` REST requests (`limit=1000`, endpoint `/api/v3/klines` weight `2` per call = `70` request weight for 35k bars, `88` weight if raised to 44k — well within Binance Spot 6,000 weight/min limit).
     - `fetch_binance_klines_range` limits concurrency (`max_concurrency=2`) and adds `await asyncio.sleep(0.08)` per chunk when `>3` chunks (`client.py:553, 570`), plus `_pace_binance_rest_if_heavy("SPOT")`; live network wall-clock latency is `NOT VERIFIED` offline.
     - Memory & SQLite lock contention: materializing `35,000–43,200` `CandleInput` Pydantic models (`L4347-4360`) and calling `await db.insert_candles_batch(inputs)` holds `self._db_lock` across a 35k-row WAL write, followed by synchronous CPU aggregation in `build_inner_footprint_from_1m_candles()`.
  3. **Binance Futures Rejection (`PASS`):** `L4175-4181` explicitly raises `ValueError` for `(provider == "BINANCE" and product_type != "SPOT")`, reinforced by `client.py:_ensure_binance_rest_allowed("FUTURES")`. Minor dead branch remains at `L4328` (`product_type in ("SPOT", "FUTURES")`).

---

### 5. Provider Capability Matrix — Status: `PARTIAL` (Severity: `MEDIUM`)

- **Inspected Files:** `backend/app/api/__init__.py` (`L239-269`, `L1232-1269`), `backend/app/market_data/aggregator.py` (`L71-115`), `backend/app/scanner/models.py` (`L349-368`), `backend/app/market_data/fyers/catalog.py`, `backend/app/market_data/options/` (`engine.py`, `mapper.py`, `adapters/deribit.py`, `adapters/nse.py`), `electron/ipc-handlers.ts` (`L203`), `src/`.
- **Findings:**
  1. **`/api/v1/providers/status` Schema Gap (`PARTIAL` — `MEDIUM`):** Wave 1 removed `"FUTURES"` from `capabilityMatrix` (`api/__init__.py:251-268`), leaving only `{"SPOT": ..., "FOREX": ...}`. While removing Binance Futures was intentional, this also stripped any `"FUTURES"` capability entry needed for **NSE Futures (`FYERS:FUTURES:*`)** and **Deribit Futures**, and neither `NSE`/`FYERS` nor `DERIBIT` Options/Futures has an entry in `capabilityMatrix` or in Scanner `PROVIDER_CAPABILITY_REGISTRY` (`EXNESS`/`FOREX` and `BINANCE`/`SPOT` only).
  2. **Frontend Consumers:** `git grep` across `src/` shows **zero production UI/store consumers** read `capabilityMatrix` from `/api/v1/providers/status`; `electron/ipc-handlers.ts:203` only forwards the endpoint payload cleanly.
  3. **NSE F&O & Deribit Representation:**
     - **NSE F&O (`FYERS`):** `build_fyers_catalog()` yields `4,387` instruments (`3,586` `STOCK`, `669` `FUTURES`, `132` `INDEX`), complemented by `/api/v1/fyers/options/search`, `/api/v1/options/underlyings`, and `NseOptionsAdapter`.
     - **Deribit (`DERIBIT`):** **Deribit Options** are actively supported via `DeribitOptionsAdapter`, `/api/v1/options/underlyings`, and `/api/v1/options/chain`. **Deribit Futures** have **no active backend market-data adapter, discovery catalog, WebSocket stream, or REST candle loader** anywhere in `backend/app/` (`PARTIAL`). Note `options/engine.py:479` still retains `"BINANCE": deribit_underlyings` to map Binance Spot crypto symbols to `DeribitOptionsAdapter` in the Option Chain modal.

---

### 6. Final Exchange Scope & Legacy Preservation — Status: `PASS` (Deactivation/Preservation) / `PARTIAL` (Deribit Futures & Residual Cleanup) (Severity: `LOW`)

- **CoinDCX (`COINDCX`), Delta Exchange (`DELTA`, `DELTA_INDIA`), and Binance Futures (`BINANCE:FUTURES`) Removal (`PASS`):**
  - Repository-wide `git grep` across `backend/app/`, `src/` (non-test), and `electron/` confirms zero active adapters, Engine.IO/Socket.IO endpoints, credentials, startup workers, or UI exchange selectors. Retained strings in runtime code are defensive guards/migrations/deactivation SQL or comments, plus minor non-blocking cleanup candidates (`src/components/help/UserManualModal.tsx:389` text `"Binance Spot/Futures"`, `src/services/trading/ExchangeSpecEngine.ts:17,369` `'BINANCE_FUTURES'` type/tag, `backend/app/market_data/__init__.py:4328` unreachable `"FUTURES"` tuple check).
- **Non-Destructive Database Retention (`PASS`):** `DatabaseManager.initialize()` (`db/__init__.py:631-643`) sets `is_active = 0` on `COINDCX`, `DELTA`, `DELTA_INDIA`, and `BINANCE:FUTURES` rows in `instruments` and excludes them from active queries without deleting historical rows in `candles`, `footprint_candles`, `orderbook_heatmap_snapshots`, or `data_gaps` (verified by `test_scope_001_coindcx_removal.py` and `test_scope_002_and_003_removal.py`).
- **Preserved Scope (`PARTIAL` offline / Live `NOT VERIFIED`):**
  - Verified in catalog/offline tests: `EXNESS_API` (`20` seeded Forex pairs), `BINANCE` (`23` Spot pairs), `FYERS` (`4,387` NSE Stock/Futures/Index seeds + Fyers options search/chain), and `DERIBIT` (`DeribitOptionsAdapter` options chain). **Deribit Futures** market data is not implemented in `backend/app/`, and **live upstream connectivity** for all active venues is `NOT VERIFIED` in this offline audit.

---

## Report Consistency Check

The four audited Wave 1 reports (`SCOPE_VERIFICATION`, `FINAL_REPAIR_REPORT`, `FINAL_TEST_REPORT`, `REMAINING_DEFECTS`) accurately reflect the **changes applied** and the **passing test outputs**, except they **overstate completeness** in three respects identified by this independent audit:
1. They treat `backend/app/ws/__init__.py` bounded queues as complete without noting silent FIFO eviction of critical events (`ALERT_TRIGGERED`, incidents, trades) or missing client `seq`/overflow detection.
2. They treat SQLite WAL concurrency as resolved across shared connections by locking 7 read methods while leaving 14+ shared-connection read methods (`get_footprint_candles`, `query_heatmap_snapshots`, `query_alert_events`, auth/settings/scanner reads) unlocked on `self.connection`.
3. They state no blocking Wave 1 failures remain after raising Binance `1D` footprint limit to `30`, missing that `max_bars=35_000` silently truncates `30`-day cold backfills (`43,200` minutes required) and omitting the lack of a Deribit Futures backend feed.
