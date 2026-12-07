# Phase 2 — Wave 1: Exchange Scope & Runtime Capability Report

**Product Scope Governance:** Strict adherence to locked product scope without reintroducing removed venues.

---

## 1. Runtime Provider & Product Matrix Verification

Inspected directly via live FastAPI `GET /api/v1/providers/status` and `PROVIDER_CAPABILITY_REGISTRY`:

- **`/api/v1/providers/status` `capabilityMatrix` keys:** `['DERIBIT_FUTURES', 'DERIBIT_OPTIONS', 'FOREX', 'NSE_FNO', 'SPOT']`
- **`/api/v1/providers/status` `providers` map:**
  - `BINANCE`: `{"futuresEnabled": false, "products": ["SPOT"]}`
  - `DERIBIT`: `{"products": ["FUTURES", "OPTIONS"]}`
  - `EXNESS_API`: `{"products": ["FOREX"]}`
  - `FYERS`: `{"products": ["STOCK", "INDEX", "FUTURES", "OPTIONS"]}`
- **`PROVIDER_CAPABILITY_REGISTRY` (`backend/app/scanner/models.py`):**
  `['BINANCE:SPOT', 'DERIBIT:FUTURES', 'DERIBIT:OPTIONS', 'EXNESS:FOREX', 'FYERS:FUTURES', 'FYERS:OPTIONS', 'FYERS:SPOT']`

---

## 2. Locked Scope Compliance Summary

| Venue / Product | Expected Scope | Active Runtime Behavior | Status |
| :--- | :--- | :--- | :--- |
| **NSE (FYERS)** | F&O-eligible underlying Spot, Futures, and Options | `FyersProvider`, `NseOptionsAdapter`, `NSE_FNO` capability matrix, F&O catalog (`4,387` instruments on sync) & `FYERS:*` routes intact | **PASS** *(Live `NOT VERIFIED` without credentials)* |
| **Exness** | ~30 Forex instruments via official Exness API | `ExnessProvider`, `FOREX_CAPABILITY_MATRIX`, `EXNESS:FOREX` capability entry, quote-only semantics (`volumeAvailable: False`) intact; task teardown fixed | **PASS** *(Live `NOT VERIFIED` without credentials)* |
| **Binance** | **SPOT ONLY** (`Futures` permanently disabled) | `SPOT` adapter, REST client, inner footprint (`1D` `limit=30`), L2 book active; `BINANCE:FUTURES` explicitly rejected at WS, REST, DB, Scanner & API layers | **PASS** |
| **Deribit** | High-liquidity Futures & Options | `DeribitOptionsAdapter` (`OPTIONS`) + new `app.market_data.deribit` (`FUTURES` discovery, REST candles, L2 book, recent trades, WS stream, `DERIBIT:FUTURES:*`) live-tested against Deribit v2 API | **PASS** |
| **CoinDCX & Delta Exchange** | Permanently removed | Zero active adapters, endpoints, UI pills, or runtime credentials; defensive rejection guards (`UNSUPPORTED_PROVIDER`) and non-destructive SQLite `is_active=0` preservation verified (`9/9` scope tests passing) | **PASS** |

---

## 3. LOW Scope Cleanup Changes

- `src/components/help/UserManualModal.tsx:389`: Updated text `"Binance Spot/Futures and Deribit Options"` -> `"Binance Spot and Deribit Futures & Options"`.
- `src/services/trading/ExchangeSpecEngine.ts`: Replaced `'BINANCE_FUTURES'` in `ExchangeType` union with `'DERIBIT_FUTURES'` while retaining safe legacy futures calculation compatibility.
- `src/utils/instrument-discovery.ts`: Removed `'Binance Futures'` badge branch and added `'Deribit Futures'` badge formatting (`isLiveSupported: true`).
- `backend/app/market_data/__init__.py:4328`: Cleaned dead `"FUTURES"` tuple member in Binance inner-footprint backfill branch (`and product_type == "SPOT"`).
- `src/test/ExchangeAwarePaperTrading.test.tsx`: Replaced deprecated `BINANCE:FUTURES:BTCUSDT` spec case with active `DERIBIT:FUTURES:BTC-PERPETUAL` (`DERIBIT_FUTURES`).
