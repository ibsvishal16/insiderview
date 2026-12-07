# INSIDERVIEW DESKTOP — PHASE 2, WAVE 3: PERFORMANCE & SCALABILITY BASELINE

**Milestone:** Phase 2 — Wave 3 (Objective H — Stage 1 Read-Only Baseline)  
**Packaged Binary Measured:** `E:\Insiderview-Desktop\release\win-unpacked\Insiderview Desktop.exe`  
**Isolated Test Profile:** Read-only `sqlite3.backup()` clone of `%APPDATA%\InsiderviewDesktop\data\market.sqlite3` (`1,573.65 MiB`)  
**Measurement Scripts & Output:** `wave3_objh_bench.py` (`wave3_objh_baseline.json`) + `task-78484`  
**Overall Project Baseline:** **46% — FROZEN**

---

## 1. Live Stream, CPU, RAM, IPC Rate & Frame Baseline (Wave 3 Objective H)

The packaged EXE ran live public Binance Spot WebSocket streams (`AAVEUSD`, `BTCUSD`, `SOLUSD`) alongside workspace multi-chart views (`1x`, `2h`, `4x`).

| Scenario | Mean FPS / p95 / p99 Frame (Drops `>25ms` / `>50ms`) | Tree CPU% / Backend CPU% | Total Tree WS MB / Backend MB / JS Heap MB | Active View TFs & Binance Subs | IPC Events (`msgs/sec`) & Delivery p95 / p99 Latency | WS Broadcast Drops / Coalesced / Critical Drops / Replay Ring |
|---|---|---|---|---|---|---|
| **`1x` Candlestick (`AAVEUSD 1m`)** | `65.29 FPS` / `16.9 ms` / `25.2 ms` (`3` / `0`) | `0.81%` / `0.32%` | `1,103.80 MB` / `288.51 MB` / `19.78 MB` | `AAVEUSD:[1m]` (`1` Binance sub) | `18` (`4.46/s`: 11 OB, 3 heat, 2 candle, 1 fp, 1 trade) · `22 ms` / `22 ms` | `0` / `0` / `0` / `11` |
| **`1x` Footprint + Heatmap (`AAVEUSD 1m`)** | `107.28 FPS` / `16.6 ms` / `16.8 ms` (`0` / `0`) | `0.65%` / `0.33%` | `1,051.19 MB` / `287.73 MB` / `24.61 MB` | `AAVEUSD:[1m]` (`1` Binance sub) | `24` (`6.13/s`: 21 OB, 3 heat) · `21 ms` / `22 ms` | `0` / `0` / `0` / `20` |
| **`2h` Dual Chart (`AAVEUSD 1m`, `BTCUSD 15m`)** | `115.06 FPS` / `8.6 ms` / `16.7 ms` (`0` / `0`) | `1.87%` / `0.64%` | `1,088.59 MB` / `290.34 MB` / `19.90 MB` | `AAVEUSD:[1m]`, `BTCUSD:[15m]` (`2` Binance subs) | `89` (`22.52/s`: 57 OB, 12 candle, 9 fp, 9 trade, 2 heat) · `26 ms` / `35 ms` | `0` / `0` / `0` / `48` |
| **`4x` Multi-Instrument (`AAVEUSD`, `BTCUSD`, `SOLUSD`, `CADCHF`)** | `100.59 FPS` / `16.7 ms` / `33.3 ms` (`2` / `1`) | `6.75%` / `3.83%` | `1,078.60 MB` / `292.67 MB` / `30.23 MB` | `AAVEUSD:[1m]`, `BTCUSD:[15m]`, `SOLUSD:[4h]`, `CADCHF:[30m]` (`3` Binance subs) | `470` (`119.07/s`: 132 candle, 125 fp, 125 trade, 79 OB, 6 heat, 3 quote) · `52 ms` / `56 ms` | `1` / `1` / `0` / **`512` (FULL)** |
| **`4x` Active Burst (`BTCUSD [15m, 1h]` + `AAVEUSD`, `SOLUSD`, `CADCHF`)** | **`18.89 FPS`** / **`116.7 ms` / `116.7 ms`** (**`18` / `14` drops**) | `8.31%` / `4.31%` | `1,162.96 MB` / `337.94 MB` / `33.51 MB` | `BTCUSD:[15m, 1h]` + `AAVEUSD`, `SOLUSD`, `CADCHF` (`3` Binance subs) | **`2,724` (`682.42/s`:** 1,057 candle, 1,051 fp, 540 trade, 68 OB, 6 heat, 2 quote) · **`409 ms` / `442 ms`** | `1` / `1` / `0` / **`512` (FULL)** |
| **Backfill / TF Switch Burst During Live `4x`** | `67.17 FPS` / `25.1 ms` / `41.5 ms` (`8` / `0`) *(1,024.6 ms burst)* | **`11.46%` / `4.55%`** | `1,157.46 MB` / **`359.98 MB`** / **`40.52 MB`** | `BTCUSD:[15m, 1h]` + 3 peer symbols (`3` Binance subs) | **`0` IPC live events** during post-burst 4.59 s window *(stream pause/burst starvation)* | `1` / `1` / `0` / **`512` (FULL)** |
| **Offline / Reconnect Simulation (`1x`, CDP `emulateNetworkConditions`)** | `120.06 FPS` / `8.5 ms` / `8.5 ms` (`0` / `0`) | — | — (`25.02 MB` heap) | `1x` restored, `hasRecovery: false` | Note: Electron `localWs` loopback is unaffected by Chromium renderer offline emulation (`wsClients: 1`); upstream disconnect recovery duration **`NOT VERIFIED`** in packaged runtime | — |

---

## 2. Key Architectural Findings Proven Directly by Runtime Telemetry

1. **Multi-Consumer IPC Storm & Critical Replay Saturation (`HIGH`):** Under heavy `BTCUSD` live flow across active views (`682.42 IPC msgs/sec`: `1,057` candle + `1,051` footprint + `540` trade events over `3.99 s`), classifying `live_trade_update` & `live_footprint_update` as `CRITICAL` filled `_replay_buffer` to capacity (`512`), stretched event delivery latency from **`22 ms` (`1x`) -> `409 ms` p95 / `442 ms` p99 (`4x`)**, and collapsed chart pan frame rate to **`18.89 FPS`** (`116.7 ms` p95/p99 frame time, `14/31` frames `> 50 ms`).
2. **`trade_stats.processed_count == 0` Across Every Scenario:** Despite receiving **`540+`** live trades and **`1,190+`** live candle updates during the benchmark, `LiveTradeProcessor.stats.processed_count` remained **`0`** across all scenarios — live confirmation that `LiveTradeProcessor.process_raw_trade()` is completely uncalled.
3. **Coalescing vs Dropped Counter Conflation Confirmed:** `wsBroadcast` reported `droppedMessagesTotal: 1, coalescedMessagesTotal: 1, criticalDroppedMessagesTotal: 0` simultaneously, confirming `ws/__init__.py:519-522` inflates drop counts whenever replaceable keys coalesce cleanly.
4. **Adapter Queue Telemetry Gaps:** `streamStatus["binanceSpot"]["health"]` returned `activeSubscriptions: null`, `queueSize: null`, `dropped: null` in JSON (camelCase vs snake_case key lookup mismatch or fields absent from `get_health_telemetry()`), and `activeViewTimeframes` retained both `"15m"` and `"1h"` cleanly when switching without explicit unsubscribe (`unsubscribeStream` never called).
5. **Zero Recovery Screen Crashes:** `hasRecovery: false` held across all benchmark scenarios, confirming Wave 1 & Wave 2 UI crash protections remain intact.

---

## 3. Explicit `NOT VERIFIED` Benchmark Boundaries

1. **Exact Historical Request Count via Electron IPC:** Backend REST traffic traverses Electron's main process (`BackendSupervisor`) rather than Chromium `Network` events, so per-scenario HTTP `/api/candles` counts during `4x` switches were not logged by CDP (`NOT VERIFIED` directly in `wave3_objh_bench.py`; code audit confirmed duplicate un-deduped calls from `SecondaryChartSlot`).
2. **True Upstream Disconnect & Recovery Duration in Packaged EXE:** CDP `Network.emulateNetworkConditions` throttles Chromium renderer networking, not Electron `Node` or Python backend upstream exchange WebSockets (`NOT VERIFIED` end-to-end against live exchanges without a fault-injection proxy or live disconnect).
3. **4 Concurrent Consumers Viewing Identical `BTCUSD` Slot Feed:** The cloned `4x` workspace profile resolved to `4` distinct symbols (`AAVEUSD`, `BTCUSD`, `SOLUSD`, `CADCHF`) rather than `4` cells of `BTCUSD` (`NOT VERIFIED` at runtime; code audit proved `begin_historical_transition` overwrites live state when 2+ slots share `(inst_id, tf)` and Binance drops `@kline_15m` when 2 slots share `inst_id` with diff TFs).
4. **Authenticated Live FYERS NSE F&O & Exness Live Streams Under Multi-Chart Load:** Live broker sockets were not connected inside the isolated temporary profile (`NOT VERIFIED`).
