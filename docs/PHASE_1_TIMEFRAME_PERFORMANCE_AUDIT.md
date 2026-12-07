# INSIDERVIEW — PHASE 1: TIMEFRAME SWITCHING, PERFORMANCE & UNIVERSAL CLIENT AUDIT (`docs/PHASE_1_TIMEFRAME_PERFORMANCE_AUDIT.md`)

**Audit Mode:** Phase 1 Read-Only Engineering Audit  
**Target Workspace:** `E:\Insiderview-Desktop`  
**Audit Date:** 2026-11-30  
**Scope:** 5–6 second timeframe switching bottleneck, chart rendering & React re-renders, SQLite WAL contention, packaged EXE vs. dev mode startup/runtime overhead, dead hardware profiles (`High / Balanced / Efficiency`), and Universal Client Readiness (Windows Desktop, Laptop, Web Browser/PWA, Mobile OHLC, Oracle Free VM).

---

## 1. Complete Timeframe Switch Execution Trace (`e.g. 1m -> 5m` or `30m -> 15m`)

1. **Toolbar Dispatch (`src/components/layout/TopToolbar.tsx:536,1109,1147`):** Clicks `setActiveTimeframe(tf)` -> `useAppStore.ts:2953-2977` updates `activeTimeframe`, mutates `chartTabs`, persists workspace tabs, and sets `latestLiveCandle: null` **without clearing stale `candles`**.
2. **Simultaneous Effects Fired in `CandlestickChartWorkspace.tsx` & Overlays:**
   - **Effect #2 (`1345-1462`):**
     - Cleanup of old TF (`1450-1453`) + start of new TF (`1347`) **both** invoke `backendClient.flushPendingLogicalRange()` (`backend-client.ts:131-141`), firing `PUT /api/v1/user/workspace/workspace_profile` **without `skipIfUnchanged: true`** (triggering SQLite write + `touch_user_session`).
     - Probes Tier-0 cache `historicalDataManager.getSeriesWindow` (`1360-1373`) -> if hit, immediately pushes cached candles to `setCandlesAndGaps`; **unconditionally** calls `loadInitialWindow({ limit: targetLimit, autoBackfill: true })` (`1375-1380`) with **no in-flight deduplication** (`GET /api/v1/candles`, `75s` timeout).
     - **Waterfall (`1403-1411`):** **Only inside `.then(...)` AFTER `loadInitialWindow` resolves**, calls `backendClient.subscribeStream({ timeframe, exclusiveView: true, autoBackfill: false })` -> `POST /api/v1/stream/subscribe`!
   - **Effect #2c (`2020-2148`):** If `footprint`, `footprint-inner`, `showLargeOrderBubbles`, `frdp`, or `adp` is active, clears footprint overlay and fires **`GET /api/v1/footprint` or `/api/v1/footprint/inner`** immediately in parallel using **stale `candles`** from the previous timeframe (`2050`, omitted from deps `2142-2147`).
   - **Effect #2b (`1525-1955`):** Tears down and re-registers `stream.onEvent(...)` listener on every TF change.
   - **`VolumeBubblesOverlay.tsx` (`125-189`):** Includes `timeframe` in `useEffect` deps (`189`); on every non-`1m` TF switch, **re-fetches `1m` candles + uncached `GET /api/v1/footprint` (`limit=260`)**.
3. **Backend Execution (`GET /api/v1/candles` + `POST /api/v1/stream/subscribe`):**
   - `get_or_backfill_candles` (`market_data/__init__.py:1883-2919`): enforces strict crypto continuity (`span_ms > (len-1)*tf_dur + slack_ms`) and `>= min(limit, 950)` bar count (`1990-1995,2173-2225`). Any single gap or short SQLite history evicts Tier-1/SQLite caches and triggers upstream REST pagination (`coindcx_candles` / `exness/candles` `0.2s` sleeps / `binance` / `fyers`).
   - `subscribe_live_series` (`market_data/__init__.py:3049,3073,3241`): **re-invokes `get_or_backfill_candles` a second time** while holding `begin_historical_transition` (wiping forming candles).
4. **Frontend Series & Overlay Update (`CandlestickChartController.ts`):**
   - Series instances are reused (`constructor` `730-825`), **except** `syncVolumeSeries` (`1705-1730`) removes/re-adds `volumeSeries` if toggled. `controller.setCandles` (`999-1095`) -> `renderCurrentSeries` calls `.setData(...)` on active series + `.setData([])` on 5 inactive series, plus full `renderIndicators()` + `3x flushSync()`.

---

## 2. Verified Benchmark & Telemetry Baseline vs. Unverified Boundaries

| Telemetry Source | Verified Measurements Observed | Invalidated / `NOT VERIFIED` Gaps |
|---|---|---|
| **`docs/PROFESSIONAL_BENCHMARK_BASELINE_REPORT.md`** *(REP-BENCH-003, 2026-11-19 — Dev/CDP on Core i7-11800H / 16 GB / RTX 3050 / 120 Hz)* | **B01 Cold Launch:** `4,473.27 ms`, `588.30 MB` *(margin only 26.7ms vs 4500ms budget!)*; **B02 Single Chart:** `120.1 FPS`, `115.1` 1% low; **B03 Quad-Grid (28 canvases):** `116.7 FPS`, **`33.3 FPS` 1% low**, slot switch **`1,276.59 ms`**; **B08 SQLite WAL:** 500 write `4.45 ms`, 1k query `2.94 ms`; **B09 Pan/Zoom:** **`28.60 ms` p95** (`20.83 ms` mean — **FAILED `< 25 ms` budget**). | **Target Core i5 / 8 GB RAM:** `NOT VERIFIED`.<br>**Packaged EXE (`Insiderview Desktop.exe`):** `NOT VERIFIED`.<br>Report predates `nse_fo_master_data.py` (81,705 options added 2026-11-27). |
| **`BENCH_003A_B05_FINAL_DISCREPANCY_AUDIT.md`** *(Repo root — Status: **`NOT ACCEPTED`**, Task B06 **`BLOCKED`**)* | Pacing `25.00 Hz`, p95 jitter `7.60 ms`, active chart `119.82 FPS`, UI-to-rAF p95 `8.40 ms`. | Process-Tree RAM (`117.21 MB`) & CPU (`1.60%`) **invalidated (`NOT VERIFIED`)**: PowerShell `HashSet.Add()` leaked `True` to stdout, leaving only Electron Main PID measured (Renderer/GPU/Python omitted). |
| **Packaged Disk Footprint (`backend/dist/insiderview-backend`)** | **861 files, `72.1 MB` total** (`libscipy_openblas64_` `19.64 MB`, `insiderview-backend.exe` `9.63 MB`, `_rust.pyd` `9.44 MB`, `python312.dll` `6.62 MB`, `_pydantic_core` `5.04 MB`, `libcrypto-3.dll` `4.99 MB`). | Live cold-start / Defender scan / runtime memory profile of packaged NSIS EXE: **`NOT VERIFIED`** (not executed in packaged environment). |
| **Live App Logs (`%APPDATA%\InsiderviewDesktop\logs\backend.jsonl`)** | `4,608` lines (`4,237 INFO`, `350 WARN`, `21 ERR`): `126x coindcx_ws_connection_error`, `61x database_transient_lock_retry`, `23x binance_ws_heartbeat_timeout`, `24x fyers_auth_failed`, `13x authentication_failure`, `8x database_lock_retry_exhausted`, `8x fyers_auth_rate_limited`, `4x wal_checkpoint_blocked`. | Older `backend.jsonl*` archives also show `2,207x live_candle_persist_error` & `245x unexpected_exception` (`SQL statements in progress`), `170x` Binance `418`. |

---

## 3. Detailed Findings

### Timeframe Switching Findings

#### TF-001
- **Finding ID:** `TF-001`
- **Severity:** `CRITICAL`
- **File path and function name:** `src/components/chart/CandlestickChartWorkspace.tsx` (`Effect #2`, `L1375-1411`), `src/services/historical-data-manager.ts` (`loadInitialWindow`, `L298-417`), `backend/app/market_data/__init__.py` (`subscribe_live_series`, `L3049,3073,3241`)
- **Evidence:**
  - `CandlestickChartWorkspace.tsx:1375-1411`: `loadInitialWindow()` is awaited completely before `.then()` invokes `backendClient.subscribeStream()`. Even when `getSeriesWindow` (`L1360`) hits cache, `loadInitialWindow` still executes unconditionally with zero in-flight request dedup.
  - Inside `POST /api/v1/stream/subscribe`, `subscribe_live_series` (`market_data/__init__.py:3049,3073,3241`) calls `await self.get_or_backfill_candles(...)` **again** (and potentially twice if `auto_backfill=False and is_stale_hist`).
- **Root cause or suspected cause:** **CONFIRMED.** Serialized client waterfall (`candles -> subscribe`) combined with redundant backend `get_or_backfill_candles` execution doubles latency and SQLite/REST work on every timeframe click.
- **Reproduction steps:** Click `1m -> 5m -> 15m` in TopToolbar and inspect Electron Network / backend logs; observe sequential `/api/v1/candles` followed by `/api/v1/stream/subscribe` running a second `get_or_backfill_candles`.
- **Recommended fix:**
  1. Combine or overlap subscription + tail catchup (or reuse in-flight/singleflight `get_or_backfill_candles` results across HTTP `/candles` and `/stream/subscribe` within a short freshness window).
  2. Respect Tier-0/Tier-1 fresh caches (`< 1 TF bar` old) without forcing blocking reloads; run lightweight background reconciliation instead.
- **Expected measurable improvement:** Eliminates **1 full round-trip + duplicate DB/REST pass** (`~40–60%` latency drop on warm switches, turning ~2–5s switches into `< 300ms` cache hits).
- **Regression risk:** **MEDIUM** — Must ensure subscription attaches live ticks from the exact snapshot watermark cleanly.
- **Verification test:** Automated timing test switching across 5 timeframes recording `<= 1` `get_or_backfill_candles` REST call per cold TF and `0` on warm cached TF.

---

#### TF-002
- **Finding ID:** `TF-002`
- **Severity:** `CRITICAL`
- **File path and function name:** `src/services/historical-data-manager.ts` (`getSeriesWindow`, `L163`; `loadInitialWindow`, `L325`), `src/services/backend-client.ts` (`fetchCandles`, `L374`), `backend/app/market_data/__init__.py` (`get_or_backfill_candles`, `L1990-1995,2042-2049,2173-2182,2225`)
- **Evidence:**
  - All 3 cache tiers (Frontend `HistoricalDataManager`, Frontend `backendClient.seriesCache`, Backend `BoundedMarketCache`) and `sqlite_satisfies_tail` validate crypto series via `span_ms > (len - 1) * tf_dur + slack_ms` (`slack_ms = tf_dur`) and require `len >= min(limit, 950)` (i.e. `350` bars) when `autoBackfill=True`.
- **Root cause or suspected cause:** **CONFIRMED.** A single missing candle anywhere inside the past `350` bars (e.g., due to brief exchange maintenance or old gap) permanently invalidates all in-memory and SQLite caches on every switch, forcing full external REST pagination.
- **Reproduction steps:** Load a crypto pair with one historical 5m gap in SQLite and toggle `1m <-> 5m`; observe cache bypass -> repeated external REST backfill calls.
- **Recommended fix:** Track known `DataGap` intervals explicitly as resolved/known-empty markers in SQLite/cache metadata rather than treating any discontinuity in span arithmetic as cache invalidation; satisfy requests with valid cached ranges + targeted missing-slice backfill only.
- **Expected measurable improvement:** Turns recurring `3–6s` cache-bypass REST refetches into **`< 20ms`** local cache/SQLite hits and prevents Binance `418` (`170x` in logs) & `23x` backfill errors.
- **Regression risk:** **MEDIUM** — Must carefully distinguish un-backfilled gaps (`DataGap(resolved=False)`) from genuine low-volume/maintenance exchange gaps (`resolved=True`).
- **Verification test:** Insert 350 bars containing 1 marked known gap in SQLite and assert 2nd timeframe switch uses SQLite/cache with **zero** upstream REST HTTP calls.

---

#### TF-003
- **Finding ID:** `TF-003`
- **Severity:** `HIGH`
- **File path and function name:** `backend/app/market_data/__init__.py` (`_has_fresher_fyers_lower_data`, `L1426-1486`; `_reconcile_fyers_tail_from_finer_timeframes`, `L1488-1747`; `L2407-2462`), `backend/app/market_data/fyers/candles.py` (`L345`), `backend/app/market_data/exness/candles.py`
- **Evidence:**
  - `CoinDCX` non-native TFs (`5m <- 1m`, `30m <- 15m`, `4h <- 1h`) paginate up to `5,000` source bars synchronously over sequential REST pages (`coindcx_candles.py`), aggregate in Python, and `market_data/__init__.py:2433` inserts **only `fetched_inputs`**, discarding source `1m`/`5m`/`15m` bars!
  - `FYERS`: runs `_has_fresher_fyers_lower_data` (**up to 7 `db.get_candles` SQLite queries**) + `_reconcile_fyers_tail_from_finer_timeframes` (`SELECT limit=2000` across candidate TFs + aggregation + `insert_candles_batch`) on TF switch, and `fyers/candles.py:345` constructs a **fresh `httpx.AsyncClient`** (new TCP/TLS handshake) instead of `http_pool.borrowed_http_client`.
  - `Exness`: explicit `await asyncio.sleep(0.2)` between paginated `1,000`-bar chunks (`exness/candles.py`).
- **Root cause or suspected cause:** **CONFIRMED.** Discarded lower-TF REST fetches force redundant network downloads when switching back (`5m -> 1m`), while FYERS unpooled HTTP + 7-TF SQLite probing adds multi-hundred-ms fixed overhead per switch.
- **Reproduction steps:** Switch FYERS `NIFTY 50` across `1m -> 5m -> 15m -> 30m` and inspect SQLite probe queries + TCP handshakes in `fyers/candles.py:345`.
- **Recommended fix:**
  1. Switch `fyers/candles.py:345` to `http_pool.borrowed_http_client`.
  2. Replace 7 sequential FYERS SQLite probes with a single `SELECT timeframe, MAX(open_time_ms) ... GROUP BY timeframe` query and persist/reuse fetched `1m`/`5m` base bars when aggregating higher TFs.
  3. On Oracle VM, maintain centralized shared `1m` base series and derive non-native higher timeframes locally/incrementally.
- **Expected measurable improvement:** Cuts FYERS TLS/HTTP latency (`~150–400ms` per request) + 7x SQLite probes to 1 query, and eliminates repeat REST pagination across related timeframes (`1m`/`5m`/`15m`/`30m`).
- **Regression risk:** **LOW**.
- **Verification test:** Benchmark FYERS `15m -> 30m` warm switch asserting `1` SQLite metadata check and reused persistent `http_pool` client (`0` new `AsyncClient` instantiations).

---

#### TF-004
- **Finding ID:** `TF-004`
- **Severity:** `HIGH`
- **File path and function name:** `src/components/chart/CandlestickChartWorkspace.tsx` (`Effect #2`, `L1347,1452`; `Effect #2c`, `L2020-2148`), `src/services/backend-client.ts` (`flushPendingLogicalRange`, `L131-141`; `saveUserWorkspaceProfile`, `L916-922`), `src/components/chart/VolumeBubblesOverlay.tsx` (`L125-189`)
- **Evidence:**
  - Cleanup + re-run of Effect #2 calls `flushPendingLogicalRange()` **twice** (`L1347,1452`), unconditionally calling `PUT /api/v1/user/workspace/workspace_profile` **without `skipIfUnchanged: true`**, hitting SQLite write lock + `touch_user_session` during candle loads.
  - `VolumeBubblesOverlay.tsx:125-189` puts `timeframe` in `useEffect` deps (`L189`), re-fetching `500` `1m` candles + **`260` uncached `1m` footprint clusters** (`GET /api/v1/footprint`) on every TF switch when bubbles are enabled.
  - Effect #2c (`L2020-2148`) reads stale `candles` (`L2050`) concurrently with Effect #2.
- **Root cause or suspected cause:** **CONFIRMED.** Unnecessary DB workspace persistence + redundant `1m` overlay network requests triggered on timeframe dependencies.
- **Reproduction steps:** Enable Large Order Bubbles, switch `5m -> 15m -> 30m -> 1h`, inspect backend logs: each switch fires `PUT /workspace_profile` + `GET /api/v1/candles (1m)` + `GET /api/v1/footprint (1m)` in addition to chart TF queries.
- **Recommended fix:**
  1. Remove `timeframe` from `VolumeBubblesOverlay`'s `1m` base-data fetch `useEffect` (key solely on `(enabled, instrumentId, symbol)`!).
  2. Pass `{ skipIfUnchanged: true }` in `flushPendingLogicalRange` and debounce workspace saves away from TF switches.
  3. Trigger Effect #2c using settled active timeframe candle bounds.
- **Expected measurable improvement:** Eliminates **3–4 unnecessary HTTP/SQLite calls per TF switch** when bubbles/drawings are enabled.
- **Regression risk:** **LOW** — `1m` bubble history is already documented as timeframe-independent (`VolumeBubblesOverlay.tsx:286`).
- **Verification test:** Extend `src/test/VolumeBubbles.test.tsx` asserting zero `/footprint` or `/candles (1m)` refetches when switching `5m -> 15m` on the same instrument.

---

#### TF-005
- **Finding ID:** `TF-005`
- **Severity:** `HIGH`
- **File path and function name:** `backend/app/market_data/inner_footprint_engine.py` (`L322-386`), `backend/app/market_data/__init__.py` (`get_inner_footprint_data`, `L4900-5263`), `src/chart-engine/CandlestickChartController.ts` (`setCandles`, `L999-1095`; `renderCurrentSeries`, `L1097-1437`)
- **Evidence:**
  - When Inner Footprint / `1D/1W/1M` / `frdp` / `adp` / Large Bubbles requests `get_inner_footprint_data`, missing `1m` base candles are fetched in sequential `10,000`-bar chunks up to `80,000` bars (`inner_footprint_engine.py:322-386`), triggering multi-second backend loops (`test_binance_daily_inner_footprint_15_candles` in `test_binance_market_data.py:339` also failed asserting `5 >= 15`).
  - Frontend Effect #3 executes `renderCurrentSeries` on cache-hit pass AND again on resolved-fetch pass, calling `.setData()` on active series and `.setData([])` on 5 inactive series each time.
- **Root cause or suspected cause:** **CONFIRMED.** Heavy sequential `1m` backfill amplification in inner-footprint queries + double `setData` passes on frontend cache->network resolution. *(Exact % share of 5–6s delay between external CoinDCX/REST RTT, SQLite lock wait, and React/Controller `setData` is **SUSPECTED / NOT VERIFIED** without step-by-step live trace.)*
- **Reproduction steps:** Switch to `1D` or `4h` with Inner Footprint or Bubbles enabled on an uncached instrument.
- **Recommended fix:** Compute `inner_footprint` incrementally over viewport visible bars (e.g., `15–30` bars initially) with bounded parallel chunk fetches + SQLite persisted summaries, and skip redundant frontend `setCandles` if resolved snapshot equals cached window.
- **Expected measurable improvement:** Reduces initial `/footprint/inner` payload wait from **multiple seconds** to **`< 400ms`** on higher timeframes.
- **Regression risk:** **MEDIUM**.
- **Verification test:** Fix `test_binance_daily_inner_footprint_15_candles` and time `/api/v1/footprint/inner` on `1D` `limit=15`.

---

### Startup, Packaged EXE, Rendering & Hardware Profile Performance Findings

#### PERF-001
- **Finding ID:** `PERF-001`
- **Severity:** `CRITICAL`
- **File path and function name:** `backend/app/market_data/fyers/catalog.py` (`ALL_FYERS_INSTRUMENTS = build_fyers_catalog()`, `L738`; `search_fyers_option_contracts`, `L635-685`), `backend/app/market_data/__init__.py` (`L83`), `backend/app/server.py` (`lifespan`, `L19,128-146`), `backend/app/db/__init__.py` (`initialize`, `L510-690`; `sync_fyers_catalog`, `L1974-2062`)
- **Evidence:**
  - Importing `app.server` -> `app.market_data` synchronously imports `fyers/catalog.py`, which runs `build_fyers_catalog()` at module import time (`L738`), decompressing `nse_master_data.py` (85 KB) and preparing `nse_fo_master_data.py` (**1,011,196 bytes / 9,384 lines**, `669` futures + **`81,705` options**) before FastAPI/Uvicorn can bind a port! On first option search, `_ensure_fyers_fo_options_loaded` decompresses all `81,705` contracts synchronously on the asyncio event loop (`L635-685`).
  - `server.py:128` blocks port readiness on synchronous `db_manager.initialize()` (`PRAGMA quick_check` on `<=64 MiB` DB + migrations + updates + pruning), and `L137-146` immediately runs `_bg_discovery()` holding `_db_lock` across 4 catalog syncs (competing with first user requests).
- **Root cause or suspected cause:** **CONFIRMED.** Synchronous import-time monolith loading + cold-boot DB contention already pushed dev cold launch to `4,473.27 ms` (`REP-BENCH-003` B01 — 26.7 ms shy of 4,500 ms limit) even before `81,705` options were added.
- **Reproduction steps:** Import `app.server` in a cold Python process or start packaged backend and measure time before `/api/v1/health` first returns 200 OK.
- **Recommended fix:**
  1. Remove module-level `ALL_FYERS_INSTRUMENTS` construction; load/query NSE F&O instruments from an indexed SQLite table (or SQLite FTS5) seeded/upgraded only when version checksum changes (`schema_version`/catalog hash).
  2. Offload option string decompression / catalog search to `asyncio.to_thread` (or SQL query) so event loop never stalls, and stagger `_bg_discovery()` behind initial auth/first-chart load (`+3-5s`).
- **Expected measurable improvement:** Cuts backend cold import/startup latency by **`1–2+ seconds`** and eliminates multi-MB option array heap spike (`~50–120 MB` RAM saved on Oracle 1 GB micro VMs).
- **Regression risk:** **MEDIUM** — Requires clean cache/lazy accessor migration across catalog consumers.
- **Verification test:** Measure cold `python -c "import app.server"` wall time (`target < 400ms`) and cold `/api/v1/health` readiness time on test fixture.

---

#### PERF-002
- **Finding ID:** `PERF-002`
- **Severity:** `HIGH`
- **File path and function name:** `backend/app/market_data/performance_profiles.py` (`detect_optimal_hardware_profile`, `L78-119`; `get_active_performance_config`, `L121-124`), `src/utils/frameRateLimiter.ts` (`enabled`, `L52`; `setHardwareProfile`, `L224`; `detectOptimalProfile`, `L245`), `src/main.tsx` (`initRendererFrameCap`, `L12`)
- **Evidence:**
  - `git grep` proves `get_active_performance_config()` / `set_active_performance_profile()` are **zero-referenced in production backend code** (called only in `test_phase4_4_backend_performance.py`).
  - `frameRateLimiter.ts` initializes with `enabled = false`, `policy = 'native'`, `hardwareProfile = 'balanced'`; `setHardwareProfile()` and `detectOptimalProfile()` are **zero-referenced in `src/` runtime** (no settings UI exists either).
  - `performance_profiles.py:87-107` uses `ctypes.windll.kernel32.GlobalMemoryStatusEx` (Windows-only), hardcoding `total_ram_gb = 8.0` on Linux (Oracle Free VM!).
- **Root cause or suspected cause:** **CONFIRMED.** Both backend and frontend adaptive hardware profiles (`High / Balanced / Efficiency`) are implemented and unit-tested in isolation, yet completely unwired in production startup and runtime hot paths.
- **Reproduction steps:** Set `INSIDERVIEW_PERFORMANCE_PROFILE=low-resource` or boot on a 4 GB dual-core laptop -> observe `rendererFrameCapController.getMetrics().enabled === false` and unchanged Binance/Exness queue sizes (`1000`/`500`) & drain batch sizes (`16`).
- **Recommended fix:**
  1. Wire `performance_profiles.py` into `MarketDataService`, WS consumers (`consumer_drain_batch_size`, `max_buffer_events`, `yield_delay_seconds`), `BoundedMarketCache`, `RealTimeCandleEngine`, and `DatabaseManager` batch flushing; read `/proc/meminfo` on Linux.
  2. Auto-detect (`navigator.hardwareConcurrency`, `navigator.deviceMemory`, screen refresh rate / `isMobile`) on frontend boot in `main.tsx` to configure `rendererFrameCapController` (`High` = 120fps / full overlays, `Balanced` = 60fps, `Efficiency` = 30-45fps / reduced canvas overlays), plus expose user override in Chart/Performance settings.
- **Expected measurable improvement:** Cuts GPU/CPU frame budget on 60Hz laptops & low-spec PCs by **~35–50%** during high-frequency streams while protecting Oracle 1 GB VMs via `low-resource` queue/cache bounds.
- **Regression risk:** **LOW** — Opt-out (`high-performance` / `native`) preserves full desktop fidelity on high-end workstations.
- **Verification test:** Boot test with mocked 2-core/`deviceMemory=4` environment verifying `low-resource` / `Efficiency` mode activates automatically across backend config & `rendererFrameCapController.getMetrics()`.

---

#### PERF-003
- **Finding ID:** `PERF-003`
- **Severity:** `HIGH`
- **File path and function name:** `src/chart-engine/CandlestickChartController.ts` (`renderIndicators`, `L1975-2346`; `updateCandle`, `L4491-4738`), `src/chart-engine/indicators.ts` (`L288-304,548-559,830-844,986-1005,1125-1133`), `src/components/chart/CandlestickChartWorkspace.tsx` (`effectiveCandles`, `L7368-7377`; `indicatorStatusRows`, `L7379-7452`; `computeRenderedIndicatorLines`, `L7454-7494,8378`), `src/components/chart/OhlcHeader.tsx` (`L122-145`)
- **Evidence:**
  - `CandlestickChartWorkspace.tsx:607-608` subscribes the **entire 9,798-line workspace component** directly to `crosshairData` and `latestLiveCandle`, triggering full component re-render on every tick and every mouse pixel move.
  - Every live tick & crosshair move recomputes enabled indicators up to **3 separate times over full `N`-bar history**:
    1. `controller.updateCandle` -> `scheduleIndicatorSync()` -> `renderIndicators()` calls `computeIndicatorSeries(this.validCandles, ind)` (`O(N*P)`) and calls **`series.setData(output.data)` (full array replacement, never `series.update`)** on every indicator (`L2162,2186,2215`).
    2. `indicatorStatusRows` (`L7379-7452`) recomputes `computeIndicatorSeries` on every `latestLiveCandle` tick and `crosshairData` move.
    3. `computeRenderedIndicatorLines` (`L7454-7494,8378`) recomputes `computeIndicatorSeries` a 3rd time to emit duplicate SVG `<path>` elements over the LWC canvas.
  - In `heikin-ashi` mode (`CandlestickChartController.ts:4735`, `OhlcHeader.tsx:122`), every tick forces full `renderCurrentSeries(false)` (`.setData` on all 6 series) + `OhlcHeader` full transform.
- **Root cause or suspected cause:** **CONFIRMED.** Broad store subscriptions (`crosshairData`, `latestLiveCandle`) in `CandlestickChartWorkspace`, full-history indicator `setData` instead of tail updates, and redundant SVG indicator rendering. Also `ScannerWorkspace.tsx:167` selects the entire `tickerSnapshots` map cleanly causing full scanner re-render on any market tick.
- **Reproduction steps:** Load 2,000 candles with 3 indicators (e.g., Bollinger + Ichimoku + EMA), move mouse across chart or stream 10 ticks/sec; React Profiler shows full `CandlestickChartWorkspace` commits + 3x indicator math + `series.setData` per frame.
- **Recommended fix:**
  1. Isolate `crosshairData` & `latestLiveCandle` legend/countdown displays into leaf memoized components (`OhlcHeader` + isolated `CountdownBadge`), removing them from `CandlestickChartWorkspace` top-level render.
  2. Cache LWC indicator outputs and perform incremental **tail updates (`series.update`)** on live ticks in `CandlestickChartController` (falling back to `setData` only on historical prepend/switch).
  3. Remove duplicate `computeRenderedIndicatorLines` SVG paths (or compute readouts from Controller's already-computed series map).
- **Expected measurable improvement:** Eliminates **>80% of React component re-renders** and **`~90%` of per-tick indicator CPU work** on 10–30 tick/sec feeds.
- **Regression risk:** **MEDIUM** — Tail indicator evaluation must handle candle rollovers vs forming updates carefully (`EMA`/`RMA`/`RSI` state checkpoint at last closed bar).
- **Verification test:** `RendererChartHotPathOptimization.test.ts` extended with multi-indicator tick/crosshair render-count spy asserting `CandlestickChartWorkspace` renders `== 0` times on `crosshairData` moves & `updateCandle` ticks.

---

#### PERF-004
- **Finding ID:** `PERF-004`
- **Severity:** `HIGH`
- **File path and function name:** `src/components/chart/CandlestickChartWorkspace.tsx` (`syncViewportNow`, `L951-955`; `afterPaint`, `L981-985`; `gestureRaf`, `L998-1046`), `src/components/chart/ChartViewportSvgHost.tsx` (`L34`), `src/components/chart/VolumeBubblesOverlay.tsx` (`L94`), `src/components/chart/TradingSessionsOverlay.tsx` (`L163`), `src/components/chart/FootprintCanvasOverlay.tsx` (`drawCanvas`, `L717-733`)
- **Evidence:**
  - `syncViewportNow(true)` runs during every `afterPaint` and `gestureRaf` drag/wheel frame and invokes **`ReactDOM.flushSync`** synchronously across **3 separate component trees** (`ChartViewportSvgHost:34`, `VolumeBubblesOverlay:94`, `TradingSessionsOverlay:163`).
  - `FootprintCanvasOverlay.tsx:717-733` maps all `validCandles` and evaluates `evaluateMitigationAndNakedPocs` on every draw frame.
  - Directly corroborated by `REP-BENCH-003`: **B09 Pan/Zoom FAILED `< 25 ms` budget (`p95 = 28.60 ms`, `mean = 20.83 ms`)** and **B03 Quad-Grid (`4x workspace = 28 canvases`) dropped to `33.3 FPS` 1% low (`max = 66.7 ms`)**.
- **Root cause or suspected cause:** **CONFIRMED.** Triple synchronous React `flushSync` layout commits inside animation frames combined with full-history footprint canvas scans. *(Contribution of large drawing counts >30 to SVG layout time is **SUSPECTED**.)*
- **Reproduction steps:** Pan or wheel-zoom continuously for 5s on a chart with drawings + bubbles + footprint enabled (reproduces B09 `> 25 ms` frame spikes).
- **Recommended fix:** Replace `flushSync` viewport alignment in SVG/Bubble/Session overlays with direct GPU-friendly CSS transform (`translate3d`/viewBox mutation via ref or single Canvas layer) during active gestures, reserving React commit for post-gesture settle; restrict `FootprintCanvasOverlay.drawCanvas` strictly to visible bar indices `[from..to]`.
- **Expected measurable improvement:** Drops B09 pan/zoom p95 latency from `28.60 ms` to **`< 12 ms`** and raises Quad-Grid 1% low FPS (`> 55 FPS` on 60Hz+ hardware).
- **Regression risk:** **MEDIUM** — Drawing handle coordinates & bubble hitboxes must stay pixel-locked (`0px` lag) during drag (`Phase8_1_OrderFlowHeatmap.test.tsx`).
- **Verification test:** Re-run B09 CDP pan/zoom benchmark + `OrderBookFootprintAcceptance.test.tsx` + `Phase8_1_OrderFlowHeatmap.test.tsx`.

---

#### PERF-005
- **Finding ID:** `PERF-005`
- **Severity:** `HIGH`
- **File path and function name:** `electron/backend-supervisor.ts` (`waitForHealthy`, `L343-360`), `src/components/startup/StartupSplash.tsx` (`L79-174`), `src/services/backend-client.ts` (`fetchScanners`, `L2513-2527`), `src/App.tsx` (`L302-316,430-508`), `electron/ipc-handlers.ts` (`L154-160,1269`)
- **Evidence:**
  - Startup runs overlapping health polling loops (`200ms` HTTP loop in `backend-supervisor.ts` + `120ms` IPC -> HTTP loop in `StartupSplash.tsx`), each executing 4 SQLite `PRAGMA`s + `SELECT COUNT(*)` + logging.
  - `StartupSplash.tsx:152` calls `backendClient.fetchScanners()`, which hits `http://127.0.0.1:${port}/api/v1/scanners` **without `Authorization: Bearer`** -> triggers HTTP 401 (`13x authentication_failure` in `backend.jsonl`).
  - Both `StartupSplash` and `App.tsx` redundantly fetch `system.getStatus()` & `instruments.list()`, and GitHub update check runs twice (`App.tsx:302` + `ipc-handlers.ts:1269`).
- **Root cause or suspected cause:** **CONFIRMED.** Uncoordinated startup polling, legacy unauthenticated HTTP fallback bug, and duplicate mount fetches.
- **Reproduction steps:** Launch Electron dev/packaged app cleanly and inspect `backend.jsonl`: immediate `authentication_failure` on `/api/v1/scanners` plus repeated `/api/v1/health` bursts.
- **Recommended fix:** Route `fetchScanners` cleanly through authenticated transport (`window.insiderview` / Bearer), remove `StartupSplash` duplicate health polling (subscribe solely to `system.onStatusChanged` push event from `BackendSupervisor`), and coalesce initial `instruments.list()` + updater check.
- **Expected measurable improvement:** Eliminates HTTP 401 log noise & `~15–25` redundant health/catalog IPC+SQLite round-trips during startup.
- **Regression risk:** **LOW**.
- **Verification test:** Startup smoke test asserting `0` `authentication_failure` events in `backend.jsonl` and single `instruments.list()` invocation on launch.

---

#### PERF-006
- **Finding ID:** `PERF-006`
- **Severity:** `HIGH` *(SUSPECTED packaged delta — runtime benchmark `NOT VERIFIED`)*
- **File path and function name:** `backend/insiderview-backend.spec` (`L42-82`), `electron-builder.yml` (`L1-39`), `backend/main.py` (`L41-51`)
- **Evidence:**
  - `backend/insiderview-backend.spec:53-82` packages PyInstaller `onedir` (`exclude_binaries=True`, `upx=False`, `optimize=0`), generating **861 files / `72.1 MB`** (`libscipy_openblas64_` `19.64 MB`, `_rust.pyd` `9.44 MB`, `insiderview-backend.exe` `9.63 MB`, etc.) bundled into `resources/backend`. `electron-builder.yml` packages frontend inside `app.asar`.
  - **Runtime Measurement Status:** Packaged EXE execution (`release/win-unpacked/Insiderview Desktop.exe`) and Core i5 / 8 GB RAM host profiling are **`NOT VERIFIED`** in this environment.
- **Root cause or suspected cause:** **SUSPECTED.** On customer Windows PCs (especially HDD/lower-end SSD + active Windows Defender SmartScreen + 8 GB RAM), scanning `861` native DLL/PYD binaries (`72.1 MB`) at cold spawn, decompressing ASAR bundles, and unpacking `1+ MB` F&O PYZ constants without hardware-profile throttling (`PERF-002`) explain why installed EXEs run noticeably slower on external PCs than warm dev machines.
- **Reproduction steps:** Install built `Insiderview Desktop Setup 0.1.2.exe` on a clean Windows 10/11 PC (Core i5 / 8 GB RAM) with Windows Defender active and measure cold launch + first chart render time.
- **Recommended fix:** Audit and prune unused heavy scientific binaries (`scipy`/`openblas` 19.64 MB if not required by active runtime modules), defer optional heavy imports, fix `PERF-001` & `PERF-002`, and benchmark the packaged NSIS binary directly on a Core i5 / 8 GB RAM baseline machine.
- **Expected measurable improvement:** Pruning `scipy`/`openblas` alone shrinks backend bundle by `~20 MB` and cuts dozens of DLL loads at Defender scan time; exact runtime delta requires post-fix Core i5 / 8 GB benchmark (`NOT VERIFIED` today).
- **Regression risk:** **LOW** — Verify active strategy/AI/stats modules before stripping any scientific library.
- **Verification test:** Run cold-launch + B01–B09 CDP benchmark harness directly against installed packaged `Insiderview Desktop.exe` on target Core i5 / 8 GB hardware.

---

### Universal Client Readiness Findings (Browser / PWA / Mobile OHLC / Oracle Free VM)

#### UNIV-001
- **Finding ID:** `UNIV-001`
- **Severity:** `HIGH`
- **File path and function name:** `electron/main.ts` (`L114-115`), `src/styles/globals.css` (`L24-341,5594`), `src/styles/aura.css` (`L895,902`), `src/components/chart/CandlestickChartWorkspace.tsx` (`L1217-1221,2845-3200`), `src/components/layout/{TopToolbar,RightMarketDock,LeftDrawingBar,TitleBar}.tsx`, `index.html`
- **Evidence:**
  - Fixed desktop dimensions: `minWidth: 1024`, `.app-shell` `100vw x 100vh` (breaks mobile dynamic address bars without `100dvh`), permanent 3-column layout (`LeftDrawingBar` + Chart + `RightMarketDock` `min 190px`), **zero CSS breakpoints below `1120px` (`aura.css:902`)**, zero PWA manifest/service worker in `index.html` / `vite.config.ts`.
  - Chart gesture sync (`CandlestickChartWorkspace.tsx:1217-1221`), drawings (`2845-3200`), `BarStatsMatrixOverlay` (`L105`), `ChartTradingOverlay` (`L149`), `BottomTradingPanel` (`L238`), modals (`ChartSettingsModal:684`, `IndicatorsModal:318`), and `ReplayControlBar:122` use **mouse-only (`mousedown`/`mousemove`/`mouseup`)** handlers without Pointer Events (`onPointerDown`/`Move`/`Up`) or touch gestures.
  - Zero Mobile OHLC-only mode toggle gating `FootprintCanvasOverlay` (2,925 lines), `HeatmapCanvasOverlay` (1,687 lines), `OrderBookPanel`, `TimeSalesPanel`, or 4x Quad-Grid.
- **Root cause or suspected cause:** **CONFIRMED.** UI/CSS/input system was designed solely for `>= 1024x680` mouse+keyboard desktop screens.
- **Reproduction steps:** Open app viewport at `390x844` (mobile) in Chromium DevTools; toolbar/dock crush the chart canvas, modals clip, and drawing/panel drag fails via touch events.
- **Recommended fix:**
  1. Add responsive `< 768px` / `< 480px` shell layout (collapsible drawer watchlist, compact top bar, bottom navigation tabs) using `100dvh`.
  2. Migrate mouse-only chart/drawing/overlay/modal handlers to Pointer Events with `touch-action: none`.
  3. Add automatic/manual **Mobile OHLC Lightweight Mode** that lazy-skips Footprint, Heatmap, full DOM, and multi-chart bundles (`FootprintCanvasOverlay`, `HeatmapCanvasOverlay`, `OrderBookPanel`, `TimeSalesPanel`) on small viewports, plus PWA manifest + offline asset caching.
- **Expected measurable improvement:** Makes Mobile client responsive at `360–430px` width and reduces Mobile JS bundle/RAM & canvas count by **>60%** in OHLC-only mode.
- **Regression risk:** **MEDIUM** — Must preserve exact desktop hover/right-click/drag ergonomics cleanly (`@media` / pointer capability checks).
- **Verification test:** Playwright viewport tests at `390x844` (touch emulation) and `1440x900` asserting zero horizontal overflow, working touch chart pan/zoom, and unmounted Footprint/Heatmap components in Mobile OHLC mode.

---

#### UNIV-002
- **Finding ID:** `UNIV-002`
- **Severity:** `HIGH`
- **File path and function name:** `backend/app/auth/__init__.py` (`_password_work_gate`, `L352`; `LocalSQLiteAuthProvider`, `L495-535`), `backend/app/config/__init__.py` (`L12-17,25`), `backend/app/market_data/performance_profiles.py` (`L87-105`), `backend/app/db/__init__.py` (`L310,475`)
- **Evidence:**
  - `_password_work_gate = asyncio.Semaphore(1)` (`auth/__init__.py:352`) serializes Argon2id hashes (`64 MiB` memory cost each) to 1 login/signup globally.
  - `validate_session` (`auth/__init__.py:495-535`) writes `touch_user_session` + reads all workspace keys on authenticated requests, contending with market-data commits on the single SQLite connection.
  - `config/__init__.py:12-17` defaults data dir to `~/AppData/Roaming/InsiderviewDesktop` on Linux unless overridden, and `performance_profiles.py:87-105` cannot read Linux `/proc/meminfo`.
  - `nse_fo_master_data.py` (`81,705` options JSON in memory) risks OOM pressure on Oracle Free Tier E2.1.Micro (`1 GB RAM`).
- **Root cause or suspected cause:** **CONFIRMED.** Local single-user desktop assumptions embedded into Auth, Config, Memory Profiling, and DB storage.
- **Reproduction steps:** Deploy `backend/` on a Linux `1 OCPU / 1 GB RAM` container without overrides and trigger 5 simultaneous logins + active live feeds + `search_fyers_option_contracts`.
- **Recommended fix:**
  1. Separate auth/user workspace storage (`users.sqlite3` or Postgres) from high-throughput market-data storage (`market.sqlite3`/in-memory ring buffers) and rate-limit `touch_user_session` updates (e.g., max once per 5 min).
  2. Use OS-neutral `pathlib` / XDG (`~/.local/share/insiderview` or `INSIDERVIEW_APP_DATA_DIR`) + `/proc/meminfo` reader on Linux.
  3. Move 81k NSE option lookup to disk-backed SQLite index rather than keeping parsed dicts in RAM, and configure bounded concurrency for Argon2id tuned to available RAM.
- **Expected measurable improvement:** Keeps Oracle Free VM backend RAM well under `300–500 MB` (safe for `1 GB` Micro or multi-user `24 GB` Ampere VM) and prevents auth writes from stalling live market ingestion.
- **Regression risk:** **MEDIUM** — Requires clean separation of user DB vs market DB initialization in `DatabaseManager` / repositories.
- **Verification test:** Multi-user load test (20 concurrent sessions + live WS streams) measuring SQLite lock wait (`< 5 ms`) and RSS memory (`< 400 MB`).
