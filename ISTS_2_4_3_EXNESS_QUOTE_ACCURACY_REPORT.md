# ISTS-2.4.3 — Exness Quote Ordering, Deduplication & Candle Integrity Report

**Project:** Insiderview Desktop  
**Path:** `E:\Insiderview-Desktop`  
**Baseline Commit:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373` (`master`)  
**Phase:** Phase 2 — Data Integrity (Total Phase Weight: 14.00%)  
**Mode:** S/M — IMPLEMENTATION + TARGETED REGRESSION TESTS  
**Stabilization Progress:** 11.00% (Strictly locked awaiting Phase 2 completion)  
**Development Baseline:** 46.00% — LOCKED  

---

## 1. Executive Summary

Task **ISTS-2.4.3** resolves critical market data integrity defects in the Exness live quote streaming and candle aggregation pipeline:
- **EXN-03 / EXN-05**: Out-of-order quote updates corrupting the active forming candle. Previously, an older or delayed quote frame would overwrite the active candle's `close` price and distort OHLC boundaries.
- **EXN-06 / EXN-09**: Duplicate and retransmitted quote frames inflating quote update counts, consuming queue capacity, and exhausting byte budgets.

This remediation establishes:
1. **Deterministic Bounded Deduplication (`ExnessQuoteDeduplicator`)**: Filters duplicate quotes prior to queue admission with zero queue slots consumed, zero byte reservations leaked, bounded memory capacity (5,000 entries), and observable eviction metrics.
2. **Event-Time Chronological Candle Processing**: Enforces event-time finality. Newer quotes advance forming bars; out-of-order quotes within the forming bar update High/Low/Open without corrupting `close`; late quotes for closed intervals update bounded retained historical bars (`_retained_bars`, max 50) with `dataQuality="RECONCILED_OHLCV_CONDITIONAL"` and never overwrite the active forming candle; quotes beyond retention are safely accounted as `unattributableQuoteCount`.
3. **Forex OTC Honesty & Price Integrity**: Rejects crossed quotes (`ask < bid`), NaN/inf values, invalid or extreme future timestamps (>10 minutes drift), and guarantees `volumeAvailable=False` and `volume=None` without synthetic volume fabrication or footprint corruption.

Targeted testing validated **17/17 tests passing** in `backend/tests/test_exness_quote_accuracy.py` and **94/94 total tests passing** across the entire market data and data integrity test suite.

---

## 2. Remediated Defects

| Defect ID | Description | Root Cause | Remediated Behavior |
|:---|:---|:---|:---|
| **EXN-03** | Out-of-order quotes corrupt active candle | `_process_quote_item` unconditionally assigned incoming quote price to `bar["close"]` regardless of event timestamp. | Quotes are partitioned by bucket. Quotes belonging to past closed intervals update retained historical bars without touching the active forming candle. |
| **EXN-05** | Late quote overwriting forming bar `close` | Quotes within the active interval arriving out-of-order set `close = quote.mid`, resetting final price to an earlier tick. | Only quotes with `quote.timestamp_ms >= lastQuoteTimestampMs` can advance `close`. Late ticks within interval only expand High/Low or update Open. |
| **EXN-06** | Duplicate quotes inflating update counts | WebSocket retransmissions admitted to queue and incremented `quoteUpdateCount`. | `ExnessQuoteDeduplicator` checks fingerprint before queue reservation/admission; duplicates are dropped immediately with zero byte budget consumed. |
| **EXN-09** | Deduplication cache unbounded memory growth | Potential risk of storing hashes indefinitely without eviction. | Implemented bounded OrderedDict LRU cache (capacity 5,000 per adapter) with observable `evictions_count` telemetry. |

---

## 3. Architecture & Implementation

### 3.1 Bounded Deduplication Engine (`ExnessQuoteDeduplicator`)
Located in `backend/app/market_data/exness/live.py`:
- **Deterministic Fingerprinting**:
  - Uses native ID if provided by payload (`native_id` from `id`, `tick_id`, `quote_id`, `sequence_id`).
  - Otherwise hashes tick identity: `f"{provider}:{instrument_id}:{bid:.6f}:{ask:.6f}:{timestamp_ms}"`.
- **Pre-Queue Rejection**:
  - Checked inside `enqueue_raw_quote()` before calling `byte_budget_manager.acquire()`.
  - Rejection increments `_deduplicator.duplicate_count` and drops payload immediately.
- **LRU Eviction & Metrics**:
  - Maintained as `collections.OrderedDict[str, float]`.
  - When length reaches `max_capacity` (default 5,000), oldest entry is popped and `evictions_count` increments.
  - Telemetry exposed via `ExnessLiveStatus.dedupCacheSize`, `dedupCacheEvictions`, `duplicateQuoteCount`.

### 3.2 Quote Timestamp Validation Policy
Implemented in `enqueue_raw_quote()`:
1. **Missing or Non-Positive**: If `timestamp_ms is None` or `timestamp_ms <= 0`, rejected immediately, `_invalid_quote_count += 1`.
2. **Clock Skew / Future Drift**: If `timestamp_ms > recv_timestamp_ms + 600_000` (10 minutes drift), rejected as invalid future frame, `_invalid_quote_count += 1`.
3. **Receipt Timestamp Fallback**: When payload lacks timestamp, normalizer uses deterministic receive millisecond.

### 3.3 Event-Time Candle Aggregation & Historical Retention
Implemented in `_process_quote_item()`:
- **Bucket Partitioning**: `bucket_ms = (quote.timestamp_ms // bar_ms) * bar_ms`.
- **Case 1: `bucket_ms > current_bucket_ms` (Timeframe Rollover)**:
  - Active bar is finalized (`isComplete = True`), moved into `_retained_bars` (bounded to 50 historical intervals).
  - Emitted to candle callback with final close.
  - New forming bar initialized: `open = high = low = close = quote.mid`, `firstQuoteTimestampMs = lastQuoteTimestampMs = quote.timestamp_ms`.
- **Case 2: `bucket_ms == current_bucket_ms` (Current Forming Bar)**:
  - High/Low expanded: `high = max(high, quote.mid)`, `low = min(low, quote.mid)`.
  - In-order tick (`quote.timestamp_ms >= lastQuoteTimestampMs`): updates `close = quote.mid`, `lastQuoteTimestampMs = quote.timestamp_ms`.
  - Late tick (`quote.timestamp_ms < lastQuoteTimestampMs`): increments `_late_quote_count`. Updates `open = quote.mid` if `quote.timestamp_ms < firstQuoteTimestampMs`. `close` is untouched.
- **Case 3: `bucket_ms < current_bucket_ms` (Older Historical Bar)**:
  - Forming candle is NEVER modified or rolled backward.
  - If `bucket_ms` exists in `_retained_bars`:
    - Increments `_late_quote_count`.
    - Updates retained historical bar: expands High/Low, conditionally adjusts Open/Close based on event timestamps.
    - Sets `dataQuality = "RECONCILED_OHLCV_CONDITIONAL"`.
    - Emits corrected bar (`isComplete = True`) for persistence reconciliation.
  - If `bucket_ms` is outside `_retained_bars`:
    - Increments `_unattributable_quote_count`.
    - Unrelated forming or historical candles are untouched.

### 3.4 Bid/Ask Validation & Forex OTC Integrity
- Validates `bid > 0`, `ask > 0`, finite numbers.
- Rejects crossed quotes (`ask < bid`) with `ValueError`.
- `spread = ask - bid` computed with precision.
- Enforces OTC forex volume semantics: `volumeAvailable = False`, `volume = None`. No volume fabrication or footprint engine corruption.

---

## 4. Verification & Test Execution

### 4.1 Targeted Test Suite (`backend/tests/test_exness_quote_accuracy.py`)
All 17 targeted tests passed in 0.35s:

```powershell
backend\.venv\Scripts\python.exe -m pytest backend/tests/test_exness_quote_accuracy.py -v
```

```
backend/tests/test_exness_quote_accuracy.py::test_normal_chronological_quotes_preserve_candle_ohlc PASSED [  5%]
backend/tests/test_exness_quote_accuracy.py::test_older_quote_cannot_corrupt_current_forming_candle PASSED [ 11%]
backend/tests/test_exness_quote_accuracy.py::test_late_quote_updates_correct_retained_historical_bucket PASSED [ 17%]
backend/tests/test_exness_quote_accuracy.py::test_out_of_retention_quote_does_not_modify_unrelated_candles PASSED [ 23%]
backend/tests/test_exness_quote_accuracy.py::test_missing_timestamp_handled_safely PASSED [ 29%]
backend/tests/test_exness_quote_accuracy.py::test_invalid_timestamp_handled_safely PASSED [ 35%]
backend/tests/test_exness_quote_accuracy.py::test_equal_timestamp_with_different_values_handled_deterministically PASSED [ 41%]
backend/tests/test_exness_quote_accuracy.py::test_exact_duplicate_event_is_processed_once PASSED [ 47%]
backend/tests/test_exness_quote_accuracy.py::test_same_bid_ask_with_different_timestamp_is_valid_update PASSED [ 52%]
backend/tests/test_exness_quote_accuracy.py::test_different_price_quote_never_incorrectly_deduplicated PASSED [ 58%]
backend/tests/test_exness_quote_accuracy.py::test_dedup_cache_remains_bounded PASSED [ 64%]
backend/tests/test_exness_quote_accuracy.py::test_dedup_cache_eviction_remains_observable PASSED [ 70%]
backend/tests/test_exness_quote_accuracy.py::test_bid_ask_validation_remains_correct PASSED [ 76%]
backend/tests/test_exness_quote_accuracy.py::test_spread_calculation_remains_correct PASSED [ 82%]
backend/tests/test_exness_quote_accuracy.py::test_forex_volume_remains_unavailable PASSED [ 88%]
backend/tests/test_exness_quote_accuracy.py::test_queue_fairness_remains_intact PASSED [ 94%]
backend/tests/test_exness_quote_accuracy.py::test_byte_reservations_released_correctly PASSED [100%]
============================== 17 passed in 0.35s ==============================
```

### 4.2 Comprehensive Data Integrity Regression Suite
Full suite of 94 tests across Exness quote accuracy, Exness bounded queues, CoinDCX byte budget, CoinDCX per-instrument queues, CoinDCX overflow data quality, and persistence durability:

```powershell
backend\.venv\Scripts\python.exe -m pytest backend/tests/test_exness_quote_accuracy.py backend/tests/test_exness_bounded_queues.py backend/tests/test_phase4_1_exness.py backend/tests/test_exness_universal_candle_engine.py backend/tests/test_market_data_byte_budget.py backend/tests/test_coindcx_per_instrument_queues.py backend/tests/test_coindcx_overflow_data_quality.py backend/tests/test_coindcx_persistence_durability.py -v
```

**Result:**
```
======================= 94 passed, 2 warnings in 2.26s ========================
```

---

## 5. Working Tree & Git Status

```
Branch: master
HEAD: b9375ab546de0b328f9fb8bf91ab8b4c54a02373
Zero commits created. Working tree preserved.
```

Modified files for Exness quote accuracy:
- `backend/app/market_data/exness/normalizer.py` (added `native_id` extraction)
- `backend/app/market_data/exness/live.py` (added `ExnessQuoteDeduplicator`, quote ordering, historical bar retention, timestamp checks)
- `backend/tests/test_exness_quote_accuracy.py` (17 targeted unit & regression tests)

---

## 6. Remaining Limitations & Next Steps

1. **Exness REST Historical Backfill Reconciliation**: Real-time quote streaming now safely handles late updates up to 50 bars. Full historical backfill reconciliation across multi-day reconnects will be integrated into the provider lifecycle in ISTS-2.4.4 / Phase 2 completion.
2. **Persistence Schema for Forex Spreads**: SQLite bars store OHLCV. Extended spread metrics (bid_close, ask_close, average spread) are carried in real-time UI bars and should be added to historical persistence tables in upcoming database tasks.

---

## 7. Status & Stabilization Lock

- **Stabilization Progress:** 11.00% (Strictly locked awaiting full Phase 2 completion)
- **Development Baseline:** 46.00% — LOCKED
