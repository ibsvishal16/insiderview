"""CoinDCX Live Level-2 Order Book & Time & Sales Engine (Phase 7.1).

Responsibilities:
- Fetch initial/recovery Order Book snapshots via official CoinDCX REST v3 endpoints:
  - Spot: `https://public.coindcx.com/market_data/v3/orderbook/{pair}/{depth}` (returns up to 200 levels/side)
  - Futures: `https://public.coindcx.com/market_data/v3/orderbook/{pair}-futures/50` (max 50 levels/side supported by provider)
- Process official CoinDCX Socket.IO `depth-snapshot` (`{pair}@orderbook@50` / `{pair}@orderbook@50-futures`)
  and `depth-update` frames with strict monotonic sequence (`vs`) synchronization.
- Maintain strict Spot (`COINDCX:SPOT:*`) vs Futures (`COINDCX:FUTURES:*`) isolation.
- Detect sequence gaps, crossed books, disconnects, and stale feeds cleanly until resynchronized.
- Aggregate Bid/Ask price levels accurately at arbitrary step sizes without collapsing spread boundaries.
- Maintain a bounded per-instrument Time & Sales ring buffer strictly from verified `NormalizedTradeEvent`
  executed trades (`BUY` / `SELL` / `UNCLASSIFIED` aggressor classification, zero quote fabrication).
"""

from __future__ import annotations

from collections import OrderedDict, deque
from dataclasses import dataclass, field
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation, ROUND_CEILING, ROUND_FLOOR
import heapq
import json
import math
import time
from typing import Any, Literal

import httpx

from app.market_data.coindcx_candles import normalize_timestamp_ms
from app.market_data.http_pool import borrowed_http_client
from app.market_data.trade_processor import NormalizedTradeEvent, ProductTypeLiteral

OrderBookSyncStatus = Literal[
    "UNINITIALIZED",
    "SYNCHRONIZED",
    "STALE",
    "RESYNCING",
    "UNAVAILABLE",
]

SPOT_SUPPORTED_MAX_DEPTH = 200
FUTURES_SUPPORTED_MAX_DEPTH = 50
FYERS_SUPPORTED_MAX_DEPTH = 5
DEFAULT_ORDERBOOK_STALE_TIMEOUT_MS = 15_000
MAX_RAW_BOOK_LEVELS_PER_SIDE = 1000

COINDCX_V3_ORDERBOOK_BASE_URL = "https://public.coindcx.com/market_data/v3/orderbook"


def _parse_positive_float(val: Any) -> float | None:
    if isinstance(val, (int, float)):
        num = float(val)
        return num if math.isfinite(num) and num > 0 else None
    try:
        num = float(val)
        return num if math.isfinite(num) and num > 0 else None
    except (TypeError, ValueError):
        return None


def _parse_non_negative_float(val: Any) -> float | None:
    if isinstance(val, (int, float)):
        num = float(val)
        return num if math.isfinite(num) and num >= 0 else None
    try:
        num = float(val)
        return num if math.isfinite(num) and num >= 0 else None
    except (TypeError, ValueError):
        return None


def _snap_price_bucket(price: float, step: float, rounding_mode: str) -> float:
    """Quantize a price level to `step` using Decimal math (`ROUND_FLOOR` for bids, `ROUND_CEILING` for asks)."""
    if not math.isfinite(step) or step <= 0:
        return price
    try:
        p_dec = Decimal(str(price))
        s_dec = Decimal(str(step)).normalize()
        idx = (p_dec / s_dec).to_integral_value(rounding=rounding_mode)
        snapped = idx * s_dec
        exp = s_dec.as_tuple().exponent
        decimals = abs(exp) if isinstance(exp, int) and exp < 0 else 0
        quant = Decimal(10) ** (-decimals) if decimals > 0 else Decimal(1)
        out = float(snapped.quantize(quant))
        return out if out > 0 else float(s_dec)
    except (InvalidOperation, ValueError):
        return price


def _unwrap_coindcx_depth_payload(raw_payload: Any) -> dict[str, Any] | None:
    """Unwrap Socket.IO `depth-snapshot` / `depth-update` envelope (`{"data": "{...}"}` or direct dict)."""
    inner: Any = raw_payload
    if isinstance(raw_payload, dict) and "data" in raw_payload:
        raw_data = raw_payload["data"]
        if isinstance(raw_data, str):
            try:
                inner = json.loads(raw_data)
            except (ValueError, TypeError):
                return None
        elif isinstance(raw_data, dict):
            inner = raw_data
    return inner if isinstance(inner, dict) else None


def _extract_side_updates(raw_side: Any) -> list[tuple[float, float]]:
    """Parse CoinDCX `bids`/`asks` mapping `{price_str: qty_str}` or list `[[price, qty], ...]`."""
    entries: list[tuple[float, float]] = []
    if isinstance(raw_side, dict):
        items = raw_side.items()
    elif isinstance(raw_side, list):
        items = (
            (row[0], row[1])
            for row in raw_side
            if isinstance(row, (list, tuple)) and len(row) >= 2
        )
    else:
        return entries

    for raw_p, raw_q in items:
        p = _parse_positive_float(raw_p)
        q = _parse_non_negative_float(raw_q)
        if p is not None and q is not None:
            entries.append((p, q))
    return entries


def _check_product_flag_match(expected_product_type: ProductTypeLiteral, inner: dict[str, Any]) -> bool:
    raw_pr = str(inner.get("pr") or "").strip().lower()
    if not raw_pr:
        return True
    if expected_product_type == "SPOT" and raw_pr in ("f", "futures", "future"):
        return False
    if expected_product_type == "FUTURES" and raw_pr == "spot":
        return False
    return True


async def fetch_coindcx_orderbook_snapshot(
    *,
    provider_pair: str,
    product_type: ProductTypeLiteral,
    requested_depth: int = 50,
    client: httpx.AsyncClient | None = None,
) -> dict[str, Any]:
    """Fetch official CoinDCX REST v3 order-book snapshot for Spot or Futures."""
    clean_pair = provider_pair.strip()
    if product_type == "FUTURES":
        # CoinDCX Futures v3 returns levels at depth <= 50 (`/50` works; `/100`, `/500` return empty `{}`)
        eff_depth = 50
        url = f"{COINDCX_V3_ORDERBOOK_BASE_URL}/{clean_pair}-futures/{eff_depth}"
    else:
        # CoinDCX Spot v3 supports 10, 20, 50, and 500 (returns up to 200 levels/side on `/500`)
        eff_depth = 500 if requested_depth > 50 else 50
        url = f"{COINDCX_V3_ORDERBOOK_BASE_URL}/{clean_pair}/{eff_depth}"

    async with borrowed_http_client(client, timeout_sec=10.0) as http:
        resp = await http.get(url)
        resp.raise_for_status()
        data = resp.json()
        if not isinstance(data, dict):
            raise ValueError("CoinDCX orderbook REST response was not a JSON object")
        return {
            "vs": int(data.get("vs")) if data.get("vs") is not None else 0,
            "ts": normalize_timestamp_ms(data.get("ts") or data.get("timestamp"))
            if (data.get("ts") or data.get("timestamp")) is not None
            else int(time.time() * 1000),
            "bids": _extract_side_updates(data.get("bids")),
            "asks": _extract_side_updates(data.get("asks")),
            "sourceUrl": url,
        }


@dataclass
class OrderBookUpdateOutcome:
    """Result of applying a REST/WS snapshot or delta update to an instrument book."""

    instrument_id: str
    updated: bool = False
    needs_resync: bool = False
    sync_status: OrderBookSyncStatus = "UNINITIALIZED"
    reason: str | None = None


@dataclass
class BufferedDepthEvent:
    """Pre-snapshot buffered depth event holding parsed fields and byte budget reservation."""

    event_name: str
    payload: dict[str, Any]
    recv_ms: int
    generation: int
    first_u: int | None
    u: int
    pu: int | None
    bids: list[tuple[float, float]]
    asks: list[tuple[float, float]]
    handle: Any | None = None
    est_bytes: int = 0


@dataclass
class InstrumentOrderBook:
    """In-memory Level-2 order book for a single isolated `(COINDCX:SPOT|FUTURES:SYMBOL)`."""

    instrument_id: str
    symbol: str
    provider: str
    product_type: ProductTypeLiteral
    provider_pair: str
    tick_size: float
    bids: dict[float, float] = field(default_factory=dict)
    asks: dict[float, float] = field(default_factory=dict)
    last_vs: int | None = None
    exchange_ts_ms: int | None = None
    last_updated_ms: int | None = None
    sync_status: OrderBookSyncStatus = "UNINITIALIZED"
    sync_reason: str | None = "Waiting for initial order-book snapshot"
    snapshot_count: int = 0
    update_count: int = 0
    gap_resync_count: int = 0
    stale_events_count: int = 0
    stale_timeout_ms: int = DEFAULT_ORDERBOOK_STALE_TIMEOUT_MS
    sync_generation: int = 0
    is_buffering: bool = False
    buffer_overflowed: bool = False
    max_buffer_events: int = 1000
    max_buffer_bytes: int = 1024 * 1024  # 1 MiB per stream budget
    buffered_bytes: int = 0
    _pre_snapshot_buffer: list[BufferedDepthEvent] = field(default_factory=list)
    last_accepted_u: int | None = None
    last_accepted_first_u: int | None = None
    last_accepted_pu: int | None = None
    last_snapshot_last_update_id: int | None = None
    last_sync_time_ms: int | None = None
    resync_retry_count: int = 0
    integrity_status: str = "DEGRADED"
    _dirty_version: int = 0
    _cached_view: dict[str, Any] | None = None
    _cached_view_version: int = -1
    _cached_view_depth: int = -1
    _cached_view_agg: float = -1.0
    _cached_view_status: str | None = None

    def invalidate_view_cache(self) -> None:
        self._dirty_version += 1
        self._cached_view = None

    @property
    def supported_max_depth(self) -> int:
        if self.provider == "BINANCE":
            return 1000
        if self.provider == "FYERS":
            return FYERS_SUPPORTED_MAX_DEPTH
        return (
            SPOT_SUPPORTED_MAX_DEPTH
            if self.product_type == "SPOT"
            else FUTURES_SUPPORTED_MAX_DEPTH
        )

    def _trim_tail_levels(self) -> None:
        trimmed = False
        if len(self.bids) > MAX_RAW_BOOK_LEVELS_PER_SIDE:
            top_prices = sorted(self.bids.keys(), reverse=True)[:MAX_RAW_BOOK_LEVELS_PER_SIDE]
            keep = set(top_prices)
            self.bids = {p: self.bids[p] for p in keep}
            trimmed = True
        if len(self.asks) > MAX_RAW_BOOK_LEVELS_PER_SIDE:
            top_prices = sorted(self.asks.keys())[:MAX_RAW_BOOK_LEVELS_PER_SIDE]
            keep = set(top_prices)
            self.asks = {p: self.asks[p] for p in keep}
            trimmed = True
        if trimmed:
            self.invalidate_view_cache()

    def _is_crossed(self) -> bool:
        if not self.bids or not self.asks:
            return False
        return max(self.bids.keys()) >= min(self.asks.keys())

    def mark_stale(self, reason: str, *, status: OrderBookSyncStatus = "STALE") -> None:
        self.sync_status = status
        self.sync_reason = reason
        self.invalidate_view_cache()
        if status == "STALE":
            self.stale_events_count += 1
            if self.integrity_status == "HEALTHY":
                self.integrity_status = "DEGRADED"

    def start_snapshot_sync(self) -> int:
        """Begin a new snapshot synchronization generation.

        Clears existing pre-snapshot buffer, releasing any held reservation handles,
        sets sync_status to RESYNCING, enables buffering, and increments sync_generation.
        Returns the new sync_generation.
        """
        self.clear_buffer()
        self.sync_generation += 1
        self.is_buffering = True
        self.buffer_overflowed = False
        if self.sync_status != "UNINITIALIZED":
            self.mark_stale(
                f"Resynchronization generation {self.sync_generation} started",
                status="RESYNCING",
            )
        else:
            self.sync_status = "RESYNCING"
            self.sync_reason = f"Initial synchronization generation {self.sync_generation} started"
        self.integrity_status = "DEGRADED"
        return self.sync_generation

    def clear_buffer(self) -> int:
        """Release all reservation handles in the buffer and clear the buffer."""
        released_count = 0
        for ev in self._pre_snapshot_buffer:
            if ev.handle is not None and hasattr(ev.handle, "is_released") and not ev.handle.is_released:
                ev.handle.release_sync()
                released_count += 1
        self._pre_snapshot_buffer.clear()
        self.buffered_bytes = 0
        return released_count

    def buffer_event(
        self,
        *,
        event_name: str,
        payload: Any,
        recv_ms: int,
        handle: Any | None = None,
        est_bytes: int = 0,
    ) -> OrderBookUpdateOutcome:
        """Buffer incoming depth frame while REST snapshot is pending under generation safety."""
        if self.buffer_overflowed:
            if handle is not None and hasattr(handle, "is_released") and not handle.is_released:
                handle.release_sync()
            return OrderBookUpdateOutcome(
                instrument_id=self.instrument_id,
                updated=False,
                needs_resync=False,
                sync_status=self.sync_status,
                reason=f"Ignored: generation {self.sync_generation} already invalidated by buffer overflow",
            )

        # Check buffer capacity limits (item count or byte limit)
        eff_bytes = est_bytes if est_bytes > 0 else (
            handle.reserved_bytes if (handle is not None and hasattr(handle, "reserved_bytes")) else 256
        )
        if (
            len(self._pre_snapshot_buffer) >= self.max_buffer_events
            or (self.buffered_bytes + eff_bytes) > self.max_buffer_bytes
        ):
            self.buffer_overflowed = True
            if handle is not None and hasattr(handle, "is_released") and not handle.is_released:
                handle.release_sync()
            self.clear_buffer()
            self.mark_stale(
                f"Pre-snapshot buffer overflowed limit ({self.max_buffer_events} events or {self.max_buffer_bytes} bytes); generation {self.sync_generation} invalidated",
                status="STALE",
            )
            self.integrity_status = "DEGRADED_LOCAL_OVERFLOW"
            return OrderBookUpdateOutcome(
                instrument_id=self.instrument_id,
                updated=False,
                needs_resync=True,
                sync_status=self.sync_status,
                reason=self.sync_reason,
            )

        inner = _unwrap_coindcx_depth_payload(payload) if isinstance(payload, dict) and "data" in payload else payload
        if not isinstance(inner, dict):
            if handle is not None and hasattr(handle, "is_released") and not handle.is_released:
                handle.release_sync()
            return OrderBookUpdateOutcome(
                instrument_id=self.instrument_id,
                sync_status=self.sync_status,
            )

        raw_u = inner.get("vs") if inner.get("vs") is not None else inner.get("u")
        raw_first_u = inner.get("first_u") if inner.get("first_u") is not None else inner.get("U")
        raw_pu = inner.get("pu")

        try:
            u_val = int(raw_u) if raw_u is not None else 0
        except (ValueError, TypeError):
            u_val = 0
        try:
            first_u_val = int(raw_first_u) if raw_first_u is not None else None
        except (ValueError, TypeError):
            first_u_val = None
        try:
            pu_val = int(raw_pu) if raw_pu is not None else None
        except (ValueError, TypeError):
            pu_val = None

        bids_entries = _extract_side_updates(inner.get("bids"))
        asks_entries = _extract_side_updates(inner.get("asks"))

        ev = BufferedDepthEvent(
            event_name=event_name,
            payload=inner,
            recv_ms=recv_ms,
            generation=self.sync_generation,
            first_u=first_u_val,
            u=u_val,
            pu=pu_val,
            bids=bids_entries,
            asks=asks_entries,
            handle=handle,
            est_bytes=eff_bytes,
        )
        self._pre_snapshot_buffer.append(ev)
        self.buffered_bytes += eff_bytes

        return OrderBookUpdateOutcome(
            instrument_id=self.instrument_id,
            updated=False,
            needs_resync=False,
            sync_status=self.sync_status,
            reason=f"Buffered event u={u_val} for generation {self.sync_generation}",
        )

    def apply_snapshot_and_replay(
        self,
        *,
        bids: list[tuple[float, float]],
        asks: list[tuple[float, float]],
        vs: int,
        ts_ms: int,
        generation: int,
        now_ms: int | None = None,
    ) -> OrderBookUpdateOutcome:
        """Atomically validate, apply REST snapshot and replay pre-snapshot buffered sequence."""
        recv = now_ms if now_ms is not None else int(time.time() * 1000)

        # 1. Generation validation
        if generation != self.sync_generation:
            return OrderBookUpdateOutcome(
                instrument_id=self.instrument_id,
                updated=False,
                needs_resync=False,
                sync_status=self.sync_status,
                reason=f"Rejected snapshot from obsolete generation {generation} (active is {self.sync_generation})",
            )

        if self.buffer_overflowed:
            self.clear_buffer()
            return OrderBookUpdateOutcome(
                instrument_id=self.instrument_id,
                updated=False,
                needs_resync=True,
                sync_status=self.sync_status,
                reason=f"Rejected snapshot: generation {self.sync_generation} was invalidated by buffer overflow",
            )

        if not bids and not asks:
            self.clear_buffer()
            self.mark_stale("Provider returned empty order-book snapshot")
            return OrderBookUpdateOutcome(
                instrument_id=self.instrument_id,
                updated=False,
                needs_resync=True,
                sync_status=self.sync_status,
                reason=self.sync_reason,
            )

        next_bids = {p: q for p, q in bids if q > 0}
        next_asks = {p: q for p, q in asks if q > 0}
        if next_bids and next_asks and max(next_bids.keys()) >= min(next_asks.keys()):
            self.clear_buffer()
            self.mark_stale("Crossed REST snapshot detected (bestBid >= bestAsk)")
            return OrderBookUpdateOutcome(
                instrument_id=self.instrument_id,
                updated=False,
                needs_resync=True,
                sync_status=self.sync_status,
                reason=self.sync_reason,
            )

        # 2. Protocol-specific sequence replay
        if self.provider == "BINANCE" and self.product_type == "SPOT":
            # Binance Spot Protocol:
            # Rule 5: If snapshot lastUpdateId < first buffered event's U, obtain a new snapshot.
            if self._pre_snapshot_buffer:
                first_ev = self._pre_snapshot_buffer[0]
                if first_ev.first_u is not None and vs < first_ev.first_u:
                    self.clear_buffer()
                    self.mark_stale(
                        f"Binance Spot snapshot lastUpdateId={vs} < first buffered U={first_ev.first_u}; obtaining new snapshot",
                        status="STALE",
                    )
                    return OrderBookUpdateOutcome(
                        instrument_id=self.instrument_id,
                        updated=False,
                        needs_resync=True,
                        sync_status=self.sync_status,
                        reason=self.sync_reason,
                    )

            # Rule 6: Discard buffered events whose u <= snapshot.lastUpdateId
            valid_events: list[BufferedDepthEvent] = []
            for ev in self._pre_snapshot_buffer:
                if ev.u <= vs:
                    if ev.handle is not None and hasattr(ev.handle, "is_released") and not ev.handle.is_released:
                        ev.handle.release_sync()
                else:
                    valid_events.append(ev)

            # Rule 7: The first applied event must cover the snapshot update ID: U <= lastUpdateId <= u
            if valid_events:
                first_remaining = valid_events[0]
                if (
                    first_remaining.first_u is None
                    or not (first_remaining.first_u <= vs <= first_remaining.u)
                ):
                    for ev in valid_events:
                        if ev.handle is not None and hasattr(ev.handle, "is_released") and not ev.handle.is_released:
                            ev.handle.release_sync()
                    self._pre_snapshot_buffer.clear()
                    self.buffered_bytes = 0
                    self.gap_resync_count += 1
                    self.mark_stale(
                        f"First buffered Binance Spot event did not cover snapshot lastUpdateId={vs} (got U={first_remaining.first_u}, u={first_remaining.u})",
                        status="STALE",
                    )
                    self.integrity_status = "DEGRADED_SEQUENCE_GAP"
                    return OrderBookUpdateOutcome(
                        instrument_id=self.instrument_id,
                        updated=False,
                        needs_resync=True,
                        sync_status=self.sync_status,
                        reason=self.sync_reason,
                    )

            # Baseline snapshot commit
            self.bids = next_bids
            self.asks = next_asks
            self.last_vs = vs
            self.last_snapshot_last_update_id = vs
            self.exchange_ts_ms = ts_ms
            self.last_updated_ms = recv
            self.snapshot_count += 1

            # Rule 8: Apply valid buffered events in stream order
            for ev in valid_events:
                if ev.u <= self.last_vs:
                    if ev.handle is not None and hasattr(ev.handle, "is_released") and not ev.handle.is_released:
                        ev.handle.release_sync()
                    continue

                if ev.first_u is not None and ev.first_u > self.last_vs + 1:
                    for rem_ev in valid_events:
                        if rem_ev.handle is not None and hasattr(rem_ev.handle, "is_released") and not rem_ev.handle.is_released:
                            rem_ev.handle.release_sync()
                    self._pre_snapshot_buffer.clear()
                    self.buffered_bytes = 0
                    self.gap_resync_count += 1
                    self.mark_stale(
                        f"Sequence gap during Binance Spot buffer replay: U={ev.first_u} > {self.last_vs + 1}",
                        status="STALE",
                    )
                    self.integrity_status = "DEGRADED_SEQUENCE_GAP"
                    return OrderBookUpdateOutcome(
                        instrument_id=self.instrument_id,
                        updated=False,
                        needs_resync=True,
                        sync_status=self.sync_status,
                        reason=self.sync_reason,
                    )

                for p, q in ev.bids:
                    if q <= 0:
                        self.bids.pop(p, None)
                    else:
                        self.bids[p] = q
                for p, q in ev.asks:
                    if q <= 0:
                        self.asks.pop(p, None)
                    else:
                        self.asks[p] = q

                self.last_vs = ev.u
                self.last_accepted_u = ev.u
                self.last_accepted_first_u = ev.first_u
                self.update_count += 1
                if ev.handle is not None and hasattr(ev.handle, "is_released") and not ev.handle.is_released:
                    ev.handle.release_sync()

        elif self.provider == "BINANCE" and self.product_type == "FUTURES":
            # Binance USD-M Futures Protocol:
            # Rule 4: Drop events where u < snapshot.lastUpdateId
            valid_events = []
            for ev in self._pre_snapshot_buffer:
                if ev.u < vs:
                    if ev.handle is not None and hasattr(ev.handle, "is_released") and not ev.handle.is_released:
                        ev.handle.release_sync()
                else:
                    valid_events.append(ev)

            # Rule 5: The first processed event must satisfy: U <= snapshot.lastUpdateId <= u
            if valid_events:
                first_ev = valid_events[0]
                if (
                    first_ev.first_u is None
                    or not (first_ev.first_u <= vs <= first_ev.u)
                ):
                    for ev in valid_events:
                        if ev.handle is not None and hasattr(ev.handle, "is_released") and not ev.handle.is_released:
                            ev.handle.release_sync()
                    self._pre_snapshot_buffer.clear()
                    self.buffered_bytes = 0
                    self.gap_resync_count += 1
                    self.mark_stale(
                        f"First buffered Binance Futures event did not satisfy U <= {vs} <= u (got U={first_ev.first_u}, u={first_ev.u})",
                        status="STALE",
                    )
                    self.integrity_status = "DEGRADED_SEQUENCE_GAP"
                    return OrderBookUpdateOutcome(
                        instrument_id=self.instrument_id,
                        updated=False,
                        needs_resync=True,
                        sync_status=self.sync_status,
                        reason=self.sync_reason,
                    )

            # Baseline snapshot commit
            self.bids = next_bids
            self.asks = next_asks
            self.last_vs = vs
            self.last_snapshot_last_update_id = vs
            self.exchange_ts_ms = ts_ms
            self.last_updated_ms = recv
            self.snapshot_count += 1

            # Rule 6 & 7: Apply first event and then require pu == previous_event.u
            is_first = True
            for ev in valid_events:
                if ev.u <= self.last_vs and not is_first:
                    if ev.handle is not None and hasattr(ev.handle, "is_released") and not ev.handle.is_released:
                        ev.handle.release_sync()
                    continue

                if is_first:
                    is_first = False
                else:
                    if ev.pu is None or ev.pu != self.last_vs:
                        for rem_ev in valid_events:
                            if rem_ev.handle is not None and hasattr(rem_ev.handle, "is_released") and not rem_ev.handle.is_released:
                                rem_ev.handle.release_sync()
                        self._pre_snapshot_buffer.clear()
                        self.buffered_bytes = 0
                        self.gap_resync_count += 1
                        self.mark_stale(
                            f"Continuity failure during Binance Futures buffer replay: pu={ev.pu} != last_u={self.last_vs}",
                            status="STALE",
                        )
                        self.integrity_status = "DEGRADED_SEQUENCE_GAP"
                        return OrderBookUpdateOutcome(
                            instrument_id=self.instrument_id,
                            updated=False,
                            needs_resync=True,
                            sync_status=self.sync_status,
                            reason=self.sync_reason,
                        )

                for p, q in ev.bids:
                    if q <= 0:
                        self.bids.pop(p, None)
                    else:
                        self.bids[p] = q
                for p, q in ev.asks:
                    if q <= 0:
                        self.asks.pop(p, None)
                    else:
                        self.asks[p] = q

                self.last_vs = ev.u
                self.last_accepted_u = ev.u
                self.last_accepted_first_u = ev.first_u
                self.last_accepted_pu = ev.pu
                self.update_count += 1
                if ev.handle is not None and hasattr(ev.handle, "is_released") and not ev.handle.is_released:
                    ev.handle.release_sync()

        else:
            # CoinDCX / Generic provider snapshot commit + buffer replay
            self.bids = next_bids
            self.asks = next_asks
            self.last_vs = vs
            self.last_snapshot_last_update_id = vs
            self.exchange_ts_ms = ts_ms
            self.last_updated_ms = recv
            self.snapshot_count += 1
            for ev in self._pre_snapshot_buffer:
                if ev.u > self.last_vs:
                    for p, q in ev.bids:
                        if q <= 0:
                            self.bids.pop(p, None)
                        else:
                            self.bids[p] = q
                    for p, q in ev.asks:
                        if q <= 0:
                            self.asks.pop(p, None)
                        else:
                            self.asks[p] = q
                    self.last_vs = ev.u
                if ev.handle is not None and hasattr(ev.handle, "is_released") and not ev.handle.is_released:
                    ev.handle.release_sync()

        # Check crossed book invariants post-replay
        if self._is_crossed():
            self.clear_buffer()
            self.gap_resync_count += 1
            self.mark_stale("Crossed order book detected after snapshot/buffer replay", status="STALE")
            return OrderBookUpdateOutcome(
                instrument_id=self.instrument_id,
                updated=False,
                needs_resync=True,
                sync_status=self.sync_status,
                reason=self.sync_reason,
            )

        self._trim_tail_levels()
        self._pre_snapshot_buffer.clear()
        self.buffered_bytes = 0
        self.is_buffering = False
        self.sync_status = "SYNCHRONIZED"
        self.sync_reason = None
        self.integrity_status = "HEALTHY"
        self.last_sync_time_ms = recv
        self.resync_retry_count = 0
        self.invalidate_view_cache()
        return OrderBookUpdateOutcome(
            instrument_id=self.instrument_id,
            updated=True,
            needs_resync=False,
            sync_status=self.sync_status,
        )

    def apply_rest_snapshot(
        self,
        *,
        bids: list[tuple[float, float]],
        asks: list[tuple[float, float]],
        vs: int,
        ts_ms: int,
        now_ms: int | None = None,
    ) -> OrderBookUpdateOutcome:
        recv = now_ms if now_ms is not None else int(time.time() * 1000)

        # If there are pre-snapshot buffered events, route through generation-safe replay
        if self._pre_snapshot_buffer:
            return self.apply_snapshot_and_replay(
                bids=bids,
                asks=asks,
                vs=vs,
                ts_ms=ts_ms,
                generation=self.sync_generation,
                now_ms=recv,
            )

        if not bids and not asks:
            self.mark_stale("Provider returned empty order-book snapshot")
            return OrderBookUpdateOutcome(
                instrument_id=self.instrument_id,
                updated=False,
                needs_resync=True,
                sync_status=self.sync_status,
                reason=self.sync_reason,
            )

        if (
            self.last_vs is not None
            and vs > 0
            and vs < self.last_vs
            and self.sync_status == "SYNCHRONIZED"
        ):
            return OrderBookUpdateOutcome(
                instrument_id=self.instrument_id,
                updated=False,
                needs_resync=False,
                sync_status=self.sync_status,
            )

        next_bids = {p: q for p, q in bids if q > 0}
        next_asks = {p: q for p, q in asks if q > 0}
        if next_bids and next_asks and max(next_bids.keys()) >= min(next_asks.keys()):
            self.mark_stale("Crossed REST snapshot detected (bestBid >= bestAsk)")
            return OrderBookUpdateOutcome(
                instrument_id=self.instrument_id,
                updated=False,
                needs_resync=True,
                sync_status=self.sync_status,
                reason=self.sync_reason,
            )

        self.bids = next_bids
        self.asks = next_asks
        self._trim_tail_levels()
        self.last_vs = vs if vs > 0 else self.last_vs
        self.last_accepted_u = self.last_vs
        self.last_snapshot_last_update_id = vs
        self.exchange_ts_ms = ts_ms
        self.last_updated_ms = recv
        self.snapshot_count += 1
        self.is_buffering = False
        self.sync_status = "SYNCHRONIZED"
        self.sync_reason = None
        self.integrity_status = "HEALTHY"
        self.last_sync_time_ms = recv
        return OrderBookUpdateOutcome(
            instrument_id=self.instrument_id,
            updated=True,
            needs_resync=False,
            sync_status=self.sync_status,
        )

    def apply_ws_event(
        self,
        *,
        event_name: str,
        payload: Any,
        recv_ms: int | None = None,
        handle: Any | None = None,
        est_bytes: int = 0,
    ) -> OrderBookUpdateOutcome:
        now_ms = recv_ms if recv_ms is not None else int(time.time() * 1000)

        # 1. If currently in buffering mode, buffer the event directly
        if self.is_buffering:
            return self.buffer_event(
                event_name=event_name,
                payload=payload,
                recv_ms=now_ms,
                handle=handle,
                est_bytes=est_bytes,
            )

        # 2. If Binance book is uninitialized or resyncing and buffering hasn't started, start buffering
        if self.provider == "BINANCE" and self.sync_status in ("UNINITIALIZED", "RESYNCING"):
            self.start_snapshot_sync()
            self.buffer_event(
                event_name=event_name,
                payload=payload,
                recv_ms=now_ms,
                handle=handle,
                est_bytes=est_bytes,
            )
            return OrderBookUpdateOutcome(
                instrument_id=self.instrument_id,
                updated=False,
                needs_resync=True,
                sync_status=self.sync_status,
                reason="Event buffered; awaiting initial snapshot",
            )

        inner = _unwrap_coindcx_depth_payload(payload)
        if inner is None:
            if handle is not None and hasattr(handle, "is_released") and not handle.is_released:
                handle.release_sync()
            return OrderBookUpdateOutcome(
                instrument_id=self.instrument_id,
                sync_status=self.sync_status,
            )
        if not _check_product_flag_match(self.product_type, inner):
            if handle is not None and hasattr(handle, "is_released") and not handle.is_released:
                handle.release_sync()
            return OrderBookUpdateOutcome(
                instrument_id=self.instrument_id,
                sync_status=self.sync_status,
                reason="Rejected cross-product depth frame",
            )

        raw_vs = inner.get("vs") if inner.get("vs") is not None else inner.get("u")
        try:
            incoming_vs = int(raw_vs) if raw_vs is not None else None
        except (TypeError, ValueError):
            incoming_vs = None

        raw_ts = inner.get("ts") or inner.get("timestamp") or inner.get("E")
        ts_ms = normalize_timestamp_ms(raw_ts) if raw_ts is not None else now_ms

        bids_entries = _extract_side_updates(inner.get("bids"))
        asks_entries = _extract_side_updates(inner.get("asks"))

        if event_name == "depth-snapshot":
            if (
                incoming_vs is not None
                and self.last_vs is not None
                and incoming_vs < self.last_vs
                and self.sync_status == "SYNCHRONIZED"
            ):
                if handle is not None and hasattr(handle, "is_released") and not handle.is_released:
                    handle.release_sync()
                return OrderBookUpdateOutcome(
                    instrument_id=self.instrument_id,
                    sync_status=self.sync_status,
                )
            next_bids = {p: q for p, q in bids_entries if q > 0}
            next_asks = {p: q for p, q in asks_entries if q > 0}
            if next_bids and next_asks and max(next_bids.keys()) >= min(next_asks.keys()):
                if handle is not None and hasattr(handle, "is_released") and not handle.is_released:
                    handle.release_sync()
                self.mark_stale("Crossed WS depth-snapshot detected (bestBid >= bestAsk)")
                return OrderBookUpdateOutcome(
                    instrument_id=self.instrument_id,
                    updated=False,
                    needs_resync=True,
                    sync_status=self.sync_status,
                    reason=self.sync_reason,
                )
            self.bids = next_bids
            self.asks = next_asks
            self._trim_tail_levels()
            if incoming_vs is not None:
                self.last_vs = incoming_vs
                self.last_accepted_u = incoming_vs
            self.exchange_ts_ms = ts_ms
            self.last_updated_ms = now_ms
            self.snapshot_count += 1
            self.sync_status = "SYNCHRONIZED"
            self.sync_reason = None
            self.integrity_status = "HEALTHY"
            if handle is not None and hasattr(handle, "is_released") and not handle.is_released:
                handle.release_sync()
            return OrderBookUpdateOutcome(
                instrument_id=self.instrument_id,
                updated=True,
                needs_resync=False,
                sync_status=self.sync_status,
            )

        if event_name != "depth-update":
            if handle is not None and hasattr(handle, "is_released") and not handle.is_released:
                handle.release_sync()
            return OrderBookUpdateOutcome(
                instrument_id=self.instrument_id,
                sync_status=self.sync_status,
            )

        # Incremental delta requires a valid baseline snapshot (`last_vs`)
        if self.last_vs is None or self.sync_status == "UNINITIALIZED":
            if handle is not None and hasattr(handle, "is_released") and not handle.is_released:
                handle.release_sync()
            return OrderBookUpdateOutcome(
                instrument_id=self.instrument_id,
                updated=False,
                needs_resync=True,
                sync_status=self.sync_status,
                reason="Incremental update arrived before initial snapshot",
            )

        first_u = inner.get("first_u") if inner.get("first_u") is not None else inner.get("U")
        pu = inner.get("pu")

        # 3. Protocol-specific sequence continuity validation
        if self.provider == "BINANCE":
            if self.product_type == "SPOT":
                # BIN-03 Binance Spot Protocol:
                # - If u <= local_update_id, ignore as stale / already applied.
                if incoming_vs is not None and incoming_vs <= self.last_vs:
                    if handle is not None and hasattr(handle, "is_released") and not handle.is_released:
                        handle.release_sync()
                    return OrderBookUpdateOutcome(
                        instrument_id=self.instrument_id,
                        updated=False,
                        needs_resync=False,
                        sync_status=self.sync_status,
                    )
                # - If U > local_update_id + 1, sequence gap exists!
                if first_u is not None and int(first_u) > self.last_vs + 1:
                    self.gap_resync_count += 1
                    self.mark_stale(
                        f"Binance Spot orderbook sequence gap (expected U <= {self.last_vs + 1}, got U={first_u}, u={incoming_vs})",
                        status="STALE",
                    )
                    self.integrity_status = "DEGRADED_SEQUENCE_GAP"
                    if handle is not None and hasattr(handle, "is_released") and not handle.is_released:
                        handle.release_sync()
                    return OrderBookUpdateOutcome(
                        instrument_id=self.instrument_id,
                        updated=False,
                        needs_resync=True,
                        sync_status=self.sync_status,
                        reason=self.sync_reason,
                    )
                # - Valid advance: U <= local_update_id + 1 and u > local_update_id.
                # (Overlapping update ranges are valid and accepted).

            elif self.product_type == "FUTURES":
                # BIN-03 Binance USD-M Futures Protocol:
                # - If u <= local_update_id, ignore as stale / already applied.
                if incoming_vs is not None and incoming_vs <= self.last_vs:
                    if handle is not None and hasattr(handle, "is_released") and not handle.is_released:
                        handle.release_sync()
                    return OrderBookUpdateOutcome(
                        instrument_id=self.instrument_id,
                        updated=False,
                        needs_resync=False,
                        sync_status=self.sync_status,
                    )
                # - First WS event after a REST snapshot may bridge snapshot.lastUpdateId via U <= lastUpdateId <= u
                #   (because snapshot.lastUpdateId is inside [U, u], whereas pu is the previous WS u).
                # - Any subsequent WS event MUST satisfy strict continuity: pu == previous accepted u.
                is_snapshot_bridge = (
                    self.last_snapshot_last_update_id is not None
                    and self.last_vs == self.last_snapshot_last_update_id
                    and first_u is not None
                    and incoming_vs is not None
                    and int(first_u) <= self.last_vs <= int(incoming_vs)
                )
                if not is_snapshot_bridge and (pu is None or int(pu) != self.last_vs):
                    self.gap_resync_count += 1
                    self.mark_stale(
                        f"Binance Futures orderbook continuity gap (expected pu={self.last_vs}, got pu={pu}, U={first_u}, u={incoming_vs})",
                        status="STALE",
                    )
                    self.integrity_status = "DEGRADED_SEQUENCE_GAP"
                    if handle is not None and hasattr(handle, "is_released") and not handle.is_released:
                        handle.release_sync()
                    return OrderBookUpdateOutcome(
                        instrument_id=self.instrument_id,
                        updated=False,
                        needs_resync=True,
                        sync_status=self.sync_status,
                        reason=self.sync_reason,
                    )
                # - Valid advance: pu == local_update_id and u > local_update_id.
        else:
            # CoinDCX / Generic monotonic vs sequence
            if incoming_vs is not None:
                if incoming_vs <= self.last_vs:
                    if handle is not None and hasattr(handle, "is_released") and not handle.is_released:
                        handle.release_sync()
                    return OrderBookUpdateOutcome(
                        instrument_id=self.instrument_id,
                        updated=False,
                        needs_resync=False,
                        sync_status=self.sync_status,
                    )
                if incoming_vs > self.last_vs + 1:
                    self.gap_resync_count += 1
                    self.mark_stale(
                        f"Order-book sequence gap detected (expected {self.last_vs + 1}, got {incoming_vs})"
                    )
                    if handle is not None and hasattr(handle, "is_released") and not handle.is_released:
                        handle.release_sync()
                    return OrderBookUpdateOutcome(
                        instrument_id=self.instrument_id,
                        updated=False,
                        needs_resync=True,
                        sync_status=self.sync_status,
                        reason=self.sync_reason,
                    )

        # Apply incremental deltas
        for p, q in bids_entries:
            if q <= 0:
                self.bids.pop(p, None)
            else:
                self.bids[p] = q
        for p, q in asks_entries:
            if q <= 0:
                self.asks.pop(p, None)
            else:
                self.asks[p] = q

        self._trim_tail_levels()
        if incoming_vs is not None:
            self.last_vs = incoming_vs
            self.last_accepted_u = incoming_vs
        if first_u is not None:
            self.last_accepted_first_u = int(first_u)
        if pu is not None:
            self.last_accepted_pu = int(pu)
        self.exchange_ts_ms = ts_ms
        self.last_updated_ms = now_ms
        self.update_count += 1

        if handle is not None and hasattr(handle, "is_released") and not handle.is_released:
            handle.release_sync()

        if self._is_crossed():
            self.gap_resync_count += 1
            self.mark_stale("Crossed order book detected after incremental update")
            return OrderBookUpdateOutcome(
                instrument_id=self.instrument_id,
                updated=True,
                needs_resync=True,
                sync_status=self.sync_status,
                reason=self.sync_reason,
            )

        self.sync_status = "SYNCHRONIZED"
        self.sync_reason = None
        self.integrity_status = "HEALTHY"
        self.invalidate_view_cache()
        return OrderBookUpdateOutcome(
            instrument_id=self.instrument_id,
            updated=True,
            needs_resync=False,
            sync_status=self.sync_status,
        )

    def to_view(
        self,
        *,
        depth: int = 50,
        aggregation_step: float = 0.0,
        stale_timeout_ms: int | None = None,
        now_ms: int | None = None,
    ) -> dict[str, Any]:
        curr_ms = now_ms if now_ms is not None else int(time.time() * 1000)
        eff_depth = max(1, min(1000, int(depth)))
        eff_stale_ms = stale_timeout_ms if stale_timeout_ms is not None else self.stale_timeout_ms
        agg = float(aggregation_step) if math.isfinite(aggregation_step) and aggregation_step > 0 else 0.0

        effective_status = self.sync_status
        effective_reason = self.sync_reason
        if (
            effective_status == "SYNCHRONIZED"
            and self.last_updated_ms is not None
            and (curr_ms - self.last_updated_ms) > eff_stale_ms
        ):
            effective_status = "STALE"
            effective_reason = f"Order book stale (no depth update for {curr_ms - self.last_updated_ms}ms)"

        if (
            self._cached_view is not None
            and self._cached_view_version == self._dirty_version
            and self._cached_view_depth == eff_depth
            and self._cached_view_agg == agg
            and self._cached_view_status == effective_status
        ):
            return self._cached_view

        if agg > 0:
            agg_bids: dict[float, float] = {}
            for p, q in self.bids.items():
                bp = _snap_price_bucket(p, agg, ROUND_FLOOR)
                agg_bids[bp] = round(agg_bids.get(bp, 0.0) + q, 10)
            agg_asks: dict[float, float] = {}
            for p, q in self.asks.items():
                ap = _snap_price_bucket(p, agg, ROUND_CEILING)
                agg_asks[ap] = round(agg_asks.get(ap, 0.0) + q, 10)
            bid_pairs = sorted(agg_bids.items(), key=lambda x: x[0], reverse=True)[:eff_depth]
            ask_pairs = sorted(agg_asks.items(), key=lambda x: x[0])[:eff_depth]
        else:
            if eff_depth < len(self.bids) and len(self.bids) > 200:
                bid_pairs = heapq.nlargest(eff_depth, self.bids.items(), key=lambda x: x[0])
            else:
                bid_pairs = sorted(self.bids.items(), key=lambda x: x[0], reverse=True)[:eff_depth]
            if eff_depth < len(self.asks) and len(self.asks) > 200:
                ask_pairs = heapq.nsmallest(eff_depth, self.asks.items(), key=lambda x: x[0])
            else:
                ask_pairs = sorted(self.asks.items(), key=lambda x: x[0])[:eff_depth]

        bids_out: list[dict[str, float]] = []
        cum_bid = 0.0
        for p, q in bid_pairs:
            cum_bid += q
            bids_out.append({"price": p, "quantity": q, "total": round(cum_bid, 10)})
        cum_bid = round(cum_bid, 10)

        asks_out: list[dict[str, float]] = []
        cum_ask = 0.0
        for p, q in ask_pairs:
            cum_ask += q
            asks_out.append({"price": p, "quantity": q, "total": round(cum_ask, 10)})
        cum_ask = round(cum_ask, 10)

        best_bid = bids_out[0]["price"] if bids_out else None
        best_ask = asks_out[0]["price"] if asks_out else None
        spread = (
            round(best_ask - best_bid, 10)
            if best_bid is not None and best_ask is not None
            else None
        )
        midpoint = (
            round((best_bid + best_ask) * 0.5, 10)
            if best_bid is not None and best_ask is not None
            else None
        )
        spread_pct = (
            round((spread / midpoint) * 100.0, 6)
            if spread is not None and midpoint and midpoint > 0
            else None
        )

        effective_integrity = (
            self.integrity_status
            if effective_status == "SYNCHRONIZED"
            else (
                "DEGRADED_LOCAL_OVERFLOW"
                if self.integrity_status == "DEGRADED_LOCAL_OVERFLOW"
                else (
                    "DEGRADED_SEQUENCE_GAP"
                    if self.gap_resync_count > 0
                    else "DEGRADED"
                )
            )
        )

        view = {
            "instrumentId": self.instrument_id,
            "symbol": self.symbol,
            "provider": self.provider,
            "productType": self.product_type,
            "tickSize": self.tick_size,
            "status": effective_status,
            "statusReason": effective_reason,
            "sequence": self.last_vs,
            "exchangeTimestampMs": self.exchange_ts_ms,
            "updatedAtMs": self.last_updated_ms,
            "requestedDepth": eff_depth,
            "supportedMaxDepth": self.supported_max_depth,
            "aggregationStep": agg,
            "rawBidCount": len(self.bids),
            "rawAskCount": len(self.asks),
            "bestBid": best_bid,
            "bestAsk": best_ask,
            "spread": spread,
            "spreadPct": spread_pct,
            "midpoint": midpoint,
            "totalBidQty": cum_bid,
            "totalAskQty": cum_ask,
            "bids": bids_out,
            "asks": asks_out,
            "syncGeneration": self.sync_generation,
            "lastAcceptedU": self.last_accepted_u if self.last_accepted_u is not None else self.last_vs,
            "lastAcceptedFirstU": self.last_accepted_first_u,
            "lastAcceptedPu": self.last_accepted_pu,
            "lastSnapshotLastUpdateId": self.last_snapshot_last_update_id,
            "lastSyncTimeMs": self.last_sync_time_ms,
            "resyncRetryCount": self.resync_retry_count,
            "bufferedEventsCount": len(self._pre_snapshot_buffer),
            "integrityStatus": effective_integrity,
            "metrics": {
                "snapshotCount": self.snapshot_count,
                "updateCount": self.update_count,
                "gapResyncCount": self.gap_resync_count,
                "staleEventsCount": self.stale_events_count,
                "syncGeneration": self.sync_generation,
                "resyncRetryCount": self.resync_retry_count,
                "bufferedEventsCount": len(self._pre_snapshot_buffer),
            },
        }
        self._cached_view = view
        self._cached_view_version = self._dirty_version
        self._cached_view_depth = eff_depth
        self._cached_view_agg = agg
        self._cached_view_status = effective_status
        return view


class OrderBookEngine:
    """Manages isolated per-instrument Live Order Books with strict Spot/Futures separation."""

    def __init__(
        self,
        *,
        max_books: int = 32,
        stale_timeout_ms: int = DEFAULT_ORDERBOOK_STALE_TIMEOUT_MS,
    ) -> None:
        self.max_books = max(4, max_books)
        self.stale_timeout_ms = max(1_000, stale_timeout_ms)
        self._books: OrderedDict[str, InstrumentOrderBook] = OrderedDict()

    def ensure_book(
        self,
        *,
        instrument_id: str,
        symbol: str,
        provider: str,
        product_type: ProductTypeLiteral,
        provider_pair: str,
        tick_size: float,
    ) -> InstrumentOrderBook:
        key = instrument_id.strip().upper()
        book = self._books.get(key)
        if book is not None:
            self._books.move_to_end(key)
            return book

        if len(self._books) >= self.max_books:
            _, evicted_book = self._books.popitem(last=False)
            evicted_book.clear_buffer()

        book = InstrumentOrderBook(
            instrument_id=key,
            symbol=symbol.strip().upper(),
            provider=provider,
            product_type=product_type,
            provider_pair=provider_pair.strip(),
            tick_size=tick_size if math.isfinite(tick_size) and tick_size > 0 else 0.01,
            stale_timeout_ms=self.stale_timeout_ms,
        )
        self._books[key] = book
        return book

    def get_book(self, instrument_id: str) -> InstrumentOrderBook | None:
        return self._books.get(instrument_id.strip().upper())

    def get_book_by_symbol(
        self,
        symbol: str,
        provider: str | None = None,
        product_type: ProductTypeLiteral | None = None,
    ) -> InstrumentOrderBook | None:
        """Find an orderbook by symbol with strict provider and product_type disambiguation."""
        clean_sym = symbol.strip().upper()
        clean_prov = provider.strip().upper() if provider else None
        clean_prod = product_type.strip().upper() if product_type else None

        candidates = [
            b for b in self._books.values()
            if b.symbol == clean_sym
        ]
        if clean_prov:
            candidates = [b for b in candidates if b.provider.upper() == clean_prov]
        if clean_prod:
            candidates = [b for b in candidates if b.product_type.upper() == clean_prod]

        if len(candidates) == 1:
            return candidates[0]
        # Ambiguous across providers/products or not found: return None
        return None

    def remove_book(self, instrument_id: str) -> None:
        book = self._books.pop(instrument_id.strip().upper(), None)
        if book is not None:
            book.clear_buffer()

    def start_snapshot_sync(self, instrument_id: str) -> int:
        book = self.get_book(instrument_id)
        if book is None:
            return 0
        return book.start_snapshot_sync()

    def buffer_ws_event(
        self,
        *,
        instrument_id: str,
        event_name: str,
        payload: Any,
        recv_ms: int,
        handle: Any | None = None,
        est_bytes: int = 0,
    ) -> OrderBookUpdateOutcome:
        book = self.get_book(instrument_id)
        if book is None:
            if handle is not None and hasattr(handle, "is_released") and not handle.is_released:
                handle.release_sync()
            return OrderBookUpdateOutcome(
                instrument_id=instrument_id,
                sync_status="UNINITIALIZED",
                reason="Book not registered",
            )
        return book.buffer_event(
            event_name=event_name,
            payload=payload,
            recv_ms=recv_ms,
            handle=handle,
            est_bytes=est_bytes,
        )

    def apply_snapshot_and_replay(
        self,
        *,
        instrument_id: str,
        symbol: str,
        provider: str,
        product_type: ProductTypeLiteral,
        provider_pair: str,
        tick_size: float,
        bids: list[tuple[float, float]],
        asks: list[tuple[float, float]],
        vs: int,
        ts_ms: int,
        generation: int,
        now_ms: int | None = None,
    ) -> OrderBookUpdateOutcome:
        book = self.ensure_book(
            instrument_id=instrument_id,
            symbol=symbol,
            provider=provider,
            product_type=product_type,
            provider_pair=provider_pair,
            tick_size=tick_size,
        )
        return book.apply_snapshot_and_replay(
            bids=bids,
            asks=asks,
            vs=vs,
            ts_ms=ts_ms,
            generation=generation,
            now_ms=now_ms,
        )

    def mark_product_stale(
        self,
        product_type: ProductTypeLiteral,
        reason: str,
        *,
        status: OrderBookSyncStatus = "STALE",
    ) -> list[str]:
        affected: list[str] = []
        for key, book in self._books.items():
            if book.product_type == product_type:
                book.mark_stale(reason, status=status)
                affected.append(key)
        return affected

    def apply_rest_snapshot(
        self,
        *,
        instrument_id: str,
        symbol: str,
        provider: str,
        product_type: ProductTypeLiteral,
        provider_pair: str,
        tick_size: float,
        bids: list[tuple[float, float]],
        asks: list[tuple[float, float]],
        vs: int,
        ts_ms: int,
        now_ms: int | None = None,
    ) -> OrderBookUpdateOutcome:
        book = self.ensure_book(
            instrument_id=instrument_id,
            symbol=symbol,
            provider=provider,
            product_type=product_type,
            provider_pair=provider_pair,
            tick_size=tick_size,
        )
        return book.apply_rest_snapshot(bids=bids, asks=asks, vs=vs, ts_ms=ts_ms, now_ms=now_ms)

    def apply_ws_event(
        self,
        *,
        instrument_id: str,
        event_name: str,
        payload: Any,
        recv_ms: int | None = None,
        handle: Any | None = None,
        est_bytes: int = 0,
    ) -> OrderBookUpdateOutcome:
        book = self.get_book(instrument_id)
        if book is None:
            return OrderBookUpdateOutcome(
                instrument_id=instrument_id,
                sync_status="UNINITIALIZED",
                reason="Book not registered",
            )
        return book.apply_ws_event(
            event_name=event_name,
            payload=payload,
            recv_ms=recv_ms,
            handle=handle,
            est_bytes=est_bytes,
        )


def classify_trade_aggressor(is_buyer_maker: bool | None) -> Literal["BUY", "SELL", "UNCLASSIFIED"]:
    if is_buyer_maker is False:
        return "BUY"
    if is_buyer_maker is True:
        return "SELL"
    return "UNCLASSIFIED"


def format_time_sales_record(trade: NormalizedTradeEvent, *, source: str = "LIVE_WS") -> dict[str, Any]:
    return {
        "tradeId": trade.trade_id,
        "hasExplicitTradeId": trade.has_explicit_trade_id,
        "instrumentId": trade.instrument_id,
        "symbol": trade.symbol,
        "provider": trade.provider,
        "productType": trade.product_type,
        "price": trade.price,
        "quantity": trade.quantity,
        "timestampMs": trade.timestamp_ms,
        "receiveTimestampMs": trade.receive_timestamp_ms,
        "aggressorSide": classify_trade_aggressor(trade.is_buyer_maker),
        "isOutOfOrder": trade.is_out_of_order,
        "isDelayed": trade.is_delayed,
        "source": source,
    }


class TimeSalesStore:
    """Bounded per-instrument Time & Sales ring buffer fed solely by verified executed trades."""

    def __init__(self, *, max_trades_per_instrument: int = 300, max_instruments: int = 64) -> None:
        self.max_trades_per_instrument = max(20, max_trades_per_instrument)
        self.max_instruments = max(8, max_instruments)
        self._trades: OrderedDict[str, list[dict[str, Any]]] = OrderedDict()
        self._seen_ids: OrderedDict[str, OrderedDict[str, None]] = OrderedDict()

    def record_trade(
        self,
        trade: NormalizedTradeEvent,
        *,
        source: str = "LIVE_WS",
    ) -> dict[str, Any] | None:
        key = trade.instrument_id.strip().upper()
        if key not in self._trades:
            if len(self._trades) >= self.max_instruments:
                evicted_key, _ = self._trades.popitem(last=False)
                self._seen_ids.pop(evicted_key, None)
            self._trades[key] = []
            self._seen_ids[key] = OrderedDict()
        else:
            self._trades.move_to_end(key)

        seen = self._seen_ids[key]
        if trade.trade_id in seen:
            return None

        seen[trade.trade_id] = None
        if len(seen) > self.max_trades_per_instrument * 4:
            seen.popitem(last=False)

        record = format_time_sales_record(trade, source=source)
        buf = self._trades[key]

        # Maintain newest-first ordering even for out-of-order trades
        if not buf or record["timestampMs"] >= buf[0]["timestampMs"]:
            buf.insert(0, record)
        else:
            inserted = False
            for idx in range(1, len(buf)):
                if record["timestampMs"] >= buf[idx]["timestampMs"]:
                    buf.insert(idx, record)
                    inserted = True
                    break
            if not inserted:
                buf.append(record)

        if len(buf) > self.max_trades_per_instrument:
            del buf[self.max_trades_per_instrument :]

        return record

    def get_trades(self, instrument_id: str, limit: int = 100) -> list[dict[str, Any]]:
        key = instrument_id.strip().upper()
        buf = self._trades.get(key)
        if not buf:
            return []
        eff = max(1, min(self.max_trades_per_instrument, int(limit)))
        return list(buf[:eff])

    def clear_instrument(self, instrument_id: str) -> None:
        key = instrument_id.strip().upper()
        self._trades.pop(key, None)
        self._seen_ids.pop(key, None)
