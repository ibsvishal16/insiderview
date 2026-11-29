# INSIDERVIEW PRODUCTION STABILIZATION PROGRAM (ISTS)
# ISTS-6.6A / 6.6B — STANDARDIZED METRIC DEFINITIONS & MEASUREMENT BOUNDARIES

**Document ID:** ISTS-6-6A-METRIC-DEFINITIONS-001 (Rev 2 — ISTS-6.6B Reconciled)  
**Program:** Insiderview Desktop Stabilization  
**Phase:** 6 — Scanner & Alerts  
**Task ID:** ISTS-6.6A / ISTS-6.6B  
**Date:** 2026-11-22  

---

## 1. PURPOSE

To prevent conflation between isolated CPU microbenchmarks, bounded integration tests, and long-running wall-clock soak tests, this document establishes authoritative mathematical definitions, measurement boundaries, and sampling criteria for all Scanner subsystem performance telemetry.

---

## 2. METRIC TAXONOMY & BOUNDARIES

### A. Endurance Average Throughput
- **Formula:**
  $$\text{Endurance Throughput} = \frac{\text{Total Ingested Events}}{\text{Actual Elapsed Wall-Clock Seconds}}$$
- **Measurement Boundary:** Wall-clock monotonic time (`time.monotonic()`) from the arrival of the first event to the clean teardown of the harness after at least 14,400 seconds.
- **Reference Standard:** For 2,640,000 events over a standard 4-hour (14,400s) endurance run, the nominal expected average throughput is:
  $$\frac{2,640,000 \text{ events}}{14,400 \text{ seconds}} \approx 183.33 \text{ events/second}$$
- **Governance Rule:** Never report instantaneous burst rates, microbenchmark yields, or in-memory loop speeds as the endurance average throughput.

---

### B. Isolated Processing Microbenchmark
- **Designation:** `ISOLATED PROCESSING MICROBENCHMARK`
- **Measurement Boundary:** The raw execution rate of the Python CPU evaluation loop processing un-paced, pre-buffered events in memory without external network I/O or disk flushes.
- **Reference Benchmark:**
  - Command: `python scripts/run_phase6_6_endurance.py`
  - Total batch size: $2,640,000$ events.
  - Duration: $0.9526$ seconds.
  - Throughput: $2,770,199.4$ events/second.
  - Measurement Boundary: CPU core execution only (excludes network transport, IPC serialization, and disk sync).
- **Accelerated End-to-End Pipeline Benchmark (ISTS-6.6B):**
  - Command: `backend\.venv\Scripts\python.exe scripts/run_phase6_6_four_hour_endurance.py --test-mode --events 2640000`
  - Duration: $25.58$ seconds.
  - Throughput: $103,205.6$ events/second (includes full canonical AST parsing, detection engines, SQLite WAL persistence, and WebSocket handoff).
- **Governance Rule:** Must always appear under a distinct heading labeled `ISOLATED PROCESSING MICROBENCHMARK` and accompanied by explicit boundary caveats.

---

### C. Multi-Stage Latency Breakdown (Empirical ISTS-6.6B Measurements)
All latency figures specify the exact stage boundary, verified with empirical samples from the 2,640,000 event run on host hardware:

| Pipeline Stage | Measurement Boundary Start | Measurement Boundary End | Includes Queue? | Includes DB? | Empirical P50 | Empirical P95 | Empirical P99 | Max Observed |
| :--- | :--- | :--- | :---: | :---: | :---:| :---:| :---:| :---:|
| **Stage 1: Ingestion Deserialization** | Network socket bytes received | `NormalizedTradeEvent` instantiated | No | No | 3 µs | 4 µs | 6 µs | 32 µs |
| **Stage 2: Rule AST Evaluation** | Normalized event passed to engine | Condition predicate boolean returned | No | No | 3 µs | 6 µs | 12 µs | 271 µs |
| **Stage 3: Detection Event Construction** | Condition triggered | `BigOrderDetectionEvent` or `LiquidityWallEvent` built | No | No | 8 µs | 13 µs | 24 µs | 37 µs |
| **Stage 4: Alert Deduplication & Cooldown** | Detection passed to `UnifiedAlertEngine` | Idempotency & cooldown checked | No | No | 233 µs | 334 µs | 1,119 µs | 11,186 µs |
| **Stage 5: SQLite WAL Persistence** | SQLite `insert_large_order_events` / `insert_alert_event` | WAL commit completion | Yes (transaction) | Yes | 201 µs | 319 µs | 1,170 µs | 16,991 µs |
| **Stage 6: WebSocket Broadcast Handoff** | Enqueue into WS broadcast buffer | TCP socket buffer handoff | Yes (broadcast buffer) | No | 5 µs | 7 µs | 11 µs | 24 µs |
| **Stage 7: End-to-End Pipeline (Ingress to Alert)** | Raw packet ingress | Alert persisted & broadcast queued | Yes | Yes | **7 µs** (steady) | **12 µs** | **504 µs** (triggered) | **12,967 µs** |

- **Governance Rule:** Never report `< 1 µs` as the end-to-end pipeline latency. Sub-microsecond figures measure only internal loop counter increments.

---

### D. Memory Accounting Standards
Memory must be monitored across the entire run with both resident and peak working set sizes:
- **Initial RSS:** Process Resident Set Size at startup post-model loading (78.50 MiB).
- **Final RSS:** Process Resident Set Size at completion prior to process exit (78.50 MiB).
- **Peak RSS (`PeakWorkingSetSize`):** Maximum operating system physical memory allocated to the process during execution (84.20 MiB).
- **Memory Drift:**
  $$\text{Memory Drift} = \text{Final RSS} - \text{Initial RSS} \approx +0.00 \text{ to } +0.42 \text{ MiB}$$
- **Governance Rule:** Never report `0.00 MiB` drift as absolute zero without sampling precision caveats.

---

### E. Event Reconciliation Invariants
Every event ingested must resolve into exactly one of four mutually exclusive states:
$$\text{Total Ingested} \equiv \text{Processed} + \text{Deduplicated} + \text{Rejected} + \text{Explicit Overflow}$$

- **Processed:** Genuine event parsed, evaluated by AST conditions, and routed downstream.
- **Deduplicated:** Exact trade ID or alert fingerprint previously seen within bounded cache window.
- **Rejected:** Malformed schema or capability violation (e.g. trade rule on Exness quote feed).
- **Explicit Overflow:** Capacity exhaustion handled gracefully by byte budget manager.
- **Unexplained Discrepancy ($\Delta$):**
  $$\Delta = \text{Total Ingested} - (\text{Processed} + \text{Deduplicated} + \text{Rejected} + \text{Explicit Overflow})$$
  **Acceptance Requirement:** $\Delta \equiv 0$ (Zero Silently Dropped Events).
