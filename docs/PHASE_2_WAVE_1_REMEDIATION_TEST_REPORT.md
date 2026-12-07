# Phase 2 — Wave 1: Remediation Test Report

**Environment Discipline:** Offline automated tests, live public API checks, and packaged Windows desktop verification are separated below. No user databases or saved settings were modified or reset (`sqlite3.backup()` isolated clones only).

---

## 1. Offline Automated Verification Suites

| Suite / Command | Scope | Result | Warnings / Notes |
| :--- | :--- | :--- | :--- |
| **TypeScript Check** (`npm.cmd run typecheck`) | `tsconfig.json` + `tsconfig.node.json` | **PASS** (`exit 0`) | Executed after all TypeScript & test edits. |
| **Full Frontend Suite** (`npx.cmd vitest run --maxWorkers=2`) | All `101` frontend test files | **PASS** (`101 / 101` files, `884 / 884` tests in `133.79s`) | Includes updated `ExchangeAwarePaperTrading.test.tsx` & P0/Phase 2.2 suites; 0 failures, 0 skipped. |
| **Full Backend Suite** (`backend\.venv\Scripts\pytest.exe backend/tests -q --tb=short`) | All backend unit, integration, concurrency & scope suites | **PASS** (`795 / 795` tests in `49.32s`) | **0 `PytestUnraisableExceptionWarning`**. Only `2` third-party library deprecation warnings (`websockets.legacy`, `starlette.testclient` `BlockingPortal`). |
| **Targeted Remediation Suites** (`test_wave1_ws_and_sqlite_remediation.py`, `test_wave1_backfill_and_deribit_remediation.py`, `test_scope_001_coindcx_removal.py`, `test_scope_002_and_003_removal.py`) | WS overflow/coalescing/replay/alert-ack, SQLite WAL stress, Exness teardown, Binance 30D cold backfill, Deribit Futures, Capability Matrix, Scope Guards | **PASS** (`21 / 21` tests in `8.32s`) | Uses deterministic mocks for upstream HTTP/WS transport inside offline pytest runner. |
| **Exness Lifecycle & Queue Suites** (`test_phase4_1_exness.py`, `test_exness_bounded_queues.py`, `test_exness_stale_watchdog_reconnect.py`) | Pre-fix reproduction + post-fix verification | **PASS** (`38 / 38` tests in `2.64s`) | Prior `PytestUnraisableExceptionWarning` reproduced before fix and eliminated completely after fix. |
| **WebSocket Reliability Suite** (`test_phase3_2_websocket.py`) | `WebSocketConnectionManager`, Binance/Exness/FYERS/Deribit health telemetry | **PASS** (`5 / 5` tests in `1.26s`) | Verifies `"deribitFutures"` in `feedHealth` and exclusion of `"binanceFutures"`, `"coindcx"`, `"delta"`. |

---

## 2. Quantitative SQLite WAL Concurrency & Migration Verification

- **AST Lock Audit (`backend/app/db/__init__.py`):** `0` unprotected shared-connection async read/write methods remaining (`self.connection` accesses restricted cleanly to `_db_lock`, schema init, and locked metadata helpers; all pure read paths routed through `_acquire_read_connection()`).
- **WAL Concurrent Write Latency Benchmark** (`10,000`-row WAL DB, `2` concurrent `5,000`-row `get_candles` readers + `30` live `insert_candle` writes):
  - Shared single `_db_lock` baseline: `p50 = 68.12 ms`, `p95 = 76.484 ms`, `max = 77.558 ms`.
  - Dedicated query-only WAL read connection (`_read_conn` + `_read_lock`): `p50 = 0.674 ms`, `p95 = 15.799 ms`, `max = 24.61 ms`.
- **Non-Destructive User DB Migration Check (Isolated Read-Only Clone):**
  - Schema version: `6`
  - Counts before `DatabaseManager.initialize()`: `instruments = 4,541`, `candles = 2,825,119`, `user_workspace_settings = 118`
  - Counts after `DatabaseManager.initialize()` & `close()`: `instruments = 4,543`, `candles = 2,825,119`, `user_workspace_settings = 118` (zero historical data loss).

---

## 3. Separate Live-Feed Verification (External Public Endpoints)

| Provider / Feature | Command / Probe | Observed Result | Notes |
| :--- | :--- | :--- | :--- |
| **Deribit Futures Public REST & Discovery** (`discover_deribit_high_liquidity_futures`, `fetch_deribit_futures_klines`, `fetch_deribit_futures_orderbook`, `fetch_deribit_futures_recent_trades`) | Live Python async probe against `https://www.deribit.com/api/v2/public/*` | **PASS** (`OK`: `12` liquid futures (`BTC-PERPETUAL`, `BTC-25DEC26`, `BTC-26MAR27`, `BTC-25JUN27`, ...); `10` `1h` klines; `5x5` L2 book; `5` recent executed trades) | Unauthenticated official Deribit v2 API (`close=57973.0`). |
| **Deribit Futures Public WebSocket** | Live JSON-RPC 2.0 subscribe on `wss://www.deribit.com/ws/api/v2` | **PASS** (`trades.BTC-PERPETUAL.100ms`, `ticker.BTC-PERPETUAL.100ms`, `book.BTC-PERPETUAL.none.10.100ms` confirmed) | Live subscription frames received. |
| **Binance 30D Cold Backfill / Exness / FYERS Live Feeds** | External broker credential & multi-chunk live soak | **NOT VERIFIED** | Requires live Exness/FYERS account credentials and multi-minute WAN rate soak outside offline test harness. |

---

## 4. Separate Packaged Build & Runtime Startup Verification

- **Frontend & Electron Build (`npm.cmd run build`):** **PASS** (`exit 0`, Vite `4.21s` + `tsc -p tsconfig.node.json`).
- **PyInstaller Sidecar Rebuild (`npm.cmd run build:backend`):** **PASS** (`exit 0`, rebuilt `backend/dist/insiderview-backend/insiderview-backend.exe` including `app.market_data.deribit` and updated WS/SQLite/Exness modules).
- **Windows Unpacked Packaging (`npx.cmd electron-builder --win --dir`):** **PASS** (`exit 0`, updated `release\win-unpacked\Insiderview Desktop.exe` + `release\win-unpacked\resources\backend\insiderview-backend.exe`). *(Code signing skipped locally due to absent signing cert, as expected for unpacked local `--dir` build.)*
- **Packaged Electron Startup & Interaction Probe (`verify_packaged_interactions.py`):** **PASS** (`PACKAGED_VERIFICATION_COMPLETE: ALL_PASSED`)
  - Fresh profile startup: `hasShell: true`, `hasRecovery: false`, `errors: []`.
  - Cloned existing user DB startup + live chart-type/timeframe/workspace/resize/orderbook checks: `hasShell: true`, `hasRecovery: false`, `reactErrors: []`.
  - `3` consecutive open/close cycles on cloned profile: clean exit code `0` on all `3` cycles.
