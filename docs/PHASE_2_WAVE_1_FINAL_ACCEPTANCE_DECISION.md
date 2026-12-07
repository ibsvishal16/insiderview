# Phase 2 — Wave 1: Final Acceptance Decision

## Final Acceptance Decision

# **NOT ACCEPTED**

*(Wave 1 engineering repairs and CoinDCX/Delta/Binance Futures scope removals are substantial and all offline unit/integration suites pass, but independent source audit identified two open `HIGH` defects directly violating Mandatory Audit Criteria #1 and #2, plus three `MEDIUM` defects/gaps that block final Wave 1 sign-off.)*

---

## Blocking Reasons Requiring Remediation Before Acceptance

1. **[HIGH — DEFECT] WebSocket Queue Overflow Evicts Critical Events Silently (`backend/app/ws/__init__.py`, `backend/app/scanner/alert_engine.py`, `electron/backend-supervisor.ts`):**
   - Bounded 256-slot FIFO queue uses unconditional `q.get_nowait()`, allowing `live_quote_update` / `live_candle_update` bursts to evict `"ALERT_TRIGGERED"` (prematurely marked `DELIVERED`), `"stream_incident"`, `"stream_overflow_incident"`, `"candles_reconciled"`, and `"live_trade_update"`.
   - Clients receive no server drop/gap notification and perform zero `seq` gap checking; coalescable candle/quote frames are not coalesced.
2. **[HIGH — DEFECT] Incomplete Shared-Connection SQLite Lock Coverage (`backend/app/db/__init__.py`):**
   - While writes and 7 read methods acquire `self._db_lock`, 14+ shared-connection async read methods (`get_footprint_candles`, `get_footprint_availability`, `query_heatmap_snapshots`, `query_large_order_events`, `query_candle_trade_counts`, `get_setting`, user/scanner/alert reads) still execute `self.connection.execute(...)` without `self._db_lock` on the shared `aiosqlite` connection.
3. **[MEDIUM — DEFECT] Binance `1D` Inner Footprint `limit=30` Silent `max_bars=35_000` Truncation (`backend/app/market_data/__init__.py:4189, 4341`):**
   - `30` days requires `43,200` `1m` candles (`44` chunks), but `fetch_binance_klines_range` caps at `max_bars=35_000` (`~24.3` days), silently truncating the oldest `~5.7` days on cold requests.
4. **[MEDIUM — PARTIAL] Exness `_overflow_consumer_loop` Cleanup in Tests & Shutdown Timeout Margin (`backend/tests/test_phase4_1_exness.py:247-271`, `backend/app/market_data/exness/live.py:1601, 2001`):**
   - Reproduced `PytestUnraisableExceptionWarning` (`RuntimeError: Event loop is closed`) caused by an unawaited `_overflow_task` left running when `test_exness_discovery_historical_candles_and_live_quote_isolation` omits `await provider.stop()`. Normal `TestClient` / `server.py` lifespan calls `stop()` cleanly, though tight join timeouts (`0.35s` / `1.2s`) warrant hardening.
5. **[MEDIUM — PARTIAL] Capability Matrix & Deribit Futures Scope Representation (`backend/app/api/__init__.py:251-268`, `backend/app/scanner/models.py:349-368`):**
   - `/api/v1/providers/status` `capabilityMatrix` exposes only `SPOT` and `FOREX`, omitting NSE Futures/Options and Deribit Options/Futures metadata. Deribit Futures has no backend market-data/catalog/streaming implementation (`Deribit` is Options-only in backend runtime).
6. **[LOW — Cleanup] Residual Stale References:**
   - `src/components/help/UserManualModal.tsx:389` (`"Binance Spot/Futures"`), `src/services/trading/ExchangeSpecEngine.ts:17,369` (`'BINANCE_FUTURES'`), `backend/app/market_data/__init__.py:4328` (`product_type in ("SPOT", "FUTURES")`).

---

## Required Remediation Checklist to Upgrade to ACCEPTED

1. Protect critical WS event types (`ALERT_TRIGGERED`, incidents, reconciliation, `live_trade_update`) via priority/non-evictable delivery or separate lane, coalesce `live_candle_update`/`live_quote_update` by key on overflow, emit explicit queue-drop gap notification to evicted clients, and add `seq` continuity/resync handling on the client.
2. Serialize **all** shared-connection async SQLite reads/writes on `self._db_lock` (or introduce a dedicated read-only WAL connection pool so historical queries cannot block live ingestion writes AND cannot interleave shared-connection cursors).
3. Align `get_inner_footprint_data()` `max_bars` budget cleanly (`>= 43_200` if `1D` `limit=30` is supported, or bound `limit` to `24` days) and test cold `limit=30` directly; audit Exness `needed_bars=35_000` likewise.
4. Add missing `await provider.stop()` teardown in `test_phase4_1_exness.py` and harden `_overflow_consumer_loop` against loop-closed cancellation warnings.
5. Clarify/align `/api/v1/providers/status` `capabilityMatrix` across active locked venues (NSE F&O, Exness Forex, Binance Spot, Deribit Options/Futures) and document or implement Deribit Futures scope explicitly.

*Wave 2 has NOT been started.*

---

## MASTER PROJECT PROGRESS TRACKER

| Dimension | Status | Current Assessment |
| :--- | :--- | :--- |
| **Overall Project Completion Baseline** | **46%** *(Unchanged)* | Retained at **46%** baseline per audit rule (offline suites pass, but open HIGH WS/SQLite defects, Binance 30-day truncation, missing Deribit Futures feed, and unverified live-feed / Wave 2 / Wave 3 scope forbid inflating overall completion). |
| **Implementation (Wave 1)** | **PARTIAL** | CoinDCX, Delta Exchange, and Binance Futures removals + 8 backend test repairs implemented; WS critical-event protection, 14+ unlocked SQLite reads, and cold `30D` `max_bars` alignment remain incomplete. |
| **Testing (Wave 1)** | **PASS *(Offline)*** | `npm run typecheck` (`0`), `vitest` (`101/101` files, `883/883`), `pytest` (`783/783`, `3` warnings), targeted WS/SQLite/Exness/Scope (`53/53`, `3` warnings). Live feeds & 30-day cold backfill `NOT VERIFIED`. |
| **Engineering Audit (Wave 1)** | **COMPLETE — DEFECTS FOUND** | All 7 mandatory items independently audited against source code, AST, git diff, and fresh test re-runs; findings recorded in `PHASE_2_WAVE_1_INDEPENDENT_ACCEPTANCE_AUDIT.md`. |
| **Final Acceptance (Wave 1)** | **NOT ACCEPTED** | Blocked on open HIGH/MEDIUM audit findings listed above; Wave 2 must remain paused until remediated or explicitly waived by project owner. |
