# INSIDERVIEW — PHASE 1: RECOMMENDED PHASE 2+ FIX SEQUENCE (`docs/PHASE_1_RECOMMENDED_FIX_SEQUENCE.md`)

**Audit Mode:** Phase 1 Read-Only Audit Deliverable — **STOP BEFORE IMPLEMENTATION (Approval Required for Phase 2)**  
**Target Workspace:** `E:\Insiderview-Desktop`  
**Audit Date:** 2026-11-30

---

## 1. Prioritized Dependency-Ordered Fix Plan

Fixing Insiderview without destabilizing live market-data accuracy requires sequencing **data integrity & WS health first**, then **timeframe & render latency**, then **packaging & hardware profiles**, and finally **Oracle VM multi-tenant + universal web/mobile extraction**.

```mermaid
flowchart LR
    W1["Wave 1 (P0): WS Health & SQLite Concurrency\n(WS-001..004, PIPE-002, PIPE-004, PIPE-008)"] --> W2["Wave 2 (P1): Exchange Scope & TF Switch Speed\n(PIPE-006, TF-001..005, WS-005..009)"]
    W2 --> W3["Wave 3 (P1): Render 60/120FPS, Startup & Hardware Profiles\n(PERF-001..006, PIPE-003, PIPE-005)"]
    W3 --> W4["Wave 4 (P2): Multi-Tenant Oracle VM & Universal Web/Mobile\n(PIPE-001, PIPE-007, WS-011, UNIV-001, UNIV-002)"]
```

---

## Wave 1 — P0: Stabilize Live Updates, SQLite Concurrency & Broken Test Regressions
**Goal:** Eliminate silent socket freezes (`CONNECTED` while candles halt), stop SQLite `"SQL statements in progress"` lock errors (`2,452` logged historically), and resolve existing failing unit tests cleanly.

| Order | Finding IDs | Target Files | Exact Changes | Success Gate / Verification |
|---|---|---|---|---|
| **1.1** | `WS-001` | `backend/app/ws/__init__.py` | Replace sequential `await wait_for(send_text, 2.0)` in `broadcast()` with bounded per-client send queues + per-client writer tasks (drop stale depth/quote updates or disconnect unresponsive consumers). | Slow-client pytest (`send_text` sleeps 5s) shows `< 5ms` `broadcast()` return and zero upstream drops. |
| **1.2** | `PIPE-002` | `backend/app/db/__init__.py`, `backend/app/market_data/__init__.py` | Separate read connection(s) or lock reads/writes consistently so `"cannot commit transaction - SQL statements in progress"` cannot happen; buffer/debounce forming candle DB commits (`250-500ms`) while persisting completed bars immediately on rollover; align `busy_timeout` PRAGMA with test contract (`test_sqlite_wal_durability.py`). | `0` `"SQL statements in progress"` or `database_lock_retry_exhausted` under concurrent write+read stress test; `test_sqlite_wal_durability.py` passes 100%. |
| **1.3** | `WS-002`, `WS-003`, `WS-004` | `binance/ws.py`, `market_data/__init__.py`, `fyers/live.py`, `exness/live.py` | **Binance:** Fix `@kline_1M`/`1d`/`1w` case bug & canonicalize incoming `k["i"]`. **FYERS:** Add read timeout (`wait_for`), market-hours-aware heartbeat pong/timeout check, fix double-backoff + jitter, surface empty HSM token failure. **Exness:** Remove double `ws.send()` (use `SubscriptionScheduler` exclusively), wire `record_heartbeat()`, reconnect cleanly on confirmed `feedFrozen=True` during FX session hours. | `1D`/`1W`/`1M` Binance live candle test passes; FYERS half-open socket test reconnects `< 25s`; Exness subscribe `ws.send` spy == 1 frame; `test_binance_*`, `test_exness_*`, `test_fyers_*` pass. |
| **1.4** | `PIPE-004`, `WS-006`, `PIPE-008` | `candle_engine.py`, `market_data/__init__.py`, `CandlestickChartWorkspace.tsx` | Wrap `begin_historical_transition` in `try/finally` without wiping existing `candles_by_open_ms`; pin active subscribed series against `64`-cap LRU eviction; decouple FYERS inline socket emit via bounded queue; fix `test_phase3_2_overlap_audit.py`, `test_fyers_auth.py`, `test_fyers_orderflow.py`. | `pytest` targeted suite passes with **0 failures** (eliminating all 9 currently failing tests). |

---

## Wave 2 — P1: Exchange Scope Cleanup, Freshness Telemetry & Timeframe Switch (`5–6s -> < 300ms` Warm / `< 1.2s` Cold)
**Goal:** Remove dead CoinDCX / Binance Futures scope, expose real end-to-end feed freshness telemetry, and dismantle the `5–6s` timeframe-switch waterfall.

| Order | Finding IDs | Target Files | Exact Changes | Success Gate / Verification |
|---|---|---|---|---|
| **2.1** | `PIPE-006`, `WS-010` | `backend/app/market_data/*`, `db/*`, `server.py`, `src/*` | **CoinDCX Removal (`TASK SCOPE-001`) COMPLETED (Wave 1 scope gate):** Extracted `StreamConnectionState`, `AdapterConnectionStatus`, `normalize_timestamp_ms`, `resolve_volume_unit_label`, etc. into `backend/app/market_data/types.py`; deleted `coindcx_ws.py`, `coindcx_candles.py`, `coindcx_discovery.py`; removed CoinDCX adapters/discovery/API/UI/tests with non-destructive legacy DB deactivation. *Remaining for Wave 2:* restrict Binance ingestion & catalog to **Spot only** (`NSE F&O`, `Exness ~30 FX`, `Binance Spot`, `Deribit F&O`). | `0` `coindcx_ws_connection_error` logs; `test_scope_001_coindcx_removal.py` & `CoinDcxRemoval.test.tsx` pass; Wave 2 `GET /api/v1/instruments` will restrict Binance to Spot only. |
| **2.2** | `WS-005`, `WS-007`, `WS-008`, `WS-009` | `binance/ws.py`, `market_data/__init__.py`, `fyers/live.py`, `exness/live.py`, `StatusBar.tsx` | Add `last_candle_updated` & `last_broadcast_completed` telemetry + pass full `get_feed_status()` through `/api/v1/stream/status` so `CONNECTED` != frozen feed; trigger per-instrument silence reconnect on Binance; add Exness/FYERS reconnect REST backfill; standardize jittered backoff (`±50%`); bound overflow event dispatch (`_overflow_queue`). | Simulated silent drop on 1 of 2 Binance symbols auto-recovers; UI shows distinct `SOCKET` vs `FEED STALE/FROZEN` indicator. |
| **2.3** | `TF-001`..`TF-005` | `CandlestickChartWorkspace.tsx`, `historical-data-manager.ts`, `backend-client.ts`, `VolumeBubblesOverlay.tsx`, `market_data/__init__.py`, `fyers/candles.py` | **Frontend:** Eliminate `loadInitialWindow -> subscribeStream` waterfall; dedup in-flight `loadInitialWindow`; remove `timeframe` from `VolumeBubblesOverlay` `1m` fetch deps; fix double `flushPendingLogicalRange` with `{ skipIfUnchanged: true }`; fix Effect #2c stale `candles`; preserve newer live ticks across `setCandlesAndGaps`. **Backend:** Stop forcing full upstream REST backfills on historical known-gap series (`DataGap(resolved=True)`); share/coalesce backfill inside `subscribe_live_series`; switch `fyers/candles.py` to `http_pool`; persist fetched `1m`/`5m` source bars when aggregating non-native TFs; single `GROUP BY` query for FYERS tail check; incremental viewport-first `inner_footprint`. | Instrumented timing test across `1m -> 5m -> 15m -> 30m -> 1h -> 1D`: warm TF switch **< 250 ms**, cold uncached switch **< 1.2 s** (`0` duplicate `/api/v1/candles` + `get_or_backfill_candles` calls per switch). |

---

## Wave 3 — P1: Chart Render Smoothness, Startup / EXE Optimization & Active Hardware Profiles
**Goal:** Fix B09 Pan/Zoom failure (`28.60ms > 25ms`), eliminate triple indicator recomputations & React re-render storms, speed up cold start, and activate automatic `High / Balanced / Efficiency` profiles.

| Order | Finding IDs | Target Files | Exact Changes | Success Gate / Verification |
|---|---|---|---|---|
| **3.1** | `PERF-003`, `PERF-004`, `PIPE-005` | `src/App.tsx`, `CandlestickChartWorkspace.tsx`, `CandlestickChartController.ts`, `RightMarketDock.tsx`, `ScannerWorkspace.tsx`, `FootprintCanvasOverlay.tsx`, overlays | Centralize `stream.onEvent` into a single store dispatcher (removing 3x duplicate `live_quote_update` work + batching ticks per frame); isolate `crosshairData`/`latestLiveCandle` out of 9.7k-line `CandlestickChartWorkspace`; switch `CandlestickChartController` indicators (and `heikin-ashi` tail where valid) to incremental tail updates & remove duplicate SVG indicator `<path>` pass; replace 3x synchronous `flushSync()` in pan/zoom/`afterPaint` with ref-driven GPU/canvas transforms; restrict `FootprintCanvasOverlay.drawCanvas` to visible range `[from..to]`. | B09 Pan/Zoom p95 **`< 15 ms`** (`<= 25ms` budget PASS); B03 Quad-Grid 1% low **`>= 55 FPS`**; React render count `0` on `CandlestickChartWorkspace` during crosshair mousemove. |
| **3.2** | `PERF-001`, `PERF-005`, `PERF-006`, `PIPE-003` | `fyers/catalog.py`, `server.py`, `StartupSplash.tsx`, `backend-client.ts`, `binance/dns_fallback.py`, `insiderview-backend.spec` | Remove import-time `ALL_FYERS_INSTRUMENTS` monolith decompression (load/FTS-index from SQLite, offload option filter to thread); remove `StartupSplash` duplicate health polling & unauthenticated 401 `fetchScanners()`; stagger `_bg_discovery()`; move Binance DoH out of global `socket.getaddrinfo` blocking hook into async resolver; audit/trim heavy unused DLLs (`scipy_openblas` `19.6MB` if unused) & fix stale `0.1.0` strings in `installer.nsi` / `config/__init__.py`. | Cold backend startup `< 1.5s`; `0` startup 401s; benchmark **packaged EXE** (`Insiderview Desktop.exe`) on both i7 and Core i5 / 8 GB RAM (turning `NOT VERIFIED` into verified baseline). |
| **3.3** | `PERF-002` | `backend/app/market_data/performance_profiles.py`, `src/utils/frameRateLimiter.ts`, `src/main.tsx`, Settings UI | Wire `get_active_performance_config()` into WS drain batching, buffer caps, SQLite flush intervals & cache caps; add Linux `/proc/meminfo` detection; auto-activate `rendererFrameCapController` (`High` / `Balanced` / `Efficiency`) on startup from hardware concurrency/memory + display refresh rate + user toggle. | Automated test confirming `low-resource` / `Efficiency` caps engage automatically on simulated 2-core / 4 GB hardware. |

---

## Wave 4 — P2: Oracle Free VM Hybrid Split & Universal Client (Desktop, Browser/PWA, Mobile OHLC)
**Goal:** Deploy central ingestion/aggregation/Large Trade detection/distribution onto Oracle Free VM while supporting Desktop, Laptop, Browser/PWA, and lightweight Mobile OHLC clients cleanly.

| Order | Finding IDs | Target Files | Exact Changes | Success Gate / Verification |
|---|---|---|---|---|
| **4.1** | `PIPE-001`, `WS-011`, `UNIV-002` | `backend/main.py`, `server.py`, `api/__init__.py`, `ws/__init__.py`, `auth/__init__.py`, `StreamLeaseManager` | Allow configurable bind host + CORS allowlist behind TLS proxy; replace shared `INSIDERVIEW_SESSION_TOKEN` dependency with user session Bearer JWT/token across REST & `/ws`; wire per-connection WS topic/symbol subscription filtering + `StreamLeaseManager` ref-counting + server-side WS idle heartbeat; separate user/auth/workspace DB from market DB (and debounce `touch_user_session`); keep Windows DPAPI local + add server-side encrypted vault (AES-GCM/env KMS) for remote broker sessions. | 20 concurrent multi-user WS+REST load test on Linux/Oracle VM stays `< 400 MB` RSS, `0` cross-user leaks, `0` upstream duplicate Binance subscriptions. |
| **4.2** | `PIPE-007` | `src/services/backend-client.ts`, `src/App.tsx`, `AuthScreen.tsx`, `StartupSplash.tsx`, `exness/fyers` modals | Implement pluggable `TransportAdapter` (`ElectronIpcTransport` vs `HttpWsTransport` with direct browser `WebSocket` + Bearer auth + dynamic API base URL); remove `hasAuthBridge` bypass in `App.tsx:724` so Browser/PWA renders proper `<AuthScreen />` and streams all market data without `window.insiderview`. | Full app workflow (login -> chart -> timeframe switch -> live ticks -> orderbook/options) passes in headless Chromium without Electron preload. |
| **4.3** | `UNIV-001` | `index.html`, `vite.config.ts`, `globals.css`, `aura.css`, `TopToolbar.tsx`, `RightMarketDock.tsx`, `LeftDrawingBar.tsx`, `TitleBar.tsx`, `CandlestickChartWorkspace.tsx` | Add `< 768px` / `< 480px` mobile responsive layout (`100dvh`, drawer dock, non-Electron header); migrate mouse-only handlers (`mousedown`/`mousemove`) to Pointer Events + touch pan/zoom; gate `FootprintCanvasOverlay`, `HeatmapCanvasOverlay`, `OrderBookPanel`, `TimeSalesPanel`, and multi-chart behind **Mobile OHLC-only lightweight mode**; add PWA manifest + service worker shell cache. | Playwright mobile viewport (`390x844` touch) passes OHLC chart rendering, timeframe switching, live updates, and zero horizontal overflow with Footprint/Heatmap unmounted. |

---

## 2. Effort & Risk Summary *(Explicit Estimates — Require Runtime Benchmarking After Each Wave)*

| Wave | Scope | Estimated Effort *(Estimate Only)* | Primary Risks & Mitigations |
|---|---|---|---|
| **Wave 1 (P0)** | WS reliability + SQLite concurrency + failing tests | ~3–5 engineering days | Overlapping candle state transitions -> guard with existing `test_phase3_2_overlap_audit.py` + multi-client fault suite. |
| **Wave 2 (P1)** | CoinDCX/Futures removal + freshness telemetry + TF switch pipeline | ~4–6 engineering days | Test suite fixtures coupled to CoinDCX / Futures -> migrate test fixtures deliberately to Binance Spot/Exness/FYERS. |
| **Wave 3 (P1)** | React/Chart render hot paths + cold-start/EXE + hardware profiles | ~4–6 engineering days | Overlay alignment regressions (`flushSync` removal) -> validate via CDP pan/zoom & `OrderBookFootprintAcceptance` tests. |
| **Wave 4 (P2)** | Oracle VM multi-tenant backend + Web/PWA + Mobile OHLC | ~7–10 engineering days | Auth/secret storage split between Electron DPAPI & remote VM -> maintain strict local-desktop backward compatibility. |

---

*Phase 1 Audit Complete. Stop here and await explicit approval before initiating Wave 1 / Phase 2 code modifications.*

---

## 3. SCOPE-001 Execution Update (`2026-11-30`)
- **`TASK SCOPE-001` (Complete CoinDCX Removal):** Completed in Wave 1. See [WAVE_1_IMPLEMENTATION_REPORT.md](file:///e:/Insiderview-Desktop/docs/WAVE_1_IMPLEMENTATION_REPORT.md) and [WAVE_1_TEST_REPORT.md](file:///e:/Insiderview-Desktop/docs/WAVE_1_TEST_REPORT.md).
- **Boundary Preserved:** Wave 2 (`Binance Spot-only restriction`, freshness telemetry upgrades, and TF switch optimization) has **NOT** been started.
