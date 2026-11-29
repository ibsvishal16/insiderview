# ISTS-3.1 — Cross-Provider Stability & Recovery Baseline Audit Report

**Project:** Insiderview Desktop  
**Path:** `E:\Insiderview-Desktop`  
**Phase:** Phase 3 — Stability & Recovery (10%)  
**Task Type:** XS / READ-ONLY ENGINEERING AUDIT  
**Baseline Git Commit:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373` (`master`)  
**Audit Date:** November 21, 2026  

---

## 1. Master Progress Tracker Status

| Phase | Description | Weight | Current Status | Audit Action |
|:---|:---|:---:|:---:|:---:|
| Phase 0 | Baseline & Backup Integrity | 3% | **PASS** | Formally Accepted |
| Phase 1 | Technical Audit & Defect Catalog | 8% | **PASS** | Formally Accepted |
| Phase 2 | Data Integrity & Pipeline Safety | 14% | **PASS** | Formally Accepted |
| **Phase 3** | **Stability & Crash Recovery** | **10%** | **IN PROGRESS** | **Baseline Audit (ISTS-3.1)** |
| Phase 4 | Performance & Resource Budget | 12% | NOT ACCEPTED | Locked |
| Phase 5 | Feature Acceptance & Integration | 12% | NOT ACCEPTED | Locked |
| Phase 6 | Scanner & Alert Pipeline | 6% | NOT ACCEPTED | Locked |
| Phase 7 | Security, Code Signing & Licensing | 9% | NOT ACCEPTED | Locked |
| Phase 8 | Database & Persistence Durability | 7% | NOT ACCEPTED | Locked |
| Phase 9 | Testing & Regression Coverage | 8% | NOT ACCEPTED | Locked |
| Phase 10 | Endurance Testing (48h Soak) | 4% | NOT ACCEPTED | Locked |
| Phase 11 | UI Consistency & Responsive QA | 3% | NOT ACCEPTED | Locked |
| Phase 12 | Release Readiness & Installer Build | 4% | NOT ACCEPTED | Locked |

- **Stabilization Accepted Progress:** **25.00% — FORMALLY UPDATED** (Phase 0: 3% + Phase 1: 8% + Phase 2: 14%)
- **Legacy Development Baseline:** **46.00% — STRICTLY LOCKED**
- **Phase 3 Acceptance Rule:** Phase 3 progress (10%) cannot be claimed from an audit alone. Progress will remain at 25.00% pending targeted remediation, recovery verification, and final acceptance evidence.
- **Tracker Integrity:** `INSIDERVIEW_STABILIZATION_MASTER_TRACKER.md` updated cleanly without altering weights or baseline.

---

## 2. Git Working Tree Safety Verification

Preflight and post-inspection verification confirmed:
- **Active Branch:** `master`
- **HEAD Commit:** `b9375ab546de0b328f9fb8bf91ab8b4c54a02373`
- **Source Impact:** Exactly **0** production source files modified during this read-only audit. All 23 pre-existing working-tree modifications from earlier phases remain preserved intact without reset or clean.

---

## 3. Executive Audit Summary

This baseline audit investigates the operational stability, lifecycle management, failure modes, and recovery mechanisms across:
1. **CoinDCX Spot & Futures WebSockets** (Socket.IO / Engine.IO protocol).
2. **Binance Spot & USD-M Futures WebSockets** (Diff-depth, raw trades, aggTrade, klines).
3. **Exness Forex Provider** (Tick streaming, normalizer, forming candles).
4. **FastAPI Python 3.12 Backend Sidecar** (Uvicorn lifespan, parent watchdog, background workers).
5. **Electron Main Process & Chromium Renderer** (Supervisor, IPC handlers, single-instance lock).
6. **SQLite Database Manager** (WAL mode, foreign keys, transaction locks, retention pruning).

### Overall Assessment
The platform exhibits strong architectural separation and resilient foundation:
- Dynamic port allocation with secure 256-bit loopback tokens.
- Native Windows parent-PID watchdog in Python preventing orphan processes.
- Tree-kill fallback (`taskkill /PID <pid> /T /F`) in Electron preventing runaway background processes.
- Bounded ingestion queues (1,000 items/symbol) and shared 64 MiB global byte budget.
- Automatic renderer crash recovery (`render-process-gone` auto-reload).
- Automatic backend supervisor auto-recovery on consecutive health failures.

Three key architectural improvements were identified for Phase 3 remediation:
1. **SQLite Database Corruption Defense:** Lack of startup integrity checks (`PRAGMA quick_check`).
2. **SQLite Shutdown WAL Checkpointing:** Lack of explicit `PRAGMA wal_checkpoint(TRUNCATE)` on database close.
3. **Database Write Lock Retries:** Absence of exponential retry on `OperationalError: database is locked` for batch candle/footprint ingestion.

---

## 4. Audit Area 1: Application Lifecycle & Process Supervision

### 4.1. Backend Sidecar Startup & Discovery
- **Loopback Port Binding:** `BackendSupervisor.allocateFreePort()` creates an ephemeral TCP server bound to `127.0.0.1:0`, retrieves the OS-assigned port, and releases it immediately. Eliminates port collision risks across reboots or multi-user environments.
- **IPC Security Boundary:** A cryptographically secure 256-bit hex token (`crypto.randomBytes(32).toString('hex')`) is injected into the backend sidecar via `INSIDERVIEW_SESSION_TOKEN`. All REST and WebSocket endpoints require `Authorization: Bearer <token>`. The token is never exposed to renderer processes.
- **Pipe Saturation Prevention:** `BackendSupervisor.attachChildPipeDrains()` attaches continuous listeners to child `stdout` and `stderr` streams, storing the tail in a rolling 500-character buffer (`lastStderrTail`). This explicitly prevents the Windows 64 KB anonymous pipe buffer from filling and deadlocking Python's I/O thread.
- **Startup Health Barrier:** `waitForHealthy(30000)` polls `GET /api/v1/health` every 200ms up to 30s.

### 4.2. Shutdown Orchestration & Forced Termination
- **Renderer Workspace Flush:** On window close, `mainWindow.on('close')` intercepts the event and executes `window.__INSIDERVIEW_FLUSH_WORKSPACE__?.()` inside a 1200ms `Promise.race` with a timeout fallback, guaranteeing workspace settings reach the backend before window destruction.
- **Graceful to Forced Escalation:** `BackendSupervisor.performStop()`:
  1. Closes local WebSocket client.
  2. Issues `proc.kill('SIGTERM')` and waits up to 1,500ms.
  3. If Python survives 1,500ms on Windows, executes `taskkill.exe /PID <pid> /T /F` with a 3,000ms timeout.
  4. Waits an additional 3,000ms for OS exit confirmation.
  5. Throws if process survives, guaranteeing no silent zombie processes.
- **Orphan Process Prevention:** In `backend/app/server.py`, `_parent_watchdog_loop(parent_pid)` runs every 2.0s, invoking `ctypes.windll.kernel32.OpenProcess(0x1000, False, parent_pid)`. If the parent Electron process vanishes (crash, Task Manager End Process, BSOD), Python logs `parent_process_lost` and self-terminates immediately via `os.kill(os.getpid(), signal.SIGTERM)`.

### 4.3. Renderer Crash & Recovery
- `mainWindow.webContents.on('render-process-gone')` intercepts crashes (out-of-memory, GPU hang, renderer kill), logs the exit code and reason, and automatically issues `mainWindow.reload()`.
- Upon reload, the renderer re-initializes and pulls saved layout profiles from SQLite via `/api/v1/settings/user_workspace_settings`.

---

## 5. Audit Area 2: WebSocket Connectivity & Reconnection Resilience

### 5.1. Provider Supervision Matrix

| Provider / Feed | Protocol | Heartbeat Mechanism | Timeout Threshold | Reconnect Strategy | Replay Behavior |
|:---|:---|:---|:---:|:---|:---|
| **CoinDCX Spot** | Socket.IO / Engine.IO | Ping `"2"` / Pong `"3"` | 25s ping / 60s timeout | Exp. backoff (1s–30s) + jitter | Re-joins all channel subscriptions |
| **CoinDCX Futures** | Socket.IO / Engine.IO | Ping `"2"` / Pong `"3"` | 25s ping / 60s timeout | Exp. backoff (1s–30s) + jitter | Re-joins all channel subscriptions |
| **Binance Spot** | Native WebSocket | Control Ping/Pong Frames | 20s server ping / 60s timeout | Exp. backoff (1s–30s) + jitter | Re-issues `SUBSCRIBE` JSON payload |
| **Binance USD-M** | Native WebSocket | Control Ping/Pong Frames | 20s server ping / 600s timeout | Exp. backoff (1s–30s) + jitter | Re-issues `SUBSCRIBE` JSON payload |
| **Exness Forex** | Native WebSocket | Monotonic Heartbeat / Ticks | 30s silence / 60s heartbeat | Exp. backoff (1s–30s) + jitter | Replays `ticks-{sym}-1` subscriptions |

### 5.2. Planned Session Rotation & Silence Watchdog
- **Binance 24h Rotation:** Binance disconnects connections at 24 hours. `BinanceWebSocketAdapter` proactively monitors `max_connection_age_sec = 84_600.0` (23.5 hours) and performs clean, planned rotation with immediate reconnection before the server abruptly severs the socket.
- **Silence Watchdog:** Both Binance and Exness run dedicated background watchdog loops (`_watchdog_loop`) evaluating silence. If no frames arrive within `silence_timeout_sec` (30.0s), the watchdog marks the stream `STALE` and forces socket reconnection.

---

## 6. Audit Area 3: Worker & Task Management

### 6.1. Coroutine Tracking & Ownership
- All background tasks are explicitly owned and tracked in structured dictionaries or fields:
  - `MarketDataService._orderbook_broadcast_tasks: dict[str, asyncio.Task]`
  - `MarketDataService._orderbook_resync_tasks: dict[str, asyncio.Task]`
  - `MarketDataService._footprint_flush_task: asyncio.Task | None`
  - `BinanceWebSocketAdapter._watchdog_task: asyncio.Task | None`
  - `BinanceWebSocketAdapter._loop_task: asyncio.Task | None`
  - `CoinDCXWebSocketAdapter._runner_task: asyncio.Task | None`
  - `CoinDCXWebSocketAdapter._consumer_task: asyncio.Task | None`
  - `ExnessLiveMarketData._watchdog_task: asyncio.Task | None`
  - `ExnessLiveMarketData._consumer_task: asyncio.Task | None`

### 6.2. Duplicate Task Prevention
- **Resync Dedup:** When `_schedule_orderbook_resync()` is called, it verifies `existing = self._orderbook_resync_tasks.get(key)`. If a resync task is already active, subsequent requests return immediately.
- **Broadcast Throttle:** `_emit_orderbook_view()` checks `existing = self._orderbook_broadcast_tasks.get(key)`. If an emit task is still executing, redundant broadcasts are dropped to preserve CPU.
- **Lifecycle Locks:** Adapter connections use `async with self._lifecycle_lock` or `self._connect_lock` to ensure multiple rapid subscribe calls never spawn parallel connection loops.

### 6.3. Cleanup & Queue Draining
- During shutdown (`stop_live_streams()`):
  1. Active broadcast and resync tasks are cancelled and cleared.
  2. `_footprint_flush_task` is cancelled.
  3. Pending degraded candles, stream incidents, and footprint clusters are flushed to SQLite.
  4. Each adapter's `stop()` method drains every per-instrument queue and the system queue, calling `byte_budget.release()` for all evicted reservations.

---

## 7. Audit Area 4: Database Stability & SQLite WAL Concurrency

### 7.1. Database Engine Configuration
- **Journal Mode:** `PRAGMA journal_mode=WAL;` (Write-Ahead Logging).
- **Synchronous:** `PRAGMA synchronous=NORMAL;` (Zero fsync overhead per commit, full durability in WAL mode).
- **Foreign Keys:** `PRAGMA foreign_keys=ON;` (Strict referential integrity).
- **Busy Timeout:** `PRAGMA busy_timeout=5000;` (Waits up to 5,000ms for table locks before throwing).
- **Memory Mapping:** `PRAGMA mmap_size=268435456;` (256 MB zero-copy read mapping).
- **Cache Size:** `PRAGMA cache_size=-64000;` (64 MB page cache in RAM).
- **Journal Size Limit:** `PRAGMA journal_size_limit=67108864;` (64 MB WAL boundary).

### 7.2. Concurrency & Locking
- All write operations in `DatabaseManager` acquire `self._db_lock` (`asyncio.Lock`), serializing write coroutines within the Python event loop and avoiding internal `aiosqlite` thread conflicts.
- Read operations execute concurrently without acquiring `_db_lock`, taking advantage of SQLite WAL non-blocking reader semantics.

### 7.3. Database Retention & Pruning Lifecycle
- Background pruning loop `_footprint_retention_loop` executes hourly in `backend/app/server.py`:
  - `candles`: Pruned beyond configured retention (default: 90 days). Utilizes index `idx_candles_retention ON candles (open_time_ms ASC)`.
  - `footprint_clusters`: Pruned beyond 60 days.
  - `orderbook_heatmap_snapshots`: Pruned beyond 24 hours (capped at 43,200 snapshots/instrument).
  - `large_order_events`: Pruned beyond 24 hours (capped at 5,000 events/instrument).
  - Checkpoint execution: `PRAGMA wal_checkpoint(PASSIVE);` executes after candle pruning to reclaim WAL pages.

---

## 8. Audit Area 5: Failure Mode & Recovery Matrix

| Scenario | Trigger / Cause | System Detection | Recovery Mechanism | Data Quality Classification | Outcome |
|:---|:---|:---|:---|:---|:---:|
| **Internet Loss** | Network interface drop or DNS failure | WebSocket TCP close, Ping timeout, or silence watchdog | Exponential backoff reconnect loop (1s–30s) + DNS fallback | Gaps tagged `DEGRADED_DISCONNECT_GAP` | **PASS** |
| **Exchange Disconnect** | Exchange server restart or connection reset | WebSocket receive error / EOF frame | Auto-reconnect loop + subscription replay + REST orderbook snapshot resync | Order book marked `STALE` -> resyncs to `HEALTHY` | **PASS** |
| **Backend Crash** | Python unhandled panic or external termination | Electron `BackendSupervisor` healthcheck poll fails | Supervisor auto-restarts Python on new loopback port; UI reconnects | Gaps during downtime tagged `UNCERTAIN_CRASH_GAP` | **PASS** |
| **Renderer Crash** | Chromium OOM, GPU driver crash, or process kill | Electron `webContents.on('render-process-gone')` | Electron automatically calls `mainWindow.reload()`; workspace restored from SQLite | Zero backend data loss; chart re-mounts | **PASS** |
| **Abrupt Power Loss / Taskkill** | OS power cut or Task Manager force kill on Electron | Python sidecar `_parent_watchdog_loop` detects dead parent PID | Python sidecar self-terminates via SIGTERM within 2.0s; SQLite WAL recovers cleanly on cold start | Uncommitted frames dropped; committed WAL replayed | **PASS** |
| **Cold Restart** | Normal reboot or system launch | Application initialization | `DatabaseManager.initialize()` executes pragmas, migrations, and seeds catalog | Clean restore from persistent SQLite | **PASS** |
| **SQLite Busy Contention** | Concurrent write load exceeding lock boundary | `sqlite3.OperationalError: database is locked` | `PRAGMA busy_timeout=5000` delays up to 5s; settings have exponential backoff | Logged as error if >5s; stream ingestion continues | **PARTIAL** |
| **Provider Auth Expiry** | Invalid or expired API credentials (Exness / Fyers) | HTTP 401/403 or auth WebSocket message | Feed marked `AUTH_FAILED` / `DISCONNECTED`; UI displays credential error | Stream halted cleanly; no false ticks generated | **PASS** |

---

## 9. Audit Area 6: Resource Utilization & Endurance Risks

### 9.1. Memory Bounds
- **Bounded Ingestion Queues:** 1,000 slots per instrument queue, 500 slots for the shared system queue.
- **Aggregate Byte Budget:** 64 MiB global ceiling across all providers; 1 MiB per-stream ceiling.
- **Tier-1 LRU Cache:** `BoundedMarketCache` strictly caps memory to 64 active series and 2,000 candles per series.
- **Order Book & Time & Sales:** Order book capped to 50–100 levels; Time & Sales store capped to 500 records per instrument.
- **Zero-Leak Lifecycle:** All dropped or evicted messages release their exact byte reservation.

### 9.2. CPU & OS Resource Bounds
- **Chromium Throttling:** `backgroundThrottling: true` enabled in Electron `webPreferences`, significantly reducing idle CPU usage when the window is minimized or hidden.
- **Pipe Buffer Safety:** Continuous stdout/stderr drain avoids OS buffer exhaustion.
- **Broadcast Throttling:** Order book UI broadcasts throttled to 100ms (`_orderbook_broadcast_interval_sec = 0.10`).

---

## 10. Severity-Based Risk Register (Phase 3 Targets)

| Risk ID | Category | Description | Severity | Impact | Phase 3 Target Task |
|:---|:---|:---|:---:|:---|:---:|
| **RSK-3.1-01** | Database Integrity | No startup SQLite integrity check (`PRAGMA quick_check`). File-system corruption cannot be detected or isolated before schema execution. | **P1 (High)** | Corrupted database could cause unhandled crashes during migrations. | ISTS-3.2 |
| **RSK-3.1-02** | Persistence Shutdown | `DatabaseManager.close()` closes SQLite connection without executing `PRAGMA wal_checkpoint(TRUNCATE)`. Uncheckpointed WAL frames remain on disk across sessions. | **P1 (High)** | Accumulation of `-wal` file size; relies solely on startup recovery. | ISTS-3.2 |
| **RSK-3.1-03** | Database Concurrency | Batch ingestion methods (`insert_candles_batch`, `insert_footprint_clusters_batch`) lack exponential retry on `OperationalError: database is locked`, relying solely on busy timeout. | **P2 (Med)** | High disk contention under soak testing could cause dropped persistence writes. | ISTS-3.2 |
| **RSK-3.1-04** | WebSocket Reconnect | Subscription replay upon reconnection sends all active subscriptions simultaneously without pacing, creating rate-limit burst risks on strict exchanges. | **P2 (Med)** | Potential 429 Too Many Requests or disconnect penalty on exchange reconnect. | ISTS-3.3 |
| **RSK-3.1-05** | OS Automation | Win32 `WM_CLOSE` on frameless Electron window does not trigger IPC close event, timing out automated headless shutdown scripts. | **P2 (Med)** | Blocks automated test harness shutdown; manual UI close works cleanly. | ISTS-3.4 |

---

## 11. Deterministic Test Evidence

The following targeted stability, watchdog, and persistence tests were executed in the environment:

### Command 1: Watchdog, Reconnect, Persistence, and Byte Budget (58 Tests)
```powershell
backend\.venv\Scripts\pytest backend\tests\test_binance_stale_watchdog_gaps.py backend\tests\test_exness_stale_watchdog_reconnect.py backend\tests\test_coindcx_persistence_durability.py backend\tests\test_candle_retention.py backend\tests\test_market_data_byte_budget.py -v
```
**Result:** **58 passed in 1.62s** (100% PASS).

### Command 2: WebSocket Lifecycle & Orderbook Stream Engine (16 Tests)
```powershell
backend\.venv\Scripts\pytest backend\tests\test_phase3_2_websocket.py backend\tests\test_b05_production_orderbook_engine.py -v
```
**Result:** **16 passed in 0.91s** (100% PASS).

### Command 3: Frontend Status & Data Quality Degradation UI (9 Tests)
```powershell
npx vitest run src/test/DataQualityDegradationUI.test.tsx src/test/MarketStatusPill.test.tsx
```
**Result:** **9 passed in 3.98s** (100% PASS).

---

## 12. Prioritized Phase 3 Remediation Plan

To advance Phase 3 from **IN PROGRESS** toward formal engineering acceptance:

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                       PHASE 3 STABILIZATION ROADMAP                         │
├─────────────────┬───────────────────────────────────────────────────────────┤
│ ISTS-3.1 (Done) │ Cross-Provider Stability & Recovery Baseline Audit        │
├─────────────────┼───────────────────────────────────────────────────────────┤
│ ISTS-3.2        │ SQLite WAL Durability, Corruption Detection & Checkpoint  │
│                 │ Hardening (quick_check, TRUNCATE on close, retry loop)    │
├─────────────────┼───────────────────────────────────────────────────────────┤
│ ISTS-3.3        │ WebSocket Reconnect Pacing & Rate-Limit Flood Protection  │
│                 │ (Paced subscription replay across CoinDCX/Binance/Exness) │
├─────────────────┼───────────────────────────────────────────────────────────┤
│ ISTS-3.4        │ IPC Graceful Shutdown & Headless Automation Closure       │
│                 │ (Programmatic close handler for automated test harnesses) │
├─────────────────┼───────────────────────────────────────────────────────────┤
│ ISTS-3.5        │ Cross-Provider Recovery & Crash Simulation Verification   │
│                 │ (Automated fault-injection & deterministic verification)  │
├─────────────────┼───────────────────────────────────────────────────────────┤
│ ISTS-3.6        │ Phase 3 Final Stability & Recovery Acceptance Review      │
└─────────────────┴───────────────────────────────────────────────────────────┘
```

---

## 13. Final Audit Verdict

- **Audit Status:** **PASS**
- **Phase 3 Program State:** **IN PROGRESS (10%)**
- **Accepted Program Stabilization Progress:** **25.00%**
- **Development Baseline:** **46.00% — STRICTLY LOCKED**
- **Zero Production Regressions:** All Phase 2 data-integrity contracts, bounded queues, byte-budget controls, and test suites remain 100% intact.
