# BENCH-003H B05 — CPU Repeatability Statistical Integrity Audit Report

**Document Reference:** `BENCH_003H_B05_STATISTICAL_INTEGRITY_AUDIT_REPORT.md`  
**Execution Timestamp:** 2026-11-19T22:38:00+05:30  
**Audit Target:** Empirical Dataset and Claims in [`BENCH_003G_B05_CPU_DIAGNOSTIC_REPEATABILITY_REPORT.md`](file:///E:/Insiderview-Desktop/BENCH_003G_B05_CPU_DIAGNOSTIC_REPEATABILITY_REPORT.md) and [`bench_003g_repeatability_results.json`](file:///E:/Insiderview-Desktop/docs/opt_05_diagnostic/bench_003g_repeatability_results.json)  
**Host Environment:** Windows 11 Enterprise (x64), 16 Logical Processors, 11th Gen Intel(R) Core(TM) i7-11800H @ 2.30GHz, Electron 35.0.0, Node.js v22.13.0, Chromium 134.0.6998.33  
**Audit Mandate:** Independent Statistical Integrity Verification, Mathematical Recalculation, Uncertainty Formulation Audit, and Thermal Throttling Telemetry Inspection  
**Production Code Status:** 100% UNTOUCHED (ZERO CODE MODIFICATIONS)  
**Historical Benchmarks & Codebase:** 100% PRESERVED (Rev8–Rev11, CPU-004, OPT-01–OPT-05, BENCH-003F/G Untouched)  
**B05 Acceptance Standard:** $\le 20.0\%$ Single-Core Equivalent Composite CPU (STRICTLY PRESERVED & UNMODIFIED)  

---

## 1. Executive Summary & Audit Verdict

This audit represents an independent, rigorous mathematical and experimental integrity review of the 20-trial repeatability dataset and conclusions presented in BENCH-003G.

### Audit Verdict Summary Table

| Claim / Conclusion in BENCH-003G | Audited Status | Integrity Verdict & Key Finding |
| :--- | :---: | :--- |
| **1. Refutation of the $\pm 1.5\%$ Uncertainty Band** | **VERIFIED & ACCEPTED** | **Valid.** Empirical trial ranges span $6.39\%$ to $11.57\%$ with standard deviations $\ge \pm 2.73\%$. The historical $\pm 1.5\%$ band is conclusively disproven. |
| **2. Cross-Configuration Noise Domination** | **VERIFIED & ACCEPTED** | **Valid.** The 3.29% spread across OPT-03 (22.81%), OPT-04 (24.57%), and OPT-05 (26.10%) is smaller than intra-configuration sample standard deviation ($s = 4.09\%$) and range ($10.93\%$). |
| **3. Claimed "$\pm 4.1\%$ (68% CI)" Standard Uncertainty** | **CORRECTED** | **Flawed Scope.** $\pm 4.09\%$ is the sample standard deviation ($s$) of `OPT_03_COUPLED` Renderer alone. It cannot be generalized across other configurations ($s$ spans $2.73\%$ to $11.60\%$) or Tree CPU ($s$ spans $2.77\%$ to $26.43\%$). |
| **4. Claimed "$\pm 8.2\%$ (95% CI)" Expanded Uncertainty** | **REJECTED & WITHDRAWN** | **Mathematically Invalid.** Derived by multiplying $s$ by $2.0$ (assuming infinite sample size $z$). For $N=5$ ($\nu=4$), Student's $t_{0.975, 4} = 2.776$. The 95% Confidence Interval of the Mean is $\mathbf{\pm 5.08\%}$; the 95% Individual Prediction Interval is $\mathbf{\pm 12.43\%}$. The $\pm 8.2\%$ figure conflates both and is mathematically unfounded. |
| **5. Claimed $s_{60s} \approx \frac{4.1\%}{\sqrt{6}} \approx \pm 1.6\%$ Extrapolation** | **REJECTED & WITHDRAWN** | **Statistically Unsound.** The $\frac{1}{\sqrt{N}}$ variance reduction assumes independent, identically distributed (i.i.d.) random variables. Continuous 60-second Electron execution exhibits temporal autocorrelation, memory accumulation, and non-stationary GC cycles. |
| **6. Thermal Throttling to 2.3 GHz as Proven Root Cause** | **RECLASSIFIED TO UNVERIFIED HYPOTHESIS** | **No Telemetry Evidence.** Zero clock frequency, temperature, package power, or throttling flag telemetry exists in the dataset. The $1.82\times$ calculation used cherry-picked values, and Trial 18 dropped back to $31.15\%$, contradicting a permanent thermal lock. |
| **7. Profiler Overhead Evaluation ($-18.00\%$ Renderer)** | **INVALID / UNUSABLE** | **Severely Confounded.** All 20 trials executed in a single uncooled Electron instance. Subtracting Configuration 4 from Configuration 3 yielded a physically absurd negative overhead ($-18.00\%$ Renderer, $-42.23\%$ Tree) due to serial time-in-run bias. |

---

## 2. Raw Dataset Architecture & Traceability Verification

The raw data file [`docs/opt_05_diagnostic/bench_003g_repeatability_results.json`](file:///E:/Insiderview-Desktop/docs/opt_05_diagnostic/bench_003g_repeatability_results.json) was audited for completeness, structure, and integrity.

### Ledger of All 20 Executed Trials

All trials were recorded from an Intel Core i7-11800H host running Windows 11 Enterprise (x64) with 16 logical cores. Each trial was parameterized for a standardized 10.0-second window (25 Hz Level-2 OrderBook + 4 Hz Candlestick updates = 290 total events):

| Seq # | Configuration Name | Trial | V8 Profiler | Duration | Renderer Cont. | Renderer Peak 2s | Tree Cont. | Tree Peak 2s | Host Cont. | Peak RAM | Mean FPS | FPS 1% Low |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **1** | `OPT_03_COUPLED` | 1 | TRUE | 10.123s | 23.46% | 34.18% | 39.51% | 59.04% | 2.47% | 609.00 MB | 119.18 | 59.88 |
| **2** | `OPT_03_COUPLED` | 2 | TRUE | 10.098s | 24.29% | 30.23% | 40.23% | 54.40% | 2.51% | 609.86 MB | 119.01 | 39.84 |
| **3** | `OPT_03_COUPLED` | 3 | TRUE | 10.064s | 26.70% | 44.36% | 44.71% | 74.72% | 2.79% | 611.09 MB | 119.19 | 114.94 |
| **4** | `OPT_03_COUPLED` | 4 | TRUE | 10.100s | 18.25% | 22.55% | 30.48% | 42.77% | 1.91% | 638.76 MB | 119.46 | 60.10 |
| **5** | `OPT_03_COUPLED` | 5 | TRUE | 10.066s | 29.18% | 56.96% | 50.60% | 99.10% | 3.16% | 662.03 MB | 118.40 | 60.02 |
| **6** | `OPT_04_ISOLATED` | 1 | TRUE | 10.104s | 34.02% | 46.76% | 62.47% | 90.41% | 3.90% | 642.07 MB | 117.66 | 40.16 |
| **7** | `OPT_04_ISOLATED` | 2 | TRUE | 10.113s | 34.61% | 62.97% | 59.95% | 112.72% | 3.75% | 641.30 MB | 117.99 | 24.04 |
| **8** | `OPT_04_ISOLATED` | 3 | TRUE | 10.115s | 37.23% | 54.67% | 70.75% | 105.43% | 4.42% | 646.52 MB | 116.26 | 12.02 |
| **9** | `OPT_04_ISOLATED` | 4 | TRUE | 10.108s | 25.66% | 47.31% | 47.77% | 95.39% | 2.99% | 644.68 MB | 118.78 | 30.01 |
| **10** | `OPT_04_ISOLATED` | 5 | TRUE | 10.082s | 32.24% | 70.80% | 61.68% | 130.71% | 3.85% | 645.49 MB | 118.66 | 24.04 |
| **11** | `OPT_05_UNCAPPED_PROFILED` | 1 | TRUE | 10.088s | 26.02% | 35.09% | 49.41% | 83.09% | 3.09% | 645.68 MB | 118.59 | 40.00 |
| **12** | `OPT_05_UNCAPPED_PROFILED` | 2 | TRUE | 10.124s | 32.41% | 50.43% | 56.33% | 96.99% | 3.52% | 646.68 MB | 117.99 | 39.84 |
| **13** | `OPT_05_UNCAPPED_PROFILED` | 3 | TRUE | 10.179s | 27.48% | 40.45% | 53.57% | 84.80% | 3.35% | 648.69 MB | 117.35 | 39.84 |
| **14** | `OPT_05_UNCAPPED_PROFILED` | 4 | TRUE | 10.072s | 31.65% | 61.62% | 55.69% | 122.47% | 3.48% | 651.54 MB | 118.62 | 30.03 |
| **15** | `OPT_05_UNCAPPED_PROFILED` | 5 | TRUE | 10.108s | 30.30% | 39.53% | 55.03% | 75.97% | 3.44% | 647.85 MB | 118.09 | 30.20 |
| **16** | `OPT_05_UNCAPPED_PURE_WIN32` | 1 | FALSE | 10.037s | 46.08% | 76.36% | 92.16% | 148.04% | 5.76% | 647.93 MB | 115.74 | 20.00 |
| **17** | `OPT_05_UNCAPPED_PURE_WIN32` | 2 | FALSE | 10.031s | 44.39% | 74.08% | 93.46% | 146.60% | 5.84% | 652.11 MB | 115.86 | 30.03 |
| **18** | `OPT_05_UNCAPPED_PURE_WIN32` | 3 | FALSE | 10.031s | 31.15% | 42.96% | 57.63% | 85.92% | 3.60% | 650.15 MB | 117.42 | 19.96 |
| **19** | `OPT_05_UNCAPPED_PURE_WIN32` | 4 | FALSE | 10.035s | 54.03% | 83.91% | 107.90% | 185.69% | 6.74% | 656.14 MB | 112.72 | 13.28 |
| **20** | `OPT_05_UNCAPPED_PURE_WIN32` | 5 | FALSE | 10.045s | 62.22% | 103.88% | 130.05% | 227.29% | 8.13% | 653.35 MB | 111.72 | 9.23 |

### Dataset Completeness Verification
- Exactly 20 trials exist.
- Exactly 5 trials per configuration.
- No null, empty, negative, or silently discarded values.
- Mean trial duration was $10.082\text{s} \pm 0.045\text{s}$ (monotonic `performance.now()` precision).

### Major Experimental Flaw: Serial Execution in a Single Process Instance
Inspection of [`scripts/diagnostic_opt_05_repeatability.mjs`](file:///E:/Insiderview-Desktop/scripts/diagnostic_opt_05_repeatability.mjs#L140-L165) reveals that **a single Electron process was spawned at script start (PID 14816) and retained across all 20 trials**.
- Trials 1–5 (`OPT_03`) ran from $t = 0\text{s}$ to $t \approx 55\text{s}$.
- Trials 6–10 (`OPT_04`) ran from $t \approx 55\text{s}$ to $t \approx 110\text{s}$.
- Trials 11–15 (`OPT_05_PROFILED`) ran from $t \approx 110\text{s}$ to $t \approx 165\text{s}$.
- Trials 16–20 (`OPT_05_PURE_WIN32`) ran from $t \approx 165\text{s}$ to $t \approx 220\text{s}$.

> [!CAUTION]
> **Confounded Execution Order:**
> Because configurations were executed in a fixed sequential order inside one long-lived Electron process without cool-down pauses or randomization, **configuration effects are completely confounded with time-in-run effects** (accumulated V8 heap objects, internal garbage collection backlogs, and hardware thermal accumulation).

---

## 3. Independent Statistical Recalculation & Discrepancy Analysis

All metrics were recomputed directly from the 20 raw trial records using standard unbiased estimators:
- Sample Mean: $\bar{x} = \frac{1}{N}\sum_{i=1}^N x_i$
- Sample Variance: $s^2 = \frac{1}{N-1}\sum_{i=1}^N (x_i - \bar{x})^2$ ($ddof = 1$)
- Sample Standard Deviation: $s = \sqrt{s^2}$
- Standard Error of the Mean: $SE = \frac{s}{\sqrt{N}}$
- Coefficient of Variation: $CV = \frac{s}{\bar{x}} \times 100\%$

### Independent Recalculation Table vs BENCH-003G Reported Values

#### Renderer Continuous CPU % (Single-Core Equivalent)
| Configuration | Recalculated Mean | BENCH-003G Reported Mean | Recalculated Median | BENCH-003G Median | Recalc Min | Recalc Max | Recalc Range | Recalculated $s$ | BENCH-003G Reported $s$ | Recalculated $SE$ | Recalculated $CV$ |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`OPT_03_COUPLED`** | **24.38%** | 24.38% | **24.29%** | 24.29% | 18.25% | 29.18% | 10.93% | **±4.09%** | ±4.09% | **±1.83%** | 16.77% |
| **`OPT_04_ISOLATED`** | **32.75%** | 32.75% | **34.02%** | 34.02% | 25.66% | 37.23% | 11.57% | **±4.35%** | ±4.35% | **±1.95%** | 13.28% |
| **`OPT_05_PROFILED`** | **29.57%** | 29.57% | **30.30%** | 30.30% | 26.02% | 32.41% | 6.39% | **±2.73%** | ±2.73% | **±1.22%** | 9.24% |
| **`OPT_05_PURE_WIN32`** | **47.57%** | 47.57% | **46.08%** | 46.08% | 31.15% | 62.22% | 31.07% | **±11.60%** | ±11.60% | **±5.19%** | 24.38% |

#### Process Tree Continuous CPU % (Single-Core Equivalent)
| Configuration | Recalculated Mean | BENCH-003G Reported Mean | Recalculated Median | BENCH-003G Median | Recalc Min | Recalc Max | Recalc Range | Recalculated $s$ | BENCH-003G Reported $s$ | Recalculated $SE$ | Recalculated $CV$ |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`OPT_03_COUPLED`** | **41.11%** | 41.11% | **40.23%** | 40.23% | 30.48% | 50.60% | 20.12% | **±7.41%** | ±7.41% | **±3.31%** | 18.02% |
| **`OPT_04_ISOLATED`** | **60.52%** | 60.52% | **61.68%** | 61.68% | 47.77% | 70.75% | 22.98% | **±8.26%** | ±8.26% | **±3.69%** | 13.64% |
| **`OPT_05_PROFILED`** | **54.01%** | 54.01% | **55.03%** | 55.03% | 49.41% | 56.33% | 6.92% | **±2.77%** | ±2.77% | **±1.24%** | 5.12% |
| **`OPT_05_PURE_WIN32`** | **96.24%** | 96.24% | **93.46%** | 93.46% | 57.63% | 130.05% | 72.42% | **±26.43%** | ±26.43% | **±11.82%** | 27.46% |

#### Recalculation Discrepancy Findings
1. **Numerical Accuracy:** The descriptive statistics reported in BENCH-003G (mean, median, min, max, range, and sample standard deviation) accurately match our independent calculation to 2 decimal places.
2. **Script Precision Flaw:** In [`scripts/diagnostic_opt_05_repeatability.mjs#L112-L117`](file:///E:/Insiderview-Desktop/scripts/diagnostic_opt_05_repeatability.mjs#L112-L117), `variance` is computed using a prematurely rounded `mean` (`const mean = Number((sum / n).toFixed(2));`). For `OPT_03_COUPLED`, true mean is $24.376\%$, rounded to $24.38\%$. The delta ($0.004\%$) shifted variance by $< 0.0001\%$, resulting in negligible numerical drift, but represents a minor methodological defect in the calculation script.

---

## 4. Statistical Rigor & Uncertainty Formulation Audit

Section 1 and Section 5 of BENCH-003G advanced two formal uncertainty claims:
- Standard Uncertainty ($1\sigma$): $\mathbf{\pm 4.1\%}$ ("68% confidence")
- Expanded Uncertainty ($2\sigma$): $\mathbf{\pm 8.2\%}$ ("95% confidence")

### Mathematical Audit of the $\pm 4.1\%$ and $\pm 8.2\%$ Claims

1. **Origin of the $\pm 4.1\%$ Figure:**
   The figure $\pm 4.09\%$ is solely the sample standard deviation of **Configuration 1 (`OPT_03_COUPLED`) Renderer Continuous CPU**. It was not pooled across all configurations. The standard deviations across the other configurations were:
   - `OPT_04_ISOLATED`: $\pm 4.35\%$
   - `OPT_05_UNCAPPED_PROFILED`: $\pm 2.73\%$
   - `OPT_05_UNCAPPED_PURE_WIN32`: $\pm 11.60\%$
   - For Tree CPU, standard deviations ranged from $\pm 2.77\%$ to $\pm 26.43\%$.
   Generalizing a single column of a single configuration to represent the universal uncertainty of the benchmark is an unjustified extrapolation.

2. **The "$\pm 8.2\%$ (95% CI)" Error:**
   BENCH-003G obtained $\pm 8.2\%$ by simply doubling $4.09\%$ ($4.09\% \times 2 = 8.18\% \approx 8.2\%$).
   This calculation suffers from three foundational errors:
   - **Invalid Critical Multiplier ($z=2.0$ vs Student's $t$):** A multiplier of $2.0$ applies only to a standard normal distribution with infinite samples or known variance. For a small sample size of $N=5$ (degrees of freedom $\nu = N - 1 = 4$), the two-tailed 95% critical value of Student's $t$-distribution is:
     $$t_{0.975, \nu=4} = \mathbf{2.7764}$$
   - **Conflation of Mean Confidence Interval vs Individual Prediction Interval:**
     - **Confidence Interval for the True Population Mean ($\mu$):**
       $$CI_{95\%}(\mu) = \bar{x} \pm t_{0.975, 4} \times \frac{s}{\sqrt{N}} = 24.38\% \pm 2.776 \times \frac{4.09\%}{\sqrt{5}} = 24.38\% \pm \mathbf{5.08\%}$$
       (Valid 95% interval for the mean: $[19.30\%, 29.45\%]$)
     - **Prediction Interval for a Future Single Trial ($X_{\text{new}}$):**
       $$PI_{95\%}(X_{\text{new}}) = \bar{x} \pm t_{0.975, 4} \times s \sqrt{1 + \frac{1}{N}} = 24.38\% \pm 2.776 \times 4.09\% \times \sqrt{1.2} = 24.38\% \pm \mathbf{12.43\%}$$
       (Valid 95% interval for an individual trial: $[11.94\%, 36.81\%]$)
   
   The reported $\pm 8.2\%$ matches neither the confidence interval for the mean ($\pm 5.08\%$) nor the prediction interval for an individual trial ($\pm 12.43\%$). It is a mathematically invalid artifact of multiplying small-sample $s$ by $2.0$.

### Complete Mathematically Rigorous Confidence & Prediction Intervals Table

| Configuration & Metric | $N$ | Sample Mean ($\bar{x}$) | Sample Std Dev ($s$) | Std Error ($SE$) | Student's $t$ ($\nu=4, 95\%$) | 95% Confidence Interval for Mean ($\mu$) | 95% Prediction Interval for Single Trial ($X$) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`OPT_03_COUPLED` Renderer** | 5 | 24.38% | 4.09% | 1.83% | 2.776 | **24.38% ± 5.08%** [19.30%, 29.45%] | **24.38% ± 12.43%** [11.94%, 36.81%] |
| **`OPT_03_COUPLED` Tree** | 5 | 41.11% | 7.41% | 3.31% | 2.776 | **41.11% ± 9.19%** [31.91%, 50.30%] | **41.11% ± 22.52%** [18.58%, 63.63%] |
| **`OPT_04_ISOLATED` Renderer** | 5 | 32.75% | 4.35% | 1.95% | 2.776 | **32.75% ± 5.40%** [27.35%, 38.15%] | **32.75% ± 13.23%** [19.52%, 45.98%] |
| **`OPT_04_ISOLATED` Tree** | 5 | 60.52% | 8.26% | 3.69% | 2.776 | **60.52% ± 10.25%** [50.27%, 70.78%] | **60.52% ± 25.11%** [35.41%, 85.64%] |
| **`OPT_05_PROFILED` Renderer** | 5 | 29.57% | 2.73% | 1.22% | 2.776 | **29.57% ± 3.39%** [26.18%, 32.97%] | **29.57% ± 8.31%** [21.26%, 37.89%] |
| **`OPT_05_PROFILED` Tree** | 5 | 54.01% | 2.77% | 1.24% | 2.776 | **54.01% ± 3.43%** [50.57%, 57.44%] | **54.01% ± 8.41%** [45.59%, 62.42%] |
| **`OPT_05_PURE_WIN32` Renderer** | 5 | 47.57% | 11.60% | 5.19% | 2.776 | **47.57% ± 14.40%** [33.17%, 61.98%] | **47.57% ± 35.28%** [12.29%, 82.86%] |
| **`OPT_05_PURE_WIN32` Tree** | 5 | 96.24% | 26.43% | 11.82% | 2.776 | **96.24% ± 32.82%** [63.42%, 129.06%] | **96.24% ± 80.39%** [15.85%, 176.63%] |

> [!IMPORTANT]
> **Audit Action:**  
> The claim that the benchmark exhibits an expanded uncertainty of $\pm 8.2\%$ at 95% confidence is **FORMALLY WITHDRAWN**.  
> If reporting the uncertainty of the mean over 5 trials, the correct 95% margin of error is $\pm 3.4\%$ to $\pm 5.4\%$ (excluding the throttled set). If predicting the outcome of a single 10s trial, the 95% uncertainty margin is $\pm 8.3\%$ to $\pm 13.2\%$.

---

## 5. Thermal Throttling & Hardware Clock Scaling Audit

Section 6.2 of BENCH-003G concluded:
> *"When the clock frequency drops from 4.20 GHz to 2.30 GHz ($1.82\times$ slowdown), the exact same workload requires $1.82\times$ more time on the core! $26.10\% \times 1.82 = 47.50\% \approx 47.57\%$. The measured mean of Trials 16–20 was 47.57%, matching the theoretical thermal frequency scaling factor almost exactly."*

This conclusion was audited against the raw telemetry and execution code:

### Findings of the Audit:

1. **Zero Empirical Hardware Telemetry in Dataset:**
   - Neither [`bench_003g_repeatability_results.json`](file:///E:/Insiderview-Desktop/docs/opt_05_diagnostic/bench_003g_repeatability_results.json) nor [`scripts/diagnostic_opt_05_repeatability.mjs`](file:///E:/Insiderview-Desktop/scripts/diagnostic_opt_05_repeatability.mjs) records CPU clock frequency, CPU package temperatures, PL1/PL2 power draw, or OS thermal throttling counters (`ProcessorPerformanceInformation` or ETW power events).
   - The assertion that the CPU throttled from 4.20 GHz to 2.30 GHz is an **unverified inference**, not a measured empirical fact.

2. **Cherry-Picked Baseline for the $1.82\times$ Calculation:**
   - The report used $26.10\%$ as the baseline multiplier. This $26.10\%$ figure was taken from the historical OPT-05 report (a single 10s test executed in a completely different session), rather than from the actual mean of Configuration 3 (`OPT_05_UNCAPPED_PROFILED`), which immediately preceded Configuration 4 in the same session.
   - The actual mean of Configuration 3 was **29.57%**.
   - If the actual preceding mean of $29.57\%$ is scaled by $1.82\times$, the result is:
     $$29.57\% \times 1.82 = \mathbf{53.82\%}$$
     This differs substantially from the measured $47.57\%$ (a $6.25\%$ discrepancy). The alignment with $47.50\%$ was an artifact of selecting a favorable external baseline.

3. **Internal Empirical Contradiction in Trial 18:**
   Looking closely at the 5 trials of Configuration 4 (`OPT_05_PURE_WIN32`):
   - Trial 1: $46.08\%$ Renderer | $92.16\%$ Tree
   - Trial 2: $44.39\%$ Renderer | $93.46\%$ Tree
   - **Trial 3 (Trial 18 overall): 31.15% Renderer | 57.63% Tree**
   - Trial 4: $54.03\%$ Renderer | $107.90\%$ Tree
   - Trial 5: $62.22\%$ Renderer | $130.05\%$ Tree

   If the processor core had sustained thermal throttling that clamped the clock frequency at base clock (2.3 GHz), **Trial 18 could not have dropped to 31.15% Renderer and 57.63% Tree CPU**, which is nearly identical to Configuration 3 (mean $29.57\%$ Renderer / $54.01\%$ Tree).
   A transient plunge from $44.39\%$ to $31.15\%$ and subsequent surge to $54.03\%$ and $62.22\%$ indicates non-stationary execution dynamics—such as background Windows OS services, V8 garbage collection cycles, or thread scheduling shifts—rather than a fixed thermal clamp.

> [!NOTE]
> **Audit Status:**  
> The "Thermal Throttling Root Cause" is hereby **RECLASSIFIED from an Established Empirical Fact to an Unverified Post-Hoc Hypothesis**. While thermal clock scaling is physically plausible on laptop hardware, it cannot be asserted as proven without direct clock frequency and thermal telemetry.

---

## 6. Profiler Overhead Measurement Validity Audit

[`scripts/diagnostic_opt_05_repeatability.mjs#L560-L580`](file:///E:/Insiderview-Desktop/scripts/diagnostic_opt_05_repeatability.mjs#L560-L580) attempted to isolate the CPU overhead of the Chrome DevTools Protocol (CDP) V8 Profiler by calculating:
$$\text{Profiler Overhead} = \text{Mean}(\text{OPT\_05\_PROFILED}) - \text{Mean}(\text{OPT\_05\_PURE\_WIN32})$$

### The Resulting Values in the Raw JSON:
- `rendererOverheadPct`: **-18.00%**
- `treeOverheadPct`: **-42.23%**

### Evaluation of Validity:
1. **Physical Absurdity:** A measured overhead of $-18.00\%$ implies that running the CDP CPU profiler reduces renderer CPU consumption by 18 percentage points, which is impossible.
2. **Confounded Serial Ordering:** As established in Section 2, Configuration 4 (`OPT_05_PURE_WIN32`) ran at the very end of the 200-second session, inheriting all accumulated process degradation and OS variance.
3. **Invalid Differential Comparison:** Subtracting two sequential, non-randomized test blocks in an uncooled environment violates the basic principles of differential measurement (A/B testing).

> [!WARNING]
> **Audit Verdict:**  
> The profiler overhead quantification from the BENCH-003G dataset is **COMPLETELY INVALID AND UNUSABLE**. Profiler overhead remains undetermined from this dataset.

---

## 7. The 60-Second Extrapolation ($\sqrt{6}$ Scaling) Audit

Section 8.4 of BENCH-003G stated:
> *"The full 60-second production run (1,500 events) dilutes transient quantum and GC jitter by a factor of 6 ($s_{60s} \approx \frac{4.1\%}{\sqrt{6}} \approx \pm 1.6\%$), providing the necessary stability for gating decisions."*

### Mathematical & Statistical Evaluation:

1. **Violation of the i.i.d. Assumption:**
   The central limit theorem and the standard error formula $\sigma_{\bar{x}} = \frac{\sigma}{\sqrt{N}}$ apply strictly to independent, identically distributed (i.i.d.) random variables.
   Consecutive 10-second segments of an Electron desktop application running a financial trading UI are **neither independent nor identically distributed**:
   - **Autocorrelation:** High load in segment $k$ (e.g. DOM buffer growth, queue accumulation) directly increases CPU consumption in segment $k+1$.
   - **Non-Stationarity & Periodic Events:** V8 major mark-sweep garbage collection pauses occur discretely every 30 to 90 seconds. A 60-second run is almost guaranteed to capture a major GC event, whereas a 10-second run may completely miss it.
   - **State Retention:** Redux store histories, event log arrays, and Chromium compositor layers accumulate over time.

2. **Empirical Evidence from Historical 60-Second Runs:**
   In the historical B05 Rev11 production run (60 seconds, 1,500 events), continuous Renderer CPU was $25.00\%$, while peak interval CPU was $30.61\%$. The observed spread and transient spikes across 60 seconds do not contract by a factor of $\sqrt{6}$.

> [!IMPORTANT]
> **Audit Action:**  
> The theoretical claim that a 60-second test reduces uncertainty to $\pm 1.6\%$ via $\frac{1}{\sqrt{6}}$ scaling is **STATISTICALLY UNSOUND AND FORMALLY WITHDRAWN**. True 60-second measurement uncertainty can only be established empirically through repeated 60-second trials, not by extrapolating 10-second slice standard deviations.

---

## 8. Definitive Audit Verdict & Required Benchmark Methodology Protocols

### Summary Classification Matrix of All BENCH-003G Findings

```
┌────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┐
│                                   BENCH-003H STATISTICAL INTEGRITY AUDIT MATRIX                                        │
├───────────────────────────────────────────┬───────────────────┬────────────────────────────────────────────────────────┤
│ Finding / Claim                           │ Audit Status      │ Corrective Action / Ruling                             │
├───────────────────────────────────────────┼───────────────────┼────────────────────────────────────────────────────────┤
│ Refutation of ±1.5% Uncertainty Band      │ ACCEPTED          │ Upheld. Real slice variability spans 6.39% to 11.57%.   │
│ Cross-Configuration Noise Domination      │ ACCEPTED          │ Upheld. Differences between 22.8% and 26.1% are noise. │
│ Single-Process Degradation Finding        │ ACCEPTED          │ Upheld. Consecutive in-session runs suffer drift.     │
│ Standard Uncertainty ±4.1% (68% CI)       │ CORRECTED         │ Restricted to OPT-03 Renderer; not universal.          │
│ Expanded Uncertainty ±8.2% (95% CI)       │ WITHDRAWN         │ Withdrawn. Student's t (ν=4) yields ±5.08% / ±12.43%.  │
│ Square-Root-of-6 (±1.6%) Extrapolation    │ WITHDRAWN         │ Withdrawn. Autocorrelation & GC violate i.i.d.         │
│ Thermal Throttling as Proven Root Cause   │ RECLASSIFIED      │ Downgraded to Unverified Hypothesis (no sensor data).  │
│ Profiler Overhead Quantification (-18%)   │ INVALIDATED       │ Voided due to fatal serial ordering bias.              │
└───────────────────────────────────────────┴───────────────────┴────────────────────────────────────────────────────────┘
```

### Mandatory Rules for Future Diagnostic & Production Benchmarks

To eliminate the methodological vulnerabilities identified during this audit, all future CPU benchmark harnesses must enforce the following four protocols:

1. **Strict Process Isolation (One Instance per Trial):**
   Every trial must spawn a fresh Electron instance with an isolated temporary user-data directory, settle, record for the specified duration, and immediately terminate. No benchmark may execute multiple consecutive measurement passes inside a single process instance.
2. **Randomized or Latin-Square Configuration Sequencing:**
   When comparing multiple configurations, the execution order must be randomized (e.g. Latin-Square design: $A \rightarrow B \rightarrow C$, $B \rightarrow C \rightarrow A$, etc.) to prevent time-in-run confounding from corrupting differential analysis.
3. **Hardware Telemetry Integration:**
   Any claim regarding thermal throttling, clock scaling, or power clamping must be backed by simultaneous hardware telemetry logged at 1 Hz:
   - Processor clock frequency per core (`Win32_Processor` or ETW `ProcessorPerformanceInformation`).
   - Thermal sensor temperatures and throttling flag status.
4. **Empirical Multi-Trial Production Acceptance (Minimum $N \ge 3$ of 60s):**
   Official B05 acceptance gating must be based on the mean of at least 3 independent 60-second trials executed in fresh processes with mandatory 10-second cool-down intervals, rather than single runs or extrapolated short slices.

---

## 9. Non-Acceptance Certification Boundary Statement

> [!IMPORTANT]
> **Strict Non-Acceptance Certification Boundary:**  
> This audit represents an independent statistical integrity verification only.
> 1. **Zero Production Code Modifications:** Production code remains completely untouched.
> 2. **Official B05 Acceptance Threshold Preserved:** The official B05 composite CPU acceptance threshold ($\le 20.0\%$ Single-Core Equivalent) remains strictly preserved and unchanged.
> 3. **Historical Evidence Untouched:** Historical artifacts (Rev8–Rev11, CPU-004, OPT-01–OPT-05, BENCH-003F, and BENCH-003G) remain archived in their original state.
> 4. **Execution Halted:** Audit is complete. Awaiting user review and authorization.
