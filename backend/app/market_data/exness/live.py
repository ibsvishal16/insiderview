"""Exness Live Forex Quote Stream Adapter & Forming Mid-Candle Builder."""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import json
from typing import Any, Awaitable, Callable
from urllib.parse import urlparse

from pydantic import BaseModel, Field

from app.diagnostics import log_event
from app.market_data.aggregator import compute_utc_bucket_start_ms
from app.market_data.coindcx_ws import StreamConnectionState
from app.market_data.exness.auth import ExnessAuthenticationService
from app.market_data.exness.config import ExnessConfig
from app.market_data.exness.normalizer import (
    EXNESS_VOLUME_UNAVAILABLE_UNIT,
    ExnessDataNormalizer,
    ExnessQuoteTick,
)


class ExnessLiveStatus(BaseModel):
    """Connection diagnostics for Exness live Forex quote streaming."""

    provider: str = "EXNESS_API"
    productType: str = "FOREX"
    state: StreamConnectionState = "DISCONNECTED"
    endpointConfigured: bool = False
    authRequired: bool = True
    activeSubscriptions: list[str] = Field(default_factory=list)
    reconnectAttempts: int = 0
    lastConnectedAt: str | None = None
    lastQuoteAt: str | None = None
    lastError: str | None = None
    queueSize: int = 0
    queueMaxSize: int = 2000
    droppedMessagesCount: int = 0
    quoteCount: int = 0


class ExnessLiveMarketData:
    """Isolated live Forex quote-stream manager (never mixed with CoinDCX executed-trade streams)."""

    def __init__(
        self,
        *,
        config: ExnessConfig,
        auth_service: ExnessAuthenticationService,
        on_quote_callback: Callable[[ExnessQuoteTick], Awaitable[None]] | None = None,
        on_candle_callback: Callable[[dict[str, Any]], Awaitable[None]] | None = None,
        on_state_change_callback: Callable[[StreamConnectionState, str | None], Awaitable[None]] | None = None,
    ) -> None:
        self.config = config
        self.auth_service = auth_service
        self.on_quote_callback = on_quote_callback
        self.on_candle_callback = on_candle_callback
        self.on_state_change_callback = on_state_change_callback

        self._state: StreamConnectionState = "DISCONNECTED"
        self._active_subscriptions: dict[str, set[str]] = {}
        self._last_quotes: dict[str, ExnessQuoteTick] = {}
        self._forming_bars: dict[tuple[str, str], dict[str, Any]] = {}
        self._reconnect_attempts: int = 0
        self._last_connected_at: str | None = None
        self._last_quote_at: str | None = None
        self._last_error: str | None = None
        self._quote_count: int = 0
        self._dropped_count: int = 0
        self._quote_queue: asyncio.Queue[ExnessQuoteTick] = asyncio.Queue(
            maxsize=self.config.max_quote_queue_size
        )
        self._is_running: bool = False
        self._ws: Any = None
        self._ws_task: asyncio.Task[None] | None = None

    def get_status(self) -> ExnessLiveStatus:
        return ExnessLiveStatus(
            state=self._state,
            endpointConfigured=bool(self.config.ws_url),
            authRequired=True,
            activeSubscriptions=sorted(self._active_subscriptions.keys()),
            reconnectAttempts=self._reconnect_attempts,
            lastConnectedAt=self._last_connected_at,
            lastQuoteAt=self._last_quote_at,
            lastError=self._last_error,
            queueSize=self._quote_queue.qsize(),
            queueMaxSize=self.config.max_quote_queue_size,
            droppedMessagesCount=self._dropped_count,
            quoteCount=self._quote_count,
        )

    def get_latest_quote(self, instrument_id: str) -> ExnessQuoteTick | None:
        return self._last_quotes.get(instrument_id.upper())

    def seed_forming_bar(self, bar: dict[str, Any]) -> None:
        """Seed forming bar from latest historical candle to preserve Open/High/Low during handoff."""
        inst_id = str(bar.get("instrumentId") or "").upper()
        tf = str(bar.get("timeframe") or "")
        open_time_ms = int(bar.get("openTimeMs", 0))
        if not inst_id or not tf or open_time_ms <= 0:
            return
        series_key = (inst_id, tf)
        existing = self._forming_bars.get(series_key)
        if existing is None or int(existing.get("openTimeMs", 0)) < open_time_ms:
            self._forming_bars[series_key] = {
                "instrumentId": inst_id,
                "symbol": str(bar.get("symbol") or ExnessDataNormalizer.normalize_symbol(inst_id)),
                "productType": "FOREX",
                "timeframe": tf,
                "openTimeMs": open_time_ms,
                "open": float(bar["open"]),
                "high": float(bar["high"]),
                "low": float(bar["low"]),
                "close": float(bar["close"]),
                "volume": float(bar.get("volume", 0.0)),
                "tickCount": int(bar.get("tickCount", 1)),
                "volumeAvailable": False,
                "volumeUnit": EXNESS_VOLUME_UNAVAILABLE_UNIT,
                "isComplete": False,
                "source": "EXNESS_API_LIVE_QUOTES",
            }

    async def subscribe(
        self,
        *,
        instrument_id: str,
        timeframe: str = "1m",
    ) -> dict[str, Any]:
        """Request live Forex quote subscription with strict credential/endpoint checks."""
        if not self.config.has_credentials():
            self._state = "DISCONNECTED"
            self._last_error = (
                "Exness API credentials required (Personal Area -> API management)."
            )
            return {
                "status": "AUTH_REQUIRED",
                "instrumentId": instrument_id,
                "timeframe": timeframe,
                "streamState": self._state,
                "errorCode": "EXNESS_CREDENTIALS_REQUIRED",
                "error": self._last_error,
            }

        if not self.config.ws_url:
            self._state = "DISCONNECTED"
            self._last_error = (
                "Official Exness WebSocket URL required (Personal Area API Developer Portal)."
            )
            return {
                "status": "ENDPOINT_REQUIRED",
                "instrumentId": instrument_id,
                "timeframe": timeframe,
                "streamState": self._state,
                "errorCode": "EXNESS_ENDPOINT_REQUIRED",
                "error": self._last_error,
            }

        auth_status = self.auth_service.get_status()
        if auth_status.state != "AUTHENTICATED":
            auth_status = await self.auth_service.authenticate()
        if auth_status.state != "AUTHENTICATED":
            self._state = "ERROR"
            self._last_error = auth_status.lastError or "Exness authentication failed."
            return {
                "status": "AUTH_FAILED",
                "instrumentId": instrument_id,
                "timeframe": timeframe,
                "streamState": self._state,
                "errorCode": "EXNESS_AUTH_FAILED",
                "error": self._last_error,
            }

        tfs = self._active_subscriptions.setdefault(instrument_id.upper(), set())
        tfs.add(timeframe)
        self._ensure_ws_running()

        # If already connected, dynamically send subscription command over active socket immediately
        if self._ws is not None and self._state == "CONNECTED":
            try:
                sym = ExnessDataNormalizer.normalize_symbol(instrument_id)
                suffix = self.config.symbol_suffix or ""
                sub_msg = {
                    "id": f"ticks-{sym.lower()}-1",
                    "subscribe": {
                        "event": "ticks",
                        "instruments": [f"{sym}{suffix}"],
                    },
                }
                await self._ws.send(json.dumps(sub_msg))
            except Exception as e:
                log_event("exness_ws_dynamic_sub_error", f"Error subscribing {instrument_id}: {e}", level=20)

        effective_state = "CONNECTING" if self._state == "DISCONNECTED" else self._state
        return {
            "status": "READY_PENDING_TRANSPORT",
            "instrumentId": instrument_id,
            "timeframe": timeframe,
            "streamState": effective_state,
            "errorCode": None,
            "error": None,
        }

    def _ensure_ws_running(self) -> None:
        """Start background WebSocket transport loop if not already running."""
        if not self.config.ws_url:
            return
        self._is_running = True
        if self._ws_task is None or self._ws_task.done():
            self._ws_task = asyncio.create_task(self._ws_loop())

    async def _ws_loop(self) -> None:
        """Isolated resilient WebSocket reader for Exness quote streams using Ed25519 signed handshake."""
        import websockets

        while self._is_running and self.config.ws_url:
            try:
                self._state = "CONNECTING"
                if self.on_state_change_callback is not None:
                    try:
                        await self.on_state_change_callback("CONNECTING", None)
                    except Exception:
                        pass
                parsed_ws = urlparse(self.config.ws_url)
                ws_path = parsed_ws.path or (
                    f"/v1/server-events/accounts/{self.config.account_id}/ws/ticks"
                    if self.config.account_id
                    else "/ws"
                )
                # Requirement 7: Sign WebSocket handshake using official Ed25519 authentication scheme
                headers = self.auth_service.build_signed_headers(method="GET", path=ws_path)
                async with websockets.connect(
                    self.config.ws_url,
                    additional_headers=headers,
                    subprotocols=["exness-ws-protocol"],
                    ping_interval=20,
                    ping_timeout=10,
                ) as ws:
                    self._ws = ws
                    self._state = "CONNECTED"
                    self._reconnect_attempts = 0
                    self._last_connected_at = datetime.now(timezone.utc).isoformat()
                    log_event("exness_ws_connected", f"Connected to Exness WebSocket at {self.config.ws_url}")
                    if self.on_state_change_callback is not None:
                        try:
                            await self.on_state_change_callback("CONNECTED", None)
                        except Exception:
                            pass

                    # Send official Exness subscription commands for active instruments
                    # Spec: {"id": "ticks-<inst>-1", "subscribe": {"event": "ticks", "instruments": ["<SYMBOL>"]}}
                    for inst_id in list(self._active_subscriptions.keys()):
                        sym = ExnessDataNormalizer.normalize_symbol(inst_id)
                        suffix = self.config.symbol_suffix or ""
                        sub_msg = {
                            "id": f"ticks-{sym.lower()}-1",
                            "subscribe": {
                                "event": "ticks",
                                "instruments": [f"{sym}{suffix}"],
                            },
                        }
                        await ws.send(json.dumps(sub_msg))

                    async for message in ws:
                        if not self._is_running:
                            break
                        try:
                            data = json.loads(message)
                            if isinstance(data, dict) and ("bid" in data or "ask" in data):
                                await self.process_raw_quote(data)
                            elif isinstance(data, list):
                                for item in data:
                                    if isinstance(item, dict) and ("bid" in item or "ask" in item):
                                        await self.process_raw_quote(item)
                        except Exception as exc:
                            log_event("exness_ws_msg_parse_error", str(exc), level=30)
            except asyncio.CancelledError:
                break
            except Exception as exc:
                self._reconnect_attempts += 1
                self._state = "RECONNECTING" if self._is_running else "DISCONNECTED"
                self._last_error = f"Exness WebSocket error: {exc}"
                log_event("exness_ws_error", self._last_error, level=30)
                if self.on_state_change_callback is not None:
                    try:
                        await self.on_state_change_callback(self._state, self._last_error)
                    except Exception:
                        pass
                if not self._is_running:
                    break
                delay = min(30.0, 1.5 ** min(self._reconnect_attempts, 6))
                await asyncio.sleep(delay)
            finally:
                self._ws = None

        self._state = "DISCONNECTED"
        if self.on_state_change_callback is not None:
            try:
                await self.on_state_change_callback("DISCONNECTED", self._last_error)
            except Exception:
                pass

    async def unsubscribe(self, instrument_id: str, timeframe: str | None = None) -> None:
        key = instrument_id.upper()
        should_send_unsub = False
        if timeframe is not None and key in self._active_subscriptions:
            self._active_subscriptions[key].discard(timeframe)
            if not self._active_subscriptions[key]:
                self._active_subscriptions.pop(key, None)
                should_send_unsub = True
        else:
            if key in self._active_subscriptions:
                self._active_subscriptions.pop(key, None)
                should_send_unsub = True

        # Send official dynamic unsubscription command over open socket if connected
        if should_send_unsub and self._ws is not None and self._state == "CONNECTED":
            try:
                sym = ExnessDataNormalizer.normalize_symbol(instrument_id)
                suffix = self.config.symbol_suffix or ""
                unsub_msg = {
                    "id": f"ticks-{sym.lower()}-unsub",
                    "unsubscribe": {
                        "event": "ticks",
                        "instruments": [f"{sym}{suffix}"],
                    },
                }
                await self._ws.send(json.dumps(unsub_msg))
            except Exception as e:
                log_event("exness_ws_dynamic_unsub_error", f"Error unsubscribing {instrument_id}: {e}", level=20)

    async def stop(self) -> None:
        self._is_running = False
        self._active_subscriptions.clear()
        if self._ws is not None:
            try:
                await self._ws.close()
            except Exception:
                pass
            self._ws = None
        if self._ws_task and not self._ws_task.done():
            self._ws_task.cancel()
            try:
                await self._ws_task
            except asyncio.CancelledError:
                pass
            self._ws_task = None
        self._state = "DISCONNECTED"

    async def process_raw_quote(self, raw_payload: dict[str, Any]) -> ExnessQuoteTick:
        """Normalize and route a real incoming bid/ask quote tick cleanly."""
        quote = ExnessDataNormalizer.normalize_quote_tick(raw_payload)
        self._last_quotes[quote.instrument_id] = quote
        self._quote_count += 1
        self._last_quote_at = datetime.now(timezone.utc).isoformat()

        try:
            self._quote_queue.put_nowait(quote)
        except asyncio.QueueFull:
            try:
                self._quote_queue.get_nowait()
                self._quote_queue.put_nowait(quote)
            except Exception:
                pass

        if self.on_quote_callback is not None:
            await self.on_quote_callback(quote)

        tfs = self._active_subscriptions.get(quote.instrument_id) or set()
        for tf in sorted(tfs):
            bucket_ms = compute_utc_bucket_start_ms(quote.timestamp_ms, tf)
            series_key = (quote.instrument_id, tf)
            existing = self._forming_bars.get(series_key)
            if existing is None or int(existing["openTimeMs"]) < bucket_ms:
                if existing is not None and self.on_candle_callback is not None:
                    closed = dict(existing)
                    closed["isComplete"] = True
                    await self.on_candle_callback(closed)
                bar = {
                    "instrumentId": quote.instrument_id,
                    "symbol": quote.symbol,
                    "productType": "FOREX",
                    "timeframe": tf,
                    "openTimeMs": bucket_ms,
                    "open": quote.mid,
                    "high": quote.mid,
                    "low": quote.mid,
                    "close": quote.mid,
                    "volume": 0.0,
                    "tickCount": 1,
                    "volumeAvailable": False,
                    "volumeUnit": EXNESS_VOLUME_UNAVAILABLE_UNIT,
                    "isComplete": False,
                    "source": "EXNESS_API_LIVE_QUOTES",
                }
                self._forming_bars[series_key] = bar
            else:
                existing["high"] = max(float(existing["high"]), quote.mid)
                existing["low"] = min(float(existing["low"]), quote.mid)
                existing["close"] = quote.mid
                existing["tickCount"] = int(existing.get("tickCount", 0)) + 1
                bar = existing

            if self.on_candle_callback is not None:
                await self.on_candle_callback(dict(bar))

        return quote
