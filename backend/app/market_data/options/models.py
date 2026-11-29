"""Options Chain Domain Models and Schemas."""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum
from typing import Any, Literal


class OptionSide(str, Enum):
    CALL = "CALL"
    PUT = "PUT"


class OptionStatus(str, Enum):
    LIVE = "LIVE"
    DELAYED = "DELAYED"
    STALE = "STALE"
    UNKNOWN_FRESHNESS = "UNKNOWN_FRESHNESS"
    PARTIAL = "PARTIAL"
    UNAVAILABLE = "UNAVAILABLE"
    INVALID = "INVALID"
    MODELLED = "MODELLED"


class CoverageStatus(str, Enum):
    FULL = "FULL"
    PARTIAL = "PARTIAL"
    UNAVAILABLE = "UNAVAILABLE"


class DataProvenance(str, Enum):
    EXCHANGE_REAL = "EXCHANGE_REAL"
    UNAVAILABLE = "UNAVAILABLE"
    SYNTHETIC_MODEL = "SYNTHETIC_MODEL"


@dataclass
class OptionContract:
    symbol: str
    strike: float
    side: OptionSide
    expiry: str
    expiry_timestamp_ms: int
    dte: float
    open_interest: float
    volume: float = 0.0
    bid: float | None = None
    ask: float | None = None
    mark_price: float | None = None
    iv: float | None = None  # percentage (e.g. 55.4) or fraction
    delta: float | None = None
    gamma: float | None = None
    theta: float | None = None
    vega: float | None = None
    multiplier: float = 1.0
    oi_change: float = 0.0
    oi_change_pct: float | None = None
    is_itm: bool | None = None

    def to_dict(self) -> dict[str, Any]:
        mid = (
            round((self.bid + self.ask) / 2.0, 4)
            if self.bid and self.bid > 0 and self.ask and self.ask > 0
            else 0.0
        )
        ltp_val = self.mark_price if (self.mark_price is not None and self.mark_price > 0) else mid
        payload: dict[str, Any] = {
            "symbol": self.symbol,
            "strike": self.strike,
            "side": self.side.value,
            "expiry": self.expiry,
            "expiryDateFormatted": self.expiry,
            "dte": round(self.dte, 1),
            "ltp": ltp_val,
            "bid": self.bid or 0.0,
            "ask": self.ask or 0.0,
            "iv": round(self.iv, 2) if self.iv is not None else 0.0,
            "delta": round(self.delta, 4) if self.delta is not None else 0.0,
            "gamma": round(self.gamma, 6) if self.gamma is not None else 0.0,
            "theta": round(self.theta, 2) if self.theta is not None else 0.0,
            "vega": round(self.vega, 2) if self.vega is not None else 0.0,
            "oi": round(self.open_interest, 2),
            "oiChange": round(self.oi_change, 2),
            "oiChangePct": round(self.oi_change_pct, 2) if self.oi_change_pct is not None else 0.0,
            "volume": round(self.volume, 2),
        }
        if self.is_itm is not None:
            payload["isItm"] = self.is_itm
        return payload


@dataclass
class StrikeRow:
    strike: float
    is_atm: bool
    distance_from_spot_pct: float
    call: OptionContract
    put: OptionContract
    net_oi: float = 0.0
    net_gex_usd: float = 0.0

    def to_dict(self) -> dict[str, Any]:
        return {
            "strike": self.strike,
            "isAtm": self.is_atm,
            "distanceFromSpotPct": round(self.distance_from_spot_pct, 2),
            "call": self.call.to_dict(),
            "put": self.put.to_dict(),
            "netOi": round(self.net_oi, 2),
            "netGexUsd": round(self.net_gex_usd, 2),
        }


@dataclass
class NormalizedOptionsChain:
    underlying: str
    provider: str
    exchange: str
    spot_price: float
    spot_change_24h_pct: float
    status: OptionStatus
    status_reason: str | None
    coverage_status: CoverageStatus
    selected_expiry: str | None
    available_expiries: list[str] = field(default_factory=list)
    available_expiries_meta: list[dict[str, Any]] = field(default_factory=list)
    strikes: list[StrikeRow] = field(default_factory=list)
    total_call_oi: float = 0.0
    total_put_oi: float = 0.0
    pcr_ratio: float = 0.0
    max_pain_strike: float | None = None
    gamma_flip_strike: float | None = None
    call_gamma_wall_strike: float | None = None
    put_gamma_wall_strike: float | None = None
    net_gex_usd: float = 0.0
    contract_multiplier: float = 1.0
    quote_currency: str = "USD"
    source: str = "REAL_EXCHANGE_FEED"
    data_provenance: DataProvenance = DataProvenance.EXCHANGE_REAL
    updated_at_ms: int = 0
    is_stale: bool = False

    # Granular data freshness & methodology statuses (OC-02 requirements)
    price_status: OptionStatus = OptionStatus.UNKNOWN_FRESHNESS
    iv_status: OptionStatus = OptionStatus.UNKNOWN_FRESHNESS
    oi_status: OptionStatus = OptionStatus.LIVE
    gex_status: OptionStatus = OptionStatus.MODELLED
    oi_freshness_policy: str = "Exchange publishes real-time ticker-level Open Interest."
    oi_delay_hours: float | None = 0.0
    provider_timestamp_ms: int | None = None
    observation_time_status: str = "UNKNOWN"
    gex_methodology: dict[str, Any] = field(default_factory=dict)
    estimated_gamma_flip_strike: float | None = None
    call_gex_wall_strike: float | None = None
    put_gex_wall_strike: float | None = None

    def __post_init__(self) -> None:
        if self.estimated_gamma_flip_strike is None and self.gamma_flip_strike is not None:
            self.estimated_gamma_flip_strike = self.gamma_flip_strike
        elif self.gamma_flip_strike is None and self.estimated_gamma_flip_strike is not None:
            self.gamma_flip_strike = self.estimated_gamma_flip_strike

        if self.call_gex_wall_strike is None and self.call_gamma_wall_strike is not None:
            self.call_gex_wall_strike = self.call_gamma_wall_strike
        elif self.call_gamma_wall_strike is None and self.call_gex_wall_strike is not None:
            self.call_gamma_wall_strike = self.call_gex_wall_strike

        if self.put_gex_wall_strike is None and self.put_gamma_wall_strike is not None:
            self.put_gex_wall_strike = self.put_gamma_wall_strike
        elif self.put_gamma_wall_strike is None and self.put_gex_wall_strike is not None:
            self.put_gamma_wall_strike = self.put_gex_wall_strike

    def to_dict(self) -> dict[str, Any]:
        return {
            "underlying": self.underlying,
            "provider": self.provider,
            "exchange": self.exchange,
            "spotPrice": self.spot_price,
            "spotChange24hPct": round(self.spot_change_24h_pct, 2),
            "status": self.status.value,
            "statusReason": self.status_reason,
            "coverageStatus": self.coverage_status.value,
            "selectedExpiry": self.selected_expiry,
            "availableExpiries": self.available_expiries,
            "availableExpiriesMeta": self.available_expiries_meta,
            "strikes": [s.to_dict() for s in self.strikes],
            "totalCallOi": round(self.total_call_oi, 2),
            "totalPutOi": round(self.total_put_oi, 2),
            "pcrRatio": round(self.pcr_ratio, 3),
            "maxPainStrike": self.max_pain_strike,
            "gammaFlipStrike": self.gamma_flip_strike,
            "estimatedGammaFlipStrike": self.estimated_gamma_flip_strike,
            "callGammaWallStrike": self.call_gamma_wall_strike,
            "callGexWallStrike": self.call_gex_wall_strike,
            "putGammaWallStrike": self.put_gamma_wall_strike,
            "putGexWallStrike": self.put_gex_wall_strike,
            "netGexUsd": round(self.net_gex_usd, 2),
            "contractMultiplier": self.contract_multiplier,
            "quoteCurrency": self.quote_currency,
            "source": self.source,
            "dataProvenance": self.data_provenance.value,
            "updatedAtMs": self.updated_at_ms,
            "isStale": self.is_stale,
            # OC-02 granular field statuses
            "priceStatus": self.price_status.value,
            "ivStatus": self.iv_status.value,
            "oiStatus": self.oi_status.value,
            "gexStatus": self.gex_status.value,
            "oiFreshnessPolicy": self.oi_freshness_policy,
            "oiDelayHours": self.oi_delay_hours,
            "providerTimestampMs": self.provider_timestamp_ms,
            "observationTimeStatus": self.observation_time_status,
            "gexMethodology": self.gex_methodology,
        }
