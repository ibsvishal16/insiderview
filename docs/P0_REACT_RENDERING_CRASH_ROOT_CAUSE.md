# P0 Emergency React Rendering Crash — Root Cause Analysis

**Issue:** Application displays `Interface Rendering Recovery` on startup (`Minified React error #185` in packaged build; `Maximum update depth exceeded` in development mode).  
**Status:** Root cause reproduced, isolated, and fixed.  
**Product Scope:** No user database or workspace settings were reset or modified on disk during diagnosis. All profile reproductions ran against read-only `sqlite3.backup()` clones in isolated temporary `APPDATA` directories.

---

## 1. Exact Crash Signature & Component Stack

### Packaged Build Reproduction
Reproduced against an isolated clone of `%APPDATA%\InsiderviewDesktop\data\market.sqlite3` with active user `e9130e05-fc1c-40bc-9f12-395ed2c4a61f`'s saved `user_workspace_settings` rows applied:
- Screen displayed: `Interface Rendering Recovery`
- Thrown React error: `Minified React error #185`
- Captured stack sequence: `Object.updateChartSettings` <- `onRenkoAtrBoxLocked` <- `renderCurrentSeries`

### Unminified Development Mode Reproduction (`http://127.0.0.1:5173/`)
Exact React error and component stack captured:
- Error: `Maximum update depth exceeded. This can happen when a component repeatedly calls setState inside useEffect...`
- Stack:
  - `setState`
  - `Object.updateChartSettings` (`src/store/useAppStore.ts`)
  - `CandlestickChartController.onRenkoAtrBoxLocked` (`src/components/chart/CandlestickChartWorkspace.tsx`)
  - `CandlestickChartController.renderCurrentSeries` (`src/chart-engine/CandlestickChartController.ts`)
- Component boundary: `<CandlestickChartWorkspaceComponent>` -> `GlobalErrorBoundary`

---

## 2. Profile Matrix: Fresh vs. Existing User Data

| Profile Type | Outcome Before Fix | Reason |
| :--- | :--- | :--- |
| **Fresh profile** | Mounted cleanly (`WORKSPACE_SHELL_MOUNTED`) | Default chart type is `candlestick` without the persisted Renko ATR state below. |
| **Existing user profile** (`e9130e05-fc1c-40bc-9f12-395ed2c4a61f`) | Crashed into `Interface Rendering Recovery` (`#185` / `Maximum update depth exceeded`) | Saved workspace state triggered an infinite synchronous Renko anchor lock loop. |

---

## 3. Exact Trigger State in Existing User Profile

User `e9130e05-fc1c-40bc-9f12-395ed2c4a61f` persisted 5 rows in `user_workspace_settings`, including:
- `activeChartType`: `"renko"`
- `activeTimeframe`: `"1W"`
- `renkoMethod`: `"ATR"`
- `renkoLockedAtrBoxes['BINANCE:SPOT:BTCUSD|1W|14|1']`: `7020.950342278337`
- `renkoLockedAnchors['BINANCE:SPOT:BTCUSD|1W|14|1']`: absent / `None`
- Stored `BINANCE:SPOT:BTCUSD` `1W` history (`486` candles) starts at `open = 3229.22`, which is strictly less than `boxSize = 7020.9503`.

---

## 4. Mechanism of the Infinite Update Loop

1. `calculateRenkoBricks()` (`src/chart-engine/renko.ts`) computed the bottom-of-lattice initial anchor price:
   $$\text{initialAnchorPrice} = \lfloor (\text{open} + \epsilon) / \text{boxSize} \rfloor \times \text{boxSize} = 0$$
   and returned `resolvedAnchor = { anchorTimeMs, anchorPrice: 0 }`.
2. `CandlestickChartController.renderCurrentSeries()` (`src/chart-engine/CandlestickChartController.ts`) saw no locked anchor for key `BINANCE:SPOT:BTCUSD|1W|14|1` and invoked `onRenkoAtrBoxLocked(lockKey, boxSize, { anchorTimeMs, anchorPrice: 0 })`.
3. `CandlestickChartWorkspace` (`src/components/chart/CandlestickChartWorkspace.tsx`) called `updateChartSettings(...)` (`src/store/useAppStore.ts`), which delegated to `sanitizeChartSettings()` (`src/chart-engine/chart-settings.ts`).
4. Both `sanitizeChartSettings()` and `renko.ts` enforced `anchorPrice > 0` instead of `anchorPrice >= 0`:
   - `anchorPrice: 0` was silently discarded from `renkoLockedAnchors`.
   - `sanitizeChartSettings()` simultaneously allocated brand-new `{}` object references for `renkoLockedAtrBoxes` and `renkoLockedAnchors`.
5. `updateChartSettings` emitted a Zustand state update because of the new references -> `CandlestickChartWorkspace` `useEffect([chartSettings])` called `controller.applySettings(chartSettings)`.
6. `CandlestickChartController.applySettings()` checked raw reference inequality (`prevSettings.renkoLockedAnchors !== this.currentSettings.renkoLockedAnchors`), evaluated `true`, and re-invoked `renderCurrentSeries()`.
7. Because `renkoLockedAnchors[lockKey]` had been discarded, `renderCurrentSeries()` immediately emitted `onRenkoAtrBoxLocked` again with `{ anchorTimeMs, anchorPrice: 0 }`.
8. This synchronous cycle repeated more than 50 nested updates until React aborted with `Maximum update depth exceeded` / `Minified React error #185`, tripping `GlobalErrorBoundary` into `Interface Rendering Recovery`.
