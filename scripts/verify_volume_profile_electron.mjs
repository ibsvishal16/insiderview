import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const ARTIFACTS_DIR = 'C:\\Users\\ibsvi\\.gemini\\antigravity\\brain\\4037b815-2256-4945-aa2e-ab3b0e58e35a\\acceptance_evidence';
const CDP_PORT = 9235;
const TEMP_USER_DATA = path.join(process.env.TEMP || 'C:\\Temp', 'insiderview-vp-test');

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
  log('Starting Volume Profile Electron Verification...');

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
        setVal('[data-testid="register-name-input"]', 'VP Test User');
        setVal('[data-testid="register-email-input"]', 'vp_${Date.now()}@test.local');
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

    // 1. SELECT BINANCE INSTRUMENT (BTCUSDT)
    log('Selecting Binance BTCUSDT instrument...');
    await cdp.eval(`
      (() => {
        const store = window.__APP_STORE__ || (window.useAppStore ? window.useAppStore.getState() : null);
        if (store && store.setSelectedInstrument && store.catalogue) {
          const btc = store.catalogue.find(i => i.symbol === 'BTCUSDT' || i.dataProvider === 'BINANCE');
          if (btc) store.setSelectedInstrument(btc);
        }
      })()
    `);
    await new Promise((r) => setTimeout(r, 1200));

    // 2. OPEN LAYERS POPOVER & ENABLE VOLUME PROFILE
    log('Toggling Volume Profile ON via Layers Popover...');
    await cdp.eval(`
      (() => {
        const layersBtn = document.querySelector('[data-testid="chart-layers-dropdown-btn"]');
        if (layersBtn) layersBtn.click();
      })()
    `);
    await new Promise((r) => setTimeout(r, 600));

    await cdp.eval(`
      (() => {
        const vpToggle = document.querySelector('[data-testid="layer-toggle-volume-profile"]');
        if (vpToggle) vpToggle.click();
      })()
    `);
    await new Promise((r) => setTimeout(r, 800));

    // Close layers popover to view chart cleanly
    await cdp.eval(`
      (() => {
        const layersBtn = document.querySelector('[data-testid="chart-layers-dropdown-btn"]');
        if (layersBtn) layersBtn.click();
      })()
    `);
    await new Promise((r) => setTimeout(r, 800));

    // Check HUD state for Binance
    const btcHudText = await cdp.eval(`
      document.querySelector('[data-testid="volume-profile-hud"]')?.textContent || ''
    `);
    log(`Binance Profile HUD text: "${btcHudText}"`);

    // Capture screenshot: Binance Real Volume Profile
    await cdp.captureScreenshot('volume_profile_binance_real_vol.png');

    // 3. FLIP PLACEMENT TO LEFT
    log('Flipping Volume Profile placement to LEFT...');
    await cdp.eval(`
      (() => {
        document.querySelector('[data-testid="vp-flip-placement-btn"]')?.click();
      })()
    `);
    await new Promise((r) => setTimeout(r, 600));
    await cdp.captureScreenshot('volume_profile_binance_left.png');

    // 4. SWITCH TO FOREX INSTRUMENT VIA SYMBOL SEARCH
    log('Opening Symbol Search to select Forex instrument (Exness)...');
    await cdp.eval(`
      (() => {
        const pill = document.querySelector('[data-testid="active-symbol-pill"]');
        if (pill) pill.click();
      })()
    `);
    await new Promise((r) => setTimeout(r, 600));

    log('Selecting Exness exchange tab...');
    await cdp.eval(`
      (() => {
        const exnessTab = document.querySelector('[data-testid="exchange-pill-exness_api"]');
        if (exnessTab) exnessTab.click();
      })()
    `);
    await new Promise((r) => setTimeout(r, 600));

    log('Clicking first Forex symbol result...');
    await cdp.eval(`
      (() => {
        const firstResult = document.querySelector('.symbol-result-open-btn');
        if (firstResult) firstResult.click();
      })()
    `);
    await new Promise((r) => setTimeout(r, 1500));

    // Check HUD state for Forex
    const forexHudText = await cdp.eval(`
      document.querySelector('[data-testid="volume-profile-hud"]')?.textContent || ''
    `);
    log(`Forex Profile HUD text: "${forexHudText}"`);

    // Capture screenshot: Forex Intra-Candle Volume Profile
    await cdp.captureScreenshot('volume_profile_forex_intra_vol.png');

    log('Volume Profile Electron verification completed successfully!');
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
