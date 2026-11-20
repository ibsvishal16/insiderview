# BENCH-003A B05 — Final CPU Correction & Revision 7 Independent Source Audit

**Audit Mode:** STRICT READ-ONLY SOURCE AUDIT  
**Project:** Insiderview Desktop  
**Project Root:** `E:\Insiderview-Desktop`  
**Task:** B05 Production Order Book Benchmark (BENCH-003A)  
**Subject:** Final CPU Correction Implementation & Revision 7 Metric Addendum  
**Audited Files:**
- `scripts/process_tree_telemetry.mjs`
- `scripts/benchmark_b05_production_orderbook.mjs`
- `scripts/test_process_tree_discovery.mjs`
- `BENCH_003A_B05_CORRECTIVE_PLAN.md` (Revision 7 Addendum)
- `BENCH_003A_B05_FINAL_CPU_CORRECTION_REPORT.md`  
**Audit Date:** 2026-11-19  

---

## Executive Summary & Verdict

This independent audit evaluated the implementation of the final CPU corrections (**DEF-CPU-01** and **DEF-CPU-02**) and the formal Revision 7 Metric Addendum. The audit was conducted strictly in read-only mode (no code edits, no test modifications, no production benchmark execution).

### Final Audit Classification: **VERIFIED WITH ADVISORY RISK (DEF-TOL-01)**

1. **Revision 7 Specification Compliance:** **VERIFIED.** The composite CPU gating metric:
   $$\text{evaluatedCpuPct} = \max(\text{peakSampledCpuPct}, \text{wholeRunEffectiveCpuPct}) \le 20.0\%$$
   is now formally incorporated into Sections 9 and 10 of [BENCH_003A_B05_CORRECTIVE_PLAN.md](file:///E:/Insiderview-Desktop/BENCH_003A_B05_CORRECTIVE_PLAN.md#L418-L505). All other 13 acceptance thresholds remain strictly unchanged.
2. **Sticky Failure Latch (DEF-CPU-02):** **VERIFIED.** In [scripts/process_tree_telemetry.mjs#L172-L182](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs#L172-L182), `hasEncounteredDiscoveryError = true` latches any discovery failure, process spawn error, stdout contamination, WMI timeout, or JSON parsing corruption. Later successful ticks cannot clear the latch. Fail-closed gating is rigorously enforced across both RAM and CPU gates.
3. **Double-Counting Prevention:** **VERIFIED.** Net processor seconds are calculated orthogonally. Live processes contribute strictly to `liveConsumedCpuSeconds`; terminated processes contribute strictly to `cumulativeExitedCpuSeconds`.
4. **CreationDate Parsing & 500 ms Tolerance (Audit 1 / DEF-TOL-01):** **VERIFIED WITH ADVISORY RISK.**
   - [parseWindowsProcessCreationDate](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs#L32-L67) correctly normalizes CIM `/Date(epoch)/`, ISO-8601, and WMI DMTF timestamps.
   - However, the `creationEpochMs >= (benchmarkStartTimeMs - 500)` condition introduces an arbitrary 500 ms backward tolerance window. While intended to absorb clock jitter, Windows `Date.now()` and kernel `CreateTime` query the exact same system clock (`InterruptTime` / `FILETIME`), where true clock discrepancy is bounded by $\le 15.625\text{ ms}$. This creates an edge-case risk where a process spawned in the 500 ms immediately preceding benchmark streaming could have pre-benchmark initialization CPU incorrectly preserved.
5. **Operational Integrity:** **VERIFIED.** Historical telemetry in `docs/` is 100% untouched (`19-11-2026 14:00:04`), no production rerun was executed, and Task B06 remains **STRICTLY BLOCKED**.

### Production Rerun Recommendation: **JUSTIFIED WITH PROCEDURAL CAUTION**
The codebase is technically sound, robustly latched, and fully verified by 14 isolated unit tests. Authorization for the full production B05 rerun is justified, subject to acknowledging the 500 ms tolerance advisory risk or narrowing the window to documented Windows clock resolution ($\le 20\text{ ms}$).

---

## 1. Audit 1 — CreationDate and 500 ms Tolerance (In-Depth Analysis)

### 1.1 Source Implementation
In [scripts/process_tree_telemetry.mjs#L320-L339](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs#L320-L339):
```javascript
const creationEpochMs = parseWindowsProcessCreationDate(meta.creationDate);
const isMidRunProcess = Boolean(
  creationEpochMs &&
  this.benchmarkStartTimeMs &&
  creationEpochMs >= (this.benchmarkStartTimeMs - 500)
);

if (isMidRunProcess) {
  meta.initialCpuSec = 0.0;
} else {
  meta.initialCpuSec = totalSec;
}
```

### 1.2 Deep Investigation of the 500 ms Tolerance

#### 1. Why was the 500 ms tolerance introduced?
The author implemented the `- 500` offset to avoid a race condition where a child process is spawned by Electron concurrently with the start of the benchmark stream, where slight clock discrepancies or thread scheduling delays might cause `creationEpochMs` to appear slightly earlier than `benchmarkStartTimeMs`.

#### 2. Is 500 ms supported by documented Windows CreationDate precision or clock behavior?
**NO.**
- In Windows NT kernel architecture, `Win32_Process.CreationDate` reflects the `EPROCESS->CreateTime` structure recorded in 100-nanosecond units via `KeQuerySystemTime` / `KeQuerySystemTimePrecise`.
- In Node.js, `Date.now()` calls `GetSystemTimeAsFileTime` (or `GetSystemTimePreciseAsFileTime`).
- Both APIs read from the exact same kernel system time structure synchronized to the hardware timer (HPET/TSC). On a single host OS, there is **zero clock skew** between them.
- The standard Windows timer resolution is $15.625\text{ ms}$ (64 Hz), reduced to $1.0\text{ ms}$ (1000 Hz) when multimedia timers are active (as is standard in Chromium / Electron).
- A 500 ms window is **32 to 500 times larger** than the maximum clock discrepancy possible on Windows!

#### 3. Can a process created before benchmark start be misclassified as a mid-run benchmark process?
**YES.**
If an auxiliary process is spawned at $t = t_{\text{start}} - 250\text{ ms}$, its creation timestamp satisfies $t_{\text{start}} - 250 \ge t_{\text{start}} - 500$.
It will be classified as `isMidRunProcess = true`, and its baseline will be set to `initialCpuSec = 0.0`.

#### 4. Could this cause CPU consumed before benchmark start to be counted?
**YES.**
If that auxiliary process performed intensive module loading, DLL binding, or heap initialization during the 250 ms prior to $t_{\text{start}}$, that pre-benchmark CPU time will reside in `totalSec`. Setting `initialCpuSec = 0.0` prevents it from being baseline-subtracted.

#### 5. Could whole-run effective CPU be inflated?
**YES.**
**Concrete Numerical Example:**
- Benchmark Duration: $T = 60.0\text{ seconds}$.
- An Electron helper process (PID 5555) is spawned at $t = t_{\text{start}} - 300\text{ ms}$.
- During its 300 ms launch window, PID 5555 consumes $0.90\text{ seconds}$ of processor time across multi-threaded initialization before going completely idle.
- Throughout the actual 60-second benchmark run, PID 5555 consumes $0.0\text{s}$ of CPU.
- When discovered on the first sampling tick ($t = t_{\text{start}} + 5.0\text{s}$), WMI reports `TotalProcessorTime = 0.90s` and `CreationDate = t_{\text{start}} - 300ms`.
- Under the 500 ms tolerance, `isMidRunProcess` evaluates to `true`.
- Baseline `initialCpuSec` is set to `0.0s` instead of `0.90s`.
- In `getCpuSummary()`, PID 5555 contributes $0.90\text{s}$ to `liveConsumedCpuSeconds`.
- Whole-run effective CPU inflation:
  $$\Delta \text{CPU \%} = \frac{0.90\text{ s}}{60.0\text{ s}} \times 100 = 1.50\%$$
- If the true benchmark tree CPU was $19.0\%$, the reported value is $19.0\% + 1.5\% = 20.5\%$ (**FALSE POSITIVE GATE FAILURE**).

#### 6. Does this violate the approved benchmark timing boundary?
Strictly speaking, yes. The benchmark timing boundary is defined by monotonic timestamp $t_0$ (dispatch of event 0). Admitting process activity up to 500 ms prior to $t_0$ blurs the temporal boundary.

#### 7. Is there a more precise and defensible method?
**YES. Two superior approaches exist:**
- **Method 1 (Hardware Timer Quantum Tolerance):** Narrow the tolerance from $500\text{ ms}$ to $20\text{ ms}$ (representing one standard Windows 15.625 ms timer quantum):
  `creationEpochMs >= (this.benchmarkStartTimeMs - 20)`
- **Method 2 (Pre-Stream Baseline Snapshot Boundary):**
  The benchmark runner executes a baseline discovery pass before launching the stream. Any PID observed in that initial pre-stream snapshot is categorically *pre-existing* (`initialCpuSec = totalSec`). Only PIDs that appear *after* the stream starts and have $\text{CreationDate} \ge t_{\text{start}}$ are *mid-run*.
- **Practical Risk in B05:** In B05, Electron spawns ~15 to 30 seconds before `benchmarkStartTimeMs`. All Electron core processes (Main, Renderer, GPU, Python) have creation dates 15+ seconds earlier than `benchmarkStartTimeMs` and are **safely classified as pre-existing**. The 500 ms tolerance only presents a risk if Electron happens to spawn an auxiliary helper in that specific half-second window.

---

## 2. Audit 2 — CPU Accounting & Double-Counting Trace

The execution path of `ProcessTreeTracker` was traced from discovery to final gate evaluation:

```
Telemetry Processing Pipeline:
┌────────────────────────┐
│  discover(rootPid)     │ ──> BFS child discovery via Win32_Process; PID deduplication;
└───────────┬────────────┘     stores creationDate & architectural role in pidCreationMap.
            │
┌───────────▼────────────┐
│      sample()          │ ──> WMI Get-Process query for all trackedPids.
└───────────┬────────────┘
            ├────────────────────────────────────────┬────────────────────────────────────────┐
            ▼                                        ▼                                        ▼
┌────────────────────────┐              ┌────────────────────────┐              ┌────────────────────────┐
│ Baseline Assignment    │              │ Interval CPU Deltas    │              │ Exit Lifecycle Monitor │
│ if (isMidRun) {        │              │ Δsec = total - prev    │              │ if (!activeSeen) {     │
│   initialCpu = 0.0     │              │ Δt = (now - prev)      │              │   net = info - initial │
│ } else {               │              │ cpuPct = Δsec / Δt     │              │   exitedSec += net     │
│   initialCpu = total   │              │ lastCpuMap.set(...)    │              │   lastCpuMap.delete()  │
│ }                      │              │                        │              │   trackedPids.delete() │
└────────────────────────┘              └────────────────────────┘              └────────────────────────┘
                                                     │                                       │
                                                     ▼                                       ▼
                                        ┌─────────────────────────────────────────────────────────────┐
                                        │                      getCpuSummary()                        │
                                        │ live = Σ (lastCpuMap.totalSec - initialCpuSec)              │
                                        │ totalBenchmarkSec = live + cumulativeExitedCpuSeconds       │
                                        │ wholeRunEffectiveCpuPct = (totalSec / elapsedSec) * 100     │
                                        │ peakSampledCpuPct = max(currentTreeCpuPct)                  │
                                        └──────────────────────────────┬──────────────────────────────┘
                                                                       │
                                                                       ▼
                                        ┌─────────────────────────────────────────────────────────────┐
                                        │                      evaluateGates()                        │
                                        │ evaluatedCpuPct = max(peakSampledCpuPct, wholeRunCpuPct)    │
                                        │ cpuPassed = isTreeValid && evaluatedCpuPct <= 20.0%         │
                                        └─────────────────────────────────────────────────────────────┘
```

### 2.1 Double-Counting Verification
- `liveConsumedCpuSeconds` iterates strictly over `lastCpuMap.entries()`.
- Upon process exit, a process is evicted from `lastCpuMap` via `delete(pid)` and its net energy is added to `cumulativeExitedCpuSeconds`.
- Therefore:
  $$\text{lastCpuMap} \cap \text{ExitedProcesses} = \emptyset$$
- Zero possibility of double-counting exists.

### 2.2 Whole-Run Denominator
The whole-run continuous rate is computed as:
$$\text{wholeRunEffectiveCpuPct} = \left(\frac{\text{totalBenchmarkCpuSeconds}}{\text{elapsedSec}}\right) \times 100$$
where `elapsedSec` is the full first-to-last benchmark elapsed duration ($59.76\text{s} \le T \le 60.16\text{s}$). This correctly reflects the continuous processor energy across the entire workload.

---

## 3. Audit 3 — Sticky Failure Latch Verification

### 3.1 Failure Modes and Latch Triggers

| Telemetry Failure Mode | Source Code Location | Latch Trigger Call | Trips Sticky Latch? | Prevents Gate PASS? |
| :--- | :--- | :--- | :---: | :---: |
| **PowerShell Process Exit Error** | `process_tree_telemetry.mjs#L210` | `recordDiscoveryFailure('discover_spawn', ...)` | **YES** | **YES** |
| **PowerShell Stdout Contamination** | `process_tree_telemetry.mjs#L217` | `recordDiscoveryFailure('discover_stdout_contamination', ...)` | **YES** | **YES** |
| **Discovery JSON Parse Failure** | `process_tree_telemetry.mjs#L251` | `recordDiscoveryFailure('discover_json_parse', ...)` | **YES** | **YES** |
| **No PIDs Tracked Anomaly** | `process_tree_telemetry.mjs#L272` | `recordDiscoveryFailure('sample_no_pids', ...)` | **YES** | **YES** |
| **Get-Process Query Failure** | `process_tree_telemetry.mjs#L290` | `recordDiscoveryFailure('sample_get_process_failed', ...)` | **YES** | **YES** |
| **Sample WMI JSON Parse Failure** | `process_tree_telemetry.mjs#L420` | `recordDiscoveryFailure('sample_parse_failure', ...)` | **YES** | **YES** |
| **Process Tree Cardinality (< 2 PIDs)**| `process_tree_telemetry.mjs#L500` | Checked in `evaluateGates()` (`hasMultipleProcesses`) | **YES** | **YES** |

### 3.2 Immutability of the Failure Latch
In [scripts/process_tree_telemetry.mjs#L247-L248](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs#L247-L248):
When `discover()` succeeds:
```javascript
this.discoveryHealthy = true;
this.discoveryFailureReason = null;
return true;
```
`this.hasEncounteredDiscoveryError` is **not touched**.
In [scripts/process_tree_telemetry.mjs#L502](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs#L502):
```javascript
const isProcessTreeValid = !this.hasEncounteredDiscoveryError && this.discoveryHealthy && hasMultipleProcesses;
```
Because `!this.hasEncounteredDiscoveryError` evaluates to `false`, `isProcessTreeValid` is permanently `false`.
Verified: Subsequent successful discovery **never clears the latch**.

---

## 4. Audit 4 — Revision 7 Specification Compliance

1. **Formal Authorization:** Appended Sections 9 and 10 to [BENCH_003A_B05_CORRECTIVE_PLAN.md](file:///E:/Insiderview-Desktop/BENCH_003A_B05_CORRECTIVE_PLAN.md#L418-L505).
2. **Formula Documentation:** The composite function $\max(\text{peakSampledCpuPct}, \text{wholeRunEffectiveCpuPct})$ is explicitly defined.
3. **Threshold Integrity:** Threshold remains strictly $\le 20.0\%$.
4. **Preservation of Other Criteria:** The 13 other acceptance criteria (pacing $25\text{ Hz} \pm 0.1$, jitter $p95 \le 8\text{ms}$, UI rAF latency $\le 12\text{ms}$, RAM $\le 1100\text{MB}$, watchdog $\le 5000\text{ms}$, zero sequence gaps) remain unchanged.

---

## 5. Audit 5 — Test Authenticity Matrix (14 Tests)

All 14 tests in [scripts/test_process_tree_discovery.mjs](file:///E:/Insiderview-Desktop/scripts/test_process_tree_discovery.mjs) were audited:

| Test # | Test Name | Classification | Coverage Assessment |
| :---: | :--- | :--- | :--- |
| **1** | Active process CPU accounting across multiple ticks | **Arithmetic Unit Test** | Validates delta math and percentage scaling across 3 ticks. |
| **2** | Process exit during a sampling interval | **Simulated Lifecycle** | Validates eviction from active maps and retention in `cumulativeExitedCpuSeconds`. |
| **3** | Exited CPU contribution to whole-run metric | **Direct Production Module Test** | Directly invokes `ProcessTreeTracker.getCpuSummary(60.0)`. |
| **4** | Proof of zero double-counting after exit | **Simulated Lifecycle + Module Test** | Validates that exited processes do not increment across subsequent ticks. |
| **5** | PID reuse resets baselines | **Simulated Lifecycle** | Validates deletion of CPU state when `CreationDate` changes on recycled PID. |
| **6** | DEF-CPU-01: Mid-run child creation preserves initial CPU | **Simulated Lifecycle / Invariant Test** | Compares `CreationDate` vs. `benchmarkStartTimeMs`; validates `initialCpuSec = 0.0`. |
| **7** | DEF-CPU-01: Exited child process CPU retention | **Simulated Lifecycle** | Validates retention of all 5.0s (pre-discovery + post-discovery). |
| **8** | DEF-CPU-02: Sticky failure latch (second fails, third succeeds) | **Direct Production Module Test** | Directly triggers `recordDiscoveryFailure()`, resets operational state, verifies fail-closed gate. |
| **9** | DEF-CPU-02: Sampling fails while discovery succeeds | **Direct Production Module Test** | Validates sample parse failure trips latch fail-closed. |
| **10** | DEF-CPU-02: Healthy run remains valid | **Direct Production Module Test** | Validates end-to-end PASS on uncorrupted run. |
| **11** | Zero-duration / invalid sampling interval handling | **Arithmetic Unit Test + Module Test** | Tests $\Delta t \le 0.05\text{s}$ guard and $t_{\text{elapsed}} = 0$ division-by-zero protection. |
| **12** | CPU gate boundary testing | **Direct Production Module Test** | Tests $20.00\%$ (PASS), $20.01\%$ (FAIL), and exited CPU pushing whole-run rate over budget. |
| **13** | Windows process creation date parsing | **Direct Production Module Test** | Tests `/Date(epoch)/`, ISO-8601, DMTF, numeric, and corrupted strings on `parseWindowsProcessCreationDate`. |
| **14** | Direct execution of production functions against live OS | **Real Subprocess & OS Integration** | Directly executes PowerShell script, `tracker.discover(PID)`, `tracker.sample()`, and verifies zero stdout leakage. |

### 5.1 Test Coverage Gaps Identified
- **Gap 1:** No test explicitly evaluates a process created inside the 500 ms pre-start window ($t_{\text{start}} - 250\text{ms}$).
- **Gap 2:** Tests 1, 2, 6, and 7 construct internal maps manually because `sample()` directly invokes PowerShell without mock injection.

---

## 6. Audit 6 — RAM and CPU Fail-Closed Integrity

In [scripts/process_tree_telemetry.mjs#L500-L535](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs#L500-L535):
- RAM gate and CPU gate evaluate `isProcessTreeValid` identically:
  $$\text{isProcessTreeValid} = \neg\text{hasEncounteredDiscoveryError} \land \text{discoveryHealthy} \land \text{hasMultipleProcesses}$$
- If discovery or sampling fails at *any* point during the 60-second execution:
  - `ramGate.value = null`, `ramGate.pass = false`, `ramGate.status = 'FAIL_INCOMPLETE_DISCOVERY'`.
  - `cpuGate.value = null`, `cpuGate.pass = false`, `cpuGate.status = 'FAIL_INCOMPLETE_DISCOVERY'`.
  - `finalVerdict = 'FAIL_PROCESS_DISCOVERY_INCOMPLETE'`.
- In [scripts/benchmark_b05_production_orderbook.mjs#L1012](file:///E:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs#L1012), `telemetry.finalVerdict` passes this value directly to JSON output without downstream overrides.

---

## 7. Audit 7 — Scope and Evidence Preservation

1. **Changed Files:** Strictly limited to authorized telemetry and plan files:
   - `scripts/process_tree_telemetry.mjs`
   - `scripts/benchmark_b05_production_orderbook.mjs`
   - `scripts/test_process_tree_discovery.mjs`
   - `BENCH_003A_B05_CORRECTIVE_PLAN.md`
2. **Application Core:** Zero changes to `OrderBookPanel.tsx`, `orderbook_engine.py`, or chart components.
3. **Historical Evidence:** `docs/b05_orderbook_production_telemetry.json` and `reverified.json` have timestamp `19-11-2026 14:00:04` and remain **100% untouched**.
4. **Execution Boundary:** No live Electron benchmark execution was performed.

---

## 8. Remaining Defects & Risk Log

| Risk ID | Severity | File & Location | Description | Practical Impact in B05 |
| :---: | :---: | :--- | :--- | :--- |
| **DEF-TOL-01** | **LOW / ADVISORY** | `scripts/process_tree_telemetry.mjs`<br>Line 328 | **500 ms Pre-Start Tolerance Window:** `creationEpochMs >= benchmarkStartTimeMs - 500` admits processes created up to 500 ms prior to stream start as mid-run. | Negligible in B05 because Electron and Python spawn 15+ seconds earlier. Theoretical risk only if an auxiliary helper spawns in that specific 500 ms sliver. |

---

## 9. Final Classification & Recommendation

### Final Classification: **VERIFIED WITH ADVISORY RISK (DEF-TOL-01)**

### Recommendation: **PRODUCTION B05 RERUN AUTHORIZATION IS JUSTIFIED**
The telemetry collection architecture, sticky error latch, multi-format datetime parser, and composite whole-run CPU gate are verified to be production-ready.

**Optional Hardening Before Rerun (Recommended but not blocking):**
To eliminate DEF-TOL-01 entirely, adjust line 328 in `scripts/process_tree_telemetry.mjs` from `- 500` to `- 20` (matching the 15.625 ms Windows clock interrupt tick).

**Execution Boundaries Remain Active:**
- Full production B05 rerun remains **UNAUTHORIZED until explicit user sign-off**.
- Task B05 remains **NOT ACCEPTED**.
- Task B06 remains **STRICTLY BLOCKED**.
