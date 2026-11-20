# TASK 002 — P0 CREDENTIAL SECURITY & ELECTRON IPC HARDENING REPORT

**Project:** Insiderview Desktop (`E:\insiderview-desktop`)  
**Date:** November 19, 2026  
**Engineering Authority:** ChatGPT (Lead Software Architect & Engineering Manager)  
**Implementation Engineer:** Gemini  
**Status:** IMPLEMENTED & VERIFIED — PENDING ARCHITECT CODE REVIEW  

---

## 1. Files Inspected

1. `electron/backend-supervisor.ts` — Sidecar process spawn environment construction, credential injection, and lifecycle supervision.
2. `electron/ipc-handlers.ts` — Electron IPC registration, channel definitions, parameter sanitization, and backend proxying.
3. `electron/main.ts` — BrowserWindow creation, security policy attachment, and IPC handler initialization.
4. `electron/preload.ts` — ContextBridge API exposure and renderer isolation boundary.
5. `electron/security.ts` — CSP headers, webRequest interception, popup blocking, and navigation guards.
6. `electron/logger.ts` — Electron desktop structured JSONL audit logger (`logDesktopEvent`).
7. `backend/app/market_data/exness/config.py` — Pydantic `ExnessConfig`, validation rules, secret masking, and environment bindings.
8. `backend/app/market_data/__init__.py` — Exness initialization, SQLite persistence (`load_saved_exness_config`), and isolation from CoinDCX.
9. `src/test/setup.ts` — Vitest environment configuration, DOM polyfills, and canvas stubs.

---

## 2. Files Modified

| File | Changes Made |
| :--- | :--- |
| `electron/backend-supervisor.ts` | Removed all hardcoded fallback vendor credentials, Account IDs, API keys, secrets, and private endpoints. Implemented strict conditional propagation from `process.env`. |
| `electron/ipc-handlers.ts` | Exported `IpcSecurityError` and `validateIpcSender()`. Implemented `handleSecure()` wrapper applying strict sender and top-level mainFrame validation to all 40 `ipcMain.handle` endpoints. |
| `src/test/IpcSecurityAndCredentialSanitization.test.ts` | Added comprehensive automated test suite (9 test cases) verifying IPC frame validation, sender validation, credential sanitization, and provider independence. |

---

## 3. Credential Flow Before & After

### Before Remediation
1. `BackendSupervisor.spawn()` initialized the child environment dictionary for `python.exe` using nullish coalescing operators (`??`) with hardcoded string literals.
2. If `process.env.INSIDERVIEW_EXNESS_*` variables were not defined on the host system, the supervisor injected vendor account ID, live API key, HMAC secret, and private WebSocket endpoint strings into the sidecar process environment.
3. The application packaged sensitive vendor credentials directly in source code defaults.

### After Remediation
1. `BackendSupervisor.spawn()` constructs `childEnv` strictly from `process.env`.
2. `INSIDERVIEW_EXNESS_*` variables are forwarded to the child process **if and only if** explicitly present in `process.env`:
   - `INSIDERVIEW_EXNESS_ENABLED`
   - `INSIDERVIEW_EXNESS_ACCOUNT_ID`
   - `INSIDERVIEW_EXNESS_API_KEY`
   - `INSIDERVIEW_EXNESS_API_SECRET`
   - `INSIDERVIEW_EXNESS_REST_BASE_URL`
   - `INSIDERVIEW_EXNESS_WS_URL`
3. When these variables are absent from the host environment:
   - No Exness credentials or endpoints are passed to Python.
   - `ExnessConfig` initializes in its default secure state: `enabled=False`, `account_id=None`, `api_key=None`, `api_secret=None`, `rest_base_url=None`, `ws_url=None`.
   - `missing_requirements()` identifies absent credentials safely without crashing.
   - If the user configures Exness via the application UI, credentials are persisted in SQLite `settings` table and loaded on startup via `load_saved_exness_config`.
4. CoinDCX Spot, CoinDCX Futures, Binance, and internal market engines remain completely isolated and functional.

---

## 4. Confirmation of Hardcoded Credential Removal

- **Account ID Literal:** Removed from `electron/backend-supervisor.ts`. Global search across repository confirms 0 occurrences of the vendor account ID.
- **API Key Literal:** Removed from `electron/backend-supervisor.ts`. Global search across repository confirms 0 occurrences of vendor API key tokens.
- **API Secret Literal:** Removed from `electron/backend-supervisor.ts`. Global search across repository confirms 0 occurrences of vendor secret tokens.
- **Private Endpoints:** Removed from `electron/backend-supervisor.ts`. Private REST base URL and WebSocket URL literals eliminated.
- **Fail-Closed Verification:** Automated test `SEC-01 #1` verifies through file system inspection that no hardcoded literals remain in the codebase.

---

## 5. Electron IPC Sender Validation Design

### Architecture
Every incoming IPC invocation through `ipcMain.handle` is intercepted and validated prior to executing the handler logic.

```mermaid
flowchart TD
    IPC[Renderer: window.insiderview invoke] --> Preload[ContextBridge preload.js]
    Preload --> IPCHandle[Main Process: handleSecure]
    IPCHandle --> Validator{validateIpcSender}
    
    Validator -- "Window destroyed?" --> Reject1[Throw IpcSecurityError: Target window unavailable]
    Validator -- "event.sender != mainWindow.webContents?" --> Reject2[Throw IpcSecurityError: Unauthorized sender]
    Validator -- "Missing event.senderFrame?" --> Reject3[Throw IpcSecurityError: Missing sender frame]
    Validator -- "senderFrame != mainFrame (Subframe / iframe)?" --> Reject4[Throw IpcSecurityError: Invocation from subframe is forbidden]
    
    Validator -- "Pass: Main window top-level frame" --> SafeExecution[Execute privileged supervisor handler]
    SafeExecution --> Return[Return result to Renderer]
```

### Security Properties
1. **Sender Identity Verification:** Validates that `event.sender` strictly matches `mainWindow.webContents`. Rejects requests from popups, devtools, or unexpected windows.
2. **Frame Hierarchy Verification:** Validates that `event.senderFrame` exists and strictly matches `event.sender.mainFrame`. Rejects any invocation originating from nested `<iframe>`, `<webview>`, or injected subframes.
3. **Availability & Destruction Guard:** Ensures both `expectedWindow` and `expectedWindow.webContents` are alive and not destroyed before processing.
4. **Safe Error Disclosure:** Errors thrown by `validateIpcSender` are generic `IpcSecurityError` instances (`"IPC request rejected: Invocation from subframe is forbidden."`, `"IPC request rejected: Unauthorized sender."`). No internal file paths, tokens, or stack structures are disclosed to the caller.
5. **Universal Coverage:** Wrapped 100% of the 40 registered IPC handlers across all functional domains:
   - `system:*` (`get-status`, `get-diagnostics`)
   - `instruments:*` (`list`, `refresh`, `provider-status`)
   - `exness:*` (`get-config`, `save-config`, `test-connection`, `disconnect`)
   - `fyers:*` (`get-config`, `save-config`, `test-connection`, `disconnect`)
   - `stream:*` (`status`, `subscribe`, `unsubscribe`)
   - `candles:*` (`get-historical`, `get-range`)
   - `orderbook:*` (`get-snapshot`, `get-timesales`, `get-status`)
   - `footprint:*` (`get-clusters`, `get-delta-profile`, `get-status`)
   - `heatmap:*` (`get-liquidity`, `get-historical-snapshots`)
   - `large-orders:*` (`get-feed`, `get-analytics`)
   - `settings:*` (`get`, `save`)
   - `auth:*` (`get-session`, `login`, `register`, `logout`, `verify-token`)
   - `workspace:*` (`get`, `save`)
   - `window:*` (`minimize`, `maximize-toggle`, `is-maximized`, `close`)

---

## 6. Tests Added & Modified

### New Automated Test Suite: `src/test/IpcSecurityAndCredentialSanitization.test.ts`
Comprises 9 comprehensive test cases:

1. **Valid Main-Frame IPC Request Accepted:** Validates that top-level frames matching `mainWindow.webContents` execute successfully without throwing.
2. **Subframe IPC Request Rejected:** Validates that nested frames (`event.senderFrame !== event.sender.mainFrame`) throw `IpcSecurityError` with `"Invocation from subframe is forbidden."`.
3. **Unexpected webContents Sender Rejected:** Validates that foreign webContents throw `IpcSecurityError` with `"Unauthorized sender."`.
4. **Missing senderFrame Rejected:** Validates that requests with null/undefined frame context are safely rejected.
5. **Destroyed Window / webContents Handled Gracefully:** Validates that requests directed to or from destroyed windows reject with `"Target window unavailable."`.
6. **Registered Handlers Enforce Validation End-to-End:** Validates that handlers registered via `registerIpcHandlers()` reject unauthorized/subframe invocations and return resolved data to valid callers.
7. **Zero Hardcoded Credentials Verification:** Confirms via static analysis of `electron/backend-supervisor.ts` that account numbers, API keys, secrets, and private URLs do not exist in the source code.
8. **Conditional Environment Variable Propagation:** Confirms that Exness environment variables are forwarded strictly when defined in `process.env`.
9. **Provider Independence (CoinDCX Spot & Futures Unaffected):** Confirms that CoinDCX Spot and Futures market data, instruments, and provider status handlers operate with 100% integrity.

---

## 7. Exact Verification & Test Results

### 1. TypeScript Static Typecheck (`npm run typecheck`)
- Command: `tsc -p tsconfig.json --noEmit && tsc -p tsconfig.node.json --noEmit`
- Result: **0 errors** (Clean exit code 0)

### 2. Frontend & Security Vitest Suite (`npx vitest run`)
- Command: `npx vitest run`
- Test Files: **50 passed (50 files)**
- Tests: **387 passed (387 tests)**
- Duration: **28.28s**
- Status: **100% PASS**

### 3. Backend Pytest Suites
- Command: `backend\.venv\Scripts\pytest.exe backend/tests/test_phase4_1_exness.py backend/tests/test_exness_catalog_categories.py backend/tests/test_exness_universal_candle_engine.py backend/tests/test_phase1_backend.py -v`
- Collected: **22 tests**
- Result: **22 passed, 0 failed** in 1.62s
- Status: **100% PASS**

### 4. Production Build (`npm run build`)
- Command: `tsc -p tsconfig.json && vite build && npm.cmd run build:electron`
- Vite Build: `dist/index.html` (0.41 kB), `dist/assets/index.js` (1,420.97 kB) generated in 4.47s
- Electron Build: `tsc -p tsconfig.node.json` compiled to `dist-electron/` with 0 errors
- Status: **BUILD SUCCESS**

---

## 8. Remaining Security Limitations

1. **SQLite Provider Credential Storage:** While session authentication tokens use Electron `safeStorage` (Windows DPAPI), Exness configuration entered via the UI is currently stored in SQLite `settings` table as JSON. For Task 003 / Phase 2 security hardening, UI-entered API keys should be encrypted with `safeStorage` before database storage.
2. **WebSocket Channel Multiplexing:** Electron IPC is strictly protected from subframes; WebSocket streams between Electron and Python use a localhost loopback with session token headers.

---

## 9. Manual Action Required from Owner

1. **Exness API Credentials:** If live Exness Forex data is required, the owner must either:
   - Enter their official Exness API key and secret in the application Settings modal, OR
   - Set `INSIDERVIEW_EXNESS_ACCOUNT_ID`, `INSIDERVIEW_EXNESS_API_KEY`, `INSIDERVIEW_EXNESS_API_SECRET`, and official portal URLs in their local environment.
2. CoinDCX Spot and Futures require no configuration and work out of the box.

---

## 10. Conclusion & Request for Architect Review

Task 002 (SEC-01 and SEC-02) is fully implemented, verified with automated unit tests, and regression-tested across all frontend, backend, and build pipelines.

Per the completion rule, no further tasks (such as Task 003) will be initiated until ChatGPT (Lead Software Architect) completes code review and acceptance of this deliverable.
