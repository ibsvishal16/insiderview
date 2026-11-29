# INSIDERVIEW PRODUCTION STABILIZATION PROGRAM (ISTS)
# ISTS-6.6C — SHUTDOWN, TEARDOWN & RECOVERY REPORT

**Document ID:** ISTS-6-6C-SHUTDOWN-RECOVERY-REPORT-001  
**Program:** Insiderview Desktop Stabilization  
**Task ID:** ISTS-6.6C — Fresh Four-Hour Endurance Run & Final Phase 6 Closure  
**Phase:** 6 — Scanner & Alerts  
**Date:** 2026-11-22  

---

## 1. CONTROLLED FAULT-INJECTION SPECIFICATION

The four-hour harness incorporates 5 scheduled fault-injection intervals designed to verify self-healing recovery without silent data corruption:

| Interval | Elapsed Wall-Clock | Injection Type | Target Subsystem | Expected Recovery Behavior |
| :---: | :---: | :--- | :--- | :--- |
| **60** | Minute 60 (3,600s) | Binance Order-Book Sequence Gap | `RestingLiquidityWallEngine` | Invalidate level cache, request depth snapshot, advance generation counter. |
| **120** | Minute 120 (7,200s)| Stale Feed Watchdog Trigger | Feed Watchdog | Flag stale stream, notify UI HUD, resume normal operation upon fresh tick. |
| **180** | Minute 180 (10,800s)| Duplicate Trade Replay Burst | Trade Deduplication Engine | Filter duplicate trade IDs via bounded LRU cache, suppress redundant alerts. |
| **210** | Minute 210 (12,600s)| SQLite WAL Lock / Busy Retry | `DatabaseManager` | Exponential backoff retry with jitter, commit without transaction loss. |
| **240** | Minute 240 (14,400s)| Orderly Teardown | `StreamLeaseManager` | Release scanner leases, release chart leases, verify zero orphan leases. |

---

## 2. SHUTDOWN & CLEANUP VERIFICATION

The shutdown protocol enforces:
1. Cease new ingress generation.
2. Complete in-flight batch persistence.
3. Release all stream leases sequentially by workspace identity.
4. Execute `PRAGMA wal_checkpoint(TRUNCATE)` to flush WAL log to main database.
5. Close database connection pool cleanly.
6. Verify 0 residual leases and 0 orphan background tasks.
