# INSIDERVIEW DESKTOP — PHASE 2 / WAVE 3 / PHASE B
## Automated Verification & Packaged EXE Test Report

**Workspace:** `E:\Insiderview-Desktop`  
**Verification Date:** `2026-12-01`

---

## 1. Automated Test Execution Summary (Post-Final-Edit Runs)

| Check / Suite | Command | Result | Cases | Warnings / Notes | Duration |
|---|---|---|---|---|---|
| **Backend Full Suite (`pytest`)** | `backend\.venv\Scripts\python.exe -m pytest backend/tests -q` | **PASS** (`exit 0`) | **`818 passed, 0 failed, 0 skipped`** | `2` deprecation warnings (`websockets.legacy`, `starlette.testclient`) | `56.28s` |
| **Phase B Dedicated Backend Tests** | `backend\.venv\Scripts\python.exe -m pytest backend/tests/test_wave3_phase_b_subscription_leases.py -v` | **PASS** (`exit 0`) | **`13 passed, 0 failed`** | Mocked DB / adapters + live FastAPI `TestClient` | `1.93s` |
| **TypeScript Static Check** | `npm run typecheck` | **PASS** (`exit 0`) | **`0` errors** (`tsconfig.json` + `tsconfig.node.json`) | Verified post-final edit | — |
| **Frontend Full Suite (`vitest`)** | `npx vitest run --maxWorkers=3` | **PASS** (`exit 0`) | **`105 files passed, 895 tests passed, 0 failed`** | Prior unthrottled run timed out `BuySellWidgetPersistence` at `5025ms` under parallel CPU saturation; standalone (`1.84s`) & `--maxWorkers=3` (`97.98s`) passed `100%` | `97.98s` |
| **Production Bundles + PyInstaller + Electron Dir** | `npm run build` / `npm run build:backend` / `npx electron-builder --win --dir` | **PASS** (`exit 0`) | Frontend `3.50s`, PyInstaller backend, unpacked Electron app | Unpacked binaries built in `release/win-unpacked` | — |

---

## 2. Phase B Requirement Traceability Matrix (Items #1–#36)

| Item Scope | Coverage Source | Mode | Verdict |
|---|---|---|---|
| **#1–#14 Centralized Lease Manager, Partial/Final Release, Concurrency, WS Disconnect, Reconnect & Shutdown** | `test_00` through `test_14b` in [`test_wave3_phase_b_subscription_leases.py`](file:///E:/Insiderview-Desktop/backend/tests/test_wave3_phase_b_subscription_leases.py) | Controlled mock + FastAPI `TestClient` | **PASS** (`13` backend tests; real IPC + live Binance also verified in packaged EXE) |
| **#15–#21b Binance Multi-TF Coexistence, Selective Unsub, Reconnect Replay, Spot-Only, Live Continuity & Alias Unsub** | `test_15_16_17_18_19_20...`, `test_21...`, `test_21b...` in [`test_wave3_phase_b_subscription_leases.py`](file:///E:/Insiderview-Desktop/backend/tests/test_wave3_phase_b_subscription_leases.py) + [`test_binance_kline_reconciliation.py`](file:///E:/Insiderview-Desktop/backend/tests/test_binance_kline_reconciliation.py) | Mocked WS transport + packaged live Binance confirmation (`btcusdt@depth@100ms`, `@trade`, `@kline_15m`, `@kline_1h`) | **PASS** |
| **#22–#31 Frontend Consumer Lifecycle (`SecondaryChartSlot`, `closeChartTab`, `OrderBookPanel`, `TimeSalesPanel`, `HeatmapCanvasOverlay`, Layout Switches, IPC Sanitization)** | [`Wave3PhaseBSubscriptionLifecycle.test.tsx`](file:///E:/Insiderview-Desktop/src/test/Wave3PhaseBSubscriptionLifecycle.test.tsx), [`IpcSecurityAndCredentialSanitization.test.ts`](file:///E:/Insiderview-Desktop/src/test/IpcSecurityAndCredentialSanitization.test.ts), [`React001UpdateDepthRemediation.test.tsx`](file:///E:/Insiderview-Desktop/src/test/React001UpdateDepthRemediation.test.tsx) | React Testing Library (`jsdom`) + packaged CDP verification | **PASS** |
| **#32–#36 Phase A Regression (Retention Policy, Scope Lock, Scanner Leases, Zero React #185)** | [`test_phase_a_retention_and_observations.py`](file:///E:/Insiderview-Desktop/backend/tests/test_phase_a_retention_and_observations.py), [`test_phase6_2_scanner_runtime.py`](file:///E:/Insiderview-Desktop/backend/tests/test_phase6_2_scanner_runtime.py), full `pytest`/`vitest` suites + packaged EXE 2x cycle | Automated suites + isolated packaged EXE sandbox (`market.sqlite3`) | **PASS** |

---

## 3. Stage 6 Isolated Packaged EXE Runtime Evidence

- **Executable:** `E:\Insiderview-Desktop\release\win-unpacked\Insiderview Desktop.exe` + `release\win-unpacked\resources\backend\insiderview-backend.exe`
- **Isolation:** Clean sandbox `%TEMP%\iv_phase_b_sandbox` (`roaming\InsiderviewDesktop\data\market.sqlite3`, `--user-data-dir=...`, `--remote-debugging-port=9235`, `ELECTRON_RUN_AS_NODE` unset). Production database never touched.
- **Observed Live Lifecycle Telemetry (`GET /api/v1/stream/leases` & `backend.jsonl`):**
  - `1x` Startup: `BINANCE:SPOT:BTCUSD` (`TRANSPORT` ref=1, `BARS:1h` ref=1, `owner: chart-primary:tab-1`, `upstreamState: CONNECTED`).
  - `2h` Multi-chart (same symbol, different TFs): `BTCUSD:TRANSPORT` **`refCount: 2`** (`chart-primary:tab-1` + `chart-slot:tab-...-2`), concurrent live Binance confirmation `["btcusdt@depth@100ms", "btcusdt@trade", "btcusdt@kline_15m", "btcusdt@kline_1h"]`.
  - `4x` + `OrderBookPanel`: `BTCUSD:TRANSPORT` **`refCount: 3`** (`+panel:orderbook` `DEPTH`), `SOLUSD` active, unauthenticated `EXNESS:FOREX:CADCHF:30m` rejected cleanly without leaking leases.
  - `4x -> 1x`: `activeLeasesCount` dropped **`5 -> 2`** (`releaseCalls: 9`), releasing both `chart-slot` owners while keeping `chart-primary:tab-1` & `panel:orderbook` alive.
  - OrderBook `OFF`: `releaseCalls` incremented `9 -> 10`, `panel:orderbook` released, `BTCUSD:TRANSPORT` dropped `2 -> 1`.
  - Symbol switch (`BTCUSD -> ETHUSD`): `releaseCalls` incremented `10 -> 12`, all `BTCUSD` leases dropped cleanly, `ETHUSD` streams confirmed on Binance WS.
  - Instrument catalog scope: `284` total (`EXNESS=32`, `BINANCE:SPOT=23`, `DERIBIT:FUTURES=2`, `DERIBIT:OPTIONS=23`, `FYERS:STOCK=50`, `FYERS:INDEX=1`, `FYERS:FUTURES=153`; `0` CoinDCX/Delta/Binance Futures).
  - Two clean start/shutdown runs (`exited: 0`, `leakedChildren: []` across both runs); Run 2 held `12.5s` past retention trigger with `candlesBeforeRun2: 2000` -> `candlesAfterRun2: 2000` (`0` deletions); `0` Recovery Mode / `Maximum update depth exceeded` / Python tracebacks in logs.
- **Auth-Gated Live Caveat:** Live authenticated exchange sockets for FYERS and Exness could not be exercised end-to-end in the sandbox due to absent user broker credentials (`Exness API credentials required`), verified via mocked provider harnesses and explicit rejection logging instead.
