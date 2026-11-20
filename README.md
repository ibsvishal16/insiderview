# Insiderview Desktop — Architecture & Specification

Professional Windows desktop charting, order-flow, and liquidity analysis platform inspired by TradingView's user interface and standalone local client-server desktop architecture.

---

## 1. Permanent Architecture Specification

### A. Direct Market Data Providers
- **Cryptocurrency**: **CoinDCX Spot and Futures** direct API & WebSocket integration with **dynamic instrument discovery** of all available active instruments (replacing static-only crypto catalogs in live phases).
- **Forex**: **Exness Official API** direct integration for **20 Forex instruments** (`EURUSD`, `GBPUSD`, `USDJPY`, `USDCHF`, `AUDUSD`, `USDCAD`, `NZDUSD`, `EURGBP`, `EURJPY`, `GBPJPY`, `EURCHF`, `EURAUD`, `EURCAD`, `GBPAUD`, `GBPCAD`, `AUDJPY`, `CADJPY`, `NZDJPY`, `XAUUSD`, `XAGUSD`).
- **Direct Provider Architecture**: Direct provider connections are used as the primary data sources (without requiring MetaTrader 5 as the primary data source).

### B. Two-Tier Performance & Caching Architecture
1. **Tier 1 — Bounded In-Memory Cache**:
   - Ring buffers and LRU-bounded structures in both the Python Backend Market Data Manager and Frontend Market Data Manager for active instruments.
   - Strict upper bounds on memory per symbol/timeframe subscription with deterministic cache invalidation and recovery.
   - High-frequency updates bypass React state re-renders (`requestAnimationFrame` imperative canvas updates).
2. **Tier 2 — SQLite WAL Persistence (`%APPDATA%\InsiderviewDesktop\data\market.sqlite3`)**:
   - Canonical OHLCV candles (90-day rolling retention by default), 60-day Footprint clusters, liquidity level snapshots, and data-gap audit logs.
   - Asynchronous batched write-behind transactions (`journal_mode=WAL`, `synchronous=NORMAL`) to prevent disk I/O contention.

### C. Footprint Storage & 60-Day Retention
- **Granular Storage**: Locally persists **60 rolling days** of Footprint data per instrument in SQLite.
- **Cluster Schema**: Preserves price-level **Bid Volume**, **Ask Volume**, and **Delta** (`Ask Volume - Bid Volume`), along with exact exchange UTC millisecond timestamps and data provenance (`LIVE_STREAM`, `HISTORICAL_TRADE_BACKFILL`).
- **Automatic Retention**: Scheduled pruning removes Footprint records older than 60 days and OHLCV candles older than 90 days. Candle retention can be configured from 1 to 3,650 days with `INSIDERVIEW_CANDLE_RETENTION_DAYS` before launching the application.
- **Restart Backfill & Gap Marking**: On startup, recovers locally persisted Footprint bars, queries missing periods from provider historical trade endpoints where available, reconstructs missing Footprint intervals, and explicitly marks unrecoverable intervals in `data_gaps`.

### D. Liquidity Scanner & Chart Wall Overlays — Not Implemented
- The application currently has no liquidity-walls API, resting-wall scanner, lifecycle tracker, or liquidity-wall chart overlay.
- The Order Book panel's live depth and imbalance meter are available, but they do not provide historical wall detection or add/remove/replenishment tracking.
- Large-order bubbles and options open-interest levels are separate features; they must not be presented as resting-liquidity walls.

### E. Heatmap Display Strategy
- The backend can persist bounded order-book heatmap snapshots, but no heatmap API or chart visualization is currently exposed.
- Historical heatmap display and a live liquidity scanner remain unimplemented product work.

### F. Deterministic Restart Recovery Sequence
On every application startup:
1. Load local Tier-1/Tier-2 cache and persisted 60-day Footprint data from SQLite.
2. Reconnect to CoinDCX (Spot & Futures) and Exness APIs.
3. Query available missing historical trades/candles since the last persisted timestamp.
4. Reconstruct missing Footprint intervals from historical trades where supported.
5. Record any unavailable/unrecoverable historical intervals in `data_gaps`.
6. Resume live stream processing seamlessly with strict sequence/timestamp deduplication.

---

## 2. Security Boundary & Authentication Flow

1. When Electron starts, the Main Process allocates an available ephemeral loopback port on `127.0.0.1` and generates a 32-byte cryptographically random `SESSION_TOKEN`.
2. Electron spawns the Python 3.12 backend passing `INSIDERVIEW_SESSION_TOKEN` via child process environment variables and `--port` / `--parent-pid` arguments.
3. The permanent `SESSION_TOKEN` is held strictly inside the Electron Main Process memory and is **never** exposed to the Chromium Renderer (`window`) or `localStorage`.
4. The React Frontend communicates exclusively through narrowly scoped `window.insiderview.*` methods exposed via `contextBridge` (`preload.ts`), which invoke validated `ipcMain.handle` channels in the Main Process.

---

## 3. Development Commands

- **Persistent Live Development Preview (Vite HMR + Supervised Electron + Live Backend)**: `npm.cmd run dev`
- **Backend Tests**: `backend\.venv\Scripts\pytest.exe backend/tests -v`
- **Frontend Tests**: `npm.cmd run test:frontend`
- **Typecheck**: `npm.cmd run typecheck`
- **Production Build**: `npm.cmd run build`

---

## 4. Live Development Preview Workflow

### Start Command
```powershell
npm.cmd run dev
```
This starts and supervises:
1. Initial `tsc -p tsconfig.node.json` compile (`dist-electron/`) + persistent `tsc --watch` for `electron/**/*.ts`
2. Vite dev server on `http://127.0.0.1:5173` with React Fast Refresh & CSS HMR
3. The persistent Electron desktop window (`INSIDERVIEW_DEV=1`) supervising its own Python 3.12 FastAPI sidecar + live CoinDCX Spot & Futures WebSocket connections

### Stop Command
- Press `Ctrl+C` in the terminal running `npm.cmd run dev` **or** close the Electron desktop window (`X`). Both trigger clean shutdown (`before-quit` -> `supervisor.stop()` -> terminates Python FastAPI sidecar, `tsc --watch`, and Vite with zero orphan processes).

### When Changes Update Automatically vs Require Restart
| Modified Files | Behavior in `npm.cmd run dev` | Sidecar / WS Impact |
| :--- | :--- | :--- |
| `src/**/*.tsx`, `src/**/*.ts`, `src/**/*.css`, `index.html` | **Instant Vite HMR / Fast Refresh** inside the open Electron window (no window restart) | Preserved uninterrupted (same Electron & Python PIDs) |
| `electron/**/*.ts` (`main.ts`, `preload.ts`, `ipc-handlers.ts`, `backend-supervisor.ts`, `security.ts`) | **Automatic `tsc --watch` rebuild + clean Electron restart** (~1–2s), keeping Vite running | Old Python sidecar terminates cleanly; new Electron spawns fresh sidecar |
| `backend/**/*.py`, `.venv` packages | **Manual Dev Session Restart Required** (`Ctrl+C` then `npm.cmd run dev`, or close & re-run) | Reloads FastAPI routes, SQLite logic, and WebSocket adapters |
| `vite.config.ts`, `package.json`, `tsconfig.node.json` | **Manual Dev Session Restart Required** (`Ctrl+C` then `npm.cmd run dev`) | Reloads dev server & TypeScript compiler configuration |
