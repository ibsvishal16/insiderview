# ISTS-2.4.4 — Exness Stale Feed Watchdog & Reconnect Integrity Report

**Project:** Insiderview Desktop  
**Path:** `E:\Insiderview-Desktop`  
**Baseline Commit:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373` (`master`)  
**Phase:** Phase 2 — Data Integrity (Total Phase Weight: 14.00%)  
**Mode:** S/M — IMPLEMENTATION + TARGETED REGRESSION TESTS  
**Stabilization Progress:** 11.00% (Strictly locked awaiting Phase 2 completion)  
**Development Baseline:** 46.00% — LOCKED  

---

## 1. Executive Summary

Task **ISTS-2.4.4** implements robust feed-staleness monitoring, transport disconnect classification, exponential reconnect backoff with jitter, concurrency guards, and subscription restoration for the Exness live Forex streaming pipeline:
- **EXN-05**: Closed. Stale quote detection and out-of-order handling are fully operational with 30-second per-instrument watchdog monitoring and bounded transition notifications.
- **EXN-09**: Recoverable reconnect & subscription restoration addressed. Provider limitation retained: Exness Trader API does not support sequence-based historical tick/quote replay; recovery is restricted to supported historical OHLC candles without synthetic tick fabrication.

Targeted testing validated **16/16 tests passing** in `backend/tests/test_exness_stale_watchdog_reconnect.py` and **110/110 total tests passing** across the comprehensive market data, byte budget, and data integrity test suite.

---

## 2. Remediated Architecture & Key Invariants

### 2.1 Stale Quote Watchdog (`check_stale_feed`)
- **Configured Timeout**: `stale_quote_timeout_sec = 30.0` (configurable via `ExnessConfig`).
- **Monotonic Duration Measurement**: Uses `_clock_fn` (default `time.monotonic`) for elapsed duration calculations, completely immune to NTP steps or wall-clock skew.
- **Chronological Separation**: Exchange event timestamps (`quote.timestamp_ms`) are strictly reserved for OHLC aggregation; local monotonic time is used for quote freshness.
- **Per-Instrument Isolation**: Each subscribed Forex instrument (`EXNESS:FOREX:<symbol>`) is tracked independently. A quiet or illiquid market symbol (e.g. `AUDCAD`) reaching 35s quote age transitions to stale independently without corrupting or marking active instruments (e.g. `EURUSD`, `GBPUSD`) as stale.
- **Bounded State Transitions**: Transitions generate typed `ExnessStaleTransitionEvent` notifications dispatched via `on_stale_callback`. State notifications are deduplicated (`_stale_notified`) so that stale events are only emitted on state changes (healthy $\rightarrow$ stale, stale $\rightarrow$ healthy), preventing notification flooding.
- **Restoration Conditions**: An instrument returns to healthy status ONLY after a genuine valid quote arrives and connection is verified.

### 2.2 Distinguishing Transport Health from Feed Staleness
The architecture clearly separates distinct states in `ExnessLiveStatus`:
1. **Transport Disconnected**: `state == "DISCONNECTED"` or `"RECONNECTING"`.
2. **Heartbeat / Ping Timeout**: Transport connection closed, triggering automatic reconnect.
3. **Connected but Frozen Stream**: `state == "CONNECTED"`, but all subscribed instruments exceed 30.0s without quotes (`feedFrozen = True`, `isStale = True`, `sessionHealthy = False`).
4. **Individual Instrument Stale**: Transport is healthy (`state == "CONNECTED"`, `sessionHealthy = True`), active symbols stream normally, while only the quiet symbol is flagged (`instrumentStaleStatus[quiet_inst] = True`, `staleInstruments = [quiet_inst]`).
5. **No Synthetic Fabrication**: Quiet symbols accurately expose their real quote age in seconds (`instrumentQuoteAgeSec`); no artificial ticks or volume are ever fabricated.

### 2.3 Resilient Bounded Reconnect & Subscription Restoration
- **Exponential Backoff with Bounded Jitter**:
  $$\text{delay} = \min\left(\text{max\_reconnect\_delay\_sec},\; 1.5^{\min(\text{attempt}, 6)} + \text{Uniform}(0.1, 1.0)\right)$$
  Prevents thundering herd problems against Exness gateways.
- **Concurrency Guard**: `_reconnect_lock` and `_is_reconnecting` flag ensure that multiple simultaneous reconnect triggers execute sequentially without spawning duplicate background loops or orphan tasks.
- **Resource Hygiene**: Old WebSocket connections are explicitly closed (`ws.close()`) and nullified prior to retry.
- **Full Resubscription**: Upon successful connection, subscription commands (`ticks` event) for all active entries in `_active_subscriptions` are automatically dispatched.
- **State Preservation**: Reconnecting the socket does NOT reset `_stale_instruments` or clear degraded integrity flags; an instrument clears stale status only upon receiving a verified quote tick.

### 2.4 Disconnect Gaps & Data Quality Propagation
- **Incident Timing**: When transport disconnects, `disconnectStartAt` (ISO 8601 UTC) and `_disconnect_start_ms` are permanently recorded.
- **Integrity Status**: Overall live stream integrity status switches to canonical `DEGRADED_DISCONNECT_GAP`.
- **Forming Candle Marking**: Any forming candle that spans the disconnect interval is marked with `dataQuality = "DEGRADED_DISCONNECT_GAP"`.
- **Historical Backfill Boundaries**: Exness Trader API natively supports historical candles (M1, M5, H1, D1) via `ExnessHistoricalCandles`, but does not provide historical tick feeds. Downstream systems backfill supported candle boundaries only and never attempt synthetic tick fabrication from candle OHLC.
- **Forex OTC Honesty**: Central volume remains unavailable (`volumeAvailable = False`, `volume = None` or `0.0`, `volumeUnit = EXNESS_VOLUME_UNAVAILABLE_UNIT`).

---

## 3. Targeted Test Results

Test suite: `backend/tests/test_exness_stale_watchdog_reconnect.py`  
Command: `backend\.venv\Scripts\python.exe -m pytest backend/tests/test_exness_stale_watchdog_reconnect.py -v`

| # | Test Scenario | Result | Duration |
|:---|:---|:---:|:---:|
| 1 | `test_healthy_quotes_within_30_seconds` | **PASSED** | 0.05s |
| 2 | `test_instrument_becomes_stale_after_configured_timeout` | **PASSED** | 0.06s |
| 3 | `test_one_stale_instrument_does_not_falsely_mark_every_other_instrument_stale` | **PASSED** | 0.07s |
| 4 | `test_websocket_connected_but_quote_stream_frozen` | **PASSED** | 0.06s |
| 5 | `test_heartbeat_timeout_triggers_reconnect` | **PASSED** | 0.04s |
| 6 | `test_transport_disconnect_records_disconnect_time_and_gap` | **PASSED** | 0.04s |
| 7 | `test_reconnect_with_bounded_backoff_and_jitter` | **PASSED** | 0.04s |
| 8 | `test_successful_resubscription_of_all_intended_symbols` | **PASSED** | 0.05s |
| 9 | `test_no_duplicate_reconnect_workers` | **PASSED** | 0.05s |
| 10 | `test_stale_state_not_cleared_merely_by_reconnect` | **PASSED** | 0.07s |
| 11 | `test_healthy_state_restored_after_valid_quote_arrival` | **PASSED** | 0.07s |
| 12 | `test_quiet_instrument_does_not_falsely_become_confirmed_disconnected` | **PASSED** | 0.07s |
| 13 | `test_multiple_stale_instruments_handled_independently` | **PASSED** | 0.08s |
| 14 | `test_disconnect_interval_persisted_or_represented` | **PASSED** | 0.06s |
| 15 | `test_no_fabricated_quote_events_during_recovery` | **PASSED** | 0.05s |
| 16 | `test_forex_volume_remains_unavailable` | **PASSED** | 0.05s |

**Total:** 16 passed in 1.02s.

---

## 4. Comprehensive Regression Verification

Full regression suite including Exness stale watchdog, Exness quote accuracy, Exness bounded queues, Phase 4.1 Exness, universal candle engine, byte budget manager, CoinDCX per-instrument queues, CoinDCX overflow data quality, and persistence durability:

```powershell
backend\.venv\Scripts\python.exe -m pytest backend/tests/test_exness_stale_watchdog_reconnect.py backend/tests/test_exness_quote_accuracy.py backend/tests/test_exness_bounded_queues.py backend/tests/test_phase4_1_exness.py backend/tests/test_exness_universal_candle_engine.py backend/tests/test_market_data_byte_budget.py backend/tests/test_coindcx_per_instrument_queues.py backend/tests/test_coindcx_overflow_data_quality.py backend/tests/test_coindcx_persistence_durability.py -v
```

**Result:**
```
======================= 110 passed, 2 warnings in 3.81s =======================
```

---

## 5. Working Tree & Git Status

```
Branch: master
HEAD: b9375ab546de0b328f9fb8bf91ab8b4c54a02373
Zero commits created. Working tree preserved.
```

Modified files for Exness stale watchdog & reconnect integrity:
- `backend/app/market_data/exness/normalizer.py`: Support `"t"` and `"s"` shorthand payload keys in `normalize_quote_tick`.
- `backend/app/market_data/exness/live.py`: Added `ExnessStaleTransitionEvent`, `check_stale_feed()`, `compute_reconnect_delay()`, `reconnect()`, `_watchdog_loop()`, and per-instrument freshness tracking in `ExnessLiveStatus`.
- `backend/app/market_data/exness/provider.py`: Wired `on_stale_callback` preservation during `update_config()`.
- `backend/app/market_data/exness/__init__.py`: Exported `ExnessStaleTransitionEvent`.
- `backend/tests/test_exness_stale_watchdog_reconnect.py`: 16 comprehensive unit tests.

---

## 6. Risk Registry & Provider Limitations

| Issue ID | Classification | Resolution Status | Details |
|:---|:---|:---:|:---|
| **EXN-05** | Stale quotes / out-of-order distortion | **CLOSED** | Remediated via 30s monotonic watchdog, event-time ordering, and historical retention in ISTS-2.4.3 & ISTS-2.4.4. |
| **EXN-09** | Missing historical tick recovery | **RETAINED AS LIMITATION** | Exness Trader API provides historical candles (M1..MN) but does not provide sequence-based historical tick recovery. System backfills supported candles only without fabricating ticks. |

---

## 7. Status & Stabilization Lock

- **Stabilization Progress:** 11.00% (Strictly locked awaiting full Phase 2 completion)
- **Development Baseline:** 46.00% — LOCKED
