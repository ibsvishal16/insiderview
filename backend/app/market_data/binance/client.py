"""Binance Public REST API Client for Level-2 Order Book Snapshots & Klines.

Public Endpoints (Zero authentication or API keys required):
- Spot REST API: `https://api.binance.com`
- USD-M Futures REST API: `https://fapi.binance.com`
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import math
import time
from typing import Any, Literal

import httpx

from app.db import CandleInput, parse_timeframe
from app.diagnostics import log_event
from app.market_data.aggregator import TimeframeCapability, aggregate_candles
from app.market_data.binance.catalog import resolve_binance_raw_symbol
from app.market_data.trade_processor import NormalizedTradeEvent, ProductTypeLiteral

BINANCE_SPOT_REST_BASE = "https://api.binance.com"
BINANCE_FUTURES_REST_BASE = "https://fapi.binance.com"
DEFAULT_HTTP_TIMEOUT = 10.0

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

    params = {"symbol": raw_sym, "limit": limit}
    owns_client = client is None
    http = client or httpx.AsyncClient(timeout=DEFAULT_HTTP_TIMEOUT)
    try:
        resp = await http.get(url, params=params)
        resp.raise_for_status()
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

    owns_client = client is None
    http = client or httpx.AsyncClient(timeout=DEFAULT_HTTP_TIMEOUT)
    try:
        resp = await http.get(url, params=params)
        resp.raise_for_status()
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
    max_concurrency: int = 4,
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

    step_ms = 1000 * 60_000
    chunk_windows: list[tuple[int, int]] = []
    cur_t = start_time_ms
    while cur_t <= end_time_ms and len(chunk_windows) * 1000 < max_bars:
        c_end = min(end_time_ms, cur_t + step_ms - 1)
        chunk_windows.append((cur_t, c_end))
        cur_t = c_end + 1

    if not chunk_windows:
        return []

    owns_client = client is None
    http = client or httpx.AsyncClient(
        timeout=DEFAULT_HTTP_TIMEOUT,
        limits=httpx.Limits(max_keepalive_connections=8, max_connections=12),
    )
    sem = asyncio.Semaphore(max(1, min(6, max_concurrency)))

    async def _fetch_chunk(w_start: int, w_end: int) -> list[dict[str, Any]]:
        async with sem:
            try:
                return await fetch_binance_klines(
                    symbol=clean_sym,
                    timeframe=timeframe,
                    product_type=product_type,
                    limit=1000,
                    start_time_ms=w_start,
                    end_time_ms=w_end,
                    client=http,
                )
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

    capped_limit = max(1, min(500, int(limit)))
    owns_client = client is None
    http = client or httpx.AsyncClient(timeout=DEFAULT_HTTP_TIMEOUT)
    try:
        resp = await http.get(endpoint, params={"symbol": raw_sym, "limit": capped_limit})
        resp.raise_for_status()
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


