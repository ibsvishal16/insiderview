"""Unit and Regression Test Suite for Exness Forex, Stock, and Index Catalog."""

from __future__ import annotations

from pathlib import Path
import pytest

from app.db import DatabaseManager
from app.market_data.exness import (
    ALL_EXNESS_INSTRUMENTS,
    EXNESS_FOREX_INSTRUMENTS,
    EXNESS_INDEX_INSTRUMENTS,
    EXNESS_STOCK_INSTRUMENTS,
    ExnessDataNormalizer,
)


def test_exness_catalog_counts() -> None:
    """Verify catalog specifications have exact counts (Forex only; Stock/Index pruned)."""
    assert len(EXNESS_FOREX_INSTRUMENTS) == 32
    assert len(EXNESS_STOCK_INSTRUMENTS) == 0
    assert len(EXNESS_INDEX_INSTRUMENTS) == 0
    assert len(ALL_EXNESS_INSTRUMENTS) == 32


def test_exness_normalizer_categories() -> None:
    """Verify symbol normalization and composite ID creation."""
    assert ExnessDataNormalizer.to_composite_id("EURUSD") == "EXNESS:FOREX:EURUSD"
    assert ExnessDataNormalizer.to_composite_id("GBPUSD") == "EXNESS:FOREX:GBPUSD"
    assert ExnessDataNormalizer.to_composite_id("USDJPY") == "EXNESS:FOREX:USDJPY"
    assert ExnessDataNormalizer.to_composite_id("EXNESS:FOREX:EURUSD") == "EXNESS:FOREX:EURUSD"


@pytest.mark.asyncio
async def test_exness_catalog_db_sync_and_filter(tmp_path: Path) -> None:
    """Verify DatabaseManager.sync_exness_catalog syncs Forex instruments and purges Stock/Index."""
    db_file = tmp_path / "test_market.sqlite3"
    db = DatabaseManager(db_file)
    await db.initialize()
    try:
        # Initial Phase 1 count is 35 (20 Forex + 15 Crypto)
        initial_count = await db.get_instrument_count()
        assert initial_count == 35

        # Sync full Exness catalog (32 Forex)
        sync_result = await db.sync_exness_catalog()
        assert sync_result["forexCount"] == 32
        assert sync_result["stockCount"] == 0
        assert sync_result["indexCount"] == 0
        assert sync_result["totalSynced"] == 32

        # List filtered by category
        forex = await db.list_instruments(provider="EXNESS_API", category="FOREX")
        stocks = await db.list_instruments(provider="EXNESS_API", category="STOCK")
        indices = await db.list_instruments(provider="EXNESS_API", category="INDEX")

        assert len(forex) == 32
        assert len(stocks) == 0
        assert len(indices) == 0

        # Check sample symbols
        forex_syms = {x["symbol"] for x in forex}
        assert "EURUSD" in forex_syms
        assert "AUDCHF" in forex_syms
        assert "USOIL" in forex_syms
        assert "BTCUSD" in forex_syms

    finally:
        await db.close()
