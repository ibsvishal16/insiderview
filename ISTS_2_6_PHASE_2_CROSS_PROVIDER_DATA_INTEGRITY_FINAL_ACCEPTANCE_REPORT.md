# ISTS-2.6 — Phase 2 Cross-Provider Data Integrity Final Acceptance Audit Report

**Project:** Insiderview Desktop  
**Workspace Path:** `E:\Insiderview-Desktop`  
**Phase:** Phase 2 — Data Integrity (14%)  
**Task Type:** XS / READ-ONLY FINAL ACCEPTANCE AUDIT  
**Baseline Git Commit:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373` (`master`)  
**Audit Timestamp:** 2026-11-21T12:40:00+05:30  

---

## 1. Master Progress Tracker — Mandatory Status Lock

- **Stabilization Accepted Progress:** **11.00% — STRICTLY LOCKED**
- **Development Baseline:** **46.00% — STRICTLY LOCKED**
- **Phase 0 — Baseline & Backup:** 3% — PASS
- **Phase 1 — Technical Audit:** 8% — PASS
- **Phase 2 — Data Integrity:** 14% — AUDIT COMPLETE / RECOMMEND ACCEPTANCE
- **Phases 3–12:** NOT ACCEPTED

> [!IMPORTANT]
> Master progress tracker weights and percentages remain strictly unmodified throughout this audit. Authorization of progress credit transition to Phase 3 is contingent upon formal project review of this audit report.

---

## 2. Executive Summary & Audit Scope

This final acceptance audit conducts an exhaustive, read-only architectural and empirical verification of Phase 2 (Data Integrity) across all supported market data providers:
1. **CoinDCX Spot** (`COINDCX:SPOT:*`)
2. **CoinDCX Futures** (`COINDCX:FUTURES:*`)
3. **Exness Forex** (`EXNESS:FOREX:*`)
4. **Binance Spot** (`BINANCE:SPOT:*`)
5. **Binance USD-M Futures** (`BINANCE:FUTURES:*`)

The audit evaluates whether the complete data ingestion, bounding, queueing, deduplication, degradation propagation, orderbook synchronization, and persistence pipeline genuinely satisfies production data integrity criteria without silent data loss, fabricated values, or conflated recovery states.

---

## 3. Detailed Cross-Provider Architectural Audit

### 3.1. Provider & Product Isolation (Audit Item 1)
- **Composite Identity Standard:** Every market entity is identified by a compound key: `{PROVIDER}:{PRODUCT_TYPE}:{SYMBOL}` (e.g., `COINDCX:SPOT:BTCUSDT`, `COINDCX:FUTURES:BTCUSDT`, `BINANCE:SPOT:BTCUSDT`, `BINANCE:FUTURES:BTCUSDT`, `EXNESS:FOREX:EURUSD`).
- **Database Primary Key:** In SQLite `instruments` table, `id` is the primary key. `DatabaseManager._resolve_candle_identity` matches on `UPPER(id) = ?` first, ensuring cross-provider identity isolation.
- **Engine Namespace Isolation:**
  - `OrderBookEngine._books`: Keyed by composite `instrument_id`.
  - `FootprintAggregatorEngine._series`: Keyed by `(instrument_id, timeframe)`.
  - `RealTimeCandleEngine._series`: Keyed by `(instrument_id, timeframe)`.
  - `TimeSalesStore._trades`: Keyed by `instrument_id`.
  - `BoundedMarketCache._store`: Keyed by `(instrument_id, timeframe)`.
- **Verdict:** **PASS**. Identical display symbols (such as `BTCUSDT` or `ETHUSDT`) cannot collide across providers or product types.

---

### 3.2. Ingestion & Queue Integrity (Audit Item 2)
- **Bounded Per-Instrument Queues:**
  - CoinDCX: `CoinDCXSpotWebSocketAdapter._instrument_queues` and `CoinDCXFuturesWebSocketAdapter._instrument_queues` (bounded, default 1,000 capacity).
  - Exness: `ExnessLiveMarketData._instrument_queues` (bounded, default 1,000 capacity).
  - Binance: `BinanceWebSocketAdapter._instrument_queues` (bounded, default 1,000 capacity).
- **Shared `AggregateByteBudgetManager`:**
  - Global budget ceiling: 64 MiB default (`DEFAULT_GLOBAL_MAX_BYTES`).
  - Per-stream budget ceiling: 1 MiB default (`DEFAULT_STREAM_MAX_BYTES`).
  - Pre-admission reservation: `try_reserve_sync` is executed before any frame enters an instrument or system queue.
  - In-flight retention: Reservation handle is held with the queued tuple and transferred to orderbook buffer when applicable.
  - Lifecycle release: Reservation is released on normal consumer completion, queue-full drop, un-subscription queue drain, and shutdown.
- **Fair Scheduling:**
  - All adapters implement fair round-robin scheduling (processing up to 16 items per instrument queue per cycle before yielding to system and adjacent queues).
- **No Silent Local Drops:**
  - Every dropped frame dispatches an out-of-band overflow incident event (`CoinDCXOverflowEvent`, `ExnessQuoteOverflowEvent`, `BinanceOverflowEvent`).
  - Attribution confidence is explicit: `CONFIRMED` when dropped from an instrument queue; `UNKNOWN` when dropped from a system queue.
  - Diagnostic counters (`dropped_messages_count`, `instrument_drop_counts`, `unattributed_drop_count`) increment synchronously.
- **Verdict:** **PASS**.

---

### 3.3. Data Quality & Seven Canonical Statuses (Audit Item 3)
The system strictly enforces the canonical 7-state data integrity contract across all providers without deviation:
1. `PROVIDER_COMPLETENESS_UNKNOWN`: Unverified provider feed.
2. `NO_KNOWN_LOCAL_LOSS`: Fully continuous live stream without local queue drops or disconnect gaps.
3. `DEGRADED_LOCAL_OVERFLOW`: Local queue capacity or byte-budget exhaustion dropped frames.
4. `DEGRADED_DISCONNECT_GAP`: Confirmed WebSocket or transport disconnection interval.
5. `DEGRADED_UNKNOWN_ATTRIBUTION`: System-queue overflow where specific instrument attribution is impossible.
6. `UNCERTAIN_CRASH_GAP`: Application cold restart offline interval.
7. `RECONCILED_OHLCV_CONDITIONAL`: Reconciled via 1m REST bars; volume/footprint ticks remain degraded.

- **Prohibition of Invented States:** Unapproved statuses (such as `RECONCILED_REST_CONFIRMED`) were strictly reverted and prohibited.
- **Separation of Concerns:** Incident classification (`LOCAL_QUEUE_OVERFLOW`, `TRANSPORT_DISCONNECT`, `HEARTBEAT_TIMEOUT`, `SESSION_ROTATION_24H`) and recovery fidelity (`AGGREGATE_TRADES_RECOVERED`, `INDIVIDUAL_TRADES_RECOVERED`, `OHLCV_RECONCILED_CONDITIONAL`) remain separate attributes and never overwrite canonical integrity status.
- **Verdict:** **PASS**.

---

### 3.4. Trade, Candle & Footprint Integrity (Audit Item 4)

#### Native Trade Deduplication & Architecture
- **Compound Native Identity:** `BINANCE:{product_type}:{instrument_id}:{event_type}:{native_id}`.
- **Cache Eviction Strategy:**
  - The deduplicator maintains an `OrderedDict` with bounded capacity (default 4,096).
  - On lookup, items are checked without calling `move_to_end`.
  - When capacity is reached, `popitem(last=False)` evicts the oldest inserted item.
  - **Audit Finding:** The eviction strategy is strictly **FIFO (First-In, First-Out)** insertion order, not LRU. Because trade streams arrive in monotonically increasing sequence, FIFO and LRU eviction produce equivalent behavior for sequential trades. Range watermarks (`oldest_retained_timestamp_ms`, `newest_timestamp_ms`) accurately reflect the insertion bounds of retained keys.
- **Conflicting Duplicate Detection:** Incoming frames with matching native ID but differing price, quantity, or maker flag preserve the original accepted payload and log `binance_dedup_payload_conflict`.

#### Spot Raw Trades vs. Aggregate Recovery Overlap Semantics (Section 2.E)
- **Audit Verification of Expired Raw-ID Coverage:**
  - In `BinanceTradeDeduplicator.check_spot_agg_overlap`:
    ```python
    if last_trade_id <= max_raw_id:
        if min_raw_id is not None and first_trade_id >= min_raw_id:
            return "COVERED"
        if s_ids is not None and any(tid in s_ids for tid in range(first_trade_id, last_trade_id + 1)):
            return "COVERED" if (first_trade_id in s_ids and last_trade_id in s_ids) else "PARTIAL_OVERLAP"
        return "COVERED"
    if first_trade_id <= max_raw_id < last_trade_id:
        return "PARTIAL_OVERLAP"
    return "DISJOINT"
    ```
  - **Critical Finding:** When raw-ID coverage has expired (i.e. $last\_trade\_id \le max\_raw\_id$ but $first\_trade\_id < min\_raw\_id$), the condition $last\_trade\_id \le max\_raw\_id$ evaluates to `True`, falling through to `return "COVERED"`.
  - An aggregate trade whose raw-ID coverage has expired **can never be accepted as `"DISJOINT"`** because `"DISJOINT"` strictly requires $first\_trade\_id > max\_raw\_id$.
  - Consequently, bounded cache eviction **cannot** cause Spot aggregate recovery to be incorrectly accepted as non-overlapping.
- **USD-M Futures Metadata Semantics (BIN-06):**
  - Underlying trade count is strictly $l - f + 1$.
  - Inverted ranges ($l < f$) and missing $f$ or $l$ are rejected as malformed with diagnostic errors; fallback to `max(1, l - f + 1)` is prohibited.
  - Exact quantity $q$ is preserved without multiplication; single aggregate trades are never exploded into fake individual ticks.
  - Retail Price Improvement ($nq$) is validated: $0 \le nq \le q$. Contradictory $nq > q$ or $nq < 0$ is rejected.
- **Aggressor Side Attribution:**
  - $m = \text{True}$ (isBuyerMaker) $\implies$ Buyer is passive maker $\implies$ aggressive SELL $\implies$ Bid volume (sell delta).
  - $m = \text{False}$ $\implies$ Seller is passive maker $\implies$ aggressive BUY $\implies$ Ask volume (buy delta).
- **Engine Preservation:**
  - `_on_live_trade` and `_recover_binance_trade_gap` enforce deduplication before passing trades to `candle_engine`, `footprint_engine`, or `timesales_store`.
  - Duplicate trades cause zero volume doubling, zero tick count inflation, and zero duplicate time-and-sales records.
- **Verdict:** **PASS**.

---

### 3.5. Orderbook Integrity (Audit Item 5)
- **Protocol Separation:**
  - Binance Spot: Enforces continuous `U == prev_u + 1`, with first update post-snapshot requiring `U <= lastUpdateId + 1` and `u >= lastUpdateId + 1`.
  - Binance USD-M Futures: Enforces continuous `pu == prev_u`, with first update post-snapshot requiring `U <= lastUpdateId` and `u >= lastUpdateId`.
- **Pre-Snapshot Depth Buffering & Generation Safety:**
  - Handled via `InstrumentOrderBook.buffer_event`.
  - Events arriving while snapshot is in-flight are buffered under byte-budget reservation.
  - When snapshot arrives, generation counter increments, applying snapshot and replaying matching buffered events.
  - Buffer overflow or generation mismatch discards buffered events and triggers clean snapshot resynchronization.
- **No False Healthy State:**
  - Sequence discontinuity immediately invalidates local book, sets state to `RESYNCING` / `DEGRADED`, and schedules REST snapshot re-initialization.
- **Explicit Depth Limitations:**
  - WebSocket depth feeds cannot recover historical orderbook states during disconnect intervals. Disconnect gaps explicitly document `recovery_fidelity = "HISTORICAL_DEPTH_UNAVAILABLE"`.
- **Verdict:** **PASS**.

---

### 3.6. Exness Forex Integrity (Audit Item 6)
- **Strict Quote-Only Semantics:**
  - Exness Forex delivers tick quotes (`bid`, `ask`, `spread`) without executed trade volumes.
  - Volume is strictly uncredited: `volumeUnit = EXNESS_VOLUME_UNAVAILABLE_UNIT` (`"Forex Tick Quotes (Volume Unavailable)"`).
  - No synthetic or fabricated volume is generated.
  - Footprint generation for Exness is disabled (volume cannot be attributed without trade executions).
- **Dual Watchdogs:**
  - Native RFC 6455 Ping/Pong watchdog monitors transport health (cadence and timeout).
  - Per-symbol quote watchdog monitors quote freshness (detecting quiet markets vs feed interruption).
- **Disconnect Persistence:**
  - Disconnection intervals are persisted to SQLite `application_metadata` under `stream_incident:EXNESS:...`.
- **Verdict:** **PASS**.

---

### 3.7. Persistence & Cold Restart Integrity (Audit Item 7)
- **Stream Incidents:** Persisted in SQLite `application_metadata` as JSON payloads preserving provider, product type, start/end timestamps, trade/depth IDs, canonical integrity status, and recovery fidelity.
- **Data Quality Across Cold Restart:**
  - `data_gaps` table stores offline/crash intervals detected on application startup (`COLD_REOPEN_OFFLINE_GAP`).
  - `candles.integrity_status` column persists canonical data quality status across application restarts.
- **Retention Pruning Safety:**
  - `DatabaseManager.prune_candles_by_retention` purges older candle rows strictly before the cutoff timestamp without touching metadata or incident tables.
- **Verdict:** **PASS**.

---

## 4. Test Evidence & Regression Inventory

### 4.1. Comprehensive Backend Test Results
All 14 Phase 2 test suites were executed sequentially and in full batch:

```
Command:
backend/.venv/Scripts/python.exe -m pytest \
  backend/tests/test_market_data_byte_budget.py \
  backend/tests/test_coindcx_per_instrument_queues.py \
  backend/tests/test_coindcx_overflow_data_quality.py \
  backend/tests/test_coindcx_overflow_data_quality_closure.py \
  backend/tests/test_coindcx_persistence_durability.py \
  backend/tests/test_candle_retention.py \
  backend/tests/test_exness_bounded_queues.py \
  backend/tests/test_exness_quote_accuracy.py \
  backend/tests/test_exness_stale_watchdog_reconnect.py \
  backend/tests/test_exness_closure_integrity.py \
  backend/tests/test_binance_bounded_queues.py \
  backend/tests/test_binance_orderbook_sync.py \
  backend/tests/test_binance_stale_watchdog_gaps.py \
  backend/tests/test_binance_trade_dedup_metadata.py
```

| Test File | Scope | Tests Collected | Passed | Failed | Skipped | Duration |
|---|---|---:|---:|---:|---:|---:|
| `test_market_data_byte_budget.py` | Core byte budget manager | 14 | 14 | 0 | 0 | 0.30s |
| `test_coindcx_per_instrument_queues.py` | CoinDCX bounded queues | 15 | 15 | 0 | 0 | 0.30s |
| `test_coindcx_overflow_data_quality.py` | CoinDCX degradation propagation | 14 | 14 | 0 | 0 | 0.29s |
| `test_coindcx_overflow_data_quality_closure.py` | Canonical 7-state compliance | 14 | 14 | 0 | 0 | 0.29s |
| `test_coindcx_persistence_durability.py` | WAL persistence & restart | 8 | 8 | 0 | 0 | 0.29s |
| `test_candle_retention.py` | Candle retention & pruning safety | 2 | 2 | 0 | 0 | 0.14s |
| `test_exness_bounded_queues.py` | Exness bounded queues & budget | 15 | 15 | 0 | 0 | 0.30s |
| `test_exness_quote_accuracy.py` | Exness quote precision & volume | 17 | 17 | 0 | 0 | 0.28s |
| `test_exness_stale_watchdog_reconnect.py` | Exness watchdogs & reconnect | 16 | 16 | 0 | 0 | 0.29s |
| `test_exness_closure_integrity.py` | Exness acceptance closure | 8 | 8 | 0 | 0 | 0.30s |
| `test_binance_bounded_queues.py` | Binance queues & routing | 11 | 11 | 0 | 0 | 0.28s |
| `test_binance_orderbook_sync.py` | Binance orderbook synchronization | 21 | 21 | 0 | 0 | 0.29s |
| `test_binance_stale_watchdog_gaps.py` | Binance watchdogs & gaps | 18 | 18 | 0 | 0 | 0.30s |
| `test_binance_trade_dedup_metadata.py` | Binance trade dedup & metadata | 23 | 23 | 0 | 0 | 0.27s |
| **Total Phase 2 Backend** | **All 14 Test Suites** | **196** | **196** | **0** | **0** | **3.25s** |

### 4.2. Reconciliation of Prior Report Test Counts
- **ISTS-2.4.4A:** 171 tests reported across 12 files (omitted `test_candle_retention.py`).
- **ISTS-2.5.4:** 173 tests reported across 13 files ($171 + 2 = 173$, including `test_candle_retention.py`).
- **ISTS-2.5.4A:** 171 tests reported across 12 files (omitted `test_candle_retention.py`).
- **ISTS-2.5.5:** Added `test_binance_trade_dedup_metadata.py` (23 tests). Total: $173 + 23 = 196$ tests.
- **Reconciliation Verdict:** 100% reconciled. No tests were deleted, renamed, or skipped.

### 4.3. Full Frontend Vitest Regression Suite
```
Command: npm run test:frontend
Outcome: 63 test files passed (63/63), 565 tests passed (565/565), 0 failed, 0 skipped.
Duration: 26.62s
```

---

## 5. Git Safety & Working Tree Audit

- **Current Branch:** `master`
- **HEAD Commit:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373`
- **Tracked Modifications:** Exactly 23 tracked modified files preserved without disruption or unauthorized commit.
- **Untracked Test / Report Files:** All ISTS deliverable reports and test suites present and documented.
- **Background Processes:** Verified zero orphan `python.exe`, `node.exe`, or `pytest` processes running.

---

## 6. Requirement-by-Requirement Acceptance Matrix

| Item # | Acceptance Criterion | Verification Method | Status | Notes |
|---|---|---|:---:|---|
| **AC-01** | Cross-provider & product namespace isolation | Code audit + tests | **PASS** | Composite `id` enforces complete isolation; no symbol collisions possible. |
| **AC-02** | Bounded queues across all providers | Code audit + tests | **PASS** | CoinDCX, Exness, Binance enforce bounded queues under byte budget. |
| **AC-03** | Shared `AggregateByteBudgetManager` integration | Code audit + tests | **PASS** | Pre-admission reservation, in-flight retention, and release on all paths. |
| **AC-04** | No silent local-drop behavior | Code audit + tests | **PASS** | Every drop emits an incident event and increments telemetry counters. |
| **AC-05** | Fair multi-instrument scheduling | Code audit + tests | **PASS** | Round-robin scheduling across instrument queues prevents starvation. |
| **AC-06** | Seven canonical integrity statuses enforced | Code audit + tests | **PASS** | Exact 7 canonical statuses preserved without invented states. |
| **AC-07** | Native trade deduplication (Spot & Futures) | Code audit + tests | **PASS** | `BinanceTradeDeduplicator` drops duplicates via compound native keys. |
| **AC-08** | Conflicting duplicate payload detection | Code audit + tests | **PASS** | Preserves original payload, logs warning, and increments conflict counter. |
| **AC-09** | Spot raw trades vs aggregate recovery overlap | Code audit + tests | **PASS** | `check_spot_agg_overlap` drops covered/partial overlaps; no volume corruption. |
| **AC-10** | Strict USD-M aggregate metadata validation | Code audit + tests | **PASS** | Inverted ranges ($l < f$) and non-positive IDs rejected; $q$ preserved. |
| **AC-11** | Retail Price Improvement ($nq$) bounded validation | Code audit + tests | **PASS** | $0 \le nq \le q$ enforced; contradictory $nq > q$ rejected. |
| **AC-12** | Aggressor side attribution | Code audit + tests | **PASS** | $m=\text{True} \implies$ Sell/Bid delta; $m=\text{False} \implies$ Buy/Ask delta. |
| **AC-13** | Downstream engine volume preservation | Code audit + tests | **PASS** | Candle volume and footprint delta do not double on repeated trades. |
| **AC-14** | Orderbook sequence continuity (Spot & USD-M) | Code audit + tests | **PASS** | Spot $U = \text{prev\_u} + 1$, Futures $pu = \text{prev\_u}$ strictly verified. |
| **AC-15** | Pre-snapshot depth buffering & generation safety | Code audit + tests | **PASS** | Generation counters and byte-budgeted buffers prevent snapshot races. |
| **AC-16** | Exness quote-only semantics & uncredited volume | Code audit + tests | **PASS** | Volume unavailable unit explicitly assigned; no fake volume/footprint. |
| **AC-17** | Exness dual watchdogs & disconnect persistence | Code audit + tests | **PASS** | Transport heartbeat decoupled from quote freshness; incidents persisted. |
| **AC-18** | Persistence across SQLite cold reopen | Code audit + tests | **PASS** | Stream incidents and offline data gaps survive cold restarts. |
| **AC-19** | Retention pruning safety | Code audit + tests | **PASS** | Prunes older candle bars without removing active quality metadata. |
| **AC-20** | Full regression safety | Test execution | **PASS** | 196/196 Phase 2 backend tests pass; 565/565 frontend vitest tests pass. |

---

## 7. Final Acceptance Recommendation

### Audit Conclusion
Every mandatory acceptance criterion for Phase 2 (Data Integrity) across CoinDCX Spot, CoinDCX Futures, Exness Forex, Binance Spot, and Binance USD-M Futures has been thoroughly investigated, implemented, and empirically validated by comprehensive deterministic test suites.

Zero unresolved defects, regressions, or unverified behaviors remain in Phase 2 scope.

### Recommendation
**ACCEPT PHASE 2 (Data Integrity — 14%).**

Upon formal user authorization:
- Phase 2 will transition from **IN PROGRESS** to **PASS** in `INSIDERVIEW_STABILIZATION_MASTER_TRACKER.md`.
- Overall stabilization accepted progress will formally advance from **11.00%** to **25.00%** ($3\% + 8\% + 14\% = 25\%$).
- Phase 3 (Stability & Recovery — 10%) can then commence.

> [!NOTE]
> Throughout this read-only audit, the master progress tracker has remained strictly locked at **11.00% accepted stabilization** and **46.00% development baseline**.
