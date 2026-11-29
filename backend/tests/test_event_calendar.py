from datetime import date
from app.market_data.fyers.event_calendar import (
    build_event_calendar_response,
    normalize_nse_events,
)


def test_normalize_and_filter_nse_corporate_events() -> None:
    ref = date(2026, 11, 29)
    board_events = [
        {
            "symbol": "TCS",
            "company": "Tata Consultancy Services Limited",
            "purpose": "Financial Results",
            "bm_desc": "To consider and approve Q3 Financial Results",
            "date": "02-Dec-2026",
        },
        {
            "symbol": "LEEL",
            "company": "LEEL Electricals Limited",
            "purpose": "Other business matters",
            "bm_desc": "General board meeting",
            "date": "30-Nov-2026",
        },
    ]
    corp_actions = [
        {
            "symbol": "TECHM",
            "comp": "Tech Mahindra Limited",
            "exDate": "30-Nov-2026",
            "recDate": "30-Nov-2026",
            "subject": "Bonus 1:1",
        },
        {
            "symbol": "INFY",
            "comp": "Infosys Limited",
            "exDate": "10-Dec-2026",
            "recDate": "10-Dec-2026",
            "subject": "Interim Dividend - Rs 21 Per Share",
        },
    ]
    events = normalize_nse_events(
        board_events=board_events,
        corp_actions=corp_actions,
        ref_today=ref,
    )
    assert len(events) == 4
    # Sorted by daysRemaining -> 30-Nov events come first (1 day away = CRITICAL)
    assert events[0]["daysRemaining"] == 1
    assert events[0]["urgency"] == "CRITICAL"

    res_all = build_event_calendar_response(events, window_days=30, universe="ALL", category_filter="ALL")
    assert res_all["summary"]["criticalCount"] == 2
    assert res_all["summary"]["resultsCount"] == 1
    assert res_all["summary"]["corpActionCount"] == 2

    res_fo = build_event_calendar_response(events, window_days=30, universe="FO", category_filter="BONUS_SPLIT")
    assert res_fo["summary"]["totalCount"] == 1
    assert res_fo["items"][0]["symbol"] == "TECHM"
    assert res_fo["items"][0]["isFo"] is True
