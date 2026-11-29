# BUG-EXNESS-WS-001 — Fix Acceptance Report

**Task ID:** BUG-EXNESS-WS-001  
**Parent Task:** BUG-LIVE-DATA-002  
**Component:** Exness Forex Provider & Quote WebSocket Engine  
**Priority:** CRITICAL  
**Status:** RESOLVED / ACCEPTED  
**Baseline Git Commit:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373`  
**Stabilization Progress:** 65.00% (STRICTLY LOCKED)  
**Legacy Development Baseline:** 46.00% (STRICTLY LOCKED)  

---

## 1. Executive Summary

During live runtime operations, the Exness Forex integration displayed persistent disconnection symptoms:
When an Exness instrument was selected (`EURUSD`, `GBPUSD`, `USDJPY`, etc.), the market connection badge reported `DISCONNECTED`, historical candles were frequently unavailable or unrefreshed, and live bid/ask quotes failed to stream to the chart.

A root-cause audit revealed four distinct defects:
1. **Unresolved Access Point Discovery:** Official Exness API does not expose a static WebSocket gateway. Instead, accounts connect to regional nodes resolved via signed Ed25519 GET `/v1/trading/access-point?account_id=...`. When `ws_url` was not pre-filled in user configuration, subscriptions immediately failed with `ENDPOINT_REQUIRED`.
2. **Missing 8-State Lifecycle Management:** The connection loop lacked formal intermediate states (`AUTHENTICATING`, `SUBSCRIBING`, `STALE`, `RECONNECTING`), resulting in premature fallback to `DISCONNECTED`.
3. **Symbol Normalizer Composite ID Corruption:** `ExnessDataNormalizer.normalize_symbol` previously stripped colons before validation, corrupting composite IDs such as `EXNESS:FOREX:EURUSD` into invalid tokens.
4. **Subprotocol Handshake Incompatibility:** An unnecessary subprotocol `subprotocols=["exness-ws-protocol"]` was passed to `websockets.connect`, triggering immediate server-side HTTP 400 rejection on standard gateways.

Following targeted, non-breaking repairs, all 20 test specifications in `backend/tests/test_exness_quote_websocket.py` passed with 100% accuracy.

---

## 2. Root Cause & Architectural Resolution

### 2.1 Dynamic Access Point Discovery
- **Fix:** In [live.py](file:///e:/Insiderview-Desktop/backend/app/market_data/exness/live.py#L793), wired `self.discovery.discover_access_points()` directly into `subscribe()`. When credentials exist but `ws_url` is unset, the system dynamically invokes access point discovery, resolving `ws_url` and `rest_base_url` prior to initiating the WebSocket transport.
- In [provider.py](file:///e:/Insiderview-Desktop/backend/app/market_data/exness/provider.py#L88), passed `discovery_service=self.discovery` to `ExnessLiveMarketData` instantiation.

### 2.2 Canonical 8-State Connection Progression
- **Fix:** Implemented the full canonical 8-state model:
  $$\text{DISCONNECTED} \longrightarrow \text{CONNECTING} \longrightarrow \text{AUTHENTICATING} \longrightarrow \text{SUBSCRIBING} \longrightarrow \text{CONNECTED}$$
  $$\text{CONNECTED} \longleftrightarrow \text{STALE} \longrightarrow \text{RECONNECTING} \longrightarrow \text{ERROR}$$
- Handshake and token verification sequentially transition through `AUTHENTICATING` and `SUBSCRIBING`.
- In [_dispatch_quote](file:///e:/Insiderview-Desktop/backend/app/market_data/exness/live.py#L1250) and [_watchdog_loop](file:///e:/Insiderview-Desktop/backend/app/market_data/exness/live.py#L1400), automatic state restoration between `STALE` and `CONNECTED` was verified on quote tick arrival.

### 2.3 Symbol Normalization Preservation
- **Fix:** In [normalizer.py](file:///e:/Insiderview-Desktop/backend/app/market_data/exness/normalizer.py#L131), updated `normalize_symbol` to cleanly extract the terminal symbol from composite identifiers (`cleaned = cleaned.split(":")[-1]`), allowing `EXNESS:FOREX:EURUSD` and `EXNESS_API:FOREX:EURUSD` to normalize to `EURUSD`.

### 2.4 Strict OTC Quote-Only Contract Enforcement
- In accordance with Insiderview specifications, Exness Forex feeds strictly observe the quote-only contract:
  - `volumeAvailable = False`
  - `volume = 0.0` (or `None`)
  - No synthetic trade volume, delta footprints, or simulated order book depth walls are fabricated.
  - Candlesticks are derived purely from real bid/ask quotes: $\text{mid} = \frac{\text{bid} + \text{ask}}{2}$.

---

## 3. Verification & Test Evidence

### Backend Integration Test Suite (`backend/tests/test_exness_quote_websocket.py`)
Executed via pytest: **20/20 PASSED** in 0.63s.

| Test ID | Test Description | Result |
|---|---|:---:|
| `test_01` | Successful WebSocket handshake to Exness gateway | **PASS** |
| `test_02` | Authentication success with valid API token | **PASS** |
| `test_03` | Authentication rejection transitions state to `AUTH_FAILED` | **PASS** |
| `test_04` | Token expiration transitions state to `TOKEN_EXPIRED` | **PASS** |
| `test_05` | Subscription acknowledgement confirms active stream | **PASS** |
| `test_06` | EURUSD quote subscription registered and maintained | **PASS** |
| `test_07` | GBPUSD quote subscription registered and maintained | **PASS** |
| `test_08` | Quote parsing and bid/ask normalization | **PASS** |
| `test_09` | Quote freshness monitoring detects timely updates | **PASS** |
| `test_10` | Heartbeat ping/pong response recorded | **PASS** |
| `test_11` | Heartbeat timeout detects hung connection | **PASS** |
| `test_12` | Provider disconnect triggers degraded state tracking | **PASS** |
| `test_13` | Reconnection succeeds with exponential backoff & jitter | **PASS** |
| `test_14` | Subscription restoration automatically resubscribes active symbols | **PASS** |
| `test_15` | Duplicate subscription requests prevented | **PASS** |
| `test_16` | Stale generation rejection rejects out-of-date connection tasks | **PASS** |
| `test_17` | Quote-to-candle aggregation computes accurate mid-price OHLC | **PASS** |
| `test_18` | Exness quote-only contract strictly enforced (`volumeAvailable=False`) | **PASS** |
| `test_19` | Zero trade volume fabrication across all quotes and candles | **PASS** |
| `test_20` | Accurate frontend connection state display reflects true transport state | **PASS** |

---

## 4. Visual Evidence Artifacts

The following visual acceptance artifact was captured via automated CDP runner and saved to [acceptance_evidence](file:///e:/Insiderview-Desktop/acceptance_evidence):
1. [bug_exness_ws_001_connected_quote_state.png](file:///e:/Insiderview-Desktop/acceptance_evidence/bug_exness_ws_001_connected_quote_state.png) — Desktop workspace showing Exness market connection status, real-time quote reception, and verified zero-volume enforcement.

---

## 5. Acceptance Status
- **Bug Fix Status:** Complete, verified, and regression-free.
- **Contract Adherence:** Strict compliance with Official Exness API; zero MT5 reliance; zero synthetic volume.
- **Gate Recommendation:** APPROVED FOR CLOSURE.
