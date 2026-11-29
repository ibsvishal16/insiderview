"""CoinDCX Spot & Futures WebSocket Adapters & Connection Lifecycle Manager (Phase 3.2).

Official Protocol Reference:
- Spot Endpoint: `wss://stream-spot.coindcx.com/socket.io/?EIO=3&transport=websocket` (Socket.IO v2.4.0 / Engine.IO v3)
- Futures Endpoint: `wss://stream.coindcx.com/socket.io/?EIO=3&transport=websocket` (Socket.IO v2.4.0 / Engine.IO v3)
- Engine.IO Open Packet: `0{"sid":"...","upgrades":[],"pingInterval":25000,"pingTimeout":20000,"maxPayload":1000000}`
- Socket.IO Connect Packet: `40`
- Engine.IO Heartbeat: Client sends `"2"` (ping) every `pingInterval`, server replies `"3"` (pong); if server sends `"2"`, client replies `"3"`.
- Subscribe (`join`): `42["join", {"channelName": "<channel>"}]`
- Unsubscribe (`leave`): `42["leave", {"channelName": "<channel>"}]`
- Official Spot Trade Channel: `"{provider_pair}@trades"` (e.g., `"B-BTC_USDT@trades"`, `"I-BTC_INR@trades"`)
- Official Futures Trade Channel: `"{provider_pair}@trades-futures"` (e.g., `"B-BTC_USDT@trades-futures"`)
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from datetime import datetime, timezone
import json
import time
from typing import Any, Awaitable, Callable, Literal

from pydantic import BaseModel, Field
import websockets

from app.diagnostics import log_event
from app.market_data.byte_budget import (
    AggregateByteBudgetManager,
    ByteReservationHandle,
    StreamKey,
)
from app.market_data.subscription_scheduler import (
    SubscriptionScheduler,
    SubscriptionSchedulerConfig,
    SubscriptionSchedulerMetrics,
)
from app.market_data.trade_processor import (
    LiveTradeProcessor,
    NormalizedTradeEvent,
    ProductTypeLiteral,
)

# Official endpoints per https://docs.coindcx.com/ (verified 2026-11-10):
# - Spot sockets (all Spot public channels incl. "Get New Trade"): `socketEndpoint = 'wss://stream-spot.coindcx.com'`
# - Futures sockets (`@trades-futures`, futures account channels): `socketEndpoint = 'wss://stream.coindcx.com'`
# Both servers speak Socket.IO v2 (client 2.4.0 required) over Engine.IO v3 (`EIO=3`).
COINDCX_SPOT_SOCKETIO_WS_URL = (
    "wss://stream-spot.coindcx.com/socket.io/?EIO=3&transport=websocket"
)
COINDCX_FUTURES_SOCKETIO_WS_URL = (
    "wss://stream.coindcx.com/socket.io/?EIO=3&transport=websocket"
)
# Backward-compatible alias (Futures/legacy host).
COINDCX_SOCKETIO_WS_URL = COINDCX_FUTURES_SOCKETIO_WS_URL

# Rate-Limit & Connection Contracts (ISTS-3.3A)
# Official documentation reference: https://docs.coindcx.com/
# Verification Date: 2026-11-21
# Official CoinDCX developer documentation does NOT publish a numeric WebSocket join/leave
# message rate limit. The 10.0 msgs/sec threshold is a configurable LOCAL APPLICATION SAFETY CAP,
# not an official CoinDCX provider limit. REST rate limits must NOT be conflated with WS join rates.
COINDCX_LOCAL_SAFETY_CAP: float = 10.0
COINDCX_MIN_SPACING_SEC: float = 0.05
COINDCX_DOCS_VERIFICATION_DATE: str = "2026-11-21"

StreamConnectionState = Literal[
    "DISCONNECTED",
    "CONNECTING",
    "CONNECTED",
    "RECONNECTING",
    "ERROR",
]


@dataclass(frozen=True)
class CoinDCXOverflowEvent:
    """Out-of-band overflow incident event dispatched when an event is dropped or rejected."""

    provider: str = "COINDCX"
    product_type: str = "SPOT"  # or "FUTURES"
    instrument_id: str | None = None
    event_name: str = ""
    dropped_timestamp_ms: int | None = None
    receive_timestamp_ms: int = 0
    queue_capacity: int = 500
    queue_occupancy: int = 0
    dropped_count: int = 1
    reason: Literal[
        "QUEUE_CAPACITY",
        "BYTE_BUDGET_EXCEEDED",
        "SYSTEM_QUEUE_CAPACITY",
        "MAX_SUBSCRIPTIONS_EXCEEDED",
    ] = "QUEUE_CAPACITY"
    attribution_confidence: Literal["CONFIRMED", "UNKNOWN", "PARTIAL"] = "CONFIRMED"


class ActiveSubscription(BaseModel):
    """Represents a single active instrument subscription on a CoinDCX adapter."""

    instrument_id: str
    symbol: str
    provider_pair: str
    product_type: ProductTypeLiteral
    channel_name: str
    depth_channel_name: str | None = None
    subscribed_at: str


class AdapterConnectionStatus(BaseModel):
    """Rich connection status exposed to the backend diagnostics and frontend UI."""

    product_type: ProductTypeLiteral
    state: StreamConnectionState = "DISCONNECTED"
    endpoint: str = COINDCX_SOCKETIO_WS_URL
    sid: str | None = None
    active_subscriptions: list[str] = Field(default_factory=list)
    active_channels: list[str] = Field(default_factory=list)
    reconnect_attempts: int = 0
    last_connected_at: str | None = None
    last_message_at: str | None = None
    last_pong_at: str | None = None
    last_disconnect_ms: int | None = None
    last_error: str | None = None
    queue_size: int = 0
    queue_max_size: int = 500
    dropped_messages_count: int = 0
    stale_disconnects_count: int = 0
    active_queues_count: int = 0
    instrument_drop_counts: dict[str, int] = Field(default_factory=dict)
    unattributed_drop_count: int = 0


def parse_engineio_frame(raw_frame: str) -> tuple[str, Any]:
    """Parse an Engine.IO v3 / Socket.IO v2 text frame.

    Returns `(frame_type, payload)` where `frame_type` is one of:
    - `"open"` (`0{...}`)
    - `"close"` (`1`)
    - `"ping"` (`2`)
    - `"pong"` (`3`)
    - `"sio_connect"` (`40`)
    - `"sio_disconnect"` (`41`)
    - `"sio_event"` (`42[...]`)
    - `"unknown"`
    """
    if not isinstance(raw_frame, str) or not raw_frame:
        return "unknown", None

    if raw_frame.startswith("0"):
        body = raw_frame[1:]
        try:
            return "open", json.loads(body) if body else {}
        except (ValueError, TypeError):
            return "open", {}
    if raw_frame == "1":
        return "close", None
    if raw_frame.startswith("2"):
        return "ping", raw_frame[1:] or None
    if raw_frame.startswith("3"):
        return "pong", raw_frame[1:] or None
    if raw_frame.startswith("40"):
        return "sio_connect", None
    if raw_frame.startswith("41"):
        return "sio_disconnect", None
    if raw_frame.startswith("42"):
        body = raw_frame[2:]
        try:
            parsed = json.loads(body)
            if isinstance(parsed, list) and len(parsed) >= 1 and isinstance(parsed[0], str):
                event_name = parsed[0]
                event_payload = parsed[1] if len(parsed) > 1 else None
                return "sio_event", (event_name, event_payload)
        except (ValueError, TypeError):
            return "unknown", None
    return "unknown", None


def encode_socketio_event(event_name: str, payload: dict[str, Any]) -> str:
    """Format a Socket.IO v2 event frame (`42["event", {...}]`)."""
    return "42" + json.dumps([event_name, payload], separators=(",", ":"))


class CoinDCXBaseWebSocketAdapter:
    """Base Engine.IO v3 / Socket.IO v2 WebSocket adapter for a single CoinDCX product type."""

    def __init__(
        self,
        *,
        product_type: ProductTypeLiteral,
        trade_processor: LiveTradeProcessor,
        on_trade_callback: Callable[[NormalizedTradeEvent], Awaitable[None]] | None = None,
        on_depth_callback: Callable[[ProductTypeLiteral, str, str, Any, int], Awaitable[None]] | None = None,
        on_state_change: Callable[[AdapterConnectionStatus], Awaitable[None]] | None = None,
        on_reconnected: Callable[[ProductTypeLiteral, list[ActiveSubscription], int | None, int], Awaitable[None]] | None = None,
        on_overflow_callback: Callable[[CoinDCXOverflowEvent], Awaitable[None]] | None = None,
        byte_budget: AggregateByteBudgetManager | None = None,
        ws_url: str = COINDCX_SOCKETIO_WS_URL,
        max_subscriptions: int = 32,
        max_queue_size: int = 500,
        max_system_queue_size: int = 100,
        max_instrument_queues: int = 64,
        connect_timeout_sec: float = 10.0,
        base_reconnect_delay_sec: float = 1.0,
        max_reconnect_delay_sec: float = 30.0,
        stale_timeout_sec: float = 45.0,
        connector_factory: Callable[..., Any] | None = None,
    ) -> None:
        self.product_type: ProductTypeLiteral = product_type
        self.trade_processor = trade_processor
        self.on_trade_callback = on_trade_callback
        self.on_depth_callback = on_depth_callback
        self.on_state_change = on_state_change
        self.on_reconnected = on_reconnected
        self.on_overflow_callback = on_overflow_callback
        self.byte_budget: AggregateByteBudgetManager = byte_budget or AggregateByteBudgetManager()
        self.ws_url = ws_url
        self.max_subscriptions = max(1, max_subscriptions)
        self.max_instrument_queue_size = max(1, max_queue_size)
        self.max_system_queue_size = max(1, min(max_queue_size, max_system_queue_size))
        self.max_instrument_queues = max(1, max_instrument_queues)
        self.connect_timeout_sec = max(1.0, connect_timeout_sec)
        self.base_reconnect_delay_sec = max(0.05, base_reconnect_delay_sec)
        self.max_reconnect_delay_sec = max(self.base_reconnect_delay_sec, max_reconnect_delay_sec)
        self.default_stale_timeout_sec = max(2.0, stale_timeout_sec)
        self._connector_factory = connector_factory

        self._state: StreamConnectionState = "DISCONNECTED"
        self._sid: str | None = None
        self._subscriptions: dict[str, ActiveSubscription] = {}
        self._pair_to_sub: dict[str, ActiveSubscription] = {}
        self._reconnect_attempts: int = 0
        self._last_connected_at: str | None = None
        self._last_message_at: str | None = None
        self._last_message_monotonic: float = 0.0
        self._last_pong_at: str | None = None
        self._last_disconnect_ms: int | None = None
        self._last_error: str | None = None
        self._dropped_messages_count: int = 0
        self._stale_disconnects_count: int = 0

        self._ping_interval_sec: float = 20.0
        self._stale_timeout_sec: float = self.default_stale_timeout_sec

        self._ws: Any = None
        self._lifecycle_lock = asyncio.Lock()
        self._stop_event = asyncio.Event()
        self._runner_task: asyncio.Task[None] | None = None
        self._consumer_task: asyncio.Task[None] | None = None

        # Bounded per-instrument and system queues
        self._instrument_queues: dict[
            str, asyncio.Queue[tuple[str, Any, int, ByteReservationHandle]]
        ] = {}
        self._system_queue: asyncio.Queue[
            tuple[str, Any, int, ByteReservationHandle | None]
        ] = asyncio.Queue(maxsize=self.max_system_queue_size)
        self._instrument_drop_counts: dict[str, int] = {}
        self._unattributed_drop_count: int = 0

        # ISTS-3.3 / ISTS-3.3A: Bounded subscription replay pacing with local safety cap
        self.application_message_rate_cap: float = COINDCX_LOCAL_SAFETY_CAP
        self._connection_generation: int = 0
        self._subscription_scheduler = SubscriptionScheduler(
            config=SubscriptionSchedulerConfig(
                provider="COINDCX",
                product_type=self.product_type,
                max_messages_per_second=self.application_message_rate_cap,
                min_spacing_sec=COINDCX_MIN_SPACING_SEC,
                max_burst=2,
                max_queue_depth=1000,
                reserved_control_headroom=1,
            ),
            send_callback=self._dispatch_subscription_frame,
        )

    @property
    def max_queue_size(self) -> int:
        """Backward-compatible property returning the per-instrument queue capacity."""
        return self.max_instrument_queue_size

    @property
    def _raw_queue(self) -> Any:
        """Backward-compatible synthetic accessor for tests inspecting single queue depth."""
        if len(self._instrument_queues) == 1:
            return next(iter(self._instrument_queues.values()))
        return self._system_queue

    def format_trade_channel(self, provider_pair: str) -> str:
        """Return the official CoinDCX trade channel name for this product."""
        raise NotImplementedError

    def format_depth_channel(self, provider_pair: str) -> str | None:
        """Return the official CoinDCX Level-2 order-book depth channel name for this product."""
        return None

    def get_status(self) -> AdapterConnectionStatus:
        total_qsize = (
            sum(q.qsize() for q in self._instrument_queues.values())
            + self._system_queue.qsize()
        )
        return AdapterConnectionStatus(
            product_type=self.product_type,
            state=self._state,
            endpoint=self.ws_url,
            sid=self._sid,
            active_subscriptions=list(self._subscriptions.keys()),
            active_channels=[s.channel_name for s in self._subscriptions.values()],
            reconnect_attempts=self._reconnect_attempts,
            last_connected_at=self._last_connected_at,
            last_message_at=self._last_message_at,
            last_pong_at=self._last_pong_at,
            last_disconnect_ms=self._last_disconnect_ms,
            last_error=self._last_error,
            queue_size=total_qsize,
            queue_max_size=self.max_instrument_queue_size,
            dropped_messages_count=self._dropped_messages_count,
            stale_disconnects_count=self._stale_disconnects_count,
            active_queues_count=len(self._instrument_queues),
            instrument_drop_counts=dict(self._instrument_drop_counts),
            unattributed_drop_count=self._unattributed_drop_count,
        )

    async def _set_state(
        self,
        new_state: StreamConnectionState,
        error: str | None = None,
    ) -> None:
        changed = self._state != new_state or self._last_error != error
        self._state = new_state
        if error is not None or new_state == "CONNECTED":
            self._last_error = error
        if changed and self.on_state_change is not None:
            try:
                await self.on_state_change(self.get_status())
            except Exception as exc:
                log_event(
                    "ws_state_callback_error",
                    f"State callback failed on {self.product_type}: {exc}",
                    level=30,
                )

    def compute_backoff_delay(self, attempt: int) -> float:
        """Compute deterministic exponential backoff capped at `max_reconnect_delay_sec`."""
        exponent = max(0, min(attempt - 1, 10))
        return min(
            self.base_reconnect_delay_sec * (2**exponent),
            self.max_reconnect_delay_sec,
        )

    async def subscribe(
        self,
        *,
        instrument_id: str,
        symbol: str,
        provider_pair: str,
    ) -> ActiveSubscription:
        """Subscribe to a single active instrument's trade stream without opening duplicate connections."""
        expected_prefix = f"COINDCX:{self.product_type}:"
        if not instrument_id.startswith(expected_prefix):
            raise ValueError(
                f"Cannot subscribe {instrument_id} on {self.product_type} WebSocket adapter"
            )

        clean_pair = provider_pair.strip()
        channel_name = self.format_trade_channel(clean_pair)
        depth_channel_name = self.format_depth_channel(clean_pair)
        now_iso = datetime.now(timezone.utc).isoformat()

        async with self._lifecycle_lock:
            if (
                instrument_id not in self._subscriptions
                and len(self._subscriptions) >= self.max_subscriptions
            ):
                # Evict oldest subscription cleanly if capacity reached
                oldest_id = next(iter(self._subscriptions.keys()))
                await self._unsubscribe_unlocked(oldest_id)

            if (
                instrument_id not in self._instrument_queues
                and len(self._instrument_queues) >= self.max_instrument_queues
            ):
                raise ValueError(
                    f"Maximum active instrument queues limit ({self.max_instrument_queues}) reached on {self.product_type}"
                )

            sub = ActiveSubscription(
                instrument_id=instrument_id,
                symbol=symbol.strip().upper(),
                provider_pair=clean_pair,
                product_type=self.product_type,
                channel_name=channel_name,
                depth_channel_name=depth_channel_name,
                subscribed_at=now_iso,
            )
            already_present = instrument_id in self._subscriptions
            self._subscriptions[instrument_id] = sub
            self._pair_to_sub[clean_pair.upper()] = sub

            if instrument_id not in self._instrument_queues:
                self._instrument_queues[instrument_id] = asyncio.Queue(
                    maxsize=self.max_instrument_queue_size
                )
            if instrument_id not in self._instrument_drop_counts:
                self._instrument_drop_counts[instrument_id] = 0

            # Ensure connection worker is running when at least 1 active subscription exists
            if self._runner_task is None or self._runner_task.done():
                self._stop_event.clear()
                self._subscription_scheduler.start()
                self._consumer_task = asyncio.create_task(self._consume_queue_loop())
                self._runner_task = asyncio.create_task(self._connection_loop())
            elif not already_present and self._state == "CONNECTED" and self._ws is not None:
                await self._send_join(channel_name)
                if depth_channel_name:
                    await self._send_join(depth_channel_name)

        return sub

    async def unsubscribe(self, instrument_id: str) -> bool:
        """Unsubscribe from an instrument channel and stop socket if no active subscriptions remain."""
        async with self._lifecycle_lock:
            removed = await self._unsubscribe_unlocked(instrument_id)
            if not self._subscriptions:
                await self._stop_unlocked()
            return removed

    async def _unsubscribe_unlocked(self, instrument_id: str) -> bool:
        sub = self._subscriptions.pop(instrument_id, None)
        if sub is None:
            return False
        self._pair_to_sub.pop(sub.provider_pair.upper(), None)
        self.trade_processor.reset_instrument_state(instrument_id)

        # Drain queue and release active reservations
        q = self._instrument_queues.pop(instrument_id, None)
        if q is not None:
            while not q.empty():
                try:
                    _, _, _, handle = q.get_nowait()
                    if handle is not None:
                        await handle.release()
                    q.task_done()
                except asyncio.QueueEmpty:
                    break

        if self._state == "CONNECTED" and self._ws is not None:
            for ch in (sub.channel_name, sub.depth_channel_name):
                if not ch:
                    continue
                try:
                    await self._send_leave(ch)
                except Exception:
                    pass
        return True

    async def stop(self) -> None:
        """Cleanly close the WebSocket connection, cancel background tasks, and drain queues."""
        async with self._lifecycle_lock:
            await self._stop_unlocked()

    async def _stop_unlocked(self) -> None:
        self._stop_event.set()
        ws = self._ws
        self._ws = None
        if ws is not None:
            try:
                await ws.close()
            except Exception:
                pass

        for task in (self._runner_task, self._consumer_task):
            if task is not None and not task.done():
                task.cancel()
                try:
                    await task
                except (asyncio.CancelledError, Exception):
                    pass
        self._runner_task = None
        self._consumer_task = None

        if hasattr(self, "_subscription_scheduler") and self._subscription_scheduler is not None:
            try:
                await self._subscription_scheduler.stop()
            except Exception:
                pass

        # Drain all per-instrument queues and release active reservations
        for inst_id, q in list(self._instrument_queues.items()):
            while not q.empty():
                try:
                    _, _, _, handle = q.get_nowait()
                    if handle is not None:
                        await handle.release()
                    q.task_done()
                except asyncio.QueueEmpty:
                    break
        self._instrument_queues.clear()

        # Drain system queue and release active reservations
        while not self._system_queue.empty():
            try:
                _, _, _, handle = self._system_queue.get_nowait()
                if handle is not None:
                    await handle.release()
                self._system_queue.task_done()
            except asyncio.QueueEmpty:
                break

        self._sid = None
        await self._set_state("DISCONNECTED", None)

    async def _dispatch_subscription_frame(self, frame: str) -> None:
        ws = self._ws
        if ws is None:
            return
        state = getattr(ws, "state", None)
        if state is not None and getattr(state, "name", None) is not None:
            if str(state.name) != "OPEN":
                return
        elif getattr(ws, "closed", False):
            return
        await ws.send(frame)

    async def _send_join(self, channel_name: str) -> None:
        if self._ws is None:
            return
        frame = encode_socketio_event("join", {"channelName": channel_name})
        if self._subscription_scheduler.is_running:
            fut = self._subscription_scheduler.schedule(
                action="SUBSCRIBE",
                channel_or_stream=channel_name,
                payload=frame,
                generation=self._connection_generation,
            )
            await fut
        else:
            await self._ws.send(frame)
        log_event(
            "coindcx_ws_channel_joined",
            f"Joined CoinDCX {self.product_type} channel {channel_name}",
            details={"product_type": self.product_type, "channel": channel_name},
        )

    async def _send_leave(self, channel_name: str) -> None:
        if self._ws is None:
            return
        frame = encode_socketio_event("leave", {"channelName": channel_name})
        if self._subscription_scheduler.is_running:
            fut = self._subscription_scheduler.schedule(
                action="UNSUBSCRIBE",
                channel_or_stream=channel_name,
                payload=frame,
                generation=self._connection_generation,
            )
            await fut
        else:
            await self._ws.send(frame)

    def get_subscription_metrics(self) -> SubscriptionSchedulerMetrics:
        """Capture live telemetry snapshot of subscription replay scheduler."""
        return self._subscription_scheduler.get_metrics()

    def _estimate_payload_bytes(self, event_payload: Any) -> int:
        """Estimate payload size in bytes for budget reservation."""
        if isinstance(event_payload, (dict, list)):
            try:
                return max(
                    len(json.dumps(event_payload, separators=(",", ":")).encode("utf-8")),
                    256,
                )
            except Exception:
                return 256
        elif isinstance(event_payload, str):
            return max(len(event_payload.encode("utf-8")), 256)
        return 256

    def _extract_event_timestamp(self, event_payload: Any) -> int | None:
        """Extract trade or event timestamp in ms if present in payload."""
        if isinstance(event_payload, dict):
            for k in ("T", "timestamp", "time", "t"):
                if k in event_payload:
                    try:
                        return int(event_payload[k])
                    except (ValueError, TypeError):
                        pass
            raw_data = event_payload.get("data")
            if isinstance(raw_data, str):
                try:
                    parsed = json.loads(raw_data)
                    if isinstance(parsed, dict):
                        for k in ("T", "timestamp", "time", "t"):
                            if k in parsed:
                                return int(parsed[k])
                except (ValueError, TypeError):
                    pass
            elif isinstance(raw_data, dict):
                for k in ("T", "timestamp", "time", "t"):
                    if k in raw_data:
                        try:
                            return int(raw_data[k])
                        except (ValueError, TypeError):
                            pass
            elif isinstance(raw_data, list) and raw_data:
                first = raw_data[0]
                if isinstance(first, dict):
                    for k in ("T", "timestamp", "time", "t"):
                        if k in first:
                            try:
                                return int(first[k])
                            except (ValueError, TypeError):
                                pass
        return None

    def _dispatch_overflow_event(self, event: CoinDCXOverflowEvent) -> None:
        """Dispatch out-of-band overflow event safely without throwing."""
        self._dropped_messages_count += event.dropped_count
        if event.instrument_id:
            self._instrument_drop_counts[event.instrument_id] = (
                self._instrument_drop_counts.get(event.instrument_id, 0)
                + event.dropped_count
            )
        else:
            self._unattributed_drop_count += event.dropped_count

        if self.on_overflow_callback is not None:
            try:
                res = self.on_overflow_callback(event)
                if asyncio.iscoroutine(res):
                    try:
                        loop = asyncio.get_running_loop()
                        task = loop.create_task(res)
                        task.add_done_callback(self._on_overflow_task_done)
                    except RuntimeError:
                        try:
                            asyncio.run(res)
                        except Exception as exc:
                            log_event(
                                "coindcx_ws_overflow_callback_error",
                                f"Overflow callback execution error: {exc}",
                                level=30,
                            )
            except Exception as exc:
                log_event(
                    "coindcx_ws_overflow_callback_error",
                    f"Overflow callback invocation error: {exc}",
                    level=30,
                )

    def _on_overflow_task_done(self, task: asyncio.Task[None]) -> None:
        try:
            task.result()
        except asyncio.CancelledError:
            pass
        except Exception as exc:
            log_event(
                "coindcx_ws_overflow_task_error",
                f"Overflow callback task failed: {exc}",
                level=30,
            )

    def _enqueue_event(self, event_name: str, event_payload: Any, recv_ms: int) -> None:
        """Push a Socket.IO event into the bounded per-instrument or system queue."""
        target_sub = None
        if event_name in ("new-trade", "depth-snapshot", "depth-update"):
            target_sub = self._match_subscription(event_payload)
        est_bytes = self._estimate_payload_bytes(event_payload)
        ts_ms = self._extract_event_timestamp(event_payload)

        if target_sub is not None:
            inst_id = target_sub.instrument_id
            q = self._instrument_queues.get(inst_id)
            if q is None:
                q = asyncio.Queue(maxsize=self.max_instrument_queue_size)
                self._instrument_queues[inst_id] = q

            stream_key = StreamKey("COINDCX", self.product_type, inst_id)
            res = self.byte_budget.try_reserve_sync(stream_key, est_bytes)

            if not res.success:
                self._dispatch_overflow_event(
                    CoinDCXOverflowEvent(
                        provider="COINDCX",
                        product_type=self.product_type,
                        instrument_id=inst_id,
                        event_name=event_name,
                        dropped_timestamp_ms=ts_ms,
                        receive_timestamp_ms=recv_ms,
                        queue_capacity=self.max_instrument_queue_size,
                        queue_occupancy=q.qsize(),
                        dropped_count=1,
                        reason="BYTE_BUDGET_EXCEEDED",
                        attribution_confidence="CONFIRMED",
                    )
                )
                return

            if q.full():
                try:
                    ev_name, ev_payload, ev_recv_ms, ev_handle = q.get_nowait()
                    q.task_done()
                    if ev_handle is not None:
                        ev_handle.release_sync()
                    ev_ts = self._extract_event_timestamp(ev_payload)
                    self._dispatch_overflow_event(
                        CoinDCXOverflowEvent(
                            provider="COINDCX",
                            product_type=self.product_type,
                            instrument_id=inst_id,
                            event_name=ev_name,
                            dropped_timestamp_ms=ev_ts,
                            receive_timestamp_ms=ev_recv_ms,
                            queue_capacity=self.max_instrument_queue_size,
                            queue_occupancy=q.qsize(),
                            dropped_count=1,
                            reason="QUEUE_CAPACITY",
                            attribution_confidence="CONFIRMED",
                        )
                    )
                except asyncio.QueueEmpty:
                    pass

            try:
                q.put_nowait((event_name, event_payload, recv_ms, res.handle))
            except asyncio.QueueFull:
                if res.handle is not None:
                    res.handle.release_sync()
                self._dispatch_overflow_event(
                    CoinDCXOverflowEvent(
                        provider="COINDCX",
                        product_type=self.product_type,
                        instrument_id=inst_id,
                        event_name=event_name,
                        dropped_timestamp_ms=ts_ms,
                        receive_timestamp_ms=recv_ms,
                        queue_capacity=self.max_instrument_queue_size,
                        queue_occupancy=q.qsize(),
                        dropped_count=1,
                        reason="QUEUE_CAPACITY",
                        attribution_confidence="CONFIRMED",
                    )
                )
        else:
            # Unattributed or system frame
            stream_key = StreamKey("COINDCX", self.product_type, "SYSTEM")
            res = self.byte_budget.try_reserve_sync(stream_key, est_bytes)
            handle = res.handle if res.success else None

            if self._system_queue.full():
                try:
                    ev_name, ev_payload, ev_recv_ms, ev_handle = self._system_queue.get_nowait()
                    self._system_queue.task_done()
                    if ev_handle is not None:
                        ev_handle.release_sync()
                    ev_ts = self._extract_event_timestamp(ev_payload)
                    self._dispatch_overflow_event(
                        CoinDCXOverflowEvent(
                            provider="COINDCX",
                            product_type=self.product_type,
                            instrument_id=None,
                            event_name=ev_name,
                            dropped_timestamp_ms=ev_ts,
                            receive_timestamp_ms=ev_recv_ms,
                            queue_capacity=self.max_system_queue_size,
                            queue_occupancy=self._system_queue.qsize(),
                            dropped_count=1,
                            reason="SYSTEM_QUEUE_CAPACITY",
                            attribution_confidence="UNKNOWN",
                        )
                    )
                except asyncio.QueueEmpty:
                    pass

            try:
                self._system_queue.put_nowait((event_name, event_payload, recv_ms, handle))
            except asyncio.QueueFull:
                if handle is not None:
                    handle.release_sync()
                self._dispatch_overflow_event(
                    CoinDCXOverflowEvent(
                        provider="COINDCX",
                        product_type=self.product_type,
                        instrument_id=None,
                        event_name=event_name,
                        dropped_timestamp_ms=ts_ms,
                        receive_timestamp_ms=recv_ms,
                        queue_capacity=self.max_system_queue_size,
                        queue_occupancy=self._system_queue.qsize(),
                        dropped_count=1,
                        reason="SYSTEM_QUEUE_CAPACITY",
                        attribution_confidence="UNKNOWN",
                    )
                )

    async def _consume_queue_loop(self) -> None:
        """Process incoming Socket.IO events using fair round-robin scheduling across instrument queues."""
        while not self._stop_event.is_set():
            had_work = False

            # 1. Round-robin over instrument queues (at most 16 items per queue per cycle)
            for inst_id, q in list(self._instrument_queues.items()):
                count = 0
                while not q.empty() and count < 16:
                    try:
                        event_name, event_payload, recv_ms, handle = q.get_nowait()
                    except asyncio.QueueEmpty:
                        break
                    had_work = True
                    count += 1
                    try:
                        await self._handle_queued_event(event_name, event_payload, recv_ms)
                    except Exception as exc:
                        log_event(
                            "coindcx_ws_consumer_error",
                            f"Error processing {self.product_type} trade event for {inst_id}: {exc}",
                            level=30,
                        )
                    finally:
                        if handle is not None:
                            await handle.release()
                        q.task_done()

            # 2. System queue (at most 16 items per cycle)
            sys_count = 0
            while not self._system_queue.empty() and sys_count < 16:
                try:
                    event_name, event_payload, recv_ms, handle = self._system_queue.get_nowait()
                except asyncio.QueueEmpty:
                    break
                had_work = True
                sys_count += 1
                try:
                    await self._handle_queued_event(event_name, event_payload, recv_ms)
                except Exception as exc:
                    log_event(
                        "coindcx_ws_system_consumer_error",
                        f"Error processing {self.product_type} system event: {exc}",
                        level=30,
                    )
                finally:
                    if handle is not None:
                        await handle.release()
                    self._system_queue.task_done()

            if not had_work:
                try:
                    await asyncio.sleep(0.01)
                except asyncio.CancelledError:
                    return
            else:
                await asyncio.sleep(0)

    async def _handle_queued_event(
        self,
        event_name: str,
        event_payload: Any,
        recv_ms: int,
    ) -> None:
        if event_name in ("depth-snapshot", "depth-update"):
            target_sub = self._match_subscription(event_payload)
            if target_sub is not None and self.on_depth_callback is not None:
                await self.on_depth_callback(
                    self.product_type,
                    target_sub.instrument_id,
                    event_name,
                    event_payload,
                    recv_ms,
                )
            return

        if event_name != "new-trade":
            self.trade_processor.stats.non_trade_rejected_count += 1
            return

        # Identify which active subscription this trade belongs to
        target_sub = self._match_subscription(event_payload)
        if target_sub is None:
            return

        trade = self.trade_processor.process_raw_trade(
            expected_product_type=self.product_type,
            instrument_id=target_sub.instrument_id,
            symbol=target_sub.symbol,
            provider_pair=target_sub.provider_pair,
            event_name=event_name,
            payload=event_payload,
            receive_timestamp_ms=recv_ms,
        )
        if trade is not None and self.on_trade_callback is not None:
            await self.on_trade_callback(trade)

    def _match_subscription(self, event_payload: Any) -> ActiveSubscription | None:
        """Resolve the subscribed instrument for an incoming trade payload."""
        if not self._subscriptions:
            return None

        inner: Any = event_payload
        if isinstance(event_payload, dict) and "data" in event_payload:
            raw_data = event_payload["data"]
            if isinstance(raw_data, str):
                try:
                    inner = json.loads(raw_data)
                except (ValueError, TypeError):
                    return None
            elif isinstance(raw_data, dict):
                inner = raw_data

        if isinstance(inner, dict):
            raw_s = str(inner.get("s") or "").strip().upper()
            if raw_s:
                if raw_s in self._pair_to_sub:
                    return self._pair_to_sub[raw_s]
                for sub in self._subscriptions.values():
                    if sub.symbol == raw_s or sub.provider_pair.upper() == raw_s:
                        return sub

        if len(self._subscriptions) == 1:
            return next(iter(self._subscriptions.values()))
        return None

    async def _open_connection(self) -> Any:
        if self._connector_factory is not None:
            return self._connector_factory(self.ws_url)
        return websockets.connect(
            self.ws_url,
            ping_interval=None,
            open_timeout=self.connect_timeout_sec,
            close_timeout=3.0,
            max_size=2_000_000,
        )

    async def _connection_loop(self) -> None:
        """Supervise the Socket.IO connection with heartbeat, stale detection, and exponential backoff."""
        was_ever_connected = False
        while not self._stop_event.is_set() and self._subscriptions:
            initial_state: StreamConnectionState = (
                "RECONNECTING" if was_ever_connected or self._reconnect_attempts > 0 else "CONNECTING"
            )
            await self._set_state(initial_state, self._last_error)

            try:
                async with await self._open_connection() as ws:
                    self._ws = ws
                    await self._perform_socketio_handshake(ws)

                    now_dt = datetime.now(timezone.utc)
                    now_iso = now_dt.isoformat()
                    now_ms = int(now_dt.timestamp() * 1000)
                    prev_disconnect_ms = self._last_disconnect_ms
                    is_reconnect = was_ever_connected or self._reconnect_attempts > 0

                    was_ever_connected = True
                    self._reconnect_attempts = 0
                    self._last_connected_at = now_iso
                    self._last_message_at = now_iso
                    self._last_message_monotonic = time.monotonic()
                    self._last_disconnect_ms = None
                    self._connection_generation += 1
                    self._subscription_scheduler.advance_generation(self._connection_generation)
                    self._subscription_scheduler.start()
                    await self._set_state("CONNECTED", None)

                    # Subscribe / Resubscribe to all active instrument trade + depth channels
                    active_subs = list(self._subscriptions.values())
                    for sub in active_subs:
                        await self._send_join(sub.channel_name)
                        if sub.depth_channel_name:
                            await self._send_join(sub.depth_channel_name)

                    # Run reconnect REST backfill asynchronously so Engine.IO heartbeats never starve
                    if is_reconnect and self.on_reconnected is not None and active_subs:
                        async def _run_reconnect_hook() -> None:
                            try:
                                await self.on_reconnected(  # type: ignore[misc]
                                    self.product_type,
                                    active_subs,
                                    prev_disconnect_ms,
                                    now_ms,
                                )
                            except Exception as exc:
                                log_event(
                                    "coindcx_ws_reconnect_hook_error",
                                    f"Reconnect hook error on {self.product_type}: {exc}",
                                    level=30,
                                )
                        asyncio.create_task(_run_reconnect_hook())

                    await self._run_active_session(ws)

            except asyncio.CancelledError:
                return
            except Exception as exc:
                self._ws = None
                self._sid = None
                if self._last_disconnect_ms is None:
                    self._last_disconnect_ms = int(time.time() * 1000)
                self._reconnect_attempts += 1
                err_msg = f"{type(exc).__name__}: {exc}"
                log_event(
                    "coindcx_ws_connection_error",
                    f"CoinDCX {self.product_type} WebSocket error (attempt {self._reconnect_attempts}): {err_msg}",
                    level=30,
                    details={
                        "product_type": self.product_type,
                        "attempt": self._reconnect_attempts,
                        "error": err_msg,
                    },
                )
                if self._stop_event.is_set() or not self._subscriptions:
                    break

                await self._set_state("RECONNECTING", err_msg)
                delay = self.compute_backoff_delay(self._reconnect_attempts)
                try:
                    await asyncio.wait_for(self._stop_event.wait(), timeout=delay)
                    break
                except asyncio.TimeoutError:
                    continue

        self._ws = None
        if not self._stop_event.is_set() and not self._subscriptions:
            await self._set_state("DISCONNECTED", None)

    async def _perform_socketio_handshake(self, ws: Any) -> None:
        """Complete Engine.IO v3 (`0{...}`) and Socket.IO v2 (`40`) opening handshake."""
        deadline = time.monotonic() + self.connect_timeout_sec
        got_open = False
        got_sio_connect = False

        while time.monotonic() < deadline and not (got_open and got_sio_connect):
            remaining = max(0.2, deadline - time.monotonic())
            raw = await asyncio.wait_for(ws.recv(), timeout=remaining)
            if not isinstance(raw, str):
                raw = raw.decode("utf-8", errors="ignore")
            ftype, payload = parse_engineio_frame(raw)
            if ftype == "open":
                got_open = True
                if isinstance(payload, dict):
                    self._sid = str(payload.get("sid") or "") or None
                    ping_interval_ms = float(payload.get("pingInterval") or 25000)
                    ping_timeout_ms = float(payload.get("pingTimeout") or 20000)
                    self._ping_interval_sec = max(1.0, (ping_interval_ms / 1000.0) * 0.8)
                    self._stale_timeout_sec = min(
                        self.default_stale_timeout_sec,
                        max(2.0, (ping_interval_ms + ping_timeout_ms) / 1000.0 + 3.0),
                    )
            elif ftype == "sio_connect":
                got_sio_connect = True
            elif ftype == "ping":
                await ws.send("3")
                self._subscription_scheduler.record_control_frame()

        if not got_open:
            raise TimeoutError(f"CoinDCX {self.product_type} Engine.IO handshake timed out")

    async def _run_active_session(self, ws: Any) -> None:
        """Receive frames, send Engine.IO heartbeats, and detect stale connections."""
        next_ping_at = time.monotonic() + self._ping_interval_sec

        while not self._stop_event.is_set() and self._subscriptions:
            now_mono = time.monotonic()
            # 1. Stale connection watchdog
            if (now_mono - self._last_message_monotonic) >= self._stale_timeout_sec:
                self._stale_disconnects_count += 1
                self._last_disconnect_ms = int(time.time() * 1000)
                await self._set_state(
                    "RECONNECTING",
                    f"Stale {self.product_type} stream detected (no traffic for {self._stale_timeout_sec:.1f}s)",
                )
                raise TimeoutError(
                    f"CoinDCX {self.product_type} WebSocket connection became stale"
                )

            # 2. Send scheduled Engine.IO heartbeat ping ("2")
            if now_mono >= next_ping_at:
                await ws.send("2")
                self._subscription_scheduler.record_control_frame()
                next_ping_at = time.monotonic() + self._ping_interval_sec

            wait_timeout = max(
                0.1,
                min(
                    next_ping_at - time.monotonic(),
                    self._stale_timeout_sec - (time.monotonic() - self._last_message_monotonic),
                    2.0,
                ),
            )
            try:
                raw = await asyncio.wait_for(ws.recv(), timeout=wait_timeout)
            except asyncio.TimeoutError:
                continue

            recv_ms = int(time.time() * 1000)
            self._last_message_monotonic = time.monotonic()
            self._last_message_at = datetime.now(timezone.utc).isoformat()

            if not isinstance(raw, str):
                raw = raw.decode("utf-8", errors="ignore")

            ftype, payload = parse_engineio_frame(raw)
            if ftype == "ping":
                await ws.send("3")
                self._subscription_scheduler.record_control_frame()
            elif ftype == "pong":
                self._last_pong_at = self._last_message_at
            elif ftype in ("close", "sio_disconnect"):
                self._last_disconnect_ms = recv_ms
                raise ConnectionError(f"Server closed {self.product_type} Socket.IO session")
            elif ftype == "sio_event" and isinstance(payload, tuple):
                ev_name, ev_payload = payload
                self._enqueue_event(ev_name, ev_payload, recv_ms)


class CoinDCXSpotWebSocketAdapter(CoinDCXBaseWebSocketAdapter):
    """Independent CoinDCX Spot WebSocket Adapter (`{provider_pair}@trades`)."""

    def __init__(self, **kwargs: Any) -> None:
        kwargs.setdefault("ws_url", COINDCX_SPOT_SOCKETIO_WS_URL)
        super().__init__(product_type="SPOT", **kwargs)

    def format_trade_channel(self, provider_pair: str) -> str:
        return f"{provider_pair.strip()}@trades"

    def format_depth_channel(self, provider_pair: str) -> str:
        return f"{provider_pair.strip()}@orderbook@50"


class CoinDCXFuturesWebSocketAdapter(CoinDCXBaseWebSocketAdapter):
    """Independent CoinDCX Futures WebSocket Adapter (`{provider_pair}@trades-futures`)."""

    def __init__(self, **kwargs: Any) -> None:
        kwargs.setdefault("ws_url", COINDCX_FUTURES_SOCKETIO_WS_URL)
        super().__init__(product_type="FUTURES", **kwargs)

    def format_trade_channel(self, provider_pair: str) -> str:
        return f"{provider_pair.strip()}@trades-futures"

    def format_depth_channel(self, provider_pair: str) -> str:
        return f"{provider_pair.strip()}@orderbook@50-futures"
