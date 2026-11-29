# ISTS-2.5.3 — Binance Orderbook Synchronization & Depth Continuity Hardening Report

**Project:** Insiderview Desktop  
**Path:** `E:\Insiderview-Desktop`  
**Phase:** Phase 2 — Data Integrity  
**Task Type:** XS — Targeted Implementation + Regression Tests  
**Predecessor:** ISTS-2.5.2  
**Scope:** BIN-03 (Orderbook sequence continuity) and BIN-08 (Pre-snapshot depth event buffering & snapshot race)  
**Baseline Git Commit:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373` (`master`)  
**Status:** **PASS**

---

## Master Progress Tracker — Mandatory

| Metric | Baseline | Target | Current Status | Acceptance State |
|:---|:---:|:---:|:---:|:---:|
| **Stabilization Progress** | **11.00%** | 100.00% | **11.00% — LOCKED** | Strictly Locked |
| **Development Baseline** | **46.00%** | 100.00% | **46.00% — LOCKED** | Strictly Locked |
| Phase 0: Baseline & Backup | 3% | 3% | 3% | **PASS** |
| Phase 1: Technical Audit | 8% | 8% | 8% | **PASS** |
| Phase 2: Data Integrity | 14% | 14% | In Progress | **IN PROGRESS** |
| Phase 3–12: Downstream Phases | 75% | 75% | 0% | NOT ACCEPTED |

*Note: In strict compliance with governance rules, no progress credits or phase weights were altered. Stabilization progress remains locked at 11.00% and development baseline at 46.00%.*

---

## 1. Initial Source Findings & Architectural Deficiencies

Prior to ISTS-2.5.3, the Binance orderbook ingestion pipeline suffered from two critical architectural vulnerabilities documented in the ISTS-2.5.1 audit:

1. **BIN-03 — Flawed Sequence Continuity & Validator Conflation:**
   - In `backend/app/market_data/orderbook_engine.py` (lines 395–405), Spot and Futures protocols were conflated using an ambiguous `if pu is not None:` branch.
   - Spot diff-depth streams emit range updates `[U, u]` without `pu`. The previous implementation failed to properly support valid overlapping ranges (`U <= local_update_id + 1` where `U` may be lower than `local_update_id`).
   - USD-M Futures streams require strict successive continuity `pu == previous_accepted_event.u`. The previous implementation allowed out-of-order frames to corrupt local books if `pu` was missing or if `U` overlapped.
2. **BIN-08 — Missing Pre-Snapshot Buffering & Snapshot Race Conditions:**
   - When subscribing to Binance Spot or Futures, WebSocket depth updates streamed immediately, but the asynchronous REST snapshot took tens to hundreds of milliseconds to arrive.
   - Without an in-flight depth event buffer, events arriving during snapshot acquisition were either dropped or caused immediate spurious sequence gap triggers (`last_vs is None -> needs_resync`).
   - Gaps between the REST snapshot watermark (`lastUpdateId`) and subsequent live events caused repeated resync churn and corrupted book states.
   - No generation safety existed: delayed responses from obsolete snapshot requests could overwrite newer synchronized state.
   - In-flight byte reservations from `AggregateByteBudgetManager` were not tracked across snapshot buffering, risking memory leaks during cancellations or overflows.

---

## 2. Separate Spot & USD-M Futures Synchronization Algorithms

We implemented strict, independent synchronization and sequence validation algorithms adhering directly to the official Binance API specifications.

### A. Binance Spot Diff-Depth Protocol (`product_type == "SPOT"`)

Official Reference: `https://github.com/binance/binance-spot-api-docs/blob/master/web-socket-streams.md`

1. **Initial Synchronization & Snapshot Coverage:**
   - Pre-snapshot buffer starts capturing incoming events with `generation`.
   - Record first buffered event's `first_u` ($U$).
   - Request REST snapshot (`/api/v3/depth`).
   - **Rule 5:** If snapshot `lastUpdateId` is strictly less than the first buffered event's $U$ (`vs < first_buffered_event.U`), the snapshot is obsolete (updates between snapshot and buffer start were missed). Mark `STALE` and obtain a new snapshot.
   - **Rule 6:** Discard all buffered events whose final update ID is already covered by the snapshot (`u <= snapshot.lastUpdateId`), synchronously releasing their byte reservations.
   - **Rule 7:** The first remaining event MUST cover the snapshot update ID:
     $$U \le \text{lastUpdateId} \le u$$
     If this condition fails, a sequence gap exists between snapshot and buffer. Invalidate generation, release reservations, mark `STALE`, and schedule a new snapshot.
   - **Rule 8:** Apply valid buffered events in stream order.
2. **Subsequent Live Stream Validation:**
   - If $u \le \text{local\_update\_id}$: Ignore as stale/duplicate (idempotent, return `updated=False, needs_resync=False`).
   - If $U > \text{local\_update\_id} + 1$: A sequence gap is confirmed. Immediately mark local book `STALE`, stop applying deltas, and trigger controlled snapshot resynchronization.
   - If $U \le \text{local\_update\_id} + 1$ and $u > \text{local\_update\_id}$: Valid advance! Overlapping ranges are explicitly permitted and applied. Advance `local_update_id = u`.

### B. Binance USD-M Futures Diff-Depth Protocol (`product_type == "FUTURES"`)

Official Reference: `https://developers.binance.com/en/docs/products/derivatives-trading-usds-futures/websocket-market-streams/How-to-manage-a-local-order-book-correctly`

1. **Initial Synchronization & Snapshot Coverage:**
   - Pre-snapshot buffer captures incoming events with `generation`.
   - Request REST snapshot (`/fapi/v1/depth`).
   - **Rule 4:** Drop buffered events where $u < \text{snapshot.lastUpdateId}$, synchronously releasing byte reservations.
   - **Rule 5:** The first processed event MUST satisfy:
     $$U \le \text{snapshot.lastUpdateId} \le u$$
     If not satisfied, mark `STALE` and trigger snapshot reinitialization.
   - **Rule 6:** Apply that first event and establish `local_update_id = first_event.u`.
   - **Rule 7:** For each subsequent event, require strict continuity:
     $$\text{pu} == \text{previous\_accepted\_event.u}$$
2. **Subsequent Live Stream Validation:**
   - If $u \le \text{local\_update\_id}$: Ignore as duplicate/already-applied.
   - If $\text{pu} \ne \text{local\_update\_id}$: Sequence continuity failure. Mark book `STALE`, halt update processing, and trigger snapshot recovery.
   - If $\text{pu} == \text{local\_update\_id}$ and $u > \text{local\_update\_id}$: Valid advance! Apply deltas and update `local_update_id = u`.
3. **Independent Validators:** Spot and Futures validators are completely decoupled. Spot never demands `pu`; Futures strictly requires `pu == local_update_id`.

---

## 3. Pre-Snapshot Buffering & Generation Lifecycle (BIN-08)

To eliminate snapshot race conditions and resync churn, we implemented an in-memory generation-safe buffer in `InstrumentOrderBook`:

```mermaid
sequenceDiagram
    participant WS as Binance WS Stream
    participant Q as Ingestion Queue
    participant Book as InstrumentOrderBook
    participant REST as Binance REST Depth
    participant UI as Desktop UI

    WS->>Q: depthUpdate (U, u, pu)
    Q->>Book: buffer_event() [Generation N]
    Note over Book: Holds ByteReservationHandle<br/>in _pre_snapshot_buffer
    REST->>Book: apply_snapshot_and_replay(snap, Gen N)
    alt Generation Mismatch or Buffer Overflow
        Book->>Book: Reject snapshot, clear buffer, release reservations
    else Sequence Validated
        Book->>Book: Apply snapshot baseline
        Book->>Book: Replay buffered events in stream order
        Book->>Book: Release reservations on each replay
        Book->>UI: Transition to SYNCHRONIZED & HEALTHY
    end
```

### Key Guarantees:
1. **Isolated Buffering:** Each instrument (`BINANCE:SPOT:SYMBOL` vs `BINANCE:FUTURES:SYMBOL`) maintains independent buffers, limits, and generation counters.
2. **Generation Safety (`sync_generation`):** Every snapshot acquisition begins by incrementing `sync_generation`. Snapshots returning with `generation != active_generation` are rejected as obsolete, preventing delayed HTTP responses from corrupting newer synchronized books.
3. **Single Active Worker Bound:** `MarketDataService._schedule_orderbook_resync` enforces that exactly one snapshot synchronization worker can run per instrument at any time (`_orderbook_resync_tasks`). Redundant resync triggers coalesce safely.
4. **Atomic Book Transition:** The local order book transitions to `SYNCHRONIZED` and `HEALTHY` only after the snapshot baseline and all valid buffered deltas are completely verified and applied without sequence gaps or crossed books.

---

## 4. Buffer Overflow & Leak-Free Reservation Cleanup

Memory bounding is enforced under the shared `AggregateByteBudgetManager`:

1. **Capacity Ceilings:**
   - `max_buffer_events = 1000` (max items per buffer).
   - `max_buffer_bytes = 1024 * 1024` (1 MiB per stream byte quota).
2. **Overflow Action (Fail-Closed):**
   - If buffer exceeds either limit, the active synchronization generation is immediately marked invalid (`buffer_overflowed = True`).
   - The book transitions to `STALE` with canonical integrity status `DEGRADED_LOCAL_OVERFLOW`.
   - It is never published as healthy.
3. **Guaranteed Idempotent Release:**
   - Every buffered event holds a `ByteReservationHandle`.
   - `InstrumentOrderBook.clear_buffer()` iterates over all buffered events and calls `handle.release_sync()`, releasing all reservations back to the manager exactly once.
   - Tested and verified: when buffer overflows, or upon `engine.remove_book()`, or stream unsubscription/shutdown, active reservation count drops strictly to `0`. Zero byte or handle leaks occur.

---

## 5. Price-Level Integrity & Canonical Diagnostics

- **Absolute Quantity Replacement:** Price levels with $q > 0$ update/insert into `bids` or `asks`. Price levels with $q = 0$ pop from the local book (`bids.pop(p, None)`).
- **Non-Existent Deletes:** Deleting an absent price level is gracefully handled without error or false corruption alerts.
- **Crossed Book Protection:** Both snapshot and incremental deltas verify `max(bids.keys()) < min(asks.keys())`. If crossed, the book is marked `STALE` (`needs_resync = True`).
- **Comprehensive Diagnostics in `to_view()`:**
  - `status`: `"SYNCHRONIZED"`, `"STALE"`, `"RESYNCING"`, `"UNINITIALIZED"`.
  - `integrityStatus`: `"HEALTHY"`, `"DEGRADED_LOCAL_OVERFLOW"`, `"DEGRADED_SEQUENCE_GAP"`, `"DEGRADED"`.
  - `syncGeneration`, `sequence` (`last_vs`), `lastAcceptedU`, `lastAcceptedFirstU`, `lastAcceptedPu`.
  - `lastSnapshotLastUpdateId`, `lastSyncTimeMs`, `resyncRetryCount`, `bufferedEventsCount`.
  - `metrics`: `snapshotCount`, `updateCount`, `gapResyncCount`, `staleEventsCount`.

---

## 6. Files Modified

| File | Changes Made |
|:---|:---|
| `backend/app/market_data/orderbook_engine.py` | Added `BufferedDepthEvent`, `sync_generation`, pre-snapshot buffering, `start_snapshot_sync()`, `clear_buffer()`, `buffer_event()`, `apply_snapshot_and_replay()`, Spot overlap vs Futures `pu` validators, enriched `to_view()` diagnostic payload, and `OrderBookEngine` memory leak cleanup in `remove_book` and eviction. |
| `backend/app/market_data/binance/ws.py` | Updated `_consume_queue_loop` and `_dispatch_message` to pass `ByteReservationHandle` to `on_depth_callback` and retain ownership only when buffered, releasing on immediate processing or eviction. |
| `backend/app/market_data/__init__.py` | Updated `_on_live_depth_event` to buffer incoming depth updates when `book.is_buffering`; updated `_schedule_orderbook_resync` to initialize generations, replay buffers, retry with exponential backoff, and release reservations on cancellation/error. |
| `backend/tests/test_binance_orderbook_sync.py` | **New File:** 21 deterministic unit & integration tests covering Spot overlap, Futures continuity, pre-snapshot buffering, generation safety, buffer capacity/byte overflow, single worker bound, and leak-free reservation release. |

---

## 7. Test Verification & Evidence

### A. Dedicated Binance Orderbook Test Suite
Command:
```powershell
backend\.venv\Scripts\pytest.exe backend/tests/test_binance_orderbook_sync.py -v
```
Output:
```
============================= test session starts =============================
platform win32 -- Python 3.12.10, pytest-8.3.5, pluggy-1.7.0
rootdir: E:\Insiderview-Desktop\backend
configfile: pyproject.toml
plugins: anyio-4.16.0, asyncio-0.25.3
collected 21 items

backend/tests/test_binance_orderbook_sync.py::test_spot_initial_snapshot_and_matching_first_buffered_event PASSED [  4%]
backend/tests/test_binance_orderbook_sync.py::test_spot_snapshot_behind_first_buffered_u_triggers_resync PASSED [  9%]
backend/tests/test_binance_orderbook_sync.py::test_spot_discard_events_already_covered_by_snapshot PASSED [ 14%]
backend/tests/test_binance_orderbook_sync.py::test_spot_first_event_does_not_cover_snapshot_triggers_resync PASSED [ 19%]
backend/tests/test_binance_orderbook_sync.py::test_spot_valid_overlapping_update_ranges_and_exact_next PASSED [ 23%]
backend/tests/test_binance_orderbook_sync.py::test_spot_stale_duplicate_and_sequence_gap PASSED [ 28%]
backend/tests/test_binance_orderbook_sync.py::test_futures_initial_snapshot_and_first_event_covering_snapshot_id PASSED [ 33%]
backend/tests/test_binance_orderbook_sync.py::test_futures_pu_continuity_and_successive_events PASSED [ 38%]
backend/tests/test_binance_orderbook_sync.py::test_futures_pu_mismatch_triggers_invalidation_and_resync PASSED [ 42%]
backend/tests/test_binance_orderbook_sync.py::test_futures_duplicate_already_applied_event_handling PASSED [ 47%]
backend/tests/test_binance_orderbook_sync.py::test_futures_validator_remains_independent_from_spot PASSED [ 52%]
backend/tests/test_binance_orderbook_sync.py::test_pre_snapshot_buffering_arrival_before_and_during_snapshot PASSED [ 57%]
backend/tests/test_binance_orderbook_sync.py::test_pre_snapshot_buffer_capacity_overflow_invalidates_generation_and_releases_reservations PASSED [ 61%]
backend/tests/test_binance_orderbook_sync.py::test_pre_snapshot_buffer_byte_limit_overflow PASSED [ 66%]
backend/tests/test_binance_orderbook_sync.py::test_obsolete_generation_rejected_and_never_publishes_healthy_book PASSED [ 71%]
backend/tests/test_binance_orderbook_sync.py::test_unsubscription_and_shutdown_clears_buffered_reservations_leak_free PASSED [ 76%]
backend/tests/test_binance_orderbook_sync.py::test_orderbook_to_view_diagnostics_and_data_quality_propagation PASSED [ 80%]
backend/tests/test_binance_orderbook_sync.py::test_crossed_orderbook_detected_and_rejected PASSED [ 85%]
backend/tests/test_market_data_service_single_active_resync_worker_per_instrument PASSED [ 90%]
backend/tests/test_market_data_service_depth_overflow_invalidates_book_and_schedules_resync PASSED [ 95%]
backend/tests/test_market_data_service_snapshot_failure_retries_and_marks_stale PASSED [100%]

============================= 21 passed in 0.99s ==============================
```

### B. Complete Phase 2 Regression Suite (14 Suites)
Command:
```powershell
backend\.venv\Scripts\pytest.exe backend/tests/test_binance_orderbook_sync.py backend/tests/test_binance_market_data.py backend/tests/test_binance_bounded_queues.py backend/tests/test_market_data_byte_budget.py backend/tests/test_coindcx_per_instrument_queues.py backend/tests/test_coindcx_overflow_data_quality.py backend/tests/test_coindcx_overflow_data_quality_closure.py backend/tests/test_coindcx_persistence_durability.py backend/tests/test_exness_bounded_queues.py backend/tests/test_exness_quote_accuracy.py backend/tests/test_exness_stale_watchdog_reconnect.py backend/tests/test_exness_closure_integrity.py backend/tests/test_b05_production_orderbook_engine.py backend/tests/test_phase7_1_orderbook_timesales.py -v
```
Result:
```
============================ 173 passed in 16.46s =============================
```

### C. Frontend Vitest Verification
Command:
```powershell
npx vitest run src/test/React001UpdateDepthRemediation.test.tsx src/test/DataQualityDegradationUI.test.tsx
```
Result:
```
 ✓ src/test/DataQualityDegradationUI.test.tsx (4 tests) 51ms
 ✓ src/test/React001UpdateDepthRemediation.test.tsx (3 tests) 268ms

 Test Files  2 passed (2)
      Tests  7 passed (7)
   Duration  3.68s
```

---

## 8. Remaining Binance Audit Risks (ISTS-2.5.1 Review)

With BIN-01, BIN-02, BIN-03, BIN-07, and BIN-08 resolved, the remaining audit risks are:

1. **BIN-04 — Historical Candle Gap Classification:**
   - Binance REST Kline pagination (`/api/v3/klines` & `/fapi/v1/klines`) and historical bar backfill need formal gap classification (`RECONCILED_OHLCV_CONDITIONAL`, `RECONCILED_REST_CONFIRMED`) matching CoinDCX/Exness standards.
   - *Target Task:* ISTS-2.5.4.
2. **BIN-05 — Stale Feed Watchdog & Reconnect Recovery:**
   - Detect silent feed freezes (WebSocket connection remains open but zero updates arrive for symbol beyond stale timeout).
   - Re-establish subscriptions and trigger orderbook resync on reconnection.
   - *Target Task:* ISTS-2.5.4.
3. **BIN-06 — Time & Sales Monotonicity & Aggregated Trade Ingestion:**
   - Time & sales sorting and trade deduplication under high-throughput futures `aggTrade` spikes.
   - *Target Task:* ISTS-2.5.4 / ISTS-2.5.5.

---

## 9. Final Task Acceptance State

- **BIN-03 (Sequence Continuity & Independent Protocols):** **PASS**
- **BIN-08 (Pre-Snapshot Buffering & Generation Safety):** **PASS**
- **Buffer Capacity & Byte Overflow Invalidation:** **PASS**
- **Leak-Free Reservation Lifecycle:** **PASS**
- **Single Active Worker Bound & Controlled Resync:** **PASS**
- **Deterministic Test Suite (21/21):** **PASS**
- **Phase 2 Full Regression Suite (173/173):** **PASS**
- **Frontend Regression Suite (7/7):** **PASS**

**Final Evaluation: PASS**
