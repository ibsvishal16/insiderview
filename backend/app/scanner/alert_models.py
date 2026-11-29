"""Canonical Alert Event Models and Lifecycle Schema (ISTS-6.4).

Enforces:
- Strict typed event identity with composite instrument identity (PROVIDER:PRODUCT_TYPE:SYMBOL).
- Differentiated alert source types, categories, and severities.
- Lifecycle tracking: CREATED -> QUEUED -> DELIVERED -> ACKNOWLEDGED / DISMISSED / EXPIRED / FAILED.
- Strict payload validation with zero synthetic volume or fabricated executions on quote-only Forex.
"""

from __future__ import annotations

from enum import Enum
import hashlib
import json
import time
from typing import Any
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


class AlertSeverity(str, Enum):
    INFO = "INFO"
    WARNING = "WARNING"
    CRITICAL = "CRITICAL"


class AlertSourceType(str, Enum):
    PRICE_ALERT = "PRICE_ALERT"
    SCANNER_CONDITION = "SCANNER_CONDITION"
    BIG_TRADE = "BIG_TRADE"
    LIQUIDITY_WALL = "LIQUIDITY_WALL"
    QUOTE_ALERT = "QUOTE_ALERT"
    DATA_QUALITY = "DATA_QUALITY"


class AlertCategory(str, Enum):
    PRICE = "PRICE"
    VOLUME = "VOLUME"
    ORDERBOOK = "ORDERBOOK"
    QUALITY = "QUALITY"


class AlertLifecycleState(str, Enum):
    CREATED = "CREATED"
    QUEUED = "QUEUED"
    DELIVERED = "DELIVERED"
    ACKNOWLEDGED = "ACKNOWLEDGED"
    DISMISSED = "DISMISSED"
    EXPIRED = "EXPIRED"
    FAILED = "FAILED"


class ChartNavigationContext(BaseModel):
    model_config = ConfigDict(extra="forbid")

    symbol: str
    instrument_id: str
    timestamp_ms: int = Field(..., gt=0)
    target_price: float | None = None
    timeframe: str = "1m"


class AlertEvent(BaseModel):
    """Authoritative, unified alert event model across all Insiderview market data sources."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(..., min_length=4, max_length=128)
    source_event_id: str = Field(..., min_length=1, max_length=128)
    source_type: AlertSourceType
    scanner_id: str | None = None
    instrument_id: str = Field(..., min_length=5, max_length=64)
    provider: str = Field(..., min_length=2, max_length=32)
    product_type: str = Field(..., min_length=3, max_length=32)
    symbol: str = Field(..., min_length=2, max_length=32)
    timestamp_ms: int = Field(..., gt=0)
    ingested_at_ms: int = Field(..., gt=0)
    category: AlertCategory
    lifecycle_state: AlertLifecycleState = AlertLifecycleState.CREATED
    severity: AlertSeverity = AlertSeverity.INFO
    title: str = Field(..., min_length=1, max_length=120)
    message: str = Field(..., min_length=1, max_length=500)
    
    # Financial metrics (only populated when legitimately available)
    trigger_price: float | None = None
    threshold_value: float | None = None
    executed_quantity: float | None = None
    quote_notional: float | None = None
    aggressor_side: str | None = None  # "BUY" | "SELL" | "UNKNOWN" | None
    
    # Orderbook wall metrics (OB-06)
    wall_side: str | None = None  # "BID" | "ASK" | None
    wall_price: float | None = None
    wall_action: str | None = None  # "APPEARED" | "INCREASED" | "REDUCED" | "REMOVED" | "STALE" | "INVALIDATED"
    depth_ratio: float | None = None
    
    # Context & state
    data_quality_state: str = "HEALTHY"
    provenance: str = Field(..., min_length=1, max_length=64)
    chart_context: ChartNavigationContext
    fingerprint: str = ""
    suppression_count: int = 0
    delivered_at_ms: int | None = None
    acknowledged_at_ms: int | None = None
    dismissed_at_ms: int | None = None

    @field_validator("instrument_id")
    @classmethod
    def validate_composite_instrument_id(cls, v: str) -> str:
        parts = v.split(":")
        if len(parts) != 3:
            raise ValueError(f"instrument_id must have composite format 'PROVIDER:PRODUCT_TYPE:SYMBOL', got '{v}'")
        return v.strip().upper()

    @field_validator("provider", "product_type", "symbol")
    @classmethod
    def normalize_upper(cls, v: str) -> str:
        return v.strip().upper()

    @field_validator("aggressor_side")
    @classmethod
    def validate_aggressor_side(cls, v: str | None) -> str | None:
        if v is not None and v not in ("BUY", "SELL", "UNKNOWN"):
            raise ValueError(f"aggressor_side must be 'BUY', 'SELL', 'UNKNOWN' or None, got '{v}'")
        return v

    @field_validator("wall_side")
    @classmethod
    def validate_wall_side(cls, v: str | None) -> str | None:
        if v is not None and v not in ("BID", "ASK"):
            raise ValueError(f"wall_side must be 'BID', 'ASK' or None, got '{v}'")
        return v

    @field_validator("wall_action")
    @classmethod
    def validate_wall_action(cls, v: str | None) -> str | None:
        valid_actions = {"APPEARED", "INCREASED", "REDUCED", "REMOVED", "STALE", "INVALIDATED"}
        if v is not None and v not in valid_actions:
            raise ValueError(f"wall_action must be one of {valid_actions}, got '{v}'")
        return v

    @model_validator(mode="after")
    def validate_provider_capability_contracts(self) -> AlertEvent:
        # Enforce Exness Forex strict quote-only rules
        if self.provider == "EXNESS" and self.product_type == "FOREX":
            if self.executed_quantity is not None:
                raise ValueError("Exness Forex volume is unavailable: executed_quantity must be None")
            if self.quote_notional is not None:
                raise ValueError("Exness Forex notional is unavailable: quote_notional must be None")
            if self.aggressor_side is not None:
                raise ValueError("Exness Forex trades are unavailable: aggressor_side must be None")
            if self.wall_side is not None or self.wall_action is not None:
                raise ValueError("Exness Forex depth is unavailable: wall metrics must be None")
            if self.source_type in (AlertSourceType.BIG_TRADE, AlertSourceType.LIQUIDITY_WALL):
                raise ValueError(f"Exness Forex does not support {self.source_type.value} alerts")

        # Generate deterministic fingerprint if not supplied
        if not self.fingerprint:
            raw_key = f"{self.source_type.value}:{self.instrument_id}:{self.source_event_id}:{self.category.value}"
            self.fingerprint = hashlib.sha256(raw_key.encode("utf-8")).hexdigest()[:32]

        return self

    def to_dict(self) -> dict[str, Any]:
        """Convert to JSON-serializable dictionary with camelCase fields for WebSocket and REST."""
        return {
            "id": self.id,
            "sourceEventId": self.source_event_id,
            "sourceType": self.source_type.value,
            "scannerId": self.scanner_id,
            "instrumentId": self.instrument_id,
            "provider": self.provider,
            "productType": self.product_type,
            "symbol": self.symbol,
            "timestampMs": self.timestamp_ms,
            "ingestedAtMs": self.ingested_at_ms,
            "category": self.category.value,
            "lifecycleState": self.lifecycle_state.value,
            "severity": self.severity.value,
            "title": self.title,
            "message": self.message,
            "triggerPrice": self.trigger_price,
            "thresholdValue": self.threshold_value,
            "executedQuantity": self.executed_quantity,
            "quoteNotional": self.quote_notional,
            "aggressorSide": self.aggressor_side,
            "wallSide": self.wall_side,
            "wallPrice": self.wall_price,
            "wallAction": self.wall_action,
            "depthRatio": self.depth_ratio,
            "dataQualityState": self.data_quality_state,
            "provenance": self.provenance,
            "chartContext": self.chart_context.model_dump(),
            "fingerprint": self.fingerprint,
            "suppressionCount": self.suppression_count,
            "deliveredAtMs": self.delivered_at_ms,
            "acknowledgedAtMs": self.acknowledged_at_ms,
            "dismissedAtMs": self.dismissed_at_ms,
        }
