"""Authentication and session management for FYERS API v3.

Supports:
1. Automated TOTP Login (App ID, Secret Key, FYERS ID, PIN, TOTP Key) with daily token caching.
2. Direct Access Token input if provided.
"""

import asyncio
from datetime import datetime, timezone, timedelta
import logging
from typing import Dict, Optional, Tuple
from urllib.parse import parse_qs, urlparse
import httpx
import pyotp

from .config import FyersConfig

logger = logging.getLogger(__name__)

# FYERS V2/V3 internal authentication routes
BASE_AUTH_URL = "https://api-t2.fyers.in/vagator/v2"
URL_SEND_LOGIN_OTP = f"{BASE_AUTH_URL}/send_login_otp"
URL_VERIFY_TOTP = f"{BASE_AUTH_URL}/verify_otp"
URL_VERIFY_PIN = f"{BASE_AUTH_URL}/verify_pin"
URL_TOKEN_VALIDATE = "https://api-t1.fyers.in/api/v3/token"


class FyersAuthManager:
    """Manages FYERS API authentication tokens and session lifecycles."""

    def __init__(self, config: FyersConfig):
        self._config = config
        self._lock = asyncio.Lock()

    @property
    def config(self) -> FyersConfig:
        return self._config

    def update_config(self, config: FyersConfig) -> None:
        self._config = config

    def is_token_valid(self) -> bool:
        if not self._config.access_token:
            return False
        if not self._config.token_expires_at:
            return True

        try:
            exp = datetime.fromisoformat(self._config.token_expires_at)
            now = datetime.now(timezone.utc)
            if exp.tzinfo is None:
                exp = exp.replace(tzinfo=timezone.utc)
            return now < (exp - timedelta(minutes=5))
        except Exception:
            return False

    async def get_valid_token(self) -> Tuple[bool, Optional[str], Optional[str]]:
        async with self._lock:
            if self.is_token_valid() and self._config.access_token:
                return True, self._config.access_token, None

            if not self._config.is_configured:
                return False, None, "FYERS App ID, Secret Key, FYERS ID, PIN, and TOTP Key must be configured."

            return await self._login_locked()

    async def login(self) -> Tuple[bool, Optional[str], Optional[str]]:
        async with self._lock:
            return await self._login_locked()

    async def _login_locked(self) -> Tuple[bool, Optional[str], Optional[str]]:
        # If user explicitly supplied a direct access token
        if self._config.access_token and len(self._config.access_token) > 20 and not self._config.totp_key:
            return True, self._config.access_token, None

        timeout = httpx.Timeout(self._config.request_timeout_sec)
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
        }

        try:
            async with httpx.AsyncClient(timeout=timeout, follow_redirects=False) as client:
                # Step 1: Send Login OTP
                fy_id = self._config.fyers_id.strip()
                step1_res = await client.post(
                    URL_SEND_LOGIN_OTP,
                    json={"fy_id": fy_id, "app_id": "2"},
                    headers=headers,
                )
                if step1_res.status_code != 200:
                    return False, None, f"FYERS Login Step 1 failed (HTTP {step1_res.status_code})"

                step1_data = step1_res.json()
                if step1_data.get("s") != "ok":
                    return False, None, step1_data.get("message") or "FYERS ID rejected in Step 1"
                request_key = step1_data.get("request_key")

                # Step 2: Generate & Verify TOTP
                totp_now = pyotp.TOTP(self._config.totp_key.strip()).now()
                step2_res = await client.post(
                    URL_VERIFY_TOTP,
                    json={"request_key": request_key, "otp": totp_now},
                    headers=headers,
                )
                if step2_res.status_code != 200:
                    return False, None, f"FYERS TOTP verification failed (HTTP {step2_res.status_code})"

                step2_data = step2_res.json()
                if step2_data.get("s") != "ok":
                    return False, None, step2_data.get("message") or "Invalid TOTP Key"
                request_key_2 = step2_data.get("data", {}).get("request_key")

                # Step 3: Verify 4-Digit PIN
                step3_res = await client.post(
                    URL_VERIFY_PIN,
                    json={
                        "request_key": request_key_2,
                        "identity_type": "pin",
                        "pin": self._config.pin.strip(),
                    },
                    headers=headers,
                )
                if step3_res.status_code != 200:
                    return False, None, f"FYERS PIN verification failed (HTTP {step3_res.status_code})"

                step3_data = step3_res.json()
                if step3_data.get("s") != "ok":
                    return False, None, step3_data.get("message") or "Invalid 4-digit PIN"

                # Step 4: Generate Auth Code via authorize endpoint
                app_id = self._config.app_id.strip()
                redirect_uri = self._config.redirect_uri.strip()
                auth_url = (
                    f"https://api-t1.fyers.in/api/v3/generate-authcode"
                    f"?client_id={app_id}&redirect_uri={redirect_uri}&response_type=code&state=sample_state"
                )

                step4_res = await client.get(auth_url)
                auth_code = None
                if step4_res.status_code in (302, 303):
                    loc = step4_res.headers.get("Location", "")
                    parsed = urlparse(loc)
                    params = parse_qs(parsed.query)
                    auth_code = params.get("auth_code", [None])[0]
                elif step4_res.status_code == 200:
                    # Some responses return JSON with auth_code or redirectUrl
                    try:
                        j = step4_res.json()
                        auth_code = j.get("auth_code") or parse_qs(urlparse(j.get("Url", "")).query).get("auth_code", [None])[0]
                    except Exception:
                        pass

                if not auth_code:
                    return False, None, "Failed to retrieve authorization code from FYERS."

                # Step 5: Validate Auth Code to produce Access Token
                import hashlib
                app_secret = self._config.secret_key.strip()
                app_id_hash = hashlib.sha256(f"{app_id}:{app_secret}".encode("utf-8")).hexdigest()

                step5_payload = {
                    "grant_type": "authorization_code",
                    "appIdHash": app_id_hash,
                    "code": auth_code,
                }
                step5_res = await client.post(URL_TOKEN_VALIDATE, json=step5_payload, headers=headers)
                if step5_res.status_code != 200:
                    return False, None, f"FYERS token validation failed (HTTP {step5_res.status_code})"

                step5_data = step5_res.json()
                if step5_data.get("s") != "ok" or not step5_data.get("access_token"):
                    return False, None, step5_data.get("message") or "Failed to generate access token"

                token = step5_data["access_token"]
                # FYERS tokens expire daily at 06:30 AM
                now_utc = datetime.now(timezone.utc)
                expires_at = (now_utc + timedelta(hours=18)).isoformat()

                self._config.access_token = token
                self._config.token_expires_at = expires_at
                logger.info("Successfully generated FYERS API v3 access token.")
                return True, token, None

        except httpx.TimeoutException:
            return False, None, "Connection to FYERS API timed out."
        except Exception as exc:
            logger.exception("Exception during FYERS authentication: %s", exc)
            return False, None, f"FYERS authentication error: {str(exc)}"

    def get_auth_headers(self) -> Dict[str, str]:
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json",
        }
        if self._config.access_token:
            # FYERS v3 Authorization format: "<app_id>:<access_token>"
            auth_val = f"{self._config.app_id}:{self._config.access_token}" if ":" not in self._config.access_token else self._config.access_token
            headers["Authorization"] = auth_val
        return headers

    def clear_session(self) -> None:
        self._config.access_token = None
        self._config.token_expires_at = None
