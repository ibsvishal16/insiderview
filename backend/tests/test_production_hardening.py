"""Focused regression checks for recent security and lifecycle hardening."""

from __future__ import annotations

import asyncio
import json
import logging
import sys
import threading
import time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

from fastapi.testclient import TestClient
import pytest
from starlette.websockets import WebSocketDisconnect

from app.config import BackendSettings
from app.auth import LocalSQLiteAuthProvider
from app.db import DatabaseManager
from app.diagnostics import StructuredJsonFormatter
from app.market_data import MarketDataService
from app.market_data.fyers.config import FyersConfig
from app.server import _footprint_retention_loop, create_app


def test_structured_logs_redact_secrets_in_messages_details_and_tracebacks() -> None:
    try:
        raise RuntimeError("provider failed access_token=TRACEBACK_SECRET")
    except RuntimeError:
        exc_info = sys.exc_info()

    record = logging.LogRecord(
        name="insiderview.test",
        level=logging.ERROR,
        pathname=__file__,
        lineno=1,
        msg=(
            "request failed Authorization: Bearer HEADER_SECRET "
            "Authorization: Basic BASIC_SECRET api_secret='MESSAGE_SECRET' pin=PIN_SECRET "
            'response={"password":"JSON_SECRET"}'
        ),
        args=(),
        exc_info=exc_info,
    )
    record.event = "synthetic_security_test"
    record.details = {
        "api_key": "DETAIL_SECRET",
        "nested": {"refreshToken": "NESTED_SECRET", "status": "failed"},
        "request": "https://provider.invalid/path?token=QUERY_SECRET",
        "pin": "DETAIL_PIN_SECRET",
    }

    encoded = StructuredJsonFormatter().format(record)
    assert "[REDACTED]" in encoded
    for secret in (
        "HEADER_SECRET",
        "MESSAGE_SECRET",
        "BASIC_SECRET",
        "PIN_SECRET",
        "JSON_SECRET",
        "DETAIL_PIN_SECRET",
        "TRACEBACK_SECRET",
        "DETAIL_SECRET",
        "NESTED_SECRET",
        "QUERY_SECRET",
    ):
        assert secret not in encoded


@pytest.mark.asyncio
async def test_argon2_work_stays_off_event_loop_and_is_serialized(monkeypatch: pytest.MonkeyPatch) -> None:
    state_lock = threading.Lock()
    started = threading.Event()
    active = 0
    max_active = 0

    def slow_hash(password: str) -> str:
        nonlocal active, max_active
        with state_lock:
            active += 1
            max_active = max(max_active, active)
        started.set()
        time.sleep(0.05)
        with state_lock:
            active -= 1
        return f"hash:{password}"

    monkeypatch.setattr("app.auth.hash_password_argon2id", slow_hash)
    provider = LocalSQLiteAuthProvider(None)  # The password worker does not use repositories.
    first = asyncio.create_task(provider._hash_password("first"))
    second = asyncio.create_task(provider._hash_password("second"))

    async def observe_event_loop() -> bool:
        while not started.is_set():
            await asyncio.sleep(0.001)
        await asyncio.sleep(0.01)
        return not first.done()

    event_loop_responsive = await observe_event_loop()
    assert await asyncio.gather(first, second) == ["hash:first", "hash:second"]
    assert event_loop_responsive
    assert max_active == 1


@pytest.mark.asyncio
async def test_fyers_secrets_are_not_serialized_to_sqlite(tmp_path: Path) -> None:
    db = DatabaseManager(tmp_path / "fyers-security.sqlite3")
    await db.initialize()
    try:
        service = MarketDataService()
        await service.configure_fyers(
            db=db,
            app_id="SYNTHETIC_PUBLIC_APP_ID",
            secret_key="SYNTHETIC_SECRET_KEY",
            fyers_id="SYNTHETIC_USER_ID",
            pin="2468",
            totp_key="SYNTHETIC_TOTP_KEY",
            access_token="SYNTHETIC_ACCESS_TOKEN",
            enabled=False,
        )

        stored = await db.get_setting("fyers_config")
        serialized = json.dumps(stored)
        for secret in ("SYNTHETIC_SECRET_KEY", "2468", "SYNTHETIC_TOTP_KEY", "SYNTHETIC_ACCESS_TOKEN"):
            assert secret not in serialized
        assert stored["value"]["app_id"] == "SYNTHETIC_PUBLIC_APP_ID"

        view = FyersConfig(
            app_id="SYNTHETIC_PUBLIC_APP_ID",
            secret_key="SYNTHETIC_SECRET_KEY",
            fyers_id="SYNTHETIC_USER_ID",
            pin="2468",
            totp_key="SYNTHETIC_TOTP_KEY",
            access_token="SYNTHETIC_ACCESS_TOKEN",
        ).to_view()
        view_json = json.dumps(view)
        for secret in ("SYNTHETIC_SECRET_KEY", "2468", "SYNTHETIC_TOTP_KEY", "SYNTHETIC_ACCESS_TOKEN"):
            assert secret not in view_json
        assert view["appId"] == "SYNTHETIC_PUBLIC_APP_ID"
    finally:
        await db.close()


def test_websocket_auth_uses_subprotocol_and_rejects_query_token(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("INSIDERVIEW_AUTO_DISCOVER", raising=False)
    token = "synthetic-session-token-for-websocket-test"
    settings = BackendSettings(
        host="127.0.0.1",
        port=54333,
        session_token=token,
        app_data_dir=tmp_path / "InsiderviewDesktop",
    )
    app = create_app(settings)

    with TestClient(app) as client:
        with pytest.raises(WebSocketDisconnect) as denied:
            with client.websocket_connect(f"/ws?token={token}"):
                pass
        assert denied.value.code == 1008

        with client.websocket_connect("/ws", subprotocols=[f"insiderview-auth.{token}"]) as websocket:
            assert websocket.accepted_subprotocol == f"insiderview-auth.{token}"
            assert websocket.receive_json()["type"] == "connection_ready"


@pytest.mark.asyncio
async def test_retention_jobs_are_independent_and_all_run() -> None:
    finished = asyncio.Event()
    db = SimpleNamespace(
        prune_candle_retention=AsyncMock(),
        prune_footprint_retention=AsyncMock(side_effect=RuntimeError("isolated failure")),
        prune_expired_heatmap_snapshots=AsyncMock(),
        prune_expired_large_order_events=AsyncMock(side_effect=finished.set),
    )
    task = asyncio.create_task(_footprint_retention_loop(db, interval_sec=3600))
    try:
        await asyncio.wait_for(finished.wait(), timeout=1)
        db.prune_candle_retention.assert_awaited_once_with(retention_days=90)
        db.prune_footprint_retention.assert_awaited_once()
        db.prune_expired_heatmap_snapshots.assert_awaited_once()
        db.prune_expired_large_order_events.assert_awaited_once()
    finally:
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
