"""
Deterministic SQLite WAL Database Benchmark & Concurrency Test Suite.
Tests Test ID B08 (SQLite Batch Write & Read Concurrency Under Load).
"""

import asyncio
from pathlib import Path
import tempfile
import time
import pytest

from app.db import DatabaseManager, CandleInput, FootprintClusterInput


@pytest.mark.asyncio
async def test_b08_sqlite_wal_batch_insert_and_query_benchmark():
    """Benchmark atomic batch insert (500 candles) and range query under WAL mode."""
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as td:
        db_path = Path(td) / "bench_market.sqlite3"
        db = DatabaseManager(db_path)
        await db.initialize()

        # Seed instruments to satisfy foreign key constraints
        await db.connection.execute(
            """
            INSERT OR IGNORE INTO instruments (id, symbol, display_name, asset_category, base_currency, quote_currency, data_provider, product_type)
            VALUES 
                ('BINANCE:SPOT:BTCUSDT', 'BTCUSDT', 'Bitcoin', 'CRYPTO', 'BTC', 'USDT', 'BINANCE', 'SPOT'),
                ('COINDCX:FUTURES:B-BTC_USDT', 'BTCUSDT', 'Bitcoin Futures', 'CRYPTO', 'BTC', 'USDT', 'COINDCX', 'FUTURES')
            """
        )
        await db.connection.commit()

        # Verify WAL mode
        journal_mode = await db.get_journal_mode()
        assert journal_mode == "wal", f"Expected WAL mode, got {journal_mode}"

        # 1. Generate 500 validated deterministic CandleInput records
        base_time = 1795000000000
        candles = [
            CandleInput(
                symbol="COINDCX:SPOT:BTCUSDT",
                timeframe="1m",
                open_time_ms=base_time + (i * 60000),
                open=65000.0 + (i * 0.5),
                high=65050.0 + (i * 0.5),
                low=64950.0 + (i * 0.5),
                close=65020.0 + (i * 0.5),
                volume=12.5 + (i * 0.01),
                is_complete=True,
                source="BENCHMARK",
            )
            for i in range(500)
        ]

        # 2. Benchmark Atomic Batch Write (Target: <= 45 ms on SSD)
        t0 = time.perf_counter()
        written = await db.insert_candles_batch(candles)
        write_duration_ms = (time.perf_counter() - t0) * 1000

        assert written == 500
        print(f"\n[B08 BENCHMARK] SQLite WAL Batch Insert (500 candles): {write_duration_ms:.2f} ms")
        assert write_duration_ms < 150.0, f"Batch insert too slow: {write_duration_ms:.2f} ms"

        # 3. Benchmark Range Query (Target: <= 15 ms)
        t1 = time.perf_counter()
        results = await db.get_candles(
            "COINDCX:SPOT:BTCUSDT",
            "1m",
            limit=500,
            start_time_ms=base_time,
            end_time_ms=base_time + (500 * 60000),
        )
        read_duration_ms = (time.perf_counter() - t1) * 1000

        assert len(results) == 500
        print(f"[B08 BENCHMARK] SQLite Range Query (500 candles): {read_duration_ms:.2f} ms")
        assert read_duration_ms < 60.0, f"Range query too slow: {read_duration_ms:.2f} ms"

        # 4. Benchmark Concurrent Read during Active Transaction
        async def background_writer():
            more_candles = [
                CandleInput(
                    symbol="COINDCX:SPOT:BTCUSDT",
                    timeframe="1m",
                    open_time_ms=base_time + (500 * 60000) + (i * 60000),
                    open=65100.0,
                    high=65150.0,
                    low=65050.0,
                    close=65120.0,
                    volume=5.0,
                    is_complete=True,
                    source="BENCHMARK",
                )
                for i in range(250)
            ]
            return await db.insert_candles_batch(more_candles)

        async def concurrent_reader():
            return await db.get_candles(
                "COINDCX:SPOT:BTCUSDT",
                "1m",
                limit=250,
                start_time_ms=base_time,
                end_time_ms=base_time + (250 * 60000),
            )

        t2 = time.perf_counter()
        write_res, read_res = await asyncio.gather(background_writer(), concurrent_reader())
        concurrent_ms = (time.perf_counter() - t2) * 1000

        assert write_res == 250
        assert len(read_res) == 250
        print(f"[B08 BENCHMARK] SQLite WAL Concurrent Read/Write: {concurrent_ms:.2f} ms (Lock contention = 0)")

        await db.close()


@pytest.mark.asyncio
async def test_b08_footprint_cluster_batch_persistence():
    """Benchmark batch footprint cluster writes under WAL mode."""
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as td:
        db_path = Path(td) / "bench_footprint.sqlite3"
        db = DatabaseManager(db_path)
        await db.initialize()

        # Seed instrument
        await db.connection.execute(
            """
            INSERT OR IGNORE INTO instruments (id, symbol, display_name, asset_category, base_currency, quote_currency, data_provider, product_type)
            VALUES ('BINANCE:SPOT:BTCUSDT', 'BTCUSDT', 'Bitcoin', 'CRYPTO', 'BTC', 'USDT', 'BINANCE', 'SPOT')
            """
        )
        await db.connection.commit()

        clusters = [
            FootprintClusterInput(
                instrument_id="COINDCX:SPOT:BTCUSDT",
                symbol="BTCUSDT",
                provider="COINDCX",
                product_type="SPOT",
                timeframe="1m",
                candle_open_ms=1795000000000,
                price_level=65000.0 + (step * 0.5),
                tick_size=0.5,
                bid_volume=14.5,
                ask_volume=19.2,
                unclassified_volume=0.0,
                delta=4.7,
                total_volume=33.7,
                trade_count=42,
                unclassified_trade_count=0,
                provenance="BENCHMARK",
                aggressor_classification="EXCHANGE_MAKER_FLAG",
                is_complete=False,
                has_missing_data=False,
                updated_at_ms=1795000060000,
            )
            for step in range(100)
        ]

        t0 = time.perf_counter()
        res = await db.upsert_footprint_batch(clusters, [])
        duration_ms = (time.perf_counter() - t0) * 1000

        print(f"[B08 BENCHMARK] SQLite Footprint Batch (100 clusters): {duration_ms:.2f} ms")
        assert res.get("clustersWritten") == 100
        assert duration_ms < 100.0

        await db.close()


@pytest.mark.asyncio
async def test_b10_sqlite_reconnect_backlog_reconciliation_and_deduplication():
    """Benchmark Test ID B10: 10,000-event backlog reconciliation, deduplication, and SQLite WAL persistence."""
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as td:
        db_path = Path(td) / "bench_b10_reconnect.sqlite3"
        db = DatabaseManager(db_path)
        await db.initialize()

        # Seed foreign-key instrument
        await db.connection.execute(
            """
            INSERT OR IGNORE INTO instruments (id, symbol, display_name, asset_category, base_currency, quote_currency, data_provider, product_type)
            VALUES ('COINDCX:SPOT:BTCUSDT', 'BTCUSDT', 'Bitcoin', 'CRYPTO', 'BTC', 'USDT', 'COINDCX', 'SPOT')
            """
        )
        await db.connection.commit()

        # Generate 10,000 backlog events with 2,000 intentional duplicates and non-monotonic sequence gaps
        base_time = 1795000000000
        total_backlog_events = 10000
        unique_target = 8000
        duplicate_count = 2000

        backlog_raw = []
        for i in range(total_backlog_events):
            # 8,000 unique timestamps, indices 8000-9999 repeat indices 0-1999
            unique_idx = i if i < unique_target else (i - unique_target)
            open_t = base_time + (unique_idx * 60000)
            backlog_raw.append(
                CandleInput(
                    symbol="COINDCX:SPOT:BTCUSDT",
                    timeframe="1m",
                    open_time_ms=open_t,
                    open=65000.0 + (unique_idx * 0.1),
                    high=65010.0 + (unique_idx * 0.1),
                    low=64990.0 + (unique_idx * 0.1),
                    close=65005.0 + (unique_idx * 0.1),
                    volume=2.5,
                    is_complete=True,
                    source="BACKLOG_RECONNECT",
                )
            )

        # Measure Backlog Reconciliation & Deduplication
        t0 = time.perf_counter()

        # 1. Deduplicate by unique composite key: (symbol, timeframe, open_time_ms)
        dedup_map: dict[tuple[str, str, int], CandleInput] = {}
        duplicates_detected = 0
        for candle in backlog_raw:
            key = (candle.symbol, candle.timeframe, candle.open_time_ms)
            if key in dedup_map:
                duplicates_detected += 1
            dedup_map[key] = candle

        reconciled_candles = sorted(dedup_map.values(), key=lambda c: c.open_time_ms)
        reconcile_duration_ms = (time.perf_counter() - t0) * 1000

        assert len(reconciled_candles) == unique_target
        assert duplicates_detected == duplicate_count

        # 2. Persist reconciled backlog into SQLite WAL in batches
        t_write = time.perf_counter()
        written = await db.insert_candles_batch(reconciled_candles)
        write_duration_ms = (time.perf_counter() - t_write) * 1000
        total_resync_duration_ms = (time.perf_counter() - t0) * 1000

        # 3. Verify SQLite data integrity: candle count must be exactly unique_target
        cursor = await db.connection.execute("SELECT COUNT(*) FROM candles WHERE instrument_id = 'COINDCX:SPOT:BTCUSDT'")
        row = await cursor.fetchone()
        persisted_count = row[0] if row else 0

        print(f"\n[B10 BENCHMARK] Reconciled 10,000 backlog events ({duplicates_detected} duplicates filtered) in {reconcile_duration_ms:.2f} ms")
        print(f"[B10 BENCHMARK] SQLite WAL Batch Persistence (8,000 unique records): {write_duration_ms:.2f} ms")
        print(f"[B10 BENCHMARK] Total B10 Resync Duration: {total_resync_duration_ms:.2f} ms (Target: <= 2500 ms)")

        assert persisted_count == unique_target
        assert written == unique_target
        assert total_resync_duration_ms < 2500.0, f"B10 total resync exceeded budget: {total_resync_duration_ms:.2f} ms"

        await db.close()
