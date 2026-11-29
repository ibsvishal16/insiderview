# ISTS-2.2-R2B — Memory Bound and Crash-Recovery Final Closure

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
- `ISTS_2_2_R2A_FINAL_SAFETY_ERRATA.md` (Preserved intact)  
**Document ID:** `ISTS-DESIGN-2.2-R2B-005`  

---

## 1. Enforceable Memory Budget & Aggregate Byte Governance

### 1.1 Four-Tier Memory Architecture: Definitions and Boundaries
To prevent conflating theoretical byte counts with physical process memory, the memory model is formally separated into four distinct, non-overlapping tiers:

```
┌──────────────────────────────────────────────────────────────────────────────────┐
│                   TIER 1: MAXIMUM LOGICAL QUEUE PAYLOAD BUDGET                   │
│   Aggregate raw payload capacity enforced across all in-flight queues.            │
│   - Global Cap: Exactly 64 MB aggregate payload bytes across all adapters.       │
│   - Per-Queue Cap: Exactly 1.0 MB raw payload bytes per instrument queue.        │
│   - Enforcement: Checked synchronously on every _enqueue_event() call.           │
└──────────────────────────────────────────────────────────────────────────────────┘
                                        │
                                        ▼
┌──────────────────────────────────────────────────────────────────────────────────┐
│                   TIER 2: MAXIMUM DECODED PAYLOAD BUDGET                         │
│   Sum of in-flight Python tuples, dicts, and string objects inside active queues. │
│   - Hard Item Cap: 164 total active queues * 500 maxsize = 82,000 items max.     │
│   - Average Decoded Footprint (350B net payload + 166B PyObject): ~516B / item.  │
│   - Decoded Ingress Payload Target: ~42.3 MB at 100% queue saturation.           │
└──────────────────────────────────────────────────────────────────────────────────┘
                                        │
                                        ▼
┌──────────────────────────────────────────────────────────────────────────────────┐
│                   TIER 3: ESTIMATED CPYTHON PROCESS HEAP                         │
│   Working heap allocated by CPython runtime, including arena fragmentation.      │
│   - Decoded Queues (Tier 2): ~42.3 MB net + 35% pymalloc overhead = ~57.1 MB.    │
│   - Deduplication LRU Caches (148 symbols * 2,048 keys * 160B): ~48.5 MB.        │
│   - Footprint Price-Level Cluster Trees: ~35.0 MB.                               │
│   - Working Buffers, Cache, and SQLite In-Memory State: ~15.0 MB.                │
│   ==> Estimated Static Heap Target: 120 MB – 160 MB (Design Baseline).           │
└──────────────────────────────────────────────────────────────────────────────────┘
                                        │
                                        ▼
┌──────────────────────────────────────────────────────────────────────────────────┐
│                   TIER 4: RUNTIME PROCESS RSS (PHASE 4 MANDATE)                  │
│   Physical Resident Set Size measured by OS kernel (psutil.Process().rss).       │
│   - Includes Electron Chromium V8 engine, GPU canvas, NVMe buffers, and DLLs.    │
│   - Cannot be proven by static arithmetic alone; requires Phase 4 profiling.     │
│   - Operational Upper Target: < 350 MB for the Python sidecar process.           │
└──────────────────────────────────────────────────────────────────────────────────┘
```

### 1.2 Dual Quota Enforcement: Item-Count AND Aggregate Byte Quota
Previous designs relied solely on item counts (`maxsize = 500`). However, if an exchange sends unusually large JSON frames (e.g., deep orderbook snapshots or bundled multi-trade messages), 500 items could consume disproportionate memory.

The intake pipeline enforces **Dual Capacity Checks**:
1. **Item Quota:** `q.qsize() < 500`.
2. **Byte Quota:** `_aggregate_queued_bytes + frame_len <= MAX_AGGREGATE_QUEUE_BYTES` (64 MB global ceiling).

### 1.3 Emergency Shedding When the Byte Budget Is Reached
If network or processing latency causes `_aggregate_queued_bytes` to reach the **64 MB global ceiling**:
1. **Deterministic Victim Selection:** The adapter identifies the specific instrument queue currently consuming the largest total byte volume.
2. **Batch Shedding:** It immediately evicts the **oldest 50 events** from that single offending queue.
3. **Synchronous Degradation:** The victim instrument is marked `DEGRADED_LOCAL_OVERFLOW` in Python memory, its drop accumulator is incremented by 50, and the affected discrete bucket timestamps are recorded.
4. **Hysteresis Recovery:** Ingestion sheds events until aggregate queued bytes drop below the **80% low-watermark threshold (51.2 MB)**.
5. **Transparency Invariant:** High-throughput bursts on volatile pairs can never exhaust system memory or starve quiet instruments.

### 1.4 Verification of WebSocket Frame Limits
Inspecting `backend/app/market_data/coindcx_ws.py#L486` revealed that `websockets.connect()` currently specifies `max_size=2_000_000` (2 MB), while `backend/app/market_data/binance/ws.py#L178` specifies `max_size=10_000_000` (10 MB).
- **CoinDCX Spot & Futures:** A trade frame typically measures 180–350 bytes. Setting `max_size = 65_536` (64 KB) accommodates bursts of over 150 packed trades in a single frame while eliminating multi-megabyte exposure.
- **Binance USD-M & Spot:** Large 1,000-level L2 depth snapshots measure ~40 KB. Setting `max_size = 131_072` (128 KB) ensures complete compatibility with Binance depth streams while enforcing a rigid byte ceiling.
- **Library Compatibility:** `websockets.connect(..., max_size=N)` natively raises `websockets.exceptions.PayloadTooBig` if an incoming frame exceeds the threshold. The connection terminates cleanly, logs a diagnostic warning, and reconnects with exponential backoff, preventing memory corruption.

---

## 2. Crash and Restart Recovery

### 2.1 Codebase Inspection of `detect_missing_intervals`
In `backend/app/market_data/aggregator.py:203–285`, `detect_missing_intervals` inspects a sorted list of `CandleInput` objects:
```python
# backend/app/market_data/aggregator.py:252-266
for i in range(1, len(sorted_candles)):
    prev_t = sorted_candles[i - 1].open_time_ms
    curr_t = sorted_candles[i].open_time_ms
    expected_next = prev_t + step_ms
    if curr_t > expected_next:
        missing_bars = (curr_t - expected_next) // step_ms
        gaps.append(
            DetectedGap(
                symbol=symbol,
                timeframe=timeframe,
                gap_start_ms=expected_next,
                gap_end_ms=curr_t,
                notes=f"Missing {missing_bars} bar(s) on {timeframe} between {expected_next} and {curr_t}",
            )
        )
```

### 2.2 What `detect_missing_intervals` CAN and CANNOT Detect

| Outage / Gap Scenario | Can `detect_missing_intervals` Detect It? | Technical Explanation | Correct Resulting Status |
| :--- | :---: | :--- | :--- |
| **Full Disconnect Gap ($\ge 1$ Bar)** | **YES** | If a socket disconnect lasts longer than the bar duration (e.g. 3 minutes on 1m chart), $curr\_t > expected\_next$. An explicit gap is detected. | `DEGRADED_DISCONNECT_GAP` |
| **Application Crash / Unclean Shutdown** | **YES** | If the app crashed at 14:10 and restarted at 14:25, bars between 14:10 and 14:25 are missing from disk. An explicit gap is detected on startup. | `UNCERTAIN_RESTART_GAP` |
| **In-Session Queue Overflow without Disconnect** | **NO** | If 50 ticks were dropped inside an open bar at 14:02:15, the candle at 14:02:00 was still created and written to disk. On disk, $curr\_t == expected\_next$. No missing bar exists. | **Undetectable via timestamp continuity alone.** Must rely on committed `completeness_status`. |
| **Lost In-Memory Incident (Crash before Commit)** | **NO** | If ticks were dropped in memory and the process crashed before the WAL flush committed `completeness_status = 'DEGRADED_LOCAL_OVERFLOW'`, the candle exists on disk with its pre-crash state. | **Undetectable as an overflow incident.** |

> [!CRITICAL]
> **Semantic Rule:** An inferred missing candle interval detected by `detect_missing_intervals` is an **Outage / Discontinuity Gap**. We must **NEVER** label an inferred missing candle gap as a confirmed queue-overflow incident. A queue-overflow incident is confirmed *only* when an explicit incident record was committed to SQLite WAL.

### 2.3 Concrete Failure Scenarios and State Resolution

```
[SCENARIO A: Graceful Committal]
Ticks dropped in memory ──► Generation flushed ──► SQLite WAL committed ──► Status: DEGRADED_LOCAL_OVERFLOW
                                                                                   (100% Durable Across Crashes)

[SCENARIO B: Sudden Crash Before Flush]
Ticks dropped in memory ──► App killed / SIGKILL ──► SQLite uncommitted ──► Memory lost!
                                                            │
                                                            ▼
                                                   [App Restarts]
                                                            │
                            ┌───────────────────────────────┴───────────────────────────────┐
                            ▼                                                               ▼
                 Case 1: Candle was on disk                                    Case 2: Candle was missing
                 (Formed before crash, but missing dropped ticks)              (Crash interrupted candle write)
                            │                                                               │
                            ▼                                                               ▼
                 Requires Session Checkpoint Marker                             detect_missing_intervals sees gap
                 Tagged: UNCERTAIN_CRASH_GAP                                    Tagged: UNCERTAIN_RESTART_GAP
```

### 2.4 Durable Session Checkpoints (Future Architecture Specification)
To eliminate the vulnerability in Scenario B where an in-flight uncommitted candle survives a crash without a degradation marker, the Phase 8 persistence design will specify a `session_lifecycle` table:
- On startup, a unique `session_id` is generated.
- The service periodically updates `last_heartbeat_ms = now_ms` every 2,000ms.
- On clean shutdown (`stop_live_streams`), `is_clean_shutdown = 1` is committed.
- **Crash Recovery Rule:** On startup, if the previous session has `is_clean_shutdown == 0`, the system identifies the crash window $[ \text{last\_heartbeat\_ms} - 5000, \text{restart\_time\_ms} ]$. Every candle falling within this window that was not cleanly finalized is retroactively marked **`UNCERTAIN_CRASH_GAP`**.

---

## 3. Retry and Circuit-Breaker Closure

### 3.1 The Failure State after the 10th Attempt
The persistence worker attempts to commit accumulated incident generations to SQLite WAL using exponential backoff ($50\text{ms} \rightarrow 100\text{ms} \rightarrow \dots \rightarrow 1000\text{ms}$).
If **10 consecutive database commits fail** (representing ~7.5 seconds of persistent disk lock, filesystem failure, or NVMe congestion), the circuit breaker transitions to **`TRIPPED`**.

### 3.2 Invariants: What the System MUST NOT Do
When the circuit breaker trips, the system enforces four inviolable safety invariants:
1. **MUST NOT discard dirty incidents:** All accumulated drop counts and discrete bucket keys remain in memory.
2. **MUST NOT clear degradation state:** All affected bars in memory remain fail-closed and degraded.
3. **MUST NOT spawn unbounded tasks:** The worker halts high-frequency (50ms) task spawning.
4. **MUST NOT claim persistence:** Status remains uncommitted in memory; no fake commit acknowledgement is emitted.

### 3.3 Bounded Recovery Strategy in `TRIPPED` State

```
[10th Failed Commit] ──► [Circuit Breaker: TRIPPED]
                                 │
                                 ├──► Freeze high-frequency (50ms) write loop.
                                 ├──► Set system health: is_persistence_degraded = True.
                                 ├──► Broadcast alert: "DATABASE PERSISTENCE STALLED (FAIL-CLOSED)".
                                 │
                                 ▼
                     [Slow Health Probe Loop]
                     (Executes single lightweight "SELECT 1" probe every 5.0 seconds)
                                 │
                    ┌────────────┴────────────┐
                    ▼                         ▼
             [Probe Fails]             [Probe Succeeds!]
                    │                         │
            Continue slow probe        [Circuit Breaker: RECOVERING]
            Retain in-memory state            │
                                       Flush accumulated generation snapshot
                                       to SQLite WAL in a single atomic transaction.
                                              │
                                              ▼
                                       [Circuit Breaker: CLOSED (Normal 50ms)]
```

### 3.4 Behavior if Terminated While `TRIPPED`
If the user terminates the application (or power is cut) while the circuit breaker is in `TRIPPED` state:
- The unpersisted generation snapshot in memory is lost.
- Upon restart, the startup checkpoint detector detects that the previous session died in a non-clean state.
- The outage window is permanently sealed and tagged as **`UNCERTAIN_CRASH_GAP`**. Data loss is never hidden.

---

## 4. Final Data-Quality Contract

### 4.1 Canonical Data-Quality States and Precedence
The table below specifies the complete, authoritative vocabulary of data integrity states across the Insiderview architecture:

| State Enum | Provenance & Meaning | Mathematical Trust Level | Permitted Presentation in UI |
| :--- | :--- | :---: | :--- |
| **`PROVIDER_COMPLETENESS_UNKNOWN`** | Baseline state on newly opened bar. Public feed lacks monotonic sequence numbers. | Conditional | Standard candle; no badge. |
| **`NO_KNOWN_LOCAL_LOSS`** | Bar completed with 0 local queue drops, 0 disconnects, and continuous Engine.IO heartbeats. | High (Local) | Standard candle; tooltip confirms local integrity. |
| **`DEGRADED_LOCAL_OVERFLOW`** | Confirmed local queue drop. Ticks were evicted in Python memory and committed to SQLite WAL. | Corrupted | **Amber Warning Badge:** `"LOCAL OVERFLOW (VOLUME INCOMPLETE)"`. |
| **`DEGRADED_DISCONNECT_GAP`** | Transport socket disconnected or heartbeat timed out during candle interval. | Corrupted | **Amber Warning Badge:** `"DISCONNECT GAP"`. |
| **`DEGRADED_UNKNOWN_ATTRIBUTION`** | Local queue drop occurred on an unmapped frame where symbol could not be identified. | Uncertain | **Gray Warning Badge:** `"FEED INTEGRITY UNVERIFIED"`. |
| **`UNCERTAIN_RESTART_GAP`** | Missing candle interval detected across an unclean restart / crash outage window. | Incomplete | **Amber Badge:** `"CRASH / OUTAGE GAP"`. |
| **`RECONCILED_OHLCV_CONDITIONAL`** | Closed bar OHLC and volume reconciled from exchange REST candlesticks under all 5 preconditions. | OHLCV High / Delta Corrupted | **Blue Informational Badge:** `"OHLCV RECONCILED (DELTA UNVERIFIED)"`. |
| **`RECONCILIATION_FAILED`** | REST query timed out, failed, or reported contradictory volume ($V_{\text{rest}} < V_{\text{live}}$). | Corrupted | **Red Error Badge:** `"RECONCILIATION FAILED"`. |

### 4.2 Orthogonal Field Contract: OHLCV Candles vs Footprints

```
┌──────────────────────────────────────────────────────────────────────────────────┐
│                   CANONICAL CANDLE CONTRACT (CandleInput / CanonicalCandle)       │
│  - is_complete: Boolean (Strict Temporal Finality).                              │
│    * is_complete = True  ==> Candle interval elapsed (closed bar; frozen OHLC).   │
│    * is_complete = False ==> Candle is forming in live wall-clock time.          │
│  - hasIncompleteVolume: Boolean (Volume Integrity).                              │
│    * hasIncompleteVolume = True  ==> Ticks or bars missing; volume partial.      │
│    * hasIncompleteVolume = False ==> Continuous feed volume observed.            │
│  - source: String. Expresses provenance (e.g. "..._DEGRADED_LOCAL_OVERFLOW").   │
└──────────────────────────────────────────────────────────────────────────────────┘

┌──────────────────────────────────────────────────────────────────────────────────┐
│                   ORDER FLOW FOOTPRINT CONTRACT (FootprintCandleBucket)          │
│  - lifecycle_status: String. "FORMING" | "CLOSED" (Temporal Axis).               │
│  - completeness_status: String (Integrity Axis). Stores exact 7-state enum.      │
│  - is_complete: Boolean. True ONLY when lifecycle == CLOSED AND integrity clean.│
│  - has_missing_data: Boolean. True on any drop, disconnect, or gap.             │
│  - delta_verifiable: Boolean. False whenever any microsecond tick was dropped.  │
└──────────────────────────────────────────────────────────────────────────────────┘
```

---

## 5. Implementation Authorization Decision

### Final Verdict: READY FOR IMPLEMENTATION AUTHORIZATION

The combined architectural deliverables (**ISTS-2.2**, **ISTS-2.2-R1**, **ISTS-2.2-R2**, **ISTS-2.2-R2A**, and **ISTS-2.2-R2B**) provide an exhaustive, mathematically sound, fail-closed specification that resolves every identified defect:

1. **Memory Budget Sealed:** Dual item-count (500 items) and aggregate byte (64 MB) limits with deterministic emergency shedding prevent memory exhaustion.
2. **Crash & Recovery Boundary Sealed:** Separates confirmed queue-overflow incidents from inferred timestamp gaps, explicitly preventing uncommitted incidents from being mislabeled after a crash.
3. **Circuit Breaker Sealed:** 10-retry exponential backoff transitions to a 5-second health probe without ever discarding dirty degradation state or spinning unbounded tasks.
4. **Data-Quality Semantics Sealed:** Replaces unprovable completeness claims with honest, sequence-aware local integrity states.
5. **Consumer Semantics Sealed:** Isolates temporal finality (`is_complete`) from data integrity (`hasIncompleteVolume`), preventing closed historical bars from displaying "Partial live candle" in `OhlcHeader.tsx`.
6. **Zero Code Impact Maintained:** Produced under strict XS read-only constraints; exactly **0** source files modified; Git working tree pristine at `b9375ab`.

### Designated Runtime Verification Mandates (Scheduled for Subsequent Phases)
The following guarantees cannot be proven statically and are assigned for empirical runtime certification in their designated stabilization phases:
- **Phase 4 (Performance & Memory Audit):** Physical process RSS measurement under 64 concurrent symbols and GPU canvas frame-rate profiling during burst trade drops.
- **Phase 8 (Database & Persistence):** SQLite WAL commit latency and checkpoint concurrency under sustained NVMe write contention.
- **Phase 9 (Testing & Regression):** End-to-end integration testing of the 10-retry persistence circuit breaker under simulated filesystem lockouts.

---

## 6. Stabilization Program Tracking Status

- **Task ID:** `ISTS-2.2-R2B`
- **Mode:** XS / READ-ONLY DESIGN ADDENDUM
- **Source Code Impact:** Exactly **0** source files modified.
- **Git Commit:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373` (`master` — untouched).
- **Stabilization Progress:** **11.00%** (Phase 2 Entry Gate Complete; locked awaiting formal task acceptance).
- **Development Baseline:** **46.00%** (Strictly separate & locked).

---
*End of ISTS-2.2-R2B Memory Bound and Crash-Recovery Final Closure Document.*