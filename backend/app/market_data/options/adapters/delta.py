"""Delta Exchange India Options Adapter (CoinDCX / Delta India).

Fetches genuine crypto options from Delta Exchange India (api.india.delta.exchange).
Directly normalizes Delta India contract feeds without silent fallback to Deribit.
"""

from __future__ import annotations

from datetime import datetime, timezone
import logging
import time
from typing import Any
import httpx

from app.market_data.http_pool import borrowed_http_client
from app.market_data.options.adapters.base import BaseOptionsAdapter
from app.market_data.options.calculator import (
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


def parse_delta_india_expiry(expiry_str: str) -> tuple[datetime, float]:
    """Parses Delta India expiry string (DDMMYY e.g. '251226') to UTC datetime and DTE."""
    now = datetime.now(timezone.utc)
    if len(expiry_str) != 6 or not expiry_str.isdigit():
        return now, 0.0

    day = int(expiry_str[0:2])
    month = int(expiry_str[2:4])
    year = int(expiry_str[4:6]) + 2000

    try:
        # Delta India options settle at 12:00 UTC (17:30 IST)
        expiry_dt = datetime(year, month, day, 12, 0, 0, tzinfo=timezone.utc)
    except ValueError:
        return now, 0.0

    diff_sec = (expiry_dt - now).total_seconds()
    dte = max(0.01, diff_sec / 86400.0)
    return expiry_dt, dte


class DeltaOptionsAdapter(BaseOptionsAdapter):
    """Adapter for Delta Exchange India options (CoinDCX partner)."""

    BASE_URL = "https://api.india.delta.exchange/v2"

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

        # 1. Fetch live Delta India options tickers
        try:
            async with borrowed_http_client(timeout_sec=self.timeout_sec) as client:
                res = await client.get(
                    f"{self.BASE_URL}/tickers",
                    params={"contract_types": "call_options,put_options"},
                )
                if res.status_code != 200:
                    return self._create_unavailable_chain(
                        currency,
                        f"Delta Exchange India API returned HTTP {res.status_code}",
                        spot_price,
                    )
                payload = res.json()
        except Exception as exc:
            logger.warning("Delta Exchange India options API connection failed: %s", exc)
            return self._create_unavailable_chain(
                currency,
                f"Delta Exchange India feed unavailable: {exc}",
                spot_price,
            )

        tickers = payload.get("result", [])
        if not tickers:
            return self._create_unavailable_chain(
                currency,
                "Delta Exchange India returned an empty tickers payload.",
                spot_price,
            )

        # 2. Filter matching tickers for the requested underlying
        matching_tickers = [
            t for t in tickers
            if t.get("underlying_asset_symbol", "").upper() == currency
            and t.get("product_trading_status") == "operational"
        ]

        if not matching_tickers:
            return self._create_unavailable_chain(
                currency,
                f"No operational option contracts found for currency {currency} on Delta Exchange India.",
                spot_price,
            )

        # 3. Group contracts by expiry code (DDMMYY)
        contracts_by_expiry: dict[str, list[dict[str, Any]]] = {}
        detected_spot = spot_price or 0.0
        latest_timestamp_ms = 0

        for t in matching_tickers:
            sym = t.get("symbol", "")
            parts = sym.split("-")
            # Expected format: C-BTC-95000-251226 or P-BTC-95000-251226
            if len(parts) != 4:
                continue

            side_prefix = parts[0].upper()
            if side_prefix not in ("C", "P"):
                continue

            try:
                strike_val = float(t.get("strike_price") or parts[2])
            except (ValueError, TypeError):
                continue

            exp_code = parts[3].upper()

            if not detected_spot and t.get("spot_price"):
                try:
                    detected_spot = float(t["spot_price"])
                except (ValueError, TypeError):
                    pass

            raw_ts = t.get("timestamp") or 0
            # Microseconds to milliseconds
            ts_ms = int(raw_ts / 1000) if raw_ts > 1_000_000_000_000_000 else int(raw_ts)
            if ts_ms > latest_timestamp_ms:
                latest_timestamp_ms = ts_ms

            quotes = t.get("quotes") or {}
            greeks = t.get("greeks") or {}

            contracts_by_expiry.setdefault(exp_code, []).append({
                "symbol": sym,
                "strike": strike_val,
                "side": OptionSide.CALL if side_prefix == "C" else OptionSide.PUT,
                "expiry_code": exp_code,
                "oi": float(t.get("oi") or 0.0),
                "volume": float(t.get("volume") or 0.0),
                "mark_price": float(t.get("mark_price") or 0.0),
                "bid": float(quotes["best_bid"]) if quotes.get("best_bid") is not None else None,
                "ask": float(quotes["best_ask"]) if quotes.get("best_ask") is not None else None,
                "mark_iv": float(quotes.get("mark_iv") or 0.0) * 100.0 if quotes.get("mark_iv") else 0.0,
                "delta": float(greeks["delta"]) if greeks.get("delta") is not None else None,
                "gamma": float(greeks["gamma"]) if greeks.get("gamma") is not None else None,
                "theta": float(greeks["theta"]) if greeks.get("theta") is not None else None,
                "vega": float(greeks["vega"]) if greeks.get("vega") is not None else None,
                "timestamp_ms": ts_ms,
            })

        if not contracts_by_expiry:
            return self._create_unavailable_chain(
                currency,
                "Unable to parse valid contracts from Delta Exchange India response.",
                detected_spot,
            )

        effective_spot = detected_spot or (spot_price or 1000.0)

        # 4. Build available expiries metadata
        expiry_meta_list: list[dict[str, Any]] = []
        for exp_code in sorted(contracts_by_expiry.keys(), key=lambda c: parse_delta_india_expiry(c)[0]):
            exp_dt, dte = parse_delta_india_expiry(exp_code)
            formatted = f"{exp_dt.day:02d} {exp_dt.strftime('%b').upper()} {exp_dt.year}"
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
            target_expiry = available_expiry_codes[0]

        target_meta = next((m for m in expiry_meta_list if m["code"] == target_expiry), expiry_meta_list[0])
        exp_dt, target_dte = parse_delta_india_expiry(target_expiry)

        # 5. Group target expiry contracts into StrikeRows
        expiry_contracts = contracts_by_expiry[target_expiry]
        strikes_map: dict[float, dict[str, Any]] = {}

        for c_data in expiry_contracts:
            k = c_data["strike"]
            if k not in strikes_map:
                strikes_map[k] = {"call": None, "put": None}

            is_call = c_data["side"] == OptionSide.CALL
            contract = OptionContract(
                symbol=c_data["symbol"],
                strike=k,
                side=c_data["side"],
                expiry=target_expiry,
                expiry_timestamp_ms=int(exp_dt.timestamp() * 1000),
                dte=target_dte,
                open_interest=c_data["oi"],
                volume=c_data["volume"],
                bid=round(c_data["bid"], 2) if c_data["bid"] is not None else None,
                ask=round(c_data["ask"], 2) if c_data["ask"] is not None else None,
                mark_price=round(c_data["mark_price"], 2),
                iv=round(c_data["mark_iv"], 2),
                delta=round(c_data["delta"], 4) if c_data["delta"] is not None else 0.0,
                gamma=round(c_data["gamma"], 8) if c_data["gamma"] is not None else 0.0,
                theta=round(c_data["theta"], 2) if c_data["theta"] is not None else 0.0,
                vega=round(c_data["vega"], 2) if c_data["vega"] is not None else 0.0,
                multiplier=1.0,
            )

            if is_call:
                strikes_map[k]["call"] = contract
            else:
                strikes_map[k]["put"] = contract

        sorted_strike_prices = sorted(strikes_map.keys())
        strike_rows: list[StrikeRow] = []
        tot_call_oi = 0.0
        tot_put_oi = 0.0

        for k in sorted_strike_prices:
            pair = strikes_map[k]
            call_c = pair["call"] or OptionContract(
                symbol=f"C-{currency}-{int(k) if k.is_integer() else k}-{target_expiry}",
                strike=k,
                side=OptionSide.CALL,
                expiry=target_expiry,
                expiry_timestamp_ms=int(exp_dt.timestamp() * 1000),
                dte=target_dte,
                open_interest=0.0,
                multiplier=1.0,
            )
            put_c = pair["put"] or OptionContract(
                symbol=f"P-{currency}-{int(k) if k.is_integer() else k}-{target_expiry}",
                strike=k,
                side=OptionSide.PUT,
                expiry=target_expiry,
                expiry_timestamp_ms=int(exp_dt.timestamp() * 1000),
                dte=target_dte,
                open_interest=0.0,
                multiplier=1.0,
            )

            dist_pct = ((k - effective_spot) / effective_spot) * 100.0
            row = StrikeRow(
                strike=k,
                is_atm=False,
                distance_from_spot_pct=dist_pct,
                call=call_c,
                put=put_c,
                net_oi=round(call_c.open_interest - put_c.open_interest, 2),
            )
            strike_rows.append(row)
            tot_call_oi += call_c.open_interest
            tot_put_oi += put_c.open_interest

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

        # Freshness evaluation
        if latest_timestamp_ms > 0:
            is_stale, freshness_status = evaluate_chain_freshness(latest_timestamp_ms)
            observation_time_status = "CONFIRMED"
        else:
            is_stale = False
            freshness_status = OptionStatus.UNKNOWN_FRESHNESS
            observation_time_status = "UNKNOWN"

        coverage = determine_coverage_status(strike_rows, requested_scope_count=20)

        gex_methodology = {
            "model_name": "Modelled Dealer Gamma Exposure Proxy",
            "formula": "CallGEX = CallOI * Gamma * Spot^2 * Multiplier * 0.01; PutGEX = PutOI * Gamma * Spot^2 * Multiplier * 0.01; NetGEX = CallGEX - PutGEX",
            "units": "USD exposure per 1% move in underlying spot price",
            "sign_convention": "Dealers assumed short options (+NetGEX dampens volatility, -NetGEX accelerates volatility)",
            "contract_multiplier": 1.0,
            "dealer_position_verified": False,
            "underlying_assumptions": "Proxy model assuming retail is net long options and market makers are net short options. Actual proprietary dealer inventory is unknown.",
            "oi_freshness": "EXCHANGE_LIVE",
            "iv_source": "Delta India mark_iv",
            "expiration_aggregation": "Per-expiry cross-sectional strike aggregation",
        }

        return NormalizedOptionsChain(
            underlying=currency,
            provider="DELTA_INDIA",
            exchange="DELTA_INDIA",
            spot_price=round(effective_spot, 2),
            spot_change_24h_pct=0.0,
            status=freshness_status,
            status_reason=None if not is_stale else "Delta Exchange India feed timestamp exceeds 300s freshness limit.",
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
            source="DELTA_INDIA_API",
            data_provenance=DataProvenance.EXCHANGE_REAL,
            updated_at_ms=latest_timestamp_ms or now_ms,
            is_stale=is_stale,
            price_status=freshness_status,
            iv_status=freshness_status,
            oi_status=freshness_status,
            gex_status=OptionStatus.MODELLED,
            oi_freshness_policy="Delta Exchange India publishes real-time ticker-level Open Interest.",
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
            provider="DELTA_INDIA",
            exchange="DELTA_INDIA",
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
            source="DELTA_INDIA_API",
            data_provenance=DataProvenance.UNAVAILABLE,
            updated_at_ms=now_ms,
            is_stale=False,
            price_status=OptionStatus.UNAVAILABLE,
            iv_status=OptionStatus.UNAVAILABLE,
            oi_status=OptionStatus.UNAVAILABLE,
            gex_status=OptionStatus.UNAVAILABLE,
            oi_freshness_policy="Delta Exchange India publishes real-time ticker-level Open Interest.",
            oi_delay_hours=0.0,
            provider_timestamp_ms=None,
            observation_time_status="UNKNOWN",
            gex_methodology={},
        )
