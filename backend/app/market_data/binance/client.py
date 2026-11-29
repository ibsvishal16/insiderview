"""Binance Public REST API Client for Level-2 Order Book Snapshots & Klines.

Public Endpoints (Zero authentication or API keys required):
- Spot Public Market Data CDN REST API: `https://data-api.binance.vision`
- USD-M Futures REST API: `https://fapi.binance.com`
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from datetime import datetime, timezone
import math
import re
import time
from typing import Any, Literal

import httpx

from app.db import CandleInput, parse_timeframe
from app.diagnostics import log_event
from app.market_data.aggregator import TimeframeCapability, aggregate_candles
from app.market_data.binance.catalog import resolve_binance_raw_symbol
from app.market_data.http_pool import acquire_http_client
from app.market_data.trade_processor import NormalizedTradeEvent, ProductTypeLiteral

BINANCE_SPOT_REST_BASE = "https://data-api.binance.vision"
BINANCE_FUTURES_REST_BASE = "https://fapi.binance.com"
DEFAULT_HTTP_TIMEOUT = 10.0

_binance_ban_until_ms: dict[str, int] = {}
_binance_used_weight_1m: dict[str, tuple[int, int]] = {}
_BANNED_UNTIL_RE = re.compile(r"banned until (\d{10,16})", re.IGNORECASE)

# Official 1-minute Binance IP weight budgets (Spot: 6000/min, USD-M Futures: 2400/min)
_BINANCE_WEIGHT_LIMIT_1M: dict[str, int] = {
    "SPOT": 6000,
    "FUTURES": 2400,
}


def reset_binance_rest_cooldown(product_type: ProductTypeLiteral | None = None) -> None:
    """Clear tracked Binance REST cooldown and weight budget state (primarily for tests)."""
    if product_type is None:
        _binance_ban_until_ms.clear()
        _binance_used_weight_1m.clear()
    else:
        _binance_ban_until_ms.pop(product_type, None)
        _binance_used_weight_1m.pop(product_type, None)


def is_binance_rest_in_cooldown(product_type: ProductTypeLiteral) -> bool:
    """Return True if Binance REST requests are currently paused/cooled down for this product."""
    ban_until = _binance_ban_until_ms.get(product_type, 0)
    return ban_until > int(time.time() * 1000)


def _ensure_binance_rest_allowed(product_type: ProductTypeLiteral) -> None:
    """Short-circuit Binance REST requests while an active 429/418/budget cooldown is in effect."""
    ban_until = _binance_ban_until_ms.get(product_type, 0)
    if ban_until <= 0:
        return
    now_ms = int(time.time() * 1000)
    if now_ms < ban_until:
        remaining = round(max(1.0, (ban_until - now_ms) / 1000.0), 1)
        raise BinanceRestRateLimitError(
            f"Binance {product_type} REST cooldown active (retry after {remaining}s)",
            retry_after_sec=remaining,
            code=-1003,
            status_code=418,
        )
    _binance_ban_until_ms.pop(product_type, None)


async def _pace_binance_rest_if_heavy(product_type: ProductTypeLiteral) -> None:
    """Gently pace concurrent requests when 1m weight exceeds 70% of Binance budget."""
    entry = _binance_used_weight_1m.get(product_type)
    if not entry:
        return
    used_weight, recorded_at_ms = entry
    now_ms = int(time.time() * 1000)
    if (now_ms - recorded_at_ms > 60_000) or (int(now_ms // 60_000) != int(recorded_at_ms // 60_000)):
        _binance_used_weight_1m.pop(product_type, None)
        return
    limit = _BINANCE_WEIGHT_LIMIT_1M.get(product_type, 2400)
    if used_weight >= int(limit * 0.70):
        await asyncio.sleep(0.35)


class BinanceRestRateLimitError(RuntimeError):
    """Raised when Binance REST API returns HTTP 429, HTTP 418, or JSON error code -1003."""

    def __init__(
        self,
        message: str,
        retry_after_sec: float | None = None,
        code: int = -1003,
        status_code: int = 429,
    ) -> None:
        super().__init__(message)
        self.retry_after_sec = retry_after_sec
        self.code = code
        self.status_code = status_code


def _check_binance_rest_response(
    resp: httpx.Response,
    product_type: ProductTypeLiteral | None = None,
) -> None:
    """Validate Binance REST response, extract rate-limit headers/codes, and trip cooldown."""
    raw_status = getattr(resp, "status_code", None)
    status_code = raw_status if isinstance(raw_status, int) and not isinstance(raw_status, bool) else 200
    now_ms = int(time.time() * 1000)
    if status_code in (429, 418):
        retry_after_header = resp.headers.get("Retry-After")
        retry_after = 5.0
        if retry_after_header:
            try:
                retry_after = max(1.0, float(retry_after_header))
            except ValueError:
                retry_after = 5.0
        try:
            err_body = resp.json()
            code = int(err_body.get("code", -1003)) if isinstance(err_body, dict) else -1003
            msg = str(err_body.get("msg", resp.text)) if isinstance(err_body, dict) else resp.text
        except Exception:
            code = -1003
            msg = resp.text
        m = _BANNED_UNTIL_RE.search(msg)
        ban_until_ms = now_ms + int(retry_after * 1000)
        if m:
            try:
                parsed_until = int(m.group(1))
                if parsed_until > now_ms:
                    ban_until_ms = max(ban_until_ms, parsed_until)
                    retry_after = max(retry_after, round((ban_until_ms - now_ms) / 1000.0, 1))
            except ValueError:
                pass
        if product_type is not None:
            _binance_ban_until_ms[product_type] = max(
                _binance_ban_until_ms.get(product_type, 0),
                ban_until_ms,
            )
        raise BinanceRestRateLimitError(
            f"Binance REST rate limit exceeded ({status_code}): {msg} (retry after {retry_after}s)",
            retry_after_sec=retry_after,
            code=code,
            status_code=status_code,
        )
    if status_code >= 400:
        try:
            err_body = resp.json()
            if isinstance(err_body, dict) and err_body.get("code") == -1003:
                if product_type is not None:
                    _binance_ban_until_ms[product_type] = max(
                        _binance_ban_until_ms.get(product_type, 0),
                        now_ms + 5_000,
                    )
                raise BinanceRestRateLimitError(
                    f"Binance REST rate limit error -1003: {err_body.get('msg')}",
                    retry_after_sec=5.0,
                    code=-1003,
                    status_code=status_code,
                )
        except BinanceRestRateLimitError:
            raise
        except Exception:
            pass
    resp.raise_for_status()
    if product_type is not None:
        headers = getattr(resp, "headers", None)
        if headers is not None and hasattr(headers, "get"):
            raw_weight = headers.get("X-MBX-USED-WEIGHT-1M") or headers.get("x-mbx-used-weight-1m") or headers.get("X-MBX-USED-WEIGHT")
            if isinstance(raw_weight, (int, float, str)):
                try:
                    used_weight = int(str(raw_weight).strip())
                except ValueError:
                    used_weight = 0
                if used_weight > 0:
                    _binance_used_weight_1m[product_type] = (used_weight, now_ms)
                    limit = _BINANCE_WEIGHT_LIMIT_1M.get(product_type, 2400)
                    # Proactively pause before crossing 90% of Binance 1m weight budget so IP never hits 429/418
                    if used_weight >= int(limit * 0.90):
                        pause_sec = max(5.0, min(15.0, 60.0 - (time.time() % 60.0) + 1.0))
                        _binance_ban_until_ms[product_type] = max(
                            _binance_ban_until_ms.get(product_type, 0),
                            now_ms + int(pause_sec * 1000),
                        )
                        log_event(
                            "binance_proactive_weight_pause",
                            f"Proactively pausing {product_type} Binance REST for {pause_sec:.1f}s (X-MBX-USED-WEIGHT-1M={used_weight}/{limit})",
                            level=30,
                        )

BINANCE_TIMEFRAME_MAP: dict[str, str] = {
    "1s": "1s",
    "1m": "1m",
    "3m": "3m",
    "5m": "5m",
    "15m": "15m",
    "30m": "30m",
    "1h": "1h",
    "2h": "2h",
    "4h": "4h",
    "6h": "6h",
    "8h": "8h",
    "12h": "12h",
    "1D": "1d",
    "1d": "1d",
    "3d": "3d",
    "1W": "1w",
    "1w": "1w",
    "1M": "1M",
    "1mo": "1M",
}

BINANCE_CAPABILITY_MATRIX: dict[str, TimeframeCapability] = {
    # Native Binance
    "1s": TimeframeCapability("1s", True, "1s", "1s", 1),
    "1m": TimeframeCapability("1m", True, "1m", "1m", 1),
    "3m": TimeframeCapability("3m", True, "3m", "3m", 1),
    "5m": TimeframeCapability("5m", True, "5m", "5m", 1),
    "10m": TimeframeCapability("10m", False, "5m", "5m", 2),
    "15m": TimeframeCapability("15m", True, "15m", "15m", 1),
    "30m": TimeframeCapability("30m", True, "30m", "30m", 1),
    "1h": TimeframeCapability("1h", True, "1h", "1h", 1),
    "2h": TimeframeCapability("2h", True, "2h", "2h", 1),
    "3h": TimeframeCapability("3h", False, "1h", "1h", 3),
    "4h": TimeframeCapability("4h", True, "4h", "4h", 1),
    "6h": TimeframeCapability("6h", True, "6h", "6h", 1),
    "8h": TimeframeCapability("8h", True, "8h", "8h", 1),
    "12h": TimeframeCapability("12h", True, "12h", "12h", 1),
    "1D": TimeframeCapability("1D", True, "1d", "1D", 1),
    "1d": TimeframeCapability("1d", True, "1d", "1D", 1),
    "3d": TimeframeCapability("3d", True, "3d", "3d", 1),
    "1W": TimeframeCapability("1W", True, "1w", "1W", 1),
    "1w": TimeframeCapability("1w", True, "1w", "1W", 1),
    "1M": TimeframeCapability("1M", True, "1M", "1M", 1),
}


def resolve_binance_capability(timeframe: str) -> TimeframeCapability:
    """Resolve whether a timeframe is native to Binance REST API or aggregated from lower intervals."""
    if timeframe in BINANCE_CAPABILITY_MATRIX:
        return BINANCE_CAPABILITY_MATRIX[timeframe]

    count, unit = parse_timeframe(timeframe)
    if unit == "m":
        if count % 15 == 0:
            return TimeframeCapability(timeframe, False, "15m", "15m", count // 15)
        if count % 5 == 0:
            return TimeframeCapability(timeframe, False, "5m", "5m", count // 5)
        return TimeframeCapability(timeframe, False, "1m", "1m", count)
    if unit == "h":
        if count % 4 == 0:
            return TimeframeCapability(timeframe, False, "4h", "4h", count // 4)
        if count % 2 == 0:
            return TimeframeCapability(timeframe, False, "2h", "2h", count // 2)
        return TimeframeCapability(timeframe, False, "1h", "1h", count)
    if unit == "D":
        return TimeframeCapability(timeframe, False, "1d", "1D", count)
    if unit == "W":
        return TimeframeCapability(timeframe, False, "1w", "1W", count)
    if unit == "M":
        return TimeframeCapability(timeframe, False, "1M", "1M", count)
    return TimeframeCapability(timeframe, False, "1m", "1m", 1)


def _extract_side_tuples(raw_side: Any) -> list[tuple[float, float]]:
    """Convert raw Binance `[[price, qty], ...]` list to list of `(float(price), float(qty))` tuples."""
    results: list[tuple[float, float]] = []
    if not isinstance(raw_side, list):
        return results
    for item in raw_side:
        if isinstance(item, (list, tuple)) and len(item) >= 2:
            try:
                p = float(item[0])
                q = float(item[1])
                if math.isfinite(p) and p > 0 and math.isfinite(q) and q >= 0:
                    results.append((p, q))
            except (ValueError, TypeError):
                continue
    return results


async def fetch_binance_orderbook_snapshot(
    *,
    symbol: str,
    product_type: ProductTypeLiteral = "SPOT",
    requested_depth: int = 1000,
    client: httpx.AsyncClient | None = None,
) -> dict[str, Any]:
    """Fetch official Binance Level-2 Order Book Snapshot (up to 1000 levels per side)."""
    clean_sym = symbol.strip().upper()
    if ":" in clean_sym:
        clean_sym = clean_sym.split(":")[-1]
    is_futures = product_type == "FUTURES"

    raw_sym = resolve_binance_raw_symbol(clean_sym, product_type)

    # Allowed Binance limits: 5, 10, 20, 50, 100, 500, 1000 (Spot allows 5000 too)
    limit = 1000 if requested_depth > 500 else (500 if requested_depth > 100 else (100 if requested_depth > 50 else 50))

    if is_futures:
        url = f"{BINANCE_FUTURES_REST_BASE}/fapi/v1/depth"
    else:
        url = f"{BINANCE_SPOT_REST_BASE}/api/v3/depth"

    _ensure_binance_rest_allowed(product_type)
    await _pace_binance_rest_if_heavy(product_type)
    params = {"symbol": raw_sym, "limit": limit}
    http, owns_client = acquire_http_client(client, timeout_sec=DEFAULT_HTTP_TIMEOUT)
    try:
        resp = await http.get(url, params=params)
        _check_binance_rest_response(resp, product_type)
        data = resp.json()
        if not isinstance(data, dict):
            raise ValueError(f"Binance orderbook REST response was not a dict: {type(data)}")

        last_update_id = int(data.get("lastUpdateId", 0))
        # Binance futures depth also returns 'T' (transaction time) or 'E'
        ts = int(data.get("T") or data.get("E") or (time.time() * 1000))

        bids = _extract_side_tuples(data.get("bids"))
        asks = _extract_side_tuples(data.get("asks"))

        return {
            "vs": last_update_id,
            "ts": ts,
            "bids": bids,
            "asks": asks,
            "sourceUrl": f"{url}?symbol={raw_sym}&limit={limit}",
        }
    except Exception as exc:
        log_event(
            "binance_orderbook_fetch_error",
            f"Failed to fetch Binance orderbook snapshot for {clean_sym} ({product_type}): {exc}",
            level=30,
        )
        raise
    finally:
        if owns_client:
            await http.aclose()


async def fetch_binance_klines(
    *,
    symbol: str,
    timeframe: str,
    product_type: ProductTypeLiteral = "SPOT",
    limit: int = 1000,
    start_time_ms: int | None = None,
    end_time_ms: int | None = None,
    client: httpx.AsyncClient | None = None,
) -> list[dict[str, Any]]:
    """Fetch historical Candlesticks (Klines) from Binance Spot or USD-M Futures."""
    clean_sym = symbol.strip().upper()
    if ":" in clean_sym:
        clean_sym = clean_sym.split(":")[-1]
    is_futures = product_type == "FUTURES"
    raw_sym = resolve_binance_raw_symbol(clean_sym, product_type)
    composite_id = f"BINANCE:{'FUTURES' if is_futures else 'SPOT'}:{clean_sym}"
    now_iso = datetime.now(timezone.utc).isoformat()
    capped_limit = min(max(1, limit), 1000)

    cap = resolve_binance_capability(timeframe)
    if not cap.is_native:
        source_limit = min(1000, max(capped_limit * cap.expected_source_bars, 200))
        source_bars = await fetch_binance_klines(
            symbol=clean_sym,
            timeframe=cap.source_timeframe,
            product_type=product_type,
            limit=source_limit,
            start_time_ms=start_time_ms,
            end_time_ms=end_time_ms,
            client=client,
        )
        if not source_bars:
            return []
        inputs = [
            CandleInput(
                symbol=composite_id,
                timeframe=cap.source_timeframe,
                open_time_ms=int(b["open_time_ms"]),
                open=float(b["open"]),
                high=float(b["high"]),
                low=float(b["low"]),
                close=float(b["close"]),
                volume=float(b["volume"]),
                is_complete=True,
                source=b.get("source", "BINANCE_REST"),
            )
            for b in source_bars
        ]
        agg_inputs, _ = aggregate_candles(
            inputs,
            cap.source_timeframe,
            timeframe,
            source_label=f"BINANCE_{'FUTURES' if is_futures else 'SPOT'}_AGGREGATED",
        )
        return [
            {
                "symbol": composite_id,
                "timeframe": timeframe,
                "open_time_ms": ci.open_time_ms,
                "open": ci.open,
                "high": ci.high,
                "low": ci.low,
                "close": ci.close,
                "volume": ci.volume,
                "is_complete": ci.is_complete,
                "source": ci.source,
                "ingested_at": now_iso,
            }
            for ci in agg_inputs
        ]

    interval = BINANCE_TIMEFRAME_MAP.get(timeframe, "1m")

    if is_futures:
        url = f"{BINANCE_FUTURES_REST_BASE}/fapi/v1/klines"
    else:
        url = f"{BINANCE_SPOT_REST_BASE}/api/v3/klines"

    params: dict[str, Any] = {
        "symbol": raw_sym,
        "interval": interval,
        "limit": capped_limit,
    }
    if start_time_ms is not None and start_time_ms > 0:
        params["startTime"] = start_time_ms
    if end_time_ms is not None and end_time_ms > 0:
        params["endTime"] = end_time_ms

    _ensure_binance_rest_allowed(product_type)
    await _pace_binance_rest_if_heavy(product_type)
    http, owns_client = acquire_http_client(client, timeout_sec=DEFAULT_HTTP_TIMEOUT)
    try:
        resp = await http.get(url, params=params)
        _check_binance_rest_response(resp, product_type)
        raw_list = resp.json()
        if not isinstance(raw_list, list):
            return []

        candles: list[dict[str, Any]] = []
        now_iso = datetime.now(timezone.utc).isoformat()
        composite_id = f"BINANCE:{'FUTURES' if is_futures else 'SPOT'}:{clean_sym}"

        for bar in raw_list:
            if not isinstance(bar, (list, tuple)) or len(bar) < 6:
                continue
            try:
                open_time_ms = int(bar[0])
                open_p = float(bar[1])
                high_p = float(bar[2])
                low_p = float(bar[3])
                close_p = float(bar[4])
                volume = float(bar[5])

                if not (open_p > 0 and high_p >= low_p and low_p > 0 and close_p > 0):
                    continue

                candles.append({
                    "symbol": composite_id,
                    "timeframe": timeframe,
                    "open_time_ms": open_time_ms,
                    "open": open_p,
                    "high": high_p,
                    "low": low_p,
                    "close": close_p,
                    "volume": volume,
                    "is_complete": True,
                    "source": f"BINANCE_{'FUTURES' if is_futures else 'SPOT'}_REST",
                    "ingested_at": now_iso,
                })
            except (ValueError, TypeError):
                continue

        candles.sort(key=lambda c: int(c["open_time_ms"]))
        return candles
    except Exception as exc:
        log_event(
            "binance_klines_fetch_error",
            f"Failed to fetch Binance klines for {clean_sym} ({product_type}, {timeframe}): {exc}",
            level=30,
        )
        raise
    finally:
        if owns_client:
            await http.aclose()


async def fetch_binance_klines_range(
    *,
    symbol: str,
    timeframe: str = "1m",
    product_type: ProductTypeLiteral = "SPOT",
    start_time_ms: int,
    end_time_ms: int,
    max_bars: int = 35_000,
    max_concurrency: int = 2,
    client: httpx.AsyncClient | None = None,
) -> list[dict[str, Any]]:
    """Fetch a bounded historical range of Candlesticks (klines) from Binance in chunked windows.

    Binance REST returns at most 1,000 candles per query. For larger spans (e.g. 15-20 days of 1m
    data = 21,600 to 28,800 bars), queries are sharded into concurrent ~1,000-minute windows.
    """
    clean_sym = symbol.strip().upper()
    if ":" in clean_sym:
        clean_sym = clean_sym.split(":")[-1]
    is_futures = product_type == "FUTURES"
    raw_sym = resolve_binance_raw_symbol(clean_sym, product_type)

    tf_duration_ms = {
        "1s": 1_000,
        "1m": 60_000,
        "3m": 180_000,
        "5m": 300_000,
        "15m": 900_000,
        "30m": 1_800_000,
        "1h": 3_600_000,
        "2h": 7_200_000,
        "4h": 14_400_000,
        "6h": 21_600_000,
        "8h": 28_800_000,
        "12h": 43_200_000,
        "1d": 86_400_000,
        "1D": 86_400_000,
        "3d": 259_200_000,
        "1w": 604_800_000,
        "1W": 604_800_000,
    }.get(timeframe, 60_000)
    step_ms = 1000 * tf_duration_ms
    chunk_windows: list[tuple[int, int]] = []
    cur_t = start_time_ms
    while cur_t <= end_time_ms and len(chunk_windows) * 1000 < max_bars:
        c_end = min(end_time_ms, cur_t + step_ms - 1)
        chunk_windows.append((cur_t, c_end))
        cur_t = c_end + 1

    if not chunk_windows:
        return []

    http, owns_client = acquire_http_client(client, timeout_sec=DEFAULT_HTTP_TIMEOUT)
    sem = asyncio.Semaphore(max(1, min(3, max_concurrency)))
    multi_chunk = len(chunk_windows) > 3

    async def _fetch_chunk(w_start: int, w_end: int) -> list[dict[str, Any]]:
        async with sem:
            _ensure_binance_rest_allowed(product_type)
            await _pace_binance_rest_if_heavy(product_type)
            try:
                bars = await fetch_binance_klines(
                    symbol=clean_sym,
                    timeframe=timeframe,
                    product_type=product_type,
                    limit=1000,
                    start_time_ms=w_start,
                    end_time_ms=w_end,
                    client=http,
                )
                if multi_chunk:
                    await asyncio.sleep(0.08)
                return bars
            except BinanceRestRateLimitError:
                raise
            except Exception as exc:
                log_event(
                    "binance_chunk_fetch_warning",
                    f"Binance 1m chunk fetch failed for {clean_sym} [{w_start}, {w_end}]: {exc}",
                    level=20,
                )
                return []

    try:
        results = await asyncio.gather(*[_fetch_chunk(ws, we) for ws, we in chunk_windows])
        all_bars: list[dict[str, Any]] = []
        for batch in results:
            all_bars.extend(batch)
        all_bars.sort(key=lambda c: int(c["open_time_ms"]))
        return all_bars
    finally:
        if owns_client:
            await http.aclose()


async def fetch_binance_recent_trades(
    *,
    symbol: str,
    product_type: ProductTypeLiteral = "SPOT",
    limit: int = 100,
    client: httpx.AsyncClient | None = None,
) -> list[NormalizedTradeEvent]:
    """Fetch recent executed trades from Binance Spot or USD-M Futures REST API."""
    clean_sym = symbol.strip().upper()
    if ":" in clean_sym:
        clean_sym = clean_sym.split(":")[-1]
    is_futures = product_type == "FUTURES"
    raw_sym = resolve_binance_raw_symbol(clean_sym, product_type)
    base_url = BINANCE_FUTURES_REST_BASE if is_futures else BINANCE_SPOT_REST_BASE
    endpoint = f"{base_url}/fapi/v1/trades" if is_futures else f"{base_url}/api/v3/trades"

    _ensure_binance_rest_allowed(product_type)
    capped_limit = max(1, min(500, int(limit)))
    http, owns_client = acquire_http_client(client, timeout_sec=DEFAULT_HTTP_TIMEOUT)
    try:
        resp = await http.get(endpoint, params={"symbol": raw_sym, "limit": capped_limit})
        _check_binance_rest_response(resp, product_type)
        raw_rows = resp.json()
        if not isinstance(raw_rows, list):
            return []

        now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
        inst_id = f"BINANCE:{product_type}:{clean_sym}"
        trades: list[NormalizedTradeEvent] = []

        for row in raw_rows:
            if not isinstance(row, dict):
                continue
            try:
                trade_id = str(row.get("id", ""))
                price = float(row.get("price", 0.0))
                qty = float(row.get("qty", 0.0))
                ts_ms = int(row.get("time", now_ms))
                is_buyer_maker = bool(row.get("isBuyerMaker", False))
                if price <= 0 or qty <= 0:
                    continue
                trades.append(
                    NormalizedTradeEvent(
                        instrument_id=inst_id,
                        symbol=clean_sym,
                        provider="BINANCE",
                        product_type=product_type,
                        provider_pair=raw_sym,
                        trade_id=trade_id or f"binance-{ts_ms}-{price}-{qty}",
                        has_explicit_trade_id=bool(trade_id),
                        price=price,
                        quantity=qty,
                        timestamp_ms=ts_ms,
                        receive_timestamp_ms=now_ms,
                        is_buyer_maker=is_buyer_maker,
                    )
                )
            except (ValueError, TypeError):
                continue

        trades.sort(key=lambda t: t.timestamp_ms)
        return trades
    finally:
        if owns_client:
            await http.aclose()


@dataclass(frozen=True)
class BinanceDataWitnessResult:
    """Witness result verifying exchange progression against client-observed states."""

    symbol: str
    product_type: ProductTypeLiteral
    trades_progressed: bool
    depth_progressed: bool
    latest_trade_id: int | str | None = None
    latest_depth_update_id: int | None = None
    has_data_gap: bool = False
    gap_type: Literal["NONE", "TRADE_GAP", "DEPTH_GAP", "BOTH"] = "NONE"
    witness_timestamp_ms: int = 0
    notes: str = ""


async def fetch_binance_agg_trades(
    *,
    symbol: str,
    product_type: ProductTypeLiteral = "SPOT",
    from_id: int | None = None,
    start_time_ms: int | None = None,
    end_time_ms: int | None = None,
    limit: int = 1000,
    client: httpx.AsyncClient | None = None,
) -> list[NormalizedTradeEvent]:
    """Fetch executed aggregate trades from Binance Spot or USD-M Futures REST API.

    Adheres strictly to Binance REST protocols:
    1. Bounded Limit: limit is clamped to [1, 1000].
    2. Futures 48h Historical Lookback: USD-M Futures /fapi/v1/aggTrades endpoint only serves
       the most recent 48 hours of aggregate trade data. Queries older than 48 hours are clamped or rejected.
    3. 1-Hour Window Limit: Without fromId, if both startTime and endTime are sent, the duration
       between startTime and endTime must not exceed 1 hour (3600_000 ms).
    4. Orthogonal Pagination: When fromId is supplied, startTime and endTime are omitted from query params.
    5. Excluded Off-Book Trades: Public aggTrades endpoint excludes insurance fund liquidations and
       Auto-Deleveraging (ADL) executions that occur outside the public orderbook.
    6. Exact Quantity Preservation: Exact quantity `q` is preserved directly without multiplying by
       collapsed trade count (l - f + 1). Retail Price Improvement quantity `nq` is captured when present.
    7. High-Fidelity Representation: Aggregate records are never unpacked or fabricated into artificial
       individual trade events.
    """
    clean_sym = symbol.strip().upper()
    if ":" in clean_sym:
        clean_sym = clean_sym.split(":")[-1]
    is_futures = product_type == "FUTURES"
    raw_sym = resolve_binance_raw_symbol(clean_sym, product_type)
    base_url = BINANCE_FUTURES_REST_BASE if is_futures else BINANCE_SPOT_REST_BASE
    endpoint = f"{base_url}/fapi/v1/aggTrades" if is_futures else f"{base_url}/api/v3/aggTrades"

    now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)

    # 1. 48-Hour lookback limit for USD-M Futures
    if is_futures:
        max_lookback_ms = 48 * 3600 * 1000
        earliest_allowed_ms = now_ms - max_lookback_ms
        if end_time_ms is not None and end_time_ms < earliest_allowed_ms:
            log_event(
                "binance_futures_agg_lookback_exceeded",
                f"Requested end_time {end_time_ms} is older than 48h lookback limit ({earliest_allowed_ms}) for {clean_sym}",
                level=20,
            )
            return []
        if start_time_ms is not None and start_time_ms < earliest_allowed_ms:
            start_time_ms = earliest_allowed_ms

    # 2. 1-Hour max window limit when querying with time range without fromId
    if from_id is None:
        if start_time_ms is not None and end_time_ms is not None:
            one_hour_ms = 3600 * 1000
            if (end_time_ms - start_time_ms) > one_hour_ms:
                end_time_ms = start_time_ms + one_hour_ms

    capped_limit = max(1, min(1000, int(limit)))
    params: dict[str, Any] = {"symbol": raw_sym, "limit": capped_limit}

    # 3. Orthogonal pagination without mixing fromId and time windows
    if from_id is not None and from_id > 0:
        params["fromId"] = int(from_id)
    else:
        if start_time_ms is not None and start_time_ms > 0:
            params["startTime"] = int(start_time_ms)
        if end_time_ms is not None and end_time_ms > 0:
            params["endTime"] = int(end_time_ms)

    _ensure_binance_rest_allowed(product_type)
    await _pace_binance_rest_if_heavy(product_type)
    http, owns_client = acquire_http_client(client, timeout_sec=DEFAULT_HTTP_TIMEOUT)
    try:
        resp = await http.get(endpoint, params=params)
        _check_binance_rest_response(resp, product_type)
        raw_rows = resp.json()
        if not isinstance(raw_rows, list):
            return []

        inst_id = f"BINANCE:{product_type}:{clean_sym}"
        trades: list[NormalizedTradeEvent] = []

        for row in raw_rows:
            if not isinstance(row, dict):
                continue
            try:
                raw_a = row.get("a")
                if raw_a is None:
                    continue
                agg_id_num = int(raw_a)
                if agg_id_num <= 0:
                    continue
                agg_id = str(agg_id_num)

                raw_f = row.get("f")
                raw_l = row.get("l")
                if raw_f is None or raw_l is None:
                    log_event("binance_agg_trade_metadata_corrupted", f"Missing f or l in aggTrade {agg_id}", level=20)
                    continue
                f_id = int(raw_f)
                l_id = int(raw_l)
                if f_id <= 0 or l_id <= 0:
                    log_event("binance_agg_trade_metadata_corrupted", f"Non-positive f={f_id} or l={l_id} in aggTrade {agg_id}", level=20)
                    continue
                if l_id < f_id:
                    log_event("binance_agg_trade_metadata_corrupted", f"Invalid trade range: l ({l_id}) < f ({f_id}) in aggTrade {agg_id}", level=20)
                    continue

                price = float(row.get("p", 0.0))
                qty = float(row.get("q", 0.0))
                if not math.isfinite(price) or price <= 0 or not math.isfinite(qty) or qty <= 0:
                    continue

                nq_val: float | None = None
                if "nq" in row and row["nq"] is not None:
                    raw_nq = float(row["nq"])
                    if not math.isfinite(raw_nq) or raw_nq < 0 or raw_nq > qty:
                        log_event("binance_agg_trade_rpi_contradiction", f"Contradictory RPI nq ({raw_nq}) > q ({qty}) in aggTrade {agg_id}", level=20)
                        continue
                    nq_val = raw_nq

                ts_ms = int(row.get("T", now_ms))
                is_buyer_maker = bool(row.get("m", False))
                underlying_count = l_id - f_id + 1

                raw_meta: dict[str, Any] = {
                    "e": "aggTrade",
                    "a": agg_id,
                    "f": f_id,
                    "l": l_id,
                    "underlying_trade_count": underlying_count,
                    "T": ts_ms,
                    "q": qty,
                }
                if nq_val is not None:
                    raw_meta["nq"] = nq_val

                trades.append(
                    NormalizedTradeEvent(
                        instrument_id=inst_id,
                        symbol=clean_sym,
                        provider="BINANCE",
                        product_type=product_type,
                        provider_pair=raw_sym,
                        trade_id=agg_id,
                        has_explicit_trade_id=True,
                        price=price,
                        quantity=qty,
                        timestamp_ms=ts_ms,
                        receive_timestamp_ms=now_ms,
                        is_buyer_maker=is_buyer_maker,
                        is_aggregated=True,
                        first_trade_id=f_id,
                        last_trade_id=l_id,
                        underlying_trade_count=underlying_count,
                        raw_metadata=raw_meta,
                    )
                )
            except (ValueError, TypeError):
                continue

        trades.sort(key=lambda t: t.timestamp_ms)
        return trades
    finally:
        if owns_client:
            await http.aclose()


async def verify_binance_data_witness(
    *,
    symbol: str,
    product_type: ProductTypeLiteral = "SPOT",
    last_known_trade_id: int | str | None = None,
    last_known_depth_update_id: int | None = None,
    client: httpx.AsyncClient | None = None,
) -> BinanceDataWitnessResult:
    """Verify independent REST exchange activity to distinguish quiet markets from feed interruptions."""
    clean_sym = symbol.strip().upper()
    if ":" in clean_sym:
        clean_sym = clean_sym.split(":")[-1]

    now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
    http, owns_client = acquire_http_client(client, timeout_sec=DEFAULT_HTTP_TIMEOUT)

    trades_progressed = False
    depth_progressed = False
    latest_trade_id: int | str | None = None
    latest_depth_update_id: int | None = None
    notes_list: list[str] = []

    try:
        # 1. Query latest trades via REST aggTrades
        recent_agg = await fetch_binance_agg_trades(
            symbol=clean_sym,
            product_type=product_type,
            limit=5,
            client=http,
        )
        if recent_agg:
            latest_agg = recent_agg[-1]
            latest_trade_id = latest_agg.trade_id
            if last_known_trade_id is not None:
                try:
                    curr_num = int(str(latest_trade_id))
                    last_num = int(str(last_known_trade_id))
                    if curr_num > last_num:
                        trades_progressed = True
                        notes_list.append(
                            f"REST witness trades progressed from {last_known_trade_id} to {latest_trade_id}"
                        )
                except ValueError:
                    if str(latest_trade_id) != str(last_known_trade_id):
                        trades_progressed = True
                        notes_list.append(
                            f"REST witness trade_id mismatch: {last_known_trade_id} vs {latest_trade_id}"
                        )

        # 2. Query depth snapshot if depth continuity is checked
        if last_known_depth_update_id is not None:
            try:
                snap = await fetch_binance_orderbook_snapshot(
                    symbol=clean_sym,
                    product_type=product_type,
                    requested_depth=50,
                    client=http,
                )
                latest_depth_update_id = int(snap.get("vs", 0))
                if latest_depth_update_id > last_known_depth_update_id:
                    depth_progressed = True
                    notes_list.append(
                        f"REST witness depth snapshot progressed from {last_known_depth_update_id} to {latest_depth_update_id}"
                    )
            except Exception as depth_err:
                notes_list.append(f"Depth witness snapshot query failed: {depth_err}")

        has_gap = trades_progressed or depth_progressed
        if trades_progressed and depth_progressed:
            gap_type: Literal["NONE", "TRADE_GAP", "DEPTH_GAP", "BOTH"] = "BOTH"
        elif trades_progressed:
            gap_type = "TRADE_GAP"
        elif depth_progressed:
            gap_type = "DEPTH_GAP"
        else:
            gap_type = "NONE"

        return BinanceDataWitnessResult(
            symbol=clean_sym,
            product_type=product_type,
            trades_progressed=trades_progressed,
            depth_progressed=depth_progressed,
            latest_trade_id=latest_trade_id,
            latest_depth_update_id=latest_depth_update_id,
            has_data_gap=has_gap,
            gap_type=gap_type,
            witness_timestamp_ms=now_ms,
            notes="; ".join(notes_list) if notes_list else "No exchange activity detected beyond last known state.",
        )
    finally:
        if owns_client:
            await http.aclose()



