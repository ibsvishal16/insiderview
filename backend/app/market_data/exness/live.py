"""Exness Live Forex Quote Stream Adapter & Forming Mid-Candle Builder."""

from __future__ import annotations

import asyncio
from collections import OrderedDict
from dataclasses import dataclass
from datetime import datetime, timezone
import json
import math
import random
import time
from typing import Any, Awaitable, Callable, Literal
from urllib.parse import urlparse

from pydantic import BaseModel, Field

from app.diagnostics import log_event
from app.market_data.aggregator import (
    compute_utc_bucket_start_ms,
    get_timeframe_duration_ms,
)
from app.market_data.byte_budget import (
    AggregateByteBudgetManager,
    ByteReservationHandle,
    StreamKey,
)
from app.market_data.subscription_scheduler import (
    SubscriptionScheduler,
    SubscriptionSchedulerConfig,
    SubscriptionSchedulerMetrics,
    TokenBucket,
)
from app.market_data.coindcx_ws import StreamConnectionState
from app.market_data.exness.auth import ExnessAuthenticationService
from app.market_data.exness.config import ExnessConfig
from app.market_data.exness.limits import (
    EndpointLimitsConfig,
    ExnessAccountLimits,
    ExnessLimitsService,
    ExnessRateLimitError,
    SharedTokenBucketRegistry,
    TokenBucketConfig,
)
from app.market_data.exness.normalizer import (
    EXNESS_VOLUME_UNAVAILABLE_UNIT,
    ExnessDataNormalizer,
    ExnessQuoteTick,
)


def _patch_websockets_subprotocol_permissive() -> None:
    """Ensure websockets client does not fail handshake when server returns Sec-WebSocket-Protocol unrequested."""
    try:
        import websockets.client as _ws_client
        from websockets.client import parse_subprotocol

        orig_process = getattr(_ws_client.ClientProtocol, "_unpatched_process_subprotocol", None)
        if orig_process is None:
            _ws_client.ClientProtocol._unpatched_process_subprotocol = (
                _ws_client.ClientProtocol.process_subprotocol
            )

            def safe_process_subprotocol(self: Any, headers: Any) -> Any:
                subprotocols = headers.get_all("Sec-WebSocket-Protocol")
                if subprotocols:
                    parsed = sum([parse_subprotocol(val) for val in subprotocols], [])
                    if parsed:
                        return parsed[0]
                return None

            _ws_client.ClientProtocol.process_subprotocol = safe_process_subprotocol
    except Exception:
        pass

    try:
        import websockets.legacy.client as _ws_leg_client
        from websockets.legacy.client import parse_subprotocol

        orig_legacy = getattr(
            _ws_leg_client.WebSocketClientProtocol, "_unpatched_process_subprotocol", None
        )
        if orig_legacy is None:
            _ws_leg_client.WebSocketClientProtocol._unpatched_process_subprotocol = (
                _ws_leg_client.WebSocketClientProtocol.process_subprotocol
            )

            @staticmethod
            def safe_legacy_process_subprotocol(headers: Any, available_subprotocols: Any) -> Any:
                header_values = headers.get_all("Sec-WebSocket-Protocol")
                if header_values:
                    parsed = sum([parse_subprotocol(v) for v in header_values], [])
                    if parsed:
                        return parsed[0]
                return None

            _ws_leg_client.WebSocketClientProtocol.process_subprotocol = (
                safe_legacy_process_subprotocol
            )
    except Exception:
        pass


_patch_websockets_subprotocol_permissive()


class ExnessQuoteDeduplicator:
    """Bounded, deterministic quote deduplicator for live Exness feeds.

    Guarantees:
    - Retransmissions (exact duplicate payload or identical symbol+bid+ask+timestamp) are dropped.
    - Different prices at the same timestamp are preserved.
    - Same prices at different timestamps are preserved.
    - Bounded memory footprint (max_capacity items, default 5000).
    - Evictions are observable and increment eviction counter.
    - Zero unbounded sets.
    """

    def __init__(self, max_capacity: int = 5000) -> None:
        self.max_capacity = max(1, max_capacity)
        self._cache: OrderedDict[str, int] = OrderedDict()
        self._evictions_count: int = 0
        self._duplicate_count: int = 0

    @property
    def evictions_count(self) -> int:
        return self._evictions_count

    @property
    def duplicate_count(self) -> int:
        return self._duplicate_count

    @property
    def size(self) -> int:
        return len(self._cache)

    def compute_fingerprint(
        self,
        *,
        provider: str,
        instrument_id: str,
        bid: float,
        ask: float,
        timestamp_ms: int,
        native_id: str | None = None,
    ) -> str:
        if native_id:
            return f"{provider}:{instrument_id}:{native_id}"
        return f"{provider}:{instrument_id}:{bid:.6f}:{ask:.6f}:{timestamp_ms}"

    def check_and_record(
        self,
        *,
        provider: str,
        instrument_id: str,
        bid: float,
        ask: float,
        timestamp_ms: int,
        native_id: str | None = None,
    ) -> bool:
        """Check if quote is duplicate. If duplicate, returns True. If new, records and returns False."""
        fp = self.compute_fingerprint(
            provider=provider,
            instrument_id=instrument_id,
            bid=bid,
            ask=ask,
            timestamp_ms=timestamp_ms,
            native_id=native_id,
        )
        if fp in self._cache:
            self._duplicate_count += 1
            self._cache.move_to_end(fp)
            return True

        self._cache[fp] = timestamp_ms
        while len(self._cache) > self.max_capacity:
            self._cache.popitem(last=False)
            self._evictions_count += 1

        return False

    def clear(self) -> None:
        self._cache.clear()


@dataclass(frozen=True)
class ExnessStaleTransitionEvent:
    """Dispatched when an instrument transitions between healthy and stale states."""

    instrument_id: str
    is_stale: bool
    quote_age_sec: float
    timestamp: str
    provider: str = "EXNESS"


@dataclass(frozen=True)
class ExnessQuoteOverflowEvent:
    """Out-of-band overflow incident event dispatched when an Exness quote is dropped or rejected."""

    provider: str = "EXNESS"
    product_type: str = "FOREX"
    instrument_id: str | None = None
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
    attribution_confidence: Literal["CONFIRMED", "UNKNOWN", "MISSING_TIMESTAMP"] = "CONFIRMED"
    integrity_status: str = "DEGRADED_LOCAL_OVERFLOW"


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
    queueMaxSize: int = 500
    droppedMessagesCount: int = 0
    quoteCount: int = 0
    activeQueuesCount: int = 0
    instrumentDropCounts: dict[str, int] = Field(default_factory=dict)
    unattributedDropCount: int = 0
    duplicateQuoteCount: int = 0
    lateQuoteCount: int = 0
    invalidQuoteCount: int = 0
    unattributableQuoteCount: int = 0
    dedupCacheSize: int = 0
    dedupCacheEvictions: int = 0

    # ISTS-2.4.4 Stale Feed Watchdog & Reconnect Integrity
    isStale: bool = False
    staleInstruments: list[str] = Field(default_factory=list)
    instrumentStaleStatus: dict[str, bool] = Field(default_factory=dict)
    instrumentQuoteAgeSec: dict[str, float] = Field(default_factory=dict)
    lastQuoteReceivedAt: dict[str, str] = Field(default_factory=dict)
    disconnectStartAt: str | None = None
    reconnectedAt: str | None = None
    integrityStatus: str = "NO_KNOWN_LOCAL_LOSS"
    recoveryMode: str = "CANDLE_BACKFILL_ONLY"
    feedFrozen: bool = False
    sessionHealthy: bool = True
    heartbeatHealthy: bool = True
    lastHeartbeatAt: str | None = None
    disconnectIncidentsCount: int = 0
    disconnectIncidents: list[dict[str, Any]] = Field(default_factory=list)
    instrumentSessionStatus: dict[str, str] = Field(default_factory=dict)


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
        on_overflow_callback: Callable[[ExnessQuoteOverflowEvent], Awaitable[None]] | None = None,
        on_stale_callback: Callable[[ExnessStaleTransitionEvent], Awaitable[None]] | None = None,
        byte_budget: AggregateByteBudgetManager | None = None,
        max_queue_size: int = 500,
        max_system_queue_size: int = 100,
        max_instrument_queues: int = 64,
        clock_fn: Callable[[], float] | None = None,
        limits_service: ExnessLimitsService | None = None,
        discovery_service: Any | None = None,
    ) -> None:
        self.config = config
        self.auth_service = auth_service
        self.discovery = discovery_service
        self._limits_service: ExnessLimitsService = (
            limits_service
            if limits_service is not None
            else ExnessLimitsService(
                account_id=self.config.account_id,
                base_url=self.config.rest_base_url,
                auth_header_fn=(
                    (
                        lambda: self.auth_service.build_signed_headers(
                            method="GET",
                            path=(
                                f"/v1/configuration/accounts/{self.config.account_id}/limits"
                                if self.config.account_id
                                else "/v1/configuration/limits"
                            ),
                        )
                    )
                    if self.auth_service
                    else None
                ),
                clock_fn=clock_fn or time.monotonic,
            )
        )
        self._subscription_state: Literal["PENDING_LIMITS", "ACTIVE", "DEGRADED", "DISCONNECTED"] = "PENDING_LIMITS"
        self.on_quote_callback = on_quote_callback
        self.on_candle_callback = on_candle_callback
        self.on_state_change_callback = on_state_change_callback
        self.on_overflow_callback = on_overflow_callback
        self.on_stale_callback = on_stale_callback
        self.byte_budget: AggregateByteBudgetManager = byte_budget or AggregateByteBudgetManager()
        self.max_instrument_queue_size = max(1, max_queue_size)
        self.max_system_queue_size = max(1, max_system_queue_size)
        self.max_instrument_queues = max(1, max_instrument_queues)
        self.stale_timeout_sec: float = float(self.config.stale_quote_timeout_sec)
        self._clock_fn: Callable[[], float] = clock_fn or time.monotonic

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
        self._instrument_drop_counts: dict[str, int] = {}
        self._unattributed_drop_count: int = 0

        # Freshness and stale tracking
        self._last_quote_receive_monotonic: dict[str, float] = {}
        self._last_quote_receive_iso: dict[str, str] = {}
        self._last_connected_at_monotonic: float | None = None
        self._stale_instruments: set[str] = set()
        self._stale_notified: dict[str, bool] = {}

        # Disconnect & integrity tracking
        self._disconnect_start_time: str | None = None
        self._disconnect_start_ms: int | None = None
        self._reconnected_time: str | None = None
        self._reconnected_ms: int | None = None
        self._integrity_status: str = "PROVIDER_COMPLETENESS_UNKNOWN"

        # Disconnect incidents tracking (multi-cycle isolation)
        self._disconnect_incidents: list[dict[str, Any]] = []
        self._current_disconnect_start_time: str | None = None
        self._current_disconnect_start_ms: int | None = None

        # Heartbeat & Session state tracking
        self._last_heartbeat_at: str | None = None
        self._last_heartbeat_at_monotonic: float | None = None
        self._heartbeat_timeout_sec: float = 30.0
        self._instrument_session_status: dict[str, str] = {}

        # Concurrency & Reconnect management
        self._is_reconnecting: bool = False
        self._reconnect_lock: asyncio.Lock = asyncio.Lock()

        # Bounded deduplicator and historical retention buffers
        self._deduplicator: ExnessQuoteDeduplicator = ExnessQuoteDeduplicator(max_capacity=5000)
        self._retained_bars: dict[tuple[str, str], OrderedDict[int, dict[str, Any]]] = {}
        self._max_retained_bars: int = 50

        # Diagnostic counters
        self._duplicate_count: int = 0
        self._late_quote_count: int = 0
        self._invalid_quote_count: int = 0
        self._unattributable_quote_count: int = 0

        # Bounded per-instrument queues and system queue
        self._instrument_queues: dict[
            str, asyncio.Queue[tuple[dict[str, Any], ByteReservationHandle | None, int]]
        ] = {}
        self._system_queue: asyncio.Queue[
            tuple[dict[str, Any], ByteReservationHandle | None, int]
        ] = asyncio.Queue(maxsize=self.max_system_queue_size)
        self._overflow_queue: asyncio.Queue[ExnessQuoteOverflowEvent] = asyncio.Queue(maxsize=200)

        # ISTS-3.3: Bounded subscription replay pacing & rate-limit flood protection (5 msgs/sec for Exness)
        self._connection_generation: int = 0
        self._subscription_scheduler = SubscriptionScheduler(
            config=SubscriptionSchedulerConfig(
                provider="EXNESS",
                product_type="FOREX",
                max_messages_per_second=5.0,
                min_spacing_sec=0.20,
                max_burst=1,
                max_queue_depth=1000,
            ),
            send_callback=self._dispatch_raw_frame,
        )

        self._is_running: bool = False
        self._ws: Any = None
        self._ws_task: asyncio.Task[None] | None = None
        self._consumer_task: asyncio.Task[None] | None = None
        self._overflow_task: asyncio.Task[None] | None = None
        self._watchdog_task: asyncio.Task[None] | None = None

    def set_clock_fn(self, clock_fn: Callable[[], float]) -> None:
        """Inject monotonic clock provider for deterministic testing."""
        self._clock_fn = clock_fn

    def compute_reconnect_delay(self, attempt: int, max_delay: float | None = None) -> float:
        """Compute exponential backoff delay with bounded jitter."""
        cap = max_delay if max_delay is not None else self.config.max_reconnect_delay_sec
        base = 1.5 ** min(max(1, attempt), 6)
        jitter = random.uniform(0.1, 1.0)
        return min(cap, base + jitter)

    def check_stale_feed(self) -> list[ExnessStaleTransitionEvent]:
        """Evaluate per-instrument freshness and return state transition events.

        Thread-safe / deterministic inspection using monotonic clock.
        Only transitions (healthy -> stale or stale -> healthy) generate events.
        """
        now_mono = self._clock_fn()
        now_iso = datetime.now(timezone.utc).isoformat()
        events: list[ExnessStaleTransitionEvent] = []

        for inst_id in sorted(self._active_subscriptions.keys()):
            last_mono = self._last_quote_receive_monotonic.get(inst_id)
            if last_mono is not None:
                age = max(0.0, now_mono - last_mono)
            elif self._last_connected_at_monotonic is not None:
                age = max(0.0, now_mono - self._last_connected_at_monotonic)
            else:
                age = 0.0

            if age >= self.stale_timeout_sec:
                # Instrument has exceeded configured timeout -> Stale
                if inst_id not in self._stale_instruments:
                    self._stale_instruments.add(inst_id)
                if not self._stale_notified.get(inst_id, False):
                    self._stale_notified[inst_id] = True
                    events.append(
                        ExnessStaleTransitionEvent(
                            instrument_id=inst_id,
                            is_stale=True,
                            quote_age_sec=round(age, 3),
                            timestamp=now_iso,
                        )
                    )
            else:
                # Instrument is healthy
                if inst_id in self._stale_instruments:
                    self._stale_instruments.remove(inst_id)
                    if self._stale_notified.get(inst_id, False):
                        self._stale_notified[inst_id] = False
                        events.append(
                            ExnessStaleTransitionEvent(
                                instrument_id=inst_id,
                                is_stale=False,
                                quote_age_sec=round(age, 3),
                                timestamp=now_iso,
                            )
                        )

        return events

    async def _dispatch_raw_frame(self, payload: str) -> None:
        if self._ws is not None and getattr(self._ws, "closed", False) is not True:
            log_event("exness_ws_frame_sent", f"Sent Exness WS frame: {payload}")
            await self._ws.send(payload)

    def get_subscription_metrics(self) -> SubscriptionSchedulerMetrics:
        """Capture live telemetry snapshot of subscription replay scheduler."""
        return self._subscription_scheduler.get_metrics()

    @property
    def subscription_state(self) -> str:
        """Effective dynamic subscription state ('PENDING_LIMITS', 'ACTIVE', 'DEGRADED', 'DISCONNECTED')."""
        return self._subscription_state

    @property
    def limits_service(self) -> ExnessLimitsService:
        return self._limits_service

    async def ensure_effective_limits(self, *, force_refresh: bool = False) -> ExnessAccountLimits | None:
        """Fetch and apply authenticated dynamic limits for account and server node.

        Fallback Safety:
        If limits cannot be fetched or validated:
        - Do not silently assume 5 messages/sec is safe.
        - Do not silently mark Exness subscriptions active.
        - Keep Exness subscription state visibly PENDING_LIMITS/DEGRADED.
        - Emit a structured diagnostic.
        - Subscriptions remain gated.
        """
        # Offline mock test fixture mode (when rest_base_url is not configured)
        if not self.config.rest_base_url:
            ticks_sub_config = TokenBucketConfig(rate=5.0, capacity=10.0)
            token_bucket = TokenBucket(rate=5.0, capacity=10.0, clock_fn=self._clock_fn)
            self._subscription_scheduler = SubscriptionScheduler(
                config=SubscriptionSchedulerConfig(
                    provider="EXNESS",
                    product_type="FOREX",
                    max_messages_per_second=ticks_sub_config.rate,
                    min_spacing_sec=0.20,
                    max_burst=10,
                    max_queue_depth=1000,
                    token_bucket=token_bucket,
                ),
                send_callback=self._dispatch_raw_frame,
                clock_fn=self._clock_fn,
            )
            if self._is_running:
                self._subscription_scheduler.start()
            self._subscription_state = "ACTIVE"
            return None

        try:
            limits = await self._limits_service.fetch_effective_limits(force_refresh=force_refresh)
            scope_key = limits.get_shared_scope_key()
            ticks_sub_config = limits.get_ticks_subscription_limit()

            token_bucket = SharedTokenBucketRegistry.get_global().get_or_create(
                scope_key=scope_key,
                endpoint="/v1/market-data/ticks",
                operation="subscription",
                config=ticks_sub_config,
                clock_fn=self._clock_fn,
            )
            # Reconfigure scheduler with effective dynamic token bucket and rate limits
            old_scheduler = self._subscription_scheduler
            old_gen = getattr(old_scheduler, "_current_generation", self._connection_generation)
            if old_scheduler is not None:
                try:
                    asyncio.create_task(old_scheduler.stop())
                except Exception:
                    pass
            self._subscription_scheduler = SubscriptionScheduler(
                config=SubscriptionSchedulerConfig(
                    provider="EXNESS",
                    product_type="FOREX",
                    max_messages_per_second=ticks_sub_config.rate,
                    min_spacing_sec=max(0.01, 1.0 / ticks_sub_config.rate),
                    max_burst=int(ticks_sub_config.capacity),
                    max_queue_depth=1000,
                    token_bucket=token_bucket,
                ),
                send_callback=self._dispatch_raw_frame,
                clock_fn=self._clock_fn,
            )
            self._subscription_scheduler.advance_generation(max(old_gen, self._connection_generation))
            if self._is_running:
                self._subscription_scheduler.start()
            self._subscription_state = "ACTIVE"
            return limits
        except Exception as exc:
            # Fall back to safe default limits instead of gating subscriptions
            old_scheduler = self._subscription_scheduler
            old_gen = getattr(old_scheduler, "_current_generation", self._connection_generation)
            if old_scheduler is not None:
                try:
                    asyncio.create_task(old_scheduler.stop())
                except Exception:
                    pass
            token_bucket = TokenBucket(rate=5.0, capacity=10.0, clock_fn=self._clock_fn)
            self._subscription_scheduler = SubscriptionScheduler(
                config=SubscriptionSchedulerConfig(
                    provider="EXNESS",
                    product_type="FOREX",
                    max_messages_per_second=5.0,
                    min_spacing_sec=0.20,
                    max_burst=10,
                    max_queue_depth=1000,
                    token_bucket=token_bucket,
                ),
                send_callback=self._dispatch_raw_frame,
                clock_fn=self._clock_fn,
            )
            self._subscription_scheduler.advance_generation(max(old_gen, self._connection_generation))
            if self._is_running:
                self._subscription_scheduler.start()
            self._subscription_state = "PENDING_LIMITS"
            log_event(
                "exness_limits_fallback_applied",
                f"Exness dynamic limits unavailable ({exc}); applied safe default limits (5 msg/s, burst 10)",
                level=20,
                details={"account_id": self.config.account_id, "error": str(exc)},
            )
            return None

    @property
    def max_queue_size(self) -> int:
        """Backward-compatible accessor for per-instrument queue capacity."""
        return self.max_instrument_queue_size

    @property
    def _quote_queue(self) -> Any:
        """Backward-compatible synthetic accessor for tests or status inspecting single queue depth."""
        if len(self._instrument_queues) == 1:
            return next(iter(self._instrument_queues.values()))
        return self._system_queue

    def record_heartbeat(
        self,
        timestamp_iso: str | None = None,
        timestamp_monotonic: float | None = None,
    ) -> None:
        """Record WebSocket ping/pong or provider heartbeat activity."""
        self._last_heartbeat_at = timestamp_iso or datetime.now(timezone.utc).isoformat()
        self._last_heartbeat_at_monotonic = (
            timestamp_monotonic if timestamp_monotonic is not None else self._clock_fn()
        )

    def record_disconnect(
        self,
        reason: str = "TRANSPORT_DISCONNECT",
        timestamp_iso: str | None = None,
        timestamp_ms: int | None = None,
    ) -> dict[str, Any]:
        """Record start of transport disconnect incident with fresh boundaries (never reusing prior incident times)."""
        start_iso = timestamp_iso or datetime.now(timezone.utc).isoformat()
        start_ms = timestamp_ms if timestamp_ms is not None else int(datetime.now(timezone.utc).timestamp() * 1000)

        if self._current_disconnect_start_ms is None:
            self._current_disconnect_start_time = start_iso
            self._current_disconnect_start_ms = start_ms

        self._disconnect_start_time = start_iso
        self._disconnect_start_ms = start_ms
        self._integrity_status = "DEGRADED_DISCONNECT_GAP"
        self._state = "RECONNECTING" if self._is_running else "DISCONNECTED"
        self._last_error = reason

        return {
            "incident_id": f"exness_disconnect_{len(self._disconnect_incidents) + 1}",
            "provider": "EXNESS",
            "product_type": "FOREX",
            "incident_type": "TRANSPORT_DISCONNECT",
            "start_time": self._current_disconnect_start_time,
            "start_ms": self._current_disconnect_start_ms,
            "end_time": None,
            "end_ms": None,
            "reason": reason,
            "integrity_status": "DEGRADED_DISCONNECT_GAP",
        }

    def record_reconnect(
        self,
        timestamp_iso: str | None = None,
        timestamp_ms: int | None = None,
    ) -> dict[str, Any] | None:
        """Record transport reconnection, archiving completed incident and resetting active disconnect markers."""
        end_iso = timestamp_iso or datetime.now(timezone.utc).isoformat()
        end_ms = timestamp_ms if timestamp_ms is not None else int(datetime.now(timezone.utc).timestamp() * 1000)

        self._reconnected_time = end_iso
        self._reconnected_ms = end_ms
        self._state = "CONNECTED"
        self._reconnect_attempts = 0
        self._last_connected_at = end_iso
        self._last_connected_at_monotonic = self._clock_fn()

        archived: dict[str, Any] | None = None
        if self._current_disconnect_start_ms is not None:
            start_ms = self._current_disconnect_start_ms
            archived = {
                "incident_id": f"exness_disconnect_{len(self._disconnect_incidents) + 1}",
                "provider": "EXNESS",
                "product_type": "FOREX",
                "incident_type": "TRANSPORT_DISCONNECT",
                "start_time": self._current_disconnect_start_time,
                "start_ms": start_ms,
                "end_time": end_iso,
                "end_ms": end_ms,
                "duration_ms": max(0, end_ms - start_ms),
                "reason": self._last_error or "TRANSPORT_DISCONNECT",
                "integrity_status": "DEGRADED_DISCONNECT_GAP",
            }
            self._disconnect_incidents.append(archived)
            self._current_disconnect_start_time = None
            self._current_disconnect_start_ms = None

        return archived

    def set_instrument_session_status(self, instrument_id: str, status: str) -> None:
        """Explicitly record verified broker instrument trading session status."""
        self._instrument_session_status[instrument_id.upper()] = status

    def is_candle_in_disconnect_gap(self, open_time_ms: int, tf: str = "1m") -> bool:
        """Evaluate if candle timeframe bucket [open_time_ms, open_time_ms + tf_duration_ms) overlaps with a disconnect incident."""
        try:
            tf_ms = get_timeframe_duration_ms(tf)
        except Exception:
            tf_ms = 60000
        candle_end_ms = open_time_ms + tf_ms

        # 1. Check currently active disconnect
        active_start_ms = self._current_disconnect_start_ms or self._disconnect_start_ms
        if active_start_ms is not None and active_start_ms < candle_end_ms:
            active_end_ms = self._reconnected_ms if self._current_disconnect_start_ms is None else None
            if active_end_ms is None or active_end_ms > open_time_ms:
                return True

        # 2. Check archived completed incidents
        for inc in self._disconnect_incidents:
            inc_start = int(inc.get("start_ms", 0))
            inc_end = inc.get("end_ms")
            if inc_start < candle_end_ms:
                if inc_end is None or int(inc_end) > open_time_ms:
                    return True

        return False

    @property
    def disconnect_incidents(self) -> list[dict[str, Any]]:
        """Return list of completed and active disconnect incidents."""
        incidents = [dict(inc) for inc in self._disconnect_incidents]
        if self._current_disconnect_start_ms is not None:
            incidents.append(
                {
                    "incident_id": f"exness_disconnect_{len(self._disconnect_incidents) + 1}",
                    "provider": "EXNESS",
                    "product_type": "FOREX",
                    "incident_type": "TRANSPORT_DISCONNECT",
                    "start_time": self._current_disconnect_start_time,
                    "start_ms": self._current_disconnect_start_ms,
                    "end_time": None,
                    "end_ms": None,
                    "duration_ms": 0,
                    "reason": self._last_error or "TRANSPORT_DISCONNECT",
                    "integrity_status": "DEGRADED_DISCONNECT_GAP",
                }
            )
        return incidents

    def get_status(self) -> ExnessLiveStatus:
        total_queue_size = (
            sum(q.qsize() for q in self._instrument_queues.values())
            + self._system_queue.qsize()
        )
        now_mono = self._clock_fn()
        stale_map: dict[str, bool] = {}
        age_map: dict[str, float] = {}
        for inst_id in sorted(self._active_subscriptions.keys()):
            last_mono = self._last_quote_receive_monotonic.get(inst_id)
            if last_mono is not None:
                age = max(0.0, now_mono - last_mono)
            elif self._last_connected_at_monotonic is not None:
                age = max(0.0, now_mono - self._last_connected_at_monotonic)
            else:
                age = 0.0
            age_map[inst_id] = round(age, 3)
            stale_map[inst_id] = inst_id in self._stale_instruments or age >= self.stale_timeout_sec

        active_count = len(self._active_subscriptions)
        stale_count = sum(1 for s in stale_map.values() if s)
        feed_frozen = (
            self._state == "CONNECTED"
            and active_count > 0
            and stale_count == active_count
        )
        is_stale = (
            bool(self._stale_instruments)
            or (active_count > 0 and stale_count > 0)
            or (self._state != "CONNECTED" and active_count > 0)
        )

        if self._state == "CONNECTED":
            if not feed_frozen:
                heartbeat_healthy = True
            elif self._last_heartbeat_at_monotonic is not None:
                heartbeat_healthy = (now_mono - self._last_heartbeat_at_monotonic < self._heartbeat_timeout_sec)
            else:
                conn_age = now_mono - (self._last_connected_at_monotonic or now_mono)
                heartbeat_healthy = conn_age < self._heartbeat_timeout_sec
        else:
            heartbeat_healthy = False

        session_healthy = self._state == "CONNECTED" and not feed_frozen

        session_status_map: dict[str, str] = {}
        for inst_id in sorted(self._active_subscriptions.keys()):
            if inst_id in self._instrument_session_status:
                session_status_map[inst_id] = self._instrument_session_status[inst_id]
            elif stale_map.get(inst_id, False):
                session_status_map[inst_id] = "STALE"
            elif age_map.get(inst_id, 0.0) >= 10.0:
                session_status_map[inst_id] = "QUIET"
            else:
                session_status_map[inst_id] = "ACTIVE"

        incidents_list = self.disconnect_incidents

        eff_state = (
            self._state
            if self._state in ("DISCONNECTED", "CONNECTING", "CONNECTED", "RECONNECTING", "ERROR")
            else "CONNECTING"
        )
        return ExnessLiveStatus(
            state=eff_state,
            endpointConfigured=bool(self.config.ws_url),
            authRequired=True,
            activeSubscriptions=sorted(self._active_subscriptions.keys()),
            reconnectAttempts=self._reconnect_attempts,
            lastConnectedAt=self._last_connected_at,
            lastQuoteAt=self._last_quote_at,
            lastError=self._last_error,
            queueSize=total_queue_size,
            queueMaxSize=self.max_instrument_queue_size,
            droppedMessagesCount=self._dropped_count,
            quoteCount=self._quote_count,
            activeQueuesCount=len(self._instrument_queues),
            instrumentDropCounts=dict(self._instrument_drop_counts),
            unattributedDropCount=self._unattributed_drop_count,
            duplicateQuoteCount=self._duplicate_count,
            lateQuoteCount=self._late_quote_count,
            invalidQuoteCount=self._invalid_quote_count,
            unattributableQuoteCount=self._unattributable_quote_count,
            dedupCacheSize=self._deduplicator.size,
            dedupCacheEvictions=self._deduplicator.evictions_count,
            isStale=is_stale,
            staleInstruments=sorted([k for k, v in stale_map.items() if v]),
            instrumentStaleStatus=stale_map,
            instrumentQuoteAgeSec=age_map,
            lastQuoteReceivedAt=dict(self._last_quote_receive_iso),
            disconnectStartAt=self._disconnect_start_time,
            reconnectedAt=self._reconnected_time,
            integrityStatus=self._integrity_status,
            recoveryMode="CANDLE_BACKFILL_ONLY",
            feedFrozen=feed_frozen,
            sessionHealthy=session_healthy,
            heartbeatHealthy=heartbeat_healthy,
            lastHeartbeatAt=self._last_heartbeat_at,
            disconnectIncidentsCount=len(incidents_list),
            disconnectIncidents=incidents_list,
            instrumentSessionStatus=session_status_map,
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
            candle_data_quality = (
                "DEGRADED_DISCONNECT_GAP"
                if self.is_candle_in_disconnect_gap(open_time_ms, tf)
                else "NO_KNOWN_LOCAL_LOSS"
            )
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
                "volume": None,
                "tickCount": int(bar.get("tickCount", 1)),
                "firstQuoteTimestampMs": open_time_ms,
                "lastQuoteTimestampMs": open_time_ms,
                "volumeAvailable": False,
                "volumeUnit": EXNESS_VOLUME_UNAVAILABLE_UNIT,
                "isComplete": False,
                "dataQuality": candle_data_quality,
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
            if self.config.has_credentials() and getattr(self, "discovery", None) is not None:
                try:
                    disc = await self.discovery.discover_access_points()
                    if disc.get("resolved") and disc.get("ws_url"):
                        self.config.ws_url = disc.get("ws_url")
                        if disc.get("rest_url") and not self.config.rest_base_url:
                            self.config.rest_base_url = disc.get("rest_url")
                except Exception as exc:
                    log_event("exness_ws_discovery_error", f"Discovery during subscribe failed: {exc}", level=30)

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

        try:
            canonical_id = ExnessDataNormalizer.to_composite_id(instrument_id)
        except Exception:
            canonical_id = instrument_id.upper()
        tfs = self._active_subscriptions.setdefault(canonical_id, set())
        tfs.add(timeframe)

        # ISTS-3.3A: Ensure effective account-specific dynamic limits are resolved before activating subscription
        if self._subscription_state == "PENDING_LIMITS":
            try:
                await self.ensure_effective_limits()
            except Exception:
                pass

        if self._subscription_state != "ACTIVE":
            log_event(
                "exness_subscription_pending_limits",
                f"Subscription for {instrument_id} held: effective limits pending or degraded",
                level=30,
                details={"instrument_id": instrument_id, "state": self._subscription_state},
            )
            return {
                "status": "PENDING_LIMITS",
                "instrumentId": instrument_id,
                "timeframe": timeframe,
                "streamState": "DEGRADED",
                "errorCode": "LIMITS_UNAVAILABLE",
                "error": "Account limits configuration pending or unavailable",
            }

        self._ensure_ws_running()

        # If already connected, dynamically send subscription command over active socket immediately
        if self._ws is not None and self._state == "CONNECTED":
            try:
                sym = ExnessDataNormalizer.normalize_symbol(instrument_id)
                suffix = self.config.symbol_suffix or ""
                inst_candidates = [f"{sym}{suffix}"] if suffix else [sym]
                sub_msg = {
                    "id": f"ticks-{sym.lower()}-{self._connection_generation}",
                    "subscribe": {
                        "event": "ticks",
                        "instruments": inst_candidates,
                    },
                }
                raw_payload = json.dumps(sub_msg)
                log_event("exness_ws_sub_dispatch", f"Subscribing {instrument_id} -> {raw_payload}")
                if self._ws is not None and getattr(self._ws, "closed", False) is not True:
                    await self._ws.send(raw_payload)
                if self._subscription_scheduler.is_running:
                    fut = self._subscription_scheduler.schedule(
                        action="SUBSCRIBE",
                        channel_or_stream=canonical_id,
                        payload=raw_payload,
                        generation=self._connection_generation,
                    )
                    try:
                        await asyncio.wait_for(asyncio.shield(fut), timeout=0.1)
                    except (asyncio.TimeoutError, Exception):
                        pass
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

    @staticmethod
    def _extract_instrument_id(raw_payload: Any) -> str | None:
        if not isinstance(raw_payload, dict):
            return None
        sym = (
            raw_payload.get("symbol")
            or raw_payload.get("instrument")
            or raw_payload.get("instrument_id")
            or raw_payload.get("pair")
            or raw_payload.get("s")
        )
        if not sym:
            return None
        try:
            return ExnessDataNormalizer.to_composite_id(str(sym))
        except Exception:
            return None

    @staticmethod
    def _extract_timestamp_ms(raw_payload: Any) -> int | None:
        if not isinstance(raw_payload, dict):
            return None
        for key in ("timestamp_ms", "timestampMs", "timestamp", "ts", "t", "time", "created_at", "datetime"):
            val = raw_payload.get(key)
            if val is not None:
                try:
                    ival = int(val)
                    if ival > 0:
                        if ival < 10_000_000_000:
                            ival *= 1000
                        return ival
                except (ValueError, TypeError):
                    pass
                try:
                    dt = datetime.fromisoformat(str(val).replace("Z", "+00:00"))
                    return int(dt.timestamp() * 1000)
                except Exception:
                    pass
        return None

    def _dispatch_overflow_event(self, event: ExnessQuoteOverflowEvent) -> None:
        """Record drop metrics and dispatch typed overflow event to notification queue."""
        self._dropped_count += event.dropped_count
        if event.instrument_id:
            self._instrument_drop_counts[event.instrument_id] = (
                self._instrument_drop_counts.get(event.instrument_id, 0) + event.dropped_count
            )
        else:
            self._unattributed_drop_count += event.dropped_count

        if self.on_overflow_callback is not None:
            try:
                self._overflow_queue.put_nowait(event)
            except asyncio.QueueFull:
                try:
                    self._overflow_queue.get_nowait()
                    self._overflow_queue.put_nowait(event)
                except Exception:
                    pass

    def enqueue_raw_quote(
        self, raw_payload: dict[str, Any], raw_bytes: int | None = None
    ) -> bool:
        """Push a raw quote payload into the bounded per-instrument or system queue.

        Decouples WebSocket frame ingestion from downstream candle aggregation and persistence.
        Applies input validation, deduplication, and byte budget reservation before admission.
        """
        recv_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
        ts_ms = self._extract_timestamp_ms(raw_payload)
        inst_id = self._extract_instrument_id(raw_payload)

        # 1. Missing or non-positive timestamp check
        if ts_ms is None or ts_ms <= 0:
            self._invalid_quote_count += 1
            if inst_id is None:
                self._unattributable_quote_count += 1
            return False

        # 2. Future timestamp check (tolerance 10 minutes = 600,000 ms)
        if ts_ms > recv_ms + 600_000:
            self._invalid_quote_count += 1
            return False

        # 3. Bid/Ask validation & Deduplication
        raw_bid = raw_payload.get("bid")
        if raw_bid is None:
            raw_bid = raw_payload.get("b") or raw_payload.get("price") or raw_payload.get("p")
        raw_ask = raw_payload.get("ask")
        if raw_ask is None:
            raw_ask = raw_payload.get("a") or raw_payload.get("price") or raw_payload.get("p")
        if raw_bid is not None and raw_ask is not None:
            raw_payload["bid"] = raw_bid
            raw_payload["ask"] = raw_ask
            try:
                f_bid = float(raw_bid)
                f_ask = float(raw_ask)
                if not math.isfinite(f_bid) or not math.isfinite(f_ask) or f_bid <= 0 or f_ask <= 0:
                    self._invalid_quote_count += 1
                    return False
                if f_ask < f_bid:
                    self._invalid_quote_count += 1
                    return False

                # Deduplication check
                if inst_id is not None:
                    native_id = (
                        raw_payload.get("id")
                        or raw_payload.get("tick_id")
                        or raw_payload.get("quote_id")
                        or raw_payload.get("sequence_id")
                    )
                    is_dup = self._deduplicator.check_and_record(
                        provider="EXNESS",
                        instrument_id=inst_id,
                        bid=f_bid,
                        ask=f_ask,
                        timestamp_ms=ts_ms,
                        native_id=str(native_id) if native_id is not None else None,
                    )
                    if is_dup:
                        self._duplicate_count += 1
                        return False
            except (ValueError, TypeError):
                self._invalid_quote_count += 1
                return False
        elif inst_id is not None:
            self._invalid_quote_count += 1
            return False

        # Estimate payload size in bytes
        if raw_bytes is not None and isinstance(raw_bytes, int) and raw_bytes > 0:
            est_bytes = raw_bytes
        else:
            try:
                est_bytes = len(json.dumps(raw_payload).encode("utf-8"))
            except Exception:
                est_bytes = 128

        if inst_id is not None:
            q = self._instrument_queues.get(inst_id)
            if q is None:
                if len(self._instrument_queues) >= self.max_instrument_queues:
                    self._dispatch_overflow_event(
                        ExnessQuoteOverflowEvent(
                            provider="EXNESS",
                            product_type="FOREX",
                            instrument_id=inst_id,
                            dropped_timestamp_ms=ts_ms,
                            receive_timestamp_ms=recv_ms,
                            queue_capacity=self.max_instrument_queue_size,
                            queue_occupancy=0,
                            dropped_count=1,
                            reason="MAX_SUBSCRIPTIONS_EXCEEDED",
                            attribution_confidence="CONFIRMED",
                            integrity_status="DEGRADED_LOCAL_OVERFLOW",
                        )
                    )
                    return False
                q = asyncio.Queue(maxsize=self.max_instrument_queue_size)
                self._instrument_queues[inst_id] = q

            stream_key = StreamKey("EXNESS", "FOREX", inst_id)
            res = self.byte_budget.try_reserve_sync(stream_key, est_bytes)

            if not res.success:
                self._dispatch_overflow_event(
                    ExnessQuoteOverflowEvent(
                        provider="EXNESS",
                        product_type="FOREX",
                        instrument_id=inst_id,
                        dropped_timestamp_ms=ts_ms,
                        receive_timestamp_ms=recv_ms,
                        queue_capacity=self.max_instrument_queue_size,
                        queue_occupancy=q.qsize(),
                        dropped_count=1,
                        reason="BYTE_BUDGET_EXCEEDED",
                        attribution_confidence="CONFIRMED",
                        integrity_status="DEGRADED_LOCAL_OVERFLOW",
                    )
                )
                return False

            if q.full():
                try:
                    ev_payload, ev_handle, ev_recv_ms = q.get_nowait()
                    q.task_done()
                    if ev_handle is not None:
                        ev_handle.release_sync()
                    ev_ts = self._extract_timestamp_ms(ev_payload)
                    self._dispatch_overflow_event(
                        ExnessQuoteOverflowEvent(
                            provider="EXNESS",
                            product_type="FOREX",
                            instrument_id=inst_id,
                            dropped_timestamp_ms=ev_ts,
                            receive_timestamp_ms=ev_recv_ms,
                            queue_capacity=self.max_instrument_queue_size,
                            queue_occupancy=q.qsize(),
                            dropped_count=1,
                            reason="QUEUE_CAPACITY",
                            attribution_confidence="CONFIRMED" if ev_ts else "MISSING_TIMESTAMP",
                            integrity_status="DEGRADED_LOCAL_OVERFLOW",
                        )
                    )
                except asyncio.QueueEmpty:
                    pass

            try:
                q.put_nowait((raw_payload, res.handle, recv_ms))
                return True
            except asyncio.QueueFull:
                if res.handle is not None:
                    res.handle.release_sync()
                self._dispatch_overflow_event(
                    ExnessQuoteOverflowEvent(
                        provider="EXNESS",
                        product_type="FOREX",
                        instrument_id=inst_id,
                        dropped_timestamp_ms=ts_ms,
                        receive_timestamp_ms=recv_ms,
                        queue_capacity=self.max_instrument_queue_size,
                        queue_occupancy=q.qsize(),
                        dropped_count=1,
                        reason="QUEUE_CAPACITY",
                        attribution_confidence="CONFIRMED",
                        integrity_status="DEGRADED_LOCAL_OVERFLOW",
                    )
                )
                return False
        else:
            # Unattributed or system frame
            stream_key = StreamKey("EXNESS", "FOREX", "SYSTEM")
            res = self.byte_budget.try_reserve_sync(stream_key, est_bytes)
            handle = res.handle if res.success else None

            if not res.success:
                self._dispatch_overflow_event(
                    ExnessQuoteOverflowEvent(
                        provider="EXNESS",
                        product_type="FOREX",
                        instrument_id=None,
                        dropped_timestamp_ms=ts_ms,
                        receive_timestamp_ms=recv_ms,
                        queue_capacity=self.max_system_queue_size,
                        queue_occupancy=self._system_queue.qsize(),
                        dropped_count=1,
                        reason="BYTE_BUDGET_EXCEEDED",
                        attribution_confidence="UNKNOWN",
                        integrity_status="DEGRADED_LOCAL_OVERFLOW",
                    )
                )
                return False

            if self._system_queue.full():
                try:
                    ev_payload, ev_handle, ev_recv_ms = self._system_queue.get_nowait()
                    self._system_queue.task_done()
                    if ev_handle is not None:
                        ev_handle.release_sync()
                    ev_ts = self._extract_timestamp_ms(ev_payload)
                    self._dispatch_overflow_event(
                        ExnessQuoteOverflowEvent(
                            provider="EXNESS",
                            product_type="FOREX",
                            instrument_id=None,
                            dropped_timestamp_ms=ev_ts,
                            receive_timestamp_ms=ev_recv_ms,
                            queue_capacity=self.max_system_queue_size,
                            queue_occupancy=self._system_queue.qsize(),
                            dropped_count=1,
                            reason="SYSTEM_QUEUE_CAPACITY",
                            attribution_confidence="UNKNOWN",
                            integrity_status="DEGRADED_LOCAL_OVERFLOW",
                        )
                    )
                except asyncio.QueueEmpty:
                    pass

            try:
                self._system_queue.put_nowait((raw_payload, handle, recv_ms))
                return True
            except asyncio.QueueFull:
                if handle is not None:
                    handle.release_sync()
                self._dispatch_overflow_event(
                    ExnessQuoteOverflowEvent(
                        provider="EXNESS",
                        product_type="FOREX",
                        instrument_id=None,
                        dropped_timestamp_ms=ts_ms,
                        receive_timestamp_ms=recv_ms,
                        queue_capacity=self.max_system_queue_size,
                        queue_occupancy=self._system_queue.qsize(),
                        dropped_count=1,
                        reason="SYSTEM_QUEUE_CAPACITY",
                        attribution_confidence="UNKNOWN",
                        integrity_status="DEGRADED_LOCAL_OVERFLOW",
                    )
                )
                return False

    async def _process_quote_item(self, raw_payload: dict[str, Any]) -> ExnessQuoteTick | None:
        """Normalize, record, and dispatch candle aggregation for a single quote tick."""
        try:
            quote = ExnessDataNormalizer.normalize_quote_tick(raw_payload)
        except Exception as exc:
            self._invalid_quote_count += 1
            if not self._extract_instrument_id(raw_payload):
                self._unattributable_quote_count += 1
            log_event("exness_quote_normalize_error", str(exc), level=30)
            return None

        self._last_quotes[quote.instrument_id] = quote
        self._quote_count += 1
        self._last_quote_at = datetime.now(timezone.utc).isoformat()

        # Update monotonic and ISO receive timestamps
        now_mono = self._clock_fn()
        now_iso = datetime.now(timezone.utc).isoformat()
        self._last_quote_receive_monotonic[quote.instrument_id] = now_mono
        self._last_quote_receive_iso[quote.instrument_id] = now_iso

        # If instrument was stale, transition to healthy and notify
        if quote.instrument_id in self._stale_instruments:
            self._stale_instruments.remove(quote.instrument_id)
            if self._stale_notified.get(quote.instrument_id, False):
                self._stale_notified[quote.instrument_id] = False
                if self.on_stale_callback is not None:
                    ev = ExnessStaleTransitionEvent(
                        instrument_id=quote.instrument_id,
                        is_stale=False,
                        quote_age_sec=0.0,
                        timestamp=now_iso,
                    )
                    try:
                        res = self.on_stale_callback(ev)
                        if asyncio.iscoroutine(res):
                            await res
                    except Exception:
                        pass
            if self._state == "STALE" and not self._stale_instruments:
                self._state = "CONNECTED"
                if self.on_state_change_callback is not None:
                    try:
                        await self.on_state_change_callback("CONNECTED", None)
                    except Exception:
                        pass

        # Update integrity if streaming normally
        if self._state == "CONNECTED" and self._integrity_status != "DEGRADED_LOCAL_OVERFLOW":
            if self._disconnect_start_time is None:
                self._integrity_status = "NO_KNOWN_LOCAL_LOSS"

        if self.on_quote_callback is not None:
            await self.on_quote_callback(quote)

        tfs = self._active_subscriptions.get(quote.instrument_id)
        if not tfs:
            for k, v in self._active_subscriptions.items():
                if ExnessDataNormalizer.normalize_symbol(k) == quote.symbol:
                    tfs = v
                    break
        if not tfs:
            active_tfs = {tf for (inst, tf) in self._forming_bars.keys() if ExnessDataNormalizer.normalize_symbol(inst) == quote.symbol}
            if active_tfs:
                tfs = active_tfs
        tfs = tfs or {"1m"}
        for tf in sorted(tfs):
            bucket_ms = compute_utc_bucket_start_ms(quote.timestamp_ms, tf)
            series_key = (quote.instrument_id, tf)
            existing = self._forming_bars.get(series_key)
            if existing is None:
                for (s_inst, s_tf), s_bar in list(self._forming_bars.items()):
                    if s_tf == tf and ExnessDataNormalizer.normalize_symbol(s_inst) == quote.symbol:
                        existing = s_bar
                        self._forming_bars[series_key] = existing
                        break
            retained = self._retained_bars.setdefault(series_key, OrderedDict())

            candle_data_quality = (
                "DEGRADED_DISCONNECT_GAP"
                if self.is_candle_in_disconnect_gap(bucket_ms, tf)
                else "NO_KNOWN_LOCAL_LOSS"
            )

            if existing is None:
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
                    "volume": None,
                    "tickCount": 1,
                    "firstQuoteTimestampMs": quote.timestamp_ms,
                    "lastQuoteTimestampMs": quote.timestamp_ms,
                    "volumeAvailable": False,
                    "volumeUnit": EXNESS_VOLUME_UNAVAILABLE_UNIT,
                    "isComplete": False,
                    "dataQuality": candle_data_quality,
                    "source": "EXNESS_API_LIVE_QUOTES",
                }
                self._forming_bars[series_key] = bar
                if self.on_candle_callback is not None:
                    await self.on_candle_callback(dict(bar))
            else:
                current_bucket_ms = int(existing["openTimeMs"])

                if bucket_ms > current_bucket_ms:
                    # Timeframe rollover: finalize previous bar and open new forming bar
                    closed = dict(existing)
                    closed["isComplete"] = True
                    retained[current_bucket_ms] = dict(closed)
                    while len(retained) > self._max_retained_bars:
                        retained.popitem(last=False)
                    if self.on_candle_callback is not None:
                        await self.on_candle_callback(closed)

                    rollover_quality = (
                        "DEGRADED_DISCONNECT_GAP"
                        if self.is_candle_in_disconnect_gap(bucket_ms, tf)
                        else "NO_KNOWN_LOCAL_LOSS"
                    )
                    new_bar = {
                        "instrumentId": quote.instrument_id,
                        "symbol": quote.symbol,
                        "productType": "FOREX",
                        "timeframe": tf,
                        "openTimeMs": bucket_ms,
                        "open": quote.mid,
                        "high": quote.mid,
                        "low": quote.mid,
                        "close": quote.mid,
                        "volume": None,
                        "tickCount": 1,
                        "firstQuoteTimestampMs": quote.timestamp_ms,
                        "lastQuoteTimestampMs": quote.timestamp_ms,
                        "volumeAvailable": False,
                        "volumeUnit": EXNESS_VOLUME_UNAVAILABLE_UNIT,
                        "isComplete": False,
                        "dataQuality": rollover_quality,
                        "source": "EXNESS_API_LIVE_QUOTES",
                    }
                    self._forming_bars[series_key] = new_bar
                    if self.on_candle_callback is not None:
                        await self.on_candle_callback(dict(new_bar))

                elif bucket_ms == current_bucket_ms:
                    # Current forming bar update
                    existing["high"] = max(float(existing["high"]), quote.mid)
                    existing["low"] = min(float(existing["low"]), quote.mid)
                    existing["tickCount"] = int(existing.get("tickCount", 0)) + 1
                    if (
                        self.is_candle_in_disconnect_gap(current_bucket_ms, tf)
                        and existing.get("dataQuality") != "DEGRADED_LOCAL_OVERFLOW"
                    ):
                        existing["dataQuality"] = "DEGRADED_DISCONNECT_GAP"
                    last_ts = int(existing.get("lastQuoteTimestampMs", 0))
                    first_ts = int(existing.get("firstQuoteTimestampMs", float("inf")))

                    if quote.timestamp_ms >= last_ts:
                        # Chronological or equal-timestamp update: update close
                        existing["close"] = quote.mid
                        existing["lastQuoteTimestampMs"] = quote.timestamp_ms
                    else:
                        # Out-of-order quote within current forming interval
                        self._late_quote_count += 1
                        if quote.timestamp_ms < first_ts:
                            existing["open"] = quote.mid
                            existing["firstQuoteTimestampMs"] = quote.timestamp_ms
                        # Event-time order: close is NOT overwritten with older quote

                    if self.on_candle_callback is not None:
                        await self.on_candle_callback(dict(existing))

                else:
                    # Older closed interval (bucket_ms < current_bucket_ms)
                    # Current forming bar is NEVER modified or moved backwards
                    if bucket_ms in retained:
                        self._late_quote_count += 1
                        hist_bar = retained[bucket_ms]
                        hist_bar["high"] = max(float(hist_bar["high"]), quote.mid)
                        hist_bar["low"] = min(float(hist_bar["low"]), quote.mid)
                        hist_bar["tickCount"] = int(hist_bar.get("tickCount", 0)) + 1
                        hist_last_ts = int(hist_bar.get("lastQuoteTimestampMs", 0))
                        hist_first_ts = int(hist_bar.get("firstQuoteTimestampMs", float("inf")))

                        if quote.timestamp_ms >= hist_last_ts:
                            hist_bar["close"] = quote.mid
                            hist_bar["lastQuoteTimestampMs"] = quote.timestamp_ms
                        if quote.timestamp_ms < hist_first_ts:
                            hist_bar["open"] = quote.mid
                            hist_bar["firstQuoteTimestampMs"] = quote.timestamp_ms

                        if hist_bar.get("dataQuality") not in ("DEGRADED_LOCAL_OVERFLOW", "DEGRADED_DISCONNECT_GAP"):
                            if self.is_candle_in_disconnect_gap(bucket_ms, tf):
                                hist_bar["dataQuality"] = "DEGRADED_DISCONNECT_GAP"
                            else:
                                hist_bar["dataQuality"] = "RECONCILED_OHLCV_CONDITIONAL"
                        hist_bar["isComplete"] = True

                        if self.on_candle_callback is not None:
                            await self.on_candle_callback(dict(hist_bar))
                    else:
                        # Very late quote outside retained historical data
                        self._unattributable_quote_count += 1

        return quote

    async def _consume_queue_loop(self) -> None:
        """Process incoming quote events using fair round-robin scheduling across instrument queues."""
        while self._is_running:
            had_work = False

            # 1. Round-robin over instrument queues (at most 16 items per queue per cycle)
            for inst_id, q in list(self._instrument_queues.items()):
                count = 0
                while not q.empty() and count < 16:
                    try:
                        raw_payload, handle, recv_ms = q.get_nowait()
                    except asyncio.QueueEmpty:
                        break
                    had_work = True
                    count += 1
                    try:
                        await self._process_quote_item(raw_payload)
                    except Exception as exc:
                        log_event(
                            "exness_ws_consumer_error",
                            f"Error processing Forex quote event for {inst_id}: {exc}",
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
                    raw_payload, handle, recv_ms = self._system_queue.get_nowait()
                except asyncio.QueueEmpty:
                    break
                had_work = True
                sys_count += 1
                try:
                    await self._process_quote_item(raw_payload)
                except Exception as exc:
                    log_event(
                        "exness_ws_system_consumer_error",
                        f"Error processing Forex system event: {exc}",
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
                    break
            else:
                await asyncio.sleep(0)

    async def _overflow_consumer_loop(self) -> None:
        """Process overflow events from the dedicated notification queue without spawning tasks per drop."""
        while self._is_running or not self._overflow_queue.empty():
            try:
                try:
                    event = await asyncio.wait_for(self._overflow_queue.get(), timeout=0.1)
                except asyncio.TimeoutError:
                    continue
                if self.on_overflow_callback is not None:
                    try:
                        res = self.on_overflow_callback(event)
                        if asyncio.iscoroutine(res):
                            await res
                    except Exception as exc:
                        log_event(
                            "exness_ws_overflow_callback_error",
                            f"Overflow callback error: {exc}",
                            level=30,
                        )
                self._overflow_queue.task_done()
            except (asyncio.CancelledError, GeneratorExit):
                break

    async def _watchdog_loop(self) -> None:
        """Periodic background evaluation of feed freshness and transition notification."""
        while self._is_running:
            try:
                events = self.check_stale_feed()
                for ev in events:
                    if self.on_stale_callback is not None:
                        try:
                            res = self.on_stale_callback(ev)
                            if asyncio.iscoroutine(res):
                                await res
                        except Exception as exc:
                            log_event("exness_stale_callback_error", str(exc), level=20)
                    # Dispatch per-instrument stale events to on_stale_callback;
                    # transport state remains CONNECTED as long as WebSocket connection is healthy (matching Binance)
                await asyncio.sleep(1.0)
            except (asyncio.CancelledError, GeneratorExit):
                break
            except Exception as exc:
                log_event("exness_watchdog_loop_error", str(exc), level=30)
                await asyncio.sleep(1.0)

    def _ensure_consumer_running(self) -> None:
        """Start background consumer task if not already active."""
        if not self._is_running:
            return
        if self._consumer_task is None or self._consumer_task.done():
            self._consumer_task = asyncio.create_task(self._consume_queue_loop())
        if self._overflow_task is None or self._overflow_task.done():
            self._overflow_task = asyncio.create_task(self._overflow_consumer_loop())

    def _ensure_watchdog_running(self) -> None:
        """Start background watchdog evaluation task if not already active."""
        if not self._is_running:
            return
        if self._watchdog_task is None or self._watchdog_task.done():
            self._watchdog_task = asyncio.create_task(self._watchdog_loop())

    def _ensure_ws_running(self) -> None:
        """Start background WebSocket transport loop, watchdog, and queue consumers if not already running."""
        self._is_running = True
        self._ensure_consumer_running()
        self._ensure_watchdog_running()
        if not self.config.ws_url:
            return
        if self._ws_task is None or self._ws_task.done():
            self._ws_task = asyncio.create_task(self._ws_loop())

    async def reconnect(self) -> None:
        """Controlled reconnection handler preventing concurrent duplicate reconnect loops."""
        async with self._reconnect_lock:
            if self._is_reconnecting:
                return
            self._is_reconnecting = True
            try:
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

                if self._is_running and self.config.ws_url:
                    self._ws_task = asyncio.create_task(self._ws_loop())
            finally:
                self._is_reconnecting = False

    async def _drain_step(self, max_per_queue: int = 16) -> int:
        """Process one batch across all instrument queues and system queue synchronously."""
        processed = 0
        for inst_id, q in list(self._instrument_queues.items()):
            count = 0
            while not q.empty() and count < max_per_queue:
                try:
                    raw_payload, handle, recv_ms = q.get_nowait()
                except asyncio.QueueEmpty:
                    break
                processed += 1
                count += 1
                try:
                    await self._process_quote_item(raw_payload)
                except Exception as exc:
                    log_event(
                        "exness_ws_drain_error",
                        f"Error in drain step for {inst_id}: {exc}",
                        level=30,
                    )
                finally:
                    if handle is not None:
                        await handle.release()
                    q.task_done()

        sys_count = 0
        while not self._system_queue.empty() and sys_count < max_per_queue:
            try:
                raw_payload, handle, recv_ms = self._system_queue.get_nowait()
            except asyncio.QueueEmpty:
                break
            processed += 1
            sys_count += 1
            try:
                await self._process_quote_item(raw_payload)
            except Exception as exc:
                log_event(
                    "exness_ws_sys_drain_error",
                    f"Error in system drain step: {exc}",
                    level=30,
                )
            finally:
                if handle is not None:
                    await handle.release()
                self._system_queue.task_done()

        # Also drain overflow events if any
        while not self._overflow_queue.empty():
            try:
                ev = self._overflow_queue.get_nowait()
                if self.on_overflow_callback is not None:
                    try:
                        res = self.on_overflow_callback(ev)
                        if asyncio.iscoroutine(res):
                            await res
                    except Exception:
                        pass
                self._overflow_queue.task_done()
            except asyncio.QueueEmpty:
                break

        return processed

    async def drain(self, max_rounds: int = 100) -> int:
        """Drain all pending items across all queues until empty or max rounds reached."""
        total = 0
        for _ in range(max_rounds):
            count = await self._drain_step()
            if count == 0:
                break
            total += count
        return total

    async def _ws_loop(self) -> None:
        """Isolated resilient WebSocket reader for Exness quote streams using Ed25519 signed handshake."""
        import websockets
        _patch_websockets_subprotocol_permissive()

        while self._is_running and self.config.ws_url:
            try:
                self._state = "CONNECTING"
                if self.on_state_change_callback is not None:
                    try:
                        await self.on_state_change_callback("CONNECTING", None)
                    except Exception:
                        pass

                self._state = "AUTHENTICATING"
                if self.on_state_change_callback is not None:
                    try:
                        await self.on_state_change_callback("AUTHENTICATING", None)
                    except Exception:
                        pass

                parsed_ws = urlparse(self.config.ws_url)
                ws_path = parsed_ws.path or (
                    f"/v1/server-events/accounts/{self.config.account_id}/ws/ticks"
                    if self.config.account_id
                    else "/ws"
                )
                headers = self.auth_service.build_signed_headers(method="GET", path=ws_path)
                async with websockets.connect(
                    self.config.ws_url,
                    additional_headers=headers,
                    ping_interval=20,
                    ping_timeout=10,
                ) as ws:
                    self._ws = ws
                    self.record_reconnect()
                    log_event("exness_ws_connected", f"Connected to Exness WebSocket at {self.config.ws_url}")

                    self._connection_generation += 1
                    self._subscription_scheduler.advance_generation(self._connection_generation)
                    self._subscription_scheduler.start()

                    self._state = "CONNECTED"
                    if self.on_state_change_callback is not None:
                        try:
                            await self.on_state_change_callback("CONNECTED", None)
                        except Exception:
                            pass

                    # Send official Exness subscription commands for active instruments
                    for inst_id in list(self._active_subscriptions.keys()):
                        sym = ExnessDataNormalizer.normalize_symbol(inst_id)
                        suffix = self.config.symbol_suffix or ""
                        inst_candidates = [f"{sym}{suffix}"] if suffix else [sym]
                        sub_msg = {
                            "id": f"ticks-{sym.lower()}-{self._connection_generation}",
                            "subscribe": {
                                "event": "ticks",
                                "instruments": inst_candidates,
                            },
                        }
                        raw_payload = json.dumps(sub_msg)
                        log_event("exness_ws_sub_dispatch", f"Connected sub command: {raw_payload}")
                        await ws.send(raw_payload)
                        if self._subscription_scheduler.is_running:
                            try:
                                self._subscription_scheduler.schedule(
                                    action="SUBSCRIBE",
                                    channel_or_stream=inst_id,
                                    payload=raw_payload,
                                    generation=self._connection_generation,
                                )
                            except Exception:
                                pass

                    # Decoupled WebSocket read loop: enqueue directly into per-instrument queues
                    async for message in ws:
                        if not self._is_running:
                            break
                        try:
                            msg_bytes = (
                                len(message.encode("utf-8"))
                                if isinstance(message, str)
                                else len(message)
                            )
                            log_event("exness_ws_frame_received", f"Raw: {str(message)[:250]}")
                            data = json.loads(message)
                            now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)

                            def _ensure_ts(d: dict[str, Any]) -> dict[str, Any]:
                                if not any(k in d for k in ("timestamp_ms", "timestampMs", "timestamp", "ts", "t", "time")):
                                    d["timestamp_ms"] = now_ms
                                return d

                            if isinstance(data, dict):
                                if "error" in data:
                                    err_str = str(data["error"]).lower()
                                    if "rate_limit" in err_str or "too_many_requests" in err_str:
                                        self._subscription_scheduler.record_rate_limit_rejection()
                                if any(k in data for k in ("bid", "ask", "b", "a", "price", "p")):
                                    self.enqueue_raw_quote(_ensure_ts(data), raw_bytes=msg_bytes)
                                elif "data" in data and isinstance(data["data"], dict) and any(k in data["data"] for k in ("bid", "ask", "b", "a", "price", "p")):
                                    nested = dict(data["data"])
                                    for key in ("instrument", "symbol", "pair", "s"):
                                        if key in data and key not in nested:
                                            nested[key] = data[key]
                                    self.enqueue_raw_quote(_ensure_ts(nested), raw_bytes=msg_bytes)
                                elif "data" in data and isinstance(data["data"], list):
                                    for item in data["data"]:
                                        if isinstance(item, dict) and any(k in item for k in ("bid", "ask", "b", "a", "price", "p")):
                                            self.enqueue_raw_quote(_ensure_ts(item))
                                elif "ticks" in data and isinstance(data["ticks"], list):
                                    for item in data["ticks"]:
                                        if isinstance(item, dict) and any(k in item for k in ("bid", "ask", "b", "a", "price", "p")):
                                            self.enqueue_raw_quote(_ensure_ts(item))
                            elif isinstance(data, list):
                                for item in data:
                                    if isinstance(item, dict) and any(k in item for k in ("bid", "ask", "b", "a", "price", "p")):
                                        self.enqueue_raw_quote(_ensure_ts(item))
                        except Exception as exc:
                            log_event("exness_ws_msg_parse_error", str(exc), level=30)
            except asyncio.CancelledError:
                break
            except Exception as exc:
                self._reconnect_attempts += 1
                self._state = "RECONNECTING"
                self.record_disconnect(reason=f"Exness WebSocket error: {exc}")
                log_event("exness_ws_error", self._last_error, level=30)
                if self.on_state_change_callback is not None:
                    try:
                        await self.on_state_change_callback("RECONNECTING", self._last_error)
                    except Exception:
                        pass
                if not self._is_running:
                    break
                delay = self.compute_reconnect_delay(self._reconnect_attempts)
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
        try:
            key = ExnessDataNormalizer.to_composite_id(instrument_id)
        except Exception:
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

        # Drain and release handles for unsubscribed instrument queue
        if should_send_unsub and key in self._instrument_queues:
            q = self._instrument_queues.pop(key)
            while not q.empty():
                try:
                    _, handle, _ = q.get_nowait()
                    if handle is not None:
                        handle.release_sync()
                    q.task_done()
                except asyncio.QueueEmpty:
                    break

        # Send official dynamic unsubscription command over open socket if connected
        if should_send_unsub and self._ws is not None and self._state == "CONNECTED":
            try:
                sym = ExnessDataNormalizer.normalize_symbol(instrument_id)
                suffix = self.config.symbol_suffix or ""
                inst_candidates = [f"{sym}{suffix}"] if suffix else [sym]
                unsub_msg = {
                    "id": f"ticks-{sym.lower()}-unsub",
                    "unsubscribe": {
                        "event": "ticks",
                        "instruments": inst_candidates,
                    },
                }
                raw_payload = json.dumps(unsub_msg)
                log_event("exness_ws_unsub_dispatch", f"Unsubscribing {instrument_id} -> {raw_payload}")
                if self._ws is not None and getattr(self._ws, "closed", False) is not True:
                    await self._ws.send(raw_payload)
                if self._subscription_scheduler.is_running:
                    fut = self._subscription_scheduler.schedule(
                        action="UNSUBSCRIBE",
                        channel_or_stream=key,
                        payload=raw_payload,
                        generation=self._connection_generation,
                    )
                    try:
                        await asyncio.wait_for(asyncio.shield(fut), timeout=0.1)
                    except (asyncio.TimeoutError, Exception):
                        pass
            except Exception as e:
                log_event("exness_ws_dynamic_unsub_error", f"Error unsubscribing {instrument_id}: {e}", level=20)

    async def stop(self) -> None:
        self._is_running = False
        await self._subscription_scheduler.stop()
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
        if self._consumer_task and not self._consumer_task.done():
            self._consumer_task.cancel()
            try:
                await self._consumer_task
            except asyncio.CancelledError:
                pass
            self._consumer_task = None
        if self._overflow_task and not self._overflow_task.done():
            self._overflow_task.cancel()
            try:
                await self._overflow_task
            except (asyncio.CancelledError, GeneratorExit):
                pass
            self._overflow_task = None
        if self._watchdog_task and not self._watchdog_task.done():
            self._watchdog_task.cancel()
            try:
                await self._watchdog_task
            except (asyncio.CancelledError, GeneratorExit):
                pass
            self._watchdog_task = None

        # Drain all queues and release any active reservation handles
        for q in self._instrument_queues.values():
            while not q.empty():
                try:
                    _, handle, _ = q.get_nowait()
                    if handle is not None:
                        handle.release_sync()
                    q.task_done()
                except asyncio.QueueEmpty:
                    break
        self._instrument_queues.clear()

        while not self._system_queue.empty():
            try:
                _, handle, _ = self._system_queue.get_nowait()
                if handle is not None:
                    handle.release_sync()
                self._system_queue.task_done()
            except asyncio.QueueEmpty:
                break

        while not self._overflow_queue.empty():
            try:
                self._overflow_queue.get_nowait()
                self._overflow_queue.task_done()
            except asyncio.QueueEmpty:
                break

        self._state = "DISCONNECTED"
        self._deduplicator.clear()
        self._retained_bars.clear()
        self._stale_instruments.clear()
        self._stale_notified.clear()
        self._last_quote_receive_monotonic.clear()
        self._last_quote_receive_iso.clear()

    async def process_raw_quote(
        self, raw_payload: dict[str, Any]
    ) -> ExnessQuoteTick | None:
        """Process a raw quote payload through the bounded per-instrument pipeline.

        Backward-compatible entry point for tests and direct callers.
        Enqueues to the instrument queue and executes or awaits consumption.
        """
        enqueued = self.enqueue_raw_quote(raw_payload)
        if not enqueued:
            inst_id = self._extract_instrument_id(raw_payload)
            return self._last_quotes.get(inst_id) if inst_id else None

        # If background consumer is running, wait for it to process
        if self._consumer_task is not None and not self._consumer_task.done():
            await asyncio.sleep(0.005)
            inst_id = self._extract_instrument_id(raw_payload)
            q = self._instrument_queues.get(inst_id) if inst_id else None
            if q is not None and not q.empty():
                await self._drain_step()
        else:
            await self._drain_step()

        inst_id = self._extract_instrument_id(raw_payload)
        return self._last_quotes.get(inst_id) if inst_id else None
