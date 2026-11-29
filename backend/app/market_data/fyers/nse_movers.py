"""Live NSE India Top Gainers & Losers Fetcher.

Queries NSE India's public market-variations feed (`/api/live-analysis-variations`)
with session cookie warmup and a bounded 15-second in-memory cache.
Strictly adheres to real-exchange-data standards (no fabricated prices).
"""

from __future__ import annotations

import asyncio
import time
from typing import Any

import httpx

from app.diagnostics import log_event
from app.market_data.options.adapters.nse import _NSE_HEADERS

NSE_MOVERS_GAINERS_URL = "https://www.nseindia.com/api/live-analysis-variations?index=gainers"
NSE_MOVERS_LOSERS_URL = "https://www.nseindia.com/api/live-analysis-variations?index=loosers"
NSE_WARMUP_URL = "https://www.nseindia.com/option-chain"

VALID_MOVER_UNIVERSES: tuple[str, ...] = (
    "NIFTY",
    "FOSec",
    "BANKNIFTY",
    "NIFTYNEXT50",
    "allSec",
)

_MOVERS_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_CACHE_TTL_SEC = 15.0


def reset_nse_movers_cache() -> None:
    """Clear in-memory NSE movers cache (primarily for tests)."""
    _MOVERS_CACHE.clear()


def _safe_float(val: Any, default: float = 0.0) -> float:
    try:
        num = float(val)
        return num if num == num else default
    except (TypeError, ValueError):
        return default


def _normalize_mover_row(raw: dict[str, Any]) -> dict[str, Any] | None:
    symbol = str(raw.get("symbol") or "").strip().upper()
    if not symbol:
        return None
    ltp = _safe_float(raw.get("ltp"), 0.0)
    if ltp <= 0:
        return None
    prev_price = _safe_float(raw.get("prev_price"), ltp)
    open_price = _safe_float(raw.get("open_price"), ltp)
    high_price = _safe_float(raw.get("high_price"), ltp)
    low_price = _safe_float(raw.get("low_price"), ltp)
    per_change = _safe_float(raw.get("perChange"), _safe_float(raw.get("net_price"), 0.0))
    change_abs = round(ltp - prev_price, 2) if prev_price > 0 else 0.0

    return {
        "symbol": symbol,
        "series": str(raw.get("series") or "EQ"),
        "ltp": round(ltp, 2),
        "prevPrice": round(prev_price, 2),
        "openPrice": round(open_price, 2),
        "highPrice": round(high_price, 2),
        "lowPrice": round(low_price, 2),
        "changeAbs": change_abs,
        "perChange": round(per_change, 2),
        "tradeQuantity": str(raw.get("trade_quantity") or "--"),
        "turnover": str(raw.get("turnover") or "--"),
        "nearWKH": _safe_float(raw.get("nearWKH"), 0.0),
        "nearWKL": _safe_float(raw.get("nearWKL"), 0.0),
    }


def _extract_universe_rows(payload: Any, universe: str) -> list[dict[str, Any]]:
    if not isinstance(payload, dict):
        return []
    bucket = payload.get(universe)
    if not isinstance(bucket, dict):
        return []
    raw_rows = bucket.get("data")
    if not isinstance(raw_rows, list):
        return []
    normalized: list[dict[str, Any]] = []
    for item in raw_rows:
        if isinstance(item, dict):
            row = _normalize_mover_row(item)
            if row is not None:
                normalized.append(row)
    return normalized


async def fetch_nse_top_movers(
    *,
    universe: str = "NIFTY",
    limit: int = 10,
    client: httpx.AsyncClient | None = None,
) -> dict[str, Any]:
    """Fetch Top N NSE Gainers & Losers for a supported universe (`NIFTY`, `FOSec`, `BANKNIFTY`, etc.)."""
    clean_universe = universe if universe in VALID_MOVER_UNIVERSES else "NIFTY"
    safe_limit = max(1, min(20, int(limit)))
    cache_key = f"{clean_universe}:{safe_limit}"
    now = time.monotonic()

    if client is None:
        cached = _MOVERS_CACHE.get(cache_key)
        if cached and (now - cached[0]) < _CACHE_TTL_SEC:
            return cached[1]

    owns_client = client is None
    http = client or httpx.AsyncClient(
        headers=_NSE_HEADERS,
        timeout=10.0,
        follow_redirects=True,
    )

    try:
        try:
            await http.get(NSE_WARMUP_URL)
        except Exception:
            # Proceed if direct endpoint still answers or inside mocked test transport
            pass

        gainers_resp, losers_resp = await asyncio.gather(
            http.get(NSE_MOVERS_GAINERS_URL),
            http.get(NSE_MOVERS_LOSERS_URL),
        )
        gainers_resp.raise_for_status()
        losers_resp.raise_for_status()

        gainers_rows = _extract_universe_rows(gainers_resp.json(), clean_universe)
        losers_rows = _extract_universe_rows(losers_resp.json(), clean_universe)

        gainers_rows.sort(key=lambda r: float(r["perChange"]), reverse=True)
        losers_rows.sort(key=lambda r: float(r["perChange"]))

        result = {
            "universe": clean_universe,
            "limit": safe_limit,
            "gainers": gainers_rows[:safe_limit],
            "losers": losers_rows[:safe_limit],
            "status": "LIVE",
            "source": "NSE_PUBLIC_LIVE",
            "updatedAtMs": int(time.time() * 1000),
            "error": None,
        }
        if owns_client:
            _MOVERS_CACHE[cache_key] = (now, result)
        return result
    except Exception as exc:
        log_event(
            "nse_movers_fetch_error",
            f"Failed to fetch NSE movers for {clean_universe}: {exc}",
            level=30,
        )
        return {
            "universe": clean_universe,
            "limit": safe_limit,
            "gainers": [],
            "losers": [],
            "status": "UNAVAILABLE",
            "source": "NSE_PUBLIC_LIVE",
            "updatedAtMs": int(time.time() * 1000),
            "error": f"Unable to fetch NSE Top Movers: {exc}",
        }
    finally:
        if owns_client:
            await http.aclose()
