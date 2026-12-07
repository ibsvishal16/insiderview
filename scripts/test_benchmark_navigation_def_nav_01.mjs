/**
 * BENCH-003A B05 DEF-NAV-01 VALIDATION SUITE
 * Benchmark Registration & UI Mount Readiness Correction Test Suite
 *
 * Verifies:
 * 1. Delayed React / store hydration condition polling.
 * 2. Active route and auth state detection (UNAUTHENTICATED vs AUTHENTICATED).
 * 3. Fresh registration tab switching and selector presence.
 * 4. Form field population and validation constraint satisfaction (password strength, matching confirm, terms acceptance).
 * 5. Registration submission and transition to AUTHENTICATED.
 * 6. Registration validation error handling and fail-closed diagnostics.
 * 7. OrderBook UI mount gate: rejects unauthenticated route.
 * 8. OrderBook UI mount gate: rejects missing/unmounted [data-testid="orderbook-panel"].
 * 9. OrderBook UI mount gate: verifies uncollapsed dock and valid selectedInstrumentId.
 * 10. Strict workload abort: benchmark stream cannot be launched if any UI mount readiness gate fails.
 */

import assert from 'node:assert';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import {
  ensureAuthenticatedWorkspace,
  ensureOrderBookMounted,
} from './benchmark_b05_production_orderbook.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

console.log('================================================================');
console.log(' BENCH-003A B05 DEF-NAV-01 REGISTRATION & UI MOUNT TEST SUITE');
console.log('================================================================\n');

let testsPassed = 0;
let testsFailed = 0;

async function runTest(testNumber, name, fn) {
  try {
    process.stdout.write(`TEST ${testNumber}: ${name}... `);
    await fn();
    console.log('PASS');
    testsPassed++;
  } catch (err) {
    console.log(`FAIL\n   Error: ${err.message}\n   Stack: ${err.stack}`);
    testsFailed++;
  }
}

/**
 * Creates a mock CDP client wrapping a JSDOM window
 */
function createMockCdp(dom) {
  return {
    eval: async (code) => {
      return dom.window.eval(code);
    },
    send: async () => ({}),
  };
}

// ---------------------------------------------------------------------------
// TEST 1: Delayed React / store hydration condition polling
// ---------------------------------------------------------------------------
await runTest(1, 'Delayed React / store hydration condition polling', async () => {
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="root"></div></body></html>', {
    runScripts: 'dangerously',
  });

  // Delayed hydration: window.__appStore becomes available after 250ms
  setTimeout(() => {
    let currentAuthState = 'AUTHENTICATED';
    dom.window.__appStore = {
      getState: () => ({
        authState: currentAuthState,
        currentUser: { id: 'usr-bench-1' },
      }),
    };
    const ws = dom.window.document.createElement('div');
    ws.className = 'workspace-body';
    dom.window.document.body.appendChild(ws);
  }, 250);

  const cdp = createMockCdp(dom);
  const result = await ensureAuthenticatedWorkspace({
    cdp,
    log: () => {},
    maxWaitMs: 3000,
  });

  assert.strictEqual(result, true, 'Must successfully resolve after hydration');

  // Verify timeout handling when store never hydrates
  const unhydratedDom = new JSDOM('<!DOCTYPE html><html><body></body></html>', {
    runScripts: 'dangerously',
  });
  const unhydratedCdp = createMockCdp(unhydratedDom);
  let timedOut = false;
  try {
    await ensureAuthenticatedWorkspace({
      cdp: unhydratedCdp,
      log: () => {},
      maxWaitMs: 500,
    });
  } catch (err) {
    if (err.message.includes('CRITICAL TIMEOUT:') && (err.message.includes('__APP_STORE__') || err.message.includes('__appStore'))) {
      timedOut = true;
    }
  }
  assert.strictEqual(timedOut, true, 'Must fail-closed with timeout when store never hydrates');
});

// ---------------------------------------------------------------------------
// TEST 2: Active route and auth state detection (UNAUTHENTICATED vs AUTHENTICATED)
// ---------------------------------------------------------------------------
await runTest(2, 'Active route and auth state detection (UNAUTHENTICATED vs AUTHENTICATED)', async () => {
  const dom = new JSDOM(`
    <!DOCTYPE html>
    <html>
      <body>
        <div class="workspace-body"></div>
      </body>
    </html>
  `, { runScripts: 'dangerously' });

  dom.window.__appStore = {
    getState: () => ({
      authState: 'AUTHENTICATED',
      currentUser: { id: 'existing-session' },
    }),
  };

  let registrationTriggered = false;
  dom.window.document.addEventListener('click', (e) => {
    if (e.target?.getAttribute('data-testid')?.includes('auth-tab-register')) {
      registrationTriggered = true;
    }
  });

  const cdp = createMockCdp(dom);
  const result = await ensureAuthenticatedWorkspace({
    cdp,
    log: () => {},
    maxWaitMs: 3000,
  });

  assert.strictEqual(result, true, 'Already authenticated session should resolve true');
  assert.strictEqual(registrationTriggered, false, 'Already authenticated session must skip registration');
});

// ---------------------------------------------------------------------------
// TEST 3: Fresh registration tab switching and selector presence
// ---------------------------------------------------------------------------
await runTest(3, 'Fresh registration tab switching and selector presence', async () => {
  const dom = new JSDOM(`
    <!DOCTYPE html>
    <html>
      <body>
        <div data-testid="auth-screen">
          <button data-testid="auth-tab-login" aria-selected="true">Sign In</button>
          <button data-testid="auth-tab-register" aria-selected="false">Create Account</button>
          <div id="form-container"></div>
        </div>
      </body>
    </html>
  `, { runScripts: 'dangerously' });

  let tabClicked = false;
  const regTab = dom.window.document.querySelector('[data-testid="auth-tab-register"]');
  regTab.addEventListener('click', () => {
    tabClicked = true;
    regTab.setAttribute('aria-selected', 'true');
    const container = dom.window.document.getElementById('form-container');
    container.innerHTML = `
      <input data-testid="register-name-input" />
      <input data-testid="register-email-input" />
      <input data-testid="register-password-input" />
      <input data-testid="register-confirm-input" />
      <input type="checkbox" data-testid="register-terms-checkbox" />
      <button data-testid="register-submit-btn">Register</button>
    `;
  });

  let authState = 'UNAUTHENTICATED';
  dom.window.__appStore = {
    getState: () => ({
      authState,
      currentUser: null,
    }),
  };

  // Allow registration submission to transition to authenticated
  dom.window.document.addEventListener('click', (e) => {
    if (e.target?.getAttribute('data-testid') === 'register-submit-btn') {
      setTimeout(() => {
        authState = 'AUTHENTICATED';
        const screen = dom.window.document.querySelector('[data-testid="auth-screen"]');
        if (screen) screen.remove();
        const ws = dom.window.document.createElement('div');
        ws.className = 'workspace-body';
        dom.window.document.body.appendChild(ws);
      }, 50);
    }
  });

  const cdp = createMockCdp(dom);
  const result = await ensureAuthenticatedWorkspace({
    cdp,
    log: () => {},
    maxWaitMs: 3000,
  });

  assert.strictEqual(tabClicked, true, 'Registration tab must be clicked');
  assert.strictEqual(result, true, 'Must complete authentication workflow');
});

// ---------------------------------------------------------------------------
// TEST 4: Form field population and validation constraint satisfaction
// ---------------------------------------------------------------------------
await runTest(4, 'Form field population and validation constraint satisfaction', async () => {
  const dom = new JSDOM(`
    <!DOCTYPE html>
    <html>
      <body>
        <div data-testid="auth-screen">
          <button data-testid="auth-tab-register" aria-selected="true">Create Account</button>
          <input data-testid="register-name-input" />
          <input data-testid="register-email-input" />
          <input data-testid="register-password-input" />
          <input data-testid="register-confirm-input" />
          <input type="checkbox" data-testid="register-terms-checkbox" />
          <button data-testid="register-submit-btn">Register</button>
        </div>
      </body>
    </html>
  `, { runScripts: 'dangerously' });

  let recordedValues = {};
  const submitBtn = dom.window.document.querySelector('[data-testid="register-submit-btn"]');
  submitBtn.addEventListener('click', () => {
    recordedValues = {
      name: dom.window.document.querySelector('[data-testid="register-name-input"]').value,
      email: dom.window.document.querySelector('[data-testid="register-email-input"]').value,
      password: dom.window.document.querySelector('[data-testid="register-password-input"]').value,
      confirm: dom.window.document.querySelector('[data-testid="register-confirm-input"]').value,
      terms: dom.window.document.querySelector('[data-testid="register-terms-checkbox"]').checked,
    };
    // Transition to authenticated
    setTimeout(() => {
      dom.window.__appStore = {
        getState: () => ({ authState: 'AUTHENTICATED', currentUser: { id: 'bench' } }),
      };
      dom.window.document.querySelector('[data-testid="auth-screen"]')?.remove();
      const ws = dom.window.document.createElement('div');
      ws.className = 'workspace-body';
      dom.window.document.body.appendChild(ws);
    }, 50);
  });

  dom.window.__appStore = {
    getState: () => ({
      authState: 'UNAUTHENTICATED',
      currentUser: null,
    }),
  };

  const cdp = createMockCdp(dom);
  await ensureAuthenticatedWorkspace({
    cdp,
    log: () => {},
    maxWaitMs: 3000,
  });

  // Verify constraints
  assert.strictEqual(recordedValues.name, 'Benchmark Engineer', 'Name must be set');
  assert(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recordedValues.email), 'Email must be valid email format');
  assert.strictEqual(recordedValues.password.length >= 8, true, 'Password must be >= 8 chars');
  assert(/[A-Z]/.test(recordedValues.password), 'Password must contain uppercase');
  assert(/[0-9]/.test(recordedValues.password), 'Password must contain digit');
  assert(/[^A-Za-z0-9]/.test(recordedValues.password), 'Password must contain special character');
  assert.strictEqual(recordedValues.password, recordedValues.confirm, 'Password and confirm must match');
  assert.strictEqual(recordedValues.terms, true, 'Terms must be checked');
});

// ---------------------------------------------------------------------------
// TEST 5: Registration submission and transition to AUTHENTICATED
// ---------------------------------------------------------------------------
await runTest(5, 'Registration submission and transition to AUTHENTICATED', async () => {
  const dom = new JSDOM(`
    <!DOCTYPE html>
    <html>
      <body>
        <div data-testid="auth-screen">
          <button data-testid="auth-tab-register">Create Account</button>
          <input data-testid="register-name-input" />
          <input data-testid="register-email-input" />
          <input data-testid="register-password-input" />
          <input data-testid="register-confirm-input" />
          <input type="checkbox" data-testid="register-terms-checkbox" />
          <button data-testid="register-submit-btn">Register</button>
        </div>
      </body>
    </html>
  `, { runScripts: 'dangerously' });

  let state = 'UNAUTHENTICATED';
  dom.window.__appStore = {
    getState: () => ({
      authState: state,
      currentUser: state === 'AUTHENTICATED' ? { id: 'bench-user-123' } : null,
    }),
  };

  const submitBtn = dom.window.document.querySelector('[data-testid="register-submit-btn"]');
  submitBtn.addEventListener('click', () => {
    setTimeout(() => {
      state = 'AUTHENTICATED';
      dom.window.document.querySelector('[data-testid="auth-screen"]')?.remove();
      const ws = dom.window.document.createElement('div');
      ws.className = 'workspace-body';
      dom.window.document.body.appendChild(ws);
    }, 100);
  });

  const cdp = createMockCdp(dom);
  const res = await ensureAuthenticatedWorkspace({
    cdp,
    log: () => {},
    maxWaitMs: 3000,
  });

  assert.strictEqual(res, true, 'Must return true on authenticated transition');
  assert.strictEqual(dom.window.__appStore.getState().authState, 'AUTHENTICATED');
});

// ---------------------------------------------------------------------------
// TEST 6: Registration validation error handling and fail-closed diagnostics
// ---------------------------------------------------------------------------
await runTest(6, 'Registration validation error handling and fail-closed diagnostics', async () => {
  // Subtest 6A: Generic validation error fails closed
  const domErr = new JSDOM(`
    <!DOCTYPE html>
    <html>
      <body>
        <div data-testid="auth-screen">
          <button data-testid="auth-tab-register">Create Account</button>
          <input data-testid="register-name-input" />
          <input data-testid="register-email-input" />
          <input data-testid="register-password-input" />
          <input data-testid="register-confirm-input" />
          <input type="checkbox" data-testid="register-terms-checkbox" />
          <button data-testid="register-submit-btn">Register</button>
          <div data-testid="auth-error-banner" style="display:none"></div>
        </div>
      </body>
    </html>
  `, { runScripts: 'dangerously' });

  domErr.window.__appStore = {
    getState: () => ({ authState: 'UNAUTHENTICATED', currentUser: null }),
  };

  const submitBtn = domErr.window.document.querySelector('[data-testid="register-submit-btn"]');
  submitBtn.addEventListener('click', () => {
    setTimeout(() => {
      const banner = domErr.window.document.querySelector('[data-testid="auth-error-banner"]');
      banner.style.display = 'block';
      banner.textContent = 'Account registration failed: Rate limit exceeded';
    }, 100);
  });

  let threwError = false;
  try {
    await ensureAuthenticatedWorkspace({
      cdp: createMockCdp(domErr),
      log: () => {},
      maxWaitMs: 2000,
    });
  } catch (err) {
    if (err.message.includes('Rate limit exceeded')) {
      threwError = true;
    }
  }
  assert.strictEqual(threwError, true, 'Must fail-closed when registration returns an error banner');

  // Subtest 6B: 'Already exists' error switches to sign-in tab
  const domExists = new JSDOM(`
    <!DOCTYPE html>
    <html>
      <body>
        <div data-testid="auth-screen">
          <button data-testid="auth-tab-register">Create Account</button>
          <button data-testid="auth-tab-login">Sign In</button>
          <input data-testid="register-name-input" />
          <input data-testid="register-email-input" />
          <input data-testid="register-password-input" />
          <input data-testid="register-confirm-input" />
          <input type="checkbox" data-testid="register-terms-checkbox" />
          <button data-testid="register-submit-btn">Register</button>
          <div data-testid="auth-error-banner" style="display:none"></div>
          <div id="login-container" style="display:none">
            <input data-testid="login-email-input" />
            <input data-testid="login-password-input" />
            <button data-testid="login-submit-btn">Sign In</button>
          </div>
        </div>
      </body>
    </html>
  `, { runScripts: 'dangerously' });

  let existsState = 'UNAUTHENTICATED';
  domExists.window.__appStore = {
    getState: () => ({ authState: existsState, currentUser: null }),
  };

  const regSubmit = domExists.window.document.querySelector('[data-testid="register-submit-btn"]');
  regSubmit.addEventListener('click', () => {
    setTimeout(() => {
      const banner = domExists.window.document.querySelector('[data-testid="auth-error-banner"]');
      banner.style.display = 'block';
      banner.textContent = 'User already exists with this email';
    }, 50);
  });

  const loginTab = domExists.window.document.querySelector('[data-testid="auth-tab-login"]');
  loginTab.addEventListener('click', () => {
    domExists.window.document.getElementById('login-container').style.display = 'block';
    domExists.window.document.querySelector('[data-testid="auth-error-banner"]').style.display = 'none';
  });

  const loginSubmit = domExists.window.document.querySelector('[data-testid="login-submit-btn"]');
  loginSubmit.addEventListener('click', () => {
    setTimeout(() => {
      existsState = 'AUTHENTICATED';
      domExists.window.document.querySelector('[data-testid="auth-screen"]')?.remove();
      const ws = domExists.window.document.createElement('div');
      ws.className = 'workspace-body';
      domExists.window.document.body.appendChild(ws);
    }, 50);
  });

  const existsRes = await ensureAuthenticatedWorkspace({
    cdp: createMockCdp(domExists),
    log: () => {},
    maxWaitMs: 3000,
  });
  assert.strictEqual(existsRes, true, 'Must recover gracefully when account already exists');
});

// ---------------------------------------------------------------------------
// TEST 7: OrderBook UI mount gate: rejects unauthenticated route
// ---------------------------------------------------------------------------
await runTest(7, 'OrderBook UI mount gate: rejects unauthenticated route', async () => {
  const dom = new JSDOM(`
    <!DOCTYPE html>
    <html>
      <body>
        <div data-testid="orderbook-panel" style="width:400px; height:600px; display:block;">
          <span data-testid="orderbook-status-badge">LIVE</span>
          <button data-testid="orderbook-depth-trigger">50</button>
        </div>
      </body>
    </html>
  `, { runScripts: 'dangerously' });

  const obElem = dom.window.document.querySelector('[data-testid="orderbook-panel"]');
  Object.defineProperty(obElem, 'offsetWidth', { value: 400 });
  Object.defineProperty(obElem, 'offsetHeight', { value: 600 });

  dom.window.__appStore = {
    getState: () => ({
      authState: 'UNAUTHENTICATED',
      selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
    }),
    setSelectedInstrument: () => {},
    setIsOrderBookEnabled: () => {},
    setWorkspaceLayout: () => {},
    setRightDockTab: () => {},
  };

  let rejected = false;
  try {
    await ensureOrderBookMounted({
      cdp: createMockCdp(dom),
      log: () => {},
      maxWaitMs: 1000,
    });
  } catch (err) {
    if (err.message.includes("CRITICAL PRE-STREAM MOUNT GATE FAILURE: Auth state is 'UNAUTHENTICATED'")) {
      rejected = true;
    }
  }
  assert.strictEqual(rejected, true, 'Must reject when auth state is UNAUTHENTICATED');
});

// ---------------------------------------------------------------------------
// TEST 8: OrderBook UI mount gate: rejects missing/unmounted [data-testid="orderbook-panel"]
// ---------------------------------------------------------------------------
await runTest(8, 'OrderBook UI mount gate: rejects missing/unmounted [data-testid="orderbook-panel"]', async () => {
  const dom = new JSDOM(`
    <!DOCTYPE html>
    <html>
      <body>
        <div class="workspace-body">
          <div data-testid="right-watchlist" data-collapsed="false"></div>
          <!-- Notice: orderbook-panel is missing -->
        </div>
      </body>
    </html>
  `, { runScripts: 'dangerously' });

  dom.window.__appStore = {
    getState: () => ({
      authState: 'AUTHENTICATED',
      selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
    }),
    setSelectedInstrument: () => {},
    setIsOrderBookEnabled: () => {},
    setWorkspaceLayout: () => {},
    setRightDockTab: () => {},
  };

  let rejected = false;
  try {
    await ensureOrderBookMounted({
      cdp: createMockCdp(dom),
      log: () => {},
      maxWaitMs: 600,
    });
  } catch (err) {
    if (err.message.includes('OrderBookPanel is NOT mounted in DOM')) {
      rejected = true;
    }
  }
  assert.strictEqual(rejected, true, 'Must reject when orderbook-panel is not in the DOM');
});

// ---------------------------------------------------------------------------
// TEST 9: OrderBook UI mount gate: verifies uncollapsed dock and valid selectedInstrumentId
// ---------------------------------------------------------------------------
await runTest(9, 'OrderBook UI mount gate: verifies uncollapsed dock, geometry, ancestors, and valid instrument', async () => {
  const dom = new JSDOM(`
    <!DOCTYPE html>
    <html>
      <body>
        <div class="workspace-body">
          <div data-testid="right-watchlist" data-collapsed="false">
            <div data-testid="orderbook-panel" style="width:400px; height:600px; display:block;">
              <span data-testid="orderbook-status-badge">LIVE</span>
              <button data-testid="orderbook-depth-trigger">50</button>
            </div>
          </div>
        </div>
      </body>
    </html>
  `, { runScripts: 'dangerously' });

  // JSDOM does not compute layout offsets by default; stub offsetWidth/offsetHeight
  const obElem = dom.window.document.querySelector('[data-testid="orderbook-panel"]');
  Object.defineProperty(obElem, 'offsetWidth', { value: 400 });
  Object.defineProperty(obElem, 'offsetHeight', { value: 600 });

  let storeInstrumentId = 'BINANCE:SPOT:BTCUSDT';
  dom.window.__appStore = {
    getState: () => ({
      authState: 'AUTHENTICATED',
      selectedInstrumentId: storeInstrumentId,
      rightDockTab: 'orderbook',
      workspaceLayout: { watchlistCollapsed: false },
    }),
    setSelectedInstrument: (inst) => { storeInstrumentId = inst.id; },
    setIsOrderBookEnabled: () => {},
    setWorkspaceLayout: () => {},
    setRightDockTab: () => {},
  };

  const mountInfo = await ensureOrderBookMounted({
    cdp: createMockCdp(dom),
    log: () => {},
    maxWaitMs: 2000,
  });

  assert.strictEqual(mountInfo.mounted, true, 'Must report mounted: true');
  assert.strictEqual(mountInfo.visible, true, 'Must report visible: true');
  assert.strictEqual(mountInfo.hasGeometry, true, 'Must report hasGeometry: true');
  assert.strictEqual(mountInfo.ancestorCheckPassed, true, 'Must report ancestorCheckPassed: true');
  assert.strictEqual(mountInfo.selectedInstrumentId, 'BINANCE:SPOT:BTCUSDT');

  // Verify rejection if ancestor is hidden
  const hiddenAncestorDom = new JSDOM(`
    <!DOCTYPE html>
    <html>
      <body>
        <div class="workspace-body" style="display: none;">
          <div data-testid="right-watchlist" data-collapsed="false">
            <div data-testid="orderbook-panel" style="width:400px; height:600px; display:block;">
              <span data-testid="orderbook-status-badge">LIVE</span>
              <button data-testid="orderbook-depth-trigger">50</button>
            </div>
          </div>
        </div>
      </body>
    </html>
  `, { runScripts: 'dangerously' });
  const hiddenOb = hiddenAncestorDom.window.document.querySelector('[data-testid="orderbook-panel"]');
  Object.defineProperty(hiddenOb, 'offsetWidth', { value: 400 });
  Object.defineProperty(hiddenOb, 'offsetHeight', { value: 600 });
  hiddenAncestorDom.window.__appStore = dom.window.__appStore;
  let hiddenAncestorRejected = false;
  try {
    await ensureOrderBookMounted({
      cdp: createMockCdp(hiddenAncestorDom),
      log: () => {},
      maxWaitMs: 600,
    });
  } catch (err) {
    if (err.message.includes('OrderBookPanel is in DOM but hidden, collapsed, or zero-geometry')) {
      hiddenAncestorRejected = true;
    }
  }
  assert.strictEqual(hiddenAncestorRejected, true, 'Must reject when ancestor is hidden');

  // Verify rejection if instrumentId is mismatch
  dom.window.__appStore.setSelectedInstrument = () => {};
  storeInstrumentId = 'BINANCE:ETHUSDT';
  let rejected = false;
  try {
    await ensureOrderBookMounted({
      cdp: createMockCdp(dom),
      log: () => {},
      maxWaitMs: 600,
    });
  } catch (err) {
    if (err.message.includes("Selected instrument is 'BINANCE:ETHUSDT', expected 'BINANCE:SPOT:BTCUSDT'")) {
      rejected = true;
    }
  }
  assert.strictEqual(rejected, true, 'Must reject instrument mismatch');
});

// ---------------------------------------------------------------------------
// TEST 10: Strict workload abort: benchmark stream cannot be launched if any UI mount readiness gate fails
// ---------------------------------------------------------------------------
await runTest(10, 'Strict workload abort: benchmark stream cannot be launched if any UI mount readiness gate fails', async () => {
  const dom = new JSDOM(`
    <!DOCTYPE html>
    <html>
      <body>
        <!-- Application stuck on registration / unauthenticated -->
        <div data-testid="auth-screen"></div>
      </body>
    </html>
  `, { runScripts: 'dangerously' });

  dom.window.__appStore = {
    getState: () => ({ authState: 'UNAUTHENTICATED' }),
  };

  let streamLaunched = false;
  dom.window.__startOrderBookPacedBenchmark = () => {
    streamLaunched = true;
  };

  const cdp = createMockCdp(dom);

  // Runner execution sequence
  let runnerAborted = false;
  try {
    // Stage 1: Auth check
    await ensureAuthenticatedWorkspace({ cdp, log: () => {}, maxWaitMs: 300 });
    // Stage 2: UI mount check
    await ensureOrderBookMounted({ cdp, log: () => {}, maxWaitMs: 300 });
    // Stage 3: Stream launch
    await cdp.eval('window.__startOrderBookPacedBenchmark(60, 25)');
  } catch (err) {
    runnerAborted = true;
  }

  assert.strictEqual(runnerAborted, true, 'Benchmark runner must abort on failed gate');
  assert.strictEqual(streamLaunched, false, 'Workload stream must NEVER be launched when readiness gate fails');
});

// ---------------------------------------------------------------------------
// SUMMARY
// ---------------------------------------------------------------------------
console.log('\n================================================================');
console.log(`DEF-NAV-01 TEST RESULTS: ${testsPassed} PASSED, ${testsFailed} FAILED`);
console.log('================================================================');

if (testsFailed > 0) {
  process.exit(1);
} else {
  console.log('ALL DEF-NAV-01 TESTS PASSED SUCCESSFULLY.');
}
