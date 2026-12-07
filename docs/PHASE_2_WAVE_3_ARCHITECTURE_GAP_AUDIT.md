# INSIDERVIEW DESKTOP — PHASE 2, WAVE 3: ARCHITECTURE GAP AUDIT

**Milestone:** Phase 2 — Wave 3 (Stage 1 Read-Only Audit)  
**Target Workspace:** `E:\Insiderview-Desktop`  
**Previous Milestones:** Phase 1 `DONE`, Phase 2 Wave 1 `ACCEPTED`, Phase 2 Wave 2 `PASS`  
**Overall Project Baseline:** **46% — FROZEN**  
**Stage 1 Source Modification:** **NONE** *(strictly read-only inspection)*

---

## 1. Executive Capability Matrix (Objectives A–G)

*(Note: Objective H runtime scalability metrics are detailed separately in [`PHASE_2_WAVE_3_PERFORMANCE_BASELINE.md`](file:///E:/Insiderview-Desktop/docs/PHASE_2_WAVE_3_PERFORMANCE_BASELINE.md).)*

| Objective | Domain | What Already Exists (Verified Code) | Critical Gaps / Defects Found | Severity | Implementation Needed? |
|---|---|---|---|---|---|
| **A. Unified Market Data Engine** | Normalization, timestamps, sequences, dedup, aggregation, OB, provenance | `NormalizedTradeEvent` (`trade_processor.py:26-48`), `NormalizedInstrument` (`types.py:75-117`), `RealTimeCandleEngine` (`candle_engine.py`), `OrderBookEngine` (`orderbook_engine.py`), `aggregate_candles` (`aggregator.py`) | No unified event envelope across Trade/Quote/Depth/Candle; `LiveTradeProcessor.process_raw_trade` is dead code (`arrival_seq=0`); 3 duplicate live candle engines (`RealTimeCandleEngine`, Exness `_forming_bars`, FYERS `_fyers_forming_bars`); silent `recv_ms`/`now_ms` fallback; fabricated FYERS sequences; Deribit `_on_deribit_depth` `AttributeError` (`snapshot_generation` vs `sync_generation`) & `get_timesales_data` `TypeError` (`provenance=` vs `source=`) | `HIGH` | **Yes** |
| **B. Central Subscription Manager** | Shared leases, refcounting, multi-consumer isolation | `StreamLeaseManager` (`stream_leases.py:58-291`), `SubscriptionScheduler` (`subscription_scheduler.py:175-573`), `MarketDataService._active_view_timeframes` (`__init__.py:284`) | `StreamLeaseManager` wired ONLY to `ScannerRuntimeManager` (without `subscribe_coro`/`unsubscribe_coro_factory`); `MarketDataService` bypasses leases completely; frontend `unsubscribeStream` (`backend-client.ts:1046`) has **0** component callers; Binance `2x` same-symbol/diff-TF drops previous `@kline`; `begin_historical_transition` wipes sibling live series; switching back to `1x` kills OrderBook/OptionChain feeds | `HIGH` | **Yes (Priority)** |
| **C. WS Feed Health Manager** | 9 health dimensions, 7 failure modes, quiet vs stalled feed | Per-adapter state, `binance/ws.py` REST witness & watchdog, `exness/live.py` 30s watchdog, `OrderBookPanel` 3s local watchdog, `marketHours.ts` open/closed clock | **Missing:** `lastClientMessageAtMs` & `lastFrontendChartUpdateAtMs`; `lastOrderbookUpdateAtMs` omitted from `feedHealth`; global `lastCandleUpdatedAtMs`/`lastBroadcastCompletedAtMs` copied identically across all 4 providers; Binance trade-silence masked by depth/kline; Deribit reports `HEALTHY` whenever `CONNECTED`; Exness `record_heartbeat()` runs on data frames; no per-instrument/session stale thresholds; chart UI ignores `feedHealth` | `HIGH` | **Yes** |
| **D. Automatic Recovery Engine** | Disconnect, backoff, resume, replay, REST reconcile, `DataGap` | Wave 1 `WebSocketConnectionManager` 512-event critical replay + `UnifiedAlertEngine` acks (`ws/__init__.py`); Binance silence gap recovery (`__init__.py:3841-3959`); `data_gaps` SQLite table (`schema.sql:60-72`) | No SQLite `trades` or `stream_cursors` table; `detect_startup_data_gaps` is dead code (`__init__.py:3961-3998`, `1W/1M` bug); Binance `TRANSPORT_DISCONNECT` (`instrument_id=None`) skips `_recover_binance_trade_gap` and calls `mark_local_overflow` instead of `mark_series_reconnect_gap`; **zero** reconnect candle/dataset reconciliation for Exness, FYERS, Deribit; native Binance/FYERS/Deribit don't write `data_gaps` | `HIGH` | **Yes** |
| **E. Historical & Realtime Sync** | Separate pipelines, live protection, deterministic merge | `_inflight_candle_requests` singleflight (`__init__.py:1776-1829`); `RealTimeCandleEngine` finality & watermark overlap (`candle_engine.py:211-352,766-828`); `restoreLatestWindow` live tail preservation | Background/initial REST writes (`get_or_backfill_candles`, `get_inner_footprint_data`, `get_volume_profile_data`) overwrite newer live forming bars in SQLite & Tier-1 `BoundedMarketCache` and hardcode `is_complete=True` (FYERS/VP/InnerFP); `HistoricalDataManager.loadInitialWindow` overwrites `liveCandle`; `seriesCache` key ignores `limit` (150-bar secondary truncates 350-bar active); Footprint uses UTC buckets on FYERS `>=30m` | `HIGH` | **Yes (Targeted)** |
| **F. Independent Chart Lifecycle** | Isolated controllers, slots, settings, cleanup | `ChartViewportSlot.tsx`, `SecondaryChartSlot.tsx`, `CandlestickChartWorkspace.tsx`, `CandlestickChartController`, `rendererFrameCapController` | Swapping `CandlestickChartWorkspace` <-> `SecondaryChartSlot` destroys & recreates LWC controllers/observers on every focus switch; `SecondaryChartSlot` quick-TF corrupts `activeTab` (`updateActiveTabInfo`); `slotIndex` & `isDark` deps teardown & re-subscribe secondary charts on close/theme toggle | `HIGH` | **Yes** |
| **G. Backpressure & Priority** | Dual-lane queues, coalescing, overflow, acks, Electron supervision | Wave 1 `ClientQueueView` (`CRITICAL` vs `REPLACEABLE` coalescing + `ws_queue_overflow`, `ws/__init__.py:79-218`); `AggregateByteBudgetManager` (`byte_budget.py`) on Binance & Exness | `electron/backend-supervisor.ts:1975-1985` overwrites `lastWsSeq` *before* `resume` on `ws_queue_overflow` (returns `0` missed events); auto-acks alerts from Electron main before UI confirmation (`1987-1999`); **no** Electron main periodic health timer (`App.tsx:513` pauses when hidden); Deribit/FYERS/WS lack ingress queues & `byte_budget`; renderer ignores `ws_queue_overflow`/`ws_sequence_gap` | `HIGH` | **Yes** |

---

## 2. Objective A — Detailed Unified Market Data Engine Audit

### 2.1 Event Normalization Model Gaps
- **Trades:** `NormalizedTradeEvent` (`backend/app/market_data/trade_processor.py:26-48`) is well-structured, **but** `LiveTradeProcessor.process_raw_trade()` (`trade_processor.py:93-315`) is **never called** by any adapter in `backend/app/`. Instead, Binance (`binance/ws.py:1758`), Deribit (`deribit/ws.py:180`, `market_data/__init__.py:5832`), and FYERS (`market_data/__init__.py:533`) instantiate `NormalizedTradeEvent` directly with `arrival_seq=0`.
- **Quotes, Depth, Candles & Lifecycle Events:** No unified internal envelope exists. Quotes use `ExnessQuoteTick` (`exness/normalizer.py:42-75`) for Exness vs untyped dicts in Deribit (`deribit/ws.py:220-233`) and FYERS (`fyers/live.py:961-980`). Depth events are adapted ad-hoc into `InstrumentOrderBook` (`orderbook_engine.py:161`). Candles alternate between dicts (`candle_engine.py`, `market_data/__init__.py:301`, `exness/live.py:328`), `ExnessHistoricalBar` (`exness/normalizer.py:78-121`), and `CandleInput` (`db/__init__.py:113-168`).

### 2.2 Timestamp & Sequence Integrity Violations
1. **Silent `now_ms` / `recv_ms` Fallbacks Masking Missing Exchange Timestamps (`HIGH`):**
   - `binance/ws.py:524-525,1591,1603,1725-1727,1798,1992-1999` & `binance/client.py:325,669,837`
   - `exness/live.py:1883-1886` (`_ensure_ts` injects `timestamp_ms = now_ms` before normalizer checks it)
   - `fyers/live.py:896,954-959,992-997` (HSM `dp|` depth frames lack exchange ts -> `time.time() * 1000`)
   - `deribit/ws.py:213,231`, `deribit/client.py:232`, & `market_data/__init__.py:5843` (`receive_timestamp_ms = timestampMs` on REST seed)
2. **Fabricated FYERS Sequences & Quantities (`HIGH`):**
   - `market_data/__init__.py:303-304,419-420,505-506,531-539` generates local monotonic `_fyers_depth_seq` & `_fyers_trade_seq` (`trade_id = f"fyers:{inst_id}:{ts_ms}:{t_seq}"`, `has_explicit_trade_id=False`). `fyers/live.py:1004,1008` sets synthetic `quantity=1.0` on text messages.
3. **Critical Deribit OrderBook & TimeSales Runtime Crashes (`HIGH`):**
   - `market_data/__init__.py:4282` passes `generation=book.snapshot_generation` inside `_on_deribit_depth()`, raising `AttributeError` because `InstrumentOrderBook` defines `sync_generation` (`orderbook_engine.py:182`), and ignores `prev_change_id`.
   - `market_data/__init__.py:5847` calls `self.timesales_store.record_trade(ev, provenance="DERIBIT_FUTURES_REST")`, raising `TypeError` (`record_trade` expects `source=`, `orderbook_engine.py:1462`).
4. **Provenance & Schema Integrity (`MEDIUM`):**
   - `backend/app/db/schema.sql:42` `candles.product_type` CHECK constraint omits `'OPTIONS'` (orderflow tables were migrated at `db/__init__.py:814-977`, `candles` was not).
   - `CandleInput.source` truncates at 64 chars (`db/__init__.py:135`), risking truncation of `_DEGRADED_*` suffixes parsed by substring match (`db/__init__.py:2688-2700`).
   - `_on_binance_feed_interruption` (`market_data/__init__.py:3802-3809`) calls `mark_local_overflow` instead of `mark_series_reconnect_gap`/`mark_reconnect_gap`, mislabeling disconnect gaps as `DEGRADED_LOCAL_OVERFLOW`.

---

## 3. Overlapping / Duplicate Systems Inventory

1. **Three Separate Live Candle Formation Engines:** `RealTimeCandleEngine` (`candle_engine.py` for Binance/Deribit), `ExnessLiveMarketData._forming_bars` (`exness/live.py:328`), and `MarketDataService._fyers_forming_bars` (`market_data/__init__.py:301` — drops older buckets & overwrites `close` without event-time ordering at `624-654`).
2. **Unused `LiveTradeProcessor` vs Adapter-Local Dedup:** `LiveTradeProcessor` (`trade_processor.py`) duplicates LRU trade dedup logic implemented separately inside `BinanceTradeDeduplicator` (`binance/ws.py:250-446`), `DeribitFuturesWebSocketAdapter._is_duplicate_trade` (`deribit/ws.py:146-152`), `ExnessQuoteDeduplicator` (`exness/live.py:107-184`), `BucketTradeMeta` (`candle_engine.py`), `FootprintAggregatorEngine` (`footprint_engine.py`), and `TimeSalesStore` (`orderbook_engine.py`).
3. **Disconnected Subscription Layers:** `StreamLeaseManager` (`scanner` only), `MarketDataService._active_view_timeframes` (`chart`), and raw adapter maps (`_fyers_subscriptions`, etc.) + broken re-export module `backend/app/scanner/stream_leases.py:3-7` (imports non-existent `LeaseResult`/`StreamLease`).
4. **Dual Frontend Candle Caches (`limit`-blind) & 6+ WS Listeners:** `backendClient.seriesCache` (32 entries, ignores `limit`) alongside `HistoricalDataManager.seriesMap` (16 entries), plus 6+ separate `window.insiderview.stream.onEvent` subscriptions across workspace/slots/overlays/panels.
5. **Four Queue/Coalescing Layers:** Un-coalesced FIFO ingress queues on Binance/Exness (while Deribit/FYERS have zero ingress buffering), 100ms/200ms `_orderbook_broadcast_tasks` (`market_data/__init__.py:4046-4075`), Wave 1 `ClientQueueView` (`ws/__init__.py`), and component refs (`TimeSalesPanel.tsx:179`).
