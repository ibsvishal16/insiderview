# INSIDERVIEW DESKTOP — PHASE 2, WAVE 3: PHASE A REPORT
## Reliability Remediation & Mandatory Instrument Scope Lock

**Milestone Status:** **Phase A — PASS** *(Phases B–E NOT STARTED)*  
**Overall Project Baseline:** **46% — FROZEN**  
**Workspace:** `E:\Insiderview-Desktop`

---

## 1. Executive Summary

Phase A resolved all Stage 1 P0/P1 reliability defects identified across backend market-data recovery, Electron supervision & WebSocket resume/ACK handling, SQLite IPC scope gating, and frontend multi-chart rendering/caching, while implementing and verifying the Project Owner's **Mandatory Instrument Scope Lock**:

1. **Exness:** Unchanged at **32** active Forex instruments (`EXNESS_FOREX_INSTRUMENTS`).
2. **Binance Spot:** Unchanged at **23** active Spot instruments (`BINANCE:SPOT`). **Binance Futures / Options** remain strictly disabled (`0` active; `22` historical Futures rows kept `is_active = 0`).
3. **Deribit Futures:** Unchanged at **2** active Futures instruments (`BTC-PERPETUAL`, `ETH-PERPETUAL`), including `/instruments/refresh` endpoint parity (`api/__init__.py`).
4. **Deribit Options:** Dynamically matched to active Binance Spot instrument count (**23**), using real active single-leg non-expired public BTC/ETH contracts (`0` duplicates, `0` fabricated contracts, **shortfall = 0** in live verification; shortfall-reporting verified when fewer valid contracts are returned), stored non-destructively via automated SQLite `CHECK` schema upgrade.
5. **NSE / FYERS:** Locked to the official **50** NIFTY 50 constituent equities + **1** `NIFTY 50` index + their eligible **153** NIFTY 50/`NIFTY` Futures + **22,843** search-indexed Options contracts (`ind_nifty50list.csv` source verified). Out-of-scope FYERS rows (`4,195` on the cloned production catalog) were deactivated non-destructively (`is_active = 0`, `feed_status = 'SCOPE_LOCKED_INACTIVE'`) with **0 deleted candles** (`2,828,768` BEFORE == `2,828,768` AFTER), while retaining extensibility (`stock_scope="all"`).

---

## 2. Mandatory Provider-Wise Before / After Instrument Comparison

Measured against a read-only SQLite backup clone (`sqlite3.backup`) of `%APPDATA%\InsiderviewDesktop\data\market.sqlite3` (`1.54 GiB` live database was NOT modified) and independently verified in a fresh sandboxed `Insiderview Desktop.exe` launch (`284` active instruments total).

| Provider / Product | BEFORE Active DB (`market.sqlite3` Clone) | AFTER Active DB (Clone Migration) | Clean Sandbox Packaged EXE Active | Change / Status |
|---|---|---|---|---|
| **Exness (`EXNESS_API:FOREX`)** | **32** | **32** | **32** | **NO CHANGE** (locked exact match) |
| **Binance Spot (`BINANCE:SPOT`)** | **23** | **23** | **23** | **NO CHANGE** (locked exact match) |
| **Binance Futures (`BINANCE:FUTURES`)** | **0** *(22 `is_active=0`)* | **0** *(22 `is_active=0`)* | **0** | **DISABLED / NO CHANGE** |
| **Binance Options (`BINANCE:OPTIONS`)** | **0** | **0** | **0** | **DISABLED / NO CHANGE** |
| **Deribit Futures (`DERIBIT:FUTURES`)** | **2** (`BTC-PERPETUAL`, `ETH-PERPETUAL`) | **2** | **2** | **NO CHANGE** (`/instruments/refresh` locked too) |
| **Deribit Options (`DERIBIT:OPTIONS`)** | **0** *(unsupported in DB CHECK)* | **23** | **23** | **DYNAMICALLY MATCHED** (`targetCount=23`, `selectedCount=23`, `shortfall=0`, `0` dups) |
| **NSE / FYERS Stocks (`FYERS:STOCK`)** | **3,598** | **50** *(3,548 `is_active=0`)* | **50** | **NIFTY 50 LOCK** (exact 50 official constituents, non-destructive) |
| **NSE / FYERS Indices (`FYERS:INDEX`)** | **132** | **1** (`NIFTY 50`) *(131 `is_active=0`)* | **1** | **NIFTY 50 LOCK** (non-destructive) |
| **NSE / FYERS Futures (`FYERS:FUTURES`)** | **669** | **153** *(516 `is_active=0`)* | **153** | **NIFTY 50 + NIFTY F&O LOCK** (`22,843` strike search universe; non-destructive) |
| *Removed (`COINDCX` / `SAMCO`)* | `0` active *(42 / 23 `is_active=0`)* | `0` active *(42 / 23 `is_active=0`)* | `0` active | Historical inactive records untouched |
| **Preserved Historical Candles (`candles`)** | **2,828,768 rows** | **2,828,768 rows** | N/A *(clean sandbox)* | **ZERO data loss (`0` deleted rows)** |

### Deribit Options Shortfall & Availability Handling
- Live Deribit public REST discovery (`GET /api/v2/public/get_instruments?currency={BTC|ETH}&kind=option&expired=false` + `get_book_summary_by_currency`) succeeded during isolated clone migration and clean EXE smoke launch with `selectedCount = 23`, `targetCount = 23`, `shortfall = 0`.
- When mocked offline/partial responses return fewer than `targetCount` valid active single-leg non-expired options (tested with `5` eligible contracts vs `targetCount = 23`), [`discover_deribit_options_catalog()`](file:///E:/Insiderview-Desktop/backend/app/market_data/deribit/catalog.py#L249) and [`sync_deribit_options_catalog()`](file:///E:/Insiderview-Desktop/backend/app/db/__init__.py#L2073) report `availableValidCount = 5`, `selectedCount = 5`, and `shortfall = 18` without inventing synthetic contracts or creating duplicates.

---

## 3. Phase A Reliability Defects Fixed

1. **Deribit Depth Sync & Sequence Gap Detection:**
   - Fixed `book.snapshot_generation` (`AttributeError` risk) -> `book.sync_generation` in [`_on_deribit_depth()`](file:///E:/Insiderview-Desktop/backend/app/market_data/__init__.py#L4311).
   - Forwarded `prevChangeId` and `depthType` in [`deribit/ws.py`](file:///E:/Insiderview-Desktop/backend/app/market_data/deribit/ws.py#L205-L217); mismatched `prevChangeId` marks book `RESYNCING` and schedules snapshot resync.
2. **Deribit Time & Sales REST Seeding:**
   - Fixed `record_trade(..., provenance=...)` (`TypeError`) -> `source="DERIBIT_FUTURES_REST"` in [`get_timesales_data()`](file:///E:/Insiderview-Desktop/backend/app/market_data/__init__.py#L5835).
3. **Binance Connection-Level Disconnect Recovery:**
   - Fixed `_on_binance_feed_interruption` (`instrument_id=None` `TRANSPORT_DISCONNECT`) silently returning without fan-out or recovery in [`backend/app/market_data/__init__.py`](file:///E:/Insiderview-Desktop/backend/app/market_data/__init__.py#L3785-L3880). Now fans out across all `binance_spot_ws._subscriptions`, calls `candle_engine.mark_series_reconnect_gap()` and `footprint_engine.mark_reconnect_gap()` (`DEGRADED_DISCONNECT_GAP` rather than mislabeling overflow), and schedules per-instrument REST aggTrades recovery.
4. **Electron WebSocket Overflow Cursor, Deferred Alert ACK, Crash Recovery & IPC Allowlist:**
   - Computed `resumeBeforeOverflowSeq = missedSeqStart > 0 ? missedSeqStart - 1 : this.lastWsSeq` BEFORE advancing `this.lastWsSeq = incomingSeq` in [`electron/backend-supervisor.ts`](file:///E:/Insiderview-Desktop/electron/backend-supervisor.ts#L1981-L1997).
   - Removed premature auto-ACK in `ws.onmessage`; added `confirmAlertDelivery(alertId, seq)` -> `stream:confirm-alert-delivery` IPC invoked in [`src/App.tsx`](file:///E:/Insiderview-Desktop/src/App.tsx) after `addUnifiedAlert()`.
   - Added 15s `startMainHealthMonitor()` and bounded 3-attempt `scheduleUnexpectedCrashRecovery()` cleaned up on `stop()`.
   - Added `'DERIBIT'`, `'STOCK'`, `'INDEX'`, `'OPTIONS'` to `instruments:list` IPC validation in [`electron/ipc-handlers.ts`](file:///E:/Insiderview-Desktop/electron/ipc-handlers.ts) and `"OPTIONS"` / `"DERIBIT"` support in [`DatabaseManager.list_instruments()`](file:///E:/Insiderview-Desktop/backend/app/db/__init__.py#L2645-L2688) & [`get_instrument_by_id_or_symbol()`](file:///E:/Insiderview-Desktop/backend/app/db/__init__.py#L2534-L2552).
5. **Secondary Chart Slot Isolation & Short-Window Cache Pollution Guard:**
   - Removed `updateActiveTabInfo({ timeframe: tf })` cross-tab mutation in [`SecondaryChartSlot.tsx`](file:///E:/Insiderview-Desktop/src/components/chart/SecondaryChartSlot.tsx); decoupled `slotIndex` / `isDark` from mount/stream `useEffect` dependencies (theme handled via `chart.applyOptions`), and routed initial fetch via `historicalDataManager.loadInitialWindow`.
   - Guarded [`backendClient.fetchCandles()`](file:///E:/Insiderview-Desktop/src/services/backend-client.ts#L381-L390) L1 LRU hits with `entry.candles.length >= requestedLimit || entry.hasMoreBefore === false || entry.requestedLimit >= requestedLimit` so `150`-bar secondary loads cannot truncate `350`-bar workspace loads when more history exists.

---

## 4. Verification Results (All Run After Final Code Edits)

| Verification Check | Scope | Result |
|---|---|---|
| `backend\.venv\Scripts\pytest.exe backend/tests -q --tb=short` | Full backend suite (incl. new [`test_wave3_phase_a_remediation.py`](file:///E:/Insiderview-Desktop/backend/tests/test_wave3_phase_a_remediation.py)) | **802 passed, 0 failed** (67.68s) |
| `npm.cmd run typecheck` | App + Electron TypeScript | **PASS (`0` errors)** |
| `npx.cmd vitest run --maxWorkers=2` | Full frontend suite (incl. new [`Wave3PhaseARemediation.test.tsx`](file:///E:/Insiderview-Desktop/src/test/Wave3PhaseARemediation.test.tsx)) | **103 test files passed, 890 tests passed, 0 failed** (136.27s) |
| `verify_scope_clone.py` *(temp isolated `sqlite3.backup`)* | Live `market.sqlite3` (`1.54 GiB`, `2,828,768` candles) non-destructive migration & catalog sync | **PASS** (`0` deleted candles; `OPTIONS` schema upgraded; exact locked counts) |
| `npm run build` + `npm run build:backend` + `electron-builder --win --dir` | Production Vite bundle + PyInstaller sidecar + unpacked Electron EXE | **PASS** (`release/win-unpacked/Insiderview Desktop.exe`) |
| Packaged EXE CDP smoke test *(isolated `APPDATA` sandbox)* | Startup rendering + `window.insiderview.instruments.list({ activeOnly: true })` | **PASS** (`hasRecovery: false`, `runtimeExceptions: []`, `totalActive: 284`) |
