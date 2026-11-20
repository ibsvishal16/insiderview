"""Mathematical Engines for Real Options Chain Analytics:

- Call Wall & Put Wall
- Max Pain (Theoretical Minimum Total Payout across candidate settlement strikes)
- Black-Scholes Greeks (Delta, Gamma, Theta, Vega) using verified real market IV
- Net Gamma Exposure (GEX) and Exact Gamma Flip (Zero Crossing)
"""

from __future__ import annotations

import math
from typing import Sequence
from app.market_data.options.models import OptionContract, StrikeRow


def _norm_cdf(x: float) -> float:
    """Standard normal cumulative distribution function approximation."""
    return 0.5 * (1.0 + math.erf(x / math.sqrt(2.0)))


def calculate_black_scholes_greeks(
    spot: float,
    strike: float,
    time_years: float,
    rate: float,
    volatility: float,
    is_call: bool,
) -> dict[str, float]:
    """Calculates theoretical Black-Scholes price and Greeks for a single contract.

    Inputs:
    - spot: Current underlying price ($)
    - strike: Option strike price ($)
    - time_years: Time to expiration in years (DTE / 365.0)
    - rate: Risk-free interest rate (e.g. 0.04 for 4%)
    - volatility: Annualized implied volatility (e.g. 0.55 for 55%)
    - is_call: True for Call, False for Put
    """
    if spot <= 0 or strike <= 0 or time_years <= 0 or volatility <= 0:
        intrinsic = max(0.0, spot - strike if is_call else strike - spot)
        delta = 1.0 if (spot > strike and is_call) else (-1.0 if (spot < strike and not is_call) else 0.0)
        return {
            "price": intrinsic,
            "delta": delta,
            "gamma": 0.0,
            "theta": 0.0,
            "vega": 0.0,
        }

    t = max(0.0001, time_years)
    v = max(0.001, volatility)
    sqrt_t = math.sqrt(t)

    d1 = (math.log(spot / strike) + (rate + 0.5 * v * v) * t) / (v * sqrt_t)
    d2 = d1 - v * sqrt_t
    phi_d1 = (1.0 / math.sqrt(2.0 * math.pi)) * math.exp(-0.5 * d1 * d1)

    if is_call:
        price = spot * _norm_cdf(d1) - strike * math.exp(-rate * t) * _norm_cdf(d2)
        delta = _norm_cdf(d1)
        theta_annual = -(spot * phi_d1 * v) / (2.0 * sqrt_t) - rate * strike * math.exp(-rate * t) * _norm_cdf(d2)
    else:
        price = strike * math.exp(-rate * t) * _norm_cdf(-d2) - spot * _norm_cdf(-d1)
        delta = _norm_cdf(d1) - 1.0
        theta_annual = -(spot * phi_d1 * v) / (2.0 * sqrt_t) + rate * strike * math.exp(-rate * t) * _norm_cdf(-d2)

    gamma = phi_d1 / (spot * v * sqrt_t)
    vega = (spot * sqrt_t * phi_d1) / 100.0  # per 1% move in IV
    theta_daily = theta_annual / 365.0

    return {
        "price": max(0.0, round(price, 4)),
        "delta": round(delta, 4),
        "gamma": round(gamma, 8),
        "theta": round(theta_daily, 4),
        "vega": round(vega, 4),
    }


def calculate_call_wall(strikes: Sequence[StrikeRow]) -> tuple[float | None, float]:
    """Finds the strike with the highest valid Call Open Interest.

    Returns (strike, call_oi).
    """
    valid = [s for s in strikes if s.call.open_interest > 0 and s.strike > 0]
    if not valid:
        return None, 0.0
    best = max(valid, key=lambda s: s.call.open_interest)
    return best.strike, best.call.open_interest


def calculate_put_wall(strikes: Sequence[StrikeRow]) -> tuple[float | None, float]:
    """Finds the strike with the highest valid Put Open Interest.

    Returns (strike, put_oi).
    """
    valid = [s for s in strikes if s.put.open_interest > 0 and s.strike > 0]
    if not valid:
        return None, 0.0
    best = max(valid, key=lambda s: s.put.open_interest)
    return best.strike, best.put.open_interest


def calculate_max_pain(strikes: Sequence[StrikeRow], multiplier: float = 1.0) -> float | None:
    """Calculates Max Pain strike: The settlement strike K that minimizes total cash payout
    to all option buyers across Call and Put contracts.

    Payout(K) = Sum_{s} [ max(K - s, 0) * CallOI_s * multiplier ]
              + Sum_{s} [ max(s - K, 0) * PutOI_s * multiplier ]

    Tie-breaking: Deterministically selects the lowest candidate strike if multiple strikes
    yield an identical minimum payout (within 1e-9 epsilon).
    """
    if not strikes:
        return None

    total_oi = sum(s.call.open_interest + s.put.open_interest for s in strikes)
    if total_oi <= 0:
        return None

    candidate_strikes = sorted(list(set(s.strike for s in strikes if s.strike > 0)))
    if not candidate_strikes:
        return None

    min_payout = float("inf")
    max_pain_strike = None

    for k in candidate_strikes:
        total_payout = 0.0
        for s in strikes:
            strike_price = s.strike
            # Call payout: option buyer gets max(K - strike, 0)
            if k > strike_price and s.call.open_interest > 0:
                total_payout += (k - strike_price) * s.call.open_interest * multiplier
            # Put payout: option buyer gets max(strike - K, 0)
            if strike_price > k and s.put.open_interest > 0:
                total_payout += (strike_price - k) * s.put.open_interest * multiplier

        if total_payout < min_payout - 1e-9:
            min_payout = total_payout
            max_pain_strike = k

    return max_pain_strike


def calculate_gex_and_gamma_flip(
    strikes: Sequence[StrikeRow],
    spot: float,
    multiplier: float = 1.0,
) -> tuple[float | None, float | None, float | None, float]:
    """Calculates Modelled Gamma Exposure (GEX) distribution, Gamma Walls, and Estimated Gamma Flip.

    Modelled GEX Semantics & Assumptions:
    - This calculation is a proxy model based on standard retail dealer positioning assumptions.
    - It does NOT reflect verified dealer inventory or actual proprietary dealer positioning.
    - Assumption: Retail buys options; dealers take the opposite side (dealers short calls, short puts).
    - Dealers short calls -> positive market gamma (+GEX dampens volatility).
    - Dealers short puts -> negative market gamma (-GEX accelerates volatility).
    - Formula:
        Call GEX_K = CallOI_K * Gamma_{K,call} * Spot^2 * Multiplier * 0.01
        Put GEX_K  = PutOI_K  * Gamma_{K,put}  * Spot^2 * Multiplier * 0.01
        Net GEX_K  = Call GEX_K - Put GEX_K
    - Units: USD exposure per 1% move in underlying spot price.

    Zero-Crossing Rule:
    - Gamma Flip is computed strictly as the zero-crossing between opposing signs (NetGEX_1 < 0 < NetGEX_2 or vice versa).
    - If no zero-crossing occurs across the strikes, returns None. No arbitrary fallbacks.

    Returns:
    - estimated_gamma_flip_strike: Exact zero-crossing strike via linear interpolation (or None if no crossing)
    - call_gex_wall: Strike with highest positive Call GEX (or None if max Call GEX <= 0)
    - put_gex_wall: Strike with highest positive Put GEX (or None if max Put GEX <= 0)
    - total_net_gex_millions: Total aggregated Net GEX across all strikes in USD Millions
    """
    if spot <= 0 or not strikes:
        return None, None, None, 0.0

    sorted_strikes = sorted(strikes, key=lambda s: s.strike)
    total_net_gex = 0.0
    max_call_gex = 0.0
    call_gex_wall: float | None = None
    max_put_gex = 0.0
    put_gex_wall: float | None = None

    strike_net_gex_pairs: list[tuple[float, float]] = []

    for row in sorted_strikes:
        k = row.strike
        cg = row.call.gamma or 0.0
        pg = row.put.gamma or 0.0
        c_oi = row.call.open_interest
        p_oi = row.put.open_interest

        # 1% spot move dollar gamma exposure
        c_gex = c_oi * cg * (spot ** 2) * multiplier * 0.01
        p_gex = p_oi * pg * (spot ** 2) * multiplier * 0.01
        net_gex = c_gex - p_gex

        row.net_gex_usd = net_gex
        total_net_gex += net_gex
        strike_net_gex_pairs.append((k, net_gex))

        if c_gex > max_call_gex:
            max_call_gex = c_gex
            call_gex_wall = k

        if p_gex > max_put_gex:
            max_put_gex = p_gex
            put_gex_wall = k

    # Exact Gamma Flip (Zero-Crossing):
    # Search for strict sign inversion between consecutive strikes
    gamma_flip_strike: float | None = None
    for i in range(len(strike_net_gex_pairs) - 1):
        k1, g1 = strike_net_gex_pairs[i]
        k2, g2 = strike_net_gex_pairs[i + 1]

        if (g1 < 0.0 and g2 > 0.0) or (g1 > 0.0 and g2 < 0.0):
            # Linear interpolation: find k where net_gex = 0
            # k = k1 + (-g1 / (g2 - g1)) * (k2 - k1)
            flip = k1 + (-g1 / (g2 - g1)) * (k2 - k1)
            gamma_flip_strike = round(flip, 2)
            break
        elif abs(g1) < 1e-9 and abs(g2) > 1e-9:
            gamma_flip_strike = k1
            break
        elif abs(g2) < 1e-9 and abs(g1) > 1e-9:
            gamma_flip_strike = k2
            break

    total_net_gex_millions = round(total_net_gex / 1_000_000.0, 2)
    return gamma_flip_strike, call_gex_wall, put_gex_wall, total_net_gex_millions
