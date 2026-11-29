# ISTS-2.3.2 Implementation Report: CoinDCX Per-Instrument Queue & Byte Budget Integration

**Task Reference:** ISTS-2.3.2  
**Project Path:** `E:\Insiderview-Desktop`  
**Phase:** Phase 2 — Data Integrity (Weight: 14.00%)  
**Mode:** S/M — IMPLEMENTATION + TARGETED TESTS  
**Development Baseline:** 46.00% — STRICTLY LOCKED & SEPARATE  
**Stabilization Progress:** 11.00% — AWAITING FORMAL REVIEW / SIGN-OFF  
**Baseline Git Commit:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373` (`master`)  
**Date:** 2026-11-20

---

## 1. Executive Summary

In task **ISTS-2.3.2**, the approved and verified `AggregateByteBudgetManager` (established in ISTS-2.3.1) was integrated directly into the CoinDCX WebSocket ingestion pipeline (`backend/app/market_data/coindcx_ws.py` and `backend/app/market_data/__init__.py`). 

Previously, both CoinDCX Spot and Futures adapters ingested live Socket.IO events into a single, shared, unbounded/flat FIFO queue (`_raw_queue`). Under market bursts, high-frequency instruments (such as BTCUSDT) could flood the shared queue and trigger drop-oldest eviction, silently destroying trade events belonging to quiet instruments (such as ETHUSDT or ALTs) without attribution or accounting. Furthermore, unbuffered raw WebSocket payloads were held without an application-wide memory ceiling.

### Key Deliverables & Outcomes:
1. **Shared Dependency Injection via `MarketDataService`:** CoinDCX Spot and Futures adapters now share the exact same `AggregateByteBudgetManager` instance (enforcing the global 64 MiB application budget), while maintaining strictly isolated 1 MiB quotas per stream via `StreamKey("COINDCX", product_type, instrument_id)`.
2. **Bounded Per-Instrument Queues (`maxsize=500`):** Replaced the single shared raw queue with isolated, per-instrument queues. Up to 64 active instrument queues per adapter are supported.
3. **Cross-Instrument Eviction Immunity:** Traffic bursts on one instrument can no longer evict, delay, or corrupt trades from other instruments.
4. **Fair Round-Robin Consumer:** Replaced naive FIFO draining with a round-robin scheduler processing up to 16 events per queue per cycle, eliminating queue starvation.
5. **Drop-Oldest Eviction with Out-of-Band Incident Dispatch:** When an instrument queue fills to capacity or stream budget is exhausted, pre-eviction inspection extracts the dropped timestamp $T$ and dispatches an out-of-band `CoinDCXOverflowEvent`. The evicted byte reservation is released immediately and idempotently.
6. **Conservative System Queue (`maxsize=100`):** Unattributed or unmapped frames are routed to a dedicated system queue under `StreamKey("COINDCX", product_type, "SYSTEM")` with `attribution_confidence="UNKNOWN"`.
7. **100% Test Pass Rate:** Verified across all 15 newly authored integration tests in `backend/tests/test_coindcx_per_instrument_queues.py` alongside the complete 39-test regression suite (54/54 tests passing in 3.73s).

---

## 2. Preflight & Baseline Verification

Before code modification, the working directory and Git repository state were verified:
- **Repository Branch:** `master`
- **HEAD Commit:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373`
- **Tracked Modifications Prior to Task:** 0 diffs.
- **Untracked Additions Preserved:** `backend/app/market_data/byte_budget.py`, `backend/tests/test_market_data_byte_budget.py`, and audit markdown documents.
- **Regression Preflight Execution:** Ran existing CoinDCX unit and websocket suites (`test_phase3_1_coindcx.py`, `test_phase3_2_websocket.py`); all 25 pre-existing tests passed cleanly.

---

## 3. Integration Architecture & Class Contracts

### 3.1. Out-of-Band Incident Contract: `CoinDCXOverflowEvent`
```python
@dataclass(frozen=True)
class CoinDCXOverflowEvent:
    """Out-of-band overflow incident event dispatched when an event is dropped or rejected."""

    provider: str = "COINDCX"
    product_type: str = "SPOT"  # or "FUTURES"
    instrument_id: str | None = None
    event_name: str = ""
    dropped_timestamp_ms: int | None = None
    receive_timestamp_ms: int = 0
    queue_capacity: int = 500
    queue_occupancy: int = 0
    dropped_count: int = 1
    reason: Literal[
        "QUEUE_CAPACITY",
        "BYTE_BUDGET_EXCEEDED",
        "SYSTEM_QUEUE_CAPACITY",
        "MAX_SUBSCRIPTIONS_EXCEEDED",
    ] = "QUEUE_CAPACITY"
    attribution_confidence: Literal["CONFIRMED", "UNKNOWN", "PARTIAL"] = "CONFIRMED"
```

### 3.2. Extended Diagnostics State: `AdapterConnectionStatus`
Added active queue metrics and instrument drop counters without breaking existing consumers:
```python
class AdapterConnectionStatus(BaseModel):
    product_type: ProductTypeLiteral
    state: StreamConnectionState = "DISCONNECTED"
    endpoint: str = COINDCX_SOCKETIO_WS_URL
    sid: str | None = None
    active_subscriptions: list[str] = Field(default_factory=list)
    active_channels: list[str] = Field(default_factory=list)
    reconnect_attempts: int = 0
    last_connected_at: str | None = None
    last_message_at: str | None = None
    last_pong_at: str | None = None
    last_disconnect_ms: int | None = None
    last_error: str | None = None
    queue_size: int = 0
    queue_max_size: int = 500
    dropped_messages_count: int = 0
    stale_disconnects_count: int = 0
    active_queues_count: int = 0
    instrument_drop_counts: dict[str, int] = Field(default_factory=dict)
    unattributed_drop_count: int = 0
```

---

## 4. Aggregate Byte Budget Manager Integration

### 4.1. Shared Manager Ownership in `MarketDataService`
In `backend/app/market_data/__init__.py`:
```python
class MarketDataService:
    def __init__(
        self,
        ...,
        spot_ws: CoinDCXSpotWebSocketAdapter | None = None,
        futures_ws: CoinDCXFuturesWebSocketAdapter | None = None,
        ...,
        byte_budget: AggregateByteBudgetManager | None = None,
    ) -> None:
        ...
        self.byte_budget = byte_budget or AggregateByteBudgetManager()
        self.spot_ws = spot_ws or CoinDCXSpotWebSocketAdapter(
            trade_processor=self.trade_processor,
            on_trade_callback=self._on_live_trade,
            on_depth_callback=self._on_live_depth_event,
            on_state_change=self._on_ws_state_change,
            on_reconnected=self._on_ws_reconnected,
            byte_budget=self.byte_budget,
        )
        self.futures_ws = futures_ws or CoinDCXFuturesWebSocketAdapter(
            trade_processor=self.trade_processor,
            on_trade_callback=self._on_live_trade,
            on_depth_callback=self._on_live_depth_event,
            on_state_change=self._on_ws_state_change,
            on_reconnected=self._on_ws_reconnected,
            byte_budget=self.byte_budget,
        )
```

### 4.2. Stream Key Isolation
When `CoinDCXBaseWebSocketAdapter` acquires byte reservations:
- Spot adapter constructs: `StreamKey("COINDCX", "SPOT", instrument_id)`
- Futures adapter constructs: `StreamKey("COINDCX", "FUTURES", instrument_id)`
- System messages construct: `StreamKey("COINDCX", product_type, "SYSTEM")`

Because stream canonical IDs are distinct (`COINDCX:SPOT:BTCUSDT` vs `COINDCX:FUTURES:BTCUSDT`), each stream operates under its independent 1 MiB quota while contributing to the unified 64 MiB global ceiling.

---

## 5. Per-Instrument Queue Structure & Round-Robin Scheduling

### 5.1. Queue Topology
In `CoinDCXBaseWebSocketAdapter`:
- `self._instrument_queues: dict[str, asyncio.Queue[tuple[str, Any, int, ByteReservationHandle]]]`: Map from `instrument_id` to a dedicated `asyncio.Queue` of capacity 500 (or configured `max_queue_size`).
- `self._system_queue: asyncio.Queue[tuple[str, Any, int, ByteReservationHandle | None]]`: Dedicated system queue of capacity 100 for unattributed messages.
- Hard ceiling of `max_instrument_queues = 64`.

### 5.2. Fair Round-Robin Consumer Scheduler
The consumer loop iterates through all active instrument queues and the system queue, draining at most 16 items per cycle from each:
```python
async def _consume_queue_loop(self) -> None:
    while not self._stop_event.is_set():
        had_work = False

        # 1. Round-robin over instrument queues (at most 16 items per queue per cycle)
        for inst_id, q in list(self._instrument_queues.items()):
            count = 0
            while not q.empty() and count < 16:
                try:
                    event_name, event_payload, recv_ms, handle = q.get_nowait()
                except asyncio.QueueEmpty:
                    break
                had_work = True
                count += 1
                try:
                    await self._handle_queued_event(event_name, event_payload, recv_ms)
                except Exception as exc:
                    log_event("coindcx_ws_consumer_error", f"Error: {exc}", level=30)
                finally:
                    if handle is not None:
                        await handle.release()
                    q.task_done()

        # 2. System queue (at most 16 items per cycle)
        sys_count = 0
        while not self._system_queue.empty() and sys_count < 16:
            try:
                event_name, event_payload, recv_ms, handle = self._system_queue.get_nowait()
            except asyncio.QueueEmpty:
                break
            had_work = True
            sys_count += 1
            try:
                await self._handle_queued_event(event_name, event_payload, recv_ms)
            except Exception as exc:
                log_event("coindcx_ws_system_consumer_error", f"Error: {exc}", level=30)
            finally:
                if handle is not None:
                    await handle.release()
                self._system_queue.task_done()

        if not had_work:
            try:
                await asyncio.sleep(0.01)
            except asyncio.CancelledError:
                return
        else:
            await asyncio.sleep(0)
```

---

## 6. Drop-Oldest Eviction with Pre-Eviction Inspection & OOB Callback

### 6.1. Ingestion Sequence in `_enqueue_event`
1. **Target Subscription Resolution:**
   - If `event_name in ("new-trade", "depth-snapshot", "depth-update")`: match subscription via `_match_subscription(event_payload)`.
   - Otherwise, treat as system/unattributed.
2. **Byte Budget Reservation:**
   - Estimate payload size: `est_bytes = self._estimate_payload_bytes(event_payload)` ($\ge 256$ bytes).
   - Attempt atomic reservation: `res = self.byte_budget.try_reserve_sync(stream_key, est_bytes)`.
   - If reservation fails: drop incoming event immediately, dispatch `CoinDCXOverflowEvent(reason="BYTE_BUDGET_EXCEEDED")`, do NOT admit to queue.
3. **Queue Capacity Check:**
   - If `q.full()`:
     - Pop oldest item: `ev_name, ev_payload, ev_recv_ms, ev_handle = q.get_nowait()`.
     - Mark task done and release reservation immediately: `ev_handle.release_sync()`.
     - Extract dropped timestamp $T$ via `_extract_event_timestamp(ev_payload)`.
     - Dispatch `CoinDCXOverflowEvent(reason="QUEUE_CAPACITY", dropped_timestamp_ms=ev_ts)`.
4. **Queue Insertion:**
   - `q.put_nowait((event_name, event_payload, recv_ms, res.handle))`.

### 6.2. Fail-Safe Callback Dispatch
The overflow callback is executed asynchronously without blocking the ingestion thread. Any exception raised by the callback is caught, logged to diagnostics, and prevented from bubbling up or interrupting WebSocket frame processing.

---

## 7. Memory Bound & Leak Verification

Across all lifecycle transitions:
- **Downstream Processing:** The byte reservation handle is held throughout queue occupancy and downstream callback execution, being released strictly in `finally:`.
- **Consumer Exceptions:** Handlers raising unhandled exceptions release the reservation via `finally: await handle.release()`.
- **Consumer Task Cancellation:** If the consumer task is cancelled, any items drained have their handles released.
- **Unsubscribe:** Unsubscribing an instrument drains its queue, releases all active handles, and removes the queue.
- **Adapter Shutdown (`stop()`):** Iterates across all instrument queues and the system queue, draining every pending item and releasing every handle. Total active reservations and global reserved bytes return to exactly 0.

---

## 8. Targeted Test Suite & Full Suite Execution Evidence

### 8.1. Targeted Test Suite (`backend/tests/test_coindcx_per_instrument_queues.py`)
All 15 targeted integration scenarios were implemented and validated:

| # | Test Name | Invariant Verified | Status |
|---|---|---|:---:|
| 1 | `test_01_market_data_service_shares_byte_budget_manager` | Spot & Futures adapters share single `AggregateByteBudgetManager` | **PASS** |
| 2 | `test_02_spot_and_futures_stream_identities_isolated` | Spot and Futures StreamKeys have isolated byte quotas | **PASS** |
| 3 | `test_03_per_instrument_queue_capacity_enforced` | Queue capacity strictly caps at configured maxsize (e.g. 10) | **PASS** |
| 4 | `test_04_multiple_instruments_eviction_immunity` | Bursting BTC trades do not evict or drop ETH trades | **PASS** |
| 5 | `test_05_drop_oldest_dispatches_overflow_event_with_timestamp` | Pre-eviction inspection extracts timestamp $T$ and dispatches OOB event | **PASS** |
| 6 | `test_06_byte_budget_rejection_handled_cleanly` | Byte quota exhaustion triggers `BYTE_BUDGET_EXCEEDED` rejection | **PASS** |
| 7 | `test_07_evicted_reservations_released_exactly_once` | Evicted handles are released idempotently; budget restored | **PASS** |
| 8 | `test_08_reservation_held_through_processing_completion` | Reservation remains active from queueing through downstream handler completion | **PASS** |
| 9 | `test_09_consumer_exception_releases_reservation` | Downstream handler exceptions do not leak reservations | **PASS** |
| 10 | `test_10_consumer_cancellation_releases_all_reservations` | Cancellation drains queued handles without byte budget leaks | **PASS** |
| 11 | `test_11_round_robin_fairness_interleaves_streams` | 16-item per-queue cycles prevent stream starvation | **PASS** |
| 12 | `test_12_fifo_ordering_strictly_preserved` | Strict intra-stream FIFO timestamp ordering | **PASS** |
| 13 | `test_13_unattributed_events_route_to_system_queue` | Unmapped frames route to system queue with `UNKNOWN` attribution | **PASS** |
| 14 | `test_14_clean_shutdown_zero_reservation_leaks` | Adapter shutdown leaves budget manager at exactly 0 bytes | **PASS** |
| 15 | `test_15_overflow_callback_exception_does_not_crash_ingestion` | Callback errors are caught; ingestion continues unhampered | **PASS** |

### 8.2. Comprehensive Suite Execution Output
```
backend/tests/test_coindcx_per_instrument_queues.py ...............      [ 27%]
backend/tests/test_market_data_byte_budget.py ..............              [ 53%]
backend/tests/test_phase3_1_coindcx.py ...............                   [ 83%]
backend/tests/test_phase3_2_websocket.py ..........                      [100%]

============================= 54 passed in 3.73s ==============================
```

---

## 9. Git Diff & Change Surface Analysis

`git status -s` and `git diff --stat` confirm that changes were strictly isolated to the CoinDCX ingestion path:
```
 M backend/app/market_data/__init__.py   |  10 +
 M backend/app/market_data/coindcx_ws.py | 435 +++++++++++++++++++++++++++++++---
 2 files changed, 410 insertions(+), 35 deletions(-)
```

- **Files Touched (Tracked):** Exactly 2 files.
- **Untracked Additions:** `backend/tests/test_coindcx_per_instrument_queues.py`, `backend/app/market_data/byte_budget.py`, `backend/tests/test_market_data_byte_budget.py`.
- **Zero Modificiations To:** `binance/ws.py`, `exness/live.py`, `footprint_engine.py`, `candle_engine.py`, SQLite schemas, or frontend UI.

---

## 10. Phase 2 Stabilization Progress & Remaining Roadmap

### 10.1. Progress Accounting
- **Phase 0:** 3.00% (Completed & Accepted)
- **Phase 1:** 8.00% (Completed & Accepted)
- **Phase 2 (Data Integrity — Total Weight: 14.00%):**
  - ISTS-2.1: Tick loss & footprint audit (Completed & Accepted)
  - ISTS-2.2: Queue overflow remediation design suite (Completed & Accepted)
  - ISTS-2.3.1: Aggregate byte budget manager implementation (Completed & Verified)
  - ISTS-2.3.2: CoinDCX per-instrument queue & budget integration (Completed & Verified)
- **Current Official Stabilization Progress:** **11.00%** (Remains strictly locked awaiting user review and sign-off).
- **Development Baseline:** **46.00%** (Strictly Separate & Locked).

### 10.2. Next Planned Tasks in Phase 2
- **ISTS-2.3.3:** Out-of-band overflow accumulator service & persistence model (generation-based atomic snapshots to SQLite).
- **ISTS-2.3.4:** Integrity status propagation across Candle and Footprint engines (`NO_KNOWN_LOCAL_LOSS`, `DETECTED_LOCAL_OVERFLOW`, `DISCONNECT_GAP`, etc.).
