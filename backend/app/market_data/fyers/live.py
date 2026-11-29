"""Live market data adapter for FYERS WebSocket v3 (HSM Binary Protocol).

Connects directly to `wss://socket.fyers.in/hsm/v1-5/prod` using async `websockets`
and official FYERS API v3 HSM token resolution + binary frame serialization.
"""

from __future__ import annotations

import asyncio
import base64
import inspect
import json
import logging
import struct
import time
from typing import Any, Awaitable, Callable, Dict, List, Optional, Set, Tuple

import httpx
import websockets

from app.diagnostics import log_event
from .auth import FyersAuthManager
from .symbols import (
    DATA_VAL,
    DEPTH_VAL,
    EXCH_SEG_DICT,
    INDEX_HSM_DICT,
    INDEX_VAL,
    LITE_VAL,
    normalize_fyers_symbol,
)

logger = logging.getLogger(__name__)

FYERS_HSM_WS_URL = "wss://socket.fyers.in/hsm/v1-5/prod"
FYERS_SYMBOL_TOKEN_URL = "https://api-t1.fyers.in/data/symbol-token"
FYERS_INDEX_HSM_MAP_URL = "https://public.fyers.in/sym_details/index_hsm_mapping.json"
FYERS_HSM_SOURCE = "PythonSDK-3.3.0"
FYERS_DEFAULT_CHANNEL = 11
FYERS_INT32_SENTINEL = -2147483648
FYERS_CUSTOM_MSG_RESP_TYPE = 51

TickCallback = Callable[[dict[str, Any]], Any]
StateCallback = Callable[[str, Optional[str]], Any]


def infer_fyers_quote_rule_side(
    *,
    ltp: float,
    bid: Optional[float],
    ask: Optional[float],
    prev_ltp: Optional[float] = None,
) -> Tuple[Optional[bool], str]:
    """Classify trade aggressor via Lee-Ready Quote Rule with Tick Rule fallback.

    Returns `(is_buyer_maker, aggressor_side)`:
    - `(False, "BUY")`: trade executed at/above best Ask (or upper half of spread / uptick)
    - `(True, "SELL")`: trade executed at/below best Bid (or lower half of spread / downtick)
    - `(None, "UNCLASSIFIED")`: insufficient quote/tick evidence (never fabricated)
    """
    if bid is not None and ask is not None and bid > 0 and ask > bid:
        if ltp >= ask - 1e-12:
            return False, "BUY"
        if ltp <= bid + 1e-12:
            return True, "SELL"
        mid = (bid + ask) * 0.5
        if ltp > mid + 1e-12:
            return False, "BUY"
        if ltp < mid - 1e-12:
            return True, "SELL"

    if prev_ltp is not None and prev_ltp > 0:
        if ltp > prev_ltp + 1e-12:
            return False, "BUY"
        if ltp < prev_ltp - 1e-12:
            return True, "SELL"

    return None, "UNCLASSIFIED"

_PRICE_FIELDS = frozenset({
    "ltp",
    "bid_price",
    "ask_price",
    "avg_trade_price",
    "low_price",
    "high_price",
    "open_price",
    "prev_close_price",
})


def _extract_raw_jwt(app_id: str, token: str) -> Tuple[str, str]:
    """Return `(full_app_id:jwt, raw_jwt)` from stored FYERS credentials."""
    clean_tok = token.strip()
    if ":" in clean_tok:
        prefix, raw_jwt = clean_tok.split(":", 1)
        return clean_tok, raw_jwt
    clean_app = app_id.strip()
    full_tok = f"{clean_app}:{clean_tok}" if clean_app else clean_tok
    return full_tok, clean_tok


def _is_jwt_expired(raw_jwt: str) -> bool:
    """Return True only when the JWT has a decodable expired `exp` claim."""
    parts = raw_jwt.split(".")
    if len(parts) != 3:
        return False
    try:
        padded = parts[1] + ("=" * (-len(parts[1]) % 4))
        payload = json.loads(base64.urlsafe_b64decode(padded).decode("utf-8"))
        exp = payload.get("exp")
        if exp is None:
            return False
        return int(exp) <= int(time.time()) + 30
    except Exception:
        return False


def build_auth_frame(full_token: str, *, mode: str = "P", source: str = FYERS_HSM_SOURCE) -> bytes:
    """Build FYERS HSM ReqType=1 authentication binary frame."""
    token_bytes = full_token.encode("utf-8")
    source_bytes = source.encode("utf-8")
    buffer_size = 18 + len(token_bytes) + len(source_bytes)
    buf = bytearray()
    buf.extend(struct.pack("!H", buffer_size - 2))
    buf.extend(bytes([1, 4]))

    # Field 1: AppID:AccessToken
    buf.append(1)
    buf.extend(struct.pack("!H", len(token_bytes)))
    buf.extend(token_bytes)

    # Field 2: Mode ('P')
    buf.append(2)
    buf.extend(struct.pack("!H", 1))
    buf.extend(mode.encode("utf-8")[:1])

    # Field 3: Flag (1)
    buf.append(3)
    buf.extend(struct.pack("!H", 1))
    buf.append(1)

    # Field 4: SDK source string
    buf.append(4)
    buf.extend(struct.pack("!H", len(source_bytes)))
    buf.extend(source_bytes)
    return bytes(buf)


def build_full_mode_frame(channel_num: int = FYERS_DEFAULT_CHANNEL) -> bytes:
    """Build FYERS HSM ReqType=12 full-mode frame (0x46 == 'F')."""
    buf = bytearray()
    buf.extend(struct.pack(">HBB", 0, 12, 2))
    channel_bits = 1 << channel_num if 0 < channel_num < 64 else 0
    buf.extend(struct.pack(">BHQ", 1, 8, channel_bits))
    buf.extend(struct.pack(">BHB", 2, 1, 70))
    return bytes(buf)


def build_scrip_frame(
    hsm_symbols: List[str],
    *,
    req_type: int,
    auth_token_len: int,
    source_len: int = len(FYERS_HSM_SOURCE),
    channel_num: int = FYERS_DEFAULT_CHANNEL,
) -> bytes:
    """Build FYERS HSM ReqType=4 (subscribe) or ReqType=5 (unsubscribe) binary frame."""
    scrips_data = bytearray()
    scrips_data.extend(struct.pack(">H", len(hsm_symbols)))
    for scrip in hsm_symbols:
        scrip_bytes = str(scrip).encode("ascii")
        scrips_data.append(len(scrip_bytes))
        scrips_data.extend(scrip_bytes)

    data_len = 18 + len(scrips_data) + auth_token_len + source_len
    buf = bytearray()
    buf.extend(struct.pack(">HBB", min(0xFFFF, data_len), req_type, 2))
    buf.append(1)
    buf.extend(struct.pack(">H", len(scrips_data)))
    buf.extend(scrips_data)
    buf.append(2)
    buf.extend(struct.pack(">H", 1))
    buf.append(channel_num)
    return bytes(buf)


def build_ack_frame(message_num: int) -> bytes:
    """Build FYERS HSM ReqType=3 feed acknowledgement binary frame."""
    return struct.pack(">HBBBHI", 9, 3, 1, 1, 4, message_num)


def parse_custom_message(data: bytes) -> Dict[str, Any]:
    """Decode an HSM custom message frame (response type 51)."""
    if len(data) < 4 or data[2] != FYERS_CUSTOM_MSG_RESP_TYPE:
        raise ValueError("not a custom message frame")
    end = min(len(data), 2 + struct.unpack("!H", data[0:2])[0])
    out: Dict[str, Any] = {"code": 0, "message": "", "ref_type": 0}
    offset = 4
    for _ in range(data[3]):
        if offset + 3 > end:
            break
        field_id = data[offset]
        field_length = struct.unpack("!H", data[offset + 1 : offset + 3])[0]
        offset += 3
        if offset + field_length > end:
            break
        value = data[offset : offset + field_length]
        offset += field_length
        if field_id == 1 and field_length == 4:
            out["code"] = struct.unpack("!i", value)[0]
        elif field_id == 2:
            out["message"] = value.decode("utf-8", errors="replace")
        elif field_id == 3 and field_length == 1:
            out["ref_type"] = value[0]
    return out


class FyersLiveFeed:
    """Manages real-time HSM WebSocket connection to FYERS data stream."""

    def __init__(
        self,
        auth_manager: FyersAuthManager,
        on_tick_callback: Optional[TickCallback] = None,
        on_depth_callback: Optional[TickCallback] = None,
        on_state_change_callback: Optional[StateCallback] = None,
    ):
        self._auth = auth_manager
        self._on_tick = on_tick_callback
        self._on_depth = on_depth_callback
        self._on_state_change = on_state_change_callback
        self._ws = None
        self._running = False
        self._authenticated = False
        self._state: str = "DISCONNECTED"
        self._last_error: Optional[str] = None
        self._subscribed_symbols: Set[str] = set()
        self._task: Optional[asyncio.Task] = None
        self._ping_task: Optional[asyncio.Task] = None
        self._reconnect_delay = 3.0
        self._ack_count: int = 0
        self._update_count: int = 0
        self._full_auth_len: int = 0
        self._auth_auto_retry_paused: bool = False

        # Symbol & HSM topic state (cleared on reconnect)
        self._index_hsm_cache: Dict[str, str] = dict(INDEX_HSM_DICT)
        self._index_map_fetched: bool = False
        self._fyers_to_hsm: Dict[str, str] = {}
        self._fyers_to_depth_hsm: Dict[str, str] = {}
        self._hsm_to_fyers: Dict[str, str] = {}
        self._active_hsm_tokens: Set[str] = set()
        self._topic_meta: Dict[int, Tuple[str, str]] = {}  # topic_id -> (hsm_name, category)
        self._topic_state: Dict[str, Dict[str, Any]] = {}   # hsm_name -> decoded int/meta cache
        self._latest_depth_bbo: Dict[str, Tuple[Optional[float], Optional[float]]] = {}
        self._last_ltp_by_symbol: Dict[str, float] = {}

    def reset_auth_pause(self) -> None:
        """Re-enable background WS session checks after updated credentials or manual recovery."""
        self._auth_auto_retry_paused = False

    def set_callbacks(
        self,
        *,
        on_tick_callback: Optional[TickCallback] = None,
        on_depth_callback: Optional[TickCallback] = None,
        on_state_change_callback: Optional[StateCallback] = None,
    ) -> None:
        """Bind or replace tick, depth, and connection-state callbacks."""
        if on_tick_callback is not None:
            self._on_tick = on_tick_callback
        if on_depth_callback is not None:
            self._on_depth = on_depth_callback
        if on_state_change_callback is not None:
            self._on_state_change = on_state_change_callback

    @property
    def state(self) -> str:
        return self._state

    @property
    def last_error(self) -> Optional[str]:
        return self._last_error

    @property
    def subscribed_symbols(self) -> Set[str]:
        return set(self._subscribed_symbols)

    @property
    def is_connected(self) -> bool:
        return (
            self._ws is not None
            and not getattr(self._ws, "closed", False)
            and self._authenticated
        )

    async def _set_state(self, state: str, error: Optional[str] = None) -> None:
        self._state = state
        self._last_error = error
        if self._on_state_change is not None:
            try:
                res = self._on_state_change(state, error)
                if inspect.isawaitable(res):
                    await res
            except Exception as exc:
                logger.debug("FYERS state callback failed: %s", exc)

    async def _emit_tick(self, tick: Dict[str, Any]) -> None:
        if self._on_tick is None:
            return
        try:
            res = self._on_tick(tick)
            if inspect.isawaitable(res):
                await res
        except Exception as exc:
            logger.debug("FYERS tick callback error: %s", exc)

    async def _emit_depth(self, depth_payload: Dict[str, Any]) -> None:
        if self._on_depth is None:
            return
        try:
            res = self._on_depth(depth_payload)
            if inspect.isawaitable(res):
                await res
        except Exception as exc:
            logger.debug("FYERS depth callback error: %s", exc)

    async def start(self) -> None:
        if self._running and self._task is not None and not self._task.done():
            return
        self._running = True
        await self._set_state("CONNECTING", None)
        self._task = asyncio.create_task(self._run_loop())

    async def stop(self) -> None:
        self._running = False
        self._authenticated = False
        if self._ping_task is not None:
            self._ping_task.cancel()
            try:
                await self._ping_task
            except asyncio.CancelledError:
                pass
            self._ping_task = None

        if self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None

        if self._ws is not None:
            try:
                await self._ws.close()
            except Exception:
                pass
            self._ws = None

        self._active_hsm_tokens.clear()
        self._topic_meta.clear()
        self._topic_state.clear()
        self._latest_depth_bbo.clear()
        self._last_ltp_by_symbol.clear()
        await self._set_state("DISCONNECTED", None)

    async def subscribe(self, symbol: str) -> str:
        """Subscribe a FYERS equity/index symbol cleanly and return normalized ticker."""
        fyers_sym = normalize_fyers_symbol(symbol)
        self._subscribed_symbols.add(fyers_sym)
        if not self._running or self._task is None or self._task.done():
            await self.start()
        elif self.is_connected and self._ws is not None:
            await self._send_subscription([fyers_sym])
        return fyers_sym

    async def unsubscribe(self, symbol: str) -> None:
        fyers_sym = normalize_fyers_symbol(symbol)
        self._subscribed_symbols.discard(fyers_sym)
        tokens_to_remove = []
        for hsm_sym in (self._fyers_to_hsm.get(fyers_sym), self._fyers_to_depth_hsm.get(fyers_sym)):
            if hsm_sym and hsm_sym in self._active_hsm_tokens:
                self._active_hsm_tokens.discard(hsm_sym)
                tokens_to_remove.append(hsm_sym)
        if tokens_to_remove and self.is_connected and self._ws is not None:
            try:
                frame = build_scrip_frame(
                    tokens_to_remove,
                    req_type=5,
                    auth_token_len=self._full_auth_len,
                )
                await self._ws.send(frame)
            except Exception as exc:
                logger.debug("FYERS unsubscribe frame failed: %s", exc)

    async def _run_loop(self) -> None:
        ws_retry_attempts = 0
        try:
            while self._running:
                try:
                    # Wait passively in memory without hitting FYERS Step 1 OTP when:
                    # - auto-retry is paused after an auth/rate-limit failure
                    # - an OTP 429 cooldown is running
                    # - no FYERS instrument is subscribed yet (idle startup)
                    has_cached_valid = self._auth.is_token_valid()
                    allow_auto_otp = (
                        not has_cached_valid
                        and not self._auth_auto_retry_paused
                        and bool(self._subscribed_symbols)
                        and self._auth.cooldown_remaining_seconds() == 0
                    )
                    ok, token, err = await self._auth.get_valid_token(
                        allow_auto_otp=allow_auto_otp
                    )
                    if not ok or not token:
                        if allow_auto_otp:
                            # Never hammer vagator/send_login_otp_v2 automatically in a background timer loop
                            self._auth_auto_retry_paused = True
                        if err and self._last_error != err:
                            await self._set_state("ERROR", err or "FYERS authentication required")
                        elif self._state != "ERROR":
                            await self._set_state("ERROR", err or "FYERS authentication required")
                        await asyncio.sleep(5.0)
                        continue

                    full_token, raw_jwt = _extract_raw_jwt(self._auth.config.app_id, token)
                    if _is_jwt_expired(raw_jwt):
                        if self._auth_auto_retry_paused or self._auth.cooldown_remaining_seconds() > 0:
                            err_msg = self._auth.last_error or "FYERS session token expired"
                            if self._state != "ERROR" or self._last_error != err_msg:
                                await self._set_state("ERROR", err_msg)
                            await asyncio.sleep(5.0)
                            continue
                        ref_ok, ref_tok, ref_err = await self._auth.login()
                        if not ref_ok or not ref_tok:
                            self._auth_auto_retry_paused = True
                            await self._set_state("ERROR", ref_err or "FYERS session token expired")
                            await asyncio.sleep(5.0)
                            continue
                        full_token, raw_jwt = _extract_raw_jwt(self._auth.config.app_id, ref_tok)

                    self._full_auth_len = len(full_token)
                    self._authenticated = False
                    self._ack_count = 0
                    self._update_count = 0
                    self._active_hsm_tokens.clear()
                    self._topic_meta.clear()
                    self._topic_state.clear()

                    await self._set_state("CONNECTING", None)
                    log_event("fyers_ws_connecting", "Connecting to FYERS HSM WebSocket v3", details={"url": FYERS_HSM_WS_URL})

                    async with websockets.connect(
                        FYERS_HSM_WS_URL,
                        ping_interval=None,
                        max_size=4 * 1024 * 1024,
                    ) as ws:
                        self._ws = ws
                        await ws.send(build_auth_frame(full_token))
                        await ws.send(build_full_mode_frame())
                        self._ping_task = asyncio.create_task(self._heartbeat_loop(ws))

                        async for raw_msg in ws:
                            if not self._running:
                                break
                            if isinstance(raw_msg, (bytes, bytearray)):
                                await self._process_binary_message(bytes(raw_msg), raw_jwt)
                                if self._authenticated:
                                    ws_retry_attempts = 0
                            elif isinstance(raw_msg, str):
                                await self._process_text_message(raw_msg)

                except asyncio.CancelledError:
                    break
                except Exception as exc:
                    ws_retry_attempts += 1
                    delay = min(60.0, self._reconnect_delay * (2 ** min(ws_retry_attempts - 1, 4)))
                    err_text = f"FYERS WebSocket disconnected: {exc}"
                    logger.warning("%s (retrying in %.1fs)", err_text, delay)
                    log_event("fyers_ws_disconnected", err_text, level=30)
                    await self._set_state("RECONNECTING" if self._running else "DISCONNECTED", str(exc))
                finally:
                    self._authenticated = False
                    if self._ping_task is not None:
                        self._ping_task.cancel()
                        try:
                            await self._ping_task
                        except asyncio.CancelledError:
                            pass
                        self._ping_task = None
                    self._ws = None

                if self._running:
                    cooldown_rem = self._auth.cooldown_remaining_seconds()
                    wait_sec = max(float(cooldown_rem), min(60.0, self._reconnect_delay * (2 ** min(ws_retry_attempts, 4))))
                    await asyncio.sleep(wait_sec)
        finally:
            await self._set_state("DISCONNECTED", None)

    async def _heartbeat_loop(self, ws: Any) -> None:
        try:
            while self._running and self._ws is ws:
                await asyncio.sleep(10)
                if self._ws is ws and not getattr(ws, "closed", False):
                    await ws.send(bytes([0, 1, 11]))
        except asyncio.CancelledError:
            pass
        except Exception:
            pass

    async def _load_index_mapping(self) -> None:
        if self._index_map_fetched:
            return
        self._index_map_fetched = True
        try:
            async with httpx.AsyncClient(timeout=8.0) as client:
                resp = await client.get(FYERS_INDEX_HSM_MAP_URL)
                if resp.status_code == 200:
                    data = resp.json()
                    if isinstance(data, dict):
                        self._index_hsm_cache.update({str(k): str(v) for k, v in data.items()})
        except Exception:
            pass

    async def _resolve_hsm_tokens(self, symbols: List[str]) -> Dict[str, str]:
        """Resolve FYERS tickers (e.g. NSE:BAJFINANCE-EQ) to HSM topic strings."""
        unresolved: List[str] = []
        resolved: Dict[str, str] = {}
        for sym in symbols:
            cached = self._fyers_to_hsm.get(sym)
            if cached:
                resolved[cached] = sym
                cached_dp = self._fyers_to_depth_hsm.get(sym)
                if cached_dp:
                    resolved[cached_dp] = sym
            else:
                unresolved.append(sym)

        if not unresolved:
            return resolved

        ok, token, _ = await self._auth.get_valid_token()
        if not ok or not token:
            return resolved
        _, raw_jwt = _extract_raw_jwt(self._auth.config.app_id, token)

        await self._load_index_mapping()

        try:
            async with httpx.AsyncClient(timeout=self._auth.config.request_timeout_sec) as client:
                resp = await client.post(
                    FYERS_SYMBOL_TOKEN_URL,
                    headers={
                        "Authorization": raw_jwt,
                        "Content-Type": "application/json",
                    },
                    json={"symbols": unresolved},
                )
                if resp.status_code != 200:
                    err = f"FYERS symbol-token lookup failed (HTTP {resp.status_code})"
                    log_event("fyers_symbol_token_failed", err, level=30)
                    return resolved

                payload = resp.json()
                if not isinstance(payload, dict) or payload.get("s") != "ok":
                    msg = payload.get("message") if isinstance(payload, dict) else "Invalid response"
                    log_event("fyers_symbol_token_error", f"FYERS symbol lookup error: {msg}", level=30)
                    return resolved

                valid_map = payload.get("validSymbol") or {}
                for fyers_sym, fytoken in valid_map.items():
                    fytok = str(fytoken)
                    segment = EXCH_SEG_DICT.get(fytok[:4])
                    if not segment:
                        continue
                    if fyers_sym.endswith("-INDEX"):
                        exch_tok = self._index_hsm_cache.get(fyers_sym) or fyers_sym.split(":")[1].split("-")[0]
                        hsm_sym = f"if|{segment}|{exch_tok}"
                        self._fyers_to_hsm[fyers_sym] = hsm_sym
                        self._hsm_to_fyers[hsm_sym] = fyers_sym
                        resolved[hsm_sym] = fyers_sym
                    else:
                        token_suffix = fytok[10:]
                        sf_hsm = f"sf|{segment}|{token_suffix}"
                        dp_hsm = f"dp|{segment}|{token_suffix}"
                        self._fyers_to_hsm[fyers_sym] = sf_hsm
                        self._fyers_to_depth_hsm[fyers_sym] = dp_hsm
                        self._hsm_to_fyers[sf_hsm] = fyers_sym
                        self._hsm_to_fyers[dp_hsm] = fyers_sym
                        resolved[sf_hsm] = fyers_sym
                        resolved[dp_hsm] = fyers_sym
        except Exception as exc:
            log_event("fyers_symbol_token_exception", f"FYERS symbol conversion exception: {exc}", level=30)

        return resolved

    async def _send_subscription(self, symbols: List[str]) -> None:
        if not self._ws or not self._authenticated or not symbols:
            return
        hsm_map = await self._resolve_hsm_tokens(symbols)
        pending_tokens = [hsm for hsm in hsm_map.keys() if hsm not in self._active_hsm_tokens]
        if not pending_tokens:
            return

        for idx in range(0, len(pending_tokens), 1500):
            chunk = pending_tokens[idx : idx + 1500]
            frame = build_scrip_frame(
                chunk,
                req_type=4,
                auth_token_len=self._full_auth_len,
            )
            await self._ws.send(frame)
            self._active_hsm_tokens.update(chunk)
            log_event(
                "fyers_ws_subscribing",
                f"Subscribed to {len(chunk)} FYERS symbol(s)",
                details={"symbols": [hsm_map[c] for c in chunk]},
            )

    async def _process_binary_message(self, data: bytes, raw_jwt: str) -> None:
        if len(data) < 3:
            return
        _, resp_type = struct.unpack("!HB", data[:3])

        if resp_type == 1:
            await self._handle_auth_response(data)
        elif resp_type == 6:
            await self._handle_datafeed_response(data)
        elif resp_type == FYERS_CUSTOM_MSG_RESP_TYPE:
            try:
                custom = parse_custom_message(data)
                msg = custom.get("message") or f"FYERS socket error (code {custom.get('code')})"
                log_event("fyers_ws_custom_msg", msg, level=30, details=custom)
                if custom.get("ref_type") == 1:
                    # Do NOT wipe REST access_token on WS auth error so historical candles still work
                    # and background reconnects do not trigger automated OTP floods.
                    self._authenticated = False
                    self._auth_auto_retry_paused = True
                    await self._set_state("ERROR", msg)
                    if self._ws is not None:
                        await self._ws.close()
            except Exception:
                pass

    async def _handle_auth_response(self, data: bytes) -> None:
        try:
            offset = 5
            if offset + 2 > len(data):
                return
            field_len = struct.unpack("!H", data[offset : offset + 2])[0]
            offset += 2
            status_val = data[offset : offset + field_len].decode("utf-8", errors="replace")
            offset += field_len + 1
            if offset + 2 <= len(data):
                ack_len = struct.unpack("!H", data[offset : offset + 2])[0]
                offset += 2
                if ack_len == 4 and offset + 4 <= len(data):
                    self._ack_count = struct.unpack(">I", data[offset : offset + 4])[0]
        except Exception as exc:
            logger.debug("FYERS auth response parse error: %s", exc)
            return

        if status_val == "K":
            self._authenticated = True
            self._auth_auto_retry_paused = False
            await self._set_state("CONNECTED", None)
            log_event("fyers_ws_connected", "FYERS HSM WebSocket authenticated")
            if self._subscribed_symbols:
                await self._send_subscription(sorted(self._subscribed_symbols))
        else:
            err = f"FYERS WebSocket authentication rejected ({status_val})"
            self._authenticated = False
            self._auth_auto_retry_paused = True
            await self._set_state("ERROR", err)
            log_event("fyers_ws_auth_rejected", err, level=30)
            if self._ws is not None:
                await self._ws.close()

    async def _handle_datafeed_response(self, data: bytes) -> None:
        if len(data) < 9:
            return
        if self._ack_count > 0:
            self._update_count += 1
            if self._update_count >= self._ack_count:
                msg_num = struct.unpack(">I", data[3:7])[0]
                self._update_count = 0
                if self._ws is not None:
                    try:
                        await self._ws.send(build_ack_frame(msg_num))
                    except Exception:
                        pass

        scrip_count = struct.unpack("!H", data[7:9])[0]
        offset = 9

        for _ in range(scrip_count):
            if offset >= len(data):
                break
            pkt_type = data[offset]
            offset += 1

            if pkt_type == 83:  # Snapshot frame
                if offset + 3 > len(data):
                    break
                topic_id = struct.unpack("H", data[offset : offset + 2])[0]
                offset += 2
                name_len = data[offset]
                offset += 1
                if offset + name_len + 1 > len(data):
                    break
                topic_name = data[offset : offset + name_len].decode("utf-8", errors="ignore")
                offset += name_len

                kind = topic_name[:2]
                fields = DEPTH_VAL if kind == "dp" else (INDEX_VAL if kind == "if" else DATA_VAL)
                self._topic_meta[topic_id] = (topic_name, kind)
                cache = self._topic_state.setdefault(topic_name, {})

                field_count = data[offset]
                offset += 1
                if offset + (field_count * 4) + 5 > len(data):
                    break
                for idx in range(field_count):
                    val = struct.unpack(">i", data[offset : offset + 4])[0]
                    offset += 4
                    if val != FYERS_INT32_SENTINEL and idx < len(fields):
                        cache[fields[idx]] = val

                offset += 2
                cache["multiplier"] = max(1, struct.unpack(">H", data[offset : offset + 2])[0])
                offset += 2
                cache["precision"] = data[offset]
                offset += 1

                for key_name in ("exchange", "exchange_token", "raw_symbol"):
                    if offset >= len(data):
                        break
                    slen = data[offset]
                    offset += 1
                    cache[key_name] = data[offset : offset + slen].decode("utf-8", errors="ignore")
                    offset += slen

                cache["symbol"] = self._hsm_to_fyers.get(topic_name, topic_name)
                if kind in ("sf", "if"):
                    await self._emit_scaled_tick(cache)
                elif kind == "dp":
                    await self._emit_scaled_depth(cache)

            elif pkt_type == 85:  # Full-mode update frame
                if offset + 3 > len(data):
                    break
                topic_id = struct.unpack("H", data[offset : offset + 2])[0]
                offset += 2
                field_count = data[offset]
                offset += 1
                if offset + field_count * 4 > len(data):
                    break
                meta = self._topic_meta.get(topic_id)
                if meta is None:
                    offset += field_count * 4
                    continue
                topic_name, kind = meta
                fields = DEPTH_VAL if kind == "dp" else (INDEX_VAL if kind == "if" else DATA_VAL)
                cache = self._topic_state.setdefault(topic_name, {})
                changed = False
                for idx in range(field_count):
                    val = struct.unpack(">i", data[offset : offset + 4])[0]
                    offset += 4
                    if val != FYERS_INT32_SENTINEL and idx < len(fields):
                        fname = fields[idx]
                        if cache.get(fname) != val:
                            cache[fname] = val
                            changed = True
                if changed and kind in ("sf", "if"):
                    await self._emit_scaled_tick(cache)
                elif changed and kind == "dp":
                    await self._emit_scaled_depth(cache)

            elif pkt_type == 76:  # Lite-mode update frame
                if offset + 6 > len(data):
                    break
                topic_id = struct.unpack("H", data[offset : offset + 2])[0]
                offset += 2
                val = struct.unpack(">i", data[offset : offset + 4])[0]
                offset += 4
                meta = self._topic_meta.get(topic_id)
                if meta is None:
                    continue
                topic_name, kind = meta
                cache = self._topic_state.setdefault(topic_name, {})
                if val != FYERS_INT32_SENTINEL and cache.get("ltp") != val:
                    cache["ltp"] = val
                    if kind in ("sf", "if"):
                        await self._emit_scaled_tick(cache)
            else:
                break

    async def _emit_scaled_depth(self, raw_cache: Dict[str, Any]) -> None:
        symbol = raw_cache.get("symbol")
        if not symbol:
            return
        precision = int(raw_cache.get("precision") or 2)
        multiplier = max(1, int(raw_cache.get("multiplier") or 1))
        divisor = (10 ** precision) * multiplier

        bids: List[Dict[str, Any]] = []
        asks: List[Dict[str, Any]] = []
        for lvl in range(1, 6):
            bp_raw = raw_cache.get(f"bid_price{lvl}")
            bs_raw = raw_cache.get(f"bid_size{lvl}")
            bo_raw = raw_cache.get(f"bid_order{lvl}")
            if bp_raw is not None and bs_raw is not None and int(bs_raw) > 0:
                bp = float(bp_raw) / divisor
                if bp > 0:
                    bids.append(
                        {
                            "price": bp,
                            "quantity": float(bs_raw),
                            "orders": int(bo_raw) if bo_raw is not None else 0,
                        }
                    )

            ap_raw = raw_cache.get(f"ask_price{lvl}")
            as_raw = raw_cache.get(f"ask_size{lvl}")
            ao_raw = raw_cache.get(f"ask_order{lvl}")
            if ap_raw is not None and as_raw is not None and int(as_raw) > 0:
                ap = float(ap_raw) / divisor
                if ap > 0:
                    asks.append(
                        {
                            "price": ap,
                            "quantity": float(as_raw),
                            "orders": int(ao_raw) if ao_raw is not None else 0,
                        }
                    )

        bids.sort(key=lambda item: item["price"], reverse=True)
        asks.sort(key=lambda item: item["price"])
        if not bids and not asks:
            return
        if bids and asks and bids[0]["price"] >= asks[0]["price"]:
            return

        sym_str = str(symbol)
        best_bid = bids[0]["price"] if bids else None
        best_ask = asks[0]["price"] if asks else None
        self._latest_depth_bbo[sym_str] = (best_bid, best_ask)
        ts_ms = int(time.time() * 1000)

        await self._emit_depth(
            {
                "provider": "FYERS",
                "symbol": sym_str,
                "bids": bids[:5],
                "asks": asks[:5],
                "bestBid": best_bid,
                "bestAsk": best_ask,
                "timestamp_ms": ts_ms,
            }
        )

    async def _emit_scaled_tick(self, raw_cache: Dict[str, Any]) -> None:
        symbol = raw_cache.get("symbol")
        raw_ltp = raw_cache.get("ltp")
        if not symbol or raw_ltp is None:
            return
        precision = int(raw_cache.get("precision") or 2)
        multiplier = max(1, int(raw_cache.get("multiplier") or 1))
        divisor = (10 ** precision) * multiplier

        def _scale(field: str) -> Optional[float]:
            v = raw_cache.get(field)
            return float(v) / divisor if v is not None else None

        ltp = _scale("ltp")
        if ltp is None or ltp <= 0:
            return

        sym_str = str(symbol)
        raw_bid = _scale("bid_price")
        raw_ask = _scale("ask_price")
        if raw_bid is not None and raw_bid <= 0:
            raw_bid = None
        if raw_ask is not None and raw_ask <= 0:
            raw_ask = None
        if raw_bid is None or raw_ask is None:
            depth_bbo = self._latest_depth_bbo.get(sym_str)
            if depth_bbo is not None:
                if raw_bid is None:
                    raw_bid = depth_bbo[0]
                if raw_ask is None:
                    raw_ask = depth_bbo[1]

        prev_ltp = self._last_ltp_by_symbol.get(sym_str)
        is_buyer_maker, aggressor_side = infer_fyers_quote_rule_side(
            ltp=ltp,
            bid=raw_bid,
            ask=raw_ask,
            prev_ltp=prev_ltp,
        )
        self._last_ltp_by_symbol[sym_str] = ltp

        bid = raw_bid if raw_bid is not None else ltp
        ask = raw_ask if raw_ask is not None else ltp
        prev_close = _scale("prev_close_price")
        raw_ts = raw_cache.get("exch_feed_time") or raw_cache.get("last_traded_time")
        if raw_ts is not None and int(raw_ts) > 0:
            ts_int = int(raw_ts)
            ts_ms = ts_int * 1000 if ts_int < 10_000_000_000 else ts_int
        else:
            ts_ms = int(time.time() * 1000)

        tick = {
            "provider": "FYERS",
            "symbol": sym_str,
            "price": ltp,
            "bid": bid,
            "ask": ask,
            "has_valid_bbo": bool(raw_bid is not None and raw_ask is not None and raw_ask > raw_bid),
            "bid_size": float(raw_cache.get("bid_size") or 0.0),
            "ask_size": float(raw_cache.get("ask_size") or 0.0),
            "tot_buy_qty": float(raw_cache.get("tot_buy_qty") or 0.0),
            "tot_sell_qty": float(raw_cache.get("tot_sell_qty") or 0.0),
            "oi": float(raw_cache.get("OI") or 0.0),
            "quantity": float(raw_cache.get("last_traded_qty") or 0.0),
            "vol_traded_today": float(raw_cache.get("vol_traded_today") or 0.0),
            "timestamp_ms": ts_ms,
            "timestamp": ts_ms,
            "prev_close": prev_close,
            "is_buyer_maker": is_buyer_maker,
            "side": aggressor_side,
        }
        await self._emit_tick(tick)

    async def _process_text_message(self, raw_msg: str) -> None:
        """Fallback handler for JSON text payloads in unit tests or non-binary servers."""
        try:
            data = json.loads(raw_msg)
            if not isinstance(data, dict):
                return
            symbol = data.get("symbol")
            ltp = data.get("ltp")
            if symbol and ltp is not None:
                raw_ts = data.get("exch_feed_time") or data.get("timestamp_ms")
                ts_ms = (
                    int(raw_ts) * 1000
                    if raw_ts is not None and int(raw_ts) < 10_000_000_000
                    else int(raw_ts or time.time() * 1000)
                )
                tick = {
                    "provider": "FYERS",
                    "symbol": str(symbol),
                    "price": float(ltp),
                    "bid": float(data.get("bid_price") or ltp),
                    "ask": float(data.get("ask_price") or ltp),
                    "quantity": float(data.get("last_traded_qty") or 1.0),
                    "vol_traded_today": float(data.get("vol_traded_today") or 0.0),
                    "timestamp_ms": ts_ms,
                    "timestamp": ts_ms,
                    "side": "BUY" if float(ltp) >= float(data.get("prev_close_price") or ltp) else "SELL",
                }
                await self._emit_tick(tick)
        except Exception:
            pass
