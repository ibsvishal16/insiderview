"""Unsupported Instrument Options Adapter.

Used when an underlying or provider does not have a real exchange options chain
(such as Exness Forex, Commodities, or CFDs).
Strictly produces an UNAVAILABLE chain with zero fabricated strikes or levels.
"""

from __future__ import annotations

import time
from app.market_data.options.adapters.base import BaseOptionsAdapter
from app.market_data.options.models import (
    CoverageStatus,
    DataProvenance,
    NormalizedOptionsChain,
    OptionStatus,
)


class UnsupportedOptionsAdapter(BaseOptionsAdapter):
    """Adapter for instruments without genuine exchange options chains."""

    def __init__(self, reason: str = "Options chain unavailable for this underlying from the configured provider."):
        self.reason = reason

    async def fetch_chain(
        self,
        underlying: str,
        expiry: str | None = None,
        spot_price: float | None = None,
    ) -> NormalizedOptionsChain:
        now_ms = int(time.time() * 1000)
        return NormalizedOptionsChain(
            underlying=underlying,
            provider="UNSUPPORTED",
            exchange="NONE",
            spot_price=spot_price or 0.0,
            spot_change_24h_pct=0.0,
            status=OptionStatus.UNAVAILABLE,
            status_reason=self.reason,
            coverage_status=CoverageStatus.UNAVAILABLE,
            selected_expiry=None,
            available_expiries=[],
            available_expiries_meta=[],
            strikes=[],
            total_call_oi=0.0,
            total_put_oi=0.0,
            pcr_ratio=0.0,
            max_pain_strike=None,
            gamma_flip_strike=None,
            call_gamma_wall_strike=None,
            put_gamma_wall_strike=None,
            net_gex_usd=0.0,
            contract_multiplier=1.0,
            source="NONE",
            data_provenance=DataProvenance.UNAVAILABLE,
            updated_at_ms=now_ms,
            is_stale=False,
            price_status=OptionStatus.UNAVAILABLE,
            iv_status=OptionStatus.UNAVAILABLE,
            oi_status=OptionStatus.UNAVAILABLE,
            gex_status=OptionStatus.UNAVAILABLE,
            oi_freshness_policy="No options chain exists for this instrument.",
            oi_delay_hours=None,
            provider_timestamp_ms=None,
            observation_time_status="UNAVAILABLE",
            gex_methodology={},
        )
