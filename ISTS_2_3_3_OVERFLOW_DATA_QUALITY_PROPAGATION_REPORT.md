# ISTS-2.3.3 — CoinDCX Overflow Data-Quality Propagation Report

**Project:** Insiderview Desktop  
**Project Path:** `E:\Insiderview-Desktop`  
**Phase:** Phase 2 — Data Integrity (Total Phase Weight: 14.00%)  
**Mode:** S/M — IMPLEMENTATION + TARGETED REGRESSION TESTS  
**Baseline Git Commit:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373` (`master`)  
**Development Baseline:** 46.00% — LOCKED  
**Current Stabilization Progress:** 11.00% — LOCKED (Awaiting formal user review and sign-off)  
**Deliverable Path:** `E:\Insiderview-Desktop\ISTS_2_3_3_OVERFLOW_DATA_QUALITY_PROPAGATION_REPORT.md`  

---

## 1. Executive Summary

ISTS-2.3.3 completes the end-to-end data-quality propagation path designed in ISTS-2.2 and prepared in ISTS-2.3.1 and ISTS-2.3.2. 

Prior to ISTS-2.3.3, if a WebSocket trade was evicted or rejected due to queue capacity or memory budget constraints, downstream aggregation engines (`RealTimeCandleEngine` and `FootprintAggregatorEngine`) continued calculating OHLCV and footprint clusters as if all trades were completely received. This silently corrupted total traded volume, bid/ask volume clusters, delta profiles, and candle completion flags.

ISTS-2.3.3 establishes the complete degradation path:
$$\text{CoinDCX Adapter} \longrightarrow \text{CoinDCXOverflowEvent} \longrightarrow \text{MarketDataService} \longrightarrow \begin{cases} \text{RealTimeCandleEngine} \\ \text{FootprintAggregatorEngine} \\ \text{SQLite WAL Persistence} \\ \text{WebSocket / UI Broadcast} \end{cases}$$

### Key Engineering Guarantees Delivered:
1. **Zero Silent Volume Loss:** Any local trade drop immediately transitions forming and closed candle buckets to `hasIncompleteVolume = True` / `dataQuality = "DEGRADED_LOCAL_OVERFLOW"` and footprint buckets to `has_missing_data = True` / `completeness_status = "DEGRADED_LOCAL_OVERFLOW"`.
2. **Temporal Finality Preserved:** Closed candles retain temporal completeness (`isComplete = True`), accurately reflecting that the time boundary has elapsed, while honestly signaling degraded volume fidelity (`hasIncompleteVolume = True`).
3. **Irreversible State Machine:** Once a candle or footprint bucket is marked degraded, subsequent live trade arrivals, candle closures, and rollbacks cannot clear or overwrite the degraded state.
4. **Conservative Unknown-Attribution Handling:** When dropped frames cannot be mapped to a specific symbol or instrument (`attribution_confidence = "UNKNOWN"`), the pipeline broadcasts a system-level overflow incident without fabricating instruments or corrupting unrelated series.
5. **Fault-Tolerant Propagation:** Database write errors and WebSocket client transmission failures are safely isolated. An I/O error during persistence or UI dispatch never rolls back or cancels in-memory degradation.
6. **Zero Tick Reconstruction Claims:** At no point does the system claim to invent or reconstruct missing trades; degradation is marked honestly and durably.

---

## 2. Preflight & Baseline Verification

Before implementation, Git working-tree status and baseline consistency were verified:

- **Branch:** `master`
- **Baseline Commit:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373`
- **Scope Isolation:** Only CoinDCX data paths, aggregation engines, and database managers were modified. Binance, Exness, frontend presentation layers, and master tracker progress remained untouched.
- **Python Environment:** Python 3.12.10 venv at `backend\.venv\Scripts\python.exe`.

---

## 3. Overflow Event Wiring & Bounded Handling

In `backend/app/market_data/__init__.py`, `MarketDataService` was updated to wire the overflow callback into both Spot and Futures WebSocket adapters:

```python
self.spot_ws = CoinDCXWebSocketAdapter(
    product_type="SPOT",
    on_trade_callback=self._on_live_trade,
    on_gap_callback=self._on_live_gap,
    on_overflow_callback=self._on_coindcx_overflow,
    byte_budget_manager=self.byte_budget_manager,
)
self.futures_ws = CoinDCXWebSocketAdapter(
    product_type="FUTURES",
    on_trade_callback=self._on_live_trade,
    on_gap_callback=self._on_live_gap,
    on_overflow_callback=self._on_coindcx_overflow,
    byte_budget_manager=self.byte_budget_manager,
)
```

### Handler Implementation (`_on_coindcx_overflow`)
When an overflow event occurs:
1. **Unknown Attribution Handling:**
   If `event.instrument_id is None` or `event.attribution_confidence == "UNKNOWN"`:
   - A `stream_overflow_incident` broadcast is emitted to the WebSocket manager containing `attribution_confidence: "UNKNOWN"`, `reason: event.reason`, and `integrityStatus: "UNKNOWN_ATTRIBUTION"`.
   - No individual candle or footprint series is arbitrarily degraded.
2. **Identifiable Overflow Handling:**
   If `event.instrument_id` is present:
   - **RealTimeCandleEngine:** Synchronously calls `candle_engine.mark_local_overflow(event.instrument_id, event.dropped_timestamp_ms)`.
   - **FootprintAggregatorEngine:** Synchronously calls `footprint_engine.mark_local_overflow(event.instrument_id, event.dropped_timestamp_ms)`.
   - **Runtime Cache:** Degraded candle dictionaries in `_runtime_cache` are updated in place with `hasIncompleteVolume = True`, `dataQuality = "DEGRADED_LOCAL_OVERFLOW"`, and `source = source + "_DEGRADED_LOCAL_OVERFLOW"`.
   - **SQLite WAL Persistence:** Degraded candles are persisted asynchronously with `upsert=True` via `_runtime_db.insert_candle()`. Footprint dirty buckets are flushed via `_schedule_footprint_flush()`.
   - **WebSocket Broadcast:** Dispatches `live_candle_update`, `live_footprint_update`, and `stream_overflow_incident` notifications to connected UI clients.
   - **Bounded Coalescing:** Background footprint flushes are coalesced with a debounce timer (`_footprint_flush_task`), preventing unbound task spawning during high-frequency eviction bursts.

---

## 4. RealTimeCandleEngine Degradation & Temporal Finality

In `backend/app/market_data/candle_engine.py`:

### `mark_local_overflow` Method
```python
def mark_local_overflow(
    self,
    instrument_id: str,
    timestamp_ms: int,
    timeframe: str | None = None,
) -> list[dict[str, Any]]:
```
- Locates all registered timeframes for `instrument_id`.
- Computes exact bucket open: `bucket_open_ms = compute_utc_bucket_start_ms(timestamp_ms, tf)`.
- Updates forming candle or historical closed candle matching `bucket_open_ms`.
- Sets `hasIncompleteVolume = True`.
- Sets `dataQuality = "DEGRADED_LOCAL_OVERFLOW"`.
- Appends `_DEGRADED_LOCAL_OVERFLOW` to `source`.

### Preservation of Temporal Finality
`isComplete` strictly represents temporal elapsed time boundaries, whereas `hasIncompleteVolume` represents volume completeness:
```python
# Upon rollover closing candle:
if prev_candle is not None and not prev_candle.is_complete:
    prev_candle.is_complete = True
    # If already marked degraded, preserve hasIncompleteVolume and DEGRADED source
    if prev_candle.has_incomplete_volume or "LOCAL_OVERFLOW" in prev_candle.source:
        prev_candle.has_incomplete_volume = True
        if "LOCAL_OVERFLOW" not in prev_candle.source:
            prev_candle.source = f"{prev_candle.source}_DEGRADED_LOCAL_OVERFLOW"
```
Subsequent live trades updating a degraded forming candle preserve `hasIncompleteVolume = True` and cannot overwrite it back to `False`.

---

## 5. FootprintAggregatorEngine Degradation & Irreversibility

In `backend/app/market_data/footprint_engine.py`:

### `mark_local_overflow` Method
```python
def mark_local_overflow(
    self,
    instrument_id: str,
    timestamp_ms: int,
    timeframe: str | None = None,
) -> list[dict[str, Any]]:
```
- Locates all matching series for `instrument_id`.
- Computes bucket boundary: `bucket_open_ms = compute_utc_bucket_start_ms(timestamp_ms, state.timeframe)`.
- Sets `bucket.has_missing_data = True`.
- Sets `bucket.completeness_status = "DEGRADED_LOCAL_OVERFLOW"`.
- Marks bucket dirty in `_dirty_statuses` and clusters dirty in `_dirty_clusters` for batch SQLite WAL synchronization.

### Irreversible State Transition
In `apply_trade`:
- When rollover occurs, previous open buckets are checked:
  ```python
  if prev_bucket.completeness_status == "DEGRADED_LOCAL_OVERFLOW":
      # Retain DEGRADED_LOCAL_OVERFLOW explicitly across rollover!
      pass
  ```
- When subsequent trades match an existing degraded bucket:
  ```python
  if bucket.completeness_status == "DEGRADED_LOCAL_OVERFLOW" or bucket.has_missing_data:
      # Irreversible degradation: subsequent trades never restore complete status
      bucket.has_missing_data = True
      if bucket.completeness_status == "COMPLETE_LIVE":
          bucket.completeness_status = "DEGRADED_LOCAL_OVERFLOW"
  ```

---

## 6. Retroactive Closed-Bar Behavior

When a trade is dropped right after a candle boundary has crossed (e.g., delayed arrival or burst during rollover), the dropped trade's timestamp belongs to an already-closed bar.

1. **Footprint Buckets:** If `bucket.is_complete == True`, `mark_local_overflow` still marks `has_missing_data = True` and `completeness_status = "DEGRADED_LOCAL_OVERFLOW"`. The bar remains `is_complete == True`.
2. **Candles:** If `candle.is_complete == True`, `mark_local_overflow` still marks `has_incomplete_volume = True` and `dataQuality = "DEGRADED_LOCAL_OVERFLOW"`. The bar remains `is_complete == True`.
3. **Integrity Contract:** Temporal boundaries are irrevocable once elapsed, but volume fidelity is retroactively degraded upon discovery of data loss.

---

## 7. SQLite Persistence & Application Restart Durability Evidence

In SQLite schema v2:
- `candles` table records `source` containing `_DEGRADED_LOCAL_OVERFLOW`.
- `footprint_candle_status` table records `completeness_status = 'DEGRADED_LOCAL_OVERFLOW'` and `has_missing_data = 1`.
- `footprint_candle_status` uses `ON CONFLICT DO UPDATE SET has_missing_data = MAX(footprint_candle_status.has_missing_data, excluded.has_missing_data)`. Once degraded in SQLite, it can never revert to 0.

### Restart Verification Test (`test_09`):
1. Ingested live trades and triggered `CoinDCXOverflowEvent`.
2. Flushed footprint and candle batches to SQLite WAL.
3. Closed database connection `db.close()`.
4. Reopened fresh `DatabaseManager(db_file)` instance (simulating complete application restart).
5. Queried `get_footprint_candles` and `get_candles`:
   - `reloaded_fp[0]["hasMissingData"] == True`
   - `reloaded_fp[0]["completenessStatus"] == "DEGRADED_LOCAL_OVERFLOW"`
   - `reloaded_candles[0]["source"]` contains `LOCAL_OVERFLOW`

Degradation is durable across cold process restarts.

---

## 8. WebSocket Broadcast & UI Notification Resilience

In `backend/app/market_data/__init__.py`:
- All WebSocket calls are wrapped in defensive `try...except` blocks:
  ```python
  if self._runtime_ws_manager:
      try:
          await self._runtime_ws_manager.broadcast("stream_overflow_incident", incident_payload)
      except Exception as ws_err:
          log_event("coindcx_overflow_broadcast_error", ...)
  ```
- If a client disconnects or the WebSocket channel throws `RuntimeError`, in-memory degradation is **never rolled back or undone**.
- If SQLite throws `IOError` / database locked, in-memory degradation is **never rolled back or undone**.

---

## 9. Targeted Regression Test Results

A comprehensive targeted regression suite (`backend/tests/test_coindcx_overflow_data_quality.py`) covering all 14 required failure and edge scenarios was authored and verified:

| # | Test Scenario | Verified Invariant | Result |
|---|---|---|---|
| **01** | `test_01_identifiable_overflow_degrades_exact_footprint_bucket` | Exact footprint bucket marked degraded without bleeding into others | **PASSED** |
| **02** | `test_02_overflow_degrades_exact_forming_candle` | Exact forming candle marked degraded, forming state preserved | **PASSED** |
| **03** | `test_03_already_closed_footprint_retroactively_degraded` | Closed footprint retroactively degraded, temporal finality preserved | **PASSED** |
| **04** | `test_04_already_closed_candle_retains_temporal_finality` | Closed candle retroactively degraded, `isComplete=True` retained | **PASSED** |
| **05** | `test_05_multiple_active_timeframes_degraded` | Dropped event degrades 1m, 5m, 1h buckets simultaneously | **PASSED** |
| **06** | `test_06_unknown_attribution_handled_conservatively` | Unattributed drops do not degrade arbitrary instrument series | **PASSED** |
| **07** | `test_07_repeated_overflow_events_are_idempotent` | Repeated overflow drops are coalesced idempotently | **PASSED** |
| **08** | `test_08_subsequent_trades_do_not_clear_degraded_state` | Later trade arrivals cannot clear degraded status | **PASSED** |
| **09** | `test_09_sqlite_persistence_retains_degradation_after_restart` | Degradation survives cold database restart in SQLite | **PASSED** |
| **10** | `test_10_database_write_failure_does_not_undo_in_memory_degradation` | DB write error leaves in-memory degradation intact | **PASSED** |
| **11** | `test_11_websocket_serialization_includes_canonical_status` | Emits `stream_overflow_incident`, `live_candle_update`, `live_footprint_update` | **PASSED** |
| **12** | `test_12_ui_notification_failure_does_not_undo_degradation` | WebSocket delivery failure leaves in-memory degradation intact | **PASSED** |
| **13** | `test_13_candle_input_compatibility` | Pydantic `CandleInput` validation passes with degraded source string | **PASSED** |
| **14** | `test_14_existing_footprint_regression` | Standard non-overflow footprint aggregation math unaffected | **PASSED** |

### Complete Test Suite Execution:
```powershell
backend\.venv\Scripts\python.exe -m pytest backend/tests/test_coindcx_overflow_data_quality.py backend/tests/test_coindcx_per_instrument_queues.py backend/tests/test_market_data_byte_budget.py backend/tests/test_phase3_1_coindcx.py backend/tests/test_phase3_2_websocket.py -v
============================= 68 passed in 3.64s ==============================
```

---

## 10. Git Status, Scope Compliance & Phase 2 Next Steps

### Git Status
```
M  backend/app/db/__init__.py
M  backend/app/market_data/__init__.py
M  backend/app/market_data/candle_engine.py
M  backend/app/market_data/coindcx_ws.py
M  backend/app/market_data/footprint_engine.py
?? backend/app/market_data/byte_budget.py
?? backend/tests/test_coindcx_overflow_data_quality.py
?? backend/tests/test_coindcx_per_instrument_queues.py
?? backend/tests/test_market_data_byte_budget.py
?? ISTS_2_3_3_OVERFLOW_DATA_QUALITY_PROPAGATION_REPORT.md
```

### Scope Compliance
- Zero edits to Binance adapter (`backend/app/market_data/binance/ws.py`).
- Zero edits to Exness adapter (`backend/app/market_data/exness/live.py`).
- Zero edits to frontend presentation components.
- Zero Git commits, resets, or amends performed.
- Zero changes to `INSIDERVIEW_STABILIZATION_MASTER_TRACKER.md`.
- Current Stabilization Progress remains strictly locked at **11.00%**.

### Recommended Next Steps for Phase 2:
1. **User Sign-Off on ISTS-2.3.1, ISTS-2.3.2, and ISTS-2.3.3:** Present all three implementation deliverables for review.
2. **ISTS-2.4 (Exness Tick Ingestion Integrity Audit & Remediation):** Apply byte budget and queue overflow safeguards to Exness live market data.
3. **ISTS-2.5 (Binance Queue Overflow Protection & Integration):** Wire byte budget and per-stream queue management to Binance WebSocket ingestion.
