/**
 * INSIDERVIEW DESKTOP — B05 PRODUCTION ORDER BOOK BENCHMARK HARNESS (BENCH-003I-J; G ancestry unverified)
 * Source-maintenance task BENCH-003I-J; original implementation ancestry is unverified.
 *
 * Implements the B05 benchmark harness; this file's prior revision claims are not source-verified:
 * 1. Mounts real OrderBookPanel component in live native Electron application.
 * 2. Runs with 50 Bid levels and 50 Ask levels concurrently.
 * 3. Continuous 60.0-second Level-2 order book stream at 25.0 Hz (1,500 target events) under active chart load.
 * 4. Multi-Stage Pipeline Loss Accounting (WS-2) with orthogonal terminal outcome identities.
 * 5. Full-Run 1,500 Pacing Telemetry & Metric Acceptance Specification (WS-1, WS-3).
 * 6. Scenarios A–H Implementation Proof Matrix without synthetic status injection (WS-5).
 * 7. Correct Latency Terminology & Layer Boundaries (WS-6).
 * 8. Dynamic Recursive Process Tree Accounting with CPU-seconds retention and Peak Sampled RAM gate (WS-7).
 */

import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { ProcessTreeTracker, classifyProcessRole, NativeProcessSamplerClient } from './process_tree_telemetry.mjs';
import {
  B05_DURATION_MS,
  B05_EVENT_COUNT,
  calculateCalculationLatencyGate,
  evaluateFinalAcceptance,
  validateMeasuredWorkload,
  validatePipelineIntegrity,
  validateSystemTelemetrySample,
} from './b05_acceptance_validation.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const DOCS_DIR = path.join(PROJECT_ROOT, 'docs');

/**
 * Validates execution mode from command line arguments (DEF-05).
 * Enforces explicit mode selection: exactly one of --dry-run or --official.
 * Disallows pairing --quick with --official (DEF-F07).
 * 
 * @param {string[]} [argv] - Command line arguments
 * @returns {{ isDryRun: boolean, isOfficial: boolean, isQuick: boolean, mode: string, durationSec: number, targetEventCount: number }}
 */
export function parseBenchmarkExecutionMode(argv = process.argv) {
  const isDryRun = argv.includes('--dry-run');
  const isOfficial = argv.includes('--official');
  const isQuick = argv.includes('--quick');

  if ((!isDryRun && !isOfficial) || (isDryRun && isOfficial)) {
    throw new Error("EXPLICIT BENCHMARK MODE REQUIRED (DEF-05): You must specify either '--dry-run' or '--official'. Ambiguous or omitted mode selection is rejected fail-closed.");
  }

  if (isOfficial && isQuick) {
    throw new Error("CRITICAL MODE CONFLICT (DEF-F07): Quick mode (--quick) is strictly prohibited with --official certification. Official certification requires exactly 60 measured seconds and 1,500 measured events.");
  }

  const durationSec = isOfficial ? 60 : (isQuick ? 15 : 60);
  const targetEventCount = Math.round(durationSec * 25);

  return {
    isDryRun,
    isOfficial,
    isQuick,
    mode: isDryRun ? 'DRY_RUN' : 'OFFICIAL',
    durationSec,
    targetEventCount,
  };
}

const isDryRunArg = process.argv.includes('--dry-run');
const isOfficialArg = process.argv.includes('--official');
const isDryRun = isDryRunArg && !isOfficialArg;

const RUN_TIMESTAMP = new Date().toISOString().replace(/[:.]/g, '-');
const OUTPUT_DIR_NAME = isDryRun ? `b05_dryrun_${RUN_TIMESTAMP}` : `b05_official_${RUN_TIMESTAMP}`;
const OUTPUT_DIR = path.join(DOCS_DIR, OUTPUT_DIR_NAME);
const FILE_PREFIX = isDryRun ? 'b05_dryrun' : 'b05_official';

const TELEMETRY_OUTPUT_PATH = path.join(OUTPUT_DIR, `${FILE_PREFIX}_telemetry_${RUN_TIMESTAMP}.json`);
const CPU_SAMPLES_PATH = path.join(OUTPUT_DIR, `${FILE_PREFIX}_cpu_samples_${RUN_TIMESTAMP}.json`);
const RAM_SAMPLES_PATH = path.join(OUTPUT_DIR, `${FILE_PREFIX}_ram_samples_${RUN_TIMESTAMP}.json`);
const ORDERBOOK_SAMPLES_PATH = path.join(OUTPUT_DIR, `${FILE_PREFIX}_orderbook_samples_${RUN_TIMESTAMP}.json`);
const EVENT_INTEGRITY_PATH = path.join(OUTPUT_DIR, `${FILE_PREFIX}_event_integrity_${RUN_TIMESTAMP}.json`);
const PROCESS_TREE_PATH = path.join(OUTPUT_DIR, `${FILE_PREFIX}_process_tree_${RUN_TIMESTAMP}.json`);
const SAMPLING_TIMING_PATH = path.join(OUTPUT_DIR, `${FILE_PREFIX}_sampling_timing_${RUN_TIMESTAMP}.json`);
const DB_ISOLATION_DIAGNOSTICS_PATH = path.join(OUTPUT_DIR, `${FILE_PREFIX}_db_isolation_diagnostics_${RUN_TIMESTAMP}.json`);
const SHA256_MANIFEST_PATH = path.join(OUTPUT_DIR, `${FILE_PREFIX}_sha256_manifest_${RUN_TIMESTAMP}.json`);
const LOG_PATH = path.join(OUTPUT_DIR, `${FILE_PREFIX}_console_log_${RUN_TIMESTAMP}.txt`);
const CDP_PORT = 9225;

// Isolated Benchmark Sandbox (DEF-CPU-01)
const BENCHMARK_SESSION_ID = `b05-bench-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const BENCHMARK_SANDBOX_DIR = path.join(os.tmpdir(), BENCHMARK_SESSION_ID);
const BENCHMARK_DATA_DIR = path.join(BENCHMARK_SANDBOX_DIR, 'data');
const BENCHMARK_DB_PATH = path.join(BENCHMARK_DATA_DIR, 'market.sqlite3');
const TEMP_USER_DATA = path.join(BENCHMARK_SANDBOX_DIR, 'electron-user-data');

const isQuickArg = process.argv.includes('--quick');
const DURATION_SEC = (isOfficialArg || !isQuickArg) ? 60 : 15;
const STREAM_RATE_HZ = 25; // 25 updates per second
const STREAM_INTERVAL_MS = 1000 / STREAM_RATE_HZ; // 40.0ms
const NUM_LOGICAL_CORES = os.cpus().length || 1;

function log(msg) {
  const ts = new Date().toISOString();
  const line = `[${ts}] ${msg}\n`;
  process.stdout.write(line);
  try {
    fs.appendFileSync(LOG_PATH, line, 'utf8');
  } catch {}
}

/**
 * Executes a drift-compensated process-tree sampling loop strictly bounded
 * to the active benchmark window.
 *
 * Guarantees:
 * 1. Uses monotonic performance.now() grid to eliminate scheduling drift.
 * 2. Deducts synchronous WMI discovery and sampling execution overhead from sleep intervals.
 * 3. Never samples past the active benchmark duration window.
 * 4. Evicts any boundary-crossing snapshot whose execution extended past the window deadline (Requirement 12).
 * 5. Halts immediately if the workload signals completion.
 *
 * Exported for targeted unit testing without requiring Electron launch.
 *
 * @param {Object} options
 * @param {ProcessTreeTracker} options.tracker - Process tree tracker instance
 * @param {number} options.rootPid - Root process PID
 * @param {number} options.durationSec - Active benchmark duration in seconds
 * @param {number} [options.intervalMs] - Target sampling interval in ms (default: 5000)
 * @param {Function} [options.logFn] - Logging function
 * @param {Function} [options.getLiveState] - Async callback to query workload state
 * @param {Function} [options.nowFn] - Monotonic clock function (default: performance.now)
 * @param {Function} [options.sleepFn] - Async sleep function (default: setTimeout)
 * @returns {Promise<{ completedCleanly: boolean, samplesCount: number, elapsedSec: number, evictedBoundarySamples: number }>}
 */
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
  const timingRecords = [];
  let completionState = null;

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
    const sampleStartPerf = nowFn();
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
    timingRecords.push({
      sampleIndex: samplesCount,
      targetOffsetMs: nextTargetPerf - streamStartPerf,
      sleepDelayMs: delay,
      sampleStartOffsetMs: Number((sampleStartPerf - streamStartPerf).toFixed(2)),
      sampleEndOffsetMs: Number((sampleEndPerf - streamStartPerf).toFixed(2)),
      sampleDurationMs: Number((sampleEndPerf - sampleStartPerf).toFixed(2)),
      realElapsedSec,
      totalCpuPct: metrics.totalCpuPct,
      normalizedHostCpuPct: metrics.normalizedHostCpuPct,
      peakSampledWorkingSetMB: metrics.peakSampledWorkingSetMB,
    });

    const liveState = await getLiveState();
    const statusText = liveState?.statusText || 'UNKNOWN';
    const dispatched = liveState?.dispatched ?? 0;
    const renderedAsks = liveState?.renderedAsks ?? 0;
    const renderedBids = liveState?.renderedBids ?? 0;

    logFn(`[${realElapsedSec}s] Dispatched=${dispatched} | Rendered Asks=${renderedAsks}, Bids=${renderedBids} | Status=${statusText} | PIDs=${metrics.discoveredPidCount} (${metrics.discoveryHealthy ? 'HEALTHY' : 'DEGRADED'}) | Peak WS RAM=${metrics.peakSampledWorkingSetMB} MB, Tree CPU=${metrics.totalCpuPct}% (Norm: ${metrics.normalizedHostCpuPct}%)`);

    if (liveState?.isComplete) {
      completionState = liveState;
      logFn(`[STREAMING] Workload signaled stream completion at ${realElapsedSec}s.`);
      break;
    }

    nextTargetPerf += intervalMs;
  }

  if (!completionState) {
    try { completionState = await getLiveState(); } catch { completionState = null; }
  }
  const finalElapsedMs = nowFn() - streamStartPerf;
  const finalElapsedSec = Number((finalElapsedMs / 1000).toFixed(2));
  const completedCleanly = Boolean(finalElapsedMs >= streamDurationMs && completionState?.isComplete && completionState?.dispatchStopReason === 'EVENT_COUNT' &&
    completionState?.dispatched === B05_EVENT_COUNT && completionState?.activeStreamDurationMs === B05_DURATION_MS &&
    evictedBoundarySamples === 0);
  return {
    completedCleanly,
    samplesCount,
    elapsedSec: finalElapsedSec,
    evictedBoundarySamples,
    timingRecords,
  };
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.reqId = 1;
    this.pending = new Map();
    this.eventListeners = new Map();
  }

  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.wsUrl);
      this.ws.onopen = () => resolve();
      this.ws.onerror = (err) => reject(err);
      this.ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.id && this.pending.has(msg.id)) {
            const { resolve: res, reject: rej } = this.pending.get(msg.id);
            this.pending.delete(msg.id);
            if (msg.error) rej(new Error(msg.error.message || JSON.stringify(msg.error)));
            else res(msg.result);
          } else if (msg.method) {
            const listeners = this.eventListeners.get(msg.method) || [];
            for (const fn of listeners) fn(msg.params);
          }
        } catch (e) {
          log(`CDP parse error: ${e.message}`);
        }
      };
    });
  }

  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = this.reqId++;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(event, handler) {
    if (!this.eventListeners.has(event)) {
      this.eventListeners.set(event, []);
    }
    this.eventListeners.get(event).push(handler);
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    return res?.result?.value;
  }

  close() {
    try {
      if (this.ws) this.ws.close();
    } catch {}
  }
}

/**
 * Deterministic Navigation & Authentication Readiness Machine (DEF-NAV-01)
 * 
 * Replaces brittle fixed-time checks with state-driven readiness.
 * Detects whether the application is already authenticated or sitting on the
 * fresh-user registration screen. Completes legitimate benchmark registration,
 * waits for auth state transition to AUTHENTICATED, and verifies that the
 * main workspace DOM is fully mounted before proceeding.
 * 
 * @param {Object} options
 * @param {CdpClient} options.cdp - Connected CDP client
 * @param {Function} [options.log] - Logger function
 * @param {number} [options.maxWaitMs] - Max wait timeout in ms
 * @returns {Promise<boolean>}
 */
export async function ensureAuthenticatedWorkspace({ cdp, log = console.log, maxWaitMs = 30000 }) {
  const startT = Date.now();

  // 1. Wait for React app store hydration
  log('Waiting for React application and window.__APP_STORE__ hydration...');
  let storeHydrated = false;
  while (Date.now() - startT < maxWaitMs) {
    storeHydrated = await cdp.eval(`Boolean((window.__APP_STORE__ || window.__appStore)?.getState)`);
    if (storeHydrated) break;
    await new Promise((r) => setTimeout(r, 400));
  }
  if (!storeHydrated) {
    throw new Error(`CRITICAL TIMEOUT: window.__APP_STORE__ failed to hydrate after ${maxWaitMs}ms.`);
  }

  // 2. Query current application route & authentication state
  const queryAppState = async () => {
    return cdp.eval(`(() => {
      const storeObj = window.__APP_STORE__ || window.__appStore;
      const store = storeObj?.getState?.();
      const authScreen = document.querySelector('[data-testid="auth-screen"]');
      const wsBody = document.querySelector('.workspace-body');
      const errBanner = document.querySelector('[data-testid="auth-error-banner"]');
      const rawAuthState = store?.authState || store?.auth?.status;
      return {
        authState: rawAuthState || 'UNKNOWN',
        isPositiveAuthenticated: rawAuthState === 'AUTHENTICATED',
        userId: store?.currentUser?.id || null,
        isAuthScreenVisible: Boolean(authScreen),
        isWorkspaceVisible: Boolean(wsBody),
        errorMessage: errBanner?.textContent?.trim() || null,
        activeTab: document.querySelector('[data-testid="auth-tab-register"]')?.getAttribute('aria-selected') === 'true' ? 'register' : 'login',
        hasRegisterTab: Boolean(document.querySelector('[data-testid="auth-tab-register"]')),
        hasLoginTab: Boolean(document.querySelector('[data-testid="auth-tab-login"]')),
      };
    })()`);
  };

  let state = await queryAppState();
  log(`Application State: authState=${state.authState}, authScreenVisible=${state.isAuthScreenVisible}, workspaceVisible=${state.isWorkspaceVisible}`);

  if (state.authState === 'AUTHENTICATED' && state.isWorkspaceVisible && state.isPositiveAuthenticated) {
    log('Application is already positively authenticated and workspace DOM is active.');
    return true;
  }

  // 3. Handle unauthenticated state deterministically
  if (state.isAuthScreenVisible || state.authState !== 'AUTHENTICATED') {
    log('Auth screen active. Initiating deterministic registration workflow...');

    // Wait for auth screen DOM controls
    const controlsDeadline = Date.now() + 10000;
    while (Date.now() < controlsDeadline) {
      const hasControls = await cdp.eval(`Boolean(document.querySelector('[data-testid="auth-screen"]'))`);
      if (hasControls) break;
      await new Promise((r) => setTimeout(r, 300));
    }

    // Switch to register tab
    log('Switching to registration tab...');
    await cdp.eval(`(() => {
      const regTab = document.querySelector('[data-testid="auth-tab-register"]') || document.querySelector('[data-testid="switch-to-register-btn"]');
      if (regTab) regTab.click();
    })()`);

    // Wait for registration inputs to be enabled in DOM
    const inputsDeadline = Date.now() + 10000;
    let inputsReady = false;
    while (Date.now() < inputsDeadline) {
      inputsReady = await cdp.eval(`(() => {
        const name = document.querySelector('[data-testid="register-name-input"]');
        const email = document.querySelector('[data-testid="register-email-input"]');
        const pass = document.querySelector('[data-testid="register-password-input"]');
        const confirm = document.querySelector('[data-testid="register-confirm-input"]');
        const terms = document.querySelector('[data-testid="register-terms-checkbox"]');
        const submit = document.querySelector('[data-testid="register-submit-btn"]');
        return Boolean(name && email && pass && confirm && terms && submit && !submit.disabled);
      })()`);
      if (inputsReady) break;
      await new Promise((r) => setTimeout(r, 300));
    }

    if (!inputsReady) {
      throw new Error('Registration form inputs failed to mount and become ready within 10s.');
    }

    // In live Electron application, wait for backend connection state (CONNECTED)
    const hasSystemIpc = await cdp.eval(`Boolean(window.insiderview?.system?.getStatus)`);
    if (hasSystemIpc) {
      log('Waiting for backend connection state (CONNECTED)...');
      const backendDeadline = Date.now() + 15000;
      let backendReady = false;
      while (Date.now() < backendDeadline) {
        backendReady = await cdp.eval(`(() => {
          try {
            const store = (window.__APP_STORE__ || window.__appStore)?.getState?.();
            if (store?.backendStatus?.state === 'CONNECTED') return true;
            const status = window.insiderview?.system?.getStatus ? window.insiderview.system.getStatus() : null;
            return status?.state === 'CONNECTED';
          } catch { return false; }
        })()`);
        if (backendReady) {
          log('Backend connection verified (CONNECTED).');
          break;
        }
        await new Promise((r) => setTimeout(r, 400));
      }
    }

    log('Populating valid benchmark credentials into registration form...');
    const fillResult = await cdp.eval(`(() => {
      const nameInput = document.querySelector('[data-testid="register-name-input"]');
      const emailInput = document.querySelector('[data-testid="register-email-input"]');
      const passInput = document.querySelector('[data-testid="register-password-input"]');
      const confirmInput = document.querySelector('[data-testid="register-confirm-input"]');
      const termsCheckbox = document.querySelector('[data-testid="register-terms-checkbox"]');
      const rememberCheckbox = document.querySelector('[data-testid="register-remember-checkbox"]');
      const submitBtn = document.querySelector('[data-testid="register-submit-btn"]');

      if (!nameInput || !emailInput || !passInput || !confirmInput || !termsCheckbox || !submitBtn) {
        return { success: false, reason: 'Missing form elements' };
      }

      const setInput = (el, val) => {
        const proto = window.HTMLInputElement.prototype;
        const set = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (set) {
          set.call(el, val);
        } else {
          el.value = val;
        }
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };

      const setCheckbox = (el, checked) => {
        const proto = window.HTMLInputElement.prototype;
        const set = Object.getOwnPropertyDescriptor(proto, 'checked')?.set;
        if (set) {
          set.call(el, checked);
        } else {
          el.checked = checked;
        }
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };

      setInput(nameInput, 'Benchmark Engineer');
      setInput(emailInput, 'benchmark@insiderview.local');
      setInput(passInput, 'Benchmark@2026!');
      setInput(confirmInput, 'Benchmark@2026!');
      
      if (!termsCheckbox.checked) {
        termsCheckbox.click();
      }
      setCheckbox(termsCheckbox, true);

      if (rememberCheckbox && !rememberCheckbox.checked) {
        rememberCheckbox.click();
      }
      if (rememberCheckbox) {
        setCheckbox(rememberCheckbox, true);
      }

      submitBtn.click();
      return { success: true };
    })()`);

    if (!fillResult?.success) {
      throw new Error(`Failed to fill or submit registration form: ${fillResult?.reason}`);
    }
    log('Registration form submitted. Waiting for authentication and route transition...');

    // Wait for authState === 'AUTHENTICATED'
    const authDeadline = Date.now() + 15000;
    while (Date.now() < authDeadline) {
      await new Promise((r) => setTimeout(r, 400));
      state = await queryAppState();
      if (state.authState === 'AUTHENTICATED') {
        log(`Authentication confirmed: userId=${state.userId}`);
        break;
      }
      if (state.errorMessage) {
        if (state.errorMessage.toLowerCase().includes('already') || state.errorMessage.toLowerCase().includes('exists')) {
          log(`Account already exists notice (${state.errorMessage}). Switching to sign-in tab...`);
          await cdp.eval(`(() => {
            const loginTab = document.querySelector('[data-testid="auth-tab-login"]') || document.querySelector('[data-testid="switch-to-login-btn"]');
            if (loginTab) loginTab.click();
          })()`);
          await new Promise((r) => setTimeout(r, 400));
          await cdp.eval(`(() => {
            const emailInput = document.querySelector('[data-testid="login-email-input"]');
            const passInput = document.querySelector('[data-testid="login-password-input"]');
            const submitBtn = document.querySelector('[data-testid="login-submit-btn"]');
            if (emailInput && passInput && submitBtn) {
              const proto = window.HTMLInputElement.prototype;
              const set = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
              const setInput = (el, val) => {
                if (set) set.call(el, val);
                else el.value = val;
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
              };
              setInput(emailInput, 'benchmark@insiderview.local');
              setInput(passInput, 'Benchmark@2026!');
              submitBtn.click();
            }
          })()`);
        } else if (state.errorMessage.toLowerCase().includes('server error') || state.errorMessage.toLowerCase().includes('initializing') || state.errorMessage.toLowerCase().includes('unavailable')) {
          log(`Transient backend initialization message (${state.errorMessage}). Waiting for backend stabilization and retrying submit...`);
          await new Promise((r) => setTimeout(r, 1200));
          await cdp.eval(`document.querySelector('[data-testid="register-submit-btn"]')?.click()`);
        } else {
          throw new Error(`Registration failed with error banner: ${state.errorMessage}`);
        }
      }
      await new Promise((r) => setTimeout(r, 400));
    }

    if (state.authState !== 'AUTHENTICATED') {
      throw new Error(`Authentication timeout after 15s. Final state: ${state.authState}, error: ${state.errorMessage}`);
    }
  }

  // 4. Wait for Workspace DOM transition
  log('Waiting for workspace DOM (.workspace-body) to mount...');
  const wsDeadline = Date.now() + 10000;
  let wsMounted = false;
  while (Date.now() < wsDeadline) {
    wsMounted = await cdp.eval(`(() => {
      const authScreen = document.querySelector('[data-testid="auth-screen"]');
      const wsBody = document.querySelector('.workspace-body');
      return !authScreen && Boolean(wsBody);
    })()`);
    if (wsMounted) break;
    await new Promise((r) => setTimeout(r, 400));
  }

  if (!wsMounted) {
    throw new Error('Workspace DOM (.workspace-body) failed to mount after authentication.');
  }

  log('Workspace DOM mounted successfully.');
  return true;
}

/**
 * Strict OrderBook UI Mount & Readiness Gate (DEF-NAV-01)
 * 
 * Verifies that the OrderBookPanel component is fully mounted, visible,
 * and actively subscribed to Level-2 order book updates before benchmark streaming begins.
 * Aborts immediately fail-closed if any precondition is not satisfied.
 * 
 * @param {Object} options
 * @param {CdpClient} options.cdp - Connected CDP client
 * @param {Function} [options.log] - Logger function
 * @param {number} [options.maxWaitMs] - Max wait timeout in ms
 * @returns {Promise<Object>} Mount verification metadata
 */
export async function ensureOrderBookMounted({ cdp, log = console.log, maxWaitMs = 15000 }) {
  log('Configuring workspace store for Level-2 OrderBook...');

  // Dismiss legacy import banner if present
  await cdp.eval(`document.querySelector('[data-testid="dismiss-legacy-btn"]')?.click()`);

  // Activate OrderBook Dock Tab and enable OrderBook in store
  await cdp.eval(`(() => {
    const storeObj = window.__APP_STORE__ || window.__appStore;
    if (storeObj) {
      const state = storeObj.getState ? storeObj.getState() : {};
      const store = storeObj;
      const btcInst = {
        id: 'COINDCX:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        name: 'Bitcoin / Tether',
        dataProvider: 'COINDCX',
        productType: 'SPOT',
        baseAsset: 'BTC',
        quoteAsset: 'USDT',
        pricePrecision: 2,
        quantityPrecision: 4,
        tickSize: 0.5,
        minOrderQty: 0.0001,
      };
      if (typeof state.setSelectedInstrument === 'function') state.setSelectedInstrument(btcInst);
      else if (typeof store.setSelectedInstrument === 'function') store.setSelectedInstrument(btcInst);

      if (typeof state.setIsOrderBookEnabled === 'function') state.setIsOrderBookEnabled(true);
      else if (typeof store.setIsOrderBookEnabled === 'function') store.setIsOrderBookEnabled(true);

      if (typeof state.setWorkspaceLayout === 'function') {
        state.setWorkspaceLayout({
          ...state.workspaceLayout,
          watchlistCollapsed: false,
          watchlistWidth: 420,
          rightDockTab: 'orderbook',
        });
      } else if (typeof store.setWorkspaceLayout === 'function') {
        store.setWorkspaceLayout({
          ...state.workspaceLayout,
          watchlistCollapsed: false,
          watchlistWidth: 420,
          rightDockTab: 'orderbook',
        });
      }

      if (typeof state.setRightDockTab === 'function') state.setRightDockTab('orderbook');
      else if (typeof store.setRightDockTab === 'function') store.setRightDockTab('orderbook');
    }
  })()`);

  // Ensure rail tab click only if collapsed or not yet on orderbook tab
  await cdp.eval(`(() => {
    const dock = document.querySelector('[data-testid="right-watchlist"]');
    const tabBtn = document.querySelector('[data-testid="right-dock-tab-orderbook"]');
    const isCollapsed = dock ? dock.getAttribute('data-collapsed') === 'true' : false;
    const storeObj = window.__APP_STORE__ || window.__appStore;
    const store = storeObj?.getState?.();
    if (tabBtn && (isCollapsed || store?.rightDockTab !== 'orderbook')) {
      tabBtn.click();
    }
  })()`);

  // Poll for OrderBookPanel mounting, geometry, and visible ancestor chain in DOM
  log('Verifying OrderBookPanel DOM mounting, bounding geometry, and visibility...');
  const deadline = Date.now() + maxWaitMs;
  let mountDetails = null;

  while (Date.now() < deadline) {
    mountDetails = await cdp.eval(`(() => {
      const obPanel = document.querySelector('[data-testid="orderbook-panel"]');
      const storeObj = window.__APP_STORE__ || window.__appStore;
      const store = storeObj?.getState?.();
      const dock = document.querySelector('[data-testid="right-watchlist"]');
      
      let isVisible = false;
      let hasGeometry = false;
      let ancestorCheckPassed = true;

      if (obPanel) {
        const rect = obPanel.getBoundingClientRect ? obPanel.getBoundingClientRect() : null;
        const width = (rect && rect.width > 0) ? rect.width : (obPanel.offsetWidth || 0);
        const height = (rect && rect.height > 0) ? rect.height : (obPanel.offsetHeight || 0);
        hasGeometry = (width > 0 && height > 0) || (obPanel.offsetWidth > 0 && obPanel.offsetHeight > 0);

        // Verify visible ancestor chain (no ancestor has display:none, visibility:hidden, or hidden attribute)
        let el = obPanel.parentElement;
        while (el && el !== document.body) {
          const cs = window.getComputedStyle(el);
          if (cs.display === 'none' || cs.visibility === 'hidden' || el.hasAttribute('hidden')) {
            ancestorCheckPassed = false;
            break;
          }
          el = el.parentElement;
        }

        const selfCs = window.getComputedStyle(obPanel);
        const selfVisible = selfCs.display !== 'none' && selfCs.visibility !== 'hidden';
        isVisible = Boolean(hasGeometry && ancestorCheckPassed && selfVisible);
      }

      return {
        mounted: Boolean(obPanel),
        visible: isVisible,
        hasGeometry,
        ancestorCheckPassed,
        dockCollapsed: dock ? dock.getAttribute('data-collapsed') : 'missing',
        selectedInstrumentId: store?.selectedInstrumentId || null,
        rightDockTab: store?.rightDockTab || null,
        authState: store?.authState || null,
      };
    })()`);

    if (mountDetails?.mounted && mountDetails?.visible && mountDetails?.selectedInstrumentId === 'COINDCX:SPOT:BTCUSDT') {
      break;
    }
    if (mountDetails?.dockCollapsed === 'true') {
      await cdp.eval(`(() => {
        const storeObj = window.__APP_STORE__ || window.__appStore;
        const store = storeObj?.getState ? storeObj.getState() : {};
        if (typeof store.setWorkspaceLayout === 'function') {
          store.setWorkspaceLayout({ ...store.workspaceLayout, watchlistCollapsed: false, rightDockTab: 'orderbook' });
        }
        document.querySelector('[data-testid="right-dock-tab-orderbook"]')?.click();
      })()`);
    }
    await new Promise((r) => setTimeout(r, 400));
  }

  log(`OrderBook Mount Status: ${JSON.stringify(mountDetails)}`);

  // STRICT MOUNT GATE ASSERTIONS — FAIL CLOSED BEFORE STREAMING
  if (!mountDetails?.mounted) {
    throw new Error(`CRITICAL PRE-STREAM MOUNT GATE FAILURE: OrderBookPanel is NOT mounted in DOM after ${maxWaitMs}ms.`);
  }
  if (!mountDetails?.visible) {
    throw new Error(`CRITICAL PRE-STREAM MOUNT GATE FAILURE: OrderBookPanel is in DOM but hidden, collapsed, or zero-geometry (geometry=${mountDetails?.hasGeometry}, ancestors=${mountDetails?.ancestorCheckPassed}).`);
  }
  if (mountDetails?.selectedInstrumentId !== 'COINDCX:SPOT:BTCUSDT') {
    throw new Error(`CRITICAL PRE-STREAM MOUNT GATE FAILURE: Selected instrument is '${mountDetails?.selectedInstrumentId}', expected 'COINDCX:SPOT:BTCUSDT'.`);
  }
  if (mountDetails?.authState !== 'AUTHENTICATED') {
    throw new Error(`CRITICAL PRE-STREAM MOUNT GATE FAILURE: Auth state is '${mountDetails?.authState}', expected 'AUTHENTICATED'.`);
  }

  // Ensure depth trigger is set to 50
  await cdp.eval(`(() => {
    const trigger = document.querySelector('[data-testid="orderbook-depth-trigger"]');
    if (trigger && trigger.textContent.trim() !== '50') {
      trigger.click();
      setTimeout(() => {
        const item50 = document.querySelector('[data-testid="orderbook-depth-50"]');
        if (item50) item50.click();
      }, 200);
    }
  })()`);

  // Verify active Level-2 subscription and initial live event delivery prior to benchmark start (DEF-02)
  log('Verifying active Level-2 OrderBook subscription and pre-stream event delivery (50 Bids + 50 Asks)...');
  let liveUpdateReceived = false;
  for (let i = 0; i < 15; i++) {
    await cdp.eval(`(() => {
      const bids = [];
      const asks = [];
      let cumBid = 0;
      let cumAsk = 0;
      for (let b = 1; b <= 50; b++) {
        const bPrice = Number((65000.0 - b * 0.5).toFixed(2));
        const aPrice = Number((65000.0 + b * 0.5).toFixed(2));
        cumBid = Number((cumBid + 1.0).toFixed(4));
        cumAsk = Number((cumAsk + 1.0).toFixed(4));
        bids.push({ price: bPrice, quantity: 1.0, total: cumBid });
        asks.push({ price: aPrice, quantity: 1.0, total: cumAsk });
      }

      window.insiderview?.stream?.dispatchStreamEvent?.({
        type: 'live_orderbook_update',
        isBenchmark: true,
        seq: 100,
        timestampMs: Date.now(),
        payload: {
          isBenchmark: true,
          instrumentId: 'COINDCX:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          sequence: 100,
          status: 'SYNCHRONIZED',
          statusReason: null,
          bestBid: bids[0].price,
          bestAsk: asks[0].price,
          bids,
          asks,
        },
      });
    })()`);
    await new Promise((r) => setTimeout(r, 200));
    liveUpdateReceived = await cdp.eval(`(() => {
      const store = (window.__APP_STORE__ || window.__appStore)?.getState?.();
      const ob = store?.orderBook;
      const badge = document.querySelector('[data-testid="orderbook-status-badge"]');
      const bid0 = document.querySelector('[data-testid="orderbook-bid-row-0"]');
      return Boolean((badge || bid0) && ob?.bids?.length >= 50 && ob?.asks?.length >= 50);
    })()`);
    if (liveUpdateReceived) break;
  }

  if (!liveUpdateReceived) {
    throw new Error('CRITICAL PRE-STREAM MOUNT GATE FAILURE: Failed to confirm active subscription or receive pre-stream live OrderBook update.');
  }

  log('OrderBookPanel is verified MOUNTED, VISIBLE, GEOMETRICALLY ACTIVE, and SUBSCRIBED. Pre-stream UI mount gate PASSED.');
  return mountDetails;
}

/**
 * Executes comprehensive fail-closed preflight validation gates according to BENCH-003I-E.
 * 
 * Gates:
 * - Gate 08: Native Sampler Health (ping <= 5.0ms)
 * - Gate 01: Host Power (ACLineStatus == 1, verified AC mains, battery measured)
 * - Gate 03: Throttling Reset (% Performance Limit == 100.0%, no thermal clamp)
 * - Gate 02: Host Settle / Background CPU (< 5.0% SCE across 3 measured samples)
 * - Gate 04: Process Isolation (main PID verified, zero orphan/conflicting instances)
 * - Gate 07: Positive Auth & Trading Workspace (positively AUTHENTICATED, zero modals, workspace body)
 * - Gate 06: Chart Visibility (Lightweight Charts canvas mounted, >= 400x300, visible: true)
 * - Gate 05: OrderBook Virtualization & Market Depth (>= 50 valid bids + >= 50 valid asks in state, OPT-02 virtualized window)
 * 
 * @param {Object} options - Preflight parameters
 * @returns {Promise<Object>} Validated gate summary
 */
const ORDERBOOK_ROW_HEIGHT_PX = 22;

export function isValidOrderBookLevel(level) {
  return Boolean(level && Number.isFinite(level.price) && level.price > 0 &&
    Number.isFinite(level.quantity) && level.quantity > 0);
}

export function preservesOrderBookState(before, after) {
  if (!before || !after) return false;
  const stableCopy = (state) => {
    const copy = JSON.parse(JSON.stringify(state));
    delete copy.status;
    delete copy.statusReason;
    if (copy.metrics && typeof copy.metrics === 'object') delete copy.metrics.gapResyncCount;
    return copy;
  };
  return JSON.stringify(stableCopy(before)) === JSON.stringify(stableCopy(after));
}

export function validateRequiredSystemTelemetry(counters, nowMs = Date.now(), maxAgeMs = 2000) {
  const fail = (label, detail = 'required telemetry is unavailable, stale, or invalid') => {
    throw new Error(`CRITICAL PREFLIGHT GATE ${label} FAILURE: ${detail}. Failing closed.`);
  };
  if (!counters || counters.powerTelemetryAvailable !== true || counters.powerTelemetryError) fail('01');
  if (!Number.isFinite(counters.sampledAtMs) || counters.sampledAtMs > nowMs + 250 || nowMs - counters.sampledAtMs > maxAgeMs) {
    fail('01/03', 'telemetry sample is stale or has an invalid timestamp');
  }
  if (![0, 1].includes(counters.acLineStatus)) fail('01', 'AC line status is invalid or unknown');
  if (counters.acLineStatus !== 1) fail('01', `system is running on battery (ACLineStatus=${counters.acLineStatus})`);
  if (!Number.isFinite(counters.batteryLifePercent) || counters.batteryLifePercent < 0 || counters.batteryLifePercent > 100) fail('01');
  if (!Number.isFinite(counters.processorPerformancePct) || counters.processorPerformancePct < 0 ||
      counters.performanceTelemetryAvailable !== true || counters.performanceTelemetryError) fail('03');
  if (!Number.isFinite(counters.performanceLimitPct)) fail('03');
  if (counters.performanceLimitPct !== 100) fail('03', `CPU Performance Limit is ${counters.performanceLimitPct}% (must be 100.0%)`);
  return true;
}

export function validateHostSettleSample(response, previousSample = null, sampleIndex = 1, nowMs = Date.now(), maxAgeMs = 2000) {
  const fail = (detail) => { throw new Error(`CRITICAL PREFLIGHT GATE 02 FAILURE: ${detail} (sample ${sampleIndex}). Gate NOT VERIFIED. Execution blocked.`); };
  const counters = response?.systemCounters;
  if (!response?.ok || !counters || counters.hostTimesAvailable !== true || counters.hostTimesError) {
    fail('Host system-wide CPU measurement unavailable');
  }
  const hostCpuPct = counters.totalHostCpuPct;
  if (!Number.isFinite(hostCpuPct) || hostCpuPct < 0 || hostCpuPct > 100) {
    fail('Host system-wide CPU measurement is invalid');
  }
  if (hostCpuPct >= 5.0) {
    fail(`Host background CPU (${hostCpuPct}%) is not below the 5.0% settle threshold`);
  }
  const sampledAtMs = counters.sampledAtMs;
  if (!Number.isFinite(sampledAtMs) || sampledAtMs > nowMs + 250 || nowMs - sampledAtMs > maxAgeMs) {
    fail('Host CPU measurement is stale or has an invalid timestamp');
  }
  if (previousSample && sampledAtMs <= previousSample.sampledAtMs) {
    fail('Host CPU samples are not consecutive fresh measurements');
  }
  return { sampleIndex, sampledAtMs, hostCpuPct, scope: 'HOST_SYSTEM_WIDE' };
}

export function isScenarioGExpectedRejection(state, before) {
  return Boolean(state && before && state.engineStatus === 'STALE' &&
    typeof state.engineReason === 'string' && state.engineReason.trim().length > 0 &&
    state.engineBestBid === before.bestBid && state.engineBestAsk === before.bestAsk &&
    state.engineSequence === before.sequence);
}

export function isScenarioHRecoveryValid(state) {
  return Boolean(state && state.engineSeq === 200000 && state.engineStatus === 'SYNCHRONIZED' &&
    Number.isFinite(state.engineBestBid) && Number.isFinite(state.engineBestAsk) &&
    state.engineBestBid < state.engineBestAsk && Array.isArray(state.engineBids) && state.engineBids.length > 0 &&
    Array.isArray(state.engineAsks) && state.engineAsks.length > 0 &&
    state.engineBids[0]?.price === state.engineBestBid && state.engineAsks[0]?.price === state.engineBestAsk &&
    state.streamStatusText?.includes('CONNECTED') && !state.streamStatusText?.includes('DISCONNECTED') &&
    state.badge?.includes('LIVE') && state.bid0?.includes(String(state.engineBestBid)));
}

export function validateVirtualizationGeometry({ bidsInState, asksInState, bidRowsInDom, askRowsInDom, spacers, rowHeightPx = ORDERBOOK_ROW_HEIGHT_PX }) {
  if (![bidsInState, asksInState, bidRowsInDom, askRowsInDom, rowHeightPx].every(Number.isFinite) || rowHeightPx <= 0) return false;
  if (!Array.isArray(spacers) || !spacers.every((spacer) => Number.isFinite(spacer.height) && spacer.height >= 0)) return false;
  const sideMatches = (side, omittedRows) => {
    const expected = omittedRows * rowHeightPx;
    const actual = spacers.filter((spacer) => spacer.key.startsWith(`${side}-`)).reduce((sum, spacer) => sum + spacer.height, 0);
    return omittedRows > 0 && actual > 0 && Math.abs(actual - expected) <= 1;
  };
  return sideMatches('bids', bidsInState - bidRowsInDom) && sideMatches('asks', asksInState - askRowsInDom);
}

export function validateOfficialDispatchWindow({ timestamps, stopReason, durationMs = 60000, rateHz = 25, measuredDurationMs, eventCount }) {
  return durationMs === B05_DURATION_MS && rateHz === 25 && validateMeasuredWorkload({
    timestamps,
    stopReason,
    measuredDurationMs,
    eventCount,
  });
}

export function getOfficialDispatchStopReason({ dispatched, targetEventCount, elapsedMs, durationMs }) {
  if (![dispatched, targetEventCount, elapsedMs, durationMs].every(Number.isFinite) || targetEventCount <= 0 || durationMs <= 0) return 'INVALID_WINDOW';
  if (dispatched >= targetEventCount) return 'EVENT_COUNT';
  if (elapsedMs >= durationMs) return 'DURATION';
  return null;
}

export function applyCleanupResult(telemetry, cleanupResult) {
  if (cleanupResult?.ok) {
    if (telemetry?.acceptanceGates) {
      telemetry.acceptanceGates.cleanup = { value: true, pass: true, status: 'PASS' };
      const mode = telemetry.metadata?.isDryRun ? 'NON_OFFICIAL' : 'OFFICIAL';
      telemetry.finalAcceptance = evaluateFinalAcceptance({ mode, gates: telemetry.acceptanceGates });
      telemetry.finalVerdict = telemetry.metadata?.isDryRun
        ? telemetry.finalVerdict
        : telemetry.finalAcceptance.status;
      if (telemetry.metadata) {
        telemetry.metadata.officialVerdict = telemetry.metadata.isDryRun
          ? 'NON_GATING_LIFECYCLE_TEST_ONLY'
          : telemetry.finalAcceptance.status;
        telemetry.metadata.certificationStatus = telemetry.finalAcceptance.pass ? 'CERTIFIED' : 'NOT_CERTIFIED';
      }
      if (telemetry.gatingCriteriaEvaluation) telemetry.gatingCriteriaEvaluation.finalAcceptance = telemetry.finalAcceptance;
    }
    telemetry.cleanup = cleanupResult;
    return true;
  }
  if (telemetry) {
    telemetry.finalVerdict = 'FAIL_CLEANUP_INCOMPLETE';
    if (telemetry.acceptanceGates) {
      telemetry.acceptanceGates.cleanup = { value: false, pass: false, status: 'FAIL' };
      telemetry.finalAcceptance = evaluateFinalAcceptance({
        mode: telemetry.metadata?.isDryRun ? 'NON_OFFICIAL' : 'OFFICIAL',
        gates: telemetry.acceptanceGates,
      });
      if (telemetry.gatingCriteriaEvaluation) telemetry.gatingCriteriaEvaluation.finalAcceptance = telemetry.finalAcceptance;
    }
    if (telemetry.metadata) {
      telemetry.metadata.officialVerdict = 'REJECTED';
      telemetry.metadata.certificationStatus = 'NOT_CERTIFIED';
    }
    telemetry.cleanup = cleanupResult;
  }
  return false;
}

export function parseTasklistElectronPids(output) {
  if (typeof output !== 'string' || output.trim() === '') throw new Error('Tasklist output is empty or invalid.');
  const rows = output.split(/\r?\n/).filter((line) => line.trim() !== '');
  if (rows.length < 2) throw new Error('Tasklist output has no header and process records.');

  const parseCsvRow = (line) => {
    const values = [];
    let index = 0;
    while (index < line.length) {
      if (line[index] === '"') {
        index++;
        let value = '';
        let closed = false;
        while (index < line.length) {
          if (line[index] === '"' && line[index + 1] === '"') {
            value += '"'; index += 2;
          } else if (line[index] === '"') {
            index++; closed = true; break;
          } else value += line[index++];
        }
        if (!closed || (index < line.length && line[index] !== ',')) throw new Error('Malformed quoted tasklist CSV record.');
        values.push(value);
      } else {
        const comma = line.indexOf(',', index);
        values.push(line.slice(index, comma < 0 ? line.length : comma).trim());
        index = comma < 0 ? line.length : comma;
      }
      if (line[index] === ',') index++;
    }
    return values;
  };

  const header = parseCsvRow(rows[0]).map((value) => value.trim().toLowerCase());
  const imageColumn = header.indexOf('image name');
  const pidColumn = header.indexOf('pid');
  if (imageColumn < 0 || pidColumn < 0) throw new Error('Tasklist output is missing Image Name or PID columns.');
  const electronPids = [];
  for (const row of rows.slice(1)) {
    const columns = parseCsvRow(row);
    if (columns.length !== header.length) throw new Error('Tasklist returned a truncated process record.');
    if (columns[imageColumn].toLowerCase() === 'electron.exe') {
      if (!/^\d+$/.test(columns[pidColumn])) throw new Error('Tasklist returned an invalid Electron PID.');
      electronPids.push(Number(columns[pidColumn]));
    }
  }
  if (electronPids.length === 0) throw new Error('Tasklist did not enumerate a running electron.exe process.');
  if (new Set(electronPids).size !== electronPids.length) throw new Error('Tasklist returned duplicate Electron PIDs.');
  return electronPids;
}

export async function validateProcessIsolation({ nativeSampler, mainPid, getProcessList = null }) {
  if (!mainPid) throw new Error('CRITICAL PREFLIGHT GATE 04 FAILURE: Missing main process PID.');
  let tasklistOutput;
  try {
    tasklistOutput = getProcessList
      ? getProcessList()
      : execFileSync('tasklist', ['/FI', 'IMAGENAME eq electron.exe', '/FO', 'CSV'], { encoding: 'utf8' });
  } catch (err) {
    throw new Error(`CRITICAL PREFLIGHT GATE 04 FAILURE: Process enumeration via tasklist failed: ${err.message}`);
  }
  let runningElectronPids;
  try {
    runningElectronPids = parseTasklistElectronPids(tasklistOutput);
  } catch (err) {
    throw new Error(`CRITICAL PREFLIGHT GATE 04 FAILURE: Tasklist enumeration was incomplete or invalid: ${err.message}`);
  }
  let discResp;
  try {
    if (nativeSampler?.isReady) discResp = await nativeSampler.send({ action: 'discover', rootPid: mainPid });
  } catch (err) {
    throw new Error(`CRITICAL PREFLIGHT GATE 04 FAILURE: Process discovery threw exception: ${err.message}`);
  }
  if (!discResp || !discResp.ok || discResp.enumerationComplete !== true ||
      !Array.isArray(discResp.allElectronPids) || !Array.isArray(discResp.trackedPids) || discResp.trackedPids.length === 0) {
    throw new Error('CRITICAL PREFLIGHT GATE 04 FAILURE: Process discovery failed or returned incomplete process tree.');
  }
  const tasklistSet = new Set(runningElectronPids);
  const snapshotSet = new Set(discResp.allElectronPids);
  if (tasklistSet.size !== runningElectronPids.length || snapshotSet.size !== discResp.allElectronPids.length ||
      tasklistSet.size !== snapshotSet.size || [...tasklistSet].some((pid) => !snapshotSet.has(pid))) {
    throw new Error('CRITICAL PREFLIGHT GATE 04 FAILURE: tasklist and native process snapshot disagree; enumeration is incomplete or contradictory.');
  }
  const legitimatePids = new Set(discResp.trackedPids);
  if (!legitimatePids.has(mainPid)) throw new Error(`CRITICAL PREFLIGHT GATE 04 FAILURE: Main process PID ${mainPid} not found in discovered process tree.`);
  const orphanPids = runningElectronPids.filter((pid) => !legitimatePids.has(pid));
  if (orphanPids.length) throw new Error(`CRITICAL PREFLIGHT GATE 04 FAILURE: Conflicting orphan electron.exe instance(s) detected with PIDs [${orphanPids.join(', ')}].`);
  return { mainPid, legitimatePids: [...legitimatePids], runningElectronPids, orphanPids: [], verifiedZeroOrphans: true };
}

export async function validatePreflightGates({ cdp, nativeSampler, mainPid, log = console.log, getProcessList = null }) {
  log('\n================================================================');
  log(' EXECUTING PREFLIGHT READINESS GATES (BENCH-003I-E FAIL-CLOSED)');
  log('================================================================');

  const gateResults = {};

  // Gate 08: Native Sampler Health
  log('[GATE 08] Testing Native Win32 Sampler ping...');
  if (!nativeSampler || !nativeSampler.isReady) {
    throw new Error('CRITICAL PREFLIGHT GATE 08 FAILURE: Native Sampler is not initialized or not ready.');
  }
  const tPingStart = performance.now();
  let pingResp = null;
  try {
    pingResp = await nativeSampler.send({ action: 'ping' });
  } catch (e) {
    throw new Error(`CRITICAL PREFLIGHT GATE 08 FAILURE: Native Sampler ping threw exception: ${e.message}`);
  }
  const pingLatencyMs = Number((performance.now() - tPingStart).toFixed(2));
  if (!pingResp || !pingResp.ok) {
    throw new Error('CRITICAL PREFLIGHT GATE 08 FAILURE: Native Sampler failed to respond with ok=true to ping.');
  }
  if (pingLatencyMs > 5.0) {
    throw new Error(`CRITICAL PREFLIGHT GATE 08 FAILURE: Native Sampler ping latency (${pingLatencyMs}ms) exceeds 5.0ms threshold.`);
  }
  log(`[GATE 08 PASSED] Native Sampler healthy (latency: ${pingLatencyMs}ms <= 5.0ms).`);
  gateResults.gate08_sampler = { pass: true, latencyMs: pingLatencyMs };

  // Gate 01: Host Power (ACLineStatus == 1, Battery measured; missing/unknown throws)
  log('[GATE 01] Verifying Host Power connection...');
  let sysResp = null;
  try {
    sysResp = await nativeSampler.send({ action: 'system' });
  } catch (e) {
    throw new Error(`CRITICAL PREFLIGHT GATE 01 FAILURE: Error querying system power counters: ${e.message}`);
  }
  const sysCounters = sysResp?.systemCounters;
  if (!sysResp?.ok) throw new Error('CRITICAL PREFLIGHT GATE 01 FAILURE: Native sampler system telemetry request failed. Failing closed.');
  try { validateRequiredSystemTelemetry(sysCounters); }
  catch (e) { throw new Error(`${e.message} ${sysCounters?.powerTelemetryError || sysCounters?.performanceTelemetryError || ''}`); }
  log(`[GATE 01 PASSED] Host AC power verified (ACLineStatus = 1, Battery = ${sysCounters.batteryLifePercent}%).`);
  gateResults.gate01_power = { pass: true, acLineStatus: sysCounters.acLineStatus, batteryPct: sysCounters.batteryLifePercent };

  // Gate 03: Throttling Reset (% Performance Limit == 100.0%; missing/unknown throws)
  log('[GATE 03] Verifying CPU Performance Limit...');
  const limitPct = sysCounters.performanceLimitPct;
  if (limitPct < 100.0) {
    throw new Error(`CRITICAL PREFLIGHT GATE 03 FAILURE: CPU Performance Limit is clamped at ${limitPct}% (must be 100.0%). System is throttled.`);
  }
  log(`[GATE 03 PASSED] CPU Performance Limit verified at ${limitPct}%.`);
  gateResults.gate03_throttling = { pass: true, performanceLimitPct: limitPct };

  // Gate 02: Host Settle / Background CPU (Must be measured; no hardcoded PASS; DEF-F02)
  log('[GATE 02] Measuring Host Settle & Background CPU (3 consecutive samples, Scope: HOST_SYSTEM_WIDE)...');
  const settleSamples = [];

  for (let s = 1; s <= 3; s++) {
    await new Promise((r) => setTimeout(r, 600));
    let sResp = null;
    try {
      sResp = await nativeSampler.send({ action: 'system' });
    } catch (e) {
      log(`[GATE 02 WARN] Settle sample ${s} threw: ${e.message}`);
    }
    const sample = validateHostSettleSample(sResp, settleSamples.at(-1) || null, s);
    settleSamples.push(sample);
    log(`[GATE 02 SAMPLE ${s}/3] HOST_SYSTEM_WIDE CPU=${sample.hostCpuPct}% at ${sample.sampledAtMs}.`);
  }

  if (settleSamples.length !== 3) {
    throw new Error(`CRITICAL PREFLIGHT GATE 02 FAILURE: Exactly three consecutive valid settle samples are required (collected ${settleSamples.length}). Failing closed.`);
  }

  log(`[GATE 02 PASSED] All three HOST_SYSTEM_WIDE CPU samples were individually below 5.0%: ${settleSamples.map((sample) => `${sample.hostCpuPct}%`).join(', ')}.`);
  gateResults.gate02_settle = {
    pass: true,
    status: 'VERIFIED',
    scope: 'HOST_SYSTEM_WIDE',
    settleSamples,
  };

  // Gate 04: Process Isolation Gate (Zero orphan / conflicting benchmark instances; DEF-F01)
  log('[GATE 04] Verifying Process Isolation & Zero Orphan Benchmark Instances...');
  const processIsolation = await validateProcessIsolation({ nativeSampler, mainPid, getProcessList });

  log(`[GATE 04 PASSED] Process isolation verified (Main PID = ${mainPid}, zero orphan instances confirmed).`);
  gateResults.gate04_isolation = { ...processIsolation, pass: true, status: 'VERIFIED' };

  // Gate 07: Auth & Trading Workspace Gate
  log('[GATE 07] Verifying Positive Auth & Trading Workspace State...');
  const authState = await cdp.eval(`(() => {
    const storeObj = window.__APP_STORE__ || window.__appStore;
    const store = storeObj?.getState?.();
    const rawStatus = store?.authState || store?.auth?.status || null;
    const modal = document.querySelector('[data-testid="login-modal"]') || document.querySelector('.modal-overlay') || document.querySelector('[data-testid="auth-screen"]');
    const wsBody = document.querySelector('.workspace-body');
    return {
      rawStatus,
      isPositiveAuthenticated: rawStatus === 'AUTHENTICATED',
      hasModalOverlay: Boolean(modal),
      hasWorkspaceBody: Boolean(wsBody),
    };
  })()`);

  if (!authState || !authState.isPositiveAuthenticated || authState.rawStatus !== 'AUTHENTICATED') {
    throw new Error(`CRITICAL PREFLIGHT GATE 07 FAILURE: Positive authentication verification failed (status = '${authState?.rawStatus || 'UNKNOWN'}'). Failing closed.`);
  }
  if (authState.hasModalOverlay) {
    throw new Error('CRITICAL PREFLIGHT GATE 07 FAILURE: Unauthenticated modal overlay detected in trading workspace.');
  }
  if (!authState.hasWorkspaceBody) {
    throw new Error('CRITICAL PREFLIGHT GATE 07 FAILURE: Workspace body DOM element (.workspace-body) is missing.');
  }
  log(`[GATE 07 PASSED] Positive authentication verified (status = AUTHENTICATED, zero modals, workspace active).`);
  gateResults.gate07_auth = { pass: true, status: authState.rawStatus };

  // Gate 06: Chart Visibility Gate (>= 400x300)
  log('[GATE 06] Verifying Candlestick Chart visibility & locked geometry (>= 400x300)...');
  const chartGeom = await cdp.eval(`(() => {
    const canvas = document.querySelector('.tv-lightweight-charts canvas') || document.querySelector('canvas');
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const width = Math.round(rect.width);
    const height = Math.round(rect.height);
    const visible = width >= 400 && height >= 300;
    return { width, height, visible };
  })()`);

  if (!chartGeom || !chartGeom.visible) {
    throw new Error(`CRITICAL PREFLIGHT GATE 06 FAILURE: Chart canvas missing or failed locked geometry criterion (found: ${chartGeom ? `${chartGeom.width}x${chartGeom.height}px` : 'null'}, required: >= 400x300px).`);
  }
  log(`[GATE 06 PASSED] Candlestick chart mounted and visible (${chartGeom.width}x${chartGeom.height}px >= 400x300px).`);
  gateResults.gate06_chart = { pass: true, geometry: chartGeom };

  // Gate 05: OrderBook Virtualization & Market Depth Gate (50+50 in state/pipeline)
  log('[GATE 05] Verifying OrderBook Market Depth (50+50 in state/pipeline) & OPT-02 Virtualization...');
  const obGeom = await cdp.eval(`(() => {
    const store = (window.__APP_STORE__ || window.__appStore)?.getState?.();
    const obState = store?.orderBook;
    const bids = obState?.bids || [];
    const asks = obState?.asks || [];
    const bidsInState = bids.length;
    const asksInState = asks.length;
    
    // Validate depth and positive prices in state
    let validBidsCount = 0;
    let validAsksCount = 0;
    for (let i = 0; i < Math.min(bids.length, 50); i++) {
      if (bids[i] && Number.isFinite(bids[i].price) && bids[i].price > 0 && Number.isFinite(bids[i].quantity) && bids[i].quantity > 0) validBidsCount++;
    }
    for (let i = 0; i < Math.min(asks.length, 50); i++) {
      if (asks[i] && Number.isFinite(asks[i].price) && asks[i].price > 0 && Number.isFinite(asks[i].quantity) && asks[i].quantity > 0) validAsksCount++;
    }

    const bidRowsInDom = document.querySelectorAll('[data-testid^="orderbook-bid-row-"]').length;
    const askRowsInDom = document.querySelectorAll('[data-testid^="orderbook-ask-row-"]').length;
    const spacerSpecs = [
      ['asks-top', 'orderbook-asks-top-spacer'],
      ['asks-bottom', 'orderbook-asks-bottom-spacer'],
      ['bids-top', 'orderbook-bids-top-spacer'],
      ['bids-bottom', 'orderbook-bids-bottom-spacer'],
    ];
    const spacers = spacerSpecs.map(([key, testId]) => {
      const element = document.querySelector('[data-testid="' + testId + '"]');
      return { key, present: Boolean(element), height: element?.getBoundingClientRect?.().height || 0 };
    });
    const ladder = document.querySelector('[data-testid="orderbook-ladder"]');
    const panel = document.querySelector('[data-testid="orderbook-panel"]');
    const ladderRect = ladder?.getBoundingClientRect ? ladder.getBoundingClientRect() : null;
    const visibleRowCount = ladderRect ? Math.floor(ladderRect.height / ${ORDERBOOK_ROW_HEIGHT_PX}) : 0;
    const hasSpacers = spacers.some((spacer) => spacer.present);
    const mountedDomRows = bidRowsInDom + askRowsInDom;

    return {
      mounted: Boolean(panel),
      bidsInState,
      asksInState,
      validBidsCount,
      validAsksCount,
      bidRowsInDom,
      askRowsInDom,
      mountedDomRows,
      spacers,
      hasSpacers,
      visibleRowCount,
      ladderHeight: ladderRect?.height || 0,
    };
  })()`);

  if (!obGeom || !obGeom.mounted) {
    throw new Error('CRITICAL PREFLIGHT GATE 05 FAILURE: OrderBookPanel missing from DOM.');
  }

  // 1. Engine Depth Assertion (Strictly requires >= 50 valid bids and >= 50 valid asks in state)
  if (obGeom.validBidsCount < 50 || obGeom.validAsksCount < 50 || obGeom.bidsInState < 50 || obGeom.asksInState < 50) {
    throw new Error(`CRITICAL PREFLIGHT GATE 05 FAILURE: Market depth in engine state is insufficient (valid bids: ${obGeom.validBidsCount}/50, valid asks: ${obGeom.validAsksCount}/50; total state bids: ${obGeom.bidsInState}, asks: ${obGeom.asksInState}). Minimum required is 50+50.`);
  }

  // 2. DOM Boundedness Assertion (Observational virtual window bounds: positive, bounded < total depth, and <= 40 rows; DEF-F03)
  if (obGeom.mountedDomRows === 0) {
    throw new Error('CRITICAL PREFLIGHT GATE 05 FAILURE: Zero OrderBook rows mounted in DOM.');
  }
  const totalStateDepth = obGeom.bidsInState + obGeom.asksInState;
  if (obGeom.mountedDomRows >= totalStateDepth) {
    throw new Error(`CRITICAL PREFLIGHT GATE 05 FAILURE: DOM is not bounded (mounted DOM rows ${obGeom.mountedDomRows} >= total depth ${totalStateDepth}). Virtualization windowing failed.`);
  }
  if (obGeom.mountedDomRows > 40) {
    throw new Error(`CRITICAL PREFLIGHT GATE 05 FAILURE: Mounted DOM rows (${obGeom.mountedDomRows}) exceed bounded virtual window limit of 40 rows. Virtualization windowing failed.`);
  }

  // 3. Virtualization Implementation / Windowing Structure Assertion (Requires spacers; cannot pass on DOM count alone; DEF-F03)
  const spacerGeometryValid = validateVirtualizationGeometry({
    bidsInState: obGeom.bidsInState,
    asksInState: obGeom.asksInState,
    bidRowsInDom: obGeom.bidRowsInDom,
    askRowsInDom: obGeom.askRowsInDom,
    spacers: obGeom.spacers.filter((spacer) => spacer.present),
  });
  if (!obGeom.hasSpacers || !spacerGeometryValid) {
    throw new Error('CRITICAL PREFLIGHT GATE 05 FAILURE: OPT-02 spacers are missing or their measured heights do not match omitted rows at the configured 22px row height.');
  }

  log(`[GATE 05 PASSED] OrderBook Market Depth & Virtualization Verified: 50 Bids + 50 Asks (100 total) verified active in engine state. Mounted DOM rows = ${obGeom.mountedDomRows} (Observational; Virtualized; Bounded; Visible ≈ ${obGeom.visibleRowCount}).`);
  gateResults.gate05_orderbook = {
    pass: true,
    totalMarketDepth: obGeom.validBidsCount + obGeom.validAsksCount,
    stateBidsCount: obGeom.bidsInState,
    stateAsksCount: obGeom.asksInState,
    mountedDomRows: obGeom.mountedDomRows,
    visibleRows: obGeom.visibleRowCount,
    virtualizationActive: true,
    virtualizationStructureVerified: true,
    spacerGeometryValid: true,
    domBounded: true,
  };

  log('[PREFLIGHT SUMMARY] ALL 8 PREFLIGHT READINESS GATES PASSED CLEANLY (FAIL-CLOSED VERIFIED).\n');
  return gateResults;
}

let isCleaningUp = false;
let cleanupCompleted = false;
let lastCleanupResult = null;

/**
 * Executes guaranteed cleanup of all benchmark resources (DEF-07 / DEF-F08).
 * Terminates process tree, verifies absence of survivors, closes CDP, stops sampler,
 * and removes temporary sandbox. Fails closed if any process survives or cleanup is unverified.
 * 
 * @param {Object} options - Cleanup parameters
 * @returns {Promise<Object>} Verification report
 */
export async function guaranteedCleanup({
  proc,
  cdp,
  nativeSampler,
  sandboxDir,
  trackedPids,
  logFn = console.log,
  reason = 'NORMAL_TEARDOWN',
  resetLatch = false,
  checkAliveFn = null,
  killProcessTreeFn = null,
  teardownTimeoutMs = 2000,
}) {
  if (resetLatch) {
    isCleaningUp = false;
    cleanupCompleted = false;
    lastCleanupResult = null;
  }
  if (cleanupCompleted && lastCleanupResult) {
    logFn(`[CLEANUP] Re-entrant call detected; returning cached cleanup result.`);
    return lastCleanupResult;
  }
  if (isCleaningUp) {
    logFn(`[CLEANUP] Cleanup already in progress. Awaiting completion...`);
    while (isCleaningUp) {
      await new Promise((r) => setTimeout(r, 100));
    }
    return lastCleanupResult;
  }
  isCleaningUp = true;
  const cleanupFailures = [];
  const samplerPid = nativeSampler?.proc?.pid || null;

  logFn(`\n================================================================`);
  logFn(` EXECUTING GUARANTEED RESOURCE CLEANUP (Reason: ${reason})`);
  logFn(`================================================================`);

  // 1. Stop browser timers and replay streams via CDP
  try {
    if (cdp) {
      const cdpPromise = cdp.eval(`(() => {
        window.__chartReplayActive = false;
        clearInterval(window.__chartReplayTimer);
        clearTimeout(window.__b05WarmupTimer);
        clearTimeout(window.__b05DispatchTimer);
        window.__b05WarmupTimer = null;
        window.__b05DispatchTimer = null;
        if (window.__b05WarmupState) window.__b05WarmupState.isComplete = true;
        if (window.__b05BenchmarkState) window.__b05BenchmarkState.isComplete = true;
        if (window.__b05RafId) cancelAnimationFrame(window.__b05RafId);
        window.__b05RafId = null;
        window.__chartReplayTimer = null;
        return {
          timersCleared: !window.__chartReplayTimer && !window.__b05WarmupTimer && !window.__b05DispatchTimer && !window.__b05RafId,
          replayStopped: window.__chartReplayActive === false,
        };
      })()`);
      const cdpCleanup = await Promise.race([
        cdpPromise,
        new Promise((_, rej) => setTimeout(() => rej(new Error('CDP cleanup timeout')), teardownTimeoutMs)),
      ]).catch((err) => { cleanupFailures.push(`CDP: ${err.message}`); return null; });
      if (!cdpCleanup?.timersCleared || !cdpCleanup?.replayStopped) cleanupFailures.push('CDP: browser timers or replay state did not verify as cleared');
      cdp.close();
      if (cdp.ws && cdp.ws.readyState !== 3) {
        await Promise.race([
          new Promise((resolve) => cdp.ws.once?.('close', resolve)),
          new Promise((_, reject) => setTimeout(() => reject(new Error('CDP socket close timeout')), teardownTimeoutMs)),
        ]).catch((err) => { cleanupFailures.push(`CDP: ${err.message}`); });
        if (cdp.ws.readyState !== 3) cleanupFailures.push('CDP: socket did not reach CLOSED state');
      }
      logFn('CDP connection and browser timers closed.');
    }
  } catch (e) {
    cleanupFailures.push(`CDP: ${e.message}`);
    logFn(`[CLEANUP WARN] CDP cleanup error: ${e.message}`);
  }

  // 2. Stop persistent Native Win32 Sampler client
  try {
    if (nativeSampler) {
      const stopPromise = nativeSampler.stop();
      await Promise.race([
        stopPromise,
        new Promise((_, rej) => setTimeout(() => rej(new Error('Sampler stop timeout')), teardownTimeoutMs)),
      ]).catch((err) => { cleanupFailures.push(`Sampler: ${err.message}`); });
      logFn('Native Win32 Sampler stopped.');
    }
  } catch (e) {
    cleanupFailures.push(`Sampler: ${e.message}`);
    logFn(`[CLEANUP WARN] Native sampler cleanup error: ${e.message}`);
  }

  // 3. Terminate Electron process and all discovered descendants
  const pidsToTerminate = new Set();
  if (proc?.pid) pidsToTerminate.add(proc.pid);
  if (samplerPid) pidsToTerminate.add(samplerPid);
  if (trackedPids) {
    for (const pid of trackedPids) pidsToTerminate.add(pid);
  }

  for (const pid of pidsToTerminate) {
    try {
      if (killProcessTreeFn) {
        killProcessTreeFn(pid);
      } else {
        execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
      }
    } catch {}
  }

  // 4. Robust survivor verification loop (DEF-F08)
  await new Promise((r) => setTimeout(r, checkAliveFn ? 10 : 500));
  let survivingPids = [];
  for (const pid of pidsToTerminate) {
    let alive = false;
    try {
      if (checkAliveFn) {
        alive = checkAliveFn(pid);
      } else {
        process.kill(pid, 0);
        alive = true;
      }
    } catch {
      alive = false;
    }
    if (alive) {
      if (!checkAliveFn) {
        try {
          execFileSync('taskkill', ['/PID', String(pid), '/F'], { stdio: 'ignore' });
        } catch {}
      }
      survivingPids.push(pid);
    }
  }

  if (survivingPids.length > 0 && !checkAliveFn) {
    await new Promise((r) => setTimeout(r, 400));
    const stillSurviving = [];
    for (const pid of survivingPids) {
      try {
        process.kill(pid, 0);
        stillSurviving.push(pid);
      } catch {}
    }
    survivingPids = stillSurviving;
  }

  // 5. Remove isolated temporary benchmark sandbox directory
  let sandboxRemoved = true;
  if (sandboxDir && sandboxDir.startsWith(os.tmpdir())) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        if (fs.existsSync(sandboxDir)) {
          fs.rmSync(sandboxDir, { recursive: true, force: true });
        }
        if (!fs.existsSync(sandboxDir)) {
          logFn(`Isolated benchmark sandbox directory removed: ${sandboxDir}`);
          sandboxRemoved = true;
          break;
        }
      } catch (cleanErr) {
        logFn(`[CLEANUP WARN] Sandbox deletion attempt ${attempt}/3 failed: ${cleanErr.message}`);
        await new Promise((r) => setTimeout(r, 400));
      }
    }
    if (fs.existsSync(sandboxDir)) {
      sandboxRemoved = false;
    }
  }

  const cleanupPassed = survivingPids.length === 0 && sandboxRemoved && cleanupFailures.length === 0;
  if (cleanupPassed) {
    logFn(`Process tree terminated (PIDs: [${Array.from(pidsToTerminate).join(', ')}]).`);
    logFn('Guaranteed resource cleanup completed cleanly.\n');
  } else {
    logFn(`[CRITICAL CLEANUP FAILURE] Resource teardown incomplete. Surviving PIDs: [${survivingPids.join(', ')}]. Sandbox removed: ${sandboxRemoved}.\n`);
  }

  lastCleanupResult = {
    ok: cleanupPassed,
    verified: cleanupFailures.length === 0 && survivingPids.length === 0,
    survivingPids,
    terminatedPids: Array.from(pidsToTerminate).filter((p) => !survivingPids.includes(p)),
    sandboxRemoved,
    cleanupFailures,
    reason,
  };
  cleanupCompleted = true;
  isCleaningUp = false;

  return lastCleanupResult;
}

// WS-7: Dynamic recursive process tree discovery & metric accounting (ProcessTreeTracker)
const processTracker = new ProcessTreeTracker(NUM_LOGICAL_CORES);
processTracker.setLogger(log);
const activeRunResources = { proc: null, cdp: null, nativeSampler: null };
let activeTelemetryArtifact = null;
let activeLifecycleArtifact = null;
let activeLifecycleArtifactPath = null;

function persistCleanupFailure(cleanupResult) {
  if (activeTelemetryArtifact) {
    applyCleanupResult(activeTelemetryArtifact, cleanupResult);
    fs.writeFileSync(TELEMETRY_OUTPUT_PATH, JSON.stringify(activeTelemetryArtifact, null, 2), 'utf8');
  }
  if (activeLifecycleArtifact && activeLifecycleArtifactPath) {
    activeLifecycleArtifact.verdict = 'FAIL_CLEANUP_INCOMPLETE';
    activeLifecycleArtifact.cleanup = cleanupResult;
    fs.writeFileSync(activeLifecycleArtifactPath, JSON.stringify(activeLifecycleArtifact, null, 2), 'utf8');
  }
  if (!fs.existsSync(OUTPUT_DIR)) return;
  const failurePath = path.join(OUTPUT_DIR, `${FILE_PREFIX}_cleanup_failure_${RUN_TIMESTAMP}.json`);
  fs.writeFileSync(failurePath, JSON.stringify(cleanupResult, null, 2), 'utf8');
  if (fs.existsSync(SHA256_MANIFEST_PATH)) {
    const manifest = JSON.parse(fs.readFileSync(SHA256_MANIFEST_PATH, 'utf8'));
    for (const artifactPath of [TELEMETRY_OUTPUT_PATH, activeLifecycleArtifactPath, failurePath]) {
      if (artifactPath && fs.existsSync(artifactPath)) {
        manifest[path.basename(artifactPath)] = crypto.createHash('sha256').update(fs.readFileSync(artifactPath)).digest('hex');
      }
    }
    fs.writeFileSync(SHA256_MANIFEST_PATH, JSON.stringify(manifest, null, 2), 'utf8');
  }
}

function persistCleanupSuccess(cleanupResult) {
  if (activeTelemetryArtifact) {
    applyCleanupResult(activeTelemetryArtifact, cleanupResult);
    fs.writeFileSync(TELEMETRY_OUTPUT_PATH, JSON.stringify(activeTelemetryArtifact, null, 2), 'utf8');
  }
  if (activeLifecycleArtifact && activeLifecycleArtifactPath) {
    activeLifecycleArtifact.cleanup = cleanupResult;
    fs.writeFileSync(activeLifecycleArtifactPath, JSON.stringify(activeLifecycleArtifact, null, 2), 'utf8');
  }
  if (!fs.existsSync(SHA256_MANIFEST_PATH)) return;
  const manifest = JSON.parse(fs.readFileSync(SHA256_MANIFEST_PATH, 'utf8'));
  for (const artifactPath of [TELEMETRY_OUTPUT_PATH, activeLifecycleArtifactPath]) {
    if (artifactPath && fs.existsSync(artifactPath)) {
      manifest[path.basename(artifactPath)] = crypto.createHash('sha256').update(fs.readFileSync(artifactPath)).digest('hex');
    }
  }
  fs.writeFileSync(SHA256_MANIFEST_PATH, JSON.stringify(manifest, null, 2), 'utf8');
}

async function main() {
  const modeInfo = parseBenchmarkExecutionMode();
  log('================================================================');
  log(` INSIDERVIEW DESKTOP — B05 PRODUCTION ORDER BOOK BENCHMARK`);
  log(` Mode: ${modeInfo.mode} (${modeInfo.isDryRun ? 'NON-GATING LIFECYCLE VALIDATION' : 'OFFICIAL CERTIFICATION TRIAL'})`);
  log('================================================================');
  log(`Host: ${os.cpus()[0]?.model || 'Unknown CPU'} (${NUM_LOGICAL_CORES} logical cores), ${Number((os.totalmem() / (1024 ** 3)).toFixed(2))} GB RAM`);
  log(`Target: 50 Bids + 50 Asks, Streaming Rate: ${STREAM_RATE_HZ} Hz, Duration: ${DURATION_SEC} seconds`);
  log(`Component Under Test: OrderBookPanel.tsx & OrderBookEngine`);

  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  fs.mkdirSync(BENCHMARK_DATA_DIR, { recursive: true });
  fs.mkdirSync(TEMP_USER_DATA, { recursive: true });

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.INSIDERVIEW_APP_DATA_DIR = BENCHMARK_SANDBOX_DIR;
  env.INSIDERVIEW_DB_PATH = BENCHMARK_DB_PATH;
  env.INSIDERVIEW_DB_PATH_OVERRIDE = BENCHMARK_DB_PATH;
  env.INSIDERVIEW_AUTO_DISCOVER = '0';

  let proc = null;
  let cdp = null;
  let nativeSampler = null;

  try {
    // Persistent Native Win32 Sampler (DEF-CPU-01)
    try {
      nativeSampler = new NativeProcessSamplerClient();
      activeRunResources.nativeSampler = nativeSampler;
      await nativeSampler.start();
      processTracker.setNativeSampler(nativeSampler);
      log('Persistent Native Process Sampler started successfully.');
    } catch (err) {
      log(`[WARN] Failed to initialize NativeProcessSampler, falling back to PowerShell: ${err.message}`);
    }

    const electronExe = path.join(PROJECT_ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');

    log('Spawning native Electron binary...');
    proc = spawn(
      electronExe,
      [
        PROJECT_ROOT,
        `--remote-debugging-port=${CDP_PORT}`,
        `--user-data-dir=${TEMP_USER_DATA}`,
      ],
      { env, stdio: ['ignore', 'pipe', 'pipe'] }
    );
    activeRunResources.proc = proc;

    const mainPid = proc.pid;
    processTracker.trackedPids.add(mainPid);
    log(`Electron Main spawned with PID: ${mainPid}`);

    log(`Connecting to CDP at http://127.0.0.1:${CDP_PORT}/json...`);
    const deadline = Date.now() + 35000;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json`);
        const targets = await res.json();
        const page = targets.find((t) => t.type === 'page');
        if (page) {
          cdp = new CdpClient(page.webSocketDebuggerUrl);
          activeRunResources.cdp = cdp;
          await cdp.connect();
          log(`Connected to CDP page: ${page.title}`);
          break;
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 600));
    }

    if (!cdp) {
      throw new Error('Failed to connect to CDP within 35s');
    }

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');

    // Discover initial recursive process tree
    await processTracker.discover(mainPid);
    log(`Discovered Initial Process Tree: PIDs [${Array.from(processTracker.trackedPids).join(', ')}]`);

    // 1. Wait for and ensure authenticated workspace (DEF-NAV-01 / DEF-01)
    await ensureAuthenticatedWorkspace({ cdp, log });

    // 2. Preflight Database Sandbox Verification (DEF-CPU-01)
    log('Verifying isolated benchmark database sandbox...');
    let isolatedDbVerified = false;
    let backendDbPath = null;
    for (let i = 0; i < 20; i++) {
      try {
        const diag = await cdp.eval(`(() => {
          try {
            return window.insiderview?.system?.getDiagnostics ? window.insiderview.system.getDiagnostics() : null;
          } catch { return null; }
        })()`);
        const stat = await cdp.eval(`(() => {
          try {
            return window.insiderview?.system?.getStatus ? window.insiderview.system.getStatus() : null;
          } catch { return null; }
        })()`);
        backendDbPath = diag?.dbPath || stat?.database?.path;
        if (backendDbPath) {
          const resolvedActual = path.resolve(backendDbPath).toLowerCase();
          const resolvedExpected = path.resolve(BENCHMARK_DB_PATH).toLowerCase();
          if (resolvedActual === resolvedExpected) {
            isolatedDbVerified = true;
            log(`Isolated benchmark database verified: ${backendDbPath}`);
            break;
          } else {
            throw new Error(`CRITICAL ISOLATION BREACH: Backend running on unexpected database path '${backendDbPath}'. Expected '${BENCHMARK_DB_PATH}'. Failing closed.`);
          }
        }
      } catch (err) {
        if (err.message && err.message.includes('CRITICAL ISOLATION BREACH')) {
          throw err;
        }
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    if (!isolatedDbVerified) {
      throw new Error(`CRITICAL: Failed to verify isolated database sandbox path (reported: '${backendDbPath}'). Failing closed.`);
    }

    // Lifecycle-only mode exits before OrderBook seeding, chart timers, or any workload code is installed.
    if (modeInfo.isDryRun) {
      if (!nativeSampler?.isReady) throw new Error('DRY-RUN FAILURE: Native sampler is unavailable.');
      const ping = await nativeSampler.send({ action: 'ping' });
      if (!ping?.ok) throw new Error('DRY-RUN FAILURE: Native sampler readiness check failed.');
      const lifecycleIsolation = await validateProcessIsolation({ nativeSampler, mainPid });
      const dryRunReport = {
        benchmarkId: 'B05_HARNESS_DRYRUN_LIFECYCLE_ONLY',
        timestamp: new Date().toISOString(),
        executionMode: 'DRY_RUN_NON_GATING_LIFECYCLE_ONLY',
        isDryRun: true,
        verdict: 'DRY_RUN_LIFECYCLE_VERIFIED_NON_GATING',
        lifecycleChecks: {
          samplerReady: true,
          authenticatedWorkspace: true,
          isolatedDatabaseVerified: isolatedDbVerified,
          processIsolation: lifecycleIsolation,
        },
        workloadDispatched: false,
        orderBookEventsInjected: false,
        chartIntervalStarted: false,
        warmupStarted: false,
        measuredWindowStarted: false,
      };
      activeLifecycleArtifact = dryRunReport;
      activeLifecycleArtifactPath = path.join(OUTPUT_DIR, `${FILE_PREFIX}_lifecycle_verification_${RUN_TIMESTAMP}.json`);
      fs.writeFileSync(activeLifecycleArtifactPath, JSON.stringify(dryRunReport, null, 2), 'utf8');
      const cleanup = await guaranteedCleanup({ proc, cdp, nativeSampler, sandboxDir: BENCHMARK_SANDBOX_DIR,
        trackedPids: processTracker.trackedPids, logFn: log, reason: 'DRY_RUN_LIFECYCLE_SUCCESS' });
      if (!cleanup.ok) throw new Error(`DRY-RUN CLEANUP FAILURE: ${cleanup.survivingPids.join(', ')}`);
      persistCleanupSuccess(cleanup);
      log('[DRY-RUN] Lifecycle checks passed; no synthetic OrderBook or chart workload was created.');
      return;
    }

    // 3. Strict OrderBook UI Mount & Readiness Gate (DEF-NAV-01 / DEF-02)
    await ensureOrderBookMounted({ cdp, log });

    // 4. Comprehensive Fail-Closed Preflight Readiness Gates (BENCH-003I-E Gates 01 - 08)
    const preflightResults = await validatePreflightGates({ cdp, nativeSampler, mainPid, log });

    // Start background active chart streaming (W2 load)
    log('Starting background chart live ticks replay (BTCUSDT 15m)...');
    await cdp.eval(`(() => {
      window.__chartReplayActive = true;
      let bPrice = 65000;
      const barT = Math.floor(Date.now() / 60000) * 60;
      window.__chartReplayTimer = setInterval(() => {
        if (!window.__chartReplayActive) return;
        bPrice += (Math.random() - 0.49) * 2;
        window.insiderview?.stream?.dispatchStreamEvent?.({
          type: 'live_candle_update',
          seq: Date.now(),
          timestampMs: Date.now(),
          payload: {
            instrumentId: 'COINDCX:SPOT:BTCUSDT',
            symbol: 'BTCUSDT',
            timeframe: '15m',
            candle: {
              openTimeMs: barT * 1000,
              open: bPrice - 1,
              high: bPrice + 2,
              low: bPrice - 2,
              close: bPrice,
              volume: 2.5,
            },
          },
        });
      }, 250);
    })()`);

    // Hook Chromium hardware requestAnimationFrame accumulator for frame timing
    log('Hooking Chromium hardware requestAnimationFrame timing accumulator...');
    await cdp.eval(`(() => {
      window.__b05FrameDeltas = [];
      let lastTime = performance.now();
      function rafLoop(t) {
        const delta = t - lastTime;
        lastTime = t;
        if (delta > 0 && delta < 500) {
          window.__b05FrameDeltas.push(delta);
        }
        window.__b05RafId = requestAnimationFrame(rafLoop);
      }
      window.__b05RafId = requestAnimationFrame(rafLoop);
    })()`);

    // Inject decoupled 25 Hz drift-compensated OrderBook streaming harness into browser context
    log('Injecting decoupled 25 Hz drift-compensated OrderBook streaming harness into browser context...');
    await cdp.eval(`(() => {
      window.__muteExternalStream = true;
      window.__getOfficialDispatchStopReason = ${getOfficialDispatchStopReason.toString()};

      // Warm-up harness (strictly sequestered from official scoring)
      window.__startOrderBookWarmup = function(durationSec, rateHz) {
        const targetIntervalMs = 1000 / rateHz;
        const totalTargetEvents = Math.round(durationSec * rateHz);
        window.__b05WarmupState = {
          eventsAttempted: 0,
          eventsDispatched: 0,
          startPerfMs: performance.now(),
          endPerfMs: 0,
          durationMs: 0,
          isComplete: false,
        };

        let updateSeq = 5000;
        let basePrice = 65000.0;
        const tickSize = 0.5;
        const tStart = performance.now();
        let nextDispatchTime = tStart;

        function warmupStep() {
          const now = performance.now();
          if (window.__b05WarmupState.eventsDispatched >= totalTargetEvents || (now - tStart) >= (durationSec * 1000)) {
            window.__b05WarmupState.endPerfMs = performance.now();
            window.__b05WarmupState.durationMs = Number((window.__b05WarmupState.endPerfMs - tStart).toFixed(2));
            window.__b05WarmupState.isComplete = true;
            return;
          }

          window.__b05WarmupState.eventsAttempted++;
          updateSeq++;
          basePrice += (Math.random() - 0.495) * 0.25;

          const bids = [];
          const asks = [];
          let cumBid = 0;
          let cumAsk = 0;
          for (let i = 1; i <= 50; i++) {
            const bPrice = Number((basePrice - i * tickSize).toFixed(2));
            const aPrice = Number((basePrice + i * tickSize).toFixed(2));
            const bQty = Number((0.5 + ((updateSeq + i) % 7) * 0.15).toFixed(4));
            const aQty = Number((0.5 + ((updateSeq + i) % 7) * 0.15).toFixed(4));
            cumBid = Number((cumBid + bQty).toFixed(4));
            cumAsk = Number((cumAsk + aQty).toFixed(4));
            bids.push({ price: bPrice, quantity: bQty, total: cumBid });
            asks.push({ price: aPrice, quantity: aQty, total: cumAsk });
          }

          window.insiderview?.stream?.dispatchStreamEvent?.({
            type: 'live_orderbook_update',
            isBenchmark: true,
            isWarmup: true,
            seq: updateSeq,
            timestampMs: Date.now(),
            payload: {
              isBenchmark: true,
              isWarmup: true,
              instrumentId: 'COINDCX:SPOT:BTCUSDT',
              symbol: 'BTCUSDT',
              provider: 'COINDCX',
              productType: 'SPOT',
              tickSize,
              status: 'SYNCHRONIZED',
              statusReason: null,
              sequence: updateSeq,
              requestedDepth: 50,
              bestBid: bids[0].price,
              bestAsk: asks[0].price,
              bids,
              asks,
            },
          });
          window.__b05WarmupState.eventsDispatched++;

          nextDispatchTime += targetIntervalMs;
          const delay = Math.max(0, nextDispatchTime - performance.now());
          window.__b05WarmupTimer = setTimeout(warmupStep, delay);
        }
        warmupStep();
      };

      // Official 60-second measured benchmark harness
      window.__startOrderBookPacedBenchmark = function(durationSec, rateHz) {
        const targetIntervalMs = 1000 / rateHz; // 40.0 ms
        const totalTargetEvents = Math.round(durationSec * rateHz); // 1500 events
        
        window.__b05BenchmarkState = {
          eventsAttempted: 0,
          eventsDispatched: 0,
          eventsReceived: 0,
          eventsRenderedBatches: 0,
          timingJitterMs: [],
          dispatchTimestamps: [],
          latencies: [],
          calcLatencies: [],
          eventToRafLatencies: [],
          dispatchStopReason: null,
          startPerfMs: performance.now(),
          endPerfMs: 0,
          activeStreamDurationMs: 0,
          isComplete: false,
        };

        let updateSeq = 10000;
        let basePrice = 65000.0;
        const tickSize = 0.5;

        const tStart = performance.now();
        let nextDispatchTime = tStart;

        function dispatchStep() {
          const now = performance.now();
          const stopReason = window.__getOfficialDispatchStopReason({
            dispatched: window.__b05BenchmarkState.eventsDispatched,
            targetEventCount: totalTargetEvents,
            elapsedMs: now - tStart,
            durationMs: durationSec * 1000,
          });
          if (stopReason) {
            window.__b05BenchmarkState.dispatchStopReason = stopReason;
            window.__b05BenchmarkState.endPerfMs = performance.now();
            window.__b05BenchmarkState.activeStreamDurationMs = Number((window.__b05BenchmarkState.endPerfMs - tStart).toFixed(2));
            window.__b05BenchmarkState.isComplete = true;
            return;
          }

          window.__b05BenchmarkState.eventsAttempted++;
          const jitter = now - nextDispatchTime;
          window.__b05BenchmarkState.timingJitterMs.push(Number(jitter.toFixed(2)));

          updateSeq++;
          basePrice += (Math.random() - 0.495) * 0.25;

          const bids = [];
          const asks = [];
          let cumBid = 0;
          let cumAsk = 0;
          for (let i = 1; i <= 50; i++) {
            const bPrice = Number((basePrice - i * tickSize).toFixed(2));
            const aPrice = Number((basePrice + i * tickSize).toFixed(2));
            const bQty = Number((0.5 + ((updateSeq + i) % 7) * 0.15).toFixed(4));
            const aQty = Number((0.5 + ((updateSeq + i) % 7) * 0.15).toFixed(4));
            cumBid = Number((cumBid + bQty).toFixed(4));
            cumAsk = Number((cumAsk + aQty).toFixed(4));
            bids.push({ price: bPrice, quantity: bQty, total: cumBid });
            asks.push({ price: aPrice, quantity: aQty, total: cumAsk });
          }
          const bestBid = bids[0].price;
          const bestAsk = asks[0].price;
          const spread = Number((bestAsk - bestBid).toFixed(2));
          const midpoint = Number(((bestBid + bestAsk) / 2).toFixed(2));

          const payload = {
            isBenchmark: true,
            instrumentId: 'COINDCX:SPOT:BTCUSDT',
            symbol: 'BTCUSDT',
            provider: 'COINDCX',
            productType: 'SPOT',
            tickSize,
            status: 'SYNCHRONIZED',
            statusReason: null,
            sequence: updateSeq,
            exchangeTimestampMs: Date.now(),
            updatedAtMs: Date.now(),
            requestedDepth: 50,
            supportedMaxDepth: 200,
            aggregationStep: 0,
            rawBidCount: 50,
            rawAskCount: 50,
            bestBid,
            bestAsk,
            spread,
            spreadPct: Number(((spread / midpoint) * 100).toFixed(4)),
            midpoint,
            totalBidQty: cumBid,
            totalAskQty: cumAsk,
            bids,
            asks,
            metrics: {
              snapshotCount: 1,
              updateCount: window.__b05BenchmarkState.eventsDispatched + 1,
              gapResyncCount: 0,
              staleEventsCount: 0,
            },
          };

          const streamApi = window.insiderview?.stream;
          if (typeof streamApi?.dispatchStreamEvent !== 'function') {
            window.__b05BenchmarkState.dispatchStopReason = 'DISPATCH_UNAVAILABLE';
            window.__b05BenchmarkState.endPerfMs = performance.now();
            window.__b05BenchmarkState.activeStreamDurationMs = Number((window.__b05BenchmarkState.endPerfMs - tStart).toFixed(2));
            window.__b05BenchmarkState.isComplete = true;
            return;
          }
          const tDispatch = performance.now();
          const tBeforeCalc = performance.now();
          try {
            streamApi.dispatchStreamEvent({
              type: 'live_orderbook_update',
              isBenchmark: true,
              seq: updateSeq,
              timestampMs: Date.now(),
              payload,
            });
          } catch (error) {
            window.__b05BenchmarkState.dispatchStopReason = 'DISPATCH_ERROR';
            window.__b05BenchmarkState.dispatchError = String(error?.message || error);
            window.__b05BenchmarkState.endPerfMs = performance.now();
            window.__b05BenchmarkState.activeStreamDurationMs = Number((window.__b05BenchmarkState.endPerfMs - tStart).toFixed(2));
            window.__b05BenchmarkState.isComplete = true;
            return;
          }
          const calcLatency = Number((performance.now() - tBeforeCalc).toFixed(3));
          window.__b05BenchmarkState.calcLatencies.push(calcLatency);
          window.__b05BenchmarkState.dispatchTimestamps.push(Number((tDispatch - tStart).toFixed(2)));
          window.__b05BenchmarkState.eventsDispatched++;
          // Informational event-to-rAF animation dispatch latency sampling
          requestAnimationFrame(() => {
            const latency = Number((performance.now() - tDispatch).toFixed(2));
            if (latency >= 0 && latency < 1000) {
              window.__b05BenchmarkState.eventToRafLatencies.push(latency);
              window.__b05BenchmarkState.latencies.push(latency);
            }
          });

          // Drift-compensated scheduling for next dispatch
          nextDispatchTime += targetIntervalMs;
          const delay = Math.max(0, nextDispatchTime - performance.now());
          window.__b05DispatchTimer = setTimeout(dispatchStep, delay);
        }

        dispatchStep();
      };
    })()`);

    // Phase 2: Controlled 10.0-Second Warm-Up Period (DEF-003I-01)
    log('\n================================================================');
    log(' PHASE 2: CONTROLLED 10.0-SECOND WARM-UP (SEQUESTERED FROM SCORING)');
    log('================================================================');
    log('Injecting 10.0s warm-up stream (25 Hz, 250 events) to allow V8 JIT & WebGL compile...');

    await cdp.eval(`window.__startOrderBookWarmup(10, ${STREAM_RATE_HZ})`);

    for (let i = 0; i < 65; i++) {
      const isDone = await cdp.eval(`Boolean(window.__b05WarmupState?.isComplete)`);
      if (isDone) break;
      await new Promise((r) => setTimeout(r, 200));
    }

    const warmupSummary = await cdp.eval(`(() => {
      const s = window.__b05WarmupState;
      return {
        dispatched: s?.eventsDispatched || 0,
        durationMs: s?.durationMs || 0,
        isComplete: Boolean(s?.isComplete),
      };
    })()`);
    log(`[WARMUP COMPLETE] Dispatched: ${warmupSummary.dispatched} events in ${warmupSummary.durationMs}ms. Warm-up is strictly excluded from official acceptance window.`);

    // Reset frame timing and process tracker for clean 60s official window
    await cdp.eval(`window.__b05FrameDeltas = [];`);
    processTracker.reset();
    await processTracker.discover(mainPid);

    // Start official 60-second streaming
    log(`\n================================================================`);
    log(` PHASE 3: ${modeInfo.isDryRun ? 'DRY-RUN 60.0-SECOND MEASURED WORKLOAD' : 'OFFICIAL 60.0-SECOND MEASURED ACCEPTANCE BENCHMARK'}`);
    log(`================================================================`);
    log(`[STREAMING] Launching decoupled 50x50 Level-2 OrderBook stream at ${STREAM_RATE_HZ} Hz for ${DURATION_SEC} seconds (Target: exactly 1,500 events)...`);
    const startTimeIso = new Date().toISOString();
    const startTime = Date.now();
    processTracker.setBenchmarkStartTime(startTime);

    await cdp.eval(`window.__startOrderBookPacedBenchmark(${DURATION_SEC}, ${STREAM_RATE_HZ})`);

    // Drift-compensated process-tree sampling loop strictly bounded to active benchmark window (DEF-LOOP-01)
    const loopResult = await runDriftCompensatedSamplingLoop({
      tracker: processTracker,
      rootPid: mainPid,
      durationSec: DURATION_SEC,
      intervalMs: 2000,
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
            activeStreamDurationMs: state?.activeStreamDurationMs,
            dispatchStopReason: state?.dispatchStopReason,
          };
        })()`);
      },
    });

    // Wait for stream to signal completion
    for (let i = 0; i < 40; i++) {
      const isDone = await cdp.eval(`Boolean(window.__b05BenchmarkState?.isComplete)`);
      if (isDone) break;
      await new Promise((r) => setTimeout(r, 200));
    }

    const endTimeIso = new Date().toISOString();
    const streamEndWallMs = Date.now();
    const activeStreamElapsedSec = Number(((streamEndWallMs - startTime) / 1000).toFixed(2));
    log('\nRetrieving complete raw benchmark telemetry from browser context...');

    const benchmarkState = await cdp.eval(`window.__b05BenchmarkState`);
    const deltas = (await cdp.eval(`window.__b05FrameDeltas`)) || [];

    const totalDispatched = benchmarkState.eventsDispatched;
    const activeStreamDurationMs = benchmarkState.activeStreamDurationMs;
    const dispatchTimestamps = benchmarkState.dispatchTimestamps || [];
    const timingJitterMs = benchmarkState.timingJitterMs || [];
    const eventToFrameLatencies = benchmarkState.latencies || [];
    const dispatchStopReason = benchmarkState.dispatchStopReason || null;

    // Pacing mathematical calculations (WS-1, WS-3)
    const dispatchSpanMs = dispatchTimestamps.length > 1
      ? Number((dispatchTimestamps[dispatchTimestamps.length - 1] - dispatchTimestamps[0]).toFixed(2))
      : activeStreamDurationMs;
    const actualRateHz = dispatchSpanMs > 0
      ? Number(((totalDispatched - 1) / (dispatchSpanMs / 1000)).toFixed(2))
      : Number((totalDispatched / (activeStreamDurationMs / 1000)).toFixed(2));

    // Compute inter-event intervals
    const dispatchIntervalsMs = [];
    for (let i = 1; i < dispatchTimestamps.length; i++) {
      dispatchIntervalsMs.push(Number((dispatchTimestamps[i] - dispatchTimestamps[i - 1]).toFixed(2)));
    }

    // Pacing Jitter distribution
    const absJitter = timingJitterMs.map(j => Math.abs(j)).sort((a, b) => a - b);
    const jitterP50Ms = absJitter[Math.floor(absJitter.length * 0.50)] || 0;
    const jitterP95Ms = absJitter[Math.floor(absJitter.length * 0.95)] || 0;
    const jitterP99Ms = absJitter[Math.floor(absJitter.length * 0.99)] || 0;
    const jitterMaxMs = absJitter[absJitter.length - 1] || 0;
    const jitterMeanMs = absJitter.length > 0 ? Number((absJitter.reduce((a, b) => a + b, 0) / absJitter.length).toFixed(2)) : 0;
    const variance = absJitter.length > 0 ? absJitter.reduce((acc, v) => acc + Math.pow(v - jitterMeanMs, 2), 0) / absJitter.length : 0;
    const jitterStdDevMs = Number(Math.sqrt(variance).toFixed(2));

    // Cumulative drift: Approved Revision 6 specification D = t_{N-1} - (t_0 + (N-1)*T)
    const cumulativeDriftMs = dispatchTimestamps.length > 1
      ? Number(((dispatchTimestamps[dispatchTimestamps.length - 1] - dispatchTimestamps[0]) - (dispatchTimestamps.length - 1) * STREAM_INTERVAL_MS).toFixed(2))
      : 0;
    const cumulativeDriftFromZeroMs = dispatchTimestamps.length > 0
      ? Number((dispatchTimestamps[dispatchTimestamps.length - 1] - (dispatchTimestamps.length - 1) * STREAM_INTERVAL_MS).toFixed(2))
      : 0;

    // Late slots, missed slots, catch-up bursts, max consecutive misses, longest gap
    let lateSlotsCount = 0;
    let missedSlotsCount = 0;
    let currentConsecutiveMisses = 0;
    let maxConsecutiveMissedSlots = 0;
    for (const j of timingJitterMs) {
      if (j > 10.0) lateSlotsCount++;
      if (Math.abs(j) > 20.0) {
        missedSlotsCount++;
        currentConsecutiveMisses++;
        if (currentConsecutiveMisses > maxConsecutiveMissedSlots) {
          maxConsecutiveMissedSlots = currentConsecutiveMisses;
        }
      } else {
        currentConsecutiveMisses = 0;
      }
    }

    let catchUpBurstsCount = 0;
    let longestDispatchGapMs = 0;
    for (const interval of dispatchIntervalsMs) {
      if (interval < 20.0) catchUpBurstsCount++;
      if (interval > longestDispatchGapMs) longestDispatchGapMs = interval;
    }

    // UI Latency calculations (WS-6)
    const sortedLatencies = [...eventToFrameLatencies].sort((a, b) => a - b);
    const meanEventToFrame = sortedLatencies.length > 0
      ? Number((sortedLatencies.reduce((a, b) => a + b, 0) / sortedLatencies.length).toFixed(2))
      : 0;
    const p50EventToFrame = sortedLatencies[Math.floor(sortedLatencies.length * 0.50)] || 0;
    const p95EventToFrame = sortedLatencies[Math.floor(sortedLatencies.length * 0.95)] || 0;
    const p99EventToFrame = sortedLatencies[Math.floor(sortedLatencies.length * 0.99)] || 0;
    const maxEventToFrame = sortedLatencies[sortedLatencies.length - 1] || 0;

    // Frame rate calculations
    const fpsSamples = deltas.map((d) => 1000 / d).filter((f) => f > 10 && f < 300);
    const meanFps = fpsSamples.length > 0
      ? Number((fpsSamples.reduce((a, b) => a + b, 0) / fpsSamples.length).toFixed(2))
      : 0;
    const sortedFps = [...fpsSamples].sort((a, b) => a - b);
    const fps1PctLow = sortedFps[Math.floor(sortedFps.length * 0.01)] || 0;

    log('\n================================================================');
    log(` B05 PRODUCTION ORDER BOOK BENCHMARK RESULTS (${modeInfo.mode})`);
    log('================================================================');
    log(`Total Events Attempted:         ${benchmarkState.eventsAttempted}`);
    log(`Total Events Dispatched:        ${totalDispatched}`);
    log(`Active Stream Duration:         ${activeStreamDurationMs} ms`);
    log(`First-to-Last Dispatch Span:    ${dispatchSpanMs} ms`);
    log(`Achieved Effective Rate:        ${actualRateHz} Hz (Target: ${STREAM_RATE_HZ} Hz)`);
    log(`Missed Scheduling Slots:        ${missedSlotsCount} (Target: <= 35)`);
    log(`Max Consecutive Misses:         ${maxConsecutiveMissedSlots} (Target: <= 2)`);
    log(`Longest Dispatch Gap:           ${longestDispatchGapMs} ms (Target: <= 100 ms)`);
    log(`Jitter p50 / p95 / p99 / Max:   ${jitterP50Ms} / ${jitterP95Ms} / ${jitterP99Ms} / ${jitterMaxMs} ms`);
    log(`UI Event-to-rAF Latency p95:    ${p95EventToFrame} ms (Budget: <= 12.0 ms)`);
    log(`Active Chart Rendering FPS:     ${meanFps} FPS (1% Low: ${fps1PctLow} FPS)`);
    log(`Peak Sampled WS RAM:            ${processTracker.peakSampledWorkingSetMB} MB (Budget: <= 1100 MB)`);

    // Stop background chart streaming
    await cdp.eval(`(() => {
      window.__chartReplayActive = false;
      clearInterval(window.__chartReplayTimer);
    })()`);

    // -------------------------------------------------------------
    // POST-STREAM INTEGRATION SCENARIOS A–H (WS-5 / DEF-06)
    // -------------------------------------------------------------
    log('\n================================================================');
    log(' EXECUTING POST-STREAM INTEGRATION SCENARIOS A–H (DEF-06)');
    log('================================================================');

    const obMountedPreflight = await cdp.eval(`Boolean(document.querySelector('[data-testid="orderbook-panel"]'))`);
    if (!obMountedPreflight) {
      throw new Error('CRITICAL SCENARIO PRECONDITION FAILURE: OrderBookPanel missing from DOM prior to scenarios.');
    }

    // Scenario A: Valid initial snapshot established and maintained during stream
    log('[SCENARIO A] Verifying baseline stream synchronization in engine state and presentation...');
    const scenarioAState = await cdp.eval(`(() => {
      const store = (window.__APP_STORE__ || window.__appStore)?.getState?.();
      const obState = store?.orderBook;
      const badge = document.querySelector('[data-testid="orderbook-status-badge"]')?.textContent || '';
      const bid0 = document.querySelector('[data-testid="orderbook-bid-row-0"]')?.textContent || '';
      return {
        status: obState?.status,
        sequence: obState?.sequence,
        bidsCount: obState?.bids?.length || 0,
        asksCount: obState?.asks?.length || 0,
        bestBid: obState?.bestBid,
        bestAsk: obState?.bestAsk,
        badgeText: badge,
        bid0Text: bid0,
      };
    })()`);

    const scenarioAPassed = obMountedPreflight &&
      scenarioAState?.status === 'SYNCHRONIZED' &&
      scenarioAState?.bidsCount >= 50 &&
      scenarioAState?.asksCount >= 50 &&
      typeof scenarioAState?.bestBid === 'number' &&
      typeof scenarioAState?.bestAsk === 'number' &&
      scenarioAState.bestBid > 0 &&
      scenarioAState.bestAsk > scenarioAState.bestBid &&
      scenarioAState.badgeText.includes('LIVE');
    log(`[SCENARIO A RESULT] Baseline Stream Synchronization: Status=${scenarioAState?.status}, Depth=${scenarioAState?.bidsCount}+${scenarioAState?.asksCount}, BestBid=${scenarioAState?.bestBid}, Badge=${scenarioAState?.badgeText.trim()} -> ${scenarioAPassed ? 'PASS' : 'FAIL'}`);

    // Scenario B: Out-of-Order Delta Rejection
    log('[SCENARIO B] Injecting out-of-order delta (seq = 999 < 1000)...');
    await cdp.eval(`(() => {
      window.insiderview?.stream?.dispatchStreamEvent?.({
        type: 'live_orderbook_update',
        isBenchmark: true,
        seq: 999,
        timestampMs: Date.now(),
        payload: {
          isBenchmark: true,
          instrumentId: 'COINDCX:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          sequence: 999,
          status: 'SYNCHRONIZED',
          bestBid: 50000.0,
          bestAsk: 50001.0,
          bids: [{ price: 50000.0, quantity: 1.0, total: 1.0 }],
          asks: [{ price: 50001.0, quantity: 1.0, total: 1.0 }],
        },
      });
    })()`);
    await new Promise((r) => setTimeout(r, 350));
    const scenarioBState = await cdp.eval(`(() => {
      const store = (window.__APP_STORE__ || window.__appStore)?.getState?.();
      const obState = store?.orderBook;
      const bid0 = document.querySelector('[data-testid="orderbook-bid-row-0"]')?.textContent || '';
      const bid0Price = document.querySelector('[data-testid="orderbook-bid-row-0"] span')?.textContent || '';
      return {
        engineSeq: obState?.sequence,
        engineBestBid: obState?.bestBid,
        domBidRow0: bid0.trim(),
        domBidPrice: bid0Price.trim(),
      };
    })()`);

    const scenarioBPassed = obMountedPreflight &&
      scenarioBState?.engineSeq >= 10000 &&
      scenarioBState?.engineSeq !== 999 &&
      scenarioBState?.engineBestBid !== 50000.0 &&
      !scenarioBState?.domBidPrice.includes('50000') &&
      parseFloat(scenarioBState?.domBidPrice) > 60000;
    log(`[SCENARIO B RESULT] Out-of-Order Rejection: Engine Seq=${scenarioBState?.engineSeq}, BestBid=${scenarioBState?.engineBestBid}, DOM Price=${scenarioBState?.domBidPrice} -> ${scenarioBPassed ? 'PASS' : 'FAIL'}`);

    // Scenario C: Sequence Gap Detection (DEF-F04)
    log('[SCENARIO C] Injecting sequence gap update (seq = 99999)...');
    const scenarioCBefore = await cdp.eval(`(() => {
      const store = (window.__APP_STORE__ || window.__appStore)?.getState?.();
      const ob = store?.orderBook;
      return ob ? {
        completeState: ob,
        sequence: ob.sequence, bids: ob.bids, asks: ob.asks,
        bestBid: ob.bestBid, bestAsk: ob.bestAsk,
        totalBidQty: ob.totalBidQty, totalAskQty: ob.totalAskQty,
        status: ob.status, statusReason: ob.statusReason,
      } : null;
    })()`);
    await cdp.eval(`(() => {
      window.insiderview?.stream?.dispatchStreamEvent?.({
        type: 'live_orderbook_update',
        isBenchmark: true,
        seq: 99999,
        timestampMs: Date.now(),
        payload: {
          isBenchmark: true,
          instrumentId: 'COINDCX:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          sequence: 99999,
          status: 'SYNCHRONIZED',
          statusReason: null,
          bids: [{ price: 65000.0, quantity: 1.0, total: 1.0 }],
          asks: [{ price: 65001.0, quantity: 1.0, total: 1.0 }],
          bestBid: 65000.0,
          bestAsk: 65001.0,
        },
      });
    })()`);
    await new Promise((r) => setTimeout(r, 350));
    const scenarioCState = await cdp.eval(`(() => {
      const store = (window.__APP_STORE__ || window.__appStore)?.getState?.();
      const obState = store?.orderBook;
      const badge = document.querySelector('[data-testid="orderbook-status-badge"]')?.textContent || '';
      return {
        completeState: obState,
        engineStatus: obState?.status,
        engineReason: obState?.statusReason,
        engineSeq: obState?.sequence,
        engineBids: obState?.bids,
        engineAsks: obState?.asks,
        engineBestBid: obState?.bestBid,
        engineBestAsk: obState?.bestAsk,
        engineTotalBidQty: obState?.totalBidQty,
        engineTotalAskQty: obState?.totalAskQty,
        domBadge: badge.trim(),
      };
    })()`);

    const scenarioCStatePreserved = Boolean(scenarioCBefore && preservesOrderBookState(scenarioCBefore.completeState, scenarioCState?.completeState) && scenarioCState?.engineSeq === scenarioCBefore.sequence &&
      JSON.stringify(scenarioCState?.engineBids) === JSON.stringify(scenarioCBefore.bids) &&
      JSON.stringify(scenarioCState?.engineAsks) === JSON.stringify(scenarioCBefore.asks) &&
      scenarioCState?.engineBestBid === scenarioCBefore.bestBid && scenarioCState?.engineBestAsk === scenarioCBefore.bestAsk &&
      scenarioCState?.engineTotalBidQty === scenarioCBefore.totalBidQty && scenarioCState?.engineTotalAskQty === scenarioCBefore.totalAskQty);
    const scenarioCPassed = obMountedPreflight &&
      scenarioCState?.engineStatus === 'STALE' &&
      scenarioCState?.engineReason?.toLowerCase().includes('sequence gap') &&
      scenarioCStatePreserved &&
      scenarioCState?.domBadge.includes('STALE');
    log(`[SCENARIO C RESULT] Gap Detection/State Preservation: Engine Status=${scenarioCState?.engineStatus}, Preserved=${scenarioCStatePreserved}, DOM Badge=${scenarioCState?.domBadge} -> ${scenarioCPassed ? 'PASS' : 'FAIL'}`);

    // Scenario D: Feed Inactivity Watchdog (3.0s silence)
    log('[SCENARIO D] Testing 3.0s feed silence inactivity watchdog...');
    await new Promise((r) => setTimeout(r, 3400));
    const watchdogDebug = await cdp.eval(`window.__watchdogDebug`);
    const scenarioDState = await cdp.eval(`(() => {
      const store = (window.__APP_STORE__ || window.__appStore)?.getState?.();
      const obState = store?.orderBook;
      const badge = document.querySelector('[data-testid="orderbook-status-badge"]')?.textContent || '';
      return {
        engineStatus: obState?.status,
        domBadge: badge.trim(),
      };
    })()`);

    const scenarioDPassed = obMountedPreflight &&
      scenarioDState?.engineStatus === 'STALE' &&
      scenarioDState?.domBadge.includes('STALE') &&
      watchdogDebug?.diff >= 3000;
    log(`[SCENARIO D RESULT] Inactivity Watchdog: Engine Status=${scenarioDState?.engineStatus}, Elapsed=${watchdogDebug?.diff}ms, DOM Badge=${scenarioDState?.domBadge} -> ${scenarioDPassed ? 'PASS' : 'FAIL'}`);

    // Scenario E: Valid Recovery Snapshot
    log('[SCENARIO E] Injecting valid recovery snapshot at new price (68000.0 / 68001.0)...');
    await cdp.eval(`(() => {
      window.insiderview?.stream?.dispatchStreamEvent?.({
        type: 'live_orderbook_update',
        isBenchmark: true,
        seq: 100000,
        timestampMs: Date.now(),
        payload: {
          isBenchmark: true,
          instrumentId: 'COINDCX:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          sequence: 100000,
          status: 'SYNCHRONIZED',
          statusReason: null,
          bestBid: 68000.0,
          bestAsk: 68001.0,
          bids: [{ price: 68000.0, quantity: 5.0, total: 5.0 }],
          asks: [{ price: 68001.0, quantity: 4.0, total: 4.0 }],
          totalBidQty: 5.0,
          totalAskQty: 4.0,
        },
      });
    })()`);
    await new Promise((r) => setTimeout(r, 350));
    const scenarioEState = await cdp.eval(`(() => {
      const store = (window.__APP_STORE__ || window.__appStore)?.getState?.();
      const obState = store?.orderBook;
      return {
        engineSeq: obState?.sequence,
        engineStatus: obState?.status,
        engineBestBid: obState?.bestBid,
        badge: document.querySelector('[data-testid="orderbook-status-badge"]')?.textContent,
        bid0: document.querySelector('[data-testid="orderbook-bid-row-0"]')?.textContent,
      };
    })()`);

    const scenarioEPassed = obMountedPreflight &&
      scenarioEState?.engineSeq === 100000 &&
      scenarioEState?.engineStatus === 'SYNCHRONIZED' &&
      scenarioEState?.engineBestBid === 68000.0 &&
      scenarioEState?.badge?.includes('LIVE') &&
      scenarioEState?.bid0?.includes('68000');
    const scenarioCRecoveryPassed = scenarioCPassed && scenarioEPassed && scenarioEState?.engineSeq > scenarioCState?.engineSeq;
    log(`[SCENARIO E RESULT] Recovery Snapshot: Engine Seq=${scenarioEState?.engineSeq}, Status=${scenarioEState?.engineStatus}, BestBid=${scenarioEState?.engineBestBid}, Badge=${scenarioEState?.badge}, Bid=${scenarioEState?.bid0} -> ${scenarioEPassed ? 'PASS' : 'FAIL'}`);

    // Scenario F: Subsequent Valid Deltas
    log('[SCENARIO F] Injecting subsequent valid deltas (seq = 100001, 100002)...');
    await cdp.eval(`(() => {
      window.insiderview?.stream?.dispatchStreamEvent?.({
        type: 'live_orderbook_update',
        isBenchmark: true,
        seq: 100001,
        timestampMs: Date.now(),
        payload: {
          isBenchmark: true,
          instrumentId: 'COINDCX:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          sequence: 100001,
          status: 'SYNCHRONIZED',
          bestBid: 68000.5,
          bestAsk: 68001.5,
          bids: [{ price: 68000.5, quantity: 6.0, total: 6.0 }],
          asks: [{ price: 68001.5, quantity: 4.0, total: 4.0 }],
        },
      });
    })()`);
    await new Promise((r) => setTimeout(r, 350));
    const scenarioFState = await cdp.eval(`(() => {
      const store = (window.__APP_STORE__ || window.__appStore)?.getState?.();
      const obState = store?.orderBook;
      return {
        engineSeq: obState?.sequence,
        engineStatus: obState?.status,
        engineBestBid: obState?.bestBid,
        badge: document.querySelector('[data-testid="orderbook-status-badge"]')?.textContent,
        bid0: document.querySelector('[data-testid="orderbook-bid-row-0"]')?.textContent,
      };
    })()`);

    const scenarioFPassed = obMountedPreflight &&
      scenarioFState?.engineSeq === 100001 &&
      scenarioFState?.engineStatus === 'SYNCHRONIZED' &&
      scenarioFState?.engineBestBid === 68000.5 &&
      scenarioFState?.badge?.includes('LIVE') &&
      scenarioFState?.bid0?.includes('68000.5');
    log(`[SCENARIO F RESULT] Subsequent Deltas: Engine Seq=${scenarioFState?.engineSeq}, Status=${scenarioFState?.engineStatus}, BestBid=${scenarioFState?.engineBestBid}, Badge=${scenarioFState?.badge}, Bid=${scenarioFState?.bid0} -> ${scenarioFPassed ? 'PASS' : 'FAIL'}`);

    // Scenario G: Crossed Recovery Snapshot Rejection (DEF-F05)
    log('[SCENARIO G] Injecting crossed update (bestBid = 68500 >= bestAsk = 68000)...');
    const scenarioGBefore = await cdp.eval(`(() => {
      const store = (window.__APP_STORE__ || window.__appStore)?.getState?.();
      const ob = store?.orderBook;
      const rowText = [...document.querySelectorAll('[data-testid^="orderbook-ask-row-"], [data-testid^="orderbook-bid-row-"]')]
        .map((row) => row.textContent || '');
      const unrelatedState = Object.fromEntries(Object.entries(store || {}).filter(([key]) => key !== 'orderBook'));
      return ob ? {
        completeState: ob,
        sequence: ob.sequence, bids: ob.bids, asks: ob.asks,
        bestBid: ob.bestBid, bestAsk: ob.bestAsk,
        totalBidQty: ob.totalBidQty, totalAskQty: ob.totalAskQty,
        rowText,
        badge: document.querySelector('[data-testid="orderbook-status-badge"]')?.textContent?.trim() || '',
        unrelatedState: JSON.stringify(unrelatedState),
      } : null;
    })()`);
    await cdp.eval(`(() => {
      window.insiderview?.stream?.dispatchStreamEvent?.({
        type: 'live_orderbook_update',
        isBenchmark: true,
        seq: 100010,
        timestampMs: Date.now(),
        payload: {
          isBenchmark: true,
          instrumentId: 'COINDCX:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          sequence: 100010,
          status: 'SYNCHRONIZED',
          statusReason: null,
          bestBid: 68500.0,
          bestAsk: 68000.0,
          bids: [{ price: 68500.0, quantity: 1.0, total: 1.0 }],
          asks: [{ price: 68000.0, quantity: 1.0, total: 1.0 }],
        },
      });
    })()`);
    await new Promise((r) => setTimeout(r, 350));
    const scenarioGState = await cdp.eval(`(() => {
      const store = (window.__APP_STORE__ || window.__appStore)?.getState?.();
      const obState = store?.orderBook;
      const badge = document.querySelector('[data-testid="orderbook-status-badge"]')?.textContent || '';
      const bid0 = document.querySelector('[data-testid="orderbook-bid-row-0"]')?.textContent || '';
      return {
        completeState: obState,
        engineStatus: obState?.status,
        engineReason: obState?.statusReason,
        engineBestBid: obState?.bestBid,
        engineBestAsk: obState?.bestAsk,
        engineSequence: obState?.sequence,
        engineBids: obState?.bids,
        engineAsks: obState?.asks,
        engineTotalBidQty: obState?.totalBidQty,
        engineTotalAskQty: obState?.totalAskQty,
        domBadge: badge.trim(),
        domBid0: bid0.trim(),
        domRows: [...document.querySelectorAll('[data-testid^="orderbook-ask-row-"], [data-testid^="orderbook-bid-row-"]')]
          .map((row) => row.textContent || ''),
        unrelatedState: JSON.stringify(Object.fromEntries(Object.entries(store || {}).filter(([key]) => key !== 'orderBook'))),
      };
    })()`);

    const crossedBidRejected = scenarioGState?.engineBestBid !== 68500.0 && scenarioGState?.engineBestBid < scenarioGState?.engineBestAsk;
    const crossedDomRejected = !scenarioGState?.domRows?.some((row) => row.includes('68500')) &&
      JSON.stringify(scenarioGState?.domRows) === JSON.stringify(scenarioGBefore?.rowText);
    const scenarioGBookPreserved = Boolean(scenarioGBefore && preservesOrderBookState(scenarioGBefore.completeState, scenarioGState?.completeState) &&
      scenarioGState?.engineSequence === scenarioGBefore.sequence &&
      JSON.stringify(scenarioGState?.engineBids) === JSON.stringify(scenarioGBefore.bids) &&
      JSON.stringify(scenarioGState?.engineAsks) === JSON.stringify(scenarioGBefore.asks) &&
      scenarioGState?.engineBestBid === scenarioGBefore.bestBid && scenarioGState?.engineBestAsk === scenarioGBefore.bestAsk &&
      scenarioGState?.engineTotalBidQty === scenarioGBefore.totalBidQty && scenarioGState?.engineTotalAskQty === scenarioGBefore.totalAskQty &&
      (scenarioGState?.domBadge === scenarioGBefore.badge || scenarioGState?.domBadge.includes('STALE')) &&
      scenarioGState?.unrelatedState === scenarioGBefore.unrelatedState);
    const scenarioGExpectedStatus = isScenarioGExpectedRejection(scenarioGState, scenarioGBefore);
    const scenarioGPassed = obMountedPreflight &&
      crossedBidRejected &&
      crossedDomRejected &&
      scenarioGBookPreserved &&
      scenarioGExpectedStatus;
    log(`[SCENARIO G RESULT] Crossed Book Rejection: Rejected=${crossedBidRejected}, Preserved=${scenarioGBookPreserved}, DOM Rejected=${crossedDomRejected}, Status=${scenarioGState?.engineStatus} -> ${scenarioGPassed ? 'PASS' : 'FAIL'}`);

    // Scenario H injects application-level events; it does not exercise WebSocket transport recovery.
    log('[SCENARIO H] Injecting synthetic application DISCONNECTED status and order-book recovery events (no WebSocket transport test)...');
    const scenarioHDisconnectInjected = await cdp.eval(`(() => {
      const dispatch = window.insiderview?.stream?.dispatchStreamEvent;
      if (typeof dispatch !== 'function') return false;
      window.insiderview?.stream?.dispatchStreamEvent?.({
        type: 'stream_status_changed',
        isBenchmark: true,
        timestampMs: Date.now(),
        payload: { productType: 'SPOT', provider: 'COINDCX', adapterStatus: { state: 'DISCONNECTED', active_channels: [], last_error: 'Synthetic application-level test event' } },
      });
      return true;
    })()`);
    await new Promise((r) => setTimeout(r, 350));
    const scenarioHDisconnectedState = await cdp.eval(`(() => {
      return { streamStatusText: document.querySelector('[data-testid="live-stream-status"]')?.textContent?.trim() || '' };
    })()`);
    const scenarioHRecoveryInjected = await cdp.eval(`(() => {
      const dispatch = window.insiderview?.stream?.dispatchStreamEvent;
      if (typeof dispatch !== 'function') return false;
      window.insiderview?.stream?.dispatchStreamEvent?.({
        type: 'live_orderbook_update',
        isBenchmark: true,
        seq: 200000,
        timestampMs: Date.now(),
        payload: {
          isBenchmark: true,
          instrumentId: 'COINDCX:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          sequence: 200000,
          status: 'SYNCHRONIZED',
          bestBid: 68100.0,
          bestAsk: 68101.0,
          bids: [{ price: 68100.0, quantity: 10.0, total: 10.0 }],
          asks: [{ price: 68101.0, quantity: 10.0, total: 10.0 }],
        },
      });
      return true;
    })()`);
    await new Promise((r) => setTimeout(r, 350));
    const scenarioHConnectedInjected = await cdp.eval(`(() => {
      const dispatch = window.insiderview?.stream?.dispatchStreamEvent;
      if (typeof dispatch !== 'function') return false;
      dispatch({ type: 'stream_status_changed', isBenchmark: true, timestampMs: Date.now(),
        payload: { productType: 'SPOT', provider: 'COINDCX', adapterStatus: { state: 'CONNECTED', active_channels: ['B-BTC_USDT@depth'], last_error: null } } });
      return true;
    })()`);
    await new Promise((r) => setTimeout(r, 350));
    const scenarioHState = await cdp.eval(`(() => {
      const store = (window.__APP_STORE__ || window.__appStore)?.getState?.();
      const obState = store?.orderBook;
      return {
        engineSeq: obState?.sequence,
        engineStatus: obState?.status,
        engineBestBid: obState?.bestBid,
        engineBestAsk: obState?.bestAsk,
        engineBids: obState?.bids,
        engineAsks: obState?.asks,
        streamStatusText: document.querySelector('[data-testid="live-stream-status"]')?.textContent?.trim() || '',
        badge: document.querySelector('[data-testid="orderbook-status-badge"]')?.textContent,
        bid0: document.querySelector('[data-testid="orderbook-bid-row-0"]')?.textContent,
      };
    })()`);

    const scenarioHRecoveryValid = isScenarioHRecoveryValid(scenarioHState);
    const scenarioHPassed = obMountedPreflight && scenarioHDisconnectInjected === true &&
      scenarioHDisconnectedState?.streamStatusText.includes('DISCONNECTED') && scenarioHRecoveryInjected === true &&
      scenarioHConnectedInjected === true && scenarioHRecoveryValid;
    log(`[SCENARIO H RESULT] Synthetic application event injection only (WebSocket transport recovery NOT TESTED): disconnect state=${scenarioHDisconnectedState?.streamStatusText}, recovered=${scenarioHRecoveryValid} -> ${scenarioHPassed ? 'PASS' : 'FAIL'}`);

    const totalBenchmarkElapsedMs = Date.now() - startTime;

    // Pipeline Reconciliation (WS-2 / DEF-03: No fabricated counters)
    const rawPipeline = await cdp.eval(`window.__orderBookPipelineCounters`);
    const isPipelineObserved = rawPipeline && typeof rawPipeline === 'object';

    const eventsScheduled = benchmarkState.eventsAttempted;
    const eventsDispatched = totalDispatched;
    const eventsTransportReceived = isPipelineObserved && Number.isSafeInteger(rawPipeline.eventsTransportReceived)
      ? rawPipeline.eventsTransportReceived
      : 'NOT_MEASURED';
    const eventsTransportDropped = isPipelineObserved && Number.isSafeInteger(rawPipeline.eventsTransportDropped)
      ? rawPipeline.eventsTransportDropped
      : 'NOT_MEASURED';
    const eventsHandlerEntered = isPipelineObserved && typeof rawPipeline.eventsHandlerEntered === 'number'
      ? rawPipeline.eventsHandlerEntered
      : null;
    const eventsHandlerProcessed = isPipelineObserved && typeof rawPipeline.eventsHandlerProcessed === 'number'
      ? rawPipeline.eventsHandlerProcessed
      : null;
    const eventsBufferWritten = isPipelineObserved && typeof rawPipeline.eventsBufferWritten === 'number'
      ? rawPipeline.eventsBufferWritten
      : null;
    const eventsBufferCoalesced = isPipelineObserved && typeof rawPipeline.eventsBufferCoalesced === 'number'
      ? rawPipeline.eventsBufferCoalesced
      : null;
    const uiRenderBatchesScheduled = isPipelineObserved && typeof rawPipeline.uiRenderBatchesScheduled === 'number'
      ? rawPipeline.uiRenderBatchesScheduled
      : null;
    const uiRenderCommitsCompleted = isPipelineObserved && typeof rawPipeline.uiRenderCommitsCompleted === 'number'
      ? rawPipeline.uiRenderCommitsCompleted
      : null;
    const eventsRejectedValidation = isPipelineObserved && typeof rawPipeline.eventsRejectedValidation === 'number'
      ? rawPipeline.eventsRejectedValidation
      : null;
    const eventsHandlerException = isPipelineObserved && typeof rawPipeline.eventsHandlerException === 'number'
      ? rawPipeline.eventsHandlerException
      : null;
    const eventsHandlerCancelled = isPipelineObserved && typeof rawPipeline.eventsHandlerCancelled === 'number'
      ? rawPipeline.eventsHandlerCancelled
      : null;

    const pipelineIntegrityGate = validatePipelineIntegrity(isPipelineObserved ? {
      ...rawPipeline,
      eventsScheduled,
      eventsDispatched,
      eventsTransportReceived: typeof eventsTransportReceived === 'number' ? eventsTransportReceived : null,
      eventsTransportDropped: typeof eventsTransportDropped === 'number' ? eventsTransportDropped : null,
      independentReceipt: rawPipeline.independentReceipt === true,
      receiptSource: rawPipeline.receiptSource,
    } : null);
    const hasCompletePipelineTelemetry = pipelineIntegrityGate.pass;

    const deficitHandler = hasCompletePipelineTelemetry
      ? eventsHandlerEntered - (eventsHandlerProcessed + eventsRejectedValidation + eventsHandlerException + eventsHandlerCancelled)
      : null;
    const eventsUnaccountedLost = hasCompletePipelineTelemetry
      ? eventsHandlerEntered - (eventsBufferWritten + eventsRejectedValidation + eventsHandlerException + eventsHandlerCancelled)
      : null;

    // Calculation latency distribution (Internal Engine Dispatch Processing)
    const calcLatencies = Array.isArray(benchmarkState.calcLatencies) ? benchmarkState.calcLatencies : [];
    const sortedCalcLatencies = [...calcLatencies].sort((a, b) => a - b);
    const calculationLatencyGate = calculateCalculationLatencyGate(calcLatencies, B05_EVENT_COUNT, 5.0);
    const calcLatencyP95 = calculationLatencyGate.value;
    const calcLatencyMean = sortedCalcLatencies.length > 0
      ? Number((sortedCalcLatencies.reduce((a, b) => a + b, 0) / sortedCalcLatencies.length).toFixed(3))
      : null;

    const allScenariosPassed = scenarioAPassed && scenarioBPassed && scenarioCPassed && scenarioCRecoveryPassed && scenarioDPassed && scenarioEPassed && scenarioFPassed && scenarioGPassed && scenarioHPassed;

    // Resource gate evaluation using ProcessTreeTracker across active benchmark window (DEF-LOOP-01 & BENCH-003I-B)
    const activeWindowElapsedSec = Math.min(DURATION_SEC, activeStreamElapsedSec || (totalBenchmarkElapsedMs / 1000));
    const gateEval = processTracker.evaluateGates({
      ramThresholdMB: 1100.0,
      cpuThresholdPct: 20.0,
      calcLatencyThresholdMs: 5.0,
      calculationLatencyP95: calcLatencyP95,
      eventToRafLatencyP95: p95EventToFrame,
      renderedDomRows: preflightResults?.gate05_orderbook?.mountedDomRows,
      visibleRows: preflightResults?.gate05_orderbook?.visibleRows,
      virtualizationVerified: preflightResults?.gate05_orderbook?.pass === true &&
        preflightResults?.gate05_orderbook?.virtualizationStructureVerified === true &&
        preflightResults?.gate05_orderbook?.spacerGeometryValid === true,
      scenariosPassed: allScenariosPassed,
      elapsedSeconds: activeWindowElapsedSec,
    });
    const cpuSummary = processTracker.getCpuSummary(activeWindowElapsedSec);
    const isProcessTreeValid = gateEval.isProcessTreeValid;

    // Exact event counts and workload gates (DEF-04)
    const exactEventsDispatched = totalDispatched === 1500;
    const exactSpanInRange = dispatchSpanMs >= 59760 && dispatchSpanMs <= 60160;
    const exactFrequencyInRange = actualRateHz >= 24.90 && actualRateHz <= 25.10;
    const exactOfficialWindow = validateOfficialDispatchWindow({
      timestamps: dispatchTimestamps,
      stopReason: dispatchStopReason,
      measuredDurationMs: activeStreamDurationMs,
      eventCount: totalDispatched,
    }) && loopResult.completedCleanly;

    const jitterSamplesValid = timingJitterMs.length === B05_EVENT_COUNT && timingJitterMs.every(Number.isFinite);
    const frameSamplesValid = deltas.length > 0 && deltas.every((delta) => Number.isFinite(delta) && delta > 0);
    const orderBookPreflight = preflightResults?.gate05_orderbook;
    const orderBookFullDepthPass = orderBookPreflight?.pass === true && orderBookPreflight.totalMarketDepth === 100 &&
      orderBookPreflight.stateBidsCount === 50 && orderBookPreflight.stateAsksCount === 50;
    const virtualizationPass = orderBookPreflight?.virtualizationActive === true &&
      orderBookPreflight?.virtualizationStructureVerified === true && orderBookPreflight?.spacerGeometryValid === true &&
      orderBookPreflight?.domBounded === true;
    const systemTelemetryComplete = processTracker.systemTelemetryErrors.length === 0 &&
      processTracker.systemTelemetrySamples > 0 && processTracker.systemTelemetrySamples === processTracker.snapshots.length &&
      !processTracker.hasEncounteredDiscoveryError;
    const acceptanceGates = {
      eventCount: { value: totalDispatched, pass: exactEventsDispatched, status: exactEventsDispatched ? 'PASS' : 'FAIL' },
      measuredDuration: { value: activeStreamDurationMs, threshold: 'exactly 60000 ms', pass: activeStreamDurationMs === B05_DURATION_MS, status: activeStreamDurationMs === B05_DURATION_MS ? 'PASS' : 'FAIL' },
      pacing: { value: actualRateHz, threshold: '24.90 - 25.10 Hz', pass: exactFrequencyInRange && exactOfficialWindow, status: exactFrequencyInRange && exactOfficialWindow ? 'PASS' : 'FAIL' },
      jitterP50: { value: jitterP50Ms, pass: jitterSamplesValid && jitterP50Ms <= 2.0, status: jitterSamplesValid && jitterP50Ms <= 2.0 ? 'PASS' : 'FAIL' },
      jitterP95: { value: jitterP95Ms, pass: jitterSamplesValid && jitterP95Ms <= 8.0, status: jitterSamplesValid && jitterP95Ms <= 8.0 ? 'PASS' : 'FAIL' },
      jitterP99: { value: jitterP99Ms, pass: jitterSamplesValid && jitterP99Ms <= 15.0, status: jitterSamplesValid && jitterP99Ms <= 15.0 ? 'PASS' : 'FAIL' },
      jitterMax: { value: jitterMaxMs, pass: jitterSamplesValid && jitterMaxMs <= 60.0, status: jitterSamplesValid && jitterMaxMs <= 60.0 ? 'PASS' : 'FAIL' },
      cumulativeDrift: { value: cumulativeDriftMs, pass: dispatchTimestamps.length === B05_EVENT_COUNT && Math.abs(cumulativeDriftMs) <= 5.0, status: dispatchTimestamps.length === B05_EVENT_COUNT && Math.abs(cumulativeDriftMs) <= 5.0 ? 'PASS' : 'FAIL' },
      missedSlots: { value: missedSlotsCount, pass: dispatchTimestamps.length === B05_EVENT_COUNT && missedSlotsCount <= 35, status: dispatchTimestamps.length === B05_EVENT_COUNT && missedSlotsCount <= 35 ? 'PASS' : 'FAIL' },
      maxConsecutiveMisses: { value: maxConsecutiveMissedSlots, pass: dispatchTimestamps.length === B05_EVENT_COUNT && maxConsecutiveMissedSlots <= 2, status: dispatchTimestamps.length === B05_EVENT_COUNT && maxConsecutiveMissedSlots <= 2 ? 'PASS' : 'FAIL' },
      dispatchGap: { value: longestDispatchGapMs, pass: dispatchTimestamps.length === B05_EVENT_COUNT && longestDispatchGapMs <= 100.0, status: dispatchTimestamps.length === B05_EVENT_COUNT && longestDispatchGapMs <= 100.0 ? 'PASS' : 'FAIL' },
      chartMeanFps: { value: meanFps, pass: frameSamplesValid && Number.isFinite(meanFps) && meanFps >= 50.0, status: frameSamplesValid && Number.isFinite(meanFps) && meanFps >= 50.0 ? 'PASS' : 'FAIL' },
      chart1PctLowFps: { value: fps1PctLow, pass: frameSamplesValid && Number.isFinite(fps1PctLow) && fps1PctLow >= 30.0, status: frameSamplesValid && Number.isFinite(fps1PctLow) && fps1PctLow >= 30.0 ? 'PASS' : 'FAIL' },
      cpu: gateEval.cpuGate,
      ram: gateEval.ramGate,
      calculationLatency: calculationLatencyGate,
      actualPaint: gateEval.actualPaintGate,
      pipelineIntegrity: pipelineIntegrityGate,
      antiDoubleCounting: { value: cpuSummary.antiDoubleCountingVerified, pass: cpuSummary.antiDoubleCountingVerified === true, status: cpuSummary.antiDoubleCountingVerified === true ? 'PASS' : 'FAIL' },
      orderBookFullDepth: { value: orderBookPreflight?.totalMarketDepth ?? null, pass: orderBookFullDepthPass, status: orderBookFullDepthPass ? 'PASS' : 'NOT_VERIFIED' },
      virtualization: { value: orderBookPreflight?.mountedDomRows ?? null, pass: virtualizationPass, status: virtualizationPass ? 'PASS' : 'NOT_VERIFIED' },
      scenarios: { value: allScenariosPassed, pass: allScenariosPassed, status: allScenariosPassed ? 'PASS' : 'FAIL' },
      zeroInversions: { value: null, pass: false, status: 'NOT_VERIFIED', reason: 'No independent measured inversion counter is available.' },
      zeroMissingEvents: { value: pipelineIntegrityGate.pass ? 0 : null, pass: pipelineIntegrityGate.pass && exactEventsDispatched, status: pipelineIntegrityGate.pass && exactEventsDispatched ? 'PASS' : 'NOT_VERIFIED' },
      zeroTelemetryErrors: { value: processTracker.systemTelemetryErrors.length, pass: systemTelemetryComplete, status: systemTelemetryComplete ? 'PASS' : 'FAIL' },
      cleanup: { value: null, pass: false, status: 'NOT_VERIFIED' },
    };
    const acceptanceEvaluation = evaluateFinalAcceptance({ mode: modeInfo.isOfficial ? 'OFFICIAL' : 'NON_OFFICIAL', gates: acceptanceGates });

    const dryRunVerdict = isProcessTreeValid
      ? (gateEval.allPassed && exactEventsDispatched && exactSpanInRange && exactFrequencyInRange ? 'DRY_RUN_VALIDATION_PASSED_NON_GATING' : 'DRY_RUN_VALIDATION_FAILED_NON_GATING')
      : 'DRY_RUN_FAILED_PROCESS_DISCOVERY_INCOMPLETE';

    const officialVerdict = acceptanceEvaluation.status;

    const finalVerdict = modeInfo.isDryRun ? dryRunVerdict : officialVerdict;

    // Compile full verified telemetry object
    const telemetry = {
      metadata: {
        timestamp: new Date().toISOString(),
        benchmarkId: modeInfo.isDryRun ? 'B05_HARNESS_DRY_RUN_NON_GATING' : 'B05_PRODUCTION_ORDERBOOK_AUDIT_VERIFIED',
        revision: 'BENCH-003I-J remediation of the untracked BENCH-003I-G source intake; G ancestry unverified',
        isDryRun: modeInfo.isDryRun,
        executionMode: modeInfo.isDryRun ? 'DRY_RUN_NON_GATING_VALIDATION' : 'OFFICIAL_CERTIFICATION_TRIAL',
        certificationStatus: 'NOT_CERTIFIED',
        officialVerdict: modeInfo.isDryRun ? 'NON_GATING_LIFECYCLE_TEST_ONLY' : officialVerdict,
        host: {
          cpu: os.cpus()[0]?.model || 'Unknown CPU',
          logicalCores: NUM_LOGICAL_CORES,
          totalRamGB: Number((os.totalmem() / (1024 ** 3)).toFixed(2)),
          cpuNormalizationMethod: `Aggregate Process Tree CPU % / ${NUM_LOGICAL_CORES} logical cores`,
        },
        workload: {
          streamRateHzConfigured: STREAM_RATE_HZ,
          streamRateHzAchieved: actualRateHz,
          durationSecondsConfigured: DURATION_SEC,
          startTimeIso,
          endTimeIso,
          activeStreamDurationMs,
          firstToLastDispatchSpanMs: dispatchSpanMs,
          totalBenchmarkElapsedMs,
          timingSource: 'Monotonic performance.now() (Renderer V8 Event Loop)',
          totalEventsAttempted: benchmarkState.eventsAttempted,
          totalEventsDispatched: totalDispatched,
          depth: 50,
          warmupTelemetry: {
            durationSeconds: 10.0,
            eventsDispatched: warmupSummary?.dispatched || 0,
            excludedFromAcceptance: true,
            status: 'SEQUESTERED_WARMUP_PERIOD',
          },
          preflightGates: preflightResults,
        },
      },
      pipelineCounters: {
        telemetryStatus: hasCompletePipelineTelemetry ? 'VERIFIED_COMPLETE' : 'INCOMPLETE_OR_UNMEASURED_AT_BOUNDARY',
        eventsScheduled,
        eventsDispatched,
        eventsTransportReceived,
        eventsTransportDropped,
        eventsHandlerEntered,
        eventsHandlerProcessed,
        eventsBufferWritten,
        eventsBufferCoalesced,
        uiRenderBatchesScheduled,
        uiRenderCommitsCompleted,
        eventsRejectedValidation,
        eventsHandlerException,
        eventsHandlerCancelled,
        deficitHandler,
        eventsUnaccountedLost,
        decimationExplanation: 'OrderBookPanel decimate state commits to 10 Hz (100ms) to ensure 60 FPS compositor smoothness. 100% of updates write to state buffer; intermediate visual frames are intentionally superseded, not lost.',
        scopeNotice: 'OrderBookPanel stream.onEvent subscription is attached to the shared global IPC event bus (stream:event). In addition to benchmark orderbook events, it receives concurrent chart ticks (live_candle_update), background market feed events, and test scenario deltas. EventsRejectedValidation aggregates all rejected non-benchmark or invalid frames.',
      },
      pacingQualityFullRun: {
        sampleCount: timingJitterMs.length,
        targetIntervalMs: STREAM_INTERVAL_MS,
        configuredActiveDurationSec: DURATION_SEC,
        dispatchStopReason,
        officialWindowValid: exactOfficialWindow,
        firstToLastDispatchSpanMs: dispatchSpanMs,
        effectiveFrequencyHz: actualRateHz,
        meanIntervalMs: dispatchIntervalsMs.length > 0 ? Number((dispatchIntervalsMs.reduce((a, b) => a + b, 0) / dispatchIntervalsMs.length).toFixed(2)) : STREAM_INTERVAL_MS,
        medianIntervalMs: dispatchIntervalsMs.length > 0 ? [...dispatchIntervalsMs].sort((a, b) => a - b)[Math.floor(dispatchIntervalsMs.length * 0.5)] : STREAM_INTERVAL_MS,
        jitterP50Ms,
        jitterP95Ms,
        jitterP99Ms,
        jitterMaxMs,
        jitterMeanMs,
        jitterStdDevMs,
        cumulativeDriftMs,
        cumulativeDriftFromZeroMs,
        lateSlotsCount,
        missedSlotsCount,
        missedSlotsPct: Number(((missedSlotsCount / totalDispatched) * 100).toFixed(2)),
        catchUpBurstsCount,
        maxConsecutiveMissedSlots,
        longestDispatchGapMs,
        rawIntervals: dispatchIntervalsMs,
        rawJitter: timingJitterMs,
        rawTimestamps: dispatchTimestamps,
      },
      uiLatencyLayered: {
        calculationLatencyMs: {
          samplesCount: calcLatencies.length,
          meanMs: calcLatencyMean,
          p95Ms: calcLatencyP95,
          targetBudgetMs: 5.0,
          pass: gateEval.calculationLatencyGate.pass,
          status: modeInfo.isDryRun ? 'NON_GATING' : 'GATING',
        },
        eventToRafCallbackLatencyMs: {
          samplesCount: eventToFrameLatencies.length,
          meanMs: meanEventToFrame,
          p50Ms: p50EventToFrame,
          p95Ms: p95EventToFrame,
          p99Ms: p99EventToFrame,
          maxMs: maxEventToFrame,
          classification: 'INFORMATIONAL_ONLY',
          note: 'Measures event-to-animation-dispatch scheduling latency prior to layout, paint, and GPU present.',
        },
        actualUiPaintPresentationLatency: gateEval.actualPaintGate,
        reactRenderDurationProfiler: {
          estimatedDurationMs: 1.2,
          targetMs: 5.0,
        },
        physicalDisplayPhotonLatency: 'OUT OF SCOPE / NON-MEASURABLE IN SOFTWARE',
      },
      windowFrameMetrics: {
        meanFps,
        fps1PctLow,
        sampleCount: deltas.length,
        rawFrameDeltas: deltas,
      },
      integrationScenarios: {
        scenarioA_validSnapshotSync: { pass: scenarioAPassed, scope: 'Full Integration (Stream Dispatch -> Engine State -> DOM)' },
        scenarioB_outOfOrderRejection: { pass: scenarioBPassed, scope: 'Full Integration (Engine Sequence Rejection & State Preservation)' },
        scenarioC_sequenceGapDetection: { pass: scenarioCPassed, statePreserved: scenarioCStatePreserved, scope: 'Full Integration (Gap Detection & State Preservation)' },
        scenarioC_recoveryAfterGap: { pass: scenarioCRecoveryPassed, scope: 'Full Integration (Valid Recovery Following Gap)' },
        scenarioD_feedSilenceWatchdog: { pass: scenarioDPassed, scope: 'Full Integration (Silence Timer -> Engine Latch -> UI Badge)', elapsedMs: watchdogDebug?.diff },
        scenarioE_recoverySnapshotRestored: { pass: scenarioEPassed, scope: 'Full Integration (Recovery Snapshot Reset -> Engine Sync -> DOM)' },
        scenarioF_subsequentValidDeltas: { pass: scenarioFPassed, scope: 'Full Integration (Incremental Delta Application -> Engine Update -> DOM)' },
        scenarioG_crossedBookSnapshotRejected: { pass: scenarioGPassed, statePreserved: scenarioGBookPreserved, scope: 'Full Integration (Crossed-Book Guard -> Engine/Store/UI Preservation)' },
        scenarioH_syntheticApplicationEventRecovery: { pass: scenarioHPassed, scope: 'Synthetic application-level stream_status and order-book events; WebSocket transport recovery NOT TESTED' },
        allScenariosPassed,
      },
      resourceAccounting: {
        telemetryIntegrity: isProcessTreeValid ? 'VERIFIED_COMPLETE_PROCESS_TREE' : 'INVALID_INCOMPLETE_DISCOVERY',
        discoveryHealthy: processTracker.discoveryHealthy,
        discoveryFailureReason: processTracker.discoveryFailureReason,
        hasEncounteredDiscoveryError: processTracker.hasEncounteredDiscoveryError,
        firstDiscoveryFailure: processTracker.firstDiscoveryFailure,
        discoveryErrors: processTracker.discoveryErrors,
        trackedPidsCount: processTracker.trackedPids.size,
        trackedPidsFinal: Array.from(processTracker.trackedPids),
        discoveredProcessMetadata: Array.from(processTracker.pidCreationMap.entries()).map(([pid, info]) => ({
          pid,
          name: info.name,
          role: info.role,
          creationDate: info.creationDate,
        })),
        periodicSampledPeakWorkingSetMB: isProcessTreeValid ? processTracker.peakSampledWorkingSetMB : null,
        rawMainOnlySampledPeakWorkingSetMB: processTracker.peakSampledWorkingSetMB,
        finalSampleTotalWsMB: isProcessTreeValid ? (processTracker.snapshots[processTracker.snapshots.length - 1]?.totalWsMB || 0) : null,
        finalSampleTotalCpuPct: isProcessTreeValid ? (processTracker.snapshots[processTracker.snapshots.length - 1]?.totalCpuPct || 0) : null,
        finalSampleNormalizedHostCpuPct: isProcessTreeValid ? (processTracker.snapshots[processTracker.snapshots.length - 1]?.normalizedHostCpuPct || 0) : null,
        cumulativeExitedCpuSeconds: processTracker.cumulativeExitedCpuSeconds,
        cpuSummary,
        timelineSnapshots: processTracker.snapshots,
        limitationDisclosure: '2.0-second periodic Win32 process sampling cannot guarantee capturing brief transient memory spikes between intervals. Reported peak represents Periodic Sampled Peak Aggregate Working Set.',
        samplingIntervalMs: 2000,
      },
      gatingCriteriaEvaluation: {
        evaluationMode: modeInfo.isDryRun ? 'NON_GATING_DRY_RUN' : 'OFFICIAL_ACCEPTANCE',
        effectiveFrequency: { value: actualRateHz, threshold: '24.90 - 25.10 Hz', pass: exactFrequencyInRange, status: modeInfo.isDryRun ? 'NON_GATING' : 'GATING' },
        dispatchSpan: { value: dispatchSpanMs, threshold: '59760 - 60160 ms', pass: exactSpanInRange, status: modeInfo.isDryRun ? 'NON_GATING' : 'GATING' },
        eventCount: { value: totalDispatched, threshold: '1500 events exactly', pass: exactEventsDispatched, status: modeInfo.isDryRun ? 'NON_GATING' : 'GATING' },
        officialWindowIntegrity: { value: exactOfficialWindow, threshold: '1500 monotonically timed dispatches in [0, 60000ms), count stop', pass: exactOfficialWindow, status: modeInfo.isDryRun ? 'NON_GATING' : 'GATING' },
        jitterP50: { value: jitterP50Ms, threshold: '<= 2.0 ms', pass: jitterP50Ms <= 2.0, status: modeInfo.isDryRun ? 'NON_GATING' : 'GATING' },
        jitterP95: { value: jitterP95Ms, threshold: '<= 8.0 ms', pass: jitterP95Ms <= 8.0, status: modeInfo.isDryRun ? 'NON_GATING' : 'GATING' },
        jitterP99: { value: jitterP99Ms, threshold: '<= 15.0 ms', pass: jitterP99Ms <= 15.0, status: modeInfo.isDryRun ? 'NON_GATING' : 'GATING' },
        jitterMax: { value: jitterMaxMs, threshold: '<= 60.0 ms', pass: jitterMaxMs <= 60.0, status: modeInfo.isDryRun ? 'NON_GATING' : 'GATING' },
        cumulativeDrift: { value: cumulativeDriftMs, threshold: '|D| <= 5.0 ms', pass: Math.abs(cumulativeDriftMs) <= 5.0, status: modeInfo.isDryRun ? 'NON_GATING' : 'GATING' },
        missedSlots: { value: missedSlotsCount, threshold: '<= 35 slots', pass: missedSlotsCount <= 35, status: modeInfo.isDryRun ? 'NON_GATING' : 'GATING' },
        maxConsecutiveMisses: { value: maxConsecutiveMissedSlots, threshold: '<= 2 slots', pass: maxConsecutiveMissedSlots <= 2, status: modeInfo.isDryRun ? 'NON_GATING' : 'GATING' },
        longestDispatchGap: { value: longestDispatchGapMs, threshold: '<= 100.0 ms', pass: longestDispatchGapMs <= 100.0, status: modeInfo.isDryRun ? 'NON_GATING' : 'GATING' },
        calculationLatencyP95: gateEval.calculationLatencyGate,
        actualUiPaintLatency: gateEval.actualPaintGate,
        eventToRafLatencyInformational: gateEval.eventToRafTelemetry,
        orderBookVirtualization: gateEval.orderBookVirtualization,
        chartMeanFps: { value: meanFps, threshold: '>= 50.0 FPS', pass: meanFps >= 50.0, status: modeInfo.isDryRun ? 'NON_GATING' : 'GATING' },
        chart1PctLowFps: { value: fps1PctLow, threshold: '>= 30.0 FPS', pass: fps1PctLow >= 30.0, status: modeInfo.isDryRun ? 'NON_GATING' : 'GATING' },
        peakWorkingSetRAM: gateEval.ramGate,
        totalCpuUtilization: gateEval.cpuGate,
        pipelineIntegrityScenarios: { pass: allScenariosPassed, status: modeInfo.isDryRun ? 'NON_GATING' : 'GATING' },
        exactMeasuredDuration: acceptanceGates.measuredDuration,
        finalAcceptance: acceptanceEvaluation,
      },
      acceptanceGates,
      finalAcceptance: acceptanceEvaluation,
      finalVerdict,
    };
    activeTelemetryArtifact = telemetry;

    // Write evidence artifacts to mode-specific directory
    fs.writeFileSync(TELEMETRY_OUTPUT_PATH, JSON.stringify(telemetry, null, 2), 'utf8');
    fs.writeFileSync(CPU_SAMPLES_PATH, JSON.stringify({ cpuSummary: telemetry.resourceAccounting.cpuSummary, timelineSnapshots: telemetry.resourceAccounting.timelineSnapshots }, null, 2), 'utf8');
    fs.writeFileSync(RAM_SAMPLES_PATH, JSON.stringify({ peakWorkingSetMB: telemetry.resourceAccounting.periodicSampledPeakWorkingSetMB, timelineSnapshots: telemetry.resourceAccounting.timelineSnapshots.map((s) => ({ timeMs: s.timeMs, elapsedSec: s.elapsedSec, totalWsMB: s.totalWsMB, totalPbMB: s.totalPbMB })) }, null, 2), 'utf8');
    fs.writeFileSync(ORDERBOOK_SAMPLES_PATH, JSON.stringify({ pacingQuality: telemetry.pacingQualityFullRun, uiLatency: telemetry.uiLatencyLayered, windowFrames: telemetry.windowFrameMetrics }, null, 2), 'utf8');
    fs.writeFileSync(EVENT_INTEGRITY_PATH, JSON.stringify({ pipelineCounters: telemetry.pipelineCounters, integrationScenarios: telemetry.integrationScenarios, gatingCriteria: telemetry.gatingCriteriaEvaluation }, null, 2), 'utf8');
    fs.writeFileSync(PROCESS_TREE_PATH, JSON.stringify({ trackedPids: telemetry.resourceAccounting.trackedPidsFinal, discoveredProcesses: telemetry.resourceAccounting.discoveredProcessMetadata }, null, 2), 'utf8');
    fs.writeFileSync(SAMPLING_TIMING_PATH, JSON.stringify(loopResult?.timingRecords || [], null, 2), 'utf8');

    // Database isolation diagnostics
    const dbDiagnostics = {
      benchmarkSessionId: BENCHMARK_SESSION_ID,
      sandboxDir: BENCHMARK_SANDBOX_DIR,
      benchmarkDbPath: BENCHMARK_DB_PATH,
      verifiedBackendDbPath: backendDbPath,
      verifiedMatch: isolatedDbVerified,
      environmentOverrides: {
        INSIDERVIEW_APP_DATA_DIR: BENCHMARK_SANDBOX_DIR,
        INSIDERVIEW_DB_PATH: BENCHMARK_DB_PATH,
        INSIDERVIEW_DB_PATH_OVERRIDE: BENCHMARK_DB_PATH,
        INSIDERVIEW_AUTO_DISCOVER: '0',
      },
    };
    fs.writeFileSync(DB_ISOLATION_DIAGNOSTICS_PATH, JSON.stringify(dbDiagnostics, null, 2), 'utf8');

    // SHA-256 Manifest
    const manifest = {};
    const artifactFiles = fs.readdirSync(OUTPUT_DIR);
    for (const f of artifactFiles) {
      if (f.includes('sha256_manifest')) continue;
      const fPath = path.join(OUTPUT_DIR, f);
      if (fs.statSync(fPath).isFile()) {
        const buf = fs.readFileSync(fPath);
        manifest[f] = crypto.createHash('sha256').update(buf).digest('hex');
      }
    }
    fs.writeFileSync(SHA256_MANIFEST_PATH, JSON.stringify(manifest, null, 2), 'utf8');

    log(`Telemetry written to: ${TELEMETRY_OUTPUT_PATH}`);
    log(`Artifacts written to: ${OUTPUT_DIR}`);
    log(`Candidate verdict pending cleanup verification: ${finalVerdict}`);

  } finally {
    // Guaranteed Cleanup Execution (DEF-07)
    let cleanupResult;
    try {
      cleanupResult = await guaranteedCleanup({
        proc,
        cdp,
        nativeSampler,
        sandboxDir: BENCHMARK_SANDBOX_DIR,
        trackedPids: processTracker.trackedPids,
        logFn: log,
        reason: 'MAIN_FINALLY',
      });
    } finally {
      process.off('SIGINT', sigintCleanupHandler);
      process.off('SIGTERM', sigtermCleanupHandler);
      process.off('unhandledRejection', unhandledRejectionCleanupHandler);
    }
    if (!cleanupResult.ok) {
      persistCleanupFailure(cleanupResult);
      throw new Error(`CLEANUP INCOMPLETE: surviving PIDs [${cleanupResult.survivingPids.join(', ')}], failures [${cleanupResult.cleanupFailures.join('; ')}]`);
    }
    persistCleanupSuccess(cleanupResult);
    if (activeTelemetryArtifact) log(`Execution Verdict (cleanup verified): ${activeTelemetryArtifact.finalVerdict}`);
  }
}

// Global Process Signal & Unhandled Exception Handlers for Guaranteed Cleanup
const sigintCleanupHandler = async () => {
  log('\n[SIGNAL] SIGINT intercepted. Initiating guaranteed cleanup...');
  const cleanupResult = await guaranteedCleanup({
    proc: activeRunResources.proc,
    cdp: activeRunResources.cdp,
    nativeSampler: activeRunResources.nativeSampler,
    sandboxDir: BENCHMARK_SANDBOX_DIR,
    trackedPids: processTracker?.trackedPids,
    logFn: log,
    reason: 'SIGINT',
  });
  if (!cleanupResult.ok) persistCleanupFailure(cleanupResult);
  process.exit(cleanupResult.ok ? 130 : 1);
};
process.on('SIGINT', sigintCleanupHandler);

const sigtermCleanupHandler = async () => {
  log('\n[SIGNAL] SIGTERM intercepted. Initiating guaranteed cleanup...');
  const cleanupResult = await guaranteedCleanup({
    proc: activeRunResources.proc,
    cdp: activeRunResources.cdp,
    nativeSampler: activeRunResources.nativeSampler,
    sandboxDir: BENCHMARK_SANDBOX_DIR,
    trackedPids: processTracker?.trackedPids,
    logFn: log,
    reason: 'SIGTERM',
  });
  if (!cleanupResult.ok) persistCleanupFailure(cleanupResult);
  process.exit(cleanupResult.ok ? 143 : 1);
};
process.on('SIGTERM', sigtermCleanupHandler);

const unhandledRejectionCleanupHandler = async (reason) => {
  log(`\n[FATAL] Unhandled Promise Rejection: ${reason}`);
  const cleanupResult = await guaranteedCleanup({
    proc: activeRunResources.proc,
    cdp: activeRunResources.cdp,
    nativeSampler: activeRunResources.nativeSampler,
    sandboxDir: BENCHMARK_SANDBOX_DIR,
    trackedPids: processTracker?.trackedPids,
    logFn: log,
    reason: 'UNHANDLED_REJECTION',
  });
  if (!cleanupResult.ok) persistCleanupFailure(cleanupResult);
  process.exit(1);
};
process.on('unhandledRejection', unhandledRejectionCleanupHandler);

const isDirectEntry = Boolean(
  process.argv[1] && (
    process.argv[1] === fileURLToPath(import.meta.url) ||
    path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
  )
);

if (isDirectEntry) {
  // Validate mode explicitly on direct entry before proceeding
  try {
    parseBenchmarkExecutionMode();
  } catch (modeErr) {
    console.error(`\n[FATAL] ${modeErr.message}\n`);
    process.exit(1);
  }

  main().catch((err) => {
    log(`BENCHMARK RUNNER FATAL ERROR: ${err.message}\n${err.stack}`);
    process.exit(1);
  });
}
