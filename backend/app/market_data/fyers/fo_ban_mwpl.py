"""Live NSE F&O Ban List, MWPL % Utilization & Live OI Spurts Scanner.

Combines 3 real NSE India public feeds:
1. Active Securities in F&O Ban (`https://nsearchives.nseindia.com/content/fo/fo_secban.csv`)
2. NSE Clearing Combined OI & MWPL Limit CSV (`combineoi_{DDMMYYYY}.zip`)
3. NSE Live Intraday OI Spurts (`https://www.nseindia.com/api/live-analysis-oi-spurts-underlyings`)

Persists latest parsed MWPL/Ban dataset inside SQLite `settings` (`scanner:nse_mwpl_latest`)
with a bounded 3-minute memory cache so repeated switches remain instant.
"""

from __future__ import annotations

import asyncio
import csv
import io
import time
import zipfile
from datetime import date, timedelta
from typing import Any

import httpx

from app.diagnostics import log_event
from app.market_data.options.adapters.nse import _NSE_HEADERS

NSE_FO_SECBAN_URL = "https://nsearchives.nseindia.com/content/fo/fo_secban.csv"
NSE_COMBINE_OI_ZIP_URL = (
    "https://nsearchives.nseindia.com/archives/nsccl/mwpl/combineoi_{ddmmyyyy}.zip"
)
NSE_LIVE_OI_SPURTS_URL = "https://www.nseindia.com/api/live-analysis-oi-spurts-underlyings"
SQLITE_MWPL_SETTING_KEY = "scanner:nse_mwpl_latest"

_CACHE_TTL_SEC = 180.0
_MWPL_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}


def reset_fo_ban_mwpl_cache() -> None:
    """Clear in-memory MWPL / F&O Ban scanner cache (primarily for unit tests)."""
    _MWPL_CACHE.clear()


def _safe_float(val: Any, default: float = 0.0) -> float:
    try:
        cleaned = str(val).replace(",", "").strip()
        if not cleaned or cleaned == "-":
            return default
        num = float(cleaned)
        return num if num == num else default
    except (TypeError, ValueError):
        return default


def _safe_int(val: Any, default: int = 0) -> int:
    try:
        cleaned = str(val).replace(",", "").strip()
        if not cleaned or cleaned == "-":
            return default
        return int(float(cleaned))
    except (TypeError, ValueError):
        return default


def parse_fo_secban_csv(csv_text: str) -> tuple[str | None, list[str]]:
    """Parse `fo_secban.csv` into (ban_trade_date, [banned_symbols])."""
    if not csv_text or "Ban" not in csv_text:
        return None, []
    trade_date: str | None = None
    banned: list[str] = []
    for raw_line in csv_text.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        if "Trade Date" in line:
            after = line.split("Trade Date", 1)[1].strip(" :")
            trade_date = after or None
            continue
        if "," in line:
            parts = [p.strip() for p in line.split(",")]
            if len(parts) >= 2 and parts[0].isdigit() and parts[1]:
                sym = parts[1].upper()
                if sym not in banned:
                    banned.append(sym)
    return trade_date, banned


def parse_combine_oi_csv(csv_text: str) -> tuple[str | None, dict[str, dict[str, Any]]] | None:
    """Parse NSE Clearing `combineoi_DDMMYYYY.csv` into per-symbol MWPL & OI metrics."""
    if not csv_text or "MWPL" not in csv_text or "NSE Symbol" not in csv_text:
        return None

    reader = csv.DictReader(io.StringIO(csv_text))
    if not reader.fieldnames:
        return None
    reader.fieldnames = [f.strip() if f else "" for f in reader.fieldnames]

    rows: dict[str, dict[str, Any]] = {}
    report_date: str | None = None

    for raw_row in reader:
        row = {(k or "").strip(): (v or "").strip() for k, v in raw_row.items()}
        sym = row.get("NSE Symbol", "").upper()
        if not sym:
            continue
        if not report_date and row.get("Date"):
            report_date = row["Date"]

        mwpl_limit = _safe_float(row.get("MWPL"), 0.0)
        open_interest = _safe_float(row.get("Open Interest"), 0.0)
        fut_eq_oi = _safe_float(row.get("Future Equivalent Open Interest"), 0.0)
        limit_next_day = row.get("Limit for Next Day", "").strip()

        if mwpl_limit <= 0:
            continue

        mwpl_pct = round((fut_eq_oi / mwpl_limit) * 100.0, 2)
        is_no_fresh = "NO FRESH" in limit_next_day.upper()

        rows[sym] = {
            "symbol": sym,
            "scripName": row.get("Scrip Name", sym),
            "mwplLimit": round(mwpl_limit),
            "openInterest": round(open_interest),
            "futEqOi": round(fut_eq_oi),
            "mwplPct": mwpl_pct,
            "limitNextDay": limit_next_day,
            "isNoFreshPositions": is_no_fresh,
        }

    return (report_date, rows) if rows else None


def build_fo_ban_mwpl_response(
    *,
    ban_trade_date: str | None,
    banned_symbols: list[str],
    mwpl_date: str | None,
    mwpl_rows: dict[str, dict[str, Any]],
    live_spurts: dict[str, dict[str, Any]],
    view_filter: str = "ALL_WATCHLIST",
    sort_by: str = "MWPL_PCT",
    status_reason: str | None = None,
) -> dict[str, Any]:
    """Combine F&O Ban, MWPL %, and Live OI Spurts into unified scanner payload."""
    vf = str(view_filter or "ALL_WATCHLIST").upper()
    sb = "OI_SPURT" if str(sort_by).upper() == "OI_SPURT" else "MWPL_PCT"
    ban_set = {s.upper() for s in banned_symbols}

    all_symbols = set(mwpl_rows.keys()) | ban_set | set(live_spurts.keys())
    combined: list[dict[str, Any]] = []

    banned_count = 0
    possible_entrant_count = 0
    near_exit_count = 0
    top_spurt_symbol: str | None = None
    top_spurt_pct: float = -999.0

    for sym in all_symbols:
        base = mwpl_rows.get(sym)
        spurt = live_spurts.get(sym)

        mwpl_pct = float(base.get("mwplPct") or 0.0) if base else 0.0
        is_banned = sym in ban_set or bool(base and base.get("isNoFreshPositions"))
        near_ban_exit = is_banned and mwpl_pct > 0 and mwpl_pct <= 85.0
        possible_entrant = (not is_banned) and mwpl_pct >= 80.0

        if is_banned:
            banned_count += 1
        if near_ban_exit:
            near_exit_count += 1
        if possible_entrant:
            possible_entrant_count += 1

        spurt_pct = float(spurt.get("liveOiPct")) if spurt and spurt.get("liveOiPct") is not None else None
        if spurt_pct is not None and spurt_pct > top_spurt_pct:
            top_spurt_pct = spurt_pct
            top_spurt_symbol = sym

        if is_banned:
            ban_status = "BANNED"
        elif possible_entrant:
            ban_status = "BAN_WATCH"
        elif mwpl_pct >= 65.0:
            ban_status = "HIGH_MWPL"
        else:
            ban_status = "SAFE"

        item = {
            "symbol": sym,
            "scripName": (base.get("scripName") if base else sym) or sym,
            "mwplLimit": int(base.get("mwplLimit") or 0) if base else 0,
            "futEqOi": int(base.get("futEqOi") or 0) if base else 0,
            "mwplPct": mwpl_pct,
            "limitNextDay": (base.get("limitNextDay") if base else "") or ("No Fresh Positions" if is_banned else ""),
            "isBanned": is_banned,
            "nearBanExit": near_ban_exit,
            "possibleEntrant": possible_entrant,
            "banStatus": ban_status,
            "liveOiSpurtPct": spurt_pct,
            "liveOiChgLots": int(spurt.get("liveOiChgLots") or 0) if spurt else None,
            "spotPrice": float(spurt.get("liveUnderlying") or 0.0) if spurt else 0.0,
        }
        combined.append(item)

    if vf == "BANNED":
        filtered = [x for x in combined if x["isBanned"]]
    elif vf == "POSSIBLE_ENTRANT":
        filtered = [x for x in combined if x["possibleEntrant"] or x["nearBanExit"]]
    elif vf == "OI_SPURTS":
        filtered = [x for x in combined if x["liveOiSpurtPct"] is not None]
    elif vf == "ALL_STOCKS":
        filtered = combined
    else:
        # ALL_WATCHLIST: Banned + >=65% MWPL + Top live OI spurts
        filtered = [
            x
            for x in combined
            if x["isBanned"] or x["mwplPct"] >= 65.0 or (x["liveOiSpurtPct"] is not None)
        ]

    if sb == "OI_SPURT":
        filtered.sort(
            key=lambda x: (
                x["liveOiSpurtPct"] if x["liveOiSpurtPct"] is not None else -9999.0,
                x["mwplPct"],
            ),
            reverse=True,
        )
    else:
        filtered.sort(
            key=lambda x: (
                1 if x["isBanned"] else 0,
                x["mwplPct"],
                x["liveOiSpurtPct"] if x["liveOiSpurtPct"] is not None else -9999.0,
            ),
            reverse=True,
        )

    banned_list = sorted(ban_set)

    return {
        "viewFilter": vf,
        "sortBy": sb,
        "banTradeDate": ban_trade_date,
        "mwplDate": mwpl_date,
        "bannedSymbols": banned_list,
        "summary": {
            "totalScripts": len(mwpl_rows),
            "bannedCount": banned_count,
            "possibleEntrantCount": possible_entrant_count,
            "nearBanExitCount": near_exit_count,
            "oiSpurtsCount": len(live_spurts),
            "topSpurtSymbol": top_spurt_symbol,
            "topSpurtPct": round(top_spurt_pct, 2) if top_spurt_symbol else 0.0,
        },
        "items": filtered[:150],
        "dataProvenance": "EXCHANGE_REAL",
        "statusReason": status_reason,
        "updatedAtMs": int(time.time() * 1000),
    }


async def _fetch_combine_oi_latest(client: httpx.AsyncClient) -> tuple[str | None, dict[str, dict[str, Any]] | None]:
    today = date.today()
    for off in range(0, 8):
        d = today - timedelta(days=off)
        if d.weekday() >= 5:
            continue
        url = NSE_COMBINE_OI_ZIP_URL.format(ddmmyyyy=d.strftime("%d%m%Y"))
        try:
            resp = await client.get(url)
            if resp.status_code == 200 and len(resp.content) > 100:
                zf = zipfile.ZipFile(io.BytesIO(resp.content))
                csv_names = [n for n in zf.namelist() if n.lower().endswith(".csv")]
                target_name = csv_names[0] if csv_names else zf.namelist()[0]
                text = zf.read(target_name).decode("utf-8", errors="replace")
                parsed = parse_combine_oi_csv(text)
                if parsed:
                    return parsed
        except Exception:
            continue
    return None, None


async def _fetch_secban_live(client: httpx.AsyncClient) -> tuple[str | None, list[str]]:
    try:
        resp = await client.get(NSE_FO_SECBAN_URL)
        if resp.status_code == 200:
            return parse_fo_secban_csv(resp.text)
    except Exception:
        pass
    return None, []


async def _fetch_oi_spurts_live(client: httpx.AsyncClient) -> dict[str, dict[str, Any]]:
    spurts: dict[str, dict[str, Any]] = {}
    try:
        await client.get("https://www.nseindia.com/market-data/oi-spurts")
        resp = await client.get(NSE_LIVE_OI_SPURTS_URL)
        if resp.status_code == 200:
            rows = (resp.json() or {}).get("data") or []
            for row in rows:
                if not isinstance(row, dict):
                    continue
                sym = str(row.get("symbol") or "").strip().upper()
                if not sym:
                    continue
                spurts[sym] = {
                    "liveOiPct": round(_safe_float(row.get("avgInOI")), 2),
                    "liveOiChgLots": _safe_int(row.get("changeInOI")),
                    "liveUnderlying": round(_safe_float(row.get("underlyingValue")), 2),
                }
    except Exception:
        pass
    return spurts


async def fetch_nse_fo_ban_mwpl(
    view_filter: str = "ALL_WATCHLIST",
    sort_by: str = "MWPL_PCT",
    refresh: bool = False,
    db: Any = None,
) -> dict[str, Any]:
    """Fetch & combine NSE F&O Ban list, MWPL % limits, and live intraday OI Spurts."""
    vf = str(view_filter or "ALL_WATCHLIST").upper()
    sb = "OI_SPURT" if str(sort_by).upper() == "OI_SPURT" else "MWPL_PCT"
    cache_key = f"{vf}:{sb}"

    cached = _MWPL_CACHE.get(cache_key)
    if not refresh and cached and (time.monotonic() - cached[0]) < _CACHE_TTL_SEC:
        return {**cached[1], "cached": True}

    ban_trade_date: str | None = None
    banned_symbols: list[str] = []
    mwpl_date: str | None = None
    mwpl_rows: dict[str, dict[str, Any]] = {}
    live_spurts: dict[str, dict[str, Any]] = {}
    status_reason: str | None = None

    headers = {
        **_NSE_HEADERS,
        "Referer": "https://www.nseindia.com/market-data/securities-in-ban",
    }

    try:
        async with httpx.AsyncClient(headers=headers, timeout=15.0, follow_redirects=True) as client:
            secban_task = asyncio.create_task(_fetch_secban_live(client))
            mwpl_task = asyncio.create_task(_fetch_combine_oi_latest(client))
            spurt_task = asyncio.create_task(_fetch_oi_spurts_live(client))
            (ban_trade_date, banned_symbols), (mwpl_date, parsed_mwpl), live_spurts = (
                await asyncio.gather(secban_task, mwpl_task, spurt_task)
            )
            if parsed_mwpl:
                mwpl_rows = parsed_mwpl
    except Exception as exc:
        log_event("WARNING", "scanner.fo_ban", "live_fetch_failed", {"error": str(exc)})

    if mwpl_rows and db is not None:
        try:
            await db.upsert_setting(
                SQLITE_MWPL_SETTING_KEY,
                {
                    "banTradeDate": ban_trade_date,
                    "bannedSymbols": banned_symbols,
                    "mwplDate": mwpl_date,
                    "mwplRows": mwpl_rows,
                },
                category="scanner",
            )
        except Exception as exc:
            log_event("WARNING", "scanner.fo_ban", "sqlite_save_failed", {"error": str(exc)})
    elif not mwpl_rows and db is not None:
        try:
            saved = await db.get_setting(SQLITE_MWPL_SETTING_KEY)
            if saved and isinstance(saved.get("value"), dict):
                v = saved["value"]
                ban_trade_date = v.get("banTradeDate")
                banned_symbols = list(v.get("bannedSymbols") or [])
                mwpl_date = v.get("mwplDate")
                mwpl_rows = dict(v.get("mwplRows") or {})
                status_reason = (
                    "Showing last saved NSE F&O Ban & MWPL snapshot (live feed unavailable)."
                )
        except Exception:
            pass

    if not mwpl_rows and not banned_symbols and not live_spurts:
        status_reason = status_reason or "Unable to load NSE F&O Ban & MWPL data right now."

    resp = build_fo_ban_mwpl_response(
        ban_trade_date=ban_trade_date,
        banned_symbols=banned_symbols,
        mwpl_date=mwpl_date,
        mwpl_rows=mwpl_rows,
        live_spurts=live_spurts,
        view_filter=vf,
        sort_by=sb,
        status_reason=status_reason,
    )
    resp["cached"] = False
    if resp["items"] or resp["bannedSymbols"]:
        _MWPL_CACHE[cache_key] = (time.monotonic(), resp)
    return resp
