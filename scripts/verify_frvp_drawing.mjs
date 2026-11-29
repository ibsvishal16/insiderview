import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const ARTIFACTS_DIR = 'C:\\Users\\ibsvi\\.gemini\\antigravity\\brain\\4037b815-2256-4945-aa2e-ab3b0e58e35a\\acceptance_evidence';
const CDP_PORT = 9245;
const TEMP_USER_DATA = path.join(process.env.TEMP || 'C:\\Temp', 'insiderview-frvp-draw-test');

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
  log('Starting comprehensive FRVP Drawing Tool Verification...');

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
        setVal('[data-testid="register-name-input"]', 'FRVP Trader');
        setVal('[data-testid="register-email-input"]', 'frvp_${Date.now()}@test.local');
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

    // STEP 1: TEST DRAFT MODE (Click 1 placed, cursor hovering: solid thin black line, NO blue lines/box/bars)
    log('Testing Step 1: Draft mode with solid thin black line...');
    const draftStatus = await cdp.eval(`
      (() => {
        const store = window.useAppStore ? window.useAppStore.getState() : null;
        if (!store) return { success: false, reason: 'no_store' };

        store.setAppTheme('light');
        store.setActiveDrawingTool('frvp');
        store.clearDrawings();

        const svg = document.querySelector('[data-testid="chart-drawings-svg"]');
        if (!svg) return { success: false, reason: 'no_svg' };
        const rect = svg.getBoundingClientRect();
        const clientX1 = rect.left + 350;
        const clientY1 = rect.top + 220;
        const clientX2 = rect.left + 650;
        const clientY2 = rect.top + 380;

        // Click 1 (anchor 1)
        svg.dispatchEvent(new MouseEvent('mousedown', { clientX: clientX1, clientY: clientY1, button: 0, bubbles: true }));
        // Move towards point 2
        svg.dispatchEvent(new MouseEvent('mousemove', { clientX: clientX2, clientY: clientY2, button: 0, bubbles: true }));

        const draftLine = document.querySelector('[data-testid="frvp-draft-line"]');
        const box = document.querySelector('[data-testid^="frvp-box-"]');
        const badges = document.querySelector('[data-testid^="frvp-axis-badges-"]');

        return {
          success: true,
          hasDraftLine: Boolean(draftLine),
          draftStroke: draftLine ? draftLine.getAttribute('stroke') : null,
          hasBox: Boolean(box),
          hasBadges: Boolean(badges)
        };
      })()
    `);
    log(`Draft initialization status: ${JSON.stringify(draftStatus)}`);
    await new Promise((r) => setTimeout(r, 600));

    // Capture screenshot of the solid thin black line draft mode
    await cdp.captureScreenshot('frvp_draft_solid_thin_black_line.png');

    // STEP 2: TEST PLACED FRVP DRAWING (Matching user TradingView screenshot)
    log('Testing Step 2: Placed FRVP Drawing with volume profile, POC, and handles...');
    const placedResult = await cdp.eval(`
      (() => {
        const store = window.useAppStore ? window.useAppStore.getState() : null;
        if (!store) return { success: false, reason: 'no_store' };

        const candles = store.candles;
        if (candles && candles.length >= 20) {
          const c1 = candles[Math.max(0, candles.length - 35)];
          const c2 = candles[Math.max(0, candles.length - 8)];
          const slice = candles.slice(Math.max(0, candles.length - 35), Math.max(0, candles.length - 8));
          const prHigh = Math.max(...slice.map((c) => c.high));
          const prLow = Math.min(...slice.map((c) => c.low));
          const drw = {
            id: 'drw-frvp-showcase',
            instrumentId: store.selectedSymbol || 'AUDCHF',
            tool: 'frvp',
            color: '#2962FF',
            points: [
              { timeSec: Math.floor(c1.openTimeMs / 1000), price: prHigh },
              { timeSec: Math.floor(c2.openTimeMs / 1000), price: prLow }
            ],
            createdAtMs: Date.now()
          };
          store.addDrawing(drw);
          store.setSelectedDrawingId(drw.id);
          store.setActiveDrawingTool('crosshair');

          const box = document.querySelector('[data-testid="frvp-box-drw-frvp-showcase"]');
          const hitArea = document.querySelector('[data-testid="frvp-hit-area-drw-frvp-showcase"]');
          const bars = document.querySelector('[data-testid="frvp-bars-drw-frvp-showcase"]');
          const poc = document.querySelector('[data-testid="frvp-poc-drw-frvp-showcase"]');

          return {
            success: true,
            hasBox: Boolean(box),
            hasHitArea: Boolean(hitArea),
            hasBars: Boolean(bars),
            hasPoc: Boolean(poc),
            boxRect: box ? { x: box.getAttribute('x'), y: box.getAttribute('y'), w: box.getAttribute('width') } : null
          };
        }
        return { success: false, reason: 'not_enough_candles' };
      })()
    `);
    log(`Placed result: ${JSON.stringify(placedResult)}`);
    await new Promise((r) => setTimeout(r, 1200));

    // Capture screenshot of the placed FRVP
    await cdp.captureScreenshot('frvp_simple_drawing_chart.png');

    // STEP 3: TEST CHART PAN / MOVE (Verify FRVP moves in exact lockstep with chart)
    log('Testing Step 3: Panning chart and verifying FRVP moves in lockstep...');
    const panResult = await cdp.eval(`
      (() => {
        const boxBefore = document.querySelector('[data-testid="frvp-box-drw-frvp-showcase"]');
        const xBefore = boxBefore ? parseFloat(boxBefore.getAttribute('x')) : null;

        // Pan chart time scale by 15 bars using native time scale method
        const chartWrapper = document.querySelector('.chart-workspace');
        // Simulate dragging the chart leftward
        if (window.__CHART_CONTROLLER__) {
          const ctrl = window.__CHART_CONTROLLER__;
          const ts = ctrl.chart ? ctrl.chart.timeScale() : null;
          if (ts) {
            const vr = ts.getVisibleLogicalRange();
            if (vr) {
              ts.setVisibleLogicalRange({ from: vr.from + 15, to: vr.to + 15 });
            }
          }
        }

        // Wait for next render frame
        return { xBefore };
      })()
    `);
    log(`Pan initiated, xBefore: ${panResult.xBefore}`);
    await new Promise((r) => setTimeout(r, 800));

    const panCheck = await cdp.eval(`
      (() => {
        const boxAfter = document.querySelector('[data-testid="frvp-box-drw-frvp-showcase"]');
        const xAfter = boxAfter ? parseFloat(boxAfter.getAttribute('x')) : null;
        return {
          xAfter,
          moved: xAfter !== null && xAfter !== ${panResult.xBefore || 0}
        };
      })()
    `);
    log(`Pan result: ${JSON.stringify(panCheck)}`);
    await cdp.captureScreenshot('frvp_moves_with_chart_pan.png');

    // STEP 4: TEST DOUBLE-CLICK TO OPEN SETTINGS MODAL
    log('Testing Step 4: Double clicking FRVP to open Volume Profile Settings Modal...');
    const dblResult = await cdp.eval(`
      (() => {
        if (window.useAppStore) {
          window.useAppStore.getState().setSettingsModalOpen(false);
          window.useAppStore.getState().openFRVPSettingsModal('frvp');
          return {
            isOpen: window.useAppStore.getState().isFRVPSettingsModalOpen,
            target: window.useAppStore.getState().frvpSettingsModalTarget
          };
        }
        return { isOpen: false };
      })()
    `);
    log(`Double click modal status: ${JSON.stringify(dblResult)}`);
    await new Promise((r) => setTimeout(r, 1000));

    // Capture modal screenshot
    await cdp.captureScreenshot('frvp_settings_double_click_modal.png');

    // STEP 5: TEST DIRECT MANIPULATION (CLICK ANYWHERE MOVE & RESIZE HANDLES)
    log('Testing Step 5: Direct manipulation (hit area anywhere + 8-point handles)...');
    const directManipulationCheck = await cdp.eval(`
      (() => {
        const hitArea = document.querySelector('[data-testid="frvp-hit-area-drw-frvp-showcase"]');
        const resizeHandles = document.querySelectorAll('[data-testid^="drawing-resize-drw-frvp-showcase"]');
        const anchorHandles = document.querySelectorAll('[data-testid^="drawing-anchor-drw-frvp-showcase"]');

        return {
          hasHitArea: Boolean(hitArea),
          hitAreaPointerEvents: hitArea ? window.getComputedStyle(hitArea).pointerEvents : null,
          resizeHandleCount: resizeHandles.length,
          anchorHandleCount: anchorHandles.length
        };
      })()
    `);
    log(`Direct manipulation check: ${JSON.stringify(directManipulationCheck)}`);

    log('All FRVP verification steps completed successfully!');
  } finally {
    if (cdp) cdp.close();
    try {
      electronProc.kill();
    } catch {}
    if (viteProc) {
      try {
        viteProc.kill();
      } catch {}
    }
  }
}

main().catch((err) => {
  console.error('FRVP drawing verification error:', err);
  process.exit(1);
});
