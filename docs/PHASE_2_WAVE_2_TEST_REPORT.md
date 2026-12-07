# INSIDERVIEW DESKTOP — PHASE 2, WAVE 2: TEST & BUILD REPORT

**Phase:** Phase 2, Wave 2 — Stage 3 Verification  
**Target Directory:** `E:\Insiderview-Desktop`  
**Overall Project Baseline:** **46% — FROZEN**

---

## 1. Automated Verification Summary

Every check below ran after the final edit to its corresponding codebase layer (`backend/` edits finalized prior to backend pytest & PyInstaller build; `src/` edits finalized prior to TypeScript check, Vitest, Vite/Electron build, `electron-builder`, and packaged EXE benchmarks).

| Check | Command | Observed Result | Scope / Notes |
|---|---|---|---|
| **TypeScript Typecheck** | `npm.cmd run typecheck` | **PASS** (exit `0`) | Zero compiler errors across renderer, shared, and Electron main/preload types |
| **Frontend Test Suite** | `npx.cmd vitest run --maxWorkers=2` | **PASS** (`Test Files 102 passed (102)`, `Tests 887 passed (887)` in `118.95 s`) | Includes 3 new Wave 2 regression tests in `src/test/Wave2PerformanceOptimization.test.ts` |
| **Backend Test Suite** | `backend\.venv\Scripts\pytest.exe backend/tests -q --tb=short` | **PASS** (`797 passed, 2 warnings` in `61.61 s`) | Includes 2 new Wave 2 regression tests in `backend/tests/test_wave2_performance_optimization.py` |
| **Renderer + Electron Build** | `npm.cmd run build` | **PASS** (exit `0`; Vite built in `4.75 s` + Electron TS build) | Production bundle generated cleanly |
| **Python Sidecar EXE Build** | `npm.cmd run build:backend` | **PASS** (exit `0`) | PyInstaller produced `insiderview-backend.exe` cleanly |
| **Windows Packaged App (`win-unpacked`)** | `npx.cmd electron-builder --win --dir` | **PASS** (exit `0`) | Packaged `E:\Insiderview-Desktop\release\win-unpacked\Insiderview Desktop.exe` cleanly |

---

## 2. Wave 2 Regression Test Coverage Added

1. **[`src/test/Wave2PerformanceOptimization.test.ts`](file:///E:/Insiderview-Desktop/src/test/Wave2PerformanceOptimization.test.ts)** (`3` tests — PASS):
   - Singleflight deduplication in `HistoricalDataManager.loadInitialWindow()` when identical symbol/timeframe requests overlap concurrently.
   - `isCandleSeriesContinuous` preservation of valid cached series when intervals match documented `DataGap` metadata (`knownGaps`).
   - Hardware profile budget differentiation across `low-resource`, `balanced`, and `high-performance` (`initialCandleLimit`, `secondarySlotLimit`, overlay frame budget).
2. **[`backend/tests/test_wave2_performance_optimization.py`](file:///E:/Insiderview-Desktop/backend/tests/test_wave2_performance_optimization.py)** (`2` tests — PASS):
   - `_inflight_candle_requests` singleflight coalescing in `get_or_backfill_candles()`.
   - Live-first WebSocket broadcast execution order ahead of SQLite WAL persistence in `_persist_and_broadcast_candle_update()`.

---

## 3. Preserved Wave 1 & Provider Scope Integrity

All pre-existing Wave 1 security/reliability tests and scope checks remain green within the `797/797` backend and `887/887` frontend suites:
- NSE F&O via FYERS, Exness Forex (~30 instruments), Binance Spot only, and Deribit high-liquidity Futures/Options remain preserved.
- CoinDCX and Delta Exchange remain removed; Binance Futures remains disabled.
- Live user SQLite database (`%APPDATA%\InsiderviewDesktop\data\market.sqlite3`) was never modified or reset; all packaged telemetry runs operated strictly against isolated temporary directories and a read-only `sqlite3.backup()` clone.
