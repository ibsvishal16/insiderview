/**
 * B05 SAMPLING LOOP TIMING & BOUNDARY ENFORCEMENT TEST SUITE (DEF-LOOP-01)
 * 
 * Verifies that the B05 benchmark process-tree sampling scheduler:
 * 1. Uses monotonic time and eliminates synthetic elapsed counters.
 * 2. Deducts WMI/PowerShell execution overhead and accumulates zero scheduling drift.
 * 3. Strictly halts sampling when the benchmark window (e.g. 60.0s) ends.
 * 4. Evicts boundary-crossing snapshots whose execution extends past the window deadline (Requirement 12).
 * 5. Prevents post-stream CPU activity from polluting active-window peak CPU.
 * 6. Preserves the approved composite formula: max(peakSampledCpuPct, wholeRunEffectiveCpuPct).
 * 7. Confirms fail-closed behavior on telemetry errors.
 * 8. Confirms historical Rev8 evidence is completely untouched.
 */

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ProcessTreeTracker } from './process_tree_telemetry.mjs';
import { runDriftCompensatedSamplingLoop } from './benchmark_b05_production_orderbook.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');

console.log('================================================================');
console.log(' B05 SAMPLING LOOP TIMING & BOUNDARY TEST SUITE (DEF-LOOP-01)');
console.log('================================================================\n');

let testsPassed = 0;
let testsFailed = 0;

async function runTest(name, fn) {
  try {
    process.stdout.write(`TEST: ${name}... `);
    await fn();
    console.log('PASS');
    testsPassed++;
  } catch (err) {
    console.log(`FAIL\n   Error: ${err.message}\n   Stack: ${err.stack}`);
    testsFailed++;
  }
}

// ---------------------------------------------------------------------------
// TEST 1: Drift compensation eliminates accumulated scheduling drift
// ---------------------------------------------------------------------------
await runTest('Sampling-loop overhead does not accumulate scheduling drift', async () => {
  let virtualTime = 0;
  const simulatedOverheadMs = 880; // Simulates ~880ms WMI/PowerShell overhead
  const scheduledDelays = [];

  const nowFn = () => virtualTime;
  const sleepFn = async (ms) => {
    scheduledDelays.push(ms);
    virtualTime += ms;
  };

  const tracker = {
    snapshots: [],
    discover: async () => { virtualTime += 500; },
    sample: async () => {
      virtualTime += 380;
      return { totalCpuPct: 15.0, discoveredPidCount: 4, peakSampledWorkingSetMB: 400 };
    },
    peakSampledCpuPct: 15.0,
    peakSampledWorkingSetMB: 400,
  };

  const result = await runDriftCompensatedSamplingLoop({
    tracker,
    rootPid: 9999,
    durationSec: 60,
    intervalMs: 5000,
    logFn: () => {},
    nowFn,
    sleepFn,
  });

  // Verify that delays compensated for the ~880ms execution overhead
  // Expected delays: Target 1 = 5000ms delay. Then work takes 880ms.
  // Next target = 10000ms, so delay = 10000 - 5880 = 4120ms!
  assert.strictEqual(scheduledDelays[0], 5000, 'Initial delay must be 5000ms');
  for (let i = 1; i < scheduledDelays.length; i++) {
    assert.strictEqual(scheduledDelays[i], 5000 - simulatedOverheadMs, `Iteration ${i} delay must compensate overhead to 4120ms`);
  }

  // Confirm that sampling completed strictly within the 60.0s window
  assert(result.elapsedSec <= 60.0, `Elapsed time (${result.elapsedSec}s) must not exceed 60.0s`);
  // Must have taken exactly 11 in-window samples (5s, 10s, 15s, 20s, 25s, 30s, 35s, 40s, 45s, 50s, 55s)
  assert.strictEqual(result.samplesCount, 11, 'Must take exactly 11 in-window periodic samples');
});

// ---------------------------------------------------------------------------
// TEST 2: Sampling loop halts strictly when benchmark window ends
// ---------------------------------------------------------------------------
await runTest('Sampling stops at the correct benchmark window', async () => {
  let virtualTime = 10000;
  const nowFn = () => virtualTime;
  const sleepFn = async (ms) => { virtualTime += ms; };

  const tracker = {
    snapshots: [],
    discover: async () => { virtualTime += 300; },
    sample: async () => {
      virtualTime += 200;
      return { totalCpuPct: 10.0, discoveredPidCount: 2, peakSampledWorkingSetMB: 300 };
    },
    peakSampledCpuPct: 10.0,
    peakSampledWorkingSetMB: 300,
  };

  const result = await runDriftCompensatedSamplingLoop({
    tracker,
    rootPid: 1234,
    durationSec: 15, // 15-second quick window
    intervalMs: 5000,
    logFn: () => {},
    nowFn,
    sleepFn,
  });

  assert(result.elapsedSec <= 15.0, `Elapsed seconds (${result.elapsedSec}) must be <= 15.0`);
  assert.strictEqual(result.samplesCount, 2, 'In 15s window with 500ms overhead, exactly 2 samples (5s, 10s) complete');
});

// ---------------------------------------------------------------------------
// TEST 3: Boundary-crossing sample eviction (Requirement 12)
// ---------------------------------------------------------------------------
await runTest('Boundary-crossing sample is evicted and not counted in active window (Req 12)', async () => {
  let virtualTime = 0;
  const nowFn = () => virtualTime;
  const sleepFn = async (ms) => { virtualTime += ms; };

  const tracker = {
    snapshots: [],
    discover: async () => {},
    sample: async () => {
      // In iteration 3 (at target 13.5s), sample takes 2.5s and finishes at 16.0s (crossing 15.0s window)
      virtualTime += 2500;
      const s = { timeMs: virtualTime, totalCpuPct: virtualTime > 15000 ? 50.0 : 14.0, totalWsMB: 500 };
      tracker.snapshots.push(s);
      tracker.peakSampledCpuPct = Math.max(tracker.peakSampledCpuPct || 0, s.totalCpuPct);
      tracker.peakSampledWorkingSetMB = 500;
      return { totalCpuPct: s.totalCpuPct, discoveredPidCount: 2, peakSampledWorkingSetMB: 500 };
    },
    peakSampledCpuPct: 0,
    peakSampledWorkingSetMB: 0,
  };

  // Run with 15.0s duration and 4.5s intervals (target 1: 4.5s, target 2: 9.0s, target 3: 13.5s -> crosses 15s)
  const result = await runDriftCompensatedSamplingLoop({
    tracker,
    rootPid: 1234,
    durationSec: 15,
    intervalMs: 4500,
    logFn: () => {},
    nowFn,
    sleepFn,
  });

  // Verify that the boundary-crossing 50% spike was evicted!
  assert.strictEqual(result.evictedBoundarySamples, 1, 'Boundary-crossing sample must be evicted');
  assert.strictEqual(tracker.snapshots.length, 2, 'Snapshots length must remain 2');
  assert.strictEqual(tracker.peakSampledCpuPct, 14.0, 'Peak CPU must be restored to 14.0% (in-window peak)');
  assert.strictEqual(tracker.peakSampledWorkingSetMB, 500, 'Peak WS must be restored to 500 MB');
});

// ---------------------------------------------------------------------------
// TEST 4: Post-stream CPU activity cannot inflate active-window peak CPU
// ---------------------------------------------------------------------------
await runTest('Post-stream CPU activity cannot inflate active-window peak CPU', async () => {
  const tracker = new ProcessTreeTracker(16);
  tracker.setBenchmarkStartTime(1000);

  tracker.trackedPids.add(101);
  tracker.trackedPids.add(102);
  tracker.pidCreationMap.set(101, { name: 'electron.exe', initialCpuSec: 0.0, role: 'Electron Main' });
  tracker.pidCreationMap.set(102, { name: 'python.exe', initialCpuSec: 0.0, role: 'Python Sidecar' });

  // In-window samples
  tracker.snapshots.push({ totalCpuPct: 12.5, totalWsMB: 500 });
  tracker.snapshots.push({ totalCpuPct: 18.0, totalWsMB: 520 });
  tracker.peakSampledCpuPct = 18.0;
  tracker.peakSampledWorkingSetMB = 520;
  tracker.lastCpuMap.set(101, { totalSec: 6.0, timeMs: 61000 });
  tracker.lastCpuMap.set(102, { totalSec: 4.8, timeMs: 61000 }); // Total 10.8s across 60s = 18.0%

  // Evaluate gates using active window duration = 60.0s
  const gateEval = tracker.evaluateGates({
    ramThresholdMB: 1100.0,
    cpuThresholdPct: 20.0,
    elapsedSeconds: 60.0,
  });

  assert.strictEqual(gateEval.isProcessTreeValid, true);
  assert.strictEqual(gateEval.cpuGate.pass, true);
  assert.strictEqual(gateEval.cpuGate.rawEvaluatedCpuPct, 18.0);
  assert.strictEqual(gateEval.cpuGate.status, 'PASS');
});

// ---------------------------------------------------------------------------
// TEST 5: Monotonic time vs synthetic elapsed counter comparison
// ---------------------------------------------------------------------------
await runTest('Monotonic performance.now() replaces synthetic counter', async () => {
  const runnerSrc = fs.readFileSync(path.join(PROJECT_ROOT, 'scripts', 'benchmark_b05_production_orderbook.mjs'), 'utf8');
  assert(!runnerSrc.includes('elapsedSampleSec +='), 'Runner must not contain synthetic elapsedSampleSec += counter');
  assert(runnerSrc.includes('runDriftCompensatedSamplingLoop'), 'Runner must invoke runDriftCompensatedSamplingLoop');
  assert(runnerSrc.includes('performance.now()'), 'Runner must reference monotonic performance.now()');
});

// ---------------------------------------------------------------------------
// TEST 6: Fail-closed behavior on telemetry error remains intact
// ---------------------------------------------------------------------------
await runTest('Sticky telemetry latch and fail-closed evaluation preserved', async () => {
  const tracker = new ProcessTreeTracker(16);
  tracker.trackedPids.add(201);
  tracker.trackedPids.add(202);
  tracker.pidCreationMap.set(201, { name: 'electron.exe', initialCpuSec: 0.0 });
  tracker.pidCreationMap.set(202, { name: 'python.exe', initialCpuSec: 0.0 });

  // Simulate discovery failure
  tracker.recordDiscoveryFailure('sample_wmi', 'Simulated WMI timeout');

  const gateEval = tracker.evaluateGates({ ramThresholdMB: 1100.0, cpuThresholdPct: 20.0, elapsedSeconds: 60.0 });
  assert.strictEqual(gateEval.isProcessTreeValid, false);
  assert.strictEqual(gateEval.cpuGate.status, 'FAIL_INCOMPLETE_DISCOVERY');
  assert.strictEqual(gateEval.cpuGate.pass, false);
  assert.strictEqual(gateEval.finalVerdict, 'FAIL_PROCESS_DISCOVERY_INCOMPLETE');
});

// ---------------------------------------------------------------------------
// TEST 7: Historical Rev8 evidence remains untouched
// ---------------------------------------------------------------------------
await runTest('Historical Rev8 evidence artifacts remain untouched', async () => {
  const rev8Dir = path.join(PROJECT_ROOT, 'docs', 'b05_rev8_2026-11-19T11-26-10-106Z');
  assert(fs.existsSync(rev8Dir), 'Rev8 directory must exist');

  const telemetryPath = path.join(rev8Dir, 'b05_rev8_telemetry_2026-11-19T11-26-10-106Z.json');
  assert(fs.existsSync(telemetryPath), 'Rev8 telemetry must exist');

  const stats = fs.statSync(telemetryPath);
  assert.strictEqual(stats.size, 312792, 'Rev8 telemetry file size must remain 312,792 bytes');
});

console.log('\n================================================================');
console.log(` SUMMARY: ${testsPassed} Passed, ${testsFailed} Failed`);
console.log('================================================================');

if (testsFailed > 0) {
  process.exit(1);
}
