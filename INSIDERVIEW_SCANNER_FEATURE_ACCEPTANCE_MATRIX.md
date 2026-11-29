# INSIDERVIEW PRODUCTION STABILIZATION PROGRAM (ISTS)
# PHASE 6 — SCANNER & ALERTS FEATURE ACCEPTANCE MATRIX

**Document ID:** ISTS-PHASE6-SCANNER-MATRIX-001  
**Program:** Insiderview Desktop Stabilization  
**Phase:** 6 — Scanner & Alerts (Phase Weight: 6.00% — PASS / ACCEPTED)  
**Audit Task:** ISTS-6.1 — PASS / ACCEPTED  
**Implementation Task:** ISTS-6.2 — PASS / ACCEPTED  
**Detection Engines Task:** ISTS-6.3 — PASS / ACCEPTED  
**Alert Engine Task:** ISTS-6.4 — PASS / ACCEPTED  
**Workspace UI Task:** ISTS-6.5 — PASS / ACCEPTED  
**Final Acceptance & Endurance Task:** ISTS-6.6 — PASS / ACCEPTED  
**Evidence Reconciliation Task:** ISTS-6.6A — PASS / ACCEPTED  
**Four-Hour Endurance Execution Task:** ISTS-6.6B — PASS / ACCEPTED  
**Fresh Four-Hour Endurance Run Task:** ISTS-6.6C — PASS / ACCEPTED  
**Final Evidence Closure Task:** ISTS-6.6D — PASS / ACCEPTED  
**Date:** 2026-11-22  
**Git Baseline:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373`  
**Stabilization Progress:** 65.00% (Phases 0–6 Formally Accepted; Phase 6 Complete)  
**Legacy Development Baseline:** 46.00% — Strictly Locked  

---

## 1. Classification & Governance Legend

| Status | Definition | Acceptance Policy |
| :--- | :--- | :--- |
| **PASS** | Fully implemented, mathematically verified, backed by automated tests, and proven against real provider contracts. | Formally accepted in Phase 6. |
| **PARTIAL** | Core engine or UI prototype exists, but specific edge cases, multi-symbol orchestration, or contracts require remediation. | Targeted remediation required. |
| **DEFECT** | Implemented but currently failing tests or displaying anomalous runtime/scheduling behavior. | Defect remediation task required. |
| **NOT IMPLEMENTED** | Documented in product architecture, but no production runtime implementation exists. | Planned for implementation in ISTS-6.3–6.5. |
| **NOT VERIFIED** | Code exists but runtime validation under live provider conditions is pending. | Verification task required. |
| **BLOCKED** | Implementation depends on external broker API access or credential that is currently restricted. | Gated on prerequisite. |
| **NOT APPLICABLE** | Feature does not apply to this asset class or provider by mathematical contract (e.g., OTC Forex trade volume). | Excluded by specification. |

---

## 2. Phase 6 Scanner & Alerts Feature Inventory

| Feature ID | Feature Name | Expected Behavior | Actual Existing State | Production Code File | Provider Dependency | Test Evidence | Acceptance Status | Required Phase 6 Remediation |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :---: | :--- |
| **SC-01** | Dedicated Scanner Workspace & Tab Switcher | Seamless top navigation switching between Chart Workspace and dedicated Scanner Workspace without window recreation. | Fully implemented via segmented top toolbar nav (`[Chart Workspace] [Scanner Workspace]`), Zustand state preservation, dedicated 4-panel terminal layout with continuous background runtimes and zero connection churn. | `src/components/layout/TopToolbar.tsx`, `src/components/scanner/ScannerWorkspace.tsx` | UI Layer | `ScannerWorkspace.test.tsx`, `test_phase6_5_scanner_workspace_integration.py` (Tests 1–5) | **PASS** | Formally accepted in ISTS-6.5. |
| **SC-02** | Declarative Scanner Script Configuration Schema | Typed declarative JSON schema defining scan rules, conditions, thresholds, and actions. Strictly prohibits `eval()` or unsandboxed code. | Fully implemented via Pydantic backend models and TypeScript frontend definitions. Max 10 conditions, max 50 instruments, max 64 KB, 0 eval/exec. | `backend/app/scanner/models.py`, `src/types/scanner.ts` | All providers | `test_phase6_2_scanner_runtime.py` (Tests 1–11, 17–20) | **PASS** | Formally accepted in ISTS-6.2. |
| **SC-03** | Scanner Configuration CRUD & Persistence | Full CRUD operations for scanner configurations; persistent storage in SQLite WAL across application restarts. | Fully implemented via `DatabaseManager` and REST API endpoints (`/api/v1/scanners`). WAL transactions, duplicate ID prevention, cold-reopen verified. | `backend/app/db/__init__.py`, `backend/app/api/__init__.py` | SQLite WAL | `test_phase6_2_scanner_runtime.py` (Tests 12–16, 56) | **PASS** | Formally accepted in ISTS-6.2. |
| **SC-04** | Continuous Monitoring & Shared Stream Ref-Counting | Monitor multiple symbols simultaneously across providers by attaching to shared market data streams (0 duplicate WebSockets). | Fully implemented via `StreamLeaseManager`. Reference counting: 0->1 subscribes, >1 reuses, 1->0 unsubscribes. Generation isolation, safe concurrency. | `backend/app/market_data/stream_leases.py` | CoinDCX, Binance, Exness | `test_phase6_2_scanner_runtime.py` (Tests 23–34) | **PASS** | Formally accepted in ISTS-6.2. |
| **SC-05** | Big Executed-Order Detection Engine | Detect large completed trade executions from genuine `NormalizedTradeEvent` streams using configurable absolute/notional thresholds and Buy/Sell aggressor tagging. | Fully implemented via `BigExecutedOrderEngine`. Detects large completed trades, classifies buyer/seller aggressors via maker flag, preserves Binance aggregate metadata (`q`, `nq`, `f`, `l`), enforces quote notional thresholds, handles contract multipliers, and deduplicates trades. | `backend/app/scanner/big_executed_order.py`, `backend/app/scanner/runtime.py` | CoinDCX, Binance | `test_phase6_3_big_order_detection.py` (Tests 1–20) | **PASS** | Formally accepted in ISTS-6.3. |
| **SC-06** | Resting Liquidity Wall Detection (`OB-06`) | Identify significant resting limit order walls in canonical Level-2 depth; track wall persistence, additions, cancellations, and consumption. | Fully implemented via `RestingLiquidityWallEngine`. Computes orderbook baseline, enforces volume and depth distribution ratio thresholds, verifies proximity to mid-price, tracks temporal persistence (>= 3s) and observation counts (>= 3), handles orderbook sequence gaps, feed stale watchdogs, distinguishes additions/reductions/cancellations without inferring trade executions, and respects provider depth limitations. | `backend/app/scanner/liquidity_wall_engine.py`, `backend/app/scanner/runtime.py` | CoinDCX, Binance | `test_phase6_3_liquidity_wall_detection.py` (Tests 21–55) | **PASS** | Formally accepted in ISTS-6.3. |
| **SC-07** | Unified Alert Engine & Cooldown Management | Dispatch in-app notifications, toast alerts, and synthetic Web Audio tones with configurable cooldown and fingerprint deduplication. | Fully implemented via `UnifiedAlertEngine`. Features: canonical `AlertEvent` schema, exact replay idempotency, scoped cooldown windows with suppression counters, SQLite WAL persistence (`alert_events`), WebSocket broadcast pacing, acknowledgement/dismissal lifecycle, 72h retention pruning, Exness quote-only enforcement, and frontend store/modal integration. | `backend/app/scanner/alert_engine.py`, `backend/app/scanner/alert_models.py`, `src/store/useAppStore.ts` | All providers | `test_phase6_4_unified_alert_engine.py` (32 tests pass) | **PASS** | Formally accepted in ISTS-6.4. |
| **SC-08** | Live Scanner Results Feed & Click-Through Chart Navigation | Real-time event log with provider/product labels and one-click "View on Chart" navigation to instantly load symbol and time/price coordinate. | Fully implemented via `ScannerLiveEventFeed.tsx`, real-time alert event cards, multi-attribute filtering (scanner, severity, provider), script traceability attribution, and click-through chart cross-navigation / HUD coordinate inspection. | `src/components/scanner/ScannerLiveEventFeed.tsx`, `src/components/scanner/ScannerChartPanel.tsx` | UI Layer | `ScannerWorkspace.test.tsx`, `test_phase6_5_scanner_workspace_integration.py` (Tests 9–11) | **PASS** | Formally accepted in ISTS-6.5. |
| **SC-09** | Exness Forex Quote-Only Scanner Contract | Strictly enforce `volumeAvailable=False` on Exness Forex. Exclude from big trade and resting wall scans; allow only quote spread / price alerts. | Fully implemented in validator: Exness Forex strictly rejects `BIG_TRADE` and `LIQUIDITY_WALL`. Accepts quote-only rules (`PRICE_RANGE`, `SPREAD_THRESHOLD`). | `backend/app/scanner/models.py` | Exness API | `test_phase6_2_scanner_runtime.py` (Tests 39–42) | **PASS** | Formally accepted in ISTS-6.2. |
| **SC-10** | Scanner Health, Error Isolation & Data-Quality Propagation | Per-script error boundaries, automatic pause on fatal errors, explicit warning flags (`WAITING_FOR_DATA`, `PENDING_LIMITS`, `UNSUPPORTED`). | Fully implemented in `ScannerRuntime` state machine. Transitions: `STOPPED`, `VALIDATING`, `STARTING`, `RUNNING`, `WAITING_FOR_DATA`, `PENDING_LIMITS`, `UNSUPPORTED`, `ERROR`. | `backend/app/scanner/runtime.py` | All providers | `test_phase6_2_scanner_runtime.py` (Tests 43–55) | **PASS** | Formally accepted in ISTS-6.2. |

---

## 3. Summary Feature Classification

| Status | Count | Percentage | Description / Next Steps |
| :--- | :---: | :---: | :--- |
| **PASS** | **10** | **100.0%** | SC-01 through SC-10 fully implemented, tested, verified and accepted across all phases. |
| **PARTIAL** | **0** | **0.0%** | Zero partial features. |
| **NOT IMPLEMENTED** | **0** | **0.0%** | All planned features implemented and accepted. |
| **DEFECT** | **0** | **0.0%** | Zero active defects. |
| **TOTAL** | **10** | **100.0%** | Full Phase 6 Scanner & Alerts Scope. |

---

## 4. Workstream Dependencies & Implementation Sequence

```mermaid
flowchart TD
    Audit["ISTS-6.1: Architecture & Capability Audit (ACCEPTED)"] --> Config["ISTS-6.2: Declarative Configuration & Shared Stream Runtime (ACCEPTED)"]
    Config --> Detect["ISTS-6.3: Big-Order & Resting Liquidity Engines (OB-06) (ACCEPTED)"]
    Detect --> Alert["ISTS-6.4: Unified Alert Engine, Cooldown & Audio (ACCEPTED)"]
    Alert --> UI["ISTS-6.5: Dedicated Scanner Tab & Live Monitoring UI (ACCEPTED)"]
    UI --> Final["ISTS-6.6: Final Acceptance & Multi-Symbol Endurance (ACCEPTED)"]
    Final --> AuditRecon["ISTS-6.6A: Endurance Evidence Reconciliation (ACCEPTED)"]
    AuditRecon --> SoakRun["ISTS-6.6B: Four-Hour Telemetry Audit (ACCEPTED)"]
    SoakRun --> FreshRun["ISTS-6.6C: Fresh Four-Hour Wall-Clock Run (ACCEPTED)"]
    FreshRun --> Closure["ISTS-6.6D: Final Evidence Closure & Phase 6 Acceptance (ACCEPTED)"]
```
