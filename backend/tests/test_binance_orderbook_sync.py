"""ISTS-2.5.3 — Binance Orderbook Synchronization & Depth Continuity Hardening Test Suite.

Verifies:
- BIN-03: Binance Spot overlap handling, sequence gap invalidation, and strict monotonicity.
- BIN-03: Binance USD-M Futures pu == previous_u continuity, gap invalidation, and independent validator.
- BIN-08: Pre-snapshot depth event buffering, race condition handling, generation safety, buffer capacity
  and byte-budget overflow invalidation with leak-free reservation release.
- Snapshot REST failure, retries, cancellation, unsubscription, and zero reservation leaks.
- Orderbook diagnostics and data-quality propagation.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
import time
from typing import Any
import pytest

from app.market_data.byte_budget import (
    AggregateByteBudgetManager,
    ByteReservationHandle,
    StreamKey,
)
from app.market_data.orderbook_engine import (
    InstrumentOrderBook,
    OrderBookEngine,
    OrderBookUpdateOutcome,
)
from app.market_data.binance.ws import (
    BinanceOverflowEvent,
    BinanceWebSocketAdapter,
)


# ==============================================================================
# Helper Mock Factories
# ==============================================================================

def make_spot_book(symbol: str = "BTCUSDT") -> InstrumentOrderBook:
    return InstrumentOrderBook(
        instrument_id=f"BINANCE:SPOT:{symbol}",
        symbol=symbol,
        provider="BINANCE",
        product_type="SPOT",
        provider_pair=symbol,
        tick_size=0.01,
        stale_timeout_ms=5000,
    )


def make_futures_book(symbol: str = "BTCUSDT") -> InstrumentOrderBook:
    return InstrumentOrderBook(
        instrument_id=f"BINANCE:FUTURES:{symbol}",
        symbol=symbol,
        provider="BINANCE",
        product_type="FUTURES",
        provider_pair=symbol,
        tick_size=0.01,
        stale_timeout_ms=5000,
    )


def make_depth_payload(
    *,
    u: int,
    U: int | None = None,
    pu: int | None = None,
    bids: list[tuple[float, float]] | None = None,
    asks: list[tuple[float, float]] | None = None,
    symbol: str = "BTCUSDT",
    product_type: str = "SPOT",
) -> dict[str, Any]:
    return {
        "vs": u,
        "u": u,
        "first_u": U,
        "U": U,
        "pu": pu,
        "ts": int(time.time() * 1000),
        "bids": bids or [],
        "asks": asks or [],
        "product_type": product_type,
        "symbol": symbol,
    }


# ==============================================================================
# 1. Binance Spot Synchronization Tests (BIN-03)
# ==============================================================================

def test_spot_initial_snapshot_and_matching_first_buffered_event() -> None:
    """Spot Rule 5-8: Snapshot lastUpdateId matches buffered event range [U <= lastUpdateId <= u]."""
    book = make_spot_book()
    gen = book.start_snapshot_sync()
    assert book.is_buffering is True
    assert book.sync_status == "RESYNCING"

    # Depth events arrive before snapshot finishes
    ev1 = make_depth_payload(U=100, u=105, bids=[(95000.0, 1.5)], asks=[(95010.0, 2.0)])
    ev2 = make_depth_payload(U=104, u=110, bids=[(95001.0, 1.0)], asks=[(95010.0, 0.0)])
    book.buffer_event(event_name="depth-update", payload=ev1, recv_ms=1000)
    book.buffer_event(event_name="depth-update", payload=ev2, recv_ms=1001)

    # REST snapshot returns lastUpdateId = 102
    # Rule 5: 102 >= first_buffered_U (100) -> OK
    # Rule 6: ev1 (u=105 > 102) and ev2 (u=110 > 102) are not dropped
    # Rule 7: ev1 has U=100 <= 102 <= u=105 -> covers snapshot update ID!
    outcome = book.apply_snapshot_and_replay(
        bids=[(94990.0, 3.0), (94980.0, 5.0)],
        asks=[(95020.0, 2.5), (95030.0, 4.0)],
        vs=102,
        ts_ms=1000,
        generation=gen,
    )
    assert outcome.updated is True
    assert outcome.needs_resync is False
    assert outcome.sync_status == "SYNCHRONIZED"
    assert book.last_vs == 110
    assert 95000.0 in book.bids
    assert 95001.0 in book.bids
    assert 95010.0 not in book.asks  # Removed by ev2 qty=0


def test_spot_snapshot_behind_first_buffered_u_triggers_resync() -> None:
    """Spot Rule 5: If snapshot lastUpdateId < first_buffered_event.U, obtain a new snapshot."""
    book = make_spot_book()
    gen = book.start_snapshot_sync()

    # First buffered event has U=200, u=205
    ev1 = make_depth_payload(U=200, u=205, bids=[(95000.0, 1.0)])
    book.buffer_event(event_name="depth-update", payload=ev1, recv_ms=1000)

    # REST snapshot returns lastUpdateId = 195 (< first buffered U 200)
    outcome = book.apply_snapshot_and_replay(
        bids=[(94990.0, 2.0)],
        asks=[(95020.0, 2.0)],
        vs=195,
        ts_ms=1000,
        generation=gen,
    )
    assert outcome.updated is False
    assert outcome.needs_resync is True
    assert outcome.sync_status == "STALE"
    assert "snapshot lastUpdateId=195 < first buffered U=200" in str(book.sync_reason)


def test_spot_discard_events_already_covered_by_snapshot() -> None:
    """Spot Rule 6: Discard buffered events whose u <= snapshot.lastUpdateId."""
    book = make_spot_book()
    gen = book.start_snapshot_sync()

    # ev1 and ev2 have u <= 150
    ev1 = make_depth_payload(U=130, u=140, bids=[(94000.0, 1.0)])
    ev2 = make_depth_payload(U=141, u=150, bids=[(94000.0, 2.0)])
    # ev3 spans snapshot lastUpdateId 150 (U=148 <= 150 <= u=155)
    ev3 = make_depth_payload(U=148, u=155, bids=[(95000.0, 3.0)])
    book.buffer_event(event_name="depth-update", payload=ev1, recv_ms=1000)
    book.buffer_event(event_name="depth-update", payload=ev2, recv_ms=1001)
    book.buffer_event(event_name="depth-update", payload=ev3, recv_ms=1002)

    outcome = book.apply_snapshot_and_replay(
        bids=[(94990.0, 5.0)],
        asks=[(95010.0, 5.0)],
        vs=150,
        ts_ms=1000,
        generation=gen,
    )
    assert outcome.updated is True
    assert outcome.sync_status == "SYNCHRONIZED"
    assert book.last_vs == 155
    assert 94000.0 not in book.bids  # ev1 & ev2 discarded; did not overwrite
    assert book.bids[95000.0] == 3.0


def test_spot_first_event_does_not_cover_snapshot_triggers_resync() -> None:
    """Spot Rule 7: If remaining events don't cover snapshot (U > lastUpdateId), sequence gap exists."""
    book = make_spot_book()
    gen = book.start_snapshot_sync()

    # ev1 has u <= 100 -> discarded
    ev1 = make_depth_payload(U=90, u=100, bids=[(94000.0, 1.0)])
    # ev2 has U=105 > 100 -> hole between 100 and 105!
    ev2 = make_depth_payload(U=105, u=110, bids=[(95000.0, 2.0)])
    book.buffer_event(event_name="depth-update", payload=ev1, recv_ms=1000)
    book.buffer_event(event_name="depth-update", payload=ev2, recv_ms=1001)

    outcome = book.apply_snapshot_and_replay(
        bids=[(94990.0, 5.0)],
        asks=[(95010.0, 5.0)],
        vs=100,
        ts_ms=1000,
        generation=gen,
    )
    assert outcome.updated is False
    assert outcome.needs_resync is True
    assert outcome.sync_status == "STALE"
    assert "did not cover snapshot lastUpdateId=100" in str(book.sync_reason)


def test_spot_valid_overlapping_update_ranges_and_exact_next() -> None:
    """Critical: Binance Spot allows overlapping ranges U <= local_u + 1 and u > local_u."""
    book = make_spot_book()
    book.apply_rest_snapshot(
        bids=[(95000.0, 1.0)],
        asks=[(95010.0, 1.0)],
        vs=100,
        ts_ms=1000,
    )
    assert book.sync_status == "SYNCHRONIZED"
    assert book.last_vs == 100

    # 1. Exact next range [101, 105]
    out1 = book.apply_ws_event(
        event_name="depth-update",
        payload=make_depth_payload(U=101, u=105, bids=[(95001.0, 2.0)]),
        recv_ms=1010,
    )
    assert out1.updated is True
    assert out1.needs_resync is False
    assert book.last_vs == 105

    # 2. Overlapping range [103, 108]: U=103 <= 105 + 1 and u=108 > 105 -> MUST BE ACCEPTED
    out2 = book.apply_ws_event(
        event_name="depth-update",
        payload=make_depth_payload(U=103, u=108, bids=[(95002.0, 3.0)]),
        recv_ms=1020,
    )
    assert out2.updated is True
    assert out2.needs_resync is False
    assert book.last_vs == 108

    # 3. Overlapping range [107, 112]: U=107 <= 108 + 1 and u=112 > 108 -> MUST BE ACCEPTED
    out3 = book.apply_ws_event(
        event_name="depth-update",
        payload=make_depth_payload(U=107, u=112, bids=[(95003.0, 4.0)]),
        recv_ms=1030,
    )
    assert out3.updated is True
    assert out3.needs_resync is False
    assert book.last_vs == 112


def test_spot_stale_duplicate_and_sequence_gap() -> None:
    """Spot: u <= local_vs is safely ignored; U > local_vs + 1 triggers STALE and resync."""
    book = make_spot_book()
    book.apply_rest_snapshot(
        bids=[(95000.0, 1.0)],
        asks=[(95010.0, 1.0)],
        vs=100,
        ts_ms=1000,
    )

    # 1. Duplicate / stale event (u=100 <= last_vs 100)
    out_stale = book.apply_ws_event(
        event_name="depth-update",
        payload=make_depth_payload(U=95, u=100, bids=[(95000.0, 99.0)]),
        recv_ms=1005,
    )
    assert out_stale.updated is False
    assert out_stale.needs_resync is False
    assert book.bids[95000.0] == 1.0  # Not modified by stale frame

    # 2. True sequence gap: U=105 > 100 + 1
    out_gap = book.apply_ws_event(
        event_name="depth-update",
        payload=make_depth_payload(U=105, u=110, bids=[(95005.0, 2.0)]),
        recv_ms=1010,
    )
    assert out_gap.updated is False
    assert out_gap.needs_resync is True
    assert out_gap.sync_status == "STALE"
    assert book.sync_status == "STALE"
    assert book.gap_resync_count == 1
    assert "Binance Spot orderbook sequence gap" in str(book.sync_reason)


# ==============================================================================
# 2. Binance USD-M Futures Synchronization Tests (BIN-03)
# ==============================================================================

def test_futures_initial_snapshot_and_first_event_covering_snapshot_id() -> None:
    """Futures Rule 4-7: First event covers snapshot U <= lastUpdateId <= u; subsequent require pu == previous u."""
    book = make_futures_book()
    gen = book.start_snapshot_sync()

    # ev1 has u < 100 -> dropped
    ev1 = make_depth_payload(U=80, u=95, pu=75, product_type="FUTURES")
    # ev2 spans snapshot 100 (U=98 <= 100 <= u=105)
    ev2 = make_depth_payload(U=98, u=105, pu=97, bids=[(95000.0, 1.0)], product_type="FUTURES")
    # ev3 has pu == 105 (continuity satisfied)
    ev3 = make_depth_payload(U=106, u=110, pu=105, asks=[(95010.0, 2.0)], product_type="FUTURES")

    book.buffer_event(event_name="depth-update", payload=ev1, recv_ms=1000)
    book.buffer_event(event_name="depth-update", payload=ev2, recv_ms=1001)
    book.buffer_event(event_name="depth-update", payload=ev3, recv_ms=1002)

    outcome = book.apply_snapshot_and_replay(
        bids=[(94990.0, 5.0)],
        asks=[(95020.0, 5.0)],
        vs=100,
        ts_ms=1000,
        generation=gen,
    )
    assert outcome.updated is True
    assert outcome.sync_status == "SYNCHRONIZED"
    assert book.last_vs == 110
    assert book.last_accepted_pu == 105
    assert book.bids[95000.0] == 1.0
    assert book.asks[95010.0] == 2.0


def test_futures_pu_continuity_and_successive_events() -> None:
    """Futures: Valid successive events MUST have pu == previous accepted u."""
    book = make_futures_book()
    book.apply_rest_snapshot(
        bids=[(95000.0, 1.0)],
        asks=[(95010.0, 1.0)],
        vs=100,
        ts_ms=1000,
    )

    # 1. Event with pu == 100, u == 105
    out1 = book.apply_ws_event(
        event_name="depth-update",
        payload=make_depth_payload(U=101, u=105, pu=100, bids=[(95001.0, 2.0)], product_type="FUTURES"),
        recv_ms=1010,
    )
    assert out1.updated is True
    assert out1.needs_resync is False
    assert book.last_vs == 105

    # 2. Event with pu == 105, u == 112
    out2 = book.apply_ws_event(
        event_name="depth-update",
        payload=make_depth_payload(U=106, u=112, pu=105, bids=[(95002.0, 3.0)], product_type="FUTURES"),
        recv_ms=1020,
    )
    assert out2.updated is True
    assert out2.needs_resync is False
    assert book.last_vs == 112


def test_futures_snapshot_bridge_via_U_u_range_even_when_pu_differs_from_snapshot_id() -> None:
    """Real Binance USD-M Futures first WS frame after REST snapshot satisfies U <= lastUpdateId <= u even if pu != lastUpdateId."""
    book = make_futures_book()
    book.apply_rest_snapshot(
        bids=[(95000.0, 1.0)],
        asks=[(95010.0, 1.0)],
        vs=100,
        ts_ms=1000,
    )

    # First WS diff bridges snapshot lastUpdateId=100 with [U=98, u=105] and pu=97 (prior WS u)
    out1 = book.apply_ws_event(
        event_name="depth-update",
        payload=make_depth_payload(U=98, u=105, pu=97, bids=[(95001.0, 2.0)], product_type="FUTURES"),
        recv_ms=1010,
    )
    assert out1.updated is True
    assert out1.needs_resync is False
    assert book.sync_status == "SYNCHRONIZED"
    assert book.last_vs == 105

    # Subsequent event MUST satisfy strict pu == 105
    out2 = book.apply_ws_event(
        event_name="depth-update",
        payload=make_depth_payload(U=106, u=112, pu=105, bids=[(95002.0, 3.0)], product_type="FUTURES"),
        recv_ms=1020,
    )
    assert out2.updated is True
    assert book.last_vs == 112


def test_futures_pu_mismatch_triggers_invalidation_and_resync() -> None:
    """Futures: pu != previous accepted u (sequence gap or missing frame) triggers STALE and resync."""
    book = make_futures_book()
    book.apply_rest_snapshot(
        bids=[(95000.0, 1.0)],
        asks=[(95010.0, 1.0)],
        vs=100,
        ts_ms=1000,
    )

    # pu is 103 instead of expected 100 (event between 100 and 103 was dropped!)
    out_gap = book.apply_ws_event(
        event_name="depth-update",
        payload=make_depth_payload(U=104, u=110, pu=103, bids=[(95005.0, 2.0)], product_type="FUTURES"),
        recv_ms=1010,
    )
    assert out_gap.updated is False
    assert out_gap.needs_resync is True
    assert out_gap.sync_status == "STALE"
    assert book.sync_status == "STALE"
    assert "Binance Futures orderbook continuity gap" in str(book.sync_reason)


def test_futures_duplicate_already_applied_event_handling() -> None:
    """Futures: u <= local_update_id is safely ignored without error."""
    book = make_futures_book()
    book.apply_rest_snapshot(
        bids=[(95000.0, 1.0)],
        asks=[(95010.0, 1.0)],
        vs=100,
        ts_ms=1000,
    )

    # Already applied update
    out = book.apply_ws_event(
        event_name="depth-update",
        payload=make_depth_payload(U=90, u=100, pu=89, product_type="FUTURES"),
        recv_ms=1005,
    )
    assert out.updated is False
    assert out.needs_resync is False
    assert book.sync_status == "SYNCHRONIZED"


def test_futures_validator_remains_independent_from_spot() -> None:
    """Futures rejects Spot overlap rules; Spot rejects Futures pu requirement."""
    # Futures book receives an overlapping event where pu != last_vs:
    # Under Spot, U=101 <= 100+1 would be accepted. Under Futures, pu=95 != 100 MUST BE REJECTED.
    f_book = make_futures_book()
    f_book.apply_rest_snapshot(bids=[(95000.0, 1.0)], asks=[(95010.0, 1.0)], vs=100, ts_ms=1000)

    f_out = f_book.apply_ws_event(
        event_name="depth-update",
        payload=make_depth_payload(U=101, u=105, pu=95, product_type="FUTURES"),
    )
    assert f_out.needs_resync is True
    assert f_book.sync_status == "STALE"

    # Spot book receives event with pu=None: Spot validator evaluates U <= last_vs + 1 and succeeds
    s_book = make_spot_book()
    s_book.apply_rest_snapshot(bids=[(95000.0, 1.0)], asks=[(95010.0, 1.0)], vs=100, ts_ms=1000)

    s_out = s_book.apply_ws_event(
        event_name="depth-update",
        payload=make_depth_payload(U=101, u=105, pu=None, product_type="SPOT"),
    )
    assert s_out.updated is True
    assert s_out.needs_resync is False
    assert s_book.sync_status == "SYNCHRONIZED"


# ==============================================================================
# 3. Pre-Snapshot Buffering & Generation Lifecycle (BIN-08)
# ==============================================================================

@pytest.mark.asyncio
async def test_pre_snapshot_buffering_arrival_before_and_during_snapshot() -> None:
    """Events arrive while REST snapshot is pending; buffered in order with ByteBudget reservations."""
    budget = AggregateByteBudgetManager(global_max_bytes=1024 * 1024, stream_max_bytes=64 * 1024)
    stream_key = StreamKey("BINANCE", "SPOT", "BINANCE:SPOT:BTCUSDT")

    book = make_spot_book()
    gen = book.start_snapshot_sync()
    assert book.is_buffering is True

    # Reserve bytes for 3 events
    res1 = budget.try_reserve_sync(stream_key, 200)
    res2 = budget.try_reserve_sync(stream_key, 250)
    res3 = budget.try_reserve_sync(stream_key, 300)
    assert res1.success and res2.success and res3.success

    snap = await budget.get_snapshot()
    assert snap.active_reservation_count == 3
    assert snap.global_reserved_bytes == 750

    ev1 = make_depth_payload(U=100, u=105, bids=[(95000.0, 1.0)])
    ev2 = make_depth_payload(U=104, u=110, bids=[(95001.0, 2.0)])
    ev3 = make_depth_payload(U=109, u=115, bids=[(95002.0, 3.0)])

    book.buffer_event(event_name="depth-update", payload=ev1, recv_ms=1000, handle=res1.handle, est_bytes=200)
    book.buffer_event(event_name="depth-update", payload=ev2, recv_ms=1001, handle=res2.handle, est_bytes=250)
    book.buffer_event(event_name="depth-update", payload=ev3, recv_ms=1002, handle=res3.handle, est_bytes=300)

    assert len(book._pre_snapshot_buffer) == 3
    assert book.buffered_bytes == 750

    # Apply REST snapshot lastUpdateId = 102
    outcome = book.apply_snapshot_and_replay(
        bids=[(94990.0, 5.0)],
        asks=[(95010.0, 5.0)],
        vs=102,
        ts_ms=1000,
        generation=gen,
    )
    assert outcome.updated is True
    assert outcome.sync_status == "SYNCHRONIZED"
    assert len(book._pre_snapshot_buffer) == 0

    # All reservations must be cleanly released upon replay completion!
    snap_after = await budget.get_snapshot()
    assert snap_after.active_reservation_count == 0
    assert snap_after.global_reserved_bytes == 0


@pytest.mark.asyncio
async def test_pre_snapshot_buffer_capacity_overflow_invalidates_generation_and_releases_reservations() -> None:
    """If buffer capacity is reached, mark generation invalid and release all reservations exactly once."""
    budget = AggregateByteBudgetManager(global_max_bytes=1024 * 1024, stream_max_bytes=64 * 1024)
    stream_key = StreamKey("BINANCE", "SPOT", "BINANCE:SPOT:BTCUSDT")

    book = make_spot_book()
    book.max_buffer_events = 3  # Small capacity for deterministic test
    gen = book.start_snapshot_sync()

    # Fill to capacity
    handles = []
    for i in range(3):
        res = budget.try_reserve_sync(stream_key, 100)
        handles.append(res.handle)
        book.buffer_event(
            event_name="depth-update",
            payload=make_depth_payload(U=100 + i, u=105 + i),
            recv_ms=1000 + i,
            handle=res.handle,
            est_bytes=100,
        )

    assert len(book._pre_snapshot_buffer) == 3
    snap = await budget.get_snapshot()
    assert snap.active_reservation_count == 3

    # 4th event causes capacity overflow
    res4 = budget.try_reserve_sync(stream_key, 100)
    out_overflow = book.buffer_event(
        event_name="depth-update",
        payload=make_depth_payload(U=104, u=110),
        recv_ms=1004,
        handle=res4.handle,
        est_bytes=100,
    )
    assert out_overflow.needs_resync is True
    assert book.buffer_overflowed is True
    assert book.sync_status == "STALE"
    assert book.integrity_status == "DEGRADED_LOCAL_OVERFLOW"
    assert len(book._pre_snapshot_buffer) == 0

    # All reservations (including 4th) must be released!
    snap_overflow = await budget.get_snapshot()
    assert snap_overflow.active_reservation_count == 0
    assert snap_overflow.global_reserved_bytes == 0

    # Attempting to apply snapshot to this overflowed generation MUST be rejected!
    snap_out = book.apply_snapshot_and_replay(
        bids=[(95000.0, 1.0)],
        asks=[(95010.0, 1.0)],
        vs=102,
        ts_ms=1000,
        generation=gen,
    )
    assert snap_out.updated is False
    assert snap_out.needs_resync is True
    assert "invalidated by buffer overflow" in str(snap_out.reason)
    assert book.sync_status == "STALE"


@pytest.mark.asyncio
async def test_pre_snapshot_buffer_byte_limit_overflow() -> None:
    """If buffer byte limit is exceeded, invalidate generation and release reservations."""
    budget = AggregateByteBudgetManager(global_max_bytes=1024 * 1024, stream_max_bytes=64 * 1024)
    stream_key = StreamKey("BINANCE", "SPOT", "BINANCE:SPOT:BTCUSDT")

    book = make_spot_book()
    book.max_buffer_bytes = 500  # Cap at 500 bytes
    gen = book.start_snapshot_sync()

    res1 = budget.try_reserve_sync(stream_key, 300)
    book.buffer_event(
        event_name="depth-update",
        payload=make_depth_payload(U=100, u=105),
        recv_ms=1000,
        handle=res1.handle,
        est_bytes=300,
    )
    assert book.buffer_overflowed is False

    # Second event brings total to 600 > 500 max_buffer_bytes
    res2 = budget.try_reserve_sync(stream_key, 300)
    out = book.buffer_event(
        event_name="depth-update",
        payload=make_depth_payload(U=104, u=110),
        recv_ms=1001,
        handle=res2.handle,
        est_bytes=300,
    )
    assert out.needs_resync is True
    assert book.buffer_overflowed is True
    assert len(book._pre_snapshot_buffer) == 0

    snap = await budget.get_snapshot()
    assert snap.active_reservation_count == 0


def test_obsolete_generation_rejected_and_never_publishes_healthy_book() -> None:
    """Snapshot arriving from an older generation must be rejected and not transition book."""
    book = make_spot_book()
    gen1 = book.start_snapshot_sync()
    assert gen1 == 1

    # Book resync restarts (e.g. timeout or gap) -> generation increments to 2
    gen2 = book.start_snapshot_sync()
    assert gen2 == 2

    # Delayed snapshot from gen1 arrives
    outcome = book.apply_snapshot_and_replay(
        bids=[(95000.0, 1.0)],
        asks=[(95010.0, 1.0)],
        vs=100,
        ts_ms=1000,
        generation=gen1,  # Obsolete!
    )
    assert outcome.updated is False
    assert outcome.sync_status != "SYNCHRONIZED"
    assert "obsolete generation 1" in str(outcome.reason)
    assert book.sync_status != "SYNCHRONIZED"


@pytest.mark.asyncio
async def test_unsubscription_and_shutdown_clears_buffered_reservations_leak_free() -> None:
    """Removing book or stopping stream releases all held buffer reservations."""
    budget = AggregateByteBudgetManager(global_max_bytes=1024 * 1024, stream_max_bytes=64 * 1024)
    stream_key = StreamKey("BINANCE", "SPOT", "BINANCE:SPOT:BTCUSDT")

    engine = OrderBookEngine()
    book = engine.ensure_book(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        tick_size=0.01,
    )
    engine.start_snapshot_sync("BINANCE:SPOT:BTCUSDT")

    # Add 5 buffered events with active reservations
    for i in range(5):
        res = budget.try_reserve_sync(stream_key, 100)
        book.buffer_event(
            event_name="depth-update",
            payload=make_depth_payload(U=100 + i, u=105 + i),
            recv_ms=1000 + i,
            handle=res.handle,
            est_bytes=100,
        )

    snap_before = await budget.get_snapshot()
    assert snap_before.active_reservation_count == 5

    # Unsubscribe / remove book from engine
    engine.remove_book("BINANCE:SPOT:BTCUSDT")

    # Check that all 5 reservations were released
    snap_after = await budget.get_snapshot()
    assert snap_after.active_reservation_count == 0
    assert snap_after.global_reserved_bytes == 0


# ==============================================================================
# 4. Diagnostics & Data-Quality Propagation (BIN-07 / Section 6)
# ==============================================================================

def test_orderbook_to_view_diagnostics_and_data_quality_propagation() -> None:
    """Exposes all Section 6 diagnostic fields and never exposes stale book as healthy."""
    book = make_spot_book()
    gen = book.start_snapshot_sync()

    # Pre-snapshot view: must be RESYNCING / DEGRADED
    view_resync = book.to_view()
    assert view_resync["status"] == "RESYNCING"
    assert view_resync["syncGeneration"] == gen
    assert view_resync["integrityStatus"] == "DEGRADED"

    # Establish synchronized book
    book.apply_snapshot_and_replay(
        bids=[(95000.0, 1.0)],
        asks=[(95010.0, 1.0)],
        vs=100,
        ts_ms=1000,
        generation=gen,
    )
    view_healthy = book.to_view()
    assert view_healthy["status"] == "SYNCHRONIZED"
    assert view_healthy["integrityStatus"] == "HEALTHY"
    assert view_healthy["sequence"] == 100
    assert view_healthy["lastSnapshotLastUpdateId"] == 100
    assert view_healthy["bestBid"] == 95000.0
    assert view_healthy["bestAsk"] == 95010.0
    assert view_healthy["spread"] == 10.0

    # Incur sequence gap: must degrade immediately
    book.apply_ws_event(
        event_name="depth-update",
        payload=make_depth_payload(U=110, u=115),  # Gap: U=110 > 101
    )
    view_gap = book.to_view()
    assert view_gap["status"] == "STALE"
    assert view_gap["integrityStatus"] == "DEGRADED_SEQUENCE_GAP"
    assert view_gap["metrics"]["gapResyncCount"] == 1


def test_crossed_orderbook_detected_and_rejected() -> None:
    """Crossed REST snapshot (bestBid >= bestAsk) is rejected and marked STALE."""
    book = make_spot_book()
    outcome = book.apply_rest_snapshot(
        bids=[(95020.0, 1.0)],  # Bid > Ask!
        asks=[(95010.0, 1.0)],
        vs=100,
        ts_ms=1000,
    )
    assert outcome.updated is False
    assert outcome.needs_resync is True
    assert outcome.sync_status == "STALE"
    assert "Crossed REST snapshot detected" in str(book.sync_reason)


# ==============================================================================
# 5. MarketDataService Integration Tests (BIN-03 / BIN-08 / BIN-07)
# ==============================================================================

@pytest.mark.asyncio
async def test_market_data_service_single_active_resync_worker_per_instrument() -> None:
    """Only one active snapshot synchronization worker may run per instrument."""
    from app.market_data import MarketDataService

    svc = MarketDataService()
    inst_id = "BINANCE:SPOT:BTCUSDT"
    book = svc.orderbook_engine.ensure_book(
        instrument_id=inst_id,
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        tick_size=0.01,
    )

    fetch_started = asyncio.Event()
    fetch_can_finish = asyncio.Event()
    call_count = 0

    async def mock_snapshot_fetcher(**kwargs):
        nonlocal call_count
        call_count += 1
        fetch_started.set()
        await fetch_can_finish.wait()
        return {
            "vs": 100,
            "ts": 1000,
            "bids": [(95000.0, 1.0)],
            "asks": [(95010.0, 1.0)],
        }

    # Monkeypatch fetch_binance_orderbook_snapshot
    import app.market_data as md_module
    orig_fetcher = md_module.fetch_binance_orderbook_snapshot
    md_module.fetch_binance_orderbook_snapshot = mock_snapshot_fetcher

    try:
        # Schedule first resync
        svc._schedule_orderbook_resync(book)
        await fetch_started.wait()
        assert inst_id in svc._orderbook_resync_tasks
        task1 = svc._orderbook_resync_tasks[inst_id]
        assert not task1.done()

        # Attempt to schedule second and third concurrent resyncs for same instrument
        svc._schedule_orderbook_resync(book)
        svc._schedule_orderbook_resync(book)

        # Worker count remains 1 and existing task was not replaced
        assert svc._orderbook_resync_tasks[inst_id] is task1
        assert call_count == 1

        fetch_can_finish.set()
        await task1
        assert book.sync_status == "SYNCHRONIZED"
    finally:
        md_module.fetch_binance_orderbook_snapshot = orig_fetcher
        await svc.stop_live_streams()


@pytest.mark.asyncio
async def test_market_data_service_depth_overflow_invalidates_book_and_schedules_resync() -> None:
    """Depth overflow via BinanceOverflowEvent fails closed by marking STALE and triggering resync."""
    from app.market_data import MarketDataService

    svc = MarketDataService()
    inst_id = "BINANCE:SPOT:BTCUSDT"
    book = svc.orderbook_engine.ensure_book(
        instrument_id=inst_id,
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        tick_size=0.01,
    )
    # Establish synchronized book
    book.apply_rest_snapshot(
        bids=[(95000.0, 1.0)],
        asks=[(95010.0, 1.0)],
        vs=100,
        ts_ms=1000,
    )
    assert book.sync_status == "SYNCHRONIZED"

    # Trigger DEPTH overflow event
    overflow_ev = BinanceOverflowEvent(
        provider="BINANCE",
        product_type="SPOT",
        instrument_id=inst_id,
        event_type="DEPTH",
        event_name="depthUpdate",
        queue_capacity=1000,
        queue_occupancy=1000,
        dropped_count=1,
        reason="QUEUE_CAPACITY",
        attribution_confidence="CONFIRMED",
        applicable_integrity_status="DEGRADED_LOCAL_OVERFLOW",
    )

    await svc._on_binance_overflow(overflow_ev)

    # Book must immediately be marked STALE
    assert book.sync_status in ("STALE", "RESYNCING")
    assert "depth update dropped" in str(book.sync_reason)

    await svc.stop_live_streams()


@pytest.mark.asyncio
async def test_market_data_service_snapshot_failure_retries_and_marks_stale() -> None:
    """REST snapshot failures retry with bounded backoff and degrade status honest to UI."""
    from app.market_data import MarketDataService

    svc = MarketDataService()
    inst_id = "BINANCE:SPOT:BTCUSDT"
    book = svc.orderbook_engine.ensure_book(
        instrument_id=inst_id,
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        tick_size=0.01,
    )

    call_count = 0

    async def mock_failing_snapshot(**kwargs):
        nonlocal call_count
        call_count += 1
        raise RuntimeError("Binance 503 Service Unavailable")

    import app.market_data as md_module
    orig_fetcher = md_module.fetch_binance_orderbook_snapshot
    md_module.fetch_binance_orderbook_snapshot = mock_failing_snapshot

    try:
        svc._schedule_orderbook_resync(book, max_retries=3)
        task = svc._orderbook_resync_tasks[inst_id]
        await task

        assert call_count == 3
        assert book.sync_status == "STALE"
        assert book.resync_retry_count == 3
        assert "Order-book resync failed" in str(book.sync_reason)
    finally:
        md_module.fetch_binance_orderbook_snapshot = orig_fetcher
        await svc.stop_live_streams()
