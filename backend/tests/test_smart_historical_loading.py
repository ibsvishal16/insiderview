from __future__ import annotations

import time
from pathlib import Path
from unittest.mock import AsyncMock

import pytest

from app.db import CandleInput, DatabaseManager
from app.market_data import BoundedMarketCache, MarketDataService


@pytest.mark.asyncio
async def test_sqlite_cursor_pagination_and_footprint_status_index(tmp_path: Path) -> None:
    db = DatabaseManager(tmp_path / "hist_test.sqlite3")
    await db.initialize()
    try:
        base_ms = 1_794_000_000_000
        batch = [
            CandleInput(
                symbol="COINDCX:SPOT:BTCUSDT",
                timeframe="1m",
                open_time_ms=base_ms + i * 60_000,
                open=70000.0 + i,
                high=70010.0 + i,
                low=69990.0 + i,
                close=70005.0 + i,
                volume=1.5 + (i % 5),
                is_complete=True,
                source="TEST_SEED",
            )
            for i in range(2500)
        ]
        inserted = await db.insert_candles_batch(batch)
        assert inserted == 2500

        # Tail 350 candles
        tail = await db.get_candles("COINDCX:SPOT:BTCUSDT", "1m", limit=350)
        assert len(tail) == 350
        assert tail[0]["openTimeMs"] == base_ms + 2150 * 60_000
        assert tail[-1]["openTimeMs"] == base_ms + 2499 * 60_000
        assert await db.has_candles_before("COINDCX:SPOT:BTCUSDT", "1m", tail[0]["openTimeMs"])

        # Paginate backward 300 candles at a time
        page1 = await db.get_candles(
            "COINDCX:SPOT:BTCUSDT",
            "1m",
            limit=300,
            end_time_ms=tail[0]["openTimeMs"] - 1,
        )
        assert len(page1) == 300
        assert page1[-1]["openTimeMs"] == tail[0]["openTimeMs"] - 60_000
        assert page1[0]["openTimeMs"] == base_ms + 1850 * 60_000

        # Verify query plan uses idx_candles_inst_tf_time (no full-table scan)
        async with db.connection.execute(
            "EXPLAIN QUERY PLAN SELECT * FROM candles WHERE instrument_id=? AND timeframe=? AND open_time_ms<=? ORDER BY open_time_ms DESC LIMIT 300",
            ("COINDCX:SPOT:BTCUSDT", "1m", tail[0]["openTimeMs"] - 1),
        ) as cur:
            plan_rows = await cur.fetchall()
        plan_text = " ".join(str(tuple(r)) for r in plan_rows)
        assert "idx_candles_inst_tf_time" in plan_text
    finally:
        await db.close()


@pytest.mark.asyncio
async def test_market_service_paginates_sqlite_before_rest_and_preserves_tail_cache(
    tmp_path: Path,
) -> None:
    db = DatabaseManager(tmp_path / "hist_service.sqlite3")
    await db.initialize()
    try:
        now_min = (int(time.time()) // 60) * 60_000
        start_ms = now_min - 999 * 60_000
        candles = [
            CandleInput(
                symbol="COINDCX:SPOT:ETHUSDT",
                timeframe="1m",
                open_time_ms=start_ms + i * 60_000,
                open=3000.0,
                high=3050.0,
                low=2950.0,
                close=3010.0,
                volume=2.0,
                is_complete=True,
                source="TEST_SEED",
            )
            for i in range(1000)
        ]
        await db.insert_candles_batch(candles)

        cache = BoundedMarketCache()
        svc = MarketDataService()
        svc.candle_coordinator.retrieve_candles = AsyncMock(return_value=([], [], None))

        # 1. Initial tail load (350)
        tail_resp = await svc.get_or_backfill_candles(
            db=db,
            cache=cache,
            identifier="COINDCX:SPOT:ETHUSDT",
            timeframe="1m",
            limit=350,
            auto_backfill=True,
        )
        assert tail_resp["count"] == 350
        assert tail_resp["hasMoreBefore"] is True
        assert svc.candle_coordinator.retrieve_candles.await_count == 0

        # 2. Backward pagination from SQLite (300) — must NOT hit REST or overwrite tail cache
        oldest_tail = tail_resp["candles"][0]["openTimeMs"]
        page_resp = await svc.get_or_backfill_candles(
            db=db,
            cache=cache,
            identifier="COINDCX:SPOT:ETHUSDT",
            timeframe="1m",
            limit=300,
            end_time_ms=oldest_tail - 1,
            auto_backfill=True,
        )
        assert page_resp["count"] == 300
        assert page_resp["candles"][-1]["openTimeMs"] < oldest_tail
        assert page_resp["hasMoreBefore"] is True
        assert svc.candle_coordinator.retrieve_candles.await_count == 0

        # Tail cache must still hold the newest candle (not overwritten by old page)
        cached_tail = cache.get_series("COINDCX:SPOT:ETHUSDT", "1m")
        assert cached_tail[-1]["openTimeMs"] == tail_resp["candles"][-1]["openTimeMs"]
    finally:
        await db.close()
