import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const ARTIFACTS_DIR = 'C:\\Users\\ibsvi\\.gemini\\antigravity\\brain\\a202cb1f-e70b-4491-aecc-fc1db561c49e\\workspace_concurrency_10min';
const CDP_PORT = 9225;
const TEMP_USER_DATA = path.join(process.env.TEMP || 'C:\\Temp', 'insiderview-concurrency-full');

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
      this.ws.onmessage = (msg) => {
        try {
          const data = JSON.parse(msg.data);
          if (data.id && this.pending.has(data.id)) {
            const { resolve, reject } = this.pending.get(data.id);
            this.pending.delete(data.id);
            if (data.error) reject(new Error(data.error.message || JSON.stringify(data.error)));
            else resolve(data.result);
          }
        } catch {}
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

  close() {
    try {
      if (this.ws) this.ws.close();
    } catch {}
  }
}

async function main() {
  log('Starting Search Category Tabs Electron Runtime Verification...');

  // 1. Ensure Vite running
  let viteProc = null;
  let viteRunning = false;
  try {
    const res = await fetch('http://127.0.0.1:5173');
    if (res.ok) viteRunning = true;
  } catch {}

  if (!viteRunning) {
    log('Starting Vite server...');
    const viteJs = path.join(PROJECT_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
    viteProc = spawn(process.execPath, [viteJs, '--host', '127.0.0.1', '--port', '5173'], {
      cwd: PROJECT_ROOT,
      stdio: 'ignore',
    });
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      try {
        const res = await fetch('http://127.0.0.1:5173');
        if (res.ok) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  // 2. Start Electron
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.INSIDERVIEW_DEV;

  const electronExe = path.join(PROJECT_ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  const electronProc = spawn(
    electronExe,
    [
      PROJECT_ROOT,
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${TEMP_USER_DATA}`,
    ],
    { cwd: PROJECT_ROOT, env, stdio: 'ignore' }
  );

  let cdp = null;
  try {
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json`);
        if (res.ok) {
          const targets = await res.json();
          const page = targets.find((t) => t.type === 'page');
          if (page?.webSocketDebuggerUrl) {
            cdp = new CdpClient(page.webSocketDebuggerUrl);
            await cdp.connect();
            log(`Connected to CDP page: ${page.title}`);
            break;
          }
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 600));
    }

    if (!cdp) throw new Error('CDP connection timeout');

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');

    // Handle Auth if needed
    const hasAuth = await cdp.eval(`Boolean(document.querySelector('[data-testid="auth-screen"]'))`);
    if (hasAuth) {
      log('Handling auth...');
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
        setVal('[data-testid="register-name-input"]', 'Tabs Verification User');
        setVal('[data-testid="register-email-input"]', 'tabs_${Date.now()}@test.local');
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

    // Open symbol search dropdown
    log('Clicking active symbol pill to open search popover...');
    await cdp.eval(`document.querySelector('[data-testid="active-symbol-pill"]')?.click()`);
    await new Promise((r) => setTimeout(r, 800));

    // Click Binance pill
    log('Clicking Binance exchange pill...');
    await cdp.eval(`document.querySelector('[data-testid="exchange-pill-binance"]')?.click()`);
    await new Promise((r) => setTimeout(r, 600));

    // Check Binance tabs
    const binanceTabs = await cdp.eval(`
      Array.from(document.querySelectorAll('.discovery-category-tabs .category-tab')).map(el => el.textContent.trim())
    `);
    log(`Binance Category Tabs in DOM: ${JSON.stringify(binanceTabs)}`);

    // Click Futures tab
    log('Clicking Futures tab under Binance...');
    await cdp.eval(`document.querySelector('[data-testid="category-tab-futures"]')?.click()`);
    await new Promise((r) => setTimeout(r, 600));

    const futuresSymbols = await cdp.eval(`
      Array.from(document.querySelectorAll('.symbol-result-open-btn')).map(el => el.getAttribute('data-instrument-id') || el.textContent.trim())
    `);
    log(`Binance Futures symbols displayed: ${JSON.stringify(futuresSymbols)} (count: ${futuresSymbols.length})`);
    await cdp.captureScreenshot('binance_futures_pairs.png');

    // Click Spot tab
    log('Clicking Spot tab under Binance...');
    await cdp.eval(`document.querySelector('[data-testid="category-tab-spot"]')?.click()`);
    await new Promise((r) => setTimeout(r, 600));

    const spotSymbols = await cdp.eval(`
      Array.from(document.querySelectorAll('.symbol-result-open-btn')).map(el => el.getAttribute('data-instrument-id') || el.textContent.trim())
    `);
    log(`Binance Spot symbols displayed: ${JSON.stringify(spotSymbols)} (count: ${spotSymbols.length})`);
    await cdp.captureScreenshot('binance_spot_pairs.png');

    // Click All tab
    await cdp.eval(`document.querySelector('[data-testid="category-tab-all"]')?.click()`);
    await new Promise((r) => setTimeout(r, 400));
    await cdp.captureScreenshot('search_tabs_binance.png');

    // Click Exness pill
    log('Clicking Exness exchange pill...');
    await cdp.eval(`document.querySelector('[data-testid="exchange-pill-exness_api"]')?.click()`);
    await new Promise((r) => setTimeout(r, 600));

    // Check Exness tabs
    const exnessTabs = await cdp.eval(`
      Array.from(document.querySelectorAll('.discovery-category-tabs .category-tab')).map(el => el.textContent.trim())
    `);
    log(`Exness Category Tabs in DOM: ${JSON.stringify(exnessTabs)}`);

    await cdp.captureScreenshot('search_tabs_exness.png');

    log('================ VERIFICATION SUMMARY ================');
    log(`Binance Tabs: ${JSON.stringify(binanceTabs)} (Expected: ["All","Spot","Futures"])`);
    log(`Exness Tabs:  ${JSON.stringify(exnessTabs)} (Expected: ["All","Forex","Stock","Index"])`);

    const ok1 = JSON.stringify(binanceTabs) === JSON.stringify(['All', 'Spot', 'Futures']);
    const ok2 = JSON.stringify(exnessTabs) === JSON.stringify(['All', 'Forex', 'Stock', 'Index']);

    if (ok1 && ok2) {
      log('RESULT: 100% SUCCESS! Binance shows All, Spot, Futures. Exness shows All, Forex, Stock, Index.');
    } else {
      log('RESULT: FAILED verification mismatch');
    }
  } catch (err) {
    log(`Error during verification: ${err.message}`);
  } finally {
    if (cdp) cdp.close();
    try { electronProc.kill('SIGKILL'); } catch {}
    if (viteProc) { try { viteProc.kill('SIGKILL'); } catch {} }
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
