# ISTS-2.5.5 — Binance Trade Deduplication & Aggregate Trade Metadata Integrity Acceptance Report

**Project:** Insiderview Desktop  
**Workspace Path:** `E:\Insiderview-Desktop`  
**Phase:** Phase 2 — Data Integrity  
**Task Type:** Targeted Implementation + Comprehensive Regression Verification  
**Predecessor:** ISTS-2.5.4A  
**Git Baseline Commit:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373` (`master`)  
**Timestamp:** 2026-11-21T12:35:00+05:30  

---

## 1. Master Progress Tracker — Mandatory Status Lock

- **Stabilization accepted progress:** **11.00% — STRICTLY LOCKED**
- **Development baseline:** **46.00% — STRICTLY LOCKED**
- **Phase 0 — Baseline & Backup:** 3% — PASS
- **Phase 1 — Technical Audit:** 8% — PASS
- **Phase 2 — Data Integrity:** 14% — IN PROGRESS
- **Phases 3–12:** NOT ACCEPTED

> [!IMPORTANT]
> Master tracker weights and progress values remain strictly unaltered. No arbitrary or invented subtask weights have been claimed. Implementation, testing, audit, and formal acceptance remain separate evidence states.

---

## 2. Executive Summary & Problem Scope

ISTS-2.5.5 closes two critical data integrity risks identified during the Binance live feed audit:

1. **BIN-04 — Ingestion-Level Trade Deduplication:**
   - Previous state: Binance live trade ingestion (`ws.py`) and historical recovery (`_recover_binance_trade_gap`) lacked an ingestion-level deduplication layer. Duplicate WebSocket frames (from gateway re-delivery, stream re-subscription, or reconnection replay) and overlapping REST recovery records caused double-counting of volume, tick counts, and cumulative volume delta (CVD).
   - Resolved state: Implemented native identity-based deduplication with `BinanceTradeDeduplicator`, compound identity keys, bounded per-instrument LRU caching, range watermarking, conflicting duplicate payload detection, and strict Spot raw trade vs. aggregate trade range de-overlap.

2. **BIN-06 — USD-M Aggregate Trade Metadata & Volume Integrity:**
   - Previous state: Aggregate trade normalization in `ws.py` and `client.py` fell back to `underlying_count = 1` via `max(1, l - f + 1)` when range bounds were malformed or inverted ($l < f$). Retail Price Improvement (`nq`) was not validated against total executed volume (`q`), risking volume contradiction.
   - Resolved state: Strict wire metadata validation via `validate_binance_agg_trade_metadata`. Corrupted or inverted ranges ($l < f$) and contradictory RPI quantities ($nq > q$ or $nq < 0$) are rejected with explicit diagnostic errors. Single aggregate trade events are never exploded into fake individual ticks, and total executed quantity $q$ is preserved exactly.

---

## 3. Technical Implementation & Architecture

### 3.1. BIN-04: Native Identity-Based Deduplication (`BinanceTradeDeduplicator`)

`BinanceTradeDeduplicator` is implemented in `backend/app/market_data/binance/ws.py` and exported through `backend/app/market_data/binance/__init__.py`.

#### Compound Identity Key Format
Deduplication is strictly native identity-based. Symbol/price/timestamp hashing is prohibited when native exchange IDs exist:
- **Spot `@trade`:** Native trade identifier `t`.
  `compound_key = f"BINANCE:SPOT:{instrument_id}:trade:{t}"`
- **USD-M Futures `@aggTrade`:** Native aggregate trade identifier `a`.
  `compound_key = f"BINANCE:FUTURES:{instrument_id}:aggTrade:{a}"`
- **Namespace Isolation:** Spot trade IDs and Futures aggregate trade IDs occupy completely isolated namespaces and can never collide.

#### Bounded Per-Instrument LRU Cache & Watermark Tracking
- **Capacity:** Default `4,096` entries per active instrument (configurable).
- **Eviction:** Strict FIFO/LRU eviction (`OrderedDict.popitem(last=False)`) when capacity is reached.
- **Range Watermark:** Tracks `oldest_retained_timestamp_ms` and `newest_timestamp_ms` for each active instrument.
- **Window Guarantee:** Deduplication is strictly guaranteed within the bounded LRU window; beyond this window, deduplication cannot be claimed without external persistence or watermarking.

#### Conflicting Duplicate Payload Detection
If a trade frame arrives with an identical native ID but conflicting price ($|p_1 - p_2| > 10^{-8}$), quantity ($|q_1 - q_2| > 10^{-8}$), or buyer-maker flag ($m_1 \ne m_2$):
- The original accepted payload is strictly preserved (never overwritten).
- A diagnostic event `binance_dedup_payload_conflict` is logged at level 30 (WARNING).
- Dedup status returns `CONFLICTING_DUPLICATE` with `is_accepted = False`.
- Recorded in telemetry counter `conflicting_duplicate_trades_count`.

#### Spot Raw Trades vs. Aggregate REST Recovery Overlap Semantics (Section 2.E)
Spot live stream consumes individual raw trades (`@trade` with `t`), whereas Spot REST recovery may query aggregate trades (`/api/v3/aggTrades`) with aggregate ID `a` and raw range $[f, l]$.
`BinanceTradeDeduplicator.check_spot_agg_overlap` evaluates:
- **`COVERED`:** If all underlying raw trade IDs in $[f, l]$ are already known ($\le \text{max\_raw\_id}$ and $\ge \text{min\_raw\_id}$), the aggregate trade is dropped as duplicate.
- **`PARTIAL_OVERLAP`:** If $[f, l]$ straddles the known raw trade boundary ($f \le \text{max\_raw\_id} < l$), partial overlap occurs. Because $q$ cannot be split without raw tick records, the aggregate trade is rejected to prevent volume corruption and recorded as an unresolved recovery evidence state.
- **`DISJOINT`:** If $f > \text{max\_raw\_id}$, the aggregate trade is strictly after the known range and safely accepted.
- **Preferred Path:** Spot recovery first attempts `fetch_binance_recent_trades` (`/api/v3/trades`), providing 1:1 raw trade IDs ($t$) that match live stream deduplication with zero granularity mismatch.

---

### 3.2. BIN-06: Strict USD-M Aggregate Trade Metadata & Volume Integrity

Implemented in `validate_binance_agg_trade_metadata` in `ws.py` and aligned in `fetch_binance_agg_trades` in `client.py`:

| Parameter | Validation Rule | Action on Violation |
|---|---|---|
| `a` (Aggregate Trade ID) | Positive integer ($a > 0$) | Reject as malformed; increment `malformed_metadata_count` |
| `f` (First Trade ID) | Positive integer ($f > 0$) | Reject as malformed; log diagnostic error |
| `l` (Last Trade ID) | Positive integer ($l \ge f$) | Reject if $l < f$; NEVER fall back to `max(1, l - f + 1)` |
| `p` (Executed Price) | Finite float ($p > 0$) | Reject if non-finite, zero, or negative |
| `q` (Executed Quantity) | Finite float ($q > 0$) | Reject if non-finite, zero, or negative |
| `nq` (Retail Price Improvement) | Optional finite float ($0 \le nq \le q$) | Reject if $nq > q$ or $nq < 0$ as contradictory RPI metadata |
| `m` (isBuyerMaker) | Boolean | $m = \text{True} \implies$ Sell delta; $m = \text{False} \implies$ Buy delta |
| `underlying_trade_count` | Exact count: $l - f + 1$ | Preserved as count metadata; quantity $q$ is NEVER multiplied |

---

### 3.3. Downstream Volume & Delta Preservation

In `MarketDataService` (`backend/app/market_data/__init__.py`):
- `_on_live_trade`: Evaluates `trade._dedup_checked`. If unchecked, validates against the adapter's deduplicator before passing to `candle_engine`, `footprint_engine`, or `timesales_store`.
- `_recover_binance_trade_gap`: Pre-filters recovered trades through the deduplicator. Overlapping or duplicate trades are dropped before applying to real-time engines.
- **Idempotence:** Duplicate trade deliveries cause zero volume increase, zero tick count inflation, zero delta shift, and zero duplicate time-and-sales records.

---

## 4. Verification Evidence & Regression Results

### 4.1. Dedicated Test Suite: `test_binance_trade_dedup_metadata.py`
**Results:** **23/23 tests passed** in 0.35 seconds.

| Test Case | Scope | Outcome |
|---|---|---|
| `test_spot_raw_trade_duplicate_rejection` | BIN-04 Spot live @trade duplicate dropped | PASS |
| `test_spot_reconnect_replay_deduplication` | BIN-04 Spot reconnect replay dropped | PASS |
| `test_spot_different_trade_id_same_price_timestamp_accepted` | BIN-04 Spot distinct trade IDs with same price/ts accepted | PASS |
| `test_spot_symbol_isolation` | BIN-04 Cross-symbol trade ID isolation | PASS |
| `test_spot_futures_product_isolation` | BIN-04 Spot vs Futures namespace isolation | PASS |
| `test_futures_agg_trade_duplicate_rejection` | BIN-04 Futures @aggTrade duplicate dropped | PASS |
| `test_futures_conflicting_payload_detection` | BIN-04 Conflicting duplicate detection and diagnostic logging | PASS |
| `test_lru_eviction_and_watermark_tracking` | BIN-04 FIFO eviction and range watermark tracking | PASS |
| `test_futures_rest_recovery_overlap_deduplication` | BIN-04 REST recovery overlap deduplication | PASS |
| `test_agg_metadata_single_match` | BIN-06 Single match ($l = f \implies \text{count} = 1$) | PASS |
| `test_agg_metadata_multi_match` | BIN-06 Multi-match ($l > f \implies \text{count} = l - f + 1$) | PASS |
| `test_agg_metadata_inverted_range_rejected` | BIN-06 Inverted range ($l < f$) strictly rejected | PASS |
| `test_agg_metadata_missing_f_or_l_rejected` | BIN-06 Missing $f$ or $l$ rejected | PASS |
| `test_agg_metadata_invalid_ids_rejected` | BIN-06 Non-integer, zero, or negative IDs rejected | PASS |
| `test_agg_metadata_invalid_price_or_qty_rejected` | BIN-06 Non-finite, zero, or negative price/qty rejected | PASS |
| `test_agg_metadata_valid_rpi_nq` | BIN-06 Valid RPI ($0 \le nq \le q$) preserved | PASS |
| `test_agg_metadata_contradictory_rpi_nq_rejected` | BIN-06 Contradictory RPI ($nq > q$ or $nq < 0$) rejected | PASS |
| `test_single_agg_event_not_exploded` | BIN-06 Single event not exploded into multiple ticks | PASS |
| `test_spot_agg_overlap_covered` | Section 2.E Spot aggregate range COVERED dropped | PASS |
| `test_spot_agg_overlap_partial` | Section 2.E Spot aggregate range PARTIAL_OVERLAP rejected | PASS |
| `test_spot_agg_overlap_disjoint` | Section 2.E Spot aggregate range DISJOINT accepted | PASS |
| `test_downstream_candle_and_footprint_volume_not_doubled` | Downstream candle, footprint, and timesales volume preserved | PASS |
| `test_footprint_delta_buyer_maker_semantics` | Maker flag $m=\text{True} \implies \text{Sell}$, $m=\text{False} \implies \text{Buy}$ | PASS |

---

### 4.2. Complete Binance Suite
```
backend/tests/test_binance_bounded_queues.py ...........                 [ 15%]
backend/tests/test_binance_orderbook_sync.py .....................       [ 43%]
backend/tests/test_binance_stale_watchdog_gaps.py ..................     [ 68%]
backend/tests/test_binance_trade_dedup_metadata.py ..................... [ 97%]
..                                                                       [100%]

============================= 73 passed in 1.73s ==============================
```

---

### 4.3. Phase 2 Backend Regression Suite (14 Test Files)
```
backend/tests/test_market_data_byte_budget.py .............              [  6%]
backend/tests/test_coindcx_per_instrument_queues.py ............         [ 12%]
backend/tests/test_coindcx_overflow_data_quality.py .................... [ 22%]
backend/tests/test_coindcx_overflow_data_quality_closure.py ........     [ 27%]
backend/tests/test_coindcx_persistence_durability.py ........            [ 31%]
backend/tests/test_candle_retention.py ..                                [ 32%]
backend/tests/test_exness_bounded_queues.py ...............              [ 39%]
backend/tests/test_exness_quote_accuracy.py .................            [ 48%]
backend/tests/test_exness_stale_watchdog_reconnect.py ................   [ 56%]
backend/tests/test_exness_closure_integrity.py ........                  [ 60%]
backend/tests/test_binance_bounded_queues.py ...........                 [ 66%]
backend/tests/test_binance_orderbook_sync.py .....................       [ 77%]
backend/tests/test_binance_stale_watchdog_gaps.py ..................     [ 86%]
backend/tests/test_binance_trade_dedup_metadata.py ..................... [ 98%]
..                                                                       [100%]

============================= 196 passed in 3.16s =============================
```

---

### 4.4. Full Frontend Vitest Suite
```
Test Files  63 passed (63)
     Tests  565 passed (565)
  Duration  26.62s
```

---

## 5. Scope Boundaries & Git Working Tree Audit

- **Modified Files in Task:**
  - `backend/app/market_data/binance/ws.py` (added `BinanceTradeDeduplicator`, `DedupResult`, `validate_binance_agg_trade_metadata`, dedup hooks)
  - `backend/app/market_data/binance/client.py` (strict validation in `fetch_binance_agg_trades`)
  - `backend/app/market_data/binance/__init__.py` (exported deduplicator, result, and validation function)
  - `backend/app/market_data/__init__.py` (safeguarded `_on_live_trade` and `_recover_binance_trade_gap`)
- **New Test File:**
  - `backend/tests/test_binance_trade_dedup_metadata.py` (23 tests)
- **Files Untouched:**
  - Zero modifications to CoinDCX or Exness algorithms.
  - Zero modifications to DNS fallback, orderbook sync, or byte budget manager.
  - All 23 tracked modified files preserved from previous sessions.
- **Process State:** Zero orphan `python.exe`, `node.exe`, or `pytest` background processes.

---

## 6. Closure Verdict

| Requirement | Implementation State | Test Coverage | Acceptance State |
|---|---|---|---|
| **BIN-04:** Native Identity Trade Deduplication | Implemented in `BinanceTradeDeduplicator` & `BinanceWebSocketAdapter` | 9 tests | **PASS** |
| **BIN-04:** Conflicting Duplicate Detection | Implemented with original payload preservation & diagnostic incident | 1 test | **PASS** |
| **BIN-04:** Reconnect / REST Recovery De-overlap | Implemented in `_recover_binance_trade_gap` & `_on_live_trade` | 2 tests | **PASS** |
| **BIN-04:** Spot Raw vs Aggregate Recovery Overlap | Implemented in `check_spot_agg_overlap` (Section 2.E) | 3 tests | **PASS** |
| **BIN-06:** Strict Aggregate Metadata Validation | Implemented in `validate_binance_agg_trade_metadata` | 6 tests | **PASS** |
| **BIN-06:** No Explosion / Exact Volume Preservation | Single event emitted; exact quantity $q$ preserved | 1 test | **PASS** |
| **BIN-06:** Retail Price Improvement (RPI) Validation | $0 \le nq \le q$ enforced; contradictory $nq > q$ rejected | 2 tests | **PASS** |
| **Engine Preservation:** Downstream Volume & Delta | Volume does not double; buyer-maker delta correctly mapped | 2 tests | **PASS** |
| **Regression Safety:** Full Phase 2 Backend Suite | 196 / 196 tests passing across 14 test suites | 196 tests | **PASS** |
| **Regression Safety:** Frontend Vitest Suite | 565 / 565 tests passing across 63 test suites | 565 tests | **PASS** |
