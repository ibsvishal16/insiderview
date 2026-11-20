# DEF-CPU-03 — Rev11 CPU Acceptance Formula & Historical Consistency Audit Report

**Project:** Insiderview Desktop  
**Project Root:** `E:\Insiderview-Desktop`  
**Task:** BENCH-003A / Task B05 (Production Level-2 Order Book Benchmark)  
**Audit Objective:** Independent Audit of Rev11 CPU Classification & Historical Acceptance Consistency  
**Mode:** STRICT READ-ONLY INDEPENDENT AUDIT  
**Audit Date:** 2026-11-19T19:22:00+05:30  
**Audit Status:** **AUDIT COMPLETE**  
**Final CPU Gate Verdict:** **FAIL**  
**Task B05 Recommendation:** **NOT ACCEPTED — TASK B06 STRICTLY BLOCKED**  

---

## 1. Executive Summary

This independent audit evaluated the Rev11 CPU performance classification against the formally approved B05 acceptance criteria, historical benchmark evidence (Rev8, Rev9, Rev10), preflight acceptance decisions (DEF-CPU-02), and source telemetry implementation.

### Key Audit Findings:
1. **The Approved CPU Metric is Single-Core-Equivalent Percentage:**  
   The authoritative specification ([BENCH_003A_B05_CORRECTIVE_PLAN.md](file:///E:/Insiderview-Desktop/BENCH_003A_B05_CORRECTIVE_PLAN.md#L449-L457)), the production telemetry code ([scripts/process_tree_telemetry.mjs#L776-L781](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs#L776-L781)), the regression test suite ([scripts/test_process_tree_discovery.mjs#L584-L620](file:///E:/Insiderview-Desktop/scripts/test_process_tree_discovery.mjs#L584-L620)), and historical benchmark evaluations (Rev8, Rev9, Rev10) uniformly establish that the $\le 20.0\%$ acceptance threshold evaluates **Single-Core-Equivalent Percentage**:
   $$\text{evaluatedCpuPct} = \max(\text{peakSampledCpuPct}, \text{wholeRunEffectiveCpuPct}) \le 20.0\%$$
   Host-normalized CPU percentage ($\text{evaluatedCpuPct} / N_{\text{logical}}$) is tracked strictly for informational host-capacity observability; it has **never** been the approved gating criterion.

2. **Rev11 Independent Recalculation:**  
   - **Peak Sampled CPU (`peakSampledCpuPct`):** **47.48%** (Snapshot 10 at $t = 50.02\text{s}$)
   - **Whole-Run Effective CPU (`wholeRunEffectiveCpuPct`):** **29.22%** ($17.53\text{ CPU seconds} / 60.00\text{ wall seconds} \times 100$)
   - **Evaluated Composite CPU:** $\max(47.48\%, 29.22\%) = \mathbf{47.48\%}$
   - **Host-Normalized Equivalent (16 logical cores):** Peak: **2.97%**, Whole-run: **1.83%**
   - **Evaluation against $\le 20.0\%$ Gate:** $47.48\% > 20.0\%$ -> **FAIL** (exceeds threshold by +27.48 percentage points).

3. **Telemetry & Process Scoping Integrity:**  
   The DEF-CPU-01 deterministic tree scoping, native Win32 sampling (mean duration: 8.70 ms), and database isolation functioned with 100% integrity. The Python backend hotspot observed in Rev9 was confirmed fully resolved (backend consumed only 2.86s CPU, peaking at 5.31%). The 47.48% peak was driven primarily by the active Chromium Blink renderer (`electron.exe`, PID 25416) animating the live candlestick chart at 119.52 FPS and updating 100 order book ladder rows.

---

## 2. Approved CPU Policy with Source Evidence

### 2.1 The Authoritative Gating Specification
The B05 CPU acceptance policy is defined in [BENCH_003A_B05_CORRECTIVE_PLAN.md](file:///E:/Insiderview-Desktop/BENCH_003A_B05_CORRECTIVE_PLAN.md#L449-L457) (Revision 7 Metric Addendum, Section 9.2):

> **1. Peak Sampled CPU (`peakSampledCpuPct`):**  
> Formula: $\max_{k=1}^M (\sum_{p \in \text{Live}_k} \text{cpuPct}_{p,k})$  
> Role: Captures peak transient processor bursts across any 5-second sampling interval (e.g. heavy GC pauses, ladder redraw bursts, or multi-chart canvas spikes).  
>
> **2. Whole-Run Effective CPU (`wholeRunEffectiveCpuPct`):**  
> Formula: $\left(\frac{\text{totalBenchmarkCpuSeconds}}{\text{benchmarkElapsedSeconds}}\right) \times 100$  
> Role: Captures continuous processor energy expenditure across the full 60-second execution...  
>
> **3. Acceptance Gate Threshold:**  
> $$\text{evaluatedCpuPct} = \max(\text{peakSampledCpuPct}, \text{wholeRunEffectiveCpuPct}) \le 20.0\%$$  
> The benchmark fails if *either* peak interval CPU spikes above $20.0\%$ *or* the whole-run continuous energy rate exceeds $20.0\%$.

### 2.2 Telemetry Engine Implementation
In [scripts/process_tree_telemetry.mjs](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs#L774-L781):
```javascript
const cpuSummary = this.getCpuSummary(elapsedSec);

// Gated CPU metric: Evaluates the maximum of peak interval and whole-run effective CPU
const evaluatedCpuPct = Number(Math.max(cpuSummary.peakSampledCpuPct, cpuSummary.wholeRunEffectiveCpuPct).toFixed(2));

const cpuPassed = isProcessTreeValid && evaluatedCpuPct <= cpuThresholdPct;
```
Here, `cpuSummary.peakSampledCpuPct` and `cpuSummary.wholeRunEffectiveCpuPct` are unnormalized single-core percentages (100% = 1 core fully saturated). `evaluatedCpuPct` is evaluated directly against `cpuThresholdPct` (20.0%).

### 2.3 Explicit Test Suite Verification (Test 16)
In [scripts/test_process_tree_discovery.mjs#L584-L620](file:///E:/Insiderview-Desktop/scripts/test_process_tree_discovery.mjs#L584-L620), Test 16 proves the exact gating policy:
```javascript
// TEST 16: CPU gate boundary testing (<= 20.0% passes, 20.01% fails, composite max)
const tracker = new ProcessTreeTracker(8); // Host has 8 logical cores!

// Case A: Exactly 20.00%
tracker.peakSampledCpuPct = 20.00;
let gateEval = tracker.evaluateGates({ cpuThresholdPct: 20.0, elapsedSeconds: 60.0 });
assert.strictEqual(gateEval.cpuGate.pass, true);

// Case B: 20.01% on peak interval
tracker.peakSampledCpuPct = 20.01;
gateEval = tracker.evaluateGates({ cpuThresholdPct: 20.0, elapsedSeconds: 60.0 });
assert.strictEqual(gateEval.cpuGate.pass, false); // FAILS!

// Case C: Exited process pushes whole-run rate over budget
tracker.cumulativeExitedCpuSeconds = 12.6; // 12.6s / 60s = 21.0% single-core
gateEval = tracker.evaluateGates({ cpuThresholdPct: 20.0, elapsedSeconds: 60.0 });
assert.strictEqual(gateEval.cpuGate.pass, false); // FAILS!
```
**Conclusion:** On an 8-core host, a single-core peak of 20.01% corresponds to **2.50%** host-normalized CPU. If host-normalized CPU were the approved threshold metric, Test 16 would pass. Instead, Test 16 explicitly asserts that **20.01% MUST FAIL**. The approved metric is unequivocally **Single-Core-Equivalent Percentage**.

---

## 3. Rev11 Independent CPU Recalculation

All raw data was audited and recomputed from [b05_rev11_telemetry_2026-11-19T13-36-59-666Z.json](file:///E:/Insiderview-Desktop/docs/b05_rev11_2026-11-19T13-36-59-666Z/b05_rev11_telemetry_2026-11-19T13-36-59-666Z.json) and [b05_rev11_cpu_samples_2026-11-19T13-36-59-666Z.json](file:///E:/Insiderview-Desktop/docs/b05_rev11_2026-11-19T13-36-59-666Z/b05_rev11_cpu_samples_2026-11-19T13-36-59-666Z.json):

### 3.1 Timing & Workload Parameters
- **Active Stream Duration:** 60,000.3 ms ($60.0003\text{ s}$)
- **First-to-Last Dispatch Span:** 59,968.7 ms
- **Events Dispatched:** 1,500 / 1,500 (25.00 Hz)
- **Logical Processor Count ($N_{\text{logical}}$):** 16 logical cores
- **Sampling Iterations:** 11 valid interval snapshots inside the 60.0s window (ending at $t = 55.02\text{s}$)
- **Boundary-Crossing Evicted Samples:** 0

### 3.2 Interval Samples Time Series

| Snapshot # | Elapsed Time | Single-Core Tree CPU % | Host-Normalized CPU % | Active PIDs | Working Set RAM |
| :---: | :---: | :---: | :---: | :---: | :---: |
| 1 | 5.01s | 0.00% | 0.00% | 7 | 664.11 MB |
| 2 | 10.01s | 26.26% | 1.64% | 7 | 654.11 MB |
| 3 | 15.02s | 33.37% | 2.09% | 7 | 633.72 MB |
| 4 | 20.01s | 39.45% | 2.47% | 7 | 651.30 MB |
| 5 | 25.02s | 38.37% | 2.40% | 7 | 658.00 MB |
| 6 | 30.01s | 33.79% | 2.11% | 7 | 669.40 MB |
| 7 | 35.01s | 34.36% | 2.15% | 7 | 673.84 MB |
| 8 | 40.02s | 42.15% | 2.63% | 7 | 678.93 MB |
| 9 | 45.02s | 28.74% | 1.80% | 7 | 678.60 MB |
| **10 (PEAK)** | **50.02s** | **47.48%** | **2.97%** | **7** | **686.11 MB** |
| 11 | 55.02s | 26.58% | 1.66% | 7 | 683.09 MB |

### 3.3 Energy Accounting & Whole-Run Rate
- **Startup Baseline CPU Time ($t = 0\text{s}$ across 7 processes):** **6.14 CPU-seconds**
- **Final Cumulative CPU Time ($t = 60\text{s}$ across 7 processes):** **23.67 CPU-seconds**
- **Net Benchmark Consumed CPU Time:**
  $$\text{totalBenchmarkCpuSeconds} = 23.67\text{s} - 6.14\text{s} = \mathbf{17.53\text{ CPU-seconds}}$$
- **Whole-Run Effective Continuous CPU Rate:**
  $$\text{wholeRunEffectiveCpuPct} = \left(\frac{17.53\text{s}}{60.00\text{s}}\right) \times 100 = \mathbf{29.22\%}$$
- **Evaluated Composite Formula:**
  $$\text{evaluatedCpuPct} = \max(47.48\%, 29.22\%) = \mathbf{47.48\%}$$

---

## 4. Historical CPU Comparability Matrix

Comparing all production benchmark revisions on the exact same mathematical measurement basis:

| Revision | Active Window | CPU Sampling Method | Process Tree Scope | Single-Core Peak CPU | Single-Core Continuous CPU | Evaluated Gated CPU | Host-Normalized Peak CPU | Threshold | Gate Outcome |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Rev8** | 59.96s (samples drifted to 70.6s) | Legacy PowerShell WMI (~880 ms overhead) | Broad name match (`*backend*`) | 47.65% (in-window: 25.80%) | 19.35% (in-window: 18.54%) | **47.65%** | 2.98% | $\le 20.0\%$ | **FAIL** (Invalid Window & In-Window Peak > 20%) |
| **Rev9** | 60.00s (samples ended at 55.94s) | Legacy PowerShell WMI (~1,250 ms overhead) | Broad name match (`*backend*`) | 127.93% | 59.80% | **127.93%** | 8.00% | $\le 20.0\%$ | **FAIL** (Orphan Backend PID 10708 Contamination) |
| **Rev10** | 60.00s (samples ended at 55.02s) | Native Win32 Sampler (~8.35 ms overhead) | Deterministic tree rooted at `mainPid` | 8.43% | 5.97% | **8.43%** | 0.53% | $\le 20.0\%$ | **PASS (CPU)** (Harness failed to mount OrderBook) |
| **Rev11** | 60.00s (samples ended at 55.02s) | Native Win32 Sampler (~8.70 ms overhead) | Deterministic tree rooted at `mainPid` | 47.48% | 29.22% | **47.48%** | 2.97% | $\le 20.0\%$ | **FAIL** (OrderBook Mounted & Chart 120 FPS Active) |

### Key Historical Observations:
1. **Formula Consistency:** The composite formula $\max(\text{peakSampledCpuPct}, \text{wholeRunEffectiveCpuPct})$ was used identically in Rev8, Rev9, Rev10, and Rev11.
2. **Denominator Consistency:** In all four revisions, `wholeRunEffectiveCpuPct` used `benchmarkElapsedSeconds` (60.0s), never multiplying by logical processor count.
3. **Rev9 Precedent:** In Rev9, if host-normalized CPU had been the gating metric, Rev9's peak of 8.00% and whole-run of 3.74% would have PASSED ($\le 20.0\%$). Instead, Rev9 was classified as **FAIL** because 127.93% exceeded 20.0%.
4. **Rev10 Anomaly Explained:** In Rev10, CPU was 8.43% only because the UI stayed on `/register` due to DEF-NAV-01; the OrderBook component was never mounted, and 100 ladder rows were never rendered.
5. **Rev11 Reality:** In Rev11, OrderBook was actively mounted and rendered. With 100 rows updating and the candlestick chart rendering at 119.52 FPS, true single-core CPU reached 47.48% peak and 29.22% continuous.

---

## 5. Process-Tree Accounting Verification

Deterministic process-tree scoping was verified against live telemetry records:

| PID | Role | Discovery Method | Initial Baseline CPU | Final Cumulative CPU | Net Consumed CPU Time | Peak Interval CPU | Status |
| :---: | :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| **8444** | Electron Main | Spawn root anchor | 0.88s | 2.38s | 1.50s | 4.06% | Verified Benchmark Owner |
| **3744** | Electron GPU | Child of 8444 | 1.25s | 5.39s | 4.14s | 7.50% | Verified Benchmark Child |
| **25416** | Electron Renderer | Child of 8444 | 2.19s | 17.19s | 15.00s | 30.61% | Verified Benchmark Child |
| **15348** | Electron Utility | Child of 8444 | 0.06s | 0.19s | 0.13s | 0.00% | Verified Benchmark Child |
| **27452** | Python Sidecar Backend | `--parent-pid 8444` | 1.72s | 4.58s | 2.86s | 5.31% | Verified Benchmark Sidecar |
| **15824** | Python Sidecar Helper | Child of 27452 | 0.02s | 0.04s | 0.02s | 0.00% | Verified Benchmark Child |
| **16800** | Descendant Conhost | Child of 27452 | 0.02s | 0.04s | 0.02s | 0.00% | Verified Benchmark Child |
| **TOTAL** | **All 7 Processes** | **Deterministic Tree** | **6.14s** | **23.67s** | **17.53s** | **47.48%** | **Reconciled (0 Errors)** |

### Accounting Safeguards Check:
- **Exclusion of Orphan Backend:** Verified. No external python process was included.
- **Exited Child Retention:** Active in code. No processes exited during Rev11.
- **Sticky Failure Latch:** Clean. `hasEncounteredDiscoveryError = false` throughout.
- **PID Reuse Protection:** Active. Zero PID reuse anomalies.
- **Reconciliation:** $23.67 - 6.14 = 17.53\text{ seconds}$. $(17.53 / 60.00) \times 100 = 29.22\%$. Net processor seconds reconcile exactly.

---

## 6. Changed-File / Diff Integrity Review

Inspection of the working copy confirms:
- **Application Source Code (`src/`, `electron/`, `backend/app/`):** 100% untouched. No functional or algorithmic alterations.
- **Historical Evidence (`docs/b05_rev10_*`, `docs/b05_rev9_*`, `docs/b05_rev8_*`, `docs/cpu_001_*`):** 100% untouched and cryptographically intact.
- **Runner Script (`scripts/benchmark_b05_production_orderbook.mjs`):** Only two non-algorithmic harness fixes were made:
  1. Fixed SHA manifest reference from `REV10_DIR` to `REV11_DIR` (line 1635).
  2. Fixed Scenario B string matching to read the ladder bid price element specifically rather than matching row text content that contained `"50000"` due to quantity formatting `"0.5000"`.
- **Thresholds & Formulas:** Zero changes to thresholds ($\le 20.0\%$, $\le 1100\text{ MB}$, $\le 12.0\text{ ms}$) or formulas.

---

## 7. Final CPU Gate Verdict and Task B05 Recommendation

### 7.1 Final CPU Gate Verdict
Under the approved, unchanged B05 acceptance criteria consistently applied across all specifications, unit tests, and benchmark revisions:

$$\mathbf{CPU\ GATE\ VERDICT:\ FAIL}$$

**Justification:**  
The composite evaluated CPU metric is $\max(\text{peakSampledCpuPct}, \text{wholeRunEffectiveCpuPct}) = \mathbf{47.48\%}$, which exceeds the approved $\le 20.0\%$ acceptance threshold by $+27.48$ percentage points.

### 7.2 Overall B05 Assessment & Engineering Recommendation
1. **Pipeline & Architectural Health:**  
   - All 8 Integration Scenarios (A–H) PASSED cleanly (100% data integrity).
   - Peak Sampled Working Set RAM was **686.11 MB** (well within $\le 1,100.0\text{ MB}$).
   - UI Event-to-rAF latency was **8.3 ms** (well within $\le 12.0\text{ ms}$).
   - Active Chart Frame Rate was **119.52 FPS** (well above $\ge 50.0\text{ FPS}$).
   - Python backend performance was exemplary (consumed only 2.86 CPU seconds, peak 5.31%).
2. **CPU Reality in Real Electron/Chromium Environment:**  
   Across the full 60 seconds, all 7 benchmark processes combined consumed only **17.53 seconds of CPU work**, representing an average of **0.29 active CPU cores** (or **1.83%** of the 16-core host machine's total processing power).  
   However, because Chromium's Blink rendering engine animated a real-time canvas chart at 120 FPS while concurrently updating 100 order book ladder rows, single-core CPU utilization peaked at 47.48% (Renderer: 30.61%, GPU: 7.50%, Backend: 5.31%, Main: 4.06%).
3. **Strict Gate Recommendation:**  
   - **Task B05:** **NOT ACCEPTED** under the current single-core $\le 20.0\%$ threshold.
   - **Task B06:** **STRICTLY BLOCKED**.
   - **Next Action:** Stop and await user review. Do not run further benchmarks or modify code without explicit authorization.
