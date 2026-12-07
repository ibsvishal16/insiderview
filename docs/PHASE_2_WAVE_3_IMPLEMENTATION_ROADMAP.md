# INSIDERVIEW DESKTOP — PHASE 2, WAVE 3: STAGE 2 IMPLEMENTATION ROADMAP

**Milestone:** Phase 2 — Wave 3 (Proposed Stage 2 Plan — **Awaiting Project-Owner Approval**)  
**Target Workspace:** `E:\Insiderview-Desktop`  
**Overall Project Baseline:** **46% — FROZEN**

---

## 1. Prioritized Stage 2 Implementation Sequence

*(No production code has been modified in Stage 1. Execute sequentially only after project-owner approval.)*

### Phase A — Critical Safety, Crashes & Electron Supervision Bugs *(Highest ROI, Lowest Architectural Risk)*
1. **Fix `electron/backend-supervisor.ts` Recovery & Supervision (`HIGH`):**
   - Fix `ws_queue_overflow` cursor ordering (`1975-1985`): preserve previous `lastWsSeq` (or `missedSeqStart - 1`) before sending `resume`.
   - Defer `alert_delivery_ack` until renderer confirms receipt/display (`1987-1999`, `alert_engine.py:170-188`).
   - Add main-process periodic health timer + auto-restart on unexpected backend crash exit (`300-310`, `365-428`).
2. **Fix Deribit & Binance Immediate Runtime Bugs (`HIGH`):**
   - Fix `_on_deribit_depth` `book.snapshot_generation` -> `book.sync_generation` (`market_data/__init__.py:4282`) and validate `prev_change_id` continuity.
   - Fix `get_timesales_data` `provenance=` -> `source=` (`market_data/__init__.py:5847`).
   - Fix `_on_binance_feed_interruption` (`3784-3785,3802-3809`): fan out connection-level `TRANSPORT_DISCONNECT` (`instrument_id=None`) to all active `binance_spot_ws._subscriptions` and call `mark_series_reconnect_gap`/`mark_reconnect_gap` instead of `mark_local_overflow`.
3. **Fix Secondary Slot Corruption & Cache Truncation (`HIGH`):**
   - Fix `SecondaryChartSlot.handleTimeframeChange` (`209`) so it updates only its own `tab.id`, never `activeTab`.
   - Remove `slotIndex` & `isDark` from `SecondaryChartSlot` chart teardown/re-subscribe dependencies (use `tab.id` panel key and `chart.applyOptions`).
   - Include `limit` / requested range sufficiency in `backendClient.getCacheKey` / cache hit validation (`backend-client.ts:275-277`) and route `SecondaryChartSlot` fetches through `HistoricalDataManager.loadInitialWindow` singleflight.

### Phase B — Central Subscription & Consumer Lease Manager (`Objective B` Priority)
1. **Unify `StreamLeaseManager` into `MarketDataService`:**
   - Wire `app.state.lease_manager` cleanly into both `MarketDataService` and `ScannerRuntimeManager` (and fix broken `backend/app/scanner/stream_leases.py` exports).
   - Register explicit consumer owner IDs across chart slots (`slot:${tabId}`), OrderBook/Heatmap panels, OptionChain, and Scanners (`StreamLeaseManager`), using `subscribe_coro` / `unsubscribe_coro_factory` on `0 -> 1` and `1 -> 0` transitions.
   - Support multi-timeframe subscriptions safely per instrument on `BinanceWebSocketAdapter` (store `set[str]` of kline streams rather than overwriting a single `kline_stream`), prune stale TFs on TF switch across Exness/FYERS/Binance, filter forming-bar broadcasts against active leases, and release WS client leases cleanly on WS disconnect.
   - Wire `backendClient.unsubscribeStream` (`subscribeStream` / `unsubscribeStream` per slot owner ID) cleanly across `CandlestickChartWorkspace`, `SecondaryChartSlot`, and `closeChartTab` without letting one slot's `exclusiveView` kill peer windows/panels.
   - Expand `SubscriptionScheduler` pacing to FYERS & Deribit and fix Exness `PENDING_LIMITS` fallback contradiction (`exness/live.py:571-605,971-985`).

### Phase C — Historical / Realtime Integrity & Unified Event Normalization (`Objectives A & E`)
1. **Protect Live Ticks & Bars From Background / Initial Historical Overwrite (`HIGH`):**
   - Guard `DatabaseManager.insert_candle` / `insert_candles_batch` and `BoundedMarketCache.put_series` against overwriting newer live forming bars or downgrading live OHLCV, and fix `is_complete=True` hardcoding in `get_inner_footprint_data`, `get_volume_profile_data`, and FYERS REST (`bucket_end_ms <= now_ms`).
   - Update `HistoricalDataManager.loadInitialWindow` (`historical-data-manager.ts:406-434`) to preserve `existing?.liveCandle` newer than fetched history (matching `restoreLatestWindow`).
   - Guard concurrent `subscribe_live_series` against calling `begin_historical_transition()` on an already-live series (`2x`/`4x` same-symbol/TF); add watermark overlap protection on `_on_binance_ws_reconnected`.
2. **Unify Event Normalization, Timestamps & Candle Formation (`HIGH` / `MEDIUM`):**
   - Route live trade ingestion through unified `NormalizedTradeEvent` + central trade/quote/depth/candle envelope without fabricating sequences or masking missing `exchange_ts` (`timestampSource = "EXCHANGE" | "LOCAL_RECEIVE_FALLBACK"`).
   - Consolidate FYERS / Exness / `RealTimeCandleEngine` candle formation semantics (using `compute_provider_bucket_start_ms` + event-time `open`/`close` ordering, plus IST alignment in `FootprintAggregatorEngine`), and preserve `candles` `'OPTIONS'` schema constraint cleanly via non-destructive migration if needed.

### Phase D — Feed Health Manager & Automatic Cross-Provider Recovery (`Objectives C & D`)
1. **Complete 9-Dimension Feed Health Model & Per-Instrument Thresholds:**
   - Separate per-provider/per-series `lastHeartbeatAtMs`, `lastOrderbookUpdateAtMs`, `lastCandleUpdatedAtMs`, `lastBroadcastCompletedAtMs`, `lastClientMessageAtMs`, and `lastFrontendChartUpdateAtMs`.
   - Fix Binance trade-only silence detection (`binance/ws.py:1880-1884`), FYERS index/0-vol `_last_trade_at_ms`, Exness data-frame heartbeat conflation, and Deribit hardcoded `"HEALTHY"`.
   - Support configurable per-provider/asset-class stale timeouts and exchange session status (distinguishing quiet/closed markets from stalled feeds in both backend and UI banners / `OhlcHeader`).
2. **Cross-Provider Recovery & Durable Cursors:**
   - Persist `stream_cursors` (non-destructive additive table) + enable startup offline gap detection (`detect_startup_data_gaps` fixed for all providers and `1D`/`1W`/`1M`).
   - Implement `on_reconnected` candle + `DataGap` + derived dataset reconciliation hooks for Exness, FYERS, Deribit, and Binance transport disconnects (plus jittered backoff on FYERS and `data_gaps` persistence on native Binance/FYERS/Deribit).

### Phase E — High-Throughput Backpressure & Renderer IPC Pacing (`Objectives G & H`)
1. **Mitigate `682 msgs/sec` Quad-Chart Burst (`HIGH`):**
   - Separate coalesced count from dropped count in `ws/__init__.py:519-522`.
   - Frame-batch / coalesce high-frequency `live_trade_update` / `live_footprint_update` UI delivery without saturating the `512`-slot critical replay ring (reserving `CRITICAL` replay guarantee for alerts, incidents, control/reconciliation, and required discrete transitions), add ingress queue & `byte_budget.py` bounds on Deribit/FYERS, replace Binance per-drop `create_task` with a bounded overflow queue, and handle `ws_queue_overflow` / `ws_recovery_required` / `feedHealth` cleanly in a single centralized frontend event dispatcher.

---

## 2. Regression Risks & Mitigation

| Area | Key Regression Risk | Mitigation Strategy |
|---|---|---|
| **Subscription Leasing (`Phase B`)** | Premature unsubscribes or orphaned scanner/option-chain streams if owner IDs collide or fail cleanup | Explicit owner prefixes (`chart:slot:<id>`, `panel:orderbook:<id>`, `scanner:<id>`); release-on-WS-disconnect hook; preserve existing Wave 1 scanner & scope tests (`test_phase6_2`, `test_scope_001`) |
| **DB / Cache Merge Guards (`Phase C`)** | Failing to repair legitimate corrupted historical bars if completeness guard is too strict | Allow explicit `force_reconcile` / REST finalized bars (`is_complete=True` & `bucket_end_ms <= now_ms`) to replace unfinalized forming estimates via monotonic rules |
| **SQLite Schema Compatibility (`Phase C/D`)** | Modifying existing `candles` table risking user database lock or corruption | Additive migration only (`stream_cursors` table); never drop/recreate historical `candles`; verify with `sqlite_wal_durability` tests on a backup DB |
| **WS Priority Tuning (`Phase E`)** | Losing Wave 1 guarantees for alerts or stream incidents | Keep `ALERT_TRIGGERED`, `stream_incident`, `stream_overflow_incident`, `candles_reconciled`, control acks strictly on `CRITICAL` non-evicting priority lane + re-run `test_wave1_ws_and_sqlite_remediation.py` |

---

## 3. Required Test Suite for Stage 2 Acceptance

1. **Multi-Consumer & Multi-Chart Subscription Tests (`backend` + `frontend`):**
   - Same symbol, different TFs (`BTCUSD 15m` + `BTCUSD 1h`) keeps both `@kline_15m` and `@kline_1h` active.
   - Same symbol, same TF across 2 slots does NOT clear `RealTimeCandleEngine` live candle state; closing Slot A preserves Slot B & OrderBook/OptionChain; disconnecting `/ws` releases orphaned client leases.
   - `SecondaryChartSlot` quick-TF never mutates `activeTab`, `seriesCache` never serves `150` bars for a `350`-bar query, `slotIndex`/`isDark` change never tears down LWC charts.
2. **Historical vs Realtime Overwrite & Sync Tests:**
   - Concurrent `loadInitialWindow` + live WS tick preserves newer tick in `HistoricalDataManager` and backend Tier-1/SQLite (`autoBackfill`, `inner_footprint`, `volume_profile`, FYERS).
3. **Feed Health & Backpressure Recovery Tests:**
   - All 9 health dimensions & 7 failure modes (`trade-only silence`, `quiet market` vs `stalled`, `backend-no-broadcast`, `frontend-no-update`).
   - Electron `ws_queue_overflow` replays exact missed sequences (`missedSeqStart..missedSeqEnd`) without advancing cursor past overflow; `alert_delivery_ack` awaits renderer confirmation; main-process health monitor restarts crashed/hung backend when hidden.
4. **Cross-Provider Recovery & Startup Gap Tests:**
   - Deribit `_on_deribit_depth` & `get_timesales_data` runtime regressions.
   - Binance transport disconnect (`instrument_id=None`) fans out to active subscriptions cleanly with `DEGRADED_DISCONNECT_GAP`.
   - Startup gap detection across FYERS, Exness, Binance, Deribit (`1m`, `1h`, `1D`, `1W`, `1M`).
5. **Re-Run Packaged EXE Objective H Benchmark:** Re-verify `4x` multi-instrument burst targets (`< 100 ms` delivery p95, `>= 55 FPS`, bounded replay buffer) & full Wave 1/2 regression suites.
