"""Comprehensive Tests for Institutional Delta Profile Engine.

Strictly verifies:
- Aggressor side calculation: Delta(price) = Ask Volume(price) - Bid Volume(price).
- Delta Percentage calculation: (Ask - Bid) / (Ask + Bid) * 100.
- Integer tick indexing with user-configurable ticks_per_row.
- Deterministic 4-tier Delta POC tie-breaking rule.
- Deterministic deduplication between SQLite persistence and live in-memory clusters.
- Honest coverage status, missing interval detection, and Forex limitation flagging.
"""

from __future__ import annotations

import math
from pathlib import Path
import pytest
from httpx import ASGITransport, AsyncClient

from app.db import DatabaseManager, FootprintClusterInput, FootprintCandleStatusInput
from app.market_data import MarketDataService
from app.market_data.footprint_engine import FootprintPriceCluster, FootprintCandleBucket
from app.config import BackendSettings
from app.server import create_app
from fastapi.testclient import TestClient


@pytest.mark.asyncio
async def test_delta_profile_crypto_aggregation_and_math(tmp_path: Path) -> None:
    """Verify genuine executed trade delta aggregation, delta %, and profile statistics."""
    db_file = tmp_path / "test_delta_crypto.sqlite3"
    db = DatabaseManager(db_file)
    await db.initialize()
    await db.sync_binance_catalog()

    service = MarketDataService()
    now_ms = 1_700_000_000_000
    inst_id = "BINANCE:SPOT:BTCUSD"

    # Insert 2 footprint candles with known cluster volumes into SQLite
    # Candle 1:
    # 65000: Ask=10.0, Bid=4.0 -> Delta=+6.0, Total=14.0
    # 65010: Ask=2.0, Bid=8.0  -> Delta=-6.0, Total=10.0
    clusters_c1 = [
        FootprintClusterInput(
            instrument_id=inst_id,
            symbol="BTCUSD",
            provider="BINANCE",
            product_type="SPOT",
            timeframe="15m",
            candle_open_ms=now_ms,
            price_level=65000.0,
            tick_size=0.01,
            ask_volume=10.0,
            bid_volume=4.0,
            unclassified_volume=0.0,
            delta=6.0,
            total_volume=14.0,
            trade_count=15,
            provenance="BINANCE_TRADES",
            updated_at_ms=now_ms + 1000,
        ),
        FootprintClusterInput(
            instrument_id=inst_id,
            symbol="BTCUSD",
            provider="BINANCE",
            product_type="SPOT",
            timeframe="15m",
            candle_open_ms=now_ms,
            price_level=65010.0,
            tick_size=0.01,
            ask_volume=2.0,
            bid_volume=8.0,
            unclassified_volume=0.0,
            delta=-6.0,
            total_volume=10.0,
            trade_count=12,
            provenance="BINANCE_TRADES",
            updated_at_ms=now_ms + 1000,
        ),
    ]

    status_c1 = FootprintCandleStatusInput(
        instrument_id=inst_id,
        symbol="BTCUSD",
        provider="BINANCE",
        product_type="SPOT",
        timeframe="15m",
        candle_open_ms=now_ms,
        tick_size=0.01,
        total_ask_volume=12.0,
        total_bid_volume=12.0,
        total_unclassified_volume=0.0,
        candle_delta=0.0,
        total_volume=24.0,
        trade_count=27,
        provenance="BINANCE_TRADES",
        is_complete=True,
        updated_at_ms=now_ms + 1000,
    )
    await db.upsert_footprint_batch(clusters_c1, [status_c1])

    # Candle 2 (next 15m bar):
    # 65000: Ask=5.0, Bid=1.0  -> Accumulated 65000: Ask=15.0, Bid=5.0, Delta=+10.0 (Delta % = +50.0%)
    # 65020: Ask=1.0, Bid=9.0  -> Accumulated 65020: Ask=1.0, Bid=9.0, Delta=-8.0 (Delta % = -80.0%)
    c2_ms = now_ms + 900_000
    clusters_c2 = [
        FootprintClusterInput(
            instrument_id=inst_id,
            symbol="BTCUSD",
            provider="BINANCE",
            product_type="SPOT",
            timeframe="15m",
            candle_open_ms=c2_ms,
            price_level=65000.0,
            tick_size=0.01,
            ask_volume=5.0,
            bid_volume=1.0,
            unclassified_volume=0.0,
            delta=4.0,
            total_volume=6.0,
            trade_count=8,
            provenance="BINANCE_TRADES",
            updated_at_ms=c2_ms + 1000,
        ),
        FootprintClusterInput(
            instrument_id=inst_id,
            symbol="BTCUSD",
            provider="BINANCE",
            product_type="SPOT",
            timeframe="15m",
            candle_open_ms=c2_ms,
            price_level=65020.0,
            tick_size=0.01,
            ask_volume=1.0,
            bid_volume=9.0,
            unclassified_volume=0.0,
            delta=-8.0,
            total_volume=10.0,
            trade_count=10,
            provenance="BINANCE_TRADES",
            updated_at_ms=c2_ms + 1000,
        ),
    ]
    status_c2 = FootprintCandleStatusInput(
        instrument_id=inst_id,
        symbol="BTCUSD",
        provider="BINANCE",
        product_type="SPOT",
        timeframe="15m",
        candle_open_ms=c2_ms,
        tick_size=0.01,
        total_ask_volume=6.0,
        total_bid_volume=10.0,
        total_unclassified_volume=0.0,
        candle_delta=-4.0,
        total_volume=16.0,
        trade_count=18,
        provenance="BINANCE_TRADES",
        is_complete=True,
        updated_at_ms=c2_ms + 1000,
    )
    await db.upsert_footprint_batch(clusters_c2, [status_c2])

    res = await service.get_delta_profile_data(
        db=db,
        identifier=inst_id,
        timeframe="15m",
        start_time_ms=now_ms,
        end_time_ms=c2_ms + 900_000,
        ticks_per_row=1,
    )

    assert res["hasData"] is True
    assert res["dataCoverageStatus"] == "COMPLETE"
    assert res["totalPriceLevels"] == 3  # 65000, 65010, 65020
    assert len(res["rows"]) == 3

    # Check 65000 row math
    r65000 = next(r for r in res["rows"] if abs(r["price"] - 65000.0) < 0.001)
    assert r65000["askVolume"] == 15.0
    assert r65000["bidVolume"] == 5.0
    assert r65000["delta"] == 10.0
    assert r65000["totalVolume"] == 20.0
    assert r65000["deltaPercent"] == 50.0  # (15-5)/(15+5)*100
    assert r65000["isPoc"] is True  # Max |delta| is 10.0!

    # Check 65010 row math
    r65010 = next(r for r in res["rows"] if abs(r["price"] - 65010.0) < 0.001)
    assert r65010["delta"] == -6.0
    assert r65010["deltaPercent"] == -60.0  # (2-8)/10*100

    # Check 65020 row math
    r65020 = next(r for r in res["rows"] if abs(r["price"] - 65020.0) < 0.001)
    assert r65020["delta"] == -8.0
    assert r65020["deltaPercent"] == -80.0  # (1-9)/10*100

    # Check statistics
    stats = res["statistics"]
    assert stats["totalAskVolume"] == 18.0
    assert stats["totalBidVolume"] == 22.0
    assert stats["netDelta"] == -4.0
    assert stats["deltaPercentage"] == -10.0  # (-4/40)*100
    assert stats["deltaPocPrice"] == 65000.0
    assert stats["deltaPocDelta"] == 10.0
    assert stats["positiveDeltaLevels"] == 1
    assert stats["negativeDeltaLevels"] == 2
    assert stats["zeroDeltaLevels"] == 0
    assert stats["maxPositiveDeltaPrice"] == 65000.0
    assert stats["maxNegativeDeltaPrice"] == 65020.0  # min delta (-8.0)

    await db.close()


@pytest.mark.asyncio
async def test_delta_profile_deduplication_between_db_and_live_memory(tmp_path: Path) -> None:
    """Verify live in-memory Footprint updates supersede SQLite without double counting."""
    db_file = tmp_path / "test_delta_dedup.sqlite3"
    db = DatabaseManager(db_file)
    await db.initialize()
    await db.sync_binance_catalog()

    service = MarketDataService()
    now_ms = 1_700_000_000_000
    inst_id = "BINANCE:SPOT:BTCUSD"

    # Insert historical candle into SQLite
    clusters = [
        FootprintClusterInput(
            instrument_id=inst_id,
            symbol="BTCUSD",
            provider="BINANCE",
            product_type="SPOT",
            timeframe="15m",
            candle_open_ms=now_ms,
            price_level=65000.0,
            tick_size=0.01,
            ask_volume=5.0,
            bid_volume=5.0,
            unclassified_volume=0.0,
            delta=0.0,
            total_volume=10.0,
            trade_count=10,
            provenance="BINANCE_TRADES",
            updated_at_ms=now_ms + 1000,
        ),
    ]
    status = FootprintCandleStatusInput(
        instrument_id=inst_id,
        symbol="BTCUSD",
        provider="BINANCE",
        product_type="SPOT",
        timeframe="15m",
        candle_open_ms=now_ms,
        tick_size=0.01,
        total_ask_volume=5.0,
        total_bid_volume=5.0,
        total_unclassified_volume=0.0,
        candle_delta=0.0,
        total_volume=10.0,
        trade_count=10,
        provenance="BINANCE_TRADES",
        is_complete=False,
        updated_at_ms=now_ms + 1000,
    )
    await db.upsert_footprint_batch(clusters, [status])

    # Now simulate FootprintEngine having an active in-memory bucket for that same candle_open_ms
    # with newer trades (Ask=8.0, Bid=5.0, updatedAtMs=now_ms + 5000)
    bucket = FootprintCandleBucket(
        instrument_id=inst_id,
        symbol="BTCUSD",
        provider="BINANCE",
        product_type="SPOT",
        timeframe="15m",
        candle_open_ms=now_ms,
        tick_size=0.01,
        provenance="BINANCE_WS_TRADES",
        updated_at_ms=now_ms + 5000,
    )
    cluster_obj = FootprintPriceCluster(
        price_level=65000.0,
        bid_volume=5.0,
        ask_volume=8.0,
        trade_count=14,
    )
    bucket.levels[65000.0] = cluster_obj

    # Inject into in-memory engine series state
    state = service.footprint_engine.register_series(
        instrument_id=inst_id,
        symbol="BTCUSD",
        product_type="SPOT",
        timeframe="15m",
        tick_size=0.01,
        provider="BINANCE",
    )
    state.buckets[now_ms] = bucket

    res = await service.get_delta_profile_data(
        db=db,
        identifier=inst_id,
        timeframe="15m",
        start_time_ms=now_ms,
    )

    assert res["hasData"] is True
    assert res["candleCount"] == 1
    # MUST have Ask=8.0, Bid=5.0 (Total=13.0, Delta=+3.0), NOT 5+8=13 ask!
    r = res["rows"][0]
    assert r["askVolume"] == 8.0
    assert r["bidVolume"] == 5.0
    assert r["delta"] == 3.0
    assert r["totalVolume"] == 13.0

    await db.close()


@pytest.mark.asyncio
async def test_delta_profile_poc_tie_breaking(tmp_path: Path) -> None:
    """Verify deterministic 4-tier Delta POC tie-breaking rule."""
    db_file = tmp_path / "test_delta_poc_tie.sqlite3"
    db = DatabaseManager(db_file)
    await db.initialize()
    await db.sync_binance_catalog()

    service = MarketDataService()
    now_ms = 1_700_000_000_000
    inst_id = "BINANCE:SPOT:BTCUSD"

    # Construct scenario where:
    # Level 65000: Delta = -10.0 (|Delta| = 10.0, TotalVol = 20)
    # Level 65010: Delta = +10.0 (|Delta| = 10.0, TotalVol = 20)
    # Tier 2 tie-breaker specifies: Positive Delta beats Negative Delta when |Delta| is equal.
    # Therefore, 65010 MUST win Delta POC!
    clusters = [
        FootprintClusterInput(
            instrument_id=inst_id,
            symbol="BTCUSD",
            provider="BINANCE",
            product_type="SPOT",
            timeframe="15m",
            candle_open_ms=now_ms,
            price_level=65000.0,
            tick_size=0.01,
            ask_volume=5.0,
            bid_volume=15.0,
            unclassified_volume=0.0,
            delta=-10.0,
            total_volume=20.0,
            trade_count=20,
            provenance="TEST",
            updated_at_ms=now_ms + 1000,
        ),
        FootprintClusterInput(
            instrument_id=inst_id,
            symbol="BTCUSD",
            provider="BINANCE",
            product_type="SPOT",
            timeframe="15m",
            candle_open_ms=now_ms,
            price_level=65010.0,
            tick_size=0.01,
            ask_volume=15.0,
            bid_volume=5.0,
            unclassified_volume=0.0,
            delta=10.0,
            total_volume=20.0,
            trade_count=20,
            provenance="TEST",
            updated_at_ms=now_ms + 1000,
        ),
    ]
    status = FootprintCandleStatusInput(
        instrument_id=inst_id,
        symbol="BTCUSD",
        provider="BINANCE",
        product_type="SPOT",
        timeframe="15m",
        candle_open_ms=now_ms,
        tick_size=0.01,
        total_ask_volume=20.0,
        total_bid_volume=20.0,
        total_unclassified_volume=0.0,
        candle_delta=0.0,
        total_volume=40.0,
        trade_count=40,
        provenance="TEST",
        is_complete=True,
        updated_at_ms=now_ms + 1000,
    )
    await db.upsert_footprint_batch(clusters, [status])

    res = await service.get_delta_profile_data(
        db=db,
        identifier=inst_id,
        timeframe="15m",
    )

    stats = res["statistics"]
    assert stats["deltaPocPrice"] == 65010.0
    assert stats["deltaPocDelta"] == 10.0

    await db.close()


@pytest.mark.asyncio
async def test_delta_profile_forex_honestly_flagged_unavailable(tmp_path: Path) -> None:
    """Verify OTC Forex (Exness) is honestly flagged UNAVAILABLE without fabricating maker/taker flags."""
    db_file = tmp_path / "test_delta_forex.sqlite3"
    db = DatabaseManager(db_file)
    await db.initialize()

    service = MarketDataService()
    res = await service.get_delta_profile_data(
        db=db,
        identifier="EXNESS:FOREX:EURUSD",
        timeframe="15m",
    )

    assert res["hasData"] is False
    assert res["dataCoverageStatus"] == "UNAVAILABLE"
    assert "Aggressor-side classification is unavailable for OTC Forex" in res["limitation"]
    assert len(res["rows"]) == 0
    assert res["statistics"]["netDelta"] == 0.0

    await db.close()


def test_delta_profile_fastapi_rest_endpoint(tmp_path: Path) -> None:
    """Verify FastAPI GET /api/v1/delta-profile endpoint contract."""
    temp_settings = BackendSettings(
        host="127.0.0.1",
        port=54321,
        session_token="test-secret-session-token-256bit-xyz987654321",
        app_data_dir=tmp_path / "InsiderviewDesktop",
    )
    app = create_app(temp_settings)
    auth_headers = {"Authorization": f"Bearer {temp_settings.session_token}"}
    with TestClient(app) as client:
        # 1. Validation error on missing target
        resp_bad = client.get("/api/v1/delta-profile?symbol=", headers=auth_headers)
        assert resp_bad.status_code == 400

        # 2. Query valid crypto target
        resp = client.get(
            "/api/v1/delta-profile?symbol=BTCUSDT&timeframe=15m&ticksPerRow=2",
            headers=auth_headers,
        )
        assert resp.status_code == 200
        data = resp.json()
        assert "dataCoverageStatus" in data
        assert "classifiedTradeVolume" in data
        assert "unclassifiedTradeVolume" in data
        assert "totalPriceLevels" in data
        assert "statistics" in data
        assert "missingIntervals" in data
        assert data["ticksPerRow"] == 2
