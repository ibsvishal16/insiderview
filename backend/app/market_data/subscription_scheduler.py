"""Cross-Provider WebSocket Subscription Replay Pacing & Rate-Limit Flood Protection (ISTS-3.3).

Provides bounded, asynchronous subscription pacing, connection-generation isolation,
duplicate-subscription prevention, and rate-limit rejection cooldown handling across
CoinDCX Spot, CoinDCX Futures, Binance Spot, Binance USD-M Futures, and Exness Forex.
"""

from __future__ import annotations

import asyncio
import collections
from dataclasses import dataclass, field
from datetime import datetime, timezone
import random
import time
from typing import Any, Awaitable, Callable, Literal

from app.diagnostics import log_event


@dataclass
class SubscriptionRequest:
    """Individual subscription or unsubscription request managed by the scheduler."""

    request_id: str
    action: Literal["SUBSCRIBE", "UNSUBSCRIBE"]
    channel_or_stream: str
    payload: Any
    generation: int
    created_at_mono: float
    sequence_id: int = 0
    priority: int = 0  # Higher value = dispatched first (e.g. UNSUBSCRIBE prioritized over SUBSCRIBE)
    future: asyncio.Future[bool] | None = None
    cancelled: bool = False

    def __lt__(self, other: SubscriptionRequest) -> bool:
        # For PriorityQueue: higher priority first, then strict FIFO by sequence_id
        if self.priority != other.priority:
            return self.priority > other.priority
        return self.sequence_id < other.sequence_id


@dataclass
class TokenBucket:
    """Asynchronous thread/task-safe Token Bucket rate limiter.

    Guarantees:
    - Capacity: Maximum burst tokens.
    - Refill Rate: Tokens added per second.
    - consume(tokens=1): Checks if tokens are available. If not, calculates exact sleep duration.
    - Local capacity calculation: Since provider endpoints provide rate/capacity configuration rather than real-time remaining quota.
    """

    rate: float
    capacity: float

    def __init__(
        self,
        rate: float,
        capacity: float,
        *,
        clock_fn: Callable[[], float] | None = None,
    ) -> None:
        if rate <= 0 or capacity <= 0:
            raise ValueError(f"TokenBucket rate and capacity must be positive (got rate={rate}, capacity={capacity})")
        self.rate = float(rate)
        self.capacity = float(capacity)
        self._tokens = float(capacity)
        self._clock_fn = clock_fn or time.monotonic
        self._last_refill = self._clock_fn()
        self._lock = asyncio.Lock()

    def _refill(self, now: float) -> None:
        elapsed = max(0.0, now - self._last_refill)
        self._tokens = min(self.capacity, self._tokens + elapsed * self.rate)
        self._last_refill = now

    def consume(self, tokens: float = 1.0) -> bool:
        """Attempt to consume tokens immediately. Returns True if consumed, False if insufficient."""
        now = self._clock_fn()
        self._refill(now)
        if self._tokens >= tokens:
            self._tokens -= tokens
            return True
        return False

    def wait_time(self, tokens: float = 1.0) -> float:
        """Calculate wait time in seconds until requested tokens are available."""
        now = self._clock_fn()
        self._refill(now)
        if self._tokens >= tokens:
            return 0.0
        deficit = tokens - self._tokens
        return deficit / self.rate

    async def wait_and_consume(
        self,
        tokens: float = 1.0,
        *,
        sleep_fn: Callable[[float], Awaitable[None]] | None = None,
    ) -> None:
        """Asynchronously wait until tokens are available, then consume them."""
        sleep_async = sleep_fn or asyncio.sleep
        while True:
            async with self._lock:
                now = self._clock_fn()
                self._refill(now)
                if self._tokens >= tokens:
                    self._tokens -= tokens
                    return
                deficit = tokens - self._tokens
                wait_sec = max(0.001, deficit / self.rate)
            await sleep_async(wait_sec)

    def update_config(self, rate: float, capacity: float) -> None:
        """Safely update rate and capacity in place while preserving current token ratio."""
        if rate <= 0 or capacity <= 0:
            raise ValueError(f"TokenBucket rate and capacity must be positive (got rate={rate}, capacity={capacity})")
        now = self._clock_fn()
        self._refill(now)
        ratio = self._tokens / self.capacity if self.capacity > 0 else 1.0
        self.rate = float(rate)
        self.capacity = float(capacity)
        self._tokens = min(self.capacity, ratio * self.capacity)
        self._last_refill = now

    @property
    def current_tokens(self) -> float:
        now = self._clock_fn()
        self._refill(now)
        return self._tokens


@dataclass
class SubscriptionSchedulerMetrics:
    """Telemetry snapshot of subscription pacing and queue state."""

    provider: str
    product_type: str
    queue_depth: int
    queue_capacity: int
    send_count: int
    send_rate: float
    replay_duration_sec: float
    replay_completed: int
    replay_pending: int
    replay_failed: int
    duplicate_prevented_count: int
    rate_limit_rejection_count: int
    cooldown_duration_sec: float
    current_generation: int
    is_cooldown: bool
    is_running: bool
    control_frame_count: int = 0
    reserved_control_headroom: int = 0


@dataclass(frozen=True)
class SubscriptionSchedulerConfig:
    """Configuration contract for provider-specific subscription pacing."""

    provider: str
    product_type: str
    max_messages_per_second: float = 5.0
    min_spacing_sec: float = 0.20
    max_burst: int = 1
    max_queue_depth: int = 1000
    base_rejection_cooldown_sec: float = 2.0
    max_rejection_cooldown_sec: float = 60.0
    max_retries: int = 3
    reserved_control_headroom: int = 0
    token_bucket: TokenBucket | None = None


class SubscriptionScheduler:
    """Bounded, generation-safe asynchronous subscription scheduler and rate-limit pacer."""

    def __init__(
        self,
        config: SubscriptionSchedulerConfig,
        send_callback: Callable[[Any], Awaitable[None]],
        *,
        clock_fn: Callable[[], float] | None = None,
        sleep_fn: Callable[[float], Awaitable[None]] | None = None,
    ) -> None:
        self.config = config
        self._send_callback = send_callback
        self._clock_fn = clock_fn or time.monotonic
        self._sleep_fn = sleep_fn or asyncio.sleep

        self._queue: asyncio.PriorityQueue[SubscriptionRequest] = asyncio.PriorityQueue(
            maxsize=self.config.max_queue_depth
        )
        self._current_generation: int = 0
        self._worker_task: asyncio.Task[None] | None = None
        self._is_running: bool = False
        self._lock: asyncio.Lock = asyncio.Lock()

        # Rate-limiting tracking (rolling 1-second window and minimum inter-message spacing)
        self._send_timestamps: collections.deque[float] = collections.deque()
        self._last_send_mono: float = 0.0

        # Active subscriptions per generation: set(channel_or_stream)
        self._active_subscriptions: set[str] = set()
        # Pending in queue: key -> SubscriptionRequest
        self._pending_requests: dict[tuple[int, str, str], SubscriptionRequest] = {}

        # Cooldown state
        self._is_in_cooldown: bool = False
        self._cooldown_until_mono: float = 0.0
        self._rejection_count: int = 0
        self._last_cooldown_duration: float = 0.0

        # Metrics & counters
        self._send_count: int = 0
        self._control_frame_count: int = 0
        self._sequence_counter: int = 0
        self._replay_completed: int = 0
        self._replay_failed: int = 0
        self._duplicate_prevented_count: int = 0
        self._stale_generation_dropped_count: int = 0
        self._replay_start_mono: float | None = None
        self._last_replay_duration: float = 0.0

    @property
    def current_generation(self) -> int:
        return self._current_generation

    @property
    def is_running(self) -> bool:
        return self._is_running

    @property
    def is_in_cooldown(self) -> bool:
        return self._is_in_cooldown

    def start(self) -> None:
        """Start the background rate-limit pacing worker."""
        if self._is_running:
            return
        self._is_running = True
        self._worker_task = asyncio.create_task(self._worker_loop())

    async def stop(self) -> None:
        """Gracefully stop the worker and drain pending futures with cancellation."""
        self._is_running = False
        if self._worker_task is not None:
            self._worker_task.cancel()
            try:
                await self._worker_task
            except asyncio.CancelledError:
                pass
            self._worker_task = None

        # Cleanly cancel any pending futures in queue
        while not self._queue.empty():
            try:
                req = self._queue.get_nowait()
                if req.future is not None and not req.future.done():
                    req.future.cancel()
                self._queue.task_done()
            except asyncio.QueueEmpty:
                break
        self._pending_requests.clear()

    def advance_generation(self, new_generation: int) -> None:
        """Advance connection generation. Stale requests from prior generations are discarded on dequeue."""
        self._current_generation = max(self._current_generation + 1, new_generation)
        self._active_subscriptions.clear()
        self._replay_start_mono = self._clock_fn()
        self._replay_completed = 0
        log_event(
            "subscription_generation_advanced",
            f"Subscription scheduler advanced to generation {self._current_generation} for {self.config.provider}:{self.config.product_type}",
            details={
                "provider": self.config.provider,
                "product_type": self.config.product_type,
                "generation": self._current_generation,
            },
        )

    def schedule(
        self,
        *,
        action: Literal["SUBSCRIBE", "UNSUBSCRIBE"],
        channel_or_stream: str,
        payload: Any,
        generation: int | None = None,
        priority: int | None = None,
    ) -> asyncio.Future[bool]:
        """Enqueue a subscription or unsubscription request with pacing, generation binding, and dedup.

        Returns an asyncio.Future that resolves to True when sent, or False if deduplicated/cancelled.
        """
        gen = self._current_generation if generation is None else generation
        loop = asyncio.get_running_loop()
        fut: asyncio.Future[bool] = loop.create_future()

        ch_norm = channel_or_stream.strip()
        prio = (10 if action == "UNSUBSCRIBE" else 0) if priority is None else priority

        # 1. Opposite-action cancellation: if an opposite action is pending in the same generation, cancel it
        opposite_action = "UNSUBSCRIBE" if action == "SUBSCRIBE" else "SUBSCRIBE"
        opposite_key = (gen, ch_norm, opposite_action)
        if opposite_key in self._pending_requests:
            pending_opp = self._pending_requests.pop(opposite_key, None)
            if pending_opp is not None:
                pending_opp.cancelled = True
                if pending_opp.future is not None and not pending_opp.future.done():
                    pending_opp.future.set_result(False)
                log_event(
                    "subscription_pending_opposite_cancelled",
                    f"Pending {opposite_action} for {ch_norm} cancelled by superseding {action}",
                    level=20,
                    details={"channel": ch_norm, "action": action, "cancelled": opposite_action},
                )

        # 2. Duplicate check within same generation
        key = (gen, ch_norm, action)
        if key in self._pending_requests:
            self._duplicate_prevented_count += 1
            log_event(
                "subscription_duplicate_prevented",
                f"Duplicate {action} for {ch_norm} in generation {gen} suppressed",
                level=20,
                details={"channel": ch_norm, "generation": gen, "action": action},
            )
            fut.set_result(False)
            return fut

        # If already actively subscribed in this generation and action is SUBSCRIBE, suppress duplicate
        if action == "SUBSCRIBE" and ch_norm in self._active_subscriptions and gen == self._current_generation:
            self._duplicate_prevented_count += 1
            fut.set_result(True)
            return fut

        # 3. Check queue capacity
        if self._queue.full():
            err_msg = f"Subscription queue full ({self.config.max_queue_depth}) on {self.config.provider}:{self.config.product_type}"
            log_event("subscription_queue_overflow", err_msg, level=40)
            fut.set_exception(RuntimeError(err_msg))
            return fut

        self._sequence_counter += 1
        req = SubscriptionRequest(
            request_id=f"sub_{gen}_{int(self._clock_fn() * 1000)}_{random.randint(1000, 9999)}",
            action=action,
            channel_or_stream=ch_norm,
            payload=payload,
            generation=gen,
            created_at_mono=self._clock_fn(),
            sequence_id=self._sequence_counter,
            priority=prio,
            future=fut,
        )

        try:
            self._queue.put_nowait(req)
            self._pending_requests[key] = req
        except asyncio.QueueFull:
            fut.set_exception(RuntimeError("Queue full"))
            return fut

        return fut

    def schedule_batch(
        self,
        *,
        action: Literal["SUBSCRIBE", "UNSUBSCRIBE"],
        items: list[tuple[str, Any]],  # list of (channel_or_stream, payload)
        generation: int | None = None,
    ) -> list[asyncio.Future[bool]]:
        """Enqueue multiple subscription items safely."""
        futures: list[asyncio.Future[bool]] = []
        for ch, payload in items:
            fut = self.schedule(
                action=action,
                channel_or_stream=ch,
                payload=payload,
                generation=generation,
            )
            futures.append(fut)
        return futures

    def record_rate_limit_rejection(self, retry_after_sec: float | None = None) -> float:
        """Trigger rate-limit rejection cooldown and backoff. Returns cooldown duration in seconds."""
        self._rejection_count += 1
        now = self._clock_fn()

        if retry_after_sec is not None and retry_after_sec > 0:
            duration = min(self.config.max_rejection_cooldown_sec, float(retry_after_sec))
        else:
            exponent = min(self._rejection_count - 1, 5)
            jitter = random.uniform(0.1, 0.5)
            duration = min(
                self.config.max_rejection_cooldown_sec,
                self.config.base_rejection_cooldown_sec * (2**exponent) + jitter,
            )

        self._is_in_cooldown = True
        self._cooldown_until_mono = now + duration
        self._last_cooldown_duration = duration

        log_event(
            "subscription_rate_limit_rejection",
            f"Rate limit rejection on {self.config.provider}:{self.config.product_type} (#{self._rejection_count}); cooldown for {duration:.2f}s",
            level=40,
            details={
                "provider": self.config.provider,
                "product_type": self.config.product_type,
                "rejection_count": self._rejection_count,
                "cooldown_duration_sec": round(duration, 3),
            },
        )
        return duration

    def record_control_frame(self, timestamp: float | None = None) -> None:
        """Record an outgoing WebSocket protocol control frame (PING/PONG) in the rate-limit budget."""
        t = self._clock_fn() if timestamp is None else timestamp
        cutoff = t - 60.0
        while self._send_timestamps and self._send_timestamps[0] < cutoff:
            self._send_timestamps.popleft()
        self._send_timestamps.append(t)
        self._last_send_mono = max(self._last_send_mono, t)
        self._control_frame_count += 1
        if self.config.token_bucket is not None:
            self.config.token_bucket.consume(1.0)

    def reset_rejection_count(self) -> None:
        """Clear rejection count after sustained successful operation."""
        self._rejection_count = 0
        self._is_in_cooldown = False

    async def _worker_loop(self) -> None:
        """Main bounded asynchronous sender loop enforcing rate-limits and generation boundaries."""
        while self._is_running:
            try:
                # 1. Handle active rate-limit cooldown
                now = self._clock_fn()
                if self._is_in_cooldown:
                    if now < self._cooldown_until_mono:
                        remaining = self._cooldown_until_mono - now
                        await self._sleep_fn(min(remaining, 0.5))
                        continue
                    else:
                        self._is_in_cooldown = False
                        log_event(
                            "subscription_cooldown_recovered",
                            f"Rate limit cooldown expired on {self.config.provider}:{self.config.product_type}; resuming dispatch.",
                            details={"provider": self.config.provider, "product_type": self.config.product_type},
                        )

                # 2. Get next item from priority queue
                try:
                    req = await asyncio.wait_for(self._queue.get(), timeout=0.2)
                except asyncio.TimeoutError:
                    continue

                key = (req.generation, req.channel_or_stream, req.action)
                self._pending_requests.pop(key, None)

                # 3. Handle cancelled requests (e.g. cancelled by superseding opposite action)
                if req.cancelled:
                    if req.future is not None and not req.future.done():
                        req.future.set_result(False)
                    self._queue.task_done()
                    continue

                # 4. Connection-generation boundary safety: discard stale requests from previous connections
                if req.generation < self._current_generation:
                    self._stale_generation_dropped_count += 1
                    if req.future is not None and not req.future.done():
                        req.future.set_result(False)
                    self._queue.task_done()
                    continue

                # 5. Enforce token-bucket if configured (e.g. Exness account-specific token bucket)
                if self.config.token_bucket is not None:
                    await self.config.token_bucket.wait_and_consume(1.0, sleep_fn=self._sleep_fn)

                # 6. Enforce rate-limit windows (rolling 1-second limit & inter-message spacing)
                now = self._clock_fn()
                # Prune timestamps older than 1.0s
                self._send_timestamps = [t for t in self._send_timestamps if now - t < 1.0]

                # Check rolling 1-second message count against effective limit (accounting for reserved headroom)
                effective_limit = max(1, int(self.config.max_messages_per_second - self.config.reserved_control_headroom))
                if len(self._send_timestamps) >= effective_limit:
                    oldest = self._send_timestamps[0]
                    wait_time = max(0.001, (oldest + 1.0) - now)
                    await self._sleep_fn(wait_time)
                    now = self._clock_fn()
                    self._send_timestamps = [t for t in self._send_timestamps if now - t < 1.0]

                # Check minimum spacing since last send
                spacing_elapsed = now - self._last_send_mono
                if spacing_elapsed < self.config.min_spacing_sec:
                    wait_spacing = max(0.001, self.config.min_spacing_sec - spacing_elapsed)
                    await self._sleep_fn(wait_spacing)
                    now = self._clock_fn()

                # Re-verify generation and cancellation hasn't changed during sleep
                if req.cancelled or req.generation < self._current_generation:
                    self._stale_generation_dropped_count += 1
                    if req.future is not None and not req.future.done():
                        req.future.set_result(False)
                    self._queue.task_done()
                    continue

                # 6. Dispatch via provider send callback
                try:
                    await self._send_callback(req.payload)
                    send_time = self._clock_fn()
                    self._last_send_mono = send_time
                    self._send_timestamps.append(send_time)
                    self._send_count += 1

                    if req.action == "SUBSCRIBE":
                        self._active_subscriptions.add(req.channel_or_stream)
                        self._replay_completed += 1
                    elif req.action == "UNSUBSCRIBE":
                        self._active_subscriptions.discard(req.channel_or_stream)

                    if self._replay_start_mono is not None:
                        self._last_replay_duration = send_time - self._replay_start_mono

                    if req.future is not None and not req.future.done():
                        req.future.set_result(True)

                except Exception as send_exc:
                    self._replay_failed += 1
                    log_event(
                        "subscription_send_failed",
                        f"Failed sending {req.action} for {req.channel_or_stream}: {send_exc}",
                        level=30,
                        details={"channel": req.channel_or_stream, "error": str(send_exc)},
                    )
                    if req.future is not None and not req.future.done():
                        req.future.set_exception(send_exc)

                finally:
                    self._queue.task_done()

            except asyncio.CancelledError:
                break
            except Exception as loop_exc:
                log_event("subscription_scheduler_loop_error", f"Unexpected error in scheduler loop: {loop_exc}", level=40)
                await self._sleep_fn(0.1)

    def get_metrics(self) -> SubscriptionSchedulerMetrics:
        """Capture current read-only diagnostic metrics."""
        now = self._clock_fn()
        recent_sends = len([t for t in self._send_timestamps if now - t < 1.0])
        return SubscriptionSchedulerMetrics(
            provider=self.config.provider,
            product_type=self.config.product_type,
            queue_depth=self._queue.qsize(),
            queue_capacity=self.config.max_queue_depth,
            send_count=self._send_count,
            send_rate=float(recent_sends),
            replay_duration_sec=round(self._last_replay_duration, 4),
            replay_completed=self._replay_completed,
            replay_pending=self._queue.qsize(),
            replay_failed=self._replay_failed,
            duplicate_prevented_count=self._duplicate_prevented_count,
            rate_limit_rejection_count=self._rejection_count,
            cooldown_duration_sec=round(self._last_cooldown_duration, 3),
            current_generation=self._current_generation,
            is_cooldown=self._is_in_cooldown,
            is_running=self._is_running,
            control_frame_count=self._control_frame_count,
            reserved_control_headroom=self.config.reserved_control_headroom,
        )
