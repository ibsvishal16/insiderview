"""ISTS-2.3.3B — Persistence Durability Acceptance Test Suite.

Verifies:
1. Candle write failure followed by automatic background retry (no manual flush).
2. Candle degraded fields surviving cold reopen:
   - isComplete = True for closed candle
   - hasIncompleteVolume = True
   - dataQuality = 'DEGRADED_LOCAL_OVERFLOW'
   - has_missing_data = True
   - completeness_status = 'DEGRADED_LOCAL_OVERFLOW'
3. Footprint write failure followed by automatic background retry (no manual flush).
4. Footprint dirty-batch recovery across persistence failures.
5. Footprint degraded status surviving cold reopen.
6. Unknown-attribution persistence in application_metadata & cold reopen.
7. Duplicate overflow persistence idempotence.
8. Normal candle and footprint calculations unchanged when no overflow occurs.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
import pytest

from app.db import CandleInput, DatabaseManager
from app.market_data import BoundedMarketCache, MarketDataService
from app.market_data.coindcx_ws import CoinDCXOverflowEvent
from app.market_data.trade_processor import NormalizedTradeEvent


@pytest.fixture
def temp_db_path(tmp_path: Path) -> Path:
    return tmp_path / "test_persistence_durability.db"


def current_bucket_open_ms(offset_minutes: int = 5) -> int:
    now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
    return ((now_ms // 60_000) - offset_minutes) * 60_000


def make_trade(
    *,
    instrument_id: str = "COINDCX:SPOT:BTCUSDT",
    symbol: str = "BTCUSDT",
    price: float = 50000.0,
    quantity: float = 0.5,
    ts_ms: int | None = None,
    trade_id: str = "t1",
    is_buyer_maker: bool = False,
) -> NormalizedTradeEvent:
    actual_ts = ts_ms if ts_ms is not None else current_bucket_open_ms() + 5000
    return NormalizedTradeEvent(
        provider="COINDCX",
        product_type="SPOT",
        instrument_id=instrument_id,
        symbol=symbol,
        provider_pair="B-BTC_USDT",
        trade_id=trade_id,
        price=price,
        quantity=quantity,
        timestamp_ms=actual_ts,
        receive_timestamp_ms=actual_ts + 5,
        is_buyer_maker=is_buyer_maker,
        arrival_seq=1,
    )


async def setup_test_service(db_path: Path) -> tuple[MarketDataService, DatabaseManager, BoundedMarketCache]:
    db = DatabaseManager(db_path)
    await db.initialize()
    now_iso = datetime.now(timezone.utc).isoformat()
    await db.connection.execute(
        """
        INSERT OR IGNORE INTO instruments (
            id, symbol, display_name, asset_category, base_currency, quote_currency,
            data_provider, product_type, provider_symbol, provider_pair, margin_currency,
            pip_size, price_precision, quantity_precision, is_active, feed_status,
            last_discovered_at, provider_metadata_json, created_at
        ) VALUES (
            'COINDCX:SPOT:BTCUSDT', 'BTCUSDT', 'BTC/USDT', 'CRYPTO', 'BTC', 'USDT',
            'COINDCX', 'SPOT', 'BTCUSDT', 'B-BTC_USDT', NULL,
            0.01, 2, 4, 1, 'ACTIVE', ?, '{}', ?
        );
        """,
        (now_iso, now_iso),
    )
    await db.connection.commit()

    service = MarketDataService()
    cache = BoundedMarketCache()
    service.bind_runtime(db=db, cache=cache, ws_manager=None)

    service.candle_engine.get_or_create_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
    )
    service.footprint_engine.register_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        timeframe="1m",
        tick_size=10.0,
        provider="COINDCX",
    )
    return service, db, cache


@pytest.mark.asyncio
async def test_01_candle_write_failure_followed_by_automatic_retry(temp_db_path: Path) -> None:
    """Verify failed SQLite candle writes remain pending in memory and automatically retry."""
    service, db, _ = await setup_test_service(temp_db_path)

    # 1. Ingest an initial trade to start the candle
    ts_open = current_bucket_open_ms(5)
    trade = make_trade(price=50000.0, quantity=1.0, ts_ms=ts_open + 5000, trade_id="t1")
    service.candle_engine.apply_trade(trade)

    # 2. Inject temporary failure into db.insert_candle
    orig_insert_candle = db.insert_candle
    fail_candle_writes = True

    async def flaky_insert_candle(candle: CandleInput, upsert: bool = False) -> None:
        if fail_candle_writes:
            raise RuntimeError("Simulated SQLite write failure for candle")
        await orig_insert_candle(candle, upsert=upsert)

    db.insert_candle = flaky_insert_candle  # type: ignore[assignment]

    # 3. Trigger overflow event
    overflow_ev = CoinDCXOverflowEvent(
        provider="COINDCX",
        product_type="SPOT",
        instrument_id="COINDCX:SPOT:BTCUSDT",
        dropped_timestamp_ms=ts_open + 10000,
        receive_timestamp_ms=ts_open + 10005,
        reason="PER_INSTRUMENT_BYTE_LIMIT_EXCEEDED",
        dropped_count=1,
        attribution_confidence="CONFIRMED",
    )
    await service._on_coindcx_overflow(overflow_ev)

    # 4. In memory, candle is degraded and pending persistence
    assert service.pending_degraded_candle_count() == 1

    # In DB, candle has not yet been committed due to simulated error
    candles_in_db = await db.get_candles("COINDCX:SPOT:BTCUSDT", "1m")
    assert len(candles_in_db) == 0

    # 5. Clear the simulated failure. DO NOT call flush_degraded_candles manually!
    fail_candle_writes = False

    # 6. Wait for the production automatic retry mechanism to fire
    await asyncio.sleep(0.20)

    # 7. Verify automatic retry committed the pending degraded candle
    assert service.pending_degraded_candle_count() == 0

    candles_committed = await db.get_candles("COINDCX:SPOT:BTCUSDT", "1m")
    assert len(candles_committed) == 1
    assert "DEGRADED_LOCAL_OVERFLOW" in candles_committed[0]["source"]
    assert candles_committed[0]["dataQuality"] == "DEGRADED_LOCAL_OVERFLOW"
    assert candles_committed[0]["hasIncompleteVolume"] is True

    await service.stop_live_streams()
    await db.close()


@pytest.mark.asyncio
async def test_02_candle_degraded_fields_surviving_cold_reopen(temp_db_path: Path) -> None:
    """Verify fresh DatabaseManager reopen restores complete quality info for closed candle."""
    service, db, _ = await setup_test_service(temp_db_path)

    ts_open = current_bucket_open_ms(5)
    trade = make_trade(price=50000.0, quantity=1.0, ts_ms=ts_open + 5000, trade_id="t1")
    service.candle_engine.apply_trade(trade)

    overflow_ev = CoinDCXOverflowEvent(
        provider="COINDCX",
        product_type="SPOT",
        instrument_id="COINDCX:SPOT:BTCUSDT",
        dropped_timestamp_ms=ts_open + 10000,
        receive_timestamp_ms=ts_open + 10005,
        reason="QUEUE_FULL",
        dropped_count=1,
        attribution_confidence="CONFIRMED",
    )
    await service._on_coindcx_overflow(overflow_ev)

    # Close the candle by advancing past 60s
    trade_next_bar = make_trade(price=50100.0, quantity=0.5, ts_ms=ts_open + 65000, trade_id="t2")
    updates = service.candle_engine.apply_trade(trade_next_bar)
    for upd in updates:
        if upd.completed_candle:
            c = upd.completed_candle
            candle_input = CandleInput(
                symbol="COINDCX:SPOT:BTCUSDT",
                timeframe="1m",
                open_time_ms=int(c["openTimeMs"]),
                open=float(c["open"]),
                high=float(c["high"]),
                low=float(c["low"]),
                close=float(c["close"]),
                volume=float(c["volume"]),
                is_complete=True,
                source=str(c.get("source") or "COINDCX_SPOT_LIVE_WS_DEGRADED_LOCAL_OVERFLOW"),
            )
            await db.insert_candle(candle_input, upsert=True)

    await service.stop_live_streams()
    await db.close()

    # Cold reopen with brand new DatabaseManager
    cold_db = DatabaseManager(temp_db_path)
    await cold_db.initialize()

    candles = await cold_db.get_candles("COINDCX:SPOT:BTCUSDT", "1m")
    assert len(candles) >= 1
    closed_candle = next(c for c in candles if c["openTimeMs"] == ts_open)

    # Acceptance criteria verification:
    # 1. isComplete = True for closed candle
    assert closed_candle["isComplete"] is True
    # 2. hasIncompleteVolume = True
    assert closed_candle["hasIncompleteVolume"] is True
    # 3. dataQuality = "DEGRADED_LOCAL_OVERFLOW"
    assert closed_candle["dataQuality"] == "DEGRADED_LOCAL_OVERFLOW"
    # 4. has_missing_data = True
    assert closed_candle["has_missing_data"] is True
    # 5. completeness_status = "DEGRADED_LOCAL_OVERFLOW"
    assert closed_candle["completeness_status"] == "DEGRADED_LOCAL_OVERFLOW"
    assert closed_candle["completenessStatus"] == "DEGRADED_LOCAL_OVERFLOW"

    await cold_db.close()


@pytest.mark.asyncio
async def test_03_footprint_write_failure_followed_by_automatic_retry(temp_db_path: Path) -> None:
    """Verify failed SQLite footprint writes remain dirty and automatically retry."""
    service, db, _ = await setup_test_service(temp_db_path)

    ts_open = current_bucket_open_ms(5)
    trade = make_trade(price=50000.0, quantity=2.0, ts_ms=ts_open + 5000, trade_id="fp_t1", is_buyer_maker=False)
    service.footprint_engine.apply_trade(trade)

    # Inject failure into db.upsert_footprint_batch
    orig_upsert_fp = db.upsert_footprint_batch
    fail_fp_writes = True

    async def flaky_upsert_footprint_batch(clusters: Any, statuses: Any = None) -> dict[str, int]:
        if fail_fp_writes:
            raise RuntimeError("Simulated SQLite write failure for footprint")
        return await orig_upsert_fp(clusters, statuses)

    db.upsert_footprint_batch = flaky_upsert_footprint_batch  # type: ignore[assignment]

    # Trigger overflow
    overflow_ev = CoinDCXOverflowEvent(
        provider="COINDCX",
        product_type="SPOT",
        instrument_id="COINDCX:SPOT:BTCUSDT",
        dropped_timestamp_ms=ts_open + 10000,
        receive_timestamp_ms=ts_open + 10005,
        reason="OVERFLOW",
        dropped_count=1,
        attribution_confidence="CONFIRMED",
    )
    await service._on_coindcx_overflow(overflow_ev)

    # Dirty batches remain pending in memory across failure
    assert service.footprint_engine.pending_dirty_count() > 0

    # Clear failure flag. DO NOT call flush_footprint_batches manually!
    fail_fp_writes = False

    # Wait for production background retry
    await asyncio.sleep(0.20)

    # Verify background retry committed the dirty footprint
    assert service.footprint_engine.pending_dirty_count() == 0

    fp_rows = await db.get_footprint_candles("COINDCX:SPOT:BTCUSDT", "1m")
    assert len(fp_rows) == 1
    assert fp_rows[0]["completenessStatus"] == "DEGRADED_LOCAL_OVERFLOW"
    assert fp_rows[0]["hasMissingData"] is True

    await service.stop_live_streams()
    await db.close()


@pytest.mark.asyncio
async def test_04_footprint_dirty_batch_recovery(temp_db_path: Path) -> None:
    """Verify requeue_dirty_batches preserves clusters and statuses without loss or corruption."""
    service, _, _ = await setup_test_service(temp_db_path)

    ts_open = current_bucket_open_ms(5)
    trade = make_trade(price=50000.0, quantity=1.5, ts_ms=ts_open + 1000, trade_id="fp_r1", is_buyer_maker=True)
    service.footprint_engine.apply_trade(trade)
    service.footprint_engine.mark_local_overflow("COINDCX:SPOT:BTCUSDT", ts_open + 2000)

    initial_dirty_count = service.footprint_engine.pending_dirty_count()
    assert initial_dirty_count > 0

    # Drain batches (simulating flush attempt)
    clusters, statuses = service.footprint_engine.drain_dirty_batches()
    assert len(clusters) > 0
    assert len(statuses) > 0
    assert service.footprint_engine.pending_dirty_count() == 0

    # Simulate flush exception and requeue
    service.footprint_engine.requeue_dirty_batches(clusters, statuses)

    # Verify restored state
    assert service.footprint_engine.pending_dirty_count() == initial_dirty_count
    clusters_after, statuses_after = service.footprint_engine.drain_dirty_batches()
    assert len(clusters_after) == len(clusters)
    assert len(statuses_after) == len(statuses)
    assert statuses_after[0].completeness_status == "DEGRADED_LOCAL_OVERFLOW"
    assert statuses_after[0].has_missing_data is True


@pytest.mark.asyncio
async def test_05_footprint_degraded_status_surviving_cold_reopen(temp_db_path: Path) -> None:
    """Verify cold reopen of DatabaseManager restores has_missing_data and completeness_status."""
    service, db, _ = await setup_test_service(temp_db_path)

    ts_open = current_bucket_open_ms(5)
    trade = make_trade(price=50000.0, quantity=3.0, ts_ms=ts_open + 2000, trade_id="fp_c1", is_buyer_maker=False)
    service.footprint_engine.apply_trade(trade)
    service.footprint_engine.mark_local_overflow("COINDCX:SPOT:BTCUSDT", ts_open + 5000)

    await service.flush_footprint_batches()
    await service.stop_live_streams()
    await db.close()

    # Cold reopen
    reopened_db = DatabaseManager(temp_db_path)
    await reopened_db.initialize()

    fp_candles = await reopened_db.get_footprint_candles("COINDCX:SPOT:BTCUSDT", "1m")
    assert len(fp_candles) == 1
    assert fp_candles[0]["hasMissingData"] is True
    assert fp_candles[0]["has_missing_data"] is True
    assert fp_candles[0]["completenessStatus"] == "DEGRADED_LOCAL_OVERFLOW"
    assert fp_candles[0]["completeness_status"] == "DEGRADED_LOCAL_OVERFLOW"

    await reopened_db.close()


@pytest.mark.asyncio
async def test_06_unknown_attribution_incident_persistence_and_cold_reopen(temp_db_path: Path) -> None:
    """Verify unidentifiable incidents are safely stored in application_metadata and survive restart."""
    service, db, _ = await setup_test_service(temp_db_path)

    # 1. Unknown instrument incident
    ev_unknown_inst = CoinDCXOverflowEvent(
        provider="COINDCX",
        product_type="SPOT",
        instrument_id=None,
        dropped_timestamp_ms=1700000010000,
        receive_timestamp_ms=1700000010005,
        reason="AGGREGATE_BYTE_BUDGET_EXCEEDED",
        dropped_count=5,
        attribution_confidence="UNKNOWN",
    )
    await service._on_coindcx_overflow(ev_unknown_inst)

    # 2. Known instrument with missing timestamp
    ev_missing_ts = CoinDCXOverflowEvent(
        provider="COINDCX",
        product_type="SPOT",
        instrument_id="COINDCX:SPOT:BTCUSDT",
        dropped_timestamp_ms=None,
        receive_timestamp_ms=1700000020005,
        reason="PARSE_ERROR",
        dropped_count=1,
        attribution_confidence="MISSING_TIMESTAMP",
    )
    await service._on_coindcx_overflow(ev_missing_ts)

    # 3. Known instrument with invalid timestamp (<= 0)
    ev_invalid_ts = CoinDCXOverflowEvent(
        provider="COINDCX",
        product_type="SPOT",
        instrument_id="COINDCX:SPOT:BTCUSDT",
        dropped_timestamp_ms=-99999,
        receive_timestamp_ms=1700000030005,
        reason="CORRUPTED_TS",
        dropped_count=2,
        attribution_confidence="CONFIRMED",
    )
    await service._on_coindcx_overflow(ev_invalid_ts)

    # Verify relational tables are NOT polluted with synthetic fake records
    async with db.connection.execute("SELECT COUNT(*) FROM candles;") as cur:
        assert (await cur.fetchone())[0] == 0
    async with db.connection.execute("SELECT COUNT(*) FROM footprint_candle_status;") as cur:
        assert (await cur.fetchone())[0] == 0
    async with db.connection.execute("SELECT COUNT(*) FROM data_gaps;") as cur:
        assert (await cur.fetchone())[0] == 0

    # Verify all 3 incidents are persisted in application_metadata
    incidents = await db.get_stream_incidents("COINDCX")
    assert len(incidents) == 3

    confidences = {inc["attributionConfidence"] for inc in incidents}
    assert confidences == {"UNKNOWN", "MISSING_TIMESTAMP", "INVALID_TIMESTAMP"}
    for inc in incidents:
        assert inc["integrityStatus"] == "DEGRADED_UNKNOWN_ATTRIBUTION"
        assert inc["incidentType"] == "LOCAL_QUEUE_OVERFLOW"

    await service.stop_live_streams()
    await db.close()

    # Cold reopen
    reopened_db = DatabaseManager(temp_db_path)
    await reopened_db.initialize()

    reloaded_incidents = await reopened_db.get_stream_incidents("COINDCX")
    assert len(reloaded_incidents) == 3
    assert {inc["attributionConfidence"] for inc in reloaded_incidents} == {
        "UNKNOWN",
        "MISSING_TIMESTAMP",
        "INVALID_TIMESTAMP",
    }

    await reopened_db.close()


@pytest.mark.asyncio
async def test_07_duplicate_overflow_persistence_idempotence(temp_db_path: Path) -> None:
    """Verify repeated overflows do not duplicate source suffixes or corrupt math."""
    service, db, _ = await setup_test_service(temp_db_path)

    ts_open = current_bucket_open_ms(5)
    trade = make_trade(price=50000.0, quantity=1.0, ts_ms=ts_open + 5000, trade_id="idemp_1", is_buyer_maker=False)
    service.candle_engine.apply_trade(trade)
    service.footprint_engine.apply_trade(trade)

    overflow_ev = CoinDCXOverflowEvent(
        provider="COINDCX",
        product_type="SPOT",
        instrument_id="COINDCX:SPOT:BTCUSDT",
        dropped_timestamp_ms=ts_open + 10000,
        receive_timestamp_ms=ts_open + 10005,
        reason="OVERFLOW",
        dropped_count=1,
        attribution_confidence="CONFIRMED",
    )
    # Trigger 3 times repeatedly
    await service._on_coindcx_overflow(overflow_ev)
    await service._on_coindcx_overflow(overflow_ev)
    await service._on_coindcx_overflow(overflow_ev)

    await service.flush_footprint_batches()
    await service.flush_degraded_candles()

    candles = await db.get_candles("COINDCX:SPOT:BTCUSDT", "1m")
    assert len(candles) == 1
    # Check that source string has exactly ONE occurrence of DEGRADED_LOCAL_OVERFLOW
    assert candles[0]["source"].count("DEGRADED_LOCAL_OVERFLOW") == 1

    fp_candles = await db.get_footprint_candles("COINDCX:SPOT:BTCUSDT", "1m")
    assert len(fp_candles) == 1
    assert fp_candles[0]["completenessStatus"] == "DEGRADED_LOCAL_OVERFLOW"
    assert fp_candles[0]["hasMissingData"] is True
    # Mathematical totals remain accurate to the single trade
    assert fp_candles[0]["totalVolume"] == 1.0

    await service.stop_live_streams()
    await db.close()


@pytest.mark.asyncio
async def test_08_normal_candle_and_footprint_calculations_unchanged(temp_db_path: Path) -> None:
    """Verify normal operation without overflow preserves verified complete status and exact math."""
    service, db, _ = await setup_test_service(temp_db_path)

    ts_open = current_bucket_open_ms(5)
    service.footprint_engine.register_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        timeframe="1m",
        tick_size=10.0,
        provider="COINDCX",
        capture_started_ms=ts_open,
    )
    t1 = make_trade(price=50000.0, quantity=2.0, ts_ms=ts_open + 1000, trade_id="norm_1", is_buyer_maker=False)
    t2 = make_trade(price=50100.0, quantity=1.0, ts_ms=ts_open + 2000, trade_id="norm_2", is_buyer_maker=True)
    service.candle_engine.apply_trade(t1)
    service.candle_engine.apply_trade(t2)
    service.footprint_engine.apply_trade(t1)
    service.footprint_engine.apply_trade(t2)

    # Advance past 1m boundary to close candle
    t3 = make_trade(price=50200.0, quantity=0.5, ts_ms=ts_open + 61000, trade_id="norm_3", is_buyer_maker=False)
    upds = service.candle_engine.apply_trade(t3)
    service.footprint_engine.apply_trade(t3)

    for upd in upds:
        if upd.completed_candle:
            c = upd.completed_candle
            await db.insert_candle(
                CandleInput(
                    symbol="COINDCX:SPOT:BTCUSDT",
                    timeframe="1m",
                    open_time_ms=int(c["openTimeMs"]),
                    open=float(c["open"]),
                    high=float(c["high"]),
                    low=float(c["low"]),
                    close=float(c["close"]),
                    volume=float(c["volume"]),
                    is_complete=True,
                    source="COINDCX_SPOT_LIVE_WS",
                ),
                upsert=True,
            )

    await service.flush_footprint_batches()

    # Check cold reopen
    await db.close()
    cold_db = DatabaseManager(temp_db_path)
    await cold_db.initialize()

    candles = await cold_db.get_candles("COINDCX:SPOT:BTCUSDT", "1m")
    closed = next(c for c in candles if c["openTimeMs"] == ts_open)
    assert closed["isComplete"] is True
    assert closed["hasIncompleteVolume"] is False
    assert closed["dataQuality"] == "NO_KNOWN_LOCAL_LOSS"
    assert closed["has_missing_data"] is False
    assert closed["volume"] == 3.0

    fps = await cold_db.get_footprint_candles("COINDCX:SPOT:BTCUSDT", "1m")
    fp = next(f for f in fps if f["candleOpenMs"] == ts_open)
    assert fp["hasMissingData"] is False
    assert fp["has_missing_data"] is False
    assert fp["totalVolume"] == 3.0
    assert fp["totalBidVolume"] == 1.0
    assert fp["totalAskVolume"] == 2.0
    assert fp["candleDelta"] == 1.0

    await service.stop_live_streams()
    await cold_db.close()
