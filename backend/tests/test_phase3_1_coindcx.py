"""Automated Pytest Suite for Phase 3.1: CoinDCX Spot & Futures Discovery, Historical Candles, Aggregation & SQLite v2."""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
import sqlite3
from typing import Any

import httpx
import pytest

from app.config import BackendSettings
from app.db import CandleInput, DatabaseManager
from app.market_data import (
    BoundedMarketCache,
    CoinDCXFuturesAdapter,
    CoinDCXFuturesCandleAdapter,
    CoinDCXSpotAdapter,
    CoinDCXSpotCandleAdapter,
    HistoricalCandleCoordinator,
    MarketDataService,
    aggregate_candles,
    compute_utc_bucket_start_ms,
    detect_missing_intervals,
    normalize_timestamp_ms,
)
from app.server import create_app


@pytest.fixture
def temp_settings(tmp_path: Path) -> BackendSettings:
    return BackendSettings(
        host="127.0.0.1",
        port=54322,
        session_token="phase3-1-test-token-256bit-secret-key-0001",
        app_data_dir=tmp_path / "InsiderviewDesktopPhase31",
    )


# ============================================================================
# 1. INSTRUMENT DISCOVERY TESTS
# ============================================================================


@pytest.mark.asyncio
async def test_spot_discovery_active_filtering_and_metadata() -> None:
    """Verify Spot adapter discovers active markets, filters inactive markets, and maps precision/pair metadata."""
    markets_list = ["BTCUSDT", "ETHUSDT", "INACTIVEUSDT", "CELOINR"]
    details_list = [
        {
            "coindcx_name": "BTCUSDT",
            "symbol": "BTCUSDT",
            "pair": "B-BTC_USDT",
            "ecode": "B",
            "base_currency_short_name": "USDT",
            "target_currency_short_name": "BTC",
            "target_currency_name": "Bitcoin",
            "base_currency_precision": 2,
            "target_currency_precision": 5,
            "step": 0.01,
            "min_price": 100.0,
            "max_price": 500000.0,
            "min_quantity": 0.00001,
            "max_quantity": 1000.0,
            "status": "active",
        },
        {
            "coindcx_name": "ETHUSDT",
            "symbol": "ETHUSDT",
            "pair": "B-ETH_USDT",
            "ecode": "B",
            "base_currency_short_name": "USDT",
            "target_currency_short_name": "ETH",
            "target_currency_name": "Ethereum",
            "base_currency_precision": 2,
            "target_currency_precision": 4,
            "step": 0.01,
            "status": "active",
        },
        {
            "coindcx_name": "INACTIVEUSDT",
            "symbol": "INACTIVEUSDT",
            "pair": "B-INACTIVE_USDT",
            "ecode": "B",
            "base_currency_short_name": "USDT",
            "target_currency_short_name": "INACTIVE",
            "base_currency_precision": 4,
            "target_currency_precision": 2,
            "status": "suspended",
        },
        {
            "coindcx_name": "CELOINR",
            "symbol": "CELOINR",
            "pair": "I-CELO_INR",
            "ecode": "I",
            "base_currency_short_name": "INR",
            "target_currency_short_name": "CELO",
            "target_currency_name": "Celo",
            "base_currency_precision": 2,
            "target_currency_precision": 2,
            "step": 0.01,
            "status": "active",
        },
    ]

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/exchange/v1/markets":
            return httpx.Response(200, json=markets_list)
        if request.url.path == "/exchange/v1/markets_details":
            return httpx.Response(200, json=details_list)
        return httpx.Response(404)

    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(transport=transport) as client:
        adapter = CoinDCXSpotAdapter()
        discovered = await adapter.discover_instruments(client=client)

    assert len(discovered) == 3
    ids = {inst.id for inst in discovered}
    assert ids == {"COINDCX:SPOT:BTCUSDT", "COINDCX:SPOT:ETHUSDT", "COINDCX:SPOT:CELOINR"}
    assert "COINDCX:SPOT:INACTIVEUSDT" not in ids

    btc = next(i for i in discovered if i.symbol == "BTCUSDT")
    assert btc.provider == "COINDCX"
    assert btc.product_type == "SPOT"
    assert btc.provider_pair == "B-BTC_USDT"
    assert btc.base_currency == "BTC"
    assert btc.quote_currency == "USDT"
    assert btc.price_precision == 2
    assert btc.quantity_precision == 5

    celo = next(i for i in discovered if i.symbol == "CELOINR")
    assert celo.base_currency == "CELO"
    assert celo.quote_currency == "INR"
    assert celo.provider_pair == "I-CELO_INR"


@pytest.mark.asyncio
async def test_futures_discovery_usdt_and_inr_without_duplicates() -> None:
    """Verify Futures adapter queries both USDT and INR margin currencies, deduplicating overlapping contracts."""
    usdt_list = ["B-BTC_USDT", "B-ETH_USDT"]
    inr_list = ["B-BTC_USDT", "B-SOL_INR"]

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/exchange/v1/derivatives/futures/data/active_instruments":
            qs = str(request.url.query)
            if "INR" in qs:
                return httpx.Response(200, json=inr_list)
            return httpx.Response(200, json=usdt_list)
        if request.url.path == "/exchange/v1/derivatives/futures/data/instrument":
            return httpx.Response(
                200,
                json={
                    "instrument": {
                        "status": "active",
                        "price_increment": "0.1",
                        "min_quantity": "0.001",
                        "max_leverage": 50,
                    }
                },
            )
        return httpx.Response(404)

    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(transport=transport) as client:
        adapter = CoinDCXFuturesAdapter()
        discovered, margin_counts = await adapter.discover_instruments(
            client=client, enrich_pairs={"B-BTC_USDT"}
        )

    assert margin_counts["USDT"] == 2
    assert margin_counts["INR"] == 2
    assert len(discovered) == 3

    by_id = {inst.id: inst for inst in discovered}
    assert set(by_id.keys()) == {
        "COINDCX:FUTURES:BTCUSDT",
        "COINDCX:FUTURES:ETHUSDT",
        "COINDCX:FUTURES:SOLINR",
    }
    btc_fut = by_id["COINDCX:FUTURES:BTCUSDT"]
    assert btc_fut.product_type == "FUTURES"
    assert btc_fut.provider_pair == "B-BTC_USDT"
    assert btc_fut.raw_metadata["supported_margin_currencies"] == ["USDT", "INR"]

    sol_inr = by_id["COINDCX:FUTURES:SOLINR"]
    assert sol_inr.base_currency == "SOL"
    assert sol_inr.quote_currency == "INR"
    assert sol_inr.margin_currency == "INR"


@pytest.mark.asyncio
async def test_catalog_sync_spot_futures_coexistence_and_stale_fallback(
    temp_settings: BackendSettings,
) -> None:
    """Verify Spot & Futures BTCUSDT coexist without overwriting, and network failure preserves catalog as STALE."""
    db = DatabaseManager(temp_settings.db_path)
    await db.initialize()
    service = MarketDataService()

    try:
        def ok_handler(request: httpx.Request) -> httpx.Response:
            path = request.url.path
            if path == "/exchange/v1/markets":
                return httpx.Response(200, json=["BTCUSDT", "XRPUSDT"])
            if path == "/exchange/v1/markets_details":
                return httpx.Response(
                    200,
                    json=[
                        {
                            "coindcx_name": "BTCUSDT",
                            "symbol": "BTCUSDT",
                            "pair": "B-BTC_USDT",
                            "base_currency_short_name": "USDT",
                            "target_currency_short_name": "BTC",
                            "base_currency_precision": 2,
                            "target_currency_precision": 5,
                            "status": "active",
                        },
                        {
                            "coindcx_name": "XRPUSDT",
                            "symbol": "XRPUSDT",
                            "pair": "B-XRP_USDT",
                            "base_currency_short_name": "USDT",
                            "target_currency_short_name": "XRP",
                            "base_currency_precision": 4,
                            "target_currency_precision": 1,
                            "status": "active",
                        },
                    ],
                )
            if path == "/exchange/v1/derivatives/futures/data/active_instruments":
                return httpx.Response(200, json=["B-BTC_USDT", "B-DOGE_USDT"])
            if path == "/exchange/v1/derivatives/futures/data/instrument":
                return httpx.Response(200, json={"instrument": {"status": "active"}})
            return httpx.Response(404)

        async with httpx.AsyncClient(transport=httpx.MockTransport(ok_handler)) as ok_client:
            summary1 = await service.refresh_coindcx_catalog(db, http_client=ok_client)
            assert summary1.status == "OK"
            assert summary1.spot_active_count == 2
            assert summary1.futures_active_count == 2
            assert summary1.forex_count == 20

            # Repeat refresh to verify idempotence / no duplicate rows
            summary2 = await service.refresh_coindcx_catalog(db, http_client=ok_client)
            assert summary2.spot_active_count == 2
            assert summary2.futures_active_count == 2

        # Both COINDCX:SPOT:BTCUSDT and COINDCX:FUTURES:BTCUSDT must exist simultaneously
        spot_btc = await db.get_instrument_by_id_or_symbol("COINDCX:SPOT:BTCUSDT")
        fut_btc = await db.get_instrument_by_id_or_symbol("COINDCX:FUTURES:BTCUSDT")
        assert spot_btc is not None and spot_btc["productType"] == "SPOT"
        assert fut_btc is not None and fut_btc["productType"] == "FUTURES"

        # Now simulate complete network failure; catalog must remain intact and status -> STALE
        def fail_handler(request: httpx.Request) -> httpx.Response:
            raise httpx.ConnectError("Simulated offline network")

        async with httpx.AsyncClient(transport=httpx.MockTransport(fail_handler)) as fail_client:
            stale_summary = await service.refresh_coindcx_catalog(db, http_client=fail_client)
            assert stale_summary.status == "STALE"
            assert stale_summary.spot_active_count == 2
            assert stale_summary.futures_active_count == 2
            assert stale_summary.error_message is not None

        # Verify all 20 Forex + 2 Spot + 2 Futures active instruments are still in SQLite
        counts = await db.get_catalog_counts_by_product()
        assert counts == {"SPOT": 2, "FUTURES": 2, "FOREX": 20}
    finally:
        await db.close()


@pytest.mark.asyncio
async def test_malformed_discovery_payload_rejected_cleanly() -> None:
    """Verify malformed non-list/non-dict responses from CoinDCX raise ValueError cleanly."""
    def bad_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"unexpected": "dict_instead_of_list"})

    async with httpx.AsyncClient(transport=httpx.MockTransport(bad_handler)) as client:
        spot_adapter = CoinDCXSpotAdapter()
        with pytest.raises(ValueError, match="Malformed"):
            await spot_adapter.discover_instruments(client=client)


# ============================================================================
# 2. HISTORICAL CANDLES & PAGINATION TESTS
# ============================================================================


def test_timestamp_normalization_and_spot_futures_response_parsing() -> None:
    """Verify ms vs sec timestamp normalization, descending order sorting, deduplication, and invalid OHLCV rejection."""
    assert normalize_timestamp_ms(1700000000) == 1700000000000
    assert normalize_timestamp_ms(1700000000000) == 1700000000000

    spot_adapter = CoinDCXSpotCandleAdapter()
    # Descending input with 1 duplicate timestamp and 1 invalid OHLCV candle (high < low)
    raw_spot = [
        {"time": 1700000120000, "open": 37100, "high": 37200, "low": 37050, "close": 37150, "volume": 15.5},
        {"time": 1700000060000, "open": 37050, "high": 37120, "low": 37000, "close": 37100, "volume": 10.0},
        {"time": 1700000000000, "open": 37000, "high": 37080, "low": 36950, "close": 37050, "volume": 8.2},
        {"time": 1700000000000, "open": 37000, "high": 37080, "low": 36950, "close": 37050, "volume": 8.2},
        {"time": 1700000180000, "open": 37150, "high": 37000, "low": 37200, "close": 37100, "volume": 5.0},  # Invalid: high < low
    ]
    candles, rejected = spot_adapter.parse_spot_response(
        raw_spot, instrument_key="COINDCX:SPOT:BTCUSDT", timeframe="1m"
    )
    assert rejected == 1
    assert len(candles) == 3
    assert [c.open_time_ms for c in candles] == [1700000000000, 1700000060000, 1700000120000]
    assert candles[0].source == "COINDCX_SPOT_HISTORICAL"

    fut_adapter = CoinDCXFuturesCandleAdapter()
    raw_fut = {
        "s": "ok",
        "data": [
            {"time": 1700000060, "open": "37060", "high": "37130", "low": "37010", "close": "37110", "volume": "25.0"},
            {"time": 1700000000, "open": "37010", "high": "37090", "low": "36960", "close": "37060", "volume": "19.4"},
        ],
    }
    fut_candles, fut_rejected = fut_adapter.parse_futures_response(
        raw_fut, instrument_key="COINDCX:FUTURES:BTCUSDT", timeframe="1m"
    )
    assert fut_rejected == 0
    assert len(fut_candles) == 2
    assert [c.open_time_ms for c in fut_candles] == [1700000000000, 1700000060000]
    assert fut_candles[0].source == "COINDCX_FUTURES_HISTORICAL"

    # Empty Futures response ('no_data') -> honest empty list, zero fabricated bars
    empty_candles, _ = fut_adapter.parse_futures_response(
        {"s": "no_data", "data": []},
        instrument_key="COINDCX:FUTURES:BTCUSDT",
        timeframe="1m",
    )
    assert empty_candles == []


@pytest.mark.asyncio
async def test_rate_limit_retry_and_missing_interval_detection() -> None:
    """Verify HTTP 429 rate-limit retries succeed on backoff and missing intervals produce DetectedGaps."""
    attempts = 0

    def flaky_spot_handler(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            return httpx.Response(429, json={"error": "rate limit exceeded"})
        # Return 1m candles with a missing 1-minute bar at 1700000060000
        return httpx.Response(
            200,
            json=[
                {"time": 1700000000000, "open": 100, "high": 105, "low": 99, "close": 102, "volume": 10},
                {"time": 1700000120000, "open": 102, "high": 106, "low": 101, "close": 104, "volume": 12},
            ],
        )

    adapter = CoinDCXSpotCandleAdapter()
    async with httpx.AsyncClient(transport=httpx.MockTransport(flaky_spot_handler)) as client:
        bars, gaps = await adapter.fetch_paginated_range(
            pair="B-BTC_USDT",
            instrument_key="COINDCX:SPOT:BTCUSDT",
            interval="1m",
            timeframe="1m",
            start_time_ms=1700000000000,
            end_time_ms=1700000120000,
            target_limit=10,
            client=client,
        )

    assert attempts == 2
    assert len(bars) == 2
    assert len(gaps) == 1
    assert gaps[0].gap_start_ms == 1700000060000
    assert gaps[0].gap_end_ms == 1700000120000


# ============================================================================
# 3. DETERMINISTIC TIMEFRAME AGGREGATION TESTS
# ============================================================================


def _make_source_candles(
    symbol: str,
    timeframe: str,
    start_ms: int,
    step_ms: int,
    count: int,
    skip_indices: set[int] | None = None,
) -> list[CandleInput]:
    bars: list[CandleInput] = []
    for idx in range(count):
        if skip_indices and idx in skip_indices:
            continue
        open_p = 100.0 + idx
        bars.append(
            CandleInput(
                symbol=symbol,
                timeframe=timeframe,
                open_time_ms=start_ms + idx * step_ms,
                open=open_p,
                high=open_p + 5.0,
                low=open_p - 3.0,
                close=open_p + 2.0,
                volume=10.0 + idx,
                is_complete=True,
                source="TEST_SOURCE",
            )
        )
    return bars


@pytest.mark.parametrize(
    ("source_tf", "target_tf", "source_step_ms", "bars_per_bucket"),
    [
        ("1m", "5m", 60_000, 5),
        ("15m", "30m", 15 * 60_000, 2),
        ("1h", "4h", 3_600_000, 4),
        ("1h", "6h", 3_600_000, 6),
        ("1h", "12h", 3_600_000, 12),
    ],
)
def test_intraday_ohlcv_aggregation_exact_math(
    source_tf: str, target_tf: str, source_step_ms: int, bars_per_bucket: int
) -> None:
    """Verify deterministic OHLCV aggregation for 5m, 30m, 4h, 6h, and 12h with exact volume summation."""
    # 2024-01-01 00:00:00 UTC is 1704067200000 (divisible by all intraday buckets)
    base_ms = 1704067200000
    source_bars = _make_source_candles(
        "COINDCX:SPOT:BTCUSDT", source_tf, base_ms, source_step_ms, bars_per_bucket * 2
    )
    agg_bars, gaps = aggregate_candles(source_bars, source_tf, target_tf)

    assert len(gaps) == 0
    assert len(agg_bars) == 2

    first_slice = source_bars[:bars_per_bucket]
    b0 = agg_bars[0]
    assert b0.open_time_ms == base_ms
    assert b0.open == first_slice[0].open
    assert b0.high == max(c.high for c in first_slice)
    assert b0.low == min(c.low for c in first_slice)
    assert b0.close == first_slice[-1].close
    assert b0.volume == pytest.approx(sum(c.volume for c in first_slice))


def test_weekly_and_monthly_utc_calendar_aggregation_and_missing_source_gaps() -> None:
    """Verify 1W (Monday 00:00 UTC) and 1M (1st of month 00:00 UTC) calendar alignment and gap detection."""
    # Monday 2024-01-01 00:00:00 UTC = 1704067200000
    monday_ms = int(datetime(2024, 1, 1, 0, 0, tzinfo=timezone.utc).timestamp() * 1000)
    day_ms = 86_400_000

    # 14 daily bars across 2 ISO weeks, skipping day index 3 (Thursday of week 1)
    daily_bars = _make_source_candles(
        "COINDCX:SPOT:BTCUSDT", "1D", monday_ms, day_ms, 14, skip_indices={3}
    )
    weekly_bars, weekly_gaps = aggregate_candles(daily_bars, "1D", "1W")
    assert len(weekly_bars) == 2
    assert weekly_bars[0].open_time_ms == monday_ms
    assert weekly_bars[0].is_complete is False
    assert "INCOMPLETE_6_OF_7" in weekly_bars[0].source
    assert weekly_bars[1].open_time_ms == monday_ms + 7 * day_ms
    assert weekly_bars[1].is_complete is True
    assert len(weekly_gaps) == 1
    assert weekly_gaps[0].timeframe == "1W"
    assert weekly_gaps[0].gap_start_ms == monday_ms + 3 * day_ms
    assert weekly_gaps[0].gap_end_ms == monday_ms + 4 * day_ms

    # Monthly alignment: 31 days in Jan 2024 + 29 days in Feb 2024 (2024 is leap year)
    jan_feb_bars = _make_source_candles(
        "COINDCX:SPOT:BTCUSDT", "1D", monday_ms, day_ms, 60
    )
    monthly_bars, monthly_gaps = aggregate_candles(jan_feb_bars, "1D", "1M")
    assert len(monthly_gaps) == 0
    assert len(monthly_bars) == 2
    assert monthly_bars[0].is_complete is True
    assert monthly_bars[1].is_complete is True
    feb_start_ms = int(datetime(2024, 2, 1, 0, 0, tzinfo=timezone.utc).timestamp() * 1000)
    assert monthly_bars[0].open_time_ms == monday_ms
    assert monthly_bars[1].open_time_ms == feb_start_ms
    assert monthly_bars[0].volume == pytest.approx(sum(c.volume for c in jan_feb_bars[:31]))
    assert monthly_bars[1].volume == pytest.approx(sum(c.volume for c in jan_feb_bars[31:60]))


@pytest.mark.asyncio
async def test_incomplete_aggregated_buckets_5m_4h_and_coverage_metadata() -> None:
    """Verify 4/5 1m->5m and 3/4 1h->4h incomplete buckets set is_complete=False, record exact gaps, and populate coverage metadata."""
    base_ms = 1704067200000  # 2024-01-01 00:00:00 UTC

    # Case A: 4 of 5 1m bars for a 5m candle (missing bar index 2 at +120,000 ms)
    bars_1m_partial = _make_source_candles(
        "COINDCX:SPOT:BTCUSDT", "1m", base_ms, 60_000, 5, skip_indices={2}
    )
    agg_5m, gaps_5m = aggregate_candles(bars_1m_partial, "1m", "5m")
    assert len(agg_5m) == 1
    assert agg_5m[0].is_complete is False
    assert "INCOMPLETE_4_OF_5_FROM_1m" in agg_5m[0].source
    assert len(gaps_5m) == 1
    assert gaps_5m[0].timeframe == "5m"
    assert gaps_5m[0].gap_start_ms == base_ms + 120_000
    assert gaps_5m[0].gap_end_ms == base_ms + 180_000

    # Case B: 3 of 4 1h bars for a 4h candle (missing trailing bar index 3 at +3h)
    bars_1h_partial = _make_source_candles(
        "COINDCX:FUTURES:BTCUSDT", "1h", base_ms, 3_600_000, 4, skip_indices={3}
    )
    agg_4h, gaps_4h = aggregate_candles(bars_1h_partial, "1h", "4h")
    assert len(agg_4h) == 1
    assert agg_4h[0].is_complete is False
    assert "INCOMPLETE_3_OF_4_FROM_1h" in agg_4h[0].source
    assert len(gaps_4h) == 1
    assert gaps_4h[0].timeframe == "4h"
    assert gaps_4h[0].gap_start_ms == base_ms + 3 * 3_600_000
    assert gaps_4h[0].gap_end_ms == base_ms + 4 * 3_600_000

    # Case C: Verify HistoricalCandleCoordinator coverage metadata on incomplete 5m Spot aggregation
    def spot_partial_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json=[
                {
                    "time": c.open_time_ms,
                    "open": c.open,
                    "high": c.high,
                    "low": c.low,
                    "close": c.close,
                    "volume": c.volume,
                }
                for c in bars_1m_partial
            ],
        )

    coord = HistoricalCandleCoordinator()
    async with httpx.AsyncClient(transport=httpx.MockTransport(spot_partial_handler)) as client:
        _, _, cov = await coord.retrieve_candles(
            instrument_id="COINDCX:SPOT:BTCUSDT",
            symbol="BTCUSDT",
            provider_pair="B-BTC_USDT",
            product_type="SPOT",
            timeframe="5m",
            limit=10,
            base_currency="BTC",
            client=client,
        )

    assert cov.isAggregated is True
    assert cov.retrievedCount == 1
    assert cov.completeCandlesCount == 0
    assert cov.incompleteBucketsCount == 1
    assert cov.hasIncompleteVolume is True
    assert cov.isRangeFullyCovered is False
    assert cov.gapsDetected >= 1
    assert cov.volumeUnit == "BTC (Spot Base Asset)"
    assert cov.volumeComparableAcrossProducts is False


# ============================================================================
# 4. STORAGE, CACHE SEPARATION, RESTART PERSISTENCE & V1->V2 MIGRATION TESTS
# ============================================================================


@pytest.mark.asyncio
async def test_spot_and_futures_storage_and_cache_isolation(
    temp_settings: BackendSettings,
) -> None:
    """Verify COINDCX:SPOT:BTCUSDT and COINDCX:FUTURES:BTCUSDT never mix in SQLite or BoundedMarketCache."""
    db = DatabaseManager(temp_settings.db_path)
    await db.initialize()
    cache = BoundedMarketCache()

    try:
        # Seed both Spot and Futures BTCUSDT
        await db.sync_coindcx_instruments(
            [
                {
                    "id": "COINDCX:SPOT:BTCUSDT",
                    "symbol": "BTCUSDT",
                    "display_name": "Bitcoin / Tether US (Spot)",
                    "asset_category": "CRYPTO",
                    "base_currency": "BTC",
                    "quote_currency": "USDT",
                    "data_provider": "COINDCX",
                    "product_type": "SPOT",
                    "provider_symbol": "BTCUSDT",
                    "provider_pair": "B-BTC_USDT",
                    "margin_currency": None,
                    "pip_size": 0.01,
                    "price_precision": 2,
                    "quantity_precision": 5,
                    "is_active": True,
                    "feed_status": "DISCOVERED_HTTP",
                },
                {
                    "id": "COINDCX:FUTURES:BTCUSDT",
                    "symbol": "BTCUSDT",
                    "display_name": "BTCUSDT Perpetual (USDT-M)",
                    "asset_category": "CRYPTO",
                    "base_currency": "BTC",
                    "quote_currency": "USDT",
                    "data_provider": "COINDCX",
                    "product_type": "FUTURES",
                    "provider_symbol": "B-BTC_USDT",
                    "provider_pair": "B-BTC_USDT",
                    "margin_currency": "USDT",
                    "pip_size": 0.1,
                    "price_precision": 1,
                    "quantity_precision": 3,
                    "is_active": True,
                    "feed_status": "DISCOVERED_HTTP",
                },
            ]
        )

        # Insert Spot candle (close = 90000.0) and Futures candle (close = 90500.0) at identical timestamp
        ts = 1704067200000
        await db.insert_candles_batch(
            [
                CandleInput(
                    symbol="COINDCX:SPOT:BTCUSDT",
                    timeframe="1h",
                    open_time_ms=ts,
                    open=89900.0,
                    high=90100.0,
                    low=89800.0,
                    close=90000.0,
                    volume=100.0,
                    source="COINDCX_SPOT_HISTORICAL",
                ),
                CandleInput(
                    symbol="COINDCX:FUTURES:BTCUSDT",
                    timeframe="1h",
                    open_time_ms=ts,
                    open=90400.0,
                    high=90600.0,
                    low=90300.0,
                    close=90500.0,
                    volume=250.0,
                    source="COINDCX_FUTURES_HISTORICAL",
                ),
            ]
        )

        spot_rows = await db.get_candles("COINDCX:SPOT:BTCUSDT", "1h")
        fut_rows = await db.get_candles("COINDCX:FUTURES:BTCUSDT", "1h")
        assert len(spot_rows) == 1
        assert len(fut_rows) == 1
        assert spot_rows[0]["close"] == 90000.0
        assert spot_rows[0]["productType"] == "SPOT"
        assert fut_rows[0]["close"] == 90500.0
        assert fut_rows[0]["productType"] == "FUTURES"

        # Verify cache key separation
        cache.put_series("COINDCX:SPOT:BTCUSDT", "1h", spot_rows)
        cache.put_series("COINDCX:FUTURES:BTCUSDT", "1h", fut_rows)
        assert cache.get_series("COINDCX:SPOT:BTCUSDT", "1h")[0]["close"] == 90000.0
        assert cache.get_series("COINDCX:FUTURES:BTCUSDT", "1h")[0]["close"] == 90500.0

        cache.invalidate("COINDCX:SPOT:BTCUSDT")
        assert cache.get_series("COINDCX:SPOT:BTCUSDT", "1h") == []
        assert len(cache.get_series("COINDCX:FUTURES:BTCUSDT", "1h")) == 1
    finally:
        await db.close()

    # Restart persistence check: reopen DatabaseManager and verify data survives
    db_reopened = DatabaseManager(temp_settings.db_path)
    await db_reopened.initialize()
    try:
        reloaded_spot = await db_reopened.get_candles("COINDCX:SPOT:BTCUSDT", "1h")
        reloaded_fut = await db_reopened.get_candles("COINDCX:FUTURES:BTCUSDT", "1h")
        assert len(reloaded_spot) == 1 and reloaded_spot[0]["close"] == 90000.0
        assert len(reloaded_fut) == 1 and reloaded_fut[0]["close"] == 90500.0
    finally:
        await db_reopened.close()


@pytest.mark.asyncio
async def test_schema_v1_to_v2_automatic_migration(tmp_path: Path) -> None:
    """Verify an existing Phase 1/2 SQLite v1 database migrates cleanly to v2 preserving Forex instruments, candles, metadata, and settings."""
    v1_db_path = tmp_path / "legacy_v1.sqlite3"
    conn = sqlite3.connect(v1_db_path)
    conn.executescript(
        """
        CREATE TABLE application_metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
        INSERT INTO application_metadata VALUES ('schema_version', '1', '2026-01-01T00:00:00Z');
        INSERT INTO application_metadata VALUES ('initialized_at', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
        CREATE TABLE instruments (
            symbol TEXT PRIMARY KEY,
            display_name TEXT NOT NULL,
            asset_category TEXT NOT NULL,
            base_currency TEXT NOT NULL,
            quote_currency TEXT NOT NULL,
            data_provider TEXT NOT NULL,
            pip_size REAL NOT NULL,
            price_precision INTEGER NOT NULL,
            is_active INTEGER NOT NULL DEFAULT 1,
            feed_status TEXT NOT NULL DEFAULT 'OFFLINE_CATALOG',
            created_at TEXT NOT NULL
        );
        INSERT INTO instruments VALUES ('EURUSD', 'Euro / US Dollar Custom V1', 'FOREX', 'EUR', 'USD', 'EXNESS_API', 0.0001, 5, 1, 'OFFLINE_CATALOG', '2026-01-01T00:00:00Z');
        INSERT INTO instruments VALUES ('GBPUSD', 'British Pound / US Dollar', 'FOREX', 'GBP', 'USD', 'EXNESS_API', 0.0001, 5, 1, 'OFFLINE_CATALOG', '2026-01-01T00:00:00Z');
        INSERT INTO instruments VALUES ('BTCUSDT', 'Bitcoin / Tether US', 'CRYPTO', 'BTC', 'USDT', 'COINDCX', 0.01, 2, 1, 'OFFLINE_CATALOG', '2026-01-01T00:00:00Z');
        CREATE TABLE candles (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            symbol TEXT NOT NULL,
            timeframe TEXT NOT NULL,
            open_time_ms INTEGER NOT NULL,
            open REAL NOT NULL,
            high REAL NOT NULL,
            low REAL NOT NULL,
            close REAL NOT NULL,
            volume REAL NOT NULL,
            is_complete INTEGER NOT NULL DEFAULT 1,
            source TEXT NOT NULL,
            ingested_at TEXT NOT NULL,
            UNIQUE (symbol, timeframe, open_time_ms)
        );
        INSERT INTO candles (symbol, timeframe, open_time_ms, open, high, low, close, volume, is_complete, source, ingested_at)
        VALUES ('EURUSD', '1h', 1704067200000, 1.1020, 1.1055, 1.1010, 1.1042, 1250.0, 1, 'LEGACY_FX_V1', '2026-01-01T00:00:00Z');
        INSERT INTO candles (symbol, timeframe, open_time_ms, open, high, low, close, volume, is_complete, source, ingested_at)
        VALUES ('BTCUSDT', '1h', 1704067200000, 42000.0, 42500.0, 41800.0, 42300.0, 55.0, 1, 'LEGACY_V1', '2026-01-01T00:00:00Z');
        CREATE TABLE data_gaps (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            symbol TEXT NOT NULL,
            timeframe TEXT NOT NULL,
            gap_start_ms INTEGER NOT NULL,
            gap_end_ms INTEGER NOT NULL,
            detected_at TEXT NOT NULL,
            resolved INTEGER NOT NULL DEFAULT 0,
            notes TEXT
        );
        INSERT INTO data_gaps (symbol, timeframe, gap_start_ms, gap_end_ms, detected_at, resolved, notes)
        VALUES ('EURUSD', '1h', 1704070800000, 1704074400000, '2026-01-01T01:00:00Z', 0, 'Legacy v1 gap');
        CREATE TABLE settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, category TEXT NOT NULL, updated_at TEXT NOT NULL);
        INSERT INTO settings VALUES ('chart_settings', '{"logScale": true, "renkoBoxSize": 250}', 'chart', '2026-01-01T00:00:00Z');
        """
    )
    conn.commit()
    conn.close()

    db = DatabaseManager(v1_db_path)
    await db.initialize()
    try:
        assert await db.get_schema_version() == "6"
        assert await db.get_journal_mode() == "wal"
        assert await db.get_foreign_keys_enabled() is True

        # Verify Forex instruments survived and mapped to EXNESS:FOREX:*
        eurusd = await db.get_instrument_by_id_or_symbol("EXNESS:FOREX:EURUSD")
        assert eurusd is not None
        assert eurusd["id"] == "EXNESS:FOREX:EURUSD"
        assert eurusd["productType"] == "FOREX"
        assert eurusd["displayName"] == "Euro / US Dollar Custom V1"

        forex_list = await db.list_instruments(category="FOREX")
        assert len(forex_list) == 20

        # Verify existing Forex and Crypto candles survived with composite IDs and no duplicates
        fx_candles = await db.get_candles("EXNESS:FOREX:EURUSD", "1h")
        assert len(fx_candles) == 1
        assert fx_candles[0]["close"] == 1.1042
        assert fx_candles[0]["instrumentId"] == "EXNESS:FOREX:EURUSD"

        migrated_candles = await db.get_candles("COINDCX:SPOT:BTCUSDT", "1h")
        assert len(migrated_candles) == 1
        assert migrated_candles[0]["close"] == 42300.0
        assert migrated_candles[0]["instrumentId"] == "COINDCX:SPOT:BTCUSDT"
        assert await db.get_candle_count() == 2

        # Verify data_gaps survived
        fx_gaps = await db.get_data_gaps("EXNESS:FOREX:EURUSD", "1h")
        assert len(fx_gaps) == 1
        assert fx_gaps[0]["notes"] == "Legacy v1 gap"

        # Verify settings survived
        saved_setting = await db.get_setting("chart_settings")
        assert saved_setting is not None
        assert saved_setting["value"]["logScale"] is True
        assert saved_setting["value"]["renkoBoxSize"] == 250
    finally:
        await db.close()

    # Re-open a second time to verify idempotence & zero duplicate candle insertion
    db2 = DatabaseManager(v1_db_path)
    await db2.initialize()
    try:
        assert await db2.get_candle_count() == 2
    finally:
        await db2.close()


def test_custom_and_seconds_timeframe_capability_and_aggregation() -> None:
    """Verify seconds intervals and custom m/h/D/W/M timeframes resolve and aggregate deterministically."""
    from app.market_data.aggregator import (
        compute_utc_bucket_start_ms,
        resolve_timeframe_capability,
    )

    # 1. Seconds capability resolves cleanly without inventing REST intervals
    cap_1s_spot = resolve_timeframe_capability("SPOT", "1s")
    cap_15s_fut = resolve_timeframe_capability("FUTURES", "15s")
    assert cap_1s_spot.source_timeframe == "TRADE"
    assert cap_15s_fut.provider_interval_code == "WS_TRADES"

    # 2. UTC bucket boundaries work cleanly for custom 1s, 3m, 3h, 2D, 2W, 3M
    ts_1s = compute_utc_bucket_start_ms(1704067205_987, "1s")
    assert ts_1s == 1704067205_000
    assert compute_utc_bucket_start_ms(1704067209_500, "5s") == 1704067205_000
    assert compute_utc_bucket_start_ms(1704067200_000 + 2 * 3_600_000, "3h") == 1704067200_000

    # 3. Deterministic 3h aggregation from 1h source bars & 3m aggregation from 1m source bars
    base_ms = 1704067200_000
    bars_1h = _make_source_candles("COINDCX:FUTURES:BTCUSDT", "1h", base_ms, 3_600_000, 6)
    agg_3h, gaps_3h = aggregate_candles(bars_1h, "1h", "3h")
    assert len(gaps_3h) == 0
    assert len(agg_3h) == 2
    assert agg_3h[0].open == bars_1h[0].open
    assert agg_3h[0].close == bars_1h[2].close
    assert agg_3h[0].high == max(b.high for b in bars_1h[:3])
    assert agg_3h[0].low == min(b.low for b in bars_1h[:3])
    assert agg_3h[0].volume == pytest.approx(sum(b.volume for b in bars_1h[:3]))

    bars_1m = _make_source_candles("COINDCX:SPOT:BTCUSDT", "1m", base_ms, 60_000, 6)
    agg_3m, gaps_3m = aggregate_candles(bars_1m, "1m", "3m")
    assert len(gaps_3m) == 0
    assert len(agg_3m) == 2
    assert agg_3m[1].open_time_ms == base_ms + 3 * 60_000
