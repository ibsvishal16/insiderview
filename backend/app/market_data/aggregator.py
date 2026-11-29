"""Provider Timeframe Capability Matrix & Deterministic Local OHLCV Aggregator.

Rules:
- Preserves all 11 application timeframes: 1m, 5m, 15m, 30m, 1h, 4h, 6h, 12h, 1D, 1W, 1M.
- Uses native provider intervals where supported by official CoinDCX REST APIs:
  - CoinDCX Spot Native: 1m ('1m'), 15m ('15m'), 1h ('1h'), 1D ('1d')
  - CoinDCX Futures Native: 1m ('1'), 5m ('5'), 1h ('60'), 1D ('1D')
- Deterministically aggregates unsupported higher timeframes from lower native timeframes:
  - Open = first source candle open
  - High = max source candle high
  - Low = min source candle low
  - Close = last source candle close
  - Volume = sum of valid source candle volumes
- Aligns buckets to UTC epoch boundaries (intraday/daily), ISO Monday 00:00 UTC (1W),
  and 1st of month 00:00 UTC (1M).
- Detects any missing source intervals and records them as explicit DataGaps.
- Never fabricates candles when source data is empty or insufficient.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Literal

from app.db import CandleInput, parse_timeframe

_EPOCH_MONDAY_ORDINAL = 719166  # Monday 1970-01-05 (ordinal of first UTC Monday >= Unix epoch)

TIMEFRAME_DURATION_MS: dict[str, int] = {
    "1m": 60_000,
    "5m": 5 * 60_000,
    "15m": 15 * 60_000,
    "30m": 30 * 60_000,
    "1h": 60 * 60_000,
    "4h": 4 * 60 * 60_000,
    "6h": 6 * 60 * 60_000,
    "12h": 12 * 60 * 60_000,
    "1D": 24 * 60 * 60_000,
    "1W": 7 * 24 * 60 * 60_000,
    "1M": 30 * 24 * 60 * 60_000,
}

_UNIT_MS = {
    "s": 1_000,
    "m": 60_000,
    "h": 3_600_000,
    "D": 86_400_000,
    "W": 7 * 86_400_000,
    "M": 30 * 86_400_000,
}


def get_timeframe_duration_ms(timeframe: str) -> int:
    """Return nominal duration in ms for any valid standard, seconds, or custom timeframe."""
    if timeframe in TIMEFRAME_DURATION_MS:
        return TIMEFRAME_DURATION_MS[timeframe]
    count, unit = parse_timeframe(timeframe)
    return count * _UNIT_MS[unit]


@dataclass(frozen=True)
class TimeframeCapability:
    requested_timeframe: str
    is_native: bool
    provider_interval_code: str
    source_timeframe: str
    expected_source_bars: int


# CoinDCX Spot Native REST intervals: 1m, 15m, 1h, 1d
SPOT_CAPABILITY_MATRIX: dict[str, TimeframeCapability] = {
    "1m": TimeframeCapability("1m", True, "1m", "1m", 1),
    "5m": TimeframeCapability("5m", False, "1m", "1m", 5),
    "15m": TimeframeCapability("15m", True, "15m", "15m", 1),
    "30m": TimeframeCapability("30m", False, "15m", "15m", 2),
    "1h": TimeframeCapability("1h", True, "1h", "1h", 1),
    "4h": TimeframeCapability("4h", False, "1h", "1h", 4),
    "6h": TimeframeCapability("6h", False, "1h", "1h", 6),
    "12h": TimeframeCapability("12h", False, "1h", "1h", 12),
    "1D": TimeframeCapability("1D", True, "1d", "1D", 1),
    "1W": TimeframeCapability("1W", False, "1d", "1D", 7),
    "1M": TimeframeCapability("1M", False, "1d", "1D", 28),
}

# CoinDCX Futures Native REST resolutions (/market_data/candlesticks?pcode=f): 1, 5, 60, 1D
FUTURES_CAPABILITY_MATRIX: dict[str, TimeframeCapability] = {
    "1m": TimeframeCapability("1m", True, "1", "1m", 1),
    "5m": TimeframeCapability("5m", True, "5", "5m", 1),
    "15m": TimeframeCapability("15m", False, "5", "5m", 3),
    "30m": TimeframeCapability("30m", False, "5", "5m", 6),
    "1h": TimeframeCapability("1h", True, "60", "1h", 1),
    "4h": TimeframeCapability("4h", False, "60", "1h", 4),
    "6h": TimeframeCapability("6h", False, "60", "1h", 6),
    "12h": TimeframeCapability("12h", False, "60", "1h", 12),
    "1D": TimeframeCapability("1D", True, "1D", "1D", 1),
    "1W": TimeframeCapability("1W", False, "1D", "1D", 7),
    "1M": TimeframeCapability("1M", False, "1D", "1D", 28),
}


@dataclass(frozen=True)
class DetectedGap:
    symbol: str
    timeframe: str
    gap_start_ms: int
    gap_end_ms: int
    notes: str


def resolve_timeframe_capability(
    product_type: Literal["SPOT", "FUTURES"], timeframe: str
) -> TimeframeCapability:
    matrix = FUTURES_CAPABILITY_MATRIX if product_type == "FUTURES" else SPOT_CAPABILITY_MATRIX
    if timeframe in matrix:
        return matrix[timeframe]

    count, unit = parse_timeframe(timeframe)
    if unit == "s":
        return TimeframeCapability(
            requested_timeframe=timeframe,
            is_native=False,
            provider_interval_code="WS_TRADES",
            source_timeframe="TRADE",
            expected_source_bars=1,
        )

    if product_type == "FUTURES":
        if unit == "m":
            if count % 5 == 0:
                return TimeframeCapability(timeframe, False, "5", "5m", max(1, count // 5))
            return TimeframeCapability(timeframe, False, "1", "1m", count)
        if unit == "h":
            return TimeframeCapability(timeframe, False, "60", "1h", count)
        if unit == "D":
            return TimeframeCapability(timeframe, False, "1D", "1D", count)
        if unit == "W":
            return TimeframeCapability(timeframe, False, "1D", "1D", 7 * count)
        return TimeframeCapability(timeframe, False, "1D", "1D", 28 * count)

    # SPOT native intervals: 1m, 15m, 1h, 1d
    if unit == "m":
        if count % 15 == 0:
            return TimeframeCapability(timeframe, False, "15m", "15m", max(1, count // 15))
        return TimeframeCapability(timeframe, False, "1m", "1m", count)
    if unit == "h":
        return TimeframeCapability(timeframe, False, "1h", "1h", count)
    if unit == "D":
        return TimeframeCapability(timeframe, False, "1d", "1D", count)
    if unit == "W":
        return TimeframeCapability(timeframe, False, "1d", "1D", 7 * count)
    return TimeframeCapability(timeframe, False, "1d", "1D", 28 * count)


def compute_utc_bucket_start_ms(timestamp_ms: int, target_timeframe: str) -> int:
    """Compute the deterministic UTC start timestamp (ms) for the given target timeframe bucket."""
    count, unit = parse_timeframe(target_timeframe)
    if unit in ("s", "m", "h", "D"):
        duration_ms = get_timeframe_duration_ms(target_timeframe)
        return (timestamp_ms // duration_ms) * duration_ms

    dt = datetime.fromtimestamp(timestamp_ms / 1000.0, tz=timezone.utc)
    if unit == "W":
        # Align to Monday 00:00:00 UTC (multi-week aligns cleanly by week index)
        monday_day = dt.toordinal() - dt.weekday()
        if count > 1:
            week_idx = (monday_day - _EPOCH_MONDAY_ORDINAL) // 7
            monday_day = _EPOCH_MONDAY_ORDINAL + ((week_idx // count) * count) * 7
        monday_dt = datetime.fromordinal(monday_day).replace(
            hour=0, minute=0, second=0, microsecond=0, tzinfo=timezone.utc
        )
        return int(monday_dt.timestamp() * 1000)

    if unit == "M":
        # Align to the 1st day of the N-month calendar block at 00:00:00 UTC
        total_months = (dt.year - 1970) * 12 + (dt.month - 1)
        aligned_months = (total_months // count) * count
        year = 1970 + aligned_months // 12
        month = (aligned_months % 12) + 1
        first_dt = datetime(year, month, 1, 0, 0, 0, 0, tzinfo=timezone.utc)
        return int(first_dt.timestamp() * 1000)

    raise ValueError(f"Unsupported target timeframe for bucket calculation: {target_timeframe}")


def compute_utc_bucket_end_ms(bucket_start_ms: int, target_timeframe: str) -> int:
    """Compute the exclusive UTC end timestamp (ms) for a bucket starting at `bucket_start_ms`."""
    count, unit = parse_timeframe(target_timeframe)
    if unit in ("s", "m", "h", "D", "W"):
        return bucket_start_ms + get_timeframe_duration_ms(target_timeframe)

    if unit == "M":
        dt = datetime.fromtimestamp(bucket_start_ms / 1000.0, tz=timezone.utc)
        total_months = (dt.year - 1970) * 12 + (dt.month - 1) + count
        year = 1970 + total_months // 12
        month = (total_months % 12) + 1
        next_month = datetime(year, month, 1, 0, 0, 0, 0, tzinfo=timezone.utc)
        return int(next_month.timestamp() * 1000)

    raise ValueError(f"Unsupported target timeframe: {target_timeframe}")


def detect_missing_intervals(
    candles: list[CandleInput],
    timeframe: str,
    *,
    requested_start_ms: int | None = None,
    requested_end_ms: int | None = None,
) -> list[DetectedGap]:
    """Detect missing candle intervals within a sorted ascending series of CandleInputs."""
    try:
        step_ms = get_timeframe_duration_ms(timeframe)
    except ValueError:
        return []
    if not candles:
        if (
            requested_start_ms is not None
            and requested_end_ms is not None
            and requested_end_ms > requested_start_ms
        ):
            return [
                DetectedGap(
                    symbol="UNKNOWN",
                    timeframe=timeframe,
                    gap_start_ms=requested_start_ms,
                    gap_end_ms=requested_end_ms,
                    notes=f"No historical candles returned for {timeframe} in requested window",
                )
            ]
        return []

    sorted_candles = sorted(candles, key=lambda c: c.open_time_ms)
    gaps: list[DetectedGap] = []
    symbol = sorted_candles[0].symbol

    if (
        requested_start_ms is not None
        and requested_start_ms > 0
        and sorted_candles[0].open_time_ms >= requested_start_ms + step_ms
    ):
        missing_leading = (sorted_candles[0].open_time_ms - requested_start_ms) // step_ms
        gaps.append(
            DetectedGap(
                symbol=symbol,
                timeframe=timeframe,
                gap_start_ms=requested_start_ms,
                gap_end_ms=sorted_candles[0].open_time_ms,
                notes=f"Missing {missing_leading} leading bar(s) on {timeframe} between {requested_start_ms} and {sorted_candles[0].open_time_ms}",
            )
        )

    for i in range(1, len(sorted_candles)):
        prev_t = sorted_candles[i - 1].open_time_ms
        curr_t = sorted_candles[i].open_time_ms
        expected_next = prev_t + step_ms
        if curr_t > expected_next:
            missing_bars = (curr_t - expected_next) // step_ms
            gaps.append(
                DetectedGap(
                    symbol=symbol,
                    timeframe=timeframe,
                    gap_start_ms=expected_next,
                    gap_end_ms=curr_t,
                    notes=f"Missing {missing_bars} bar(s) on {timeframe} between {expected_next} and {curr_t}",
                )
            )

    if (
        requested_end_ms is not None
        and requested_end_ms > 0
        and sorted_candles[-1].open_time_ms + step_ms < requested_end_ms
    ):
        last_next = sorted_candles[-1].open_time_ms + step_ms
        missing_trailing = max(1, (requested_end_ms - last_next) // step_ms)
        gaps.append(
            DetectedGap(
                symbol=symbol,
                timeframe=timeframe,
                gap_start_ms=last_next,
                gap_end_ms=requested_end_ms,
                notes=f"Missing {missing_trailing} trailing bar(s) on {timeframe} between {last_next} and {requested_end_ms}",
            )
        )

    return gaps


def aggregate_candles(
    source_candles: list[CandleInput],
    source_timeframe: str,
    target_timeframe: str,
    *,
    source_label: str = "LOCAL_AGGREGATION",
) -> tuple[list[CandleInput], list[DetectedGap]]:
    """Deterministically aggregate validated lower-timeframe candles into `target_timeframe`.

    - Never fabricates candles when `source_candles` is empty.
    - Evaluates exact expected source intervals `[b_start, b_end)` for every target bucket.
    - Marks any bucket with missing source bars (or any incomplete source bar) as
      `is_complete = False` and tags its provenance as `_INCOMPLETE_{present}_OF_{expected}_FROM_{source_tf}`
      so incomplete buckets and partial volumes are never presented as complete historical candles.
    - Emits all missing interval ranges with `timeframe = target_timeframe`.
    """
    if not source_candles:
        return [], []

    if source_timeframe == target_timeframe:
        gaps = detect_missing_intervals(source_candles, source_timeframe)
        return list(sorted(source_candles, key=lambda c: c.open_time_ms)), gaps

    source_step_ms = get_timeframe_duration_ms(source_timeframe)

    # Deduplicate by open_time_ms and sort ascending
    deduped: dict[int, CandleInput] = {}
    for c in source_candles:
        deduped[c.open_time_ms] = c
    sorted_source = [deduped[k] for k in sorted(deduped.keys())]
    symbol = sorted_source[0].symbol

    # Group into UTC-aligned target buckets
    buckets: dict[int, list[CandleInput]] = {}
    for c in sorted_source:
        b_start = compute_utc_bucket_start_ms(c.open_time_ms, target_timeframe)
        buckets.setdefault(b_start, []).append(c)

    aggregated: list[CandleInput] = []
    detected_gaps: list[DetectedGap] = []
    sorted_bucket_starts = sorted(buckets.keys())

    for idx, b_start in enumerate(sorted_bucket_starts):
        bars = buckets[b_start]
        b_end = compute_utc_bucket_end_ms(b_start, target_timeframe)

        # Check if an entire target bucket was skipped between the previous bucket and this bucket
        if idx > 0:
            prev_b_start = sorted_bucket_starts[idx - 1]
            prev_b_end = compute_utc_bucket_end_ms(prev_b_start, target_timeframe)
            if b_start > prev_b_end:
                detected_gaps.append(
                    DetectedGap(
                        symbol=symbol,
                        timeframe=target_timeframe,
                        gap_start_ms=prev_b_end,
                        gap_end_ms=b_start,
                        notes=(
                            f"Missing {target_timeframe} bucket(s) between "
                            f"{prev_b_end} and {b_start}"
                        ),
                    )
                )

        expected_timestamps = list(range(b_start, b_end, source_step_ms))
        expected_count = max(1, len(expected_timestamps))
        present_set = {b.open_time_ms for b in bars if b_start <= b.open_time_ms < b_end}
        present_count = len(present_set)

        is_complete = (present_count == expected_count) and all(b.is_complete for b in bars)

        # Walk expected source timestamps inside this bucket to record exact missing sub-intervals
        missing_ts = [ts for ts in expected_timestamps if ts not in present_set]
        if missing_ts:
            run_start = missing_ts[0]
            run_prev = missing_ts[0]
            for ts in missing_ts[1:]:
                if ts == run_prev + source_step_ms:
                    run_prev = ts
                else:
                    detected_gaps.append(
                        DetectedGap(
                            symbol=symbol,
                            timeframe=target_timeframe,
                            gap_start_ms=run_start,
                            gap_end_ms=run_prev + source_step_ms,
                            notes=(
                                f"Incomplete {target_timeframe} bucket [{b_start}, {b_end}): "
                                f"{present_count}/{expected_count} {source_timeframe} bars present; "
                                f"missing [{run_start}, {run_prev + source_step_ms})"
                            ),
                        )
                    )
                    run_start = ts
                    run_prev = ts
            detected_gaps.append(
                DetectedGap(
                    symbol=symbol,
                    timeframe=target_timeframe,
                    gap_start_ms=run_start,
                    gap_end_ms=run_prev + source_step_ms,
                    notes=(
                        f"Incomplete {target_timeframe} bucket [{b_start}, {b_end}): "
                        f"{present_count}/{expected_count} {source_timeframe} bars present; "
                        f"missing [{run_start}, {run_prev + source_step_ms})"
                    ),
                )
            )

        agg_open = bars[0].open
        agg_high = max(b.high for b in bars)
        agg_low = min(b.low for b in bars)
        agg_close = bars[-1].close
        agg_volume = round(sum(b.volume for b in bars), 8)
        provenance = (
            f"{source_label}_FROM_{source_timeframe}"
            if is_complete
            else f"{source_label}_INCOMPLETE_{present_count}_OF_{expected_count}_FROM_{source_timeframe}"
        )

        aggregated.append(
            CandleInput(
                symbol=symbol,
                timeframe=target_timeframe,
                open_time_ms=b_start,
                open=agg_open,
                high=agg_high,
                low=agg_low,
                close=agg_close,
                volume=agg_volume,
                is_complete=is_complete,
                source=provenance,
            )
        )

    # Deduplicate gaps by (gap_start_ms, gap_end_ms)
    unique_gaps: dict[tuple[int, int], DetectedGap] = {}
    for g in detected_gaps:
        unique_gaps[(g.gap_start_ms, g.gap_end_ms)] = g

    return aggregated, list(unique_gaps.values())


_EXNESS_BREAK_SYMBOLS = frozenset({"XAUUSD", "XAGUSD", "USOIL", "UKOIL", "NGAS", "US500", "USTEC", "US30", "UK100", "DE40", "JP225"})
_CRYPTO_24_7_SYMBOLS = frozenset({"BTCUSD", "ETHUSD", "SOLUSD", "XRPUSD", "BNBUSD", "LTCUSD", "DOGEUSD", "ADAUSD"})


def is_expected_forex_closure(prev_ms: int, curr_ms: int, step_ms: int, symbol: str = "") -> bool:
    """Return True if a delta > step_ms corresponds to a genuine market closure (weekend/daily break)."""
    diff_ms = curr_ms - prev_ms
    if diff_ms <= step_ms:
        return True

    norm_sym = str(symbol or "").split(":")[-1].upper()
    if norm_sym in _CRYPTO_24_7_SYMBOLS:
        return False

    prev_dt = datetime.fromtimestamp(prev_ms / 1000.0, tz=timezone.utc)
    curr_dt = datetime.fromtimestamp(curr_ms / 1000.0, tz=timezone.utc)

    # Calendar month lengths vary 28..31 days
    if step_ms >= 28 * 86_400_000 and diff_ms <= 33 * 86_400_000:
        return True

    # Weekend market closure: Fri >= 17:00 UTC -> Sun/Mon (up to 56h)
    if prev_dt.weekday() == 4 and prev_dt.hour >= 17 and curr_dt.weekday() in (6, 0) and diff_ms <= 56 * 3_600_000:
        return True

    # Daily rollover maintenance break around 21:00 - 23:10 UTC
    if norm_sym in _EXNESS_BREAK_SYMBOLS:
        if prev_dt.hour in (20, 21, 22) and curr_dt.hour in (22, 23, 0):
            return diff_ms <= max(step_ms * 2, 130 * 60_000)
    else:
        # FX currency pairs: brief ~5-20m rollover pause around 21:55-22:15 UTC on sub-1h bars
        if step_ms < 3_600_000 and prev_dt.hour >= 21 and curr_dt.hour in (21, 22, 23):
            return diff_ms <= max(step_ms * 2, 25 * 60_000)

    return False


def find_earliest_unexplained_gap_ms(
    candles: list[dict[str, Any]] | list[CandleInput],
    timeframe: str,
    symbol: str = "",
) -> int | None:
    """Return the start timestamp (ms) of the earliest unexpected trading-hour gap in `candles`, or None."""
    if len(candles) < 2:
        return None
    try:
        step_ms = get_timeframe_duration_ms(timeframe)
    except ValueError:
        return None
    if step_ms <= 0:
        return None

    for i in range(1, len(candles)):
        prev_c = candles[i - 1]
        curr_c = candles[i]
        prev_ms = int(prev_c["openTimeMs"] if isinstance(prev_c, dict) else prev_c.open_time_ms)
        curr_ms = int(curr_c["openTimeMs"] if isinstance(curr_c, dict) else curr_c.open_time_ms)
        if curr_ms - prev_ms > step_ms and not is_expected_forex_closure(prev_ms, curr_ms, step_ms, symbol):
            return prev_ms
    return None


def has_unexplained_forex_gap(
    candles: list[dict[str, Any]] | list[CandleInput],
    timeframe: str,
    symbol: str = "",
) -> bool:
    """Return True if Forex/CFD candle series has missing bars outside normal market closures."""
    return find_earliest_unexplained_gap_ms(candles, timeframe, symbol) is not None


def is_forex_weekend_closed(now_ms: int, latest_candle_ms: int, symbol: str = "") -> bool:
    """Return True when `now_ms` falls in the weekend close after a fresh Friday close bar."""
    norm_sym = str(symbol or "").split(":")[-1].upper()
    if norm_sym in _CRYPTO_24_7_SYMBOLS:
        return False
    now_dt = datetime.fromtimestamp(now_ms / 1000.0, tz=timezone.utc)
    latest_dt = datetime.fromtimestamp(latest_candle_ms / 1000.0, tz=timezone.utc)
    in_weekend_now = (
        (now_dt.weekday() == 4 and now_dt.hour >= 21)
        or now_dt.weekday() == 5
        or (now_dt.weekday() == 6 and now_dt.hour < 22)
    )
    if not in_weekend_now:
        return False
    return latest_dt.weekday() == 4 and latest_dt.hour >= 19 and (now_ms - latest_candle_ms) <= 56 * 3_600_000


_IST_TZ = timezone(timedelta(hours=5, minutes=30))


def is_expected_indian_closure(prev_ms: int, curr_ms: int, step_ms: int) -> bool:
    """Return True if delta > step_ms on NSE/BSE reflects overnight, weekend, or holiday closure."""
    diff_ms = curr_ms - prev_ms
    if diff_ms <= step_ms:
        return True
    if step_ms >= 360 * 86_400_000 and diff_ms <= 370 * 86_400_000:
        return True
    if step_ms >= 28 * 86_400_000 and diff_ms <= 34 * 86_400_000:
        return True
    if step_ms >= 7 * 86_400_000 and diff_ms <= 14 * 86_400_000:
        return True

    prev_ist = datetime.fromtimestamp(prev_ms / 1000.0, tz=_IST_TZ)
    curr_ist = datetime.fromtimestamp(curr_ms / 1000.0, tz=_IST_TZ)
    if curr_ist.date() > prev_ist.date() and diff_ms <= 6 * 86_400_000:
        # Overnight / weekend / market holiday between distinct trading dates (1..5 calendar days)
        return True
    # Brief intraday auction/halt tolerance (< 2 bars slack only during open hours)
    return False


def has_unexplained_indian_gap(
    candles: list[dict[str, Any]] | list[CandleInput],
    timeframe: str,
) -> bool:
    """Return True if NSE/BSE candle series has missing bars during regular trading hours."""
    if len(candles) < 2:
        return False
    try:
        step_ms = get_timeframe_duration_ms(timeframe)
    except ValueError:
        return False
    if step_ms <= 0:
        return False

    for i in range(1, len(candles)):
        prev_c = candles[i - 1]
        curr_c = candles[i]
        prev_ms = int(prev_c["openTimeMs"] if isinstance(prev_c, dict) else prev_c.open_time_ms)
        curr_ms = int(curr_c["openTimeMs"] if isinstance(curr_c, dict) else curr_c.open_time_ms)
        if curr_ms - prev_ms > step_ms and not is_expected_indian_closure(prev_ms, curr_ms, step_ms):
            return True
    return False


def is_indian_market_closed(
    now_ms: int,
    latest_candle_ms: int,
    timeframe: str = "1D",
    latest_ingested_at_iso: str | None = None,
) -> bool:
    """Return True when NSE/BSE market is closed and cached data actually covers up to session close (15:30 IST)."""
    if latest_candle_ms <= 0 or now_ms <= latest_candle_ms:
        return False
    now_ist = datetime.fromtimestamp(now_ms / 1000.0, tz=_IST_TZ)
    latest_ist = datetime.fromtimestamp(latest_candle_ms / 1000.0, tz=_IST_TZ)

    # Check if NSE/BSE session is currently open (Mon-Fri 09:15..15:35 IST)
    is_weekday = now_ist.weekday() < 5
    minute_of_day = now_ist.hour * 60 + now_ist.minute
    if is_weekday and (9 * 60 + 15) <= minute_of_day < (15 * 60 + 35):
        return False

    # Find most recent completed session trading day in IST
    ref_day = now_ist.date()
    if is_weekday and minute_of_day < (9 * 60 + 15):
        ref_day = ref_day - timedelta(days=1)
    while ref_day.weekday() >= 5:
        ref_day = ref_day - timedelta(days=1)

    if latest_ist.date() > ref_day:
        return True
    if latest_ist.date() < ref_day:
        return False

    session_close_ist = datetime(ref_day.year, ref_day.month, ref_day.day, 15, 30, 0, tzinfo=_IST_TZ)
    session_close_ms = int(session_close_ist.timestamp() * 1000)

    try:
        tf_ms = get_timeframe_duration_ms(timeframe)
    except ValueError:
        tf_ms = 86_400_000

    # For intraday timeframes (< 1D), ensure the latest bar reaches 15:30 IST close
    # so a morning/midday fetch (e.g. 15:14) does NOT block backfilling 15:15..15:30 after close.
    if tf_ms < 86_400_000:
        return latest_candle_ms + max(tf_ms, 5 * 60_000) >= session_close_ms

    # For 1D/1W/1M/12M, if we know when the bar was ingested and it was fetched mid-session before 15:30 IST,
    # allow one post-close refresh so EOD close/volume matches intraday bars.
    if latest_ingested_at_iso:
        try:
            ingested_dt = datetime.fromisoformat(latest_ingested_at_iso.replace("Z", "+00:00"))
            if ingested_dt.tzinfo is None:
                ingested_dt = ingested_dt.replace(tzinfo=timezone.utc)
            if int(ingested_dt.timestamp() * 1000) < session_close_ms:
                return False
        except Exception:
            pass

    return True
