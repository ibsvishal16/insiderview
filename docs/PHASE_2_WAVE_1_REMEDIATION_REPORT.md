# Phase 2 — Wave 1: Remediation Report

**Remediation Scope:** Tasks 1–6 (2 `HIGH`, 3 `MEDIUM`, 1 `LOW` audit findings from `PHASE_2_WAVE_1_INDEPENDENT_ACCEPTANCE_AUDIT.md`)  
**Product Scope Enforced:** NSE (Spot/Futures/Options via FYERS), Exness (Forex via official Exness API), Binance (`SPOT` only; Futures disabled), Deribit (High-liquidity Futures & Options); CoinDCX & Delta Exchange permanently removed.  
**Pre-Edit Backups:** Saved to `C:\Users\ibsvi\.gemini\antigravity\brain\24de8dea-eef5-4e7f-b540-27526adcd939\scratch\backup_wave1_remediation_20261201\`.  
**Wave 2 / Wave 3 Status:** Not started.

---

## Finding 1 — WebSocket Critical-Event Delivery `[HIGH]`

- **Original Finding (`HIGH` — `DEFECT`):** `WebSocketConnectionManager.broadcast()` placed all event types into one 256-slot FIFO `asyncio.Queue` and unconditionally evicted the oldest frame on overflow, silently dropping `ALERT_TRIGGERED`, `stream_incident`, `stream_overflow_incident`, `candles_reconciled`, and `live_trade_update` during market-data bursts. Clients received no server drop/overflow notification and performed zero sequence gap detection or reconnect replay, while `UnifiedAlertEngine` marked alerts `DELIVERED` immediately on queue insertion.
- **Root Cause:** Lack of traffic prioritization, key-based snapshot coalescing, bounded critical replay storage, and handshake/acknowledgement protocol between `WebSocketConnectionManager`, `UnifiedAlertEngine`, and `ElectronBackendSupervisor`.
- **Changed Files:**
  - `backend/app/ws/__init__.py`
  - `backend/app/scanner/alert_engine.py`
  - `backend/app/db/__init__.py` (`update_alert_status`)
  - `electron/backend-supervisor.ts`
- **Fix Details:**
  1. Implemented `classify_event_priority()` separating **Replaceable** snapshots (`live_quote_update`, `live_candle_update`, `live_orderbook_update`) from **Critical** events (`ALERT_TRIGGERED`, `stream_incident`, `stream_overflow_incident`, `stream_status_changed`, `candles_reconciled`, `live_trade_update`, `live_footprint_update`, `live_heatmap_update`, control/overflow frames).
  2. Replaced single FIFO queues with bounded dual-lane `ClientQueueView`:
     - Replaceable lane (`OrderedDict` bounded by `max_client_queue_size`, default `256`) coalesces updates by `(event_type, instrumentId)` / `(event_type, instrumentId, timeframe)` keeping latest values and recording `coalescedSeqs` / `replacesSeq`.
     - Critical lane (`deque` bounded by `max_critical_queue_size`, default `max(64, max_client_queue_size)`) drains strictly before replaceable frames and can never be evicted by replaceable bursts.
     - Explicit `"ws_queue_overflow"` notices with `droppedCount`, `droppedTypes`, `missedSeqStart`, `missedSeqEnd`, `criticalDropped`, and `recoveryRecommended` are emitted whenever any un-coalesced item is evicted.
     - Server maintains a bounded critical replay ring (`deque(maxlen=512)` default) and handles `{"type": "resume", "lastSeq": ...}` (replaying buffered events or emitting `"ws_recovery_required"` when exceeded + `"ws_replay_complete"`).
     - All writer/control socket writes are serialized per connection via `_client_send_locks`.
  3. Updated `UnifiedAlertEngine` (`alert_engine.py`) so alerts remain `QUEUED` after `WebSocketConnectionManager.broadcast()` until explicit `{"type": "alert_delivery_ack", "alertId": ..., "seq": ...}` triggers `confirm_alert_delivery()`, transitioning `QUEUED -> DELIVERED` with `delivered_at_ms` persisted via `db.update_alert_status()`.
  4. Updated `electron/backend-supervisor.ts` (`connectLocalWebSocket`) to detect `clientSeq` discontinuities (emitting `"ws_sequence_gap"`), automatically request `{"type": "resume", "lastSeq": ...}` on reconnect/gaps/critical overflow, and transmit `{"type": "alert_delivery_ack", ...}` upon receiving `ALERT_TRIGGERED`.
- **Test Evidence:** `backend/tests/test_wave1_ws_and_sqlite_remediation.py` (`5/5` WS tests passing), `backend/tests/test_phase3_2_websocket.py` (`5/5`), `backend/tests/test_phase6_4_unified_alert_engine.py` (all passing), `npm.cmd run typecheck` (`exit 0`).
- **Remaining Limitations:** Bounded replay window holds the latest `512` critical frames (`max_replay_buffer_size`); disconnects exceeding 512 critical events emit `"ws_recovery_required"` requiring REST refresh. Frontend React UI currently relies on existing `/alerts` / candle polling alongside `stream:event` rather than adding a new Wave 2 auto-resync UI banner.
- **Final Status:** `PASS`

---

## Finding 2 — SQLite Shared-Connection Concurrency `[HIGH]`

- **Original Finding (`HIGH` — `DEFECT`):** 14+ async read methods (`get_footprint_candles`, `get_footprint_availability`, `query_heatmap_snapshots`, `query_large_order_events`, `query_candle_trade_counts`, `get_setting`, `get_user_by_email`, `get_user_by_id`, `get_scanner_config`, `list_scanner_configs`, `get_alert_event`, `query_alert_events`, `get_alert_stats`, and metadata inspection helpers) executed SQL queries on the shared writer `aiosqlite.Connection` without acquiring `_db_lock`.
- **Root Cause:** Single shared `self.connection` combined with incomplete lock adoption in async read methods and lack of a WAL read-only snapshot connection.
- **Changed Files:**
  - `backend/app/db/__init__.py`
- **Fix Details:**
  1. Added a dedicated query-only WAL read connection (`self._read_conn` configured with `PRAGMA query_only=ON`, `PRAGMA busy_timeout=5000`, `PRAGMA synchronous=NORMAL`, `PRAGMA foreign_keys=ON`) guarded by an independent `ReentrantAsyncLock` (`self._read_lock`), with clean fallback to `(self.connection, self._db_lock)` for `:memory:` databases.
  2. Verified via full Python AST audit that zero methods in `DatabaseManager` execute unlocked queries on `self.connection` or `self._conn`.
  3. Preserved lock ordering safety: write methods hold only `_db_lock`; pure read methods hold only `_read_lock`; `get_instrument_by_id_or_symbol()` finishes its read block before acquiring `_db_lock` for lazy auto-registration inserts (zero nested lock inversion). `close()` closes `_read_conn` cleanly before `PRAGMA wal_checkpoint(TRUNCATE)` on `_conn`.
- **Test Evidence & Concurrent Ingestion Measurement:**
  - AST lock audit: zero unprotected shared-connection methods remain.
  - Concurrent stress test (`test_sqlite_dedicated_read_conn_concurrent_stress_and_benchmark`): 4 concurrent multi-query reader workers scanning all 13+ read paths simultaneously with live candle writer -> `0` errors, `640` rows intact.
  - Empirical WAL write-latency benchmark (`10,000`-row WAL DB under 2 concurrent `5,000`-row `get_candles` readers + 30 `insert_candle` writes):
    - Single shared lock (`_db_lock`): `p50 = 68.12 ms`, `p95 = 76.484 ms`, `max = 77.558 ms`.
    - Dedicated WAL read connection (`_read_conn`): `p50 = 0.674 ms`, `p95 = 15.799 ms`, `max = 24.61 ms` (`~101x` faster median live ingestion write latency).
- **Remaining Limitations:** Callers using `db.connection` directly outside `DatabaseManager` methods must still commit transactions for snapshots on `_read_conn` to observe external test setup inserts (all audited tests already do so).
- **Final Status:** `PASS`

---

## Finding 3 — Exness Lifecycle Task Teardown `[MEDIUM]`

- **Original Finding (`MEDIUM` — `PARTIAL`):** `test_phase4_1_exness.py` deterministically emitted `PytestUnraisableExceptionWarning` (`RuntimeError: Event loop is closed`) from orphaned `ExnessLiveMarketData._overflow_consumer_loop` suspended inside `asyncio.wait_for(_overflow_queue.get(), timeout=0.1)` after a test omitted `await provider.stop()`, compounded by tight shutdown join timeouts (`0.35s` / `1.2s` / `1.5s`).
- **Root Cause:** Polling `wait_for(..., timeout=0.1)` on `_overflow_queue`, lack of centralized task ownership tracking, short `stop()` task-join timeouts, and missing `finally: await provider.stop()` in `test_exness_discovery_historical_candles_and_live_quote_isolation`.
- **Changed Files:**
  - `backend/app/market_data/exness/live.py`
  - `backend/app/market_data/__init__.py`
  - `backend/app/server.py`
  - `backend/tests/test_phase4_1_exness.py`
- **Fix Details:**
  1. Added centralized `_owned_tasks` tracking via `_spawn_owned_task()` + `pending_task_count()` in `ExnessLiveMarketData`.
  2. Replaced `asyncio.wait_for(_overflow_queue.get(), timeout=0.1)` with event-driven `await self._overflow_queue.get()` woken by sentinel `None` or task cancellation in `stop()`.
  3. Widened clean cancellation wait timeouts (`0.35s -> 1.5s` in `exness/live.py`, `1.2s -> 2.5s` in `MarketDataService.stop_live_streams()`, `1.5s -> 3.0s` in `server.py`).
  4. Added `try ... finally: await provider.stop()` in `test_phase4_1_exness.py` plus dedicated warning/task teardown test in `test_wave1_backfill_and_deribit_remediation.py`.
- **Test Evidence:** Reproduced prior `PytestUnraisableExceptionWarning` (`7 passed, 3 warnings in 2.48s`) before fix; post-fix `test_phase4_1_exness.py` + `test_exness_*` (`38 passed, 0 unraisable warnings`) and full backend suite (`795 passed, 0 unraisable warnings`).
- **Remaining Limitations:** None observed in lifecycle teardown.
- **Final Status:** `PASS`

---

## Finding 4 — Binance Daily Footprint Backfill (`limit=30`) `[MEDIUM]`

- **Original Finding (`MEDIUM` — `DEFECT`):** `get_inner_footprint_data()` raised `1D` `safe_limit` to `30` (requiring `~43,200` `1m` bars across `~44` REST chunks), but invoked `fetch_binance_klines_range(..., max_bars=35_000)`, silently truncating the oldest `~5.7` days on cold cache without surfacing failed or empty chunks.
- **Root Cause:** Static `max_bars=35_000` budget mismatch and silent `return []` exception swallowing per chunk in `fetch_binance_klines_range()`.
- **Changed Files:**
  - `backend/app/market_data/binance/client.py`
  - `backend/app/market_data/__init__.py`
- **Fix Details:**
  1. Updated `fetch_binance_klines_range` default `max_bars` to `45_000` and dynamically sized `get_inner_footprint_data()`'s budget (`max(45_000, min(50_000, needed_range_bars + 64))`), removing the dead `"FUTURES"` condition at `market_data/__init__.py:4328`.
  2. Added `diagnostics_out` tracking to `fetch_binance_klines_range` (`requestedChunks`, `completedChunks`, `requestWeightUsed`, `failedRanges`, `emptyRanges`, `truncatedRange`), surfaced directly into `get_inner_footprint_data()` `availability["failedRanges"]` and `availability["unavailableRanges"]` so gaps are never hidden or fabricated.
  3. Chunked SQLite batch inserts (`5,000` rows per batch) for large cold backfills.
  4. Confirmed Binance Spot `/api/v3/klines` weight: `44–45` requests × `2` weight = `88–90` weight (vs `6,000`/min cap), paced with `max_concurrency=2` + `0.08s` inter-chunk sleep.
- **Test Evidence:** `test_binance_cold_30d_daily_footprint_backfill_no_truncation` (`44+` paginated chunks covering all `30` days without `35k` truncation) and `test_binance_range_reports_failed_and_empty_chunks_honestly` in `test_wave1_backfill_and_deribit_remediation.py`.
- **Remaining Limitations:** Live 30-day multi-chunk Binance REST throughput over WAN was not executed in an automated test (`NOT VERIFIED` live; mocked multi-chunk pagination & live single-call behavior verified separately).
- **Final Status:** `PASS`

---

## Finding 5 — Deribit Futures Backend Capability & Capability Matrix `[MEDIUM]`

- **Original Finding (`MEDIUM` — `PARTIAL`):** Locked scope includes Deribit High-Liquidity Futures and Options, but only `DeribitOptionsAdapter` existed; `/api/v1/providers/status` `capabilityMatrix` only reported `SPOT` and `FOREX`, omitting NSE F&O and Deribit Futures/Options.
- **Root Cause:** Deribit Futures adapter/catalog/streaming and multi-venue capability matrix metadata had not been implemented or wired into `MarketDataService`, `DatabaseManager`, `/api/v1/providers/status`, or `ScannerConfig`.
- **Changed Files:**
  - `backend/app/market_data/deribit/__init__.py` (new)
  - `backend/app/market_data/deribit/catalog.py` (new)
  - `backend/app/market_data/deribit/client.py` (new)
  - `backend/app/market_data/deribit/ws.py` (new)
  - `backend/app/market_data/__init__.py`
  - `backend/app/db/__init__.py`
  - `backend/app/api/__init__.py`
  - `backend/app/scanner/models.py`
  - `backend/app/server.py`
- **Fix Details:**
  1. Implemented official unauthenticated Deribit v2 Futures integration (`https://www.deribit.com/api/v2/public/*` and `wss://www.deribit.com/ws/api/v2` JSON-RPC 2.0):
     - Dynamic high-liquidity contract discovery (`discover_deribit_high_liquidity_futures`, `is_deribit_future_eligible` filtering perpetuals & high-OI/volume contracts, excluding spreads/expired/illiquid contracts) + `db.sync_deribit_futures_catalog()`.
     - Historical OHLCV (`fetch_deribit_futures_klines` via `get_tradingview_chart_data`, including deterministic `1W`/`1M` aggregation), L2 depth (`fetch_deribit_futures_orderbook`), and recent trades (`fetch_deribit_futures_recent_trades`).
     - Live WebSocket streaming (`DeribitFuturesWebSocketAdapter` subscribing to `trades.{sym}.100ms`, `book.{sym}.none.20.100ms`, `ticker.{sym}.100ms`, LRU trade dedup, reconnect backoff, clean `stop()`).
  2. Wired Deribit Futures across `MarketDataService` (`get_or_backfill_candles`, `subscribe_live_series`, `unsubscribe_live_series`, `get_orderbook_data`, `get_timesales_data`, `get_stream_status`, `stop_live_streams`), `DatabaseManager.list_instruments()`, `ScannerProvider.DERIBIT`, `PROVIDER_CAPABILITY_REGISTRY`, and `/api/v1/providers/status` (`SPOT`, `FOREX`, `NSE_FNO`, `DERIBIT_FUTURES`, `DERIBIT_OPTIONS` + per-provider `providers` map).
- **Test Evidence:**
  - Offline mocked suite (`test_wave1_backfill_and_deribit_remediation.py`: `4/4` Deribit & capability matrix tests passing, `test_phase3_2_websocket.py: 5/5` passing).
  - Live public Deribit API smoke test: `discover_deribit_high_liquidity_futures` -> `OK (12 contracts)`, `fetch_deribit_futures_klines('BTC-PERPETUAL')` -> `10 bars`, `fetch_deribit_futures_orderbook` -> `5x5`, `fetch_deribit_futures_recent_trades` -> `5 trades`.
- **Remaining Limitations:** Fresh-DB seed count in `INITIAL_INSTRUMENTS` stays `23` to preserve clean migration invariants (`DERIBIT:FUTURES:*` registers via `/instruments/refresh`, `INSIDERVIEW_AUTO_DISCOVER=1`, or on-demand `get_instrument_by_id_or_symbol`). Frontend Symbol Search pills still show `All Feeds`, `FYERS`, `Binance`, `Exness`; Deribit Futures badges are formatted via `formatInstrumentFeedMeta()` in `src/utils/instrument-discovery.ts`.
- **Final Status:** `PASS`

---

## Finding 6 — LOW Severity Scope Cleanup `[LOW]`

- **Original Finding (`LOW` — `PARTIAL`):** Minor stale references in `UserManualModal.tsx:389` (`"Binance Spot/Futures"`), `ExchangeSpecEngine.ts:17,369` (`'BINANCE_FUTURES'`), `instrument-discovery.ts` (`'Binance Futures'` label branch), and `market_data/__init__.py:4328` (`product_type in ("SPOT", "FUTURES")`).
- **Root Cause:** Residual labels and union members retained after Wave 1 scope enforcement.
- **Changed Files:**
  - `src/components/help/UserManualModal.tsx`
  - `src/services/trading/ExchangeSpecEngine.ts`
  - `src/utils/instrument-discovery.ts`
  - `backend/app/market_data/__init__.py`
  - `src/test/ExchangeAwarePaperTrading.test.tsx`
- **Fix Details:** Updated user manual copy to `"Binance Spot and Deribit Futures & Options..."`, replaced `'BINANCE_FUTURES'` in `ExchangeSpecEngine.ts` `ExchangeType` with `'DERIBIT_FUTURES'` (while retaining backwards-compatible calculation routing for legacy futures rows), updated `formatInstrumentFeedMeta()` so Binance never labels Futures and Deribit Futures shows `'Deribit Futures'`, and removed the dead `"FUTURES"` tuple in Binance inner footprint backfill. All CoinDCX / Delta / Binance Futures defensive rejection guards and legacy SQLite deactivation rules remain intact.
- **Test Evidence:** `npm.cmd run typecheck` (`exit 0`), `npx.cmd vitest run --maxWorkers=2` (`101/101` files, `884/884` tests), `test_scope_001_coindcx_removal.py` & `test_scope_002_and_003_removal.py` (`9/9` passing).
- **Remaining Limitations:** Historical test assertions inside `CoinDcxRemoval.test.tsx`, `IpcSecurityAndCredentialSanitization.test.ts` (mock field test), and backend scope tests retain negative assertions confirming removed providers stay blocked.
- **Final Status:** `PASS`
