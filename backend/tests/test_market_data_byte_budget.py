"""Deterministic Unit Tests for Aggregate Byte Budget Manager (ISTS-2.3.1).

Validates all 14 mandatory architectural requirements:
1. Reservation below both limits succeeds.
2. Reservation exactly at the global limit succeeds.
3. The next reservation beyond the global limit is rejected.
4. Per-stream quota is enforced independently.
5. Same instrument symbol across different providers/products has independent accounting.
6. Multiple concurrent reservation attempts cannot oversubscribe the global budget.
7. Concurrent attempts cannot oversubscribe a per-stream quota.
8. Successful release restores capacity.
9. Double release does not corrupt accounting (idempotence).
10. Cancellation does not leak a reservation (async context manager / task cancellation).
11. Invalid byte values are rejected (zero, negative, float, bool, oversized).
12. Maximum active reservation count is enforced.
13. Accounting never becomes negative.
14. A reservation remains active until explicit downstream processing-completion release.
"""

from __future__ import annotations

import asyncio
import pytest

from app.market_data.byte_budget import (
    AggregateByteBudgetManager,
    ByteReservationHandle,
    GlobalBudgetExceededError,
    InvalidReservationBytesError,
    MaxReservationsExceededError,
    StreamBudgetExceededError,
    StreamKey,
)


@pytest.mark.asyncio
async def test_01_reservation_below_both_limits_succeeds() -> None:
    """Requirement 1: Reservation below both global and stream limits succeeds."""
    manager = AggregateByteBudgetManager(
        global_max_bytes=100_000,
        stream_max_bytes=10_000,
        max_active_reservations=100,
    )
    key = StreamKey("COINDCX", "SPOT", "BTCUSDT")

    handle = await manager.reserve(key, 2500)
    assert handle is not None
    assert handle.reserved_bytes == 2500
    assert not handle.is_released
    assert manager.global_reserved_bytes == 2500
    assert manager.active_reservation_count == 1
    assert await manager.get_stream_reserved_bytes(key) == 2500
    assert await manager.get_stream_available_bytes(key) == 7500


@pytest.mark.asyncio
async def test_02_reservation_exactly_at_global_limit_succeeds() -> None:
    """Requirement 2: Reservation exactly at the global limit succeeds."""
    manager = AggregateByteBudgetManager(
        global_max_bytes=50_000,
        stream_max_bytes=50_000,
        max_active_reservations=10,
    )
    key = StreamKey("COINDCX", "SPOT", "BTCUSDT")

    handle = await manager.reserve(key, 50_000)
    assert handle.reserved_bytes == 50_000
    assert manager.global_reserved_bytes == 50_000
    assert manager.global_available_bytes == 0


@pytest.mark.asyncio
async def test_03_reservation_beyond_global_limit_is_rejected() -> None:
    """Requirement 3: The next reservation beyond the global limit is rejected."""
    manager = AggregateByteBudgetManager(
        global_max_bytes=10_000,
        stream_max_bytes=10_000,
        max_active_reservations=10,
    )
    key1 = StreamKey("COINDCX", "SPOT", "BTCUSDT")
    key2 = StreamKey("COINDCX", "SPOT", "ETHUSDT")

    # Reserve 8,000 of 10,000 bytes
    await manager.reserve(key1, 8_000)

    # Next attempt for 3,000 exceeds global limit of 10,000 (8,000 + 3,000 = 11,000)
    with pytest.raises(GlobalBudgetExceededError) as exc_info:
        await manager.reserve(key2, 3_000)
    assert "Global budget exceeded" in str(exc_info.value)

    # try_reserve also returns a clean rejection result without raising
    res = await manager.try_reserve(key2, 3_000)
    assert not res.success
    assert res.handle is None
    assert "Global budget exceeded" in str(res.error_reason)

    # Accounting remains strictly at 8,000
    assert manager.global_reserved_bytes == 8_000
    assert manager.active_reservation_count == 1


@pytest.mark.asyncio
async def test_04_per_stream_quota_enforced_independently() -> None:
    """Requirement 4: Per-stream quota is enforced independently."""
    manager = AggregateByteBudgetManager(
        global_max_bytes=1_000_000,
        stream_max_bytes=5_000,
        max_active_reservations=100,
    )
    key = StreamKey("COINDCX", "SPOT", "BTCUSDT")

    # Reserve 4,000 bytes on stream
    await manager.reserve(key, 4_000)

    # Attempting to add 2,000 on the same stream exceeds stream limit (5,000) even though global has 996,000 free
    with pytest.raises(StreamBudgetExceededError) as exc_info:
        await manager.reserve(key, 2_000)
    assert "Stream" in str(exc_info.value)
    assert "quota exceeded" in str(exc_info.value)

    assert await manager.get_stream_reserved_bytes(key) == 4_000
    assert manager.global_reserved_bytes == 4_000


@pytest.mark.asyncio
async def test_05_same_symbol_across_providers_and_products_isolated() -> None:
    """Requirement 5: Same instrument symbol across different providers/products has independent accounting."""
    manager = AggregateByteBudgetManager(
        global_max_bytes=100_000,
        stream_max_bytes=5_000,
        max_active_reservations=50,
    )
    spot_btc = StreamKey("COINDCX", "SPOT", "BTCUSDT")
    futures_btc = StreamKey("COINDCX", "FUTURES", "BTCUSDT")
    binance_btc = StreamKey("BINANCE", "SPOT", "BTCUSDT")

    # Reserve 4,000 on each stream
    h1 = await manager.reserve(spot_btc, 4_000)
    h2 = await manager.reserve(futures_btc, 4_000)
    h3 = await manager.reserve(binance_btc, 4_000)

    # Each stream has 4,000 reserved
    assert await manager.get_stream_reserved_bytes(spot_btc) == 4_000
    assert await manager.get_stream_reserved_bytes(futures_btc) == 4_000
    assert await manager.get_stream_reserved_bytes(binance_btc) == 4_000
    assert manager.global_reserved_bytes == 12_000

    # Spot BTC stream can only take 1,000 more (stream limit 5,000)
    await manager.reserve(spot_btc, 1_000)
    assert await manager.get_stream_reserved_bytes(spot_btc) == 5_000

    # Next reservation on Spot BTC fails, but Futures BTC can still accept bytes
    with pytest.raises(StreamBudgetExceededError):
        await manager.reserve(spot_btc, 500)

    # Futures BTC still has capacity
    h4 = await manager.reserve(futures_btc, 1_000)
    assert h4 is not None

    # Clean release of one stream doesn't affect others
    await h1.release()
    assert await manager.get_stream_reserved_bytes(spot_btc) == 1_000
    assert await manager.get_stream_reserved_bytes(futures_btc) == 5_000


@pytest.mark.asyncio
async def test_06_concurrent_reservations_cannot_oversubscribe_global_budget() -> None:
    """Requirement 6: Multiple concurrent reservation attempts cannot oversubscribe the global budget."""
    manager = AggregateByteBudgetManager(
        global_max_bytes=10_000,
        stream_max_bytes=10_000,
        max_active_reservations=500,
    )
    # Attempt 50 concurrent reservations of 400 bytes each (Total attempted = 20,000 bytes for a 10,000 byte limit)
    # Exactly 25 must succeed (25 * 400 = 10,000), and 25 must fail.

    async def _try_res(idx: int) -> bool:
        key = StreamKey("COINDCX", "SPOT", f"SYM_{idx:03d}")
        res = await manager.try_reserve(key, 400)
        return res.success

    results = await asyncio.gather(*[_try_res(i) for i in range(50)])

    success_count = sum(1 for r in results if r is True)
    failure_count = sum(1 for r in results if r is False)

    assert success_count == 25
    assert failure_count == 25
    assert manager.global_reserved_bytes == 10_000
    assert manager.global_available_bytes == 0


@pytest.mark.asyncio
async def test_07_concurrent_reservations_cannot_oversubscribe_stream_quota() -> None:
    """Requirement 7: Concurrent attempts cannot oversubscribe a per-stream quota."""
    manager = AggregateByteBudgetManager(
        global_max_bytes=100_000,
        stream_max_bytes=2_000,
        max_active_reservations=100,
    )
    single_stream = StreamKey("COINDCX", "SPOT", "BTCUSDT")

    # 20 concurrent requests for 200 bytes on the same stream (Total attempted = 4,000 on a 2,000 quota)
    async def _try_stream_res() -> bool:
        res = await manager.try_reserve(single_stream, 200)
        return res.success

    results = await asyncio.gather(*[_try_stream_res() for _ in range(20)])

    success_count = sum(1 for r in results if r is True)
    assert success_count == 10
    assert await manager.get_stream_reserved_bytes(single_stream) == 2_000
    assert manager.global_reserved_bytes == 2_000


@pytest.mark.asyncio
async def test_08_successful_release_restores_capacity() -> None:
    """Requirement 8: Successful release restores capacity."""
    manager = AggregateByteBudgetManager(
        global_max_bytes=10_000,
        stream_max_bytes=5_000,
        max_active_reservations=10,
    )
    key = StreamKey("COINDCX", "SPOT", "BTCUSDT")

    handle = await manager.reserve(key, 5_000)
    assert manager.global_reserved_bytes == 5_000
    assert await manager.get_stream_reserved_bytes(key) == 5_000

    # Stream is full; another request fails
    with pytest.raises(StreamBudgetExceededError):
        await manager.reserve(key, 1_000)

    # Release handle
    released = await handle.release()
    assert released is True
    assert handle.is_released is True
    assert manager.global_reserved_bytes == 0
    assert await manager.get_stream_reserved_bytes(key) == 0

    # Stream can now reserve again
    handle2 = await manager.reserve(key, 5_000)
    assert handle2 is not None
    assert manager.global_reserved_bytes == 5_000


@pytest.mark.asyncio
async def test_09_double_release_does_not_corrupt_accounting() -> None:
    """Requirement 9: Double release does not corrupt accounting (strict idempotence)."""
    manager = AggregateByteBudgetManager(
        global_max_bytes=10_000,
        stream_max_bytes=5_000,
        max_active_reservations=10,
    )
    key = StreamKey("COINDCX", "SPOT", "BTCUSDT")

    handle = await manager.reserve(key, 3_000)
    assert manager.global_reserved_bytes == 3_000

    # First release returns True
    rel1 = await handle.release()
    assert rel1 is True
    assert manager.global_reserved_bytes == 0
    assert manager.active_reservation_count == 0

    # Second release returns False and does not decrement counters below 0
    rel2 = await handle.release()
    assert rel2 is False
    assert manager.global_reserved_bytes == 0
    assert manager.active_reservation_count == 0

    # Third release via manager API with unknown ID also returns False safely
    rel3 = await manager.release_by_id(handle.reservation_id)
    assert rel3 is False
    assert manager.global_reserved_bytes == 0


@pytest.mark.asyncio
async def test_10_cancellation_does_not_leak_reservation() -> None:
    """Requirement 10: Cancellation does not leak a reservation (async context manager)."""
    manager = AggregateByteBudgetManager(
        global_max_bytes=10_000,
        stream_max_bytes=5_000,
        max_active_reservations=10,
    )
    key = StreamKey("COINDCX", "SPOT", "BTCUSDT")

    async def _worker_task() -> None:
        handle = await manager.reserve(key, 2_000)
        async with handle:
            # Simulate long-running processing that gets cancelled
            await asyncio.sleep(10.0)

    task = asyncio.create_task(_worker_task())
    await asyncio.sleep(0.02)  # Give task time to reserve

    assert manager.global_reserved_bytes == 2_000
    assert manager.active_reservation_count == 1

    # Cancel task
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task

    # Context manager __aexit__ executed on cancellation, releasing reservation
    assert manager.global_reserved_bytes == 0
    assert manager.active_reservation_count == 0


@pytest.mark.asyncio
async def test_11_invalid_byte_values_rejected() -> None:
    """Requirement 11: Invalid byte values are strictly rejected."""
    manager = AggregateByteBudgetManager(
        global_max_bytes=10_000,
        stream_max_bytes=2_000,
        max_active_reservations=10,
    )
    key = StreamKey("COINDCX", "SPOT", "BTCUSDT")

    # Zero bytes
    with pytest.raises(InvalidReservationBytesError):
        await manager.reserve(key, 0)

    # Negative bytes
    with pytest.raises(InvalidReservationBytesError):
        await manager.reserve(key, -100)

    # Float bytes
    with pytest.raises(InvalidReservationBytesError):
        await manager.reserve(key, 50.5)  # type: ignore[arg-type]

    # Boolean (isinstance of int in Python)
    with pytest.raises(InvalidReservationBytesError):
        await manager.reserve(key, True)  # type: ignore[arg-type]

    # String bytes
    with pytest.raises(InvalidReservationBytesError):
        await manager.reserve(key, "100")  # type: ignore[arg-type]

    # Oversized beyond stream max (2,000)
    with pytest.raises(StreamBudgetExceededError):
        await manager.reserve(key, 5_000)

    assert manager.global_reserved_bytes == 0
    assert manager.active_reservation_count == 0


@pytest.mark.asyncio
async def test_12_max_active_reservation_count_enforced() -> None:
    """Requirement 12: Maximum active reservation count is enforced."""
    manager = AggregateByteBudgetManager(
        global_max_bytes=1_000_000,
        stream_max_bytes=100_000,
        max_active_reservations=3,  # Strict cap of 3 handles
    )
    key = StreamKey("COINDCX", "SPOT", "BTCUSDT")

    h1 = await manager.reserve(key, 100)
    h2 = await manager.reserve(key, 100)
    h3 = await manager.reserve(key, 100)

    assert manager.active_reservation_count == 3

    # 4th reservation fails because count ceiling reached (even though bytes are available)
    with pytest.raises(MaxReservationsExceededError) as exc_info:
        await manager.reserve(key, 100)
    assert "Active reservations limit reached" in str(exc_info.value)

    res = await manager.try_reserve(key, 100)
    assert not res.success
    assert "Active reservations limit reached" in str(res.error_reason)

    # Release one handle, allowing another reservation
    await h1.release()
    assert manager.active_reservation_count == 2
    h4 = await manager.reserve(key, 100)
    assert h4 is not None
    assert manager.active_reservation_count == 3


@pytest.mark.asyncio
async def test_13_accounting_never_becomes_negative() -> None:
    """Requirement 13: Accounting never becomes negative under any sequence of operations."""
    manager = AggregateByteBudgetManager(
        global_max_bytes=10_000,
        stream_max_bytes=5_000,
        max_active_reservations=10,
    )
    key = StreamKey("COINDCX", "SPOT", "BTCUSDT")

    h1 = await manager.reserve(key, 1_000)
    await h1.release()
    await h1.release()  # Double release

    assert manager.global_reserved_bytes == 0
    assert manager.global_available_bytes == 10_000
    assert await manager.get_stream_reserved_bytes(key) == 0

    snapshot = await manager.get_snapshot()
    assert snapshot.global_reserved_bytes == 0
    assert snapshot.active_reservation_count == 0
    assert snapshot.active_streams_count == 0


@pytest.mark.asyncio
async def test_14_reservation_remains_active_until_explicit_processing_release() -> None:
    """Requirement 14: A reservation remains active while queued and processed, surviving dequeue."""
    manager = AggregateByteBudgetManager(
        global_max_bytes=10_000,
        stream_max_bytes=5_000,
        max_active_reservations=10,
    )
    key = StreamKey("COINDCX", "SPOT", "BTCUSDT")
    queue: asyncio.Queue[tuple[str, ByteReservationHandle]] = asyncio.Queue()

    # Step 1: Admission - caller reserves bytes BEFORE queue insertion
    handle = await manager.reserve(key, 1_500)
    await queue.put(("raw_event_frame", handle))

    # In queue: reservation is active
    assert manager.global_reserved_bytes == 1_500
    assert not handle.is_released

    # Step 2: Dequeue - worker receives event from queue
    event_name, dequeued_handle = await queue.get()
    queue.task_done()

    # Crucial assertion: Dequeuing DOES NOT release the reservation!
    assert dequeued_handle is handle
    assert manager.global_reserved_bytes == 1_500
    assert not dequeued_handle.is_released

    # Step 3: Worker processes event downstream (simulated processing)
    await asyncio.sleep(0.01)

    # Step 4: Downstream processing finishes completely - now release handle explicitly
    await dequeued_handle.release()

    # Now bytes are restored
    assert dequeued_handle.is_released
    assert manager.global_reserved_bytes == 0
