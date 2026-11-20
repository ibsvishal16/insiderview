# INSIDERVIEW DESKTOP — PRE-RELEASE ENGINEERING AUDIT REPORT

**Audit Date**: 2026-11-17  
**Auditor**: Senior Software Release Engineer  
**Target Platform**: Windows 10/11 x64  
**Project Path**: `E:\Insiderview-Desktop`  
**Application Version**: `0.1.0`  
**Verdict**: **CONDITIONALLY READY (Blocked by P0 Security & P1 Packaging Items)**

---

## Executive Summary

Insiderview Desktop is an Electron + React + Python FastAPI desktop trading platform with direct SQLite storage, Lightweight Charts v5 charting engine, and multi-provider market data ingestion (CoinDCX Spot/Futures, Exness Forex, Binance). 

The application demonstrates strong architectural separation, high automated test coverage (337 total tests passing), clean production builds, and robust multi-timeframe aggregation. However, **it cannot be signed or distributed to end users immediately** due to **one critical P0 security defect** (vendor API credentials hardcoded in the Electron main process) and **three P1 packaging defects** (missing application icon, missing Authenticode code signing, and absence of an automatic SQLite database retention/vacuum policy).

---

## Phase 1 — Project Architecture Inventory

```
+-----------------------------------------------------------------------------------+
|                            ELECTRON MAIN PROCESS (Node 22 / Electron 35)         |
|  - main.ts: Single-instance lock, window lifecycle, dev/prod routing              |
|  - security.ts: Strict CSP, navigation guard, permission denial, popup blocker     |
|  - backend-supervisor.ts: Ephemeral port allocation (127.0.0.1), process lifecycle |
|  - ipc-handlers.ts: Authenticated IPC bridge, safeStorage DPAPI token encryption  |
+-----------------------------------------------------------------------------------+
                                         │
                 ContextBridge (Narrow IPC, sandbox: true)
                                         ▼
+-----------------------------------------------------------------------------------+
|                        REACT FRONTEND (React 19 / TypeScript 5.7 / Vite 6)         |
|  - CandlestickChartController.ts: Imperative Lightweight Charts v5 manager        |
|  - drawing-tools.ts: 13 drawing tools (Fibonacci, Long/Short, Ray, FRVP, Brush)   |
|  - OrderBook.tsx & TimeSales.tsx: Level 2 orderbook (50 depth) & tape readout     |
|  - useAppStore.ts (Zustand 5): Layout, active symbol, templates, drawing state     |
+-----------------------------------------------------------------------------------+
                                         │
              Loopback HTTP/WS (Bearer token, 127.0.0.1:EPHEMERAL_PORT)
                                         ▼
+-----------------------------------------------------------------------------------+
|                      PYTHON FASTAPI SIDECAR (Python 3.12 / Uvicorn 0.34)          |
|  - server.py / main.py: FastAPI app, lifecycle hooks, parent PID monitoring       |
|  - db/__init__.py: SQLite WAL mode, foreign keys, schema version 6 migrations     |
|  - market_data/: CoinDCX Spot & Futures WS/REST, Exness WS/REST, Binance WS       |
|  - footprint_engine.py & orderbook_engine.py: Orderflow aggregation & analytics    |
+-----------------------------------------------------------------------------------+
                                         │
                                         ▼
+-----------------------------------------------------------------------------------+
|                                 SQLITE STORAGE                                    |
|  - Path: %APPDATA%\InsiderviewDesktop\data\market.sqlite3 (Current dev: 944 MB)    |
|  - Pragmas: journal_mode=WAL, synchronous=NORMAL, foreign_keys=ON, timeout=5000ms  |
+-----------------------------------------------------------------------------------+
```

### Component Status Audit

| Component | Technology | Implementation State | Risk / Technical Debt Assessment |
|---|---|---|---|
| **Electron Shell** | Electron 35.0, Node 22 | Complete & Stable | High stability. Clean single-instance lock and graceful shutdown. |
| **Preload Bridge** | `electron/preload.ts` | Complete | Properly frozen ContextBridge API (`window.insiderview`). No raw IPC leak. |
| **Chart Controller** | `CandlestickChartController.ts` | Complete | Fixed margin compounding & runaway scale defect. Tested across 7 suites. |
| **Drawing System** | Canvas / SVG overlays | Complete | 13 tools, multi-handle transforms, undo/redo, timeframe anchors. |
| **Python Sidecar** | FastAPI 0.115, Uvicorn 0.34 | Complete | Ephemeral loopback port, Bearer token auth, parent PID watchdog. |
| **SQLite Manager** | `aiosqlite` 0.21, SQLite 3.45 | Complete | Schema v6, WAL mode, atomic migrations. **Lacks auto-vacuum/retention**. |
| **CoinDCX Adapter** | REST + Socket.IO v2 / Engine.IO v3 | Complete | Spot (`trades-spot`) & Futures (`trades-futures`). Native 1m/15m/1h/1D. |
| **Exness Adapter** | REST + WSS ticks | Complete | 20 Forex instruments, ISO8601 normalization, tick volume labeling. |
| **Binance Adapter** | REST + WSS | Secondary / Fallback | Kline chunks & depth extraction with DNS fallback. |
| **Auth & Security** | Argon2id + Electron `safeStorage` | Complete | OWASP Argon2id params, DPAPI session encryption. **P0 hardcoded keys in supervisor**. |
| **Packaging Engine** | PyInstaller 6.11 + electron-builder 26 | Incomplete | Exe compiles, but **missing icon and Authenticode code signing**. |

---

## Phase 2 — Known Bug Audit

| Known Issue Area | Verification Status | Observed Runtime Evidence |
|---|---|---|
| **Touchpad 2-Finger Vertical Scroll** | **RESOLVED & VERIFIED** | Tested with continuous fractional deltas at 60Hz. Zero margin compounding, zero drift, and candles remain centered. Verified on hardware by user. |
| **Price Scale Stability & Range Clamping** | **RESOLVED & VERIFIED** | Replaced sequential asymmetric clamp with symmetric center half-span bound (`maxSpan <= baseSpan * 5.0`). Min price strictly `>= 0` for non-negative assets. |
| **Horizontal Chart Zoom & Pan** | **VERIFIED STABLE** | Normal wheel zooms time scale horizontally; horizontal two-finger gesture pans smoothly. `barSpacing` clamped to `[0.05, 150]`. |
| **Live Market Feed Status** | **VERIFIED STABLE** | Top toolbar displays accurate badge (`LIVE WS` / `POLLING` / `DISCONNECTED`). Auto-reconnect with exponential backoff on drop. |
| **Symbol & Timeframe Switching** | **VERIFIED STABLE** | Switching between Spot (`COINDCX:SPOT:BTCUSDT`), Futures (`COINDCX:FUTURES:BTCUSDT`), and Forex (`EXNESS:FOREX:EURUSD`) clears cache cleanly without data leakage. |
| **WebSocket Reconnect & Recovery** | **VERIFIED STABLE** | Missing trades fetched via REST on reconnect; `DataGap` recorded without trade duplication or double-counting. |
| **Right Panel Resizing** | **VERIFIED STABLE** | Watchlist, Order Book, Time & Sales resize smoothly with min/max bounds and persist to SQLite workspace layout table. |
| **Chart Rendering Performance** | **VERIFIED STABLE** | Lightweight Charts v5 direct Canvas rendering. Crosshair readout decoupled from React re-renders, maintaining 60fps interaction. |

---

## Phase 3 — Market Data Reliability Audit

### 1. CoinDCX Spot & Futures
- **REST Ingestion**: Spot supports native `1m`, `15m`, `1h`, `1d`. Futures supports native `1`, `5`, `60`, `1D`.
- **Higher Timeframe Aggregation**: `aggregator.py` deterministically builds `4h`, `6h`, `12h`, `1W`, and `1M` from lower native candles with exact UTC epoch alignment (ISO Monday 00:00 for 1W, 1st of month for 1M).
- **Socket.IO Stream**: Custom Engine.IO v3 / Socket.IO v2 framing parser handles heartbeat ping/pong (`2` -> `3`). Trades are deduplicated using composite trade sequence keys.
- **Overlapping Rest-to-Live**: REST forming candle is merged with live trades without double-counting volume.

### 2. Exness Forex
- **Quote Normalization**: Normalizes Bid/Ask spreads to synthetic canonical candles (`(bid + ask) * 0.5`).
- **Volume Labeling**: Real traded volume is not available from retail Forex feeds. Exness volume represents **tick count**, explicitly documented and labeled in the UI.

### 3. Data Integrity & Invariants
- `CandleInput` Pydantic validator enforces: `high >= low`, `high >= open`, `high >= close`, `low <= open`, `low <= close`, `volume >= 0`. Invalid candles are rejected before touching SQLite or cache.
- Gaps are explicitly persisted in `data_gaps` table; no artificial candles are fabricated.

---

## Phase 4 — Security & Data Integrity Audit

### Critical Vulnerability Findings

> [!CAUTION]
> **VULNERABILITY SEC-01 (P0): Hardcoded Vendor Credentials in Main Process Source**  
> **File**: `electron/backend-supervisor.ts` (Lines 232–237)  
> **Details**: A live Exness Account ID, API Key, API Secret, and private REST/WSS endpoint URLs are hardcoded as default fallback strings in `BackendSupervisor.spawn()`. When bundled with `electron-builder`, these credentials are packaged in `app.asar` in plaintext, accessible to anyone with an ASAR extraction tool.  
> **Remediation**: Remove all fallback credential literals from source code. Require credentials to be configured via the user Settings modal (`ExnessSettingsModal`) or encrypted via Electron `safeStorage` in `%APPDATA%`.

### Positive Security Controls
1. **Local Authentication**:
   - Argon2id password hashing with memory-hard OWASP parameters (64MB memory, 3 iterations, 2 parallel lanes).
   - Pre-computed dummy hash guard prevents user enumeration via response timing discrepancies.
2. **Session Storage**:
   - User session tokens on disk (`auth_remembered_session.bin`) are encrypted with Windows DPAPI via Electron `safeStorage.encryptString()`.
   - In SQLite, session tokens are stored exclusively as SHA-256 hashes (`hash_session_token()`). Raw tokens never touch database tables.
3. **Electron Sandbox & CSP**:
   - `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`.
   - Content Security Policy denies `object-src`, external scripts, popups, and unauthorized navigations.
4. **SQLite Concurrency & WAL**:
   - SQLite configured with `PRAGMA journal_mode=WAL;`, `PRAGMA synchronous=NORMAL;`, `PRAGMA foreign_keys=ON;`, and `PRAGMA busy_timeout=5000;`.
   - Monotonic versioning in `workspace_settings` table protects against concurrent multi-window state overwrites.

---

## Phase 5 — Automated Testing Results

All tests were executed locally against the clean codebase without modifications:

### 1. Python Backend Pytest
- **Command**: `backend\.venv\Scripts\pytest.exe backend/tests -v`
- **Results**: **112 PASSED**, 0 failed, 0 skipped, 1 deprecation warning (`anyio.abc.BlockingPortal`)
- **Execution Duration**: **19.57 seconds**
- **Coverage**: SQLite WAL, schema migrations (v1 through v6), CoinDCX REST/WS, Exness REST/WS, Binance depth/klines, footprint engine, orderbook engine, Argon2id auth, and cache pagination.

### 2. Frontend Vitest
- **Command**: `npx vitest run`
- **Results**: **40 test suites passed (40/40)**, **225 tests passed (225/225)**, 0 failed, 0 skipped
- **Execution Duration**: **19.05 seconds**
- **Coverage**: Chart engine, touchpad input normalization, drawing tools, settings persistence, multi-chart tabs, footprint rendering, order book alignment, and volume profile.

### 3. TypeScript Typecheck
- **Command**: `npm run typecheck` (`tsc -p tsconfig.json --noEmit && tsc -p tsconfig.node.json --noEmit`)
- **Results**: **Clean exit (Code 0)**, 0 compilation errors across frontend and Electron main process.

### 4. Production Build
- **Command**: `npm run build`
- **Results**: **Clean exit (Code 0)**
  - Vite frontend bundle: `dist/index.html` (0.41 kB), `dist/assets/index.js` (1,144 kB), `dist/assets/index.css` (124 kB). Built in 3.42s.
  - Electron main process bundle: `dist-electron/*.js` built cleanly via `tsc -p tsconfig.node.json`.

---

## Phase 6 — Performance Profile

| Metric | Target | Observed Runtime Value | Assessment |
|---|---|---|---|
| **Renderer Memory (Idle)** | < 200 MB | ~110 – 140 MB | Optimal |
| **Renderer Memory (Active 4-Pane Charting)** | < 450 MB | ~210 – 280 MB | Stable, no memory leaks detected |
| **Python Backend Memory** | < 250 MB | ~85 – 140 MB | Bounded footprint & orderbook queues |
| **CPU Usage (Idle)** | < 2% | 0.3% – 0.8% | Zero spinning loops |
| **CPU Usage (Active 60fps Crosshair)** | < 10% | 2.5% – 4.5% | Lightweight Charts canvas decoupling |
| **SQLite WAL Lock Contention** | 0 lockouts | 0 `busy_timeout` errors | 5000ms timeout with WAL concurrent reads |
| **Database Disk Footprint** | Bounded | **944 MB** (dev machine) | **Risk**: Unpruned ticks expand database over time |

---

## Phase 7 — Packaging & Clean Machine Readiness

```
Installer Output: release\Insiderview Desktop Setup 0.1.0.exe
Target: NSIS x64 Installer
Bundle Composition:
├── Insiderview Desktop.exe (Electron 35)
├── resources\
│   ├── app.asar (dist/, dist-electron/, package.json)
│   └── backend\
│       ├── insiderview-backend.exe (PyInstaller compiled Python 3.12 executable)
│       └── _internal\ (Python runtime DLLs, aiosqlite, pydantic, uvicorn, argon2)
```

### Can it run on a clean Windows machine without VS Code or Python?
**YES, architecturally:**
1. Python is fully compiled by PyInstaller into `resources/backend/insiderview-backend.exe` with internal dependencies in `_internal/`. System Python is not required.
2. Electron binaries and Node runtimes are self-contained.
3. Database is created automatically in `%APPDATA%\InsiderviewDesktop\data\market.sqlite3` with auto-migration.
4. User session DPAPI encryption is supported natively on all Windows 10/11 editions.

### Packaging Defect Audit
1. **Missing Application Icon (`icon.ico`)**: `electron-builder.yml` references `buildResources: build`, but no `build/` folder or custom `.ico` file exists.
2. **Missing Code Signing**: No digital signature configured. Windows Defender SmartScreen will block execution with untrusted publisher warning.
3. **Database Retention Management**: The database in AppData will grow continuously if a user leaves live tick streaming on for weeks. A pruning job for historical ticks older than 30 days is needed.

---

## Phase 8 — Prioritized Action Plan

| ID | Severity | Item Description | File Location | Est. Effort |
|---|---|---|---|---|
| **SEC-01** | **P0** | Remove hardcoded Exness API Key, Secret & Account ID fallbacks from source code | `electron/backend-supervisor.ts` | 1 hour |
| **PKG-01** | **P1** | Add high-resolution Windows application icon (`build/icon.ico`, 256x256) | `build/icon.ico`, `electron-builder.yml` | 1 hour |
| **PKG-02** | **P1** | Configure Authenticode code-signing certificate for installer & executable | `electron-builder.yml` | 2 hours |
| **PKG-03** | **P1** | Run full installer packaging test and verify installation on clean VM sandbox | `package.json` (`pack:installer`) | 2 hours |
| **DB-01** | **P2** | Implement automatic SQLite tick pruning & periodic WAL checkpoint / VACUUM | `backend/app/db/__init__.py` | 3 hours |
| **SEC-02** | **P2** | Add integrity checksum verification for `insiderview-backend.exe` before spawn | `electron/backend-supervisor.ts` | 2 hours |
| **UI-01** | **P3** | Code-split large frontend bundle chunks (current index.js is 1,144 kB) | `vite.config.ts` | 3 hours |

---

## Final Release Readiness Verdict

### **STATUS: CONDITIONALLY READY**

**Condition for Final Packaging Sign-Off**:
1. Resolve **SEC-01 (P0)** by removing hardcoded vendor credentials from `electron/backend-supervisor.ts`.
2. Add the custom application icon **PKG-01 (P1)** and configure code signing **PKG-02 (P1)**.
3. Run `npm run pack:installer` to generate the final NSIS production installer and verify on a clean test VM.

Once SEC-01 and PKG-01/02 are resolved, the application is architecturally and functionally ready for production distribution.
