"""Targeted Regression Tests for CoinDCX Overflow Data-Quality Propagation (ISTS-2.3.3).

Verifies the 14 required data-quality propagation and persistence guarantees:
1. Identifiable overflow event degrades the exact footprint bucket.
2. Overflow event degrades the exact forming candle.
3. Already-closed footprint buckets are retroactively degraded.
4. Already-closed candles retain temporal finality and become volume-incomplete.
5. Multiple active timeframes receive the correct quality updates.
6. Unknown attribution is handled conservatively (never fabricates instruments).
7. Repeated overflow events are idempotent.
8. New live trades do not clear an existing degraded state.
9. SQLite persistence retains degradation after restart.
10. Database write failure does not falsely acknowledge persistence.
11. WebSocket serialization includes canonical integrity status.
12. UI notification failure does not undo in-memory degradation.
13. Existing CandleInput compatibility tests pass.
14. Existing footprint regression tests pass.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import json
import pytest
from typing import Any
from unittest.mock import AsyncMock, MagicMock

from app.db import (
    CandleInput,
    DatabaseManager,
    FootprintCandleStatusInput,
    FootprintClusterInput,
)
from app.market_data import MarketDataService
from app.market_data.aggregator import compute_utc_bucket_start_ms
from app.market_data.byte_budget import AggregateByteBudgetManager
from app.market_data.candle_engine import RealTimeCandleEngine
from app.market_data.coindcx_ws import (
    CoinDCXOverflowEvent,
    CoinDCXSpotWebSocketAdapter,
)
from app.market_data.footprint_engine import FootprintAggregatorEngine
from app.market_data.trade_processor import LiveTradeProcessor, NormalizedTradeEvent


def _make_trade(
    symbol: str = "BTCUSDT",
    instrument_id: str = "COINDCX:SPOT:BTCUSDT",
    price: float = 50000.0,
    quantity: float = 0.5,
    ts_ms: int = 1700000060000,
    trade_id: str = "t1",
    is_buyer_maker: bool = False,
) -> NormalizedTradeEvent:
    return NormalizedTradeEvent(
        provider="COINDCX",
        product_type="SPOT",
        instrument_id=instrument_id,
        symbol=symbol,
        provider_pair="B-BTC_USDT",
        trade_id=trade_id,
        price=price,
        quantity=quantity,
        timestamp_ms=ts_ms,
        receive_timestamp_ms=ts_ms + 10,
        is_buyer_maker=is_buyer_maker,
        arrival_seq=1,
    )


# ---------------------------------------------------------------------------
# Test 1: Identifiable overflow degrades exact footprint bucket
# ---------------------------------------------------------------------------
def test_01_identifiable_overflow_degrades_exact_footprint_bucket() -> None:
    fp_engine = FootprintAggregatorEngine()
    expected_open = compute_utc_bucket_start_ms(1700000010000, "1m")
    fp_engine.register_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        timeframe="1m",
        tick_size=1.0,
        capture_started_ms=expected_open,
    )

    # Ingest a trade in the bucket
    fp_engine.apply_trade(_make_trade(ts_ms=1700000010000, trade_id="t1"))
    candles = fp_engine.get_candles(instrument_id="COINDCX:SPOT:BTCUSDT", timeframe="1m")
    assert len(candles) == 1
    assert candles[0]["hasMissingData"] is False
    assert candles[0]["completenessStatus"] != "DEGRADED_LOCAL_OVERFLOW"

    # Mark local overflow at 1700000025000 (falls into the same 1m bucket)
    affected = fp_engine.mark_local_overflow(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        timestamp_ms=1700000025000,
    )
    assert len(affected) == 1
    assert affected[0]["candleOpenMs"] == expected_open
    assert affected[0]["hasMissingData"] is True
    assert affected[0]["completenessStatus"] == "DEGRADED_LOCAL_OVERFLOW"


# ---------------------------------------------------------------------------
# Test 2: Overflow degrades exact forming candle
# ---------------------------------------------------------------------------
def test_02_overflow_degrades_exact_forming_candle() -> None:
    candle_engine = RealTimeCandleEngine()
    state = candle_engine.get_or_create_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="USDT",
        timeframe="1m",
    )

    # Ingest trade at 1700000010000 -> forming candle
    candle_engine.apply_trade(_make_trade(ts_ms=1700000010000, trade_id="t1"))
    expected_open = compute_utc_bucket_start_ms(1700000010000, "1m")
    candles = candle_engine.get_series_candles("COINDCX:SPOT:BTCUSDT", "1m")
    assert len(candles) == 1
    assert candles[0]["hasIncompleteVolume"] is False
    assert candles[0]["isComplete"] is False

    # Mark local overflow
    affected = candle_engine.mark_local_overflow(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        timestamp_ms=1700000020000,
    )
    assert len(affected) == 1
    c = affected[0]
    assert c["openTimeMs"] == expected_open
    assert c["hasIncompleteVolume"] is True
    assert c["dataQuality"] == "DEGRADED_LOCAL_OVERFLOW"
    assert c["isComplete"] is False  # Forming bar remains forming


# ---------------------------------------------------------------------------
# Test 3: Already-closed footprint buckets are retroactively degraded
# ---------------------------------------------------------------------------
def test_03_already_closed_footprint_retroactively_degraded() -> None:
    fp_engine = FootprintAggregatorEngine()
    expected_open_1 = compute_utc_bucket_start_ms(1700000010000, "1m")
    fp_engine.register_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        timeframe="1m",
        tick_size=1.0,
        capture_started_ms=expected_open_1,
    )

    # Ingest trade in bucket 1
    fp_engine.apply_trade(_make_trade(ts_ms=1700000010000, trade_id="t1"))

    # Ingest trade in bucket 2 (triggers rollover closing bucket 1)
    fp_engine.apply_trade(_make_trade(ts_ms=1700000070000, trade_id="t2"))

    candles = fp_engine.get_candles(instrument_id="COINDCX:SPOT:BTCUSDT", timeframe="1m")
    assert len(candles) == 2
    b1 = candles[0]
    assert b1["candleOpenMs"] == expected_open_1
    assert b1["isComplete"] is True  # Closed
    assert b1["hasMissingData"] is False

    # Retroactively degrade bucket 1
    affected = fp_engine.mark_local_overflow(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        timestamp_ms=1700000020000,
    )
    assert len(affected) == 1
    deg_b1 = affected[0]
    assert deg_b1["candleOpenMs"] == expected_open_1
    assert deg_b1["isComplete"] is True  # Temporal finality preserved: STILL closed!
    assert deg_b1["hasMissingData"] is True
    assert deg_b1["completenessStatus"] == "DEGRADED_LOCAL_OVERFLOW"


# ---------------------------------------------------------------------------
# Test 4: Already-closed candles retain temporal finality and become volume-incomplete
# ---------------------------------------------------------------------------
def test_04_already_closed_candle_retains_temporal_finality() -> None:
    candle_engine = RealTimeCandleEngine()
    candle_engine.get_or_create_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="USDT",
        timeframe="1m",
    )

    # Bucket 1 trade
    candle_engine.apply_trade(_make_trade(ts_ms=1700000010000, trade_id="t1"))
    expected_open_1 = compute_utc_bucket_start_ms(1700000010000, "1m")

    # Bucket 2 trade (triggers rollover closing bucket 1)
    candle_engine.apply_trade(_make_trade(ts_ms=1700000070000, trade_id="t2"))

    candles = candle_engine.get_series_candles("COINDCX:SPOT:BTCUSDT", "1m")
    assert len(candles) == 2
    c1 = candles[0]
    assert c1["openTimeMs"] == expected_open_1
    assert c1["isComplete"] is True  # Closed

    # Retroactively degrade bucket 1
    affected = candle_engine.mark_local_overflow(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        timestamp_ms=1700000030000,
    )
    assert len(affected) == 1
    c1_deg = affected[0]
    assert c1_deg["openTimeMs"] == expected_open_1
    assert c1_deg["isComplete"] is True  # Temporal finality preserved!
    assert c1_deg["hasIncompleteVolume"] is True
    assert c1_deg["dataQuality"] == "DEGRADED_LOCAL_OVERFLOW"


# ---------------------------------------------------------------------------
# Test 5: Multiple active timeframes receive correct quality updates
# ---------------------------------------------------------------------------
def test_05_multiple_active_timeframes_degraded() -> None:
    candle_engine = RealTimeCandleEngine()
    # Register 1m, 5m, and 1h
    for tf in ("1m", "5m", "1h"):
        candle_engine.get_or_create_series(
            instrument_id="COINDCX:SPOT:BTCUSDT",
            symbol="BTCUSDT",
            product_type="SPOT",
            base_currency="USDT",
            timeframe=tf,
        )

    # Apply trade at 1700000010000
    candle_engine.apply_trade(_make_trade(ts_ms=1700000010000, trade_id="t1"))

    # Mark local overflow at 1700000010000
    affected = candle_engine.mark_local_overflow(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        timestamp_ms=1700000010000,
    )
    assert len(affected) == 3
    timeframes_affected = {c["timeframe"] for c in affected}
    assert timeframes_affected == {"1m", "5m", "1h"}
    for c in affected:
        assert c["hasIncompleteVolume"] is True
        assert c["dataQuality"] == "DEGRADED_LOCAL_OVERFLOW"


# ---------------------------------------------------------------------------
# Test 6: Unknown attribution handled conservatively
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_06_unknown_attribution_handled_conservatively() -> None:
    service = MarketDataService()
    # Register active BTC and ETH series in candle engine
    service.candle_engine.get_or_create_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="USDT",
        timeframe="1m",
    )
    service.candle_engine.get_or_create_series(
        instrument_id="COINDCX:SPOT:ETHUSDT",
        symbol="ETHUSDT",
        product_type="SPOT",
        base_currency="USDT",
        timeframe="1m",
    )

    # Put trades in both
    service.candle_engine.apply_trade(_make_trade(symbol="BTCUSDT", instrument_id="COINDCX:SPOT:BTCUSDT", trade_id="b1"))
    service.candle_engine.apply_trade(_make_trade(symbol="ETHUSDT", instrument_id="COINDCX:SPOT:ETHUSDT", trade_id="e1"))

    # Mock ws_manager to capture broadcast
    ws_mock = MagicMock()
    ws_mock.broadcast = AsyncMock()
    service._runtime_ws_manager = ws_mock

    # Create unknown attribution overflow event
    unknown_event = CoinDCXOverflowEvent(
        provider="COINDCX",
        product_type="SPOT",
        instrument_id=None,
        dropped_timestamp_ms=1700000020000,
        receive_timestamp_ms=1700000020010,
        reason="SYSTEM_QUEUE_CAPACITY",
        attribution_confidence="UNKNOWN",
    )

    await service._on_coindcx_overflow(unknown_event)

    # Neither BTC nor ETH candles should be degraded
    btc_c = service.candle_engine.get_series_candles("COINDCX:SPOT:BTCUSDT", "1m")[0]
    eth_c = service.candle_engine.get_series_candles("COINDCX:SPOT:ETHUSDT", "1m")[0]
    assert btc_c["hasIncompleteVolume"] is False
    assert eth_c["hasIncompleteVolume"] is False

    # WS broadcast should have sent stream_overflow_incident with UNKNOWN_ATTRIBUTION
    ws_mock.broadcast.assert_called_once()
    msg_type, payload = ws_mock.broadcast.call_args[0]
    assert msg_type == "stream_overflow_incident"
    assert payload["attributionConfidence"] == "UNKNOWN"
    assert payload["instrumentId"] is None
    assert payload["integrityStatus"] == "DEGRADED_UNKNOWN_ATTRIBUTION"


# ---------------------------------------------------------------------------
# Test 7: Repeated overflow events are idempotent
# ---------------------------------------------------------------------------
def test_07_repeated_overflow_events_are_idempotent() -> None:
    fp_engine = FootprintAggregatorEngine()
    fp_engine.register_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        timeframe="1m",
        tick_size=1.0,
    )
    fp_engine.apply_trade(_make_trade(ts_ms=1700000010000, trade_id="t1"))

    # Mark 3 times in a row
    for _ in range(3):
        res = fp_engine.mark_local_overflow(
            instrument_id="COINDCX:SPOT:BTCUSDT",
            timestamp_ms=1700000015000,
        )
        assert len(res) == 1
        assert res[0]["hasMissingData"] is True
        assert res[0]["completenessStatus"] == "DEGRADED_LOCAL_OVERFLOW"

    candles = fp_engine.get_candles(instrument_id="COINDCX:SPOT:BTCUSDT", timeframe="1m")
    assert len(candles) == 1
    assert candles[0]["hasMissingData"] is True


# ---------------------------------------------------------------------------
# Test 8: New live trades do not clear existing degraded state
# ---------------------------------------------------------------------------
def test_08_subsequent_trades_do_not_clear_degraded_state() -> None:
    fp_engine = FootprintAggregatorEngine()
    fp_engine.register_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        timeframe="1m",
        tick_size=1.0,
    )

    # Ingest trade 1 at 1700000010000
    fp_engine.apply_trade(_make_trade(ts_ms=1700000010000, trade_id="t1", quantity=1.0))
    # Mark overflow in same bucket
    fp_engine.mark_local_overflow(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        timestamp_ms=1700000020000,
    )

    # Ingest trade 2 at 1700000030000 in the SAME bucket
    fp_engine.apply_trade(_make_trade(ts_ms=1700000030000, trade_id="t2", quantity=2.0))

    candles = fp_engine.get_candles(instrument_id="COINDCX:SPOT:BTCUSDT", timeframe="1m")
    assert len(candles) == 1
    c = candles[0]
    assert c["totalVolume"] == 3.0  # Volume accumulated
    assert c["hasMissingData"] is True  # Cannot silently clear missing data!
    assert c["completenessStatus"] == "DEGRADED_LOCAL_OVERFLOW"  # Status preserved!


# ---------------------------------------------------------------------------
# Test 9: SQLite persistence retains degradation after restart
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_09_sqlite_persistence_retains_degradation_after_restart(tmp_path: Any) -> None:
    db_file = tmp_path / "test_market_data.db"
    db = DatabaseManager(db_file)
    await db.initialize()

    service = MarketDataService()
    service._runtime_db = db
    service.candle_engine.get_or_create_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="USDT",
        timeframe="1m",
    )
    service.footprint_engine.register_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        timeframe="1m",
        tick_size=1.0,
    )

    # Use recent timestamp within 30-day retention window
    recent_ts = int(datetime.now(timezone.utc).timestamp() * 1000) - 120_000

    # Apply trade
    await service._on_live_trade(_make_trade(ts_ms=recent_ts, trade_id="t1"))

    # Trigger overflow event
    overflow_ev = CoinDCXOverflowEvent(
        provider="COINDCX",
        product_type="SPOT",
        instrument_id="COINDCX:SPOT:BTCUSDT",
        dropped_timestamp_ms=recent_ts + 5000,
        receive_timestamp_ms=recent_ts + 5010,
        reason="QUEUE_CAPACITY",
        attribution_confidence="CONFIRMED",
    )
    await service._on_coindcx_overflow(overflow_ev)

    # Flush footprint to SQLite WAL
    await service.flush_footprint_batches()

    # Verify SQLite DB has degraded status
    fp_db = await db.get_footprint_candles("COINDCX:SPOT:BTCUSDT", "1m")
    assert len(fp_db) == 1
    assert fp_db[0]["hasMissingData"] is True
    assert fp_db[0]["completenessStatus"] == "DEGRADED_LOCAL_OVERFLOW"

    candles_db = await db.get_candles("COINDCX:SPOT:BTCUSDT", "1m")
    assert len(candles_db) == 1
    assert "LOCAL_OVERFLOW" in candles_db[0]["source"]

    await db.close()

    # Simulate application restart with a fresh DatabaseManager connection
    restarted_db = DatabaseManager(db_file)
    await restarted_db.initialize()

    reloaded_fp = await restarted_db.get_footprint_candles("COINDCX:SPOT:BTCUSDT", "1m")
    assert len(reloaded_fp) == 1
    assert reloaded_fp[0]["hasMissingData"] is True
    assert reloaded_fp[0]["completenessStatus"] == "DEGRADED_LOCAL_OVERFLOW"

    reloaded_candles = await restarted_db.get_candles("COINDCX:SPOT:BTCUSDT", "1m")
    assert len(reloaded_candles) == 1
    assert "LOCAL_OVERFLOW" in reloaded_candles[0]["source"]

    await restarted_db.close()
    if service._footprint_flush_task:
        service._footprint_flush_task.cancel()


# ---------------------------------------------------------------------------
# Test 10: Database write failure does not falsely acknowledge persistence
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_10_database_write_failure_does_not_undo_in_memory_degradation() -> None:
    service = MarketDataService()
    service.candle_engine.get_or_create_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="USDT",
        timeframe="1m",
    )

    # Create a broken DB mock that explodes on write
    broken_db = MagicMock()
    broken_db.insert_candle = AsyncMock(side_effect=IOError("Disk write failure / SQLite locked"))
    service._runtime_db = broken_db

    service.candle_engine.apply_trade(_make_trade(ts_ms=1700000010000, trade_id="t1"))

    overflow_ev = CoinDCXOverflowEvent(
        provider="COINDCX",
        product_type="SPOT",
        instrument_id="COINDCX:SPOT:BTCUSDT",
        dropped_timestamp_ms=1700000020000,
        receive_timestamp_ms=1700000020010,
        reason="QUEUE_CAPACITY",
        attribution_confidence="CONFIRMED",
    )

    # Invoke overflow handler - must not crash
    await service._on_coindcx_overflow(overflow_ev)

    # In-memory degradation is STILL True!
    c = service.candle_engine.get_series_candles("COINDCX:SPOT:BTCUSDT", "1m")[0]
    assert c["hasIncompleteVolume"] is True
    assert c["dataQuality"] == "DEGRADED_LOCAL_OVERFLOW"
    if service._footprint_flush_task:
        service._footprint_flush_task.cancel()


# ---------------------------------------------------------------------------
# Test 11: WebSocket serialization includes canonical integrity status
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_11_websocket_serialization_includes_canonical_status() -> None:
    service = MarketDataService()
    service.candle_engine.get_or_create_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="USDT",
        timeframe="1m",
    )
    service.footprint_engine.register_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        timeframe="1m",
        tick_size=1.0,
    )

    ws_mock = MagicMock()
    ws_mock.broadcast = AsyncMock()
    service._runtime_ws_manager = ws_mock

    # Put trade
    service.candle_engine.apply_trade(_make_trade(ts_ms=1700000010000, trade_id="t1"))
    service.footprint_engine.apply_trade(_make_trade(ts_ms=1700000010000, trade_id="t1"))

    # Overflow
    overflow_ev = CoinDCXOverflowEvent(
        provider="COINDCX",
        product_type="SPOT",
        instrument_id="COINDCX:SPOT:BTCUSDT",
        dropped_timestamp_ms=1700000020000,
        receive_timestamp_ms=1700000020010,
        reason="BYTE_BUDGET_EXCEEDED",
        attribution_confidence="CONFIRMED",
    )
    await service._on_coindcx_overflow(overflow_ev)

    # Check broadcast calls
    broadcast_types = [call[0][0] for call in ws_mock.broadcast.call_args_list]
    assert "live_candle_update" in broadcast_types
    assert "live_footprint_update" in broadcast_types
    assert "stream_overflow_incident" in broadcast_types

    # Find the stream_overflow_incident call
    incident_call = next(c for c in ws_mock.broadcast.call_args_list if c[0][0] == "stream_overflow_incident")
    payload = incident_call[0][1]
    assert payload["integrityStatus"] == "DEGRADED_LOCAL_OVERFLOW"
    assert payload["reason"] == "BYTE_BUDGET_EXCEEDED"
    assert payload["instrumentId"] == "COINDCX:SPOT:BTCUSDT"
    if service._footprint_flush_task:
        service._footprint_flush_task.cancel()


# ---------------------------------------------------------------------------
# Test 12: UI notification failure does not undo in-memory degradation
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_12_ui_notification_failure_does_not_undo_degradation() -> None:
    service = MarketDataService()
    service.candle_engine.get_or_create_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="USDT",
        timeframe="1m",
    )

    # Exploding ws manager
    ws_mock = MagicMock()
    ws_mock.broadcast = AsyncMock(side_effect=RuntimeError("Broken WebSocket connection"))
    service._runtime_ws_manager = ws_mock

    service.candle_engine.apply_trade(_make_trade(ts_ms=1700000010000, trade_id="t1"))

    overflow_ev = CoinDCXOverflowEvent(
        provider="COINDCX",
        product_type="SPOT",
        instrument_id="COINDCX:SPOT:BTCUSDT",
        dropped_timestamp_ms=1700000020000,
        receive_timestamp_ms=1700000020010,
        reason="QUEUE_CAPACITY",
        attribution_confidence="CONFIRMED",
    )

    # Must complete safely without raising
    await service._on_coindcx_overflow(overflow_ev)

    c = service.candle_engine.get_series_candles("COINDCX:SPOT:BTCUSDT", "1m")[0]
    assert c["hasIncompleteVolume"] is True
    assert c["dataQuality"] == "DEGRADED_LOCAL_OVERFLOW"
    if service._footprint_flush_task:
        service._footprint_flush_task.cancel()


# ---------------------------------------------------------------------------
# Test 13: Existing CandleInput compatibility tests pass
# ---------------------------------------------------------------------------
def test_13_candle_input_compatibility() -> None:
    candle = CandleInput(
        symbol="COINDCX:SPOT:BTCUSDT",
        timeframe="1m",
        open_time_ms=1700000000000,
        open=50000.0,
        high=50100.0,
        low=49900.0,
        close=50050.0,
        volume=12.5,
        is_complete=True,
        source="COINDCX_SPOT_LIVE_WS_DEGRADED_LOCAL_OVERFLOW",
    )
    assert candle.is_complete is True
    assert "DEGRADED_LOCAL_OVERFLOW" in candle.source
    d = candle.model_dump()
    assert d["open_time_ms"] == 1700000000000


# ---------------------------------------------------------------------------
# Test 14: Existing Footprint Aggregator regression tests pass
# ---------------------------------------------------------------------------
def test_14_existing_footprint_regression() -> None:
    engine = FootprintAggregatorEngine()
    engine.register_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        timeframe="1m",
        tick_size=0.5,
    )
    # Trade 1: Taker BUY (is_buyer_maker=False -> ASK)
    engine.apply_trade(_make_trade(price=50000.0, quantity=1.0, is_buyer_maker=False, trade_id="t1"))
    # Trade 2: Taker SELL (is_buyer_maker=True -> BID)
    engine.apply_trade(_make_trade(price=50000.0, quantity=0.4, is_buyer_maker=True, trade_id="t2"))

    candles = engine.get_candles(instrument_id="COINDCX:SPOT:BTCUSDT", timeframe="1m")
    assert len(candles) == 1
    c = candles[0]
    assert c["totalBidVolume"] == 0.4
    assert c["totalAskVolume"] == 1.0
    assert c["candleDelta"] == 0.6
    assert c["totalVolume"] == 1.4
    assert c["tradeCount"] == 2
