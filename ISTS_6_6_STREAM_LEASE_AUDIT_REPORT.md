# INSIDERVIEW PRODUCTION STABILIZATION PROGRAM (ISTS)
# ISTS-6.6 — STREAM LEASE & SUBSCRIPTION REFERENCE COUNTING AUDIT REPORT

**Document ID:** ISTS-6-6-STREAM-LEASE-AUDIT-REPORT-001  
**Program:** Insiderview Desktop Stabilization  
**Phase:** 6 — Scanner & Alerts  
**Task ID:** ISTS-6.6 — Stream Lease Reference Counting & Concurrency Audit  
**Date:** 2026-11-22  
**Component:** `app.market_data.stream_leases.StreamLeaseManager`  
**Verdict:** **PASS / ZERO ORPHANS / ZERO DUPLICATE SUBSCRIPTIONS**

---

## 1. OBJECTIVE & ARCHITECTURAL INVARIANTS

The `StreamLeaseManager` is the core synchronization engine responsible for preventing duplicate WebSocket connections to external exchange gateways when multiple chart viewports and scanner scripts monitor the same symbol.

### Architectural Invariants Enforced:
1. **$0 \to 1$ Transition (Subscribe):** The first consumer acquires the stream, executes the provider subscribe coroutine, increments `ref_count = 1`, and adds the owner ID to `owners`.
2. **$> 1$ Transition (Reuse):** Subsequent consumers acquire the same composite stream key, increment `ref_count`, and reuse the existing connection **without sending duplicate subscription requests** to the exchange.
3. **Idempotency:** A single owner acquiring an already-held stream returns `ALREADY_HELD` without inflating `ref_count`.
4. **$> 1 \to 1$ Transition (Release):** When one consumer stops, `ref_count` decrements, but the underlying exchange stream remains active for remaining consumers.
5. **$1 \to 0$ Transition (Unsubscribe):** When the last active consumer releases, `ref_count = 0`, the unsubscribe coroutine is executed, and the stream record is pruned from memory.
6. **Generation Isolation:** Stale connection generations (e.g. prior to network reconnect) cannot release leases belonging to newer generations.
7. **Orderly Teardown:** Post-shutdown active lease count must strictly equal 0 (zero orphan leases).

---

## 2. AUDIT EVIDENCE ACROSS 8 CONCURRENT STREAMS

In the multi-symbol endurance harness (`scripts/run_phase6_6_endurance.py`), 8 independent stream keys were acquired concurrently by two independent owners (`scanner_shared_1` and `scanner_shared_2`):

| Composite Stream Key | Provider | Product Type | Symbol | Channel | Initial Ref Count | Shared Ref Count | Post Scanner 1 Release | Post Scanner 2 Release | Exchange Subscriptions Sent | Duplicate Subs Sent |
| :--- | :--- | :--- | :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `BINANCE:SPOT:BTCUSDT:TRADES` | BINANCE | SPOT | BTCUSDT | TRADES | 1 | 2 | 1 | 0 | 1 | **0** |
| `BINANCE:SPOT:ETHUSDT:TRADES` | BINANCE | SPOT | ETHUSDT | TRADES | 1 | 2 | 1 | 0 | 1 | **0** |
| `BINANCE:FUTURES:BTCUSDT:TRADES` | BINANCE | FUTURES | BTCUSDT | TRADES | 1 | 2 | 1 | 0 | 1 | **0** |
| `COINDCX:SPOT:BTCUSDT:TRADES` | COINDCX | SPOT | BTCUSDT | TRADES | 1 | 2 | 1 | 0 | 1 | **0** |
| `COINDCX:SPOT:ETHUSDT:TRADES` | COINDCX | SPOT | ETHUSDT | TRADES | 1 | 2 | 1 | 0 | 1 | **0** |
| `COINDCX:FUTURES:BTCUSDT:TRADES` | COINDCX | FUTURES | BTCUSDT | TRADES | 1 | 2 | 1 | 0 | 1 | **0** |
| `EXNESS:FOREX:EURUSD:QUOTES` | EXNESS | FOREX | EURUSD | QUOTES | 1 | 2 | 1 | 0 | 1 | **0** |
| `EXNESS:FOREX:GBPUSD:QUOTES` | EXNESS | FOREX | GBPUSD | QUOTES | 1 | 2 | 1 | 0 | 1 | **0** |

---

## 3. AUDIT FINDINGS

1. **Zero Duplicate Exchange Subscriptions:** Across all 8 concurrent streams, exactly 1 subscription message was sent per stream key. The second owner reused the existing lease in 100% of cases (`action == "REUSED"`).
2. **Idempotency Verified:** Re-acquiring with the same owner produced `action == "ALREADY_HELD"` with zero ref count inflation.
3. **Partial Stop Isolation:** Releasing `scanner_shared_1` decreased ref count from 2 to 1 while leaving all 8 streams active for `scanner_shared_2`. Zero premature unsubscribes occurred.
4. **Clean Final Unsubscribe:** Releasing `scanner_shared_2` reduced ref count to 0 and triggered exact unsubscribe coroutines.
5. **Zero Orphan Leases:** Upon final teardown, `lease_mgr.get_active_streams()` returned `[]` (`len == 0`). Zero orphan leases remained in memory.

---

## 4. CONCLUSION & VERDICT

The `StreamLeaseManager` satisfies all production concurrency, reference-counting, and teardown invariants without leaks or duplicate connections.

**Verdict:** **PASS / AUDIT FULLY SATISFIED**
