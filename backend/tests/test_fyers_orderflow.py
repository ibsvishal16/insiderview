"""Tests for FYERS 5-level HSM DOM, Lee-Ready Quote-Rule classification, and Indian Orderflow unlock."""

from __future__ import annotations

import struct
import time
from pathlib import Path
from unittest.mock import patch

import httpx
import pytest

from app.config import BackendSettings
from app.db import DatabaseManager
from app.server import create_app
from app.market_data import MarketDataService
from app.market_data.fyers.auth import FyersAuthManager
from app.market_data.fyers.config import FyersConfig
from app.market_data.fyers.live import (
    FYERS_INT32_SENTINEL,
    FyersLiveFeed,
    infer_fyers_quote_rule_side,
)
from app.market_data.fyers.symbols import DEPTH_VAL


def _build_fyers_dp_snapshot_packet(
    *,
    topic_id: int,
    topic_name: str,
    values: dict[str, int],
    multiplier: int = 1,
    precision: int = 2,
) -> bytes:
    """Build an authentic binary HSM resp_type=6 pkt_type=83 depth snapshot frame."""
    header = struct.pack(">HI", 0, 1) + b"\x00" + struct.pack("!H", 1)
    # Wait: _handle_datafeed_response reads data[3:7] (>I) and data[7:9] (>H), so prefix is 9 bytes
    prefix = b"\x00\x00\x06" + struct.pack(">IH", 101, 1)
    assert len(prefix) == 9
    del header

    name_bytes = topic_name.encode("utf-8")
    body = bytearray()
    body.append(83)
    body.extend(struct.pack("H", topic_id))
    body.append(len(name_bytes))
    body.extend(name_bytes)
    field_count = len(DEPTH_VAL)
    body.append(field_count)
    for fname in DEPTH_VAL:
        body.extend(struct.pack(">i", values.get(fname, FYERS_INT32_SENTINEL)))
    body.extend(b"\x00\x00")
    body.extend(struct.pack(">H", multiplier))
    body.append(precision)
    for label in ("NSE", "2885", "RELIANCE-EQ"):
        lb = label.encode("utf-8")
        body.append(len(lb))
        body.extend(lb)
    return prefix + bytes(body)


def _build_fyers_dp_update_packet(
    *,
    topic_id: int,
    values: dict[str, int],
) -> bytes:
    """Build a binary HSM pkt_type=85 full-mode update frame."""
    prefix = b"\x00\x00\x06" + struct.pack(">IH", 102, 1)
    body = bytearray()
    body.append(85)
    body.extend(struct.pack("H", topic_id))
    field_count = len(DEPTH_VAL)
    body.append(field_count)
    for fname in DEPTH_VAL:
        body.extend(struct.pack(">i", values.get(fname, FYERS_INT32_SENTINEL)))
    return prefix + bytes(body)


def test_fyers_quote_rule_and_tick_rule_classification() -> None:
    """Verify Lee-Ready Quote Rule + Tick Rule fallback and honest UNCLASSIFIED handling."""
    # Trade at or above Ask -> Aggressive Buyer (is_buyer_maker=False, side=BUY)
    assert infer_fyers_quote_rule_side(ltp=2500.50, bid=2500.00, ask=2500.50) == (False, "BUY")
    assert infer_fyers_quote_rule_side(ltp=2501.00, bid=2500.00, ask=2500.50) == (False, "BUY")

    # Trade at or below Bid -> Aggressive Seller (is_buyer_maker=True, side=SELL)
    assert infer_fyers_quote_rule_side(ltp=2500.00, bid=2500.00, ask=2500.50) == (True, "SELL")
    assert infer_fyers_quote_rule_side(ltp=2499.75, bid=2500.00, ask=2500.50) == (True, "SELL")

    # Mid-spread classification relative to midpoint (2500.25)
    assert infer_fyers_quote_rule_side(ltp=2500.35, bid=2500.00, ask=2500.50) == (False, "BUY")
    assert infer_fyers_quote_rule_side(ltp=2500.15, bid=2500.00, ask=2500.50) == (True, "SELL")

    # Exact midpoint or invalid spread falls back to Tick Rule
    assert infer_fyers_quote_rule_side(
        ltp=2500.25, bid=2500.00, ask=2500.50, prev_ltp=2500.10
    ) == (False, "BUY")
    assert infer_fyers_quote_rule_side(
        ltp=2500.25, bid=2500.00, ask=2500.50, prev_ltp=2500.40
    ) == (True, "SELL")

    # No valid quote and no prior tick -> UNCLASSIFIED (never fabricated!)
    assert infer_fyers_quote_rule_side(ltp=2500.25, bid=None, ask=None, prev_ltp=None) == (
        None,
        "UNCLASSIFIED",
    )


@pytest.mark.asyncio
async def test_fyers_live_feed_resolves_dp_tokens_and_decodes_5level_depth() -> None:
    """Verify `_resolve_hsm_tokens` requests both `sf|` and `dp|` for non-index and emits 5-level DOM."""
    cfg = FyersConfig(enabled=True, app_id="SYN1-100", access_token="TOK1")
    auth = FyersAuthManager(cfg)
    depth_events: list[dict] = []

    async def on_depth(payload: dict) -> None:
        depth_events.append(payload)

    feed = FyersLiveFeed(auth, on_depth_callback=on_depth)

    class _FakeResp:
        status_code = 200

        @staticmethod
        def json() -> dict:
            return {
                "s": "ok",
                "validSymbol": {
                    "NSE:RELIANCE-EQ": "10100000002885",
                    "MCX:CRUDEOIL26NOVFUT": "11200000044123",
                    "NSE:NIFTY50-INDEX": "10100000000000",
                },
            }

    with patch("app.market_data.fyers.live.httpx.AsyncClient.post", return_value=_FakeResp()):
        resolved = await feed._resolve_hsm_tokens(
            ["NSE:RELIANCE-EQ", "MCX:CRUDEOIL26NOVFUT", "NSE:NIFTY50-INDEX"]
        )

    assert "sf|nse_cm|2885" in resolved
    assert "dp|nse_cm|2885" in resolved
    assert "sf|mcx_fo|4123" in resolved
    assert "dp|mcx_fo|4123" in resolved
    assert "if|nse_cm|Nifty 50" in resolved
    assert not any(k.startswith("dp|nse_cm|Nifty") for k in resolved)

    # Decode binary snapshot pkt_type=83 for dp|nse_cm|2885 (prices in paise, precision=2)
    snap_pkt = _build_fyers_dp_snapshot_packet(
        topic_id=7,
        topic_name="dp|nse_cm|2885",
        values={
            "bid_price1": 128000,
            "bid_size1": 150,
            "bid_order1": 4,
            "bid_price2": 127990,
            "bid_size2": 320,
            "bid_order2": 8,
            "bid_price3": 127980,
            "bid_size3": 500,
            "bid_order3": 11,
            "bid_price4": 127970,
            "bid_size4": 210,
            "bid_order4": 5,
            "bid_price5": 127960,
            "bid_size5": 400,
            "bid_order5": 9,
            "ask_price1": 128010,
            "ask_size1": 120,
            "ask_order1": 3,
            "ask_price2": 128020,
            "ask_size2": 260,
            "ask_order2": 6,
            "ask_price3": 128030,
            "ask_size3": 410,
            "ask_order3": 7,
            "ask_price4": 128040,
            "ask_size4": 180,
            "ask_order4": 4,
            "ask_price5": 128050,
            "ask_size5": 600,
            "ask_order5": 12,
        },
    )
    await feed._handle_datafeed_response(snap_pkt)
    assert len(depth_events) == 1
    first = depth_events[0]
    assert first["symbol"] == "NSE:RELIANCE-EQ"
    assert len(first["bids"]) == 5
    assert len(first["asks"]) == 5
    assert first["bestBid"] == pytest.approx(1280.00)
    assert first["bestAsk"] == pytest.approx(1280.10)
    assert first["bids"][4]["price"] == pytest.approx(1279.60)
    assert first["asks"][4]["orders"] == 12

    # Update pkt_type=85 mutating bid_size1 and ask_price1
    upd_pkt = _build_fyers_dp_update_packet(
        topic_id=7,
        values={"bid_size1": 275, "ask_price1": 128015},
    )
    await feed._handle_datafeed_response(upd_pkt)
    assert len(depth_events) == 2
    assert depth_events[1]["bids"][0]["quantity"] == pytest.approx(275.0)
    assert depth_events[1]["bestAsk"] == pytest.approx(1280.15)


@pytest.mark.asyncio
async def test_fyers_service_unlocks_5level_dom_tape_footprint_and_heatmap(tmp_path: Path) -> None:
    """End-to-end verification of FYERS Equity DOM/Tape/Footprint/Heatmap vs Index/Exness restrictions."""
    settings = BackendSettings(
        db_path=tmp_path / "fyers_orderflow.sqlite",
        session_token="test-token-fyers",
    )
    app = create_app(settings)
    async with app.router.lifespan_context(app):
        db: DatabaseManager = app.state.db
        svc: MarketDataService = app.state.market_service

        assert await db.get_instrument_by_id_or_symbol("FYERS:STOCK:RELIANCE") is not None
        assert await db.get_instrument_by_id_or_symbol("FYERS:INDEX:NIFTY50") is not None

        # Register active subscription state without touching live external FYERS socket
        svc._fyers_subscriptions["NSE:RELIANCE-EQ"] = {
            "instrumentId": "FYERS:STOCK:RELIANCE",
            "symbol": "RELIANCE",
            "productType": "STOCK",
            "providerSymbol": "NSE:RELIANCE-EQ",
            "tickSize": 0.05,
        }
        svc._active_view_timeframes["FYERS:STOCK:RELIANCE"] = {"1m"}

        # 1. Ingest 5-level HSM depth snapshot using live epoch ms
        ts_base = (int(time.time() * 1000) // 60_000) * 60_000 + 5_000
        await svc._on_fyers_depth(
            {
                "provider": "FYERS",
                "symbol": "NSE:RELIANCE-EQ",
                "bids": [
                    {"price": 1280.00 - i * 0.05, "quantity": 100.0 * (i + 1), "orders": i + 1}
                    for i in range(5)
                ],
                "asks": [
                    {"price": 1280.10 + i * 0.05, "quantity": 120.0 * (i + 1), "orders": i + 2}
                    for i in range(5)
                ],
                "timestamp_ms": ts_base,
            }
        )

        # 2. Seed initial cumulative daily volume (should not fabricate prior trades!)
        await svc._on_fyers_tick(
            {
                "provider": "FYERS",
                "symbol": "NSE:RELIANCE-EQ",
                "price": 1280.00,
                "bid": 1280.00,
                "ask": 1280.10,
                "has_valid_bbo": True,
                "vol_traded_today": 1_000_000.0,
                "timestamp_ms": ts_base,
                "is_buyer_maker": None,
                "side": "UNCLASSIFIED",
            }
        )
        assert svc.timesales_store.get_trades("FYERS:STOCK:RELIANCE", limit=20) == []

        # 3. Subsequent BUY at Ask (+250 shares) and SELL at Bid (+150 shares)
        await svc._on_fyers_tick(
            {
                "provider": "FYERS",
                "symbol": "NSE:RELIANCE-EQ",
                "price": 1280.10,
                "bid": 1280.00,
                "ask": 1280.10,
                "has_valid_bbo": True,
                "vol_traded_today": 1_000_250.0,
                "timestamp_ms": ts_base + 500,
                "is_buyer_maker": False,
                "side": "BUY",
            }
        )
        await svc._on_fyers_tick(
            {
                "provider": "FYERS",
                "symbol": "NSE:RELIANCE-EQ",
                "price": 1280.00,
                "bid": 1280.00,
                "ask": 1280.10,
                "has_valid_bbo": True,
                "vol_traded_today": 1_000_400.0,
                "timestamp_ms": ts_base + 1_000,
                "is_buyer_maker": True,
                "side": "SELL",
            }
        )

        transport = httpx.ASGITransport(app=app)
        headers = {"Authorization": f"Bearer {settings.session_token}"}
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            # OrderBook: 5-level DOM SYNCHRONIZED
            res_ob = await client.get(
                "/api/v1/orderbook",
                params={"instrumentId": "FYERS:STOCK:RELIANCE", "depth": 50},
                headers=headers,
            )
            assert res_ob.status_code == 200
            ob = res_ob.json()
            assert ob["status"] == "SYNCHRONIZED"
            assert ob["provider"] == "FYERS"
            assert ob["supportedMaxDepth"] == 5
            assert len(ob["bids"]) == 5
            assert len(ob["asks"]) == 5
            assert ob["bestBid"] == pytest.approx(1280.00)
            assert ob["bestAsk"] == pytest.approx(1280.10)

            # Time & Sales: 2 Quote-Rule classified trades
            res_ts = await client.get(
                "/api/v1/timesales",
                params={"instrumentId": "FYERS:STOCK:RELIANCE", "limit": 50, "seedRecent": "false"},
                headers=headers,
            )
            assert res_ts.status_code == 200
            ts_data = res_ts.json()
            assert ts_data["available"] is True
            assert ts_data["count"] == 2
            sides = [t["aggressorSide"] for t in ts_data["trades"]]
            assert sides == ["SELL", "BUY"]
            qtys = [t["quantity"] for t in ts_data["trades"]]
            assert qtys == pytest.approx([150.0, 250.0])

            # Footprint: Genuine captured clusters with QUOTE_RULE_L1_BBO
            res_fp = await client.get(
                "/api/v1/footprint",
                params={"instrumentId": "FYERS:STOCK:RELIANCE", "timeframe": "1m", "limit": 10},
                headers=headers,
            )
            assert res_fp.status_code == 200
            fp = res_fp.json()
            assert fp["hasData"] is True
            assert fp["aggressorMethod"] == "QUOTE_RULE_L1_BBO"
            candle = fp["candles"][0]
            assert candle["totalAskVolume"] == pytest.approx(250.0)
            assert candle["totalBidVolume"] == pytest.approx(150.0)
            assert candle["candleDelta"] == pytest.approx(100.0)

            # Heatmap: Captured live 5-level DOM snapshot
            res_hm = await client.get(
                "/api/v1/heatmap",
                params={"instrumentId": "FYERS:STOCK:RELIANCE", "limit": 50},
                headers=headers,
            )
            assert res_hm.status_code == 200
            hm = res_hm.json()
            assert hm["available"] is True
            assert len(hm["columns"]) >= 1

            # FYERS cash INDEX stays strictly UNAVAILABLE (no depth/tape fabrication)
            res_idx_ob = await client.get(
                "/api/v1/orderbook",
                params={"instrumentId": "FYERS:INDEX:NIFTY50"},
                headers=headers,
            )
            assert res_idx_ob.status_code == 200
            assert res_idx_ob.json()["status"] == "UNAVAILABLE"

            res_idx_hm = await client.get(
                "/api/v1/heatmap",
                params={"instrumentId": "FYERS:INDEX:NIFTY50"},
                headers=headers,
            )
            assert res_idx_hm.status_code == 200
            assert res_idx_hm.json()["available"] is False
