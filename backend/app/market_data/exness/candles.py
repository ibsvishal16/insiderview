"""Exness Historical Forex Candle Adapter (Zero Synthetic Candles or Volume)."""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import math
from typing import Any
from urllib.parse import urlencode

import httpx

from app.db import parse_timeframe
from app.diagnostics import log_event
from app.market_data.aggregator import (
    DetectedGap,
    TimeframeCapability,
    aggregate_candles,
    detect_missing_intervals,
)
from app.market_data.coindcx_candles import CandleCoverageMetadata
from app.market_data.exness.auth import ExnessAuthenticationService
from app.market_data.exness.config import ExnessConfig
from app.market_data.exness.normalizer import (
    EXNESS_VOLUME_UNAVAILABLE_UNIT,
    ExnessDataNormalizer,
    ExnessHistoricalBar,
)

# Exness Trader API official native timeframe mapping:
# S1, S5, S15, M1, M3, M5, M10, M15, M30, H1, H2, H4, D1, W1, MN
EXNESS_TIMEFRAME_MAP: dict[str, str] = {
    "1m": "M1",
    "3m": "M3",
    "5m": "M5",
    "10m": "M10",
    "15m": "M15",
    "30m": "M30",
    "1h": "H1",
    "2h": "H2",
    "4h": "H4",
    "1D": "D1",
    "1d": "D1",
    "1W": "W1",
    "1w": "W1",
    "1M": "MN",
}

# Accurate capability matrix: native vs aggregated intervals
FOREX_CAPABILITY_MATRIX: dict[str, TimeframeCapability] = {
    # Native Exness M1..M30
    "1m": TimeframeCapability("1m", True, "M1", "1m", 1),
    "3m": TimeframeCapability("3m", True, "M3", "3m", 1),
    "5m": TimeframeCapability("5m", True, "M5", "5m", 1),
    "10m": TimeframeCapability("10m", True, "M10", "10m", 1),
    "15m": TimeframeCapability("15m", True, "M15", "15m", 1),
    "30m": TimeframeCapability("30m", True, "M30", "30m", 1),
    # Native Exness H1, H2, H4
    "1h": TimeframeCapability("1h", True, "H1", "1h", 1),
    "2h": TimeframeCapability("2h", True, "H2", "2h", 1),
    # Aggregated from H1 (1h)
    "3h": TimeframeCapability("3h", False, "H1", "1h", 3),
    "4h": TimeframeCapability("4h", True, "H4", "4h", 1),
    "6h": TimeframeCapability("6h", False, "H1", "1h", 6),
    "8h": TimeframeCapability("8h", False, "H1", "1h", 8),
    "12h": TimeframeCapability("12h", False, "H1", "1h", 12),
    # Native Exness D1, W1, MN
    "1D": TimeframeCapability("1D", True, "D1", "1D", 1),
    "1W": TimeframeCapability("1W", True, "W1", "1W", 1),
    "1M": TimeframeCapability("1M", True, "MN", "1M", 1),
}


def resolve_forex_capability(timeframe: str) -> TimeframeCapability:
    """Resolve whether a timeframe is native to Exness or aggregated from lower intervals."""
    if timeframe in FOREX_CAPABILITY_MATRIX:
        return FOREX_CAPABILITY_MATRIX[timeframe]

    count, unit = parse_timeframe(timeframe)
    if unit == "m":
        return TimeframeCapability(timeframe, False, "M1", "1m", count)
    if unit == "h":
        return TimeframeCapability(timeframe, False, "H1", "1h", count)
    if unit == "D":
        return TimeframeCapability(timeframe, False, "D1", "1D", count)
    if unit == "W":
        return TimeframeCapability(timeframe, False, "W1", "1W", count)
    if unit == "M":
        return TimeframeCapability(timeframe, False, "MN", "1M", count)
    return TimeframeCapability(timeframe, False, "H1", "1h", 1)


class ExnessHistoricalCandles:
    """Retrieves and normalizes historical Forex candles from a configured Exness REST endpoint."""

    def __init__(
        self,
        *,
        config: ExnessConfig,
        auth_service: ExnessAuthenticationService,
    ) -> None:
        self.config = config
        self.auth_service = auth_service

    def _empty_coverage(
        self,
        *,
        instrument_id: str,
        symbol: str,
        timeframe: str,
        start_time_ms: int | None,
        end_time_ms: int | None,
        is_aggregated: bool = False,
        source_timeframe: str | None = None,
    ) -> CandleCoverageMetadata:
        return CandleCoverageMetadata(
            instrumentId=instrument_id,
            symbol=symbol,
            provider="EXNESS_API",
            productType="FOREX",
            timeframe=timeframe,
            isAggregated=is_aggregated,
            sourceTimeframe=source_timeframe or timeframe,
            requestedStartMs=start_time_ms,
            requestedEndMs=end_time_ms,
            retrievedCount=0,
            persistedCount=0,
            completeCandlesCount=0,
            incompleteBucketsCount=0,
            gapsDetected=0,
            hasIncompleteVolume=True,
            isRangeFullyCovered=False,
            volumeUnit=EXNESS_VOLUME_UNAVAILABLE_UNIT,
            volumeComparableAcrossProducts=False,
        )

    async def retrieve_candles(
        self,
        *,
        instrument_id: str,
        symbol: str,
        provider_symbol: str | None = None,
        timeframe: str,
        limit: int = 500,
        start_time_ms: int | None = None,
        end_time_ms: int | None = None,
        http_client: httpx.AsyncClient | None = None,
    ) -> dict[str, Any]:
        """Fetch historical OHLC candles. Aggregates unsupported intervals from native source intervals."""
        capability = resolve_forex_capability(timeframe)

        # -------------------------------------------------------------------------
        # Phase 3: Aggregation of non-native timeframes (e.g. 3h, 6h, 8h, 12h)
        # -------------------------------------------------------------------------
        if not capability.is_native:
            source_tf = capability.source_timeframe
            needed_source_bars = min(5000, max(50, limit * capability.expected_source_bars))
            source_res = await self.retrieve_candles(
                instrument_id=instrument_id,
                symbol=symbol,
                provider_symbol=provider_symbol,
                timeframe=source_tf,
                limit=needed_source_bars,
                start_time_ms=start_time_ms,
                end_time_ms=end_time_ms,
                http_client=http_client,
            )
            source_bars = source_res.get("bars") or []
            if not source_bars:
                cov = self._empty_coverage(
                    instrument_id=instrument_id,
                    symbol=symbol,
                    timeframe=timeframe,
                    start_time_ms=start_time_ms,
                    end_time_ms=end_time_ms,
                    is_aggregated=True,
                    source_timeframe=source_tf,
                )
                return {
                    "bars": [],
                    "gaps": [],
                    "coverage": cov,
                    "errorCode": source_res.get("errorCode"),
                    "error": source_res.get("error"),
                }

            source_inputs = [b.to_candle_input() for b in source_bars]
            agg_inputs, detected_gaps = aggregate_candles(
                source_inputs,
                source_timeframe=source_tf,
                target_timeframe=timeframe,
                source_label="EXNESS_API_AGGREGATION",
            )
            agg_bars = [
                ExnessHistoricalBar(
                    instrument_id=instrument_id,
                    symbol=symbol,
                    timeframe=timeframe,
                    open_time_ms=ci.open_time_ms,
                    open=ci.open,
                    high=ci.high,
                    low=ci.low,
                    close=ci.close,
                    executed_volume=ci.volume,
                    tick_count=int(ci.volume) if ci.volume else None,
                    volume_available=ci.volume is not None and ci.volume > 0,
                    is_complete=ci.is_complete,
                    price_basis="BID",
                    source="EXNESS_API_AGGREGATED",
                )
                for ci in agg_inputs
            ]
            complete_cnt = sum(1 for b in agg_bars if b.is_complete)
            coverage = CandleCoverageMetadata(
                instrumentId=instrument_id,
                symbol=symbol,
                provider="EXNESS_API",
                productType="FOREX",
                timeframe=timeframe,
                isAggregated=True,
                sourceTimeframe=source_tf,
                requestedStartMs=start_time_ms,
                requestedEndMs=end_time_ms,
                earliestCandleMs=agg_bars[0].open_time_ms if agg_bars else None,
                latestCandleMs=agg_bars[-1].open_time_ms if agg_bars else None,
                retrievedCount=len(agg_bars),
                persistedCount=0,
                completeCandlesCount=complete_cnt,
                incompleteBucketsCount=len(agg_bars) - complete_cnt,
                gapsDetected=len(detected_gaps),
                hasIncompleteVolume=any(not b.volume_available for b in agg_bars),
                isRangeFullyCovered=bool(agg_bars) and len(detected_gaps) == 0,
                volumeUnit=EXNESS_VOLUME_UNAVAILABLE_UNIT,
                volumeComparableAcrossProducts=False,
            )
            return {
                "bars": agg_bars,
                "gaps": detected_gaps,
                "coverage": coverage,
                "errorCode": None,
                "error": None,
            }

        # -------------------------------------------------------------------------
        # Native Interval Fetching
        # -------------------------------------------------------------------------
        coverage = self._empty_coverage(
            instrument_id=instrument_id,
            symbol=symbol,
            timeframe=timeframe,
            start_time_ms=start_time_ms,
            end_time_ms=end_time_ms,
        )

        if not self.config.has_credentials():
            return {
                "bars": [],
                "gaps": [],
                "coverage": coverage,
                "errorCode": "EXNESS_CREDENTIALS_REQUIRED",
                "error": (
                    "Exness API credentials required (set INSIDERVIEW_EXNESS_ACCOUNT_ID, "
                    "API_KEY, and API_SECRET from an eligible Exness Personal Area account)."
                ),
            }

        if not self.config.rest_base_url:
            return {
                "bars": [],
                "gaps": [],
                "coverage": coverage,
                "errorCode": "EXNESS_ENDPOINT_REQUIRED",
                "error": (
                    "Official Exness REST base URL required from Personal Area API Developer Portal."
                ),
            }

        auth_status = self.auth_service.get_status()
        if auth_status.state != "AUTHENTICATED":
            auth_status = await self.auth_service.authenticate(http_client=http_client)
        if auth_status.state != "AUTHENTICATED":
            return {
                "bars": [],
                "gaps": [],
                "coverage": coverage,
                "errorCode": "EXNESS_AUTH_FAILED",
                "error": auth_status.lastError or "Exness authentication failed.",
            }

        exness_tf = EXNESS_TIMEFRAME_MAP.get(timeframe)
        if not exness_tf:
            return {
                "bars": [],
                "gaps": [],
                "coverage": coverage,
                "errorCode": "EXNESS_INVALID_TIMEFRAME",
                "error": f"Timeframe '{timeframe}' is not a valid native Exness interval.",
            }

        norm_symbol = ExnessDataNormalizer.normalize_symbol(provider_symbol or symbol)
        suffix = self.config.symbol_suffix or ""
        req_instrument = f"{norm_symbol}{suffix}"

        now = datetime.now(timezone.utc)
        # Limit target chunk size to avoid triggering Cloudflare edge rate limits
        total_target = max(1, min(limit, 5000))
        target_dt = (
            datetime.fromtimestamp(end_time_ms / 1000.0, tz=timezone.utc)
            if (end_time_ms is not None and end_time_ms > 0)
            else now
        )

        owns_client = http_client is None
        client = http_client or httpx.AsyncClient(timeout=self.config.request_timeout_sec)
        bars_by_ts: dict[int, ExnessHistoricalBar] = {}
        last_oldest_ms: int | None = None
        max_chunks = math.ceil(total_target / 1000)

        try:
            for chunk_idx in range(max_chunks):
                needed = total_target - len(bars_by_ts)
                if needed <= 0:
                    break
                chunk_size = min(1000, needed)

                if start_time_ms is not None and start_time_ms > 0:
                    if int(target_dt.timestamp() * 1000) <= start_time_ms:
                        break

                query_params: dict[str, Any] = {
                    "count": -chunk_size,
                    "from": target_dt.strftime("%Y-%m-%dT%H:%M:%SZ"),
                    "instrument": req_instrument,
                    "price_type": "bid",
                    "timeframe": exness_tf,
                }

                # Sort query keys deterministically for canonical signing
                sorted_query = urlencode(sorted(query_params.items()))
                candles_endpoint = f"/v1/market-data/accounts/{self.config.account_id}/candles"
                full_signing_path = f"{candles_endpoint}?{sorted_query}"
                url = f"{self.config.rest_base_url}{full_signing_path}"

                headers = self.auth_service.build_signed_headers(
                    method="GET",
                    path=full_signing_path,
                )

                resp = await client.get(url, headers=headers)

                # Rate-limit handling with bounded backoff
                if resp.status_code == 429:
                    retry_header = resp.headers.get("retry-after")
                    retry_sec = float(retry_header) if retry_header and retry_header.isdigit() else 2.0
                    if retry_sec > 10.0:
                        log_event(
                            "exness_rate_limit_extended",
                            f"Exness rate limit active ({retry_sec}s retry-after). Falling back to local cache.",
                            level=30,
                        )
                        return {
                            "bars": [bars_by_ts[k] for k in sorted(bars_by_ts.keys())],
                            "gaps": [],
                            "coverage": coverage,
                            "errorCode": "EXNESS_RATE_LIMITED",
                            "error": f"Exness API rate limit active ({int(retry_sec)}s cooldown). Showing available cached data.",
                        }
                    # Short transient backoff (max 1 retry)
                    await asyncio.sleep(min(retry_sec, 3.0))
                    headers = self.auth_service.build_signed_headers(
                        method="GET",
                        path=full_signing_path,
                    )
                    resp = await client.get(url, headers=headers)
                    if resp.status_code == 429:
                        return {
                            "bars": [bars_by_ts[k] for k in sorted(bars_by_ts.keys())],
                            "gaps": [],
                            "coverage": coverage,
                            "errorCode": "EXNESS_RATE_LIMITED",
                            "error": "Exness API rate limit active. Showing available cached data.",
                        }

                if resp.status_code == 404:
                    log_event(
                        "exness_instrument_not_found",
                        f"Exness instrument '{req_instrument}' not found or unsupported (HTTP 404)",
                        level=30,
                    )
                    return {
                        "bars": [],
                        "gaps": [],
                        "coverage": coverage,
                        "errorCode": "EXNESS_INSTRUMENT_UNSUPPORTED",
                        "error": f"Instrument '{symbol}' is not available on this Exness account type.",
                    }

                if resp.status_code == 400:
                    err_msg = "Invalid request to Exness API"
                    try:
                        err_payload = resp.json()
                        err_msg = err_payload.get("error_message") or err_payload.get("message") or err_msg
                    except Exception:
                        pass
                    return {
                        "bars": [],
                        "gaps": [],
                        "coverage": coverage,
                        "errorCode": "EXNESS_BAD_REQUEST",
                        "error": f"Exness API error: {err_msg}",
                    }

                resp.raise_for_status()
                payload = resp.json()
                raw_rows = payload.get("candles") if isinstance(payload, dict) else payload
                if not isinstance(raw_rows, list) or not raw_rows:
                    break

                chunk_bars: list[ExnessHistoricalBar] = []
                for row in raw_rows:
                    if not isinstance(row, dict):
                        continue
                    bar = ExnessDataNormalizer.normalize_historical_bar(
                        row,
                        instrument_id=instrument_id,
                        symbol=symbol,
                        timeframe=timeframe,
                    )
                    bars_by_ts[bar.open_time_ms] = bar
                    chunk_bars.append(bar)

                if not chunk_bars:
                    break

                oldest_chunk_ms = min(b.open_time_ms for b in chunk_bars)
                if last_oldest_ms is not None and oldest_chunk_ms >= last_oldest_ms:
                    break
                last_oldest_ms = oldest_chunk_ms

                if start_time_ms is not None and oldest_chunk_ms <= start_time_ms:
                    break

                if len(chunk_bars) < chunk_size:
                    break

                target_dt = datetime.fromtimestamp(oldest_chunk_ms / 1000.0, tz=timezone.utc)
                if chunk_idx < max_chunks - 1:
                    await asyncio.sleep(0.2)

            bars = [bars_by_ts[k] for k in sorted(bars_by_ts.keys())]
            candle_inputs = [b.to_candle_input() for b in bars]
            detected_gaps: list[DetectedGap] = []
            if len(candle_inputs) >= 2:
                detected_gaps = detect_missing_intervals(
                    candle_inputs,
                    timeframe,
                    requested_start_ms=start_time_ms,
                    requested_end_ms=end_time_ms,
                )

            any_vol_unavailable = any(not b.volume_available for b in bars) or not bars
            complete_cnt = sum(1 for b in bars if b.is_complete)
            coverage = CandleCoverageMetadata(
                instrumentId=instrument_id,
                symbol=symbol,
                provider="EXNESS_API",
                productType="FOREX",
                timeframe=timeframe,
                isAggregated=False,
                sourceTimeframe=timeframe,
                requestedStartMs=start_time_ms,
                requestedEndMs=end_time_ms,
                earliestCandleMs=bars[0].open_time_ms if bars else None,
                latestCandleMs=bars[-1].open_time_ms if bars else None,
                retrievedCount=len(bars),
                persistedCount=0,
                completeCandlesCount=complete_cnt,
                incompleteBucketsCount=len(bars) - complete_cnt,
                gapsDetected=len(detected_gaps),
                hasIncompleteVolume=any_vol_unavailable,
                isRangeFullyCovered=bool(bars) and len(detected_gaps) == 0,
                volumeUnit=EXNESS_VOLUME_UNAVAILABLE_UNIT,
                volumeComparableAcrossProducts=False,
            )
            return {
                "bars": bars,
                "gaps": detected_gaps,
                "coverage": coverage,
                "errorCode": None,
                "error": None,
            }
        except Exception as exc:
            is_404 = "404" in str(exc)
            err_level = 20 if is_404 else 40
            log_event(
                "exness_historical_candles_notice" if is_404 else "exness_historical_candles_error",
                f"Exness historical candles error for {instrument_id} ({timeframe}): {exc}",
                level=err_level,
            )
            return {
                "bars": [bars_by_ts[k] for k in sorted(bars_by_ts.keys())],
                "gaps": [],
                "coverage": coverage,
                "errorCode": "EXNESS_HISTORICAL_CANDLES_UNAVAILABLE" if is_404 else "EXNESS_CANDLE_FETCH_ERROR",
                "error": str(exc),
            }
        finally:
            if owns_client:
                await client.aclose()
