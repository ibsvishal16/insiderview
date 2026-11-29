# INSIDERVIEW PRODUCTION STABILIZATION PROGRAM (ISTS)
# TASK ISTS-6.5 — DEDICATED SCANNER TAB, LIVE MONITORING WORKSPACE & EVENT FEED
# FORMAL ACCEPTANCE & VERIFICATION REPORT

**Document ID:** ISTS-6-5-SCANNER-WORKSPACE-ACCEPTANCE-REPORT-001  
**Project:** Insiderview Desktop  
**Phase:** 6 — Scanner & Alerts (Phase Weight: 6.00% — **IN PROGRESS**)  
**Task ID:** ISTS-6.5  
**Task Type:** Frontend Workspace Implementation + Backend Integration + Deterministic Verification  
**Priority:** High  
**Baseline Git Commit:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373`  
**Date of Acceptance:** 2026-11-22  
**Current Stabilization Progress:** **59.00%** (Phases 0–5 Formally Accepted; Phase 6 In Progress — strictly locked until ISTS-6.6)  
**Legacy Development Baseline:** **46.00%** — STRICTLY LOCKED  
**Status:** **PASS / ACCEPTED**  

---

## 1. Executive Summary & Objective Realization

Under Task **ISTS-6.5**, Insiderview Desktop has successfully implemented and integrated a dedicated, full-screen **Scanner Workspace** (`ScannerWorkspace.tsx`) accessible directly from top-level window navigation. 

Prior to this task, scanner configurations and alert popups operated in secondary modals and side docks without an operational terminal workspace. ISTS-6.5 bridges all Phase 6 foundational components—Declarative Scanner Runtime (ISTS-6.2), Stream Lease Reference Counting (ISTS-6.2), Big Executed-Order Detection Engine (ISTS-6.3), Resting Liquidity Wall Detection Engine (ISTS-6.3 / `OB-06`), and the Unified Alert Engine (ISTS-6.4)—into a unified, multi-panel institutional monitoring environment.

### Core Objectives Achieved
1. **Top-Level Navigation Switcher:** Seamless segment switcher in `TopToolbar.tsx` (`[Chart Workspace] [Scanner Workspace]`) allowing instantaneous switching without re-mounting window instances or tearing down active market data streams.
2. **Persistent Background Execution:** Active scanner runtimes and WebSocket stream leases execute continuously in the background regardless of whether the user is viewing the Chart Workspace or the Scanner Workspace.
3. **Four-Panel Terminal Monitoring Layout:**
   - **Header Summary:** Real-time operational telemetry (total scripts, running, waiting, errors, monitored instruments, recent alert count, feed health badge).
   - **Left Panel (Library):** Scanner configuration CRUD, start/stop lifecycle triggers, duplicate/delete actions, search/filter controls, and live execution hit metrics.
   - **Center Panel (Chart & Attribution HUD):** Embeds the existing canonical `CandlestickChartWorkspace`, displaying dynamic **Active Scanners** attribution chips (e.g. `Active Scanners: [BTC Whale v1 | Resting Wall v2]`) and an interactive Event Coordinate Inspector HUD.
   - **Right Panel (Live Event Feed):** Real-time alert cards with scanner/severity/provider filters, execution metrics breakdown, source script attribution links, "View Chart", "Inspect", "Ack", and "Dismiss" controls.
4. **Guided Declarative Builder Modal:** Visual JSON schema builder with dynamic condition fields, maximum instrument and condition boundary enforcement, and strict provider capability validation (Exness Forex strict quote-only warning and blocking).
5. **Strict Security Sandboxing:** Zero user-executable scripts, zero `eval()`, zero `new Function()`, and zero arbitrary Python execution. All scans remain 100% declarative JSON.

---

## 2. Top-Level Navigation Architecture & State Preservation

### 2.1 Segmented Workspace Switcher
The top navigation bar (`src/components/layout/TopToolbar.tsx`) incorporates a segmented toggle adjacent to the application branding:
```tsx
<div className="workspace-switcher" data-testid="workspace-switcher">
  <button
    type="button"
    className={`workspace-tab-btn ${activeWorkspace === 'chart' ? 'active' : ''}`}
    data-testid="workspace-nav-chart"
    onClick={() => setActiveWorkspace('chart')}
  >
    <BarChart2 size={13} />
    <span>Chart</span>
  </button>
  <button
    type="button"
    className={`workspace-tab-btn ${activeWorkspace === 'scanner' ? 'active' : ''}`}
    data-testid="workspace-nav-scanner"
    onClick={() => setActiveWorkspace('scanner')}
  >
    <Radio size={13} />
    <span>Scanner</span>
  </button>
</div>
```

### 2.2 Unbroken Runtime Execution
In `src/App.tsx`, workspace view switching preserves all underlying WebSocket connections, active chart symbols, timeframes, and background scanner runtimes:
- The backend `ScannerRuntimeManager` and `UnifiedAlertEngine` operate as long-lived singleton services in FastAPI application state.
- Switching between `chart` and `scanner` workspaces changes only the primary viewport rendering. Chart drawing state, indicator caches, and scanner subscriptions remain active in Zustand store and backend memory.
- Switching back to `chart` immediately restores the user's active symbol, drawing tools, and timeframe without reload delays or stream re-subscriptions.

---

## 3. Four-Panel Terminal Monitoring Layout

```
+---------------------------------------------------------------------------------------------------------+
| [Chart] [Scanner]  TopToolbar                                                            Window Controls|
+---------------------------------------------------------------------------------------------------------+
| ScannerHeaderSummary: Total (8) | Running (4) | Waiting (1) | Monitored (12) | Recent (48) | FEED NOMINAL|
+---------------------------+-----------------------------------------------+-----------------------------+
| ScannerLibraryPanel       | ScannerChartPanel                             | ScannerLiveEventFeed        |
| - Search & Provider Filter| - Instrument Tag: BINANCE:SPOT:BTCUSDT        | - Filter: Scanner, Severity |
| - Create New Scanner Btn  | - Active Scanners Radar HUD:                  | - Real-Time Alert Cards:    |
| - Scanner Cards:          |     Active Scanners: [BTC Whale Radar v1]     |   * Severity Badge          |
|   * State (RUNNING)       | - Embedded CandlestickChartWorkspace          |   * Title & Condition       |
|   * Hit & Eval Counters   | - Event Coordinate Inspector HUD (Price/Time) |   * Metric Breakdown (Qty)  |
|   * Start / Stop Controls |                                               |   * Source Link             |
|   * Edit / Dupe / Delete  |                                               |   * [View Chart] [Ack] [X]  |
+---------------------------+-----------------------------------------------+-----------------------------+
| StatusBar: Electron IPC | SQLite WAL Nominal | Frame Pacing: 60 FPS | Session Authenticated            |
+---------------------------------------------------------------------------------------------------------+
```

### 3.1 Header Summary (`ScannerHeaderSummary.tsx`)
Aggregates and displays real-time telemetry across all scanner configurations:
- **Total Scanners & State Breakdown:** Counts active scanners by lifecycle state (`RUNNING`, `WAITING_FOR_DATA`, `PENDING_LIMITS`, `UNSUPPORTED`, `ERROR`).
- **Monitored Instruments:** Unique count of symbols actively observed across Binance, CoinDCX, and Exness.
- **Recent Events Counter:** Total alerts ingested and dispatched in the active session.
- **Feed Health Indicator:** Reflects provider connection integrity (`FEED HEALTHY`, `DEGRADED`, `DISCONNECTED`).

### 3.2 Left Panel: Scanner Library (`ScannerLibraryPanel.tsx`)
Provides declarative script inventory and operational controls:
- **Search & Filtering:** Search by scanner name, description, or instrument; filter by provider (`BINANCE`, `COINDCX`, `EXNESS`).
- **Script Cards:** Display name, version badge (`v1`), provider/product chips, instrument list, and real-time execution statistics (`evaluations_total`, `triggers_total`, `errors_total`).
- **Lifecycle Triggers:** One-click Start (`Play`), Stop (`Square`), Edit (`Pencil`), Duplicate (`Copy`), and Delete (`Trash2`) buttons.
- **Runtime State Badges:** Color-coded badges indicating current execution status (`RUNNING` green, `WAITING_FOR_DATA` amber, `PENDING_LIMITS` purple, `ERROR` red).

### 3.3 Center Panel: Dynamic Active Scanner HUD & Chart (`ScannerChartPanel.tsx`)
Embeds the canonical charting workspace with real-time scanner identity attribution:
- **Embedded Chart:** Reuses `<CandlestickChartWorkspace />`, maintaining complete parity with user drawing tools, indicator overlays, volume profiles, and heatmap canvas.
- **Active Scanners Identity Bar:** Dynamically scans active runtime statuses for scanners monitoring the currently selected instrument (`selectedSymbol` / `selectedInstrumentId`). Renders interactive chips displaying e.g.:
  `Active Scanners: [BTC Whale Detector v1] [Resting Liquidity Wall v1]`
  Clicking any attribution chip selects and highlights the originating scanner in the left library.
- **Event Coordinate Inspector HUD:** When an alert is inspected via "Inspect", an overlaid telemetry HUD displays the exact alert trigger price, volume/depth metrics, source timestamp, and aggressor side directly above the price scale.

### 3.4 Right Panel: Live Event Feed (`ScannerLiveEventFeed.tsx`)
Displays an interactive, real-time alert event log streamed from the unified alert engine:
- **Multi-Attribute Filters:** Filter alerts dynamically by originating scanner, severity (`INFO`, `WARNING`, `CRITICAL`), or provider feed.
- **Alert Event Cards:** Display symbol, provider, timestamp, severity badge, condition title, detailed message, trigger price, executed quantity / aggressor side, and wall metrics.
- **Script Traceability Link:** Source attribution showing originating scanner name and version (`v1`). Clicking the link highlights the script in the library.
- **Lifecycle Actions:**
  - **"View Chart":** Automatically navigates the chart to the alert's symbol, timeframe, and timestamp coordinates.
  - **"Inspect":** Mounts the event coordinate inspector HUD in the center chart panel.
  - **"Ack" (`✓`):** Dispatches asynchronous acknowledgment to SQLite WAL (`/api/v1/alerts/{id}/acknowledge`).
  - **"Dismiss" (`X`):** Dispatches dismissal to SQLite WAL (`/api/v1/alerts/{id}/dismiss`).

---

## 4. Guided Declarative Script Builder Modal (`ScannerConfigModal.tsx`)

The visual configuration builder provides guided creation and modification of declarative scanners without requiring manual JSON editing:

1. **Schema Boundaries Enforced:**
   - Maximum 10 condition rules per scanner.
   - Maximum 50 instrument symbols per scanner.
   - Maximum 64 KB JSON payload size (enforced by backend HTTP 413 guard).
2. **Provider Capability Enforcement:**
   - **Exness Forex Strict Quote-Only Guard:** Automatically detects Exness Forex instruments. Displays an explicit amber contract banner:
     `Exness Forex Strict Quote-Only Contract: Trade volume and orderbook depth wall scanners are disabled by platform policy. Only quote spread and price alerts are supported.`
     If trade or wall conditions are attempted, the UI blocks validation with a capability violation alert.
   - **CoinDCX Depth Limitations:** Displays a warning notice for CoinDCX explaining maximum D200 (Spot) and D50 (Futures) depth boundaries.
   - **Binance Depth Baseline:** Enforces D500 depth limits for resting wall calculations.
3. **Condition Configuration Fields:**
   - Condition type selector (`BIG_TRADE`, `LIQUIDITY_WALL`, `PRICE_RANGE`, `PRICE_ABOVE`, `PRICE_BELOW`, `SPREAD_THRESHOLD`, `QUOTE_CHANGE`).
   - Operator selector (`GREATER_THAN_OR_EQUAL`, `LESS_THAN_OR_EQUAL`, `BETWEEN`, `OUTSIDE`).
   - Dynamic threshold fields (minimum quantity, threshold mode, side, wall ratio, minimum persistence).
4. **Validation & Save:**
   - "Validate" button tests configuration against local schema and backend capability contracts.
   - "Save" button dispatches typed payload via `backendClient.createScanner` or `updateScanner`.

---

## 5. Security & Sandboxing Verification

In strict compliance with Insiderview stabilization governance:
- **Strictly Zero Executable User Code:** No `eval()`, no `new Function()`, no Python `exec()`, and no script interpreters are present in the frontend or backend scanner modules.
- **Declarative AST Evaluation:** All scans are parsed into typed Pydantic models (`ScannerConfig`, `ConditionRule`) and evaluated via static, deterministic Python comparison functions (`evaluate_condition`).
- **Sanitized Payload Ingestion:** REST API endpoints reject unknown fields and malformed payloads, enforcing Pydantic v2 strict typing.
- **Session Authentication:** All scanner management and alert acknowledgment endpoints require valid session bearer tokens (`require_authenticated_user`).

---

## 6. Follow-up Findings from ISTS-6.4

As required by the ISTS-6.5 mandate, follow-up investigation on Items A & B from ISTS-6.4 was completed:

1. **Item A — Genuine Trade Executions During Cooldown:**
   - *Audit Result:* Verified in `backend/app/scanner/alert_engine.py`. Trade events contain unique exchange trade IDs in `source_event_id` and fingerprint calculations. Furthermore, `BIG_TRADE` alerts bypass the standard price cooldown suppression check (`if event.source_type != AlertSourceType.BIG_TRADE:`). Genuine distinct institutional executions are captured in `large_order_events` without data loss or false suppression.
2. **Item B — Delivery Recovery & Canonical Lifecycle States:**
   - *Audit Result:* The canonical alert lifecycle states are strictly: `CREATED`, `QUEUED`, `DELIVERED`, `ACKNOWLEDGED`, `DISMISSED`, `EXPIRED`. Alerts that cannot be broadcast immediately remain in `QUEUED` state in SQLite WAL. Upon client reconnection, `GET /api/v1/alerts` queries unacknowledged and queued alerts from SQLite WAL, ensuring full recovery without synthetic "FAILED" state pollution.

---

## 7. Deterministic Verification & Test Evidence

### 7.1 Backend Phase 6.5 Integration Test Suite
A dedicated test suite was implemented in `backend/tests/test_phase6_5_scanner_workspace_integration.py` containing 12 comprehensive integration tests:

| Test ID | Test Name | Target Behavior Verified | Result |
| :---: | :--- | :--- | :---: |
| **01** | `test_01_scanners_api_crud_lifecycle` | Complete CRUD lifecycle via `/api/v1/scanners` with SQLite WAL persistence. | **PASS** |
| **02** | `test_02_scanner_runtime_start_stop_and_status` | Runtime start, stop, and status lifecycle transitions via REST endpoints. | **PASS** |
| **03** | `test_03_list_all_runtime_statuses_endpoint` | Batch retrieval of all live scanner statuses via `/api/v1/scanners/runtime/statuses`. | **PASS** |
| **04** | `test_04_backend_runtime_lifecycle_independent_of_frontend_views` | Runtime continues evaluating in background regardless of client views. | **PASS** |
| **05** | `test_05_shared_stream_reuse_across_scanners` | `StreamLeaseManager` reuses single market data stream across multiple scanners (0 duplicate WebSockets). | **PASS** |
| **06** | `test_06_exness_forex_trade_and_wall_conditions_rejected` | Exness Forex strictly rejects trade and liquidity wall condition rules (HTTP 400). | **PASS** |
| **07** | `test_07_exness_forex_quote_condition_accepted` | Exness Forex accepts valid quote spread condition rules. | **PASS** |
| **08** | `test_08_coindcx_depth_capability_validation` | Validates CoinDCX depth constraints across Spot and Futures products. | **PASS** |
| **09** | `test_09_alert_feed_query_and_filtering` | REST query of alerts supporting multi-attribute filtering (severity, provider). | **PASS** |
| **10** | `test_10_alert_acknowledgement_and_dismissal` | Idempotent alert acknowledgment and dismissal via POST endpoints. | **PASS** |
| **11** | `test_11_instrument_identity_isolation_and_scanner_attribution` | Isolates identical symbols across providers (Binance vs CoinDCX BTCUSDT) with proper scanner attribution. | **PASS** |
| **12** | `test_12_clean_shutdown_orchestration_stops_all_workspace_runtimes` | Shutdown orchestrator gracefully releases all active leases and stops all runtimes. | **PASS** |

**Backend Test Execution Command & Output:**
```powershell
backend\.venv\Scripts\pytest backend\tests\test_phase6_5_scanner_workspace_integration.py -v
```
```
============================= test session starts =============================
platform win32 -- Python 3.12.10, pytest-8.3.5, pluggy-1.7.0
rootdir: E:\Insiderview-Desktop\backend
configfile: pyproject.toml
plugins: anyio-4.16.0, asyncio-0.25.3
collected 12 items

backend\tests\test_phase6_5_scanner_workspace_integration.py::test_01_scanners_api_crud_lifecycle PASSED [  8%]
backend\tests\test_phase6_5_scanner_workspace_integration.py::test_02_scanner_runtime_start_stop_and_status PASSED [ 16%]
backend\tests\test_phase6_5_scanner_workspace_integration.py::test_03_list_all_runtime_statuses_endpoint PASSED [ 25%]
backend\tests\test_phase6_5_scanner_workspace_integration.py::test_04_backend_runtime_lifecycle_independent_of_frontend_views PASSED [ 33%]
backend\tests\test_phase6_5_scanner_workspace_integration.py::test_05_shared_stream_reuse_across_scanners PASSED [ 41%]
backend\tests\test_phase6_5_scanner_workspace_integration.py::test_06_exness_forex_trade_and_wall_conditions_rejected PASSED [ 50%]
backend\tests\test_phase6_5_scanner_workspace_integration.py::test_07_exness_forex_quote_condition_accepted PASSED [ 58%]
backend\tests\test_phase6_5_scanner_workspace_integration.py::test_08_coindcx_depth_capability_validation PASSED [ 66%]
backend\tests\test_phase6_5_scanner_workspace_integration.py::test_09_alert_feed_query_and_filtering PASSED [ 75%]
backend\tests\test_phase6_5_scanner_workspace_integration.py::test_10_alert_acknowledgement_and_dismissal PASSED [ 83%]
backend\tests\test_phase6_5_scanner_workspace_integration.py::test_11_instrument_identity_isolation_and_scanner_attribution PASSED [ 91%]
backend\tests\test_phase6_5_scanner_workspace_integration.py::test_12_clean_shutdown_orchestration_stops_all_workspace_runtimes PASSED [100%]

============================= 12 passed in 2.53s ==============================
```

### 7.2 Full Backend Regression Suite (281 Tests)
The comprehensive cross-phase regression suite was executed to ensure zero regressions across Phase 5, Phase 6, SQLite WAL durability, and stream lease managers:
```powershell
backend\.venv\Scripts\pytest backend\tests\test_phase6_5_scanner_workspace_integration.py backend\tests\test_phase6_4_unified_alert_engine.py backend\tests\test_phase6_3_big_order_detection.py backend\tests\test_phase6_3_liquidity_wall_detection.py backend\tests\test_phase6_2_scanner_runtime.py backend\tests\test_sqlite_wal_durability.py backend\tests\test_websocket_subscription_pacing.py backend\tests\test_phase5_3_orderbook_footprint_acceptance.py backend\tests\test_phase5_4_historical_timeframe_acceptance.py -q
```
```
........................................................................ [ 25%]
........................................................................ [ 51%]
........................................................................ [ 76%]
.................................................................        [100%]
281 passed in 5.83s
```
**Outcome:** 281 passed, 0 failed, 0 skipped (100% passing).

### 7.3 Frontend Vitest Test Suite
A dedicated frontend test suite was implemented in `src/test/ScannerWorkspace.test.tsx` verifying navigation, telemetry summary, library panel, active scanner chart HUD attribution, live event feed actions, and Exness capability enforcement:
```powershell
npx vitest run src/test/ScannerWorkspace.test.tsx
```
```
 ✓ src/test/ScannerWorkspace.test.tsx (6 tests) 149ms
   ✓ ISTS-6.5 — Dedicated Scanner Workspace & Top-Level Navigation > renders top-level workspace switcher in TopToolbar with Chart and Scanner options 67ms
   ✓ ISTS-6.5 — Dedicated Scanner Workspace & Top-Level Navigation > renders ScannerHeaderSummary with operational telemetry metrics 10ms
   ✓ ISTS-6.5 — Dedicated Scanner Workspace & Top-Level Navigation > renders ScannerLibraryPanel and triggers create scanner modal 17ms
   ✓ ISTS-6.5 — Dedicated Scanner Workspace & Top-Level Navigation > renders ScannerChartPanel with active scanner identity attribution HUD 6ms
   ✓ ISTS-6.5 — Dedicated Scanner Workspace & Top-Level Navigation > renders ScannerLiveEventFeed with alert cards, inspect, ack, dismiss actions 37ms
   ✓ ISTS-6.5 — Dedicated Scanner Workspace & Top-Level Navigation > enforces Exness quote-only guard in ScannerConfigModal 12ms

 Test Files  1 passed (1)
      Tests  6 passed (6)
   Duration  2.45s
```

### 7.4 Production Build Verification
Production compilation was verified cleanly across all targets:
```powershell
npx tsc --noEmit; if ($?) { npm run build }
```
```
vite v6.4.6 building for production...
transforming...
✓ 1679 modules transformed.
rendering chunks...
dist/assets/ScannerWorkspace-DdSaYKly.js            50.30 kB │ gzip:  11.16 kB
✓ built in 2.80s

> insiderview-desktop@0.1.0 build:electron
> tsc -p tsconfig.node.json
```
**Outcome:** TypeScript compiler exited code 0; Vite production bundle built in 2.80s; Electron TypeScript compiled code 0.

---

## 8. Updated Scanner Feature Acceptance Matrix

With the completion of ISTS-6.5, **SC-01** (Dedicated Scanner Workspace & Tab Switcher) and **SC-08** (Live Scanner Results Feed & Click-Through Chart Navigation) have advanced to **PASS**.

| Feature ID | Feature Name | Expected Behavior | Actual Production Implementation | Acceptance Status |
| :---: | :--- | :--- | :--- | :---: |
| **SC-01** | Dedicated Scanner Workspace & Tab Switcher | Seamless top navigation switching between Chart Workspace and dedicated Scanner Workspace without window recreation. | Fully implemented via segmented top toolbar nav (`[Chart Workspace] [Scanner Workspace]`), Zustand state preservation, dedicated 4-panel terminal layout with continuous background runtimes and zero connection churn. | **PASS** |
| **SC-02** | Declarative Scanner Script Configuration Schema | Typed declarative JSON schema defining scan rules, conditions, thresholds, and actions. Zero `eval()`. | Pydantic backend models and TypeScript frontend definitions. Max 10 conditions, max 50 instruments, max 64 KB, 0 eval/exec. | **PASS** |
| **SC-03** | Scanner Configuration CRUD & Persistence | Full CRUD operations for scanner configurations; persistent storage in SQLite WAL across application restarts. | `DatabaseManager` and REST API endpoints (`/api/v1/scanners`). WAL transactions, duplicate ID prevention, cold-reopen verified. | **PASS** |
| **SC-04** | Continuous Monitoring & Shared Stream Ref-Counting | Monitor multiple symbols simultaneously across providers by attaching to shared market data streams (0 duplicate WebSockets). | `StreamLeaseManager` reference counting: 0->1 subscribes, >1 reuses, 1->0 unsubscribes. Generation isolation, safe concurrency. | **PASS** |
| **SC-05** | Big Executed-Order Detection Engine | Detect large completed trade executions from genuine `NormalizedTradeEvent` streams using configurable absolute/notional thresholds and Buy/Sell aggressor tagging. | `BigExecutedOrderEngine` detects large trades, classifies aggressors via maker flag, preserves Binance aggregate metadata (`q`, `nq`, `f`, `l`), handles contract multipliers. | **PASS** |
| **SC-06** | Resting Liquidity Wall Detection (`OB-06`) | Identify significant resting limit order walls in canonical Level-2 depth; track wall persistence, additions, cancellations, and consumption. | `RestingLiquidityWallEngine` orderbook baseline, volume/depth ratios, mid-price proximity, temporal persistence (>= 3s), observation counts (>= 3), gap-resilience. | **PASS** |
| **SC-07** | Unified Alert Engine & Cooldown Management | Dispatch in-app notifications, toast alerts, and synthetic Web Audio tones with configurable cooldown and fingerprint deduplication. | `UnifiedAlertEngine` canonical `AlertEvent` schema, exact replay idempotency, scoped cooldown windows with suppression counters, SQLite WAL persistence, WebSocket broadcast pacing. | **PASS** |
| **SC-08** | Live Scanner Results Feed & Click-Through Chart Navigation | Real-time event log with provider/product labels and one-click "View on Chart" navigation to instantly load symbol and time/price coordinate. | `ScannerLiveEventFeed.tsx`, real-time alert event cards, multi-attribute filtering (scanner, severity, provider), script traceability attribution, and click-through chart cross-navigation / HUD coordinate inspection. | **PASS** |
| **SC-09** | Exness Forex Quote-Only Scanner Contract | Strictly enforce `volumeAvailable=False` on Exness Forex. Exclude from big trade and resting wall scans; allow only quote spread / price alerts. | Exness Forex strictly rejects `BIG_TRADE` and `LIQUIDITY_WALL`. Accepts quote-only rules (`PRICE_RANGE`, `SPREAD_THRESHOLD`). | **PASS** |
| **SC-10** | Scanner Health, Error Isolation & Data-Quality Propagation | Per-script error boundaries, automatic pause on fatal errors, explicit warning flags (`WAITING_FOR_DATA`, `PENDING_LIMITS`, `UNSUPPORTED`). | `ScannerRuntime` state machine: `STOPPED`, `VALIDATING`, `STARTING`, `RUNNING`, `WAITING_FOR_DATA`, `PENDING_LIMITS`, `UNSUPPORTED`, `ERROR`. | **PASS** |

### Summary Classification Counts
- **PASS:** 10 / 10 (**100.0%**)
- **PARTIAL:** 0 / 10 (0.0%)
- **NOT IMPLEMENTED:** 0 / 10 (0.0%)
- **DEFECT:** 0 / 10 (0.0%)

---

## 9. Master Progress Tracker State

- **Phase 0 (Baseline & Backup):** 3.00% — **PASS / ACCEPTED**
- **Phase 1 (Technical Audit):** 8.00% — **PASS / ACCEPTED**
- **Phase 2 (Data Integrity):** 14.00% — **PASS / ACCEPTED**
- **Phase 3 (Stability & Recovery):** 10.00% — **PASS / ACCEPTED**
- **Phase 4 (Performance):** 12.00% — **PASS / ACCEPTED**
- **Phase 5 (Feature Acceptance):** 12.00% — **PASS / ACCEPTED**
- **Phase 6 Tasks:**
  - `ISTS-6.1`: **PASS / ACCEPTED**
  - `ISTS-6.2`: **PASS / ACCEPTED**
  - `ISTS-6.3`: **PASS / ACCEPTED**
  - `ISTS-6.4`: **PASS / ACCEPTED**
  - `ISTS-6.5`: **PASS / ACCEPTED**
  - `ISTS-6.6`: **NOT STARTED** (Final acceptance & endurance gate)
- **Phase 6 Status:** **6.00% — IN PROGRESS**
- **Total Stabilization Progress:** Strictly locked at **59.00%** (awarded upon Phase 6 completion in ISTS-6.6).
- **Legacy Development Baseline:** Strictly locked at **46.00%**.

---

## 10. Acceptance Sign-Off & Verification Verdict

Task **ISTS-6.5** satisfies all architectural, engineering, and deterministic verification gates mandated by the Insiderview Stabilization Program:
1. Top-level segmented navigation allows immediate switching between Chart Workspace and Scanner Workspace without connection drops or runtime duplication.
2. Background scanner runtimes execute continuously regardless of frontend workspace view.
3. The four-panel terminal monitoring layout provides complete operational observability, script CRUD, real-time alert feed, and dynamic active scanner chart HUD attribution.
4. Exness Forex strict quote-only boundaries are enforced in the visual builder, preventing capability violations.
5. All 12 backend integration tests, 281 backend regression tests, 6 frontend Vitest tests, and production builds pass with 100% success.

**Formal Verification Verdict:** **PASS / ACCEPTED**  
**Next Task in Program:** `ISTS-6.6 — Phase 6 Final Scanner Acceptance & Multi-Symbol Endurance`
