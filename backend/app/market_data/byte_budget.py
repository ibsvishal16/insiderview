"""Bounded Aggregate Byte Reservation Manager (Phase 2 — Data Integrity).

Provides an atomic, in-memory aggregate byte budget manager for all in-flight
market data payloads across providers and streams.

Architectural Guarantees:
- Application-wide global byte ceiling (default 64 MiB).
- Independent per-stream byte ceiling (default 1 MiB).
- Maximum active concurrent reservation count (default 82,000).
- Atomic reservation and idempotent release protected by asyncio.Lock.
- Strict rejection of zero, negative, non-integer, and oversized reservations.
- Provider, product type, and instrument identity isolation (e.g. Spot vs Futures).
- Snapshot isolation: read-only accounting views never expose mutable internal state.
- Zero external dependencies: pure standard library (asyncio, dataclasses, typing).

Limitation Notice:
- This component enforces the exact integer byte budget provided by callers.
- It does not calculate decoded CPython object sizes or cap operating system process RSS.
- Decoded JSON object expansion and adapter queue shedding are handled in subsequent integration tasks.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
import uuid
from typing import Any, Mapping


DEFAULT_GLOBAL_MAX_BYTES: int = 64 * 1024 * 1024  # 64 MiB (67,108,864 bytes)
DEFAULT_STREAM_MAX_BYTES: int = 1 * 1024 * 1024    # 1 MiB (1,048,576 bytes)
DEFAULT_MAX_ACTIVE_RESERVATIONS: int = 82_000       # Hard ceiling on in-flight handles


class BudgetError(Exception):
    """Base exception for byte budget reservation failures."""


class InvalidReservationBytesError(BudgetError, ValueError):
    """Raised when requested reservation byte count is zero, negative, or invalid."""


class GlobalBudgetExceededError(BudgetError):
    """Raised when reserving bytes would exceed the global application-wide budget."""


class StreamBudgetExceededError(BudgetError):
    """Raised when reserving bytes would exceed the per-stream quota."""


class MaxReservationsExceededError(BudgetError):
    """Raised when the maximum concurrent reservation count is reached."""


@dataclass(frozen=True)
class StreamKey:
    """Uniquely identifies an independent market data stream.

    Distinguishes provider, product type, and instrument identity.
    For example:
        CoinDCX Spot BTC:    StreamKey("COINDCX", "SPOT", "BTCUSDT")
        CoinDCX Futures BTC: StreamKey("COINDCX", "FUTURES", "BTCUSDT")
        Binance Spot BTC:    StreamKey("BINANCE", "SPOT", "BTCUSDT")
    These streams maintain completely independent byte accounting quotas.
    """

    provider: str
    product_type: str
    instrument_id: str

    def __post_init__(self) -> None:
        if not self.provider or not str(self.provider).strip():
            raise ValueError("StreamKey provider cannot be empty")
        if not self.product_type or not str(self.product_type).strip():
            raise ValueError("StreamKey product_type cannot be empty")
        if not self.instrument_id or not str(self.instrument_id).strip():
            raise ValueError("StreamKey instrument_id cannot be empty")

    @property
    def canonical_id(self) -> str:
        return f"{self.provider.strip().upper()}:{self.product_type.strip().upper()}:{self.instrument_id.strip().upper()}"

    def __str__(self) -> str:
        return self.canonical_id


def coerce_stream_key(key: StreamKey | tuple[str, str, str] | str) -> StreamKey:
    """Normalize supported key representations into a validated StreamKey instance."""
    if isinstance(key, StreamKey):
        return key
    if isinstance(key, tuple) and len(key) == 3:
        return StreamKey(provider=str(key[0]), product_type=str(key[1]), instrument_id=str(key[2]))
    if isinstance(key, str):
        parts = key.strip().split(":")
        if len(parts) == 3:
            return StreamKey(provider=parts[0], product_type=parts[1], instrument_id=parts[2])
    raise ValueError(f"Invalid stream key specification: {key!r}. Expected StreamKey or (provider, product_type, instrument_id).")


@dataclass(frozen=True)
class BudgetSnapshot:
    """Read-only immutable snapshot of current accounting state."""

    global_reserved_bytes: int
    global_max_bytes: int
    global_available_bytes: int
    stream_max_bytes: int
    active_reservation_count: int
    max_active_reservations: int
    active_streams_count: int
    stream_reserved_bytes: Mapping[str, int] = field(default_factory=dict)


@dataclass
class ByteReservationHandle:
    """Handle representing an active byte reservation in the budget manager.

    Lifecycle:
    - Acquired before queue admission.
    - Remains active while the item is queued AND while it is being processed.
    - Released explicitly upon downstream processing completion via `await handle.release()`.
    - Supports `async with handle:` context management.
    - Release is strictly idempotent: subsequent release calls are safe no-ops.
    """

    reservation_id: str
    stream_key: StreamKey
    reserved_bytes: int
    _manager: AggregateByteBudgetManager
    _is_released: bool = field(default=False, init=False)

    @property
    def is_released(self) -> bool:
        """Return True if this reservation has been released back to the manager."""
        return self._is_released

    def release_sync(self) -> bool:
        """Release this reservation back to the manager synchronously.

        Returns True on the first successful release, False on subsequent idempotent calls.
        """
        if self._is_released:
            return False
        success = self._manager._release_handle_sync(self)
        if success:
            self._is_released = True
        return success

    async def release(self) -> bool:
        """Release this reservation back to the manager.

        Returns True on the first successful release, False on subsequent idempotent calls.
        """
        if self._is_released:
            return False
        success = await self._manager._release_handle(self)
        if success:
            self._is_released = True
        return success

    async def __aenter__(self) -> ByteReservationHandle:
        return self

    async def __aexit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        await self.release()


@dataclass(frozen=True)
class ReservationResult:
    """Explicit result of a reservation attempt."""

    success: bool
    handle: ByteReservationHandle | None = None
    error_reason: str | None = None
    requested_bytes: int = 0
    stream_key: StreamKey | None = None


class AggregateByteBudgetManager:
    """Asynchronous shared aggregate byte budget manager.

    Thread-safe and coroutine-safe within a single asyncio event loop.
    All accounting mutations are serialized via an internal asyncio.Lock.
    """

    def __init__(
        self,
        *,
        global_max_bytes: int = DEFAULT_GLOBAL_MAX_BYTES,
        stream_max_bytes: int = DEFAULT_STREAM_MAX_BYTES,
        max_active_reservations: int = DEFAULT_MAX_ACTIVE_RESERVATIONS,
    ) -> None:
        if not isinstance(global_max_bytes, int) or global_max_bytes <= 0:
            raise ValueError(f"global_max_bytes must be a positive integer, got {global_max_bytes!r}")
        if not isinstance(stream_max_bytes, int) or stream_max_bytes <= 0:
            raise ValueError(f"stream_max_bytes must be a positive integer, got {stream_max_bytes!r}")
        if stream_max_bytes > global_max_bytes:
            raise ValueError(f"stream_max_bytes ({stream_max_bytes}) cannot exceed global_max_bytes ({global_max_bytes})")
        if not isinstance(max_active_reservations, int) or max_active_reservations <= 0:
            raise ValueError(f"max_active_reservations must be a positive integer, got {max_active_reservations!r}")

        self._global_max_bytes: int = global_max_bytes
        self._stream_max_bytes: int = stream_max_bytes
        self._max_active_reservations: int = max_active_reservations

        self._lock: asyncio.Lock = asyncio.Lock()
        self._global_reserved_bytes: int = 0
        self._stream_reserved_bytes: dict[str, int] = {}
        self._active_reservations: dict[str, ByteReservationHandle] = {}

    @property
    def global_max_bytes(self) -> int:
        """Configured application-wide byte ceiling."""
        return self._global_max_bytes

    @property
    def stream_max_bytes(self) -> int:
        """Configured per-stream byte ceiling."""
        return self._stream_max_bytes

    @property
    def max_active_reservations(self) -> int:
        """Configured maximum concurrent reservation handles."""
        return self._max_active_reservations

    @property
    def global_reserved_bytes(self) -> int:
        """Current total bytes reserved application-wide."""
        return self._global_reserved_bytes

    @property
    def global_available_bytes(self) -> int:
        """Current unreserved bytes available globally."""
        return max(0, self._global_max_bytes - self._global_reserved_bytes)

    @property
    def active_reservation_count(self) -> int:
        """Current number of active reservation handles."""
        return len(self._active_reservations)

    async def get_stream_reserved_bytes(self, stream_key: StreamKey | tuple[str, str, str] | str) -> int:
        """Return currently reserved bytes for a specific stream."""
        sk = coerce_stream_key(stream_key)
        async with self._lock:
            return self._stream_reserved_bytes.get(sk.canonical_id, 0)

    async def get_stream_available_bytes(self, stream_key: StreamKey | tuple[str, str, str] | str) -> int:
        """Return remaining available bytes for a specific stream under its per-stream limit."""
        sk = coerce_stream_key(stream_key)
        async with self._lock:
            reserved = self._stream_reserved_bytes.get(sk.canonical_id, 0)
            stream_avail = max(0, self._stream_max_bytes - reserved)
            global_avail = max(0, self._global_max_bytes - self._global_reserved_bytes)
            return min(stream_avail, global_avail)

    async def get_snapshot(self) -> BudgetSnapshot:
        """Capture an atomic, read-only snapshot of all accounting state."""
        async with self._lock:
            return BudgetSnapshot(
                global_reserved_bytes=self._global_reserved_bytes,
                global_max_bytes=self._global_max_bytes,
                global_available_bytes=max(0, self._global_max_bytes - self._global_reserved_bytes),
                stream_max_bytes=self._stream_max_bytes,
                active_reservation_count=len(self._active_reservations),
                max_active_reservations=self._max_active_reservations,
                active_streams_count=len(self._stream_reserved_bytes),
                stream_reserved_bytes=dict(self._stream_reserved_bytes),
            )

    def try_reserve_sync(
        self,
        stream_key: StreamKey | tuple[str, str, str] | str,
        num_bytes: int,
    ) -> ReservationResult:
        """Attempt to reserve bytes synchronously without raising exceptions.

        Returns a ReservationResult indicating success or reason for rejection.
        """
        try:
            sk = coerce_stream_key(stream_key)
        except Exception as exc:
            return ReservationResult(
                success=False,
                error_reason=f"Invalid stream key: {exc}",
                requested_bytes=num_bytes if isinstance(num_bytes, int) else 0,
            )

        if not isinstance(num_bytes, int) or isinstance(num_bytes, bool) or num_bytes <= 0:
            return ReservationResult(
                success=False,
                error_reason=f"Reservation bytes must be a positive integer, got {num_bytes!r}",
                requested_bytes=num_bytes if isinstance(num_bytes, int) and not isinstance(num_bytes, bool) else 0,
                stream_key=sk,
            )

        if num_bytes > self._stream_max_bytes:
            return ReservationResult(
                success=False,
                error_reason=(
                    f"Requested {num_bytes} bytes exceeds stream maximum quota of {self._stream_max_bytes} bytes"
                ),
                requested_bytes=num_bytes,
                stream_key=sk,
            )

        if len(self._active_reservations) >= self._max_active_reservations:
            return ReservationResult(
                success=False,
                error_reason=(
                    f"Active reservations limit reached ({self._max_active_reservations})"
                ),
                requested_bytes=num_bytes,
                stream_key=sk,
            )

        current_stream = self._stream_reserved_bytes.get(sk.canonical_id, 0)
        if current_stream + num_bytes > self._stream_max_bytes:
            return ReservationResult(
                success=False,
                error_reason=(
                    f"Stream '{sk.canonical_id}' quota exceeded: "
                    f"current {current_stream} + requested {num_bytes} > limit {self._stream_max_bytes}"
                ),
                requested_bytes=num_bytes,
                stream_key=sk,
            )

        if self._global_reserved_bytes + num_bytes > self._global_max_bytes:
            return ReservationResult(
                success=False,
                error_reason=(
                    f"Global budget exceeded: current {self._global_reserved_bytes} + "
                    f"requested {num_bytes} > limit {self._global_max_bytes}"
                ),
                requested_bytes=num_bytes,
                stream_key=sk,
            )

        # Reservation confirmed atomically
        self._global_reserved_bytes += num_bytes
        self._stream_reserved_bytes[sk.canonical_id] = current_stream + num_bytes
        res_id = uuid.uuid4().hex
        handle = ByteReservationHandle(
            reservation_id=res_id,
            stream_key=sk,
            reserved_bytes=num_bytes,
            _manager=self,
        )
        self._active_reservations[res_id] = handle

        return ReservationResult(
            success=True,
            handle=handle,
            requested_bytes=num_bytes,
            stream_key=sk,
        )

    async def try_reserve(
        self,
        stream_key: StreamKey | tuple[str, str, str] | str,
        num_bytes: int,
    ) -> ReservationResult:
        """Attempt to reserve bytes atomically without raising exceptions on capacity exhaustion.

        Returns a ReservationResult indicating success or reason for rejection.
        """
        async with self._lock:
            return self.try_reserve_sync(stream_key, num_bytes)

    async def reserve(
        self,
        stream_key: StreamKey | tuple[str, str, str] | str,
        num_bytes: int,
    ) -> ByteReservationHandle:
        """Reserve bytes atomically, raising typed BudgetError exceptions on failure.

        Use this method when callers require strict exception-based failure signaling.
        """
        sk = coerce_stream_key(stream_key)
        if not isinstance(num_bytes, int) or isinstance(num_bytes, bool) or num_bytes <= 0:
            raise InvalidReservationBytesError(
                f"Reservation bytes must be a positive integer, got {num_bytes!r}"
            )

        if num_bytes > self._stream_max_bytes:
            raise StreamBudgetExceededError(
                f"Requested {num_bytes} bytes exceeds stream maximum quota of {self._stream_max_bytes} bytes"
            )

        async with self._lock:
            if len(self._active_reservations) >= self._max_active_reservations:
                raise MaxReservationsExceededError(
                    f"Active reservations limit reached ({self._max_active_reservations})"
                )

            current_stream = self._stream_reserved_bytes.get(sk.canonical_id, 0)
            if current_stream + num_bytes > self._stream_max_bytes:
                raise StreamBudgetExceededError(
                    f"Stream '{sk.canonical_id}' quota exceeded: "
                    f"current {current_stream} + requested {num_bytes} > limit {self._stream_max_bytes}"
                )

            if self._global_reserved_bytes + num_bytes > self._global_max_bytes:
                raise GlobalBudgetExceededError(
                    f"Global budget exceeded: current {self._global_reserved_bytes} + "
                    f"requested {num_bytes} > limit {self._global_max_bytes}"
                )

            self._global_reserved_bytes += num_bytes
            self._stream_reserved_bytes[sk.canonical_id] = current_stream + num_bytes
            res_id = uuid.uuid4().hex
            handle = ByteReservationHandle(
                reservation_id=res_id,
                stream_key=sk,
                reserved_bytes=num_bytes,
                _manager=self,
            )
            self._active_reservations[res_id] = handle
            return handle

    def _release_handle_sync(self, handle: ByteReservationHandle) -> bool:
        """Internal synchronous release method invoked by ByteReservationHandle.release_sync()."""
        res_id = handle.reservation_id
        num_bytes = handle.reserved_bytes
        sk_id = handle.stream_key.canonical_id

        if res_id not in self._active_reservations:
            # Idempotent: already released or unknown
            return False

        del self._active_reservations[res_id]

        # Decrement stream bytes safely (never negative)
        current_stream = self._stream_reserved_bytes.get(sk_id, 0)
        new_stream = max(0, current_stream - num_bytes)
        if new_stream == 0:
            self._stream_reserved_bytes.pop(sk_id, None)
        else:
            self._stream_reserved_bytes[sk_id] = new_stream

        # Decrement global bytes safely (never negative)
        self._global_reserved_bytes = max(0, self._global_reserved_bytes - num_bytes)
        return True

    async def _release_handle(self, handle: ByteReservationHandle) -> bool:
        """Internal release method invoked by ByteReservationHandle.release()."""
        async with self._lock:
            return self._release_handle_sync(handle)

    async def release_by_id(self, reservation_id: str) -> bool:
        """Release a reservation by its unique reservation_id."""
        async with self._lock:
            handle = self._active_reservations.get(reservation_id)
            if handle is None:
                return False
        return await handle.release()
