# INSIDERVIEW — WAVE 1 IMPLEMENTATION REPORT (`TASK SCOPE-001: COMPLETE COINDCX REMOVAL`)

**Date:** 2026-11-30  
**Scope Executed:** `TASK SCOPE-001 — COMPLETE COINDCX REMOVAL` (Wave 1 scope gate prior to Wave 2)  
**Wave 2 Status:** **NOT STARTED** (Binance Spot-only restriction, freshness telemetry upgrades, and timeframe switch optimization remain deferred to Wave 2 approval).

---

## 1. Executive Summary
CoinDCX has been permanently removed from active runtime execution across the Python FastAPI backend (`backend/app/`), Electron main/IPC layer (`electron/`), React/Vite frontend (`src/`), and benchmark/diagnostic scripts (`scripts/`). Reusable generic exchange infrastructure was extracted into [types.py](file:///e:/Insiderview-Desktop/backend/app/market_data/types.py) and preserved intact for **Binance (Spot/Futures)**, **Deribit Options**, **Delta Exchange India Options**, **NSE (FYERS)**, and **Exness Forex**.

Legacy SQLite historical records (`instruments`, `candles`, `footprint_*`, `heatmap_*`, `data_gaps`, `workspace_*`) are preserved non-destructively while deactivating any legacy `COINDCX` catalog entries (`is_active = 0`) and rejecting any new CoinDCX subscription, historical request, scanner config, or option-chain activation attempt.

---

## 2. Architecture & Component Changes

### A. Shared Infrastructure Extracted & Obsolete CoinDCX Modules Removed
- **Created:** [types.py](file:///e:/Insiderview-Desktop/backend/app/market_data/types.py) (`StreamConnectionState`, `ProductTypeLiteral`, `AdapterConnectionStatus`, `CandleCoverageMetadata`, `NormalizedInstrument`, `DiscoveryStatusSummary`, `resolve_volume_unit_label`, `normalize_timestamp_ms`, `is_recoverable_status`, `parse_retry_after`) so Binance, Exness, FYERS, and Deribit adapters no longer import from CoinDCX modules.
- **Deleted Backend Runtime Modules:**
  - `backend/app/market_data/coindcx_ws.py`
  - `backend/app/market_data/coindcx_candles.py`
  - `backend/app/market_data/coindcx_discovery.py`
- **Cleaned Backend Runtime Consumers:** Updated [market_data/__init__.py](file:///e:/Insiderview-Desktop/backend/app/market_data/__init__.py), [footprint_engine.py](file:///e:/Insiderview-Desktop/backend/app/market_data/footprint_engine.py), [trade_processor.py](file:///e:/Insiderview-Desktop/backend/app/market_data/trade_processor.py), [byte_budget.py](file:///e:/Insiderview-Desktop/backend/app/market_data/byte_budget.py), [heatmap_store.py](file:///e:/Insiderview-Desktop/backend/app/market_data/heatmap_store.py), [subscription_scheduler.py](file:///e:/Insiderview-Desktop/backend/app/market_data/subscription_scheduler.py), [orderbook_engine.py](file:///e:/Insiderview-Desktop/backend/app/market_data/orderbook_engine.py), [options/mapper.py](file:///e:/Insiderview-Desktop/backend/app/market_data/options/mapper.py), [big_executed_order.py](file:///e:/Insiderview-Desktop/backend/app/scanner/big_executed_order.py), [api/__init__.py](file:///e:/Insiderview-Desktop/backend/app/api/__init__.py), and [db/__init__.py](file:///e:/Insiderview-Desktop/backend/app/db/__init__.py) to stop instantiating/subscribing CoinDCX streams and explicitly reject `COINDCX` inputs.

### B. Electron & Frontend Active Runtime Removal
- **Electron ([ipc-handlers.ts](file:///e:/Insiderview-Desktop/electron/ipc-handlers.ts), [main.ts](file:///e:/Insiderview-Desktop/electron/main.ts)):** Replaced default CoinDCX allowlist/selectors with `['BINANCE', 'EXNESS_API', 'FYERS']` and `BINANCE:SPOT:BTCUSDT` / `BINANCE:FUTURES:BTCUSDT` (`exchange-pill-binance`), removing `trades-futures` selector coupling.
- **Instrument Discovery & Market Metadata ([instrument-discovery.ts](file:///e:/Insiderview-Desktop/src/utils/instrument-discovery.ts), [market.ts](file:///e:/Insiderview-Desktop/src/types/market.ts), [scanner.ts](file:///e:/Insiderview-Desktop/src/types/scanner.ts), [marketHours.ts](file:///e:/Insiderview-Desktop/src/utils/marketHours.ts)):** Removed `COINDCX_CATEGORY_TABS`, `COINDCX_ALLOWED_SYMBOLS`, `isAllowedCoinDcxSymbol`, and `COINDCX` UI exchange pill options; active feeds are `ALL`, `FYERS`, `BINANCE`, `EXNESS_API`.
- **Options Chain ([OptionChainModal.tsx](file:///e:/Insiderview-Desktop/src/components/options/OptionChainModal.tsx), [backend-client.ts](file:///e:/Insiderview-Desktop/src/services/backend-client.ts)):** Switched UI provider pill from `'CoinDCX'` / `'COINDCX'` to `'Delta Exchange'` (`opt-provider-delta` -> `'DELTA'`), leaving **Deribit**, **Delta Exchange**, and **NSE** active.
- **Workspace & Defensive Legacy Cleanup ([useAppStore.ts](file:///e:/Insiderview-Desktop/src/store/useAppStore.ts), [live-price.ts](file:///e:/Insiderview-Desktop/src/utils/live-price.ts)):** Migrated default instruments to `BINANCE:SPOT:BTCUSDT` / `ETHUSDT` / `SOLUSDT` and added non-destructive legacy `COINDCX:` sanitization filters in `loadInitialChartTabs()`, `sanitizeUserWorkspacePreferences()`, and `deriveExchangeFromInstrumentId()`.
- **UI & Scripts Cleanup:** Updated [CandlestickChartWorkspace.tsx](file:///e:/Insiderview-Desktop/src/components/chart/CandlestickChartWorkspace.tsx), [ChartSettingsModal.tsx](file:///e:/Insiderview-Desktop/src/components/chart/ChartSettingsModal.tsx), [HeatmapCanvasOverlay.tsx](file:///e:/Insiderview-Desktop/src/components/chart/HeatmapCanvasOverlay.tsx), [VolumeBubblesOverlay.tsx](file:///e:/Insiderview-Desktop/src/components/chart/VolumeBubblesOverlay.tsx), [UserManualModal.tsx](file:///e:/Insiderview-Desktop/src/components/help/UserManualModal.tsx), [OrderBookPanel.tsx](file:///e:/Insiderview-Desktop/src/components/layout/OrderBookPanel.tsx), [PaperTradingPanel.tsx](file:///e:/Insiderview-Desktop/src/components/layout/PaperTradingPanel.tsx), [StatusBar.tsx](file:///e:/Insiderview-Desktop/src/components/layout/StatusBar.tsx), [TimeSalesPanel.tsx](file:///e:/Insiderview-Desktop/src/components/layout/TimeSalesPanel.tsx), [OptionWallScannerPanel.tsx](file:///e:/Insiderview-Desktop/src/components/scanner/OptionWallScannerPanel.tsx), [ScannerConfigModal.tsx](file:///e:/Insiderview-Desktop/src/components/scanner/ScannerConfigModal.tsx), [ScannerLibraryPanel.tsx](file:///e:/Insiderview-Desktop/src/components/scanner/ScannerLibraryPanel.tsx), [ScannerLiveEventFeed.tsx](file:///e:/Insiderview-Desktop/src/components/scanner/ScannerLiveEventFeed.tsx), [SmartStrikePicker.tsx](file:///e:/Insiderview-Desktop/src/components/scanner/SmartStrikePicker.tsx), [ExchangeSpecEngine.ts](file:///e:/Insiderview-Desktop/src/services/trading/ExchangeSpecEngine.ts), [OptionPricingEngine.ts](file:///e:/Insiderview-Desktop/src/services/trading/OptionPricingEngine.ts), and benchmark/diagnostic scripts under `scripts/`.

---

## 3. Legacy Database Preservation
In compliance with `TASK SCOPE-001` item 6:
- No user SQLite databases or historical candle/footprint/heatmap/gap tables are deleted or truncated.
- [db/__init__.py](file:///e:/Insiderview-Desktop/backend/app/db/__init__.py) (`L631-633`) runs an idempotent, non-destructive `UPDATE instruments SET is_active = 0 WHERE UPPER(data_provider) IN ('SAMCO', 'COINDCX') OR UPPER(id) LIKE 'SAMCO:%' OR UPPER(id) LIKE 'COINDCX:%'` to preserve foreign-key integrity for existing historical rows while excluding CoinDCX from active instrument queries (`L2080, L2089, L2264`).
- Legacy schema migration preservation (`v2 -> v6`) continues to be verified in [test_phase1_backend.py](file:///e:/Insiderview-Desktop/backend/tests/test_phase1_backend.py) and [test_phase4_auth.py](file:///e:/Insiderview-Desktop/backend/tests/test_phase4_auth.py).

---

## 4. Repository-Wide Retained Reference Inventory
After all active runtime edits, repository-wide searches (`git grep` + full untracked source file scan) confirm **zero** active CoinDCX adapters, endpoints, UI selectors, or Engine.IO/Socket.IO connection handlers remain. Every retained reference falls strictly into one of four categories:

1. **Intentional Rejection, Deactivation & Sanitization Guards:**
   - [backend/app/db/__init__.py](file:///e:/Insiderview-Desktop/backend/app/db/__init__.py#L631-L633) (`is_active = 0`, query filters `L2080, L2089, L2264`)
   - [backend/app/market_data/__init__.py](file:///e:/Insiderview-Desktop/backend/app/market_data/__init__.py#L1700-L1709) and [L2634-L2643](file:///e:/Insiderview-Desktop/backend/app/market_data/__init__.py#L2634-L2643) (reject historical & live CoinDCX activation)
   - [backend/app/market_data/options/mapper.py](file:///e:/Insiderview-Desktop/backend/app/market_data/options/mapper.py#L222-L232) (reject `COINDCX` options mapping)
   - [backend/app/market_data/trade_processor.py](file:///e:/Insiderview-Desktop/backend/app/market_data/trade_processor.py#L8) and [L106-L159](file:///e:/Insiderview-Desktop/backend/app/market_data/trade_processor.py#L106-L159) (reject `COINDCX:` / `provider == "COINDCX"` trades; keeps generic `"new-trade"` payload key parser)
   - [backend/app/api/__init__.py](file:///e:/Insiderview-Desktop/backend/app/api/__init__.py#L1011) (comment noting quote-only / removed CoinDCX)
   - [backend/app/market_data/types.py](file:///e:/Insiderview-Desktop/backend/app/market_data/types.py#L1-L5) (extraction provenance docstring)
   - [src/store/useAppStore.ts](file:///e:/Insiderview-Desktop/src/store/useAppStore.ts#L256) and [L1570](file:///e:/Insiderview-Desktop/src/store/useAppStore.ts#L1570), [L1658](file:///e:/Insiderview-Desktop/src/store/useAppStore.ts#L1658), [L2369](file:///e:/Insiderview-Desktop/src/store/useAppStore.ts#L2369) (migrate/strip legacy persisted `COINDCX:` state)
   - [src/utils/live-price.ts](file:///e:/Insiderview-Desktop/src/utils/live-price.ts#L17) (defensive prefix regex stripping legacy `COINDCX:` tokens if encountered)

2. **Non-Activation & Legacy DB Migration Tests:**
   - [test_scope_001_coindcx_removal.py](file:///e:/Insiderview-Desktop/backend/tests/test_scope_001_coindcx_removal.py)
   - [CoinDcxRemoval.test.tsx](file:///e:/Insiderview-Desktop/src/test/CoinDcxRemoval.test.tsx)
   - [test_options_chain.py](file:///e:/Insiderview-Desktop/backend/tests/test_options_chain.py#L86-L129) (verifies `COINDCX` rejection)
   - [test_phase1_backend.py](file:///e:/Insiderview-Desktop/backend/tests/test_phase1_backend.py#L68) (verifies 25 non-CoinDCX seeds & `L359-415` legacy v2 SQLite migration preservation)
   - [test_phase4_auth.py](file:///e:/Insiderview-Desktop/backend/tests/test_phase4_auth.py#L333-L368) (legacy v2 SQLite migration preservation)
   - [test_phase4_1_exness.py](file:///e:/Insiderview-Desktop/backend/tests/test_phase4_1_exness.py#L274), [test_phase6_2_scanner_runtime.py](file:///e:/Insiderview-Desktop/backend/tests/test_phase6_2_scanner_runtime.py#L826-L833), [test_phase6_3_liquidity_wall_detection.py](file:///e:/Insiderview-Desktop/backend/tests/test_phase6_3_liquidity_wall_detection.py#L423-L427), [test_phase6_5_scanner_workspace_integration.py](file:///e:/Insiderview-Desktop/backend/tests/test_phase6_5_scanner_workspace_integration.py#L339-L349) (explicit `COINDCX` rejection / absence assertions)
   - [test_phase3_2_overlap_audit.py](file:///e:/Insiderview-Desktop/backend/tests/test_phase3_2_overlap_audit.py#L59) / [L358](file:///e:/Insiderview-Desktop/backend/tests/test_phase3_2_overlap_audit.py#L358) & [test_b05_production_orderbook_engine.py](file:///e:/Insiderview-Desktop/backend/tests/test_b05_production_orderbook_engine.py#L55) & [test_phase5_6_footprint.py](file:///e:/Insiderview-Desktop/backend/tests/test_phase5_6_footprint.py#L227) (legacy string label / Socket.IO payload-shape docstring only, executed against Binance/generic engine paths)

3. **Historical Phase-1 Audit & Benchmark Evidence Archives (Read-Only):**
   - Root historical audit markdown files (`*REPORT.md`, `PROJECT_STATUS.md`, etc.), `docs/PHASE_1_*.md`, `docs/b05_*`, `BENCH-003A_B05_INDEPENDENT_AUDIT_BUNDLE/`, `BENCH_003I_*`, and `scratch/` diagnostic files created during earlier turns.
