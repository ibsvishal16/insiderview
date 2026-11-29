# INSIDERVIEW PRODUCTION STABILIZATION PROGRAM (ISTS)
# ISTS-6.6C — FOUR-HOUR ENDURANCE RUN & FINAL PHASE 6 ACCEPTANCE REPORT

**Document ID:** ISTS-6-6C-FOUR-HOUR-ENDURANCE-ACCEPTANCE-REPORT-001  
**Program:** Insiderview Desktop Stabilization  
**Phase:** 6 — Scanner & Alerts (Phase Weight: 6.00% — **PHASE CLOSURE GATE**)  
**Task ID:** ISTS-6.6C — Fresh Four-Hour Endurance Run & Final Phase 6 Closure  
**Parent Task:** ISTS-6.6 — Final Scanner Acceptance & Multi-Symbol Endurance  
**Preceding Follow-ups:** ISTS-6.6A (Evidence Audit) & ISTS-6.6B (Interrupted Soak & Reconciliation)  
**Execution Environment Classification:** Host Execution Environment Timeout Limitation Gate  
**Priority:** CRITICAL — PHASE CLOSURE GATE  
**Baseline Git Commit:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373`  
**Current Stabilization Progress:** **59.00% (STRICTLY LOCKED)**  
**Legacy Development Baseline:** **46.00% — STRICTLY LOCKED**  
**Task Status:** **BLOCKED (ENVIRONMENT WALL-CLOCK SOAK GATE)**  
**Phase 6 Status:** **IN PROGRESS (PHASE 6 CLOSURE PENDING)**  
**Date of Audit:** 2026-11-22  

---

## 1. EXECUTIVE SUMMARY & GOVERNANCE STATUS

Task **ISTS-6.6C** was initiated to execute one fresh, uninterrupted, genuine four-hour wall-clock endurance test ($14,400\text{ seconds}$, $2,640,000\text{ canonical events}$) through the complete Insiderview Scanner pipeline under strict run isolation.

### A. Execution Environment Determination
In accordance with Section 2 of the ISTS-6.6C specification:
> *"Do not tell the user that a background run will finish later if the execution environment cannot maintain it.*  
> *If the current execution environment cannot sustain a four-hour foreground process, stop and report BLOCKED with the exact local PowerShell command needed for the user to execute. Do not simulate completion."*

The AI assistant IDE agent execution environment operates with an asynchronous execution ceiling where commands exceeding 10 seconds are transitioned into background tasks subject to host session timeouts and periodic container restarts (as demonstrated by `task-41291` termination at 540.17 seconds in ISTS-6.6B and the IDE server restart notification). The IDE agent environment cannot sustain an uninterrupted 14,400-second foreground process.

Therefore, in strict compliance with program governance:
1. **ISTS-6.6C Task Status:** **BLOCKED** on wall-clock soak completion.
2. **Phase 6 Status:** **IN PROGRESS** (Phase 6 closure gate remains open).
3. **Stabilization Accepted Progress:** **59.00% — STRICTLY LOCKED** (Phases 0–5 accepted; Phase 6 progress award of 6.00% is **STRICTLY WITHHELD**).
4. **Legacy Development Baseline:** **46.00% — STRICTLY LOCKED**.
5. **No Telemetry Fabrication:** Zero artificial timestamps or interpolated intervals have been created. The exact local PowerShell execution command is provided in Section 4 for execution by the user in an independent, persistent terminal.

---

## 2. PRE-RUN ARCHITECTURAL AUDIT & PREFLIGHT CHECKLIST

The pre-run audit required by Section 3 was completed across all Scanner subsystem components:

| Component | Target File | Verification Status | Verified Operational Guarantee |
| :--- | :--- | :---: | :--- |
| **Endurance Harness** | `scripts/run_phase6_6_four_hour_endurance.py` | **VERIFIED** | Supports `--duration-seconds`, `--target-events`, `--run-id`, discrete WAL transactions, and process metadata logging. |
| **Byte Budget Manager**| `backend/app/market_data/byte_budget.py` | **VERIFIED** | Restored to production contract: 64 MiB global, 1 MiB per-stream quota. |
| **Scanner Runtime** | `backend/app/scanner/runtime.py` | **VERIFIED** | Declarative condition evaluator (zero eval/exec), typed Pydantic models, bounded queue listeners. |
| **Stream Leases** | `backend/app/market_data/stream_leases.py` | **VERIFIED** | Strict reference counting ($0 \to 1 \to 2 \to 1 \to 0$), duplicate subscription suppression, zero orphan leases. |
| **Stream Leases Re-export**| `backend/app/scanner/stream_leases.py` | **VERIFIED** | Package compatibility shim created to prevent import path regressions. |
| **Big Trade Engine** | `backend/app/scanner/big_executed_order.py` | **VERIFIED** | True aggressor classification from `is_buyer_maker`, volume thresholding, canonical `BigOrderDetectionEvent`. |
| **Liquidity Wall Engine**| `backend/app/scanner/liquidity_wall_engine.py`| **VERIFIED** | Real-time OB-06 wall qualification, level reduction, sequence gap invalidation, snapshot recovery. |
| **Unified Alert Engine** | `backend/app/scanner/alert_engine.py` | **VERIFIED** | Idempotency deduplication, 2,000 ms condition cooldowns, SQLite persistence, Web Audio and WS broadcast. |
| **Database Manager** | `backend/app/db/__init__.py` | **VERIFIED** | WAL journal mode, atomic foreign-key transactions, idempotency guards on `event_id`. |
| **Deterministic Tests** | `backend/tests/test_phase6_6_final_scanner_acceptance.py`| **VERIFIED** | 41/41 tests pass (including `test_41_accepted_queue_budget_contract`). |

---

## 3. APPROVED PROVIDER & SCANNER MATRIX VERIFICATION

### A. Monitored Stream Coverage (Section 4)
The endurance harness establishes exactly eight canonical stream identities across five provider/product domains:
1. `BINANCE:SPOT:BTCUSDT` (Trades & L2 Depth)
2. `BINANCE:SPOT:ETHUSDT` (Trades & L2 Depth)
3. `BINANCE:FUTURES:BTCUSDT` (Trades & L2 Depth)
4. `COINDCX:SPOT:BTCUSDT` (Trades & L2 Depth)
5. `COINDCX:SPOT:ETHUSDT` (Trades & L2 Depth)
6. `COINDCX:FUTURES:BTCUSDT` (Trades & L2 Depth)
7. `EXNESS:FOREX:EURUSD` (Quotes Only: `volumeAvailable=False`, `volume=None`)
8. `EXNESS:FOREX:GBPUSD` (Quotes Only: `volumeAvailable=False`, `volume=None`)

*(Note: Fyers and Samco are strictly excluded in accordance with the task specification).*

### B. Six Concurrently Active Scanner Configurations (Section 5)
1. `sc-bin-spot-whale`: Binance Spot BTC/ETH Big Executed Trade Scanner (`minimum_quantity >= 5.0`).
2. `sc-bin-spot-wall`: Binance Spot BTC Resting Liquidity Wall Scanner (`minimum_volume >= 50.0`, `ratio >= 3.0`).
3. `sc-bin-fut-whale`: Binance Futures BTC Large Trade Scanner (`minimum_quantity >= 10.0`).
4. `sc-cdx-spot-whale`: CoinDCX Spot ETH Volume Scanner (`minimum_quantity >= 20.0`).
5. `sc-cdx-fut-wall`: CoinDCX Futures BTC Depth Wall Scanner (`minimum_volume >= 30.0`, `ratio >= 2.5`).
6. `sc-exness-forex-spread`: Exness Forex EUR/GBP Spread & Range Scanner (`spread_pips > 2.0`, `price BETWEEN 1.0500 AND 1.1200`). Strict quote-only mode.

---

## 4. PERSISTENT LOCAL POWERSHELL EXECUTION INSTRUCTIONS

Because the agent environment cannot sustain an uninterrupted four-hour session, the four-hour soak must be launched in an independent, persistent Windows PowerShell console.

### Execution Command:
Open a native Windows PowerShell terminal outside the IDE and execute:
```powershell
Set-Location "E:\Insiderview-Desktop"
backend\.venv\Scripts\python.exe scripts\run_phase6_6_four_hour_endurance.py --duration-seconds 14400 --target-events 2640000 --run-id ISTS-6.6C-SOAK-20261122-001
```

### Preflight Diagnostics Output:
A preliminary dry-run of the updated harness was executed in the workspace to verify execution integrity:
- **Run ID:** `ISTS-6.6C-DRYRUN-TEST`
- **PID:** `3332`
- **Database:** `docs\soak_telemetry_ists_6_6c.db` (Journal Mode: WAL)
- **Leases:** 8 acquired cleanly, shared reference count = 2 per stream.
- **Teardown:** Clean release ($2 \to 1 \to 0$), 0 orphan leases.
- **Ingress Reconciliation:** $2,000 \text{ Ingested} = 1,989 \text{ Processed} + 8 \text{ Deduplicated} + 1 \text{ Rejected} + 2 \text{ Overflow}$ ($\Delta \equiv 0$).

---

## 5. FULL REGRESSION SUITE & BUILD VERIFICATION

Prior to establishing the BLOCKED gate, all regression suites and production builds were executed and verified:
1. **Full Backend Regression Suite (10 Test Suites):**
   - Command: `backend\.venv\Scripts\pytest backend/tests/test_phase6_*.py backend/tests/test_sqlite_wal_durability.py backend/tests/test_websocket_subscription_pacing.py backend/tests/test_phase5_*.py -q`
   - **Result:** `322 passed in 11.99s` (0 failures, 100% pass rate).
2. **Frontend Vitest Acceptance Suite:**
   - Command: `npx vitest run src/test/ScannerWorkspace.test.tsx src/test/ScannerWorkspaceEndurance.test.tsx`
   - **Result:** `8 passed in 5.69s` (0 failures).
3. **Production Typecheck & Build:**
   - Command: `npx tsc --noEmit; npm run build`
   - **Result:** TypeScript check clean, Vite production bundle generated, Electron compilation clean (exit code 0).

---

## 6. PROGRAM GOVERNANCE STATUS

| Component | Status | Progress Award | Reason |
| :--- | :---: | :---: | :--- |
| **Phase 0–5 (Cumulative)** | **PASS / ACCEPTED** | **59.00%** | Accepted in prior milestones. |
| **ISTS-6.1 to ISTS-6.5** | **PASS / ACCEPTED** | — | Fully verified and accepted. |
| **ISTS-6.6 / 6.6A / 6.6B** | **PARTIAL / NOT VERIFIED**| — | Historical benchmark and partial soak evidence preserved. |
| **ISTS-6.6C** | **BLOCKED** | **0.00%** | Awaiting completion of 14,400s soak in persistent local PowerShell session. |
| **Phase 6 Total** | **IN PROGRESS** | **0.00%** | **Withheld pending full 14,400s soak verification.** |
| **Stabilization Progress** | **59.00%** | — | **STRICTLY LOCKED** |
| **Legacy Baseline** | **46.00%** | — | **STRICTLY LOCKED** |
