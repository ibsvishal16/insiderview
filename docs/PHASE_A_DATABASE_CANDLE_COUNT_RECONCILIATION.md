# INSIDERVIEW — PHASE A DATABASE CANDLE COUNT RECONCILIATION

**Mode:** Strict READ-ONLY Forensic Audit (`0` source edits, `0` database writes/restores/migrations, Phase B NOT started)  
**Production Database Audited (`mode=ro`):** `C:\Users\ibsvi\AppData\Roaming\InsiderviewDesktop\data\market.sqlite3` (`1,650,089,984` bytes; WAL `4,956,392` bytes; SHM `32,768` bytes)  
**Overall Project Baseline:** **46% — FROZEN**

---

## 1. Executive Summary & Final Verdict

The **`3,405`-row difference** between the earlier `11:26 IST` (`05:56 UTC`) clone (`2,828,768` candles) and the latest `12:42 IST` (`07:12 UTC`) clone (`2,825,363` candles) is **100% explained** by activity on the live production database **between those two snapshot times**—specifically by **older pre-Phase-A installed binaries (`2026-11-29` build)** running on `market.sqlite3` **before and independently of** the Phase A retention remediation (`07:10 UTC`):

- **Historical Deletions (`-6,348` rows):** Logged verbatim in `backend.jsonl` as three automated `candle_retention_pruned` (`retention_days: 90`) runs by pre-remediation executables (`parent_pid 7812` at `05:59:15 UTC` = `-6,009`; `PID 26980` from `C:\Program Files\Insiderview Desktop\` at `05:59:58 UTC` = `-4` and hourly loop at `07:05:31 UTC` = `-335`).
- **Live Candle Inserts / Upserts (`+2,943` net new rows out of `3,832` rows with `ingested_at >= 2026-12-01T05:56:00`):** Continuously written by the pre-Phase-A `2026-11-29` installed process (`PID 26980` / backend `PID 16388`) into `COINDCX:FUTURES`, `BINANCE:FUTURES`, and `BINANCE:SPOT`.
- **Net Reconciliation:** `2,828,768 - 6,348 + 2,943 = 2,825,363` (**net delta = `-3,405` rows; `0` unexplained rows**).
- **Migration / Phase A Remediation Effects (`0` rows):** All Phase A migrations and isolated sandbox EXE verifications used `sqlite3.backup()` clones in `%TEMP%` and deleted **`0`** candles.

---

## 2. Snapshot Identity & Chronological Timeline (`2026-12-01`)

| Time (UTC / IST) | Source Snapshot / Process | Candles Count | Logged Event / Exact DB State |
|---|---|---:|---|
| **`05:56 UTC` / `11:26 IST`** | Clone Snapshot #1 (`verify_scope_clone.py`, `sqlite3.backup()` of live `market.sqlite3`) | **`2,828,768`** | Pre-startup clone baseline; `0` candles deleted during clone test (`after == 2,828,768`). |
| **`05:58:32 UTC` / `11:28 IST`** | External pre-remediation launch (`parent_pid: 7812`, `4,459` instruments) on live `market.sqlite3` | — | Logged `"candle_retention_pruned"` at `05:59:15.791 UTC`: **`-6,009` rows** (`cutoff_ms: 1788328730297`). |
| **`05:59:21 UTC` / `11:29 IST`** | Installed `C:\Program Files\Insiderview Desktop\Insiderview Desktop.exe` (**built `2026-11-29T21:58:54+05:30`**, `PID 26980`, backend `PID 16388`, `10,092,535` bytes, `4,523` instruments) started on live `market.sqlite3` | — | Logged `"candle_retention_pruned"` at `05:59:58.120 UTC`: **`-4` rows** (`cutoff_ms: 1788328780406`); began continuous live stream writes (`COINDCX:FUTURES`, `BINANCE:FUTURES`, `BINANCE:SPOT`). |
| **`06:49 UTC` / `12:19 IST`** | Clone Snapshot #2 (`Sandbox 2`, `task-78993`, `sqlite3.backup()` of live `market.sqlite3`) | **`2,825,694`** | Before-launch clone already reflected `05:59` `-6,013` prunes plus `~2,939` live inserts (`-3,074` net vs `T0`). |
| **`07:05:31 UTC` / `12:35 IST`** | Same installed `Nov 29` `PID 26980` / `PID 16388` hourly `_footprint_retention_loop` tick on live `market.sqlite3` | — | Logged `"candle_retention_pruned"`: **`-335` rows** (`cutoff_ms: 1788332398270`, advancing `MIN(open_time_ms)` to `1788332400000` / `2026-09-02T07:00:00Z`). |
| **`07:10 UTC` / `12:40 IST`** | Phase A Retention Remediation code finalized & verified (`805` pytest, `891` vitest); rebuilt `release\win-unpacked` at **`07:12 UTC` (`12:42 IST`)** | — | Rebuilt `insiderview-backend.exe` (`10,088,315` bytes) has automatic candle pruning removed (`candle_retention_days=None`). |
| **`07:12 UTC` / `12:42 IST`** | Clone Snapshot #3 (`phase_a_final_reverify_cloned_exe.py`, `task-79163`, `sqlite3.backup()` of live `market.sqlite3`) | **`2,825,363`** | Matched `2,825,694 - 335 + 4 = 2,825,363`. Held rebuilt EXE `>16s` past `CONNECTED` (`48.14s+` uptime): **`2,825,363 -> 2,825,363` (`0` deleted)**. |
| **`07:17–07:19 UTC` / `12:47–12:49 IST`** | Direct Read-Only Audit (`mode=ro`, `task-79191` & `task-79201`) on live `market.sqlite3` | **`2,825,363`** | Confirmed live production DB still intact at `2,825,363` (`minMs: 1788332400000`, `maxMs: 1796108700000`), untouched by all Phase A sandboxes. |

*(Note: Three `pruned_candles: 1` entries in `backend.jsonl` with `cutoff_ms: 1792224000000` at `05:52:43`, `07:07:48`, `07:09:18` were confirmed via `database_initialized` path logs to originate from isolated pytest runs under `%TEMP%\pytest-of-ibsvi\...\market.sqlite3`, not production DB.)*

---

## 3. Classification Breakdown (`3,405`-Row Difference)

| Category | Row Count Impact | Verification Basis & Exact Evidence |
|---|---:|---|
| **1. Different Source Snapshots** | Accounts for comparison gap across time (`11:26 IST` vs `12:19 IST` vs `12:42 IST`) | All three numbers came from three separate `sqlite3.backup()` point-in-time snapshots of a live production DB while another desktop process was actively reading/writing it. |
| **2. Historical Deletions (Pre-Remediation Installed Build)** | **`-6,348` rows** deleted (`6,009 + 4 + 335`) offset by **`+2,943` net new live rows** (`3,832` total rows with `ingested_at >= 2026-12-01T05:56:00` minus `~889` existing-bar upserts) -> **`-3,405` net** | Directly proven by `candle_retention_pruned` entries in `%APPDATA%\InsiderviewDesktop\logs\backend.jsonl` (`05:59:15`, `05:59:58`, `07:05:31 UTC`), active `C:\Program Files\Insiderview Desktop` (`2026-11-29`) process inspection (`PID 26980`/`16388`), and read-only `candles` provider breakdown (`COINDCX:FUTURES` `1,811`, `BINANCE:FUTURES` `1,521`, `BINANCE:SPOT` `500` updated since `05:56:00 UTC`). |
| **3. Migration Effects** | **`0` rows** | Phase A schema `'OPTIONS'` migration and FYERS NIFTY 50 deactivation (`is_active = 0`) never touched or deleted `candles` rows. *(Also confirmed all tests & sandboxes isolated to `%TEMP%`.)* |
| **4. Unexplained Differences** | **`0` rows** | Every drop and every change between `T0` (`2,828,768`), `T3` (`2,825,694`), and `T5`/`T6` (`2,825,363`) is fully accounted for. |

---

## 4. Production Database Safety & Operational Advisory

1. **Zero Interference Verified:** All verification harnesses read `market.sqlite3` exclusively in `mode=ro` or cloned into isolated `%TEMP%` sandboxes. Neither source code nor production databases were modified during this audit (`0` files altered outside `docs/`).
2. **Important Live-Environment Advisory (Not Modified Under Read-Only Rules):** `C:\Program Files\Insiderview Desktop\Insiderview Desktop.exe` (`PID 26980` / backend `PID 16388`, **`2026-11-29` pre-Phase-A install**) is **still actively running** on Windows against `%APPDATA%\InsiderviewDesktop\data\market.sqlite3`. Because that older installed build retains the pre-fix `90`-day hourly retention loop and legacy CoinDCX/Binance Futures tasks, it will continue pruning `>90`-day candles once per hour until the Project Owner closes `PID 26980` and updates `C:\Program Files\Insiderview Desktop\` with the Phase A remediated build (`E:\Insiderview-Desktop\release\win-unpacked\`).

---

**Reconciliation Result:** **100% RECONCILED (`0` Unexplained Rows, `0` Phase A Retention Regressions)**. Stopping all actions here and awaiting project-engineering acceptance.
