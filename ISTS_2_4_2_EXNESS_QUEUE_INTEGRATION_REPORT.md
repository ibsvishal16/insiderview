# ISTS-2.4.2 — Exness Bounded Quote Queue & Byte Budget Integration Report

**Project:** Insiderview Desktop  
**Project Path:** `E:\Insiderview-Desktop`  
**Baseline Commit:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373` (`master`)  
**Phase:** Phase 2 — Data Integrity (Weight: 14.00%)  
**Mode:** S/M — Implementation + Targeted Unit Tests  
**Development Baseline:** 46.00% — LOCKED  
**Current Stabilization Progress:** 11.00% — LOCKED (strictly unchanged awaiting full Phase 2 completion)

---

## Executive Summary

Task ISTS-2.4.2 successfully remediates five critical defects identified in the ISTS-2.4.1 live quote ingestion audit:
1. **EXN-01 (Phantom Unconsumed Quote Queue Memory Leak):** Eliminated the dead 2,000-item `_quote_queue` and replaced it with a functioning, isolated per-instrument bounded queue pipeline.
2. **EXN-02 (Dead Dropped-Message Counter):** Connected `droppedMessagesCount` directly to the per-instrument and budget eviction pathways. Every dropped quote now increments `_dropped_count` and per-instrument counters exactly once.
3. **EXN-04 (WebSocket Read Loop Blocking):** Decoupled the WebSocket read loop from downstream candle aggregation, persistence, and UI broadcast. The read loop executes non-blocking `enqueue_raw_quote()` in under 1 millisecond, delegating heavy processing to an asynchronous consumer worker task.
4. **EXN-07 (Multi-Symbol Starvation):** Implemented isolated per-instrument queues (capacity 500) and fair round-robin scheduling (bounded batches of 16 items per symbol per cycle). High quote rates on EURUSD cannot starve or drop GBPUSD quotes.
5. **EXN-08 (Byte Budget Bypass):** Injected the exact SAME application-wide `AggregateByteBudgetManager` instance used by CoinDCX. Byte reservations occur atomically before queue admission under `StreamKey("EXNESS", "FOREX", instrument_id)` and remain active through downstream processing.

All 15 targeted integration tests in `test_exness_bounded_queues.py` passed with 100% success (0.50s), and the entire regression suite (62 tests across CoinDCX byte budget, overflow propagation, durability, and Exness historical/live engines) passed without a single failure.

---

## 1. Preflight and Git Status

### Preflight Verification
- **Branch:** `master`
- **HEAD Commit:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373`
- **Zero Background Tasks:** All background tasks clean.
- **Working Tree Preservation:** All user files and existing CoinDCX / Phase 2 modifications remained completely untouched and preserved.

### Git Status Summary
```
Modified files (working directory):
  backend/app/db/__init__.py
  backend/app/market_data/__init__.py
  backend/app/market_data/candle_engine.py
  backend/app/market_data/coindcx_ws.py
  backend/app/market_data/exness/__init__.py
  backend/app/market_data/exness/live.py
  backend/app/market_data/exness/provider.py
  backend/app/market_data/footprint_engine.py
  src/chart-engine/footprint.ts
  src/components/chart/CandlestickChartWorkspace.tsx
  src/components/chart/FootprintCanvasOverlay.tsx
  src/components/chart/OhlcHeader.tsx
  src/types/market.ts

Untracked files (new tests and deliverables):
  backend/tests/test_exness_bounded_queues.py
  backend/tests/test_coindcx_persistence_durability.py
  backend/tests/test_coindcx_overflow_data_quality_closure.py
  backend/tests/test_coindcx_overflow_data_quality.py
  backend/tests/test_coindcx_per_instrument_queues.py
  backend/tests/test_market_data_byte_budget.py
  backend/app/market_data/byte_budget.py
  ISTS_2_4_2_EXNESS_QUEUE_INTEGRATION_REPORT.md
  ISTS_2_4_1_EXNESS_QUOTE_INTEGRITY_AUDIT.md
  ISTS_2_3_3B_PERSISTENCE_DURABILITY_ACCEPTANCE_REPORT.md
```

---

## 2. Phantom Queue Finding & Correction (EXN-01)

### Finding
In `backend/app/market_data/exness/live.py`, `self._quote_queue = asyncio.Queue(maxsize=2000)` was instantiated and quotes were inserted via `put_nowait()`. However, no coroutine, worker, or consumer ever called `get()` on this queue. Once filled to 2,000 items, the queue evicted quotes into the void while synchronous downstream processing proceeded regardless, pinning memory and rendering queue metrics meaningless.

### Correction
The phantom queue was completely removed from the ingestion path and replaced with:
1. `_instrument_queues: dict[str, asyncio.Queue[tuple[dict[str, Any], ByteReservationHandle | None, int]]]`: Bounded per-instrument queues holding raw payload, byte reservation handle, and receive timestamp.
2. `_system_queue`: Bounded queue (capacity 100) for unattributed, malformed, or system frames.
3. `_consumer_task`: Dedicated round-robin consumer worker running `_consume_queue_loop()`.
4. Backward-compatible synthetic property `@property def _quote_queue(self)` to safeguard any legacy inspection callers without creating unconsumed memory buffers.

Quotes are processed **exactly once**, completely eliminating double-processing and unconsumed pinned references.

---

## 3. Shared AggregateByteBudgetManager Integration (EXN-08)

### Shared Injection Path
- In `MarketDataService.__init__`, `self.byte_budget = byte_budget or AggregateByteBudgetManager()` is initialized first.
- `self.byte_budget` is passed directly into `ExnessProvider(config=..., byte_budget=self.byte_budget)`.
- `ExnessProvider` passes `byte_budget` down to `ExnessLiveMarketData(config=..., auth_service=..., byte_budget=self.byte_budget)`.
- In `_wire_exness_callbacks()`, the instance is verified and wired. CoinDCX Spot, CoinDCX Futures, and Exness share the **identical** 64 MiB application-wide budget.

```mermaid
flowchart TD
    MDS[MarketDataService] -->|injects byte_budget| BBM[AggregateByteBudgetManager<br/>Global: 64 MiB]
    MDS -->|shared instance| CDCX_S[CoinDCX Spot Adapter]
    MDS -->|shared instance| CDCX_F[CoinDCX Futures Adapter]
    MDS -->|shared instance| EXN_P[ExnessProvider]
    EXN_P -->|shared instance| EXN_L[ExnessLiveMarketData]
    CDCX_S --> BBM
    CDCX_F --> BBM
    EXN_L --> BBM
```

### Stream Identity
Exness reservations use a completely partitioned `StreamKey`:
- `provider`: `"EXNESS"`
- `product_type`: `"FOREX"`
- `instrument_id`: `"EXNESS:FOREX:{SYMBOL}"` (or `"SYSTEM"` for unparseable frames)
- **Canonical ID:** `EXNESS:FOREX:EXNESS:FOREX:EURUSD`

This prevents any cross-provider collision between Exness Forex and CoinDCX crypto streams.

### Reservation Lifecycle
- **Before Queue Admission:** Raw frame bytes (`len(raw_payload)`) are reserved atomically via `self.byte_budget.try_reserve_sync(stream_key, est_bytes)`.
- **In-Flight Retention:** The reservation handle remains active while the quote sits in the instrument queue and while downstream candle formation / UI broadcast executes.
- **Release on Ownership Completion:** Released in `finally:` block of `_consume_queue_loop()` via `await handle.release()`.
- **Release on Eviction / Rejection:** If queue is full, the evicted item's handle is released immediately via `ev_handle.release_sync()` before dropping.
- **Release on Unsubscribe:** Unsubscribing a symbol drains its queue and releases all active reservation handles.
- **Release on Adapter Stop:** `await adapter.stop()` drains all queues and releases every active reservation handle.

---

## 4. Per-Instrument Queue Design & Round-Robin Fairness (EXN-07)

### Queue Architecture
- Bounded per-instrument queues: max 500 quotes per Forex symbol (`max_instrument_queue_size = 500`).
- Maximum concurrent instrument queues: 64 (`max_instrument_queues = 64`).
- FIFO ordering strictly preserved within each instrument queue.

### Fair Scheduler Specification
- Consumer loop (`_consume_queue_loop`) iterates across all active instrument queues.
- In each round-robin cycle, at most **16 quotes** are dequeued per instrument queue (`max_per_queue = 16`).
- System queue is similarly serviced with a 16-item limit.
- If no work is available, consumer yields via `await asyncio.sleep(0.01)`.
- **Result:** High quote bursts on EURUSD cannot starve GBPUSD or USDJPY. Each symbol receives deterministic, bounded, fair CPU time.

---

## 5. Overflow Accounting & Data-Quality Propagation (EXN-02)

### Drop Accounting
- Counter `_dropped_count` and `instrumentDropCounts[inst_id]` increment **exactly once** per dropped or evicted quote.
- Drops are categorized into:
  - `QUEUE_CAPACITY`: Oldest item in a full queue evicted to accommodate a newer quote.
  - `BYTE_BUDGET_EXCEEDED`: Global budget (64 MiB) or stream quota (1 MiB) reached.
  - `SYSTEM_QUEUE_CAPACITY`: Unattributed queue full.
  - `MAX_SUBSCRIPTIONS_EXCEEDED`: More than 64 instrument queues attempted.

### Typed Overflow Event
When a drop occurs, `ExnessQuoteOverflowEvent` is constructed and queued to an internal notification queue:
```python
@dataclass(frozen=True)
class ExnessQuoteOverflowEvent:
    provider: str = "EXNESS"
    product_type: str = "FOREX"
    instrument_id: str | None = None
    dropped_timestamp_ms: int | None = None
    receive_timestamp_ms: int = 0
    queue_capacity: int = 500
    queue_occupancy: int = 0
    dropped_count: int = 1
    reason: Literal["QUEUE_CAPACITY", "BYTE_BUDGET_EXCEEDED", "SYSTEM_QUEUE_CAPACITY", "MAX_SUBSCRIPTIONS_EXCEEDED"]
    attribution_confidence: Literal["CONFIRMED", "UNKNOWN", "MISSING_TIMESTAMP"] = "CONFIRMED"
    integrity_status: str = "DEGRADED_LOCAL_OVERFLOW"
```

### MarketDataService Propagation
In `MarketDataService._on_exness_overflow`:
- If `attribution_confidence == "UNKNOWN"` or timestamp is missing/invalid: records `stream_incident` in SQLite `application_metadata` under `stream_incident:EXNESS:FOREX:{receive_ts}` with status `DEGRADED_UNKNOWN_ATTRIBUTION`.
- If confirmed: marks affected active forming bars in memory with `dataQuality="DEGRADED_LOCAL_OVERFLOW"`, `completenessStatus="DEGRADED_LOCAL_OVERFLOW"`, `hasIncompleteVolume=True`, `has_missing_data=True`, updates Tier-1 LRU cache, stages to `_pending_degraded_candles`, and broadcasts degraded candle updates to UI.

---

## 6. WebSocket Decoupling Evidence (EXN-04)

### Decoupled Read Path
In `_ws_loop()`:
```python
async for message in ws:
    if not self._is_running:
        break
    try:
        msg_bytes = len(message.encode("utf-8")) if isinstance(message, str) else len(message)
        data = json.loads(message)
        if isinstance(data, dict) and ("bid" in data or "ask" in data):
            self.enqueue_raw_quote(data, raw_bytes=msg_bytes)
        elif isinstance(data, list):
            for item in data:
                if isinstance(item, dict) and ("bid" in item or "ask" in item):
                    self.enqueue_raw_quote(item)
    except Exception as exc:
        log_event("exness_ws_msg_parse_error", str(exc), level=30)
```

### Verification
In `test_slow_downstream_work_does_not_block_websocket_reception`:
- A mock downstream callback was configured with an artificial 0.5-second `asyncio.sleep()`.
- Subsequent `enqueue_raw_quote()` calls returned in **under 0.001 seconds** (total burst time < 0.05s).
- The WebSocket reading loop never stalls on database flushes, slow UI clients, or chart render callbacks.

---

## 7. Forex OTC Volume Semantics Preservation

Throughout the integration, Forex quote honesty is strictly preserved:
- `ExnessQuoteTick.volume` remains `None` (never fabricated).
- `volumeAvailable` remains `False` on all forming and closed bars.
- `volumeUnit` remains `"Unavailable (Forex OTC Quotes)"`.
- Quotes are **never** passed to `LiveTradeProcessor` or `FootprintAggregatorEngine`.
- Quote updates are never converted into synthetic volume or delta.

---

## 8. Test Execution and Verification

### Targeted Exness Queue Suite (`backend/tests/test_exness_bounded_queues.py`)
Command:
```powershell
backend\.venv\Scripts\python.exe -m pytest backend/tests/test_exness_bounded_queues.py -v
```
Results:
```
backend/tests/test_exness_bounded_queues.py::test_exness_uses_same_manager_instance_as_coindcx PASSED [  6%]
backend/tests/test_exness_bounded_queues.py::test_exness_stream_identity_is_distinct PASSED [ 13%]
backend/tests/test_exness_bounded_queues.py::test_per_instrument_queue_capacity_enforced PASSED [ 20%]
backend/tests/test_exness_bounded_queues.py::test_no_cross_symbol_eviction PASSED [ 26%]
backend/tests/test_exness_bounded_queues.py::test_round_robin_fairness PASSED [ 33%]
backend/tests/test_exness_bounded_queues.py::test_fifo_ordering PASSED [ 40%]
backend/tests/test_exness_bounded_queues.py::test_dropped_counter_increments_exactly_once PASSED [ 46%]
backend/tests/test_exness_bounded_queues.py::test_typed_overflow_event_generated PASSED [ 53%]
backend/tests/test_exness_bounded_queues.py::test_reservation_remains_active_while_processing PASSED [ 60%]
backend/tests/test_exness_bounded_queues.py::test_cancellation_releases_reservations PASSED [ 66%]
backend/tests/test_exness_bounded_queues.py::test_consumer_exceptions_do_not_leak_reservations PASSED [ 73%]
backend/tests/test_exness_bounded_queues.py::test_adapter_shutdown_releases_pending_reservations PASSED [ 80%]
backend/tests/test_exness_bounded_queues.py::test_slow_downstream_work_does_not_block_websocket_reception PASSED [ 86%]
backend/tests/test_exness_bounded_queues.py::test_unknown_instrument_attribution_handled_conservatively PASSED [ 93%]
backend/tests/test_exness_bounded_queues.py::test_forex_volume_unavailable_semantics_preserved PASSED [100%]

============================= 15 passed in 0.50s ==============================
```

### Full Regression Suite
Command:
```powershell
backend\.venv\Scripts\python.exe -m pytest backend/tests/test_phase4_1_exness.py backend/tests/test_exness_universal_candle_engine.py backend/tests/test_market_data_byte_budget.py backend/tests/test_coindcx_per_instrument_queues.py backend/tests/test_coindcx_overflow_data_quality.py backend/tests/test_coindcx_persistence_durability.py -v
```
Results:
```
======================== 62 passed, 1 warning in 2.17s ========================
```

---

## 9. Remaining EXN Audit Findings (Not in ISTS-2.4.2 Scope)

As mandated by Section 8 & 9 of the ISTS-2.4.2 specification, the following findings identified in ISTS-2.4.1 are deferred to subsequent Phase 2 tasks:
- **EXN-03 (Missing Stale Heartbeat Watchdog):** Reconnect timer based on silence intervals.
- **EXN-05 (Out-of-Order Timestamp Overwrite Risk):** Monotonic timestamp guards on forming candles.
- **EXN-06 (No Reconnect Gap Detection):** Historical REST gap backfill on WebSocket reconnect.
- **EXN-09 (Duplicate Quote Filtering):** Deduplication cache for tick spikes.
- **EXN-10 (Lack of Persistence Durability Verification):** Comprehensive cold-reopen verification across system restarts for Forex.

---

## 10. Status and Progress Lock

- **Stabilization Progress:** **11.00%** (STRICTLY LOCKED; awaiting full Phase 2 completion)
- **Development Baseline:** **46.00%** (LOCKED)
- **Git Commits/Resets/Amends:** Zero commits performed. All changes reside cleanly in the local working directory.
- **Acceptance:** **PASS** on all ISTS-2.4.2 criteria.
