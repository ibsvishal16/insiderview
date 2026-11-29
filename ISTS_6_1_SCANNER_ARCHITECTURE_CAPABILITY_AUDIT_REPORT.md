# INSIDERVIEW PRODUCTION STABILIZATION PROGRAM (ISTS)
# ISTS-6.1: SCANNER & ALERTS ARCHITECTURE, DATA SOURCE AND CAPABILITY GAP AUDIT REPORT

**Document ID:** ISTS-6-1-SCANNER-CAPABILITY-AUDIT-REPORT-001  
**Program:** Insiderview Desktop Stabilization Program (ISTS)  
**Task ID:** ISTS-6.1  
**Phase:** 6 — Scanner & Alerts (Phase Weight: 6.00%)  
**Execution Mode:** Read-Only Architecture Audit  
**Git Baseline:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373`  
**Date:** 2026-11-22  
**Target Hardware:** Intel Core i7-11800H @ 2.30 GHz (8C/16T), 16.0 GB RAM, NVIDIA GeForce RTX 3050 Laptop GPU (4 GB VRAM), Windows 11 Home 64-bit  

---

## 1. Initial Git Working-Tree Inventory

Prior to the commencement of task ISTS-6.1, a full working-tree inspection was conducted via `git status --short`. The working tree contains all accumulated non-destructive stabilization deliverables and hardening modifications from accepted Phases 0 through 5:
- **Tracked Modified Files (40 files):** Core architecture files including `INSIDERVIEW_STABILIZATION_MASTER_TRACKER.md`, backend market data modules (`backend/app/market_data/`), API routing (`backend/app/api/__init__.py`), database adapters (`backend/app/db/__init__.py`), Electron lifecycle handlers (`electron/`), and chart/orderbook frontend controllers (`src/chart-engine/`, `src/components/`).
- **Untracked Stabilization Files:** Prior phase engineering reports, test files, and feature matrices.
- **Audit Safety Commitment:** Exactly zero tracked files were discarded, reset, or cleaned. No production code was modified during this read-only audit.

---

## 2. Existing Scanner & Alert Code Inventory

A repository-wide audit was conducted across all frontend, backend, Electron, and test files to identify working implementations, partial prototypes, and gaps:

### Working Components:
1. **`src/components/alerts/CreateAlertDialog.tsx`:** Functional modal dialog allowing users to configure price-crossing alerts (`crossing`, `crossing_up`, `crossing_down`, `greater_than`, `less_than`), set trigger modes (`once`, `every_time`), choose Web Audio tone (`thin`, `beep`, `bell`), and toggle sound/toast notifications.
2. **`src/components/alerts/TriggeredAlertModal.tsx`:** Modal popup displayed when a price alert triggers. Provides an alarm silence button (`stopAlarm()`) and a "View Chart" click-through button that updates `selectedSymbol` in the Zustand store.
3. **`src/components/layout/AlertsPanel.tsx`:** Right-dock tab component listing active and past alerts with enable/disable toggles, deletion, and clear-all controls.
4. **`src/utils/alert-audio.ts`:** `AlertAudioManager` utilizing the HTML5 Web Audio API (`AudioContext`) to generate synthetic frequency beeps and continuous alarm loops without external audio file dependencies.
5. **`src/test/PriceAlertSystem.test.ts`:** Vitest suite verifying price alert creation, background evaluation against candle and ticker updates, toggle state, and deletion.
6. **`backend/app/market_data/orderbook_engine.py:TimeSalesStore`:** Bounded in-memory ring buffer (up to 300 trades/instrument, LRU 64 instruments) maintaining verified executed trades with maker/taker aggressor classification and timestamp-sorted ordering.
7. **`backend/app/api/__init__.py:get_timesales`:** REST endpoint delivering executed Time & Sales trade feeds with explicit rejection of Exness quote-only instruments.

### Partial Prototypes:
1. **`src/components/chart/CandlestickChartWorkspace.tsx` (Lines 7350–7605):** Implements localized large-trade detection by polling `backendClient.fetchTimeSales`, applying symbol-specific thresholds (e.g. BTC $\ge 0.25$, ETH $\ge 2.0$, SOL $\ge 20.0$), deduplicating via provider trade IDs or deterministic fingerprints, and rendering 3D bubbles on the active chart. However, this is strictly coupled to the active single-chart viewport and does not run as a continuous background multi-instrument scanner.
2. **`src/benchmark/instrumentation.ts:ContinuousScannerTracker`:** Benchmarking harness designed to evaluate sustained 1Hz multi-symbol monitoring, event-loop lag, and scanner alert latency. It provides architectural timing contracts but lacks user-facing scanner configuration and evaluation logic.

### Unimplemented Architectural Gaps:
1. **NO Dedicated Scanner Tab/Workspace:** The application lacks a dedicated full-screen Scanner workspace in top-level navigation.
2. **NO Declarative Scanner Script Engine:** No schema or runtime engine exists to evaluate user-defined scanning rules across multiple instruments.
3. **NO Multi-Instrument Background Scanner Dispatcher:** No backend service currently evaluates real-time trades or order books across multiple background subscriptions simultaneously.
4. **NO Resting Liquidity Wall Scanner (`OB-06`):** While `InstrumentOrderBook` maintains 500x500 canonical depth, no algorithm exists to identify, measure, track, or alert on persistent resting liquidity blocks.
5. **NO Scanner Configuration Persistence:** No SQLite schema or Zustand slice exists for managing multi-script scanner configurations.

---

## 3. Existing Script Architecture & Security Boundary

### Evaluation of Scripting Capabilities:
The audit evaluated whether the application supports user-defined scripts or trading strategies:
- No domain-specific scripting language (e.g., Pine Script or Python sandboxing) currently exists.
- The repository strictly avoids `eval()`, `new Function()`, or unconstrained runtime script interpretation, conforming to the Electron Security Guide and Content Security Policy (CSP).

### Mandated Declarative Strategy Configuration Model:
To eliminate remote code execution (RCE) and memory corruption risks, Phase 6 must adopt a **strictly declarative JSON configuration schema**:
- Users define scanners by composing typed rules, conditions, thresholds, and actions.
- Scanners run inside a deterministic, sandboxed evaluation pipeline within the application process boundary.
- **Safety Rule:** No arbitrary user code or dynamic script interpretation will be permitted.

---

## 4. Shared Market-Data Integration Design

A critical requirement of Phase 6 is that the Scanner must **reuse the canonical market-data pipeline** rather than opening independent WebSocket connections:

```mermaid
flowchart TD
    subgraph Live Feeds ["Exchange Feeds"]
        WS_Binance["Binance WebSocket"]
        WS_CoinDCX["CoinDCX WebSocket"]
    end

    subgraph Core Pipeline ["Shared Backend Data Engine"]
        Scheduler["SubscriptionScheduler (Rate Limiter)"]
        Queues["Bounded Ingestion Queues (ByteBudgetManager)"]
        OB_Engine["OrderBookEngine (500x500 Depth)"]
        TS_Store["TimeSalesStore (Verified Trades)"]
    end

    subgraph Consumers ["Consumers (Ref-Counted)"]
        Chart["Active Chart Controller"]
        Scanner["Scanner Runtime Dispatcher"]
    end

    WS_Binance --> Scheduler --> Queues
    WS_CoinDCX --> Scheduler --> Queues
    Queues --> OB_Engine
    Queues --> TS_Store
    OB_Engine -.-> Chart
    OB_Engine -.-> Scanner
    TS_Store -.-> Chart
    TS_Store -.-> Scanner
```

### Architectural Principles:
1. **Zero Duplicate WebSockets:** The Scanner requests subscriptions through `SubscriptionScheduler`. If `BINANCE:SPOT:BTCUSDT` is already streamed by an open chart, the scanner attaches as an in-memory listener (reference counted).
2. **Paced Subscription Replay:** Adding a batch of 20 symbols to a scanner dispatches connection requests adhering to provider pacing limits (CoinDCX max 10/s, Binance max 5/s).
3. **Bounded Memory Safety:** Scanner listeners consume immutable event slices; they do not maintain unbounded duplicate queues.

---

## 5. Five-Provider Capability Matrix for Scanning

| Provider & Product Class | Executed Trades Available | Aggressor Side Available | L2 OrderBook Depth | Resting Wall Scanning Supported | Big Executed-Order Scanning Supported | Quote Spread Scanning Supported | Provider-Specific Constraints |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **CoinDCX Spot** | YES | YES (`m` flag) | YES (Up to 200) | YES | YES | YES | Bounded by REST snapshot limit (200 bids/asks). |
| **CoinDCX Futures** | YES | YES (`m` flag) | YES (Up to 50) | YES (Limited) | YES | YES | Fast diff streams; shallow snapshot depth (50 levels). |
| **Binance Spot** | YES | YES (`m` flag) | YES (500x500) | YES (Full) | YES | YES | Raw trade stream with explicit `tradeId`. Monotonic sequence validation. |
| **Binance USD-M Futures** | YES | YES (`m` flag) | YES (500x500) | YES (Full) | YES | YES | Aggregate trades (`aggTradeId`, `q`/`nq`). Orderbook depth diffs with `pu` sequence. |
| **Exness Official API Forex** | **NO** | **NO** | **NO** | **NO** | **NO** | **YES** | **STRICT QUOTE-ONLY CONTRACT.** `volumeAvailable=False`, `volume=None`. Absolutely no executed trades or resting depth. |

> [!CAUTION]
> **STRICT EXNESS SCANNER BOUNDARY:**  
> Exness Forex must be strictly blocked from Big-Order and Resting-Wall scanners. Attempting to attach an Exness instrument to an order-flow scanner must be rejected at configuration time with an explicit UI notice: `"Order-flow scanning is unavailable for quote-only Forex instruments."`

---

## 6. Big Executed-Order Detection Engine Design

Big-order scanning monitors completed market executions using verified trade streams:

1. **Source Data Stream:** Fed directly from `TimeSalesStore` and `NormalizedTradeEvent` events.
2. **Detection Conditions:**
   - **Absolute Size Threshold:** Trade quantity $Q \ge Q_{min}$ (e.g., $Q \ge 5.0\text{ BTC}$).
   - **Notional Dollar Threshold:** Value $V = Price \times Q \ge V_{min}$ (e.g., $V \ge \$250,000\text{ USD}$).
   - **Rolling Percentile Threshold:** Trade size is within the top 1% ($P_{99}$) of the rolling 1,000-trade window.
   - **Side Filter:** Filter by `BUY` (Buyer Taker / Ask fill), `SELL` (Seller Taker / Bid fill), or `ANY`.
3. **Deduplication:** Every alert event is keyed by `PROVIDER:PRODUCT_TYPE:SYMBOL:tradeId`. Identical trades from REST backfill or replayed WebSocket packets are discarded immediately.
4. **Anti-Fabrication Guard:** Resting limit orders or volume spikes on historical candles will never trigger a big executed-order alert.

---

## 7. Resting Liquidity Wall Detection Engine Design (`OB-06`)

`OB-06` implements detection of massive resting limit orders within canonical Level-2 depth:

1. **Source Data Stream:** Fed from `InstrumentOrderBook` (500 bid, 500 ask canonical levels).
2. **Wall Detection Criteria:**
   - **Absolute Size:** Resting quantity $Q(P) \ge Q_{wall}$.
   - **Depth Distribution Multiplier:** $Q(P) \ge K \times \overline{Q}_{depth}$ (e.g., order is $\ge 5\times$ the average volume per level across the top 50 levels).
   - **Proximity Filter:** Distance from mid-price $\Delta P \le \Delta P_{max}$ (e.g., within 1.5% of current market price).
   - **Persistence Duration Filter:** Resting liquidity must remain present in consecutive updates for at least $T_{persist}$ (e.g., $\ge 3.0\text{ seconds}$) to eliminate high-frequency quote flickering.
3. **Wall Lifecycle States:**
   - `WALL_DETECTED`: New significant block identified.
   - `WALL_REPLENISHED`: Size at price level increases by $\ge 25\%$.
   - `WALL_PULLED`: Size canceled or removed without trade match.
   - `WALL_EXECUTED`: Price reaches wall and matching trades consume the liquidity.
4. **Historical Depth Limitations:** Resting walls can only be detected for active, running sessions. Historical pre-session wall reconstruction is impossible via public exchange APIs and will not be claimed.

---

## 8. Alert Engine Architecture

The unified Alert Engine coordinates alert generation, deduplication, cooldowns, and multi-channel dispatch:

```mermaid
flowchart LR
    Event["Scanner Event (Big Order / Wall)"] --> Dedup["Fingerprint & Cooldown Filter"]
    Dedup --> Router{"Alert Router"}
    Router --> Toast["In-App Toast"]
    Router --> Audio["Synthetic Audio Alarm"]
    Router --> Panel["Alerts Panel Log"]
    Router --> Nav["Click-Through Navigation"]
```

### Key Capabilities:
1. **Fingerprint Deduplication:** Event fingerprint: `ALERT:{type}:{instrumentId}:{priceLevel}`.
2. **Configurable Cooldown:** Prevents alert spamming by suppressing identical condition triggers within a user-defined window (default: 60 seconds).
3. **Multi-Channel Dispatch:**
   - Non-intrusive floating toast notifications.
   - Synthetic Web Audio tones (`thin`, `beep`, `bell`) generated via `AlertAudioManager`.
   - Persistent alert history log in the Alerts Panel.
4. **Click-Through Navigation:** Every alert item contains an interactive handler that opens the corresponding instrument on the active chart workspace.

---

## 9. Dedicated Scanner UI/UX Architecture

The Scanner is designed as a **first-class top-level workspace**, accessible via the application header:

```
+---------------------------------------------------------------------------------------------------+
|  [INSIDERVIEW]   [Chart Workspace]  [Scanner Workspace]                     [Search]  [Settings]   |
+---------------------------------------------------------------------------------------------------+
|  SCANNER SCRIPTS (Sidebar)   |  LIVE SCANNER MONITOR & EVENT FEED                                 |
|  +-------------------------+ |  +---------------------------------------------------------------+ |
|  | [+] New Scanner         | |  | Active Scanner: BTC & ETH Whale Order Monitor [RUNNING]       | |
|  |                         | |  | Monitored: 4 Symbols | Rate: 120 ticks/s | Health: HEALTHY      | |
|  | [x] BTC/ETH Whales (Run)| |  +---------------------------------------------------------------+ |
|  | [ ] SOL Wall Hunt (Stop)| |  Time     | Provider | Symbol   | Type      | Price   | Size  | Action| |
|  | [x] D1000 Walls (Run)   | |  12:04:12 | BINANCE  | BTCUSDT  | BIG_BUY   | 65420.0 | 12.50 | [View]| |
|  |                         | |  12:04:09 | COINDCX  | ETHUSDT  | WALL_BID  |  3450.0 | 450.0 | [View]| |
|  +-------------------------+ |  12:03:55 | BINANCE  | BTCUSDT  | WALL_PULL | 65800.0 | 25.00 | [View]| |
|  SCRIPT CONTROLS:          | |  +---------------------------------------------------------------+ |
|  [Start] [Stop] [Edit]     | |  DATA QUALITY: All feeds LIVE_OK (100% verified)                 | |
+---------------------------------------------------------------------------------------------------+
|  STATUS BAR: Scanner active: 2 scripts running | 0 errors | P95 latency 1.84ms                    |
+---------------------------------------------------------------------------------------------------+
```

### Component Structure:
- `src/components/scanner/ScannerWorkspace.tsx`: Top-level workspace container.
- `src/components/scanner/ScannerScriptList.tsx`: Script management sidebar with start/stop/edit controls.
- `src/components/scanner/ScannerConfigModal.tsx`: Configuration editor for rules, symbols, and thresholds.
- `src/components/scanner/LiveEventTable.tsx`: Virtualized real-time event feed with instant click-to-chart.
- `src/components/scanner/ScriptStatusBadge.tsx`: Per-script runtime health and feed status indicator.

---

## 10. Security & Script-Execution Risks

| Identified Risk | Risk Description | Architectural Mitigation |
| :--- | :--- | :--- |
| **Arbitrary Code Execution** | Use of `eval()` or unconstrained Python scripting introduces RCE vulnerabilities. | **Zero dynamic execution.** Declarative JSON schema with strict TypeScript/Pydantic validation. |
| **WebSocket Connection Sprawl** | Independent connections per script could exhaust provider rate limits and trigger IP bans. | **Centralized subscription router.** Shared connection pool with reference counting and token-bucket pacing. |
| **UI Main-Thread Starvation** | High-frequency trade events could flood React state and cause UI freezes. | Event batching, virtualized event tables, and `requestAnimationFrame` throttled rendering. |
| **Alert Noise Fatigue** | Rapid repeated triggers could overwhelm the user and degrade system responsiveness. | Cooldown windows, fingerprint deduplication, and max-event ring buffers. |

---

## 11. Memory, CPU & Resource-Budget Design

To maintain the performance standards established in Phase 4:
- **Global Memory Budget:** Scanner subsystem allocated $\le 60\text{ MB}$ within the 1,400 MB application ceiling.
- **Event Queue Bounding:** Scanner event buffers capped at 500 events per running script.
- **CPU Throttling:** Background evaluation loops yield cooperatively to the event loop (`asyncio.sleep(0)` / `setImmediate`), ensuring loop lag remains $< 10\text{ ms}$.
- **Hardware Performance Profiles:**
  - `Low-Resource`: Poll intervals 2.0s, max 4 monitored symbols.
  - `Balanced`: Real-time streaming, max 12 monitored symbols.
  - `High-Performance`: Real-time streaming, max 32 monitored symbols, full L2 depth scanning.

---

## 12. Data-Quality Integration & Degradation Handling

The Scanner directly consumes the 7 canonical data-quality states:
1. **LIVE_OK:** Normal high-confidence alert generation.
2. **REST_BACKFILL:** Scanner buffers events; suppresses alerts until stream catches up to live watermark.
3. **BUFFER_OVERFLOW / GAP_DETECTED:** Scanner marks detected events with an amber `[DEGRADED_FEED]` badge; suppresses sound alarms.
4. **FEED_STALE / DISCONNECTED:** Scanner halts rule evaluation for affected instruments; displays warning in the script status badge.
5. **QUOTE_ONLY_FOREX:** Trade-based scan rules permanently disabled for Exness instruments.

---

## 13. Historical-Data Limitations

- **Order Book Resting Walls:** Can only be evaluated on real-time order books collected during the active desktop session. No historical resting wall data exists prior to session start.
- **Big Executed Orders:** Historical big trades can be backfilled up to 300 trades via REST `GET /api/v1/timesales` for crypto pairs.
- **Forex:** Zero historical trade or depth data available due to OTC market structure.

---

## 14. Implementation Dependencies

1. `SubscriptionScheduler` (Phase 3) must be updated to support multi-subscriber reference counting.
2. `TimeSalesStore` (Phase 5) must expose an asynchronous event listener for new trade ingestion.
3. `OrderBookEngine` (Phase 5) must expose depth change diffs for wall tracking.
4. `useAppStore` must be augmented with a `useScannerStore` slice or workspace view switch (`chart` vs `scanner`).

---

## 15. Proposed Phase 6 Task Breakdown (ISTS-6.2 through ISTS-6.6)

| Task ID | Title | Scope & Mode | Program Weight | Target Gate |
| :--- | :--- | :--- | :---: | :--- |
| **ISTS-6.1** | Scanner & Alerts Architecture, Data Source and Capability Gap Audit | Read-only architecture audit, feature matrix, and gap analysis. | 1.00% | **READY FOR ACCEPTANCE** |
| **ISTS-6.2** | Declarative Scanner Script Configuration Engine & Safe Runtime | Backend Pydantic schema, SQLite persistence, and subscription ref-counting. | 1.25% | Multi-script configuration & safe execution without `eval()`. |
| **ISTS-6.3** | Big Executed-Order & Resting Liquidity Wall Detection Engines | Real-time trade thresholding, Buy/Sell classification, and OB-06 wall detection. | 1.50% | Proven trade and resting wall detection across 5 providers. |
| **ISTS-6.4** | Unified Alert Engine, Notifications & Click-Through Navigation | Cooldown deduplication, toast alerts, Web Audio alarms, and chart navigation. | 1.00% | Non-spamming alert dispatch with instant chart synchrony. |
| **ISTS-6.5** | Dedicated Scanner Tab, Live Monitoring Workspace & Event Feed | Full-screen Scanner UI, script list, live event table, and control panel. | 0.75% | Integrated navigation between Chart and Scanner workspaces. |
| **ISTS-6.6** | Phase 6 Final Scanner Acceptance & Multi-Symbol Endurance | Final verification across all 5 provider combinations and endurance soak testing. | 0.50% | Formal Phase 6 sign-off; advance progress from 59% to 65%. |

---

## 16. Files Inspected During Audit

- `INSIDERVIEW_STABILIZATION_MASTER_TRACKER.md`
- `INSIDERVIEW_PHASE5_FEATURE_ACCEPTANCE_MATRIX.md`
- `src/App.tsx`
- `src/types/market.ts`
- `src/store/useAppStore.ts`
- `src/components/alerts/CreateAlertDialog.tsx`
- `src/components/alerts/TriggeredAlertModal.tsx`
- `src/components/layout/AlertsPanel.tsx`
- `src/components/layout/TopToolbar.tsx`
- `src/components/layout/RightMarketDock.tsx`
- `src/components/chart/CandlestickChartWorkspace.tsx`
- `src/utils/alert-audio.ts`
- `src/test/PriceAlertSystem.test.ts`
- `src/test/LargeOrder3DBallsAudit.test.tsx`
- `backend/app/api/__init__.py`
- `backend/app/market_data/__init__.py`
- `backend/app/market_data/orderbook_engine.py`
- `backend/app/market_data/subscription_scheduler.py`
- `backend/app/market_data/byte_budget.py`

---

## 17. Confirmation of Zero Production Source Modifications

This task was executed strictly in **READ-ONLY ARCHITECTURE AUDIT** mode. Exactly **0** lines of production application code, Electron handlers, or backend services were modified.

---

## 18. Final Git Working-Tree Status

All pre-existing working-tree modifications from Phases 0–5 remain 100% preserved. Only new audit documentation (`ISTS_6_1_SCANNER_ARCHITECTURE_CAPABILITY_AUDIT_REPORT.md` and `INSIDERVIEW_SCANNER_FEATURE_ACCEPTANCE_MATRIX.md`) and tracking updates were added.

---

## 19. Requirement Classifications

- **Architecture Audit & Gap Analysis:** PASS
- **Declarative Configuration Model:** PASS (Design defined)
- **Shared Market Data Integration:** PASS (Design defined)
- **Big Executed-Order Detection:** PASS (Design defined)
- **Resting Liquidity Wall Detection (`OB-06`):** PASS (Design defined)
- **Provider Capability Matrix:** PASS
- **Alert Engine & Cooldown Architecture:** PASS (Design defined)
- **Dedicated Scanner UI/UX Structure:** PASS (Design defined)
- **Phase 6 Implementation Roadmap:** PASS

---

## 20. Explicit Acceptance Recommendation

> **RECOMMENDATION: FORMALLY ACCEPT TASK ISTS-6.1 (READ-ONLY AUDIT)**  
> - Mark `ISTS-6.1` as **PASS / ACCEPTED**.  
> - Maintain Phase 6 as **IN PROGRESS**.  
> - Maintain Program Stabilization Progress at **59.00%** (no progress awarded for audit alone).  
> - Strictly lock Legacy Development Baseline at **46.00%**.  
> - Authorize progression to **ISTS-6.2: Declarative Scanner Script Configuration Engine & Safe Runtime**.
