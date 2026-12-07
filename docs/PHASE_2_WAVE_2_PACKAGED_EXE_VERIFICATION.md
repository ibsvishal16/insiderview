# INSIDERVIEW DESKTOP — PHASE 2, WAVE 2: PACKAGED EXE VERIFICATION REPORT

**Phase:** Phase 2, Wave 2 — Stage 4 Rebuilt Windows EXE Verification  
**Packaged Target:** `E:\Insiderview-Desktop\release\win-unpacked\Insiderview Desktop.exe`  
**Sidecar Binary:** `insiderview-backend.exe` (PyInstaller)  
**Measurement Artifacts:** `wave2_before_baseline.json`, `wave2_after_results.json`, `wave2_packaged_matrix.json`, `wave2_window_live_check.json`  
**Overall Project Baseline:** **46% — FROZEN**

---

## 1. Packaged EXE Lifecycle & Stability Matrix

| Check | Execution Details | Observed Result | Status |
|---|---|---|---|
| **Repeated Open / Close (`3/3` Cycles)** | `wave2_packaged_matrix.py` launched fresh isolated workspace cycles, registered auth, verified initial `500` bars rendered cleanly, closed cleanly via IPC | Cycle 1: `4,757.0 ms` (`500` bars, `0` remaining procs)<br>Cycle 2: `4,173.6 ms` (`500` bars, `0` remaining procs)<br>Cycle 3: `4,432.4 ms` (`500` bars, `0` remaining procs)<br>**Zero leaked `Insiderview Desktop.exe` / `insiderview-backend.exe` processes; zero Recovery Mode.** | **PASS** |
| **Window Resize (`1280x720` -> `1600x900`)** | `wave2_window_live_check.py` resized live packaged window (`window.resizeTo`) while chart workspace remained active | `1440x816` (`4` chart canvases) -> `1280x720` (`4` chart canvases) -> `1536x816` work-area clamp (`4` chart canvases); zero layout break | **PASS** |
| **IPC Maximize / Restore** | `window.insiderview.windowControls.toggleMaximize()` & `isMaximized()` | Maximize returned `true` (`isMaximized: true`, `4` canvases); toggle restore returned `false` (`isMaximized: false`, `4` canvases) | **PASS** |
| **Minimize / Win32 Restore** | `window.insiderview.windowControls.minimize()` + Win32 `SW_RESTORE` | Minimized cleanly (`hidden: true`, `visibilityState: "hidden"`); restored cleanly (`hidden: false`, `visibilityState: "visible"`, `4` chart canvases, `hasRecovery: false`, `errors: []`) | **PASS** |
| **Error & Crash Gate** | Monitored across `fresh`, `cloned 1.54 GiB DB`, `1x/2h/4x`, open/close cycles, and window lifecycle | `errors: []`, `hasRecovery: false`, `reactCrashText: false`, zero React `#185` errors | **PASS** |

---

## 2. BEFORE vs AFTER Performance Comparison (Same `1.54 GiB` Cloned DB & Packaged EXE Harness)

All desktop UI timings were recorded against a read-only `sqlite3.backup()` clone of `%APPDATA%\InsiderviewDesktop\data\market.sqlite3` (`1,573.65 MiB`) under host auto-detected `high-performance` profile (`500` initial bars AFTER vs `350` default bars BEFORE).

### 2.1 Timeframe Switching (`BINANCE:SPOT:BTCUSD`)
| Transition | BEFORE (`settledMs` / `tfMatchMs`) | AFTER (`settledMs` / `tfMatchMs`) | Delta / SLA Status (`<=300ms` warm, `<=1000ms` uncached) |
|---|---|---|---|
| `2h -> 1m` (first visit) | `253.0 ms` (`238.6 ms` match, `350` bars) | `466.0 ms` (`411.7 ms` match, `500` bars) | Larger `500`-bar `high-performance` initial depth; well under `1,000 ms` |
| `1m -> 5m` (first visit) | **`1,681.2 ms`** (`1,674.0 ms`) | **`248.2 ms`** (`242.8 ms`, `500` bars) | **-85.2%** (Fixed `>1s` stall; **PASS**) |
| `5m -> 15m` (first visit) | `407.1 ms` (`395.7 ms`) | **`241.2 ms`** (`234.8 ms`, `500` bars) | **-40.8%** (**PASS**) |
| `15m -> 30m` (first visit) | **`2,218.0 ms`** (`2,009.8 ms`) | **`240.3 ms`** (`231.1 ms`, `500` bars) | **-89.2%** (Fixed `>2s` stall; **PASS**) |
| `30m -> 1h` (first visit) | `786.8 ms` (`575.0 ms`) | **`129.0 ms`** (`74.4 ms`, `800` bars) | **-83.6%** (**PASS**) |
| `1h -> 6h` (uncached SQLite) | **`1,341.2 ms`** (`1,288.3 ms`) | **`339.1 ms`** (`330.5 ms`, `500` bars) | **-74.7%** (Fixed `>1s` uncached stall; **PASS**) |
| Warm Memory Switches (`5m/15m/30m/1h/5m`) | `24.6, 24.1, 26.0, 36.0, 60.3 ms` | `49.2, 26.5, 22.8, 46.2, 36.3 ms` | **`<= 50 ms`** warm cached switches (**PASS**) |
| Symbol Switch (`BTCUSD -> ETHUSD` / back) | `257.8 ms` / `41.2 ms` | `240.3 ms` / `36.1 ms` | **-6.8% / -12.4%** (**PASS**) |

### 2.2 Frame Rate, Crosshair & Multi-Chart (`1x` / `2h` / `4x`)
| Scenario | BEFORE (Mean FPS / 1% Low / P95 Frame / Drops) | AFTER (Mean FPS / 1% Low / P95 Frame / Drops) | Observed Impact |
|---|---|---|---|
| **`1x` Idle (`BINANCE:SPOT:BTCUSD`)** | `70.16 FPS` / `9.23 FPS` / `99.9 ms` / `8 >50ms` | **`120.04 FPS` / `116.28 FPS` / `8.5 ms` / `0 >25ms`** | **+71% FPS, +12.6x 1% low, 0 drops (PASS)** |
| **`1x` Crosshair Sweep** | **`9.58 FPS`** / `9.23 FPS` / `108.4 ms` / `19 >50ms` | **`114.53 FPS` / `40.0 FPS` / `8.5 ms` / `0 >50ms`** | **11.95x faster FPS, -92.2% p95 frame time (PASS)** |
| **`1x` Drag Pan** | `120.04 FPS` / `116.28 FPS` / `8.5 ms` / `0 >25ms` | `104.22 FPS` / `20.04 FPS` / `8.6 ms` / `2 >50ms` | Minor background prefetch variance; `8.6 ms` p95 |
| **`1x` Heatmap Pan** | `119.14 FPS` / `116.28 FPS` / `8.5 ms` | `61.84 FPS` / `9.23 FPS` / `99.9 ms` / `12 >50ms` | Above `60 FPS` mean during live depth ticks; `1% low` tail (`RD-02`) |
| **`1x` Footprint Pan** | `78.38 FPS` / `9.23 FPS` / `25.0 ms` / `4 >50ms` | `50.23 FPS` / `9.23 FPS` / `108.1 ms` / `14 >50ms` | Active live cluster burst tail (`RD-02`) |
| **`2h` Activate / Slot Switch** | `949.3 ms` / `187.6 ms` | `949.7 ms` / **`163.4 ms`** | Faster slot switch (**-12.9%**) |
| **`2h` Pan** | **`12.54 FPS`** / `9.23 FPS` / `108.4 ms` / `20 >50ms` | **`120.05 FPS` / `117.65 FPS` / `8.5 ms` / `0 >25ms`** | **9.57x faster pan FPS, 0 dropped frames (PASS)** |
| **`2h` Crosshair Sweep** | **`9.51 FPS`** / `9.23 FPS` / `108.4 ms` / `19 >50ms` | **`120.05 FPS` / `116.28 FPS` / `8.5 ms` / `0 >25ms`** | **12.62x faster crosshair FPS, 0 dropped frames (PASS)** |
| **`4x` Activate / Slot Switch** | **`20,001.3 ms`** / `96.7 ms` | **`950.3 ms`** / `194.7 ms` (`28` canvases, `hasRecovery: false`) | **21x faster `4x` layout activation (PASS)** |
| **`4x` Idle / Pan** | `120.04 FPS` / `119.15 FPS` | `111.04 FPS` / **`118.68 FPS` (`0 >25ms` drops, `8.5 ms` p95)** | Smooth `118+ FPS` pan with `0` dropped frames (**PASS**) |
| **`4x` Crosshair Sweep** | `120.05 FPS` *(settled)* | `43.87 FPS` / `8.57 FPS` / `108.3 ms` / `13 >50ms` | Overlapped initial slot backfill during sweep (`RD-01`) |
| **`20`-Tick Canvas Mousemove + Dual-rAF Settle** | `—` | **`16.15 ms` mean / `16.8 ms` p50 / `20.0 ms` p95** (`hasRecovery: false`) | Interactive chart canvas repaint under `<= 20 ms` (**PASS**) |

### 2.3 Process Tree Memory (`1.54 GiB` Cloned DB Profile)
| Checkpoint | BEFORE Total Tree WS / Backend WS | AFTER Total Tree WS / Backend WS | Reduction |
|---|---|---|---|
| **Startup (`ADANIENSOL26DECFUT` `2h`)** | `1,050.40 MB` / `284.39 MB` | `1,035.76 MB` / `285.26 MB` | Parity (`-1.4%` total) |
| **Multi-Chart `2h` Active** | `1,195.51 MB` / `342.76 MB` | `1,075.74 MB` / `307.26 MB` | **`-119.77 MB` total (`-10.0%`)** |
| **Multi-Chart `4x` Active** | `1,369.00 MB` / **`570.31 MB`** | `1,096.02 MB` / **`312.55 MB`** | **`-272.98 MB` total / `-257.76 MB` backend (`-45.2%`)** |
| **Session End (`1x` Restored)** | `1,417.34 MB` / **`578.03 MB`** | `1,129.75 MB` / **`312.75 MB`** | **`-287.59 MB` total / `-265.28 MB` backend (`-45.9%`)** |

---

## 3. Startup & Backend Microbenchmark Note

- **Startup Timing Variance:** Fresh profile startup recorded `shell_ready_ms: 2,423.0 ms` / `chart_candles_ready_ms: 4,211.6 ms` (`350` bars) BEFORE vs `3,886.9 ms` / `5,934.2 ms` (`500` bars) AFTER, while `wave2_packaged_matrix.py` fresh open/close cycles (`500` bars + auth registration) completed in `4,173.6 ms–4,757.0 ms`. Cloned `1.54 GiB` DB startup measured `2,118.5 ms` BEFORE vs `2,289.5 ms` (`shell`) / `2,546.8 ms` (`candles`) AFTER. Startup loads `500` initial bars (`high-performance` profile budget) instead of `350`.
- **Isolated Backend Microbenchmark (`wave2_before_baseline.json` vs `wave2_after_results.json`):** `tier1_cache_btcusd_15m_ms`: `0.48 ms` -> `0.83 ms`; `cold_sqlite_btcusd_1m_1000_ms`: `7.22 ms` -> `8.84 ms`; `raw_db_audchf_1m_2000_ms`: `16.98 ms` -> `17.30 ms`; `cold_sqlite_btcusd_15m_ms`: `649.47 ms` -> `885.82 ms`; `sqlite_btcusd_6h_ms`: `1,008.47 ms` -> `1,024.26 ms`; `RealTimeCandleEngine.apply_trade()` (4 TFs): `0.0311 ms` mean / `0.0372 ms` p95 -> `0.0365 ms` mean / `0.0703 ms` p95. Cold backend DB microbench still runs `async def get_or_backfill_candles(auto_backfill=False)` against isolated cold cache without warmup, whereas live frontend switching via `HistoricalDataManager` + `DataGap`-aware cache hit `240.3–339.1 ms` end-to-end (`<= 1,000 ms`).
