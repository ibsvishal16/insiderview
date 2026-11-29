"""Tests for GET /api/v1/heatmap REST API endpoint."""

from __future__ import annotations

from pathlib import Path
import httpx
import pytest

from app.config import BackendSettings
from app.db import HeatmapSnapshotInput
from app.server import create_app


@pytest.fixture
def test_settings(tmp_path: Path) -> BackendSettings:
    return BackendSettings(
        host="127.0.0.1",
        port=54321,
        session_token="heatmap-api-test-token-0123456789",
        app_data_dir=tmp_path / "InsiderviewHeatmapTest",
    )


@pytest.mark.asyncio
async def test_heatmap_api_auth_required(test_settings: BackendSettings) -> None:
    app = create_app(test_settings)
    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            # Missing auth header -> 401
            res_no_auth = await client.get("/api/v1/heatmap", params={"symbol": "BTCUSDT"})
            assert res_no_auth.status_code == 401

            # Invalid auth token -> 403
            res_bad_auth = await client.get(
                "/api/v1/heatmap",
                params={"symbol": "BTCUSDT"},
                headers={"Authorization": "Bearer wrong-token"},
            )
            assert res_bad_auth.status_code == 403


@pytest.mark.asyncio
async def test_heatmap_api_missing_identifier(test_settings: BackendSettings) -> None:
    app = create_app(test_settings)
    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        headers = {"Authorization": f"Bearer {test_settings.session_token}"}
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            res = await client.get("/api/v1/heatmap", headers=headers)
            assert res.status_code == 400


@pytest.mark.asyncio
async def test_heatmap_api_exness_unsupported_honest_flag(test_settings: BackendSettings) -> None:
    app = create_app(test_settings)
    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        headers = {"Authorization": f"Bearer {test_settings.session_token}"}
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            res = await client.get(
                "/api/v1/heatmap",
                params={"instrumentId": "EXNESS:FOREX:EURUSD"},
                headers=headers,
            )
            assert res.status_code == 200
            data = res.json()
            assert data["available"] is False
            assert "quote-only" in data["reason"].lower()
            assert data["columns"] == []
            assert data["gaps"] == []
            assert data["maxObservedQty"] == 0.0


@pytest.mark.asyncio
async def test_heatmap_api_coindcx_snapshots_and_gap_integrity(test_settings: BackendSettings) -> None:
    app = create_app(test_settings)
    async with app.router.lifespan_context(app):
        # Seed test instrument
        await app.state.db.sync_coindcx_instruments([
            {
                "id": "COINDCX:SPOT:BTCUSDT",
                "symbol": "BTCUSDT",
                "display_name": "Bitcoin Spot",
                "asset_category": "CRYPTO",
                "base_currency": "BTC",
                "quote_currency": "USDT",
                "data_provider": "COINDCX",
                "product_type": "SPOT",
                "provider_symbol": "BTCUSDT",
                "provider_pair": "B-BTC_USDT",
                "pip_size": 0.01,
                "price_precision": 2,
                "quantity_precision": 5,
                "is_active": True,
                "feed_status": "ACTIVE",
            }
        ])

        t0 = 1_700_000_000_000
        # Seed 2 normal snapshots and 1 sequence gap snapshot
        await app.state.db.insert_heatmap_snapshots([
            HeatmapSnapshotInput(
                instrument_id="COINDCX:SPOT:BTCUSDT",
                symbol="BTCUSDT",
                provider="COINDCX",
                product_type="SPOT",
                timestamp_ms=t0,
                tick_size=0.01,
                best_bid=90000.0,
                best_ask=90005.0,
                midpoint=90002.5,
                sequence_vs=10,
                bids=[[90000.0, 5.0], [89995.0, 3.0]],
                asks=[[90005.0, 4.0], [90010.0, 2.0]],
                provenance="COINDCX_SPOT_L2_SNAPSHOT",
                completeness_status="COMPLETE",
            ),
            HeatmapSnapshotInput(
                instrument_id="COINDCX:SPOT:BTCUSDT",
                symbol="BTCUSDT",
                provider="COINDCX",
                product_type="SPOT",
                timestamp_ms=t0 + 2000,
                tick_size=0.01,
                best_bid=90001.0,
                best_ask=90006.0,
                midpoint=90003.5,
                sequence_vs=11,
                bids=[[90001.0, 6.0]],
                asks=[[90006.0, 8.0]],
                provenance="COINDCX_SPOT_L2_SNAPSHOT",
                completeness_status="COMPLETE",
            ),
            HeatmapSnapshotInput(
                instrument_id="COINDCX:SPOT:BTCUSDT",
                symbol="BTCUSDT",
                provider="COINDCX",
                product_type="SPOT",
                timestamp_ms=t0 + 4000,
                tick_size=0.01,
                best_bid=0.0,
                best_ask=0.0,
                midpoint=0.0,
                sequence_vs=0,
                bids=[],
                asks=[],
                provenance="GAP_RESYNC",
                completeness_status="RECONNECT_GAP",
                has_missing_data=True,
                gap_start_ms=t0 + 2500,
                gap_end_ms=t0 + 4000,
            ),
        ])

        transport = httpx.ASGITransport(app=app)
        headers = {"Authorization": f"Bearer {test_settings.session_token}"}
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            res = await client.get(
                "/api/v1/heatmap",
                params={"instrumentId": "COINDCX:SPOT:BTCUSDT"},
                headers=headers,
            )
            assert res.status_code == 200
            data = res.json()
            assert data["available"] is True
            assert len(data["columns"]) == 3
            assert data["maxObservedQty"] == 8.0
            assert len(data["gaps"]) == 1
            assert data["gaps"][0]["startMs"] == t0 + 2500
            assert data["gaps"][0]["endMs"] == t0 + 4000
            assert data["columns"][2]["hasMissingData"] is True

            # Test with priceStep aggregation
            res_agg = await client.get(
                "/api/v1/heatmap",
                params={"instrumentId": "COINDCX:SPOT:BTCUSDT", "priceStep": 10.0},
                headers=headers,
            )
            assert res_agg.status_code == 200
            data_agg = res_agg.json()
            assert data_agg["priceStep"] == 10.0
            # In column 0: bids at 90000 (5.0) and 89995 (3.0) -> bucket 90000: 5.0, 89990: 3.0
            col0_bids = data_agg["columns"][0]["bids"]
            assert len(col0_bids) >= 1


@pytest.mark.asyncio
async def test_heatmap_api_binance_spot_and_futures_live_capture_and_isolation(
    test_settings: BackendSettings,
) -> None:
    """Verify Binance Spot & Futures L2 depth events capture genuine isolated heatmap snapshots, flush to SQLite, and serve via GET /api/v1/heatmap."""
    from unittest.mock import patch
    from app.market_data.binance.ws import BinanceFeedInterruptionEvent

    app = create_app(test_settings)
    async with app.router.lifespan_context(app):
        ms = app.state.market_service
        assert ms.heatmap_collector is not None

        t0 = 1_795_800_000_000
        spot_id = "BINANCE:SPOT:BTCUSDT"
        fut_id = "BINANCE:FUTURES:BTCUSDT"

        # 1. Seed synchronized Spot & Futures Binance order books and capture via _on_live_depth_event
        spot_book = ms.orderbook_engine.ensure_book(
            instrument_id=spot_id,
            symbol="BTCUSDT",
            provider="BINANCE",
            product_type="SPOT",
            provider_pair="BTCUSDT",
            tick_size=0.01,
        )
        fut_book = ms.orderbook_engine.ensure_book(
            instrument_id=fut_id,
            symbol="BTCUSDT",
            provider="BINANCE",
            product_type="FUTURES",
            provider_pair="BTCUSDT",
            tick_size=0.1,
        )

        spot_book.apply_rest_snapshot(
            bids=[[96000.0, 4.2], [95990.0, 3.0]],
            asks=[[96005.0, 2.5], [96010.0, 5.0]],
            vs=100,
            ts_ms=t0,
        )
        fut_book.apply_rest_snapshot(
            bids=[[96100.0, 11.0], [96090.0, 6.0]],
            asks=[[96105.0, 8.5], [96115.0, 4.0]],
            vs=200,
            ts_ms=t0,
        )

        await ms._on_live_depth_event(
            "SPOT",
            spot_id,
            "depth-update",
            {"vs": 101, "first_u": 101, "ts": t0 + 2000, "bids": [[96000.0, 5.75]], "asks": [[96005.0, 3.10]]},
            t0 + 2000,
        )
        await ms._on_live_depth_event(
            "FUTURES",
            fut_id,
            "depth-update",
            {"vs": 201, "first_u": 201, "pu": 200, "ts": t0 + 2000, "bids": [[96100.0, 14.25]], "asks": [[96105.0, 9.50]]},
            t0 + 2000,
        )

        # Simulate Binance Spot feed interruption -> gap marker recorded ONLY on Spot (Futures stays healthy)
        with patch.object(ms, "_schedule_orderbook_resync"):
            await ms._on_binance_feed_interruption(
                BinanceFeedInterruptionEvent(
                    product_type="SPOT",
                    instrument_id=spot_id,
                    symbol="BTCUSDT",
                    interruption_type="DEPTH_SEQUENCE_GAP",
                    start_time_ms=t0 + 4000,
                    end_time_ms=t0 + 8000,
                    last_known_depth_update_id=101,
                    applicable_integrity_status="HISTORICAL_DEPTH_UNAVAILABLE",
                    recovery_fidelity="DEPTH_RESYNC_REQUIRED",
                    details="Synthetic sequence gap test",
                )
            )

        # Recover Spot book cleanly and capture post-gap snapshot
        spot_book.apply_rest_snapshot(
            bids=[[96002.0, 6.0]],
            asks=[[96006.0, 4.0]],
            vs=300,
            ts_ms=t0 + 10000,
        )
        await ms._capture_heatmap_snapshot(spot_book, now_ms=t0 + 10000, force=True)

        await ms.flush_heatmap_snapshots()
        assert ms.heatmap_collector.flushed_count >= 4

        transport = httpx.ASGITransport(app=app)
        headers = {"Authorization": f"Bearer {test_settings.session_token}"}
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            r_spot = await client.get(
                "/api/v1/heatmap",
                params={"instrumentId": spot_id},
                headers=headers,
            )
            assert r_spot.status_code == 200
            spot_data = r_spot.json()
            assert spot_data["available"] is True
            assert spot_data["provider"] == "BINANCE"
            assert spot_data["productType"] == "SPOT"
            assert "binance" in spot_data["methodologyNote"].lower()
            assert len(spot_data["gaps"]) == 1
            assert any(c.get("provenance") == "BINANCE_SPOT_L2_SNAPSHOT" for c in spot_data["columns"])
            assert any(c.get("provenance") == "BINANCE_SPOT_RECONNECT_GAP" for c in spot_data["columns"])

            r_fut = await client.get(
                "/api/v1/heatmap",
                params={"instrumentId": fut_id},
                headers=headers,
            )
            assert r_fut.status_code == 200
            fut_data = r_fut.json()
            assert fut_data["available"] is True
            assert fut_data["provider"] == "BINANCE"
            assert fut_data["productType"] == "FUTURES"
            assert fut_data["gaps"] == []
            assert any(c.get("provenance") == "BINANCE_FUTURES_L2_SNAPSHOT" for c in fut_data["columns"])
            assert fut_data["columns"][0]["bids"][0][0] == 96100.0


@pytest.mark.asyncio
async def test_heatmap_collector_preserves_full_deep_orderbook_levels(
    test_settings: BackendSettings,
) -> None:
    """Verify default HeatmapSnapshotCollector retains >=200/500 price levels instead of truncating at 100."""
    from app.market_data.heatmap_store import DEFAULT_HEATMAP_MAX_LEVELS_PER_SIDE, HeatmapSnapshotCollector
    from app.market_data.orderbook_engine import OrderBookEngine

    assert DEFAULT_HEATMAP_MAX_LEVELS_PER_SIDE >= 500
    collector = HeatmapSnapshotCollector(capture_interval_ms=1000)
    assert collector.max_levels_per_side >= 500

    engine = OrderBookEngine()
    book = engine.ensure_book(
        instrument_id="BINANCE:FUTURES:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="FUTURES",
        provider_pair="BTCUSDT",
        tick_size=0.1,
    )
    bids = [(59500.0 - i * 0.5, 1.0) for i in range(450)]
    asks = [(59501.0 + i * 0.5, 1.0) for i in range(450)]
    book.apply_rest_snapshot(bids=bids, asks=asks, vs=100, ts_ms=1_795_800_000_000)
    col = collector.capture_from_book(book, now_ms=1_795_800_000_000, force=True)
    assert col is not None
    assert len(col["bids"]) == 450
    assert len(col["asks"]) == 450
