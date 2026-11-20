"""Binance Spot & USD-M Futures Instrument Catalog.

Defines the crypto instruments available in Insiderview Desktop powered by Binance Level 2 data.
All symbols are matched with their exact Spot and Futures contract specifications.
"""

from __future__ import annotations

from typing import TypedDict


class BinanceInstrumentMeta(TypedDict):
    symbol: str
    display_name: str
    base_currency: str
    quote_currency: str
    pip_size: float
    price_precision: int
    quantity_precision: int
    spot_symbol: str
    futures_symbol: str
    has_spot: bool
    has_futures: bool


BINANCE_CRYPTO_SYMBOLS: list[BinanceInstrumentMeta] = [
    {
        "symbol": "BTCUSDT",
        "display_name": "Bitcoin / Tether US",
        "base_currency": "BTC",
        "quote_currency": "USDT",
        "pip_size": 0.01,
        "price_precision": 2,
        "quantity_precision": 3,
        "spot_symbol": "BTCUSDT",
        "futures_symbol": "BTCUSDT",
        "has_spot": True,
        "has_futures": True,
    },
    {
        "symbol": "ETHUSDT",
        "display_name": "Ethereum / Tether US",
        "base_currency": "ETH",
        "quote_currency": "USDT",
        "pip_size": 0.01,
        "price_precision": 2,
        "quantity_precision": 3,
        "spot_symbol": "ETHUSDT",
        "futures_symbol": "ETHUSDT",
        "has_spot": True,
        "has_futures": True,
    },
    {
        "symbol": "BNBUSDT",
        "display_name": "BNB / Tether US",
        "base_currency": "BNB",
        "quote_currency": "USDT",
        "pip_size": 0.01,
        "price_precision": 2,
        "quantity_precision": 2,
        "spot_symbol": "BNBUSDT",
        "futures_symbol": "BNBUSDT",
        "has_spot": True,
        "has_futures": True,
    },
    {
        "symbol": "SOLUSDT",
        "display_name": "Solana / Tether US",
        "base_currency": "SOL",
        "quote_currency": "USDT",
        "pip_size": 0.01,
        "price_precision": 2,
        "quantity_precision": 2,
        "spot_symbol": "SOLUSDT",
        "futures_symbol": "SOLUSDT",
        "has_spot": True,
        "has_futures": True,
    },
    {
        "symbol": "XRPUSDT",
        "display_name": "XRP / Tether US",
        "base_currency": "XRP",
        "quote_currency": "USDT",
        "pip_size": 0.0001,
        "price_precision": 4,
        "quantity_precision": 1,
        "spot_symbol": "XRPUSDT",
        "futures_symbol": "XRPUSDT",
        "has_spot": True,
        "has_futures": True,
    },
    {
        "symbol": "ADAUSDT",
        "display_name": "Cardano / Tether US",
        "base_currency": "ADA",
        "quote_currency": "USDT",
        "pip_size": 0.0001,
        "price_precision": 4,
        "quantity_precision": 1,
        "spot_symbol": "ADAUSDT",
        "futures_symbol": "ADAUSDT",
        "has_spot": True,
        "has_futures": True,
    },
    {
        "symbol": "DOGEUSDT",
        "display_name": "Dogecoin / Tether US",
        "base_currency": "DOGE",
        "quote_currency": "USDT",
        "pip_size": 0.00001,
        "price_precision": 5,
        "quantity_precision": 0,
        "spot_symbol": "DOGEUSDT",
        "futures_symbol": "DOGEUSDT",
        "has_spot": True,
        "has_futures": True,
    },
    {
        "symbol": "AVAXUSDT",
        "display_name": "Avalanche / Tether US",
        "base_currency": "AVAX",
        "quote_currency": "USDT",
        "pip_size": 0.01,
        "price_precision": 2,
        "quantity_precision": 2,
        "spot_symbol": "AVAXUSDT",
        "futures_symbol": "AVAXUSDT",
        "has_spot": True,
        "has_futures": True,
    },
    {
        "symbol": "DOTUSDT",
        "display_name": "Polkadot / Tether US",
        "base_currency": "DOT",
        "quote_currency": "USDT",
        "pip_size": 0.001,
        "price_precision": 3,
        "quantity_precision": 2,
        "spot_symbol": "DOTUSDT",
        "futures_symbol": "DOTUSDT",
        "has_spot": True,
        "has_futures": True,
    },
    {
        "symbol": "LINKUSDT",
        "display_name": "Chainlink / Tether US",
        "base_currency": "LINK",
        "quote_currency": "USDT",
        "pip_size": 0.001,
        "price_precision": 3,
        "quantity_precision": 2,
        "spot_symbol": "LINKUSDT",
        "futures_symbol": "LINKUSDT",
        "has_spot": True,
        "has_futures": True,
    },
    {
        "symbol": "LTCUSDT",
        "display_name": "Litecoin / Tether US",
        "base_currency": "LTC",
        "quote_currency": "USDT",
        "pip_size": 0.01,
        "price_precision": 2,
        "quantity_precision": 3,
        "spot_symbol": "LTCUSDT",
        "futures_symbol": "LTCUSDT",
        "has_spot": True,
        "has_futures": True,
    },
    {
        "symbol": "BCHUSDT",
        "display_name": "Bitcoin Cash / Tether US",
        "base_currency": "BCH",
        "quote_currency": "USDT",
        "pip_size": 0.01,
        "price_precision": 2,
        "quantity_precision": 3,
        "spot_symbol": "BCHUSDT",
        "futures_symbol": "BCHUSDT",
        "has_spot": True,
        "has_futures": True,
    },
    {
        "symbol": "ATOMUSDT",
        "display_name": "Cosmos / Tether US",
        "base_currency": "ATOM",
        "quote_currency": "USDT",
        "pip_size": 0.001,
        "price_precision": 3,
        "quantity_precision": 2,
        "spot_symbol": "ATOMUSDT",
        "futures_symbol": "ATOMUSDT",
        "has_spot": True,
        "has_futures": True,
    },
    {
        "symbol": "UNIUSDT",
        "display_name": "Uniswap / Tether US",
        "base_currency": "UNI",
        "quote_currency": "USDT",
        "pip_size": 0.001,
        "price_precision": 3,
        "quantity_precision": 2,
        "spot_symbol": "UNIUSDT",
        "futures_symbol": "UNIUSDT",
        "has_spot": True,
        "has_futures": True,
    },
    {
        "symbol": "NEARUSDT",
        "display_name": "NEAR Protocol / Tether US",
        "base_currency": "NEAR",
        "quote_currency": "USDT",
        "pip_size": 0.001,
        "price_precision": 3,
        "quantity_precision": 1,
        "spot_symbol": "NEARUSDT",
        "futures_symbol": "NEARUSDT",
        "has_spot": True,
        "has_futures": True,
    },
    {
        "symbol": "PEPEUSDT",
        "display_name": "Pepe / Tether US",
        "base_currency": "PEPE",
        "quote_currency": "USDT",
        "pip_size": 0.00000001,
        "price_precision": 8,
        "quantity_precision": 0,
        "spot_symbol": "PEPEUSDT",
        "futures_symbol": "1000PEPEUSDT",
        "has_spot": True,
        "has_futures": True,
    },
    {
        "symbol": "SUIUSDT",
        "display_name": "Sui / Tether US",
        "base_currency": "SUI",
        "quote_currency": "USDT",
        "pip_size": 0.0001,
        "price_precision": 4,
        "quantity_precision": 1,
        "spot_symbol": "SUIUSDT",
        "futures_symbol": "SUIUSDT",
        "has_spot": True,
        "has_futures": True,
    },
    {
        "symbol": "ENAUSDT",
        "display_name": "Ethena / Tether US",
        "base_currency": "ENA",
        "quote_currency": "USDT",
        "pip_size": 0.0001,
        "price_precision": 4,
        "quantity_precision": 1,
        "spot_symbol": "ENAUSDT",
        "futures_symbol": "ENAUSDT",
        "has_spot": True,
        "has_futures": True,
    },
    {
        "symbol": "AAVEUSDT",
        "display_name": "Aave / Tether US",
        "base_currency": "AAVE",
        "quote_currency": "USDT",
        "pip_size": 0.01,
        "price_precision": 2,
        "quantity_precision": 2,
        "spot_symbol": "AAVEUSDT",
        "futures_symbol": "AAVEUSDT",
        "has_spot": True,
        "has_futures": True,
    },
    {
        "symbol": "ARBUSDT",
        "display_name": "Arbitrum / Tether US",
        "base_currency": "ARB",
        "quote_currency": "USDT",
        "pip_size": 0.0001,
        "price_precision": 4,
        "quantity_precision": 1,
        "spot_symbol": "ARBUSDT",
        "futures_symbol": "ARBUSDT",
        "has_spot": True,
        "has_futures": True,
    },
    {
        "symbol": "INJUSDT",
        "display_name": "Injective / Tether US",
        "base_currency": "INJ",
        "quote_currency": "USDT",
        "pip_size": 0.001,
        "price_precision": 3,
        "quantity_precision": 2,
        "spot_symbol": "INJUSDT",
        "futures_symbol": "INJUSDT",
        "has_spot": True,
        "has_futures": True,
    },
    {
        "symbol": "ONDOUSDT",
        "display_name": "Ondo / Tether US",
        "base_currency": "ONDO",
        "quote_currency": "USDT",
        "pip_size": 0.0001,
        "price_precision": 4,
        "quantity_precision": 1,
        "spot_symbol": "ONDOUSDT",
        "futures_symbol": "ONDOUSDT",
        "has_spot": True,
        "has_futures": True,
    },
    {
        "symbol": "PAXGUSDT",
        "display_name": "PAX Gold / Tether US",
        "base_currency": "PAXG",
        "quote_currency": "USDT",
        "pip_size": 0.01,
        "price_precision": 2,
        "quantity_precision": 4,
        "spot_symbol": "PAXGUSDT",
        "futures_symbol": "PAXGUSDT",
        "has_spot": True,
        "has_futures": False,
    },
]

BINANCE_ALLOWED_SYMBOLS: frozenset[str] = frozenset(
    [item["symbol"] for item in BINANCE_CRYPTO_SYMBOLS]
    + [
        item["symbol"][:-4] + "USD"
        for item in BINANCE_CRYPTO_SYMBOLS
        if item["symbol"].endswith("USDT")
    ]
)


def resolve_binance_raw_symbol(symbol: str, product_type: str = "SPOT") -> str:
    """Resolve a client/catalog symbol (e.g. BTCUSD or BTCUSDT) to Binance's actual raw exchange symbol.

    Binance Spot REST & WS only list USDT pairs (e.g. BTCUSDT). Insiderview presents Spot
    pairs to users in USD (e.g. BTCUSD).
    Futures contracts use USDT (e.g. BTCUSDT), with PEPE mapped to 1000PEPEUSDT.
    """
    clean_sym = symbol.strip().upper()
    if ":" in clean_sym:
        parts = clean_sym.split(":")
        clean_sym = parts[-1]
        if len(parts) >= 2 and parts[1] in ("SPOT", "FUTURES"):
            product_type = parts[1]

    is_futures = product_type.upper() == "FUTURES"
    if is_futures:
        if clean_sym in ("PEPEUSDT", "PEPEUSD", "1000PEPEUSD"):
            return "1000PEPEUSDT"
        if clean_sym.endswith("USD") and not clean_sym.endswith("USDT"):
            return f"{clean_sym}T"
        return clean_sym

    # SPOT: map BTCUSD -> BTCUSDT
    if clean_sym.endswith("USD") and not clean_sym.endswith("USDT"):
        return f"{clean_sym}T"
    return clean_sym


def get_binance_records(product_type: str = "SPOT") -> list[dict]:
    """Generate normalized database instrument dictionaries for Binance Spot or Futures."""
    records = []
    is_futures = product_type.upper() == "FUTURES"
    for item in BINANCE_CRYPTO_SYMBOLS:
        if is_futures and not item["has_futures"]:
            continue
        if not is_futures and not item["has_spot"]:
            continue

        raw_sym = item["futures_symbol"] if is_futures else item["spot_symbol"]

        if is_futures:
            display_sym = item["symbol"]
            quote_curr = item["quote_currency"]
            disp_name = item["display_name"]
            margin_curr = "USDT"
        else:
            display_sym = (
                item["symbol"][:-4] + "USD"
                if item["symbol"].endswith("USDT")
                else item["symbol"]
            )
            quote_curr = "USD"
            disp_name = (
                item["display_name"]
                .replace("Tether US", "US Dollar")
                .replace("USDT", "USD")
            )
            margin_curr = None

        composite_id = f"BINANCE:{'FUTURES' if is_futures else 'SPOT'}:{display_sym}"

        records.append({
            "id": composite_id,
            "symbol": display_sym,
            "display_name": disp_name,
            "asset_category": "CRYPTO",
            "base_currency": item["base_currency"],
            "quote_currency": quote_curr,
            "data_provider": "BINANCE",
            "product_type": "FUTURES" if is_futures else "SPOT",
            "provider_symbol": raw_sym,
            "provider_pair": raw_sym,
            "margin_currency": margin_curr,
            "pip_size": item["pip_size"],
            "price_precision": item["price_precision"],
            "quantity_precision": item["quantity_precision"],
            "is_active": True,
            "feed_status": "OFFLINE_CATALOG",
        })
    return records
