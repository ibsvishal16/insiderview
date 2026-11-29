"""Live NSE F&O Positional Buildup & Short-Covering Scanner.

Combines:
1. Full NSE UDiFF F&O Bhavcopy (`BhavCopy_NSE_FO_0_0_0_{YYYYMMDD}_F_0000.csv.zip`) for all ~210+
   F&O stocks & indices: computes aggregate Futures OI, OI Change %, nearest-expiry Futures
   Price Change %, Options Put/Call Ratio (PCR), and classifies each script into:
   - LONG_BUILDUP    (Price ↑ + OI ↑)
   - SHORT_COVERING  (Price ↑ + OI ↓)
   - SHORT_BUILDUP   (Price ↓ + OI ↑)
   - LONG_UNWINDING  (Price ↓ + OI ↓)
2. Multi-day positional window (`1D` or `5D`) persisted in SQLite `settings`
   (`scanner:nse_fo_buildup_history`), plus live intraday OI spurts
   (`/api/live-analysis-oi-spurts-underlyings`) overlay.
"""

from __future__ import annotations

import asyncio
import csv
import io
import time
import zipfile
from datetime import date, datetime, timedelta
from typing import Any

import httpx

from app.diagnostics import log_event
from app.market_data.options.adapters.nse import _NSE_HEADERS

NSE_FO_BHAVCOPY_ZIP_URL = (
    "https://nsearchives.nseindia.com/content/fo/BhavCopy_NSE_FO_0_0_0_{yyyymmdd}_F_0000.csv.zip"
)
NSE_LIVE_OI_SPURTS_URL = "https://www.nseindia.com/api/live-analysis-oi-spurts-underlyings"
SQLITE_FO_BUILDUP_KEY = "scanner:nse_fo_buildup_history"

_MAX_STORED_DAYS = 10
_CACHE_TTL_SEC = 180.0
_FO_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}


def reset_fo_buildup_cache() -> None:
    """Clear in-memory F&O buildup cache (primarily for unit tests)."""
    _FO_CACHE.clear()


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


def classify_buildup_bucket(price_chg_pct: float, oi_chg_pct: float) -> str:
    """Classify price + OI movement into canonical derivatives buildup bucket."""
    if price_chg_pct >= 0 and oi_chg_pct >= 0:
        return "LONG_BUILDUP"
    if price_chg_pct >= 0 and oi_chg_pct < 0:
        return "SHORT_COVERING"
    if price_chg_pct < 0 and oi_chg_pct >= 0:
        return "SHORT_BUILDUP"
    return "LONG_UNWINDING"


def parse_udiff_fo_bhavcopy_csv(csv_text: str) -> dict[str, dict[str, Any]] | None:
    """Aggregate UDiFF NSE F&O Bhavcopy CSV into per-symbol Futures OI/Price + Option PCR."""
    if not csv_text or "FinInstrmTp" not in csv_text or "TckrSymb" not in csv_text:
        return None

    reader = csv.DictReader(io.StringIO(csv_text))
    if not reader.fieldnames:
        return None
    reader.fieldnames = [f.strip() if f else "" for f in reader.fieldnames]

    fut_map: dict[str, dict[str, Any]] = {}
    opt_oi_map: dict[str, dict[str, int]] = {}

    for raw_row in reader:
        tp = (raw_row.get("FinInstrmTp") or "").strip().upper()
        sym = (raw_row.get("TckrSymb") or "").strip().upper()
        if not sym or tp not in ("IDF", "STF", "IDO", "STO"):
            continue

        if tp in ("IDF", "STF"):
            oi = _safe_int(raw_row.get("OpnIntrst"))
            oi_chg = _safe_int(raw_row.get("ChngInOpnIntrst"))
            vol = _safe_int(raw_row.get("TtlTradgVol"))
            trf_val = _safe_float(raw_row.get("TtlTrfVal"))
            expiry = (raw_row.get("XpryDt") or "").strip()
            cls_price = _safe_float(raw_row.get("ClsPric"))
            prev_cls = _safe_float(raw_row.get("PrvsClsgPric"))
            und_price = _safe_float(raw_row.get("UndrlygPric"))

            entry = fut_map.get(sym)
            if entry is None:
                entry = {
                    "symbol": sym,
                    "instrumentType": "INDEX" if tp == "IDF" else "STOCK",
                    "nearestExpiry": expiry or "9999-99-99",
                    "futClose": cls_price,
                    "prevFutClose": prev_cls,
                    "spotPrice": und_price if und_price > 0 else cls_price,
                    "totalFutOi": 0,
                    "futOiChg": 0,
                    "futVolume": 0,
                    "futTurnoverVal": 0.0,
                }
                fut_map[sym] = entry
            elif expiry and expiry < entry["nearestExpiry"] and cls_price > 0:
                entry["nearestExpiry"] = expiry
                entry["futClose"] = cls_price
                entry["prevFutClose"] = prev_cls
                if und_price > 0:
                    entry["spotPrice"] = und_price

            entry["totalFutOi"] += oi
            entry["futOiChg"] += oi_chg
            entry["futVolume"] += vol
            entry["futTurnoverVal"] += trf_val
        else:
            opt_tp = (raw_row.get("OptnTp") or "").strip().upper()
            if opt_tp not in ("CE", "PE"):
                continue
            oi = _safe_int(raw_row.get("OpnIntrst"))
            bucket = opt_oi_map.setdefault(sym, {"CE": 0, "PE": 0})
            bucket[opt_tp] += oi

    if not fut_map:
        return None

    result: dict[str, dict[str, Any]] = {}
    for sym, data in fut_map.items():
        fut_cls = float(data["futClose"])
        prev_cls = float(data["prevFutClose"])
        price_chg_pct = (
            round(((fut_cls - prev_cls) / prev_cls) * 100.0, 2)
            if fut_cls > 0 and prev_cls > 0
            else 0.0
        )
        total_oi = int(data["totalFutOi"])
        oi_chg = int(data["futOiChg"])
        prev_oi = total_oi - oi_chg
        oi_chg_pct = round((oi_chg / prev_oi) * 100.0, 2) if prev_oi > 0 else 0.0

        opt_stats = opt_oi_map.get(sym) or {"CE": 0, "PE": 0}
        pcr_oi = round(opt_stats["PE"] / opt_stats["CE"], 2) if opt_stats["CE"] > 0 else 0.0

        result[sym] = {
            "symbol": sym,
            "instrumentType": data["instrumentType"],
            "spotPrice": round(float(data["spotPrice"]), 2),
            "futClose": round(fut_cls, 2),
            "priceChg1dPct": price_chg_pct,
            "totalFutOi": total_oi,
            "futOiChg1d": oi_chg,
            "oiChg1dPct": oi_chg_pct,
            "futTurnoverCr": round(float(data["futTurnoverVal"]) / 1e7, 2),
            "pcrOi": pcr_oi,
        }

    return result


async def _fetch_bhavcopy_day(
    client: httpx.AsyncClient,
    target_date: date,
    sem: asyncio.Semaphore,
) -> tuple[str, dict[str, dict[str, Any]] | None]:
    iso = target_date.isoformat()
    url = NSE_FO_BHAVCOPY_ZIP_URL.format(yyyymmdd=target_date.strftime("%Y%m%d"))
    async with sem:
        try:
            resp = await client.get(url)
            if resp.status_code == 200 and len(resp.content) > 200:
                zf = zipfile.ZipFile(io.BytesIO(resp.content))
                names = zf.namelist()
                if names:
                    csv_text = zf.read(names[0]).decode("utf-8", errors="replace")
                    parsed = parse_udiff_fo_bhavcopy_csv(csv_text)
                    return iso, parsed
        except Exception:
            pass
    return iso, None


async def _fetch_live_oi_spurts(client: httpx.AsyncClient) -> dict[str, dict[str, Any]]:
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


def build_fo_buildup_response(
    stored_days: dict[str, dict[str, dict[str, Any]]],
    horizon: str = "1D",
    bucket_filter: str = "ALL",
    scope: str = "ALL",
    live_spurts: dict[str, dict[str, Any]] | None = None,
    status_reason: str | None = None,
) -> dict[str, Any]:
    """Build sorted F&O Buildup scan payload from stored Bhavcopy daily snapshots."""
    hz = "5D" if str(horizon).upper() == "5D" else "1D"
    bf = str(bucket_filter or "ALL").upper()
    sc = str(scope or "ALL").upper()

    sorted_dates = sorted(stored_days.keys())
    if not sorted_dates:
        return {
            "horizon": hz,
            "bucketFilter": bf,
            "scope": sc,
            "tradeDate": None,
            "baseDate": None,
            "summary": {
                "totalCount": 0,
                "longBuildupCount": 0,
                "shortCoveringCount": 0,
                "shortBuildupCount": 0,
                "longUnwindingCount": 0,
            },
            "items": [],
            "dataProvenance": "EXCHANGE_REAL",
            "statusReason": status_reason or "No NSE F&O Bhavcopy session available yet.",
            "updatedAtMs": int(time.time() * 1000),
        }

    latest_date = sorted_dates[-1]
    latest_map = stored_days[latest_date]
    base_date = sorted_dates[max(0, len(sorted_dates) - 5)] if hz == "5D" and len(sorted_dates) >= 2 else latest_date
    base_map = stored_days.get(base_date, {}) if hz == "5D" and base_date != latest_date else {}

    counts = {
        "LONG_BUILDUP": 0,
        "SHORT_COVERING": 0,
        "SHORT_BUILDUP": 0,
        "LONG_UNWINDING": 0,
    }

    items: list[dict[str, Any]] = []
    spurts = live_spurts or {}

    for sym, cur in latest_map.items():
        inst_type = str(cur.get("instrumentType") or "STOCK")
        if sc == "STOCKS" and inst_type != "STOCK":
            continue
        if sc == "INDICES" and inst_type != "INDEX":
            continue

        if hz == "5D" and sym in base_map:
            prev_row = base_map[sym]
            base_px = float(prev_row.get("futClose") or 0)
            cur_px = float(cur.get("futClose") or 0)
            price_chg = round(((cur_px - base_px) / base_px) * 100.0, 2) if base_px > 0 and cur_px > 0 else float(cur.get("priceChg1dPct") or 0)
            base_oi = int(prev_row.get("totalFutOi") or 0)
            cur_oi = int(cur.get("totalFutOi") or 0)
            oi_chg_abs = cur_oi - base_oi
            oi_chg_pct = round((oi_chg_abs / base_oi) * 100.0, 2) if base_oi > 0 else float(cur.get("oiChg1dPct") or 0)
        else:
            price_chg = float(cur.get("priceChg1dPct") or 0.0)
            oi_chg_abs = int(cur.get("futOiChg1d") or 0)
            oi_chg_pct = float(cur.get("oiChg1dPct") or 0.0)

        bucket = classify_buildup_bucket(price_chg, oi_chg_pct)
        counts[bucket] += 1

        if bf != "ALL" and bucket != bf:
            continue

        conviction = round(abs(price_chg) * 6.0 + abs(oi_chg_pct) * 2.5, 1)
        spurt_info = spurts.get(sym)

        items.append(
            {
                "symbol": sym,
                "instrumentType": inst_type,
                "spotPrice": float(cur.get("spotPrice") or 0.0),
                "futClose": float(cur.get("futClose") or 0.0),
                "priceChgPct": price_chg,
                "totalFutOi": int(cur.get("totalFutOi") or 0),
                "futOiChg": oi_chg_abs,
                "oiChgPct": oi_chg_pct,
                "futTurnoverCr": float(cur.get("futTurnoverCr") or 0.0),
                "pcrOi": float(cur.get("pcrOi") or 0.0),
                "buildupType": bucket,
                "convictionScore": conviction,
                "liveOiSpurtPct": spurt_info["liveOiPct"] if spurt_info else None,
            }
        )

    items.sort(key=lambda r: (r["convictionScore"], r["futTurnoverCr"]), reverse=True)

    return {
        "horizon": hz,
        "bucketFilter": bf,
        "scope": sc,
        "tradeDate": latest_date,
        "baseDate": base_date if hz == "5D" and base_date != latest_date else None,
        "summary": {
            "totalCount": sum(counts.values()),
            "longBuildupCount": counts["LONG_BUILDUP"],
            "shortCoveringCount": counts["SHORT_COVERING"],
            "shortBuildupCount": counts["SHORT_BUILDUP"],
            "longUnwindingCount": counts["LONG_UNWINDING"],
        },
        "items": items[:150],
        "dataProvenance": "EXCHANGE_REAL",
        "statusReason": status_reason,
        "updatedAtMs": int(time.time() * 1000),
    }


async def fetch_nse_fo_buildup_scan(
    horizon: str = "1D",
    bucket_filter: str = "ALL",
    scope: str = "ALL",
    refresh: bool = False,
    db: Any = None,
) -> dict[str, Any]:
    """Fetch & cache NSE F&O Bhavcopy positional buildup scan across 1D/5D horizons."""
    hz = "5D" if str(horizon).upper() == "5D" else "1D"
    cache_key = f"{hz}:{bucket_filter.upper()}:{scope.upper()}"
    cached = _FO_CACHE.get(cache_key)
    if not refresh and cached and (time.monotonic() - cached[0]) < _CACHE_TTL_SEC:
        return {**cached[1], "cached": True}

    stored_days: dict[str, dict[str, dict[str, Any]]] = {}
    if db is not None:
        try:
            saved = await db.get_setting(SQLITE_FO_BUILDUP_KEY)
            if saved and isinstance(saved.get("value"), dict):
                raw_days = saved["value"].get("days")
                if isinstance(raw_days, dict):
                    stored_days = {
                        str(k): dict(v)
                        for k, v in raw_days.items()
                        if isinstance(v, dict)
                    }
        except Exception as exc:
            log_event("WARNING", "scanner.fo_buildup", "sqlite_load_failed", {"error": str(exc)})

    today = date.today()
    weekdays: list[date] = []
    for off in range(0, 16):
        d = today - timedelta(days=off)
        if d.weekday() < 5:
            weekdays.append(d)

    needed_target_days = 6 if hz == "5D" else 2
    existing_recent = [d for d in weekdays if d.isoformat() in stored_days]
    dates_to_fetch = [d for d in weekdays if d.isoformat() not in stored_days][:needed_target_days]
    if refresh and weekdays and weekdays[0] not in dates_to_fetch:
        dates_to_fetch.insert(0, weekdays[0])

    # Avoid downloading if we already have at least 5 recent trading sessions and not refreshing
    if len(existing_recent) >= 5 and not refresh:
        dates_to_fetch = []

    live_spurts: dict[str, dict[str, Any]] = {}
    status_reason: str | None = None

    if dates_to_fetch or refresh:
        headers = {
            **_NSE_HEADERS,
            "Referer": "https://www.nseindia.com/all-reports-derivatives",
        }
        try:
            async with httpx.AsyncClient(headers=headers, timeout=18.0, follow_redirects=True) as client:
                sem = asyncio.Semaphore(3)
                bhav_tasks = [
                    asyncio.create_task(_fetch_bhavcopy_day(client, d, sem))
                    for d in dates_to_fetch
                ]
                spurt_task = asyncio.create_task(_fetch_live_oi_spurts(client))
                bhav_results = await asyncio.gather(*bhav_tasks)
                live_spurts = await spurt_task

                for d_iso, parsed in bhav_results:
                    if parsed:
                        stored_days[d_iso] = parsed
        except Exception as exc:
            status_reason = "Showing cached F&O buildup data (live NSE refresh unavailable)."
            log_event("WARNING", "scanner.fo_buildup", "live_fetch_failed", {"error": str(exc)})

    sorted_keys = sorted(stored_days.keys())
    if len(sorted_keys) > _MAX_STORED_DAYS:
        sorted_keys = sorted_keys[-_MAX_STORED_DAYS:]
        stored_days = {k: stored_days[k] for k in sorted_keys}

    if db is not None and stored_days and dates_to_fetch:
        try:
            await db.upsert_setting(
                SQLITE_FO_BUILDUP_KEY,
                {"days": stored_days},
                category="scanner",
            )
        except Exception as exc:
            log_event("WARNING", "scanner.fo_buildup", "sqlite_save_failed", {"error": str(exc)})

    resp = build_fo_buildup_response(
        stored_days=stored_days,
        horizon=hz,
        bucket_filter=bucket_filter,
        scope=scope,
        live_spurts=live_spurts,
        status_reason=status_reason,
    )
    resp["cached"] = False
    if resp["items"] or resp["tradeDate"]:
        _FO_CACHE[cache_key] = (time.monotonic(), resp)
    return resp
