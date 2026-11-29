"""Configuration management for FYERS API v3.
"""

from dataclasses import dataclass
from typing import Optional


@dataclass
class FyersConfig:
    """FYERS API v3 configuration parameters."""
    enabled: bool = False
    app_id: str = ""           # e.g., "XXXXXXXXXX-100"
    secret_key: str = ""       # App Secret Key
    fyers_id: str = ""         # Client ID / User ID (e.g. "XY12345")
    pin: str = ""              # 4-digit PIN
    totp_key: str = ""         # Secret string from 2FA TOTP setup
    redirect_uri: str = "https://trade.fyers.in/api-login/redirect-uri/index.html"
    access_token: Optional[str] = None
    token_expires_at: Optional[str] = None
    request_timeout_sec: float = 12.0
    data_url: str = "https://api-t1.fyers.in/data"

    @property
    def is_configured(self) -> bool:
        """Check if minimum required credentials for token generation or access are present."""
        has_direct_token = bool(self.access_token and self.access_token.strip())
        has_auto_totp = bool(
            self.app_id and self.app_id.strip() and
            self.secret_key and self.secret_key.strip() and
            self.fyers_id and self.fyers_id.strip() and
            self.pin and self.pin.strip() and
            self.totp_key and self.totp_key.strip()
        )
        return has_direct_token or has_auto_totp

    @property
    def has_session(self) -> bool:
        return bool(self.access_token and self.access_token.strip())

    def to_dict(self) -> dict:
        """Return non-secret settings only; runtime credentials must never be serialized."""
        return {
            "enabled": self.enabled,
            "app_id": self.app_id,
            "fyers_id": self.fyers_id,
            "redirect_uri": self.redirect_uri,
            "request_timeout_sec": self.request_timeout_sec,
            "data_url": self.data_url,
        }

    def to_view(
        self,
        *,
        last_error: Optional[str] = None,
        cooldown_remaining_sec: int = 0,
    ) -> dict:
        masked_app_id = (self.app_id[:4] + "..." + self.app_id[-4:]) if len(self.app_id) > 8 else (self.app_id or "")
        masked_secret = "***" if self.secret_key else ""
        masked_pin = "****" if self.pin else ""
        masked_totp = "***" if self.totp_key else ""
        masked_token = (self.access_token[:6] + "..." + self.access_token[-4:]) if (self.access_token and len(self.access_token) > 10) else None

        return {
            "enabled": self.enabled,
            "configured": self.is_configured,
            # App ID is a public client identifier; return it unmasked so editing a saved
            # configuration cannot accidentally persist the display mask as the real value.
            "appId": self.app_id,
            "appIdMasked": masked_app_id,
            "fyersId": self.fyers_id or "",
            "hasSecretKey": bool(self.secret_key),
            "hasPin": bool(self.pin),
            "hasTotpKey": bool(self.totp_key),
            "hasSession": self.has_session,
            "tokenMasked": masked_token,
            "tokenExpiresAt": self.token_expires_at,
            "redirectUri": self.redirect_uri,
            "lastError": last_error,
            "cooldownRemainingSec": max(0, int(cooldown_remaining_sec)),
        }
