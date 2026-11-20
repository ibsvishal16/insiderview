# BENCH-003I-A B05 — Benchmark Protocol Correction & Acceptance Lock Audit Report

**Document Reference:** `BENCH_003I_A_B05_PROTOCOL_CORRECTION_REPORT.md`  
**Execution Timestamp:** 2026-11-19T22:50:00+05:30  
**Target Environment:** Windows 11 Enterprise (x64), 16 Logical Processors, 11th Gen Intel(R) Core(TM) i7-11800H @ 2.30GHz, Electron 35.0.0, Node.js v22.13.0, Chromium 134.0.6998.33  
**Audit Context:** Comprehensive Review & Defect Remediation of [`BENCH_003I_B05_BENCHMARK_PROTOCOL_REDESIGN_REPORT.md`](file:///E:/Insiderview-Desktop/BENCH_003I_B05_BENCHMARK_PROTOCOL_REDESIGN_REPORT.md)  
**Mandate:** Authoritative Protocol Correction, Workload Reconciliation, Outlier Policy Revision, Statistical Sufficiency Demarcation, Process Accounting Safeguards, and Inviolable B05 Acceptance Criteria Lock  
**Production Code Status:** 100% UNTOUCHED (ZERO CODE MODIFICATIONS)  
**Official B05 Acceptance Thresholds & Formulas:** 100% PRESERVED, LOCKED, AND UNMODIFIED  

---

## 1. Executive Summary & Defect Correction Ledger

Following peer review of the BENCH-003I protocol redesign, six specific defects and ambiguities were identified that required formal protocol correction. This document (**BENCH-003I-A**) amends and supersedes the vulnerable sections of BENCH-003I, establishes binding safeguards, and locks the official B05 acceptance criteria.

### Summary of Corrected Defects

```
┌────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┐
│                                   BENCH-003I-A DEFECT CORRECTION LEDGER                                                │
├───────────────────┬───────────────────────────────────┬────────────────────────────────────────────────────────────────┤
│ Defect ID         │ Subject Area                      │ Resolution & Corrective Action                                 │
├───────────────────┼───────────────────────────────────┼────────────────────────────────────────────────────────────────┤
│ **DEF-003I-01**   │ Workload Count Reconciliation     │ Reconciled workload: 10s warm-up is strictly sequestered;      │
│                   │                                   │ official measured window is exactly 60.0s @ 25 Hz = 1,500 OB   │
│                   │                                   │ events. Zero combining of warm-up or candle events in score.   │
├───────────────────┼───────────────────────────────────┼────────────────────────────────────────────────────────────────┤
│ **DEF-003I-02**   │ Outlier Exclusion Policy          │ Stripped Grubbs' test of any authority to discard trials.      │
│                   │                                   │ Trials may only be invalidated for pre-defined, verifiable     │
│                   │                                   │ execution/system failures with full audit trail logging.       │
├───────────────────┼───────────────────────────────────┼────────────────────────────────────────────────────────────────┤
│ **DEF-003I-03**   │ Statistical Sufficiency           │ Clarified N ≥ 5 as an absolute minimum starting floor, not a   │
│                   │                                   │ guarantee of sufficiency. Formally decoupled Acceptance,        │
│                   │                                   │ Optimization, Repeatability, and Stability criteria.           │
├───────────────────┼───────────────────────────────────┼────────────────────────────────────────────────────────────────┤
│ **DEF-003I-04**   │ Thermal & Environmental Limits    │ Acknowledged laptop physical thermal inertia (fresh processes  │
│                   │                                   │ do not reset heatsink temps). Marked thermal causality as     │
│                   │                                   │ unverified without direct telemetry. Counterbalancing limits.  │
├───────────────────┼───────────────────────────────────┼────────────────────────────────────────────────────────────────┤
│ **DEF-003I-05**   │ Process Accounting Integrity      │ Enforced CreationDate epoch boundaries, PID reuse safeguards,  │
│                   │                                   │ exactly-once exited process accounting, and anti-double-       │
│                   │                                   │ counting rules across process tree and leaf roles.             │
├───────────────────┼───────────────────────────────────┼────────────────────────────────────────────────────────────────┤
│ **DEF-003I-06**   │ Official Acceptance Criteria Lock │ Explicitly locked all official B05 criteria: 100 rows, 25 Hz,  │
│                   │                                   │ 1,500 events, 60s, CPU ≤ 20%, RAM ≤ 1100MB, latencies ≤ 5/12ms,│
│                   │                                   │ Scenarios A–H. Zero threshold or formula modifications.        │
└───────────────────┴───────────────────────────────────┴────────────────────────────────────────────────────────────────┘
```

---

## 2. Defect Correction Matrix

| Defect ID | Original Vulnerability in BENCH-003I | Corrected Protocol Requirement (BENCH-003I-A) | Enforcing Verification Mechanism |
| :--- | :--- | :--- | :--- |
| **DEF-003I-01** | Section 3.4 referenced 1,740 total events (combining 1,500 OrderBook + 240 Candlestick updates), obscuring the official 1,500 event gate. | The official B05 measured window is locked at **exactly 60.0s @ 25 Hz = 1,500 Level-2 OrderBook events**. Warm-up events (e.g. 20 events @ 2 Hz) and concurrent candle updates are strictly tracked and reported in separate telemetry fields and must never be added to the official 1,500 count. | Preflight & post-run gate: `eventsDispatched === 1500` strictly required for trial validity. |
| **DEF-003I-02** | Section 6 allowed Grubbs' test to automatically discard statistical outliers if background CPU was elevated. | **Grubbs' test and all other statistical outlier tests are stripped of all discarding authority.** Statistical tests may only flag data for audit disclosure. A trial may only be invalidated for pre-defined, independently verifiable physical execution failures. | Invalidation requires an explicit error code from the Pre-Defined Invalidation Schedule. |
| **DEF-003I-03** | Section 6 implied $N \ge 5$ guarantees statistical sufficiency, and conflated optimization proof with acceptance gating. | $N \ge 5$ is classified as an **absolute minimum sample floor**, not guaranteed sufficiency. Acceptance gating ($\le 20.0\%$ SCE) is decoupled from Optimization Comparison, Repeatability, and Stability. Small-sample significance tests alone cannot declare an optimization successful. | Four separate decision matrices enforced in report generation. |
| **DEF-003I-04** | Section 3 implied fresh processes and counterbalancing eliminate environmental and thermal confounding. | Protocol explicitly acknowledges that **laptop heatsinks and chassis retain heat across process restarts**. Randomization distributes but does not remove thermal drift. Arbitrary cooldowns cannot prove thermal reset. Thermal causality remains unverified without direct sensor telemetry. | Clear limitations disclosure; dynamic throttling check via `% Performance Limit`. |
| **DEF-003I-05** | Section 4 & 9 lacked explicit safeguards against parent/child double-counting, PID reuse, and mid-run child accounting. | Implemented strict **Process Accounting Integrity Rules**: PID creation epoch matching, baseline CPU sequestering for pre-existing processes, zero-baseline for mid-run children, exactly-once addition of exited processes, and mutually exclusive role accounting. | Fail-closed sticky latch on any PID collision or ambiguous creation boundary. |
| **DEF-003I-06** | Acceptance criteria were described across prose sections without an immutable, consolidated lock. | Consolidated and locked all approved B05 acceptance criteria: 50 bid + 50 ask rows, 25 Hz, 1,500 events, 60.0s window, Composite CPU $\le 20.0\%$, RAM $\le 1,100.0\text{ MB}$, latencies $\le 5\text{ms} / 12\text{ms}$, Scenarios A–H, zero errors. | Gate evaluation in runner asserts exact thresholds without runtime overrides. |

---

## 3. Official B05 Acceptance Criteria Lock

The official B05 acceptance criteria, established in DEF-CPU-02 and verified through Rev11, are **INVIOLABLY LOCKED**. No threshold, formula, or scenario definition may be modified.

### Inviolable Parameter Specifications

```
┌────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┐
│                                       OFFICIAL B05 ACCEPTANCE CRITERIA LOCK                                            │
├───────────────────────────────────┬───────────────────────────┬────────────────────────────────────────────────────────┤
│ Parameter                         │ Inviolable Locked Value   │ Governing Standard / Reference                         │
├───────────────────────────────────┼───────────────────────────┼────────────────────────────────────────────────────────┤
│ **OrderBook Ladder Depth**        │ **50 Bids + 50 Asks**     │ Exactly 100 DOM ladder rows continuously active        │
├───────────────────────────────────┼───────────────────────────┼────────────────────────────────────────────────────────┤
│ **Workload Streaming Cadence**    │ **25.0 Hz**               │ Paced streaming interval: 40.0 ms nominal              │
├───────────────────────────────────┼───────────────────────────┼────────────────────────────────────────────────────────┤
│ **Official Measured Events**      │ **Exactly 1,500 Events**  │ Locked count within active 60.0s window                │
├───────────────────────────────────┼───────────────────────────┼────────────────────────────────────────────────────────┤
│ **Official Measurement Window**   │ **60.0 Seconds**          │ Monotonic wall-clock timing (performance.now())        │
├───────────────────────────────────┼───────────────────────────┼────────────────────────────────────────────────────────┤
│ **Composite CPU Acceptance Gate** │ **≤ 20.0% Single-Core**   │ max(PeakSampledCpuPct, WholeRunEffectiveCpuPct) ≤ 20.0%│
├───────────────────────────────────┼───────────────────────────┼────────────────────────────────────────────────────────┤
│ **Peak Physical RAM Gate**        │ **≤ 1,100.0 MB**          │ Peak Sampled Aggregate Working Set across process tree │
├───────────────────────────────────┼───────────────────────────┼────────────────────────────────────────────────────────┤
│ **OrderBook Calculation Latency** │ **≤ 5.0 ms**              │ Internal calculation & dispatch processing p95         │
├───────────────────────────────────┼───────────────────────────┼────────────────────────────────────────────────────────┤
│ **Actual UI Paint Latency**       │ **≤ 12.0 ms**             │ UI event-to-rAF presentation latency p95               │
├───────────────────────────────────┼───────────────────────────┼────────────────────────────────────────────────────────┤
│ **Required Validation Scenarios** │ **Scenarios A through H** │ 100% PASS rate across all 8 scenarios                  │
├───────────────────────────────────┼───────────────────────────┼────────────────────────────────────────────────────────┤
│ **Pipeline Data Integrity**       │ **Zero Errors**           │ 0 order inversions, 0 dropped frames, 0 unhandled errs │
├───────────────────────────────────┼───────────────────────────┼────────────────────────────────────────────────────────┤
│ **Telemetry Integrity Latch**     │ **Zero Failures**         │ Sticky failure latch: 0 discovery or sampling errors   │
└───────────────────────────────────┴───────────────────────────┴────────────────────────────────────────────────────────┘
```

### Complete Validation Scenarios Lock (Scenarios A through H)

To achieve B05 certification, a candidate build must pass all eight validation scenarios in addition to meeting the resource thresholds:

1. **Scenario A — Initial Snapshot Establishment:** Valid initial snapshot established during stream mount; ladder displays live bids and asks centered around market midpoint.
2. **Scenario B — Out-of-Order Delta Rejection:** Engine detects and rejects deltas with sequence numbers lower than current state without book corruption.
3. **Scenario C — Sequence Gap Detection:** Engine detects missing sequence IDs, immediately marks status badge `STALE`, and asserts sequence gap reason.
4. **Scenario D — Feed Inactivity Watchdog:** 3.0-second feed silence triggers watchdog; status badge transitions to `STALE` with elapsed silence $\ge 3000\text{ms}$.
5. **Scenario E — Valid Recovery Snapshot:** Full synchronization snapshot recovers book state, resets sequence alignment, and transitions badge to `LIVE`.
6. **Scenario F — Subsequent Valid Deltas:** Incremental deltas apply cleanly post-recovery with monotonic price/volume ladder updates.
7. **Scenario G — Crossed Recovery Snapshot Rejection:** Corrupted snapshot where Best Bid $\ge$ Best Ask is rejected; state transitions to `STALE`.
8. **Scenario H — Client Stream Interruption & Reconnection:** Simulated WebSocket disconnection triggers graceful UI disconnect state and seamless resynchronization upon reconnection.

---

## 4. Corrected Workload Protocol (DEF-003I-01)

### Demarcation Between Warm-Up and Official Measured Window

To eliminate the discrepancy identified in DEF-003I-01, the benchmark execution timeline is divided into three strictly sequestered phases:

```mermaid
flowchart LR
    subgraph Phase 1 [Phase 1: Setup & Mount]
        direction TB
        A1["Spawn Fresh Electron & Python DB"] --> A2["Mount OrderBook & Chart UI"]
        A2 --> A3["Verify Preflight Readiness"]
    end
    subgraph Phase 2 [Phase 2: Sequestered Warm-Up]
        direction TB
        B1["10.0s Warm-Up Stream (2 Hz)"] --> B2["JIT Compilation & WebGL Init"]
        B2 --> B3["Isolate Warm-Up Telemetry"]
    end
    subgraph Phase 3 [Phase 3: Official 60s Window]
        direction TB
        C1["Boundary Sample t = 0s"] --> C2["60.0s Paced Stream @ 25.0 Hz"]
        C2 --> C3["Exactly 1,500 Dispatched Events"]
        C3 --> C4["Boundary Sample t = 60s"]
    end
    Phase 1 --> Phase 2 --> Phase 3
```

### Strict Workload Accounting Rules

1. **Warm-Up Sequestration:**
   - Duration: Exactly $10.0\text{ seconds}$.
   - Workload: $2.0\text{ Hz}$ Level-2 updates ($20\text{ total events}$).
   - Telemetry recorded during warm-up is written to a distinct `warmupTelemetry` block.
   - **Rule:** Warm-up CPU seconds, memory, and events are strictly excluded from all official acceptance calculations.
2. **Official Measured Window:**
   - Duration: Exactly $60.0\text{ wall-clock seconds}$ timed via high-resolution monotonic timer (`performance.now()`).
   - Workload: Exactly $25.0\text{ Hz}$ Level-2 OrderBook updates.
   - Total Dispatched Events: **Exactly 1,500 events** ($25\text{ events/sec} \times 60\text{ sec}$).
   - Total Depth: $50\text{ bids} + 50\text{ asks} = 100\text{ ladder rows per event}$.
3. **Concurrent Background Streams:**
   - Concurrent chart ticks ($4\text{ Hz}$ candlestick updates) that run to simulate realistic trading desktop activity are recorded in `concurrentStreamTelemetry` and labeled as background context.
   - **Rule:** Under no circumstances may background candle events ($240\text{ events}$) be added to the OrderBook count to report "$1,740\text{ events}$". The official event count is **1,500**.

---

## 5. Authoritative Trial Invalidation Rules (DEF-003I-02)

### Removal of Statistical Outlier Discarding Authority

> [!CAUTION]
> **Prohibition of Statistical Outlier Removal:**  
> Grubbs' test, Dixon's Q test, and interquartile range (IQR) rules are **COMPLETELY STRIPPED OF ALL AUTHORITY TO DISCARD TRIALS**.  
> In historical benchmarks, statistical tests have been abused to prune unfavorable high-CPU runs. In this protocol, an observation cannot be discarded merely because its CPU or RAM value is high. High variance is an empirical characteristic of the system that must be reported.

### Pre-Defined Physical Invalidation Schedule

A trial may be invalidated **if and only if** one of the following independently verifiable, pre-defined physical execution or harness failures occurred during the run:

| Error Code | Invalidation Category | Verifiable Failure Condition | Audit Evidence Required |
| :--- | :--- | :--- | :--- |
| **INV-01** | **Workload Delivery Failure** | Dispatched event count $\ne 1,500$, or dispatch pacing drift exceeds $\pm 5.0\%$ ($< 23.75\text{ Hz}$ or $> 26.25\text{ Hz}$). | CDP event loop timer logs showing dispatch timestamps. |
| **INV-02** | **UI Readiness Failure** | OrderBook ladder not mounted in DOM, bid rows $< 50$, ask rows $< 50$, or status badge not `LIVE` at benchmark start. | DOM snapshot query payload from CDP session. |
| **INV-03** | **Native Sampler Failure** | Native sampler worker crashes, disconnects from stdio, times out ($> 2.0\text{s}$), or returns Win32 API error code. | Sampler stderr log and return code. |
| **INV-04** | **Process Discovery Failure** | Sticky discovery failure latch tripped (`hasEncounteredDiscoveryError == true`), root PID missing, or process tree unlinked. | Discovery JSON parsing logs and error record. |
| **INV-05** | **Trial Collision / Overlap** | A lingering `electron.exe` or `python.exe` process from a previous trial was active during the measurement window. | OS process table snapshot showing conflicting PIDs. |
| **INV-06** | **Telemetry Data Truncation** | Required telemetry fields missing, null, or truncated (e.g. frame timing deltas array empty, memory counters null). | Telemetry JSON validation schema validation failure. |
| **INV-07** | **Process Contamination** | An unrelated workstation process (e.g. external browser, editor, compiler) was erroneously linked to the tracked PID set. | Command line audit proof from `NtQueryInformationProcess`. |
| **INV-08** | **Host Power Disconnection** | AC power was lost during the run (`GetSystemPowerStatus().ACLineStatus == 0`), switching system to battery. | Win32 power status log entry showing power state transition. |

### Complete Audit Trail Requirement
If a trial is invalidated under codes `INV-01` through `INV-08`:
1. The trial's complete raw JSON telemetry must be preserved in the `invalidated_trials` archive.
2. The specific error code, timestamp, and verifiable failure evidence must be documented in the final report.
3. An additional fresh trial must be executed to replace it, ensuring the target sample size $N$ is maintained with valid trials.

---

## 6. Statistical Sufficiency & Evaluation Framework (DEF-003I-03)

### Decoupling of Evaluation Dimensions

To prevent the conflation of different statistical concepts identified in DEF-003I-03, four distinct evaluation dimensions are established:

```
┌────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┐
│                                       FOUR INDEPENDENT EVALUATION DIMENSIONS                                           │
├────────────────────────────┬─────────────────────────────┬─────────────────────────────────────────────────────────────┤
│ Dimension                  │ Target Question             │ Decision Criteria & Standard                                │
├────────────────────────────┼─────────────────────────────┼─────────────────────────────────────────────────────────────┤
│ **1. Absolute Acceptance** │ Does Candidate satisfy B05? │ EVERY valid trial must satisfy Composite CPU ≤ 20.0%,        │
│                            │                             │ Peak RAM ≤ 1,100 MB, Latencies ≤ 5/12ms, Scenarios A–H.     │
├────────────────────────────┼─────────────────────────────┼─────────────────────────────────────────────────────────────┤
│ **2. Optimization Proof**   │ Is Candidate better than    │ Two-sample Welch's t-test (p < 0.05) AND effect size        │
│                            │ Baseline?                   │ |Δx̄| > combined 95% confidence interval half-width.         │
├────────────────────────────┼─────────────────────────────┼─────────────────────────────────────────────────────────────┤
│ **3. Repeatability**       │ Is measurement noise low?   │ Coefficient of variation CV = (s / x̄) * 100% < 15.0%.        │
│                            │                             │ Standard deviation s ≤ ±3.0% single-core equivalent.        │
├────────────────────────────┼─────────────────────────────┼─────────────────────────────────────────────────────────────┤
│ **4. Stability**           │ Does performance degrade?   │ Absence of upward trend across consecutive trials; linear   │
│                            │                             │ regression slope not significantly positive (p > 0.05).     │
└────────────────────────────┴─────────────────────────────┴─────────────────────────────────────────────────────────────┘
```

### Statistical Sufficiency Demarcation ($N \ge 5$)

1. **$N \ge 5$ is a Minimum Starting Floor, Not Guaranteed Sufficiency:**
   - $N = 5$ provides only $\nu = 4$ degrees of freedom ($t_{0.975, 4} = 2.776$).
   - If intra-configuration variance is high ($CV > 15\%$), $N=5$ is statistically underpowered to detect optimization deltas smaller than $5\%$.
   - When comparing configurations where the observed difference $|\Delta\bar{x}|$ is smaller than the 95% confidence interval half-width, the sample size must be expanded to $N = 7$ or $N = 10$, or the result must be formally ruled **INCONCLUSIVE**.
2. **Prohibition of Small-Sample Significance Overreach:**
   - A statistically significant $p$-value ($p < 0.05$) from a small sample ($N=5$) cannot declare an optimization successful if the absolute effect size is within the normal background jitter of the operating system ($< 2.0\%$ single-core). Practical engineering significance is required in addition to statistical significance.

---

## 7. Environmental & Thermal Limitations (DEF-003I-04)

### Physics of Laptop Hardware Benchmarking

The protocol explicitly documents the following physical and operating system realities:

1. **Process Isolation Does Not Reset Hardware Thermal State:**
   - Terminating an Electron process and spawning a new one clears software state (V8 heap, Redux store, Chromium caches).
   - **It does NOT cool the laptop.** The Intel Core i7-11800H processor package, copper vapor chamber, heatsink fins, and laptop chassis operate on thermal dissipation time constants of several minutes. A fresh process spawned 10 seconds after a heavy run begins execution on an already hot silicon die.
2. **Trial Counterbalancing Reduces Bias but Does Not Remove Drift:**
   - Latin-Square and block randomization ($A \rightarrow B \rightarrow B \rightarrow A$) balance thermal and environmental progression equally across test configurations.
   - However, they do not eliminate system-level drift. If ambient temperature rises or the chassis heat-soaks, both configurations experience upward drift over the course of the session.
3. **Arbitrary Cooldown Delays Cannot Prove Thermal Reset:**
   - An arbitrary fixed sleep (e.g. 5s or 15s) provides zero guarantee of thermal recovery.
   - Thermal reset can only be monitored through telemetry: verifying that Windows power management has restored `% Performance Limit` to $100\%$ and background system CPU is $< 5.0\%$.
4. **Thermal Causality Policy:**
   - Because `MSAcpi_ThermalZoneTemperature` is unsupported in user-mode on this workstation, core temperature in °C cannot be directly sampled.
   - **Mandatory Policy:** In all reports, any discussion of thermal throttling must be explicitly identified as an **unverified hypothesis** unless supported by logged reductions in `\Processor Information(_Total)\% Performance Limit` ($< 100\%$) or `\Processor Information(_Total)\% Processor Performance`. Never infer clock frequency from CPU % alone.

---

## 8. Process Accounting Safeguards & Anti-Double-Counting Architecture (DEF-003I-05)

To prevent process-tree double-counting, ghost accounting, and PID reuse collisions, the measurement engine implements strict accounting safeguards:

```mermaid
flowchart TD
    subgraph Discovery [1. Discovery & Identity]
        D1["Capture PID + CreationDate via Toolhelp32Snapshot / PEB"] --> D2{"PID already in tracked set?"}
        D2 -- Yes --> D3{"CreationDate matches cached epoch?"}
        D3 -- Yes --> D4["Retain Existing Process State"]
        D3 -- No --> D5["PID REUSE DETECTED\nFlush Old State -> Init Fresh Process"]
        D2 -- No --> D6{"Discovered before or after start?"}
        D6 -- Before --> D7["Set Baseline initialCpuSec = totalSec"]
        D6 -- After --> D8["Set Baseline initialCpuSec = 0.0s"]
    end

    subgraph Sampling [2. Sampling & Anti-Double-Counting]
        S1["Sample Active Tracked PIDs via GetProcessTimes"] --> S2["Compute Process Delta: totalSec - lastSec"]
        S2 --> S3["Aggregate Leaf Processes ONLY into Tree Delta"]
        S3 --> S4{"Did any tracked PID exit?"}
        S4 -- Yes --> S5["Capture final netCpuSec -> Add to cumulativeExitedCpuSeconds"]
        S5 --> S6["Delete PID from active map (Exactly-Once Accounting)"]
        S4 -- No --> S7["Continue Active Sampling"]
    end
```

### Detailed Safeguard Specifications

1. **PID Creation Identity & Reuse Prevention:**
   - A PID is never identified by its integer ID alone. Its identity is the tuple `(PID, CreationEpochMs)`.
   - If an operating system reassigns a PID during a benchmark session, the tracker detects that `CreationEpochMs !== cachedEpochMs`, flushes the prior PID's net consumed CPU to `cumulativeExitedCpuSeconds`, and treats the new process as a distinct entity.
2. **Mid-Run Child Process Discovery:**
   - The tracker rescans the process tree at $5.0\text{s}$ intervals to discover newly spawned utility, worker, or crashpad processes.
   - If a new child was created *after* benchmark start (`CreationEpochMs > benchmarkStartTimeMs`), its baseline is set to `0.0s` so all CPU energy consumed by that child during the benchmark is captured.
   - If the creation timestamp is ambiguous, the sticky failure latch trips (`INV-04`).
3. **Exited Process Exactly-Once Accounting:**
   - When a tracked process terminates mid-run, its final CPU seconds are captured via Win32 `GetProcessTimes` (or the last valid sample prior to exit).
   - The net consumed seconds ($\text{finalSec} - \text{initialCpuSec}$) are added exactly once to `cumulativeExitedCpuSeconds`.
   - The PID is immediately purged from `lastCpuMap` and `trackedPids`. This guarantees that an exited process is never double-counted in both live and exited accumulators.
4. **Parent/Child Anti-Double-Counting Rule:**
   - In Win32, `GetProcessTimes` on a parent process (e.g. Electron Main) does **NOT** include the CPU cycles of child processes (Renderer, GPU). Each process records only its own thread execution times.
   - Therefore, summing leaf process CPU deltas produces the true tree total without double-counting.
   - To guarantee architectural disjointness, the sum of classified roles must reconcile with the total process tree:
     $$\text{CpuSec}_{\text{Tree}} = \text{CpuSec}_{\text{Renderer}} + \text{CpuSec}_{\text{Main}} + \text{CpuSec}_{\text{GPU}} + \text{CpuSec}_{\text{Utility}} + \text{CpuSec}_{\text{Python}} + \text{CpuSec}_{\text{Exited}}$$

---

## 9. Remaining Unresolved Risks & Mitigations

```
┌────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┐
│                                   REMAINING UNRESOLVED RISKS & MITIGATION MATRIX                                       │
├──────────────────────────┬─────────────────────────────────────────────────┬───────────────────────────────────────────┤
│ Risk Description         │ Technical Impact                                │ Protocol Mitigation Strategy              │
├──────────────────────────┼─────────────────────────────────────────────────┼───────────────────────────────────────────┤
│ Windows Thread Quantum   │ Windows thread scheduling quantum is 15.6 ms.   │ Mandating 60-second measurement window    │
│ Preemption Jitter        │ Short slices suffer random thread preemptions.  │ averages quantum jitter over 3,840 quanta.│
├──────────────────────────┼─────────────────────────────────────────────────┼───────────────────────────────────────────┤
│ Antimalware / Defender   │ Background MsMpEng.exe CPU bursts can consume   │ Preflight Gate 02 aborts if background    │
│ CPU Interference         │ host cores during benchmark replay.             │ CPU > 5.0%; invalidates via INV-07.       │
├──────────────────────────┼─────────────────────────────────────────────────┼───────────────────────────────────────────┤
│ Inaccessible Thermal     │ Core temperatures in °C cannot be read without  │ Mandatory disclosure: thermal causality   │
│ Telemetry in User Mode   │ third-party kernel-mode drivers.                │ is unverified; relies on % Perf Limit.    │
├──────────────────────────┼─────────────────────────────────────────────────┼───────────────────────────────────────────┤
│ Chromium V8 Major GC     │ Major mark-sweep GC cycles introduce transient  │ 60-second window guarantees capture of GC;│
│ Non-Stationarity         │ 30–50 ms pause spikes.                          │ multi-trial averaging (N ≥ 5) stabilizes. │
└──────────────────────────┴─────────────────────────────────────────────────┴───────────────────────────────────────────┘
```

---

## 10. Implementation Readiness Verdict & Certification Boundary Statement

### Implementation Readiness Verdict

The benchmark protocol redesign (BENCH-003I) as amended by this correction audit (**BENCH-003I-A**) is **APPROVED FOR HARNESS IMPLEMENTATION**.

All six identified defects have been resolved:
- Workload counts reconciled to exactly 1,500 events across 60 seconds (DEF-003I-01).
- Statistical outlier discarding authority completely eliminated (DEF-003I-02).
- Statistical sufficiency decoupled from acceptance gating (DEF-003I-03).
- Hardware thermal limitations and causality boundaries explicitly defined (DEF-003I-04).
- Process accounting anti-double-counting safeguards codified (DEF-003I-05).
- Official B05 acceptance criteria locked and preserved inviolate (DEF-003I-06).

---

### Strict Non-Acceptance Certification Boundary

> [!IMPORTANT]
> **Strict Non-Acceptance Certification Boundary:**  
> This document represents a protocol correction and acceptance criteria lock audit only.
> 1. **Zero Benchmark Execution:** No benchmarks have been executed in this turn.
> 2. **Zero Code Modifications:** Production source code remains completely untouched.
> 3. **Acceptance Thresholds Locked:** The official B05 composite CPU acceptance threshold ($\le 20.0\%$ Single-Core Equivalent) and all secondary thresholds remain strictly locked and unchanged.
> 4. **Historical Evidence Untouched:** Historical artifacts (Rev8–Rev11, CPU-004, OPT-01–OPT-05, BENCH-003F/G/H, and BENCH-003I) remain archived in their original states.
> 5. **B06 Footprint Blocked:** B06 Footprint remains strictly blocked until official B05 certification is authorized.
> 6. **Execution Halted:** Execution is complete. Awaiting user review and authorization.
