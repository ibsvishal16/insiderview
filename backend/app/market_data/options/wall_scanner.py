"""Multi-Instrument Option Chain OI Support/Resistance & GEX Wall Scanner.

Concurrently scans genuine NSE & Crypto (BTC/ETH/SOL) option chains to locate
underlyings trading at or near their OI Support (Put Wall), OI Resistance (Call Wall),
GEX Put Wall, and GEX Call Wall levels.
"""

from __future__ import annotations

import asyncio
import time
from typing import Any

from app.diagnostics import log_event
from app.market_data.options.engine import fetch_options_chain

NSE_WALL_SCAN_UNIVERSE: tuple[str, ...] = (
    "NIFTY",
    "BANKNIFTY",
    "FINNIFTY",
    "MIDCPNIFTY",
    "RELIANCE",
    "TCS",
    "HDFCBANK",
    "ICICIBANK",
    "INFY",
    "SBIN",
    "BHARTIARTL",
    "ITC",
    "TATAMOTORS",
    "MARUTI",
    "BAJFINANCE",
    "LT",
)

CRYPTO_WALL_SCAN_UNIVERSE: tuple[str, ...] = (
    "BTC",
    "ETH",
    "SOL",
)

WALL_TYPE_ORDER: tuple[str, ...] = (
    "OI_SUPPORT",
    "OI_RESISTANCE",
    "GEX_PUT_WALL",
    "GEX_CALL_WALL",
)

_WALL_SCAN_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_CACHE_TTL_SEC = 10.0


def reset_option_wall_scanner_cache() -> None:
    """Clear in-memory wall scanner cache (primarily for tests)."""
    _WALL_SCAN_CACHE.clear()


def _safe_pos_float(val: Any) -> float | None:
    try:
        num = float(val)
        return num if num > 0 and num == num else None
    except (TypeError, ValueError):
        return None


def evaluate_chain_walls(
    chain: dict[str, Any],
    *,
    market: str,
    threshold_pct: float = 1.0,
) -> dict[str, Any] | None:
    """Evaluate a single normalized OptionChainSnapshot dict for OI & GEX wall proximity."""
    spot = _safe_pos_float(chain.get("spotPrice"))
    if spot is None:
        return None

    underlying = str(chain.get("underlying") or "").strip().upper()
    if not underlying:
        return None

    oi_support = _safe_pos_float(chain.get("putGammaWallStrike"))
    oi_resistance = _safe_pos_float(chain.get("callGammaWallStrike"))
    gex_put_wall = _safe_pos_float(chain.get("putGexWallStrike"))
    gex_call_wall = _safe_pos_float(chain.get("callGexWallStrike"))

    candidates: list[dict[str, Any]] = []
    wall_defs: list[tuple[str, str, float | None]] = [
        ("OI_SUPPORT", "OI Support", oi_support),
        ("OI_RESISTANCE", "OI Resistance", oi_resistance),
        ("GEX_PUT_WALL", "GEX Put Wall", gex_put_wall),
        ("GEX_CALL_WALL", "GEX Call Wall", gex_call_wall),
    ]

    for w_type, w_label, w_strike in wall_defs:
        if w_strike is None:
            continue
        dist_pct = abs(w_strike - spot) / spot * 100.0
        candidates.append({
            "type": w_type,
            "label": w_label,
            "strike": round(w_strike, 2),
            "distancePct": round(dist_pct, 3),
            "signedDistancePct": round(((w_strike - spot) / spot) * 100.0, 3),
        })

    if not candidates:
        return None

    candidates.sort(key=lambda c: c["distancePct"])
    nearest = candidates[0]
    matched = [c for c in candidates if c["distancePct"] <= threshold_pct]

    if nearest["distancePct"] <= 0.35:
        proximity_status = "AT_WALL"
    elif nearest["distancePct"] <= threshold_pct:
        proximity_status = "NEAR_WALL"
    else:
        proximity_status = "WATCH"

    return {
        "underlying": underlying,
        "market": market,
        "provider": str(chain.get("provider") or ("NSE" if market == "NSE" else "DERIBIT")),
        "spotPrice": round(spot, 2),
        "spotChange24hPct": round(float(chain.get("spotChange24hPct") or 0.0), 2),
        "selectedExpiry": str(chain.get("selectedExpiry") or ""),
        "dte": chain.get("dte"),
        "pcrRatio": round(float(chain.get("pcrRatio") or 0.0), 2),
        "maxPainStrike": _safe_pos_float(chain.get("maxPainStrike")),
        "oiSupportStrike": oi_support,
        "oiResistanceStrike": oi_resistance,
        "gexPutWallStrike": gex_put_wall,
        "gexCallWallStrike": gex_call_wall,
        "netGexUsd": float(chain.get("netGexUsd") or 0.0),
        "nearestWallType": nearest["type"],
        "nearestWallLabel": nearest["label"],
        "nearestWallStrike": nearest["strike"],
        "nearestDistancePct": nearest["distancePct"],
        "proximityStatus": proximity_status,
        "matchedWalls": matched,
        "allWalls": candidates,
        "dataProvenance": str(chain.get("dataProvenance") or "EXCHANGE_REAL"),
    }


async def scan_option_chain_walls(
    *,
    market: str = "ALL",
    threshold_pct: float = 1.0,
    wall_filter: str = "ALL",
    fyers_provider: Any = None,
    chain_fetcher: Any = None,
) -> dict[str, Any]:
    """Scan NSE and/or Crypto option chains concurrently and return scripts near OI & GEX walls."""
    clean_market = market.strip().upper()
    if clean_market not in ("ALL", "NSE", "CRYPTO"):
        clean_market = "ALL"
    clean_filter = wall_filter.strip().upper()
    if clean_filter not in ("ALL", *WALL_TYPE_ORDER):
        clean_filter = "ALL"
    safe_threshold = max(0.1, min(15.0, float(threshold_pct)))

    cache_key = f"{clean_market}:{safe_threshold:.2f}:{clean_filter}:{bool(fyers_provider)}"
    now = time.monotonic()
    if chain_fetcher is None:
        cached = _WALL_SCAN_CACHE.get(cache_key)
        if cached and (now - cached[0]) < _CACHE_TTL_SEC:
            return cached[1]

    targets: list[tuple[str, str, str]] = []
    if clean_market in ("ALL", "NSE"):
        for sym in NSE_WALL_SCAN_UNIVERSE:
            targets.append((sym, "NSE", "NSE"))
    if clean_market in ("ALL", "CRYPTO"):
        for sym in CRYPTO_WALL_SCAN_UNIVERSE:
            targets.append((sym, "DERIBIT", "CRYPTO"))

    fetcher = chain_fetcher or fetch_options_chain
    sem = asyncio.Semaphore(4)

    async def _scan_one(sym: str, prov: str, mkt: str) -> dict[str, Any] | None:
        async with sem:
            try:
                chain = await fetcher(
                    underlying=sym,
                    provider=prov,
                    fyers_provider=fyers_provider if mkt == "NSE" else None,
                )
                if not isinstance(chain, dict) or chain.get("status") == "UNAVAILABLE":
                    return None
                return evaluate_chain_walls(chain, market=mkt, threshold_pct=safe_threshold)
            except Exception as exc:
                log_event(
                    "option_wall_scan_warning",
                    f"Option wall scan skipped {sym} ({prov}): {exc}",
                    level=20,
                )
                return None

    scanned_raw = await asyncio.gather(*[_scan_one(sym, prov, mkt) for sym, prov, mkt in targets])
    results = [r for r in scanned_raw if r is not None]

    if clean_filter != "ALL":
        filtered: list[dict[str, Any]] = []
        for item in results:
            specific = next((w for w in item["allWalls"] if w["type"] == clean_filter), None)
            if specific is None:
                continue
            updated = dict(item)
            updated["nearestWallType"] = specific["type"]
            updated["nearestWallLabel"] = specific["label"]
            updated["nearestWallStrike"] = specific["strike"]
            updated["nearestDistancePct"] = specific["distancePct"]
            if specific["distancePct"] <= 0.35:
                updated["proximityStatus"] = "AT_WALL"
            elif specific["distancePct"] <= safe_threshold:
                updated["proximityStatus"] = "NEAR_WALL"
            else:
                updated["proximityStatus"] = "WATCH"
            updated["matchedWalls"] = [w for w in item["matchedWalls"] if w["type"] == clean_filter]
            filtered.append(updated)
        results = filtered

    results.sort(key=lambda r: (0 if r["proximityStatus"] != "WATCH" else 1, float(r["nearestDistancePct"])))

    summary = {
        "scannedCount": len(results),
        "matchedCount": sum(1 for r in results if r["proximityStatus"] != "WATCH"),
        "atOiSupport": sum(1 for r in results if any(w["type"] == "OI_SUPPORT" for w in r["matchedWalls"])),
        "atOiResistance": sum(1 for r in results if any(w["type"] == "OI_RESISTANCE" for w in r["matchedWalls"])),
        "atGexPutWall": sum(1 for r in results if any(w["type"] == "GEX_PUT_WALL" for w in r["matchedWalls"])),
        "atGexCallWall": sum(1 for r in results if any(w["type"] == "GEX_CALL_WALL" for w in r["matchedWalls"])),
    }

    payload = {
        "market": clean_market,
        "wallFilter": clean_filter,
        "thresholdPct": safe_threshold,
        "summary": summary,
        "results": results,
        "updatedAtMs": int(time.time() * 1000),
    }
    if chain_fetcher is None:
        _WALL_SCAN_CACHE[cache_key] = (now, payload)
    return payload
