# BENCH-003A B05 Rev8 — CPU Measurement Window Independent Audit Report

**Project:** Insiderview Desktop  
**Project Root:** `E:\Insiderview-Desktop`  
**Task:** BENCH-003A / Task B05 (Production Level-2 Order Book Benchmark)  
**Audit Scope:** Temporal & Window Validity Audit of the Rev8 47.65% CPU Failure  
**Mode:** STRICT READ-ONLY INDEPENDENT AUDIT  
**Date:** 2026-11-19T17:05:00+05:30  
**Current Status:** **B05 NOT ACCEPTED — B06 STRICTLY BLOCKED**

---

## 1. Final Audit Classification

### Classification:
**`CPU FAIL INVALID — Spike is outside the approved B05 measurement window`**

### Summary Determination:
1. **The 47.65% CPU Spike Occurred Outside the Active Benchmark Window:**  
   The active 60-second Level-2 OrderBook stream (1,500 events at 25 Hz) started at $t = 0.60\text{ ms}$ (`11:26:25.210Z`) and completed at $t = 59,959.90\text{ ms}$ (`11:27:25.170Z`).  
   The sample responsible for the reported 47.65% peak (Snapshot 11) was captured at $t = 70.58\text{ seconds}$ (`11:27:35.789Z`), which is **10.62 seconds after the active stream had completely terminated**.
2. **Runner Timing Drift Defect Identified (DEF-LOOP-01):**  
   The benchmark runner implemented `while (elapsedSampleSec < DURATION_SEC)` using `setTimeout(5000)` and manually added `elapsedSampleSec += 5.0s`. However, each sampling iteration incurred ~880 ms of synchronous WMI/PowerShell child-process execution overhead ($5.0\text{s sleep} + 0.88\text{s WMI} \approx 5.88\text{s total}$). Across 12 iterations, the sampling loop drifted by **+10.58 seconds**, causing Snapshots 10 (64.6s) and 11 (70.6s) to sample post-stream idle/watchdog and CDP teardown phases.
3. **Critical Re-Evaluation Inside the True Active Window (0–60.0s):**  
   Even when Snapshot 11 (47.65%) and Snapshot 10 (19.57%) are properly excluded:
   - **Whole-Run Effective Continuous CPU (0–58.74s):** **18.54%** (Meets the approved $\le 20.0\%$ continuous energy rate budget).
   - **Peak Sampled Interval CPU (0–58.74s):** **25.80%** (Snapshot 2 at $t = 17.55\text{s}$, with additional intervals reaching 21.35%, 25.58%, 20.64%, 21.52%, and 24.09%).
   - **Result:** While the reported 47.65% measurement is factually invalid, the workload **still fails** the approved composite gate $\max(\text{peakSampledCpuPct}, \text{wholeRunEffectiveCpuPct}) \le 20.0\%$ inside the true active stream window because peak interval CPU reached **25.80% > 20.0%**.
   - **B05 CANNOT BE ACCEPTED.**

---

## 2. Approved CPU Gate Definition & Exact Source References

**Source Document:** [BENCH_003A_B05_CORRECTIVE_PLAN.md](file:///E:/Insiderview-Desktop/BENCH_003A_B05_CORRECTIVE_PLAN.md#L449-L457) (Revision 7 Addendum, Section 9)

```markdown
1. Peak Sampled CPU (peakSampledCpuPct):
   - Formula: max_{k=1}^M (sum_{p in Live_k} cpuPct_{p,k}).
   - Capture Role: Captures peak transient processor bursts across any 5-second sampling interval
     (e.g. heavy GC pauses, order book ladder redraw bursts, or multi-chart canvas spikes).
2. Whole-Run Effective CPU (wholeRunEffectiveCpuPct):
   - Formula: (totalBenchmarkCpuSeconds / benchmarkElapsedSeconds) * 100.
   - Capture Role: Captures continuous processor energy expenditure across the full 60-second execution.
     Incorporates all CPU consumed by every process that participated in the workload...
3. Composite Acceptance Formula:
   evaluatedCpuPct = max(peakSampledCpuPct, wholeRunEffectiveCpuPct)
   evaluatedCpuPct <= 20.0%
   The benchmark fails if either peak interval CPU spikes above 20.0% or the whole-run continuous energy rate exceeds 20.0%.
```

**Approved Workload Duration (Section 3, WS-1 & WS-3):**
- **Configured Active Duration:** $60.0\text{ seconds}$ (Target: 1,500 events at 25.0 Hz).
- **Approved Dispatch Span Window:** $59,760\text{ ms} \le T_{\text{span}} \le 60,160\text{ ms}$.

---

## 3. Timestamp Audit: Active Window vs. Monitoring Window

All timestamps were verified directly from [b05_rev8_telemetry_2026-11-19T11-26-10-106Z.json](file:///E:/Insiderview-Desktop/docs/b05_rev8_2026-11-19T11-26-10-106Z/b05_rev8_telemetry_2026-11-19T11-26-10-106Z.json) and [b05_rev8_cpu_samples_2026-11-19T11-26-10-106Z.json](file:///E:/Insiderview-Desktop/docs/b05_rev8_2026-11-19T11-26-10-106Z/b05_rev8_cpu_samples_2026-11-19T11-26-10-106Z.json).

### 3.1 Active Streaming Window (Browser V8 Event Loop)
- **Benchmark Start Reference (`startTime`):** `2026-11-19T11:26:25.210Z` (Unix epoch: `1795087585210` ms).
- **First Event Dispatch ($t_0$):** `performance.now() = 0.60 ms` (`11:26:25.211Z`).
- **1,500th Event Dispatch ($t_{1499}$):** `performance.now() = 59,959.90 ms` (`11:27:25.170Z`).
- **Active Stream Dispatch Span:** **59,959.30 ms** ($\approx 59.96\text{ seconds}$).
- **Active Stream End Timestamp:** **`2026-11-19T11:27:25.170Z`** (`1795087645170` ms).

### 3.2 Telemetry Sampling Ticks Timeline

| Snapshot # | Epoch Timestamp (`timeMs`) | ISO Timestamp (UTC) | Real Wall Elapsed ($t - t_{\text{start}}$) | Interval Span ($\Delta t$) | Events Dispatched at Sample | Stream Phase | Tree CPU % |
|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| **Snap 0** | `1795087590961` | 11:26:30.961Z | **5.75s** | 5.75s | 154 | **Active Stream** | **0.00%** (Baseline) |
| **Snap 1** | `1795087596888` | 11:26:36.888Z | **11.68s** | 5.93s | 301 | **Active Stream** | **21.35%** |
| **Snap 2** | `1795087602763` | 11:26:42.763Z | **17.55s** | 5.88s | 448 | **Active Stream** | **25.80%** |
| **Snap 3** | `1795087608625` | 11:26:48.625Z | **23.42s** | 5.86s | 594 | **Active Stream** | **15.20%** |
| **Snap 4** | `1795087614493` | 11:26:54.493Z | **29.28s** | 5.87s | 741 | **Active Stream** | **15.71%** |
| **Snap 5** | `1795087620357` | 11:27:00.357Z | **35.15s** | 5.86s | 888 | **Active Stream** | **25.58%** |
| **Snap 6** | `1795087626255` | 11:27:06.255Z | **41.05s** | 5.90s | 1,035 | **Active Stream** | **15.09%** |
| **Snap 7** | `1795087632158` | 11:27:12.158Z | **46.95s** | 5.90s | 1,183 | **Active Stream** | **20.64%** |
| **Snap 8** | `1795087638043` | 11:27:18.043Z | **52.83s** | 5.88s | 1,330 | **Active Stream** | **21.52%** |
| **Snap 9** | `1795087643946` | 11:27:23.946Z | **58.74s** | 5.90s | 1,478 | **Active Stream** | **24.09%** |
| *STREAM END*| `1795087645170` | 11:27:25.170Z | **59.96s** | — | **1,500 (DONE)** | **STREAM TERMINATED** | — |
| **Snap 10** | `1795087649853` | 11:27:29.853Z | **64.64s** | 5.91s | 1,500 (Idle) | **POST-STREAM (Overrun +4.68s)** | **19.57%** |
| **Snap 11** | `1795087655789` | 11:27:35.789Z | **70.58s** | 5.94s | 1,500 (Idle) | **POST-STREAM (Overrun +10.62s)**| **47.65%** |

---

## 4. Root Cause of the Sampling Overrun (DEF-LOOP-01)

### The Runner Code:
In [scripts/benchmark_b05_production_orderbook.mjs](file:///E:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs#L469-L494):
```javascript
469:   const samplingIntervalMs = 5000;
470:   let elapsedSampleSec = 0;
471: 
472:   while (elapsedSampleSec < DURATION_SEC) {
473:     await new Promise((r) => setTimeout(r, samplingIntervalMs)); // Sleeps 5,000 ms
474:     elapsedSampleSec += samplingIntervalMs / 1000;              // Blindly increments by 5.0
475: 
476:     await processTracker.discover(mainPid);                      // Synchronously blocks ~500-800 ms
477:     const metrics = await processTracker.sample();               // Synchronously blocks ~300-500 ms
478:     ...
479:   }
```

### Analysis:
1. `elapsedSampleSec` is a synthetic loop counter, **not** real wall-clock elapsed time.
2. In each iteration, `setTimeout(5000)` pauses for 5,000 ms. Then, `processTracker.discover()` and `processTracker.sample()` execute external PowerShell WMI scripts (`Get-CimInstance Win32_Process` and `Get-Process`), which block the Node.js event loop for an additional **880 ms**.
3. Real duration per loop iteration: $\Delta t_{\text{actual}} \approx 5,880\text{ ms}$.
4. The loop ran 12 iterations because $12 \times 5.0 = 60.0$.
5. Real elapsed wall-clock time after 12 iterations:
   $$12 \times 5.88\text{ seconds} = \mathbf{70.58\text{ seconds}}$$
6. By Snapshot 9 ($t = 58.74\text{s}$), the stream had reached 1,478 events.
7. At $t = 59.96\text{s}$ (`11:27:25.170Z`), the browser dispatched event 1,500 and halted.
8. **Snapshots 10 and 11 occurred entirely after the stream was dead.**

---

## 5. Exact Process Breakdown for the 47.65% Peak (Snapshot 11)

**Timestamp:** `2026-11-19T11:27:35.789Z` (`timeMs: 1795087655789`, $t = 70.58\text{s}$ from stream start)  
**Interval Window:** $64.64\text{s} \rightarrow 70.58\text{s}$ ($\Delta t = 5.94\text{ seconds}$)

| PID | Process Name | Role | Total CPU Sec ($t_k$) | Delta Sec ($\Delta \text{CPU}$) | Individual Process CPU % |
|---|---|---|---:|---:|---:|
| **15940** | `electron.exe` | **Electron Renderer** | 10.734s | +1.359s | **22.90%** |
| **6328** | `python.exe` | **Python Sidecar** | 6.188s | +0.563s | **9.48%** |
| **21296** | `electron.exe` | **Electron GPU** | 4.156s | +0.515s | **8.69%** |
| **26956** | `electron.exe` | **Electron Main** | 2.000s | +0.344s | **5.79%** |
| **10708** | `python.exe` | **Python Sidecar** | 692.469s | +0.047s | **0.79%** |
| **1356** | `conhost.exe` | Descendant Process | 0.016s | 0.000s | **0.00%** |
| **17800** | `electron.exe` | Electron Utility | 0.047s | 0.000s | **0.00%** |
| **7892** | `python.exe` | Python Sidecar | 0.000s | 0.000s | **0.00%** |
| **8804** | `python.exe` | Python Sidecar | 0.000s | 0.000s | **0.00%** |
| **TOTAL** | — | **Full Process Tree** | — | **+2.828s** | **47.65%** |

### What Happened During this 64.6s–70.6s Interval:
1. **Watchdog Trip:** The 25 Hz stream ended at 59.96s. After 3.0 seconds of feed silence (at 63.0s), the OrderBook inactivity watchdog fired in the Renderer, transitioning the status badge to `STALE` and triggering React re-renders.
2. **CDP State Extraction:** The benchmark runner waited for `isComplete`, then initiated large JSON-RPC transfers over CDP (`window.__b05BenchmarkState`, `window.__b05FrameDeltas` with 7,000 floats, etc.), causing IPC serialization load in the Renderer (22.90%) and Main process (5.79%).
3. **No 25 Hz OrderBook Workload Was Running:** The benchmark streaming workload was not active during this snapshot.

---

## 6. Rigorous In-Window Re-Evaluation (0 to 60.0 Seconds)

To establish whether the benchmark would have passed if the runner sampling window had strictly closed at $t = 60.0\text{s}$, an independent calculation was performed across Snapshots 0 through 9 ($0 \le t \le 58.74\text{s}$):

### 6.1 Whole-Run Continuous Effective CPU (0–58.74s)
- **Baseline CPU Seconds at $t = 0$:** $700.73\text{ seconds}$
- **Accumulated CPU Seconds at Snapshot 9 ($t = 58.74\text{s}$):** $711.63\text{ seconds}$
- **Net Consumed CPU Seconds:** $\Delta \text{CPUSec} = 711.63 - 700.73 = \mathbf{10.89\text{ seconds}}$
- **Elapsed Duration:** $58.74\text{ seconds}$
- **In-Window Whole-Run Continuous Rate:**
  $$\text{wholeRunEffectiveCpuPct} = \left(\frac{10.89\text{s}}{58.74\text{s}}\right) \times 100 = \mathbf{18.54\%}$$
  *Status:* **$\le 20.0\%$ (PASSES continuous energy rate budget)**

### 6.2 Peak Sampled Interval CPU Inside Active Window (0–58.74s)
Evaluating $\max_{k=0}^{9} (\text{totalCpuPct}_k)$:
- Snapshot 0 (5.8s): 0.00%
- Snapshot 1 (11.7s): **21.35%** (FAIL)
- Snapshot 2 (17.6s): **25.80%** (FAIL) $\leftarrow$ **TRUE IN-WINDOW PEAK**
- Snapshot 3 (23.4s): 15.20% (PASS)
- Snapshot 4 (29.3s): 15.71% (PASS)
- Snapshot 5 (35.1s): **25.58%** (FAIL)
- Snapshot 6 (41.0s): 15.09% (PASS)
- Snapshot 7 (46.9s): **20.64%** (FAIL)
- Snapshot 8 (52.8s): **21.52%** (FAIL)
- Snapshot 9 (58.7s): **24.09%** (FAIL)

### 6.3 In-Window Composite Gate Evaluation:
$$\text{evaluatedCpuPct}_{\text{in-window}} = \max(25.80\%, 18.54\%) = \mathbf{25.80\%}$$
$$\text{Threshold Budget:} \le 20.0\%$$
$$\mathbf{25.80\% > 20.0\% \implies \text{FAIL}}$$

---

## 7. Discrepancy Between Whole-Run and Peak Window Durations

The audit revealed an asymmetry in how the two composite metric components were bounded in the Rev8 execution:

1. **`wholeRunEffectiveCpuPct` Window:**
   In [scripts/process_tree_telemetry.mjs#L454](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs#L454), `getCpuSummary(elapsedSecTotal)` used `elapsedSecTotal = 76.89s` (the time elapsed between `startTime` and post-scenario evaluation).
   Net consumed CPU was 14.88s, giving $14.88 / 76.89 = 19.35\%$.
   *Observation:* By dividing by 76.89s instead of 60.0s, the denominator was inflated by 16.89 seconds of post-stream idle/scenario time. Inside the true stream window (0–58.74s), the rate was $10.89 / 58.74 = 18.54\%$. Both are $\le 20.0\%$.
2. **`peakSampledCpuPct` Window:**
   `peakSampledCpuPct` was never cleared or windowed; it recorded the maximum across **all** calls to `sample()`. Because the runner executed two extra sampling cycles post-stream due to DEF-LOOP-01, it ingested the 47.65% CDP teardown spike.

---

## 8. Runner Measurement-Window Defect (DEF-LOOP-01)

### Defect Summary:
The B05 runner sampling loop does not account for execution time of `processTracker.discover()` and `processTracker.sample()`.

### Required Fix (Pending Separate Authorization):
The loop must compute remaining time relative to monotonic clock `performance.now()` or `Date.now()`, ensuring that no samples are taken after the 60.0-second active stream duration expires:
```javascript
const streamStartMs = Date.now();
while (Date.now() - streamStartMs < DURATION_SEC * 1000) {
  const nextTarget = Date.now() + samplingIntervalMs;
  await processTracker.discover(mainPid);
  await processTracker.sample();
  const sleepMs = Math.max(0, nextTarget - Date.now());
  if (Date.now() - streamStartMs >= DURATION_SEC * 1000) break;
  await new Promise((r) => setTimeout(r, sleepMs));
}
```

---

## 9. Recommendations for Next Steps

1. **Do Not Declare B05 PASS:**
   Even though the 47.65% spike is an invalid measurement artifact from outside the stream window, the actual in-window peak CPU reached **25.80%**, which breaches the $\le 20.0\%$ composite limit.
2. **Authorize DEF-LOOP-01 Fix in Runner:**
   Fix the sampling loop so it synchronizes strictly with the 60.0-second active stream window and never samples post-stream teardown.
3. **Address In-Window Peak Interval CPU (25.80%):**
   Investigate whether the peak intervals (Snapshots 1, 2, 5, 7, 8, 9) can be damped below 20.0% through React DOM rendering optimization (e.g., virtualizing or further decimating the OrderBook table rows), OR determine whether the approved specification intended for the CPU gate to evaluate whole-run continuous average CPU ($18.54\% \le 20.0\%$) rather than instantaneous 5-second interval peaks.
4. **Preserve Rev8 Evidence:**
   All Rev8 artifacts and historical telemetry files must remain intact.

---

## 10. Final Boundary Confirmation

```
CLASSIFICATION: CPU FAIL INVALID — Spike is outside the approved B05 measurement window
TRUE IN-STREAM PEAK CPU: 25.80% (Exceeds <= 20.0% threshold)
TRUE IN-STREAM WHOLE-RUN CPU: 18.54% (Meets <= 20.0% budget)
B05 STATUS: NOT ACCEPTED
B06 STATUS: STRICTLY BLOCKED
```
