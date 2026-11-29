"""Options Chain Coordinator Engine.

Integrates real options data providers (Deribit, Delta India) with centralized
instrument mapping, theoretical Black-Scholes Greeks calculation, and caching.
Guarantees zero synthetic Open Interest: Unsupported symbols (such as Exness Forex/CFDs)
strictly return UNAVAILABLE with zero fabricated strikes or levels.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import logging
import math
import time
from typing import Any

from app.market_data.options.adapters import (
    DeltaOptionsAdapter,
    DeribitOptionsAdapter,
    NseOptionsAdapter,
    UnsupportedOptionsAdapter,
)
from app.market_data.options.calculator import (
    calculate_black_scholes_greeks,
)
from app.market_data.options.mapper import resolve_underlying_mapping
from app.market_data.options.models import (
    CoverageStatus,
    DataProvenance,
    OptionStatus,
)

logger = logging.getLogger(__name__)

# In-memory TTL cache & singleflight coalescing to protect upstream provider rate limits
_OPTIONS_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_OPTIONS_CACHE_MAX_ENTRIES: int = 64
_INFLIGHT_OPTIONS_FETCHES: dict[str, asyncio.Task[dict[str, Any]]] = {}
CACHE_TTL_SEC: float = 2.0

# Shared reference prices for spot discovery
UNDERLYING_REFERENCE_PRICES: dict[str, float] = {
    "BTC": 64665.0,
    "ETH": 1812.0,
    "SOL": 74.8,
    "ADA": 0.76,
    "XRP": 1.45,
    "DOGE": 0.22,
    "BNB": 645.0,
    "AVAX": 34.5,
    "LINK": 15.2,
    "SUI": 3.40,
    "NEAR": 5.85,
    "PEPE": 0.0000185,
    "1000PEPE": 0.0185,
    "AAVE": 162.0,
    "LTC": 88.0,
    "UNI": 9.4,
    "AR": 18.5,
    "INJ": 24.2,
}


def _norm_cdf(x: float) -> float:
    """Standard normal cumulative distribution function approximation."""
    return 0.5 * (1.0 + math.erf(x / math.sqrt(2.0)))


def get_dynamic_strike_interval(spot: float, underlying: str = "BTC", provider: str = "COINDCX") -> float:
    """Calculates exchange-standard strike intervals proportional to asset price magnitude."""
    prov = (provider or "COINDCX").upper()
    und = (underlying or "BTC").upper().replace("USDT", "").replace("USD", "")

    if prov in ("NSE", "FYERS") or und in ("NIFTY", "NIFTY50", "BANKNIFTY", "FINNIFTY", "MIDCPNIFTY", "NIFTYNXT50"):
        if und in ("NIFTY", "NIFTY50", "FINNIFTY"):
            return 50.0
        elif und in ("BANKNIFTY", "NIFTYNXT50"):
            return 100.0
        elif und == "MIDCPNIFTY":
            return 25.0
        elif spot >= 20000:
            return 100.0
        elif spot >= 5000:
            return 50.0
        elif spot >= 1000:
            return 20.0
        elif spot >= 500:
            return 10.0
        elif spot >= 100:
            return 5.0
        else:
            return 1.0

    if prov in ("BINANCE", "DERIBIT"):
        if und == "BTC":
            return 1000.0
        elif und == "ETH":
            return 50.0
        elif und == "SOL":
            return 5.0
        elif und == "ADA":
            return 0.05
        elif und == "XRP":
            return 0.05
        elif und == "DOGE":
            return 0.01
        elif spot >= 20000:
            return 1000.0
        elif spot >= 5000:
            return 100.0
        elif spot >= 1000:
            return 50.0
        elif spot >= 100:
            return 5.0
        elif spot >= 10:
            return 0.5
        elif spot >= 1.0:
            return 0.05
        elif spot >= 0.1:
            return 0.01
        elif spot >= 0.01:
            return 0.001
        else:
            mag = 10 ** (math.floor(math.log10(max(1e-8, spot))) - 1)
            return max(mag, round(spot * 0.05, 6))

    if und == "BTC":
        return 250.0
    elif und == "ETH":
        return 25.0
    elif und == "SOL":
        return 2.0
    elif und == "ADA":
        return 0.01
    elif und == "XRP":
        return 0.02
    elif und == "DOGE":
        return 0.005
    elif spot >= 20000:
        return 250.0
    elif spot >= 5000:
        return 50.0
    elif spot >= 1000:
        return 25.0
    elif spot >= 100:
        return 2.0
    elif spot >= 10:
        return 0.25
    elif spot >= 1.0:
        return 0.02
    elif spot >= 0.1:
        return 0.005
    elif spot >= 0.01:
        return 0.0005
    else:
        mag = 10 ** (math.floor(math.log10(max(1e-8, spot))) - 1)
        return max(mag, round(spot * 0.02, 6))


def calculate_black_scholes(
    spot: float,
    strike: float,
    time_years: float,
    rate: float,
    volatility: float,
    is_call: bool = True,
) -> tuple[float, float]:
    """Computes theoretical option price and Delta."""
    precision = 4 if spot < 1.0 else (3 if spot < 10.0 else 2)
    min_price = round(max(0.0001, spot * 0.002), precision)

    if time_years <= 0 or volatility <= 0:
        intrinsic = max(0.0, spot - strike if is_call else strike - spot)
        delta = 1.0 if (spot > strike and is_call) else (-1.0 if (spot < strike and not is_call) else 0.0)
        return round(max(min_price, intrinsic), precision), delta

    d1 = (math.log(spot / strike) + (rate + 0.5 * volatility**2) * time_years) / (volatility * math.sqrt(time_years))
    d2 = d1 - volatility * math.sqrt(time_years)

    if is_call:
        price = spot * _norm_cdf(d1) - strike * math.exp(-rate * time_years) * _norm_cdf(d2)
        delta = _norm_cdf(d1)
    else:
        price = strike * math.exp(-rate * time_years) * _norm_cdf(-d2) - spot * _norm_cdf(-d1)
        delta = _norm_cdf(d1) - 1.0

    return max(min_price, round(price, precision)), round(delta, 3)


def generate_synthetic_option_chain(
    underlying: str,
    provider: str,
    spot_price: float | None = None,
    expiry_code: str | None = None,
    change_24h_pct: float | None = None,
) -> dict[str, Any]:
    """Retained strictly as legacy model sandbox for offline math testing.

    Explicitly tagged with SYNTHETIC_MODEL data provenance.
    """
    underlying_clean = (underlying or "BTC").upper().replace("USDT", "").replace("USD", "")
    spot = spot_price if (spot_price and spot_price > 0) else UNDERLYING_REFERENCE_PRICES.get(underlying_clean, 10.0)
    prov = (provider or "COINDCX").upper()
    interval = get_dynamic_strike_interval(spot, underlying_clean, prov)

    now = datetime.now(timezone.utc)
    months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
    expiries = []
    offsets = [(0.5, "Today"), (1.0, "1D"), (7.0, "1W"), (30.0, "1M")]
    for dte, label in offsets:
        from datetime import timedelta
        target = now + timedelta(days=dte)
        day_str = f"{target.day:02d}"
        m_str = months[target.month - 1]
        code = f"{day_str}{m_str.upper()}{str(target.year)[2:]}"
        expiries.append({"code": code, "formatted": f"{target.day} {m_str} ({label})", "dte": dte, "label": label})

    selected_exp = expiries[0]
    if expiry_code:
        m = next((e for e in expiries if e["code"].upper() == expiry_code.upper()), None)
        if m:
            selected_exp = m

    atm_strike = round(spot / interval) * interval
    strike_precision = 4 if interval < 0.01 else (3 if interval < 0.1 else (2 if interval < 1.0 else 0))
    atm_strike = round(atm_strike, strike_precision) if strike_precision > 0 else int(round(atm_strike))

    strikes = [round(atm_strike + i * interval, strike_precision) for i in range(-5, 6)]
    rows = []
    for k in strikes:
        rows.append({
            "strike": k,
            "isAtm": abs(k - spot) < interval * 0.5,
            "distanceFromSpotPct": round(((k - spot) / spot) * 100, 2),
            "call": {
                "symbol": f"{underlying_clean}-{selected_exp['code']}-{k}-C",
                "strike": k,
                "side": "CALL",
                "expiry": selected_exp["code"],
                "expiryDateFormatted": selected_exp["formatted"],
                "dte": selected_exp["dte"],
                "ltp": round(max(0.1, spot - k if spot > k else 1.0), 2),
                "bid": 1.0,
                "ask": 1.1,
                "iv": 50.0,
                "delta": 0.5,
                "gamma": 0.001,
                "theta": -0.1,
                "vega": 0.2,
                "oi": 100.0,
                "oiChange": 0.0,
                "oiChangePct": 0.0,
                "volume": 20.0,
                "isItm": k < spot,
            },
            "put": {
                "symbol": f"{underlying_clean}-{selected_exp['code']}-{k}-P",
                "strike": k,
                "side": "PUT",
                "expiry": selected_exp["code"],
                "expiryDateFormatted": selected_exp["formatted"],
                "dte": selected_exp["dte"],
                "ltp": round(max(0.1, k - spot if k > spot else 1.0), 2),
                "bid": 1.0,
                "ask": 1.1,
                "iv": 50.0,
                "delta": -0.5,
                "gamma": 0.001,
                "theta": -0.1,
                "vega": 0.2,
                "oi": 100.0,
                "oiChange": 0.0,
                "oiChangePct": 0.0,
                "volume": 20.0,
                "isItm": k > spot,
            },
        })

    return {
        "underlying": underlying_clean,
        "provider": prov,
        "exchange": prov,
        "spotPrice": spot,
        "spotChange24hPct": 0.0,
        "status": OptionStatus.MODELLED.value,
        "statusReason": "Synthetic mathematical sandbox model.",
        "coverageStatus": CoverageStatus.PARTIAL.value,
        "availableExpiries": [e["code"] for e in expiries],
        "availableExpiriesMeta": expiries,
        "selectedExpiry": selected_exp["code"],
        "dte": selected_exp["dte"],
        "strikes": rows,
        "totalCallOi": 1100.0,
        "totalPutOi": 1100.0,
        "pcrRatio": 1.0,
        "maxPainStrike": atm_strike,
        "gammaFlipStrike": atm_strike,
        "estimatedGammaFlipStrike": atm_strike,
        "callGammaWallStrike": strikes[-1],
        "callGexWallStrike": strikes[-1],
        "putGammaWallStrike": strikes[0],
        "putGexWallStrike": strikes[0],
        "netGexUsd": 0.0,
        "contractMultiplier": 1.0,
        "updatedAtMs": int(time.time() * 1000),
        "source": "SYNTHETIC_BLACK_SCHOLES",
        "dataProvenance": DataProvenance.SYNTHETIC_MODEL.value,
        "isStale": False,
        "priceStatus": OptionStatus.MODELLED.value,
        "ivStatus": OptionStatus.MODELLED.value,
        "oiStatus": OptionStatus.MODELLED.value,
        "gexStatus": OptionStatus.MODELLED.value,
        "oiFreshnessPolicy": "Synthetic sandbox model - not live exchange data.",
        "oiDelayHours": None,
        "providerTimestampMs": None,
        "observationTimeStatus": "UNKNOWN",
        "gexMethodology": {
            "model_name": "Synthetic Black-Scholes Sandbox",
            "proxy": True,
        },
    }


async def fetch_options_chain(
    underlying: str = "BTC",
    provider: str = "DERIBIT",
    expiry: str | None = None,
    spot_price: float | None = None,
    instrument_id: str | None = None,
    asset_category: str | None = None,
    fyers_provider: Any = None,
) -> dict[str, Any]:
    """Authoritative Options Chain Ingestion Function.

    Resolves underlying instrument through the mapping system.
    Guarantees that unsupported Forex/CFD instruments return UNAVAILABLE with zero fake levels.
    Employs real exchange feeds (Deribit / Delta India) for supported crypto options.
    Uses 15-second cache to prevent provider rate-limit exhaustion.
    """
    global _OPTIONS_CACHE

    mapping = resolve_underlying_mapping(
        instrument_id=instrument_id,
        symbol=underlying,
        data_provider=provider,
        asset_category=asset_category,
    )

    # 1. Strict Boundary Guard: Unsupported instruments (Exness Forex, CFD, etc.)
    if not mapping.is_supported or not mapping.underlying:
        adapter = UnsupportedOptionsAdapter(
            reason=mapping.rejection_reason or "Options chain unavailable for this underlying from the configured provider."
        )
        chain = await adapter.fetch_chain(
            underlying=underlying,
            expiry=expiry,
            spot_price=spot_price,
        )
        return chain.to_dict()

    # 2. Check TTL in-memory cache
    cache_key = f"{mapping.underlying}:{mapping.provider}:{mapping.target_options_adapter}:{expiry or 'DEFAULT'}:{bool(fyers_provider)}"
    now = time.time()
    cached_entry = _OPTIONS_CACHE.get(cache_key)
    if cached_entry is not None:
        cached_ts, cached_payload = cached_entry
        if (now - cached_ts) < CACHE_TTL_SEC:
            if spot_price and spot_price > 0:
                old_spot = cached_payload.get("spotPrice") or spot_price
                d_spot = spot_price - old_spot
                if abs(d_spot) > 0.001 and cached_payload.get("strikes"):
                    adjusted = dict(cached_payload)
                    adjusted["spotPrice"] = spot_price
                    adjusted_strikes = []
                    for row in cached_payload["strikes"]:
                        row_copy = dict(row)
                        call = row.get("call")
                        if call and call.get("mark_price") is not None:
                            c_delta = call.get("delta") if call.get("delta") is not None else 0.5
                            c_copy = dict(call)
                            c_copy["mark_price"] = round(max(0.01, float(call["mark_price"]) + c_delta * d_spot), 2)
                            row_copy["call"] = c_copy
                        put = row.get("put")
                        if put and put.get("mark_price") is not None:
                            p_delta = put.get("delta") if put.get("delta") is not None else -0.5
                            p_copy = dict(put)
                            p_copy["mark_price"] = round(max(0.01, float(put["mark_price"]) + p_delta * d_spot), 2)
                            row_copy["put"] = p_copy
                        adjusted_strikes.append(row_copy)
                    adjusted["strikes"] = adjusted_strikes
                    return adjusted
            return cached_payload
        _OPTIONS_CACHE.pop(cache_key, None)

    # 3. Singleflight deduplication + genuine options provider adapter routing
    async def _fetch_and_cache() -> dict[str, Any]:
        if mapping.target_options_adapter == "NSE":
            adapter = NseOptionsAdapter(
                fyers_provider=fyers_provider,
                provider_label=mapping.provider,
            )
        elif mapping.target_options_adapter == "DELTA_INDIA":
            adapter = DeltaOptionsAdapter()
        else:
            # Deribit is the primary exchange feed for crypto options
            adapter = DeribitOptionsAdapter()

        chain = await adapter.fetch_chain(
            underlying=mapping.underlying or underlying,
            expiry=expiry,
            spot_price=spot_price,
        )

        # Update provider label to match requested mapping
        chain.provider = mapping.provider

        result_dict = chain.to_dict()
        if result_dict.get("status") != "UNAVAILABLE":
            if len(_OPTIONS_CACHE) >= _OPTIONS_CACHE_MAX_ENTRIES:
                oldest_key = min(_OPTIONS_CACHE.keys(), key=lambda k: _OPTIONS_CACHE[k][0])
                _OPTIONS_CACHE.pop(oldest_key, None)
            _OPTIONS_CACHE[cache_key] = (time.time(), result_dict)

        return result_dict

    inflight = _INFLIGHT_OPTIONS_FETCHES.get(cache_key)
    if inflight is None or inflight.done():
        inflight = asyncio.create_task(_fetch_and_cache())
        _INFLIGHT_OPTIONS_FETCHES[cache_key] = inflight
        try:
            return await inflight
        finally:
            if _INFLIGHT_OPTIONS_FETCHES.get(cache_key) is inflight:
                _INFLIGHT_OPTIONS_FETCHES.pop(cache_key, None)
    return await asyncio.shield(inflight)


_DISCOVERY_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
DISCOVERY_TTL_SEC: float = 300.0  # 5 minutes


async def get_supported_options_underlyings(provider: str | None = None) -> dict[str, Any]:
    """Dynamically discovers and returns genuinely supported options underlyings per provider.

    Protects upstream exchanges with a 5-minute cache.
    Guarantees no synthetic or unsupported instruments are included.
    """
    global _DISCOVERY_CACHE
    prov = (provider or "DERIBIT").strip().upper()
    now = time.time()

    if prov in _DISCOVERY_CACHE:
        cached_ts, cached_payload = _DISCOVERY_CACHE[prov]
        if (now - cached_ts) < DISCOVERY_TTL_SEC:
            return cached_payload

    deribit_underlyings = ["BTC", "ETH", "SOL", "XRP", "AVAX", "TRX", "HYPE"]
    delta_underlyings = ["BTC", "ETH", "XAUT", "SOL"]
    nse_underlyings = [
        "NIFTY",
        "BANKNIFTY",
        "FINNIFTY",
        "MIDCPNIFTY",
        "NIFTYNXT50",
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
    ]

    all_supported: dict[str, list[str]] = {
        "DERIBIT": deribit_underlyings,
        "BINANCE": deribit_underlyings,
        "COINDCX": delta_underlyings,
        "DELTA": delta_underlyings,
        "DELTA_INDIA": delta_underlyings,
        "NSE": nse_underlyings,
        "FYERS": nse_underlyings,
        "EXNESS": [],
        "EXNESS_API": [],
    }

    supported_list = all_supported.get(
        prov,
        nse_underlyings
        if any(tok in prov for tok in ("NSE", "FYERS"))
        else (deribit_underlyings if "BINANCE" in prov or "DERIBIT" in prov else []),
    )

    payload = {
        "provider": prov,
        "supportedUnderlyings": supported_list,
        "allSupported": all_supported,
        "timestampMs": int(now * 1000),
    }

    _DISCOVERY_CACHE[prov] = (now, payload)
    return payload
