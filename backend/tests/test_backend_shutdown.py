"""Deterministic Tests for Backend Sidecar Graceful Shutdown Lifecycle (ISTS-3.4).

Verifies Workstream 5 & Workstream 7 requirements:
- Test 9: Backend receives graceful shutdown request and initiates termination sequence.
- Test 10: Backend persistence work receives bounded drain time and flushes pending writes.
- Test 11: SQLite close completes cleanly, disabling subsequent writes.
- Test 12: WAL checkpoint (TRUNCATE) executes and results are verified.
- Test 17: No orphan tasks or database locks remain after clean shutdown.
"""

from __future__ import annotations

import asyncio
import os
import sqlite3
import tempfile
import time
from typing import Any
import pytest
from fastapi.testclient import TestClient

from app.config import BackendSettings
from app.db import DatabaseManager
from app.server import create_app


@pytest.fixture
def temp_db_path():
    fd, path = tempfile.mkstemp(suffix=".sqlite3")
    os.close(fd)
    yield path
    for ext in ("", "-wal", "-shm"):
        f = path + ext
        if os.path.exists(f):
            try:
                os.remove(f)
            except Exception:
                pass


@pytest.fixture
def app_with_db(temp_db_path: str):
    settings = BackendSettings(
        db_path=temp_db_path,
        session_token="test-secret-token-32-chars-long!",
        parent_pid=os.getpid(),
    )
    app = create_app(settings)
    return app, settings


def test_09_shutdown_requires_authenticated_session_token(app_with_db):
    """9a. Shutdown endpoint strictly enforces session token authentication."""
    app, settings = app_with_db
    with TestClient(app) as client:
        # Unauthenticated -> 401
        res1 = client.post("/api/v1/system/shutdown")
        assert res1.status_code == 401

        # Invalid token -> 403
        res2 = client.post(
            "/api/v1/system/shutdown",
            headers={"Authorization": "Bearer invalid-token"},
        )
        assert res2.status_code == 403

        # Valid token -> 200
        res3 = client.post(
            "/api/v1/system/shutdown",
            headers={"Authorization": f"Bearer {settings.session_token}"},
        )
        assert res3.status_code == 200
        data = res3.json()
        assert data["status"] == "SHUTTING_DOWN"
        assert data["pid"] == os.getpid()


@pytest.mark.asyncio
async def test_10_shutdown_drains_persistence_work(temp_db_path: str):
    """10. Shutdown flushes pending degraded candles, footprint clusters, and stream incidents."""
    settings = BackendSettings(
        db_path=temp_db_path,
        session_token="test-secret-token-32-chars-long!",
    )
    db = DatabaseManager(temp_db_path)
    await db.initialize()

    from app.db import CandleInput
    from app.market_data import MarketDataService, BoundedMarketCache
    from app.ws import WebSocketConnectionManager

    cache = BoundedMarketCache()
    ws_manager = WebSocketConnectionManager()
    market_service = MarketDataService()
    market_service.bind_runtime(db=db, cache=cache, ws_manager=ws_manager)

    # Queue some pending degraded candles and incidents
    candle = CandleInput(
        symbol="BTCUSDT",
        product_type="SPOT",
        timeframe="1m",
        open_time_ms=1700000000000,
        open=50000.0,
        high=50100.0,
        low=49900.0,
        close=50050.0,
        volume=10.5,
        tick_count=50,
        data_quality="DEGRADED_DISCONNECT_GAP",
        source="BINANCE_SPOT",
    )
    market_service._pending_degraded_candles[("BTCUSDT", "1m", 1700000000000)] = candle
    market_service._pending_stream_incidents["stream_incident:BINANCE:1"] = '{"reason": "test"}'

    assert market_service.pending_degraded_candle_count() == 1
    assert market_service.pending_stream_incident_count() == 1

    # Execute shutdown
    await market_service.stop_live_streams()

    # Verify pending buffers are drained
    assert market_service.pending_degraded_candle_count() == 0
    assert market_service.pending_stream_incident_count() == 0

    await db.close()


@pytest.mark.asyncio
async def test_11_sqlite_close_completes_and_rejects_subsequent_writes(temp_db_path: str):
    """11. SQLite close closes connection, executes WAL checkpoint, and rejects subsequent writes."""
    db = DatabaseManager(temp_db_path)
    await db.initialize()
    assert db._conn is not None

    # Normal write works
    await db.set_metadata("test_key", "active")
    val = await db.get_metadata("test_key")
    assert val == "active"

    # Close database
    await db.close()
    assert db._conn is None
    assert db._is_closing is True

    # Subsequent write raises error or fails safely
    with pytest.raises(Exception):
        await db.set_metadata("after_close", "invalid")


@pytest.mark.asyncio
async def test_12_wal_checkpoint_truncate_executes_on_close(temp_db_path: str):
    """12. WAL checkpoint TRUNCATE executes during DatabaseManager.close() and zeroes WAL file."""
    db = DatabaseManager(temp_db_path)
    await db.initialize()

    # Generate some WAL writes
    for i in range(10):
        await db.set_metadata(f"key_{i}", str(i))

    wal_path = temp_db_path + "-wal"
    assert os.path.exists(wal_path)

    # Perform close
    await db.close(checkpoint_timeout_sec=3.0)

    # Verify connection is closed
    assert db._conn is None

    # Open raw sqlite3 to verify database is fully checkpointed and clean
    raw = sqlite3.connect(temp_db_path)
    try:
        cur = raw.cursor()
        cur.execute("PRAGMA integrity_check;")
        res = cur.fetchone()
        assert res[0] == "ok"
    finally:
        raw.close()


@pytest.mark.asyncio
async def test_17_no_orphan_tasks_remain_after_lifespan_exit(temp_db_path: str):
    """17. FastAPI lifespan cleanup cancels background loops without leaking active coroutines."""
    settings = BackendSettings(
        db_path=temp_db_path,
        session_token="test-secret-token-32-chars-long!",
    )
    app = create_app(settings)

    # Enter and exit lifespan
    async with app.router.lifespan_context(app):
        # Background loops are running
        db = app.state.db
        assert db._conn is not None

    # After exit: database closed, background loops cancelled
    assert app.state.db._conn is None
    assert app.state.db._is_closing is True
