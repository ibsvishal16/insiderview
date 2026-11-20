"""Regression tests for bounded retention of historical market candles."""

from __future__ import annotations

from pathlib import Path

import pytest
from pydantic import ValidationError

from app.config import BackendSettings
from app.db import CandleInput, DatabaseManager


def test_candle_retention_setting_has_bounded_default_and_override() -> None:
    assert BackendSettings().candle_retention_days == 90
    assert BackendSettings(candle_retention_days=30).candle_retention_days == 30
    with pytest.raises(ValidationError):
        BackendSettings(candle_retention_days=0)
    with pytest.raises(ValidationError):
        BackendSettings(candle_retention_days=3651)


@pytest.mark.asyncio
async def test_candle_retention_deletes_only_rows_strictly_before_cutoff(tmp_path: Path) -> None:
    db = DatabaseManager(tmp_path / "market.sqlite3")
    await db.initialize()
    now_ms = 1_800_000_000_000
    retention_days = 90
    cutoff_ms = now_ms - retention_days * 86_400_000

    try:
        await db.connection.execute(
            """
            INSERT OR IGNORE INTO instruments
                (id, symbol, display_name, asset_category, base_currency, quote_currency,
                 data_provider, product_type, pip_size, price_precision, created_at)
            VALUES
                ('TEST:SPOT:BTCUSD', 'BTCUSD', 'Test Bitcoin', 'CRYPTO', 'BTC', 'USD',
                 'TEST', 'SPOT', 0.01, 2, '2026-11-20T00:00:00Z')
            """
        )
        await db.connection.commit()
        instrument_id = "TEST:SPOT:BTCUSD"
        rows = [
            CandleInput(
                symbol=instrument_id,
                timeframe="1m",
                open_time_ms=open_time_ms,
                open=100,
                high=101,
                low=99,
                close=100,
                volume=1,
                source="RETENTION_TEST",
            )
            for open_time_ms in (cutoff_ms - 1, cutoff_ms, cutoff_ms + 1)
        ]
        assert await db.insert_candles_batch(rows) == 3

        result = await db.prune_candle_retention(retention_days=retention_days, now_ms=now_ms)

        cursor = await db.connection.execute(
            "SELECT open_time_ms FROM candles WHERE instrument_id = ? ORDER BY open_time_ms",
            (instrument_id,),
        )
        retained = [int(row[0]) for row in await cursor.fetchall()]
        await cursor.close()

        assert result["cutoffMs"] == cutoff_ms
        assert result["prunedCandles"] == 1
        assert retained == [cutoff_ms, cutoff_ms + 1]
    finally:
        await db.close()
