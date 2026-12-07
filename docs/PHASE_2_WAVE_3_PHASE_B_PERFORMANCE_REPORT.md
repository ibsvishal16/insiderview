# INSIDERVIEW DESKTOP — PHASE 2 / WAVE 3 / PHASE B
## Performance & Deduplication Report

**Workspace:** `E:\Insiderview-Desktop`  
**Measurement Date:** `2026-12-01`

---

## 1. Before vs After Architectural Subscription Comparison

| Metric / Behaviour | Before Phase B (Pre-Implementation Audit) | After Phase B (Measured) |
|---|---|---|
| **Upstream subscriptions for `N=10` consumers sharing same `(symbol, TF)`** | No lease manager on chart views; `exclusive_view=True` tore down sibling views or sent redundant `subscribe` calls | **`1`** upstream subscribe (`0 -> 1`), **`9`** reused (`ref_count` increments cleanly) |
| **Upstream subscribe calls over `25` x `10`-consumer cycles (`250` acquires)** | Up to `250` redundant upstream requests | **`25`** upstream subscribes (`225` duplicates prevented; **`90.0%`** reduction) |
| **Multi-timeframe same-symbol coexistence (Binance Spot `1m` + `5m`)** | `btcusdt@kline_1m` actively unsubscribed & overwritten when `5m` subscribed | Concurrent `kline_streams` (`btcusdt@kline_1m`, `btcusdt@kline_5m`) on **1** shared WS transport |
| **Peer consumer live bar continuity** | `begin_historical_transition()` cleared forming candles unconditionally | Existing active `bar_was_active` series preserved without clearing forming OHLCV |

---

## 2. Measured Micro-Benchmark Telemetry (Python 3.12)

Captured via direct asynchronous harness on `StreamLeaseManager` and `BinanceWebSocketAdapter`:

| Benchmark Scenario | Measured Result |
|---|---|
| `StreamLeaseManager` average `acquire()` latency (`250` calls) | **`0.0474 ms`** |
| `StreamLeaseManager` average `release()` latency (`250` calls) | **`0.0057 ms`** |
| `25` x `10` acquire + `release_all` total elapsed (`500` ops) | **`17.37 ms`** |
| Concurrent WS disconnect cleanup (`50` clients x `3` leases = `150` leases via `asyncio.gather`) | **`2.879 ms`** |
| `BinanceWebSocketAdapter` multi-TF batch (`23` symbols x `3` TFs = `115` streams: depth + trade + 3x kline) | **`6.538 ms`** |
| `tracemalloc` peak allocation delta across benchmark | **`368.05 KiB`** (`0` active lease records retained after release) |

---

## 3. Packaged Desktop EXE Live Latency Metrics (`GET /api/v1/stream/leases`)

Measured inside `release\win-unpacked\Insiderview Desktop.exe` (PyInstaller sidecar) over live Binance Spot WebSocket + multi-chart UI transitions:

| Live Operation Phase | Active Lease Keys | Acquire Calls | Release Calls | Duplicates Prevented | Avg Acquire Latency | Avg Release Latency |
|---|---|---|---|---|---|---|
| Single chart `1x` startup (`BTCUSD 1h`) | `2` (`TRANSPORT` + `BARS:1h`) | `2` | `0` | `0` | `0.2886 ms` | `0 ms` |
| `2h` Multi-chart (`BTCUSD 1h` + `15m`) | `3` | `6` | `2` | `1` | `257.24 ms` *(incl. upstream WS subscribe wait)* | `95.28 ms` *(incl. upstream unsub)* |
| `4x -> 1x` collapse (`4x` teardown) | `2` | `13` | `9` | `3` | `192.61 ms` | `84.01 ms` |
| `OrderBookPanel` OFF toggle | `2` (`refCount 2 -> 1`) | `13` | `10` | `3` | `192.61 ms` | `75.61 ms` |
| Symbol switch (`BTCUSD -> ETHUSD`) | `2` | `15` | `12` | `3` | `192.10 ms` | `77.89 ms` |

Note: Packaged EXE average acquire/release latencies include real network WebSocket frame dispatch and DNS-over-HTTPS resolution (`stream.binance.com`), whereas in-memory `StreamLeaseManager` synchronization overhead alone is sub-millisecond (`< 0.05 ms`).
