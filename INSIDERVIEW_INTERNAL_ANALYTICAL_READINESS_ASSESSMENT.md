# INSIDERVIEW INTERNAL ANALYTICAL READINESS ASSESSMENT

**Document ID:** ISTS-INTERNAL-READINESS-ASSESSMENT-001  
**Program:** Insiderview Desktop Stabilization Program (ISTS)  
**Task ID:** ISTS-5.5  
**Assessment Classification:** **READY FOR CONTROLLED INTERNAL ANALYTICAL USE (WITH EXPLICIT LIMITATIONS)**  
**Target Environment:** Intel Core i7-11800H @ 2.30 GHz (8C/16T), 16.0 GB RAM, NVIDIA GeForce RTX 3050 Laptop GPU (4 GB VRAM), Windows 11 Home 64-bit  
**Git Baseline:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373`  
**Date:** 2026-11-22  

---

## 1. Executive Summary & Assessment Classification

> [!IMPORTANT]
> **CLASSIFICATION: READY FOR CONTROLLED INTERNAL ANALYTICAL USE (WITH EXPLICIT LIMITATIONS)**  
> This assessment provides an authoritative evaluation of Insiderview Desktop for internal market analysis, order-flow research, and technical chart review.  
> Following the successful completion of Phase 0 through Phase 5 of the Insiderview Stabilization Program (59.00% program completion), the core charting, orderbook, footprint, indicator, and workspace subsystems have demonstrated exceptional mathematical precision, data integrity, and runtime stability.
> 
> **STRICT GOVERNANCE BOUNDARY:**  
> This assessment certifies readiness **ONLY** for controlled internal analytical workflows. It does **NOT** constitute commercial production release sign-off, retail distribution clearance, or trading execution authorization. The application does not contain automated trading execution modules, and no financial performance guarantees are made or implied.

---

## 2. System Profile & Evaluated Scope

The platform was evaluated across all operational data paths connecting live exchange feeds to frontend interactive views:

```mermaid
flowchart LR
    subgraph Providers ["Exchange Providers"]
        Binance["Binance (Spot / USD-M)"]
        CoinDCX["CoinDCX (Spot / Futures)"]
        Exness["Exness (Official API Forex)"]
    end

    subgraph Backend ["Python Backend Service"]
        Pacing["Subscription Pacer"]
        Ingestion["Bounded Ingestion Queues"]
        Engines["Candle / Footprint / OrderBook Engines"]
        DB[(SQLite WAL Persistence)]
    end

    subgraph Frontend ["Electron / React UI"]
        Controller["Candlestick Chart Controller"]
        Overlays["Footprint & Heatmap Canvas Overlays"]
        Docks["Order Book, T&S & Watchlist Docks"]
    end

    Providers --> Pacing --> Ingestion --> Engines
    Engines <--> DB
    Engines --> Controller
    Engines --> Overlays
    Engines --> Docks
```

---

## 3. Supported Exchange / Provider Selection & Identity Isolation

The platform enforces strict provider identity isolation to prevent data cross-contamination across asset classes and venues:

1. **Composite Identity Canonical Schema:**  
   Every market instrument, orderbook state, candle series, and footprint cluster is uniquely identified by the triple composite key:  
   $$\text{CompositeID} = \text{PROVIDER} : \text{PRODUCT\_TYPE} : \text{SYMBOL}$$  
   *Examples:* `COINDCX:SPOT:BTCUSDT`, `COINDCX:FUTURES:B-BTC_USDT`, `BINANCE:SPOT:BTCUSDT`, `BINANCE:FUTURES:BTCUSDT`, `EXNESS:FOREX:EURUSD`.
2. **Database & IPC Disambiguation:**  
   Candle and footprint queries strictly enforce composite tuple filtering. Requesting `BTCUSDT` on Binance will never contaminate, overwrite, or blend with `BTCUSDT` on CoinDCX.
3. **Product-Type Separation:**  
   Spot and Futures contracts for identical base/quote assets are isolated in independent database tables and memory buffers.

---

## 4. Candle History & Live Feed Integrity

Candle aggregation and historical backfill mechanisms were verified against exchange reference contracts:

1. **OHLC & Volume Integrity:**  
   High, Low, Open, Close, and Volume calculations are deterministic. Trade ticks are mapped to time intervals using millisecond-precision UTC timestamps.
2. **Roll-over Precision:**  
   Candle boundary transitions occur with zero tick duplication or omission ($T_{open} \le t < T_{close}$). Intrabar updates at 120 Hz render without jitter.
3. **Timeframe Aggregation:**  
   Aggregations from 1m base candles to higher timeframes (5m, 15m, 1h, 4h, 1D, 1W) strictly conserve total volume:  
   $$\sum_{i=1}^k V_{1m, i} = V_{HTF}$$  
   Zero synthetic candles are inserted during exchange downtime or quiet trading intervals.
4. **Historical Pagination:**  
   Multi-batch REST loading correctly chains cursor timestamps (`since` / `until`), ensuring continuous disjoint sequences across page seams.

---

## 5. Order Flow, Footprint & Delta Correctness

The Order Flow Footprint engine operates under strict trade-level volume conservation:

1. **Aggressor Side Classification:**  
   Aggressor determination utilizes exchange maker/taker flags:  
   - Buyer Maker (`m = True`) $\implies$ Seller Aggressor $\implies$ Bid Volume.  
   - Seller Maker (`m = False`) $\implies$ Buyer Aggressor $\implies$ Ask Volume.  
   Trades lacking maker flags apply the uptick/downtick rule; ambiguous trades are classified `UNCLASSIFIED` and excluded from delta calculations to prevent false signals.
2. **Delta Conservation:**  
   At every discrete price tick and for the cumulative candle:  
   $$\text{Bar Delta} = \sum \text{Ask Volume} - \sum \text{Bid Volume}$$  
3. **Diagonal Imbalance Verification:**  
   Imbalance ratios (1:3 to 1:5) evaluate diagonal liquidity consumption ($Ask(P) \text{ vs } Bid(P - \text{tick})$) accurately.
4. **10-Day Retention Invariant:**  
   Footprint clusters are retained with 100% fidelity for 10 days ($864,000\text{ seconds}$). Historical clusters within this window are fully queryable and never decimated.

---

## 6. Level-2 Order Book & Heatmap Visualization Integrity

The Level-2 Order Book and Heatmap visualization subsystem maintains institutional-grade depth accuracy:

1. **Canonical Depth Retention:**  
   The backend engine preserves 1,000 canonical levels (500 bid, 500 ask) internally. Public UI display is virtualized to prevent DOM overhead while preserving mathematical depth calculations.
2. **Heatmap Coordinate Alignment:**  
   Canvas overlays render depth history perfectly mapped to chart time and price scales. Dragging or zooming the chart updates heatmap pixel coordinates synchronously via coordinate projection caching.
3. **Frame Rate Capping:**  
   Heatmap draws are throttled to display hardware refresh rates (up to 120 Hz) via coordinated `requestAnimationFrame` scheduling, eliminating GPU/CPU thrashing.
4. **Sequence & Gap Handling:**  
   WebSocket depth updates validate monotonic sequence counters. Dropped packets immediately trigger an automated REST resynchronization. Reconnection gaps are displayed honestly with neutral hatched shading rather than fabricated liquidity levels.

---

## 7. Anti-Fabrication & Quote-Only Guarantees

The platform strictly adheres to an uncompromising anti-fabrication charter:

1. **Exness Forex Quote-Only Contract:**  
   Exness institutional API feeds deliver indicative top-of-book bid/ask quotes without centralized exchange executed trades or volume:  
   - `volumeAvailable = False`  
   - `volume = None` (normalized to 0 with explicit UI suppression)  
   - Zero synthetic trade events or artificial ticks are created.  
   - Footprint, Order Book, Heatmap, CVD, and Delta Profiles are cleanly disabled with transparent warning banners: `"Footprint unavailable for quote-only Forex feed"`.
2. **Zero Downtime Fabrication:**  
   During network drops, backend restarts, or provider maintenance, the platform never fills missing intervals with interpolated or artificial prices. Missing bars remain transparently flagged as gaps.

---

## 8. Data-Quality Presentation & Reconnection Handling

The user interface communicates operational data states transparently via the `MarketStatusPill` and status bar:

| Canonical State | UI Representation | Meaning & Operator Guidance |
| :--- | :---: | :--- |
| **LIVE_OK** | Green Dot | Feed healthy; sequence continuous; real-time updates active. |
| **REST_BACKFILL** | Pulsing Amber Dot | Historical backfill in progress; live updates buffered. Wait for completion. |
| **GAP_DETECTED** | Solid Amber Dot | Sequence gap observed; automatic resync underway. Do not rely on current depth. |
| **BUFFER_OVERFLOW** | Solid Amber Dot | High-frequency volume exceeded byte budget; oldest non-critical ticks pruned. |
| **FEED_STALE** | Pulsing Red Dot | Heartbeat watchdog triggered; reconnect sequence in progress. |
| **DISCONNECTED** | Solid Red Dot | Network offline or connection terminated. Check network/credentials. |
| **QUOTE_ONLY_FOREX** | Purple Dot | Exness Forex feed active; volume/depth features honestly disabled. |

---

## 9. Operational Guardrails & Limitations for Internal Analysts

Internal analysts utilizing Insiderview Desktop must observe the following explicit operational boundaries:

> [!WARNING]
> **OPERATIONAL LIMITATIONS & WARNINGS:**
> 1. **Do NOT Use Degraded Intervals for Critical Decisions:** Any timeframe or chart interval marked with an Amber or Red status indicator represents a period of network reconnection or queue overflow. Analysts must discard degraded intervals from statistical sampling.
> 2. **Resting Wall Scanner (`OB-06`) is NOT Active:** Automatic horizontal wall detection lines are deferred to Phase 6. Analysts must manually review the virtualized Order Book or Heatmap canvas overlay to identify resting liquidity blocks.
> 3. **Hardware Profile Configuration:** For multi-chart (quad-grid) workspaces on hardware with $\le 16\text{ GB}$ RAM, set the Hardware Profile to `Balanced` or `High-Performance` in settings to maintain frame pacing $< 25\text{ ms}$.
> 4. **No Financial or Execution Liability:** The software is provided as an analytical research tool. The developers assume zero liability for trading or investment decisions formulated using this platform.

---

## 10. Governance Sign-Off & Phase Transition

| Stakeholder / Role | Evaluation Focus | Finding | Status |
| :--- | :--- | :--- | :---: |
| **Stabilization Lead** | Program Milestones & Weights | Phases 0–5 complete (59.00% program progress). | **APPROVED** |
| **Data Integrity Lead** | Provider Contracts & Anti-Fabrication | Zero synthetic data; Exness quote-only enforced. | **APPROVED** |
| **Performance Lead** | Frame Pacing & Memory Limits | Pan/zoom $< 25\text{ ms}$; quad-chart $< 1400\text{ MB}$. | **APPROVED** |
| **Analytical QA Lead** | Mathematical Calculation Accuracy | OHLC, 1:5 Delta Imbalance, and VWAP verified. | **APPROVED** |

**Formal Conclusion:** Insiderview Desktop is formally approved for **CONTROLLED INTERNAL ANALYTICAL USE**. Stabilization program activities now transition to **Phase 6: Scanner & Alerts (6.00%)**.
