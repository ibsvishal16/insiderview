"""Live NSE High Delivery % & Volume Accumulation Scanner.

Queries NSE security-wise full Bhavcopy + Deliverable Data (`sec_bhavdata_full_{DDMMYYYY}.csv`)
across the latest + up to 5 prior trading days (persisted in SQLite `settings` table
`scanner:nse_delivery_history` so past days never re-download).

Computes for every liquid NSE EQ stock:
- Delivery % (`DELIV_PER`) & Delivery Delta vs 5-day average
- Volume Spike Ratio (`TTL_TRD_QNTY / 5D Avg Traded Qty`)
- Delivery Value in ₹ Cr (`DELIV_QTY * CLOSE_PRICE / 1e7`)
- F&O eligibility tag (cross-referenced against bundled NSE F&O master)
- Institutional Signal (`STRONG_ACCUMULATION`, `HIGH_DELIVERY`, `DISTRIBUTION`, `NORMAL`)
"""

from __future__ import annotations

import asyncio
import csv
import io
import time
from datetime import date, timedelta
from typing import Any

import httpx

from app.diagnostics import log_event
from app.market_data.fyers.nse_fo_master_data import load_bundled_nse_fo_futures
from app.market_data.options.adapters.nse import _NSE_HEADERS

NSE_SEC_BHAVDATA_URL = (
    "https://nsearchives.nseindia.com/products/content/sec_bhavdata_full_{ddmmyyyy}.csv"
)
SQLITE_DELIVERY_KEY = "scanner:nse_delivery_history"

_MAX_STORED_DAYS = 8
_CACHE_TTL_SEC = 180.0
_DELIVERY_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_FO_SYMBOL_SET: set[str] | None = None


def reset_delivery_scanner_cache() -> None:
    """Clear in-memory delivery scanner cache (primarily for unit tests)."""
    _DELIVERY_CACHE.clear()


def _get_fo_symbol_set() -> set[str]:
    global _FO_SYMBOL_SET
    if _FO_SYMBOL_SET is None:
        try:
            _FO_SYMBOL_SET = {str(item[2]).strip().upper() for item in load_bundled_nse_fo_futures()}
        except Exception:
            _FO_SYMBOL_SET = set()
    return _FO_SYMBOL_SET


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


def parse_sec_bhavdata_full_csv(csv_text: str) -> dict[str, dict[str, Any]] | None:
    """Parse NSE `sec_bhavdata_full_DDMMYYYY.csv` for liquid EQ stocks with valid delivery %."""
    if not csv_text or "DELIV_PER" not in csv_text or "SYMBOL" not in csv_text:
        return None

    reader = csv.DictReader(io.StringIO(csv_text))
    if not reader.fieldnames:
        return None
    reader.fieldnames = [f.strip() if f else "" for f in reader.fieldnames]

    fo_symbols = _get_fo_symbol_set()
    rows_by_sym: dict[str, dict[str, Any]] = {}

    for raw_row in reader:
        row = {(k or "").strip(): (v or "").strip() for k, v in raw_row.items()}
        if row.get("SERIES", "").upper() != "EQ":
            continue
        sym = row.get("SYMBOL", "").upper()
        if not sym:
            continue

        deliv_pct = _safe_float(row.get("DELIV_PER"), -1.0)
        deliv_qty = _safe_int(row.get("DELIV_QTY"), -1)
        traded_qty = _safe_int(row.get("TTL_TRD_QNTY"), 0)
        close_px = _safe_float(row.get("CLOSE_PRICE"), 0.0)
        prev_px = _safe_float(row.get("PREV_CLOSE"), 0.0)
        turnover_lacs = _safe_float(row.get("TURNOVER_LACS"), 0.0)

        if deliv_pct < 0 or deliv_qty < 0 or traded_qty <= 0 or close_px <= 0:
            continue

        # Keep liquid stocks >= ₹1 Cr daily turnover or all F&O stocks
        is_fo = sym in fo_symbols
        if not is_fo and turnover_lacs < 100.0:
            continue

        pct_chg = (
            round(((close_px - prev_px) / prev_px) * 100.0, 2) if prev_px > 0 else 0.0
        )
        deliv_val_cr = round((deliv_qty * close_px) / 1e7, 2)

        rows_by_sym[sym] = {
            "symbol": sym,
            "isFo": is_fo,
            "closePrice": round(close_px, 2),
            "priceChgPct": pct_chg,
            "tradedQty": traded_qty,
            "delivQty": deliv_qty,
            "delivPct": round(deliv_pct, 2),
            "turnoverCr": round(turnover_lacs / 100.0, 2),
            "delivValueCr": deliv_val_cr,
        }

    return rows_by_sym if rows_by_sym else None


def classify_delivery_signal(
    deliv_pct: float,
    vol_ratio: float,
    price_chg_pct: float,
) -> str:
    """Classify positional accumulation vs distribution from Delivery %, Vol Spike & Price %."""
    if deliv_pct >= 55.0 and vol_ratio >= 1.5 and price_chg_pct >= -1.0:
        return "STRONG_ACCUMULATION"
    if deliv_pct >= 55.0 and vol_ratio >= 1.5 and price_chg_pct <= -1.5:
        return "DISTRIBUTION"
    if deliv_pct >= 60.0:
        return "HIGH_DELIVERY"
    return "NORMAL"


def build_delivery_scanner_response(
    stored_days: dict[str, dict[str, dict[str, Any]]],
    universe: str = "FO",
    min_deliv_pct: float = 50.0,
    min_vol_ratio: float = 1.0,
    signal_filter: str = "ALL",
    status_reason: str | None = None,
) -> dict[str, Any]:
    """Rank stocks with high institutional delivery % + volume spikes vs prior 5-day avg."""
    univ = "ALL" if str(universe).upper() == "ALL" else "FO"
    sig_flt = str(signal_filter or "ALL").upper()
    sorted_dates = sorted(stored_days.keys())

    if not sorted_dates:
        return {
            "universe": univ,
            "minDelivPct": min_deliv_pct,
            "minVolRatio": min_vol_ratio,
            "signalFilter": sig_flt,
            "tradeDate": None,
            "baselineDays": 0,
            "summary": {
                "scannedCount": 0,
                "matchedCount": 0,
                "strongAccumulationCount": 0,
                "highDeliveryCount": 0,
                "distributionCount": 0,
                "avgDelivPct": 0.0,
            },
            "items": [],
            "dataProvenance": "EXCHANGE_REAL",
            "statusReason": status_reason or "No NSE delivery dataset available right now.",
            "updatedAtMs": int(time.time() * 1000),
        }

    latest_date = sorted_dates[-1]
    latest_map = stored_days[latest_date]
    prior_dates = sorted_dates[:-1][-5:]

    matched_items: list[dict[str, Any]] = []
    strong_count = 0
    high_deliv_count = 0
    dist_count = 0
    scanned_count = 0
    deliv_sum = 0.0

    for sym, cur in latest_map.items():
        is_fo = bool(cur.get("isFo"))
        if univ == "FO" and not is_fo:
            continue
        if univ == "ALL" and not is_fo and float(cur.get("turnoverCr") or 0) < 5.0:
            continue

        scanned_count += 1
        deliv_pct = float(cur.get("delivPct") or 0.0)
        traded_qty = int(cur.get("tradedQty") or 0)
        price_chg = float(cur.get("priceChgPct") or 0.0)

        prev_vols: list[int] = []
        prev_delivs: list[float] = []
        for pd in prior_dates:
            pr = (stored_days.get(pd) or {}).get(sym)
            if pr:
                if int(pr.get("tradedQty") or 0) > 0:
                    prev_vols.append(int(pr["tradedQty"]))
                if float(pr.get("delivPct") or 0) > 0:
                    prev_delivs.append(float(pr["delivPct"]))

        avg_vol = (sum(prev_vols) / len(prev_vols)) if prev_vols else float(traded_qty)
        vol_ratio = round(traded_qty / avg_vol, 2) if avg_vol > 0 else 1.0
        avg_deliv = (sum(prev_delivs) / len(prev_delivs)) if prev_delivs else deliv_pct
        deliv_delta = round(deliv_pct - avg_deliv, 2)

        signal = classify_delivery_signal(deliv_pct, vol_ratio, price_chg)
        if signal == "STRONG_ACCUMULATION":
            strong_count += 1
        elif signal == "HIGH_DELIVERY":
            high_deliv_count += 1
        elif signal == "DISTRIBUTION":
            dist_count += 1

        if deliv_pct < min_deliv_pct or vol_ratio < min_vol_ratio:
            continue
        if sig_flt != "ALL" and signal != sig_flt:
            continue

        deliv_sum += deliv_pct
        score = round(
            min(100.0, max(0.0, deliv_pct * 0.75 + min(vol_ratio, 4.0) * 12.0 + max(deliv_delta, 0.0) * 0.5)),
            1,
        )

        matched_items.append(
            {
                "symbol": sym,
                "isFo": is_fo,
                "closePrice": float(cur.get("closePrice") or 0.0),
                "priceChgPct": price_chg,
                "delivPct": deliv_pct,
                "avg5dDelivPct": round(avg_deliv, 2),
                "delivDeltaPct": deliv_delta,
                "tradedQty": traded_qty,
                "delivQty": int(cur.get("delivQty") or 0),
                "volRatio": vol_ratio,
                "delivValueCr": float(cur.get("delivValueCr") or 0.0),
                "turnoverCr": float(cur.get("turnoverCr") or 0.0),
                "signal": signal,
                "accumulationScore": score,
            }
        )

    matched_items.sort(key=lambda x: (x["accumulationScore"], x["delivValueCr"]), reverse=True)
    matched_count = len(matched_items)

    return {
        "universe": univ,
        "minDelivPct": min_deliv_pct,
        "minVolRatio": min_vol_ratio,
        "signalFilter": sig_flt,
        "tradeDate": latest_date,
        "baselineDays": len(prior_dates),
        "summary": {
            "scannedCount": scanned_count,
            "matchedCount": matched_count,
            "strongAccumulationCount": strong_count,
            "highDeliveryCount": high_deliv_count,
            "distributionCount": dist_count,
            "avgDelivPct": round(deliv_sum / matched_count, 1) if matched_count > 0 else 0.0,
        },
        "items": matched_items[:150],
        "dataProvenance": "EXCHANGE_REAL",
        "statusReason": status_reason,
        "updatedAtMs": int(time.time() * 1000),
    }


async def _fetch_bhav_deliv_day(
    client: httpx.AsyncClient,
    target_date: date,
    sem: asyncio.Semaphore,
) -> tuple[str, dict[str, dict[str, Any]] | None]:
    iso = target_date.isoformat()
    url = NSE_SEC_BHAVDATA_URL.format(ddmmyyyy=target_date.strftime("%d%m%Y"))
    async with sem:
        try:
            resp = await client.get(url)
            if resp.status_code == 200 and "DELIV_PER" in resp.text:
                parsed = parse_sec_bhavdata_full_csv(resp.text)
                return iso, parsed
        except Exception:
            pass
    return iso, None


async def fetch_nse_delivery_scanner(
    universe: str = "FO",
    min_deliv_pct: float = 50.0,
    min_vol_ratio: float = 1.0,
    signal_filter: str = "ALL",
    refresh: bool = False,
    db: Any = None,
) -> dict[str, Any]:
    """Fetch & score NSE stocks by Delivery % + Volume spike vs prior 5 sessions."""
    cache_key = f"{universe.upper()}:{min_deliv_pct:.1f}:{min_vol_ratio:.2f}:{signal_filter.upper()}"
    cached = _DELIVERY_CACHE.get(cache_key)
    if not refresh and cached and (time.monotonic() - cached[0]) < _CACHE_TTL_SEC:
        return {**cached[1], "cached": True}

    stored_days: dict[str, dict[str, dict[str, Any]]] = {}
    if db is not None:
        try:
            saved = await db.get_setting(SQLITE_DELIVERY_KEY)
            if saved and isinstance(saved.get("value"), dict):
                raw_days = saved["value"].get("days")
                if isinstance(raw_days, dict):
                    stored_days = {
                        str(k): dict(v)
                        for k, v in raw_days.items()
                        if isinstance(v, dict)
                    }
        except Exception as exc:
            log_event("WARNING", "scanner.delivery", "sqlite_load_failed", {"error": str(exc)})

    today = date.today()
    weekdays: list[date] = []
    for off in range(0, 15):
        d = today - timedelta(days=off)
        if d.weekday() < 5:
            weekdays.append(d)

    existing_recent = [d for d in weekdays if d.isoformat() in stored_days]
    dates_to_fetch = [d for d in weekdays if d.isoformat() not in stored_days][:6]
    if refresh and weekdays and weekdays[0] not in dates_to_fetch:
        dates_to_fetch.insert(0, weekdays[0])

    if len(existing_recent) >= 6 and not refresh:
        dates_to_fetch = []

    status_reason: str | None = None
    if dates_to_fetch:
        headers = {
            **_NSE_HEADERS,
            "Referer": "https://www.nseindia.com/all-reports",
        }
        try:
            async with httpx.AsyncClient(headers=headers, timeout=16.0, follow_redirects=True) as client:
                sem = asyncio.Semaphore(3)
                results = await asyncio.gather(
                    *[_fetch_bhav_deliv_day(client, d, sem) for d in dates_to_fetch]
                )
                for d_iso, parsed in results:
                    if parsed:
                        stored_days[d_iso] = parsed
        except Exception as exc:
            status_reason = "Showing cached delivery data (live NSE refresh unavailable)."
            log_event("WARNING", "scanner.delivery", "live_fetch_failed", {"error": str(exc)})

    sorted_keys = sorted(stored_days.keys())
    if len(sorted_keys) > _MAX_STORED_DAYS:
        sorted_keys = sorted_keys[-_MAX_STORED_DAYS:]
        stored_days = {k: stored_days[k] for k in sorted_keys}

    if db is not None and stored_days and dates_to_fetch:
        try:
            await db.upsert_setting(
                SQLITE_DELIVERY_KEY,
                {"days": stored_days},
                category="scanner",
            )
        except Exception as exc:
            log_event("WARNING", "scanner.delivery", "sqlite_save_failed", {"error": str(exc)})

    resp = build_delivery_scanner_response(
        stored_days=stored_days,
        universe=universe,
        min_deliv_pct=min_deliv_pct,
        min_vol_ratio=min_vol_ratio,
        signal_filter=signal_filter,
        status_reason=status_reason,
    )
    resp["cached"] = False
    if resp["items"] or resp["tradeDate"]:
        _DELIVERY_CACHE[cache_key] = (time.monotonic(), resp)
    return resp
