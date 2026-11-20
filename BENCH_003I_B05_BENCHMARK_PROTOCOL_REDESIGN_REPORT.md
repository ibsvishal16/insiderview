# BENCH-003I B05 — Benchmark Protocol Redesign & Measurement Validity Plan

**Document Reference:** `BENCH_003I_B05_BENCHMARK_PROTOCOL_REDESIGN_REPORT.md`  
**Execution Timestamp:** 2026-11-19T22:45:00+05:30  
**Target Environment:** Windows 11 Enterprise (x64), 16 Logical Processors, 11th Gen Intel(R) Core(TM) i7-11800H @ 2.30GHz, Electron 35.0.0, Node.js v22.13.0, Chromium 134.0.6998.33  
**Audit Context:** Resolution of Methodological Defects Identified in [BENCH-003F](file:///E:/Insiderview-Desktop/BENCH_003F_B05_CPU_MEASUREMENT_RECONCILIATION_REPORT.md), [BENCH-003G](file:///E:/Insiderview-Desktop/BENCH_003G_B05_CPU_DIAGNOSTIC_REPEATABILITY_REPORT.md), and [BENCH-003H](file:///E:/Insiderview-Desktop/BENCH_003H_B05_STATISTICAL_INTEGRITY_AUDIT_REPORT.md)  
**Mandate:** Authoritative Redesign of the B05 Benchmark Protocol, Execution Architecture, Statistical Framework, Environment Telemetry, and Acceptance Gating  
**Production Code Status:** 100% UNTOUCHED (ZERO CODE MODIFICATIONS)  
**Official B05 Acceptance Standard:** $\le 20.0\%$ Single-Core Equivalent Composite CPU (STRICTLY PRESERVED & UNCHANGED)  

---

## 1. Executive Summary & Defect Remediation Objectives

Across the diagnostic investigations BENCH-003F, BENCH-003G, and BENCH-003H, four fundamental methodological vulnerabilities were uncovered in the historical B05 benchmark harness:

1. **Serial Time-in-Run Confounding (BENCH-003G/H):** Executing multiple trials sequentially in a single long-lived Electron process without restarts or randomization caused heap accumulation, Redux store growth, V8 GC backlog, and OS thread drift to confound configuration comparisons.
2. **Profiler Overhead Confounding (BENCH-003F/G/H):** Running the Chrome DevTools Protocol (CDP) V8 CPU profiler during official measurement and attempting to subtract a "presumed overhead" across uncooled serial trials produced invalid artifacts (e.g. $-18\%$ CPU).
3. **Statistical Inadequacy & False Extrapolations (BENCH-003G/H):** The historical protocol relied on single-run 10s slices, misapplied normal $z=2.0$ multipliers to small samples ($N=5$) rather than Student's $t$ ($\nu=4, t=2.776$), and improperly applied $\frac{1}{\sqrt{6}}$ variance scaling to non-independent, auto-correlated time-series data.
4. **Hardware Telemetry Void & Thermal Over-Interpretation (BENCH-003H):** Thermal throttling was asserted as an established root cause without logging CPU operating frequencies, core temperatures, or Windows throttling limits.

### Remediation Objectives

This protocol redesign establishes a scientifically defensible, statistically sound, and reproducible benchmarking harness:
- **Strict Process Isolation:** Every benchmark trial executes in a freshly spawned Electron and Python backend instance with an isolated temporary profile and database.
- **Counterbalanced Execution Sequencing:** Multi-configuration comparisons employ Latin-Square or block-randomized trial sequencing to prevent time-in-run bias.
- **Dual-Mode Separation:** Official B05 certification is restricted to pure native Win32 sampling; diagnostic CDP/V8 profiling is segregated into a non-gating diagnostic mode.
- **Measured Environmental Preconditions & Cool-Down:** Enforces dynamic cool-down based on measured Windows Processor Performance counters rather than arbitrary sleep timers.
- **Formal Small-Sample Statistical Rigor:** Uses Student's $t$-distribution, objective Grubbs' outlier criteria, and explicit hypothesis tests rather than fixed uncertainty assumptions.
- **Separation of Component Telemetry:** Formally records and reports Main, Renderer, GPU, Utility, and Backend CPU alongside the composite process tree.

```
┌────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┐
│                                  B05 PROTOCOL REDESIGN ARCHITECTURE OVERVIEW                                           │
├────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┤
│                                                                                                                        │
│   ┌─────────────────────┐      ┌─────────────────────────┐      ┌──────────────────────┐      ┌────────────────────┐   │
│   │  Preflight Gates    │ ───► │  Fresh Isolated Process │ ───► │  Controlled Replay   │ ───► │ Native Win32 Track │   │
│   │  (AC, CPU, RAM, UI) │      │  (Electron + DB + Py)   │      │  (60s @ 29 Hz stream)│      │ (500ms Sub-ms API) │   │
│   └─────────────────────┘      └─────────────────────────┘      └──────────────────────┘      └────────────────────┘   │
│                                                                                                          │             │
│   ┌─────────────────────┐      ┌─────────────────────────┐      ┌──────────────────────┐                 │             │
│   │ Acceptance Verdict  │ ◄─── │ Small-Sample Statistics │ ◄─── │ Dynamic Cool-Down    │ ◄───────────────┘             │
│   │ (≤20.0% Single-Core)│      │ (Student's t, N ≥ 5)    │      │ (% Performance Limit)│                               │
│   └─────────────────────┘      └─────────────────────────┘      └──────────────────────┘                               │
│                                                                                                                        │
└────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┘
```

---

## 2. Review of Existing Measurement Infrastructure

The existing measurement infrastructure was audited across [`scripts/benchmark_b05_production_orderbook.mjs`](file:///E:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs), [`scripts/process_tree_telemetry.mjs`](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs), and [`scripts/native_process_sampler.py`](file:///E:/Insiderview-Desktop/scripts/native_process_sampler.py).

### Current Architecture Breakdown

```
┌────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┐
│                                  EXISTING TELEMETRY ARCHITECTURE & DEFECT MATRIX                                       │
├────────────────────────────┬──────────────────────────────────────────────────────────┬────────────────────────────────┤
│ Subsystem                  │ Current Implementation                                   │ Identified Defect / Weakness   │
├────────────────────────────┼──────────────────────────────────────────────────────────┼────────────────────────────────┤
│ Native Process Sampler     │ Persistent Python stdio worker running Win32 APIs via    │ Excellent sampling speed       │
│                            │ ctypes (GetProcessTimes, GetProcessMemoryInfo).          │ (<1ms), but lacked system-wide │
│                            │                                                          │ performance counter logging.   │
├────────────────────────────┼──────────────────────────────────────────────────────────┼────────────────────────────────┤
│ Process Tree Discovery     │ Toolhelp32Snapshot + NtQueryInformationProcess (PEB      │ Robust recursive discovery,    │
│                            │ command line reading for Python sidecar linking).        │ but runs only at startup; missed│
│                            │                                                          │ mid-run spawned utility procs. │
├────────────────────────────┼──────────────────────────────────────────────────────────┼────────────────────────────────┤
│ Process Classification     │ classifyProcessRole() checks process name and command    │ Accurate categorization, but   │
│                            │ line flags (--type=renderer, --type=gpu-process, etc.).  │ per-role CPU was aggregated    │
│                            │                                                          │ into tree without full reporting│
├────────────────────────────┼──────────────────────────────────────────────────────────┼────────────────────────────────┤
│ Sampling Interval & Loop   │ runDriftCompensatedSamplingLoop() uses periodic 2s/5s    │ 5s interval is too coarse for  │
│                            │ sleep with drift compensation against monotonic clock.   │ capturing transient peaks; 500ms│
│                            │                                                          │ cadence is required.           │
├────────────────────────────┼──────────────────────────────────────────────────────────┼────────────────────────────────┤
│ Exited Process Accounting  │ Retains cumulative CPU-seconds of exited children via    │ Sound logic, but relies on     │
│                            │ this.cumulativeExitedCpuSeconds.                         │ timely process exit detection. │
├────────────────────────────┼──────────────────────────────────────────────────────────┼────────────────────────────────┤
│ V8/CDP Profiling           │ Optional Profiler.start / Profiler.stop via CDP session  │ Confounded CPU measurements    │
│                            │ during the measurement window.                           │ when combined with acceptance. │
└────────────────────────────┴──────────────────────────────────────────────────────────┴────────────────────────────────┤
```

### Detailed Component Evaluation

1. **Renderer CPU Measurement:**
   - Identified via command-line argument `--type=renderer`.
   - Sampled using Win32 `GetProcessTimes` (`KernelTime` + `UserTime`).
   - *Limitation:* In multi-tab or iframe setups, secondary renderers could be misclassified if discovery does not inspect tab URLs. In the current Insiderview architecture, exactly one main window renderer exists.
2. **Main Process CPU Measurement:**
   - Identified as root Electron process PID (spawning process).
   - Sampled directly via `GetProcessTimes`.
3. **GPU Process CPU Measurement:**
   - Identified via `--type=gpu-process`.
   - Captures Chromium compositor and DirectX hardware-acceleration CPU overhead.
4. **Python Backend CPU Measurement:**
   - Discovered by scanning for Python executables whose PEB command line explicitly includes `--parent-pid <mainPid>`.
   - Prevents attaching to unrelated background Python instances on the developer workstation.
5. **Recursive Process-Tree Aggregation:**
   - Aggregates delta CPU seconds across all verified descendant processes:
     $$\Delta\text{CpuSec}_{\text{tree}} = \sum_{p \in \text{TrackedPIDs}} (\text{CpuSec}_{p}(t_k) - \text{CpuSec}_{p}(t_{k-1}))$$
   - Effective single-core equivalent rate:
     $$\text{Tree CPU \%} = \frac{\Delta\text{CpuSec}_{\text{tree}}}{\Delta t_{\text{wall}}} \times 100$$
6. **Win32 Sampling Implementation:**
   - Direct stdio communication with `native_process_sampler.py` eliminates process-spawning overhead and PowerShell WMI latency (reducing sample overhead from $>350\text{ms}$ to $<1.2\text{ms}$).

---

## 3. Independent Benchmark Trial Protocol Design

To eliminate the serial time-in-run bias, heap retention, and thermal drift proved in BENCH-003H, all future benchmark runs must adhere to an **Isolated, Counterbalanced Multi-Trial Protocol**.

### Core Execution Isolation Principles

```mermaid
flowchart TD
    subgraph Trial Lifecycle [Isolated Trial Execution Lifecycle]
        P1["1. Environmental Preflight Gates (AC Power, Baseline CPU < 5%, % Perf Limit = 100%)"] --> P2["2. Dynamic Thermal Settle (Wait for Clock & Throttling Reset)"]
        P2 --> P3["3. Spawn Fresh Backend Process (Isolated SQLite DB & Socket)"]
        P3 --> P4["4. Spawn Fresh Electron Instance (Isolated Temp User Data Directory)"]
        P4 --> P5["5. CDP Mount & Auth Gate Verification (OrderBook 100 Rows, Chart Live)"]
        P5 --> P6["6. Controlled Warm-Up Period (10.0s Settle @ Low Event Rate)"]
        P6 --> P7["7. Authoritative 60.0s Benchmark Run (25 Hz OB + 4 Hz Candle = 1,740 Events)"]
        P7 --> P8["8. Capture Final State & Terminate Process Tree (SIGTERM -> SIGKILL)"]
        P8 --> P9["9. Database & Sandbox Cleanup"]
    end
```

### Protocol Specifications

1. **Fresh Electron Process per Trial:**
   - Never execute multiple trials inside a single running Electron instance.
   - Each trial spawns a brand new Electron process using a unique temporary user-data directory (`--user-data-dir=%TEMP%\insiderview_bench_<uuid>`).
   - Immediately following trial completion and telemetry flush, the entire process tree is terminated, verified dead via `OpenProcess`, and the temporary user-data directory is recursively deleted.
2. **Fresh Backend Process & Isolated Database:**
   - Each trial provisions a clean, ephemeral SQLite database seeded with standard test instruments and accounts.
   - The Python backend sidecar is spawned afresh for each trial, bound to a dynamically allocated loopback port.
3. **Controlled Warm-Up Period (10.0 Seconds):**
   - After UI mount and workspace authentication, the harness injects a 10.0-second low-rate warm-up stream (2 Hz OrderBook updates).
   - This allows V8 Just-In-Time (JIT) compilation, React fiber initialization, and WebGL shader pipeline compilation to reach steady state before official sampling begins.
   - Telemetry recorded during warm-up is strictly sequestered from official scoring.
4. **Authoritative 60-Second Measurement Window:**
   - All acceptance-gating benchmarks must run for **exactly 60.0 wall-clock seconds**.
   - Short 10-second slices are permitted for rapid developer diagnostics only, and must be clearly labeled as non-gating exploratory tests.
   - 60 seconds delivers 1,500 OrderBook updates (at 25 Hz) + 240 Candlestick updates (at 4 Hz) = **1,740 total events**, ensuring adequate temporal averaging over V8 garbage collection intervals.
5. **Workload Determinism & Replay Fidelity:**
   - Replay data is generated from a seeded pseudo-random sequence (PRNG) guaranteeing identical price paths, bid/ask depth distributions, and tick sizes across all trials and configurations.
   - OrderBook depth is locked at **50 bids + 50 asks (100 total rows)**.
   - UI window dimensions are fixed to $1920 \times 1080$ at $1.0\times$ device pixel ratio.
6. **Trial Order Counterbalancing (Latin-Square / Block Randomization):**
   - When evaluating $K$ configurations (e.g. $A = \text{Baseline}$, $B = \text{Candidate Optimization}$):
   - Never run all trials of $A$ followed by all trials of $B$.
   - Execute in balanced blocks: e.g. for $N=10$ trials across 2 configurations, use alternating blocks:
     $$\text{Sequence: } A_1 \rightarrow B_1 \rightarrow B_2 \rightarrow A_2 \rightarrow A_3 \rightarrow B_3 \rightarrow B_4 \rightarrow A_4 \rightarrow A_5 \rightarrow B_5$$
   - This distributes any background OS drift or thermal shifts equally across both test arms.
7. **Dynamic Environmental Recovery (Measured Cool-Down):**
   - Rather than an arbitrary fixed pause (e.g. 5 seconds), the runner enforces a dynamic post-trial settle loop:
     1. Sample system-wide background CPU.
     2. Sample `\Processor Information(_Total)\% Performance Limit`.
     3. Sample `\Processor Information(_Total)\% Processor Performance`.
     4. Wait until background CPU $< 5.0\%$ and `% Performance Limit == 100%` for at least 3 consecutive seconds (timeout: 45s).
8. **Feasibility of Environmental Controls on Windows:**
   - *Feasible & Enforced:* AC power verification (`ACLineStatus == 1`), Windows Power Scheme verification (High Performance / Balanced), process-tree isolation, clean temporary profile creation, background process CPU gating, window geometry locking.
   - *Infeasible to Guarantee on Windows:* Core temperature reading via user-mode ACPI (blocked by OEM BIOS), OS thread quantum scheduling (15.6ms standard quantum), Windows Defender / Antimalware background scans (mitigated by preflight gating, but cannot be disabled without admin/security policy override).

---

## 4. Authoritative CPU Measurement Methodology

### Metric Definitions & Governing Formulas

The authoritative B05 benchmark must record and report CPU consumption at both the individual process level and the aggregate process tree level.

#### Primary Mathematical Definitions

1. **Individual Process CPU Delta ($\Delta\text{CpuSec}_p$):**
   For process $p$ over sampling interval $[t_{k-1}, t_k]$:
   $$\Delta\text{CpuSec}_p(t_k) = \max\left(0, \left(\text{KernelTime}_p(t_k) + \text{UserTime}_p(t_k)\right) - \left(\text{KernelTime}_p(t_{k-1}) + \text{UserTime}_p(t_{k-1})\right)\right)$$
2. **Interval Wall-Clock Duration ($\Delta t_k$):**
   Measured via high-resolution monotonic timer (`performance.now()` in Node.js or `QueryPerformanceCounter` in Win32):
   $$\Delta t_k = \frac{\text{Timestamp}(t_k) - \text{Timestamp}(t_{k-1})}{1000} \quad [\text{seconds}]$$
3. **Interval Single-Core Equivalent CPU %:**
   For any process or aggregate process tree:
   $$\text{CpuPct}_{\text{SCE}}(t_k) = \left(\frac{\Delta\text{CpuSec}(t_k)}{\Delta t_k}\right) \times 100$$
4. **Host-Normalized CPU %:**
   Normalized across all $M$ logical processors ($M = 16$ on target host):
   $$\text{CpuPct}_{\text{Host}}(t_k) = \frac{\text{CpuPct}_{\text{SCE}}(t_k)}{M} = \frac{\Delta\text{CpuSec}(t_k)}{\Delta t_k \times M} \times 100$$
5. **Whole-Run Effective CPU Rate:**
   Across the active benchmark window from $t_{\text{start}}$ to $t_{\text{end}}$ ($T_{\text{active}} \approx 60.0\text{s}$):
   $$\text{WholeRunEffectiveCpuPct} = \left(\frac{\text{Total Net Consumed CPU Seconds} + \text{Cumulative Exited Process CPU Seconds}}{T_{\text{active}}}\right) \times 100$$
6. **Peak Sampled Interval CPU Rate:**
   The maximum observed single-core equivalent CPU percentage across all valid sub-intervals of duration $\Delta t \ge 1.0\text{s}$:
   $$\text{PeakSampledCpuPct} = \max_{k} \left(\text{CpuPct}_{\text{SCE}}(t_k)\right)$$

### Official B05 Single-Core-Equivalent Acceptance Metric

The official B05 acceptance criteria established in DEF-CPU-02 is **STRICTLY PRESERVED AND UNCHANGED**:

$$\mathbf{\text{Evaluated Composite CPU \%} = \max\left(\text{PeakSampledCpuPct}, \text{WholeRunEffectiveCpuPct}\right)}$$

$$\mathbf{\text{Acceptance Condition: } \text{Evaluated Composite CPU \%} \le 20.0\% \quad (\text{Single-Core Equivalent})}$$

### Comprehensive Metric Reporting Schema

For every trial, the benchmark must output an immutable telemetry record containing:

| Architectural Role | Metric Field | Units | Sampling Method | Reporting Scope |
| :--- | :--- | :---: | :---: | :---: |
| **Electron Renderer** | Continuous Average CPU | % SCE | Win32 `GetProcessTimes` | Whole-Run Effective ($60\text{s}$) |
| **Electron Renderer** | Peak Sampled Interval CPU | % SCE | 1.0s Sub-Interval | Maximum Transient Interval |
| **Electron Renderer** | Net Consumed CPU Time | Seconds | Win32 `GetProcessTimes` | Cumulative Active Seconds |
| **Electron Main** | Continuous Average CPU | % SCE | Win32 `GetProcessTimes` | Whole-Run Effective ($60\text{s}$) |
| **Electron GPU** | Continuous Average CPU | % SCE | Win32 `GetProcessTimes` | Whole-Run Effective ($60\text{s}$) |
| **Python Sidecar** | Continuous Average CPU | % SCE | Win32 `GetProcessTimes` | Whole-Run Effective ($60\text{s}$) |
| **Process Tree (Total)** | **Evaluated Composite CPU** | **% SCE** | **Composite Gate Metric** | **$\max(\text{Peak}, \text{WholeRun})$** |
| **Process Tree (Total)** | Whole-Run Effective CPU | % SCE | Aggregate Boundary Delta | Whole-Run Effective ($60\text{s}$) |
| **Process Tree (Total)** | Host-Normalized CPU | % Host | Aggregate / 16 Cores | Whole-Run Effective ($60\text{s}$) |
| **Physical Memory** | Peak Working Set RAM | MB | Win32 `GetProcessMemoryInfo` | Peak Sampled Aggregate |
| **Display Pipeline** | Mean Frame Rate & 1% Low | FPS | `requestAnimationFrame` loop | Active 60s Window |

---

## 5. Profiling Separation Architecture

To prevent the measurement distortion documented in BENCH-003F, G, and H, benchmarking and profiling are permanently split into **two strictly disjoint execution modes**:

```
┌────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┐
│                                       BENCHMARK MODE SEPARATION FRAMEWORK                                              │
├─────────────────────────────────────────────────┬──────────────────────────────────────────────────────────────────────┤
│ MODE 1: OFFICIAL B05 ACCEPTANCE MODE            │ MODE 2: DIAGNOSTIC PROFILING MODE                                    │
├─────────────────────────────────────────────────┼──────────────────────────────────────────────────────────────────────┤
│ • PURPOSE: Formal acceptance gate certification │ • PURPOSE: Hotspot diagnosis, flame graphs, call-tree analysis      │
│ • V8/CDP PROFILER: STRICTLY DISABLED            │ • V8/CDP PROFILER: ACTIVE (Profiler.enable / Profiler.start)         │
│ • INSTRUMENTATION: 100% Native Win32 sampling   │ • SAMPLING OVERHEAD: Accepted and disclosed as diagnostic overhead   │
│ • SAMPLING CADENCE: 1.0-second intervals        │ • REPORTING: Call trees, top functions, JS execution %              │
│ • ACCEPTANCE GATING: AUTHORITATIVE & BINDING    │ • ACCEPTANCE GATING: STRICTLY FORBIDDEN (NON-GATING ONLY)            │
│ • OVERHEAD ADJUSTMENTS: ZERO (NO SUBTRACTIONS)  │ • OVERHEAD ADJUSTMENTS: N/A (Exploratory only)                       │
└─────────────────────────────────────────────────┴──────────────────────────────────────────────────────────────────────┘
```

> [!CAUTION]
> **Zero Profiler Overhead Subtraction Rule:**  
> Under no circumstances may an acceptance report estimate profiler overhead and subtract it from a profiled run to calculate acceptance. Official acceptance runs must execute with profiling entirely absent.

---

## 6. Statistical Design & Decision Framework

### Multi-Trial Requirements

1. **Sample Size:**
   - Every official evaluation must execute a minimum of **$N = 5$ independent 60-second trials** per configuration.
   - For high-stakes certification (e.g. final B05 release gating), **$N = 7$ trials** is strongly recommended to increase statistical power.
2. **Reported Summary Statistics:**
   For every configuration and metric:
   - Arithmetic Mean: $\bar{x}$
   - Sample Median: $\tilde{x}$
   - Minimum ($\min$) and Maximum ($\max$)
   - Peak-to-Trough Range: $R = \max - \min$
   - Unbiased Sample Standard Deviation ($ddof = 1$): $s = \sqrt{\frac{1}{N-1}\sum_{i=1}^N (x_i - \bar{x})^2}$
   - Standard Error of the Mean: $SE = \frac{s}{\sqrt{N}}$
   - Relative Standard Deviation / Coefficient of Variation: $CV = \frac{s}{\bar{x}} \times 100\%$

### Confidence Intervals via Student's $t$-Distribution

Because sample sizes are small ($N < 30$), the Gaussian $z$-multiplier ($z=1.96 \approx 2.0$) is strictly prohibited. Confidence intervals must use the two-tailed critical values of Student's $t$-distribution with $\nu = N - 1$ degrees of freedom:

- For $N = 5$ ($\nu = 4$): $t_{0.975, 4} = \mathbf{2.7764}$
- For $N = 7$ ($\nu = 6$): $t_{0.975, 6} = \mathbf{2.4469}$

1. **Confidence Interval for the Population Mean ($\mu$):**
   $$CI_{95\%}(\mu) = \left[ \bar{x} - t_{0.975, \nu} \frac{s}{\sqrt{N}}, \quad \bar{x} + t_{0.975, \nu} \frac{s}{\sqrt{N}} \right]$$
2. **Prediction Interval for an Individual Trial ($X_{\text{new}}$):**
   $$PI_{95\%}(X_{\text{new}}) = \left[ \bar{x} - t_{0.975, \nu} s \sqrt{1 + \frac{1}{N}}, \quad \bar{x} + t_{0.975, \nu} s \sqrt{1 + \frac{1}{N}} \right]$$

### Objective Outlier Handling Protocol

Outlier rejection must be automated, objective, and auditable:
- Apply **Grubbs' Test** at significance level $\alpha = 0.05$:
  $$G = \frac{\max_i |x_i - \bar{x}|}{s}$$
  For $N=5$, critical value $G_{\text{crit}} = 1.671$. For $N=7$, $G_{\text{crit}} = 1.938$.
- An outlier may be discarded **only if**:
  1. $G > G_{\text{crit}}$, AND
  2. The environmental logs indicate an external disturbance (e.g. background CPU $> 10\%$, `% Performance Limit < 90%`, or dropped frames).
- If discarded, the trial must be replaced by an additional fresh trial so $N$ is maintained, and both the discarded and replacement trial records must be archived in the final report.

### Decision Criteria for Optimization Significance

When comparing Configuration $A$ (Baseline) against Configuration $B$ (Optimized):
1. **Hypothesis Testing:** Perform a two-tailed Welch's $t$-test (unpooled variances) at $\alpha = 0.05$.
2. **Demonstrated Optimization Effect:** Declared **ONLY IF**:
   - The difference in means $\Delta\bar{x} = \bar{x}_A - \bar{x}_B$ is statistically significant ($p < 0.05$), AND
   - The absolute effect size $|\Delta\bar{x}|$ exceeds the combined 95% confidence interval half-width:
     $$|\Delta\bar{x}| > \sqrt{SE_A^2 + SE_B^2} \times t_{\text{crit}}$$
3. **Inconclusive Result (Noise Floor):**
   - If $p \ge 0.05$ or $|\Delta\bar{x}|$ is less than the measurement uncertainty, the result must be formally classified as **"INCONCLUSIVE — VARIATION WITHIN MEASUREMENT NOISE FLOOR"**.
   - No performance regression or improvement may be claimed based on noise-dominated variations.

---

## 7. Thermal & Environmental Telemetry Architecture

Based on empirical testing performed on the target Windows 11 host (Intel Core i7-11800H), the following native environmental telemetry mechanisms are integrated into the benchmark runner:

```
┌────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┐
│                                   WINDOWS HARDWARE TELEMETRY FEASIBILITY MATRIX                                        │
├──────────────────────────┬─────────────────────────────────────────────────┬───────────┬───────────────────────────────┤
│ Metric                   │ Native Windows API / Counter                    │ Supported │ Implementation Method         │
├──────────────────────────┼─────────────────────────────────────────────────┼───────────┼───────────────────────────────┤
│ AC Power Connection      │ kernel32!GetSystemPowerStatus (ACLineStatus)    │ YES       │ Direct Win32 call via ctypes  │
├──────────────────────────┼─────────────────────────────────────────────────┼───────────┼───────────────────────────────┤
│ Battery Charge %         │ kernel32!GetSystemPowerStatus (BatteryPercent)  │ YES       │ Direct Win32 call via ctypes  │
├──────────────────────────┼─────────────────────────────────────────────────┼───────────┼───────────────────────────────┤
│ Windows Power Plan       │ powercfg /getactivescheme                       │ YES       │ Subprocess exec / Win32 API   │
├──────────────────────────┼─────────────────────────────────────────────────┼───────────┼───────────────────────────────┤
│ Relative CPU Frequency   │ \Processor Information(_Total)\% Processor Perf │ YES       │ Native PDH / Performance Count│
├──────────────────────────┼─────────────────────────────────────────────────┼───────────┼───────────────────────────────┤
│ CPU Throttling Limit     │ \Processor Information(_Total)\% Perf Limit     │ YES       │ Native PDH / Performance Count│
├──────────────────────────┼─────────────────────────────────────────────────┼───────────┼───────────────────────────────┤
│ System Processor Utility │ \Processor Information(_Total)\% Processor Util │ YES       │ Native PDH / Performance Count│
├──────────────────────────┼─────────────────────────────────────────────────┼───────────┼───────────────────────────────┤
│ GPU Engine Load %        │ \GPU Engine(*)\Utilization Percentage           │ YES       │ Native PDH / Performance Count│
├──────────────────────────┼─────────────────────────────────────────────────┼───────────┼───────────────────────────────┤
│ Core Temperatures (°C)   │ root/wmi:MSAcpi_ThermalZoneTemperature          │ NO        │ Infeasible (ACPI unsupported) │
└──────────────────────────┴─────────────────────────────────────────────────┴───────────┴───────────────────────────────┤
```

### Telemetry Implementation Guidelines

1. **Operating Frequency Tracking:**
   Log `\Processor Information(_Total)\% Processor Performance` at 1.0 Hz throughout the trial:
   $$\text{Estimated Operating Frequency (GHz)} = 2.304\text{ GHz} \times \left(\frac{\%\text{ Processor Performance}}{100}\right)$$
2. **Thermal / Power Throttling Detection:**
   Log `\Processor Information(_Total)\% Performance Limit` at 1.0 Hz:
   - If `% Performance Limit == 100%`: System is operating at full thermal and power budget.
   - If `% Performance Limit < 100%`: Windows power management has clamped processor performance due to thermal or electrical current limits.
3. **Core Temperature Causality Disclaimer:**
   Because `MSAcpi_ThermalZoneTemperature` is not supported on standard user-mode Windows without third-party kernel drivers, **core temperature in °C cannot be directly sampled**.
   *Mandatory Policy:* The report must explicitly document that thermal causality is an unverified hypothesis if temperature sensors are inaccessible, and must rely strictly on verified `% Performance Limit` and `% Processor Performance` counters to detect throttling.

---

## 8. Benchmark Readiness Gates (Preflight Enforcement)

Before any workload replay or official sampling commences, the runner executes a strict, automated **Preflight Gate Check**. If any single check fails, the benchmark **aborts immediately (FAIL-CLOSED)**:

```mermaid
flowchart TD
    G1{"1. Host AC Power Gate\n(ACLineStatus == 1?)"} -->|No| FAIL["ABORT BENCHMARK\n(Fail-Closed)"]
    G1 -->|Yes| G2{"2. Background Settle Gate\n(System CPU < 5%, % Limit = 100%?)"}
    G2 -->|No| FAIL
    G2 -->|Yes| G3{"3. Clean Workspace Gate\n(No Orphan Electron/Python PIDs?)"}
    G3 -->|No| FAIL
    G3 -->|Yes| G4{"4. Fresh Process Spawn Gate\n(New Electron + Python DB Mounted?)"}
    G4 -->|No| FAIL
    G4 -->|Yes| G5{"5. UI Layout & Component Gate\n(OrderBook Mounted, 100 Rows Active?)"}
    G5 -->|No| FAIL
    G5 -->|Yes| G6{"6. Auth & Splash Bypass Gate\n(Main UI Active, Zero Dialogs?)"}
    G6 -->|No| FAIL
    G6 -->|Yes| G7{"7. Sampler Health Gate\n(Sub-ms Sampler Ready, 0 Tree Errors?)"}
    G7 -->|No| FAIL
    G7 -->|Yes| START["PROCEED TO WARM-UP & 60s BENCHMARK"]
```

### Detailed Gate Specifications

| Gate ID | Check Name | Evaluation Condition | Abort Action |
| :--- | :--- | :--- | :--- |
| **GATE-01** | **Host Power Gate** | `GetSystemPowerStatus().ACLineStatus == 1` | Abort. Benchmarks must never run on battery power. |
| **GATE-02** | **Host Idle Gate** | System total CPU $< 5.0\%$ for 3 continuous seconds | Abort or wait. Workstation has heavy background tasks. |
| **GATE-03** | **Throttling Reset Gate** | `\Processor Information(_Total)\% Performance Limit == 100%` | Abort or wait for thermal recovery. Processor is throttled. |
| **GATE-04** | **Process Isolation Gate** | Zero lingering `electron.exe` or `python.exe` benchmark PIDs | Abort. Force-kill orphans before retrying. |
| **GATE-05** | **UI Mount Gate** | `document.querySelectorAll('[data-testid^="orderbook-bid-row-"]').length == 50` AND `asks.length == 50` | Abort. OrderBook ladder is not fully mounted or truncated. |
| **GATE-06** | **Chart Visibility Gate** | Candlestick canvas element dimensions $> 400 \times 300\text{px}$ | Abort. Chart component is missing or collapsed. |
| **GATE-07** | **Workload Source Gate** | Seeded PRNG stream generator verified loaded | Abort. Stream generator missing from window context. |
| **GATE-08** | **Native Sampler Gate** | `NativeProcessSamplerClient.ping()` returns $\le 5\text{ms}$ | Abort. Native sampler stdio worker is unresponsive. |

---

## 9. Implementation Changes Required in the Harness

To operationalize this redesigned protocol, the following concrete modifications are planned for the benchmark scripts:

### 1. `scripts/native_process_sampler.py` Enhancements
- Integrate Windows Performance Counter collection (`pdh.dll`) via ctypes to sample:
  - `\Processor Information(_Total)\% Processor Performance`
  - `\Processor Information(_Total)\% Performance Limit`
  - `\GPU Engine(*)\Utilization Percentage`
- Add `GetSystemPowerStatus` query to the initial `discover` action payload.

### 2. `scripts/process_tree_telemetry.mjs` Enhancements
- Modify `runDriftCompensatedSamplingLoop` to support a faster sampling frequency ($1.0\text{s}$ interval instead of $5.0\text{s}$) with sub-millisecond native sampler calls.
- Break down the aggregated metrics in `getCpuSummary` to expose distinct per-role objects:
  ```json
  {
    "rendererCpu": { "continuousPct": 21.4, "peakIntervalPct": 26.2, "netCpuSec": 12.84 },
    "mainCpu": { "continuousPct": 2.1, "peakIntervalPct": 3.4, "netCpuSec": 1.26 },
    "gpuCpu": { "continuousPct": 4.8, "peakIntervalPct": 6.1, "netCpuSec": 2.88 },
    "pythonBackendCpu": { "continuousPct": 1.9, "peakIntervalPct": 2.5, "netCpuSec": 1.14 },
    "processTreeComposite": { "continuousPct": 30.2, "peakIntervalPct": 38.2, "evaluatedGateCpuPct": 38.2 }
  }
  ```

### 3. Dedicated Trial Orchestrator: `scripts/benchmark_b05_trial_runner.mjs`
- Create a modern multi-trial harness implementing:
  - Trial loop spawning a fresh Electron + Python instance per run.
  - Automatic sandbox folder provisioning and cleanup (`%TEMP%\insiderview_bench_<trial_id>`).
  - Preflight gate checks (Gates 01 through 08).
  - Dynamic cool-down loop evaluating `% Performance Limit` and system CPU.
  - Counterbalanced trial sequencing ($A \rightarrow B \rightarrow B \rightarrow A \dots$).
  - Statistical aggregation module computing Student's $t$ confidence intervals, Grubbs' test, and Welch's $t$-test.

---

## 10. Execution Plan & Non-Acceptance Certification Boundary

### Proposed Execution Phases

```
┌────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┐
│                                       PROPOSED BENCHMARK EXECUTION ROADMAP                                             │
├───────────────────┬────────────────────────────────────────────────────────────────────────────────────────────────────┤
│ Phase 1 (Current) │ Protocol Redesign & Validity Plan Authoring (BENCH-003I) — COMPLETED                              │
├───────────────────┼────────────────────────────────────────────────────────────────────────────────────────────────────┤
│ Phase 2 (Future)  │ Harness Implementation: Update native sampler with PDH counters & author trial orchestrator       │
├───────────────────┼────────────────────────────────────────────────────────────────────────────────────────────────────┤
│ Phase 3 (Future)  │ Dry-Run Verification: Execute 2 dry-run isolated trials to confirm preflight gates and clean teardown│
├───────────────────┼────────────────────────────────────────────────────────────────────────────────────────────────────┤
│ Phase 4 (Future)  │ Formal B05 Candidate Certification: Execute 5 isolated 60s trials of current production code      │
├───────────────────┼────────────────────────────────────────────────────────────────────────────────────────────────────┤
│ Phase 5 (Future)  │ Independent B05 Certification Audit & Gate Ruling (≤ 20.0% Single-Core Equivalent)                │
└───────────────────┴────────────────────────────────────────────────────────────────────────────────────────────────────┘
```

> [!IMPORTANT]
> **Strict Non-Acceptance Certification Boundary:**  
> This document represents an architectural protocol redesign and measurement validity plan only.
> 1. **Zero Benchmark Execution:** No benchmarks have been executed in this turn.
> 2. **Zero Code Modifications:** Production code remains completely untouched.
> 3. **Acceptance Threshold Preserved:** The official B05 composite CPU acceptance threshold ($\le 20.0\%$ Single-Core Equivalent) remains strictly preserved and unchanged.
> 4. **Historical Evidence Untouched:** Historical reports and raw data remain archived in their original states.
> 5. **B06 Footprint Blocked:** B06 Footprint remains strictly blocked until official B05 certification is authorized.
> 6. **Execution Halted:** Execution is complete. Awaiting user review and authorization.
