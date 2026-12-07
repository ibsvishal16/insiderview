# P0 Emergency React Rendering Crash — Remediation Report

**Defect Fixed:** Infinite React re-render / Zustand update loop on startup when rendering Renko ATR charts with `anchorPrice: 0` (`open < boxSize`).  
**Safety Policy Enforced:** User databases and saved settings were preserved intact; `ErrorBoundary` / `GlobalErrorBoundary` recovery behavior was kept enabled without suppression.  
**Pre-Edit Backups:** Saved under `C:\Users\ibsvi\.gemini\antigravity\brain\24de8dea-eef5-4e7f-b540-27526adcd939\scratch\backup_p0_react_crash_20261201\` (`renko.ts`, `chart-settings.ts`, `CandlestickChartController.ts`, `CandlestickChartWorkspace.tsx`, `useAppStore.ts`).

---

## Changes Applied

### 1. Permit Valid Non-Negative (`>= 0`) Lattice Anchors
- **`src/chart-engine/renko.ts`** (`line 404`): Updated anchor validation from `lockedAnchor.anchorPrice > 0` to `lockedAnchor.anchorPrice >= 0` so bottom-of-lattice zero anchors (`open < boxSize`) are honored on subsequent renders.
- **`src/chart-engine/chart-settings.ts`**: Updated `sanitizeChartSettings()` to accept `candidate.anchorPrice >= 0` instead of rejecting `anchorPrice === 0`.

### 2. Preserve Object Identity & Eliminate No-Op Settings Churn
- **`src/chart-engine/chart-settings.ts`**:
  - Added value-equality helper `areRecordValuesEqual`.
  - Exported `areRenkoBoxMapsEqual`, `areRenkoAnchorMapsEqual`, and `areChartSettingsEqual`.
  - Updated `sanitizeChartSettings()` to reuse `base.renkoLockedAtrBoxes` and `base.renkoLockedAnchors` references whenever entry values match, preventing needless reference churn.
- **`src/store/useAppStore.ts`** (`lines 4539-4557`): Updated `updateChartSettings` to return `prev` unchanged when `areChartSettingsEqual(prev.chartSettings, nextSettings)` evaluates `true`, preventing redundant Zustand state transitions.

### 3. Re-Entrancy Guard & Value-Based Setting Comparison in Controller & Workspace
- **`src/chart-engine/CandlestickChartController.ts`**:
  - Imported `areRenkoBoxMapsEqual` and `areRenkoAnchorMapsEqual`.
  - Added `private emittedRenkoLockSignatures = new Set<string>()` to prevent duplicate synchronous/re-entrant `onRenkoAtrBoxLocked` emissions for the same `(lockKey, boxSize, anchor)` tuple.
  - Validated finite `boxSize > 0` and `anchorPrice >= 0` before emitting locks.
  - Replaced raw reference inequality in `applySettings()` (`lines 5001-5008`) with `areRenkoBoxMapsEqual` / `areRenkoAnchorMapsEqual`.
- **`src/components/chart/CandlestickChartWorkspace.tsx`** (`lines 873-906`):
  - Added finite `boxSize > 0` and `anchorPrice >= 0` guards inside `onRenkoAtrBoxLocked`.
  - Skipped `backendClient.saveChartSettings(...)` when `nextSettings === currentSettings`.

### 4. Regression & Flake-Stabilization Test Updates
- **`src/test/React001UpdateDepthRemediation.test.tsx`**: Added `Scenario 4: Renko ATR with zero lattice anchor (initial open < boxSize) does not trigger Maximum update depth exceeded`.
- **`src/test/Phase2_2.test.tsx`** (`line 641`): Switched synchronous `screen.getByTestId('setting-show-grid')` to `await screen.findByTestId('setting-show-grid')` after switching modal nav tab to `Scales and lines`, eliminating a parallel-worker timing race on React state flush while keeping all assertions unchanged.

---

## Scope & Build Impact

- **Backend (`backend/`)**: Untouched by P0 fix.
- **Wave 2 / Wave 3**: Not started (strictly out of scope).
- **Frontend & Electron Packaging**: Rebuilt (`npm run build`, `npx electron-builder --win --dir`) prior to live packaged EXE verification.
