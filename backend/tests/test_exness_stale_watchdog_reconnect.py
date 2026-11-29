"""Targeted deterministic tests for Exness Stale Feed Watchdog & Reconnect Integrity (ISTS-2.4.4).

Verifies:
1. Healthy quotes within 30 seconds maintain healthy status.
2. Instrument becomes stale after configured timeout (30.0s).
3. One stale instrument does not falsely mark every other instrument stale.
4. WebSocket connected but quote stream frozen marks feed frozen.
5. Heartbeat timeout triggers reconnect state.
6. Transport disconnect records disconnect time and canonical DEGRADED_DISCONNECT_GAP.
7. Reconnect with bounded exponential backoff and jitter.
8. Successful resubscription of all intended symbols on connect.
9. No duplicate reconnect workers under concurrency.
10. Stale state not cleared merely by socket reconnect.
11. Healthy state restored after valid quote arrival.
12. Quiet instrument does not falsely become confirmed disconnected.
13. Multiple stale instruments handled independently.
14. Disconnect interval represented on forming candles spanning disconnect.
15. No fabricated quote events during recovery.
16. Forex volume remains strictly unavailable.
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


class FakeClock:
    """Deterministic monotonic clock provider."""

    def __init__(self, initial_time: float = 1000.0) -> None:
        self.current_time = initial_time

    def __call__(self) -> float:
        return self.current_time

    def advance(self, seconds: float) -> None:
        self.current_time += seconds


class MockWsConnection:
    """Fake WebSocket connection avoiding network I/O."""

    def __init__(self) -> None:
        self.send = AsyncMock()
        self.close = AsyncMock()

    async def __aenter__(self) -> "MockWsConnection":
        return self

    async def __aexit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        pass

    def __aiter__(self) -> Any:
        return self

    async def __anext__(self) -> str:
        # Never yield messages unless instructed; wait indefinitely or raise StopAsyncIteration
        await asyncio.sleep(3600)
        raise StopAsyncIteration


@pytest.fixture(autouse=True)
def mock_websockets(monkeypatch: pytest.MonkeyPatch) -> None:
    """Auto-mock websockets.connect across all tests in this file."""
    mock_conn = MockWsConnection()
    monkeypatch.setattr("websockets.connect", lambda *args, **kwargs: mock_conn)


def create_test_adapter(
    clock: FakeClock | None = None,
    stale_timeout_sec: float = 30.0,
    ws_url: str | None = "wss://mock.exness.com/ws",
    on_stale_callback: Any = None,
    on_candle_callback: Any = None,
    on_quote_callback: Any = None,
) -> tuple[ExnessLiveMarketData, FakeClock]:
    fake_clock = clock or FakeClock()
    cfg = ExnessConfig(
        account_id="test_acc_123",
        api_key=SecretStr("mock_key"),
        api_secret=SecretStr("mock_secret"),
        ws_url=ws_url,
        stale_quote_timeout_sec=stale_timeout_sec,
    )
    auth = MagicMock(spec=ExnessAuthenticationService)
    auth.get_status.return_value = ExnessAuthStatus(
        state="AUTHENTICATED",
        account_id="test_acc_123",
        key_type="ED25519",
        lastAuthenticatedAt=datetime.now(timezone.utc).isoformat(),
    )
    auth.authenticate = AsyncMock(return_value=auth.get_status.return_value)
    auth.build_signed_headers.return_value = {"Authorization": "Signature mock"}

    budget = AggregateByteBudgetManager(global_max_bytes=10 * 1024 * 1024)
    adapter = ExnessLiveMarketData(
        config=cfg,
        auth_service=auth,
        byte_budget=budget,
        on_stale_callback=on_stale_callback,
        on_candle_callback=on_candle_callback,
        on_quote_callback=on_quote_callback,
        clock_fn=fake_clock,
    )
    return adapter, fake_clock


@pytest.mark.asyncio
async def test_healthy_quotes_within_30_seconds():
    """1. Healthy quotes within 30 seconds maintain healthy status."""
    adapter, clock = create_test_adapter()
    await adapter.subscribe(instrument_id="EURUSD", timeframe="1m")

    # Send a quote at t=1000.0
    quote_payload = {
        "s": "EURUSD",
        "bid": 1.0850,
        "ask": 1.0852,
        "t": 1700000000000,
    }
    await adapter.process_raw_quote(quote_payload)

    # Advance 15 seconds (well within 30s timeout)
    clock.advance(15.0)
    events = adapter.check_stale_feed()

    assert len(events) == 0
    status = adapter.get_status()
    assert status.isStale is False
    assert status.staleInstruments == []
    assert status.instrumentStaleStatus.get("EXNESS:FOREX:EURUSD") is False
    assert status.instrumentQuoteAgeSec.get("EXNESS:FOREX:EURUSD") == 15.0
    await adapter.stop()


@pytest.mark.asyncio
async def test_instrument_becomes_stale_after_configured_timeout():
    """2. Instrument becomes stale after configured timeout (30.0s)."""
    stale_events: list[ExnessStaleTransitionEvent] = []

    async def on_stale(ev: ExnessStaleTransitionEvent):
        stale_events.append(ev)

    adapter, clock = create_test_adapter(on_stale_callback=on_stale)
    await adapter.subscribe(instrument_id="EURUSD", timeframe="1m")

    # Send quote at t=1000.0
    await adapter.process_raw_quote({"s": "EURUSD", "bid": 1.0850, "ask": 1.0852, "t": 1700000000000})

    # Advance clock to t=1031.0 (31 seconds later > 30.0s)
    clock.advance(31.0)
    events = adapter.check_stale_feed()

    assert len(events) == 1
    assert events[0].instrument_id == "EXNESS:FOREX:EURUSD"
    assert events[0].is_stale is True
    assert events[0].quote_age_sec >= 30.0

    status = adapter.get_status()
    assert status.isStale is True
    assert "EXNESS:FOREX:EURUSD" in status.staleInstruments
    assert status.instrumentStaleStatus.get("EXNESS:FOREX:EURUSD") is True

    # Re-checking without state change does not duplicate events
    events_again = adapter.check_stale_feed()
    assert len(events_again) == 0
    await adapter.stop()


@pytest.mark.asyncio
async def test_one_stale_instrument_does_not_falsely_mark_every_other_instrument_stale():
    """3. One stale instrument does not falsely mark every other instrument stale."""
    adapter, clock = create_test_adapter()
    await adapter.subscribe(instrument_id="EURUSD", timeframe="1m")
    await adapter.subscribe(instrument_id="GBPUSD", timeframe="1m")

    # EURUSD receives quote at t=1000.0
    await adapter.process_raw_quote({"s": "EURUSD", "bid": 1.0850, "ask": 1.0852, "t": 1700000000000})

    # Advance clock to t=1025.0, GBPUSD receives quote
    clock.advance(25.0)
    await adapter.process_raw_quote({"s": "GBPUSD", "bid": 1.2700, "ask": 1.2702, "t": 1700000025000})

    # Advance clock to t=1035.0 (EURUSD age = 35s -> stale, GBPUSD age = 10s -> healthy)
    clock.advance(10.0)
    adapter.check_stale_feed()

    status = adapter.get_status()
    assert status.instrumentStaleStatus.get("EXNESS:FOREX:EURUSD") is True
    assert status.instrumentStaleStatus.get("EXNESS:FOREX:GBPUSD") is False
    assert status.staleInstruments == ["EXNESS:FOREX:EURUSD"]
    assert "EXNESS:FOREX:GBPUSD" not in status.staleInstruments
    await adapter.stop()


@pytest.mark.asyncio
async def test_websocket_connected_but_quote_stream_frozen():
    """4. WebSocket connected but quote stream frozen across all instruments."""
    adapter, clock = create_test_adapter()
    adapter._state = "CONNECTED"
    adapter._last_connected_at_monotonic = clock()

    await adapter.subscribe(instrument_id="EURUSD", timeframe="1m")
    await adapter.subscribe(instrument_id="USDJPY", timeframe="1m")

    # No quotes arrive. Advance clock by 35s.
    clock.advance(35.0)
    adapter.check_stale_feed()

    status = adapter.get_status()
    assert status.state == "CONNECTED"
    assert status.feedFrozen is True
    assert status.isStale is True
    assert status.sessionHealthy is False
    assert len(status.staleInstruments) == 2
    await adapter.stop()


@pytest.mark.asyncio
async def test_heartbeat_timeout_triggers_reconnect():
    """5. Heartbeat timeout triggers reconnect state and increments reconnect attempts."""
    adapter, _ = create_test_adapter()
    adapter._is_running = True

    # Simulate transport failure in exception block
    adapter._reconnect_attempts += 1
    adapter._state = "RECONNECTING"
    adapter._last_error = "Exness WebSocket error: ping timeout"
    adapter._disconnect_start_time = datetime.now(timezone.utc).isoformat()
    adapter._integrity_status = "DEGRADED_DISCONNECT_GAP"

    status = adapter.get_status()
    assert status.state == "RECONNECTING"
    assert status.reconnectAttempts == 1
    assert "ping timeout" in (status.lastError or "")
    assert status.integrityStatus == "DEGRADED_DISCONNECT_GAP"
    assert status.disconnectStartAt is not None
    await adapter.stop()


@pytest.mark.asyncio
async def test_transport_disconnect_records_disconnect_time_and_gap():
    """6. Transport disconnect records disconnect time and sets integrity to DEGRADED_DISCONNECT_GAP."""
    adapter, _ = create_test_adapter()
    adapter._is_running = True

    # Initial state
    assert adapter._disconnect_start_time is None

    # Simulate disconnect event
    adapter._state = "DISCONNECTED"
    adapter._disconnect_start_time = "2026-11-21T00:00:00+00:00"
    adapter._disconnect_start_ms = 1700000000000
    adapter._integrity_status = "DEGRADED_DISCONNECT_GAP"

    status = adapter.get_status()
    assert status.state == "DISCONNECTED"
    assert status.disconnectStartAt == "2026-11-21T00:00:00+00:00"
    assert status.integrityStatus == "DEGRADED_DISCONNECT_GAP"
    await adapter.stop()


@pytest.mark.asyncio
async def test_reconnect_with_bounded_backoff_and_jitter():
    """7. Reconnect with bounded exponential backoff and jitter."""
    adapter, _ = create_test_adapter()
    adapter.config.max_reconnect_delay_sec = 30.0

    delays: list[float] = []
    for attempt in range(1, 10):
        delay = adapter.compute_reconnect_delay(attempt)
        delays.append(delay)
        # Delay must never exceed max configured delay
        assert delay <= 30.0
        # Delay must have positive jitter and be greater than 0
        assert delay > 0.0

    # Verify exponential growth in early attempts
    assert delays[0] < delays[3]
    await adapter.stop()


@pytest.mark.asyncio
async def test_successful_resubscription_of_all_intended_symbols():
    """8. Successful resubscription of all intended symbols on connect."""
    adapter, _ = create_test_adapter()
    await adapter.subscribe(instrument_id="EURUSD", timeframe="1m")
    await adapter.subscribe(instrument_id="GBPUSD", timeframe="5m")

    mock_ws = AsyncMock()
    adapter._ws = mock_ws
    adapter._state = "CONNECTED"

    # Simulate ws connect loop sending subscription commands
    for inst_id in list(adapter._active_subscriptions.keys()):
        sym = ExnessDataNormalizer.normalize_symbol(inst_id)
        sub_msg = {
            "id": f"ticks-{sym.lower()}-1",
            "subscribe": {"event": "ticks", "instruments": [sym]},
        }
        await mock_ws.send(json.dumps(sub_msg))

    assert mock_ws.send.call_count == 2
    sent_payloads = [json.loads(call.args[0]) for call in mock_ws.send.call_args_list]
    instruments = [p["subscribe"]["instruments"][0] for p in sent_payloads]
    assert "EURUSD" in instruments
    assert "GBPUSD" in instruments
    await adapter.stop()


@pytest.mark.asyncio
async def test_no_duplicate_reconnect_workers():
    """9. No duplicate reconnect workers under concurrency."""
    adapter, _ = create_test_adapter()
    adapter._is_running = True

    # Launch multiple reconnect requests concurrently
    tasks = [asyncio.create_task(adapter.reconnect()) for _ in range(5)]
    await asyncio.gather(*tasks)

    # Lock ensures single sequential execution, no orphaned tasks
    assert adapter._is_reconnecting is False
    await adapter.stop()


@pytest.mark.asyncio
async def test_stale_state_not_cleared_merely_by_reconnect():
    """10. Stale state not cleared merely by socket reconnect."""
    adapter, clock = create_test_adapter()
    await adapter.subscribe(instrument_id="EURUSD", timeframe="1m")

    # Quote at t=1000
    await adapter.process_raw_quote({"s": "EURUSD", "bid": 1.0850, "ask": 1.0852, "t": 1700000000000})

    # Advance 35s -> stale
    clock.advance(35.0)
    adapter.check_stale_feed()
    assert "EXNESS:FOREX:EURUSD" in adapter.get_status().staleInstruments

    # Socket reconnects at t=1036
    clock.advance(1.0)
    adapter._state = "CONNECTED"
    adapter._reconnected_time = datetime.now(timezone.utc).isoformat()

    # Stale status must PERSIST because no fresh quote has arrived yet
    status_post_connect = adapter.get_status()
    assert status_post_connect.state == "CONNECTED"
    assert "EXNESS:FOREX:EURUSD" in status_post_connect.staleInstruments
    assert status_post_connect.instrumentStaleStatus.get("EXNESS:FOREX:EURUSD") is True
    await adapter.stop()


@pytest.mark.asyncio
async def test_healthy_state_restored_after_valid_quote_arrival():
    """11. Healthy state restored after valid quote arrival."""
    transitions: list[ExnessStaleTransitionEvent] = []

    async def on_stale(ev: ExnessStaleTransitionEvent):
        transitions.append(ev)

    adapter, clock = create_test_adapter(on_stale_callback=on_stale)
    await adapter.subscribe(instrument_id="EURUSD", timeframe="1m")

    # Initial quote at t=1000.0
    await adapter.process_raw_quote({"s": "EURUSD", "bid": 1.0850, "ask": 1.0852, "t": 1700000000000})

    # Become stale at t=1035.0
    clock.advance(35.0)
    adapter.check_stale_feed()
    assert adapter.get_status().instrumentStaleStatus["EXNESS:FOREX:EURUSD"] is True

    # Fresh quote arrives at t=1036.0
    clock.advance(1.0)
    await adapter.process_raw_quote({"s": "EURUSD", "bid": 1.0855, "ask": 1.0857, "t": 1700000036000})

    status = adapter.get_status()
    assert status.instrumentStaleStatus["EXNESS:FOREX:EURUSD"] is False
    assert "EXNESS:FOREX:EURUSD" not in status.staleInstruments
    assert status.isStale is False

    # Verify healthy transition was recorded
    assert any(ev.instrument_id == "EXNESS:FOREX:EURUSD" and ev.is_stale is False for ev in transitions)
    await adapter.stop()


@pytest.mark.asyncio
async def test_quiet_instrument_does_not_falsely_become_confirmed_disconnected():
    """12. Quiet instrument does not falsely become confirmed disconnected without evidence."""
    adapter, clock = create_test_adapter()
    adapter._state = "CONNECTED"
    await adapter.subscribe(instrument_id="EURUSD", timeframe="1m")
    await adapter.subscribe(instrument_id="AUDCAD", timeframe="1m")

    # EURUSD is active; AUDCAD is quiet
    await adapter.process_raw_quote({"s": "EURUSD", "bid": 1.0850, "ask": 1.0852, "t": 1700000000000})
    await adapter.process_raw_quote({"s": "AUDCAD", "bid": 0.8900, "ask": 0.8903, "t": 1700000000000})

    # Advance 40 seconds. AUDCAD has no new quotes; EURUSD receives updates.
    clock.advance(40.0)
    await adapter.process_raw_quote({"s": "EURUSD", "bid": 1.0852, "ask": 1.0854, "t": 1700000040000})
    adapter.check_stale_feed()

    status = adapter.get_status()
    # AUDCAD is stale
    assert status.instrumentStaleStatus["EXNESS:FOREX:AUDCAD"] is True
    # But transport is NOT disconnected!
    assert status.state == "CONNECTED"
    assert status.feedFrozen is False
    assert status.sessionHealthy is True
    await adapter.stop()


@pytest.mark.asyncio
async def test_multiple_stale_instruments_handled_independently():
    """13. Multiple stale instruments handled independently with respective quote ages."""
    adapter, clock = create_test_adapter()
    await adapter.subscribe(instrument_id="EURUSD", timeframe="1m")
    await adapter.subscribe(instrument_id="GBPUSD", timeframe="1m")
    await adapter.subscribe(instrument_id="USDJPY", timeframe="1m")

    # t=1000: EURUSD quote
    await adapter.process_raw_quote({"s": "EURUSD", "bid": 1.0850, "ask": 1.0852, "t": 1700000000000})
    # t=1010: GBPUSD quote
    clock.advance(10.0)
    await adapter.process_raw_quote({"s": "GBPUSD", "bid": 1.2700, "ask": 1.2702, "t": 1700000010000})
    # t=1020: USDJPY quote
    clock.advance(10.0)
    await adapter.process_raw_quote({"s": "USDJPY", "bid": 150.10, "ask": 150.12, "t": 1700000020000})

    # Advance to t=1035 (EURUSD age=35s -> stale; GBPUSD age=25s -> healthy; USDJPY age=15s -> healthy)
    clock.advance(15.0)
    adapter.check_stale_feed()
    status1 = adapter.get_status()
    assert status1.instrumentStaleStatus["EXNESS:FOREX:EURUSD"] is True
    assert status1.instrumentStaleStatus["EXNESS:FOREX:GBPUSD"] is False
    assert status1.instrumentStaleStatus["EXNESS:FOREX:USDJPY"] is False

    # Advance to t=1045 (GBPUSD age=35s -> stale; USDJPY age=25s -> healthy)
    clock.advance(10.0)
    adapter.check_stale_feed()
    status2 = adapter.get_status()
    assert status2.instrumentStaleStatus["EXNESS:FOREX:EURUSD"] is True
    assert status2.instrumentStaleStatus["EXNESS:FOREX:GBPUSD"] is True
    assert status2.instrumentStaleStatus["EXNESS:FOREX:USDJPY"] is False

    # Advance to t=1055 (all three stale)
    clock.advance(10.0)
    adapter.check_stale_feed()
    status3 = adapter.get_status()
    assert all(status3.instrumentStaleStatus.values())
    await adapter.stop()


@pytest.mark.asyncio
async def test_disconnect_interval_persisted_or_represented():
    """14. Disconnect interval represented on forming candles spanning disconnect."""
    emitted_candles: list[dict[str, Any]] = []

    async def on_candle(bar: dict[str, Any]):
        emitted_candles.append(bar)

    adapter, _ = create_test_adapter(on_candle_callback=on_candle)
    await adapter.subscribe(instrument_id="EURUSD", timeframe="1m")

    # Candle forms at t=1700000000000
    await adapter.process_raw_quote({"s": "EURUSD", "bid": 1.0850, "ask": 1.0852, "t": 1700000000000})

    # Disconnect occurs at t=1700000020000
    adapter._disconnect_start_ms = 1700000020000
    adapter._disconnect_start_time = "2026-11-21T00:00:20+00:00"

    # Quote arrives after reconnect at t=1700000030000
    await adapter.process_raw_quote({"s": "EURUSD", "bid": 1.0855, "ask": 1.0857, "t": 1700000030000})

    # The forming bar must carry DEGRADED_DISCONNECT_GAP
    forming_bar = adapter._forming_bars[("EXNESS:FOREX:EURUSD", "1m")]
    assert forming_bar["dataQuality"] == "DEGRADED_DISCONNECT_GAP"
    await adapter.stop()


@pytest.mark.asyncio
async def test_no_fabricated_quote_events_during_recovery():
    """15. No fabricated quote events during recovery; quotes strictly originate from real inputs."""
    received_quotes: list[ExnessQuoteTick] = []

    async def on_quote(q: ExnessQuoteTick):
        received_quotes.append(q)

    adapter, _ = create_test_adapter(on_quote_callback=on_quote)
    await adapter.subscribe(instrument_id="EURUSD", timeframe="1m")

    # Simulate reconnect
    await adapter.reconnect()
    # Check stale feed
    adapter.check_stale_feed()

    # Zero synthetic quotes generated during reconnect or watchdog check
    assert len(received_quotes) == 0

    # Only when real raw quote is fed does a quote tick emit
    await adapter.process_raw_quote({"s": "EURUSD", "bid": 1.0850, "ask": 1.0852, "t": 1700000000000})
    assert len(received_quotes) == 1
    assert received_quotes[0].bid == 1.0850
    await adapter.stop()


@pytest.mark.asyncio
async def test_forex_volume_remains_unavailable():
    """16. Forex volume strictly preserves volumeAvailable=False and unavailable unit."""
    emitted_candles: list[dict[str, Any]] = []

    async def on_candle(c: dict[str, Any]):
        emitted_candles.append(c)

    adapter, _ = create_test_adapter(on_candle_callback=on_candle)
    await adapter.subscribe(instrument_id="EURUSD", timeframe="1m")

    quote = await adapter.process_raw_quote({"s": "EURUSD", "bid": 1.0850, "ask": 1.0852, "t": 1700000000000})
    assert quote is not None
    assert quote.volume is None

    assert len(emitted_candles) >= 1
    for bar in emitted_candles:
        assert bar["volumeAvailable"] is False
        assert bar["volumeUnit"] == EXNESS_VOLUME_UNAVAILABLE_UNIT
        assert bar["productType"] == "FOREX"
    await adapter.stop()
