# INSIDERVIEW DESKTOP — PHASE 2, WAVE 3: CHART LIFECYCLE AUDIT

**Milestone:** Phase 2 — Wave 3 (Objective F — Stage 1 Read-Only Audit)  
**Target Workspace:** `E:\Insiderview-Desktop`  
**Overall Project Baseline:** **46% — FROZEN**

---

## 1. Current Multi-Chart & Slot Architecture (`ChartViewportSlot`, `SecondaryChartSlot`, `CandlestickChartWorkspace`)

### 1.1 Focus Switch Tears Down Both Chart Controllers (`HIGH`)
- **Single-active-chart store design (`src/store/useAppStore.ts`):** Active chart state (`candles`, `selectedInstrumentId`, `selectedSymbol`, `activeTimeframe`, `activeChartType`, `isCandleVisible`, `drawings`, `indicators`, `chartSettings`, `footprintSettings`, `volumeProfileSettings`, `isHeatmapActive`, `streamState`, `latestLiveCandle`, `candleLoadError`, `isLoadingCandles`, `isReplayActive`) is stored in global top-level slices rather than per-tab/per-slot records. `ChartTabItem` carries only tab metadata (`id`, `title`, `instrumentId`, `symbol`, `exchange`, `timeframe`, `chartType`, `tabType`, `optionChainUnderlying`, `optionChainProvider`).
- **`ChartViewportSlot.tsx:16-104` Conditional Mount Swap:** Renders `{isActive ? <CandlestickChartWorkspace /> : <SecondaryChartSlot tab={tab} ... />}`.
  - Clicking an inactive cell flips `isActive` on both the old and new active cells.
  - Both cells unmount and destroy their LightweightCharts instances (`CandlestickChartWorkspace.tsx:1275-1288`: removes listeners, disconnects `ResizeObserver`, calls `controller.destroy()`; `SecondaryChartSlot.tsx:153-161`: unregisters frame panel, cancels `resizeRaf`, disconnects `ResizeObserver`, calls `chart.remove()`), then mount and fetch/subscribe fresh in both slots (`14` canvases in `2h`, `28` canvases in `4x`).
  - Only `historicalDataManager.seriesMap` and `savedLogicalRanges[sKey]` persist across the swap.

### 1.2 Isolation Defects Across Slots & Controls
1. **`HIGH` — Secondary Slot Quick-TF Corrupts Active Tab (`SecondaryChartSlot.tsx:206-216`):**
   - `handleTimeframeChange` on an inactive `SecondaryChartSlot` calls `useAppStore.getState().updateActiveTabInfo({ timeframe: tf })` (`line 209`) **before** updating its own `tab.id` (`211-213`), overwriting the **active** tab's timeframe in `chartTabs`!
2. **`HIGH` — `slotIndex` & `isDark` In Effect Dependencies Trigger Gratuitous Rebuilds (`SecondaryChartSlot.tsx:162,167`):**
   - `panelKey = secondary-slot-${slotIndex}-${tab.id}` puts `slotIndex` in the mount effect's dependency array (`line 162`). Closing another tab or reordering shifts remaining slots' `slotIndex`, forcing surviving `SecondaryChartSlot`s to destroy/recreate their LWC charts and re-subscribe streams.
   - Including `isDark` in line `162` similarly destroys all secondary LWC charts and re-subscribes their streams on dark/light toggle (instead of calling `chart.applyOptions()`).
3. **`HIGH` — Secondary Slot Truncates Active Slot Cache (`backend-client.ts:275-277`, `SecondaryChartSlot.tsx:101-118`, `CandlestickChartWorkspace.tsx:1365-1368`):**
   - `SecondaryChartSlot` requests `secondarySlotLimit` (e.g. `150` balanced / `250` high-perf) directly from `backendClient.fetchCandles` (bypassing `HistoricalDataManager.inFlightInitialLoads`). Because `backendClient.getCacheKey` ignores `limit`, when a secondary slot populates `seriesCache` with `150` bars, an active workspace requesting `350` bars hits `seriesCache` (`356-394`) and receives truncated `150`-bar data.
4. **`HIGH` — Zero `unsubscribeStream` + Popout `exclusiveView` Cross-Window Conflict (`backend-client.ts:1046`, `CandlestickChartWorkspace.tsx:1364,1377,1448-1460`):**
   - Closing Chart A (`useAppStore.ts:5653-5709`) or switching a slot's symbol/TF never calls `unsubscribeStream`; abandoned streams keep streaming & broadcasting. Switching `4x -> 1x` doesn't re-run Effect #2 (`multiChartLayout` missing from deps); conversely, opening a popout window in `1x` (`exclusiveView: true`) can tear down main-window multi-chart backend subscriptions because `exclusiveView` is global.
5. **`LOW` — Feature & Cancellation Parity Gaps (`SecondaryChartSlot.tsx:103-118,162,197,280`):**
   - `fetchCandles` inside `SecondaryChartSlot` lacks an `isCancelled` guard; hardcodes `CandlestickSeries` ignoring `tab.chartType`; formats price as `$${lastPrice.toFixed(2)}` regardless of instrument `pricePrecision`; omits `isReplayActive` gating; and silently swallows errors (`console.warn` / `.catch(() => {})`) with no stale/error indicator.

---

## 2. Memory & Pooling Architecture Decision (No Premature Controller Pool)

Per Wave 3 governance (`Do not introduce a controller pool or persistent hidden chart instances unless profiling demonstrates that the benefit justifies the additional memory cost`):
- Measured packaged EXE telemetry (`wave3_objh_baseline.json` & Wave 2 `wave2_after_results.json`):
  - `1x` -> `2h` -> `4x` total tree WorkingSet remains tightly bounded (`1,103.8 MB` -> `1,088.6 MB` -> `1,078.6–1,163.0 MB`; JS heap `19.8–40.5 MB`), with slot-switch settle at `163.4 ms` (`2h`) and `194.7 ms` (`4x`) — largely aided by `HistoricalDataManager` LRU reuse (`16` series / `32` `seriesCache`).
- **Recommendation for Stage 2:** **Do NOT add a heavy offscreen LWC controller pool.** Instead:
  1. Fix `SecondaryChartSlot` quick-TF (`updateActiveTabInfo` bug), `slotIndex`/`isDark` teardown deps (use `tab.id` key & `chart.applyOptions`), `isCancelled`, and `seriesCache` `limit` key bug.
  2. Wire per-slot consumer IDs (`slot:${tab.id}`) into `StreamLeaseManager` so slot focus switches acquire/reuse leases smoothly without unsubscribing or resetting shared `RealTimeCandleEngine` live state.
  3. Move per-tab chart view state (`drawings`/`indicators`/`settings`/`streamState`/`candles` slice or per-slot state map) gradually where independent Chart A/B/C isolation requires it, starting with subscription + live-tick + settings isolation.
