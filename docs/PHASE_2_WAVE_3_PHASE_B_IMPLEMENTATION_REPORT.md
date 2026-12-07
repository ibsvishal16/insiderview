# INSIDERVIEW DESKTOP — PHASE 2 / WAVE 3 / PHASE B
## Unified Subscription Manager — Implementation Report

**Milestone:** Phase 2 / Wave 3 / Phase B (Unified Subscription Manager)  
**Workspace:** `E:\Insiderview-Desktop`  
**Status:** Implementation Complete — Packaged EXE Verified  
**Baseline:** `46% — FROZEN`

---

## 1. Architecture Summary

Phase B replaced fragmented view-driven subscription state with a single shared `StreamLeaseManager` governing backend `MarketDataService`, FastAPI HTTP routes, WebSocket client sessions, Scanner runtime, Electron IPC, and React consumer lifecycles. Every live stream consumer now registers an explicit `ownerId` and acquires two ref-counted lease tiers where applicable (`TRANSPORT` for shared socket/book/tape resources and timeframe-scoped `BARS` for chart candle streams).

---

## 2. Modified & Added Source Files

### Backend Changes
1. [`backend/app/market_data/stream_leases.py`](file:///E:/Insiderview-Desktop/backend/app/market_data/stream_leases.py)
   - Extended `build_stream_key(provider, product_type, symbol, channel, timeframe=None)` with optional case-sensitive timeframe key suffixes (`1m` vs `1M`) while preserving 4-part scanner keys when `timeframe=None`.
   - Enriched `StreamLeaseRecord` with `lease_id`, `instrument_id`, `timeframe`, `stream_type`, `upstream_state`, `reconnection_state`, `failure_reason`, `owner_metadata`, and `to_diagnostic_dict()`.
   - Consolidated `_release_locked` under single `self._lock` inside `release`, `release_all`, `release_owner_scope`, and `release_matching_owners` so concurrent acquire/release bursts never race or underflow.
   - Added failure ring telemetry (`_recent_failures`), rollback cleanup on failed `0 -> 1` acquire, latency tracking (`_acquire_calls`, `_release_calls`, average ms), `update_upstream_state`, `clear_all`, `get_active_leases`, and `get_owner_leases`.
   - Exported backward-compatible aliases `StreamLease = StreamLeaseRecord` and `LeaseResult = LeaseAcquireResult`.

2. [`backend/app/scanner/stream_leases.py`](file:///E:/Insiderview-Desktop/backend/app/scanner/stream_leases.py)
   - Fixed broken `ImportError` by importing and exporting `StreamLeaseManager`, `StreamLeaseRecord`, `LeaseAcquireResult`, `LeaseReleaseResult`, `StreamLease`, and `LeaseResult`.

3. [`backend/app/market_data/binance/ws.py`](file:///E:/Insiderview-Desktop/backend/app/market_data/binance/ws.py)
   - Replaced scalar `BinanceSubscription.kline_stream` with `kline_streams: dict[str, str]` (keeping `@property def kline_stream(self) -> str` for legacy readers).
   - Updated `BinanceWebSocketAdapter.subscribe(instrument_id, symbol, timeframe="1m", *, include_kline=True)` to add timeframe kline streams without unsubscribing peer timeframes and added `_active_inflight_streams()` dedup protection.
   - Updated `BinanceWebSocketAdapter.unsubscribe(instrument_id, timeframe=None)` so passing `timeframe` unsubscribes only that `@kline_<tf>` stream while keeping `@depth@100ms`, `@trade`, and sibling timeframes active; passing `timeframe=None` tears down the entire instrument.
   - Updated `_streams_for_sub(sub)` so reconnect replays all active timeframes alongside depth and trade channels.

4. [`backend/app/market_data/__init__.py`](file:///E:/Insiderview-Desktop/backend/app/market_data/__init__.py)
   - Wired shared `lease_manager: StreamLeaseManager` into `MarketDataService.__init__`.
   - Refactored `subscribe_live_series` and `unsubscribe_live_series` to acquire/release ref-counted `TRANSPORT` and `BARS` leases with owner-scoped `exclusive_view` cleanup (`release_owner_scope`), non-destructive transition guard when `bar_was_active` is already live, and `_UpstreamSubscriptionRejected` handling on Exness/FYERS auth gates.
   - Added `_resolve_canonical_instrument_id(identifier)` so alias identifiers (e.g. `BINANCE:SPOT:BTCUSDT` -> `BINANCE:SPOT:BTCUSD`) resolve identically on both subscribe and unsubscribe/release paths.
   - Added `ensure_auxiliary_stream_lease`, `release_owner_leases`, `get_stream_leases`, `get_active_timeframes_for_instrument`, `_sync_view_timeframes_from_leases`, and `_teardown_instrument_transport`.
   - Updated `_on_ws_state_change`, `_on_binance_ws_reconnected`, and `stop_live_streams` to synchronize lease states, recover all active timeframes cleanly, and clear leases on shutdown.

5. [`backend/app/ws/__init__.py`](file:///E:/Insiderview-Desktop/backend/app/ws/__init__.py), [`backend/app/api/__init__.py`](file:///E:/Insiderview-Desktop/backend/app/api/__init__.py), [`backend/app/server.py`](file:///E:/Insiderview-Desktop/backend/app/server.py)
   - Shared single `lease_manager` across `MarketDataService`, `WebSocketConnectionManager`, and `ScannerRuntimeManager` in `server.py`.
   - Added per-connection WS session ID (`ws_client:...`), owner tracking on WS `subscribe` / `unsubscribe` / `release_owner`, and automatic lease cleanup via `disconnect_and_cleanup` on WS disconnect/error.
   - Added `GET /api/v1/stream/leases` inspection endpoint and `POST /api/v1/stream/release-owner` endpoint, and propagated `ownerId`, `streamType`, and `reason` across `/api/v1/stream/subscribe` and `/api/v1/stream/unsubscribe`.

### Electron & Frontend Changes
6. [`src/types/market.ts`](file:///E:/Insiderview-Desktop/src/types/market.ts), [`electron/preload.ts`](file:///E:/Insiderview-Desktop/electron/preload.ts), [`electron/ipc-handlers.ts`](file:///E:/Insiderview-Desktop/electron/ipc-handlers.ts), [`electron/backend-supervisor.ts`](file:///E:/Insiderview-Desktop/electron/backend-supervisor.ts), [`electron/main.ts`](file:///E:/Insiderview-Desktop/electron/main.ts), [`src/services/backend-client.ts`](file:///E:/Insiderview-Desktop/src/services/backend-client.ts)
   - Exposed `ownerId`, `streamType`, `reason`, `releaseOwner`, and `getLeases` across bridge/IPC/supervisor/client with strict IPC regex sanitization.
   - Added `rendererLeaseOwners` tracking in `BackendSupervisor` and `releaseAllRendererLeases()` cleanup on `render-process-gone`.

7. Consumer Lifecycle Components
   - [`src/components/chart/CandlestickChartWorkspace.tsx`](file:///E:/Insiderview-Desktop/src/components/chart/CandlestickChartWorkspace.tsx): acquires `chart-primary:${activeTabId}` and releases `(instrument, timeframe)` cleanly on effect cleanup.
   - [`src/components/chart/SecondaryChartSlot.tsx`](file:///E:/Insiderview-Desktop/src/components/chart/SecondaryChartSlot.tsx): acquires `chart-slot:${tab.id}` with `exclusiveView: false` and unsubscribes cleanly on unmount/tab switch.
   - [`src/components/layout/OrderBookPanel.tsx`](file:///E:/Insiderview-Desktop/src/components/layout/OrderBookPanel.tsx): acquires/releases `panel:orderbook` (`DEPTH`).
   - [`src/components/layout/TimeSalesPanel.tsx`](file:///E:/Insiderview-Desktop/src/components/layout/TimeSalesPanel.tsx): acquires/releases `panel:timesales` (`TRADES`).
   - [`src/components/chart/HeatmapCanvasOverlay.tsx`](file:///E:/Insiderview-Desktop/src/components/chart/HeatmapCanvasOverlay.tsx): acquires/releases `overlay:heatmap` (`HEATMAP`).
   - [`src/store/useAppStore.ts`](file:///E:/Insiderview-Desktop/src/store/useAppStore.ts): triggers `releaseOwnerLeases` for both `chart-primary:${tabId}` and `chart-slot:${tabId}` in `closeChartTab`.
