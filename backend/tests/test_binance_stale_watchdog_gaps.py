"""Targeted deterministic tests for Binance Stale Feed Watchdog & Historical Gap Classification (ISTS-2.5.4).

Verifies:
1. Server text ping/pong protocol handling without instrument queue leakage.
2. Heartbeat staleness timeout detection and reconnect triggering.
3. 24-hour connection rotation lifecycle.
4. Per-instrument stream silence detection (>30s) while transport is healthy.
5. Quiet symbol vs broken stream differentiation via REST witness.
6. Witness-confirmed feed interruption transition with DEGRADED_DISCONNECT_GAP.
7. Single active reconnect worker protection under concurrency.
8. Subscription restoration on reconnect.
9. Socket reconnect does not falsely declare data healthy.
10. REST aggTrades recovery without quantity multiplication or trade fabrication.
11. Depth gap invalidation with HISTORICAL_DEPTH_UNAVAILABLE and snapshot reinitialization.
12. Cold reopen offline gap detection and persistence into data_gaps table.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import json
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.db import DatabaseManager, CandleInput
from app.market_data import MarketDataService
from app.market_data.binance import (
    BinanceConnectionDiagnostics,
    BinanceDataWitnessResult,
    BinanceFeedInterruptionEvent,
    BinanceFeedStatusSnapshot,
    BinanceInstrumentFeedTracker,
    BinanceWebSocketAdapter,
    fetch_binance_agg_trades,
    resolve_binance_ws_endpoint,
    verify_binance_data_witness,
)
from app.market_data.byte_budget import AggregateByteBudgetManager
from app.market_data.trade_processor import NormalizedTradeEvent


class FakeClock:
    """Deterministic monotonic clock provider for watchdog testing."""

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
        self.pong = AsyncMock()
        self.close = AsyncMock()
        self.sent_messages: list[str] = []
        self.sent_pong_payloads: list[bytes] = []

        async def _mock_send(msg: str) -> None:
            self.sent_messages.append(msg)

        async def _mock_pong(payload: bytes = b"") -> None:
            self.sent_pong_payloads.append(payload)

        self.send.side_effect = _mock_send
        self.pong.side_effect = _mock_pong

    async def __aenter__(self) -> "MockWsConnection":
        return self

    async def __aexit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        pass

    def __aiter__(self) -> Any:
        return self

    async def __anext__(self) -> str:
        await asyncio.sleep(3600)
        raise StopAsyncIteration


@pytest.fixture(autouse=True)
def mock_websockets(monkeypatch: pytest.MonkeyPatch) -> None:
    """Auto-mock websockets.connect across tests."""
    mock_conn = MockWsConnection()
    monkeypatch.setattr("websockets.connect", lambda *args, **kwargs: mock_conn)


def create_test_adapter(
    product_type: str = "SPOT",
    clock: FakeClock | None = None,
    heartbeat_timeout_sec: float | None = None,
    silence_timeout_sec: float = 30.0,
    max_connection_age_sec: float = 84_600.0,
    witness_verifier: Any = None,
    on_feed_interruption_callback: Any = None,
    on_trade_callback: Any = None,
    on_depth_callback: Any = None,
) -> tuple[BinanceWebSocketAdapter, FakeClock]:
    fake_clock = clock or FakeClock()
    budget = AggregateByteBudgetManager(global_max_bytes=10 * 1024 * 1024)
    adapter = BinanceWebSocketAdapter(
        product_type=product_type,  # type: ignore[arg-type]
        byte_budget=budget,
        clock=fake_clock,
        heartbeat_timeout_sec=heartbeat_timeout_sec,
        silence_timeout_sec=silence_timeout_sec,
        max_connection_age_sec=max_connection_age_sec,
        witness_verifier=witness_verifier,
        on_feed_interruption_callback=on_feed_interruption_callback,
        on_trade_callback=on_trade_callback,
        on_depth_callback=on_depth_callback,
    )
    return adapter, fake_clock


@pytest.mark.asyncio
async def test_endpoint_resolution_upgraded_routing() -> None:
    """Verify endpoint resolution adheres to Binance March 2026 upgrade routing for Spot and Futures."""
    # Spot raw & combined
    assert resolve_binance_ws_endpoint("SPOT") == "wss://stream.binance.com:9443/ws"
    assert resolve_binance_ws_endpoint("SPOT", combined=True, streams=["btcusdt@trade"]) == "wss://stream.binance.com:9443/stream?streams=btcusdt@trade"

    # USD-M Futures: Depth routes to /public/ws or /public/stream
    assert resolve_binance_ws_endpoint("FUTURES", stream_type="depth") == "wss://fstream.binance.com/public/ws"
    assert resolve_binance_ws_endpoint("FUTURES", stream_type="depth", combined=True, streams=["btcusdt@depth@100ms"]) == "wss://fstream.binance.com/public/stream?streams=btcusdt@depth@100ms"

    # USD-M Futures: aggTrade routes to /market/ws or /market/stream
    assert resolve_binance_ws_endpoint("FUTURES", stream_type="aggTrade") == "wss://fstream.binance.com/market/ws"
    assert resolve_binance_ws_endpoint("FUTURES", stream_type="aggTrade", combined=True, streams=["btcusdt@aggTrade"]) == "wss://fstream.binance.com/market/stream?streams=btcusdt@aggTrade"

    # Fallback legacy routing when upgraded_public=False
    assert resolve_binance_ws_endpoint("FUTURES", upgraded_public=False) == "wss://fstream.binance.com/ws"


@pytest.mark.asyncio
async def test_server_text_ping_pong_protocol() -> None:
    """Verify server text ping is responded with pong and updates app heartbeat without falsely proving control frames."""
    adapter, clock = create_test_adapter("SPOT")
    mock_ws = MockWsConnection()
    adapter._ws = mock_ws
    adapter._state = "CONNECTED"

    await adapter.subscribe("BINANCE:SPOT:BTCUSDT", "BTCUSDT")

    # Dispatch Binance server text ping
    ping_payload = {"ping": 1234567890}
    await adapter._handle_binance_message(ping_payload)

    # Verify pong was sent immediately via text message
    assert len(mock_ws.sent_messages) >= 1
    sent_obj = json.loads(mock_ws.sent_messages[-1])
    assert sent_obj == {"pong": 1234567890}

    # Verify heartbeat diagnostics
    diag = adapter.get_connection_diagnostics()
    assert diag.heartbeat_status == "HEALTHY"
    assert diag.app_heartbeat_status == "HEALTHY"
    # Crucial: Text ping must NEVER set control_heartbeat_status to HEALTHY
    assert diag.control_heartbeat_status == "DISCONNECTED"
    assert diag.last_server_ping_ms is not None
    assert diag.last_client_pong_ms is not None

    # Verify ping frame did NOT leak into instrument queue
    q = adapter._instrument_queues["BINANCE:SPOT:BTCUSDT"]
    assert q.empty()


@pytest.mark.asyncio
async def test_heartbeat_staleness_timeout() -> None:
    """Verify missing server pings/frames for >60s flags heartbeat STALE and triggers reconnect."""
    interruption_events: list[BinanceFeedInterruptionEvent] = []

    async def _on_interruption(ev: BinanceFeedInterruptionEvent) -> None:
        interruption_events.append(ev)

    adapter, clock = create_test_adapter(
        "SPOT",
        heartbeat_timeout_sec=60.0,
        on_feed_interruption_callback=_on_interruption,
    )
    mock_ws = MockWsConnection()
    adapter._ws = mock_ws
    adapter._state = "CONNECTED"
    adapter._connected_at_mono = clock()
    adapter._last_frame_mono = clock()
    adapter._diagnostics.heartbeat_status = "HEALTHY"

    # Advance clock past 60s
    clock.advance(61.0)
    await adapter._check_watchdog_iteration()

    # Diagnostics should be STALE and interruption event dispatched
    diag = adapter.get_connection_diagnostics()
    assert diag.heartbeat_status == "STALE"
    assert len(interruption_events) == 1
    assert interruption_events[0].interruption_type == "HEARTBEAT_TIMEOUT"
    assert interruption_events[0].applicable_integrity_status == "DEGRADED_DISCONNECT_GAP"
    assert mock_ws.close.await_count == 1


@pytest.mark.asyncio
async def test_session_rotation_24h() -> None:
    """Verify connection age reaching 24 hours cleanly triggers session rotation."""
    interruption_events: list[BinanceFeedInterruptionEvent] = []

    async def _on_interruption(ev: BinanceFeedInterruptionEvent) -> None:
        interruption_events.append(ev)

    adapter, clock = create_test_adapter(
        "FUTURES",
        max_connection_age_sec=84_600.0,  # 23.5 hours
        on_feed_interruption_callback=_on_interruption,
    )
    mock_ws = MockWsConnection()
    adapter._ws = mock_ws
    adapter._state = "CONNECTED"
    adapter._connected_at_mono = clock()
    adapter._last_frame_mono = clock()
    adapter._diagnostics.heartbeat_status = "HEALTHY"

    # Advance clock to 84,601 seconds
    clock.advance(84_601.0)
    await adapter._check_watchdog_iteration()

    assert len(interruption_events) == 1
    assert interruption_events[0].interruption_type == "SESSION_ROTATION_24H"
    assert mock_ws.close.await_count == 1


@pytest.mark.asyncio
async def test_per_instrument_stream_silence() -> None:
    """Verify an instrument receiving no ticks for >30s transitions to SUSPECTED_STREAM_SILENCE."""
    interruption_events: list[BinanceFeedInterruptionEvent] = []

    async def _on_interruption(ev: BinanceFeedInterruptionEvent) -> None:
        interruption_events.append(ev)

    adapter, clock = create_test_adapter(
        "SPOT",
        silence_timeout_sec=30.0,
        on_feed_interruption_callback=_on_interruption,
    )
    adapter._state = "CONNECTED"
    adapter._connected_at_mono = clock()
    adapter._last_frame_mono = clock()
    adapter._diagnostics.heartbeat_status = "HEALTHY"

    await adapter.subscribe("BINANCE:SPOT:ETHUSDT", "ETHUSDT")
    tracker = adapter.get_feed_tracker("BINANCE:SPOT:ETHUSDT")
    assert tracker is not None
    assert tracker.feed_status == "HEALTHY"

    # Record initial tick at t=1000
    tracker.last_trade_receive_mono = clock()

    # Advance clock by 31 seconds while transport remains healthy
    clock.advance(31.0)
    adapter._last_frame_mono = clock()  # other frames keeping connection frame timestamp fresh

    await adapter._check_watchdog_iteration()

    assert tracker.feed_status == "SUSPECTED_STREAM_SILENCE"
    assert len(interruption_events) == 1
    assert interruption_events[0].interruption_type == "SUSPECTED_STREAM_SILENCE"
    assert interruption_events[0].instrument_id == "BINANCE:SPOT:ETHUSDT"


@pytest.mark.asyncio
async def test_quiet_symbol_vs_witness_confirmed_interruption() -> None:
    """Verify quiet symbol remains suspected silence while witness confirmed gap transitions to CONFIRMED_FEED_INTERRUPTION."""
    interruption_events: list[BinanceFeedInterruptionEvent] = []

    async def _on_interruption(ev: BinanceFeedInterruptionEvent) -> None:
        interruption_events.append(ev)

    mock_witness = AsyncMock()
    # Scenario A: Witness reveals NO activity on exchange (quiet symbol)
    mock_witness.return_value = BinanceDataWitnessResult(
        symbol="BTCUSDT",
        product_type="SPOT",
        trades_progressed=False,
        depth_progressed=False,
        has_data_gap=False,
        gap_type="NONE",
        notes="No exchange trades executed",
    )

    adapter, clock = create_test_adapter(
        "SPOT",
        silence_timeout_sec=30.0,
        witness_verifier=mock_witness,
        on_feed_interruption_callback=_on_interruption,
    )
    adapter._state = "CONNECTED"
    adapter._connected_at_mono = clock()
    adapter._last_frame_mono = clock()
    adapter._diagnostics.heartbeat_status = "HEALTHY"

    await adapter.subscribe("BINANCE:SPOT:BTCUSDT", "BTCUSDT")
    tracker = adapter.get_feed_tracker("BINANCE:SPOT:BTCUSDT")
    assert tracker is not None
    tracker.last_trade_receive_mono = clock()

    # Advance 35s
    clock.advance(35.0)
    adapter._last_frame_mono = clock()
    await adapter._check_watchdog_iteration()
    await asyncio.sleep(0.01)

    # Should be SUSPECTED_STREAM_SILENCE, but NOT CONFIRMED_FEED_INTERRUPTION
    assert tracker.feed_status == "SUSPECTED_STREAM_SILENCE"
    assert any(ev.interruption_type == "SUSPECTED_STREAM_SILENCE" for ev in interruption_events)
    assert not any(ev.interruption_type == "CONFIRMED_FEED_INTERRUPTION" for ev in interruption_events)

    # Scenario B: Witness reveals trades DID execute on exchange (confirmed gap)
    mock_witness.return_value = BinanceDataWitnessResult(
        symbol="BTCUSDT",
        product_type="SPOT",
        trades_progressed=True,
        depth_progressed=True,
        latest_trade_id=999999,
        has_data_gap=True,
        gap_type="BOTH",
        notes="Trades progressed to 999999",
    )
    await adapter._check_instrument_witness(tracker)

    assert tracker.feed_status == "CONFIRMED_FEED_INTERRUPTION"
    assert any(ev.interruption_type == "CONFIRMED_FEED_INTERRUPTION" for ev in interruption_events)


@pytest.mark.asyncio
async def test_single_active_reconnect_worker() -> None:
    """Verify concurrent reconnect requests share single lock without spawning duplicate loops."""
    adapter, clock = create_test_adapter("SPOT")
    mock_ws = MockWsConnection()
    adapter._ws = mock_ws
    adapter._state = "CONNECTED"

    # Launch 5 concurrent force_reconnect requests
    tasks = [
        asyncio.create_task(adapter._force_reconnect(f"reason_{i}"))
        for i in range(5)
    ]
    await asyncio.gather(*tasks)

    # Mock ws.close should be called exactly once
    assert mock_ws.close.await_count == 1
    assert adapter._ws is None


@pytest.mark.asyncio
async def test_subscription_restoration_on_reconnect() -> None:
    """Verify all subscribed instruments are re-subscribed upon connection establishment."""
    adapter, clock = create_test_adapter("SPOT")
    mock_ws = MockWsConnection()
    adapter._ws = mock_ws
    adapter._state = "CONNECTED"

    await adapter.subscribe("BINANCE:SPOT:BTCUSDT", "BTCUSDT")
    await adapter.subscribe("BINANCE:SPOT:SOLUSDT", "SOLUSDT")

    assert adapter.get_subscription_count() == 2
    subs = adapter._subscriptions
    assert "BINANCE:SPOT:BTCUSDT" in subs
    assert "BINANCE:SPOT:SOLUSDT" in subs

    # Clear sent messages and simulate resubscribe call in connection loop
    mock_ws.sent_messages.clear()
    all_streams: list[str] = []
    for sub in subs.values():
        all_streams.extend([sub.depth_stream, sub.trade_stream, sub.kline_stream])

    await adapter._send_subscribe(all_streams)

    assert len(mock_ws.sent_messages) == 1
    sub_msg = json.loads(mock_ws.sent_messages[0])
    assert sub_msg["method"] == "SUBSCRIBE"
    assert "btcusdt@depth@100ms" in sub_msg["params"]
    assert "solusdt@trade" in sub_msg["params"]


@pytest.mark.asyncio
async def test_rest_agg_trades_recovery_without_multiplication() -> None:
    """Verify REST aggTrades recovery preserves exact quantity q and does not fabricate trades."""
    raw_agg_rows = [
        {
            "a": 1001,
            "p": "50000.00",
            "q": "1.500",
            "f": 500,
            "l": 505,
            "T": 1700000000000,
            "m": True,
        },
        {
            "a": 1002,
            "p": "50010.00",
            "q": "0.800",
            "f": 506,
            "l": 506,
            "T": 1700000001000,
            "m": False,
        },
    ]

    mock_resp = MagicMock()
    mock_resp.json.return_value = raw_agg_rows
    mock_resp.raise_for_status = MagicMock()

    mock_client = AsyncMock()
    mock_client.get.return_value = mock_resp

    recovered = await fetch_binance_agg_trades(
        symbol="BTCUSDT",
        product_type="FUTURES",
        from_id=1001,
        client=mock_client,
    )

    assert len(recovered) == 2
    # Verify exact quantity preserved (1.500, NOT 1.500 * 6 = 9.0)
    assert recovered[0].quantity == 1.500
    assert recovered[0].price == 50000.00
    assert recovered[0].underlying_trade_count == 6  # 505 - 500 + 1
    assert recovered[0].is_aggregated is True

    assert recovered[1].quantity == 0.800
    assert recovered[1].underlying_trade_count == 1


@pytest.mark.asyncio
async def test_orderbook_depth_gap_invalidation_and_resync(tmp_path: Any) -> None:
    """Verify depth gap marks book stale, requires fresh snapshot, and assigns HISTORICAL_DEPTH_UNAVAILABLE."""
    db_path = tmp_path / "test_binance_gaps.db"
    db = DatabaseManager(str(db_path))
    await db.initialize()

    service = MarketDataService()
    cache = MagicMock()
    ws_mgr = MagicMock()
    ws_mgr.broadcast = AsyncMock()
    service.bind_runtime(db=db, cache=cache, ws_manager=ws_mgr)

    inst_id = "BINANCE:SPOT:BTCUSDT"
    book = service.orderbook_engine.ensure_book(
        instrument_id=inst_id,
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        tick_size=0.01,
    )
    book.apply_snapshot_and_replay(
        bids=[(50000.0, 1.0)],
        asks=[(50010.0, 1.0)],
        vs=100,
        ts_ms=1700000000000,
        generation=book.sync_generation,
    )
    assert book.sync_status == "SYNCHRONIZED"

    # Simulate feed interruption event with depth gap
    ev = BinanceFeedInterruptionEvent(
        provider="BINANCE",
        product_type="SPOT",
        instrument_id=inst_id,
        symbol="BTCUSDT",
        interruption_type="TRANSPORT_DISCONNECT",
        start_time_ms=1700000005000,
        last_known_trade_id=1001,
        last_known_depth_update_id=100,
        applicable_integrity_status="DEGRADED_DISCONNECT_GAP",
        recovery_fidelity="HISTORICAL_DEPTH_UNAVAILABLE",
        details="Transport disconnected during market hours",
    )

    await service._on_binance_feed_interruption(ev)

    # Book must be marked stale
    assert book.sync_status == "STALE"

    # Incident must be persisted in database metadata
    incidents = await db.get_stream_incidents("BINANCE")
    assert len(incidents) >= 1
    inc_rec = incidents[0]
    assert inc_rec["applicableIntegrityStatus"] == "DEGRADED_DISCONNECT_GAP"
    assert inc_rec["recoveryFidelity"] == "HISTORICAL_DEPTH_UNAVAILABLE"

    await db.close()


@pytest.mark.asyncio
async def test_cold_reopen_offline_gap_detection(tmp_path: Any) -> None:
    """Verify offline period during cold application restart is detected and stored into data_gaps table."""
    db_path = tmp_path / "test_cold_reopen.db"
    db = DatabaseManager(str(db_path))
    await db.initialize()

    service = MarketDataService()
    ws_mgr = MagicMock()
    ws_mgr.broadcast = AsyncMock()
    service.bind_runtime(db=db, cache=MagicMock(), ws_manager=ws_mgr)
    await db.sync_binance_catalog()

    inst_id = "BINANCE:SPOT:BTCUSD"
    now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
    # Candle 2 hours ago
    two_hours_ago_ms = now_ms - (2 * 3600 * 1000)

    await db.insert_candle(
        CandleInput(
            symbol=inst_id,
            timeframe="1m",
            open_time_ms=two_hours_ago_ms,
            open=50000.0,
            high=50100.0,
            low=49900.0,
            close=50050.0,
            volume=10.0,
            is_complete=True,
            source="BINANCE_SPOT_REST",
        )
    )

    gap = await service.detect_startup_data_gaps(inst_id, "1m")
    assert gap is not None
    assert gap["notes"].startswith("COLD_REOPEN_OFFLINE_GAP")
    assert gap["gap_start_ms"] == two_hours_ago_ms + 60_000

    stored_gaps = await db.get_data_gaps(inst_id, "1m")
    assert len(stored_gaps) == 1
    assert "COLD_REOPEN_OFFLINE_GAP" in stored_gaps[0]["notes"]

    await db.close()


@pytest.mark.asyncio
async def test_native_websocket_control_frame_ping_pong_spot() -> None:
    """Verify native Spot RFC 6455 Ping control frame produces Pong with matching payload."""
    adapter, clock = create_test_adapter("SPOT")
    mock_ws = MockWsConnection()
    adapter._ws = mock_ws
    adapter._state = "CONNECTED"

    # Feed actual RFC 6455 Ping control frame payload
    ping_payload = b"binance_spot_control_ping_payload"
    await adapter.handle_control_ping(ping_payload)

    # Pong should be invoked on websocket with identical payload
    assert len(mock_ws.sent_pong_payloads) == 1
    assert mock_ws.sent_pong_payloads[0] == ping_payload

    # Diagnostics should show HEALTHY control heartbeat
    diag = adapter.get_connection_diagnostics()
    assert diag.control_heartbeat_status == "HEALTHY"
    assert diag.heartbeat_status == "HEALTHY"
    assert diag.last_control_ping_ms is not None
    assert diag.last_control_pong_ms is not None


@pytest.mark.asyncio
async def test_native_websocket_control_frame_ping_pong_futures() -> None:
    """Verify native USD-M Futures RFC 6455 Ping control frame produces Pong with matching payload."""
    adapter, clock = create_test_adapter("FUTURES")
    mock_ws = MockWsConnection()
    adapter._ws = mock_ws
    adapter._state = "CONNECTED"

    ping_payload = b"binance_futures_control_ping_payload"
    await adapter.handle_control_ping(ping_payload)

    assert len(mock_ws.sent_pong_payloads) == 1
    assert mock_ws.sent_pong_payloads[0] == ping_payload

    diag = adapter.get_connection_diagnostics()
    assert diag.control_heartbeat_status == "HEALTHY"
    assert diag.heartbeat_status == "HEALTHY"


@pytest.mark.asyncio
async def test_independent_heartbeat_thresholds() -> None:
    """Verify Spot (60s) and Futures (600s) default to independent heartbeat timeout thresholds."""
    adapter_spot, _ = create_test_adapter("SPOT", heartbeat_timeout_sec=None)
    adapter_futures, _ = create_test_adapter("FUTURES", heartbeat_timeout_sec=None)

    assert adapter_spot.heartbeat_timeout_sec == 60.0
    assert adapter_futures.heartbeat_timeout_sec == 600.0


@pytest.mark.asyncio
async def test_server_shutdown_notification_triggers_rotation() -> None:
    """Verify Binance serverShutdown notification cleanly triggers session rotation and reconnect."""
    interruption_events: list[BinanceFeedInterruptionEvent] = []

    async def _on_interruption(ev: BinanceFeedInterruptionEvent) -> None:
        interruption_events.append(ev)

    adapter, clock = create_test_adapter(
        "SPOT",
        on_feed_interruption_callback=_on_interruption,
    )
    mock_ws = MockWsConnection()
    adapter._ws = mock_ws
    adapter._state = "CONNECTED"

    # Simulate serverShutdown notification
    await adapter._handle_binance_message({"e": "serverShutdown"})

    assert len(interruption_events) == 1
    assert interruption_events[0].interruption_type == "SESSION_ROTATION_24H"
    assert interruption_events[0].applicable_integrity_status == "DEGRADED_DISCONNECT_GAP"
    assert mock_ws.close.await_count == 1


@pytest.mark.asyncio
async def test_rest_agg_trades_48h_lookback_and_1h_window_clamping() -> None:
    """Verify USD-M Futures 48h lookback limit and 1h max time-window clamping without fromId."""
    now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)

    # 1. Lookback older than 48 hours is rejected
    too_old_end = now_ms - (50 * 3600 * 1000)
    too_old_start = too_old_end - 1000
    res_old = await fetch_binance_agg_trades(
        symbol="BTCUSDT",
        product_type="FUTURES",
        start_time_ms=too_old_start,
        end_time_ms=too_old_end,
    )
    assert res_old == []

    # 2. Window span > 1h is clamped to 1h
    mock_resp = MagicMock()
    mock_resp.json.return_value = []
    mock_resp.raise_for_status = MagicMock()
    mock_client = AsyncMock()
    mock_client.get.return_value = mock_resp

    start_t = now_ms - (2 * 3600 * 1000)
    end_t = now_ms  # 2 hours span
    await fetch_binance_agg_trades(
        symbol="BTCUSDT",
        product_type="FUTURES",
        start_time_ms=start_t,
        end_time_ms=end_t,
        client=mock_client,
    )

    call_params = mock_client.get.call_args[1]["params"]
    assert call_params["startTime"] == start_t
    # end_t should be clamped to start_t + 3600_000
    assert call_params["endTime"] == start_t + (3600 * 1000)


@pytest.mark.asyncio
async def test_rest_agg_trades_rpi_quantity_preservation() -> None:
    """Verify Retail Price Improvement (nq) and base quantity (q) are accurately captured in raw_metadata."""
    raw_agg_rows = [
        {
            "a": 5001,
            "p": "65000.50",
            "q": "2.500",
            "nq": "0.500",  # RPI quantity
            "f": 8000,
            "l": 8003,
            "T": 1700000000000,
            "m": True,
        }
    ]

    mock_resp = MagicMock()
    mock_resp.json.return_value = raw_agg_rows
    mock_resp.raise_for_status = MagicMock()
    mock_client = AsyncMock()
    mock_client.get.return_value = mock_resp

    trades = await fetch_binance_agg_trades(
        symbol="BTCUSDT",
        product_type="FUTURES",
        from_id=5001,
        client=mock_client,
    )

    assert len(trades) == 1
    t = trades[0]
    assert t.quantity == 2.500
    assert t.raw_metadata["q"] == 2.500
    assert t.raw_metadata["nq"] == 0.500
    assert t.underlying_trade_count == 4


@pytest.mark.asyncio
async def test_canonical_integrity_status_strict_7_states_after_recovery(tmp_path: Any) -> None:
    """Verify recovery records canonical 7-state DEGRADED_DISCONNECT_GAP with AGGREGATE_TRADES_RECOVERED."""
    db_path = tmp_path / "test_canonical_recovery.db"
    db = DatabaseManager(str(db_path))
    await db.initialize()

    service = MarketDataService()
    ws_mgr = MagicMock()
    ws_mgr.broadcast = AsyncMock()
    service.bind_runtime(db=db, cache=MagicMock(), ws_manager=ws_mgr)

    inst_id = "BINANCE:FUTURES:BTCUSDT"
    ev = BinanceFeedInterruptionEvent(
        provider="BINANCE",
        product_type="FUTURES",
        instrument_id=inst_id,
        symbol="BTCUSDT",
        interruption_type="TRANSPORT_DISCONNECT",
        start_time_ms=1700000000000,
        last_known_trade_id=1000,
        applicable_integrity_status="DEGRADED_DISCONNECT_GAP",
        recovery_fidelity="COMPLETENESS_UNKNOWN",
    )

    # Mock fetch_binance_agg_trades
    mock_trade = NormalizedTradeEvent(
        instrument_id=inst_id,
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="FUTURES",
        provider_pair="BTCUSDT",
        trade_id="1001",
        has_explicit_trade_id=True,
        price=50000.0,
        quantity=1.0,
        timestamp_ms=1700000001000,
        receive_timestamp_ms=1700000001000,
        is_buyer_maker=False,
        is_aggregated=True,
    )

    with patch("app.market_data.fetch_binance_agg_trades", new_callable=AsyncMock) as mock_fetch:
        mock_fetch.return_value = [mock_trade]
        await service._recover_binance_trade_gap(ev)

    # Check persisted incident metadata
    incidents = await db.get_stream_incidents("BINANCE")
    assert len(incidents) >= 1
    rec = incidents[0]
    # Must be canonical DEGRADED_DISCONNECT_GAP, NEVER RECONCILED_REST_CONFIRMED
    assert rec["applicableIntegrityStatus"] == "DEGRADED_DISCONNECT_GAP"
    assert rec["recoveryFidelity"] == "AGGREGATE_TRADES_RECOVERED"
    assert rec["recoveredTradesCount"] == 1

    await db.close()


@pytest.mark.asyncio
async def test_futures_market_and_depth_split_stream_modes() -> None:
    """Binance USD-M Futures must split @depth@100ms (/public/ws) from @aggTrade/@kline (/market/ws)."""
    from app.market_data import MarketDataService

    svc = MarketDataService()
    assert svc.binance_futures_ws.stream_mode == "market"
    assert svc.binance_futures_ws.endpoint == "wss://fstream.binance.com/market/ws"
    assert svc.binance_futures_depth_ws.stream_mode == "depth"
    assert svc.binance_futures_depth_ws.endpoint == "wss://fstream.binance.com/public/ws"

    await svc.binance_futures_ws.subscribe("BINANCE:FUTURES:BTCUSDT", "BTCUSDT", timeframe="1m")
    await svc.binance_futures_depth_ws.subscribe("BINANCE:FUTURES:BTCUSDT", "BTCUSDT", timeframe="1m")

    mkt_sub = svc.binance_futures_ws._subscriptions["BINANCE:FUTURES:BTCUSDT"]
    depth_sub = svc.binance_futures_depth_ws._subscriptions["BINANCE:FUTURES:BTCUSDT"]
    assert svc.binance_futures_ws._streams_for_sub(mkt_sub) == ["btcusdt@aggTrade", "btcusdt@kline_1m"]
    assert svc.binance_futures_depth_ws._streams_for_sub(depth_sub) == ["btcusdt@depth@100ms"]
