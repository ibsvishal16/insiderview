# INSIDERVIEW DESKTOP — PROJECT STATUS & DEVELOPMENT TRACKER

> **Tracking Rule**: Only mark a development part or sub-task as **Completed** after both implementation and actual execution verification have passed. Generated code or architectural documentation alone is never counted as verified completion. The weighted allocation across all 10 approved parts totals exactly **100%**.

---

## 1. Ten-Part Development Breakdown & Approved Weighted Allocation

| Part # | Development Part | Approved Weight (%) | Verified Completion (%) | Weighted Contribution (%) | Status |
| :---: | :--- | :---: | :---: | :---: | :--- |
| **1** | **Desktop Foundation** *(Electron shell, native window controls, single-instance lock, security boundaries, Python 3.12 FastAPI sidecar supervision, dynamic port & token auth)* | **12%** | **100%** | **12.00%** | **Completed & Verified** |
| **2** | **TradingView UI & Chart Engine** *(Phase 1 Dark UI workspace + Watchlist + Phase 2.1 Candlestick Engine + Phase 2.2 Line Series, Volume Histogram sub-pane, Interactive Chart Settings Modal with SQLite persistence & Restore Defaults, 1m–1M timeframe switching, OHLCV header & ResizeObserver)* | **13%** | **100%** | **13.00%** | **Completed & Verified (Phase 2.2)** |
| **3** | **CoinDCX Market Data** *(Phase 3.1 Spot & Futures dynamic instrument discovery [981 Spot + 505 Futures], composite instrument identity, Spot & Futures historical candle REST adapters, 11-timeframe capability matrix & deterministic local OHLCV aggregation + Phase 3.2 independent CoinDCX Spot & Futures Socket.IO v2 / Engine.IO v3 live WebSocket adapters, live trade processor, real-time 11-timeframe candle engine, historical-to-live overlap transition & reconnect gap recovery)* | **12%** | **100%** | **12.00%** | **Completed & Verified (Phase 3.2)** |
| **4** | **Exness Forex Integration** *(Official API integration for 20 Forex instruments)* | **8%** | **0%** | **0.00%** | Pending (Phase 4) |
| **5** | **Cache & Historical Storage** *(SQLite WAL database, foreign keys, Schema v2 with automatic v1-to-v2 migration, 1,506-instrument catalog [981 Spot + 505 Futures + 20 Forex], collision-free composite `(instrument_id, timeframe, open_time_ms)` storage, batched WAL candle & gap writes, backend Tier-1 `BoundedMarketCache` & frontend 32-series LRU cache separated by `instrumentId:timeframe`, and real-time in-place cache/SQLite candle upserts = 92% of part; 10-day Footprint retention pending = 8%)* | **12%** | **92%** | **11.04%** | **Phase 3.2 Live Cache & Storage Verified** |
| **6** | **Footprint Engine** *(10-day local Footprint storage, Bid/Ask/Delta cluster calculation, retention & historical trade backfill)* | **13%** | **0%** | **0.00%** | Pending (Phase 4–5) |
| **7** | **Liquidity Scanner** *(Up to 500 Bid + 500 Ask depth levels, resting wall detection, additions/removals/replenishment & automatic horizontal chart lines)* | **12%** | **0%** | **0.00%** | Pending (Phase 5) |
| **8** | **Advanced Chart Integration** *(Deterministic Heikin Ashi engine & Fixed/Wilder-ATR OHLC Renko engine + volume attribution integrity + 4-mode chart type switching verified in Phase 2.2 = 50% of part; Delta, CVD & Footprint/Liquidity overlays pending in Phase 5 = 50%)* | **7%** | **50%** | **3.50%** | **Phase 2.2 Engines Verified** |
| **9** | **Testing & Performance** *(Backend Pytest suite [41 tests covering Phase 1 + Phase 3.1 + Phase 3.2 deterministic, historical-to-live overlap audit & live CoinDCX WebSocket integration], Frontend Vitest suite [30 tests covering Phase 1, Phase 2.1, Phase 2.2, Phase 3.1 & Phase 3.2], TypeScript check [0 errors], and live CoinDCX E2E Electron runtime validation = 85% of part; Footprint/Liquidity stress tests pending = 15%)* | **6%** | **85%** | **5.10%** | **Phase 3.2 Tests Verified** |
| **10** | **Windows Installer & Final QA** *(PyInstaller backend bundle + Electron Builder NSIS installer & end-to-end release QA)* | **5%** | **0%** | **0.00%** | Pending (Phase 6) |
| **TOTAL** | **All 10 Approved Development Parts** | **100%** | — | **56.64% / 100.00%** | **Phase 3.2 Complete** |

---

## 2. Completed & Verified Work (Through Phase 3.2)

### A. Desktop Foundation (`12%` weight — `100%` Verified = `12.00%`)
- **Electron Desktop Shell (`electron/`)**:
  - Frameless native Windows desktop window (`1440x900`, `minWidth: 1024`, `minHeight: 680`) with custom titlebar and minimize/maximize/close window controls.
  - Single-instance lock (`app.requestSingleInstanceLock()`), strict CSP, blocked external navigation/popups, and frozen `contextBridge` API (`window.insiderview`).
- **Supervised Python 3.12 FastAPI Sidecar (`backend/`)**:
  - Uses explicit Python `3.12.10` virtual environment (`e:\insiderview-desktop\backend\.venv`).
  - Dynamically allocated loopback port (`127.0.0.1:{port}`), 256-bit cryptographic session token, authenticated local WebSocket bridge (`ws://127.0.0.1:{port}/ws`), and zero orphaned Python processes on exit.

### B. TradingView UI & Chart Engine (`13%` weight — `100%` Verified = `13.00%`)
- **Phase 1 Dark UI Shell & Watchlist**:
  - TradingView-inspired dark theme (`#131722` canvas, `#1E222D` panels, `#2962FF` primary accent, `#089981` bullish teal, `#F23645` bearish red).
  - Watchlist supporting `All`, `Spot`, `Futures`, `Forex`, and `Crypto` tabs, live search by symbol/pair/currency, and one-click CoinDCX catalog refresh (`watchlist-refresh-btn`).
- **Phase 2.1 Candlestick Chart Engine & Phase 2.2 Line, Volume & Settings (`src/chart-engine/` & `src/components/chart/`)**:
  - Real **TradingView Lightweight Charts v5 (`5.2.1`)** multi-series controller ([`CandlestickChartController.ts`](file:///e:/insiderview-desktop/src/chart-engine/CandlestickChartController.ts)) with imperative `updateCandle(candle)` support for real-time updates without React re-render cascades.
  - Separate modular builders for Line Series ([`line-series.ts`](file:///e:/insiderview-desktop/src/chart-engine/line-series.ts)), Volume Histogram ([`volume-series.ts`](file:///e:/insiderview-desktop/src/chart-engine/volume-series.ts)), Chart Settings ([`chart-settings.ts`](file:///e:/insiderview-desktop/src/chart-engine/chart-settings.ts)), and Chart Type Switching ([`chart-type-switcher.ts`](file:///e:/insiderview-desktop/src/chart-engine/chart-type-switcher.ts)).
  - Interactive **Chart Settings Modal** ([`ChartSettingsModal.tsx`](file:///e:/insiderview-desktop/src/components/chart/ChartSettingsModal.tsx)) persisted in SQLite `settings` table (`chart_settings`).

### C. CoinDCX Market Data — Phase 3.1 Discovery/Historical + Phase 3.2 Live WebSocket Streaming (`12%` weight — `100%` Verified = `12.00%`)
- **Phase 3.1 Spot & Futures Discovery & Historical Candles ([`coindcx_discovery.py`](file:///e:/insiderview-desktop/backend/app/market_data/coindcx_discovery.py), [`coindcx_candles.py`](file:///e:/insiderview-desktop/backend/app/market_data/coindcx_candles.py), [`aggregator.py`](file:///e:/insiderview-desktop/backend/app/market_data/aggregator.py))**:
  - Discovers all `981` active Spot markets (`COINDCX:SPOT:{SYMBOL}`) and `505` active Futures contracts (`COINDCX:FUTURES:{SYMBOL}`).
  - Retrieves historical candles across all 11 timeframes (`1m`–`1M`) with explicit volume units (`{BASE} (Spot Base Asset)` vs `{BASE} (Futures Contract Qty)`, `volumeComparableAcrossProducts = False`) and sub-interval completeness verification.
- **Phase 3.2 Live WebSocket Adapters, Trade Processor & Real-Time Candle Engine ([`coindcx_ws.py`](file:///e:/insiderview-desktop/backend/app/market_data/coindcx_ws.py), [`trade_processor.py`](file:///e:/insiderview-desktop/backend/app/market_data/trade_processor.py), [`candle_engine.py`](file:///e:/insiderview-desktop/backend/app/market_data/candle_engine.py))**:
  - Independent Socket.IO v2.4.0 / Engine.IO v3 WebSocket adapters connecting to CoinDCX's official product endpoints: Spot `{provider_pair}@trades` on `wss://stream-spot.coindcx.com/socket.io/?EIO=3&transport=websocket` and Futures `{provider_pair}@trades-futures` on `wss://stream.coindcx.com/socket.io/?EIO=3&transport=websocket`.
  - Full lifecycle state machine (`DISCONNECTED`, `CONNECTING`, `CONNECTED`, `RECONNECTING`, `ERROR`), Engine.IO ping/pong heartbeats (`"2"`/`"3"`), stale connection watchdog, exponential backoff reconnect, and active-view-only channel subscription (`join`/`leave`).
  - `LiveTradeProcessor` enforcing strict Spot (`pr="spot"`) vs Futures (`pr="f"`) isolation, finite positive price/quantity validation, bounded LRU trade deduplication, ticker/depth rejection, and out-of-order / delayed trade handling.
  - `RealTimeCandleEngine` forming live candles across all 11 timeframes (`1m`–`1M`) with deterministic UTC boundaries, in-place forming candle updates (`isComplete = False`), bucket rollover finalization (`isComplete = True`), historical-to-live transition buffering with post-response REST snapshot watermark (`force_refresh=True` so no overlapping trade is double-counted), partial bucket flagging for any fallback/overflow/missing forming bucket, and automatic multi-bucket REST reconciliation or `DataGap` (`LIVE_WS_RECONNECT_GAP`) recording on reconnect.

### D. Advanced Chart Integration (`7%` weight — `50%` Verified = `3.50%`)
- **Heikin Ashi Engine ([`heikin-ashi.ts`](file:///e:/insiderview-desktop/src/chart-engine/heikin-ashi.ts))** and **Deterministic OHLC Renko Engine ([`renko.ts`](file:///e:/insiderview-desktop/src/chart-engine/renko.ts))** with strict volume attribution integrity.

### E. Cache & Historical Storage (`12%` weight — `92%` Verified = `11.04%`)
- **SQLite WAL Schema v2 (`backend/app/db/`)**:
  - Automatic migration from Schema v1 to Schema v2 (`schema_version = 2`), composite primary/foreign key `instrument_id`, `UNIQUE(instrument_id, timeframe, open_time_ms)` in `candles`, batched WAL writes, and real-time candle upserts.
- **Two-Tier Cache Isolation**:
  - Backend `BoundedMarketCache` (`upsert_candle`) and Frontend 32-series LRU cache (`BackendCommunicationClient.upsertCachedCandle`) key series by `${instrumentId}:${timeframe}` so Spot and Futures `BTCUSDT` never collide.

### F. Testing & Performance (`6%` weight — `85%` Verified = `5.10%`)
- **Backend Automated Tests (`pytest`)**: `41 passed` across `test_phase1_backend.py` (7 tests), `test_phase3_1_coindcx.py` (15 tests), `test_phase3_2_websocket.py` (9 deterministic tests), `test_phase3_2_overlap_audit.py` (9 deterministic historical-to-live overlap & endpoint tests), and `test_phase3_2_live_coindcx_ws.py` (1 live CoinDCX Spot & Futures WebSocket integration test).
- **Frontend Automated Tests (`vitest`)**: `30 passed` across `App.test.tsx` (3 tests), `ChartEngine.test.tsx` (7 tests), `Phase2_2.test.tsx` (15 tests), `Phase3_1.test.tsx` (3 tests), and `Phase3_2.test.tsx` (2 tests).
- **TypeScript Static Typecheck (`tsc`)**: `0 errors` (exit code `0`).

---

## 3. Pending Work

- **Phase 4 (Part 4 — `8%`)**: Direct Exness Official API integration for the 20 Forex instruments.
- **Phase 5 (Parts 6, 7, remaining 8% of Part 5 & remaining 50% of Part 8)**: 10-day local Footprint storage & startup historical trade backfill, Live Liquidity Scanner (up to 500 Bid + 500 Ask depth levels with automatic horizontal chart lines), and Delta/CVD/Footprint overlays.
- **Phase 6 (Part 10 — `5%`)**: PyInstaller backend bundle and Windows NSIS installer via `electron-builder`.

---

## 4. Known Limitations

1. **CoinDCX Public Trade Stream Ordering & Trade ID Limitation**: CoinDCX public `new-trade` Socket.IO payloads provide millisecond timestamp `T`, optional receive timestamp `RT` (Futures), price `p`, quantity `q`, maker flag `m`, symbol `s`, and product `pr` (`"spot"` or `"f"`), but do not expose a monotonic exchange sequence number or numeric trade ID on public WebSocket frames. Trades sharing an identical millisecond timestamp `T` are ordered deterministically by arrival sequence, and duplicate frames are filtered via a deterministic wire-field fingerprint (`has_explicit_trade_id = False`).
2. **Historical Trade Replay Limitation on Reconnect**: CoinDCX public REST APIs provide historical OHLCV candles rather than arbitrary time-window tick-by-tick trade replay. On WebSocket reconnect, the forming candle is reconciled against the REST candle endpoint and its snapshot watermark is advanced; if REST backfill fails during an outage, an explicit `DataGap` (`LIVE_WS_RECONNECT_GAP`) is recorded in SQLite and the candle is marked `[PARTIAL]`.
3. **Exness Forex Data Pending Phase 4**: The 20 Exness Forex instruments (`EXNESS:FOREX:*`) remain in `OFFLINE_CATALOG` mode until Phase 4.
