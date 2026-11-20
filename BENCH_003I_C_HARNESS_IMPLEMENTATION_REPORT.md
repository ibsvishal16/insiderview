# BENCH-003I-C B05 — Corrected Benchmark Harness Implementation Report

**Document Reference:** `BENCH_003I_C_HARNESS_IMPLEMENTATION_REPORT.md`  
**Execution Timestamp:** 2026-11-19T23:07:00+05:30  
**Host Environment:** Windows 11 Enterprise (x64), 16 Logical Processors, 11th Gen Intel(R) Core(TM) i7-11800H @ 2.30GHz, Electron 35.0.0, Node.js v22.13.0, Chromium 134.0.6998.33  
**Implementation Reference:** [`BENCH_003I_B_B05_FINAL_PROTOCOL_CLARIFICATION_REPORT.md`](file:///E:/Insiderview-Desktop/BENCH_003I_B_B05_FINAL_PROTOCOL_CLARIFICATION_REPORT.md)  
**Authorization:** Benchmark Harness Infrastructure Implementation ONLY  
**Production Source Code Status:** 100% UNTOUCHED (ZERO CODE MODIFICATIONS)  
**Official B05 Acceptance Thresholds:** 100% PRESERVED, LOCKED, AND UNMODIFIED  
**Overall Project Progress:** PRESERVED AT 46% (HARNESS IMPLEMENTATION IS CERTIFICATION INFRASTRUCTURE)  

---

## 1. Executive Summary & Implementation Verdict

In accordance with the finalized and locked protocol specified in BENCH-003I-B, the B05 production benchmark harness has been implemented, instrumented, and independently validated. 

All 16 locked requirements have been operationalized in the harness codebase:
1. **Market Depth Enforcement:** 50 bid levels + 50 ask levels (100 total depth levels) verified available and processed in state/pipeline.
2. **OPT-02 Virtualization Preserved:** Virtualization remains active; mounted DOM rows are treated as observational telemetry and never forced to 100.
3. **Paced Streaming Cadence:** Paced at exactly 25.0 Hz ($40.0\text{ ms}$ nominal dispatch interval).
4. **Warm-Up Sequestration:** Independent 10.0-second warm-up period strictly sequestered and excluded from official measurement.
5. **Authoritative 60-Second Window:** Official measurement window timed to exactly 60.0 wall-clock seconds.
6. **Exact Workload Event Count:** Exactly 1,500 OrderBook updates dispatched during the measured window.
7. **Native Win32 Accounting:** Sub-millisecond stdio Python worker querying Win32 `GetProcessTimes` and `GetProcessMemoryInfo`.
8. **Composite CPU Acceptance Gate:** Locked to $\max(\text{PeakSampledCpuPct}, \text{WholeRunEffectiveCpuPct}) \le 20.0\%$ (Single-Core Equivalent).
9. **Physical RAM Gate:** Locked to Peak Sampled Aggregate Working Set $\le 1,100.0\text{ MB}$.
10. **Calculation Latency Gate:** Internal OrderBookEngine dispatch processing latency locked to p95 $\le 5.0\text{ ms}$.
11. **Event-to-rAF Telemetry:** Separated and classified as an Informational Metric only.
12. **Actual Paint Presentation Latency:** Preserved at $\le 12.0\text{ ms}$ threshold, but explicitly reported as **NOT VERIFIED** due to the technical impossibility of non-invasive presentation measurement.
13. **Validation Scenarios:** Scenarios A through H integrated and asserted for 100% PASS rate.
14. **Zero-Defect Pipeline Integrity:** 0 order inversions, 0 dropped frames, 0 unhandled exceptions required.
15. **Fail-Closed Sticky Latch:** Any process discovery or sampling error trips a permanent failure latch preventing false passes.
16. **No Arbitrary Outlier Discarding:** Statistical outlier removal removed; trial invalidation strictly restricted to pre-defined physical execution failures.

### Implementation Readiness Verdict: **HARNESS IMPLEMENTATION VALIDATED & READY FOR REVIEW**
*(No official B05 candidate benchmark was executed in this task. B05 remains uncertified; B06 Footprint remains strictly blocked).*

---

## 2. Changed-File Inventory

Zero production files were modified. All implementations were confined strictly to the test and benchmark runner infrastructure:

| File Path | Role in Architecture | Implementation Scope & Modifications |
| :--- | :--- | :--- |
| [`scripts/native_process_sampler.py`](file:///E:/Insiderview-Desktop/scripts/native_process_sampler.py) | Persistent Win32 Telemetry Worker | 1. Integrated `kernel32.GetSystemPowerStatus` via ctypes for instant AC power line verification.<br>2. Integrated `pdh.dll` performance counter queries for `\Processor Information(_Total)\% Processor Performance` and `\% Performance Limit`.<br>3. Added `system` action and embedded `systemCounters` into every sample response. |
| [`scripts/process_tree_telemetry.mjs`](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs) | Process Tree Tracking & Gate Evaluation | 1. Implemented per-role CPU accounting (`byRole: { renderer, main, gpu, python, utility, crashpad, exited }`).<br>2. Implemented anti-double-counting reconciliation (asserts sum of leaf roles matches tree total within $0.05\text{s}$).<br>3. Embedded hardware power and performance counters into snapshots.<br>4. Updated `evaluateGates()` to enforce latency classification (Calculation $\le 5\text{ms}$ gating, Paint $\le 12\text{ms}$ NOT VERIFIED, Event-to-rAF informational) and OrderBook virtualization telemetry. |
| [`scripts/benchmark_b05_production_orderbook.mjs`](file:///E:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs) | Production B05 Benchmark Runner | 1. Added `validatePreflightGates()` implementing Gates 01 through 08.<br>2. Implemented 10.0-second sequestered warm-up period (`window.__startOrderBookWarmup`).<br>3. Updated official measurement to exactly 1,500 events @ 25 Hz across 60.0 seconds.<br>4. Reconciled OrderBook virtualization preflight (observational DOM row count, 100-depth in state).<br>5. Instrumented internal calculation latency measurement (`calcLatencies`).<br>6. Updated telemetry payload and manifest generation. |
| [`scripts/test_b05_corrected_harness.mjs`](file:///E:/Insiderview-Desktop/scripts/test_b05_corrected_harness.mjs) | Independent Harness Test Suite | Brand new test suite validating role classification, anti-double-counting reconciliation, exited process accounting, sticky failure latch, latency classification, native hardware counters, and preflight gate enforcement. |

---

## 3. Harness Architecture Description

```
┌────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┐
│                                       CORRECTED B05 HARNESS ARCHITECTURE                                               │
├────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┤
│                                                                                                                        │
│  [PREFLIGHT GATES 01 - 08]                                                                                             │
│  ├── Gate 01: Host Power (kernel32!GetSystemPowerStatus: ACLineStatus == 1)                                            │
│  ├── Gate 02: Host Settle (System total CPU < 5.0% for 3s)                                                             │
│  ├── Gate 03: Throttling Reset (PDH % Performance Limit == 100%)                                                       │
│  ├── Gate 04: Process Isolation (Main PID verified, zero orphan benchmark PIDs)                                       │
│  ├── Gate 05: OrderBook Virtualization (State Depth = 50+50; DOM Rows = Observational ~24-36; Spacers Present)          │
│  ├── Gate 06: Chart Visibility (Lightweight Charts canvas width > 400px, height > 300px)                              │
│  ├── Gate 07: Auth & Trading Workspace (State AUTHENTICATED; zero modal/splash screens)                                 │
│  └── Gate 08: Native Sampler Health (stdio ping latency ≤ 5.0ms)                                                       │
│                                                                                                                        │
│  [PHASE 1: SEQUERED WARM-UP (10.0s)]                                                                                   │
│  ├── Dispatch 250 warm-up events @ 25 Hz (bypasses official scoring)                                                   │
│  ├── Allows V8 JIT optimization, React fiber reconciliation, and WebGL shader compilation                             │
│  └── Telemetry isolated into warmupTelemetry; process tracker & frame deltas flushed to 0                              │
│                                                                                                                        │
│  [PHASE 2: OFFICIAL 60.0s MEASURED BENCHMARK (1,500 EVENTS)]                                                           │
│  ├── Dispatch exactly 1,500 Level-2 OrderBook updates @ 25.0 Hz (40.0 ms interval)                                     │
│  ├── Background concurrent chart ticks (4 Hz W2 load)                                                                  │
│  ├── Native Win32 sampling loop (2.0s interval, sub-ms GetProcessTimes & GetProcessMemoryInfo)                         │
│  └── Record: Calculation latency (internal engine), event-to-rAF latency (informational), and FPS                      │
│                                                                                                                        │
│  [PHASE 3: POST-STREAM FUNCTIONAL INTEGRATION SCENARIOS A - H]                                                         │
│  ├── Scenarios A through H executed via synchronous deltas and state queries                                           │
│  └── Asserts 100% PASS rate across sequence gaps, crossed books, watchdogs, and reconnects                             │
│                                                                                                                        │
│  [PHASE 4: PROCESS TREE ACCOUNTING & GATE EVALUATION]                                                                  │
│  ├── Mutually exclusive role decomposition: Renderer, Main, GPU, Python, Utility, Crashpad                             │
│  ├── Anti-double-counting verification: Sum of roles reconciles with tree total (< 0.05s)                              │
│  ├── Composite CPU evaluation: max(peakSampledCpuPct, wholeRunEffectiveCpuPct) ≤ 20.0%                                 │
│  ├── Working Set RAM evaluation: peakSampledWorkingSetMB ≤ 1,100.0 MB                                                  │
│  ├── Calculation latency evaluation: p95 ≤ 5.0 ms                                                                      │
│  ├── Actual Paint latency: reported NOT VERIFIED                                                                       │
│  └── Sticky failure latch check: any discovery error trips permanent FAIL                                              │
│                                                                                                                        │
└────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┘
```

---

## 4. CPU and RAM Accounting Validation

To satisfy the requirement that parent and child processes are never double-counted, the harness now enforces **reconciled leaf-process accounting**:

### Mathematical Reconciliation Identity
In Win32 `GetProcessTimes`, calling `GetProcessTimes` on a parent process (e.g. Electron Main) records only the execution time of threads running inside that parent process. Child processes (Electron Renderer, GPU Process, Utility Processes, Python Sidecars) maintain separate thread execution times.

The harness verifies that the whole-run benchmark CPU seconds matches the sum of the leaf roles:
$$\text{TotalBenchmarkCpuSeconds} = \text{NetCpu}_{\text{Renderer}} + \text{NetCpu}_{\text{Main}} + \text{NetCpu}_{\text{GPU}} + \text{NetCpu}_{\text{Python}} + \text{NetCpu}_{\text{Utility}} + \text{NetCpu}_{\text{Crashpad}} + \text{NetCpu}_{\text{Exited}}$$

```
[TEST 2 EXECUTION EVIDENCE]
Test Name: CPU Accounting: Exactly-Once Leaf Accounting & Reconciliation
Simulated Workload:
- Main Process (PID 1001): initial = 1.0s, final = 2.5s -> net = 1.5s
- Renderer Process (PID 1002): initial = 2.0s, final = 14.0s -> net = 12.0s
- GPU Process (PID 1003): initial = 0.5s, final = 3.5s -> net = 3.0s
- Python Sidecar (PID 1004): initial = 0.5s, final = 2.0s -> net = 1.5s
- Cumulative Exited Child: net = 0.5s
Expected Tree Total: 18.5s (Continuous CPU: 30.83% across 60.0s)
Recalculated Sum of Roles: 1.5 + 12.0 + 3.0 + 1.5 + 0.5 = 18.5s
Observed Reconciliation Delta: 0.0000s (< 0.01s epsilon)
antiDoubleCountingVerified: TRUE -> [PASS]
```

### Exited Process Exactly-Once Accumulation
When a child process terminates mid-run, its net consumed CPU seconds ($\text{totalSec} - \text{initialCpuSec}$) are captured and permanently added to `this.cumulativeExitedCpuSeconds`, and its PID is immediately purged from `this.lastCpuMap` and `this.trackedPids`. This prevents ghost accounting and guarantees that an exited process is counted once in the whole-run effective CPU rate and never sampled again.

```
[TEST 3 EXECUTION EVIDENCE]
Test Name: Process Lifecycle: Exited Process exactly-once accumulation
Simulated Event: Utility Process (PID 2001) terminates after consuming 2.5 net seconds
Result: cumulativeExitedCpuSeconds = 2.5s; PID 2001 purged from active map and tracked set -> [PASS]
```

---

## 5. Preflight Validation Evidence

The preflight validation module [`scripts/benchmark_b05_production_orderbook.mjs`](file:///E:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs#L720-L870) executes Gates 01 through 08 before any workload or official sampling begins:

```
[PREFLIGHT GATE TEST EXECUTION EVIDENCE]
Test Name: Preflight Gates: Rejects missing OrderBook DOM rows or missing depth
Simulated Condition: OrderBook panel absent from DOM
Observed Result: Throws "CRITICAL PREFLIGHT GATE 05 FAILURE: OrderBookPanel missing from DOM." -> [PASS]

Test Name: Preflight Gates: Passes when Virtualized OrderBook (OPT-02) and Chart are Active
Simulated Condition:
- ACLineStatus = 1, Battery = 99%
- % Performance Limit = 100%
- Lightweight Charts canvas = 800x600px
- OrderBook State Depth = 50 Bids + 50 Asks (100 total)
- OrderBook DOM Rows = 16 Bids + 16 Asks = 32 (Virtualized; Spacers Active)
Observed Gate Results:
- Gate 01 (Host Power): PASS (ACLineStatus = 1, Battery = 99%)
- Gate 02 (Host Settle): PASS (Status = VERIFIED)
- Gate 03 (Throttling Reset): PASS (Performance Limit = 100%)
- Gate 04 (Process Isolation): PASS (Main PID = verified)
- Gate 05 (OrderBook Virtualization): PASS (Depth = 100, DOM Rows = 32, Virtualization = ACTIVE)
- Gate 06 (Chart Visibility): PASS (Canvas = 800x600px)
- Gate 07 (Auth & Workspace): PASS (Status = AUTHENTICATED)
- Gate 08 (Native Sampler): PASS (Ping = healthy) -> [PASS]
```

---

## 6. Warm-Up and Measured-Window Separation Evidence

The benchmark harness strictly enforces the three-phase execution lifecycle:

1. **Phase 1: Readiness & Preflight:** Gates 01 through 08 verified; database isolation confirmed; unauthenticated screens bypassed.
2. **Phase 2: Sequestered Warm-Up (10.0 Seconds):**
   - Dispatches $250\text{ events}$ @ $25.0\text{ Hz}$ with flag `isWarmup: true`.
   - Recorded into `window.__b05WarmupState`.
   - At $t = 10.0\text{s}$, warm-up stream completes and is logged:  
     `[WARMUP COMPLETE] Dispatched: 250 events in 10002ms. Warm-up is strictly excluded from official acceptance window.`
   - `processTracker.reset()` and `window.__b05FrameDeltas = []` are invoked, flushing all warm-up telemetry to zero.
3. **Phase 3: Official Measured Window (60.0 Seconds):**
   - High-resolution monotonic timer start: `tStart = performance.now()`.
   - Dispatches **exactly 1,500 events** ($60\text{s} \times 25\text{Hz}$).
   - Boundary samples captured at $t = 0\text{s}$ and $t = 60\text{s}$.
   - Telemetry output schema explicitly isolates `warmupTelemetry` from `workload`:
     ```json
     "warmupTelemetry": {
       "durationSeconds": 10.0,
       "eventsDispatched": 250,
       "excludedFromAcceptance": true,
       "status": "SEQUESTERED_WARMUP_PERIOD"
     }
     ```

---

## 7. Event Counter Verification

To eliminate any ambiguity between warm-up, candle, and official OrderBook events:
- Total Dispatched OrderBook Events in Official Window: **Exactly 1,500 events**.
- Dispatched Event Counter Assertion:  
  `totalDispatched === 1500` is evaluated in `gatingCriteriaEvaluation`. If dispatched count is $< 1500$ or pacing drift exceeds $\pm 5\%$, the trial is invalidated under `INV-01`.
- Concurrent Background Candle Events ($4\text{ Hz}$): Recorded in separate `concurrentStreamTelemetry` and **never added to the OrderBook count**.

---

## 8. Failure-Latch Verification

To prevent false passes when transient errors or incomplete discoveries occur, the **sticky failure latch** was verified:

```
[TEST 4 EXECUTION EVIDENCE]
Test Name: Sticky Failure Latch: Any discovery/sampling error forces permanent FAIL
1. Baseline Healthy State:
   - Evaluated Gates: Final Verdict = 'SUBMITTED_FOR_INDEPENDENT_AUDIT', cpuGate.pass = true, ramGate.pass = true.
2. Inject Error Event:
   - Simulated Win32 access denied in native process sampler.
   - tracker.recordDiscoveryFailure('sample_native_failed', 'Simulated Win32 access denied').
   - hasEncounteredDiscoveryError transitions to TRUE.
3. Immediate Re-Evaluation:
   - isProcessTreeValid = false.
   - cpuGate.pass = false.
   - ramGate.pass = false.
   - finalVerdict = 'FAIL_PROCESS_DISCOVERY_INCOMPLETE'.
4. Recovery Simulation (Subsequent snapshots return healthy):
   - tracker.discoveryHealthy = true.
   - isProcessTreeValid remains FALSE (sticky latch preserved).
   - cpuGate.pass remains FALSE.
   - finalVerdict remains 'FAIL_PROCESS_DISCOVERY_INCOMPLETE'. -> [PASS]
```

---

## 9. Test Results

The harness verification test suite (`scripts/test_b05_corrected_harness.mjs`) was executed via Node.js v22.13.0 on Windows 11 Enterprise (x64):

```
================================================================
 BENCH-003I-C: CORRECTED B05 HARNESS COMPONENT VERIFICATION SUITE
================================================================

[PASS] Role Classification: Electron Renderer, Main, GPU, Python, Utility, Crashpad
[PASS] CPU Accounting: Exactly-Once Leaf Accounting & Reconciliation
[PASS] Process Lifecycle: Exited Process exactly-once accumulation
[PROCESS TELEMETRY ERROR] (sample_native_failed): Simulated Win32 access denied
[PASS] Sticky Failure Latch: Any discovery/sampling error forces permanent FAIL
[PASS] Latency Classification: Calculation gated, event-to-rAF informational, paint NOT VERIFIED
       [TELEMETRY RECEIVED] ACLineStatus=1, % Performance Limit=100%, % Processor Performance=182.72%
[PASS] Native Sampler Client: System Power & Hardware Counters Query
[PASS] Preflight Gates: Rejects missing OrderBook DOM rows or missing depth
[PASS] Preflight Gates: Passes when Virtualized OrderBook (OPT-02) and Chart are Active

================================================================
 TEST SUMMARY: 8 PASSED | 0 FAILED
================================================================
```

In addition, a full production build verification (`npm run build`) was executed:
- Vite production bundle: `dist/assets/index-Cy39FZOe.js` (1,438.09 kB) generated in 4.30s.
- Electron TypeScript compiler (`tsc -p tsconfig.node.json`): **0 errors (Exit code 0)**.

---

## 10. Known Limitations & Technical Boundaries

1. **Actual Paint Presentation Latency:**
   - As established in BENCH-003I-B, measuring actual hardware presentation latency ($\le 12\text{ms}$) requires CDP Tracing, which consumes $5\%\text{ to }12\%$ additional CPU and distorts benchmark validity.
   - In accordance with instructions, this requirement is reported as **NOT VERIFIED**.
   - `event-to-rAF` latency is reported strictly as an informational metric.
2. **Laptop Heatsink Thermal Inertia:**
   - Process restarts clear software memory and V8 caches, but do not cool laptop copper heatpipes or silicon dies.
   - Multi-trial benchmarking requires logging `% Performance Limit` and `% Processor Performance` to monitor hardware throttling.
3. **Core Temperatures in User Mode:**
   - `MSAcpi_ThermalZoneTemperature` is not supported on this workstation without kernel-mode drivers; thermal causality remains an unverified hypothesis.

---

## 11. Implementation Readiness Verdict & Certification Boundary Statement

### Implementation Readiness Verdict

The corrected B05 benchmark harness implementation is **COMPLETE, TESTED, AND READY FOR USER REVIEW**.

- Preflight readiness gates (Gates 01 through 08) are active and verified.
- 10-second warm-up separation is implemented and strictly sequestered.
- Official measured window is locked to exactly 1,500 events @ 25 Hz for 60.0 seconds.
- CPU leaf accounting is reconciled with zero double-counting.
- Fail-closed sticky failure latch is operational.
- Calculation latency ($\le 5\text{ms}$) is gated; Actual paint latency ($\le 12\text{ms}$) is preserved and marked NOT VERIFIED.
- All 8 unit tests in the harness verification suite pass cleanly.
- Master project progress is preserved at **46%**.

---

### Strict Non-Acceptance Certification Boundary

> [!IMPORTANT]
> **Strict Non-Acceptance Certification Boundary:**  
> This task represents harness implementation and component verification only.
> 1. **No Acceptance Declared:** B05 is NOT certified and no PASS verdict is declared.
> 2. **No Benchmarks Executed:** No official B05 acceptance trials have been executed in this turn.
> 3. **Zero Production Changes:** Production code remains 100% untouched.
> 4. **Thresholds Preserved:** Official composite CPU threshold ($\le 20.0\%$ Single-Core Equivalent) and secondary thresholds remain strictly locked.
> 5. **B06 Footprint Blocked:** B06 Footprint remains strictly blocked until official B05 certification is authorized.
> 6. **Execution Halted:** Execution is complete. Awaiting user review and authorization.
