"""Unit tests for CoinDCX Per-Instrument Bounded Queues and Aggregate Byte Budget Integration (ISTS-2.3.2).

Verifies the 15 required integration guarantees:
1. Spot & Futures shared AggregateByteBudgetManager instance.
2. Stream key isolation between Spot and Futures products.
3. Strict enforcement of per-instrument queue capacity.
4. Cross-instrument eviction immunity (BTC bursts do not evict ETH).
5. Drop-oldest eviction with timestamp extraction and OOB CoinDCXOverflowEvent dispatch.
6. Rejection upon byte-budget exhaustion (BYTE_BUDGET_EXCEEDED).
7. Single, idempotent release of evicted reservations.
8. Retention of byte reservation from enqueue through dequeue until downstream processing completes.
9. Guaranteed reservation release on consumer handler exceptions.
10. Guaranteed reservation release on consumer task cancellation.
11. Fair round-robin scheduling (at most 16 events per queue per cycle).
12. Strict intra-instrument FIFO ordering.
13. Conservative handling of unattributed / unknown-symbol events via system queue.
14. Clean adapter shutdown with zero residual reservation leaks.
15. Resilience against exceptions in the out-of-band overflow callback.
"""

from __future__ import annotations

import asyncio
import json
import pytest
from typing import Any

from app.market_data import MarketDataService
from app.market_data.byte_budget import (
    AggregateByteBudgetManager,
    StreamKey,
)
from app.market_data.coindcx_ws import (
    ActiveSubscription,
    CoinDCXBaseWebSocketAdapter,
    CoinDCXFuturesWebSocketAdapter,
    CoinDCXOverflowEvent,
    CoinDCXSpotWebSocketAdapter,
)
from app.market_data.trade_processor import LiveTradeProcessor, NormalizedTradeEvent


def _make_trade_payload(symbol: str, trade_id: int, timestamp_ms: int, price: float = 50000.0) -> dict[str, Any]:
    """Helper to build a realistic CoinDCX trade payload."""
    inner = {
        "s": symbol,
        "p": str(price),
        "q": "0.1",
        "T": timestamp_ms,
        "m": True,
        "pr": "spot",
    }
    return {"data": json.dumps(inner)}


# ---------------------------------------------------------------------------
# Test 1: Shared Manager Instance
# ---------------------------------------------------------------------------
def test_01_market_data_service_shares_byte_budget_manager() -> None:
    """Spot and Futures WebSocket adapters share the exact same AggregateByteBudgetManager instance."""
    service = MarketDataService()
    assert service.byte_budget is not None
    assert isinstance(service.byte_budget, AggregateByteBudgetManager)
    assert service.spot_ws.byte_budget is service.byte_budget
    assert service.futures_ws.byte_budget is service.byte_budget


# ---------------------------------------------------------------------------
# Test 2: Stream Identity Isolation (Spot vs Futures)
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_02_spot_and_futures_stream_identities_isolated() -> None:
    """Spot and Futures maintain completely independent stream keys and byte accounting."""
    budget = AggregateByteBudgetManager(stream_max_bytes=1000)
    processor = LiveTradeProcessor()

    spot_adapter = CoinDCXSpotWebSocketAdapter(
        trade_processor=processor,
        byte_budget=budget,
        max_queue_size=50,
    )
    futures_adapter = CoinDCXFuturesWebSocketAdapter(
        trade_processor=processor,
        byte_budget=budget,
        max_queue_size=50,
    )

    await spot_adapter.subscribe(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
    )
    await futures_adapter.subscribe(
        instrument_id="COINDCX:FUTURES:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
    )

    spot_key = StreamKey("COINDCX", "SPOT", "COINDCX:SPOT:BTCUSDT")
    futures_key = StreamKey("COINDCX", "FUTURES", "COINDCX:FUTURES:BTCUSDT")
    assert spot_key.canonical_id != futures_key.canonical_id

    # Enqueue in spot
    spot_adapter._enqueue_event("new-trade", _make_trade_payload("B-BTC_USDT", 1, 1700000000000), 1700000000100)
    assert await budget.get_stream_reserved_bytes(spot_key) > 0
    assert await budget.get_stream_reserved_bytes(futures_key) == 0

    # Cleanup
    await spot_adapter.stop()
    await futures_adapter.stop()
    assert budget.global_reserved_bytes == 0


# ---------------------------------------------------------------------------
# Test 3: Per-Instrument Queue Capacity Strict Enforcement
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_03_per_instrument_queue_capacity_enforced() -> None:
    """Each instrument queue caps exactly at its configured maxsize."""
    processor = LiveTradeProcessor()
    capacity = 10
    adapter = CoinDCXSpotWebSocketAdapter(
        trade_processor=processor,
        max_queue_size=capacity,
    )
    sub = await adapter.subscribe(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
    )

    q = adapter._instrument_queues[sub.instrument_id]
    assert q.maxsize == capacity

    # Push capacity + 5 events
    for i in range(capacity + 5):
        adapter._enqueue_event("new-trade", _make_trade_payload("B-BTC_USDT", i, 1700000000000 + i), 1700000000000 + i)

    assert q.qsize() == capacity
    assert adapter.get_status().dropped_messages_count == 5
    await adapter.stop()


# ---------------------------------------------------------------------------
# Test 4: Cross-Instrument Eviction Immunity
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_04_multiple_instruments_eviction_immunity() -> None:
    """Bursting traffic on instrument A does not evict trades from instrument B."""
    processor = LiveTradeProcessor()
    adapter = CoinDCXSpotWebSocketAdapter(
        trade_processor=processor,
        max_queue_size=10,
    )
    await adapter.subscribe(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
    )
    await adapter.subscribe(
        instrument_id="COINDCX:SPOT:ETHUSDT",
        symbol="ETHUSDT",
        provider_pair="B-ETH_USDT",
    )

    # Put 5 ETH trades
    for i in range(5):
        adapter._enqueue_event("new-trade", _make_trade_payload("B-ETH_USDT", i, 1700000000000 + i), 1700000000000 + i)

    # Put 25 BTC trades (should overflow BTC queue and cause 15 drops on BTC)
    for i in range(25):
        adapter._enqueue_event("new-trade", _make_trade_payload("B-BTC_USDT", i, 1700000000000 + i), 1700000000000 + i)

    eth_q = adapter._instrument_queues["COINDCX:SPOT:ETHUSDT"]
    btc_q = adapter._instrument_queues["COINDCX:SPOT:BTCUSDT"]

    assert eth_q.qsize() == 5  # Completely intact, 0 drops
    assert btc_q.qsize() == 10
    st = adapter.get_status()
    assert st.instrument_drop_counts.get("COINDCX:SPOT:ETHUSDT", 0) == 0
    assert st.instrument_drop_counts.get("COINDCX:SPOT:BTCUSDT", 0) == 15
    await adapter.stop()


# ---------------------------------------------------------------------------
# Test 5: Full Queue Drop-Oldest with Timestamp and OOB Event
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_05_drop_oldest_dispatches_overflow_event_with_timestamp() -> None:
    """Evicted event extracts timestamp T and fires CoinDCXOverflowEvent."""
    overflow_events: list[CoinDCXOverflowEvent] = []

    async def on_overflow(ev: CoinDCXOverflowEvent) -> None:
        overflow_events.append(ev)

    processor = LiveTradeProcessor()
    adapter = CoinDCXSpotWebSocketAdapter(
        trade_processor=processor,
        max_queue_size=3,
        on_overflow_callback=on_overflow,
    )
    await adapter.subscribe(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
    )

    base_ts = 1700000001000
    # Push 3 events: ts=base, base+100, base+200
    for i in range(3):
        adapter._enqueue_event("new-trade", _make_trade_payload("B-BTC_USDT", i, base_ts + i * 100), base_ts + i * 100)

    assert len(overflow_events) == 0

    # Push 4th event: should evict oldest (ts=base_ts)
    adapter._enqueue_event("new-trade", _make_trade_payload("B-BTC_USDT", 3, base_ts + 300), base_ts + 300)

    # Allow scheduled task in event loop to execute
    await asyncio.sleep(0.01)

    assert len(overflow_events) == 1
    ev = overflow_events[0]
    assert ev.reason == "QUEUE_CAPACITY"
    assert ev.instrument_id == "COINDCX:SPOT:BTCUSDT"
    assert ev.dropped_timestamp_ms == base_ts
    assert ev.attribution_confidence == "CONFIRMED"
    await adapter.stop()


# ---------------------------------------------------------------------------
# Test 6: Aggregate Byte-Budget Rejection
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_06_byte_budget_rejection_handled_cleanly() -> None:
    """When stream byte quota is exhausted, new events are rejected with BYTE_BUDGET_EXCEEDED."""
    overflow_events: list[CoinDCXOverflowEvent] = []

    async def on_overflow(ev: CoinDCXOverflowEvent) -> None:
        overflow_events.append(ev)

    # Budget of only 600 bytes (each event estimated ~256 bytes)
    budget = AggregateByteBudgetManager(stream_max_bytes=600)
    processor = LiveTradeProcessor()
    adapter = CoinDCXSpotWebSocketAdapter(
        trade_processor=processor,
        byte_budget=budget,
        max_queue_size=50,
        on_overflow_callback=on_overflow,
    )
    await adapter.subscribe(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
    )

    # Pause consumer so events remain in queue for direct queue state inspection
    if adapter._consumer_task:
        adapter._consumer_task.cancel()
        try:
            await adapter._consumer_task
        except asyncio.CancelledError:
            pass

    # 1st event: reserves ~256 bytes (accepted)
    adapter._enqueue_event("new-trade", _make_trade_payload("B-BTC_USDT", 1, 1700000000000), 1700000000000)
    # 2nd event: reserves ~256 bytes (total ~512 <= 600, accepted)
    adapter._enqueue_event("new-trade", _make_trade_payload("B-BTC_USDT", 2, 1700000000010), 1700000000010)
    # 3rd event: needs ~256 bytes (512 + 256 > 600, REJECTED)
    adapter._enqueue_event("new-trade", _make_trade_payload("B-BTC_USDT", 3, 1700000000020), 1700000000020)

    await asyncio.sleep(0.01)

    assert len(overflow_events) == 1
    assert overflow_events[0].reason == "BYTE_BUDGET_EXCEEDED"
    assert overflow_events[0].instrument_id == "COINDCX:SPOT:BTCUSDT"

    # Queue size should only be 2
    assert adapter._instrument_queues["COINDCX:SPOT:BTCUSDT"].qsize() == 2
    await adapter.stop()


# ---------------------------------------------------------------------------
# Test 7: Evicted Reservations Released Exactly Once
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_07_evicted_reservations_released_exactly_once() -> None:
    """Drop-oldest eviction releases the evicted event's reservation handle back to the manager."""
    budget = AggregateByteBudgetManager()
    processor = LiveTradeProcessor()
    capacity = 5
    adapter = CoinDCXSpotWebSocketAdapter(
        trade_processor=processor,
        byte_budget=budget,
        max_queue_size=capacity,
    )
    await adapter.subscribe(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
    )

    # Fill queue to capacity
    for i in range(capacity):
        adapter._enqueue_event("new-trade", _make_trade_payload("B-BTC_USDT", i, 1700000000000 + i), 1700000000000 + i)

    reserved_at_capacity = budget.global_reserved_bytes
    assert budget.active_reservation_count == capacity

    # Push 10 more events (10 evictions)
    for i in range(capacity, capacity + 10):
        adapter._enqueue_event("new-trade", _make_trade_payload("B-BTC_USDT", i, 1700000000000 + i), 1700000000000 + i)

    # Queue should still hold exactly capacity items, and exactly capacity active reservations
    assert adapter._instrument_queues["COINDCX:SPOT:BTCUSDT"].qsize() == capacity
    assert budget.active_reservation_count == capacity
    assert budget.global_reserved_bytes == reserved_at_capacity

    await adapter.stop()
    assert budget.global_reserved_bytes == 0
    assert budget.active_reservation_count == 0


# ---------------------------------------------------------------------------
# Test 8: Queued Events Retain Reservation until Downstream Completion
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_08_reservation_held_through_processing_completion() -> None:
    """Byte reservation is not released upon dequeue, only after downstream processing completes."""
    budget = AggregateByteBudgetManager()
    processor = LiveTradeProcessor()

    processing_started = asyncio.Event()
    allow_finish = asyncio.Event()
    reservation_during_processing: int = 0

    async def on_trade(trade: NormalizedTradeEvent) -> None:
        nonlocal reservation_during_processing
        processing_started.set()
        # Check that reservation is STILL active while callback is executing
        reservation_during_processing = budget.global_reserved_bytes
        await allow_finish.wait()

    adapter = CoinDCXSpotWebSocketAdapter(
        trade_processor=processor,
        byte_budget=budget,
        on_trade_callback=on_trade,
    )
    await adapter.subscribe(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
    )

    adapter._enqueue_event("new-trade", _make_trade_payload("B-BTC_USDT", 1, 1700000000000), 1700000000000)
    assert budget.global_reserved_bytes > 0

    # Wait for consumer to dequeue and enter processing callback
    await asyncio.wait_for(processing_started.wait(), timeout=1.0)
    assert reservation_during_processing > 0

    # Let processing complete
    allow_finish.set()
    await asyncio.sleep(0.05)

    # Now reservation should be released
    assert budget.global_reserved_bytes == 0
    await adapter.stop()


# ---------------------------------------------------------------------------
# Test 9: Consumer Exceptions Do Not Leak Reservations
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_09_consumer_exception_releases_reservation() -> None:
    """If downstream handler raises an exception, the byte reservation is released in finally:."""
    budget = AggregateByteBudgetManager()
    processor = LiveTradeProcessor()

    async def failing_callback(trade: NormalizedTradeEvent) -> None:
        raise RuntimeError("Simulated downstream processing crash")

    adapter = CoinDCXSpotWebSocketAdapter(
        trade_processor=processor,
        byte_budget=budget,
        on_trade_callback=failing_callback,
    )
    await adapter.subscribe(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
    )

    adapter._enqueue_event("new-trade", _make_trade_payload("B-BTC_USDT", 1, 1700000000000), 1700000000000)
    assert budget.global_reserved_bytes > 0

    # Wait for consumer to process and fail
    await asyncio.sleep(0.05)

    assert budget.global_reserved_bytes == 0
    assert budget.active_reservation_count == 0
    await adapter.stop()


# ---------------------------------------------------------------------------
# Test 10: Cancellation Does Not Leak Reservations
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_10_consumer_cancellation_releases_all_reservations() -> None:
    """Cancelling the consumer loop or stopping the adapter cleanly releases all queued handles."""
    budget = AggregateByteBudgetManager()
    processor = LiveTradeProcessor()

    adapter = CoinDCXSpotWebSocketAdapter(
        trade_processor=processor,
        byte_budget=budget,
        max_queue_size=100,
    )
    await adapter.subscribe(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
    )

    # Pause consumer by cancelling it early, then put items
    if adapter._consumer_task:
        adapter._consumer_task.cancel()
        try:
            await adapter._consumer_task
        except asyncio.CancelledError:
            pass

    for i in range(10):
        adapter._enqueue_event("new-trade", _make_trade_payload("B-BTC_USDT", i, 1700000000000 + i), 1700000000000 + i)

    assert budget.active_reservation_count == 10
    assert budget.global_reserved_bytes > 0

    # Stop adapter
    await adapter.stop()

    assert budget.active_reservation_count == 0
    assert budget.global_reserved_bytes == 0


# ---------------------------------------------------------------------------
# Test 11: Round-Robin Fairness Across Instruments
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_11_round_robin_fairness_interleaves_streams() -> None:
    """Consumer round-robins across instruments with 16-item cycles, preventing starvation."""
    processor = LiveTradeProcessor()
    processed_order: list[str] = []

    async def on_trade(trade: NormalizedTradeEvent) -> None:
        processed_order.append(trade.symbol)

    adapter = CoinDCXSpotWebSocketAdapter(
        trade_processor=processor,
        max_queue_size=100,
        on_trade_callback=on_trade,
    )
    await adapter.subscribe(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
    )
    await adapter.subscribe(
        instrument_id="COINDCX:SPOT:ETHUSDT",
        symbol="ETHUSDT",
        provider_pair="B-ETH_USDT",
    )

    # Temporarily pause consumer task
    if adapter._consumer_task:
        adapter._consumer_task.cancel()
        try:
            await adapter._consumer_task
        except asyncio.CancelledError:
            pass

    # Enqueue 32 BTC events and 32 ETH events
    for i in range(32):
        adapter._enqueue_event("new-trade", _make_trade_payload("B-BTC_USDT", i, 1700000000000 + i), 1700000000000 + i)
        adapter._enqueue_event("new-trade", _make_trade_payload("B-ETH_USDT", i, 1700000000000 + i), 1700000000000 + i)

    # Restart consumer loop
    adapter._stop_event.clear()
    adapter._consumer_task = asyncio.create_task(adapter._consume_queue_loop())

    # Wait for all 64 items to process
    deadline = asyncio.get_event_loop().time() + 2.0
    while len(processed_order) < 64 and asyncio.get_event_loop().time() < deadline:
        await asyncio.sleep(0.02)

    assert len(processed_order) == 64
    # Check that neither symbol ran all 32 trades consecutively (fair interleaving occurred)
    # The first 16 are from BTC, next 16 from ETH, then remaining 16 BTC, then 16 ETH
    first_chunk = processed_order[:16]
    second_chunk = processed_order[16:32]
    assert len(set(first_chunk)) == 1
    assert len(set(second_chunk)) == 1
    assert first_chunk[0] != second_chunk[0]  # Interleaved!

    await adapter.stop()


# ---------------------------------------------------------------------------
# Test 12: FIFO Intra-Instrument Ordering
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_12_fifo_ordering_strictly_preserved() -> None:
    """Within any single instrument queue, trades are consumed in exact FIFO order."""
    processor = LiveTradeProcessor()
    consumed_timestamps: list[int] = []

    async def on_trade(trade: NormalizedTradeEvent) -> None:
        consumed_timestamps.append(trade.timestamp_ms)

    adapter = CoinDCXSpotWebSocketAdapter(
        trade_processor=processor,
        max_queue_size=100,
        on_trade_callback=on_trade,
    )
    await adapter.subscribe(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
    )

    expected = [1700000000000 + i * 100 for i in range(25)]
    for ts in expected:
        adapter._enqueue_event("new-trade", _make_trade_payload("B-BTC_USDT", ts, ts), ts)

    deadline = asyncio.get_event_loop().time() + 2.0
    while len(consumed_timestamps) < 25 and asyncio.get_event_loop().time() < deadline:
        await asyncio.sleep(0.02)

    assert consumed_timestamps == expected
    await adapter.stop()


# ---------------------------------------------------------------------------
# Test 13: System Queue for Unattributed / Unknown Symbols
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_13_unattributed_events_route_to_system_queue() -> None:
    """Events with unknown symbols route to system queue with UNKNOWN confidence."""
    overflow_events: list[CoinDCXOverflowEvent] = []

    async def on_overflow(ev: CoinDCXOverflowEvent) -> None:
        overflow_events.append(ev)

    processor = LiveTradeProcessor()
    adapter = CoinDCXSpotWebSocketAdapter(
        trade_processor=processor,
        max_queue_size=5,
        max_system_queue_size=3,
        on_overflow_callback=on_overflow,
    )
    await adapter.subscribe(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
    )

    # 4 unattributed events (system queue capacity = 3)
    for i in range(4):
        adapter._enqueue_event("unknown-frame", {"unknown_data": i, "T": 1700000000000 + i}, 1700000000000 + i)

    await asyncio.sleep(0.01)

    assert len(overflow_events) == 1
    ev = overflow_events[0]
    assert ev.reason == "SYSTEM_QUEUE_CAPACITY"
    assert ev.attribution_confidence == "UNKNOWN"
    assert ev.instrument_id is None

    st = adapter.get_status()
    assert st.unattributed_drop_count == 1
    await adapter.stop()


# ---------------------------------------------------------------------------
# Test 14: Clean Shutdown Zero Leaks
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_14_clean_shutdown_zero_reservation_leaks() -> None:
    """Adapter shutdown drains all queues and leaves budget manager at exactly 0 reserved bytes."""
    budget = AggregateByteBudgetManager()
    processor = LiveTradeProcessor()

    adapter = CoinDCXSpotWebSocketAdapter(
        trade_processor=processor,
        byte_budget=budget,
        max_queue_size=100,
    )
    await adapter.subscribe(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
    )
    await adapter.subscribe(
        instrument_id="COINDCX:SPOT:ETHUSDT",
        symbol="ETHUSDT",
        provider_pair="B-ETH_USDT",
    )

    # Cancel consumer to leave items stranded in queues
    if adapter._consumer_task:
        adapter._consumer_task.cancel()
        try:
            await adapter._consumer_task
        except asyncio.CancelledError:
            pass

    for i in range(20):
        adapter._enqueue_event("new-trade", _make_trade_payload("B-BTC_USDT", i, 1700000000000 + i), 1700000000000 + i)
        adapter._enqueue_event("new-trade", _make_trade_payload("B-ETH_USDT", i, 1700000000000 + i), 1700000000000 + i)
        adapter._enqueue_event("system-event", {"sys": i}, 1700000000000 + i)

    assert budget.global_reserved_bytes > 0
    assert budget.active_reservation_count > 0

    # Shut down adapter
    await adapter.stop()

    assert budget.global_reserved_bytes == 0
    assert budget.active_reservation_count == 0
    assert len(adapter._instrument_queues) == 0
    assert adapter._system_queue.empty()


# ---------------------------------------------------------------------------
# Test 15: Overflow Callback Exceptions Do Not Crash Ingestion
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_15_overflow_callback_exception_does_not_crash_ingestion() -> None:
    """An exception inside on_overflow_callback is caught and does not halt event enqueueing."""
    call_count = 0

    async def throwing_overflow(ev: CoinDCXOverflowEvent) -> None:
        nonlocal call_count
        call_count += 1
        raise RuntimeError("Exploding overflow callback")

    processor = LiveTradeProcessor()
    adapter = CoinDCXSpotWebSocketAdapter(
        trade_processor=processor,
        max_queue_size=2,
        on_overflow_callback=throwing_overflow,
    )
    await adapter.subscribe(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
    )

    # Pause consumer so events remain in queue for direct capacity inspection
    if adapter._consumer_task:
        adapter._consumer_task.cancel()
        try:
            await adapter._consumer_task
        except asyncio.CancelledError:
            pass

    # Push 5 events (causes 3 drops)
    for i in range(5):
        adapter._enqueue_event("new-trade", _make_trade_payload("B-BTC_USDT", i, 1700000000000 + i), 1700000000000 + i)

    await asyncio.sleep(0.02)

    assert call_count == 3
    # Adapter queue should still be healthy with 2 items
    assert adapter._instrument_queues["COINDCX:SPOT:BTCUSDT"].qsize() == 2
    assert adapter.get_status().dropped_messages_count == 3
    await adapter.stop()
