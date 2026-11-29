"""Authentication and session management for FYERS API v3.

Supports:
1. Automated TOTP Login (App ID, Secret Key, FYERS ID, PIN, TOTP Key) with daily token caching.
2. Direct Access Token input if provided.
"""

import asyncio
import base64
from datetime import datetime, timezone, timedelta
import hashlib
import json
import logging
import re
import time
from typing import Dict, Optional, Tuple
from urllib.parse import parse_qs, urlparse
import httpx
import pyotp

from app.diagnostics import log_event
from .config import FyersConfig

logger = logging.getLogger(__name__)

# FYERS V2/V3 internal authentication routes
BASE_AUTH_URL = "https://api-t2.fyers.in/vagator/v2"
URL_SEND_LOGIN_OTP = f"{BASE_AUTH_URL}/send_login_otp_v2"
URL_VERIFY_TOTP = f"{BASE_AUTH_URL}/verify_otp"
URL_VERIFY_PIN = f"{BASE_AUTH_URL}/verify_pin_v2"
URL_GENERATE_TOKEN = "https://api-t1.fyers.in/api/v3/token"
URL_TOKEN_VALIDATE = "https://api-t1.fyers.in/api/v3/validate-authcode"
URL_PROFILE = "https://api-t1.fyers.in/api/v3/profile"

_DEFAULT_429_COOLDOWN_SEC = 180.0
_GLOBAL_RATE_LIMIT_UNTIL: Dict[str, Tuple[float, str]] = {}


def _decode_jwt_expiry(token: str) -> Optional[str]:
    """Decode `exp` claim from a FYERS JWT into ISO-8601 UTC timestamp."""
    raw_jwt = token.split(":", 1)[1] if ":" in token else token
    parts = raw_jwt.split(".")
    if len(parts) != 3:
        return None
    try:
        padded = parts[1] + ("=" * (-len(parts[1]) % 4))
        payload = json.loads(base64.urlsafe_b64decode(padded).decode("utf-8"))
        exp = payload.get("exp")
        if exp is None:
            return None
        return datetime.fromtimestamp(int(exp), tz=timezone.utc).isoformat()
    except Exception:
        return None


def _b64_encode(value: str) -> str:
    """Encode an ASCII credential field using Base64 for Vagator v2 endpoints."""
    return base64.b64encode(value.encode("utf-8")).decode("ascii")


def _normalize_totp_key(raw_key: str) -> str:
    """Strip whitespace and uppercase a Base32 TOTP secret key."""
    return re.sub(r"\s+", "", raw_key).upper()


def _extract_fyers_error(response: httpx.Response, default_message: str) -> str:
    """Extract FYERS JSON error detail alongside HTTP status when a step fails."""
    try:
        payload = response.json()
        if isinstance(payload, dict):
            msg = payload.get("message") or payload.get("errmsg") or payload.get("error")
            if isinstance(msg, str) and msg.strip():
                return f"{default_message}: {msg.strip()} (HTTP {response.status_code})"
    except Exception:
        pass
    return f"{default_message} (HTTP {response.status_code})"


def _extract_auth_code_from_url(url_value: str) -> Optional[str]:
    """Extract auth_code (or code) query parameter from a FYERS redirect URL."""
    if not url_value:
        return None
    params = parse_qs(urlparse(url_value).query)
    return params.get("auth_code", [None])[0] or params.get("code", [None])[0]


class FyersAuthManager:
    """Manages FYERS API authentication tokens and session lifecycles."""

    def __init__(self, config: FyersConfig):
        self._config = config
        self._lock = asyncio.Lock()
        self._cooldown_until_monotonic: float = 0.0
        self._cooldown_until_epoch: float = 0.0
        self._cooldown_reason: Optional[str] = None
        self._consecutive_rate_limits: int = 0
        self._last_error: Optional[str] = None

    @property
    def config(self) -> FyersConfig:
        return self._config

    @property
    def last_error(self) -> Optional[str]:
        cooldown_rem = self.cooldown_remaining_seconds()
        if cooldown_rem > 0 and self._cooldown_reason:
            return f"{self._cooldown_reason}. Please wait {cooldown_rem}s or use Direct Access Token."
        return self._last_error

    def update_config(self, config: FyersConfig) -> None:
        prev_token = self._config.access_token
        self._config = config
        if config.access_token and not config.token_expires_at:
            exp_iso = _decode_jwt_expiry(config.access_token)
            if exp_iso:
                config.token_expires_at = exp_iso
        if config.access_token and config.access_token != prev_token and self.is_token_valid():
            self._last_error = None

    def cooldown_remaining_seconds(self) -> int:
        now = time.monotonic()
        rem = self._cooldown_until_monotonic - now
        fy_key = self._config.fyers_id.strip().upper()
        if fy_key and fy_key in _GLOBAL_RATE_LIMIT_UNTIL:
            g_until, _ = _GLOBAL_RATE_LIMIT_UNTIL[fy_key]
            rem = max(rem, g_until - now)
        if rem <= 0 and self._cooldown_until_epoch > 0:
            epoch_rem = self._cooldown_until_epoch - time.time()
            if epoch_rem > 0:
                rem = epoch_rem
                self._cooldown_until_monotonic = now + epoch_rem
        return max(0, int(rem + 0.999)) if rem > 0 else 0

    def export_cooldown_state(self) -> Optional[Dict[str, object]]:
        rem = self.cooldown_remaining_seconds()
        if rem <= 0:
            return None
        until_epoch = max(self._cooldown_until_epoch, time.time() + rem)
        return {
            "fyersId": self._config.fyers_id.strip().upper(),
            "untilEpochSec": until_epoch,
            "reason": self._cooldown_reason or "FYERS Login Step 1 rate-limited (HTTP 429)",
        }

    def restore_cooldown_state(
        self,
        *,
        fyers_id: str,
        until_epoch_sec: float,
        reason: Optional[str] = None,
    ) -> None:
        rem = float(until_epoch_sec) - time.time()
        if rem <= 0:
            return
        until_mono = time.monotonic() + rem
        msg = (reason or "FYERS Login Step 1 rate-limited (HTTP 429)").strip()
        self._cooldown_until_monotonic = max(self._cooldown_until_monotonic, until_mono)
        self._cooldown_until_epoch = max(self._cooldown_until_epoch, float(until_epoch_sec))
        self._cooldown_reason = msg
        self._last_error = f"{msg}. Please wait {int(rem + 0.999)}s or use Direct Access Token."
        fy_key = (fyers_id or self._config.fyers_id).strip().upper()
        if fy_key:
            _GLOBAL_RATE_LIMIT_UNTIL[fy_key] = (self._cooldown_until_monotonic, msg)

    def clear_cooldown(self) -> None:
        self._cooldown_until_monotonic = 0.0
        self._cooldown_until_epoch = 0.0
        self._cooldown_reason = None
        self._consecutive_rate_limits = 0
        self._last_error = None
        fy_key = self._config.fyers_id.strip().upper()
        if fy_key:
            _GLOBAL_RATE_LIMIT_UNTIL.pop(fy_key, None)

    def _record_rate_limit(self, response: httpx.Response, message: str) -> str:
        self._consecutive_rate_limits += 1
        retry_after = min(600.0, _DEFAULT_429_COOLDOWN_SEC * (2 ** min(self._consecutive_rate_limits - 1, 2)))
        raw_ra = response.headers.get("Retry-After")
        if raw_ra:
            try:
                retry_after = max(60.0, min(float(raw_ra), 1800.0))
            except Exception:
                pass
        until = time.monotonic() + retry_after
        self._cooldown_until_monotonic = until
        self._cooldown_until_epoch = time.time() + retry_after
        self._cooldown_reason = message
        fy_key = self._config.fyers_id.strip().upper()
        if fy_key:
            _GLOBAL_RATE_LIMIT_UNTIL[fy_key] = (until, message)
        log_event(
            "fyers_auth_rate_limited",
            f"{message} (cooling down {int(retry_after)}s)",
            level=30,
        )
        formatted = f"{message} (cooldown {int(retry_after)}s — wait or paste a Direct Access Token below)"
        self._last_error = formatted
        return formatted

    def is_token_valid(self) -> bool:
        if not self._config.access_token:
            return False
        exp_str = self._config.token_expires_at or _decode_jwt_expiry(self._config.access_token)
        if not exp_str:
            return True

        try:
            exp = datetime.fromisoformat(exp_str)
            now = datetime.now(timezone.utc)
            if exp.tzinfo is None:
                exp = exp.replace(tzinfo=timezone.utc)
            return now < (exp - timedelta(minutes=5))
        except Exception:
            return False

    async def get_valid_token(
        self, *, allow_auto_otp: bool = True
    ) -> Tuple[bool, Optional[str], Optional[str]]:
        async with self._lock:
            if self.is_token_valid() and self._config.access_token:
                self._last_error = None
                return True, self._config.access_token, None

            if not self._config.is_configured:
                err = "FYERS App ID, Secret Key, FYERS ID, PIN, and TOTP Key must be configured."
                self._last_error = err
                return False, None, err

            if not allow_auto_otp:
                err = self.last_error or "FYERS session token unavailable. Use Test & Verify Token or paste Direct Access Token."
                return False, None, err

            ok, token, err = await self._login_locked()
            self._last_error = None if ok else err
            if not ok and err:
                logger.warning("FYERS token acquisition failed: %s", err)
                log_event("fyers_auth_failed", err, level=30)
            return ok, token, err

    async def login(self, *, prefer_direct_token: bool = False) -> Tuple[bool, Optional[str], Optional[str]]:
        async with self._lock:
            ok, token, err = await self._login_locked(prefer_direct_token=prefer_direct_token)
            self._last_error = None if ok else err
            if not ok and err:
                logger.warning("FYERS login failed: %s", err)
                log_event("fyers_auth_failed", err, level=30)
            return ok, token, err

    async def _login_locked(self, *, prefer_direct_token: bool = False) -> Tuple[bool, Optional[str], Optional[str]]:
        # Use direct access token immediately if supplied as manual override or when TOTP is absent
        if self._config.access_token and len(self._config.access_token.strip()) > 20 and (
            prefer_direct_token or not self._config.totp_key.strip()
        ):
            tok = self._config.access_token.strip()
            exp_iso = _decode_jwt_expiry(tok)
            if exp_iso and not self.is_token_valid():
                if prefer_direct_token and not self._config.totp_key.strip():
                    return False, None, "Provided FYERS Direct Access Token appears expired."
            else:
                if exp_iso:
                    self._config.token_expires_at = exp_iso
                return True, tok, None

        # Refuse hammering FYERS login endpoints while an active HTTP 429 cooldown is running
        cooldown_rem = self.cooldown_remaining_seconds()
        if cooldown_rem > 0:
            fy_key = self._config.fyers_id.strip().upper()
            reason = self._cooldown_reason or _GLOBAL_RATE_LIMIT_UNTIL.get(fy_key, (0.0, "FYERS Login rate-limited (HTTP 429)"))[1]
            return False, None, f"{reason}. Please wait {cooldown_rem}s or use Direct Access Token."

        timeout = httpx.Timeout(self._config.request_timeout_sec)
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
        }

        try:
            async with httpx.AsyncClient(timeout=timeout, follow_redirects=False) as client:
                # Step 1: Send Login OTP (Vagator v2 expects Base64-encoded fy_id)
                fy_id = self._config.fyers_id.strip()
                step1_res = await client.post(
                    URL_SEND_LOGIN_OTP,
                    json={"fy_id": _b64_encode(fy_id), "app_id": "2"},
                    headers=headers,
                )
                if step1_res.status_code == 429:
                    return False, None, self._record_rate_limit(
                        step1_res,
                        _extract_fyers_error(step1_res, "FYERS Login Step 1 rate-limited"),
                    )
                if step1_res.status_code != 200:
                    return False, None, _extract_fyers_error(step1_res, "FYERS Login Step 1 failed")

                step1_data = step1_res.json()
                if step1_data.get("s") != "ok":
                    return False, None, step1_data.get("message") or "FYERS ID rejected in Step 1"
                request_key = step1_data.get("request_key") or (step1_data.get("data") or {}).get("request_key")
                if not request_key:
                    return False, None, "FYERS Login Step 1 did not return a request_key."

                # Step 2: Generate & Verify TOTP
                totp_secret = _normalize_totp_key(self._config.totp_key)
                try:
                    totp_now = pyotp.TOTP(totp_secret).now()
                except Exception:
                    return False, None, "Invalid TOTP 2FA Key format (must be a valid Base32 secret)."

                step2_res = await client.post(
                    URL_VERIFY_TOTP,
                    json={"request_key": request_key, "otp": totp_now},
                    headers=headers,
                )
                if step2_res.status_code == 429:
                    return False, None, self._record_rate_limit(
                        step2_res,
                        _extract_fyers_error(step2_res, "FYERS TOTP verification rate-limited"),
                    )
                if step2_res.status_code != 200:
                    return False, None, _extract_fyers_error(step2_res, "FYERS TOTP verification failed")

                step2_data = step2_res.json()
                if step2_data.get("s") != "ok":
                    return False, None, step2_data.get("message") or "Invalid TOTP Key"
                request_key_2 = step2_data.get("request_key") or (step2_data.get("data") or {}).get("request_key")
                if not request_key_2:
                    return False, None, "FYERS TOTP step did not return a request_key."

                # Step 3: Verify 4-Digit PIN (verify_pin_v2 expects Base64-encoded identifier)
                step3_res = await client.post(
                    URL_VERIFY_PIN,
                    json={
                        "request_key": request_key_2,
                        "identity_type": "pin",
                        "identifier": _b64_encode(self._config.pin.strip()),
                    },
                    headers=headers,
                )
                if step3_res.status_code == 429:
                    return False, None, self._record_rate_limit(
                        step3_res,
                        _extract_fyers_error(step3_res, "FYERS PIN verification rate-limited"),
                    )
                if step3_res.status_code != 200:
                    return False, None, _extract_fyers_error(step3_res, "FYERS PIN verification failed")

                step3_data = step3_res.json()
                if step3_data.get("s") != "ok":
                    return False, None, step3_data.get("message") or "Invalid 4-digit PIN"
                step3_access_token = (step3_data.get("data") or {}).get("access_token") or step3_data.get("access_token")
                if not step3_access_token:
                    return False, None, "FYERS PIN verification did not return an intermediate access token."

                # Step 4: Generate Auth Code via authenticated API v3 token endpoint
                app_id = self._config.app_id.strip()
                redirect_uri = self._config.redirect_uri.strip()
                if "-" in app_id:
                    base_app_id, app_type = app_id.rsplit("-", 1)
                else:
                    base_app_id, app_type = app_id, "100"

                step4_headers = {
                    **headers,
                    "Authorization": f"Bearer {step3_access_token}",
                }
                step4_payload = {
                    "fyers_id": fy_id,
                    "app_id": base_app_id,
                    "redirect_uri": redirect_uri,
                    "appType": app_type,
                    "code_challenge": "",
                    "state": "sample_state",
                    "scope": "",
                    "nonce": "",
                    "response_type": "code",
                    "create_cookie": True,
                }
                step4_res = await client.post(
                    URL_GENERATE_TOKEN,
                    json=step4_payload,
                    headers=step4_headers,
                )
                auth_code = _extract_auth_code_from_url(step4_res.headers.get("Location", ""))
                if not auth_code and step4_res.status_code in (200, 308):
                    try:
                        j = step4_res.json()
                        if isinstance(j, dict):
                            data_obj = j.get("data") if isinstance(j.get("data"), dict) else {}
                            auth_code = (
                                j.get("auth_code")
                                or data_obj.get("auth_code")
                                or _extract_auth_code_from_url(
                                    j.get("Url") or j.get("url") or data_obj.get("Url") or data_obj.get("url") or ""
                                )
                            )
                    except Exception:
                        pass

                if not auth_code:
                    return False, None, _extract_fyers_error(
                        step4_res,
                        "Failed to retrieve authorization code from FYERS",
                    )

                # Step 5: Validate Auth Code to produce final Access Token
                app_secret = self._config.secret_key.strip()
                app_id_hash = hashlib.sha256(f"{app_id}:{app_secret}".encode("utf-8")).hexdigest()

                step5_payload = {
                    "grant_type": "authorization_code",
                    "appIdHash": app_id_hash,
                    "code": auth_code,
                }
                step5_res = await client.post(URL_TOKEN_VALIDATE, json=step5_payload, headers=headers)
                if step5_res.status_code != 200:
                    return False, None, _extract_fyers_error(step5_res, "FYERS token validation failed")

                step5_data = step5_res.json()
                if step5_data.get("s") != "ok" or not step5_data.get("access_token"):
                    return False, None, step5_data.get("message") or "Failed to generate access token"

                token = step5_data["access_token"]
                # Prefer JWT `exp` claim (daily FYERS expiry at 06:30 AM IST), fallback to +18h
                now_utc = datetime.now(timezone.utc)
                expires_at = _decode_jwt_expiry(token) or (now_utc + timedelta(hours=18)).isoformat()

                self._cooldown_until_monotonic = 0.0
                self._cooldown_until_epoch = 0.0
                self._cooldown_reason = None
                self._consecutive_rate_limits = 0
                self._last_error = None
                _GLOBAL_RATE_LIMIT_UNTIL.pop(fy_id.upper(), None)

                self._config.access_token = token
                self._config.token_expires_at = expires_at
                logger.info("Successfully generated FYERS API v3 access token.")
                log_event("fyers_auth_success", "Generated FYERS API v3 access token")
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
