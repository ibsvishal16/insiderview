"""Tests for live NSE India Top 10 Gainers & Losers fetcher."""

from __future__ import annotations

import httpx
import pytest

from app.market_data.fyers.nse_movers import (
    fetch_nse_top_movers,
    reset_nse_movers_cache,
)


@pytest.mark.asyncio
async def test_fetch_nse_top_movers_parses_and_sorts_gainers_and_losers():
    reset_nse_movers_cache()

    gainers_payload = {
        "NIFTY": {
            "data": [
                {"symbol": "INFY", "ltp": 1820.0, "prev_price": 1800.0, "perChange": 1.11, "trade_quantity": "10 L", "turnover": "182 Cr"},
                {"symbol": "BEL", "ltp": 411.45, "prev_price": 404.5, "perChange": 1.72, "trade_quantity": "155 L", "turnover": "638 Cr"},
                {"symbol": "RELIANCE", "ltp": 1310.0, "prev_price": 1270.0, "perChange": 3.15, "trade_quantity": "200 L", "turnover": "2620 Cr"},
            ]
        },
        "FOSec": {"data": []},
    }
    losers_payload = {
        "NIFTY": {
            "data": [
                {"symbol": "TCS", "ltp": 3890.0, "prev_price": 3950.0, "perChange": -1.52, "trade_quantity": "18 L", "turnover": "700 Cr"},
                {"symbol": "SUNPHARMA", "ltp": 1760.0, "prev_price": 1810.0, "perChange": -2.76, "trade_quantity": "25 L", "turnover": "440 Cr"},
            ]
        },
        "FOSec": {"data": []},
    }

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if "index=gainers" in url:
            return httpx.Response(200, json=gainers_payload)
        if "index=loosers" in url:
            return httpx.Response(200, json=losers_payload)
        return httpx.Response(200, text="ok")

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        res = await fetch_nse_top_movers(universe="NIFTY", limit=10, client=client)

    assert res["status"] == "LIVE"
    assert res["universe"] == "NIFTY"
    assert [r["symbol"] for r in res["gainers"]] == ["RELIANCE", "BEL", "INFY"]
    assert res["gainers"][0]["changeAbs"] == pytest.approx(40.0)
    assert [r["symbol"] for r in res["losers"]] == ["SUNPHARMA", "TCS"]
    assert res["losers"][0]["perChange"] == pytest.approx(-2.76)
