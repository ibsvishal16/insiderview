"""Binance Spot & USD-M Futures Real-Time WebSocket Streaming Adapter.

Official Binance WebSocket Protocol:
- Spot WS Base: `wss://stream.binance.com:9443/ws`
- Futures WS Base: `wss://fstream.binance.com/ws`
- Combined Stream Base: `wss://stream.binance.com:9443/stream` / `wss://fstream.binance.com/stream`
- Dynamic Subscribe: `{"method": "SUBSCRIBE", "params": ["<symbol>@depth@100ms", "<symbol>@aggTrade", "<symbol>@kline_1m"], "id": <reqId>}`
- Dynamic Unsubscribe: `{"method": "UNSUBSCRIBE", "params": [...], "id": <reqId>}`
- Event types:
  - `depthUpdate`: Level 2 Diff Depth Updates (`b` for bids, `a` for asks, `U` first id, `u` final id)
  - `aggTrade`: Aggregate Trade Executions (`p` price, `q` qty, `T` timestamp, `m` maker flag -> `not m` is buyer aggressor)
  - `kline`: Real-time Candlestick Forming Updates
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import json
import time
from typing import Any, Awaitable, Callable, Literal

from pydantic import BaseModel, Field
import websockets

from app.diagnostics import log_event
from app.market_data.binance.catalog import resolve_binance_raw_symbol
from app.market_data.trade_processor import NormalizedTradeEvent, ProductTypeLiteral

BINANCE_SPOT_WS_ENDPOINT = "wss://stream.binance.com:9443/ws"
BINANCE_FUTURES_WS_ENDPOINT = "wss://fstream.binance.com/ws"


class BinanceSubscription(BaseModel):
    instrument_id: str
    symbol: str
    raw_symbol: str
    product_type: ProductTypeLiteral
    depth_stream: str
    trade_stream: str
    kline_stream: str
    subscribed_at: str


class BinanceWebSocketAdapter:
    """Manages full duplex live WebSocket streaming for Binance Spot or Futures."""

    def __init__(
        self,
        product_type: ProductTypeLiteral = "SPOT",
        *,
        on_trade_callback: Callable[[NormalizedTradeEvent], Awaitable[None]] | None = None,
        on_depth_callback: Callable[[ProductTypeLiteral, str, str, Any, int], Awaitable[None]] | None = None,
        on_candle_callback: Callable[[dict[str, Any]], Awaitable[None]] | None = None,
        on_state_change: Callable[[Any], Awaitable[None]] | None = None,
    ) -> None:
        self.product_type: ProductTypeLiteral = product_type
        self.endpoint = (
            BINANCE_FUTURES_WS_ENDPOINT
            if product_type == "FUTURES"
            else BINANCE_SPOT_WS_ENDPOINT
        )
        self.on_trade_callback = on_trade_callback
        self.on_depth_callback = on_depth_callback
        self.on_candle_callback = on_candle_callback
        self.on_state_change = on_state_change

        self._ws: Any = None
        self._loop_task: asyncio.Task[None] | None = None
        self._is_running = False
        self._subscriptions: dict[str, BinanceSubscription] = {}  # key: instrument_id
        self._request_id = 1
        self._reconnect_attempts = 0
        self._state: Literal["DISCONNECTED", "CONNECTING", "CONNECTED", "RECONNECTING", "ERROR"] = "DISCONNECTED"

    @property
    def state(self) -> str:
        return self._state

    def get_subscription_count(self) -> int:
        return len(self._subscriptions)

    async def start(self) -> None:
        if self._is_running:
            return
        self._is_running = True
        self._loop_task = asyncio.create_task(self._connection_manager_loop())

    async def stop(self) -> None:
        self._is_running = False
        if self._ws is not None:
            try:
                await self._ws.close()
            except Exception:
                pass
            self._ws = None
        if self._loop_task is not None:
            self._loop_task.cancel()
            try:
                await self._loop_task
            except asyncio.CancelledError:
                pass
            self._loop_task = None
        self._state = "DISCONNECTED"

    async def subscribe(self, instrument_id: str, symbol: str) -> None:
        clean_sym = symbol.strip().upper()
        if ":" in clean_sym:
            clean_sym = clean_sym.split(":")[-1]
        raw_sym = resolve_binance_raw_symbol(clean_sym, self.product_type)
        stream_sym = raw_sym.lower()

        depth_stream = f"{stream_sym}@depth@100ms"
        trade_stream = f"{stream_sym}@trade"
        kline_stream = f"{stream_sym}@kline_1m"

        sub = BinanceSubscription(
            instrument_id=instrument_id,
            symbol=clean_sym,
            raw_symbol=raw_sym,
            product_type=self.product_type,
            depth_stream=depth_stream,
            trade_stream=trade_stream,
            kline_stream=kline_stream,
            subscribed_at=datetime.now(timezone.utc).isoformat(),
        )
        self._subscriptions[instrument_id] = sub

        if self._ws is not None and self._state == "CONNECTED":
            await self._send_subscribe([depth_stream, trade_stream, kline_stream])

    async def unsubscribe(self, instrument_id: str) -> None:
        sub = self._subscriptions.pop(instrument_id, None)
        if sub and self._ws is not None and self._state == "CONNECTED":
            await self._send_unsubscribe([sub.depth_stream, sub.trade_stream, sub.kline_stream])

    async def _send_subscribe(self, streams: list[str]) -> None:
        if not streams or self._ws is None:
            return
        self._request_id += 1
        msg = {
            "method": "SUBSCRIBE",
            "params": streams,
            "id": self._request_id,
        }
        try:
            await self._ws.send(json.dumps(msg))
        except Exception as exc:
            log_event("binance_ws_sub_error", f"Error sending SUBSCRIBE to Binance WS: {exc}", level=20)

    async def _send_unsubscribe(self, streams: list[str]) -> None:
        if not streams or self._ws is None:
            return
        self._request_id += 1
        msg = {
            "method": "UNSUBSCRIBE",
            "params": streams,
            "id": self._request_id,
        }
        try:
            await self._ws.send(json.dumps(msg))
        except Exception:
            pass

    async def _connection_manager_loop(self) -> None:
        while self._is_running:
            self._state = "CONNECTING"
            try:
                log_event(
                    "binance_ws_connect",
                    f"Connecting to Binance {self.product_type} WebSocket: {self.endpoint}",
                )
                async with websockets.connect(
                    self.endpoint,
                    ping_interval=20,
                    ping_timeout=15,
                    close_timeout=10,
                    max_size=10_000_000,
                ) as ws:
                    self._ws = ws
                    self._state = "CONNECTED"
                    self._reconnect_attempts = 0
                    log_event(
                        "binance_ws_connected",
                        f"Connected to Binance {self.product_type} WebSocket successfully.",
                    )
                    if self.on_state_change is not None:
                        try:
                            from app.market_data.coindcx_ws import AdapterConnectionStatus
                            status_obj = AdapterConnectionStatus(
                                product_type=self.product_type,
                                state="CONNECTED",
                                active_channels=[s.trade_stream for s in self._subscriptions.values()],
                                subscription_count=len(self._subscriptions),
                            )
                            asyncio.create_task(self.on_state_change(status_obj))
                        except Exception:
                            pass

                    # Re-subscribe to all active instrument streams
                    all_streams: list[str] = []
                    for sub in list(self._subscriptions.values()):
                        all_streams.extend([sub.depth_stream, sub.trade_stream, sub.kline_stream])

                    if all_streams:
                        await self._send_subscribe(all_streams)

                    # Ingest frames
                    async for raw_message in ws:
                        if not self._is_running:
                            break
                        try:
                            msg = json.loads(raw_message) if isinstance(raw_message, str) else None
                            if isinstance(msg, dict):
                                await self._handle_binance_message(msg)
                        except Exception as parse_err:
                            log_event("binance_ws_parse_error", f"Error parsing message: {parse_err}", level=20)

            except asyncio.CancelledError:
                break
            except Exception as exc:
                self._state = "RECONNECTING"
                if self.on_state_change is not None:
                    try:
                        from app.market_data.coindcx_ws import AdapterConnectionStatus
                        status_obj = AdapterConnectionStatus(
                            product_type=self.product_type,
                            state="RECONNECTING",
                            last_error=str(exc),
                            active_channels=[s.trade_stream for s in self._subscriptions.values()],
                            subscription_count=len(self._subscriptions),
                        )
                        asyncio.create_task(self.on_state_change(status_obj))
                    except Exception:
                        pass
                self._reconnect_attempts += 1
                backoff = min(10.0, 0.5 * (2 ** min(self._reconnect_attempts, 5)))
                log_event(
                    "binance_ws_disconnect",
                    f"Binance {self.product_type} WS disconnected ({exc}); retrying in {backoff:.1f}s",
                    level=30,
                )
                await asyncio.sleep(backoff)
            finally:
                self._ws = None

    async def _handle_binance_message(self, msg: dict[str, Any]) -> None:
        # Check if wrapped in combined stream payload or direct payload
        data = msg.get("data") if ("stream" in msg and "data" in msg) else msg
        if not isinstance(data, dict):
            return

        event_type = data.get("e")
        raw_sym = str(data.get("s", "")).upper()
        if not raw_sym:
            return

        # Find matching subscription
        sub: BinanceSubscription | None = None
        for s in self._subscriptions.values():
            if s.raw_symbol == raw_sym or s.symbol == raw_sym:
                sub = s
                break

        if sub is None:
            return

        recv_ms = int(time.time() * 1000)

        # 1. Level 2 Depth Update
        if event_type == "depthUpdate":
            if self.on_depth_callback is not None:
                # Format payload compatible with orderbook engine
                depth_payload = {
                    "vs": int(data.get("u", 0)),
                    "first_u": int(data.get("U", 0)),
                    "pu": int(data["pu"]) if data.get("pu") is not None else None,
                    "ts": int(data.get("E", recv_ms)),
                    "bids": [[float(p), float(q)] for p, q in data.get("b", []) if len(p) > 0],
                    "asks": [[float(p), float(q)] for p, q in data.get("a", []) if len(p) > 0],
                    "product_type": self.product_type,
                    "symbol": sub.symbol,
                }
                await self.on_depth_callback(
                    self.product_type,
                    sub.instrument_id,
                    "depth-update",
                    depth_payload,
                    recv_ms,
                )

        # 2. Executed Trades (Aggregated or Individual)
        elif event_type in ("aggTrade", "trade"):
            if self.on_trade_callback is not None:
                price = float(data.get("p", 0))
                qty = float(data.get("q", 0))
                trade_time_ms = int(data.get("T") or data.get("E") or recv_ms)
                trade_id = str(data.get("a") or data.get("t") or f"{trade_time_ms}")
                is_buyer_maker = bool(data.get("m", False))

                if price > 0 and qty > 0:
                    trade_event = NormalizedTradeEvent(
                        instrument_id=sub.instrument_id,
                        symbol=sub.symbol,
                        provider="BINANCE",
                        product_type=self.product_type,
                        provider_pair=sub.raw_symbol,
                        trade_id=trade_id,
                        has_explicit_trade_id=True,
                        price=price,
                        quantity=qty,
                        timestamp_ms=trade_time_ms,
                        receive_timestamp_ms=recv_ms,
                        is_buyer_maker=is_buyer_maker,
                    )
                    await self.on_trade_callback(trade_event)

        # 3. Candlestick (Kline) update
        elif event_type == "kline":
            if self.on_candle_callback is not None:
                k = data.get("k", {})
                if isinstance(k, dict):
                    candle_data = {
                        "symbol": sub.instrument_id,
                        "timeframe": k.get("i", "1m"),
                        "openTimeMs": int(k.get("t", 0)),
                        "closeTimeMs": int(k.get("T", 0)),
                        "open": float(k.get("o", 0)),
                        "high": float(k.get("h", 0)),
                        "low": float(k.get("l", 0)),
                        "close": float(k.get("c", 0)),
                        "volume": float(k.get("v", 0)),
                        "isComplete": bool(k.get("x", False)),
                        "source": f"BINANCE_{self.product_type}_WS",
                    }
                    await self.on_candle_callback(candle_data)
