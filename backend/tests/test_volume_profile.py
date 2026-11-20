"""Tests for Institutional Volume Profile (VRVP/FRVP) Engine.

Strictly verifies:
- Binance: Uses genuine executed exchange traded volume (REAL_VOLUME).
- Forex: Uses intra-candle derived volume from price movement & tick density (INTRA_CANDLE_VOLUME).
- POC (Point of Control), VAH (Value Area High), VAL (Value Area Low) 70% calculation.
"""

from __future__ import annotations

from pathlib import Path
from unittest.mock import patch

import pytest

from app.db import DatabaseManager, CandleInput
from app.market_data import MarketDataService


@pytest.mark.asyncio
async def test_volume_profile_binance_real_volume(tmp_path: Path) -> None:
    """Verify Volume Profile on Binance uses genuine executed traded volume."""
    db_file = tmp_path / "test_vp_binance.sqlite3"
    db = DatabaseManager(db_file)
    await db.initialize()
    await db.sync_binance_catalog()

    service = MarketDataService()

    # Insert synthetic candles with known real volumes
    now_ms = 1_700_000_000_000
    candles = [
        CandleInput(
            symbol="BINANCE:SPOT:BTCUSD",
            timeframe="15m",
            open_time_ms=now_ms + (i * 900_000),
            open=65000.0 + (i * 10),
            high=65050.0 + (i * 10),
            low=64950.0 + (i * 10),
            close=65020.0 + (i * 10),
            volume=10.0 * (i + 1),  # Real volume
            is_complete=True,
            source="BINANCE_SPOT_REST",
        )
        for i in range(10)
    ]
    await db.insert_candles_batch(candles)

    vp = await service.get_volume_profile_data(
        db=db,
        identifier="BINANCE:SPOT:BTCUSD",
        timeframe="15m",
        limit=50,
        rows_count=50,
        value_area_pct=0.70,
    )

    assert vp["hasData"] is True
    assert vp["provider"] == "BINANCE"
    assert vp["volumeType"] == "REAL_VOLUME"
    assert "Real Traded Volume" in vp["sourceLabel"]
    assert vp["totalVolume"] > 0
    assert len(vp["rows"]) == 50
    assert vp["pocPrice"] > 0
    assert vp["vahPrice"] >= vp["pocPrice"]
    assert vp["valPrice"] <= vp["pocPrice"]
    assert vp["valueAreaVolume"] >= vp["totalVolume"] * 0.69

    # Verify rows contain buy/sell split and boolean flags
    poc_found = False
    for r in vp["rows"]:
        assert "price" in r
        assert "buyVolume" in r
        assert "sellVolume" in r
        assert "totalVolume" in r
        assert "inValueArea" in r
        if r["isPoc"]:
            poc_found = True
            assert r["price"] == vp["pocPrice"]
    assert poc_found is True

    await db.close()


@pytest.mark.asyncio
async def test_volume_profile_forex_intra_candle_volume(tmp_path: Path) -> None:
    """Verify Volume Profile on Forex (Exness OTC) derives intra-candle volume."""
    db_file = tmp_path / "test_vp_forex.sqlite3"
    db = DatabaseManager(db_file)
    await db.initialize()

    service = MarketDataService()

    # Insert synthetic 1m candles for EURUSD (Forex) with volume=0 (OTC Quotes)
    now_ms = 1_700_000_000_000
    inst_id = "EXNESS:FOREX:EURUSD"
    candles_1m = [
        CandleInput(
            symbol=inst_id,
            timeframe="1m",
            open_time_ms=now_ms + (i * 60_000),
            open=1.0850 + (i * 0.0002),
            high=1.0860 + (i * 0.0002),
            low=1.0840 + (i * 0.0002),
            close=1.0855 + (i * 0.0002),
            volume=0.0,  # Forex OTC quotes have 0 exchange volume
            is_complete=True,
            source="EXNESS_API",
        )
        for i in range(30)
    ]
    await db.insert_candles_batch(candles_1m)

    vp = await service.get_volume_profile_data(
        db=db,
        identifier=inst_id,
        timeframe="15m",
        limit=50,
        rows_count=40,
        value_area_pct=0.70,
    )

    assert vp["hasData"] is True
    assert vp["volumeType"] == "INTRA_CANDLE_VOLUME"
    assert "Intra-Candle" in vp["sourceLabel"]
    # Even though c.volume was 0, intra-candle volume was derived from price dispersion
    assert vp["totalVolume"] > 0
    assert len(vp["rows"]) == 40
    assert vp["pocPrice"] > 0
    assert vp["vahPrice"] >= vp["pocPrice"]
    assert vp["valPrice"] <= vp["pocPrice"]

    await db.close()


@pytest.mark.asyncio
async def test_volume_profile_api_endpoint(tmp_path: Path) -> None:
    """Verify GET /api/v1/volume-profile HTTP endpoint handles requests."""
    from starlette.testclient import TestClient
    from app.server import create_app
    from app.config import BackendSettings

    db_file = tmp_path / "test_vp_api.sqlite3"
    db = DatabaseManager(db_file)
    await db.initialize()
    await db.sync_binance_catalog()

    # Insert a sample candle
    await db.insert_candles_batch([
        CandleInput(
            symbol="BINANCE:SPOT:BTCUSD",
            timeframe="1h",
            open_time_ms=1_700_000_000_000,
            open=65000.0,
            high=65200.0,
            low=64800.0,
            close=65100.0,
            volume=50.0,
            is_complete=True,
            source="BINANCE_SPOT_REST",
        )
    ])

    app = create_app(BackendSettings(db_path_override=db_file, session_token="test-token"))
    with TestClient(app) as client:
        resp = client.get(
            "/api/v1/volume-profile",
            params={
                "symbol": "BTCUSD",
                "instrumentId": "BINANCE:SPOT:BTCUSD",
                "timeframe": "1h",
                "rows": 30,
            },
            headers={"Authorization": "Bearer test-token"},
        )
        assert resp.status_code == 200
        data = resp.json()
        assert data["hasData"] is True
        assert data["provider"] == "BINANCE"
        assert data["volumeType"] == "REAL_VOLUME"
        assert len(data["rows"]) == 30

    await db.close()

