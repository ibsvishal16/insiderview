# BENCH-003A B05 — CPU Accounting Defect Remediation Report

**Project:** Insiderview Desktop  
**Project Root:** `E:\Insiderview-Desktop`  
**Task:** B05 Production Order Book Benchmark (BENCH-003A)  
**Status:** REMEDIATION IMPLEMENTED & TESTED — PENDING PRODUCTION RERUN AUTHORIZATION  
**B05 Status:** NOT ACCEPTED  
**B06 Status:** STRICTLY BLOCKED  
**Date:** 2026-11-19  

---

## Executive Summary

Pursuant to the audit finding identifying the **Exited-Process CPU Accounting Defect** in B05 telemetry collection, a comprehensive, mathematically consistent remediation has been implemented. 

Previously, `benchmark_b05_production_orderbook.mjs` retained cumulative CPU seconds from exited processes in metadata (`cumulativeExitedCpuSeconds`), but its final gating check evaluated only the final interval snapshot (`snapshots[last].totalCpuPct`). This allowed transient process CPU accumulated and exited earlier in the benchmark to escape the acceptance gate. Furthermore, attempting to add raw processor seconds directly to an instantaneous percentage was dimensionally invalid ($\text{seconds} \neq \text{percent}$).

To remediate this defect without modifying acceptance thresholds or compromising production code isolation:
1. **Approved Metric Specification:** Verified the authoritative specification in [docs/PROFESSIONAL_BENCHMARK_SPECIFICATION.md](file:///E:/Insiderview-Desktop/docs/PROFESSIONAL_BENCHMARK_SPECIFICATION.md#L47), [BENCH_003A_B05_ORDERBOOK_ACCEPTANCE_REPORT.md](file:///E:/Insiderview-Desktop/BENCH_003A_B05_ORDERBOOK_ACCEPTANCE_REPORT.md#L28), and [BENCH_003A_B05_CORRECTIVE_PLAN.md](file:///E:/Insiderview-Desktop/BENCH_003A_B05_CORRECTIVE_PLAN.md#L314). The gate is strictly **Process Tree Total CPU Utilization $\le 20.0\%$**.
2. **Dimensionally Sound Accounting Model:** Defined the continuous **Whole-Run Effective CPU Utilization** as the total net processor energy (in processor seconds) divided by elapsed wall-clock seconds. The evaluated gating metric is defined as:
   $$\text{Evaluated CPU \%} = \max(\text{peakSampledCpuPct}, \text{wholeRunEffectiveCpuPct})$$
   This guarantees that neither transient interval spikes nor exited processes escape evaluation.
3. **Shared Production Module Extraction:** Extracted all process discovery, lifecycle management, CPU/RAM delta computation, and fail-closed gate evaluation into a dedicated, reusable module: [scripts/process_tree_telemetry.mjs](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs).
4. **Integration with Production Runner:** Updated [scripts/benchmark_b05_production_orderbook.mjs](file:///E:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs) to import and execute `ProcessTreeTracker`, removing redundant, duplicated code.
5. **Comprehensive Automated Verification:** Updated [scripts/test_process_tree_discovery.mjs](file:///E:/Insiderview-Desktop/scripts/test_process_tree_discovery.mjs) with **10 exhaustive tests** importing directly from the shared production module. All 10 tests passed (10/10). All 12 OrderBookPanel Vitest tests and 7 Pytest engine tests passed with zero regressions.

---

## 1. Inspecting the Approved CPU Metric

Before altering the implementation, the approved benchmark specifications were audited:

| Document | Source Location | Defined Metric & Threshold |
| :--- | :--- | :--- |
| `docs/PROFESSIONAL_BENCHMARK_SPECIFICATION.md` | Line 47, 125, 143 | Total CPU: $\le 20.0\%$ |
| `BENCH_003A_B05_ORDERBOOK_ACCEPTANCE_REPORT.md` | Line 28, 203, 220, 296 | Process Tree Total CPU $\le 20.0\%$ |
| `BENCH_003A_B05_CORRECTIVE_PLAN.md` (Revision 6) | Section WS-7, Line 314–344 | Peak Working Set RAM $\le 1100\text{ MB}$, Total CPU $\le 20.0\%$ |

**Metric Determination:**
- **Metric Name:** Process Tree Total CPU Utilization
- **Acceptance Threshold:** $\le 20.0\%$ (aggregate across all processes in the Electron application tree, unnormalized by core count).
- **Core Count Normalization:** Host has $N_{\text{logicalCores}} = 8$ (or host detected). Normalized host CPU is reported as informational telemetry ($\text{CPU}_{\text{norm}} = \text{CPU}_{\text{tree}} / N$).
- **Defect Resolution:** The gate now evaluates $\max(\text{peakSampledCpuPct}, \text{wholeRunEffectiveCpuPct}) \le 20.0\%$.

---

## 2. Mathematical CPU Accounting & Exit Formulation

### 2.1 Per-Process Interval CPU Rate
For live process $p$ at sampling interval $k$ at timestamp $t_k$:
$$\Delta t_k = t_k - t_{k-1} \quad (\text{seconds})$$
$$\Delta \text{CPUSec}_{p,k} = \max(0, \text{totalSec}_{p,k} - \text{totalSec}_{p,k-1})$$
$$\text{cpuPct}_{p,k} = \begin{cases} \left(\frac{\Delta \text{CPUSec}_{p,k}}{\Delta t_k}\right) \times 100 & \text{if } \Delta t_k > 0.05\text{ s} \\ 0 & \text{otherwise} \end{cases}$$

### 2.2 Aggregate Process Tree Interval CPU Rate
$$\text{currentTreeCpuPct}_k = \sum_{p \in \text{Live}_k} \text{cpuPct}_{p,k}$$
$$\text{peakSampledCpuPct} = \max_{k} (\text{currentTreeCpuPct}_k)$$

### 2.3 Process Exit Accounting & Net Processor Seconds
To prevent counting processor seconds accumulated *prior* to discovery or baseline initialization:
$$\Delta \text{CPUSec}_p^{\text{net}} = \max(0, \text{totalSec}_p^{\text{final}} - \text{initialCpuSec}_p)$$

When process $p$ is observed to have exited at interval $k$ ($p \in \text{Live}_{k-1} \setminus \text{Live}_k$):
1. Net consumed seconds are added to cumulative exited seconds:
   $$\text{cumulativeExitedCpuSeconds} \mathrel{+}= \Delta \text{CPUSec}_p^{\text{net}}$$
2. Process $p$ is deleted from `lastCpuMap` and `trackedPids`.
3. Process $p$ does not contribute to interval deltas in interval $k$ or subsequent intervals.

### 2.4 Whole-Run Effective CPU Utilization
At total benchmark elapsed time $t_{\text{elapsed}}$:
$$\text{liveConsumedCpuSeconds} = \sum_{p \in \text{Live}_{\text{final}}} \max(0, \text{totalSec}_{p,\text{final}} - \text{initialCpuSec}_p)$$
$$\text{totalBenchmarkCpuSeconds} = \text{liveConsumedCpuSeconds} + \text{cumulativeExitedCpuSeconds}$$
$$\text{wholeRunEffectiveCpuPct} = \left(\frac{\text{totalBenchmarkCpuSeconds}}{t_{\text{elapsed}}}\right) \times 100$$

### 2.5 Zero Double-Counting Proof
- **Live Processes:** Only contribute to `liveConsumedCpuSeconds` via $( \text{totalSec} - \text{initialCpuSec} )$. They are not in `cumulativeExitedCpuSeconds`.
- **Exited Processes:** Are permanently removed from `lastCpuMap` upon exit. Their net consumed seconds are added **exactly once** to `cumulativeExitedCpuSeconds`. They never appear in `liveConsumedCpuSeconds` after exit.
- **Dimensional Verification:**
  - $\text{totalBenchmarkCpuSeconds}$ has dimension $[T]$ (seconds).
  - $t_{\text{elapsed}}$ has dimension $[T]$ (seconds).
  - Ratio is dimensionless: $\frac{[T]}{[T]} \times 100 = [\%]$.
  - No raw seconds are added directly to interval rates.

### 2.6 Fail-Closed Gating Metric
$$\text{Evaluated CPU \%} = \max(\text{peakSampledCpuPct}, \text{wholeRunEffectiveCpuPct})$$
- If `!isProcessTreeValid` (discovery failure, stdout contamination, or $< 2$ PIDs discovered):
  $$\text{Gate Value} = \text{null}, \quad \text{Gate Status} = \text{FAIL\_INCOMPLETE\_DISCOVERY}, \quad \text{Verdict} = \text{FAIL\_PROCESS\_DISCOVERY\_INCOMPLETE}$$
- If `isProcessTreeValid`:
  $$\text{Gate Status} = \begin{cases} \text{PASS} & \text{if Evaluated CPU \%} \le 20.0\% \\ \text{FAIL} & \text{otherwise} \end{cases}$$

---

## 3. Code Modifications & Source References

### 3.1 Shared Production Module
- **File:** [scripts/process_tree_telemetry.mjs](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs)
- **Exports:**
  - `ProcessTreeTracker`: Complete state tracker and gate evaluator ([lines 97–448](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs#L97-L448)).
  - `classifyProcessRole(name, commandLine)`: Architectural role classification ([lines 28–38](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs#L28-L38)).
  - `buildProcessDiscoveryScript(rootPid)`: Generates PowerShell script with `[void]` casts to prevent stdout corruption ([lines 65–92](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs#L65-L92)).
  - `executePowerShell(psScript)`: Child process runner for PowerShell scripts ([lines 46–57](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs#L46-L57)).

### 3.2 Production Runner Integration
- **File:** [scripts/benchmark_b05_production_orderbook.mjs](file:///E:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs)
- **Changes:**
  - Imported `ProcessTreeTracker` and `classifyProcessRole` ([line 22](file:///E:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs#L22)).
  - Replaced duplicate inline state and functions with `const processTracker = new ProcessTreeTracker(NUM_LOGICAL_CORES);` ([lines 110–112](file:///E:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs#L110-L112)).
  - Registered Electron Main PID via `processTracker.trackedPids.add(mainPid)` ([line 138](file:///E:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs#L138)).
  - Sampling loop calls `await processTracker.discover(mainPid)` and `await processTracker.sample()` ([lines 466–468](file:///E:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs#L466-L468)).
  - Resource gates evaluated via `processTracker.evaluateGates(...)` ([lines 836–844](file:///E:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs#L836-L844)).
  - Telemetry outputs populated from `processTracker.snapshots`, `cpuSummary`, and `gateEval` ([lines 949–1005](file:///E:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs#L949-L1005)).

---

## 4. Test Verification Suite Results

Automated tests in [scripts/test_process_tree_discovery.mjs](file:///E:/Insiderview-Desktop/scripts/test_process_tree_discovery.mjs) were executed against the shared production module:

```
================================================================
 B05 PROCESS DISCOVERY & RESOURCE TELEMETRY VALIDATION SUITE
================================================================

TEST 1: Active process CPU accounting (deltas across multiple ticks)... PASS
TEST 2: Process exit during a sampling interval... PASS
TEST 3: Exited CPU contribution to the approved whole-run metric... PASS
TEST 4: Proof of zero double-counting after process exit... PASS
TEST 5: PID reuse resets baselines... PASS
TEST 6: Newly discovered process baseline initialization... PASS
TEST 7: Incomplete snapshot invalidation (fail-closed behavior)... PASS
TEST 8: Zero-duration / invalid sampling interval handling... PASS
TEST 9: CPU gate boundary testing (<= 20.0% passes, 20.01% fails)... PASS
TEST 10: Direct execution of production functions against live OS (PowerShell stdout integrity)... PASS

================================================================
 SUMMARY: 10 Passed, 0 Failed
================================================================
```

### 4.1 Summary of the 10 Test Cases

| Test # | Test Name | Focus & Verification | Result |
| :---: | :--- | :--- | :---: |
| 1 | Active Process CPU Accounting | Verifies accurate interval delta % across multiple ticks: PID 1001 (40.0%), PID 1002 (20.0%), aggregate tree (60.0%). | PASS |
| 2 | Process Exit During Interval | Verifies PID 2002 removal from `trackedPids` and `lastCpuMap`, with net consumed seconds (6.5s) moved to `cumulativeExitedCpuSeconds`. | PASS |
| 3 | Exited CPU in Whole-Run Metric | Verifies whole-run effective continuous rate $(12.0\text{s} / 60.0\text{s}) \times 100 = 20.0\%$, including exited CPU. | PASS |
| 4 | Proof of Zero Double-Counting | Advances 2 subsequent ticks after process exit; verifies `cumulativeExitedCpuSeconds` does not increment and total CPU seconds equal exactly $11\text{s} + 4\text{s} = 15\text{s}$. | PASS |
| 5 | PID Reuse Baseline Reset | Detects changed `Win32_Process.CreationDate` on recycled PID; verifies previous CPU map is deleted and baseline reset. | PASS |
| 6 | Mid-Run Discovery Baseline | Verifies processes discovered mid-run initialize `initialCpuSec`, preventing pre-existing external CPU from being attributed to the run. | PASS |
| 7 | Fail-Closed Invalidation | Verifies `discoveryHealthy = false` or $< 2$ PIDs forces `null` metric values and `FAIL_INCOMPLETE_DISCOVERY` gate statuses. | PASS |
| 8 | Edge-Case Interval Handling | Tests interval durations $\le 0.05\text{s}$ and $t_{\text{elapsed}} = 0$; verifies no division by zero, no `NaN`, no `Infinity`. | PASS |
| 9 | Boundary & Max Evaluation | Evaluates boundary: $20.00\%$ passes, $20.01\%$ fails; low interval ($10\%$) with high whole-run ($21\%$) fails. | PASS |
| 10 | Live Host PowerShell Execution | Directly executes production functions against live host OS; verifies `[void]` casts suppress booleans and stdout is strictly valid JSON. | PASS |

### 4.2 Regression Test Execution
- **OrderBookPanel Unit/Component Suite:** [src/test/OrderBookPanel.test.tsx](file:///E:/Insiderview-Desktop/src/test/OrderBookPanel.test.tsx)
  - `npx vitest run src/test/OrderBookPanel.test.tsx`
  - **Result:** **12 passed (12/12)** in 204ms.
- **OrderBookEngine Pytest Suite:** `backend/tests/test_b05_production_orderbook_engine.py`
  - `backend\.venv\Scripts\pytest.exe backend/tests/test_b05_production_orderbook_engine.py`
  - **Result:** **7 passed (7/7)** in 0.36s.

---

## 5. Status Classifications & Operational Boundaries

In strict compliance with independent audit directives:
1. **Full Production B05 Benchmark Rerun:** **UNAUTHORIZED & NOT EXECUTED.** No live Electron 60-second production stream was triggered during this remediation.
2. **Historical Telemetry:** Preserved without modification in `docs/b05_orderbook_production_telemetry.json` and `docs/b05_orderbook_production_telemetry_reverified.json`.
3. **Acceptance Status:**
   - **Task B05:** **NOT ACCEPTED** (Pending independent review and authorized rerun).
   - **Task B06:** **STRICTLY BLOCKED.**

---

## 6. Next Recommended Action

With the process discovery and CPU accounting defects resolved, modularized, and validated with 10 unit tests, the codebase is ready for **Independent Audit Review** and subsequent authorization to execute the reverification production run of `scripts/benchmark_b05_production_orderbook.mjs`.
