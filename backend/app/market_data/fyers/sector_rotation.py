"""Live NSE India Sector Rotation & Institutional Money Flow Engine.

Queries NSE India's `/api/allIndices` feed (with session cookie warmup and a 30s cache)
to compute real-time Relative Strength vs NIFTY 50 across 1D / 1W / 1M windows, Advance/Decline
breadth, and 4-quadrant Rotation classification:
- INFLOW_LEADING:   Outperforming both short-term & trend vs NIFTY 50 (Strong Money Inflow)
- IMPROVING_INFLOW: Weak medium trend turning strongly positive short-term (Fresh Inflow)
- WEAKENING_OUTFLOW: Strong medium trend losing short-term momentum (Profit Booking / Outflow)
- OUTFLOW_LAGGING:  Underperforming both short-term & trend vs NIFTY 50 (Heavy Outflow)

Strictly real exchange values (no fabricated prices or returns).
"""

from __future__ import annotations

import time
from typing import Any

import httpx

from app.diagnostics import log_event
from app.market_data.options.adapters.nse import _NSE_HEADERS

NSE_ALL_INDICES_URL = "https://www.nseindia.com/api/allIndices"
NSE_SECTOR_WARMUP_URL = "https://www.nseindia.com/market-data/live-market-indices"
SQLITE_SECTOR_SETTING_KEY = "scanner:nse_sector_rotation_latest"

_CACHE_TTL_SEC = 30.0
_SECTOR_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}

# Curated primary tradable NSE sectors (in canonical lookup order) with key F&O constituents
PRIMARY_NSE_SECTORS: tuple[dict[str, Any], ...] = (
    {
        "index": "NIFTY BANK",
        "shortName": "BANK",
        "keyStocks": ["HDFCBANK", "ICICIBANK", "SBIN", "AXISBANK", "KOTAKBANK"],
    },
    {
        "index": "NIFTY IT",
        "shortName": "IT",
        "keyStocks": ["TCS", "INFY", "HCLTECH", "WIPRO", "TECHM"],
    },
    {
        "index": "NIFTY AUTO",
        "shortName": "AUTO",
        "keyStocks": ["TATAMOTORS", "M&M", "MARUTI", "BAJAJ-AUTO", "EICHERMOT"],
    },
    {
        "index": "NIFTY PHARMA",
        "shortName": "PHARMA",
        "keyStocks": ["SUNPHARMA", "CIPLA", "DRREDDY", "DIVISLAB", "LUPIN"],
    },
    {
        "index": "NIFTY METAL",
        "shortName": "METAL",
        "keyStocks": ["TATASTEEL", "HINDALCO", "JSWSTEEL", "VEDL", "NMDC"],
    },
    {
        "index": "NIFTY ENERGY",
        "shortName": "ENERGY",
        "keyStocks": ["RELIANCE", "NTPC", "ONGC", "POWERGRID", "TATAPOWER"],
    },
    {
        "index": "NIFTY FMCG",
        "shortName": "FMCG",
        "keyStocks": ["ITC", "HINDUNILVR", "NESTLEIND", "BRITANNIA", "TATACONSUM"],
    },
    {
        "index": "NIFTY REALTY",
        "shortName": "REALTY",
        "keyStocks": ["DLF", "LODHA", "GODREJPROP", "OBEROIRLTY", "PRESTIGE"],
    },
    {
        "index": "NIFTY PSU BANK",
        "shortName": "PSU BANK",
        "keyStocks": ["SBIN", "BANKBARODA", "PNB", "CANBK", "UNIONBANK"],
    },
    {
        "index": "NIFTY PRIVATE BANK",
        "shortName": "PVT BANK",
        "keyStocks": ["HDFCBANK", "ICICIBANK", "AXISBANK", "KOTAKBANK", "INDUSINDBK"],
    },
    {
        "index": "NIFTY FINANCIAL SERVICES 25/50",
        "shortName": "FIN SERV",
        "aliases": ("NIFTY FIN SERVICE",),
        "keyStocks": ["BAJFINANCE", "HDFCBANK", "ICICIBANK", "SBILIFE", "SHRIRAMFIN"],
    },
    {
        "index": "NIFTY OIL & GAS",
        "shortName": "OIL & GAS",
        "keyStocks": ["RELIANCE", "ONGC", "BPCL", "IOC", "GAIL"],
    },
    {
        "index": "NIFTY INFRA",
        "shortName": "INFRA",
        "keyStocks": ["LT", "BHARTIARTL", "ADANIPORTS", "ULTRACEMCO", "GRASIM"],
    },
    {
        "index": "NIFTY CONSUMER DURABLES",
        "shortName": "DURABLES",
        "keyStocks": ["TITAN", "HAVELLS", "VOLTAS", "DIXON", "CROMPTON"],
    },
    {
        "index": "NIFTY MEDIA",
        "shortName": "MEDIA",
        "keyStocks": ["ZEEL", "SUNTV", "PVRINOX", "NETWORK18", "NAZARA"],
    },
)


def reset_sector_rotation_cache() -> None:
    """Clear in-memory NSE sector rotation cache (primarily for unit tests)."""
    _SECTOR_CACHE.clear()


def _safe_float(val: Any, default: float = 0.0) -> float:
    try:
        num = float(str(val).replace(",", "").strip())
        return num if num == num else default
    except (TypeError, ValueError):
        return default


def _safe_int(val: Any, default: int = 0) -> int:
    try:
        return int(float(str(val).replace(",", "").strip()))
    except (TypeError, ValueError):
        return default


def _pct_from_base(last_val: float, base_val: float) -> float:
    if last_val > 0 and base_val > 0:
        return round(((last_val - base_val) / base_val) * 100.0, 2)
    return 0.0


def _classify_rotation_quadrant(trend_rs: float, momentum_rs: float) -> str:
    if momentum_rs >= 0 and trend_rs >= 0:
        return "INFLOW_LEADING"
    if momentum_rs >= 0 and trend_rs < 0:
        return "IMPROVING_INFLOW"
    if momentum_rs < 0 and trend_rs >= 0:
        return "WEAKENING_OUTFLOW"
    return "OUTFLOW_LAGGING"


def analyze_all_indices_payload(
    raw_rows: Any,
    timeframe: str = "1D",
) -> dict[str, Any] | None:
    """Transform NSE `/api/allIndices` rows into structured Sector Rotation metrics."""
    if not isinstance(raw_rows, list) or not raw_rows:
        return None

    tf = timeframe.upper() if timeframe.upper() in ("1D", "1W", "1M") else "1D"

    by_index: dict[str, dict[str, Any]] = {}
    for row in raw_rows:
        if not isinstance(row, dict):
            continue
        name = str(row.get("index") or row.get("indexSymbol") or "").strip().upper()
        if name:
            by_index[name] = row

    bench_row = by_index.get("NIFTY 50")
    if not bench_row:
        return None

    bench_last = _safe_float(bench_row.get("last"))
    bench_1d = round(_safe_float(bench_row.get("percentChange")), 2)
    bench_1w = _pct_from_base(bench_last, _safe_float(bench_row.get("oneWeekAgoVal")))
    bench_1m = round(
        _safe_float(bench_row.get("perChange30d"))
        or _pct_from_base(bench_last, _safe_float(bench_row.get("oneMonthAgoVal"))),
        2,
    )
    bench_1y = round(_safe_float(bench_row.get("perChange365d")), 2)

    sectors: list[dict[str, Any]] = []
    for meta in PRIMARY_NSE_SECTORS:
        candidates = [meta["index"], *(meta.get("aliases") or ())]
        row = None
        matched_name = meta["index"]
        for cname in candidates:
            if cname.upper() in by_index:
                row = by_index[cname.upper()]
                matched_name = cname.upper()
                break
        if not row:
            continue

        last = _safe_float(row.get("last"))
        if last <= 0:
            continue

        pct_1d = round(_safe_float(row.get("percentChange")), 2)
        pct_1w = _pct_from_base(last, _safe_float(row.get("oneWeekAgoVal")))
        pct_1m_raw = row.get("perChange30d")
        pct_1m = round(
            _safe_float(pct_1m_raw)
            if pct_1m_raw not in (None, "", "-")
            else _pct_from_base(last, _safe_float(row.get("oneMonthAgoVal"))),
            2,
        )
        pct_1y = round(_safe_float(row.get("perChange365d")), 2)

        rs_1d = round(pct_1d - bench_1d, 2)
        rs_1w = round(pct_1w - bench_1w, 2)
        rs_1m = round(pct_1m - bench_1m, 2)

        advances = _safe_int(row.get("advances"))
        declines = _safe_int(row.get("declines"))
        unchanged = _safe_int(row.get("unchanged"))
        total_constituents = advances + declines
        breadth_pct = (
            round((advances / total_constituents) * 100.0, 1) if total_constituents > 0 else 50.0
        )

        # RRG axes based on selected timeframe:
        # 1D: X = Weekly Trend RS vs NIFTY, Y = Intraday Momentum RS vs NIFTY
        # 1W: X = Monthly Trend RS vs NIFTY, Y = Weekly Momentum RS vs NIFTY
        # 1M: X = Monthly RS vs NIFTY, Y = Short-Term Acceleration vs Monthly Pace
        if tf == "1D":
            trend_rs = rs_1w
            momentum_rs = rs_1d
            active_pct = pct_1d
            active_rs = rs_1d
        elif tf == "1W":
            trend_rs = rs_1m
            momentum_rs = rs_1w
            active_pct = pct_1w
            active_rs = rs_1w
        else:
            trend_rs = rs_1m
            momentum_rs = round(rs_1w - (rs_1m / 4.0), 2)
            active_pct = pct_1m
            active_rs = rs_1m

        quadrant = _classify_rotation_quadrant(trend_rs, momentum_rs)
        breadth_contrib = (breadth_pct - 50.0) * 0.35
        flow_score = round(max(-100.0, min(100.0, momentum_rs * 18.0 + trend_rs * 6.0 + breadth_contrib)), 1)

        year_high = _safe_float(row.get("yearHigh"))
        dist_52w = (
            round(((last - year_high) / year_high) * 100.0, 2) if year_high > 0 else 0.0
        )

        sectors.append(
            {
                "index": matched_name,
                "shortName": meta["shortName"],
                "last": round(last, 2),
                "pct1d": pct_1d,
                "pct1w": pct_1w,
                "pct1m": pct_1m,
                "pct1y": pct_1y,
                "activePct": active_pct,
                "rs1d": rs_1d,
                "rs1w": rs_1w,
                "rs1m": rs_1m,
                "activeRs": active_rs,
                "trendRs": round(trend_rs, 2),
                "momentumRs": round(momentum_rs, 2),
                "advances": advances,
                "declines": declines,
                "unchanged": unchanged,
                "breadthPct": breadth_pct,
                "dist52wHighPct": dist_52w,
                "pe": round(_safe_float(row.get("pe")), 2),
                "pb": round(_safe_float(row.get("pb")), 2),
                "quadrant": quadrant,
                "flowDirection": "INFLOW"
                if quadrant in ("INFLOW_LEADING", "IMPROVING_INFLOW")
                else "OUTFLOW",
                "flowScore": flow_score,
                "keyStocks": list(meta["keyStocks"]),
            }
        )

    sectors.sort(key=lambda s: (s["flowScore"], s["activeRs"]), reverse=True)

    inflow_list = [s for s in sectors if s["flowDirection"] == "INFLOW"]
    outflow_list = sorted(
        [s for s in sectors if s["flowDirection"] == "OUTFLOW"],
        key=lambda s: (s["flowScore"], s["activeRs"]),
    )

    vix_row = by_index.get("INDIA VIX")
    vix_last = _safe_float(vix_row.get("last")) if vix_row else 0.0
    india_vix = (
        {
            "last": round(vix_last, 2),
            "pct1d": round(_safe_float(vix_row.get("percentChange")), 2),
        }
        if vix_row and vix_last > 0
        else None
    )

    return {
        "timeframe": tf,
        "indiaVix": india_vix,
        "benchmark": {
            "index": "NIFTY 50",
            "last": round(bench_last, 2),
            "pct1d": bench_1d,
            "pct1w": bench_1w,
            "pct1m": bench_1m,
            "pct1y": bench_1y,
            "advances": _safe_int(bench_row.get("advances")),
            "declines": _safe_int(bench_row.get("declines")),
        },
        "summary": {
            "totalSectors": len(sectors),
            "inflowCount": len(inflow_list),
            "outflowCount": len(outflow_list),
            "topInflowSector": inflow_list[0]["shortName"] if inflow_list else (sectors[0]["shortName"] if sectors else None),
            "topOutflowSector": outflow_list[0]["shortName"] if outflow_list else (sectors[-1]["shortName"] if sectors else None),
        },
        "sectors": sectors,
        "dataProvenance": "EXCHANGE_REAL",
        "statusReason": None,
        "updatedAtMs": int(time.time() * 1000),
        "cached": False,
    }


async def _fetch_live_all_indices() -> list[dict[str, Any]] | None:
    headers = {
        **_NSE_HEADERS,
        "Referer": NSE_SECTOR_WARMUP_URL,
    }
    try:
        async with httpx.AsyncClient(headers=headers, timeout=12.0, follow_redirects=True) as client:
            await client.get(NSE_SECTOR_WARMUP_URL)
            resp = await client.get(NSE_ALL_INDICES_URL)
            if resp.status_code == 200:
                payload = resp.json()
                rows = payload.get("data") if isinstance(payload, dict) else None
                if isinstance(rows, list) and rows:
                    return rows
            log_event(
                "WARNING",
                "scanner.sector_rotation",
                "nse_all_indices_http_error",
                {"status": resp.status_code},
            )
    except Exception as exc:
        log_event(
            "WARNING",
            "scanner.sector_rotation",
            "nse_all_indices_exception",
            {"error": str(exc)},
        )
    return None


async def fetch_nse_sector_rotation(
    timeframe: str = "1D",
    refresh: bool = False,
    db: Any = None,
) -> dict[str, Any]:
    """Fetch live NSE sectoral indices & compute rotation relative to NIFTY 50."""
    tf = timeframe.upper() if str(timeframe).upper() in ("1D", "1W", "1M") else "1D"

    cached = _SECTOR_CACHE.get(tf)
    if not refresh and cached and (time.monotonic() - cached[0]) < _CACHE_TTL_SEC:
        return {**cached[1], "cached": True}

    raw_rows = await _fetch_live_all_indices()
    if raw_rows:
        analyzed = analyze_all_indices_payload(raw_rows, timeframe=tf)
        if analyzed:
            if db is not None:
                try:
                    await db.upsert_setting(
                        SQLITE_SECTOR_SETTING_KEY,
                        {"rawRows": raw_rows, "updatedAtMs": analyzed["updatedAtMs"]},
                        category="scanner",
                    )
                except Exception as exc:
                    log_event(
                        "WARNING",
                        "scanner.sector_rotation",
                        "sqlite_save_failed",
                        {"error": str(exc)},
                    )
            _SECTOR_CACHE[tf] = (time.monotonic(), analyzed)
            return analyzed

    # Fallback to last persisted SQLite snapshot if NSE temporarily rate-limited
    if db is not None:
        try:
            saved = await db.get_setting(SQLITE_SECTOR_SETTING_KEY)
            if saved and isinstance(saved.get("value"), dict):
                saved_rows = saved["value"].get("rawRows")
                analyzed = analyze_all_indices_payload(saved_rows, timeframe=tf)
                if analyzed:
                    analyzed["statusReason"] = (
                        "Showing last saved NSE sectoral snapshot (live feed temporarily unavailable)."
                    )
                    analyzed["cached"] = True
                    return analyzed
        except Exception:
            pass

    return {
        "timeframe": tf,
        "indiaVix": None,
        "benchmark": {
            "index": "NIFTY 50",
            "last": 0,
            "pct1d": 0,
            "pct1w": 0,
            "pct1m": 0,
            "pct1y": 0,
            "advances": 0,
            "declines": 0,
        },
        "summary": {
            "totalSectors": 0,
            "inflowCount": 0,
            "outflowCount": 0,
            "topInflowSector": None,
            "topOutflowSector": None,
        },
        "sectors": [],
        "dataProvenance": "EXCHANGE_REAL",
        "statusReason": "Unable to load NSE Sector Rotation data right now.",
        "updatedAtMs": int(time.time() * 1000),
        "cached": False,
    }
