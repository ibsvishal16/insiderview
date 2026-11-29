"""Unified FYERS Provider integrating Auth, Historical Candles, Catalog, and Live Feed.
"""

from typing import Any, Callable, Dict, List, Optional
import logging

from .config import FyersConfig
from .auth import FyersAuthManager
from .candles import FyersHistoricalCandles
from .live import FyersLiveFeed, StateCallback, TickCallback
from .catalog import ALL_FYERS_INSTRUMENTS
from .symbols import normalize_fyers_symbol

logger = logging.getLogger(__name__)


class FyersProvider:
    """Provider facade for FYERS API v3."""

    def __init__(
        self,
        config: Optional[FyersConfig] = None,
        on_tick_callback: Optional[TickCallback] = None,
        on_depth_callback: Optional[TickCallback] = None,
        on_state_change_callback: Optional[StateCallback] = None,
    ):
        self._config = config or FyersConfig()
        self._auth = FyersAuthManager(self._config)
        self._candles = FyersHistoricalCandles(self._auth)
        self._live = FyersLiveFeed(
            self._auth,
            on_tick_callback=on_tick_callback,
            on_depth_callback=on_depth_callback,
            on_state_change_callback=on_state_change_callback,
        )

    def set_callbacks(
        self,
        *,
        on_tick_callback: Optional[TickCallback] = None,
        on_depth_callback: Optional[TickCallback] = None,
        on_state_change_callback: Optional[StateCallback] = None,
    ) -> None:
        self._live.set_callbacks(
            on_tick_callback=on_tick_callback,
            on_depth_callback=on_depth_callback,
            on_state_change_callback=on_state_change_callback,
        )

    @property
    def live_feed(self) -> FyersLiveFeed:
        return self._live

    @property
    def last_candles_error(self) -> Optional[str]:
        return self._candles.last_error

    @property
    def candles_cooldown_remaining_seconds(self) -> int:
        return self._candles.cooldown_remaining_seconds()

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
        self._live.reset_auth_pause()
        self._candles.clear_cooldown()

    async def test_connection(self, *, prefer_direct_token: bool = False) -> Dict[str, Any]:
        if not self._config.is_configured:
            return {
                "success": False,
                "message": "FYERS credentials (App ID, Secret Key, FYERS ID, PIN, TOTP Key or Access Token) required.",
                "authenticated": False,
            }

        if prefer_direct_token:
            ok, token, err = await self._auth.login(prefer_direct_token=True)
        else:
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
        provider_symbol: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        return await self._candles.fetch_candles(
            symbol=symbol,
            timeframe=timeframe,
            from_date=from_date,
            to_date=to_date,
            limit=limit,
            provider_symbol=provider_symbol,
        )

    def get_catalog_instruments(self) -> List[Dict[str, Any]]:
        return ALL_FYERS_INSTRUMENTS

    def get_stream_status(self) -> Dict[str, Any]:
        return {
            "provider": "FYERS",
            "state": self._live.state,
            "active_channels": sorted(self._live.subscribed_symbols),
            "subscription_count": len(self._live.subscribed_symbols),
            "last_error": self._live.last_error,
            "authenticated": self._auth.config.has_session,
        }

    async def start(self) -> None:
        if self._config.enabled and self._config.is_configured:
            await self._live.start()

    async def stop(self) -> None:
        await self._live.stop()

    async def subscribe(self, symbol: str, *, provider_symbol: Optional[str] = None) -> Dict[str, Any]:
        if not self._config.is_configured:
            return {
                "status": "AUTH_REQUIRED",
                "channelName": normalize_fyers_symbol(symbol, provider_symbol),
                "streamState": "DISCONNECTED",
                "error": "FYERS credentials required (Settings -> FYERS Indian Market Settings).",
            }
        ok, _, err = await self._auth.get_valid_token()
        if not ok:
            return {
                "status": "AUTH_FAILED",
                "channelName": normalize_fyers_symbol(symbol, provider_symbol),
                "streamState": "ERROR",
                "error": err or "FYERS authentication failed.",
            }
        fyers_sym = await self._live.subscribe(normalize_fyers_symbol(symbol, provider_symbol))
        effective_state = "CONNECTED" if self._live.is_connected else (
            self._live.state if self._live.state in ("CONNECTING", "CONNECTED", "RECONNECTING", "ERROR") else "CONNECTING"
        )
        return {
            "status": "SUBSCRIBED",
            "channelName": fyers_sym,
            "streamState": effective_state,
            "error": self._live.last_error,
        }

    async def unsubscribe(self, symbol: str, *, provider_symbol: Optional[str] = None) -> None:
        await self._live.unsubscribe(normalize_fyers_symbol(symbol, provider_symbol))
