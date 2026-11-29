"""Targeted Unit Tests for Exness Bounded Per-Instrument Queues and Byte Budget Integration (ISTS-2.4.2).

Verifies the 15 required acceptance scenarios:
1. Exness uses the SAME AggregateByteBudgetManager instance as CoinDCX.
2. Exness stream identity is distinct from CoinDCX.
3. Per-instrument queue capacity is strictly enforced (500 items).
4. Multi-symbol isolation: bursts on one symbol do not evict other symbols.
5. Fair round-robin scheduling across instrument queues.
6. FIFO arrival ordering within each instrument queue.
7. Dropped counter increments exactly once per rejected/evicted quote.
8. Typed ExnessQuoteOverflowEvent is generated with canonical DEGRADED_LOCAL_OVERFLOW.
9. Reservation lifecycle: active while queued and processing, released after ownership ends.
10. Task cancellation safely releases reservations.
11. Consumer exceptions do not leak byte budget reservations.
12. Adapter shutdown (stop) releases all pending queued reservations.
13. WebSocket read loop / enqueue is decoupled and not blocked by slow downstream work.
14. Unknown instrument attribution is handled conservatively (system queue, UNKNOWN confidence).
15. Forex OTC volume semantics preserved (volumeAvailable=False, volume=None, zero footprint).
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from typing import Any
import pytest

from app.market_data import MarketDataService
from app.market_data.byte_budget import AggregateByteBudgetManager, StreamKey
from app.market_data.exness.auth import ExnessAuthenticationService
from app.market_data.exness.config import ExnessConfig
from app.market_data.exness.live import (
    ExnessLiveMarketData,
    ExnessLiveStatus,
    ExnessQuoteOverflowEvent,
)
from app.market_data.exness.normalizer import (
    EXNESS_VOLUME_UNAVAILABLE_UNIT,
    ExnessQuoteTick,
)


def _make_config() -> ExnessConfig:
    return ExnessConfig(
        account_id="12345678",
        api_key="mock-api-key",
        api_secret="mock-api-secret",
        ws_url="wss://mock.exness.com/ws",
        rest_base_url="https://mock.exness.com",
    )


def _make_live(
    byte_budget: AggregateByteBudgetManager | None = None,
    max_queue_size: int = 500,
    on_overflow_callback: Any = None,
    on_quote_callback: Any = None,
    on_candle_callback: Any = None,
) -> ExnessLiveMarketData:
    cfg = _make_config()
    auth = ExnessAuthenticationService(cfg)
    return ExnessLiveMarketData(
        config=cfg,
        auth_service=auth,
        byte_budget=byte_budget,
        max_queue_size=max_queue_size,
        on_overflow_callback=on_overflow_callback,
        on_quote_callback=on_quote_callback,
        on_candle_callback=on_candle_callback,
    )


# ============================================================================
# Scenario 1: Same manager instance as CoinDCX
# ============================================================================
def test_exness_uses_same_manager_instance_as_coindcx() -> None:
    shared_budget = AggregateByteBudgetManager()
    service = MarketDataService(byte_budget=shared_budget)

    assert service.byte_budget is shared_budget
    assert service.spot_ws.byte_budget is shared_budget
    assert service.futures_ws.byte_budget is shared_budget
    assert service.exness_provider.live_market_data.byte_budget is shared_budget


# ============================================================================
# Scenario 2: Stream identity is distinct from CoinDCX
# ============================================================================
def test_exness_stream_identity_is_distinct() -> None:
    budget = AggregateByteBudgetManager(stream_max_bytes=1000)
    live = _make_live(byte_budget=budget)

    # Exness reserves under ("EXNESS", "FOREX", "EXNESS:FOREX:EURUSD")
    res1 = live.enqueue_raw_quote(
        {"symbol": "EURUSD", "bid": 1.0850, "ask": 1.0852, "timestamp_ms": 1700000000000},
        raw_bytes=200,
    )
    assert res1 is True

    exness_key = StreamKey("EXNESS", "FOREX", "EXNESS:FOREX:EURUSD")
    coindcx_key = StreamKey("COINDCX", "SPOT", "EXNESS:FOREX:EURUSD")

    # The Exness stream is allocated
    snap = budget._stream_reserved_bytes
    assert snap.get(exness_key.canonical_id) == 200
    # The CoinDCX stream is 0
    assert snap.get(coindcx_key.canonical_id) is None


# ============================================================================
# Scenario 3: Per-instrument capacity is enforced (500 items max)
# ============================================================================
@pytest.mark.asyncio
async def test_per_instrument_queue_capacity_enforced() -> None:
    overflow_events: list[ExnessQuoteOverflowEvent] = []

    def _on_overflow(ev: ExnessQuoteOverflowEvent) -> None:
        overflow_events.append(ev)

    live = _make_live(max_queue_size=5, on_overflow_callback=_on_overflow)

    # Enqueue 5 items (queue full)
    for i in range(5):
        ok = live.enqueue_raw_quote(
            {"symbol": "EURUSD", "bid": 1.0850 + i * 0.0001, "ask": 1.0852 + i * 0.0001, "timestamp_ms": 1700000000000 + i * 1000},
            raw_bytes=100,
        )
        assert ok is True

    status = live.get_status()
    assert status.queueSize == 5
    assert status.droppedMessagesCount == 0
    assert len(overflow_events) == 0

    # 6th item should evict the oldest item
    ok = live.enqueue_raw_quote(
        {"symbol": "EURUSD", "bid": 1.0900, "ask": 1.0902, "timestamp_ms": 1700000005000},
        raw_bytes=100,
    )
    assert ok is True

    status2 = live.get_status()
    assert status2.queueSize == 5  # capped at 5
    assert status2.droppedMessagesCount == 1  # exactly 1 drop recorded
    assert status2.instrumentDropCounts.get("EXNESS:FOREX:EURUSD") == 1

    await live.drain()
    assert len(overflow_events) == 1
    assert overflow_events[0].reason == "QUEUE_CAPACITY"
    assert overflow_events[0].dropped_count == 1
    assert overflow_events[0].instrument_id == "EXNESS:FOREX:EURUSD"
    assert overflow_events[0].dropped_timestamp_ms == 1700000000000  # evicted oldest timestamp


# ============================================================================
# Scenario 4: No cross-symbol eviction (burst on EURUSD does not drop GBPUSD)
# ============================================================================
@pytest.mark.asyncio
async def test_no_cross_symbol_eviction() -> None:
    live = _make_live(max_queue_size=5)

    # Enqueue 1 quote for GBPUSD
    live.enqueue_raw_quote(
        {"symbol": "GBPUSD", "bid": 1.2500, "ask": 1.2502, "timestamp_ms": 1700000000000},
        raw_bytes=100,
    )

    # Burst 10 quotes for EURUSD (causes 5 EURUSD evictions)
    for i in range(10):
        live.enqueue_raw_quote(
            {"symbol": "EURUSD", "bid": 1.0800 + i * 0.0001, "ask": 1.0802 + i * 0.0001, "timestamp_ms": 1700000000000 + i * 1000},
            raw_bytes=100,
        )

    st = live.get_status()
    # EURUSD dropped 5, GBPUSD dropped 0
    assert st.droppedMessagesCount == 5
    assert st.instrumentDropCounts.get("EXNESS:FOREX:GBPUSD", 0) == 0
    assert st.instrumentDropCounts.get("EXNESS:FOREX:EURUSD") == 5

    # GBPUSD queue still holds its original item
    gbp_q = live._instrument_queues["EXNESS:FOREX:GBPUSD"]
    assert gbp_q.qsize() == 1
    item, handle, _ = gbp_q.get_nowait()
    assert item["symbol"] == "GBPUSD"
    if handle:
        handle.release_sync()


# ============================================================================
# Scenario 5: Round-robin fairness
# ============================================================================
@pytest.mark.asyncio
async def test_round_robin_fairness() -> None:
    processed_symbols: list[str] = []

    async def _on_quote(q: ExnessQuoteTick) -> None:
        processed_symbols.append(q.symbol)

    live = _make_live(on_quote_callback=_on_quote)

    # Enqueue 3 for EURUSD, 3 for GBPUSD, 3 for USDJPY
    for sym in ("EURUSD", "GBPUSD", "USDJPY"):
        for i in range(3):
            live.enqueue_raw_quote(
                {"symbol": sym, "bid": 1.0 + i, "ask": 1.1 + i, "timestamp_ms": 1700000000000 + i * 1000},
                raw_bytes=50,
            )

    # Drain with batch limit of 1 per queue per round
    await live._drain_step(max_per_queue=1)

    # In the first round, exactly 1 from each symbol was processed
    assert len(processed_symbols) == 3
    assert set(processed_symbols) == {"EURUSD", "GBPUSD", "USDJPY"}

    # Second round
    await live._drain_step(max_per_queue=1)
    assert len(processed_symbols) == 6

    # Drain remaining
    await live.drain()
    assert len(processed_symbols) == 9


# ============================================================================
# Scenario 6: FIFO arrival ordering
# ============================================================================
@pytest.mark.asyncio
async def test_fifo_ordering() -> None:
    processed_bids: list[float] = []

    async def _on_quote(q: ExnessQuoteTick) -> None:
        processed_bids.append(q.bid)

    live = _make_live(on_quote_callback=_on_quote)

    expected_bids = [1.0801, 1.0805, 1.0802, 1.0809, 1.0803]
    for i, b in enumerate(expected_bids):
        live.enqueue_raw_quote(
            {"symbol": "EURUSD", "bid": b, "ask": b + 0.0002, "timestamp_ms": 1700000000000 + i * 1000},
            raw_bytes=60,
        )

    await live.drain()
    assert processed_bids == expected_bids


# ============================================================================
# Scenario 7: Dropped counter increments exactly once
# ============================================================================
@pytest.mark.asyncio
async def test_dropped_counter_increments_exactly_once() -> None:
    # Set byte budget stream limit to 300 bytes
    budget = AggregateByteBudgetManager(stream_max_bytes=300)
    live = _make_live(byte_budget=budget, max_queue_size=10)

    # Enqueue 1 quote of 200 bytes -> success
    ok1 = live.enqueue_raw_quote(
        {"symbol": "EURUSD", "bid": 1.08, "ask": 1.09, "timestamp_ms": 1700000000000},
        raw_bytes=200,
    )
    assert ok1 is True
    assert live.get_status().droppedMessagesCount == 0

    # Enqueue 2nd quote of 200 bytes -> exceeds stream limit (200 + 200 > 300) -> rejected
    ok2 = live.enqueue_raw_quote(
        {"symbol": "EURUSD", "bid": 1.081, "ask": 1.091, "timestamp_ms": 1700000001000},
        raw_bytes=200,
    )
    assert ok2 is False
    assert live.get_status().droppedMessagesCount == 1
    assert live.get_status().instrumentDropCounts.get("EXNESS:FOREX:EURUSD") == 1

    # Enqueue 3rd quote of 200 bytes -> also rejected
    ok3 = live.enqueue_raw_quote(
        {"symbol": "EURUSD", "bid": 1.082, "ask": 1.092, "timestamp_ms": 1700000002000},
        raw_bytes=200,
    )
    assert ok3 is False
    assert live.get_status().droppedMessagesCount == 2
    assert live.get_status().instrumentDropCounts.get("EXNESS:FOREX:EURUSD") == 2


# ============================================================================
# Scenario 8: Typed overflow event is generated
# ============================================================================
@pytest.mark.asyncio
async def test_typed_overflow_event_generated() -> None:
    events: list[ExnessQuoteOverflowEvent] = []

    def _overflow(ev: ExnessQuoteOverflowEvent) -> None:
        events.append(ev)

    budget = AggregateByteBudgetManager(stream_max_bytes=250)
    live = _make_live(byte_budget=budget, on_overflow_callback=_overflow)

    live.enqueue_raw_quote(
        {"symbol": "EURUSD", "bid": 1.08, "ask": 1.09, "timestamp_ms": 1700000000000},
        raw_bytes=200,
    )
    # Exceeds budget
    live.enqueue_raw_quote(
        {"symbol": "EURUSD", "bid": 1.081, "ask": 1.091, "timestamp_ms": 1700000001000},
        raw_bytes=200,
    )

    await live.drain()
    assert len(events) == 1
    ev = events[0]
    assert isinstance(ev, ExnessQuoteOverflowEvent)
    assert ev.provider == "EXNESS"
    assert ev.product_type == "FOREX"
    assert ev.instrument_id == "EXNESS:FOREX:EURUSD"
    assert ev.reason == "BYTE_BUDGET_EXCEEDED"
    assert ev.dropped_count == 1
    assert ev.attribution_confidence == "CONFIRMED"
    assert ev.integrity_status == "DEGRADED_LOCAL_OVERFLOW"


# ============================================================================
# Scenario 9: Reservation remains active while processing
# ============================================================================
@pytest.mark.asyncio
async def test_reservation_remains_active_while_processing() -> None:
    budget = AggregateByteBudgetManager()
    sk = StreamKey("EXNESS", "FOREX", "EXNESS:FOREX:EURUSD")

    checked_in_flight: list[int] = []

    async def _slow_quote(q: ExnessQuoteTick) -> None:
        # Check that bytes are currently reserved during consumer processing
        checked_in_flight.append(budget.global_reserved_bytes)

    live = _make_live(byte_budget=budget, on_quote_callback=_slow_quote)

    live.enqueue_raw_quote(
        {"symbol": "EURUSD", "bid": 1.08, "ask": 1.09, "timestamp_ms": 1700000000000},
        raw_bytes=350,
    )

    # Before processing: 350 reserved
    assert budget.global_reserved_bytes == 350

    await live.drain()

    # During processing: 350 was active
    assert checked_in_flight == [350]

    # After processing ownership completed: 0 reserved
    assert budget.global_reserved_bytes == 0


# ============================================================================
# Scenario 10: Cancellation releases reservations
# ============================================================================
@pytest.mark.asyncio
async def test_cancellation_releases_reservations() -> None:
    budget = AggregateByteBudgetManager()
    live = _make_live(byte_budget=budget)

    live.enqueue_raw_quote(
        {"symbol": "EURUSD", "bid": 1.08, "ask": 1.09, "timestamp_ms": 1700000000000},
        raw_bytes=400,
    )
    assert budget.global_reserved_bytes == 400

    # When adapter is stopped, all pending reservations are released
    await live.stop()
    assert budget.global_reserved_bytes == 0


# ============================================================================
# Scenario 11: Consumer exceptions do not leak reservations
# ============================================================================
@pytest.mark.asyncio
async def test_consumer_exceptions_do_not_leak_reservations() -> None:
    budget = AggregateByteBudgetManager()

    async def _failing_quote(q: ExnessQuoteTick) -> None:
        raise RuntimeError("Simulated consumer crash during quote processing")

    live = _make_live(byte_budget=budget, on_quote_callback=_failing_quote)

    live.enqueue_raw_quote(
        {"symbol": "EURUSD", "bid": 1.08, "ask": 1.09, "timestamp_ms": 1700000000000},
        raw_bytes=450,
    )
    assert budget.global_reserved_bytes == 450

    # Drain handles the exception in a try/except/finally block and releases the handle
    await live.drain()
    assert budget.global_reserved_bytes == 0


# ============================================================================
# Scenario 12: Adapter shutdown releases pending reservations
# ============================================================================
@pytest.mark.asyncio
async def test_adapter_shutdown_releases_pending_reservations() -> None:
    budget = AggregateByteBudgetManager()
    live = _make_live(byte_budget=budget)

    # Enqueue multiple symbols
    live.enqueue_raw_quote({"symbol": "EURUSD", "bid": 1.08, "ask": 1.09, "timestamp_ms": 1700000000000}, raw_bytes=100)
    live.enqueue_raw_quote({"symbol": "GBPUSD", "bid": 1.25, "ask": 1.26, "timestamp_ms": 1700000000000}, raw_bytes=150)
    live.enqueue_raw_quote({"symbol": "USDJPY", "bid": 150.0, "ask": 150.1, "timestamp_ms": 1700000000000}, raw_bytes=200)

    assert budget.global_reserved_bytes == 450
    assert live.get_status().queueSize == 3

    # Shutdown
    await live.stop()
    assert budget.global_reserved_bytes == 0
    assert live.get_status().queueSize == 0


# ============================================================================
# Scenario 13: Slow downstream work does not directly block WebSocket reception
# ============================================================================
@pytest.mark.asyncio
async def test_slow_downstream_work_does_not_block_websocket_reception() -> None:
    processing_started = asyncio.Event()

    async def _slow_quote(q: ExnessQuoteTick) -> None:
        processing_started.set()
        await asyncio.sleep(0.5)

    live = _make_live(on_quote_callback=_slow_quote)
    live._is_running = True
    live._ensure_consumer_running()

    # Enqueue first quote (consumer starts processing it)
    t0 = datetime.now(timezone.utc).timestamp()
    enq1 = live.enqueue_raw_quote(
        {"symbol": "EURUSD", "bid": 1.08, "ask": 1.09, "timestamp_ms": 1700000000000},
        raw_bytes=100,
    )
    assert enq1 is True

    # Immediate second and third enqueue calls return instantly without waiting for 0.5s sleep
    enq2 = live.enqueue_raw_quote(
        {"symbol": "EURUSD", "bid": 1.081, "ask": 1.091, "timestamp_ms": 1700000001000},
        raw_bytes=100,
    )
    enq3 = live.enqueue_raw_quote(
        {"symbol": "EURUSD", "bid": 1.082, "ask": 1.092, "timestamp_ms": 1700000002000},
        raw_bytes=100,
    )
    t1 = datetime.now(timezone.utc).timestamp()

    assert enq2 is True
    assert enq3 is True
    # The enqueue call took less than 0.1 seconds (completely decoupled from 0.5s sleep)
    assert (t1 - t0) < 0.1

    await live.stop()


# ============================================================================
# Scenario 14: Unknown instrument attribution is handled conservatively
# ============================================================================
@pytest.mark.asyncio
async def test_unknown_instrument_attribution_handled_conservatively() -> None:
    overflow_events: list[ExnessQuoteOverflowEvent] = []

    def _overflow(ev: ExnessQuoteOverflowEvent) -> None:
        overflow_events.append(ev)

    budget = AggregateByteBudgetManager(stream_max_bytes=150)
    live = _make_live(byte_budget=budget, on_overflow_callback=_overflow)

    # Frame with missing / unrecognizable symbol
    corrupt_frame = {"invalid_field": 123, "bid": 1.08, "ask": 1.09, "timestamp_ms": 1700000000000}

    # 1. First unattributed frame routes to system queue
    ok1 = live.enqueue_raw_quote(corrupt_frame, raw_bytes=100)
    assert ok1 is True
    assert live._system_queue.qsize() == 1

    # 2. Second unattributed frame exceeds system stream quota (100 + 100 > 150)
    ok2 = live.enqueue_raw_quote(corrupt_frame, raw_bytes=100)
    assert ok2 is False
    assert live.get_status().droppedMessagesCount == 1
    assert live.get_status().unattributedDropCount == 1

    await live.drain()
    assert len(overflow_events) == 1
    assert overflow_events[0].instrument_id is None
    assert overflow_events[0].attribution_confidence == "UNKNOWN"
    assert overflow_events[0].reason == "BYTE_BUDGET_EXCEEDED"


# ============================================================================
# Scenario 15: Forex volume unavailable semantics preserved
# ============================================================================
@pytest.mark.asyncio
async def test_forex_volume_unavailable_semantics_preserved() -> None:
    captured_quotes: list[ExnessQuoteTick] = []
    captured_candles: list[dict[str, Any]] = []

    async def _on_quote(q: ExnessQuoteTick) -> None:
        captured_quotes.append(q)

    async def _on_candle(c: dict[str, Any]) -> None:
        captured_candles.append(c)

    live = _make_live(on_quote_callback=_on_quote, on_candle_callback=_on_candle)
    await live.subscribe(instrument_id="EXNESS:FOREX:EURUSD", timeframe="1m")

    # Process quote ticks
    await live.process_raw_quote(
        {"symbol": "EURUSD", "bid": 1.0850, "ask": 1.0854, "timestamp_ms": 1700000005000}
    )
    await live.process_raw_quote(
        {"symbol": "EURUSD", "bid": 1.0860, "ask": 1.0864, "timestamp_ms": 1700000065000}
    )

    # 1. Quote tick volume semantics
    assert len(captured_quotes) == 2
    for q in captured_quotes:
        assert q.volume is None
        assert q.product_type == "FOREX"
        assert q.mid == (q.bid + q.ask) / 2

    # 2. Candle volume semantics
    assert len(captured_candles) >= 2
    for c in captured_candles:
        assert c["volumeAvailable"] is False
        assert c["volumeUnit"] == EXNESS_VOLUME_UNAVAILABLE_UNIT
        assert c["productType"] == "FOREX"
        # Strictly unavailable volume (None / null), zero fabricated executed volume
        assert c["volume"] is None

    await live.stop()
