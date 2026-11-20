# BENCH-003A B05 — Independent Source-Level Remediation Audit Report

**Project:** Insiderview Desktop  
**Task:** BENCH-003A / B05 Production Order Book Benchmark  
**Phase:** Independent Source-Level Remediation Audit  
**Audit Mode:** **STRICT READ-ONLY SOURCE AUDIT (NO CODE EDITS, NO TEST RUNS, NO TELEMETRY REGENERATION)**  
**Executive Verdict:** **REMEDIATION PARTIALLY VALIDATED — CRITICAL DEFECT IDENTIFIED IN EXITED PROCESS CPU ACCOUNTING**  
**Task B05 Status:** **NOT ACCEPTED**  
**Task B06 Status:** **STRICTLY BLOCKED**

---

## 1. Executive Verdict

An independent source-level code audit of the remediated process discovery and telemetry sampling implementation in [scripts/benchmark_b05_production_orderbook.mjs](file:///E:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs) and its companion test suite [scripts/test_process_tree_discovery.mjs](file:///E:/Insiderview-Desktop/scripts/test_process_tree_discovery.mjs) has been completed.

### Summary of Findings:
1. **PowerShell Pipeline Output & JSON Integrity (Audit 1):** **`VERIFIED`**. All queue/set mutations in `discoverProcessTree` are cast to `[void]`, preventing stdout pollution. JSON validation verifies delimiters before parsing, and silent error suppression has been eliminated.
2. **Recursive Windows Process Discovery (Audit 2):** **`VERIFIED`**. Recursive BFS traversal via `Win32_Process.ParentProcessId` correctly identifies child processes, with secondary pattern matching for Python sidecars. PID deduplication and reuse detection via `CreationDate` are implemented in production code.
3. **RAM Accounting & Aggregation (Audit 4):** **`VERIFIED`**. Queries `WorkingSet64` across all discovered live PIDs, aggregates total working set in MB, and computes the peak across complete snapshots.
4. **Fail-Closed Gate Enforcement (Audit 5):** **`VERIFIED`**. If discovery fails or captures an incomplete tree ($< 2$ processes), RAM and CPU values are forced to `null`, gates are set to `pass: false` with `status: 'FAIL_INCOMPLETE_DISCOVERY'`, and the benchmark terminates with `FAIL_PROCESS_DISCOVERY_INCOMPLETE`.
5. **CPU Accounting & Exited Process Retention (Audit 3):** **`DEFECT`**. While `cumulativeExitedCpuSeconds` is collected when a process exits, **it is never factored into `finalTreeCpuPct` or `currentTreeCpuPct`**. The CPU gating criterion evaluates only the instantaneous CPU % of processes live during the final 5-second interval ($t = 60\text{s}$). If a heavy process runs for 50 seconds and exits before the final sample, its CPU usage is completely omitted from the gated result.
6. **Test Suite Authenticity (Audit 6):** **`PARTIAL`**. The test suite `scripts/test_process_tree_discovery.mjs` executes real subprocesses and WMI queries for Tests 1 and 2, but it **re-implements the logic in parallel** rather than importing the unexported production script functions. Tests 3–6 are simulated unit logic assertions.

---

## 2. Exact Source Files and Line References

| Component | Production Source File | Key Line References |
|---|---|---|
| **PowerShell Discovery Script** | [scripts/benchmark_b05_production_orderbook.mjs](file:///E:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs) | Lines 132–157 (`[void]` casts, BFS loop, JSON formatting) |
| **Discovery Error Handling** | [scripts/benchmark_b05_production_orderbook.mjs](file:///E:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs) | Lines 164–180 (Exit code check, delimiter validation, parse catch) |
| **PID Reuse & Role Classification** | [scripts/benchmark_b05_production_orderbook.mjs](file:///E:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs) | Lines 116–128 (`classifyProcessRole`), lines 186–200 (CreationDate comparison) |
| **Process Tree Sampling** | [scripts/benchmark_b05_production_orderbook.mjs](file:///E:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs) | Lines 228–280 (`Get-Process` WMI query, working set & CPU delta calculation) |
| **Exited Process CPU Retention** | [scripts/benchmark_b05_production_orderbook.mjs](file:///E:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs) | Lines 282–290 (`cumulativeExitedCpuSeconds += info.totalSec`) |
| **Fail-Closed Evaluation** | [scripts/benchmark_b05_production_orderbook.mjs](file:///E:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs) | Lines 1050–1056 (`isProcessTreeValid`), lines 1202–1221 (Null gating & verdict) |
| **Drift Formula (Revision 6)** | [scripts/benchmark_b05_production_orderbook.mjs](file:///E:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs) | Lines 749–754 ($t_{1499} - (t_0 + 59,960\text{ ms})$) |
| **Validation Test Suite** | [scripts/test_process_tree_discovery.mjs](file:///E:/Insiderview-Desktop/scripts/test_process_tree_discovery.mjs) | Lines 38–268 (Tests 1 through 6) |

---

## 3. Production Implementation vs. Test Implementation Mapping

`scripts/benchmark_b05_production_orderbook.mjs` is structured as a top-level executable script (`main().catch(...)`) without ES module exports. Consequently, `scripts/test_process_tree_discovery.mjs` could not import its functions directly and re-implemented parallel logic blocks for verification.

| Capability | Production Location | Test Location | Test Nature | Authenticity Assessment |
|---|---|---|---|---|
| **Stdout Leak Fix** | `benchmark_b05_production_orderbook.mjs:132-157` | `test_process_tree_discovery.mjs:40-62` | Real Subprocess Integration | **HIGH:** Executes identical PowerShell commands on live OS and asserts absence of `True` tokens. |
| **Recursive Tree BFS** | `benchmark_b05_production_orderbook.mjs:140-149` | `test_process_tree_discovery.mjs:101-123` | Real Subprocess Integration | **HIGH:** Spawns real parent and grandchild Node processes and verifies recursive discovery on live OS. |
| **PID Reuse Handling** | `benchmark_b05_production_orderbook.mjs:186-193` | `test_process_tree_discovery.mjs:144-184` | Simulated Logic | **MEDIUM:** Re-implements `pidCreationMap` date comparison on synthetic mock arrays. |
| **Exited Process Retention** | `benchmark_b05_production_orderbook.mjs:283-290` | `test_process_tree_discovery.mjs:187-211` | Simulated Logic | **MEDIUM:** Re-implements iteration over `lastCpuMap` on synthetic mock Maps. |
| **Fail-Closed Gating** | `benchmark_b05_production_orderbook.mjs:1050-1056` | `test_process_tree_discovery.mjs:214-246` | Static Logic Assertion | **MEDIUM:** Asserts that `isProcessTreeValid === false` forces `value: null` and `pass: false` on static structures. |
| **Role Classification** | `benchmark_b05_production_orderbook.mjs:116-128` | `test_process_tree_discovery.mjs:249-268` | Duplicate Function Assertion | **MEDIUM:** Copies `classifyProcessRole` into the test file and tests against string literals. |

---

## 4. CPU Formula Trace & Defect Analysis (Critical)

### 4.1 Data Flow Trace
1. **PID Discovery:** PIDs are stored in `trackedPids` (Set) and metadata in `pidCreationMap` (Map).
2. **Periodic Sampling:** Every 5 seconds, `sampleProcessTreeMetrics()` queries Windows:
   ```powershell
   Get-Process -Id ${pidList} | Select-Object Id, ProcessName, WorkingSet64, PrivateMemorySize64, TotalProcessorTime
   ```
3. **Instantaneous Delta per Live Process:**
   At line 256–263:
   $$\Delta \text{totalSec}_p = \text{TotalProcessorTime}_p(t_k) - \text{TotalProcessorTime}_p(t_{k-1})$$
   $$\Delta t = \frac{\text{now} - \text{prev}.\text{timeMs}}{1000}$$
   $$\text{cpuPct}_p = \frac{\Delta \text{totalSec}_p}{\Delta t} \times 100$$
4. **Aggregate Live Tree CPU %:**
   At line 269:
   $$\text{currentTreeCpuPct} = \sum_{p \in \text{LiveProcesses}(t_k)} \text{cpuPct}_p$$
5. **Process Exit Accounting:**
   At line 283–289:
   ```javascript
   for (const [pid, info] of lastCpuMap.entries()) {
     if (!activeSeenPids.has(pid)) {
       cumulativeExitedCpuSeconds += info.totalSec;
       lastCpuMap.delete(pid);
       trackedPids.delete(pid);
     }
   }
   ```
6. **Telemetry Assembly & Gating:**
   At line 1054:
   ```javascript
   const finalTreeCpuPct = processTreeSnapshots[processTreeSnapshots.length - 1]?.totalCpuPct || 0;
   ```
   At line 1210–1217:
   ```javascript
   totalCpuUtilization: {
     value: isProcessTreeValid ? finalTreeCpuPct : null,
     rawSampledCpuPct: finalTreeCpuPct,
     threshold: '<= 20.0%',
     pass: cpuPassed,
   }
   ```

### 4.2 The Identified Defect
`cumulativeExitedCpuSeconds` is accumulated into a standalone variable at line 285 and exposed in telemetry at line 1184 (`resourceAccounting.cumulativeExitedCpuSeconds`). **However, it is never incorporated into `finalTreeCpuPct` or `currentTreeCpuPct`.**

#### Implications:
- The final benchmark gate (`totalCpuUtilization`) evaluates **only the instantaneous CPU % of processes live during the final 5-second interval ($t = 55\text{s}$ to $t = 60\text{s}$)**.
- If a temporary sidecar, heavy child process, or database indexing worker consumes 100% CPU for 50 seconds and terminates at $t = 54\text{s}$, its total CPU energy is recorded in `cumulativeExitedCpuSeconds` as metadata, but the gated metric evaluates to whatever CPU the remaining processes consumed at $t = 60\text{s}$.
- Furthermore, `info.totalSec` represents the **lifetime cumulative processor seconds** of that process since OS creation, not the delta during the interval in which it exited. Adding lifetime seconds to an instantaneous interval rate would be dimensionally invalid without computing an average power consumption over elapsed time:
  $$\text{Mean Lifetime CPU \%} = \frac{\sum \text{TotalProcessorSeconds}}{\text{TotalBenchmarkElapsedSeconds}} \times 100$$
- **Verdict on Audit 3:** **`DEFECT`**. Exited process CPU energy is retained as an informational counter but is disconnected from the gated benchmark verdict.

---

## 5. RAM Formula Trace

1. **Query:**
   At line 229:
   ```powershell
   Get-Process -Id ${pidList} | Select-Object Id, ProcessName, WorkingSet64, PrivateMemorySize64
   ```
2. **Unit Conversion:**
   At line 250:
   $$\text{wsMB}_p = \frac{\text{WorkingSet64}_p}{1024 \times 1024}$$
3. **Instantaneous Tree Working Set:**
   At line 267:
   $$\text{currentWsTotal} = \sum_{p \in \text{LiveProcesses}(t_k)} \text{wsMB}_p$$
4. **Sampled Peak Working Set:**
   At line 293–295:
   $$\text{peakSampledWorkingSetMB} = \max(\text{peakSampledWorkingSetMB}, \text{currentWsTotal})$$
5. **Gating Evaluation:**
   At line 1055 & 1202–1209:
   ```javascript
   const ramPassed = isProcessTreeValid && peakSampledWorkingSetMB > 0 && peakSampledWorkingSetMB <= 1100.0;
   ```
   If `isProcessTreeValid === false`, `peakWorkingSetRAM.value = null` and `pass = false`.
- **Verdict on Audit 4:** **`VERIFIED`**. RAM aggregation accurately sums physical working set across all discovered live processes on each sample tick and enforces fail-closed nullification if discovery is incomplete.

---

## 6. Test Authenticity Matrix

| Test in `test_process_tree_discovery.mjs` | Execution Mechanism | Classification | Production Code Exercised? | Authenticity Grade |
|---|---|---|:---:|:---:|
| **Test 1: Stdout Contamination Regression** | Spawns real `powershell.exe` executing PowerShell AST with `[void]` casts | REAL subprocess integration | Duplicate script snippet | **PASS (Validates OS / Runtime behavior)** |
| **Test 2: Recursive Child Process Discovery** | Spawns real `node.exe` child & grandchild; queries live WMI | REAL subprocess integration | Duplicate script snippet | **PASS (Validates recursive BFS algorithm)** |
| **Test 3: PID Deduplication & PID Reuse** | Feeds synthetic JS objects into local `Set` and `Map` | SIMULATED logic | No (Local mock) | **PARTIAL (Validates algorithmic intent only)** |
| **Test 4: Exited Process CPU Retention** | Iterates over mock `lastCpuMap` with deleted mock PID | SIMULATED logic | No (Local mock) | **PARTIAL (Validates arithmetic accumulation)** |
| **Test 5: Fail-Closed Gate Enforcement** | Evaluates static boolean condition `isProcessTreeValid` on static literals | STATIC assertion | No (Local mock) | **PASS (Validates gating truth table)** |
| **Test 6: Process Role Classification** | Re-defines `classifyProcessRole` locally and evaluates strings | SIMULATED function | No (Duplicate function) | **PARTIAL (Duplicate function in test file)** |

---

## 7. Remaining Defects and Technical Risks

### Defect 1: Disconnection of Exited Process CPU from Gating Threshold
- **Location:** [scripts/benchmark_b05_production_orderbook.mjs#L285](file:///E:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs#L285) & [L1054](file:///E:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs#L1054).
- **Description:** Exited process CPU seconds are accumulated in `cumulativeExitedCpuSeconds` but omitted from `finalTreeCpuPct`. The benchmark gate evaluates only the final 5-second interval ($t = 60\text{s}$) rather than full-run aggregate or time-weighted average energy.

### Defect 2: Monolithic Test Architecture (No Production Module Export)
- **Location:** [scripts/benchmark_b05_production_orderbook.mjs](file:///E:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs) vs [scripts/test_process_tree_discovery.mjs](file:///E:/Insiderview-Desktop/scripts/test_process_tree_discovery.mjs).
- **Description:** The production script does not export its helper functions. Tests validate a parallel duplicate copy rather than the production implementation directly.

### Risk 1: First-Interval CPU Zeroing for Newly Discovered Processes
- **Location:** [scripts/benchmark_b05_production_orderbook.mjs#L256](file:///E:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs#L256).
- **Description:** When a process is first discovered at $t_k$, its CPU % during $[t_{k-1}, t_k]$ is reported as 0% while establishing its baseline. If a process spawns and terminates within a single 5-second sampling window, its CPU is recorded as 0%.

---

## 8. Status Classification of Remediation Claims

| Remediation Requirement | Implemented Reality | Classification |
|---|---|:---:|
| **1. PowerShell Output Contamination Fixed** | `[void]` casts suppress pipeline output; stdout contains strictly valid JSON. | **VERIFIED** |
| **2. Silent Exception Swallowing Removed** | Errors logged with diagnostic context; non-zero exit code / parse error trips `discoveryHealthy = false`. | **VERIFIED** |
| **3. Full Recursive Descendant Discovery** | WMI BFS traversal identifies Main, Renderer, GPU, and Python descendants. | **VERIFIED** |
| **4. PID Deduplication & Reuse Detection** | `HashSet` deduplicates; `CreationDate` resets tracking on PID reuse. | **VERIFIED** |
| **5. Exited Process CPU Retention** | `cumulativeExitedCpuSeconds` accumulates lifetime seconds of exited processes. | **VERIFIED** |
| **6. Exited Process CPU Gate Contribution** | Exited CPU seconds are **not included** in `finalTreeCpuPct` or the final CPU gate. | **DEFECT** |
| **7. Fail-Closed Gate Enforcement** | Incomplete tree forces `null` values, `pass: false`, and `FAIL_PROCESS_DISCOVERY_INCOMPLETE`. | **VERIFIED** |
| **8. Full Process-Tree RAM Aggregation** | Working set summed across all discovered live processes; peak tracked across snapshots. | **VERIFIED** |
| **9. Test Suite Verification of Production Code** | Tests 1 & 2 run real subprocesses, but re-implement snippets rather than importing production exports. | **PARTIAL** |
| **10. Drift Formula (Approved Revision 6)** | Updated to $t_{1499} - (t_0 + 59,960\text{ ms})$ in runner. | **VERIFIED** |

---

## 9. Final Auditor Recommendation

1. **Current Status:** Retain Task B05 as **`NOT ACCEPTED`**.
2. **Next Phase:** Retain Task B06 as **`STRICTLY BLOCKED`**.
3. **Required Corrections Before Full Production Benchmark Rerun:**
   - **Correct Exited CPU Accounting:** Clarify whether the CPU gate evaluates:
     - (a) Peak instantaneous 5-second interval CPU % across all live processes: $\max_k(\text{currentTreeCpuPct}(t_k))$, OR
     - (b) Full-run Time-Weighted Average CPU % including exited processes:
       $$\text{Mean Host CPU \%} = \frac{\sum_{p \in \text{Live}} \text{TotalProcessorTime}_p + \text{cumulativeExitedCpuSeconds}}{\text{TotalBenchmarkElapsedSeconds} \times N_{\text{logical}}} \times 100$$
     Evaluating only the final snapshot at $t = 60\text{s}$ while leaving `cumulativeExitedCpuSeconds` disconnected from the gate is an accounting flaw.
   - **Export Runner Helpers:** Export `discoverProcessTree`, `sampleProcessTreeMetrics`, and `classifyProcessRole` from `benchmark_b05_production_orderbook.mjs` so the test suite exercises the authentic production code directly.
4. **Authorization Constraint:** No code edits, test changes, or benchmark reruns should be attempted until the independent auditor signs off on this audit report and issues authorization for the CPU accounting fix.

---
*End of Independent Source-Level Remediation Audit Report. Compiled strictly in READ-ONLY mode.*
