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
    BinanceDataWitnessResult,
    BinanceRestRateLimitError,
    fetch_binance_agg_trades,
    fetch_binance_klines,
    fetch_binance_klines_range,
    fetch_binance_orderbook_snapshot,
    fetch_binance_recent_trades,
    verify_binance_data_witness,
)
from app.market_data.binance.ws import (
    BINANCE_FUTURES_WS_ENDPOINT,
    BINANCE_FUTURES_WS_PUBLIC_ENDPOINT,
    BINANCE_SPOT_WS_ENDPOINT,
    CANONICAL_INTEGRITY_STATUSES,
    RECOVERY_FIDELITY_STATUSES,
    BinanceConnectionDiagnostics,
    BinanceFeedInterruptionEvent,
    BinanceFeedStatusSnapshot,
    BinanceInstrumentFeedTracker,
    BinanceOverflowEvent,
    BinanceSubscription,
    BinanceTradeDeduplicator,
    BinanceWebSocketAdapter,
    DedupResult,
    resolve_binance_ws_endpoint,
    validate_binance_agg_trade_metadata,
)

from app.market_data.binance.dns_fallback import install_binance_dns_fallback

# Transparently hook DoH fallback for Indian ISPs / regional DNS blocks on Binance
install_binance_dns_fallback()

__all__ = [
    "BINANCE_ALLOWED_SYMBOLS",
    "BINANCE_CRYPTO_SYMBOLS",
    "BINANCE_FUTURES_WS_ENDPOINT",
    "BINANCE_FUTURES_WS_PUBLIC_ENDPOINT",
    "BINANCE_SPOT_WS_ENDPOINT",
    "BINANCE_TIMEFRAME_MAP",
    "BinanceRestRateLimitError",
    "CANONICAL_INTEGRITY_STATUSES",
    "RECOVERY_FIDELITY_STATUSES",
    "BinanceConnectionDiagnostics",
    "BinanceDataWitnessResult",
    "BinanceFeedInterruptionEvent",
    "BinanceFeedStatusSnapshot",
    "BinanceInstrumentFeedTracker",
    "BinanceInstrumentMeta",
    "BinanceOverflowEvent",
    "BinanceSubscription",
    "BinanceTradeDeduplicator",
    "BinanceWebSocketAdapter",
    "DedupResult",
    "fetch_binance_agg_trades",
    "fetch_binance_klines",
    "fetch_binance_klines_range",
    "fetch_binance_orderbook_snapshot",
    "fetch_binance_recent_trades",
    "get_binance_records",
    "resolve_binance_raw_symbol",
    "resolve_binance_ws_endpoint",
    "validate_binance_agg_trade_metadata",
    "verify_binance_data_witness",
]
