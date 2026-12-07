# INSIDERVIEW DESKTOP — PHASE 2, WAVE 2: REMAINING DEFECTS & GAPS

**Phase:** Phase 2, Wave 2 — Stage 4 Technical Debt & Verification Boundaries  
**Target Directory:** `E:\Insiderview-Desktop`  
**Overall Project Baseline:** **46% — FROZEN**

---

## 1. Remaining Observed Performance Defects / Residual Variance

| ID | Area | Observed Behavior After Wave 2 | Severity | Recommended Follow-Up (Post-Wave 2) |
|---|---|---|---|---|
| **RD-01** | **4x Multi-Chart Crosshair Sweep During Concurrent Slot Backfill** | In `multi_chart_4x`, `fps_pan` reached **`118.68 FPS`** (`0` dropped frames `>25 ms`) and `fps_idle` reached **`111.04 FPS`**, **however** `fps_crosshair` recorded **`43.87 FPS` mean / `8.57 FPS` 1% low** (`13` frames `>50 ms`) when concurrent slot initial historical backfill/hydration overlapped immediately after layout activation (`wave2_after_results.json`). Wait state once slots settle runs at smooth `111–120 FPS`. | `LOW` | Stagger secondary slot initial backfill or yield between slot chart initializations when `4x` layout mounts simultaneously. |
| **RD-02** | **Heatmap & Footprint Pan `1% Low` Tail During Live L2/Cluster Bursts** | `fps_1x_heatmap_pan` (`61.84 FPS` mean) and `fps_1x_footprint_pan` (`50.23 FPS` mean) showed **`9.23 FPS` 1% low** (`108.4 ms` max frame) on live depth/cluster arrival bursts mid-pan (`wave2_after_results.json`), even though mean frame rates remain near `50–62 FPS`. | `LOW` | Coalesce incoming WebSocket depth/footprint delta flushes during active `pointerDownOnChart` drag to defer non-OHLC canvas redraws until pointer-up or `~30 fps` cadence under `low-resource`/`balanced`. |
| **RD-03** | **Full-Frame Pan Tail Frame Time vs Idle/Crosshair** | `fps_1x_pan` improved 1% low to **`20.04 FPS`** (`104.22 FPS` mean, `8.6 ms` p95, `2` frames `>50 ms`), leaving occasional single-frame `>50 ms` spikes when background scroll-prefetch completes on a 500–800 bar window. | `LOW` | Chunk background prefetch `setData` merges off the pan animation frame. |
| **RD-04** | **ChartSlot Unmount Swap on Slot Focus Toggle** | `ChartViewportSlot` still mounts `CandlestickChartWorkspace` for the active slot and `SecondaryChartSlot` for inactive slots, destroying/recreating `14`–`28` canvas elements on slot switch (`163.4 ms` on `2h`, `194.7 ms` on `4x`), though zero Recovery Mode errors occur and cache/WS dedup keeps switches under `200 ms`. | `LOW` | Consider persistent LightweightCharts controller pooling in a future UI refactor (out of Wave 2 non-redesign scope). |

---

## 2. Explicit `NOT VERIFIED` Boundaries

Per Wave 2 evidence rules, the following conditions were **not** directly executed and remain marked **`NOT VERIFIED`**:

1. **Physical Low-Spec Hardware (`Dual-Core / 4–8 GB RAM`):** `NOT VERIFIED` on a separate low-spec physical machine. Host verification ran on a multi-core 120 Hz Windows workstation where auto-detection selects `high-performance`. `low-resource` / `balanced` / `high-performance` behavioral differences (candle window budgets, overlay throttling, secondary slot caps) are verified by automated unit tests (`Wave2PerformanceOptimization.test.ts`).
2. **Authenticated Live FYERS NSE / Exness Live WS Under Sustained Session Load:** `NOT VERIFIED` live against external FYERS/Exness broker sockets in the isolated temporary benchmark profile (broker credentials live outside the clean test `%APPDATA%` directory); historical NSE F&O & Exness series were benchmarked via read-only clone of `market.sqlite3`, and WS-first live broadcast ordering was verified via unit tests.
3. **End-User Real Live Exchange `live_candle_update` p95 Under 5-Minute Live Market Feed on Packaged EXE:** Backend `RealTimeCandleEngine.apply_trade()` measured `0.0365 ms` mean / `0.0703 ms` p95 (`test_wave2_performance_optimization.py` verifies broadcast-before-SQLite-WAL ordering), and `CandlestickChartWorkspace` + `ChartLiveOverlays` isolate live candle renders; sustained multi-minute live broker feed p95 inside the packaged EXE UI remains `NOT VERIFIED` without active broker credentials.
4. **Oracle Free VM / Browser Client / Mobile Client / Wave 3:** Excluded from Phase 2, Wave 2 scope (`NOT VERIFIED`).
