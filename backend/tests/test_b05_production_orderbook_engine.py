"""B05 Production Order Book Engine Performance Benchmark & Verification.

TASK BENCH-003A — Production Order Book Engine Validation.
Directly exercises the authentic production OrderBookEngine and InstrumentOrderBook
classes from `app.market_data.orderbook_engine`.

Requirements:
- 50 Bid levels + 50 Ask levels.
- Repeated order-book delta updates at 20 Hz, 35 Hz, and 50 Hz.
- At least 1,000 engine updates per burst.
- Measure calculation latency (apply_ws_event and to_view).
- Verify zero crossed-book inversions.
- Validate sequence gaps, out-of-order events, crossed books, stale data, and recovery.
"""

from __future__ import annotations

import json
import math
import time
from typing import Any

import pytest

from app.market_data.orderbook_engine import (
    DEFAULT_ORDERBOOK_STALE_TIMEOUT_MS,
    InstrumentOrderBook,
    OrderBookEngine,
)


def _generate_depth_snapshot_levels(
    depth: int = 50,
    base_price: float = 65000.0,
    tick_size: float = 0.5,
) -> tuple[list[tuple[float, float]], list[tuple[float, float]]]:
    """Generate 50 bid and 50 ask levels starting from base_price."""
    bids: list[tuple[float, float]] = []
    asks: list[tuple[float, float]] = []
    for i in range(1, depth + 1):
        bid_p = round(base_price - i * tick_size, 4)
        ask_p = round(base_price + i * tick_size, 4)
        bids.append((bid_p, round(0.5 + i * 0.1, 4)))
        asks.append((ask_p, round(0.5 + i * 0.1, 4)))
    return bids, asks


def _generate_incremental_delta_payload(
    vs: int,
    ts_ms: int,
    base_price: float,
    tick_size: float = 0.5,
    symbol_str: str = "B-BTC_USDT",
) -> dict[str, Any]:
    """Generate a realistic Socket.IO delta payload updating 2 bids and 2 asks."""
    step = (vs % 10) + 1
    updated_bid_p = str(round(base_price - step * tick_size, 4))
    updated_ask_p = str(round(base_price + step * tick_size, 4))
    new_bid_qty = str(round(1.0 + (vs % 5) * 0.25, 4))
    new_ask_qty = str(round(1.0 + (vs % 5) * 0.25, 4))

    return {
        "data": json.dumps(
            {
                "vs": vs,
                "ts": ts_ms,
                "pr": "spot",
                "s": symbol_str,
                "bids": {updated_bid_p: new_bid_qty},
                "asks": {updated_ask_p: new_ask_qty},
            }
        )
    }


def test_b05_engine_initial_snapshot_50x50_baseline() -> None:
    """Validate initial 50x50 snapshot initialization on the production engine."""
    engine = OrderBookEngine()
    instrument_id = "COINDCX:SPOT:BTCUSDT"
    now_ms = int(time.time() * 1000)

    bids_50, asks_50 = _generate_depth_snapshot_levels(50, 65000.0, 0.5)

    t0 = time.perf_counter()
    outcome = engine.apply_rest_snapshot(
        instrument_id=instrument_id,
        symbol="BTCUSDT",
        provider="COINDCX",
        product_type="SPOT",
        provider_pair="B-BTC_USDT",
        tick_size=0.5,
        bids=bids_50,
        asks=asks_50,
        vs=1000,
        ts_ms=now_ms,
        now_ms=now_ms,
    )
    apply_duration_ms = (time.perf_counter() - t0) * 1000.0

    assert outcome.updated is True
    assert outcome.sync_status == "SYNCHRONIZED"
    assert outcome.needs_resync is False

    t1 = time.perf_counter()
    book = engine.get_book(instrument_id)
    assert book is not None
    view = book.to_view(depth=50, now_ms=now_ms)
    view_duration_ms = (time.perf_counter() - t1) * 1000.0

    print(f"\n[B05 ENGINE] Initial 50x50 Snapshot: apply={apply_duration_ms:.3f}ms, to_view={view_duration_ms:.3f}ms")
    print(f"[B05 ENGINE] BestBid={view['bestBid']}, BestAsk={view['bestAsk']}, Spread=${view['spread']}")

    assert view["status"] == "SYNCHRONIZED"
    assert len(view["bids"]) == 50
    assert len(view["asks"]) == 50
    assert view["bestBid"] == 64999.5
    assert view["bestAsk"] == 65000.5
    assert view["spread"] == pytest.approx(1.0)
    assert view["bestBid"] < view["bestAsk"]
    assert apply_duration_ms <= 5.0, f"apply_rest_snapshot exceeded 5ms: {apply_duration_ms:.3f}ms"
    assert view_duration_ms <= 5.0, f"to_view exceeded 5ms: {view_duration_ms:.3f}ms"


@pytest.mark.parametrize("rate_hz", [20, 35, 50])
def test_b05_engine_high_frequency_stream_at_rates(rate_hz: int) -> None:
    """Benchmark production OrderBookEngine processing 1,000 updates at 20Hz, 35Hz, and 50Hz."""
    engine = OrderBookEngine()
    instrument_id = "COINDCX:SPOT:BTCUSDT"
    now_ms = 1_795_000_000_000

    bids_50, asks_50 = _generate_depth_snapshot_levels(50, 65000.0, 0.5)
    engine.apply_rest_snapshot(
        instrument_id=instrument_id,
        symbol="BTCUSDT",
        provider="COINDCX",
        product_type="SPOT",
        provider_pair="B-BTC_USDT",
        tick_size=0.5,
        bids=bids_50,
        asks=asks_50,
        vs=1000,
        ts_ms=now_ms,
        now_ms=now_ms,
    )

    book = engine.get_book(instrument_id)
    assert book is not None

    update_count = 1000
    apply_latencies_ms: list[float] = []
    view_latencies_ms: list[float] = []

    start_vs = 1001
    interval_ms = 1000.0 / rate_hz

    t_burst_start = time.perf_counter()
    for i in range(update_count):
        current_vs = start_vs + i
        event_ts = now_ms + int(i * interval_ms)
        payload = _generate_incremental_delta_payload(current_vs, event_ts, 65000.0, 0.5)

        t_apply_start = time.perf_counter()
        outcome = engine.apply_ws_event(
            instrument_id=instrument_id,
            event_name="depth-update",
            payload=payload,
            recv_ms=event_ts,
        )
        t_apply_end = time.perf_counter()
        apply_latencies_ms.append((t_apply_end - t_apply_start) * 1000.0)

        assert outcome.updated is True, f"Failed at update {i}, vs={current_vs}"
        assert outcome.needs_resync is False

        # Periodically compute view (every 10 updates ~ equivalent to 100ms UI batching)
        if i % 10 == 0:
            t_view_start = time.perf_counter()
            view = book.to_view(depth=50, now_ms=event_ts)
            t_view_end = time.perf_counter()
            view_latencies_ms.append((t_view_end - t_view_start) * 1000.0)
            assert view["bestBid"] < view["bestAsk"], "Crossed book detected during streaming!"
            assert len(view["bids"]) == 50
            assert len(view["asks"]) == 50

    total_elapsed_ms = (time.perf_counter() - t_burst_start) * 1000.0

    apply_latencies_ms.sort()
    view_latencies_ms.sort()

    mean_apply = sum(apply_latencies_ms) / len(apply_latencies_ms)
    p50_apply = apply_latencies_ms[int(len(apply_latencies_ms) * 0.50)]
    p95_apply = apply_latencies_ms[int(len(apply_latencies_ms) * 0.95)]
    p99_apply = apply_latencies_ms[int(len(apply_latencies_ms) * 0.99)]
    max_apply = apply_latencies_ms[-1]

    mean_view = sum(view_latencies_ms) / len(view_latencies_ms)
    p95_view = view_latencies_ms[int(len(view_latencies_ms) * 0.95)]

    throughput_updates_per_sec = update_count / (total_elapsed_ms / 1000.0)

    print(f"\n================================================================================")
    print(f"[B05 PRODUCTION BENCHMARK] Rate: {rate_hz} Hz ({update_count} engine updates)")
    print(f"================================================================================")
    print(f"Total Processing Duration: {total_elapsed_ms:.2f} ms")
    print(f"Engine Processing Throughput: {throughput_updates_per_sec:.1f} updates/sec")
    print(f"Delta Ingestion Latency (apply_ws_event):")
    print(f"  Mean: {mean_apply:.4f} ms | p50: {p50_apply:.4f} ms | p95: {p95_apply:.4f} ms | p99: {p99_apply:.4f} ms | Max: {max_apply:.4f} ms")
    print(f"Depth View Latency (to_view 50x50):")
    print(f"  Mean: {mean_view:.4f} ms | p95: {p95_view:.4f} ms")
    print(f"Total Engine Calculation Budget: <= 5.0 ms | Measured p95: {p95_apply + p95_view:.4f} ms")
    print(f"================================================================================")

    # Acceptance threshold assertions:
    assert p95_apply <= 5.0, f"apply_ws_event p95 exceeded 5.0 ms: {p95_apply:.4f} ms"
    assert p95_view <= 5.0, f"to_view p95 exceeded 5.0 ms: {p95_view:.4f} ms"
    assert (p95_apply + p95_view) <= 5.0, f"Combined p95 calculation latency exceeded 5.0 ms: {p95_apply + p95_view:.4f} ms"
    assert book.sync_status == "SYNCHRONIZED"
    assert book.gap_resync_count == 0


def test_b05_engine_sequence_gap_crossed_book_and_stale_handling() -> None:
    """Validate sequence gap detection, crossed-book rejection, staleness, and recovery."""
    engine = OrderBookEngine(stale_timeout_ms=1000)
    instrument_id = "COINDCX:SPOT:BTCUSDT"
    now_ms = 1_795_000_000_000

    # 1. Baseline
    bids, asks = _generate_depth_snapshot_levels(50, 65000.0, 0.5)
    engine.apply_rest_snapshot(
        instrument_id=instrument_id,
        symbol="BTCUSDT",
        provider="COINDCX",
        product_type="SPOT",
        provider_pair="B-BTC_USDT",
        tick_size=0.5,
        bids=bids,
        asks=asks,
        vs=100,
        ts_ms=now_ms,
        now_ms=now_ms,
    )
    book = engine.get_book(instrument_id)
    assert book is not None
    assert book.sync_status == "SYNCHRONIZED"

    # 2. Sequence Gap (vs skips from 100 to 105)
    gap_payload = _generate_incremental_delta_payload(105, now_ms + 10, 65000.0)
    gap_outcome = engine.apply_ws_event(
        instrument_id=instrument_id,
        event_name="depth-update",
        payload=gap_payload,
        recv_ms=now_ms + 10,
    )
    assert gap_outcome.needs_resync is True
    assert gap_outcome.sync_status == "STALE"
    assert book.gap_resync_count == 1
    assert "sequence gap" in str(gap_outcome.reason).lower()

    # 3. Crossed Book Protection (Ask <= Best Bid)
    # Recover first
    engine.apply_rest_snapshot(
        instrument_id=instrument_id,
        symbol="BTCUSDT",
        provider="COINDCX",
        product_type="SPOT",
        provider_pair="B-BTC_USDT",
        tick_size=0.5,
        bids=bids,
        asks=asks,
        vs=200,
        ts_ms=now_ms + 20,
        now_ms=now_ms + 20,
    )
    assert book.sync_status == "SYNCHRONIZED"

    # Inject crossed ask lower than best bid (64999.5)
    crossed_payload = {
        "data": json.dumps(
            {
                "vs": 201,
                "ts": now_ms + 30,
                "pr": "spot",
                "s": "B-BTC_USDT",
                "bids": {},
                "asks": {"64990.0": "2.5"},  # 64990.0 < 64999.5
            }
        )
    }
    crossed_outcome = engine.apply_ws_event(
        instrument_id=instrument_id,
        event_name="depth-update",
        payload=crossed_payload,
        recv_ms=now_ms + 30,
    )
    assert crossed_outcome.needs_resync is True
    assert crossed_outcome.sync_status == "STALE"
    assert "crossed" in str(crossed_outcome.reason).lower()

    # 4. Stale Timeout Evaluation
    # Resync back to valid book
    engine.apply_rest_snapshot(
        instrument_id=instrument_id,
        symbol="BTCUSDT",
        provider="COINDCX",
        product_type="SPOT",
        provider_pair="B-BTC_USDT",
        tick_size=0.5,
        bids=bids,
        asks=asks,
        vs=300,
        ts_ms=now_ms + 40,
        now_ms=now_ms + 40,
    )
    # Check view within stale_timeout (500ms later)
    view_fresh = book.to_view(depth=50, now_ms=now_ms + 540)
    assert view_fresh["status"] == "SYNCHRONIZED"

    # Check view past stale_timeout (1500ms later)
    view_stale = book.to_view(depth=50, now_ms=now_ms + 1600)
    assert view_stale["status"] == "STALE"


def test_b05_engine_out_of_order_sequence_rejection() -> None:
    """Verify that out-of-order delta updates (vs <= last_vs) are rejected without corrupting state."""
    engine = OrderBookEngine(stale_timeout_ms=5_000)
    instrument_id = "COINDCX:SPOT:BTCUSDT"
    now_ms = 1_795_000_000_000

    # 1. Apply baseline snapshot at vs=100
    bids, asks = _generate_depth_snapshot_levels(50, 65000.0, 0.5)
    engine.apply_rest_snapshot(
        instrument_id=instrument_id,
        symbol="BTCUSDT",
        provider="COINDCX",
        product_type="SPOT",
        provider_pair="B-BTC_USDT",
        tick_size=0.5,
        bids=bids,
        asks=asks,
        vs=100,
        ts_ms=now_ms,
        now_ms=now_ms,
    )
    book = engine.get_book(instrument_id)
    assert book is not None
    assert book.sync_status == "SYNCHRONIZED"
    assert book.last_vs == 100

    # 2. Apply valid forward delta at vs=101 modifying bid at 64999.5 to qty=9.9
    forward_payload = {
        "data": json.dumps(
            {
                "vs": 101,
                "ts": now_ms + 40,
                "pr": "spot",
                "s": "B-BTC_USDT",
                "bids": {"64999.5": "9.9"},
                "asks": {},
            }
        )
    }
    forward_outcome = engine.apply_ws_event(
        instrument_id=instrument_id,
        event_name="depth-update",
        payload=forward_payload,
        recv_ms=now_ms + 40,
    )
    assert forward_outcome.updated is True
    assert forward_outcome.needs_resync is False
    assert forward_outcome.sync_status == "SYNCHRONIZED"
    assert book.last_vs == 101

    # 3. Capture baseline book state after vs=101
    captured_bids = dict(book.bids)
    captured_asks = dict(book.asks)
    captured_view = book.to_view(depth=50, now_ms=now_ms + 50)
    best_bid_before = captured_view["bestBid"]
    best_ask_before = captured_view["bestAsk"]
    assert captured_bids[64999.5] == 9.9
    assert best_bid_before == 64999.5
    assert best_ask_before == 65000.5

    # 4. Inject an out-of-order delta with vs=99 attempting to corrupt bid price to 0.1
    ooo_payload = {
        "data": json.dumps(
            {
                "vs": 99,
                "ts": now_ms + 10,
                "pr": "spot",
                "s": "B-BTC_USDT",
                "bids": {"64999.5": "0.1", "64990.0": "99.9"},
                "asks": {"65000.5": "0.1"},
            }
        )
    }
    ooo_outcome = engine.apply_ws_event(
        instrument_id=instrument_id,
        event_name="depth-update",
        payload=ooo_payload,
        recv_ms=now_ms + 60,
    )

    # 5. Verify contract:
    # - updated is False (stale delta dropped)
    # - needs_resync is False (no false sequence gap or resync triggered)
    # - sync_status remains SYNCHRONIZED
    # - last_vs remains 101
    # - book levels and best bid/ask remain strictly unchanged
    assert ooo_outcome.updated is False
    assert ooo_outcome.needs_resync is False
    assert ooo_outcome.sync_status == "SYNCHRONIZED"
    assert book.last_vs == 101
    assert book.sync_status == "SYNCHRONIZED"
    assert book.gap_resync_count == 0

    # Verify existing book levels remain completely unchanged
    assert book.bids == captured_bids
    assert book.asks == captured_asks
    assert book.bids[64999.5] == 9.9

    # Verify view remains unchanged
    view_after = book.to_view(depth=50, now_ms=now_ms + 70)
    assert view_after["bestBid"] == best_bid_before
    assert view_after["bestAsk"] == best_ask_before
    assert view_after["status"] == "SYNCHRONIZED"
    assert view_after["spread"] == captured_view["spread"]


def test_b05_engine_scenarios_a_through_g_integration() -> None:
    """Explicitly test Scenarios A through G against the production OrderBookEngine.

    Scenario A: Valid initial snapshot establishes SYNCHRONIZED state.
    Scenario B: Out-of-order delta (vs < last_vs) is dropped without corrupting book.
    Scenario C: Sequence gap (vs > last_vs + 1) marks engine STALE and requests resync.
    Scenario E: Valid recovery snapshot restores SYNCHRONIZED state and purges old price levels.
    Scenario F: Subsequent valid deltas (vs == last_vs + 1) process normally.
    Scenario G: Crossed recovery snapshot (bestBid >= bestAsk) is rejected and marks STALE.
    """
    engine = OrderBookEngine()
    instrument_id = "COINDCX:SPOT:BTCUSDT"
    now_ms = int(time.time() * 1000)

    # --- Scenario A: Valid initial snapshot ---
    bids_50, asks_50 = _generate_depth_snapshot_levels(50, 65000.0, 0.5)
    outcome_a = engine.apply_rest_snapshot(
        instrument_id=instrument_id,
        symbol="BTCUSDT",
        provider="COINDCX",
        product_type="SPOT",
        provider_pair="B-BTC_USDT",
        tick_size=0.5,
        bids=bids_50,
        asks=asks_50,
        vs=1000,
        ts_ms=now_ms,
        now_ms=now_ms,
    )
    assert outcome_a.updated is True
    assert outcome_a.sync_status == "SYNCHRONIZED"
    book = engine.get_book(instrument_id)
    assert book is not None
    assert book.last_vs == 1000
    view_a = book.to_view(depth=50, now_ms=now_ms)
    assert view_a["bestBid"] == 64999.5
    assert view_a["bestAsk"] == 65000.5
    assert view_a["status"] == "SYNCHRONIZED"

    # --- Scenario B: Out-of-order delta (vs = 995 <= 1000) ---
    delta_b = _generate_incremental_delta_payload(vs=995, ts_ms=now_ms + 10, base_price=65000.0)
    outcome_b = engine.apply_ws_event(
        instrument_id=instrument_id,
        event_name="depth-update",
        payload=delta_b,
        recv_ms=now_ms + 10,
    )
    assert outcome_b.updated is False
    assert outcome_b.needs_resync is False
    assert outcome_b.sync_status == "SYNCHRONIZED"
    assert book.last_vs == 1000
    assert book.to_view(depth=50, now_ms=now_ms + 15)["bestBid"] == 64999.5

    # Apply valid sequential delta vs=1001 first
    delta_seq = _generate_incremental_delta_payload(vs=1001, ts_ms=now_ms + 20, base_price=65000.0)
    outcome_seq = engine.apply_ws_event(
        instrument_id=instrument_id,
        event_name="depth-update",
        payload=delta_seq,
        recv_ms=now_ms + 20,
    )
    assert outcome_seq.updated is True
    assert book.last_vs == 1001

    # --- Scenario C: Sequence gap (vs = 1005 > 1002) ---
    delta_c = _generate_incremental_delta_payload(vs=1005, ts_ms=now_ms + 30, base_price=65000.0)
    outcome_c = engine.apply_ws_event(
        instrument_id=instrument_id,
        event_name="depth-update",
        payload=delta_c,
        recv_ms=now_ms + 30,
    )
    assert outcome_c.needs_resync is True
    assert outcome_c.sync_status == "STALE"
    assert "sequence gap" in (outcome_c.reason or "").lower()
    assert book.sync_status == "STALE"
    assert book.gap_resync_count >= 1

    # --- Scenario E: Valid recovery snapshot (vs = 1050 at price 68000) ---
    bids_rec, asks_rec = _generate_depth_snapshot_levels(50, 68000.0, 0.5)
    rec_payload = {
        "data": json.dumps(
            {
                "vs": 1050,
                "ts": now_ms + 40,
                "pr": "spot",
                "s": "B-BTC_USDT",
                "bids": {str(p): str(q) for p, q in bids_rec},
                "asks": {str(p): str(q) for p, q in asks_rec},
            }
        )
    }
    outcome_e = engine.apply_ws_event(
        instrument_id=instrument_id,
        event_name="depth-snapshot",
        payload=rec_payload,
        recv_ms=now_ms + 40,
    )
    assert outcome_e.updated is True
    assert outcome_e.sync_status == "SYNCHRONIZED"
    assert book.last_vs == 1050
    view_e = book.to_view(depth=50, now_ms=now_ms + 45)
    assert view_e["bestBid"] == 67999.5
    assert view_e["bestAsk"] == 68000.5
    assert view_e["status"] == "SYNCHRONIZED"

    # --- Scenario F: Subsequent valid deltas (vs = 1051, 1052) ---
    delta_f1 = _generate_incremental_delta_payload(vs=1051, ts_ms=now_ms + 50, base_price=68000.0)
    outcome_f1 = engine.apply_ws_event(
        instrument_id=instrument_id,
        event_name="depth-update",
        payload=delta_f1,
        recv_ms=now_ms + 50,
    )
    assert outcome_f1.updated is True
    assert book.last_vs == 1051

    delta_f2 = _generate_incremental_delta_payload(vs=1052, ts_ms=now_ms + 60, base_price=68000.0)
    outcome_f2 = engine.apply_ws_event(
        instrument_id=instrument_id,
        event_name="depth-update",
        payload=delta_f2,
        recv_ms=now_ms + 60,
    )
    assert outcome_f2.updated is True
    assert book.last_vs == 1052
    assert book.sync_status == "SYNCHRONIZED"

    # --- Scenario G: Crossed recovery snapshot (bestBid >= bestAsk) ---
    crossed_payload = {
        "data": json.dumps(
            {
                "vs": 1060,
                "ts": now_ms + 70,
                "pr": "spot",
                "s": "B-BTC_USDT",
                # Crossed: bestBid 68500 >= bestAsk 68000
                "bids": {"68500.0": "1.0", "68499.0": "1.0"},
                "asks": {"68000.0": "1.0", "68001.0": "1.0"},
            }
        )
    }
    outcome_g = engine.apply_ws_event(
        instrument_id=instrument_id,
        event_name="depth-snapshot",
        payload=crossed_payload,
        recv_ms=now_ms + 70,
    )
    assert outcome_g.updated is False
    assert outcome_g.needs_resync is True
    assert outcome_g.sync_status == "STALE"
    assert "crossed" in (outcome_g.reason or "").lower()
    assert book.sync_status == "STALE"

