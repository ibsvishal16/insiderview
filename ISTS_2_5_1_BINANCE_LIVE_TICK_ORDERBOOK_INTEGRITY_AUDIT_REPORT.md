# ISTS-2.5.1 — Binance Live Tick & Orderbook Ingestion Integrity Audit Report

**Project:** Insiderview Desktop  
**Project Path:** `E:\Insiderview-Desktop`  
**Phase:** Phase 2 — Data Integrity  
**Task Type:** XS / READ-ONLY SOURCE AUDIT  
**Baseline Git Commit:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373` (`master`)  
**Audit Completion Date:** 2026-11-21  
**Audit Status:** **DEFECT / REMEDIATION REQUIRED** (Read-Only Audit Completed; 8 Discrete Defects/Risks Identified)

---

## 1. Master Progress Tracker — Mandatory

| Phase | Weight | Status | Acceptance Evidence / Reference |
|:---|:---:|:---:|:---|
| **Phase 0 — Baseline & Backup** | 3% | **PASS** | Initial repo baseline verified |
| **Phase 1 — Technical Audit** | 8% | **PASS** | Technical debt baseline locked |
| **Phase 2 — Data Integrity** | 14% | **IN PROGRESS** | CoinDCX & Exness pipelines accepted; Binance audit (ISTS-2.5.1) completed |
| **Phase 3 — Stability & Recovery** | 10% | NOT ACCEPTED | Pending Phase 2 completion |
| **Phase 4 — Performance** | 12% | NOT ACCEPTED | Pending Phase 3 |
| **Phase 5 — Feature Acceptance** | 12% | NOT ACCEPTED | Pending Phase 4 |
| **Phase 6 — Scanner & Alerts** | 6% | NOT ACCEPTED | Pending Phase 5 |
| **Phase 7 — Security & License** | 9% | NOT ACCEPTED | Pending Phase 6 |
| **Phase 8 — Database & Persistence** | 7% | NOT ACCEPTED | Pending Phase 7 |
| **Phase 9 — Testing & Regression** | 8% | NOT ACCEPTED | Pending Phase 8 |
| **Phase 10 — Endurance Testing** | 4% | NOT ACCEPTED | Pending Phase 9 |
| **Phase 11 — UI & Responsive QA** | 3% | NOT ACCEPTED | Pending Phase 10 |
| **Phase 12 — Release & Installer** | 4% | NOT ACCEPTED | Pending Phase 11 |

- **Stabilization Accepted Progress:** **11.00% — LOCKED** (No progress credit claimed for read-only audit)
- **Development Baseline:** **46.00% — LOCKED**
- **Audit Mode:** READ-ONLY. Zero production code files modified during this task.

---

## 2. Preflight Verification

Git state confirmed clean and intact:
- **Active Branch:** `master`
- **HEAD Commit:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373`
- **Worktree Invariants:** All 17 modified files from preceding accepted tasks (ISTS-2.3.x, ISTS-2.4.x, REACT-001) are preserved without reset, stash, or overwrite.

---

## 3. Scope & Inspected Components

The audit covered the following files and functions:
1. `backend/app/market_data/binance/ws.py`
   - `BinanceWebSocketAdapter.__init__`, `start`, `stop`, `subscribe`, `unsubscribe`, `_send_subscribe`, `_connection_manager_loop`, `_handle_binance_message`
2. `backend/app/market_data/binance/catalog.py`
   - `resolve_binance_raw_symbol`, `BINANCE_CRYPTO_SYMBOLS`, `BINANCE_ALLOWED_SYMBOLS`
3. `backend/app/market_data/binance/client.py`
   - `fetch_binance_orderbook_snapshot`, `fetch_binance_recent_trades`, `fetch_binance_klines`, `fetch_binance_klines_range`, `resolve_binance_capability`
4. `backend/app/market_data/binance/dns_fallback.py`
   - `BinanceDNSFallback`, `resolve_with_fallback`
5. `backend/app/market_data/orderbook_engine.py`
   - `InstrumentOrderBook.apply_ws_event`, `apply_rest_snapshot`, `_check_crossed_book`, sequence gap evaluation (`pu` vs `U` vs `last_vs`)
6. `backend/app/market_data/__init__.py`
   - `MarketDataService.binance_spot_ws`, `binance_futures_ws`, `_on_live_trade`, `_on_live_depth_event`, `_on_binance_candle`, `_schedule_orderbook_resync`, `_schedule_orderbook_broadcast`
7. Relevant Test Suites:
   - `backend/tests/test_binance_market_data.py` (7 tests, all passing)
   - `backend/tests/test_b05_production_orderbook_engine.py` (7 tests, all passing)
   - `backend/tests/test_phase7_1_orderbook_timesales.py` (6 tests, all passing)

---

## 4. In-Depth Technical Findings

### 4.1 Ingestion Architecture & Lack of Bounded Queues / Byte Budget (BIN-01)
- **Current Behavior:** In `BinanceWebSocketAdapter._connection_manager_loop` (`ws.py:209-215`), frames received from `websockets.connect` (`async for raw_message in ws:`) are immediately parsed with `json.loads` and synchronously/asynchronously dispatched into `_handle_binance_message(msg)`.
- **Deficiency:**
  - There is **no queue data structure** at all (no `asyncio.Queue` or ring buffer).
  - There is **zero integration with `AggregateByteBudgetManager` (`byte_budget.py`)**. No byte reservations, admissions, or drop accounting occur.
  - If downstream processing (e.g., SQLite write latency, orderbook depth computation, or Electron IPC emit) creates event loop lag, memory buffering is offloaded to the TCP socket buffer (`max_size=10_000_000` in `ws.py:178`). Under high volatility, this causes hidden event loop starvation, delayed latency, or unmanaged process RSS spikes without admission control.

### 4.2 Stream Subscription Misconfiguration: USD-M Futures `@trade` vs `@aggTrade` (BIN-02)
- **Current Behavior:** In `BinanceWebSocketAdapter.subscribe()` (`ws.py:113-115`):
  ```python
  depth_stream = f"{stream_sym}@depth@100ms"
  trade_stream = f"{stream_sym}@trade"
  kline_stream = f"{stream_sym}@kline_1m"
  ```
- **Deficiency:**
  - According to official Binance API specifications, **USD-M Futures does NOT support the `<symbol>@trade` individual trade stream**. Futures exclusively supports `<symbol>@aggTrade`.
  - While `_handle_binance_message` accepts `"aggTrade"` in its dispatch condition (`ws.py:293`), the subscription request sent to `wss://fstream.binance.com/ws` requests `@trade`.
  - As a result, Binance USD-M Futures WebSocket fails to receive real-time trades, leaving Futures Footprint and Time & Sales unpopulated in live WebSocket streaming.

### 4.3 Orderbook Synchronization & Depth Continuity Validation (BIN-03 & BIN-08)
- **Binance Official Protocol Specifications:**
  - **Spot Protocol:**
    - Stream: `<symbol>@depth@100ms`.
    - Message fields: `U` (first update ID), `u` (final update ID).
    - Initial snapshot sync: First processed event must satisfy `U <= lastUpdateId + 1` AND `u >= lastUpdateId + 1`.
    - Ongoing continuity: Subsequent event's `U` **must strictly equal** `previous_u + 1`.
  - **USD-M Futures Protocol:**
    - Stream: `<symbol>@depth@100ms`.
    - Message fields: `U` (first update ID), `u` (final update ID), `pu` (previous final update ID).
    - Initial snapshot sync: First event must span snapshot (`first_u <= last_vs <= incoming_vs`).
    - Ongoing continuity: Subsequent event's `pu` **must strictly equal** `last_vs`.
- **Implementation Flaws in `orderbook_engine.py`:**
  - **Spot Continuity Check:** Line 403 checks `has_gap = int(first_u) > self.last_vs + 1`. If `first_u < self.last_vs + 1` (an out-of-order frame or stale retransmission), `has_gap` is evaluated as `False`! The stale delta is applied directly to the in-memory book instead of triggering rejection or sequence gap resync.
  - **Missing Pre-Snapshot Event Buffer:** Lines 380-382 discard incoming depth updates if they arrive before the initial REST snapshot completes. When a resync is scheduled, updates that occur during snapshot transit are dropped. If the snapshot `lastUpdateId` falls behind the next received WebSocket update, a sequence gap immediately recurs, inducing resync thrashing.

### 4.4 Ingestion-Level Trade Deduplication & Ordering (BIN-04)
- **Current Behavior:** In `BinanceWebSocketAdapter._handle_binance_message` (`ws.py:293-316`), trade events are dispatched directly to `self.on_trade_callback` (`MarketDataService._on_live_trade`).
- **Deficiency:**
  - `BinanceWebSocketAdapter` does not maintain a sliding window or ring buffer of seen trade IDs (`trade_id`).
  - If duplicate frames arrive during reconnect or socket replay, downstream engines (e.g. `TimeSalesStore`) must individually handle deduplication. While `CandleEngine` checks seen IDs within the current open bucket, cross-bucket or out-of-order trades with backwards timestamps can cause footprint distortion.

### 4.5 Missing Live Stale-Feed / Freeze Watchdog Timer (BIN-05)
- **Current Behavior:** Reconnect handling in `BinanceWebSocketAdapter` relies entirely on TCP disconnect or ping/pong timeout (`ping_interval=20`, `ping_timeout=15`).
- **Deficiency:**
  - Unlike Exness (`ExnessLiveFeedWatchdog` implemented in ISTS-2.4.4), Binance has **no watchdog task** monitoring the elapsed time since the last valid tick.
  - If a WebSocket TCP connection enters a silent half-open or stalled state where ping packets are acknowledged by an intermediary proxy but no market events are delivered, the UI will display a frozen book/chart without triggering reconnect or marking the data `STALE`.

### 4.6 Aggregated Trade Multi-Execution Volume Semantics (BIN-06)
- **Current Behavior:** In `_handle_binance_message` (`ws.py:293-316`), an `@aggTrade` event is mapped into a single `NormalizedTradeEvent`.
- **Deficiency:**
  - An `aggTrade` frame aggregates multiple individual trades executed at the same price between aggregate trade ID `f` (first) and `l` (last).
  - The trade count represented by an `aggTrade` is `(l - f + 1)`.
  - Currently, `trades_count` in candles increment by 1 per `aggTrade`, undercounting the actual trade count on Futures compared to Spot.

### 4.7 Absence of Data-Quality Degradation (`DEGRADED_LOCAL_OVERFLOW`) Propagation (BIN-07)
- **Current Behavior:** `MarketDataService._on_coindcx_overflow` handles CoinDCX overflow incidents with the canonical 7-state data-quality contract. Exness records quote drops and disconnect gaps via `record_quote_drop` and `record_disconnect`.
- **Deficiency:**
  - Binance has no `on_overflow_callback`, no overflow event class, and no dropped frame metrics.
  - In the event of queue overflow or dropped depth/trade updates, Binance candles cannot currently be marked `DEGRADED_LOCAL_OVERFLOW`, violating Phase 2 uniform data integrity standards.

---

## 5. Existing Test Coverage & Verification Results

All existing unit test suites for Binance and orderbook synchronization were executed against the active virtual environment (`backend\.venv\Scripts\python.exe`):

### 5.1 Binance Market Data Suite (`backend/tests/test_binance_market_data.py`)
- `test_binance_catalog_contains_all_core_crypto_scripts`: **PASSED**
- `test_binance_depth_side_extraction`: **PASSED**
- `test_binance_ws_adapter_message_dispatch`: **PASSED**
- `test_db_sync_binance_catalog`: **PASSED**
- `test_binance_timeframe_capability_and_aggregation`: **PASSED**
- `test_fetch_binance_klines_range_chunking`: **PASSED**
- `test_binance_daily_inner_footprint_15_candles`: **PASSED**
- **Result:** 7 / 7 PASSED (1.84s)

### 5.2 Orderbook Engine & Synchronization Suite (`backend/tests/test_b05_production_orderbook_engine.py` & `test_phase7_1_orderbook_timesales.py`)
- `test_b05_engine_initial_snapshot_50x50_baseline`: **PASSED**
- `test_b05_engine_high_frequency_stream_at_rates[20]`: **PASSED**
- `test_b05_engine_high_frequency_stream_at_rates[35]`: **PASSED**
- `test_b05_engine_high_frequency_stream_at_rates[50]`: **PASSED**
- `test_b05_engine_sequence_gap_crossed_book_and_stale_handling`: **PASSED**
- `test_b05_engine_out_of_order_sequence_rejection`: **PASSED**
- `test_b05_engine_scenarios_a_through_g_integration`: **PASSED**
- `test_orderbook_snapshot_incremental_sequence_gap_and_stale_recovery`: **PASSED**
- `test_orderbook_memory_bounds_spot_futures_isolation_and_crossed_book_protection`: **PASSED**
- `test_timesales_dedup_out_of_order_unclassified_and_quote_rejection`: **PASSED**
- `test_market_service_orderbook_timesales_api_and_reconnect_recovery`: **PASSED**
- `test_live_coindcx_spot_and_futures_orderbook_snapshot_and_ws_depth`: **PASSED**
- `test_binance_orderbook_snapshot_and_diff_depth_updates`: **PASSED**
- **Result:** 13 / 13 PASSED (5.01s)

---

## 6. Severity-Based Risk Register

| Risk ID | Severity | Category | Description | Impact |
|:---|:---:|:---|:---|:---|
| **BIN-01** | **HIGH** | Queue & Admission | No bounded per-instrument ingestion queue; zero integration with `AggregateByteBudgetManager`. | Memory bloat during burst traffic; unmanaged TCP buffer latency. |
| **BIN-02** | **CRITICAL** | Protocol / Feed | USD-M Futures subscribes to `@trade` instead of `@aggTrade`. | Zero live trades ingested for Binance USD-M Futures streams. |
| **BIN-03** | **MEDIUM** | Data Integrity | Spot diff depth sequence continuity check permits `first_u < last_vs + 1`. | Out-of-order or duplicate depth frames can corrupt local order book. |
| **BIN-04** | **MEDIUM** | Tick Integrity | Absence of ingestion-level trade cache or ring-buffer deduplication in adapter. | Replayed or duplicate trade frames may distort Time & Sales. |
| **BIN-05** | **MEDIUM** | Availability | Absence of stale-feed / freeze watchdog timer. | Half-open silent WebSocket stalls leave UI displaying stale data as live. |
| **BIN-06** | **LOW** | Analytics | `aggTrade` treated as single execution rather than `(l - f + 1)` trade count. | Undercounts trade executions in Futures forming candles. |
| **BIN-07** | **MEDIUM** | Data Quality | No overflow callback or data-quality degradation propagation for Binance drops. | Violates Phase 2 canonical 7-state data-quality contract on Binance drops. |
| **BIN-08** | **MEDIUM** | Synchronization | Pre-snapshot depth updates discarded instead of buffered during REST snapshot fetch. | Sequence gap and resync thrashing during orderbook initial sync. |

---

## 7. Recommended Remediation Order (ISTS-2.5.2+)

To close the identified gaps systematically and safely, the following sequence is recommended:

1. **ISTS-2.5.2 — Binance Stream Protocol Correction & Ingestion Bounding:**
   - Fix BIN-02: Configure `BinanceWebSocketAdapter` to subscribe to `<symbol>@aggTrade` when `product_type == "FUTURES"`.
   - Fix BIN-01: Integrate `AggregateByteBudgetManager` into `BinanceWebSocketAdapter`, introducing bounded per-instrument queues.
   - Fix BIN-07: Wire `on_overflow_callback` from `BinanceWebSocketAdapter` to `MarketDataService._on_binance_overflow` to flag `DEGRADED_LOCAL_OVERFLOW`.
2. **ISTS-2.5.3 — Binance Orderbook Synchronization & Depth Continuity Hardening:**
   - Fix BIN-03: Enforce strict Spot continuity check (`first_u == last_vs + 1` for updates subsequent to snapshot overlap).
   - Fix BIN-08: Introduce a transient FIFO depth buffer during REST snapshot recovery to eliminate snapshot-transition race conditions.
3. **ISTS-2.5.4 — Binance Stale-Feed Watchdog & Trade Deduplication Closure:**
   - Fix BIN-05: Implement `BinanceFeedWatchdog` to detect silent stream stalls and trigger automatic reconnect.
   - Fix BIN-04 & BIN-06: Add bounded ring-buffer deduplication and map `(l - f + 1)` into aggregate trade execution counts.

---

## 8. Unverified Claims & Provider Limitations

1. **No Historical Tick Endpoint:** Binance WebSocket does not support tick retransmission or historical tick recovery over WebSocket. Disconnect gaps can only be reconciled at the 1m candle level via REST Kline backfill (`fetch_binance_klines_range`).
2. **Futures Individual Trades:** Binance USD-M Futures architecture does not emit individual execution fills; traders must accept aggregate trade (`aggTrade`) resolution for Futures tick data.
3. **Combined vs Raw Streams:** Binance provides both single-stream URLs (`/ws/<stream>`) and combined stream URLs (`/stream?streams=...`). The current implementation uses single-endpoint dynamic subscriptions (`SUBSCRIBE` payload); multi-symbol capacity must respect the 1024 streams per connection limit.

---

## 9. Final Audit Conclusion

The source audit of the Binance market data ingestion pipeline is **COMPLETE**. All code paths across WebSocket streaming, orderbook maintenance, REST snapshot fallback, and downstream engine delivery have been audited.

The audit establishes that while basic Spot parsing and REST backfills function as intended, **critical protocol defects (BIN-02 Futures stream selection) and architectural admission gaps (BIN-01 bounded queues & byte budget)** exist and must be remediated in ISTS-2.5.2 before Phase 2 acceptance.

- **Final Task Status:** **DEFECT / REMEDIATION REQUIRED** (Audit Passed, Defects Cataloged for ISTS-2.5.2)
- **Master Stabilization Progress:** **11.00% — LOCKED** (No unearned progress claimed)
- **Master Development Baseline:** **46.00% — LOCKED**
