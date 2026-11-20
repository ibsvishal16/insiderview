"""Phase 3.2 Live CoinDCX Exchange WebSocket Integration Test.

Separated from deterministic mock tests (`test_phase3_2_websocket.py`) and guarded by an
explicit `asyncio.timeout(12.0)` plus `try ... finally` adapter shutdown.
"""

from __future__ import annotations

import asyncio
from typing import Any

import pytest

from app.market_data import (
    CoinDCXFuturesWebSocketAdapter,
    CoinDCXSpotWebSocketAdapter,
    LiveTradeProcessor,
    RealTimeCandleEngine,
)


@pytest.mark.asyncio
async def test_live_coindcx_spot_and_futures_websocket_integration() -> None:
    """Connect to official Spot (`wss://stream-spot.coindcx.com`) & Futures (`wss://stream.coindcx.com`) endpoints."""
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

    spot_trades: list[Any] = []
    futures_trades: list[Any] = []

    async def on_spot_trade(t: Any) -> None:
        spot_trades.append(t)
        engine.apply_trade(t)

    async def on_futures_trade(t: Any) -> None:
        futures_trades.append(t)
        engine.apply_trade(t)

    spot_ws = CoinDCXSpotWebSocketAdapter(
        trade_processor=processor,
        on_trade_callback=on_spot_trade,
        connect_timeout_sec=6.0,
    )
    futures_ws = CoinDCXFuturesWebSocketAdapter(
        trade_processor=processor,
        on_trade_callback=on_futures_trade,
        connect_timeout_sec=6.0,
    )

    try:
        # Official endpoints (docs.coindcx.com): Spot -> stream-spot, Futures -> stream
        assert spot_ws.ws_url.startswith("wss://stream-spot.coindcx.com/socket.io/?EIO=3")
        assert futures_ws.ws_url.startswith("wss://stream.coindcx.com/socket.io/?EIO=3")

        async with asyncio.timeout(25.0):
            await spot_ws.subscribe(
                instrument_id="COINDCX:SPOT:BTCUSDT",
                symbol="BTCUSDT",
                provider_pair="B-BTC_USDT",
            )
            await asyncio.sleep(0.4)
            await futures_ws.subscribe(
                instrument_id="COINDCX:FUTURES:BTCUSDT",
                symbol="BTCUSDT",
                provider_pair="B-BTC_USDT",
            )

            for _ in range(200):
                if (
                    spot_ws.get_status().state == "CONNECTED"
                    and futures_ws.get_status().state == "CONNECTED"
                    and len(spot_trades) >= 1
                    and len(futures_trades) >= 1
                ):
                    break
                await asyncio.sleep(0.1)

            spot_status = spot_ws.get_status()
            fut_status = futures_ws.get_status()
            assert spot_status.state == "CONNECTED"
            assert futures_ws.get_status().state == "CONNECTED"
            assert spot_status.endpoint.startswith("wss://stream-spot.coindcx.com")
            assert fut_status.endpoint.startswith("wss://stream.coindcx.com")
            # Actual trade events must be received on BOTH official endpoints
            assert len(spot_trades) >= 1, "No Spot new-trade received from wss://stream-spot.coindcx.com"
            assert len(futures_trades) >= 1, "No Futures new-trade received from wss://stream.coindcx.com"
            assert all(t.raw_metadata.get("pr") in (None, "spot") for t in spot_trades)
            assert all(t.product_type == "SPOT" for t in spot_trades)
            assert all(t.product_type == "FUTURES" for t in futures_trades)

            print(
                "LIVE_ENDPOINT_EVIDENCE",
                {
                    "spot_endpoint": spot_status.endpoint,
                    "spot_sid": spot_status.sid,
                    "spot_trades": len(spot_trades),
                    "spot_sample": {"T": spot_trades[0].timestamp_ms, "p": spot_trades[0].price, "q": spot_trades[0].quantity},
                    "futures_endpoint": fut_status.endpoint,
                    "futures_sid": fut_status.sid,
                    "futures_trades": len(futures_trades),
                    "futures_sample": {"T": futures_trades[0].timestamp_ms, "p": futures_trades[0].price, "q": futures_trades[0].quantity},
                },
            )

            spot_bars = engine.get_series_candles("COINDCX:SPOT:BTCUSDT", "1m")
            assert len(spot_bars) >= 1
            assert spot_bars[-1]["productType"] == "SPOT"
            assert spot_bars[-1]["volumeUnit"] == "BTC (Spot Base Asset)"
            assert spot_bars[-1]["isComplete"] is False

            fut_bars = engine.get_series_candles("COINDCX:FUTURES:BTCUSDT", "1m")
            assert len(fut_bars) >= 1
            assert fut_bars[-1]["productType"] == "FUTURES"
            assert fut_bars[-1]["volumeUnit"] == "BTC (Futures Contract Qty)"
            assert fut_bars[-1]["isComplete"] is False
    finally:
        await spot_ws.stop()
        await futures_ws.stop()
