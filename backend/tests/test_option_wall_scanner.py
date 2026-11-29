"""Tests for Multi-Instrument Option Chain OI Support/Resistance & GEX Wall Scanner."""

from __future__ import annotations

import pytest

from app.market_data.options.wall_scanner import (
    reset_option_wall_scanner_cache,
    scan_option_chain_walls,
)


@pytest.mark.asyncio
async def test_scan_option_chain_walls_ranks_nse_and_btc_by_wall_proximity():
    reset_option_wall_scanner_cache()

    sample_chains = {
        ("NIFTY", "NSE"): {
            "underlying": "NIFTY",
            "provider": "NSE",
            "spotPrice": 25605.0,
            "spotChange24hPct": 0.4,
            "selectedExpiry": "2026-12-03",
            "dte": 4,
            "pcrRatio": 1.12,
            "maxPainStrike": 25600.0,
            "putGammaWallStrike": 25600.0,  # 0.02% away -> AT_WALL (OI Support)
            "callGammaWallStrike": 25900.0,
            "putGexWallStrike": 25200.0,
            "callGexWallStrike": 26100.0,
            "netGexUsd": 1500000.0,
            "status": "LIVE",
            "dataProvenance": "EXCHANGE_REAL",
        },
        ("BTC", "DERIBIT"): {
            "underlying": "BTC",
            "provider": "DERIBIT",
            "spotPrice": 96100.0,
            "spotChange24hPct": -0.5,
            "selectedExpiry": "2026-12-25",
            "dte": 26,
            "pcrRatio": 0.91,
            "maxPainStrike": 95000.0,
            "putGammaWallStrike": 90000.0,
            "callGammaWallStrike": 100000.0,
            "putGexWallStrike": 92000.0,
            "callGexWallStrike": 96500.0,  # 0.42% away -> NEAR_WALL (GEX Call Wall)
            "netGexUsd": 5000000.0,
            "status": "LIVE",
            "dataProvenance": "EXCHANGE_REAL",
        },
        ("RELIANCE", "NSE"): {
            "underlying": "RELIANCE",
            "provider": "NSE",
            "spotPrice": 1300.0,
            "spotChange24hPct": 0.1,
            "selectedExpiry": "2026-12-24",
            "dte": 25,
            "pcrRatio": 0.85,
            "maxPainStrike": 1320.0,
            "putGammaWallStrike": 1200.0,
            "callGammaWallStrike": 1400.0,  # >7% away -> WATCH
            "putGexWallStrike": 1220.0,
            "callGexWallStrike": 1380.0,
            "netGexUsd": 250000.0,
            "status": "LIVE",
            "dataProvenance": "EXCHANGE_REAL",
        },
    }

    async def fake_fetcher(*, underlying: str, provider: str, fyers_provider=None):
        return sample_chains.get((underlying, provider), {"status": "UNAVAILABLE"})

    res = await scan_option_chain_walls(
        market="ALL",
        threshold_pct=1.0,
        wall_filter="ALL",
        chain_fetcher=fake_fetcher,
    )

    assert res["summary"]["scannedCount"] == 3
    assert res["summary"]["matchedCount"] == 2
    assert res["summary"]["atOiSupport"] == 1
    assert res["summary"]["atGexCallWall"] == 1

    # Closest AT_WALL sorted first
    assert res["results"][0]["underlying"] == "NIFTY"
    assert res["results"][0]["proximityStatus"] == "AT_WALL"
    assert res["results"][0]["nearestWallType"] == "OI_SUPPORT"

    assert res["results"][1]["underlying"] == "BTC"
    assert res["results"][1]["proximityStatus"] == "NEAR_WALL"
    assert res["results"][1]["nearestWallType"] == "GEX_CALL_WALL"

    # Far script is labeled WATCH
    assert res["results"][2]["underlying"] == "RELIANCE"
    assert res["results"][2]["proximityStatus"] == "WATCH"

    # Specific wall filter re-targets GEX_CALL_WALL distances
    filtered = await scan_option_chain_walls(
        market="ALL",
        threshold_pct=1.0,
        wall_filter="GEX_CALL_WALL",
        chain_fetcher=fake_fetcher,
    )
    assert filtered["results"][0]["underlying"] == "BTC"
    assert filtered["results"][0]["nearestWallType"] == "GEX_CALL_WALL"
