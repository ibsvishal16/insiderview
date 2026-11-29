"""FYERS Market Data Provider package.
"""

from .config import FyersConfig
from .auth import FyersAuthManager
from .candles import (
    FyersHistoricalCandles,
    FyersTimeframeCapability,
    resolve_fyers_timeframe_capability,
)
from .live import FyersLiveFeed
from .catalog import CORE_FYERS_INSTRUMENTS
from .provider import FyersProvider

__all__ = [
    "FyersConfig",
    "FyersAuthManager",
    "FyersHistoricalCandles",
    "FyersTimeframeCapability",
    "resolve_fyers_timeframe_capability",
    "FyersLiveFeed",
    "FyersProvider",
    "CORE_FYERS_INSTRUMENTS",
]
