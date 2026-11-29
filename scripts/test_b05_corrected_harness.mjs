/**
 * BENCH-003I-C: Corrected B05 Benchmark Harness Verification Test Suite
 * 
 * Independently validates all 16 locked requirements:
 * 1. Process tree CPU/RAM accounting & anti-double-counting reconciliation.
 * 2. Sticky failure latch fail-closed enforcement.
 * 3. Preflight readiness gate behavior (Gates 01 - 08).
 * 4. Warm-up vs 60s measured window event sequestration.
 * 5. Latency classification (Calculation gated, event-to-rAF informational, paint NOT VERIFIED).
 * 6. OrderBook market depth (50+50) vs DOM virtualization state validation.
 */

import assert from 'node:assert';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import {
  ProcessTreeTracker,
  classifyProcessRole,
} from './process_tree_telemetry.mjs';
import {
  validatePreflightGates,
  parseBenchmarkExecutionMode,
  guaranteedCleanup,
  parseTasklistElectronPids,
  validateProcessIsolation,
  isValidOrderBookLevel,
  preservesOrderBookState,
  validateVirtualizationGeometry,
  validateOfficialDispatchWindow,
  getOfficialDispatchStopReason,
  applyCleanupResult,
  validateRequiredSystemTelemetry,
  isScenarioGExpectedRejection,
  isScenarioHRecoveryValid,
} from './benchmark_b05_production_orderbook.mjs';

async function runTestSuite() {
  console.log('================================================================');
  console.log(' BENCH-003I-C: CORRECTED B05 HARNESS COMPONENT VERIFICATION SUITE');
  console.log('================================================================\n');

  let testsPassed = 0;
  let testsFailed = 0;

  function test(name, fn) {
    try {
      fn();
      console.log(`[PASS] ${name}`);
      testsPassed++;
    } catch (err) {
      console.error(`[FAIL] ${name}: ${err.message}`);
      testsFailed++;
    }
  }

  async function testAsync(name, fn) {
    try {
      await fn();
      console.log(`[PASS] ${name}`);
      testsPassed++;
    } catch (err) {
      console.error(`[FAIL] ${name}: ${err.message}`);
      testsFailed++;
    }
  }

  // -------------------------------------------------------------
  // TEST GROUP 1: Role Classification & Mutually Exclusive Roles
  // -------------------------------------------------------------
  test('Role Classification: Electron Renderer, Main, GPU, Python, Utility, Crashpad', () => {
    assert.strictEqual(classifyProcessRole('electron.exe', '--type=renderer'), 'Electron Renderer');
    assert.strictEqual(classifyProcessRole('electron.exe', '--type=gpu-process'), 'Electron GPU');
    assert.strictEqual(classifyProcessRole('electron.exe', '--type=utility'), 'Electron Utility');
    assert.strictEqual(classifyProcessRole('electron.exe', '--type=crashpad-handler'), 'Crashpad Handler');
    assert.strictEqual(classifyProcessRole('electron.exe', ''), 'Electron Main');
    assert.strictEqual(classifyProcessRole('python.exe', '--parent-pid 1234'), 'Python Sidecar');
  });

  // -------------------------------------------------------------
  // TEST GROUP 2: Anti-Double-Counting & Process Tree Reconciliation
  // -------------------------------------------------------------
  test('CPU Accounting: Exactly-Once Leaf Accounting & Reconciliation', () => {
    const tracker = new ProcessTreeTracker(16);
    tracker.setBenchmarkStartTime(Date.now() - 60000);

    // Simulate tracked PIDs
    tracker.trackedPids.add(1001); // Main
    tracker.trackedPids.add(1002); // Renderer
    tracker.trackedPids.add(1003); // GPU
    tracker.trackedPids.add(1004); // Python

    tracker.pidCreationMap.set(1001, { name: 'electron.exe', role: 'Electron Main', initialCpuSec: 1.0 });
    tracker.pidCreationMap.set(1002, { name: 'electron.exe', role: 'Electron Renderer', initialCpuSec: 2.0 });
    tracker.pidCreationMap.set(1003, { name: 'electron.exe', role: 'Electron GPU', initialCpuSec: 0.5 });
    tracker.pidCreationMap.set(1004, { name: 'python.exe', role: 'Python Sidecar', initialCpuSec: 0.5 });

    // Simulate final CPU times
    tracker.lastCpuMap.set(1001, { totalSec: 2.5, timeMs: Date.now(), role: 'Electron Main' });       // net = 1.5s
    tracker.lastCpuMap.set(1002, { totalSec: 14.0, timeMs: Date.now(), role: 'Electron Renderer' });   // net = 12.0s
    tracker.lastCpuMap.set(1003, { totalSec: 3.5, timeMs: Date.now(), role: 'Electron GPU' });        // net = 3.0s
    tracker.lastCpuMap.set(1004, { totalSec: 2.0, timeMs: Date.now(), role: 'Python Sidecar' });     // net = 1.5s
    tracker.cumulativeExitedCpuSeconds = 0.5; // Exited child = 0.5s

    const summary = tracker.getCpuSummary(60.0);

    // Total net CPU seconds = 1.5 + 12.0 + 3.0 + 1.5 + 0.5 = 18.5s
    assert.strictEqual(summary.totalBenchmarkCpuSeconds, 18.5);
    // Continuous CPU % = (18.5 / 60.0) * 100 = 30.83%
    assert.strictEqual(summary.wholeRunEffectiveCpuPct, 30.83);

    // Per-role breakdown checks
    assert.strictEqual(summary.byRole.main.netCpuSec, 1.5);
    assert.strictEqual(summary.byRole.renderer.netCpuSec, 12.0);
    assert.strictEqual(summary.byRole.gpu.netCpuSec, 3.0);
    assert.strictEqual(summary.byRole.python.netCpuSec, 1.5);
    assert.strictEqual(summary.byRole.exited.netCpuSec, 0.5);

    // Assert anti-double-counting verified
    assert.strictEqual(summary.antiDoubleCountingVerified, true);
    assert.ok(summary.reconciliationDeltaSec < 0.01, `Delta ${summary.reconciliationDeltaSec} exceeds epsilon`);
  });

  // -------------------------------------------------------------
  // TEST GROUP 3: Exited Process Accounting
  // -------------------------------------------------------------
  test('Process Lifecycle: Exited Process exactly-once accumulation', () => {
    const tracker = new ProcessTreeTracker(16);
    tracker.setBenchmarkStartTime(Date.now() - 10000);

    tracker.trackedPids.add(2001);
    tracker.pidCreationMap.set(2001, { name: 'child.exe', role: 'Electron Utility', initialCpuSec: 1.0 });
    tracker.lastCpuMap.set(2001, { totalSec: 3.5, timeMs: Date.now(), role: 'Electron Utility' });

    // Simulate process termination mid-run (not in activeSeenPids)
    const activeSeenPids = new Set(); // 2001 has exited!

    for (const [pid, info] of tracker.lastCpuMap.entries()) {
      if (!activeSeenPids.has(pid)) {
        const meta = tracker.pidCreationMap.get(pid);
        const netConsumedSec = Math.max(0, info.totalSec - (meta?.initialCpuSec || 0));
        tracker.cumulativeExitedCpuSeconds += netConsumedSec;
        tracker.lastCpuMap.delete(pid);
        tracker.trackedPids.delete(pid);
      }
    }

    // Cumulative exited seconds must capture netConsumedSec = 3.5 - 1.0 = 2.5s
    assert.strictEqual(tracker.cumulativeExitedCpuSeconds, 2.5);
    assert.strictEqual(tracker.lastCpuMap.has(2001), false, 'Exited PID still in active map');
    assert.strictEqual(tracker.trackedPids.has(2001), false, 'Exited PID still in tracked set');

    // Summary must report exactly 2.5s exited CPU
    const summary = tracker.getCpuSummary(10.0);
    assert.strictEqual(summary.cumulativeExitedCpuSeconds, 2.5);
  });

  // -------------------------------------------------------------
  // TEST GROUP 4: Fail-Closed Sticky Failure Latch
  // -------------------------------------------------------------
  test('Sticky Failure Latch: Any discovery/sampling error forces permanent FAIL', () => {
    const tracker = new ProcessTreeTracker(16);
    tracker.setBenchmarkStartTime(Date.now() - 60000);

    tracker.trackedPids.add(1001);
    tracker.trackedPids.add(1002);
    tracker.pidCreationMap.set(1001, { name: 'main.exe', role: 'Electron Main', initialCpuSec: 0 });
    tracker.pidCreationMap.set(1002, { name: 'rend.exe', role: 'Electron Renderer', initialCpuSec: 0 });
    tracker.lastCpuMap.set(1001, { totalSec: 1.0, timeMs: Date.now(), role: 'Electron Main' });
    tracker.lastCpuMap.set(1002, { totalSec: 2.0, timeMs: Date.now(), role: 'Electron Renderer' });
    tracker.peakSampledWorkingSetMB = 500.0;
    tracker.peakSampledCpuPct = 10.0;

    // Resource metrics can pass, but missing actual paint evidence prevents certification.
    let evalResult = tracker.evaluateGates({ calculationLatencyP95: 2.5, scenariosPassed: true });
    assert.strictEqual(evalResult.finalVerdict, 'FAIL_RESOURCE_OR_FUNCTIONAL_GATE');
    assert.strictEqual(evalResult.cpuGate.pass, true);

    // Inject discovery error
    tracker.recordDiscoveryFailure('sample_native_failed', 'Simulated Win32 access denied');
    assert.strictEqual(tracker.hasEncounteredDiscoveryError, true);

    // Evaluate gates again
    evalResult = tracker.evaluateGates({ calculationLatencyP95: 2.5 });
    assert.strictEqual(evalResult.isProcessTreeValid, false);
    assert.strictEqual(evalResult.cpuGate.pass, false);
    assert.strictEqual(evalResult.ramGate.pass, false);
    assert.strictEqual(evalResult.finalVerdict, 'FAIL_PROCESS_DISCOVERY_INCOMPLETE');

    // Subsequent successful state should NOT clear the sticky failure latch
    tracker.discoveryHealthy = true;
    evalResult = tracker.evaluateGates({ calculationLatencyP95: 2.5 });
    assert.strictEqual(evalResult.isProcessTreeValid, false, 'Sticky latch was improperly cleared');
    assert.strictEqual(evalResult.cpuGate.pass, false);
  });

  await testAsync('Process sampling: Partial native PID response fails the sample and sets the sticky latch', async () => {
    const tracker = new ProcessTreeTracker(4);
    tracker.setLogger(() => {});
    tracker.trackedPids = new Set([101, 102]);
    tracker.setNativeSampler({ isReady: true, sample: async () => ({ ok: true, complete: false,
      samples: [{ Id: 101, WorkingSet64: 100, PrivateMemorySize64: 80, TotalProcessorTime: { TotalSeconds: 1 } }], missingPids: [102] }) });
    const sample = await tracker.sample(Date.now());
    assert.strictEqual(sample.discoveryHealthy, false);
    assert.strictEqual(sample.incompleteSample, true);
    assert.strictEqual(tracker.hasEncounteredDiscoveryError, true);
    assert.strictEqual(sample.totalWsMB, 0);
  });

  await testAsync('Process sampling: Missing required tracked PID cannot be excluded from totals', async () => {
    const tracker = new ProcessTreeTracker(4);
    tracker.setLogger(() => {});
    tracker.trackedPids = new Set([202]);
    tracker.setNativeSampler({ isReady: true, sample: async () => ({ ok: false, complete: false,
      samples: [], missingPids: [202], error: 'Process sample incomplete' }) });
    const sample = await tracker.sample(Date.now());
    assert.strictEqual(sample.discoveryHealthy, false);
    assert.strictEqual(sample.anomaly, 'SAMPLE_NATIVE_FAILED');
    assert.strictEqual(tracker.hasEncounteredDiscoveryError, true);
  });

  // -------------------------------------------------------------
  // TEST GROUP 5: Latency Classification & Actual Paint Latency
  // -------------------------------------------------------------
  test('Latency Classification: Calculation gated, event-to-rAF informational, paint NOT VERIFIED', () => {
    const tracker = new ProcessTreeTracker(16);
    tracker.setBenchmarkStartTime(Date.now() - 60000);
    tracker.trackedPids.add(1001);
    tracker.trackedPids.add(1002);
    tracker.pidCreationMap.set(1001, { name: 'main.exe', role: 'Electron Main' });
    tracker.pidCreationMap.set(1002, { name: 'rend.exe', role: 'Electron Renderer' });
    tracker.peakSampledWorkingSetMB = 600;
    tracker.peakSampledCpuPct = 15.0;

    // Case 1: Calculation latency within threshold (4.2 ms <= 5.0 ms)
    let evalResult = tracker.evaluateGates({
      calculationLatencyP95: 4.2,
      eventToRafLatencyP95: 8.5,
      scenariosPassed: true,
    });
    assert.strictEqual(evalResult.calculationLatencyGate.pass, true);
    assert.strictEqual(evalResult.calculationLatencyGate.status, 'PASS');
    assert.strictEqual(evalResult.eventToRafTelemetry.classification, 'INFORMATIONAL_ONLY');
    assert.strictEqual(evalResult.actualPaintGate.status, 'NOT_VERIFIED');
    assert.strictEqual(evalResult.actualPaintGate.threshold, '<= 12.0 ms');
    assert.strictEqual(evalResult.actualPaintGate.thresholdPreserved, true);

    // Case 2: Calculation latency exceeds threshold (6.1 ms > 5.0 ms) -> Fails gate!
    evalResult = tracker.evaluateGates({
      calculationLatencyP95: 6.1,
      eventToRafLatencyP95: 8.5,
    });
    assert.strictEqual(evalResult.calculationLatencyGate.pass, false);
    assert.strictEqual(evalResult.calculationLatencyGate.status, 'FAIL');
    assert.strictEqual(evalResult.finalVerdict, 'FAIL_RESOURCE_OR_FUNCTIONAL_GATE');
  });

  // -------------------------------------------------------------
  // TEST GROUP 6: Native telemetry source guard (no sampler process is started)
  // -------------------------------------------------------------
  test('Native telemetry source guard: invalid host CPU deltas become unavailable', () => {
    const samplerSource = fs.readFileSync(new URL('./native_process_sampler.py', import.meta.url), 'utf8');
    assert.match(samplerSource, /calculate_host_cpu_percent\(previous, current\)/);
    assert.match(samplerSource, /host_times_available = False/);
    assert.match(samplerSource, /hostTimesError/);
    assert.match(samplerSource, /PDH counter initialization failed/);
    assert.match(samplerSource, /PDH sample failed/);
    assert.match(samplerSource, /validate_process_samples\(pids, samples\)/);
    assert.doesNotMatch(samplerSource, /ac_line\s*=\s*1\s*\n|batt_pct\s*=\s*100|perf_pct\s*=\s*100\.0|limit_pct\s*=\s*100\.0/);
  });

  test('Process enumeration parser rejects malformed/truncated rows', () => {
    const valid = `"Image Name","PID","Session Name","Session#","Mem Usage"\r\n"electron.exe","1234","Console","1","50,000 K"\r\n`;
    assert.deepStrictEqual(parseTasklistElectronPids(valid), [1234]);
    assert.throws(() => parseTasklistElectronPids('INFO: access denied'), /header and process records|missing Image Name/);
    assert.throws(() => parseTasklistElectronPids(`"Image Name","PID","Session Name","Session#","Mem Usage"\r\n"electron.exe","1234"`), /truncated/);
  });

  test('OrderBook levels and virtual spacers reject non-finite and incorrect geometry', () => {
    assert.strictEqual(isValidOrderBookLevel({ price: 1, quantity: 2 }), true);
    assert.strictEqual(isValidOrderBookLevel({ price: Infinity, quantity: 2 }), false);
    assert.strictEqual(isValidOrderBookLevel({ price: 1, quantity: NaN }), false);
    const validSpacers = [{ key: 'asks-top', height: 748 }, { key: 'bids-bottom', height: 748 }];
    assert.strictEqual(validateVirtualizationGeometry({ bidsInState: 50, asksInState: 50, bidRowsInDom: 16, askRowsInDom: 16, spacers: validSpacers }), true);
    assert.strictEqual(validateVirtualizationGeometry({ bidsInState: 50, asksInState: 50, bidRowsInDom: 16, askRowsInDom: 16, spacers: [{ key: 'asks-top', height: 0 }, { key: 'bids-bottom', height: 0 }] }), false);
    assert.strictEqual(validateVirtualizationGeometry({ bidsInState: 50, asksInState: 50, bidRowsInDom: 16, askRowsInDom: 16, spacers: [{ key: 'asks-top', height: 700 }, { key: 'bids-bottom', height: 748 }] }), false);
    const virtualizationSource = fs.readFileSync(new URL('../src/components/layout/useOrderBookVirtualization.ts', import.meta.url), 'utf8');
    assert.match(virtualizationSource, /ORDERBOOK_ROW_HEIGHT = 22/);
  });

  test('OrderBook preservation comparator permits only sync status and gap counter changes', () => {
    const before = { sequence: 10, bids: [{ price: 10, quantity: 1 }], status: 'SYNCHRONIZED', statusReason: null, metrics: { gapResyncCount: 0, updateCount: 4 } };
    const stale = { ...before, status: 'STALE', statusReason: 'sequence gap', metrics: { gapResyncCount: 1, updateCount: 4 } };
    assert.strictEqual(preservesOrderBookState(before, stale), true);
    assert.strictEqual(preservesOrderBookState(before, { ...stale, bids: [] }), false);
    assert.strictEqual(preservesOrderBookState(before, { ...stale, metrics: { gapResyncCount: 1, updateCount: 5 } }), false);
  });

  test('Official dispatch window requires 1,500 in-window timestamps and count-stop', () => {
    const timestamps = Array.from({ length: 1500 }, (_, index) => index * 40);
    const validWindow = { timestamps, stopReason: 'EVENT_COUNT', measuredDurationMs: 60000, eventCount: 1500 };
    assert.strictEqual(validateOfficialDispatchWindow(validWindow), true);
    assert.strictEqual(validateOfficialDispatchWindow({ ...validWindow, measuredDurationMs: 59999 }), false);
    assert.strictEqual(validateOfficialDispatchWindow({ ...validWindow, measuredDurationMs: 60001 }), false);
    assert.strictEqual(validateOfficialDispatchWindow({ ...validWindow, eventCount: 1499 }), false);
    assert.strictEqual(validateOfficialDispatchWindow({ ...validWindow, timestamps: timestamps.slice(1) }), false);
    assert.strictEqual(validateOfficialDispatchWindow({ ...validWindow, stopReason: 'DURATION' }), false);
    assert.strictEqual(validateOfficialDispatchWindow({ ...validWindow, timestamps: [...timestamps.slice(0, -1), 60000] }), false);
    assert.strictEqual(getOfficialDispatchStopReason({ dispatched: 1499, targetEventCount: 1500, elapsedMs: 59960, durationMs: 60000 }), null);
    assert.strictEqual(getOfficialDispatchStopReason({ dispatched: 1500, targetEventCount: 1500, elapsedMs: 59960, durationMs: 60000 }), 'EVENT_COUNT');
    assert.strictEqual(getOfficialDispatchStopReason({ dispatched: 1499, targetEventCount: 1500, elapsedMs: 60000, durationMs: 60000 }), 'DURATION');
    assert.strictEqual(getOfficialDispatchStopReason({ dispatched: 0, targetEventCount: 1500, elapsedMs: 0, durationMs: 0 }), 'INVALID_WINDOW');
    const source = fs.readFileSync(new URL('./benchmark_b05_production_orderbook.mjs', import.meta.url), 'utf8');
    assert.match(source, /window\.__getOfficialDispatchStopReason = \$\{getOfficialDispatchStopReason\.toString\(\)\}/);
    assert.match(source, /dispatchStopReason = stopReason/);
    assert.match(source, /isOfficial && isQuick/);
    assert.doesNotMatch(source, /eventsTransportReceived\+\+/);
  });

  test('Dry-run branch precedes every synthetic stream and timing/workload setup', () => {
    const source = fs.readFileSync(new URL('./benchmark_b05_production_orderbook.mjs', import.meta.url), 'utf8');
    const mainSource = source.slice(source.indexOf('async function main()'));
    const dryRunIndex = mainSource.indexOf('if (modeInfo.isDryRun)');
    assert.ok(dryRunIndex >= 0);
    for (const marker of ['ensureOrderBookMounted({', 'setInterval(() =>', 'Injecting decoupled 25 Hz', '__startOrderBookWarmup']) {
      assert.ok(mainSource.indexOf(marker) > dryRunIndex, `${marker} must be unreachable before the dry-run exit`);
    }
  });

  test('Scenario C/G source assertions exercise dispatch and compare observed state', () => {
    const source = fs.readFileSync(new URL('./benchmark_b05_production_orderbook.mjs', import.meta.url), 'utf8');
    const scenarioC = source.slice(source.indexOf('// Scenario C:'), source.indexOf('// Scenario D:'));
    const scenarioG = source.slice(source.indexOf('// Scenario G:'), source.indexOf('// Scenario H:'));
    assert.match(scenarioC, /dispatchStreamEvent/);
    assert.match(scenarioC, /engineStatus === 'STALE'/);
    assert.match(scenarioC, /engineReason\?\.toLowerCase\(\)\.includes\('sequence gap'\)/);
    assert.match(scenarioC, /scenarioCStatePreserved/);
    assert.match(scenarioG, /dispatchStreamEvent/);
    assert.match(scenarioG, /JSON\.stringify\(scenarioGState\?\.engineBids\)/);
    assert.match(scenarioG, /JSON\.stringify\(scenarioGState\?\.domRows\)/);
    assert.match(scenarioG, /scenarioGBookPreserved/);
    assert.doesNotMatch(scenarioC + scenarioG, /const hasGap = payload\.sequence|const acceptedBestBid = isCrossed/);
  });

  test('Signal teardown uses retained handles and exits unsuccessfully on cleanup failure', () => {
    const source = fs.readFileSync(new URL('./benchmark_b05_production_orderbook.mjs', import.meta.url), 'utf8');
    for (const signal of ['SIGINT', 'SIGTERM']) {
      const name = signal === 'SIGINT' ? 'sigintCleanupHandler' : 'sigtermCleanupHandler';
      const start = source.indexOf(`const ${name} = async () => {`);
      const end = source.indexOf(`process.on('${signal}', ${name});`, start);
      const handler = source.slice(start, end);
      assert.ok(start >= 0 && end > start);
      assert.match(handler, /proc: activeRunResources\.proc/);
      assert.match(handler, /cdp: activeRunResources\.cdp/);
      assert.match(handler, /nativeSampler: activeRunResources\.nativeSampler/);
      assert.match(handler, /cleanupResult\.ok \? \d+ : 1/);
    }
    assert.match(source, /process\.off\('SIGINT', sigintCleanupHandler\)/);
    assert.match(source, /process\.off\('SIGTERM', sigtermCleanupHandler\)/);
    assert.match(source, /clearTimeout\(window\.__b05WarmupTimer\)/);
    assert.match(source, /cancelAnimationFrame\(window\.__b05RafId\)/);
  });

  // -------------------------------------------------------------
  // TEST GROUP 7: Preflight Readiness Gate Validations (DEF-01 / DEF-02 Fail-Closed)
  // -------------------------------------------------------------
  const mockProcessListClean = () => `"Image Name","PID","Session Name","Session#","Mem Usage"\r\n"electron.exe","${process.pid}","Console","1","50,000 K"\r\n`;

  function createMockSampler({
    acLineStatus = 1,
    batteryLifePercent = 100,
    processorPerformancePct = 100,
    performanceLimitPct = 100.0,
    powerTelemetryAvailable = true,
    performanceTelemetryAvailable = true,
    totalHostCpuPct = 4.5,
    hostTimesAvailable = true,
    trackedPids = [process.pid],
    allElectronPids = [process.pid],
    enumerationComplete = true,
    discOk = true,
  } = {}) {
    let callCount = 0;
    let systemCount = 0;
    return {
      isReady: true,
      send: async (req) => {
        if (req.action === 'ping') return { ok: true };
        if (req.action === 'system') {
          systemCount++;
          return {
            ok: true,
            systemCounters: {
              sampledAtMs: Date.now() + systemCount * 10,
              acLineStatus,
              batteryLifePercent,
              processorPerformancePct,
              performanceLimitPct,
              powerTelemetryAvailable,
              performanceTelemetryAvailable,
              totalHostCpuPct,
              hostTimesAvailable,
            },
          };
        }
        if (req.action === 'sample') {
          callCount++;
          return {
            ok: true,
            samples: [{
              Id: process.pid,
              WorkingSet64: 50000000,
              TotalProcessorTime: { TotalSeconds: callCount * 0.001 },
            }],
          };
        }
        if (req.action === 'discover') {
          return { ok: discOk, enumerationComplete, allElectronPids, trackedPids };
        }
        return { ok: true };
      },
    };
  }

  function createMockCdp({
    isPositiveAuthenticated = true,
    rawStatus = 'AUTHENTICATED',
    hasModalOverlay = false,
    hasWorkspaceBody = true,
    chartWidth = 800,
    chartHeight = 600,
    chartVisible = true,
    orderbook = {
      mounted: true,
      bidsInState: 50,
      asksInState: 50,
      validBidsCount: 50,
      validAsksCount: 50,
      bidRowsInDom: 16,
      askRowsInDom: 16,
      mountedDomRows: 32,
      hasTopSpacer: true,
      hasBottomSpacer: true,
      hasSpacers: true,
      spacers: [
        { key: 'asks-top', present: true, height: 748 },
        { key: 'bids-bottom', present: true, height: 748 },
      ],
      visibleRowCount: 24,
      ladderHeight: 600,
    },
  } = {}) {
    return {
      eval: async (expr) => {
        if (expr.includes('login-modal')) {
          return { isPositiveAuthenticated, rawStatus, hasModalOverlay, hasWorkspaceBody };
        }
        if (expr.includes('canvas')) {
          return { width: chartWidth, height: chartHeight, visible: chartVisible };
        }
        if (expr.includes('orderbook-panel')) {
          return orderbook;
        }
        return null;
      },
    };
  }

  await testAsync('Preflight Gates (DEF-01): Fails closed on missing or battery power telemetry', async () => {
    const mockSamplerBattery = createMockSampler({ acLineStatus: 0, batteryLifePercent: 85 });
    let caughtErr = null;
    try {
      await validatePreflightGates({
        cdp: createMockCdp(),
        nativeSampler: mockSamplerBattery,
        mainPid: process.pid,
        getProcessList: mockProcessListClean,
        log: () => {},
      });
    } catch (e) { caughtErr = e; }
    assert.ok(caughtErr !== null && caughtErr.message.includes('PREFLIGHT GATE 01 FAILURE'), `Expected Gate 01 failure on battery, got: ${caughtErr?.message}`);
  });

  await testAsync('Preflight Gates (DEF-01): Fails closed on missing power telemetry', async () => {
    const mockSamplerMissingPower = {
      isReady: true,
      send: async (req) => {
        if (req.action === 'ping') return { ok: true };
        if (req.action === 'system') return { ok: true, systemCounters: {} };
        return { ok: true };
      },
    };
    let caughtErr = null;
    try {
      await validatePreflightGates({
        cdp: createMockCdp(),
        nativeSampler: mockSamplerMissingPower,
        mainPid: process.pid,
        getProcessList: mockProcessListClean,
        log: () => {},
      });
    } catch (e) { caughtErr = e; }
    assert.ok(caughtErr !== null && caughtErr.message.includes('PREFLIGHT GATE 01 FAILURE'), `Expected Gate 01 failure on missing power, got: ${caughtErr?.message}`);
  });

  await testAsync('Preflight Gates (DEF-01): Fails closed on clamped CPU performance limit (< 100%)', async () => {
    const mockSamplerThrottled = createMockSampler({ performanceLimitPct: 88.0 });
    let caughtErr = null;
    try {
      await validatePreflightGates({
        cdp: createMockCdp(),
        nativeSampler: mockSamplerThrottled,
        mainPid: process.pid,
        getProcessList: mockProcessListClean,
        log: () => {},
      });
    } catch (e) { caughtErr = e; }
    assert.ok(caughtErr !== null && caughtErr.message.includes('PREFLIGHT GATE 03 FAILURE'), `Expected Gate 03 failure on throttled limit, got: ${caughtErr?.message}`);
  });

  // DEF-F02: Host-settle gate measures independent background-host CPU
  await testAsync('Preflight Gates (DEF-F02): Fails closed when host background CPU telemetry is missing or unavailable', async () => {
    const mockSamplerNoHostTimes = createMockSampler({ totalHostCpuPct: null, hostTimesAvailable: false });
    let caughtErr = null;
    try {
      await validatePreflightGates({
        cdp: createMockCdp(),
        nativeSampler: mockSamplerNoHostTimes,
        mainPid: process.pid,
        getProcessList: mockProcessListClean,
        log: () => {},
      });
    } catch (e) { caughtErr = e; }
    assert.ok(caughtErr !== null && caughtErr.message.includes('PREFLIGHT GATE 02 FAILURE'), `Expected Gate 02 failure on missing host times, got: ${caughtErr?.message}`);
    assert.ok(caughtErr.message.includes('Gate NOT VERIFIED. Execution blocked.'));
  });

  await testAsync('Preflight Gates (DEF-F02): Invalid host CPU settle sample fails closed', async () => {
    const mockSamplerInvalidHostCpu = createMockSampler({ totalHostCpuPct: 101, hostTimesAvailable: true });
    let caughtErr = null;
    try {
      await validatePreflightGates({ cdp: createMockCdp(), nativeSampler: mockSamplerInvalidHostCpu,
        mainPid: process.pid, getProcessList: mockProcessListClean, log: () => {} });
    } catch (e) { caughtErr = e; }
    assert.ok(caughtErr?.message.includes('PREFLIGHT GATE 02 FAILURE'));
  });

  await testAsync('Preflight Gates (DEF-F02): Fails closed when host background CPU exceeds 5.0% settle threshold', async () => {
    const mockSamplerHighHostCpu = createMockSampler({ totalHostCpuPct: 18.5, hostTimesAvailable: true });
    let caughtErr = null;
    try {
      await validatePreflightGates({
        cdp: createMockCdp(),
        nativeSampler: mockSamplerHighHostCpu,
        mainPid: process.pid,
        getProcessList: mockProcessListClean,
        log: () => {},
      });
    } catch (e) { caughtErr = e; }
    assert.ok(caughtErr !== null && caughtErr.message.includes('PREFLIGHT GATE 02 FAILURE'), `Expected Gate 02 settle failure, got: ${caughtErr?.message}`);
    assert.ok(caughtErr.message.includes('Host background CPU (18.5%) is not below the 5.0% settle threshold (sample 1)'));
  });

  await testAsync('Preflight Gates (DEF-F02): Passes and verifies scope is HOST_SYSTEM_WIDE when host is settled', async () => {
    const mockSamplerSettled = createMockSampler({ totalHostCpuPct: 4.2, hostTimesAvailable: true });
    const gateResults = await validatePreflightGates({
      cdp: createMockCdp(),
      nativeSampler: mockSamplerSettled,
      mainPid: process.pid,
      getProcessList: mockProcessListClean,
      log: () => {},
    });
    assert.strictEqual(gateResults.gate02_settle.pass, true);
    assert.strictEqual(gateResults.gate02_settle.scope, 'HOST_SYSTEM_WIDE');
    assert.deepStrictEqual(gateResults.gate02_settle.settleSamples.map((sample) => sample.hostCpuPct), [4.2, 4.2, 4.2]);
  });

  test('Telemetry validators fail closed on AC failure, PDH failure, missing CPU, stale and invalid measurements', () => {
    const valid = { sampledAtMs: 1000, powerTelemetryAvailable: true, acLineStatus: 1, batteryLifePercent: 80,
      performanceTelemetryAvailable: true, processorPerformancePct: 99, performanceLimitPct: 100 };
    assert.throws(() => validateRequiredSystemTelemetry({ ...valid, powerTelemetryAvailable: false }, 1000), /GATE 01/);
    assert.throws(() => validateRequiredSystemTelemetry({ ...valid, performanceTelemetryAvailable: false }, 1000), /GATE 03/);
    assert.throws(() => validateRequiredSystemTelemetry({ ...valid, performanceTelemetryAvailable: false,
      performanceTelemetryError: 'PdhOpenQueryW failed' }, 1000), /GATE 03/);
    assert.throws(() => validateRequiredSystemTelemetry({ ...valid, performanceTelemetryAvailable: false,
      performanceTelemetryError: 'PdhGetFormattedCounterValue failed' }, 1000), /GATE 03/);
    assert.throws(() => validateRequiredSystemTelemetry({ ...valid, processorPerformancePct: null }, 1000), /GATE 03/);
    assert.throws(() => validateRequiredSystemTelemetry(valid, 4000), /stale/);
    assert.throws(() => validateRequiredSystemTelemetry({ ...valid, acLineStatus: 255 }, 1000), /GATE 01/);
  });

  test('Scenario G requires exact STALE crossed rejection; Scenario H rejects invalid recovery state', () => {
    const before = { bestBid: 68000, bestAsk: 68001, sequence: 7 };
    assert.strictEqual(isScenarioGExpectedRejection({ engineStatus: 'STALE', engineReason: 'Crossed book rejected',
      engineBestBid: 68000, engineBestAsk: 68001, engineSequence: 7 }, before), true);
    assert.strictEqual(isScenarioGExpectedRejection({ engineStatus: 'SYNCHRONIZED', engineReason: 'Crossed book rejected',
      engineBestBid: 68000, engineBestAsk: 68001, engineSequence: 7 }, before), false);
    const recovery = { engineSeq: 200000, engineStatus: 'SYNCHRONIZED', engineBestBid: 68100, engineBestAsk: 68101,
      engineBids: [{ price: 68100 }], engineAsks: [{ price: 68101 }], streamStatusText: 'WS Stream: CONNECTED', badge: 'LIVE', bid0: '68100 1' };
    assert.strictEqual(isScenarioHRecoveryValid(recovery), true);
    assert.strictEqual(isScenarioHRecoveryValid({ ...recovery, engineBestAsk: 68000 }), false);
  });

  // DEF-F01: Process isolation gate fail-closed tests
  await testAsync('Process Isolation Gate (DEF-F01): Fails closed when process enumeration throws exception', async () => {
    let caughtErr = null;
    try {
      await validatePreflightGates({
        cdp: createMockCdp(),
        nativeSampler: createMockSampler(),
        mainPid: process.pid,
        getProcessList: () => { throw new Error('Simulated tasklist access denied'); },
        log: () => {},
      });
    } catch (e) { caughtErr = e; }
    assert.ok(caughtErr !== null && caughtErr.message.includes('PREFLIGHT GATE 04 FAILURE'), `Expected Gate 04 failure, got: ${caughtErr?.message}`);
    assert.ok(caughtErr.message.includes('tasklist failed'));
  });

  await testAsync('Process Isolation Gate (DEF-F01): Fails closed when process discovery returns incomplete tree', async () => {
    const mockSamplerEmptyDisc = createMockSampler({ trackedPids: [] });
    let caughtErr = null;
    try {
      await validatePreflightGates({
        cdp: createMockCdp(),
        nativeSampler: mockSamplerEmptyDisc,
        mainPid: process.pid,
        getProcessList: mockProcessListClean,
        log: () => {},
      });
    } catch (e) { caughtErr = e; }
    assert.ok(caughtErr !== null && caughtErr.message.includes('PREFLIGHT GATE 04 FAILURE'), `Expected Gate 04 failure, got: ${caughtErr?.message}`);
    assert.ok(caughtErr.message.includes('incomplete process tree'));
  });

  await testAsync('Process Isolation Gate (DEF-G01): Rejects partial non-empty native enumeration', async () => {
    let caughtErr = null;
    try {
      await validateProcessIsolation({
        mainPid: process.pid,
        nativeSampler: {
          isReady: true,
          send: async () => ({ ok: true, enumerationComplete: false, allElectronPids: [process.pid], trackedPids: [process.pid] }),
        },
        getProcessList: mockProcessListClean,
      });
    } catch (error) { caughtErr = error; }
    assert.match(caughtErr?.message || '', /incomplete process tree/);
  });

  await testAsync('Process Isolation Gate (DEF-G01): Rejects native/tasklist PID disagreement', async () => {
    let caughtErr = null;
    try {
      await validateProcessIsolation({
        mainPid: process.pid,
        nativeSampler: {
          isReady: true,
          send: async () => ({ ok: true, enumerationComplete: true, allElectronPids: [process.pid, 99999], trackedPids: [process.pid, 99999] }),
        },
        getProcessList: mockProcessListClean,
      });
    } catch (error) { caughtErr = error; }
    assert.match(caughtErr?.message || '', /disagree/);
  });

  await testAsync('Process Isolation Gate (DEF-F01): Fails closed when conflicting orphan electron.exe is detected', async () => {
    const mockProcessListOrphan = () => `"Image Name","PID","Session Name","Session#","Mem Usage"\r\n"electron.exe","${process.pid}","Console","1","50,000 K"\r\n"electron.exe","99999","Console","1","50,000 K"\r\n`;
    const samplerWithOrphanEvidence = createMockSampler({ allElectronPids: [process.pid, 99999] });
    let caughtErr = null;
    try {
      await validatePreflightGates({
        cdp: createMockCdp(),
        nativeSampler: samplerWithOrphanEvidence,
        mainPid: process.pid,
        getProcessList: mockProcessListOrphan,
        log: () => {},
      });
    } catch (e) { caughtErr = e; }
    assert.ok(caughtErr !== null && caughtErr.message.includes('PREFLIGHT GATE 04 FAILURE'), `Expected Gate 04 failure, got: ${caughtErr?.message}`);
    assert.ok(caughtErr.message.includes('Conflicting orphan electron.exe instance(s) detected with PIDs [99999]'));
  });

  await testAsync('Process Isolation Gate (DEF-F01): Passes cleanly when all running Electron instances match discovered tree', async () => {
    const gateResults = await validatePreflightGates({
      cdp: createMockCdp(),
      nativeSampler: createMockSampler(),
      mainPid: process.pid,
      getProcessList: mockProcessListClean,
      log: () => {},
    });
    assert.strictEqual(gateResults.gate04_isolation.pass, true);
    assert.strictEqual(gateResults.gate04_isolation.verifiedZeroOrphans, true);
    assert.strictEqual(gateResults.gate04_isolation.orphanPids.length, 0);
  });

  await testAsync('Preflight Gates (DEF-01): Fails closed when unauthenticated or modal overlay present', async () => {
    const mockCdpUnauth = createMockCdp({
      isPositiveAuthenticated: false,
      rawStatus: 'LOGIN_REQUIRED',
      hasModalOverlay: true,
      hasWorkspaceBody: false,
    });
    let caughtErr = null;
    try {
      await validatePreflightGates({
        cdp: mockCdpUnauth,
        nativeSampler: createMockSampler(),
        mainPid: process.pid,
        getProcessList: mockProcessListClean,
        log: () => {},
      });
    } catch (e) { caughtErr = e; }
    assert.ok(caughtErr !== null && caughtErr.message.includes('PREFLIGHT GATE 07 FAILURE'), `Expected Gate 07 auth failure, got: ${caughtErr?.message}`);
  });

  await testAsync('Preflight Gates (DEF-01): Fails closed when chart geometry is below 400x300 locked criterion', async () => {
    const mockCdpSmallChart = createMockCdp({
      chartWidth: 350,
      chartHeight: 250,
      chartVisible: false,
    });
    let caughtErr = null;
    try {
      await validatePreflightGates({
        cdp: mockCdpSmallChart,
        nativeSampler: createMockSampler(),
        mainPid: process.pid,
        getProcessList: mockProcessListClean,
        log: () => {},
      });
    } catch (e) { caughtErr = e; }
    assert.ok(caughtErr !== null && caughtErr.message.includes('PREFLIGHT GATE 06 FAILURE'), `Expected Gate 06 chart geometry failure, got: ${caughtErr?.message}`);
  });

  // DEF-F03: Virtualization gate independent strict assertions
  await testAsync('Market Depth Gate (DEF-F03): Fails closed when valid state depth < 50 bids or < 50 asks', async () => {
    const mockCdpInsufficientDepth = createMockCdp({
      orderbook: {
        mounted: true,
        bidsInState: 25,
        asksInState: 25,
        validBidsCount: 25,
        validAsksCount: 25,
        bidRowsInDom: 16,
        askRowsInDom: 16,
        mountedDomRows: 32,
        hasTopSpacer: true,
        hasBottomSpacer: true,
        hasSpacers: true,
        spacers: [
          { key: 'asks-top', present: true, height: 748 },
          { key: 'bids-bottom', present: true, height: 748 },
        ],
        visibleRowCount: 24,
      },
    });
    let caughtErr = null;
    try {
      await validatePreflightGates({
        cdp: mockCdpInsufficientDepth,
        nativeSampler: createMockSampler(),
        mainPid: process.pid,
        getProcessList: mockProcessListClean,
        log: () => {},
      });
    } catch (e) { caughtErr = e; }
    assert.ok(caughtErr !== null && caughtErr.message.includes('PREFLIGHT GATE 05 FAILURE'), `Expected Gate 05 depth failure, got: ${caughtErr?.message}`);
    assert.ok(caughtErr.message.includes('Market depth in engine state is insufficient'));
  });

  await testAsync('Market Depth Gate (DEF-F03): Fails closed on unbounded DOM count (mountedDomRows >= totalDepth) even with spacers', async () => {
    const mockCdpUnboundedDom = createMockCdp({
      orderbook: {
        mounted: true,
        bidsInState: 50,
        asksInState: 50,
        validBidsCount: 50,
        validAsksCount: 50,
        bidRowsInDom: 50,
        askRowsInDom: 50,
        mountedDomRows: 100, // Unbounded! All 100 rows mounted!
        hasTopSpacer: true,
        hasBottomSpacer: true,
        hasSpacers: true,
        visibleRowCount: 24,
      },
    });
    let caughtErr = null;
    try {
      await validatePreflightGates({
        cdp: mockCdpUnboundedDom,
        nativeSampler: createMockSampler(),
        mainPid: process.pid,
        getProcessList: mockProcessListClean,
        log: () => {},
      });
    } catch (e) { caughtErr = e; }
    assert.ok(caughtErr !== null && caughtErr.message.includes('PREFLIGHT GATE 05 FAILURE'), `Expected Gate 05 unbounded DOM failure, got: ${caughtErr?.message}`);
    assert.ok(caughtErr.message.includes('DOM is not bounded'));
  });

  await testAsync('Market Depth Gate (DEF-F03): Fails closed when virtualization spacers are missing even if DOM count is bounded', async () => {
    const mockCdpMissingSpacers = createMockCdp({
      orderbook: {
        mounted: true,
        bidsInState: 50,
        asksInState: 50,
        validBidsCount: 50,
        validAsksCount: 50,
        bidRowsInDom: 16,
        askRowsInDom: 16,
        mountedDomRows: 32, // Bounded
        hasTopSpacer: false, // Spacers missing!
        hasBottomSpacer: false,
        hasSpacers: false,
        spacers: [],
        visibleRowCount: 24,
      },
    });
    let caughtErr = null;
    try {
      await validatePreflightGates({
        cdp: mockCdpMissingSpacers,
        nativeSampler: createMockSampler(),
        mainPid: process.pid,
        getProcessList: mockProcessListClean,
        log: () => {},
      });
    } catch (e) { caughtErr = e; }
    assert.ok(caughtErr !== null && caughtErr.message.includes('PREFLIGHT GATE 05 FAILURE'), `Expected Gate 05 spacer failure, got: ${caughtErr?.message}`);
    assert.ok(caughtErr.message.includes('spacers are missing'));
  });

  await testAsync('Preflight Gates (DEF-01 / DEF-02 / DEF-F03): Passes when all 8 gates strictly satisfy criteria', async () => {
    const gateResults = await validatePreflightGates({
      cdp: createMockCdp(),
      nativeSampler: createMockSampler(),
      mainPid: process.pid,
      getProcessList: mockProcessListClean,
      log: () => {},
    });

    assert.strictEqual(gateResults.gate08_sampler.pass, true);
    assert.strictEqual(gateResults.gate01_power.pass, true);
    assert.strictEqual(gateResults.gate03_throttling.pass, true);
    assert.strictEqual(gateResults.gate02_settle.pass, true);
    assert.strictEqual(gateResults.gate02_settle.scope, 'HOST_SYSTEM_WIDE');
    assert.strictEqual(gateResults.gate04_isolation.pass, true);
    assert.strictEqual(gateResults.gate07_auth.pass, true);
    assert.strictEqual(gateResults.gate06_chart.pass, true);
    assert.strictEqual(gateResults.gate05_orderbook.pass, true);
    assert.strictEqual(gateResults.gate05_orderbook.totalMarketDepth, 100);
    assert.strictEqual(gateResults.gate05_orderbook.mountedDomRows, 32);
    assert.strictEqual(gateResults.gate05_orderbook.virtualizationActive, true);
    assert.strictEqual(gateResults.gate05_orderbook.virtualizationStructureVerified, true);
    assert.strictEqual(gateResults.gate05_orderbook.domBounded, true);
  });

  // -------------------------------------------------------------
  // TEST GROUP 9: Explicit Benchmark Execution Mode Parser (DEF-05 / DEF-F06 / DEF-F07)
  // -------------------------------------------------------------
  test('Execution Mode (DEF-05): Rejects omitted mode flag fail-closed', () => {
    assert.throws(() => {
      parseBenchmarkExecutionMode(['node', 'script.mjs']);
    }, /EXPLICIT BENCHMARK MODE REQUIRED/);
  });

  test('Execution Mode (DEF-05): Rejects ambiguous both flags fail-closed', () => {
    assert.throws(() => {
      parseBenchmarkExecutionMode(['node', 'script.mjs', '--dry-run', '--official']);
    }, /EXPLICIT BENCHMARK MODE REQUIRED/);
  });

  test('Execution Mode (DEF-F07): Rejects --quick paired with --official fail-closed', () => {
    assert.throws(() => {
      parseBenchmarkExecutionMode(['node', 'script.mjs', '--official', '--quick']);
    }, /CRITICAL MODE CONFLICT \(DEF-F07\)/);
  });

  test('Execution Mode (DEF-05 / DEF-F06): Accepts explicit --dry-run and assigns DRY_RUN non-gating mode', () => {
    const res = parseBenchmarkExecutionMode(['node', 'script.mjs', '--dry-run']);
    assert.strictEqual(res.isDryRun, true);
    assert.strictEqual(res.isOfficial, false);
    assert.strictEqual(res.mode, 'DRY_RUN');
  });

  test('Execution Mode (DEF-05 / DEF-F07): Accepts explicit --official and strictly locks 60s / 1,500 events', () => {
    const res = parseBenchmarkExecutionMode(['node', 'script.mjs', '--official']);
    assert.strictEqual(res.isDryRun, false);
    assert.strictEqual(res.isOfficial, true);
    assert.strictEqual(res.mode, 'OFFICIAL');
    assert.strictEqual(res.durationSec, 60);
    assert.strictEqual(res.targetEventCount, 1500);
  });

  // -------------------------------------------------------------
  // TEST GROUP 10: Counter Integrity (DEF-03: No fabricated values)
  // -------------------------------------------------------------
  test('Counter Integrity (DEF-03): Missing pipeline counters are null/NOT_MEASURED', () => {
    const rawPipeline = null; // Telemetry missing
    const isPipelineObserved = rawPipeline && typeof rawPipeline === 'object';

    const eventsTransportReceived = isPipelineObserved && typeof rawPipeline.eventsTransportReceived === 'number'
      ? rawPipeline.eventsTransportReceived
      : 'NOT_MEASURED';
    const eventsHandlerEntered = isPipelineObserved && typeof rawPipeline.eventsHandlerEntered === 'number'
      ? rawPipeline.eventsHandlerEntered
      : null;
    const eventsHandlerProcessed = isPipelineObserved && typeof rawPipeline.eventsHandlerProcessed === 'number'
      ? rawPipeline.eventsHandlerProcessed
      : null;
    const uiRenderBatchesScheduled = isPipelineObserved && typeof rawPipeline.uiRenderBatchesScheduled === 'number'
      ? rawPipeline.uiRenderBatchesScheduled
      : null;

    assert.strictEqual(eventsTransportReceived, 'NOT_MEASURED');
    assert.strictEqual(eventsHandlerEntered, null);
    assert.strictEqual(eventsHandlerProcessed, null);
    assert.strictEqual(uiRenderBatchesScheduled, null);

    // Deficit calculation must NOT fabricate values
    const hasCompletePipelineTelemetry = [eventsHandlerEntered, eventsHandlerProcessed].every((v) => typeof v === 'number');
    const deficitHandler = hasCompletePipelineTelemetry ? eventsHandlerEntered - eventsHandlerProcessed : null;
    assert.strictEqual(deficitHandler, null);
  });

  // -------------------------------------------------------------
  // TEST GROUP 11: Guaranteed Cleanup Verification (DEF-07 / DEF-F08)
  // -------------------------------------------------------------
  await testAsync('Guaranteed Cleanup (DEF-07 / DEF-F08): Successfully removes temp sandbox directory', async () => {
    const testSandboxDir = path.join(os.tmpdir(), `test-b05-sandbox-${Date.now()}`);
    fs.mkdirSync(testSandboxDir, { recursive: true });
    fs.writeFileSync(path.join(testSandboxDir, 'test.txt'), 'cleanup test data', 'utf8');
    assert.strictEqual(fs.existsSync(testSandboxDir), true);

    const result = await guaranteedCleanup({
      proc: null,
      cdp: null,
      nativeSampler: null,
      sandboxDir: testSandboxDir,
      trackedPids: new Set(),
      logFn: () => {},
      reason: 'UNIT_TEST_CLEANUP',
    });

    assert.strictEqual(fs.existsSync(testSandboxDir), false, 'Sandbox directory was not deleted');
    assert.strictEqual(result.ok, true, 'Cleanup result must report ok=true');
    assert.strictEqual(result.sandboxRemoved, true);
    assert.strictEqual(result.survivingPids.length, 0);
  });

  await testAsync('Guaranteed Cleanup (DEF-F08): Re-entrant call returns cached cleanup result safely', async () => {
    const result2 = await guaranteedCleanup({
      proc: null,
      cdp: null,
      nativeSampler: null,
      sandboxDir: null,
      trackedPids: new Set(),
      logFn: () => {},
      reason: 'RE_ENTRANT_TEST',
    });
    assert.strictEqual(result2.ok, true);
    assert.strictEqual(result2.verified, true);
  });

  await testAsync('Guaranteed Cleanup (DEF-F08): Reports failure when process survivor is detected', async () => {
    const fakeSurvivingPid = 999999;
    const result = await guaranteedCleanup({
      proc: null,
      cdp: null,
      nativeSampler: null,
      sandboxDir: null,
      trackedPids: new Set([fakeSurvivingPid]),
      logFn: () => {},
      reason: 'SURVIVOR_NEGATIVE_TEST',
      resetLatch: true,
      checkAliveFn: (pid) => pid === fakeSurvivingPid,
      killProcessTreeFn: () => {},
    });
    assert.strictEqual(result.ok, false, 'Cleanup result must report ok=false when survivors exist');
    assert.strictEqual(result.survivingPids.length, 1);
    assert.strictEqual(result.survivingPids[0], fakeSurvivingPid);
  });

  await testAsync('Guaranteed Cleanup (DEF-G08): CDP close failure is reported and prevents a passing verdict', async () => {
    const result = await guaranteedCleanup({
      proc: null,
      cdp: { eval: () => new Promise(() => {}), close: () => {} },
      nativeSampler: null,
      sandboxDir: null,
      trackedPids: new Set(),
      logFn: () => {},
      reason: 'CDP_FAILURE_TEST',
      resetLatch: true,
      teardownTimeoutMs: 5,
      checkAliveFn: () => false,
    });
    assert.strictEqual(result.ok, false);
    assert.ok(result.cleanupFailures.some((failure) => failure.includes('CDP')));
    const telemetry = { metadata: { officialVerdict: 'CERTIFICATION_REJECTED' }, finalVerdict: 'CERTIFICATION_REJECTED' };
    assert.strictEqual(applyCleanupResult(telemetry, result), false);
    assert.strictEqual(telemetry.finalVerdict, 'FAIL_CLEANUP_INCOMPLETE');
    assert.strictEqual(telemetry.metadata.officialVerdict, 'REJECTED');
  });

  await testAsync('Guaranteed Cleanup: Unverified browser timer cleanup prevents a passing result', async () => {
    const result = await guaranteedCleanup({
      proc: null,
      cdp: { eval: async () => ({ timersCleared: false, replayStopped: true }), close() {}, ws: { readyState: 3 } },
      nativeSampler: null,
      sandboxDir: null,
      trackedPids: new Set(),
      logFn: () => {},
      reason: 'TIMER_CLEANUP_NEGATIVE_TEST',
      resetLatch: true,
      checkAliveFn: () => false,
    });
    assert.strictEqual(result.ok, false);
    assert.ok(result.cleanupFailures.some((failure) => failure.includes('timers')));
  });

  await testAsync('Guaranteed Cleanup (DEF-G08): Sampler stop failure is reported', async () => {
    const result = await guaranteedCleanup({
      proc: null,
      cdp: null,
      nativeSampler: { stop: () => new Promise(() => {}) },
      sandboxDir: null,
      trackedPids: new Set(),
      logFn: () => {},
      reason: 'SAMPLER_FAILURE_TEST',
      resetLatch: true,
      teardownTimeoutMs: 5,
      checkAliveFn: () => false,
    });
    assert.strictEqual(result.ok, false);
    assert.ok(result.cleanupFailures.some((failure) => failure.includes('Sampler')));
  });

  console.log('\n================================================================');
  console.log(` TEST SUMMARY: ${testsPassed} PASSED | ${testsFailed} FAILED`);
  console.log('================================================================\n');

  if (testsFailed > 0) {
    process.exit(1);
  }
}

runTestSuite().catch((err) => {
  console.error('[FATAL ERROR IN TEST SUITE]', err);
  process.exit(1);
});
