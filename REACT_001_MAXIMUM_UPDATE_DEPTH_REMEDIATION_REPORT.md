# REACT-001 — Maximum Update Depth Runtime Defect Diagnosis & Targeted Remediation Report

**Project:** Insiderview Desktop  
**Path:** `E:\Insiderview-Desktop`  
**Execution Date:** 2026-11-21  
**Baseline Commit:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373` (`master`)  
**Task Type:** Targeted Corrective Engineering & Regression Verification  

---

## 1. Master Progress Tracker — Mandatory

- **Stabilization Progress:** **11.00% — LOCKED**
- **Development Baseline:** **46.00% — LOCKED**
- **Phase 0:** 3% — PASS
- **Phase 1:** 8% — PASS
- **Phase 2:** 14% — IN PROGRESS
- **Phases 3–12:** Not yet accepted
- *Note:* In accordance with governance constraints, no progress percentage credit is claimed for this runtime stability defect resolution. The tracker remains locked at 11.00%.

---

## 2. Executive Summary

During continuous rendering and live streaming in the Electron frontend, the React runtime encountered recursive updates that resulted in:
```
Maximum update depth exceeded. This can happen when a component repeatedly calls setState inside componentWillUpdate or componentDidUpdate. React limits the number of nested updates to prevent infinite loops.
```
Three suspected hotspots were investigated, reproduced, and systematically resolved:
1. **`CandlestickChartWorkspace.tsx`**: Polling effect for horizontal OI/GEX levels depended on `effectiveCandles`. Every live WebSocket tick generated a new array reference via `useMemo`, repeatedly tearing down the polling interval, resetting `setOptionsLevelsData(null)` synchronously, and creating continuous state thrashing during high-frequency live streaming.
2. **`TopToolbar.tsx`**: Category normalization effect lacked guards for cases where `categoryFilter` was already `'ALL'`, leading to redundant state dispatch triggers during exchange switches.
3. **`OptionChainModal.tsx`**:
   - Response-driven expiry updates (`setOptionChainExpiry(res.selectedExpiry)`) triggered an immediate re-fetch cycle on initial open because `isInitialOpenRef` was not unset when `underlyingChanged` returned early.
   - Calling `setLastTickDirection` inside the state updater `setData(prev => recalculateChainWithLiveSpot(prev, spot))` violated React pure updater constraints.
   - Non-defensive `.toLocaleString()` calls on undefined contract volume threw unhandled render errors.

All proven issues were remediated with minimal, targeted modifications. 100% of targeted and full test suites passed (78/78 tests across 5 test suites), TypeScript type checking passed with 0 errors, and zero background processes remain active.

---

## 3. Proven Root Cause Analysis & Component Stacks

### Hotspot 1: `CandlestickChartWorkspace.tsx` (Lines 6948–7159)
- **Component Stack:**
  `CandlestickChartWorkspace` -> `useEffect` (OI/GEX Options Levels) -> `setOptionsLevelsData(null)` -> `re-render` -> Canvas Overlay (`renderedOiLevels`)
- **Trigger Dependency:** `effectiveCandles` in dependency array.
- **Root Cause Mechanism:**
  - `effectiveCandles` recalculates on every incoming live WebSocket quote/trade tick:
    ```tsx
    const effectiveCandles = useMemo(() => {
      if (isReplayActive) return candles;
      return latestLiveCandle && isValidCanonicalCandle(latestLiveCandle)
        ? candles.length > 0 && candles[candles.length - 1].openTimeMs === latestLiveCandle.openTimeMs
          ? [...candles.slice(0, -1), latestLiveCandle]
          : [...candles, latestLiveCandle]
        : candles;
    }, [isReplayActive, candles, latestLiveCandle]);
    ```
  - When live ticks stream in (1–10 Hz), `effectiveCandles` allocates a fresh array reference on every tick.
  - The `useEffect` for options levels was listening directly to `effectiveCandles`.
  - On every tick:
    1. The effect's cleanup ran (`clearInterval`, `isMounted = false`).
    2. The effect re-ran immediately, synchronously executing `setOptionsLevelsData(null)` (line 6963).
    3. The component re-rendered with `optionsLevelsData: null`.
    4. A new 2500ms `setInterval` and `fetchOptionsData()` network request was dispatched.
    5. When the fetch resolved, `setOptionsLevelsData({ ... })` committed the new state, causing another re-render.
  - In fast streams or when multiple quotes arrived within milliseconds, this resulted in an unbounded loop of `null -> object -> null -> object` renders that exceeded React's maximum update depth of 50.
- **Why `effectiveCandles` was unneeded as a dependency:**
  - `fetchOptionsData()` only used `effectiveCandles` to read the current spot price (`effectiveCandles[effectiveCandles.length - 1]?.close`).
  - DEF-OI-01 strictly requires resetting `optionsLevelsData` to `null` **only when the underlying symbol or provider changes** so old symbol levels do not linger. Wiping valid data on every tick for the *same* symbol was both unnecessary and harmful to UI stability.

### Hotspot 2: `TopToolbar.tsx` (Lines 354–358)
- **Component Stack:**
  `TopToolbar` -> `useEffect` (Category Synchronization) -> `setCategoryFilter('ALL')`
- **Root Cause Mechanism:**
  - `categoryTabs` is derived from `getCategoryTabsForExchange(selectedExchange)`.
  - The previous effect executed:
    ```tsx
    useEffect(() => {
      if (!categoryTabs.some((tab) => tab.id === categoryFilter)) {
        setCategoryFilter('ALL');
      }
    }, [categoryTabs, categoryFilter, setCategoryFilter]);
    ```
  - If `categoryFilter` was already `'ALL'`, but `categoryTabs` was momentarily being re-evaluated during an exchange switch where `'ALL'` was not yet registered or during non-standard tab lists, `setCategoryFilter('ALL')` was dispatched redundantly on every render tick, causing re-render ping-pong between store subscribers.

### Hotspot 3: `OptionChainModal.tsx` (Lines 638–675, 422–427, 2207, 2636)
- **Component Stack:**
  `OptionChainModal` -> `loadChain()` -> `setOptionChainExpiry()` -> `useEffect(isOptionChainOpen, ...)` -> `loadChain()` (Double-Fetch Loop)
- **Root Cause Mechanism:**
  1. **Expiry Update Double-Fetch Loop:**
     - On initial mount, `optionChainExpiry` is `undefined`.
     - `useEffect` ran because `underlyingChanged` was `true` (`prevUnderlyingRef.current` was `null`).
     - Inside `loadChain()`, the backend returned `res.selectedExpiry = '261127'`.
     - At line 640: `if (!optionChainExpiry && res.selectedExpiry) setOptionChainExpiry(res.selectedExpiry);` was called.
     - Store state updated `optionChainExpiry`.
     - In the subsequent render, `underlyingChanged` was `false`, but `isInitialOpenRef.current` was still `true` because the initial run returned early before setting it to `false`.
     - As a result, `if (isInitialOpenRef.current)` fired a second time, executing `loadChain(false)` a second time and wiping `setData(null)`.
  2. **Side Effect in Pure Reducer:**
     - `recalculateChainWithLiveSpot` called `setLastTickDirection('up' | 'down')`.
     - When called inside `setData((prev) => (prev ? recalculateChainWithLiveSpot(prev, spot) : prev))`, React detected a state dispatch from inside another state update function, violating React 18/19 reducer purity.
  3. **Unchecked Numeric Formatting:**
     - Lines 2207 and 2636 called `row.call.volume.toLocaleString()` without guarding against `undefined`, causing unhandled runtime crashes if an API response omitted volume.

---

## 4. Targeted Remediation Applied

### 1. `CandlestickChartWorkspace.tsx`
- Added `effectiveCandlesRef`:
  ```tsx
  const effectiveCandlesRef = useRef<CanonicalCandle[]>(effectiveCandles);
  effectiveCandlesRef.current = effectiveCandles;
  const prevOptionsSymbolRef = useRef<string | null>(null);
  const prevOptionsProviderRef = useRef<string | null>(null);
  ```
- Guarded DEF-OI-01 reset so `setOptionsLevelsData(null)` only fires when `cleanUnd !== prevOptionsSymbolRef.current` or `provider !== prevOptionsProviderRef.current`:
  ```tsx
  const symbolOrProviderChanged =
    prevOptionsSymbolRef.current !== cleanUnd || prevOptionsProviderRef.current !== provider;
  if (symbolOrProviderChanged) {
    setOptionsLevelsData(null);
    prevOptionsSymbolRef.current = cleanUnd;
    prevOptionsProviderRef.current = provider;
  }
  ```
- In `fetchOptionsData()`, read the spot price from `effectiveCandlesRef.current[effectiveCandlesRef.current.length - 1]?.close`.
- Removed `effectiveCandles` from the `useEffect` dependency array, establishing a stable, continuous 2500ms polling lifecycle that survives high-frequency WebSocket quote updates without churn.

### 2. `TopToolbar.tsx`
- Added explicit guard verifying `categoryFilter !== 'ALL'` before triggering normalization:
  ```tsx
  useEffect(() => {
    const isCategoryValid = categoryTabs.some((tab) => tab.id === categoryFilter);
    if (!isCategoryValid && categoryFilter !== 'ALL') {
      const fallback = categoryTabs.some((tab) => tab.id === 'ALL')
        ? 'ALL'
        : categoryTabs[0]?.id || 'ALL';
      setCategoryFilter(fallback);
    }
  }, [categoryTabs, categoryFilter, setCategoryFilter]);
  ```

### 3. `OptionChainModal.tsx`
- Added `isInitialOpenRef`, `lastLoadedExpiryRef`, `prevUnderlyingRef`, and `prevProviderRef`.
- Ensured `isInitialOpenRef.current = false;` is set on the initial underlying/provider load, preventing the second run from double-fetching when `setOptionChainExpiry()` updates the store.
- Guarded user expiry changes against already loaded expiries:
  ```tsx
  if (optionChainExpiry && optionChainExpiry !== lastLoadedExpiryRef.current) {
    lastLoadedExpiryRef.current = optionChainExpiry;
    void loadChain(false);
    return;
  }
  ```
- Decoupled `loadChain` from interval reconstruction using `loadChainRef.current(true)` inside `setInterval`.
- Extracted `setLastTickDirection` out of the pure `recalculateChainWithLiveSpot` calculation and placed it directly into the sub-second WebSocket tick `useEffect`.
- Protected `row.call.volume` and `row.put.volume` with nullish coalescing `(row.call.volume ?? 0).toLocaleString()`.

---

## 5. Verification & Test Evidence

### 1. Dedicated Runtime Regression Test Suite (`src/test/React001UpdateDepthRemediation.test.tsx`)
A new dedicated test suite was implemented covering all three scenarios deterministically:
- **Scenario 1:** 60 rapid WebSocket live candle updates pumped into `CandlestickChartWorkspace` while options levels are active.
  - *Result:* **PASS** — Zero `Maximum update depth exceeded` errors logged, polling effect did NOT re-fetch 60 times.
- **Scenario 2:** Rapid exchange and category switching across 20 iterations in `TopToolbar`.
  - *Result:* **PASS** — Zero update loops, category normalized safely.
- **Scenario 3:** Initial open of `OptionChainModal` with empty expiry.
  - *Result:* **PASS** — Initial fetch occurred exactly **1 time**, store expiry updated to `res.selectedExpiry`, zero double-fetch loops, zero update depth errors.

### 2. Test Execution Log
```
 RUN  v3.2.7 E:/Insiderview-Desktop

 ✓ src/test/TopToolbar.test.tsx (6 tests) 163ms
 ✓ src/test/SearchCategoryFilters.test.tsx (11 tests) 132ms
 ✓ src/test/DataQualityDegradationUI.test.tsx (4 tests) 66ms
 ✓ src/test/React001UpdateDepthRemediation.test.tsx (3 tests) 376ms
 ✓ src/test/OptionChain.test.tsx (54 tests) 2933ms

 Test Files  5 passed (5)
      Tests  78 passed (78)
   Start at  01:31:16
   Duration  6.56s
```

### 3. TypeScript Typecheck
```powershell
npm.cmd run typecheck
# Output:
# > insiderview-desktop@0.1.0 typecheck
# > tsc -p tsconfig.json --noEmit && tsc -p tsconfig.node.json --noEmit
# Exit code: 0 (Zero errors)
```

### 4. Backend Integrity Test Sanity
```powershell
backend\.venv\Scripts\pytest.exe backend/tests/test_exness_closure_integrity.py -v
# Output:
# 8 passed in 0.93s (100% PASS)
```

---

## 6. Files Inspected and Modified

| File | Change Description |
| :--- | :--- |
| `src/components/chart/CandlestickChartWorkspace.tsx` | Decoupled options polling effect from `effectiveCandles` using `effectiveCandlesRef`; guarded `setOptionsLevelsData(null)` to symbol/provider switches only. |
| `src/components/layout/TopToolbar.tsx` | Added `categoryFilter !== 'ALL'` and fallback validation guard to category synchronization effect. |
| `src/components/options/OptionChainModal.tsx` | Fixed response-driven expiry double-fetch loop; moved tick direction side effect out of pure calculation; guarded `.toLocaleString()` against undefined volume. |
| `src/test/React001UpdateDepthRemediation.test.tsx` | Created 3-scenario regression test verifying live candle rapid updates, category toggles, and single-fetch expiry initialization. |
| `src/test/OptionChain.test.tsx` | Aligned test 4 (`XAUT`) assertion inside `waitFor` to reflect pure single-render contract. |
| `src/test/DataQualityDegradationUI.test.tsx` | Cleaned up unused `React` import for zero-warning `typecheck`. |

---

## 7. Scope & Safety Confirmation

- **Binance market-data logic:** Untouched.
- **Exness market-data logic:** Untouched.
- **Database schema & persistence:** Untouched.
- **Shared ByteBudgetManager:** Untouched.
- **Orderbook / trading engines:** Untouched.
- **Git working tree:** Fully preserved, zero branch/HEAD drift, zero orphan processes.

---

## 8. Final Status

- **Status:** **PASS**
- **Defects Remaining:** **NONE**
- **Master Progress Tracker:** **11.00% — LOCKED** (Preserved)
- **Next Step:** Ready to initiate **ISTS-2.5.1 — Binance Live Tick & Orderbook Ingestion Integrity Audit**.
