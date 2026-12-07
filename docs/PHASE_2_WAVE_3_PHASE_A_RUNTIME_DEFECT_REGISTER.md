# INSIDERVIEW DESKTOP — PHASE 2, WAVE 3: PHASE A RUNTIME DEFECT REGISTER

**Execution Mode:** Strict READ-ONLY (`0` fixes applied during verification)  
**Target Binary:** [`Insiderview Desktop.exe`](file:///E:/Insiderview-Desktop/release/win-unpacked/Insiderview%20Desktop.exe) (`SHA256: B7E90F152D0D4E64099BE361CF26E069FF19301876F2E9C6AC2F1B862D9533E1`)  
**Overall Project Baseline:** **46% — FROZEN**

---

## 1. Open Runtime Observations & Defects Register

| ID | Severity | Component / Location | Observed Runtime Behavior | Scope / Phase Impact | Recommendation |
|---|---|---|---|---|---|
| **OBS-A-01** | **MEDIUM** | [`backend/app/market_data/__init__.py#L2762,3188,4159,5865`](file:///E:/Insiderview-Desktop/backend/app/market_data/__init__.py#L4159) | Calling `window.insiderview.orderbook.get` and `timesales.get` in packaged EXE for active Deribit Option `DERIBIT:OPTIONS:BTC-25DEC26-100000-C` returned `{ status: "UNAVAILABLE", bestBid: null, bestAsk: null }` and `{ count: 0 }`. | **Phase A Scope Boundary:** Phase A locked Deribit Options *catalog discovery/storage*; frontend OptionChain & `fetchDeribitOptionCandles()` handle Options, while `MarketDataService` L2/WS/T&S still explicitly gates `provider == "DERIBIT" and product_type == "FUTURES"`. | Track under Phase B/D Deribit Options live/orderbook enablement if Option L2/T&S panels are enabled for Deribit Options. |
| **OBS-A-02** | **LOW** | [`electron/ipc-handlers.ts#L177-L186`](file:///E:/Insiderview-Desktop/electron/ipc-handlers.ts#L177-L186) | Calling `window.insiderview.instruments.list({ provider: 'COINDCX' })` in packaged EXE returned `count: 284` (all active permitted instruments; `0` CoinDCX rows) instead of `0`, because `ipc-handlers.ts` coerces non-allowlisted providers (`COINDCX`, `DELTA`) to `undefined` before querying `/api/v1/instruments`. *(Direct backend [`DatabaseManager.list_instruments(provider="COINDCX")`](file:///E:/Insiderview-Desktop/backend/app/db/__init__.py#L2672) returns `[]`.)* | **Non-Blocking:** Removed providers never appear in returned items (`0` CoinDCX/Delta rows), but filter callers passing deprecated provider strings receive unfiltered permitted instruments. | Return `{ count: 0, instruments: [] }` early in `ipc-handlers.ts` if caller supplies a known removed provider string, or reject unrecognized explicit providers. |
| **OBS-A-03** | **LOW** | [`backend/app/server.py#L137-L157`](file:///E:/Insiderview-Desktop/backend/app/server.py#L137-L157) | On `Sandbox 2` (`1.54 GiB` cloned DB): (1) `/health` reported `CONNECTED` with `instrumentCount: 261` before async `_bg_discovery()` finished adding `23` Deribit Options (`284` total); (2) [`providerStatus().discovery.forex_count`](file:///E:/Insiderview-Desktop/backend/app/api/__init__.py) reports static `20` from default `DiscoverySummary` (`NEVER_RUN`) while `catalogCounts.FOREX` is `32`; (3) `_footprint_retention_loop(initial_delay_sec=10.0)` pruned `141` >90-day candles in the cloned DB after `10s`. | **Non-Blocking Informational:** Expected current startup lifecycle & retention policy (`candle_retention_days=90`), not caused by Phase A scope lock. Wait for startup sync if strict deterministic post-boot `instrumentCount` is required on first `system:get-status`. | Optionally await `sync_deribit_options_catalog()` before readiness if UI needs `284` immediately on first paint, and sync `discovery_summary` telemetry with `catalogCounts`. |

---

## 2. Auth-Gated Coverage Boundaries (`NOT VERIFIED LIVE` vs Controlled Harness)

| Area | Runtime Status in Unauthenticated Sandbox EXE | Verification Status |
|---|---|---|
| **Exness Forex Live REST/WS** | `endpointConfigured: false`, `auth.state: "ENDPOINT_UNSPECIFIED"`, `stream.state: "DISCONNECTED"` | **Auth/Endpoint-Gated** — Verified in controlled harness (`test_wave1_backfill_and_deribit_remediation.py::test_exness_overflow_consumer_and_owned_tasks_shut_down_cleanly`), `0` regressions. |
| **FYERS NSE Live REST/WS** | `socketConnected: false`, `feedState: "DISCONNECTED"` | **Auth-Gated** — Option search (`NIFTY`, `RELIANCE`, `BANKNIFTY` exclusion) verified live in packaged EXE (`bankniftyCount: 0`, `niftyCount: 10`, `relianceCount: 10`); streaming verified via controlled `test_fyers_auth.py`. |
| **Electron WS Overflow Replay (`missedSeqStart - 1`)** | Not triggered artificially against live child `/ws` socket | Verified via controlled `MockWebSocket` harness in `Wave3PhaseARemediation.test.tsx` (`lastSeq: 11`) + `confirmAlertDelivery` roundtrip verified live in packaged EXE (`{ acknowledged: true }`). |

---

## 3. Summary Decision Counts

- **CRITICAL / BLOCKER Defects:** `0`
- **HIGH Defects:** `0`
- **MEDIUM Findings:** `1` (`OBS-A-01` — Deribit Options L2/T&S backend scope boundary)
- **LOW Findings:** `2` (`OBS-A-02` IPC `COINDCX` filter fallback; `OBS-A-03` async startup discovery count / retention timing / static `DiscoverySummary.forex_count`)
