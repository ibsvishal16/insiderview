"""ISTS-2.3.3A — Data-Quality Contract, Persistence Retry & UI Verification Test Suite.

Deterministic validation for:
1. Exact canonical integrity status serialization.
2. Unknown attribution status mapping.
3. Known instrument with missing timestamp.
4. Known instrument with invalid timestamp.
5. Unknown instrument and unknown timestamp.
6. Candle persistence failure followed by successful retry.
7. Footprint persistence failure followed by successful retry.
8. Cold database reopen retaining degraded state.
9. Frontend-compatible serialization for local overflow.
10. Frontend-compatible serialization for unknown attribution.
11. Closed candle retaining temporal finality.
12. Idempotent source/integrity updates (no duplicated suffixes).
13. Existing normal candle calculations unchanged.
14. Existing normal footprint calculations unchanged.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import math
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest

from app.db import CandleInput, DatabaseManager
from app.market_data import (
    CANONICAL_INTEGRITY_STATUSES,
    MarketDataService,
)
from app.market_data.aggregator import compute_utc_bucket_start_ms
from app.market_data.candle_engine import RealTimeCandleEngine
from app.market_data.coindcx_ws import CoinDCXOverflowEvent
from app.market_data.footprint_engine import FootprintAggregatorEngine
from app.market_data.trade_processor import NormalizedTradeEvent


def _make_trade(
    symbol: str = "BTCUSDT",
    instrument_id: str = "COINDCX:SPOT:BTCUSDT",
    price: float = 50000.0,
    quantity: float = 1.0,
    ts_ms: int = 1700000010000,
    trade_id: str = "t1",
    is_buyer_maker: bool = False,
    product_type: str = "SPOT",
    provider_pair: str = "B-BTC_USDT",
) -> NormalizedTradeEvent:
    return NormalizedTradeEvent(
        provider="COINDCX",
        product_type=product_type,
        symbol=symbol,
        provider_pair=provider_pair,
        instrument_id=instrument_id,
        trade_id=trade_id,
        price=price,
        quantity=quantity,
        timestamp_ms=ts_ms,
        receive_timestamp_ms=ts_ms + 2,
        is_buyer_maker=is_buyer_maker,
    )


# ---------------------------------------------------------------------------
# Test 1: Exact canonical integrity status contract serialization
# ---------------------------------------------------------------------------
def test_01_exact_canonical_integrity_status_contract() -> None:
    expected_seven = (
        "PROVIDER_COMPLETENESS_UNKNOWN",
        "NO_KNOWN_LOCAL_LOSS",
        "DEGRADED_LOCAL_OVERFLOW",
        "DEGRADED_DISCONNECT_GAP",
        "DEGRADED_UNKNOWN_ATTRIBUTION",
        "UNCERTAIN_CRASH_GAP",
        "RECONCILED_OHLCV_CONDITIONAL",
    )
    assert len(CANONICAL_INTEGRITY_STATUSES) == 7
    assert CANONICAL_INTEGRITY_STATUSES == expected_seven
    # Disallow legacy UNKNOWN_ATTRIBUTION as a standalone status
    assert "UNKNOWN_ATTRIBUTION" not in CANONICAL_INTEGRITY_STATUSES


# ---------------------------------------------------------------------------
# Test 2: Unknown attribution status mapping separates incident & integrity
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_02_unknown_attribution_separates_incident_and_integrity() -> None:
    service = MarketDataService()
    ws_mock = MagicMock()
    ws_mock.broadcast = AsyncMock()
    service._runtime_ws_manager = ws_mock

    overflow_ev = CoinDCXOverflowEvent(
        provider="COINDCX",
        product_type="SPOT",
        instrument_id=None,
        dropped_timestamp_ms=1700000010000,
        receive_timestamp_ms=1700000010005,
        reason="SYSTEM_QUEUE_CAPACITY",
        attribution_confidence="UNKNOWN",
        dropped_count=5,
    )

    await service._on_coindcx_overflow(overflow_ev)

    ws_mock.broadcast.assert_called_once()
    topic, payload = ws_mock.broadcast.call_args[0]
    assert topic == "stream_overflow_incident"
    # Strict contract separation:
    assert payload["incidentType"] == "LOCAL_QUEUE_OVERFLOW"
    assert payload["reason"] == "SYSTEM_QUEUE_CAPACITY"
    assert payload["integrityStatus"] == "DEGRADED_UNKNOWN_ATTRIBUTION"
    assert payload["attributionConfidence"] == "UNKNOWN"
    assert payload["instrumentId"] is None


# ---------------------------------------------------------------------------
# Test 3: Known instrument with missing timestamp emits stream-level incident
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_03_known_instrument_with_missing_timestamp() -> None:
    service = MarketDataService()
    service.candle_engine.get_or_create_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="USDT",
        timeframe="1m",
    )
    ws_mock = MagicMock()
    ws_mock.broadcast = AsyncMock()
    service._runtime_ws_manager = ws_mock

    # Put trade into forming candle
    service.candle_engine.apply_trade(_make_trade(ts_ms=1700000010000, trade_id="t1"))

    # Event has known instrument, but missing exchange dropped_timestamp_ms
    overflow_ev = CoinDCXOverflowEvent(
        provider="COINDCX",
        product_type="SPOT",
        instrument_id="COINDCX:SPOT:BTCUSDT",
        dropped_timestamp_ms=None,
        receive_timestamp_ms=1700000010005,
        reason="QUEUE_CAPACITY",
        attribution_confidence="CONFIRMED",
    )

    await service._on_coindcx_overflow(overflow_ev)

    # In-memory candle must NOT be arbitrarily degraded since exact event-time is unknown
    candles = service.candle_engine.get_series_candles("COINDCX:SPOT:BTCUSDT", "1m")
    assert candles[0]["hasIncompleteVolume"] is False
    assert candles[0]["dataQuality"] != "DEGRADED_LOCAL_OVERFLOW"

    # Stream-level incident broadcast preserves known instrument and provenance
    topic, payload = ws_mock.broadcast.call_args[0]
    assert topic == "stream_overflow_incident"
    assert payload["instrumentId"] == "COINDCX:SPOT:BTCUSDT"
    assert payload["attributionConfidence"] == "MISSING_TIMESTAMP"
    assert payload["integrityStatus"] == "DEGRADED_UNKNOWN_ATTRIBUTION"
    assert payload["receiveTimestampMs"] == 1700000010005


# ---------------------------------------------------------------------------
# Test 4: Known instrument with invalid timestamp handled safely
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_04_known_instrument_with_invalid_timestamp() -> None:
    service = MarketDataService()
    service.candle_engine.get_or_create_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="USDT",
        timeframe="1m",
    )
    ws_mock = MagicMock()
    ws_mock.broadcast = AsyncMock()
    service._runtime_ws_manager = ws_mock

    service.candle_engine.apply_trade(_make_trade(ts_ms=1700000010000, trade_id="t1"))

    # Event has negative timestamp
    overflow_ev = CoinDCXOverflowEvent(
        provider="COINDCX",
        product_type="SPOT",
        instrument_id="COINDCX:SPOT:BTCUSDT",
        dropped_timestamp_ms=-9999,
        receive_timestamp_ms=1700000010005,
        reason="QUEUE_CAPACITY",
        attribution_confidence="CONFIRMED",
    )

    await service._on_coindcx_overflow(overflow_ev)

    candles = service.candle_engine.get_series_candles("COINDCX:SPOT:BTCUSDT", "1m")
    assert candles[0]["hasIncompleteVolume"] is False

    topic, payload = ws_mock.broadcast.call_args[0]
    assert topic == "stream_overflow_incident"
    assert payload["attributionConfidence"] == "INVALID_TIMESTAMP"
    assert payload["integrityStatus"] == "DEGRADED_UNKNOWN_ATTRIBUTION"


# ---------------------------------------------------------------------------
# Test 5: Unknown instrument and unknown timestamp handled conservatively
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_05_unknown_instrument_and_unknown_timestamp() -> None:
    service = MarketDataService()
    ws_mock = MagicMock()
    ws_mock.broadcast = AsyncMock()
    service._runtime_ws_manager = ws_mock

    overflow_ev = CoinDCXOverflowEvent(
        provider="COINDCX",
        product_type="SPOT",
        instrument_id=None,
        dropped_timestamp_ms=None,
        receive_timestamp_ms=1700000010005,
        reason="SYSTEM_QUEUE_CAPACITY",
        attribution_confidence="UNKNOWN",
    )

    await service._on_coindcx_overflow(overflow_ev)

    topic, payload = ws_mock.broadcast.call_args[0]
    assert topic == "stream_overflow_incident"
    assert payload["instrumentId"] is None
    assert payload["droppedTimestampMs"] is None
    assert payload["receiveTimestampMs"] == 1700000010005
    assert payload["integrityStatus"] == "DEGRADED_UNKNOWN_ATTRIBUTION"


# ---------------------------------------------------------------------------
# Test 6: Candle persistence failure followed by successful retry
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_06_candle_persistence_failure_followed_by_retry(tmp_path: Path) -> None:
    db_file = tmp_path / "test_candle_retry.db"
    db = DatabaseManager(db_file)
    await db.initialize()

    service = MarketDataService()
    recent_ts = int(datetime.now(timezone.utc).timestamp() * 1000) - 120_000
    expected_open = compute_utc_bucket_start_ms(recent_ts, "1m")

    service.candle_engine.get_or_create_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="USDT",
        timeframe="1m",
    )
    service.candle_engine.apply_trade(_make_trade(ts_ms=recent_ts, trade_id="t1"))

    # Step 1: Configure mock database that fails on first write
    failing_db = MagicMock()
    failing_db.insert_candle = AsyncMock(side_effect=IOError("Database lock timeout"))
    service._runtime_db = failing_db

    overflow_ev = CoinDCXOverflowEvent(
        provider="COINDCX",
        product_type="SPOT",
        instrument_id="COINDCX:SPOT:BTCUSDT",
        dropped_timestamp_ms=recent_ts + 5000,
        receive_timestamp_ms=recent_ts + 5010,
        reason="QUEUE_CAPACITY",
        attribution_confidence="CONFIRMED",
    )

    # Step 2: Trigger overflow - write fails, but in-memory degradation is established
    await service._on_coindcx_overflow(overflow_ev)
    assert service.pending_degraded_candle_count() == 1
    candles = service.candle_engine.get_series_candles("COINDCX:SPOT:BTCUSDT", "1m")
    assert candles[0]["hasIncompleteVolume"] is True
    assert candles[0]["dataQuality"] == "DEGRADED_LOCAL_OVERFLOW"

    # Step 3: Restore real database availability
    service._runtime_db = db

    # Step 4: Retry persistence
    written = await service.flush_degraded_candles()
    assert written == 1
    assert service.pending_degraded_candle_count() == 0

    # Step 5: Verify transaction committed to SQLite
    stored = await db.get_candles("COINDCX:SPOT:BTCUSDT", "1m")
    assert len(stored) == 1
    assert "LOCAL_OVERFLOW" in stored[0]["source"]
    await db.close()

    # Step 6: Cold reopen verification
    reopened_db = DatabaseManager(db_file)
    await reopened_db.initialize()
    reloaded = await reopened_db.get_candles("COINDCX:SPOT:BTCUSDT", "1m")
    assert len(reloaded) == 1
    assert "LOCAL_OVERFLOW" in reloaded[0]["source"]
    await reopened_db.close()


# ---------------------------------------------------------------------------
# Test 7: Footprint persistence failure followed by successful retry
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_07_footprint_persistence_failure_followed_by_retry(tmp_path: Path) -> None:
    db_file = tmp_path / "test_footprint_retry.db"
    db = DatabaseManager(db_file)
    await db.initialize()

    service = MarketDataService()
    recent_ts = int(datetime.now(timezone.utc).timestamp() * 1000) - 120_000
    expected_open = compute_utc_bucket_start_ms(recent_ts, "1m")

    service.footprint_engine.register_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        timeframe="1m",
        tick_size=1.0,
        capture_started_ms=expected_open,
    )
    service.footprint_engine.apply_trade(_make_trade(ts_ms=recent_ts, trade_id="t1"))

    # Trigger overflow
    service.footprint_engine.mark_local_overflow("COINDCX:SPOT:BTCUSDT", recent_ts + 2000)
    assert service.footprint_engine.pending_dirty_count() > 0

    # Step 1: Failing database
    failing_db = MagicMock()
    failing_db.upsert_footprint_batch = AsyncMock(side_effect=IOError("WAL write failure"))
    service._runtime_db = failing_db

    # Step 2: Attempt flush -> fails and dirty state is re-queued safely
    res = await service.flush_footprint_batches()
    assert res["clustersWritten"] == 0
    assert service.footprint_engine.pending_dirty_count() > 0

    # Step 3: Restore database availability
    service._runtime_db = db

    # Step 4: Retry flush
    res_retry = await service.flush_footprint_batches()
    assert res_retry["statusesWritten"] >= 1
    assert service.footprint_engine.pending_dirty_count() == 0

    # Step 5: Cold reopen verification
    await db.close()
    reopened_db = DatabaseManager(db_file)
    await reopened_db.initialize()
    fp_rows = await reopened_db.get_footprint_candles("COINDCX:SPOT:BTCUSDT", "1m")
    assert len(fp_rows) == 1
    assert fp_rows[0]["hasMissingData"] is True
    assert fp_rows[0]["completenessStatus"] == "DEGRADED_LOCAL_OVERFLOW"
    await reopened_db.close()


# ---------------------------------------------------------------------------
# Test 8: Cold database reopen retains degraded state across restart
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_08_cold_reopen_retains_degraded_state(tmp_path: Path) -> None:
    db_file = tmp_path / "test_cold_reopen.db"
    db = DatabaseManager(db_file)
    await db.initialize()

    recent_ts = int(datetime.now(timezone.utc).timestamp() * 1000) - 120_000
    expected_open = compute_utc_bucket_start_ms(recent_ts, "1m")

    # Insert degraded candle
    await db.insert_candle(
        CandleInput(
            symbol="COINDCX:SPOT:BTCUSDT",
            timeframe="1m",
            open_time_ms=expected_open,
            open=50000.0,
            high=50100.0,
            low=49900.0,
            close=50050.0,
            volume=10.0,
            is_complete=True,
            source="COINDCX_SPOT_LIVE_WS_DEGRADED_LOCAL_OVERFLOW",
        ),
        upsert=True,
    )
    await db.close()

    # Reopen fresh DB
    reopened = DatabaseManager(db_file)
    await reopened.initialize()
    candles = await reopened.get_candles("COINDCX:SPOT:BTCUSDT", "1m")
    assert len(candles) == 1
    assert "LOCAL_OVERFLOW" in candles[0]["source"]
    await reopened.close()


# ---------------------------------------------------------------------------
# Test 9: Frontend handling of local overflow serialization
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_09_frontend_handling_local_overflow_serialization() -> None:
    service = MarketDataService()
    service.candle_engine.get_or_create_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="USDT",
        timeframe="1m",
    )
    service.candle_engine.apply_trade(_make_trade(ts_ms=1700000010000, trade_id="t1"))

    ws_mock = MagicMock()
    ws_mock.broadcast = AsyncMock()
    service._runtime_ws_manager = ws_mock

    overflow_ev = CoinDCXOverflowEvent(
        provider="COINDCX",
        product_type="SPOT",
        instrument_id="COINDCX:SPOT:BTCUSDT",
        dropped_timestamp_ms=1700000020000,
        receive_timestamp_ms=1700000020010,
        reason="QUEUE_CAPACITY",
        attribution_confidence="CONFIRMED",
    )

    await service._on_coindcx_overflow(overflow_ev)

    candle_calls = [c for c in ws_mock.broadcast.call_args_list if c[0][0] == "live_candle_update"]
    assert len(candle_calls) >= 1
    candle_payload = candle_calls[0][0][1]
    assert candle_payload["integrityStatus"] == "DEGRADED_LOCAL_OVERFLOW"
    assert candle_payload["candle"]["hasIncompleteVolume"] is True
    assert candle_payload["candle"]["dataQuality"] == "DEGRADED_LOCAL_OVERFLOW"


# ---------------------------------------------------------------------------
# Test 10: Frontend handling of unknown attribution serialization
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_10_frontend_handling_unknown_attribution_serialization() -> None:
    service = MarketDataService()
    ws_mock = MagicMock()
    ws_mock.broadcast = AsyncMock()
    service._runtime_ws_manager = ws_mock

    overflow_ev = CoinDCXOverflowEvent(
        provider="COINDCX",
        product_type="SPOT",
        instrument_id=None,
        dropped_timestamp_ms=1700000020000,
        receive_timestamp_ms=1700000020010,
        reason="SYSTEM_QUEUE_CAPACITY",
        attribution_confidence="UNKNOWN",
    )

    await service._on_coindcx_overflow(overflow_ev)

    incident_call = next(c for c in ws_mock.broadcast.call_args_list if c[0][0] == "stream_overflow_incident")
    payload = incident_call[0][1]
    assert payload["integrityStatus"] == "DEGRADED_UNKNOWN_ATTRIBUTION"
    assert payload["incidentType"] == "LOCAL_QUEUE_OVERFLOW"
    assert payload["attributionConfidence"] == "UNKNOWN"


# ---------------------------------------------------------------------------
# Test 11: Closed candle retaining temporal finality
# ---------------------------------------------------------------------------
def test_11_closed_candle_retaining_temporal_finality() -> None:
    engine = RealTimeCandleEngine()
    engine.get_or_create_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="USDT",
        timeframe="1m",
    )
    # Trade in minute 1
    engine.apply_trade(_make_trade(ts_ms=1700000010000, trade_id="t1"))
    expected_open_1 = compute_utc_bucket_start_ms(1700000010000, "1m")

    # Trade in minute 2 triggers rollover, closing minute 1
    engine.apply_trade(_make_trade(ts_ms=1700000070000, trade_id="t2"))

    c1 = engine.get_series_candles("COINDCX:SPOT:BTCUSDT", "1m")[0]
    assert c1["isComplete"] is True
    assert c1["hasIncompleteVolume"] is False

    # Retroactive degradation
    engine.mark_local_overflow("COINDCX:SPOT:BTCUSDT", 1700000020000)

    updated_c1 = engine.get_series_candles("COINDCX:SPOT:BTCUSDT", "1m")[0]
    assert updated_c1["openTimeMs"] == expected_open_1
    assert updated_c1["isComplete"] is True  # Temporal finality preserved!
    assert updated_c1["hasIncompleteVolume"] is True  # Volume flagged degraded!
    assert updated_c1["dataQuality"] == "DEGRADED_LOCAL_OVERFLOW"


# ---------------------------------------------------------------------------
# Test 12: Idempotent source and integrity updates without duplicate suffixes
# ---------------------------------------------------------------------------
def test_12_idempotent_source_updates_without_duplicates() -> None:
    engine = RealTimeCandleEngine()
    engine.get_or_create_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="USDT",
        timeframe="1m",
    )
    engine.apply_trade(_make_trade(ts_ms=1700000010000, trade_id="t1"))

    # First overflow
    engine.mark_local_overflow("COINDCX:SPOT:BTCUSDT", 1700000020000)
    c1 = engine.get_series_candles("COINDCX:SPOT:BTCUSDT", "1m")[0]
    src1 = c1["source"]
    assert src1.endswith("_DEGRADED_LOCAL_OVERFLOW")
    assert src1.count("DEGRADED_LOCAL_OVERFLOW") == 1

    # Second repeated overflow in same bucket
    engine.mark_local_overflow("COINDCX:SPOT:BTCUSDT", 1700000025000)
    c2 = engine.get_series_candles("COINDCX:SPOT:BTCUSDT", "1m")[0]
    src2 = c2["source"]
    # Must NOT duplicate suffix:
    assert src2 == src1
    assert src2.count("DEGRADED_LOCAL_OVERFLOW") == 1
    assert c2["hasIncompleteVolume"] is True


# ---------------------------------------------------------------------------
# Test 13: Existing normal candle calculations unchanged
# ---------------------------------------------------------------------------
def test_13_existing_normal_candle_calculations_unchanged() -> None:
    engine = RealTimeCandleEngine()
    engine.get_or_create_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="USDT",
        timeframe="1m",
    )

    engine.apply_trade(_make_trade(price=50000.0, quantity=1.0, ts_ms=1700000010000, trade_id="t1"))
    engine.apply_trade(_make_trade(price=50200.0, quantity=2.0, ts_ms=1700000020000, trade_id="t2"))
    engine.apply_trade(_make_trade(price=49800.0, quantity=0.5, ts_ms=1700000025000, trade_id="t3"))
    engine.apply_trade(_make_trade(price=50100.0, quantity=1.5, ts_ms=1700000035000, trade_id="t4"))

    c = engine.get_series_candles("COINDCX:SPOT:BTCUSDT", "1m")[0]
    assert c["open"] == 50000.0
    assert c["high"] == 50200.0
    assert c["low"] == 49800.0
    assert c["close"] == 50100.0
    assert c["volume"] == 5.0
    assert c["hasIncompleteVolume"] is False
    assert c["dataQuality"] == "OK"


# ---------------------------------------------------------------------------
# Test 14: Existing normal footprint calculations unchanged
# ---------------------------------------------------------------------------
def test_14_existing_normal_footprint_calculations_unchanged() -> None:
    fp_engine = FootprintAggregatorEngine()
    expected_open = compute_utc_bucket_start_ms(1700000010000, "1m")
    fp_engine.register_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        timeframe="1m",
        tick_size=10.0,
        capture_started_ms=expected_open,
    )

    # Buyer-maker = False -> Ask aggressor (Market Buy)
    fp_engine.apply_trade(_make_trade(price=50000.0, quantity=3.0, ts_ms=1700000010000, trade_id="t1", is_buyer_maker=False))
    # Buyer-maker = True -> Bid aggressor (Market Sell)
    fp_engine.apply_trade(_make_trade(price=50000.0, quantity=1.0, ts_ms=1700000020000, trade_id="t2", is_buyer_maker=True))

    candles = fp_engine.get_candles("COINDCX:SPOT:BTCUSDT", "1m")
    assert len(candles) == 1
    c = candles[0]
    assert c["totalVolume"] == 4.0
    assert c["totalAskVolume"] == 3.0
    assert c["totalBidVolume"] == 1.0
    assert c["candleDelta"] == 2.0
    assert c["hasMissingData"] is False
    assert c["completenessStatus"] != "DEGRADED_LOCAL_OVERFLOW"
