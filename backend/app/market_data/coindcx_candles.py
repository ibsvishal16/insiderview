"""CoinDCX Spot & Futures Historical Candle Adapters, Pagination & Backfill Coordinator.

Endpoints:
- Spot Historical Candles:
  GET https://api.coindcx.com/market_data/candles
  Query params: pair, interval ('1m'|'15m'|'1h'|'1d'), startTime (ms), endTime (ms), limit (<=1000)
- Futures Historical Candlesticks:
  GET https://public.coindcx.com/market_data/candlesticks
  Query params: pair, from (seconds), to (seconds), resolution ('1'|'5'|'60'|'1D'), pcode='f'
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from typing import Any, Literal

import httpx
from pydantic import BaseModel, ValidationError

from app.db import CandleInput
from app.diagnostics import log_event
from app.market_data.aggregator import (
    TIMEFRAME_DURATION_MS,
    DetectedGap,
    aggregate_candles,
    compute_utc_bucket_end_ms,
    detect_missing_intervals,
    get_timeframe_duration_ms,
    resolve_timeframe_capability,
)

COINDCX_SPOT_CANDLES_URL = "https://api.coindcx.com/market_data/candles"
COINDCX_PUBLIC_CANDLES_URL = "https://public.coindcx.com/market_data/candles"
COINDCX_FUTURES_CANDLES_URL = "https://public.coindcx.com/market_data/candlesticks"

MAX_SPOT_LIMIT = 1000
MAX_FUTURES_LIMIT = 25_000
MAX_PAGINATION_PAGES = 10
DEFAULT_TIMEOUT_SEC = 15.0
MAX_RETRIES = 3


class CandleCoverageMetadata(BaseModel):
    """Accurate historical coverage, completeness, volume unit, and gap summary for a candle query/backfill."""

    instrumentId: str
    symbol: str
    provider: str
    productType: Literal["SPOT", "FUTURES", "FOREX", "STOCK", "INDEX"]
    timeframe: str
    isAggregated: bool
    sourceTimeframe: str
    requestedStartMs: int | None = None
    requestedEndMs: int | None = None
    earliestCandleMs: int | None = None
    latestCandleMs: int | None = None
    retrievedCount: int = 0
    persistedCount: int = 0
    completeCandlesCount: int = 0
    incompleteBucketsCount: int = 0
    gapsDetected: int = 0
    hasIncompleteVolume: bool = False
    isRangeFullyCovered: bool = False
    volumeUnit: str = "BASE_ASSET"
    volumeComparableAcrossProducts: bool = False


def resolve_volume_unit_label(
    product_type: Literal["SPOT", "FUTURES", "FOREX"],
    base_currency: str | None = None,
) -> str:
    """Return the exact, non-interchangeable volume unit label for the given product type."""
    base = (base_currency or "").strip().upper()
    if product_type == "SPOT":
        return f"{base} (Spot Base Asset)" if base else "Spot Base Asset"
    if product_type == "FUTURES":
        return f"{base} (Futures Contract Qty)" if base else "Futures Contract Qty"
    return "Unavailable (Forex OTC Quotes)"


def normalize_timestamp_ms(raw_ts: Any) -> int:
    """Normalize an epoch timestamp (seconds or milliseconds) or ISO 8601 string into UTC milliseconds."""
    if isinstance(raw_ts, str):
        # Handle ISO 8601 datetime strings (e.g. '2026-11-11T09:45:00+00:00' or '2026-11-11T09:45:00Z')
        cleaned = raw_ts.strip()
        if "T" in cleaned or "-" in cleaned:
            try:
                # Replace trailing 'Z' if present for fromisoformat compatibility in Python 3.10
                iso_clean = cleaned.replace("Z", "+00:00") if cleaned.endswith("Z") else cleaned
                dt = datetime.fromisoformat(iso_clean)
                return int(dt.timestamp() * 1000)
            except Exception:
                pass
    val = int(float(raw_ts))
    if val <= 0:
        raise ValueError(f"Non-positive timestamp: {raw_ts}")
    # Timestamps below 10^10 are in epoch seconds; convert to milliseconds
    if val < 10_000_000_000:
        return val * 1000
    return val


def is_recoverable_status(status_code: int) -> bool:
    return status_code == 429 or status_code in (500, 502, 503, 504)


def parse_retry_after(header_value: str | None, default_delay: float = 1.0) -> float:
    if not header_value:
        return default_delay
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
        return default_delay


async def _get_with_backoff(
    client: httpx.AsyncClient,
    url: str,
    params: dict[str, Any],
    max_retries: int = MAX_RETRIES,
) -> Any:
    import random

    last_exc: Exception | None = None
    for attempt in range(max_retries):
        try:
            resp = await client.get(url, params=params)
            if resp.status_code == 429 or resp.status_code >= 500:
                retry_header = resp.headers.get("Retry-After")
                retry_after_sec = parse_retry_after(
                    retry_header, default_delay=0.25 * (2**attempt)
                )
                raise httpx.HTTPStatusError(
                    f"HTTP {resp.status_code} rate-limit/server error on {url} (Retry-After: {retry_after_sec}s)",
                    request=resp.request,
                    response=resp,
                )
            if 400 <= resp.status_code < 500 and resp.status_code != 429:
                # Permanent client error (400, 401, 403, 404, 422) -> Do not retry
                resp.raise_for_status()
            resp.raise_for_status()
            return resp.json()
        except httpx.HTTPStatusError as exc:
            last_exc = exc
            if not is_recoverable_status(exc.response.status_code):
                raise
            if attempt + 1 < max_retries:
                retry_header = (
                    exc.response.headers.get("Retry-After") if exc.response else None
                )
                if exc.response.status_code == 429 and retry_header:
                    delay = parse_retry_after(retry_header, 0.25 * (2**attempt))
                else:
                    jitter = random.uniform(0.02, 0.1)
                    delay = min(4.0, 0.25 * (2**attempt) + jitter)
                await asyncio.sleep(delay)
        except (httpx.TimeoutException, httpx.NetworkError) as exc:
            last_exc = exc
            if attempt + 1 < max_retries:
                jitter = random.uniform(0.02, 0.1)
                delay = min(4.0, 0.25 * (2**attempt) + jitter)
                await asyncio.sleep(delay)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            last_exc = exc
            if attempt + 1 < max_retries:
                jitter = random.uniform(0.02, 0.1)
                delay = min(4.0, 0.25 * (2**attempt) + jitter)
                await asyncio.sleep(delay)
    assert last_exc is not None
    raise last_exc


class CoinDCXSpotCandleAdapter:
    """Retrieves and validates historical Spot candles from CoinDCX."""

    def __init__(self, endpoint_url: str = COINDCX_SPOT_CANDLES_URL) -> None:
        self.endpoint_url = endpoint_url

    def parse_spot_response(
        self,
        payload: Any,
        *,
        instrument_key: str,
        timeframe: str,
    ) -> tuple[list[CandleInput], int]:
        """Parse, validate, deduplicate, and sort ascending a raw Spot candles payload."""
        if not isinstance(payload, list):
            raise ValueError("Malformed CoinDCX Spot candles response: expected a JSON list")

        deduped: dict[int, CandleInput] = {}
        rejected = 0

        for item in payload:
            if not isinstance(item, dict):
                rejected += 1
                continue
            try:
                open_ms = normalize_timestamp_ms(item.get("time"))
                candle = CandleInput(
                    symbol=instrument_key,
                    timeframe=timeframe,
                    open_time_ms=open_ms,
                    open=float(item["open"]),
                    high=float(item["high"]),
                    low=float(item["low"]),
                    close=float(item["close"]),
                    volume=float(item.get("volume", 0.0)),
                    is_complete=True,
                    source="COINDCX_SPOT_HISTORICAL",
                )
                deduped[open_ms] = candle
            except (KeyError, TypeError, ValueError, ValidationError):
                rejected += 1

        sorted_candles = [deduped[k] for k in sorted(deduped.keys())]
        return sorted_candles, rejected

    async def fetch_candles(
        self,
        *,
        pair: str,
        instrument_key: str,
        interval: str,
        timeframe: str,
        start_time_ms: int | None = None,
        end_time_ms: int | None = None,
        limit: int = 500,
        client: httpx.AsyncClient | None = None,
    ) -> list[CandleInput]:
        own_client = client is None
        http = client or httpx.AsyncClient(timeout=DEFAULT_TIMEOUT_SEC)
        safe_limit = max(1, min(MAX_SPOT_LIMIT, int(limit)))

        params: dict[str, Any] = {
            "pair": pair,
            "interval": interval,
            "limit": safe_limit,
        }
        if start_time_ms is not None and start_time_ms > 0:
            params["startTime"] = int(start_time_ms)
        if end_time_ms is not None and end_time_ms > 0:
            params["endTime"] = int(end_time_ms)

        try:
            raw = await _get_with_backoff(http, self.endpoint_url, params)
            candles, _ = self.parse_spot_response(
                raw, instrument_key=instrument_key, timeframe=timeframe
            )
            return candles
        finally:
            if own_client:
                await http.aclose()

    async def fetch_paginated_range(
        self,
        *,
        pair: str,
        instrument_key: str,
        interval: str,
        timeframe: str,
        start_time_ms: int | None = None,
        end_time_ms: int | None = None,
        target_limit: int = 500,
        max_pages: int = MAX_PAGINATION_PAGES,
        client: httpx.AsyncClient | None = None,
    ) -> tuple[list[CandleInput], list[DetectedGap]]:
        """Fetch historical Spot candles with bounded pagination and failure gap recording."""
        own_client = client is None
        http = client or httpx.AsyncClient(timeout=DEFAULT_TIMEOUT_SEC)
        step_ms = get_timeframe_duration_ms(timeframe)
        deduped: dict[int, CandleInput] = {}
        failed_gaps: list[DetectedGap] = []

        try:
            # Ensure Spot always receives explicit startTime when endTime is set,
            # because CoinDCX Spot ignores endTime-only queries and returns latest bars.
            effective_start_ms = start_time_ms
            if effective_start_ms is None and end_time_ms is not None:
                effective_start_ms = max(1, end_time_ms - target_limit * step_ms)

            # Single-page fetch when range is unbounded or fits in one request
            if effective_start_ms is None or end_time_ms is None or target_limit <= MAX_SPOT_LIMIT:
                page_limit = min(MAX_SPOT_LIMIT, max(1, target_limit))
                try:
                    bars = await self.fetch_candles(
                        pair=pair,
                        instrument_key=instrument_key,
                        interval=interval,
                        timeframe=timeframe,
                        start_time_ms=effective_start_ms,
                        end_time_ms=end_time_ms,
                        limit=page_limit,
                        client=http,
                    )
                    for b in bars:
                        deduped[b.open_time_ms] = b
                except Exception as exc:
                    if effective_start_ms and end_time_ms and end_time_ms > effective_start_ms:
                        failed_gaps.append(
                            DetectedGap(
                                symbol=instrument_key,
                                timeframe=timeframe,
                                gap_start_ms=effective_start_ms,
                                gap_end_ms=end_time_ms,
                                notes=f"Spot candle fetch failed: {exc}",
                            )
                        )
                    else:
                        raise
            else:
                # Forward bounded window pagination from effective_start_ms to end_time_ms
                cursor_start = effective_start_ms
                window_span_ms = MAX_SPOT_LIMIT * step_ms
                pages_fetched = 0

                while (
                    cursor_start < end_time_ms
                    and pages_fetched < max_pages
                    and len(deduped) < target_limit
                ):
                    cursor_end = min(end_time_ms, cursor_start + window_span_ms)
                    pages_fetched += 1
                    try:
                        bars = await self.fetch_candles(
                            pair=pair,
                            instrument_key=instrument_key,
                            interval=interval,
                            timeframe=timeframe,
                            start_time_ms=cursor_start,
                            end_time_ms=cursor_end,
                            limit=MAX_SPOT_LIMIT,
                            client=http,
                        )
                        for b in bars:
                            deduped[b.open_time_ms] = b
                    except Exception as exc:
                        failed_gaps.append(
                            DetectedGap(
                                symbol=instrument_key,
                                timeframe=timeframe,
                                gap_start_ms=cursor_start,
                                gap_end_ms=cursor_end,
                                notes=f"Spot pagination window failed: {exc}",
                            )
                        )

                    next_start = cursor_end + step_ms
                    if next_start <= cursor_start:
                        break
                    cursor_start = next_start

            sorted_bars = [deduped[k] for k in sorted(deduped.keys())]
            seq_gaps = detect_missing_intervals(
                sorted_bars,
                timeframe,
                requested_start_ms=start_time_ms,
                requested_end_ms=end_time_ms,
            )
            # Ensure symbol on empty-range gap matches instrument_key
            normalized_gaps = [
                DetectedGap(
                    symbol=instrument_key,
                    timeframe=g.timeframe,
                    gap_start_ms=g.gap_start_ms,
                    gap_end_ms=g.gap_end_ms,
                    notes=g.notes,
                )
                for g in (*failed_gaps, *seq_gaps)
            ]
            return sorted_bars, normalized_gaps
        finally:
            if own_client:
                await http.aclose()


class CoinDCXFuturesCandleAdapter:
    """Retrieves and validates historical Futures candlesticks from CoinDCX."""

    def __init__(self, endpoint_url: str = COINDCX_FUTURES_CANDLES_URL) -> None:
        self.endpoint_url = endpoint_url

    def parse_futures_response(
        self,
        payload: Any,
        *,
        instrument_key: str,
        timeframe: str,
    ) -> tuple[list[CandleInput], int]:
        """Parse, validate, deduplicate, and sort ascending a raw Futures candlesticks payload."""
        if not isinstance(payload, dict):
            raise ValueError("Malformed CoinDCX Futures candlesticks response: expected JSON object")

        status_flag = str(payload.get("s", "")).strip().lower()
        if status_flag == "no_data":
            return [], 0
        if status_flag and status_flag != "ok":
            raise ValueError(f"CoinDCX Futures candlesticks returned non-ok status: {status_flag}")

        data_list = payload.get("data")
        if data_list is None:
            return [], 0
        if not isinstance(data_list, list):
            raise ValueError("Malformed CoinDCX Futures candlesticks 'data' field: expected list")

        deduped: dict[int, CandleInput] = {}
        rejected = 0

        for item in data_list:
            if not isinstance(item, dict):
                rejected += 1
                continue
            try:
                open_ms = normalize_timestamp_ms(item.get("time"))
                candle = CandleInput(
                    symbol=instrument_key,
                    timeframe=timeframe,
                    open_time_ms=open_ms,
                    open=float(item["open"]),
                    high=float(item["high"]),
                    low=float(item["low"]),
                    close=float(item["close"]),
                    volume=float(item.get("volume", 0.0)),
                    is_complete=True,
                    source="COINDCX_FUTURES_HISTORICAL",
                )
                deduped[open_ms] = candle
            except (KeyError, TypeError, ValueError, ValidationError):
                rejected += 1

        sorted_candles = [deduped[k] for k in sorted(deduped.keys())]
        return sorted_candles, rejected

    async def fetch_candles(
        self,
        *,
        pair: str,
        instrument_key: str,
        resolution: str,
        timeframe: str,
        from_sec: int,
        to_sec: int,
        client: httpx.AsyncClient | None = None,
    ) -> list[CandleInput]:
        own_client = client is None
        http = client or httpx.AsyncClient(timeout=DEFAULT_TIMEOUT_SEC)
        params: dict[str, Any] = {
            "pair": pair,
            "from": int(from_sec),
            "to": int(to_sec),
            "resolution": resolution,
            "pcode": "f",
        }
        try:
            raw = await _get_with_backoff(http, self.endpoint_url, params)
            candles, _ = self.parse_futures_response(
                raw, instrument_key=instrument_key, timeframe=timeframe
            )
            return candles
        finally:
            if own_client:
                await http.aclose()

    async def fetch_paginated_range(
        self,
        *,
        pair: str,
        instrument_key: str,
        resolution: str,
        timeframe: str,
        start_time_ms: int,
        end_time_ms: int,
        explicit_start_ms: int | None = None,
        explicit_end_ms: int | None = None,
        target_limit: int = 500,
        max_pages: int = MAX_PAGINATION_PAGES,
        client: httpx.AsyncClient | None = None,
    ) -> tuple[list[CandleInput], list[DetectedGap]]:
        """Fetch historical Futures candles across bounded [from, to] epoch-second windows."""
        own_client = client is None
        http = client or httpx.AsyncClient(timeout=DEFAULT_TIMEOUT_SEC)
        step_ms = get_timeframe_duration_ms(timeframe)
        window_span_ms = MAX_FUTURES_LIMIT * step_ms

        deduped: dict[int, CandleInput] = {}
        failed_gaps: list[DetectedGap] = []
        cursor_start_ms = start_time_ms
        pages_fetched = 0

        try:
            while (
                cursor_start_ms < end_time_ms
                and pages_fetched < max_pages
                and len(deduped) < target_limit
            ):
                cursor_end_ms = min(end_time_ms, cursor_start_ms + window_span_ms)
                pages_fetched += 1
                try:
                    bars = await self.fetch_candles(
                        pair=pair,
                        instrument_key=instrument_key,
                        resolution=resolution,
                        timeframe=timeframe,
                        from_sec=max(1, cursor_start_ms // 1000),
                        to_sec=max(2, cursor_end_ms // 1000),
                        client=http,
                    )
                    if not bars:
                        break
                    for b in bars:
                        deduped[b.open_time_ms] = b
                except Exception as exc:
                    failed_gaps.append(
                        DetectedGap(
                            symbol=instrument_key,
                            timeframe=timeframe,
                            gap_start_ms=cursor_start_ms,
                            gap_end_ms=cursor_end_ms,
                            notes=f"Futures pagination window failed: {exc}",
                        )
                    )

                next_start = cursor_end_ms + step_ms
                if next_start <= cursor_start_ms:
                    break
                cursor_start_ms = next_start

            sorted_bars = [deduped[k] for k in sorted(deduped.keys())]
            seq_gaps = detect_missing_intervals(
                sorted_bars,
                timeframe,
                requested_start_ms=explicit_start_ms,
                requested_end_ms=explicit_end_ms,
            )
            normalized_gaps = [
                DetectedGap(
                    symbol=instrument_key,
                    timeframe=g.timeframe,
                    gap_start_ms=g.gap_start_ms,
                    gap_end_ms=g.gap_end_ms,
                    notes=g.notes,
                )
                for g in (*failed_gaps, *seq_gaps)
            ]
            return sorted_bars, normalized_gaps
        finally:
            if own_client:
                await http.aclose()


class HistoricalCandleCoordinator:
    """Coordinates native vs aggregated historical candle retrieval for Spot & Futures."""

    def __init__(
        self,
        spot_adapter: CoinDCXSpotCandleAdapter | None = None,
        futures_adapter: CoinDCXFuturesCandleAdapter | None = None,
        max_concurrent_requests: int = 4,
    ) -> None:
        self.spot_adapter = spot_adapter or CoinDCXSpotCandleAdapter()
        self.futures_adapter = futures_adapter or CoinDCXFuturesCandleAdapter()
        self._semaphore = asyncio.Semaphore(max_concurrent_requests)

    async def retrieve_candles(
        self,
        *,
        instrument_id: str,
        symbol: str,
        provider_pair: str,
        product_type: Literal["SPOT", "FUTURES"],
        timeframe: str,
        limit: int = 300,
        start_time_ms: int | None = None,
        end_time_ms: int | None = None,
        base_currency: str | None = None,
        client: httpx.AsyncClient | None = None,
    ) -> tuple[list[CandleInput], list[DetectedGap], CandleCoverageMetadata]:
        import time

        cap = resolve_timeframe_capability(product_type, timeframe)
        if cap.source_timeframe == "TRADE":
            # Seconds timeframes are formed directly from live WebSocket trade ticks without REST synthesis
            coverage = CandleCoverageMetadata(
                instrumentId=instrument_id,
                symbol=symbol,
                provider="COINDCX",
                productType=product_type,
                timeframe=timeframe,
                isAggregated=True,
                sourceTimeframe=cap.source_timeframe,
                requestedStartMs=start_time_ms,
                requestedEndMs=end_time_ms,
                volumeUnit=resolve_volume_unit_label(product_type, base_currency),
                volumeComparableAcrossProducts=False,
            )
            return [], [], coverage

        now_ms = int(time.time() * 1000)
        resolved_end_ms = end_time_ms if end_time_ms and end_time_ms > 0 else now_ms

        source_step_ms = get_timeframe_duration_ms(cap.source_timeframe)
        target_step_ms = get_timeframe_duration_ms(timeframe)
        needed_source_bars = max(limit * cap.expected_source_bars, 50)
        resolved_start_ms = (
            start_time_ms
            if start_time_ms and start_time_ms > 0
            else resolved_end_ms - needed_source_bars * source_step_ms
        )

        async with self._semaphore:
            if product_type == "SPOT":
                use_explicit_spot_range = (
                    start_time_ms is not None
                    or end_time_ms is not None
                    or needed_source_bars > MAX_SPOT_LIMIT
                )
                spot_start = resolved_start_ms if use_explicit_spot_range else None
                spot_end = resolved_end_ms if use_explicit_spot_range else None
                source_candles, source_gaps = await self.spot_adapter.fetch_paginated_range(
                    pair=provider_pair,
                    instrument_key=instrument_id,
                    interval=cap.provider_interval_code,
                    timeframe=cap.source_timeframe,
                    start_time_ms=spot_start,
                    end_time_ms=spot_end,
                    target_limit=min(50_000, needed_source_bars),
                    client=client,
                )
            else:
                source_candles, source_gaps = await self.futures_adapter.fetch_paginated_range(
                    pair=provider_pair,
                    instrument_key=instrument_id,
                    resolution=cap.provider_interval_code,
                    timeframe=cap.source_timeframe,
                    start_time_ms=resolved_start_ms,
                    end_time_ms=resolved_end_ms,
                    explicit_start_ms=start_time_ms,
                    explicit_end_ms=end_time_ms,
                    target_limit=min(50_000, needed_source_bars),
                    client=client,
                )

        if cap.is_native:
            final_candles = source_candles[-limit:] if limit > 0 else source_candles
            final_gaps = source_gaps
        else:
            agg_candles, agg_gaps = aggregate_candles(
                source_candles,
                cap.source_timeframe,
                timeframe,
                source_label=f"COINDCX_{product_type}_AGG",
            )
            final_candles = agg_candles[-limit:] if limit > 0 else agg_candles
            # Normalize any source pagination failure gaps to the requested target timeframe
            remapped_source_gaps = [
                DetectedGap(
                    symbol=instrument_id,
                    timeframe=timeframe,
                    gap_start_ms=g.gap_start_ms,
                    gap_end_ms=g.gap_end_ms,
                    notes=g.notes,
                )
                for g in source_gaps
            ]
            deduped_gaps: dict[tuple[int, int], DetectedGap] = {}
            for g in (*remapped_source_gaps, *agg_gaps):
                deduped_gaps[(g.gap_start_ms, g.gap_end_ms)] = g
            final_gaps = list(deduped_gaps.values())

        # Phase 3.2 audit fix: CoinDCX REST responses include the currently forming bucket
        # (its UTC end lies in the future). Never label that bar as a complete historical candle.
        final_candles = [
            c.model_copy(update={"is_complete": False})
            if c.is_complete and compute_utc_bucket_end_ms(c.open_time_ms, timeframe) > now_ms
            else c
            for c in final_candles
        ]

        earliest_ms = final_candles[0].open_time_ms if final_candles else None
        latest_ms = final_candles[-1].open_time_ms if final_candles else None
        complete_count = sum(1 for c in final_candles if c.is_complete)
        incomplete_count = sum(1 for c in final_candles if not c.is_complete)

        range_covered = bool(final_candles) and len(final_gaps) == 0 and incomplete_count == 0
        if range_covered and start_time_ms is not None and earliest_ms is not None:
            if earliest_ms > start_time_ms + target_step_ms:
                range_covered = False
        if range_covered and end_time_ms is not None and latest_ms is not None:
            if latest_ms + target_step_ms < end_time_ms:
                range_covered = False

        coverage = CandleCoverageMetadata(
            instrumentId=instrument_id,
            symbol=symbol,
            provider="COINDCX",
            productType=product_type,
            timeframe=timeframe,
            isAggregated=not cap.is_native,
            sourceTimeframe=cap.source_timeframe,
            requestedStartMs=start_time_ms,
            requestedEndMs=end_time_ms,
            earliestCandleMs=earliest_ms,
            latestCandleMs=latest_ms,
            retrievedCount=len(final_candles),
            persistedCount=len(final_candles),
            completeCandlesCount=complete_count,
            incompleteBucketsCount=incomplete_count,
            gapsDetected=len(final_gaps),
            hasIncompleteVolume=incomplete_count > 0,
            isRangeFullyCovered=range_covered,
            volumeUnit=resolve_volume_unit_label(product_type, base_currency),
            volumeComparableAcrossProducts=False,
        )

        log_event(
            "coindcx_candles_retrieved",
            f"Retrieved {len(final_candles)} {timeframe} candles for {instrument_id}",
            details=coverage.model_dump(),
        )
        return final_candles, final_gaps, coverage
