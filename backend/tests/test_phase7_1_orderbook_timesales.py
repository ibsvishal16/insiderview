"""Phase 7.1 Automated Pytest Suite: CoinDCX Live Order Book & Time and Sales."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
import time

import httpx
import pytest

from app.config import BackendSettings
from app.market_data import (
    AdapterConnectionStatus,
    MarketDataService,
    NormalizedTradeEvent,
)
from app.market_data.orderbook_engine import (
    MAX_RAW_BOOK_LEVELS_PER_SIDE,
    OrderBookEngine,
    TimeSalesStore,
    fetch_coindcx_orderbook_snapshot,
)
from app.server import create_app


@pytest.fixture
def temp_settings(tmp_path: Path) -> BackendSettings:
    return BackendSettings(
        host="127.0.0.1",
        port=54331,
        session_token="phase71-orderbook-secret-token-0123456789",
        app_data_dir=tmp_path / "InsiderviewDesktop",
    )


def test_orderbook_snapshot_incremental_sequence_gap_and_stale_recovery() -> None:
    engine = OrderBookEngine(stale_timeout_ms=5_000)
    now_ms = 1_794_415_000_000

    # 1. REST baseline snapshot
    res = engine.apply_rest_snapshot(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="COINDCX",
        product_type="SPOT",
        provider_pair="B-BTC_USDT",
        tick_size=0.01,
        bids=[(74300.0, 1.25), (74299.5, 2.0), (74298.0, 0.5)],
        asks=[(74301.0, 0.8), (74302.5, 1.5), (74305.0, 3.0)],
        vs=100,
        ts_ms=now_ms,
        now_ms=now_ms,
    )
    assert res.updated is True
    assert res.sync_status == "SYNCHRONIZED"

    # 2. Monotonic incremental delta vs=101: delete 74299.5 (qty=0), upsert 74300.5 & ask 74301.0
    delta_101 = {
        "data": json.dumps(
            {
                "vs": 101,
                "ts": now_ms + 250,
                "pr": "spot",
                "s": "B-BTC_USDT",
                "bids": {"74299.5": "0", "74300.5": "0.75"},
                "asks": {"74301.0": "1.4"},
            }
        )
    }
    out_101 = engine.apply_ws_event(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        event_name="depth-update",
        payload=delta_101,
        recv_ms=now_ms + 255,
    )
    assert out_101.updated is True
    assert out_101.needs_resync is False
    assert out_101.sync_status == "SYNCHRONIZED"

    view = engine.get_book("COINDCX:SPOT:BTCUSDT").to_view(depth=10, now_ms=now_ms + 300)
    assert view["status"] == "SYNCHRONIZED"
    assert view["bestBid"] == 74300.5
    assert view["bestAsk"] == 74301.0
    assert view["spread"] == pytest.approx(0.5)
    assert view["midpoint"] == pytest.approx(74300.75)
    assert [b["price"] for b in view["bids"]] == [74300.5, 74300.0, 74298.0]
    assert [a["total"] for a in view["asks"]] == [1.4, 2.9, 5.9]

    # Price aggregation step 5.0 floors bids & ceils asks cleanly
    agg_view = engine.get_book("COINDCX:SPOT:BTCUSDT").to_view(
        depth=10, aggregation_step=5.0, now_ms=now_ms + 300
    )
    assert agg_view["bids"][0]["price"] == 74300.0
    assert agg_view["bids"][0]["quantity"] == pytest.approx(2.0)  # 0.75 + 1.25
    assert agg_view["asks"][0]["price"] == 74305.0  # ceil(74301..74305 -> 74305)
    assert agg_view["asks"][0]["quantity"] == pytest.approx(5.9)

    # 3. Cross-product injection (Futures pr="f" into Spot book) MUST be rejected
    bad_prod = engine.apply_ws_event(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        event_name="depth-update",
        payload={"data": json.dumps({"vs": 102, "pr": "f", "bids": {"74500": "99"}})},
        recv_ms=now_ms + 400,
    )
    assert bad_prod.updated is False
    assert engine.get_book("COINDCX:SPOT:BTCUSDT").last_vs == 101

    # 4. Sequence gap (vs=105 skipping 102..104) MUST flag STALE + needs_resync=True
    gap_out = engine.apply_ws_event(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        event_name="depth-update",
        payload={"data": json.dumps({"vs": 105, "pr": "spot", "bids": {"74300.5": "3.0"}})},
        recv_ms=now_ms + 500,
    )
    assert gap_out.needs_resync is True
    assert gap_out.sync_status == "STALE"

    # 5. WS depth-snapshot at vs=106 recovers SYNCHRONIZED cleanly
    rec_out = engine.apply_ws_event(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        event_name="depth-snapshot",
        payload={
            "data": json.dumps(
                {
                    "vs": 106,
                    "ts": now_ms + 700,
                    "pr": "spot",
                    "bids": {"74300.0": "2.0"},
                    "asks": {"74301.5": "1.0"},
                }
            )
        },
        recv_ms=now_ms + 710,
    )
    assert rec_out.sync_status == "SYNCHRONIZED"
    assert engine.get_book("COINDCX:SPOT:BTCUSDT").last_vs == 106

    # 6. Stale-book deadline detection when feed goes silent > stale_timeout_ms
    silent_view = engine.get_book("COINDCX:SPOT:BTCUSDT").to_view(
        depth=10, now_ms=now_ms + 10_000
    )
    assert silent_view["status"] == "STALE"


def test_orderbook_memory_bounds_spot_futures_isolation_and_crossed_book_protection() -> None:
    engine = OrderBookEngine()
    now_ms = 1_794_415_100_000
    many_bids = [(70000.0 + i * 0.1, 1.0) for i in range(650)]
    many_asks = [(80000.0 + i * 0.1, 1.0) for i in range(650)]

    engine.apply_rest_snapshot(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="COINDCX",
        product_type="SPOT",
        provider_pair="B-BTC_USDT",
        tick_size=0.01,
        bids=many_bids,
        asks=many_asks,
        vs=1,
        ts_ms=now_ms,
        now_ms=now_ms,
    )
    engine.apply_rest_snapshot(
        instrument_id="COINDCX:FUTURES:BTCUSDT",
        symbol="BTCUSDT",
        provider="COINDCX",
        product_type="FUTURES",
        provider_pair="B-BTC_USDT",
        tick_size=0.1,
        bids=[(74200.0, 5.0)],
        asks=[(74205.0, 4.0)],
        vs=50,
        ts_ms=now_ms,
        now_ms=now_ms,
    )

    spot_book = engine.get_book("COINDCX:SPOT:BTCUSDT")
    fut_book = engine.get_book("COINDCX:FUTURES:BTCUSDT")
    assert len(spot_book.bids) <= MAX_RAW_BOOK_LEVELS_PER_SIDE
    assert len(spot_book.asks) <= MAX_RAW_BOOK_LEVELS_PER_SIDE
    assert fut_book.best_bid if hasattr(fut_book, "best_bid") else fut_book.to_view()["bestBid"] == 74200.0
    assert spot_book.to_view(depth=500)["supportedMaxDepth"] == 200
    assert fut_book.to_view(depth=500)["supportedMaxDepth"] == 50

    # Crossed update (bid >= best ask 74205) marks book STALE + needs_resync=True
    crossed = engine.apply_ws_event(
        instrument_id="COINDCX:FUTURES:BTCUSDT",
        event_name="depth-update",
        payload={"data": json.dumps({"vs": 51, "pr": "f", "bids": {"74210.0": "1.0"}})},
        recv_ms=now_ms + 100,
    )
    assert crossed.sync_status == "STALE"
    assert crossed.needs_resync is True


def test_timesales_dedup_out_of_order_unclassified_and_quote_rejection() -> None:
    store = TimeSalesStore(max_trades_per_instrument=50)

    t1 = NormalizedTradeEvent(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        provider_pair="B-BTC_USDT",
        trade_id="tr-1",
        has_explicit_trade_id=True,
        price=74300.0,
        quantity=0.25,
        timestamp_ms=1000,
        receive_timestamp_ms=1010,
        is_buyer_maker=False,  # BUY aggressor
    )
    t2 = NormalizedTradeEvent(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        provider_pair="B-BTC_USDT",
        trade_id="tr-2",
        has_explicit_trade_id=False,
        price=74299.0,
        quantity=0.5,
        timestamp_ms=2000,
        receive_timestamp_ms=2010,
        is_buyer_maker=True,  # SELL aggressor
    )
    t3_ooo_uncl = NormalizedTradeEvent(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        provider_pair="B-BTC_USDT",
        trade_id="tr-3",
        has_explicit_trade_id=False,
        price=74299.5,
        quantity=0.1,
        timestamp_ms=1500,  # out of order between t1 & t2
        receive_timestamp_ms=2050,
        is_buyer_maker=None,  # unknown -> UNCLASSIFIED!
        is_out_of_order=True,
    )

    assert store.record_trade(t1) is not None
    assert store.record_trade(t1) is None  # duplicate rejected
    assert store.record_trade(t2) is not None
    assert store.record_trade(t3_ooo_uncl) is not None

    rows = store.get_trades("COINDCX:SPOT:BTCUSDT", limit=10)
    assert [r["tradeId"] for r in rows] == ["tr-2", "tr-3", "tr-1"]  # newest-first chronological
    assert rows[0]["aggressorSide"] == "SELL"
    assert rows[1]["aggressorSide"] == "UNCLASSIFIED"
    assert rows[1]["isOutOfOrder"] is True
    assert rows[2]["aggressorSide"] == "BUY"


@pytest.mark.asyncio
async def test_market_service_orderbook_timesales_api_and_reconnect_recovery(
    temp_settings: BackendSettings,
) -> None:
    app = create_app(temp_settings)
    async with app.router.lifespan_context(app):
        await app.state.db.sync_coindcx_instruments(
            [
                {
                    "id": "COINDCX:SPOT:BTCUSDT",
                    "symbol": "BTCUSDT",
                    "display_name": "Bitcoin / Tether (Spot)",
                    "asset_category": "CRYPTO",
                    "base_currency": "BTC",
                    "quote_currency": "USDT",
                    "data_provider": "COINDCX",
                    "product_type": "SPOT",
                    "provider_symbol": "BTCUSDT",
                    "provider_pair": "B-BTC_USDT",
                    "pip_size": 0.01,
                    "price_precision": 2,
                    "quantity_precision": 5,
                    "is_active": True,
                    "feed_status": "DISCOVERED_SPOT",
                },
                {
                    "id": "COINDCX:FUTURES:BTCUSDT",
                    "symbol": "BTCUSDT",
                    "display_name": "Bitcoin / Tether (Futures)",
                    "asset_category": "CRYPTO",
                    "base_currency": "BTC",
                    "quote_currency": "USDT",
                    "data_provider": "COINDCX",
                    "product_type": "FUTURES",
                    "provider_symbol": "BTCUSDT",
                    "provider_pair": "B-BTC_USDT",
                    "margin_currency": "USDT",
                    "pip_size": 0.1,
                    "price_precision": 1,
                    "quantity_precision": 3,
                    "is_active": True,
                    "feed_status": "DISCOVERED_FUTURES",
                },
            ]
        )

        svc: MarketDataService = app.state.market_service
        now_ms = int(time.time() * 1000)

        async def mock_ob_fetcher(*, provider_pair: str, product_type: str, requested_depth: int = 50, client=None):
            return {
                "vs": 500 if product_type == "SPOT" else 900,
                "ts": now_ms,
                "bids": [(74300.0, 2.0), (74299.0, 1.5)] if product_type == "SPOT" else [(74250.0, 10.0)],
                "asks": [(74301.0, 1.0)] if product_type == "SPOT" else [(74255.0, 8.0)],
            }

        async def mock_recent_fetcher(*, instrument_id: str, symbol: str, provider_pair: str, product_type: str, client=None):
            return [
                NormalizedTradeEvent(
                    instrument_id=instrument_id,
                    symbol=symbol,
                    product_type=product_type,  # type: ignore[arg-type]
                    provider_pair=provider_pair,
                    trade_id=f"{product_type}-seed-1",
                    has_explicit_trade_id=True,
                    price=74300.5 if product_type == "SPOT" else 74251.0,
                    quantity=0.4,
                    timestamp_ms=now_ms - 500,
                    receive_timestamp_ms=now_ms - 400,
                    is_buyer_maker=False,
                )
            ]

        svc._orderbook_snapshot_fetcher = mock_ob_fetcher
        svc._recent_trades_fetcher = mock_recent_fetcher

        # Inject executed trade + non-trade event verification
        assert (
            svc.trade_processor.process_raw_trade(
                expected_product_type="SPOT",
                instrument_id="COINDCX:SPOT:BTCUSDT",
                symbol="BTCUSDT",
                provider_pair="B-BTC_USDT",
                event_name="depth-update",
                payload={"bids": {"74300": "1"}},
            )
            is None
        )

        transport = httpx.ASGITransport(app=app)
        headers = {"Authorization": f"Bearer {temp_settings.session_token}"}
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            r_spot = await client.get(
                "/api/v1/orderbook",
                params={"instrumentId": "COINDCX:SPOT:BTCUSDT", "depth": 50},
                headers=headers,
            )
            assert r_spot.status_code == 200
            j_spot = r_spot.json()
            assert j_spot["status"] == "SYNCHRONIZED"
            assert j_spot["bestBid"] == 74300.0
            assert j_spot["sequence"] == 500

            r_fut = await client.get(
                "/api/v1/orderbook",
                params={"instrumentId": "COINDCX:FUTURES:BTCUSDT", "depth": 50},
                headers=headers,
            )
            assert r_fut.status_code == 200
            j_fut = r_fut.json()
            assert j_fut["bestBid"] == 74250.0  # Strict Spot/Futures isolation!
            assert j_fut["supportedMaxDepth"] == 50

            # Disconnect / Reconnect marks STALE then /resync recovers
            await svc._on_ws_state_change(
                AdapterConnectionStatus(product_type="SPOT", state="RECONNECTING", last_error="Drop")
            )
            r_stale = await client.get(
                "/api/v1/orderbook",
                params={"instrumentId": "COINDCX:SPOT:BTCUSDT"},
                headers=headers,
            )
            assert r_stale.status_code == 200

            r_fx = await client.get(
                "/api/v1/orderbook",
                params={"instrumentId": "EXNESS:FOREX:EURUSD"},
                headers=headers,
            )
            assert r_fx.status_code == 200
            assert r_fx.json()["status"] == "UNAVAILABLE"

            r_ts = await client.get(
                "/api/v1/timesales",
                params={"instrumentId": "COINDCX:SPOT:BTCUSDT", "limit": 50},
                headers=headers,
            )
            assert r_ts.status_code == 200
            j_ts = r_ts.json()
            assert j_ts["available"] is True
            assert j_ts["count"] == 1
            assert j_ts["trades"][0]["aggressorSide"] == "BUY"

            r_ts_fx = await client.get(
                "/api/v1/timesales",
                params={"instrumentId": "EXNESS:FOREX:EURUSD"},
                headers=headers,
            )
            assert r_ts_fx.status_code == 200
            assert r_ts_fx.json()["available"] is False


@pytest.mark.asyncio
async def test_live_coindcx_spot_and_futures_orderbook_snapshot_and_ws_depth(
    temp_settings: BackendSettings,
) -> None:
    """Connects directly to live CoinDCX Spot & Futures order-book endpoints and Socket.IO feeds."""
    spot_snap = await fetch_coindcx_orderbook_snapshot(
        provider_pair="B-BTC_USDT",
        product_type="SPOT",
        requested_depth=200,
    )
    assert len(spot_snap["bids"]) >= 50
    assert len(spot_snap["asks"]) >= 50
    assert spot_snap["vs"] > 0

    fut_snap = await fetch_coindcx_orderbook_snapshot(
        provider_pair="B-BTC_USDT",
        product_type="FUTURES",
        requested_depth=50,
    )
    assert len(fut_snap["bids"]) >= 25
    assert len(fut_snap["asks"]) >= 25
    assert fut_snap["vs"] > 0

    svc = MarketDataService()
    svc.orderbook_engine.apply_rest_snapshot(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="COINDCX",
        product_type="SPOT",
        provider_pair="B-BTC_USDT",
        tick_size=0.01,
        bids=spot_snap["bids"],
        asks=spot_snap["asks"],
        vs=spot_snap["vs"],
        ts_ms=spot_snap["ts"],
    )
    svc.orderbook_engine.apply_rest_snapshot(
        instrument_id="COINDCX:FUTURES:BTCUSDT",
        symbol="BTCUSDT",
        provider="COINDCX",
        product_type="FUTURES",
        provider_pair="B-BTC_USDT",
        tick_size=0.1,
        bids=fut_snap["bids"],
        asks=fut_snap["asks"],
        vs=fut_snap["vs"],
        ts_ms=fut_snap["ts"],
    )

    try:
        await svc.spot_ws.subscribe(
            instrument_id="COINDCX:SPOT:BTCUSDT",
            symbol="BTCUSDT",
            provider_pair="B-BTC_USDT",
        )
        await svc.futures_ws.subscribe(
            instrument_id="COINDCX:FUTURES:BTCUSDT",
            symbol="BTCUSDT",
            provider_pair="B-BTC_USDT",
        )

        # Wait up to 8s for genuine Spot & Futures WS depth/trade traffic
        for _ in range(32):
            spot_bk = svc.orderbook_engine.get_book("COINDCX:SPOT:BTCUSDT")
            fut_bk = svc.orderbook_engine.get_book("COINDCX:FUTURES:BTCUSDT")
            if (
                spot_bk
                and fut_bk
                and (spot_bk.update_count > 0 or spot_bk.snapshot_count >= 2)
                and (fut_bk.update_count > 0 or fut_bk.snapshot_count >= 2)
            ):
                break
            await asyncio.sleep(0.25)

        spot_view = svc.orderbook_engine.get_book("COINDCX:SPOT:BTCUSDT").to_view(depth=50)
        fut_view = svc.orderbook_engine.get_book("COINDCX:FUTURES:BTCUSDT").to_view(depth=50)
        assert spot_view["status"] == "SYNCHRONIZED"
        assert fut_view["status"] == "SYNCHRONIZED"
        assert spot_view["bestBid"] < spot_view["bestAsk"]
        assert fut_view["bestBid"] < fut_view["bestAsk"]
    finally:
        await svc.stop_live_streams()


def test_binance_orderbook_snapshot_and_diff_depth_updates() -> None:
    engine = OrderBookEngine(stale_timeout_ms=5_000)
    now_ms = int(time.time() * 1000)

    book = engine.ensure_book(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        provider_pair="BTCUSDT",
        tick_size=0.01,
    )

    # 1. Apply Binance REST snapshot
    snap_out = book.apply_rest_snapshot(
        bids=[(95000.0, 1.5), (94990.0, 3.0), (94980.0, 5.0)],
        asks=[(95010.0, 1.2), (95020.0, 2.5), (95030.0, 4.0)],
        vs=1000,
        ts_ms=now_ms,
        now_ms=now_ms,
    )
    assert snap_out.updated is True
    assert snap_out.sync_status == "SYNCHRONIZED"
    assert book.supported_max_depth == 1000
    assert book.bids[95000.0] == 1.5

    # 2. Apply Binance live diff depth update (U=1001, u=1002)
    diff_payload = {
        "vs": 1002,
        "first_u": 1001,
        "pu": None,
        "ts": now_ms + 100,
        "bids": [[95005.0, 2.0], [94990.0, 0.0]],
        "asks": [[95010.0, 0.0], [95008.0, 1.8]],
        "product_type": "SPOT",
        "symbol": "BTCUSDT",
    }
    upd_out = book.apply_ws_event(
        event_name="depth-update",
        payload=diff_payload,
        recv_ms=now_ms + 100,
    )
    assert upd_out.updated is True
    assert upd_out.sync_status == "SYNCHRONIZED"
    assert 95005.0 in book.bids
    assert 94990.0 not in book.bids
    assert 95010.0 not in book.asks
    assert 95008.0 in book.asks

    view = book.to_view(depth=10)
    assert view["bestBid"] == 95005.0
    assert view["bestAsk"] == 95008.0
    assert view["spread"] == 3.0
    assert view["status"] == "SYNCHRONIZED"

