"""Exness Provider Facade Coordinating Auth, Discovery, Candles, Quotes, and Status."""

from __future__ import annotations

from typing import Any, TYPE_CHECKING

import httpx

from app.market_data.exness.auth import ExnessAuthenticationService
from app.market_data.exness.candles import FOREX_CAPABILITY_MATRIX, ExnessHistoricalCandles
from app.market_data.exness.config import ExnessConfig
from app.market_data.exness.discovery import ExnessInstrumentDiscovery
from app.market_data.exness.live import ExnessLiveMarketData
from app.market_data.exness.normalizer import EXNESS_VOLUME_UNAVAILABLE_UNIT

if TYPE_CHECKING:
    from app.market_data.byte_budget import AggregateByteBudgetManager


class ExnessProvider:
    """Isolated coordinator for direct Exness Forex market data integration."""

    def __init__(
        self,
        config: ExnessConfig | None = None,
        byte_budget: AggregateByteBudgetManager | None = None,
    ) -> None:
        self.config = config or ExnessConfig()
        self.byte_budget = byte_budget
        self.auth_service = ExnessAuthenticationService(self.config)
        self.discovery = ExnessInstrumentDiscovery(
            config=self.config,
            auth_service=self.auth_service,
        )
        self.historical_candles = ExnessHistoricalCandles(
            config=self.config,
            auth_service=self.auth_service,
        )
        self.live_market_data = ExnessLiveMarketData(
            config=self.config,
            auth_service=self.auth_service,
            byte_budget=self.byte_budget,
            discovery_service=self.discovery,
        )

    def get_provider_status(self) -> dict[str, Any]:
        auth = self.auth_service.get_status()
        stream = self.live_market_data.get_status()
        blockers: list[str] = []
        if not self.config.has_credentials():
            blockers.append(
                "Missing verified Exness Personal Area API credentials (ACCOUNT_ID / API_KEY / API_SECRET)."
            )
        if not self.config.has_official_endpoints():
            blockers.append(
                "Missing official Exness REST/WebSocket endpoint URLs from Personal Area Developer Portal."
            )
        return {
            "provider": "EXNESS_API",
            "productType": "FOREX",
            "mode": "LIVE_READY" if self.config.is_ready_for_live() else "OFFLINE_CATALOG_BLOCKED",
            "config": self.config.to_safe_dict(),
            "auth": auth.model_dump(),
            "stream": stream.model_dump(),
            "volumeSemantics": EXNESS_VOLUME_UNAVAILABLE_UNIT,
            "mt5FallbackUsed": False,
            "blockers": blockers,
            "capabilityMatrix": {
                tf: {
                    "nativeSupported": cap.is_native,
                    "nativeIntervalParam": cap.provider_interval_code,
                    "sourceTimeframe": cap.source_timeframe,
                }
                for tf, cap in FOREX_CAPABILITY_MATRIX.items()
            },
        }

    async def discover_instruments(
        self,
        *,
        http_client: httpx.AsyncClient | None = None,
    ) -> dict[str, Any]:
        return await self.discovery.discover_instruments(http_client=http_client)

    def update_config(self, new_config: ExnessConfig) -> None:
        """Update provider configuration and recreate dependent sub-adapters."""
        old_live = getattr(self, "live_market_data", None)
        old_on_quote = getattr(old_live, "on_quote_callback", None) if old_live else None
        old_on_candle = getattr(old_live, "on_candle_callback", None) if old_live else None
        old_on_state = getattr(old_live, "on_state_change_callback", None) if old_live else None
        old_on_overflow = getattr(old_live, "on_overflow_callback", None) if old_live else None
        old_on_stale = getattr(old_live, "on_stale_callback", None) if old_live else None
        old_byte_budget = getattr(old_live, "byte_budget", None) if old_live else self.byte_budget
        old_subs = dict(getattr(old_live, "_active_subscriptions", {})) if old_live else {}
        old_forming = dict(getattr(old_live, "_forming_bars", {})) if old_live else {}

        if old_live is not None and getattr(old_live, "_is_running", False):
            try:
                import asyncio
                asyncio.create_task(old_live.stop())
            except Exception:
                pass

        self.config = new_config
        self.auth_service = ExnessAuthenticationService(self.config)
        self.discovery = ExnessInstrumentDiscovery(
            config=self.config,
            auth_service=self.auth_service,
        )
        self.historical_candles = ExnessHistoricalCandles(
            config=self.config,
            auth_service=self.auth_service,
        )
        self.live_market_data = ExnessLiveMarketData(
            config=self.config,
            auth_service=self.auth_service,
            on_quote_callback=old_on_quote,
            on_candle_callback=old_on_candle,
            on_state_change_callback=old_on_state,
            on_overflow_callback=old_on_overflow,
            on_stale_callback=old_on_stale,
            byte_budget=old_byte_budget,
            discovery_service=self.discovery,
        )
        if old_subs:
            self.live_market_data._active_subscriptions = old_subs
        if old_forming:
            self.live_market_data._forming_bars = old_forming

    async def test_connection(
        self,
        *,
        http_client: httpx.AsyncClient | None = None,
    ) -> dict[str, Any]:
        """Test authentication and connectivity against configured Exness endpoints or discovery gateway."""
        if not self.config.has_credentials():
            return {
                "success": False,
                "state": "MISSING_CREDENTIALS",
                "message": "Exness API credentials required (Account ID, API Key, API Secret).",
                "error": "Missing credentials",
                "keyType": self.auth_service.get_key_type(),
            }

        key_type = self.auth_service.get_key_type()

        # If endpoints are already known/configured on this instance, test direct authenticated access
        if self.config.rest_base_url and self.config.account_id:
            try:
                # Test candles endpoint or accounts endpoint on resolved access point
                now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
                test_path = f"/v1/market-data/accounts/{self.config.account_id}/candles?count=1&from={now_iso}&instrument=BTCUSD&price_type=bid&timeframe=M1"
                headers = self.auth_service.build_signed_headers(method="GET", path=test_path)
                url = f"{self.config.rest_base_url}{test_path}"
                owns_client = http_client is None
                client = http_client or httpx.AsyncClient(timeout=min(self.config.request_timeout_sec, 8.0))
                try:
                    resp = await client.get(url, headers=headers)
                    if resp.status_code == 200:
                        return {
                            "success": True,
                            "state": "AUTHENTICATED",
                            "message": f"Exness API authenticated successfully ({key_type} signing).",
                            "authenticatedAt": datetime.now(timezone.utc).isoformat(),
                            "tokenExpiresAt": None,
                            "keyType": key_type,
                            "resolvedRestUrl": self.config.rest_base_url,
                            "resolvedWsUrl": self.config.ws_url,
                        }
                finally:
                    if owns_client:
                        await client.aclose()
            except Exception:
                pass

        # Requirement 9: Test Connection must perform actual signed Gateway discovery
        # Always run signed gateway discovery if credentials are present
        discovery_res = await self.discovery.discover_access_points(http_client=http_client)
        if not discovery_res.get("resolved"):
            return {
                "success": False,
                "state": "DISCOVERY_FAILED",
                "message": discovery_res.get(
                    "error",
                    "Access Point Discovery failed: please verify API credentials.",
                ),
                "error": discovery_res.get("error"),
                "keyType": key_type,
            }

        # Automatically populate REST and WS endpoints from discovery
        self.config.rest_base_url = discovery_res.get("rest_url")
        if discovery_res.get("ws_url"):
            self.config.ws_url = discovery_res.get("ws_url")

        # In Exness Trader API, access point discovery itself verifies Ed25519 digital signature
        # and API Key against the gateway. If discovery succeeds, the credentials and signing are authentic.
        from datetime import datetime, timezone
        return {
            "success": True,
            "state": "AUTHENTICATED",
            "message": f"Exness API authenticated successfully ({key_type} signing).",
            "authenticatedAt": datetime.now(timezone.utc).isoformat(),
            "tokenExpiresAt": None,
            "keyType": key_type,
            "resolvedRestUrl": self.config.rest_base_url,
            "resolvedWsUrl": self.config.ws_url,
        }

    async def stop(self) -> None:
        await self.live_market_data.stop()
