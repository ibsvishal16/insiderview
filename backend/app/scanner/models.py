"""Declarative Scanner Configuration Models, Safe Condition Registry, and Provider Capability Validation."""

from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from enum import Enum
from typing import Any, Literal
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


# Finite Bounds
MAX_CONDITIONS = 10
MAX_INSTRUMENTS = 50
MAX_CONFIG_JSON_BYTES = 64 * 1024  # 64 KB
MAX_NESTING_DEPTH = 1
ID_REGEX = re.compile(r"^[a-zA-Z0-9_\-]{1,64}$")


class ScannerProvider(str, Enum):
    BINANCE = "BINANCE"
    COINDCX = "COINDCX"
    EXNESS = "EXNESS"


class ScannerProductType(str, Enum):
    SPOT = "SPOT"
    FUTURES = "FUTURES"
    FOREX = "FOREX"


class ConditionType(str, Enum):
    BIG_TRADE = "BIG_TRADE"
    LIQUIDITY_WALL = "LIQUIDITY_WALL"
    PRICE_RANGE = "PRICE_RANGE"
    PRICE_ABOVE = "PRICE_ABOVE"
    PRICE_BELOW = "PRICE_BELOW"
    SPREAD_THRESHOLD = "SPREAD_THRESHOLD"
    QUOTE_CHANGE = "QUOTE_CHANGE"


class ConditionOperator(str, Enum):
    GREATER_THAN = "GREATER_THAN"
    GREATER_THAN_OR_EQUAL = "GREATER_THAN_OR_EQUAL"
    LESS_THAN = "LESS_THAN"
    LESS_THAN_OR_EQUAL = "LESS_THAN_OR_EQUAL"
    BETWEEN = "BETWEEN"
    OUTSIDE = "OUTSIDE"
    PERCENT_CHANGE_GREATER = "PERCENT_CHANGE_GREATER"


class ConditionStatus(str, Enum):
    RUNNABLE = "RUNNABLE"
    PENDING_ENGINE = "PENDING_ENGINE"
    NOT_SUPPORTED = "NOT_SUPPORTED"


class ScannerState(str, Enum):
    STOPPED = "STOPPED"
    VALIDATING = "VALIDATING"
    STARTING = "STARTING"
    RUNNING = "RUNNING"
    WAITING_FOR_DATA = "WAITING_FOR_DATA"
    PENDING_LIMITS = "PENDING_LIMITS"
    UNSUPPORTED = "UNSUPPORTED"
    ERROR = "ERROR"
    STOPPING = "STOPPING"


class ConditionRegistrySpec(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    condition_type: ConditionType
    required_capability: str
    required_market_data_type: str
    allowed_operators: set[ConditionOperator]
    required_parameters: list[str]
    is_runnable: bool
    status: ConditionStatus
    notes: str = ""


# Authoritative condition specifications
CONDITION_REGISTRY: dict[ConditionType, ConditionRegistrySpec] = {
    ConditionType.BIG_TRADE: ConditionRegistrySpec(
        condition_type=ConditionType.BIG_TRADE,
        required_capability="EXECUTED_TRADES",
        required_market_data_type="TRADES",
        allowed_operators={
            ConditionOperator.GREATER_THAN,
            ConditionOperator.GREATER_THAN_OR_EQUAL,
        },
        required_parameters=["minimum_quantity"],
        is_runnable=True,
        status=ConditionStatus.RUNNABLE,
        notes="Big executed-order detection engine implemented in ISTS-6.3.",
    ),
    ConditionType.LIQUIDITY_WALL: ConditionRegistrySpec(
        condition_type=ConditionType.LIQUIDITY_WALL,
        required_capability="ORDERBOOK_DEPTH",
        required_market_data_type="ORDERBOOK",
        allowed_operators={
            ConditionOperator.GREATER_THAN,
            ConditionOperator.GREATER_THAN_OR_EQUAL,
        },
        required_parameters=["minimum_volume"],
        is_runnable=True,
        status=ConditionStatus.RUNNABLE,
        notes="Resting liquidity wall detection engine (OB-06) implemented in ISTS-6.3.",
    ),
    ConditionType.PRICE_RANGE: ConditionRegistrySpec(
        condition_type=ConditionType.PRICE_RANGE,
        required_capability="QUOTE_STREAM",
        required_market_data_type="QUOTES",
        allowed_operators={
            ConditionOperator.BETWEEN,
            ConditionOperator.OUTSIDE,
        },
        required_parameters=["min_price", "max_price"],
        is_runnable=True,
        status=ConditionStatus.RUNNABLE,
        notes="Evaluates boundary levels on live quote streams.",
    ),
    ConditionType.PRICE_ABOVE: ConditionRegistrySpec(
        condition_type=ConditionType.PRICE_ABOVE,
        required_capability="QUOTE_STREAM",
        required_market_data_type="QUOTES",
        allowed_operators={
            ConditionOperator.GREATER_THAN,
            ConditionOperator.GREATER_THAN_OR_EQUAL,
        },
        required_parameters=["threshold_price"],
        is_runnable=True,
        status=ConditionStatus.RUNNABLE,
        notes="Evaluates price crossing above threshold.",
    ),
    ConditionType.PRICE_BELOW: ConditionRegistrySpec(
        condition_type=ConditionType.PRICE_BELOW,
        required_capability="QUOTE_STREAM",
        required_market_data_type="QUOTES",
        allowed_operators={
            ConditionOperator.LESS_THAN,
            ConditionOperator.LESS_THAN_OR_EQUAL,
        },
        required_parameters=["threshold_price"],
        is_runnable=True,
        status=ConditionStatus.RUNNABLE,
        notes="Evaluates price crossing below threshold.",
    ),
    ConditionType.SPREAD_THRESHOLD: ConditionRegistrySpec(
        condition_type=ConditionType.SPREAD_THRESHOLD,
        required_capability="QUOTE_STREAM",
        required_market_data_type="QUOTES",
        allowed_operators={
            ConditionOperator.GREATER_THAN,
            ConditionOperator.GREATER_THAN_OR_EQUAL,
            ConditionOperator.LESS_THAN,
            ConditionOperator.LESS_THAN_OR_EQUAL,
        },
        required_parameters=["max_spread_pips"],
        is_runnable=True,
        status=ConditionStatus.RUNNABLE,
        notes="Evaluates quote spread threshold.",
    ),
    ConditionType.QUOTE_CHANGE: ConditionRegistrySpec(
        condition_type=ConditionType.QUOTE_CHANGE,
        required_capability="QUOTE_STREAM",
        required_market_data_type="QUOTES",
        allowed_operators={
            ConditionOperator.PERCENT_CHANGE_GREATER,
            ConditionOperator.GREATER_THAN,
        },
        required_parameters=["change_percent", "window_seconds"],
        is_runnable=True,
        status=ConditionStatus.RUNNABLE,
        notes="Evaluates rolling percentage quote change.",
    ),
}


NUMERIC_PARAMETERS = {
    "threshold_price",
    "min_price",
    "max_price",
    "minimum_quantity",
    "minimum_volume",
    "max_spread_pips",
    "change_percent",
    "window_seconds",
    "price_distance_ticks",
}

SAFE_STRING_REGEX = re.compile(r"^[a-zA-Z0-9_\-\.]{1,64}$")


class ConditionRule(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: ConditionType
    operator: ConditionOperator
    parameters: dict[str, Any]

    @field_validator("parameters")
    @classmethod
    def validate_parameters_dict(cls, v: dict[str, Any]) -> dict[str, Any]:
        if not isinstance(v, dict):
            raise ValueError("Parameters must be a key-value dictionary")
        # Ensure no arbitrary nested expressions or excessive parameters
        if len(v) > 10:
            raise ValueError("Parameters dictionary exceeds maximum 10 keys")
        for key, val in v.items():
            if not isinstance(val, (int, float, str, bool)):
                raise ValueError(f"Parameter '{key}' must be a scalar (number, string, boolean)")
            if key in NUMERIC_PARAMETERS:
                if not isinstance(val, (int, float)) or isinstance(val, bool):
                    raise ValueError(f"Parameter '{key}' must be a numeric value (int or float), got: {type(val).__name__}")
                if val < 0 or val > 1e12:
                    raise ValueError(f"Parameter '{key}' cannot be negative or exceed 1e12")
            elif isinstance(val, str):
                if not SAFE_STRING_REGEX.match(val):
                    raise ValueError(f"Parameter '{key}' contains invalid characters or code injection tokens: '{val}'")
            elif isinstance(val, (int, float)) and not isinstance(val, bool):
                if val < 0 or val > 1e12:
                    raise ValueError(f"Parameter '{key}' cannot be negative or exceed 1e12")
        return v

    @model_validator(mode="after")
    def validate_condition_and_operator(self) -> ConditionRule:
        spec = CONDITION_REGISTRY.get(self.type)
        if not spec:
            raise ValueError(f"Unknown or un-registered condition type: {self.type}")

        if self.operator not in spec.allowed_operators:
            allowed_names = [op.value for op in spec.allowed_operators]
            raise ValueError(
                f"Operator '{self.operator.value}' not allowed for condition '{self.type.value}'. "
                f"Allowed operators: {allowed_names}"
            )

        # Validate required parameters
        if self.type == ConditionType.BIG_TRADE:
            if "minimum_quantity" not in self.parameters and "minimum_notional" not in self.parameters:
                raise ValueError("Missing required parameter 'minimum_quantity' or 'minimum_notional' for condition 'BIG_TRADE'")
        else:
            for param in spec.required_parameters:
                if param not in self.parameters:
                    raise ValueError(f"Missing required parameter '{param}' for condition '{self.type.value}'")

        # Specific range validation
        if self.type == ConditionType.PRICE_RANGE:
            min_p = float(self.parameters["min_price"])
            max_p = float(self.parameters["max_price"])
            if min_p >= max_p:
                raise ValueError(f"PRICE_RANGE min_price ({min_p}) must be strictly less than max_price ({max_p})")

        return self


class EvaluationConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    cooldown_ms: int = Field(default=1000, ge=0, le=3600000)
    notify_on_trigger: bool = True
    max_alerts_per_minute: int = Field(default=60, ge=1, le=600)


class ScannerConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    schema_version: int = Field(default=1, ge=1, le=1)
    id: str = Field(alias="scanner_id")
    name: str = Field(min_length=1, max_length=100)
    description: str = Field(default="", max_length=500)
    provider: ScannerProvider
    product_type: ScannerProductType
    instruments: list[str] = Field(min_length=1, max_length=MAX_INSTRUMENTS)
    conditions: list[ConditionRule] = Field(min_length=1, max_length=MAX_CONDITIONS)
    evaluation_config: EvaluationConfig = Field(default_factory=EvaluationConfig)
    enabled: bool = False
    auto_start: bool = False
    created_at: str = Field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    updated_at: str = Field(default_factory=lambda: datetime.now(timezone.utc).isoformat())

    @field_validator("id")
    @classmethod
    def validate_id_format(cls, v: str) -> str:
        if not ID_REGEX.match(v):
            raise ValueError(
                f"Scanner ID '{v}' must match regex ^[a-zA-Z0-9_\\-]{{1,64}}$ (alphanumeric, underscore, hyphen only)"
            )
        return v

    @field_validator("instruments")
    @classmethod
    def validate_instrument_list(cls, v: list[str]) -> list[str]:
        if not v:
            raise ValueError("Instruments list must contain at least 1 instrument")
        if len(v) > MAX_INSTRUMENTS:
            raise ValueError(f"Instruments list cannot exceed {MAX_INSTRUMENTS} items")
        cleaned = []
        seen = set()
        for item in v:
            sym = str(item).strip().upper()
            if not sym or len(sym) > 32:
                raise ValueError(f"Invalid symbol name: '{item}'")
            if sym not in seen:
                seen.add(sym)
                cleaned.append(sym)
        return cleaned

    @field_validator("conditions")
    @classmethod
    def validate_conditions_bounds(cls, v: list[ConditionRule]) -> list[ConditionRule]:
        if not v:
            raise ValueError("Scanner must have at least 1 condition")
        if len(v) > MAX_CONDITIONS:
            raise ValueError(f"Scanner conditions exceed maximum limit of {MAX_CONDITIONS}")
        return v

    @model_validator(mode="after")
    def validate_provider_compatibility(self) -> ScannerConfig:
        # Validate Provider + ProductType combinations
        if self.provider == ScannerProvider.EXNESS:
            if self.product_type != ScannerProductType.FOREX:
                raise ValueError(f"Exness only supports FOREX product type, got: {self.product_type.value}")
            # Exness Forex is STRICT QUOTE-ONLY: strictly reject BIG_TRADE and LIQUIDITY_WALL
            for c in self.conditions:
                if c.type in (ConditionType.BIG_TRADE, ConditionType.LIQUIDITY_WALL):
                    raise ValueError(
                        f"Exness Official API Forex is strictly QUOTE-ONLY (volumeAvailable=False, volume=None). "
                        f"Condition '{c.type.value}' is strictly rejected."
                    )
        elif self.provider == ScannerProvider.BINANCE:
            if self.product_type not in (ScannerProductType.SPOT, ScannerProductType.FUTURES):
                raise ValueError(f"Binance only supports SPOT and FUTURES, got: {self.product_type.value}")
        elif self.provider == ScannerProvider.COINDCX:
            if self.product_type not in (ScannerProductType.SPOT, ScannerProductType.FUTURES):
                raise ValueError(f"CoinDCX only supports SPOT and FUTURES, got: {self.product_type.value}")

        return self

    def to_canonical_instrument_keys(self) -> list[str]:
        """Convert instrument list to canonical PROVIDER:PRODUCT_TYPE:SYMBOL strings."""
        return [
            f"{self.provider.value}:{self.product_type.value}:{sym}"
            for sym in self.instruments
        ]


PROVIDER_CAPABILITY_REGISTRY: dict[tuple[str, str], dict[str, Any]] = {
    ("EXNESS", "FOREX"): {
        "volumeAvailable": False,
        "volume": None,
        "orderBookDepthAvailable": False,
        "maxDepth": 0,
        "bidAskSpreadAvailable": True,
        "tradeStreamAvailable": False,
        "quoteStreamAvailable": True,
    },
    ("COINDCX", "SPOT"): {
        "volumeAvailable": True,
        "volume": "crypto_quantity",
        "orderBookDepthAvailable": True,
        "maxDepth": 200,
        "bidAskSpreadAvailable": True,
        "tradeStreamAvailable": True,
        "quoteStreamAvailable": True,
    },
    ("COINDCX", "FUTURES"): {
        "volumeAvailable": True,
        "volume": "contracts",
        "orderBookDepthAvailable": True,
        "maxDepth": 50,
        "bidAskSpreadAvailable": True,
        "tradeStreamAvailable": True,
        "quoteStreamAvailable": True,
    },
    ("BINANCE", "SPOT"): {
        "volumeAvailable": True,
        "volume": "crypto_quantity",
        "orderBookDepthAvailable": True,
        "maxDepth": 500,
        "bidAskSpreadAvailable": True,
        "tradeStreamAvailable": True,
        "quoteStreamAvailable": True,
    },
    ("BINANCE", "FUTURES"): {
        "volumeAvailable": True,
        "volume": "contracts_or_notional",
        "orderBookDepthAvailable": True,
        "maxDepth": 500,
        "bidAskSpreadAvailable": True,
        "tradeStreamAvailable": True,
        "quoteStreamAvailable": True,
    },
}


def validate_scanner_capability(config: ScannerConfig) -> tuple[bool, str | None, ConditionStatus]:
    """Validate scanner configuration against the 5-provider capability registry.
    
    Returns:
        (is_valid, error_or_warning_message, overall_status)
    """
    # Exness capability check
    if config.provider == ScannerProvider.EXNESS:
        for c in config.conditions:
            if c.type in (ConditionType.BIG_TRADE, ConditionType.LIQUIDITY_WALL):
                return (
                    False,
                    f"Exness Forex is strict quote-only: condition '{c.type.value}' is not supported",
                    ConditionStatus.NOT_SUPPORTED,
                )

    # Check for conditions whose detection engines are not yet implemented in ISTS-6.2
    has_pending = False
    for c in config.conditions:
        spec = CONDITION_REGISTRY.get(c.type)
        if spec and spec.status == ConditionStatus.PENDING_ENGINE:
            has_pending = True

    if has_pending:
        return (
            True,
            "Condition engine is pending implementation (ISTS-6.3 detection algorithms). Configuration is valid but not currently runnable.",
            ConditionStatus.PENDING_ENGINE,
        )

    return (True, None, ConditionStatus.RUNNABLE)
