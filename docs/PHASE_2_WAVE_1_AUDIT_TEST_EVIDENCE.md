# Phase 2 — Wave 1: Audit Test Evidence

**Audit Mode:** Strictly read-only execution (zero code, test, fixture, or database modifications).  
**Environment:** Windows (`e:\Insiderview-Desktop`), Python 3.12.10 (`backend\.venv\Scripts\pytest.exe`), Node/Vitest `v3.2.7`, TypeScript `tsc`.

---

## 1. Executed Test & Verification Matrix

| Verification Scope | Exact Command | Outcome | Counts / Timing | Live Feed? |
| :--- | :--- | :--- | :--- | :--- |
| TypeScript Check | `npm.cmd run typecheck` | **PASS** (exit `0`) | Clean `tsc -p tsconfig.json --noEmit && tsc -p tsconfig.node.json --noEmit` | No (static) |
| Full Frontend Suite | `npx.cmd vitest run --maxWorkers=2` | **PASS** (exit `0`) | `101/101` test files, `883/883` tests passed in `132.64s` | No (mocked) |
| Full Backend Suite | `backend\.venv\Scripts\pytest.exe backend/tests/ -q --tb=short` | **PASS** (exit `0`) | `783 passed, 0 failed, 3 warnings` in `60.80s` | No (mocked/offline) |
| Targeted Audit Suites (WS, SQLite, Exness, Scope) | `backend\.venv\Scripts\pytest.exe backend/tests/test_phase3_2_websocket.py backend/tests/test_sqlite_wal_durability.py backend/tests/test_exness_bounded_queues.py backend/tests/test_phase4_1_exness.py backend/tests/test_scope_001_coindcx_removal.py backend/tests/test_scope_002_and_003_removal.py -q --tb=short` | **PASS** (exit `0`) | `53 passed, 3 warnings` in `5.25s` | No (mocked) |
| Exness Warning Reproduction | `backend\.venv\Scripts\pytest.exe backend/tests/test_phase4_1_exness.py -v --tb=short` | **PASS** w/ reproduced warning | `7 passed, 3 warnings` in `2.52s` (`PytestUnraisableExceptionWarning` reproduced on `_overflow_consumer_loop`) | No (mocked) |
| Exness Single-Test Comparison | `backend\.venv\Scripts\pytest.exe backend/tests/test_phase4_1_exness.py::test_exness_config_endpoints_and_persistence -vv -W default` | **PASS** (no unraisable GC leak alone) | `1 passed, 2 warnings` (`websockets.legacy`, `BlockingPortal`) in `1.00s` | No (`TestClient`) |
| Binance Daily Inner Footprint | `backend\.venv\Scripts\pytest.exe backend/tests/test_binance_market_data.py::test_binance_daily_inner_footprint_15_candles -q --tb=short` | **PASS** (note: tests `limit=15`, not `30`) | `1 passed, 1 warning` in `2.00s` | No (mocked) |

---

## 2. Diagnostic Source & Runtime Probes Executed

- **Git Diff & Working Tree Audit:**
  - `git status --short` & `git diff --stat a1e82d41ea84399ccb09adf9c37b2d1329b2dd5a -- backend/app/ src/ electron/` -> `122 files changed, 2670 insertions(+), 6000 deletions(-)`.
- **DatabaseManager AST Lock vs Connection Audit (`backend/app/db/__init__.py`):**
  - Parsed `DatabaseManager` methods via Python `ast`: confirmed all write paths route through `execute_write_with_retry()` (`self._db_lock`), confirmed 7 Wave 1 read methods use `self._db_lock`, and identified 14+ shared-connection async read methods executing `self.connection.execute(...)` without `self._db_lock`.
- **Catalog Size Probe (Direct Backend Imports):**
  - `EXNESS_FALLBACK = 20` (`ExnessProvider().discovery.list_catalog_fallback()`)
  - `BINANCE_SPOT = 23` (`get_binance_records('SPOT')`; `'FUTURES'` raises `ValueError`)
  - `FYERS_TOTAL = 4387` (`STOCK: 3586`, `FUTURES: 669`, `INDEX: 132`)
- **Repository Scope Search:**
  - `git grep -n -i -E "coindcx|DELTA_INDIA|DeltaOptions|Delta Exchange|BINANCE:FUTURES" -- backend/app/ src/ electron/`
  - Confirmed zero active runtime registrations; retained code matches in `backend/app/` and `src/` (non-test) are guard/deactivation/migration paths plus two minor residual references (`UserManualModal.tsx:389` doc copy and `ExchangeSpecEngine.ts:17,369` `'BINANCE_FUTURES'` enum/classification).

---

## 3. Evidence Gaps (`NOT VERIFIED`)

1. **Real Live Exchange Feeds (`NOT VERIFIED`):** No live network soak was run against NSE FYERS, Exness WS/REST, Binance Spot WS/REST, or Deribit APIs during this audit.
2. **Cold 30-Day Binance `1D` Inner Footprint (`NOT VERIFIED` in tests / Exposed as `DEFECT` by source inspection):** Existing automated test only exercises `limit=15` (`21,600` `1m` bars < `35,000`), leaving the cold `limit=30` (`43,200` bars) truncation at `max_bars=35_000` untested by `pytest`.
3. **Concurrent Read/Write SQLite Latency Measurement (`NOT VERIFIED`):** Quantitative delay on live ingestion writes under heavy concurrent historical `get_candles` / `get_footprint_candles` load was not benchmarked.
4. **Slow-Client Critical Event Preservation Under WS Queue Saturation (`NOT VERIFIED` / Exposed as `DEFECT`):** Current WS tests verify oldest-frame drop counters increment without blocking ingestion, not critical event preservation (`ALERT_TRIGGERED`, `stream_incident`, `candles_reconciled`, `live_trade_update`).
