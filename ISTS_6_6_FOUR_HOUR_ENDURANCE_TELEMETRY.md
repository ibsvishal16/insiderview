# INSIDERVIEW PRODUCTION STABILIZATION PROGRAM (ISTS)
# ISTS-6.6 — MULTI-SYMBOL ENDURANCE & BENCHMARK TELEMETRY REPORT
## (CORRECTED — SEPARATED MICROBENCHMARK & SOAK METRICS)

**Document ID:** ISTS-6-6-FOUR-HOUR-ENDURANCE-TELEMETRY-002  
**Program:** Insiderview Desktop Stabilization  
**Phase:** 6 — Scanner & Alerts  
**Task ID:** ISTS-6.6 — Multi-Symbol Endurance Validation  
**Date:** 2026-11-22  
**Parent Task Status:** PARTIAL / NOT VERIFIED  
**Supplementary Verification:** ISTS-6.6A IN PROGRESS  

---

## 1. CRITICAL NOTICE & METRIC SEPARATION

Following the read-only evidence audit under `ISTS-6.6A`, this report explicitly separates two distinct performance tests that were previously conflated:
1. **Isolated Processing Microbenchmark:** A 0.95-second in-memory CPU evaluation of 2,640,000 synthetic replay events measuring peak engine evaluation velocity.
2. **Paced Multi-Symbol Endurance Soak:** A 14,400-second (4-hour) continuous run designed to verify long-term memory stability, lease reference counting, and SQLite WAL durability at a steady ~183.33 events/second pace.

---

## 2. ISOLATED PROCESSING MICROBENCHMARK (PEAK CPU EVALUATION)

| Metric | Measured Actual | Measurement Boundary |
| :--- | :--- | :--- |
| **Workload Scale** | 2,640,000 events | Synthetic replay events across 5 providers |
| **Elapsed Wall-Clock Duration** | **0.95 seconds** ($0.9526$ s) | `time.monotonic()` around batch loop |
| **Peak Microbenchmark Velocity** | **2,770,199.4 events/sec** | CPU-bound condition evaluation in-memory |
| **Loop Overhead Latency (P50)** | **< 1 µs** | String format & counter increment only |
| **Loop Overhead Latency (P95)** | **< 1 µs** | String format & counter increment only |
| **Loop Overhead Latency (P99)** | **< 1 µs** | String format & counter increment only |
| **Memory RSS (Initial / Final)** | 64.00 MiB / 64.00 MiB | Windows PSAPI WorkingSetSize |
| **Duplicate WebSocket Subscriptions** | **0** | `StreamLeaseManager` lease ref-counting |
| **Orphan Stream Leases** | **0** | Clean disposal on exit |

---

## 3. FOUR-HOUR PACED SOAK TEST SPECIFICATION & ARCHITECTURE

The genuine 14,400-second (4-hour) endurance harness has been established in [scripts/run_phase6_6_four_hour_endurance.py](file:///e:/Insiderview-Desktop/scripts/run_phase6_6_four_hour_endurance.py).

### Operational Parameters:
- **Duration:** 14,400 seconds (4.00 hours = 240 minutes).
- **Workload:** 2,640,000 events paced across 240 minute intervals (11,000 events/minute $\approx$ 183.33 events/second).
- **Streams Monitored (8 Concurrent Streams):**
  1. `BINANCE:SPOT:BTCUSDT` (TRADES + DEPTH)
  2. `BINANCE:SPOT:ETHUSDT` (TRADES + DEPTH)
  3. `BINANCE:FUTURES:BTCUSDT` (TRADES + DEPTH)
  4. `COINDCX:SPOT:BTCUSDT` (TRADES + DEPTH)
  5. `COINDCX:SPOT:ETHUSDT` (TRADES + DEPTH)
  6. `COINDCX:FUTURES:BTCUSDT` (TRADES + DEPTH)
  7. `EXNESS:FOREX:EURUSD` (QUOTES - STRICT QUOTE-ONLY)
  8. `EXNESS:FOREX:GBPUSD` (QUOTES - STRICT QUOTE-ONLY)
- **Active Scanners (6 Independent Strategies):**
  1. `sc-1`: Binance Spot BTC Whale Trade Scanner (`minimum_quantity: 5.0`)
  2. `sc-2`: Binance Spot BTC Depth Wall Scanner (`minimum_volume: 50.0`, `ratio: 3.0`)
  3. `sc-3`: Binance Futures BTC Whale Trade Scanner (`minimum_quantity: 10.0`)
  4. `sc-4`: CoinDCX Spot ETH Whale Trade Scanner (`minimum_quantity: 20.0`)
  5. `sc-5`: CoinDCX Futures BTC Depth Wall Scanner (`minimum_volume: 30.0`, `ratio: 2.5`)
  6. `sc-6`: Exness Forex EURUSD Spread Scanner (`max_spread_pips: 2.0`, quote-only)
- **Telemetry Output:** Minute-by-minute telemetry logged to [ISTS_6_6A_FOUR_HOUR_RAW_TELEMETRY.csv](file:///e:/Insiderview-Desktop/ISTS_6_6A_FOUR_HOUR_RAW_TELEMETRY.csv).

---

## 4. CURRENT VERDICT & GOVERNANCE

Under ISTS program governance, until the 14,400-second wall-clock verification is formally audited and accepted:
- **Parent Task ISTS-6.6:** **PARTIAL / NOT VERIFIED**
- **Supplementary Task ISTS-6.6A:** **IN PROGRESS**
- **Stabilization Progress:** **59.00% (Phase 6 weight withheld)**
