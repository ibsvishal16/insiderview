# BENCH-003A B05 — ROOT-CAUSE ANALYSIS & CORRECTIVE PLAN (REVISION 6 — PLAN ONLY)

**Project:** Insiderview Desktop  
**Project Root:** `E:\Insiderview-Desktop`  
**Task:** B05 Production Order Book Benchmark  
**Review Authority:** Independent Engineering Audit  
**Current Verdict:** **PARTIAL — NOT ACCEPTED**  
**Phase:** Corrective Engineering Plan & Architecture Specification (Revision 6)  
**Status:** **PLAN ONLY — STRICT FREEZE MAINTAINED — ZERO CODE CHANGES — B06 BLOCKED**

---

## 1. Executive Summary

This Revision 6 corrective engineering plan delivers the final narrow audit precision clarifications requested by the Independent Engineering Audit.

### Key Clarifications in Revision 6
1. **Refined Sequence Gap Classification (WS-2):** Clarified that sequence continuity detects sequence anomalies but cannot independently prove permanent transport loss. Formally separated: Detected Gap, Recovered Gap, Confirmed Loss, Unattributed/Unresolved Gap, Rejected Duplicate, Rejected Out-of-Order, and Snapshot Reset baseline rules. Transport drops remain formally designated as `NOT MEASURED`.
2. **Multi-Vector Pacing Scoring (WS-3):** Explicitly established that average effective frequency alone never constitutes pacing acceptance. Scored Configured Active Duration, Dispatch Span, Effective Frequency, Jitter Tail, Missed Slots, Longest Dispatch Gap, and Catch-up Bursts independently.
3. **Scenario H Partial Integration Boundary (WS-5):** Kept Scenario H classified strictly as **Partial Integration (Application-Level Client Stream Interruption & Recovery)**. Explicitly documented that it validates client resubscription and snapshot recovery, but does not validate physical network interruption, NIC disconnection, or guaranteed OS-level TCP socket teardown.
4. **Dynamic CPU Normalization & Sampled Peak RAM (WS-7):** Corrected CPU normalization to dynamically divide by the host's actual logical processor count ($N_{\text{logical}}$ queried from OS/WMI) rather than hardcoding 16. Formally designated RAM as **Periodic Sampled Peak Aggregate Working Set**, disclosing that 5-second periodic sampling cannot guarantee capturing brief transient memory spikes between intervals, and forbidding missing samples from silently becoming zero.
5. **Strict Acceptance Criteria Mapping (Section 7):** Preserved all original B05 criteria without relaxation.

**Strict Execution Boundary:** No source code, tests, configuration, or telemetry files have been modified. No benchmarks have been rerun. Task B06 remains strictly blocked pending independent audit authorization of this plan.

---

## 2. Audit Finding Register

| ID | Finding Category | Severity | Summary | Primary Impact |
|:---|:---|:---:|:---|:---|
| **F-01** | Telemetry Completeness | **HIGH** | Pacing telemetry truncated to first 500 samples (~20s of 60s run). | Full-run pacing quality (events 501–1,500) cannot be independently verified. |
| **F-02** | Telemetry Discrepancy | **HIGH** | Raw telemetry records `missedIntervalsCount = 31`; narrative reported 5. | Contradiction between machine telemetry and engineering reporting. |
| **F-03** | Pipeline Counter Fidelity | **HIGH** | `eventsReceived` synchronously mirrors `eventsDispatched`. | No independent transport receipt, UI ingress, or backend processing counter. |
| **F-04** | Test Authenticity | **CRITICAL** | Tests B and C manually injected `status: 'STALE'` and `'SYNCHRONIZED'`. | OrderBookEngine sequence gap detection and snapshot recovery bypassed in UI tests. |
| **F-05** | Latency Classification | **MEDIUM** | Event-to-rAF timing reported as "UI latency". | Conflated compositor animation frame ticks with throttled React commits and display scanout. |
| **F-06** | Process Tree Clarity | **LOW** | Static process count assumption; ambiguity during process exit/spawn. | Risk of incomplete process tree accounting during dynamic lifecycle events. |

---

## 3. Root-Cause Analysis (Source-Grounded)

### Finding F-01: Pacing Telemetry Truncation
- **Source Location:** [scripts/benchmark_b05_production_orderbook.mjs](file:///e:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs#L822-L823)
- **Frozen Source Lines:**
  ```javascript
  timingJitterSamples: timingJitterMs.slice(0, 500),
  dispatchTimestampsSamples: dispatchTimestamps.slice(0, 500),
  ```
- **Root Cause:** Memory arrays inside the browser context captured all 1,500 dispatch timestamps and jitter samples. An explicit `.slice(0, 500)` call was introduced during telemetry serialization to compress payload size. At 25 Hz ($40\text{ ms}$ interval), 500 samples cover only $20.00\text{ seconds}$. Events 501–1,500 were omitted from disk export.
- **Remediation:** Remove array truncation. Retain the complete 1,500-element dataset encoded as compact delta arrays (`Float32Array`).

---

### Finding F-02: Missed Interval Count Discrepancy (31 vs 5)
- **Source Location:** [scripts/benchmark_b05_production_orderbook.mjs](file:///e:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs#L464-L467)
- **Frozen Source Lines:**
  ```javascript
  const jitter = now - nextDispatchTime;
  if (Math.abs(jitter) > targetIntervalMs * 0.5) {
    window.__b05BenchmarkState.missedIntervals++;
  }
  ```
- **Root Cause:**
  1. The benchmark script evaluated `missedIntervals` across all 1,500 dispatches ($t = 0$ to $60\text{ s}$). Exactly 31 intervals experienced $|jitter| > 20.0\text{ ms}$, yielding `missedIntervalsCount = 31` ($31 / 1500 = 2.07\%$).
  2. The author of the previous report inspected the truncated 500-sample array (`timingJitterSamples`), found 5 intervals exceeding $20\text{ ms}$ in that 20-second window ($5 / 500 = 1.0\%$), and reported the 500-sample count in narrative prose while the JSON held the 1,500-sample count.
- **Remediation:** Establish a single authoritative mathematical formula and generate all report tables programmatically from the raw telemetry JSON via an automated script (`scripts/generate_b05_report.mjs`).

---

### Finding F-03: Event Received Counter Mirroring Dispatch
- **Source Location:** [scripts/benchmark_b05_production_orderbook.mjs](file:///e:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs#L537-L538)
- **Frozen Source Lines:**
  ```javascript
  window.__b05BenchmarkState.eventsDispatched++;
  window.__b05BenchmarkState.eventsReceived++;
  ```
- **Root Cause:** `eventsReceived` was incremented synchronously immediately after calling `dispatchStreamEvent`, with no listener acknowledgment, IPC transport verification, or React lifecycle hook.
- **Remediation:** Implement distinct, decoupled counters across timer scheduling, IPC transport, component ingress, React state queuing, and DOM commit completion.

---

### Finding F-04: UI Recovery Tests B and C Bypassed Production Gap Logic
- **Source Location:** [scripts/benchmark_b05_production_orderbook.mjs](file:///e:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs#L714-L745)
- **Frozen Source Lines:**
  ```javascript
  // Test B: Directly injected status string
  payload: { status: 'STALE', statusReason: 'Sequence gap detected...', ... }
  // Test C: Directly injected status string
  payload: { status: 'SYNCHRONIZED', statusReason: null, ... }
  ```
- **Root Cause:** The benchmark harness fabricated pre-tagged status strings rather than streaming raw sequence numbers through the real `OrderBookEngine`.
- **Source Audit Confirmation:** Source inspection of [backend/app/market_data/orderbook_engine.py](file:///e:/Insiderview-Desktop/backend/app/market_data/orderbook_engine.py#L329-L422) confirms that the production engine already contains full native implementations for sequence gap detection (`pu` / `vs`), out-of-order rejection, crossed-book detection, and snapshot recovery. The harness bypassed this existing logic.
- **Remediation:** Implement integration test Scenarios A–H using genuine sequential frames, out-of-order deltas, sequence gaps, and recovery snapshots.

---

### Finding F-05: UI Latency Scope Misclassification
- **Source Location:** [scripts/benchmark_b05_production_orderbook.mjs](file:///e:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs#L540-L546)
- **Frozen Source Lines:**
  ```javascript
  requestAnimationFrame(() => {
    const latency = Number((performance.now() - tDispatch).toFixed(2));
    ...
  });
  ```
- **Root Cause:** Measured elapsed time from dispatch to the next Chromium compositor frame callback (`requestAnimationFrame`). In `OrderBookPanel.tsx`, React state updates are intentionally throttled to 100ms (10 Hz). Most rAF callbacks measured compositor loops where React did not commit.
- **Remediation:** Classify latency into explicit layers: IPC delivery, handler execution, state enqueue, React render duration (via `React.Profiler`), event-to-rAF callback latency, and declare physical display photon latency explicitly out of scope.

---

### Finding F-06: Process Tree Ambiguity & Static Process Count Assumption
- **Source Location:** [BENCH_003A_B05_REVERIFICATION_REPORT.md](file:///e:/Insiderview-Desktop/BENCH_003A_B05_REVERIFICATION_REPORT.md#L182-L215)
- **Root Cause:** Relying on an assumed static count of 6 processes introduces fragility if child utility processes spawn or terminate during the run.
- **Remediation:** Implement dynamic recursive process tree discovery from the root PID with deduplication, continuous lifecycle tracking, and proper aggregation.

---

## 4. Workstream Specifications

### WS-1 & WS-3: Pacing & Scheduling Measurement Specification

#### 1. Pacing Timing Model & Terminology Alignment
The pacing harness operates with strict definitions separating timing concepts:
- **Configured Active Duration ($T_{\text{target}}$):** Exactly $60.00\text{ seconds}$ ($60,000.0\text{ ms}$).
- **First-to-Last Dispatch Span ($T_{\text{span}}$):** For $N = 1,500$ events dispatched at an ideal $40.0\text{ ms}$ interval, there are exactly $N - 1 = 1,499$ intervals. The theoretical span is:
  $$T_{\text{span, ideal}} = 1,499 \times 40.0\text{ ms} = 59,960.0\text{ ms} \quad (\approx 59.96\text{ s})$$
- **Effective Frequency ($f_{\text{eff}}$):** Evaluates true inter-event pacing across the active dispatch span:
  $$f_{\text{eff}} = \frac{N - 1}{t_{N-1} - t_0} \times 1000\text{ Hz}$$
- **Missed Slot ($|J_i| > 20.0\text{ ms}$):** A dispatch whose execution phase shifted past half the nominal scheduling quantum ($0.5 \times T_{\text{target}}$), forfeiting phase alignment.
- **Late Slot ($J_i > +10.0\text{ ms}$):** A minor scheduling slip exceeding $25\%$ of the slot interval, but still firing within its phase window.
- **Catch-up Burst ($\Delta t_i < 20.0\text{ ms}$):** A shortened inter-dispatch interval triggered by the drift-compensation scheduler to restore real-time wall-clock alignment after a late slot.
- **Normal Paced Delivery ($35.0\text{ ms} \le \Delta t_i \le 45.0\text{ ms}$):** Nominal steady-state delivery within $\pm 12.5\%$ of target interval.

#### 2. Multi-Vector Pacing Scoring (Average Frequency Alone Never Establishes Acceptance)
**Mandatory Scoring Rule:** Average effective frequency alone must **never** establish pacing acceptance. A stream that stalls for 200ms and issues a burst of 5 events in 20ms might average 25.0 Hz, but severely fails pacing stability. Therefore, all 7 pacing dimensions are scored independently:
1. Configured Active Duration
2. First-to-Last Dispatch Span
3. Effective Frequency
4. Jitter Tail ($P_{95}, P_{99}, \max$)
5. Missed Slots Count
6. Longest Dispatch Gap ($\text{MaxGap}$)
7. Maximum Consecutive Missed Slots

#### 3. Complete Metric Acceptance Specification Table

| Metric Name | Exact Formula | Sampling Method | PASS Threshold | FAIL Threshold | Scoring Status | Engineering Justification |
|:---|:---|:---|:---:|:---:|:---:|:---|
| **Effective Frequency** | $f_{\text{eff}} = \frac{1499}{t_{1499} - t_0} \times 1000\text{ Hz}$ | Full stream ($N=1500$) | $24.90 \le f_{\text{eff}} \le 25.10\text{ Hz}$ | $< 24.90$ or $> 25.10\text{ Hz}$ | **GATING** | Validates sustained stream rate within $\pm 0.4\%$ of 25 Hz specification. |
| **Dispatch Span** | $T_{\text{span}} = t_{1499} - t_0$ | Monotonic clock delta | $59,760 \le T \le 60,160\text{ ms}$ | $< 59,760$ or $> 60,160\text{ ms}$ | **GATING** | Confirms 1,499 intervals span the required 60-second window ($\pm 200\text{ ms}$). |
| **Jitter Median (p50)** | $\text{Median}(\|J_i\|)$ | All 1,500 slots ($S_i$) | $\le 2.0\text{ ms}$ | $> 2.0\text{ ms}$ | **GATING** | Ensures nominal timer dispatch maintains tight clock phase lock ($\le 5\%$ of slot). |
| **Jitter 95th Percentile** | $P_{95}(\|J_i\|)$ | All 1,500 slots ($S_i$) | $\le 8.0\text{ ms}$ | $> 8.0\text{ ms}$ | **GATING** | Guarantees $95\%$ of dispatches fire within $20\%$ of their target scheduling window. |
| **Jitter 99th Percentile** | $P_{99}(\|J_i\|)$ | All 1,500 slots ($S_i$) | $\le 15.0\text{ ms}$ | $> 15.0\text{ ms}$ | **GATING** | Bounds extreme tail delays below $37.5\%$ of slot duration. |
| **Jitter Maximum** | $\max(\|J_i\|)$ | All 1,500 slots ($S_i$) | $\le 60.0\text{ ms}$ | $> 60.0\text{ ms}$ | **GATING** | Absolute cap preventing uncoordinated thread stalls exceeding 1.5 slot intervals. |
| **Jitter Std Deviation** | $\sigma(J) = \sqrt{\frac{1}{N}\sum (J_i - \bar{J})^2}$ | All 1,500 slots ($S_i$) | $\le 4.5\text{ ms}$ | $> 4.5\text{ ms}$ | **INFORMATIONAL** | Quantifies distribution dispersion; informs timer scheduling stability. |
| **Cumulative Drift** | $D_{N-1} = t_{1499} - (t_0 + 59,960\text{ ms})$ | Final slot $i=1499$ | $\|D_{N-1}\| \le 5.0\text{ ms}$ | $\|D_{N-1}\| > 5.0\text{ ms}$ | **GATING** | Proves drift-compensation scheduler eliminates cumulative timing slip. |
| **Late Slots** | Count of slots where $J_i > +10.0\text{ ms}$ | All 1,500 slots ($S_i$) | $\le 100\text{ slots}$ ($\le 6.67\%$) | $> 100\text{ slots}$ | **INFORMATIONAL** | Tracks transient timer scheduling delays exceeding $25\%$ of period. |
| **Missed Slots** | Count of slots where $\|J_i\| > 20.0\text{ ms}$ | All 1,500 slots ($S_i$) | $\le 35\text{ slots}$ ($\le 2.33\%$) | $> 35\text{ slots}$ | **GATING** | Delay exceeding $0.5 \times T_{\text{target}}$ forfeits slot phase; capping at 35 guarantees $\ge 97.67\%$ phase accuracy. |
| **Catch-up Bursts** | Count of intervals where $\Delta t_i < 20.0\text{ ms}$ | All 1,499 inter-dispatch deltas | $\le 35\text{ intervals}$ | $> 35\text{ intervals}$ | **INFORMATIONAL** | Tracks rapid recovery dispatches restoring clock sync after late slots. |
| **Max Consecutive Misses**| $\max(\text{run length of } \|J_i\| > 20\text{ ms})$ | Contiguous run detection ($1500$) | $\le 2\text{ consecutive slots}$ | $\ge 3\text{ consecutive slots}$ | **GATING** | Three consecutive misses ($> 120\text{ ms}$) causes perceptible UI freeze; capped at 2. |
| **Longest Dispatch Gap** | $\text{MaxGap} = \max_{i=1}^{1499} (\Delta t_i)$ | All 1,499 inter-dispatch deltas | $\le 100.0\text{ ms}$ | $> 100.0\text{ ms}$ | **GATING** | Gaps $> 100\text{ ms}$ starve the 10 Hz UI throttle boundary and fail the benchmark. |

*Scoring Integrity:* Informational metrics are reported transparently for telemetry completeness but are **never** treated as PASS gates. Only the 8 explicit GATING criteria govern benchmark verdict.

---

### WS-2: Mathematically Valid Counter Semantics & Independent Reconciliation

#### 1. Discrete Lifecycle Stages & Exact Counter Meanings

To prevent invalid subtraction of overlapping stages, the pipeline defines discrete measurement concepts:

1. **`eventsScheduled` (Stage 1):** Count of discrete 40ms interval timer ticks evaluated by the benchmark scheduler (Target: 1,500).
2. **`eventsDispatched` (Stage 2):** Count of events where the dispatch function issued an IPC send call (Target: 1,500).
3. **`eventsTransportReceived` (Stage 3):** Count of IPC frames received across the preload bridge into the renderer V8 context (Target: 1,500).
4. **`eventsHandlerEntered` (Stage 4):** Count of event invocations entering the `subscribeToStreamEvents` callback in `OrderBookPanel.tsx` (Target: 1,500).
5. **`eventsHandlerProcessed` (Stage 5):** Count of events that passed instrument filtering and schema validation without error and updated the working ref buffer (Target: 1,500).
6. **`eventsBufferWritten` (Stage 6):** An internal code invariant counter incremented at the point of writing bid/ask levels into `latestPayloadRef.current`. *(Disclosure: Because this executes in the same synchronous JavaScript block as Stage 5, $\text{eventsBufferWritten} \equiv \text{eventsHandlerProcessed}$ represents an internal invariant, not an independent external proof).*
7. **`eventsBufferCoalesced` (Stage 7):** Count of buffer writes that occurred while an existing 100ms throttle timer was already running, superseding prior buffer state before a DOM commit (Expected: $\approx 900$).
8. **`uiRenderBatchesScheduled` (Stage 8):** Count of times the 100ms throttle timer fired and enqueued a React state update via `setBids`/`setAsks` (Expected: $\approx 600$).
9. **`uiRenderCommitsCompleted` (Stage 9):** Count of completed React render commits recorded by `React.Profiler` `onRender` (Expected: $\approx 600$).
10. **Terminal Non-Processed Categories:**
    - `eventsRejectedValidation`: Dropped at handler entry due to instrument mismatch, invalid sequence, or schema failure (Target: 0).
    - `eventsHandlerException`: Events where an unhandled JavaScript runtime error occurred in the callback (Target: 0).
    - `eventsHandlerCancelled`: Events aborted due to component unmount during execution (Target: 0).
    - `eventsTransportDropped`: Events sent by main process but lost before preload receipt. *(Formally classified as `NOT MEASURED / UNVERIFIED AT TRANSPORT LAYER` because Electron preload does not expose Chromium IPC drop callbacks).*

#### 2. Mutually Exclusive Terminal Outcome Accounting
Reconciliation formulas operate strictly on mutually exclusive terminal outcomes:

1. **Handler Terminal Outcome Identity:**
   Every event entering the component handler must resolve to exactly one terminal state:
   $$\text{eventsHandlerEntered} = \text{eventsHandlerProcessed} + \text{eventsRejectedValidation} + \text{eventsHandlerException} + \text{eventsHandlerCancelled}$$
   $$\text{Deficit}_{\text{handler}} = \text{eventsHandlerEntered} - (\text{eventsHandlerProcessed} + \text{eventsRejectedValidation} + \text{eventsHandlerException} + \text{eventsHandlerCancelled}) = 0$$
2. **Reconciliation of Unaccounted Loss:**
   $$\text{eventsUnaccountedLost} = \text{eventsHandlerEntered} - (\text{eventsHandlerProcessed} + \text{eventsRejectedValidation} + \text{eventsHandlerException} + \text{eventsHandlerCancelled})$$
   *(Must equal exactly 0. Verifies that zero market updates were lost inside the component pipeline).*
3. **Transport Boundary Drop Disclosure:**
   $$\text{Transport Drop Status} = \text{NOT MEASURED}$$
   We do **not** claim transport drop is zero by assumption. Sequence number continuity checks serve as the application-level proof of stream continuity, while the underlying OS transport drop rate remains `NOT MEASURED`.

#### 3. Refined Sequence Gap Classification
Sequence continuity detects sequence anomalies, but cannot independently prove permanent transport loss. The pipeline classifies sequence outcomes strictly as follows:
- **Detected Gap ($\text{Seq}_{\text{gap}}$):** An incoming frame with sequence $vs > vs_{\text{last}} + 1$. The engine detects the discontinuity, invalidates synchronization, and triggers the resynchronization protocol.
- **Recovered Gap:** A detected sequence gap that is subsequently resolved through receipt and application of a valid full snapshot whose sequence $vs_{\text{snapshot}} \ge vs_{\text{gap}}$, conforming to provider protocol semantics.
- **Confirmed Loss:** Missing sequence numbers ($vs_{\text{last}} + 1 \dots vs - 1$) verified permanently absent only when provider protocol evidence (such as a historical sequence query or transport dead-letter confirmation) formally establishes that the frame was dropped and will never arrive.
- **Unattributed / Unresolved Gap:** A detected sequence gap where insufficient transport or protocol evidence exists to establish whether frames were dropped on the physical network, filtered by exchange gateways, or delayed in transit.
- **Rejected Duplicate ($\text{Seq}_{\text{duplicate}}$):** An incoming frame with sequence $vs == vs_{\text{last}}$, rejected as redundant.
- **Rejected Out-of-Order ($\text{Seq}_{\text{outOfOrder}}$):** An incoming frame with sequence $vs < vs_{\text{last}}$, rejected to prevent chronological corruption.
- **Snapshot Reset:** Explicit baseline reset rules where receipt of a valid snapshot sets $vs_{\text{last}} = vs_{\text{snapshot}}$, clears old book levels, and transitions state from `STALE` / `UNINITIALIZED` to `SYNCHRONIZED`.
- **Intentional Buffer Coalescing:** Intermediate buffer updates absorbed into state memory during an active 100ms throttle timer.
- **UI Decimation:** Visual update rate decimated from 25 Hz to 10 Hz by design; intermediate visual frames are intentionally superseded, while underlying state memory maintains full integrity.

---

### WS-4: Automated Watchdog Verification

To resolve probe observation latency ($4,311\text{ ms}$) vs internal watchdog transition timing ($3,000\text{ ms}$):

1. **Internal State Transition Callback Hook:**
   In [OrderBookPanel.tsx](file:///e:/Insiderview-Desktop/src/components/layout/OrderBookPanel.tsx#L173-L191), instrument the transition:
   ```typescript
   if (elapsed >= 3000) {
     if (connectionStatusRef.current !== 'STALE') {
       const transitionRecord = {
         fromStatus: connectionStatusRef.current,
         toStatus: 'STALE',
         transitionTimestampMs: performance.now(),
         elapsedSinceLastWs: elapsed,
       };
       (window as any).__orderBookWatchdogEvents?.push(transitionRecord);
       connectionStatusRef.current = 'STALE';
       setConnectionStatus('STALE');
     }
   }
   ```
2. **Automated Assertion Logic:**
   - Stop stream at $t_{\text{stop}}$.
   - Wait $3,500\text{ ms}$.
   - Inspect `window.__orderBookWatchdogEvents[0]`.
   - Assert:
     $$3,000\text{ ms} \le \text{transitionRecord.elapsedSinceLastWs} \le 3,250\text{ ms}$$
     (accounting for the 200ms `setInterval` polling tick).
3. **Component Unmount Cleanup:**
   Add unit test in `OrderBookPanel.test.tsx` verifying that `clearInterval(intervalId)` is executed upon unmount, preventing background timer leaks.

---

### WS-5: End-to-End Implementation Proof Matrix (Scenarios A–H)

Direct injection of status strings is strictly prohibited. Each scenario is classified by its actual component scope:

| Scenario | Scope Classification | Exact Component Path Exercised | How Transit to Each Stage is Proven | Expected State at Boundaries | Mocked Portions |
|:---|:---:|:---|:---|:---|:---:|
| **A. Valid Snapshot** | **Partial Integration (IPC $\to$ UI)** & **Engine Only (Pytest)** | Preload IPC Bridge $\to$ `OrderBookPanel.tsx` (CDP); `OrderBookEngine` (Pytest). | CDP inspects DOM rows; Pytest inspects `InstrumentOrderBook.bids/asks`. | Engine: `SYNCHRONIZED`, $vs=1000$; UI: `badge === 'LIVE'`, 50 bids / 50 asks mounted. | None in Engine; CDP feeds preload bridge. |
| **B. Out-of-Order Delta** | **Partial Integration (IPC $\to$ UI)** & **Engine Only (Pytest)** | Delta $vs=995$ injected post $vs=1000$ into Preload Bridge & Pytest Engine. | Pytest asserts `updated=False, last_vs=1000`; CDP asserts ladder price unchanged. | Engine: drops delta, preserves book; UI: preserves $vs=1000$ ladder, `badge === 'LIVE'`. | None in Engine; CDP feeds preload bridge. |
| **C. Sequence Gap** | **Partial Integration (IPC $\to$ UI)** & **Engine Only (Pytest)** | Delta $vs=1005$ injected post $vs=1001$ into Preload Bridge & Pytest Engine. | Pytest asserts `needs_resync=True, sync_status="STALE"`; CDP asserts badge transitions. | Engine: `gap_resync_count += 1, STALE`; UI: badge updates to `STALE`. | None in Engine; CDP feeds preload bridge. |
| **D. Feed Silence** | **UI Component Only** | Client Inactivity Watchdog in `OrderBookPanel.tsx` (CDP). | Timer hook records `transitionRecord` when $Date.now() - lastWs \ge 3000$. | Engine: N/A; UI: badge transitions `LIVE` $\to$ `STALE` at $3000\text{ to } 3250\text{ ms}$. | No engine involvement (pure client watchdog). |
| **E. Valid Recovery Snapshot** | **Partial Integration (IPC $\to$ UI)** & **Engine Only (Pytest)** | Fresh snapshot $vs=1050$ at 68000 into Preload Bridge & Pytest Engine. | Pytest asserts old book purged; CDP asserts DOM ladder displays 68000. | Engine: `SYNCHRONIZED`, new levels; UI: badge transitions `STALE` $\to$ `LIVE`, ladder repainted. | None in Engine; CDP feeds preload bridge. |
| **F. Subsequent Valid Deltas** | **Partial Integration (IPC $\to$ UI)** & **Engine Only (Pytest)** | Deltas $vs=1051, 1052$ into Preload Bridge & Pytest Engine. | Pytest asserts sequential increments; CDP asserts DOM bid quantity updates. | Engine: `last_vs == 1052`; UI: remains `LIVE`, quantities reflect deltas. | None in Engine; CDP feeds preload bridge. |
| **G. Crossed/Invalid Snapshot** | **Partial Integration (IPC $\to$ UI)** & **Engine Only (Pytest)** | Snapshot with `bestBid >= bestAsk` into Preload Bridge & Pytest Engine. | Pytest asserts crossed invariant rejects; CDP asserts ladder does not cross. | Engine: marks `STALE`, rejects book; UI: refuses crossed render, remains `STALE`. | None in Engine; CDP feeds preload bridge. |
| **H. Disconnect & Reconnect** | **Partial Integration (Application-Level Client Stream Interruption & Recovery)** | Renderer WebSocket Stream Event Client $\to$ `OrderBookPanel.tsx`. | CDP triggers stream status disconnect event; observes badge and recovery. | Stream Client: disconnects, re-subscribes; UI: `LIVE` $\to$ `DISCONNECTED` $\to$ `LIVE`. | Simulated at client stream event boundary. |

#### Scenario H Boundary & Proof Specification
- **Method Description:** Application-level client stream interruption followed by resubscription and fresh snapshot recovery.
- **What This Proves:**
  - Proves that when the renderer's WebSocket/stream client receives a transport disconnect notification, `OrderBookPanel.tsx` updates its status to `DISCONNECTED`.
  - Proves that the component invokes its resubscription handler and recovers to `LIVE` upon receiving a valid recovery snapshot.
  - Proves that the ladder and BBO restore valid depth values post-reconnect without stale data carryover.
- **What Remains Untested (Explicit Limitations):**
  - Does **not** validate physical network interruption (e.g. unplugging ethernet cable).
  - Does **not** validate host NIC interface disconnection/re-binding.
  - Does **not** guarantee underlying OS-level TCP socket teardown or kernel TCP RST/FIN packet exchange.

---

### WS-6: Correct Latency Terminology & Layer Boundaries

| Layer Name | Formal Metric Name | Exact Start Boundary | Exact End Boundary | Measurement Mechanism | What It Truly Measures |
|:---|:---|:---|:---|:---|:---|
| **Layer 1** | **IPC Delivery / Dispatch Latency** ($L_{\text{IPC}}$) | `dispatchStreamEvent` call in main/preload. | Event listener callback entry in renderer context. | Monotonic timestamp delta ($t_{\text{recv}} - t_{\text{disp}}$). | Electron IPC serialization, channel dispatch, and V8 context boundary crossing. |
| **Layer 2** | **Handler Execution Duration** ($L_{\text{Handler}}$) | Listener callback entry in `OrderBookPanel.tsx`. | Listener callback exit after updating mutable ref buffer. | Synchronous JavaScript execution profiling. | Pure JavaScript execution time to ingest frame and update mutable buffer ($\le 0.1\text{ ms}$). |
| **Layer 3** | **State Enqueue Latency** ($L_{\text{Queue}}$) | Frame arrival timestamp. | Execution of throttle timer callback calling `setBids`/`setAsks`. | Elapsed time ($t_{\text{timer}} - t_{\text{frame}}$). | Intentional 100ms component batching delay ($0\text{ to } 100\text{ ms}$). |
| **Layer 4** | **React Render Duration** ($L_{\text{React}}$) | React begins rendering `OrderBookPanel`. | React finishes VDOM reconciliation and commit preparation. | `React.Profiler` `onRender(actualDuration)`. | Internal React component render duration. **NOT total host DOM commit/paint latency.** |
| **Layer 5** | **Event-to-rAF Callback Latency / Renderer Responsiveness** ($L_{\text{rAF}}$) | Event arrival timestamp. | Execution of next Chromium `requestAnimationFrame` callback. | Decoupled rAF callback timestamp delta. | Chromium renderer V8 thread callback latency. **NOT guaranteed compositor presentation or physical display latency.** |
| **Layer 6** | **Physical Display Photon Latency** ($L_{\text{Display}}$) | DOM mutation / compositor frame commit. | Photons emitted from LCD/OLED physical pixels. | **OUT OF SCOPE** (Requires optical photodiode / high-speed camera). | **EXPLICITLY DECLARED NON-MEASURABLE IN SOFTWARE.** |

---

### WS-7: Dynamic Recursive Process Tree Accounting

#### 1. Recursive Process Discovery & Deduplication
The process monitor dynamically traverses the entire process hierarchy starting from the root Electron process:
```powershell
function Get-ApplicationProcessTree($rootPid) {
    $trackedPids = [System.Collections.Generic.HashSet[int]]::new()
    $queue = [System.Collections.Generic.Queue[int]]::new()
    $queue.Enqueue($rootPid)
    $trackedPids.Add($rootPid)

    while ($queue.Count -gt 0) {
        $parent = $queue.Dequeue()
        $children = Get-CimInstance Win32_Process -Filter "ParentProcessId = $parent"
        foreach ($child in $children) {
            if ($trackedPids.Add($child.ProcessId)) {
                $queue.Enqueue($child.ProcessId)
            }
        }
    }
    # Return all unique discovered processes...
}
```

#### 2. Cumulative CPU & Peak RAM Aggregation Formulas

##### A. Dynamic CPU Normalization Accounting
CPU consumption is calculated via Windows Performance Counters / WMI process query deltas:
$$\Delta \text{CPUTime}_p(t_k) = (\text{KernelTime}_p(t_k) + \text{UserTime}_p(t_k)) - (\text{KernelTime}_p(t_{k-1}) + \text{UserTime}_p(t_{k-1}))$$
$$\text{CPUPercent}_p(t_k) = \frac{\Delta \text{CPUTime}_p(t_k)}{\Delta t_{\text{wall}}} \times 100$$
$$\text{Aggregate Process Tree CPU \%}(t_k) = \sum_{p \in \text{LiveProcesses}(t_k)} \text{CPUPercent}_p(t_k)$$
$$\text{Normalized Host CPU \%}(t_k) = \frac{\text{Aggregate Process Tree CPU \%}(t_k)}{N_{\text{logical}}}$$
where $N_{\text{logical}}$ is the actual benchmark host logical processor count queried dynamically from the OS at initialization. $N_{\text{logical}}$ and the normalization method $\frac{\sum \text{CPU}}{N_{\text{logical}}}$ are persisted in raw telemetry metadata (`metadata.host.logicalCores` and `metadata.host.cpuNormalizationMethod`).

##### B. Cumulative CPU Energy Retention for Exited Processes
When a process exits during the benchmark:
- Its final accumulated CPU seconds ($\text{CPUSec}_{\text{final}}$) are frozen and preserved in total cumulative CPU seconds:
  $$\text{Cumulative CPU Seconds} = \sum_{p \in \text{AllDiscoveredProcesses}} \text{TotalCPUSec}_p$$
- Its instantaneous CPU % is treated as 0% for subsequent ticks. Previously consumed CPU energy is **never erased**.

##### C. Periodic Sampled Peak Aggregate Working Set RAM Gate
RAM consumption is evaluated against the peak aggregate working set across all 12 temporal snapshots:
$$\text{Aggregate Working Set}(t_k) = \sum_{p \in \text{LiveProcesses}(t_k)} \text{WorkingSetMB}_p(t_k)$$
$$\text{Periodic Sampled Peak Aggregate Working Set} = \max_{k=1}^{12} (\text{Aggregate Working Set}(t_k))$$

**Explicit Acceptance Gate Definition & Limitation:**
- The 1.10 GB RAM limit ($\le 1,100\text{ MB}$) is strictly evaluated against the **Periodic Sampled Peak Aggregate Working Set** across the 60-second execution.
- *Limitation:* 5-second periodic sampling cannot guarantee capturing brief transient memory spikes occurring between sampling intervals. It is formally reported as a *periodic sampled peak*, not a continuous absolute peak.
- *Missing Sample Rule:* If a WMI sampling tick fails or is missing, it must be reported in the telemetry log as an anomaly and must **never** silently become zero.

##### D. PID Reuse Protection & Missing Sample Gap Handling
- **PID Reuse Protection:** Track process creation timestamps (`CreationDate` from `Win32_Process`) alongside PID to detect and reject OS PID recycling.
- **Sampling Gap Handling:** Missing WMI ticks are handled via immediate retry within $500\text{ ms}$; if $> 2$ consecutive ticks fail, a sample gap anomaly is flagged and reported.
- **Critical Process Exit Gate:** If a critical process (Electron Main, Renderer, GPU, Python Worker) terminates during the 60-second execution, the benchmark immediately aborts and fails.

---

## 5. File Scope & Technical Justification

| File Path | Role in Benchmark | Proposed Action | Technical Justification |
|:---|:---|:---:|:---|
| [scripts/benchmark_b05_production_orderbook.mjs](file:///e:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs) | Benchmark Harness | Modify | Remove `.slice(0, 500)` truncation; implement full 1,500 pacing telemetry; record multi-stage pipeline counters; integrate Scenarios A–H; dynamic process tree monitoring. |
| `scripts/generate_b05_report.mjs` | Automated Report Generator | **Create New** | Automatically reads raw `b05_orderbook_production_telemetry_reverified.json` and outputs markdown tables directly. Eliminates manual transcription errors. |
| [src/components/layout/OrderBookPanel.tsx](file:///e:/Insiderview-Desktop/src/components/layout/OrderBookPanel.tsx) | Production UI Component | Modify (Additive Only) | Expose `window.__orderBookWatchdogEvents` transition hook for testing; add React profiler commit counter hook; expose transport ingress counter. |
| [backend/tests/test_b05_production_orderbook_engine.py](file:///e:/Insiderview-Desktop/backend/tests/test_b05_production_orderbook_engine.py) | Backend Unit Tests | Modify | Add automated unit tests mirroring Scenarios A–H for automated regression validation. |
| [src/test/OrderBookPanel.test.tsx](file:///e:/Insiderview-Desktop/src/test/OrderBookPanel.test.tsx) | Frontend Unit Tests | Modify | Add unit tests for watchdog callback accuracy, unmount timer cleanup, and sequence gap recovery rendering. |
| [backend/app/market_data/orderbook_engine.py](file:///e:/Insiderview-Desktop/backend/app/market_data/orderbook_engine.py) | Backend Production Engine | **NO CHANGES** | **Source inspection confirms existing engine already contains complete sequence gap, out-of-order rejection, crossed-book detection, and recovery snapshot logic. No changes required.** |

---

## 6. Realistic Engineering Time Estimates

The planning range is established at **8.75 to 15.75 engineering hours** (realistic baseline: **11.5 hours**), incorporating an explicit defect and regression buffer:

| Task ID | Task Description | Target Files | Best Case | Realistic | Worst Case | Dependencies | Risk |
|:---:|:---|:---|:---:|:---:|:---:|:---|:---:|
| **T-01** | **WS-1 & WS-3: Full-Run Pacing Telemetry & Pacing Math**<br>Remove array slicing; record full 1,500 intervals and jitter deltas; implement delta encoding and automated calculations. | `benchmark_b05_production_orderbook.mjs` | 1.0h | 1.5h | 2.0h | None | Low |
| **T-02** | **WS-2: Multi-Stage Decoupled Pipeline Counters**<br>Add transport ingress, handler entry, React queued, and commit counters across preload, component, and runner. | `OrderBookPanel.tsx`, benchmark script | 1.25h | 1.75h | 2.5h | None | Low |
| **T-03** | **WS-4: Watchdog Transition Callback & Unmount Test**<br>Instrument state transition event hook, automated latency assertion, and unmount timer cleanup test. | `OrderBookPanel.tsx`, `OrderBookPanel.test.tsx` | 0.75h | 1.0h | 1.5h | T-02 | Low |
| **T-04** | **WS-5: Full Pipeline Integration Scenarios A–H**<br>Wire genuine sequential frames, out-of-order deltas, sequence gaps, crossed books, and recovery snapshots through real engine and UI. | `test_b05_production_orderbook_engine.py`, benchmark script | 2.5h | 3.5h | 4.5h | T-02, T-03 | Medium |
| **T-05** | **WS-6: Multi-Layer Latency & React Profiler**<br>Instrument `React.Profiler` commit duration and clarify layered latency metrics in telemetry. | `OrderBookPanel.tsx`, benchmark script | 1.0h | 1.5h | 2.0h | T-02 | Low |
| **T-06** | **WS-7: Dynamic Recursive Process Tree Accounting**<br>Refactor PowerShell/Node WMI monitor for dynamic recursive tree tracking, deduplication, and lifecycle handling. | `benchmark_b05_production_orderbook.mjs` | 0.75h | 1.0h | 1.5h | None | Low |
| **T-07** | **Automated JSON-to-Report Generator**<br>Author automated transform script populating markdown report tables directly from raw JSON telemetry. | `scripts/generate_b05_report.mjs` | 0.5h | 0.75h | 1.0h | T-01, T-06 | Low |
| **T-08** | **Full Verification Execution & Audit Packaging**<br>Execute static analysis (`tsc`), unit tests (`vitest`, `pytest`), full 60s native Electron benchmark, and export frozen bundle. | All artifacts | 1.0h | 1.5h | 2.0h | T-01 through T-07 | Medium |
| **BUF** | **Defect & Regression Contingency Buffer**<br>Allocation for unexpected Electron/V8 GC pauses, IPC timing anomalies, or harness race conditions. | N/A | 0.0h | 1.0h | 2.0h | T-08 | Medium |
| **TOTAL** | **Complete B05 Remediation & Audit Handover** | **5 files + tests** | **8.75h** | **11.5h** | **15.75h** | — | **Medium** |

---

## 7. Compact Acceptance Criteria Mapping Table

This mapping table connects every original B05 benchmark criterion to its final measurement source, exact threshold, and gating status without modification or relaxation:

| Original B05 Criterion | Final Measurement Source | Exact PASS Threshold | Gating Status |
|:---|:---|:---:|:---:|
| **Stream Workload & Duration** | Monotonic timestamps $t_{1499} - t_0$ | $59,760 \le T_{\text{span}} \le 60,160\text{ ms}$ ($1,500\text{ events}$) | **GATING** |
| **Effective Pacing Rate** | $f_{\text{eff}} = \frac{1499}{t_{1499} - t_0} \times 1000$ | $24.90 \le f_{\text{eff}} \le 25.10\text{ Hz}$ | **GATING** |
| **Order Book Depth** | DOM Ladder Count & Engine Depth | Exactly 50 Bid levels and 50 Ask levels | **GATING** |
| **Backend Engine Latency** | Combined `OrderBookEngine` Pytest Benchmark | $\text{p95} \le 5.0\text{ ms}$ | **GATING** |
| **UI Responsiveness** | Event-to-rAF Callback Latency ($L_{\text{rAF}}$) | $\text{p95} \le 12.0\text{ ms}$ | **GATING** |
| **Active Chart Stability** | Chromium Hardware Frame Accumulator | Mean $\ge 50.0\text{ FPS}$ AND 1% Low $\ge 30.0\text{ FPS}$ | **GATING** |
| **Watchdog Inactivity Transition**| `transitionRecord.elapsedSinceLastWs` | $\le 5,000\text{ ms}$ ($3,000\text{ ms}$ target) | **GATING** |
| **Pipeline Data Integrity** | Deficit Reconciliations & Scenarios A–H | $\text{Deficit} == 0$; Scenarios A–H 100% Pass | **GATING** |
| **Process Tree Peak RAM** | Dynamic Process Tree Periodic Sampled Peak Aggregate Working Set | $\le 1.10\text{ GB}$ ($1,100\text{ MB}$) | **GATING** |
| **Process Tree Total CPU** | Dynamic Process Tree Total CPU Utilization | $\le 20.0\%$ | **GATING** |
| **Pacing Jitter Tail (p95)** | Schedule Jitter $P_{95}(\|J_i\|)$ | $\le 8.0\text{ ms}$ | **GATING** |
| **Pacing Jitter Tail (p99)** | Schedule Jitter $P_{99}(\|J_i\|)$ | $\le 15.0\text{ ms}$ | **GATING** |
| **Longest Dispatch Gap** | $\text{MaxGap} = \max(\Delta t_i)$ | $\le 100.0\text{ ms}$ | **GATING** |
| **Max Consecutive Missed Slots** | $\max(\text{run length of } \|J_i\| > 20\text{ ms})$ | $\le 2\text{ consecutive slots}$ | **GATING** |

---

## 8. Rollback & Regression Defense

1. **Branch Isolation:** All changes will be executed on a dedicated Git branch (`fix/bench-b05-audit-remediation`).
2. **Pre-Implementation Checkpoint:** The frozen bundle `BENCH-003A_B05_INDEPENDENT_AUDIT_BUNDLE/` serves as the baseline.
3. **Regression Gate:** Zero test regressions permitted across existing test suites (`tsc --noEmit`, `vitest run`, `pytest`).
4. **Immediate Rollback Command:**
   ```bash
   git checkout -- scripts/benchmark_b05_production_orderbook.mjs \
                  src/components/layout/OrderBookPanel.tsx \
                  backend/tests/test_b05_production_orderbook_engine.py \
                  src/test/OrderBookPanel.test.tsx
   ```

---

## 9. Revision 7 Addendum — Formally Authorized CPU Composite Gating Metric & Telemetry Specification

### 9.1 Technical Justification for the Composite Metric
The original Revision 6 specification ambiguously referenced `Dynamic Process Tree Total CPU Utilization <= 20.0%` without specifying whether the scalar acceptance gate was evaluated against instantaneous interval peaks, final interval snapshots, or whole-run continuous energy. In the pre-remediation runner, evaluating solely the final interval snapshot permitted transient processes accumulated and exited earlier in the benchmark to escape evaluation.

To resolve this defect with mathematical rigor while preserving the original $\le 20.0\%$ resource budget, Revision 7 formally specifies the composite evaluation function:
$$\text{evaluatedCpuPct} = \max(\text{peakSampledCpuPct}, \text{wholeRunEffectiveCpuPct})$$

```mermaid
flowchart TD
    subgraph CPUMeasurement["Process Tree CPU Telemetry Collection"]
        IntervalSample["5-Second Sampling Ticks (Get-Process)"]
        LiveDeltas["Live Process Interval Deltas: ΔCPUSec / Δt * 100"]
        PeakCapture["Peak Sampled Interval CPU: peakSampledCpuPct = max(currentTreeCpuPct_k)"]
        
        LifecycleTrack["Process Lifecycle & Exit Monitor"]
        LiveEnergy["Live Net Processor Seconds: Σ (totalSec - initialCpuSec)"]
        ExitedEnergy["Cumulative Exited Seconds: Σ (finalSec - initialCpuSec)"]
        WholeRunRate["Whole-Run Continuous Rate: (totalCpuSec / elapsedSec) * 100"]
    end

    IntervalSample --> LiveDeltas --> PeakCapture
    LifecycleTrack --> LiveEnergy & ExitedEnergy --> WholeRunRate

    PeakCapture & WholeRunRate --> CompositeGate["Composite Acceptance Gate: max(peakSampledCpuPct, wholeRunEffectiveCpuPct) <= 20.0%"]
    CompositeGate --> FinalVerdict{"Evaluated CPU <= 20.0% AND Sticky Latch Clean?"}
    FinalVerdict -->|Yes| GatePass["CPU Gate: PASS"]
    FinalVerdict -->|No| GateFail["CPU Gate: FAIL / FAIL_INCOMPLETE_DISCOVERY"]
```

### 9.2 Metric Definitions & Architectural Roles

1. **Peak Sampled CPU (`peakSampledCpuPct`):**
   - *Formula:* $\max_{k=1}^{M} (\sum_{p \in \text{Live}_k} \text{cpuPct}_{p,k})$.
   - *Capture Role:* Captures peak transient processor bursts across any 5-second sampling interval (e.g. heavy GC pauses, order book ladder redraw bursts, or multi-chart canvas spikes).
2. **Whole-Run Effective CPU (`wholeRunEffectiveCpuPct`):**
   - *Formula:* $\left(\frac{\text{totalBenchmarkCpuSeconds}}{\text{benchmarkElapsedSeconds}}\right) \times 100$.
   - *Capture Role:* Captures continuous processor energy expenditure across the full 60-second execution. Incorporates all CPU consumed by every process that participated in the workload, regardless of whether they remain alive or have terminated.
3. **Acceptance Gate Threshold:**
   $$\text{evaluatedCpuPct} \le 20.0\%$$
   The benchmark fails if *either* peak interval CPU spikes above $20.0\%$ *or* the whole-run continuous energy rate exceeds $20.0\%$.

### 9.3 Process Lifecycle & Energy Accounting Rules

1. **Exited Process CPU Retention:**
   When an application process terminates during the benchmark:
   - Its net consumed processor time is calculated: $\Delta \text{CPUSec}_p^{\text{net}} = \max(0, \text{totalSec}_p^{\text{final}} - \text{initialCpuSec}_p)$.
   - $\Delta \text{CPUSec}_p^{\text{net}}$ is added to `cumulativeExitedCpuSeconds`.
   - The process is evicted from `lastCpuMap` and `trackedPids`. Its energy is permanently preserved and cannot escape the whole-run gate.
2. **Live Process CPU Inclusion:**
   Live processes actively tracked at benchmark termination contribute their net consumed processor seconds:
   $$\text{liveConsumedCpuSeconds} = \sum_{p \in \text{lastCpuMap}} \max(0, \text{info.totalSec}_p - \text{meta.initialCpuSec}_p)$$
3. **Late-Discovered & Mid-Run Child Process Baseline Rule (DEF-CPU-01):**
   - *Pre-Existing Processes:* Any process whose creation timestamp precedes benchmark start ($\text{CreationDate} < \text{benchmarkStartTimeMs}$) initializes $\text{initialCpuSec} = \text{totalSec}$ at discovery. This establishes a baseline preventing pre-benchmark startup load from being charged to the benchmark.
   - *Mid-Run Spawned Children:* Any process spawned at or after benchmark start ($\text{CreationDate} \ge \text{benchmarkStartTimeMs} - 500\text{ ms}$) initializes $\text{initialCpuSec} = 0.0$. All CPU consumed between process creation and first WMI discovery is **100% preserved**.
4. **Mathematical Proof of Zero Double-Counting:**
   - Active processes exist exclusively in `lastCpuMap`; their energy is summed in `liveConsumedCpuSeconds`.
   - Exited processes exist exclusively in `cumulativeExitedCpuSeconds`.
   - Total energy is orthogonal: $\text{totalBenchmarkCpuSeconds} = \text{liveConsumedCpuSeconds} + \text{cumulativeExitedCpuSeconds}$. No processor second is ever tallied twice.
5. **Sticky Telemetry Failure Latch (DEF-CPU-02):**
   - If any discovery, WMI query, JSON parsing, or cardinality anomaly occurs during any interval, the tracker trips `hasEncounteredDiscoveryError = true`.
   - Subsequent successful ticks continue monitoring for diagnostic observability, but **can never clear the failure latch**.
   - At benchmark completion, if `hasEncounteredDiscoveryError == true`, the resource gates are marked fail-closed:
     $$\text{isProcessTreeValid} = \text{false}, \quad \text{Gate Value} = \text{null}, \quad \text{Status} = \text{FAIL\_INCOMPLETE\_DISCOVERY}$$

---

## 10. Final Acceptance Criteria Mapping Table (Revision 7)

| Criterion | Final Measurement Source | Exact PASS Threshold | Gating Status |
|:---|:---|:---:|:---:|
| **Stream Workload & Duration** | Monotonic timestamps $t_{1499} - t_0$ | $59,760 \le T_{\text{span}} \le 60,160\text{ ms}$ ($1,500\text{ events}$) | **GATING** |
| **Effective Pacing Rate** | $f_{\text{eff}} = \frac{1499}{t_{1499} - t_0} \times 1000$ | $24.90 \le f_{\text{eff}} \le 25.10\text{ Hz}$ | **GATING** |
| **Order Book Depth** | DOM Ladder Count & Engine Depth | Exactly 50 Bid levels and 50 Ask levels | **GATING** |
| **Backend Engine Latency** | Combined `OrderBookEngine` Pytest Benchmark | $\text{p95} \le 5.0\text{ ms}$ | **GATING** |
| **UI Responsiveness** | Event-to-rAF Callback Latency ($L_{\text{rAF}}$) | $\text{p95} \le 12.0\text{ ms}$ | **GATING** |
| **Active Chart Stability** | Chromium Hardware Frame Accumulator | Mean $\ge 50.0\text{ FPS}$ AND 1% Low $\ge 30.0\text{ FPS}$ | **GATING** |
| **Watchdog Inactivity Transition**| `transitionRecord.elapsedSinceLastWs` | $\le 5,000\text{ ms}$ ($3,000\text{ ms}$ target) | **GATING** |
| **Pipeline Data Integrity** | Deficit Reconciliations & Scenarios A–H | $\text{Deficit} == 0$; Scenarios A–H 100% Pass | **GATING** |
| **Process Tree Peak RAM** | Dynamic Process Tree Periodic Sampled Peak Aggregate Working Set | $\le 1.10\text{ GB}$ ($1,100\text{ MB}$) | **GATING** |
| **Process Tree Total CPU (Rev 7)**| $\max(\text{peakSampledCpuPct}, \text{wholeRunEffectiveCpuPct})$ with Sticky Latch | $\le 20.0\%$ | **GATING** |
| **Pacing Jitter Tail (p95)** | Schedule Jitter $P_{95}(\|J_i\|)$ | $\le 8.0\text{ ms}$ | **GATING** |
| **Pacing Jitter Tail (p99)** | Schedule Jitter $P_{99}(\|J_i\|)$ | $\le 15.0\text{ ms}$ | **GATING** |
| **Longest Dispatch Gap** | $\text{MaxGap} = \max(\Delta t_i)$ | $\le 100.0\text{ ms}$ | **GATING** |
| **Max Consecutive Missed Slots** | $\max(\text{run length of } \|J_i\| > 20\text{ ms})$ | $\le 2\text{ consecutive slots}$ | **GATING** |
