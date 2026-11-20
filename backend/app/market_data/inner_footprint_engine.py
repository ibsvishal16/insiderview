"""1-Minute OHLCV-Derived Intra-Candle Footprint Estimation Engine.

Architecture & Independence:
- Completely independent from the live-trade `FootprintAggregatorEngine` (`footprint_engine.py`).
- Does NOT depend on historical tick/trade replay availability.
- Derives deterministic, ESTIMATED price-level Bid/Ask/Delta footprints for any parent
  timeframe (`1m`, `5m`, `15m`, `30m`, `1h`, `3h`, `4h`, `6h`, `8h`, `12h`, `1D`, `1W`, `1M`,
  or custom `<N><unit>`) from underlying 1-minute (`1m`) OHLCV candles.

Documented Estimation Algorithm:
1. Parent Grouping:
   - Each 1m candle is assigned to its UTC parent bucket via `compute_utc_bucket_start_ms(openTimeMs, parent_timeframe)`.
   - Duplicate 1m timestamps within a bucket are deduplicated (latest wins).
2. Deterministic Tick Step Selection:
   - Uses `base_tick_size` unless a parent candle's `[low, high]` span exceeds `_MAX_LEVELS_PER_CANDLE` (96) ticks,
     in which case a deterministic "nice" step multiple (`1, 2, 5 * 10^k * base_tick_size`) is chosen so
     level counts stay bounded even on `1D`/`1W`/`1M` ranges while preserving exact volume conservation.
3. Price-Level Volume Distribution (Body-Weighted Deterministic Profile):
   - For each 1m candle `[open, high, low, close, volume]`:
     - Enumerates all discrete tick levels from `floor_tick(low)` to `floor_tick(high)`.
     - Levels overlapping the candle body `[min(open, close), max(open, close)]` receive weight `2.0`;
       wick-only levels receive weight `1.0`.
     - Weights are normalized (`w / sum(weights)`) so `sum(allocated_volume) == candle.volume` exactly.
4. Buy / Sell Pressure Estimation:
   - If `high > low`:
     - `body_ratio = (close - open) / (high - low)` in `[-1, 1]`
     - `close_pos = ((close - low) / (high - low)) * 2.0 - 1.0` in `[-1, 1]`
     - `buy_fraction = clamp(0.5 + 0.35 * body_ratio + 0.15 * close_pos, 0.05, 0.95)`
   - If `high == low`: `buy_fraction = 0.5`.
   - `est_ask = level_vol * buy_fraction`, `est_bid = level_vol * (1.0 - buy_fraction)`, `est_unclassified = 0.0`.
   - Strictly preserves: `est_bid + est_ask == level_vol` and `sum(level.totalVolume) == sum(inner 1m volumes)`.
5. Completeness & Gap Detection:
   - Computes `expectedInnerCount` from `(bucket_end_ms - bucket_open_ms) // 60_000` (e.g. `15m=15`, `1h=60`,
     `3h=180`, `4h=240`, `6h=360`, `8h=480`, `12h=720`, `1D=1440`, `1W=10080`, `1M=days_in_month*1440`).
   - Closed parent candles with `observedInnerCount >= expectedInnerCount` -> `COMPLETE`.
   - Closed parent candles missing any 1m bars -> `BACKFILL_UNAVAILABLE` if `backfill_unavailable` is flagged,
     otherwise `GAP_DETECTED` (`hasMissingData=True`, `isComplete=False`).
   - Forming parent candles (`bucket_end_ms > now_ms`) -> `PARTIAL` (or `GAP_DETECTED` if internal
     1m bars are missing prior to the latest observed 1m bar).
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from datetime import datetime, timezone
import math
import random
from typing import TYPE_CHECKING, Any, Literal
import httpx

from app.db import CandleInput
from app.market_data.aggregator import (
    compute_utc_bucket_end_ms,
    compute_utc_bucket_start_ms,
)

if TYPE_CHECKING:
    from app.db import DatabaseManager

_MAX_LEVELS_PER_CANDLE = 96
_ONE_MIN_MS = 60_000


def is_recoverable_network_error(exc: BaseException) -> bool:
    """Determine whether an exception encountered during historical ingestion is recoverable."""
    if isinstance(exc, asyncio.CancelledError):
        return False
    if isinstance(exc, (httpx.TimeoutException, asyncio.TimeoutError, httpx.NetworkError)):
        return True
    if isinstance(exc, httpx.HTTPStatusError):
        status = exc.response.status_code if exc.response is not None else 500
        # 429 Rate Limit and 5xx Server Errors are recoverable
        if status == 429 or status in (500, 502, 503, 504):
            return True
        # 4xx client errors (400, 401, 403, 404, 422) are permanent/non-recoverable
        return False
    return isinstance(exc, (ConnectionError, ConnectionResetError, BrokenPipeError))


def parse_retry_after(header_value: str | None, default_delay: float = 1.0) -> float:
    """Parse HTTP Retry-After header (either seconds or HTTP-date) safely into delay seconds."""
    if not header_value:
        return max(0.05, float(default_delay))
    try:
        val = float(header_value.strip())
        return max(0.05, min(60.0, val))
    except ValueError:
        pass
    try:
        from email.utils import parsedate_to_datetime

        dt = parsedate_to_datetime(header_value)
        diff = (dt - datetime.now(timezone.utc)).total_seconds()
        return max(0.05, min(60.0, diff))
    except Exception:
        return max(0.05, float(default_delay))


@dataclass
class ResilientChunkConfig:
    """Configuration for bounded, rate-limited progressive historical 1m ingestion."""

    chunk_span_bars: int = 10_000  # 10,000 1-minute bars per request (~6.94 days)
    max_chunks_allowed: int = 8  # Up to 80,000 bars (~55 days of 1D footprint)
    max_retries: int = 3  # Retry attempts per chunk on recoverable error
    base_backoff_sec: float = 0.25  # Base exponential backoff delay
    max_backoff_sec: float = 3.0  # Cap on backoff delay
    jitter_sec: float = 0.1  # Random jitter to prevent thundering herd
    chunk_timeout_sec: float = 15.0  # Timeout per chunk request
    max_concurrency: int = 2  # Concurrency limit for chunk queries


@dataclass
class FailedChunkRange:
    """Record of a historical chunk range that could not be retrieved."""

    start_ms: int
    end_ms: int
    reason: str
    is_recoverable: bool = True


@dataclass
class ResilientIngestResult:
    """Aggregate result of progressive chunk ingestion."""

    total_ingested_bars: int
    succeeded_chunks: list[tuple[int, int]] = field(default_factory=list)
    failed_chunks: list[FailedChunkRange] = field(default_factory=list)
    unavailable_ranges: list[tuple[int, int]] = field(default_factory=list)
    overall_status: str = "COMPLETE"  # COMPLETE, PARTIALLY_LOADED, GAP_DETECTED, BACKFILL_UNAVAILABLE
    is_complete: bool = True
    has_missing_data: bool = False


class Resilient1mFootprintIngestor:
    """Progressive, resilient 1-minute OHLCV ingestion engine for Estimated Intra-Candle Footprint.

    Architecture & Resilience Guarantees:
    1. Bounded chunking: Slices large missing historical ranges into bounded 1m chunks (<= 2,500 bars).
    2. Concurrency limiting: Safe rate-limited fetching (semaphore-bounded).
    3. Progressive persistence: Each validated chunk is immediately inserted into SQLite WAL.
    4. Exponential backoff with jitter and Retry-After support for 429 and transient 5xx/network errors.
    5. Non-recoverable error short-circuit: 400/404 errors abort immediately without endless retries.
    6. Partial data recovery: A failed chunk does not fail the entire request; previously ingested
       chunks remain in SQLite and in-memory, and parent candles reflect exact completeness.
    7. Chronological validation & duplicate prevention: Validates timestamps, OHLC bounds, and volume.
    8. Cancellation safety: asyncio.CancelledError cleanly preserves all committed chunks.
    """

    def __init__(
        self,
        coordinator: Any,
        config: ResilientChunkConfig | None = None,
    ) -> None:
        self.coordinator = coordinator
        self.config = config or ResilientChunkConfig()
        self._semaphore = asyncio.Semaphore(self.config.max_concurrency)

    async def ingest_chunk(
        self,
        *,
        db: DatabaseManager,
        instrument_id: str,
        symbol: str,
        provider_pair: str,
        product_type: str,
        base_currency: str,
        chunk_start_ms: int,
        chunk_end_ms: int,
        client: httpx.AsyncClient | None = None,
    ) -> tuple[list[CandleInput], bool, str | None]:
        """Fetch, validate, deduplicate, and persist a single historical 1-minute chunk."""
        chunk_bars = max(1, ((chunk_end_ms - chunk_start_ms) // _ONE_MIN_MS) + 1)
        last_error: Exception | str | None = None

        async with self._semaphore:
            for attempt in range(self.config.max_retries + 1):
                try:
                    # Bounded timeout fetch
                    async def _do_fetch() -> list[CandleInput]:
                        fetched, _, _ = await self.coordinator.retrieve_candles(
                            instrument_id=instrument_id,
                            symbol=symbol,
                            provider_pair=provider_pair,
                            product_type=product_type,
                            timeframe="1m",
                            limit=min(chunk_bars, self.config.chunk_span_bars),
                            start_time_ms=chunk_start_ms,
                            end_time_ms=chunk_end_ms,
                            base_currency=base_currency,
                            client=client,
                        )
                        return fetched

                    fetched = await asyncio.wait_for(
                        _do_fetch(),
                        timeout=self.config.chunk_timeout_sec,
                    )

                    # Validate, deduplicate, and sort ascending
                    valid_bars: list[CandleInput] = []
                    dedup: dict[int, CandleInput] = {}
                    for bar in fetched:
                        try:
                            t = int(bar.open_time_ms)
                            o = float(bar.open)
                            h = float(bar.high)
                            l = float(bar.low)
                            c = float(bar.close)
                            v = float(bar.volume)
                        except (AttributeError, TypeError, ValueError):
                            continue
                        if t <= 0 or not (
                            math.isfinite(o)
                            and math.isfinite(h)
                            and math.isfinite(l)
                            and math.isfinite(c)
                        ):
                            continue
                        if not math.isfinite(v) or v < 0:
                            v = 0.0
                        # Validate and enforce OHLC geometric bounds
                        true_high = max(h, o, c, l)
                        true_low = min(l, o, c, h)
                        validated_bar = bar.model_copy(
                            update={
                                "open_time_ms": t,
                                "open": o,
                                "high": true_high,
                                "low": true_low,
                                "close": c,
                                "volume": v,
                            }
                        )
                        dedup[t] = validated_bar

                    sorted_bars = [dedup[k] for k in sorted(dedup.keys())]

                    if sorted_bars:
                        # PROGRESSIVE PERSISTENCE: insert immediately into SQLite WAL
                        await db.insert_candles_batch(sorted_bars)
                        return sorted_bars, True, None
                    else:
                        # Empty response from exchange (e.g. range before coin listing)
                        return [], True, "EMPTY_RANGE"

                except asyncio.CancelledError:
                    raise
                except httpx.HTTPStatusError as exc:
                    last_error = exc
                    status = exc.response.status_code if exc.response is not None else 500
                    # Permanent client error (400, 401, 403, 404, 422)
                    if 400 <= status < 500 and status != 429:
                        return [], False, f"NON_RECOVERABLE_HTTP_{status}"
                    if attempt < self.config.max_retries:
                        retry_hdr = exc.response.headers.get("Retry-After") if exc.response else None
                        if status == 429 and retry_hdr:
                            delay = parse_retry_after(
                                retry_hdr, self.config.base_backoff_sec * (2**attempt)
                            )
                        else:
                            jitter = random.uniform(0.02, self.config.jitter_sec)
                            delay = min(
                                self.config.max_backoff_sec,
                                self.config.base_backoff_sec * (2**attempt) + jitter,
                            )
                        await asyncio.sleep(delay)
                except (httpx.TimeoutException, asyncio.TimeoutError, httpx.NetworkError) as exc:
                    last_error = exc
                    if attempt < self.config.max_retries:
                        jitter = random.uniform(0.02, self.config.jitter_sec)
                        delay = min(
                            self.config.max_backoff_sec,
                            self.config.base_backoff_sec * (2**attempt) + jitter,
                        )
                        await asyncio.sleep(delay)
                except Exception as exc:
                    last_error = exc
                    if attempt < self.config.max_retries:
                        jitter = random.uniform(0.02, self.config.jitter_sec)
                        delay = min(
                            self.config.max_backoff_sec,
                            self.config.base_backoff_sec * (2**attempt) + jitter,
                        )
                        await asyncio.sleep(delay)

        return [], False, f"RETRIES_EXHAUSTED: {last_error}"

    async def ingest_missing_ranges(
        self,
        *,
        db: DatabaseManager,
        instrument_id: str,
        symbol: str,
        provider_pair: str,
        product_type: str,
        base_currency: str,
        missing_ranges: list[tuple[int, int]],
        candles_1m_by_ts: dict[int, dict[str, Any]],
        client: httpx.AsyncClient | None = None,
    ) -> ResilientIngestResult:
        """Process missing historical 1-minute ranges in bounded chunks with progressive persistence."""
        if not missing_ranges:
            return ResilientIngestResult(
                total_ingested_bars=0,
                overall_status="COMPLETE",
                is_complete=True,
                has_missing_data=False,
            )

        succeeded_chunks: list[tuple[int, int]] = []
        failed_chunks: list[FailedChunkRange] = []
        unavailable_ranges: list[tuple[int, int]] = []
        total_ingested = 0
        chunks_dispatched = 0

        # Process missing ranges in reverse chronological order (newest first)
        for gs, ge in reversed(missing_ranges):
            norm_end = (ge // _ONE_MIN_MS) * _ONE_MIN_MS
            norm_start = (gs // _ONE_MIN_MS) * _ONE_MIN_MS
            c_end = norm_end

            while c_end >= norm_start and chunks_dispatched < self.config.max_chunks_allowed:
                remaining_bars = ((c_end - norm_start) // _ONE_MIN_MS) + 1
                bars_in_chunk = min(self.config.chunk_span_bars, remaining_bars)
                c_start = c_end - (bars_in_chunk - 1) * _ONE_MIN_MS
                chunks_dispatched += 1

                bars, success, reason = await self.ingest_chunk(
                    db=db,
                    instrument_id=instrument_id,
                    symbol=symbol,
                    provider_pair=provider_pair,
                    product_type=product_type,
                    base_currency=base_currency,
                    chunk_start_ms=c_start,
                    chunk_end_ms=c_end,
                    client=client,
                )

                if success and bars:
                    succeeded_chunks.append((c_start, c_end))
                    total_ingested += len(bars)
                    for b in bars:
                        t_ms = int(b.open_time_ms)
                        candles_1m_by_ts[t_ms] = {
                            "instrumentId": instrument_id,
                            "symbol": symbol,
                            "provider": b.source or "COINDCX",
                            "productType": product_type,
                            "timeframe": "1m",
                            "openTimeMs": t_ms,
                            "open": float(b.open),
                            "high": float(b.high),
                            "low": float(b.low),
                            "close": float(b.close),
                            "volume": float(b.volume),
                            "isComplete": bool(b.is_complete),
                        }
                elif success and reason == "EMPTY_RANGE":
                    unavailable_ranges.append((c_start, c_end))
                    # Stop fetching further backward past instrument's genesis / listing
                    c_end = c_start - _ONE_MIN_MS
                    break
                else:
                    # Chunk failed after retries or permanent error
                    is_rec = not (reason and "NON_RECOVERABLE" in reason)
                    failed_chunks.append(
                        FailedChunkRange(
                            start_ms=c_start,
                            end_ms=c_end,
                            reason=reason or "UNKNOWN_FAILURE",
                            is_recoverable=is_rec,
                        )
                    )
                    if not is_rec:
                        unavailable_ranges.append((c_start, c_end))
                        break

                c_end = c_start - _ONE_MIN_MS
            if chunks_dispatched >= self.config.max_chunks_allowed:
                break

        # Determine overall status
        if failed_chunks:
            if candles_1m_by_ts:
                overall_status = "PARTIALLY_LOADED"
            else:
                overall_status = "GAP_DETECTED"
            is_complete = False
            has_missing = True
        elif unavailable_ranges:
            if candles_1m_by_ts:
                overall_status = "PARTIALLY_LOADED"
            else:
                overall_status = "BACKFILL_UNAVAILABLE"
            is_complete = False
            has_missing = True
        else:
            overall_status = "COMPLETE"
            is_complete = True
            has_missing = False

        return ResilientIngestResult(
            total_ingested_bars=total_ingested,
            succeeded_chunks=succeeded_chunks,
            failed_chunks=failed_chunks,
            unavailable_ranges=unavailable_ranges,
            overall_status=overall_status,
            is_complete=is_complete,
            has_missing_data=has_missing,
        )


def _quantize_step(raw_step: float, base_tick: float) -> float:
    base = base_tick if math.isfinite(base_tick) and base_tick > 0 else 0.01
    if not math.isfinite(raw_step) or raw_step <= base:
        return base
    ratio = raw_step / base
    exp = math.floor(math.log10(max(1.0, ratio)))
    mag = 10.0**exp
    norm = ratio / mag
    if norm <= 1.0:
        mult = 1.0
    elif norm <= 2.0:
        mult = 2.0
    elif norm <= 5.0:
        mult = 5.0
    else:
        mult = 10.0
    return round(base * mult * mag, 10)


def _floor_tick(price: float, step: float) -> float:
    idx = math.floor((price + 1e-12) / step)
    return round(idx * step, 10)


def _infer_adaptive_tick(base_tick: float, candles: list[dict[str, Any]]) -> float:
    base = float(base_tick) if math.isfinite(base_tick) and base_tick > 0 else 0.01
    if not candles:
        return base
    positive_prices = [float(c["close"]) for c in candles[-50:] if float(c.get("close", 0.0)) > 0]
    if not positive_prices:
        return base
    min_px = min(positive_prices)
    # If base_tick is larger than the actual price level or greater than min_px * 0.1,
    # adapt base_tick to match the coin's decimal scale.
    if base >= min_px or base > min_px * 0.1:
        if min_px < 0.0001:
            return 1e-7
        elif min_px < 0.001:
            return 1e-6
        elif min_px < 0.01:
            return 1e-5
        elif min_px < 0.1:
            return 1e-4
        elif min_px < 1.0:
            return 1e-3
        elif min_px < 10.0:
            return 0.01
    return base


def _estimate_buy_fraction(open_p: float, high_p: float, low_p: float, close_p: float) -> float:
    hl = high_p - low_p
    if hl <= 1e-12:
        return 0.5
    body_ratio = (close_p - open_p) / hl
    close_pos = ((close_p - low_p) / hl) * 2.0 - 1.0
    raw = 0.5 + 0.35 * body_ratio + 0.15 * close_pos
    return max(0.05, min(0.95, raw))


def build_inner_footprint_from_1m_candles(
    *,
    instrument_id: str,
    symbol: str,
    provider: str,
    product_type: str,
    parent_timeframe: str,
    base_tick_size: float,
    candles_1m: list[dict[str, Any]],
    limit: int = 50,
    now_ms: int | None = None,
    backfill_unavailable: bool = False,
) -> list[dict[str, Any]]:
    """Aggregate 1-minute OHLCV candles into deterministic ESTIMATED parent footprints."""
    if not candles_1m:
        return []

    current_ms = (
        int(now_ms)
        if now_ms is not None
        else int(datetime.now(timezone.utc).timestamp() * 1000)
    )
    safe_tick = _infer_adaptive_tick(base_tick_size, candles_1m)

    # Deduplicate and sort ascending by 1m openTimeMs
    dedup_1m: dict[int, dict[str, Any]] = {}
    for c in candles_1m:
        try:
            t_ms = int(c.get("openTimeMs") if "openTimeMs" in c else c.get("open_time_ms", 0))
            o = float(c["open"])
            h = float(c["high"])
            l = float(c["low"])
            cl = float(c["close"])
            v = float(c.get("volume") or 0.0)
        except (KeyError, TypeError, ValueError):
            continue
        if t_ms <= 0 or not (math.isfinite(o) and math.isfinite(h) and math.isfinite(l) and math.isfinite(cl)):
            continue
        if not math.isfinite(v) or v < 0:
            v = 0.0
        dedup_1m[t_ms] = {
            "openTimeMs": t_ms,
            "open_time_ms": t_ms,
            "open": o,
            "high": max(h, o, cl, l),
            "low": min(l, o, cl, h),
            "close": cl,
            "volume": v,
        }

    if not dedup_1m:
        return []

    # Group 1m candles into parent timeframe UTC buckets
    buckets: dict[int, list[dict[str, Any]]] = {}
    for t_ms in sorted(dedup_1m.keys()):
        c = dedup_1m[t_ms]
        p_open = compute_utc_bucket_start_ms(t_ms, parent_timeframe)
        buckets.setdefault(p_open, []).append(c)

    ordered_opens = sorted(buckets.keys())[-max(1, int(limit)) :]
    results: list[dict[str, Any]] = []

    for p_open in ordered_opens:
        inner_list = buckets[p_open]
        p_end = compute_utc_bucket_end_ms(p_open, parent_timeframe)
        expected_total = max(1, (p_end - p_open) // _ONE_MIN_MS)
        observed_count = len(inner_list)

        is_forming = p_end > current_ms
        if is_forming:
            elapsed_expected = max(1, ((min(current_ms, p_end - 1) - p_open) // _ONE_MIN_MS) + 1)
            # Check if there is an internal 1m gap before the latest observed bar
            first_inner_ms = int(inner_list[0].get("openTimeMs") or inner_list[0].get("open_time_ms") or 0)
            last_inner_ms = int(inner_list[-1].get("openTimeMs") or inner_list[-1].get("open_time_ms") or 0)
            span_expected = max(1, ((last_inner_ms - first_inner_ms) // _ONE_MIN_MS) + 1)
            has_internal_gap = observed_count < span_expected or first_inner_ms > p_open + _ONE_MIN_MS
            completeness_status = (
                "GAP_DETECTED"
                if (has_internal_gap and observed_count < elapsed_expected)
                else "PARTIAL"
            )
            is_complete = False
            has_missing_data = True
            missing_count = max(0, elapsed_expected - observed_count)
        else:
            missing_count = max(0, expected_total - observed_count)
            if observed_count >= expected_total:
                completeness_status = "COMPLETE"
                is_complete = True
                has_missing_data = False
            elif backfill_unavailable:
                completeness_status = "BACKFILL_UNAVAILABLE"
                is_complete = False
                has_missing_data = True
            else:
                completeness_status = "GAP_DETECTED"
                is_complete = False
                has_missing_data = True

        # Choose deterministic tick step bounded for parent price span
        p_low = min(c["low"] for c in inner_list)
        p_high = max(c["high"] for c in inner_list)
        raw_span = max(0.0, p_high - p_low)
        candle_step = _quantize_step(raw_span / _MAX_LEVELS_PER_CANDLE, safe_tick)

        levels_map: dict[float, dict[str, Any]] = {}
        total_bid = 0.0
        total_ask = 0.0
        total_vol = 0.0

        for c in inner_list:
            vol = c["volume"]
            if vol <= 0:
                continue
            lo_lvl = _floor_tick(c["low"], candle_step)
            hi_lvl = _floor_tick(c["high"], candle_step)
            n_levels = max(1, int(round((hi_lvl - lo_lvl) / candle_step)) + 1)
            if n_levels > _MAX_LEVELS_PER_CANDLE:
                n_levels = _MAX_LEVELS_PER_CANDLE

            body_lo = min(c["open"], c["close"])
            body_hi = max(c["open"], c["close"])
            buy_frac = _estimate_buy_fraction(c["open"], c["high"], c["low"], c["close"])

            lvl_prices: list[float] = []
            weights: list[float] = []
            for idx in range(n_levels):
                px = round(lo_lvl + idx * candle_step, 10)
                lvl_prices.append(px)
                in_body = (px + candle_step >= body_lo - 1e-12) and (px <= body_hi + 1e-12)
                weights.append(2.0 if in_body else 1.0)

            w_sum = sum(weights) or 1.0
            for px, w in zip(lvl_prices, weights):
                alloc_vol = vol * (w / w_sum)
                alloc_ask = alloc_vol * buy_frac
                alloc_bid = alloc_vol - alloc_ask
                entry = levels_map.get(px)
                if entry is None:
                    entry = {
                        "priceLevel": px,
                        "bidVolume": 0.0,
                        "askVolume": 0.0,
                        "unclassifiedVolume": 0.0,
                        "delta": 0.0,
                        "totalVolume": 0.0,
                        "tradeCount": 0,
                        "buyTradeCount": 0,
                        "sellTradeCount": 0,
                        "unclassifiedTradeCount": 0,
                    }
                    levels_map[px] = entry
                entry["bidVolume"] += alloc_bid
                entry["askVolume"] += alloc_ask
                entry["totalVolume"] += alloc_vol
                entry["delta"] = entry["askVolume"] - entry["bidVolume"]
                entry["tradeCount"] += 1
                if buy_frac >= 0.5:
                    entry["buyTradeCount"] += 1
                else:
                    entry["sellTradeCount"] += 1

            total_vol += vol
            ask_c = vol * buy_frac
            total_ask += ask_c
            total_bid += vol - ask_c

        sorted_levels = []
        for px in sorted(levels_map.keys()):
            lv = levels_map[px]
            b_v = round(lv["bidVolume"], 10)
            a_v = round(lv["askVolume"], 10)
            t_v = round(b_v + a_v, 10)
            sorted_levels.append(
                {
                    "priceLevel": px,
                    "bidVolume": b_v,
                    "askVolume": a_v,
                    "unclassifiedVolume": 0.0,
                    "delta": round(a_v - b_v, 10),
                    "totalVolume": t_v,
                    "tradeCount": lv["tradeCount"],
                    "buyTradeCount": lv["buyTradeCount"],
                    "sellTradeCount": lv["sellTradeCount"],
                    "unclassifiedTradeCount": 0,
                }
            )

        # Re-sum rounded levels so candle totals match sum(levels) identically
        sum_b = round(sum(lv["bidVolume"] for lv in sorted_levels), 10)
        sum_a = round(sum(lv["askVolume"] for lv in sorted_levels), 10)
        sum_t = round(sum_b + sum_a, 10)

        results.append(
            {
                "instrumentId": instrument_id,
                "symbol": symbol,
                "provider": provider,
                "productType": product_type,
                "timeframe": parent_timeframe,
                "candleOpenMs": p_open,
                "tickSize": candle_step,
                "captureStartMs": inner_list[0]["openTimeMs"],
                "lastTradeMs": inner_list[-1]["openTimeMs"] + _ONE_MIN_MS - 1,
                "totalBidVolume": sum_b,
                "totalAskVolume": sum_a,
                "totalUnclassifiedVolume": 0.0,
                "candleDelta": round(sum_a - sum_b, 10),
                "totalVolume": sum_t,
                "tradeCount": observed_count,
                "buyTradeCount": sum(1 for c in inner_list if c["close"] >= c["open"]),
                "sellTradeCount": sum(1 for c in inner_list if c["close"] < c["open"]),
                "unclassifiedTradeCount": 0,
                "provenance": "OHLCV_1M_ESTIMATED",
                "aggressorClassification": "ESTIMATED_OHLCV_1M",
                "completenessStatus": completeness_status,
                "isComplete": is_complete,
                "hasMissingData": has_missing_data,
                "isEstimated": True,
                "expectedInnerCount": expected_total if not is_forming else max(1, ((min(current_ms, p_end - 1) - p_open) // _ONE_MIN_MS) + 1),
                "observedInnerCount": observed_count,
                "missingInnerCount": missing_count,
                "updatedAtMs": current_ms,
                "levels": sorted_levels,
            }
        )

    return results
