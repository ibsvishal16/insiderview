"""Real-Time Candle Formation Engine & Historical-to-Live Transition Coordinator (Phase 3.2).

Responsibilities:
- Form real-time OHLCV candles from validated `NormalizedTradeEvent` objects across all 11 timeframes:
  `1m`, `5m`, `15m`, `30m`, `1h`, `4h`, `6h`, `12h`, `1D`, `1W`, `1M`.
- Use deterministic UTC timeframe boundaries (`compute_utc_bucket_start_ms` / `compute_utc_bucket_end_ms`
  from `aggregator.py`) identical to historical aggregation.
- Update the currently forming candle (`isComplete = False`) in place without creating duplicates.
- Finalize rolled-over candles (`isComplete = True`) and persist them to SQLite WAL + `BoundedMarketCache`.
- Handle multiple trades with identical timestamps deterministically (preserving arrival order for `close`).
- Handle out-of-order / late trades safely without corrupting completed candles or double-counting volume.
- Coordinate safe Historical-to-Live transitions (buffering trades during initial REST load, applying a
  snapshot watermark to prevent volume double-counting on overlap, and reconciling / recording `DataGap`s
  upon WebSocket reconnects).

Documented Ordering & Backfill Limitations:
1. CoinDCX public `new-trade` Socket.IO events provide millisecond timestamps (`T`) and optional receive
   timestamps (`RT`), but no monotonic exchange sequence number. Trades with identical `T` are ordered
   deterministically by arrival sequence (`arrival_seq`). We do not claim sub-millisecond tick-perfect
   OHLC reconstruction beyond the exchange-provided millisecond timestamp + arrival order.
2. CoinDCX public REST APIs provide historical OHLCV candles (`/market_data/candles` and
   `/market_data/candlesticks`), not arbitrary historical tick-by-tick trade replay by time range.
   On reconnect, if the current bucket can be refreshed via REST candle backfill, its cumulative OHLCV
   is reconciled and the watermark is advanced; if REST backfill is unavailable or fails for the
   disconnected window, a `DataGap` (`LIVE_WS_RECONNECT_GAP`) is recorded in SQLite and the candle is
   marked partial (`hasIncompleteVolume = True`).
"""

from __future__ import annotations

from collections import OrderedDict
from dataclasses import dataclass, field
from datetime import datetime, timezone
import math
import time
from typing import Any

from pydantic import BaseModel

from app.db import VALID_TIMEFRAMES, is_valid_timeframe
from app.market_data.aggregator import (
    compute_utc_bucket_end_ms,
    compute_utc_bucket_start_ms,
)
from app.market_data.coindcx_candles import resolve_volume_unit_label
from app.market_data.trade_processor import NormalizedTradeEvent, ProductTypeLiteral


def _parse_iso_ms(value: Any) -> int | None:
    """Parse an ISO-8601 timestamp (or epoch ms number) into UTC epoch milliseconds."""
    if value is None:
        return None
    if isinstance(value, (int, float)):
        return int(value)
    try:
        text = str(value).strip().replace("Z", "+00:00")
        dt = datetime.fromisoformat(text)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return int(dt.timestamp() * 1000)
    except (TypeError, ValueError):
        return None


@dataclass
class BucketTradeMeta:
    """Per-bucket tracking metadata for deterministic ordering and deduplication."""

    bucket_start_ms: int
    bucket_end_ms: int
    earliest_trade_ts_ms: int | None = None
    latest_trade_ts_ms: int | None = None
    watermark_ms: int | None = None
    has_incomplete_volume: bool = False
    has_kline_authoritative: bool = False
    kline_finalized: bool = False
    seen_trade_ids: OrderedDict[str, None] = field(default_factory=OrderedDict)

    def mark_trade_seen(self, trade_id: str, max_ids: int = 2048) -> bool:
        if trade_id in self.seen_trade_ids:
            return False
        self.seen_trade_ids[trade_id] = None
        if len(self.seen_trade_ids) > max_ids:
            self.seen_trade_ids.popitem(last=False)
        return True


@dataclass
class SeriesCandleState:
    """Bounded in-memory state for a single `(instrument_id, timeframe)` series."""

    instrument_id: str
    symbol: str
    product_type: ProductTypeLiteral
    base_currency: str
    timeframe: str
    volume_unit: str
    provider: str = "COINDCX"
    candles_by_open_ms: OrderedDict[int, dict[str, Any]] = field(default_factory=OrderedDict)
    bucket_meta: OrderedDict[int, BucketTradeMeta] = field(default_factory=OrderedDict)
    is_transitioning: bool = False
    transition_buffer: list[NormalizedTradeEvent] = field(default_factory=list)
    transition_dropped_count: int = 0
    transition_dropped_buckets: set[int] = field(default_factory=set)
    covered_trades_skipped_count: int = 0


class CandleUpdateResult(BaseModel):
    """Result of applying a single live trade to a `(instrument_id, timeframe)` series."""

    instrument_id: str
    symbol: str
    product_type: ProductTypeLiteral
    timeframe: str
    volume_unit: str
    updated_candle: dict[str, Any]
    completed_candle: dict[str, Any] | None = None
    was_rollover: bool = False
    was_out_of_order_bucket: bool = False
    has_incomplete_volume: bool = False


class RealTimeCandleEngine:
    """Deterministic real-time OHLCV candle formation engine across all 11 timeframes."""

    def __init__(
        self,
        max_active_series: int = 64,
        max_bars_per_series: int = 2000,
        max_transition_buffer_size: int = 1000,
    ) -> None:
        self.max_active_series = max(8, max_active_series)
        self.max_bars_per_series = max(50, max_bars_per_series)
        self.max_transition_buffer_size = max(64, max_transition_buffer_size)
        self._series: OrderedDict[tuple[str, str], SeriesCandleState] = OrderedDict()

    def get_or_create_series(
        self,
        *,
        instrument_id: str,
        symbol: str,
        product_type: ProductTypeLiteral,
        base_currency: str,
        timeframe: str,
        provider: str | None = None,
    ) -> SeriesCandleState:
        if not is_valid_timeframe(timeframe):
            raise ValueError(f"Unsupported timeframe: {timeframe}")
        key = (instrument_id, timeframe)
        state = self._series.get(key)
        if state is not None:
            if provider and state.provider == "COINDCX" and provider != "COINDCX":
                state.provider = provider
            self._series.move_to_end(key)
            return state

        effective_prov = provider
        if not effective_prov:
            if ":" in instrument_id:
                effective_prov = instrument_id.split(":")[0].upper()
            else:
                effective_prov = "COINDCX"

        vol_unit = resolve_volume_unit_label(product_type, base_currency)
        state = SeriesCandleState(
            instrument_id=instrument_id,
            symbol=symbol.upper(),
            product_type=product_type,
            base_currency=base_currency.upper(),
            timeframe=timeframe,
            volume_unit=vol_unit,
            provider=effective_prov,
        )
        self._series[key] = state
        while len(self._series) > self.max_active_series:
            self._series.popitem(last=False)
        return state

    def get_series_candles(self, instrument_id: str, timeframe: str) -> list[dict[str, Any]]:
        state = self._series.get((instrument_id, timeframe))
        if state is None:
            return []
        return list(state.candles_by_open_ms.values())

    def begin_historical_transition(
        self,
        *,
        instrument_id: str,
        symbol: str,
        product_type: ProductTypeLiteral,
        base_currency: str,
        timeframe: str,
        provider: str | None = None,
    ) -> SeriesCandleState:
        """Start buffering live trades for `(instrument_id, timeframe)` while historical REST data loads.

        Any in-memory state left over from a previous subscription of the same series is discarded so
        stale forming candles / watermarks can never leak into the new historical-to-live handshake.
        """
        state = self.get_or_create_series(
            instrument_id=instrument_id,
            symbol=symbol,
            product_type=product_type,
            base_currency=base_currency,
            timeframe=timeframe,
            provider=provider,
        )
        state.candles_by_open_ms.clear()
        state.bucket_meta.clear()
        state.transition_buffer.clear()
        state.transition_dropped_count = 0
        state.transition_dropped_buckets.clear()
        state.covered_trades_skipped_count = 0
        state.is_transitioning = True
        return state

    def complete_historical_transition(
        self,
        *,
        instrument_id: str,
        symbol: str,
        product_type: ProductTypeLiteral,
        base_currency: str,
        timeframe: str,
        historical_candles: list[dict[str, Any]],
        snapshot_watermark_ms: int | None = None,
        now_ms: int | None = None,
        forming_snapshot_authoritative: bool = True,
        live_capture_start_ms: int | None = None,
        provider: str | None = None,
    ) -> list[CandleUpdateResult]:
        """Seed historical candles, set the overlap watermark, and replay buffered live trades.

        Overlap policy (Phase 3.2 acceptance audit):
        - `snapshot_watermark_ms` MUST be the local time at which the REST response was *received*
          (taken after the HTTP call returns). A REST snapshot cannot contain trades executed after it
          was served, so a buffered trade with `T > watermark` is always new and is counted; a buffered
          trade with `T <= watermark` inside a REST-seeded bucket is treated as already represented in
          the REST volume (OHLC still widened, volume not re-added). This guarantees no double counting.
        - Residual boundary approximation: if the exchange REST candle lagged its own trade feed, a
          trade with `T <= watermark` might be absent from REST volume and is then undercounted. This
          is documented, never silent: the bucket carries `liveTransitionWatermarkMs`.
        - `forming_snapshot_authoritative=False` (REST refresh failed and the forming bar came from
          SQLite / cache) marks the forming bucket partial and uses that bar's persisted time as its
          watermark instead of `now`, so buffered live trades are never silently discarded.
        - If the snapshot does not contain the current forming bucket, that bucket is marked partial
          because trades executed before the subscription started were never observed.
        - Trades evicted from a full transition buffer mark their bucket partial.
        """
        state = self.get_or_create_series(
            instrument_id=instrument_id,
            symbol=symbol,
            product_type=product_type,
            base_currency=base_currency,
            timeframe=timeframe,
            provider=provider,
        )
        effective_now_ms = now_ms if now_ms is not None else int(time.time() * 1000)
        current_bucket_start = compute_utc_bucket_start_ms(effective_now_ms, timeframe)
        snapshot_ref_ms = snapshot_watermark_ms if snapshot_watermark_ms is not None else effective_now_ms

        sorted_hist = sorted(historical_candles, key=lambda c: int(c["openTimeMs"]))
        for candle in sorted_hist[-self.max_bars_per_series :]:
            open_ms = int(candle["openTimeMs"])
            close_ms = compute_utc_bucket_end_ms(open_ms, timeframe)
            # A bucket is "forming at snapshot" when its UTC end is after the snapshot time.
            forming_at_snapshot = close_ms > snapshot_ref_ms
            is_curr_bucket = open_ms >= current_bucket_start or forming_at_snapshot
            # Historical candles strictly prior to current_bucket_start are complete unless marked incomplete
            orig_complete = bool(candle.get("isComplete", True))
            effective_complete = False if is_curr_bucket else orig_complete

            bucket_watermark = snapshot_watermark_ms
            orig_source = str(candle.get("source") or "")
            bucket_incomplete = (
                (not orig_complete)
                or ("LOCAL_OVERFLOW" in orig_source)
                or bool(candle.get("hasIncompleteVolume", False))
            )
            if is_curr_bucket:
                if forming_snapshot_authoritative:
                    # A forming bar from a fresh REST snapshot is not "incomplete volume"; it is open.
                    bucket_incomplete = bool(
                        "LOCAL_OVERFLOW" in orig_source or candle.get("hasIncompleteVolume", False)
                    )
                else:
                    bucket_incomplete = True
                    bucket_watermark = _parse_iso_ms(candle.get("ingestedAt"))

            copied = {
                **candle,
                "instrumentId": instrument_id,
                "symbol": symbol.upper(),
                "provider": candle.get("provider") or state.provider,
                "productType": product_type,
                "timeframe": timeframe,
                "openTimeMs": open_ms,
                "isComplete": effective_complete,
                "volumeUnit": state.volume_unit,
            }
            if is_curr_bucket and bucket_watermark is not None:
                copied["liveTransitionWatermarkMs"] = bucket_watermark
            state.candles_by_open_ms[open_ms] = copied

            meta = state.bucket_meta.get(open_ms)
            if meta is None:
                meta = BucketTradeMeta(
                    bucket_start_ms=open_ms,
                    bucket_end_ms=close_ms,
                    earliest_trade_ts_ms=open_ms,
                    latest_trade_ts_ms=min(close_ms - 1, bucket_watermark or effective_now_ms),
                    watermark_ms=bucket_watermark,
                    has_incomplete_volume=bucket_incomplete,
                )
                state.bucket_meta[open_ms] = meta
            elif bucket_watermark is not None:
                meta.watermark_ms = max(meta.watermark_ms or 0, bucket_watermark)

        if live_capture_start_ms is not None:
            capture_bucket = compute_utc_bucket_start_ms(live_capture_start_ms, timeframe)
            if capture_bucket not in state.candles_by_open_ms and capture_bucket < live_capture_start_ms:
                # Snapshot lacks the bucket in which live capture began -> trades between the bucket
                # start and the subscription were never observed -> partial (never silent).
                state.bucket_meta[capture_bucket] = BucketTradeMeta(
                    bucket_start_ms=capture_bucket,
                    bucket_end_ms=compute_utc_bucket_end_ms(capture_bucket, timeframe),
                    has_incomplete_volume=True,
                )

        for dropped_bucket in state.transition_dropped_buckets:
            dmeta = state.bucket_meta.get(dropped_bucket)
            if dmeta is None:
                dmeta = BucketTradeMeta(
                    bucket_start_ms=dropped_bucket,
                    bucket_end_ms=compute_utc_bucket_end_ms(dropped_bucket, timeframe),
                )
                state.bucket_meta[dropped_bucket] = dmeta
            dmeta.has_incomplete_volume = True
            dropped_candle = state.candles_by_open_ms.get(dropped_bucket)
            if dropped_candle is not None:
                dropped_candle["isComplete"] = False

        self._trim_series(state)

        # Replay buffered trades in deterministic (timestamp_ms, arrival_seq) order
        buffered = sorted(
            state.transition_buffer,
            key=lambda t: (t.timestamp_ms, t.arrival_seq),
        )
        state.transition_buffer.clear()
        state.is_transitioning = False

        updates: list[CandleUpdateResult] = []
        for trade in buffered:
            res = self.apply_trade_to_series(state, trade)
            if res is not None:
                updates.append(res)
        return updates

    def reconcile_rest_candle_on_reconnect(
        self,
        *,
        instrument_id: str,
        timeframe: str,
        rest_candle: dict[str, Any],
        snapshot_watermark_ms: int,
    ) -> dict[str, Any] | None:
        """Reconcile the forming candle with a fresh REST snapshot after reconnect without double-counting volume."""
        state = self._series.get((instrument_id, timeframe))
        if state is None:
            return None
        open_ms = int(rest_candle["openTimeMs"])
        close_ms = compute_utc_bucket_end_ms(open_ms, timeframe)
        existing = state.candles_by_open_ms.get(open_ms)

        rest_open = float(rest_candle["open"])
        rest_high = float(rest_candle["high"])
        rest_low = float(rest_candle["low"])
        rest_close = float(rest_candle["close"])
        rest_vol = float(rest_candle["volume"])

        if existing is None:
            merged = {
                **rest_candle,
                "instrumentId": instrument_id,
                "symbol": state.symbol,
                "provider": rest_candle.get("provider") or state.provider,
                "productType": state.product_type,
                "timeframe": timeframe,
                "openTimeMs": open_ms,
                "isComplete": False,
                "volumeUnit": state.volume_unit,
            }
            state.candles_by_open_ms[open_ms] = merged
        else:
            existing["open"] = rest_open
            existing["high"] = max(float(existing["high"]), rest_high)
            existing["low"] = min(float(existing["low"]), rest_low)
            existing["close"] = rest_close
            # Replace cumulative volume up to `snapshot_watermark_ms` with authoritative REST volume
            existing["volume"] = round(max(float(existing["volume"]), rest_vol), 10)
            existing["isComplete"] = False
            merged = existing

        meta = state.bucket_meta.get(open_ms)
        if meta is None:
            meta = BucketTradeMeta(
                bucket_start_ms=open_ms,
                bucket_end_ms=close_ms,
                earliest_trade_ts_ms=open_ms,
                latest_trade_ts_ms=snapshot_watermark_ms,
                watermark_ms=snapshot_watermark_ms,
            )
            state.bucket_meta[open_ms] = meta
        else:
            meta.watermark_ms = max(meta.watermark_ms or 0, snapshot_watermark_ms)
            meta.latest_trade_ts_ms = max(meta.latest_trade_ts_ms or 0, snapshot_watermark_ms)

        return dict(merged)

    def reconcile_authoritative_kline(
        self,
        *,
        instrument_id: str,
        symbol: str,
        product_type: ProductTypeLiteral,
        base_currency: str,
        timeframe: str,
        kline_bar: dict[str, Any],
        watermark_ms: int | None = None,
        provider: str | None = None,
    ) -> dict[str, Any] | None:
        """Synchronize an exchange-authoritative WebSocket kline bar into `candle_engine`.

        Prevents competing trade-formed partial bars from clobbering authoritative kline OHLCV
        during live forming updates or at candle rollover boundaries.
        """
        if not is_valid_timeframe(timeframe):
            return None
        open_ms = int(kline_bar.get("openTimeMs") or 0)
        if open_ms <= 0:
            return None

        state = self.get_or_create_series(
            instrument_id=instrument_id,
            symbol=symbol,
            product_type=product_type,
            base_currency=base_currency,
            timeframe=timeframe,
            provider=provider,
        )
        close_ms = compute_utc_bucket_end_ms(open_ms, timeframe)
        effective_wm = watermark_ms if watermark_ms is not None else int(time.time() * 1000)
        is_complete = bool(kline_bar.get("isComplete", False))
        now_iso = datetime.now(timezone.utc).isoformat()

        meta = state.bucket_meta.get(open_ms)
        if meta is None:
            meta = BucketTradeMeta(
                bucket_start_ms=open_ms,
                bucket_end_ms=close_ms,
                earliest_trade_ts_ms=open_ms,
            )
            state.bucket_meta[open_ms] = meta

        existing = state.candles_by_open_ms.get(open_ms)
        if meta.kline_finalized and not is_complete and existing is not None:
            return dict(existing)

        k_open = float(kline_bar["open"])
        k_high = float(kline_bar["high"])
        k_low = float(kline_bar["low"])
        k_close = float(kline_bar["close"])
        k_vol = max(0.0, float(kline_bar["volume"]))

        merged: dict[str, Any] = {
            **(existing or {}),
            **kline_bar,
            "instrumentId": instrument_id,
            "symbol": state.symbol,
            "provider": kline_bar.get("provider") or state.provider,
            "productType": product_type,
            "timeframe": timeframe,
            "openTimeMs": open_ms,
            "closeTimeMs": int(kline_bar.get("closeTimeMs") or close_ms),
            "open": k_open,
            "high": k_high,
            "low": k_low,
            "close": k_close,
            "volume": round(k_vol, 10),
            "isComplete": is_complete,
            "volumeUnit": state.volume_unit,
            "hasIncompleteVolume": False,
            "dataQuality": "OK",
            "ingestedAt": now_iso,
        }

        if open_ms not in state.candles_by_open_ms:
            state.candles_by_open_ms[open_ms] = merged
            # Maintain ascending chronological order when an older bucket arrives out-of-order
            if len(state.candles_by_open_ms) >= 2:
                keys = list(state.candles_by_open_ms.keys())
                if keys[-2] > open_ms:
                    sorted_items = sorted(state.candles_by_open_ms.items(), key=lambda kv: kv[0])
                    state.candles_by_open_ms = OrderedDict(sorted_items)
        else:
            state.candles_by_open_ms[open_ms] = merged

        meta.has_kline_authoritative = True
        meta.has_incomplete_volume = False
        if is_complete:
            meta.kline_finalized = True
            meta.watermark_ms = close_ms - 1
            meta.latest_trade_ts_ms = close_ms - 1
        else:
            meta.watermark_ms = max(meta.watermark_ms or 0, effective_wm)
            meta.latest_trade_ts_ms = max(meta.latest_trade_ts_ms or 0, effective_wm)

        self._trim_series(state)
        return dict(merged)

    def reconcile_rest_snapshot_on_reconnect(
        self,
        *,
        instrument_id: str,
        timeframe: str,
        rest_candles: list[dict[str, Any]],
        snapshot_watermark_ms: int,
    ) -> list[dict[str, Any]]:
        """Reconcile every engine-tracked bucket touched by the outage against a fresh REST snapshot.

        - `snapshot_watermark_ms` must be the local time the REST response was received.
        - Only buckets at or after the engine's latest tracked bucket are reconciled (the outage window).
        - Buckets closed at snapshot time take REST OHLC and `volume = max(live, REST)`; both values are
          lower bounds of the true volume (neither double counts), so the max is the best lower bound.
          They are finalized `isComplete = True` and their partial flag is cleared (outage recovered).
        - The bucket forming at snapshot time takes the same merge, stays `isComplete = False`, and gets
          `watermark = snapshot_watermark_ms` so queued/replayed trades with `T <= watermark` never
          re-add volume, while later trades are counted normally.
        Returns the reconciled candles in ascending time order.
        """
        state = self._series.get((instrument_id, timeframe))
        if state is None or not rest_candles:
            return []
        latest_tracked = (
            next(reversed(state.candles_by_open_ms.keys())) if state.candles_by_open_ms else None
        )
        out: list[dict[str, Any]] = []
        for rest in sorted(rest_candles, key=lambda c: int(c["openTimeMs"])):
            open_ms = int(rest["openTimeMs"])
            if latest_tracked is not None and open_ms < latest_tracked:
                continue
            close_ms = compute_utc_bucket_end_ms(open_ms, timeframe)
            forming = close_ms > snapshot_watermark_ms
            existing = state.candles_by_open_ms.get(open_ms)
            rest_vol = float(rest["volume"])
            if existing is None:
                merged = {
                    **rest,
                    "instrumentId": instrument_id,
                    "symbol": state.symbol,
                    "provider": rest.get("provider") or state.provider,
                    "productType": state.product_type,
                    "timeframe": timeframe,
                    "openTimeMs": open_ms,
                    "volume": round(rest_vol, 10),
                    "volumeUnit": state.volume_unit,
                }
                state.candles_by_open_ms[open_ms] = merged
            else:
                merged = existing
                merged["open"] = float(rest["open"])
                merged["high"] = max(float(existing["high"]), float(rest["high"]))
                merged["low"] = min(float(existing["low"]), float(rest["low"]))
                merged["close"] = float(rest["close"])
                merged["volume"] = round(max(float(existing["volume"]), rest_vol), 10)

            meta = state.bucket_meta.get(open_ms)
            if meta is None:
                meta = BucketTradeMeta(bucket_start_ms=open_ms, bucket_end_ms=close_ms)
                state.bucket_meta[open_ms] = meta
            meta.earliest_trade_ts_ms = open_ms
            if forming:
                merged["isComplete"] = False
                merged["liveTransitionWatermarkMs"] = snapshot_watermark_ms
                meta.watermark_ms = max(meta.watermark_ms or 0, snapshot_watermark_ms)
                meta.latest_trade_ts_ms = max(meta.latest_trade_ts_ms or 0, snapshot_watermark_ms)
            else:
                merged["isComplete"] = True
                meta.watermark_ms = close_ms - 1
                meta.latest_trade_ts_ms = close_ms - 1
            meta.has_incomplete_volume = False
            src = str(merged.get("source") or "")
            if "PARTIAL_RECONNECT_GAP" in src:
                merged["source"] = src.replace("_PARTIAL_RECONNECT_GAP", "")
            merged["ingestedAt"] = datetime.now(timezone.utc).isoformat()
            out.append(dict(merged))
        self._trim_series(state)
        return out

    def get_series_diagnostics(self, instrument_id: str, timeframe: str) -> dict[str, Any]:
        state = self._series.get((instrument_id, timeframe))
        if state is None:
            return {}
        return {
            "transitionDroppedCount": state.transition_dropped_count,
            "coveredTradesSkippedCount": state.covered_trades_skipped_count,
            "partialBuckets": sorted(
                k for k, m in state.bucket_meta.items() if m.has_incomplete_volume
            ),
        }

    def mark_series_reconnect_gap(
        self,
        *,
        instrument_id: str,
        timeframe: str,
    ) -> dict[str, Any] | None:
        """Mark the current forming bucket as having incomplete volume after an unrecovered reconnect gap."""
        state = self._series.get((instrument_id, timeframe))
        if state is None or not state.candles_by_open_ms:
            return None
        latest_open_ms = next(reversed(state.candles_by_open_ms.keys()))
        candle = state.candles_by_open_ms[latest_open_ms]
        candle["isComplete"] = False
        candle["hasIncompleteVolume"] = True
        candle["dataQuality"] = "DISCONNECT_GAP"
        src = str(candle.get("source") or f"{state.provider}_{state.product_type}_LIVE_WS")
        if "PARTIAL" not in src:
            candle["source"] = f"{src}_PARTIAL_RECONNECT_GAP"
        meta = state.bucket_meta.get(latest_open_ms)
        if meta is not None:
            meta.has_incomplete_volume = True
        return dict(candle)

    def mark_local_overflow(
        self,
        instrument_id: str,
        timestamp_ms: int | None = None,
        timeframe: str | None = None,
    ) -> list[dict[str, Any]]:
        """Degrade the candle bucket(s) corresponding to a dropped local trade.

        Guarantees:
        - Maps timestamp_ms to exact candle bucket across all active timeframes for the instrument.
        - Sets hasIncompleteVolume = True and dataQuality = 'DEGRADED_LOCAL_OVERFLOW'.
        - Preserves temporal finality: does not alter isComplete if the candle is already closed.
        - Supports retroactive degradation of previously closed candles.
        - Degraded state persists across rollovers and subsequent live trade arrivals.
        - Returns list of modified candle dictionaries.
        """
        inst_upper = instrument_id.strip().upper()
        if timestamp_ms is None or timestamp_ms <= 0 or not math.isfinite(timestamp_ms):
            # Exact event-time bucket identification is impossible.
            # Do not invent an affected bucket or arbitrarily degrade unrelated candles.
            return []

        affected: list[dict[str, Any]] = []
        now_iso = datetime.now(timezone.utc).isoformat()

        for (s_inst, s_tf), state in self._series.items():
            if s_inst != inst_upper:
                continue
            if timeframe is not None and s_tf != timeframe:
                continue

            target_open_ms = compute_utc_bucket_start_ms(timestamp_ms, s_tf)

            meta = state.bucket_meta.get(target_open_ms)
            if meta is None:
                b_end = compute_utc_bucket_end_ms(target_open_ms, s_tf)
                meta = BucketTradeMeta(
                    bucket_start_ms=target_open_ms,
                    bucket_end_ms=b_end,
                )
                state.bucket_meta[target_open_ms] = meta
            meta.has_incomplete_volume = True

            candle = state.candles_by_open_ms.get(target_open_ms)
            if candle is not None:
                candle["hasIncompleteVolume"] = True
                candle["dataQuality"] = "DEGRADED_LOCAL_OVERFLOW"
                src = str(candle.get("source") or f"{state.provider}_{state.product_type}_LIVE_WS")
                if "LOCAL_OVERFLOW" not in src:
                    candle["source"] = f"{src}_DEGRADED_LOCAL_OVERFLOW"
                candle["ingestedAt"] = now_iso
                affected.append(dict(candle))

        return affected

    def apply_trade(self, trade: NormalizedTradeEvent) -> list[CandleUpdateResult]:
        """Apply a validated `NormalizedTradeEvent` to all active subscribed timeframes for `trade.instrument_id`."""
        results: list[CandleUpdateResult] = []
        for (inst_id, _tf), state in list(self._series.items()):
            if inst_id != trade.instrument_id:
                continue
            if state.product_type != trade.product_type:
                continue
            if state.is_transitioning:
                if len(state.transition_buffer) >= self.max_transition_buffer_size:
                    # Never drop silently: record the affected bucket so it is marked partial.
                    dropped = state.transition_buffer.pop(0)
                    state.transition_dropped_count += 1
                    state.transition_dropped_buckets.add(
                        compute_utc_bucket_start_ms(dropped.timestamp_ms, state.timeframe)
                    )
                state.transition_buffer.append(trade)
                continue
            res = self.apply_trade_to_series(state, trade)
            if res is not None:
                results.append(res)
        return results

    def apply_trade_to_series(
        self,
        state: SeriesCandleState,
        trade: NormalizedTradeEvent,
    ) -> CandleUpdateResult | None:
        """Update a single `(instrument_id, timeframe)` series from a validated trade."""
        if trade.instrument_id != state.instrument_id or trade.product_type != state.product_type:
            return None

        tf = state.timeframe
        bucket_start_ms = compute_utc_bucket_start_ms(trade.timestamp_ms, tf)
        bucket_end_ms = compute_utc_bucket_end_ms(bucket_start_ms, tf)

        meta = state.bucket_meta.get(bucket_start_ms)
        if meta is None:
            meta = BucketTradeMeta(
                bucket_start_ms=bucket_start_ms,
                bucket_end_ms=bucket_end_ms,
            )
            state.bucket_meta[bucket_start_ms] = meta

        # Prevent duplicate trade volume accumulation in the same bucket
        if not meta.mark_trade_seen(trade.trade_id):
            return None

        now_iso = datetime.now(timezone.utc).isoformat()
        latest_open_ms = (
            next(reversed(state.candles_by_open_ms.keys()))
            if state.candles_by_open_ms
            else None
        )

        # Check if trade falls at or before historical snapshot watermark (overlap guard)
        is_covered_by_snapshot = (
            meta.watermark_ms is not None and trade.timestamp_ms <= meta.watermark_ms
        )

        completed_candle: dict[str, Any] | None = None
        was_rollover = False
        was_out_of_order_bucket = False

        if latest_open_ms is not None and bucket_start_ms > latest_open_ms:
            # Rollover: finalize the previous forming candle (`isComplete = True`)
            prev_candle = state.candles_by_open_ms[latest_open_ms]
            prev_meta = state.bucket_meta.get(latest_open_ms)
            if not prev_candle.get("isComplete", False):
                # Temporal finality: rollover marks the candle closed
                prev_candle["isComplete"] = True
                if prev_meta is not None and prev_meta.has_incomplete_volume:
                    prev_candle["hasIncompleteVolume"] = True
                    if "dataQuality" not in prev_candle or prev_candle["dataQuality"] == "OK":
                        prev_candle["dataQuality"] = "DEGRADED_LOCAL_OVERFLOW"
                prev_candle["ingestedAt"] = now_iso
                completed_candle = dict(prev_candle)
            was_rollover = True
        elif latest_open_ms is not None and bucket_start_ms < latest_open_ms:
            was_out_of_order_bucket = True
            if bucket_start_ms not in state.candles_by_open_ms:
                # Never fabricate a new historical bucket for an old out-of-order trade if bucket wasn't tracked
                return None

        existing = state.candles_by_open_ms.get(bucket_start_ms)
        if existing is not None and (meta.kline_finalized or existing.get("isComplete", False)):
            # Authoritatively finalized bars must never revert to incomplete or be overwritten by late trades
            return None

        if existing is None:
            # Initialize new forming candle from the first valid executed trade in the bucket
            meta.earliest_trade_ts_ms = trade.timestamp_ms
            meta.latest_trade_ts_ms = trade.timestamp_ms
            new_candle: dict[str, Any] = {
                "instrumentId": state.instrument_id,
                "symbol": state.symbol,
                "provider": trade.provider or state.provider,
                "productType": state.product_type,
                "timeframe": tf,
                "openTimeMs": bucket_start_ms,
                "open": trade.price,
                "high": trade.price,
                "low": trade.price,
                "close": trade.price,
                "volume": round(trade.quantity, 10),
                "isComplete": False,
                "source": f"{trade.provider or state.provider}_{state.product_type}_LIVE_WS",
                "ingestedAt": now_iso,
                "volumeUnit": state.volume_unit,
                "hasIncompleteVolume": meta.has_incomplete_volume,
                "dataQuality": "DEGRADED_LOCAL_OVERFLOW" if meta.has_incomplete_volume else "OK",
            }
            state.candles_by_open_ms[bucket_start_ms] = new_candle
            self._trim_series(state)
            return CandleUpdateResult(
                instrument_id=state.instrument_id,
                symbol=state.symbol,
                product_type=state.product_type,
                timeframe=tf,
                volume_unit=state.volume_unit,
                updated_candle=dict(new_candle),
                completed_candle=completed_candle,
                was_rollover=was_rollover,
                was_out_of_order_bucket=False,
                has_incomplete_volume=meta.has_incomplete_volume,
            )

        # Update existing bucket candle
        existing["high"] = max(float(existing["high"]), trade.price)
        existing["low"] = min(float(existing["low"]), trade.price)

        if meta.earliest_trade_ts_ms is None or trade.timestamp_ms < meta.earliest_trade_ts_ms:
            # Only override `open` if the bucket was formed purely from live trades (no prior snapshot/kline)
            if meta.watermark_ms is None and not meta.has_kline_authoritative:
                existing["open"] = trade.price
            meta.earliest_trade_ts_ms = trade.timestamp_ms

        if meta.latest_trade_ts_ms is None or trade.timestamp_ms >= meta.latest_trade_ts_ms:
            existing["close"] = trade.price
            meta.latest_trade_ts_ms = trade.timestamp_ms

        if not is_covered_by_snapshot:
            existing["volume"] = round(float(existing["volume"]) + trade.quantity, 10)
        else:
            state.covered_trades_skipped_count += 1

        existing["ingestedAt"] = now_iso
        if meta.has_incomplete_volume:
            existing["hasIncompleteVolume"] = True
            if "dataQuality" not in existing or existing["dataQuality"] == "OK":
                existing["dataQuality"] = "DEGRADED_LOCAL_OVERFLOW"
        if bucket_start_ms == latest_open_ms or latest_open_ms is None:
            existing["isComplete"] = False

        return CandleUpdateResult(
            instrument_id=state.instrument_id,
            symbol=state.symbol,
            product_type=state.product_type,
            timeframe=tf,
            volume_unit=state.volume_unit,
            updated_candle=dict(existing),
            completed_candle=completed_candle,
            was_rollover=was_rollover,
            was_out_of_order_bucket=was_out_of_order_bucket,
            has_incomplete_volume=meta.has_incomplete_volume,
        )

    def _trim_series(self, state: SeriesCandleState) -> None:
        while len(state.candles_by_open_ms) > self.max_bars_per_series:
            oldest_open_ms, _ = state.candles_by_open_ms.popitem(last=False)
            state.bucket_meta.pop(oldest_open_ms, None)
