import pytest

from app.market_data.orderflow_scanner import (
    analyze_candle_sequence_orderflow,
    scan_orderflow_signals,
)


def test_analyze_candle_sequence_detects_stacked_imbalance_absorption_cvd_and_wall() -> None:
    bars = [
        {"open": 100.0, "high": 102.0, "low": 99.0, "close": 101.0, "volume": 100.0, "takerBuyVol": 75.0},
        {"open": 101.0, "high": 105.0, "low": 100.0, "close": 104.0, "volume": 110.0, "takerBuyVol": 85.0},
        {"open": 104.0, "high": 106.0, "low": 102.0, "close": 102.5, "volume": 120.0, "takerBuyVol": 25.0},
        {"open": 102.5, "high": 104.0, "low": 101.0, "close": 101.5, "volume": 115.0, "takerBuyVol": 20.0},
        {"open": 101.5, "high": 103.0, "low": 100.5, "close": 101.0, "volume": 105.0, "takerBuyVol": 22.0},
        {"open": 101.0, "high": 102.5, "low": 100.0, "close": 102.0, "volume": 100.0, "takerBuyVol": 70.0},
        {"open": 102.0, "high": 104.0, "low": 101.5, "close": 103.5, "volume": 110.0, "takerBuyVol": 75.0},
        # Next 3 bars: stacked buy imbalances + higher high on final bar with lower CVD peak or pace burst
        {"open": 103.5, "high": 105.5, "low": 103.0, "close": 105.0, "volume": 130.0, "takerBuyVol": 98.0},
        {"open": 105.0, "high": 106.5, "low": 104.5, "close": 106.0, "volume": 140.0, "takerBuyVol": 105.0},
        {"open": 106.0, "high": 108.0, "low": 105.5, "close": 106.2, "volume": 320.0, "takerBuyVol": 240.0},
    ]
    res = analyze_candle_sequence_orderflow(
        symbol="BTCUSDT",
        instrument_id="BINANCE:SPOT:BTCUSDT",
        market="CRYPTO",
        bars=bars,
        bid_ask_wall={"side": "BID", "price": 104.5, "qty": 450.0},
        provenance="BINANCE_TAKER_LIVE",
    )
    codes = {s["code"] for s in res["signals"]}
    assert "STACKED_BUY_IMBALANCE" in codes
    assert "PACE_BURST" in codes
    assert "LIQUIDITY_WALL" in codes
    assert res["paceRatio"] >= 2.0
    assert res["wallSide"] == "BID"


@pytest.mark.asyncio
async def test_scan_orderflow_signals_reads_live_footprint_engine() -> None:
    class FakeFootprintEngine:
        def get_candles(self, *, instrument_id: str, timeframe: str):
            if instrument_id == "FYERS:INDEX:NIFTY50":
                return [
                    {
                        "open": 25000.0 + i * 5,
                        "high": 25012.0 + i * 5,
                        "low": 24995.0 + i * 5,
                        "close": 25010.0 + i * 5,
                        "totalVolume": 1000.0 + (2000.0 if i == 9 else 0.0),
                        "totalAskVolume": 750.0 + (1700.0 if i == 9 else 0.0),
                    }
                    for i in range(10)
                ]
            return []

    class FakeService:
        footprint_engine = FakeFootprintEngine()

    out = await scan_orderflow_signals(
        market="NSE",
        signal_filter="ALL",
        refresh=True,
        market_service=FakeService(),
        db=None,
    )
    assert out["market"] == "NSE"
    assert out["status"] == "OK"
    assert len(out["items"]) == 1
    assert out["items"][0]["symbol"] == "NIFTY"
    assert out["items"][0]["provenance"] == "FYERS_SESSION_FOOTPRINT"
