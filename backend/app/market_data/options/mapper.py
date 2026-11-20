"""Centralized Underlying Symbol Mapping System for Options Chains.

Maps application instruments and user selections to their authorized real options chain underlying.
Enforces strict boundaries: Unsupported CFD/Forex symbols are explicitly rejected and never
mapped to unrelated exchange options.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal


@dataclass(frozen=True)
class UnderlyingMapping:
    is_supported: bool
    underlying: str | None
    provider: str
    target_options_adapter: str | None
    contract_multiplier: float
    asset_category: str
    quote_currency: str
    rejection_reason: str | None = None


# Authoritative crypto options supported underlyings
SUPPORTED_CRYPTO_UNDERLYINGS: dict[str, dict[str, str | float]] = {
    "BTC": {
        "canonical": "BTC",
        "multiplier": 1.0,
        "quote": "USD",
    },
    "ETH": {
        "canonical": "ETH",
        "multiplier": 1.0,
        "quote": "USD",
    },
    "SOL": {
        "canonical": "SOL",
        "multiplier": 1.0,
        "quote": "USD",
    },
    "XRP": {
        "canonical": "XRP",
        "multiplier": 1.0,
        "quote": "USD",
    },
    "AVAX": {
        "canonical": "AVAX",
        "multiplier": 1.0,
        "quote": "USD",
    },
    "TRX": {
        "canonical": "TRX",
        "multiplier": 1.0,
        "quote": "USD",
    },
    "HYPE": {
        "canonical": "HYPE",
        "multiplier": 1.0,
        "quote": "USD",
    },
    "XAUT": {
        "canonical": "XAUT",
        "multiplier": 0.001,
        "quote": "USD",
    },
}

# Index options (Indian Markets: Fyers / Samco when integrated)
SUPPORTED_INDEX_UNDERLYINGS: dict[str, dict[str, str | float]] = {
    "NIFTY": {
        "canonical": "NIFTY",
        "multiplier": 25.0,
        "quote": "INR",
    },
    "BANKNIFTY": {
        "canonical": "BANKNIFTY",
        "multiplier": 15.0,
        "quote": "INR",
    },
}


def resolve_underlying_mapping(
    instrument_id: str | None = None,
    symbol: str | None = None,
    data_provider: str | None = None,
    asset_category: str | None = None,
) -> UnderlyingMapping:
    """Resolve an application instrument to its authentic options underlying.

    Returns an UnderlyingMapping indicating whether real options data is available,
    the target provider adapter, and the exact contract multiplier.
    """
    prov = (data_provider or "").strip().upper()
    sym = (symbol or "").strip().upper()
    inst_id = (instrument_id or "").strip().upper()

    # If instrument ID contains provider, extract it
    if ":" in inst_id:
        parts = inst_id.split(":")
        if not prov:
            prov = parts[0]
        if not sym and len(parts) >= 3:
            sym = parts[2]

    # Clean symbol: strip prefixes and common suffixes
    clean_sym = sym.replace("B-", "").replace(".PRO", "").replace("M", "")

    # 1. EXNESS / FOREX / CFD GUARD:
    # Exness Forex, Commodities, Stocks, and Crypto CFDs do NOT have exchange-traded options.
    # Strict Boundary: Never cross-map Deribit/Delta exchange options to Exness CFDs.
    if (
        prov.startswith("EXNESS")
        or inst_id.startswith("EXNESS")
        or "EXNESS" in prov
        or asset_category in ("FOREX", "CFD")
    ):
        return UnderlyingMapping(
            is_supported=False,
            underlying=None,
            provider=prov or "EXNESS",
            target_options_adapter=None,
            contract_multiplier=1.0,
            asset_category=asset_category or "CFD",
            quote_currency="USD",
            rejection_reason="Options chain unavailable for Exness instruments (including Forex, Crypto CFDs, and Commodities).",
        )

    # Forex pairs (e.g. EURUSD, GBPUSD, USDJPY, XAUUSD) from any non-options provider
    FOREX_CURRENCIES = {
        "EURUSD", "GBPUSD", "USDJPY", "AUDUSD", "USDCAD", "USDCHF", "NZDUSD",
        "EURGBP", "EURJPY", "GBPJPY", "XAUUSD", "XAGUSD", "USOIL", "UKOIL",
    }
    if clean_sym in FOREX_CURRENCIES:
        return UnderlyingMapping(
            is_supported=False,
            underlying=None,
            provider=prov or "UNSUPPORTED",
            target_options_adapter=None,
            contract_multiplier=1.0,
            asset_category="FOREX",
            quote_currency="USD",
            rejection_reason=f"No exchange-traded options chain available for {clean_sym}.",
        )

    # Extract clean base symbol (e.g. BTCUSDT -> BTC, SOL_USDC -> SOL)
    base_sym = clean_sym
    for suffix in ("USDT", "USDC", "BUSD", "USD"):
        if base_sym.endswith(suffix) and len(base_sym) > len(suffix):
            base_sym = base_sym[:-len(suffix)]
            break

    # 2. Crypto & Real Options Mapping:
    crypto_underlying = None
    if base_sym in SUPPORTED_CRYPTO_UNDERLYINGS:
        crypto_underlying = base_sym
    elif clean_sym in SUPPORTED_CRYPTO_UNDERLYINGS:
        crypto_underlying = clean_sym
    else:
        for k in sorted(SUPPORTED_CRYPTO_UNDERLYINGS.keys(), key=len, reverse=True):
            if k in clean_sym:
                crypto_underlying = k
                break

    if crypto_underlying in SUPPORTED_CRYPTO_UNDERLYINGS:
        spec = SUPPORTED_CRYPTO_UNDERLYINGS[crypto_underlying]

        # Check provider-specific support
        if prov in ("COINDCX", "DELTA", "DELTA_INDIA"):
            # Delta India supports BTC, ETH, and XAUT
            if crypto_underlying in ("BTC", "ETH", "XAUT"):
                return UnderlyingMapping(
                    is_supported=True,
                    underlying=str(spec["canonical"]),
                    provider="COINDCX",
                    target_options_adapter="DELTA_INDIA",
                    contract_multiplier=float(spec["multiplier"]),
                    asset_category="CRYPTO" if crypto_underlying != "XAUT" else "COMMODITIES",
                    quote_currency=str(spec["quote"]),
                    rejection_reason=None,
                )
            else:
                return UnderlyingMapping(
                    is_supported=False,
                    underlying=None,
                    provider="COINDCX",
                    target_options_adapter=None,
                    contract_multiplier=float(spec["multiplier"]),
                    asset_category="CRYPTO",
                    quote_currency="USD",
                    rejection_reason=f"Options chain is not supported for {crypto_underlying} on Delta Exchange India / CoinDCX (supported: BTC, ETH, XAUT).",
                )
        elif prov == "BINANCE":
            # Deribit is the options adapter for crypto options when chart provider is Binance
            if crypto_underlying in ("BTC", "ETH", "SOL", "XRP", "AVAX", "TRX", "HYPE"):
                return UnderlyingMapping(
                    is_supported=True,
                    underlying=str(spec["canonical"]),
                    provider="BINANCE",
                    target_options_adapter="DERIBIT",
                    contract_multiplier=float(spec["multiplier"]),
                    asset_category="CRYPTO",
                    quote_currency=str(spec["quote"]),
                    rejection_reason=None,
                )
            else:
                return UnderlyingMapping(
                    is_supported=False,
                    underlying=None,
                    provider="BINANCE",
                    target_options_adapter=None,
                    contract_multiplier=float(spec["multiplier"]),
                    asset_category="CRYPTO",
                    quote_currency="USD",
                    rejection_reason=f"Options chain is not supported for {crypto_underlying} from Binance/Deribit.",
                )
        else:
            # Deribit native
            if crypto_underlying in ("BTC", "ETH", "SOL", "XRP", "AVAX", "TRX", "HYPE"):
                return UnderlyingMapping(
                    is_supported=True,
                    underlying=str(spec["canonical"]),
                    provider="DERIBIT",
                    target_options_adapter="DERIBIT",
                    contract_multiplier=float(spec["multiplier"]),
                    asset_category="CRYPTO",
                    quote_currency=str(spec["quote"]),
                    rejection_reason=None,
                )
            else:
                return UnderlyingMapping(
                    is_supported=False,
                    underlying=None,
                    provider="DERIBIT",
                    target_options_adapter=None,
                    contract_multiplier=float(spec["multiplier"]),
                    asset_category="CRYPTO",
                    quote_currency="USD",
                    rejection_reason=f"Options chain is not supported for {crypto_underlying} on Deribit.",
                )

    # 3. Indian Index / Equity Options (Fyers / Samco when integrated)
    for idx_key, idx_spec in SUPPORTED_INDEX_UNDERLYINGS.items():
        if idx_key in clean_sym:
            if prov in ("FYERS", "SAMCO"):
                return UnderlyingMapping(
                    is_supported=True,
                    underlying=str(idx_spec["canonical"]),
                    provider=prov,
                    target_options_adapter=prov,
                    contract_multiplier=float(idx_spec["multiplier"]),
                    asset_category="INDEX",
                    quote_currency=str(idx_spec["quote"]),
                    rejection_reason=None,
                )

    # 4. All other unrecognized or unsupported instruments
    return UnderlyingMapping(
        is_supported=False,
        underlying=None,
        provider=prov or "UNKNOWN",
        target_options_adapter=None,
        contract_multiplier=1.0,
        asset_category=asset_category or "UNKNOWN",
        quote_currency="USD",
        rejection_reason=f"Options chain is not supported for {clean_sym or 'selected instrument'} from {prov or 'configured provider'}.",
    )
