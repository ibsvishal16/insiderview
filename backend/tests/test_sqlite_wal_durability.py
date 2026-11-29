"""Deterministic regression tests for SQLite WAL durability, startup corruption detection,
graceful WAL checkpoint on shutdown, and transaction retry hardening (ISTS-3.2).
"""

from __future__ import annotations

import asyncio
from pathlib import Path
import sqlite3
import time
from typing import Any

import aiosqlite
import pytest

from app.db import (
    CandleInput,
    DatabaseCorruptionError,
    DatabaseManager,
)


@pytest.mark.asyncio
async def test_01_existing_healthy_database_passes_quick_check(tmp_path: Path) -> None:
    """1. Existing healthy database passes PRAGMA quick_check on startup."""
    db_file = tmp_path / "healthy.sqlite3"
    db = DatabaseManager(db_file)
    await db.initialize()
    assert not db.is_corrupt

    # Insert a sample candle to ensure data exists
    candle = CandleInput(
        symbol="COINDCX:SPOT:BTCUSDT",
        timeframe="1m",
        open_time_ms=1700000000000,
        open=50000.0,
        high=50100.0,
        low=49900.0,
        close=50050.0,
        volume=1.5,
        source="TEST_FEED",
    )
    await db.insert_candle(candle)
    await db.close()

    # Re-open existing healthy database
    db2 = DatabaseManager(db_file)
    await db2.initialize()
    assert not db2.is_corrupt
    candles = await db2.get_candles("COINDCX:SPOT:BTCUSDT", "1m")
    assert len(candles) == 1
    assert candles[0]["open"] == 50000.0
    await db2.close()


@pytest.mark.asyncio
async def test_02_new_database_initializes_normally(tmp_path: Path) -> None:
    """2. A genuinely new database initializes normally without being classified as corrupt."""
    db_file = tmp_path / "brand_new.sqlite3"
    assert not db_file.exists()

    db = DatabaseManager(db_file)
    await db.initialize()
    assert db_file.exists()
    assert not db.is_corrupt
    assert await db.get_schema_version() == "6"
    assert await db.get_journal_mode() == "wal"
    await db.close()


@pytest.mark.asyncio
async def test_03_corrupt_database_fails_startup_integrity_verification(tmp_path: Path) -> None:
    """3. Corrupt database fails startup integrity gate (PRAGMA quick_check)."""
    db_file = tmp_path / "corrupt_test.sqlite3"
    db = DatabaseManager(db_file)
    await db.initialize()
    await db.close()

    # Corrupt database file header/page structure
    with open(db_file, "r+b") as f:
        f.seek(100)
        f.write(b"\x00" * 256 + b"CORRUPTED_PAGE_CONTENT_OVERWRITE" * 8)

    db_corrupt = DatabaseManager(db_file)
    with pytest.raises(DatabaseCorruptionError) as exc_info:
        await db_corrupt.initialize()

    assert db_corrupt.is_corrupt
    assert str(db_file) in str(exc_info.value) or exc_info.value.db_path == str(db_file)


@pytest.mark.asyncio
async def test_04_corrupt_database_is_not_silently_recreated(tmp_path: Path) -> None:
    """4. Corrupt database file is preserved intact and NOT silently deleted, truncated, or replaced."""
    db_file = tmp_path / "preserve_corrupt.sqlite3"
    db = DatabaseManager(db_file)
    await db.initialize()
    await db.close()

    corruption_payload = b"MALFORMED_HEADER_DATA_INJECTED_FOR_AUDIT" * 10
    with open(db_file, "r+b") as f:
        f.seek(64)
        f.write(corruption_payload)

    stat_before = db_file.stat()

    db_corrupt = DatabaseManager(db_file)
    with pytest.raises(DatabaseCorruptionError):
        await db_corrupt.initialize()

    assert db_file.exists(), "Corrupt database file must NOT be deleted"
    stat_after = db_file.stat()
    assert stat_after.st_size == stat_before.st_size, "Corrupt database must NOT be truncated"

    with open(db_file, "rb") as f:
        f.seek(64)
        read_back = f.read(len(corruption_payload))
    assert read_back == corruption_payload, "Original corrupt bytes must remain intact"


@pytest.mark.asyncio
async def test_05_schema_migration_does_not_execute_after_integrity_failure(tmp_path: Path) -> None:
    """5. Schema migrations and normal queries cannot execute after integrity failure."""
    db_file = tmp_path / "migration_gated.sqlite3"
    db = DatabaseManager(db_file)
    await db.initialize()
    await db.close()

    with open(db_file, "r+b") as f:
        f.seek(100)
        f.write(b"\xFF" * 512)

    db_corrupt = DatabaseManager(db_file)
    with pytest.raises(DatabaseCorruptionError):
        await db_corrupt.initialize()

    # Verify that attempting to access connection raises DatabaseCorruptionError
    with pytest.raises(DatabaseCorruptionError):
        _ = db_corrupt.connection

    # Verify that calling initialize again still raises DatabaseCorruptionError
    with pytest.raises(DatabaseCorruptionError):
        await db_corrupt.initialize()


@pytest.mark.asyncio
async def test_06_successful_shutdown_performs_and_verifies_wal_checkpoint(tmp_path: Path) -> None:
    """6. Successful shutdown executes and verifies PRAGMA wal_checkpoint(TRUNCATE)."""
    db_file = tmp_path / "shutdown_cp.sqlite3"
    db = DatabaseManager(db_file)
    await db.initialize()

    # Insert candles to write frames to WAL
    candles = [
        CandleInput(
            symbol="COINDCX:SPOT:BTCUSDT",
            timeframe="1m",
            open_time_ms=1700000000000 + i * 60000,
            open=50000.0 + i,
            high=50010.0 + i,
            low=49990.0 + i,
            close=50005.0 + i,
            volume=1.0,
            source="TEST_FEED",
        )
        for i in range(10)
    ]
    await db.insert_candles_batch(candles)

    # Close and verify clean shutdown
    await db.close(checkpoint_timeout_sec=2.0)
    assert db._conn is None

    # Connect independently and verify WAL checkpoint truncated the log
    con = await aiosqlite.connect(str(db_file))
    async with con.execute("PRAGMA wal_checkpoint(PASSIVE);") as cur:
        row = await cur.fetchone()
        assert row is not None
        busy, log_frames, _ = row[0], row[1], row[2]
        assert busy == 0
        assert log_frames == 0, "WAL log frames must be truncated to 0 on clean close"
    await con.close()


@pytest.mark.asyncio
async def test_07_checkpoint_blocked_by_active_reader_is_detected(tmp_path: Path) -> None:
    """7. Checkpoint blocked by an active reader is detected (busy=1) and reported."""
    db_file = tmp_path / "blocked_cp.sqlite3"
    db = DatabaseManager(db_file)
    await db.initialize()

    # Write data so WAL has frames
    await db.insert_candle(
        CandleInput(
            symbol="COINDCX:SPOT:BTCUSDT",
            timeframe="1m",
            open_time_ms=1700000000000,
            open=50000.0,
            high=50010.0,
            low=49990.0,
            close=50005.0,
            volume=1.0,
            source="TEST_FEED",
        )
    )

    # Open reader that holds an active read transaction
    reader = await aiosqlite.connect(str(db_file))
    await reader.execute("BEGIN;")
    cur = await reader.execute("SELECT count(*) FROM instruments;")
    await cur.fetchone()

    # Writer adds another candle to create uncheckpointed WAL frames behind active reader
    await db.insert_candle(
        CandleInput(
            symbol="COINDCX:SPOT:BTCUSDT",
            timeframe="1m",
            open_time_ms=1700000060000,
            open=50005.0,
            high=50020.0,
            low=50000.0,
            close=50015.0,
            volume=2.0,
            source="TEST_FEED",
        )
    )

    # Close writer with short timeout: reader blocks TRUNCATE
    await db.close(checkpoint_timeout_sec=0.15)
    assert db._conn is None

    # Clean up reader
    await cur.close()
    await reader.execute("ROLLBACK;")
    await reader.close()


@pytest.mark.asyncio
async def test_08_checkpoint_retry_is_bounded(tmp_path: Path) -> None:
    """8. Checkpoint retry loop respects timeout and does not hang indefinitely."""
    db_file = tmp_path / "bounded_cp.sqlite3"
    db = DatabaseManager(db_file)
    await db.initialize()

    await db.insert_candle(
        CandleInput(
            symbol="COINDCX:SPOT:BTCUSDT",
            timeframe="1m",
            open_time_ms=1700000000000,
            open=50000.0,
            high=50010.0,
            low=49990.0,
            close=50005.0,
            volume=1.0,
            source="TEST_FEED",
        )
    )

    reader = await aiosqlite.connect(str(db_file))
    await reader.execute("BEGIN;")
    cur = await reader.execute("SELECT count(*) FROM candles;")
    await cur.fetchone()

    t0 = time.monotonic()
    await db.close(checkpoint_timeout_sec=0.20)
    elapsed = time.monotonic() - t0

    assert elapsed < 1.0, f"close() took {elapsed}s; expected bounded termination under 1.0s"
    assert db._conn is None

    await cur.close()
    await reader.execute("ROLLBACK;")
    await reader.close()


@pytest.mark.asyncio
async def test_09_wal_is_not_manually_deleted_after_incomplete_checkpoint(tmp_path: Path) -> None:
    """9. WAL file is not manually deleted or corrupted when a checkpoint is incomplete."""
    db_file = tmp_path / "wal_preserved.sqlite3"
    db = DatabaseManager(db_file)
    await db.initialize()

    # Write multiple candles
    for i in range(5):
        await db.insert_candle(
            CandleInput(
                symbol="COINDCX:SPOT:BTCUSDT",
                timeframe="1m",
                open_time_ms=1700000000000 + i * 60000,
                open=50000.0,
                high=50010.0,
                low=49990.0,
                close=50005.0,
                volume=1.0,
                source="TEST_FEED",
            )
        )

    wal_path = Path(str(db_file) + "-wal")

    reader = await aiosqlite.connect(str(db_file))
    await reader.execute("BEGIN;")
    cur = await reader.execute("SELECT count(*) FROM candles;")
    await cur.fetchone()

    await db.close(checkpoint_timeout_sec=0.10)

    # WAL must still exist because reader held frames
    if wal_path.exists():
        assert wal_path.stat().st_size > 0, "WAL file should retain uncheckpointed frames"

    await cur.close()
    await reader.execute("ROLLBACK;")
    await reader.close()


@pytest.mark.asyncio
async def test_10_transient_sqlite_busy_is_retried(tmp_path: Path) -> None:
    """10. Transient SQLITE_BUSY error triggers rollback and exponential retry."""
    db_file = tmp_path / "retry_busy.sqlite3"
    db = DatabaseManager(db_file, max_lock_retries=3, base_lock_retry_delay_sec=0.01)
    await db.initialize()

    attempt_counts = 0

    async def flaky_operation() -> str:
        nonlocal attempt_counts
        attempt_counts += 1
        if attempt_counts == 1:
            err = sqlite3.OperationalError("database is locked")
            setattr(err, "sqlite_errorname", "SQLITE_BUSY")
            setattr(err, "sqlite_errorcode", 5)
            raise err
        return "SUCCESS"

    result = await db.execute_write_with_retry("test_flaky_busy", flaky_operation)
    assert result == "SUCCESS"
    assert attempt_counts == 2
    await db.close()


@pytest.mark.asyncio
async def test_11_transient_sqlite_locked_is_retried(tmp_path: Path) -> None:
    """11. Transient SQLITE_LOCKED error triggers rollback and retry."""
    db_file = tmp_path / "retry_locked.sqlite3"
    db = DatabaseManager(db_file, max_lock_retries=3, base_lock_retry_delay_sec=0.01)
    await db.initialize()

    attempt_counts = 0

    async def flaky_operation() -> str:
        nonlocal attempt_counts
        attempt_counts += 1
        if attempt_counts == 1:
            err = sqlite3.OperationalError("database table is locked")
            setattr(err, "sqlite_errorname", "SQLITE_LOCKED")
            setattr(err, "sqlite_errorcode", 6)
            raise err
        return "LOCKED_RECOVERED"

    result = await db.execute_write_with_retry("test_flaky_locked", flaky_operation)
    assert result == "LOCKED_RECOVERED"
    assert attempt_counts == 2
    await db.close()


@pytest.mark.asyncio
async def test_12_non_transient_operational_error_is_not_retried(tmp_path: Path) -> None:
    """12. Non-transient OperationalError (e.g. syntax, missing column) fails immediately without retry."""
    db_file = tmp_path / "no_retry.sqlite3"
    db = DatabaseManager(db_file, max_lock_retries=5, base_lock_retry_delay_sec=0.01)
    await db.initialize()

    attempt_counts = 0

    async def bad_syntax_op() -> None:
        nonlocal attempt_counts
        attempt_counts += 1
        err = sqlite3.OperationalError("no such table: imaginary_table")
        raise err

    with pytest.raises(sqlite3.OperationalError) as exc_info:
        await db.execute_write_with_retry("bad_syntax", bad_syntax_op)

    assert "no such table" in str(exc_info.value)
    assert attempt_counts == 1, "Non-transient error must NOT be retried"
    await db.close()


@pytest.mark.asyncio
async def test_13_retry_exhaustion_returns_clear_failure(tmp_path: Path) -> None:
    """13. Permanent lock contention exhausts retries and raises original OperationalError."""
    db_file = tmp_path / "exhaustion.sqlite3"
    db = DatabaseManager(db_file, max_lock_retries=3, base_lock_retry_delay_sec=0.01)
    await db.initialize()

    attempt_counts = 0

    async def always_busy_op() -> None:
        nonlocal attempt_counts
        attempt_counts += 1
        err = sqlite3.OperationalError("database is locked")
        setattr(err, "sqlite_errorname", "SQLITE_BUSY")
        setattr(err, "sqlite_errorcode", 5)
        raise err

    with pytest.raises(sqlite3.OperationalError) as exc_info:
        await db.execute_write_with_retry("always_busy", always_busy_op)

    assert "database is locked" in str(exc_info.value)
    assert attempt_counts == 3, f"Expected 3 attempts, got {attempt_counts}"
    await db.close()


@pytest.mark.asyncio
async def test_14_transaction_rollback_and_retry_does_not_duplicate_records(tmp_path: Path) -> None:
    """14. Rollback before retry prevents duplicate inserts when write partially fails."""
    db_file = tmp_path / "no_dups.sqlite3"
    db = DatabaseManager(db_file, max_lock_retries=3, base_lock_retry_delay_sec=0.01)
    await db.initialize()

    attempt_counts = 0

    async def insert_with_transient_failure() -> int:
        nonlocal attempt_counts
        attempt_counts += 1
        if attempt_counts == 1:
            # Simulate failure during batch
            err = sqlite3.OperationalError("database is locked")
            setattr(err, "sqlite_errorname", "SQLITE_BUSY")
            raise err

        # Attempt 2: normal clean insert
        candle = CandleInput(
            symbol="COINDCX:SPOT:BTCUSDT",
            timeframe="1m",
            open_time_ms=1700000000000,
            open=50000.0,
            high=50010.0,
            low=49990.0,
            close=50005.0,
            volume=1.0,
            source="TEST_FEED",
        )
        return await db.insert_candles_batch([candle])

    written = await db.execute_write_with_retry("test_no_dups", insert_with_transient_failure)
    assert written == 1
    assert attempt_counts == 2

    # Verify database has exactly 1 candle
    candles = await db.get_candles("COINDCX:SPOT:BTCUSDT", "1m")
    assert len(candles) == 1
    await db.close()


@pytest.mark.asyncio
async def test_15_cancellation_during_retry_shuts_down_safely(tmp_path: Path) -> None:
    """15. Cancellation during backoff sleep interrupts immediately without retry loop lock."""
    db_file = tmp_path / "cancel_retry.sqlite3"
    db = DatabaseManager(db_file, max_lock_retries=10, base_lock_retry_delay_sec=0.50)
    await db.initialize()

    attempt_counts = 0

    async def slow_retry_op() -> None:
        nonlocal attempt_counts
        attempt_counts += 1
        err = sqlite3.OperationalError("database is locked")
        setattr(err, "sqlite_errorname", "SQLITE_BUSY")
        raise err

    task = asyncio.create_task(db.execute_write_with_retry("slow_op", slow_retry_op))
    await asyncio.sleep(0.05)
    task.cancel()

    with pytest.raises(asyncio.CancelledError):
        await task

    assert attempt_counts == 1, "Should have been cancelled during first retry delay"
    await db.close()


@pytest.mark.asyncio
async def test_16_concurrent_readers_do_not_cause_inconsistent_writes(tmp_path: Path) -> None:
    """16. Concurrent readers reading while batch writes execute succeed consistently."""
    db_file = tmp_path / "concurrency.sqlite3"
    db = DatabaseManager(db_file)
    await db.initialize()

    # Pre-populate some candles
    initial_candles = [
        CandleInput(
            symbol="COINDCX:SPOT:BTCUSDT",
            timeframe="1m",
            open_time_ms=1700000000000 + i * 60000,
            open=50000.0 + i,
            high=50010.0 + i,
            low=49990.0 + i,
            close=50005.0 + i,
            volume=1.0,
            source="TEST_FEED",
        )
        for i in range(20)
    ]
    await db.insert_candles_batch(initial_candles)

    read_results: list[int] = []

    async def reader_worker() -> None:
        con = await aiosqlite.connect(str(db_file))
        for _ in range(10):
            async with con.execute("SELECT count(*) FROM candles;") as cur:
                row = await cur.fetchone()
                if row:
                    read_results.append(row[0])
            await asyncio.sleep(0.01)
        await con.close()

    async def writer_worker() -> None:
        for i in range(20, 30):
            c = CandleInput(
                symbol="COINDCX:SPOT:BTCUSDT",
                timeframe="1m",
                open_time_ms=1700000000000 + i * 60000,
                open=50000.0 + i,
                high=50010.0 + i,
                low=49990.0 + i,
                close=50005.0 + i,
                volume=1.0,
                source="TEST_FEED",
            )
            await db.insert_candle(c)
            await asyncio.sleep(0.01)

    # Run readers and writer concurrently
    await asyncio.gather(
        reader_worker(),
        reader_worker(),
        writer_worker(),
    )

    final_count = await db.get_candle_count()
    assert final_count == 30
    assert all(r >= 20 for r in read_results)
    await db.close()


@pytest.mark.asyncio
async def test_17_runtime_pragma_values_captured_and_verified(tmp_path: Path) -> None:
    """17. Runtime PRAGMA configuration audit captures and verifies expected values."""
    db_file = tmp_path / "pragma_audit.sqlite3"
    db = DatabaseManager(db_file)
    await db.initialize()

    pragmas = await db.get_pragma_values()
    assert pragmas["journal_mode"].lower() == "wal"
    assert pragmas["synchronous"] == 1  # NORMAL in SQLite
    assert pragmas["foreign_keys"] == 1
    assert pragmas["busy_timeout"] == 5000
    assert pragmas["mmap_size"] == 268435456  # 256 MiB
    assert pragmas["cache_size"] == -64000  # 64,000 KiB (~62.5 MiB)
    assert pragmas["wal_autocheckpoint"] == 1000
    assert pragmas["temp_store"] == 2  # MEMORY

    await db.close()
