import pytest
from app.market_data.fyers.sector_rotation import (
    analyze_all_indices_payload,
    fetch_nse_sector_rotation,
    reset_sector_rotation_cache,
)


def _sample_nse_indices():
    return [
        {
            "index": "NIFTY 50",
            "last": 25607.2,
            "percentChange": -1.07,
            "oneWeekAgoVal": 25800.6,
            "perChange30d": 12.56,
            "perChange365d": -2.32,
            "advances": 10,
            "declines": 40,
            "unchanged": 0,
            "yearHigh": 26500,
            "pe": 21.4,
            "pb": 3.5,
        },
        {
            "index": "NIFTY METAL",
            "last": 11878.0,
            "percentChange": 1.4,
            "oneWeekAgoVal": 12271.1,
            "perChange30d": 0.6,
            "perChange365d": 15.62,
            "advances": 14,
            "declines": 1,
            "unchanged": 0,
            "yearHigh": 12500,
            "pe": 18.2,
            "pb": 2.1,
        },
        {
            "index": "NIFTY IT",
            "last": 32758.1,
            "percentChange": -1.88,
            "oneWeekAgoVal": 31322.65,
            "perChange30d": 1.77,
            "perChange365d": -12.52,
            "advances": 2,
            "declines": 8,
            "unchanged": 0,
            "yearHigh": 40000,
            "pe": 26.5,
            "pb": 6.8,
        },
        {
            "index": "NIFTY BANK",
            "last": 63040.9,
            "percentChange": -0.78,
            "oneWeekAgoVal": 61500.0,
            "perChange30d": 16.8,
            "perChange365d": 5.53,
            "advances": 6,
            "declines": 8,
            "unchanged": 0,
            "yearHigh": 64000,
            "pe": 16.0,
            "pb": 2.4,
        },
    ]


def test_analyze_all_indices_classifies_inflow_and_outflow_quadrants() -> None:
    res = analyze_all_indices_payload(_sample_nse_indices(), timeframe="1D")
    assert res is not None
    assert res["benchmark"]["index"] == "NIFTY 50"
    by_name = {s["shortName"]: s for s in res["sectors"]}

    # NIFTY METAL: 1D +1.4% vs NIFTY -1.07% (+2.47% RS) but 1W weak -> IMPROVING_INFLOW
    assert by_name["METAL"]["rs1d"] == pytest.approx(2.47)
    assert by_name["METAL"]["quadrant"] == "IMPROVING_INFLOW"
    assert by_name["METAL"]["flowDirection"] == "INFLOW"
    assert by_name["METAL"]["breadthPct"] == pytest.approx(93.3, abs=0.1)

    # NIFTY BANK: 1D -0.78% vs -1.07% (+0.29% RS) and 1W strong -> INFLOW_LEADING
    assert by_name["BANK"]["quadrant"] == "INFLOW_LEADING"
    assert by_name["BANK"]["flowDirection"] == "INFLOW"

    # NIFTY IT: 1D -1.88% vs -1.07% (-0.81% RS) and 1W strong -> WEAKENING_OUTFLOW
    assert by_name["IT"]["quadrant"] == "WEAKENING_OUTFLOW"
    assert by_name["IT"]["flowDirection"] == "OUTFLOW"
    assert res["summary"]["topInflowSector"] in ("METAL", "BANK")
    assert res["summary"]["topOutflowSector"] == "IT"


@pytest.mark.asyncio
async def test_fetch_nse_sector_rotation_caches_and_falls_back_to_sqlite(monkeypatch: pytest.MonkeyPatch) -> None:
    reset_sector_rotation_cache()
    saved_store: dict[str, dict] = {}

    class FakeDb:
        async def get_setting(self, key: str):
            val = saved_store.get(key)
            return {"key": key, "value": val} if val is not None else None

        async def upsert_setting(self, key: str, value: dict, category: str = "scanner"):
            saved_store[key] = value
            return {"key": key, "value": value, "category": category}

    async def fake_live():
        return _sample_nse_indices()

    monkeypatch.setattr("app.market_data.fyers.sector_rotation._fetch_live_all_indices", fake_live)
    db = FakeDb()
    res = await fetch_nse_sector_rotation(timeframe="1D", refresh=True, db=db)
    assert len(res["sectors"]) == 3
    assert "scanner:nse_sector_rotation_latest" in saved_store

    # Simulate live outage + expired memory cache -> falls back cleanly to SQLite snapshot
    reset_sector_rotation_cache()

    async def fake_down():
        return None

    monkeypatch.setattr("app.market_data.fyers.sector_rotation._fetch_live_all_indices", fake_down)
    fallback_res = await fetch_nse_sector_rotation(timeframe="1D", refresh=False, db=db)
    assert len(fallback_res["sectors"]) == 3
    assert fallback_res["cached"] is True
    assert "saved" in (fallback_res["statusReason"] or "").lower()
