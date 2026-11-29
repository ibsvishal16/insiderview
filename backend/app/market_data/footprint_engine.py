"""Footprint Bid/Ask Trade Aggregation Engine & Recent-Trade Seeding (Phase 5.1 + 6.1).

Responsibilities:
- Convert genuine executed CoinDCX Spot & Futures trades (`NormalizedTradeEvent`) into
  price-level Bid/Ask/Delta Footprint clusters aligned to exact instrument tick sizes.
- Classify aggressor side strictly from verified exchange maker flags (`is_buyer_maker`):
  - `is_buyer_maker == False` (`m = 0`): Buyer is aggressive taker -> ASK volume.
  - `is_buyer_maker == True` (`m = 1`): Buyer is passive maker (seller is taker) -> BID volume.
  - `is_buyer_maker is None`: Missing/ambiguous maker flag -> UNCLASSIFIED volume (never fabricated).
- Enforce strict Spot (`COINDCX:SPOT:*`) vs Futures (`COINDCX:FUTURES:*`) isolation.
- Reject non-executed-trade quotes (e.g. EXNESS_API / FOREX quotes).
- Support deduplicated replay, out-of-order trade insertion into historical/open buckets,
  deterministic UTC timeframe boundaries (`compute_utc_bucket_start_ms`), and batched dirty flush.
- Document and preserve honest provenance when historical tick replay is unavailable.
"""

from __future__ import annotations

from collections import OrderedDict
from dataclasses import dataclass, field
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation, ROUND_FLOOR
import math
from typing import Any, Literal

import httpx
from pydantic import BaseModel, Field

from app.market_data.http_pool import borrowed_http_client

from app.db import (
    FootprintCandleStatusInput,
    FootprintClusterInput,
    is_valid_timeframe,
)
from app.market_data.aggregator import compute_utc_bucket_end_ms, compute_utc_bucket_start_ms
from app.market_data.coindcx_candles import normalize_timestamp_ms
from app.market_data.trade_processor import NormalizedTradeEvent, ProductTypeLiteral

AggressorSideLiteral = Literal["ASK", "BID", "UNCLASSIFIED"]
SUPPORTED_FOOTPRINT_PRODUCT_TYPES = ("SPOT", "FUTURES", "STOCK", "OPTIONS", "INDEX")
SUPPORTED_FOOTPRINT_PROVIDERS = ("COINDCX", "BINANCE", "FYERS")

COINDCX_SPOT_RECENT_TRADES_URL = "https://public.coindcx.com/market_data/trade_history"
COINDCX_FUTURES_RECENT_TRADES_URL = (
    "https://api.coindcx.com/exchange/v1/derivatives/futures/data/trades"
)


def map_price_to_tick_level(price: float, tick_size: float) -> float:
    """Map an executed trade price onto the exact discrete tick-size floor level via Decimal math.

    Avoids IEEE-754 floating-point drift (e.g. `73693.50000000001`).
    """
    if not math.isfinite(price) or price <= 0:
        raise ValueError(f"Price must be finite and positive, got {price}")
    if not math.isfinite(tick_size) or tick_size <= 0:
        raise ValueError(f"Tick size must be finite and positive, got {tick_size}")

    try:
        p_dec = Decimal(str(price))
        tick_dec = Decimal(str(tick_size)).normalize()
        step_index = (p_dec / tick_dec).to_integral_value(rounding=ROUND_FLOOR)
        snapped = step_index * tick_dec
        exp = tick_dec.as_tuple().exponent
        decimals = abs(exp) if isinstance(exp, int) and exp < 0 else 0
        quant = Decimal(10) ** (-decimals) if decimals > 0 else Decimal(1)
        result = float(snapped.quantize(quant))
        if result <= 0:
            # Extremely tiny prices near zero floor to minimum tick size
            return float(tick_dec)
        return result
    except (InvalidOperation, ValueError) as exc:
        raise ValueError(f"Invalid decimal conversion for price={price}, tick_size={tick_size}") from exc


def classify_aggressor_side(is_buyer_maker: bool | None) -> AggressorSideLiteral:
    """Classify taker side strictly from exchange `is_buyer_maker` (`m`) semantics.

    Returns `'UNCLASSIFIED'` when `is_buyer_maker` is missing or ambiguous rather than inventing
    synthetic Bid/Ask volume.
    """
    if is_buyer_maker is False:
        return "ASK"
    if is_buyer_maker is True:
        return "BID"
    return "UNCLASSIFIED"


@dataclass
class FootprintPriceCluster:
    """Mutable live price-level Bid/Ask/Delta accumulator inside a single candle bucket."""

    price_level: float
    bid_volume: float = 0.0
    ask_volume: float = 0.0
    unclassified_volume: float = 0.0
    trade_count: int = 0
    bid_trade_count: int = 0
    ask_trade_count: int = 0
    unclassified_trade_count: int = 0
    updated_at_ms: int = 0

    @property
    def delta(self) -> float:
        return self.ask_volume - self.bid_volume

    @property
    def total_volume(self) -> float:
        return self.bid_volume + self.ask_volume + self.unclassified_volume

    def apply_trade(self, *, quantity: float, side: AggressorSideLiteral, ts_ms: int) -> None:
        if side == "ASK":
            self.ask_volume += quantity
            self.ask_trade_count += 1
        elif side == "BID":
            self.bid_volume += quantity
            self.bid_trade_count += 1
        else:
            self.unclassified_volume += quantity
            self.unclassified_trade_count += 1
        self.trade_count += 1
        if ts_ms > self.updated_at_ms:
            self.updated_at_ms = ts_ms

    def to_dict(self) -> dict[str, Any]:
        return {
            "priceLevel": self.price_level,
            "bidVolume": round(self.bid_volume, 10),
            "askVolume": round(self.ask_volume, 10),
            "unclassifiedVolume": round(self.unclassified_volume, 10),
            "delta": round(self.delta, 10),
            "totalVolume": round(self.total_volume, 10),
            "tradeCount": self.trade_count,
            "buyTradeCount": self.ask_trade_count,
            "sellTradeCount": self.bid_trade_count,
            "unclassifiedTradeCount": self.unclassified_trade_count,
        }


@dataclass
class FootprintCandleBucket:
    """Tracks all price-level clusters and provenance for a single `(instrument_id, timeframe, candle_open_ms)`."""

    instrument_id: str
    symbol: str
    provider: str
    product_type: ProductTypeLiteral
    timeframe: str
    candle_open_ms: int
    tick_size: float
    provenance: str
    completeness_status: str = "PARTIAL_LIVE_SESSION"
    capture_start_ms: int | None = None
    last_trade_ms: int | None = None
    is_complete: bool = False
    has_missing_data: bool = False
    updated_at_ms: int = 0
    levels: dict[float, FootprintPriceCluster] = field(default_factory=dict)

    @property
    def total_bid_volume(self) -> float:
        return sum(lv.bid_volume for lv in self.levels.values())

    @property
    def total_ask_volume(self) -> float:
        return sum(lv.ask_volume for lv in self.levels.values())

    @property
    def total_unclassified_volume(self) -> float:
        return sum(lv.unclassified_volume for lv in self.levels.values())

    @property
    def total_volume(self) -> float:
        return self.total_bid_volume + self.total_ask_volume + self.total_unclassified_volume

    @property
    def candle_delta(self) -> float:
        return self.total_ask_volume - self.total_bid_volume

    @property
    def trade_count(self) -> int:
        return sum(lv.trade_count for lv in self.levels.values())

    @property
    def buy_trade_count(self) -> int:
        return sum(lv.ask_trade_count for lv in self.levels.values())

    @property
    def sell_trade_count(self) -> int:
        return sum(lv.bid_trade_count for lv in self.levels.values())

    @property
    def unclassified_trade_count(self) -> int:
        return sum(lv.unclassified_trade_count for lv in self.levels.values())

    def resolve_aggressor_classification(self) -> str:
        tc = self.trade_count
        uc = self.unclassified_trade_count
        if tc == 0 or uc == 0:
            return "EXCHANGE_MAKER_FLAG"
        if uc >= tc:
            return "UNAVAILABLE"
        return "PARTIAL_UNCLASSIFIED"

    def to_dict(self) -> dict[str, Any]:
        sorted_levels = [self.levels[k].to_dict() for k in sorted(self.levels.keys())]
        return {
            "instrumentId": self.instrument_id,
            "symbol": self.symbol,
            "provider": self.provider,
            "productType": self.product_type,
            "timeframe": self.timeframe,
            "candleOpenMs": self.candle_open_ms,
            "tickSize": self.tick_size,
            "captureStartMs": self.capture_start_ms,
            "lastTradeMs": self.last_trade_ms,
            "totalBidVolume": round(self.total_bid_volume, 10),
            "totalAskVolume": round(self.total_ask_volume, 10),
            "totalUnclassifiedVolume": round(self.total_unclassified_volume, 10),
            "candleDelta": round(self.candle_delta, 10),
            "totalVolume": round(self.total_volume, 10),
            "tradeCount": self.trade_count,
            "buyTradeCount": self.buy_trade_count,
            "sellTradeCount": self.sell_trade_count,
            "unclassifiedTradeCount": self.unclassified_trade_count,
            "provenance": self.provenance,
            "aggressorClassification": self.resolve_aggressor_classification(),
            "completenessStatus": self.completeness_status,
            "isComplete": self.is_complete,
            "hasMissingData": self.has_missing_data,
            "updatedAtMs": self.updated_at_ms,
            "levels": sorted_levels,
        }


@dataclass
class FootprintSeriesState:
    """In-memory bounded Footprint cluster store for a single `(instrument_id, timeframe)`."""

    instrument_id: str
    symbol: str
    provider: str
    product_type: ProductTypeLiteral
    timeframe: str
    tick_size: float
    capture_started_ms: int
    buckets: OrderedDict[int, FootprintCandleBucket] = field(default_factory=OrderedDict)
    seen_trade_ids: OrderedDict[str, None] = field(default_factory=OrderedDict)

    def mark_trade_seen(self, trade_id: str, max_ids: int = 8192) -> bool:
        if trade_id in self.seen_trade_ids:
            return False
        self.seen_trade_ids[trade_id] = None
        if len(self.seen_trade_ids) > max_ids:
            self.seen_trade_ids.popitem(last=False)
        return True


class FootprintUpdateResult(BaseModel):
    """Emitted when an executed trade updates a price-level cluster."""

    instrument_id: str
    symbol: str
    product_type: ProductTypeLiteral
    timeframe: str
    candle_open_ms: int
    price_level: float
    tick_size: float
    cluster: dict[str, Any]
    candle: dict[str, Any]
    was_rollover: bool = False
    was_out_of_order: bool = False
    completed_candles: list[dict[str, Any]] = Field(default_factory=list)


class FootprintAggregatorEngine:
    """Aggregates verified executed trades into discrete Bid/Ask/Delta clusters across timeframes."""

    def __init__(
        self,
        *,
        max_series: int = 64,
        max_candles_per_series: int = 240,
        max_dedup_ids_per_series: int = 8192,
    ) -> None:
        self.max_series = max(8, max_series)
        self.max_candles_per_series = max(20, max_candles_per_series)
        self.max_dedup_ids_per_series = max(256, max_dedup_ids_per_series)
        self._series: OrderedDict[tuple[str, str], FootprintSeriesState] = OrderedDict()
        # Dirty records queued for batched async WAL persistence:
        # key = (instrument_id, timeframe, candle_open_ms, price_level)
        self._dirty_clusters: dict[tuple[str, str, int, float], FootprintClusterInput] = {}
        # key = (instrument_id, timeframe, candle_open_ms)
        self._dirty_statuses: dict[tuple[str, str, int], FootprintCandleStatusInput] = {}

    def register_series(
        self,
        *,
        instrument_id: str,
        symbol: str,
        product_type: ProductTypeLiteral,
        timeframe: str,
        tick_size: float,
        provider: str = "COINDCX",
        capture_started_ms: int | None = None,
    ) -> FootprintSeriesState:
        """Initialize or retrieve a series tracker with validated instrument & tick size."""
        if product_type not in SUPPORTED_FOOTPRINT_PRODUCT_TYPES:
            raise ValueError(f"Footprint engine supports executed Spot/Futures/Equity trades only, got {product_type}")
        if not is_valid_timeframe(timeframe):
            raise ValueError(f"Unsupported timeframe: {timeframe}")
        if not math.isfinite(tick_size) or tick_size <= 0:
            raise ValueError(f"Instrument tick_size must be positive finite, got {tick_size}")

        key = (instrument_id.upper(), timeframe)
        existing = self._series.get(key)
        if existing is not None:
            if capture_started_ms is not None:
                existing.capture_started_ms = capture_started_ms
            self._series.move_to_end(key)
            return existing

        now_ms = (
            capture_started_ms
            if capture_started_ms is not None
            else int(datetime.now(timezone.utc).timestamp() * 1000)
        )
        state = FootprintSeriesState(
            instrument_id=instrument_id.upper(),
            symbol=symbol.upper(),
            provider=provider.upper(),
            product_type=product_type,
            timeframe=timeframe,
            tick_size=float(tick_size),
            capture_started_ms=now_ms,
        )
        self._series[key] = state
        while len(self._series) > self.max_series:
            self._series.popitem(last=False)
        return state

    def apply_trade(
        self,
        trade: NormalizedTradeEvent,
        *,
        provenance_override: str | None = None,
        completeness_override: str | None = None,
        force_missing_data: bool = False,
    ) -> list[FootprintUpdateResult]:
        """Aggregate a single validated trade into every registered timeframe for its instrument."""
        if trade.product_type not in SUPPORTED_FOOTPRINT_PRODUCT_TYPES:
            return []
        if trade.provider.upper() not in SUPPORTED_FOOTPRINT_PROVIDERS:
            return []
        if (
            not math.isfinite(trade.price)
            or trade.price <= 0
            or not math.isfinite(trade.quantity)
            or trade.quantity <= 0
            or trade.timestamp_ms <= 0
        ):
            return []

        inst_id = trade.instrument_id.upper()
        matching_states = [
            st for (s_inst, _), st in self._series.items() if s_inst == inst_id
        ]
        results: list[FootprintUpdateResult] = []
        side = classify_aggressor_side(trade.is_buyer_maker)
        now_ms = max(trade.receive_timestamp_ms, int(datetime.now(timezone.utc).timestamp() * 1000))

        for state in matching_states:
            # Strict product & symbol isolation
            if state.product_type != trade.product_type:
                continue
            if not state.mark_trade_seen(trade.trade_id, max_ids=self.max_dedup_ids_per_series):
                continue

            price_level = map_price_to_tick_level(trade.price, state.tick_size)
            bucket_open_ms = compute_utc_bucket_start_ms(trade.timestamp_ms, state.timeframe)
            bucket_end_ms = compute_utc_bucket_end_ms(bucket_open_ms, state.timeframe)

            latest_open_ms = next(reversed(state.buckets)) if state.buckets else None
            was_rollover = bool(latest_open_ms is not None and bucket_open_ms > latest_open_ms)
            was_out_of_order = bool(latest_open_ms is not None and bucket_open_ms < latest_open_ms)

            finalized_candles: list[dict[str, Any]] = []
            if was_rollover:
                # Finalize previous open buckets prior to new candle bucket
                for prev_open, prev_bucket in state.buckets.items():
                    if prev_open < bucket_open_ms and not prev_bucket.is_complete:
                        prev_bucket.is_complete = True
                        if prev_bucket.completeness_status == "DEGRADED_LOCAL_OVERFLOW":
                            # Retain DEGRADED_LOCAL_OVERFLOW explicitly across rollover!
                            pass
                        elif prev_bucket.has_missing_data:
                            prev_bucket.completeness_status = "PARTIAL_RECONNECT_GAP"
                        elif (
                            prev_bucket.capture_start_ms is not None
                            and prev_bucket.capture_start_ms <= prev_open + 1_000
                            and prev_bucket.provenance != "COINDCX_RECENT_REST_BACKFILL"
                        ):
                            prev_bucket.completeness_status = "COMPLETE_LIVE"
                        else:
                            prev_bucket.completeness_status = "PARTIAL_LIVE_SESSION"
                        prev_bucket.updated_at_ms = now_ms
                        self._mark_bucket_dirty(prev_bucket)
                        finalized_candles.append(prev_bucket.to_dict())

            bucket = state.buckets.get(bucket_open_ms)
            default_prov = provenance_override or f"{state.provider}_{state.product_type}_LIVE_WS"
            if bucket is None:
                started_during_candle = state.capture_started_ms > bucket_open_ms + 1_000
                has_missing = force_missing_data or started_during_candle
                comp_status = completeness_override or (
                    "RECENT_TRADES_ONLY"
                    if default_prov == "COINDCX_RECENT_REST_BACKFILL"
                    else "PARTIAL_LIVE_SESSION"
                    if has_missing
                    else "COMPLETE_LIVE"
                )
                bucket = FootprintCandleBucket(
                    instrument_id=state.instrument_id,
                    symbol=state.symbol,
                    provider=state.provider,
                    product_type=state.product_type,
                    timeframe=state.timeframe,
                    candle_open_ms=bucket_open_ms,
                    tick_size=state.tick_size,
                    provenance=default_prov,
                    completeness_status=comp_status,
                    capture_start_ms=min(state.capture_started_ms, trade.timestamp_ms),
                    last_trade_ms=trade.timestamp_ms,
                    is_complete=bool(was_out_of_order and latest_open_ms is not None and bucket_end_ms <= latest_open_ms),
                    has_missing_data=has_missing,
                    updated_at_ms=now_ms,
                )
                state.buckets[bucket_open_ms] = bucket
                # Keep buckets sorted by ascending candle_open_ms
                if was_out_of_order:
                    sorted_items = sorted(state.buckets.items(), key=lambda kv: kv[0])
                    state.buckets = OrderedDict(sorted_items)
                while len(state.buckets) > self.max_candles_per_series:
                    state.buckets.popitem(last=False)
            else:
                if bucket.completeness_status == "DEGRADED_LOCAL_OVERFLOW":
                    # Cannot silently revert to complete!
                    bucket.has_missing_data = True
                elif (
                    bucket.provenance == "COINDCX_RECENT_REST_BACKFILL"
                    and default_prov.endswith("_LIVE_WS")
                ):
                    bucket.provenance = default_prov
                    bucket.completeness_status = "PARTIAL_LIVE_SESSION"
                if force_missing_data:
                    bucket.has_missing_data = True
                if bucket.capture_start_ms is None or trade.timestamp_ms < bucket.capture_start_ms:
                    bucket.capture_start_ms = trade.timestamp_ms
                if bucket.last_trade_ms is None or trade.timestamp_ms > bucket.last_trade_ms:
                    bucket.last_trade_ms = trade.timestamp_ms
                bucket.updated_at_ms = now_ms

            cluster = bucket.levels.get(price_level)
            if cluster is None:
                cluster = FootprintPriceCluster(price_level=price_level, updated_at_ms=now_ms)
                bucket.levels[price_level] = cluster
            cluster.apply_trade(quantity=trade.quantity, side=side, ts_ms=now_ms)

            self._mark_cluster_dirty(bucket, cluster)
            self._mark_bucket_dirty(bucket)

            results.append(
                FootprintUpdateResult(
                    instrument_id=state.instrument_id,
                    symbol=state.symbol,
                    product_type=state.product_type,
                    timeframe=state.timeframe,
                    candle_open_ms=bucket_open_ms,
                    price_level=price_level,
                    tick_size=state.tick_size,
                    cluster=cluster.to_dict(),
                    candle=bucket.to_dict(),
                    was_rollover=was_rollover,
                    was_out_of_order=was_out_of_order,
                    completed_candles=finalized_candles,
                )
            )
        return results

    def mark_reconnect_gap(
        self,
        *,
        instrument_id: str,
        timeframe: str | None = None,
        gap_start_ms: int,
        gap_end_ms: int,
    ) -> list[dict[str, Any]]:
        """Mark buckets overlapping a WebSocket disconnect outage as incomplete (`PARTIAL_RECONNECT_GAP`)."""
        inst_upper = instrument_id.upper()
        affected: list[dict[str, Any]] = []
        now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)

        for (s_inst, s_tf), state in self._series.items():
            if s_inst != inst_upper:
                continue
            if timeframe is not None and s_tf != timeframe:
                continue
            start_bucket = compute_utc_bucket_start_ms(max(1, gap_start_ms), s_tf)
            end_bucket = compute_utc_bucket_start_ms(max(1, gap_end_ms), s_tf)
            for b_open, bucket in state.buckets.items():
                if start_bucket <= b_open <= end_bucket:
                    bucket.has_missing_data = True
                    bucket.completeness_status = "PARTIAL_RECONNECT_GAP"
                    bucket.updated_at_ms = now_ms
                    self._mark_bucket_dirty(bucket)
                    for lv in bucket.levels.values():
                        self._mark_cluster_dirty(bucket, lv)
                    affected.append(bucket.to_dict())
        return affected

    def mark_local_overflow(
        self,
        instrument_id: str,
        timestamp_ms: int | None = None,
        timeframe: str | None = None,
    ) -> list[dict[str, Any]]:
        """Degrade footprint bucket(s) corresponding to a dropped local trade.

        Guarantees:
        - Maps timestamp_ms to exact candle bucket across all registered timeframes for the instrument.
        - Sets has_missing_data = True and completeness_status = 'DEGRADED_LOCAL_OVERFLOW'.
        - Preserves existing lifecycle: if already closed (is_complete == True), it remains closed.
        - Supports retroactive degradation of closed buckets.
        - Cannot revert to complete upon subsequent trade arrivals.
        - Marks bucket and its clusters dirty for SQLite persistence.
        - Returns list of modified footprint bucket dictionaries.
        """
        inst_upper = instrument_id.strip().upper()
        if timestamp_ms is None or timestamp_ms <= 0 or not math.isfinite(timestamp_ms):
            # Exact event-time bucket identification is impossible.
            # Do not invent an affected bucket or arbitrarily degrade unrelated candles.
            return []

        affected: list[dict[str, Any]] = []
        now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)

        for (s_inst, s_tf), state in self._series.items():
            if s_inst != inst_upper:
                continue
            if timeframe is not None and s_tf != timeframe:
                continue

            target_open_ms = compute_utc_bucket_start_ms(timestamp_ms, s_tf)

            bucket = state.buckets.get(target_open_ms)
            if bucket is None:
                b_end = compute_utc_bucket_end_ms(target_open_ms, s_tf)
                bucket = FootprintCandleBucket(
                    instrument_id=state.instrument_id,
                    symbol=state.symbol,
                    provider=state.provider,
                    product_type=state.product_type,
                    timeframe=state.timeframe,
                    candle_open_ms=target_open_ms,
                    tick_size=state.tick_size,
                    provenance=f"{state.provider}_{state.product_type}_LIVE_WS",
                    completeness_status="DEGRADED_LOCAL_OVERFLOW",
                    capture_start_ms=target_open_ms,
                    last_trade_ms=target_open_ms,
                    is_complete=bool(b_end <= now_ms),
                    has_missing_data=True,
                    updated_at_ms=now_ms,
                )
                state.buckets[target_open_ms] = bucket
                sorted_items = sorted(state.buckets.items(), key=lambda kv: kv[0])
                state.buckets = OrderedDict(sorted_items)
            else:
                bucket.has_missing_data = True
                bucket.completeness_status = "DEGRADED_LOCAL_OVERFLOW"
                bucket.updated_at_ms = now_ms

            self._mark_bucket_dirty(bucket)
            for lv in bucket.levels.values():
                self._mark_cluster_dirty(bucket, lv)
            affected.append(bucket.to_dict())

        return affected

    def get_candles(
        self,
        instrument_id: str,
        timeframe: str,
        start_time_ms: int | None = None,
        end_time_ms: int | None = None,
    ) -> list[dict[str, Any]]:
        state = self._series.get((instrument_id.upper(), timeframe))
        if state is None:
            return []
        out: list[dict[str, Any]] = []
        for open_ms, bucket in state.buckets.items():
            if start_time_ms is not None and open_ms < start_time_ms:
                continue
            if end_time_ms is not None and open_ms > end_time_ms:
                continue
            out.append(bucket.to_dict())
        return out

    def get_latest_candle(self, *, instrument_id: str, timeframe: str) -> dict[str, Any] | None:
        state = self._series.get((instrument_id.upper(), timeframe))
        if state is None or not state.buckets:
            return None
        latest_open = next(reversed(state.buckets))
        return state.buckets[latest_open].to_dict()

    def drain_dirty_batches(
        self,
    ) -> tuple[list[FootprintClusterInput], list[FootprintCandleStatusInput]]:
        """Atomically drain queued dirty clusters & candle statuses for WAL batch persistence."""
        if not self._dirty_clusters and not self._dirty_statuses:
            return [], []
        clusters = list(self._dirty_clusters.values())
        statuses = list(self._dirty_statuses.values())
        self._dirty_clusters.clear()
        self._dirty_statuses.clear()
        return clusters, statuses

    def requeue_dirty_batches(
        self,
        clusters: list[FootprintClusterInput],
        statuses: list[FootprintCandleStatusInput],
    ) -> None:
        """Restore unpersisted clusters & statuses upon database write failure to prevent lost degradation."""
        for c in clusters:
            key = (c.instrument_id, c.timeframe, c.candle_open_ms, c.price_level)
            if key not in self._dirty_clusters:
                self._dirty_clusters[key] = c
        for s in statuses:
            key = (s.instrument_id, s.timeframe, s.candle_open_ms)
            if key not in self._dirty_statuses:
                self._dirty_statuses[key] = s

    def pending_dirty_count(self) -> int:
        return len(self._dirty_clusters) + len(self._dirty_statuses)

    def _mark_cluster_dirty(
        self, bucket: FootprintCandleBucket, cluster: FootprintPriceCluster
    ) -> None:
        key = (
            bucket.instrument_id,
            bucket.timeframe,
            bucket.candle_open_ms,
            cluster.price_level,
        )
        aggr_cls = bucket.resolve_aggressor_classification()
        self._dirty_clusters[key] = FootprintClusterInput(
            instrument_id=bucket.instrument_id,
            symbol=bucket.symbol,
            provider=bucket.provider,
            product_type=bucket.product_type,
            timeframe=bucket.timeframe,
            candle_open_ms=bucket.candle_open_ms,
            price_level=cluster.price_level,
            tick_size=bucket.tick_size,
            bid_volume=cluster.bid_volume,
            ask_volume=cluster.ask_volume,
            unclassified_volume=cluster.unclassified_volume,
            delta=cluster.delta,
            total_volume=cluster.total_volume,
            trade_count=cluster.trade_count,
            unclassified_trade_count=cluster.unclassified_trade_count,
            provenance=bucket.provenance,
            aggressor_classification=aggr_cls,
            is_complete=bucket.is_complete,
            has_missing_data=bucket.has_missing_data,
            updated_at_ms=cluster.updated_at_ms or bucket.updated_at_ms,
        )

    def _mark_bucket_dirty(self, bucket: FootprintCandleBucket) -> None:
        key = (bucket.instrument_id, bucket.timeframe, bucket.candle_open_ms)
        self._dirty_statuses[key] = FootprintCandleStatusInput(
            instrument_id=bucket.instrument_id,
            symbol=bucket.symbol,
            provider=bucket.provider,
            product_type=bucket.product_type,
            timeframe=bucket.timeframe,
            candle_open_ms=bucket.candle_open_ms,
            tick_size=bucket.tick_size,
            capture_start_ms=bucket.capture_start_ms,
            last_trade_ms=bucket.last_trade_ms,
            total_bid_volume=bucket.total_bid_volume,
            total_ask_volume=bucket.total_ask_volume,
            total_unclassified_volume=bucket.total_unclassified_volume,
            candle_delta=bucket.candle_delta,
            total_volume=bucket.total_volume,
            trade_count=bucket.trade_count,
            unclassified_trade_count=bucket.unclassified_trade_count,
            provenance=bucket.provenance,
            aggressor_classification=bucket.resolve_aggressor_classification(),
            completeness_status=bucket.completeness_status,
            is_complete=bucket.is_complete,
            has_missing_data=bucket.has_missing_data,
            updated_at_ms=bucket.updated_at_ms,
        )


def _normalize_bool_maker_flag(raw_m: Any) -> bool | None:
    if isinstance(raw_m, bool):
        return raw_m
    if raw_m in (0, 1, "0", "1"):
        return bool(int(raw_m))
    return None


def parse_coindcx_recent_trades(
    raw_rows: Any,
    *,
    instrument_id: str,
    symbol: str,
    provider_pair: str,
    product_type: ProductTypeLiteral,
    receive_timestamp_ms: int | None = None,
) -> list[NormalizedTradeEvent]:
    """Parse genuine CoinDCX Spot or Futures recent-trade REST rows into `NormalizedTradeEvent`s.

    Limitation Notice:
    - Spot `/market_data/trade_history` returns at most the ~500 most recent trades (`p, q, T, m`).
    - Futures `/exchange/v1/derivatives/futures/data/trades` returns at most the ~30 most recent
      trades (`price, quantity, timestamp, is_maker`).
    - Neither endpoint supports arbitrary historical replay; trades are emitted sorted ascending.
    """
    if not isinstance(raw_rows, list) or product_type not in ("SPOT", "FUTURES"):
        return []
    now_ms = (
        receive_timestamp_ms
        if receive_timestamp_ms is not None
        else int(datetime.now(timezone.utc).timestamp() * 1000)
    )
    normalized: list[NormalizedTradeEvent] = []
    for idx, row in enumerate(raw_rows):
        if not isinstance(row, dict):
            continue
        raw_p = row.get("p") if "p" in row else row.get("price")
        raw_q = row.get("q") if "q" in row else row.get("quantity")
        raw_t = row.get("T") if "T" in row else row.get("timestamp")
        raw_m = row.get("m") if "m" in row else row.get("is_maker")
        if raw_p is None or raw_q is None or raw_t is None:
            continue
        try:
            price = float(raw_p)
            quantity = float(raw_q)
            ts_ms = normalize_timestamp_ms(raw_t)
        except (TypeError, ValueError):
            continue
        if not math.isfinite(price) or price <= 0 or not math.isfinite(quantity) or quantity <= 0:
            continue
        is_buyer_maker = _normalize_bool_maker_flag(raw_m)
        m_str = "1" if is_buyer_maker is True else "0" if is_buyer_maker is False else "na"
        explicit_id = row.get("id") or row.get("trade_id")
        if explicit_id is not None and str(explicit_id).strip():
            trade_id = f"{instrument_id.upper()}:id:{str(explicit_id).strip()}"
            has_explicit = True
        else:
            trade_id = (
                f"{instrument_id.upper()}:rest:{ts_ms}:{str(raw_p).strip()}:{str(raw_q).strip()}:{m_str}:{idx}"
            )
            has_explicit = False
        normalized.append(
            NormalizedTradeEvent(
                instrument_id=instrument_id.upper(),
                symbol=symbol.upper(),
                provider="COINDCX",
                product_type=product_type,
                provider_pair=provider_pair.upper(),
                trade_id=trade_id,
                has_explicit_trade_id=has_explicit,
                price=price,
                quantity=quantity,
                timestamp_ms=ts_ms,
                receive_timestamp_ms=now_ms,
                is_buyer_maker=is_buyer_maker,
                is_out_of_order=False,
                is_delayed=False,
                arrival_seq=idx + 1,
                raw_metadata={"source": "COINDCX_RECENT_REST_BACKFILL", "pr": product_type.lower()},
            )
        )
    normalized.sort(key=lambda t: (t.timestamp_ms, t.arrival_seq))
    return normalized


async def fetch_coindcx_recent_trades(
    *,
    instrument_id: str,
    symbol: str,
    provider_pair: str,
    product_type: ProductTypeLiteral,
    client: httpx.AsyncClient | None = None,
    limit: int = 500,
) -> list[NormalizedTradeEvent]:
    """Fetch only genuinely available recent executed trades from CoinDCX Spot or Futures REST."""
    if product_type not in ("SPOT", "FUTURES"):
        return []
    async with borrowed_http_client(client, timeout_sec=10.0) as http:
        if product_type == "SPOT":
            resp = await http.get(
                COINDCX_SPOT_RECENT_TRADES_URL,
                params={"pair": provider_pair, "limit": max(1, min(500, int(limit)))},
            )
        else:
            resp = await http.get(
                COINDCX_FUTURES_RECENT_TRADES_URL,
                params={"pair": provider_pair},
            )
        resp.raise_for_status()
        return parse_coindcx_recent_trades(
            resp.json(),
            instrument_id=instrument_id,
            symbol=symbol,
            provider_pair=provider_pair,
            product_type=product_type,
        )
