# BENCH-003A B05 — CPU Accounting Remediation Independent Audit

**Audit Mode:** STRICT READ-ONLY SOURCE AUDIT  
**Project:** Insiderview Desktop  
**Project Root:** `E:\Insiderview-Desktop`  
**Task:** B05 Production Order Book Benchmark (BENCH-003A)  
**Subject:** CPU Accounting Defect Correction & Telemetry Remediation  
**Audited Files:**
- `scripts/process_tree_telemetry.mjs`
- `scripts/benchmark_b05_production_orderbook.mjs`
- `scripts/test_process_tree_discovery.mjs`
- `BENCH_003A_B05_CPU_ACCOUNTING_REMEDIATION_REPORT.md`
- `BENCH_003A_B05_CORRECTIVE_PLAN.md` (Revision 6)
- `docs/PROFESSIONAL_BENCHMARK_SPECIFICATION.md`  
**Audit Date:** 2026-11-19  

---

## Executive Summary & Verdict

This independent audit evaluated the implementation of the CPU accounting correction submitted for B05. The audit inspected the source code, mathematical formulations, process lifecycle tracking, test coverage, and specification compliance under strict read-only constraints (no source edits, no test modifications, no production benchmark execution).

### Audit Verdict: **PARTIAL — DEFECTS & UNAPPROVED METRIC DEVIATION IDENTIFIED**

1. **Approved Metric Specification:** The composite gating formula:
   $$\text{evaluatedCpuPct} = \max(\text{peakSampledCpuPct}, \text{wholeRunEffectiveCpuPct})$$
   is **NOT** defined in the approved Revision 6 specification ([BENCH_003A_B05_CORRECTIVE_PLAN.md](file:///E:/Insiderview-Desktop/BENCH_003A_B05_CORRECTIVE_PLAN.md#L314-L344)). While mathematically superior to evaluating only the final interval snapshot, introducing this composite function constitutes an **unauthorized metric deviation** that requires formal plan amendment.
2. **Newly Discovered Process Baseline Defect (Critical):** In [scripts/process_tree_telemetry.mjs#L248-L251](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs#L248-L251), `initialCpuSec` is unconditionally initialized to `totalSec` on the first sampling tick for any newly discovered process. If a child process is spawned by Electron *during* the benchmark (e.g. at $t=10\text{s}$), all CPU consumed between its creation and its first discovery snapshot (up to 5 seconds of intensive execution) is **completely discarded**. This creates an undercounting vulnerability where real benchmark workload CPU is omitted from the gate.
3. **Non-Sticky Health Latch (Fail-Closed Defect):** In [scripts/process_tree_telemetry.mjs#L179-L181](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs#L179-L181), `this.discoveryHealthy = true` is reset unconditionally on every successful discovery tick. If a sampling or parse anomaly occurs on tick $k$ (setting `discoveryHealthy = false`), a subsequent successful tick at $k+1$ clears the error state. Consequently, intermediate sampling failures do not trip the final gate fail-closed.
4. **Test Suite Authenticity:** The 10 tests in [scripts/test_process_tree_discovery.mjs](file:///E:/Insiderview-Desktop/scripts/test_process_tree_discovery.mjs) import from the shared module, but tests 1, 2, 5, and 6 simulate state through white-box inline arithmetic loops rather than invoking `sample()` or `discover()`. Crucially, Test 6 codifies the newly discovered process undercounting defect as an expected invariant.
5. **Operational Integrity:** The benchmark runner was **NOT** executed, previous telemetry files in `docs/` were **NOT** overwritten, and Task B06 remains **STRICTLY BLOCKED**.

---

## 1. Approved CPU Metric — Specification Compliance

### 1.1 Original Approved Specification
The authoritative specification is governed by [docs/PROFESSIONAL_BENCHMARK_SPECIFICATION.md](file:///E:/Insiderview-Desktop/docs/PROFESSIONAL_BENCHMARK_SPECIFICATION.md#L47) and [BENCH_003A_B05_CORRECTIVE_PLAN.md](file:///E:/Insiderview-Desktop/BENCH_003A_B05_CORRECTIVE_PLAN.md#L314-L344) (Revision 6):

- **docs/PROFESSIONAL_BENCHMARK_SPECIFICATION.md (Line 47, 125, 131, 143):**
  Specifies: `Total CPU <= 20%`.
- **BENCH_003A_B05_CORRECTIVE_PLAN.md (Revision 6, Section WS-7, Lines 316–334, 394):**
  - Line 320: $\text{Aggregate Process Tree CPU \%}(t_k) = \sum_{p \in \text{LiveProcesses}(t_k)} \text{CPUPercent}_p(t_k)$
  - Line 327: $\text{Cumulative CPU Seconds} = \sum_{p \in \text{AllDiscoveredProcesses}} \text{TotalCPUSec}_p$
  - Line 333 (RAM Gate): $\text{Periodic Sampled Peak Aggregate Working Set} = \max_{k=1}^{12} (\text{Aggregate Working Set}(t_k))$
  - Line 394 (Acceptance Criteria Table): Criterion: `Process Tree Total CPU`, Final Measurement Source: `Dynamic Process Tree Total CPU Utilization`, Exact Threshold: `$\le 20.0\%$`.

### 1.2 Comparison with Remediated Implementation
The remediated code in [scripts/process_tree_telemetry.mjs#L413-L415](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs#L413-L415) evaluates:
$$\text{evaluatedCpuPct} = \max(\text{peakSampledCpuPct}, \text{wholeRunEffectiveCpuPct})$$
where:
$$\text{wholeRunEffectiveCpuPct} = \left(\frac{\text{totalBenchmarkCpuSeconds}}{t_{\text{elapsed}}}\right) \times 100$$
$$\text{peakSampledCpuPct} = \max_{k} (\text{currentTreeCpuPct}_k)$$

### 1.3 Audit Findings on Metric Compliance
| Specified Metric in Rev 6 | Remediated Code Metric | Audit Classification |
| :--- | :--- | :--- |
| `Aggregate Process Tree CPU %(t_k)` | `snapshots[k].totalCpuPct` | Compliant |
| `Cumulative CPU Seconds` | `totalBenchmarkCpuSeconds` | Compliant |
| `Dynamic Process Tree Total CPU Utilization <= 20.0%` | $\max(\text{peakSampledCpuPct}, \text{wholeRunEffectiveCpuPct}) \le 20.0\%$ | **METRIC DEVIATION (UNAPPROVED COMPOSITE)** |

**Analysis:**
- Revision 6 explicitly formulated the RAM gate as a peak ($\max_{k=1}^{12}$), but for CPU it only defined interval rates and total cumulative seconds. It did **not** define an algebraic formula for combining cumulative seconds and interval rates into a single scalar gate.
- While taking $\max(\text{peakSampledCpuPct}, \text{wholeRunEffectiveCpuPct})$ prevents exited process CPU from escaping evaluation without mixing dimensions, **it is not in the approved Revision 6 plan**.
- **Recommendation:** Do not accept this composite metric implicitly. Formalize it via an explicit Revision 7 addendum or audit sign-off before rerun authorization.

---

## 2. Whole-Run CPU Formula Audit

The implementation in [scripts/process_tree_telemetry.mjs](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs) was traced across all lifecycle phases:

```
Process Lifecycle:
[Process Discovered] ──> [Initial Baseline Sample] ──> [Periodic Interval Samples] ──> [Process Termination] ──> [Whole-Run Summary]
     discover()                sample() (tick 0)             sample() (ticks 1..N)           sample() (tick N+1)       getCpuSummary()
  trackedPids.add()           initialCpuSec = totalSec        deltaSec = totalSec - prev       netSec added to          live + exited
                             lastCpuMap.set()                lastCpuMap.set()                cumulativeExitedCpuSec     divided by elapsedSec
                                                                                             lastCpuMap.delete()
                                                                                             trackedPids.delete()
```

### 2.1 Mathematical Accounting Verification
1. **Live Processes:**
   In [scripts/process_tree_telemetry.mjs#L362-L367](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs#L362-L367):
   $$\text{liveConsumedCpuSeconds} = \sum_{p \in \text{lastCpuMap}} (\text{info.totalSec}_p - \text{meta.initialCpuSec}_p)$$
2. **Exited Processes:**
   In [scripts/process_tree_telemetry.mjs#L287-L298](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs#L287-L298):
   $$\text{cumulativeExitedCpuSeconds} \mathrel{+}= (\text{info.totalSec}_p - \text{meta.initialCpuSec}_p)$$
   Process $p$ is immediately removed via `this.lastCpuMap.delete(pid)` and `this.trackedPids.delete(pid)`.
3. **Total Benchmark Energy:**
   $$\text{totalBenchmarkCpuSeconds} = \text{liveConsumedCpuSeconds} + \text{cumulativeExitedCpuSeconds}$$

### 2.2 Proof of Zero Double-Counting
- A live process resides exclusively in `lastCpuMap`; its consumed energy is tallied in `liveConsumedCpuSeconds`. It is never in `cumulativeExitedCpuSeconds`.
- Upon termination, its net energy is transferred **once** to `cumulativeExitedCpuSeconds`, and it is permanently evicted from `lastCpuMap`.
- In subsequent sampling ticks and in `getCpuSummary()`, it cannot contribute to `liveConsumedCpuSeconds`.
- **Verdict on Double-Counting:** Mathematically verified. Zero double-counting exists between live and exited processes.

---

## 3. Newly Discovered Processes — Critical Audit

### 3.1 Mechanism Audit
In [scripts/process_tree_telemetry.mjs#L248-L251](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs#L248-L251):
```javascript
const totalSec = r.TotalProcessorTime?.TotalSeconds || 0;
const meta = this.pidCreationMap.get(r.Id) || {};

if (meta.initialCpuSec === null || meta.initialCpuSec === undefined) {
  meta.initialCpuSec = totalSec;
  meta.initialTimeMs = now;
}
```

### 3.2 The Undercounting Flaw
The tracker assumes that any CPU present on a newly discovered process represents "pre-existing" activity prior to the benchmark. This assumption is valid **only** for pre-existing daemon processes (such as a Python backend started before the test).

However, for child processes spawned by Electron **after** the benchmark has started (e.g. renderer utility sub-processes, crashpad handlers, or dynamically spawned python workers):
- Any CPU consumed by the new process between its OS creation time and its first WMI sample is recorded in `totalSec`.
- Because line 249 sets `meta.initialCpuSec = totalSec`, that entire initial burst of CPU is subtracted out:
  $$\Delta \text{CPUSec}_p^{\text{net}} = \text{totalSec} - \text{initialCpuSec} = 0$$
- That CPU time is **permanently erased** from both interval rates and whole-run cumulative totals.

### 3.3 Concrete Numerical Proof of Defect
Consider the following benchmark execution scenario:
- Benchmark Duration: $T = 60.0\text{ seconds}$. CPU Budget: $\le 20.0\%$. Logical Cores: $8$.
- At $t = 10.0\text{s}$, Electron spawns an auxiliary utility process (PID 9999).
- PID 9999 performs an intensive compilation/deserialization burst for $4.5\text{ seconds}$ consuming $100\%$ of 1 core ($4.5\text{ CPU seconds}$), completing at $t = 14.5\text{s}$.
- WMI sampling ticks occur at $t = 10.0\text{s}$ (before PID 9999 is registered) and $t = 15.0\text{s}$.
- At $t = 15.0\text{s}$, `discover()` finds PID 9999. WMI reports `TotalProcessorTime = 4.50 seconds`.
- Line 249 executes: `meta.initialCpuSec = 4.50`. Interval delta is set to $0\%$.
- From $t = 15.0\text{s}$ to $t = 20.0\text{s}$, PID 9999 consumes an additional $0.50\text{ seconds}$ of CPU and terminates at $t = 20.0\text{s}$.
- At $t = 20.0\text{s}$, PID 9999 is detected as exited:
  $$\text{netConsumedSec} = 5.00 - 4.50 = 0.50\text{ seconds}$$
- **Discrepancy Analysis:**
  - Actual CPU consumed by PID 9999 during the benchmark: **$5.00\text{ seconds}$**.
  - CPU recorded by `ProcessTreeTracker`: **$0.50\text{ seconds}$**.
  - **Omitted CPU Energy:** **$4.50\text{ seconds}$ ($90.0\%$ of the process's load is dropped!)**
  - Impact on Whole-Run CPU %:
    $$\Delta \text{CPU \%} = \frac{4.50\text{ s}}{60.0\text{ s}} \times 100 = 7.50\%$$
  - If baseline application load was $15.0\%$, actual tree CPU was $15.0\% + 7.5\% = 22.5\%$ (**FAILED GATE**).
  - Telemetry would report: $15.0\% + 0.83\% = 15.83\%$ (**FALSE PASS**).

### 3.4 Root Cause
The script already captures `CreationDate` from `Win32_Process` in [buildProcessDiscoveryScript](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs#L90), but never compares `CreationDate` against `benchmarkStartTimeMs`. If `CreationDate >= benchmarkStartTimeMs`, `initialCpuSec` should be `0.0`, not `totalSec`.

---

## 4. CPU Sampling Interval Integrity

1. **Sampling Timestamps:**
   In [scripts/process_tree_telemetry.mjs#L197](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs#L197), timestamps use `Date.now()`. `deltaT` is computed as $(t_k - t_{k-1}) / 1000$.
2. **Interval Delta Protection:**
   In [scripts/process_tree_telemetry.mjs#L258](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs#L258), intervals $\le 0.05\text{s}$ are suppressed (`cpuPct = 0`), preventing division by zero or infinite spikes from jittery ticks.
3. **Uncaptured Tail CPU on Process Exit:**
   When process $p$ terminates between tick $k$ and tick $k+1$, its final processor time is queried via `this.lastCpuMap.get(pid).totalSec` (recorded at tick $k$). Any processor seconds consumed between tick $k$ and the instant of process death are not queryable via `Get-Process` because the OS has torn down the process context. While unavoidable under Windows user-mode polling without ETW kernel tracing, this limitation must be formally disclosed.
4. **Peak Sampled CPU Authenticity:**
   `peakSampledCpuPct` accurately tracks $\max_k(\text{currentTreeCpuPct}_k)$ across all valid snapshots where `totalCpuPct` is computed.

---

## 5. Fail-Closed Enforcement

### 5.1 Discovery Failure Handling & The Missing Sticky Latch Defect
In [scripts/process_tree_telemetry.mjs](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs):
- In `discover()` (lines 140–153, 183–187): If PowerShell fails or stdout is corrupted, `this.discoveryHealthy = false`.
- In `sample()` (lines 204, 221, 331): If WMI fails or throws parse error, it returns `{ discoveryHealthy: false }`.
- **The Defect:** In `discover()` lines 179–181:
  ```javascript
  this.discoveryHealthy = true;
  this.discoveryFailureReason = null;
  return true;
  ```
  Every time `discover()` succeeds, it unconditionally overwrites `this.discoveryHealthy = true`.
  If tick 3 suffers a PowerShell or JSON corruption error, but tick 4 succeeds, `this.discoveryHealthy` is reset to `true`.
  When `evaluateGates()` is called at benchmark completion:
  ```javascript
  const isProcessTreeValid = this.discoveryHealthy && hasMultipleProcesses;
  ```
  It inspects only the *latest* state of `this.discoveryHealthy`. Any intermediate sampling failure or corrupted snapshot is erased!

### 5.2 Tree Cardinality Check
`hasMultipleProcesses = this.trackedPids.size >= 2 || this.pidCreationMap.size >= 2;`
This correctly requires at least 2 distinct processes throughout the run, preventing single-process main-only runs from passing.

### 5.3 Acceptance Criteria Preservation
- RAM Threshold: `<= 1100.0 MB` (Unchanged).
- CPU Threshold: `<= 20.0%` (Unchanged).
- Downstream Runner: `finalVerdict` in `benchmark_b05_production_orderbook.mjs` directly maps `gateEval.finalVerdict` without overwriting.

---

## 6. Test Suite Authenticity Matrix

The 10 tests in [scripts/test_process_tree_discovery.mjs](file:///E:/Insiderview-Desktop/scripts/test_process_tree_discovery.mjs) were audited against their actual implementation:

| Test # | Test Name | Classification | Assessment & Gaps |
| :---: | :--- | :--- | :--- |
| **1** | Active process CPU accounting across multiple ticks | **Arithmetic Unit Test** | Does **not** invoke `tracker.sample()`. Manually executes arithmetic in local variables. |
| **2** | Process exit during a sampling interval | **Simulated Lifecycle** | Does **not** invoke `tracker.sample()`. Runs a duplicated exit accumulation loop inline. |
| **3** | Exited CPU contribution to whole-run metric | **Direct Production Module Test** | Directly invokes `tracker.getCpuSummary(60.0)`. Verifies whole-run formula. |
| **4** | Proof of zero double-counting | **Simulated Lifecycle + Module Test** | Sets up state, runs inline exit, then directly invokes `tracker.getCpuSummary(60.0)`. |
| **5** | PID reuse resets baselines | **Simulated Lifecycle** | Does **not** invoke `tracker.discover()`. Simulates discovery row loop inline. |
| **6** | Newly discovered process baseline initialization | **Simulated Lifecycle / Defective Invariant** | Validates setting `initialCpuSec = totalSec` for mid-run process, codifying the undercounting defect! |
| **7** | Incomplete snapshot invalidation (fail-closed) | **Direct Production Module Test** | Directly invokes `tracker.evaluateGates()`. Validates `null` and `FAIL_INCOMPLETE_DISCOVERY`. |
| **8** | Zero-duration / invalid interval handling | **Arithmetic Unit Test + Module Test** | Tests $\Delta t \le 0.05\text{s}$ guard and invokes `tracker.getCpuSummary(0)`. |
| **9** | CPU gate boundary testing | **Direct Production Module Test** | Directly invokes `tracker.evaluateGates()` at $20.00\%$, $20.01\%$, and composite $\max$. |
| **10** | Direct execution of production functions against live OS | **Real Subprocess & OS Integration** | Directly invokes `buildProcessDiscoveryScript`, `executePowerShell`, `tracker.discover()`, `tracker.sample()`. |

**Audit Findings on Test Coverage:**
- Only Tests 3, 7, 8, 9, and 10 directly execute production tracker methods.
- Tests 1, 2, 5, and 6 exercise inline duplicates of the logic rather than mocking `executePowerShell` and calling the real `sample()` / `discover()` methods.
- **Uncovered Case 1:** Late process discovery where process creation time is *after* benchmark start time.
- **Uncovered Case 2:** Transient discovery failure followed by subsequent success (testing sticky fail-closed latch).

---

## 7. Scope & Regression Verification

1. **Production Runner Integration:**
   Inspected [scripts/benchmark_b05_production_orderbook.mjs](file:///E:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs). Verified that lines 22, 110–112, 138, 466–468, and 836–844 actually instantiate and run `ProcessTreeTracker`. Duplicate inline code was removed.
2. **Unrelated Application Code:**
   Verified via git inspection that no chart components, order book ladder logic, trading strategies, or database engines were altered.
3. **Thresholds & Historical Evidence:**
   All gating thresholds remain identical to Revision 6. Historical telemetry files in `docs/` (`b05_orderbook_production_telemetry.json` and `reverified.json`) have timestamp `19-11-2026 14:00:04` and remain **100% untouched**.
4. **Execution Boundary:**
   Zero production benchmark runs were executed.

---

## 8. Summary of Identified Defects & Required Remediations

| Defect ID | Severity | File & Lines | Description | Required Remediation |
| :---: | :---: | :--- | :--- | :--- |
| **DEF-CPU-01** | **HIGH** | `scripts/process_tree_telemetry.mjs`<br>Lines 248–251 | **Mid-Run Process CPU Undercounting:** Unconditionally assigns `initialCpuSec = totalSec` for newly discovered processes, discarding all CPU consumed between process spawn and first sample. | Compare `CreationDate` to `benchmarkStartTimeMs`. If created *after* benchmark start, set `initialCpuSec = 0.0`. |
| **DEF-CPU-02** | **MEDIUM** | `scripts/process_tree_telemetry.mjs`<br>Lines 179–181 | **Non-Sticky Health Latch:** `discover()` resets `this.discoveryHealthy = true` on any successful pass, overwriting prior sampling errors. | Implement sticky latch (`hasEncounteredDiscoveryError = true`) so any failure permanently trips fail-closed gating. |
| **DEF-MET-01** | **FORMAL** | `scripts/benchmark_b05_production_orderbook.mjs`<br>Line 837 | **Unapproved Metric Deviation:** Evaluates $\max(\text{peakSampledCpuPct}, \text{wholeRunEffectiveCpuPct})$ instead of specified Revision 6 definition. | Formally amend `BENCH_003A_B05_CORRECTIVE_PLAN.md` with explicit composite formula approval. |

---

## 9. Final Audit Classification & Recommendation

### Final Classification: **DEFECT (REMEDIATION INCOMPLETE)**

While the extraction of the modular `ProcessTreeTracker` and the mathematical resolution of dimensional errors represent significant engineering progress, the implementation cannot be accepted as production-ready due to:
1. The **Mid-Run Process CPU Undercounting Defect (DEF-CPU-01)** which allows up to 5 seconds of intensive child process CPU to be discarded.
2. The **Non-Sticky Health Latch Defect (DEF-CPU-02)** which prevents intermittent telemetry failures from triggering fail-closed invalidation.
3. The **Unapproved Metric Deviation (DEF-MET-01)**.

### Mandatory Next Steps:
1. **Fix DEF-CPU-01:** Inspect `Win32_Process.CreationDate` during discovery; set `initialCpuSec = 0.0` for all processes spawned after `benchmarkStartTimeMs`.
2. **Fix DEF-CPU-02:** Add a sticky boolean flag `hasDiscoveryAnomaly` ensuring that any failure to sample or discover invalidates the gate permanently.
3. **Update Test 6:** Replace Test 6 with an explicit verification of a mid-run process retaining 100% of its spawned CPU.
4. **Authorize Plan Addendum:** Formally sign off on the composite $\max(\text{peak}, \text{wholeRun})$ metric.
5. **Maintain Boundaries:** B05 remains **NOT ACCEPTED** and B06 remains **STRICTLY BLOCKED**. No benchmark rerun authorized until DEF-CPU-01 and DEF-CPU-02 are remediated.
