# ISTS-2.2 — Bounded Queue Overflow Protection & Data Integrity Remediation Design

**Project:** Insiderview Desktop  
**Path:** `E:\Insiderview-Desktop`  
**Phase:** Phase 2 — Data Integrity (Weight: 14.00%)  
**Mode:** XS / READ-ONLY DESIGN (No Implementation, Zero Source Edits)  
**Baseline Git Commit:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373` (`master`)  
**Current Stabilization Progress:** 11.00% (Locked)  
**Development Baseline:** 46.00% (Strictly Separate & Locked)  
**Design Document ID:** `ISTS-DESIGN-2.2-001`  

---

## 1. Executive Recommendation

This design establishes a mathematically robust, memory-bounded architecture to eliminate silent trade loss and prevent corrupted market data from being falsely presented as complete.

### Core Recommendation: Hybrid "Isolated Intake + Out-of-Band Control + Orthogonal State" Architecture

We recommend a 4-pillar remediation architecture:

1. **Per-Instrument Ingestion Partitioning & Bounded Batch Draining:**
   Replace the monolithic multi-tenant `_raw_queue` in `coindcx_ws.py` with per-instrument isolated queues (`_instrument_queues: dict[str, asyncio.Queue]`), coupled with chunked batch draining (`drain_batch()` up to 64 items per event-loop tick). This eliminates cross-instrument starvation (e.g., a BTC_USDT burst cannot drop trades on ETH_USDT or SOL_USDT) and reduces asyncio context-switch thrashing during market surges.
2. **Out-of-Band (OOB) Control Path for Overflow Events:**
   When an instrument queue reaches capacity, the evicted item is popped and inspected. Overflow signals are **never** enqueued into the congested data queue. Instead, an explicit `MarketDataOverflowEvent` is dispatched immediately via a dedicated, bounded control callback (`on_overflow_callback`) with coalescing windows to ensure zero memory expansion under sustained overload.
3. **Orthogonal Separation of Temporal Finality and Data Integrity:**
   Decouple the bar lifecycle (`FORMING` vs `CLOSED`) from data quality (`VERIFIED_COMPLETE`, `DEGRADED_OVERFLOW`, `DEGRADED_DISCONNECT_GAP`, `RECONCILED_OHLCV_ONLY`). A bar whose wall-clock period has elapsed is marked `lifecycle_status = "CLOSED"`, but if any dropped ticks occurred within its window, it is permanently marked `integrity_status = "DEGRADED_OVERFLOW"` with `has_missing_data = True` and `is_complete = False`.
4. **Honest Reconciliation Boundaries:**
   Because CoinDCX public WebSocket feeds provide no exchange trade sequence numbers ($S_{n+1} = S_n + 1$) and REST trade endpoints are limited to 500 spot / 30 futures trades, tick-level order flow (Bid volume, Ask volume, Delta, Footprint clusters, Trade counts) is **mathematically unrecoverable** once dropped ticks roll out of the shallow REST buffer. Our design reconciles candle OHLCV totals from historical REST data while strictly preserving the `integrity_status = "RECONCILED_OHLCV_ONLY"` marker so algorithms and traders are never deceived.

---

## 2. Verified Current Architecture

The following details reflect the exact codebase state at baseline commit `b9375ab` across the 6 inspected files:

### 2.1 Queue Ownership, Capacity, and Lifetime

| Adapter Class | File Location | Queue Attribute | Capacity (`maxsize`) | Scope / Lifetime |
| :--- | :--- | :--- | :--- | :--- |
| `CoinDCXBaseWebSocketAdapter` (Base for Spot & Futures) | `backend/app/market_data/coindcx_ws.py:331` | `self._raw_queue` | `max_queue_size` (default: **2000**) | Instantiated in `__init__`. **Shared across ALL active subscriptions** for that adapter. Cleared only on complete reconnect. |
| `CoinDCXSpotWebSocketAdapter` | `backend/app/market_data/coindcx_ws.py:662` | Inherited from base | 2000 | Singleton per `MarketDataService`. Shared across all Spot pairs (`{pair}@trades`). |
| `CoinDCXFuturesWebSocketAdapter` | `backend/app/market_data/coindcx_ws.py:676` | Inherited from base | 2000 | Singleton per `MarketDataService`. Shared across all Futures contracts (`{pair}@trades-futures`). |
| `ExnessLiveMarketData` | `backend/app/market_data/exness/live.py:52` | `self._quote_queue` | `max_quote_queue_size` (default: **2000**) | Singleton in `ExnessProvider`. Handles synthetic bid/ask quotes (`volumeAvailable = False`). |

### 2.2 Event Parsing and Channel-to-Instrument Mapping
- In `coindcx_ws.py` (lines 323–326):
  `self._subscriptions: dict[str, ActiveSubscription]` is keyed by `instrument_id.upper()`.
  `self._channel_to_instrument: dict[str, str]` maps `channel_name.strip()` and `depth_channel_name.strip()` back to `instrument_id`.
- In `_run_active_session` (lines 649–660):
  Engine.IO frames are parsed by `parse_engineio_frame(raw)`.
  When `ftype == "sio_event"`, payload is unpacked into `(ev_name, ev_payload)` where `ev_name` is typically the channel name (e.g., `"B-BTC_USDT@trades"`).
- In `_enqueue_event` (lines 378–391):
  `(event_name, event_payload, recv_ms)` is placed onto `self._raw_queue`.

### 2.3 Exact Drop-Oldest and Queue-Consumption Behavior
In `coindcx_ws.py` lines 378–391:
```python
def _enqueue_event(self, event_name: str, event_payload: Any, recv_ms: int) -> None:
    if self._raw_queue.full():
        try:
            self._raw_queue.get_nowait()
            self._raw_queue.task_done()
            self._dropped_messages_count += 1
        except asyncio.QueueEmpty:
            pass
    try:
        self._raw_queue.put_nowait((event_name, event_payload, recv_ms))
    except asyncio.QueueFull:
        self._dropped_messages_count += 1
```
- **Eviction:** When 2000 items accumulate, `_raw_queue.get_nowait()` removes the **oldest unconsumed item** at the front of the queue and immediately discards the returned tuple.
- **Consumption:** `_consume_queue_loop()` sequentially awaits `self._raw_queue.get()`, calls `self._process_event(ev_name, ev_payload, recv_ms)`, and calls `self._raw_queue.task_done()`.
- **Existing Logging & Counters:**
  - `self._dropped_messages_count` is incremented.
  - Exposed via `get_status() -> AdapterConnectionStatus.dropped_messages_count`.
  - **Zero logging occurs at the moment of dropping.** No logger call exists in `_enqueue_event`.
  - **Zero signals or gap events are placed on the queue or sent downstream.**

### 2.4 Downstream Processing Order
In `MarketDataService._on_live_trade` (`backend/app/market_data/__init__.py:1652–1700`):
1. `updates = self.candle_engine.apply_trade(trade)`: Forming/completed candles updated.
2. `await self._persist_and_broadcast_candle_update(upd)`: Persists completed candles to SQLite WAL and broadcasts via WebSocket.
3. `fp_updates = self.footprint_engine.apply_trade(trade)`: Applies trade to footprint price clusters.
4. `self._schedule_footprint_flush()`: Batches footprint cluster writes (250ms debounce or 64 dirty clusters).
5. `self.timesales_store.record_trade(trade)`: Appends to Time & Sales ring buffer.
6. Broadcasts `live_footprint_update` and `live_trade_update` to Electron renderer.

### 2.5 Footprint Bucket Identity and Completeness Handling
In `footprint_engine.py`:
- Bucket key: `(instrument_id.upper(), timeframe, candle_open_ms)`.
- Default state on bucket instantiation (lines 142–155):
  `completeness_status = "COMPLETE_LIVE"`, `is_complete = True`, `has_missing_data = False`.
- `mark_reconnect_gap(...)` (lines 485–508):
  Called **only** from `MarketDataService._on_ws_reconnected` when an actual TCP socket reconnect occurs. It walks buckets intersecting `[disconnect_start_ms, reconnect_end_ms]` and sets:
  `bucket.has_missing_data = True`, `bucket.completeness_status = "PARTIAL_RECONNECT_GAP"`, `bucket.is_complete = False`.
  **It is never called during queue overflow while the socket remains connected.**

---

## 3. Confirmed vs Unverified ISTS-2.1 Findings

To maintain absolute technical precision, we audit all findings from ISTS-2.1 against the source code:

| Finding ID | ISTS-2.1 Claim | Source Verification Status | Source Reference & Notes |
| :--- | :--- | :--- | :--- |
| **CF-01** | `_raw_queue` capacity is 2000 and shared across all active subscriptions on that adapter. | **CONFIRMED** | `coindcx_ws.py:331` (`max_queue_size=2000`). Subscriptions append to `self._subscriptions`, all events feed `self._raw_queue`. |
| **CF-02** | Eviction pops the oldest unconsumed item and discards it without logging or downstream signaling. | **CONFIRMED** | `coindcx_ws.py:381–386`. `self._raw_queue.get_nowait()` is executed with return value discarded; only `_dropped_messages_count` increments. |
| **CF-03** | Footprint buckets maintain `completeness_status = "COMPLETE_LIVE"` during queue drops. | **CONFIRMED** | `footprint_engine.py:145–155`. Default is `"COMPLETE_LIVE"`. `apply_trade()` has no gap awareness. |
| **CF-04** | Exness Forex live quotes are isolated from CoinDCX crypto trades. | **CONFIRMED** | `exness/live.py:52–54`. Handled in separate `_quote_queue`, `volumeAvailable = False`, bypasses footprint engine. |
| **CF-05** | CoinDCX REST recent trades cannot guarantee microsecond tick gap recovery. | **CONFIRMED** | `footprint_engine.py:630–637, 698–733`. Spot returns $\le 500$ trades; Futures returns $\le 30$ trades. No sequence numbers. |
| **UV-01** | Claim that dropping oldest item produces an "80% scheduling latency reduction" if batched. | **UNVERIFIED AS MEASURED FACT** | 80% was an architectural estimate from literature, not an empirical benchmark on this specific Windows Python environment. Must be treated as an unverified performance hypothesis until benchmarked in Phase 4. |
| **UV-02** | Assumption that `event_name` in `_enqueue_event` always resolves to a valid instrument. | **PARTIALLY REFUTED** | If the dropped event is a system ping, handshake, or unmapped room event, `_channel_to_instrument.get(event_name)` returns `None`. The design must handle unattributed dropped events explicitly. |

---

## 4. Explicit Overflow Event Contract

### 4.1 The Core Delivery Rule: Out-of-Band (OOB) Control Path

> [!CRITICAL]
> **Zero In-Band Contamination:** Under NO circumstances should an overflow notification be placed into the congested data queue. When `_raw_queue` is full, pushing onto it would either deadlock, drop another trade, or be delayed behind 2,000 stale items.
>
> The overflow event MUST be dispatched via an immediate, synchronous or dedicated out-of-band callback:
> `self.on_overflow_callback(overflow_event)`

### 4.2 Proposed Schema: `MarketDataOverflowEvent`

```python
# Proposed in backend/app/market_data/events.py
from dataclasses import dataclass, field
from typing import Literal

@dataclass(frozen=True)
class MarketDataOverflowEvent:
    """Explicit out-of-band diagnostic event emitted immediately upon bounded queue overflow."""
    
    # Provider & Transport Identity
    provider: Literal["COINDCX", "BINANCE", "EXNESS_API"]
    product_type: Literal["SPOT", "FUTURES", "FOREX"]
    adapter_id: str                          # e.g., "COINDCX_SPOT_WS_0"
    
    # Detection & Temporal Attribution
    detection_timestamp_ms: int              # Epoch ms when get_nowait() was forced
    dropped_recv_timestamp_ms: int | None    # recv_ms of the popped item (if extractable)
    
    # Event & Instrument Attribution
    raw_event_name: str | None               # e.g., "B-BTC_USDT@trades"
    instrument_id: str | None                # e.g., "COINDCX:BTC_USDT" (None if unattributed)
    is_attribution_reliable: bool            # True if instrument_id is confirmed from channel map
    
    # Queue Metrics
    queue_capacity: int                      # Configured maxsize (e.g., 2000)
    queue_occupancy_at_drop: int             # Queue depth when drop occurred (2000)
    consecutive_drop_count: int              # Number of contiguous items evicted in this burst
    
    # Affected Time Interval Window
    interval_start_ms: int | None            # Earliest timestamp in dropped chunk
    interval_end_ms: int                     # Latest timestamp (detection_timestamp_ms)
    
    # Diagnostic Context
    details: dict[str, str | int | float] = field(default_factory=dict)
```

### 4.3 Handling Dropped Events with Unknown Attribution
When `self._raw_queue.get_nowait()` evicts an item:
```python
popped_item = self._raw_queue.get_nowait()
ev_name, ev_payload, recv_ms = popped_item if isinstance(popped_item, tuple) and len(popped_item) == 3 else (None, None, None)
```
1. **Case A — Attributed:** `ev_name` matches an entry in `self._channel_to_instrument`.
   - `instrument_id = self._channel_to_instrument[ev_name]`
   - `is_attribution_reliable = True`
   - Dispatched to the specific instrument's footprint engine and candle engine.
2. **Case B — Unattributed:** `ev_name` is missing, unmapped, or a connection frame.
   - `instrument_id = None`
   - `is_attribution_reliable = False`
   - **System Policy:** The overflow is marked as **GLOBAL TO ADAPTER**.
   - Because `_raw_queue` is shared, all instruments actively subscribed on that adapter at `detection_timestamp_ms` MUST receive a conservative notification that unverified data loss may have affected their forming buckets.

### 4.4 Repeated Overflow Rate-Limiting & Memory Bound
To prevent a high-frequency cascade from creating millions of event objects:
- An adapter maintains an `OverflowThrottleState`:
  - `_last_overflow_emit_mono: float = 0.0`
  - `_pending_coalesced_drops: int = 0`
  - `_burst_start_ms: int = 0`
- **Coalescing Rule:**
  - The first drop in a burst emits an immediate `MarketDataOverflowEvent` with `consecutive_drop_count = 1`.
  - Subsequent drops within a `50ms` window increment `_pending_coalesced_drops`.
  - At the end of the 50ms window (or on the next successful queue consumption), a single coalesced update is dispatched reporting the total dropped count and time window `[burst_start_ms, now_ms]`.
  - Memory consumption is strictly $O(1)$.

---

## 5. Footprint and Candle Data-Quality State Machine

### 5.1 Decoupling Finality from Quality
A major design requirement is keeping **temporal finality** orthogonal to **data integrity**:

```
                       ┌──────────────────────────────────────────────┐
                       │              BAR LIFECYCLE                   │
                       │   FORMING ─────────────► CLOSED (Finalized)  │
                       └──────────────────────────────────────────────┘
                                              ▲
                                              │ (Orthogonal Axes)
                                              ▼
┌─────────────────────────────────────────────────────────────────────────────────────────────────┐
│                                       DATA INTEGRITY                                            │
│  VERIFIED_COMPLETE ───► DEGRADED_OVERFLOW ───► RECONCILING ───► RECONCILED_OHLCV_ONLY           │
│           │                     │                                         │                     │
│           ▼                     ▼                                         ▼                     │
│   (is_complete=True)   (is_complete=False)                       (is_complete=False)            │
│  (has_missing=False)   (has_missing=True)                        (has_missing=True)             │
│                         (delta unverified)                        (volume OK, delta unverified) │
└─────────────────────────────────────────────────────────────────────────────────────────────────┘
```

### 5.2 Independent State Definitions

#### Axis 1: `lifecycle_status` (Temporal Finality)
- `FORMING`: The bar's time interval $[t_{\text{start}}, t_{\text{end}})$ is currently active in wall-clock time. Live trades continue to mutate OHLC, volume, delta, and clusters.
- `CLOSED`: Wall-clock time has advanced past $t_{\text{end}}$. No new live trades will ever be accepted into this bar.

#### Axis 2: `integrity_status` (Mathematical Truth)
- `VERIFIED_COMPLETE`: All expected trade ticks were received without queue drops or transport disconnections.
- `DEGRADED_OVERFLOW`: One or more ticks within this bar's interval were dropped by queue overflow. Tick count, volume, delta, and price clusters are strictly incomplete.
- `DEGRADED_DISCONNECT_GAP`: An in-flight network disconnection spanned part of this bar.
- `DEGRADED_UNKNOWN_ATTRIBUTION`: A global queue overflow occurred on the shared adapter; tick completeness cannot be mathematically proven.
- `RECONCILED_OHLCV_ONLY`: Candle OHLC and total volume were reconciled from official exchange historical REST candles, but microsecond bid/ask tick clusters and delta could not be recovered.

#### Axis 3: `is_complete` and Downstream Dependencies
- In `backend/app/db/models.py`, `is_complete: bool` is a boolean flag persisted in SQLite.
- Existing frontend charts inspect `is_complete` and `hasIncompleteVolume` to draw dotted visual boundaries or display warning badges.
- **Rule:** A closed bar with `integrity_status = "DEGRADED_OVERFLOW"` MUST maintain `is_complete = False` and `has_missing_data = True`. Closing the bar must **never** flip `is_complete` to `True`.

### 5.3 Complete State Transition Matrix

| Current State | Trigger Event | Next Lifecycle | Next Integrity Status | `is_complete` | `has_missing_data` | Downstream Presentation |
| :--- | :--- | :--- | :--- | :---: | :---: | :--- |
| `FORMING` / `VERIFIED_COMPLETE` | Normal trade arrival within $[t_{\text{start}}, t_{\text{end}})$ | `FORMING` | `VERIFIED_COMPLETE` | `True` | `False` | Real-time forming candle; solid borders. |
| `FORMING` / `VERIFIED_COMPLETE` | Clock crosses $t_{\text{end}}$ without drops | `CLOSED` | `VERIFIED_COMPLETE` | `True` | `False` | Finalized verified bar; cached & persisted. |
| `FORMING` / `VERIFIED_COMPLETE` | Attributed Overflow Event on this instrument in $[t_{\text{start}}, t_{\text{end}})$ | `FORMING` | `DEGRADED_OVERFLOW` | `False` | `True` | Amber badge in UI; delta flagged "UNVERIFIED". |
| `FORMING` / `DEGRADED_OVERFLOW` | Clock crosses $t_{\text{end}}$ | `CLOSED` | `DEGRADED_OVERFLOW` | `False` | `True` | Finalized bar marked incomplete; SQLite stores `is_complete=0`. |
| `CLOSED` / `VERIFIED_COMPLETE` | Overflow event arrives with timestamp inside past closed bar | `CLOSED` | `DEGRADED_OVERFLOW` | `False` | `True` | Database update; UI bar retroactively tagged incomplete. |
| `FORMING` / `VERIFIED_COMPLETE` | Unattributed Global Overflow on adapter | `FORMING` | `DEGRADED_UNKNOWN_ATTRIBUTION` | `False` | `True` | Conservative degradation; warning badge. |
| `CLOSED` / `DEGRADED_OVERFLOW` | REST historical candle backfill succeeds | `CLOSED` | `RECONCILED_OHLCV_ONLY` | `False` (Volume reconciled, delta unverified) | `True` (Delta/Footprint missing) | OHLCV matches exchange; footprint cluster shows "DELTA ESTIMATE ONLY". |
| `CLOSED` / `DEGRADED_OVERFLOW` | REST backfill fails or endpoint unavailable | `CLOSED` | `DEGRADED_OVERFLOW` | `False` | `True` | Permanent degradation badge retained. |

---

## 6. Comparison of Remediation Options

| Evaluation Dimension | Option A: Bounded Batch Draining | Option B: Per-Instrument Queues | Option C: Explicit OOB Overflow Signaling | Option D: High-Watermark TCP Backpressure | Option E: Combined Architecture (RECOMMENDED) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Primary Benefit** | Drastically reduces asyncio context switching during bursts. | Eliminates cross-instrument starvation; BTC surge cannot drop ETH. | Guarantees zero silent loss; UI/DB always know data is degraded. | Halts application memory growth by pausing socket reads. | Maximizes throughput, enforces fairness, and guarantees data integrity. |
| **Failure Modes & Limitations** | Does not prevent drop if consumer is blocked on disk/DB I/O. | Increases memory footprint proportional to active subscriptions ($N \times K$). | Does not prevent loss; only reports loss accurately. | TCP window pauses can cause WebSocket ping timeouts & socket disconnect. | Moderate code refactoring required across adapter and engines. |
| **Memory Implications** | Negligible; reuses single bounded buffer. | Bounded: $N_{\text{symbols}} \times 500$ entries. Max ~25MB for 50 pairs. | $O(1)$ memory; coalesced event throttle prevents flood. | Zero extra memory. | Strictly bounded: $N_{\text{symbols}} \times 500$ queue + $O(1)$ control. Total $< 30\text{MB}$. |
| **Fairness Across Instruments** | Poor (FIFO shared across all symbols). | **Optimal** (Round-robin servicing of per-instrument queues). | N/A (Diagnostic only). | Poor (Pauses entire socket for all pairs). | **Optimal** (Isolated queues + round-robin scheduler). |
| **Implementation Complexity** | Low (Modifies `_consume_queue_loop`). | Medium (Refactors `coindcx_ws.py` queues). | Low-Medium (Adds callback & state fields). | High (Complex async read pausing + ping watchdog). | Medium-High (Integrates Options A, B, and C). |
| **Required Regression Tests** | Batch size stress; queue drain latency. | Multi-symbol isolation; memory scaling under 50 pairs. | Out-of-band delivery; repeated burst coalescing. | Stale connection timeout vs backpressure pause. | Comprehensive matrix (12 automated test cases). |

### Justification for Selected Architecture (Option E):
1. **Why not Option D alone?** TCP backpressure does not guarantee zero data loss. Exchange WebSocket servers (including CoinDCX/Socket.IO) drop connections or drop frames at their outbound edge if the TCP window shrinks for more than a few seconds. Furthermore, pausing socket reads risks missing Engine.IO heartbeats (`"2"` ping / `"3"` pong), triggering false stale disconnects.
2. **Why not Option A alone?** Batch draining makes consumption faster, but if a sustained burst exceeds processing capacity, the single shared queue still evicts trades, causing cross-symbol contamination.
3. **The Recommended Synthesis:**
   - **Option B (Per-Instrument Queues)** guarantees that high-volume instruments cannot starve low-volume instruments.
   - **Option A (Batch Draining)** ensures high consumption throughput.
   - **Option C (OOB Signaling)** guarantees that whenever an individual instrument queue does overflow, downstream engines and UI are explicitly notified, preserving mathematical truth.

---

## 7. Recovery and Reconciliation Boundaries

### 7.1 What Can and Cannot Be Recovered

| Order Flow Metric | REST Trade History Backfill | REST Historical Candlestick Backfill | Recovery Feasibility | Technical Limitation |
| :--- | :--- | :--- | :--- | :--- |
| **OHLC Prices** | Partial | **Full** | **100% Recoverable** | Exchange REST candlesticks (`/market_data/candlesticks`) provide verified matching-engine OHLC. |
| **Candle Traded Volume** | Partial | **Full** | **100% Recoverable** | Total traded volume is officially recorded in exchange candle bars. |
| **Footprint Price Clusters** | Partial ($\le 500$ trades) | None | **STRICTLY UNRECOVERABLE for older gaps** | REST trade endpoint returns at most 500 trades for Spot, 30 for Futures. Historical ticks outside this buffer are permanently gone. |
| **Bid / Ask Volume Attribution** | Partial ($\le 500$ trades) | None | **STRICTLY UNRECOVERABLE for older gaps** | Depends on microsecond maker flag ($m$) on every individual tick. Cannot be synthesized without the ticks. |
| **Candle Delta ($\Delta = V_A - V_B$)** | Partial ($\le 500$ trades) | None | **STRICTLY UNRECOVERABLE for older gaps** | Delta requires exact aggressive side attribution for 100% of ticks. Missing even 5% of ticks invalidates delta. |
| **Trade Counts** | Partial | None | **STRICTLY UNRECOVERABLE for older gaps** | Cannot know exact number of trades that made up the candle. |

### 7.2 Strict Rule Against Inventing Sequence Numbers
CoinDCX public WebSocket frames do not include exchange-assigned monotonic sequence numbers.
- **We must NEVER fabricate synthetic sequence numbers to imply exchange-level gap detection.**
- Gap detection must rely strictly on:
  1. Internal queue drop counts (`consecutive_drop_count > 0`).
  2. Disconnection intervals (`[last_disconnect_ms, reconnect_ms]`).
  3. Time-boundary gap checks in `aggregator.py` (`detect_missing_intervals`).

### 7.3 Concurrency Control: Live Ingestion vs REST Reconciliation
When reconciling a degraded closed bar using historical REST candles:
1. **Race Condition Prevention:** REST reconciliation must only target bars where `lifecycle_status == "CLOSED"` ($t_{\text{end}} < \text{now}_{\text{ms}} - \text{buffer}$). Live trades for the current `FORMING` bar must never be overwritten by REST backfill.
2. **Deduplication:** When recent trades are fetched from REST (`fetch_coindcx_recent_trades`), every trade is passed through `LiveTradeProcessor._dedup_by_instrument` (LRU size 4096). Trades already processed via WebSocket are discarded by their deterministic fingerprint (`{instrument_id}:det:{ts}:{p}:{q}:{m}:{rt}`).
3. **No Double Counting:** Reconciling volume on a closed bar replaces the volume total with the exchange candle volume, rather than adding to it:
   $$\text{bucket.total\_volume} = \text{rest\_candle.volume}$$
   while setting `bucket.integrity_status = "RECONCILED_OHLCV_ONLY"`.

---

## 8. Bounded Resource and Performance Requirements

### 8.1 Memory Bounds
To guarantee that the remediation never causes memory leaks or unbounded growth:

1. **Per-Instrument Queue Size:**
   - Default capacity: `max_instrument_queue_size = 500` items per instrument.
   - For an active workspace with 20 subscribed instruments:
     $$20 \times 500 = 10,000 \text{ total queued messages max}$$
   - At ~250 bytes per raw message tuple:
     $$\text{Total Queue Memory} \approx 2.5 \text{ MB}$$
2. **Max Active Queues:**
   - Hard cap: `max_active_instrument_queues = 64`. Any attempt to subscribe beyond 64 instruments is rejected with a descriptive error.
3. **Diagnostic Ring Buffers:**
   - Overflow event history is capped at `max_overflow_history = 100` events per adapter using `collections.deque(maxlen=100)`.
4. **LRU Deduplication:**
   - Retained at existing verified limit: 4096 trade signatures per instrument (`trade_processor.py:65`).

### 8.2 Round-Robin Multi-Instrument Fairness
To prevent a single volatile symbol (e.g., BTC_USDT) from monopolizing event-loop time:
- In `_consume_queue_loop()`, the consumer iterates over active instrument queues using a round-robin scheduler:
  ```python
  # Batch-drain up to 16 items per instrument, then advance to next instrument
  for instrument_id, q in list(self._instrument_queues.items()):
      drained = 0
      while not q.empty() and drained < 16:
          item = q.get_nowait()
          # process item...
          drained += 1
  ```
- This ensures 100% fair CPU scheduling across all subscribed pairs regardless of relative tick velocity.

---

## 9. Regression Test Matrix

The following 12 test specifications define the required verification harness for Phase 9 testing. (DESIGN ONLY — No tests are executed in this turn.)

| Test ID | Test Name | Setup | Action | Expected Result | Assertion |
| :---: | :--- | :--- | :--- | :--- | :--- |
| **TC-01** | Queue Capacity Saturation | Create mock adapter with `max_queue_size = 10`. Block consumer. | Enqueue 15 synthetic trade frames. | First 5 trades are evicted; queue holds exactly 10 trades. | `q.qsize() == 10 and dropped_count == 5` |
| **TC-02** | OOB Overflow Delivery | Register `on_overflow_callback` mock. Fill queue to max. | Enqueue 1 additional trade frame. | Callback is invoked immediately out-of-band with `MarketDataOverflowEvent`. | `mock_cb.assert_called_once()` with `consecutive_drop_count == 1` |
| **TC-03** | Zero In-Band Contamination | Queue full of trade frames. Dispatch overflow. | Inspect items inside the data queue. | Queue contains ONLY valid trade frames; zero diagnostic objects inside data queue. | `all(isinstance(x, tuple) and x[0] != "OVERFLOW" for x in q_items)` |
| **TC-04** | Multi-Symbol Isolation | Subscribed to BTC_USDT and ETH_USDT. Per-instrument queues active. | Flood BTC_USDT with 2,000 frames; send 5 frames to ETH_USDT. | BTC drops overflow frames; ETH queue retains all 5 frames with 0 drops. | `eth_drops == 0 and eth_processed == 5` |
| **TC-05** | Unknown Symbol Attribution | Enqueue 20 frames with unmapped channel name on full queue. | Trigger eviction. | Emits event with `instrument_id is None` and `is_attribution_reliable == False`. | `ev.is_attribution_reliable is False` |
| **TC-06** | Spot vs Futures Isolation | Both adapters running concurrently. | Saturate Futures queue to overflow. | Spot adapter dropped count remains strictly 0; Spot queues unaffected. | `spot_adapter.dropped_messages == 0` |
| **TC-07** | Exness Forex Isolation | Exness provider running. | Saturate CoinDCX queues to overflow. | Exness quote processing, forming bars, and callbacks operate without latency or drops. | `exness.dropped_quotes == 0` |
| **TC-08** | Forming Footprint Degradation | Footprint bucket for BTC 1m is `FORMING`. | Dispatch `MarketDataOverflowEvent` for BTC during bucket interval. | Bucket state changes: `integrity_status = "DEGRADED_OVERFLOW"`, `is_complete = False`. | `bucket.has_missing_data is True and bucket.is_complete is False` |
| **TC-09** | Closed Bar Degradation Persistence | Bucket with overflow transitions from `FORMING` to `CLOSED`. | Advance mock clock past bucket end time. | Closed bucket maintains `is_complete = False` and `integrity_status = "DEGRADED_OVERFLOW"`. | `closed_bucket.is_complete is False` (Never flips to True) |
| **TC-10** | REST Volume Reconciliation | Closed bucket has `DEGRADED_OVERFLOW` (volume 5.0). | Apply mock REST candle (volume 8.5, OHLC). | Volume updated to 8.5; status becomes `RECONCILED_OHLCV_ONLY`; delta remains unverified. | `bucket.total_volume == 8.5 and bucket.integrity_status == "RECONCILED_OHLCV_ONLY"` |
| **TC-11** | Overflow Burst Coalescing | Generate 500 drop events in 20ms burst. | Observe `on_overflow_callback` invocations. | Callback invoked $\le 3$ times; total dropped count equals 500. Memory remains bounded. | `call_count <= 3 and sum_dropped == 500` |
| **TC-12** | Reconnect Gap vs Queue Overflow | Bucket experiences both a 10s disconnect gap AND a subsequent queue overflow. | Query final bucket status. | Both gap causes are recorded in `missing_data_reasons` array. | `"QUEUE_OVERFLOW" in bucket.missing_reasons and "RECONNECT_GAP" in bucket.missing_reasons` |

---

## 10. Risk Register & Master Tracker Alignment

In strict compliance with stabilization rules, all existing risk IDs from `INSIDERVIEW_STABILIZATION_MASTER_TRACKER.md` (`RSK-01` to `RSK-08`) and the Phase 1 audit (`MD-01` to `MD-08`) are fully preserved with their historical statuses.

We propose the following **unique risk IDs** (`MD-09` through `MD-14`) to catalog the architectural vulnerabilities analyzed in this task:

| Unique Risk ID | Component | Vulnerability / Architectural Defect | Proposed Severity | Classification | Target Phase |
| :---: | :--- | :--- | :---: | :--- | :---: |
| **MD-09** | `coindcx_ws.py` | Multi-tenant single queue causes cross-instrument trade starvation during bursts. | **P1 (HIGH)** | **Confirmed Defect** | Phase 2 (Implementation) |
| **MD-10** | `coindcx_ws.py` | In-band drop mechanism has zero diagnostic visibility or warning logging. | **P1 (HIGH)** | **Confirmed Defect** | Phase 2 (Implementation) |
| **MD-11** | `footprint_engine.py` | Conflation of candle finality with data completeness (`is_complete=True` on incomplete bars). | **P0 (CRITICAL)** | **Confirmed Defect** | Phase 2 (Implementation) |
| **MD-12** | `footprint_engine.py` | Order flow delta and cluster POC irreversibly falsified when microsecond ticks are dropped. | **P1 (HIGH)** | **Confirmed Defect** | Phase 2 (Implementation) |
| **MD-13** | `candle_engine.py` | Drift between live formed tick volume and exchange REST matching-engine volume. | **P2 (MEDIUM)** | **Architectural Risk** | Phase 2 (Implementation) |
| **MD-14** | `trade_processor.py` | Inability to detect gaps in public feeds due to lack of exchange sequence numbers. | **P2 (MEDIUM)** | **Provider Constraint** | Phase 2 / Documentation |

---

## 11. Ordered Implementation Plan (Design Roadmap)

When Phase 2 implementation is authorized in subsequent engineering tasks, the changes must follow this exact dependency chain:

```
[Step 1: Event Schema & Control Contracts]
                  │
                  ▼
[Step 2: Footprint & Candle Orthogonal State Machine]
                  │
                  ▼
[Step 3: coindcx_ws.py Per-Instrument Queues & OOB Overflow Dispatch]
                  │
                  ▼
[Step 4: MarketDataService Wiring & SQLite Persistence Schema Update]
                  │
                  ▼
[Step 5: REST Reconciliation Pipeline Integration]
                  │
                  ▼
[Step 6: Frontend Data Quality Badging & Dotted Border Presentation]
```

### Task Breakdown:
1. **ISTS-2.3 (Prerequisite Contracts):** Define `MarketDataOverflowEvent` dataclass and extend `FootprintCandleStatusInput` / `CandleInput` with `integrity_status` and `missing_data_reasons` fields.
2. **ISTS-2.4 (Engine State Machine):** Update `FootprintAggregatorEngine` and `RealTimeCandleEngine` to support orthogonal `lifecycle_status` and `integrity_status` transitions.
3. **ISTS-2.5 (Ingestion Refactoring):** Refactor `CoinDCXBaseWebSocketAdapter` to use per-instrument queues, batch draining, and the out-of-band `on_overflow_callback`.
4. **ISTS-2.6 (Service Coordination & Persistence):** Connect `MarketDataService` to route overflow events into the engines and persist degraded statuses into SQLite WAL.
5. **ISTS-2.7 (REST Reconciliation):** Implement safe post-closure volume reconciliation while preserving delta degradation markers.

---

## 12. Explicit Unresolved Questions

The following engineering decisions require alignment before code implementation:

1. **Frontend Presentation of Incomplete Delta:**
   - *Question:* When a footprint bar has `integrity_status = "DEGRADED_OVERFLOW"`, should the UI:
     - (A) Display the calculated partial delta with an amber asterisk/badge (e.g., `Δ +14.2*`)?
     - (B) Completely hide numerical delta and display `Δ N/A` to prevent algorithmic misuse?
   - *Recommendation:* Option A with a tooltip explicitly explaining that $K$ trades were omitted due to high-throughput queue overflow.
2. **Global Unattributed Overflow Sensitivity:**
   - *Question:* When a queue drop occurs on an unmapped frame (unknown symbol), should ALL currently active instruments on that adapter be marked as degraded, or should it only be logged as a transport warning?
   - *Recommendation:* Conservative degradation: log a prominent warning, and mark active forming bars with `DEGRADED_UNKNOWN_ATTRIBUTION` to guarantee safety.
3. **SQLite Migration Scope:**
   - *Question:* Should existing historical SQLite database tables (`footprint_candle_statuses`) be altered to add `integrity_status VARCHAR(32)` via an `ALTER TABLE` migration, or should the status continue to be serialized inside the existing `completeness_status` column?
   - *Recommendation:* Utilize the existing `completeness_status` column in SQLite (which already supports strings like `"PARTIAL_RECONNECT_GAP"`), mapping the new values (`"DEGRADED_OVERFLOW"`, `"RECONCILED_OHLCV_ONLY"`) directly to avoid breaking schema migrations.

---

## 13. Stabilization Verification Status

- **Task ID:** ISTS-2.2
- **Mode:** READ-ONLY DESIGN
- **Source Modifications:** Exactly **0** source files modified.
- **Git Commit:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373` (`master` — untouched).
- **Stabilization Progress:** **11.00%** (Locked until formal review and acceptance of this design).
- **Development Baseline:** **46.00%** (Strictly separate & locked).

---
*End of ISTS-2.2 Technical Design Document.*