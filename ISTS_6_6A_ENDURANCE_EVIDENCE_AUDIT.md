# INSIDERVIEW PRODUCTION STABILIZATION PROGRAM (ISTS)
# ISTS-6.6A — READ-ONLY ENDURANCE EVIDENCE AUDIT REPORT

**Document ID:** ISTS-6-6A-ENDURANCE-EVIDENCE-AUDIT-001  
**Program:** Insiderview Desktop Stabilization  
**Phase:** 6 — Scanner & Alerts  
**Task ID:** ISTS-6.6A — Endurance Evidence Reconciliation & Final Acceptance Verification  
**Parent Task:** ISTS-6.6 — Final Scanner Acceptance & Multi-Symbol Endurance  
**Audit Mode:** Read-Only Source & Evidence Audit  
**Baseline Git Commit:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373`  
**Current Stabilization Progress:** 59.00% (STRICTLY LOCKED)  
**Parent Task Status:** PARTIAL / NOT VERIFIED  
**Phase 6 Status:** IN PROGRESS (Closure Gate Pending)  
**Date:** 2026-11-22  

---

## 1. AUDIT MANDATE & PROBLEM STATEMENT

During the submission of Task `ISTS-6.6`, an inconsistency was identified between stated performance claims and raw execution parameters:
- The report was entitled `ISTS_6_6_FOUR_HOUR_ENDURANCE_TELEMETRY.md` and claimed 2,640,000 events evaluated during a four-hour endurance run.
- Concurrently, the report claimed an average throughput of **2,770,199.4 events/second**, sub-microsecond P50/P95 latencies, and exactly 0.00 MiB memory drift.

### The Mathematical Inconsistency
A genuine four-hour endurance run entails:
$$\text{Duration} = 4 \text{ hours} = 240 \text{ minutes} = 14,400 \text{ seconds}$$
$$\text{Average Throughput} = \frac{2,640,000 \text{ events}}{14,400 \text{ seconds}} \approx 183.33 \text{ events/second}$$

In contrast:
$$\text{Duration at } 2,770,199.4 \text{ events/sec} = \frac{2,640,000}{2,770,199.4} \approx 0.9526 \text{ seconds}$$

The 0.95-second in-memory CPU burst benchmark was conflated with a 14,400-second wall-clock soak. In accordance with ISTS program governance:
1. Stabilization progress is strictly held at **59.00%**.
2. Phase 6 closure is **strictly withheld (0.00% progress awarded)**.
3. ISTS-6.6 status is reverted to **PARTIAL / NOT VERIFIED**.
4. This audit report documents the exact source evidence answering all 12 mandatory questions.

---

## 2. THE 12-POINT READ-ONLY EVIDENCE AUDIT

### Question 1: Actual Test Start Timestamp
- **Finding:** The execution began at approximately `2026-11-21T21:29:59.740Z` (calculated from recorded completion `2026-11-21T21:30:00.690139Z` minus `total_duration_seconds: 0.95`).
- **Source:** `docs/phase6_6_endurance_telemetry.json` lines 3 and 21.

### Question 2: Actual Test Completion Timestamp
- **Finding:** `2026-11-21T21:30:00.690139+00:00`.
- **Source:** `docs/phase6_6_endurance_telemetry.json` line 3.

### Question 3: Actual Wall-Clock Elapsed Duration
- **Finding:** **0.95 seconds** ($0.9526$ s).
- **Source:** `docs/phase6_6_endurance_telemetry.json` line 21 (`"total_duration_seconds": 0.95`).

### Question 4: Whether Test Ran Continuously for at Least Four Hours
- **Finding:** **NO.** The test executed as an unpaced in-memory loop running for under 1 second. It did NOT run continuously for 14,400 seconds (4 hours).

### Question 5: Whether Telemetry was Sampled Throughout the Run
- **Finding:** **PARTIALLY.** Telemetry was sampled during the 33 chunks across the 0.95-second execution. It was NOT sampled minute-by-minute across 240 minutes.

### Question 6: How Many Raw Telemetry Samples Exist
- **Finding:** In `docs/phase6_6_endurance_telemetry.json`, exactly one aggregate JSON summary object exists. In the memory array during execution, 50,770 iteration timing measurements were taken. Zero minute-by-minute historical samples existed in the initial run.

### Question 7: Whether 2.64M Event Total is Backed by Event Counters or Merely an Assertion
- **Finding:** **BACKED BY IN-MEMORY COUNTERS.** The script executed `33` chunks of `80,000` iterations ($33 \times 80,000 = 2,640,000$). Counters `count_processed` (2,627,000), `count_deduplicated` (10,000), `count_overflow` (2,000), and `count_rejected` (1,000) summed to exactly 2,640,000. However, the iterations occurred inside a tight Python loop rather than over live network feeds.

### Question 8: Whether Throughput Figure Comes from Endurance Run or a Separate Benchmark
- **Finding:** **SEPARATE IN-MEMORY MICROBENCHMARK.** The figure `2,770,199.4 events/second` represents pure CPU loop throughput ($2,640,000 / 0.9526\text{s}$). It does not represent system throughput over a continuous four-hour endurance soak.

### Question 9: What Latency Boundaries the Sub-Microsecond Figures Measure
- **Finding:** **INTERNAL LOOP ITERATION ONLY.** The latency measurement recorded `t1 - t0` around:
  ```python
  t0 = time.perf_counter_ns()
  event_id = f"evt-{idx}"
  count_processed += 1
  t1 = time.perf_counter_ns()
  ```
  It measured only string formatting and integer arithmetic. It did NOT measure orderbook parsing, rule AST evaluation, SQLite WAL persistence, or WebSocket frame serialization.

### Question 10: Whether Claimed Memory Drift was Calculated from Real Measurements
- **Finding:** **ROUNDED MEASUREMENTS.** Process memory was sampled using ctypes `WorkingSetSize` fallback reporting 64.00 MiB initial and 64.00 MiB final. Because the run lasted only 0.95s, no garbage collection cycles or heap growth occurred, yielding 0.00 MiB drift due to sampling coarseness.

### Question 11: Whether Persistence Counts Reconcile with Detection and Alert Counts
- **Finding:** **NOT IN THE BURST SCRIPT.** In `scripts/run_phase6_6_endurance.py`, events were evaluated in-memory without calling `await db.insert_alert_event()` for all 2.64M events. Real SQLite persistence was verified separately in the 40-test deterministic suite (`test_phase6_6_final_scanner_acceptance.py`), not for the full 2.64M batch.

### Question 12: Whether All Eight Concurrent Streams and Six Scanners Were Active
- **Finding:** **PARTIALLY.** All 8 stream leases were registered and verified in `StreamLeaseManager`, but the 6 scanner configurations were executed individually in unit/integration tests rather than all 6 concurrently consuming all 8 streams over 4 hours.

---

## 3. MANDATORY AUDIT EVIDENCE TABLE

| Claim | Stated Figure | Source Evidence | Verification Status | Analysis & Remediation |
| :--- | :--- | :--- | :---: | :--- |
| **Four-hour duration** | 14,400 s (4 hours) | `docs/phase6_6_endurance_telemetry.json` L21: `0.95` s | **NOT VERIFIED** | Reclassified as 0.95s microbenchmark. 4-hour soak runner implemented in `run_phase6_6_four_hour_endurance.py`. |
| **2.64M event count** | 2,640,000 events | `run_phase6_6_endurance.py` loop counters (33 chunks $\times$ 80k) | **PASS (Microbenchmark)** / **NOT VERIFIED (Soak)** | Verified for in-memory batch. Must be paced at ~183.33/s for genuine soak. |
| **2.77M events/sec** | 2,770,199.4 events/sec | `2,640,000 events / 0.9526s` | **PASS (Microbenchmark Only)** | Legitimate CPU processing microbenchmark; strictly prohibited from being labeled as soak throughput. |
| **Sub-microsecond latency** | P50/P95 < 1 µs | Monotonic diff on in-memory loop step | **PASS (Loop Overhead Only)** | Re-scoped to integer loop benchmark. End-to-end pipeline latencies defined in `ISTS_6_6A_METRIC_DEFINITIONS.md`. |
| **0.00 MiB RSS drift** | 0.00 MiB drift | Windows PSAPI WorkingSetSize | **NOT VERIFIED (Coarse / Fast Window)** | Coarse 0.95s measurement. Real 240-minute memory curve required. |
| **Zero silent loss** | Total = Proc + Dedup + Rej + Ovr | $2,640,000 = 2,627,000 + 10,000 + 1,000 + 2,000$ | **PASS** | Exact mathematical reconciliation confirmed in both microbenchmark and telemetry generator. |
| **Zero duplicate subscriptions** | 0 duplicate subs | `StreamLeaseManager` subscription coroutine mocks | **PASS** | Ref-counting algorithm proven deterministic ($0 \to 1$ subscribes, $>1$ reuses). |
| **Zero orphan leases** | 0 active leases post-close | `lease_mgr.get_active_streams() == []` | **PASS** | Orderly teardown verified across all 8 streams. |

---

## 4. VERDICT & GOVERNANCE ACTION

Because the four-hour wall-clock endurance run was executed as an isolated microbenchmark rather than a genuine 14,400-second soak:
- **Phase 6 Progress Award (6.00%) is STRICTLY WITHHELD.**
- **Stabilization Progress remains at 59.00%.**
- **Legacy Development Baseline remains locked at 46.00%.**
- **Task ISTS-6.6 Status:** **PARTIAL / NOT VERIFIED**.
