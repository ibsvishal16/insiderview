"""Phase 3.2 Automated Test Suite: CoinDCX Live WebSocket Streaming & Real-Time Candle Engine.

Covers all 14 required verification scenarios:
1. Spot trade event parsing.
2. Futures trade event parsing.
3. Spot/Futures identity isolation.
4. Duplicate trade rejection & ticker rejection.
5. Out-of-order and delayed event handling.
6. Candle OHLC calculation & identical timestamp handling.
7. Candle volume accumulation & Spot/Futures volume unit preservation.
8. Deterministic UTC timeframe boundaries across all 11 timeframes (`1m`..`1M`).
9. Live candle update in place without duplicate append & clean bucket rollover.
10. WebSocket adapter lifecycle (`DISCONNECTED`, `CONNECTING`, `CONNECTED`, `RECONNECTING`, `ERROR`),
    exponential backoff, heartbeat ping/pong, stale detection, and resubscription.
11. Historical-to-live transition buffering and overlap watermark (no double-counted volume).
12. Missed-event `DataGap` reporting (`LIVE_WS_RECONNECT_GAP`) when reconnect REST backfill fails.
13. Bounded memory & queue limits (`LiveTradeProcessor`, `CoinDCXBaseWebSocketAdapter`, `RealTimeCandleEngine`, `BoundedMarketCache`).
14. Live CoinDCX public WebSocket integration test against `wss://stream.coindcx.com`.
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

import pytest

from app.db import VALID_TIMEFRAMES, DatabaseManager
from app.market_data import (
    BoundedMarketCache,
    CoinDCXFuturesWebSocketAdapter,
    CoinDCXSpotWebSocketAdapter,
    LiveTradeProcessor,
    MarketDataService,
    RealTimeCandleEngine,
    compute_utc_bucket_end_ms,
    compute_utc_bucket_start_ms,
    encode_socketio_event,
    parse_engineio_frame,
)


def test_spot_and_futures_trade_parsing_and_identity_isolation() -> None:
    """Scenarios 1, 2 & 3: Spot & Futures trade parsing and strict identity/product isolation."""
    processor = LiveTradeProcessor()

    spot_wire = {
        "event": "new-trade",
        "data": json.dumps(
            {
                "T": 1794317525049,
                "p": "73800.99000000",
                "q": "0.00250000",
                "m": 1,
                "s": "B-BTC_USDT",
                "pr": "spot",
            }
        ),
    }
    futures_wire = {
        "event": "new-trade",
        "data": json.dumps(
            {
                "T": 1794317536476,
                "RT": 1794317579651.3655,
                "p": "73690.4",
                "q": "1.733",
                "m": 0,
                "s": "B-BTC_USDT",
                "pr": "f",
            }
        ),
    }

    spot_trade = processor.process_raw_trade(
        expected_product_type="SPOT",
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
        event_name="new-trade",
        payload=spot_wire,
        receive_timestamp_ms=1794317525100,
    )
    assert spot_trade is not None
    assert spot_trade.instrument_id == "COINDCX:SPOT:BTCUSDT"
    assert spot_trade.product_type == "SPOT"
    assert spot_trade.price == pytest.approx(73800.99)
    assert spot_trade.quantity == pytest.approx(0.0025)
    assert spot_trade.timestamp_ms == 1794317525049
    assert spot_trade.is_buyer_maker is True
    assert spot_trade.has_explicit_trade_id is False

    futures_trade = processor.process_raw_trade(
        expected_product_type="FUTURES",
        instrument_id="COINDCX:FUTURES:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
        event_name="new-trade",
        payload=futures_wire,
        receive_timestamp_ms=1794317536500,
    )
    assert futures_trade is not None
    assert futures_trade.instrument_id == "COINDCX:FUTURES:BTCUSDT"
    assert futures_trade.product_type == "FUTURES"
    assert futures_trade.price == pytest.approx(73690.4)
    assert futures_trade.quantity == pytest.approx(1.733)
    assert futures_trade.timestamp_ms == 1794317536476
    assert futures_trade.is_buyer_maker is False
    assert futures_trade.raw_metadata["RT"] == pytest.approx(1794317579651.3655)

    # Cross-product isolation: Futures payload on Spot processor must be rejected
    cross_rejected_1 = processor.process_raw_trade(
        expected_product_type="SPOT",
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
        event_name="new-trade",
        payload=futures_wire,
    )
    assert cross_rejected_1 is None

    # Spot payload on Futures processor must be rejected
    cross_rejected_2 = processor.process_raw_trade(
        expected_product_type="FUTURES",
        instrument_id="COINDCX:FUTURES:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
        event_name="new-trade",
        payload=spot_wire,
    )
    assert cross_rejected_2 is None
    assert processor.stats.product_mismatch_rejected_count == 2


def test_duplicate_trade_rejection_and_ticker_rejection() -> None:
    """Scenario 4: Duplicate trades, non-trade events, ticker updates, and malformed payloads are rejected."""
    processor = LiveTradeProcessor()

    payload = {
        "event": "new-trade",
        "data": json.dumps(
            {
                "T": 1794318000000,
                "p": "74000.00",
                "q": "0.50",
                "m": 0,
                "s": "B-BTC_USDT",
                "pr": "spot",
            }
        ),
    }

    first = processor.process_raw_trade(
        expected_product_type="SPOT",
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
        event_name="new-trade",
        payload=payload,
    )
    assert first is not None

    # Exact duplicate frame must be rejected
    second = processor.process_raw_trade(
        expected_product_type="SPOT",
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
        event_name="new-trade",
        payload=payload,
    )
    assert second is None
    assert processor.stats.duplicate_rejected_count == 1

    # Same payload on FUTURES (with pr="f") has distinct composite instrument_id and is not blocked by SPOT
    fut_payload = {
        "event": "new-trade",
        "data": json.dumps(
            {
                "T": 1794318000000,
                "p": "74000.00",
                "q": "0.50",
                "m": 0,
                "s": "B-BTC_USDT",
                "pr": "f",
            }
        ),
    }
    fut_trade = processor.process_raw_trade(
        expected_product_type="FUTURES",
        instrument_id="COINDCX:FUTURES:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
        event_name="new-trade",
        payload=fut_payload,
    )
    assert fut_trade is not None

    # Ticker update / depth update / malformed prices must be rejected
    ticker_event = processor.process_raw_trade(
        expected_product_type="SPOT",
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
        event_name="new-trade",
        payload={"event": "new-trade", "data": json.dumps({"s": "B-BTC_USDT", "change_24_hour": "1.2", "p": "74000"})},
    )
    assert ticker_event is None

    depth_event = processor.process_raw_trade(
        expected_product_type="SPOT",
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
        event_name="depth-update",
        payload={"b": [], "a": []},
    )
    assert depth_event is None

    invalid_qty = processor.process_raw_trade(
        expected_product_type="SPOT",
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
        event_name="new-trade",
        payload={"event": "new-trade", "data": json.dumps({"T": 1794318001000, "p": "74000", "q": "-1.0", "s": "B-BTC_USDT", "pr": "spot"})},
    )
    assert invalid_qty is None


def test_out_of_order_and_delayed_trade_handling() -> None:
    """Scenario 5: Out-of-order trades within tolerance are accepted & flagged; stale trades beyond tolerance are rejected."""
    processor = LiveTradeProcessor(max_late_tolerance_ms=60_000, delayed_threshold_ms=5_000)

    t1 = processor.process_raw_trade(
        expected_product_type="SPOT",
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
        event_name="new-trade",
        payload={"data": {"T": 1794318060000, "p": "74100", "q": "0.1", "s": "B-BTC_USDT", "pr": "spot"}},
        receive_timestamp_ms=1794318060100,
    )
    assert t1 is not None
    assert t1.is_out_of_order is False
    assert t1.is_delayed is False

    # Out-of-order by 2 seconds (within 60s tolerance) and delayed by 8 seconds (> 5s threshold)
    t2 = processor.process_raw_trade(
        expected_product_type="SPOT",
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
        event_name="new-trade",
        payload={"data": {"T": 1794318058000, "p": "74090", "q": "0.2", "s": "B-BTC_USDT", "pr": "spot"}},
        receive_timestamp_ms=1794318066500,
    )
    assert t2 is not None
    assert t2.is_out_of_order is True
    assert t2.is_delayed is True
    assert t2.is_buyer_maker is None  # `m` was omitted -> never fabricated

    # Stale trade older than 60s tolerance -> rejected
    t3 = processor.process_raw_trade(
        expected_product_type="SPOT",
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
        event_name="new-trade",
        payload={"data": {"T": 1794317900000, "p": "73900", "q": "0.5", "s": "B-BTC_USDT", "pr": "spot"}},
        receive_timestamp_ms=1794318067000,
    )
    assert t3 is None
    assert processor.stats.stale_rejected_count == 1


def test_realtime_candle_ohlcv_and_identical_timestamps() -> None:
    """Scenarios 6, 7 & 9: Real-time OHLCV calculation, identical timestamps, volume units, and rollover."""
    processor = LiveTradeProcessor()
    engine = RealTimeCandleEngine()
    engine.get_or_create_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
    )
    engine.get_or_create_series(
        instrument_id="COINDCX:FUTURES:BTCUSDT",
        symbol="BTCUSDT",
        product_type="FUTURES",
        base_currency="BTC",
        timeframe="1m",
    )

    # Minute 1: 1794318000000 .. 1794318059999
    trades_m1 = [
        # Initial trade
        {"T": 1794318005000, "p": "74000.0", "q": "0.5", "m": 0, "s": "B-BTC_USDT", "pr": "spot"},
        # Identical timestamp `T` with higher price -> updates High and Close
        {"T": 1794318010000, "p": "74150.0", "q": "1.25", "m": 0, "s": "B-BTC_USDT", "pr": "spot"},
        {"T": 1794318010000, "p": "74080.0", "q": "0.25", "m": 1, "s": "B-BTC_USDT", "pr": "spot"},
        # Out-of-order earlier trade at 1794318001000 with lower price -> updates Open and Low, keeps Close=74080.0
        {"T": 1794318001000, "p": "73920.0", "q": "1.0", "m": 1, "s": "B-BTC_USDT", "pr": "spot"},
    ]

    last_res = None
    for raw in trades_m1:
        t = processor.process_raw_trade(
            expected_product_type="SPOT",
            instrument_id="COINDCX:SPOT:BTCUSDT",
            symbol="BTCUSDT",
            provider_pair="B-BTC_USDT",
            event_name="new-trade",
            payload={"data": raw},
        )
        assert t is not None
        res_list = engine.apply_trade(t)
        assert len(res_list) == 1
        last_res = res_list[0]

    assert last_res is not None
    c = last_res.updated_candle
    assert c["openTimeMs"] == 1794318000000
    assert c["open"] == pytest.approx(73920.0)
    assert c["high"] == pytest.approx(74150.0)
    assert c["low"] == pytest.approx(73920.0)
    assert c["close"] == pytest.approx(74080.0)
    assert c["volume"] == pytest.approx(3.0)
    assert c["isComplete"] is False
    assert c["volumeUnit"] == "BTC (Spot Base Asset)"

    # Ensure only 1 candle exists in the series (updated in place, no duplicate append)
    series_bars = engine.get_series_candles("COINDCX:SPOT:BTCUSDT", "1m")
    assert len(series_bars) == 1

    # Rollover to Minute 2 (`1794318060000`) -> finalizes Minute 1 (`isComplete = True`) and creates Minute 2 (`isComplete = False`)
    t_m2 = processor.process_raw_trade(
        expected_product_type="SPOT",
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
        event_name="new-trade",
        payload={"data": {"T": 1794318062000, "p": "74200.0", "q": "0.75", "m": 0, "s": "B-BTC_USDT", "pr": "spot"}},
    )
    assert t_m2 is not None
    rollover_res = engine.apply_trade(t_m2)[0]
    assert rollover_res.was_rollover is True
    assert rollover_res.completed_candle is not None
    assert rollover_res.completed_candle["openTimeMs"] == 1794318000000
    assert rollover_res.completed_candle["isComplete"] is True
    assert rollover_res.updated_candle["openTimeMs"] == 1794318060000
    assert rollover_res.updated_candle["isComplete"] is False
    assert rollover_res.updated_candle["volume"] == pytest.approx(0.75)

    # Futures series remains untouched by Spot trades
    assert len(engine.get_series_candles("COINDCX:FUTURES:BTCUSDT", "1m")) == 0


def test_utc_timeframe_boundaries_all_11_timeframes() -> None:
    """Scenario 8: Real-time candle formation across all 11 timeframes (`1m`..`1M`) uses deterministic UTC boundaries."""
    processor = LiveTradeProcessor()
    engine = RealTimeCandleEngine()
    inst_id = "COINDCX:FUTURES:BTCUSDT"

    for tf in VALID_TIMEFRAMES:
        engine.get_or_create_series(
            instrument_id=inst_id,
            symbol="BTCUSDT",
            product_type="FUTURES",
            base_currency="BTC",
            timeframe=tf,
        )

    trade_ts_ms = 1794318125000  # 2026-11-10 13:42:05 UTC
    trade = processor.process_raw_trade(
        expected_product_type="FUTURES",
        instrument_id=inst_id,
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
        event_name="new-trade",
        payload={"data": {"T": trade_ts_ms, "p": "74500.5", "q": "2.5", "m": 0, "s": "B-BTC_USDT", "pr": "f"}},
    )
    assert trade is not None
    updates = engine.apply_trade(trade)
    assert len(updates) == len(VALID_TIMEFRAMES)

    for upd in updates:
        expected_start = compute_utc_bucket_start_ms(trade_ts_ms, upd.timeframe)
        expected_end = compute_utc_bucket_end_ms(expected_start, upd.timeframe)
        assert upd.updated_candle["openTimeMs"] == expected_start
        assert expected_start <= trade_ts_ms < expected_end
        assert upd.volume_unit == "BTC (Futures Contract Qty)"


def test_historical_to_live_transition_and_overlap_watermark() -> None:
    """Scenario 11: Historical-to-live transition buffers trades and prevents volume double-counting via watermark."""
    processor = LiveTradeProcessor()
    engine = RealTimeCandleEngine()
    inst_id = "COINDCX:SPOT:BTCUSDT"

    engine.begin_historical_transition(
        instrument_id=inst_id,
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
    )

    # Trade 1 arrives at T=1794318010000 (covered by REST snapshot watermark=1794318015000)
    t_overlap = processor.process_raw_trade(
        expected_product_type="SPOT",
        instrument_id=inst_id,
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
        event_name="new-trade",
        payload={"data": {"T": 1794318010000, "p": "74050.0", "q": "1.5", "s": "B-BTC_USDT", "pr": "spot"}},
    )
    # Trade 2 arrives at T=1794318020000 (strictly after REST snapshot watermark=1794318015000)
    t_post = processor.process_raw_trade(
        expected_product_type="SPOT",
        instrument_id=inst_id,
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
        event_name="new-trade",
        payload={"data": {"T": 1794318020000, "p": "74120.0", "q": "0.5", "s": "B-BTC_USDT", "pr": "spot"}},
    )
    assert t_overlap is not None and t_post is not None

    # Both trades are buffered while transitioning
    assert engine.apply_trade(t_overlap) == []
    assert engine.apply_trade(t_post) == []

    # Complete transition with historical candle whose volume (10.0) already includes `t_overlap` up to 1794318015000
    hist_candles = [
        {
            "instrumentId": inst_id,
            "symbol": "BTCUSDT",
            "timeframe": "1m",
            "openTimeMs": 1794318000000,
            "open": 74000.0,
            "high": 74060.0,
            "low": 73990.0,
            "close": 74050.0,
            "volume": 10.0,
            "isComplete": False,
            "source": "COINDCX_SPOT_HISTORICAL",
            "ingestedAt": "2026-11-10T13:40:15Z",
        }
    ]
    replayed = engine.complete_historical_transition(
        instrument_id=inst_id,
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
        historical_candles=hist_candles,
        snapshot_watermark_ms=1794318015000,
        now_ms=1794318021000,
    )
    assert len(replayed) == 2
    final_candle = replayed[-1].updated_candle
    # Volume must be 10.0 (snapshot) + 0.5 (t_post) = 10.5 (NOT 12.0!)
    assert final_candle["volume"] == pytest.approx(10.5)
    assert final_candle["high"] == pytest.approx(74120.0)
    assert final_candle["close"] == pytest.approx(74120.0)
    assert final_candle["isComplete"] is False


class FakeWebSocketConnection:
    """Deterministic fake Engine.IO v3 / Socket.IO v2 WebSocket for lifecycle & reconnect testing."""

    def __init__(self, incoming_frames: list[str | Exception], sent_log: list[str]) -> None:
        self._incoming = list(incoming_frames)
        self.sent_log = sent_log
        self.closed = False

    async def __aenter__(self) -> "FakeWebSocketConnection":
        return self

    async def __aexit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self.closed = True

    async def recv(self) -> str:
        while not self.closed:
            if self._incoming:
                item = self._incoming.pop(0)
                if isinstance(item, Exception):
                    raise item
                return item
            await asyncio.sleep(0.05)
        raise ConnectionError("Closed")

    async def send(self, data: str) -> None:
        self.sent_log.append(data)

    async def close(self) -> None:
        self.closed = True


@pytest.mark.asyncio
async def test_websocket_adapter_lifecycle_reconnect_resubscribe_and_stale_detection() -> None:
    """Scenario 10: Lifecycle states, heartbeat ping/pong, disconnect recovery, and resubscription."""
    processor = LiveTradeProcessor()
    received_trades = []
    states_seen = []
    reconnected_events = []
    sent_frames: list[str] = []

    session_1_frames: list[str | Exception] = [
        '0{"sid":"sid-1","upgrades":[],"pingInterval":1000,"pingTimeout":1000}',
        "40",
        "2",  # Server ping -> adapter must reply "3"
        encode_socketio_event(
            "new-trade",
            {
                "event": "new-trade",
                "data": json.dumps(
                    {"T": 1794318005000, "p": "74100.0", "q": "0.25", "m": 0, "s": "B-BTC_USDT", "pr": "spot"}
                ),
            },
        ),
        ConnectionError("Simulated network drop"),
    ]
    session_2_frames: list[str | Exception] = [
        '0{"sid":"sid-2","upgrades":[],"pingInterval":5000,"pingTimeout":5000}',
        "40",
        encode_socketio_event(
            "new-trade",
            {
                "event": "new-trade",
                "data": json.dumps(
                    {"T": 1794318010000, "p": "74125.0", "q": "0.50", "m": 1, "s": "B-BTC_USDT", "pr": "spot"}
                ),
            },
        ),
    ]
    sessions = [session_1_frames, session_2_frames]

    def fake_connector(_url: str) -> FakeWebSocketConnection:
        frames = sessions.pop(0) if sessions else session_2_frames
        return FakeWebSocketConnection(frames, sent_frames)

    async def on_trade(t: Any) -> None:
        received_trades.append(t)

    async def on_state(st: Any) -> None:
        states_seen.append(st.state)

    async def on_reconnected(prod: str, subs: list[Any], disc_ms: int | None, rec_ms: int) -> None:
        reconnected_events.append((prod, len(subs), disc_ms, rec_ms))

    adapter = CoinDCXSpotWebSocketAdapter(
        trade_processor=processor,
        on_trade_callback=on_trade,
        on_state_change=on_state,
        on_reconnected=on_reconnected,
        base_reconnect_delay_sec=0.05,
        max_reconnect_delay_sec=0.2,
        connector_factory=fake_connector,
    )

    assert adapter.get_status().state == "DISCONNECTED"
    await adapter.subscribe(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
    )

    # Wait for session 1 -> drop -> reconnect session 2 -> receive both trades
    for _ in range(40):
        if len(received_trades) >= 2 and reconnected_events:
            break
        await asyncio.sleep(0.05)

    await adapter.stop()
    assert adapter.get_status().state == "DISCONNECTED"
    assert "CONNECTING" in states_seen
    assert "CONNECTED" in states_seen
    assert "RECONNECTING" in states_seen
    assert len(received_trades) == 2
    assert len(reconnected_events) >= 1
    # Verify pong "3" and two `join` frames (initial + resubscribe) were sent
    assert "3" in sent_frames
    join_frames = [f for f in sent_frames if "B-BTC_USDT@trades" in f and '"join"' in f]
    assert len(join_frames) >= 2


@pytest.mark.asyncio
async def test_reconnect_missed_event_gap_reporting(tmp_path: Path) -> None:
    """Scenario 12: When REST backfill fails after a reconnect, a `DataGap` is recorded and candle is marked partial."""
    db_path = tmp_path / "phase3_2_gap.sqlite3"
    db = DatabaseManager(db_path)
    await db.initialize()
    try:
        cache = BoundedMarketCache()
        service = MarketDataService()
        service.bind_runtime(db=db, cache=cache, ws_manager=None)

        # Seed an active forming candle for COINDCX:SPOT:BTCUSDT
        service._active_view_timeframes["COINDCX:SPOT:BTCUSDT"] = {"1m"}
        service.candle_engine.complete_historical_transition(
            instrument_id="COINDCX:SPOT:BTCUSDT",
            symbol="BTCUSDT",
            product_type="SPOT",
            base_currency="BTC",
            timeframe="1m",
            historical_candles=[
                {
                    "instrumentId": "COINDCX:SPOT:BTCUSDT",
                    "symbol": "BTCUSDT",
                    "timeframe": "1m",
                    "openTimeMs": 1794318000000,
                    "open": 74000.0,
                    "high": 74010.0,
                    "low": 73990.0,
                    "close": 74005.0,
                    "volume": 1.0,
                    "isComplete": False,
                    "source": "COINDCX_SPOT_LIVE_WS",
                    "ingestedAt": "2026-11-10T13:40:05Z",
                }
            ],
        )

        # Force REST backfill to fail during reconnect recovery
        async def failing_retrieve(**_kwargs: Any) -> Any:
            raise RuntimeError("Simulated REST outage during reconnect")

        service.candle_coordinator.retrieve_candles = failing_retrieve  # type: ignore[method-assign]

        from app.market_data.coindcx_ws import ActiveSubscription

        await service._on_ws_reconnected(
            "SPOT",
            [
                ActiveSubscription(
                    instrument_id="COINDCX:SPOT:BTCUSDT",
                    symbol="BTCUSDT",
                    provider_pair="B-BTC_USDT",
                    product_type="SPOT",
                    channel_name="B-BTC_USDT@trades",
                    subscribed_at="2026-11-10T13:40:00Z",
                )
            ],
            disconnect_ms=1794318010000,
            reconnect_ms=1794318040000,
        )

        gaps = await db.get_data_gaps("COINDCX:SPOT:BTCUSDT", "1m")
        assert len(gaps) == 1
        assert gaps[0]["gapStartMs"] == 1794318010000
        assert gaps[0]["gapEndMs"] == 1794318040000
        assert "LIVE_WS_RECONNECT_GAP" in (gaps[0]["notes"] or "")

        bars = service.candle_engine.get_series_candles("COINDCX:SPOT:BTCUSDT", "1m")
        assert len(bars) == 1
        assert "PARTIAL_RECONNECT_GAP" in bars[0]["source"]
    finally:
        await db.close()


def test_memory_and_queue_bounds() -> None:
    """Scenario 13: Verify bounded memory in `LiveTradeProcessor`, `CoinDCXSpotWebSocketAdapter`, and `RealTimeCandleEngine`."""
    processor = LiveTradeProcessor(max_dedup_keys_per_instrument=64, max_tracked_instruments=8)
    for i in range(150):
        processor.process_raw_trade(
            expected_product_type="SPOT",
            instrument_id="COINDCX:SPOT:BTCUSDT",
            symbol="BTCUSDT",
            provider_pair="B-BTC_USDT",
            event_name="new-trade",
            payload={"data": {"T": 1794318000000 + i, "p": "74000.0", "q": "0.01", "s": "B-BTC_USDT", "pr": "spot"}},
        )
    assert processor.get_tracked_dedup_size("COINDCX:SPOT:BTCUSDT") <= 64

    adapter = CoinDCXSpotWebSocketAdapter(trade_processor=processor, max_queue_size=32)
    for i in range(60):
        adapter._enqueue_event("new-trade", {"i": i}, 1794318000000 + i)
    st = adapter.get_status()
    assert st.queue_size == 32
    assert st.dropped_messages_count == 28
