# Phase 2 — Wave 1: Remaining Defects & Open Gaps Report

**Status as of Wave 1 completion:** No blocking Wave 1 failures remain. Below is the honest accounting of environment/structural behaviors and deferred items explicitly bounded to Wave 2 / Wave 3.

---

## 1. Verified Clean in Wave 1 (Zero Active Failures)
- All 8 originally reproduced backend failures are resolved.
- CoinDCX (`SCOPE-001`), Binance Futures (`SCOPE-002`), and Delta Exchange (`SCOPE-003`) are deactivated non-destructively and blocked across UI, Electron, FastAPI, REST/WS adapters, Catalog, Scanner, and Options.
- Generic WebSocket reliability coverage restored in `backend/tests/test_phase3_2_websocket.py`.
- `npm run typecheck`, `pytest` (`783 passed`), and `vitest` results are documented in [PHASE_2_WAVE_1_FINAL_TEST_REPORT.md](file:///e:/Insiderview-Desktop/docs/PHASE_2_WAVE_1_FINAL_TEST_REPORT.md).

---

## 2. Minor / Non-Blocking Observations in Wave 1
1. **Dormant Futures URL constants & REST branches (`backend/app/market_data/binance/client.py`, `ws.py`):**
   - `BINANCE_FUTURES_REST_BASE` (`fapi.binance.com`) and `BINANCE_FUTURES_WS_*` constants remain defined in source files solely behind explicit runtime `ValueError` guards (`_ensure_binance_rest_allowed` and `resolve_binance_ws_endpoint`). No runtime code path can reach them.
2. **Legacy Historical Rows on Disk:**
   - Existing `candles`, `footprint_candles`, `heatmap_snapshots`, and `data_gaps` rows belonging to `COINDCX`, `DELTA`, `DELTA_INDIA`, or `BINANCE:FUTURES` in pre-existing user SQLite databases are intentionally preserved (`is_active = 0` on `instruments`) per non-destructive migration rules.
3. **Pytest Teardown Warnings (`3 warnings`):**
   - `websockets.legacy` DeprecationWarning, `anyio.abc.BlockingPortal` DeprecationWarning, and one `PytestUnraisableExceptionWarning` on event loop teardown in `test_phase4_1_exness.py::test_exness_config_endpoints_and_persistence` where an `ExnessLiveMarketData._overflow_consumer_loop` task created inside synchronous `TestClient` teardown was GC'd after loop close. Does not fail tests or leak outside process exit.
4. **Windows Log File Lock on Temp Dir Cleanup:**
   - Python `tempfile.TemporaryDirectory()` cleanup on Windows raises `PermissionError (WinError 32)` on `logs/backend.jsonl` inside the same short-lived process because the diagnostic logger holds the open rotating file handler until process exit; normal app shutdown handles this cleanly.
5. **`pytest` Live Network Fallback Caution (`fetch_binance_recent_trades`):**
   - In `_recover_binance_trade_gap` (`backend/app/market_data/__init__.py:3552`), `SPOT` attempts `fetch_binance_recent_trades` before falling back to `fetch_binance_agg_trades`. Unit tests mocking only `fetch_binance_agg_trades` must also stub `fetch_binance_recent_trades` to stay offline.

---

## 3. Items Explicitly Deferred to Wave 2 / Wave 3 (Not Started Here)
- Central Oracle Free VM market-data ingestion, shared candle fan-out, and remote distribution.
- Timeframe-switching latency optimization (historical fetch count reduction, incremental array updates, series reuse).
- Hardware-adaptive High / Balanced / Efficiency performance tiers and mobile/browser responsive targets.
- Packaged Electron `.exe` startup/shutdown cold-start benchmarking.
