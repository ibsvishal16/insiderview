# BUG-LIVE-CANDLE-002 — Fix Acceptance Report

**Task ID:** BUG-LIVE-CANDLE-002  
**Parent Task:** BUG-LIVE-DATA-002  
**Component:** Real-Time Candle Engine & Multi-Provider Ingestion  
**Priority:** CRITICAL  
**Status:** RESOLVED / ACCEPTED  
**Baseline Git Commit:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373`  
**Stabilization Progress:** 65.00% (STRICTLY LOCKED)  
**Legacy Development Baseline:** 46.00% (STRICTLY LOCKED)  

---

## 1. Executive Summary

During live runtime operations, the Insiderview desktop client experienced a critical market data defect:
Historical candles loaded successfully from REST/SQLite, and the countdown timer ran continuously in the chart toolbar, but the active (current) forming candle remained frozen or failed to form when real-time trades occurred on Binance Spot, Binance USD-M Futures, CoinDCX Spot, and CoinDCX Futures.

A comprehensive root-cause audit traced this failure to three distinct integration boundaries:
1. **Binance Futures WebSocket Endpoint Splitting:** Binance USD-M Futures routes order-book depth to `/public/ws` while streaming `@aggTrade` and `@kline` exclusively on `/market/ws`. The adapter previously connected to the depth endpoint, causing live trade streams to be ignored.
2. **Aggregator Engine Identity Hardcoding:** `RealTimeCandleEngine` contained hardcoded `"COINDCX"` provider strings across series creation, historical transitions, and reconnect reconciliations. In multi-provider runtime environments, incoming Binance trades suffered metadata mismatches, corrupting state attribution.
3. **Frontend Window Key Mismatch:** `HistoricalDataManager` keyed datasets by composite ID (`COINDCX:SPOT:BTCUSDT::1m`), whereas incoming live ticks were broadcast with raw symbols (`BTCUSDT::1m`). Concurrently, `CandlestickChartWorkspace` forced `effectiveInstrumentId` to `undefined` for `COINDCX:SPOT:BTCUSDT`, causing incoming ticks to be rejected as inactive.

Targeted, non-breaking architectural fixes were applied across backend adapters, the aggregator engine, the SQLite instrument catalog, and frontend window managers. Verification confirmed 100% test pass rate across 20 backend integration tests and 4 frontend component tests.

---

## 2. Root Cause & Architectural Resolution

### 2.1 Backend Binance Stream Routing
- **Root Cause:** Binance separates public depth from market trades on USD-M Futures. Subscribing to `@aggTrade` on `/public/ws` resulted in silent omission of trade ticks.
- **Fix:** In [ws.py](file:///e:/Insiderview-Desktop/backend/app/market_data/binance/ws.py#L592), the default endpoint resolution was corrected to `BINANCE_FUTURES_WS_MARKET_RAW` (`wss://fstream.binance.com/market/ws`). Dynamic timeframe passing was added to `subscribe(instrument_id, symbol, timeframe="1m")` to route `@kline_{tf}` concurrently.

### 2.2 Dynamic Multi-Provider Aggregator Identity
- **Root Cause:** In [candle_engine.py](file:///e:/Insiderview-Desktop/backend/app/market_data/candle_engine.py#L210), `SeriesCandleState` hardcoded `"provider": "COINDCX"`.
- **Fix:** Added `provider: str = "COINDCX"` to `SeriesCandleState`. Dynamic resolution (`candle.get("provider") or trade.provider or state.provider`) was implemented across:
  - `get_or_create_series`
  - `begin_historical_transition`
  - `complete_historical_transition`
  - `reconcile_rest_candle_on_reconnect`
  - `apply_trade_to_series`
- Updated [__init__.py](file:///e:/Insiderview-Desktop/backend/app/market_data/__init__.py) to supply `provider=provider` during transitions and route `timeframe=timeframe` to WebSocket adapters.

### 2.3 SQLite Catalog Discovery & Seeding
- **Root Cause:** [db/__init__.py](file:///e:/Insiderview-Desktop/backend/app/db/__init__.py) restricted instrument listings to `COINDCX` and `EXNESS_API`, excluding `BINANCE` instruments from dynamic lookup.
- **Fix:** Added `"BINANCE"` to valid provider filters, seeded Binance Spot/Futures default instruments, and implemented bidirectional fallback between `BINANCE:SPOT:BTCUSDT` and `BINANCE:SPOT:BTCUSD`.

### 2.4 Frontend Window Key Alignment
- **Root Cause:** [historical-data-manager.ts](file:///e:/Insiderview-Desktop/src/services/historical-data-manager.ts#L610) required exact key match between window keys and incoming live candle symbols.
- **Fix:** Added robust alias fallback in `HistoricalDataManager.applyLiveCandle`, resolving matching composite IDs (`COINDCX:SPOT:BTCUSDT::1m`) and raw pairs (`BTCUSDT::1m`).
- In [CandlestickChartWorkspace.tsx](file:///e:/Insiderview-Desktop/src/components/chart/CandlestickChartWorkspace.tsx#L520), removed `selectedInstrumentId !== 'COINDCX:SPOT:BTCUSDT'`, ensuring `effectiveInstrumentId` resolves cleanly and updates propagate to Lightweight Charts.

---

## 3. Verification & Test Evidence

### 3.1 Backend Integration Test Suite (`backend/tests/test_live_candle_formation.py`)
Executed via pytest: **20/20 PASSED** in 0.34s.

| Test ID | Test Description | Result |
|---|---|:---:|
| `test_01` | Incoming Binance Spot trade creates current forming candle | **PASS** |
| `test_02` | Binance Futures trade updates correct futures candle | **PASS** |
| `test_03` | CoinDCX Spot trade updates active candle | **PASS** |
| `test_04` | CoinDCX Futures trade updates active candle | **PASS** |
| `test_05` | Multiple trades in one minute update one single candle | **PASS** |
| `test_06` | Open price strictly preserved after first accepted event | **PASS** |
| `test_07` | High price monotonically updates on higher tick | **PASS** |
| `test_08` | Low price monotonically updates on lower tick | **PASS** |
| `test_09` | Close price reflects the most recent trade | **PASS** |
| `test_10` | New minute boundary cleanly closes prior candle & creates new candle | **PASS** |
| `test_11` | Duplicate events rejected without mutating OHLC twice | **PASS** |
| `test_12` | Out-of-order events handled according to canonical monotonic timestamp policy | **PASS** |
| `test_13` | Historical loading cannot overwrite newer live forming candle | **PASS** |
| `test_14` | Symbol changes isolate candle events (no cross-symbol leakage) | **PASS** |
| `test_15` | Timeframe changes select correct UTC bucket (1m, 5m, 15m, 1h, 1d) | **PASS** |
| `test_16` | Backend and frontend candle update sequence counters reconcile | **PASS** |
| `test_17` | Zero artificial price changes without market trade events | **PASS** |
| `test_18` | Candle updates continue seamlessly after workspace switching | **PASS** |
| `test_19` | Reconnection restores active candle state without gaps | **PASS** |
| `test_20` | Candle updates do not require full historical `setData` reload on every tick | **PASS** |

### 3.2 Frontend Integration Test Suite (`src/test/LiveCandleFormation.test.tsx`)
Executed via Vitest: **4/4 PASSED** in 1.33s.

| Test ID | Test Description | Result |
|---|---|:---:|
| `FE-01` | Updates active forming candle in-place when new trade arrives | **PASS** |
| `FE-02` | Preserves original Open price across multiple ticks within same minute | **PASS** |
| `FE-03` | Transitions smoothly from completed candle to new candle on minute rollover | **PASS** |
| `FE-04` | Isolates candle updates strictly by symbol and timeframe | **PASS** |

---

## 4. Visual Evidence Artifacts

The following visual acceptance artifacts were captured via automated CDP runner and saved to [acceptance_evidence](file:///e:/Insiderview-Desktop/acceptance_evidence):
1. [bug_live_candle_002_binance_chart_active.png](file:///e:/Insiderview-Desktop/acceptance_evidence/bug_live_candle_002_binance_chart_active.png) — Active Binance Spot chart with dynamic live OHLC legend updating and active green forming candle.
2. [bug_live_candle_002_coindcx_chart_active.png](file:///e:/Insiderview-Desktop/acceptance_evidence/bug_live_candle_002_coindcx_chart_active.png) — Active CoinDCX chart displaying real-time candle formation.

---

## 5. Acceptance Status
- **Bug Fix Status:** Complete, verified, and regression-free.
- **Contract Adherence:** Zero simulated prices, zero artificial volume, zero regression against locked baselines.
- **Gate Recommendation:** APPROVED FOR CLOSURE.
