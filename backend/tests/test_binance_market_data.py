"""Unit tests for Binance Level 2 Market Data & Candle Engine Integration."""

from __future__ import annotations

import asyncio
from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest

from app.db import DatabaseManager
from app.market_data.binance.catalog import (
    BINANCE_ALLOWED_SYMBOLS,
    BINANCE_CRYPTO_SYMBOLS,
    get_binance_records,
)
from app.market_data.binance.client import (
    _extract_side_tuples,
    fetch_binance_klines,
    fetch_binance_orderbook_snapshot,
)
from app.market_data.binance.ws import BinanceWebSocketAdapter
from app.market_data.trade_processor import NormalizedTradeEvent


def test_binance_catalog_contains_all_core_crypto_scripts() -> None:
    """Verify all 15 core crypto instruments requested by the user are configured."""
    expected_core = [
        "BTCUSDT",
        "ETHUSDT",
        "BNBUSDT",
        "SOLUSDT",
        "XRPUSDT",
        "ADAUSDT",
        "DOGEUSDT",
        "AVAXUSDT",
        "DOTUSDT",
        "LINKUSDT",
        "LTCUSDT",
        "BCHUSDT",
        "ATOMUSDT",
        "UNIUSDT",
        "NEARUSDT",
    ]
    for sym in expected_core:
        assert sym in BINANCE_ALLOWED_SYMBOLS, f"Missing core symbol: {sym}"

    spot_records = get_binance_records("SPOT")
    futures_records = get_binance_records("FUTURES")

    assert len(spot_records) >= 15
    assert len(futures_records) >= 15

    # Check composite ID conventions
    btc_spot = next(r for r in spot_records if r["symbol"] == "BTCUSD")
    assert btc_spot["id"] == "BINANCE:SPOT:BTCUSD"
    assert btc_spot["quote_currency"] == "USD"
    assert btc_spot["display_name"] == "Bitcoin / US Dollar"
    assert btc_spot["data_provider"] == "BINANCE"
    assert btc_spot["product_type"] == "SPOT"
    assert btc_spot["asset_category"] == "CRYPTO"
    assert btc_spot["provider_symbol"] == "BTCUSDT"

    btc_fut = next(r for r in futures_records if r["symbol"] == "BTCUSDT")
    assert btc_fut["id"] == "BINANCE:FUTURES:BTCUSDT"
    assert btc_fut["quote_currency"] == "USDT"
    assert btc_fut["data_provider"] == "BINANCE"
    assert btc_fut["product_type"] == "FUTURES"


def test_binance_depth_side_extraction() -> None:
    """Verify parsing raw Binance [[price, qty], ...] levels into float tuples."""
    raw = [["66800.50", "1.234"], ["66790.00", "5.000"], ["invalid", "10"], ["500", "0"]]
    tuples = _extract_side_tuples(raw)
    assert len(tuples) == 3
    assert tuples[0] == (66800.50, 1.234)
    assert tuples[1] == (66790.00, 5.000)
    assert tuples[2] == (500.0, 0.0)


@pytest.mark.asyncio
async def test_binance_ws_adapter_message_dispatch() -> None:
    """Verify Binance WebSocket adapter dispatches depth, trade (with buy/sell side), and klines."""
    trades_received: list[NormalizedTradeEvent] = []
    depth_events: list[tuple] = []
    candles_received: list[dict] = []

    async def on_trade(t: NormalizedTradeEvent) -> None:
        trades_received.append(t)

    async def on_depth(prod, inst_id, event_name, payload, recv_ms) -> None:
        depth_events.append((prod, inst_id, event_name, payload))

    async def on_candle(c: dict) -> None:
        candles_received.append(c)

    adapter = BinanceWebSocketAdapter(
        product_type="SPOT",
        on_trade_callback=on_trade,
        on_depth_callback=on_depth,
        on_candle_callback=on_candle,
    )

    await adapter.subscribe("BINANCE:SPOT:BTCUSD", "BTCUSD")

    # 1. Depth Update frame
    depth_msg = {
        "e": "depthUpdate",
        "E": 1794662000000,
        "s": "BTCUSDT",
        "U": 1001,
        "u": 1010,
        "b": [["66800.00", "1.5"]],
        "a": [["66801.00", "2.0"]],
    }
    await adapter._handle_binance_message(depth_msg)

    assert len(depth_events) == 1
    prod, inst_id, event_name, payload = depth_events[0]
    assert prod == "SPOT"
    assert inst_id == "BINANCE:SPOT:BTCUSD"
    assert payload["vs"] == 1010
    assert payload["bids"] == [[66800.00, 1.5]]

    # 2. AggTrade frame: buyer is maker (m=True) -> Seller is aggressor
    trade_sell_msg = {
        "e": "aggTrade",
        "E": 1794662000500,
        "s": "BTCUSDT",
        "a": 55555,
        "p": "66800.00",
        "q": "0.15",
        "T": 1794662000500,
        "m": True,
    }
    await adapter._handle_binance_message(trade_sell_msg)
    assert len(trades_received) == 1
    assert trades_received[0].is_buyer_maker is True
    assert trades_received[0].price == 66800.00
    assert trades_received[0].quantity == 0.15

    # 3. AggTrade frame: buyer is taker (m=False) -> Buyer is aggressor
    trade_buy_msg = {
        "e": "aggTrade",
        "E": 1794662000600,
        "s": "BTCUSDT",
        "a": 55556,
        "p": "66801.00",
        "q": "0.85",
        "T": 1794662000600,
        "m": False,
    }
    await adapter._handle_binance_message(trade_buy_msg)
    assert len(trades_received) == 2
    assert trades_received[1].is_buyer_maker is False

    # 4. Kline frame
    kline_msg = {
        "e": "kline",
        "E": 1794662000700,
        "s": "BTCUSDT",
        "k": {
            "t": 1794662000000,
            "T": 1794662059999,
            "s": "BTCUSDT",
            "i": "1m",
            "o": "66800.00",
            "c": "66805.00",
            "h": "66810.00",
            "l": "66795.00",
            "v": "12.5",
            "x": False,
        },
    }
    await adapter._handle_binance_message(kline_msg)
    assert len(candles_received) == 1
    assert candles_received[0]["open"] == 66800.00
    assert candles_received[0]["close"] == 66805.00


@pytest.mark.asyncio
async def test_db_sync_binance_catalog(tmp_path: Path) -> None:
    """Verify DatabaseManager.sync_binance_catalog persists all Binance instruments."""
    db_file = tmp_path / "test_binance.sqlite3"
    db = DatabaseManager(db_file)
    await db.initialize()
    try:
        res = await db.sync_binance_catalog()
        assert res["spotCount"] >= 15
        assert res["futuresCount"] >= 15
        assert res["totalSynced"] == res["spotCount"] + res["futuresCount"]

        # Check retrieval by composite id
        spot_btc = await db.get_instrument_by_id_or_symbol("BINANCE:SPOT:BTCUSD")
        assert spot_btc is not None
        assert spot_btc["dataProvider"] == "BINANCE"
        assert spot_btc["productType"] == "SPOT"
        assert spot_btc["quoteCurrency"] == "USD"
        assert spot_btc["symbol"] == "BTCUSD"

        fut_btc = await db.get_instrument_by_id_or_symbol("BINANCE:FUTURES:BTCUSDT")
        assert fut_btc is not None
        assert fut_btc["dataProvider"] == "BINANCE"
        assert fut_btc["productType"] == "FUTURES"
    finally:
        await db.close()


def test_binance_timeframe_capability_and_aggregation() -> None:
    """Verify Binance native vs aggregated timeframe capability resolution."""
    from app.market_data.binance.client import resolve_binance_capability

    # Native timeframes
    for tf in ["1m", "3m", "5m", "15m", "30m", "1h", "2h", "4h", "6h", "8h", "12h", "1D", "1W", "1M"]:
        cap = resolve_binance_capability(tf)
        assert cap.is_native is True, f"{tf} should be native"
        assert cap.source_timeframe in (tf, tf.lower())

    # Aggregated timeframes
    cap_10m = resolve_binance_capability("10m")
    assert cap_10m.is_native is False
    assert cap_10m.source_timeframe == "5m"
    assert cap_10m.expected_source_bars == 2

    cap_3h = resolve_binance_capability("3h")
    assert cap_3h.is_native is False
    assert cap_3h.source_timeframe == "1h"
    assert cap_3h.expected_source_bars == 3

    cap_45m = resolve_binance_capability("45m")
    assert cap_45m.is_native is False
    assert cap_45m.source_timeframe == "15m"
    assert cap_45m.expected_source_bars == 3


@pytest.mark.asyncio
async def test_fetch_binance_klines_range_chunking() -> None:
    """Verify fetch_binance_klines_range chunks large time ranges and merges results."""
    from app.market_data.binance.client import fetch_binance_klines_range

    start_ms = 1_700_000_000_000
    end_ms = start_ms + (2500 * 60_000)  # 2501 minutes -> 3 chunks

    async def fake_fetch(**kwargs):
        w_start = kwargs["start_time_ms"]
        w_end = kwargs["end_time_ms"]
        bars = []
        t = w_start
        while t <= w_end and len(bars) < 1000:
            bars.append({
                "symbol": "BINANCE:SPOT:BTCUSDT",
                "timeframe": "1m",
                "open_time_ms": t,
                "open": 65000.0,
                "high": 65010.0,
                "low": 64990.0,
                "close": 65005.0,
                "volume": 1.5,
                "is_complete": True,
                "source": "BINANCE_SPOT_REST",
            })
            t += 60_000
        return bars

    with patch("app.market_data.binance.client.fetch_binance_klines", side_effect=fake_fetch):
        bars = await fetch_binance_klines_range(
            symbol="BTCUSDT",
            timeframe="1m",
            product_type="SPOT",
            start_time_ms=start_ms,
            end_time_ms=end_ms,
            max_bars=10_000,
        )
        assert len(bars) >= 2500
        assert bars[0]["open_time_ms"] == start_ms
        assert bars[-1]["open_time_ms"] <= end_ms


@pytest.mark.asyncio
async def test_binance_daily_inner_footprint_15_candles(tmp_path: Path) -> None:
    """Verify get_inner_footprint_data for Binance daily timeframe loads at least 15 candles."""
    from app.market_data import MarketDataService, BoundedMarketCache
    from app.market_data.aggregator import compute_utc_bucket_start_ms

    db_file = tmp_path / "test_fp_binance.sqlite3"
    db = DatabaseManager(db_file)
    await db.initialize()
    await db.sync_binance_catalog()

    cache = BoundedMarketCache()
    service = MarketDataService()

    # Create 16 days worth of synthetic 1m candles for Binance BTCUSDT
    now_ms = 1_700_000_000_000
    # Align to daily bucket
    day_open = compute_utc_bucket_start_ms(now_ms, "1D")
    fifteen_days_ms = 15 * 86_400_000
    start_1m_ms = day_open - fifteen_days_ms

    async def fake_fetch_range(**kwargs):
        # Generate 1m bars across requested range
        w_start = kwargs["start_time_ms"]
        w_end = kwargs["end_time_ms"]
        bars = []
        t = w_start
        while t <= w_end:
            bars.append({
                "symbol": "BINANCE:FUTURES:BTCUSDT",
                "timeframe": "1m",
                "open_time_ms": t,
                "open": 60000.0,
                "high": 60100.0,
                "low": 59900.0,
                "close": 60050.0,
                "volume": 2.5,
                "is_complete": True,
                "source": "BINANCE_FUTURES_REST",
            })
            t += 60_000
            if len(bars) >= 35_000:
                break
        return bars

    with patch("app.market_data.fetch_binance_klines_range", side_effect=fake_fetch_range):
        result = await service.get_inner_footprint_data(
            db=db,
            cache=cache,
            identifier="BINANCE:FUTURES:BTCUSDT",
            timeframe="1D",
            end_time_ms=day_open + 86_400_000 - 1,
            limit=15,
        )

        assert result["hasData"] is True
        assert result["provider"] == "BINANCE"
        assert result["productType"] == "FUTURES"
        assert result["timeframe"] == "1D"
        # Must show at least 15 daily candles with footprint
        assert len(result["candles"]) >= 15
        assert result["count"] >= 15

        # Verify cluster properties on candles
        for c in result["candles"]:
            assert "levels" in c
            assert len(c["levels"]) > 0
            assert c["totalVolume"] > 0
            assert "candleDelta" in c
            assert "tickSize" in c
            assert c["tickSize"] > 0

        # Verify 1m candles were saved to SQLite
        stored_1m = await db.get_candles("BINANCE:FUTURES:BTCUSDT", "1m", limit=100)
        assert len(stored_1m) > 0

    await db.close()


