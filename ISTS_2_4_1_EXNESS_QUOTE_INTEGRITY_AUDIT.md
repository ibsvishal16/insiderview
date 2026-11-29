# ISTS-2.4.1 — Exness Live Quote Ingestion Integrity Audit

**Project:** Insiderview Desktop  
**Path:** `E:\Insiderview-Desktop`  
**Baseline Commit:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373`  
**Branch:** `master`  
**Phase:** Phase 2 — Data Integrity  
**Mode:** XS / READ-ONLY AUDIT  
**Development Baseline:** 46.00% — LOCKED  
**Current Stabilization Progress:** 11.00% — LOCKED  

---

## Executive Summary

This technical audit investigates the **Exness Official API** live quote ingestion pipeline within Insiderview Desktop. The audit was conducted in strictly read-only mode, evaluating the WebSocket connection lifecycle, quote event parsing, queue architecture, timestamp integrity, byte budgeting, persistence semantics, and test coverage.

While the CoinDCX pipeline has achieved bounded per-instrument isolation, byte budget accounting, and data-quality propagation through ISTS-2.3.1–2.3.3B, the Exness quote ingestion pipeline exhibits fundamental architectural gaps:
1. **Phantom Unconsumed Queue:** An `asyncio.Queue` of 2000 capacity is instantiated and filled, but has **no consumer worker**, creating a permanent memory leak.
2. **Dead Drop Counter:** Overflow drop handling in the phantom queue fails to increment the dropped message counter, reporting `droppedMessagesCount = 0` at all times.
3. **Forming Bar Price Corruption:** Quotes with out-of-order timestamps from past closed intervals update the active forming bar's `high`, `low`, and `close`, corrupting live candle integrity.
4. **Synchronous Frame Ingestion Blocking:** WebSocket message reception, quote normalization, forming bar aggregation, UI WebSocket broadcasting, and SQLite database commits execute synchronously in a single task, creating latency cascades and disconnect risks.
5. **Dead Stale Watchdog:** `stale_quote_timeout_sec` is defined in configuration but is entirely unreferenced in the runtime.
6. **Zero Byte-Budget Integration:** Exness operates outside the accepted `AggregateByteBudgetManager`, risking unmetered memory expansion.

---

## 1. Verified Architecture

The Exness integration is structured into five isolated modules under `backend/app/market_data/exness/`:

```
backend/app/market_data/exness/
├── auth.py          # Ed25519 request signing & credential lifecycle
├── config.py        # Pydantic BaseSettings with strict TLS/WSS URL validation
├── discovery.py     # Gateway discovery & instrument catalog management
├── live.py          # WebSocket quote streaming & forming candle aggregator
├── normalizer.py    # Symbol normalization, quote tick & OHLC envelope validation
└── provider.py      # Provider facade coordinating sub-services
```

### 1.1 Ingestion Flow
```mermaid
flowchart TD
    A["Exness WebSocket Gateway (wss://...)"] -->|"JSON Frame (ticks event)"| B["ExnessLiveMarketData._ws_loop()"]
    B -->|"process_raw_quote(dict)"| C["ExnessDataNormalizer.normalize_quote_tick()"]
    C -->|"ExnessQuoteTick (bid, ask, mid, spread)"| D["self._quote_queue.put_nowait() (PHANTOM QUEUE)"]
    C -->|"on_quote_callback"| E["MarketDataService._on_exness_quote()"]
    E -->|"WebSocket Broadcast"| F["UI Clients ('live_quote_update')"]
    C -->|"Forming Candle Math"| G["ExnessLiveMarketData._forming_bars"]
    G -->|"on_candle_callback"| H["MarketDataService._on_exness_candle()"]
    H -->|"isComplete == True"| I["DatabaseManager.insert_candle() (SQLite WAL)"]
    H -->|"Live Updates"| J["BoundedMarketCache & UI Broadcast"]
```

### 1.2 Authentication Lifecycle
- **Specification:** Exness Trader API requires Ed25519 digital signatures.
- **Implementation (`auth.py`):** Canonical JSON payload containing `api_key`, `idempotency_key`, `timestamp`, `sign_version: 1`, `method`, `path`, and `body_hash` (unpadded Base64URL of SHA-256).
- **Headers Generated:** `EXN-API-KEY`, `EXN-IDEMPOTENCY-KEY`, `EXN-TIMESTAMP`, `EXN-SIGN-VERSION`, `EXN-DATA`, `EXN-SIGN`.
- **Verdict:** Authentication implementation is cryptographically sound, verified by deterministic tests in `test_phase4_1_exness.py`.

---

## 2. Ingestion and Queue Audit

### 2.1 WebSocket Connection Lifecycle (`live.py`)
- **Connection Transport:** Uses `websockets.connect()` with `ping_interval=20`, `ping_timeout=10`, subprotocol `exness-ws-protocol`, and signed headers.
- **Subscription Protocol:** Subscribes via `{"id": "ticks-<sym>-1", "subscribe": {"event": "ticks", "instruments": ["<SYMBOL><SUFFIX>"]}}`.
- **Reconnection Logic:** Exponential backoff `delay = min(30.0, 1.5 ** min(reconnect_attempts, 6))` on connection drops.
- **Lifecycle Flaw:** During reconnect, existing subscriptions are re-sent, but **any quotes emitted by Exness during the disconnection window are permanently lost**. There are no exchange trade/quote sequence numbers to detect or quantify lost events.

### 2.2 The Phantom Queue Flaw (`live.py:72, 359-366`)
In `ExnessLiveMarketData.__init__`:
```python
self._quote_queue: asyncio.Queue[ExnessQuoteTick] = asyncio.Queue(
    maxsize=self.config.max_quote_queue_size  # default 2000
)
```
In `process_raw_quote`:
```python
try:
    self._quote_queue.put_nowait(quote)
except asyncio.QueueFull:
    try:
        self._quote_queue.get_nowait()
        self._quote_queue.put_nowait(quote)
    except Exception:
        pass
```
- **Audit Finding:** Across the entire repository, **there is not a single `await self._quote_queue.get()` call or background queue consumer task**.
- **Impact:**
  1. The queue immediately fills to 2000 quotes and stays full forever.
  2. Exactly 2000 `ExnessQuoteTick` instances remain pinned in memory without purpose.
  3. On every subsequent incoming quote, the queue performs an unnecessary `get_nowait()` (dropping the oldest unread quote) followed by `put_nowait(quote)`.
  4. Real quote processing is actually performed **inline and synchronously** in `process_raw_quote`.

### 2.3 Dead Dropped-Messages Counter (`live.py:71, 91`)
In `ExnessLiveMarketData.__init__`:
```python
self._dropped_count: int = 0
```
In `get_status()`:
```python
droppedMessagesCount=self._dropped_count
```
- **Audit Finding:** When `self._quote_queue` becomes full and drops quotes via `get_nowait()`, `self._dropped_count` is **never incremented**.
- **Impact:** `ExnessLiveStatus.droppedMessagesCount` reports `0` under all load conditions, giving operators and telemetry systems false confidence that zero messages were dropped.

### 2.4 Synchronous Frame Ingestion Blocking
The WebSocket receive loop runs:
```python
async for message in ws:
    data = json.loads(message)
    await self.process_raw_quote(data)
```
Within `process_raw_quote`:
1. `await self.on_quote_callback(quote)`: Invokes `MarketDataService._on_exness_quote()`, which executes `await self._runtime_ws_manager.broadcast("live_quote_update", ...)`.
2. `await self.on_candle_callback(dict(bar))`: Invokes `MarketDataService._on_exness_candle()`, which on completed candles executes `await self._runtime_db.insert_candle(..., upsert=True)`.
- **Audit Finding:** If UI WebSocket broadcast buffers are slow or SQLite WAL writes experience brief disk/lock latency, **the WebSocket reader is paused directly**. This causes the OS TCP receive window to close, leading Exness edge gateways to terminate the WebSocket for heartbeat/ping timeouts.

### 2.5 Multi-Symbol Starvation
- Exness streams all subscribed symbols over a single WebSocket connection.
- Because frames are ingested sequentially in a single task without per-instrument queues or fair schedulers, a high-frequency symbol (e.g. `XAUUSD` or `EURUSD` during news releases) saturates the loop, delaying the processing of other active symbols (e.g. `USDJPY`, `GBPUSD`).

---

## 3. Quote Data Integrity

### 3.1 Bid/Ask Contract Verification (`normalizer.py`)
`ExnessQuoteTick` model enforces:
- `bid > 0`, `ask > 0`, finite floats (`math.isfinite`).
- `ask >= bid`: Crossed quotes (`ask < bid`) are rejected with `ValueError`.
- `mid = (bid + ask) / 2.0`.
- `spread = ask - bid` (enforces `spread >= 0`).
- `volume = None`: Strictly enforced. Forex OTC quote feeds do not contain executed exchange volume.

### 3.2 Forming Bar Corruption by Out-of-Order Timestamps (`live.py:372-408`)
In `ExnessLiveMarketData.process_raw_quote()`:
```python
bucket_ms = compute_utc_bucket_start_ms(quote.timestamp_ms, tf)
series_key = (quote.instrument_id, tf)
existing = self._forming_bars.get(series_key)
if existing is None or int(existing["openTimeMs"]) < bucket_ms:
    # Open new forming bar or rollover
    ...
    self._forming_bars[series_key] = bar
else:
    existing["high"] = max(float(existing["high"]), quote.mid)
    existing["low"] = min(float(existing["low"]), quote.mid)
    existing["close"] = quote.mid
    existing["tickCount"] = int(existing.get("tickCount", 0)) + 1
```

- **Critical Flaw:**
  Suppose the current forming bar is for `12:05:00` (`existing["openTimeMs"] = 1700000300000`).
  An out-of-order network frame arrives with timestamp `12:04:58` (`bucket_ms = 1700000240000`).
  The check `int(existing["openTimeMs"]) < bucket_ms` is `False` (`1700000300000 < 1700000240000` is False).
  Execution falls into the `else` branch:
  `existing["high"] = max(..., quote.mid)`, `existing["low"] = min(...)`, `existing["close"] = quote.mid`.
- **Result:** **The price from a past, already-closed candle is injected into the active candle**, corrupting its High, Low, and Close prices!

### 3.3 Absence of Quote Deduplication
- Quotes are not checked against a recent ID/timestamp cache.
- Duplicate frames (e.g., retransmitted TCP segments parsed by the gateway) increment `tickCount` and recalculate OHLC, inflating tick volume.

### 3.4 Dead Stale-Quote Watchdog (`config.py:37`)
- `ExnessConfig.stale_quote_timeout_sec` defaults to `30.0` seconds.
- However, **no background watchdog task evaluates `datetime.now() - self._last_quote_at`**.
- If quotes freeze (weekend trading halt, upstream broker disconnect), the system continues reporting `state: "CONNECTED"`, `lastError: None`, without degrading candle status.

---

## 4. Byte Budget and Memory Architecture

### 4.1 Current Memory Consumption Profile
| Object Store | Location | Scope | Max Retention | Est. Memory |
|---|---|---|---|---|
| `_last_quotes` | `live.py:64` | In-memory dict | 1 quote per active symbol (≤ 32) | < 10 KB |
| `_forming_bars` | `live.py:65` | In-memory dict | 1 bar per `(symbol, timeframe)` | < 50 KB |
| `_quote_queue` | `live.py:72` | Unconsumed Queue | 2000 `ExnessQuoteTick` instances | ~1.2 MB |
| `_active_subscriptions`| `live.py:63` | In-memory set | Active subscription keys | < 5 KB |
| WebSocket Frame Buffer | CPython network | OS socket buffer | Unbounded if processing blocked | Dynamic (heap risk) |

### 4.2 Comparison with Accepted `AggregateByteBudgetManager` (ISTS-2.3.1)
| Feature | CoinDCX Ingestion (ISTS-2.3.2) | Exness Live Ingestion (`live.py`) |
|---|---|---|
| **Memory Reservation** | Mandatory `reserve()` before queue push | **None** (Bypasses budget entirely) |
| **Capacity Management** | Rejection if budget exceeded | Silent unconsumed queue drop |
| **Per-Instrument Queues** | Isolated queues per instrument | **Single shared phantom queue** |
| **Overflow Accounting** | Emits `CoinDCXOverflowEvent` | **No overflow event emitted** |
| **Data Quality Propagation**| Marks candle `DEGRADED_LOCAL_OVERFLOW` | **Unmarked (`EXNESS_API_LIVE_QUOTES`)** |
| **Consumer Decoupling** | Background async workers drain queues | **Inline synchronous execution in WS loop** |

---

## 5. Persistence and Recovery

### 5.1 Quote Tick Persistence
- **Audit Finding:** Raw quote ticks (`ExnessQuoteTick`) are **never persisted to SQLite**. There is no `quotes` or `forex_ticks` table in schema v4.
- Quotes exist exclusively in volatile memory and are broadcast over WebSocket to active frontend chart subscribers.
- **Restart Semantics:** On application restart, all tick history is lost. This is acceptable and consistent with standard charting software, provided candle data is intact.

### 5.2 Candle Persistence
- Only **completed** bars (`bar.get("isComplete") == True`) are persisted to SQLite `candles` table via `DatabaseManager.insert_candle(..., upsert=True)`.
- If the application crashes before a minute boundary, the in-flight forming bar (`_forming_bars`) is lost.
- On startup, `MarketDataService.subscribe_candle_stream()` calls `seed_forming_bar()` from the latest historical candle if available, preventing open price jumps.

### 5.3 Missing Quote Intervals & Backfill
- **Tick Backfill:** The official Exness REST API **does not support tick-level trade replay or quote history**. Only OHLC bars are available via `/candles`.
- **Candle Gap Detection:** `ExnessHistoricalCandles` detects interval gaps between historical bars using `detect_missing_intervals()`. However, intraday quote dropouts cannot be verified against exchange sequence numbers.

---

## 6. Forex-Specific Analytics Boundary

Exness operates on OTC Forex quotes rather than a centralized order-matching engine. The system enforces strict architectural boundaries:

1. **Volume Semantics:**
   - `ExnessQuoteTick.volume` is strictly `None`.
   - `ExnessHistoricalBar.volume_available` is `False`.
   - `coverage.volumeUnit` is `"Unavailable (Forex OTC Quotes)"`.
   - In SQLite `candles`, `volume` stores `0.0` or `tick_count` solely to satisfy `NOT NULL CHECK (volume >= 0)`.
2. **Exclusion from Footprint Engine:**
   - `FootprintAggregatorEngine` requires executed trades with maker/taker aggressor flags (`is_maker` / `is_buyer_maker`).
   - Quotes provide only Bid/Ask levels without execution attribution.
   - Therefore, Exness instruments **must never be registered with `FootprintAggregatorEngine`**.

---

## 7. Existing Test Coverage

Existing test files inspecting Exness:
- `backend/tests/test_phase4_1_exness.py` (531 lines)
- `backend/tests/test_exness_universal_candle_engine.py` (212 lines)
- `backend/tests/test_exness_catalog_categories.py` (81 lines)

### Coverage Matrix:
| Requirement | Existing Coverage | Status |
|---|---|---|
| Credentials Masking & Security | `test_exness_config_security_masking_and_url_validation` | **COVERED** |
| Ed25519 Request Signing | `test_exness_auth_missing_rejected_and_signed_lifecycle` | **COVERED** |
| Symbol Normalization & Crossed Quotes | `test_exness_symbol_identity_and_quote_normalization` | **COVERED** |
| Historical Candle Retrieval & Gaps | `test_exness_discovery_historical_candles_and_live_quote_isolation` | **COVERED** |
| Timeframe Mapping Matrix | `test_exness_native_and_aggregated_timeframe_matrix` | **COVERED** |
| Multi-Symbol Queue Starvation | None | **MISSING** |
| Out-of-Order Timestamp Handling | None | **MISSING (DEFECT UNTESTED)** |
| Stale Quote Detection Watchdog | None | **MISSING (DEFECT UNTESTED)** |
| Queue Overflow & Dropped Counters | None | **MISSING (DEFECT UNTESTED)** |
| Byte Budget Integration | None | **MISSING** |
| Disconnect Gap Data Quality | None | **MISSING** |
| Database Persistence Write Failure Retry | None | **MISSING** |

---

## 8. Defect & Risk Classification (Checked Against Master Tracker)

The master tracker (`INSIDERVIEW_STABILIZATION_MASTER_TRACKER.md`) records program-level risks `RSK-01` to `RSK-08` and data integrity risks `MD-01` to `MD-08`. The following unique risk IDs (`EXN-01` to `EXN-10`) are established for the Exness ingestion pipeline:

| Risk ID | Type | Description | Severity | Master Tracker Relation |
|---|---|---|:---:|---|
| **EXN-01** | Confirmed Defect | Phantom unconsumed `_quote_queue` leaks 2000 quote objects permanently in heap | P1 | Relates to RSK-05 (Memory) |
| **EXN-02** | Confirmed Defect | `droppedMessagesCount` is never incremented, reporting false 0 drops under load | P1 | Relates to MD-01 (Tick Loss Auditing) |
| **EXN-03** | Confirmed Defect | Out-of-order quote timestamps corrupt active forming candle's High, Low, and Close | P0 | Relates to MD-03 (Candle Integrity) |
| **EXN-04** | Confirmed Defect | Inline synchronous execution in WS loop blocks frame reading during SQLite/UI latency | P1 | Relates to MD-01 (Queue Saturation) |
| **EXN-05** | Confirmed Defect | `stale_quote_timeout_sec` configuration is dead code; no watchdog alerts on feed freeze | P2 | Relates to MD-04 (Stale Feed Detection) |
| **EXN-06** | Confirmed Defect | Identical quote ticks lack deduplication, causing false tick-volume inflation | P2 | Relates to MD-05 (Deduplication) |
| **EXN-07** | Potential Risk | Single shared queue allows high-tick symbol (EURUSD) to starve low-tick symbols | P1 | Relates to MD-01 (Queue Isolation) |
| **EXN-08** | Potential Risk | Exness completely bypasses `AggregateByteBudgetManager`, risking unmetered heap | P1 | Relates to MD-02 (Byte Budgeting) |
| **EXN-09** | Potential Risk | Disconnect gap cannot be detected at tick level due to lack of exchange sequence numbers | P2 | Relates to MD-04 (Completeness Tracking) |
| **EXN-10** | Architecture Boundary | Quote ticks lack executed trade attribution; must remain excluded from Footprint engine | P0 | Relates to MD-06 (Footprint Boundary) |

---

## 9. Proposed Bounded Remediation Architecture

To bring Exness live quote ingestion to production acceptance (Phase 2), the following remediation is recommended:

```mermaid
flowchart TD
    subgraph Gateway ["Exness WebSocket Reader"]
        WS["websockets.connect()"] -->|"Raw Frame"| BR["Byte Budget Reservation (Exness Slice)"]
    end

    subgraph Router ["Per-Instrument Queue Router"]
        BR -->|"Parse JSON & Deduplicate"| QR["Queue Router"]
        QR -->|"Symbol == EURUSD"| Q1["EURUSD Bounded Queue (512 KB / 1000 items)"]
        QR -->|"Symbol == GBPUSD"| Q2["GBPUSD Bounded Queue (512 KB / 1000 items)"]
        QR -->|"Symbol == XAUUSD"| Q3["XAUUSD Bounded Queue (512 KB / 1000 items)"]
        QR -->|"Queue Full / Dropped"| OV["ExnessOverflowEvent -> Data Quality Degraded"]
    end

    subgraph Workers ["Async Consumer Workers"]
        Q1 --> W1["Worker 1"]
        Q2 --> W2["Worker 2"]
        Q3 --> W3["Worker 3"]
        W1 & W2 & W3 -->|"Release Byte Reservation"| BR
        W1 & W2 & W3 -->|"Out-of-Order Guarded Math"| FB["Forming Candle Aggregator"]
        W1 & W2 & W3 -->|"UI Quote Broadcast"| WSB["WebSocket Manager"]
    end

    subgraph Storage ["Persistence"]
        FB -->|"Bucket Closed (isComplete=True)"| DB["SQLite WAL (candles) with Auto-Retry"]
    end
```

### Key Architectural Fixes:
1. **Per-Instrument Isolated Queues:** Replace `_quote_queue` with `dict[str, asyncio.Queue[ExnessQuoteTick]]` capped at 512 KB / 1000 quotes per symbol.
2. **Asynchronous Consumer Workers:** Dedicated worker loop per active subscription draining quotes independently of the WebSocket transport task.
3. **Out-of-Order Timestamp Guard:**
   ```python
   if quote.timestamp_ms < existing["openTimeMs"]:
       # Reject past-bucket quote from corrupting active forming candle
       return
   ```
4. **Byte Budget Integration:** Reserve bytes against `AggregateByteBudgetManager` before queue insertion; release upon broadcast completion.
5. **Real Drop Accounting:** Increment `_dropped_count` and mark candle `DEGRADED_LOCAL_OVERFLOW` when a quote must be discarded.
6. **Stale Feed Watchdog:** Background timer checking `_last_quote_at` against `stale_quote_timeout_sec` and emitting `FEED_STALE` alerts.

---

## 10. Ordered Implementation Plan

| Step | Milestone | Scope | Risk ID Addressed |
|---|---|---|---|
| **1** | **ISTS-2.4.2** | Fix out-of-order timestamp corruption & remove phantom queue | `EXN-01`, `EXN-02`, `EXN-03` |
| **2** | **ISTS-2.4.3** | Implement per-instrument quote queues and worker consumers | `EXN-04`, `EXN-07` |
| **3** | **ISTS-2.4.4** | Integrate Exness with `AggregateByteBudgetManager` & overflow reporting | `EXN-08` |
| **4** | **ISTS-2.4.5** | Implement stale feed watchdog and quote deduplication cache | `EXN-05`, `EXN-06`, `EXN-09` |
| **5** | **ISTS-2.4.6** | Comprehensive failure-injection and multi-symbol fairness tests | All `EXN-*` |

---

## 11. Unverified Assumptions

1. **Exchange Delivery Order:** It is assumed Exness WebSocket delivers ticks in ascending chronological order over a single connection, but network routing jitter upstream of the Exness edge server may occasionally invert timestamps.
2. **Payload Envelope Format:** It is assumed the ticks channel emits either a single dict `{"symbol": "...", "bid": ..., "ask": ...}` or an array of quote dicts.
3. **Maximum Burst Rate:** Forex market burst tick rate is estimated at ≤ 150 quotes/second per major pair during top-tier economic releases; this must be empirically verified during US CPI / NFP market hours.

---

## 12. Acceptance & Progress State Lock

- **Audit Status:** ACCEPTED (Read-only inspection completed; zero modifications made).
- **Stabilization Progress:** **11.00%** (Strictly locked awaiting Phase 2 completion).
- **Development Baseline:** **46.00%** (Strictly locked).
- **Git Working Tree:** Preserved without alteration.
