# Phase 2 — Wave 1: Scope Verification Report (`SCOPE-001`, `SCOPE-002`, `SCOPE-003`)

## Final Locked Exchange Scope
1. **NSE (`FYERS`):** F&O-eligible underlying Spot (`STOCK`, `INDEX`), eligible `FUTURES`, and eligible `OPTIONS` — **Active & Preserved**.
2. **Exness (`EXNESS_API`):** Forex instruments (`FOREX`, ~30 pairs) — **Active & Preserved**.
3. **Binance (`BINANCE`):** **SPOT ONLY** (`SPOT`) — **Active & Preserved**. `BINANCE:FUTURES` permanently disabled (`TASK SCOPE-002`).
4. **Deribit (`DERIBIT`):** High-liquidity Futures and Options — **Active & Preserved**.
5. **CoinDCX (`COINDCX`):** Permanently removed (`TASK SCOPE-001`) — **Verified Inactive**.
6. **Delta Exchange (`DELTA`, `DELTA_INDIA`):** Permanently removed (`TASK SCOPE-003`) — **Verified Inactive**.

---

## 1. TASK SCOPE-001 — CoinDCX Removal Verification

### Search Queries Executed
- `git grep -n -i -E "coindcx" backend/app/ src/ electron/`

### Classification of Retained References in Production Source
Every remaining reference in `backend/app/`, `src/`, and `electron/` is strictly defensive (rejection, non-destructive DB deactivation, or workspace sanitization):
- `backend/app/db/__init__.py:631-637`: Deactivates legacy `COINDCX` catalog rows (`is_active = 0`) during initialization without deleting legacy candles/footprint/heatmap/gap rows.
- `backend/app/db/__init__.py:2087, 2099, 2266, 2278`: Excludes `COINDCX` from `get_instrument_by_id_or_symbol` and `list_instruments`.
- `backend/app/market_data/__init__.py:1750, 2689, 4176`: Explicitly rejects `COINDCX` historical, live stream subscribe, and inner footprint requests.
- `backend/app/market_data/options/mapper.py:223`: Rejects `COINDCX` underlyings (`is_supported=False`).
- `backend/app/market_data/trade_processor.py:111, 159`: Rejects raw trades with `COINDCX:` prefix or inferred provider.
- `src/store/useAppStore.ts:257, 1571, 1659, 2372` and `src/utils/instrument-discovery.ts:296, 299`: Sanitizes stored user watchlists/tabs and filters legacy IDs out of discovery search.

Zero active CoinDCX adapters, Engine.IO/Socket.IO endpoints, credentials, UI pills, or startup tasks exist.

---

## 2. TASK SCOPE-002 — Binance Spot-Only Enforcement Verification

### Enforcement Summary
- **Backend WebSocket (`backend/app/market_data/binance/ws.py`):**
  - `resolve_binance_ws_endpoint("FUTURES", ...)` raises `ValueError`.
  - `BinanceWebSocketAdapter(product_type="FUTURES")` raises `ValueError`.
  - `subscribe("BINANCE:FUTURES:...")` raises `ValueError`.
- **Backend REST (`backend/app/market_data/binance/client.py`):**
  - `_ensure_binance_rest_allowed(product_type)` raises `ValueError` for `"FUTURES"` across `fetch_binance_orderbook_snapshot`, `fetch_binance_klines`, `fetch_binance_klines_range`, `fetch_binance_recent_trades`, and `fetch_binance_agg_trades`.
- **Backend Catalog (`backend/app/market_data/binance/catalog.py`):**
  - `resolve_binance_raw_symbol(..., product_type="FUTURES")` and `get_binance_records("FUTURES")` raise `ValueError`.
- **Backend Coordinator (`backend/app/market_data/__init__.py`) & API (`backend/app/api/__init__.py`):**
  - Removed `self.binance_futures_ws` and `self.binance_futures_depth_ws` instantiations, shutdown hooks, and `"binanceFutures"` key from `get_stream_status()`.
  - Removed `"FUTURES"` from `/api/v1/providers/status` `capabilityMatrix` (leaving `"SPOT"` and `"FOREX"`).
  - Rejected `BINANCE:FUTURES` in `get_or_backfill_candles`, `subscribe_live_series`, `_on_live_trade`, `_on_binance_feed_interruption`, `_recover_binance_trade_gap`, `get_footprint_data`, `get_inner_footprint_data`, `get_orderbook_data`, and `/api/v1/heatmap` (`available: False`).
- **Backend Scanner (`backend/app/scanner/models.py`):**
  - Removed `("BINANCE", "FUTURES")` from `PROVIDER_CAPABILITY_REGISTRY` and rejected `ScannerConfig(provider="BINANCE", product_type="FUTURES")`.
- **SQLite Non-Destructive Deactivation (`backend/app/db/__init__.py`):**
  - Marks `BINANCE:FUTURES:%` rows `is_active = 0` at initialization, seeds Spot-only fallback rows (`3` Binance Spot + `20` Exness Forex = `23` default active rows), and excludes `(BINANCE, FUTURES)` from `get_instrument_by_id_or_symbol` and `list_instruments` while preserving existing `candles` / `heatmap_snapshots` / `footprint_candles` rows on disk.
- **Frontend & Electron (`src/` + `electron/main.ts`):**
  - `BINANCE_CATEGORY_TABS` restricted to `['ALL', 'SPOT']`; `filterDiscoveryInstruments` filters out `BINANCE:FUTURES`; `ScannerWorkspace.tsx` and `ScannerConfigModal.tsx` expose Binance `SPOT` only; `useAppStore.ts` migrates/strips legacy `BINANCE:FUTURES:` workspace entries.

### Classification of Retained `BINANCE:FUTURES` References in Production Code
- **Rejection/Deactivation/Sanitization Guards:** `backend/app/db/__init__.py` (`631, 640`), `backend/app/market_data/__init__.py` (`1752, 2689`), `backend/app/market_data/binance/ws.py` (`889`), `src/store/useAppStore.ts` (`257, 1571, 1661, 2372`), `src/utils/instrument-discovery.ts` (`302`).
- **Dormant Constants/Comments Only (Unreachable via `_ensure_binance_rest_allowed` / WS constructor guard):** `backend/app/market_data/binance/client.py` (`28, 308, 426, 609, 711`), `backend/app/market_data/binance/ws.py` (`5, 45-51`), `backend/app/market_data/heatmap_store.py` (`5`), `src/chart-engine/footprint.ts` (`8`).
- **FYERS NSE Futures & Deribit Futures Preserved:** All `FUTURES` handling in `fyers/`, `deribit`, and generic `ExchangeSpecEngine` remains intact.

---

## 3. TASK SCOPE-003 — Delta Exchange Removal Verification

### Search Queries Executed
- `git --% grep -n -E "DELTA_INDIA|DeltaOptions|delta\.py|'DELTA'|\"DELTA\"|Delta Exchange" -- backend/app/ src/ electron/`

### Actions & Classification of Retained References
- Deleted `backend/app/market_data/options/adapters/delta.py`.
- Removed `DeltaOptionsAdapter` and `DELTA`/`DELTA_INDIA` from `options/adapters/__init__.py`, `options/engine.py`, `options/mapper.py` (now explicitly unsupported), `src/components/options/OptionChainModal.tsx`, `src/services/backend-client.ts`, `src/services/trading/OptionPricingEngine.ts`, `src/services/trading/ExchangeSpecEngine.ts` (comment cleanup; `ExchangeType` does not include Delta), `src/store/useAppStore.ts`, `src/utils/marketHours.ts`, and `src/components/chart/CandlestickChartWorkspace.tsx`.
- Retained `DELTA` **mathematical/Greek/orderflow terminology only**: `DeltaBarsOverlay`, `DeltaProfileQuickToolbar`, Option Greek `Delta (Δ)`, and Python Studio `FALLBACK_DELTA_TEMPLATE` (candle delta indicator).
- Retained **defensive rejection & DB deactivation guards**: `backend/app/db/__init__.py` (`635, 639, 2087, 2099, 2266, 2278`), `backend/app/market_data/__init__.py` (`1750, 2689, 4176`), `options/mapper.py` (`223`), `useAppStore.ts` (`1571, 1660, 2372, 4778`), `instrument-discovery.ts` (`297-301`).

### Runtime Verification Output
Verified in a live FastAPI `create_app()` lifespan boot with clean temp SQLite DB:
- Route count: `81`
- Initial seeded instrument count: `23` (`[('BINANCE', 'SPOT'), ('EXNESS_API', 'FOREX')]`)
- `hasattr(market_service, "binance_futures_ws")`: `False`
- `streamStatus` keys: `['activeViewTimeframes', 'binanceSpot', 'exness', 'feedHealth', 'fyers', 'tradeStats', 'wsBroadcast']`
- Explicit REST rejections verified in `backend/tests/test_scope_002_and_003_removal.py`.
