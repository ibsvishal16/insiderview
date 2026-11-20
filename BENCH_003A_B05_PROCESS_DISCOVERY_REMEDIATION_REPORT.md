# BENCH-003A B05 — Process Discovery & Resource Telemetry Remediation Report

**Project:** Insiderview Desktop  
**Task:** BENCH-003A / B05 Production Order Book Benchmark  
**Phase:** Process Discovery & Telemetry Sampling Remediation  
**Status:** **REMEDIATION IMPLEMENTED & VALIDATED — AWAITING INDEPENDENT AUDIT**  
**Benchmark Verdict:** **NOT ACCEPTED** (Benchmark rerun intentionally omitted per boundary)  
**Task B06 Status:** **STRICTLY BLOCKED**

---

## 1. Exact Changed Files

| File Path | Nature of Change | Lines Changed | Description |
|---|---|:---:|---|
| [scripts/benchmark_b05_production_orderbook.mjs](file:///E:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs) | Production Runner Script | lines 112–257, 749–755, 1053–1150 | Fixed PowerShell stdout leak, added role classification, PID reuse detection, fail-closed gate enforcement, and approved Rev 6 drift formula. |
| [scripts/test_process_tree_discovery.mjs](file:///E:/Insiderview-Desktop/scripts/test_process_tree_discovery.mjs) | New Validation Test Suite | 240 lines (New) | 6-part test suite validating stdout contamination regression, recursive child discovery, PID reuse, process exit CPU preservation, and fail-closed gate enforcement. |

*Note: Existing frozen evidence artifacts in `docs/` and `BENCH-003A_B05_INDEPENDENT_AUDIT_BUNDLE/` remain 100% untouched and preserved.*

---

## 2. Before / After Root Cause Explanation

### Before (The Defect):
In the original PowerShell process discovery snippet:
```powershell
$set = [System.Collections.Generic.HashSet[int]]::new()
$queue = [System.Collections.Generic.Queue[int]]::new()
$queue.Enqueue($root)
$set.Add($root)          # <-- Leaks [bool] True to stdout pipeline!
...
foreach ($p in $pythons) {
  $set.Add($p.ProcessId) # <-- Leaks [bool] True to stdout pipeline!
}
$all | Where-Object { $_.ProcessId -in $set } | ConvertTo-Json -Compress
```
1. In .NET, `[HashSet[int]]::Add()` returns a boolean (`True`/`False`).
2. Because the return value was not captured, PowerShell wrote `True\r\n` to the standard output stream for each addition.
3. The resulting stdout received by Node.js was:
   ```text
   True
   True
   [{"ProcessId": 14108, ...}]
   ```
4. Calling `JSON.parse(out.trim())` failed with:
   `SyntaxError: Unexpected token 'T', "True\r\nTrue"... is not valid JSON`.
5. An empty `catch {}` block at line 157 silently swallowed the syntax error on every sampling interval.
6. `trackedPids` was never populated with child processes, leaving only the initial `mainPid` (7832) tracked across all 12 snapshots.
7. Main-only metrics (117.21 MB RAM, 1.6% CPU) were incorrectly presented as full process-tree metrics.

### After (The Remediation):
```powershell
$ErrorActionPreference = 'Stop'
$root = ${rootPid}
$set = [System.Collections.Generic.HashSet[int]]::new()
$queue = [System.Collections.Generic.Queue[int]]::new()
[void]$queue.Enqueue($root)
[void]$set.Add($root)    # <-- [void] cast suppresses pipeline output!

$all = Get-CimInstance Win32_Process
while ($queue.Count -gt 0) {
  $curr = $queue.Dequeue()
  $children = $all | Where-Object { $_.ParentProcessId -eq $curr }
  foreach ($c in $children) {
    if ($set.Add($c.ProcessId)) {
      [void]$queue.Enqueue($c.ProcessId)
    }
  }
}
foreach ($p in $pythons) {
  [void]$set.Add($p.ProcessId) # <-- [void] cast suppresses pipeline output!
}
$all | Where-Object { $_.ProcessId -in $set } | Select-Object ProcessId, ParentProcessId, Name, CommandLine, CreationDate | ConvertTo-Json -Compress
```
1. Every call to `.Add()` and `.Enqueue()` is cast to `[void]`.
2. Output is guaranteed to be strictly valid JSON starting with `[` or `{`.
3. Non-zero exit codes, stderr output, or unexpected prefixes immediately set `discoveryHealthy = false` and log diagnostic errors.
4. Silent exception swallowing is eliminated: parse failures explicitly log the raw payload and trip `discoveryHealthy = false`.
5. Process roles (`Electron Main`, `Electron Renderer`, `Electron GPU`, `Electron Utility`, `Python Sidecar`) are classified from `CommandLine` and recorded in `pidCreationMap`.
6. PID reuse is detected via `CreationDate` comparison, resetting CPU tracking for recycled PIDs.

---

## 3. CPU and RAM Aggregation Formulas

### 3.1 Memory Aggregation (Working Set & Private Bytes)
For each sampling tick $t_k$:
$$\text{LiveProcesses}(t_k) = \{ p \in \text{trackedPids} \mid p \in \text{activeSeenPids}(t_k) \}$$
$$\text{Total Working Set MB}(t_k) = \sum_{p \in \text{LiveProcesses}(t_k)} \frac{\text{WorkingSet64}_p(t_k)}{1024 \times 1024}$$
$$\text{Total Private Bytes MB}(t_k) = \sum_{p \in \text{LiveProcesses}(t_k)} \frac{\text{PrivateMemorySize64}_p(t_k)}{1024 \times 1024}$$
$$\text{Peak Sampled Working Set MB} = \max_{k} \left( \text{Total Working Set MB}(t_k) \right)$$

### 3.2 CPU Aggregation & Exited Process Energy Retention
For each live process $p$:
$$\Delta \text{CPUSec}_p(t_k) = \text{TotalProcessorTime}_p(t_k) - \text{TotalProcessorTime}_p(t_{k-1})$$
$$\text{CPUPercent}_p(t_k) = \frac{\Delta \text{CPUSec}_p(t_k)}{\Delta t_{\text{sample}}} \times 100$$
$$\text{Aggregate Process Tree CPU \%}(t_k) = \sum_{p \in \text{LiveProcesses}(t_k)} \text{CPUPercent}_p(t_k)$$
$$\text{Normalized Host CPU \%}(t_k) = \frac{\text{Aggregate Process Tree CPU \%}(t_k)}{N_{\text{logical}}}$$

#### When a process exits:
If $p \in \text{trackedPids}$ but $p \notin \text{activeSeenPids}(t_k)$:
1. Its final accumulated CPU seconds are added to cumulative retention:
   $$\text{cumulativeExitedCpuSeconds} \mathrel{+}= \text{lastCpuMap}[p].\text{totalSec}$$
2. The process is logged and purged from `lastCpuMap` and `trackedPids`.
3. No CPU time consumed prior to exit is lost from the cumulative accounting.

---

## 4. Fail-Closed Telemetry Implementation

To guarantee that a failed or incomplete process discovery can **never** silently pass benchmark gates:
```javascript
// Fail-closed verification of process tree discovery completeness
const hasMultipleProcesses = trackedPids.size >= 2;
const isProcessTreeValid = discoveryHealthy && hasMultipleProcesses;
const finalTreeCpuPct = processTreeSnapshots[processTreeSnapshots.length - 1]?.totalCpuPct || 0;
const ramPassed = isProcessTreeValid && peakSampledWorkingSetMB > 0 && peakSampledWorkingSetMB <= 1100.0;
const cpuPassed = isProcessTreeValid && finalTreeCpuPct <= 20.0;
```

### Telemetry Output Enforcement:
- If `isProcessTreeValid === false`:
  - `resourceAccounting.telemetryIntegrity`: `'INVALID_INCOMPLETE_DISCOVERY'`
  - `resourceAccounting.periodicSampledPeakWorkingSetMB`: `null` (Main-only values are never reported as tree metrics)
  - `gatingCriteriaEvaluation.peakWorkingSetRAM.pass`: `false`
  - `gatingCriteriaEvaluation.peakWorkingSetRAM.status`: `'FAIL_INCOMPLETE_DISCOVERY'`
  - `gatingCriteriaEvaluation.totalCpuUtilization.pass`: `false`
  - `gatingCriteriaEvaluation.totalCpuUtilization.status`: `'FAIL_INCOMPLETE_DISCOVERY'`
  - `finalVerdict`: `'FAIL_PROCESS_DISCOVERY_INCOMPLETE'`

---

## 5. Validation Test Suite Execution Evidence

The automated validation suite `scripts/test_process_tree_discovery.mjs` was executed:

```text
================================================================
 B05 PROCESS DISCOVERY & RESOURCE TELEMETRY VALIDATION SUITE
================================================================

TEST: Stdout Contamination Regression (HashSet.Add leak eliminated)... PASS
TEST: Recursive Child Process Discovery (Parent -> Child -> Grandchild)... PASS
TEST: PID Deduplication & PID Reuse Detection... PASS
TEST: Process Exit Lifecycle & Cumulative CPU Retention... PASS
TEST: Fail-Closed Telemetry Enforcement (Incomplete discovery rejects gates)... PASS
TEST: Process Role Classification Engine... PASS

================================================================
 SUMMARY: 6 Passed, 0 Failed
================================================================
```

### Detailed Verification Proofs:
1. **Stdout Contamination:** Verified that raw PowerShell output produces zero boolean `True` tokens and parses directly into JSON with no errors.
2. **Recursive Child Discovery:** Tested with multi-tier Node.js spawned subprocesses; confirmed BFS traversal discovers parent, child, and grandchild.
3. **PID Deduplication & Reuse:** Verified duplicate PIDs are collapsed in `Set`, and PID recycling with a modified `CreationDate` resets historical CPU delta state.
4. **Exited Process Retention:** Verified that terminating a 4.5s CPU worker preserves exactly 4.5s in `cumulativeExitedCpuSeconds`.
5. **Fail-Closed Enforcement:** Verified that when only 1 PID is discovered or `discoveryHealthy` is false, RAM and CPU gates evaluate to `pass: false` and `status: 'FAIL_INCOMPLETE_DISCOVERY'`, with `value: null`.
6. **Role Classification:** Verified exact string matching for `Electron Main`, `Electron Renderer`, `Electron GPU`, `Electron Utility`, `Crashpad Handler`, and `Python Sidecar`.

### Sample Live Process Discovery Output:
Verified on active system processes:
```text
Discovered 5 processes:
- PID 8804: python.exe (Role: Python Sidecar, Parent: 14228) | CMD: E:\Insiderview-Desktop\backend\.venv\Scripts\python.exe ...
- PID 10708: python.exe (Role: Python Sidecar, Parent: 8804) | CMD: C:\Users\ibsvi\AppData\Local\Programs\Python\Python312\python.exe ...
- PID 26504: node.exe (Role: Descendant Process, Parent: 4168)
- PID 25152: powershell.exe (Role: Descendant Process, Parent: 26504)
```

---

## 6. Classification of Deliverables

| Area | Component | Status | Detailed Notes |
|---|---|:---:|---|
| **WS-7** | PowerShell Output Contamination Fix | **TESTED** | Unit tested; `[void]` eliminates pipeline `True` leak. |
| **WS-7** | Recursive Descendant Discovery | **TESTED** | Unit tested across multi-tier child processes; includes Python sidecar. |
| **WS-7** | PID Deduplication & PID Reuse Detection | **TESTED** | Unit tested; `CreationDate` prevents cross-process CPU contamination. |
| **WS-7** | Cumulative CPU Energy Retention | **TESTED** | Unit tested; preserves exited process seconds during intervals. |
| **WS-7** | Fail-Closed Telemetry Enforcement | **TESTED** | Unit tested; incomplete discovery forces `null` metric and `pass: false`. |
| **WS-1/3** | Revision 6 Cumulative Drift Formula | **IMPLEMENTED** | Updated in runner to $t_{1499} - (t_0 + 59,960\text{ ms})$. |
| **WS-2** | Global Event Bus Scope Notice | **IMPLEMENTED** | Documented in `pipelineCounters` disclosure metadata. |
| **Full B05 Benchmark Run** | 60-Second Production Execution | **NOT VERIFIED** | **Intentionally omitted** per strict boundary. Requires future authorized run. |
| **B05 Benchmark Verdict** | Official Acceptance | **NOT ACCEPTED** | Pending future production benchmark rerun under remediated runner. |
| **Task B06** | Footprint & Delta Clustering | **BLOCKED** | Blocked until B05 receives formal independent sign-off. |

---

## 7. Next Steps & Boundary Confirmation

1. The remediation is strictly complete in source and validated in isolated unit suites.
2. The full 60-second B05 production benchmark has **not** been rerun.
3. Task B05 remains **NOT ACCEPTED**.
4. Task B06 remains **STRICTLY BLOCKED**.
5. Execution stopped. Awaiting independent auditor review and authorization.
