# INSIDERVIEW DESKTOP — PHASE 2 / WAVE 3 / PHASE B
## Unified Subscription Manager — Pre-Implementation Architecture Audit

**Stage:** Stage 1 (Strict Read-Only Audit — Complete Prior to Source Modifications)  
**Workspace:** `E:\Insiderview-Desktop`  
**Previous Milestone:** Phase A + Retention Remediation Accepted  
**Overall Project Baseline:** `46% — FROZEN`

---

## 1. Executive Summary

Phase A stabilized startup determinism, IPC/renderer bounds, Deribit Options scope, and historical candle retention safety. However, the live subscription ownership layer remains fragmented across views, WebSocket adapters, HTTP/WS endpoints, and Electron IPC. `StreamLeaseManager` is wired exclusively into `ScannerRuntimeManager` and does not govern chart workspaces, secondary chart slots, OrderBook, Time & Sales, or Heatmap consumers. As a result, multiple consumers share upstream streams without reference counting, `exclusive_view=True` destructively tears down sibling streams, Binance Spot overwrites its single `kline_stream` across timeframes, and WebSocket disconnects leave upstream subscriptions orphaned.

---

## 2. Current Subscription Ownership Architecture (Observed State)

```
Frontend Components (CandlestickChartWorkspace, SecondaryChartSlot, OrderBookPanel, TimeSalesPanel, HeatmapCanvasOverlay)
   ├── No consumer / ownerId passed in subscribeStream() / unsubscribeStream()
   ├── SecondaryChartSlot unmounts without calling unsubscribeStream()
   ├── closeChartTab() does not notify lease manager
   └── OrderBookPanel / TimeSalesPanel / Heatmap trigger REST endpoints (/orderbook, /timesales, /heatmap)
         │
         ▼
Electron Preload / IPC / BackendSupervisor
   ├── preload.ts -> ipc-handlers.ts ('stream:subscribe', 'stream:unsubscribe') -> no ownerId field
   └── backend-supervisor.ts (/api/v1/stream/subscribe, /api/v1/stream/unsubscribe) -> no WS/renderer disconnect release
         │
         ▼
FastAPI API & WebSocket Layer
   ├── api/__init__.py: POST /stream/subscribe & POST /stream/unsubscribe (no consumer identity; exclusiveView default True)
   ├── ws/__init__.py: msg_type == "subscribe" / "unsubscribe" -> calls MarketDataService directly;
   │   ws_manager.disconnect(websocket) does NOT release any leases
   └── server.py: lease_manager = StreamLeaseManager() passed ONLY to scanner_manager, NOT market_service or ws_manager
         │
         ▼
MarketDataService & Provider Adapters
   ├── _active_view_timeframes: dict[str, set[str]] (no owner tracking, no ref counts, cleared globally on exclusive_view=True)
   ├── BinanceWebSocketAdapter._subscriptions: dict[str, BinanceSubscription] (single scalar kline_stream per instrument_id!)
   ├── DeribitFuturesWebSocketAdapter._subscriptions: dict[str, dict] (tracks one timeframe dict per instrument_id)
   ├── ExnessProvider._active_subscriptions: dict[str, set[str]] (no consumer ref-count)
   └── FyersProvider._subscribed_symbols: set[str] (no consumer ref-count across multiple views)
```

---

## 3. Exact Verified Defects & Gaps

### Defect B-01 [HIGH]: Broken Scanner Lease Re-Export Module
- **Location:** [`backend/app/scanner/stream_leases.py:1-13`](file:///E:/Insiderview-Desktop/backend/app/scanner/stream_leases.py#L1-L13)
- **Observed Code:** Imports `LeaseResult` and `StreamLease` from `app.market_data.stream_leases`, whereas [`backend/app/market_data/stream_leases.py`](file:///E:/Insiderview-Desktop/backend/app/market_data/stream_leases.py#L23-L58) exports `StreamLeaseRecord`, `LeaseAcquireResult`, `LeaseReleaseResult`, and `StreamLeaseManager`. Importing `app.scanner.stream_leases` raises `ImportError`.

### Defect B-02 [HIGH]: `MarketDataService` Bypasses `StreamLeaseManager`
- **Locations:**
  - [`backend/app/server.py:108-120`](file:///E:/Insiderview-Desktop/backend/app/server.py#L108-L120) — `lease_manager = StreamLeaseManager()` is instantiated and handed only to `ScannerRuntimeManager`, never to `MarketDataService` or `WebSocketConnectionManager`.
  - [`backend/app/market_data/__init__.py:2937-3381`](file:///E:/Insiderview-Desktop/backend/app/market_data/__init__.py#L2937-L3381) — `subscribe_live_series` and `unsubscribe_live_series` mutate a plain `self._active_view_timeframes: dict[str, set[str]]` set with zero consumer IDs or ref-counts.
- **Impact:** Calling `unsubscribe_live_series(identifier, timeframe)` when another chart slot, OrderBook, Time & Sales, Heatmap, or Scanner still needs the instrument immediately cancels `_orderbook_broadcast_tasks` / `_orderbook_resync_tasks`, removes the L2 book (`orderbook_engine.remove_book(inst_id)`), clears Time & Sales (`timesales_store.clear_instrument(inst_id)`), and sends upstream `UNSUBSCRIBE`.

### Defect B-03 [HIGH]: Destructive `exclusive_view=True` Behaviour & Transition Reset
- **Locations:**
  - [`backend/app/market_data/__init__.py:2999-3006`](file:///E:/Insiderview-Desktop/backend/app/market_data/__init__.py#L2999-L3006), [`3009-3011`](file:///E:/Insiderview-Desktop/backend/app/market_data/__init__.py#L3009-L3011), [`3050-3052`](file:///E:/Insiderview-Desktop/backend/app/market_data/__init__.py#L3050-L3052), [`3167-3169`](file:///E:/Insiderview-Desktop/backend/app/market_data/__init__.py#L3167-L3169), [`3232-3234`](file:///E:/Insiderview-Desktop/backend/app/market_data/__init__.py#L3232-L3234)
  - [`backend/app/market_data/candle_engine.py:179-209`](file:///E:/Insiderview-Desktop/backend/app/market_data/candle_engine.py#L179-L209)
- **Impact:**
  1. When `exclusive_view=True` (default in API, WS, IPC, and primary single-chart view), `subscribe_live_series` unsubscribes all other instruments globally even if background components (`SecondaryChartSlot`, scanner, orderflow panels) hold them.
  2. `tf_set.clear() if exclusive_view else None` destroys peer timeframes on the same instrument.
  3. On `BINANCE:SPOT` (`L3058`) and `DERIBIT:FUTURES` (`L3240`), `self.candle_engine.begin_historical_transition(...)` unconditionally clears `state.candles_by_open_ms` and `state.bucket_meta`, wiping live forming bars for an active consumer whenever a second consumer joins the same `(instrument_id, timeframe)`.

### Defect B-04 [HIGH]: Binance Multi-Timeframe Collision (`kline_stream` Overwrite)
- **Locations:** [`backend/app/market_data/binance/ws.py:544-553`](file:///E:/Insiderview-Desktop/backend/app/market_data/binance/ws.py#L544-L553), [`880-957`](file:///E:/Insiderview-Desktop/backend/app/market_data/binance/ws.py#L880-L957), [`1095-1102`](file:///E:/Insiderview-Desktop/backend/app/market_data/binance/ws.py#L1095-L1102)
- **Observed Code:**
  - `BinanceSubscription` holds a single `kline_stream: str` scalar.
  - `self._subscriptions` is keyed solely by `instrument_id`.
  - Calling `subscribe(inst_id, symbol, timeframe="5m")` after `"1m"` overwrites `self._subscriptions[instrument_id]` and executes `await self._send_unsubscribe([prev_sub.kline_stream])` (`L931-932`), actively killing the `"1m"` kline stream.
  - `unsubscribe(inst_id)` (`L941-956`) has no `timeframe` parameter and tears down depth, trade, and kline streams plus queues all at once.
  - Reconnect replay (`L1096-1101`) only restores the last overwritten `kline_stream`.

### Defect B-05 [MEDIUM]: Orphaned Leases on WebSocket Disconnect & Unchecked Concurrency Window
- **Locations:**
  - [`backend/app/ws/__init__.py:423-444`](file:///E:/Insiderview-Desktop/backend/app/ws/__init__.py#L423-L444), [`639-712`](file:///E:/Insiderview-Desktop/backend/app/ws/__init__.py#L639-L712)
  - [`backend/app/market_data/stream_leases.py:163-220`](file:///E:/Insiderview-Desktop/backend/app/market_data/stream_leases.py#L163-L220)
- **Impact:** `ws_manager.disconnect(websocket)` performs zero lease release for the disconnected WebSocket client. Additionally, `StreamLeaseManager` lacks structured metadata (`timeframe`, `stream_type`, `acquire_reason`, `lease_id`), lacks upstream state / failure diagnostics integration, and `release_all` releases the lock between collecting keys and iterating `release()`.

### Defect B-06 [MEDIUM]: OrderBook / Time & Sales / Heatmap Ad-Hoc Bypass
- **Locations:** [`backend/app/market_data/__init__.py:5800-5821`](file:///E:/Insiderview-Desktop/backend/app/market_data/__init__.py#L5800-L5821)
- **Impact:** `get_orderbook_data` checks `if inst_id not in adapter._subscriptions` and calls `adapter.subscribe(...)` directly without acquiring a lease; Time & Sales and Heatmap rely on incidental chart subscriptions or empty-buffer REST fallbacks, and panel unmount does not release any panel lease.

### Defect B-07 [MEDIUM]: Missing Frontend Consumer Lifecycle Propagation
- **Locations:**
  - [`src/components/chart/CandlestickChartWorkspace.tsx:1371-1403`](file:///E:/Insiderview-Desktop/src/components/chart/CandlestickChartWorkspace.tsx#L1371-L1403)
  - [`src/components/chart/SecondaryChartSlot.tsx:122-163`](file:///E:/Insiderview-Desktop/src/components/chart/SecondaryChartSlot.tsx#L122-L163)
  - [`src/store/useAppStore.ts:5653-5715`](file:///E:/Insiderview-Desktop/src/store/useAppStore.ts#L5653-L5715)
  - [`src/components/layout/OrderBookPanel.tsx:152-181`](file:///E:/Insiderview-Desktop/src/components/layout/OrderBookPanel.tsx#L152-L181), [`TimeSalesPanel.tsx:104-144`](file:///E:/Insiderview-Desktop/src/components/layout/TimeSalesPanel.tsx#L104-L144), [`HeatmapCanvasOverlay.tsx:346-430`](file:///E:/Insiderview-Desktop/src/components/chart/HeatmapCanvasOverlay.tsx#L346-L430)
  - [`electron/preload.ts`](file:///E:/Insiderview-Desktop/electron/preload.ts#L258-L268), [`electron/ipc-handlers.ts:305-349`](file:///E:/Insiderview-Desktop/electron/ipc-handlers.ts#L305-L349), [`electron/backend-supervisor.ts:1664-1683`](file:///E:/Insiderview-Desktop/electron/backend-supervisor.ts#L1664-L1683)
- **Impact:** No consumer `ownerId` flows across renderer -> preload -> IPC -> supervisor -> backend. `SecondaryChartSlot` never unsubscribes on unmount/tab switch/close; primary chart releases nothing explicitly for old `(instrument, timeframe)` owned by that workspace slot on switch; orderflow panels do not acquire/release explicit leases.

---

## 4. Provider Capabilities & Rate-Limit Boundaries

| Provider | Stream Model | Multi-TF Upstream Behaviour | Auth / Scope Constraint |
|---|---|---|---|
| **BINANCE (`SPOT`)** | `@depth@100ms`, `@trade`, `@kline_<tf>` | Must support distinct `@kline_<tf>` streams sharing `@trade` + `@depth@100ms` per `instrument_id` (`<= 1024` streams/conn via `SubscriptionScheduler`) | Spot only (`23` instruments). Binance Futures/Options remain disabled |
| **FYERS** | Single HSM ticker subscription per normalized symbol; local candle aggregation | Multiple UI timeframes can share one symbol subscription via lease ref-counting | Equities (`50`), `NIFTY 50` (`1`), Futures (`153`), Options (`22,843`); token/auth failures remain explicit |
| **EXNESS (`EXNESS_API`)** | `ticks` subscription per instrument + `_active_subscriptions[key]: set[str]` | Supports timeframe set locally, should ref-count per `(instrument, timeframe)` and instrument | Forex (`32` instruments unchanged); credentials/endpoint required |
| **DERIBIT (`FUTURES`)** | `trades.<sym>.100ms`, `book.<sym>.none.20.100ms` + local candle engine | Shared symbol channel; local timeframe leases must coexist safely | `2` perpetuals (`BTC-PERPETUAL`, `ETH-PERPETUAL`); Options (`23`) remain snapshot/catalog-matched without changing scope |

---

## 5. Minimal Architectural Design Plan (Stages 2–4)

### Stage 2: Backend Centralized `StreamLeaseManager` & Endpoints
1. **Enhance `backend/app/market_data/stream_leases.py`:**
   - Support structured lease key `(provider, product_type, symbol_or_instrument, channel, timeframe)` (canonical normalized channel + optional `timeframe` & `stream_type`).
   - Track per-owner leases with `lease_id`, `owner_id`, `instrument_id`, `symbol`, `provider`, `product_type`, `channel`, `timeframe`, `stream_type`, `reason`, `acquired_at_ms`, `generation`, plus upstream/reconnect state metadata hooks.
   - Provide atomic asyncio-locked `acquire(...)`, `release(...)`, `release_owner_prefix(...)`, `release_all(owner_id)`, `get_active_leases(...)`, `get_owner_leases(owner_id)`, and `get_metrics()`.
   - Make `acquire` and `release` idempotent per owner; only signal `upstream_subscribe_needed` when ref-count transitions `0 -> 1` and `upstream_unsubscribe_needed` when `1 -> 0` (with safe rollback/state tracking on failed subscribe).
2. **Fix `backend/app/scanner/stream_leases.py`:** Export valid symbols (`StreamLeaseManager`, `StreamLeaseRecord`, `LeaseAcquireResult`, `LeaseReleaseResult`, plus backward-compatible aliases `StreamLease = StreamLeaseRecord`, `LeaseResult = LeaseAcquireResult`).
3. **Wire Shared Instance (`server.py`, `MarketDataService`, `ws/__init__.py`, `api/__init__.py`):**
   - Pass the single `lease_manager` from `server.py` into `MarketDataService`, `WebSocketConnectionManager`, and `ScannerRuntimeManager`; expose it on `app.state.lease_manager`.
   - In `MarketDataService.subscribe_live_series` and `unsubscribe_live_series`, accept `owner_id` (defaulting safely for backward compatibility), `exclusive_view`, `stream_type`, `reason`:
     - If `exclusive_view=True` for an explicit `owner_id`, release *only that owner's* prior view leases (`owner:{id}`), **never** destroying leases held by sibling charts, SecondaryChartSlots, panels, or scanners.
     - Only call `begin_historical_transition` / seed forming bars destructively when transitioning an uninitialized or disconnected `(instrument_id, timeframe)` series (skip wipe when another active lease already feeds that `(instrument_id, timeframe)` live in `candle_engine`).
     - Acquire/release instrument-level shared `DEPTH`/`TRADES` transport leases alongside timeframe `KLINE`/`BARS` leases so releasing one chart's timeframe keeps peer timeframes and OrderBook/TimeSales/Heatmap intact until the final consumer releases `0`.
   - Add WS client session ID tracking (`ws_client:<uuid>`) in `ws/__init__.py`: attach incoming WS `subscribe` / `unsubscribe` messages to that connection's session owner (unless explicit sub-owner scoped cleanly under it) and `release_all` + upstream cleanup automatically on `WebSocketDisconnect` / exception / `close_all`.
   - Add HTTP endpoints `GET /api/v1/stream/leases` (inspection/diagnostics of active leases, owners, ref-counts, upstream states) and `POST /api/v1/stream/release-owner` (bulk owner cleanup on tab close / renderer reset) while preserving `/api/v1/stream/status`, `/api/v1/stream/subscribe`, `/api/v1/stream/unsubscribe`.

### Stage 3: Binance Multi-Timeframe Support (`BinanceWebSocketAdapter`)
1. Replace scalar `BinanceSubscription.kline_stream: str` with `kline_streams: dict[str, str]` (mapping canonical `timeframe` -> `f"{stream_sym}@kline_{tf_code}"`, retaining `kline_stream` property returning the latest stream for backward compatibility with existing tests/callers).
2. `subscribe(instrument_id, symbol, timeframe="1m")`:
   - Merge the requested `timeframe` into the existing `BinanceSubscription.kline_streams` instead of overwriting/unsubscribing peer timeframes.
   - Only send `SUBSCRIBE` for streams not already in `_confirmed_streams`.
3. `unsubscribe(instrument_id, timeframe: str | None = None)`:
   - When `timeframe` is provided, remove only that timeframe's kline stream (if active) and send `UNSUBSCRIBE` for that single kline stream while keeping `@depth@100ms`, `@trade`, and sibling kline timeframes intact.
   - When `timeframe is None` (or after the last kline timeframe when `release_transport=True`), pop the full instrument entry, drain its queue cleanly, and unsubscribe depth + trade + remaining kline streams.
4. On reconnect, `_streams_for_sub(sub)` emits depth, trade, AND all active `kline_streams.values()`, preserving every open timeframe across reconnects.

### Stage 4: Frontend Consumer Lifecycle Integration
1. Add optional `ownerId`, `reason`, `streamType`, and `releasePreviousForOwner` parameters to `preload.ts`, `ipc-handlers.ts` (sanitized allowlisted consumer ID regex), `backend-supervisor.ts`, and `backendClient` (`subscribeStream`, `unsubscribeStream`, `releaseOwnerLeases`, `getStreamLeases`).
2. Assign deterministic consumer IDs:
   - `CandlestickChartWorkspace`: `chart-primary:${activeTabId}` (switching symbol/TF atomically releases prior lease for that owner or replaces within `ownerId`, and switches tabs cleanly).
   - `SecondaryChartSlot`: `chart-slot:${tab.id}` (non-exclusive acquire on mount, explicit release on unmount / tab-slot switch with cleanup safety guard).
   - `OrderBookPanel`: `panel:orderbook` (acquires `DEPTH` stream lease when enabled & live supported; releases when disabled or instrument changes).
   - `TimeSalesPanel`: `panel:timesales` (acquires `TRADES` stream lease when enabled & live supported; releases when disabled or instrument changes).
   - `HeatmapCanvasOverlay`: `overlay:heatmap` (acquires `DEPTH`/`HEATMAP` lease when active; releases on disable/unmount).
   - `useAppStore.closeChartTab`: proactively triggers owner lease cleanup for the closed tab (`chart-primary:${tabId}`, `chart-slot:${tabId}`).
   - `electron/main.ts` / `backend-supervisor.ts`: ensures `render-process-gone` / window shutdown triggers `stop_live_streams` / owner cleanup cleanly.

---

## 6. Regression Risks & Verification Focus

1. **Existing Test Contracts:** `test_phase6_2_scanner_runtime.py`, `test_binance_market_data.py`, `test_binance_bounded_queues.py`, `test_websocket_subscription_pacing.py`, `SubscriptionIsolation.test.tsx`, `MultiChartLayouts.test.tsx`, and `React001UpdateDepthRemediation.test.tsx` test exact constructor defaults, mocked IPC shapes, and zero React re-render cascades. New parameters must keep backward-compatible defaults (`owner_id=None`, `timeframe=None` optional in `BinanceWebSocketAdapter.unsubscribe`).
2. **React Update Loop Protection (`REACT-001`):** Frontend lease effects must NOT subscribe to unstable inline objects or call Zustand `set` unconditionally inside effects.
3. **Production Data Safety:** No schema migrations, no retention modifications, no instrument catalog changes, and packaged verification MUST use an isolated `%TEMP%` sandbox DB clone.
