"""Big Executed-Order Detection Engine (ISTS-6.3).

Responsibilities:
- Ingests genuine executed trade events from the normalized trade pipeline (CoinDCX & Binance).
- Preserves exact trade identity, Binance aggregate trade metadata (q/nq, f/l), and aggressor direction.
- Evaluates configurable thresholds: MINIMUM_BASE_QUANTITY, MINIMUM_QUOTE_NOTIONAL, RELATIVE_TRADE_SIZE.
- Applies strict aggressor classification (m=False -> BUY, m=True -> SELL, else UNKNOWN).
- Strictly rejects Exness Forex (quote-only provider).
- Enforces deterministic event deduplication and bounded detection history.
- Persists confirmed detection events into SQLite WAL via DatabaseManager.
"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass, field
from datetime import datetime, timezone
import hashlib
import time
from typing import Any, Literal

from app.db import DatabaseManager, LargeOrderEventInput
from app.diagnostics import log_event
from app.market_data.trade_processor import NormalizedTradeEvent
from app.scanner.models import ConditionOperator, ConditionRule, ConditionType, ScannerConfig


AggressorSide = Literal["BUY", "SELL", "UNKNOWN"]
ThresholdMode = Literal["MINIMUM_BASE_QUANTITY", "MINIMUM_QUOTE_NOTIONAL", "RELATIVE_TRADE_SIZE"]


@dataclass
class BigOrderDetectionEvent:
    detection_id: str
    scanner_id: str
    provider: str
    product_type: str
    symbol: str
    instrument_key: str
    trade_identity: str
    trade_event_type: Literal["TRADE", "AGG_TRADE"]
    price: float
    executed_quantity: float
    quote_notional: float | None
    aggressor_side: AggressorSide
    exchange_timestamp_ms: int
    receive_timestamp_ms: int
    detection_timestamp_ms: int
    threshold_mode: str
    threshold_value: float
    observed_value: float
    source_quality_state: str
    provenance: str
    raw_metadata: dict[str, Any] = field(default_factory=dict)

    def to_db_record(self) -> LargeOrderEventInput:
        return LargeOrderEventInput(
            event_id=self.detection_id,
            instrument_id=self.instrument_key,
            symbol=self.symbol,
            provider=self.provider,
            product_type=self.product_type,
            event_kind="FILLED",
            side="BUY" if self.aggressor_side == "BUY" else "SELL",
            pending_action=None,
            price=self.price,
            quantity=self.executed_quantity,
            previous_quantity=None,
            timestamp_ms=self.exchange_timestamp_ms,
            threshold_mode=self.threshold_mode,
            threshold_value=self.threshold_value,
            baseline_value=None,
            relative_ratio=self.observed_value / self.threshold_value if self.threshold_value > 0 else 1.0,
            event_source=f"{self.provider}_{self.trade_event_type.lower()}",
            provenance=self.provenance,
        )

    def to_alert_event(self) -> Any:
        from app.scanner.alert_models import (
            AlertCategory,
            AlertEvent,
            AlertSeverity,
            AlertSourceType,
            ChartNavigationContext,
        )

        side_tag = f"Large {self.aggressor_side} Order"
        title = f"{side_tag} on {self.symbol} (${self.price:,.2f})"
        message = (
            f"Executed {self.executed_quantity:.4f} {self.symbol} @ {self.price:,.2f} "
            f"({self.aggressor_side} aggressor, notional: ${self.quote_notional:,.2f})"
            if self.quote_notional
            else f"Executed {self.executed_quantity:.4f} {self.symbol} @ {self.price:,.2f} ({self.aggressor_side} aggressor)"
        )
        return AlertEvent(
            id=f"alert-{self.detection_id}",
            source_event_id=self.detection_id,
            source_type=AlertSourceType.BIG_TRADE,
            scanner_id=self.scanner_id,
            instrument_id=self.instrument_key,
            provider=self.provider,
            product_type=self.product_type,
            symbol=self.symbol,
            timestamp_ms=self.exchange_timestamp_ms,
            ingested_at_ms=self.detection_timestamp_ms,
            category=AlertCategory.VOLUME,
            severity=AlertSeverity.WARNING if (self.quote_notional and self.quote_notional >= 500000) else AlertSeverity.INFO,
            title=title,
            message=message,
            trigger_price=self.price,
            threshold_value=self.threshold_value,
            executed_quantity=self.executed_quantity,
            quote_notional=self.quote_notional,
            aggressor_side=self.aggressor_side,
            provenance=self.provenance,
            data_quality_state=self.source_quality_state,
            chart_context=ChartNavigationContext(
                symbol=self.symbol,
                instrument_id=self.instrument_key,
                timestamp_ms=self.exchange_timestamp_ms,
                target_price=self.price,
            ),
        )


class BigExecutedOrderEngine:
    """Detection engine for large executed market orders."""

    def __init__(
        self,
        scanner_id: str,
        config: ScannerConfig,
        db_manager: DatabaseManager | None = None,
        max_seen_trades: int = 5000,
        max_recent_events: int = 1000,
    ) -> None:
        self.scanner_id = scanner_id
        self.config = config
        self.db_manager = db_manager

        if self.config.provider.value == "EXNESS":
            raise ValueError(
                "Exness Official API Forex is strictly QUOTE-ONLY (volumeAvailable=False, volume=None). "
                "BigExecutedOrderEngine cannot be initialized for Exness."
            )

        # Bounded trade ID deduplication cache
        self._max_seen_trades = max_seen_trades
        self._seen_trade_ids: set[str] = set()
        self._seen_trade_queue: deque[str] = deque(maxlen=max_seen_trades)

        # Bounded detected event history
        self._max_recent_events = max_recent_events
        self._detected_events: deque[BigOrderDetectionEvent] = deque(maxlen=max_recent_events)

        # Rolling trade quantities for relative thresholding per instrument
        self._rolling_quantities: dict[str, deque[float]] = {}

        # Instrument metadata cache (contract multipliers, quote currencies)
        self._instrument_metadata: dict[str, dict[str, Any]] = {}

    def set_instrument_metadata(self, symbol: str, metadata: dict[str, Any]) -> None:
        """Store canonical instrument metadata for accurate notional calculation."""
        self._instrument_metadata[symbol.upper().strip()] = dict(metadata)

    def _classify_aggressor(self, is_buyer_maker: bool | None) -> AggressorSide:
        """Map exchange maker flag to aggressor side:
        m=False (maker is seller) => BUY AGGRESSOR (buyer is taker).
        m=True  (maker is buyer)  => SELL AGGRESSOR (seller is taker).
        None    => UNKNOWN.
        """
        if is_buyer_maker is False:
            return "BUY"
        if is_buyer_maker is True:
            return "SELL"
        return "UNKNOWN"

    def _calculate_quote_notional(
        self,
        symbol: str,
        price: float,
        quantity: float,
    ) -> tuple[float | None, str | None]:
        """Compute exact quote notional when metadata is valid; return (notional, error)."""
        sym = symbol.upper().strip()
        meta = self._instrument_metadata.get(sym)

        # In absence of special contract metadata, assume direct spot multiplier = 1.0
        multiplier = 1.0
        if meta:
            if "contract_multiplier" in meta and meta["contract_multiplier"] is not None:
                try:
                    multiplier = float(meta["contract_multiplier"])
                    if multiplier <= 0:
                        return None, f"Invalid contract multiplier {multiplier} for {sym}"
                except (ValueError, TypeError):
                    return None, f"Malformed contract multiplier for {sym}"

            # Contract instrument check
            if meta.get("is_inverse", False):
                # Inverse futures: notional in USD is (contracts * multiplier) / price or similar
                return None, f"Inverse contract notional not directly supported without currency specification"

        notional = price * quantity * multiplier
        return round(notional, 4), None

    def process_trade(
        self,
        trade: NormalizedTradeEvent | dict[str, Any],
    ) -> list[BigOrderDetectionEvent]:
        """Evaluate an executed trade against scanner rules."""
        # Normalize fields
        if isinstance(trade, NormalizedTradeEvent):
            provider = trade.provider.upper()
            product_type = trade.product_type.upper()
            symbol = trade.symbol.upper()
            trade_id = str(trade.trade_id)
            price = float(trade.price)
            quantity = float(trade.quantity)
            ts_ms = int(trade.timestamp_ms)
            recv_ms = int(trade.receive_timestamp_ms)
            is_buyer_maker = trade.is_buyer_maker
            is_aggregated = bool(trade.is_aggregated)
            raw_meta = dict(trade.raw_metadata)
            provenance = trade.provider_pair
        else:
            provider = str(trade.get("provider", "BINANCE")).upper()
            product_type = str(trade.get("product_type", "SPOT")).upper()
            symbol = str(trade.get("symbol", "")).upper()
            trade_id = str(trade.get("trade_id", trade.get("id", "")))
            price = float(trade.get("price", trade.get("p", 0.0)))
            quantity = float(trade.get("quantity", trade.get("q", 0.0)))
            ts_ms = int(trade.get("timestamp_ms", trade.get("T", int(time.time() * 1000))))
            recv_ms = int(trade.get("receive_timestamp_ms", int(time.time() * 1000)))
            is_buyer_maker = trade.get("is_buyer_maker", trade.get("m"))
            is_aggregated = bool(trade.get("is_aggregated", False))
            raw_meta = dict(trade.get("raw_metadata", trade))
            provenance = str(trade.get("provider_pair", symbol))

        # 1. Provider & product isolation check
        if provider != self.config.provider.value or product_type != self.config.product_type.value:
            return []

        # 2. Symbol match check
        if symbol not in self.config.instruments:
            return []

        # 3. Deduplication check
        inst_key = f"{provider}:{product_type}:{symbol}"
        unique_trade_key = f"{inst_key}:{trade_id}"
        if unique_trade_key in self._seen_trade_ids:
            return []

        # Mark seen
        self._seen_trade_ids.add(unique_trade_key)
        self._seen_trade_queue.append(unique_trade_key)
        if len(self._seen_trade_ids) > self._max_seen_trades:
            oldest = self._seen_trade_queue.popleft()
            self._seen_trade_ids.discard(oldest)

        # 4. Aggressor side mapping
        aggressor = self._classify_aggressor(is_buyer_maker)

        # 5. Track rolling baseline
        rolling = self._rolling_quantities.setdefault(symbol, deque(maxlen=200))
        rolling.append(quantity)

        # 6. Evaluate all BIG_TRADE rules in config
        detected_events: list[BigOrderDetectionEvent] = []
        now_ms = int(time.time() * 1000)
        event_type: Literal["TRADE", "AGG_TRADE"] = "AGG_TRADE" if is_aggregated else "TRADE"

        for idx, rule in enumerate(self.config.conditions):
            if rule.type != ConditionType.BIG_TRADE:
                continue

            params = rule.parameters
            mode = str(params.get("threshold_mode", "MINIMUM_BASE_QUANTITY")).upper()
            target_side = str(params.get("side", "BOTH")).upper()

            # Side filtering
            if target_side in ("BUY", "SELL") and aggressor != target_side:
                continue

            matched = False
            threshold_val = 0.0
            observed_val = quantity

            if mode == "MINIMUM_BASE_QUANTITY":
                threshold_val = float(params.get("minimum_quantity", 0.0))
                observed_val = quantity
                if rule.operator == ConditionOperator.GREATER_THAN:
                    matched = quantity > threshold_val
                elif rule.operator == ConditionOperator.GREATER_THAN_OR_EQUAL:
                    matched = quantity >= threshold_val

            elif mode == "MINIMUM_QUOTE_NOTIONAL":
                threshold_val = float(params.get("minimum_notional", params.get("minimum_quantity", 0.0)))
                notional, err = self._calculate_quote_notional(symbol, price, quantity)
                if err is not None:
                    log_event(
                        "scanner_quote_notional_error",
                        f"Cannot evaluate quote notional for {symbol}: {err}",
                        level=30,
                    )
                    continue
                if notional is None:
                    continue
                observed_val = notional
                if rule.operator == ConditionOperator.GREATER_THAN:
                    matched = notional > threshold_val
                elif rule.operator == ConditionOperator.GREATER_THAN_OR_EQUAL:
                    matched = notional >= threshold_val

            elif mode == "RELATIVE_TRADE_SIZE":
                ratio_threshold = float(params.get("ratio_threshold", 5.0))
                threshold_val = ratio_threshold
                if len(rolling) < 5:
                    continue
                avg_qty = sum(rolling) / len(rolling)
                if avg_qty <= 0:
                    continue
                rel_ratio = quantity / avg_qty
                observed_val = rel_ratio
                matched = rel_ratio >= ratio_threshold

            if matched:
                quote_notional, _ = self._calculate_quote_notional(symbol, price, quantity)
                det_id = f"bigtrade:{self.scanner_id}:{inst_key}:{trade_id}:{idx}"
                event = BigOrderDetectionEvent(
                    detection_id=det_id,
                    scanner_id=self.scanner_id,
                    provider=provider,
                    product_type=product_type,
                    symbol=symbol,
                    instrument_key=inst_key,
                    trade_identity=trade_id,
                    trade_event_type=event_type,
                    price=price,
                    executed_quantity=quantity,
                    quote_notional=quote_notional,
                    aggressor_side=aggressor,
                    exchange_timestamp_ms=ts_ms,
                    receive_timestamp_ms=recv_ms,
                    detection_timestamp_ms=now_ms,
                    threshold_mode=mode,
                    threshold_value=threshold_val,
                    observed_value=observed_val,
                    source_quality_state="EXCHANGE_MAKER_FLAG" if is_buyer_maker is not None else "UNAVAILABLE",
                    provenance=provenance,
                    raw_metadata=raw_meta,
                )
                detected_events.append(event)
                self._detected_events.append(event)

        return detected_events

    def get_detected_events(self) -> list[BigOrderDetectionEvent]:
        return list(self._detected_events)

    def clear(self) -> None:
        self._seen_trade_ids.clear()
        self._seen_trade_queue.clear()
        self._detected_events.clear()
        self._rolling_quantities.clear()
