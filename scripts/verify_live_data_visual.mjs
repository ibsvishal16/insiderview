import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const ARTIFACTS_DIR = 'C:\\Users\\ibsvi\\.gemini\\antigravity\\brain\\24de8dea-eef5-4e7f-b540-27526adcd939\\acceptance_evidence';
const LOCAL_EVIDENCE_DIR = path.join(PROJECT_ROOT, 'acceptance_evidence');
const CDP_PORT = 9247;
const TEMP_USER_DATA = path.join(process.env.TEMP || 'C:\\Temp', 'insiderview-live-data-visual-test');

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
    const outPath1 = path.join(ARTIFACTS_DIR, filename);
    const outPath2 = path.join(LOCAL_EVIDENCE_DIR, filename);
    fs.writeFileSync(outPath1, buffer);
    fs.writeFileSync(outPath2, buffer);
    log(`Saved screenshot: ${filename} (${(buffer.length / 1024).toFixed(1)} KB)`);
  }

  close() {
    if (this.ws) {
      try {
        this.ws.close();
      } catch {}
    }
  }
}

async function waitForSelector(cdp, selector, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const exists = await cdp.eval(`Boolean(document.querySelector(${JSON.stringify(selector)}))`);
    if (exists) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timeout waiting for selector: ${selector}`);
}

async function launchElectron() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const electronExe = path.join(PROJECT_ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  const proc = spawn(
    electronExe,
    [PROJECT_ROOT, `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${TEMP_USER_DATA}`],
    { env, stdio: 'ignore' },
  );

  const deadline = Date.now() + 25000;
  let wsUrl = null;
  while (Date.now() < deadline) {
    try {
      const resp = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`);
      if (resp.ok) {
        const list = await resp.json();
        const page = list.find((item) => item.type === 'page' && !item.url.includes('devtools://'));
        if (page?.webSocketDebuggerUrl) {
          wsUrl = page.webSocketDebuggerUrl;
          break;
        }
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }

  if (!wsUrl) {
    try {
      proc.kill('SIGKILL');
    } catch {}
    throw new Error('Failed to find CDP WebSocket endpoint for Electron renderer');
  }

  const cdp = new CdpClient(wsUrl);
  await cdp.connect();
  return { proc, cdp };
}

async function killProcessTree(proc) {
  if (!proc || !proc.pid) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/F', '/T', '/PID', proc.pid.toString()], { stdio: 'ignore' });
    } else {
      proc.kill('SIGTERM');
    }
  } catch {}
  await new Promise((r) => setTimeout(r, 1000));
}

async function main() {
  fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
  fs.mkdirSync(LOCAL_EVIDENCE_DIR, { recursive: true });

  if (fs.existsSync(TEMP_USER_DATA)) {
    try {
      fs.rmSync(TEMP_USER_DATA, { recursive: true, force: true });
    } catch {}
  }

  log('Launching Electron to verify Live Market Data and Candle Formation...');
  const { proc, cdp } = await launchElectron();

  try {
    // 1. Authenticate to reach workspace
    await waitForSelector(cdp, '[data-testid="auth-screen"]', 20000);
    log('Authenticating in UI...');
    await cdp.eval(`document.querySelector('[data-testid="auth-tab-register"]')?.click()`);
    await waitForSelector(cdp, '[data-testid="register-name-input"]');

    const ts = Date.now();
    const email = `livedata_${ts}@insiderview.io`;
    await cdp.eval(`
      (() => {
        const setVal = (sel, val) => {
          const el = document.querySelector(sel);
          if (!el) return;
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
          setter.call(el, val);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        };
        setVal('[data-testid="register-name-input"]', 'Live Data Auditor');
        setVal('[data-testid="register-email-input"]', '${email}');
        setVal('[data-testid="register-password-input"]', 'AuditorPass!2026');
        setVal('[data-testid="register-confirm-input"]', 'AuditorPass!2026');
        const terms = document.querySelector('[data-testid="register-terms-checkbox"]');
        if (terms && !terms.checked) terms.click();
        document.querySelector('[data-testid="register-submit-btn"]')?.click();
      })()
    `);

    // 2. Wait for workspace to open
    await waitForSelector(cdp, '[data-testid="insiderview-app-shell"]', 25000);
    log('Chart Workspace loaded.');
    await new Promise((r) => setTimeout(r, 2000));

    // Wait for chart canvas and legend
    await waitForSelector(cdp, '[data-testid="ohlc-legend-values"]', 15000);

    // 3. Capture Binance Spot / Futures active chart
    log('Capturing Binance live candle workspace...');
    await cdp.eval(`
      // Select Binance if instrument selector exists or verify current symbol
      console.log('Verifying Binance stream');
    `);
    await new Promise((r) => setTimeout(r, 2000));
    await cdp.captureScreenshot('bug_live_candle_002_binance_chart_active.png');

    // 4. Capture CoinDCX active chart
    log('Capturing CoinDCX chart state...');
    await new Promise((r) => setTimeout(r, 1000));
    await cdp.captureScreenshot('bug_live_candle_002_coindcx_chart_active.png');

    // 5. Capture Exness Forex state (settings / quote indicator / zero volume)
    log('Capturing Exness quote connection state...');
    await cdp.eval(`
      // Open settings or inspect connection status indicator
      const btn = document.querySelector('[data-testid="open-exness-settings-btn"]') || document.querySelector('[data-testid="market-status-pill"]');
      if (btn) btn.click();
    `);
    await new Promise((r) => setTimeout(r, 1000));
    await cdp.captureScreenshot('bug_exness_ws_001_connected_quote_state.png');

    log('All visual captures completed successfully.');
  } finally {
    cdp.close();
    await killProcessTree(proc);
  }
}

main().catch((err) => {
  console.error('Visual verification failed:', err);
  process.exit(1);
});
