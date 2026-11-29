import pytest
from app.market_data.fyers.fo_ban_mwpl import (
    build_fo_ban_mwpl_response,
    parse_combine_oi_csv,
    parse_fo_secban_csv,
)


def test_parse_fo_secban_and_combine_oi_computes_mwpl_and_statuses() -> None:
    secban_csv = "Securities in Ban For Trade Date 30-NOV-2026:\n1,APLAPOLLO\n2,MANAPPURAM\n"
    ban_date, banned = parse_fo_secban_csv(secban_csv)
    assert ban_date == "30-NOV-2026"
    assert banned == ["APLAPOLLO", "MANAPPURAM"]

    combine_csv = (
        "Date, ISIN, Scrip Name, NSE Symbol, MWPL, Open Interest, Future Equivalent Open Interest, Limit for Next Day\n"
        "27-NOV-2026,INE702C01027,APL APOLLO TUBES LTD,APLAPOLLO,22910401,55219150,22389742.80,No Fresh Positions\n"
        "27-NOV-2026,INE522D01027,MANAPPURAM FINANCE LTD,MANAPPURAM,82205057,86883000,69036281.42,No Fresh Positions\n"
        "27-NOV-2026,INE999A01011,BANDHAN BANK LTD,BANDHANBNK,100000000,110000000,88500000.0,11500000\n"
        "27-NOV-2026,INE117A01022,ABB INDIA LIMITED,ABB,7946564,2697875,1634888.80,5914347\n"
    )
    mwpl_date, mwpl_rows = parse_combine_oi_csv(combine_csv) or (None, {})
    assert mwpl_date == "27-NOV-2026"
    assert mwpl_rows["APLAPOLLO"]["mwplPct"] == pytest.approx(97.73, abs=0.01)
    assert mwpl_rows["MANAPPURAM"]["mwplPct"] == pytest.approx(83.98, abs=0.01)

    res = build_fo_ban_mwpl_response(
        ban_trade_date=ban_date,
        banned_symbols=banned,
        mwpl_date=mwpl_date,
        mwpl_rows=mwpl_rows,
        live_spurts={
            "ABB": {"liveOiPct": 24.5, "liveOiChgLots": 1200, "liveUnderlying": 7200.0}
        },
        view_filter="ALL_WATCHLIST",
        sort_by="MWPL_PCT",
    )

    assert res["summary"]["bannedCount"] == 2
    assert res["summary"]["nearBanExitCount"] == 1  # MANAPPURAM at 83.98% <= 85%
    assert res["summary"]["possibleEntrantCount"] == 1  # BANDHANBNK at 88.5%
    assert res["summary"]["topSpurtSymbol"] == "ABB"

    by_sym = {it["symbol"]: it for it in res["items"]}
    assert by_sym["APLAPOLLO"]["banStatus"] == "BANNED"
    assert by_sym["MANAPPURAM"]["nearBanExit"] is True
    assert by_sym["BANDHANBNK"]["banStatus"] == "BAN_WATCH"
    assert by_sym["ABB"]["liveOiSpurtPct"] == pytest.approx(24.5)
