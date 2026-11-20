"""Binance Market Data Integration for Insiderview Desktop."""

from app.market_data.binance.catalog import (
    BINANCE_ALLOWED_SYMBOLS,
    BINANCE_CRYPTO_SYMBOLS,
    BinanceInstrumentMeta,
    get_binance_records,
    resolve_binance_raw_symbol,
)
from app.market_data.binance.client import (
    BINANCE_TIMEFRAME_MAP,
    fetch_binance_klines,
    fetch_binance_klines_range,
    fetch_binance_orderbook_snapshot,
    fetch_binance_recent_trades,
)
from app.market_data.binance.ws import (
    BinanceSubscription,
    BinanceWebSocketAdapter,
)

from app.market_data.binance.dns_fallback import install_binance_dns_fallback

# Transparently hook DoH fallback for Indian ISPs / regional DNS blocks on Binance
install_binance_dns_fallback()

__all__ = [
    "BINANCE_ALLOWED_SYMBOLS",
    "BINANCE_CRYPTO_SYMBOLS",
    "BINANCE_TIMEFRAME_MAP",
    "BinanceInstrumentMeta",
    "BinanceSubscription",
    "BinanceWebSocketAdapter",
    "fetch_binance_klines",
    "fetch_binance_klines_range",
    "fetch_binance_orderbook_snapshot",
    "fetch_binance_recent_trades",
    "get_binance_records",
    "resolve_binance_raw_symbol",
]
