"""CoinDCX Live Trade Processing Pipeline (Phase 3.2).

Responsibilities:
- Parse actual CoinDCX Spot (`new-trade` on `{pair}@trades`) and Futures (`new-trade` on `{pair}@trades-futures`) events.
- Enforce strict Spot (`COINDCX:SPOT:{SYMBOL}`) vs Futures (`COINDCX:FUTURES:{SYMBOL}`) identity and product isolation.
- Reject non-trade events (e.g., ticker updates, order-book depth updates, heartbeats) and malformed payloads.
- Normalize exchange timestamps (`T`) to UTC epoch milliseconds.
- Validate finite positive price (`p`) and quantity (`q`).
- Preserve explicit trade IDs when provided by the exchange; otherwise construct a deterministic
  deduplication fingerprint and document `has_explicit_trade_id = False`.
- Deduplicate repeated trade events within a bounded per-instrument LRU set.
- Detect and flag out-of-order (`is_out_of_order`) and delayed (`is_delayed`) trade events without crashing.
- Never fabricate missing trades, prices, volumes, or trade aggressor sides.
"""

from __future__ import annotations

from collections import OrderedDict
import json
import math
import time
from typing import Any, Literal

from pydantic import BaseModel, Field

from app.market_data.coindcx_candles import normalize_timestamp_ms

ProductTypeLiteral = Literal["SPOT", "FUTURES", "STOCK", "OPTIONS", "INDEX"]


class NormalizedTradeEvent(BaseModel):
    """Canonical validated internal representation of a single executed exchange trade."""

    instrument_id: str = Field(..., min_length=5, max_length=64)
    symbol: str = Field(..., min_length=2, max_length=32)
    provider: str = "COINDCX"
    product_type: ProductTypeLiteral
    provider_pair: str = Field(..., min_length=3, max_length=48)
    trade_id: str = Field(..., min_length=1, max_length=160)
    has_explicit_trade_id: bool = False
    price: float = Field(..., gt=0)
    quantity: float = Field(..., gt=0)
    timestamp_ms: int = Field(..., gt=0)
    receive_timestamp_ms: int = Field(..., gt=0)
    is_buyer_maker: bool | None = None
    is_out_of_order: bool = False
    is_delayed: bool = False
    arrival_seq: int = 0
    is_aggregated: bool = False
    first_trade_id: int | None = None
    last_trade_id: int | None = None
    underlying_trade_count: int = 1
    raw_metadata: dict[str, Any] = Field(default_factory=dict)


class TradeProcessorStats(BaseModel):
    """Bounded diagnostic counters for the live trade processor."""

    processed_count: int = 0
    duplicate_rejected_count: int = 0
    malformed_rejected_count: int = 0
    product_mismatch_rejected_count: int = 0
    non_trade_rejected_count: int = 0
    stale_rejected_count: int = 0
    out_of_order_count: int = 0
    delayed_count: int = 0


class LiveTradeProcessor:
    """Validates, normalizes, deduplicates, and orders incoming CoinDCX Spot & Futures trades."""

    def __init__(
        self,
        max_dedup_keys_per_instrument: int = 4096,
        max_tracked_instruments: int = 128,
        max_late_tolerance_ms: int = 120_000,
        delayed_threshold_ms: int = 10_000,
    ) -> None:
        self.max_dedup_keys_per_instrument = max(64, max_dedup_keys_per_instrument)
        self.max_tracked_instruments = max(8, max_tracked_instruments)
        self.max_late_tolerance_ms = max(1_000, max_late_tolerance_ms)
        self.delayed_threshold_ms = max(500, delayed_threshold_ms)

        self._dedup_by_instrument: OrderedDict[str, OrderedDict[str, None]] = OrderedDict()
        self._last_trade_ts_by_instrument: OrderedDict[str, int] = OrderedDict()
        self._arrival_seq: int = 0
        self.stats = TradeProcessorStats()

    def reset_instrument_state(self, instrument_id: str) -> None:
        """Clear deduplication and timestamp state for an unsubscribed instrument."""
        self._dedup_by_instrument.pop(instrument_id, None)
        self._last_trade_ts_by_instrument.pop(instrument_id, None)

    def get_tracked_dedup_size(self, instrument_id: str) -> int:
        bucket = self._dedup_by_instrument.get(instrument_id)
        return len(bucket) if bucket is not None else 0

    def process_raw_trade(
        self,
        *,
        expected_product_type: ProductTypeLiteral,
        instrument_id: str,
        symbol: str,
        provider_pair: str,
        event_name: str,
        payload: Any,
        receive_timestamp_ms: int | None = None,
    ) -> NormalizedTradeEvent | None:
        """Validate and normalize a raw Socket.IO event into a `NormalizedTradeEvent`.

        Returns `None` if the event is not a valid executed trade, belongs to a different
        product type, is malformed, is a duplicate, or exceeds the maximum late-arrival window.
        """
        now_ms = receive_timestamp_ms if receive_timestamp_ms is not None else int(time.time() * 1000)

        # 1. Reject non-trade events (e.g., ticker, candlestick, depth-update)
        if event_name != "new-trade":
            self.stats.non_trade_rejected_count += 1
            return None

        # 2. Unwrap outer Socket.IO dictionary (`{"event": "new-trade", "data": "{...}"}`)
        inner: Any = payload
        if isinstance(payload, dict):
            outer_ev = payload.get("event")
            if outer_ev is not None and outer_ev != "new-trade":
                self.stats.non_trade_rejected_count += 1
                return None
            if "data" in payload:
                raw_data = payload["data"]
                if isinstance(raw_data, str):
                    try:
                        inner = json.loads(raw_data)
                    except (ValueError, TypeError):
                        self.stats.malformed_rejected_count += 1
                        return None
                elif isinstance(raw_data, dict):
                    inner = raw_data
                else:
                    self.stats.malformed_rejected_count += 1
                    return None
        elif isinstance(payload, str):
            try:
                inner = json.loads(payload)
            except (ValueError, TypeError):
                self.stats.malformed_rejected_count += 1
                return None

        if not isinstance(inner, dict):
            self.stats.malformed_rejected_count += 1
            return None

        # Reject ticker payloads masquerading as dicts (e.g., containing `change_24_hour` or `bid`/`ask` without `q`)
        if "change_24_hour" in inner or ("bid" in inner and "ask" in inner and "q" not in inner):
            self.stats.non_trade_rejected_count += 1
            return None

        # 3. Enforce strict Spot vs Futures product isolation
        raw_pr = str(inner.get("pr") or "").strip().lower()
        if expected_product_type == "SPOT":
            if raw_pr in ("f", "futures", "perp", "derivative"):
                self.stats.product_mismatch_rejected_count += 1
                return None
            if not instrument_id.startswith("COINDCX:SPOT:"):
                self.stats.product_mismatch_rejected_count += 1
                return None
        elif expected_product_type == "FUTURES":
            if raw_pr not in ("f", "futures"):
                self.stats.product_mismatch_rejected_count += 1
                return None
            if not instrument_id.startswith("COINDCX:FUTURES:"):
                self.stats.product_mismatch_rejected_count += 1
                return None

        # Verify symbol / pair alignment if `s` is present in payload
        raw_s = str(inner.get("s") or "").strip().upper()
        expected_pair_upper = provider_pair.strip().upper()
        expected_sym_upper = symbol.strip().upper()
        if raw_s:
            # Normalize possible prefixes (e.g. B-1000PEPE_USDT, 1000PEPEUSDT, PEPEUSDT)
            clean_raw_s = raw_s.replace("B-", "").replace("I-", "").replace("_", "")
            clean_exp_pair = expected_pair_upper.replace("B-", "").replace("I-", "").replace("_", "")
            matches = (
                raw_s in (expected_pair_upper, expected_sym_upper)
                or clean_raw_s in (expected_sym_upper, clean_exp_pair)
                or (clean_raw_s.startswith("1000") and clean_raw_s[4:] == expected_sym_upper)
                or (expected_sym_upper.startswith("1000") and clean_raw_s == expected_sym_upper[4:])
            )
            if not matches:
                self.stats.product_mismatch_rejected_count += 1
                return None

        # 4. Validate price (`p`) and quantity (`q`)
        raw_p = inner.get("p")
        raw_q = inner.get("q")
        if raw_p is None or raw_q is None:
            self.stats.malformed_rejected_count += 1
            return None
        try:
            price = float(raw_p)
            quantity = float(raw_q)
        except (ValueError, TypeError):
            self.stats.malformed_rejected_count += 1
            return None

        if not math.isfinite(price) or price <= 0 or not math.isfinite(quantity) or quantity <= 0:
            self.stats.malformed_rejected_count += 1
            return None

        # 5. Validate and normalize exchange trade timestamp (`T` or `ts` or `timestamp`)
        raw_ts = inner.get("T") if inner.get("T") is not None else inner.get("ts")
        if raw_ts is None:
            self.stats.malformed_rejected_count += 1
            return None
        try:
            timestamp_ms = normalize_timestamp_ms(raw_ts)
        except (ValueError, TypeError):
            self.stats.malformed_rejected_count += 1
            return None

        # 6. Extract optional maker flag (`m`) without inventing trade direction if absent
        raw_m = inner.get("m")
        is_buyer_maker: bool | None = None
        if isinstance(raw_m, bool):
            is_buyer_maker = raw_m
        elif raw_m in (0, 1, "0", "1"):
            is_buyer_maker = bool(int(raw_m))

        # 7. Extract explicit trade ID if available, otherwise build deterministic fingerprint
        explicit_id_raw = (
            inner.get("id")
            if inner.get("id") is not None
            else inner.get("trade_id")
            if inner.get("trade_id") is not None
            else inner.get("a")
            if inner.get("a") is not None
            else inner.get("t")
        )
        has_explicit_trade_id = explicit_id_raw is not None and str(explicit_id_raw).strip() != ""
        raw_rt = inner.get("RT")
        if has_explicit_trade_id:
            trade_id = f"{instrument_id}:id:{str(explicit_id_raw).strip()}"
        else:
            # CoinDCX public `new-trade` Socket.IO payloads do not include a numeric trade ID.
            # We construct a deterministic fingerprint from the exact wire fields so duplicate
            # frame deliveries or reconnect replays are rejected without dropping distinct trades.
            p_str = str(raw_p).strip()
            q_str = str(raw_q).strip()
            m_str = str(raw_m) if raw_m is not None else "na"
            rt_str = str(raw_rt) if raw_rt is not None else "na"
            trade_id = f"{instrument_id}:det:{timestamp_ms}:{p_str}:{q_str}:{m_str}:{rt_str}"

        # 8. Deduplicate within bounded per-instrument LRU cache
        dedup_bucket = self._get_or_create_dedup_bucket(instrument_id)
        if trade_id in dedup_bucket:
            self.stats.duplicate_rejected_count += 1
            return None

        # 9. Out-of-order and stale/delayed checks
        last_ts = self._last_trade_ts_by_instrument.get(instrument_id)
        is_out_of_order = False
        if last_ts is not None and timestamp_ms < last_ts:
            if (last_ts - timestamp_ms) > self.max_late_tolerance_ms:
                self.stats.stale_rejected_count += 1
                return None
            is_out_of_order = True
            self.stats.out_of_order_count += 1

        is_delayed = (now_ms - timestamp_ms) > self.delayed_threshold_ms
        if is_delayed:
            self.stats.delayed_count += 1

        # Record accepted trade in bounded deduplication set and update watermark
        dedup_bucket[trade_id] = None
        if len(dedup_bucket) > self.max_dedup_keys_per_instrument:
            dedup_bucket.popitem(last=False)

        if last_ts is None or timestamp_ms > last_ts:
            self._last_trade_ts_by_instrument[instrument_id] = timestamp_ms
            self._last_trade_ts_by_instrument.move_to_end(instrument_id)
            while len(self._last_trade_ts_by_instrument) > self.max_tracked_instruments:
                self._last_trade_ts_by_instrument.popitem(last=False)

        self._arrival_seq += 1
        self.stats.processed_count += 1

        raw_meta: dict[str, Any] = {
            "pr": raw_pr or expected_product_type.lower(),
            "s": raw_s or provider_pair,
        }
        if raw_rt is not None:
            raw_meta["RT"] = raw_rt
        if "channel" in inner:
            raw_meta["channel"] = inner["channel"]

        return NormalizedTradeEvent(
            instrument_id=instrument_id,
            symbol=expected_sym_upper,
            provider="COINDCX",
            product_type=expected_product_type,
            provider_pair=expected_pair_upper,
            trade_id=trade_id,
            has_explicit_trade_id=has_explicit_trade_id,
            price=price,
            quantity=quantity,
            timestamp_ms=timestamp_ms,
            receive_timestamp_ms=now_ms,
            is_buyer_maker=is_buyer_maker,
            is_out_of_order=is_out_of_order,
            is_delayed=is_delayed,
            arrival_seq=self._arrival_seq,
            raw_metadata=raw_meta,
        )

    def _get_or_create_dedup_bucket(self, instrument_id: str) -> OrderedDict[str, None]:
        bucket = self._dedup_by_instrument.get(instrument_id)
        if bucket is not None:
            self._dedup_by_instrument.move_to_end(instrument_id)
            return bucket
        bucket = OrderedDict()
        self._dedup_by_instrument[instrument_id] = bucket
        while len(self._dedup_by_instrument) > self.max_tracked_instruments:
            self._dedup_by_instrument.popitem(last=False)
        return bucket
