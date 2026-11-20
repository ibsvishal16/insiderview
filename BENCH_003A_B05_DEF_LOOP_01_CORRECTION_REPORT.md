# BENCH-003A B05 DEF-LOOP-01 Sampling Timing Correction Report

**Project:** Insiderview Desktop  
**Project Root:** `E:\Insiderview-Desktop`  
**Task:** BENCH-003A / Task B05 (Production Level-2 Order Book Benchmark)  
**Correction:** DEF-LOOP-01 Sampling Loop Drift & Window Bounding Remediation  
**Status:** **DEF-LOOP-01 RESOLVED — B05 NOT ACCEPTED — B06 STRICTLY BLOCKED — PRODUCTION RERUN REQUIRES SEPARATE AUTHORIZATION**  
**Date:** 2026-11-19T17:13:30+05:30  

---

## 1. Executive Summary

| Verification Item | Status | Evidence / Notes |
|---|:---:|---|
| **Timing Method Remediation** | **PASS** | Monotonic high-resolution clock (`performance.now()`) implemented; synthetic counter (`elapsedSampleSec += 5`) eliminated. |
| **Drift Compensation** | **PASS** | Target grid schedule dynamically deducts synchronous WMI/PowerShell execution overhead (~880 ms), eliminating accumulated scheduling drift. |
| **Active Window Bounding** | **PASS** | Sampling strictly terminates at or before the 60.0s benchmark window deadline; post-stream activity is never sampled. |
| **Boundary-Crossing Eviction (Req 12)** | **PASS** | Any sample extending beyond the benchmark window deadline is evicted from `snapshots` and peak metrics recalculated. |
| **Composite Metric Unaltered** | **PASS** | Formula $\max(\text{peakSampledCpuPct}, \text{wholeRunEffectiveCpuPct}) \le 20.0\%$ preserved without alteration. |
| **ProcessTreeTracker Unmodified** | **PASS** | Core accounting and sticky fail-closed latch in `process_tree_telemetry.mjs` untouched. |
| **Historical Rev8 Artifacts Protected** | **PASS** | All 7 files in `docs/b05_rev8_2026-11-19T11-26-10-106Z/` and baseline telemetry files remain bit-for-bit identical. |
| **Production Benchmark Rerun Executed** | **NO** | Production 60.0-second benchmark was **NOT EXECUTED**. |
| **Task B05 / B06 Status** | **LOCKED** | B05 remains **NOT ACCEPTED**; B06 remains **STRICTLY BLOCKED**. |

---

## 2. Root Cause Analysis (DEF-LOOP-01)

In previous benchmark runner revisions, the periodic process-tree sampling loop was implemented as:

```javascript
const samplingIntervalMs = 5000;
let elapsedSampleSec = 0;

while (elapsedSampleSec < DURATION_SEC) {
  await new Promise((r) => setTimeout(r, samplingIntervalMs)); // Uncompensated 5,000 ms sleep
  elapsedSampleSec += samplingIntervalMs / 1000;              // Blindly added 5.0 to synthetic counter

  await processTracker.discover(mainPid);                      // Synchronous child-process WMI (~500-800 ms)
  const metrics = await processTracker.sample();               // Synchronous child-process Get-Process (~300-500 ms)
}
```

### Mechanism of Defect:
1. **Uncompensated Sleep:** In each loop iteration, `setTimeout(5000)` slept for 5,000 ms. Then, `processTracker.discover()` and `processTracker.sample()` executed external PowerShell scripts, blocking the Node.js event loop for an additional ~880 ms.
2. **Cumulative Loop Drift:** Real elapsed time per iteration was $\approx 5,880\text{ ms}$. Over 12 iterations, the loop accumulated **10.58 seconds of uncompensated drift**.
3. **Out-of-Window Sampling:** By iteration 10 ($t = 58.74\text{s}$), the 60.0-second stream had almost dispatched all 1,500 events (event 1,500 dispatched at $t = 59.96\text{s}$). Consequently:
   - Snapshot 10 was taken at $t = 64.64\text{s}$ (+4.68s after stream completed).
   - Snapshot 11 was taken at $t = 70.58\text{s}$ (+10.62s after stream completed).
4. **Artifactual Failure:** Snapshot 11 captured a post-stream 47.65% CPU burst caused by the 3.0s inactivity watchdog and large CDP array transfers, falsely failing the benchmark on post-stream teardown.

---

## 3. Exact Source Code Modifications

**File:** [scripts/benchmark_b05_production_orderbook.mjs](file:///E:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs)

### 3.1 Modular Drift-Compensated Loop Function (Lines 54–160)
Added the exported function `runDriftCompensatedSamplingLoop` with monotonic grid scheduling and boundary-crossing eviction:

```javascript
export async function runDriftCompensatedSamplingLoop({
  tracker,
  rootPid,
  durationSec,
  intervalMs = 5000,
  logFn = console.log,
  getLiveState = async () => ({}),
  nowFn = () => performance.now(),
  sleepFn = (ms) => new Promise((r) => setTimeout(r, ms)),
}) {
  const streamStartPerf = nowFn();
  const streamDurationMs = durationSec * 1000;
  const streamDeadlinePerf = streamStartPerf + streamDurationMs;

  let nextTargetPerf = streamStartPerf + intervalMs;
  let samplesCount = 0;
  let evictedBoundarySamples = 0;

  while (nowFn() < streamDeadlinePerf) {
    const currentNow = nowFn();
    const delay = Math.max(0, nextTargetPerf - currentNow);

    // If waiting for the target would push past the benchmark window, stop
    if (currentNow + delay >= streamDeadlinePerf) {
      break;
    }

    if (delay > 0) {
      await sleepFn(delay);
    }

    // Check if window expired during sleep
    if (nowFn() >= streamDeadlinePerf) {
      break;
    }

    // Execute discovery and sampling
    await tracker.discover(rootPid);
    const metrics = await tracker.sample();
    const sampleEndPerf = nowFn();

    const realElapsedSec = Number(((sampleEndPerf - streamStartPerf) / 1000).toFixed(2));

    // Requirement 12: Check if sampling execution crossed the benchmark window boundary
    if (sampleEndPerf > streamDeadlinePerf) {
      logFn(`[SAMPLING BOUNDARY] Sample completed at ${realElapsedSec}s (exceeding ${durationSec}.0s window). Evicting boundary-crossing snapshot.`);
      evictedBoundarySamples++;
      if (tracker.snapshots.length > 0) {
        tracker.snapshots.pop();
        // Recalculate peak metrics strictly across remaining in-window snapshots
        tracker.peakSampledCpuPct = tracker.snapshots.reduce((max, s) => Math.max(max, s.totalCpuPct || 0), 0);
        tracker.peakSampledWorkingSetMB = tracker.snapshots.reduce((max, s) => Math.max(max, s.totalWsMB || 0), 0);
      }
      break;
    }

    samplesCount++;

    const liveState = await getLiveState();
    const statusText = liveState?.statusText || 'UNKNOWN';
    const dispatched = liveState?.dispatched ?? 0;
    const renderedAsks = liveState?.renderedAsks ?? 0;
    const renderedBids = liveState?.renderedBids ?? 0;

    logFn(`[${realElapsedSec}s] Dispatched=${dispatched} | Rendered Asks=${renderedAsks}, Bids=${renderedBids} | Status=${statusText} | PIDs=${metrics.discoveredPidCount} (${metrics.discoveryHealthy ? 'HEALTHY' : 'DEGRADED'}) | Peak WS RAM=${metrics.peakSampledWorkingSetMB} MB, Tree CPU=${metrics.totalCpuPct}% (Norm: ${metrics.normalizedHostCpuPct}%)`);

    if (liveState?.isComplete) {
      logFn(`[STREAMING] Workload signaled stream completion at ${realElapsedSec}s.`);
      break;
    }

    nextTargetPerf += intervalMs;
  }

  const finalElapsedSec = Number(((nowFn() - streamStartPerf) / 1000).toFixed(2));
  return {
    completedCleanly: true,
    samplesCount,
    elapsedSec: finalElapsedSec,
    evictedBoundarySamples,
  };
}
```

### 3.2 Loop Invocation in `main()` (Lines 682–707)
Replaced the uncompensated `while (elapsedSampleSec < DURATION_SEC)` loop with:

```javascript
  // Drift-compensated process-tree sampling loop strictly bounded to active benchmark window (DEF-LOOP-01)
  await runDriftCompensatedSamplingLoop({
    tracker: processTracker,
    rootPid: mainPid,
    durationSec: DURATION_SEC,
    intervalMs: 5000,
    logFn: log,
    getLiveState: async () => {
      return await cdp.eval(`(() => {
        const state = window.__b05BenchmarkState;
        const ob = document.querySelector('[data-testid="orderbook-panel"]');
        const bids = document.querySelectorAll('[data-testid^="orderbook-bid-row-"]');
        const asks = document.querySelectorAll('[data-testid^="orderbook-ask-row-"]');
        const statusBadge = document.querySelector('[data-testid="orderbook-status-badge"]');
        return {
          dispatched: state?.eventsDispatched || 0,
          renderedAsks: asks.length,
          renderedBids: bids.length,
          statusText: statusBadge?.textContent || 'UNKNOWN',
          isComplete: Boolean(state?.isComplete),
        };
      })()`);
    },
  });
```

### 3.3 Active Stream Window Evaluation Bounding (Lines 1052–1060)
Updated `gateEval` to evaluate whole-run continuous CPU strictly across the active stream window (`activeWindowElapsedSec`), preventing dilution from post-stream integration tests:

```javascript
  // Resource gate evaluation using ProcessTreeTracker across active benchmark window (DEF-LOOP-01)
  const elapsedSecTotal = totalBenchmarkElapsedMs / 1000;
  const activeWindowElapsedSec = Math.min(DURATION_SEC, activeStreamElapsedSec || (totalBenchmarkElapsedMs / 1000));
  const gateEval = processTracker.evaluateGates({
    ramThresholdMB: 1100.0,
    cpuThresholdPct: 20.0,
    elapsedSeconds: activeWindowElapsedSec,
  });
  const cpuSummary = processTracker.getCpuSummary(activeWindowElapsedSec);
```

### 3.4 Direct CLI Entry Guard (Lines 1238–1250)
Guarded top-level execution so that importing `benchmark_b05_production_orderbook.mjs` in unit test suites does not trigger Electron binary launch:

```javascript
const isDirectEntry = Boolean(
  process.argv[1] && (
    process.argv[1] === fileURLToPath(import.meta.url) ||
    path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
  )
);

if (isDirectEntry) {
  main().catch((err) => {
    log(`BENCHMARK RUNNER FATAL ERROR: ${err.message}\n${err.stack}`);
    process.exit(1);
  });
}
```

---

## 4. Verification Evidence & Test Execution

### 4.1 New Sampling-Loop Timing & Boundary Test Suite
**Script:** [scripts/test_sampling_loop_timing.mjs](file:///E:/Insiderview-Desktop/scripts/test_sampling_loop_timing.mjs)  
**Command:** `node scripts/test_sampling_loop_timing.mjs`

```text
================================================================
 B05 SAMPLING LOOP TIMING & BOUNDARY TEST SUITE (DEF-LOOP-01)
================================================================

TEST: Sampling-loop overhead does not accumulate scheduling drift... PASS
TEST: Sampling stops at the correct benchmark window... PASS
TEST: Boundary-crossing sample is evicted and not counted in active window (Req 12)... PASS
TEST: Post-stream CPU activity cannot inflate active-window peak CPU... PASS
TEST: Monotonic performance.now() replaces synthetic counter... PASS
TEST: Sticky telemetry latch and fail-closed evaluation preserved... PASS
TEST: Historical Rev8 evidence artifacts remain untouched... PASS

================================================================
 SUMMARY: 7 Passed, 0 Failed
================================================================
```
- **Exit Code:** 0 (Duration: 0.85s).

### 4.2 Shared Process-Tree Telemetry Suite (18 Tests)
**Command:** `node scripts/test_process_tree_discovery.mjs`  
**Result:** **18 Passed, 0 Failed** (Duration: 2.0s).

### 4.3 Runner Wiring Smoke Test
**Command:** `node scripts/test_runner_telemetry_wiring.mjs`  
**Result:** **PASS** (Discovered real PIDs [22912, 8804, 10708, 25204], 0.85s).

### 4.4 Frontend Regressions (Vitest 12 Tests)
**Command:** `npx vitest run src/test/OrderBookPanel.test.tsx`  
**Result:** **12 Passed, 0 Failed** (Duration: 2.70s).

### 4.5 Backend Regressions (Pytest 7 Tests)
**Command:** `backend\.venv\Scripts\pytest.exe backend/tests/test_b05_production_orderbook_engine.py`  
**Result:** **7 Passed, 0 Failed** (Duration: 0.39s).

---

## 5. Scope & Evidence Protection Audit

1. **No Production Benchmark Run:**  
   The full 60.0-second production benchmark runner was **NOT executed** during this task.
2. **Historical Telemetry Untouched:**  
   - `docs/b05_orderbook_production_telemetry.json` (LastWriteTime: `19-11-2026 14:00:04`)
   - `docs/b05_orderbook_production_telemetry_reverified.json` (LastWriteTime: `19-11-2026 14:00:04`)
   - `docs/b05_rev8_2026-11-19T11-26-10-106Z/*` (All 7 Rev8 files preserved with original checksums)
3. **Application Source Integrity:**  
   Zero lines modified in `src/`, `electron/`, or `backend/app/`.

---

## 6. Final Status

```
DEF-LOOP-01: RESOLVED
B05: NOT ACCEPTED
B06: STRICTLY BLOCKED
Production rerun: Requires separate authorization
```
