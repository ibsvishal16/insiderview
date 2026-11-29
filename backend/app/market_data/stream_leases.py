"""Shared Market-Data Stream Lease & Reference-Counting Manager (ISTS-6.2).

Guarantees:
- Deduplicated exchange WebSocket connections across chart views, orderbooks, and scanner instances.
- Deterministic reference-counted stream lifecycle: 0 -> 1 subscribes, >1 reuses, 1 -> 0 unsubscribes.
- Safe concurrent acquire and release via asyncio.Lock.
- Idempotent re-acquisition per owner (no double-counting, no leaks).
- Generation isolation: Stale connection generations cannot release leases belonging to newer generations.
- Graceful teardown of owned leases on scanner stop or backend shutdown.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
import time
from typing import Any, Awaitable, Callable, Literal

from app.diagnostics import log_event


@dataclass
class StreamLeaseRecord:
    """Internal lease record for a canonical market data stream."""

    stream_key: str
    provider: str
    product_type: str
    symbol: str
    channel: str
    ref_count: int = 0
    owners: set[str] = field(default_factory=set)
    generation: int = 1
    state: Literal["ACTIVE", "SUBSCRIBING", "UNSUBSCRIBING", "INACTIVE"] = "INACTIVE"
    created_at_mono: float = field(default_factory=time.monotonic)
    last_updated_mono: float = field(default_factory=time.monotonic)


@dataclass
class LeaseAcquireResult:
    success: bool
    stream_key: str
    ref_count: int
    generation: int
    action: Literal["SUBSCRIBED", "REUSED", "ALREADY_HELD", "FAILED"]
    error: str | None = None


@dataclass
class LeaseReleaseResult:
    success: bool
    stream_key: str
    ref_count: int
    action: Literal["RELEASED", "UNSUBSCRIBED", "NOT_OWNED", "STALE_GENERATION", "FAILED"]
    error: str | None = None


class StreamLeaseManager:
    """Thread/task-safe reference-counting stream lease manager."""

    def __init__(self) -> None:
        self._lock = asyncio.Lock()
        self._leases: dict[str, StreamLeaseRecord] = {}
        self._global_generation: int = 1

    @staticmethod
    def build_stream_key(provider: str, product_type: str, symbol: str, channel: str) -> str:
        """Create a canonical composite stream key."""
        return f"{provider.upper().strip()}:{product_type.upper().strip()}:{symbol.upper().strip()}:{channel.upper().strip()}"

    async def acquire(
        self,
        owner_id: str,
        provider: str,
        product_type: str,
        symbol: str,
        channel: str,
        *,
        subscribe_coro: Callable[[], Awaitable[Any]] | None = None,
    ) -> LeaseAcquireResult:
        """Acquire a lease on a stream.
        
        If first consumer: calls subscribe_coro and sets ref_count = 1.
        If subsequent consumer: increments ref_count without sending a duplicate subscription.
        If owner already holds lease: returns idempotent ALREADY_HELD.
        """
        clean_owner = owner_id.strip()
        stream_key = self.build_stream_key(provider, product_type, symbol, channel)

        async with self._lock:
            record = self._leases.get(stream_key)
            if record is None:
                record = StreamLeaseRecord(
                    stream_key=stream_key,
                    provider=provider.upper().strip(),
                    product_type=product_type.upper().strip(),
                    symbol=symbol.upper().strip(),
                    channel=channel.upper().strip(),
                    ref_count=0,
                    owners=set(),
                    generation=self._global_generation,
                    state="INACTIVE",
                )
                self._leases[stream_key] = record

            # Idempotency check: owner already holds this stream
            if clean_owner in record.owners:
                return LeaseAcquireResult(
                    success=True,
                    stream_key=stream_key,
                    ref_count=record.ref_count,
                    generation=record.generation,
                    action="ALREADY_HELD",
                )

            # Determine if this is the first active consumer
            is_first_consumer = (record.ref_count == 0)

            if is_first_consumer:
                record.state = "SUBSCRIBING"
                if subscribe_coro is not None:
                    try:
                        await subscribe_coro()
                    except Exception as exc:
                        record.state = "INACTIVE"
                        log_event(
                            "stream_lease_subscribe_error",
                            f"Failed to subscribe stream {stream_key}: {exc}",
                            level=30,
                            details={"stream_key": stream_key, "owner_id": clean_owner},
                        )
                        return LeaseAcquireResult(
                            success=False,
                            stream_key=stream_key,
                            ref_count=0,
                            generation=record.generation,
                            action="FAILED",
                            error=str(exc),
                        )

                record.ref_count = 1
                record.owners.add(clean_owner)
                record.state = "ACTIVE"
                record.last_updated_mono = time.monotonic()
                return LeaseAcquireResult(
                    success=True,
                    stream_key=stream_key,
                    ref_count=1,
                    generation=record.generation,
                    action="SUBSCRIBED",
                )
            else:
                record.ref_count += 1
                record.owners.add(clean_owner)
                record.last_updated_mono = time.monotonic()
                return LeaseAcquireResult(
                    success=True,
                    stream_key=stream_key,
                    ref_count=record.ref_count,
                    generation=record.generation,
                    action="REUSED",
                )

    async def release(
        self,
        owner_id: str,
        stream_key: str,
        *,
        generation: int | None = None,
        unsubscribe_coro: Callable[[], Awaitable[Any]] | None = None,
    ) -> LeaseReleaseResult:
        """Release a stream lease for the given owner.
        
        Checks generation isolation: Stale generations cannot release new leases.
        When ref_count drops to 0, invokes unsubscribe_coro.
        """
        clean_owner = owner_id.strip()

        async with self._lock:
            record = self._leases.get(stream_key)
            if record is None or clean_owner not in record.owners:
                current_count = record.ref_count if record else 0
                return LeaseReleaseResult(
                    success=False,
                    stream_key=stream_key,
                    ref_count=current_count,
                    action="NOT_OWNED",
                )

            # Generation isolation check
            if generation is not None and generation < record.generation:
                return LeaseReleaseResult(
                    success=False,
                    stream_key=stream_key,
                    ref_count=record.ref_count,
                    action="STALE_GENERATION",
                    error=f"Generation {generation} is stale; current stream generation is {record.generation}",
                )

            record.owners.remove(clean_owner)
            record.ref_count = max(0, record.ref_count - 1)
            record.last_updated_mono = time.monotonic()

            if record.ref_count == 0:
                record.state = "UNSUBSCRIBING"
                if unsubscribe_coro is not None:
                    try:
                        await unsubscribe_coro()
                    except Exception as exc:
                        log_event(
                            "stream_lease_unsubscribe_error",
                            f"Error during unsubscribe for {stream_key}: {exc}",
                            level=30,
                            details={"stream_key": stream_key, "owner_id": clean_owner},
                        )
                record.state = "INACTIVE"
                del self._leases[stream_key]
                return LeaseReleaseResult(
                    success=True,
                    stream_key=stream_key,
                    ref_count=0,
                    action="UNSUBSCRIBED",
                )
            else:
                return LeaseReleaseResult(
                    success=True,
                    stream_key=stream_key,
                    ref_count=record.ref_count,
                    action="RELEASED",
                )

    async def release_all(
        self,
        owner_id: str,
        *,
        unsubscribe_coro_factory: Callable[[str], Awaitable[Any]] | None = None,
    ) -> list[str]:
        """Release all leases held by owner_id safely."""
        clean_owner = owner_id.strip()
        released_keys: list[str] = []

        async with self._lock:
            target_keys = [
                key for key, rec in self._leases.items()
                if clean_owner in rec.owners
            ]

        for key in target_keys:
            unsub = None
            if unsubscribe_coro_factory is not None:
                unsub = lambda k=key: unsubscribe_coro_factory(k)
            res = await self.release(clean_owner, key, unsubscribe_coro=unsub)
            if res.success:
                released_keys.append(key)

        return released_keys

    async def advance_generation(self) -> int:
        """Advance generation counter on reconnection/reset."""
        async with self._lock:
            self._global_generation += 1
            for record in self._leases.values():
                record.generation = self._global_generation
            return self._global_generation

    def get_ref_count(self, stream_key: str) -> int:
        record = self._leases.get(stream_key)
        return record.ref_count if record else 0

    def get_owners(self, stream_key: str) -> set[str]:
        record = self._leases.get(stream_key)
        return set(record.owners) if record else set()

    def get_active_streams(self) -> list[str]:
        return [k for k, r in self._leases.items() if r.ref_count > 0]

    def get_metrics(self) -> dict[str, Any]:
        return {
            "active_leases_count": len([r for r in self._leases.values() if r.ref_count > 0]),
            "total_registered_keys": len(self._leases),
            "current_generation": self._global_generation,
            "leases": {
                k: {
                    "ref_count": r.ref_count,
                    "owners_count": len(r.owners),
                    "state": r.state,
                    "generation": r.generation,
                }
                for k, r in self._leases.items()
            },
        }
