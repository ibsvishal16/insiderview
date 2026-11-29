import pytest
from app.market_data.fyers.delivery_scanner import (
    build_delivery_scanner_response,
    parse_sec_bhavdata_full_csv,
)
from app.market_data.fyers.fo_buildup import (
    build_fo_buildup_response,
    parse_udiff_fo_bhavcopy_csv,
)


def test_parse_udiff_fo_bhavcopy_and_classify_buildup_buckets() -> None:
    csv_text = (
        "TradDt,BizDt,Sgmt,Src,FinInstrmTp,FinInstrmId,ISIN,TckrSymb,SctySrs,XpryDt,FininstrmActlXpryDt,"
        "StrkPric,OptnTp,FinInstrmNm,OpnPric,HghPric,LwPric,ClsPric,LastPric,PrvsClsgPric,UndrlygPric,"
        "SttlmPric,OpnIntrst,ChngInOpnIntrst,TtlTradgVol,TtlTrfVal,TtlNbOfTxsExctd,SsnId,NewBrdLotQty\n"
        # RELIANCE: Price UP (1295 -> 1320), OI UP (+50,000) -> LONG_BUILDUP
        "2026-11-27,2026-11-27,FO,NSE,STF,1,,RELIANCE,,2026-12-29,2026-12-29,,,RELIANCE26DECFUT,1295,1325,1290,1320,1320,1295,1318,1320,550000,50000,12000,1584000000.00,1000,F1,500\n"
        # RELIANCE Options: PE 300k / CE 250k -> PCR 1.2
        "2026-11-27,2026-11-27,FO,NSE,STO,2,,RELIANCE,,2026-12-29,2026-12-29,1300,CE,RELIANCE26DEC1300CE,10,12,9,11,11,10,1318,11,250000,1000,100,100000,10,F1,500\n"
        "2026-11-27,2026-11-27,FO,NSE,STO,3,,RELIANCE,,2026-12-29,2026-12-29,1300,PE,RELIANCE26DEC1300PE,10,12,9,11,11,10,1318,11,300000,2000,100,100000,10,F1,500\n"
        # TCS: Price UP (3900 -> 3980), OI DOWN (-40,000) -> SHORT_COVERING
        "2026-11-27,2026-11-27,FO,NSE,STF,4,,TCS,,2026-12-29,2026-12-29,,,TCS26DECFUT,3900,3990,3895,3980,3980,3900,3975,3980,260000,-40000,8000,950000000.00,500,F1,175\n"
        # INFY: Price DOWN (1850 -> 1810), OI UP (+30,000) -> SHORT_BUILDUP
        "2026-11-27,2026-11-27,FO,NSE,STF,5,,INFY,,2026-12-29,2026-12-29,,,INFY26DECFUT,1850,1855,1805,1810,1810,1850,1808,1810,430000,30000,7000,800000000.00,400,F1,400\n"
    )
    parsed = parse_udiff_fo_bhavcopy_csv(csv_text)
    assert parsed is not None
    assert parsed["RELIANCE"]["pcrOi"] == pytest.approx(1.2)
    assert parsed["RELIANCE"]["oiChg1dPct"] == pytest.approx(10.0)

    res = build_fo_buildup_response({"2026-11-27": parsed}, horizon="1D")
    assert res["summary"]["longBuildupCount"] == 1
    assert res["summary"]["shortCoveringCount"] == 1
    assert res["summary"]["shortBuildupCount"] == 1
    by_sym = {it["symbol"]: it for it in res["items"]}
    assert by_sym["RELIANCE"]["buildupType"] == "LONG_BUILDUP"
    assert by_sym["TCS"]["buildupType"] == "SHORT_COVERING"
    assert by_sym["INFY"]["buildupType"] == "SHORT_BUILDUP"


def test_parse_sec_bhavdata_and_rank_high_delivery_accumulation() -> None:
    day1_csv = (
        "SYMBOL, SERIES, DATE1, PREV_CLOSE, OPEN_PRICE, HIGH_PRICE, LOW_PRICE, LAST_PRICE, CLOSE_PRICE, AVG_PRICE, TTL_TRD_QNTY, TURNOVER_LACS, NO_OF_TRADES, DELIV_QTY, DELIV_PER\n"
        "RELIANCE, EQ, 26-Nov-2026, 1280.0, 1282.0, 1295.0, 1280.0, 1290.0, 1290.0, 1288.0, 5000000, 64400.0, 100000, 2250000, 45.00\n"
        "TCS, EQ, 26-Nov-2026, 3920.0, 3920.0, 3950.0, 3900.0, 3940.0, 3940.0, 3930.0, 1000000, 39300.0, 40000, 420000, 42.00\n"
    )
    day2_csv = (
        "SYMBOL, SERIES, DATE1, PREV_CLOSE, OPEN_PRICE, HIGH_PRICE, LOW_PRICE, LAST_PRICE, CLOSE_PRICE, AVG_PRICE, TTL_TRD_QNTY, TURNOVER_LACS, NO_OF_TRADES, DELIV_QTY, DELIV_PER\n"
        # RELIANCE: 2.0x volume spike + 68% delivery + positive price -> STRONG_ACCUMULATION
        "RELIANCE, EQ, 27-Nov-2026, 1290.0, 1292.0, 1325.0, 1290.0, 1318.0, 1318.0, 1310.0, 10000000, 131000.0, 200000, 6800000, 68.00\n"
        # TCS: 0.9x volume + 64% delivery -> HIGH_DELIVERY
        "TCS, EQ, 27-Nov-2026, 3940.0, 3940.0, 3960.0, 3920.0, 3935.0, 3935.0, 3940.0, 900000, 35460.0, 35000, 576000, 64.00\n"
    )
    d1 = parse_sec_bhavdata_full_csv(day1_csv)
    d2 = parse_sec_bhavdata_full_csv(day2_csv)
    assert d1 is not None and d2 is not None

    res = build_delivery_scanner_response(
        {"2026-11-26": d1, "2026-11-27": d2},
        universe="FO",
        min_deliv_pct=55.0,
        min_vol_ratio=0.5,
    )
    assert res["summary"]["matchedCount"] == 2
    assert res["summary"]["strongAccumulationCount"] == 1
    by_sym = {it["symbol"]: it for it in res["items"]}
    assert by_sym["RELIANCE"]["signal"] == "STRONG_ACCUMULATION"
    assert by_sym["RELIANCE"]["volRatio"] == pytest.approx(2.0)
    assert by_sym["RELIANCE"]["delivDeltaPct"] == pytest.approx(23.0)
    assert by_sym["TCS"]["signal"] == "HIGH_DELIVERY"
