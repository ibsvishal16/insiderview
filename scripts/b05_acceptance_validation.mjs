export const B05_EVENT_COUNT = 1500;
export const B05_DURATION_MS = 60000;
export const B05_RATE_HZ = 25;

const REQUIRED_FINAL_GATES = [
  'eventCount', 'measuredDuration', 'pacing', 'jitterP50', 'jitterP95', 'jitterP99', 'jitterMax',
  'cumulativeDrift', 'missedSlots', 'maxConsecutiveMisses', 'dispatchGap', 'chartMeanFps',
  'chart1PctLowFps', 'cpu', 'ram', 'calculationLatency', 'actualPaint', 'pipelineIntegrity',
  'antiDoubleCounting', 'orderBookFullDepth', 'virtualization', 'scenarios', 'zeroInversions',
  'zeroMissingEvents', 'zeroTelemetryErrors', 'cleanup',
];

function gatePasses(gate) {
  return Boolean(gate && typeof gate === 'object' && gate.pass === true && gate.status === 'PASS');
}

export function evaluateFinalAcceptance({ mode, gates } = {}) {
  const failures = REQUIRED_FINAL_GATES.filter((name) => !gatePasses(gates?.[name]));
  if (mode !== 'OFFICIAL') failures.unshift('officialMode');
  return {
    pass: failures.length === 0,
    status: failures.length === 0 ? 'CERTIFICATION_PASS' : 'CERTIFICATION_REJECTED',
    failedGates: failures,
    requiredGates: [...REQUIRED_FINAL_GATES],
  };
}

export function validateMeasuredWorkload({ timestamps, stopReason, measuredDurationMs, eventCount } = {}) {
  if (!Array.isArray(timestamps) || eventCount !== B05_EVENT_COUNT || timestamps.length !== B05_EVENT_COUNT ||
      stopReason !== 'EVENT_COUNT' || measuredDurationMs !== B05_DURATION_MS) return false;
  if (!timestamps.every((value, index) => Number.isFinite(value) && value >= 0 && value < B05_DURATION_MS &&
      (index === 0 || value > timestamps[index - 1]))) return false;
  return timestamps.length === B05_EVENT_COUNT;
}

export function validatePipelineIntegrity(counters) {
  const fail = (reason) => ({ pass: false, status: 'NOT_VERIFIED', reason });
  if (!counters || counters.independentReceipt !== true || counters.receiptSource !== 'INDEPENDENT_DOWNSTREAM_ACK') {
    return fail('Independent downstream receipt evidence is unavailable');
  }
  const names = ['eventsScheduled', 'eventsDispatched', 'eventsTransportReceived', 'eventsTransportDropped',
    'eventsHandlerEntered', 'eventsHandlerProcessed', 'eventsBufferWritten', 'eventsRejectedValidation',
    'eventsHandlerException', 'eventsHandlerCancelled'];
  if (!names.every((name) => Number.isSafeInteger(counters[name]) && counters[name] >= 0)) {
    return fail('Pipeline counters are missing or invalid');
  }
  const terminalOutcomes = counters.eventsHandlerProcessed + counters.eventsRejectedValidation +
    counters.eventsHandlerException + counters.eventsHandlerCancelled;
  if (counters.eventsScheduled !== B05_EVENT_COUNT || counters.eventsDispatched !== B05_EVENT_COUNT ||
      counters.eventsTransportReceived !== counters.eventsDispatched || counters.eventsTransportDropped !== 0 ||
      counters.eventsHandlerEntered !== terminalOutcomes || counters.eventsBufferWritten !== counters.eventsHandlerProcessed ||
      counters.eventsRejectedValidation !== 0 || counters.eventsHandlerException !== 0 || counters.eventsHandlerCancelled !== 0) {
    return { pass: false, status: 'FAIL', reason: 'Pipeline counts are contradictory or contain missing/lost events' };
  }
  return { pass: true, status: 'PASS', reason: null };
}

export function validateSystemTelemetrySample(counters, nowMs = Date.now(), previousSampledAtMs = null, maxAgeMs = 2000) {
  const fail = (message) => { throw new Error(`System telemetry invalid: ${message}`); };
  if (!counters || counters.powerTelemetryAvailable !== true || counters.performanceTelemetryAvailable !== true ||
      counters.hostTimesAvailable !== true || counters.powerTelemetryError || counters.performanceTelemetryError || counters.hostTimesError) {
    fail('required measurement is unavailable or reported an error');
  }
  if (!Number.isFinite(counters.sampledAtMs) || counters.sampledAtMs > nowMs + 250 || nowMs - counters.sampledAtMs > maxAgeMs) {
    fail('sample is stale or has an invalid timestamp');
  }
  if (previousSampledAtMs !== null && (counters.sampledAtMs <= previousSampledAtMs || counters.sampledAtMs - previousSampledAtMs > 2500)) {
    fail('sample timestamps are non-monotonic or have a sampling gap');
  }
  if (counters.acLineStatus !== 1 || !Number.isFinite(counters.batteryLifePercent) || counters.batteryLifePercent < 0 || counters.batteryLifePercent > 100 ||
      !Number.isFinite(counters.processorPerformancePct) || counters.processorPerformancePct < 0 ||
      counters.performanceLimitPct !== 100 || !Number.isFinite(counters.totalHostCpuPct) ||
      counters.totalHostCpuPct < 0 || counters.totalHostCpuPct > 100) {
    fail('required power, performance, limit, or system-wide CPU value is invalid');
  }
  return counters.sampledAtMs;
}

export function calculateCalculationLatencyGate(samples, expectedCount = B05_EVENT_COUNT, thresholdMs = 5) {
  if (!Array.isArray(samples) || samples.length !== expectedCount || expectedCount !== B05_EVENT_COUNT ||
      !samples.every((value) => Number.isFinite(value) && value >= 0)) {
    return { value: null, threshold: `<= ${thresholdMs} ms`, pass: false, status: 'NOT_VERIFIED' };
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const p95 = sorted[Math.floor(sorted.length * 0.95)];
  return { value: p95, threshold: `<= ${thresholdMs} ms`, pass: p95 <= thresholdMs, status: p95 <= thresholdMs ? 'PASS' : 'FAIL' };
}
