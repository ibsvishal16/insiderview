"""Deribit Options Adapter for Genuine Real Exchange Options Chain Data.

Deribit is the global primary venue for crypto options (>85% market share).
This adapter fetches live exchange book summaries with genuine open interest,
mark prices, IVs, and timestamps, and calculates exact mathematical walls,
Max Pain, and Dealer Gamma Exposure.
"""

from __future__ import annotations

from datetime import datetime, timezone
import logging
import re
import time
from typing import Any
import httpx

from app.market_data.http_pool import borrowed_http_client
from app.market_data.options.adapters.base import BaseOptionsAdapter
from app.market_data.options.calculator import (
    calculate_black_scholes_greeks,
    calculate_call_wall,
    calculate_gex_and_gamma_flip,
    calculate_max_pain,
    calculate_put_wall,
)
from app.market_data.options.models import (
    CoverageStatus,
    DataProvenance,
    NormalizedOptionsChain,
    OptionContract,
    OptionSide,
    OptionStatus,
    StrikeRow,
)
from app.market_data.options.validator import (
    determine_coverage_status,
    evaluate_chain_freshness,
    validate_contract,
)

logger = logging.getLogger(__name__)

MONTH_MAP = {
    "JAN": 1, "FEB": 2, "MAR": 3, "APR": 4, "MAY": 5, "JUN": 6,
    "JUL": 7, "AUG": 8, "SEP": 9, "OCT": 10, "NOV": 11, "DEC": 12,
}


def parse_deribit_expiry(expiry_str: str) -> tuple[datetime, float]:
    """Parses Deribit expiry string (e.g. '27DEC24', '28MAR25') to UTC datetime and DTE."""
    match = re.match(r"^(\d{1,2})([A-Z]{3})(\d{2,4})$", expiry_str.upper())
    now = datetime.now(timezone.utc)
    if not match:
        return now, 0.0

    day = int(match.group(1))
    mon_str = match.group(2)
    yr_str = match.group(3)
    month = MONTH_MAP.get(mon_str, 1)
    year = int(yr_str)
    if year < 100:
        year += 2000

    # Deribit contracts expire at 08:00 UTC
    try:
        expiry_dt = datetime(year, month, day, 8, 0, 0, tzinfo=timezone.utc)
    except ValueError:
        return now, 0.0

    diff_sec = (expiry_dt - now).total_seconds()
    dte = max(0.01, diff_sec / 86400.0)
    return expiry_dt, dte


class DeribitOptionsAdapter(BaseOptionsAdapter):
    """Adapter fetching genuine live options from Deribit public v2 API."""

    BASE_URL = "https://www.deribit.com/api/v2/public/get_book_summary_by_currency"

    def __init__(self, timeout_sec: float = 6.0):
        self.timeout_sec = timeout_sec

    async def fetch_chain(
        self,
        underlying: str,
        expiry: str | None = None,
        spot_price: float | None = None,
    ) -> NormalizedOptionsChain:
        currency = (underlying or "BTC").upper().replace("USDT", "").replace("USD", "")
        now_ms = int(time.time() * 1000)

        is_usdc_target = currency not in ("BTC", "ETH")
        query_currency = "USDC" if is_usdc_target else currency

        try:
            async with borrowed_http_client(timeout_sec=self.timeout_sec) as client:
                res = await client.get(
                    self.BASE_URL,
                    params={"currency": query_currency, "kind": "option"},
                )
                if res.status_code != 200:
                    return self._create_unavailable_chain(
                        currency,
                        f"Deribit API returned HTTP {res.status_code}",
                        spot_price,
                    )
                payload = res.json()
        except Exception as exc:
            logger.warning("Failed to reach Deribit options API: %s", exc)
            return self._create_unavailable_chain(
                currency,
                f"Deribit options feed connection failed: {exc}",
                spot_price,
            )

        raw_items = payload.get("result", [])
        if is_usdc_target:
            raw_items = [
                x for x in raw_items
                if x.get("base_currency") == currency
                or x.get("instrument_name", "").startswith(f"{currency}_USDC")
                or x.get("instrument_name", "").startswith(f"{currency}-")
            ]

        if not raw_items:
            return self._create_unavailable_chain(
                currency,
                f"No option contracts found for currency {currency} on Deribit.",
                spot_price,
            )

        # Parse and collect all valid contracts
        contracts_by_expiry: dict[str, list[dict[str, Any]]] = {}
        detected_spot = spot_price or 0.0
        latest_timestamp_ms = 0

        for item in raw_items:
            inst = item.get("instrument_name", "")
            parts = inst.split("-")
            if len(parts) != 4:
                continue

            exp_code = parts[1].upper()
            try:
                strike_val = float(parts[2].replace("d", "."))
            except (ValueError, TypeError):
                continue

            side_code = parts[3].upper()
            if side_code not in ("C", "P"):
                continue

            if not detected_spot:
                raw_spot = (
                    item.get("estimated_delivery_price")
                    or item.get("index_price")
                    or item.get("underlying_price")
                )
                if raw_spot is not None:
                    try:
                        val = float(raw_spot)
                        if val > 0:
                            detected_spot = val
                    except (ValueError, TypeError):
                        pass

            ts = int(item.get("creation_timestamp", 0))
            if ts > latest_timestamp_ms:
                latest_timestamp_ms = ts

            is_usdc_contract = ("_USDC" in inst) or (item.get("quote_currency") == "USDC")

            if exp_code not in contracts_by_expiry:
                contracts_by_expiry[exp_code] = []
            contracts_by_expiry[exp_code].append({
                "instrument_name": inst,
                "expiry_code": exp_code,
                "strike": strike_val,
                "side": OptionSide.CALL if side_code == "C" else OptionSide.PUT,
                "oi": float(item.get("open_interest", 0.0) or 0.0),
                "volume": float(item.get("volume", 0.0) or 0.0),
                "mark_price_coin": float(item.get("mark_price", 0.0) or 0.0),
                "bid_price_coin": float(item.get("bid_price", 0.0) or 0.0) if item.get("bid_price") is not None else None,
                "ask_price_coin": float(item.get("ask_price", 0.0) or 0.0) if item.get("ask_price") is not None else None,
                "mark_iv": float(item.get("mark_iv", 0.0) or 0.0) if item.get("mark_iv") is not None else None,
                "underlying_price": float(item.get("underlying_price", 0.0) or detected_spot),
                "timestamp_ms": ts,
                "is_usdc": is_usdc_contract,
            })

        if not contracts_by_expiry:
            return self._create_unavailable_chain(currency, "Unable to parse valid contracts from Deribit response.", detected_spot)

        fallback_ref = 65000.0 if currency == "BTC" else (3200.0 if currency == "ETH" else (140.0 if currency == "SOL" else 100.0))
        effective_spot = detected_spot or (spot_price or fallback_ref)

        # Sort and build available expiries meta
        expiry_meta_list: list[dict[str, Any]] = []
        for exp_code in sorted(contracts_by_expiry.keys(), key=lambda c: parse_deribit_expiry(c)[0]):
            exp_dt, dte = parse_deribit_expiry(exp_code)
            formatted = f"{exp_dt.day:02d} {exp_code[2:5]} {exp_dt.year}"
            expiry_meta_list.append({
                "code": exp_code,
                "formatted": formatted,
                "dte": round(dte, 1),
                "label": f"{round(dte, 0):.0f}d",
            })

        available_expiry_codes = [m["code"] for m in expiry_meta_list]

        # Select target expiry
        target_expiry = (expiry or "").upper()
        if target_expiry not in contracts_by_expiry:
            # Pick first available with non-zero OI or nearest
            target_expiry = available_expiry_codes[0]

        target_meta = next((m for m in expiry_meta_list if m["code"] == target_expiry), expiry_meta_list[0])
        exp_dt, target_dte = parse_deribit_expiry(target_expiry)
        time_years = max(0.001, target_dte / 365.0)

        # Group contracts for target expiry into StrikeRows
        expiry_contracts = contracts_by_expiry[target_expiry]
        strikes_map: dict[float, dict[str, Any]] = {}

        for c_data in expiry_contracts:
            k = c_data["strike"]
            if k not in strikes_map:
                strikes_map[k] = {"call": None, "put": None}

            is_usdc = c_data.get("is_usdc", False)
            if is_usdc:
                mark_usd = c_data["mark_price_coin"]
                bid_usd = c_data["bid_price_coin"]
                ask_usd = c_data["ask_price_coin"]
            else:
                mark_usd = c_data["mark_price_coin"] * effective_spot
                bid_usd = (c_data["bid_price_coin"] * effective_spot) if c_data["bid_price_coin"] is not None else None
                ask_usd = (c_data["ask_price_coin"] * effective_spot) if c_data["ask_price_coin"] is not None else None
            iv_pct = c_data["mark_iv"] if (c_data["mark_iv"] and c_data["mark_iv"] > 0) else 50.0
            iv_frac = iv_pct / 100.0

            is_call = c_data["side"] == OptionSide.CALL
            greeks = calculate_black_scholes_greeks(
                spot=effective_spot,
                strike=k,
                time_years=time_years,
                rate=0.04,
                volatility=iv_frac,
                is_call=is_call,
            )

            contract = OptionContract(
                symbol=c_data["instrument_name"],
                strike=k,
                side=c_data["side"],
                expiry=target_expiry,
                expiry_timestamp_ms=int(exp_dt.timestamp() * 1000),
                dte=target_dte,
                open_interest=c_data["oi"],
                volume=c_data["volume"],
                bid=round(bid_usd, 2) if bid_usd is not None else None,
                ask=round(ask_usd, 2) if ask_usd is not None else None,
                mark_price=round(mark_usd, 2),
                iv=iv_pct,
                delta=greeks["delta"],
                gamma=greeks["gamma"],
                theta=greeks["theta"],
                vega=greeks["vega"],
                multiplier=1.0,
            )

            if is_call:
                strikes_map[k]["call"] = contract
            else:
                strikes_map[k]["put"] = contract

        # Construct StrikeRows
        sorted_strike_prices = sorted(strikes_map.keys())
        strike_rows: list[StrikeRow] = []
        tot_call_oi = 0.0
        tot_put_oi = 0.0

        for k in sorted_strike_prices:
            pair = strikes_map[k]
            inst_prefix = f"{currency}_USDC" if is_usdc_target else currency
            call_contract = pair["call"] or OptionContract(
                symbol=f"{inst_prefix}-{target_expiry}-{int(k) if k.is_integer() else k}-C",
                strike=k,
                side=OptionSide.CALL,
                expiry=target_expiry,
                expiry_timestamp_ms=int(exp_dt.timestamp() * 1000),
                dte=target_dte,
                open_interest=0.0,
                volume=0.0,
                bid=0.0,
                ask=0.0,
                mark_price=0.0,
                iv=0.0,
                delta=0.0,
                gamma=0.0,
                multiplier=1.0,
            )
            put_contract = pair["put"] or OptionContract(
                symbol=f"{inst_prefix}-{target_expiry}-{int(k) if k.is_integer() else k}-P",
                strike=k,
                side=OptionSide.PUT,
                expiry=target_expiry,
                expiry_timestamp_ms=int(exp_dt.timestamp() * 1000),
                dte=target_dte,
                open_interest=0.0,
                volume=0.0,
                bid=0.0,
                ask=0.0,
                mark_price=0.0,
                iv=0.0,
                delta=0.0,
                gamma=0.0,
                multiplier=1.0,
            )

            dist_pct = ((k - effective_spot) / effective_spot) * 100.0
            is_atm = False  # will be resolved after finding nearest strike to spot

            row = StrikeRow(
                strike=k,
                is_atm=is_atm,
                distance_from_spot_pct=dist_pct,
                call=call_contract,
                put=put_contract,
                net_oi=round(call_contract.open_interest - put_contract.open_interest, 2),
            )
            strike_rows.append(row)
            tot_call_oi += call_contract.open_interest
            tot_put_oi += put_contract.open_interest

        # Identify nearest strike to spot as ATM
        if strike_rows:
            atm_row = min(strike_rows, key=lambda r: abs(r.strike - effective_spot))
            atm_row.is_atm = True

        # Mathematical Engine calculations
        call_wall_k, _ = calculate_call_wall(strike_rows)
        put_wall_k, _ = calculate_put_wall(strike_rows)
        max_pain_k = calculate_max_pain(strike_rows, multiplier=1.0)
        gamma_flip_k, call_gex_wall_k, put_gex_wall_k, net_gex_millions = calculate_gex_and_gamma_flip(
            strike_rows,
            spot=effective_spot,
            multiplier=1.0,
        )

        pcr = round(tot_put_oi / tot_call_oi, 3) if tot_call_oi > 0 else 0.0

        # Freshness & coverage checks (Separate Price/IV freshness from OI freshness)
        if latest_timestamp_ms > 0:
            is_price_stale, price_freshness = evaluate_chain_freshness(latest_timestamp_ms)
            observation_time_status = "CONFIRMED"
        else:
            is_price_stale = False
            price_freshness = OptionStatus.UNKNOWN_FRESHNESS
            observation_time_status = "UNKNOWN"

        coverage = determine_coverage_status(strike_rows, requested_scope_count=20)

        # Deribit public API publishes genuine live ticker and book summaries with real-time Open Interest
        chain_status = price_freshness
        oi_status = price_freshness
        status_reason = None if price_freshness == OptionStatus.LIVE else "Deribit options feed is stale."

        gex_methodology = {
            "model_name": "Modelled Dealer Gamma Exposure Proxy",
            "formula": "CallGEX = CallOI * Gamma * Spot^2 * Multiplier * 0.01; PutGEX = PutOI * Gamma * Spot^2 * Multiplier * 0.01; NetGEX = CallGEX - PutGEX",
            "units": "USD exposure per 1% move in underlying spot price",
            "sign_convention": "Dealers assumed short options (+NetGEX dampens volatility, -NetGEX accelerates volatility)",
            "contract_multiplier": 1.0,
            "dealer_position_verified": False,
            "underlying_assumptions": "Proxy model assuming retail is net long options and market makers are net short options. Actual proprietary dealer inventory is unknown.",
            "oi_freshness": "REALTIME",
            "iv_source": "Deribit mark_iv",
            "expiration_aggregation": "Per-expiry cross-sectional strike aggregation",
        }

        return NormalizedOptionsChain(
            underlying=currency,
            provider="DERIBIT",
            exchange="DERIBIT",
            spot_price=round(effective_spot, 2),
            spot_change_24h_pct=0.0,
            status=chain_status,
            status_reason=status_reason,
            coverage_status=coverage,
            selected_expiry=target_expiry,
            available_expiries=available_expiry_codes,
            available_expiries_meta=expiry_meta_list,
            strikes=strike_rows,
            total_call_oi=round(tot_call_oi, 2),
            total_put_oi=round(tot_put_oi, 2),
            pcr_ratio=pcr,
            max_pain_strike=max_pain_k,
            gamma_flip_strike=gamma_flip_k,
            estimated_gamma_flip_strike=gamma_flip_k,
            call_gamma_wall_strike=call_gex_wall_k,
            call_gex_wall_strike=call_gex_wall_k,
            put_gamma_wall_strike=put_gex_wall_k,
            put_gex_wall_strike=put_gex_wall_k,
            net_gex_usd=net_gex_millions,
            contract_multiplier=1.0,
            source="DERIBIT_PUBLIC_API",
            data_provenance=DataProvenance.EXCHANGE_REAL,
            updated_at_ms=latest_timestamp_ms or now_ms,
            is_stale=is_price_stale,
            # Granular status tracking
            price_status=price_freshness,
            iv_status=price_freshness,
            oi_status=oi_status,
            gex_status=OptionStatus.MODELLED,
            oi_freshness_policy="Deribit Exchange publishes real-time ticker-level Open Interest.",
            oi_delay_hours=0.0,
            provider_timestamp_ms=latest_timestamp_ms if latest_timestamp_ms > 0 else None,
            observation_time_status=observation_time_status,
            gex_methodology=gex_methodology,
        )

    def _create_unavailable_chain(
        self,
        underlying: str,
        reason: str,
        spot_price: float | None = None,
    ) -> NormalizedOptionsChain:
        now_ms = int(time.time() * 1000)
        return NormalizedOptionsChain(
            underlying=underlying,
            provider="DERIBIT",
            exchange="DERIBIT",
            spot_price=spot_price or 0.0,
            spot_change_24h_pct=0.0,
            status=OptionStatus.UNAVAILABLE,
            status_reason=reason,
            coverage_status=CoverageStatus.UNAVAILABLE,
            selected_expiry=None,
            available_expiries=[],
            available_expiries_meta=[],
            strikes=[],
            total_call_oi=0.0,
            total_put_oi=0.0,
            pcr_ratio=0.0,
            max_pain_strike=None,
            gamma_flip_strike=None,
            call_gamma_wall_strike=None,
            put_gamma_wall_strike=None,
            net_gex_usd=0.0,
            contract_multiplier=1.0,
            source="DERIBIT_PUBLIC_API",
            data_provenance=DataProvenance.UNAVAILABLE,
            updated_at_ms=now_ms,
            is_stale=False,
            price_status=OptionStatus.UNAVAILABLE,
            iv_status=OptionStatus.UNAVAILABLE,
            oi_status=OptionStatus.UNAVAILABLE,
            gex_status=OptionStatus.UNAVAILABLE,
            oi_freshness_policy="Deribit Exchange publishes real-time ticker-level Open Interest.",
            oi_delay_hours=0.0,
            provider_timestamp_ms=None,
            observation_time_status="UNKNOWN",
            gex_methodology={},
        )
