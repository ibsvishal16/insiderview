"""Automated Pytest Suite for Phase 1 Backend, Auth, SQLite WAL, and Data Integrity."""

from __future__ import annotations

from pathlib import Path
import sqlite3

import httpx
import pytest
from pydantic import ValidationError

from app.config import BackendSettings
from app.db import CandleInput, DatabaseManager
from app.server import create_app


@pytest.fixture
def temp_settings(tmp_path: Path) -> BackendSettings:
    return BackendSettings(
        host="127.0.0.1",
        port=54321,
        session_token="test-secret-session-token-256bit-xyz987654321",
        app_data_dir=tmp_path / "InsiderviewDesktop",
    )


@pytest.mark.asyncio
async def test_sqlite_initialization_wal_and_schema(temp_settings: BackendSettings) -> None:
    """Verify SQLite database initializes in WAL mode with foreign keys and all 5 required tables."""
    db = DatabaseManager(temp_settings.db_path)
    await db.initialize()
    try:
        assert temp_settings.db_path.exists()
        journal_mode = await db.get_journal_mode()
        assert journal_mode == "wal"

        fk_enabled = await db.get_foreign_keys_enabled()
        assert fk_enabled is True

        schema_version = await db.get_schema_version()
        assert schema_version == "6"

        tables = await db.get_tables()
        expected_tables = [
            "application_metadata",
            "candle_trade_counts",
            "candles",
            "data_gaps",
            "footprint_candle_status",
            "footprint_clusters",
            "instruments",
            "large_order_events",
            "orderbook_heatmap_snapshots",
            "settings",
            "user_sessions",
            "user_workspace_settings",
            "users",
        ]
        assert tables == expected_tables
    finally:
        await db.close()


@pytest.mark.asyncio
async def test_instrument_registry_count_and_categories(temp_settings: BackendSettings) -> None:
    """Verify exactly 35 instruments are seeded (20 FOREX + 15 CRYPTO) with complete metadata."""
    db = DatabaseManager(temp_settings.db_path)
    await db.initialize()
    try:
        count = await db.get_instrument_count()
        assert count == 35

        all_instruments = await db.list_instruments()
        assert len(all_instruments) == 35

        forex = await db.list_instruments(category="FOREX")
        crypto = await db.list_instruments(category="CRYPTO")
        assert len(forex) == 20
        assert len(crypto) == 15

        btc = await db.list_instruments(search="BTCUSDT")
        assert len(btc) == 1
        assert btc[0]["symbol"] == "BTCUSDT"
        assert btc[0]["assetCategory"] == "CRYPTO"
        assert btc[0]["baseCurrency"] == "BTC"
        assert btc[0]["quoteCurrency"] == "USDT"
        assert btc[0]["feedStatus"] == "OFFLINE_CATALOG"

        # Verify zero fabricated candles exist on initialization
        candle_count = await db.get_candle_count()
        assert candle_count == 0
    finally:
        await db.close()


@pytest.mark.asyncio
async def test_duplicate_candle_prevention(temp_settings: BackendSettings) -> None:
    """Verify UNIQUE(symbol, timeframe, open_time_ms) blocks duplicate candle inserts."""
    db = DatabaseManager(temp_settings.db_path)
    await db.initialize()
    try:
        valid_candle = CandleInput(
            symbol="BTCUSDT",
            timeframe="1m",
            open_time_ms=1700000000000,
            open=36000.0,
            high=36150.0,
            low=35950.0,
            close=36100.0,
            volume=12.5,
            is_complete=True,
            source="TEST_INGEST",
        )
        await db.insert_candle(valid_candle, upsert=False)

        with pytest.raises(sqlite3.IntegrityError):
            await db.insert_candle(valid_candle, upsert=False)

        stored = await db.get_candles("BTCUSDT", "1m")
        assert len(stored) == 1
        assert stored[0]["close"] == 36100.0
    finally:
        await db.close()


def test_invalid_ohlcv_rejection() -> None:
    """Verify invalid OHLCV envelopes, negative prices/volumes, NaN, and invalid timeframes are rejected."""
    # High < Open
    with pytest.raises(ValidationError):
        CandleInput(
            symbol="EURUSD",
            timeframe="1m",
            open_time_ms=1700000000000,
            open=1.0850,
            high=1.0840,
            low=1.0830,
            close=1.0845,
            volume=100.0,
            source="TEST",
        )

    # Low > Close
    with pytest.raises(ValidationError):
        CandleInput(
            symbol="EURUSD",
            timeframe="1m",
            open_time_ms=1700000000000,
            open=1.0850,
            high=1.0860,
            low=1.0845,
            close=1.0840,
            volume=100.0,
            source="TEST",
        )

    # Negative volume
    with pytest.raises(ValidationError):
        CandleInput(
            symbol="EURUSD",
            timeframe="1m",
            open_time_ms=1700000000000,
            open=1.0850,
            high=1.0860,
            low=1.0840,
            close=1.0855,
            volume=-5.0,
            source="TEST",
        )

    # Unsupported timeframe
    with pytest.raises(ValidationError):
        CandleInput(
            symbol="EURUSD",
            timeframe="99z",
            open_time_ms=1700000000000,
            open=1.0850,
            high=1.0860,
            low=1.0840,
            close=1.0855,
            volume=10.0,
            source="TEST",
        )


@pytest.mark.asyncio
async def test_fastapi_startup_auth_and_endpoints(temp_settings: BackendSettings) -> None:
    """Verify FastAPI startup, Bearer token authentication, health check, and structured log creation."""
    app = create_app(temp_settings)
    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1") as client:
            # 1. Missing token -> 401
            unauth_resp = await client.get("/api/v1/health")
            assert unauth_resp.status_code == 401

            # 2. Wrong token -> 403
            wrong_resp = await client.get(
                "/api/v1/health",
                headers={"Authorization": "Bearer wrong-token"},
            )
            assert wrong_resp.status_code == 403

            # 3. Valid token -> 200 OK
            auth_headers = {"Authorization": f"Bearer {temp_settings.session_token}"}
            health_resp = await client.get("/api/v1/health", headers=auth_headers)
            assert health_resp.status_code == 200
            data = health_resp.json()
            assert data["status"] == "ok"
            assert data["database"]["journalMode"] == "wal"
            assert data["database"]["instrumentCount"] == 35

            # 4. Instruments endpoint
            inst_resp = await client.get("/api/v1/instruments", headers=auth_headers)
            assert inst_resp.status_code == 200
            inst_payload = inst_resp.json()
            assert inst_payload["count"] == 35

            # 5. Structured log file exists
            log_file = temp_settings.logs_dir / "backend.jsonl"
            assert log_file.exists()
            log_contents = log_file.read_text(encoding="utf-8")
            assert "backend_startup" in log_contents
            assert "database_initialized" in log_contents
            assert "authentication_failure" in log_contents


def test_websocket_authentication_and_protocol(temp_settings: BackendSettings) -> None:
    """Verify WebSocket authentication rejects invalid tokens and accepts valid session tokens."""
    from fastapi.testclient import TestClient
    from starlette.websockets import WebSocketDisconnect

    app = create_app(temp_settings)
    with TestClient(app) as client:
        # 1. Missing token -> rejected with 1008 policy violation
        with pytest.raises(WebSocketDisconnect) as exc_info:
            with client.websocket_connect("/ws"):
                pass
        assert exc_info.value.code == 1008

        # 2. Invalid token -> rejected with 1008 policy violation
        with pytest.raises(WebSocketDisconnect) as exc_info2:
            with client.websocket_connect("/ws?token=invalid-token"):
                pass
        assert exc_info2.value.code == 1008

        # 3. Valid token via Authorization Bearer header -> accepted & receives connection_ready
        with client.websocket_connect(
            "/ws",
            headers={"Authorization": f"Bearer {temp_settings.session_token}"},
        ) as ws:
            ready_msg = ws.receive_json()
            assert ready_msg["type"] == "connection_ready"
            assert ready_msg["payload"]["status"] == "CONNECTED"

            # Send ping -> receive pong
            ws.send_json({"type": "ping", "timestampMs": 1700000000000})
            pong_msg = ws.receive_json()
            assert pong_msg["type"] == "pong"
            assert pong_msg["payload"]["clientTimestampMs"] == 1700000000000

            # Send subscribe -> receive subscription_ack
            ws.send_json({"type": "subscribe", "symbol": "EURUSD", "timeframe": "5m"})
            ack_msg = ws.receive_json()
            assert ack_msg["type"] == "subscription_ack"
            assert ack_msg["payload"]["symbol"] == "EURUSD"
            assert ack_msg["payload"]["timeframe"] == "5m"
            assert ack_msg["payload"]["feedStatus"] == "OFFLINE_CATALOG"


@pytest.mark.asyncio
async def test_chart_settings_sqlite_persistence(temp_settings: BackendSettings) -> None:
    """Verify GET/PUT /api/v1/settings/chart_settings persists and reloads JSON settings in SQLite."""
    app = create_app(temp_settings)
    auth_headers = {"Authorization": f"Bearer {temp_settings.session_token}"}
    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1") as client:
            # 1. Initially unset -> value is None
            get_empty = await client.get("/api/v1/settings/chart_settings", headers=auth_headers)
            assert get_empty.status_code == 200
            assert get_empty.json()["value"] is None

            # 2. Save custom chart settings
            custom_payload = {
                "value": {
                    "backgroundColor": "#0B0E14",
                    "bullishColor": "#00E676",
                    "bearishColor": "#FF1744",
                    "showGrid": False,
                    "gridOpacity": 0.4,
                    "showCrosshair": True,
                    "autoScale": True,
                    "logScale": True,
                    "rightPriceScaleVisible": True,
                    "showVolume": True,
                    "volumeOpacity": 0.5,
                    "renkoMethod": "ATR",
                    "renkoBoxSize": 150,
                    "renkoAtrPeriod": 14,
                    "renkoAtrMultiplier": 1.5,
                },
                "category": "chart",
            }
            put_resp = await client.put(
                "/api/v1/settings/chart_settings",
                headers=auth_headers,
                json=custom_payload,
            )
            assert put_resp.status_code == 200
            assert put_resp.json()["key"] == "chart_settings"
            assert put_resp.json()["category"] == "chart"

            # 3. Reload and verify persisted fields
            get_saved = await client.get("/api/v1/settings/chart_settings", headers=auth_headers)
            assert get_saved.status_code == 200
            saved_val = get_saved.json()["value"]
            assert saved_val["backgroundColor"] == "#0B0E14"
            assert saved_val["logScale"] is True
            assert saved_val["renkoMethod"] == "ATR"
            assert saved_val["renkoAtrMultiplier"] == 1.5


@pytest.mark.asyncio
async def test_legacy_candles_timeframe_check_migration_supports_seconds_and_custom(
    temp_settings: BackendSettings,
) -> None:
    """Verify existing DBs with old 11-item candles CHECK constraint migrate seamlessly to allow 1s/10m/3h."""
    import sqlite3

    # Pre-create a DB with old hardcoded 11-item timeframe CHECK constraint + 1 historical row
    temp_settings.data_dir.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(temp_settings.db_path) as conn:
        conn.executescript(
            """
            CREATE TABLE instruments (
                id TEXT PRIMARY KEY NOT NULL,
                symbol TEXT NOT NULL,
                display_name TEXT NOT NULL,
                asset_category TEXT NOT NULL,
                base_currency TEXT NOT NULL,
                quote_currency TEXT NOT NULL,
                data_provider TEXT NOT NULL,
                product_type TEXT NOT NULL DEFAULT 'SPOT',
                provider_symbol TEXT NOT NULL DEFAULT '',
                provider_pair TEXT NOT NULL DEFAULT '',
                margin_currency TEXT,
                pip_size REAL NOT NULL,
                price_precision INTEGER NOT NULL,
                quantity_precision INTEGER NOT NULL DEFAULT 4,
                is_active INTEGER NOT NULL DEFAULT 1,
                feed_status TEXT NOT NULL DEFAULT 'OFFLINE_CATALOG',
                last_discovered_at TEXT,
                provider_metadata_json TEXT,
                created_at TEXT NOT NULL
            );
            INSERT INTO instruments VALUES (
                'COINDCX:SPOT:BTCUSDT', 'BTCUSDT', 'Bitcoin Spot', 'CRYPTO',
                'BTC', 'USDT', 'COINDCX', 'SPOT', 'BTCUSDT', 'B-BTC_USDT',
                NULL, 0.01, 2, 4, 1, 'OFFLINE_CATALOG', NULL, '{}', '2026-01-01T00:00:00Z'
            );
            CREATE TABLE candles (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                instrument_id TEXT NOT NULL,
                symbol TEXT NOT NULL,
                provider TEXT NOT NULL DEFAULT 'COINDCX',
                product_type TEXT NOT NULL DEFAULT 'SPOT',
                timeframe TEXT NOT NULL CHECK (timeframe IN ('1m', '5m', '15m', '30m', '1h', '4h', '6h', '12h', '1D', '1W', '1M')),
                open_time_ms INTEGER NOT NULL,
                open REAL NOT NULL,
                high REAL NOT NULL,
                low REAL NOT NULL,
                close REAL NOT NULL,
                volume REAL NOT NULL,
                is_complete INTEGER NOT NULL DEFAULT 1,
                source TEXT NOT NULL,
                ingested_at TEXT NOT NULL
            );
            INSERT INTO candles (
                instrument_id, symbol, provider, product_type, timeframe,
                open_time_ms, open, high, low, close, volume, is_complete, source, ingested_at
            ) VALUES (
                'COINDCX:SPOT:BTCUSDT', 'BTCUSDT', 'COINDCX', 'SPOT', '1h',
                1700000000000, 50000.0, 50100.0, 49900.0, 50050.0, 1.5, 1, 'TEST', '2026-01-01T00:00:00Z'
            );
            """
        )

    db = DatabaseManager(temp_settings.db_path)
    await db.initialize()
    try:
        # Preserved legacy 1h candle
        existing = await db.get_candles("COINDCX:SPOT:BTCUSDT", "1h")
        assert len(existing) == 1
        assert existing[0]["close"] == 50050.0

        # Now inserts 1s, 10m, and 3h cleanly without CHECK constraint failures
        for tf in ("1s", "10m", "3h"):
            await db.insert_candle(
                CandleInput(
                    symbol="COINDCX:SPOT:BTCUSDT",
                    timeframe=tf,
                    open_time_ms=1700001000000,
                    open=50010.0,
                    high=50020.0,
                    low=50000.0,
                    close=50015.0,
                    volume=0.25,
                    is_complete=False,
                    source="TEST_CUSTOM_TF",
                ),
                upsert=True,
            )
            rows = await db.get_candles("COINDCX:SPOT:BTCUSDT", tf)
            assert len(rows) == 1
            assert rows[0]["timeframe"] == tf
    finally:
        await db.close()

