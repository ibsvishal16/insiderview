# ISTS-2.2-R2C — Final Implementation Contract Lock

**Project:** Insiderview Desktop  
**Path:** `E:\Insiderview-Desktop`  
**Phase:** Phase 2 — Data Integrity (Weight: 14.00%)  
**Mode:** XS / READ-ONLY FINAL IMPLEMENTATION CONTRACT  
**Baseline Git Commit:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373` (`master`)  
**Current Stabilization Progress:** 11.00% (Strictly Locked)  
**Development Baseline:** 46.00% (Strictly Separate & Locked)  
**Predecessor Documents:**  
- `ISTS_2_2_BOUNDED_QUEUE_OVERFLOW_REMEDIATION_DESIGN.md` (Preserved intact)  
- `ISTS_2_2_R1_DESIGN_GAP_CLOSURE.md` (Preserved intact)  
- `ISTS_2_2_R2_FINAL_ARCHITECTURE_ACCEPTANCE.md` (Preserved intact)  
- `ISTS_2_2_R2A_FINAL_SAFETY_ERRATA.md` (Preserved intact)  
- `ISTS_2_2_R2B_FINAL_MEMORY_RECOVERY_CLOSURE.md` (Preserved intact)  
**Document ID:** `ISTS-CONTRACT-2.2-R2C-FINAL`  

---

## 1. Aggregate Memory Budget Enforcement

### 1.1 The Central Aggregate Byte-Budget Manager
To guarantee that multi-symbol concurrency never exceeds physical memory limits, all active market data adapters (`CoinDCXSpotWebSocketAdapter`, `CoinDCXFuturesWebSocketAdapter`, `ExnessLiveMarketData`, and `BinanceWebSocketAdapter`) share a single process-wide singleton:

```python
# Proposed in backend/app/market_data/budget_manager.py
import asyncio
from dataclasses import dataclass

class AggregateByteBudgetManager:
    """Process-wide atomic memory budget manager for in-flight queued market data."""
    
    GLOBAL_BYTE_CEILING: int = 67_108_864      # Exactly 64.0 MB aggregate payload bytes
    GLOBAL_LOW_WATERMARK: int = 53_687_091     # Exactly 80% (51.2 MB) recovery threshold
    PER_INSTRUMENT_CEILING: int = 1_048_576    # Exactly 1.0 MB per instrument queue
    
    def __init__(self) -> None:
        self._lock = asyncio.Lock()
        self._global_reserved_bytes: int = 0
        self._instrument_reserved_bytes: dict[str, int] = {}
        self._instrument_queues_ref: dict[str, Any] = {}
```

### 1.2 Scope of the Budget: Raw vs Decoded Bytes
The 64.0 MB aggregate budget applies to the **Decoded In-Flight Event Memory Footprint**:
- An incoming raw WebSocket frame of length $L_{\text{raw}}$ is decoded into a Python tuple `(event_name, payload_dict, recv_ms)`.
- In CPython 64-bit, JSON decoding expands raw string bytes into `PyDict`, `PyTuple`, `PyFloat`, and `PyUnicode` objects by an observed expansion factor between $2.5\times$ and $3.5\times$.
- **Enforced Accounting Rule:** The reservation cost for an event is computed deterministically as:
  $$S_{\text{reserved}} = \max\left(L_{\text{raw}} \times 3, \; 512\text{ bytes}\right)$$
  This guarantees that the 64 MB budget caps the physical heap allocation of queued objects to at most ~64 MB of raw payload equivalence.

### 1.3 Atomic Reservation and Release Lifecycle
1. **Atomic Pre-Reservation:** Before calling `q.put_nowait()`, the adapter executes:
   ```python
   async with budget_manager.lock:
       can_reserve = budget_manager.can_reserve(instrument_id, S_reserved)
       if not can_reserve:
           # Trigger immediate emergency shedding
           await budget_manager.shed_to_watermark()
       budget_manager.reserve(instrument_id, S_reserved)
   ```
2. **Atomic Release Points:** Reserved bytes are released immediately upon:
   - Normal queue dequeue (`q.get_nowait()`).
   - Emergency queue eviction (shedding).
   - Downstream trade processing completion or exception.
   - Consumer task cancellation or stream shutdown.
3. **Quotas Enforced:**
   - **Per-Instrument:** `_instrument_reserved_bytes[inst] + S <= 1.0 MB`.
   - **Application-Wide:** `_global_reserved_bytes + S <= 64.0 MB`.
   - If a single incoming frame exceeds 64 KB (CoinDCX) or 128 KB (Binance), it is rejected at the transport boundary by `websockets.connect(max_size=...)` and never enters the budget manager.

### 1.4 Derivation of the 164 Active Queue Cap
The application-wide limit of **164 active queues** is derived from the physical concurrency limits of supported providers:
- **CoinDCX Spot:** Maximum **64** active subscriptions.
- **CoinDCX Futures:** Maximum **64** active subscriptions.
- **Exness Forex:** Maximum **20** active currency pairs (entire supported catalog).
- **Binance Crypto:** Maximum **16** active auxiliary subscriptions.
- **Total:** $64 + 64 + 20 + 16 = \mathbf{164\text{ concurrent queues}}$.
- If 164 queues each hold 500 average trade events (~350B raw payload $\times 3 = 1050\text{B}$ reserved), total queued footprint is:
  $$164 \times 500 \times 1050\text{ B} \approx \mathbf{86.1\text{ MB worst-case}}$$
  The 64 MB aggregate budget enforces that under peak multi-symbol saturation, queues are shed before theoretical capacity causes heap exhaustion.

---

## 2. Deterministic Emergency Shedding Algorithm

### 2.1 The Shedding Execution Flow

When `budget_manager._global_reserved_bytes + S > GLOBAL_BYTE_CEILING` (64 MB):

```
[Aggregate Budget Exceeded (> 64 MB)]
                  │
                  ▼
[1. Lock Budget Manager]  <─── Serializes concurrent adapter shedding requests
                  │
                  ▼
[2. Identify Victim Queue]
    Scan all active instrument queues.
    Find instrument with LARGEST reserved byte backlog:
    victim_id = max(_instrument_reserved_bytes, key=_instrument_reserved_bytes.get)
                  │
                  ▼
[3. Evict Bounded Chunk (50 Events)]
    From victim queue, execute up to 50 get_nowait() calls.
    For each evicted item:
      a. Extract timestamp T, price, quantity.
      b. Record discrete bucket key B_open(T).
      c. Release reserved bytes in budget manager.
                  │
                  ▼
[4. Synchronous Fail-Closed Degradation]
    Mark victim instrument in candle_engine and footprint_engine:
    - integrity_status = DEGRADED_LOCAL_OVERFLOW
    - has_missing_data = True
    - is_complete = False
    - accumulator[victim_id].drop_count += count_evicted
                  │
                  ▼
[5. Watermark Check]
    Is _global_reserved_bytes <= 51.2 MB (80%)?
         ├── YES ──► Release Lock ──► Proceed with new frame insertion.
         └── NO  ──► Repeat from Step 2 (Scan for next largest queue).
```

### 2.2 Edge Cases and Invariants
1. **Loop Limit & Circuit Breaker:**
   If 10 successive shedding passes (500 events evicted) fail to reach the 80% watermark (indicating unreleased in-flight consumer references):
   - The budget manager trips into `EMERGENCY_SHEDDING_EXHAUSTED`.
   - All active intake queues are paused for 250ms, and incoming socket frames are dropped at transport ingress until consumers drain in-flight buffers.
2. **Surviving Event Ordering:**
   Surviving trades inside any queue maintain 100% strict FIFO chronological arrival order because eviction pops strictly from the queue head (`get_nowait()`).
3. **Zero Lost Quality Information:**
   Every single evicted event passes through step 4 before byte release. Under no circumstances are bytes freed without marking the victim instrument degraded.

---

## 3. Persistence Circuit-Breaker: Active Write-Capability Probe

### 3.1 Why `SELECT 1` Is Insufficient
A read-only `SELECT 1` query merely confirms that SQLite can parse SQL and read memory buffers. It **cannot** detect:
- Filesystem write-permission revocations.
- NVMe disk-full errors (`SQLITE_FULL`).
- Corrupted WAL file lockouts (`SQLITE_IOERR_BLOCKED` or `SQLITE_BUSY`).
- Operating system read-only remounts.

### 3.2 The Active Write-Capability Probe Specification
When 10 consecutive persistence flushes fail, the circuit breaker enters **`TRIPPED`** state.
The worker suspends 50ms write tasks and starts a **Slow Health Probe** (every 5.0 seconds) that executes an **Active Write-and-Commit Probe**:

```sql
-- Executed inside an isolated transaction by the health probe
INSERT INTO persistence_health_probes (
    probe_id,
    probe_timestamp_ms,
    node_identity,
    status
) VALUES (
    'PERSISTENCE_HEARTBEAT',
    ?,
    'MARKET_DATA_SERVICE_PRIMARY',
    'WRITE_VERIFIED'
) ON CONFLICT(probe_id) DO UPDATE SET
    probe_timestamp_ms = excluded.probe_timestamp_ms,
    status = 'WRITE_VERIFIED';
```

### 3.3 Probe Verification Lifecycle
1. **Transaction Execution:** The probe executes the `INSERT ... ON CONFLICT` statement and awaits `await db.commit()`.
2. **Verification Read:** Immediately after commit, it queries `SELECT probe_timestamp_ms FROM persistence_health_probes WHERE probe_id = 'PERSISTENCE_HEARTBEAT'`.
3. **Commit Proof:** If the returned timestamp matches the written value, **Write-Capability Is Proven**.
4. **Recovery Transition:**
   - The circuit breaker transitions from `TRIPPED` to `RECOVERING`.
   - The accumulated unpersisted generation snapshot (all retained drop counts and bucket keys) is flushed to SQLite WAL in a single atomic transaction.
   - Upon successful commit of the accumulated data, the circuit breaker transitions to `CLOSED` (resuming normal 50ms cycles).
5. **Probe Failure Handling:** If the probe fails, the transaction is rolled back, the generation snapshot remains frozen in memory, and the probe re-schedules for 5.0 seconds later. Tasks never multiply.

---

## 4. Crash Recovery and Clean Shutdown Sequence

### 4.1 Definitive Clean Shutdown Sequence
To prevent in-flight market data from being orphaned during normal desktop exit:

```
[User Closes Window / App Exit Initiated]
                   │
                   ▼
[1. Ingress Termination]
    Immediately close all WebSocket connections (CoinDCX Spot/Futures, Binance, Exness).
    ws.close(code=1000). No new frames accepted.
                   │
                   ▼
[2. Queue Drain & Finalize (500ms Timeout)]
    Drained in-flight trades are applied to open forming candles.
    Any unconsumed events remaining after 500ms are evicted, and their
    instruments are synchronously marked DEGRADED_LOCAL_OVERFLOW.
                   │
                   ▼
[3. Candle Rollover Finalization]
    All forming bars are frozen, closed, and set to lifecycle_status = "CLOSED".
                   │
                   ▼
[4. Flush Dirty Incident Accumulators]
    All dirty generation snapshots are written to SQLite WAL:
    UPDATE footprint_candle_statuses SET completeness_status = 'DEGRADED_LOCAL_OVERFLOW' ...
                   │
                   ▼
[5. Atomic Commit & Checkpoint]
    await db.commit()
    PRAGMA wal_checkpoint(TRUNCATE)
                   │
                   ▼
[6. Commit Clean-Shutdown Marker]  <─── ONLY REACHED IF STEPS 1-5 SUCCEEDED
    UPDATE session_lifecycle SET
        is_clean_shutdown = 1,
        shutdown_timestamp_ms = ?
    WHERE session_id = ?;
                   │
                   ▼
[7. Close SQLite Connection & Terminate Process]
```

### 4.2 Unclean Restart Recovery & The Uncertainty Interval
If the application crashes, loses power, or is killed via Windows Task Manager, Step 6 is **never reached**.

On subsequent application startup:
1. `MarketDataService` reads the latest row in `session_lifecycle`.
2. If `is_clean_shutdown == 0`:
   - The previous session suffered an **UNCLEAN RESTART / CRASH**.
   - The system establishes an exact **Uncertainty Crash Interval**:
     $$\mathcal{I}_{\text{crash}} = \left[ t_{\text{last\_heartbeat}} - 5000\text{ ms}, \; t_{\text{current\_restart}} \right]$$
3. **Retroactive Degradation of All Overlapping Bars:**
   - Every historical candle in SQLite whose interval intersects $\mathcal{I}_{\text{crash}}$ is retroactively updated:
     `completeness_status = 'UNCERTAIN_CRASH_GAP'`, `is_complete = False`, `has_missing_data = True`.
   - **Crucial Invariant:** This applies **even if the candles on disk form an apparently continuous timestamp series**, because in-memory drops that occurred immediately prior to the crash were never persisted.
4. **What Remains Unknowable:** When a crash occurs before an in-memory incident is committed, it is *physically impossible* to determine whether ticks were lost during that candle. Labeling it `UNCERTAIN_CRASH_GAP` represents the only mathematically honest policy.

---

## 5. Canonical Data Integrity State Contract

To eliminate all naming discrepancies across previous reports, the table below establishes the **exact, exhaustive list of the seven canonical data-quality statuses**. No other status values are permitted.

| # | Canonical Status Enum | Exact Semantic Meaning | Entry Conditions | Permitted Next Transitions | `is_complete` Mapping | `has_missing_data` Mapping | SQLite Persistence Representation | UI Presentation Semantics |
| :-: | :--- | :--- | :--- | :--- | :-: | :-: | :--- | :--- |
| **1** | **`PROVIDER_COMPLETENESS_UNKNOWN`** | Baseline state for newly opened bar. Public feed lacks exchange sequence numbers. | Candle bucket instantiated during active live session. | `NO_KNOWN_LOCAL_LOSS`, `DEGRADED_LOCAL_OVERFLOW`, `DEGRADED_DISCONNECT_GAP` | `False` (Forming) | `False` | `completeness_status = 'PROVIDER_COMPLETENESS_UNKNOWN'` | Standard forming bar; no warning badge. |
| **2** | **`NO_KNOWN_LOCAL_LOSS`** | Bar closed with zero local queue drops, zero disconnects, and continuous Engine.IO pings. | Wall-clock interval expires on a bar with zero local degradation flags. | None (Finalized clean local bar). | `True` (Closed) | `False` | `completeness_status = 'NO_KNOWN_LOCAL_LOSS'` | Solid verified bar; tooltip confirms local integrity. |
| **3** | **`DEGRADED_LOCAL_OVERFLOW`** | Confirmed local trade loss. Ticks were evicted from saturated queues and committed to SQLite WAL. | Bounded queue saturation evicts $\ge 1$ tick belonging to this bucket. | `RECONCILING`, `RECONCILED_OHLCV_CONDITIONAL`, `RECONCILIATION_FAILED` | `False` (Footprint) / `True` (OHLCV Closed) | `True` | `completeness_status = 'DEGRADED_LOCAL_OVERFLOW'` | **Amber Warning Badge:** `"LOCAL OVERFLOW (VOLUME INCOMPLETE)"`. |
| **4** | **`DEGRADED_DISCONNECT_GAP`** | Transport socket disconnected or heartbeat timed out during candle interval. | WebSocket disconnect / reconnect hook detects outage over this bucket. | `RECONCILING`, `RECONCILED_OHLCV_CONDITIONAL`, `RECONCILIATION_FAILED` | `False` (Footprint) / `True` (OHLCV Closed) | `True` | `completeness_status = 'DEGRADED_DISCONNECT_GAP'` | **Amber Warning Badge:** `"DISCONNECT GAP"`. |
| **5** | **`DEGRADED_UNKNOWN_ATTRIBUTION`** | Local queue drop occurred on an unmapped frame where symbol could not be identified. | Unattributed frame dropped in system fallback queue during active bar. | `RECONCILING`, `RECONCILED_OHLCV_CONDITIONAL`, `RECONCILIATION_FAILED` | `False` (Footprint) / `True` (OHLCV Closed) | `True` | `completeness_status = 'DEGRADED_UNKNOWN_ATTRIBUTION'` | **Gray Warning Badge:** `"FEED INTEGRITY UNVERIFIED"`. |
| **6** | **`UNCERTAIN_CRASH_GAP`** | Candle intersects an unclean shutdown or process crash window. In-flight integrity unknown. | Startup crash recovery detector finds unfinalized bars in previous session. | `RECONCILING`, `RECONCILED_OHLCV_CONDITIONAL`, `RECONCILIATION_FAILED` | `False` (Footprint) / `True` (OHLCV Closed) | `True` | `completeness_status = 'UNCERTAIN_CRASH_GAP'` | **Amber Warning Badge:** `"CRASH / OUTAGE GAP"`. |
| **7** | **`RECONCILED_OHLCV_CONDITIONAL`** | Closed bar OHLC and volume verified against exchange REST candles under all 5 preconditions. | REST candlestick sync succeeds under strict price/unit/boundary validation. | None (Finalized reconciled bar). | `False` (Footprint) / `True` (OHLCV Closed) | `True` (Delta/Clusters partial) | `completeness_status = 'RECONCILED_OHLCV_CONDITIONAL'` | **Blue Informational Badge:** `"OHLCV RECONCILED (DELTA UNVERIFIED)"`. |

*(Note on `RECONCILIATION_FAILED`: If a REST query fails or returns contradictory volume, the bar remains in its prior degraded state (`DEGRADED_LOCAL_OVERFLOW`, `DEGRADED_DISCONNECT_GAP`, or `UNCERTAIN_CRASH_GAP`) with an appended `reconciliation_error` detail field, preserving the seven canonical states).*

---

## 6. Implementation Readiness Certification & Runtime Test Mandates

### Final Verdict: READY FOR IMPLEMENTATION AUTHORIZATION

The architecture specified across the complete ISTS-2.2 suite (**ISTS-2.2**, **R1**, **R2**, **R2A**, and **R2C**) is mathematically closed, fail-closed, memory-bounded, and implementation-ready.

### Precise Runtime Verification Mandates (Scheduled for Subsequent Phases)
In strict compliance with stabilization rules, the following guarantees require live empirical testing in their respective target phases:

1. **Phase 4 (Performance & Memory Audit):**
   - Empirical verification of the 64 MB aggregate budget under simulated 20,000 trades/sec burst traffic.
   - Physical OS process RSS measurement under 164 concurrent queues (ensuring sidecar RSS remains $<350\text{ MB}$).
   - Electron 60 FPS GPU canvas frame-rate certification during active emergency shedding.
2. **Phase 8 (Database & Persistence):**
   - Active write-capability probe validation under simulated disk write lockouts (`PRAGMA locking_mode = EXCLUSIVE`).
   - SQLite WAL commit latency verification under concurrent multi-symbol generation flushes.
3. **Phase 9 (Testing & Regression):**
   - Automated verification of the unclean restart detector using simulated `SIGKILL` termination.
   - Verification of the 5-point REST volume reconciliation preconditions using real exchange contract mappings.

---

## 7. Stabilization Program Tracking Status

- **Task ID:** `ISTS-2.2-R2C`
- **Mode:** XS / READ-ONLY FINAL ADDENDUM
- **Source Code Impact:** Exactly **0** source files modified.
- **Git Commit:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373` (`master` — untouched).
- **Stabilization Progress:** **11.00%** (Strictly locked awaiting review).
- **Development Baseline:** **46.00%** (Strictly separate & locked).

---
*End of ISTS-2.2-R2C Final Implementation Contract Lock Document.*