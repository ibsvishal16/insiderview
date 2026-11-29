"""Loop-scoped shared httpx.AsyncClient connection pool for market data adapters.

Reuses persistent keep-alive TCP/TLS connections across paginated backfills,
orderbook snapshots, recent trades, and option chain fetches while preserving
full compatibility with injected MockTransport clients and pytest monkeypatches.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
import weakref

import httpx

_ORIGINAL_ASYNC_CLIENT = httpx.AsyncClient
_LOOP_POOLS: weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, dict[float, httpx.AsyncClient]] = (
    weakref.WeakKeyDictionary()
)
_POOL_LIMITS = httpx.Limits(
    max_keepalive_connections=24,
    max_connections=64,
    keepalive_expiry=30.0,
)


def _get_or_create_pooled_client(timeout_sec: float) -> httpx.AsyncClient | None:
    # Bypass pooling when httpx.AsyncClient is monkeypatched or when callers specify tiny timeout budgets.
    if httpx.AsyncClient is not _ORIGINAL_ASYNC_CLIENT or float(timeout_sec) < 0.25:
        return None
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return None
    bucket = round(float(timeout_sec), 2)
    pool_map = _LOOP_POOLS.setdefault(loop, {})
    client = pool_map.get(bucket)
    if client is None or getattr(client, "is_closed", False):
        client = _ORIGINAL_ASYNC_CLIENT(timeout=bucket, limits=_POOL_LIMITS)
        pool_map[bucket] = client
    return client


def acquire_http_client(
    client: httpx.AsyncClient | None = None,
    *,
    timeout_sec: float = 10.0,
) -> tuple[httpx.AsyncClient, bool]:
    """Return `(http_client, should_close_on_exit)` using pooled keep-alive clients when safe."""
    if client is not None:
        return client, False
    pooled = _get_or_create_pooled_client(timeout_sec)
    if pooled is not None:
        return pooled, False
    return httpx.AsyncClient(timeout=timeout_sec), True


@asynccontextmanager
async def borrowed_http_client(
    client: httpx.AsyncClient | None = None,
    *,
    timeout_sec: float = 10.0,
) -> AsyncIterator[httpx.AsyncClient]:
    """Yield caller's client, a loop-pooled keep-alive client, or a mock-safe transient client."""
    http, should_close = acquire_http_client(client, timeout_sec=timeout_sec)
    try:
        yield http
    finally:
        if should_close:
            await http.aclose()


async def close_shared_http_clients() -> None:
    """Close pooled HTTP clients associated with the active event loop during shutdown."""
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return
    pool_map = _LOOP_POOLS.pop(loop, None)
    if not pool_map:
        return
    for client in list(pool_map.values()):
        try:
            if not getattr(client, "is_closed", False):
                await client.aclose()
        except Exception:
            pass
