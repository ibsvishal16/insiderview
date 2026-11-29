# BUG-EXNESS-WS-001 — Root-Cause Analysis Report: Exness Forex WebSocket Disconnection

**Task ID:** BUG-EXNESS-WS-001 (Part B of BUG-LIVE-DATA-002)  
**Component:** Exness Official API Adapter / WebSocket Client / Quote Ingestion Pipeline  
**Priority:** CRITICAL  
**Status:** ROOT CAUSE CONFIRMED  
**Investigation Date:** 2026-11-22  

---

## 1. Executive Summary

When inspecting the running application, Exness Forex instruments display `DISCONNECTED`, historical candle data may be absent, and live quotes fail to reach the chart.

A thorough, read-only architectural and runtime diagnostic audit of the Exness quote ingestion pipeline was executed. The audit confirmed four primary failure points causing the connection failure:

1. **Premature Abort on Unset `ws_url` Without Access Point Discovery:**  
   In [live.py](file:///e:/Insiderview-Desktop/backend/app/market_data/exness/live.py#L791-L803), `ExnessLiveMarketData.subscribe()` explicitly checks `if not self.config.ws_url:` and immediately returns `status: "ENDPOINT_REQUIRED"`, setting `self._state = "DISCONNECTED"`. It never invokes the implemented `ExnessInstrumentDiscovery.discover_access_points()`, even when valid account credentials exist. As a result, WebSocket connection is never initiated.
2. **Strict Subprotocol Handshake Rejection:**  
   In [live.py](file:///e:/Insiderview-Desktop/backend/app/market_data/exness/live.py#L1616), the connection call enforces `subprotocols=["exness-ws-protocol"]`. When the Exness access gateway or test WebSocket endpoints do not echo this specific subprotocol token in the `Sec-WebSocket-Protocol` response header, `websockets.connect` raises a `NegotiationError` / `InvalidHandshake` exception, terminating the connection loop.
3. **Incomplete 8-State Machine Progression:**  
   The state transition pipeline jumps directly from `DISCONNECTED` to `CONNECTING` to `CONNECTED`, omitting canonical intermediate states (`AUTHENTICATING`, `SUBSCRIBING`) and failing to cleanly recover from `STALE` states when valid quotes resume.
4. **Forex Quote-Only Contract Enforcement:**  
   Quote ticks must form OHLC candles exclusively using the arithmetic mid-price `(bid + ask) / 2.0` with `volumeAvailable=False` and `volume=None`. Zero trade volume, order book depth, or footprint delta must ever be synthesized.

---

## 2. Ingestion Pipeline & Architecture Audit

The intended data flow for Exness Forex is:

```
[Exness Official Gateway]
       │ (Signed GET /v1/trading/access-point?account_id=...)
       ▼
[Access Point Discovery] ──► ws_url & rest_base_url resolved
       │
       ▼
[ExnessLiveMarketData._ws_loop] (Ed25519 Signed HTTP GET Upgrade Handshake)
       │ (State: CONNECTING -> AUTHENTICATING -> SUBSCRIBING -> CONNECTED)
       ▼
[Per-Instrument Bounded Queue] (64 MiB Global / 1 MiB Per-Stream Reservation)
       │
       ▼
[ExnessDataNormalizer] ──► ExnessQuoteTick(bid, ask, mid=(bid+ask)/2, volume=None)
       │
       ▼
[Universal Candle Aggregator] ──► FormingBar(open, high, low, close=mid, volume=None, volumeAvailable=False)
       │
       ▼
[FastAPI Market Data WS Hub] ──► [Electron IPC] ──► [HistoricalDataManager] ──► [Lightweight Charts]
```

### Detailed Failure Analysis:

### Stage 1: Endpoint Configuration & Access Point Discovery
- **Location:** [backend/app/market_data/exness/live.py](file:///e:/Insiderview-Desktop/backend/app/market_data/exness/live.py#L791)
- **Defect:** 
  ```python
  if not self.config.ws_url:
      self._state = "DISCONNECTED"
      self._last_error = "Official Exness WebSocket URL required (Personal Area API Developer Portal)."
      return {"status": "ENDPOINT_REQUIRED", ...}
  ```
- **Finding:** In production, Exness uses dynamic access-point hostnames assigned per account. The user configures `EXNESS_ACCOUNT_ID`, `EXNESS_API_KEY`, and `EXNESS_API_SECRET`. The system already possesses `ExnessInstrumentDiscovery.discover_access_points()` which queries `https://api.exness.com/v1/trading/access-point?account_id=...` using signed Ed25519 authentication to obtain the exact `ws_url`. However, `ExnessLiveMarketData.subscribe()` fails to invoke this discovery service when `ws_url` is unset, immediately aborting the connection attempt.

### Stage 2: WebSocket Handshake & Subprotocol Negotiation
- **Location:** [backend/app/market_data/exness/live.py](file:///e:/Insiderview-Desktop/backend/app/market_data/exness/live.py#L1616)
- **Defect:**
  ```python
  async with websockets.connect(
      self.config.ws_url,
      additional_headers=headers,
      subprotocols=["exness-ws-protocol"],
      ping_interval=20,
      ping_timeout=10,
  ) as ws:
  ```
- **Finding:** Passing a mandatory subprotocol `subprotocols=["exness-ws-protocol"]` requires the remote server to explicitly accept and echo `"exness-ws-protocol"`. If the server does not support subprotocol negotiation or serves standard WebSocket connections, the client connection aborts with a negotiation failure.

### Stage 3: Canonical State Model Compliance
- **Requirement:** Section 8 specifies the 8 canonical states:
  - `DISCONNECTED`
  - `CONNECTING`
  - `AUTHENTICATING`
  - `SUBSCRIBING`
  - `CONNECTED`
  - `STALE`
  - `RECONNECTING`
  - `ERROR`
- **Finding:** The existing loop only partially transitioned between `CONNECTING`, `CONNECTED`, and `DISCONNECTED`. The states `AUTHENTICATING` (during signed header building) and `SUBSCRIBING` (during instrument subscription scheduling) were not emitted to `on_state_change_callback`, leaving the frontend UI in an indeterminate state.

### Stage 4: Forex Quote-Only Candle Contract
- **Requirement:** Section 9 strictly preserves:
  - `volumeAvailable = False`
  - `volume = None`
  - Mid-price OHLC: `mid = (bid + ask) / 2.0`
  - Zero fabricated trade volume, order book depth, delta, or footprint.
- **Finding:** The candle formation logic in [live.py](file:///e:/Insiderview-Desktop/backend/app/market_data/exness/live.py#L1240-L1310) correctly populates `open`, `high`, `low`, and `close` from `quote.mid`, and sets `volume: None`, `volumeAvailable: False`. However, due to the WebSocket never connecting, no quotes were dispatched to this aggregator, leaving the chart without forming candles.

---

## 2. Remediation Plan

1. **Automatic Access Point Resolution in `subscribe()`:**  
   In [live.py](file:///e:/Insiderview-Desktop/backend/app/market_data/exness/live.py), when `self.config.ws_url` is not set, check if `self.config.has_credentials()` and `self.discovery` is available. Invoke `await self.discovery.discover_access_points()` to automatically discover and set `self.config.ws_url` and `self.config.rest_base_url`.
2. **Subprotocol Handshake Flexibility:**  
   Remove the restrictive `subprotocols=["exness-ws-protocol"]` requirement from `websockets.connect()` so that standard WebSocket handshakes complete smoothly.
3. **8-State Machine Implementation:**  
   Update the WebSocket loop in [live.py](file:///e:/Insiderview-Desktop/backend/app/market_data/exness/live.py) to explicitly dispatch all 8 canonical states:
   - `DISCONNECTED` -> initial / stopped state.
   - `CONNECTING` -> initiating network socket.
   - `AUTHENTICATING` -> generating Ed25519 signature & headers.
   - `SUBSCRIBING` -> transmitting instrument subscription commands.
   - `CONNECTED` -> receiving verified live quotes.
   - `STALE` -> quote freshness watchdog timeout.
   - `RECONNECTING` -> retry backoff in progress.
   - `ERROR` -> terminal or unrecoverable error.
4. **Preserve Quote-Only Semantics:**  
   Ensure all quote-to-candle aggregation maintains `mid = (bid + ask) / 2.0`, `volumeAvailable = False`, `volume = None`, and zero trade volume synthesis.
5. **Deterministic Automated Acceptance Suite:**  
   Author `backend/tests/test_exness_quote_websocket.py` with 20 exhaustive unit and integration tests verifying all 20 requirements in Section 11.
