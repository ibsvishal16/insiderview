"""Unified FYERS Provider integrating Auth, Historical Candles, Catalog, and Live Feed.
"""

from typing import Any, Callable, Dict, List, Optional
import logging

from .config import FyersConfig
from .auth import FyersAuthManager
from .candles import FyersHistoricalCandles
from .live import FyersLiveFeed
from .catalog import CORE_FYERS_INSTRUMENTS

logger = logging.getLogger(__name__)


class FyersProvider:
    """Provider facade for FYERS API v3."""

    def __init__(self, config: Optional[FyersConfig] = None, on_tick_callback: Optional[Callable[[dict], None]] = None):
        self._config = config or FyersConfig()
        self._auth = FyersAuthManager(self._config)
        self._candles = FyersHistoricalCandles(self._auth)
        self._live = FyersLiveFeed(self._auth, on_tick_callback=on_tick_callback)

    @property
    def config(self) -> FyersConfig:
        return self._config

    @property
    def auth_manager(self) -> FyersAuthManager:
        return self._auth

    @property
    def is_connected(self) -> bool:
        return self._live.is_connected

    def update_config(self, config: FyersConfig) -> None:
        self._config = config
        self._auth.update_config(config)

    async def test_connection(self) -> Dict[str, Any]:
        if not self._config.is_configured:
            return {
                "success": False,
                "message": "FYERS credentials (App ID, Secret Key, FYERS ID, PIN, TOTP Key or Access Token) required.",
                "authenticated": False,
            }

        ok, token, err = await self._auth.login()
        if ok and token:
            return {
                "success": True,
                "message": "FYERS API connection successful. Access token active.",
                "authenticated": True,
                "tokenExpiresAt": self._config.token_expires_at,
            }
        return {
            "success": False,
            "message": err or "Failed to authenticate with FYERS.",
            "authenticated": False,
        }

    async def fetch_candles(
        self,
        symbol: str,
        timeframe: str = "1m",
        from_date: Optional[str] = None,
        to_date: Optional[str] = None,
        limit: int = 1000,
    ) -> List[Dict[str, Any]]:
        return await self._candles.fetch_candles(
            symbol=symbol,
            timeframe=timeframe,
            from_date=from_date,
            to_date=to_date,
            limit=limit,
        )

    def get_catalog_instruments(self) -> List[Dict[str, Any]]:
        return CORE_FYERS_INSTRUMENTS

    async def start(self) -> None:
        if self._config.enabled and self._config.is_configured:
            await self._live.start()

    async def stop(self) -> None:
        await self._live.stop()

    async def subscribe(self, symbol: str) -> None:
        await self._live.subscribe(symbol)

    async def unsubscribe(self, symbol: str) -> None:
        await self._live.unsubscribe(symbol)
