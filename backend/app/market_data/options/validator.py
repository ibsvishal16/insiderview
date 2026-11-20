"""Validation and Quality Assurance for Options Chain Ingestion."""

from __future__ import annotations

import time
from app.market_data.options.models import (
    CoverageStatus,
    OptionContract,
    OptionSide,
    OptionStatus,
    StrikeRow,
)


def validate_contract(c: OptionContract) -> bool:
    """Strictly validates a single options contract.

    Rejects negative OI, non-positive strike, missing symbol, or invalid DTE.
    """
    if not c.symbol or not isinstance(c.symbol, str):
        return False
    if c.strike is None or not (c.strike > 0):
        return False
    if c.side not in (OptionSide.CALL, OptionSide.PUT):
        return False
    if not c.expiry or not isinstance(c.expiry, str):
        return False
    if c.open_interest is None or c.open_interest < 0:
        return False
    if c.volume is not None and c.volume < 0:
        return False
    if c.dte is not None and c.dte < 0:
        return False
    return True


def deduplicate_contracts(contracts: list[OptionContract]) -> list[OptionContract]:
    """Deduplicates contracts by symbol, retaining the latest or valid entry."""
    seen: dict[str, OptionContract] = {}
    for c in contracts:
        if not validate_contract(c):
            continue
        key = f"{c.symbol.upper()}:{c.side.value}"
        seen[key] = c
    return list(seen.values())


def evaluate_chain_freshness(timestamp_ms: int | None, max_age_sec: float = 300.0) -> tuple[bool, OptionStatus]:
    """Checks whether real options data is within the fresh time window.

    If timestamp is missing, zero, or unverified, freshness cannot be confirmed -> UNKNOWN_FRESHNESS.
    If data is older than max_age_sec, it is classified as STALE.
    Otherwise LIVE.
    """
    if timestamp_ms is None or timestamp_ms <= 0:
        return False, OptionStatus.UNKNOWN_FRESHNESS

    now_ms = int(time.time() * 1000)
    age_sec = (now_ms - timestamp_ms) / 1000.0
    if age_sec < 0:
        # Clock skew
        return False, OptionStatus.LIVE
    if age_sec > max_age_sec:
        return True, OptionStatus.STALE  # Stale: genuine data but too old
    return False, OptionStatus.LIVE


def determine_coverage_status(strikes: list[StrikeRow], requested_scope_count: int) -> CoverageStatus:
    """Assesses whether the strike chain provides full or partial depth coverage."""
    if not strikes:
        return CoverageStatus.UNAVAILABLE
    # If fewer than 5 strikes or many contracts have 0 OI, mark partial
    strikes_with_oi = [s for s in strikes if s.call.open_interest > 0 or s.put.open_interest > 0]
    if len(strikes_with_oi) < 5 or len(strikes) < requested_scope_count * 0.5:
        return CoverageStatus.PARTIAL
    return CoverageStatus.FULL
