from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import httpx
import pytest

from app.market_data.inner_footprint_engine import (
    FailedChunkRange,
    Resilient1mFootprintIngestor,
    ResilientChunkConfig,
    ResilientIngestResult,
    build_inner_footprint_from_1m_candles,
    is_recoverable_network_error,
    parse_retry_after,
)
from app.db import CandleInput


def _make_1m_candles(start_ms: int, count: int, *, bullish: bool = True, vol: float = 2.5) -> list[dict]:
    out = []
    for i in range(count):
        t = start_ms + i * 60_000
        base = 70000.0 + (i % 10) * 5.0
        if bullish:
            o, l, h, c = base, base - 2.0, base + 12.0, base + 10.0
        else:
            o, h, l, c = base + 10.0, base + 12.0, base - 2.0, base
        out.append(
            {
                "openTimeMs": t,
                "open": o,
                "high": h,
                "low": l,
                "close": c,
                "volume": vol,
            }
        )
    return out


@pytest.mark.parametrize(
    "timeframe,expected_inner",
    [
        ("15m", 15),
        ("1h", 60),
        ("3h", 180),
        ("6h", 360),
        ("8h", 480),
        ("12h", 720),
        ("1D", 1440),
    ],
)
def test_inner_footprint_timeframe_aggregation_and_conservation(timeframe: str, expected_inner: int) -> None:
    start_ms = int(datetime(2026, 11, 1, 0, 0, tzinfo=timezone.utc).timestamp() * 1000)
    candles_1m = _make_1m_candles(start_ms, expected_inner, bullish=True, vol=3.25)
    now_ms = start_ms + expected_inner * 60_000 + 60_000

    res = build_inner_footprint_from_1m_candles(
        instrument_id="COINDCX:FUTURES:BTCUSDT",
        symbol="BTCUSDT",
        provider="COINDCX",
        product_type="FUTURES",
        parent_timeframe=timeframe,
        base_tick_size=0.5,
        candles_1m=candles_1m,
        limit=10,
        now_ms=now_ms,
    )

    assert len(res) == 1
    fp = res[0]
    assert fp["isEstimated"] is True
    assert fp["provenance"] == "OHLCV_1M_ESTIMATED"
    assert fp["aggressorClassification"] == "ESTIMATED_OHLCV_1M"
    assert fp["completenessStatus"] == "COMPLETE"
    assert fp["isComplete"] is True
    assert fp["hasMissingData"] is False
    assert fp["expectedInnerCount"] == expected_inner
    assert fp["observedInnerCount"] == expected_inner
    assert fp["missingInnerCount"] == 0

    expected_total_vol = expected_inner * 3.25
    assert fp["totalVolume"] == pytest.approx(expected_total_vol, rel=1e-6, abs=1e-6)
    assert fp["totalUnclassifiedVolume"] == 0.0
    assert fp["totalBidVolume"] + fp["totalAskVolume"] == pytest.approx(fp["totalVolume"], rel=1e-6, abs=1e-6)
    assert fp["candleDelta"] == pytest.approx(fp["totalAskVolume"] - fp["totalBidVolume"], rel=1e-6, abs=1e-6)
    assert fp["totalAskVolume"] > fp["totalBidVolume"]

    level_sum = sum(lv["totalVolume"] for lv in fp["levels"])
    assert level_sum == pytest.approx(expected_total_vol, rel=1e-5, abs=1e-5)
    assert all(
        lv["bidVolume"] + lv["askVolume"] == pytest.approx(lv["totalVolume"], rel=1e-6, abs=1e-6)
        for lv in fp["levels"]
    )
    assert len(fp["levels"]) >= 1


def test_inner_footprint_weekly_and_monthly_aggregation() -> None:
    # 2026-11-02 is a Monday (UTC)
    week_start_ms = int(datetime(2026, 11, 2, 0, 0, tzinfo=timezone.utc).timestamp() * 1000)
    candles_1m = _make_1m_candles(week_start_ms, 120, bullish=False, vol=1.5)
    now_ms = week_start_ms + 10_080 * 60_000 + 60_000

    res_1w = build_inner_footprint_from_1m_candles(
        instrument_id="COINDCX:FUTURES:BTCUSDT",
        symbol="BTCUSDT",
        provider="COINDCX",
        product_type="FUTURES",
        parent_timeframe="1W",
        base_tick_size=0.5,
        candles_1m=candles_1m,
        limit=10,
        now_ms=now_ms,
    )
    assert len(res_1w) == 1
    assert res_1w[0]["completenessStatus"] == "GAP_DETECTED"
    assert res_1w[0]["observedInnerCount"] == 120
    assert res_1w[0]["expectedInnerCount"] == 10080
    assert res_1w[0]["totalVolume"] == pytest.approx(180.0, rel=1e-6)
    assert res_1w[0]["totalBidVolume"] > res_1w[0]["totalAskVolume"]

    month_start_ms = int(datetime(2026, 11, 1, 0, 0, tzinfo=timezone.utc).timestamp() * 1000)
    candles_1m_m = _make_1m_candles(month_start_ms, 90, bullish=True, vol=2.0)
    res_1m = build_inner_footprint_from_1m_candles(
        instrument_id="COINDCX:FUTURES:BTCUSDT",
        symbol="BTCUSDT",
        provider="COINDCX",
        product_type="FUTURES",
        parent_timeframe="1M",
        base_tick_size=0.5,
        candles_1m=candles_1m_m,
        limit=10,
        now_ms=month_start_ms + 31 * 1440 * 60_000,
    )
    assert len(res_1m) == 1
    assert res_1m[0]["isEstimated"] is True
    assert res_1m[0]["expectedInnerCount"] == 30 * 1440
    assert res_1m[0]["observedInnerCount"] == 90
    assert res_1m[0]["completenessStatus"] == "GAP_DETECTED"


def test_inner_footprint_gap_detected_and_partial_live_session() -> None:
    start_ms = int(datetime(2026, 11, 1, 0, 0, tzinfo=timezone.utc).timestamp() * 1000)
    # Closed 15m bucket missing 2 of 15 1m bars -> GAP_DETECTED
    candles_closed_gap = _make_1m_candles(start_ms, 15, bullish=True, vol=1.0)
    candles_closed_gap.pop(5)
    candles_closed_gap.pop(9)
    res_gap = build_inner_footprint_from_1m_candles(
        instrument_id="COINDCX:FUTURES:BTCUSDT",
        symbol="BTCUSDT",
        provider="COINDCX",
        product_type="FUTURES",
        parent_timeframe="15m",
        base_tick_size=0.5,
        candles_1m=candles_closed_gap,
        limit=10,
        now_ms=start_ms + 16 * 60_000,
    )
    assert len(res_gap) == 1
    assert res_gap[0]["completenessStatus"] == "GAP_DETECTED"
    assert res_gap[0]["isComplete"] is False
    assert res_gap[0]["hasMissingData"] is True
    assert res_gap[0]["missingInnerCount"] == 2

    # Forming 15m bucket with first 5 continuous 1m bars -> PARTIAL
    candles_live = _make_1m_candles(start_ms, 5, bullish=True, vol=1.0)
    res_live = build_inner_footprint_from_1m_candles(
        instrument_id="COINDCX:FUTURES:BTCUSDT",
        symbol="BTCUSDT",
        provider="COINDCX",
        product_type="FUTURES",
        parent_timeframe="15m",
        base_tick_size=0.5,
        candles_1m=candles_live,
        limit=10,
        now_ms=start_ms + 4 * 60_000 + 30_000,
    )
    assert len(res_live) == 1
    assert res_live[0]["completenessStatus"] == "PARTIAL"
    assert res_live[0]["isComplete"] is False

    # Closed bucket with missing bars and backfill_unavailable=True -> BACKFILL_UNAVAILABLE
    res_unavail = build_inner_footprint_from_1m_candles(
        instrument_id="COINDCX:FUTURES:BTCUSDT",
        symbol="BTCUSDT",
        provider="COINDCX",
        product_type="FUTURES",
        parent_timeframe="15m",
        base_tick_size=0.5,
        candles_1m=candles_closed_gap,
        limit=10,
        now_ms=start_ms + 16 * 60_000,
        backfill_unavailable=True,
    )
    assert len(res_unavail) == 1
    assert res_unavail[0]["completenessStatus"] == "BACKFILL_UNAVAILABLE"
    assert res_unavail[0]["isComplete"] is False


class MockDatabase:
    """Mock database manager that captures batch candle insertions."""

    def __init__(self) -> None:
        self.inserted_batches: list[list[CandleInput]] = []
        self.all_candles: dict[int, CandleInput] = {}

    async def insert_candles_batch(self, candles: list[CandleInput]) -> int:
        self.inserted_batches.append(candles)
        for c in candles:
            self.all_candles[c.open_time_ms] = c
        return len(candles)


class MockCoordinator:
    """Mock coordinator returning configurable candle chunks or simulated errors."""

    def __init__(self, handler: Any) -> None:
        self.handler = handler
        self.call_history: list[dict[str, Any]] = []

    async def retrieve_candles(self, **kwargs: Any) -> tuple[list[CandleInput], list[Any], Any]:
        self.call_history.append(kwargs)
        res = await self.handler(**kwargs)
        return res, [], None


def _create_candle_input(open_ms: int, *, vol: float = 1.0, close_offset: float = 5.0) -> CandleInput:
    return CandleInput(
        symbol="COINDCX:FUTURES:BTCUSDT",
        timeframe="1m",
        open_time_ms=open_ms,
        open=70000.0,
        high=70010.0,
        low=69990.0,
        close=70000.0 + close_offset,
        volume=vol,
        is_complete=True,
        source="COINDCX_FUTURES_HISTORICAL",
    )


# 1. Successful multi-chunk ingestion
@pytest.mark.asyncio
async def test_resilient_multi_chunk_ingestion() -> None:
    start_ms = 1_700_000_000_000
    # Range of 6,000 bars (sliced into 3 chunks with chunk_span_bars=2500)
    end_ms = start_ms + (6000 - 1) * 60_000

    async def handler(start_time_ms: int, end_time_ms: int, **kwargs: Any) -> list[CandleInput]:
        bars = []
        cur = start_time_ms
        while cur <= end_time_ms:
            bars.append(_create_candle_input(cur, vol=2.0))
            cur += 60_000
        return bars

    db = MockDatabase()
    coord = MockCoordinator(handler)
    ingestor = Resilient1mFootprintIngestor(
        coordinator=coord,
        config=ResilientChunkConfig(chunk_span_bars=2500, max_chunks_allowed=10, max_retries=2),
    )

    candles_by_ts: dict[int, dict[str, Any]] = {}
    result = await ingestor.ingest_missing_ranges(
        db=db,  # type: ignore[arg-type]
        instrument_id="COINDCX:FUTURES:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
        product_type="FUTURES",
        base_currency="USDT",
        missing_ranges=[(start_ms, end_ms)],
        candles_1m_by_ts=candles_by_ts,
    )

    assert result.overall_status == "COMPLETE"
    assert result.is_complete is True
    assert result.has_missing_data is False
    assert result.total_ingested_bars == 6000
    assert len(result.succeeded_chunks) == 3
    assert len(result.failed_chunks) == 0
    assert len(candles_by_ts) == 6000
    assert len(db.inserted_batches) == 3


# 2. Temporary network failure followed by success
@pytest.mark.asyncio
async def test_resilient_temporary_network_failure_followed_by_success() -> None:
    start_ms = 1_700_000_000_000
    end_ms = start_ms + (100 - 1) * 60_000
    attempts = 0

    async def flaky_handler(start_time_ms: int, end_time_ms: int, **kwargs: Any) -> list[CandleInput]:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            raise httpx.ConnectError("Simulated socket connection failure")
        return [_create_candle_input(start_time_ms + i * 60_000) for i in range(100)]

    db = MockDatabase()
    coord = MockCoordinator(flaky_handler)
    ingestor = Resilient1mFootprintIngestor(
        coordinator=coord,
        config=ResilientChunkConfig(chunk_span_bars=500, max_retries=3, base_backoff_sec=0.01),
    )

    candles_by_ts: dict[int, dict[str, Any]] = {}
    result = await ingestor.ingest_missing_ranges(
        db=db,  # type: ignore[arg-type]
        instrument_id="COINDCX:FUTURES:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
        product_type="FUTURES",
        base_currency="USDT",
        missing_ranges=[(start_ms, end_ms)],
        candles_1m_by_ts=candles_by_ts,
    )

    assert attempts == 2
    assert result.overall_status == "COMPLETE"
    assert result.total_ingested_bars == 100
    assert len(result.failed_chunks) == 0


# 3. HTTP 429 and Retry-After backoff
@pytest.mark.asyncio
async def test_resilient_http_429_and_backoff() -> None:
    start_ms = 1_700_000_000_000
    end_ms = start_ms + (50 - 1) * 60_000
    attempts = 0

    async def rate_limited_handler(start_time_ms: int, end_time_ms: int, **kwargs: Any) -> list[CandleInput]:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            req = httpx.Request("GET", "https://api.coindcx.com/candles")
            resp = httpx.Response(429, headers={"Retry-After": "0.05"}, request=req)
            raise httpx.HTTPStatusError("Rate limited", request=req, response=resp)
        return [_create_candle_input(start_time_ms + i * 60_000) for i in range(50)]

    db = MockDatabase()
    coord = MockCoordinator(rate_limited_handler)
    ingestor = Resilient1mFootprintIngestor(
        coordinator=coord,
        config=ResilientChunkConfig(chunk_span_bars=500, max_retries=3, base_backoff_sec=0.01),
    )

    candles_by_ts: dict[int, dict[str, Any]] = {}
    result = await ingestor.ingest_missing_ranges(
        db=db,  # type: ignore[arg-type]
        instrument_id="COINDCX:FUTURES:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
        product_type="FUTURES",
        base_currency="USDT",
        missing_ranges=[(start_ms, end_ms)],
        candles_1m_by_ts=candles_by_ts,
    )

    assert attempts == 2
    assert result.overall_status == "COMPLETE"
    assert result.total_ingested_bars == 50


# 4. Maximum retry exhaustion
@pytest.mark.asyncio
async def test_resilient_maximum_retry_exhaustion() -> None:
    start_ms = 1_700_000_000_000
    end_ms = start_ms + (50 - 1) * 60_000
    attempts = 0

    async def failing_handler(start_time_ms: int, end_time_ms: int, **kwargs: Any) -> list[CandleInput]:
        nonlocal attempts
        attempts += 1
        raise httpx.ReadTimeout("CoinDCX Gateway Timeout")

    db = MockDatabase()
    coord = MockCoordinator(failing_handler)
    ingestor = Resilient1mFootprintIngestor(
        coordinator=coord,
        config=ResilientChunkConfig(chunk_span_bars=500, max_retries=2, base_backoff_sec=0.01),
    )

    candles_by_ts: dict[int, dict[str, Any]] = {}
    result = await ingestor.ingest_missing_ranges(
        db=db,  # type: ignore[arg-type]
        instrument_id="COINDCX:FUTURES:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
        product_type="FUTURES",
        base_currency="USDT",
        missing_ranges=[(start_ms, end_ms)],
        candles_1m_by_ts=candles_by_ts,
    )

    # 1 initial try + 2 retries = 3 attempts
    assert attempts == 3
    assert result.overall_status == "GAP_DETECTED"
    assert result.is_complete is False
    assert result.has_missing_data is True
    assert len(result.failed_chunks) == 1
    assert result.failed_chunks[0].is_recoverable is True


# 5. Partial chunk failure
@pytest.mark.asyncio
async def test_resilient_partial_chunk_failure() -> None:
    # Exact minute-aligned timestamp
    start_ms = 1_700_000_040_000
    # 2 chunks of 100 bars: Chunk 1 (older) will fail, Chunk 2 (newer) will succeed
    c1_start = start_ms
    c1_end = start_ms + (100 - 1) * 60_000
    c2_start = c1_end + 60_000
    c2_end = c2_start + (100 - 1) * 60_000

    async def handler(start_time_ms: int, end_time_ms: int, **kwargs: Any) -> list[CandleInput]:
        if start_time_ms <= c1_end:
            raise httpx.ConnectError("Connection drop on chunk 1")
        return [_create_candle_input(start_time_ms + i * 60_000) for i in range(100)]

    db = MockDatabase()
    coord = MockCoordinator(handler)
    ingestor = Resilient1mFootprintIngestor(
        coordinator=coord,
        config=ResilientChunkConfig(chunk_span_bars=100, max_retries=1, base_backoff_sec=0.01),
    )

    candles_by_ts: dict[int, dict[str, Any]] = {}
    result = await ingestor.ingest_missing_ranges(
        db=db,  # type: ignore[arg-type]
        instrument_id="COINDCX:FUTURES:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
        product_type="FUTURES",
        base_currency="USDT",
        missing_ranges=[(c1_start, c2_end)],
        candles_1m_by_ts=candles_by_ts,
    )

    # Chunk 2 succeeded, Chunk 1 failed
    assert result.overall_status == "PARTIALLY_LOADED"
    assert result.is_complete is False
    assert result.has_missing_data is True
    assert result.total_ingested_bars == 100
    assert len(result.succeeded_chunks) == 1
    assert len(result.failed_chunks) == 1
    assert len(result.failed_chunks) == 1
    assert result.failed_chunks[0].start_ms == c1_start


# 6. Recovery of previously missing ranges
@pytest.mark.asyncio
async def test_resilient_recovery_of_previously_missing_ranges() -> None:
    start_ms = 1_700_000_000_000
    # Range that previously failed
    missing_gap = [(start_ms, start_ms + 50 * 60_000 - 1)]

    async def recovered_handler(start_time_ms: int, end_time_ms: int, **kwargs: Any) -> list[CandleInput]:
        return [_create_candle_input(start_time_ms + i * 60_000) for i in range(50)]

    db = MockDatabase()
    coord = MockCoordinator(recovered_handler)
    ingestor = Resilient1mFootprintIngestor(coordinator=coord)

    candles_by_ts: dict[int, dict[str, Any]] = {}
    result = await ingestor.ingest_missing_ranges(
        db=db,  # type: ignore[arg-type]
        instrument_id="COINDCX:FUTURES:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
        product_type="FUTURES",
        base_currency="USDT",
        missing_ranges=missing_gap,
        candles_1m_by_ts=candles_by_ts,
    )

    assert result.overall_status == "COMPLETE"
    assert result.is_complete is True
    assert result.total_ingested_bars == 50


# 7. Duplicate timestamp prevention
@pytest.mark.asyncio
async def test_resilient_duplicate_timestamp_prevention() -> None:
    start_ms = 1_700_000_000_000

    async def duplicate_handler(start_time_ms: int, end_time_ms: int, **kwargs: Any) -> list[CandleInput]:
        return [
            _create_candle_input(start_ms, vol=1.0),
            _create_candle_input(start_ms, vol=2.5),  # Duplicate timestamp
            _create_candle_input(start_ms + 60_000, vol=3.0),
        ]

    db = MockDatabase()
    coord = MockCoordinator(duplicate_handler)
    ingestor = Resilient1mFootprintIngestor(coordinator=coord)

    candles_by_ts: dict[int, dict[str, Any]] = {}
    result = await ingestor.ingest_missing_ranges(
        db=db,  # type: ignore[arg-type]
        instrument_id="COINDCX:FUTURES:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
        product_type="FUTURES",
        base_currency="USDT",
        missing_ranges=[(start_ms, start_ms + 120_000 - 1)],
        candles_1m_by_ts=candles_by_ts,
    )

    # Duplicates are collapsed to distinct openTimeMs
    assert result.total_ingested_bars == 2
    assert len(candles_by_ts) == 2


# 8. Out-of-order response handling
@pytest.mark.asyncio
async def test_resilient_out_of_order_response_handling() -> None:
    start_ms = 1_700_000_000_000

    async def scrambled_handler(start_time_ms: int, end_time_ms: int, **kwargs: Any) -> list[CandleInput]:
        # Return descending / out of order
        return [
            _create_candle_input(start_ms + 120_000),
            _create_candle_input(start_ms),
            _create_candle_input(start_ms + 60_000),
        ]

    db = MockDatabase()
    coord = MockCoordinator(scrambled_handler)
    ingestor = Resilient1mFootprintIngestor(coordinator=coord)

    candles_by_ts: dict[int, dict[str, Any]] = {}
    result = await ingestor.ingest_missing_ranges(
        db=db,  # type: ignore[arg-type]
        instrument_id="COINDCX:FUTURES:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
        product_type="FUTURES",
        base_currency="USDT",
        missing_ranges=[(start_ms, start_ms + 180_000 - 1)],
        candles_1m_by_ts=candles_by_ts,
    )

    assert result.total_ingested_bars == 3
    # Check that database received strictly sorted candles
    batch = db.inserted_batches[0]
    timestamps = [c.open_time_ms for c in batch]
    assert timestamps == sorted(timestamps)


# 9. Cancellation during ingestion
@pytest.mark.asyncio
async def test_resilient_cancellation_during_ingestion() -> None:
    start_ms = 1_700_000_000_000
    chunk1_start = start_ms
    chunk1_end = start_ms + 100 * 60_000 - 1
    chunk2_start = chunk1_end + 1
    chunk2_end = chunk2_start + 100 * 60_000 - 1

    calls = 0

    async def cancelling_handler(start_time_ms: int, end_time_ms: int, **kwargs: Any) -> list[CandleInput]:
        nonlocal calls
        calls += 1
        if calls == 1:
            # First chunk succeeds (newest chunk)
            return [_create_candle_input(start_time_ms + i * 60_000) for i in range(100)]
        # Second chunk cancelled
        raise asyncio.CancelledError()

    db = MockDatabase()
    coord = MockCoordinator(cancelling_handler)
    ingestor = Resilient1mFootprintIngestor(
        coordinator=coord,
        config=ResilientChunkConfig(chunk_span_bars=100),
    )

    candles_by_ts: dict[int, dict[str, Any]] = {}
    with pytest.raises(asyncio.CancelledError):
        await ingestor.ingest_missing_ranges(
            db=db,  # type: ignore[arg-type]
            instrument_id="COINDCX:FUTURES:BTCUSDT",
            symbol="BTCUSDT",
            provider_pair="B-BTC_USDT",
            product_type="FUTURES",
            base_currency="USDT",
            missing_ranges=[(chunk1_start, chunk2_end)],
            candles_1m_by_ts=candles_by_ts,
        )

    # Chunk 1 remains successfully committed in the database despite subsequent cancellation
    assert len(db.inserted_batches) == 1
    assert len(db.inserted_batches[0]) == 100


# 10. Database persistence after each successful chunk
@pytest.mark.asyncio
async def test_resilient_database_persistence_after_each_successful_chunk() -> None:
    start_ms = 1_700_000_000_000
    end_ms = start_ms + (300 - 1) * 60_000

    async def handler(start_time_ms: int, end_time_ms: int, **kwargs: Any) -> list[CandleInput]:
        count = ((end_time_ms - start_time_ms) // 60_000) + 1
        return [_create_candle_input(start_time_ms + i * 60_000) for i in range(count)]

    db = MockDatabase()
    coord = MockCoordinator(handler)
    # Span is 300 bars with chunk_span_bars=100 -> exactly 3 chunks
    ingestor = Resilient1mFootprintIngestor(
        coordinator=coord,
        config=ResilientChunkConfig(chunk_span_bars=100),
    )

    candles_by_ts: dict[int, dict[str, Any]] = {}
    result = await ingestor.ingest_missing_ranges(
        db=db,  # type: ignore[arg-type]
        instrument_id="COINDCX:FUTURES:BTCUSDT",
        symbol="BTCUSDT",
        provider_pair="B-BTC_USDT",
        product_type="FUTURES",
        base_currency="USDT",
        missing_ranges=[(start_ms, end_ms)],
        candles_1m_by_ts=candles_by_ts,
    )

    # Verify db was called 3 separate times (incremental persistence after each chunk)
    assert len(db.inserted_batches) == 3
    assert result.total_ingested_bars == 300


# 11. Volume conservation after aggregation
def test_resilient_volume_conservation_after_aggregation() -> None:
    start_ms = int(datetime(2026, 11, 1, 0, 0, tzinfo=timezone.utc).timestamp() * 1000)
    # 2 full days = 2880 bars
    candles_1m = []
    for i in range(2880):
        t = start_ms + i * 60_000
        vol = 1.5 + (i % 5) * 0.75
        candles_1m.append(
            {
                "openTimeMs": t,
                "open": 70000.0,
                "high": 70050.0,
                "low": 69950.0,
                "close": 70020.0,
                "volume": vol,
            }
        )

    res = build_inner_footprint_from_1m_candles(
        instrument_id="COINDCX:FUTURES:BTCUSDT",
        symbol="BTCUSDT",
        provider="COINDCX",
        product_type="FUTURES",
        parent_timeframe="1D",
        base_tick_size=0.5,
        candles_1m=candles_1m,
        limit=5,
        now_ms=start_ms + 2880 * 60_000 + 60_000,
    )

    assert len(res) == 2
    for fp in res:
        expected_vol = sum(c["volume"] for c in candles_1m if fp["candleOpenMs"] <= c["openTimeMs"] < fp["candleOpenMs"] + 86_400_000)
        assert fp["totalVolume"] == pytest.approx(expected_vol, rel=1e-5)
        assert fp["totalBidVolume"] + fp["totalAskVolume"] == pytest.approx(fp["totalVolume"], rel=1e-5)
        level_vol_sum = sum(lv["totalVolume"] for lv in fp["levels"])
        assert level_vol_sum == pytest.approx(expected_vol, rel=1e-5)


# 12. No false COMPLETE status when gaps remain
def test_resilient_no_false_complete_status_when_gaps_remain() -> None:
    start_ms = int(datetime(2026, 11, 1, 0, 0, tzinfo=timezone.utc).timestamp() * 1000)
    # 1D candle has 1440 1m bars, we only provide 1000
    candles_1m = [
        {
            "openTimeMs": start_ms + i * 60_000,
            "open": 70000.0,
            "high": 70010.0,
            "low": 69990.0,
            "close": 70005.0,
            "volume": 2.0,
        }
        for i in range(1000)
    ]

    res = build_inner_footprint_from_1m_candles(
        instrument_id="COINDCX:FUTURES:BTCUSDT",
        symbol="BTCUSDT",
        provider="COINDCX",
        product_type="FUTURES",
        parent_timeframe="1D",
        base_tick_size=0.5,
        candles_1m=candles_1m,
        limit=5,
        now_ms=start_ms + 86_400_000 + 60_000,
    )

    assert len(res) == 1
    fp = res[0]
    # MUST NOT be COMPLETE
    assert fp["completenessStatus"] != "COMPLETE"
    assert fp["completenessStatus"] == "GAP_DETECTED"
    assert fp["isComplete"] is False
    assert fp["hasMissingData"] is True
    assert fp["missingInnerCount"] == 440

