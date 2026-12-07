# INSIDERVIEW — PHASE A RETENTION REGRESSION TEST REPORT

**Workspace:** `E:\Insiderview-Desktop`  
**Overall Project Baseline:** **46% — FROZEN**  
**Rule Check:** Every test result below was executed after final code edits.

---

## 1. New & Updated Retention / Observation Regression Tests

| Suite | Tests Added / Updated | Observed Assertions & Results |
|---|---|---|
| [`backend/tests/test_phase_a_retention_and_observations.py`](file:///E:/Insiderview-Desktop/backend/tests/test_phase_a_retention_and_observations.py) | `3` new async tests | 1. **OHLCV Lifetime Safety (`test_ohlcv_candles_have_lifetime_retention_across_footprint_retention_loop`)**: `500d`-old & `95d`-old candles all survived (`3/3`), while `95d`-old `footprint_candle_status` was pruned (`0` left).<br>2. **Large Trades 30d + Exness Never Archived (`test_large_trades_30d_retention_and_exness_forex_never_archived`)**: `EXNESS:FOREX:EURUSD` Large Trade insert returned `0` (`query == []`); `29d` `FILLED` trade kept; `31d` `FILLED` trade pruned (`prunedByAge == 1`).<br>3. **Async Discovery Health + `forex_count=32` + Deribit Options Caps (`test_discovery_health_state_forex_count_and_deribit_options_capabilities`)**: Verified `/api/v1/health` `IN_PROGRESS` (`completed: false`), `/api/v1/providers/status` `forex_count == 32`, `DERIBIT_OPTIONS` (`orderbookSupported: false`, `timesalesSupported: false`, `liveStreamSupported: false`, `candlesSupported: true`). |
| [`backend/tests/test_candle_retention.py`](file:///E:/Insiderview-Desktop/backend/tests/test_candle_retention.py) | `2` tests (updated default) | Verified `BackendSettings().candle_retention_days is None` (lifetime default) and explicit `prune_candle_retention(retention_days=90)` works when explicitly called for storage management. |
| [`backend/tests/test_production_hardening.py`](file:///E:/Insiderview-Desktop/backend/tests/test_production_hardening.py) | `_footprint_retention_loop` test updated | Verified `db.prune_candle_retention.assert_not_awaited()`, while `footprint`, `heatmap`, `large_order`, and `alerts` ran independently. |
| [`backend/tests/test_phase9_2_large_orders_analytics.py`](file:///E:/Insiderview-Desktop/backend/tests/test_phase9_2_large_orders_analytics.py) | Large-order age pruning test updated | Verified `30h`-old `FILLED` Large Trade retained inside 30d window, `31d`-old `FILLED` pruned, `30h`-old `PENDING` wall pruned (>24h). |
| [`src/test/PhaseARetentionAndIpcCleanup.test.ts`](file:///E:/Insiderview-Desktop/src/test/PhaseARetentionAndIpcCleanup.test.ts) | `1` unit test (`instruments:list` filter) | Verified `'COINDCX'`, `'DELTA'`, `'DELTA_INDIA'`, `'SAMCO'`, unknown provider, invalid `productType`, and `'BINANCE'`+`'FUTURES'` return `{ count: 0, instruments: [] }` without calling backend; valid `'DERIBIT'`+`'OPTIONS'` passes through. |

---

## 2. Full Verification Suite & Build Results (Post-Final Edit)

| Command | Scope | Result |
|---|---|---|
| `backend\.venv\Scripts\pytest.exe backend/tests -q --tb=short` | Complete backend suite (incl. all retention & scope tests) | **805 passed, 0 failed** (`61.47s`) |
| `npm.cmd run typecheck` | App + Electron TypeScript | **PASS (`0` errors)** |
| `npx.cmd vitest run --maxWorkers=2` | Complete frontend + Electron security suite | **104 files passed, 891 tests passed, 0 failed** (`151.79s`) |
| `npm.cmd run build` + `build:backend` + `electron-builder --win --dir` | Full production desktop package build | **PASS (`exitCode: 0`)** |
| Cloned `1.54 GiB` DB packaged EXE verification (`phase_a_final_reverify_cloned_exe.py`) | Real rebuilt `Insiderview Desktop.exe` run `>16s` past `CONNECTED` (`~64s` backend uptime) | **PASS (`2,825,363` -> `2,825,363` candles, `86` >90d candles preserved, `minOpenTimeMs` exact match, `cleanExitCode: 0`, `leakedChildBackendPids: []`, `hasRecovery: false`, `runtimeExceptions: []`)** |
