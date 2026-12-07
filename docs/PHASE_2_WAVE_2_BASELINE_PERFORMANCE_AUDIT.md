# INSIDERVIEW DESKTOP — PHASE 2, WAVE 2: BASELINE PERFORMANCE AUDIT (BEFORE)

**Phase:** Phase 2, Wave 2 — Timeframe & Chart Performance Optimization (Stage 1 Read-Only Audit)  
**Target Directory:** `E:\Insiderview-Desktop`  
**Packaged Target Audited:** `E:\Insiderview-Desktop\release\win-unpacked\Insiderview Desktop.exe` (`insiderview-backend.exe` sidecar)  
**Baseline Measurement Artifact:** `wave2_before_baseline.json`  
**Overall Project Baseline:** **46% — FROZEN** (per Wave 1 Acceptance baseline)

---

## 1. Executive Baseline Status (Objectives A–F)

| Objective | Area | Target SLA | Measured BEFORE Baseline (Packaged EXE & Backend) | Status |
|---|---|---|---|---|
| **A** | Timeframe Switching | Cached `<= 300 ms`; uncached initial display `<= 1,000 ms`; zero duplicates | Repeat memory-hit switches: `24.1–60.3 ms` (`BTCUSD`). First SQLite/network switches on `1.54 GiB` DB: `1m` `253.0 ms`, **`5m` `1,681.2 ms`**, `15m` `407.1 ms`, **`30m` `2,218.0 ms`**, `1h` `786.8 ms`, **`6h` (uncached) `1,341.2 ms`**. Fresh profile switches: `213.2–264.2 ms`. | `DEFECT` |
| **B** | Historical Chart Loading | Instant cached render; background backfill; deduped requests | `cold_sqlite_btcusd_15m_ms` (`auto_backfill=False`): **`649.47 ms`**; uncached `6h`: **`1,008.47 ms`** vs raw SQLite `1m` 2,000-row read `16.98 ms` (`Tier-1` mem hit `0.48 ms`). `loadInitialWindow` lacks in-flight dedup; continuity checks wipe entire cached series on a single gap. | `DEFECT` |
| **C** | Live Candle Updates | `p95 <= 500 ms`; incremental update; minimal React renders | Backend `RealTimeCandleEngine.apply_trade()` across 4 TFs: `0.0311 ms` mean / `0.0372 ms` p95. Frontend **DEFECT**: every live tick calls `recordLiveCandleUpdate` -> updates `latestLiveCandle` in Zustand -> re-renders the 9,810-line `CandlestickChartWorkspace` (`idle FPS` drops to `70.16 FPS` mean, **`9.23 FPS` 1% low**, `99.9 ms` p95 frame time). Backend `_persist_and_broadcast_candle_update` awaits 2 SQLite writes before WS broadcast. | `DEFECT` |
| **D** | Chart Rendering & DOM | Single chart `55–60+ FPS`; minimal render cascades | Crosshair sweep on `1x`: **`9.58 FPS` mean / `9.23 FPS` 1% low** (`104.34 ms` mean frame time, 19/19 frames `> 50 ms`) due to `setCrosshairData` re-rendering `CandlestickChartWorkspace` + recomputing indicators (`computeIndicatorSeries`) on every mouse move. Footprint pan `1% low`: **`9.23 FPS`** (`116.7 ms` max frame). `Intl.DateTimeFormat` instantiated per axis label tick. | `DEFECT` |
| **E** | Multiple Chart Performance | Smooth `1`, `2`, `4` charts; `>= 45 FPS` on `4x`; zero cross-slot interference | `2h` pan dropped to **`12.54 FPS` mean (`9.23 FPS` 1% low, `108.4 ms` p95)**; `2h` crosshair **`9.51 FPS`**; `4x` activation stalled **`20,001.3 ms`** with backend RAM jumping from `284.4 MB` -> **`578.0 MB`** (`1,417.3 MB` total tree WorkingSet). Clicking a slot unmounts & destroys `CandlestickChartWorkspace` and `SecondaryChartSlot`. | `DEFECT` |
| **F** | Hardware Performance Profiles | Actual behavioral scaling across `low-resource` / `balanced` / `high-performance` | Host auto-detects `high-performance` (`performance_profiles.py`), **HOWEVER** `get_active_performance_config()` is imported (`backend/app/market_data/__init__.py:90`) and never invoked, and frontend `rendererFrameCapController.detectOptimalProfile()` / `setHardwareProfile()` are never invoked anywhere in `src/`. Visible candle limits, overlay resolution, and multi-chart budgets are identical across profiles. | `DEFECT` |

---

## 2. Host & Database Test Environment

- **Test Executor:** `C:\Users\ibsvi\.gemini\antigravity\brain\24de8dea-eef5-4e7f-b540-27526adcd939\scratch\wave2_baseline_bench.py` via CDP against packaged `Insiderview Desktop.exe`.
- **Workspace Database Cloned Read-Only via `sqlite3.backup()`:** `%APPDATA%\InsiderviewDesktop\data\market.sqlite3` (`1,573.65 MiB` / `~1.65 GB`), zero mutation to live user files.
  - Seeded candle depths verified read-only: `BINANCE:SPOT:BTCUSD` (`1m: 2,446`, `30m: 1,931`, `5m: 1,863`, `15m: 1,483`, `1h: 1,357`, `2h: 1,079`, `4h: 532`, `3h: 334`, `8h: 266`, `1D: 89`, `1W: 13`); `EXNESS:FOREX:AUDCHF` (`1m: 35,677`, `1h: 1,461`); legacy `BTCUSDT` (`209,799` `1m` rows).
- **Detected Backend Hardware Profile:** `high-performance` (`detect_optimal_hardware_profile()`), while runtime active frontend `RendererFrameCapController` remains at hardcoded default `hardwareProfile = 'balanced'`, `enabled = false`, `policy = 'native'`.

---

## 3. Detailed BEFORE Measurements

### 3.1 Startup & Resource Footprint (Packaged EXE)
| Profile | Shell Ready (ms) | First Candles Rendered (ms) | Initial Symbol / TF | Bars Loaded | JS Heap Used (MB) | OS Tree Total WorkingSet (MB) | OS Tree Private Bytes (MB) |
|---|---|---|---|---|---|---|---|
| **Fresh Profile (empty temp DB)** | `2,106.4` | `3,654.3` | `BTCUSDT` / `1h` | `350` | — | `907.00` (Backend `278.27`) | `777.64` |
| **Cloned 1.54 GiB User Profile** | `2,109.8` | `2,109.8` | `ADANIENSOL26DECFUT` / `2h` | `238` | `18.48` | `1,050.40` (Backend `284.39`) | `915.73` |
| **Cloned Profile End (after 4x)** | — | — | `1x` restored | — | `21.00` | **`1,417.34`** (Backend **`578.03`**) | `1,246.21` |

*Zero Recovery Mode, zero React #185, and zero uncaught page errors occurred during baseline measurements.*

### 3.2 Timeframe Switching (Packaged EXE UI Click -> Rendered Settled)

**Fresh Profile (`BTCUSDT`):**
- `1h -> 15m` (first visit): `213.2 ms` (`tfMatchMs: 202.8 ms`, `350` bars)
- `15m -> 5m` (first visit): `255.4 ms` (`tfMatchMs: 242.5 ms`, `350` bars)
- `5m -> 1m` (first visit): `264.2 ms` (`tfMatchMs: 254.4 ms`, `350` bars)
- `1m -> 15m` (warm memory cache): `30.5 ms` (`tfMatchMs: 20.4 ms`, `350` bars)
- `15m -> 1h` (warm memory cache): `39.6 ms` (`tfMatchMs: 25.7 ms`, `350` bars)

**Cloned 1.54 GiB User Profile (`BINANCE:SPOT:BTCUSD` with live WS + user workspace indicators/drawings):**
- Switch from `ADANIENSOL26DECFUT` -> `BTCUSD`: `71.3 ms` (`52.9 ms` matched, `350` bars, `2h`)
- `2h -> 1m` (first SQLite/REST): `253.0 ms` (`tfMatchMs: 238.6 ms`)
- `1m -> 5m` (first SQLite/REST): **`1,681.2 ms`** (`tfMatchMs: 1,674.0 ms`) — **FAILS <= 1,000 ms target**
- `5m -> 15m` (first SQLite/REST): `407.1 ms` (`tfMatchMs: 395.7 ms`)
- `15m -> 30m` (first SQLite/REST): **`2,218.0 ms`** (`tfMatchMs: 2,009.8 ms`) — **FAILS <= 1,000 ms target**
- `30m -> 1h` (first SQLite/REST): `786.8 ms` (`tfMatchMs: 575.0 ms`)
- `1h -> 6h` (**uncached in SQLite**): **`1,341.2 ms`** (`tfMatchMs: 1,288.3 ms`) — **FAILS <= 1,000 ms target**
- Repeat warm switches (`6h -> 5m -> 15m -> 30m -> 1h -> 5m`): `24.6 ms`, `24.1 ms`, `26.0 ms`, `36.0 ms` (`650` bars after scroll prefetch), `60.3 ms`
- Symbol switch `BTCUSD -> ETHUSD`: `257.8 ms`; return `ETHUSD -> BTCUSD` (warm): `41.2 ms`

### 3.3 Backend Microbenchmark (Isolated 1.54 GiB SQLite Clone)
- `BINANCE:SPOT:BTCUSD` `15m` (`auto_backfill=False`, `500` bars present in SQLite): **`649.47 ms`** (stalled validating staleness/backfill instead of returning SQLite cache immediately)
- `BINANCE:SPOT:BTCUSD` `15m` (Tier-1 `BoundedMarketCache` hit): `0.48 ms`
- `BINANCE:SPOT:BTCUSD` `1m` (`auto_backfill=False`, `1,000` bars): `7.22 ms`
- `EXNESS:FOREX:AUDCHF` raw `db.get_candles` (`2,000` `1m` bars): `16.98 ms`
- `BINANCE:SPOT:BTCUSD` `6h` (missing in SQLite, `200` bars): **`1,008.47 ms`** (network REST instead of instant local derivation from the `2,446` `1m` / `1,357` `1h` bars already in SQLite!)
- `RealTimeCandleEngine.apply_trade()` across `4` active TFs (`200` trades): `0.0311 ms` mean / `0.0372 ms` p95

### 3.4 Chart Types, Frame Rates & Multi-Chart Scaling (`BINANCE:SPOT:BTCUSD`)
- **Chart Type Switching:** `candlestick` `42.4 ms`, `heikin-ashi` `46.4 ms`, `renko` `52.8 ms`, `footprint` `105.0 ms`, `candlestick` `48.5 ms`.
- **Single Chart (`1x`) rAF Frame Telemetry:**
  - `fps_1x_idle`: **`70.16 FPS` mean**, **`9.23 FPS` 1% low**, `14.25 ms` mean / `99.9 ms` p95 / `108.4 ms` max, `8` frames `> 50 ms`
  - `fps_1x_pan`: `120.04 FPS` mean, `116.28 FPS` 1% low
  - **`fps_1x_crosshair_sweep`**: **`9.58 FPS` mean**, **`9.23 FPS` 1% low**, **`104.34 ms` mean / `108.4 ms` p95**, `19/19` frames `> 50 ms` (**CRITICAL RE-RENDER COLLAPSE**)
  - `fps_1x_heatmap_pan`: `119.14 FPS` mean, `116.28 FPS` 1% low (minimal L2 column depth populated offline/short window)
  - `fps_1x_footprint_pan`: **`78.38 FPS` mean**, **`9.23 FPS` 1% low**, `25.0 ms` p95 / `108.3 ms` p99 / `116.7 ms` max (`8` frames `> 25 ms`)
- **Multi-Chart (`2h` & `4x`) Telemetry:**
  - `2h` activate: `949.3 ms`; `slotSwitchMs`: `187.6 ms` (`14` canvases); `fps_idle`: `91.03 FPS` (`9.23` 1% low); **`fps_pan`: `12.54 FPS` (`79.73 ms` mean, `108.4 ms` p95, 20/28 frames `> 50 ms`)**; **`fps_crosshair`: `9.51 FPS` (`105.11 ms` mean)**; OS WorkingSet `1,195.51 MB` (Backend `342.76 MB`).
  - `4x` activate: **`20,001.3 ms`** (`28` canvases, 4 cells); after settling (`fps_idle` `120.04`, `fps_pan` `119.15`), backend process WorkingSet swelled from `284.39 MB` -> **`570.31 MB`** (`1,369.00 MB` total tree WorkingSet); `slotSwitchMs`: `96.7 ms`.

---

## 4. `NOT VERIFIED` Boundaries

1. **Authenticated Live FYERS NSE / Exness Live WS Throughput:** `NOT VERIFIED` live against external broker servers during automated run because production broker credentials reside outside the isolated temp benchmark profile (`market.sqlite3` historical series verified read-only).
2. **Low-End Physical Hardware (`Dual-Core / 4–8 GB RAM`):** `NOT VERIFIED` physically on separate hardware; host executes on 120 Hz multi-core Windows workstation (`detect_optimal_hardware_profile() -> 'high-performance'`). Behavioral profile tests in Stage 2 will explicitly validate simulated `low-resource` / `balanced` / `high-performance` profile modes.
3. **Packaged Browser / Mobile / Oracle VM:** Excluded per Phase 2 Wave 2 scope.
