import assert from 'node:assert/strict';
import {
  B05_DURATION_MS,
  B05_EVENT_COUNT,
  calculateCalculationLatencyGate,
  evaluateFinalAcceptance,
  validateMeasuredWorkload,
  validatePipelineIntegrity,
  validateSystemTelemetrySample,
} from './b05_acceptance_validation.mjs';
import { ProcessTreeTracker } from './process_tree_telemetry.mjs';
import { applyCleanupResult, runDriftCompensatedSamplingLoop } from './benchmark_b05_production_orderbook.mjs';

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`PASS ${name}`);
}

await (async () => {
  const required = evaluateFinalAcceptance({ mode: 'OFFICIAL', gates: {} }).requiredGates;
  const passingGates = Object.fromEntries(required.map((name) => [name, { pass: true, status: 'PASS' }]));

  test('All mandatory final gates pass only with complete official evidence', () => {
    const result = evaluateFinalAcceptance({ mode: 'OFFICIAL', gates: passingGates });
    assert.equal(result.pass, true);
    assert.equal(result.status, 'CERTIFICATION_PASS');
    assert.deepEqual(result.failedGates, []);
  });

  test('Every mandatory gate independently blocks final acceptance when failed', () => {
    for (const name of required) {
      const gates = { ...passingGates, [name]: { pass: false, status: 'FAIL' } };
      const result = evaluateFinalAcceptance({ mode: 'OFFICIAL', gates });
      assert.equal(result.pass, false, `${name} was bypassed`);
      assert.ok(result.failedGates.includes(name));
    }
  });

  test('NOT_VERIFIED paint cannot pass certification and non-official modes cannot bypass it', () => {
    assert.equal(evaluateFinalAcceptance({ mode: 'OFFICIAL', gates: {
      ...passingGates, actualPaint: { pass: false, status: 'NOT_VERIFIED' },
    } }).pass, false);
    for (const mode of ['DRY_RUN', 'QUICK', 'DIAGNOSTIC', 'NON_OFFICIAL']) {
      assert.equal(evaluateFinalAcceptance({ mode, gates: passingGates }).pass, false, `${mode} bypassed official gate`);
    }
  });

  test('Cleanup is part of the actual final aggregation and can only finalize after verification', () => {
    const telemetry = {
      metadata: { isDryRun: false, certificationStatus: 'NOT_CERTIFIED' },
      acceptanceGates: { ...passingGates, cleanup: { pass: false, status: 'NOT_VERIFIED' } },
      finalVerdict: 'CERTIFICATION_REJECTED',
    };
    assert.equal(applyCleanupResult(telemetry, { ok: true, survivingPids: [], cleanupFailures: [] }), true);
    assert.equal(telemetry.finalVerdict, 'CERTIFICATION_PASS');
    assert.equal(telemetry.metadata.certificationStatus, 'CERTIFIED');
    const failedCleanup = { metadata: { isDryRun: false }, acceptanceGates: { ...passingGates }, finalVerdict: 'CERTIFICATION_PASS' };
    assert.equal(applyCleanupResult(failedCleanup, { ok: false, survivingPids: [1], cleanupFailures: ['survivor'] }), false);
    assert.equal(failedCleanup.finalVerdict, 'FAIL_CLEANUP_INCOMPLETE');
  });

  const validTimestamps = Array.from({ length: B05_EVENT_COUNT }, (_, index) => index * 40);
  test('Exactly 1,500 events with exact 60,000 ms measured duration pass workload gate', () => {
    assert.equal(validateMeasuredWorkload({ timestamps: validTimestamps, eventCount: 1500, stopReason: 'EVENT_COUNT', measuredDurationMs: 60000 }), true);
  });

  test('Early completion, inexact duration, wrong count, or bad stop reason fail workload gate', () => {
    const valid = { timestamps: validTimestamps, eventCount: 1500, stopReason: 'EVENT_COUNT', measuredDurationMs: 60000 };
    assert.equal(validateMeasuredWorkload({ ...valid, measuredDurationMs: 45000 }), false);
    assert.equal(validateMeasuredWorkload({ ...valid, measuredDurationMs: 59999 }), false);
    assert.equal(validateMeasuredWorkload({ ...valid, eventCount: 1499 }), false);
    assert.equal(validateMeasuredWorkload({ ...valid, stopReason: 'DURATION' }), false);
  });

  let earlyLoopNow = 0;
  const earlyLoop = await runDriftCompensatedSamplingLoop({
    tracker: { discover: async () => true, sample: async () => ({ totalCpuPct: 0, normalizedHostCpuPct: 0, peakSampledWorkingSetMB: 1, discoveredPidCount: 2, discoveryHealthy: true }) },
    rootPid: 1,
    durationSec: 60,
    intervalMs: 10,
    logFn: () => {},
    nowFn: () => earlyLoopNow,
    sleepFn: async (ms) => { earlyLoopNow += ms; },
    getLiveState: async () => ({ isComplete: true, dispatched: 1500, dispatchStopReason: 'EVENT_COUNT', activeStreamDurationMs: 45000 }),
  });
  assert.equal(earlyLoop.completedCleanly, false);
  passed++;
  console.log('PASS Actual sampling loop rejects early completion');

  const completePipeline = {
    independentReceipt: true,
    receiptSource: 'INDEPENDENT_DOWNSTREAM_ACK',
    eventsScheduled: 1500,
    eventsDispatched: 1500,
    eventsTransportReceived: 1500,
    eventsTransportDropped: 0,
    eventsHandlerEntered: 1500,
    eventsHandlerProcessed: 1500,
    eventsBufferWritten: 1500,
    eventsRejectedValidation: 0,
    eventsHandlerException: 0,
    eventsHandlerCancelled: 0,
  };
  test('Complete independent pipeline receipt accounting passes', () => {
    assert.deepEqual(validatePipelineIntegrity(completePipeline), { pass: true, status: 'PASS', reason: null });
  });

  test('Missing receipt, deficit/loss, and contradictory pipeline counters reject', () => {
    assert.equal(validatePipelineIntegrity(null).status, 'NOT_VERIFIED');
    assert.equal(validatePipelineIntegrity({ ...completePipeline, independentReceipt: false }).pass, false);
    assert.equal(validatePipelineIntegrity({ ...completePipeline, eventsTransportReceived: 1499 }).pass, false);
    assert.equal(validatePipelineIntegrity({ ...completePipeline, eventsTransportDropped: 1 }).pass, false);
    assert.equal(validatePipelineIntegrity({ ...completePipeline, eventsHandlerEntered: 1499 }).pass, false);
    assert.equal(validatePipelineIntegrity({ ...completePipeline, eventsBufferWritten: 1499 }).pass, false);
    assert.equal(validatePipelineIntegrity({ ...completePipeline, eventsHandlerProcessed: 1499, eventsRejectedValidation: 0 }).pass, false);
  });

  const makeSystem = (sampledAtMs, overrides = {}) => ({
    sampledAtMs,
    acLineStatus: 1,
    batteryLifePercent: 75,
    powerTelemetryAvailable: true,
    powerTelemetryError: null,
    processorPerformancePct: 100,
    performanceLimitPct: 100,
    performanceTelemetryAvailable: true,
    performanceTelemetryError: null,
    totalHostCpuPct: 4,
    hostTimesAvailable: true,
    hostTimesError: null,
    ...overrides,
  });
  test('Fresh valid system telemetry passes; invalid, stale, unavailable, and gapped samples fail', () => {
    assert.equal(validateSystemTelemetrySample(makeSystem(1000), 1000), 1000);
    for (const bad of [
      makeSystem(1000, { powerTelemetryAvailable: false }),
      makeSystem(1000, { performanceTelemetryError: 'PDH failed' }),
      makeSystem(1000, { totalHostCpuPct: null }),
      makeSystem(1000, { acLineStatus: 0 }),
    ]) assert.throws(() => validateSystemTelemetrySample(bad, 1000));
    assert.throws(() => validateSystemTelemetrySample(makeSystem(1000), 4001));
    assert.throws(() => validateSystemTelemetrySample(makeSystem(1000), 1000, 1000));
    assert.throws(() => validateSystemTelemetrySample(makeSystem(5000), 5000, 1000));
  });

  const completeSample = (pids, cpuSeconds, systemCounters) => ({
    ok: true,
    complete: true,
    samples: pids.map((pid, index) => ({
      Id: pid,
      WorkingSet64: 1000000,
      PrivateMemorySize64: 900000,
      TotalProcessorTime: { TotalSeconds: cpuSeconds[index] },
    })),
    missingPids: [],
    systemCounters,
  });
  const seedTracker = (sampler) => {
    const tracker = new ProcessTreeTracker(4);
    tracker.setLogger(() => {});
    tracker.trackedPids = new Set([41, 42]);
    tracker.pidCreationMap.set(41, { name: 'main.exe', role: 'Electron Main', creationDate: '/Date(1700000000000)/', initialCpuSec: 1 });
    tracker.pidCreationMap.set(42, { name: 'renderer.exe', role: 'Electron Renderer', creationDate: '/Date(1700000000000)/', initialCpuSec: 1 });
    tracker.setNativeSampler({ isReady: true, sample: sampler });
    return tracker;
  };

  test('System telemetry failure is latched even when a later sample is valid', async () => {
    const start = Date.now();
    let calls = 0;
    const tracker = seedTracker(async () => {
      calls++;
      const counters = makeSystem(start + calls, calls === 1 ? { performanceTelemetryAvailable: false } : {});
      return completeSample([41, 42], [1.1, 1.2], counters);
    });
    tracker.setBenchmarkStartTime(start - 1000);
    const failed = await tracker.sample(start + 1);
    const recovered = await tracker.sample(start + 2);
    assert.equal(failed.anomaly, 'SYSTEM_TELEMETRY_INVALID');
    assert.equal(recovered.discoveryHealthy, false);
    assert.equal(tracker.systemTelemetryErrors.length, 1);
    assert.equal(tracker.hasEncounteredDiscoveryError, true);
  });

  test('Uninterrupted valid system telemetry is recorded for every process snapshot', async () => {
    const start = Date.now();
    let calls = 0;
    const tracker = seedTracker(async () => {
      calls++;
      return completeSample([41, 42], [1 + calls * 0.1, 1.2 + calls * 0.1], makeSystem(start + calls));
    });
    tracker.setBenchmarkStartTime(start - 1000);
    await tracker.sample(start + 1);
    await tracker.sample(start + 2);
    assert.equal(tracker.systemTelemetrySamples, 2);
    assert.equal(tracker.systemTelemetryErrors.length, 0);
    assert.equal(tracker.snapshots.length, 2);
  });

  test('PID reuse replaces creation identity, closes old CPU accounting, and prevents false CPU delta', async () => {
    const tracker = new ProcessTreeTracker(4);
    tracker.setLogger(() => {});
    tracker.setBenchmarkStartTime(Date.now() - 1000);
    tracker.trackedPids = new Set([41, 42]);
    tracker.pidCreationMap.set(41, { name: 'old.exe', role: 'Electron Main', creationDate: '/Date(1700000000000)/', initialCpuSec: 2 });
    tracker.pidCreationMap.set(42, { name: 'renderer.exe', role: 'Electron Renderer', creationDate: '/Date(1700000000000)/', initialCpuSec: 0 });
    tracker.lastCpuMap.set(41, { totalSec: 9, timeMs: Date.now() - 100, lastWsMB: 10, name: 'old.exe', role: 'Electron Main' });
    let discovery = 0;
    tracker.setNativeSampler({
      isReady: true,
      discover: async () => {
        discovery++;
        const creationDate = discovery === 1 ? '/Date(1700000000000)/' : '/Date(1800000000000)/';
        return {
          ok: true, enumerationComplete: true, trackedPids: [41, 42], allProcessPids: [41, 42],
          processes: [
            { ProcessId: 41, ParentProcessId: 1, Name: discovery === 1 ? 'old.exe' : 'new.exe', CommandLine: '', CreationDate: creationDate },
            { ProcessId: 42, ParentProcessId: 1, Name: 'renderer.exe', CommandLine: '', CreationDate: '/Date(1700000000000)/' },
          ],
        };
      },
      sample: async () => completeSample([41, 42], [0.25, 1.5], makeSystem(Date.now())),
    });
    assert.equal(await tracker.discover(1), true);
    assert.equal(await tracker.discover(1), true);
    assert.equal(tracker.pidCreationMap.get(41).name, 'new.exe');
    assert.equal(tracker.pidCreationMap.get(41).creationDate, '/Date(1800000000000)/');
    assert.equal(tracker.pidCreationMap.get(41).initialCpuSec, null);
    assert.equal(tracker.lastCpuMap.has(41), false);
    assert.equal(tracker.cumulativeExitedCpuSeconds, 7);
    const sample = await tracker.sample(Date.now());
    assert.equal(sample.processes.find((process) => process.pid === 41).cpuPercent, 0);
    assert.equal(sample.processes.find((process) => process.pid === 41).identity, `41:${'/Date(1800000000000)/'}`);
    assert.equal(sample.totalWsMB, 1.9);
  });

  test('Missing, invalid, or incomplete calculation latency never becomes zero/pass', () => {
    assert.deepEqual(calculateCalculationLatencyGate([], 1500), { value: null, threshold: '<= 5 ms', pass: false, status: 'NOT_VERIFIED' });
    assert.equal(calculateCalculationLatencyGate(Array(1499).fill(1), 1500).pass, false);
    assert.equal(calculateCalculationLatencyGate(Array(1500).fill(Number.NaN), 1500).pass, false);
    const valid = calculateCalculationLatencyGate(Array(1500).fill(4.9), 1500);
    assert.equal(valid.pass, true);
    assert.equal(valid.value, 4.9);
    assert.equal(calculateCalculationLatencyGate(Array(1500).fill(5.1), 1500).pass, false);
  });

  assert.equal(B05_DURATION_MS, 60000);
  assert.equal(B05_EVENT_COUNT, 1500);
  console.log(`B05 acceptance validation tests: ${passed} passed, 0 failed`);
})();
