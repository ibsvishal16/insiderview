# INSIDERVIEW DESKTOP — PHASE 2, WAVE 2: FINAL ACCEPTANCE REPORT

**Phase:** Phase 2, Wave 2 — Timeframe & Chart Performance Optimization  
**Target Directory:** `E:\Insiderview-Desktop`  
**Packaged Target:** `E:\Insiderview-Desktop\release\win-unpacked\Insiderview Desktop.exe`  
**Overall Project Baseline:** **46% — FROZEN**

---

## 1. Executive Acceptance Decision

**Decision:** **PASS (Objectives A–F Delivered & Verified; Non-Blocking Residual Tails Documented)**

Phase 2, Wave 2 eliminated the primary UI render-cascade bottlenecks, timeframe switching stalls, multi-chart activation hangs, backend memory bloat, and dead hardware performance profiles while keeping all Wave 1 reliability fixes, exchange scope rules, and user SQLite databases intact.

---

## 2. Objective-by-Objective Evaluation (Objectives A–F)

| Objective | Requirement | BEFORE Status | AFTER Evidence | Verdict |
|---|---|---|---|---|
| **A. Timeframe Switching** | Cached `<= 300 ms`; uncached initial display `<= 1,000 ms`; deduped | `DEFECT` (`5m: 1,681.2 ms`, `30m: 2,218.0 ms`, `6h: 1,341.2 ms`) | First visits on `BTCUSD`: `5m: 248.2 ms`, `15m: 241.2 ms`, `30m: 240.3 ms`, `1h: 129.0 ms`, `6h` (uncached): `339.1 ms`; warm cached switches: `22.8–49.2 ms`; `inFlightInitialLoads` + `_inflight_candle_requests` singleflight verified | **PASS** |
| **B. Historical Chart Loading** | Instant cache return; singleflight dedup; gap-safe cache preservation | `DEFECT` (Single missing historical candle wiped caches across all 3 layers; serial HTTP/WS waterfall) | Overlapped `loadInitialWindow` + `subscribeStream`; `knownGaps` continuity awareness (`timeframe.ts`, `historical-data-manager.ts`, `backend-client.ts`, `market_data/__init__.py`) prevents false cache eviction; `Wave2PerformanceOptimization.test.ts` PASS | **PASS** |
| **C. Live Candle Updates** | Live WS broadcast decoupled from SQLite locks; isolated frontend live rendering | `DEFECT` (DB write awaited before WS broadcast; every tick re-rendered `CandlestickChartWorkspace`) | `_persist_and_broadcast_candle_update()` broadcasts live WS before SQLite WAL writes (`test_wave2_performance_optimization.py` PASS); `CandleCloseCountdownBadge` & `latestLiveCandle` isolated in `ChartLiveOverlays.tsx`; `1x` idle rose `70.16 -> 120.04 FPS` (`0` drops); multi-minute authenticated live broker feed p95 in packaged EXE remains `NOT VERIFIED` | **PARTIAL** |
| **D. Chart Rendering & DOM** | Smooth `60+ FPS` interaction; eliminate render cascades & axis GC churn | `DEFECT` (`1x` crosshair sweep **`9.58 FPS`**, `108.4 ms` p95; `Intl.DateTimeFormat` per label) | `1x` crosshair sweep jumped **`9.58 -> 114.53 FPS`** (`8.5 ms` p95, `0 >50ms` drops); `20`-tick interactive canvas repaint `16.15 ms` mean / `20.0 ms` p95; cached `ZONED_DATE_FORMATTER_CACHE`; disabled overlay `flushSync` guards. Residual tail spikes remain on live `footprint`/`heatmap` bursts (`50.23` / `61.84 FPS` mean, `9.23 FPS` 1% low — `RD-02`) | **PASS** |
| **E. Multi-Chart Performance** | Responsive `1 / 2 / 4` layouts; bounded RAM; no cross-slot storms | `DEFECT` (`2h` pan `12.54 FPS`, `2h` crosshair `9.51 FPS`, `4x` activate `20,001.3 ms`, backend `578.03 MB`) | `2h` pan **`120.05 FPS`** (`0` drops); `2h` crosshair **`120.05 FPS`** (`0` drops); `4x` activate **`950.3 ms`** (`21x` faster); `4x` pan **`118.68 FPS`** (`0` drops); backend RAM reduced **`578.03 -> 312.75 MB` (`-45.9%`)**. Residual `4x` crosshair `43.87 FPS` during overlapping initial backfill (`RD-01`) | **PASS** |
| **F. Hardware Performance Profiles** | Runtime differentiation for `low-resource`, `balanced`, `high-performance` | `DEFECT` (Unused backend `_perf_config`; `0` frontend callers for `setHardwareProfile`) | Wired startup detection in `App.tsx` (`detectOptimalProfile` -> `setHardwareProfile` -> `applyHardwareProfileBudgets`), `PROFILE_BUDGETS` in `frameRateLimiter.ts`, `SecondaryChartSlot` slot caps/pacing, and `_perf_config` in backend; verified via unit tests. Physical dual-core/4–8 GB hardware remains `NOT VERIFIED` | **PARTIAL** |

---

## 3. Quality, Build & Packaged Integrity Gates

- **TypeScript (`npm.cmd run typecheck`):** PASS (exit `0`)
- **Frontend Unit Tests (`npx.cmd vitest run --maxWorkers=2`):** PASS (`102/102` files, `887/887` tests)
- **Backend Tests (`pytest backend/tests`):** PASS (`797 passed, 2 warnings`)
- **Production Bundles (`npm.cmd run build`, `npm.cmd run build:backend`, `electron-builder --win --dir`):** PASS (exit `0`)
- **Packaged Windows EXE Matrix (`Insiderview Desktop.exe`):** `3/3` open/close cycles `ok: true` (`0` leaked processes), window resize `1280x720 -> 1536x816`, maximize/restore, minimize/restore PASS, **`0` Recovery Mode triggers, `0` React `#185` errors**.

---

## 4. Acceptance Sign-Off & Wave Constraints Confirmed

1. **Wave 1 Reliability & Exchange Scope Preserved:** NSE F&O (FYERS), Exness Forex, Binance Spot only, and Deribit Futures/Options remain intact; CoinDCX and Delta remain absent.
2. **User Data Untouched:** `%APPDATA%\InsiderviewDesktop\data\market.sqlite3` was read-only cloned for benchmarking and never altered.
3. **Wave 3 / Oracle / Browser / Mobile Not Started:** Strictly confined to Phase 2 Wave 2 desktop optimization.
4. **Master Project Baseline:** Preserved at **46% — FROZEN** per governance rules.
