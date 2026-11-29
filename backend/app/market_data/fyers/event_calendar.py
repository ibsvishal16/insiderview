"""Live NSE Corporate Event Calendar & Event Risk Guard (Results, Dividends, Bonus/Splits).

Combines 2 official NSE India public endpoints:
1. Event Calendar (Board Meetings / Financial Results / Fund Raising):
   https://www.nseindia.com/api/event-calendar
2. Corporate Actions (Ex-Dividend / Bonus / Split / Rights):
   https://www.nseindia.com/api/corporates-corporateActions

Cross-references NSE F&O master so positional F&O traders immediately see upcoming
event risk (`<= 1d CRITICAL`, `2-7d THIS WEEK`) alongside SQLite fallback caching.
"""

from __future__ import annotations

import asyncio
import time
from datetime import date, datetime, timedelta
from typing import Any

import httpx

from app.diagnostics import log_event
from app.market_data.fyers.nse_fo_master_data import load_bundled_nse_fo_futures
from app.market_data.options.adapters.nse import _NSE_HEADERS

NSE_EVENT_CALENDAR_URL = "https://www.nseindia.com/api/event-calendar"
NSE_CORP_ACTIONS_URL = "https://www.nseindia.com/api/corporates-corporateActions"
NSE_EVENT_WARMUP_URL = (
    "https://www.nseindia.com/companies-listing/corporate-filings-event-calendar"
)
SQLITE_EVENTS_KEY = "scanner:nse_events_latest"

_CACHE_TTL_SEC = 300.0
_EVENTS_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_FO_SYMBOL_SET: set[str] | None = None


def reset_event_calendar_cache() -> None:
    """Clear in-memory event calendar cache (primarily for unit tests)."""
    _EVENTS_CACHE.clear()


def _get_fo_symbol_set() -> set[str]:
    global _FO_SYMBOL_SET
    if _FO_SYMBOL_SET is None:
        try:
            _FO_SYMBOL_SET = {str(it[2]).strip().upper() for it in load_bundled_nse_fo_futures()}
        except Exception:
            _FO_SYMBOL_SET = set()
    return _FO_SYMBOL_SET


def parse_nse_event_date(raw: str) -> date | None:
    text = str(raw or "").strip()
    if not text or text == "-":
        return None
    for fmt in ("%d-%b-%Y", "%d-%B-%Y", "%Y-%m-%d", "%d-%m-%Y", "%d/%m/%Y"):
        try:
            return datetime.strptime(text, fmt).date()
        except ValueError:
            continue
    return None


def classify_event_category(purpose_or_subject: str, details: str = "") -> str:
    """Classify corporate event/action into RESULTS, BONUS_SPLIT, DIVIDEND, or BOARD_MEETING."""
    text = f"{purpose_or_subject} {details}".upper()
    if any(k in text for k in ("FINANCIAL RESULT", "QUARTERLY RESULT", "UNAUDITED RESULT", "AUDITED RESULT", "RESULTS")):
        return "RESULTS"
    if any(k in text for k in ("BONUS", "SPLIT", "SUB-DIVISION", "RIGHTS", "BUYBACK", "DEMERGER", "AMALGAMATION")):
        return "BONUS_SPLIT"
    if "DIVIDEND" in text:
        return "DIVIDEND"
    return "BOARD_MEETING"


def normalize_nse_events(
    *,
    board_events: Any,
    corp_actions: Any,
    ref_today: date | None = None,
) -> list[dict[str, Any]]:
    """Merge NSE board meeting calendar + corporate actions into sorted unified event rows."""
    today = ref_today or date.today()
    fo_symbols = _get_fo_symbol_set()
    merged: list[dict[str, Any]] = []
    seen_keys: set[tuple[str, str, str, str]] = set()

    if isinstance(board_events, list):
        for row in board_events:
            if not isinstance(row, dict):
                continue
            sym = str(row.get("symbol") or "").strip().upper()
            ev_dt = parse_nse_event_date(str(row.get("date") or ""))
            if not sym or not ev_dt:
                continue
            purpose = str(row.get("purpose") or "Board Meeting").strip()
            desc = str(row.get("bm_desc") or "").strip()
            category = classify_event_category(purpose, desc)
            iso_dt = ev_dt.isoformat()
            dedup = (sym, iso_dt, "BOARD", purpose[:40].upper())
            if dedup in seen_keys:
                continue
            seen_keys.add(dedup)
            days_left = (ev_dt - today).days
            merged.append(
                {
                    "id": f"bm-{sym}-{iso_dt}-{len(merged)}",
                    "symbol": sym,
                    "company": str(row.get("company") or sym).strip(),
                    "isFo": sym in fo_symbols,
                    "eventDate": iso_dt,
                    "dateLabel": ev_dt.strftime("%d %b %Y"),
                    "daysRemaining": days_left,
                    "sourceType": "BOARD_MEETING",
                    "category": category,
                    "title": purpose,
                    "details": desc[:260] if desc else purpose,
                    "urgency": (
                        "CRITICAL" if days_left <= 1 else "THIS_WEEK" if days_left <= 7 else "UPCOMING"
                    ),
                }
            )

    if isinstance(corp_actions, list):
        for row in corp_actions:
            if not isinstance(row, dict):
                continue
            sym = str(row.get("symbol") or "").strip().upper()
            ev_dt = parse_nse_event_date(str(row.get("exDate") or ""))
            if not sym or not ev_dt:
                continue
            subject = str(row.get("subject") or "Corporate Action").strip()
            rec_date = str(row.get("recDate") or "").strip()
            category = classify_event_category(subject)
            iso_dt = ev_dt.isoformat()
            dedup = (sym, iso_dt, "CA", subject[:40].upper())
            if dedup in seen_keys:
                continue
            seen_keys.add(dedup)
            days_left = (ev_dt - today).days
            details = f"Ex-Date: {ev_dt.strftime('%d %b %Y')}"
            if rec_date and rec_date != "-":
                details += f" · Record: {rec_date}"
            merged.append(
                {
                    "id": f"ca-{sym}-{iso_dt}-{len(merged)}",
                    "symbol": sym,
                    "company": str(row.get("comp") or sym).strip(),
                    "isFo": sym in fo_symbols,
                    "eventDate": iso_dt,
                    "dateLabel": ev_dt.strftime("%d %b %Y"),
                    "daysRemaining": days_left,
                    "sourceType": "CORPORATE_ACTION",
                    "category": category,
                    "title": subject,
                    "details": details,
                    "urgency": (
                        "CRITICAL" if days_left <= 1 else "THIS_WEEK" if days_left <= 7 else "UPCOMING"
                    ),
                }
            )

    merged.sort(
        key=lambda x: (
            int(x["daysRemaining"]),
            0 if x["isFo"] else 1,
            0 if x["category"] in ("RESULTS", "BONUS_SPLIT") else 1,
            x["symbol"],
        )
    )
    return merged


def build_event_calendar_response(
    events: list[dict[str, Any]],
    *,
    window_days: int = 30,
    universe: str = "ALL",
    category_filter: str = "ALL",
    status_reason: str | None = None,
) -> dict[str, Any]:
    """Filter normalized corporate events by window/universe/category and compute KPI counts."""
    win = max(1, min(60, int(window_days or 30)))
    univ = "FO" if str(universe).upper() == "FO" else "ALL"
    cat = str(category_filter or "ALL").upper()

    in_window = [
        ev for ev in events if -1 <= int(ev.get("daysRemaining", 0)) <= win
    ]

    univ_items = [ev for ev in in_window if (univ != "FO" or ev.get("isFo"))]

    critical_count = sum(1 for ev in univ_items if int(ev.get("daysRemaining", 99)) <= 1)
    results_count = sum(1 for ev in univ_items if ev.get("category") == "RESULTS")
    corp_action_count = sum(
        1 for ev in univ_items if ev.get("category") in ("DIVIDEND", "BONUS_SPLIT")
    )
    fo_count = sum(1 for ev in univ_items if ev.get("isFo"))

    filtered = (
        univ_items
        if cat == "ALL"
        else [ev for ev in univ_items if ev.get("category") == cat]
    )

    return {
        "windowDays": win,
        "universe": univ,
        "categoryFilter": cat,
        "summary": {
            "totalCount": len(filtered),
            "foCount": fo_count,
            "criticalCount": critical_count,
            "resultsCount": results_count,
            "corpActionCount": corp_action_count,
        },
        "items": filtered[:200],
        "dataProvenance": "EXCHANGE_REAL",
        "statusReason": status_reason,
        "updatedAtMs": int(time.time() * 1000),
    }


async def _fetch_nse_json(
    client: httpx.AsyncClient,
    url: str,
    params: dict[str, str],
) -> Any:
    try:
        resp = await client.get(url, params=params)
        if resp.status_code == 200:
            return resp.json()
        log_event(
            "WARNING",
            "scanner.event_calendar",
            "nse_http_error",
            {"url": url, "status": resp.status_code},
        )
    except Exception as exc:
        log_event(
            "WARNING",
            "scanner.event_calendar",
            "nse_fetch_exception",
            {"url": url, "error": str(exc)},
        )
    return None


async def fetch_nse_event_calendar(
    window_days: int = 30,
    universe: str = "ALL",
    category_filter: str = "ALL",
    refresh: bool = False,
    db: Any = None,
) -> dict[str, Any]:
    """Fetch upcoming NSE corporate results, dividends, bonus/splits & board meetings."""
    win = max(7, min(60, int(window_days or 30)))
    univ = "FO" if str(universe).upper() == "FO" else "ALL"
    cat = str(category_filter or "ALL").upper()
    cache_key = f"{win}:{univ}:{cat}"

    cached = _EVENTS_CACHE.get(cache_key)
    if not refresh and cached and (time.monotonic() - cached[0]) < _CACHE_TTL_SEC:
        return {**cached[1], "cached": True}

    today = date.today()
    to_dt = today + timedelta(days=max(win, 30))
    date_params = {
        "index": "equities",
        "from_date": today.strftime("%d-%m-%Y"),
        "to_date": to_dt.strftime("%d-%m-%Y"),
    }

    normalized_events: list[dict[str, Any]] = []
    status_reason: str | None = None
    headers = {
        **_NSE_HEADERS,
        "Referer": NSE_EVENT_WARMUP_URL,
    }

    try:
        async with httpx.AsyncClient(headers=headers, timeout=15.0, follow_redirects=True) as client:
            await client.get(NSE_EVENT_WARMUP_URL)
            bm_raw, ca_raw = await asyncio.gather(
                _fetch_nse_json(client, NSE_EVENT_CALENDAR_URL, date_params),
                _fetch_nse_json(client, NSE_CORP_ACTIONS_URL, date_params),
            )
            normalized_events = normalize_nse_events(
                board_events=bm_raw,
                corp_actions=ca_raw,
                ref_today=today,
            )
    except Exception as exc:
        log_event("WARNING", "scanner.event_calendar", "live_fetch_failed", {"error": str(exc)})

    if normalized_events and db is not None:
        try:
            await db.upsert_setting(
                SQLITE_EVENTS_KEY,
                {"events": normalized_events},
                category="scanner",
            )
        except Exception as exc:
            log_event("WARNING", "scanner.event_calendar", "sqlite_save_failed", {"error": str(exc)})
    elif not normalized_events and db is not None:
        try:
            saved = await db.get_setting(SQLITE_EVENTS_KEY)
            if saved and isinstance(saved.get("value"), dict):
                raw_ev = saved["value"].get("events")
                if isinstance(raw_ev, list) and raw_ev:
                    normalized_events = raw_ev
                    status_reason = (
                        "Showing last saved NSE Event Calendar (live feed temporarily unavailable)."
                    )
        except Exception:
            pass

    if not normalized_events and not status_reason:
        status_reason = "No upcoming NSE corporate events returned right now."

    resp = build_event_calendar_response(
        normalized_events,
        window_days=win,
        universe=univ,
        category_filter=cat,
        status_reason=status_reason,
    )
    resp["cached"] = False
    if resp["items"]:
        _EVENTS_CACHE[cache_key] = (time.monotonic(), resp)
    return resp
