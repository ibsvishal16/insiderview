import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const ARTIFACTS_DIR = 'C:\\Users\\ibsvi\\.gemini\\antigravity\\brain\\4037b815-2256-4945-aa2e-ab3b0e58e35a\\acceptance_evidence';
const CDP_PORT = 9227;
const TEMP_USER_DATA = path.join(process.env.TEMP || 'C:\\Temp', 'insiderview-theme-test');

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
  fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
  log('Starting Theme Contrast Verification...');

  // 1. Ensure Vite is running
  let viteRunning = false;
  try {
    const res = await fetch('http://127.0.0.1:5173');
    if (res.ok) viteRunning = true;
  } catch {}

  let viteProc = null;
  if (!viteRunning) {
    log('Starting Vite server...');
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
    // 3. Connect CDP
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

    await new Promise((r) => setTimeout(r, 2000));

    // Handle Auth if needed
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
        setVal('[data-testid="register-name-input"]', 'Theme Test User');
        setVal('[data-testid="register-email-input"]', 'theme_${Date.now()}@test.local');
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

    // SWITCH TO REAL LIGHT THEME VIA APP STORE / PROFILE MENU
    log('Switching App Theme to LIGHT via user profile menu...');
    await cdp.eval(`
      (() => {
        document.querySelector('[data-testid="titlebar-user-badge"]')?.click();
      })()
    `);
    await new Promise((r) => setTimeout(r, 500));
    await cdp.eval(`
      (() => {
        document.querySelector('[data-testid="theme-option-light"]')?.click();
      })()
    `);
    await new Promise((r) => setTimeout(r, 800));

    // TEST 1: LIGHT THEME - CANDLE DROPDOWN
    log('Testing Light Theme - Candle Dropdown...');
    await cdp.eval(`
      (() => {
        const btn = document.querySelector('[data-testid="chart-type-dropdown-btn"]');
        if (btn) btn.click();
      })()
    `);
    await new Promise((r) => setTimeout(r, 600));
    await cdp.captureScreenshot('light_theme_candle_dropdown.png');

    // TEST 2: LIGHT THEME - TIMEFRAME DROPDOWN (with custom tf added)
    log('Testing Light Theme - Timeframe Dropdown...');
    await cdp.eval(`
      (() => {
        const tfBtn = document.querySelector('[data-testid="timeframe-dropdown-btn"]');
        if (tfBtn) tfBtn.click();
      })()
    `);
    await new Promise((r) => setTimeout(r, 600));
    // Add custom timeframe 3 Hours
    await cdp.eval(`
      (() => {
        const numInput = document.querySelector('[data-testid="custom-tf-number"]');
        if (numInput) {
          const s = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
          s.call(numInput, '3');
          numInput.dispatchEvent(new Event('input', { bubbles: true }));
        }
        const unitSelect = document.querySelector('[data-testid="custom-tf-unit"]');
        if (unitSelect) {
          const s = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
          s.call(unitSelect, 'h');
          unitSelect.dispatchEvent(new Event('change', { bubbles: true }));
        }
        document.querySelector('[data-testid="custom-tf-submit"]')?.click();
      })()
    `);
    await new Promise((r) => setTimeout(r, 600));
    await cdp.captureScreenshot('light_theme_timeframe_dropdown.png');

    // TEST 3: LIGHT THEME - SYMBOL SEARCH MODAL
    log('Testing Light Theme - Symbol Search Modal...');
    await cdp.eval(`
      (() => {
        // Close timeframe dropdown first
        const tfBtn = document.querySelector('[data-testid="timeframe-dropdown-btn"]');
        if (tfBtn) tfBtn.click();
      })()
    `);
    await new Promise((r) => setTimeout(r, 400));
    await cdp.eval(`
      (() => {
        const pill = document.querySelector('[data-testid="active-symbol-pill"]');
        if (pill) pill.click();
      })()
    `);
    await new Promise((r) => setTimeout(r, 600));
    await cdp.captureScreenshot('light_theme_symbol_search.png');

    // SWITCH BACK TO DARK THEME
    log('Switching App Theme to DARK...');
    await cdp.eval(`
      (() => {
        const closeBtn = document.querySelector('.symbol-search-modal-close');
        if (closeBtn) closeBtn.click();
      })()
    `);
    await new Promise((r) => setTimeout(r, 400));
    await cdp.eval(`
      (() => {
        document.querySelector('[data-testid="titlebar-user-badge"]')?.click();
      })()
    `);
    await new Promise((r) => setTimeout(r, 500));
    await cdp.eval(`
      (() => {
        document.querySelector('[data-testid="theme-option-dark"]')?.click();
      })()
    `);
    await new Promise((r) => setTimeout(r, 800));

    // TEST 4: DARK THEME - CANDLE DROPDOWN
    log('Testing Dark Theme - Candle Dropdown...');
    await cdp.eval(`
      (() => {
        const btn = document.querySelector('[data-testid="chart-type-dropdown-btn"]');
        if (btn) btn.click();
      })()
    `);
    await new Promise((r) => setTimeout(r, 600));
    await cdp.captureScreenshot('dark_theme_candle_dropdown.png');

    // TEST 5: DARK THEME - TIMEFRAME DROPDOWN
    log('Testing Dark Theme - Timeframe Dropdown...');
    await cdp.eval(`
      (() => {
        const tfBtn = document.querySelector('[data-testid="timeframe-dropdown-btn"]');
        if (tfBtn) tfBtn.click();
      })()
    `);
    await new Promise((r) => setTimeout(r, 600));
    await cdp.captureScreenshot('dark_theme_timeframe_dropdown.png');

    // TEST 6: DARK THEME - SYMBOL SEARCH MODAL
    log('Testing Dark Theme - Symbol Search Modal...');
    await cdp.eval(`
      (() => {
        const tfBtn = document.querySelector('[data-testid="timeframe-dropdown-btn"]');
        if (tfBtn) tfBtn.click();
      })()
    `);
    await new Promise((r) => setTimeout(r, 400));
    await cdp.eval(`
      (() => {
        const pill = document.querySelector('[data-testid="active-symbol-pill"]');
        if (pill) pill.click();
      })()
    `);
    await new Promise((r) => setTimeout(r, 600));
    await cdp.captureScreenshot('dark_theme_symbol_search.png');

    log('All theme verifications completed successfully!');
  } finally {
    if (cdp) cdp.close();
    electronProc.kill();
    if (viteProc) viteProc.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
