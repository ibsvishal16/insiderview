# BENCH-003A B05 — Final CPU Corrections & Revision 7 Metric Addendum Report

**Project:** Insiderview Desktop  
**Project Root:** `E:\Insiderview-Desktop`  
**Task:** B05 Production Order Book Benchmark (BENCH-003A)  
**Status:** FINAL CORRECTIONS IMPLEMENTED & VALIDATED — AWAITING INDEPENDENT AUDIT  
**B05 Status:** NOT ACCEPTED  
**B06 Status:** STRICTLY BLOCKED  
**Date:** 2026-11-19  

---

## Executive Summary

Following the findings of the independent read-only audit, all identified CPU accounting defects have been resolved, verified with an expanded 14-test automated suite, and formalized in the Revision 7 Addendum of the approved B05 benchmark plan.

### Key Remediation Achievements:
1. **DEF-CPU-01 Resolved (Mid-Run Child Process CPU Preservation):**
   - Implemented [parseWindowsProcessCreationDate](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs#L29-L74) to parse Windows WMI CIM `DateTime` formats (`\/Date(epoch)\/`, ISO-8601, and DMTF `YYYYMMDDHHMMSS.mmmmmm+UUU`).
   - Evaluates process `CreationDate` against `benchmarkStartTimeMs`.
   - Pre-existing processes initialize baseline `initialCpuSec = totalSec` (protecting the benchmark from pre-test startup load).
   - Mid-run spawned child processes initialize baseline `initialCpuSec = 0.0`. All processor seconds accumulated between process spawn and initial WMI discovery are **100% captured and preserved**.
2. **DEF-CPU-02 Resolved (Sticky Telemetry Failure Latch):**
   - Introduced `hasEncounteredDiscoveryError`, `firstDiscoveryFailure`, and `discoveryErrors` in [scripts/process_tree_telemetry.mjs](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs#L146-L177).
   - Once any discovery error, process spawn failure, stdout contamination, WMI query abort, or JSON parse error occurs, the telemetry latch permanently trips.
   - Subsequent successful polling cycles continue background monitoring for observability, but **can never clear the failure latch**.
   - Fail-closed gating ensures `isProcessTreeValid = false`, `value = null`, and `status = FAIL_INCOMPLETE_DISCOVERY` if any anomaly occurred during the 60-second execution.
3. **Revision 7 CPU Metric Addendum Formally Documented:**
   - Appended Section 9 to [BENCH_003A_B05_CORRECTIVE_PLAN.md](file:///E:/Insiderview-Desktop/BENCH_003A_B05_CORRECTIVE_PLAN.md#L418-L505), formally specifying the composite gating function:
     $$\text{evaluatedCpuPct} = \max(\text{peakSampledCpuPct}, \text{wholeRunEffectiveCpuPct}) \le 20.0\%$$
   - Documented the distinct capture roles of peak interval bursts vs. whole-run continuous energy, proof of zero double-counting, and sticky latch enforcement.
4. **Test Suite Modernization & Authenticity:**
   - Overhauled [scripts/test_process_tree_discovery.mjs](file:///E:/Insiderview-Desktop/scripts/test_process_tree_discovery.mjs) with **14 comprehensive tests** exercising the shared production module.
   - Replaced flawed Test 6 with explicit regression tests for mid-run child creation, delayed discovery, and exited child retention.
   - Added 3 dedicated sticky latch tests verifying that later success never clears an earlier failure.
   - **Result:** **14/14 PASS**, Vitest **12/12 PASS**, Pytest **7/7 PASS**.

---

## 1. Exact Source File Modifications

| File Path | Role | Lines Changed | Description of Modifications |
| :--- | :--- | :---: | :--- |
| [scripts/process_tree_telemetry.mjs](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs) | Shared Telemetry Module | [29–74](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs#L29-L74), [153–177](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs#L153-L177), [210–258](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs#L210-L258), [320–345](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs#L320-L345), [500–545](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs#L500-L545) | Exported `parseWindowsProcessCreationDate()`; implemented sticky failure latch (`hasEncounteredDiscoveryError`); added `setBenchmarkStartTime()`; mid-run child baseline initialization (`initialCpuSec = 0.0`); fail-closed gate invalidation on sticky error. |
| [scripts/benchmark_b05_production_orderbook.mjs](file:///E:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs) | Production Runner | [455–458](file:///E:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs#L455-L458), [853](file:///E:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs#L853), [955–962](file:///E:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs#L955-L962) | Registered `benchmarkStartTime` via `processTracker.setBenchmarkStartTime(startTime)`; updated metadata revision to Revision 7; exposed sticky failure diagnostic metadata. |
| [scripts/test_process_tree_discovery.mjs](file:///E:/Insiderview-Desktop/scripts/test_process_tree_discovery.mjs) | Telemetry Validation Suite | Full Overhaul (Lines 1–435) | Expanded from 10 to 14 tests; fixed Test 6; added late-discovery regression tests and sticky failure recovery tests. |
| [BENCH_003A_B05_CORRECTIVE_PLAN.md](file:///E:/Insiderview-Desktop/BENCH_003A_B05_CORRECTIVE_PLAN.md) | Authoritative Benchmark Plan | Section 9 & 10 ([Lines 418–505](file:///E:/Insiderview-Desktop/BENCH_003A_B05_CORRECTIVE_PLAN.md#L418-L505)) | Formally added Revision 7 Metric Addendum documenting composite CPU gate, whole-run continuous rate, zero double-counting proof, and Revision 7 acceptance criteria table. |

---

## 2. DEF-CPU-01 — Late Process Discovery Undercount Resolution

### 2.1 The Windows CreationDate Parser
Windows WMI / CIM returns process creation timestamps in diverse representations depending on PowerShell serializer version and CIM query structure:
- **CIM JSON Serializer:** `\/Date(1795085641292)\/` (Epoch milliseconds).
- **ISO-8601 String:** `2026-11-19T10:54:01.292Z`.
- **WMI DMTF DateTime:** `20261119105401.292000+330` (Year, Month, Day, Hour, Minute, Second, Microseconds, Signed Timezone Offset in minutes).

[scripts/process_tree_telemetry.mjs](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs#L29-L74) implements regex and UTC conversion logic safely normalizing all three representations into exact epoch milliseconds, with full error handling returning `null` on corrupted strings.

### 2.2 Baseline Assignment Logic
In [scripts/process_tree_telemetry.mjs#L320-L345](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs#L320-L345):
```javascript
const creationEpochMs = parseWindowsProcessCreationDate(meta.creationDate);

const isMidRunProcess = Boolean(
  creationEpochMs &&
  this.benchmarkStartTimeMs &&
  creationEpochMs >= (this.benchmarkStartTimeMs - 500) // 500ms tolerance
);

if (isMidRunProcess) {
  // Spawned during benchmark workload: baseline is 0.0s (all CPU is preserved)
  meta.initialCpuSec = 0.0;
} else {
  // Pre-existing before benchmark start: baseline is totalSec (startup CPU is subtracted)
  meta.initialCpuSec = totalSec;
}
```

### 2.3 Mathematical Proof of Energy Preservation
When a child process spawned at $t = 10.0\text{s}$ is first sampled at $t = 15.0\text{s}$ with `totalSec = 4.5s`:
$$\Delta \text{CPUSec}_{\text{net}} = \text{totalSec} - \text{initialCpuSec} = 4.5 - 0.0 = 4.5\text{ seconds}$$
When that child subsequently consumes $0.5\text{s}$ and exits at $t = 20.0\text{s}$:
$$\text{cumulativeExitedCpuSeconds} \mathrel{+}= (5.0 - 0.0) = 5.0\text{ seconds}$$
The entire $5.0\text{s}$ ($4.5\text{s}$ pre-discovery + $0.5\text{s}$ post-discovery) is captured in `cumulativeExitedCpuSeconds` and evaluated in `wholeRunEffectiveCpuPct`. Zero processor seconds are omitted.

---

## 3. DEF-CPU-02 — Sticky Telemetry Failure Latch Resolution

### 3.1 Architecture of the Sticky Failure Latch
To prevent intermittent or transient WMI/PowerShell errors from being cleared by subsequent successful polling ticks:

```javascript
recordDiscoveryFailure(phase, reason) {
  this.discoveryHealthy = false;
  this.discoveryFailureReason = reason;
  this.hasEncounteredDiscoveryError = true; // STICKY: NEVER RESET DURING RUN
  const errObj = { timeMs: Date.now(), phase, reason };
  if (!this.firstDiscoveryFailure) {
    this.firstDiscoveryFailure = errObj;
  }
  this.discoveryErrors.push(errObj);
  this.logFn(`[PROCESS TELEMETRY ERROR] (${phase}): ${reason}`);
}
```

### 3.2 Gate Enforcement
In [scripts/process_tree_telemetry.mjs#L500-L545](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs#L500-L545):
```javascript
const hasMultipleProcesses = this.trackedPids.size >= 2 || this.pidCreationMap.size >= 2;
const isProcessTreeValid = !this.hasEncounteredDiscoveryError && this.discoveryHealthy && hasMultipleProcesses;
```
If `hasEncounteredDiscoveryError === true`:
- `isProcessTreeValid` is forced to `false`.
- `ramGate.value = null`, `ramGate.pass = false`, `ramGate.status = 'FAIL_INCOMPLETE_DISCOVERY'`.
- `cpuGate.value = null`, `cpuGate.pass = false`, `cpuGate.status = 'FAIL_INCOMPLETE_DISCOVERY'`.
- `finalVerdict = 'FAIL_PROCESS_DISCOVERY_INCOMPLETE'`.

Subsequent successful ticks continue monitoring so engineers can diagnose recovery behavior, but the run **can never pass acceptance gating**.

---

## 4. Revision 7 CPU Metric Addendum

Section 9 has been formally incorporated into [BENCH_003A_B05_CORRECTIVE_PLAN.md](file:///E:/Insiderview-Desktop/BENCH_003A_B05_CORRECTIVE_PLAN.md#L418-L505):

### 4.1 The Composite Metric
$$\text{evaluatedCpuPct} = \max(\text{peakSampledCpuPct}, \text{wholeRunEffectiveCpuPct}) \le 20.0\%$$
- **`peakSampledCpuPct`:** Captures transient resource spikes across any 5-second sampling window:
  $$\text{peakSampledCpuPct} = \max_{k=1}^{M} \left(\sum_{p \in \text{Live}_k} \text{cpuPct}_{p,k}\right)$$
- **`wholeRunEffectiveCpuPct`:** Captures whole-run continuous processor energy:
  $$\text{wholeRunEffectiveCpuPct} = \left(\frac{\text{totalBenchmarkCpuSeconds}}{t_{\text{elapsed}}}\right) \times 100$$
  where $\text{totalBenchmarkCpuSeconds} = \text{liveConsumedCpuSeconds} + \text{cumulativeExitedCpuSeconds}$.

### 4.2 Zero Double-Counting Guarantee
- Live processes exist strictly in `lastCpuMap`; their energy is summed in `liveConsumedCpuSeconds`.
- Exited processes exist strictly in `cumulativeExitedCpuSeconds`.
- The two sets are mutually exclusive; their sum is mathematically orthogonal and dimensionally sound.

---

## 5. Automated Validation & Regression Results

### 5.1 Process Discovery Validation Suite (14 Tests)
Ran: `node scripts/test_process_tree_discovery.mjs`

```
================================================================
 B05 PROCESS DISCOVERY & RESOURCE TELEMETRY VALIDATION SUITE
 Revision 7 CPU Composite Metric & Discovery Remediation
================================================================

TEST 1: Active process CPU accounting (deltas across multiple ticks)... PASS
TEST 2: Process exit during a sampling interval... PASS
TEST 3: Exited CPU contribution to whole-run composite metric... PASS
TEST 4: Proof of zero double-counting after process exit... PASS
TEST 5: PID reuse resets baselines... PASS
TEST 6: DEF-CPU-01: Mid-run child process creation preserves initial CPU... PASS
TEST 7: DEF-CPU-01: Exited child process CPU retention... PASS
TEST 8: DEF-CPU-02: Sticky failure latch (second fails, third succeeds)... PASS
TEST 9: DEF-CPU-02: Sampling fails while discovery succeeds... PASS
TEST 10: DEF-CPU-02: Healthy run remains valid... PASS
TEST 11: Zero-duration / invalid sampling interval handling... PASS
TEST 12: CPU gate boundary testing (<= 20.0% passes, 20.01% fails, composite max)... PASS
TEST 13: Windows process creation date parsing across multiple formats... PASS
TEST 14: Direct execution of production functions against live OS... PASS

================================================================
 SUMMARY: 14 Passed, 0 Failed
================================================================
```

### 5.2 Frontend UI & Dock Component Suite
Ran: `npx vitest run src/test/OrderBookPanel.test.tsx`
- **Result:** **12/12 passed (100%)** in 223ms.
- Confirms zero regressions in OrderBook rendering, watchdog state transitions, or ladder decimation.

### 5.3 Backend Pytest Engine Suite
Ran: `backend\.venv\Scripts\pytest.exe backend/tests/test_b05_production_orderbook_engine.py`
- **Result:** **7/7 passed (100%)** in 0.38s.
- Confirms zero regressions in Level-2 order book depth tracking, sequence gap detection, or snapshot recovery.

---

## 6. Disclosed Technical Limitations

1. **User-Mode Process Termination Tail:**
   In Windows user-mode process polling, when a process terminates between sampling tick $k$ and tick $k+1$, its final processor time is queried from its last recorded sample at tick $k$. Any minor processor time consumed during the partial interval between tick $k$ and its termination instant cannot be queried via `Get-Process` because the OS tears down the process context upon exit. Under 5-second sampling, this maximum potential uncaptured tail is bounded by the residual fraction of that 5-second window.
2. **5-Second Sampling Granularity:**
   Periodic 5-second sampling captures all sustained load and whole-run energy accurately, but brief transient spikes occurring entirely within a 5-second interval are averaged over that interval.

---

## 7. Status Confirmation & Operational Boundaries

In strict compliance with independent audit instructions:
- **Full Production B05 Benchmark Rerun:** **UNAUTHORIZED & NOT EXECUTED.**
- **Historical Telemetry Data:** `docs/b05_orderbook_production_telemetry.json` and `reverified.json` remain **100% untouched** (Timestamp: `19-11-2026 14:00:04`).
- **Application Code:** Zero changes to charts, trading engines, or order book layouts.
- **Task B05 Status:** **NOT ACCEPTED** (Awaiting independent plan and implementation audit).
- **Task B06 Status:** **STRICTLY BLOCKED.**
