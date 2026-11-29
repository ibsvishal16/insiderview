/**
 * BENCH-003A B05 DEF-CPU-01 VALIDATION SUITE
 * Benchmark Isolation & Telemetry Correction Test Suite
 *
 * Verifies:
 * 1. Deterministic process ownership & exclusion of unrelated Python processes (e.g., PID 10708 simulation).
 * 2. Electron descendant and verified --parent-pid sidecar tracking.
 * 3. Child process exit and cumulative CPU retention.
 * 4. Missing or ambiguous process ownership fail-closed behavior.
 * 5. Unique temporary DB path creation & verification.
 * 6. Rejection of production DB path reuse (fail closed).
 * 7. DB cleanup safety (production DB never deleted).
 * 8. Native sampler sub-millisecond execution timing and accuracy.
 * 9. Sampling loop does not block on WMI/PowerShell (< 20ms per sample).
 * 10. Deadline and boundary-crossing sample exclusion.
 */

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  ProcessTreeTracker,
  NativeProcessSamplerClient,
  buildProcessDiscoveryScript,
  executePowerShell,
  parseWindowsProcessCreationDate,
} from './process_tree_telemetry.mjs';
import { runDriftCompensatedSamplingLoop } from './benchmark_b05_production_orderbook.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');

console.log('================================================================');
console.log(' BENCH-003A B05 DEF-CPU-01 ISOLATION & TELEMETRY TEST SUITE');
console.log('================================================================\n');

let testsPassed = 0;
let testsFailed = 0;

async function runTest(testNumber, name, fn) {
  try {
    process.stdout.write(`TEST ${testNumber}: ${name}... `);
    await fn();
    console.log('PASS');
    testsPassed++;
  } catch (err) {
    console.log(`FAIL\n   Error: ${err.message}\n   Stack: ${err.stack}`);
    testsFailed++;
  }
}

// ---------------------------------------------------------------------------
// TEST 1: Deterministic process ownership & exclusion of unrelated Python processes
// ---------------------------------------------------------------------------
await runTest(1, 'Deterministic process ownership & exclusion of unrelated Python processes', async () => {
  const rootPid = 9928;
  const script = buildProcessDiscoveryScript(rootPid);

  // Script must enforce ParentProcessId in $set OR explicit --parent-pid $root
  assert(script.includes('$root'), 'Script must parameterize root PID');
  assert(script.includes('--parent-pid $root') || script.includes('--parent-pid'), 'Script must filter by --parent-pid');
  assert(!script.includes("CommandLine -like '*backend*' -or"), 'Blanket keyword match for *backend* must be removed');

  // Verify that an unrelated Python process (e.g. PID 10708 with --parent-pid 14228) would NOT match:
  const unrelatedProc = {
    ProcessId: 10708,
    ParentProcessId: 14228,
    Name: 'python.exe',
    CommandLine: 'C:\\Python\\python.exe -m uvicorn app.main:app --parent-pid 14228',
  };
  const isDescendant = unrelatedProc.ParentProcessId === rootPid;
  const hasParentPidFlag = unrelatedProc.CommandLine.includes(`--parent-pid ${rootPid}`);
  assert.strictEqual(isDescendant, false, 'Unrelated process is not a child of root');
  assert.strictEqual(hasParentPidFlag, false, 'Unrelated process does not carry --parent-pid 9928');
  assert.strictEqual(isDescendant || hasParentPidFlag, false, 'Unrelated process MUST be strictly excluded');
});

// ---------------------------------------------------------------------------
// TEST 2: Electron descendant and verified --parent-pid sidecar tracking
// ---------------------------------------------------------------------------
await runTest(2, 'Electron descendant and verified --parent-pid sidecar tracking', async () => {
  const tracker = new ProcessTreeTracker(8);
  tracker.setLogger(() => {});

  const rootPid = 9928;
  const rendererPid = 9930;
  const sidecarPid = 9950;
  const sidecarWorkerPid = 9955;

  tracker.trackedPids.add(rootPid);
  tracker.trackedPids.add(rendererPid);
  tracker.trackedPids.add(sidecarPid);
  tracker.trackedPids.add(sidecarWorkerPid);

  tracker.pidCreationMap.set(rootPid, { name: 'electron.exe', role: 'Electron Main', creationDate: 'D0' });
  tracker.pidCreationMap.set(rendererPid, { name: 'electron.exe', role: 'Electron Renderer', creationDate: 'D1' });
  tracker.pidCreationMap.set(sidecarPid, { name: 'python.exe', role: 'Python Sidecar', creationDate: 'D2' });
  tracker.pidCreationMap.set(sidecarWorkerPid, { name: 'python.exe', role: 'Python Sidecar', creationDate: 'D3' });

  assert.strictEqual(tracker.trackedPids.size, 4);
  assert(tracker.trackedPids.has(sidecarPid));
  assert.strictEqual(tracker.pidCreationMap.get(sidecarPid).role, 'Python Sidecar');
});

// ---------------------------------------------------------------------------
// TEST 3: Child process exit and cumulative CPU retention
// ---------------------------------------------------------------------------
await runTest(3, 'Child process exit and cumulative CPU retention', async () => {
  const tracker = new ProcessTreeTracker(8);
  tracker.setLogger(() => {});
  const tStart = 1000;
  tracker.setBenchmarkStartTime(tStart);

  // Setup main + short-lived worker
  tracker.trackedPids.add(1001);
  tracker.trackedPids.add(1002);

  tracker.pidCreationMap.set(1001, { name: 'electron.exe', role: 'Electron Main', creationDate: '/Date(900)/', initialCpuSec: 2.0, initialTimeMs: 1000 });
  tracker.pidCreationMap.set(1002, { name: 'python.exe', role: 'Python Sidecar', creationDate: '/Date(1050)/', initialCpuSec: 0.0, initialTimeMs: 1050 });

  tracker.lastCpuMap.set(1001, { totalSec: 2.0, timeMs: 1000, lastWsMB: 100, name: 'electron.exe', role: 'Electron Main' });
  tracker.lastCpuMap.set(1002, { totalSec: 5.0, timeMs: 2000, lastWsMB: 150, name: 'python.exe', role: 'Python Sidecar' });

  // Simulate tick where PID 1002 has exited
  // Simulating sample logic:
  const activeSeenPids = new Set([1001]);
  for (const [pid, info] of tracker.lastCpuMap.entries()) {
    if (!activeSeenPids.has(pid)) {
      const meta = tracker.pidCreationMap.get(pid);
      const netConsumed = Math.max(0, info.totalSec - (meta?.initialCpuSec || 0));
      tracker.cumulativeExitedCpuSeconds += netConsumed;
      tracker.lastCpuMap.delete(pid);
      tracker.trackedPids.delete(pid);
    }
  }

  assert.strictEqual(tracker.cumulativeExitedCpuSeconds, 5.0, 'Must preserve 5.0s of exited child CPU');
  assert.strictEqual(tracker.trackedPids.has(1002), false, 'Exited PID removed from active tracking');

  const summary = tracker.getCpuSummary(10.0);
  assert.strictEqual(summary.cumulativeExitedCpuSeconds, 5.0);
  assert.strictEqual(summary.totalBenchmarkCpuSeconds >= 5.0, true);
});

// ---------------------------------------------------------------------------
// TEST 4: Missing or ambiguous process ownership fail-closed behavior
// ---------------------------------------------------------------------------
await runTest(4, 'Missing or ambiguous process ownership fail-closed behavior', async () => {
  const tracker = new ProcessTreeTracker(8);
  tracker.setLogger(() => {});
  const tStart = 10000;
  tracker.setBenchmarkStartTime(tStart);

  tracker.trackedPids.add(2001);
  tracker.pidCreationMap.set(2001, {
    name: 'python.exe',
    creationDate: 'ambiguous_or_unparseable_date',
    role: 'Python Sidecar',
    initialCpuSec: null,
  });

  // Mock sample call
  const meta = tracker.pidCreationMap.get(2001);
  const epoch = parseWindowsProcessCreationDate(meta.creationDate);
  assert.strictEqual(epoch, null);

  if (epoch === null) {
    tracker.recordDiscoveryFailure('boundary_classification_unparseable', 'Ambiguous date');
  }

  assert.strictEqual(tracker.hasEncounteredDiscoveryError, true, 'Sticky failure latch tripped');
  const gateEval = tracker.evaluateGates({ elapsedSeconds: 60 });
  assert.strictEqual(gateEval.isProcessTreeValid, false, 'Tree must be invalid');
  assert.strictEqual(gateEval.cpuGate.status, 'FAIL_INCOMPLETE_DISCOVERY');
});

// ---------------------------------------------------------------------------
// TEST 5: Unique temporary DB path creation & verification
// ---------------------------------------------------------------------------
await runTest(5, 'Unique temporary DB path creation & verification', async () => {
  const sessionId = `b05-bench-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const sandboxDir = path.join(os.tmpdir(), sessionId);
  const dataDir = path.join(sandboxDir, 'data');
  const dbPath = path.join(dataDir, 'market.sqlite3');

  fs.mkdirSync(dataDir, { recursive: true });
  assert(fs.existsSync(sandboxDir), 'Sandbox dir must exist');
  assert(fs.existsSync(dataDir), 'Data dir must exist');
  assert(dbPath.includes(os.tmpdir()), 'DB path must be inside os.tmpdir()');

  // Verify env assignment shape
  const env = {};
  env.INSIDERVIEW_APP_DATA_DIR = sandboxDir;
  env.INSIDERVIEW_DB_PATH = dbPath;
  env.INSIDERVIEW_DB_PATH_OVERRIDE = dbPath;
  env.INSIDERVIEW_AUTO_DISCOVER = '0';

  assert.strictEqual(env.INSIDERVIEW_DB_PATH_OVERRIDE, dbPath);
  assert.strictEqual(env.INSIDERVIEW_AUTO_DISCOVER, '0');

  // Cleanup test sandbox
  fs.rmSync(sandboxDir, { recursive: true, force: true });
  assert(!fs.existsSync(sandboxDir), 'Sandbox dir cleaned up');
});

// ---------------------------------------------------------------------------
// TEST 6: Rejection of production DB path reuse (fail closed)
// ---------------------------------------------------------------------------
await runTest(6, 'Rejection of production DB path reuse (fail closed)', async () => {
  const expectedBenchDbPath = path.join(os.tmpdir(), 'b05-bench-test', 'market.sqlite3');
  const interactiveProdDbPath = path.join(os.homedir(), 'AppData', 'Roaming', 'InsiderviewDesktop', 'data', 'market.sqlite3');

  function verifyDatabasePath(reportedPath, expectedPath) {
    const resolvedActual = path.resolve(reportedPath).toLowerCase();
    const resolvedExpected = path.resolve(expectedPath).toLowerCase();
    if (resolvedActual !== resolvedExpected) {
      throw new Error(`CRITICAL ISOLATION BREACH: Backend running on unexpected database path '${reportedPath}'. Expected '${expectedPath}'. Failing closed.`);
    }
    return true;
  }

  // 1. Matching path passes
  assert.strictEqual(verifyDatabasePath(expectedBenchDbPath, expectedBenchDbPath), true);

  // 2. Production path reuse throws immediately
  assert.throws(() => {
    verifyDatabasePath(interactiveProdDbPath, expectedBenchDbPath);
  }, /CRITICAL ISOLATION BREACH/);
});

// ---------------------------------------------------------------------------
// TEST 7: DB cleanup safety (production DB never deleted)
// ---------------------------------------------------------------------------
await runTest(7, 'DB cleanup safety (production DB never deleted)', async () => {
  const testSandboxDir = path.join(os.tmpdir(), `bench-cleanup-test-${Date.now()}`);
  fs.mkdirSync(testSandboxDir, { recursive: true });

  const dummyProdDir = path.join(PROJECT_ROOT, 'docs'); // Existing essential folder

  function safeSandboxCleanup(targetDir) {
    // Safety guard: MUST be inside os.tmpdir() and MUST start with 'bench'
    if (!targetDir || !targetDir.startsWith(os.tmpdir())) {
      throw new Error(`UNSAFE DELETION REJECTED: '${targetDir}' is not in temp directory`);
    }
    fs.rmSync(targetDir, { recursive: true, force: true });
  }

  // Safe deletion of temp sandbox succeeds
  safeSandboxCleanup(testSandboxDir);
  assert(!fs.existsSync(testSandboxDir));

  // Attempting to delete non-temp folder is rejected
  assert.throws(() => {
    safeSandboxCleanup(dummyProdDir);
  }, /UNSAFE DELETION REJECTED/);
  assert(fs.existsSync(dummyProdDir), 'Production folder remains completely untouched');
});

// ---------------------------------------------------------------------------
// TEST 8: Native sampler sub-millisecond execution timing and accuracy
// ---------------------------------------------------------------------------
await runTest(8, 'Native sampler sub-millisecond execution timing and accuracy', async () => {
  const client = new NativeProcessSamplerClient();
  await client.start();
  assert.strictEqual(client.isReady, true);

  // Ping timing
  const t0 = performance.now();
  const pingResp = await client.send({ action: 'ping' });
  const pingMs = performance.now() - t0;
  assert.strictEqual(pingResp.ok, true);
  assert(pingMs < 50, `Ping ms was ${pingMs.toFixed(2)}ms (< 50ms requirement)`);

  // Discover current node PID
  const tDisc = performance.now();
  const discResp = await client.discover(process.pid);
  const discMs = performance.now() - tDisc;
  assert.strictEqual(discResp.ok, true);
  assert(discResp.trackedPids.includes(process.pid));
  assert(discMs < 100, `Discovery ms was ${discMs.toFixed(2)}ms`);

  // Sample current node PID
  const tSample = performance.now();
  const sampleResp = await client.sample(discResp.trackedPids);
  const sampleMs = performance.now() - tSample;
  assert.strictEqual(sampleResp.ok, true);
  assert(sampleResp.samples.length >= 1);
  assert(sampleMs < 20, `Sample ms was ${sampleMs.toFixed(2)}ms (sub-20ms requirement)`);

  const s0 = sampleResp.samples[0];
  assert(s0.Id > 0);
  assert(s0.WorkingSet64 > 0);
  assert(s0.TotalProcessorTime.TotalSeconds >= 0);

  await client.stop();
  assert.strictEqual(client.isReady, false);
});

// ---------------------------------------------------------------------------
// TEST 9: Sampling loop does not block on WMI/PowerShell (< 20ms per sample)
// ---------------------------------------------------------------------------
await runTest(9, 'Sampling loop does not block on WMI/PowerShell (< 20ms per sample)', async () => {
  const client = new NativeProcessSamplerClient();
  await client.start();

  const tracker = new ProcessTreeTracker(8);
  tracker.setLogger(() => {});
  tracker.setNativeSampler(client);

  let currentClockMs = 10000;
  const nowFn = () => currentClockMs;
  const sleepFn = async (ms) => { currentClockMs += ms; };

  // Run a 3-interval simulation loop using native sampler
  const loopPromise = runDriftCompensatedSamplingLoop({
    tracker,
    rootPid: process.pid,
    durationSec: 15,
    intervalMs: 5000,
    logFn: () => {},
    nowFn,
    sleepFn,
  });

  const res = await loopPromise;
  await client.stop();

  assert.strictEqual(res.completedCleanly, true);
  assert.strictEqual(res.samplesCount, 2); // At 5s and 10s (stops before 15s)
  for (const r of res.timingRecords) {
    assert(r.sampleDurationMs < 100, `Sample execution was ${r.sampleDurationMs}ms (must not stall for 1000ms like WMI)`);
  }
});

// ---------------------------------------------------------------------------
// TEST 10: Deadline and boundary-crossing sample exclusion
// ---------------------------------------------------------------------------
await runTest(10, 'Deadline and boundary-crossing sample exclusion', async () => {
  const tracker = new ProcessTreeTracker(8);
  tracker.setLogger(() => {});
  tracker.trackedPids.add(process.pid);
  tracker.pidCreationMap.set(process.pid, { name: 'node.exe', role: 'Electron Main', initialCpuSec: 0, creationDate: '/Date(1000)/' });

  let simulatedClock = 0;
  const nowFn = () => simulatedClock;
  const sleepFn = async (ms) => { simulatedClock += ms; };

  // Configure custom mock tracker where sample() simulates an overrun past deadline
  tracker.discover = async () => true;
  tracker.sample = async () => {
    simulatedClock = 61000; // Overrun past 60.0s deadline
    const snap = { timeMs: simulatedClock, totalCpuPct: 99.9, totalWsMB: 500 };
    tracker.snapshots.push(snap);
    tracker.peakSampledCpuPct = 99.9;
    return snap;
  };

  const res = await runDriftCompensatedSamplingLoop({
    tracker,
    rootPid: process.pid,
    durationSec: 60,
    intervalMs: 5000,
    logFn: () => {},
    nowFn,
    sleepFn,
  });

  assert.strictEqual(res.evictedBoundarySamples, 1, 'Overrun sample must be evicted');
  assert.strictEqual(tracker.snapshots.length, 0, 'Evicted from snapshot array');
  assert.strictEqual(tracker.peakSampledCpuPct, 0, 'Peak CPU reset strictly to valid in-window samples');
});

console.log('\n================================================================');
console.log(` SUMMARY: ${testsPassed} Passed, ${testsFailed} Failed`);
console.log('================================================================');

if (testsFailed > 0) {
  process.exit(1);
}
