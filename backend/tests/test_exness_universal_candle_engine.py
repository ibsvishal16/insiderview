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


def test_forex_continuity_allows_weekends_but_flags_intraday_gaps() -> None:
    """Weekend market close and XAUUSD daily break must pass; weekday gaps must fail."""
    from datetime import datetime, timezone
    from app.market_data.aggregator import has_unexplained_forex_gap

    # Fri 2026-11-13 20:00 -> 21:00 -> Sun 2026-11-15 22:00 -> 23:00 (normal weekend)
    fri_20 = int(datetime(2026, 11, 13, 20, 0, tzinfo=timezone.utc).timestamp() * 1000)
    fri_21 = int(datetime(2026, 11, 13, 21, 0, tzinfo=timezone.utc).timestamp() * 1000)
    sun_22 = int(datetime(2026, 11, 15, 22, 0, tzinfo=timezone.utc).timestamp() * 1000)
    sun_23 = int(datetime(2026, 11, 15, 23, 0, tzinfo=timezone.utc).timestamp() * 1000)
    assert not has_unexplained_forex_gap(
        [
            {"openTimeMs": fri_20},
            {"openTimeMs": fri_21},
            {"openTimeMs": sun_22},
            {"openTimeMs": sun_23},
        ],
        "1h",
        "EURUSD",
    )

    # Weekday Swiss-cheese gap: Wed 11:00 -> 13:00 (12:00 missing)
    wed_11 = int(datetime(2026, 11, 25, 11, 0, tzinfo=timezone.utc).timestamp() * 1000)
    wed_13 = int(datetime(2026, 11, 25, 13, 0, tzinfo=timezone.utc).timestamp() * 1000)
    assert has_unexplained_forex_gap(
        [{"openTimeMs": wed_11}, {"openTimeMs": wed_13}],
        "1h",
        "EURUSD",
    )

    # XAUUSD 15m daily break 21:45 -> 23:00 UTC must NOT be flagged
    xau_2145 = int(datetime(2026, 11, 10, 21, 45, tzinfo=timezone.utc).timestamp() * 1000)
    xau_2300 = int(datetime(2026, 11, 10, 23, 0, tzinfo=timezone.utc).timestamp() * 1000)
    assert not has_unexplained_forex_gap(
        [{"openTimeMs": xau_2145}, {"openTimeMs": xau_2300}],
        "15m",
        "XAUUSD",
    )


@pytest.mark.asyncio
async def test_forex_gap_repair_and_watchlist_cache_protection(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Verify gapped Forex SQLite series auto-heals via Exness REST and limit=2 never truncates RAM cache."""
    from datetime import datetime, timezone
    from app.market_data.coindcx_candles import CandleCoverageMetadata
    from app.market_data.exness.normalizer import EXNESS_VOLUME_UNAVAILABLE_UNIT, ExnessHistoricalBar

    db_file = tmp_path / "test_fx_heal.sqlite3"
    db = DatabaseManager(db_file)
    await db.initialize()
    cache = BoundedMarketCache()
    service = MarketDataService()

    try:
        now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
        cur_hour_ms = (now_ms // 3_600_000) * 3_600_000
        # Seed 65 hours ending at cur_hour_ms, skipping BOTH -5h and -25h to simulate Swiss-cheese gaps
        missing_recent_ms = cur_hour_ms - 5 * 3_600_000
        missing_deep_ms = cur_hour_ms - 25 * 3_600_000
        seeded = [
            CandleInput(
                symbol="EXNESS:FOREX:GBPUSD",
                timeframe="1h",
                open_time_ms=cur_hour_ms - offset * 3_600_000,
                open=1.2600,
                high=1.2620,
                low=1.2590,
                close=1.2610,
                volume=0.0,
                is_complete=True,
                source="EXNESS_API_REST",
            )
            for offset in range(65, -1, -1)
            if (cur_hour_ms - offset * 3_600_000) not in (missing_recent_ms, missing_deep_ms)
        ]
        await db.insert_candles_batch(seeded)

        retrieve_calls: list[int] = []

        async def fake_retrieve_candles(**kwargs: Any) -> dict[str, Any]:
            req_limit = int(kwargs.get("limit", 10))
            retrieve_calls.append(req_limit)
            bars = [
                ExnessHistoricalBar(
                    instrument_id="EXNESS:FOREX:GBPUSD",
                    symbol="GBPUSD",
                    timeframe="1h",
                    open_time_ms=cur_hour_ms - off * 3_600_000,
                    open=1.2605,
                    high=1.2625,
                    low=1.2595,
                    close=1.2615,
                    executed_volume=None,
                    is_complete=off > 0,
                    price_basis="BID",
                    source="EXNESS_API_REST",
                )
                for off in range(min(req_limit - 1, 70), -1, -1)
            ]
            cov = CandleCoverageMetadata(
                instrumentId="EXNESS:FOREX:GBPUSD",
                symbol="GBPUSD",
                provider="EXNESS_API",
                productType="FOREX",
                timeframe="1h",
                isAggregated=False,
                sourceTimeframe="1h",
                volumeUnit=EXNESS_VOLUME_UNAVAILABLE_UNIT,
                retrievedCount=len(bars),
            )
            return {"bars": bars, "gaps": [], "coverage": cov, "errorCode": None, "error": None}

        monkeypatch.setattr(service.exness_provider.historical_candles, "retrieve_candles", fake_retrieve_candles)

        # 1. Watchlist poll (limit=2, force_refresh=True) must NOT truncate RAM cache to 2 bars
        wl_res = await service.get_or_backfill_candles(
            db=db,
            cache=cache,
            identifier="EXNESS:FOREX:GBPUSD",
            timeframe="1h",
            limit=2,
            auto_backfill=True,
            force_refresh=True,
        )
        assert wl_res["count"] == 2
        cached_after_wl = cache.get_series("EXNESS:FOREX:GBPUSD", "1h")
        assert cached_after_wl is not None and len(cached_after_wl) > 50

        # 2. Simulate cold RAM cache; chart requests limit=60 with auto_backfill=True
        # Must detect missing_deep_ms in SQLite, call Exness REST, and heal all missing bars!
        chart_res = await service.get_or_backfill_candles(
            db=db,
            cache=BoundedMarketCache(),
            identifier="EXNESS:FOREX:GBPUSD",
            timeframe="1h",
            limit=60,
            auto_backfill=True,
            force_refresh=False,
        )
        open_times = {c["openTimeMs"] for c in chart_res["candles"]}
        assert missing_recent_ms in open_times
        assert missing_deep_ms in open_times
        assert len(retrieve_calls) == 2
        assert retrieve_calls[1] >= 60
    finally:
        await db.close()


@pytest.mark.asyncio
async def test_exness_401_auto_reauth_and_seconds_capability() -> None:
    """Verify HTTP 401 triggers session clear + re-auth retry, and seconds TFs resolve cleanly."""
    import httpx
    from pydantic import SecretStr
    from app.market_data.exness.candles import ExnessHistoricalCandles, resolve_forex_capability
    from app.market_data.exness.config import ExnessConfig
    from app.market_data.exness.auth import ExnessAuthenticationService

    cap_15s = resolve_forex_capability("15s")
    assert cap_15s.is_native and cap_15s.provider_interval_code == "S15"
    cap_30s = resolve_forex_capability("30s")
    assert not cap_30s.is_native and cap_30s.source_timeframe == "15s"

    cfg = ExnessConfig(
        enabled=True,
        environment="real",
        account_id="20000075580",
        api_key=SecretStr("test-key"),
        api_secret=SecretStr("00" * 32),
        rest_base_url="https://mock.exness.test",
    )
    auth = ExnessAuthenticationService(cfg)
    candles_adapter = ExnessHistoricalCandles(config=cfg, auth_service=auth)

    call_log: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        call_log.append(f"{request.method} {request.url.path}")
        if request.url.path.endswith("/auth/token"):
            return httpx.Response(200, json={"access_token": "fresh-jwt-token", "expires_in": 3600})
        if call_log.count("GET /v1/market-data/accounts/20000075580/candles") == 1:
            return httpx.Response(401, json={"message": "token expired"})
        return httpx.Response(
            200,
            json={
                "candles": [
                    {
                        "time": "2026-11-26T08:00:00Z",
                        "open": 1.084,
                        "high": 1.085,
                        "low": 1.083,
                        "close": 1.0845,
                    }
                ]
            },
        )

    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(transport=transport) as client:
        res = await candles_adapter.retrieve_candles(
            instrument_id="EXNESS:FOREX:EURUSD",
            symbol="EURUSD",
            timeframe="1h",
            limit=10,
            http_client=client,
        )

    assert len(res["bars"]) == 1
    assert any(c.startswith("POST ") for c in call_log)
    assert call_log.count("GET /v1/market-data/accounts/20000075580/candles") == 2
