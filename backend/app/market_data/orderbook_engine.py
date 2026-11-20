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
import json
import math
import time
from typing import Any, Literal

import httpx

from app.market_data.coindcx_candles import normalize_timestamp_ms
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
DEFAULT_ORDERBOOK_STALE_TIMEOUT_MS = 15_000
MAX_RAW_BOOK_LEVELS_PER_SIDE = 1000

COINDCX_V3_ORDERBOOK_BASE_URL = "https://public.coindcx.com/market_data/v3/orderbook"


def _parse_positive_float(val: Any) -> float | None:
    try:
        num = float(val)
        return num if math.isfinite(num) and num > 0 else None
    except (TypeError, ValueError):
        return None


def _parse_non_negative_float(val: Any) -> float | None:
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

    owns_client = client is None
    http = client or httpx.AsyncClient(timeout=10.0)
    try:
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
    finally:
        if owns_client:
            await http.aclose()


@dataclass
class OrderBookUpdateOutcome:
    """Result of applying a REST/WS snapshot or delta update to an instrument book."""

    instrument_id: str
    updated: bool = False
    needs_resync: bool = False
    sync_status: OrderBookSyncStatus = "UNINITIALIZED"
    reason: str | None = None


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

    @property
    def supported_max_depth(self) -> int:
        if self.provider == "BINANCE":
            return 1000
        return (
            SPOT_SUPPORTED_MAX_DEPTH
            if self.product_type == "SPOT"
            else FUTURES_SUPPORTED_MAX_DEPTH
        )

    def _trim_tail_levels(self) -> None:
        if len(self.bids) > MAX_RAW_BOOK_LEVELS_PER_SIDE:
            top_prices = sorted(self.bids.keys(), reverse=True)[:MAX_RAW_BOOK_LEVELS_PER_SIDE]
            keep = set(top_prices)
            self.bids = {p: self.bids[p] for p in keep}
        if len(self.asks) > MAX_RAW_BOOK_LEVELS_PER_SIDE:
            top_prices = sorted(self.asks.keys())[:MAX_RAW_BOOK_LEVELS_PER_SIDE]
            keep = set(top_prices)
            self.asks = {p: self.asks[p] for p in keep}

    def _is_crossed(self) -> bool:
        if not self.bids or not self.asks:
            return False
        return max(self.bids.keys()) >= min(self.asks.keys())

    def mark_stale(self, reason: str, *, status: OrderBookSyncStatus = "STALE") -> None:
        self.sync_status = status
        self.sync_reason = reason
        if status == "STALE":
            self.stale_events_count += 1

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
        self.exchange_ts_ms = ts_ms
        self.last_updated_ms = recv
        self.snapshot_count += 1
        self.sync_status = "SYNCHRONIZED"
        self.sync_reason = None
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
    ) -> OrderBookUpdateOutcome:
        now_ms = recv_ms if recv_ms is not None else int(time.time() * 1000)
        inner = _unwrap_coindcx_depth_payload(payload)
        if inner is None:
            return OrderBookUpdateOutcome(
                instrument_id=self.instrument_id,
                sync_status=self.sync_status,
            )
        if not _check_product_flag_match(self.product_type, inner):
            return OrderBookUpdateOutcome(
                instrument_id=self.instrument_id,
                sync_status=self.sync_status,
                reason="Rejected cross-product depth frame",
            )

        raw_vs = inner.get("vs")
        try:
            incoming_vs = int(raw_vs) if raw_vs is not None else None
        except (TypeError, ValueError):
            incoming_vs = None

        raw_ts = inner.get("ts") or inner.get("timestamp")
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
                return OrderBookUpdateOutcome(
                    instrument_id=self.instrument_id,
                    sync_status=self.sync_status,
                )
            next_bids = {p: q for p, q in bids_entries if q > 0}
            next_asks = {p: q for p, q in asks_entries if q > 0}
            if next_bids and next_asks and max(next_bids.keys()) >= min(next_asks.keys()):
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
            self.exchange_ts_ms = ts_ms
            self.last_updated_ms = now_ms
            self.snapshot_count += 1
            self.sync_status = "SYNCHRONIZED"
            self.sync_reason = None
            return OrderBookUpdateOutcome(
                instrument_id=self.instrument_id,
                updated=True,
                needs_resync=False,
                sync_status=self.sync_status,
            )

        if event_name != "depth-update":
            return OrderBookUpdateOutcome(
                instrument_id=self.instrument_id,
                sync_status=self.sync_status,
            )

        # Incremental delta requires a valid baseline snapshot (`last_vs`)
        if self.last_vs is None or self.sync_status == "UNINITIALIZED":
            return OrderBookUpdateOutcome(
                instrument_id=self.instrument_id,
                updated=False,
                needs_resync=True,
                sync_status=self.sync_status,
                reason="Incremental update arrived before initial snapshot",
            )

        if incoming_vs is not None:
            if incoming_vs <= self.last_vs:
                return OrderBookUpdateOutcome(
                    instrument_id=self.instrument_id,
                    updated=False,
                    needs_resync=False,
                    sync_status=self.sync_status,
                )

            first_u = inner.get("first_u") if inner.get("first_u") is not None else inner.get("U")
            pu = inner.get("pu")
            if self.provider == "BINANCE":
                if pu is not None:
                    # Futures diff depth stream: first event spans snapshot (first_u <= last_vs <= incoming_vs);
                    # subsequent events require pu == last_vs.
                    is_first_overlap = first_u is not None and int(first_u) <= self.last_vs <= incoming_vs
                    has_gap = not is_first_overlap and int(pu) != self.last_vs
                elif first_u is not None:
                    # Spot diff depth stream: U <= last_vs + 1
                    has_gap = int(first_u) > self.last_vs + 1
                else:
                    has_gap = False
            else:
                has_gap = incoming_vs > self.last_vs + 1

            if has_gap:
                self.gap_resync_count += 1
                expected_str = f"pu={self.last_vs}" if pu is not None else f"<= {self.last_vs + 1}"
                got_str = f"pu={pu}" if pu is not None else f"{first_u or incoming_vs}"
                self.mark_stale(
                    f"Order-book sequence gap detected (expected {expected_str}, got {got_str})"
                )
                return OrderBookUpdateOutcome(
                    instrument_id=self.instrument_id,
                    updated=True,
                    needs_resync=True,
                    sync_status=self.sync_status,
                    reason=self.sync_reason,
                )

        # Apply incremental deltas atomically on a copy before checking crossed book invariants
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
        self.exchange_ts_ms = ts_ms
        self.last_updated_ms = now_ms
        self.update_count += 1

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
            bid_pairs = sorted(self.bids.items(), key=lambda x: x[0], reverse=True)[:eff_depth]
            ask_pairs = sorted(self.asks.items(), key=lambda x: x[0])[:eff_depth]

        bids_out: list[dict[str, float]] = []
        cum_bid = 0.0
        for p, q in bid_pairs:
            cum_bid = round(cum_bid + q, 10)
            bids_out.append({"price": p, "quantity": round(q, 10), "total": cum_bid})

        asks_out: list[dict[str, float]] = []
        cum_ask = 0.0
        for p, q in ask_pairs:
            cum_ask = round(cum_ask + q, 10)
            asks_out.append({"price": p, "quantity": round(q, 10), "total": cum_ask})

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

        return {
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
            "metrics": {
                "snapshotCount": self.snapshot_count,
                "updateCount": self.update_count,
                "gapResyncCount": self.gap_resync_count,
                "staleEventsCount": self.stale_events_count,
            },
        }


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
            self._books.popitem(last=False)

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

    def remove_book(self, instrument_id: str) -> None:
        self._books.pop(instrument_id.strip().upper(), None)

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
    ) -> OrderBookUpdateOutcome:
        book = self.get_book(instrument_id)
        if book is None:
            return OrderBookUpdateOutcome(
                instrument_id=instrument_id,
                sync_status="UNINITIALIZED",
                reason="Book not registered",
            )
        return book.apply_ws_event(event_name=event_name, payload=payload, recv_ms=recv_ms)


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
