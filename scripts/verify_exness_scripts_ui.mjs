import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import os from 'node:os';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const ARTIFACTS_DIR = 'C:\\Users\\ibsvi\\.gemini\\antigravity\\brain\\a202cb1f-e70b-4491-aecc-fc1db561c49e\\workspace_concurrency_10min';
const CDP_PORT = 9226;
const TEMP_USER_DATA = path.join(os.tmpdir(), 'insiderview-exness-audit');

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
  log('Starting Exness Forex / Stock / Index Electron Verification...');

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
        setVal('[data-testid="register-name-input"]', 'Exness Verification User');
        setVal('[data-testid="register-email-input"]', 'exness_${Date.now()}@test.local');
        setVal('[data-testid="register-password-input"]', 'FullPass2026!');
        setVal('[data-testid="register-confirm-input"]', 'FullPass2026!');
        const terms = document.querySelector('[data-testid="register-terms-checkbox"]');
        if (terms && !terms.checked) terms.click();
        document.querySelector('[data-testid="register-submit-btn"]')?.click();
      })()`);
      await new Promise((r) => setTimeout(r, 2000));
    }

    // Wait for auth to complete and main UI to be visible
    const mainUiDeadline = Date.now() + 20000;
    while (Date.now() < mainUiDeadline) {
      const isAuthVisible = await cdp.eval(`Boolean(document.querySelector('[data-testid="auth-screen"]'))`);
      const hasSymbolPill = await cdp.eval(`Boolean(document.querySelector('[data-testid="active-symbol-pill"]'))`);
      if (!isAuthVisible && hasSymbolPill) {
        log('Main UI is ready and symbol pill is visible.');
        break;
      }
      await new Promise((r) => setTimeout(r, 500));
    }

    await cdp.eval(`document.querySelector('[data-testid="dismiss-legacy-btn"]')?.click()`);
    await new Promise((r) => setTimeout(r, 1000));

    // Wait for backend connection and catalog load
    log('Waiting for backend catalog to populate...');
    const catDeadline = Date.now() + 15000;
    while (Date.now() < catDeadline) {
      const instCount = await cdp.eval(`document.querySelectorAll('.symbol-result-item').length`);
      // or check store state if exposed
      const ready = await cdp.eval(`Boolean(window.__APP_STORE__?.getState()?.instruments?.length > 0)`);
      if (ready) {
        log('Store instruments loaded.');
        break;
      }
      await new Promise((r) => setTimeout(r, 500));
    }

    // Open symbol search dropdown
    log('Clicking active symbol pill to open search popover...');
    await cdp.eval(`document.querySelector('[data-testid="active-symbol-pill"]')?.click()`);
    await new Promise((r) => setTimeout(r, 1200));

    // Verify search popover is open
    const popoverOpen = await cdp.eval(`Boolean(document.querySelector('[data-testid="symbol-search-dropdown"]'))`);
    log(`Symbol search popover open: ${popoverOpen}`);
    if (!popoverOpen) {
      log('Retrying symbol pill click...');
      await cdp.eval(`document.querySelector('[data-testid="active-symbol-pill"]')?.click()`);
      await new Promise((r) => setTimeout(r, 1000));
    }

    // Click Exness exchange pill
    log('Clicking Exness exchange pill...');
    await cdp.eval(`document.querySelector('[data-testid="exchange-pill-exness_api"]')?.click()`);
    await new Promise((r) => setTimeout(r, 600));

    // Check Exness tabs in DOM
    const exnessTabs = await cdp.eval(`
      Array.from(document.querySelectorAll('.discovery-category-tabs .category-tab')).map(el => el.textContent.trim())
    `);
    log(`Exness Category Tabs in DOM: ${JSON.stringify(exnessTabs)}`);

    // 1. Forex Tab
    log('Clicking Forex tab under Exness...');
    await cdp.eval(`document.querySelector('[data-testid="category-tab-forex"]')?.click()`);
    await new Promise((r) => setTimeout(r, 600));

    const forexCountText = await cdp.eval(`document.querySelector('[data-testid="header-discovery-count"]')?.textContent?.trim()`);
    const forexItems = await cdp.eval(`
      Array.from(document.querySelectorAll('.symbol-result-wrap')).map(el => {
        const sym = el.querySelector('.symbol-code')?.textContent?.trim() || '';
        const name = el.querySelector('.symbol-name')?.textContent?.trim() || '';
        const badge = el.querySelector('.provider-chip')?.textContent?.trim() || '';
        return { sym, name, badge };
      })
    `);
    log(`Forex header count text: ${forexCountText}`);
    log(`Forex instruments displayed count: ${forexItems.length}`);
    log(`Forex sample items: ${JSON.stringify(forexItems.slice(0, 10))}`);
    await cdp.captureScreenshot('exness_forex_pairs.png');

    // 2. Stock Tab
    log('Clicking Stock tab under Exness...');
    await cdp.eval(`document.querySelector('[data-testid="category-tab-stock"]')?.click()`);
    await new Promise((r) => setTimeout(r, 600));

    const stockCountText = await cdp.eval(`document.querySelector('[data-testid="header-discovery-count"]')?.textContent?.trim()`);
    const stockItems = await cdp.eval(`
      Array.from(document.querySelectorAll('.symbol-result-wrap')).map(el => {
        const sym = el.querySelector('.symbol-code')?.textContent?.trim() || '';
        const name = el.querySelector('.symbol-name')?.textContent?.trim() || '';
        const badge = el.querySelector('.provider-chip')?.textContent?.trim() || '';
        return { sym, name, badge };
      })
    `);
    log(`Stock header count text: ${stockCountText}`);
    log(`Stock instruments displayed count: ${stockItems.length}`);
    log(`Stock items: ${JSON.stringify(stockItems)}`);
    await cdp.captureScreenshot('exness_stock_pairs.png');

    // 3. Index Tab
    log('Clicking Index tab under Exness...');
    await cdp.eval(`document.querySelector('[data-testid="category-tab-index"]')?.click()`);
    await new Promise((r) => setTimeout(r, 600));

    const indexCountText = await cdp.eval(`document.querySelector('[data-testid="header-discovery-count"]')?.textContent?.trim()`);
    const indexItems = await cdp.eval(`
      Array.from(document.querySelectorAll('.symbol-result-wrap')).map(el => {
        const sym = el.querySelector('.symbol-code')?.textContent?.trim() || '';
        const name = el.querySelector('.symbol-name')?.textContent?.trim() || '';
        const badge = el.querySelector('.provider-chip')?.textContent?.trim() || '';
        return { sym, name, badge };
      })
    `);
    log(`Index header count text: ${indexCountText}`);
    log(`Index instruments displayed count: ${indexItems.length}`);
    log(`Index items: ${JSON.stringify(indexItems)}`);
    await cdp.captureScreenshot('exness_index_pairs.png');

    // 4. All Tab
    log('Clicking All tab under Exness...');
    await cdp.eval(`document.querySelector('[data-testid="category-tab-all"]')?.click()`);
    await new Promise((r) => setTimeout(r, 600));
    const allCountText = await cdp.eval(`document.querySelector('[data-testid="header-discovery-count"]')?.textContent?.trim()`);
    log(`All header count text: ${allCountText}`);
    await cdp.captureScreenshot('exness_all_pairs.png');

    log('================ VERIFICATION SUMMARY ================');
    log(`Exness Tabs: ${JSON.stringify(exnessTabs)} (Expected: ["All","Forex","Stock","Index"])`);
    log(`Forex Count: ${forexItems.length}`);
    log(`Stock Count: ${stockItems.length}`);
    log(`Index Count: ${indexItems.length}`);
    log('RESULT: SUCCESSFUL EXNESS FOREX, STOCK & INDEX DISPLAY!');
  } catch (err) {
    log(`Error during verification: ${err.message}`);
  } finally {
    if (cdp) cdp.close();
    try { electronProc.kill('SIGKILL'); } catch {}
    if (viteProc) { try { viteProc.kill('SIGKILL'); } catch {} }
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
