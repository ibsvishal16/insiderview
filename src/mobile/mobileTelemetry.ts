/**
 * Production Crash, ANR/Long-Task & Cold-Start Vitals Telemetry for Insiderview Mobile.
 *
 * Design guarantees:
 *  - Zero blocking impact on cold start or chart rendering
 *  - Strict PII & secret scrubbing (JWTs, Bearer tokens, emails, API keys are redacted)
 *  - Deduplicates repeated errors within a 30s window & caps offline queue at 25 events
 *  - Flushes via keepalive fetch to Cloudflare Edge Worker `/api/telemetry/report`
 */

import {
  getNativeRuntimeDiagnostics,
  isNativeCapacitorApp,
  type MobileRuntimeDiagnostics,
} from './mobileNativeBridge';
import { APP_VERSION } from '../utils/appVersion';

export type MobileTelemetryKind =
  | 'startup_vitals'
  | 'react_crash'
  | 'window_error'
  | 'unhandled_rejection'
  | 'runtime_warn'
  | 'vitals_heartbeat';

export interface MobileTelemetryEvent {
  kind: MobileTelemetryKind;
  message: string;
  stack?: string;
  tsMs: number;
  appVersion: string;
  platform: 'android' | 'ios' | 'web';
  metrics?: {
    ttidMs?: number;
    longTaskCount?: number;
    maxLongTaskMs?: number;
    jsHeapUsedMb?: number;
    barsCount?: number;
    sdkInt?: number | null;
    isDebuggable?: boolean;
  };
}

export interface MobileTelemetrySnapshot {
  initialized: boolean;
  appVersion: string;
  coldStartTtidMs: number | null;
  longTaskCount: number;
  maxLongTaskMs: number;
  errorCount: number;
  queuedCount: number;
  lastFlushOk: boolean | null;
  diagnostics: MobileRuntimeDiagnostics | null;
}

const TELEMETRY_QUEUE_KEY = 'insiderview_mobile_telemetry_queue_v1';
const MAX_QUEUE_SIZE = 25;
const DEDUP_WINDOW_MS = 30_000;
const MAX_TELEMETRY_PAYLOAD_BYTES = 7_200; // Edge Worker enforces 8_192 byte cap

let serverBaseUrl = '';
let configuredAppVersion = APP_VERSION;
let isInitialized = false;
let chartFirstRenderRecorded = false;
let coldStartTtidMs: number | null = null;
let longTaskCount = 0;
let maxLongTaskMs = 0;
let sessionErrorCount = 0;
let lastFlushOk: boolean | null = null;
let cachedDiagnostics: MobileRuntimeDiagnostics | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let flushInFlight = false;
let memoryQueue: MobileTelemetryEvent[] = [];
let storageLoaded = false;
const recentErrorFingerprints = new Map<string, number>();

function resolveCurrentPlatform(): 'android' | 'ios' | 'web' {
  if (cachedDiagnostics?.platform) return cachedDiagnostics.platform;
  return isNativeCapacitorApp() ? 'android' : 'web';
}

function measureUtf8Bytes(str: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(str).byteLength;
  }
  return str.length * 2;
}

export function scrubTelemetryText(input: string, maxLen = 600): string {
  if (!input) return '';
  const scrubbed = String(input)
    // Redact JWT tokens (header.payload.signature)
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_JWT]')
    // Redact Bearer auth tokens
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]')
    // Redact Resend / Stripe / Google API keys (require delimiter after short prefixes so JS identifiers like `renderChartFrame` aren't corrupted)
    .replace(/\b(?:(?:re|sk|pk)[_-][A-Za-z0-9_-]{16,}|AIza[A-Za-z0-9_-]{20,})\b/g, '[REDACTED_KEY]')
    // Redact email addresses
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[REDACTED_EMAIL]')
    // Redact inline password/secret key-value pairs
    .replace(/(password|passwd|secret|token|authorization)\s*[:=]\s*["']?[^\s"',;}]+["']?/gi, '$1=[REDACTED]');
  return scrubbed.length > maxLen ? `${scrubbed.slice(0, maxLen)}…` : scrubbed;
}

function readJsHeapUsedMb(): number | undefined {
  try {
    const perf = performance as Performance & {
      memory?: { usedJSHeapSize?: number };
    };
    const used = perf?.memory?.usedJSHeapSize;
    if (typeof used === 'number' && Number.isFinite(used) && used > 0) {
      return Math.round((used / (1024 * 1024)) * 10) / 10;
    }
  } catch {
    // Non-Chromium browser
  }
  return undefined;
}

function loadQueue(): MobileTelemetryEvent[] {
  if (!storageLoaded) {
    storageLoaded = true;
    try {
      if (typeof localStorage !== 'undefined' && typeof localStorage.getItem === 'function') {
        const raw = localStorage.getItem(TELEMETRY_QUEUE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            memoryQueue = parsed.slice(-MAX_QUEUE_SIZE);
          }
        }
      }
    } catch {
      // Fall back to in-memory queue
    }
  }
  return memoryQueue.slice(-MAX_QUEUE_SIZE);
}

function saveQueue(items: MobileTelemetryEvent[]): void {
  const trimmed = items.slice(-MAX_QUEUE_SIZE);
  memoryQueue = trimmed;
  storageLoaded = true;
  try {
    if (typeof localStorage !== 'undefined' && typeof localStorage.setItem === 'function') {
      if (trimmed.length === 0) {
        localStorage.removeItem(TELEMETRY_QUEUE_KEY);
      } else {
        localStorage.setItem(TELEMETRY_QUEUE_KEY, JSON.stringify(trimmed));
      }
    }
  } catch {
    // Ignore storage quota / private mode issues; memoryQueue still holds events
  }
}

function enqueueEvent(ev: MobileTelemetryEvent): void {
  const queue = loadQueue();
  queue.push(ev);
  saveQueue(queue);
  scheduleFlush(ev.kind === 'react_crash' ? 150 : 2_000);
}

function scheduleFlush(delayMs: number): void {
  if (!serverBaseUrl) return;
  if (flushTimer !== null) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flushMobileTelemetry();
  }, delayMs);
}

function buildBoundedTelemetryPayload(queue: MobileTelemetryEvent[]): {
  batchCount: number;
  body: string;
} {
  const diagnostics = cachedDiagnostics
    ? {
        platform: cachedDiagnostics.platform,
        versionName: cachedDiagnostics.versionName,
        versionCode: cachedDiagnostics.versionCode,
        sdkInt: cachedDiagnostics.sdkInt,
        model: cachedDiagnostics.model,
        isDebuggable: cachedDiagnostics.isDebuggable,
        hasFirebaseConfig: cachedDiagnostics.hasFirebaseConfig,
      }
    : undefined;

  const batch: MobileTelemetryEvent[] = [];
  let serialized = '';
  const limit = Math.min(10, queue.length);
  for (let i = 0; i < limit; i += 1) {
    const candidate = [...batch, queue[i]];
    const nextBody = JSON.stringify({ events: candidate, diagnostics });
    if (measureUtf8Bytes(nextBody) <= MAX_TELEMETRY_PAYLOAD_BYTES) {
      batch.push(queue[i]);
      serialized = nextBody;
      continue;
    }
    if (batch.length === 0) {
      // Single event exceeded budget — trim stack & message so it never deadlocks the queue with HTTP 413
      const item = queue[i];
      const rawStack = item.stack;
      const trimmed: MobileTelemetryEvent = {
        ...item,
        message: scrubTelemetryText(item.message, 220),
        stack: rawStack ? scrubTelemetryText(rawStack, 320) : undefined,
      };
      batch.push(trimmed);
      serialized = JSON.stringify({ events: batch, diagnostics });
    }
    break;
  }
  return { batchCount: batch.length, body: serialized };
}

export async function flushMobileTelemetry(
  fetchFn: typeof fetch = globalThis.fetch,
): Promise<boolean> {
  if (!serverBaseUrl || typeof fetchFn !== 'function') return false;
  if (flushInFlight) return false;
  const queue = loadQueue();
  if (queue.length === 0) return true;

  const { batchCount, body } = buildBoundedTelemetryPayload(queue);
  if (batchCount === 0) return true;

  flushInFlight = true;
  try {
    const res = await fetchFn(`${serverBaseUrl.replace(/\/+$/, '')}/api/telemetry/report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: true,
    });
    if (res.ok) {
      // Slice against live queue so events appended during the in-flight POST are never lost
      const latestQueue = loadQueue();
      const remaining = latestQueue.slice(batchCount);
      saveQueue(remaining);
      lastFlushOk = true;
      if (remaining.length > 0) {
        scheduleFlush(1_500);
      }
      return true;
    }
    // Drop non-retryable 400/413 poison batches so offline queue never deadlocks permanently
    if (res.status === 413 || res.status === 400) {
      const latestQueue = loadQueue();
      const remaining = latestQueue.slice(batchCount);
      saveQueue(remaining);
      lastFlushOk = false;
      if (remaining.length > 0) {
        scheduleFlush(1_500);
      }
      return false;
    }
    lastFlushOk = false;
    return false;
  } catch {
    lastFlushOk = false;
    return false;
  } finally {
    flushInFlight = false;
  }
}

export function recordTelemetryError(
  kind: 'react_crash' | 'window_error' | 'unhandled_rejection' | 'runtime_warn',
  message: string,
  stack?: string,
  metrics?: MobileTelemetryEvent['metrics'],
): boolean {
  const cleanMsg = scrubTelemetryText(message || 'Unknown mobile error', 400);
  const cleanStack = stack ? scrubTelemetryText(stack, 900) : undefined;
  const fingerprint = `${kind}::${cleanMsg.slice(0, 120)}`;
  const now = Date.now();
  const prevTs = recentErrorFingerprints.get(fingerprint);
  if (prevTs !== undefined && now - prevTs < DEDUP_WINDOW_MS) {
    return false;
  }
  recentErrorFingerprints.set(fingerprint, now);
  if (recentErrorFingerprints.size > 40) {
    const oldestKey = recentErrorFingerprints.keys().next().value;
    if (oldestKey) recentErrorFingerprints.delete(oldestKey);
  }
  sessionErrorCount += 1;

  enqueueEvent({
    kind,
    message: cleanMsg,
    stack: cleanStack,
    tsMs: now,
    appVersion: configuredAppVersion,
    platform: resolveCurrentPlatform(),
    metrics: {
      ...metrics,
      longTaskCount,
      maxLongTaskMs,
      jsHeapUsedMb: readJsHeapUsedMb(),
      sdkInt: cachedDiagnostics?.sdkInt ?? null,
      isDebuggable: cachedDiagnostics?.isDebuggable,
    },
  });
  return true;
}

export function initMobileTelemetry(opts: {
  serverUrl: string;
  appVersion?: string;
}): void {
  serverBaseUrl = opts.serverUrl.trim();
  if (opts.appVersion) configuredAppVersion = opts.appVersion;
  if (isInitialized || typeof window === 'undefined') return;
  isInitialized = true;

  // Hydrate native diagnostics in background without blocking initial paint
  void getNativeRuntimeDiagnostics(configuredAppVersion)
    .then((diag) => {
      cachedDiagnostics = diag;
    })
    .catch(() => {});

  // Observe main-thread Long Tasks (> 50ms) to monitor WebView jank/ANR risk
  try {
    if (typeof PerformanceObserver !== 'undefined') {
      const supported = PerformanceObserver.supportedEntryTypes || [];
      if (supported.includes('longtask')) {
        const obs = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            longTaskCount += 1;
            const dur = Math.round(entry.duration);
            if (dur > maxLongTaskMs) maxLongTaskMs = dur;
          }
        });
        obs.observe({ type: 'longtask', buffered: true });
      }
    }
  } catch {
    // Non-fatal if browser doesn't support longtask PerformanceObserver
  }

  window.addEventListener('error', (event) => {
    const msg = event.message || (event.error instanceof Error ? event.error.message : 'Script error');
    const stack = event.error instanceof Error ? event.error.stack : `${event.filename || ''}:${event.lineno || 0}`;
    recordTelemetryError('window_error', msg, stack);
  });

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    const msg =
      reason instanceof Error
        ? reason.message
        : typeof reason === 'string'
          ? reason
          : 'Unhandled promise rejection';
    const stack = reason instanceof Error ? reason.stack : undefined;
    recordTelemetryError('unhandled_rejection', msg, stack);
  });

  window.addEventListener('online', () => {
    if (loadQueue().length > 0) {
      scheduleFlush(500);
    }
  });

  window.addEventListener('pagehide', () => {
    if (loadQueue().length > 0) {
      void flushMobileTelemetry();
    }
  });

  // Flush any previously queued offline crash reports shortly after launch
  if (loadQueue().length > 0) {
    scheduleFlush(4_000);
  }
}

export function markMobileChartFirstRender(symbol: string, barsCount: number): number | null {
  if (chartFirstRenderRecorded) return coldStartTtidMs;
  chartFirstRenderRecorded = true;
  const ttid =
    typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? Math.max(1, Math.round(performance.now()))
      : null;
  coldStartTtidMs = ttid;

  enqueueEvent({
    kind: 'startup_vitals',
    message: `Chart interactive (${scrubTelemetryText(symbol, 32)})`,
    tsMs: Date.now(),
    appVersion: configuredAppVersion,
    platform: resolveCurrentPlatform(),
    metrics: {
      ttidMs: ttid ?? undefined,
      longTaskCount,
      maxLongTaskMs,
      jsHeapUsedMb: readJsHeapUsedMb(),
      barsCount,
      sdkInt: cachedDiagnostics?.sdkInt ?? null,
      isDebuggable: cachedDiagnostics?.isDebuggable,
    },
  });
  return ttid;
}

export function getMobileTelemetrySnapshot(): MobileTelemetrySnapshot {
  return {
    initialized: isInitialized,
    appVersion: configuredAppVersion,
    coldStartTtidMs,
    longTaskCount,
    maxLongTaskMs,
    errorCount: sessionErrorCount,
    queuedCount: loadQueue().length,
    lastFlushOk,
    diagnostics: cachedDiagnostics,
  };
}

export async function registerPushDeviceTokenWithCloud(opts: {
  serverUrl: string;
  authToken: string;
  deviceId: string;
  pushToken: string;
  platform: 'android' | 'ios' | 'web';
  fetchFn?: typeof fetch;
}): Promise<boolean> {
  const fetchImpl = opts.fetchFn ?? globalThis.fetch;
  if (!opts.serverUrl || !opts.authToken || !opts.pushToken || typeof fetchImpl !== 'function') {
    return false;
  }
  try {
    const res = await fetchImpl(`${opts.serverUrl.replace(/\/+$/, '')}/api/push/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${opts.authToken}`,
        'X-Device-Id': opts.deviceId,
      },
      body: JSON.stringify({
        deviceId: opts.deviceId,
        platform: opts.platform,
        token: opts.pushToken,
        appVersion: configuredAppVersion,
      }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export interface CloudPushStatusResult {
  ok: boolean;
  fcmConfigured: boolean;
  registeredDevices: number;
  platforms: string[];
}

export async function fetchCloudPushStatus(opts: {
  serverUrl: string;
  authToken: string;
  fetchFn?: typeof fetch;
}): Promise<CloudPushStatusResult | null> {
  const fetchImpl = opts.fetchFn ?? globalThis.fetch;
  if (!opts.serverUrl || !opts.authToken || typeof fetchImpl !== 'function') return null;
  try {
    const res = await fetchImpl(`${opts.serverUrl.replace(/\/+$/, '')}/api/push/status`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${opts.authToken}`,
        Accept: 'application/json',
      },
    });
    if (!res.ok) return null;
    const json = (await res.json()) as Partial<CloudPushStatusResult>;
    return {
      ok: Boolean(json.ok),
      fcmConfigured: Boolean(json.fcmConfigured),
      registeredDevices: Number(json.registeredDevices) || 0,
      platforms: Array.isArray(json.platforms) ? json.platforms.map(String) : [],
    };
  } catch {
    return null;
  }
}

export async function sendCloudTestPush(opts: {
  serverUrl: string;
  authToken: string;
  fetchFn?: typeof fetch;
}): Promise<{ ok: boolean; sent: number; reason?: string }> {
  const fetchImpl = opts.fetchFn ?? globalThis.fetch;
  if (!opts.serverUrl || !opts.authToken || typeof fetchImpl !== 'function') {
    return { ok: false, sent: 0, reason: 'not_signed_in' };
  }
  try {
    const res = await fetchImpl(`${opts.serverUrl.replace(/\/+$/, '')}/api/push/test`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${opts.authToken}`,
        Accept: 'application/json',
      },
    });
    const json = (await res.json().catch(() => ({}))) as { ok?: boolean; sent?: number; reason?: string; error?: string };
    return {
      ok: Boolean(res.ok && json.ok),
      sent: Number(json.sent) || 0,
      reason: json.reason || json.error,
    };
  } catch {
    return { ok: false, sent: 0, reason: 'network_error' };
  }
}

export async function unregisterPushDeviceTokenWithCloud(opts: {
  serverUrl: string;
  authToken: string;
  deviceId: string;
  fetchFn?: typeof fetch;
}): Promise<boolean> {
  const fetchImpl = opts.fetchFn ?? globalThis.fetch;
  if (!opts.serverUrl || !opts.authToken || !opts.deviceId || typeof fetchImpl !== 'function') {
    return false;
  }
  try {
    const qs = `?deviceId=${encodeURIComponent(opts.deviceId)}`;
    const res = await fetchImpl(`${opts.serverUrl.replace(/\/+$/, '')}/api/push/register${qs}`, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${opts.authToken}`,
        'X-Device-Id': opts.deviceId,
      },
      keepalive: true,
    });
    return res.ok;
  } catch {
    return false;
  }
}

export function __resetMobileTelemetryForTests(): void {
  isInitialized = false;
  chartFirstRenderRecorded = false;
  coldStartTtidMs = null;
  longTaskCount = 0;
  maxLongTaskMs = 0;
  sessionErrorCount = 0;
  lastFlushOk = null;
  cachedDiagnostics = null;
  serverBaseUrl = '';
  recentErrorFingerprints.clear();
  memoryQueue = [];
  storageLoaded = false;
  flushInFlight = false;
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  saveQueue([]);
}
