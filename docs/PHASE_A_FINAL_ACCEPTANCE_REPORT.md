# INSIDERVIEW — PHASE A FINAL ACCEPTANCE REPORT

**Target Binary:** [`Insiderview Desktop.exe`](file:///E:/Insiderview-Desktop/release/win-unpacked/Insiderview%20Desktop.exe) (`Size: 201,482,240`, `SHA256: 09FD33A745EA4C1A35A488FC27FD078FEE5994B8E256EE92DA9802CE4F1B747A`)  
**Sidecar Binary:** [`insiderview-backend.exe`](file:///E:/Insiderview-Desktop/release/win-unpacked/resources/backend/insiderview-backend.exe) (`Size: 10,088,315`, `SHA256: 8FE8804A93952FE5BE332633F143B8362A5040E284871817E569B1CFC71F9E87`)  
**Frontend/Electron ASAR:** [`app.asar`](file:///E:/Insiderview-Desktop/release/win-unpacked/resources/app.asar) (`Size: 41,308,663`, `SHA256: CBB1CA678F7965C474B2F4C6CC34BB2CC26A2493A6D4E7413C071615BBAA6758`)  
**Overall Project Baseline:** **46% — FROZEN**  
**Phase A Acceptance Decision:** **PASS — READY FOR PROJECT-ENGINEERING ACCEPTANCE (Phases B–E NOT STARTED)**

---

## 1. Acceptance Checklist Verification (`D.1–D.10`)

| Requirement | Executed Verification | Result |
|---|---|---|
| **D.1–D.4 Historical OHLCV Candle Retention Safety** | Rebuilt `Insiderview Desktop.exe` launched against isolated `sqlite3.backup()` clone of `1.54 GiB` prod DB (`2,825,363` candles, `86` >90d candles, `min=2026-09-02T07:00:00Z`, `max=2026-12-01T07:05:00Z`), held running `16s` past `CONNECTED` (`48.14s`+ uptime). `afterDb.candlesCount == 2,825,363`, `olderThan90dCount == 86`, `minOpenTimeMs` exact match. | **PASS (`0` candles lost)** |
| **D.5 Independent OHLCV vs Large Trades Retention & Exness Exclusion** | Verified in `test_phase_a_retention_and_observations.py` & `test_phase9_2_large_orders_analytics.py`: OHLCV lifetime (`500d`/`95d` kept), Footprint `60d`, Large Trades (`FILLED`) `30d` (`29d` kept, `31d` pruned), `PENDING` walls `24h`, Exness Forex Large Trades rejected (`0` SQLite archive rows), Normal Trades memory-only (`TimeSalesStore`). | **PASS** |
| **D.6 Non-Destructive SQLite Migrations** | Schema upgrade preserved `2,825,363` candles on cloned `1.54 GiB` DB; production `%APPDATA%\InsiderviewDesktop\data\market.sqlite3` never modified by test sandboxes. | **PASS** |
| **D.7 Provider Scope Unchanged (`284` Active)** | Clean & cloned EXE both verified: `Exness FOREX = 32`, `Binance SPOT = 23`, `Binance FUTURES/OPTIONS = 0`, `Deribit FUTURES = 2`, `Deribit OPTIONS = 23` (`shortfall=0`, `0` dups), `FYERS STOCK = 50` (NIFTY 50), `FYERS INDEX = 1`, `FYERS FUTURES = 153`. | **PASS** |
| **B.1–B.4 Runtime Observation Cleanup** | `COINDCX` & `DELTA` IPC filter queries returned `0`; async discovery state tracked `IN_PROGRESS` (`completed: false`) -> `OK` (`completed: true`); `forex_count == 32`; `DERIBIT_OPTIONS` capability accurately exposes `orderbookSupported: false`, `timesalesSupported: false`, `candlesSupported: true`. | **PASS** |
| **D.8–D.10 Suites, Typecheck & Builds** | Backend `805 passed, 0 failed`; `npm run typecheck` `0` errors; Frontend `104` files / `891 passed, 0 failed`; `npm run build` + `build:backend` + `electron-builder --win --dir` exited `0`; rebuilt EXE smoke test `cleanExitCode: 0`, `leakedChildBackendPids: []`, `hasRecovery: false`, `runtimeExceptions: []`. | **PASS** |

---

## 2. Explicit Scope Boundaries & Unverified Items

- **Authenticated Exness & FYERS Live Streams:** `NOT VERIFIED LIVE` in unauthenticated sandbox (`ENDPOINT_UNSPECIFIED` / `DISCONNECTED` without credentials); verified in controlled automated test suites.
- **Deribit Options Backend L2/T&S/WS (`OBS-A-01`):** Intentionally disabled/unavailable in Phase A (`UNAVAILABLE`, `orderbookSupported: false`, `timesalesSupported: false`), explicitly documented without fabricating data.
- **Phases B–E:** **NOT STARTED.** All implementation stops cleanly here awaiting project-engineering acceptance.
