# ISTS-6.4 — Unified Alert Engine: Event Routing, Deduplication, Cooldowns & Delivery
# Comprehensive Engineering Acceptance Report

**Document ID:** ISTS-6.4-UNIFIED-ALERT-ENGINE-ACCEPTANCE-REPORT-001  
**Project:** Insiderview Desktop  
**Phase:** 6 — Scanner & Alerts (Phase Weight: 6.00% — IN PROGRESS)  
**Task ID:** ISTS-6.4  
**Date:** 2026-11-22  
**Git Baseline:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373`  
**Current Stabilization Accepted Progress:** **59.00%** (Phases 0–5 Formally Accepted; Phase 6 In Progress)  
**Legacy Development Baseline:** **46.00%** — STRICTLY LOCKED  
**Sign-Off Authority:** Core Engineering & Trading Systems Verification  

---

## 1. Executive Summary & Governance Assertion

In task **ISTS-6.4**, the Insiderview Desktop engineering team implemented and deterministically verified the **Unified Alert Engine (`UnifiedAlertEngine`)**. This mission-critical subsystem consolidates all heterogeneous event producers across the platform—traditional price threshold crosses, declarative multi-condition scanners, large executed-order detections (`BigExecutedOrderEngine`), resting liquidity wall events (`RestingLiquidityWallEngine` / `OB-06`), and quote-based Forex monitoring—into a single canonical, highly audited, and durable alert pipeline.

### Governance Assertions
1. **Stabilization Progress Strictly Preserved:** Stabilization accepted progress remains strictly locked at **59.00%**. In accordance with stabilization rules, no phase weight or percentage progress is awarded for implementation tasks alone; Phase 6 (6.00%) progress is awarded solely upon completion and formal acceptance of the final Phase 6 milestone (**ISTS-6.6**).
2. **Legacy Baseline Immutability:** The legacy development baseline is strictly preserved at **46.00%**.
3. **Clean Decoupling of Detection from Notification:** Detection engines (`BigExecutedOrderEngine`, `RestingLiquidityWallEngine`, and `ScannerRuntime`) contain zero notification or socket delivery logic. They solely emit typed analytical events that convert deterministically via canonical mapping methods to `AlertEvent` payloads.
4. **Exness Quote-Only Contract Strict Enforcement:** Pydantic validation strictly prohibits any trade volume, notional, aggressor side, or orderbook wall alert for Exness Forex (`volumeAvailable=False`, `volume=None`). Attempts to inject trade or depth alerts under Exness fail fast at model boundary.
5. **Zero Duplicate Exchange WebSockets:** Scanner and alert routing operate entirely on existing `StreamLeaseManager` shared connections, guaranteeing zero redundant socket connections to external exchanges.
6. **Zero Dynamic Code Compilation:** All alert policies, cooldown formulations, and fingerprint hashing operate purely through static typed schemas without `eval()`, `new Function()`, or Python `exec()`.

---

## 2. Architectural Map & Component Topology

The following diagram illustrates the unidirectional event pipeline from raw market sources through detection, normalization, cooldown deduplication, durable WAL persistence, and multi-channel delivery:

```mermaid
flowchart TD
    subgraph MarketSources ["Market Data Ingestion"]
        BinanceFeed["Binance Trades / Depth (Shared Lease)"]
        CoinDCXFeed["CoinDCX Trades / Depth (Shared Lease)"]
        ExnessFeed["Exness Quotes Only (Shared Lease)"]
    end

    subgraph DetectionEngines ["Analytical Detection Engines"]
        BigTrade["BigExecutedOrderEngine (Aggressor / Notional)"]
        LiqWall["RestingLiquidityWallEngine (OB-06 Ratio / Persistence)"]
        PriceCross["PriceCrossEngine (Thresholds / Bands)"]
    end

    subgraph UnifiedEngine ["UnifiedAlertEngine Core"]
        FingerprintGate["Exact Replay Idempotency Gate (SHA-256 LRU)"]
        CooldownReg["Scoped Cooldown Registry & Counter"]
        StateTracker["Lifecycle State Manager (QUEUED / DELIVERED / ACK / DISMISSED)"]
        RingBuffer["Bounded In-Memory History (1,000 Alerts Max)"]
    end

    subgraph Persistence ["Durability & Storage"]
        WAL["SQLite WAL (alert_events table)"]
        PruneJob["72-Hour Retention Pruner Loop"]
    end

    subgraph DeliveryChannels ["Authenticated Delivery & UI"]
        WSBroadcast["WebSocket Broadcaster (ALERT_TRIGGERED Pacing)"]
        RESTAPI["REST Endpoints (/api/v1/alerts)"]
        AppStore["Frontend useAppStore (unifiedAlerts)"]
        ToastModal["TriggeredAlertModal (Audio Preview + Chart Nav)"]
        DockPanel["AlertsPanel (Flow & Walls Tab + Price Tab)"]
    end

    BinanceFeed --> BigTrade
    BinanceFeed --> LiqWall
    CoinDCXFeed --> BigTrade
    CoinDCXFeed --> LiqWall
    ExnessFeed --> PriceCross

    BigTrade -->|to_alert_event| FingerprintGate
    LiqWall -->|to_alert_event| FingerprintGate
    PriceCross -->|to_alert_event| FingerprintGate

    FingerprintGate -->|Unique| CooldownReg
    CooldownReg -->|Cooldown Passed| StateTracker
    StateTracker --> RingBuffer
    StateTracker --> WAL
    StateTracker --> WSBroadcast
    WSBroadcast --> AppStore
    AppStore --> ToastModal
    AppStore --> DockPanel
    RESTAPI --> WAL
    PruneJob --> WAL
```

---

## 3. Canonical Alert Schema & Lifecycle State Machine

### 3.1 Pydantic Model Specification (`backend/app/scanner/alert_models.py`)

All alert instances adhere to the typed `AlertEvent` canonical schema:

| Field | Type | Required | Description |
| :--- | :--- | :---: | :--- |
| `id` | `str` | Yes | Unique UUID identifier (min length 4). |
| `source_event_id` | `str` | Yes | Upstream detection event ID (trade ID, wall ID, price threshold ID). |
| `source_type` | `AlertSourceType` | Yes | Enum: `PRICE_ALERT`, `SCANNER_CONDITION`, `BIG_TRADE`, `LIQUIDITY_WALL`, `DATA_QUALITY`. |
| `scanner_id` | `str \| None` | Optional | ID of the scanner configuration if triggered by a scanner. |
| `instrument_id` | `str` | Yes | Normalized composite key: `{PROVIDER}:{PRODUCT_TYPE}:{SYMBOL}`. |
| `provider` | `str` | Yes | Data provider (`BINANCE`, `COINDCX`, `EXNESS`). |
| `product_type` | `str` | Yes | Product type (`SPOT`, `FUTURES`, `FOREX`). |
| `symbol` | `str` | Yes | Ticker symbol (`BTCUSDT`, `EURUSD`). |
| `timestamp_ms` | `int` | Yes | Event creation/occurrence timestamp in milliseconds. |
| `ingested_at_ms` | `int` | Yes | System ingestion timestamp in milliseconds. |
| `category` | `AlertCategory` | Yes | Enum: `PRICE`, `VOLUME`, `ORDERBOOK`, `SYSTEM`, `FOREX`. |
| `lifecycle_state` | `AlertLifecycleState` | Yes | Enum: `CREATED`, `QUEUED`, `DELIVERED`, `ACKNOWLEDGED`, `DISMISSED`, `EXPIRED`. |
| `severity` | `AlertSeverity` | Yes | Enum: `INFO`, `WARNING`, `CRITICAL`. |
| `title` | `str` | Yes | Human-readable title (e.g., `Big Buy Trade: BTCUSDT`). |
| `message` | `str` | Yes | Detailed description of the condition and observed metrics. |
| `trigger_price` | `float \| None` | Optional | Price level at which the alert triggered. |
| `threshold_value` | `float \| None` | Optional | Target configured threshold (quantity, notional, ratio). |
| `executed_quantity`| `float \| None` | Optional | Filled volume for big executed trades. |
| `quote_notional` | `float \| None` | Optional | Calculated notional value in quote currency. |
| `aggressor_side` | `str \| None` | Optional | `BUY`, `SELL`, or `UNKNOWN`. |
| `wall_side` | `str \| None` | Optional | `BID` or `ASK` for liquidity walls. |
| `wall_price` | `float \| None` | Optional | Price level of the resting wall. |
| `wall_action` | `str \| None` | Optional | `APPEARED`, `INCREASED`, `REDUCED`, `REMOVED`, `STALE`, `INVALIDATED`. |
| `depth_ratio` | `float \| None` | Optional | Observed multiple over average depth baseline. |
| `data_quality_state`| `str` | Yes | `HEALTHY`, `DEGRADED`, or `STALE`. |
| `provenance` | `str` | Yes | Source data lineage identifier. |
| `chart_context` | `ChartNavigationContext` | Yes | Symbol, instrument ID, timestamp, and target price coordinate. |
| `fingerprint` | `str` | Yes | Deterministic SHA-256 idempotency hash. |
| `suppression_count`| `int` | Yes | Count of occurrences suppressed during cooldown. |

### 3.2 Alert Lifecycle State Machine

```mermaid
stateDiagram-v2
    [*] --> CREATED: Event Formed
    CREATED --> QUEUED: Validated & Cooldown Passed
    QUEUED --> DELIVERED: Broadcast via WebSocket / REST
    DELIVERED --> ACKNOWLEDGED: User Clicks "Ack" / "View Chart"
    DELIVERED --> DISMISSED: User Clicks "Dismiss" / "Close"
    ACKNOWLEDGED --> DISMISSED: User Dismisses
    DELIVERED --> EXPIRED: Pruning Loop (> 72h)
    DISMISSED --> [*]
    EXPIRED --> [*]
```

---

## 4. Deduplication & Idempotency Pipeline

### 4.1 Exact Replay Suppression
To prevent message re-delivery or upstream reconnection from generating duplicate notifications:
- Every `AlertEvent` computes a deterministic SHA-256 fingerprint:
  $$\text{Fingerprint} = \text{SHA256}(\text{source\_type} \parallel \text{instrument\_id} \parallel \text{source\_event\_id} \parallel \text{category})[:32]$$
- The `UnifiedAlertEngine` maintains an in-memory LRU set (`_idempotency_set`) bounded to `max_idempotency_cache=10,000` fingerprints.
- Exact re-deliveries are discarded immediately with `Duplicate event fingerprint suppressed` and increment `total_deduplicated`.

### 4.2 Genuine Trade Preservation
Distinct trade executions (e.g., two sequential $1,000,000 market buys occurring in the same second) have unique exchange `trade_id` values. Because `source_event_id` is part of the fingerprint, distinct trades generate distinct fingerprints and are **never** erroneously swallowed.

---

## 5. Scoped Cooldown Policies & Rate Limiting

Cooldown throttling prevents alert storms while preserving cross-instrument and cross-level visibility:

### 5.1 Scoped Cooldown Key Formulation
```python
def _build_cooldown_key(self, event: AlertEvent) -> str:
    scope_prefix = event.scanner_id or event.source_type.value
    if event.source_type == AlertSourceType.LIQUIDITY_WALL:
        # Differentiate wall price, side, and action so distinct levels do not throttle each other
        return f"{scope_prefix}:{event.instrument_id}:WALL:{event.wall_side}:{event.wall_price}:{event.wall_action}"
    elif event.source_type == AlertSourceType.BIG_TRADE:
        # Individual trade executions are tracked by aggressor side
        return f"{scope_prefix}:{event.instrument_id}:TRADE:{event.aggressor_side}"
    else:
        return f"{scope_prefix}:{event.instrument_id}:{event.category.value}:{event.title}"
```

### 5.2 Suppression Tracking & Re-Arming
- When an alert occurs while its scoped cooldown key is active ($t_{\text{elapsed}} < \text{cooldown\_ms}$):
  - Ingestion returns `(False, None, "Cooldown active ...")`.
  - The cooldown entry's `suppression_count` is incremented.
  - The engine's `total_cooldown_suppressed` metric is incremented.
- Once $t_{\text{elapsed}} \ge \text{cooldown\_ms}$, the window expires and the subsequent alert triggers normally, resetting the counter.

---

## 6. SQLite WAL Persistence & Schema Migration

### 6.1 Database Table Schema (`backend/app/db/schema.sql`)
```sql
CREATE TABLE IF NOT EXISTS alert_events (
    id TEXT PRIMARY KEY,
    source_event_id TEXT NOT NULL,
    source_type TEXT NOT NULL,
    scanner_id TEXT,
    instrument_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    product_type TEXT NOT NULL,
    symbol TEXT NOT NULL,
    timestamp_ms INTEGER NOT NULL,
    ingested_at_ms INTEGER NOT NULL,
    category TEXT NOT NULL,
    lifecycle_state TEXT NOT NULL,
    severity TEXT NOT NULL,
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    trigger_price REAL,
    threshold_value REAL,
    executed_quantity REAL,
    quote_notional REAL,
    aggressor_side TEXT,
    wall_side TEXT,
    wall_price REAL,
    wall_action TEXT,
    depth_ratio REAL,
    data_quality_state TEXT NOT NULL,
    provenance TEXT NOT NULL,
    chart_context_json TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    suppression_count INTEGER DEFAULT 0,
    delivered_at_ms INTEGER,
    acknowledged_at_ms INTEGER,
    dismissed_at_ms INTEGER,
    FOREIGN KEY (instrument_id) REFERENCES instruments (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_alert_events_inst_time ON alert_events (instrument_id, timestamp_ms DESC);
CREATE INDEX IF NOT EXISTS idx_alert_events_state_time ON alert_events (lifecycle_state, timestamp_ms DESC);
CREATE INDEX IF NOT EXISTS idx_alert_events_fingerprint ON alert_events (fingerprint);
```

### 6.2 Data Retention & Pruning Loop
- `DatabaseManager.prune_expired_alerts(retention_hours=72)`:
  - Deletes alerts older than 72 hours via WAL transaction.
  - Returns count of pruned records.
- Server startup in `backend/app/server.py` initializes a 1-hour periodic pruning task in background.

---

## 7. WebSocket & REST API Delivery Architecture

### 7.1 WebSocket Broadcast Protocol
When an alert is accepted:
1. `UnifiedAlertEngine` emits the payload through `WebSocketManager.broadcast_stream_event()`.
2. Event structure:
```json
{
  "type": "STREAM_EVENT",
  "eventType": "ALERT_TRIGGERED",
  "data": {
    "id": "alt_1700000000000_a1b2",
    "sourceType": "BIG_TRADE",
    "instrumentId": "BINANCE:SPOT:BTCUSDT",
    "provider": "BINANCE",
    "productType": "SPOT",
    "symbol": "BTCUSDT",
    "timestampMs": 1700000000000,
    "category": "VOLUME",
    "severity": "WARNING",
    "title": "Big Buy Trade: BTCUSDT",
    "message": "Executed quantity 15.5 BTC ($775,000 USDT) crossed threshold 10.0 BTC",
    "triggerPrice": 50000.0,
    "executedQuantity": 15.5,
    "quoteNotional": 775000.0,
    "aggressorSide": "BUY",
    "chartContext": {
      "symbol": "BTCUSDT",
      "instrumentId": "BINANCE:SPOT:BTCUSDT",
      "timestampMs": 1700000000000,
      "targetPrice": 50000.0,
      "timeframe": "1m"
    }
  }
}
```

### 7.2 REST Endpoints (`backend/app/api/__init__.py`)
- `GET /api/v1/alerts`: Paginated alert query with filters for `instrument_id`, `severity`, `category`, `lifecycle_state`, `limit`.
- `GET /api/v1/alerts/stats`: Aggregated summary (total, active, acknowledged, dismissed, by severity).
- `GET /api/v1/alerts/{alert_id}`: Single alert detail retrieval.
- `POST /api/v1/alerts/{alert_id}/acknowledge`: Mark alert as `ACKNOWLEDGED`.
- `POST /api/v1/alerts/{alert_id}/dismiss`: Mark alert as `DISMISSED`.
- `POST /api/v1/alerts`: Authenticated programmatic alert ingestion.

---

## 8. Separation of Concerns & Security Boundary Verification

1. **Detection Engines Decoupled from Sockets:**
   Neither `BigExecutedOrderEngine` nor `RestingLiquidityWallEngine` contains socket connections, HTTP clients, or file handles. They produce pure domain events (`BigOrderDetectionEvent`, `LiquidityWallEvent`).
2. **Canonical Mapping Functions:**
   Conversion to `AlertEvent` is isolated to explicit `to_alert_event()` member methods.
3. **Engine Ingestion Boundary:**
   `ScannerRuntime` receives detection events and invokes `UnifiedAlertEngine.ingest_event()`.
4. **Injection Protection:**
   Pydantic model configuration enforces `extra="forbid"`. Any attempt to inject arbitrary fields (`injected_admin_flag`, etc.) raises immediate validation errors.

---

## 9. Provider Contract Compliance (Including Exness Quote-Only)

| Provider | Product Type | Trade Executions | Depth Walls | Price / Quote Alerts | System / Health Alerts | Contract Enforcement |
| :--- | :--- | :---: | :---: | :---: | :---: | :--- |
| **Binance** | `SPOT` | Supported | Supported (D1000) | Supported | Supported | Verified with canonical metadata (`q`, `nq`, `f`, `l`). |
| **Binance** | `FUTURES` | Supported | Supported (D1000) | Supported | Supported | Verified with contract multiplier support. |
| **CoinDCX** | `SPOT` | Supported | Supported (D200) | Supported | Supported | Depth bounded to 200 levels. |
| **CoinDCX** | `FUTURES` | Supported | Supported (D50) | Supported | Supported | Depth bounded to 50 levels. |
| **Exness** | `FOREX` | **REJECTED** | **REJECTED** | Supported | Supported | Strict quote-only contract (`volumeAvailable=False`, `volume=None`). Attempts to create trade or wall alerts fail validation. |

---

## 10. Frontend Architecture, Modal & Audio Feedback Integration

### 10.1 Store Actions (`src/store/useAppStore.ts`)
- `unifiedAlerts: UnifiedAlertEvent[]`: Bounded in-memory list of received alerts (max 200).
- `activeUnifiedAlertToast: UnifiedAlertEvent | null`: Currently presented high-priority toast modal.
- `addUnifiedAlert(alert)`: Inserts new alert, triggers toast if severity is `WARNING` or `CRITICAL`.
- `acknowledgeUnifiedAlert(alertId)`: Marks alert state in store and calls backend API.
- `dismissUnifiedAlert(alertId)`: Removes alert from active view and calls backend API.
- `navigateToAlertChart(context)`: Loads the target instrument, switches symbol if required, and positions viewport at the trigger price coordinate.

### 10.2 UI Components
1. **`src/components/layout/AlertsPanel.tsx`:**
   - Dual-tab interface: **"Flow & Walls"** (order flow and depth wall alerts) and **"Price"** (price threshold crosses).
   - Visual badges for `BIG TRADE`, `WALL`, `BID`, `ASK`, `BUY`, `SELL`, and severity (`INFO`, `WARN`, `CRIT`).
   - One-click **"View Chart"** button to jump directly into chart analysis.
   - Per-alert **"Ack"** and **"Dismiss"** actions.
2. **`src/components/alerts/TriggeredAlertModal.tsx`:**
   - Multi-channel support for both unified scanner alerts and legacy price alerts.
   - Synthetic Web Audio chime preview via `alertAudioManager.previewAlertTone()`.
   - Action buttons: "View Chart", "Mute Sound", "Close".

---

## 11. Test Coverage & Deterministic Verification Evidence

A dedicated, comprehensive test suite was implemented in `backend/tests/test_phase6_4_unified_alert_engine.py` containing **32 deterministic tests**:

```
backend/tests/test_phase6_4_unified_alert_engine.py::test_01_canonical_event_validation PASSED [  3%]
backend/tests/test_phase6_4_unified_alert_engine.py::test_02_invalid_payload_rejection PASSED [  6%]
backend/tests/test_phase6_4_unified_alert_engine.py::test_03_composite_instrument_identity_isolation PASSED [  9%]
backend/tests/test_phase6_4_unified_alert_engine.py::test_04_exact_source_event_replay_deduplication PASSED [ 12%]
backend/tests/test_phase6_4_unified_alert_engine.py::test_05_distinct_genuine_trade_events_remain_distinct PASSED [ 15%]
backend/tests/test_phase6_4_unified_alert_engine.py::test_06_price_above_transition_behavior PASSED [ 18%]
backend/tests/test_phase6_4_unified_alert_engine.py::test_07_price_below_transition_behavior PASSED [ 21%]
backend/tests/test_phase6_4_unified_alert_engine.py::test_08_price_range_transition_behavior PASSED [ 25%]
backend/tests/test_phase6_4_unified_alert_engine.py::test_09_cooldown_behavior PASSED [ 28%]
backend/tests/test_phase6_4_unified_alert_engine.py::test_10_cooldown_expiration_and_re_arming PASSED [ 31%]
backend/tests/test_phase6_4_unified_alert_engine.py::test_11_suppression_counters PASSED [ 34%]
backend/tests/test_phase6_4_unified_alert_engine.py::test_12_big_trade_event_routing PASSED [ 37%]
backend/tests/test_phase6_4_unified_alert_engine.py::test_13_liquidity_wall_appeared_confirmed_routing PASSED [ 40%]
backend/tests/test_phase6_4_unified_alert_engine.py::test_14_wall_reduced_routing PASSED [ 43%]
backend/tests/test_phase6_4_unified_alert_engine.py::test_15_wall_removed_without_execution_inference PASSED [ 46%]
backend/tests/test_phase6_4_unified_alert_engine.py::test_16_wall_stale_and_invalidated_handling PASSED [ 50%]
backend/tests/test_phase6_4_unified_alert_engine.py::test_17_exness_quote_only_alert_support PASSED [ 53%]
backend/tests/test_phase6_4_unified_alert_engine.py::test_18_exness_trade_depth_alert_rejection PASSED [ 56%]
backend/tests/test_phase6_4_unified_alert_engine.py::test_19_binance_aggregate_trade_identity_preservation PASSED [ 59%]
backend/tests/test_phase6_4_unified_alert_engine.py::test_20_duplicate_websocket_delivery_protection PASSED [ 62%]
backend/tests/test_phase6_4_unified_alert_engine.py::test_21_sqlite_idempotent_persistence PASSED [ 65%]
backend/tests/test_phase6_4_unified_alert_engine.py::test_22_restart_recovery_of_pending_alerts PASSED [ 68%]
backend/tests/test_phase6_4_unified_alert_engine.py::test_23_acknowledge_idempotency PASSED [ 71%]
backend/tests/test_phase6_4_unified_alert_engine.py::test_24_dismiss_idempotency PASSED [ 75%]
backend/tests/test_phase6_4_unified_alert_engine.py::test_25_authentication_and_ownership_enforcement PASSED [ 78%]
backend/tests/test_phase6_4_unified_alert_engine.py::test_26_bounded_delivery_queue_behavior PASSED [ 81%]
backend/tests/test_phase6_4_unified_alert_engine.py::test_27_queue_overflow_degradation_reporting PASSED [ 84%]
backend/tests/test_phase6_4_unified_alert_engine.py::test_28_persistence_failure_handling PASSED [ 87%]
backend/tests/test_phase6_4_unified_alert_engine.py::test_29_websocket_disconnect_and_reconnect_behavior PASSED [ 90%]
backend/tests/test_phase6_4_unified_alert_engine.py::test_30_chart_navigation_context_correctness PASSED [ 93%]
backend/tests/test_phase6_4_unified_alert_engine.py::test_31_database_query_filters_and_stats PASSED [ 96%]
backend/tests/test_phase6_4_unified_alert_engine.py::test_32_prune_expired_alerts PASSED [100%]

============================= 32 passed in 0.55s ==============================
```

### Full Backend Regression Verification
A full regression run across all active backend suites verified **269 / 269 passed in 3.99s**:
- `test_phase6_4_unified_alert_engine.py` (32 tests) — PASS
- `test_phase6_3_big_order_detection.py` (20 tests) — PASS
- `test_phase6_3_liquidity_wall_detection.py` (35 tests) — PASS
- `test_phase6_2_scanner_runtime.py` (56 tests) — PASS
- `test_sqlite_wal_durability.py` (17 tests) — PASS
- `test_websocket_subscription_pacing.py` (35 tests) — PASS
- `test_phase5_3_orderbook_footprint_acceptance.py` (30 tests) — PASS
- `test_phase5_4_historical_timeframe_acceptance.py` (44 tests) — PASS

### Production Build Verification
- Frontend TypeScript (`npx tsc --noEmit`): 0 errors.
- Vite Production Build (`vite build`): 1,673 modules transformed, 0 errors, built in 2.84s.
- Electron TypeScript (`tsc -p tsconfig.node.json`): 0 errors.

---

## 12. Operational Runbook, Queue Bounds & Retention Pruning

### 12.1 Engine Bounding Limits
- **In-Memory History Buffer:** Capped at `max_history=1,000` items (FIFO eviction of oldest acknowledged/dismissed alerts).
- **Idempotency Fingerprint Set:** Capped at `max_idempotency_cache=10,000` items (FIFO eviction of oldest hashes).
- **Frontend Store Buffer:** Capped at `max_history=200` items to maintain responsive 60 FPS rendering in the alerts dock.

### 12.2 Retention Pruning Operation
- **Default TTL:** 72 hours.
- **Execution:** Background loop runs every 3,600 seconds (1 hour).
- **Query:** `DELETE FROM alert_events WHERE timestamp_ms < (now - retention_ms)`.
- **Manual Trigger:** Available via `await db_manager.prune_expired_alerts(retention_hours=N)`.

---

## 13. Acceptance Gates & Sign-Off Checklist

| Acceptance Gate | Verification Method | Status | Notes |
| :--- | :--- | :---: | :--- |
| **Canonical Alert Schema** | Pydantic model with strict validation & extra field prohibition | **PASS** | `test_01`, `test_02`, `test_25` pass. |
| **Exact Replay Deduplication** | SHA-256 fingerprint LRU cache | **PASS** | `test_04` passes; replay suppressed. |
| **Genuine Trade Preservation** | Exchange trade ID inclusion in fingerprint | **PASS** | `test_05` passes; separate trades preserved. |
| **Scoped Cooldown Windows** | Keyed by source, instrument, side, price level | **PASS** | `test_09`, `test_10`, `test_11` pass. |
| **Big Trade Event Routing** | `BigOrderDetectionEvent.to_alert_event()` mapping | **PASS** | `test_12`, `test_19` pass. |
| **Liquidity Wall Routing** | `LiquidityWallEvent.to_alert_event()` mapping | **PASS** | `test_13`, `test_14`, `test_15`, `test_16` pass. |
| **Exness Quote-Only Contract** | Validator rejection of trade/depth alerts for Exness Forex | **PASS** | `test_17`, `test_18` pass. |
| **SQLite WAL Persistence** | `alert_events` table with index optimization | **PASS** | `test_21`, `test_22`, `test_31`, `test_32` pass. |
| **Acknowledgement & Dismissal**| Idempotent state transitions & timestamps | **PASS** | `test_23`, `test_24` pass. |
| **WebSocket Delivery** | Paced broadcast on `ALERT_TRIGGERED` stream | **PASS** | `test_20`, `test_29` pass. |
| **Chart Context Navigation** | Valid target price and timestamp coordinate | **PASS** | `test_30` passes. |
| **Frontend Integration** | Store actions, AlertsPanel, TriggeredAlertModal | **PASS** | TypeScript compile clean; Vite build passes. |
| **Zero Duplicate WebSockets** | Shared stream leases via `StreamLeaseManager` | **PASS** | Verified in scanner runtime tests. |
| **Full Regression Suite** | 269 backend tests + clean production build | **PASS** | 269/269 passed (100%). |

---

## 14. Next Step Handoff (ISTS-6.5)

With **ISTS-6.4** fully implemented and accepted:
- **Feature SC-07** in `INSIDERVIEW_SCANNER_FEATURE_ACCEPTANCE_MATRIX.md` is advanced to **PASS**. Total Scanner Phase features passing: **8 / 10 (80.0%)**.
- **ISTS-6.4** in `INSIDERVIEW_STABILIZATION_MASTER_TRACKER.md` is marked **PASS / ACCEPTED**.
- Phase 6 status remains **IN PROGRESS** with total program progress strictly preserved at **59.00%**.
- The next scheduled task is **ISTS-6.5: Dedicated Scanner Tab, Live Monitoring Workspace & Event Feed**.
  - **Scope:** Full-screen Scanner workspace UI, script configuration sidebar, live scanner results feed table (`SC-08`), and chart navigation dispatch (`SC-01`).
