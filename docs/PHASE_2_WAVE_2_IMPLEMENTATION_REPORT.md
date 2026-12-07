# INSIDERVIEW DESKTOP — PHASE 2, WAVE 2: IMPLEMENTATION REPORT

**Phase:** Phase 2, Wave 2 — Timeframe & Chart Performance Optimization (Stage 2)  
**Target Directory:** `E:\Insiderview-Desktop`  
**Overall Project Baseline:** **46% — FROZEN**

---

## 1. Optimization Architecture Summary

Wave 2 resolved bottlenecks `BN-01` through `BN-08` across the React chart workspace, Canvas/Zustand state isolation, `HistoricalDataManager` caching/continuity, multi-chart coordination (`SecondaryChartSlot`), hardware performance profile wiring, and FastAPI backend singleflight + live-first broadcast paths—without altering UI design, deleting user SQLite databases, or modifying exchange scope (`NSE F&O` FYERS, `Exness`, `Binance Spot` only, `Deribit`; zero CoinDCX/Delta/Binance Futures).

---

## 2. Implemented Changes by File

### 2.1 High-Frequency Render Isolation & Canvas Formatting (`BN-01`, `BN-08`)
1. **[`src/components/chart/ChartLiveOverlays.tsx`](file:///E:/Insiderview-Desktop/src/components/chart/ChartLiveOverlays.tsx) (NEW):**
   - Extracted memoized leaf components `CandleCloseCountdownBadge`, `ChartIndicatorStatusList`, `FootprintOverlayHost`, and `BarStatsMatrixHost` out of the main chart workspace monolith so `1 s` countdown ticks, live bar updates (`latestLiveCandle`), and pixel-by-pixel crosshair moves (`crosshairData`) re-render only small leaf DOM elements.
   - Replaced linear full-series indicator recomputation on hover with `O(log N)` binary-search lookups (`findPointByTimeSec`, `findCandleByTimeSec`) against memoized indicator arrays.
2. **[`src/components/chart/CandlestickChartWorkspace.tsx`](file:///E:/Insiderview-Desktop/src/components/chart/CandlestickChartWorkspace.tsx):**
   - Removed top-level render subscriptions to `crosshairData`, `latestLiveCandle`, `hasLiveCandle`, `countdownNowMs`, `effectiveCandles`, and `indicatorStatusRows`.
   - Added `precomputedIndicatorMap` (`useMemo` keyed on `[candles, indicators, provider]`) shared by both `ChartIndicatorStatusList` and the indicator SVG overlay.
   - Overlapped `subscribeStream` with `loadInitialWindow` inside Effect #2 (passing `rendererFrameCapController.getProfileBudgets().initialCandleLimit` and `exclusiveView: !isMultiChartActive`).
   - Removed redundant mount-time `flushPendingLogicalRange()` call and debounced `scheduleSaveChartLogicalRange` (`120 ms` trailing debounce).
   - Gated synchronous React `useFlushSync` in `syncViewportNow` and `bumpSvgIfNeeded` on active pointer dragging (`useFlushSync && pointerDownOnChart`).
   - Replaced `drawings` / `activeDrawingTool` in Effect #2c dependencies with a lightweight `hasDeltaProfileTool` boolean (`BN-06`) and kept `footprintCandlesSortedRef.current` synchronized cleanly.
3. **[`src/chart-engine/CandlestickChartController.ts`](file:///E:/Insiderview-Desktop/src/chart-engine/CandlestickChartController.ts):**
   - Added `ZONED_DATE_FORMATTER_CACHE` (`getOrCreateZonedDateFormatter`) in `getZonedDateParts` to eliminate per-axis-tick `Intl.DateTimeFormat` allocations during pan, zoom, and crosshair sweep (`BN-08`).

### 2.2 Timeframe Switching, Historical Request Dedup & Gap Continuity (`BN-02`, `BN-03`, `BN-06`)
1. **[`src/utils/timeframe.ts`](file:///E:/Insiderview-Desktop/src/utils/timeframe.ts):**
   - Added optional `knownGaps` parameter to `isCandleSeriesContinuous` so documented exchange maintenance/closed-session `DataGap` intervals no longer trigger false cache evictions while genuine unexplained gaps still return `false` (`BN-03`).
2. **[`src/services/historical-data-manager.ts`](file:///E:/Insiderview-Desktop/src/services/historical-data-manager.ts) & [`src/services/backend-client.ts`](file:///E:/Insiderview-Desktop/src/services/backend-client.ts):**
   - Added `inFlightInitialLoads` singleflight deduplication inside `HistoricalDataManager.loadInitialWindow()`, `knownGaps`-aware continuity validation in `getSeriesWindow`, `loadInitialWindow`, and `fetchCandles`, and `applyHardwareProfileBudgets()`.
   - Added `{ skipIfUnchanged: true }` support to `flushPendingLogicalRange()` in `backend-client.ts` to skip no-op IPC/workspace writes on switch.
3. **[`src/components/chart/VolumeBubblesOverlay.tsx`](file:///E:/Insiderview-Desktop/src/components/chart/VolumeBubblesOverlay.tsx) & [`src/components/chart/TradingSessionsOverlay.tsx`](file:///E:/Insiderview-Desktop/src/components/chart/TradingSessionsOverlay.tsx):**
   - Cached `1m` base candles/footprint (`loaded1mKeyRef`) across timeframe switches in `VolumeBubblesOverlay` (`BN-06`) and added early returns in `syncNow` when `!enabledRef.current` / `!isVisibleRef.current` so disabled overlays never call `flushSync`.

### 2.3 Multi-Chart Coordination & Hardware Performance Profiles (`BN-04`, `BN-05`)
1. **[`src/utils/frameRateLimiter.ts`](file:///E:/Insiderview-Desktop/src/utils/frameRateLimiter.ts) & [`src/App.tsx`](file:///E:/Insiderview-Desktop/src/App.tsx):**
   - Added `HardwareProfileBudgets`, `PROFILE_BUDGETS` (`low-resource`, `balanced`, `high-performance`), and `getProfileBudgets()` to `RendererFrameCapController`.
   - Wired startup initialization in `App.tsx` (`detectOptimalProfile()` -> `setHardwareProfile()` -> `historicalDataManager.applyHardwareProfileBudgets()`).
2. **[`src/components/chart/SecondaryChartSlot.tsx`](file:///E:/Insiderview-Desktop/src/components/chart/SecondaryChartSlot.tsx):**
   - Wired `rendererFrameCapController.registerChartPanel` / `unregisterChartPanel` and `scheduleChartOverlay` for paced overlay scheduling across multi-chart cells.
   - Applied `secondarySlotLimit` budget, shared `historicalDataManager` cache reuse, non-exclusive `subscribeStream`, and `requestAnimationFrame`-coalesced `ResizeObserver` callbacks (`BN-04`).

### 2.4 Backend Singleflight Dedup, Local Aggregation & Live-First WS Broadcast (`BN-02`, `BN-03`, `BN-05`, `BN-07`)
1. **[`backend/app/market_data/__init__.py`](file:///E:/Insiderview-Desktop/backend/app/market_data/__init__.py):**
   - Bound active backend profile budgets via `self._perf_config = get_active_performance_config()`.
   - Added singleflight `_inflight_candle_requests` coalescing in `get_or_backfill_candles()` -> `_get_or_backfill_candles_impl()` so overlapping frontend/slot requests for the same series share one DB/backfill execution (`BN-02`).
   - Added `_crypto_gaps_explained()` check so documented `DataGap` intervals preserve Tier-1 and SQLite cache hits (`BN-03`).
   - Reordered `_persist_and_broadcast_candle_update()` so live WebSocket candle updates broadcast immediately before SQLite WAL writes, preventing SQLite lock contention from adding tail latency to live price updates (`BN-07`).

---

## 3. Regression Tests Added

- **[`src/test/Wave2PerformanceOptimization.test.ts`](file:///E:/Insiderview-Desktop/src/test/Wave2PerformanceOptimization.test.ts):** 3 frontend tests covering singleflight `loadInitialWindow` deduplication, `knownGaps` continuity preservation, and hardware profile budget scaling (`low-resource` vs `balanced` vs `high-performance`).
- **[`backend/tests/test_wave2_performance_optimization.py`](file:///E:/Insiderview-Desktop/backend/tests/test_wave2_performance_optimization.py):** 2 backend tests covering `_inflight_candle_requests` singleflight coalescing in `get_or_backfill_candles` and live-first WS broadcast ordering in `_persist_and_broadcast_candle_update`.
