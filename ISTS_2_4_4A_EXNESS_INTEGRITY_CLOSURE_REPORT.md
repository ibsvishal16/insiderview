# ISTS-2.4.4A — Exness Stale-State, Volume Semantics & Disconnect Persistence Closure Report

**Project:** Insiderview Desktop  
**Project Path:** `E:\Insiderview-Desktop`  
**Phase:** Phase 2 — Data Integrity  
**Task Type:** XS — Targeted Acceptance Verification and Minimal Remediation  
**Predecessor:** ISTS-2.4.4  
**Baseline Commit:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373` (`master`)  
**Status:** **ACCEPTED**

---

## 1. Master Progress Tracker — Mandatory

- **Stabilization progress:** **11.00% — LOCKED**
- **Development baseline:** **46.00% — LOCKED**
- Phase 0: 3% (Complete)
- Phase 1: 8% (Complete)
- Phase 2: 14% — in progress (ISTS-2.1 to ISTS-2.4.4A complete; awaiting full Phase 2 completion)
- Overall stabilization accepted progress remains strictly locked at 11.00% until formal milestone authorization.
- No subtask weights invented. Master tracker maintained strictly.

---

## 2. Objective & Scope

ISTS-2.4.4A resolves the three remaining acceptance gaps identified during the engineering review of ISTS-2.4.4 without broad refactoring, without modifying CoinDCX/Binance/Fyers implementations, and preserving all existing modified/untracked files:

1. **Strict Forex Volume-Unavailable Semantics**:
   - `volumeAvailable` remains strictly `False`.
   - Public Exness volume values emit `None` (JSON `null`), never numeric `0.0`.
   - `volumeUnit` identifies unavailable Forex volume (`EXNESS_VOLUME_UNAVAILABLE_UNIT = "Unavailable (Forex OTC Quotes)"`).
   - Zero synthetic trade count, volume, bid volume, ask volume, or footprint delta generated from quote updates.
   - Persistence and serialization boundaries in `DatabaseManager.get_candles()` restore `volume = None`, `volumeAvailable = False`, `hasIncompleteVolume = True`.

2. **Stale Feed vs. Quiet Market Classification**:
   - Distinct, honest states: one quiet instrument (e.g. illiquid symbol) does not mark transport disconnected; quote timeout alone does not prove transport failure.
   - Decoupled state evaluation: `heartbeatHealthy`, `feedFrozen`, `sessionHealthy`.
   - `set_instrument_session_status(instrument_id, status)` records verified broker trading session statuses without inventing session metadata.
   - Zero duplicate transition notifications emitted during steady-state watchdog inspections.

3. **Disconnect Incident and Candle Persistence**:
   - Multi-cycle disconnect boundary isolation: cycle 2 generates independent timestamps and never reuses cycle 1 start timestamps.
   - Candle spanning confirmed disconnect receives `DEGRADED_DISCONNECT_GAP`.
   - Subsequent candle formed after reconnect without disconnect overlap receives `NO_KNOWN_LOCAL_LOSS`.
   - Disconnect incidents persist to SQLite `application_metadata` under key `stream_incident:EXNESS:FOREX:{start_ms}` and survive cold reopen.
   - Degraded candles persist to SQLite WAL and restore `isComplete = True`, `dataQuality = DEGRADED_DISCONNECT_GAP`, `volume = None` across cold reopen.

---

## 3. Remediation Details

### Gap 1: Strict Forex Volume-Unavailable Semantics
- **`backend/app/market_data/exness/live.py`**:
  - `seed_forming_bar()`: sets `"volume": None`, `"volumeAvailable": False`, `"volumeUnit": EXNESS_VOLUME_UNAVAILABLE_UNIT`.
  - Initial forming bar in `_process_quote_item()`: sets `"volume": None`, `"volumeAvailable": False`, `"volumeUnit": EXNESS_VOLUME_UNAVAILABLE_UNIT`.
  - Rollover forming bar in `_process_quote_item()`: sets `"volume": None`, `"volumeAvailable": False`, `"volumeUnit": EXNESS_VOLUME_UNAVAILABLE_UNIT`.
  - Rollover closed bar emitted to `on_candle_callback`: preserves `"volume": None`.
- **`backend/app/db/__init__.py`**:
  - `DatabaseManager.get_candles()`: inspects `product_type`, `provider`, and `instrument_id`. If Forex/Exness, outputs `"volume": None`, `"volumeAvailable": False`, `"volumeUnit": "Unavailable (Forex OTC Quotes)"`, `"hasIncompleteVolume": True`.
  - Corrects canonical quality decoding from `source` for all 7 states: `DEGRADED_LOCAL_OVERFLOW`, `DEGRADED_DISCONNECT_GAP`, `RECONCILED_OHLCV_CONDITIONAL`, `DEGRADED_UNKNOWN_ATTRIBUTION`, `UNCERTAIN_CRASH_GAP`, `PROVIDER_COMPLETENESS_UNKNOWN`, `NO_KNOWN_LOCAL_LOSS`.

### Gap 2: Stale Feed vs. Quiet Market Classification
- **`ExnessLiveStatus` Model Additions**:
  - `heartbeatHealthy: bool = True`
  - `lastHeartbeatAt: str | None = None`
  - `disconnectIncidentsCount: int = 0`
  - `disconnectIncidents: list[dict[str, Any]] = Field(default_factory=list)`
  - `instrumentSessionStatus: dict[str, str] = Field(default_factory=dict)`
- **`ExnessLiveMarketData` Methods & Properties**:
  - `record_heartbeat(timestamp_iso, timestamp_monotonic)`: updates heartbeat vitality without inventing quote events.
  - `set_instrument_session_status(instrument_id, status)`: records verified broker session states (e.g. `"MARKET_CLOSED"`, `"HALTED"`, `"QUIET"`).
  - `get_status()` logic:
    - If quotes are actively flowing across the connection on any instrument, `heartbeat_healthy = True`.
    - If all subscribed instruments time out, `feed_frozen = True`.
    - `session_healthy = (state == "CONNECTED" and not feed_frozen)`.
    - One quiet instrument (e.g. `EURTRY`) entering stale timeout sets `instrumentStaleStatus["EXNESS:FOREX:EURTRY"] = True`, but transport remains `CONNECTED`, `feed_frozen = False`, and `session_healthy = True`.
  - `check_stale_feed()`: uses monotonic clock and per-instrument state tracking (`_stale_notified`) to guarantee zero duplicate transition notifications on consecutive watchdog rounds.

### Gap 3: Multi-Cycle Disconnect Boundaries & Persistence
- **`ExnessLiveMarketData` Disconnect Incident Tracking**:
  - `record_disconnect(reason, timestamp_iso, timestamp_ms)`: creates active disconnect markers `_current_disconnect_start_time` and `_current_disconnect_start_ms`.
  - `record_reconnect(timestamp_iso, timestamp_ms)`: archives completed incident with `{incident_id, start_ms, end_ms, duration_ms, reason, integrity_status}` into `_disconnect_incidents` and resets `_current_disconnect_start_ms = None`.
  - Multi-cycle isolation: second disconnect cycle encounters `_current_disconnect_start_ms is None`, creating a fresh incident with its own distinct `start_ms` strictly greater than cycle 1's `end_ms`.
  - `is_candle_in_disconnect_gap(open_time_ms, tf)`: checks whether the candle timeframe bucket `[open_time_ms, open_time_ms + tf_ms)` overlaps with any active disconnect or archived completed disconnect incident.
  - Forming candle spanning disconnect gap receives `DEGRADED_DISCONNECT_GAP`.
  - Forming candle opened after reconnect without disconnect overlap receives `NO_KNOWN_LOCAL_LOSS`.
- **`MarketDataService` Integration (`backend/app/market_data/__init__.py`)**:
  - `_on_exness_state_change()`: iterates over `live_md.disconnect_incidents`, queuing each into `_pending_stream_incidents` under key `stream_incident:EXNESS:FOREX:{start_ms}` and flushing to SQLite `application_metadata`.
  - `_on_exness_candle()`: appends canonical data-quality suffix to `source` (e.g. `EXNESS_API_LIVE_QUOTES_DEGRADED_DISCONNECT_GAP`) when inserting into SQLite `candles` table, ensuring cold reopen restores the exact data quality.

---

## 4. Verification Evidence

### Targeted Closure Test Suite: `backend/tests/test_exness_closure_integrity.py`
All 8 targeted closure tests PASSED:

| Test Name | Verification Focus | Result |
| :--- | :--- | :--- |
| `test_forex_quote_and_candle_volume_strictly_none` | Quote ticks, forming bars, rollover bars, and seeded bars hold `volume = None`, `volumeAvailable = False`, `volumeUnit = EXNESS_VOLUME_UNAVAILABLE_UNIT` | **PASS** |
| `test_forex_candle_persistence_and_cold_reopen_volume_none` | Closed Forex candle persisted to SQLite restores `volume = None`, `volumeAvailable = False`, `isComplete = True` after cold reopen | **PASS** |
| `test_stale_feed_vs_quiet_market_classification` | Quiet instrument stale timeout leaves transport `CONNECTED`, `feedFrozen = False`, `sessionHealthy = True`, `heartbeatHealthy = True` | **PASS** |
| `test_no_duplicate_stale_transition_notifications` | Watchdog generates exactly 1 event on state transition and zero events during steady state | **PASS** |
| `test_multi_cycle_disconnect_boundaries_isolation` | Cycle 1 and Cycle 2 disconnects generate isolated, non-overlapping boundaries without timestamp reuse | **PASS** |
| `test_candle_disconnect_gap_and_healthy_subsequent_candle` | Candle spanning disconnect gets `DEGRADED_DISCONNECT_GAP`; subsequent candle post-reconnect gets `NO_KNOWN_LOCAL_LOSS` | **PASS** |
| `test_disconnect_incidents_persisted_to_metadata_survive_reopen` | Disconnect incidents in `application_metadata` survive cold restart and query via `get_stream_incidents("EXNESS")` | **PASS** |
| `test_degraded_disconnect_gap_candle_persistence_cold_reopen` | Degraded candle survives cold restart with `dataQuality = DEGRADED_DISCONNECT_GAP`, `isComplete = True`, `volume = None` | **PASS** |

### Full Regression Test Suite Execution
Command:
```powershell
backend\.venv\Scripts\python.exe -m pytest `
  backend/tests/test_exness_closure_integrity.py `
  backend/tests/test_exness_stale_watchdog_reconnect.py `
  backend/tests/test_exness_quote_accuracy.py `
  backend/tests/test_exness_bounded_queues.py `
  backend/tests/test_phase4_1_exness.py `
  backend/tests/test_market_data_byte_budget.py `
  backend/tests/test_coindcx_per_instrument_queues.py `
  backend/tests/test_coindcx_overflow_data_quality.py `
  backend/tests/test_coindcx_overflow_data_quality_closure.py `
  backend/tests/test_coindcx_persistence_durability.py -v
```
**Outcome:** **128 passed, 0 failed, 2 warnings in 2.59s**.

---

## 5. Artifacts and Files Modified

1. **`backend/app/market_data/exness/live.py`**:
   - Volume literals set to `None`.
   - Disconnect incident lifecycle (`record_disconnect`, `record_reconnect`, multi-cycle boundary isolation).
   - Heartbeat and session status tracking (`record_heartbeat`, `set_instrument_session_status`).
   - Timeframe-aware candle gap classification (`is_candle_in_disconnect_gap`).
2. **`backend/app/db/__init__.py`**:
   - `get_candles()` decodes all 7 canonical data-quality states.
   - `get_candles()` strictly emits `volume = None`, `volumeAvailable = False`, `volumeUnit = EXNESS_VOLUME_UNAVAILABLE_UNIT` for Forex.
3. **`backend/app/market_data/__init__.py`**:
   - Disconnect incident persistence to `application_metadata` via `_on_exness_state_change()`.
   - Encodes canonical quality into `CandleInput.source` in `_on_exness_candle()`.
   - Replays and preserves all prior accepted integrations (`byte_budget`, `CoinDCXOverflowEvent`, `_pending_degraded_candles`, `_pending_stream_incidents`).
4. **`backend/tests/test_exness_closure_integrity.py`**:
   - 8 comprehensive targeted unit & regression tests validating the closure requirements.
5. **`backend/tests/test_exness_quote_accuracy.py` & `backend/tests/test_exness_bounded_queues.py`**:
   - Updated volume assertion from deprecated `0.0` to canonical `None`.

---

## 6. Conclusion

All acceptance uncertainties from ISTS-2.4.4 are completely verified and closed.
Forex volume semantics strictly reflect OTC unavailable data with `None` / `null` values. Quiet markets and transport failures are cleanly decoupled with distinct watchdog telemetry. Disconnect incidents across multiple cycles maintain isolated timestamps, and degraded candle quality survives full persistence cycles and cold database reopens.

Stabilization progress remains strictly locked at **11.00%** and baseline at **46.00%**.
