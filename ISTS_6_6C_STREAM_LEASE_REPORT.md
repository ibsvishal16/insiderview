# INSIDERVIEW PRODUCTION STABILIZATION PROGRAM (ISTS)
# ISTS-6.6C — SHARED STREAM LEASING & WORKSPACE CONCURRENCY REPORT

**Document ID:** ISTS-6-6C-STREAM-LEASE-REPORT-001  
**Program:** Insiderview Desktop Stabilization  
**Task ID:** ISTS-6.6C — Fresh Four-Hour Endurance Run & Final Phase 6 Closure  
**Phase:** 6 — Scanner & Alerts  
**Date:** 2026-11-22  

---

## 1. SHARED STREAM LEASE SPECIFICATION & GUARANTEES

The stream leasing subsystem (`StreamLeaseManager`) arbitrates market data stream subscriptions across multiple concurrent consumers (`scanner_workspace`, `chart_workspace`, background engines):

1. **Reference Counting Lifecycle:**
   - First consumer acquisition: State transitions $0 \to 1$, triggers physical exchange WebSocket subscription (`action="CREATED"`).
   - Second consumer acquisition: State transitions $1 \to 2$, reuses existing physical socket connection (`action="REUSED"`).
   - First consumer release: State transitions $2 \to 1$, physical stream remains open and uninterrupted for remaining consumer (`action="RELEASED"`).
   - Final consumer release: State transitions $1 \to 0$, triggers exchange unsubscription and resource teardown (`action="CLOSED"`).
2. **Zero Duplicate Subscription Invariance:**
   - At no point during concurrent workspace execution may more than 1 physical connection exist per canonical stream.
3. **Zero Orphan Invariance:**
   - Upon session termination or application shutdown, all stream reference counts must return strictly to 0.

---

## 2. PRE-RUN LEASE LIFECYCLE AUDIT

During preflight testing of the ISTS-6.6C harness:
- **Streams Initialized:** 8 canonical streams across 5 provider domains:
  - `BINANCE:SPOT:BTCUSDT`, `BINANCE:SPOT:ETHUSDT`, `BINANCE:FUTURES:BTCUSDT`
  - `COINDCX:SPOT:BTCUSDT`, `COINDCX:SPOT:ETHUSDT`, `COINDCX:FUTURES:BTCUSDT`
  - `EXNESS:FOREX:EURUSD`, `EXNESS:FOREX:GBPUSD`
- **Consumer 1 (`scanner_workspace`):** Acquired 8 leases ($0 \to 1$).
- **Consumer 2 (`chart_workspace`):** Acquired 8 leases ($1 \to 2$). All returned `REUSED`.
- **Teardown Phase 1:** `scanner_workspace` released all 8 leases ($2 \to 1$). Active streams remained 8.
- **Teardown Phase 2:** `chart_workspace` released all 8 leases ($1 \to 0$). Active streams reached exactly 0.
- **Orphan Leases:** Exactly 0.
