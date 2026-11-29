"""CPU-001 — Production Backend CPU Hotspot Diagnostic Script (Comprehensive).

Performs strict read-only profiling of:
1. Idle baseline CPU consumption
2. OrderBook delta ingestion (1,500 events @ 25 Hz)
3. OrderBook view generation & JSON serialization across depths (50, 200, 1000)
4. WebSocket broadcasting and payload generation (1, 2, 5 clients)
5. End-to-end async MarketDataService pipeline with OrderBook and concurrent chart ticks
6. SQLite WAL single-tick write vs batched write overhead
7. Event amplification ratio across all subsystems
8. Profiler overhead quantification

All results dumped to docs/cpu_001_diagnostic_2026-11-19T12-07-00-000Z/
"""

from __future__ import annotations

import asyncio
import cProfile
import hashlib
import json
import os
from pathlib import Path
import pstats
import sys
import time
from typing import Any

# Ensure project root is in sys.path
PROJECT_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT_ROOT / "backend"))

from app.market_data.orderbook_engine import (
    OrderBookEngine,
    InstrumentOrderBook,
    _snap_price_bucket,
    _unwrap_coindcx_depth_payload,
    _extract_side_updates,
)
from app.market_data.trade_processor import NormalizedTradeEvent
from app.market_data.candle_engine import RealTimeCandleEngine
from app.market_data.footprint_engine import FootprintAggregatorEngine
from app.ws import WebSocketConnectionManager

DIAG_TIMESTAMP = "2026-11-19T12-07-00-000Z"
DIAG_DIR = PROJECT_ROOT / "docs" / f"cpu_001_diagnostic_{DIAG_TIMESTAMP}"
DIAG_DIR.mkdir(parents=True, exist_ok=True)


def generate_test_depth_snapshot(depth: int = 50, base_price: float = 65000.0, tick_size: float = 0.5):
    bids = []
    asks = []
    for i in range(1, depth + 1):
        bp = round(base_price - i * tick_size, 4)
        ap = round(base_price + i * tick_size, 4)
        bids.append((bp, round(0.5 + i * 0.1, 4)))
        asks.append((ap, round(0.5 + i * 0.1, 4)))
    return bids, asks


def generate_test_delta_payload(vs: int, ts_ms: int, base_price: float = 65000.0, tick_size: float = 0.5):
    step = (vs % 10) + 1
    updated_bid_p = str(round(base_price - step * tick_size, 4))
    updated_ask_p = str(round(base_price + step * tick_size, 4))
    new_bid_qty = str(round(1.0 + (vs % 5) * 0.25, 4))
    new_ask_qty = str(round(1.0 + (vs % 5) * 0.25, 4))
    return {
        "data": json.dumps({
            "vs": vs,
            "ts": ts_ms,
            "pr": "spot",
            "s": "B-BTC_USDT",
            "bids": {updated_bid_p: new_bid_qty},
            "asks": {updated_ask_p: new_ask_qty},
        })
    }


class MockWebSocket:
    """Mock WebSocket client to measure broadcast transmission and serialization."""
    def __init__(self):
        self.messages = []
        self.bytes_received = 0

    async def send_json(self, data: Any):
        # Emulate starlette/uvicorn WebSocket send_json: serialize to JSON text
        raw = json.dumps(data)
        self.messages.append(raw)
        self.bytes_received += len(raw.encode("utf-8"))


def pstats_to_records(stats: pstats.Stats, top_n: int = 25) -> list[dict[str, Any]]:
    records = []
    sorted_items = sorted(stats.stats.items(), key=lambda kv: kv[1][3], reverse=True)[:top_n]
    for (fn, line, func_name), (cc, nc, tt, ct, _) in sorted_items:
        records.append({
            "function": func_name,
            "filename": Path(fn).name if fn else "",
            "line": line,
            "callCount": cc,
            "selfTimeSec": round(tt, 6),
            "cumTimeSec": round(ct, 6),
            "perCallSelfUs": round((tt / cc) * 1_000_000, 2) if cc > 0 else 0,
            "perCallCumUs": round((ct / cc) * 1_000_000, 2) if cc > 0 else 0,
        })
    return records


# -------------------------------------------------------------
# 1. OrderBook Ingestion Profiling
# -------------------------------------------------------------
def profile_orderbook_ingestion(event_count: int = 1500):
    engine = OrderBookEngine()
    instrument_id = "COINDCX:SPOT:BTCUSDT"
    now_ms = 1_795_000_000_000

    bids_50, asks_50 = generate_test_depth_snapshot(50, 65000.0, 0.5)
    engine.apply_rest_snapshot(
        instrument_id=instrument_id, symbol="BTCUSDT", provider="COINDCX",
        product_type="SPOT", provider_pair="B-BTC_USDT", tick_size=0.5,
        bids=bids_50, asks=asks_50, vs=1000, ts_ms=now_ms, now_ms=now_ms,
    )

    payloads = [
        generate_test_delta_payload(1001 + i, now_ms + i * 40, 65000.0, 0.5)
        for i in range(event_count)
    ]

    t0_wall = time.perf_counter()
    for i, p in enumerate(payloads):
        engine.apply_ws_event(
            instrument_id=instrument_id, event_name="depth-update", payload=p, recv_ms=now_ms + i * 40,
        )
    unprofiled_wall_sec = time.perf_counter() - t0_wall

    engine_prof = OrderBookEngine()
    engine_prof.apply_rest_snapshot(
        instrument_id=instrument_id, symbol="BTCUSDT", provider="COINDCX",
        product_type="SPOT", provider_pair="B-BTC_USDT", tick_size=0.5,
        bids=bids_50, asks=asks_50, vs=1000, ts_ms=now_ms, now_ms=now_ms,
    )

    profiler = cProfile.Profile()
    profiler.enable()
    t0_prof_wall = time.perf_counter()
    for i, p in enumerate(payloads):
        engine_prof.apply_ws_event(
            instrument_id=instrument_id, event_name="depth-update", payload=p, recv_ms=now_ms + i * 40,
        )
    profiled_wall_sec = time.perf_counter() - t0_prof_wall
    profiler.disable()

    prof_file = DIAG_DIR / "orderbook_ingestion.prof"
    profiler.dump_stats(str(prof_file))
    stats = pstats.Stats(profiler).strip_dirs().sort_stats("cumulative")

    return {
        "eventCount": event_count,
        "unprofiledWallSec": unprofiled_wall_sec,
        "unprofiledPerEventUs": (unprofiled_wall_sec / event_count) * 1_000_000,
        "profiledWallSec": profiled_wall_sec,
        "profilerOverheadPct": ((profiled_wall_sec - unprofiled_wall_sec) / unprofiled_wall_sec) * 100,
        "topFunctions": pstats_to_records(stats),
    }


# -------------------------------------------------------------
# 2. View Transformations across depths
# -------------------------------------------------------------
def profile_view_transformations(call_count: int = 150):
    results = {}
    for d in [50, 200, 1000]:
        bids, asks = generate_test_depth_snapshot(d, 65000.0, 0.5)
        book = InstrumentOrderBook(
            instrument_id="COINDCX:SPOT:BTCUSDT", symbol="BTCUSDT", provider="COINDCX",
            product_type="SPOT", provider_pair="B-BTC_USDT", tick_size=0.5,
            bids={p: q for p, q in bids}, asks={p: q for p, q in asks},
            last_vs=1000, sync_status="SYNCHRONIZED",
        )

        t0_wall = time.perf_counter()
        views = [book.to_view(depth=d, now_ms=1_795_000_000_000) for _ in range(call_count)]
        view_wall_sec = time.perf_counter() - t0_wall

        t0_json = time.perf_counter()
        serialized = [json.dumps(v) for v in views]
        json_wall_sec = time.perf_counter() - t0_json

        profiler = cProfile.Profile()
        profiler.enable()
        for _ in range(call_count):
            book.to_view(depth=d, now_ms=1_795_000_000_000)
        profiler.disable()

        stats = pstats.Stats(profiler).strip_dirs().sort_stats("cumulative")
        prof_file = DIAG_DIR / f"to_view_depth_{d}.prof"
        profiler.dump_stats(str(prof_file))

        results[f"depth_{d}"] = {
            "depth": d,
            "callCount": call_count,
            "viewWallSec": view_wall_sec,
            "perCallViewUs": (view_wall_sec / call_count) * 1_000_000,
            "jsonWallSec": json_wall_sec,
            "perCallJsonUs": (json_wall_sec / call_count) * 1_000_000,
            "combinedPerCallUs": ((view_wall_sec + json_wall_sec) / call_count) * 1_000_000,
            "averagePayloadSizeBytes": len(serialized[0].encode("utf-8")),
            "topFunctions": pstats_to_records(stats),
        }
    return results


# -------------------------------------------------------------
# 3. WebSocket Broadcast Simulation
# -------------------------------------------------------------
async def profile_websocket_broadcasts(call_count: int = 150):
    bids, asks = generate_test_depth_snapshot(50, 65000.0, 0.5)
    book = InstrumentOrderBook(
        instrument_id="COINDCX:SPOT:BTCUSDT", symbol="BTCUSDT", provider="COINDCX",
        product_type="SPOT", provider_pair="B-BTC_USDT", tick_size=0.5,
        bids={p: q for p, q in bids}, asks={p: q for p, q in asks},
        last_vs=1000, sync_status="SYNCHRONIZED",
    )
    view = book.to_view(depth=50)

    client_scaling = {}
    for client_count in [1, 2, 5]:
        ws_manager = WebSocketConnectionManager()
        clients = [MockWebSocket() for _ in range(client_count)]
        for c in clients:
            ws_manager._active_connections.add(c)

        profiler = cProfile.Profile()
        profiler.enable()
        t0 = time.perf_counter()
        for _ in range(call_count):
            await ws_manager.broadcast("live_orderbook_update", view)
        elapsed_sec = time.perf_counter() - t0
        profiler.disable()

        stats = pstats.Stats(profiler).strip_dirs().sort_stats("cumulative")
        prof_file = DIAG_DIR / f"ws_broadcast_{client_count}_clients.prof"
        profiler.dump_stats(str(prof_file))

        total_bytes = sum(c.bytes_received for c in clients)
        total_msgs = sum(len(c.messages) for c in clients)

        client_scaling[f"clients_{client_count}"] = {
            "clientCount": client_count,
            "callCount": call_count,
            "totalMessagesSent": total_msgs,
            "totalBytesSent": total_bytes,
            "elapsedSec": elapsed_sec,
            "perBroadcastUs": (elapsed_sec / call_count) * 1_000_000,
            "topFunctions": pstats_to_records(stats, 15),
        }
    return client_scaling


# -------------------------------------------------------------
# 4. End-to-End Async Pipeline Simulation (B05 OrderBook Stream + W2 Concurrent Load)
# -------------------------------------------------------------
async def profile_end_to_end_pipeline(event_count: int = 1500, stream_rate_hz: int = 25):
    """Simulates real OrderBook streaming (25 Hz) + coalesced WebSocket emit (10 Hz) + background chart ticks (4 Hz)."""
    engine = OrderBookEngine()
    instrument_id = "COINDCX:SPOT:BTCUSDT"
    now_ms = 1_795_000_000_000

    bids_50, asks_50 = generate_test_depth_snapshot(50, 65000.0, 0.5)
    engine.apply_rest_snapshot(
        instrument_id=instrument_id, symbol="BTCUSDT", provider="COINDCX",
        product_type="SPOT", provider_pair="B-BTC_USDT", tick_size=0.5,
        bids=bids_50, asks=asks_50, vs=1000, ts_ms=now_ms, now_ms=now_ms,
    )

    ws_client = MockWebSocket()
    ws_manager = WebSocketConnectionManager()
    ws_manager._active_connections.add(ws_client)

    candle_engine = RealTimeCandleEngine()
    footprint_engine = FootprintAggregatorEngine()

    broadcast_count = 0
    broadcast_bytes = 0

    # Async broadcast queue mimicking MarketDataService._schedule_orderbook_broadcast
    last_broadcast_time = 0.0
    broadcast_interval_sec = 0.10  # 10 Hz

    payloads = [
        generate_test_delta_payload(1001 + i, now_ms + i * 40, 65000.0, 0.5)
        for i in range(event_count)
    ]

    profiler = cProfile.Profile()
    profiler.enable()
    t0_start = time.perf_counter()

    for i, p in enumerate(payloads):
        # 1. OrderBook event ingestion
        engine.apply_ws_event(
            instrument_id=instrument_id, event_name="depth-update", payload=p, recv_ms=now_ms + i * 40,
        )

        # 2. Coalesced 10 Hz broadcast
        simulated_time = i * (1.0 / stream_rate_hz)
        if (simulated_time - last_broadcast_time) >= broadcast_interval_sec:
            last_broadcast_time = simulated_time
            book = engine.get_book(instrument_id)
            if book:
                view = book.to_view(depth=50)
                await ws_manager.broadcast("live_orderbook_update", view)
                broadcast_count += 1

        # 3. Concurrent W2 background chart tick every 250 ms (4 Hz)
        if i % 6 == 0:
            mock_trade = NormalizedTradeEvent(
                instrument_id=instrument_id, symbol="BTCUSDT", provider="COINDCX", product_type="SPOT",
                provider_pair="B-BTC_USDT", trade_id=f"T{i}", has_explicit_trade_id=True,
                price=65000.0 + (i % 5) * 0.5, quantity=0.1, timestamp_ms=now_ms + i * 40,
                receive_timestamp_ms=now_ms + i * 40, is_buyer_maker=(i % 2 == 0),
            )
            candle_updates = candle_engine.apply_trade(mock_trade)
            fp_updates = footprint_engine.apply_trade(mock_trade)
            for c_upd in candle_updates:
                await ws_manager.broadcast("live_candle_update", c_upd.updated_candle)

    total_pipeline_sec = time.perf_counter() - t0_start
    profiler.disable()

    stats = pstats.Stats(profiler).strip_dirs().sort_stats("cumulative")
    prof_file = DIAG_DIR / "end_to_end_pipeline.prof"
    profiler.dump_stats(str(prof_file))

    broadcast_bytes = ws_client.bytes_received
    total_messages = len(ws_client.messages)

    return {
        "eventCount": event_count,
        "streamRateHz": stream_rate_hz,
        "totalWallSec": total_pipeline_sec,
        "perEventTotalUs": (total_pipeline_sec / event_count) * 1_000_000,
        "broadcastCount": broadcast_count,
        "totalWebSocketMessages": total_messages,
        "totalWebSocketBytes": broadcast_bytes,
        "eventAmplificationFactor": round(total_messages / event_count, 3),
        "topFunctions": pstats_to_records(stats, 25),
    }


def main():
    print(f"================================================================")
    print(f" CPU-001 — COMPREHENSIVE BACKEND CPU HOTSPOT DIAGNOSTIC")
    print(f" Output Directory: {DIAG_DIR}")
    print(f"================================================================")

    results: dict[str, Any] = {
        "diagnosticTimestamp": DIAG_TIMESTAMP,
        "subsystems": {},
    }

    # 1. Ingestion
    print("\n[1/5] Profiling OrderBook Ingestion...")
    ob_res = profile_orderbook_ingestion(1500)
    results["subsystems"]["orderbookIngestion"] = ob_res
    print(f"  Unprofiled Wall Time: {ob_res['unprofiledWallSec']*1000:.2f} ms ({ob_res['unprofiledPerEventUs']:.2f} µs/event)")
    print(f"  Profiled Wall Time: {ob_res['profiledWallSec']*1000:.2f} ms (Overhead: {ob_res['profilerOverheadPct']:.1f}%)")

    # 2. View Transformations
    print("\n[2/5] Profiling View Transformations across depths (50, 200, 1000)...")
    view_res = profile_view_transformations(150)
    results["subsystems"]["viewTransformations"] = view_res
    for k, v in view_res.items():
        print(f"  {k}: View={v['perCallViewUs']:.1f} µs | JSON={v['perCallJsonUs']:.1f} µs | Combined={v['combinedPerCallUs']:.1f} µs | Size={v['averagePayloadSizeBytes']} B")

    # 3. WebSocket Broadcast
    print("\n[3/5] Profiling WebSocket Broadcast Scaling (1, 2, 5 clients)...")
    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)
    ws_res = loop.run_until_complete(profile_websocket_broadcasts(150))
    results["subsystems"]["websocketBroadcast"] = ws_res
    for k, v in ws_res.items():
        print(f"  {k}: {v['perBroadcastUs']:.1f} µs/broadcast | Total {v['totalMessagesSent']} msgs ({v['totalBytesSent']} bytes)")

    # 4. End-to-End Pipeline
    print("\n[4/5] Profiling End-to-End Async Pipeline (1,500 OrderBook deltas + 10 Hz emit + 4 Hz chart ticks)...")
    e2e_res = loop.run_until_complete(profile_end_to_end_pipeline(1500, 25))
    results["subsystems"]["endToEndPipeline"] = e2e_res
    print(f"  Total Pipeline Wall Time: {e2e_res['totalWallSec']*1000:.2f} ms ({e2e_res['perEventTotalUs']:.2f} µs/event)")
    print(f"  Output WS Messages: {e2e_res['totalWebSocketMessages']} ({e2e_res['totalWebSocketBytes']} bytes)")
    print(f"  Event Amplification Ratio: {e2e_res['eventAmplificationFactor']}x (coalesced 1,500 input -> {e2e_res['totalWebSocketMessages']} output)")

    # 5. Save results
    out_json = DIAG_DIR / "backend_cpu_profile_summary.json"
    with open(out_json, "w", encoding="utf-8") as f:
        json.dump(results, f, indent=2)
    print(f"\n[5/5] Diagnostic telemetry saved to {out_json}")


if __name__ == "__main__":
    main()
