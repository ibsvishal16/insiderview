"""Exness Forex Data Normalizer (Symbol Identity, Bid/Ask Quotes, Non-Fabricated Volume)."""

from __future__ import annotations

import math
import re
from typing import Any, Literal

from pydantic import BaseModel, Field, model_validator

from app.db import CandleInput
from app.db.instruments_catalog import INITIAL_INSTRUMENTS
from app.market_data.aggregator import compute_utc_bucket_start_ms
from app.market_data.coindcx_candles import normalize_timestamp_ms

EXNESS_PROVIDER_ID: Literal["EXNESS_API"] = "EXNESS_API"
EXNESS_PRODUCT_TYPE: Literal["FOREX"] = "FOREX"
EXNESS_VOLUME_UNAVAILABLE_UNIT = "Unavailable (Forex OTC Quotes)"

_KNOWN_FOREX_META: dict[str, dict[str, Any]] = {
    str(row["symbol"]).upper(): dict(row)
    for row in INITIAL_INSTRUMENTS
    if row.get("asset_category") == "FOREX"
}
EXNESS_FOREX_SYMBOLS: frozenset[str] = frozenset(_KNOWN_FOREX_META.keys())

_EXTENDED_EXNESS_META: dict[str, dict[str, Any]] = {}
try:
    from app.market_data.exness.catalog import ALL_EXNESS_INSTRUMENTS
    _EXTENDED_EXNESS_META = {
        str(row["symbol"]).upper(): dict(row)
        for row in ALL_EXNESS_INSTRUMENTS
    }
except ImportError:
    pass

EXNESS_EXTENDED_SYMBOLS: frozenset[str] = frozenset(_EXTENDED_EXNESS_META.keys())

_CANONICAL_PAIR_PATTERN = re.compile(r"^([A-Z]{6})(?:[A-Z0-9._-]{0,6})$")


class ExnessQuoteTick(BaseModel):
    """Normalized Exness Forex quote tick.

    Strictly separated from executed trades (`LiveTradeProcessor`):
    - Stores real `bid`, `ask`, derived `mid = (bid + ask) / 2`, and `spread = ask - bid`.
    - `volume` remains `None` unless the provider supplies an explicit non-synthetic metric.
    - Preserves original exchange UTC millisecond timestamps.
    """

    instrument_id: str
    symbol: str
    provider_symbol: str
    provider: Literal["EXNESS_API"] = "EXNESS_API"
    product_type: Literal["FOREX"] = "FOREX"
    quote_type: Literal["QUOTE_TICK"] = "QUOTE_TICK"
    timestamp_ms: int = Field(..., gt=0)
    bid: float = Field(..., gt=0)
    ask: float = Field(..., gt=0)
    mid: float = Field(..., gt=0)
    spread: float = Field(..., ge=0)
    volume: float | None = None
    native_id: str | None = None

    @model_validator(mode="after")
    def validate_quote(self) -> "ExnessQuoteTick":
        for field_name in ("bid", "ask", "mid", "spread"):
            val = getattr(self, field_name)
            if not math.isfinite(val):
                raise ValueError(f"Non-finite quote field {field_name}: {val}")
        if self.ask < self.bid:
            raise ValueError(f"Crossed Forex quote rejected: ask ({self.ask}) < bid ({self.bid})")
        if self.volume is not None and (not math.isfinite(self.volume) or self.volume < 0):
            raise ValueError(f"Invalid quote volume: {self.volume}")
        return self


class ExnessHistoricalBar(BaseModel):
    """Normalized historical Forex candle preserving unavailable-volume honesty."""

    instrument_id: str
    symbol: str
    timeframe: str
    open_time_ms: int = Field(..., gt=0)
    open: float = Field(..., gt=0)
    high: float = Field(..., gt=0)
    low: float = Field(..., gt=0)
    close: float = Field(..., gt=0)
    executed_volume: float | None = None
    tick_count: int | None = None
    volume_available: bool = False
    is_complete: bool = True
    price_basis: Literal["MID", "BID", "ASK"] = "MID"
    source: str = "EXNESS_API_REST"

    def to_candle_input(self) -> CandleInput:
        """Convert to canonical SQLite `CandleInput`.

        SQLite `candles.volume` enforces `NOT NULL CHECK (volume >= 0)`.
        When Forex executed trade volume is unavailable, `executed_volume` stays `None`
        on `ExnessHistoricalBar` and `CandleInput.volume` uses `0.0` solely as schema storage
        while `coverage.volumeUnit = EXNESS_VOLUME_UNAVAILABLE_UNIT` tells consumers that
        Forex executed volume is unavailable (never fabricated).
        """
        persisted_volume = (
            float(self.executed_volume)
            if self.executed_volume is not None
            else (float(self.tick_count) if self.tick_count is not None else 0.0)
        )
        return CandleInput(
            symbol=self.instrument_id,
            timeframe=self.timeframe,
            open_time_ms=self.open_time_ms,
            open=self.open,
            high=self.high,
            low=self.low,
            close=self.close,
            volume=persisted_volume,
            is_complete=self.is_complete,
            source=self.source,
        )


class ExnessDataNormalizer:
    """Stateless normalizer for Exness symbols, quotes, and OHLC bars."""

    @staticmethod
    def normalize_symbol(raw_symbol: str) -> str:
        """Normalize Exness symbol variants (e.g. `EUR/USD`, `EURUSDm`, `EXNESS:FOREX:EURUSD`) -> `EURUSD`."""
        cleaned = str(raw_symbol or "").strip().upper()
        if ":" in cleaned:
            cleaned = cleaned.split(":")[-1]
        cleaned = cleaned.replace("/", "").replace("_", "").replace("-", "").replace(" ", "")
        if cleaned in EXNESS_FOREX_SYMBOLS:
            return cleaned
        if cleaned in EXNESS_EXTENDED_SYMBOLS:
            return cleaned
        # Handle common broker account suffixes like EURUSDm, EURUSDc, EURUSD.pro -> EURUSD
        base_prefix = cleaned.split(".", 1)[0]
        if base_prefix in EXNESS_FOREX_SYMBOLS:
            return base_prefix
        if base_prefix in EXNESS_EXTENDED_SYMBOLS:
            return base_prefix
        match = _CANONICAL_PAIR_PATTERN.match(base_prefix)
        if match and match.group(1) in EXNESS_FOREX_SYMBOLS:
            return match.group(1)
        if match and match.group(1) in EXNESS_EXTENDED_SYMBOLS:
            return match.group(1)
        if len(cleaned) >= 6 and cleaned[:6].isalpha():
            return cleaned[:6]
        if cleaned.isalnum() and len(cleaned) <= 10:
            return cleaned
        raise ValueError(f"Invalid or unsupported Forex symbol: {raw_symbol!r}")

    @classmethod
    def to_composite_id(cls, raw_symbol: str, category: str | None = None) -> str:
        symbol = cls.normalize_symbol(raw_symbol)
        if category:
            return f"EXNESS:{category.upper()}:{symbol}"
        if symbol in _EXTENDED_EXNESS_META:
            cat = _EXTENDED_EXNESS_META[symbol]["asset_category"]
            return f"EXNESS:{cat}:{symbol}"
        return f"EXNESS:FOREX:{symbol}"

    @classmethod
    def infer_precision_and_pip(cls, symbol: str) -> tuple[int, float]:
        canon = cls.normalize_symbol(symbol)
        if canon in _KNOWN_FOREX_META:
            meta = _KNOWN_FOREX_META[canon]
            return int(meta["price_precision"]), float(meta["pip_size"])
        if canon in _EXTENDED_EXNESS_META:
            meta = _EXTENDED_EXNESS_META[canon]
            return int(meta["price_precision"]), float(meta["pip_size"])
        if canon.endswith("JPY"):
            return 3, 0.01
        return 5, 0.0001

    @classmethod
    def normalize_quote_tick(cls, raw_payload: dict[str, Any]) -> ExnessQuoteTick:
        """Normalize a raw bid/ask quote payload into `ExnessQuoteTick`.

        Rejects any payload missing finite positive bid/ask or valid exchange timestamp.
        Never falls back to `volume=0` when central volume is unavailable.
        """
        raw_symbol = (
            raw_payload.get("symbol")
            or raw_payload.get("instrument")
            or raw_payload.get("pair")
            or raw_payload.get("s")
            or ""
        )
        symbol = cls.normalize_symbol(str(raw_symbol))
        inst_id = cls.to_composite_id(symbol)
        raw_ts = (
            raw_payload.get("timestamp_ms")
            or raw_payload.get("timestampMs")
            or raw_payload.get("timestamp")
            or raw_payload.get("time")
            or raw_payload.get("ts")
            or raw_payload.get("t")
        )
        ts_ms = normalize_timestamp_ms(raw_ts)

        raw_bid = raw_payload.get("bid")
        raw_ask = raw_payload.get("ask")
        if raw_bid is None or raw_ask is None:
            raise ValueError("Exness quote tick must include both 'bid' and 'ask'")
        bid = float(raw_bid)
        ask = float(raw_ask)
        if not math.isfinite(bid) or not math.isfinite(ask) or bid <= 0 or ask <= 0:
            raise ValueError(f"Non-finite or non-positive quote prices: bid={bid}, ask={ask}")
        if ask < bid:
            raise ValueError(f"Crossed Forex quote rejected: ask ({ask}) < bid ({bid})")
        mid = (bid + ask) / 2.0
        spread = ask - bid
        native_id = (
            raw_payload.get("id")
            or raw_payload.get("tick_id")
            or raw_payload.get("quote_id")
            or raw_payload.get("sequence_id")
        )

        return ExnessQuoteTick(
            instrument_id=inst_id,
            symbol=symbol,
            provider_symbol=str(raw_symbol).strip() or symbol,
            timestamp_ms=ts_ms,
            bid=bid,
            ask=ask,
            mid=mid,
            spread=spread,
            volume=None,
            native_id=str(native_id) if native_id is not None else None,
        )

    @classmethod
    def normalize_historical_bar(
        cls,
        raw_bar: dict[str, Any],
        *,
        instrument_id: str,
        symbol: str,
        timeframe: str,
        price_basis: Literal["MID", "BID", "ASK"] = "MID",
        source: str = "EXNESS_API_REST",
    ) -> ExnessHistoricalBar:
        """Normalize a single historical OHLC bar without fabricating volume."""
        raw_ts = (
            raw_bar.get("open_time_ms")
            or raw_bar.get("openTimeMs")
            or raw_bar.get("timestamp")
            or raw_bar.get("time")
            or raw_bar.get("t")
            or raw_bar.get("from")
        )
        open_ms = normalize_timestamp_ms(raw_ts)
        o = float(raw_bar.get("open") if raw_bar.get("open") is not None else raw_bar["o"])
        h = float(raw_bar.get("high") if raw_bar.get("high") is not None else raw_bar["h"])
        l = float(raw_bar.get("low") if raw_bar.get("low") is not None else raw_bar["l"])
        c = float(raw_bar.get("close") if raw_bar.get("close") is not None else raw_bar["c"])
        for name, val in (("open", o), ("high", h), ("low", l), ("close", c)):
            if not math.isfinite(val) or val <= 0:
                raise ValueError(f"Invalid Forex bar {name}: {val}")
        if h < max(o, c, l) or l > min(o, c, h):
            raise ValueError(f"Invalid OHLC envelope in Exness bar at {open_ms}")

        raw_ticks = raw_bar.get("tick_volume") or raw_bar.get("tickCount")
        raw_vol = (
            raw_bar.get("executed_volume")
            if raw_bar.get("executed_volume") is not None
            else (
                raw_bar.get("volume")
                if raw_bar.get("volume") is not None
                else raw_bar.get("v")
            )
        )
        if raw_vol is None and raw_ticks is not None:
            raw_vol = raw_ticks

        exec_vol = (
            float(raw_vol)
            if raw_vol is not None and math.isfinite(float(raw_vol)) and float(raw_vol) >= 0
            else None
        )
        tick_count = (
            int(raw_ticks)
            if raw_ticks is not None and int(raw_ticks) >= 0
            else (int(exec_vol) if exec_vol is not None and exec_vol >= 0 else None)
        )
        return ExnessHistoricalBar(
            instrument_id=instrument_id,
            symbol=symbol,
            timeframe=timeframe,
            open_time_ms=open_ms,
            open=o,
            high=h,
            low=l,
            close=c,
            executed_volume=exec_vol,
            tick_count=tick_count,
            volume_available=exec_vol is not None and exec_vol > 0,
            is_complete=bool(raw_bar.get("is_complete", raw_bar.get("isComplete", True))),
            price_basis=price_basis,
            source=source,
        )

    @classmethod
    def aggregate_quote_ticks_to_mid_candle(
        cls,
        quotes: list[ExnessQuoteTick],
        *,
        timeframe: str,
        is_complete: bool = False,
    ) -> ExnessHistoricalBar | None:
        """Deterministically build a mid-price OHLC bar from real quote ticks without inventing volume."""
        if not quotes:
            return None
        ordered = sorted(quotes, key=lambda q: q.timestamp_ms)
        first = ordered[0]
        bucket_start_ms = compute_utc_bucket_start_ms(first.timestamp_ms, timeframe)
        mids = [q.mid for q in ordered]
        return ExnessHistoricalBar(
            instrument_id=first.instrument_id,
            symbol=first.symbol,
            timeframe=timeframe,
            open_time_ms=bucket_start_ms,
            open=mids[0],
            high=max(mids),
            low=min(mids),
            close=mids[-1],
            executed_volume=None,
            tick_count=len(ordered),
            volume_available=False,
            is_complete=is_complete,
            price_basis="MID",
            source="EXNESS_API_LIVE_QUOTES",
        )
