# INSIDERVIEW DESKTOP — PHASE 2, WAVE 3: SUBSCRIPTION & SYNC LIFECYCLE AUDIT

**Milestone:** Phase 2 — Wave 3 (Objectives B & E — Stage 1 Read-Only Audit)  
**Target Workspace:** `E:\Insiderview-Desktop`  
**Overall Project Baseline:** **46% — FROZEN**

---

## 1. Objective B (Priority) — Central Subscription Manager Audit

### 1.1 Existing Components vs Runtime Disconnect
1. **`StreamLeaseManager` (`backend/app/market_data/stream_leases.py:58-291`):**
   - Already provides `PROVIDER:PRODUCT_TYPE:SYMBOL:CHANNEL` stream keys (`build_stream_key`), `asyncio.Lock`-guarded `acquire`/`release`/`release_all`, per-owner idempotent `owners: set[str]`, `0 -> 1` subscribe / `1 -> 0` unsubscribe refcounting, and `advance_generation()` isolation.
   - **Critical Runtime Disconnect (`HIGH`):** `server.py:108,111,204` attaches `StreamLeaseManager` **only** to `ScannerRuntimeManager`, while `MarketDataService` never receives or uses `lease_manager`. Even `ScannerRuntimeManager` (`backend/app/scanner/runtime.py:195-201,270`) invokes `acquire()` and `release_all()` **without** `subscribe_coro` or `unsubscribe_coro_factory`—making leases non-functional for actual upstream WS lifecycle control. Also `backend/app/scanner/stream_leases.py:3-7` is broken (`ImportError` on missing `LeaseResult`/`StreamLease`).
2. **`SubscriptionScheduler` (`backend/app/market_data/subscription_scheduler.py:175-573`):**
   - Outbound adapter WS frame rate-limiter/pacer wired inside `BinanceWebSocketAdapter` (`binance/ws.py:681-693`) and `ExnessLiveMarketData` (`exness/live.py:391-401,514-593`).
   - `FyersLiveFeed` (`fyers/live.py:660`) and `DeribitFuturesWebSocketAdapter` (`deribit/ws.py:115,263`) bypass it cleanly with direct `ws.send`.
3. **`MarketDataService` Uncounted View Map (`backend/app/market_data/__init__.py:284,2894-3338`):**
   - Uses `self._active_view_timeframes: dict[str, set[str]]` plus provider-specific maps (`_fyers_subscriptions`, `binance_spot_ws._subscriptions`, `exness._active_subscriptions`, `deribit._subscriptions`). Zero consumer owner IDs, zero refcounting.
4. **Frontend Zero-Unsubscribe Architecture (`HIGH`):**
   - `backendClient.unsubscribeStream` (`src/services/backend-client.ts:1046-1054`) has **zero callers across `src/`**.
   - `CandlestickChartWorkspace.tsx:1448-1451`, `SecondaryChartSlot.tsx:153-161`, and `useAppStore.ts:5653-5709` (`closeChartTab`) never unsubscribe cleanly.
   - Furthermore, `CandlestickChartWorkspace.tsx:1452-1460` omits `multiChartLayout` from Effect #2's dependency array (`exclusiveView: !isMultiChartActive` becomes stale across `1x <-> 2h/4x` transitions).

### 1.2 Multi-Consumer Conflicts, Overwrites & Leaks
1. **Same Instrument, Different Timeframe (`2x`/`4x`) on Binance (`HIGH`):** `BinanceWebSocketAdapter._subscriptions[inst_id]` stores only a single `kline_stream` (`binance/ws.py:632,906-939`). Opening `BTCUSD 15m` in Slot 1 and `BTCUSD 1h` in Slot 2 causes Slot 2 to **unsubscribe `btcusdt@kline_15m`** (`binance/ws.py:931-932`).
2. **Same Instrument, Same Timeframe (`2x`/`4x`) Live Series Wipe (`HIGH`):** Subscribing a second chart cell to an active `(inst_id, tf)` on Binance/Deribit invokes `candle_engine.begin_historical_transition(...)` (`__init__.py:3015,3197`), which **clears `state.candles_by_open_ms` and `state.bucket_meta`** (`candle_engine.py:202-203`) of the already-streaming live series!
3. **Cross-Consumer Premature Unsubscribe (`HIGH`):** `get_orderbook_data` (`__init__.py:5698-5718`) subscribes directly without registering in `_active_view_timeframes`; `exclusiveView=True` (`1x` or popout chart) unsubscribes all other instruments (`__init__.py:2956-2963`), tearing down `OptionChainModal` or `OrderBookPanel` feeds; calling `unsubscribe_live_series` removes `orderbook_engine` & `timesales_store` without checking OrderBook/Heatmap/Scanner consumers (`__init__.py:3293-3332`).
4. **Leaked Old Timeframes on TF Switch (`HIGH`):** Switching TFs clears `_active_view_timeframes[inst_id]` (`__init__.py:2967`), **but** `Exness._active_subscriptions` only calls `.add(tf)` (`exness/live.py:961-962`), `_fyers_forming_bars` retains `(inst_id, old_tf)`, and `candle_engine._series` retains `(inst_id, old_tf)`—and neither `_on_exness_candle` (`__init__.py:784-836`), `_on_fyers_tick` (`614-616`), nor `_persist_and_broadcast_candle_update` (`4187-4260`) filters against `_active_view_timeframes`, continuing background SQLite writes & WS broadcasts for abandoned timeframes.
5. **Exness Limits Fallback Deadlock (`MEDIUM`):** `ExnessLiveMarketData.ensure_effective_limits` (`exness/live.py:571-605`) sets `_subscription_state = "PENDING_LIMITS"` on limits failure fallback while claiming safe defaults applied (`600`), then `subscribe()` immediately fails with `LIMITS_UNAVAILABLE` (`971-985`).
6. **Backend `/ws` Disconnect Leak (`HIGH`):** When a WS client disconnects (`backend/app/ws/__init__.py:702-712`), zero client-held subscriptions/leases are released.

### 1.3 Lifecycle State Model Mapping

| Proposed State | `StreamLeaseManager` (`stream_leases.py:34`) | `BinanceWebSocketAdapter` (`binance/ws.py:644`) | `ExnessLiveMarketData` (`exness/live.py:312,325`) | `FyersLiveFeed` (`fyers/live.py:236`) | `DeribitFuturesWS` (`deribit/ws.py:39`) | Gap |
|---|---|---|---|---|---|---|
| `CREATED` | *(None — starts `INACTIVE`)* | `DISCONNECTED` | `DISCONNECTED` | `DISCONNECTED` | `DISCONNECTED` | Explicit initial creation state missing |
| `SUBSCRIBING` | `SUBSCRIBING` | Pending `_confirmed_streams` | `PENDING_LIMITS` / queued | Connecting/auth `"K"` | Pending sub RPC | Fragmented |
| `ACTIVE` | `ACTIVE` | `CONNECTED` + `_confirmed_streams` + `feed_status="HEALTHY"` | `CONNECTED` + `_subscription_state="ACTIVE"` | `CONNECTED` | `CONNECTED` | Needs unified lease state |
| `STALE` | *(Missing)* | `SUSPECTED_STREAM_SILENCE` / `CONFIRMED_FEED_INTERRUPTION` | `_state="STALE"` / `isStale` / `feedFrozen` | Computed in `get_health_telemetry()` only | *(Missing)* | Deribit & leases lack `STALE` |
| `RECONNECTING` | *(Missing)* | `RECONNECTING` | `RECONNECTING` | `RECONNECTING` | `RECONNECTING` | Connection-level only |
| `RECOVERING` | *(Missing)* | *(Implicit during `_on_binance_ws_reconnected`)* | *(Missing — lazy query-time only)* | *(Missing)* | *(Missing)* | Explicit recovery gate missing |
| `STOPPING` | `UNSUBSCRIBING` | *(Implicit on `stop()`)* | `_stopping` flag | *(Implicit)* | *(Implicit)* | Needs unified draining state |
| `CLOSED` | `INACTIVE` (deleted from map) | `DISCONNECTED` | `DISCONNECTED` | `DISCONNECTED` | `DISCONNECTED` | Acceptable when mapped |
| `FAILED` | `LeaseAcquireResult(action="FAILED")` | `ERROR` / `rate_limited` | `ERROR` / `DEGRADED` | `ERROR` | `ERROR` | No lease-level terminal error state |

---

## 2. Objective E — Historical & Realtime Synchronization Audit

### 2.1 Live-Over-Historical & Overwrite Races (`HIGH`)
1. **Unconditional SQLite Upsert & Tier-1 Replace (`backend/app/db/__init__.py:2468-2476,2555-2563`; `backend/app/market_data/__init__.py:2344-2345,2518-2524,2683-2684,2802-2803`):**
   - `CandlestickChartWorkspace.tsx:1372-1406` overlaps `subscribeStream` and `loadInitialWindow`. While `get_or_backfill_candles` awaits REST, live WS ticks update `self._runtime_cache` and SQLite. When REST resolves, `insert_candles_batch` (`ON CONFLICT DO UPDATE`) and `cache.put_series` unconditionally replace the forming bar with the older REST snapshot (Exness `2510-2524` doesn't overlay `_forming_bars` either).
2. **Background Auxiliary Endpoints Hardcoding `is_complete=True`:**
   - `get_inner_footprint_data` (`market_data/__init__.py:4721`), `get_volume_profile_data` (`5017`), and FYERS REST backfill (`2655`) write `is_complete=True` for fetched bars without checking `bucket_end_ms <= now_ms`.
3. **Frontend `loadInitialWindow` Live Tick Wipe & `seriesCache` `limit` Collision (`HIGH`):**
   - `HistoricalDataManager.loadInitialWindow` (`src/services/historical-data-manager.ts:406-434`) replaces `entry.candles` and sets `liveCandle` to `sorted[-1]` instead of merging `existing?.liveCandle` (unlike `restoreLatestWindow` at `585-615`), and `CandlestickChartWorkspace.tsx:1412-1419` resets `latestLiveCandle: null` + calls `controller.setCandles`.
   - `backendClient.getCacheKey` (`src/services/backend-client.ts:275-277`) keys `seriesCache` only by `${symbol}:${tf}` (ignoring `limit`); when `SecondaryChartSlot` fetches `150` bars first, the active workspace requesting `350` bars hits the `150`-bar cached entry (`356-394`) and renders truncated history.
4. **Reconnect Overwrite Race (`MEDIUM`):**
   - `_on_binance_ws_reconnected` (`__init__.py:4338-4368`) runs `get_or_backfill_candles(force_refresh=True)` (bypassing `_inflight_candle_requests` singleflight at `1776`) without transition buffering, then `reconcile_rest_snapshot_on_reconnect` (`candle_engine.py:566-570`) sets `merged["close"] = float(rest["close"])` without persisting the reconciled bar to SQLite.
   - Exness (`2979-2990`) and FYERS (`3155-3172`) have no historical-to-live transition buffering or watermark overlap protection.

### 2.2 Synchronization Primitives Already Working
- `_inflight_candle_requests` singleflight (`__init__.py:1776-1829`) + `HistoricalDataManager.inFlightInitialLoads` (`historical-data-manager.ts:346-440`). *(Note: `SecondaryChartSlot` calls `backendClient.fetchCandles` directly, bypassing `inFlightInitialLoads`.)*
- `RealTimeCandleEngine` out-of-order & finalized bar preservation (`candle_engine.py:766-828`).
- `DataGap`-aware cache continuity (`timeframe.ts`, `historical-data-manager.ts`, `_crypto_gaps_explained` at `__init__.py:1831-1847`). *(Caveat: `FootprintAggregatorEngine` at `footprint_engine.py:33` uses UTC buckets for FYERS instead of IST session alignment on `>=30m`.)*
