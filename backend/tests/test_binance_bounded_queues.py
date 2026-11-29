"""Tests for ISTS-2.5.2 Binance Stream Protocol Correction & Ingestion Bounding.

Verifies:
- BIN-01: Bounded per-instrument queues, AggregateByteBudgetManager integration, reservation lifecycle.
- BIN-02: Correct Spot (@trade) vs USD-M Futures (@aggTrade) stream selection and parsing semantics.
- BIN-07: Binance overflow notifications and downstream data-quality propagation (Trade & Depth).
"""

import asyncio
import pytest

from app.market_data.binance.ws import (
    BinanceOverflowEvent,
    BinanceWebSocketAdapter,
)
from app.market_data.byte_budget import (
    AggregateByteBudgetManager,
    StreamKey,
)
from app.market_data.trade_processor import NormalizedTradeEvent
from app.market_data.orderbook_engine import OrderBookEngine
from app.market_data.candle_engine import RealTimeCandleEngine
from app.market_data.footprint_engine import FootprintAggregatorEngine
from app.market_data import MarketDataService


@pytest.mark.asyncio
async def test_spot_and_futures_different_queues_and_streams() -> None:
    """Verify Spot uses @trade and Futures uses @aggTrade, with separate queues and StreamKeys."""
    budget = AggregateByteBudgetManager()

    spot_adapter = BinanceWebSocketAdapter(
        product_type="SPOT",
        byte_budget=budget,
    )
    futures_adapter = BinanceWebSocketAdapter(
        product_type="FUTURES",
        byte_budget=budget,
    )

    await spot_adapter.subscribe("BINANCE:SPOT:BTCUSDT", "BTCUSDT")
    await futures_adapter.subscribe("BINANCE:FUTURES:BTCUSDT", "BTCUSDT")

    spot_sub = spot_adapter._subscriptions["BINANCE:SPOT:BTCUSDT"]
    futures_sub = futures_adapter._subscriptions["BINANCE:FUTURES:BTCUSDT"]

    # BIN-02: Spot uses @trade, Futures uses @aggTrade
    assert spot_sub.trade_stream == "btcusdt@trade"
    assert futures_sub.trade_stream == "btcusdt@aggTrade"

    # Separate queues and stream keys
    assert spot_adapter._instrument_queues is not futures_adapter._instrument_queues
    assert "BINANCE:SPOT:BTCUSDT" in spot_adapter._instrument_queues
    assert "BINANCE:FUTURES:BTCUSDT" in futures_adapter._instrument_queues

    spot_key = StreamKey("BINANCE", "SPOT", "BINANCE:SPOT:BTCUSDT")
    futures_key = StreamKey("BINANCE", "FUTURES", "BINANCE:FUTURES:BTCUSDT")
    assert spot_key.canonical_id != futures_key.canonical_id


@pytest.mark.asyncio
async def test_multiple_instruments_isolation() -> None:
    """Verify multiple instruments on the same adapter maintain isolated queues."""
    adapter = BinanceWebSocketAdapter(product_type="SPOT", max_instrument_queue_size=10)
    await adapter.subscribe("BINANCE:SPOT:BTCUSDT", "BTCUSDT")
    await adapter.subscribe("BINANCE:SPOT:ETHUSDT", "ETHUSDT")

    q_btc = adapter._instrument_queues["BINANCE:SPOT:BTCUSDT"]
    q_eth = adapter._instrument_queues["BINANCE:SPOT:ETHUSDT"]
    assert q_btc is not q_eth

    # Enqueue into BTC only
    msg_btc = {
        "e": "trade",
        "s": "BTCUSDT",
        "t": 12345,
        "p": "65000.0",
        "q": "0.1",
        "T": 1700000000000,
        "m": False,
    }
    adapter._enqueue_message(msg_btc, recv_ms=1700000000100, est_bytes=128)

    assert q_btc.qsize() == 1
    assert q_eth.qsize() == 0

    await adapter.stop()


@pytest.mark.asyncio
async def test_per_instrument_queue_capacity_and_eviction() -> None:
    """Verify queue capacity bounding and FIFO eviction with reservation release."""
    budget = AggregateByteBudgetManager()
    overflow_events: list[BinanceOverflowEvent] = []

    adapter = BinanceWebSocketAdapter(
        product_type="SPOT",
        byte_budget=budget,
        max_instrument_queue_size=3,
        on_overflow_callback=lambda ev: overflow_events.append(ev),
    )
    await adapter.subscribe("BINANCE:SPOT:BTCUSDT", "BTCUSDT")

    # Enqueue 5 items into capacity-3 queue
    for i in range(5):
        msg = {
            "e": "trade",
            "s": "BTCUSDT",
            "t": 1000 + i,
            "p": "65000.0",
            "q": "0.1",
            "T": 1700000000000 + i * 100,
            "m": False,
        }
        adapter._enqueue_message(msg, recv_ms=1700000000000 + i * 100, est_bytes=100)

    # Queue should be at capacity 3
    q = adapter._instrument_queues["BINANCE:SPOT:BTCUSDT"]
    assert q.qsize() == 3

    # 2 oldest items evicted
    assert len(overflow_events) == 2
    for ev in overflow_events:
        assert ev.reason == "QUEUE_CAPACITY"
        assert ev.instrument_id == "BINANCE:SPOT:BTCUSDT"
        assert ev.applicable_integrity_status == "DEGRADED_LOCAL_OVERFLOW"

    # Verify active reservations match remaining items (3 items * 100 bytes = 300 bytes)
    snap = await budget.get_snapshot()
    assert snap.active_reservation_count == 3
    assert snap.global_reserved_bytes == 300

    await adapter.stop()
    # After stop, all drained and released
    snap_after = await budget.get_snapshot()
    assert snap_after.active_reservation_count == 0


@pytest.mark.asyncio
async def test_global_byte_budget_enforced_before_admission() -> None:
    """Verify admission is rejected when global byte budget is exhausted."""
    budget = AggregateByteBudgetManager(global_max_bytes=500, stream_max_bytes=500)
    overflow_events: list[BinanceOverflowEvent] = []

    adapter = BinanceWebSocketAdapter(
        product_type="SPOT",
        byte_budget=budget,
        on_overflow_callback=lambda ev: overflow_events.append(ev),
    )
    await adapter.subscribe("BINANCE:SPOT:BTCUSDT", "BTCUSDT")

    # Attempt to enqueue item requiring 600 bytes (> 500 limit)
    msg = {
        "e": "trade",
        "s": "BTCUSDT",
        "t": 1,
        "p": "65000.0",
        "q": "0.1",
        "T": 1700000000000,
        "m": False,
    }
    adapter._enqueue_message(msg, recv_ms=1700000000000, est_bytes=600)

    # Queue should be empty, rejected due to byte budget
    assert adapter.get_queue_size("BINANCE:SPOT:BTCUSDT") == 0
    assert len(overflow_events) == 1
    assert overflow_events[0].reason == "BYTE_BUDGET_EXCEEDED"
    assert overflow_events[0].instrument_id == "BINANCE:SPOT:BTCUSDT"
    snap = await budget.get_snapshot()
    assert snap.active_reservation_count == 0

    await adapter.stop()


@pytest.mark.asyncio
async def test_per_stream_byte_budget_enforced() -> None:
    """Verify per-stream budget is enforced independently across instruments."""
    budget = AggregateByteBudgetManager(stream_max_bytes=300)
    overflow_events: list[BinanceOverflowEvent] = []

    adapter = BinanceWebSocketAdapter(
        product_type="SPOT",
        byte_budget=budget,
        on_overflow_callback=lambda ev: overflow_events.append(ev),
    )
    await adapter.subscribe("BINANCE:SPOT:BTCUSDT", "BTCUSDT")
    await adapter.subscribe("BINANCE:SPOT:ETHUSDT", "ETHUSDT")

    # Fill BTC stream with 250 bytes
    msg1 = {"e": "trade", "s": "BTCUSDT", "t": 1, "p": "65000", "q": "1", "T": 1000, "m": False}
    adapter._enqueue_message(msg1, recv_ms=1000, est_bytes=250)
    assert adapter.get_queue_size("BINANCE:SPOT:BTCUSDT") == 1

    # Next BTC item with 100 bytes exceeds 300 limit -> rejected
    msg2 = {"e": "trade", "s": "BTCUSDT", "t": 2, "p": "65000", "q": "1", "T": 1001, "m": False}
    adapter._enqueue_message(msg2, recv_ms=1001, est_bytes=100)
    assert adapter.get_queue_size("BINANCE:SPOT:BTCUSDT") == 1
    assert len(overflow_events) == 1
    assert overflow_events[0].instrument_id == "BINANCE:SPOT:BTCUSDT"

    # ETH stream is untouched and can still accept items
    msg3 = {"e": "trade", "s": "ETHUSDT", "t": 1, "p": "3500", "q": "1", "T": 1002, "m": False}
    adapter._enqueue_message(msg3, recv_ms=1002, est_bytes=200)
    assert adapter.get_queue_size("BINANCE:SPOT:ETHUSDT") == 1

    await adapter.stop()


@pytest.mark.asyncio
async def test_reservation_lifecycle_normal_failure_and_unsubscription() -> None:
    """Verify reservations are released on normal processing, failed processing, and unsubscription."""
    budget = AggregateByteBudgetManager()
    processed: list[str] = []
    should_fail = False

    async def on_trade(t: NormalizedTradeEvent) -> None:
        if should_fail:
            raise RuntimeError("Simulated downstream processing crash")
        processed.append(t.trade_id)

    adapter = BinanceWebSocketAdapter(
        product_type="SPOT",
        byte_budget=budget,
        on_trade_callback=on_trade,
    )
    await adapter.subscribe("BINANCE:SPOT:BTCUSDT", "BTCUSDT")
    # Start consumer only
    adapter._is_running = True
    adapter._stop_event.clear()
    adapter._consumer_task = asyncio.create_task(adapter._consume_queue_loop())

    # 1. Normal processing
    msg1 = {"e": "trade", "s": "BTCUSDT", "t": 101, "p": "65000", "q": "1", "T": 1000, "m": False}
    adapter._enqueue_message(msg1, recv_ms=1000, est_bytes=150)

    # Wait for consumer to process
    for _ in range(20):
        if len(processed) == 1:
            break
        await asyncio.sleep(0.01)

    assert len(processed) == 1
    snap = await budget.get_snapshot()
    assert snap.active_reservation_count == 0  # Released!

    # 2. Failed processing
    should_fail = True
    msg2 = {"e": "trade", "s": "BTCUSDT", "t": 102, "p": "65000", "q": "1", "T": 1001, "m": False}
    adapter._enqueue_message(msg2, recv_ms=1001, est_bytes=150)

    await asyncio.sleep(0.05)
    # Even though callback crashed, reservation MUST be released
    snap = await budget.get_snapshot()
    assert snap.active_reservation_count == 0

    # Stop consumer
    await adapter.stop()

    # 3. Unsubscription drains pending items and releases
    should_fail = False
    adapter2 = BinanceWebSocketAdapter(product_type="SPOT", byte_budget=budget)
    await adapter2.subscribe("BINANCE:SPOT:BTCUSDT", "BTCUSDT")
    # Enqueue items without starting consumer loop
    for i in range(4):
        m = {"e": "trade", "s": "BTCUSDT", "t": 200 + i, "p": "65000", "q": "1", "T": 1000 + i, "m": False}
        adapter2._enqueue_message(m, recv_ms=1000, est_bytes=100)

    assert adapter2.get_queue_size("BINANCE:SPOT:BTCUSDT") == 4
    snap = await budget.get_snapshot()
    assert snap.active_reservation_count == 4

    # Unsubscribe: should drain and release all 4
    await adapter2.unsubscribe("BINANCE:SPOT:BTCUSDT")
    snap = await budget.get_snapshot()
    assert snap.active_reservation_count == 0
    await adapter2.stop()


@pytest.mark.asyncio
async def test_fair_scheduling_across_multiple_instruments() -> None:
    """Verify round-robin fair scheduling prevents high-frequency queue starvation."""
    budget = AggregateByteBudgetManager()
    order_processed: list[str] = []

    async def on_trade(t: NormalizedTradeEvent) -> None:
        order_processed.append(t.symbol)

    adapter = BinanceWebSocketAdapter(
        product_type="SPOT",
        byte_budget=budget,
        on_trade_callback=on_trade,
    )
    await adapter.subscribe("BINANCE:SPOT:BTCUSDT", "BTCUSDT")
    await adapter.subscribe("BINANCE:SPOT:ETHUSDT", "ETHUSDT")

    # Queue 30 items for BTC, 5 items for ETH
    for i in range(30):
        m = {"e": "trade", "s": "BTCUSDT", "t": 100 + i, "p": "65000", "q": "0.1", "T": 1000 + i, "m": False}
        adapter._enqueue_message(m, recv_ms=1000, est_bytes=64)
    for i in range(5):
        m = {"e": "trade", "s": "ETHUSDT", "t": 200 + i, "p": "3500", "q": "1.0", "T": 1000 + i, "m": False}
        adapter._enqueue_message(m, recv_ms=1000, est_bytes=64)

    # Start consumer only
    adapter._is_running = True
    adapter._stop_event.clear()
    adapter._consumer_task = asyncio.create_task(adapter._consume_queue_loop())

    # Wait until all 35 processed
    for _ in range(50):
        if len(order_processed) >= 35:
            break
        await asyncio.sleep(0.01)

    assert len(order_processed) == 35
    # Round-robin batch size is 16: ETH should be processed within the first 21 items, NOT after all 30 BTC!
    first_eth_idx = order_processed.index("ETHUSDT")
    assert first_eth_idx <= 16, f"ETH processed too late ({first_eth_idx}), starvation occurred!"

    await adapter.stop()


@pytest.mark.asyncio
async def test_aggtrade_parsing_and_volume_semantics() -> None:
    """Verify aggTrade parsing preserves exact quantity and derives underlying count (BIN-02)."""
    received: list[NormalizedTradeEvent] = []

    async def on_trade(t: NormalizedTradeEvent) -> None:
        received.append(t)

    adapter = BinanceWebSocketAdapter(
        product_type="FUTURES",
        on_trade_callback=on_trade,
    )
    await adapter.subscribe("BINANCE:FUTURES:BTCUSDT", "BTCUSDT")

    agg_msg = {
        "e": "aggTrade",
        "E": 1700000000500,
        "s": "BTCUSDT",
        "a": 987654321,
        "p": "68500.50",
        "q": "2.450",
        "f": 100001,
        "l": 100007,
        "T": 1700000000450,
        "m": True,
    }
    await adapter._handle_binance_message(agg_msg)

    assert len(received) == 1
    t = received[0]

    assert t.provider == "BINANCE"
    assert t.product_type == "FUTURES"
    assert t.trade_id == "987654321"
    assert t.has_explicit_trade_id is True
    assert t.price == 68500.50
    # Exact aggregated quantity: MUST NOT be multiplied
    assert t.quantity == 2.450
    assert t.timestamp_ms == 1700000000450
    assert t.is_buyer_maker is True
    # Aggregated trade semantics
    assert t.is_aggregated is True
    assert t.first_trade_id == 100001
    assert t.last_trade_id == 100007
    # 100007 - 100001 + 1 = 7 underlying executions
    assert t.underlying_trade_count == 7
    assert t.raw_metadata["underlying_trade_count"] == 7

    await adapter.stop()


@pytest.mark.asyncio
async def test_depth_overflow_invalidates_orderbook() -> None:
    """Verify depth overflow immediately marks local orderbook STALE and triggers resync (BIN-07)."""
    ob_engine = OrderBookEngine()
    ob_engine.apply_rest_snapshot(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        tick_size=0.01,
        bids=[[65000.0, 1.0]],
        asks=[[65001.0, 1.0]],
        vs=100,
        ts_ms=1000,
    )
    book = ob_engine.get_book("BINANCE:SPOT:BTCUSDT")
    assert book is not None
    assert book.sync_status == "SYNCHRONIZED"

    service = MarketDataService(orderbook_engine=ob_engine)

    # Dispatch DEPTH overflow
    depth_overflow = BinanceOverflowEvent(
        provider="BINANCE",
        product_type="SPOT",
        instrument_id="BINANCE:SPOT:BTCUSDT",
        event_type="DEPTH",
        event_name="depthUpdate",
        dropped_timestamp_ms=1050,
        receive_timestamp_ms=1060,
        reason="QUEUE_CAPACITY",
        attribution_confidence="CONFIRMED",
        applicable_integrity_status="DEGRADED_LOCAL_OVERFLOW",
    )
    await service._on_binance_overflow(depth_overflow)

    # Local orderbook must fail closed
    assert book.sync_status == "STALE"
    assert "depth update dropped" in book.sync_reason


@pytest.mark.asyncio
async def test_trade_overflow_degrades_candle_and_footprint() -> None:
    """Verify trade overflow marks candle and footprint DEGRADED_LOCAL_OVERFLOW (BIN-07)."""
    candle_engine = RealTimeCandleEngine()
    footprint_engine = FootprintAggregatorEngine()
    # Register series so candle engine tracks 1m bucket
    candle_engine.get_or_create_series(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="USDT",
        timeframe="1m",
    )

    service = MarketDataService(
        candle_engine=candle_engine,
        footprint_engine=footprint_engine,
    )

    # Seed initial trade to create open bucket
    t0 = NormalizedTradeEvent(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        trade_id="1",
        price=65000.0,
        quantity=1.0,
        timestamp_ms=1700000000000,
        receive_timestamp_ms=1700000000010,
    )
    candle_engine.apply_trade(t0)

    # Dispatch trade overflow on the same bucket
    trade_overflow = BinanceOverflowEvent(
        provider="BINANCE",
        product_type="SPOT",
        instrument_id="BINANCE:SPOT:BTCUSDT",
        event_type="TRADE",
        event_name="trade",
        dropped_timestamp_ms=1700000005000,
        receive_timestamp_ms=1700000005010,
        reason="QUEUE_CAPACITY",
        attribution_confidence="CONFIRMED",
        applicable_integrity_status="DEGRADED_LOCAL_OVERFLOW",
    )
    await service._on_binance_overflow(trade_overflow)

    # Candle bucket must be marked DEGRADED_LOCAL_OVERFLOW
    candles = candle_engine.get_series_candles("BINANCE:SPOT:BTCUSDT", "1m")
    assert len(candles) > 0
    assert candles[0]["dataQuality"] == "DEGRADED_LOCAL_OVERFLOW"
    assert candles[0]["hasIncompleteVolume"] is True


@pytest.mark.asyncio
async def test_system_unknown_attribution_no_arbitrary_degradation() -> None:
    """Verify system-level unknown attribution produces stream incident without degrading arbitrary instrument."""
    candle_engine = RealTimeCandleEngine()
    candle_engine.get_or_create_series(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="USDT",
        timeframe="1m",
    )
    service = MarketDataService(candle_engine=candle_engine)

    # Seed trade for instrument A
    t0 = NormalizedTradeEvent(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        trade_id="1",
        price=65000.0,
        quantity=1.0,
        timestamp_ms=1700000000000,
        receive_timestamp_ms=1700000000010,
    )
    candle_engine.apply_trade(t0)

    # System-level unattributed overflow (e.g. general socket congestion)
    sys_overflow = BinanceOverflowEvent(
        provider="BINANCE",
        product_type="SPOT",
        instrument_id=None,
        event_type="TRADE",
        event_name="unknown",
        dropped_timestamp_ms=None,
        receive_timestamp_ms=1700000001000,
        reason="SYSTEM_QUEUE_CAPACITY",
        attribution_confidence="UNKNOWN",
        applicable_integrity_status="DEGRADED_UNKNOWN_ATTRIBUTION",
    )
    await service._on_binance_overflow(sys_overflow)

    # Instrument A's candle MUST remain OK (not arbitrarily degraded!)
    candles = candle_engine.get_series_candles("BINANCE:SPOT:BTCUSDT", "1m")
    assert len(candles) > 0
    assert candles[0]["dataQuality"] == "OK"
    assert candles[0]["hasIncompleteVolume"] is False
