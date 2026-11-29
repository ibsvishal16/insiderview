"""Exness Provider Configuration (Environment-Only Secrets, Zero Hardcoded Endpoints)."""

from __future__ import annotations

from urllib.parse import urlparse
from typing import Any, Literal

from pydantic import Field, SecretStr, field_validator
from pydantic_settings import BaseSettings


class ExnessConfig(BaseSettings):
    """Configuration for direct Exness API integration.

    Security & Anti-Fabrication Guarantees:
    - Credentials and official developer portal endpoints are read strictly from
      `INSIDERVIEW_EXNESS_*` environment variables (never hardcoded).
    - Secrets (`api_key`, `api_secret`) are wrapped in `SecretStr` and masked
      in all logs, diagnostics, and status payloads.
    - Unverified REST/WebSocket URLs are NOT invented; both default to `None`
      until supplied from an eligible Personal Area Exness API Developer Portal.
    """

    enabled: bool = Field(default=False)
    environment: Literal["real", "demo"] = Field(default="real")
    account_id: str | None = Field(default=None)
    api_key: SecretStr | None = Field(default=None)
    api_secret: SecretStr | None = Field(default=None)
    rest_base_url: str | None = Field(default=None)
    ws_url: str | None = Field(default=None)
    auth_token_path: str = Field(default="/auth/token")
    instruments_path: str = Field(default="/instruments")
    candles_path: str = Field(default="/candles")
    symbol_suffix: str = Field(default="")
    request_timeout_sec: float = Field(default=15.0, ge=1.0, le=120.0)
    max_retries: int = Field(default=3, ge=1, le=10)
    stale_quote_timeout_sec: float = Field(default=30.0, ge=5.0, le=300.0)
    max_reconnect_delay_sec: float = Field(default=30.0, ge=1.0, le=300.0)
    max_quote_queue_size: int = Field(default=2000, ge=100, le=50000)

    model_config = {
        "env_prefix": "INSIDERVIEW_EXNESS_",
        "extra": "ignore",
    }

    @field_validator("rest_base_url")
    @classmethod
    def validate_rest_url(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip().rstrip("/")
        if not cleaned:
            return None
        parsed = urlparse(cleaned)
        if parsed.scheme not in ("https", "http") or not parsed.netloc:
            raise ValueError("Exness REST base URL must be an explicit http(s) URL")
        if parsed.scheme == "http" and parsed.hostname not in ("127.0.0.1", "localhost"):
            raise ValueError("Exness REST base URL must use HTTPS for non-loopback hosts")
        return cleaned

    @field_validator("ws_url")
    @classmethod
    def validate_ws_url(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            return None
        parsed = urlparse(cleaned)
        if parsed.scheme not in ("wss", "ws") or not parsed.netloc:
            raise ValueError("Exness WebSocket URL must be an explicit ws(s) URL")
        if parsed.scheme == "ws" and parsed.hostname not in ("127.0.0.1", "localhost"):
            raise ValueError("Exness WebSocket URL must use WSS for non-loopback hosts")
        return cleaned

    @field_validator("account_id")
    @classmethod
    def strip_optional_account_id(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None

    @field_validator("symbol_suffix")
    @classmethod
    def strip_symbol_suffix(cls, value: str | None) -> str:
        if value is None:
            return ""
        return value.strip()

    def has_credentials(self) -> bool:
        return bool(
            self.account_id
            and self.api_key is not None
            and self.api_key.get_secret_value().strip()
            and self.api_secret is not None
            and self.api_secret.get_secret_value().strip()
        )

    def has_official_endpoints(self) -> bool:
        return bool(self.rest_base_url and self.ws_url)

    def missing_requirements(self) -> list[str]:
        missing: list[str] = []
        if not self.account_id:
            missing.append("INSIDERVIEW_EXNESS_ACCOUNT_ID")
        if self.api_key is None or not self.api_key.get_secret_value().strip():
            missing.append("INSIDERVIEW_EXNESS_API_KEY")
        if self.api_secret is None or not self.api_secret.get_secret_value().strip():
            missing.append("INSIDERVIEW_EXNESS_API_SECRET")
        if not self.rest_base_url:
            missing.append("INSIDERVIEW_EXNESS_REST_BASE_URL")
        if not self.ws_url:
            missing.append("INSIDERVIEW_EXNESS_WS_URL")
        return missing

    def is_ready_for_live(self) -> bool:
        return self.has_credentials() and self.has_official_endpoints()

    def masked_account_id(self) -> str | None:
        if not self.account_id:
            return None
        if len(self.account_id) <= 4:
            return "***"
        return f"{'*' * (len(self.account_id) - 4)}{self.account_id[-4:]}"

    def to_safe_dict(self) -> dict[str, Any]:
        """Return diagnostics safe for UI/logging with zero secret values."""
        return {
            "enabled": self.enabled,
            "environment": self.environment,
            "accountIdMasked": self.masked_account_id(),
            "hasApiKey": bool(
                self.api_key is not None and self.api_key.get_secret_value().strip()
            ),
            "hasApiSecret": bool(
                self.api_secret is not None and self.api_secret.get_secret_value().strip()
            ),
            "hasRestBaseUrl": bool(self.rest_base_url),
            "hasWsUrl": bool(self.ws_url),
            "symbolSuffix": self.symbol_suffix or "",
            "isReady": self.is_ready_for_live(),
            "missingRequirements": self.missing_requirements(),
        }

    def __repr__(self) -> str:
        return f"ExnessConfig(env={self.environment!r}, ready={self.is_ready_for_live()})"
