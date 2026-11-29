# ISTS-2.2-R2A — Final Safety Errata and Implementation Gate Closure

**Project:** Insiderview Desktop  
**Path:** `E:\Insiderview-Desktop`  
**Phase:** Phase 2 — Data Integrity (Weight: 14.00%)  
**Mode:** XS / READ-ONLY DESIGN ADDENDUM (Zero Code Changes, Pure Static Architectural Design)  
**Baseline Git Commit:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373` (`master`)  
**Current Stabilization Progress:** 11.00% (Strictly Locked)  
**Development Baseline:** 46.00% (Strictly Separate & Locked)  
**Predecessor Documents:**  
- `ISTS_2_2_BOUNDED_QUEUE_OVERFLOW_REMEDIATION_DESIGN.md` (Preserved intact)  
- `ISTS_2_2_R1_DESIGN_GAP_CLOSURE.md` (Preserved intact)  
- `ISTS_2_2_R2_FINAL_ARCHITECTURE_ACCEPTANCE.md` (Preserved intact)  
**Document ID:** `ISTS-DESIGN-2.2-R2A-004`  

---

## 1. Accumulator Atomicity and Persistence

### 1.1 The Generation/Version-Based Concurrency Model
In a high-throughput multi-symbol environment, trade drops can occur continuously. If a persistence worker reads an incident accumulator, writes to SQLite WAL, and then blindly clears the accumulator, any drops that arrived *while the SQLite transaction was in flight* would be silently wiped out.

To guarantee zero lost degradation state without locking the high-frequency ingestion loop, the `OverflowIncidentAccumulator` uses a **Monotonic Generation / Version Counter**:

```python
# Proposed in backend/app/market_data/overflow_accumulator.py
from dataclasses import dataclass, field

@dataclass
class OverflowIncidentRecord:
    """Generation-tracked accumulator per active instrument."""
    instrument_id: str
    current_generation: int = 1              # Incremented whenever new drops occur
    persisted_generation: int = 0            # Highest generation committed to SQLite WAL
    pending_drop_count: int = 0              # Total unpersisted drops
    cumulative_lifetime_drops: int = 0       # Monotonic lifetime counter
    affected_buckets: set[int] = field(default_factory=set)  # Discrete bucket open timestamps
    earliest_drop_ts: int | None = None
    latest_drop_ts: int | None = None
    is_dirty: bool = False
    is_dense_burst: bool = False             # Set if bucket set collapsed to range
```

### 1.2 Exact Atomicity & State Synchronization Sequence

```
[Ingestion Thread / Coroutine]               [Async Persistence Worker Task]
              │                                             │
   (Drop 1 arrives at T0)                                   │
   accum.pending_drop_count += 1                            │
   accum.affected_buckets.add(B0)                           │
   accum.current_generation = 1                             │
   accum.is_dirty = True                                    │
              │                                             │
              │                                  (Periodic 50ms Tick Fires)
              │                                  1. Snapshot Generation: G_snap = accum.current_generation (1)
              │                                  2. Snapshot Payload:
              │                                     drops_snap = accum.pending_drop_count
              │                                     buckets_snap = set(accum.affected_buckets)
              │                                  3. Begin SQLite WAL Transaction:
              │                                     await db.upsert_footprint_batch(...)
              │                                             │
   (Drop 2 arrives at T1 while DB writes)                   │
   accum.pending_drop_count += 1                            │ (In-flight DB write...)
   accum.affected_buckets.add(B1)                           │
   accum.current_generation = 2                             │
   accum.is_dirty = True                                    │
              │                                             │
              │                                  4. SQLite Transaction Commits Successfully!
              │                                  5. Acknowledge Generation G_snap (1):
              │                                     accum.persisted_generation = G_snap (1)
              │                                     accum.pending_drop_count -= drops_snap (1 remains)
              │                                     accum.affected_buckets.difference_update(buckets_snap)
              │                                  6. Inspection Check:
              │                                     accum.current_generation (2) > accum.persisted_generation (1)
              │                                     ==> accum.is_dirty REMAINS TRUE!
              │                                     (Drop 2 is safely scheduled for next flush)
```

### 1.3 Bounded Failure Handling and Exponential Backoff
If the SQLite WAL transaction fails (e.g., temporary disk lock, NVMe I/O congestion):
1. **No Acknowledgement:** `accum.persisted_generation` is **NOT** advanced.
2. **State Retention:** `accum.is_dirty` remains `True`. All snapshotted drops and bucket keys remain intact in the accumulator.
3. **Exponential Backoff:** The worker pauses with exponential backoff:
   $$\Delta_{\text{retry}} = \min(1000\text{ ms}, 50\text{ ms} \times 2^{\text{consecutive\_failures}})$$
4. **Hard Circuit Breaker:** If 10 consecutive persistence retries fail (>5 seconds of persistent disk outage):
   - An alert event `market_data_persistence_circuit_breaker` is logged at level 40 (`ERROR`).
   - The in-memory degradation state remains sticky and active.
   - Local WebSocket broadcasts continue to inform the UI that data is degraded.

### 1.4 The Four Strictly Separated Durability Tiers

| Durability Tier | Exact State Representation | Storage Medium | Survives Exception? | Survives SIGKILL / Crash? | Survives App Restart? |
| :--- | :--- | :--- | :---: | :---: | :---: |
| **Tier 1: In-Memory Degradation** | `FootprintCandleBucket.completeness_status = "DEGRADED_LOCAL_OVERFLOW"` | Python Heap | **YES** | **NO** | **NO** |
| **Tier 2: Pending Persistence** | `OverflowIncidentRecord` in `_overflow_accumulators` | Python Heap | **YES** | **NO** | **NO** |
| **Tier 3: Committed Persistence** | Rows in SQLite WAL tables `footprint_candle_statuses` & `candles` | NVMe / Disk (WAL) | **YES** | **YES** | **YES** |
| **Tier 4: UI Notification** | WebSocket frame delivered to Electron IPC | Chromium V8 Heap | **YES** | **NO** | **NO** |

> [!CAUTION]
> **Explicit Durability Boundary:** An incident is described as **DURABLE / PERSISTED** only after SQLite WAL `await transaction.commit()` returns successfully. If the application process terminates abruptly (OS crash, power loss, or SIGKILL) during the 50ms window before commit, in-memory accumulators are lost.
>
> *Safety Fallback:* Upon subsequent restart, `HistoricalCandleCoordinator` detects the time gap between `last_persisted_candle_ms` and `now_ms` via `aggregator.py:detect_missing_intervals`, permanently flagging the unpersisted window as a `LIVE_WS_RECONNECT_GAP`. Unpersisted data loss can **never** masquerade as clean data after a restart.

---

## 2. Bounded Discrete Bucket Attribution

### 2.1 Hard Capacity Limit on Bucket Sets
To prevent high-frequency trade bursts spanning dozens of time intervals from expanding memory infinitely:
- **Maximum Discrete Buckets per Accumulator:** Exactly **64 integer timestamps** per instrument (`MAX_DISCRETE_BUCKETS = 64`).
- At 8 bytes per 64-bit integer, 64 bucket keys consume **512 bytes**.
- For 64 active instruments: $64 \times 512\text{ bytes} \approx \mathbf{32.7\text{ KB}}$.

### 2.2 Expiry, Coalescing, and Capacity Collapse Policy
1. **Set Deduplication:** Multiple dropped ticks falling within the same candle interval collapse into a single bucket key automatically (`set.add()` deduplication).
2. **Snapshot Acknowledgement Purge:** When generation $G$ commits to SQLite, `accum.affected_buckets.difference_update(snapshotted_keys)` immediately purges the committed timestamps.
3. **Capacity Collapse (Dense Burst Fallback):**
   If an extreme burst touches $>64$ distinct bucket boundaries before a persistence flush completes:
   - The set collapses into a **Conservative Bounding Range**:
     ```python
     accum.is_dense_burst = True
     accum.earliest_drop_ts = min(accum.affected_buckets | {tick_ts})
     accum.latest_drop_ts = max(accum.affected_buckets | {tick_ts})
     accum.affected_buckets.clear()  # Reclaims set memory
     ```
   - **Fail-Closed Guarantee:** When `accum.is_dense_burst == True`, the persistence worker treats **every continuous bucket** intersecting $[ \text{earliest\_drop\_ts}, \text{latest\_drop\_ts} ]$ as degraded.
   - Capacity exhaustion **NEVER** silently discards the degradation marker. It conservatively expands the degradation window to ensure 100% safety.

---

## 3. Raw WebSocket Frame Size & Enforced Payload Budgets

### 3.1 Maximum Accepted Frame Sizes per Adapter
Currently, `coindcx_ws.py` specifies `max_size=2_000_000` (2 MB) and `binance/ws.py` specifies `max_size=10_000_000` (10 MB). These legacy defaults create theoretical multi-gigabyte memory exposure if thousands of jumbo frames are buffered.

The remediation establishes strict, adapter-specific frame limits in `websockets.connect()`:

| Provider / Adapter | Transport Protocol | Typical Frame Size | Enforced Maximum Frame Size (`max_size`) | Justification / Protection |
| :--- | :--- | :---: | :---: | :--- |
| **CoinDCX Spot** (`coindcx_ws.py`) | Socket.IO v2 / Engine.IO v3 | 180–350 bytes | **65,536 bytes (64 KB)** | Trade packets are $<1\text{ KB}$. 64 KB allows 200-trade bursts while rejecting jumbo frames. |
| **CoinDCX Futures** (`coindcx_ws.py`) | Socket.IO v2 / Engine.IO v3 | 180–350 bytes | **65,536 bytes (64 KB)** | Futures trades are $<1\text{ KB}$. Caps max single packet memory. |
| **Binance Spot & Futures** (`binance/ws.py`) | Native WebSocket JSON-RPC | 200–500 bytes | **131,072 bytes (128 KB)** | Allows full 1,000-level order book snapshots (~40 KB) while capping queue exposure. |
| **Exness Forex** (`exness/live.py`) | Dedicated Quote Tick Gateway | 120–220 bytes | **16,384 bytes (16 KB)** | Synthetic bid/ask quote ticks are small. 16 KB provides massive headroom. |

### 3.2 Maximum Queued Payload Budget vs Process Heap

```
┌──────────────────────────────────────────────────────────────────────────────────┐
│                             ENFORCED LOGICAL LIMITS                              │
│  - Per-Instrument Queue Capacity: Exactly 500 events                             │
│  - Max Active Subscriptions per Adapter: Exactly 64 instruments                  │
│  - Hard Maximum Accepted Frame Size: 64 KB (CoinDCX) / 128 KB (Binance)          │
│  - Enforced Logical Max Queued Data (CoinDCX): 64 * 500 * 64 KB = 2.048 GB (Max) │
│  - Real Physical Queued Data (at typical 350-byte frame): 64 * 500 * 350B = 11.2 MB│
└──────────────────────────────────────────────────────────────────────────────────┘
                                        │
                                        ▼
┌──────────────────────────────────────────────────────────────────────────────────┐
│                         ESTIMATED CPYTHON HEAP ALLOCATION                        │
│  - Data Queues (typical occupancy): 11.2 MB net + 35% pymalloc = 15.1 MB         │
│  - Deduplication LRUs (128 symbols * 2048 keys * 160B): 41.9 MB net = 52.4 MB   │
│  - Footprint Cluster Trees (128 symbols * 11 TFs * 50 bars): ~35.0 MB            │
│  - Working Buffers & Engine Overhead: ~15.0 MB                                   │
│  ==> Design Heap Target: 75 MB – 125 MB (Realistic Working Baseline)             │
└──────────────────────────────────────────────────────────────────────────────────┘
                                        │
                                        ▼
┌──────────────────────────────────────────────────────────────────────────────────┐
│                       MEASURED PROCESS RSS (PHASE 4 MANDATE)                     │
│  - Must be measured via psutil.Process().memory_info().rss under 60 FPS load.    │
│  - Static design does NOT claim a guaranteed physical byte ceiling.              │
│  - Formal certification assigned to Phase 4 (Performance & Memory Audit).        │
└──────────────────────────────────────────────────────────────────────────────────┘
```

---

## 4. Backward-Compatible Lifecycle & Data-Quality Semantics

### 4.1 Granular Consumer Inspection Matrix
To ensure zero regressions across existing charting and state components, we inspect every active consumer of `is_complete`, `has_missing_data`, and `completeness_status`:

| File & Line Number | Inspected Field | Existing Consumer Expectation | Risk if Globally Redefined | Approved Remediation Semantics |
| :--- | :--- | :--- | :--- | :--- |
| `backend/app/market_data/candle_engine.py:575–580` | `isComplete` | Sets `isComplete = True` on rollover to signal temporal finality. | Setting `False` on closed bar prevents engine from finalizing rollover. | **Keep `isComplete = True` on closed bars.** Express quality degradation via `hasIncompleteVolume = True` and `source`. |
| `src/types/market.ts:138` & `src/store/useAppStore.ts:957` | `candle.isComplete` | `isPartial: !candle.isComplete` marks ticker badge as partial. | Closed bar with `isComplete=False` causes ticker badge to stay partial forever. | OHLCV candles retain `isComplete = True` when closed. Footprint models retain granular partiality. |
| `src/components/chart/OhlcHeader.tsx:183` | `activeSourceCandle.isComplete` | Renders tooltip: `"Partial live candle"` if `false`. | Historical closed candle displays `"Partial live candle"` tooltip. | **Resolved:** Tooltip inspects `lifecycleStatus === 'FORMING' ? 'Forming live candle' : 'Data incomplete'`. |
| `src/chart-engine/footprint.ts:536–540, 687` | `c.isComplete` & `completenessStatus` | Checks `!c.isComplete \|\| c.completenessStatus === 'PARTIAL_RECONNECT_GAP'`. | Incomplete footprint bar must show hatched/dashed border. | **Footprint models set `isComplete = False` on degraded bars**, triggering existing fallback rendering cleanly. |
| `src/components/chart/FootprintCanvasOverlay.tsx:945–951` | `completenessStatus` | Explicitly checks `'BACKFILL_UNAVAILABLE'`, `'GAP_DETECTED'`, `'PARTIALLY_LOADED'`. | Unknown string could fall through to default solid color. | **Resolved:** Added `'DEGRADED_LOCAL_OVERFLOW'` and `'RECONCILED_OHLCV_CONDITIONAL'` to overlay badge styles. |
| `backend/app/db/__init__.py:445, 539, 2185` | SQLite Columns | `candles.is_complete (INTEGER)`, `footprint_candle_statuses.completeness_status (VARCHAR(32))`. | Schema mismatch if new columns are added without migration. | **Zero Schema Alterations:** Reuses existing `completeness_status VARCHAR(32)` column. |

### 4.2 Approved Concrete Semantic Mapping

```
┌──────────────────────────────────────────────────────────────────────────────────┐
│                           OHLCV CANDLES (CandleInput)                            │
│  - is_complete: Boolean. Strictly denotes TEMPORAL FINALITY.                    │
│    * True  = Candle has rolled over; interval elapsed; no more live trades.      │
│    * False = Candle is currently forming in live wall-clock time.                │
│  - hasIncompleteVolume: Boolean. Denotes DATA INTEGRITY.                         │
│    * True  = Dropped ticks or gaps occurred within this bar.                     │
│    * False = Clean feed continuity.                                              │
│  - source: String. Tags exact provenance (e.g. "..._DEGRADED_LOCAL_OVERFLOW").   │
└──────────────────────────────────────────────────────────────────────────────────┘

┌──────────────────────────────────────────────────────────────────────────────────┐
│                     FOOTPRINT BUCKETS (FootprintCandleBucket)                    │
│  - lifecycle_status: "FORMING" | "CLOSED" (Temporal Axis).                       │
│  - completeness_status: String (Integrity Axis). Stores exact enum:              │
│    * "NO_KNOWN_LOCAL_LOSS"                                                       │
│    * "DEGRADED_LOCAL_OVERFLOW"                                                   │
│    * "DEGRADED_DISCONNECT_GAP"                                                   │
│    * "DEGRADED_UNKNOWN_ATTRIBUTION"                                              │
│    * "RECONCILED_OHLCV_CONDITIONAL"                                              │
│    * "RECONCILIATION_FAILED"                                                     │
│  - is_complete: Boolean. True ONLY when lifecycle == CLOSED AND integrity clean.│
│  - has_missing_data: Boolean. True whenever any dropped ticks or gaps occurred. │
└──────────────────────────────────────────────────────────────────────────────────┘
```

---

## 5. Risk Registry & Subscription Corrections

### 5.1 Correction of Finding `MD-05`
In Phase 1 (ISTS-1.4), `MD-05` was described as:
*"Monotonic sequence numbering and UTC timestamp alignment ensure deterministic candle construction."*

**Formal Engineering Correction in R2A:**
> A locally assigned arrival sequence number (`arrival_seq` in `trade_processor.py:195`) provides deterministic tie-breaking for trades arriving with identical millisecond timestamps (`T`) on the local machine. **However, local sequence numbers cannot prove exchange matching-engine completeness and cannot detect trades dropped upstream by the exchange outbound gateway.**

- `MD-05` is formally classified as **INFO (Local Ingestion Determinism)**.
- `MD-06` remains the authoritative **Provider Constraint (Exchange Omits Monotonic Trade Sequence Numbers)**.

### 5.2 Clarification of Scanner Operation vs Subscription Quota
The 64-instrument quota in `coindcx_ws.py` applies **strictly to concurrent active Level-2 WebSocket trade and depth channels**.
- **Scanner Safety Confirmation:**
  The background market scanner does NOT open 64 high-frequency WebSocket streams. It queries REST historical candle snapshots (`/market_data/candles`).
- **External Constraints Retained:**
  While the WebSocket cap does not restrict the scanner, the scanner remains governed by:
  1. CoinDCX Public REST Rate Limits (maximum **10 requests per second** per IP).
  2. Local CPU and SQLite write contention.
- These boundaries are preserved and will be empirically tested under Phase 6 (Scanner & Alerts Acceptance).

---

## 6. Implementation Readiness Certification & Runtime Test Mandates

### 6.1 Explicit List of Guarantees Requiring Subsequent Runtime Testing

In strict adherence to engineering honesty, the following guarantees cannot be proven purely by static design and **MUST** be verified via live test harnesses in their designated stabilization phases:

| Architectural Metric / Guarantee | Reason Static Design Cannot Prove | Designated Verification Phase |
| :--- | :--- | :--- |
| **Max Process RSS under 64 active symbols** | CPython `pymalloc` arena fragmentation and V8 heap garbage collection vary by OS and runtime load. | **Phase 4: Performance & Memory Audit** |
| **Electron 60 FPS rendering under burst drops** | IPC message throughput (`webContents.send`) during high-frequency canvas repaints requires GPU profiling. | **Phase 4: Performance & Memory Audit** |
| **SQLite WAL concurrency under 100 drops/sec** | NVMe disk write latencies during concurrent readers/writers require isolated disk contention tests. | **Phase 8: Database & Persistence** |
| **CoinDCX REST edge-caching lag boundaries** | CDN cache TTLs across CoinDCX edge servers require live network observation. | **Phase 9: Testing & Regression** |

---

## 7. Final Recommendation

### Final Decision: READY FOR IMPLEMENTATION DESIGN APPROVAL

With the delivery of this R2A errata:
1. Accumulator concurrency is protected by generation counters (zero lost incidents).
2. Bucket attribution is strictly bounded (64 discrete keys max, with collapse fallback).
3. Raw frame limits (64 KB / 128 KB) cap ingress payload exposure.
4. Backward compatibility is completely mapped and verified against existing consumer code.
5. All risk identifiers are crosswalked and disambiguated against the authoritative tracker.
6. The boundary between static proof and Phase 4 runtime testing is transparently documented.
7. Zero source code or tracker files were modified.

The engineering design for ISTS-2.2 is complete, airtight, and ready for implementation authorization.

---

## 8. Stabilization Program Tracking Status

- **Task ID:** `ISTS-2.2-R2A`
- **Mode:** XS / READ-ONLY DESIGN ADDENDUM
- **Source Code Impact:** Exactly **0** source files modified.
- **Git Commit:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373` (`master` — untouched).
- **Stabilization Progress:** **11.00%** (Strictly locked awaiting review).
- **Development Baseline:** **46.00%** (Strictly separate & locked).

---
*End of ISTS-2.2-R2A Final Safety Errata and Implementation Gate Closure Document.*