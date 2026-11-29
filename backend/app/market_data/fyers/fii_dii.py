"""Live NSE India FII/DII Cash Flow & Participant-Wise F&O Positioning Fetcher.

Queries:
1. NSE Cash FII/DII daily activity: https://www.nseindia.com/api/fiidiiTradeReact
2. NSE F&O Participant-Wise Open Interest CSV archives:
   https://nsearchives.nseindia.com/content/nsccl/fao_participant_oi_{DDMMYYYY}.csv

Persists daily history cleanly inside SQLite `settings` table (`scanner:nse_fii_dii_history`)
so Cash FII/DII multi-day trends accumulate automatically and historical Participant OI sessions
only need incremental fetching on subsequent visits. Strictly real exchange data only.
"""

from __future__ import annotations

import asyncio
import csv
import io
import time
from datetime import date, datetime, timedelta
from typing import Any

import httpx

from app.diagnostics import log_event
from app.market_data.options.adapters.nse import _NSE_HEADERS

NSE_FIIDII_CASH_URL = "https://www.nseindia.com/api/fiidiiTradeReact"
NSE_FIIDII_WARMUP_URL = "https://www.nseindia.com/reports/fii-dii"
NSE_PARTICIPANT_OI_URL_TEMPLATE = (
    "https://nsearchives.nseindia.com/content/nsccl/fao_participant_oi_{ddmmyyyy}.csv"
)

SQLITE_HISTORY_SETTING_KEY = "scanner:nse_fii_dii_history"
_MAX_STORED_SESSIONS = 180
_CACHE_TTL_SEC = 300.0
_FII_DII_CACHE: dict[int, tuple[float, dict[str, Any]]] = {}

_PARTICIPANT_ORDER = ("FII", "DII", "Client", "Pro")


def reset_nse_fii_dii_cache() -> None:
    """Clear in-memory FII/DII cache (primarily for unit tests)."""
    _FII_DII_CACHE.clear()


def _safe_float(val: Any, default: float = 0.0) -> float:
    try:
        cleaned = str(val).replace(",", "").strip()
        num = float(cleaned)
        return num if num == num else default
    except (TypeError, ValueError):
        return default


def _safe_int(val: Any, default: int = 0) -> int:
    try:
        cleaned = str(val).replace(",", "").strip()
        if not cleaned:
            return default
        return int(float(cleaned))
    except (TypeError, ValueError):
        return default


def _format_short_label(iso_date: str) -> str:
    try:
        dt = datetime.strptime(iso_date, "%Y-%m-%d").date()
        return dt.strftime("%d %b")
    except ValueError:
        return iso_date


def _parse_nse_cash_date(raw_date: str) -> str | None:
    text = str(raw_date or "").strip()
    if not text:
        return None
    for fmt in ("%d-%b-%Y", "%d-%B-%Y", "%Y-%m-%d", "%d/%m/%Y"):
        try:
            return datetime.strptime(text, fmt).date().isoformat()
        except ValueError:
            continue
    return None


def parse_fiidii_cash_payload(rows: Any) -> dict[str, Any] | None:
    """Normalize NSE `/api/fiidiiTradeReact` JSON array into a single daily cash summary."""
    if not isinstance(rows, list) or not rows:
        return None

    parsed_date: str | None = None
    fii_row: dict[str, Any] | None = None
    dii_row: dict[str, Any] | None = None

    for row in rows:
        if not isinstance(row, dict):
            continue
        cat = str(row.get("category") or "").strip().upper()
        if not parsed_date:
            parsed_date = _parse_nse_cash_date(str(row.get("date") or ""))
        if "FII" in cat or "FPI" in cat:
            fii_row = row
        elif "DII" in cat:
            dii_row = row

    if not parsed_date or (fii_row is None and dii_row is None):
        return None

    fii_buy = round(_safe_float(fii_row.get("buyValue") if fii_row else 0.0), 2)
    fii_sell = round(_safe_float(fii_row.get("sellValue") if fii_row else 0.0), 2)
    fii_net = round(
        _safe_float(fii_row.get("netValue") if fii_row else (fii_buy - fii_sell)),
        2,
    )

    dii_buy = round(_safe_float(dii_row.get("buyValue") if dii_row else 0.0), 2)
    dii_sell = round(_safe_float(dii_row.get("sellValue") if dii_row else 0.0), 2)
    dii_net = round(
        _safe_float(dii_row.get("netValue") if dii_row else (dii_buy - dii_sell)),
        2,
    )

    return {
        "date": parsed_date,
        "label": _format_short_label(parsed_date),
        "fiiBuyCr": fii_buy,
        "fiiSellCr": fii_sell,
        "fiiNetCr": fii_net,
        "diiBuyCr": dii_buy,
        "diiSellCr": dii_sell,
        "diiNetCr": dii_net,
        "combinedNetCr": round(fii_net + dii_net, 2),
    }


def parse_participant_oi_csv(csv_text: str) -> dict[str, dict[str, Any]] | None:
    """Parse NSE `fao_participant_oi_DDMMYYYY.csv` text into participant metrics keyed by Client Type."""
    if not csv_text or "Client Type" not in csv_text:
        return None

    lines = [ln for ln in csv_text.splitlines() if ln.strip()]
    header_idx = None
    for idx, line in enumerate(lines[:5]):
        if "Client Type" in line and "Future Index Long" in line:
            header_idx = idx
            break
    if header_idx is None:
        return None

    reader = csv.DictReader(io.StringIO("\n".join(lines[header_idx:])))
    if not reader.fieldnames:
        return None

    clean_fields = [f.strip() if f else "" for f in reader.fieldnames]
    reader.fieldnames = clean_fields

    by_participant: dict[str, dict[str, Any]] = {}
    for raw_row in reader:
        row = {(k or "").strip(): (v or "").strip() for k, v in raw_row.items()}
        ptype = row.get("Client Type", "")
        if ptype not in _PARTICIPANT_ORDER:
            continue

        fut_idx_long = _safe_int(row.get("Future Index Long"))
        fut_idx_short = _safe_int(row.get("Future Index Short"))
        fut_idx_total = fut_idx_long + fut_idx_short
        fut_idx_long_pct = (
            round((fut_idx_long / fut_idx_total) * 100.0, 2) if fut_idx_total > 0 else 0.0
        )

        fut_stk_long = _safe_int(row.get("Future Stock Long"))
        fut_stk_short = _safe_int(row.get("Future Stock Short"))

        opt_idx_call_long = _safe_int(row.get("Option Index Call Long"))
        opt_idx_call_short = _safe_int(row.get("Option Index Call Short"))
        opt_idx_put_long = _safe_int(row.get("Option Index Put Long"))
        opt_idx_put_short = _safe_int(row.get("Option Index Put Short"))

        total_long = _safe_int(row.get("Total Long Contracts"))
        total_short = _safe_int(row.get("Total Short Contracts"))

        by_participant[ptype] = {
            "participant": ptype,
            "futIdxLong": fut_idx_long,
            "futIdxShort": fut_idx_short,
            "futIdxNet": fut_idx_long - fut_idx_short,
            "futIdxLongPct": fut_idx_long_pct,
            "futStkLong": fut_stk_long,
            "futStkShort": fut_stk_short,
            "futStkNet": fut_stk_long - fut_stk_short,
            "optIdxCallLong": opt_idx_call_long,
            "optIdxCallShort": opt_idx_call_short,
            "optIdxCallNet": opt_idx_call_long - opt_idx_call_short,
            "optIdxPutLong": opt_idx_put_long,
            "optIdxPutShort": opt_idx_put_short,
            "optIdxPutNet": opt_idx_put_long - opt_idx_put_short,
            "totalLong": total_long,
            "totalShort": total_short,
            "totalNet": total_long - total_short,
        }

    return by_participant if by_participant else None


def _build_fno_history_point(participants: dict[str, dict[str, Any]] | None) -> dict[str, Any] | None:
    if not participants or "FII" not in participants:
        return None
    fii = participants["FII"]
    dii = participants.get("DII") or {}
    client = participants.get("Client") or {}
    pro = participants.get("Pro") or {}
    return {
        "fiiFutIdxLong": int(fii.get("futIdxLong", 0)),
        "fiiFutIdxShort": int(fii.get("futIdxShort", 0)),
        "fiiFutIdxNet": int(fii.get("futIdxNet", 0)),
        "fiiFutIdxLongPct": float(fii.get("futIdxLongPct", 0.0)),
        "fiiFutStkNet": int(fii.get("futStkNet", 0)),
        "fiiOptCallNet": int(fii.get("optIdxCallNet", 0)),
        "fiiOptPutNet": int(fii.get("optIdxPutNet", 0)),
        "diiFutIdxNet": int(dii.get("futIdxNet", 0)),
        "diiFutIdxLongPct": float(dii.get("futIdxLongPct", 0.0)),
        "clientFutIdxNet": int(client.get("futIdxNet", 0)),
        "clientFutIdxLongPct": float(client.get("futIdxLongPct", 0.0)),
        "proFutIdxNet": int(pro.get("futIdxNet", 0)),
    }


def _classify_fii_idx_bias(long_pct: float) -> str:
    if long_pct >= 55.0:
        return "BULLISH"
    if long_pct <= 40.0:
        return "BEARISH"
    return "NEUTRAL"


async def _fetch_cash_fiidii(client: httpx.AsyncClient) -> dict[str, Any] | None:
    try:
        await client.get(NSE_FIIDII_WARMUP_URL)
        resp = await client.get(NSE_FIIDII_CASH_URL)
        if resp.status_code == 200:
            return parse_fiidii_cash_payload(resp.json())
        log_event(
            "WARNING",
            "scanner.fii_dii",
            "nse_cash_http_error",
            {"status": resp.status_code},
        )
    except Exception as exc:
        log_event(
            "WARNING",
            "scanner.fii_dii",
            "nse_cash_fetch_exception",
            {"error": str(exc)},
        )
    return None


async def _fetch_participant_oi_day(
    client: httpx.AsyncClient,
    target_date: date,
    sem: asyncio.Semaphore,
) -> tuple[str, dict[str, dict[str, Any]] | None]:
    iso = target_date.isoformat()
    url = NSE_PARTICIPANT_OI_URL_TEMPLATE.format(ddmmyyyy=target_date.strftime("%d%m%Y"))
    async with sem:
        try:
            resp = await client.get(url)
            if resp.status_code == 200:
                parsed = parse_participant_oi_csv(resp.text)
                return iso, parsed
        except Exception:
            pass
    return iso, None


async def fetch_nse_fii_dii_flow(
    days: int = 15,
    refresh: bool = False,
    db: Any = None,
) -> dict[str, Any]:
    """Fetch & merge live NSE FII/DII Cash Flow + multi-day Participant F&O OI into SQLite history."""
    lookback = max(5, min(60, int(days or 15)))
    now_ms = int(time.time() * 1000)

    cached = _FII_DII_CACHE.get(lookback)
    if not refresh and cached and (time.monotonic() - cached[0]) < _CACHE_TTL_SEC:
        return {**cached[1], "cached": True}

    stored_records: dict[str, dict[str, Any]] = {}
    if db is not None:
        try:
            existing = await db.get_setting(SQLITE_HISTORY_SETTING_KEY)
            if existing and isinstance(existing.get("value"), dict):
                raw_rec = existing["value"].get("records")
                if isinstance(raw_rec, dict):
                    stored_records = {
                        str(k): dict(v)
                        for k, v in raw_rec.items()
                        if isinstance(v, dict)
                    }
        except Exception as exc:
            log_event(
                "WARNING",
                "scanner.fii_dii",
                "sqlite_load_failed",
                {"error": str(exc)},
            )

    today = date.today()
    candidate_dates: list[date] = []
    max_scan_days = max(lookback * 2 + 12, 40)
    for offset in range(0, max_scan_days):
        d = today - timedelta(days=offset)
        if d.weekday() < 5:  # Mon..Fri
            candidate_dates.append(d)

    missing_dates = [
        d for d in candidate_dates if not (stored_records.get(d.isoformat()) or {}).get("participants")
    ]
    # Also allow refreshing the most recent weekday on manual refresh
    if refresh and candidate_dates:
        latest_wd = candidate_dates[0]
        if latest_wd not in missing_dates:
            missing_dates.insert(0, latest_wd)

    # Cap archive requests per pass to avoid hitting NSE Archives rate limits
    dates_to_fetch = missing_dates[: max(lookback + 8, 25)]

    live_fetch_error: str | None = None
    cash_latest: dict[str, Any] | None = None
    archive_headers = {
        **_NSE_HEADERS,
        "Referer": "https://www.nseindia.com/all-reports-derivatives",
    }

    try:
        async with httpx.AsyncClient(
            headers=archive_headers,
            timeout=12.0,
            follow_redirects=True,
        ) as client:
            cash_task = asyncio.create_task(_fetch_cash_fiidii(client))
            sem = asyncio.Semaphore(4)
            oi_tasks = [
                asyncio.create_task(_fetch_participant_oi_day(client, d, sem))
                for d in dates_to_fetch
            ]
            cash_latest = await cash_task
            oi_results = await asyncio.gather(*oi_tasks)

            if cash_latest:
                d_iso = cash_latest["date"]
                rec = dict(stored_records.get(d_iso) or {"date": d_iso, "label": cash_latest["label"]})
                rec["date"] = d_iso
                rec["label"] = cash_latest["label"]
                rec["cash"] = cash_latest
                stored_records[d_iso] = rec

            for d_iso, participants in oi_results:
                if not participants:
                    continue
                rec = dict(
                    stored_records.get(d_iso)
                    or {"date": d_iso, "label": _format_short_label(d_iso)}
                )
                rec["date"] = d_iso
                rec["label"] = _format_short_label(d_iso)
                rec["participants"] = participants
                stored_records[d_iso] = rec
    except Exception as exc:
        live_fetch_error = str(exc)
        log_event(
            "WARNING",
            "scanner.fii_dii",
            "live_fetch_failed",
            {"error": live_fetch_error},
        )

    sorted_dates = sorted(stored_records.keys())
    if len(sorted_dates) > _MAX_STORED_SESSIONS:
        sorted_dates = sorted_dates[-_MAX_STORED_SESSIONS:]
        stored_records = {k: stored_records[k] for k in sorted_dates}

    if db is not None and stored_records:
        try:
            await db.upsert_setting(
                SQLITE_HISTORY_SETTING_KEY,
                {"records": stored_records},
                category="scanner",
            )
        except Exception as exc:
            log_event(
                "WARNING",
                "scanner.fii_dii",
                "sqlite_save_failed",
                {"error": str(exc)},
            )

    window_dates = sorted_dates[-lookback:]
    history: list[dict[str, Any]] = []
    cash_sessions: list[dict[str, Any]] = []
    fno_sessions: list[tuple[str, dict[str, dict[str, Any]], dict[str, Any]]] = []

    for d_iso in window_dates:
        rec = stored_records[d_iso]
        cash_obj = rec.get("cash") if isinstance(rec.get("cash"), dict) else None
        part_obj = rec.get("participants") if isinstance(rec.get("participants"), dict) else None
        fno_pt = _build_fno_history_point(part_obj)
        if cash_obj:
            cash_sessions.append(cash_obj)
        if part_obj and fno_pt:
            fno_sessions.append((d_iso, part_obj, fno_pt))
        if cash_obj or fno_pt:
            history.append(
                {
                    "date": d_iso,
                    "label": rec.get("label") or _format_short_label(d_iso),
                    "cash": cash_obj,
                    "fno": fno_pt,
                }
            )

    latest_cash_obj = cash_sessions[-1] if cash_sessions else cash_latest
    latest_fno_tuple = fno_sessions[-1] if fno_sessions else None
    prev_fno_tuple = fno_sessions[-2] if len(fno_sessions) >= 2 else None

    latest_participants: list[dict[str, Any]] = []
    if latest_fno_tuple:
        part_map = latest_fno_tuple[1]
        for pname in _PARTICIPANT_ORDER:
            if pname in part_map:
                latest_participants.append(part_map[pname])

    fii_idx_long_pct = (
        float(latest_fno_tuple[2]["fiiFutIdxLongPct"]) if latest_fno_tuple else 0.0
    )
    fii_idx_fut_net = int(latest_fno_tuple[2]["fiiFutIdxNet"]) if latest_fno_tuple else 0
    prev_fii_idx_fut_net = (
        int(prev_fno_tuple[2]["fiiFutIdxNet"]) if prev_fno_tuple else fii_idx_fut_net
    )
    dii_idx_fut_net = int(latest_fno_tuple[2]["diiFutIdxNet"]) if latest_fno_tuple else 0
    client_idx_long_pct = (
        float(latest_fno_tuple[2]["clientFutIdxLongPct"]) if latest_fno_tuple else 0.0
    )

    last5_cash = cash_sessions[-5:]
    fii_5d_cash = round(sum(_safe_float(c.get("fiiNetCr")) for c in last5_cash), 2)
    dii_5d_cash = round(sum(_safe_float(c.get("diiNetCr")) for c in last5_cash), 2)

    all_cash_count = sum(1 for v in stored_records.values() if isinstance(v.get("cash"), dict))
    all_fno_count = sum(1 for v in stored_records.values() if isinstance(v.get("participants"), dict))

    status_reason = None
    if not history:
        status_reason = (
            "Unable to load NSE FII/DII data right now. Please try Refresh or check connectivity."
        )
    elif live_fetch_error:
        status_reason = "Showing cached SQLite FII/DII history (live refresh temporarily unavailable)."

    payload: dict[str, Any] = {
        "days": lookback,
        "latestCashDate": latest_cash_obj.get("date") if latest_cash_obj else None,
        "latestFnoDate": latest_fno_tuple[0] if latest_fno_tuple else None,
        "latestCash": latest_cash_obj,
        "latestParticipants": latest_participants,
        "summary": {
            "cashSessionCount": all_cash_count,
            "fnoSessionCount": all_fno_count,
            "fiiIdxFutLongPct": fii_idx_long_pct,
            "fiiIdxFutBias": _classify_fii_idx_bias(fii_idx_long_pct),
            "fiiIdxFutNet": fii_idx_fut_net,
            "fiiIdxFutNetChange": fii_idx_fut_net - prev_fii_idx_fut_net,
            "diiIdxFutNet": dii_idx_fut_net,
            "clientIdxFutLongPct": client_idx_long_pct,
            "fii5dCashNetCr": fii_5d_cash,
            "dii5dCashNetCr": dii_5d_cash,
        },
        "history": history,
        "dataProvenance": "EXCHANGE_REAL",
        "statusReason": status_reason,
        "updatedAtMs": now_ms,
        "cached": False,
    }

    if history:
        _FII_DII_CACHE[lookback] = (time.monotonic(), payload)
    return payload
