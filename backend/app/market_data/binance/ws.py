"""Binance Spot & USD-M Futures Real-Time WebSocket Streaming Adapter.

Official Binance WebSocket Protocol:
- Spot WS Base: `wss://stream.binance.com:9443/ws`
- Futures WS Base: `wss://fstream.binance.com/ws` (or `/public/ws` under upgraded URL routing)
- Dynamic Subscribe: `{"method": "SUBSCRIBE", "params": ["<symbol>@depth@100ms", ...], "id": <reqId>}`
- Dynamic Unsubscribe: `{"method": "UNSUBSCRIBE", "params": [...], "id": <reqId>}`
- Event types:
  - `depthUpdate`: Level 2 Diff Depth Updates (`b` bids, `a` asks, `U` first id, `u` final id, `pu` prev final id)
  - `aggTrade`: Aggregate Trade Executions (`a` agg id, `f` first id, `l` last id, `p` price, `q` qty, `T` time, `m` maker)
  - `trade`: Individual Trade Executions (`t` trade id, `p` price, `q` qty, `T` time, `m` maker) - Spot only
  - `kline`: Real-time Candlestick Forming Updates
"""

from __future__ import annotations

import asyncio
from collections import OrderedDict
from dataclasses import dataclass
from datetime import datetime, timezone
import json
import math
import time
from typing import Any, Awaitable, Callable, Literal

from pydantic import BaseModel, Field
import websockets

from app.diagnostics import log_event
from app.market_data.binance.catalog import resolve_binance_raw_symbol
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
from app.market_data.trade_processor import NormalizedTradeEvent, ProductTypeLiteral

BINANCE_SPOT_WS_RAW = "wss://stream.binance.com:9443/ws"
BINANCE_SPOT_WS_COMBINED = "wss://stream.binance.com:9443/stream"
BINANCE_FUTURES_WS_PUBLIC_RAW = "wss://fstream.binance.com/public/ws"
BINANCE_FUTURES_WS_PUBLIC_COMBINED = "wss://fstream.binance.com/public/stream"
BINANCE_FUTURES_WS_MARKET_RAW = "wss://fstream.binance.com/market/ws"
BINANCE_FUTURES_WS_MARKET_COMBINED = "wss://fstream.binance.com/market/stream"
BINANCE_SPOT_WS_ENDPOINT = BINANCE_SPOT_WS_RAW
BINANCE_FUTURES_WS_ENDPOINT = "wss://fstream.binance.com/ws"
BINANCE_FUTURES_WS_PUBLIC_ENDPOINT = "wss://fstream.binance.com/public/ws"

# Rate-Limit & Connection Contracts (ISTS-3.3A)
# Official Binance Spot WebSocket rate limit: 5 client-to-server messages/second across all frame types (PING, PONG, JSON).
# Source: https://developers.binance.com/docs/binance-trading-api/websocket_api
BINANCE_SPOT_OFFICIAL_MSG_RATE_LIMIT: float = 5.0
BINANCE_SPOT_RESERVED_CONTROL_HEADROOM: int = 1
BINANCE_SPOT_APPLICATION_RATE_CAP: float = 5.0

# Official Binance USD-M Futures WebSocket rate limit: 10 client-to-server messages/second.
# Source: https://developers.binance.com/en/docs/products/derivatives-trading-usds-futures/websocket-market-streams/Connect
BINANCE_USDM_OFFICIAL_MSG_RATE_LIMIT: float = 10.0
# Preserved conservative application safety cap for USD-M Futures (5 msgs/sec with 1 reserved control slot)
BINANCE_USDM_APPLICATION_SAFETY_CAP: float = 5.0
BINANCE_USDM_RESERVED_CONTROL_HEADROOM: int = 1

# Official Binance stream limit: maximum 1024 streams per WebSocket connection
BINANCE_OFFICIAL_MAX_STREAMS_PER_CONNECTION: int = 1024
# Internal application chunking safeguard (slices subscriptions into batches of <= 50 streams)
BINANCE_APPLICATION_CHUNK_SIZE: int = 50


def resolve_binance_ws_endpoint(
    product_type: ProductTypeLiteral = "SPOT",
    stream_type: str = "depth",
    combined: bool = False,
    streams: list[str] | None = None,
    upgraded_public: bool = True,
) -> str:
    """Resolve Binance WebSocket endpoint adhering to official March 2026 routing.

    Spot:
    - Raw stream: wss://stream.binance.com:9443/ws
    - Combined streams: wss://stream.binance.com:9443/stream?streams=...

    USD-M Futures:
    - Depth streams (@depth, @depth@100ms): /public/ws (raw) or /public/stream (combined)
    - Aggregate trade streams (@aggTrade): /market/ws (raw) or /market/stream (combined)
    """
    is_futures = product_type == "FUTURES"
    stream_lower = stream_type.lower()

    if is_futures:
        if not upgraded_public:
            base = "wss://fstream.binance.com/ws"
        elif "aggtrade" in stream_lower or "market" in stream_lower:
            base = BINANCE_FUTURES_WS_MARKET_COMBINED if combined else BINANCE_FUTURES_WS_MARKET_RAW
        else:
            base = BINANCE_FUTURES_WS_PUBLIC_COMBINED if combined else BINANCE_FUTURES_WS_PUBLIC_RAW
    else:
        base = BINANCE_SPOT_WS_COMBINED if combined else BINANCE_SPOT_WS_RAW

    if combined and streams:
        clean_streams = "/".join(s.strip() for s in streams if s)
        return f"{base}?streams={clean_streams}"
    elif streams and not combined:
        clean_streams = "/".join(s.strip() for s in streams if s)
        return f"{base}/{clean_streams}"
    return base


CANONICAL_INTEGRITY_STATUSES: tuple[str, ...] = (
    "PROVIDER_COMPLETENESS_UNKNOWN",
    "NO_KNOWN_LOCAL_LOSS",
    "DEGRADED_LOCAL_OVERFLOW",
    "DEGRADED_DISCONNECT_GAP",
    "DEGRADED_UNKNOWN_ATTRIBUTION",
    "UNCERTAIN_CRASH_GAP",
    "RECONCILED_OHLCV_CONDITIONAL",
)

RECOVERY_FIDELITY_STATUSES: tuple[str, ...] = (
    "INDIVIDUAL_TRADES_RECOVERED",
    "AGGREGATE_TRADES_RECOVERED",
    "OHLCV_RECONCILED_CONDITIONAL",
    "ORDERBOOK_SNAPSHOT_REINITIALIZED",
    "TICK_RECOVERY_UNAVAILABLE",
    "HISTORICAL_DEPTH_UNAVAILABLE",
    "COMPLETENESS_UNKNOWN",
)


@dataclass
class BinanceConnectionDiagnostics:
    """Connection and heartbeat health telemetry."""

    transport_state: str = "DISCONNECTED"
    connected_at_ms: int | None = None
    last_server_ping_ms: int | None = None
    last_client_pong_ms: int | None = None
    last_control_ping_ms: int | None = None
    last_control_pong_ms: int | None = None
    control_heartbeat_status: Literal["HEALTHY", "DEGRADED", "STALE", "DISCONNECTED"] = "DISCONNECTED"
    last_app_ping_ms: int | None = None
    last_app_pong_ms: int | None = None
    app_heartbeat_status: Literal["HEALTHY", "DEGRADED", "STALE", "DISCONNECTED"] = "DISCONNECTED"
    last_frame_received_ms: int | None = None
    heartbeat_status: Literal["HEALTHY", "DEGRADED", "STALE", "DISCONNECTED"] = "DISCONNECTED"
    reconnect_attempts: int = 0
    session_age_sec: float = 0.0


@dataclass
class BinanceInstrumentFeedTracker:
    """Per-instrument activity, stream silence, and gap tracking."""

    instrument_id: str
    symbol: str
    product_type: ProductTypeLiteral
    last_trade_time_ms: int | None = None
    last_trade_receive_ms: int | None = None
    last_trade_receive_mono: float | None = None
    last_depth_time_ms: int | None = None
    last_depth_receive_ms: int | None = None
    last_depth_receive_mono: float | None = None
    last_kline_receive_ms: int | None = None
    last_kline_receive_mono: float | None = None
    last_trade_id: int | str | None = None
    last_depth_u: int | None = None
    feed_status: Literal[
        "HEALTHY",
        "SUSPECTED_STREAM_SILENCE",
        "CONFIRMED_FEED_INTERRUPTION",
        "DEGRADED_DISCONNECT_GAP",
    ] = "HEALTHY"
    suspected_silence_since_ms: int | None = None


@dataclass(frozen=True)
class BinanceFeedInterruptionEvent:
    """Event dispatched when a heartbeat timeout, silence, or disconnect gap occurs."""

    provider: str = "BINANCE"
    product_type: ProductTypeLiteral = "SPOT"
    instrument_id: str | None = None
    symbol: str | None = None
    interruption_type: Literal[
        "HEARTBEAT_TIMEOUT",
        "SESSION_ROTATION_24H",
        "TRANSPORT_DISCONNECT",
        "WS_RATE_LIMIT_DISCONNECT",
        "SUSPECTED_STREAM_SILENCE",
        "CONFIRMED_FEED_INTERRUPTION",
        "REST_WITNESS_GAP",
    ] = "TRANSPORT_DISCONNECT"
    start_time_ms: int = 0
    end_time_ms: int | None = None
    last_known_trade_id: int | str | None = None
    last_known_depth_update_id: int | None = None
    applicable_integrity_status: str = "DEGRADED_DISCONNECT_GAP"
    recovery_fidelity: str = "COMPLETENESS_UNKNOWN"
    details: str = ""


@dataclass(frozen=True)
class BinanceFeedStatusSnapshot:
    """Read-only telemetry snapshot of Binance adapter feed and connection state."""

    product_type: ProductTypeLiteral
    transport_state: str
    heartbeat_status: str
    connected_at_ms: int | None
    session_age_sec: float
    subscription_count: int
    instrument_statuses: dict[str, str]
    reconnect_attempts: int
    dropped_messages_count: int
    duplicate_trades_count: int = 0
    conflicting_duplicate_trades_count: int = 0


@dataclass(frozen=True)
class BinanceOverflowEvent:
    """Out-of-band overflow incident event dispatched when an event is dropped or rejected."""

    provider: str = "BINANCE"
    product_type: ProductTypeLiteral = "SPOT"
    instrument_id: str | None = None
    event_type: Literal["TRADE", "AGG_TRADE", "DEPTH", "KLINE"] = "TRADE"
    event_name: str = ""
    dropped_timestamp_ms: int | None = None
    receive_timestamp_ms: int = 0
    queue_capacity: int = 1000
    queue_occupancy: int = 0
    dropped_count: int = 1
    reason: Literal[
        "QUEUE_CAPACITY",
        "BYTE_BUDGET_EXCEEDED",
        "SYSTEM_QUEUE_CAPACITY",
        "STREAM_BUDGET_EXCEEDED",
    ] = "QUEUE_CAPACITY"
    attribution_confidence: Literal["CONFIRMED", "UNKNOWN", "PARTIAL"] = "CONFIRMED"
    applicable_integrity_status: str = "DEGRADED_LOCAL_OVERFLOW"


@dataclass(frozen=True)
class DedupResult:
    """Outcome of trade deduplication check."""

    status: Literal["ACCEPTED", "DUPLICATE", "CONFLICTING_DUPLICATE"]
    key: str
    is_accepted: bool
    is_duplicate: bool
    is_conflict: bool
    message: str = ""


class BinanceTradeDeduplicator:
    """Bounded per-instrument LRU cache for native identity-based trade deduplication.

    Guarantees:
    - Native compound identity: `BINANCE:{product_type}:{instrument_id}:{event_type}:{native_id}`
    - Complete namespace isolation between Spot individual trades (`t`) and USD-M Futures aggregate trades (`a`).
    - Bounded per-instrument LRU capacity (default 4096 entries per active instrument) with FIFO/LRU eviction.
    - Watermark range tracking per instrument: `oldest_retained_timestamp_ms` and `newest_timestamp_ms`.
    - Note: Deduplication is strictly guaranteed within the bounded LRU window; beyond this window,
      deduplication cannot be claimed without external persistence or watermarking.
    - Conflicting duplicate detection: identical native ID with differing price, quantity, or maker flag
      is flagged as `CONFLICTING_DUPLICATE` without overwriting the original accepted payload.
    - Spot raw trade vs aggregate trade range check: tracks processed raw trade IDs to prevent double-counting
      when reconciling via aggregate recovery.
    """

    def __init__(self, max_capacity_per_instrument: int = 4096) -> None:
        self.max_capacity = max(1, int(max_capacity_per_instrument))
        # instrument_id -> OrderedDict[compound_key, payload_dict]
        self._cache: dict[str, OrderedDict[str, dict[str, Any]]] = {}
        # Watermarks: instrument_id -> newest_timestamp_ms
        self._newest_ts: dict[str, int] = {}
        # Spot raw trade tracking: instrument_id -> OrderedDict[int(t), None]
        self._spot_raw_ids: dict[str, OrderedDict[int, None]] = {}
        self._spot_max_raw_id: dict[str, int] = {}

        # Diagnostic counters
        self.processed_count: int = 0
        self.duplicate_count: int = 0
        self.conflicting_duplicate_count: int = 0
        self.eviction_count: int = 0
        self.malformed_metadata_count: int = 0

    def check_and_record(
        self,
        *,
        product_type: ProductTypeLiteral,
        instrument_id: str,
        event_type: str,
        native_id: str | int,
        price: float,
        quantity: float,
        is_buyer_maker: bool | None,
        timestamp_ms: int,
    ) -> DedupResult:
        """Evaluate trade identity against the bounded LRU cache.

        Returns DedupResult with status 'ACCEPTED', 'DUPLICATE', or 'CONFLICTING_DUPLICATE'.
        """
        clean_id = str(native_id).strip()
        clean_event = "aggTrade" if "agg" in str(event_type).lower() else "trade"
        compound_key = f"BINANCE:{product_type}:{instrument_id}:{clean_event}:{clean_id}"

        if instrument_id not in self._cache:
            self._cache[instrument_id] = OrderedDict()
        inst_cache = self._cache[instrument_id]

        if compound_key in inst_cache:
            existing = inst_cache[compound_key]
            # Check payload consistency
            p_diff = abs(existing["p"] - price)
            q_diff = abs(existing["q"] - quantity)
            m_diff = (
                existing["m"] is not None
                and is_buyer_maker is not None
                and existing["m"] != is_buyer_maker
            )
            if p_diff > 1e-8 or q_diff > 1e-8 or m_diff:
                self.conflicting_duplicate_count += 1
                log_event(
                    "binance_dedup_payload_conflict",
                    f"Conflicting duplicate payload received for {compound_key}: "
                    f"existing={{'p': {existing['p']}, 'q': {existing['q']}, 'm': {existing['m']}}}, "
                    f"incoming={{'p': {price}, 'q': {quantity}, 'm': {is_buyer_maker}}}",
                    level=30,
                )
                return DedupResult(
                    status="CONFLICTING_DUPLICATE",
                    key=compound_key,
                    is_accepted=False,
                    is_duplicate=True,
                    is_conflict=True,
                    message=f"Conflicting payload for native ID {clean_id}",
                )
            else:
                self.duplicate_count += 1
                return DedupResult(
                    status="DUPLICATE",
                    key=compound_key,
                    is_accepted=False,
                    is_duplicate=True,
                    is_conflict=False,
                    message=f"Duplicate trade {clean_id}",
                )

        # Evict oldest entry FIFO if capacity reached
        if len(inst_cache) >= self.max_capacity:
            inst_cache.popitem(last=False)
            self.eviction_count += 1

        inst_cache[compound_key] = {
            "p": float(price),
            "q": float(quantity),
            "m": is_buyer_maker,
            "ts": int(timestamp_ms),
            "native_id": clean_id,
        }
        self.processed_count += 1

        cur_newest = self._newest_ts.get(instrument_id, 0)
        if timestamp_ms > cur_newest:
            self._newest_ts[instrument_id] = timestamp_ms

        # If Spot raw trade, record in _spot_raw_ids
        if product_type == "SPOT" and clean_event == "trade":
            try:
                num_id = int(clean_id)
                if instrument_id not in self._spot_raw_ids:
                    self._spot_raw_ids[instrument_id] = OrderedDict()
                s_ids = self._spot_raw_ids[instrument_id]
                if len(s_ids) >= self.max_capacity:
                    s_ids.popitem(last=False)
                s_ids[num_id] = None
                cur_max_s = self._spot_max_raw_id.get(instrument_id, -1)
                if num_id > cur_max_s:
                    self._spot_max_raw_id[instrument_id] = num_id
            except ValueError:
                pass

        return DedupResult(
            status="ACCEPTED",
            key=compound_key,
            is_accepted=True,
            is_duplicate=False,
            is_conflict=False,
            message="Accepted",
        )

    def is_duplicate(self, compound_key: str, instrument_id: str) -> bool:
        """Return True if compound_key is currently in the LRU cache for instrument."""
        inst_cache = self._cache.get(instrument_id)
        return compound_key in inst_cache if inst_cache is not None else False

    def get_watermarks(self, instrument_id: str) -> tuple[int | None, int | None]:
        """Return (oldest_retained_timestamp_ms, newest_timestamp_ms) for instrument."""
        inst_cache = self._cache.get(instrument_id)
        if not inst_cache:
            return (None, None)
        oldest_ts = next(iter(inst_cache.values()))["ts"]
        newest_ts = self._newest_ts.get(instrument_id)
        return (oldest_ts, newest_ts)

    def get_retained_count(self, instrument_id: str) -> int:
        """Return count of active dedup keys retained for instrument."""
        inst_cache = self._cache.get(instrument_id)
        return len(inst_cache) if inst_cache is not None else 0

    def check_spot_agg_overlap(
        self,
        instrument_id: str,
        first_trade_id: int | None,
        last_trade_id: int | None,
    ) -> Literal["COVERED", "PARTIAL_OVERLAP", "DISJOINT"]:
        """Evaluate whether a Spot aggregate trade [f, l] overlaps with known raw trade IDs."""
        if first_trade_id is None or last_trade_id is None:
            return "DISJOINT"
        max_raw_id = self._spot_max_raw_id.get(instrument_id)
        if max_raw_id is None:
            return "DISJOINT"
        s_ids = self._spot_raw_ids.get(instrument_id)
        min_raw_id = next(iter(s_ids.keys())) if s_ids else None

        if last_trade_id <= max_raw_id:
            if min_raw_id is not None and first_trade_id >= min_raw_id:
                return "COVERED"
            if s_ids is not None and any(tid in s_ids for tid in range(first_trade_id, last_trade_id + 1)):
                return "COVERED" if (first_trade_id in s_ids and last_trade_id in s_ids) else "PARTIAL_OVERLAP"
            return "COVERED"

        if first_trade_id <= max_raw_id < last_trade_id:
            return "PARTIAL_OVERLAP"

        return "DISJOINT"

    def clear(self, instrument_id: str | None = None) -> None:
        """Clear cache state for an instrument or all instruments."""
        if instrument_id is not None:
            self._cache.pop(instrument_id, None)
            self._newest_ts.pop(instrument_id, None)
            self._spot_raw_ids.pop(instrument_id, None)
            self._spot_max_raw_id.pop(instrument_id, None)
        else:
            self._cache.clear()
            self._newest_ts.clear()
            self._spot_raw_ids.clear()
            self._spot_max_raw_id.clear()


def validate_binance_agg_trade_metadata(
    data: dict[str, Any],
    recv_ms: int,
) -> tuple[bool, dict[str, Any], str]:
    """Validate Binance USD-M Futures @aggTrade wire dictionary according to official protocol.

    Rules:
    - a: Integer > 0 (aggregate trade ID)
    - f: Integer > 0 (first trade ID)
    - l: Integer >= f (last trade ID)
    - If l < f, or f/l missing or non-positive: Reject as malformed! NEVER fall back to max(1, l - f + 1).
    - p: Finite float > 0
    - q: Finite float > 0
    - nq: If present, finite float >= 0 and <= q. If nq > q or nq < 0: Reject as contradictory!
    - T: Execution time (UTC epoch ms)
    - E: Event send time (UTC epoch ms)
    - m: isBuyerMaker boolean
    - underlying_trade_count: Exactly (l - f + 1), preserved as count metadata (not volume multiplier).

    Returns:
    - (is_valid, parsed_dict, rejection_reason)
    """
    raw_a = data.get("a")
    if raw_a is None:
        return False, {}, "Missing agg_trade_id ('a')"
    try:
        agg_id = int(raw_a)
        if agg_id <= 0:
            return False, {}, f"Invalid non-positive agg_trade_id ('a'={agg_id})"
    except (ValueError, TypeError):
        return False, {}, f"Non-integer agg_trade_id ('a'={raw_a})"

    raw_f = data.get("f")
    raw_l = data.get("l")
    if raw_f is None:
        return False, {}, "Missing first_trade_id ('f')"
    if raw_l is None:
        return False, {}, "Missing last_trade_id ('l')"
    try:
        first_id = int(raw_f)
        last_id = int(raw_l)
        if first_id <= 0:
            return False, {}, f"Invalid non-positive first_trade_id ('f'={first_id})"
        if last_id <= 0:
            return False, {}, f"Invalid non-positive last_trade_id ('l'={last_id})"
        if last_id < first_id:
            return False, {}, f"Invalid trade range: last_trade_id ('l'={last_id}) < first_trade_id ('f'={first_id})"
    except (ValueError, TypeError):
        return False, {}, f"Non-integer trade range bounds ('f'={raw_f}, 'l'={raw_l})"

    raw_p = data.get("p")
    raw_q = data.get("q")
    if raw_p is None or raw_q is None:
        return False, {}, "Missing price ('p') or quantity ('q')"
    try:
        price = float(raw_p)
        quantity = float(raw_q)
        if not math.isfinite(price) or price <= 0:
            return False, {}, f"Invalid price ('p'={price})"
        if not math.isfinite(quantity) or quantity <= 0:
            return False, {}, f"Invalid quantity ('q'={quantity})"
    except (ValueError, TypeError):
        return False, {}, f"Non-numeric price or quantity ('p'={raw_p}, 'q'={raw_q})"

    nq_val: float | None = None
    if "nq" in data and data["nq"] is not None:
        try:
            nq = float(data["nq"])
            if not math.isfinite(nq) or nq < 0:
                return False, {}, f"Invalid normal quantity ('nq'={nq})"
            if nq > quantity:
                return False, {}, f"Contradictory RPI metadata: nq ({nq}) > q ({quantity})"
            nq_val = nq
        except (ValueError, TypeError):
            return False, {}, f"Non-numeric normal quantity ('nq'={data['nq']})"

    trade_time_ms = int(data.get("T") or data.get("E") or recv_ms)
    event_time_ms = int(data.get("E") or recv_ms)
    is_buyer_maker = bool(data.get("m", False))
    underlying_count = last_id - first_id + 1

    parsed = {
        "agg_trade_id": str(agg_id),
        "first_trade_id": first_id,
        "last_trade_id": last_id,
        "underlying_trade_count": underlying_count,
        "price": price,
        "quantity": quantity,
        "nq": nq_val,
        "trade_time_ms": trade_time_ms,
        "event_time_ms": event_time_ms,
        "is_buyer_maker": is_buyer_maker,
    }
    return True, parsed, ""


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
    """Manages full-duplex live WebSocket streaming for Binance Spot or Futures with bounded queues."""

    def __init__(
        self,
        product_type: ProductTypeLiteral = "SPOT",
        *,
        endpoint: str | None = None,
        stream_mode: Literal["all", "market", "depth"] = "all",
        byte_budget: AggregateByteBudgetManager | None = None,
        max_instrument_queue_size: int = 1000,
        max_system_queue_size: int = 500,
        heartbeat_timeout_sec: float | None = None,
        silence_timeout_sec: float = 30.0,
        max_connection_age_sec: float = 84_600.0,
        clock: Callable[[], float] | None = None,
        witness_verifier: Callable[..., Awaitable[Any]] | None = None,
        on_trade_callback: Callable[[NormalizedTradeEvent], Awaitable[None]] | None = None,
        on_depth_callback: Callable[[ProductTypeLiteral, str, str, Any, int], Awaitable[None]] | None = None,
        on_candle_callback: Callable[[dict[str, Any]], Awaitable[None]] | None = None,
        on_state_change: Callable[[Any], Awaitable[None]] | None = None,
        on_reconnected: Callable[[ProductTypeLiteral, list[BinanceSubscription], int | None, int], Awaitable[None]] | None = None,
        on_overflow_callback: Callable[[BinanceOverflowEvent], Awaitable[None]] | None = None,
        on_feed_interruption_callback: Callable[[BinanceFeedInterruptionEvent], Awaitable[None]] | None = None,
        deduplicator: BinanceTradeDeduplicator | None = None,
        max_dedup_capacity: int = 4096,
    ) -> None:
        self.product_type: ProductTypeLiteral = product_type
        self.stream_mode: Literal["all", "market", "depth"] = stream_mode
        if endpoint is not None:
            self.endpoint = endpoint
        else:
            default_stream = (
                "depth"
                if stream_mode == "depth"
                else ("aggtrade" if product_type == "FUTURES" else "trade")
            )
            self.endpoint = resolve_binance_ws_endpoint(
                product_type,
                stream_type=default_stream,
                upgraded_public=True,
            )

        self.byte_budget: AggregateByteBudgetManager = byte_budget or AggregateByteBudgetManager()
        self.max_instrument_queue_size = max(1, int(max_instrument_queue_size))
        self.max_system_queue_size = max(1, int(max_system_queue_size))
        self.deduplicator: BinanceTradeDeduplicator = deduplicator or BinanceTradeDeduplicator(
            max_capacity_per_instrument=max_dedup_capacity
        )
        if heartbeat_timeout_sec is not None:
            self.heartbeat_timeout_sec = max(1.0, float(heartbeat_timeout_sec))
        else:
            self.heartbeat_timeout_sec = 600.0 if product_type == "FUTURES" else 60.0
        self.silence_timeout_sec = max(1.0, float(silence_timeout_sec))
        self.max_connection_age_sec = max(1.0, float(max_connection_age_sec))
        self.clock: Callable[[], float] = clock or time.monotonic
        self.witness_verifier = witness_verifier

        self.on_trade_callback = on_trade_callback
        self.on_depth_callback = on_depth_callback
        self.on_candle_callback = on_candle_callback
        self.on_state_change = on_state_change
        self.on_reconnected = on_reconnected
        self.on_overflow_callback = on_overflow_callback
        self.on_feed_interruption_callback = on_feed_interruption_callback

        self._ws: Any = None
        self._loop_task: asyncio.Task[None] | None = None
        self._consumer_task: asyncio.Task[None] | None = None
        self._watchdog_task: asyncio.Task[None] | None = None
        self._is_running = False
        self._stop_event = asyncio.Event()
        self._has_connected_once = False
        self._last_disconnect_ms: int | None = None

        self._subscriptions: dict[str, BinanceSubscription] = {}  # key: instrument_id
        self._feed_trackers: dict[str, BinanceInstrumentFeedTracker] = {}
        self._instrument_queues: dict[
            str,
            asyncio.Queue[tuple[str, dict[str, Any], int, ByteReservationHandle | None]],
        ] = {}
        self._system_queue: asyncio.Queue[
            tuple[str, dict[str, Any], int, ByteReservationHandle | None]
        ] = asyncio.Queue(maxsize=self.max_system_queue_size)

        self._request_id = 1
        self._reconnect_attempts = 0
        self._state: Literal["DISCONNECTED", "CONNECTING", "CONNECTED", "RECONNECTING", "ERROR"] = "DISCONNECTED"

        self._diagnostics = BinanceConnectionDiagnostics()
        self._connected_at_mono: float = 0.0
        self._last_frame_mono: float = 0.0
        self._reconnect_lock: asyncio.Lock = asyncio.Lock()

        # Diagnostic counters
        self.dropped_messages_count: int = 0
        self.instrument_drop_counts: dict[str, int] = {}
        self.unattributed_drop_count: int = 0
        self.duplicate_trades_count: int = 0
        self.conflicting_duplicate_trades_count: int = 0
        self.malformed_metadata_count: int = 0

        # ISTS-3.3 / ISTS-3.3A: Official versus application-level rate limits & control traffic headroom
        self.official_max_messages_per_second: float = (
            BINANCE_SPOT_OFFICIAL_MSG_RATE_LIMIT if self.product_type == "SPOT" else BINANCE_USDM_OFFICIAL_MSG_RATE_LIMIT
        )
        self.application_message_rate_cap: float = (
            BINANCE_SPOT_APPLICATION_RATE_CAP if self.product_type == "SPOT" else BINANCE_USDM_APPLICATION_SAFETY_CAP
        )
        self.reserved_control_headroom: int = (
            BINANCE_SPOT_RESERVED_CONTROL_HEADROOM if self.product_type == "SPOT" else BINANCE_USDM_RESERVED_CONTROL_HEADROOM
        )

        self._connection_generation: int = 0
        self._confirmed_streams: set[str] = set()
        self._pending_ack_subscriptions: dict[int, list[str]] = {}
        self._depth_cb_accepts_recv_ms: bool | None = None
        if self.on_depth_callback is not None:
            try:
                import inspect
                self._depth_cb_accepts_recv_ms = len(inspect.signature(self.on_depth_callback).parameters) >= 6
            except Exception:
                self._depth_cb_accepts_recv_ms = False

        self._subscription_scheduler = SubscriptionScheduler(
            config=SubscriptionSchedulerConfig(
                provider="BINANCE",
                product_type=self.product_type,
                max_messages_per_second=self.application_message_rate_cap,
                min_spacing_sec=0.20,
                max_burst=1,
                max_queue_depth=1000,
                reserved_control_headroom=self.reserved_control_headroom,
            ),
            send_callback=self._dispatch_raw_frame,
            clock_fn=self.clock,
        )

    @property
    def state(self) -> str:
        return self._state

    @property
    def diagnostics(self) -> BinanceConnectionDiagnostics:
        return self.get_connection_diagnostics()

    def get_connection_diagnostics(self) -> BinanceConnectionDiagnostics:
        now_mono = self.clock()
        if self._state == "CONNECTED" and self._connected_at_mono > 0:
            self._diagnostics.session_age_sec = now_mono - self._connected_at_mono
        else:
            self._diagnostics.session_age_sec = 0.0
        return self._diagnostics

    def get_feed_status(self) -> BinanceFeedStatusSnapshot:
        now_mono = self.clock()
        session_age = (now_mono - self._connected_at_mono) if (self._state == "CONNECTED" and self._connected_at_mono > 0) else 0.0
        return BinanceFeedStatusSnapshot(
            product_type=self.product_type,
            transport_state=self._state,
            heartbeat_status=self._diagnostics.heartbeat_status,
            connected_at_ms=self._diagnostics.connected_at_ms,
            session_age_sec=session_age,
            subscription_count=len(self._subscriptions),
            instrument_statuses={inst_id: t.feed_status for inst_id, t in self._feed_trackers.items()},
            reconnect_attempts=self._reconnect_attempts,
            dropped_messages_count=self.dropped_messages_count,
            duplicate_trades_count=self.duplicate_trades_count,
            conflicting_duplicate_trades_count=self.conflicting_duplicate_trades_count,
        )

    def get_feed_tracker(self, instrument_id: str) -> BinanceInstrumentFeedTracker | None:
        return self._feed_trackers.get(instrument_id)

    def get_subscription_count(self) -> int:
        return len(self._subscriptions)

    def get_queue_size(self, instrument_id: str | None = None) -> int:
        if instrument_id is None:
            return sum(q.qsize() for q in self._instrument_queues.values()) + self._system_queue.qsize()
        q = self._instrument_queues.get(instrument_id)
        return q.qsize() if q is not None else 0

    async def handle_control_ping(self, payload: bytes = b"") -> None:
        """Handle RFC 6455 WebSocket Ping control frame (0x9) and respond with matching Pong (0xA)."""
        now_ms = int(time.time() * 1000)
        self._last_frame_mono = self.clock()
        self._diagnostics.last_control_ping_ms = now_ms
        self._diagnostics.last_server_ping_ms = now_ms
        self._diagnostics.control_heartbeat_status = "HEALTHY"
        self._diagnostics.heartbeat_status = "HEALTHY"

        if self._ws is not None:
            try:
                pong_fn = getattr(self._ws, "pong", None)
                if callable(pong_fn):
                    res = pong_fn(payload)
                    if asyncio.iscoroutine(res):
                        await res
            except Exception:
                pass
        self._subscription_scheduler.record_control_frame()
        now_pong_ms = int(time.time() * 1000)
        self._diagnostics.last_control_pong_ms = now_pong_ms
        self._diagnostics.last_client_pong_ms = now_pong_ms

    def handle_control_pong(self, payload: bytes = b"") -> None:
        """Handle RFC 6455 WebSocket Pong control frame (0xA)."""
        now_ms = int(time.time() * 1000)
        self._last_frame_mono = self.clock()
        self._diagnostics.last_control_pong_ms = now_ms
        self._diagnostics.last_client_pong_ms = now_ms
        self._diagnostics.control_heartbeat_status = "HEALTHY"

    async def start(self) -> None:
        if self._is_running:
            return
        self._is_running = True
        self._stop_event.clear()
        self._subscription_scheduler.start()
        self._loop_task = asyncio.create_task(self._connection_manager_loop())
        self._consumer_task = asyncio.create_task(self._consume_queue_loop())
        self._watchdog_task = asyncio.create_task(self._watchdog_loop())

    async def stop(self) -> None:
        self._is_running = False
        self._stop_event.set()
        await self._subscription_scheduler.stop()

        if self._watchdog_task is not None:
            self._watchdog_task.cancel()
            try:
                await self._watchdog_task
            except asyncio.CancelledError:
                pass
            self._watchdog_task = None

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

        if self._consumer_task is not None:
            self._consumer_task.cancel()
            try:
                await self._consumer_task
            except asyncio.CancelledError:
                pass
            self._consumer_task = None

        # Drain and release all pending reservations across instrument queues
        for inst_id, q in list(self._instrument_queues.items()):
            while not q.empty():
                try:
                    _, _, _, handle = q.get_nowait()
                    if handle is not None:
                        handle.release_sync()
                    q.task_done()
                except (asyncio.QueueEmpty, ValueError):
                    break
        self._instrument_queues.clear()

        # Drain system queue
        while not self._system_queue.empty():
            try:
                _, _, _, handle = self._system_queue.get_nowait()
                if handle is not None:
                    handle.release_sync()
                self._system_queue.task_done()
            except (asyncio.QueueEmpty, ValueError):
                break

        self._state = "DISCONNECTED"
        self._diagnostics.transport_state = "DISCONNECTED"
        self._diagnostics.heartbeat_status = "DISCONNECTED"
        self._diagnostics.control_heartbeat_status = "DISCONNECTED"
        self._diagnostics.app_heartbeat_status = "DISCONNECTED"

    def _streams_for_sub(self, sub: BinanceSubscription) -> list[str]:
        """Select channel streams matching this adapter's stream_mode."""
        if self.stream_mode == "depth":
            return [sub.depth_stream]
        if self.stream_mode == "market":
            return [sub.trade_stream, sub.kline_stream]
        return [sub.depth_stream, sub.trade_stream, sub.kline_stream]

    async def subscribe(self, instrument_id: str, symbol: str, timeframe: str = "1m") -> None:
        clean_sym = symbol.strip().upper()
        if ":" in clean_sym:
            clean_sym = clean_sym.split(":")[-1]
        raw_sym = resolve_binance_raw_symbol(clean_sym, self.product_type)
        stream_sym = raw_sym.lower()
        tf_code = (timeframe or "1m").lower()

        depth_stream = f"{stream_sym}@depth@100ms"
        # BIN-02: USD-M Futures exclusively supports @aggTrade; Spot supports individual @trade
        if self.product_type == "FUTURES":
            trade_stream = f"{stream_sym}@aggTrade"
        else:
            trade_stream = f"{stream_sym}@trade"
        kline_stream = f"{stream_sym}@kline_{tf_code}"

        prev_sub = self._subscriptions.get(instrument_id)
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
        if instrument_id not in self._feed_trackers:
            self._feed_trackers[instrument_id] = BinanceInstrumentFeedTracker(
                instrument_id=instrument_id,
                symbol=clean_sym,
                product_type=self.product_type,
                feed_status="HEALTHY",
            )
        if instrument_id not in self._instrument_queues:
            self._instrument_queues[instrument_id] = asyncio.Queue(
                maxsize=self.max_instrument_queue_size
            )

        if self._ws is not None and self._state == "CONNECTED":
            if prev_sub is not None and prev_sub.kline_stream != kline_stream and self.stream_mode != "depth":
                await self._send_unsubscribe([prev_sub.kline_stream])
            streams_to_sub = [
                s
                for s in self._streams_for_sub(sub)
                if s not in self._confirmed_streams or (s == kline_stream and self.stream_mode != "depth")
            ]
            if streams_to_sub:
                await self._send_subscribe(streams_to_sub)

    async def unsubscribe(self, instrument_id: str) -> None:
        sub = self._subscriptions.pop(instrument_id, None)
        self._feed_trackers.pop(instrument_id, None)
        q = self._instrument_queues.pop(instrument_id, None)
        if q is not None:
            while not q.empty():
                try:
                    _, _, _, handle = q.get_nowait()
                    if handle is not None:
                        handle.release_sync()
                    q.task_done()
                except (asyncio.QueueEmpty, ValueError):
                    break

        if sub and self._ws is not None and self._state == "CONNECTED":
            await self._send_unsubscribe(self._streams_for_sub(sub))

    async def _dispatch_raw_frame(self, payload: str) -> None:
        ws = self._ws
        if ws is None:
            return
        state = getattr(ws, "state", None)
        if state is not None and getattr(state, "name", None) is not None:
            if str(state.name) != "OPEN":
                return
        elif getattr(ws, "closed", False):
            return
        await ws.send(payload)

    def get_subscription_metrics(self) -> SubscriptionSchedulerMetrics:
        """Capture live telemetry snapshot of subscription replay scheduler."""
        return self._subscription_scheduler.get_metrics()

    async def _send_subscribe(self, streams: list[str]) -> None:
        if not streams or self._ws is None:
            return
        total_projected = len(self._confirmed_streams) + len(streams)
        if total_projected > BINANCE_OFFICIAL_MAX_STREAMS_PER_CONNECTION:
            raise ValueError(
                f"Subscription request ({len(streams)} streams) exceeds Binance connection ceiling "
                f"of {BINANCE_OFFICIAL_MAX_STREAMS_PER_CONNECTION} streams (currently {len(self._confirmed_streams)} active)"
            )
        chunk_size = BINANCE_APPLICATION_CHUNK_SIZE
        for i in range(0, len(streams), chunk_size):
            chunk = streams[i : i + chunk_size]
            self._request_id += 1
            req_id = self._request_id
            self._pending_ack_subscriptions[req_id] = chunk
            msg = {
                "method": "SUBSCRIBE",
                "params": chunk,
                "id": req_id,
            }
            raw_payload = json.dumps(msg)
            if self._subscription_scheduler.is_running:
                fut = self._subscription_scheduler.schedule(
                    action="SUBSCRIBE",
                    channel_or_stream=",".join(chunk),
                    payload=raw_payload,
                    generation=self._connection_generation,
                )
                try:
                    sent = await fut
                    if sent is False:
                        self._pending_ack_subscriptions.pop(req_id, None)
                except Exception:
                    self._pending_ack_subscriptions.pop(req_id, None)
                    raise
            else:
                try:
                    await self._ws.send(raw_payload)
                except Exception as exc:
                    self._pending_ack_subscriptions.pop(req_id, None)
                    log_event("binance_ws_sub_error", f"Error sending SUBSCRIBE to Binance WS: {exc}", level=20)

    async def _send_unsubscribe(self, streams: list[str]) -> None:
        if not streams or self._ws is None:
            return
        chunk_size = BINANCE_APPLICATION_CHUNK_SIZE
        for i in range(0, len(streams), chunk_size):
            chunk = streams[i : i + chunk_size]
            self._request_id += 1
            for s in chunk:
                self._confirmed_streams.discard(s)
            msg = {
                "method": "UNSUBSCRIBE",
                "params": chunk,
                "id": self._request_id,
            }
            raw_payload = json.dumps(msg)
            if self._subscription_scheduler.is_running:
                fut = self._subscription_scheduler.schedule(
                    action="UNSUBSCRIBE",
                    channel_or_stream=",".join(chunk),
                    payload=raw_payload,
                    generation=self._connection_generation,
                )
                await fut
            else:
                try:
                    await self._ws.send(raw_payload)
                except Exception:
                    pass

    async def _connection_manager_loop(self) -> None:
        while self._is_running:
            self._state = "CONNECTING"
            self._diagnostics.transport_state = "CONNECTING"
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
                    now_ms = int(time.time() * 1000)
                    now_mono = self.clock()
                    self._connection_generation += 1
                    self._confirmed_streams.clear()
                    self._pending_ack_subscriptions.clear()
                    self._subscription_scheduler.advance_generation(self._connection_generation)
                    self._subscription_scheduler.start()
                    self._connected_at_mono = now_mono
                    self._last_frame_mono = now_mono
                    self._diagnostics.transport_state = "CONNECTED"
                    self._diagnostics.connected_at_ms = now_ms
                    self._diagnostics.last_frame_received_ms = now_ms
                    self._diagnostics.heartbeat_status = "HEALTHY"
                    self._diagnostics.reconnect_attempts = 0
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
                        all_streams.extend(self._streams_for_sub(sub))

                    if all_streams:
                        asyncio.create_task(self._send_subscribe(all_streams))

                    was_reconnect = self._has_connected_once or self._last_disconnect_ms is not None
                    disconnect_at_ms = self._last_disconnect_ms
                    self._has_connected_once = True
                    self._last_disconnect_ms = None
                    if was_reconnect and self.on_reconnected is not None and self._subscriptions:
                        try:
                            asyncio.create_task(
                                self.on_reconnected(
                                    self.product_type,
                                    list(self._subscriptions.values()),
                                    disconnect_at_ms,
                                    now_ms,
                                )
                            )
                        except Exception:
                            pass

                    # Ingest frames into bounded queues with byte-budget reservation
                    async for raw_message in ws:
                        if not self._is_running:
                            break
                        recv_ms = int(time.time() * 1000)
                        self._last_frame_mono = self.clock()
                        self._diagnostics.last_frame_received_ms = recv_ms
                        if self._diagnostics.heartbeat_status != "HEALTHY":
                            self._diagnostics.heartbeat_status = "HEALTHY"

                        raw_bytes = len(raw_message.encode("utf-8")) if isinstance(raw_message, str) else 256
                        est_bytes = max(raw_bytes, 64)
                        try:
                            msg = json.loads(raw_message) if isinstance(raw_message, str) else None
                            if isinstance(msg, dict):
                                # Check rate limit error response from Binance
                                if "error" in msg:
                                    err_obj = msg["error"]
                                    err_code = err_obj.get("code") if isinstance(err_obj, dict) else None
                                    err_str = str(err_obj).lower()
                                    if err_code == -1003 or "too many requests" in err_str or "rate limit" in err_str:
                                        self._subscription_scheduler.record_rate_limit_rejection()

                                # Check serverShutdown notice from Binance exchange
                                if msg.get("e") == "serverShutdown" or msg.get("notice") == "serverShutdown":
                                    log_event(
                                        "binance_ws_server_shutdown",
                                        f"Binance server shutdown notice received for {self.product_type}; initiating graceful rotation.",
                                        level=30,
                                    )
                                    await self._dispatch_feed_interruption(
                                        BinanceFeedInterruptionEvent(
                                            provider="BINANCE",
                                            product_type=self.product_type,
                                            interruption_type="SESSION_ROTATION_24H",
                                            start_time_ms=recv_ms,
                                            applicable_integrity_status="DEGRADED_DISCONNECT_GAP",
                                            recovery_fidelity="COMPLETENESS_UNKNOWN",
                                            details="Binance serverShutdown notification received",
                                        )
                                    )
                                    await self._force_reconnect("SERVER_SHUTDOWN")
                                    break

                                # Check subscription ACK response
                                if "id" in msg and msg.get("id") in self._pending_ack_subscriptions:
                                    req_id = msg["id"]
                                    streams = self._pending_ack_subscriptions.pop(req_id)
                                    if "error" in msg:
                                        log_event(
                                            "binance_ws_sub_rejected",
                                            f"Subscription rejected by Binance: {msg['error']}",
                                            level=30,
                                            details={"id": req_id, "error": msg["error"]},
                                        )
                                    else:
                                        self._confirmed_streams.update(streams)
                                        log_event(
                                            "binance_ws_sub_confirmed",
                                            f"Subscription confirmed by Binance for {len(streams)} streams (id={req_id})",
                                            level=20,
                                            details={"id": req_id, "streams": streams, "total_confirmed": len(self._confirmed_streams)},
                                        )

                                # Check server text ping: {"ping": <id>}
                                if "ping" in msg:
                                    ping_id = msg["ping"]
                                    self._diagnostics.last_app_ping_ms = recv_ms
                                    self._diagnostics.last_server_ping_ms = recv_ms
                                    self._diagnostics.app_heartbeat_status = "HEALTHY"
                                    # Crucial: Application text ping must NEVER set control_heartbeat_status!
                                    try:
                                        await ws.send(json.dumps({"pong": ping_id}))
                                        self._subscription_scheduler.record_control_frame()
                                        now_pong_ms = int(time.time() * 1000)
                                        self._diagnostics.last_app_pong_ms = now_pong_ms
                                        self._diagnostics.last_client_pong_ms = now_pong_ms
                                    except Exception:
                                        pass
                                    continue
                                self._enqueue_message(msg, recv_ms, est_bytes)
                        except Exception as parse_err:
                            log_event("binance_ws_parse_error", f"Error parsing message: {parse_err}", level=20)

            except asyncio.CancelledError:
                break
            except Exception as exc:
                self._state = "RECONNECTING"
                self._diagnostics.transport_state = "RECONNECTING"
                self._diagnostics.heartbeat_status = "DISCONNECTED"
                discon_ms = int(time.time() * 1000)
                self._last_disconnect_ms = discon_ms
                exc_str = str(exc).lower()
                is_rate_limit_disc = (
                    "1008" in exc_str
                    or "rate limit" in exc_str
                    or "too many requests" in exc_str
                    or "policy violation" in exc_str
                )
                interruption_type = "WS_RATE_LIMIT_DISCONNECT" if is_rate_limit_disc else "TRANSPORT_DISCONNECT"
                for trk in self._feed_trackers.values():
                    trk.feed_status = "DEGRADED_DISCONNECT_GAP"
                await self._dispatch_feed_interruption(
                    BinanceFeedInterruptionEvent(
                        provider="BINANCE",
                        product_type=self.product_type,
                        interruption_type=interruption_type,
                        start_time_ms=discon_ms,
                        applicable_integrity_status="DEGRADED_DISCONNECT_GAP",
                        recovery_fidelity="COMPLETENESS_UNKNOWN",
                        details=f"Binance {self.product_type} {interruption_type}: {exc}",
                    )
                )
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
                self._diagnostics.reconnect_attempts = self._reconnect_attempts
                import random
                backoff = min(15.0, 0.75 * (2 ** min(self._reconnect_attempts, 5))) + random.uniform(0.05, 0.45)
                log_event(
                    "binance_ws_disconnect",
                    f"Binance {self.product_type} WS disconnected ({exc}); retrying in {backoff:.1f}s",
                    level=30,
                )
                await asyncio.sleep(backoff)
            else:
                # Guard against tight 0ms reconnect storms after clean closes / serverShutdown / _force_reconnect
                if self._is_running:
                    self._state = "RECONNECTING"
                    self._diagnostics.transport_state = "RECONNECTING"
                    self._diagnostics.heartbeat_status = "DISCONNECTED"
                    if self._last_disconnect_ms is None:
                        self._last_disconnect_ms = int(time.time() * 1000)
                    self._reconnect_attempts += 1
                    self._diagnostics.reconnect_attempts = self._reconnect_attempts
                    import random
                    backoff = min(10.0, 0.5 * (2 ** min(self._reconnect_attempts, 4))) + random.uniform(0.05, 0.35)
                    await asyncio.sleep(backoff)
            finally:
                self._ws = None

    def _enqueue_message(self, msg: dict[str, Any], recv_ms: int, est_bytes: int) -> None:
        """Enqueue message into bounded per-instrument queue or system queue under shared byte budget."""
        data = msg.get("data") if ("stream" in msg and "data" in msg) else msg
        if not isinstance(data, dict):
            return

        event_type = str(data.get("e") or "")
        raw_sym = str(data.get("s", "")).upper()

        # Find matching subscription
        sub: BinanceSubscription | None = None
        if raw_sym:
            for s in self._subscriptions.values():
                if s.raw_symbol == raw_sym or s.symbol == raw_sym:
                    sub = s
                    break

        # Map to canonical event category
        mapped_type = self._map_event_type(event_type)
        ts_ms = self._extract_timestamp(event_type, data, recv_ms)

        if sub is not None:
            inst_id = sub.instrument_id
            q = self._instrument_queues.get(inst_id)
            if q is None:
                q = asyncio.Queue(maxsize=self.max_instrument_queue_size)
                self._instrument_queues[inst_id] = q

            stream_key = StreamKey("BINANCE", self.product_type, inst_id)
            res = self.byte_budget.try_reserve_sync(stream_key, est_bytes)

            if not res.success:
                self.dropped_messages_count += 1
                self.instrument_drop_counts[inst_id] = self.instrument_drop_counts.get(inst_id, 0) + 1
                self._dispatch_overflow_event(
                    BinanceOverflowEvent(
                        provider="BINANCE",
                        product_type=self.product_type,
                        instrument_id=inst_id,
                        event_type=mapped_type,
                        event_name=event_type,
                        dropped_timestamp_ms=ts_ms,
                        receive_timestamp_ms=recv_ms,
                        queue_capacity=self.max_instrument_queue_size,
                        queue_occupancy=q.qsize(),
                        dropped_count=1,
                        reason="BYTE_BUDGET_EXCEEDED",
                        attribution_confidence="CONFIRMED",
                        applicable_integrity_status="DEGRADED_LOCAL_OVERFLOW",
                    )
                )
                return

            if q.full():
                try:
                    ev_t, ev_d, ev_recv, ev_h = q.get_nowait()
                    q.task_done()
                    if ev_h is not None:
                        ev_h.release_sync()
                    ev_ts = self._extract_timestamp(ev_t, ev_d, ev_recv)
                    self.dropped_messages_count += 1
                    self.instrument_drop_counts[inst_id] = self.instrument_drop_counts.get(inst_id, 0) + 1
                    self._dispatch_overflow_event(
                        BinanceOverflowEvent(
                            provider="BINANCE",
                            product_type=self.product_type,
                            instrument_id=inst_id,
                            event_type=self._map_event_type(ev_t),
                            event_name=ev_t,
                            dropped_timestamp_ms=ev_ts,
                            receive_timestamp_ms=ev_recv,
                            queue_capacity=self.max_instrument_queue_size,
                            queue_occupancy=q.qsize(),
                            dropped_count=1,
                            reason="QUEUE_CAPACITY",
                            attribution_confidence="CONFIRMED",
                            applicable_integrity_status="DEGRADED_LOCAL_OVERFLOW",
                        )
                    )
                except asyncio.QueueEmpty:
                    pass

            try:
                q.put_nowait((event_type, data, recv_ms, res.handle))
            except asyncio.QueueFull:
                if res.handle is not None:
                    res.handle.release_sync()
                self.dropped_messages_count += 1
                self.instrument_drop_counts[inst_id] = self.instrument_drop_counts.get(inst_id, 0) + 1
                self._dispatch_overflow_event(
                    BinanceOverflowEvent(
                        provider="BINANCE",
                        product_type=self.product_type,
                        instrument_id=inst_id,
                        event_type=mapped_type,
                        event_name=event_type,
                        dropped_timestamp_ms=ts_ms,
                        receive_timestamp_ms=recv_ms,
                        queue_capacity=self.max_instrument_queue_size,
                        queue_occupancy=q.qsize(),
                        dropped_count=1,
                        reason="QUEUE_CAPACITY",
                        attribution_confidence="CONFIRMED",
                        applicable_integrity_status="DEGRADED_LOCAL_OVERFLOW",
                    )
                )
        else:
            # Unattributed or system frame
            stream_key = StreamKey("BINANCE", self.product_type, "SYSTEM")
            res = self.byte_budget.try_reserve_sync(stream_key, est_bytes)
            handle = res.handle if res.success else None

            if self._system_queue.full():
                try:
                    ev_t, ev_d, ev_recv, ev_h = self._system_queue.get_nowait()
                    self._system_queue.task_done()
                    if ev_h is not None:
                        ev_h.release_sync()
                    ev_ts = self._extract_timestamp(ev_t, ev_d, ev_recv)
                    self.dropped_messages_count += 1
                    self.unattributed_drop_count += 1
                    self._dispatch_overflow_event(
                        BinanceOverflowEvent(
                            provider="BINANCE",
                            product_type=self.product_type,
                            instrument_id=None,
                            event_type=self._map_event_type(ev_t),
                            event_name=ev_t,
                            dropped_timestamp_ms=ev_ts,
                            receive_timestamp_ms=ev_recv,
                            queue_capacity=self.max_system_queue_size,
                            queue_occupancy=self._system_queue.qsize(),
                            dropped_count=1,
                            reason="SYSTEM_QUEUE_CAPACITY",
                            attribution_confidence="UNKNOWN",
                            applicable_integrity_status="DEGRADED_UNKNOWN_ATTRIBUTION",
                        )
                    )
                except asyncio.QueueEmpty:
                    pass

            try:
                self._system_queue.put_nowait((event_type, data, recv_ms, handle))
            except asyncio.QueueFull:
                if handle is not None:
                    handle.release_sync()
                self.dropped_messages_count += 1
                self.unattributed_drop_count += 1
                self._dispatch_overflow_event(
                    BinanceOverflowEvent(
                        provider="BINANCE",
                        product_type=self.product_type,
                        instrument_id=None,
                        event_type=mapped_type,
                        event_name=event_type,
                        dropped_timestamp_ms=ts_ms,
                        receive_timestamp_ms=recv_ms,
                        queue_capacity=self.max_system_queue_size,
                        queue_occupancy=self._system_queue.qsize(),
                        dropped_count=1,
                        reason="SYSTEM_QUEUE_CAPACITY",
                        attribution_confidence="UNKNOWN",
                        applicable_integrity_status="DEGRADED_UNKNOWN_ATTRIBUTION",
                    )
                )

    async def _consume_queue_loop(self) -> None:
        """Process queued frames with fair round-robin scheduling across instrument queues."""
        while not self._stop_event.is_set():
            had_work = False

            # 1. Round-robin over per-instrument queues (up to 16 items per queue per cycle)
            for inst_id, q in list(self._instrument_queues.items()):
                count = 0
                while not q.empty() and count < 16:
                    try:
                        event_type, data, recv_ms, handle = q.get_nowait()
                    except asyncio.QueueEmpty:
                        break
                    had_work = True
                    count += 1
                    retained = False
                    try:
                        sub = self._subscriptions.get(inst_id)
                        retained = bool(await self._dispatch_message(event_type, data, recv_ms, sub, handle))
                    except Exception as exc:
                        log_event(
                            "binance_ws_consumer_error",
                            f"Error processing {self.product_type} event for {inst_id}: {exc}",
                            level=30,
                        )
                    finally:
                        if not retained and handle is not None and hasattr(handle, "is_released") and not handle.is_released:
                            await handle.release()
                        q.task_done()

            # 2. Process system queue (up to 16 items per cycle)
            sys_count = 0
            while not self._system_queue.empty() and sys_count < 16:
                try:
                    event_type, data, recv_ms, handle = self._system_queue.get_nowait()
                except asyncio.QueueEmpty:
                    break
                had_work = True
                sys_count += 1
                try:
                    await self._dispatch_message(event_type, data, recv_ms, None, handle)
                except Exception as exc:
                    log_event(
                        "binance_ws_system_consumer_error",
                        f"Error processing {self.product_type} system event: {exc}",
                        level=30,
                    )
                finally:
                    if handle is not None and hasattr(handle, "is_released") and not handle.is_released:
                        await handle.release()
                    self._system_queue.task_done()

            if not had_work:
                try:
                    await asyncio.sleep(0.005)
                except asyncio.CancelledError:
                    break
            else:
                await asyncio.sleep(0)

    async def _handle_binance_message(self, msg: dict[str, Any]) -> None:
        """Direct dispatch entrypoint for testing or synchronous simulation."""
        now_ms = int(time.time() * 1000)
        self._last_frame_mono = self.clock()
        self._diagnostics.last_frame_received_ms = now_ms
        if "ping" in msg:
            ping_id = msg["ping"]
            self._diagnostics.last_app_ping_ms = now_ms
            self._diagnostics.last_server_ping_ms = now_ms
            self._diagnostics.app_heartbeat_status = "HEALTHY"
            self._diagnostics.heartbeat_status = "HEALTHY"
            # Crucial: Application text ping must NEVER set control_heartbeat_status!
            if self._ws is not None:
                try:
                    await self._ws.send(json.dumps({"pong": ping_id}))
                    self._subscription_scheduler.record_control_frame()
                    now_pong_ms = int(time.time() * 1000)
                    self._diagnostics.last_app_pong_ms = now_pong_ms
                    self._diagnostics.last_client_pong_ms = now_pong_ms
                except Exception:
                    pass
            return

        # Check subscription ACK response
        if "id" in msg and msg.get("id") in self._pending_ack_subscriptions:
            req_id = msg["id"]
            streams = self._pending_ack_subscriptions.pop(req_id)
            if "error" in msg:
                log_event(
                    "binance_ws_sub_rejected",
                    f"Subscription rejected by Binance: {msg['error']}",
                    level=30,
                    details={"id": req_id, "error": msg["error"]},
                )
            else:
                self._confirmed_streams.update(streams)
                log_event(
                    "binance_ws_sub_confirmed",
                    f"Subscription confirmed by Binance for {len(streams)} streams (id={req_id})",
                    level=20,
                    details={"id": req_id, "streams": streams, "total_confirmed": len(self._confirmed_streams)},
                )
            return

        if msg.get("e") == "serverShutdown" or msg.get("notice") == "serverShutdown":
            await self._dispatch_feed_interruption(
                BinanceFeedInterruptionEvent(
                    provider="BINANCE",
                    product_type=self.product_type,
                    interruption_type="SESSION_ROTATION_24H",
                    start_time_ms=now_ms,
                    applicable_integrity_status="DEGRADED_DISCONNECT_GAP",
                    recovery_fidelity="COMPLETENESS_UNKNOWN",
                    details="Binance serverShutdown notification received",
                )
            )
            await self._force_reconnect("SERVER_SHUTDOWN")
            return

        data = msg.get("data") if ("stream" in msg and "data" in msg) else msg
        if not isinstance(data, dict):
            return
        event_type = str(data.get("e") or "")
        await self._dispatch_message(event_type, data, now_ms, None, None)

    async def _dispatch_message(
        self,
        event_type: str,
        data: dict[str, Any],
        recv_ms: int,
        sub: BinanceSubscription | None,
        handle: ByteReservationHandle | None = None,
    ) -> bool:
        """Dispatch a single decompressed and verified event to downstream callbacks.

        Returns True if reservation ownership was retained by a downstream buffer, False otherwise.
        """
        if sub is None:
            raw_sym = str(data.get("s", "")).upper()
            if raw_sym:
                for s in self._subscriptions.values():
                    if s.raw_symbol == raw_sym or s.symbol == raw_sym:
                        sub = s
                        break
        if sub is None:
            return False

        inst_tracker = self._feed_trackers.get(sub.instrument_id)
        now_mono = self.clock()

        # 1. Level 2 Depth Update
        if event_type == "depthUpdate":
            if inst_tracker is not None:
                inst_tracker.last_depth_time_ms = int(data.get("E", recv_ms))
                inst_tracker.last_depth_receive_ms = recv_ms
                inst_tracker.last_depth_receive_mono = now_mono
                inst_tracker.last_depth_u = int(data.get("u", 0))
                inst_tracker.feed_status = "HEALTHY"
                inst_tracker.suspected_silence_since_ms = None

            if self.on_depth_callback is not None:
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
                if self._depth_cb_accepts_recv_ms:
                    retained = await self.on_depth_callback(
                        self.product_type,
                        sub.instrument_id,
                        "depth-update",
                        depth_payload,
                        recv_ms,
                        handle,
                    )
                    return bool(retained)
                else:
                    await self.on_depth_callback(
                        self.product_type,
                        sub.instrument_id,
                        "depth-update",
                        depth_payload,
                        recv_ms,
                    )
                    return False
            return False

        # 2. USD-M Futures Aggregated Trade Execution (BIN-02 & BIN-06)
        elif event_type == "aggTrade":
            is_valid, parsed, err_msg = validate_binance_agg_trade_metadata(data, recv_ms)
            if not is_valid:
                self.malformed_metadata_count += 1
                log_event(
                    "binance_agg_trade_malformed",
                    f"Malformed aggTrade dropped for {sub.symbol}: {err_msg}; raw={data}",
                    level=20,
                )
                return False

            # BIN-04: Ingestion-level native identity deduplication
            dedup_res = self.deduplicator.check_and_record(
                product_type=self.product_type,
                instrument_id=sub.instrument_id,
                event_type="aggTrade",
                native_id=parsed["agg_trade_id"],
                price=parsed["price"],
                quantity=parsed["quantity"],
                is_buyer_maker=parsed["is_buyer_maker"],
                timestamp_ms=parsed["trade_time_ms"],
            )
            if not dedup_res.is_accepted:
                self.dropped_messages_count += 1
                if dedup_res.is_conflict:
                    self.conflicting_duplicate_trades_count += 1
                else:
                    self.duplicate_trades_count += 1
                return False

            if inst_tracker is not None:
                inst_tracker.last_trade_time_ms = parsed["trade_time_ms"]
                inst_tracker.last_trade_receive_ms = recv_ms
                inst_tracker.last_trade_receive_mono = now_mono
                inst_tracker.last_trade_id = parsed["agg_trade_id"]
                inst_tracker.feed_status = "HEALTHY"
                inst_tracker.suspected_silence_since_ms = None

            if self.on_trade_callback is not None:
                trade_event = NormalizedTradeEvent(
                    instrument_id=sub.instrument_id,
                    symbol=sub.symbol,
                    provider="BINANCE",
                    product_type=self.product_type,
                    provider_pair=sub.raw_symbol,
                    trade_id=parsed["agg_trade_id"],
                    has_explicit_trade_id=True,
                    price=parsed["price"],
                    quantity=parsed["quantity"],  # Exact aggregated quantity preserved; never multiplied
                    timestamp_ms=parsed["trade_time_ms"],
                    receive_timestamp_ms=recv_ms,
                    is_buyer_maker=parsed["is_buyer_maker"],
                    is_aggregated=True,
                    first_trade_id=parsed["first_trade_id"],
                    last_trade_id=parsed["last_trade_id"],
                    underlying_trade_count=parsed["underlying_trade_count"],
                    raw_metadata={
                        "e": "aggTrade",
                        "a": parsed["agg_trade_id"],
                        "f": parsed["first_trade_id"],
                        "l": parsed["last_trade_id"],
                        "underlying_trade_count": parsed["underlying_trade_count"],
                        "E": parsed["event_time_ms"],
                        "q": parsed["quantity"],
                        **({"nq": parsed["nq"]} if parsed.get("nq") is not None else {}),
                        "_dedup_checked": True,
                    },
                )
                await self.on_trade_callback(trade_event)

        # 3. Spot Individual Trade Execution (BIN-04)
        elif event_type == "trade":
            raw_t = data.get("t")
            raw_p = data.get("p")
            raw_q = data.get("q")
            try:
                trade_id_num = int(raw_t) if raw_t is not None else None
                if trade_id_num is None or trade_id_num <= 0:
                    raise ValueError(f"Invalid non-positive trade id ('t'={raw_t})")
                price = float(raw_p) if raw_p is not None else 0.0
                quantity = float(raw_q) if raw_q is not None else 0.0
                if not math.isfinite(price) or price <= 0:
                    raise ValueError(f"Invalid price ('p'={raw_p})")
                if not math.isfinite(quantity) or quantity <= 0:
                    raise ValueError(f"Invalid quantity ('q'={raw_q})")
            except (ValueError, TypeError) as err:
                self.malformed_metadata_count += 1
                log_event(
                    "binance_trade_malformed",
                    f"Malformed Spot trade dropped for {sub.symbol}: {err}; raw={data}",
                    level=20,
                )
                return False

            trade_time_ms = int(data.get("T") or data.get("E") or recv_ms)
            trade_id_str = str(trade_id_num)
            event_time_ms = int(data.get("E") or recv_ms)
            is_buyer_maker = bool(data.get("m", False))

            # BIN-04: Ingestion-level native identity deduplication
            dedup_res = self.deduplicator.check_and_record(
                product_type=self.product_type,
                instrument_id=sub.instrument_id,
                event_type="trade",
                native_id=trade_id_str,
                price=price,
                quantity=quantity,
                is_buyer_maker=is_buyer_maker,
                timestamp_ms=trade_time_ms,
            )
            if not dedup_res.is_accepted:
                self.dropped_messages_count += 1
                if dedup_res.is_conflict:
                    self.conflicting_duplicate_trades_count += 1
                else:
                    self.duplicate_trades_count += 1
                return False

            if inst_tracker is not None:
                inst_tracker.last_trade_time_ms = trade_time_ms
                inst_tracker.last_trade_receive_ms = recv_ms
                inst_tracker.last_trade_receive_mono = now_mono
                inst_tracker.last_trade_id = trade_id_str
                inst_tracker.feed_status = "HEALTHY"
                inst_tracker.suspected_silence_since_ms = None

            if self.on_trade_callback is not None:
                trade_event = NormalizedTradeEvent(
                    instrument_id=sub.instrument_id,
                    symbol=sub.symbol,
                    provider="BINANCE",
                    product_type=self.product_type,
                    provider_pair=sub.raw_symbol,
                    trade_id=trade_id_str,
                    has_explicit_trade_id=True,
                    price=price,
                    quantity=quantity,
                    timestamp_ms=trade_time_ms,
                    receive_timestamp_ms=recv_ms,
                    is_buyer_maker=is_buyer_maker,
                    is_aggregated=False,
                    first_trade_id=None,
                    last_trade_id=None,
                    underlying_trade_count=1,
                    raw_metadata={
                        "e": "trade",
                        "t": trade_id_str,
                        "E": event_time_ms,
                        "_dedup_checked": True,
                    },
                )
                await self.on_trade_callback(trade_event)

        # 4. Candlestick (Kline) update
        elif event_type == "kline":
            if inst_tracker is not None:
                inst_tracker.last_kline_receive_ms = recv_ms
                inst_tracker.last_kline_receive_mono = now_mono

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

    async def _watchdog_loop(self) -> None:
        """Periodic background watchdog verifying connection age, heartbeat, and feed activity."""
        while not self._stop_event.is_set():
            try:
                await asyncio.sleep(0.5)
            except asyncio.CancelledError:
                break
            if not self._is_running:
                break
            try:
                await self._check_watchdog_iteration()
            except Exception as exc:
                log_event("binance_watchdog_error", f"Error in Binance watchdog check: {exc}", level=20)

    async def _check_watchdog_iteration(self) -> None:
        """Single deterministic iteration of the watchdog checks."""
        now_mono = self.clock()
        now_ms = int(time.time() * 1000)

        # 1. Connection age rotation (24h)
        if self._state == "CONNECTED" and self._connected_at_mono > 0:
            session_age = now_mono - self._connected_at_mono
            self._diagnostics.session_age_sec = session_age
            if session_age >= self.max_connection_age_sec:
                log_event(
                    "binance_ws_24h_rotation",
                    f"Binance {self.product_type} session age ({session_age:.1f}s) exceeded limit ({self.max_connection_age_sec}s); triggering rotation.",
                )
                await self._dispatch_feed_interruption(
                    BinanceFeedInterruptionEvent(
                        provider="BINANCE",
                        product_type=self.product_type,
                        interruption_type="SESSION_ROTATION_24H",
                        start_time_ms=now_ms,
                        applicable_integrity_status="DEGRADED_DISCONNECT_GAP",
                        recovery_fidelity="COMPLETENESS_UNKNOWN",
                        details=f"24h session rotation triggered after {session_age:.1f}s",
                    )
                )
                await self._force_reconnect("SESSION_ROTATION_24H")
                return

        # 2. Heartbeat staleness timeout (60s) - skip when adapter has zero active subscriptions
        if self._state == "CONNECTED" and self._subscriptions and self._last_frame_mono > 0:
            time_since_frame = now_mono - self._last_frame_mono
            if time_since_frame > self.heartbeat_timeout_sec:
                if self._diagnostics.heartbeat_status != "STALE":
                    self._diagnostics.heartbeat_status = "STALE"
                    log_event(
                        "binance_ws_heartbeat_timeout",
                        f"Binance {self.product_type} heartbeat timeout ({time_since_frame:.1f}s > {self.heartbeat_timeout_sec}s); triggering reconnect.",
                        level=30,
                    )
                    await self._dispatch_feed_interruption(
                        BinanceFeedInterruptionEvent(
                            provider="BINANCE",
                            product_type=self.product_type,
                            interruption_type="HEARTBEAT_TIMEOUT",
                            start_time_ms=now_ms,
                            applicable_integrity_status="DEGRADED_DISCONNECT_GAP",
                            recovery_fidelity="COMPLETENESS_UNKNOWN",
                            details=f"No server ping or frame received for {time_since_frame:.1f}s",
                        )
                    )
                    await self._force_reconnect("HEARTBEAT_TIMEOUT")
                    return

        # 3. Per-instrument stream silence (30s)
        if self._state == "CONNECTED" and self._diagnostics.heartbeat_status == "HEALTHY":
            for inst_id, tracker in list(self._feed_trackers.items()):
                last_act_mono = max(
                    tracker.last_trade_receive_mono or 0.0,
                    tracker.last_depth_receive_mono or 0.0,
                    tracker.last_kline_receive_mono or 0.0,
                )
                if last_act_mono > 0:
                    silence_sec = now_mono - last_act_mono
                else:
                    silence_sec = (now_mono - self._connected_at_mono) if self._connected_at_mono > 0 else 0.0

                if silence_sec > self.silence_timeout_sec:
                    if tracker.feed_status == "HEALTHY":
                        tracker.feed_status = "SUSPECTED_STREAM_SILENCE"
                        tracker.suspected_silence_since_ms = now_ms
                        await self._dispatch_feed_interruption(
                            BinanceFeedInterruptionEvent(
                                provider="BINANCE",
                                product_type=self.product_type,
                                instrument_id=tracker.instrument_id,
                                symbol=tracker.symbol,
                                interruption_type="SUSPECTED_STREAM_SILENCE",
                                start_time_ms=now_ms,
                                last_known_trade_id=tracker.last_trade_id,
                                last_known_depth_update_id=tracker.last_depth_u,
                                applicable_integrity_status="DEGRADED_DISCONNECT_GAP",
                                recovery_fidelity="COMPLETENESS_UNKNOWN",
                                details=f"No updates received for {silence_sec:.1f}s while transport healthy",
                            )
                        )
                        if self.witness_verifier is not None:
                            asyncio.create_task(self._check_instrument_witness(tracker))

    async def _check_instrument_witness(self, tracker: BinanceInstrumentFeedTracker) -> None:
        """Query REST witness to determine if silence represents quiet market or feed interruption."""
        if self.witness_verifier is None:
            return
        try:
            witness = await self.witness_verifier(
                symbol=tracker.symbol,
                product_type=self.product_type,
                last_known_trade_id=tracker.last_trade_id,
                last_known_depth_update_id=tracker.last_depth_u,
            )
            if witness.has_data_gap:
                tracker.feed_status = "CONFIRMED_FEED_INTERRUPTION"
                await self._dispatch_feed_interruption(
                    BinanceFeedInterruptionEvent(
                        provider="BINANCE",
                        product_type=self.product_type,
                        instrument_id=tracker.instrument_id,
                        symbol=tracker.symbol,
                        interruption_type="CONFIRMED_FEED_INTERRUPTION",
                        start_time_ms=tracker.suspected_silence_since_ms or int(time.time() * 1000),
                        last_known_trade_id=tracker.last_trade_id,
                        last_known_depth_update_id=tracker.last_depth_u,
                        applicable_integrity_status="DEGRADED_DISCONNECT_GAP",
                        recovery_fidelity="COMPLETENESS_UNKNOWN",
                        details=f"REST witness confirmed exchange activity during stream silence: {witness.notes}",
                    )
                )
        except Exception as exc:
            log_event(
                "binance_witness_check_error",
                f"Witness verification failed for {tracker.instrument_id}: {exc}",
                level=20,
            )

    async def _force_reconnect(self, reason: str) -> None:
        """Initiate single active reconnect worker, guarding against concurrent reconnect attempts."""
        if self._reconnect_lock.locked():
            return
        async with self._reconnect_lock:
            if self._ws is not None:
                try:
                    await self._ws.close()
                except Exception:
                    pass
                self._ws = None

    async def _dispatch_feed_interruption(self, event: BinanceFeedInterruptionEvent) -> None:
        """Forward feed interruption incident event to registered callback without blocking."""
        if self.on_feed_interruption_callback is not None:
            try:
                res = self.on_feed_interruption_callback(event)
                if asyncio.iscoroutine(res):
                    await res
            except Exception as exc:
                log_event("binance_feed_interruption_dispatch_error", f"Feed interruption dispatch error: {exc}", level=20)

    def _dispatch_overflow_event(self, event: BinanceOverflowEvent) -> None:
        """Forward overflow event to registered callback without blocking."""
        if self.on_overflow_callback is not None:
            try:
                res = self.on_overflow_callback(event)
                if asyncio.iscoroutine(res):
                    asyncio.create_task(res)
            except Exception as exc:
                log_event("binance_overflow_callback_error", f"Overflow dispatch error: {exc}", level=20)

    @staticmethod
    def _map_event_type(event_type: str) -> Literal["TRADE", "AGG_TRADE", "DEPTH", "KLINE"]:
        if event_type == "depthUpdate":
            return "DEPTH"
        if event_type == "aggTrade":
            return "AGG_TRADE"
        if event_type == "trade":
            return "TRADE"
        if event_type == "kline":
            return "KLINE"
        return "TRADE"

    @staticmethod
    def _extract_timestamp(event_type: str, data: dict[str, Any], recv_ms: int) -> int:
        if event_type == "depthUpdate":
            return int(data.get("E", recv_ms))
        if event_type in ("aggTrade", "trade"):
            return int(data.get("T") or data.get("E") or recv_ms)
        if event_type == "kline":
            return int(data.get("k", {}).get("t", recv_ms))
        return recv_ms
