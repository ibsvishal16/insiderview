# INSIDERVIEW — PHASE 1: WEBSOCKET RELIABILITY AUDIT (`docs/PHASE_1_WEBSOCKET_RELIABILITY_AUDIT.md`)

**Audit Mode:** Phase 1 Read-Only Engineering Audit  
**Target Workspace:** `E:\Insiderview-Desktop`  
**Audit Date:** 2026-11-30  
**Scope:** Exchange WebSocket adapters (`Binance`, `Exness`, `FYERS`, `CoinDCX`), `/ws` server broadcast manager, Electron supervisor bridge, heartbeat/timeouts, backoff/jitter, resubscription races, ordering/gaps, slow consumers, and *"Socket Connected vs. Frozen Candles"* root causes.

---

## 1. WebSocket Reliability Matrix (All Adapters + `/ws` Server)

| Dimension | Binance (`binance/ws.py`) | Exness (`exness/live.py`) | FYERS v3 (`fyers/live.py`) | CoinDCX (`coindcx_ws.py`) | Internal `/ws` (`ws/__init__.py`) |
|---|---|---|---|---|---|
| **Transport Ping/Pong** | `ping_interval=20, ping_timeout=15, close_timeout=10` (`L1022`); `handle_control_ping/pong` (`L746-775`) **dead/unwired** | `ping_interval=20, ping_timeout=10`, no `close_timeout`/`max_size` (`L1785`); **`record_heartbeat()` NEVER called** (`L605`) | **`ping_interval=None`, NO `ping_timeout`** (`L454`); `_heartbeat_loop` (`L501`) ignores send errors & checks **zero pong** | `ping_interval=None, open_timeout=10, close_timeout=3, max_size=2MB` (`L938`); Engine.IO `"2"` / `"3"` app ping | App `{"type":"ping"}` -> `pong` (`L151-159`); relies on default uvicorn control ping; **no server heartbeat** |
| **Read Timeout** | None on `async for raw_message in ws:` (`L1089`); relies on `ping_timeout=15` + watchdog (`60s` Spot / `600s` Futures) | None on `async for message in ws:` (`L1833`); relies on `ping_timeout=10` | **NONE** on `async for raw_msg in ws:` (`L464`) — **hangs forever on half-open TCP** | `asyncio.wait_for(ws.recv(), timeout<=2.0)` (`L1103`) | **NONE** on `websocket.receive_json()` (`L149`) |
| **Write Timeout** | **NONE** on `ws.send()` (`L936,1160`) | **NONE** on `ws.send()` (`L472,989,1820,1948`) | **NONE** on `ws.send()` (`L393,460,506,613,690`) | **NONE** on `ws.send()` (`L537,1064,1090,1116`) | Broadcast `wait_for(..., 2.0)` (`L81`); direct `send_json` (`L136+`) has **NONE** |
| **Reconnect Backoff & Jitter** | Exp cap `15s` (err) / `10s` (clean) + **tiny jitter `0.05-0.45s`** (`L1217,1235`) | Exp `1.5^min(a,6)` cap `30s` + jitter `0.1-1.0s` (`L412-417`) | **ZERO JITTER**; double-backoff bug (`L478` vs `L496`); clean close sleeps flat `3.0s` forever | **ZERO JITTER**; `min(30.0, 2^(a-1))` (`L343-349`) | Client-managed (`backend-supervisor.ts` loopback reconnects) |
| **Resubscription Safety** | Unawaited `create_task(_send_subscribe)` (`L1069`); `all_streams` batches bypass per-stream dedup (`L966`) | **DOUBLE-SEND BUG:** `ws.send()` + `scheduler.schedule()` (`L988,1820,1947`); `record_reconnect` resets attempts before sub ACKs | Race between `subscribe()` & `_handle_auth_response` around `_resolve_hsm_tokens` await (`L601`) | `_send_join` paced **before** `ws.recv()` loop starts (`L979-1002`) — risks `20s` Engine.IO `pingTimeout`! | N/A |
| **Dedup & OOO Handling** | `BinanceTradeDeduplicator` `4096/inst`; late rollover trades dropped (`candle_engine.py:771-778`) | **Global** `ExnessQuoteDeduplicator` `5000`; rejects `ts > recv+600s`; retained `50` bars | **NO trade dedup**; drops `bucket_start < existing.openTimeMs`; negative cum vol ignored | `LiveTradeProcessor` `4096/inst`, drops `>120s` late; deterministic key collision risk if same ms/price/qty | N/A |
| **Gap Detection & Backfill** | 30s silence witness + WS reconnect REST `limit=200`; **NO inline aggTrade/trade ID gap check** | Disconnect markers tracked; **NO reconnect REST backfill hook** (`market_data/__init__.py:764`) | **ZERO** gap detection or reconnect backfill | `_on_ws_reconnected` backfills `20` REST bars + records `DataGap` + recent trades | Seq counter only (`seq++`), client ignores gaps |
| **Slow Consumer / Overflow** | Queue `1000/inst`, evicts oldest, **unbounded `create_task(_dispatch_overflow_event)`** | Queue `500/inst`, bounded `_overflow_queue(200)`, drops when byte budget full | **UNBUFFERED** inline await -> stalls WS reader on slow `/ws` client | Queue `500/inst`, max **`32` subs** (evicts oldest at `L371`), unbounded `create_task` | **CRITICAL:** Sequential `wait_for(2.0)` across all clients stalls upstream ingestion! |

---

## 2. Feed Freshness vs. Socket State Audit

**Question:** *Does the system distinguish Socket Connected, Last Message Received, Last Trade Received, Last Candle Updated, Last Broadcast Completed, and Last Frontend Chart Update?*  
**Answer:** **NO — Only partial low-level transport signals exist, and they are stripped/ignored before reaching the UI status bar.**

| Health Signal | Binance (`binance/ws.py` & `__init__.py`) | Exness (`exness/live.py`) | FYERS (`fyers/live.py`) | CoinDCX (`coindcx_ws.py`) | `/ws` & Frontend (`StatusBar.tsx`) |
|---|---|---|---|---|---|
| **`socket_connected`** | Yes (`_state`, `transport_state`) | Yes (`_state`, `sessionHealthy`) | Yes (`_state`, `is_connected`) | Yes (`_state`) | **Dominates UI** (`WS Stream: CONNECTED` in `StatusBar` / workspace) |
| **`last_message_received`** | Yes (`_last_frame_mono`, `last_frame_received_ms`) — **includes control pongs!** | **NO** (only post-parse `lastQuoteAt`) | **NO** | Yes (`last_message_at` — **includes Engine.IO `"3"` pongs!**) | **NO** |
| **`last_trade_received`** | Yes (`tracker.last_trade_receive_ms`), **stripped in `get_stream_status()` (`L987-999`)!** | Yes (`lastQuoteReceivedAt[inst_id]`, `instrumentQuoteAgeSec`) | **NO** | **NO** | **NO** |
| **`last_candle_updated`** | **NO** | **NO** | **NO** | **NO** | **NO** |
| **`last_broadcast_completed`** | **NO** | **NO** | **NO** | **NO** | **NO** |
| **`last_frontend_chart_update`** | N/A | N/A | N/A | N/A | **NO** (only `liveUpdatesCount` monotonic int in `useAppStore.ts:4828`) |

### Complete Catalog of Confirmed Paths Where Socket Reports `CONNECTED` While Candles Stop Updating
1. **Binance `1D`/`1W`/`1M` timeframe lowercase bug** (`binance/ws.py:864` subscribes `@kline_1m` for `1M` and `@kline_1d`/`1w`, rejected by `market_data/__init__.py:948-950` `if timeframe not in active_tfs: return`).
2. **Binance per-instrument silence doesn't reconnect** (`binance/ws.py:1844-1877` logs `CONFIRMED_FEED_INTERRUPTION` while socket stays `CONNECTED`).
3. **Binance Futures 600s (`10 min`) heartbeat timeout** (`binance/ws.py:615,1819-1841`).
4. **Binance fire-and-forget resubscribe exception & dropped server ACK error** (`binance/ws.py:1069,1136-1142`).
5. **`RealTimeCandleEngine` permanently stuck in `is_transitioning=True`** on backfill error (`candle_engine.py:699-708`, `market_data/__init__.py:3011-3095`) + **`64`-series LRU eviction** (`candle_engine.py:128,175-176`).
6. **`AggregateByteBudgetManager` `1 MiB`/`64 MiB`/`82k` exhaustion** dropping messages silently (`byte_budget.py:316-337`).
7. **Exness watchdog explicitly preserves `_state="CONNECTED"` when `feedFrozen=True`** (`exness/live.py:759-763,1613-1623`).
8. **Exness silent frame drop & double-send subscribe rate-limit rejection** (`exness/live.py:988,1820,1851-1876,1947`).
9. **FYERS half-open TCP socket hang** (`ping_interval=None`, no read timeout, `_heartbeat_loop` ignores send exceptions — `fyers/live.py:454-464,501-510`).
10. **FYERS empty `_resolve_hsm_tokens` & debug-swallowed tick exception** (`fyers/live.py:316-317,601-604`).
11. **FYERS missing `_active_view_timeframes` / session filter / out-of-order skip** (`market_data/__init__.py:508-515,658-672`).
12. **CoinDCX Engine.IO `"3"` pong masks dead channel & `32`-sub eviction** (`coindcx_ws.py:371-377,1077-1120`).
13. **`exclusive_view=True` cross-chart unsubscribes** (`market_data/__init__.py:2964-2971`).
14. **Binance symbol alias mismatch routing to discarded `_system_queue`** (`binance/ws.py:1247-1255,1543-1551`).
15. *(Suspected)* **Consumer task (`_consumer_task`) silent exit without watchdog restart** (`binance/ws.py:784`, `coindcx_ws.py:411`).

---

## 3. Detailed Findings

### WS-001
- **Finding ID:** `WS-001`
- **Severity:** `CRITICAL`
- **File path and function name:** `backend/app/ws/__init__.py` (`WebSocketConnectionManager.broadcast`, `L63-92`; `websocket_stream_endpoint`, `L149-230`), `backend/app/market_data/__init__.py` (`_on_live_trade`, `_on_binance_candle`, `_on_exness_candle`, `_on_fyers_tick`, `_on_live_depth_event`)
- **Evidence:**
  - `WebSocketConnectionManager.broadcast()` iterates sequentially over `list(self._active_connections)` (`L76`) and awaits `asyncio.wait_for(connection.send_text(raw_message), timeout=2.0)` (`L81`).
  - Every upstream ingestion handler (`_on_fyers_tick`, `_on_binance_candle`, `_on_live_trade`, `_on_exness_candle`) awaits `self._runtime_ws_manager.broadcast(...)` inline.
  - `backend.jsonl*` logs **`396x websocket_error`** (`name 'asyncio' is not defined` before recent import fix, plus `10x` recent `websocket_error`).
- **Root cause or suspected cause:** **CONFIRMED.** Head-of-line blocking: synchronous/sequential `await` across all clients inside the shared upstream market-data consumption path.
- **Reproduction steps:** Connect 1 throttled/halted WebSocket client (reading slowly so TCP send buffer fills) alongside an active client on Oracle VM; every market event blocks up to `2.0s * N_slow_clients`, causing Binance/Exness queue overflows and FYERS socket disconnects.
- **Recommended fix:** Replace direct `send_text` iteration in `broadcast()` with bounded per-client `asyncio.Queue` (e.g., `maxsize=256`, drop/coalesce stale depth/quote ticks or disconnect slow consumers on full) drained by independent per-client writer tasks.
- **Expected measurable improvement:** Reduces `broadcast()` caller overhead from up to `2,000 ms` per slow client to `< 0.1 ms` (non-blocking `put_nowait`), eliminating upstream adapter starvation.
- **Regression risk:** **LOW** — Existing tests (`test_phase3_2_websocket.py`) still receive exact JSON messages in order.
- **Verification test:** Pytest with 1 hung mock WebSocket (`send_text` sleeping 5s) + 1 normal WebSocket verifying `broadcast()` completes in `< 5ms` and slow client is pruned cleanly.

---

### WS-002
- **Finding ID:** `WS-002`
- **Severity:** `CRITICAL`
- **File path and function name:** `backend/app/market_data/binance/ws.py` (`BinanceWebSocketAdapter.subscribe`, `L858-885`), `backend/app/market_data/__init__.py` (`MarketDataService._on_binance_candle`, `L880-966`)
- **Evidence:**
  - `binance/ws.py:864`: `tf_code = (timeframe or "1m").lower()`, producing `kline_stream = f"{stream_sym}@kline_{tf_code}"` (`L872`).
  - For timeframe `"1M"` (1 Month), `tf_code` becomes `"1m"` (1 Minute — completely wrong Binance stream!).
  - For `"1D"` / `"1W"`, `tf_code` becomes `"1d"` / `"1w"`; incoming Binance payloads have `k["i"] == "1d"` / `"1w"`.
  - `_on_binance_candle` (`market_data/__init__.py:948-950`) validates `if active_tfs and timeframe not in active_tfs: return` using case-sensitive set lookup against `_active_view_timeframes` containing `"1D"`, `"1W"`, `"1M"`.
- **Root cause or suspected cause:** **CONFIRMED.** Destructive `.lower()` normalization in `BinanceWebSocketAdapter.subscribe` and case-sensitive timeframe filtering in `_on_binance_candle`.
- **Reproduction steps:** Open `BINANCE:SPOT:BTCUSD` and select `1D`, `1W`, or `1M`; verify WS reports `CONNECTED`, `@kline_1m` (for `1M`) or `@kline_1d` arrives, and `_on_binance_candle` silently returns without updating candles or broadcasting.
- **Recommended fix:** Preserve canonical Binance case (`"1m"`, `"3m"`, `"5m"`, `"15m"`, `"30m"`, `"1h"`, `"2h"`, `"4h"`, `"6h"`, `"8h"`, `"12h"`, `"1d"`, `"3d"`, `"1w"`, **`"1M"`**) via an explicit map `CANONICAL_TO_BINANCE_KLINE_INTERVAL` and normalize incoming `k["i"]` back to canonical `"1D"` / `"1W"` / `"1M"` before `active_tfs` check and engine dispatch.
- **Expected measurable improvement:** Restores **100% of live updates** on `1D`, `1W`, and `1M` Binance charts.
- **Regression risk:** **LOW** — Case mapping affects only `1D`, `1W`, `1M`.
- **Verification test:** Unit test subscribing `"1D"`, `"1W"`, `"1M"` asserting `@kline_1d`, `@kline_1w`, `@kline_1M` stream names and verifying incoming Binance klines emit `live_candle_update` with canonical `timeframe`.

---

### WS-003
- **Finding ID:** `WS-003`
- **Severity:** `CRITICAL`
- **File path and function name:** `backend/app/market_data/fyers/live.py` (`FyersLiveFeed._run_loop`, `L397-499`; `_heartbeat_loop`, `L501-510`; `_send_subscription`, `L601-614`; `_emit_tick`, `L316-317`)
- **Evidence:**
  - `L454-458`: `websockets.connect(FYERS_HSM_WS_URL, ping_interval=None, max_size=4 * 1024 * 1024)` disables RFC 6455 pings and sets no `ping_timeout`, `open_timeout`, or `close_timeout`.
  - `L464`: `async for raw_msg in ws:` has **zero read timeout**.
  - `L501-510`: `_heartbeat_loop` sends `bytes([0, 1, 11])`, catches all exceptions (`except Exception: pass`), and never verifies a heartbeat response or tracks `last_message_at`.
  - `L478 vs L496`: Computes/logs `delay = min(60.0, 3.0 * (2 ** min(self._ws_retry_attempts - 1, 4)))`, then overwrites `wait_sec = min(60.0, 3.0 * (2 ** min(self._ws_retry_attempts, 4)))` with **zero jitter** (`self._ws_retry_attempts` stays `0` on clean disconnect -> flat `3.0s` loop).
  - `L601-604`: `_resolve_hsm_tokens` failure returns `{}` silently while socket stays `_state == "CONNECTED"`.
  - `backend.jsonl`: `4x fyers_ws_auth_rejected`, `2x fyers_ws_disconnected`, `24x fyers_auth_failed`, `8x fyers_auth_rate_limited`.
- **Root cause or suspected cause:** **CONFIRMED.** Missing half-open socket detection (no ping timeout or read timeout), swallowed heartbeat/callback errors, silent token resolution failures, and buggy backoff.
- **Reproduction steps:** Drop TCP NAT/network connectivity silently after FYERS WS authenticates without TCP FIN; `is_connected` remains `True` and `async for raw_msg in ws:` hangs indefinitely.
- **Recommended fix:**
  1. Add `open_timeout=10`, `close_timeout=5`, bounded `asyncio.wait_for(ws.recv(), timeout=15.0)` inside `_run_loop`, and track monotonic `last_frame_mono` / `last_tick_mono` triggers for forced reconnect (using market-hours awareness so post-market quiet isn't misflagged).
  2. Raise/propagate heartbeat failure and `>2x` heartbeat silence; fix `_ws_retry_attempts` backoff calculation and add full jitter (`random.uniform(0.5 * d, 1.5 * d)`).
  3. On empty `_resolve_hsm_tokens`, transition subscription status to degraded/retry with backoff instead of silent return.
- **Expected measurable improvement:** Cuts FYERS half-open zombie detection from **infinite (never)** to **`<= 20–30s`** during market hours and prevents reconnect storms.
- **Regression risk:** **MEDIUM** — Must respect NSE/NFO market hours (`09:15–15:30 IST`) so legitimate off-hours silence does not trigger thrashing reconnect loops!
- **Verification test:** Mock WS hanging cleanly on `recv()` without FIN during NSE session hours -> assert `_run_loop` detects stale feed within configured timeout and reconnects with jitter.

---

### WS-004
- **Finding ID:** `WS-004`
- **Severity:** `CRITICAL`
- **File path and function name:** `backend/app/market_data/exness/live.py` (`ExnessLiveMarketData.record_heartbeat`, `L605-614`; `get_status`, `L759-781`; `subscribe`, `L988-996`; `_watchdog_loop`, `L1613-1623`; `_ws_loop`, `L1757-1902`; `unsubscribe`, `L1947-1955`)
- **Evidence:**
  - `L1613-1623`: `_watchdog_loop` detects stale instruments/frozen feed (`feedFrozen=True` at `L759-763`) and emits `ExnessStaleTransitionEvent`, **but explicitly leaves `self._state == "CONNECTED"` and never triggers reconnect or resubscription**.
  - `record_heartbeat()` (`L605`) is **never invoked** anywhere in `_ws_loop` (`_last_heartbeat_at_monotonic` stays `None`).
  - **Double-send bug**: `subscribe()` (`L988-996`), `_ws_loop` (`L1820-1828`), and `unsubscribe()` (`L1947-1955`) call `await ws.send(raw_payload)` **directly** AND THEN also call `self._subscription_scheduler.schedule(..., payload=raw_payload)`, which sends `raw_payload` via `_dispatch_raw_frame` a **second time**.
  - `L1792`: `record_reconnect()` resets `_reconnect_attempts = 0` immediately on TCP connect before any subscription or data frame arrives.
  - `backend.jsonl*`: `18x [WARNING] exness_ws_error: sent 1011 (internal error) keepalive ping timeout` (3 in current `backend.jsonl`, plus `2x exness_limits_rate_limited`).
- **Root cause or suspected cause:** **CONFIRMED.** Watchdog is passive/alert-only, double-sends exhaust Exness rate limits without scheduler protection, and `record_heartbeat` is orphaned.
- **Reproduction steps:** Subscribe to an Exness Forex symbol during active session, then halt incoming quotes cleanly while TCP stays open; `_watchdog_loop` logs stale transition while `stream/status` stays `CONNECTED`. Observe wire traffic on subscribe: 2 identical JSON frames sent per subscribe call.
- **Recommended fix:**
  1. Remove direct `await ws.send(raw_payload)` calls so **all** subscribe/unsubscribe frames flow exclusively through `self._subscription_scheduler.schedule(...)`.
  2. Wire control-frame/raw-frame heartbeat timestamps into `record_heartbeat()`.
  3. Trigger bounded reconnect/resubscribe (when Forex market is open — respecting weekend close) after prolonged `feedFrozen=True` confirmation, and reset `_reconnect_attempts` only after first valid quote or successful subscription confirmation.
- **Expected measurable improvement:** Halves Exness subscribe/unsubscribe frame volume (`-50%` rate-limit pressure) and auto-recovers frozen Exness sessions within `30–45s`.
- **Regression risk:** **MEDIUM** — Reconnect tests in `test_exness_stale_watchdog_reconnect.py` must be verified carefully so weekend FX market closures do not cause tight reconnect loops.
- **Verification test:** Run `pytest backend/tests/test_exness_quote_websocket.py backend/tests/test_exness_stale_watchdog_reconnect.py -v` plus unit spy on `ws.send` asserting `call_count == 1` per subscribe.

---

### WS-005
- **Finding ID:** `WS-005`
- **Severity:** `HIGH`
- **File path and function name:** `backend/app/market_data/binance/ws.py` (`__init__`, `L615`; `_connection_manager_loop`, `L1068-1086,1136-1142`; `_check_watchdog_iteration`, `L1819-1877`), `backend/app/market_data/__init__.py` (`MarketDataService.get_stream_status`, `L982-999`)
- **Evidence:**
  - `L1844-1877`: When an individual instrument stops receiving trades for `>= 30s` and `verify_binance_data_witness` flags `CONFIRMED_FEED_INTERRUPTION`, `_check_watchdog_iteration` **does not trigger reconnect or resubscribe** as long as `_last_frame_mono` still ticks (e.g., from pings or another active symbol).
  - `L615`: Futures `heartbeat_timeout_sec` defaults to `600.0` (10 minutes).
  - `L1068-1069`: `asyncio.create_task(self._send_subscribe(all_streams))` is fire-and-forget; exceptions (e.g. `>1024` streams at `L946` or scheduler full) vanish while `_state == "CONNECTED"`.
  - `L1136-1142`: Binance server `{"error": ...}` ACK rejections are logged and popped from `_pending_ack_subscriptions` with zero retry.
  - `market_data/__init__.py:982-999`: `get_stream_status()` returns only `{"state": ..., "subscriptions": ...}` for Binance, **discarding** `get_feed_status()`'s `instrument_statuses` and `heartbeat_status`.
  - `backend.jsonl*`: `92x binance_ws_disconnect: sent 1011 (internal error) keepalive ping timeout`, `48x binance_ws_heartbeat_timeout (60.2s > 60.0s)`.
  - **Pytest Failures Observed**: `test_binance_stale_watchdog_gaps.py::test_heartbeat_staleness_timeout` (`L204`) FAILED (`assert 'HEALTHY' == 'STALE'`).
- **Root cause or suspected cause:** **CONFIRMED.** Disconnected health monitoring: watchdog detects silence without corrective resubscribe/reconnect, resubscription exceptions are unawaited, and `MarketDataService` strips freshness telemetry before exposing status to the UI.
- **Reproduction steps:** Subscribe to `BTCUSD` and `ETHUSD`, drop `ETHUSD` stream server-side; `BTCUSD` keeps `_last_frame_mono` fresh -> Binance stays `CONNECTED` forever without resubscribing `ETHUSD`.
- **Recommended fix:**
  1. Await/handle `_send_subscribe` errors safely and retry rejected/unacked chunks with jittered backoff (or reconnect if subscription state diverges).
  2. Trigger targeted per-instrument `UNSUBSCRIBE` -> `SUBSCRIBE` (or socket recycle if failed) on `CONFIRMED_FEED_INTERRUPTION`.
  3. Expose full `get_feed_status()` freshness timestamps (`last_message_received`, `last_trade_received`, `last_candle_updated`, `last_broadcast_completed`) in `/api/v1/stream/status` and `StatusBar`.
  4. Fix `test_heartbeat_staleness_timeout` regression introduced by uncommitted workspace changes.
- **Expected measurable improvement:** Auto-recovers silently dropped Binance symbol streams within `30-45s` instead of leaving `CONNECTED` zombie UI indefinitely.
- **Regression risk:** **MEDIUM** — Low-liquidity Binance pairs can go `>30s` cleanly; witness verification (`verify_binance_data_witness`) must remain the gate before forcing reconnect so idle pairs aren't churned.
- **Verification test:** `pytest backend/tests/test_binance_stale_watchdog_gaps.py backend/tests/test_binance_market_data.py -v` + fault test dropping 1 of 2 subscribed symbols.

---

### WS-006
- **Finding ID:** `WS-006`
- **Severity:** `HIGH`
- **File path and function name:** `backend/app/market_data/candle_engine.py` (`RealTimeCandleEngine.__init__`, `L128,175-176`; `apply_trade`, `L691-712`), `backend/app/market_data/__init__.py` (`subscribe_live_series`, `L3011-3095,3206-3258`)
- **Evidence:**
  - If `get_or_backfill_candles` raises an exception after `begin_historical_transition()` (`L3011` / `L3206`), `state.is_transitioning` remains `True` because cleanup lacks a guaranteed `try/finally` rollback/completion. All subsequent trades accumulate up to `1000` in `transition_buffer` (`L699-708`) and **never emit `CandleUpdateResult`**.
  - `RealTimeCandleEngine` (`max_active_series=64` at `L128`) silently calls `self._series.popitem(last=False)` (`L175-176`) when creating a 65th `(instrument_id, timeframe)` series. `apply_trade` (`L694-696`) then finds no series for evicted pairs and emits zero candle updates while WS reports `CONNECTED`.
- **Root cause or suspected cause:** **CONFIRMED.** Missing `try/finally` state guard on historical transition and uncoordinated LRU eviction vs active WS subscriptions.
- **Reproduction steps:** Inject HTTP 418/500 failure in `get_or_backfill_candles` during `subscribe_live_series`, OR open/scan `>64` series concurrently; trade arrival stops producing `live_candle_update` broadcasts.
- **Recommended fix:** Wrap transition in `try/finally` so live processing always resumes cleanly (marking affected bar `partial` if backfill failed), and bind active subscribed series via `StreamLeaseManager` pins exempt from `64`-cap LRU eviction (raising cap dynamically on Oracle VM / Balanced / High profiles).
- **Expected measurable improvement:** Eliminates silent permanent candle freezes after transient REST 418/500 backfill errors and supports `>64` concurrent multi-user series on Oracle VM.
- **Regression risk:** **LOW** — Straightforward lifecycle safety guard.
- **Verification test:** Pytest injecting `RuntimeError` inside `get_or_backfill_candles` during `subscribe_live_series`, asserting subsequent trades still produce `live_candle_update` broadcasts.

---

### WS-007
- **Finding ID:** `WS-007`
- **Severity:** `HIGH`
- **File path and function name:** `backend/app/market_data/__init__.py` (`MarketDataService.__init__`, `L247-363`; `start` / wiring around `L764-773`), `backend/app/market_data/binance/ws.py` (`_dispatch_message`, `L1531-1774`), `backend/app/market_data/fyers/live.py` (`_run_loop`, `L476-483`)
- **Evidence:**
  - **Exness**: `MarketDataService` does not wire any `on_reconnected` REST backfill callback to `ExnessLiveMarketData` (`market_data/__init__.py:764-773`); missed quotes during disconnect leave permanent candle holes even though `DEGRADED_DISCONNECT_GAP` is flagged.
  - **FYERS**: `_run_loop` (`L476-483`) logs disconnect and transitions to `RECONNECTING`, with **zero** `DataGap` persistence or REST historical gap recovery on reconnect.
  - **Binance**: Inline trade handling (`_dispatch_message`, `L1638-1740`) does not compare `agg_id`/`trade_id` continuity (`expected = prev_id + 1`) — gaps are only noticed after 30s total silence or full WS disconnect.
- **Root cause or suspected cause:** **CONFIRMED.** Asymmetric reconnect-recovery engineering across providers (present in CoinDCX/Binance reconnect, omitted in Exness/FYERS).
- **Reproduction steps:** Disconnect FYERS or Exness WS for 2 minutes mid-candle and reconnect; inspect SQLite & chart — missed interval OHLCV is missing and never backfilled.
- **Recommended fix:** Add unified `on_provider_reconnected(provider, disconnect_start_ms, reconnect_ms, subscribed_keys)` recovery hook in `MarketDataService` calling REST backfill + `DataGap` resolution for Binance Spot, Exness, and FYERS, plus lightweight inline sequence gap detection on Binance `aggTrade`/`trade` IDs.
- **Expected measurable improvement:** Automatic self-healing of chart candles after brief network drops (`< 5s` after reconnect) across all supported exchanges.
- **Regression risk:** **LOW** — Bounded REST catch-up query (`last 5-20 bars`) with backoff respects provider rate limits.
- **Verification test:** Disconnect/reconnect simulation tests for Exness and FYERS asserting missed 1m bars are restored into SQLite/cache and `DataGap.resolved == True`.

---

### WS-008
- **Finding ID:** `WS-008`
- **Severity:** `HIGH`
- **File path and function name:** `backend/app/market_data/fyers/live.py` (`L478,496`), `backend/app/market_data/coindcx_ws.py` (`L343-349`), `backend/app/market_data/binance/ws.py` (`L1217,1235`), `backend/app/market_data/exness/live.py` (`L412-417`)
- **Evidence:**
  - `FYERS`: Zero jitter, double-backoff bug (`L478` vs `L496`), flat `3.0s` clean close retry.
  - `CoinDCX`: Zero jitter (`min(30.0, 1.0 * 2^(attempt-1))`).
  - `Binance`: Minimal `random.uniform(0.05, 0.45)` additive jitter and low `10s-15s` cap.
  - `backend.jsonl*`: `170x binance_candle_backfill_error: HTTP 418 rate limit exceeded` and `8x fyers_auth_rate_limited`.
- **Root cause or suspected cause:** **CONFIRMED.** Synchronized retry timing risks thundering herd reconnect & REST backfill storms against exchange rate limits (especially critical from one shared Oracle Free VM egress IP).
- **Reproduction steps:** Drop network briefly on VM with Spot + Depth + FYERS + Exness active; inspect reconnect timestamps clustering within `<0.5s`, followed by 418/429 rejections.
- **Recommended fix:** Standardize shared **Decorrelated Jitter / Full Jitter** exponential backoff helper (`base=1.0s, cap=45.0s, jitter=±50%`) across Binance, Exness, and FYERS, and stagger reconnect REST catch-ups via shared `SubscriptionScheduler` / token bucket.
- **Expected measurable improvement:** Eliminates synchronized reconnect spikes and prevents cascading Binance `418` IP bans on shared Oracle VM.
- **Regression risk:** **LOW** — Slightly wider worst-case reconnect variance (`0.5s–2.5s` on first retry) traded for stability.
- **Verification test:** Unit test sampling 100 consecutive reconnect delay calculations across adapters verifying spread across `[0.5 * base, 1.5 * cap]`.

---

### WS-009
- **Finding ID:** `WS-009`
- **Severity:** `HIGH`
- **File path and function name:** `backend/app/market_data/byte_budget.py` (`DEFAULT_STREAM_MAX_BYTES`, `L30-32`; `reserve`, `L316-337`), `backend/app/market_data/binance/ws.py` (`L1271,1941`), `backend/app/market_data/exness/live.py` (`L1179`), `backend/app/market_data/coindcx_ws.py` (`L646,694`)
- **Evidence:**
  - Every stream shares `1 MiB` per-stream byte ceiling (`64 MiB` global / `82,000` handles). In Binance depth (`market_data/__init__.py:4289`), `InstrumentOrderBook.buffer_event` retains byte reservation handles across depth resyncs.
  - Once a stream hits `1 MiB` (e.g., slow consumer or leaked/retained handles), enqueue silently rejects new events while socket reports `CONNECTED`.
  - When overflow occurs, Binance (`L1941`) and CoinDCX (`L646`) invoke unbounded `asyncio.create_task(_dispatch_overflow_event)` on **every** dropped message, and `_on_binance_overflow` writes an overflow record to SQLite!
- **Root cause or suspected cause:** **CONFIRMED.** Retained handles without age eviction + unbounded async task spawning per dropped frame amplifies overload into event-loop & SQLite collapse.
- **Reproduction steps:** Hold depth buffer during slow REST orderbook snapshot fetch under volatile market depth bursts (`100ms` updates); reach `1 MiB` -> message drops -> unbounded overflow tasks write to SQLite.
- **Recommended fix:** Add bounded `_overflow_queue` (coalescing counts per `(instrument, window)` instead of 1 DB write per drop, matching Exness's bounded pattern) and guarantee deterministic release/trim of `InstrumentOrderBook.buffer_event` handles beyond cap (`>5s` / `>256` msgs).
- **Expected measurable improvement:** Prevents GC/task-loop explosion and SQLite lock floods during burst spikes.
- **Regression risk:** **LOW** — Overflow telemetry preserves exact dropped counts cleanly.
- **Verification test:** `pytest backend/tests/test_market_data_byte_budget.py backend/tests/test_binance_bounded_queues.py -v` + overflow storm test verifying constant task count (`O(1)`).

---

### WS-010
- **Finding ID:** `WS-010`
- **Severity:** `MEDIUM` *(Scheduled for Removal with CoinDCX, High priority if any shared helper remains)*
- **File path and function name:** `backend/app/market_data/coindcx_ws.py` (`_enforce_subscription_limit` / `subscribe`, `L371-377`; `stop`, `L462-467`; `_connection_loop`, `L979-1002`; `_run_active_session`, `L1077-1120`)
- **Evidence:**
  - `coindcx_ws.py:371-377` silently evicts the oldest subscription once `max_subscriptions=32` is reached.
  - `L462-467`: `stop()` times out on `_lifecycle_lock` after `0.35s` and runs `_stop_unlocked()` concurrently with locked `subscribe()`.
  - `L979-982`: Sequential `_send_join` finishes **before** `ws.recv()` starts (`L1002`), risking Engine.IO `20s` `pingTimeout` during large resubscribes; `backend.jsonl` recorded **`126x coindcx_ws_connection_error`**.
- **Root cause or suspected cause:** **CONFIRMED.** Architectural defects inside deprecated CoinDCX WS adapter.
- **Reproduction steps:** Active in production logs (`126x coindcx_ws_connection_error`).
- **Recommended fix:** Decommission `coindcx_ws.py` entirely per locked CoinDCX removal requirement (after extracting shared `StreamConnectionState` / `AdapterConnectionStatus` types cleanly into `market_data/types.py`).
- **Expected measurable improvement:** Eliminates `126+` logged WS errors/reconnects per session and lock-race risk.
- **Regression risk:** **LOW** once CoinDCX UI/tests are retired.
- **Verification test:** Confirm clean removal without broken imports via `pytest` startup + import smoke check.

---

### WS-011
- **Finding ID:** `WS-011`
- **Severity:** `MEDIUM`
- **File path and function name:** `backend/app/ws/__init__.py` (`L136,149,152,177,193,214,227`), `backend/app/market_data/binance/ws.py` (`L936,1160`), `backend/app/market_data/exness/live.py` (`L472,989,1820,1948`), `backend/app/market_data/fyers/live.py` (`L393,460,506,613,690`)
- **Evidence:** All upstream `ws.send(...)` calls and all `/ws` direct `send_json(...)` replies lack `asyncio.wait_for(..., timeout=...)`, and `/ws` `await websocket.receive_json()` (`ws/__init__.py:149`) has no idle read/server heartbeat timeout.
- **Root cause or suspected cause:** **CONFIRMED.** Missing write timeouts and missing server-side WS idle detection for remote Browser/Mobile clients behind NAT/cellular networks (Oracle VM target).
- **Reproduction steps:** Stall TCP peer mid-frame during `send()` or sever cellular network silently from Mobile client to Oracle VM `/ws`.
- **Recommended fix:** Wrap all WS writes in bounded timeouts (`2.0–5.0s`), implement explicit server-initiated `/ws` ping/pong (`15s` interval / `30s` idle close), and clean up dead client subscriptions deterministically.
- **Expected measurable improvement:** Prevents zombie remote sockets on Oracle VM from leaking file descriptors, memory, and active `StreamLeaseManager` leases on Mobile network drops.
- **Regression risk:** **LOW**.
- **Verification test:** Mock silent `/ws` client failing to answer pings -> verify server disconnects cleanly and decrements `StreamLeaseManager` refcounts within `<= 35s`.

---

### WS-012
- **Finding ID:** `WS-012`
- **Severity:** `MEDIUM` *(SUSPECTED)*
- **File path and function name:** `backend/app/market_data/binance/ws.py` (`start`, `L784`; `_consume_queue_loop`, `L1406-1464`), `backend/app/market_data/exness/live.py` (`start`, `L1635`; `_consume_queue_loop`, `L1528`), `backend/app/market_data/coindcx_ws.py` (`start`, `L411`)
- **Evidence:** `_consumer_task` is spawned once on `start()`. While `_dispatch_message` has an inner `try/except`, if the outer loop encounters an unexpected error (e.g. `RuntimeError` during dict mutation/task cancellation cleanup), the consumer coroutine exits without any watchdog restart check in `_watchdog_loop`.
- **Root cause or suspected cause:** **SUSPECTED.** Missing `_consumer_task.done()` health check in `_watchdog_loop` / status diagnostics would allow a dead consumer to silently fill `_instrument_queues` while `_ws` stays `CONNECTED`.
- **Reproduction steps:** Force an exception outside inner `try` in `_consume_queue_loop` and observe WS stays `CONNECTED` with zero further candle updates.
- **Recommended fix:** Wrap entire `_consume_queue_loop` body cleanly, log fatal consumer exits at `CRITICAL`, and restart crashed `_consumer_task` in `_watchdog_loop`.
- **Expected measurable improvement:** Zero silent consumer death.
- **Regression risk:** **LOW**.
- **Verification test:** Unit test injecting an unhandled exception from mocked queue method asserting watchdog restarts `_consumer_task`.
