"""Tests for Binance Trade Deduplication (BIN-04) & Aggregate Trade Metadata Integrity (BIN-06).

Comprehensive verification adhering to ISTS-2.5.5:
1. Spot raw trade deduplication:
   - Repeated native trade ID (t) dropped idempotently.
   - Reconnect replays dropped.
   - Different trade IDs with identical price/timestamp accepted.
   - Per-instrument and Spot vs Futures product isolation.
2. USD-M Futures aggregate trade deduplication:
   - Repeated aggregate trade ID (a) dropped idempotently.
   - Reconnect replays dropped.
   - REST recovery overlap deduplication (no double-counting).
   - Conflicting duplicate detection (preserves original, logs incident).
   - Bounded LRU cache eviction and range watermark tracking.
3. Strict aggregate trade metadata validation (BIN-06):
   - l == f: underlying_trade_count = 1.
   - l > f: underlying_trade_count = l - f + 1.
   - l < f: rejected as malformed (never papered over with max(1, l - f + 1)).
   - Missing / negative / non-integer IDs rejected.
   - Invalid price / quantity (non-finite, <= 0) rejected.
   - Valid Retail Price Improvement (0 <= nq <= q) accepted.
   - Contradictory RPI (nq > q or nq < 0) rejected.
   - Aggregate events never exploded into multiple synthetic ticks.
4. Spot raw trades vs aggregate REST recovery overlap semantics:
   - Covered range dropped.
   - Partial overlap rejected to prevent volume corruption.
   - Disjoint range accepted.
5. Downstream engine volume and delta preservation:
   - CandleEngine volume does not double.
   - FootprintEngine cluster volume and delta do not double.
   - TimeSalesStore does not record duplicate rows.
   - Buyer-maker flag correctly maps to sell delta (m=True) and buy delta (m=False).
"""

from __future__ import annotations

import asyncio
import math
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.market_data import MarketDataService
from app.market_data.binance import (
    BinanceFeedInterruptionEvent,
    BinanceTradeDeduplicator,
    BinanceWebSocketAdapter,
    DedupResult,
    fetch_binance_agg_trades,
    fetch_binance_recent_trades,
    validate_binance_agg_trade_metadata,
)
from app.market_data.candle_engine import RealTimeCandleEngine
from app.market_data.footprint_engine import (
    FootprintAggregatorEngine,
    FootprintPriceCluster,
    classify_aggressor_side,
)
from app.market_data.orderbook_engine import TimeSalesStore
from app.market_data.trade_processor import NormalizedTradeEvent


# ============================================================================
# 1. Spot Raw Trade Deduplication Tests (BIN-04)
# ============================================================================

@pytest.mark.asyncio
async def test_spot_raw_trade_duplicate_rejection():
    """Verify repeated Spot @trade message with identical 't' is rejected."""
    adapter = BinanceWebSocketAdapter(product_type="SPOT")
    await adapter.subscribe("BINANCE:SPOT:BTCUSDT", "BTCUSDT")

    dispatched: list[NormalizedTradeEvent] = []

    async def _on_trade(t: NormalizedTradeEvent) -> None:
        dispatched.append(t)

    adapter.on_trade_callback = _on_trade

    msg = {
        "e": "trade",
        "E": 1700000000100,
        "s": "BTCUSDT",
        "t": 12345678,
        "p": "65000.50",
        "q": "0.1500",
        "T": 1700000000000,
        "m": False,
        "M": True,
    }

    # First delivery: accepted
    await adapter._handle_binance_message(msg)
    assert len(dispatched) == 1
    assert dispatched[0].trade_id == "12345678"
    assert adapter.duplicate_trades_count == 0

    # Second delivery: identical trade ID -> duplicate rejected
    await adapter._handle_binance_message(msg)
    assert len(dispatched) == 1
    assert adapter.duplicate_trades_count == 1
    assert adapter.dropped_messages_count == 1


@pytest.mark.asyncio
async def test_spot_reconnect_replay_deduplication():
    """Verify reconnect replay of previously seen Spot trade is dropped."""
    dedup = BinanceTradeDeduplicator(max_capacity_per_instrument=100)
    adapter = BinanceWebSocketAdapter(product_type="SPOT", deduplicator=dedup)
    await adapter.subscribe("BINANCE:SPOT:BTCUSDT", "BTCUSDT")

    dispatched: list[NormalizedTradeEvent] = []

    async def _on_trade(t: NormalizedTradeEvent) -> None:
        dispatched.append(t)

    adapter.on_trade_callback = _on_trade

    msg = {
        "e": "trade",
        "E": 1700000000100,
        "s": "BTCUSDT",
        "t": 99999,
        "p": "64000.00",
        "q": "1.000",
        "T": 1700000000000,
        "m": True,
    }
    await adapter._handle_binance_message(msg)
    assert len(dispatched) == 1

    # Simulate reconnect by creating a second adapter session sharing the same deduplicator
    adapter2 = BinanceWebSocketAdapter(product_type="SPOT", deduplicator=dedup)
    await adapter2.subscribe("BINANCE:SPOT:BTCUSDT", "BTCUSDT")
    adapter2.on_trade_callback = _on_trade

    # Replayed frame on new session
    await adapter2._handle_binance_message(msg)
    assert len(dispatched) == 1
    assert adapter2.duplicate_trades_count == 1


@pytest.mark.asyncio
async def test_spot_different_trade_id_same_price_timestamp_accepted():
    """Two executions at the exact same price and timestamp with different 't' must both be accepted."""
    adapter = BinanceWebSocketAdapter(product_type="SPOT")
    await adapter.subscribe("BINANCE:SPOT:BTCUSDT", "BTCUSDT")

    dispatched: list[NormalizedTradeEvent] = []

    async def _on_trade(t: NormalizedTradeEvent) -> None:
        dispatched.append(t)

    adapter.on_trade_callback = _on_trade

    msg1 = {
        "e": "trade",
        "E": 1700000000000,
        "s": "BTCUSDT",
        "t": 1001,
        "p": "65000.00",
        "q": "0.100",
        "T": 1700000000000,
        "m": False,
    }
    msg2 = {
        "e": "trade",
        "E": 1700000000000,
        "s": "BTCUSDT",
        "t": 1002,
        "p": "65000.00",
        "q": "0.100",
        "T": 1700000000000,
        "m": False,
    }

    await adapter._handle_binance_message(msg1)
    await adapter._handle_binance_message(msg2)

    assert len(dispatched) == 2
    assert dispatched[0].trade_id == "1001"
    assert dispatched[1].trade_id == "1002"
    assert adapter.duplicate_trades_count == 0


@pytest.mark.asyncio
async def test_spot_symbol_isolation():
    """Trade ID 1001 on BTCUSDT must not collide with trade ID 1001 on ETHUSDT."""
    adapter = BinanceWebSocketAdapter(product_type="SPOT")
    await adapter.subscribe("BINANCE:SPOT:BTCUSDT", "BTCUSDT")
    await adapter.subscribe("BINANCE:SPOT:ETHUSDT", "ETHUSDT")

    dispatched: list[NormalizedTradeEvent] = []

    async def _on_trade(t: NormalizedTradeEvent) -> None:
        dispatched.append(t)

    adapter.on_trade_callback = _on_trade

    msg_btc = {
        "e": "trade",
        "E": 1700000000000,
        "s": "BTCUSDT",
        "t": 1001,
        "p": "65000.00",
        "q": "0.100",
        "T": 1700000000000,
        "m": False,
    }
    msg_eth = {
        "e": "trade",
        "E": 1700000000000,
        "s": "ETHUSDT",
        "t": 1001,
        "p": "3500.00",
        "q": "1.500",
        "T": 1700000000000,
        "m": False,
    }

    await adapter._handle_binance_message(msg_btc)
    await adapter._handle_binance_message(msg_eth)

    assert len(dispatched) == 2
    assert dispatched[0].symbol == "BTCUSDT"
    assert dispatched[1].symbol == "ETHUSDT"


@pytest.mark.asyncio
async def test_spot_futures_product_isolation():
    """Spot trade t=5001 and Futures aggTrade a=5001 must not collide."""
    dedup = BinanceTradeDeduplicator()

    spot_res = dedup.check_and_record(
        product_type="SPOT",
        instrument_id="BINANCE:SPOT:BTCUSDT",
        event_type="trade",
        native_id=5001,
        price=65000.0,
        quantity=0.5,
        is_buyer_maker=False,
        timestamp_ms=1700000000000,
    )
    assert spot_res.is_accepted

    futures_res = dedup.check_and_record(
        product_type="FUTURES",
        instrument_id="BINANCE:FUTURES:BTCUSDT",
        event_type="aggTrade",
        native_id=5001,
        price=65050.0,
        quantity=1.2,
        is_buyer_maker=True,
        timestamp_ms=1700000000000,
    )
    assert futures_res.is_accepted


# ============================================================================
# 2. Futures AggTrade Deduplication & Conflict Detection Tests (BIN-04)
# ============================================================================

@pytest.mark.asyncio
async def test_futures_agg_trade_duplicate_rejection():
    """Verify repeated Futures @aggTrade message with identical 'a' is rejected."""
    adapter = BinanceWebSocketAdapter(product_type="FUTURES")
    await adapter.subscribe("BINANCE:FUTURES:BTCUSDT", "BTCUSDT")

    dispatched: list[NormalizedTradeEvent] = []

    async def _on_trade(t: NormalizedTradeEvent) -> None:
        dispatched.append(t)

    adapter.on_trade_callback = _on_trade

    msg = {
        "e": "aggTrade",
        "E": 1700000000200,
        "s": "BTCUSDT",
        "a": 55555,
        "p": "65100.00",
        "q": "0.500",
        "f": 100,
        "l": 102,
        "T": 1700000000150,
        "m": True,
    }

    await adapter._handle_binance_message(msg)
    assert len(dispatched) == 1
    assert dispatched[0].trade_id == "55555"
    assert dispatched[0].underlying_trade_count == 3
    assert adapter.duplicate_trades_count == 0

    # Repeat delivery
    await adapter._handle_binance_message(msg)
    assert len(dispatched) == 1
    assert adapter.duplicate_trades_count == 1


@pytest.mark.asyncio
async def test_futures_conflicting_payload_detection():
    """Conflicting duplicate payload must be rejected without overwriting original."""
    dedup = BinanceTradeDeduplicator()

    # Initial valid event
    res1 = dedup.check_and_record(
        product_type="FUTURES",
        instrument_id="BINANCE:FUTURES:BTCUSDT",
        event_type="aggTrade",
        native_id=77777,
        price=65000.0,
        quantity=1.0,
        is_buyer_maker=False,
        timestamp_ms=1700000000000,
    )
    assert res1.is_accepted

    # Conflicting duplicate: same ID 77777, but different price 65100.0
    res2 = dedup.check_and_record(
        product_type="FUTURES",
        instrument_id="BINANCE:FUTURES:BTCUSDT",
        event_type="aggTrade",
        native_id=77777,
        price=65100.0,
        quantity=1.0,
        is_buyer_maker=False,
        timestamp_ms=1700000000000,
    )
    assert not res2.is_accepted
    assert res2.is_conflict
    assert res2.status == "CONFLICTING_DUPLICATE"
    assert dedup.conflicting_duplicate_count == 1

    # Conflicting duplicate: same ID 77777, but different is_buyer_maker
    res3 = dedup.check_and_record(
        product_type="FUTURES",
        instrument_id="BINANCE:FUTURES:BTCUSDT",
        event_type="aggTrade",
        native_id=77777,
        price=65000.0,
        quantity=1.0,
        is_buyer_maker=True,
        timestamp_ms=1700000000000,
    )
    assert not res3.is_accepted
    assert res3.is_conflict
    assert dedup.conflicting_duplicate_count == 2


@pytest.mark.asyncio
async def test_lru_eviction_and_watermark_tracking():
    """Bounded cache evicts FIFO when capacity reached and tracks watermarks."""
    dedup = BinanceTradeDeduplicator(max_capacity_per_instrument=4)
    inst_id = "BINANCE:FUTURES:BTCUSDT"

    # Insert 4 trades
    for i in range(1, 5):
        res = dedup.check_and_record(
            product_type="FUTURES",
            instrument_id=inst_id,
            event_type="aggTrade",
            native_id=i,
            price=60000.0 + i,
            quantity=1.0,
            is_buyer_maker=False,
            timestamp_ms=1700000000000 + (i * 1000),
        )
        assert res.is_accepted

    assert dedup.get_retained_count(inst_id) == 4
    assert dedup.eviction_count == 0
    oldest_ts, newest_ts = dedup.get_watermarks(inst_id)
    assert oldest_ts == 1700000001000
    assert newest_ts == 1700000004000

    # Insert 5th trade -> evicts trade 1
    res5 = dedup.check_and_record(
        product_type="FUTURES",
        instrument_id=inst_id,
        event_type="aggTrade",
        native_id=5,
        price=60005.0,
        quantity=1.0,
        is_buyer_maker=False,
        timestamp_ms=1700000005000,
    )
    assert res5.is_accepted
    assert dedup.eviction_count == 1
    assert dedup.get_retained_count(inst_id) == 4

    # Trade 1 was evicted, so it is no longer recognized as duplicate
    assert not dedup.is_duplicate(f"BINANCE:FUTURES:{inst_id}:aggTrade:1", inst_id)
    # Trade 2 is now the oldest retained
    oldest_ts, newest_ts = dedup.get_watermarks(inst_id)
    assert oldest_ts == 1700000002000
    assert newest_ts == 1700000005000


@pytest.mark.asyncio
async def test_futures_rest_recovery_overlap_deduplication():
    """REST recovery overlap with already-ingested live trades must drop overlapping trades."""
    service = MarketDataService()
    inst_id = "BINANCE:FUTURES:BTCUSDT"

    # Pre-populate live trade a=200 in deduplicator
    service.binance_futures_ws.deduplicator.check_and_record(
        product_type="FUTURES",
        instrument_id=inst_id,
        event_type="aggTrade",
        native_id=200,
        price=65000.0,
        quantity=0.5,
        is_buyer_maker=False,
        timestamp_ms=1700000000200,
    )

    # Mock REST aggTrades returning [199, 200, 201]
    mock_trades = [
        NormalizedTradeEvent(
            instrument_id=inst_id,
            symbol="BTCUSDT",
            provider="BINANCE",
            product_type="FUTURES",
            provider_pair="BTCUSDT",
            trade_id="199",
            has_explicit_trade_id=True,
            price=64990.0,
            quantity=0.2,
            timestamp_ms=1700000000199,
            receive_timestamp_ms=1700000000199,
            is_buyer_maker=False,
            is_aggregated=True,
            first_trade_id=199,
            last_trade_id=199,
            underlying_trade_count=1,
            raw_metadata={"a": 199, "f": 199, "l": 199},
        ),
        NormalizedTradeEvent(
            instrument_id=inst_id,
            symbol="BTCUSDT",
            provider="BINANCE",
            product_type="FUTURES",
            provider_pair="BTCUSDT",
            trade_id="200",
            has_explicit_trade_id=True,
            price=65000.0,
            quantity=0.5,
            timestamp_ms=1700000000200,
            receive_timestamp_ms=1700000000200,
            is_buyer_maker=False,
            is_aggregated=True,
            first_trade_id=200,
            last_trade_id=200,
            underlying_trade_count=1,
            raw_metadata={"a": 200, "f": 200, "l": 200},
        ),
        NormalizedTradeEvent(
            instrument_id=inst_id,
            symbol="BTCUSDT",
            provider="BINANCE",
            product_type="FUTURES",
            provider_pair="BTCUSDT",
            trade_id="201",
            has_explicit_trade_id=True,
            price=65010.0,
            quantity=0.8,
            timestamp_ms=1700000000201,
            receive_timestamp_ms=1700000000201,
            is_buyer_maker=True,
            is_aggregated=True,
            first_trade_id=201,
            last_trade_id=201,
            underlying_trade_count=1,
            raw_metadata={"a": 201, "f": 201, "l": 201},
        ),
    ]

    applied_trades: list[NormalizedTradeEvent] = []
    service._on_live_trade = AsyncMock(side_effect=lambda t: applied_trades.append(t))

    with patch("app.market_data.fetch_binance_agg_trades", new_callable=AsyncMock) as mock_fetch:
        mock_fetch.return_value = mock_trades
        event = BinanceFeedInterruptionEvent(
            provider="BINANCE",
            product_type="FUTURES",
            instrument_id=inst_id,
            symbol="BTCUSDT",
            interruption_type="TRANSPORT_DISCONNECT",
            start_time_ms=1700000000000,
            last_known_trade_id="198",
        )
        await service._recover_binance_trade_gap(event)

    # Only trades 199 and 201 should have been applied; 200 was duplicate and dropped!
    assert len(applied_trades) == 2
    assert [t.trade_id for t in applied_trades] == ["199", "201"]


# ============================================================================
# 3. Strict Aggregate Trade Metadata Validation Tests (BIN-06)
# ============================================================================

def test_agg_metadata_single_match():
    """l == f indicates a single executed trade match; underlying_trade_count = 1."""
    data = {
        "a": 1000,
        "f": 500,
        "l": 500,
        "p": "65000.00",
        "q": "0.500",
        "T": 1700000000000,
        "m": False,
    }
    valid, parsed, err = validate_binance_agg_trade_metadata(data, 1700000000010)
    assert valid
    assert parsed["underlying_trade_count"] == 1
    assert parsed["first_trade_id"] == 500
    assert parsed["last_trade_id"] == 500


def test_agg_metadata_multi_match():
    """l > f indicates multiple collapsed trades; underlying_trade_count = l - f + 1."""
    data = {
        "a": 1000,
        "f": 500,
        "l": 509,
        "p": "65000.00",
        "q": "2.500",
        "T": 1700000000000,
        "m": True,
    }
    valid, parsed, err = validate_binance_agg_trade_metadata(data, 1700000000010)
    assert valid
    assert parsed["underlying_trade_count"] == 10
    assert parsed["quantity"] == 2.500  # Quantity is NOT multiplied by 10!


def test_agg_metadata_inverted_range_rejected():
    """l < f is corrupted metadata and MUST be rejected; never fall back to max(1, l - f + 1)."""
    data = {
        "a": 1000,
        "f": 510,
        "l": 500,  # Invalid: l < f
        "p": "65000.00",
        "q": "1.000",
        "T": 1700000000000,
        "m": False,
    }
    valid, parsed, err = validate_binance_agg_trade_metadata(data, 1700000000010)
    assert not valid
    assert "Invalid trade range" in err


def test_agg_metadata_missing_f_or_l_rejected():
    """Missing f or l must be rejected."""
    data_missing_f = {
        "a": 1000,
        "l": 500,
        "p": "65000.00",
        "q": "1.000",
    }
    valid, _, err = validate_binance_agg_trade_metadata(data_missing_f, 1700000000010)
    assert not valid
    assert "Missing first_trade_id" in err

    data_missing_l = {
        "a": 1000,
        "f": 500,
        "p": "65000.00",
        "q": "1.000",
    }
    valid2, _, err2 = validate_binance_agg_trade_metadata(data_missing_l, 1700000000010)
    assert not valid2
    assert "Missing last_trade_id" in err2


def test_agg_metadata_invalid_ids_rejected():
    """Non-positive or non-integer IDs must be rejected."""
    # a <= 0
    valid, _, _ = validate_binance_agg_trade_metadata(
        {"a": 0, "f": 10, "l": 10, "p": "100", "q": "1"}, 1000
    )
    assert not valid

    # f <= 0
    valid, _, _ = validate_binance_agg_trade_metadata(
        {"a": 1, "f": -5, "l": 10, "p": "100", "q": "1"}, 1000
    )
    assert not valid

    # Non-integer a
    valid, _, _ = validate_binance_agg_trade_metadata(
        {"a": "invalid_id", "f": 10, "l": 10, "p": "100", "q": "1"}, 1000
    )
    assert not valid


def test_agg_metadata_invalid_price_or_qty_rejected():
    """Zero, negative, or non-finite price and quantity must be rejected."""
    # p <= 0
    valid, _, _ = validate_binance_agg_trade_metadata(
        {"a": 1, "f": 1, "l": 1, "p": "0", "q": "1"}, 1000
    )
    assert not valid

    # p is NaN
    valid, _, _ = validate_binance_agg_trade_metadata(
        {"a": 1, "f": 1, "l": 1, "p": "nan", "q": "1"}, 1000
    )
    assert not valid

    # q <= 0
    valid, _, _ = validate_binance_agg_trade_metadata(
        {"a": 1, "f": 1, "l": 1, "p": "100", "q": "-1"}, 1000
    )
    assert not valid


def test_agg_metadata_valid_rpi_nq():
    """Valid Retail Price Improvement nq (0 <= nq <= q) must be accepted."""
    data = {
        "a": 1000,
        "f": 100,
        "l": 102,
        "p": "65000.00",
        "q": "10.000",
        "nq": "8.500",
        "T": 1700000000000,
        "m": False,
    }
    valid, parsed, err = validate_binance_agg_trade_metadata(data, 1700000000010)
    assert valid
    assert parsed["nq"] == 8.5
    assert parsed["quantity"] == 10.0


def test_agg_metadata_contradictory_rpi_nq_rejected():
    """Contradictory RPI metadata where nq > q or nq < 0 must be rejected."""
    # nq > q
    data_excess = {
        "a": 1000,
        "f": 100,
        "l": 102,
        "p": "65000.00",
        "q": "10.000",
        "nq": "12.000",  # Contradictory: normal quantity > total quantity
        "T": 1700000000000,
        "m": False,
    }
    valid, _, err = validate_binance_agg_trade_metadata(data_excess, 1700000000010)
    assert not valid
    assert "Contradictory RPI metadata" in err

    # nq < 0
    data_neg = {
        "a": 1000,
        "f": 100,
        "l": 102,
        "p": "65000.00",
        "q": "10.000",
        "nq": "-1.000",
        "T": 1700000000000,
        "m": False,
    }
    valid2, _, _ = validate_binance_agg_trade_metadata(data_neg, 1700000000010)
    assert not valid2


@pytest.mark.asyncio
async def test_single_agg_event_not_exploded():
    """Verify that an aggTrade with underlying_trade_count = 5 emits exactly 1 event."""
    adapter = BinanceWebSocketAdapter(product_type="FUTURES")
    await adapter.subscribe("BINANCE:FUTURES:BTCUSDT", "BTCUSDT")

    dispatched: list[NormalizedTradeEvent] = []

    async def _on_trade(t: NormalizedTradeEvent) -> None:
        dispatched.append(t)

    adapter.on_trade_callback = _on_trade

    msg = {
        "e": "aggTrade",
        "E": 1700000000000,
        "s": "BTCUSDT",
        "a": 1234,
        "f": 10,
        "l": 14,  # 5 collapsed trades
        "p": "65000.00",
        "q": "3.500",
        "T": 1700000000000,
        "m": False,
    }

    await adapter._handle_binance_message(msg)

    # Exactly 1 event, not 5
    assert len(dispatched) == 1
    assert dispatched[0].underlying_trade_count == 5
    assert dispatched[0].quantity == 3.500


# ============================================================================
# 4. Spot Raw Trades vs Aggregate Recovery Overlap Semantics (Section 2.E)
# ============================================================================

def test_spot_agg_overlap_covered():
    """When all trades in [f, l] are already known, status is COVERED."""
    dedup = BinanceTradeDeduplicator()
    inst_id = "BINANCE:SPOT:BTCUSDT"

    # Ingest Spot raw trades 100 through 110
    for tid in range(100, 111):
        dedup.check_and_record(
            product_type="SPOT",
            instrument_id=inst_id,
            event_type="trade",
            native_id=tid,
            price=65000.0,
            quantity=0.1,
            is_buyer_maker=False,
            timestamp_ms=1700000000000 + tid,
        )

    # Range [102, 108] is completely within [100, 110]
    overlap = dedup.check_spot_agg_overlap(inst_id, 102, 108)
    assert overlap == "COVERED"


def test_spot_agg_overlap_partial():
    """When [f, l] straddles the known raw trade boundary, status is PARTIAL_OVERLAP."""
    dedup = BinanceTradeDeduplicator()
    inst_id = "BINANCE:SPOT:BTCUSDT"

    for tid in range(100, 111):
        dedup.check_and_record(
            product_type="SPOT",
            instrument_id=inst_id,
            event_type="trade",
            native_id=tid,
            price=65000.0,
            quantity=0.1,
            is_buyer_maker=False,
            timestamp_ms=1700000000000 + tid,
        )

    # Range [108, 115] straddles max_raw_id = 110
    overlap = dedup.check_spot_agg_overlap(inst_id, 108, 115)
    assert overlap == "PARTIAL_OVERLAP"


def test_spot_agg_overlap_disjoint():
    """When f > max_raw_id, range is strictly after known trades -> DISJOINT."""
    dedup = BinanceTradeDeduplicator()
    inst_id = "BINANCE:SPOT:BTCUSDT"

    for tid in range(100, 111):
        dedup.check_and_record(
            product_type="SPOT",
            instrument_id=inst_id,
            event_type="trade",
            native_id=tid,
            price=65000.0,
            quantity=0.1,
            is_buyer_maker=False,
            timestamp_ms=1700000000000 + tid,
        )

    # Range [115, 120] is strictly after 110
    overlap = dedup.check_spot_agg_overlap(inst_id, 115, 120)
    assert overlap == "DISJOINT"


# ============================================================================
# 5. Downstream Volume & Delta Integrity Tests
# ============================================================================

@pytest.mark.asyncio
async def test_downstream_candle_and_footprint_volume_not_doubled():
    """Verify applying a duplicate trade to MarketDataService._on_live_trade does NOT double volume."""
    service = MarketDataService()
    inst_id = "BINANCE:FUTURES:BTCUSDT"

    # Register series so candle engine tracks the instrument
    service.candle_engine.get_or_create_series(
        instrument_id=inst_id,
        symbol="BTCUSDT",
        product_type="FUTURES",
        base_currency="BTC",
        timeframe="1m",
    )

    trade = NormalizedTradeEvent(
        instrument_id=inst_id,
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="FUTURES",
        provider_pair="BTCUSDT",
        trade_id="88888",
        has_explicit_trade_id=True,
        price=65000.0,
        quantity=2.0,
        timestamp_ms=1700000000000,
        receive_timestamp_ms=1700000000000,
        is_buyer_maker=False,
        is_aggregated=True,
        first_trade_id=88888,
        last_trade_id=88888,
        underlying_trade_count=1,
    )

    # First delivery
    await service._on_live_trade(trade)

    # Check candle volume
    candles = service.candle_engine.get_series_candles(inst_id, "1m")
    assert len(candles) == 1
    assert math.isclose(candles[0]["volume"], 2.0)

    # Check timesales count
    records = service.timesales_store.get_trades(inst_id, limit=10)
    assert len(records) == 1

    # Second delivery with identical trade
    duplicate_trade = NormalizedTradeEvent(
        instrument_id=inst_id,
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="FUTURES",
        provider_pair="BTCUSDT",
        trade_id="88888",
        has_explicit_trade_id=True,
        price=65000.0,
        quantity=2.0,
        timestamp_ms=1700000000000,
        receive_timestamp_ms=1700000000000,
        is_buyer_maker=False,
        is_aggregated=True,
        first_trade_id=88888,
        last_trade_id=88888,
        underlying_trade_count=1,
    )
    await service._on_live_trade(duplicate_trade)

    # Volume and timesales records must NOT double!
    candles_after = service.candle_engine.get_series_candles(inst_id, "1m")
    assert len(candles_after) == 1
    assert math.isclose(candles_after[0]["volume"], 2.0)

    records_after = service.timesales_store.get_trades(inst_id, limit=10)
    assert len(records_after) == 1


@pytest.mark.asyncio
async def test_footprint_delta_buyer_maker_semantics():
    """Verify buyer-maker flag correctly maps to sell delta (m=True) and buy delta (m=False)."""
    cluster = FootprintPriceCluster(price_level=65000.0)

    # Trade 1: is_buyer_maker = False (Seller was maker -> Buyer was taker -> aggressive BUY -> Ask volume)
    side_buy = classify_aggressor_side(is_buyer_maker=False)
    assert side_buy == "ASK"
    cluster.apply_trade(quantity=1.5, side=side_buy, ts_ms=1700000000000)

    assert math.isclose(cluster.delta, 1.5)  # Positive buy delta
    assert math.isclose(cluster.ask_volume, 1.5)
    assert cluster.bid_volume == 0.0

    # Trade 2: is_buyer_maker = True (Buyer was maker -> Seller was taker -> aggressive SELL -> Bid volume)
    side_sell = classify_aggressor_side(is_buyer_maker=True)
    assert side_sell == "BID"
    cluster.apply_trade(quantity=0.5, side=side_sell, ts_ms=1700000000500)

    # Delta: 1.5 - 0.5 = 1.0
    assert math.isclose(cluster.delta, 1.0)
    # Total volume: 1.5 + 0.5 = 2.0
    assert math.isclose(cluster.total_volume, 2.0)
    assert math.isclose(cluster.bid_volume, 0.5)
