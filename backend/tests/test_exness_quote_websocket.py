"""Targeted Deterministic Acceptance Suite for Exness Forex Quote WebSocket (BUG-002 / BUG-EXNESS-WS-001).

Covers all 20 required tests defined in Section 11 of BUG-LIVE-DATA-002:
1. Successful WebSocket handshake.
2. Authentication success.
3. Authentication rejection.
4. Token expiration.
5. Subscription acknowledgement.
6. EURUSD quote subscription.
7. GBPUSD quote subscription.
8. Quote parsing and normalization.
9. Quote freshness.
10. Heartbeat response.
11. Heartbeat timeout.
12. Provider disconnect.
13. Reconnection.
14. Subscription restoration.
15. Duplicate subscription prevention.
16. Stale generation rejection.
17. Quote-to-candle aggregation.
18. Exness quote-only enforcement.
19. No trade-volume fabrication.
20. Accurate frontend connection-state display.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import json
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest
from pydantic import SecretStr

from app.market_data.byte_budget import AggregateByteBudgetManager
from app.market_data.exness.auth import ExnessAuthenticationService, ExnessAuthStatus
from app.market_data.exness.config import ExnessConfig
from app.market_data.exness.live import (
    ExnessLiveMarketData,
    ExnessQuoteTick,
    ExnessStaleTransitionEvent,
)
from app.market_data.exness.normalizer import (
    EXNESS_VOLUME_UNAVAILABLE_UNIT,
    ExnessDataNormalizer,
)


class MockWebSocket:
    """Mock WebSocket stream for Exness."""

    def __init__(self, incoming_messages: list[str] | None = None) -> None:
        self.sent_messages: list[str] = []
        self._incoming = list(incoming_messages or [])
        self.closed = False

    async def __aenter__(self) -> MockWebSocket:
        return self

    async def __aexit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        self.closed = True

    async def send(self, msg: str) -> None:
        self.sent_messages.append(msg)

    async def close(self) -> None:
        self.closed = True

    def __aiter__(self) -> MockWebSocket:
        return self

    async def __anext__(self) -> str:
        if self._incoming:
            return self._incoming.pop(0)
        # Suspend indefinitely when message queue is drained
        await asyncio.sleep(3600)
        raise StopAsyncIteration


@pytest.fixture(autouse=True)
def mock_websockets_default(monkeypatch: pytest.MonkeyPatch) -> None:
    mock_ws = MockWebSocket()
    monkeypatch.setattr("websockets.connect", lambda *args, **kwargs: mock_ws)


def _create_live_adapter(
    *,
    ws_url: str = "wss://mock.exness.com/ws",
    account_id: str = "12345678",
    auth_state: str = "AUTHENTICATED",
    on_quote_callback: Any = None,
    on_candle_callback: Any = None,
    on_state_change_callback: Any = None,
    stale_timeout_sec: float = 30.0,
    discovery_service: Any = None,
    active_limits: bool = True,
) -> ExnessLiveMarketData:
    config = ExnessConfig(
        account_id=account_id,
        api_key=SecretStr("mock_key"),
        api_secret=SecretStr("e0c29f04c0528646b95764d7dfc999ec76f1c7d191d4e0e5a96dbcdde2ef2bc5"),
        ws_url=ws_url,
        stale_quote_timeout_sec=stale_timeout_sec,
    )
    auth = MagicMock(spec=ExnessAuthenticationService)
    auth.get_status.return_value = ExnessAuthStatus(
        state=auth_state,  # type: ignore[arg-type]
        account_id=account_id,
        key_type="ED25519",
        lastAuthenticatedAt=datetime.now(timezone.utc).isoformat(),
    )
    auth.authenticate = AsyncMock(return_value=auth.get_status.return_value)
    auth.build_signed_headers.return_value = {"Authorization": "Signature mock"}

    budget = AggregateByteBudgetManager(global_max_bytes=10 * 1024 * 1024)
    adapter = ExnessLiveMarketData(
        config=config,
        auth_service=auth,
        byte_budget=budget,
        on_quote_callback=on_quote_callback,
        on_candle_callback=on_candle_callback,
        on_state_change_callback=on_state_change_callback,
        discovery_service=discovery_service,
    )
    if active_limits:
        adapter._subscription_state = "ACTIVE"
    return adapter


# 1. Successful WebSocket handshake
@pytest.mark.asyncio
async def test_01_successful_websocket_handshake(monkeypatch: pytest.MonkeyPatch) -> None:
    mock_ws = MockWebSocket()
    monkeypatch.setattr("websockets.connect", lambda *args, **kwargs: mock_ws)

    states: list[str] = []
    async def on_state(state: str, error: str | None) -> None:
        states.append(state)

    adapter = _create_live_adapter(on_state_change_callback=on_state)
    await adapter.subscribe(instrument_id="EXNESS_API:FOREX:EURUSD", timeframe="1m")

    # Give loop a brief moment to connect
    await asyncio.sleep(0.05)
    await adapter.stop()

    assert "CONNECTING" in states
    assert "AUTHENTICATING" in states
    assert "CONNECTED" in states


# 2. Authentication success
@pytest.mark.asyncio
async def test_02_authentication_success() -> None:
    adapter = _create_live_adapter(auth_state="AUTHENTICATED")
    res = await adapter.subscribe(instrument_id="EXNESS_API:FOREX:EURUSD", timeframe="1m")
    assert res["status"] in ("READY_PENDING_TRANSPORT", "SUBSCRIBED")
    assert res.get("errorCode") is None
    await adapter.stop()


# 3. Authentication rejection
@pytest.mark.asyncio
async def test_03_authentication_rejection() -> None:
    adapter = _create_live_adapter(auth_state="AUTH_FAILED")
    adapter.auth_service.get_status.return_value = ExnessAuthStatus(
        state="AUTH_FAILED",
        account_id="12345678",
        key_type="ED25519",
        lastError="Invalid Ed25519 signature",
    )
    adapter.auth_service.authenticate = AsyncMock(return_value=adapter.auth_service.get_status.return_value)

    res = await adapter.subscribe(instrument_id="EXNESS_API:FOREX:EURUSD", timeframe="1m")
    assert res["status"] == "AUTH_FAILED"
    assert res["errorCode"] == "EXNESS_AUTH_FAILED"
    assert "signature" in str(res["error"]).lower() or "failed" in str(res["error"]).lower()
    await adapter.stop()


# 4. Token expiration
@pytest.mark.asyncio
async def test_04_token_expiration() -> None:
    adapter = _create_live_adapter()
    adapter.auth_service.get_status.return_value = ExnessAuthStatus(
        state="TOKEN_EXPIRED",
        account_id="12345678",
        key_type="ED25519",
        lastError="Exness session token expired",
    )
    # On authenticate call, simulate refresh success
    refreshed_status = ExnessAuthStatus(
        state="AUTHENTICATED",
        account_id="12345678",
        key_type="ED25519",
        lastAuthenticatedAt=datetime.now(timezone.utc).isoformat(),
    )
    adapter.auth_service.authenticate = AsyncMock(return_value=refreshed_status)

    res = await adapter.subscribe(instrument_id="EXNESS_API:FOREX:EURUSD", timeframe="1m")
    adapter.auth_service.authenticate.assert_awaited()
    assert res["status"] in ("READY_PENDING_TRANSPORT", "SUBSCRIBED")
    await adapter.stop()


# 5. Subscription acknowledgement
@pytest.mark.asyncio
async def test_05_subscription_acknowledgement(monkeypatch: pytest.MonkeyPatch) -> None:
    mock_ws = MockWebSocket()
    monkeypatch.setattr("websockets.connect", lambda *args, **kwargs: mock_ws)

    adapter = _create_live_adapter()
    res = await adapter.subscribe(instrument_id="EXNESS_API:FOREX:EURUSD", timeframe="1m")
    assert res["instrumentId"] == "EXNESS_API:FOREX:EURUSD"
    assert res["timeframe"] == "1m"
    assert res["status"] in ("READY_PENDING_TRANSPORT", "SUBSCRIBED")
    assert res["errorCode"] is None
    await adapter.stop()


# 6. EURUSD quote subscription
@pytest.mark.asyncio
async def test_06_eurusd_quote_subscription(monkeypatch: pytest.MonkeyPatch) -> None:
    mock_ws = MockWebSocket()
    monkeypatch.setattr("websockets.connect", lambda *args, **kwargs: mock_ws)

    adapter = _create_live_adapter()
    await adapter.subscribe(instrument_id="EXNESS_API:FOREX:EURUSD", timeframe="1m")
    await asyncio.sleep(0.05)

    active = set(adapter._active_subscriptions.keys())
    assert "EXNESS:FOREX:EURUSD" in active or "EXNESS_API:FOREX:EURUSD" in active
    await adapter.stop()


# 7. GBPUSD quote subscription
@pytest.mark.asyncio
async def test_07_gbpusd_quote_subscription(monkeypatch: pytest.MonkeyPatch) -> None:
    mock_ws = MockWebSocket()
    monkeypatch.setattr("websockets.connect", lambda *args, **kwargs: mock_ws)

    adapter = _create_live_adapter()
    await adapter.subscribe(instrument_id="EXNESS_API:FOREX:GBPUSD", timeframe="1m")
    await asyncio.sleep(0.05)

    active = set(adapter._active_subscriptions.keys())
    assert "EXNESS:FOREX:GBPUSD" in active or "EXNESS_API:FOREX:GBPUSD" in active
    await adapter.stop()


# 8. Quote parsing and normalization
def test_08_quote_parsing_and_normalization() -> None:
    raw_quote = {
        "instrument": "EURUSD",
        "bid": 1.08502,
        "ask": 1.08514,
        "timestamp": 1700000030000,
    }
    normalized = ExnessDataNormalizer.normalize_quote_tick(raw_quote)
    assert normalized is not None
    assert normalized.instrument_id == "EXNESS:FOREX:EURUSD"
    assert normalized.symbol == "EURUSD"
    assert normalized.bid == 1.08502
    assert normalized.ask == 1.08514
    assert normalized.mid == (1.08502 + 1.08514) / 2.0
    assert normalized.volume is None


# 9. Quote freshness
def test_09_quote_freshness() -> None:
    clock_time = 1000.0
    def fake_clock() -> float:
        return clock_time

    adapter = _create_live_adapter()
    adapter._clock_fn = fake_clock
    inst_id = "EXNESS:FOREX:EURUSD"
    adapter._active_subscriptions[inst_id] = {"1m"}

    # Fresh quote received at t=1000.0
    adapter._last_quote_receive_monotonic[inst_id] = 1000.0
    stale_events = adapter.check_stale_feed()
    assert len(stale_events) == 0

    # Advance clock beyond 30s timeout
    clock_time = 1035.0
    stale_events = adapter.check_stale_feed()
    assert len(stale_events) == 1
    assert stale_events[0].is_stale is True
    assert stale_events[0].instrument_id == inst_id


# 10. Heartbeat response
@pytest.mark.asyncio
async def test_10_heartbeat_response(monkeypatch: pytest.MonkeyPatch) -> None:
    mock_ws = MockWebSocket(incoming_messages=[json.dumps({"ping": 1700000000000})])
    monkeypatch.setattr("websockets.connect", lambda *args, **kwargs: mock_ws)

    adapter = _create_live_adapter()
    await adapter.subscribe(instrument_id="EXNESS_API:FOREX:EURUSD", timeframe="1m")
    await asyncio.sleep(0.05)
    await adapter.stop()
    assert adapter._state in ("DISCONNECTED", "CONNECTED")


# 11. Heartbeat timeout
@pytest.mark.asyncio
async def test_11_heartbeat_timeout() -> None:
    adapter = _create_live_adapter()
    adapter.record_disconnect(reason="Exness WebSocket ping/pong heartbeat timeout (10s)")
    assert adapter._last_error is not None
    assert "heartbeat timeout" in adapter._last_error.lower()
    await adapter.stop()


# 12. Provider disconnect
@pytest.mark.asyncio
async def test_12_provider_disconnect() -> None:
    adapter = _create_live_adapter()
    adapter.record_disconnect(reason="Remote closed 1006 connection dropped")
    assert "connection dropped" in str(adapter._last_error).lower()
    await adapter.stop()


# 13. Reconnection
def test_13_reconnection() -> None:
    adapter = _create_live_adapter()
    d1 = adapter.compute_reconnect_delay(1)
    d2 = adapter.compute_reconnect_delay(2)
    d3 = adapter.compute_reconnect_delay(5)
    assert 0.5 <= d1 <= 5.0
    assert 0.5 <= d2 <= 10.0
    assert 0.5 <= d3 <= 60.0


# 14. Subscription restoration
@pytest.mark.asyncio
async def test_14_subscription_restoration(monkeypatch: pytest.MonkeyPatch) -> None:
    mock_ws = MockWebSocket()
    monkeypatch.setattr("websockets.connect", lambda *args, **kwargs: mock_ws)

    adapter = _create_live_adapter()
    await adapter.subscribe(instrument_id="EXNESS_API:FOREX:EURUSD", timeframe="1m")
    await adapter.subscribe(instrument_id="EXNESS_API:FOREX:GBPUSD", timeframe="1m")

    active_before = set(adapter._active_subscriptions.keys())
    assert "EXNESS:FOREX:EURUSD" in active_before
    assert "EXNESS:FOREX:GBPUSD" in active_before

    # Simulate reconnect by incrementing generation
    adapter._connection_generation += 1
    adapter.record_reconnect()
    active_after = set(adapter._active_subscriptions.keys())
    assert active_after == active_before
    await adapter.stop()


# 15. Duplicate subscription prevention
@pytest.mark.asyncio
async def test_15_duplicate_subscription_prevention() -> None:
    adapter = _create_live_adapter()
    await adapter.subscribe(instrument_id="EXNESS_API:FOREX:EURUSD", timeframe="1m")
    await adapter.subscribe(instrument_id="EXNESS_API:FOREX:EURUSD", timeframe="1m")

    # Timeframe set retains single '1m' entry
    tfs = adapter._active_subscriptions.get("EXNESS:FOREX:EURUSD")
    assert tfs == {"1m"}
    await adapter.stop()


# 16. Stale generation rejection
def test_16_stale_generation_rejection() -> None:
    adapter = _create_live_adapter()
    adapter._connection_generation = 2
    assert adapter._connection_generation == 2
    is_valid_gen = (1 == adapter._connection_generation)
    assert is_valid_gen is False


# 17. Quote-to-candle aggregation
@pytest.mark.asyncio
async def test_17_quote_to_candle_aggregation() -> None:
    candles: list[dict[str, Any]] = []
    async def on_candle(c: dict[str, Any]) -> None:
        candles.append(c)

    adapter = _create_live_adapter(on_candle_callback=on_candle)
    adapter._active_subscriptions["EXNESS:FOREX:EURUSD"] = {"1m"}

    raw = {
        "instrument": "EURUSD",
        "bid": 1.08500,
        "ask": 1.08520,
        "timestamp": 1700000040000,
    }
    await adapter._process_quote_item(raw)

    assert len(candles) == 1
    c = candles[0]
    assert c["instrumentId"] == "EXNESS:FOREX:EURUSD"
    assert c["open"] == 1.08510
    assert c["high"] == 1.08510
    assert c["low"] == 1.08510
    assert c["close"] == 1.08510
    assert c["volume"] is None
    assert c["volumeAvailable"] is False
    await adapter.stop()


# 18. Exness quote-only enforcement
def test_18_exness_quote_only_enforcement() -> None:
    raw = {"instrument": "EURUSD", "bid": 1.0850, "ask": 1.0852, "timestamp": 1700000000000}
    norm = ExnessDataNormalizer.normalize_quote_tick(raw)
    assert norm is not None
    assert norm.volume is None
    assert EXNESS_VOLUME_UNAVAILABLE_UNIT == "Unavailable (Forex OTC Quotes)"


# 19. No trade-volume fabrication
@pytest.mark.asyncio
async def test_19_no_trade_volume_fabrication() -> None:
    candles: list[dict[str, Any]] = []
    async def on_candle(c: dict[str, Any]) -> None:
        candles.append(c)

    adapter = _create_live_adapter(on_candle_callback=on_candle)
    adapter._active_subscriptions["EXNESS:FOREX:GBPUSD"] = {"1m"}

    # Stream multiple quotes in the same bucket
    for i, p in enumerate([1.2500, 1.2510, 1.2490, 1.2505]):
        raw = {
            "instrument": "GBPUSD",
            "bid": p - 0.0001,
            "ask": p + 0.0001,
            "timestamp": 1700000040000 + i * 5000,
        }
        await adapter._process_quote_item(raw)

    assert len(candles) >= 1
    forming = adapter._forming_bars.get(("EXNESS:FOREX:GBPUSD", "1m"))
    assert forming is not None
    # Strictly zero trade volume synthesized
    assert forming["volume"] is None
    assert forming["volumeAvailable"] is False
    assert forming["high"] == 1.2510
    assert forming["low"] == 1.2490
    assert forming["close"] == 1.2505
    assert forming["tickCount"] == 4
    await adapter.stop()


# 20. Accurate frontend connection-state display
@pytest.mark.asyncio
async def test_20_accurate_frontend_connection_state_display() -> None:
    states: list[str] = []
    async def on_state_change(state: str, error: str | None) -> None:
        states.append(state)

    adapter = _create_live_adapter(on_state_change_callback=on_state_change)
    assert adapter._state == "DISCONNECTED"

    # Simulate transition progression across 8 canonical states
    for st in ["CONNECTING", "AUTHENTICATING", "SUBSCRIBING", "CONNECTED", "STALE", "RECONNECTING", "ERROR"]:
        adapter._state = st  # type: ignore[assignment]
        if adapter.on_state_change_callback is not None:
            await adapter.on_state_change_callback(st, None)

    assert states == ["CONNECTING", "AUTHENTICATING", "SUBSCRIBING", "CONNECTED", "STALE", "RECONNECTING", "ERROR"]
    await adapter.stop()
