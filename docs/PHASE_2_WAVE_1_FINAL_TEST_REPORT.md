# Phase 2 — Wave 1: Final Test Report

**Scope:** Wave 1 Defect Repair + Final Exchange Scope (`SCOPE-001` CoinDCX Removal, `SCOPE-002` Binance Spot-Only Enforcement, `SCOPE-003` Delta Exchange Removal)  
**Scope boundary:** Wave 1 only (Wave 2 and Wave 3 not started).

---

## 1. Summary of Final Verification Runs

All checks below ran cleanly **after** all Wave 1 edits completed, with exit code `0`:

| Suite / Verification | Command Executed | Result | Duration |
| :--- | :--- | :--- | :--- |
| TypeScript Check | `npm.cmd run typecheck` | **PASS** (`tsc -p tsconfig.json --noEmit && tsc -p tsconfig.node.json --noEmit`, exit `0`) | Synchronous clean exit |
| Frontend Full Suite | `npx.cmd vitest run --maxWorkers=2` | **PASS** (`101/101` files, `883/883` tests passed, exit `0`) | `121.48s` |
| Backend Full Suite | `backend\.venv\Scripts\pytest.exe backend/tests/ -q --tb=short` | **PASS** (`783 passed, 0 failed, 3 warnings`, exit `0`) | `42.13s` |
| 8 Repaired Regressions | `backend\.venv\Scripts\pytest.exe` (8 exact test targets listed in §2) | **PASS** (`8 passed, 1 warning`, exit `0`) | `3.40s` |
| Scope & Restored WS | `backend\.venv\Scripts\pytest.exe backend/tests/test_scope_001_coindcx_removal.py backend/tests/test_scope_002_and_003_removal.py backend/tests/test_phase3_2_websocket.py -q --tb=short` | **PASS** (`14 passed, 1 warning`, exit `0`) | `1.64s` |
| FastAPI Lifespan & Scope | `create_app(BackendSettings(...))` + `TestClient` runtime probe | **PASS** (`81` routes, `23` seeded instruments, `SPOT`/`FOREX` capability matrix only, `HAS_FUTURES_ATTR False`, exit `0`) | Instantaneous |

---

## 2. Exact Verification of the 8 Originally Reproduced Backend Failures

All 8 originally reproduced backend failures were verified individually and within the full `pytest` run (`8 passed, 1 warning in 3.40s`):

1. `backend/tests/test_binance_market_data.py::test_binance_ws_adapter_message_dispatch` — **PASS**
2. `backend/tests/test_binance_market_data.py::test_binance_daily_inner_footprint_15_candles` — **PASS**
3. `backend/tests/test_binance_stale_watchdog_gaps.py::test_heartbeat_staleness_timeout` — **PASS**
4. `backend/tests/test_fyers_auth.py::test_market_data_service_fyers_subscribe_tick_and_unsubscribe` — **PASS**
5. `backend/tests/test_fyers_orderflow.py::test_fyers_service_unlocks_5level_dom_tape_footprint_and_heatmap` — **PASS**
6. `backend/tests/test_phase3_2_overlap_audit.py::test_non_authoritative_snapshot_missing_bucket_and_overflow_are_flagged_partial` — **PASS**
7. `backend/tests/test_phase8_1_heatmap_persistence.py::test_heatmap_endpoint_enabled_and_preserves_db_history` — **PASS**
8. `backend/tests/test_sqlite_wal_durability.py::test_17_runtime_pragma_values_captured_and_verified` — **PASS**

---

## 3. Scope Regression & Restored WebSocket Suites (`14 passed, 1 warning in 1.64s`)

- `backend/tests/test_scope_001_coindcx_removal.py`: Proves CoinDCX adapters/endpoints cannot be activated while preserving legacy DB rows on disk.
- `backend/tests/test_scope_002_and_003_removal.py`: Proves Binance Futures (`BINANCE:FUTURES`) and Delta Exchange (`DELTA`, `DELTA_INDIA`) cannot be activated through WS adapters, REST client, Catalog, MarketDataService, Scanner, Options, or SQLite active queries while preserving Binance Spot, Exness Forex, NSE Fyers, and Deribit Options.
- `backend/tests/test_phase3_2_websocket.py`: Restored CoinDCX-free WebSocket reliability coverage (`WebSocketConnectionManager` bounded per-client queue isolation & drop metrics, Binance Spot WS dedup & `1d`/`1w` canonicalization + separated health telemetry, Exness single scheduled dispatch path & heartbeat, `RealTimeCandleEngine` multi-TF & watermark anti-double-counting, and `FyersLiveFeed` + `MarketDataService.get_stream_status()` separated `feedHealth`/`wsBroadcast`).

---

## 4. FastAPI Runtime Boot & Scope Telemetry Probe

Observed directly against `create_app(BackendSettings(...))` inside `TestClient`:
- `ROUTE_COUNT`: `81`
- `INSTRUMENTS_COUNT`: `23` (clean seeded catalog; `EXCHANGE_PAIRS` product types: `'FOREX'` and `'SPOT'` only)
- `CAPABILITY_MATRIX_KEYS` (`/api/v1/providers/status`): `['FOREX', 'SPOT']` (`'FUTURES'` excluded)
- `STREAM_STATUS_KEYS` (`market_service.get_stream_status()`): `['activeViewTimeframes', 'binanceSpot', 'exness', 'feedHealth', 'fyers', 'tradeStats', 'wsBroadcast']`
- `FEED_HEALTH_KEYS`: `['binanceSpot', 'exness', 'fyers']`
- `HAS_FUTURES_ATTR` (`hasattr(market_service, 'binance_futures_ws')`): `False`

---

## 5. Observed Warnings (Non-Failing)

- **Pytest (`3 warnings`):**
  1. `websockets.legacy` `DeprecationWarning` (`site-packages/websockets/legacy/__init__.py:6`)
  2. `anyio.abc.BlockingPortal` `DeprecationWarning` (`site-packages/starlette/testclient.py:37`)
  3. `PytestUnraisableExceptionWarning` during GC teardown after synchronous `TestClient` loop close in `tests/test_phase4_1_exness.py::test_exness_config_endpoints_and_persistence` (`ExnessLiveMarketData._overflow_consumer_loop`)
- **Vitest / Node (`non-fatal stderr/stdout`):**
  - Node `--localstorage-file` `ExperimentalWarning` across worker processes
  - React `act(...)` warnings in `src/test/OptionChain.test.tsx` and `src/test/Phase5_Redesign.test.tsx` (tests assert via `waitFor` / DOM state and pass `101/101` files, `883/883` tests)
