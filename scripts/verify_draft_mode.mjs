import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const ARTIFACTS_DIR = 'C:\\Users\\ibsvi\\.gemini\\antigravity\\brain\\4037b815-2256-4945-aa2e-ab3b0e58e35a\\acceptance_evidence';
const CDP_PORT = 9246;

async function run() {
  const electronExe = path.join(PROJECT_ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const tempUser = path.join(process.env.TEMP || 'C:\\Temp', 'frvp-draft-shot-' + Date.now());
  const electronProc = spawn(electronExe, [PROJECT_ROOT, `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${tempUser}`], { env, stdio: 'ignore' });

  try {
    const deadline = Date.now() + 15000;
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
      await new Promise((r) => setTimeout(r, 400));
    }

    if (!wsUrl) throw new Error('CDP target not found');
    const ws = new WebSocket(wsUrl);
    await new Promise((r) => (ws.onopen = r));

    let id = 1;
    const send = (method, params = {}) =>
      new Promise((resolve) => {
        const curId = id++;
        const handler = (evt) => {
          const msg = JSON.parse(evt.data);
          if (msg.id === curId) {
            ws.removeEventListener('message', handler);
            resolve(msg.result);
          }
        };
        ws.addEventListener('message', handler);
        ws.send(JSON.stringify({ id: curId, method, params }));
      });

    await send('Runtime.enable');

    // Handle initial auth/dismiss
    await send('Runtime.evaluate', {
      expression: `
      (() => {
        const store = window.useAppStore ? window.useAppStore.getState() : null;
        if (!store) return;
        store.setAppTheme('light');
        document.querySelector('[data-testid="dismiss-legacy-btn"]')?.click();
      })()
    `,
    });

    await new Promise((r) => setTimeout(r, 2000));

    // Handle registration if needed
    await send('Runtime.evaluate', {
      expression: `
      (() => {
        const regTab = document.querySelector('[data-testid="auth-tab-register"]');
        if (regTab) {
          regTab.click();
          const setVal = (sel, val) => {
            const el = document.querySelector(sel);
            if (!el) return;
            const s = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
            s.call(el, val);
            el.dispatchEvent(new Event('input', { bubbles: true }));
          };
          setVal('[data-testid="register-name-input"]', 'Trader Draft');
          setVal('[data-testid="register-email-input"]', 'draft_${Date.now()}@test.local');
          setVal('[data-testid="register-password-input"]', 'FullPass2026!');
          setVal('[data-testid="register-confirm-input"]', 'FullPass2026!');
          const terms = document.querySelector('[data-testid="register-terms-checkbox"]');
          if (terms && !terms.checked) terms.click();
          document.querySelector('[data-testid="register-submit-btn"]')?.click();
        }
      })()
    `,
    });

    await new Promise((r) => setTimeout(r, 2000));

    // Activate FRVP tool and dispatch click 1 and mousemove
    const draftStatus = await send('Runtime.evaluate', {
      returnByValue: true,
      expression: `
      (() => {
        const store = window.useAppStore ? window.useAppStore.getState() : null;
        if (!store) return { success: false };
        store.setAppTheme('light');
        store.setActiveDrawingTool('frvp');
        store.clearDrawings();

        const svg = document.querySelector('[data-testid="chart-drawings-svg"]');
        if (!svg) return { success: false, reason: 'no_svg' };
        const rect = svg.getBoundingClientRect();
        const clientX1 = rect.left + 320;
        const clientY1 = rect.top + 180;
        const clientX2 = rect.left + 640;
        const clientY2 = rect.top + 360;

        // MouseDown at point 1
        svg.dispatchEvent(new MouseEvent('mousedown', { clientX: clientX1, clientY: clientY1, button: 0, bubbles: true }));
        // MouseMove towards point 2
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
    `,
    });

    console.log('Draft test status:', JSON.stringify(draftStatus.value));
    await new Promise((r) => setTimeout(r, 600));

    // Capture screenshot of the solid thin black line
    const snap = await send('Page.captureScreenshot', { format: 'png' });
    if (snap && snap.data) {
      fs.writeFileSync(path.join(ARTIFACTS_DIR, 'frvp_draft_solid_thin_black_line.png'), Buffer.from(snap.data, 'base64'));
      console.log('Saved frvp_draft_solid_thin_black_line.png');
    }

    ws.close();
  } finally {
    try {
      electronProc.kill();
    } catch {}
  }
}

run().catch((err) => {
  console.error('Draft test error:', err);
  process.exit(1);
});
