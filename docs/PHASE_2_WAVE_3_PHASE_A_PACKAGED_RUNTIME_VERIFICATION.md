# INSIDERVIEW DESKTOP — PHASE 2, WAVE 3: PHASE A PACKAGED RUNTIME VERIFICATION

**Execution Mode:** Strict READ-ONLY (`0` source edits, `0` schema changes, `0` provider/instrument config changes, `0` Phase B implementation, production DB untouched)  
**Overall Project Baseline:** **46% — FROZEN**  
**Checklist Mapping Note:** No external `A–I` document was attached in the current conversation history; Sections **A–I** below systematically verify every Phase A reliability fix, Mandatory Instrument Scope Lock requirement, packaged EXE lifecycle gate, real vs controlled-harness distinction, and production DB isolation invariant.

---

## 1. Confirmed Packaged Build Identity

| Artifact | Path | Size (Bytes) | Modified Timestamp | SHA-256 |
|---|---|---|---|---|
| **Packaged EXE** | [`Insiderview Desktop.exe`](file:///E:/Insiderview-Desktop/release/win-unpacked/Insiderview%20Desktop.exe) | `201,482,240` | `2026-12-01T11:33:16.8333735+05:30` | `B7E90F152D0D4E64099BE361CF26E069FF19301876F2E9C6AC2F1B862D9533E1` |
| **Frontend/Electron ASAR** | [`app.asar`](file:///E:/Insiderview-Desktop/release/win-unpacked/resources/app.asar) | `41,306,916` | `2026-12-01T11:33:15.6007413+05:30` | `22F17017A84551B1E36B8B56F5C2B51CEAC6671912A0B494910ED9C682FAB1CA` |
| **Backend Sidecar Binary** | [`insiderview-backend.exe`](file:///E:/Insiderview-Desktop/release/win-unpacked/resources/backend/insiderview-backend.exe) | `10,084,956` | `2026-12-01T11:33:00.3605938+05:30` | `DB5B2421AD6AE8C991D37FEAA2CAAC6C75A7B376527FEC3CBB995F81882BB71E` |

**Sandbox Isolation Strategy:** All packaged EXE launches (`Sandbox 1`–`Sandbox 4`) ran with overridden `APPDATA` / `LOCALAPPDATA` inside `%TEMP%\iv_phase_a_*` and single-instance bypass flag (`--screenshot=...`), leaving pre-existing user desktop processes and `%APPDATA%\InsiderviewDesktop\data\market.sqlite3` untouched (`0` remaining `%TEMP%\iv_phase_a_*` directories after verification).

---

## 2. Section A–I Runtime Execution Matrix

| Section | Verification Scope | Harness Type | Executed Evidence Summary | Result |
|---|---|---|---|---|
| **A** | Build Identity & Read-Only Sandbox Preparation | **Real Packaged Binary** + `Get-FileHash` | Exact EXE/ASAR/sidecar SHA-256 hashes verified; `%APPDATA%\InsiderviewDesktop` isolated from sandboxes; `0` source modifications | **PASS** |
| **B** | Packaged EXE Cold Startup, ErrorBoundary, Window Lifecycle & `2/2` Open/Close | **Real Packaged EXE (`Sandbox 1`, `Sandbox 3`)** | Cold boot `6,302.8–6,338.2 ms` (`schemaVersion: "6"`, `journalMode: "wal"`, `foreignKeys: true`, `hasRecovery: false`, `runtimeExceptions: []`); `toggleMaximize()` / `minimize()` passed; `2/2` IPC close exited cleanly (`cleanExitCode: 0`, `leakedChildBackendPids: []`) | **PASS** |
| **C** | Instrument Scope Lock & `/instruments/refresh` Parity (`Sandbox 1` + `Sandbox 2` `1.54 GiB` Clone) | **Real Packaged EXE + Live Deribit Public API + Read-Only Prod DB Backup** | Sandbox 1 active=`284` exact before & after `instruments.refresh()` (`errors: []`); Sandbox 2 cloned DB upgraded schema with `hasOptionsCheck: true`, `50` NIFTY 50 stocks (`3,548` non-destructively deactivated); Offline shortfall `5/23` (`shortfall=18`) verified via controlled harness | **PASS** *(see `OBS-A-02`, `OBS-A-03`)* |
| **D** | Real Exchange Connectivity & Market Data Paths in Packaged EXE | **Real Public Exchange (`Binance Spot`, `Deribit Futures`) / Auth-Gated (`Exness`, `FYERS`) / Partial (`Deribit Options`)** | **Binance Spot (`BINANCE:SPOT:BTCUSDT`)**: `20` REST candles, `SYNCHRONIZED` L2 (`bidsLen: 10`), `552` live WS frames in 3.5s (`0` drops). **Deribit Futures (`BTC-PERPETUAL`)**: `10` candles (`volumeUnit: "Contracts"`), `SYNCHRONIZED` L2, `10` live trades (`source: "DERIBIT_FUTURES_REST"`). **Deribit Options** backend L2/T&S returns `UNAVAILABLE`/`0` (`OBS-A-01`). **Exness & FYERS live streaming** unauthenticated in sandbox (`NOT VERIFIED LIVE`) | **PARTIAL** *(Public Binance/Deribit Futures PASS; Exness/FYERS auth-gated; Deribit Options backend L2 out of Phase A scope)* |
| **E** | Deribit Depth `sync_generation` / `prevChangeId` Gap & Time-Sales REST Seeding | **Real Packaged EXE (T&S REST) + Controlled Pytest Harness (Depth Gap)** | Real EXE returned `10` live `DERIBIT_FUTURES_REST` trades; `test_wave3_phase_a_remediation.py` verified `_on_deribit_depth` continuity & `prevChangeId` gap -> `RESYNCING` (`17/17` backend tests PASS) | **PASS** |
| **F** | Binance Connection-Level `TRANSPORT_DISCONNECT` Fan-Out & `DEGRADED_DISCONNECT_GAP` Recovery | **Controlled Pytest Harness** | `test_wave3_phase_a_remediation.py::test_binance_connection_disconnect_fans_out_and_marks_reconnect_gap` verified multi-subscription fan-out (`mark_series_reconnect_gap`, `mark_reconnect_gap`, `_recover_binance_trade_gap`) | **PASS (Controlled Harness)** |
| **G** | Electron Supervisor Recovery, Overflow Cursor & Deferred Alert ACK | **Real Process Crash Test (`Sandbox 1`) + Controlled Vitest Harness** | Killed live sandbox `insiderview-backend.exe` PID `3992` -> Electron supervisor respawned PID `11796` and restored `CONNECTED` (port `58061`) in **`2,691.2 ms`** with `hasRecovery: false`; `confirmAlertDelivery` IPC returned `{ acknowledged: true }`. Controlled Vitest harness verified `missedSeqStart-1` (`11`) and non-auto-ack (`Wave3PhaseARemediation.test.tsx`) | **PASS** |
| **H** | Multi-Chart (`1x`/`2h`/`4x`), `SecondaryChartSlot` Isolation & Cache Depth (`150` vs `350`) | **Real Packaged EXE (`Sandbox 4`, `Sandbox 2`) + Controlled Vitest Harness** | Live DOM registered workspace (`polls: 2`), switched `1x` (`7` canvases) -> `2h` (`14`) -> `4x` (`28`) -> `1x`; clicked `4h` inside `slot-header-1` (`#2BTCUSDT15m` -> `#2BTCUSDT4h`); queried `c150Len: 150` (`hasMore150: true`) and `c350Len: 350` (`hasMore350: true`); `22/22` Vitest tests passed (`ChartEngine`, `Phase3_1`, `MultiChartLayouts`, `Wave3PhaseARemediation`) | **PASS** |
| **I** | Production DB Isolation, Controlled Test Re-Run & Defect Classification | **Real FS Audit + Controlled Suites** | `%APPDATA%\InsiderviewDesktop\data` never written by verification sandboxes; `0` leftover temp sandboxes; `17` backend + `22` frontend targeted harness tests PASS during verification | **PASS** |

---

## 3. Sandbox 2 Cloned Database Startup Findings (Honest Audit Record)

When launching `Insiderview Desktop.exe` against a fresh `sqlite3.backup()` copy of the live `1.54 GiB` database:
1. Initial `system.getStatus()` returned `CONNECTED` with `instrumentCount: 261` (`schemaVersion: "6"`), because `server.py` runs `_bg_discovery()` asynchronously (`server.py:137-147`) and finished syncing `23` Deribit Options immediately afterward (`261 -> 284`).
2. `candlesCount` in `Sandbox 2` changed from `2,825,694` before EXE launch to `2,825,553` after (`-141` rows). Code inspection confirmed this was **not** caused by the FYERS scope lock; [`_footprint_retention_loop()`](file:///E:/Insiderview-Desktop/backend/app/server.py#L65-L89) triggers `prune_candle_retention(retention_days=90)` `10s` after server boot (`server.py:151-156`) and pruned `141` candles older than 90 days.
3. Because the cloned real database already contained registered user accounts, `AuthScreen` stayed mounted when `window.insiderview.auth.register` was called on `Sandbox 2`, so interactive DOM Multi-Chart UI verification was executed end-to-end on clean **`Sandbox 4`** (`workspaceEntered: true`, `hasRecovery: false`, `runtimeExceptions: []`).
