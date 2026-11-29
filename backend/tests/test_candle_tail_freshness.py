import time
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import AsyncMock, patch
import pytest

from app.db import DatabaseManager, CandleInput
from app.market_data import MarketDataService, BoundedMarketCache
from app.market_data.aggregator import compute_utc_bucket_start_ms, get_timeframe_duration_ms
from app.market_data.coindcx_candles import CandleCoverageMetadata
from app.market_data.exness.normalizer import ExnessHistoricalBar

@pytest.mark.asyncio
async def test_binance_stale_candles_force_provider_backfill(tmp_path: Path) -> None:
    db = DatabaseManager(tmp_path / "test_binance_freshness.sqlite3")
    await db.initialize()
    try:
        # Seed 150 candles that ended 2 days ago (stale)
        two_days_ago_ms = int(datetime.now(timezone.utc).timestamp() * 1000) - 2 * 86_400 * 1000
        stale_candles = [
            CandleInput(
                symbol="BINANCE:FUTURES:BTCUSDT",
                timeframe="15m",
                open_time_ms=two_days_ago_ms + i * 15 * 60_000,
                open=65000.0,
                high=65500.0,
                low=64500.0,
                close=65200.0,
                volume=10.0,
                is_complete=True,
                source="TEST_STALE",
            )
            for i in range(150)
        ]
        await db.insert_candles_batch(stale_candles)

        cache = BoundedMarketCache()
        svc = MarketDataService()

        # Mock fetch_binance_klines to return fresh candles up to current time
        now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
        current_bucket = compute_utc_bucket_start_ms(now_ms, "15m")
        fresh_bars = [
            {
                "symbol": "BINANCE:FUTURES:BTCUSDT",
                "timeframe": "15m",
                "open_time_ms": current_bucket - (9 - i) * 15 * 60_000,
                "open": 60000.0 + i * 10,
                "high": 60100.0 + i * 10,
                "low": 59900.0 + i * 10,
                "close": 60050.0 + i * 10,
                "volume": 50.0,
                "is_complete": True,
                "source": "BINANCE_FUTURES_REST",
                "ingested_at": datetime.now(timezone.utc).isoformat(),
            }
            for i in range(10)
        ]

        with patch("app.market_data.fetch_binance_klines", new_callable=AsyncMock) as mock_fetch:
            mock_fetch.return_value = fresh_bars

            # Request tail query (no start/end time) with auto_backfill=True
            resp = await svc.get_or_backfill_candles(
                db=db,
                cache=cache,
                identifier="BINANCE:FUTURES:BTCUSDT",
                timeframe="15m",
                limit=350,
                auto_backfill=True,
            )

            # MUST have called provider backfill because stored candles were stale
            assert mock_fetch.await_count == 1
            # Returned candles must end at the fresh bucket
            assert resp["candles"][-1]["openTimeMs"] == current_bucket
            assert resp["candles"][-1]["close"] == 60050.0 + 9 * 10

        # Now test that calling again immediately hits Tier-1 cache or fresh SQLite (no backfill needed)
        with patch("app.market_data.fetch_binance_klines", new_callable=AsyncMock) as mock_fetch2:
            resp2 = await svc.get_or_backfill_candles(
                db=db,
                cache=cache,
                identifier="BINANCE:FUTURES:BTCUSDT",
                timeframe="15m",
                limit=10,
                auto_backfill=True,
            )
            # Should NOT call provider again since data is fresh!
            assert mock_fetch2.await_count == 0
            assert resp2["candles"][-1]["openTimeMs"] == current_bucket

    finally:
        await db.close()

@pytest.mark.asyncio
async def test_coindcx_stale_candles_force_provider_backfill(tmp_path: Path) -> None:
    db = DatabaseManager(tmp_path / "test_coindcx_freshness.sqlite3")
    await db.initialize()
    try:
        two_days_ago_ms = int(datetime.now(timezone.utc).timestamp() * 1000) - 2 * 86_400 * 1000
        stale_candles = [
            CandleInput(
                symbol="COINDCX:FUTURES:BTCUSDT",
                timeframe="15m",
                open_time_ms=two_days_ago_ms + i * 15 * 60_000,
                open=65000.0,
                high=65500.0,
                low=64500.0,
                close=65200.0,
                volume=10.0,
                is_complete=True,
                source="TEST_STALE",
            )
            for i in range(150)
        ]
        await db.insert_candles_batch(stale_candles)

        cache = BoundedMarketCache()
        svc = MarketDataService()

        now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
        current_bucket = compute_utc_bucket_start_ms(now_ms, "15m")
        fresh_inputs = [
            CandleInput(
                symbol="COINDCX:FUTURES:BTCUSDT",
                timeframe="15m",
                open_time_ms=current_bucket - (4 - i) * 15 * 60_000,
                open=60000.0,
                high=60100.0,
                low=59900.0,
                close=60050.0,
                volume=20.0,
                is_complete=True,
                source="COINDCX_REST",
            )
            for i in range(5)
        ]
        mock_cov = CandleCoverageMetadata(
            instrumentId="COINDCX:FUTURES:BTCUSDT",
            symbol="BTCUSDT",
            provider="COINDCX",
            productType="FUTURES",
            timeframe="15m",
            isAggregated=False,
            sourceTimeframe="15m",
            retrievedCount=5,
            persistedCount=5,
            completeCandlesCount=5,
            incompleteBucketsCount=0,
            gapsDetected=0,
            hasIncompleteVolume=False,
            isRangeFullyCovered=True,
            volumeUnit="Base Currency",
            volumeComparableAcrossProducts=True,
        )
        svc.candle_coordinator.retrieve_candles = AsyncMock(return_value=(fresh_inputs, [], mock_cov))

        resp = await svc.get_or_backfill_candles(
            db=db,
            cache=cache,
            identifier="COINDCX:FUTURES:BTCUSDT",
            timeframe="15m",
            limit=350,
            auto_backfill=True,
        )
        assert svc.candle_coordinator.retrieve_candles.await_count == 1
        assert resp["candles"][-1]["openTimeMs"] == current_bucket
    finally:
        await db.close()

@pytest.mark.asyncio
async def test_exness_stale_candles_force_provider_backfill(tmp_path: Path) -> None:
    db = DatabaseManager(tmp_path / "test_exness_freshness.sqlite3")
    await db.initialize()
    try:
        now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
        # 150 candles of 2h = 300 hours. Start 400 hours ago so latest stale candle is 100 hours ago (stale)
        stale_start_ms = now_ms - (400 * 3600_000)
        stale_candles = [
            CandleInput(
                symbol="EXNESS:FOREX:AUDNZD",
                timeframe="2h",
                open_time_ms=stale_start_ms + i * 2 * 3600_000,
                open=1.22,
                high=1.23,
                low=1.21,
                close=1.225,
                volume=100.0,
                is_complete=True,
                source="TEST_STALE",
            )
            for i in range(150)
        ]
        await db.insert_candles_batch(stale_candles)

        cache = BoundedMarketCache()
        svc = MarketDataService()

        now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
        current_bucket = compute_utc_bucket_start_ms(now_ms, "2h")
        fresh_bar = ExnessHistoricalBar(
            instrument_id="EXNESS:FOREX:AUDNZD",
            symbol="AUDNZD",
            timeframe="2h",
            open_time_ms=current_bucket,
            open=1.2175,
            high=1.2178,
            low=1.2172,
            close=1.2175,
            volume=50.0,
            is_complete=True,
            source="EXNESS_API_REST",
            ingested_at=datetime.now(timezone.utc).isoformat(),
        )
        mock_cov = CandleCoverageMetadata(
            instrumentId="EXNESS:FOREX:AUDNZD",
            symbol="AUDNZD",
            provider="EXNESS_API",
            productType="FOREX",
            timeframe="2h",
            isAggregated=False,
            sourceTimeframe="2h",
            retrievedCount=1,
            persistedCount=1,
            completeCandlesCount=1,
            incompleteBucketsCount=0,
            gapsDetected=0,
            hasIncompleteVolume=False,
            isRangeFullyCovered=True,
            volumeUnit="Ticks",
            volumeComparableAcrossProducts=False,
        )
        svc.exness_provider.historical_candles.retrieve_candles = AsyncMock(return_value={
            "bars": [fresh_bar],
            "gaps": [],
            "coverage": mock_cov,
        })

        resp = await svc.get_or_backfill_candles(
            db=db,
            cache=cache,
            identifier="EXNESS:FOREX:AUDNZD",
            timeframe="2h",
            limit=350,
            auto_backfill=True,
        )
        assert svc.exness_provider.historical_candles.retrieve_candles.await_count == 1
        assert resp["candles"][-1]["openTimeMs"] == current_bucket
        assert resp["candles"][-1]["close"] == 1.2175
    finally:
        await db.close()
