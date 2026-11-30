"""WebSocket Connection Manager and Authenticated Protocol Layer."""

from __future__ import annotations

import asyncio
import json
import secrets
import time
from typing import Any

from fastapi import APIRouter, WebSocket, WebSocketDisconnect, status

from app.diagnostics import log_event


class WebSocketConnectionManager:
    """Manages authenticated local WebSocket connections and sequence numbers."""

    def __init__(self) -> None:
        self._active_connections: set[WebSocket] = set()
        self._sequence: int = 0

    @property
    def active_count(self) -> int:
        return len(self._active_connections)

    def next_sequence(self) -> int:
        self._sequence += 1
        return self._sequence

    async def connect(self, websocket: WebSocket, subprotocol: str | None = None) -> None:
        await websocket.accept(subprotocol=subprotocol)
        self._active_connections.add(websocket)
        log_event(
            "websocket_connected",
            "Authenticated WebSocket client connected",
            details={"active_clients": len(self._active_connections)},
        )

    def disconnect(self, websocket: WebSocket) -> None:
        self._active_connections.discard(websocket)
        log_event(
            "websocket_disconnected",
            "WebSocket client disconnected",
            details={"active_clients": len(self._active_connections)},
        )

    async def broadcast(self, event_type: str, payload: dict[str, Any]) -> None:
        if not self._active_connections:
            return
        message = {
            "type": event_type,
            "seq": self.next_sequence(),
            "timestampMs": int(time.time() * 1000),
            "payload": payload,
        }
        # Pre-serialize compact JSON once to avoid re-serializing across N connections
        raw_message: str | None = None
        stale: list[WebSocket] = []
        # Iterate over a snapshot so concurrent connect/disconnect during awaits never raises RuntimeError
        for connection in list(self._active_connections):
            try:
                if hasattr(connection, "send_text"):
                    if raw_message is None:
                        raw_message = json.dumps(message, separators=(",", ":"))
                    await asyncio.wait_for(connection.send_text(raw_message), timeout=2.0)
                else:
                    await asyncio.wait_for(connection.send_json(message), timeout=2.0)
            except Exception as exc:
                log_event(
                    "websocket_error",
                    f"WebSocket send failed: {exc}",
                    level=30,
                )
                stale.append(connection)
        for conn in stale:
            self.disconnect(conn)


def create_ws_router() -> APIRouter:
    router = APIRouter()

    @router.websocket("/ws")
    async def websocket_endpoint(websocket: WebSocket) -> None:
        expected_token: str = websocket.app.state.settings.session_token
        ws_manager: WebSocketConnectionManager = websocket.app.state.ws_manager

        # Authenticate without placing the bearer token in a URL, where access logs may expose it.
        auth_header = websocket.headers.get("authorization", "")
        requested_protocols = [
            protocol.strip()
            for protocol in websocket.headers.get("sec-websocket-protocol", "").split(",")
            if protocol.strip()
        ]
        token_protocol = next(
            (protocol for protocol in requested_protocols if protocol.startswith("insiderview-auth.")),
            None,
        )
        provided_token = ""
        if auth_header.startswith("Bearer "):
            provided_token = auth_header.removeprefix("Bearer ").strip()
        elif token_protocol:
            provided_token = token_protocol.removeprefix("insiderview-auth.")

        if not provided_token or not secrets.compare_digest(provided_token, expected_token):
            log_event(
                "authentication_failure",
                "Rejected unauthenticated WebSocket handshake on /ws",
                level=30,
                details={
                    "path": "/ws",
                    "client": websocket.client.host if websocket.client else "unknown",
                },
            )
            await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
            return

        await ws_manager.connect(websocket, token_protocol)
        try:
            # Send initial welcome handshake envelope
            await websocket.send_json(
                {
                    "type": "connection_ready",
                    "seq": ws_manager.next_sequence(),
                    "timestampMs": int(time.time() * 1000),
                    "payload": {
                        "status": "CONNECTED",
                        "version": websocket.app.state.settings.app_version,
                    },
                }
            )

            while True:
                data = await websocket.receive_json()
                msg_type = data.get("type") if isinstance(data, dict) else None
                if msg_type == "ping":
                    await websocket.send_json(
                        {
                            "type": "pong",
                            "seq": ws_manager.next_sequence(),
                            "timestampMs": int(time.time() * 1000),
                            "payload": {"clientTimestampMs": data.get("timestampMs")},
                        }
                    )
                elif msg_type == "subscribe":
                    symbol = str(data.get("symbol", "BTCUSDT")).upper()
                    timeframe = str(data.get("timeframe", "1h"))
                    instrument_id = str(data.get("instrumentId") or "").strip()
                    live_requested = bool(data.get("live", False))
                    if live_requested and hasattr(websocket.app.state, "market_service"):
                        market_service = websocket.app.state.market_service
                        db = websocket.app.state.db
                        cache = websocket.app.state.market_cache
                        sub_res = await market_service.subscribe_live_series(
                            db=db,
                            cache=cache,
                            identifier=instrument_id or symbol,
                            timeframe=timeframe,
                            exclusive_view=bool(data.get("exclusiveView", True)),
                            auto_backfill=bool(data.get("autoBackfill", False)),
                        )
                        await websocket.send_json(
                            {
                                "type": "subscription_ack",
                                "seq": ws_manager.next_sequence(),
                                "timestampMs": int(time.time() * 1000),
                                "payload": {
                                    "instrumentId": sub_res.get("instrumentId", instrument_id or symbol),
                                    "symbol": sub_res.get("symbol", symbol),
                                    "timeframe": timeframe,
                                    "feedStatus": sub_res.get("status", "SUBSCRIBED"),
                                    "streamState": sub_res.get("streamState", "CONNECTING"),
                                    "channelName": sub_res.get("channelName"),
                                },
                            }
                        )
                    else:
                        await websocket.send_json(
                            {
                                "type": "subscription_ack",
                                "seq": ws_manager.next_sequence(),
                                "timestampMs": int(time.time() * 1000),
                                "payload": {
                                    "symbol": symbol,
                                    "timeframe": timeframe,
                                    "feedStatus": "OFFLINE_CATALOG",
                                },
                            }
                        )
                elif msg_type == "unsubscribe":
                    target_id = str(data.get("instrumentId") or data.get("symbol") or "").strip()
                    timeframe_opt = data.get("timeframe")
                    if target_id and hasattr(websocket.app.state, "market_service"):
                        market_service = websocket.app.state.market_service
                        await market_service.unsubscribe_live_series(
                            identifier=target_id,
                            timeframe=str(timeframe_opt) if timeframe_opt else None,
                        )
                    await websocket.send_json(
                        {
                            "type": "unsubscription_ack",
                            "seq": ws_manager.next_sequence(),
                            "timestampMs": int(time.time() * 1000),
                            "payload": {
                                "instrumentId": target_id,
                                "timeframe": timeframe_opt,
                                "status": "UNSUBSCRIBED",
                            },
                        }
                    )
                else:
                    await websocket.send_json(
                        {
                            "type": "error",
                            "seq": ws_manager.next_sequence(),
                            "timestampMs": int(time.time() * 1000),
                            "payload": {"message": f"Unknown message type: {msg_type}"},
                        }
                    )
        except WebSocketDisconnect:
            ws_manager.disconnect(websocket)
        except Exception as exc:
            log_event(
                "websocket_error",
                f"Unexpected WebSocket exception: {exc}",
                level=40,
                exc_info=True,
            )
            ws_manager.disconnect(websocket)

    return router
