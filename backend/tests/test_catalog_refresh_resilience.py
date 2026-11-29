"""Test catalog refresh resilience against foreign key constraints and provider failures."""

from __future__ import annotations

from pathlib import Path
import pytest
from httpx import ASGITransport, AsyncClient

from app.config import BackendSettings
from app.db import DatabaseManager
from app.server import create_app


@pytest.mark.asyncio
async def test_fyers_catalog_sync_with_foreign_key_references(tmp_path: Path) -> None:
    """Verify sync_fyers_catalog handles lingering DHAN instruments with candle references gracefully."""
    db_file = tmp_path / "test_market_fk.sqlite3"
    db = DatabaseManager(db_file)
    await db.initialize()
    try:
        # Seed an obsolete DHAN instrument
        await db.connection.execute(
            """
            INSERT INTO instruments (
                id, symbol, display_name, asset_category,
                base_currency, quote_currency, data_provider,
                product_type, provider_symbol, provider_pair,
                pip_size, price_precision, quantity_precision,
                is_active, feed_status, last_discovered_at, provider_metadata_json, created_at
            ) VALUES (
                'DHAN:INDEX:TEST_FK', 'TEST_FK', 'Test FK', 'INDEX',
                'INR', 'INR', 'DHAN',
                'INDEX', 'TEST_FK', 'TEST_FK',
                0.05, 2, 0,
                1, 'OFFLINE_CATALOG', '2026-11-23T00:00:00Z', '{}', '2026-11-23T00:00:00Z'
            )
            """
        )
        # Seed a candle referencing it (would cause FOREIGN KEY constraint failed on hard delete)
        await db.connection.execute(
            """
            INSERT INTO candles (
                instrument_id, symbol, provider, product_type, timeframe,
                open_time_ms, open, high, low, close, volume, is_complete, source, ingested_at
            ) VALUES (
                'DHAN:INDEX:TEST_FK', 'TEST_FK', 'DHAN', 'INDEX', '1m',
                1700000000000, 100.0, 105.0, 95.0, 102.0, 50.0, 1, 'REST_HISTORICAL', '2026-11-23T00:00:00Z'
            )
            """
        )
        await db.connection.commit()

        # Execute sync_fyers_catalog - MUST NOT raise sqlite3.IntegrityError
        res = await db.sync_fyers_catalog()
        assert res["totalSynced"] > 0

        # Verify the referenced instrument was deprecated rather than crashing
        async with db.connection.execute(
            "SELECT is_active, feed_status FROM instruments WHERE id = 'DHAN:INDEX:TEST_FK'"
        ) as cur:
            row = await cur.fetchone()
            assert row is not None
            assert row[0] == 0  # is_active = 0
            assert row[1] == "DEPRECATED"
    finally:
        await db.close()


@pytest.mark.asyncio
async def test_instruments_refresh_endpoint_returns_200(tmp_path: Path) -> None:
    """Verify POST /api/v1/instruments/refresh returns HTTP 200 with catalog counts."""
    db_file = tmp_path / "test_api_market.sqlite3"
    token = "test-session-token-for-refresh-test"
    settings = BackendSettings(
        db_path=db_file,
        session_token=token,
    )
    app = create_app(settings)

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        # Before lifespan initialize, app needs initialize or hit endpoint within lifespan
        headers = {
            "Authorization": f"Bearer {token}",
            "Accept": "application/json",
        }
        # Run lifespan
        async with app.router.lifespan_context(app):
            resp = await client.post("/api/v1/instruments/refresh", headers=headers)
            assert resp.status_code == 200
            data = resp.json()
            assert "catalogCounts" in data
            assert "totalActiveInstruments" in data
            assert data["totalActiveInstruments"] > 0
            assert "FOREX" in data["catalogCounts"]
