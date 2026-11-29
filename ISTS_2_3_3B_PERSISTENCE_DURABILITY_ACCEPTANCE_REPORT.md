# ISTS-2.3.3B — Persistence Durability Acceptance Report

**Project:** Insiderview Desktop  
**Project Path:** `E:\Insiderview-Desktop`  
**Baseline Commit:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373`  
**Branch:** `master`  
**Phase:** Phase 2 — Data Integrity  
**Mode:** XS/S — Targeted Verification + Minimum Corrective Implementation  
**Status:** ACCEPTED & VERIFIED  
**Current Stabilization Progress:** 11.00% (Strictly locked awaiting full Phase 2 completion)  
**Development Baseline:** 46.00% — LOCKED  

---

## 1. Preflight Verification

Executed on Windows PowerShell:
```powershell
git branch --show-current; git rev-parse HEAD; git status --short --untracked-files=all; git diff --stat
```

### Preflight Output:
- **Branch:** `master`
- **HEAD:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373`
- **Working Tree:** All pre-existing modified files and untracked artifacts preserved intact. Zero git resets, amends, or cleans.
- **Active Background Tasks:** 0 (zero lingering processes).

---

## 2. Candle Persistence & Automatic Retry

### 2.1 Problem Solved
Prior to ISTS-2.3.3B, failed candle SQLite persistence writes remained in memory (`_pending_degraded_candles`) but were only flushed if an external caller manually invoked `flush_degraded_candles()`. As mandated by the acceptance contract:
> *"A manually invoked flush alone does not establish automatic retry."*

### 2.2 Production Background Retry Implementation
In `MarketDataService` (`backend/app/market_data/__init__.py`), a background loop `_schedule_persistence_flush()` was implemented:
1. When an overflow incident occurs, degraded candles are staged in `self._pending_degraded_candles[(inst_id, timeframe, open_ms)] = candle_input`.
2. An immediate flush is attempted.
3. If the SQLite write fails (e.g., database lock, disk full, connection error), the candle remains in `_pending_degraded_candles`.
4. The background loop `_run_flush_loop()` automatically wakes up on retry intervals (`_persistence_retry_delay_sec = 0.05s`) and re-attempts persistence without any manual user or test intervention.
5. Once SQLite becomes available, the pending degraded candle is committed atomically with `upsert=True`.

### 2.3 Cold Reopen Restoration
When a fresh `DatabaseManager` opens the SQLite database (cold restart), `get_candles()` reads from the `candles` table. If the persisted `source` contains `_DEGRADED_LOCAL_OVERFLOW`:
- `isComplete = True` is preserved for completed bars (temporal finality).
- `hasIncompleteVolume = True` is deterministically reconstructed.
- `dataQuality = "DEGRADED_LOCAL_OVERFLOW"` is deterministically reconstructed.
- `has_missing_data = True` is populated.
- `completeness_status = "DEGRADED_LOCAL_OVERFLOW"` is populated.

---

## 3. Footprint Persistence & Automatic Retry

### 3.1 Problem Solved
In `FootprintAggregatorEngine`, dirty clusters and statuses are accumulated in `_dirty_clusters` and `_dirty_statuses`. When `flush_footprint_batches()` encountered an SQLite exception, `requeue_dirty_batches()` restored the dirty items, but no automatic scheduler re-attempted persistence unless new trades arrived.

### 3.2 Production Background Retry Implementation
`_schedule_persistence_flush()` unifies both candle and footprint background persistence:
1. `flush_footprint_batches()` is called in the background loop.
2. If `upsert_footprint_batch()` raises an error, `requeue_dirty_batches()` puts the batches back into `_dirty_clusters` and `_dirty_statuses`.
3. Because `footprint_engine.pending_dirty_count() > 0`, the background loop detects pending work, sleeps `_persistence_retry_delay_sec`, and automatically re-attempts persistence until the database write succeeds.

### 3.3 Cold Reopen Restoration
When a cold `DatabaseManager` queries `get_footprint_candles()`:
- `has_missing_data = True` (and camelCase `hasMissingData = True`).
- `completeness_status = "DEGRADED_LOCAL_OVERFLOW"` (and camelCase `completenessStatus = "DEGRADED_LOCAL_OVERFLOW"`).
- Exact order flow math (`delta`, `total_volume`, `bid_volume`, `ask_volume`, `trade_count`) is preserved without distortion.

---

## 4. Unknown Attribution Persistence & Relational Schema Limitations

### 4.1 Relational Schema Limitations
Analysis of the relational schema (`backend/app/db/schema.sql`) confirmed that incidents with unknown instrument or missing/invalid timestamp **cannot** be stored in relational tables:

| Relational Table | Constraints Preventing Unknown Attribution Storage | Consequence of Forcing Storage |
|---|---|---|
| `candles` | `instrument_id TEXT NOT NULL REFERENCES instruments(id)`, `open_time_ms INTEGER NOT NULL CHECK (open_time_ms > 0)`, `open, high, low, close REAL NOT NULL CHECK (> 0)` | Fails foreign key check; violates positive timestamp constraint; fabricates non-existent OHLC prices. |
| `footprint_candle_status` | `instrument_id TEXT NOT NULL REFERENCES instruments(id)`, `candle_open_ms INTEGER NOT NULL CHECK (candle_open_ms > 0)`, `tick_size REAL NOT NULL CHECK (tick_size > 0)` | Fails foreign key check; violates positive timestamp constraint; creates fake footprint series. |
| `data_gaps` | `instrument_id TEXT NOT NULL REFERENCES instruments(id)`, `gap_start_ms INTEGER NOT NULL CHECK (gap_start_ms > 0)`, `gap_end_ms INTEGER NOT NULL CHECK (gap_end_ms > gap_start_ms)` | Fails foreign key check; cannot form a valid time interval when timestamp is missing or negative. |

### 4.2 Durable Storage in `application_metadata`
Unidentifiable incidents are durably persisted in `application_metadata` under keys:
```
stream_incident:{provider}:{product_type}:{receive_timestamp_ms}
```
Payload:
```json
{
  "provider": "COINDCX",
  "productType": "SPOT",
  "instrumentId": null,
  "droppedTimestampMs": null,
  "receiveTimestampMs": 1700000020005,
  "reason": "AGGREGATE_BYTE_BUDGET_EXCEEDED",
  "incidentType": "LOCAL_QUEUE_OVERFLOW",
  "attributionConfidence": "UNKNOWN",
  "droppedCount": 5,
  "integrityStatus": "DEGRADED_UNKNOWN_ATTRIBUTION"
}
```
`DatabaseManager.get_stream_incidents(provider="COINDCX")` provides querying across restarts.
Relational tables remain completely unpolluted (`COUNT(*) == 0` for fake records).

---

## 5. Failure-Injection & Acceptance Verification Results

Targeted test suite: `backend/tests/test_coindcx_persistence_durability.py`

| Test Scenario | Purpose | Mechanism | Result |
|---|---|---|---|
| `test_01_candle_write_failure_followed_by_automatic_retry` | Candle write failure followed by automatic retry | Injects failure into `db.insert_candle`; verifies pending count == 1; clears error without manual flush; asserts background task retried and committed candle | **PASSED** |
| `test_02_candle_degraded_fields_surviving_cold_reopen` | Cold reopen restores all 5 data-quality fields | Closes degraded candle; shuts down DB; opens fresh `DatabaseManager`; asserts `isComplete=True`, `hasIncompleteVolume=True`, `dataQuality="DEGRADED_LOCAL_OVERFLOW"`, `has_missing_data=True`, `completeness_status="DEGRADED_LOCAL_OVERFLOW"` | **PASSED** |
| `test_03_footprint_write_failure_followed_by_automatic_retry` | Footprint write failure followed by automatic retry | Injects failure into `db.upsert_footprint_batch`; verifies dirty batches retained in memory; clears error without manual flush; asserts background task retried and committed footprint | **PASSED** |
| `test_04_footprint_dirty_batch_recovery` | Footprint batch requeue safety | Drains dirty batches; simulates exception; invokes `requeue_dirty_batches`; verifies exact count, cluster levels, and degraded status restored | **PASSED** |
| `test_05_footprint_degraded_status_surviving_cold_reopen` | Cold reopen restores footprint degradation | Flushes degraded footprint; closes DB; cold reopens fresh `DatabaseManager`; asserts `has_missing_data=True` and `completeness_status="DEGRADED_LOCAL_OVERFLOW"` | **PASSED** |
| `test_06_unknown_attribution_incident_persistence_and_cold_reopen` | Unknown attribution persistence & restart queryability | Ingests UNKNOWN instrument, MISSING timestamp, and INVALID timestamp incidents; asserts 0 synthetic rows in `candles`, `footprint_candle_status`, `data_gaps`; asserts all 3 survive cold reopen in `application_metadata` | **PASSED** |
| `test_07_duplicate_overflow_persistence_idempotence` | Idempotent duplicate overflow handling | Fires repeated overflows on same candle; commits; cold reopens; asserts exactly one `_DEGRADED_LOCAL_OVERFLOW` suffix and uncorrupted footprint math | **PASSED** |
| `test_08_normal_candle_and_footprint_calculations_unchanged` | Non-overflow baseline regression | Executes normal trades across minute boundary without overflow; cold reopens; asserts `dataQuality="NO_KNOWN_LOCAL_LOSS"`, `hasIncompleteVolume=False`, `hasMissingData=False`, exact volume/delta match | **PASSED** |

### Test Execution Summary:
- **Targeted Suite:** 8/8 passed in 1.01s (`backend/tests/test_coindcx_persistence_durability.py`).
- **Complete Ingestion Regression Suite:** 65/65 passed in 1.52s.
- **Frontend Vitest Suite:** 4/4 passed in 2.94s (`src/test/DataQualityDegradationUI.test.tsx`).

---

## 6. Durability Scope & Physical Failure Limitations

> [!NOTE]
> SQLite WAL mode provides durability against application process crashes through `PRAGMA synchronous = NORMAL` and atomic transactions. However, durability against physical host power loss or unbuffered OS write cache loss requires `PRAGMA synchronous = FULL` or explicit `fsync` barriers, which carries higher I/O overhead. This report confirms durability across **application restart, crash recovery, database connection drops, and transient SQLite lock failures**, but does not assert physical hardware power-loss durability without external UPS or hardware write barrier verification.

---

## 7. Modified & Created Files Summary

```
 backend/app/db/__init__.py                              |  80 +++++++-
 backend/app/market_data/__init__.py                     | 333 +++++++++++++++++++++++++++++-
 backend/app/market_data/candle_engine.py                |  84 +++++++-
 backend/app/market_data/coindcx_ws.py                   | 435 +++++++++++++++++++++++++++++++++++++--
 backend/app/market_data/footprint_engine.py             |  96 ++++++++-
 src/chart-engine/footprint.ts                           |   4 +-
 src/components/chart/CandlestickChartWorkspace.tsx      |  14 +-
 src/components/chart/FootprintCanvasOverlay.tsx         |  17 +-
 src/components/chart/OhlcHeader.tsx                     |  36 +++-
 src/types/market.ts                                     |  13 ++
 backend/tests/test_coindcx_persistence_durability.py   | 543 ++++++++++++++++++++++++++++++++++++++++++++++
```

---

## 8. Stabilization Status Lock

- **Stabilization Progress:** 11.00% (Strictly locked awaiting full Phase 2 completion).
- **Development Baseline:** 46.00% (Strictly locked).
- **Branch:** `master` (Uncommitted; all changes staged in working directory).
