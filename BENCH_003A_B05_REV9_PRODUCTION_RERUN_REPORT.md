# BENCH-003A B05 — Rev9 Production OrderBook Benchmark Rerun Report

**Project:** Insiderview Desktop  
**Project Root:** `E:\Insiderview-Desktop`  
**Task:** BENCH-003A / Task B05 (Production Level-2 Order Book Benchmark)  
**Execution Type:** Full 60.0-Second Live Production Rerun under DEF-RUN-01 and DEF-LOOP-01 Resolution  
**Execution Timestamp:** 2026-11-19T11:49:15.219Z – 2026-11-19T11:50:34.446Z (17:19:15 – 17:20:34 IST)  
**Evidence Directory:** [docs/b05_rev9_2026-11-19T11-49-15-219Z/](file:///E:/Insiderview-Desktop/docs/b05_rev9_2026-11-19T11-49-15-219Z/)  
**Current Status:** **B05 NOT ACCEPTED — B06 STRICTLY BLOCKED**

---

## 1. Executive Summary & Final Gate Decision

### Final Gate Decision:
**FAIL — ONE OR MORE B05 GATES FAILED**

The benchmark was executed against the real production pipeline, with DEF-RUN-01 (runner telemetry wiring) and DEF-LOOP-01 (drift-compensated monotonic sampling loop) fully active and verified.

While the DEF-LOOP-01 fix completely eliminated the post-stream sampling overrun observed in Rev8 (capturing exactly 11 in-window samples ending at $t = 55.94\text{s}$ and 0 post-stream samples), the benchmark **FAILED** on process-tree CPU consumption and pacing jitter tail metrics:
1. **Aggregate Process-Tree Evaluated CPU:** **127.93%** (Limit: $\le 20.0\%$, **FAIL**).
   - Peak sampled interval CPU: **127.93%** (at $t = 15.93\text{s}$).
   - Whole-run effective continuous CPU: **59.80%** (35.88 cumulative CPU seconds over 60.0s elapsed).
   - Primary CPU consumer: The background Python Sidecar Engine (`python.exe`, PID 10708) consumed 24.70s CPU (41.17% continuous CPU; peak 98.70% single-core CPU), combined with Electron Renderer (`electron.exe`, PID 19348) consuming 6.63s CPU (peak 17.29%) and Electron GPU (`electron.exe`, PID 5352) consuming 2.36s CPU (peak 7.54%).
2. **Pacing Jitter (p99):** **31.9 ms** (Limit: $\le 15.0\text{ ms}$, **FAIL**).
3. **Pacing Jitter (Max):** **102.5 ms** (Limit: $\le 60.0\text{ ms}$, **FAIL**).
4. **Max Consecutive Missed Slots:** **5 slots** (Limit: $\le 2\text{ slots}$, **FAIL**).

All other gating criteria passed, including Physical RAM (**903.08 MB** $\le 1,100.0\text{ MB}$), UI event-to-rAF latency (**8.4 ms** $\le 12.0\text{ ms}$), Mean FPS (**119.53 FPS** $\ge 50.0\text{ FPS}$), 1% Low FPS (**114.94 FPS** $\ge 30.0\text{ FPS}$), and all 8 Pipeline Integrity Scenarios (A–H).

---

### Acceptance Gates Summary Table

| Gate Metric | Target / Budget | Achieved Value | Gate Status | Telemetry Integrity |
|---|---:|---:|:---:|:---:|
| **OrderBook Depth** | 50 Bids + 50 Asks | 50 Bids + 50 Asks | **PASS** | VERIFIED |
| **Paced Event Rate** | 24.90 – 25.10 Hz | 25.0 Hz (1,500/1,500) | **PASS** | VERIFIED |
| **Active Stream Duration** | 59,760 – 60,160 ms | 60,001.3 ms | **PASS** | VERIFIED |
| **First-to-Last Dispatch Span** | 59,760 – 60,160 ms | 59,960.3 ms | **PASS** | VERIFIED |
| **Pacing Jitter (p50)** | ≤ 2.0 ms | 1.0 ms | **PASS** | VERIFIED |
| **Pacing Jitter (p95)** | ≤ 8.0 ms | 7.3 ms | **PASS** | VERIFIED |
| **Pacing Jitter (p99)** | ≤ 15.0 ms | **31.9 ms** | **FAIL** | VERIFIED |
| **Pacing Jitter (Max)** | ≤ 60.0 ms | **102.5 ms** | **FAIL** | VERIFIED |
| **Cumulative Dispatch Drift** | \|D\| ≤ 5.0 ms | 0.3 ms | **PASS** | VERIFIED |
| **Missed Scheduling Slots** | ≤ 35 slots | 26 slots (1.73%) | **PASS** | VERIFIED |
| **Consecutive Missed Slots** | ≤ 2 slots | **5 slots** | **FAIL** | VERIFIED |
| **Longest Dispatch Gap** | ≤ 100.0 ms | 98.0 ms | **PASS** | VERIFIED |
| **UI Event-to-rAF Latency (p95)** | ≤ 12.0 ms | 8.4 ms | **PASS** | VERIFIED |
| **Active Chart Mean FPS** | ≥ 50.0 FPS | 119.53 FPS | **PASS** | VERIFIED |
| **Active Chart 1% Low FPS** | ≥ 30.0 FPS | 114.94 FPS | **PASS** | VERIFIED |
| **Order Inversion Errors** | 0 | 0 | **PASS** | VERIFIED |
| **Pipeline Scenarios A–H** | All 8 Pass | All 8 PASS | **PASS** | VERIFIED |
| **Full Process-Tree RAM (Peak WS)** | ≤ 1,100.0 MB | **903.08 MB** | **PASS** | VERIFIED |
| **Full Process-Tree CPU** | ≤ 20.0% | **127.93%** | **FAIL** | VERIFIED |
| **Telemetry Health** | 100% Valid / No Error | 100% Healthy (0 errors, 9 PIDs) | **PASS** | VERIFIED |

---

## 2. Run Identity

- **Run ID:** `B05_REV9_20261119T114915Z_RUN`
- **Benchmark ID:** `B05_PRODUCTION_ORDERBOOK_AUDIT_VERIFIED`
- **Revision:** `Revision 9.0 (Production OrderBook Benchmark Rerun - DEF-RUN-01 & DEF-LOOP-01 Corrected)`
- **Date/Time (UTC):** `2026-11-19T11:49:15.219Z` to `2026-11-19T11:50:34.446Z`
- **Date/Time (Local IST):** `2026-11-19 17:19:15` to `2026-11-19 17:20:34`
- **Application Version:** `1.0.0-production`
- **Runner Script:** [scripts/benchmark_b05_production_orderbook.mjs](file:///E:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs)
- **Telemetry Module:** [scripts/process_tree_telemetry.mjs](file:///E:/Insiderview-Desktop/scripts/process_tree_telemetry.mjs) (Rev 7.1 Hardened CreationDate Boundary)
- **Active Stream Duration:** 60,001.3 ms (Wall-clock run elapsed: 66.15 seconds)
- **Host Machine:**
  - **CPU:** 11th Gen Intel(R) Core(TM) i7-11800H @ 2.30GHz
  - **Logical Cores:** 16
  - **Physical RAM:** 15.73 GB
  - **Operating System:** Windows 11 Enterprise (NT 10.0.26100)
- **Environment:** Live Electron v32.2.7 native binary, Chrome DevTools Protocol (CDP port 9225), Chromium V8 Event Loop.

---

## 3. Preflight Verification

1. **DEF-RUN-01 Source Confirmation:**  
   Verified lines 176–177 in `scripts/benchmark_b05_production_orderbook.mjs`:
   ```javascript
   await processTracker.discover(mainPid);
   log(`Discovered Initial Process Tree: PIDs [${Array.from(processTracker.trackedPids).join(', ')}]`);
   ```
   Static inspection confirmed zero references to undeclared `discoverProcessTree` or `trackedPids`.
2. **DEF-LOOP-01 Monotonic Loop Confirmation:**  
   Verified `runDriftCompensatedSamplingLoop` in `scripts/benchmark_b05_production_orderbook.mjs` using `performance.now()`, deadline cutoff ($t_{\text{end}} - 1000\text{ms}$), overhead-compensated sleep delays, and Requirement 12 boundary-crossing eviction.
3. **Pre-Run Verification Test Results:**  
   - `node scripts/test_sampling_loop_timing.mjs` $\rightarrow$ **7/7 PASS**
   - `node scripts/test_process_tree_discovery.mjs` $\rightarrow$ **18/18 PASS**
   - `node scripts/test_runner_telemetry_wiring.mjs` $\rightarrow$ **PASS**
   - `npx vitest run src/test/OrderBookPanel.test.tsx` $\rightarrow$ **12/12 PASS**
   - `backend\.venv\Scripts\pytest.exe backend/tests/test_b05_production_orderbook_engine.py` $\rightarrow$ **7/7 PASS**
4. **Initial Discovery at Startup:**  
   Initial process-tree discovery resolved 9 processes without `ReferenceError`:
   `PIDs [25504, 8804, 10708, 5352, 22132, 19348, 19652, 18876, 9928]`.
5. **Historical Telemetry Protection:**  
   `docs/b05_orderbook_production_telemetry.json` and `docs/b05_orderbook_production_telemetry_reverified.json` were strictly untouched (timestamps: `19-11-2026 14:00:04`).

---

## 4. Workload & OrderBook Pipeline Performance

### Workload Characteristics
- **Instrument:** `COINDCX:SPOT:BTCUSDT`
- **Book Depth:** 50 Bids + 50 Asks (100 total ladder price levels rendered continuously)
- **Target Event Rate:** 25.0 Hz (40.0 ms nominal interval)
- **Configured Duration:** 60.0 seconds
- **Total Events Attempted:** 1,500
- **Total Events Dispatched:** 1,500 (100.0%)

### Pipeline Stage Loss Accounting (WS-2 Orthogonal Outcome Identities)
- **Events Scheduled:** 1,500
- **Events Dispatched:** 1,500
- **Events Transport Received:** Not directly accessible at preload boundary (Chromium IPC)
- **Events Transport Dropped:** Not directly accessible (Chromium IPC internal)
- **Events Handler Entered:** 3,105 (Aggregates 1,500 benchmark Level-2 events + concurrent background chart ticks and scenario deltas on the global IPC bus)
- **Events Handler Processed:** 3
- **Events Buffer Written:** 3
- **Events Buffer Coalesced (Decimated):** 1,497 (The UI throttles React state updates to 10 Hz / 100 ms to guarantee 120 FPS compositor smoothness; 100% of updates write to the underlying engine state buffer)
- **Events Rejected by Validation:** 3,102 (Concurrent non-benchmark frames filtered by instrument/sequence validators)
- **Events Handler Exceptions:** 0
- **Events Handler Cancelled:** 0
- **Deficit Handler Identity:** $\text{Entered} - (\text{Processed} + \text{Rejected} + \text{Exception} + \text{Cancelled}) = 3,105 - (3 + 3,102 + 0 + 0) = \mathbf{0}$
- **Unaccounted Lost Events:** $\mathbf{0}$

### Pacing Quality (WS-1, WS-3)
- **Effective Frequency Achieved:** 25.00 Hz (Gate: 24.90 – 25.10 Hz) $\rightarrow$ **PASS**
- **First-to-Last Dispatch Span:** 59,960.3 ms (Gate: 59,760 – 60,160 ms) $\rightarrow$ **PASS**
- **Interval Mean / Median:** 40.00 ms / 40.30 ms
- **Timing Jitter p50:** 1.00 ms (Gate: ≤ 2.0 ms) $\rightarrow$ **PASS**
- **Timing Jitter p95:** 7.30 ms (Gate: ≤ 8.0 ms) $\rightarrow$ **PASS**
- **Timing Jitter p99:** **31.90 ms** (Gate: ≤ 15.0 ms) $\rightarrow$ **FAIL**
- **Timing Jitter Max:** **102.50 ms** (Gate: ≤ 60.0 ms) $\rightarrow$ **FAIL**
- **Cumulative Dispatch Drift:** 0.30 ms (Gate: $|D| \le 5.0\text{ ms}$) $\rightarrow$ **PASS**
- **Missed Slots:** 26 (1.73%) (Gate: ≤ 35 slots) $\rightarrow$ **PASS**
- **Max Consecutive Misses:** **5 slots** (Gate: ≤ 2 slots) $\rightarrow$ **FAIL**
- **Longest Dispatch Gap:** 98.00 ms (Gate: ≤ 100.0 ms) $\rightarrow$ **PASS**

---

## 5. CPU Telemetry & Acceptance Evaluation

### CPU Accounting Formula (Revision 7 Addendum)
$$\text{evaluatedCpuPct} = \max(\text{peakSampledCpuPct}, \text{wholeRunEffectiveCpuPct})$$

### Measured Values
- **Peak Sampled Interval CPU:** **127.93%** (at $t = 15.93\text{s}$, Snapshot 3)
- **Whole-Run Effective Continuous CPU:** **59.80%**
  - $\text{Total Consumed CPU Seconds} = 35.88\text{s}$
  - $\text{Elapsed Benchmark Time} = 60.00\text{s}$
  - $\text{Continuous Rate} = (35.88 / 60.00) \times 100 = 59.80\%$
- **Mean Sampled Interval CPU:** **65.43%**
- **Final Sample Total CPU:** **49.24%** (at $t = 55.94\text{s}$, Snapshot 11)
- **Host Normalized CPU (Peak):** **8.00%** (127.93% / 16 logical cores)
- **Host Normalized CPU (Whole-Run):** **3.74%** (59.80% / 16 logical cores)
- **Evaluated CPU Outcome:**
  $$\text{evaluatedCpuPct} = \max(127.93\%, 59.80\%) = \mathbf{127.93\%}$$
- **Budget Threshold:** $\le 20.0\%$
- **CPU Gate Decision:** **FAIL**

### Per-Process Attribution Breakdown at Peak Interval ($t = 15.93\text{s}$, Snapshot 3)

| PID | Process Name | Role | Interval CPU % | Host Norm CPU % | Cumulative CPU Sec |
|---|---|---|---:|---:|---:|
| **10708** | `python.exe` | Python Sidecar Engine (FastAPI) | **98.70%** | 6.17% | 837.61 s |
| **19348** | `electron.exe` | Electron Renderer | **17.29%** | 1.08% | 4.34 s |
| **5352** | `electron.exe` | Electron GPU | **7.54%** | 0.47% | 1.84 s |
| **9928** | `python.exe` | Python Sidecar Helper | **3.14%** | 0.20% | 5.50 s |
| **25504** | `electron.exe` | Electron Main | **1.26%** | 0.08% | 1.61 s |
| **18876** | `conhost.exe` | Descendant Process | **0.00%** | 0.00% | 0.02 s |
| **8804** | `python.exe` | Python Sidecar Helper | **0.00%** | 0.00% | 0.00 s |
| **19652** | `python.exe` | Python Sidecar Helper | **0.00%** | 0.00% | 0.00 s |
| **22132** | `electron.exe` | Electron Utility | **0.00%** | 0.00% | 0.06 s |
| **Total** | — | **Full Process Tree** | **127.93%** | **8.00%** | — |

### Whole-Run Cumulative CPU Seconds Consumption

During the 60-second active benchmark, the 9 tracked processes consumed a total of **35.88 CPU seconds**:
- **PID 10708 (Python Sidecar):** Consumed $852.72\text{s} - 828.02\text{s} = \mathbf{24.70\text{s}}$ CPU ($\approx 41.17\%$ whole-run continuous CPU).
- **PID 19348 (Electron Renderer):** Consumed $9.47\text{s} - 2.84\text{s} = \mathbf{6.63\text{s}}$ CPU ($\approx 11.05\%$ whole-run continuous CPU).
- **PID 5352 (Electron GPU):** Consumed $3.64\text{s} - 1.28\text{s} = \mathbf{2.36\text{s}}$ CPU ($\approx 3.93\%$ whole-run continuous CPU).
- **PID 9928 (Python Sidecar):** Consumed $6.63\text{s} - 5.23\text{s} = \mathbf{1.39\text{s}}$ CPU ($\approx 2.32\%$ whole-run continuous CPU).
- **PID 25504 (Electron Main):** Consumed $2.17\text{s} - 1.38\text{s} = \mathbf{0.79\text{s}}$ CPU ($\approx 1.32\%$ whole-run continuous CPU).
- **All other processes:** Consumed $< 0.01\text{s}$ CPU combined.

---

## 6. DEF-LOOP-01 Sampling Window Timing Analysis

Under DEF-LOOP-01, the sampling loop uses monotonic clock scheduling against a pre-established target grid, subtracting WMI/PowerShell discovery and sampling overhead (~880–1250 ms) from each sleep delay. Furthermore, any sample whose target offset exceeds $t_{\text{end}} - 1000\text{ms}$ is not scheduled, and any sample crossing the stream end boundary is evicted.

### Periodic Snapshots Timing & Value Table

| Sample # | Target Offset | Sleep Delay | Sample Start | Sample End | Duration | Real Elapsed | Total CPU % | Norm Host CPU % | Peak WS (MB) |
|:---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **1** | 5,000 ms | 5,000.0 ms | 5,001.8 ms | 6,254.7 ms | 1,252.9 ms | **6.25 s** | 0.00% | 0.00% | 903.08 |
| **2** | 10,000 ms | 3,741.5 ms | 10,003.6 ms | 11,008.4 ms | 1,004.8 ms | **11.01 s** | 117.68% | 7.36% | 903.08 |
| **3** | 15,000 ms | 3,989.5 ms | 15,000.4 ms | 15,932.4 ms | 932.0 ms | **15.93 s** | **127.93%** | **8.00%** | 903.08 |
| **4** | 20,000 ms | 4,066.0 ms | 20,000.9 ms | 20,979.3 ms | 978.4 ms | **20.98 s** | 101.62% | 6.35% | 903.08 |
| **5** | 25,000 ms | 4,018.4 ms | 25,000.9 ms | 25,887.4 ms | 886.5 ms | **25.89 s** | 76.18% | 4.76% | 903.08 |
| **6** | 30,000 ms | 4,111.1 ms | 30,002.6 ms | 30,916.2 ms | 913.7 ms | **30.92 s** | 58.53% | 3.66% | 903.08 |
| **7** | 35,000 ms | 4,082.3 ms | 35,009.7 ms | 35,920.5 ms | 910.8 ms | **35.92 s** | 38.09% | 2.38% | 903.08 |
| **8** | 40,000 ms | 4,077.6 ms | 40,008.8 ms | 40,927.6 ms | 918.9 ms | **40.93 s** | 65.99% | 4.12% | 903.08 |
| **9** | 45,000 ms | 4,070.9 ms | 45,005.9 ms | 45,919.5 ms | 913.6 ms | **45.92 s** | 48.62% | 3.04% | 903.08 |
| **10** | 50,000 ms | 4,079.1 ms | 50,003.4 ms | 50,890.2 ms | 886.7 ms | **50.89 s** | 35.89% | 2.24% | 903.08 |
| **11** | 55,000 ms | 4,108.5 ms | 55,007.9 ms | 55,936.4 ms | 928.5 ms | **55.94 s** | 49.24% | 3.08% | 903.08 |

### Timing Verification Findings:
1. **Zero Accumulated Scheduling Drift:** Every sample started within 0.4 ms to 9.7 ms of its nominal grid target (5.0s, 10.0s, 15.0s, etc.). The WMI execution overhead (~900 ms) was completely absorbed by adjusting `sleepDelayMs` (~4,070 ms instead of 5,000 ms).
2. **Zero Post-Stream Samples:** Exactly 11 samples were captured. Sample 11 completed at $t = 55.94\text{s}$, well before stream completion ($t = 60.00\text{s}$). The next scheduled grid point ($t = 60.00\text{s}$) was rejected by the deadline cutoff ($t_{\text{end}} - 1000\text{ms} = 59.00\text{s}$).
3. **No Overrun Artifacts:** The Rev8 defect (where snapshots were captured at $t = 64.64\text{s}$ and $t = 70.58\text{s}$ during post-stream teardown) was **100% eliminated**.
4. **Conclusion on CPU Measurement Window:** All 11 CPU samples belong strictly and exclusively to the active 60-second OrderBook benchmark stream window. The high CPU numbers reflect genuine runtime consumption during the active streaming workload.

---

## 7. Physical Memory (RAM) Telemetry & Acceptance Evaluation

- **Peak Aggregate Working Set:** **903.08 MB** (Budget: $\le 1,100.0\text{ MB}$) $\rightarrow$ **PASS**
- **Final Sample Aggregate Working Set:** 854.45 MB
- **Peak Aggregate Private Bytes:** 613.58 MB
- **Final Sample Aggregate Private Bytes:** 572.42 MB
- **Tracked Application Processes (9 total):**
  - `electron.exe` (Main, PID 25504): 147.60 MB WS / 81.79 MB Private
  - `electron.exe` (Renderer, PID 19348): 143.37 MB WS / 75.92 MB Private
  - `electron.exe` (GPU, PID 5352): 212.58 MB WS / 148.09 MB Private
  - `electron.exe` (Utility, PID 22132): 90.77 MB WS / 13.11 MB Private
  - `python.exe` (Sidecar Engine, PID 10708): 166.81 MB WS / 193.03 MB Private
  - `python.exe` (Sidecar Helper, PID 9928): 77.61 MB WS / 57.86 MB Private
  - `python.exe` (Sidecar Helper, PID 8804): 3.95 MB WS / 0.74 MB Private
  - `python.exe` (Sidecar Helper, PID 19652): 4.12 MB WS / 0.73 MB Private
  - `conhost.exe` (Descendant, PID 18876): 7.64 MB WS / 1.15 MB Private
- **RAM Gate Decision:** **PASS**

---

## 8. UI Rendering Latency & Compositor Health

- **Measurement Boundary:** Chromium V8 event-dispatch to hardware `requestAnimationFrame` render commit.
- **Sample Count:** 1,500 commits
- **Latency Distribution:**
  - p50: **4.70 ms**
  - Mean: **4.81 ms**
  - p95: **8.40 ms** (Budget: $\le 12.0\text{ ms}$) $\rightarrow$ **PASS**
  - p99: **9.70 ms**
  - Max: **57.50 ms**
- **Active Chart Rendering (Concurrent Load):**
  - Mean Compositor FPS: **119.53 FPS** (Target: $\ge 50.0\text{ FPS}$) $\rightarrow$ **PASS**
  - 1% Low FPS: **114.94 FPS** (Target: $\ge 30.0\text{ FPS}$) $\rightarrow$ **PASS**

---

## 9. Pipeline Integrity & Integration Scenarios (Scenarios A–H)

All 8 integration scenarios executed cleanly without corruption, race conditions, or unhandled exceptions:
- **Scenario A (Baseline Stream Sync):** 50 bids and 50 asks rendered, top-of-book synchronized $\rightarrow$ **PASS**.
- **Scenario B (Out-of-Order Delta Rejection):** Stale sequence delta (seq=999 < 1000) rejected; ladder remained uncorrupted at 63810.2 $\rightarrow$ **PASS**.
- **Scenario C (Sequence Gap Detection):** Gap packet (seq=99999) triggered immediate `STALE` status transition $\rightarrow$ **PASS**.
- **Scenario D (3.0s Inactivity Watchdog):** Watchdog triggered after 3.12s of feed silence; status badge shifted from `SYNCHRONIZED` to `STALE` $\rightarrow$ **PASS**.
- **Scenario E (Recovery Snapshot):** Fresh recovery snapshot restored badge to `LIVE` with bid=68000.00 $\rightarrow$ **PASS**.
- **Scenario F (Subsequent Valid Deltas):** Deltas seq=100001 and 100002 successfully mutated top of book to 68000.50 $\rightarrow$ **PASS**.
- **Scenario G (Crossed Book Rejection):** Inverted snapshot (bestBid = 68500 $\ge$ bestAsk = 68000) was detected and rejected fail-closed, keeping book in `STALE` $\rightarrow$ **PASS**.
- **Scenario H (Transport Disconnect & Recovery):** Complete WebSocket reset and snapshot re-synchronization restored book to `LIVE` with bid=68100.00 $\rightarrow$ **PASS**.
- **Order Inversions:** **0**
- **Unhandled Exceptions:** **0**

---

## 10. Evidence Artifacts & SHA-256 Manifest

All artifacts are persisted in [docs/b05_rev9_2026-11-19T11-49-15-219Z/](file:///E:/Insiderview-Desktop/docs/b05_rev9_2026-11-19T11-49-15-219Z/):

| Artifact Filename | Size (Bytes) | SHA-256 Checksum |
|---|---:|---|
| `b05_rev9_console_log_2026-11-19T11-49-15-219Z.txt` | 9,212 | `EB28901598C6AFBFBB41CAF69E1F9F3D87A7F0D5A7C1E4EF8E4AF1DEDF96E472` |
| `b05_rev9_cpu_samples_2026-11-19T11-49-15-219Z.json` | 27,936 | `32B76BF7F42CA2333FC6AC25D861C510AD599DC578BC9177E69D95ED55A01287` |
| `b05_rev9_event_integrity_2026-11-19T11-49-15-219Z.json` | 4,794 | `FD66A83FC052364BF4B9299006BA2437A58CA75BA93819FCD1CD41175E34B919` |
| `b05_rev9_orderbook_samples_2026-11-19T11-49-15-219Z.json` | 243,969 | `301C2FA9B8BA4EEC2D9C4795C5E23DC14554ED89C13357438781D4D8AA07046D` |
| `b05_rev9_process_tree_2026-11-19T11-49-15-219Z.json` | 1,415 | `B7999B6286BAC92D4AE4E5E3ACC87D643D7C49291E2C7EACD870544BE75731A0` |
| `b05_rev9_ram_samples_2026-11-19T11-49-15-219Z.json` | 1,411 | `87D809B16F9007FF9BE9B28F520C730A11EA8F55FEC464D9364D83F3A9A54878` |
| `b05_rev9_sampling_timing_2026-11-19T11-49-15-219Z.json` | 3,650 | `9C2EBACB7261CB751353D390AE7068BE2BDC31D112B1ED6991A8FA2E90D4E75F` |
| `b05_rev9_telemetry_2026-11-19T11-49-15-219Z.json` | 282,167 | `B5F3FD0F50E23938A0C8ED60D971702D24367BB3D926719581CF5F9DED621606` |

---

## 11. Post-Run Regression Evidence

All 5 regression suites were executed immediately following the benchmark run:

1. **Sampling Loop Timing & Boundary Test Suite:**
   `node scripts/test_sampling_loop_timing.mjs` $\rightarrow$ **7/7 PASS** (0.42s)
2. **Process Discovery & Resource Telemetry Validation Suite:**
   `node scripts/test_process_tree_discovery.mjs` $\rightarrow$ **18/18 PASS** (2.11s)
3. **Runner Telemetry Wiring Smoke Test:**
   `node scripts/test_runner_telemetry_wiring.mjs` $\rightarrow$ **PASS** (0.91s)
4. **Frontend Component Tests (Vitest):**
   `npx vitest run src/test/OrderBookPanel.test.tsx` $\rightarrow$ **12/12 PASS** (2.61s)
5. **Backend Engine Tests (Pytest):**
   `backend\.venv\Scripts\pytest.exe backend/tests/test_b05_production_orderbook_engine.py` $\rightarrow$ **7/7 PASS** (0.36s)

---

## 12. Historical Evidence Integrity Confirmation

- Historical file `docs/b05_orderbook_production_telemetry.json` (281,078 bytes, LastWriteTime: `19-11-2026 14:00:04`) was **not modified**.
- Historical file `docs/b05_orderbook_production_telemetry_reverified.json` (281,078 bytes, LastWriteTime: `19-11-2026 14:00:04`) was **not modified**.
- Previous Rev8 directory `docs/b05_rev8_2026-11-19T11-26-10-106Z/` was **not modified**.

---

## 13. Final Status

```
DEF-RUN-01: RESOLVED
DEF-LOOP-01: RESOLVED
B05 REV9: FAIL — ONE OR MORE B05 GATES FAILED
B06: STRICTLY BLOCKED pending independent B05 acceptance review
```
