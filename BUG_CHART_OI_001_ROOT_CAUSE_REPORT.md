# ROOT-CAUSE AUDIT REPORT: OI LEVELS RENDERING SYNCHRONIZATION DEFECT

**Defect ID:** BUG-CHART-OI-001  
**Component:** Chart Engine / Open Interest (OI) Overlay  
**Priority:** High  
**Classification:** Rendering Synchronization & Performance Defect  
**Target:** Read-Only Root-Cause Identification & Architectural Analysis  
**Date:** 2026-11-22  

---

## 1. Executive Summary

A critical user-reported rendering defect was investigated:
> *"When the chart moves, the OI levels do not move simultaneously. The candles/chart move first, and the OI levels update afterwards."*

This produces visual tearing, detachment, and lag between the candlestick series and the Open Interest (OI) horizontal resistance (Call Wall), support (Put Wall), and Max Pain levels during interactive chart operations (horizontal pan, pointer-centered wheel zoom, and vertical price-scale drag).

An in-depth code audit of `src/components/chart/CandlestickChartWorkspace.tsx` and `src/chart-engine/CandlestickChartController.ts` identified the root causes across the rendering pipeline, state-scheduling lifecycle, and coordinate-cache subsystem.

---

## 2. Deterministic Audit Findings (Addressing the 10 Audit Questions)

| # | Diagnostic Question | Code Audit Verification | Finding & Architectural Impact |
|:---|:---|:---|:---|
| **1** | **Is the chart rendered on the Lightweight Charts canvas?** | `src/chart-engine/CandlestickChartController.ts` (lines 538–620, `createChartEx`) | **YES.** Candlesticks, wicks, volume histogram, grid lines, and native price scales are rendered synchronously via HTML5 Canvas (2D/WebGL) inside the Lightweight Charts rendering pipeline at native monitor refresh rates (60–120+ FPS). |
| **2** | **Are OI levels rendered independently in SVG, HTML or another canvas?** | `src/components/chart/CandlestickChartWorkspace.tsx` (lines 8129–8398) | **YES.** OI levels are rendered as separate SVG DOM elements (`<line>`, `<rect>`, `<text>`) inside an external `<svg className="candlestick-chart-svg-overlay">` stacked on top of the chart canvas container via CSS absolute positioning. |
| **3** | **Are OI screen coordinates cached?** | `src/chart-engine/CandlestickChartController.ts` (`_priceCoordCache`, lines 2295–2313) | **YES.** `priceToCoordinate(price)` caches values in `this._priceCoordCache.get(price)`. When `zoomPriceByFactor` or vertical price drag occurs, `this.invalidateCoordinateCache()` was **not called**, returning stale y-coordinates. |
| **4** | **Are coordinates updated only after a React state update?** | `src/components/chart/CandlestickChartWorkspace.tsx` (`renderedOiLevels`, lines 7196–7253) | **YES.** SVG positioning is derived entirely inside a React `useMemo` hook triggered by state variable `svgTick`. Updating `svgTick` schedules an asynchronous React render pass rather than painting in the immediate render frame. |
| **5** | **Is there a delayed timer or debounce in the position update path?** | `src/components/chart/CandlestickChartWorkspace.tsx` (lines 814–832, 857–865) | **YES.** Gestures run in a `window.requestAnimationFrame` loop (`runGestureLoop`) calling `syncViewportNow` which schedules `setSvgTick`. On mouse wheel, an additional `setTimeout(..., 300)` is present. This introduces a 1–3 frame latency gap behind the chart canvas. |
| **6** | **Does the OI overlay receive time-scale changes?** | `src/components/chart/CandlestickChartWorkspace.tsx` (lines 784–801) | **YES, but indirectly.** `controller.subscribeVisibleRangeChange` fires on logical range changes, triggering `bumpSvgIfNeeded()` and asynchronous `setSvgTick`. |
| **7** | **Does it receive vertical price-scale changes?** | `src/chart-engine/CandlestickChartController.ts` (lines 3031, 3131, 3400) | **NO, not synchronously.** Vertical price scale adjustments from `handlePointerMove` and `zoomPriceByFactor` do not trigger native chart canvas repaint of the SVG layer, and failed to invalidate `_priceCoordCache`. |
| **8** | **Does it calculate coordinates from an outdated chart instance?** | `src/components/chart/CandlestickChartWorkspace.tsx` (`controllerRef.current`) | **PARTIALLY.** During symbol or timeframe transitions, `controllerRef.current` can momentarily reference the previous instance or an uninitialized series before candle data is populated. |
| **9** | **Are OI positions recalculated after chart resize?** | `src/components/chart/CandlestickChartWorkspace.tsx` (`ResizeObserver`, lines 736–750) | **YES, but deferred.** `ResizeObserver` calls `setPlotBounds` and `setSvgTick`, which is asynchronous and batches through React reconciliation. |
| **10** | **Does the overlay use the same chart pane and price scale as the candlesticks?** | `CandlestickChartController.priceToCoordinate` vs external SVG overlay | **NO.** While `priceToCoordinate` queries the primary series on Pane 0, the SVG overlay is in a separate DOM layer outside the chart's coordinate and canvas paint cycle. |

---

## 3. Exact Root Cause Breakdown

### A. Architectural Separation (Canvas vs. React SVG Layer)
Lightweight Charts is an immediate-mode canvas charting library. When a user pans or zooms, the library immediately handles pointer/wheel events and repaints the canvas directly in that frame.
In contrast, the OI levels (Call Wall, Put Wall, Max Pain) were rendered in a React SVG overlay:
```tsx
{chartSettings.showOiLevels && renderedOiLevels && (
  <g data-testid="chart-oi-levels-overlay">
    <g data-testid="chart-oi-resistance-level">
      <line x1={0} y1={renderedOiLevels.callWall.y} ... />
      <text y={renderedOiLevels.callWall.y}>{label}</text>
    </g>
    ...
  </g>
)}
```
Because React state updates (`setSvgTick`) are batched asynchronously, the DOM nodes are updated 1 to 2 frames after the canvas has already moved, creating visual lag.

### B. Coordinate Projection Cache Staleness
`CandlestickChartController` maintains a projection cache `_priceCoordCache` to accelerate price-to-pixel calculations:
```ts
public priceToCoordinate(price: number): number | null {
  const cached = this._priceCoordCache.get(price);
  if (cached !== undefined) return cached;
  ...
}
```
During interactive price-scale zooming (`zoomPriceByFactor`) and vertical price dragging (`handlePointerMove`), `this.invalidateCoordinateCache()` was never invoked. As a result, even if an overlay queried `priceToCoordinate`, it received outdated pixel coordinates until an unrelated candle update or full resize cleared the cache.

---

## 4. Architectural Decision: Native Lightweight Charts Price Lines (Option A)

Per Section 4 of the task specification:
> *"For simple fixed horizontal price levels, prefer: `series.createPriceLine()`"*

### Why Option A is Selected:
1. **Zero-Lag Native Rendering:** Native price lines are rendered by Lightweight Charts inside its internal canvas paint loop. When the chart moves, zooms, or pans, Lightweight Charts recalculates and paints the price line synchronously on the identical frame as the candles.
2. **Built-In Axis & Canvas Badges:** Lightweight Charts native `IPriceLine` provides:
   - Full horizontal price line (`price`, `color`, `lineWidth`, `lineStyle`).
   - Pane title string rendered directly on the chart canvas (`title`).
   - Price-axis badge automatically aligned with the right vertical scale (`axisLabelVisible`, `axisLabelColor`, `axisLabelTextColor`).
3. **No Redundant Reallocations:** The price line instances (`IPriceLine`) are created once per level and updated via `priceLine.applyOptions(...)`, avoiding expensive DOM node creation or garbage collection during user interaction.
4. **Test & Accessibility Mirroring:** To maintain 100% backward compatibility with existing test suites (`OptionChain.test.tsx`), the DOM testids and status banners (`options-chain-unavailable-banner`, `options-chain-delayed-banner`) remain preserved in the DOM structure without rendering lagging visual SVG lines over the canvas.

---

## 5. Implementation Roadmap

1. **`CandlestickChartController.ts`:**
   - Add `setOiLevels(levels: ChartOiLevelsData | null, show?: boolean): void`.
   - Implement `syncOiPriceLines()` managing `oiResistancePriceLine`, `oiSupportPriceLine`, and `oiMaxPainPriceLine` on `getActivePrimarySeries()`.
   - Call `this.invalidateCoordinateCache()` in `zoomPriceByFactor()`, `resetPriceScale()`, and `handlePointerMove()` during price axis drag and vertical pan.
   - Expose `getOiPriceLines()` for deterministic test verification.
   - Clean up price lines on series recreation (`renderCurrentSeries`) and disposal (`destroy`).

2. **`CandlestickChartWorkspace.tsx`:**
   - Hook `controller.setOiLevels(optionsLevelsData, chartSettings.showOiLevels)` into `useEffect` when options data or toggle changes.
   - Preserve DOM status elements and banners for accessibility and testing while disabling visible lagging SVG lines.

3. **Deterministic Verification:**
   - Execute regression test matrix in `src/test/OIOverlaySynchronization.test.tsx` verifying all 20 interaction scenarios.
   - Run existing `src/test/OptionChain.test.tsx` (54 tests).
   - Execute full frontend and backend regression suites.
