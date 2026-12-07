# INSIDERVIEW — PHASE 1: UNIVERSAL HYBRID ARCHITECTURE PIPELINE AUDIT (`docs/PHASE_1_PIPELINE_AUDIT.md`)

**Audit Mode:** Phase 1 Read-Only Engineering Audit (zero application source files modified)  
**Target Workspace:** `E:\Insiderview-Desktop`  
**Audit Date:** 2026-11-30  
**Scope:** End-to-end real-time and historical market data pipeline, SQLite WAL persistence, Electron IPC vs. universal client boundaries, Exchange scope alignment, and Oracle Free VM / Multi-Client hybrid readiness.

---

## 1. Executive Summary & Architectural Reality Check

Insiderview Desktop currently operates as a **single-tenant local Windows Electron + Python FastAPI (`uvicorn` single-worker) sidecar application** bound exclusively to `127.0.0.1` (`backend/main.py:25-51`). While partial abstractions exist for multi-user auth (`backend/app/auth/__init__.py:123-290`), stream lease reference-counting (`backend/app/market_data/stream_leases.py`), and hardware performance tiers (`backend/app/market_data/performance_profiles.py`), **none of these multi-user or hardware-adaptive layers are wired into the live market-data ingestion, timeframe-switching, or WebSocket broadcast paths.**

### Key Architectural Mismatches vs. Locked Hybrid Product Requirements
| Locked Requirement | Current Codebase Reality | Evidence | Gap Severity |
|---|---|---|---|
| **Oracle Free VM** (central shared ingestion, aggregation, Large Trade detection, storage, distribution) | Single-process FastAPI hardcoded to `127.0.0.1`, zero CORS, single shared `INSIDERVIEW_SESSION_TOKEN`, global non-isolated `ws_manager.broadcast()`, per-trade SQLite commits | `backend/main.py:25-43`, `backend/app/ws/__init__.py:76-120`, `backend/app/market_data/__init__.py:4467-4501` | **CRITICAL** |
| **Desktop / Browser / Laptop thin-edge** (local Footprint, Heatmap, indicators, chart, historical cache) | 140+ `window.insiderview.*` Electron IPC calls across 15 frontend files; Browser mode bypasses `StartupSplash`/`AuthScreen` (`App.tsx:724`) and lacks `/ws` & candle/orderflow HTTP+Bearer transport | `electron/preload.ts:45-371`, `src/services/backend-client.ts:294-2927`, `src/App.tsx:724` | **CRITICAL** |
| **Mobile** (OHLC-focused lightweight experience) | Fixed `minWidth` desktop shell, zero `< 768px` responsive CSS, mouse-only (`mousedown`/`mousemove`) chart gestures/drawings, no mobile gating for Footprint/Heatmap/DOM/4x grid | `src/styles/globals.css:24-341,5594`, `CandlestickChartWorkspace.tsx:1217-1221,2845-3200` | **HIGH** |
| **Hardware Profiles** (Auto High / Balanced / Efficiency) | `performance_profiles.py` never called in runtime; `frameRateLimiter.ts` defaults `enabled=false`; RAM check Windows-only (`ctypes.windll.kernel32`) | `backend/app/market_data/performance_profiles.py:87-137`, `src/utils/frameRateLimiter.ts:52` | **HIGH** |
| **Exchange Scope** (NSE F&O, Exness ~30 Forex, Binance Spot-only, Deribit F&O; **NO CoinDCX**) | **CoinDCX still embedded in 325 references across 30 backend files**; **Binance Futures (`BINANCE:FUTURES:*`) still active** alongside Spot | `backend/app/market_data/__init__.py`, `backend/app/db/__init__.py:1551-1552` | **HIGH** |

---

## 2. Actual End-to-End Market Data Pipeline

```mermaid
flowchart TD
    subgraph Upstream["1. Exchange Upstream Sources (Single Asyncio Event Loop)"]
        BWS["Binance Spot & Futures WS\n(binance/ws.py: _connection_manager_loop)"]
        EWS["Exness Forex WS\n(exness/live.py: _ws_loop)"]
        FWS["FYERS v3 HSM Binary WS\n(fyers/live.py: _run_loop)"]
        CWS["CoinDCX Spot & Futures WS (Legacy)\n(coindcx_ws.py: _connection_loop)"]
        DREST["Deribit Options REST Only\n(options/adapters/deribit.py)"]
    end

    subgraph Ingest["2-5. Queueing, Parsing, Normalization & Deduplication"]
        BQ["Bounded Instrument/System Queues (1000/500)\n+ ByteBudget (64MiB/1MiB) + LRU Dedup (4096)"]
        EQ["Bounded Queues (500/100) + Global Dedup (5000)\n(ExnessConfig 2000 ignored)"]
        FQ["UNBUFFERED Inline Binary Decode\n(NO queue, NO dedup, blocks WS reader)"]
        CQ["Bounded Queues (500/100, max 32 subs)\n+ LiveTradeProcessor (LRU 4096, hardcoded COINDCX)"]
    end

    subgraph Agg["6-7. Candle Aggregation & Persistence"]
        CE["RealTimeCandleEngine\n(max_active_series=64 LRU, max_bars=2000)"]
        EBAR["Exness _forming_bars + retained(50)"]
        FBAR["_on_fyers_tick -> _fyers_forming_bars\n(Cumulative vol delta -> Indian UTC buckets)"]
        BKLINE["_on_binance_candle -> reconcile_authoritative_kline"]
        CACHE["BoundedMarketCache (64 series / 2000 bars)"]
        DB["DatabaseManager (Single aiosqlite conn)\nWrites: _db_lock | Reads: UNLOCKED\nCoinDCX: COMMIT on EVERY trade"]
    end

    subgraph Dist["8-9. Distribution (Single-Tenant Loopback)"]
        WSM["WebSocketConnectionManager.broadcast()\nSequential wait_for(send_text, 2.0) across ALL clients"]
        EIPC["Electron BackendSupervisor (127.0.0.1 WS)\n-> BrowserWindow.webContents.send('stream:event')"]
    end

    subgraph Client["10-11. Frontend State & Chart Render (Electron Renderer)"]
        APP["App.tsx + CandlestickChartWorkspace + RightMarketDock\n(3 duplicate listeners on live_quote_update)"]
        ZUS["Zustand useAppStore\n(sync evaluatePriceAlerts + evaluatePaperOrdersAndPositions)"]
        HDM["HistoricalDataManager (LRU 16 / 35k) & backendClient (LRU 32)"]
        LWC["CandlestickChartController (LWC v5)\nseries.update() + FULL O(N) indicator setData()"]
        SVG["afterPaint / gestureRaf -> 3x React flushSync()\nChartViewportSvgHost + VolumeBubbles + TradingSessions + Canvas Overlays"]
    end

    BWS --> BQ --> CE & BKLINE
    EWS --> EQ --> EBAR
    FWS --> FQ --> FBAR
    CWS --> CQ --> CE
    CE & BKLINE & EBAR & FBAR --> CACHE & DB
    CE & BKLINE & EBAR & FBAR --> WSM --> EIPC --> APP
    APP --> ZUS & HDM
    APP & ZUS --> LWC --> SVG
```

---

## 3. Stage-by-Stage Pipeline Inventory

| Stage | Relevant Files & Functions | Thread / Loop | Input -> Output Structure | Queue / Buffer | Blocking Operations & Hazards | Error Handling | Metrics / Logging | Shared vs Per-User |
|---|---|---|---|---|---|---|---|---|
| **1. Exchange WS** | `binance/ws.py:_connection_manager_loop` (`L1013`), `exness/live.py:_ws_loop` (`L1757`), `fyers/live.py:_run_loop` (`L397`), `coindcx_ws.py:_connection_loop` (`L946`) | Main `asyncio` event loop (single Uvicorn process) | Raw JSON text or FYERS HSM binary frames | TCP socket buffers; `websockets` `max_size=2MB-4MB` | `binance/dns_fallback.py:47-128` (`socket.getaddrinfo` synchronous `urllib.request.urlopen` DoH up to 6s) | Exponential backoff (zero jitter on FYERS/CoinDCX) | `log_event(...)` structured JSONL | **Shared** globally |
| **2. Reception** | `binance/ws.py:_enqueue_message` (`L1240`), `exness/live.py:enqueue_raw_quote` (`L1074`), `fyers/live.py:_process_binary_message` (`L621`), `coindcx_ws.py:_enqueue_event` (`L676`) | Main `asyncio` loop | Raw payload + `recv_ms` + `ByteReservationHandle` | Binance: `1000/inst`, `500 sys`; Exness: `500/inst` (ignores config `2000`), `100 sys`; **FYERS: none** | Drop-oldest eviction; Binance/CoinDCX `create_task(_dispatch_overflow_event)` unbounded per drop | Overflow drops oldest or bypasses on budget fail | Drop counters, byte budget snapshots | **Shared** globally |
| **3. Parsing** | `binance/ws.py:_dispatch_message` (`L1531`), `exness/live.py:_process_quote_item` (`L1316`), `fyers/live.py:_handle_datafeed_response` (`L680`), `trade_processor.py:process_raw_trade` (`L98`) | Main `asyncio` loop (consumers drain 16 items/queue/cycle) | Dict -> `NormalizedTradeEvent` / `ExnessQuoteTick` / scaled FYERS dict | In-flight tuple in `asyncio.Queue` | Synchronous Pydantic model validation (`ExnessQuoteTick`, `NormalizedTradeEvent`) | Try/except per item; FYERS `_emit_tick` catches all errors at `debug` level (`L316`) | Stats counters; silently drops unknown Exness frame shapes | **Shared** globally |
| **4. Normalization** | `binance/catalog.py:resolve_binance_raw_symbol`, `exness/normalizer.py:normalize_quote_tick`, `fyers/live.py:infer_fyers_quote_rule_side` (`L47`), `trade_processor.py` | Main `asyncio` loop | UTC ms timestamp, canonical ID (`EXCHANGE:TYPE:SYM`), price/qty/maker side | Stateless / `_topic_state` (FYERS) | `datetime` / `Decimal` conversions | Drops non-finite / `ts > recv + 600s` (Exness) | Diagnostic counters | **Shared** globally |
| **5. Deduplication** | `binance/ws.py:BinanceTradeDeduplicator` (`L258`), `exness/live.py:ExnessQuoteDeduplicator` (`L107`), `trade_processor.py` (`L253`), **FYERS: none** | Main `asyncio` loop | `(inst_id, native_id or det key)` -> bool accept/drop | Binance: `4096/inst`; Exness: **`5000` global**; CoinDCX: `4096/inst`; Bucket meta: `2048` IDs | O(1) `OrderedDict` LRU | Conflicting payload logged on Binance | `duplicate_count` in stats | **Shared** globally |
| **6. Candle Aggregation** | `candle_engine.py:apply_trade` (`L691`), `reconcile_authoritative_kline` (`L421`), `market_data/__init__.py:_on_fyers_tick` (`L657`), `_on_binance_candle` (`L880`), `exness/live.py` (`L1382`) | Main `asyncio` loop | Normalized tick/quote/kline -> `{completedCandle, updatedCandle}` | `RealTimeCandleEngine` (`64` series LRU, `2000` bars/series, `1000` transition buffer); `Exness _retained_bars=50` | **Transition wipe:** `begin_historical_transition` deletes forming candles (`candle_engine.py:208-215`) | Returns `None` if `isComplete=True` or transition overflow | Series diagnostics (`partialBuckets`) | **Shared** globally (`_active_view_timeframes`) |
| **7. Persistence / Cache** | `market_data/__init__.py:_persist_and_broadcast_candle_update` (`L4453`), `BoundedMarketCache` (`L174`), `db/__init__.py:DatabaseManager` (`L310`) | `asyncio` loop + **1 `aiosqlite` worker thread** | Candle / Footprint / Heatmap dict -> SQLite WAL + memory dict | `BoundedMarketCache` (`64` series / `2000` bars); Footprint flush timer `0.25s`; Heatmap `0.5s` | **CRITICAL:** CoinDCX commits `insert_candle` on **every trade** (`L4471,L4487`); unlocked reads share single `self._conn` with locked writes; `execute_write_with_retry` retries up to `3.0s` | Retry transient locks; logs `live_candle_persist_error` & `database_lock_retry_exhausted` | `backend.jsonl` WAL/lock events | **Shared** single DB |
| **8. Backend Broadcast** | `backend/app/ws/__init__.py:WebSocketConnectionManager.broadcast` (`L63-92`) | Main `asyncio` loop | `(event_type, payload)` -> compact JSON string -> `ws.send_text()` | **NO per-client queue** | **CRITICAL:** Sequential `await wait_for(send_text, timeout=2.0)` inside ingestion coroutines stalls upstream adapters | Removes failed connection after 2s timeout | Disconnect / send error logs | **Global broadcast** to ALL clients |
| **9. IPC / Electron Bridge** | `electron/backend-supervisor.ts:1920-1938`, `electron/main.ts:104-108`, `electron/preload.ts:270-292` | Node Main Process -> Electron IPC -> Chromium | Backend WS JSON -> `ipcRenderer` `'stream:event'` -> listener callbacks | Electron IPC message channel | JSON parse in Node Main + structured clone across IPC per event | Auto-reconnect supervisor WS | `desktop.log` | Per-desktop window |
| **10. Frontend State Update** | `src/App.tsx:472`, `CandlestickChartWorkspace.tsx:1533-1956`, `RightMarketDock.tsx:1057`, `useAppStore.ts:4825-4915` | Chromium Renderer Main Thread | `stream.onEvent` -> `useAppStore` (`tickerSnapshots`, `latestLiveCandle`, `alerts`, `paperOrders/Positions`) | `HistoricalDataManager` (`16` series / `35k` bars); `backendClient.seriesCache` (`32` series) | Duplicate `live_quote_update` handlers (`3x`); synchronous `evaluatePriceAlerts` & `evaluatePaperOrdersAndPositions` on ticks | Defensive validation (`isValidCanonicalCandle`) | `rendererFrameCapController` counters | Per-browser tab |
| **11. Chart Update / Render** | `CandlestickChartController.ts:4491`, `renderIndicators` (`L1975`), `CandlestickChartWorkspace.tsx:981,7379,7454`, `ChartViewportSvgHost.tsx:34` | Chromium Renderer Main Thread + `rAF` | Candle/tick -> `series.update()` (or `setData` for `heikin-ashi`/all indicators) -> Canvas + SVG | LWC internal buffers; `legendMapBySec`; overlay refs | **Triple `O(N)` indicator recompute** (`Controller` + `indicatorStatusRows` + SVG paths); **3x `flushSync()`** per `afterPaint`/pan/zoom frame | `ErrorBoundary`; overlay try/catch | `benchmark/instrumentation.ts` (dev harness only) | Per-browser tab |

---

## 4. Confirmed vs. Suspected Pipeline & Hybrid Readiness Findings

### PIPE-001
- **Finding ID:** `PIPE-001`
- **Severity:** `CRITICAL`
- **File path and function name:** `backend/app/market_data/__init__.py` (`subscribe_live_series`, `L2921-2971`; `_active_view_timeframes`, `L339`), `backend/app/api/__init__.py` (`L687`), `backend/app/ws/__init__.py` (`WebSocketConnectionManager.broadcast`, `L63-92`; `websocket_stream_endpoint`, `L174`), `backend/app/market_data/stream_leases.py` (`StreamLeaseManager`, `L58-291`)
- **Evidence:**
  - `subscribe_live_series` defaults `exclusive_view: bool = True` (`L2928`, also default in `api/__init__.py:687` and `ws/__init__.py:174`). When `exclusive_view=True`, lines `2964-2971` iterate over all other keys in `_active_view_timeframes` and unsubscribe every other active instrument globally.
  - `WebSocketConnectionManager` (`ws/__init__.py:16-92`) maintains a single `self._active_connections: set[WebSocket]` with zero per-client symbol/timeframe subscriptions; `broadcast()` sends every market event (`live_candle_update`, `live_quote_update`, `live_orderbook_update`, `live_trade_update`, `live_footprint_update`, `live_heatmap_update`) to every connected client.
  - `StreamLeaseManager` (`stream_leases.py`) is only wired into `ScannerRuntime` (`backend/app/scanner/runtime.py:195`), not `MarketDataService` or `/ws`.
- **Root cause or suspected cause:** **CONFIRMED.** Global single-user state design in `MarketDataService` and unscoped broadcast fan-out in `WebSocketConnectionManager`.
- **Reproduction steps:**
  1. Connect Client A (or Workspace Pane A) subscribed to `BINANCE:SPOT:BTCUSDT` (`1m`).
  2. Connect Client B (or Workspace Pane B) and call `POST /api/v1/stream/subscribe` (or WS `subscribe`) for `BINANCE:SPOT:ETHUSDT` (`5m`) with default `exclusiveView=true`.
  3. Observe Client A's instrument is unsubscribed upstream while Client A still receives all of Client B's live WS broadcasts.
- **Recommended fix:**
  1. Track per-connection subscriptions (`client_id -> set[(instrument_id, timeframe, channels)]`) inside `WebSocketConnectionManager` and route events strictly to subscribed connections (removing `exclusive_view=True` cross-client side effects on shared server instances).
  2. Wire `StreamLeaseManager` as the sole reference-counter between client/chart leases and upstream exchange adapters (`Binance`, `Exness`, `FYERS` public streams), unsubscribing upstream only when refcount reaches `0`.
  3. Isolate user-scoped private broker streams (`FYERS` / `Exness`) per authenticated `user_id`.
- **Expected measurable improvement:** Eliminates 100% of cross-user/cross-chart stream kills and reduces Oracle VM outbound WebSocket bandwidth/serialization by `(N_clients - N_subscribed) / N_clients` (e.g., 70–95% egress savings under multi-user load).
- **Regression risk:** **MEDIUM** — Multi-chart quad-grid tabs rely on old single-view assumptions if frontend expects backend auto-unsubscribe on tab switch; frontend must explicitly send `unsubscribe` for the replaced slot's previous `(instrumentId, timeframe)` instead of passing `exclusiveView=true`.
- **Verification test:** Multi-client pytest spawning 2 authenticated `/ws` connections subscribed to different symbols/timeframes, asserting zero cross-leakage on `broadcast` and upstream unsubscribe occurs only after both clients disconnect/unsubscribe.

---

### PIPE-002
- **Finding ID:** `PIPE-002`
- **Severity:** `CRITICAL`
- **File path and function name:** `backend/app/db/__init__.py` (`DatabaseManager.__init__`, `L313-333`; `execute_write_with_retry`, `L373-443`; `initialize`, `L464-596`; `get_candles`, `L2617-2712`; `insert_candle`, `insert_candles_batch`), `backend/app/market_data/__init__.py` (`_persist_and_broadcast_candle_update`, `L4453-4523`)
- **Evidence:**
  - `db/__init__.py:475` opens a single shared `self._conn = await aiosqlite.connect(...)`.
  - Write paths wrap SQL + `commit()`/`rollback()` in `async with self._db_lock:` (`L394`).
  - Read paths (`get_candles` at `L2617`, `has_candles_before` at `L2714`, `get_data_gaps` at `L2729`, `get_footprint_candles` at `L3398`, `query_heatmap_snapshots` at `L3788`, `query_candle_trade_counts` at `L4107`) execute directly on `self.connection` **without acquiring `self._db_lock`**.
  - `_persist_and_broadcast_candle_update` (`market_data/__init__.py:4471,4487`) commits SQLite (`insert_candle(..., upsert=True)`) on **every single trade** (both `completed_candle` and forming `updated_candle`).
  - **Production Log Evidence (`%APPDATA%\InsiderviewDesktop\logs\backend.jsonl*`)**:
    - `2,207x [WARNING] live_candle_persist_error`: `"cannot commit transaction - SQL statements in progress"`
    - `245x [ERROR] unexpected_exception`: `GET /api/v1/auth/session: cannot commit transaction - SQL statements in progress`
    - `152x [WARNING] database_transient_lock_retry` (up to `1.687s`) and `17x [ERROR] database_lock_retry_exhausted` (up to `9.109s`).
    - Current `backend.jsonl` (`4,608` lines): `61x database_transient_lock_retry`, `8x database_lock_retry_exhausted`, `4x wal_checkpoint_blocked`, `4x wal_checkpoint_incomplete`, `3x database_corruption_detected`.
  - **Pytest Output**: `test_17_runtime_pragma_values_captured_and_verified` (`backend/tests/test_sqlite_wal_durability.py:560`) FAILED (`assert 30000 == 5000` on `busy_timeout`), showing pragma drift vs. original test contract.
- **Root cause or suspected cause:** **CONFIRMED.** Coroutine interleaving on a single shared `aiosqlite.Connection`: unlocked read coroutines (`SELECT`) leave active statements/implicit cursor state open on `self._conn` while a write coroutine inside `_db_lock` executes `await self._conn.commit()`, causing SQLite to raise `"cannot commit transaction - SQL statements in progress"`, plus excessive per-trade write commits choking the single `aiosqlite` thread.
- **Reproduction steps:**
  1. Stream live trades on `COINDCX` or trigger `_persist_and_broadcast_candle_update` alongside concurrent `GET /api/v1/candles` and `GET /api/v1/auth/session` calls.
  2. Observe `cannot commit transaction - SQL statements in progress` and `database_transient_lock_retry` in `backend.jsonl`.
- **Recommended fix:**
  1. Use **separate read-only `aiosqlite` connection(s) (`mode=ro` / `?mode=ro` or dedicated reader pool)** or acquire `self._db_lock` consistently across all operations on the single connection so `commit()`/`rollback()` never interleaves with active cursors. Under WAL mode, separate reader connections allow true concurrent reads without blocking writes or tripping `"SQL statements in progress"`.
  2. Buffer forming candle DB writes (`dirty_candles` flush every `250-500ms` or immediately on candle rollover `isComplete=True`) instead of committing SQLite on every trade.
  3. On Oracle VM multi-user deployment, isolate user/auth/workspace writes into a separate DB (or PostgreSQL) from market-data OHLC storage.
- **Expected measurable improvement:** Eliminates `"cannot commit transaction - SQL statements in progress"` errors (`2,452` historical errors -> `0`), eliminates `9s+` lock-exhaustion stalls, and cuts SQLite commit IOPS by **>95%** under active trade flow.
- **Regression risk:** **MEDIUM** — Buffered forming-candle persistence risks losing the last `<500ms` of unclosed forming-bar state only on hard `SIGKILL` (graceful shutdown must flush dirty forming candles; closed candles still persist immediately on rollover).
- **Verification test:** Concurrent pytest stressing 200 writes/sec + 50 concurrent `get_candles` + `auth/session` queries for 15s asserting `0` `"SQL statements in progress"` or `database_lock_retry_exhausted` errors.

---

### PIPE-003
- **Finding ID:** `PIPE-003`
- **Severity:** `HIGH`
- **File path and function name:** `backend/app/market_data/binance/dns_fallback.py` (`_resolve_doh`, `L47-89`; `_patched_getaddrinfo`, `L92-145`; `install_binance_dns_fallback`, `L147-153`), `backend/app/server.py` (`L96`)
- **Evidence:**
  - `server.py:96` globally calls `install_binance_dns_fallback()`, monkeypatching `socket.getaddrinfo = _patched_getaddrinfo` process-wide.
  - Inside `_patched_getaddrinfo`, `_resolve_doh(host_str)` (`L47-89`) calls **synchronous** `urllib.request.urlopen(req, timeout=3.0)` twice sequentially (Google DoH + Cloudflare DoH = up to **6.0s blocking**) whenever ISP DNS fails or returns `KNOWN_ISP_BLOCK_IPS` (`49.44.79.236`, etc.).
  - Production logs (`backend.jsonl*`) show `12x binance_doh_bypass`.
- **Root cause or suspected cause:** **CONFIRMED.** Synchronous blocking HTTP I/O inside `socket.getaddrinfo` runs on whichever thread calls `getaddrinfo`—including `asyncio`'s main event-loop thread if any sync resolver or un-threaded lookup triggers it—plus adds unnecessary overhead/patching on an Oracle Cloud VM outside Indian ISP DNS hijacking.
- **Reproduction steps:** Trigger Binance host resolution when ISP DNS hijacks `stream.binance.com` or `socket.gaierror` occurs during active WS streaming; event loop stalls for up to `3.0-6.0s` if resolved synchronously.
- **Recommended fix:** Restrict DoH resolution to background `asyncio.to_thread` pre-warming/async resolver used explicitly by Binance clients instead of global `socket.getaddrinfo` monkeypatching, and gate behind an opt-in/auto-detect config flag disabled on cloud VM deployments.
- **Expected measurable improvement:** Eliminates up to `3–6s` event-loop freezes on DNS fallback events and removes global socket state mutation on Oracle VM.
- **Regression risk:** **LOW** — Keeping explicit Binance connector DNS resolution preserves ISP block bypass on Windows desktop clients.
- **Verification test:** Mock `_ORIGINAL_GETADDRINFO` raising `gaierror` during an async event-loop heartbeat timer and verify loop tick latency stays `< 20ms`.

---

### PIPE-004
- **Finding ID:** `PIPE-004`
- **Severity:** `HIGH`
- **File path and function name:** `backend/app/market_data/candle_engine.py` (`begin_historical_transition`, `L208-215`; `apply_trade`, `L691-712`), `backend/app/market_data/__init__.py` (`subscribe_live_series`, `L3011,3206`), `src/components/chart/CandlestickChartWorkspace.tsx` (`Effect #2`, `L1360-1411`; `Effect #2c`, `L2050,2142-2147`; `Effect #3`, `L2261-2289`), `src/store/useAppStore.ts` (`setActiveTimeframe`, `L2953-2977`; `setCandlesAndGaps`, `L2998-3028`)
- **Evidence:**
  - `subscribe_live_series` calls `begin_historical_transition(inst_id, tf)` (`L3011,3206`), which **deletes** `candles_by_open_ms` & `bucket_meta` (`candle_engine.py:208-215`) and buffers incoming trades in a `1000`-event cap (`max_transition_buffer_size=1000`) while awaiting `get_or_backfill_candles`.
  - On the frontend, `setActiveTimeframe` (`useAppStore.ts:2970`) sets `latestLiveCandle: null` without clearing stale `candles`. If Effect #2 hits a partial Tier-0 window (`L1365`) and renders via `setCandles`, incoming WS ticks update `updateCandle` on the chart while `loadInitialWindow()` is still in flight; when `loadInitialWindow()` resolves (`L1383`), `setCandlesAndGaps` (`L3025`) resets `latestLiveCandle: null` and triggers Effect #3 -> **`controller.setCandles` -> `series.setData(...)`**, overwriting live ticks received during fetch!
  - Meanwhile Effect #2c (`CandlestickChartWorkspace.tsx:2050`) reads stale `candles` (omitted from deps at `L2142-2147`) to bound `/api/v1/footprint` requests for the *previous* timeframe's date range.
- **Root cause or suspected cause:** **CONFIRMED.** Destructive state reset during `begin_historical_transition` combined with unsynchronized frontend cache -> live tick -> REST overwrite ordering.
- **Reproduction steps:**
  1. Stream live trades at high frequency (`BTCUSDT` `1m`) while triggering `subscribe_live_series` or switching timeframes when REST latency exceeds ~1s.
  2. Observe forming candle momentarily freezes/reverts when `loadInitialWindow` resolves (`setCandlesAndGaps` clears `latestLiveCandle` and replaces series via `setData`).
- **Recommended fix:**
  1. Never wipe `candles_by_open_ms` in `begin_historical_transition` before the backfill finishes; merge/reconcile atomically upon completion and route live forming ticks continuously.
  2. Track monotonic `requestSeq` / snapshot `asOfMs` in `HistoricalDataManager.loadInitialWindow` and merge newer in-memory live candles onto resolved historical snapshots instead of letting `setCandlesAndGaps` overwrite newer ticks or wipe `latestLiveCandle`.
  3. Trigger Effect #2c only after the active timeframe's `candles` window has settled (or pass explicit `candleTimeBounds` key in deps).
- **Expected measurable improvement:** Eliminates visible candle price jumps/reverts during timeframe switching and historical pagination, and prevents `1000`-trade transition buffer drops under slow REST responses.
- **Regression risk:** **MEDIUM** — Requires updating overlap-audit invariants (`test_phase3_2_overlap_audit.py`) so snapshot watermark reconciliation remains strictly non-double-counting.
- **Verification test:** Vitest & pytest simulation streaming live ticks before, during, and after an artificially delayed `get_or_backfill_candles` response (500ms) verifying monotonic OHLC/volume continuity with zero reverts.

---

### PIPE-005
- **Finding ID:** `PIPE-005`
- **Severity:** `HIGH`
- **File path and function name:** `src/App.tsx` (`L472-492`), `src/components/chart/CandlestickChartWorkspace.tsx` (`L1843-1899`), `src/components/layout/RightMarketDock.tsx` (`L1057-1067`), `src/store/useAppStore.ts` (`recordLiveCandleUpdate`, `L4825-4856`; `setTickerSnapshot`, `L4857-4915`; `evaluatePaperOrdersAndPositions`, `L3721-4152`; `evaluatePriceAlerts`, `L5903-5986`)
- **Evidence:**
  - `App.tsx:480`, `CandlestickChartWorkspace.tsx:1843`, and `RightMarketDock.tsx:1057` **each register separate `stream.onEvent` subscriptions handling `live_quote_update`** and calling `buildQuoteTickerSnapshot` + `store.setTickerSnapshot(...)` for the exact same incoming message (plus a partial fallback call in `CandlestickChartWorkspace`).
  - Both `recordLiveCandleUpdate` (`L4853-4854`) and `setTickerSnapshot` (`L4912-4913`) synchronously run `evaluatePriceAlerts()` (mutating `alerts` array + scheduling persistence whenever `lastEvaluatedPrice` changes) and `evaluatePaperOrdersAndPositions()` (allocating new `paperPositions`/`paperOrders`/`paperAccount` on every open-position tick change).
- **Root cause or suspected cause:** **CONFIRMED.** Decentralized WS event listeners duplicating store mutations (3x per quote event) paired with synchronous O(orders + alerts) state cloning in the store hot path.
- **Reproduction steps:** Enable Watchlist + Chart + App shell and log `setTickerSnapshot` / `evaluatePaperOrdersAndPositions` calls per incoming `live_quote_update` IPC frame.
- **Recommended fix:** Centralize WS stream event ingestion into a single singleton dispatcher (e.g., `streamDispatcher` batching store updates per animation frame via `setBatchTickerSnapshots`), decouple alert/paper evaluation into throttled (`>=100ms`) or worker-queued evaluators, and eliminate duplicate `live_quote_update` subscribers in `CandlestickChartWorkspace` and `RightMarketDock`.
- **Expected measurable improvement:** Cuts `live_quote_update` store dispatch volume by **~66%** (3 calls -> 1 batched call) and reduces main-thread Zustand churn during multi-symbol watchlist bursts.
- **Regression risk:** **LOW** — Single dispatcher still populates `tickerSnapshots` identically; alert triggers remain bounded within `<100ms` (or immediate when crossing target levels).
- **Verification test:** Extend `src/test/SubscriptionIsolation.test.tsx` to assert `setTickerSnapshot` is invoked once per `live_quote_update` IPC frame and batched on multi-symbol bursts.

---

### PIPE-006
- **Finding ID:** `PIPE-006`
- **Severity:** `HIGH`
- **File path and function name:** `backend/app/market_data/__init__.py` (`92` refs; e.g. `self.spot_ws`, `self.futures_ws`, `refresh_coindcx_catalog`, `L3188-3311`), `backend/app/server.py` (`L140`), `backend/app/market_data/coindcx_ws.py` (`StreamConnectionState`, `AdapterConnectionStatus`), `backend/app/market_data/coindcx_candles.py` (`normalize_timestamp_ms`, `resolve_volume_unit_label`), `backend/app/market_data/trade_processor.py` (`L36,298`), `backend/app/market_data/candle_engine.py` (`L98,152`), `backend/app/db/__init__.py` (`L307,1551-1552,2424`)
- **Evidence:**
  - `git grep` shows **325 references across 30 files** in `backend/app/` to CoinDCX (`backend.jsonl` also logs **`126x coindcx_ws_connection_error`** during live runs).
  - Non-CoinDCX adapters import core primitives directly from CoinDCX modules: `exness/live.py:34` imports `StreamConnectionState` from `coindcx_ws.py`; `binance/ws.py:1052,1203` uses CoinDCX status types; `candle_engine.py`, `trade_processor.py`, `orderbook_engine.py`, `footprint_engine.py`, `exness/normalizer.py:14`, and `market_data/__init__.py:51-57` import `normalize_timestamp_ms` / `resolve_volume_unit_label` from `coindcx_candles.py`.
  - **Binance Spot-only scope violation**: `backend/app/db/__init__.py:1551-1552` seeds `BINANCE:FUTURES:BTCUSDT` / `ETHUSDT`, `market_data/__init__.py:3351` runs `binance_futures_ws` + `binance_futures_depth_ws` + `binance_futures_market_ws`, and frontend `ScannerWorkspace.tsx` / `OptionChainModal.tsx` query `BINANCE:FUTURES:*`.
- **Root cause or suspected cause:** **CONFIRMED.** Historical evolution left CoinDCX as the implicit default/shared utility module and retained Binance Futures even though locked product requirements mandate **CoinDCX removed** and **Binance Spot-only**.
- **Reproduction steps:** Launch backend with `INSIDERVIEW_AUTO_DISCOVER=1`; `server.py:140` calls `refresh_coindcx_catalog`, `backend.jsonl` accumulates `coindcx_ws_connection_error` warnings, and Binance catalog syncs Futures contracts.
- **Recommended fix:**
  1. Extract `StreamConnectionState`, `AdapterConnectionStatus`, `normalize_timestamp_ms`, and `resolve_volume_unit_label` into neutral shared modules (`market_data/types.py`, `market_data/time_utils.py`) and change `NormalizedTradeEvent` / `SeriesCandleState` defaults from `"COINDCX"` to explicit required provider.
  2. Remove CoinDCX adapters, discovery, API branches, and DB seeding cleanly (preserving historical table compatibility only if migration needed, or deactivating legacy rows cleanly).
  3. Gate/remove `BINANCE:FUTURES` adapters, catalog seeding, and UI discovery pills so only `BINANCE:SPOT`, `NSE/FYERS` (F&O Spot + Futures + Options), `EXNESS` (~30 Forex), and `DERIBIT` (high-liquidity Futures & Options) remain active.
- **Expected measurable improvement:** Eliminates **126+ wasted WS error/reconnect loops** logged per session, cuts 2 unnecessary Binance Futures WebSocket connections (saving sockets, memory, and CPU on Oracle VM), and removes ~30 files of dead coupling.
- **Regression risk:** **HIGH** — Many backend/frontend tests (`test_phase3_1_coindcx.py`, `BinanceKlineSync.test.ts`, etc.) explicitly fixture CoinDCX or `BINANCE:FUTURES:BTCUSDT`; tests must be updated/archived alongside removal.
- **Verification test:** `git grep -i coindcx backend/app/ src/` returns zero active adapter/runtime refs; `GET /api/v1/instruments` returns zero CoinDCX and zero `BINANCE:FUTURES` rows.

---

### PIPE-007
- **Finding ID:** `PIPE-007`
- **Severity:** `CRITICAL`
- **File path and function name:** `src/services/backend-client.ts` (`L294-2927`), `src/App.tsx` (`L299,390,472,531,724`), `src/components/startup/StartupSplash.tsx` (`L60-87`), `electron/preload.ts` (`L45-371`), `backend/main.py` (`L25-27,43`), `backend/app/server.py` (`L190`), `electron/backend-supervisor.ts` (`L501-1394`)
- **Evidence:**
  - `git grep "window.insiderview" src/` locates **140+ call sites** across 15 frontend files with no functioning HTTP+WS browser fallback for `/candles`, `/footprint`, `/orderbook`, `/timesales`, `/stream/*`, `/auth/*`, `/workspace/*`, or `/instruments`.
  - `App.tsx:724` (`if (hasAuthBridge && !isPopoutWindow)`) skips `<StartupSplash />` and `<AuthScreen />` completely when `window.insiderview?.auth` is missing in a web browser, leaving the app unauthenticated with an empty workspace.
  - Even where HTTP fallbacks exist (`backend-client.ts:2508-2927` for `fetchScanners`, `fetchAlerts`, `heatmap`, `options`, `scripts`, `ai`), they hardcode `http://127.0.0.1:${port}` (default `64359`) and omit the `Authorization: Bearer` header—failing with HTTP 401 (`13x authentication_failure` in `backend.jsonl`).
  - `backend/main.py:25-27` rejects non-loopback `--host` (`!= "127.0.0.1"`), `server.py` lacks `CORSMiddleware`, and FYERS/Exness credentials rely on Windows Electron DPAPI (`safeStorage` in `backend-supervisor.ts:501-1394`).
- **Root cause or suspected cause:** **CONFIRMED.** Transport layer (`backend-client.ts`) and security/auth model are tightly coupled to Electron IPC + Windows DPAPI + local loopback sidecar.
- **Reproduction steps:** Serve `vite` / `dist/index.html` in Chrome/Edge without Electron -> `App` bypasses auth, `candles.get` throws `"Electron contextBridge is not available"`, `fetchScanners` hits `127.0.0.1:64359` without auth.
- **Recommended fix:** Introduce a clean `TransportAdapter` abstraction in `src/services/transport/` (`ElectronIpcTransport` vs. `HttpWsTransport`) using configurable API/WS base URLs, standard user Bearer/cookie session auth, browser `WebSocket` client with auto-reconnect/resubscribe, server-side KMS/AES-GCM encrypted credential storage for remote broker keys, and opt-in `CORSMiddleware` + reverse-proxy host binding on the backend.
- **Expected measurable improvement:** Unlocks 100% functional parity on **Web Browser/PWA, Laptop, and Mobile** thin clients against a remote Oracle Free VM backend without duplicating chart-engine or store code.
- **Regression risk:** **HIGH** — Touches auth boundaries (`verify_session_token` vs `X-User-Session`), secret storage, and CORS; must preserve strict Electron CSP (`electron/security.ts`) and DPAPI fallback for local-only desktop mode.
- **Verification test:** Playwright/Vitest integration test running the frontend under JS/browser environment (no `window.insiderview`) connected over HTTP+WS to FastAPI test server, verifying login, instrument list, candle fetch, and live WS update.

---

### PIPE-008
- **Finding ID:** `PIPE-008`
- **Severity:** `MEDIUM`
- **File path and function name:** `backend/app/market_data/fyers/live.py` (`_process_binary_message`, `L621`; `_handle_datafeed_response`, `L680-797`; `_emit_scaled_tick`, `_emit_scaled_depth`), `backend/app/market_data/__init__.py` (`_on_fyers_tick`, `L577-762`)
- **Evidence:**
  - Unlike Binance (`1000`-item bounded queue + byte budget + 4096-LRU dedup) and Exness (`500`-item bounded queue + byte budget + 5000-LRU dedup), FYERS decodes HSM packets inline inside `_run_loop` and **directly `await`s** `self._on_fyers_tick` / `self._on_fyers_depth` (`L776-795`) with **no queue, no byte budget reservation, and no exchange trade-ID deduplication**.
  - `_on_fyers_tick` (`market_data/__init__.py:577-586`) constructs synthetic sequence `fyers:{inst_id}:{ts_ms}:{t_seq}`, and `vol_traded_today` delta (`L518-524`) silently drops negative deltas (`cum_vol < prev_cum -> 0`).
  - **Pytest Failures Observed**: `test_market_data_service_fyers_subscribe_tick_and_unsubscribe` (`test_fyers_auth.py:499`) FAILED (`live_quote_update` missing in broadcasts) and `test_fyers_service_unlocks_5level_dom_tape_footprint_and_heatmap` (`test_fyers_orderflow.py:323`) FAILED (`ts_data["count"] == 0` instead of `2`) on current uncommitted workspace state.
- **Root cause or suspected cause:** **CONFIRMED.** Unbuffered direct await couples external HSM socket reads to DB/WS broadcast latency (`ws_manager.broadcast`), while lack of native FYERS trade IDs limits dedup to field-level change detection.
- **Reproduction steps:** Inject slow `/ws` client during active NSE market hours on FYERS HSM socket; `_run_loop` stalls inside `broadcast()` instead of draining incoming TCP frames.
- **Recommended fix:** Add a bounded asyncio queue + `ByteReservationHandle` worker decoupling FYERS HSM socket reads from `_on_fyers_tick`/`_on_fyers_depth` processing, and keep `/ws` broadcast asynchronous via per-client queues.
- **Expected measurable improvement:** Prevents FYERS socket buffer backups during Indian market open bursts and fixes failing FYERS orderflow/quote tests.
- **Regression risk:** **LOW** — Matches architecture already proven in Binance/Exness adapters.
- **Verification test:** Run `pytest backend/tests/test_fyers_auth.py backend/tests/test_fyers_orderflow.py -v` and slow-consumer fault-injection test ensuring FYERS socket read loop stays `< 5ms` per binary packet.

---

### PIPE-009
- **Finding ID:** `PIPE-009`
- **Severity:** `MEDIUM` *(SUSPECTED runtime impact)*
- **File path and function name:** `backend/app/market_data/binance/ws.py` (`_consume_queue_loop`, `L1406-1464`; `_enqueue_message`, `L1240`), `backend/app/market_data/exness/live.py` (`_consume_queue_loop`, `L1528-1584`), `backend/app/market_data/coindcx_ws.py` (`_consume_queue_loop`, `L809-865`)
- **Evidence:**
  - Consumer loops (`max_drain=16`) await downstream DB writes (`_persist_and_broadcast_candle_update`) and sequential `ws_manager.broadcast` inside the queue drain coroutine. Queue sizes are fixed (`500` Exness/CoinDCX, `1000` Binance) and ignore `performance_profiles.py`.
- **Root cause or suspected cause:** **SUSPECTED.** Under burst tick load paired with `1.6s–9.1s` SQLite lock retries (`backend.jsonl`) or `2.0s` WS broadcast stalls, bounded upstream instrument queues can fill within seconds, triggering oldest-frame eviction (`overflow`) and missing ticks. *(Live runtime queue depth telemetry during such an incident has not been captured — `NOT VERIFIED`.)*
- **Reproduction steps:** Replay >=500 msgs/sec into `BinanceWebSocketAdapter` while inducing a 2s SQLite lock/slow `/ws` stall; observe `BinanceOverflowEvent` drops.
- **Recommended fix:** Remove synchronous DB commits and blocking WS sends from `_consume_queue_loop` (defer DB flush + async per-client WS send queues), and add live queue-depth watermark metrics.
- **Expected measurable improvement:** Keeps queue occupancy near `0` even when SQLite checkpoints or a slow client lags.
- **Regression risk:** **LOW** — Uses existing overflow/backpressure test suite (`test_binance_bounded_queues.py`, `test_exness_bounded_queues.py`).
- **Verification test:** Load test injecting 2,000 trades/sec with an injected slow `/ws` client asserting `0` upstream queue drops.
