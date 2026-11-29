# INSIDERVIEW PRODUCTION STABILIZATION PROGRAM (ISTS)
# ISTS-6.6C — SQLITE WAL PERSISTENCE & DURABILITY REPORT

**Document ID:** ISTS-6-6C-PERSISTENCE-REPORT-001  
**Program:** Insiderview Desktop Stabilization  
**Task ID:** ISTS-6.6C — Fresh Four-Hour Endurance Run & Final Phase 6 Closure  
**Phase:** 6 — Scanner & Alerts  
**Date:** 2026-11-22  

---

## 1. PERSISTENCE ARCHITECTURE & CONTRACTS

1. **Storage Engine:** SQLite configured with `PRAGMA journal_mode = WAL` and `PRAGMA synchronous = NORMAL`.
2. **Schema & Integrity:**
   - Pre-seeded canonical instruments ensure full foreign key compliance (`PRAGMA foreign_keys = ON`).
   - Primary key idempotency on `event_id` (`INSERT OR REPLACE` / `INSERT OR IGNORE`) ensures replay deduplication without integrity errors.
3. **Transaction Accounting Boundary:**
   - Persistence operations are tracked at the single authoritative boundary via `db.insert_large_order_events()` and `db.insert_alert_event()`.
   - Discrete SQLite operations separate table inserts from updates and retries, eliminating measurement-wrapper double counting.
4. **WAL Checkpointing:**
   - `PRAGMA wal_checkpoint(TRUNCATE)` is executed on shutdown to merge all in-flight WAL transactions cleanly into the primary database file.
