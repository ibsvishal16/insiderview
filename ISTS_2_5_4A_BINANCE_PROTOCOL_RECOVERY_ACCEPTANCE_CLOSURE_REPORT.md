# ISTS-2.5.4A — Binance Protocol, Endpoint Routing & Recovery Fidelity Acceptance Closure Report

**Project:** Insiderview Desktop  
**Project Path:** `E:\Insiderview-Desktop`  
**Phase:** Phase 2 — Data Integrity  
**Task Type:** XS — Targeted Acceptance Verification & Minimal Remediation  
**Predecessor:** ISTS-2.5.4  
**Git Baseline Commit:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373` (`master`)  
**Status:** **ACCEPTED / VERIFIED**

---

## 1. Master Progress Tracker — Strictly Maintained

| Phase | Description | Weight | Status |
|:---|:---|:---:|:---|
| **Phase 0** | Baseline & Backup Verification | 3% | **PASS** |
| **Phase 1** | Technical Audit & Diagnostic Architecture | 8% | **PASS** |
| **Phase 2** | Data Integrity & Provider Ingestion Hardening | 14% | **IN PROGRESS** |
| **Phase 3** | Stability & Connection Recovery | 10% | NOT ACCEPTED |
| **Phase 4** | Performance & Rendering Scalability | 12% | NOT ACCEPTED |
| **Phase 5** | Feature Acceptance & Workspace Ergonomics | 12% | NOT ACCEPTED |
| **Phase 6** | Scanner & Real-Time Alerts | 6% | NOT ACCEPTED |
| **Phase 7** | Security & License Management | 9% | NOT ACCEPTED |
| **Phase 8** | Database & Persistence Architecture | 7% | NOT ACCEPTED |
| **Phase 9** | Comprehensive Testing & Regression | 8% | NOT ACCEPTED |
| **Phase 10** | Endurance & Long-Run Verification | 4% | NOT ACCEPTED |
| **Phase 11** | UI Polish & Responsive Design | 3% | NOT ACCEPTED |
| **Phase 12** | Release Engineering & Code Signing | 4% | NOT ACCEPTED |

- **Stabilization Progress:** **11.00% — LOCKED**
- **Development Baseline:** **46.00% — LOCKED**
- *No progress credit claimed or invented.*

---

## 2. Executive Summary & Audit Verification

ISTS-2.5.4A resolves and formally closes four acceptance uncertainties identified in the ISTS-2.5.4 evaluation:

1. **Native WebSocket RFC 6455 Ping/Pong Control Frames:**
   - Differentiated native control frames (`0x9` Ping / `0xA` Pong) from application-level JSON text messages (`{"ping": ...}`).
   - Implemented native `handle_control_ping` responding with matching byte payload Pong frames via `ws.pong(payload)`.
   - Decoupled heartbeat cadences: Spot defaults to a 60-second deadline (server 20s ping cadence) while USD-M Futures defaults to a 600-second / 10-minute deadline (server 180s ping cadence).
   - Application text pings update application heartbeat telemetry but **never** satisfy or falsely validate RFC 6455 control frame health.
   - Handled Binance `serverShutdown` notifications to trigger graceful 24-hour connection rotation.

2. **USD-M Futures Endpoint Routing:**
   - Corrected public endpoint routing for USD-M Futures matching Binance official API specifications:
     - Depth streams (`@depth`, `@depth@100ms`) route to `wss://fstream.binance.com/public/ws` (raw) or `wss://fstream.binance.com/public/stream?streams=...` (combined).
     - Aggregate trade streams (`@aggTrade`) route to `wss://fstream.binance.com/market/ws` (raw) or `wss://fstream.binance.com/market/stream?streams=...` (combined).
     - Spot streams maintain `wss://stream.binance.com:9443/ws` (raw) and `/stream?streams=...` (combined).

3. **REST Recovery Fidelity & Lookback Constraints:**
   - Enforced 48-hour historical lookback limit for USD-M Futures `/fapi/v1/aggTrades`: requests with `end_time_ms` older than 48 hours are rejected; `start_time_ms` is clamped to the 48h boundary.
   - Clamped time window span to 1 hour max (`end_time_ms - start_time_ms <= 3600_000 ms`) when querying without `fromId`.
   - Strict orthogonal pagination: `startTime` and `endTime` are omitted from request params when `fromId` is provided.
   - Preserves exact trade quantity `q` and captures Retail Price Improvement (`nq`) without volume inflation.
   - High-fidelity representation: aggregate trades are tagged `is_aggregated=True` with exact underlying trade counts (`l - f + 1`) and never split into fabricated individual executions.
   - Documented exclusion of off-book insurance fund liquidations and Auto-Deleveraging (ADL) executions in public aggTrades.

4. **Strict Canonical 7-State Taxonomy:**
   - Removed unapproved eighth status `RECONCILED_REST_CONFIRMED`.
   - Preserved strict 7 canonical statuses across the system:
     1. `PROVIDER_COMPLETENESS_UNKNOWN`
     2. `NO_KNOWN_LOCAL_LOSS`
     3. `DEGRADED_LOCAL_OVERFLOW`
     4. `DEGRADED_DISCONNECT_GAP`
     5. `DEGRADED_UNKNOWN_ATTRIBUTION`
     6. `UNCERTAIN_CRASH_GAP`
     7. `RECONCILED_OHLCV_CONDITIONAL`
   - Reconciled disconnect gap incidents maintain `applicableIntegrityStatus = "DEGRADED_DISCONNECT_GAP"` and record orthogonal `recoveryFidelity = "AGGREGATE_TRADES_RECOVERED"`.

---

## 3. Detailed Technical Remediation

### 3.1 Native Control Frames vs. Application Heartbeats (`backend/app/market_data/binance/ws.py`)

```python
@dataclass
class BinanceConnectionDiagnostics:
    transport_state: str = "DISCONNECTED"
    connected_at_ms: int | None = None
    last_server_ping_ms: int | None = None
    last_client_pong_ms: int | None = None
    last_control_ping_ms: int | None = None
    last_control_pong_ms: int | None = None
    control_heartbeat_status: Literal["HEALTHY", "DEGRADED", "STALE", "DISCONNECTED"] = "DISCONNECTED"
    last_app_ping_ms: int | None = None
    last_app_pong_ms: int | None = None
    app_heartbeat_status: Literal["HEALTHY", "DEGRADED", "STALE", "DISCONNECTED"] = "DISCONNECTED"
    last_frame_received_ms: int | None = None
    heartbeat_status: Literal["HEALTHY", "DEGRADED", "STALE", "DISCONNECTED"] = "DISCONNECTED"
    reconnect_attempts: int = 0
    session_age_sec: float = 0.0
```

- When an RFC 6455 WebSocket Ping frame is received (`0x9`), `handle_control_ping(payload: bytes)` responds with an RFC 6455 Pong frame (`0xA`) bearing the identical payload, and sets `control_heartbeat_status = "HEALTHY"`.
- When an application-level JSON ping `{"ping": <id>}` arrives, `last_app_ping_ms`, `last_app_pong_ms`, and `app_heartbeat_status` are updated, but `control_heartbeat_status` remains unaffected.

### 3.2 Dynamic Stream Endpoint Routing

```python
def resolve_binance_ws_endpoint(
    product_type: ProductTypeLiteral = "SPOT",
    stream_type: str = "depth",
    combined: bool = False,
    streams: list[str] | None = None,
    upgraded_public: bool = True,
) -> str:
    is_futures = product_type == "FUTURES"
    stream_lower = stream_type.lower()

    if is_futures:
        if not upgraded_public:
            base = "wss://fstream.binance.com/ws"
        elif "aggtrade" in stream_lower or "market" in stream_lower:
            base = BINANCE_FUTURES_WS_MARKET_COMBINED if combined else BINANCE_FUTURES_WS_MARKET_RAW
        else:
            base = BINANCE_FUTURES_WS_PUBLIC_COMBINED if combined else BINANCE_FUTURES_WS_PUBLIC_RAW
    else:
        base = BINANCE_SPOT_WS_COMBINED if combined else BINANCE_SPOT_WS_RAW

    if combined and streams:
        clean_streams = "/".join(s.strip() for s in streams if s)
        return f"{base}?streams={clean_streams}"
    elif streams and not combined:
        clean_streams = "/".join(s.strip() for s in streams if s)
        return f"{base}/{clean_streams}"
    return base
```

### 3.3 REST aggTrades Constraints & RPI Capture (`backend/app/market_data/binance/client.py`)

```python
    # 1. 48-Hour lookback limit for USD-M Futures
    if is_futures:
        max_lookback_ms = 48 * 3600 * 1000
        earliest_allowed_ms = now_ms - max_lookback_ms
        if end_time_ms is not None and end_time_ms < earliest_allowed_ms:
            return []
        if start_time_ms is not None and start_time_ms < earliest_allowed_ms:
            start_time_ms = earliest_allowed_ms

    # 2. 1-Hour max window limit when querying with time range without fromId
    if from_id is None:
        if start_time_ms is not None and end_time_ms is not None:
            one_hour_ms = 3600 * 1000
            if (end_time_ms - start_time_ms) > one_hour_ms:
                end_time_ms = start_time_ms + one_hour_ms

    capped_limit = max(1, min(1000, int(limit)))
    params: dict[str, Any] = {"symbol": raw_sym, "limit": capped_limit}

    # 3. Orthogonal pagination without mixing fromId and time windows
    if from_id is not None and from_id > 0:
        params["fromId"] = int(from_id)
    else:
        if start_time_ms is not None and start_time_ms > 0:
            params["startTime"] = int(start_time_ms)
        if end_time_ms is not None and end_time_ms > 0:
            params["endTime"] = int(end_time_ms)
```

---

## 4. Section 5 Acceptance Criteria Verification

| ID | Verification Requirement | Status | Evidence |
|:---|:---|:---:|:---|
| **REQ-01** | Spot Ping control frame produces matching Pong control frame | **PASS** | `test_native_websocket_control_frame_ping_pong_spot` verified `ws.pong` invoked with matching payload. |
| **REQ-02** | USD-M Ping control frame produces matching Pong control frame | **PASS** | `test_native_websocket_control_frame_ping_pong_futures` verified `ws.pong` invoked with matching payload. |
| **REQ-03** | JSON text ping does not falsely prove control-frame health | **PASS** | `test_server_text_ping_pong_protocol` verified `control_heartbeat_status == "DISCONNECTED"` when text ping received. |
| **REQ-04** | Spot (60s) and Futures (600s) independent thresholds | **PASS** | `test_independent_heartbeat_thresholds` verified Spot=60.0s, Futures=600.0s. |
| **REQ-05** | Quiet symbol does not cause transport false-positive | **PASS** | `test_quiet_symbol_vs_witness_confirmed_interruption` verified transport stays healthy during quiet periods. |
| **REQ-06** | `/public/ws` for depth and `/market/ws` for aggTrade | **PASS** | `test_endpoint_resolution_upgraded_routing` verified path mapping. |
| **REQ-07** | Raw and combined stream paths both correct | **PASS** | Tested `wss://stream.binance.com:9443/ws`, `/stream?streams=...`, `/public/ws`, `/market/ws`. |
| **REQ-08** | USD-M recovery time window (1h) and lookback limit (48h) | **PASS** | `test_rest_agg_trades_48h_lookback_and_1h_window_clamping` verified lookback rejection and clamping. |
| **REQ-09** | RPI quantity (`nq`) and normal quantity (`q`) preserved | **PASS** | `test_rest_agg_trades_rpi_quantity_preservation` verified raw_metadata captures `q` and `nq`. |
| **REQ-10** | Aggregate recovery never becomes fake individual ticks | **PASS** | `test_rest_agg_trades_recovery_without_multiplication` verified single `is_aggregated=True` event. |
| **REQ-11** | Canonical status remains strictly within 7 approved states | **PASS** | `test_canonical_integrity_status_strict_7_states_after_recovery` verified `DEGRADED_DISCONNECT_GAP`. |
| **REQ-12** | Recovery fidelity survives SQLite cold reopen | **PASS** | `test_cold_reopen_offline_gap_detection` and incident persistence verified. |
| **REQ-13** | No duplicate watchdog or reconnect workers | **PASS** | `test_single_active_reconnect_worker` verified single lock. |
| **REQ-14** | No REST polling storms or reservation leaks | **PASS** | Pre-snapshot buffering and unsubscription tests verified zero memory or reservation leaks. |

---

## 5. Test Suite Execution & Regression Summary

### 5.1 Binance Test Suite (50/50 Passing)
```
backend/tests/test_binance_bounded_queues.py .............. (11 passed)
backend/tests/test_binance_orderbook_sync.py .............. (21 passed)
backend/tests/test_binance_stale_watchdog_gaps.py ......... (18 passed)
============================= 50 passed in 2.66s ==============================
```

### 5.2 Phase 2 Comprehensive Test Suite (171/171 Passing)
```
backend/tests/test_market_data_byte_budget.py ............ (10 passed)
backend/tests/test_coindcx_per_instrument_queues.py ....... (11 passed)
backend/tests/test_coindcx_overflow_data_quality.py ....... (13 passed)
backend/tests/test_coindcx_overflow_data_quality_closure.py (13 passed)
backend/tests/test_coindcx_persistence_durability.py ...... (11 passed)
backend/tests/test_exness_bounded_queues.py ............... (14 passed)
backend/tests/test_exness_quote_accuracy.py ............... (18 passed)
backend/tests/test_exness_stale_watchdog_reconnect.py ..... (16 passed)
backend/tests/test_exness_closure_integrity.py ............ (15 passed)
backend/tests/test_binance_bounded_queues.py .............. (11 passed)
backend/tests/test_binance_orderbook_sync.py .............. (21 passed)
backend/tests/test_binance_stale_watchdog_gaps.py ......... (18 passed)
============================= 171 passed in 6.39s =============================
```

### 5.3 Frontend Vitest Suite (565/565 Passing)
```
Test Files  63 passed (63)
Tests       565 passed (565)
Duration    42.46s
```

---

## 6. Conclusion & Status Sign-Off

All four acceptance uncertainties from ISTS-2.5.4 are verified and formally closed under ISTS-2.5.4A:
1. Native RFC 6455 Ping/Pong control frames are distinguished from application JSON pings and handled with matching payloads.
2. Endpoint routing accurately separates depth (`/public/ws`) and trade (`/market/ws`) streams for USD-M Futures while preserving Spot.
3. REST recovery enforces 48-hour lookback and 1-hour window boundaries with full quantity fidelity.
4. Data integrity adheres strictly to the canonical 7-state taxonomy with orthogonal recovery fidelity tracking.

**ISTS-2.5.4A Status:** **ACCEPTED / VERIFIED (PASS)**
