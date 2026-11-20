import assert from 'node:assert/strict';
import { validateHostSettleSample, validatePreflightGates } from './benchmark_b05_production_orderbook.mjs';

function response(hostCpuPct, sampledAtMs, overrides = {}) {
  return {
    ok: true,
    systemCounters: {
      totalHostCpuPct: hostCpuPct,
      sampledAtMs,
      hostTimesAvailable: true,
      hostTimesError: null,
      ...overrides,
    },
  };
}

function assertAccepted(samples) {
  let previous = null;
  return samples.map((sample, index) => {
    const validated = validateHostSettleSample(sample, previous, index + 1, 3000);
    previous = validated;
    return validated;
  });
}

assert.throws(() => assertAccepted([
  response(2.0, 1000),
  response(4.9, 1600),
  response(5.1, 2200),
]), /not below the 5\.0% settle threshold \(sample 3\)/);

assert.throws(() => validateHostSettleSample(response(5.0, 1000), null, 1, 1000), /not below the 5\.0% settle threshold/);
assert.throws(() => validateHostSettleSample(response(18.5, 1000), null, 1, 1000),
  /Host background CPU \(18\.5%\) is not below the 5\.0% settle threshold \(sample 1\)/);
assert.throws(() => validateHostSettleSample(response(Number.NaN, 1000), null, 1, 1000), /measurement is invalid/);
assert.throws(() => validateHostSettleSample(response(2.0, 1000), null, 1, 4000), /stale or has an invalid timestamp/);
assert.throws(() => validateHostSettleSample(response(2.0, 1600), { sampledAtMs: 1600 }, 2, 1600), /not consecutive fresh measurements/);
assert.throws(() => validateHostSettleSample({ ok: false, systemCounters: {} }, null, 1, 1000), /measurement unavailable/);

const accepted = assertAccepted([
  response(1.2, 1000),
  response(3.4, 1600),
  response(4.9, 2200),
]);
assert.deepEqual(accepted.map((sample) => sample.hostCpuPct), [1.2, 3.4, 4.9]);
assert.equal(accepted.length, 3);

function preflightSampler({ throwOnSystemCall = null, unavailableOnSystemCall = null } = {}) {
  let systemCalls = 0;
  return {
    isReady: true,
    async send(request) {
      if (request.action === 'ping') return { ok: true };
      if (request.action !== 'system') throw new Error(`Unexpected mock action: ${request.action}`);
      systemCalls++;
      if (systemCalls === throwOnSystemCall) throw new Error('simulated system sampler failure');
      const counters = {
        sampledAtMs: Date.now(),
        acLineStatus: 1,
        batteryLifePercent: 80,
        powerTelemetryAvailable: true,
        processorPerformancePct: 100,
        performanceLimitPct: 100,
        performanceTelemetryAvailable: true,
        totalHostCpuPct: 2.0,
        hostTimesAvailable: true,
        hostTimesError: null,
      };
      if (systemCalls === unavailableOnSystemCall) {
        counters.totalHostCpuPct = null;
        counters.hostTimesAvailable = false;
        counters.hostTimesError = 'simulated missing host CPU reading';
      }
      return { ok: true, systemCounters: counters };
    },
  };
}

async function expectPreflightSettleFailure(sampler, expectedMessage) {
  await assert.rejects(
    validatePreflightGates({
      cdp: { eval: async () => null },
      nativeSampler: sampler,
      mainPid: 12345,
      getProcessList: () => '',
      log: () => {},
    }),
    expectedMessage,
  );
}

await expectPreflightSettleFailure(
  preflightSampler({ throwOnSystemCall: 2 }),
  /PREFLIGHT GATE 02 FAILURE: Host system-wide CPU measurement unavailable \(sample 1\)/,
);

await expectPreflightSettleFailure(
  preflightSampler({ unavailableOnSystemCall: 4 }),
  /PREFLIGHT GATE 02 FAILURE: Host system-wide CPU measurement unavailable \(sample 3\)/,
);

console.log('Host settle gate tests: 10 passed, 0 failed');
