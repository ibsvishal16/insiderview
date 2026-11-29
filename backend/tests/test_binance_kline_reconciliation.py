"""Regression tests for Binance authoritative @kline reconciliation & rollover integrity."""

from __future__ import annotations

import pytest

from app.market_data import MarketDataService, NormalizedTradeEvent, RealTimeCandleEngine
from app.market_data.binance.ws import BinanceWebSocketAdapter


def _trade(
    *,
    inst_id: str = "BINANCE:FUTURES:BTCUSDT",
    symbol: str = "BTCUSDT",
    price: float,
    qty: float,
    ts_ms: int,
    trade_id: str,
) -> NormalizedTradeEvent:
    return NormalizedTradeEvent(
        instrument_id=inst_id,
        symbol=symbol,
        provider="BINANCE",
        product_type="FUTURES",
        provider_pair=symbol,
        trade_id=trade_id,
        has_explicit_trade_id=True,
        price=price,
        quantity=qty,
        timestamp_ms=ts_ms,
        receive_timestamp_ms=ts_ms,
        is_buyer_maker=False,
        is_aggregated=True,
    )


def test_kline_reconcile_prevents_partial_trade_overwrite_at_rollover():
    engine = RealTimeCandleEngine()
    inst_id = "BINANCE:FUTURES:BTCUSDT"
    tf = "30m"
    bucket_1 = 1_795_881_600_000  # 16:00 UTC
    bucket_2 = bucket_1 + 1_800_000  # 16:30 UTC

    # 1. Partial local trade arrives first inside 16:00 bucket
    t1 = _trade(price=59428.8, qty=3.91, ts_ms=bucket_1 + 1_795_000, trade_id="t-1")
    engine.get_or_create_series(
        instrument_id=inst_id,
        symbol="BTCUSDT",
        product_type="FUTURES",
        base_currency="BTC",
        timeframe=tf,
        provider="BINANCE",
    )
    res1 = engine.apply_trade(t1)
    assert len(res1) == 1
    assert res1[0].updated_candle["volume"] == pytest.approx(3.91)

    # 2. Authoritative Binance @kline_30m arrives with full bucket OHLCV (1293.98 BTC)
    reconciled = engine.reconcile_authoritative_kline(
        instrument_id=inst_id,
        symbol="BTCUSDT",
        product_type="FUTURES",
        base_currency="BTC",
        timeframe=tf,
        kline_bar={
            "openTimeMs": bucket_1,
            "closeTimeMs": bucket_2 - 1,
            "open": 59465.30,
            "high": 59524.70,
            "low": 59371.10,
            "close": 59421.80,
            "volume": 1293.98,
            "isComplete": False,
            "source": "BINANCE_FUTURES_WS",
        },
        watermark_ms=bucket_1 + 1_796_000,
        provider="BINANCE",
    )
    assert reconciled is not None
    assert reconciled["open"] == pytest.approx(59465.30)
    assert reconciled["volume"] == pytest.approx(1293.98)

    # 3. @kline finalizes 16:00 UTC bucket on close (isComplete=True)
    finalized = engine.reconcile_authoritative_kline(
        instrument_id=inst_id,
        symbol="BTCUSDT",
        product_type="FUTURES",
        base_currency="BTC",
        timeframe=tf,
        kline_bar={
            "openTimeMs": bucket_1,
            "closeTimeMs": bucket_2 - 1,
            "open": 59465.30,
            "high": 59524.70,
            "low": 59371.10,
            "close": 59421.80,
            "volume": 1293.98,
            "isComplete": True,
            "source": "BINANCE_FUTURES_WS",
        },
        watermark_ms=bucket_2,
        provider="BINANCE",
    )
    assert finalized is not None
    assert finalized["isComplete"] is True

    # 4. Late trade in 16:00 bucket cannot un-finalize or corrupt closed OHLCV
    late_res = engine.apply_trade(_trade(price=59420.0, qty=0.5, ts_ms=bucket_2 - 10, trade_id="t-late"))
    assert late_res == []

    # 5. First trade in 16:30 UTC bucket opens cleanly and does NOT re-emit a stale partial 16:00 bar
    roll_res = engine.apply_trade(_trade(price=59419.0, qty=2.33, ts_ms=bucket_2 + 1000, trade_id="t-2"))
    assert len(roll_res) == 1
    assert roll_res[0].was_rollover is True
    assert roll_res[0].completed_candle is None
    series = engine.get_series_candles(inst_id, tf)
    assert len(series) == 2
    assert series[0]["open"] == pytest.approx(59465.30)
    assert series[0]["volume"] == pytest.approx(1293.98)
    assert series[0]["isComplete"] is True


@pytest.mark.asyncio
async def test_on_binance_candle_syncs_candle_engine_and_filters_inactive_tf():
    class _FakeWsMgr:
        def __init__(self):
            self.events = []

        async def broadcast(self, event_type: str, payload: dict):
            self.events.append((event_type, payload))

    coord = MarketDataService()
    ws_mgr = _FakeWsMgr()
    coord._runtime_ws_manager = ws_mgr
    coord._active_view_timeframes["BINANCE:FUTURES:BTCUSDT"] = {"30m"}

    await coord._on_binance_candle(
        {
            "symbol": "BINANCE:FUTURES:BTCUSDT",
            "timeframe": "1m",
            "openTimeMs": 1_795_881_600_000,
            "closeTimeMs": 1_795_881_659_999,
            "open": 59400.0,
            "high": 59410.0,
            "low": 59390.0,
            "close": 59405.0,
            "volume": 12.0,
            "isComplete": False,
        }
    )
    # Inactive 1m stream should not pollute active 30m WS broadcast
    assert ws_mgr.events == []

    await coord._on_binance_candle(
        {
            "symbol": "BINANCE:FUTURES:BTCUSDT",
            "timeframe": "30m",
            "openTimeMs": 1_795_881_600_000,
            "closeTimeMs": 1_795_883_399_999,
            "open": 59465.30,
            "high": 59524.70,
            "low": 59371.10,
            "close": 59421.80,
            "volume": 1293.98,
            "isComplete": True,
        }
    )
    assert len(ws_mgr.events) == 1
    ev_type, payload = ws_mgr.events[0]
    assert ev_type == "live_candle_update"
    assert payload["candle"]["volume"] == pytest.approx(1293.98)
    engine_bars = coord.candle_engine.get_series_candles("BINANCE:FUTURES:BTCUSDT", "30m")
    assert len(engine_bars) == 1
    assert engine_bars[0]["isComplete"] is True


@pytest.mark.asyncio
async def test_binance_ws_subscribe_unsubscribes_previous_kline_on_timeframe_switch():
    adapter = BinanceWebSocketAdapter(product_type="FUTURES")
    adapter._ws = object()
    adapter._state = "CONNECTED"
    sent_unsubs: list[list[str]] = []
    sent_subs: list[list[str]] = []

    async def fake_unsub(streams: list[str]) -> None:
        sent_unsubs.append(streams)

    async def fake_sub(streams: list[str]) -> None:
        sent_subs.append(streams)
        adapter._confirmed_streams.update(streams)

    adapter._send_unsubscribe = fake_unsub  # type: ignore[method-assign]
    adapter._send_subscribe = fake_sub  # type: ignore[method-assign]

    await adapter.subscribe("BINANCE:FUTURES:BTCUSDT", "BTCUSDT", timeframe="1m")
    assert sent_subs[-1] == [
        "btcusdt@depth@100ms",
        "btcusdt@aggTrade",
        "btcusdt@kline_1m",
    ]

    await adapter.subscribe("BINANCE:FUTURES:BTCUSDT", "BTCUSDT", timeframe="30m")
    assert sent_unsubs == [["btcusdt@kline_1m"]]
    assert sent_subs[-1] == ["btcusdt@kline_30m"]


@pytest.mark.asyncio
async def test_binance_rest_418_cooldown_short_circuits_subsequent_calls():
    import time
    import httpx
    from app.market_data.binance.client import (
        BinanceRestRateLimitError,
        fetch_binance_klines,
        fetch_binance_orderbook_snapshot,
        reset_binance_rest_cooldown,
    )

    reset_binance_rest_cooldown()
    ban_until_ms = int(time.time() * 1000) + 120_000
    http_calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal http_calls
        http_calls += 1
        return httpx.Response(
            status_code=418,
            json={
                "code": -1003,
                "msg": f"Way too many requests; IP(127.0.0.1) banned until {ban_until_ms}. Please use the websocket.",
            },
            headers={"Retry-After": "120"},
        )

    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(transport=transport) as client:
        with pytest.raises(BinanceRestRateLimitError) as exc_info:
            await fetch_binance_klines(
                symbol="BTCUSDT",
                timeframe="30m",
                product_type="FUTURES",
                limit=16,
                client=client,
            )
        assert exc_info.value.status_code == 418
        assert exc_info.value.retry_after_sec is not None
        assert exc_info.value.retry_after_sec >= 110.0
        assert http_calls == 1

        # Subsequent kline & orderbook calls MUST short-circuit locally without hitting HTTP again
        with pytest.raises(BinanceRestRateLimitError):
            await fetch_binance_klines(
                symbol="BTCUSDT",
                timeframe="1m",
                product_type="FUTURES",
                limit=16,
                client=client,
            )
        with pytest.raises(BinanceRestRateLimitError):
            await fetch_binance_orderbook_snapshot(
                symbol="BTCUSDT",
                product_type="FUTURES",
                requested_depth=20,
                client=client,
            )
        assert http_calls == 1

    reset_binance_rest_cooldown()


@pytest.mark.asyncio
async def test_binance_proactive_weight_budget_pauses_before_429():
    import httpx
    from app.market_data.binance.client import (
        BinanceRestRateLimitError,
        fetch_binance_klines,
        fetch_binance_klines_range,
        is_binance_rest_in_cooldown,
        reset_binance_rest_cooldown,
    )

    reset_binance_rest_cooldown()
    http_calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal http_calls
        http_calls += 1
        return httpx.Response(
            status_code=200,
            json=[
                [1795860000000, "90000.0", "90100.0", "89900.0", "90050.0", "10.0", 1795860059999]
            ],
            headers={"X-MBX-USED-WEIGHT-1M": "2200"},
        )

    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(transport=transport) as client:
        bars = await fetch_binance_klines(
            symbol="BTCUSDT",
            timeframe="1m",
            product_type="FUTURES",
            limit=1,
            client=client,
        )
        assert len(bars) == 1
        assert is_binance_rest_in_cooldown("FUTURES") is True
        assert http_calls == 1

        # Next range backfill must abort cleanly via BinanceRestRateLimitError before issuing chunks
        with pytest.raises(BinanceRestRateLimitError):
            await fetch_binance_klines_range(
                symbol="BTCUSDT",
                timeframe="1m",
                product_type="FUTURES",
                start_time_ms=1795000000000,
                end_time_ms=1795860000000,
                max_bars=10_000,
                client=client,
            )
        assert http_calls == 1

    reset_binance_rest_cooldown()
