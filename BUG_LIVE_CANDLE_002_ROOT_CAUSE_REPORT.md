# BUG-LIVE-CANDLE-002: ROOT CAUSE AUDIT REPORT
## Binance and CoinDCX Current Candle Formation & Live Market Data Delivery

**Task ID:** `BUG-LIVE-DATA-002` (Sub-task: `BUG-LIVE-CANDLE-002`)  
**Component:** Backend Market Data Pipelines / Real-Time Candle Engine / WebSocket Forwarding / Frontend Chart Controller  
**Priority:** CRITICAL  
**Status:** ROOT CAUSE IDENTIFIED  
**Date:** 2026-11-22  

---

## 1. Executive Summary

A comprehensive, end-to-end audit was conducted across the live market data path:
$$\text{Provider WS} \longrightarrow \text{Provider Adapter} \longrightarrow \text{NormalizedTradeEvent} \longrightarrow \text{Candle Aggregator} \longrightarrow \text{Backend WS Hub} \longrightarrow \text{Electron IPC} \longrightarrow \text{Frontend Store} \longrightarrow \text{Lightweight Charts v5}$$

The audit revealed that live current candles failed to form or update across Binance Spot, Binance USD-M Futures, CoinDCX Spot, and CoinDCX Futures due to a combination of:
1. Provider-level WebSocket endpoint misrouting (Binance Futures connecting to depth-only `/public/ws` instead of `/market/ws` or `/ws`).
2. Catalog/database resolution failures where symbols and composite IDs (e.g. `BINANCE:SPOT:BTCUSDT` vs `BINANCE:SPOT:BTCUSD` and CoinDCX Futures) failed resolution in `get_instrument_by_id_or_symbol` and were never seeded in `_seed_instruments`.
3. Fixed 1m kline subscription in `BinanceWebSocketAdapter` ignoring higher chart timeframes (`5m`, `15m`, `1h`, `4h`).
4. Hardcoded provider metadata (`"provider": "COINDCX"`) in `RealTimeCandleEngine` creating schema attribution defects for Binance candles.
5. In the frontend, an over-constrained identity matching condition in `CandlestickChartWorkspace.tsx` and an identity mismatch in `HistoricalDataManager.applyLiveCandle` (`COINDCX:SPOT:BTCUSDT::1m` vs `BTCUSDT::1m`) that rejected incoming live candle events.

---

## 2. End-to-End Pipeline Telemetry & Audit Matrix

| Stage | Component | Binance Spot | Binance USD-M Futures | CoinDCX Spot | CoinDCX Futures | Audit Finding |
|---|---|---|---|---|---|---|
| **1. WS Connection** | Network Transport | CONNECTED | CONNECTED | CONNECTED | CONNECTED | TCP connection succeeds to public exchange endpoints. |
| **2. Stream Endpoint** | Adapter Config | `/ws` (Correct) | `/public/ws` (**DEFECT**) | Socket.IO `/` (Correct) | Socket.IO `/` (Correct) | **Defect:** Binance Futures connected to `/public/ws` which exclusively serves depth; `@aggTrade` is only emitted on `/market/ws` or `/ws`. |
| **3. Stream Subscription** | Provider Protocol | `@trade`, `@kline_1m` | `@aggTrade` (Ignored by server) | `B-BTC_USDT@trades` | `B-BTC_USDT@trades-futures` | Binance Futures never receives trades on `/public/ws`. Kline stream is hardcoded to `1m`. |
| **4. Raw Ingestion** | Adapter Reader | Valid frames | **0 trade frames** | Valid Socket.IO frames | Valid Socket.IO frames | Binance Futures dropped at network ingress. |
| **5. Normalization** | `LiveTradeProcessor` | `NormalizedTradeEvent` | N/A (0 frames) | `NormalizedTradeEvent` | `NormalizedTradeEvent` | Normalizer functions correctly when frames arrive. |
| **6. Catalog Match** | `db.get_instrument_by_id_or_symbol` | **FAIL (USDT vs USD)** | PASS | PASS | **FAIL (Missing DB rows)** | Binance Spot `BTCUSDT` failed exact match because DB only stored `BTCUSD`. CoinDCX Futures had 0 rows in unseeded DB. |
| **7. Engine Registration** | `candle_engine.begin_historical_transition` | Skipped if Catalog Fail | Skipped if Catalog Fail | Registered | Skipped if Catalog Fail | When catalog lookup fails, `subscribe_live_series` returns `NOT_FOUND` and never registers the series in `candle_engine`. |
| **8. Real-time Aggregation** | `RealTimeCandleEngine.apply_trade` | Dropped if unregistered | No events | Forms bar; hardcodes `"provider": "COINDCX"` | Dropped if unregistered | Binance trades were labelled as CoinDCX. Multi-timeframe aggregation only ran if series was registered. |
| **9. Backend Broadcast** | `ws_manager.broadcast("live_candle_update")` | Emitted only if registered | Never emitted | Emitted | Never emitted | Broadcast occurred only for CoinDCX Spot. |
| **10. Electron IPC** | `stream:event` forwarder | Verified functional | N/A | Verified functional | N/A | Electron properly forwards FastAPI WS messages to renderer. |
| **11. Frontend Matching** | `CandlestickChartWorkspace.tsx` | **FAIL (Id mismatch)** | **FAIL** | **FAIL (Undefined effective ID)** | **FAIL** | `effectiveInstrumentId` was undefined for default BTCUSDT; key mismatch in `HistoricalDataManager` rejected update. |
| **12. Chart Series Update** | `CandlestickChartController.updateCandle` | Not invoked | Not invoked | Blocked by window check | Not invoked | `series.update()` was starved of events. |

---

## 3. Detailed Root Causes

### 3.1 Defect A: Binance Futures Endpoint Isolation (`/public/ws` vs `/market/ws`)
- **Location:** `backend/app/market_data/binance/ws.py:592` and `resolve_binance_ws_endpoint()`
- **Cause:** `resolve_binance_ws_endpoint(product_type)` defaults `stream_type` to `"depth"`. For USD-M Futures, it resolved to `BINANCE_FUTURES_WS_PUBLIC_RAW` (`wss://fstream.binance.com/public/ws`). Live testing proved that Binance's server accepts the dynamic subscription `{"method": "SUBSCRIBE", "params": ["btcusdt@aggTrade"], "id": 101}`, but **silently drops it and never emits `aggTrade` frames over `/public/ws`**. 
- **Remediation:** Configure `BinanceWebSocketAdapter` for Futures to connect to `BINANCE_FUTURES_WS_MARKET_RAW` (`wss://fstream.binance.com/market/ws`) or the primary unified WebSocket base `wss://fstream.binance.com/ws`, ensuring `aggTrade` events stream continuously.

### 3.2 Defect B: Binance Kline Timeframe Hardcoding & Candle Engine Attribution
- **Location:** `backend/app/market_data/binance/ws.py:842` and `backend/app/market_data/candle_engine.py:664`
- **Cause:** 
  1. `ws.py` subscribed only to `@kline_1m`. When the user viewed `5m`, `15m`, or `1h`, incoming kline events were filtered out by the frontend because `eventTf !== activeTimeframe`.
  2. `candle_engine.py:664` hardcoded `"provider": "COINDCX"` and `source: f"COINDCX_{state.product_type}_LIVE_WS"` for all newly formed candles.
- **Remediation:** 
  1. Have `subscribe()` subscribe to the active chart timeframe kline stream (e.g. `@kline_{tf}`) and utilize `RealTimeCandleEngine` to aggregate trades deterministically into any requested timeframe bucket.
  2. Preserve provider provenance (`trade.provider`) in `RealTimeCandleEngine`.

### 3.3 Defect C: Database Seeding & Symbol Inconsistency
- **Location:** `backend/app/db/__init__.py:959`, `1326`, and `1662`
- **Cause:**
  1. `_seed_instruments` only initialized 20 Forex and 15 CoinDCX Spot instruments. It completely omitted CoinDCX Futures and Binance instruments.
  2. `list_instruments` checked `if provider and provider.upper() in ("COINDCX", "EXNESS_API")`, silently ignoring queries for `provider="BINANCE"`.
  3. Legacy code deleted `BINANCE:SPOT:%USDT` rows and only stored `BINANCE:SPOT:BTCUSD`. Querying for `BINANCE:SPOT:BTCUSDT` returned `None`, aborting subscription.
- **Remediation:**
  1. Seed default Binance Spot (`BTCUSDT`, `ETHUSDT`, `SOLUSDT`, etc.), Binance Futures, and CoinDCX Futures in initial catalog fixtures.
  2. Add `"BINANCE"` to `list_instruments` supported provider filters.
  3. Map `BTCUSDT` <-> `BTCUSD` bidirectionally in `get_instrument_by_id_or_symbol` so both composite aliases resolve reliably to the valid instrument record.

### 3.4 Defect D: Frontend Identity Match & `HistoricalDataManager` Window Key
- **Location:** `src/components/chart/CandlestickChartWorkspace.tsx:1132-1140` and `src/services/historical-data-manager.ts:508`
- **Cause:**
  1. `effectiveInstrumentId` was forced to `undefined` when `selectedInstrumentId === 'COINDCX:SPOT:BTCUSDT'`. This caused `loadInitialWindow` to store candles under `BTCUSDT::1m`, while `backendClient.subscribeStream` and the backend WebSocket broadcasted updates under `COINDCX:SPOT:BTCUSDT::1m`.
  2. `HistoricalDataManager.applyLiveCandle("COINDCX:SPOT:BTCUSDT", "1m")` failed to find the window key and returned `updatedWindow: false`.
  3. `CandlestickChartWorkspace.tsx` line 1325 conditioned `controller.updateCandle` on `liveApplied.updatedWindow`, thereby blocking chart candle updates.
- **Remediation:**
  1. Remove artificial exclusion of `'COINDCX:SPOT:BTCUSDT'`; ensure `effectiveInstrumentId` consistently reflects `activeInstrument.id` or `selectedInstrumentId`.
  2. Update `HistoricalDataManager.applyLiveCandle` to resolve both composite ID and symbol keys.
  3. In `CandlestickChartWorkspace.tsx`, ensure `isActiveMatch` compares normalized symbol and composite ID flexibly.

---

## 4. Affected Files & Functions

| File | Functions / Lines | Defect Description |
|---|---|---|
| `backend/app/market_data/binance/ws.py` | `resolve_binance_ws_endpoint`, `subscribe` | Futures endpoint used depth-only `/public/ws`; kline hardcoded to `1m`. |
| `backend/app/market_data/candle_engine.py` | `apply_trade_to_series` (L664, L674) | Hardcoded `"provider": "COINDCX"` for newly forming candle buckets. |
| `backend/app/db/__init__.py` | `_seed_instruments`, `list_instruments`, `get_instrument_by_id_or_symbol` | Missing seed records for Binance & CoinDCX Futures; `"BINANCE"` excluded from `list_instruments`; Binance Spot USDT alias mismatch. |
| `backend/app/market_data/__init__.py` | `subscribe_live_series` | Failed to start live streams if instrument ID resolution had alias discrepancy. |
| `src/components/chart/CandlestickChartWorkspace.tsx` | L1132–1140, L1287–1335 | `effectiveInstrumentId` nullification for BTCUSDT; `isActiveMatch` strict equality drop. |
| `src/services/historical-data-manager.ts` | `applyLiveCandle` | Single-key lookup failed when initial load used symbol and live stream used composite ID. |
