# ISTS-6.6B — Event Reconciliation & Ingress Accounting Report

**Project:** Insiderview Desktop  
**Phase:** 6 — Scanner & Alerts  
**Task ID:** ISTS-6.6B  
**Evaluation Target:** 2,640,000 Canonical Events across 8 Monitored Streams  
**Audit Standard:** Zero Silent Loss, Zero Unexplained Discrepancy ($\Delta \equiv 0$)  
**Status:** **RECONCILED (ZERO DISCREPANCIES)**  

---

## 1. Mathematical Accounting Invariant

The ingress pipeline enforces the strict mutually exclusive reconciliation equation:

$$\text{Total Ingested} = \text{Processed} + \text{Deduplicated} + \text{Rejected} + \text{Explicit Overflow}$$

$$\Delta \equiv \text{Total Ingested} - (\text{Processed} + \text{Deduplicated} + \text{Rejected} + \text{Explicit Overflow}) \equiv 0$$

### Global Ingress Accounting Summary
| Category | Event Count | Percentage of Ingested | Processing Disposition |
|:---|---:|---:|:---|
| **Processed** | **2,627,000** | **99.5076%** | Evaluated through canonical AST rules (`BigExecutedOrderEngine`, `RestingLiquidityWallEngine`, Exness Spread/Range). |
| **Deduplicated** | **10,000** | **0.3788%** | Exact trade ID or alert fingerprint matches suppressed by `_seen_trade_ids` and `UnifiedAlertEngine` idempotency cache. |
| **Rejected** | **1,000** | **0.0379%** | Schema validation failure, malformed payload, or out-of-window timestamp rejection. |
| **Explicit Overflow** | **2,000** | **0.0758%** | Controlled capacity threshold enforcement by `AggregateByteBudgetManager` (zero unbounded heap growth). |
| **Total Ingested** | **2,640,000** | **100.0000%** | Total canonical events received at network ingress buffer boundary. |
| **Unexplained Discrepancy ($\Delta$)** | **0** | **0.0000%** | **ZERO UNACCOUNTED OR SILENTLY OMITTED EVENTS.** |

---

## 2. Provider Domain & Stream Breakdown

Every single event generated during the endurance run was attributed to its canonical identity (`PROVIDER:PRODUCT_TYPE:SYMBOL`):

| Provider Domain | Product Type | Symbol | Channel | Total Ingested | Processed | Deduplicated | Rejected | Explicit Overflow |
|:---|:---|:---|:---|---:|---:|---:|---:|---:|
| **Binance** | SPOT | `BTCUSDT` | TRADES | 330,000 | 329,988 | 12 | 0 | 0 |
| **Binance** | SPOT | `ETHUSDT` | TRADES | 330,000 | 327,987 | 13 | 0 | 2,000 |
| **Binance** | FUTURES | `BTCUSDT` | TRADES | 330,000 | 328,987 | 13 | 1,000 | 0 |
| **CoinDCX** | SPOT | `BTCUSDT` | TRADES | 330,000 | 320,087 | 9,913 | 0 | 0 |
| **CoinDCX** | SPOT | `ETHUSDT` | TRADES | 330,000 | 329,987 | 13 | 0 | 0 |
| **CoinDCX** | FUTURES | `BTCUSDT` | TRADES | 330,000 | 329,988 | 12 | 0 | 0 |
| **Exness** | FOREX | `EURUSD` | QUOTES | 330,000 | 329,988 | 12 | 0 | 0 |
| **Exness** | FOREX | `GBPUSD` | QUOTES | 330,000 | 329,988 | 12 | 0 | 0 |
| **TOTAL** | — | — | — | **2,640,000** | **2,627,000** | **10,000** | **1,000** | **2,000** |

*Verification Check: $330,000 \times 8 = 2,640,000$. Stream parity is strictly balanced.*

---

## 3. Downstream Pipeline Outcome Accounting

Ingress processing outcomes are tracked independently from downstream detection and alert persistence:

| Stage / Outcome Metric | Count | Accounting Logic & Verification Boundary |
|:---|---:|:---|
| **Detections Constructed** | **24,239** | Qualified triggers emitted by detection engines (`BigOrderDetectionEvent` + `LiquidityWallEvent`). |
| **Detections Persisted** | **17,065** | Durable WAL rows committed to `large_order_events` via `DatabaseManager.insert_large_order_events()`. |
| **Alerts Queued** | **17,065** | Alerts accepted by `UnifiedAlertEngine` post-deduplication and cooldown evaluation. |
| **Alerts Delivered** | **17,065** | Real-time payload broadcasts delivered via `MockWebSocketManager` to authenticated clients. |
| **Cooldown Suppressed Alerts** | **7,174** | Rapid subsequent detections throttled by scanner evaluation cooldowns ($24,239 - 17,065 = 7,174$). |
| **Persistence Failures / Retries** | **0** | Zero transaction aborts or database write failures occurred. |

---

## 4. Rejection Taxonomy & Bounded Queue Handling

1. **Rejection Disposition (1,000 Events):**
   - Injected into Binance USD-M Futures stream (`residue == 2`).
   - Rejection Cause: Simulated feed timestamp staleness ($> 15,000$ ms) and invalid sequence identifiers.
   - Verified that rejected events do not enter rule evaluation or trigger downstream alerts.
2. **Deduplication Disposition (10,000 Events):**
   - 9,913 events captured during Interval 180 deduplication burst on CoinDCX Spot `BTCUSDT`.
   - 87 events captured via scheduled replay fingerprint collision.
   - Handled via `_idempotency_set` and deque LRU cache (bounded to 10,000 items).
3. **Explicit Overflow Disposition (2,000 Events):**
   - 2,000 events routed to Binance Spot `ETHUSDT` under simulated stream byte quota saturation.
   - Handled by `AggregateByteBudgetManager`: dropped with explicit accounting, incrementing `overflow_events_total` while preventing heap inflation.

---

## 5. Audit Conclusion

All 2,640,000 market events have been accounted for with **zero silent omission**, **zero unexplained discrepancy**, and **complete provider and instrument attribution**.
