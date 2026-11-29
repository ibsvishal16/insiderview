import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const ARTIFACTS_DIR = 'C:\\Users\\ibsvi\\.gemini\\antigravity\\brain\\24de8dea-eef5-4e7f-b540-27526adcd939\\acceptance_evidence';
const LOCAL_EVIDENCE_DIR = path.join(PROJECT_ROOT, 'docs', 'auth_splash_evidence');
const CDP_PORT = 9245;
const TEMP_USER_DATA = path.join(process.env.TEMP || 'C:\\Temp', 'insiderview-auth-splash-visual-test');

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

async function waitForSelector(cdp, selector, timeoutMs = 15000) {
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

  const deadline = Date.now() + 20000;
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
    proc.kill();
    throw new Error('Failed to obtain WebSocket debugger URL for Electron');
  }

  const cdp = new CdpClient(wsUrl);
  await cdp.connect();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  return { proc, cdp };
}

async function killProcessTree(proc) {
  if (!proc || proc.killed) return;
  try {
    proc.kill('SIGTERM');
  } catch {}
  await new Promise((r) => setTimeout(r, 1000));
  try {
    if (process.platform === 'win32' && proc.pid) {
      spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F']);
    }
  } catch {}
}

async function run() {
  log('Starting BUG-AUTH-SPLASH-001 Visual Acceptance Verification...');
  fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
  fs.mkdirSync(LOCAL_EVIDENCE_DIR, { recursive: true });

  // Clean initial temp userData so Flow A is guaranteed fresh
  if (fs.existsSync(TEMP_USER_DATA)) {
    try {
      fs.rmSync(TEMP_USER_DATA, { recursive: true, force: true });
    } catch {}
  }

  // ---------------------------------------------------------------------------
  // FLOW A: First-time user (Fresh launch -> Login screen -> Register -> Workspace)
  // ---------------------------------------------------------------------------
  log('Executing Flow A: First-Time User Experience...');
  let { proc, cdp } = await launchElectron();

  try {
    // Wait for Login / Register screen
    await waitForSelector(cdp, '[data-testid="auth-screen"]');
    await new Promise((r) => setTimeout(r, 500));
    await cdp.captureScreenshot('flow_a_1_login_screen.png');

    // Switch to Register tab
    await cdp.eval(`document.querySelector('[data-testid="auth-tab-register"]')?.click()`);
    await waitForSelector(cdp, '[data-testid="register-name-input"]');
    await new Promise((r) => setTimeout(r, 300));
    await cdp.captureScreenshot('flow_a_2_register_form.png');

    // Fill form and submit
    const ts = Date.now();
    const email = `visual_${ts}@insiderview.io`;
    await cdp.eval(`
      (() => {
        const setVal = (sel, val) => {
          const el = document.querySelector(sel);
          if (!el) return;
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
          setter.call(el, val);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        };
        setVal('[data-testid="register-name-input"]', 'Visual Tester');
        setVal('[data-testid="register-email-input"]', '${email}');
        setVal('[data-testid="register-password-input"]', 'VisualPass!2026');
        setVal('[data-testid="register-confirm-input"]', 'VisualPass!2026');
        const terms = document.querySelector('[data-testid="register-terms-checkbox"]');
        if (terms && !terms.checked) terms.click();
        document.querySelector('[data-testid="register-submit-btn"]')?.click();
      })()
    `);

    // Verify workspace opens
    await waitForSelector(cdp, '[data-testid="insiderview-app-shell"]');
    await new Promise((r) => setTimeout(r, 1000));
    await cdp.captureScreenshot('flow_a_3_authenticated_workspace.png');
    log('Flow A passed cleanly.');
  } finally {
    cdp.close();
    await killProcessTree(proc);
  }

  await new Promise((r) => setTimeout(r, 2000));

  // ---------------------------------------------------------------------------
  // FLOW B: Returning user (Launch without logout -> Splash -> 0-100% -> Workspace)
  // ---------------------------------------------------------------------------
  log('Executing Flow B: Returning User Experience (Zero Login Flash)...');
  ({ proc, cdp } = await launchElectron());

  try {
    // Immediately check that startup splash screen is displayed
    await waitForSelector(cdp, '[data-testid="startup-splash-screen"]');
    // Capture initial splash with logo, tagline, and progress bar
    await cdp.captureScreenshot('flow_b_1_startup_splash.png');

    // Verify Login screen is NOT in DOM
    const hasLoginFlash = await cdp.eval(`Boolean(document.querySelector('[data-testid="auth-screen"]'))`);
    if (hasLoginFlash) {
      throw new Error('FAIL: Login screen was detected in DOM during startup of returning user!');
    }
    log('Verified: Login screen is completely absent during startup.');

    // Wait for progress to advance towards 100%
    await new Promise((r) => setTimeout(r, 400));
    await cdp.captureScreenshot('flow_b_2_splash_progressing.png');

    // Wait for Chart Workspace to open
    await waitForSelector(cdp, '[data-testid="insiderview-app-shell"]', 20000);
    await new Promise((r) => setTimeout(r, 1200));
    await cdp.captureScreenshot('flow_b_3_restored_workspace.png');
    log('Flow B passed cleanly with ZERO Login screen flash.');
  } finally {
    cdp.close();
    await killProcessTree(proc);
  }

  await new Promise((r) => setTimeout(r, 2000));

  // ---------------------------------------------------------------------------
  // FLOW C: Explicit logout -> Restart -> Login screen appears
  // ---------------------------------------------------------------------------
  log('Executing Flow C: Explicit Logout & Subsequent Restart...');
  ({ proc, cdp } = await launchElectron());

  try {
    // Wait for workspace to open
    await waitForSelector(cdp, '[data-testid="insiderview-app-shell"]', 20000);
    await new Promise((r) => setTimeout(r, 800));

    // Open user profile menu in TopToolbar
    await cdp.eval(`document.querySelector('[data-testid="titlebar-user-badge"]')?.click()`);
    await waitForSelector(cdp, '[data-testid="logout-btn"]');
    await new Promise((r) => setTimeout(r, 300));
    await cdp.captureScreenshot('flow_c_1_logout_menu.png');

    // Click Logout
    await cdp.eval(`document.querySelector('[data-testid="logout-btn"]')?.click()`);
    // Wait for login screen to appear after logout
    await waitForSelector(cdp, '[data-testid="auth-screen"]');
    await new Promise((r) => setTimeout(r, 500));
    await cdp.captureScreenshot('flow_c_2_login_after_logout.png');
    log('Logout executed cleanly.');
  } finally {
    cdp.close();
    await killProcessTree(proc);
  }

  await new Promise((r) => setTimeout(r, 2000));

  // Restart application after logout
  log('Relaunching application after logout to verify Login screen appears...');
  ({ proc, cdp } = await launchElectron());

  try {
    // Wait for splash check to complete and Login screen to display
    await waitForSelector(cdp, '[data-testid="auth-screen"]', 15000);
    await new Promise((r) => setTimeout(r, 500));
    await cdp.captureScreenshot('flow_c_3_restart_after_logout_login.png');
    log('Flow C passed cleanly. Application correctly requires login after explicit logout.');
  } finally {
    cdp.close();
    await killProcessTree(proc);
  }

  log('ALL 3 VISUAL ACCEPTANCE FLOWS PASSED SUCCESSFULLY!');
}

run().catch((err) => {
  console.error(`Verification failed: ${err.stack || err.message}`);
  process.exit(1);
});
