import pytest
from app.market_data.fyers.fii_dii import (
    fetch_nse_fii_dii_flow,
    parse_fiidii_cash_payload,
    parse_participant_oi_csv,
    reset_nse_fii_dii_cache,
)


def test_parse_fiidii_cash_payload_normalizes_fii_and_dii() -> None:
    sample = [
        {
            "buyValue": "17263.65",
            "category": "DII",
            "date": "27-Nov-2026",
            "netValue": "-556.42",
            "sellValue": "17820.07",
        },
        {
            "buyValue": "14259.45",
            "category": "FII/FPI",
            "date": "27-Nov-2026",
            "netValue": "1634.33",
            "sellValue": "12625.12",
        },
    ]
    parsed = parse_fiidii_cash_payload(sample)
    assert parsed is not None
    assert parsed["date"] == "2026-11-27"
    assert parsed["label"] == "27 Nov"
    assert parsed["fiiNetCr"] == pytest.approx(1634.33)
    assert parsed["diiNetCr"] == pytest.approx(-556.42)
    assert parsed["combinedNetCr"] == pytest.approx(1077.91)


def test_parse_participant_oi_csv_handles_trailing_whitespace_and_computes_nets() -> None:
    csv_text = (
        '"Participant wise Open Interest in Equity Derivatives as on Nov 27, 2026",,,,,,,,,,,,,,\n'
        "Client Type,Future Index Long,Future Index Short,Future Stock Long,Future Stock Short       ,"
        "Option Index Call Long,Option Index Put Long,Option Index Call Short,Option Index Put Short,"
        "Option Stock Call Long,Option Stock Put Long,Option Stock Call Short,Option Stock Put Short,"
        "Total Long Contracts      ,Total Short Contracts\n"
        "Client,160847,71429,3062983,223012,4218622,2683398,4005583,3308391,1502459,578884,839239,745575,12207193,9193229\n"
        "DII,54691,43696,306446,4280765,8720,48252,2133,2423,4450,40429,263427,14329,462988,4606773\n"
        "FII,36644,129516,3397359,2555574,738171,840936,902148,526515,161820,188240,208898,145808,5363170,4468459\n"
        "Pro,25501,33042,657871,365308,1324996,1171628,1380645,906885,726158,761357,1083323,663198,4667511,4432401\n"
        "TOTAL,277683,277683,7424659,7424659,6290510,4744213,6290510,4744213,2394887,1568910,2394887,1568910,22700862,22700862\n"
    )
    parsed = parse_participant_oi_csv(csv_text)
    assert parsed is not None
    fii = parsed["FII"]
    assert fii["futIdxLong"] == 36644
    assert fii["futIdxShort"] == 129516
    assert fii["futIdxNet"] == -92872
    assert fii["futIdxLongPct"] == pytest.approx(22.05, abs=0.01)
    assert fii["futStkNet"] == 3397359 - 2555574
    assert fii["optIdxCallNet"] == 738171 - 902148
    assert fii["optIdxPutNet"] == 840936 - 526515
    assert parsed["DII"]["futIdxNet"] == 54691 - 43696


@pytest.mark.asyncio
async def test_fetch_nse_fii_dii_flow_merges_and_persists_sqlite_history(monkeypatch: pytest.MonkeyPatch) -> None:
    reset_nse_fii_dii_cache()

    saved_store: dict[str, dict] = {
        "scanner:nse_fii_dii_history": {
            "records": {
                "2026-11-26": {
                    "date": "2026-11-26",
                    "label": "26 Nov",
                    "cash": {
                        "date": "2026-11-26",
                        "label": "26 Nov",
                        "fiiBuyCr": 12000.0,
                        "fiiSellCr": 12500.0,
                        "fiiNetCr": -500.0,
                        "diiBuyCr": 11000.0,
                        "diiSellCr": 10000.0,
                        "diiNetCr": 1000.0,
                        "combinedNetCr": 500.0,
                    },
                    "participants": {
                        "FII": {
                            "participant": "FII",
                            "futIdxLong": 35000,
                            "futIdxShort": 130000,
                            "futIdxNet": -95000,
                            "futIdxLongPct": 21.21,
                            "futStkNet": 800000,
                            "optIdxCallNet": -120000,
                            "optIdxPutNet": 250000,
                        },
                        "DII": {"participant": "DII", "futIdxNet": 9000, "futIdxLongPct": 54.0},
                        "Client": {"participant": "Client", "futIdxNet": 88000, "futIdxLongPct": 68.0},
                        "Pro": {"participant": "Pro", "futIdxNet": -2000, "futIdxLongPct": 48.0},
                    },
                }
            }
        }
    }

    class FakeDb:
        async def get_setting(self, key: str):
            val = saved_store.get(key)
            return {"key": key, "value": val} if val is not None else None

        async def upsert_setting(self, key: str, value: dict, category: str = "scanner"):
            saved_store[key] = value
            return {"key": key, "value": value, "category": category}

    async def fake_cash(_client):
        return {
            "date": "2026-11-27",
            "label": "27 Nov",
            "fiiBuyCr": 14259.45,
            "fiiSellCr": 12625.12,
            "fiiNetCr": 1634.33,
            "diiBuyCr": 17263.65,
            "diiSellCr": 17820.07,
            "diiNetCr": -556.42,
            "combinedNetCr": 1077.91,
        }

    async def fake_part_day(_client, d, _sem):
        if d.isoformat() == "2026-11-27":
            return "2026-11-27", {
                "FII": {
                    "participant": "FII",
                    "futIdxLong": 36644,
                    "futIdxShort": 129516,
                    "futIdxNet": -92872,
                    "futIdxLongPct": 22.05,
                    "futStkLong": 100,
                    "futStkShort": 50,
                    "futStkNet": 50,
                    "optIdxCallLong": 10,
                    "optIdxCallShort": 20,
                    "optIdxCallNet": -10,
                    "optIdxPutLong": 30,
                    "optIdxPutShort": 10,
                    "optIdxPutNet": 20,
                    "totalLong": 100,
                    "totalShort": 90,
                    "totalNet": 10,
                },
                "DII": {
                    "participant": "DII",
                    "futIdxLong": 54691,
                    "futIdxShort": 43696,
                    "futIdxNet": 10995,
                    "futIdxLongPct": 55.59,
                    "futStkLong": 0,
                    "futStkShort": 0,
                    "futStkNet": 0,
                    "optIdxCallLong": 0,
                    "optIdxCallShort": 0,
                    "optIdxCallNet": 0,
                    "optIdxPutLong": 0,
                    "optIdxPutShort": 0,
                    "optIdxPutNet": 0,
                    "totalLong": 0,
                    "totalShort": 0,
                    "totalNet": 0,
                },
            }
        return d.isoformat(), None

    monkeypatch.setattr("app.market_data.fyers.fii_dii._fetch_cash_fiidii", fake_cash)
    monkeypatch.setattr("app.market_data.fyers.fii_dii._fetch_participant_oi_day", fake_part_day)

    res = await fetch_nse_fii_dii_flow(days=15, refresh=True, db=FakeDb())
    assert res["latestCashDate"] == "2026-11-27"
    assert res["summary"]["cashSessionCount"] == 2
    assert res["summary"]["fiiIdxFutBias"] == "BEARISH"
    assert res["summary"]["fiiIdxFutNet"] == -92872
    assert len(res["history"]) == 2
    assert "2026-11-27" in saved_store["scanner:nse_fii_dii_history"]["records"]
