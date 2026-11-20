"""Unit and Acceptance Tests for Exness Universal Candle Pipeline Repair."""

from __future__ import annotations

from pathlib import Path
import pytest

from app.db import CandleInput, DatabaseManager
from app.market_data import BoundedMarketCache, MarketDataService
from app.market_data.exness.candles import (
    EXNESS_TIMEFRAME_MAP,
    FOREX_CAPABILITY_MATRIX,
    resolve_forex_capability,
)
from app.market_data.exness.normalizer import ExnessDataNormalizer


def test_exness_native_and_aggregated_timeframe_matrix() -> None:
    """Verify official Exness timeframe mapping and capability classification."""
    # 1. Native mappings
    assert EXNESS_TIMEFRAME_MAP["1m"] == "M1"
    assert EXNESS_TIMEFRAME_MAP["3m"] == "M3"
    assert EXNESS_TIMEFRAME_MAP["5m"] == "M5"
    assert EXNESS_TIMEFRAME_MAP["10m"] == "M10"
    assert EXNESS_TIMEFRAME_MAP["15m"] == "M15"
    assert EXNESS_TIMEFRAME_MAP["30m"] == "M30"
    assert EXNESS_TIMEFRAME_MAP["1h"] == "H1"
    assert EXNESS_TIMEFRAME_MAP["2h"] == "H2"
    assert EXNESS_TIMEFRAME_MAP["4h"] == "H4"
    assert EXNESS_TIMEFRAME_MAP["1D"] == "D1"
    assert EXNESS_TIMEFRAME_MAP["1W"] == "W1"
    assert EXNESS_TIMEFRAME_MAP["1M"] == "MN"

    # 2. Aggregated intervals
    for tf, expected_source, expected_bars in [
        ("3h", "1h", 3),
        ("6h", "1h", 6),
        ("8h", "1h", 8),
        ("12h", "1h", 12),
    ]:
        cap = resolve_forex_capability(tf)
        assert not cap.is_native, f"{tf} must not be marked as native"
        assert cap.source_timeframe == expected_source
        assert cap.expected_source_bars == expected_bars

    # 3. Native intervals
    for tf, native_code in [
        ("1m", "M1"),
        ("3m", "M3"),
        ("5m", "M5"),
        ("10m", "M10"),
        ("15m", "M15"),
        ("30m", "M30"),
        ("1h", "H1"),
        ("2h", "H2"),
        ("4h", "H4"),
        ("1D", "D1"),
        ("1W", "W1"),
        ("1M", "MN"),
    ]:
        cap = resolve_forex_capability(tf)
        assert cap.is_native, f"{tf} must be marked as native"
        assert cap.provider_interval_code == native_code


def test_exness_aggregation_math_and_volume_conservation() -> None:
    """Verify deterministic aggregation math: OHLC envelopes, timestamps, and volume conservation."""
    from app.market_data.aggregator import aggregate_candles

    start_ms = 1794528000000  # 2026-11-13 00:00:00 UTC
    candles = [
        CandleInput(
            symbol="EXNESS:FOREX:EURUSD",
            timeframe="1h",
            open_time_ms=start_ms + i * 3600 * 1000,
            open=1.1000 + i * 0.0001,
            high=1.1005 + i * 0.0001,
            low=1.0995 + i * 0.0001,
            close=1.1002 + i * 0.0001,
            volume=150.0,
            is_complete=True,
            source="EXNESS_API_REST",
        )
        for i in range(24)
    ]

    # 3h aggregation (8 bars)
    agg_3h, gaps_3h = aggregate_candles(candles, "1h", "3h")
    assert len(agg_3h) == 8
    assert len(gaps_3h) == 0
    assert agg_3h[0].open == candles[0].open
    assert agg_3h[0].close == candles[2].close
    assert agg_3h[0].high == max(c.high for c in candles[:3])
    assert agg_3h[0].low == min(c.low for c in candles[:3])
    assert agg_3h[0].volume == sum(c.volume for c in candles[:3])

    # Volume conservation across all intervals
    total_vol = sum(c.volume for c in candles)
    for target_tf, count in [("3h", 8), ("6h", 4), ("8h", 3), ("12h", 2), ("1D", 1)]:
        agg, _ = aggregate_candles(candles, "1h", target_tf)
        assert len(agg) == count
        assert abs(sum(b.volume for b in agg) - total_vol) < 1e-9


@pytest.mark.asyncio
async def test_resilient_sqlite_aggregation_when_rest_unavailable(tmp_path: Path) -> None:
    """Verify MarketDataService automatically aggregates from SQLite source candles when REST is rate-limited or offline."""
    db_file = tmp_path / "test_market.sqlite3"
    db = DatabaseManager(db_file)
    await db.initialize()
    cache = BoundedMarketCache()
    service = MarketDataService()

    try:
        # Seed 24 1h candles into SQLite for EURUSD
        start_ms = 1794528000000  # 2026-11-13 00:00:00 UTC
        candles = [
            CandleInput(
                symbol="EXNESS:FOREX:EURUSD",
                timeframe="1h",
                open_time_ms=start_ms + i * 3600 * 1000,
                open=1.1000 + i * 0.0001,
                high=1.1005 + i * 0.0001,
                low=1.0995 + i * 0.0001,
                close=1.1002 + i * 0.0001,
                volume=100.0,
                is_complete=True,
                source="EXNESS_API_REST",
            )
            for i in range(24)
        ]
        await db.insert_candles_batch(candles)

        # Request 3h candles without auto-backfill from REST -> Aggregates locally from 1h!
        res_3h = await service.get_or_backfill_candles(
            db=db,
            cache=cache,
            identifier="EXNESS:FOREX:EURUSD",
            timeframe="3h",
            limit=50,
            auto_backfill=True,
        )
        assert res_3h["count"] == 8
        assert res_3h["candles"][0]["open"] == candles[0].open
        assert res_3h["candles"][-1]["close"] == candles[-1].close
        assert res_3h.get("error") is None

        # Request 6h candles -> Aggregates locally from 1h!
        res_6h = await service.get_or_backfill_candles(
            db=db,
            cache=cache,
            identifier="EXNESS:FOREX:EURUSD",
            timeframe="6h",
            limit=50,
            auto_backfill=True,
        )
        assert res_6h["count"] == 4
        assert res_6h.get("error") is None

        # Request 12h candles -> Aggregates locally from 1h!
        res_12h = await service.get_or_backfill_candles(
            db=db,
            cache=cache,
            identifier="EXNESS:FOREX:EURUSD",
            timeframe="12h",
            limit=50,
            auto_backfill=True,
        )
        assert res_12h["count"] == 2
        assert res_12h.get("error") is None

    finally:
        await db.close()


def test_exness_normalizer_iso8601_and_envelope_validation() -> None:
    """Verify normalizer strictly validates ISO 8601 timestamps and rejects corrupt envelopes."""
    raw_valid = {
        "time": "2026-11-13T20:45:00+00:00",
        "open": 1.1021,
        "high": 1.1025,
        "low": 1.1019,
        "close": 1.1023,
        "volume": 500.0,
    }
    bar = ExnessDataNormalizer.normalize_historical_bar(
        raw_valid,
        instrument_id="EXNESS:FOREX:EURUSD",
        symbol="EURUSD",
        timeframe="15m",
    )
    assert bar.open == 1.1021
    assert bar.high == 1.1025
    assert bar.low == 1.1019
    assert bar.close == 1.1023
    assert bar.volume_available is True

    # Corrupt envelope: high < open
    raw_corrupt = {
        "time": "2026-11-13T20:45:00+00:00",
        "open": 1.1025,
        "high": 1.1020,  # Invalid: high < open
        "low": 1.1015,
        "close": 1.1022,
    }
    with pytest.raises(ValueError, match="Invalid OHLC envelope"):
        ExnessDataNormalizer.normalize_historical_bar(
            raw_corrupt,
            instrument_id="EXNESS:FOREX:EURUSD",
            symbol="EURUSD",
            timeframe="15m",
        )
