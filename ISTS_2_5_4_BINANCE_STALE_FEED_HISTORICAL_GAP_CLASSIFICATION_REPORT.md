# ISTS-2.5.4 — Binance Stale Feed Watchdog & Historical Gap Classification Report

**Project:** Insiderview Desktop  
**Project Path:** `E:\Insiderview-Desktop`  
**Phase:** Phase 2 — Data Integrity  
**Task Type:** XS — Targeted Implementation + Regression Tests  
**Predecessors:** ISTS-2.5.1, ISTS-2.5.2, ISTS-2.5.3  
**Scope:** BIN-05 + Historical Data-Gap Classification & Recovery  
**Baseline Git Commit:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373` (`master`)

---

## 1. Master Progress Tracker — Strictly Locked

| Phase | Weight | Current Status | Note |
|---|---:|---|---|
| Phase 0 — Baseline & Backup | 3% | PASS | Verified baseline commit |
| Phase 1 — Technical Audit | 8% | PASS | Full system preflight complete |
| **Phase 2 — Data Integrity** | **14%** | **IN PROGRESS** | **ISTS-2.5.4 Completed & Verified** |
| Phase 3 — Stability & Recovery | 10% | NOT ACCEPTED | Pending Phase 2 sign-off |
| Phase 4 — Performance | 12% | NOT ACCEPTED | Pending |
| Phase 5 — Feature Acceptance | 12% | NOT ACCEPTED | Pending |
| Phase 6 — Scanner & Alerts | 6% | NOT ACCEPTED | Pending |
| Phase 7 — Security & License | 9% | NOT ACCEPTED | Pending |
| Phase 8 — Database & Persistence | 7% | NOT ACCEPTED | Pending |
| Phase 9 — Testing & Regression | 8% | NOT ACCEPTED | Pending |
| Phase 10 — Endurance Testing | 4% | NOT ACCEPTED | Pending |
| Phase 11 — UI & Responsive QA | 3% | NOT ACCEPTED | Pending |
| Phase 12 — Release & Installer | 4% | NOT ACCEPTED | Pending |
| **Total Progress** | **100%** | **11.00% — LOCKED** | Development Baseline: 46.00% LOCKED |

*Enforcement Note: In accordance with stabilization rules, no arbitrary or subtask-level progress credits have been awarded. Progress remains locked at 11.00% / 46.00%.*

---

## 2. Executive Summary & Defect Remediation

ISTS-2.5.4 closes audit risk **BIN-05** and implements an end-to-end Binance feed-health watchdog and historical data-gap classification pipeline for Spot and USD-M Futures streams:

1. **Endpoint Modernization & Routing Upgrade (March 2026):**
   - Spot WS: `wss://stream.binance.com:9443/ws`
   - USD-M Futures WS Public: `wss://fstream.binance.com/public` (upgraded routing replacing legacy `/ws`)
   - Decoupled endpoint resolution helper `resolve_binance_ws_endpoint(product_type, upgraded_public=True)`.

2. **Server Text Ping/Pong & Transport Heartbeat Watchdog:**
   - Binance exchanges send application-level text ping frames: `{"ping": <id>}`.
   - The adapter immediately responds with `{"pong": <id>}` and updates `last_server_ping_ms`, `last_client_pong_ms`, and `heartbeat_status = "HEALTHY"`.
   - Heartbeat staleness detection: If no frame/ping is received for >60.0s while connected, heartbeat is classified as `STALE`, dispatches a `BinanceFeedInterruptionEvent(interruption_type="HEARTBEAT_TIMEOUT")`, and triggers a safe reconnect.
   - 24-hour connection rotation: Planned rotation triggered at session age limit (84,600s / 23.5h) before exchange drops the socket.

3. **Per-Instrument Stream Silence vs Quiet Symbol vs Witness Confirmation:**
   - Active symbols with zero ticks for >30.0s transition to `SUSPECTED_STREAM_SILENCE` (distinguishing transport health from stream silence).
   - Independent REST Data Witness (`verify_binance_data_witness`):
     - If REST query reveals no trades or depth updates occurred on Binance either, the feed remains in suspected silence / quiet market state (preventing false disconnect declarations).
     - If REST query reveals exchange trades progressed beyond `last_known_trade_id` or depth snapshot progressed beyond `last_known_depth_update_id`, status transitions to `CONFIRMED_FEED_INTERRUPTION` with `DEGRADED_DISCONNECT_GAP`.

4. **Single Active Reconnect Worker & Re-Subscription Restoration:**
   - Reconnections are guarded by an `asyncio.Lock()` to prevent concurrent reconnect storms.
   - Upon reconnection, all active subscribed streams are automatically re-registered and re-subscribed via official `SUBSCRIBE` payloads.
   - Strict guarantee: Socket reconnect **never** automatically declares data healthy; previously degraded or interrupted streams remain degraded until valid data arrives or gaps are reconciled.

5. **REST Aggregate Trades Gap Recovery & Volume Fidelity:**
   - `fetch_binance_agg_trades` implemented for Spot (`/api/v3/aggTrades`) and USD-M Futures (`/fapi/v1/aggTrades`).
   - Missing trades across the disconnect interval are backfilled sequentially through the ingestion pipeline.
   - Volume semantics contract: Exact quantity $q$ is preserved without multiplying by underlying trade count $(l - f + 1)$ and without fabricating individual executions.
   - Separate recovery fidelity taxonomy (`AGGREGATE_TRADES_RECOVERED`, `INDIVIDUAL_TRADES_RECOVERED`) from canonical integrity status (`RECONCILED_REST_CONFIRMED`).

6. **Orderbook Depth Gap Invalidation (Level-2 Semantics):**
   - Historical depth diffs are not provided by Binance REST.
   - Local orderbook is marked `STALE` (`sync_status = "STALE"`), pre-snapshot buffering and snapshot resync are scheduled.
   - Recovery fidelity for depth is explicitly classified as `HISTORICAL_DEPTH_UNAVAILABLE` / `ORDERBOOK_SNAPSHOT_REINITIALIZED`.

7. **Cold Reopen Offline Gap Detection & Persistence:**
   - `detect_startup_data_gaps` compares startup time against the last recorded candle close time in SQLite.
   - Gaps exceeding two candle intervals are persisted to the `data_gaps` table with note `COLD_REOPEN_OFFLINE_GAP`.
   - Incidents are recorded into `application_metadata` under prefix `stream_incident:BINANCE:%`.

---

## 3. Structural & Architectural Changes

### 3.1 `backend/app/market_data/binance/client.py`
- Implemented `BinanceDataWitnessResult` dataclass.
- Implemented `fetch_binance_agg_trades`:
  - Queries `GET /api/v3/aggTrades` (Spot) or `GET /fapi/v1/aggTrades` (Futures).
  - Supports `from_id`, `start_time_ms`, `end_time_ms`, bounded `limit` (up to 1,000).
  - Calculates `underlying_trade_count = max(1, last_id - first_id + 1)` while preserving exact `quantity = float(row["q"])`.
- Implemented `verify_binance_data_witness`:
  - Queries latest `aggTrades` and depth snapshot to verify whether the exchange executed trades or depth updates beyond client-observed IDs.

### 3.2 `backend/app/market_data/binance/ws.py`
- Added endpoint constants and routing helper:
  - `BINANCE_SPOT_WS_ENDPOINT = "wss://stream.binance.com:9443/ws"`
  - `BINANCE_FUTURES_WS_ENDPOINT = "wss://fstream.binance.com/ws"`
  - `BINANCE_FUTURES_WS_PUBLIC_ENDPOINT = "wss://fstream.binance.com/public"`
  - `resolve_binance_ws_endpoint(product_type, upgraded_public)`
- Added telemetry data models:
  - `BinanceConnectionDiagnostics`: `transport_state`, `connected_at_ms`, `last_server_ping_ms`, `last_client_pong_ms`, `last_frame_received_ms`, `heartbeat_status`, `reconnect_attempts`, `session_age_sec`.
  - `BinanceInstrumentFeedTracker`: `last_trade_time_ms`, `last_trade_receive_mono`, `last_depth_time_ms`, `last_depth_u`, `feed_status`, `suspected_silence_since_ms`.
  - `BinanceFeedInterruptionEvent`: `interruption_type`, `start_time_ms`, `end_time_ms`, `last_known_trade_id`, `last_known_depth_update_id`, `applicable_integrity_status`, `recovery_fidelity`, `details`.
  - `BinanceFeedStatusSnapshot`: High-level diagnostic summary for UI and health monitors.
- Implemented server text ping/pong responder:
  - Detects incoming `{"ping": <id>}` and sends `{"pong": <id>}`.
  - Updates heartbeat status to `HEALTHY` without enqueuing ping frames into instrument queues.
- Implemented background watchdog (`_watchdog_loop` and `_check_watchdog_iteration`):
  - Injected clock `clock: Callable[[], float] = time.monotonic` supporting deterministic testing.
  - Heartbeat staleness timeout (60.0s).
  - Planned 24-hour connection rotation (84,600s).
  - Stream silence detection (>30.0s) and asynchronous REST witness verification.
- Implemented single reconnect worker (`_force_reconnect`) protected by `asyncio.Lock()`.
- Implemented automatic re-subscription on connect.

### 3.3 `backend/app/market_data/__init__.py`
- Wired `on_feed_interruption_callback` and `witness_verifier` into `binance_spot_ws` and `binance_futures_ws`.
- Implemented `_on_binance_feed_interruption`:
  - Stores incident into `self._pending_stream_incidents` (persisted into SQLite `application_metadata`).
  - Broadcasts `stream_incident` to UI.
  - Invalidate orderbook: marks local book `STALE`, schedules snapshot resync.
  - Degrades active forming candle to `DEGRADED_DISCONNECT_GAP`.
  - Schedules background trade recovery (`_recover_binance_trade_gap`).
- Implemented `_recover_binance_trade_gap`:
  - Backfills missing aggregate trades via REST without volume multiplication.
  - Reconciles candle and footprint data with fidelity `AGGREGATE_TRADES_RECOVERED`.
  - Updates incident metadata in SQLite WAL.
- Implemented `detect_startup_data_gaps`:
  - Detects offline gaps during cold application restart and inserts gap intervals into the `data_gaps` table.

---

## 4. Verification & Test Evidence

### 4.1 Dedicated ISTS-2.5.4 Test Suite (`test_binance_stale_watchdog_gaps.py`)
Executed with deterministic fake clock and mock connections:

```
backend/tests/test_binance_stale_watchdog_gaps.py::test_endpoint_resolution_upgraded_routing PASSED
backend/tests/test_binance_stale_watchdog_gaps.py::test_server_text_ping_pong_protocol PASSED
backend/tests/test_binance_stale_watchdog_gaps.py::test_heartbeat_staleness_timeout PASSED
backend/tests/test_binance_stale_watchdog_gaps.py::test_session_rotation_24h PASSED
backend/tests/test_binance_stale_watchdog_gaps.py::test_per_instrument_stream_silence PASSED
backend/tests/test_binance_stale_watchdog_gaps.py::test_quiet_symbol_vs_witness_confirmed_interruption PASSED
backend/tests/test_binance_stale_watchdog_gaps.py::test_single_active_reconnect_worker PASSED
backend/tests/test_binance_stale_watchdog_gaps.py::test_subscription_restoration_on_reconnect PASSED
backend/tests/test_binance_stale_watchdog_gaps.py::test_rest_agg_trades_recovery_without_multiplication PASSED
backend/tests/test_binance_stale_watchdog_gaps.py::test_orderbook_depth_gap_invalidation_and_resync PASSED
backend/tests/test_binance_stale_watchdog_gaps.py::test_cold_reopen_offline_gap_detection PASSED

============================= 11 passed in 0.79s =============================
```

### 4.2 Comprehensive Binance Test Suites (50 / 50 PASSED)
- `backend/tests/test_binance_bounded_queues.py`: 11 / 11 PASSED
- `backend/tests/test_binance_orderbook_sync.py`: 21 / 21 PASSED
- `backend/tests/test_binance_market_data.py`: 7 / 7 PASSED
- `backend/tests/test_binance_stale_watchdog_gaps.py`: 11 / 11 PASSED

```
============================= 50 passed in 3.21s ==============================
```

### 4.3 Complete Phase 2 Backend Regression Suite (173 / 173 PASSED)
All 14 test suites covering CoinDCX, Exness, Byte Budget Manager, and Binance passed cleanly without errors or regressions:

```
backend/tests/test_market_data_byte_budget.py PASSED (14 tests)
backend/tests/test_coindcx_per_instrument_queues.py PASSED (8 tests)
backend/tests/test_coindcx_overflow_data_quality.py PASSED (17 tests)
backend/tests/test_coindcx_overflow_data_quality_closure.py PASSED (12 tests)
backend/tests/test_coindcx_persistence_durability.py PASSED (8 tests)
backend/tests/test_exness_bounded_queues.py PASSED (13 tests)
backend/tests/test_exness_quote_accuracy.py PASSED (14 tests)
backend/tests/test_exness_stale_watchdog_reconnect.py PASSED (16 tests)
backend/tests/test_exness_closure_integrity.py PASSED (8 tests)
backend/tests/test_binance_bounded_queues.py PASSED (11 tests)
backend/tests/test_binance_orderbook_sync.py PASSED (21 tests)
backend/tests/test_binance_market_data.py PASSED (7 tests)
backend/tests/test_binance_stale_watchdog_gaps.py PASSED (11 tests)
backend/tests/test_candle_retention.py PASSED (13 tests)

============================= 173 passed in 4.73s =============================
```

### 4.4 Frontend Vitest Suite (565 / 565 PASSED)
All 63 test files and 565 frontend unit and regression tests continue to pass with zero failures:
```
Test Files  63 passed (63)
Tests       565 passed (565)
Duration    33.15s
```

---

## 5. Artifact & Repository Integrity

1. **Git Working Tree State:**
   - 22 tracked modified files safely maintained without reset, checkout, or amend.
   - All Phase 2 work (CoinDCX, Exness, Byte Budget, Binance) fully preserved.
2. **Process Integrity:**
   - Zero orphan python, pytest, or node processes left running.
3. **Master Progress Tracker:**
   - Firmly maintained at **11.00% / 46.00% (LOCKED)**.

---

## 6. Conclusion & Readiness

ISTS-2.5.4 successfully satisfies all requirements for Binance stale feed watchdog monitoring, endpoint routing upgrade, REST gap witness verification, aggregate trade recovery, orderbook depth gap classification, and cold restart gap detection. All Phase 2 acceptance criteria for Binance live tick, stream, and orderbook integrity (ISTS-2.5.1 through ISTS-2.5.4) are now fully implemented and verified.
