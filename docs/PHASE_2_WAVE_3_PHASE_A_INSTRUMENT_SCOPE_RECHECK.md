# INSIDERVIEW DESKTOP — PHASE 2, WAVE 3: PHASE A INSTRUMENT SCOPE RECHECK

**Execution Mode:** Strict READ-ONLY Verification on Live Packaged EXE (`Sandbox 1` + `Sandbox 2` `sqlite3.backup()` Production Clone)  
**Overall Project Baseline:** **46% — FROZEN**

---

## 1. Provider-Wise Scope Recheck Comparison

| Provider / Product | Expected Locked Scope | `Sandbox 1` Clean EXE Initial | `Sandbox 1` After Live `/instruments/refresh` | `Sandbox 2` Cloned `1.54 GiB` DB BEFORE -> AFTER | Match Status |
|---|---|---|---|---|---|
| **Exness (`EXNESS_API:FOREX`)** | Unchanged (`32`) | `32` | `32` (`FOREX: 32`) | `32` -> **`32`** | **EXACT MATCH** |
| **Binance Spot (`BINANCE:SPOT`)** | Unchanged (`23`) | `23` | `23` (`SPOT: 23`) | `23` -> **`23`** | **EXACT MATCH** |
| **Binance Futures (`BINANCE:FUTURES`)** | Disabled (`0` active) | `0` | `0` | `0` -> **`0`** *(22 `is_active=0` preserved)* | **EXACT MATCH** |
| **Binance Options (`BINANCE:OPTIONS`)** | Disabled (`0` active) | `0` | `0` | `0` -> **`0`** | **EXACT MATCH** |
| **Deribit Futures (`DERIBIT:FUTURES`)** | Unchanged (`2`: `BTC-PERPETUAL`, `ETH-PERPETUAL`) | `2` | `2` (`FUTURES: 155` = `153` FYERS + `2` DERIBIT) | `2` -> **`2`** | **EXACT MATCH** |
| **Deribit Options (`DERIBIT:OPTIONS`)** | Dynamically matched to active Binance Spot count (`23`), valid single-leg non-expired, `0` duplicates, no fabrication | `23` (`deribitOptDupCheck: 0`) | `23` (`OPTIONS: 23`, `errors: []`) | `0` -> **`23`** | **EXACT MATCH** *(live Deribit v2 `shortfall=0`)* |
| **NSE / FYERS Stocks (`FYERS:STOCK`)** | Exact `50` official NIFTY 50 constituents (`ind_nifty50list.csv`), non-destructive deactivation of extras | `50` | `50` (`STOCK: 50`) | `3,598` -> **`50`** *(`3,548` `is_active=0`)* | **EXACT MATCH** |
| **NSE / FYERS Index (`FYERS:INDEX`)** | `1` (`NIFTY 50`) | `1` | `1` (`INDEX: 1`) | `132` -> **`1`** | **EXACT MATCH** |
| **NSE / FYERS Futures (`FYERS:FUTURES`)** | Eligible NIFTY 50 + `NIFTY` Futures (`153`) | `153` | `153` | `669` -> **`153`** | **EXACT MATCH** |
| **NSE / FYERS Options Strike Search** | Scoped to NIFTY 50 + `NIFTY` (`BANKNIFTY` excluded = `0`) | `NIFTY: 10`, `RELIANCE: 10`, `BANKNIFTY: 0` | Same | Verified via IPC | **EXACT MATCH** |
| **Total Active Instruments** | **`284`** | **`284`** | **`284`** | `4,456` -> **`284`** *(after `_bg_discovery`)* | **EXACT MATCH** |

---

## 2. Database Integrity & Non-Destructive Verification

- **SQLite Schema Check (`Sandbox 1` & `Sandbox 2`):** `hasOptionsCheck: true`, `journalMode: "wal"`, `foreignKeys: true`, `schemaVersion: "6"`.
- **Duplicate Check (`Sandbox 1` & `Sandbox 2`):** `SELECT COUNT(*) - COUNT(DISTINCT UPPER(symbol))` on active `DERIBIT:OPTIONS` returned **`0`**.
- **Deribit Options Shortfall Non-Fabrication Check:** Verified in controlled harness (`test_wave3_phase_a_remediation.py`): when only `5` eligible options exist vs dynamic `target_count = 23`, discovery and DB sync store **`5`** (`selectedCount: 5`, `shortfall: 18`) with zero synthetic/duplicate contracts.
- **Cloned Production DB (`Sandbox 2`) Non-Destructive Lock Check:** All `3,548` out-of-scope FYERS equity rows were transitioned cleanly to `is_active = 0` without deleting any FYERS catalog row (`0` scope-lock candle deletions; `-141` candle delta in live server run was independently traced to [`server.py`](file:///E:/Insiderview-Desktop/backend/app/server.py#L65-L89)'s 10s scheduled `prune_candle_retention(retention_days=90)` loop).
- **Production Database Safety:** `%APPDATA%\InsiderviewDesktop\data\market.sqlite3` was never modified by any verification sandbox.
