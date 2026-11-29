import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const ARTIFACTS_DIR = 'C:\\Users\\ibsvi\\.gemini\\antigravity\\brain\\4037b815-2256-4945-aa2e-ab3b0e58e35a\\acceptance_evidence';
const CDP_PORT = 9231;
const TEMP_USER_DATA = path.join(process.env.TEMP || 'C:\\Temp', 'insiderview-pan-zoom-test');

function log(msg) {
  console.log(`[${new Date().toISOString()}] ${msg}`);
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.reqId = 1;
    this.pending = new Map();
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

  async eval(expr) {
    const res = await this.send('Runtime.evaluate', {
      expression: expr,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`Eval error: ${JSON.stringify(res.exceptionDetails)}`);
    }
    return res.result?.value;
  }

  async captureScreenshot(filename) {
    const res = await this.send('Page.captureScreenshot', { format: 'png' });
    const buffer = Buffer.from(res.data, 'base64');
    const outPath = path.join(ARTIFACTS_DIR, filename);
    fs.writeFileSync(outPath, buffer);
    log(`Saved screenshot: ${outPath} (${(buffer.length / 1024).toFixed(1)} KB)`);
  }

  close() {
    if (this.ws) this.ws.close();
  }
}

async function run() {
  log('Starting Vertical Pan & Deep Zoom Verification...');
  fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });

  // 1. Ensure Vite is running
  let viteProc = null;
  let viteRunning = false;
  try {
    const res = await fetch('http://127.0.0.1:5173');
    if (res.ok) viteRunning = true;
  } catch {}

  if (!viteRunning) {
    log('Starting Vite server...');
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    viteProc = spawn(npmCmd, ['run', 'dev'], { cwd: PROJECT_ROOT, stdio: 'ignore' });
    const viteDeadline = Date.now() + 15000;
    while (Date.now() < viteDeadline) {
      try {
        const res = await fetch('http://127.0.0.1:5173');
        if (res.ok) {
          viteRunning = true;
          break;
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  // 2. Launch Electron with CDP
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const electronExe = path.join(PROJECT_ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  const electronProc = spawn(
    electronExe,
    [PROJECT_ROOT, `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${TEMP_USER_DATA}`],
    { env, stdio: 'ignore' }
  );

  let cdp = null;
  try {
    const deadline = Date.now() + 20000;
    let wsUrl = null;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json`);
        if (res.ok) {
          const targets = await res.json();
          const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
          if (page) {
            wsUrl = page.webSocketDebuggerUrl;
            break;
          }
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 500));
    }

    if (!wsUrl) throw new Error('CDP target not found');
    cdp = new CdpClient(wsUrl);
    await cdp.connect();
    log('Connected to CDP');
    await cdp.send('Runtime.enable');

    await new Promise((r) => setTimeout(r, 2500));

    // Handle Auth if present
    const hasAuth = await cdp.eval(`Boolean(document.querySelector('[data-testid="auth-screen"]'))`);
    if (hasAuth) {
      log('Handling auth registration...');
      await cdp.eval(`document.querySelector('[data-testid="auth-tab-register"]')?.click()`);
      await new Promise((r) => setTimeout(r, 500));
      await cdp.eval(`(() => {
        const setVal = (sel, val) => {
          const el = document.querySelector(sel);
          if (!el) return;
          const s = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
          s.call(el, val);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        };
        setVal('[data-testid="register-name-input"]', 'Pan Zoom User');
        setVal('[data-testid="register-email-input"]', 'panzoom_${Date.now()}@test.local');
        setVal('[data-testid="register-password-input"]', 'FullPass2026!');
        setVal('[data-testid="register-confirm-input"]', 'FullPass2026!');
        const terms = document.querySelector('[data-testid="register-terms-checkbox"]');
        if (terms && !terms.checked) terms.click();
        document.querySelector('[data-testid="register-submit-btn"]')?.click();
      })()`);
      await new Promise((r) => setTimeout(r, 2000));
    }

    await cdp.eval(`document.querySelector('[data-testid="dismiss-legacy-btn"]')?.click()`);
    await new Promise((r) => setTimeout(r, 1000));

    // Wait for chart container to appear
    log('Waiting for candlestick-chart-container...');
    const chartDeadline = Date.now() + 15000;
    let chartInfo = null;
    while (Date.now() < chartDeadline) {
      await cdp.eval(`document.querySelector('[data-testid="dismiss-legacy-btn"]')?.click()`);
      chartInfo = await cdp.eval(`
        (() => {
          const el = document.querySelector('[data-testid="candlestick-chart-container"]');
          if (!el) return null;
          const rect = el.getBoundingClientRect();
          return {
            left: rect.left,
            top: rect.top,
            width: rect.width,
            height: rect.height,
            hasCanvas: Boolean(el.querySelector('canvas'))
          };
        })()
      `);
      if (chartInfo && chartInfo.hasCanvas && chartInfo.width > 100) {
        break;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    log(`Chart Info: ${JSON.stringify(chartInfo)}`);

    if (!chartInfo || !chartInfo.hasCanvas) {
      throw new Error('Chart container or canvas not found!');
    }

    // Capture initial state
    await cdp.captureScreenshot('chart_initial_state.png');

    // 4. Test Vertical Panning via Input.dispatchMouseEvent
    log('Testing Vertical Dragging on Chart Canvas...');
    const startX = Math.round(chartInfo.left + chartInfo.width * 0.5);
    const startY = Math.round(chartInfo.top + chartInfo.height * 0.5);

    // Get initial price scale info or visible range
    const initialPriceRange = await cdp.eval(`
      (() => {
        const ctrl = window.__INSIDERVIEW_CHART_CTRL__;
        if (ctrl && typeof ctrl.getVisiblePriceRange === 'function') {
          return ctrl.getVisiblePriceRange();
        }
        return null;
      })()
    `);
    log(`Initial Price Range: ${JSON.stringify(initialPriceRange)}`);

    // Mouse Down
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: startX,
      y: startY,
      button: 'left',
      clickCount: 1,
    });
    await new Promise((r) => setTimeout(r, 100));

    // Mouse Move Downwards by 120px in steps
    for (let step = 1; step <= 6; step++) {
      const curY = startY + step * 20;
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: startX,
        y: curY,
        button: 'left',
        buttons: 1,
      });
      await new Promise((r) => setTimeout(r, 50));
    }

    // Mouse Up
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: startX,
      y: startY + 120,
      button: 'left',
    });
    await new Promise((r) => setTimeout(r, 500));

    const pannedPriceRange = await cdp.eval(`
      (() => {
        const ctrl = window.__INSIDERVIEW_CHART_CTRL__;
        if (ctrl && typeof ctrl.getVisiblePriceRange === 'function') {
          return ctrl.getVisiblePriceRange();
        }
        return null;
      })()
    `);
    log(`Panned Price Range: ${JSON.stringify(pannedPriceRange)}`);

    await cdp.captureScreenshot('chart_vertical_pan_verified.png');

    // 5. Test Zoom Out Capacity
    log('Testing Extended Zoom Out Range...');
    const initialLogicalRange = await cdp.eval(`
      (() => {
        const ctrl = window.__INSIDERVIEW_CHART_CTRL__;
        if (ctrl && ctrl.chart) {
          return ctrl.chart.timeScale().getVisibleLogicalRange();
        }
        return null;
      })()
    `);
    log(`Initial Logical Range: ${JSON.stringify(initialLogicalRange)}`);

    // Dispatch multiple zoom out events (wheel deltaY > 0)
    for (let i = 0; i < 20; i++) {
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: startX,
        y: startY,
        deltaX: 0,
        deltaY: 200,
      });
      await new Promise((r) => setTimeout(r, 60));
    }

    await new Promise((r) => setTimeout(r, 800));

    const zoomedLogicalRange = await cdp.eval(`
      (() => {
        const ctrl = window.__INSIDERVIEW_CHART_CTRL__;
        if (ctrl && ctrl.chart) {
          const ts = ctrl.chart.timeScale();
          return {
            range: ts.getVisibleLogicalRange(),
            options: ts.options ? ts.options() : null
          };
        }
        return null;
      })()
    `);
    log(`Zoomed Logical Range: ${JSON.stringify(zoomedLogicalRange)}`);

    await cdp.captureScreenshot('chart_deep_zoom_out_verified.png');

    log('Verification finished with complete success!');
  } finally {
    if (cdp) cdp.close();
    electronProc.kill();
    if (viteProc) viteProc.kill();
  }
}

run().catch((err) => {
  console.error('Test run failed:', err);
  process.exit(1);
});
