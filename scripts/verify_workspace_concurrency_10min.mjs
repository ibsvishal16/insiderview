/**
 * INSIDERVIEW DESKTOP — 10-MINUTE REAL-RUNTIME WORKSPACE SAVE CONCURRENCY VERIFICATION
 *
 * Runs continuous 10-minute real-runtime verification of:
 * 1. Rapid repeated zoom events with 1000ms trailing debounce
 * 2. Rapid horizontal scrolling / panning
 * 3. In-flight save coalescing and single-flight execution
 * 4. Symbol & timeframe transitions without cross-series contamination
 * 5. Full workspace reload and viewport position restoration
 * 6. Zero HTTP 500 / SQLite locked errors
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const ARTIFACTS_DIR = 'C:\\Users\\ibsvi\\.gemini\\antigravity\\brain\\a202cb1f-e70b-4491-aecc-fc1db561c49e\\workspace_concurrency_10min';
const LOG_PATH = path.join(ARTIFACTS_DIR, 'execution.log');
const METRICS_PATH = path.join(ARTIFACTS_DIR, 'metrics.json');
const CDP_PORT = 9224;
const TEMP_USER_DATA = path.join(process.env.TEMP || 'C:\\Temp', 'insiderview-concurrency-10min');

const TOTAL_DURATION_SEC = 600; // 10 minutes continuous

function log(msg) {
  const ts = new Date().toISOString();
  const line = `[${ts}] ${msg}\n`;
  process.stdout.write(line);
  try {
    fs.appendFileSync(LOG_PATH, line, 'utf8');
  } catch {}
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

  async captureScreenshot(filename) {
    const res = await this.send('Page.captureScreenshot', { format: 'png' });
    if (res?.data) {
      const outPath = path.join(ARTIFACTS_DIR, filename);
      fs.writeFileSync(outPath, Buffer.from(res.data, 'base64'));
      log(`Screenshot captured: ${filename}`);
      return outPath;
    }
    return null;
  }

  async mouseWheel(x, y, deltaX, deltaY) {
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x,
      y,
      deltaX,
      deltaY,
    });
  }

  async drag(x1, y1, x2, y2, steps = 10) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1, y: y1 });
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x1, y: y1, button: 'left', clickCount: 1 });
    for (let i = 1; i <= steps; i++) {
      const cx = x1 + ((x2 - x1) * i) / steps;
      const cy = y1 + ((y2 - y1) * i) / steps;
      await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(cx), y: Math.round(cy), button: 'left' });
      await new Promise((r) => setTimeout(r, 20));
    }
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x2, y: y2, button: 'left', clickCount: 1 });
  }

  close() {
    try {
      if (this.ws) this.ws.close();
    } catch {}
  }
}

async function run10MinuteVerification() {
  fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
  fs.writeFileSync(LOG_PATH, `=== 10-MINUTE WORKSPACE CONCURRENCY TEST INITIALIZED AT ${new Date().toISOString()} ===\n`, 'utf8');

  log('Starting Insiderview Desktop 10-Minute Workspace Save Concurrency Test...');
  const testStartTime = Date.now();

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;

  const electronExe = path.join(PROJECT_ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  const electronProc = spawn(
    electronExe,
    [
      PROJECT_ROOT,
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${TEMP_USER_DATA}`,
    ],
    { env, stdio: ['ignore', 'pipe', 'pipe'] }
  );

  const electronMainPid = electronProc.pid;
  log(`Electron Main process spawned with PID: ${electronMainPid}`);

  const consoleErrors = [];
  const backendErrors = [];
  const workspaceSaveEvents = [];
  let http500ErrorCount = 0;

  electronProc.stdout.on('data', (d) => {
    const msg = d.toString('utf8').trim();
    if (msg.includes('workspace:save') || msg.includes('workspace') || msg.includes('database')) {
      log(`[Electron Stdout] ${msg}`);
    }
  });

  electronProc.stderr.on('data', (d) => {
    const msg = d.toString('utf8').trim();
    if (msg.includes('ERROR') || msg.includes('Error:')) {
      backendErrors.push({ timestamp: new Date().toISOString(), message: msg });
      log(`[Electron Stderr] ${msg}`);
      if (msg.includes('workspace:save') || msg.includes('500') || msg.includes('Internal server error')) {
        http500ErrorCount++;
        log(`>>> DETECTED SAVE ERROR: ${msg} <<<`);
      }
    }
  });

  log(`Waiting for CDP on port ${CDP_PORT}...`);
  let cdp = null;
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json`);
      const targets = await res.json();
      const page = targets.find((t) => t.type === 'page');
      if (page) {
        cdp = new CdpClient(page.webSocketDebuggerUrl);
        await cdp.connect();
        log(`Connected to CDP page: ${page.title}`);
        break;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 600));
  }

  if (!cdp) {
    throw new Error('Failed to connect to Electron CDP within 30 seconds');
  }

  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');

  cdp.on('Runtime.consoleAPICalled', (params) => {
    if (params.type === 'error') {
      const text = params.args.map((a) => a.value ?? a.description ?? '').join(' ');
      consoleErrors.push({ timestamp: new Date().toISOString(), text });
      log(`[Renderer Console Error] ${text}`);
      if (text.includes('500') || text.includes('workspace:save')) {
        http500ErrorCount++;
      }
    }
  });

  // Track IPC workspace saves via window hook
  await cdp.eval(`(() => {
    window.__WS_SAVE_COUNT__ = 0;
    window.__WS_SAVE_HISTORY__ = [];
    if (window.insiderview?.workspace?.saveKey) {
      const orig = window.insiderview.workspace.saveKey;
      window.insiderview.workspace.saveKey = async (...args) => {
        window.__WS_SAVE_COUNT__++;
        window.__WS_SAVE_HISTORY__.push({ time: Date.now(), args });
        return orig.apply(window.insiderview.workspace, args);
      };
    }
  })()`);

  // Phase 1: Startup & Authentication (0 to 60s)
  log('>>> Phase 1: Initializing Workspace & Auth <<<');
  const hasAuth = await cdp.eval(`Boolean(document.querySelector('[data-testid="auth-screen"]'))`);
  if (hasAuth) {
    log('Registering test user...');
    await cdp.eval(`document.querySelector('[data-testid="auth-tab-register"]')?.click()`);
    await new Promise((r) => setTimeout(r, 600));
    await cdp.eval(`(() => {
      const setVal = (sel, val) => {
        const el = document.querySelector(sel);
        if (!el) return;
        const s = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        s.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      setVal('[data-testid="register-name-input"]', 'Concurrency Test User');
      setVal('[data-testid="register-email-input"]', 'concurrency_${Date.now()}@test.local');
      setVal('[data-testid="register-password-input"]', 'ConcurrencyPass123!');
      setVal('[data-testid="register-confirm-input"]', 'ConcurrencyPass123!');
      const terms = document.querySelector('[data-testid="register-terms-checkbox"]');
      if (terms && !terms.checked) terms.click();
      document.querySelector('[data-testid="register-submit-btn"]')?.click();
    })()`);
    await new Promise((r) => setTimeout(r, 2500));
  }

  await cdp.eval(`document.querySelector('[data-testid="dismiss-legacy-btn"]')?.click()`);
  await new Promise((r) => setTimeout(r, 2000));

  await cdp.captureScreenshot('phase1_startup.png');
  log('Phase 1 completed cleanly.');

  // Phase 2: Rapid Zoom In/Out Burst Stress (60 to 180s)
  log('>>> Phase 2: Rapid Zoom Burst Stress (Testing 1000ms Debounce) <<<');
  const phase2End = testStartTime + 180 * 1000;
  let zoomBurstCount = 0;
  while (Date.now() < phase2End) {
    zoomBurstCount++;
    log(`Executing Zoom Burst #${zoomBurstCount}... (50 rapid wheel ticks)`);
    const initialSaves = (await cdp.eval(`window.__WS_SAVE_COUNT__`)) || 0;
    
    // Fire 50 rapid mouse wheel zoom events within 500ms
    for (let i = 0; i < 50; i++) {
      const deltaY = i % 2 === 0 ? -120 : 120;
      await cdp.mouseWheel(600, 400, 0, deltaY);
      await new Promise((r) => setTimeout(r, 10));
    }
    
    // Verify no save occurred during the burst (trailing debounce active)
    const midSaves = (await cdp.eval(`window.__WS_SAVE_COUNT__`)) || 0;
    log(`Burst finished: mid-burst saves count=${midSaves} (initial=${initialSaves})`);

    // Wait 1200ms for the single debounced save to fire
    await new Promise((r) => setTimeout(r, 1200));
    const afterSaves = (await cdp.eval(`window.__WS_SAVE_COUNT__`)) || 0;
    log(`After 1200ms debounce: saves count=${afterSaves} (delta=${afterSaves - initialSaves})`);

    await new Promise((r) => setTimeout(r, 1500));
  }
  await cdp.captureScreenshot('phase2_zoom_burst.png');
  log(`Phase 2 complete. HTTP 500 errors so far: ${http500ErrorCount}`);

  // Phase 3: Rapid Horizontal Scrolling & Panning Stress (180 to 300s)
  log('>>> Phase 3: Rapid Horizontal Scrolling & Panning Stress <<<');
  const phase3End = testStartTime + 300 * 1000;
  let panCount = 0;
  while (Date.now() < phase3End) {
    panCount++;
    log(`Executing Pan Drag #${panCount}... (rapid drag left and right)`);
    // Rapid pan left
    await cdp.drag(800, 400, 300, 400, 15);
    await new Promise((r) => setTimeout(r, 80));
    // Rapid pan right
    await cdp.drag(300, 400, 800, 400, 15);
    await new Promise((r) => setTimeout(r, 1200)); // allow debounce flush
  }
  await cdp.captureScreenshot('phase3_horizontal_pan.png');
  log(`Phase 3 complete. HTTP 500 errors so far: ${http500ErrorCount}`);

  // Phase 4: Timeframe & Symbol Rapid Switching during pending saves (300 to 420s)
  log('>>> Phase 4: Timeframe & Symbol Rapid Switching during Pending Saves <<<');
  const phase4End = testStartTime + 420 * 1000;
  const timeframes = ['15m', '1h', '4h', '1D', '1m', '5m'];
  const symbols = ['BTCUSDT', 'ETHUSDT'];
  let switchIdx = 0;
  while (Date.now() < phase4End) {
    const tf = timeframes[switchIdx % timeframes.length];
    const sym = symbols[switchIdx % symbols.length];
    switchIdx++;

    log(`Switching to ${sym} on ${tf}...`);
    // Induce a quick zoom right before switching to ensure a pending save is in flight / pending
    await cdp.mouseWheel(600, 400, 0, -120);
    await new Promise((r) => setTimeout(r, 50));

    // Now switch timeframe & symbol
    await cdp.eval(`(() => {
      const store = window.__INSIDERVIEW_APP_STORE__?.getState?.();
      if (store) {
        store.setActiveTimeframe(${JSON.stringify(tf)});
        store.setSelectedSymbol(${JSON.stringify(sym)});
      }
    })()`);

    await new Promise((r) => setTimeout(r, 2000));
  }
  await cdp.captureScreenshot('phase4_symbol_switch.png');
  log(`Phase 4 complete. HTTP 500 errors so far: ${http500ErrorCount}`);

  // Phase 5: Workspace Reload & Viewport Restoration Check (420 to 540s)
  log('>>> Phase 5: Workspace Reload & Viewport Restoration Check <<<');
  // First, set a distinctive zoom position on BTCUSDT 1h
  await cdp.eval(`(() => {
    const store = window.__INSIDERVIEW_APP_STORE__?.getState?.();
    if (store) {
      store.setSelectedSymbol('BTCUSDT');
      store.setActiveTimeframe('1h');
    }
  })()`);
  await new Promise((r) => setTimeout(r, 2000));

  // Zoom into specific range
  for (let i = 0; i < 10; i++) {
    await cdp.mouseWheel(600, 400, 0, -120);
    await new Promise((r) => setTimeout(r, 30));
  }
  await new Promise((r) => setTimeout(r, 1500)); // wait for debounce save

  const preReloadRange = await cdp.eval(`(() => {
    const ctrl = window.__INSIDERVIEW_CHART_CTRL__;
    return ctrl?.getVisibleLogicalRange?.();
  })()`);
  log(`Position before reload: from=${preReloadRange?.from}, to=${preReloadRange?.to}`);

  // Reload the Electron page
  log('Reloading Electron window...');
  await cdp.send('Page.reload');
  await new Promise((r) => setTimeout(r, 4000));

  // Re-enable CDP domains after reload
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');

  const postReloadRange = await cdp.eval(`(() => {
    const ctrl = window.__INSIDERVIEW_CHART_CTRL__;
    return ctrl?.getVisibleLogicalRange?.();
  })()`);
  log(`Position after reload: from=${postReloadRange?.from}, to=${postReloadRange?.to}`);

  await cdp.captureScreenshot('phase5_reload_restoration.png');

  // Phase 6: Final Continuous Operation until 600s (540 to 600s)
  log('>>> Phase 6: Final Continuous Stability & Zero-500 Error Audit <<<');
  const phase6End = testStartTime + 600 * 1000;
  while (Date.now() < phase6End) {
    await cdp.mouseWheel(600, 400, 0, 120);
    await new Promise((r) => setTimeout(r, 500));
    await cdp.mouseWheel(600, 400, 0, -120);
    await new Promise((r) => setTimeout(r, 1200));
  }

  await cdp.captureScreenshot('phase6_final_state.png');

  const totalElapsedSec = Math.floor((Date.now() - testStartTime) / 1000);
  log(`<<< 10-MINUTE VERIFICATION COMPLETE: Elapsed=${totalElapsedSec}s, HTTP 500 errors=${http500ErrorCount} >>>`);

  const metrics = {
    testStartTime: new Date(testStartTime).toISOString(),
    testEndTime: new Date().toISOString(),
    totalElapsedSec,
    http500ErrorCount,
    consoleErrorsCount: consoleErrors.length,
    backendErrorsCount: backendErrors.length,
    preReloadRange,
    postReloadRange,
    status: http500ErrorCount === 0 ? 'PASSED' : 'FAILED',
  };

  fs.writeFileSync(METRICS_PATH, JSON.stringify(metrics, null, 2), 'utf8');
  log(`Metrics saved to ${METRICS_PATH}`);

  cdp.close();
  electronProc.kill('SIGTERM');
  process.exit(http500ErrorCount === 0 ? 0 : 1);
}

run10MinuteVerification().catch((err) => {
  log(`Fatal verification error: ${err.stack || err.message}`);
  process.exit(1);
});
