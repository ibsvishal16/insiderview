# ISTS-2.3.3A — Data-Quality Contract, Persistence Retry & UI Verification Report

**Project:** Insiderview Desktop  
**Project Path:** `E:\Insiderview-Desktop`  
**Phase:** Phase 2 — Data Integrity (Total Phase Weight: 14.00%)  
**Mode:** XS/S — TARGETED CORRECTIVE IMPLEMENTATION + TESTS  
**Baseline Git Commit:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373` (`master`)  
**Development Baseline:** 46.00% — LOCKED  
**Current Stabilization Progress:** 11.00% — LOCKED (Pending final Phase 2 gate review; no progress manufactured)  
**Deliverable Path:** `E:\Insiderview-Desktop\ISTS_2_3_3A_DATA_QUALITY_CLOSURE_REPORT.md`  

---

## 1. Executive Summary & Honest Completion Wording

ISTS-2.3.3A closes all four engineering review acceptance gaps from ISTS-2.3.3, delivering canonical integrity contract compliance, resilient persistence retries, deterministic invalid/missing timestamp handling, and end-to-end frontend warning verification.

### Honest Completion Attestation
> **"No known local queue loss remains silently unflagged when attribution is available."**

At no point does the system manufacture synthetic ticks, fabricate event timestamps, or claim zero exchange-level data loss. All local drops are explicitly accounted for and surfaced with canonical degradation semantics.

---

## 2. Files Modified

| Component | File Path | Scope of Changes |
|---|---|---|
| **Integrity Contract & Service** | `backend/app/market_data/__init__.py` | Enforced 7-state canonical integrity enum; separated `incidentType` (`LOCAL_QUEUE_OVERFLOW`) from `integrityStatus`; added `_pending_degraded_candles` stage and `flush_degraded_candles()`; wired `requeue_dirty_batches()` on footprint DB exception. |
| **Candle Engine** | `backend/app/market_data/candle_engine.py` | Added safe guard in `mark_local_overflow` rejecting missing/invalid timestamps (`None`, `<=0`, non-finite) without inventing buckets; removed keyword-only restriction; imported `math`; guaranteed idempotent `source` suffix. |
| **Footprint Engine** | `backend/app/market_data/footprint_engine.py` | Added safe guard rejecting invalid timestamps; added `requeue_dirty_batches()` to restore unpersisted batches upon database write failures; removed keyword-only restrictions on `mark_local_overflow` and `get_candles`. |
| **Database Manager** | `backend/app/db/__init__.py` | Coerced `db_path = Path(db_path)` defensively for robust path handling. |
| **Frontend Types** | `src/types/market.ts` | Added `CanonicalIntegrityStatus` union type; added `hasIncompleteVolume`, `dataQuality`, and `integrityStatus` fields to `CanonicalCandle`; added `integrityStatus` to `FootprintCandle`. |
| **OHLC Header Component** | `src/components/chart/OhlcHeader.tsx` | Detected degraded candle volume; rendered `DEGRADED` warning badge (`#EF4444`) and formatted tooltip distinguishing local queue overflow from unattributed drops. |
| **Footprint HUD Overlay** | `src/components/chart/FootprintCanvasOverlay.tsx` | Added badge labels `DEGRADED · OVERFLOW` and `DEGRADED · UNKNOWN` with alert color `#EF4444`. |
| **Chart Workspace** | `src/components/chart/CandlestickChartWorkspace.tsx` | Incorporated `DEGRADED_LOCAL_OVERFLOW` and `DEGRADED_UNKNOWN_ATTRIBUTION` into live gap detection. |
| **Footprint Engine** | `src/chart-engine/footprint.ts` | Added canonical degraded statuses to `hasGapOrIncomplete` evaluation. |
| **Targeted Backend Tests** | `backend/tests/test_coindcx_overflow_data_quality_closure.py` | 14 new deterministic tests covering all closure requirements. |
| **Targeted Frontend Tests** | `src/test/DataQualityDegradationUI.test.tsx` | 4 tests verifying `OhlcHeader`, `FootprintCanvasOverlay`, and order-flow metrics degradation warnings. |

---

## 3. Corrected Canonical Status Contract

The backend event serialization, WebSocket broadcast, and persistence layers now adhere strictly to the canonical 7-state contract:

1. `PROVIDER_COMPLETENESS_UNKNOWN`
2. `NO_KNOWN_LOCAL_LOSS`
3. `DEGRADED_LOCAL_OVERFLOW`
4. `DEGRADED_DISCONNECT_GAP`
5. `DEGRADED_UNKNOWN_ATTRIBUTION`
6. `UNCERTAIN_CRASH_GAP`
7. `RECONCILED_OHLCV_CONDITIONAL`

### Separation of Incident Classification and Integrity Status
The deprecated status `UNKNOWN_ATTRIBUTION` has been completely eliminated as an integrity status. Incident classification and integrity status are strictly separated:

```python
# Unattributed incident broadcast:
{
    "provider": event.provider,
    "productType": event.product_type,
    "instrumentId": None,
    "droppedTimestampMs": event.dropped_timestamp_ms,
    "receiveTimestampMs": event.receive_timestamp_ms,
    "reason": event.reason,
    "incidentType": "LOCAL_QUEUE_OVERFLOW",          # Incident Classification
    "attributionConfidence": "UNKNOWN",
    "droppedCount": event.dropped_count,
    "integrityStatus": "DEGRADED_UNKNOWN_ATTRIBUTION", # Canonical Integrity Status
}

# Identifiable incident broadcast:
{
    "provider": event.provider,
    "productType": event.product_type,
    "instrumentId": inst_id,
    "droppedTimestampMs": event.dropped_timestamp_ms,
    "receiveTimestampMs": event.receive_timestamp_ms,
    "reason": event.reason,
    "incidentType": "LOCAL_QUEUE_OVERFLOW",          # Incident Classification
    "attributionConfidence": event.attribution_confidence,
    "droppedCount": event.dropped_count,
    "integrityStatus": "DEGRADED_LOCAL_OVERFLOW",     # Canonical Integrity Status
}
```

---

## 4. Missing or Invalid Timestamp Handling

When dropped events arrive at `RealTimeCandleEngine.mark_local_overflow` and `FootprintAggregatorEngine.mark_local_overflow`:

1. **Known instrument + Valid exchange timestamp (`dropped_timestamp_ms > 0`):**
   - Exact UTC bucket start is calculated: `compute_utc_bucket_start_ms(timestamp_ms, timeframe)`.
   - Exact forming or closed candle and footprint bucket are marked `DEGRADED_LOCAL_OVERFLOW`.
   - `attribution_confidence = "CONFIRMED"`.
2. **Known instrument + Missing exchange timestamp (`dropped_timestamp_ms is None`):**
   - Neither engine invents a bucket or arbitrarily degrades unrelated candles.
   - `mark_local_overflow` returns `[]`.
   - `MarketDataService` emits a stream-level incident preserving the known instrument and `receive_timestamp_ms` provenance with `attribution_confidence = "MISSING_TIMESTAMP"` and `integrityStatus = "DEGRADED_UNKNOWN_ATTRIBUTION"`.
3. **Known instrument + Invalid timestamp (`dropped_timestamp_ms <= 0` or non-finite):**
   - Neither engine invents an affected bucket.
   - `mark_local_overflow` returns `[]`.
   - Emits a stream-level incident with `attribution_confidence = "INVALID_TIMESTAMP"` and `integrityStatus = "DEGRADED_UNKNOWN_ATTRIBUTION"`.
4. **Unknown instrument (`instrument_id is None`):**
   - Neither engine degrades any candle or footprint bucket.
   - Emits stream-level incident with `instrumentId = None`, `attribution_confidence = "UNKNOWN"`, and `integrityStatus = "DEGRADED_UNKNOWN_ATTRIBUTION"`.
5. **Both instrument and timestamp unavailable:**
   - Handled conservatively without crashing or fabricating identifiers; preserves `receive_timestamp_ms` as local provenance with `integrityStatus = "DEGRADED_UNKNOWN_ATTRIBUTION"`.

---

## 5. Persistence Retry & Database Commit Verification

### Architecture
1. **Candle Degradation Staging:**
   `MarketDataService` stages all degraded candles in `self._pending_degraded_candles[(inst_id, tf, open_ms)] = candle_input`.
   - When `flush_degraded_candles()` runs, it attempts atomic upsert into SQLite.
   - If SQLite raises `IOError` or database lock errors, the records **remain in `_pending_degraded_candles`**; in-memory degradation is never rolled back.
   - Upon restoring database availability, calling `flush_degraded_candles()` succeeds, committing the records and removing them from pending staging.
2. **Footprint Batch Re-queueing:**
   When `flush_footprint_batches()` drains `_dirty_clusters` and `_dirty_statuses` from `FootprintAggregatorEngine`, if SQLite persistence throws an exception:
   - `self.footprint_engine.requeue_dirty_batches(clusters, statuses)` immediately restores the drained records to the dirty queues.
   - No records are lost or dropped.
   - When retried, the records are written to SQLite WAL and cleared only upon verified commit.

### Cold Reopen Evidence (`test_06`, `test_07`, `test_08`)
- In `test_06`: The initial write to a failing mock DB raised `IOError`. `pending_degraded_candle_count()` remained `1`. Upon restoring the real DB, `flush_degraded_candles()` succeeded. The database connection was closed and re-opened using a fresh `DatabaseManager(db_file)` instance. `get_candles()` verified `source` contained `_DEGRADED_LOCAL_OVERFLOW`.
- In `test_07`: The initial footprint flush failed. `pending_dirty_count()` remained `> 0`. Upon restoring the real DB, retry succeeded. The DB was closed and re-opened with a fresh `DatabaseManager`. `get_footprint_candles()` verified `hasMissingData == True` and `completenessStatus == "DEGRADED_LOCAL_OVERFLOW"`.

---

## 6. Frontend Status & Render Verification

### Verification Summary
1. **`OhlcHeader.tsx`:**
   - Detects `hasIncompleteVolume === true`, `dataQuality === 'DEGRADED_LOCAL_OVERFLOW'`, or `dataQuality === 'DEGRADED_UNKNOWN_ATTRIBUTION'`.
   - Renders the volume chip with `data-degraded="true"`.
   - Displays a `DEGRADED` warning badge (`data-testid="volume-degraded-badge"`) in bold red (`#EF4444`).
   - Renders informative tooltips: `"Volume Degraded (Local Queue Overflow)"` or `"Volume Degraded (Unknown Attribution Drop)"`.
   - Temporal finality is preserved: closed candles display `isComplete: true` while displaying the volume degradation badge.
2. **`FootprintCanvasOverlay.tsx`:**
   - Displays `DEGRADED · OVERFLOW` or `DEGRADED · UNKNOWN` in the HUD availability badge.
   - Switches badge color to warning red (`#EF4444`).
3. **`src/test/DataQualityDegradationUI.test.tsx`:**
   - **4 passed out of 4 tests in 53ms** using Vitest and React Testing Library.

---

## 7. Idempotence Results

Deterministic tests (`test_12`) prove that repeated overflow updates in the same bucket:
1. **Zero Duplicate Suffixes:** `candle["source"]` ends with `_DEGRADED_LOCAL_OVERFLOW` and has exact count `source.count("DEGRADED_LOCAL_OVERFLOW") == 1`, even after repeated overflow events.
2. **Irreversible State Machine:** Degraded volume (`hasIncompleteVolume = True`, `has_missing_data = True`) cannot be cleared by subsequent trade arrivals or repeated overflows.
3. **Conservative Status Priority:** A more conservative status (`DEGRADED_LOCAL_OVERFLOW`) is never overwritten by a less conservative status (`COMPLETE_LIVE` or `NO_KNOWN_LOCAL_LOSS`).
4. **Zero Duplicate Records:** Managed via composite primary keys in SQLite (`UNIQUE(instrument_id, timeframe, open_time_ms)` and `PRIMARY KEY (instrument_id, timeframe, candle_open_ms, price_level)`).

---

## 8. Targeted Regression Test Results

### 1. ISTS-2.3.3A Closure Suite (`backend/tests/test_coindcx_overflow_data_quality_closure.py`)
```powershell
backend\.venv\Scripts\python.exe -m pytest backend/tests/test_coindcx_overflow_data_quality_closure.py -v
```

| # | Test Scenario | Verified Invariant | Result |
|---|---|---|---|
| **01** | `test_01_exact_canonical_integrity_status_contract` | Exact 7-state canonical enum; no `UNKNOWN_ATTRIBUTION` status | **PASSED** |
| **02** | `test_02_unknown_attribution_separates_incident_and_integrity` | `incidentType = LOCAL_QUEUE_OVERFLOW`, `integrityStatus = DEGRADED_UNKNOWN_ATTRIBUTION` | **PASSED** |
| **03** | `test_03_known_instrument_with_missing_timestamp` | Missing timestamp does not invent bucket; emits stream incident with provenance | **PASSED** |
| **04** | `test_04_known_instrument_with_invalid_timestamp` | Invalid timestamp does not degrade candles; emits `INVALID_TIMESTAMP` incident | **PASSED** |
| **05** | `test_05_unknown_instrument_and_unknown_timestamp` | Handled conservatively without crashing or fabricating instruments | **PASSED** |
| **06** | `test_06_candle_persistence_failure_followed_by_retry` | Pending stage holds candle during DB error; retries; verified on cold reopen | **PASSED** |
| **07** | `test_07_footprint_persistence_failure_followed_by_retry` | `requeue_dirty_batches` restores unwritten clusters; commits on retry; cold reopen PASS | **PASSED** |
| **08** | `test_08_cold_reopen_retains_degraded_state` | Degradation survives cold process restart in SQLite WAL | **PASSED** |
| **09** | `test_09_frontend_handling_local_overflow_serialization` | Serialization matches frontend contract for local overflow | **PASSED** |
| **10** | `test_10_frontend_handling_unknown_attribution_serialization` | Serialization matches frontend contract for unknown attribution | **PASSED** |
| **11** | `test_11_closed_candle_retaining_temporal_finality` | Closed candle retains `isComplete = True` with `hasIncompleteVolume = True` | **PASSED** |
| **12** | `test_12_idempotent_source_updates_without_duplicates` | Repeated overflow events do not duplicate source suffixes | **PASSED** |
| **13** | `test_13_existing_normal_candle_calculations_unchanged` | Standard OHLCV calculations unaffected in non-overflow conditions | **PASSED** |
| **14** | `test_14_existing_normal_footprint_calculations_unchanged` | Bid/Ask volume and delta calculation math unaffected | **PASSED** |

**Result:** **14 passed in 0.52s**.

### 2. Frontend Test Suite (`src/test/DataQualityDegradationUI.test.tsx`)
```powershell
npx vitest run src/test/DataQualityDegradationUI.test.tsx
```
**Result:** **4 passed in 53ms**.

### 3. Full Integrated Regression Suite (82 Backend Tests + 11 Frontend Tests)
```powershell
backend\.venv\Scripts\python.exe -m pytest backend/tests/test_coindcx_overflow_data_quality_closure.py backend/tests/test_coindcx_overflow_data_quality.py backend/tests/test_coindcx_per_instrument_queues.py backend/tests/test_market_data_byte_budget.py backend/tests/test_phase3_1_coindcx.py backend/tests/test_phase3_2_websocket.py -v
============================= 82 passed in 3.76s ==============================
```
```powershell
npx vitest run src/test/DataQualityDegradationUI.test.tsx src/test/Phase6_2_FootprintRendering.test.tsx
============================= 11 passed in 1.97s ==============================
```

---

## 9. Full Git Tracked & Untracked Status

### Tracked File Modifications (`git status -s`)
```
M  backend/app/db/__init__.py
M  backend/app/market_data/__init__.py
M  backend/app/market_data/candle_engine.py
M  backend/app/market_data/coindcx_ws.py
M  backend/app/market_data/footprint_engine.py
M  src/chart-engine/footprint.ts
M  src/components/chart/CandlestickChartWorkspace.tsx
M  src/components/chart/FootprintCanvasOverlay.tsx
M  src/components/chart/OhlcHeader.tsx
M  src/types/market.ts
```

### Untracked Stabilization Deliverables
```
?? backend/app/market_data/byte_budget.py
?? backend/tests/test_market_data_byte_budget.py
?? backend/tests/test_coindcx_per_instrument_queues.py
?? backend/tests/test_coindcx_overflow_data_quality.py
?? backend/tests/test_coindcx_overflow_data_quality_closure.py
?? src/test/DataQualityDegradationUI.test.tsx
?? ISTS_2_3_1_BYTE_BUDGET_MANAGER_IMPLEMENTATION_REPORT.md
?? ISTS_2_3_2_COINDCX_QUEUE_INTEGRATION_REPORT.md
?? ISTS_2_3_3_OVERFLOW_DATA_QUALITY_PROPAGATION_REPORT.md
?? ISTS_2_3_3A_DATA_QUALITY_CLOSURE_REPORT.md
```

### Scope Compliance
- Zero edits to Binance adapter (`backend/app/market_data/binance/ws.py`).
- Zero edits to Exness adapter (`backend/app/market_data/exness/live.py`).
- Zero edits to master tracker (`INSIDERVIEW_STABILIZATION_MASTER_TRACKER.md`).
- Zero Git commits, resets, or amends performed.
- Stabilization Progress strictly maintained at **11.00%**.
- Development Baseline strictly maintained at **46.00%**.

---

## 10. Remaining Limitations & Next Phase 2 Steps

1. **Exchange Monotonic Sequence Numbers:** CoinDCX public WebSocket feeds do not provide monotonic sequence IDs; arrival sequence and millisecond timestamps are used.
2. **Unattributed Drop Resolution:** Drops occurring before WebSocket frame decoding completes (e.g. at the system socket layer) cannot be mapped to an instrument; they remain honestly reported as `DEGRADED_UNKNOWN_ATTRIBUTION`.
3. **Exness & Binance Ingestion:** Bounded queues and byte budgets are currently implemented for CoinDCX; extending them to Exness and Binance is scheduled for upcoming Phase 2 tasks (ISTS-2.4 and ISTS-2.5).
