# INSIDERVIEW DESKTOP — PHASE 2, WAVE 2: BOTTLENECK ANALYSIS & OPTIMIZATION PLAN

**Phase:** Phase 2, Wave 2 — Stage 1 Evidence-Based Root Cause Analysis  
**Target Directory:** `E:\Insiderview-Desktop`  
**Overall Project Baseline:** **46% — FROZEN**

---

## 1. Prioritized Bottleneck Registry

| ID | Area | Current Behavior | Measured Latency / Cost | Exact Root Cause (Verified File + Line Range) | Severity |
|---|---|---|---|---|---|
| **BN-01** | **Render Cascade / Crosshair & Live Ticks** | Moving cursor or receiving live ticks re-renders the entire `9,810`-line chart workspace | `fps_1x_crosshair_sweep` = **`9.58 FPS`** (`104.34 ms`/frame); `2h` crosshair = **`9.51 FPS`**; `1x` idle 1% low = **`9.23 FPS`** (`99.9 ms` p95); `2h` pan = **`12.54 FPS`** | `CandlestickChartWorkspace.tsx:568,607-609,786-817,7383-7447`: Subscribes directly to `crosshairData`, `latestLiveCandle`, and 1s `countdownNowMs` state; clones full `candles` into `effectiveCandles` (`L7383`) and recomputes `computeIndicatorSeries(effectiveCandles, ind)` inside `useMemo` (`L7422`) on every cursor pixel or tick, forcing synchronous reconciliation of all canvas overlays and toolbar/legend JSX. | `HIGH` |
| **BN-02** | **Timeframe & Historical Pipeline Waterfall / Blocking REST** | Serial `loadInitialWindow -> subscribeStream` waterfall + `auto_backfill=False` still hits external REST on empty/non-continuous SQLite | `5m`: **`1,681.2 ms`**, `30m`: **`2,218.0 ms`**, `6h`: **`1,341.2 ms`**; backend `15m` cold DB read = **`649.47 ms`**; uncached `6h` = **`1,008.47 ms`** | 1) `CandlestickChartWorkspace.tsx:1360-1469` chains `subscribeStream()` inside `loadInitialWindow().then(...)` and flushes logical range twice (`L1362,1467`).<br>2) `historical-data-manager.ts:298-417` has no in-flight dedup map on `loadInitialWindow`.<br>3) `backend/app/market_data/__init__.py:2947,2971,3127` re-invokes `get_or_backfill_candles` inside `subscribe_live_series`.<br>4) When DB has fine candles (`1m`/`1h`) but lacks higher TF (`6h`/`12h`) or `is_stored_fresh` fails on idle tail, backend blocks on Binance REST even with `auto_backfill=False` (`market_data/__init__.py:2202`) instead of serving available SQLite / aggregating locally + backfilling asynchronously. | `HIGH` |
| **BN-03** | **Aggressive Cache Eviction on Any Gap** | Single missing historical candle deletes in-memory & SQLite cache hits across all 3 layers | Repeats full REST pagination & backfill (~`1–2 s`) + increases rate-limit risk | `src/utils/timeframe.ts:377-446`, `historical-data-manager.ts:163,325`, `backend-client.ts:374`, `market_data/__init__.py:1895,2076`: `isCandleSeriesContinuous` scans all bars and discards the entire series if any old bar-to-bar gap exceeds 1 TF step without consulting recorded `DataGap` metadata. | `HIGH` |
| **BN-04** | **4x Multi-Chart Memory Surge, Unmount Thrash & Slot Startup** | Switching to `4x` spiked backend RAM to `578 MB` and initial activate stalled; clicking a slot unmounts/remounts charts | `4x` `activateMs` = **`20,001.3 ms`**; backend RAM `284.4 MB` -> **`570.31 MB`** (`1,417 MB` tree WS); `4x` slot switch destroys & recreates `28` canvases | 1) `ChartViewportSlot.tsx:88-100` swaps `{isActive ? <CandlestickChartWorkspace /> : <SecondaryChartSlot />}` on slot click, destroying active & target LightweightCharts controllers and forcing duplicate fetches.<br>2) `SecondaryChartSlot.tsx:78-84,128-161` mounts independently without subscribing non-active slot feeds when needed or sharing fetched candle payloads cleanly, and `subscribe_live_series` (`exclusiveView=True`) tears down prior slot subscriptions on multi-chart. | `HIGH` |
| **BN-05** | **Dead Hardware Performance Profiles** | `low-resource` / `balanced` / `high-performance` exist as configs but are unwired at runtime | Backend config unused (`__init__.py:90`); frontend `setHardwareProfile` / `detectOptimalProfile` never called (`0` call sites) | `backend/app/market_data/performance_profiles.py` & `src/utils/frameRateLimiter.ts`: Profiles never initialize at app startup and do not scale visible candle limits (`initialLimit` / `maxActiveCandles`), overlay redraw cadence (`heatmap`/`footprint`), indicator calculation throttling, or multi-chart concurrency. | `MEDIUM` |
| **BN-06** | **Redundant Overlay & Drawing Dependency Refetches** | Switching TFs or moving a drawing clears and refetches footprint / `1m` volume bubbles | Unnecessary HTTP/IPC bursts + visual flicker on drawing move or TF switch | `CandlestickChartWorkspace.tsx:2035-2163` includes `drawings` & `activeDrawingTool` in Effect #2c deps, clearing `footprintCandlesMapRef` + refetching footprint whenever any drawing changes; `VolumeBubblesOverlay.tsx:124-187` includes `timeframe` in deps and refetches `500` `1m` candles + `260` `1m` footprint clusters per TF switch. | `MEDIUM` |
| **BN-07** | **Live Candle DB Write Before WS Broadcast** | `_persist_and_broadcast_candle_update` awaits SQLite writes prior to broadcasting tick over WS | Adds unnecessary SQLite lock wait onto critical live-tick broadcast path | `backend/app/market_data/__init__.py:4100-4157`: Awaits up to 2 `insert_candle` SQLite transactions before calling `_runtime_ws_manager.broadcast("live_candle_update", ...)` on every tick. Wait-free Tier-1 cache update + immediate WS broadcast (while persisting asynchronously or batching forming bar persistence) cuts live tick broadcast jitter while keeping completed candles persisted safely. | `MEDIUM` |
| **BN-08** | **Axis `Intl.DateTimeFormat` Allocation + Workspace Flush Churn** | Creates new `Intl.DateTimeFormat` per axis tick/crosshair label + double workspace saves on TF switch | Extra GC pressure & IPC writes on every pan/zoom/TF switch | `CandlestickChartController.ts:231-241` allocates `new Intl.DateTimeFormat` on every tick label; `CandlestickChartWorkspace.tsx:1362,1467` calls `flushPendingLogicalRange()` without `skipIfUnchanged` and on every TF effect run. | `LOW` |

---

## 2. Prioritized Stage 2 Implementation Plan

Every optimization below strictly preserves all Wave 1 fixes, exchange scope (`NSE F&O`, `Exness`, `Binance Spot`, `Deribit`), and existing user databases/settings:

### Priority 1 (`BN-01` & `BN-08` — Frontend Render Isolation & Canvas Allocation)
1. **Isolate High-Frequency UI State (`crosshairData`, `latestLiveCandle`, `countdownNowMs`) out of `CandlestickChartWorkspace`:**
   - Extract lightweight memoized leaf subcomponents (`ChartLegendHeader`, `ChartStatusCountdown`) that subscribe individually to `crosshairData`, `countdownNowMs`, and `latestLiveCandle`, OR read `candlesRef` / O(1) indexed lookup (`candlesByTimeMap`) for hovered OHLCV/indicator values instead of cloning `effectiveCandles` and re-running `computeIndicatorSeries()` on every cursor move!
   - Remove `crosshairData`, `latestLiveCandle`, and `countdownNowMs` subscriptions from the top-level 9,810-line `CandlestickChartWorkspace` body (keep `useRef` mirrors inside callbacks where needed).
   - Remove unnecessary array slice/clone (`[...candles.slice(0, -1), latestLiveCandle]`) on live ticks for indicator legend lookup.
2. **Cache `Intl.DateTimeFormat` instances by `(timezone)` in `CandlestickChartController.ts`** to eliminate per-frame formatter allocations during axis/crosshair formatting.

### Priority 2 (`BN-02` & `BN-03` — Fast Timeframe Switching, Request Dedup, Cache Continuity, Non-Blocking Backfill)
1. **`HistoricalDataManager.loadInitialWindow()` + `BackendClient.fetchCandles()`:**
   - Add per-key in-flight request deduplication (`inFlightInitialLoads`) in `HistoricalDataManager` so concurrent callers share a single IPC/HTTP request.
   - Make initial window render **non-blocking** when cache/SQLite returns partial/stale bars (`autoBackfill: false` or quick initial fetch first, or serve stale cache immediately while background refresh runs with stale-while-revalidate when gaps are known `DataGap`s!).
   - Fix continuity invalidation (`getSeriesWindow`, `loadInitialWindow`, `fetchCandles`): do **not** purge the entire cached window if missing bars correspond to already-known `gaps` (`DataGap`), and validate continuity cleanly without triggering endless full reloads on historical gaps.
2. **Eliminate Serial Waterfall & Duplicate Backend Work (`CandlestickChartWorkspace.tsx` Effect #2 & `backend/app/market_data/__init__.py`):**
   - Overlap `historicalDataManager.loadInitialWindow(...)` and `backendClient.subscribeStream(...)` (skip awaiting candles before calling `subscribeStream`, OR use `subscribeStream({ skipHistoryFetch: true })` / fast-path cache reuse inside `subscribe_live_series` when `get_or_backfill_candles` already populated Tier-1 `cache` within the last few seconds!). Even cleaner & zero regression risk: inside `subscribe_live_series`, check Tier-1 `cache` first when `auto_backfill=False` so it doesn't redo SQLite/REST if fresh candles were just loaded!
   - Replace double `flushPendingLogicalRange()` on TF unmount/remount with `saveUserWorkspaceProfile({ skipIfUnchanged: true })` + debounce/dirty check.
3. **Instant Backend SQLite Higher-TF Aggregation (`backend/app/market_data/__init__.py`):**
   - When `get_or_backfill_candles` misses target timeframe in SQLite (e.g., `6h`, `12h`, `2h`, `3h`) for Binance Spot / Exness / Fyers, check if finer SQLite base bars (`1h` / `15m` / `5m` / `1m`) exist in DB and aggregate locally in SQLite/memory FIRST (~`10–30 ms`) before hitting slow external REST, AND respect `auto_backfill=False` cleanly when local DB/aggregated candles are available!

### Priority 3 (`BN-06` — Overlay Refetch Elimination)
1. **`CandlestickChartWorkspace.tsx` Effect #2c:** Remove `drawings` array & `activeDrawingTool` from triggering full footprint cache wipe & network refetch! Track a lightweight boolean `hasDeltaProfileTool` (`useMemo` over `drawings` tool types + `activeDrawingTool`) so moving/adding a trendline NEVER wipes or refetches footprint data.
2. **`VolumeBubblesOverlay.tsx`:** Keep `1m` base candles + `1m` footprint cache keyed by `(targetInstrumentId, targetSymbol)` without clearing/refetching on `timeframe` changes (`1m` base candles are identical across `5m`, `15m`, `30m`, `1h`).

### Priority 4 (`BN-04` — Multi-Chart `2x` / `4x` Stability & Memory)
1. **Prevent Canvas/Controller Destruction & Backend Burst on Multi-Chart Activation & Slot Switch:**
   - Ensure `SecondaryChartSlot` shares `historicalDataManager` / cached windows (`initialLimit` scaled cleanly by hardware profile & layout slot count, avoiding duplicate fetches) and keep multi-chart subscriptions non-exclusive (`exclusiveView: false` when `multiChartLayout !== '1x'`) so cells keep live updates cleanly without unsubscribing peers.
   - Stabilize `ChartViewportSlot` rendering so toggling or interacting doesn't trigger redundant full-tree cascade renders, and cap background idle overlay redraws on inactive slots cleanly.

### Priority 5 (`BN-05` & `BN-07` — Live Pipeline + Hardware-Aware Profiles)
1. **Wire Hardware Performance Profiles (`low-resource` / `balanced` / `high-performance`):**
   - Initialize `rendererFrameCapController` from detected hardware profile at startup (`App.tsx`) + expose profile getter/setter helpers cleanly so:
     - `low-resource`: bounds initial/active candle window (`250` / `8,000`), throttles heavy footprint/heatmap redraw cadence (`30 fps` cap on overlays / `2` max simultaneous live multi-chart slots throttled), reduces background indicator/prefetch frequency while preserving ALL critical price/candle/alert integrity.
     - `balanced`: default (`350` / `20,000` active candles, adaptive frame pacing, standard multi-chart).
     - `high-performance`: full depth (`500` / `35,000` active candles, `120+` native frame cap, eager prefetch).
   - Wire `get_active_performance_config()` in `backend/app/market_data/__init__.py` to control WS/batch sizes cleanly (non-breaking) and broadcast live candle WS updates (`_runtime_ws_manager.broadcast`) **before** non-critical forming-bar SQLite WAL persistence (keeping completed candle persistence atomic & tracked).
