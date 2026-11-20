# INSIDERVIEW DESKTOP — COMMERCIAL PRODUCTION AUDIT & ROADMAP

**Project:** Insiderview Desktop (Windows Native Professional Trading & Market Analysis Platform)  
**Target:** Commercial Production Grade (Institutional & Retail Sellable Software)  
**Standard:** Zero lag, non-misleading math, institutional reliability, resilient multi-broker feeds, sub-5ms calculation latency, strict RAM/CPU bounds, Windows DPAPI enterprise security.

---

## 1. Executive Summary & Architecture Audit

Following a rigorous deep-dive into the entire repository (`src/`, `backend/`, `electron/`, `scripts/`, `tests/`), Insiderview Desktop possesses an exceptionally strong architectural foundation:
- **UI & Presentation:** React 19 + TypeScript + Electron 35 + TradingView `lightweight-charts` v5.0.0.
- **Engine & Core:** Custom high-frequency OrderBook engine, Footprint/Cluster engine, CVD calculation, and Canvas overlays.
- **Backend Sidecar:** Python 3.12 + FastAPI + SQLite (WAL Mode, Async `aiosqlite`), with automated retention pruning and multi-broker feeds (CoinDCX, Binance, Exness, Fyers).
- **Security:** Windows DPAPI credential encryption, IPC frame validation, zero hardcoded secrets.

### Current Audit Gaps Identified (Pre-Production Deficiencies)

| Component | Current State | Production Requirement for Commercial Sale | Severity |
| :--- | :--- | :--- | :---: |
| **Backend Tests** | 3/142 tests failing (`test_phase4_auth`, `test_exness`, `test_heatmap`) | 100% passing test suite across all Python test cases | High |
| **Frontend Tests** | 20/488 tests failing (canvas mock, screenshot, UI async timings) | 100% passing Vitest suite with zero mock regressions | High |
| **Chart Types** | 7 types (Candle, Line, Heikin Ashi, Renko, Footprint, Footprint Inner, Volume Candles) | Add Area, Bar (OHLC), Baseline, and Hollow Candles | Medium |
| **Indicator Suite** | Only 7 indicators (SMA, EMA, BB, VWAP, RSI, Volume, CVD) | Full Pro Suite: MACD, ATR, Supertrend, Stochastic, ADX, Ichimoku, Hull MA, WMA, OBV, Pivot Points | High |
| **Broker Feeds** | Binance, CoinDCX, Exness, Fyers (Samco missing from UI) | Complete Samco Settings Modal + seamless Multi-Broker Feed manager | High |
| **Data Retention** | 90-day pruning deletes historical backtesting data at startup | Guarded retention: only prune high-frequency tick snapshots, preserve canonical candles | Critical |
| **WebSocket Resiliency** | Connection state tracked, but reconnect jitter buffer can drop ticks | Ring buffer with zero-drop backpressure queue and client heartbeat | High |
| **RAM & CPU** | Background spikes during dense 50+50 orderbook streaming | DOM virtualization, Canvas requestAnimationFrame batching, garbage collection optimization | High |

---

## 2. Commercial Production Work Breakdown & Progress

```
[░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░] 0% COMPLETE (Starting Blueprint)
```

### Milestone Breakdown (Target: 100% Commercial Grade)

- [ ] **Phase 1: Zero-Failure Stability & Core Engine Hardening (0% → 20%)**
  - Fix all 3 backend test failures (event loop locks, candle retention guard, heatmap column indexing).
  - Fix frontend screenshot & canvas test mocks (`quadraticCurveTo`, async query timeouts).
  - Guarantee 100% clean test passes on both backend and frontend.

- [ ] **Phase 2: Complete Pro Indicator Engine & Math Verification (20% → 40%)**
  - Implement MACD (12, 26, 9) with Signal line & Histogram.
  - Implement ATR (Average True Range, Wilder smoothing).
  - Implement Supertrend (ATR Multiplier + Upper/Lower bands with directional flip).
  - Implement Stochastic Oscillator (%K, %D with overbought/oversold bands).
  - Implement ADX (Average Directional Index with +DI / -DI).
  - Implement Ichimoku Cloud (Tenkan, Kijun, Senkou A/B, Chikou Span).
  - Implement Hull Moving Average (HMA) and Weighted Moving Average (WMA).
  - Implement On-Balance Volume (OBV).
  - Verify mathematical accuracy against TradingView benchmarks (zero lag, non-repainting).

- [ ] **Phase 3: Complete Chart Types & Timeframe Matrix (40% → 55%)**
  - Implement **Area Chart** with gradient background fill.
  - Implement **Bar Chart** (OHLC vertical bars with tick notches).
  - Implement **Baseline Chart** (dual-color fill above/below reference level).
  - Implement **Hollow Candlestick Chart** (authentic hollow/filled body rules).
  - Multi-timeframe engine: 1s, 5s, 15s, 30s, 1m, 3m, 5m, 15m, 30m, 1h, 2h, 4h, 1D, 1W, 1M with dynamic aggregation.

- [ ] **Phase 4: Broker & Exchange Expansion (Samco + Fyers + Exness + Binance + CoinDCX) (55% → 70%)**
  - Create `SamcoSettingsModal.tsx` and integrate Samco broker authentication & feed connector.
  - Provide unified broker connection manager with visual live ping, packet loss, and status indicator.
  - Secure all credentials using Windows DPAPI encryption (zero plain-text storage).

- [ ] **Phase 5: High-Frequency WebSocket, Zero-Lag Data Handling & Storage (70% → 85%)**
  - SQLite WAL tuning (`synchronous=NORMAL`, `journal_size_limit=64MB`, memory-mapped I/O).
  - Non-blocking WebSocket ingestion with adaptive batching (dispatch to UI at 60fps/120fps via requestAnimationFrame).
  - Zero-lag orderbook depth processing with guaranteed sequence number continuity.

- [ ] **Phase 6: CPU, RAM & Rendering Optimization (85% → 95%)**
  - DOM virtualization for OrderBook and Time & Sales.
  - OffscreenCanvas caching for Footprint and Heatmap overlays.
  - Memory leak verification (event listener disposal, chart series cleanup).
  - Benchmark against BENCH-003 standards: SCE CPU $\le 20\%$, RAM $\le 1100\text{ MB}$.

- [ ] **Phase 7: Commercial Polish, Licensing & Installer Packaging (95% → 100%)**
  - Professional installer with code signing verification.
  - Error boundary protections so no runtime error crashes the terminal.
  - Final end-to-end commercial validation.
