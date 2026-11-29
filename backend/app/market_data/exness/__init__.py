"""Isolated Exness Forex Market Data Provider Package (Phase 4.1)."""

from app.market_data.exness.auth import ExnessAuthenticationService, ExnessAuthState, ExnessAuthStatus
from app.market_data.exness.candles import FOREX_CAPABILITY_MATRIX, ExnessHistoricalCandles
from app.market_data.exness.catalog import (
    ALL_EXNESS_INSTRUMENTS,
    EXNESS_FOREX_INSTRUMENTS,
    EXNESS_INDEX_INSTRUMENTS,
    EXNESS_STOCK_INSTRUMENTS,
)
from app.market_data.exness.config import ExnessConfig
from app.market_data.exness.discovery import ExnessInstrumentDiscovery
from app.market_data.exness.limits import (
    EndpointLimitsConfig,
    ExnessAccountLimits,
    ExnessLimitsService,
    ExnessRateLimitError,
    SharedTokenBucketRegistry,
    TokenBucketConfig,
)
from app.market_data.exness.live import (
    ExnessLiveMarketData,
    ExnessLiveStatus,
    ExnessQuoteOverflowEvent,
    ExnessStaleTransitionEvent,
)
from app.market_data.exness.normalizer import (
    EXNESS_FOREX_SYMBOLS,
    EXNESS_PRODUCT_TYPE,
    EXNESS_PROVIDER_ID,
    EXNESS_VOLUME_UNAVAILABLE_UNIT,
    ExnessDataNormalizer,
    ExnessHistoricalBar,
    ExnessQuoteTick,
)
from app.market_data.exness.provider import ExnessProvider

__all__ = [
    "ALL_EXNESS_INSTRUMENTS",
    "EXNESS_FOREX_INSTRUMENTS",
    "EXNESS_INDEX_INSTRUMENTS",
    "EXNESS_STOCK_INSTRUMENTS",
    "EXNESS_FOREX_SYMBOLS",
    "EXNESS_PRODUCT_TYPE",
    "EXNESS_PROVIDER_ID",
    "EXNESS_VOLUME_UNAVAILABLE_UNIT",
    "EndpointLimitsConfig",
    "ExnessAccountLimits",
    "ExnessAuthState",
    "ExnessAuthStatus",
    "ExnessAuthenticationService",
    "ExnessConfig",
    "ExnessDataNormalizer",
    "ExnessHistoricalBar",
    "ExnessHistoricalCandles",
    "ExnessInstrumentDiscovery",
    "ExnessLimitsService",
    "ExnessLiveMarketData",
    "ExnessLiveStatus",
    "ExnessProvider",
    "ExnessQuoteOverflowEvent",
    "ExnessRateLimitError",
    "SharedTokenBucketRegistry",
    "TokenBucketConfig",
    "ExnessQuoteTick",
    "ExnessStaleTransitionEvent",
    "FOREX_CAPABILITY_MATRIX",
]
