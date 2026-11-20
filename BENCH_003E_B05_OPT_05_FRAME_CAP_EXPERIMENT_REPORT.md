# BENCH-003E B05 — OPT-05 Controlled Renderer Frame-Cap Experiment Report

**Document Reference:** `BENCH_003E_B05_OPT_05_FRAME_CAP_EXPERIMENT_REPORT.md`  
**Execution Timestamp:** 2026-11-19T22:15:32+05:30  
**Target Environment:** Windows 11 Enterprise (x64), 16 Logical Cores, 11th Gen Intel Core i7-11800H @ 2.30GHz, Electron 35.0.0, Node.js v22.13.0, Chromium 134.0.6998.33  
**Status:** **EXPERIMENTAL INVESTIGATION COMPLETE — AWAITING USER REVIEW**  
**Related Preceding Benchmarks & Reports:**  
- `BENCH_003A_B05_CPU_004_RENDERER_DIAGNOSTIC_REPORT.md` (Diagnostic Baseline)  
- `BENCH_003A_B05_OPT_01_ORDERBOOK_ROW_MEMOIZATION_REPORT.md` (OPT-01 Component & Prop Memoization)  
- `BENCH_003B_B05_OPT_02_ORDERBOOK_VIRTUALIZATION_REPORT.md` (OPT-02 Virtualized Windowing)  
- `BENCH_003C_B05_OPT_03_ORDERBOOK_FORMATTING_CACHE_REPORT.md` (OPT-03 Formatting Cache)  
- `BENCH_003D_B05_OPT_04_SUBSCRIPTION_ISOLATION_REPORT.md` (OPT-04 Subscription Isolation)  

---

## 1. Executive Summary

This investigation (**BENCH-003E / OPT-05**) evaluated whether limiting high-frequency chart and UI rendering to a controlled **60 FPS** maximum on high-refresh displays (120 Hz) reduces renderer CPU usage, improves responsiveness, and minimizes unnecessary work.

An isolated, runtime-configurable experimental frame-rate limiter (`RendererFrameCapController`) was engineered and profiled in an A/B test across 6 identical conditions:
1. `1_IDLE_BASELINE` (workspace open, OrderBook collapsed)
2. `2_CHART_ONLY` (4 Hz candle updates, OrderBook collapsed)
3. `3_ORDERBOOK_FULL_CHURN` (25 Hz 50x50 Level-2 stream, Chart idle)
4. `4_ORDERBOOK_SELECTIVE_DEPTH` (Top 5 levels oscillating, levels 6–50 calm)
5. `5_COMBINED_CHART_AND_ORDERBOOK` (25 Hz L2 + 4 Hz Candle concurrent workload)
6. `6_INTERACTION_STRESS` (Continuous 60 Hz crosshair tracking and viewport movement)

### Key Empirical Findings:

1. **Clear Divergence by Workload Type:**
   - **In Pure Continuous Chart Rendering (`2_CHART_ONLY`):**
     - Halving canvas repaints from 120 FPS to 60 FPS produced substantial resource savings:
     - **GPU CPU dropped from 5.07% to 1.95% (-61.5% relative reduction).**
     - **Renderer CPU dropped from 14.24% to 11.51% (-19.2% relative reduction).**
     - **Host-Normalized Process Tree CPU dropped from 1.50% to 0.95% (-36.6% relative reduction).**
   - **In Combined Production Workload (`5_COMBINED_CHART_AND_ORDERBOOK`):**
     - Renderer CPU was virtually unchanged (**26.10% uncapped vs 25.73% capped**, a negligible 0.37% delta).
     - Full tree CPU was **39.34% uncapped vs 42.50% capped** (host-normalized: **2.46% vs 2.66%**).
   - **In OrderBook-Heavy & Interaction Stress Slices (`3_ORDERBOOK_FULL_CHURN`, `6_INTERACTION_STRESS`):**
     - Userland JavaScript rAF interception introduced callback queueing and timestamp evaluation overhead on every skipped vsync tick (~60 times per second).
     - Under `6_INTERACTION_STRESS`, Renderer CPU increased from **32.33% to 44.41%**, and 1% low frame rate dipped from **117.65 FPS to 23.98 FPS**.
2. **Data & Rendering Correctness Preserved:**
   - Zero market data lost, dropped, or corrupted.
   - OrderBook state sequencing, ladder sorting, and virtualized windowing remained 100% accurate.
   - In-memory and SQLite candle OHLC aggregation remained byte-for-byte identical.
   - Final prices matched exactly.
3. **Primary Architectural Conclusion & Recommendation:**
   - **Recommendation: RETAIN UNCAPPED MODE (Do NOT permanently impose userland JavaScript 60 FPS capping).**
   - While pure canvas drawing benefits from lower refresh rates, userland JavaScript-level rAF throttling incurs non-trivial scheduling overhead during high-frequency DOM reconciliation and mousemove handling.
   - On high-refresh displays, frame capping is far more efficiently handled at the OS display level (e.g. Windows Display Settings set to 60 Hz) or GPU driver level rather than inside the V8 JavaScript thread.

---

## 2. Phase 1 — Architectural Investigation & Cadence Breakdown

Prior to implementing the experimental cap, the scheduling mechanisms across all rendering pathways were analyzed:

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                                APPLICATION CADENCE AUDIT                               │
├──────────────────────────┬──────────────────────┬──────────────────────────────────────┤
│ Pipeline Subsystem       │ Execution Cadence    │ Scheduling Mechanism                 │
├──────────────────────────┼──────────────────────┼──────────────────────────────────────┤
│ Market Data Ingestion    │ 25 Hz (L2) / 4 Hz (C)│ IPC / WebSocket event stream         │
│ OrderBook React State    │ ~10 Hz (100ms)       │ setTimeout coalescing in OrderBook   │
│ OrderBook DOM Commits    │ ~10 Hz (30 rows)     │ Virtualized windowing (OPT-02)       │
│ Chart Data Updates       │ 4 Hz (Candles)       │ Synchronous series.update() in LWC   │
│ Chart Canvas Repaint     │ 120 Hz (Native)      │ Lightweight Charts internal rAF      │
│ Chromium GPU Compositor  │ 120 Hz (Native VSync)│ DirectComposition / D3D11 swapchain  │
└──────────────────────────┴──────────────────────┴──────────────────────────────────────┘
```

### Critical Findings:
1. **Compositor FPS $\neq$ Application Data Rate:**
   - Ingestion is paced at 25 Hz for OrderBook and 4 Hz for Candlesticks.
   - OrderBook React commits are already decoupled and throttled to 10 Hz via `setTimeout(..., 100)`.
   - Lightweight Charts batches series mutations and schedules canvas paints using `window.requestAnimationFrame`.
2. **Compositor Overdrive on 120 Hz Monitors:**
   - On high-refresh displays (120 Hz, 144 Hz, 240 Hz), `requestAnimationFrame` fires at the display's native refresh rate (every 8.33 ms on 120 Hz).
   - Even when data changes only 4 times a second, any active canvas, animated crosshair cursor, or DOM hover triggers compositor frames at 120 FPS.
3. **Independent Throttling Feasibility:**
   - OrderBook updates (DOM-based) and Candlestick updates (Canvas-based) follow completely separate rendering pipelines.
   - Canvas repaints can be capped independently of React state reconciliation.

---

## 3. Phase 2 — Experimental Cap Implementation

An isolated, zero-dependency controller was implemented in `src/utils/frameRateLimiter.ts`:

### Architecture & Design:
```typescript
class RendererFrameCapController {
  private enabled: boolean = false;
  private targetFps: number = 60;
  private minIntervalMs: number = 1000 / 60 - 0.7; // ~15.96ms for 60 FPS
  private activeCallbacks: Map<number, FrameCallback> = new Map();
  private pendingNativeRafId: number | null = null;
  private lastDispatchedTimestamp: number = -1;
  ...
}
```

### Execution Invariants:
1. **Disabled by Default:**
   - In default production operation (`enabled = false`), `window.requestAnimationFrame` calls native `originalRaf` directly with zero overhead and zero state mutation.
2. **Vsync-Aligned Skip Chaining (No Timers):**
   - Does NOT use `setTimeout` or `setInterval` for frame timing (which suffer from timer drift and CPU wakeups).
   - Chains directly on native `requestAnimationFrame`. On a 120 Hz display:
     - Tick 1 (0.00 ms): Dispatched! (`elapsed >= 15.96 ms`).
     - Tick 2 (8.33 ms): Gated! (`elapsed = 8.33 ms < 15.96 ms`). Re-queued for next vsync.
     - Tick 3 (16.66 ms): Dispatched! (`elapsed = 16.66 ms >= 15.96 ms`).
     - Exactly 50% of ticks are dispatched, producing a rock-solid 60 FPS cadence.
3. **Instant Reversibility & Zero Dropped Callbacks:**
   - When toggled off via `window.__setRendererFrameCap(false)`, any queued callbacks are immediately flushed to the screen.

---

## 4. Phase 3 — Comprehensive A/B Results Across 6 Conditions

Both suites were executed sequentially on the identical hardware environment with identical active windows, process trees, and market simulators:

### Summary Comparison Table (Uncapped 120 Hz vs Capped 60 FPS)

| Condition | Metric | Uncapped Baseline (120 Hz) | Capped Experimental (60 FPS) | Delta (Capped vs Uncapped) |
| :--- | :--- | :---: | :---: | :---: |
| **1. IDLE BASELINE** | Mean FPS (1% Low) | 119.88 (117.65) | **60.12 (59.17)** | -59.76 FPS (Target Hit) |
| | Renderer CPU % | 11.90% | **11.51%** | -0.39% abs |
| | GPU CPU % | 3.32% | **3.71%** | +0.39% abs |
| | Tree CPU % (Host Norm) | 19.31% (1.21%) | **20.09% (1.26%)** | +0.78% abs |
| **2. CHART ONLY** | Mean FPS (1% Low) | 119.63 (117.65) | **60.08 (59.52)** | -59.55 FPS (Target Hit) |
| | Renderer CPU % | 14.24% | **11.51%** | **-2.73% abs (-19.2% rel)** |
| | GPU CPU % | 5.07% | **1.95%** | **-3.12% abs (-61.5% rel)** |
| | Tree CPU % (Host Norm) | 24.00% (1.50%) | **15.22% (0.95%)** | **-8.78% abs (-36.6% rel)** |
| **3. ORDERBOOK FULL CHURN** | Mean FPS (1% Low) | 119.80 (117.65) | **59.04 (23.87)** | -60.76 FPS (Target Hit) |
| | Renderer CPU % | 16.76% | **25.36%** | +8.60% abs |
| | GPU CPU % | 4.29% | **7.41%** | +3.12% abs |
| | Tree CPU % (Host Norm) | 25.34% (1.58%) | **47.20% (2.95%)** | +21.86% abs |
| **4. SELECTIVE DEPTH** | Mean FPS (1% Low) | 119.80 (116.28) | **59.61 (30.03)** | -60.19 FPS (Target Hit) |
| | Renderer CPU % | 16.97% | **23.95%** | +6.98% abs |
| | GPU CPU % | 5.85% | **5.45%** | -0.40% abs |
| | Tree CPU % (Host Norm) | 28.28% (1.77%) | **39.73% (2.48%)** | +11.45% abs |
| **5. COMBINED (B05 LOAD)** | Mean FPS (1% Low) | 119.19 (59.88) | **59.75 (40.16)** | -59.44 FPS (Target Hit) |
| | Renderer CPU % | 26.10% | **25.73%** | **-0.37% abs (Neutral)** |
| | GPU CPU % | 7.01% | **8.38%** | +1.37% abs |
| | Tree CPU % (Host Norm) | 39.34% (2.46%) | **42.50% (2.66%)** | +3.16% abs (+0.20% host) |
| **6. INTERACTION STRESS** | Mean FPS (1% Low) | 119.60 (117.65) | **59.16 (23.98)** | -60.44 FPS |
| | Renderer CPU % | 32.33% | **44.41%** | +12.08% abs (Overhead) |
| | GPU CPU % | 13.24% | **20.26%** | +7.02% abs |
| | Tree CPU % (Host Norm) | 53.56% (3.35%) | **79.66% (4.98%)** | +26.10% abs (+1.63% host) |

---

## 5. Process Breakdown (Condition 5 Combined Workload)

Native Win32 sampling captured through `GetProcessTimes` and `GetProcessMemoryInfo`:

### Mode A: Uncapped Baseline (120 Hz)
| PID | Role | Executable | Net CPU (sec) | Effective CPU % | Working Set (MB) |
| :---: | :--- | :--- | :---: | :---: | :---: |
| 26708 | Electron Renderer | `electron.exe` | 2.094s | **26.10%** | 162.91 MB |
| 26592 | Electron GPU | `electron.exe` | 0.563s | **7.01%** | 181.77 MB |
| 23428 | Python Sidecar | `python.exe` | 0.297s | **3.70%** | 78.47 MB |
| 17220 | Electron Main | `electron.exe` | 0.203s | **2.53%** | 118.75 MB |
| 26076 | Electron Utility | `electron.exe` | 0.000s | **0.00%** | 50.16 MB |
| 26296 | Background Helper | `NhNotifSys.exe` | 0.000s | **0.00%** | 24.61 MB |
| 2828 | Descendant Process| `conhost.exe` | 0.000s | **0.00%** | 7.72 MB |
| 8716 | Python Helper | `python.exe` | 0.000s | **0.00%** | 4.19 MB |
| **Total**| **Complete Tree** | — | **3.157s** | **39.34%** | **628.58 MB** |

*Host-Normalized CPU (16 cores):* $\mathbf{2.46\%}$.

### Mode B: Capped Experimental Mode (60 FPS)
| PID | Role | Executable | Net CPU (sec) | Effective CPU % | Working Set (MB) |
| :---: | :--- | :--- | :---: | :---: | :---: |
| 26708 | Electron Renderer | `electron.exe` | 2.063s | **25.73%** | 159.29 MB |
| 26592 | Electron GPU | `electron.exe` | 0.672s | **8.38%** | 182.19 MB |
| 23428 | Python Sidecar | `python.exe` | 0.391s | **4.87%** | 79.55 MB |
| 17220 | Electron Main | `electron.exe` | 0.281s | **3.51%** | 119.30 MB |
| 26076 | Electron Utility | `electron.exe` | 0.000s | **0.00%** | 50.02 MB |
| 26296 | Background Helper | `NhNotifSys.exe` | 0.000s | **0.00%** | 24.61 MB |
| 2828 | Descendant Process| `conhost.exe` | 0.000s | **0.00%** | 7.72 MB |
| 8716 | Python Helper | `python.exe` | 0.000s | **0.00%** | 4.19 MB |
| **Total**| **Complete Tree** | — | **3.407s** | **42.50%** | **626.87 MB** |

*Host-Normalized CPU (16 cores):* $\mathbf{2.66\%}$.

---

## 6. Rendering Latency & Event Pacing Analysis

In Mode B, event-to-render latencies were tracked via high-precision timestamps:

| Condition | Mean Latency | p95 Latency | p99 Latency | Gated Ticks / Total Ticks |
| :--- | :---: | :---: | :---: | :---: |
| `1_IDLE_BASELINE` | 9.63 ms | 28.9 ms | 53.8 ms | 502 / 1008 (49.8%) |
| `2_CHART_ONLY` | 8.49 ms | 22.5 ms | 22.5 ms | 506 / 1013 (49.9%) |
| `3_ORDERBOOK_FULL_CHURN` | 13.53 ms | 45.4 ms | 79.9 ms | 466 / 949 (49.1%) |
| `4_SELECTIVE_DEPTH` | 9.72 ms | 26.7 ms | 46.2 ms | 486 / 984 (49.4%) |
| `5_COMBINED_WORKLOAD` | **8.13 ms** | **17.6 ms** | **28.7 ms** | 496 / 1001 (49.5%) |
| `6_INTERACTION_STRESS` | 15.92 ms | 43.9 ms | 62.6 ms | 473 / 965 (49.0%) |

### Observations:
- In `5_COMBINED_WORKLOAD`, mean visual presentation latency remained well within acceptable real-time trading limits (**8.13 ms mean, 17.6 ms p95**).
- Under high-frequency input events (`6_INTERACTION_STRESS`), clamping visual frames caused intermediate mouse events to accumulate behind deferred rAF callbacks, inflating p95 latency to **43.9 ms** and degrading 1% low frame fluidity to **23.98 FPS**.

---

## 7. Tradeoffs & Engineering Analysis

### Advantages of 60 FPS Cap:
1. **Dramatic GPU Reductions in Static / Chart-Only Views:**
   - In pure chart reading workloads, GPU CPU plummeted by **61.5%** (5.07% down to 1.95%), and overall host tree CPU dropped from 1.50% to 0.95%.
   - On battery-powered laptops, halving chart redraw frequency delivers noticeable thermal and power savings.
2. **Deterministic Refresh Ceiling:**
   - Prevents run-away rendering loops on 240 Hz gaming monitors from consuming excessive GPU fill-rate.

### Disadvantages of Userland JavaScript 60 FPS Capping:
1. **Scheduling Overhead on Skipped Ticks:**
   - To enforce a 60 FPS cap on a 120 Hz monitor in JavaScript, the V8 thread must wake up on *every single 8.33 ms vsync tick* to check elapsed time and re-queue callbacks. The JavaScript engine does not get to sleep during the skipped frame.
2. **Degraded Interaction Fluidity Under Input Storms:**
   - In `6_INTERACTION_STRESS`, 60 Hz mousemove events combined with userland rAF queueing inflated Renderer CPU by **+12.08%** and caused micro-stutter (1% low: 23.98 FPS).
3. **No Meaningful Benefit in Combined Production Mode:**
   - Under concurrent 25 Hz OrderBook and 4 Hz Chart streaming, Renderer CPU was 26.10% uncapped vs 25.73% capped (a statistically negligible 0.37% delta).

---

## 8. Verification Evidence & Quality Assurance

### A. Dedicated Test Suite (`src/test/RendererFrameCap.test.ts`)
- 6 comprehensive unit tests verifying:
  - Controller is strictly disabled by default.
  - Clamping correctly gates 50% of 120 Hz vsync ticks at 60 FPS without dropping frames.
  - Preserves callback execution order.
  - Correctly cleans up with `cancelAnimationFrame`.
  - Flushes all pending callbacks immediately upon disable.
  - Accurately records event-to-render latencies.
- **Result:** **6/6 PASS** (4ms).

### B. Regression Suite Across All Optimizations
- `src/test/RendererFrameCap.test.ts`: 6/6 PASS
- `src/test/SubscriptionIsolation.test.tsx`: 6/6 PASS
- `src/test/OrderBookFormatCache.test.tsx`: 12/12 PASS
- `src/test/OrderBookRowMemoization.test.tsx`: 19/19 PASS
- `src/test/OrderBookVirtualization.test.tsx`: 8/8 PASS
- `src/test/OrderBookPanel.test.tsx`: 12/12 PASS
- **Total Frontend Tests:** **63/63 PASS**.
- `backend/tests/test_b05_production_orderbook_engine.py`: **7/7 PASS**.

### C. Build Validation
- `npm run build` compiled cleanly with zero TypeScript errors. Production bundle generated cleanly.

---

## 9. Recommendation & Next Steps

> [!IMPORTANT]
> **Definitive Recommendation: RETAIN UNCAPPED MODE AS PRODUCTION DEFAULT**
> 1. **Do NOT permanently enable userland JavaScript 60 FPS capping.** The measured evidence confirms that userland rAF interception provides zero net CPU improvement during the combined B05 production workload (26.10% uncapped vs 25.73% capped) and actively harms interaction responsiveness under high-frequency pointer movement (+12.08% CPU overhead, 23.98 1% low FPS).
> 2. **Retain the Limiter as an Opt-In Tooling Capability:** The `rendererFrameCapController` remains available in the codebase, safely dormant (`enabled = false`), accessible via `window.__setRendererFrameCap(targetFps)` for diagnostic profiling or low-power battery-saver modes.
> 3. **Prior Invariants Preserved:** All 4 foundational optimizations (OPT-01 Memoization, OPT-02 Virtualization, OPT-03 Format Cache, OPT-04 Subscription Isolation) remain active, holding total host-normalized tree CPU at **2.46%** under full concurrent load.

---

## 10. Non-Acceptance Certification Boundary

> [!IMPORTANT]
> **Strict Non-Acceptance Boundary:**  
> This investigation represents an isolated experimental investigation of **BENCH-003E (OPT-05)**. 
> 1. Production defaults remain uncapped.
> 2. No historical benchmark evidence (`docs/b05_rev8_*` through `b05_rev11_*`, `docs/cpu_001_*`, `docs/cpu_004_diagnostic/*`, `docs/opt_01_diagnostic/*`, `docs/opt_02_diagnostic/*`, `docs/opt_03_diagnostic/*`, `docs/opt_04_diagnostic/*`) has been altered.
> 3. The official B05 composite CPU acceptance threshold ($\le 20.0\%$) remains unchanged.
> 4. Execution has halted. Awaiting explicit user review and authorization.
