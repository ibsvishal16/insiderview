# INSIDERVIEW DESKTOP — PHASE 2, WAVE 3: FEED HEALTH & BACKPRESSURE AUDIT

**Milestone:** Phase 2 — Wave 3 (Objectives C & G + Electron Supervisor — Stage 1 Read-Only Audit)  
**Target Workspace:** `E:\Insiderview-Desktop`  
**Overall Project Baseline:** **46% — FROZEN**

---

## 1. Objective C — WebSocket Feed Health Manager Audit

### 1.1 Coverage Matrix Across All 9 Required Health Dimensions

| # | Dimension | Current Status | Exact Source Evidence (`file:line`) & Identified Defect | Severity |
|---|---|---|---|---|
| 1 | **Socket connected** | **TRACKED** | Per-adapter state (`DISCONNECTED`/`CONNECTING`/`CONNECTED`/`RECONNECTING`/`ERROR`): `binance/ws.py:756`, `market_data/__init__.py:985`, `fyers/live.py:297-302,331`, `deribit/ws.py:63` | `LOW` |
| 2 | **Last heartbeat** | **PARTIAL / CONFLATED** | Binance tracks `last_control_ping_ms`/`last_app_ping_ms` (`binance/ws.py:133-137`), **but** omits `lastHeartbeatAtMs` from `get_health_telemetry()` (`728-762`). Exness calls `record_heartbeat()` on every incoming data frame (`exness/live.py:1879`). FYERS (`fyers/live.py:548-553`) and Deribit (`deribit/ws.py:250-251`) do **not** record any `last_heartbeat_at_ms`. | `MEDIUM` |
| 3 | **Last provider message** | **TRACKED (Polluted)** | Tracked in all 4 adapters (`binance/ws.py:139,731-740,757`, `exness/live.py:333,630,1349`, `fyers/live.py:249,340`, `deribit/ws.py:47,65`); Binance folds `last_control_ping_ms` into `lastMessageAtMs`; Exness mixes `record_heartbeat()`. | `LOW` |
| 4 | **Last trade** | **PARTIAL / MISATTRIBUTED** | Accurate on Binance (`binance/ws.py:152-154,741-744`) & Deribit (`deribit/ws.py:48,66,195`). FYERS sets `_last_trade_at_ms` inside `_emit_tick()` for index/0-vol quotes (`fyers/live.py:315-319`). Exness (quote-only) maps `_last_quote_at_ms` to `lastTradeAtMs` (`__init__.py:987`). | `MEDIUM` |
| 5 | **Last order-book update** | **PARTIAL (Omitted from `feedHealth`)** | Tracked internally on `InstrumentOrderBook.exchange_ts_ms` / `last_updated_ms` (`orderbook_engine.py:173-174,1170-1171`) and Binance tracker (`binance/ws.py:155-157`), **absent** from adapter `get_health_telemetry()` and `feedHealth` (`market_data/__init__.py:973-1023`). | `MEDIUM` |
| 6 | **Last candle update** | **GLOBAL SINGLETON ONLY** | Single global `MarketDataService._last_candle_updated_ms` (`__init__.py:278,696,819,885,4200`) copied verbatim into all 4 providers (`976,989,1003,1015`). An active Binance candle masks stale Exness/FYERS/Deribit streams. | `HIGH` |
| 7 | **Last backend broadcast** | **GLOBAL SINGLETON ONLY** | Single global `WebSocketConnectionManager._last_broadcast_completed_ms` (`ws/__init__.py:240,295,350`) / `MarketDataService._last_broadcast_completed_ms` (`__init__.py:279`) copied identically across all 4 providers (`977-1021`). | `HIGH` |
| 8 | **Last client message** | **MISSING** | Neither `WebSocketConnectionManager` (`ws/__init__.py:588-701`) nor Electron `BackendSupervisor` (`backend-supervisor.ts:1949-1977`) records `lastClientMessageAtMs`. | `HIGH` |
| 9 | **Last frontend chart update** | **MISSING** | `recordLiveCandleUpdate` (`CandlestickChartWorkspace.tsx:1630,1648,1784,1864`; `useAppStore.ts:4847-4878`) stores candle open time and counter only; zero frontend chart paint/update timestamp telemetry exists. | `HIGH` |

### 1.2 Seven Failure Modes & Quiet-vs-Failed Detection

1. **Socket disconnected:** Tracked (`DISCONNECTED`/`RECONNECTING`/`ERROR`) in all 4 adapters.
2. **Socket connected, no provider messages:** Binance forces reconnect at `60 s` heartbeat timeout (`binance/ws.py:1853-1875`). Exness flags `feedFrozen=True` (`exness/live.py:775-797`) without forcing reconnect (`on_stale_callback` unwired). FYERS (`35 s`) and Deribit (`35 s`) rely only on `ws.recv()` read timeouts; Deribit `get_health_telemetry()` (`deribit/ws.py:68`) hardcodes `"HEALTHY"` whenever `state == "CONNECTED"`.
3. **Quiet / inactive market vs failed feed:** Binance runs REST witness verification (`binance/ws.py:1878-1945`; `binance/client.py:884-977`) distinguishing `QUIET` (`feedState`) from `CONFIRMED_FEED_INTERRUPTION` (`STALE`), **though witness confirmation does not auto-trigger resubscribe**. Exness has static 10s `QUIET` / 30s `STALE` thresholds (`exness/live.py:803-808`), zero market-hours session callers (`set_instrument_session_status` at `703-705` has 0 callers). FYERS and Deribit have zero quiet-vs-failed logic.
4. **Messages arriving without trades:** **Blind spot on Binance** (`binance/ws.py:1880-1884` takes `max(trade, depth, kline)`, so `@depth`/`@kline` keep-alives hide dead `@trade`), **FYERS** (0-vol index ticks update `_last_trade_at_ms`), and **Deribit** (no trade watchdog).
5. **Messages arriving without order-book updates:** Only evaluated lazily on `InstrumentOrderBook.to_view()` (15s timeout, `orderbook_engine.py:40,1077-1083`); no background OB staleness alert.
6. **Backend ingesting but not broadcasting / Frontend stalled (`HIGH`):** `StreamReconnectBanner` (`CandlestickChartWorkspace.tsx:379-381`) renders only for `RECONNECTING` / `ERROR` (hidden for `DISCONNECTED` or silent stalls); `OhlcHeader.tsx:286-319` shows `"Market is open"` from wall-clock schedule (`marketHours.ts`) even when WS is dead/disconnected; frontend never reads `feedHealth`.
7. **Stale Threshold Configurability (`MEDIUM`):** Hardcoded global/adapter timeouts (`60s`/`30s` Binance, `30s` Exness, `35s` FYERS/Deribit, `15s` OB) — **no per-provider or per-instrument/asset-class configuration**.

---

## 2. Objective G — Backpressure, Priority & Electron Supervision Audit

### 2.1 Wave 1 Dual-Lane Queues & Priority Findings (`backend/app/ws/__init__.py`)
- **Preserved Wave 1 Core:** `ClientQueueView` (`ws/__init__.py:79-218`) isolates `CRITICAL` (`deque`) from `REPLACEABLE` (`OrderedDict` coalesced by `(event_type, target[, tf])`, preserving up to 64 `coalescedSeqs`), emits `ws_queue_overflow` with `missedSeqStart`/`missedSeqEnd` & `criticalDropped`, maintains 512-event `_replay_buffer` for `resume`, and isolates slow clients per-writer task (`send_timeout_sec = 2.0`).
- **Remaining Gaps & Defects:**
  - **`MEDIUM` — Priority Over-Classification & Latency Under Quad-Chart Burst:** Classifying `live_trade_update` and `live_footprint_update` as `CRITICAL` (`ws/__init__.py:36-37`) filled `_replay_buffer` to `512` and contributed to **`682.42 IPC msgs/sec` -> `409 ms` p95 delivery / `18.89 FPS`** during multi-instrument `4x` bursts (`wave3_objh_baseline.json`), without downstream coalescing or subscription filtering per active view.
  - **`LOW` — Coalesced vs Dropped Metrics Conflation:** `ws/__init__.py:519-522` increments `_dropped_messages_total` & `_client_drop_counts` whenever coalescing returns `dropped=1` (directly observed in `wave3_objh_baseline.json`: `droppedMessagesTotal: 1, coalescedMessagesTotal: 1`).
  - **`MEDIUM` — Missing Ingress Queues & Byte Budgets:** `deribit/ws.py:154-233` and `fyers/live.py:512-519` process frames inline inside WS read loops with zero ingress queueing and zero `byte_budget.py` integration. `ws/__init__.py` also lacks `byte_budget.py` bounds on large OB/heatmap payloads. `binance/ws.py:1975` spawns an untracked `create_task` per dropped overflow message instead of Exness's bounded `_overflow_queue` (`exness/live.py:387`).
  - **`MEDIUM` — Renderer Ignores Overflow Notices:** No `src/` handler consumes `ws_queue_overflow`, `ws_sequence_gap`, or `ws_recovery_required`.

### 2.2 Critical Electron Backend Supervisor Defects (`electron/backend-supervisor.ts`)
1. **`HIGH` — `ws_queue_overflow` Replay Cursor Clobbered Before `resume` (`backend-supervisor.ts:1975-1985`):** Line `1976` sets `this.lastWsSeq = incomingSeq` (the overflow notice's *new* `seq`) **before** line `1979-1984` sends `{ type: 'resume', lastSeq: this.lastWsSeq }`. Thus Electron asks the backend to resume *after* the overflow notice, replaying **0** missed critical events instead of `missedSeqStart..missedSeqEnd`!
2. **`HIGH` — Premature Alert Ack Before Renderer Delivery (`backend-supervisor.ts:1987-1999`, `scanner/alert_engine.py:170-188`):** `BackendSupervisor` auto-replies `alert_delivery_ack` directly on `localWs.onmessage`, marking the alert `DELIVERED` in SQLite even if the renderer UI hasn't mounted, is reloading, or drops the IPC event.
3. **`HIGH` — No Main-Process Backend Health Timer or Auto-Restart (`backend-supervisor.ts:300-310,365-428`, `App.tsx:512-515`):** Backend health checks depend solely on the renderer polling `system:get-status` every 15s (which pauses when `document.hidden`), and `child.on('exit')` sets `DISCONNECTED` without triggering `restart()`.
4. **`LOW` — No `localWs` Application Heartbeat:** `connectLocalWebSocket()` (`backend-supervisor.ts:1917-2055`) sends no periodic `ping` to detect stalled half-open local WS connections.
