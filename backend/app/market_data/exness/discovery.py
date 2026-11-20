"""Exness Forex Instrument Discovery Adapter."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

import httpx

from app.db.instruments_catalog import INITIAL_INSTRUMENTS
from app.diagnostics import log_event
from app.market_data.coindcx_discovery import NormalizedInstrument
from app.market_data.exness.auth import ExnessAuthenticationService
from app.market_data.exness.config import ExnessConfig
from app.market_data.exness.normalizer import ExnessDataNormalizer


class ExnessInstrumentDiscovery:
    """Discovers and normalizes Exness Forex instruments into `EXNESS:FOREX:<SYMBOL>`."""

    def __init__(
        self,
        *,
        config: ExnessConfig,
        auth_service: ExnessAuthenticationService,
    ) -> None:
        self.config = config
        self.auth_service = auth_service

    def list_catalog_fallback(self) -> list[NormalizedInstrument]:
        """Return the 20 baseline Forex instruments with explicit `OFFLINE_CATALOG` / auth status."""
        now_iso = datetime.now(timezone.utc).isoformat()
        status_label = (
            "CREDENTIALS_REQUIRED"
            if not self.config.has_credentials()
            else ("ENDPOINT_UNSPECIFIED" if not self.config.rest_base_url else "OFFLINE_CATALOG")
        )
        items: list[NormalizedInstrument] = []
        for row in INITIAL_INSTRUMENTS:
            if row.get("asset_category") != "FOREX":
                continue
            symbol = ExnessDataNormalizer.normalize_symbol(str(row["symbol"]))
            suffix = self.config.symbol_suffix or ""
            items.append(
                NormalizedInstrument(
                    id=ExnessDataNormalizer.to_composite_id(symbol),
                    provider="EXNESS_API",
                    product_type="FOREX",
                    symbol=symbol,
                    provider_symbol=f"{symbol}{suffix}",
                    provider_pair=symbol,
                    display_name=str(row["display_name"]),
                    asset_category="FOREX",
                    base_currency=str(row["base_currency"]),
                    quote_currency=str(row["quote_currency"]),
                    margin_currency=None,
                    pip_size=float(row["pip_size"]),
                    price_precision=int(row["price_precision"]),
                    quantity_precision=0,
                    is_active=bool(row.get("is_active", True)),
                    feed_status=status_label,
                    last_discovered_at=now_iso,
                    raw_metadata={"catalogSeedId": row["id"], "requiresAuth": True},
                )
            )
        return items

    async def discover_instruments(
        self,
        *,
        http_client: httpx.AsyncClient | None = None,
    ) -> dict[str, Any]:
        """Discover instruments via configured Exness API or return honest blocked status."""
        if not self.config.has_credentials():
            return {
                "status": "CREDENTIALS_REQUIRED",
                "instruments": self.list_catalog_fallback(),
                "errorCode": "EXNESS_CREDENTIALS_REQUIRED",
                "error": "Exness API credentials required to query live Forex specifications.",
            }
        if not self.config.rest_base_url:
            return {
                "status": "ENDPOINT_UNSPECIFIED",
                "instruments": self.list_catalog_fallback(),
                "errorCode": "EXNESS_ENDPOINT_REQUIRED",
                "error": "Official Exness REST base URL required from Personal Area API Developer Portal.",
            }

        auth_status = await self.auth_service.authenticate(http_client=http_client)
        if auth_status.state != "AUTHENTICATED":
            return {
                "status": "AUTH_FAILED",
                "instruments": self.list_catalog_fallback(),
                "errorCode": "EXNESS_AUTH_FAILED",
                "error": auth_status.lastError or "Exness authentication failed.",
            }

        url = f"{self.config.rest_base_url}{self.config.instruments_path}"
        headers = self.auth_service.build_signed_headers(
            method="GET",
            path=self.config.instruments_path,
        )
        owns_client = http_client is None
        client = http_client or httpx.AsyncClient(timeout=self.config.request_timeout_sec)
        try:
            resp = await client.get(url, headers=headers)
            resp.raise_for_status()
            raw_payload = resp.json()
            raw_rows = (
                raw_payload.get("instruments")
                if isinstance(raw_payload, dict)
                else raw_payload
            )
            if not isinstance(raw_rows, list):
                raise ValueError("Unexpected Exness instruments payload format")

            now_iso = datetime.now(timezone.utc).isoformat()
            normalized: list[NormalizedInstrument] = []
            seen: set[str] = set()
            for item in raw_rows:
                if not isinstance(item, dict):
                    continue
                raw_sym = str(item.get("symbol") or item.get("name") or "").strip()
                if not raw_sym:
                    continue
                canon = ExnessDataNormalizer.normalize_symbol(raw_sym)
                comp_id = ExnessDataNormalizer.to_composite_id(canon)
                if comp_id in seen:
                    continue
                seen.add(comp_id)
                prec, pip = ExnessDataNormalizer.infer_precision_and_pip(canon)
                base_ccy = canon[:3]
                quote_ccy = canon[3:6]
                normalized.append(
                    NormalizedInstrument(
                        id=comp_id,
                        provider="EXNESS_API",
                        product_type="FOREX",
                        symbol=canon,
                        provider_symbol=raw_sym,
                        provider_pair=canon,
                        display_name=str(item.get("description") or f"{base_ccy} / {quote_ccy}"),
                        asset_category="FOREX",
                        base_currency=base_ccy,
                        quote_currency=quote_ccy,
                        margin_currency=None,
                        pip_size=float(item.get("pipSize") or pip),
                        price_precision=int(item.get("digits") or prec),
                        quantity_precision=0,
                        is_active=bool(item.get("active", True)),
                        feed_status="DISCOVERED_HTTP",
                        last_discovered_at=now_iso,
                        raw_metadata=item,
                    )
                )
            return {
                "status": "OK",
                "instruments": normalized,
                "errorCode": None,
                "error": None,
            }
        except Exception as exc:
            log_event("exness_discovery_failed", f"Exness discovery error: {exc}", level=40)
            return {
                "status": "FAILED",
                "instruments": self.list_catalog_fallback(),
                "errorCode": "EXNESS_DISCOVERY_ERROR",
                "error": str(exc),
            }
        finally:
            if owns_client:
                await client.aclose()

    async def discover_access_points(
        self,
        *,
        http_client: httpx.AsyncClient | None = None,
    ) -> dict[str, Any]:
        """Query official Exness Key Management Gateway DNS hostnames for account Access Points.

        Requirement 1: Gateway hostnames from Exness Key Management DNS widget:
          Main: https://api.exness.com
          Alternative: https://api.exness-api.com
        Requirement 2: Signed discovery request:
          GET /v1/trading/access-point?account_id={account_id}
        Requirement 3: Extract access_point from response.
        Requirement 4 & 5: REST API Base URL and WebSocket connection host derived from access_point.
        Requirement 6: Live ticks path:
          /v1/server-events/accounts/{account_id}/ws/ticks
        Requirement 12: Zero HMAC fallback.
        """
        if not self.config.has_credentials():
            return {
                "resolved": False,
                "error": "Exness API credentials (Account ID, API Key, API Secret) required for discovery.",
            }

        if not self.auth_service.is_ed25519():
            return {
                "resolved": False,
                "error": "Invalid API Secret: Exness Trader API requires a 32-byte Ed25519 private key (hex or base64). HMAC is not supported.",
            }

        # Requirement 1: Exact Gateway hostnames from Key Management DNS configuration
        gateways = [
            "https://api.exness.com",
            "https://api.exness-api.com",
        ]

        account_id = str(self.config.account_id or "").strip()
        path = f"/v1/trading/access-point?account_id={account_id}"

        owns_client = http_client is None
        client = http_client or httpx.AsyncClient(timeout=min(self.config.request_timeout_sec, 10.0))
        last_err: str | None = None

        try:
            for gw in gateways:
                discovery_url = f"{gw}{path}"
                try:
                    signed_headers = self.auth_service.build_signed_headers(
                        method="GET",
                        path=path,
                    )
                    resp = await client.get(
                        discovery_url,
                        headers=signed_headers,
                    )
                    if resp.status_code == 200:
                        data = resp.json()
                        # Requirement 3: Extract access_point
                        access_point = (
                            data.get("access_point")
                            or data.get("accessPoint")
                            or data.get("restEndpoint")
                            or data.get("restUrl")
                        )
                        if access_point and isinstance(access_point, str) and access_point.strip():
                            ap = access_point.strip().rstrip("/")
                            # Normalize REST base URL
                            rest_url = ap if ap.startswith("http") else f"https://{ap}"
                            
                            # Requirement 5 & 6: Derive WebSocket connection host from access_point
                            # and documented live ticks path: /v1/server-events/accounts/{account_id}/ws/ticks
                            from urllib.parse import urlparse
                            parsed = urlparse(rest_url)
                            ws_host = parsed.netloc or parsed.path
                            ws_url = f"wss://{ws_host}/v1/server-events/accounts/{account_id}/ws/ticks"

                            return {
                                "resolved": True,
                                "gateway": gw,
                                "access_point": ap,
                                "rest_url": rest_url,
                                "ws_url": ws_url,
                                "raw": data,
                            }
                        else:
                            last_err = f"Gateway {gw} returned 200 OK but response missing 'access_point': {data}"
                    elif resp.status_code in (401, 403):
                        detail_msg = ""
                        try:
                            body_json = resp.json()
                            err_desc = body_json.get("description") or body_json.get("error_message") or body_json.get("message")
                            if err_desc:
                                detail_msg = f": {err_desc}"
                        except Exception:
                            if resp.status_code == 403 and "cloudflare" in resp.text.lower():
                                detail_msg = ": Gateway access denied by Cloudflare WAF"
                        return {
                            "resolved": False,
                            "error": f"Gateway authentication rejected (HTTP {resp.status_code}){detail_msg or ': Invalid Exness API credentials or Ed25519 signature'}",
                            "httpStatus": resp.status_code,
                        }
                    else:
                        last_err = f"Gateway {gw} returned HTTP {resp.status_code}: {resp.text[:200]}"
                except Exception as exc:
                    last_err = f"Gateway {gw} connection error: {type(exc).__name__} ({exc})"

            return {
                "resolved": False,
                "error": last_err or "Exness Key Management Gateways unreachable",
            }
        finally:
            if owns_client:
                await client.aclose()
