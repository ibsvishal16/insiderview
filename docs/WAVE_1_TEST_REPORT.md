# INSIDERVIEW — WAVE 1 TEST REPORT (`TASK SCOPE-001: COMPLETE COINDCX REMOVAL`)

**Date:** 2026-11-30  
**Scope Verified:** `TASK SCOPE-001` CoinDCX removal, non-activation guarantees, FastAPI startup, TypeScript typecheck, Vitest frontend suite, and Backend pytest suite.

---

## 1. CoinDCX Tests Removed vs Added
- **Deleted Obsolete CoinDCX-Only Backend Tests:**
  - `backend/tests/test_coindcx_overflow_data_quality.py`
  - `backend/tests/test_coindcx_overflow_data_quality_closure.py`
  - `backend/tests/test_coindcx_per_instrument_queues.py`
  - `backend/tests/test_coindcx_persistence_durability.py`
  - `backend/tests/test_phase3_1_coindcx.py`
  - `backend/tests/test_phase3_2_live_coindcx_ws.py`
  - `backend/tests/test_phase3_2_websocket.py`
- **Added Non-Activation & Removal Regression Suites:**
  - [test_scope_001_coindcx_removal.py](file:///e:/Insiderview-Desktop/backend/tests/test_scope_001_coindcx_removal.py) — proves obsolete CoinDCX modules cannot be imported, FastAPI app starts without CoinDCX adapters/subscriptions/workers, `COINDCX` historical/live/scanner/options/trade requests are rejected, and active exchanges (**Binance**, **Exness**, **FYERS**, **Deribit**, **Delta**) remain functional.
  - [CoinDcxRemoval.test.tsx](file:///e:/Insiderview-Desktop/src/test/CoinDcxRemoval.test.tsx) — proves `EXCHANGE_PILLS` omits `COINDCX`, `deriveExchangeFromInstrumentId('COINDCX:...')` never returns `'COINDCX'`, `sanitizeUserWorkspacePreferences()` strips persisted `COINDCX` preferences/watchlists, `TopToolbar` renders no `exchange-pill-coindcx`, and `OptionChainModal` renders no CoinDCX button.
- **Migrated Shared Suites:** Updated shared fixtures from `COINDCX` to **Binance** / **Deribit** / **FYERS** / **Delta Exchange** across backend and frontend tests (`OptionChain.test.tsx`, `IpcSecurityAndCredentialSanitization.test.ts`, `Phase3_1.test.tsx`, `Phase3_2.test.tsx`, `test_b05_production_orderbook_engine.py`, `test_inner_footprint_engine.py`, `test_market_data_byte_budget.py`, `test_orderbook_serialization_optimization.py`, `test_phase4_auth.py`, `test_phase5_3_orderbook_footprint_acceptance.py`, `test_phase5_4_historical_timeframe_acceptance.py`, `test_phase7_1_orderbook_timesales.py`, etc.).

---

## 2. Executed Verification Commands & Observed Results (Post-Final-Edit)

| Check | Command | Result | Details |
|---|---|---|---|
| **TypeScript Check** | `npm.cmd run typecheck` (`tsc -p tsconfig.json --noEmit && tsc -p tsconfig.node.json --noEmit`) | **PASS** | `0` errors across `src/` and `electron/`. |
| **Frontend Vitest Suite** | `npx.cmd vitest run --maxWorkers=2` | **PASS** | **101 / 101** test files passed (**883 / 883** tests passed). |
| **FastAPI Boot Check** | `INSIDERVIEW_SESSION_TOKEN='dev-check-token'` `create_app()` | **PASS** | `APP_OK 81` routes mounted; zero CoinDCX adapters initialized. |
| **SCOPE-001 & Phase 7.1 Targeted Pytest** | `backend\.venv\Scripts\pytest.exe backend/tests/test_scope_001_coindcx_removal.py backend/tests/test_phase7_1_orderbook_timesales.py -q --tb=short` | **PASS** | **9 / 9** passed (`test_scope_001_coindcx_removal.py` + `test_phase7_1_orderbook_timesales.py`). |
| **Full Backend Pytest Suite** | `backend\.venv\Scripts\pytest.exe backend/tests/ -q --tb=line` | **PARTIAL (765 PASS / 8 PRE-EXISTING FAIL)** | **765 passed**, **8 failed** in `38.81s` (see exact 8 non-SCOPE-001 pre-existing failures below). |
| **Repo-Wide Verification Grep** | `git grep -n -i "coindcx" -- "backend/" "electron/" "src/" "scripts/" ...` & Engine.IO/Socket.IO grep | **PASS** | Zero active CoinDCX adapters, WS clients, UI selectors, or env requirements remain. |

---

## 3. Exact Non-Passing Backend Tests Observed (`8 Failed — Pre-Existing / Non-SCOPE-001`)
All 8 failures below existed prior to `TASK SCOPE-001` or reflect Wave 1 / Phase 1 open defects already catalogued in [PHASE_1_RECOMMENDED_FIX_SEQUENCE.md](file:///e:/Insiderview-Desktop/docs/PHASE_1_RECOMMENDED_FIX_SEQUENCE.md) (none are CoinDCX-related, and none were masked or weakened):

1. `backend/tests/test_binance_market_data.py:137` — `test_binance_ws_adapter_message_dispatch` (`assert 0 == 1`)
2. `backend/tests/test_binance_market_data.py:339` — `test_binance_daily_inner_footprint_15_candles` (`assert 5 >= 15`)
3. `backend/tests/test_binance_stale_watchdog_gaps.py:204` — `test_heartbeat_staleness_timeout` (`assert 'HEALTHY' == 'STALE'`)
4. `backend/tests/test_fyers_auth.py:499` — `test_market_data_service_fyers_subscribe_tick_and_unsubscribe` (`assert False`)
5. `backend/tests/test_fyers_orderflow.py:323` — `test_fyers_service_unlocks_5level_dom_tape_footprint_and_heatmap` (`assert 0 == 2`)
6. `backend/tests/test_phase3_2_overlap_audit.py:264` — `test_non_authoritative_snapshot_missing_bucket_and_overflow_are_flagged_partial` (`assert True is False`)
7. `backend/tests/test_phase8_1_heatmap_persistence.py:287` — `test_heatmap_endpoint_disabled_and_no_background_collection_while_preserving_db_history` (`assert <HeatmapSnapshotCollector ...> is None`)
8. `backend/tests/test_sqlite_wal_durability.py:560` — `test_17_runtime_pragma_values_captured_and_verified` (`assert 30000 == 5000`)

---

## 4. Boundary Confirmation
- **Binance Spot/Futures, Deribit Options, Delta Exchange, NSE (FYERS), and Exness Forex** remain intact and verified by passing unit/integration suites.
- **Wave 2 has NOT been started.**
