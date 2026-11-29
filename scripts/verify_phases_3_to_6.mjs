/**
 * INSIDERVIEW DESKTOP — COMPLETE RUNTIME VERIFICATION (ALL PHASES 1-6)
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
const CDP_PORT = 9225;
const TEMP_USER_DATA = path.join(process.env.TEMP || 'C:\\Temp', 'insiderview-concurrency-full');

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

async function main() {
  fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
  log('Starting Complete Runtime Verification for Concurrency Fix...');

  // 1. Ensure Vite is running on 5173
  let viteRunning = false;
  try {
    const res = await fetch('http://127.0.0.1:5173');
    if (res.ok) viteRunning = true;
  } catch {}

  let viteProc = null;
  if (!viteRunning) {
    log('Starting Vite server on 127.0.0.1:5173...');
    const viteBin = path.join(PROJECT_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
    viteProc = spawn(process.execPath, [viteBin, '--host', '127.0.0.1', '--port', '5173'], {
      cwd: PROJECT_ROOT,
      stdio: 'ignore',
    });
    const viteDeadline = Date.now() + 15000;
    while (Date.now() < viteDeadline) {
      try {
        const res = await fetch('http://127.0.0.1:5173');
        if (res.ok) {
          log('Vite server ready on http://127.0.0.1:5173');
          break;
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  // 2. Launch Electron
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

  let http500ErrorCount = 0;
  electronProc.stderr.on('data', (d) => {
    const msg = d.toString('utf8').trim();
    if (msg.includes('ERROR') || msg.includes('Error:')) {
      log(`[Electron Stderr] ${msg}`);
      if (msg.includes('500') || msg.includes('workspace:save') || msg.includes('Internal server error')) {
        http500ErrorCount++;
      }
    }
  });

  // 3. Connect CDP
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

  if (!cdp) throw new Error('CDP connection timeout');

  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');

  // Phase 1: Auth check & Dismiss legacy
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
      setVal('[data-testid="register-name-input"]', 'Full Verification User');
      setVal('[data-testid="register-email-input"]', 'full_test_${Date.now()}@test.local');
      setVal('[data-testid="register-password-input"]', 'FullPass2026!');
      setVal('[data-testid="register-confirm-input"]', 'FullPass2026!');
      const terms = document.querySelector('[data-testid="register-terms-checkbox"]');
      if (terms && !terms.checked) terms.click();
      document.querySelector('[data-testid="register-submit-btn"]')?.click();
    })()`);
    await new Promise((r) => setTimeout(r, 2000));
  }
  await cdp.eval(`document.querySelector('[data-testid="dismiss-legacy-btn"]')?.click()`);
  await new Promise((r) => setTimeout(r, 1500));
  await cdp.captureScreenshot('phase1_startup.png');

  // Phase 2: Rapid Zoom Burst
  log('Executing Phase 2: Rapid Zoom Bursts...');
  for (let burst = 1; burst <= 5; burst++) {
    for (let i = 0; i < 30; i++) {
      await cdp.mouseWheel(600, 400, 0, i % 2 === 0 ? -120 : 120);
      await new Promise((r) => setTimeout(r, 10));
    }
    await new Promise((r) => setTimeout(r, 1100)); // allow trailing debounce save
  }
  await cdp.captureScreenshot('phase2_zoom_burst.png');

  // Phase 3: Horizontal Pan & Scrolling
  log('Executing Phase 3: Horizontal Pan Drag...');
  for (let i = 0; i < 4; i++) {
    await cdp.drag(800, 400, 300, 400, 10);
    await new Promise((r) => setTimeout(r, 100));
    await cdp.drag(300, 400, 800, 400, 10);
    await new Promise((r) => setTimeout(r, 1100));
  }
  await cdp.captureScreenshot('phase3_horizontal_pan.png');

  // Phase 4: Symbol & Timeframe Switching
  log('Executing Phase 4: Symbol & Timeframe Switching...');
  const pairs = [
    { sym: 'ETHUSDT', tf: '15m' },
    { sym: 'BTCUSDT', tf: '4h' },
    { sym: 'ETHUSDT', tf: '1h' },
    { sym: 'BTCUSDT', tf: '1h' },
  ];
  for (const p of pairs) {
    // Zoom slightly
    await cdp.mouseWheel(600, 400, 0, -120);
    await new Promise((r) => setTimeout(r, 40));
    // Switch symbol and timeframe
    await cdp.eval(`(() => {
      const store = window.__INSIDERVIEW_APP_STORE__?.getState?.();
      if (store) {
        store.setSelectedSymbol(${JSON.stringify(p.sym)});
        store.setActiveTimeframe(${JSON.stringify(p.tf)});
      }
    })()`);
    await new Promise((r) => setTimeout(r, 1500));
  }
  await cdp.captureScreenshot('phase4_symbol_switch.png');

  // Phase 5: Reload & Viewport Restoration
  log('Executing Phase 5: Viewport Restoration after Reload...');
  // Zoom into specific range
  for (let i = 0; i < 8; i++) {
    await cdp.mouseWheel(600, 400, 0, -120);
    await new Promise((r) => setTimeout(r, 20));
  }
  await new Promise((r) => setTimeout(r, 1500)); // wait for debounce save

  const preReloadRange = await cdp.eval(`(() => {
    const ctrl = window.__INSIDERVIEW_CHART_CTRL__;
    return ctrl?.getVisibleLogicalRange?.();
  })()`);
  log(`Pre-reload range: ${JSON.stringify(preReloadRange)}`);

  log('Reloading page...');
  await cdp.send('Page.reload');
  await new Promise((r) => setTimeout(r, 3500));

  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');

  const postReloadRange = await cdp.eval(`(() => {
    const ctrl = window.__INSIDERVIEW_CHART_CTRL__;
    return ctrl?.getVisibleLogicalRange?.();
  })()`);
  log(`Post-reload range: ${JSON.stringify(postReloadRange)}`);
  await cdp.captureScreenshot('phase5_reload_restoration.png');

  // Phase 6: Final screenshot
  await cdp.captureScreenshot('phase6_final_state.png');

  log(`Verification complete. HTTP 500 error count: ${http500ErrorCount}`);

  const metrics = {
    timestamp: new Date().toISOString(),
    http500ErrorCount,
    preReloadRange,
    postReloadRange,
    restorationSuccess: Boolean(postReloadRange && Math.abs(postReloadRange.from - (preReloadRange?.from ?? 0)) < 15),
    status: http500ErrorCount === 0 ? 'PASSED' : 'FAILED',
  };
  fs.writeFileSync(METRICS_PATH, JSON.stringify(metrics, null, 2), 'utf8');

  cdp.close();
  electronProc.kill('SIGTERM');
  if (viteProc) viteProc.kill('SIGTERM');
  process.exit(http500ErrorCount === 0 ? 0 : 1);
}

main().catch((err) => {
  log(`Error: ${err.stack || err.message}`);
  process.exit(1);
});
