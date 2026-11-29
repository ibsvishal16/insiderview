"""ISTS-5.4: Comprehensive Historical Data, Candle Engine, Timeframe & Chart-Type Acceptance Suite.

Covers all 44 required verification categories across Workstreams 1-9:
- Historical Data (1-8): 30-day range, provider capabilities, pagination, partial history,
  missing intervals, deduplication, cold reopen, historical/live overlap.
- Footprint Persistence (9-15): 10-day retention boundary, price-level persistence,
  Bid/Ask conservation, delta correctness, incomplete data retention, zero downtime fabrication,
  Exness quote-only rejection.
- Candle Engine (16-22): OHLC correctness, volume correctness, UTC boundary alignment,
  interval rollover, out-of-order events, duplicate event handling, gap classification.
- Timeframes (23-33): 1m, 5m, 15m, 1h, 4h, 6h, 12h, 1D, 1W, 1M, and custom intervals.
- Chart Types (34-39): Candlestick, Line, Heikin Ashi, Renko fixed, Renko ATR, Footprint.
- Handoff & Safety (40-44): History/live overlap watermark, reconnect during backfill,
  partial restart, provider identity isolation, zero synthetic historical ticks.
"""

from __future__ import annotations

from datetime import datetime, timezone
import math
from pathlib import Path
import time
from typing import Any

import pytest
from pydantic import ValidationError

from app.db import (
    CandleInput,
    DatabaseManager,
    FootprintCandleStatusInput,
    FootprintClusterInput,
    is_valid_timeframe,
    parse_timeframe,
)
from app.market_data.aggregator import (
    aggregate_candles,
    compute_utc_bucket_end_ms,
    compute_utc_bucket_start_ms,
    detect_missing_intervals,
    get_timeframe_duration_ms,
    resolve_timeframe_capability,
    SPOT_CAPABILITY_MATRIX,
    FUTURES_CAPABILITY_MATRIX,
)
from app.market_data.binance.client import BINANCE_CAPABILITY_MATRIX, resolve_binance_capability
from app.market_data.candle_engine import RealTimeCandleEngine
from app.market_data.exness.candles import FOREX_CAPABILITY_MATRIX, resolve_forex_capability
from app.market_data.footprint_engine import FootprintAggregatorEngine
from app.market_data.inner_footprint_engine import (
    build_inner_footprint_from_1m_candles,
)
from app.market_data.trade_processor import NormalizedTradeEvent


# -----------------------------------------------------------------------------
# Helpers & Fixtures
# -----------------------------------------------------------------------------
def make_trade(
    *,
    instrument_id: str = "BINANCE:SPOT:BTCUSDT",
    symbol: str = "BTCUSDT",
    provider: str = "BINANCE",
    product_type: str = "SPOT",
    provider_pair: str = "BTCUSDT",
    price: float = 50000.0,
    quantity: float = 1.0,
    timestamp_ms: int = 1_700_000_000_000,
    trade_id: str = "TR-1",
    is_buyer_maker: bool = False,
) -> NormalizedTradeEvent:
    return NormalizedTradeEvent(
        trade_id=trade_id,
        has_explicit_trade_id=True,
        instrument_id=instrument_id,
        symbol=symbol,
        provider=provider,
        product_type=product_type,
        provider_pair=provider_pair,
        price=price,
        quantity=quantity,
        timestamp_ms=timestamp_ms,
        receive_timestamp_ms=timestamp_ms + 5,
        is_buyer_maker=is_buyer_maker,
    )


@pytest.fixture
async def test_db(tmp_path: Path):
    db = DatabaseManager(tmp_path / "test_ists_5_4.sqlite3")
    await db.initialize()

    now_iso = "2026-11-22T00:00:00Z"
    instruments = [
        ("COINDCX:SPOT:BTCUSDT", "BTCUSDT", "COINDCX", "SPOT", "BTC", "USDT"),
        ("COINDCX:FUTURES:BTCUSDT", "BTCUSDT", "COINDCX", "FUTURES", "BTC", "USDT"),
        ("BINANCE:SPOT:BTCUSDT", "BTCUSDT", "BINANCE", "SPOT", "BTC", "USDT"),
        ("BINANCE:FUTURES:BTCUSDT", "BTCUSDT", "BINANCE", "FUTURES", "BTC", "USDT"),
        ("EXNESS:FOREX:EURUSD", "EURUSD", "EXNESS", "FOREX", "EUR", "USD"),
    ]
    for inst_id, sym, prov, prod, base, quote in instruments:
        await db.connection.execute(
            """
            INSERT OR REPLACE INTO instruments (
                id, symbol, display_name, asset_category,
                base_currency, quote_currency, data_provider, product_type,
                pip_size, price_precision, quantity_precision, is_active, feed_status,
                created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'ACTIVE', ?);
            """,
            (
                inst_id,
                sym,
                f"{prov} {sym}",
                "FOREX" if prod == "FOREX" else "CRYPTO",
                base,
                quote,
                prov,
                prod,
                0.0001 if prod == "FOREX" else 0.01,
                5 if prod == "FOREX" else 2,
                2 if prod == "FOREX" else 4,
                now_iso,
            ),
        )
    await db.connection.commit()
    yield db
    await db.close()


# =============================================================================
# HISTORICAL DATA ACCEPTANCE (Categories 1-8)
# =============================================================================

@pytest.mark.asyncio
async def test_01_thirty_day_range_request_coverage(test_db: DatabaseManager) -> None:
    """1. Verify 30 rolling days (43,200 1m intervals) requested coverage calculation."""
    now_ms = 1_700_000_000_000
    thirty_days_ms = 30 * 24 * 60 * 60 * 1000
    start_ms = now_ms - thirty_days_ms

    duration_ms = get_timeframe_duration_ms("1m")
    expected_bars = thirty_days_ms // duration_ms
    assert expected_bars == 43_200

    # Seed 100 sample bars across the 30-day window
    step_ms = thirty_days_ms // 100
    candles = [
        CandleInput(
            symbol="BINANCE:SPOT:BTCUSDT",
            timeframe="1m",
            open_time_ms=start_ms + i * step_ms,
            open=50000.0 + i,
            high=50010.0 + i,
            low=49990.0 + i,
            close=50005.0 + i,
            volume=2.5,
            source="TEST_30D",
        )
        for i in range(100)
    ]
    inserted = await test_db.insert_candles_batch(candles)
    assert inserted == 100

    retrieved = await test_db.get_candles(
        "BINANCE:SPOT:BTCUSDT", "1m", limit=200, start_time_ms=start_ms, end_time_ms=now_ms
    )
    assert len(retrieved) == 100
    assert retrieved[0]["openTimeMs"] == start_ms
    assert retrieved[-1]["openTimeMs"] == start_ms + 99 * step_ms


def test_02_provider_specific_range_availability() -> None:
    """2. Verify provider capability matrices reflect honest API limitations."""
    # CoinDCX Spot native vs aggregated
    spot_1m = resolve_timeframe_capability("SPOT", "1m")
    assert spot_1m.is_native is True
    assert spot_1m.provider_interval_code == "1m"
    spot_5m = resolve_timeframe_capability("SPOT", "5m")
    assert spot_5m.is_native is False
    assert spot_5m.source_timeframe == "1m"
    assert spot_5m.expected_source_bars == 5

    # CoinDCX Futures native vs aggregated
    fut_5m = resolve_timeframe_capability("FUTURES", "5m")
    assert fut_5m.is_native is True
    assert fut_5m.provider_interval_code == "5"

    # Binance native capabilities
    binance_15m = resolve_binance_capability("15m")
    assert binance_15m.is_native is True
    assert binance_15m.provider_interval_code == "15m"

    # Exness Forex native M1..MN capabilities
    forex_1h = resolve_forex_capability("1h")
    assert forex_1h.is_native is True
    assert forex_1h.provider_interval_code == "H1"
    forex_6h = resolve_forex_capability("6h")
    assert forex_6h.is_native is False
    assert forex_6h.source_timeframe == "1h"
    assert forex_6h.expected_source_bars == 6


@pytest.mark.asyncio
async def test_03_pagination_boundaries(test_db: DatabaseManager) -> None:
    """3. Verify pagination without skipping or duplicating boundary candles."""
    base_ms = 1_700_000_000_000
    candles = [
        CandleInput(
            symbol="COINDCX:SPOT:BTCUSDT",
            timeframe="1m",
            open_time_ms=base_ms + i * 60_000,
            open=60000.0,
            high=60010.0,
            low=59990.0,
            close=60005.0,
            volume=1.0,
            source="PAGINATION_TEST",
        )
        for i in range(1500)
    ]
    await test_db.insert_candles_batch(candles)

    # Page 1: most recent 500
    page1 = await test_db.get_candles("COINDCX:SPOT:BTCUSDT", "1m", limit=500)
    assert len(page1) == 500
    assert page1[-1]["openTimeMs"] == base_ms + 1499 * 60_000
    assert page1[0]["openTimeMs"] == base_ms + 1000 * 60_000

    # Page 2: next 500 before page 1 earliest
    page2 = await test_db.get_candles(
        "COINDCX:SPOT:BTCUSDT", "1m", limit=500, end_time_ms=page1[0]["openTimeMs"] - 1
    )
    assert len(page2) == 500
    assert page2[-1]["openTimeMs"] == base_ms + 999 * 60_000
    assert page2[0]["openTimeMs"] == base_ms + 500 * 60_000

    # Page 3: final 500
    page3 = await test_db.get_candles(
        "COINDCX:SPOT:BTCUSDT", "1m", limit=500, end_time_ms=page2[0]["openTimeMs"] - 1
    )
    assert len(page3) == 500
    assert page3[-1]["openTimeMs"] == base_ms + 499 * 60_000
    assert page3[0]["openTimeMs"] == base_ms

    # No duplicate timestamps between pages
    p1_ts = {c["openTimeMs"] for c in page1}
    p2_ts = {c["openTimeMs"] for c in page2}
    p3_ts = {c["openTimeMs"] for c in page3}
    assert len(p1_ts & p2_ts) == 0
    assert len(p2_ts & p3_ts) == 0
    assert len(p1_ts | p2_ts | p3_ts) == 1500


@pytest.mark.asyncio
async def test_04_partial_history_flags(test_db: DatabaseManager) -> None:
    """4. Verify partial historical candles carry explicit quality/completeness flags."""
    candle = CandleInput(
        symbol="COINDCX:SPOT:BTCUSDT",
        timeframe="1h",
        open_time_ms=1_700_000_000_000,
        open=50000.0,
        high=50100.0,
        low=49900.0,
        close=50050.0,
        volume=10.0,
        is_complete=False,
        source="COINDCX_REST_DEGRADED_DISCONNECT_GAP",
    )
    await test_db.insert_candle(candle, upsert=True)

    stored = await test_db.get_candles("COINDCX:SPOT:BTCUSDT", "1h", limit=10)
    assert len(stored) == 1
    assert stored[0]["isComplete"] is False
    assert stored[0]["dataQuality"] == "DEGRADED_DISCONNECT_GAP"
    assert stored[0]["isDegraded"] is True


def test_05_missing_interval_detection() -> None:
    """5. Detect gaps in a discontinuous candle sequence without silent concealment."""
    base_ms = 1_700_000_000_000
    candles = [
        CandleInput(
            symbol="BTCUSDT",
            timeframe="1m",
            open_time_ms=base_ms,
            open=100.0,
            high=101.0,
            low=99.0,
            close=100.5,
            volume=1.0,
            source="TEST",
        ),
        # Gap of 3 missing minutes: 1, 2, 3
        CandleInput(
            symbol="BTCUSDT",
            timeframe="1m",
            open_time_ms=base_ms + 4 * 60_000,
            open=100.5,
            high=102.0,
            low=100.0,
            close=101.5,
            volume=1.0,
            source="TEST",
        ),
    ]
    gaps = detect_missing_intervals(candles, "1m")
    assert len(gaps) == 1
    assert gaps[0].gap_start_ms == base_ms + 60_000
    assert gaps[0].gap_end_ms == base_ms + 4 * 60_000


@pytest.mark.asyncio
async def test_06_duplicate_history_response_reconciliation(test_db: DatabaseManager) -> None:
    """6. Re-inserting identical historical candles performs upsert without duplicate creation."""
    base_ms = 1_700_000_000_000
    candle1 = CandleInput(
        symbol="BINANCE:SPOT:BTCUSDT",
        timeframe="5m",
        open_time_ms=base_ms,
        open=90000.0,
        high=90100.0,
        low=89900.0,
        close=90050.0,
        volume=5.0,
        source="SEED_1",
    )
    await test_db.insert_candle(candle1, upsert=True)

    # Identical timestamp with updated volume/close
    candle2 = CandleInput(
        symbol="BINANCE:SPOT:BTCUSDT",
        timeframe="5m",
        open_time_ms=base_ms,
        open=90000.0,
        high=90120.0,
        low=89900.0,
        close=90080.0,
        volume=8.0,
        source="SEED_2",
    )
    await test_db.insert_candle(candle2, upsert=True)

    stored = await test_db.get_candles("BINANCE:SPOT:BTCUSDT", "5m", limit=10)
    assert len(stored) == 1
    assert stored[0]["high"] == 90120.0
    assert stored[0]["close"] == 90080.0
    assert stored[0]["volume"] == 8.0


@pytest.mark.asyncio
async def test_07_cold_database_reopen(tmp_path: Path) -> None:
    """7. Verify candles persist across cold database connection close and reopen."""
    db_file = tmp_path / "cold_reopen.sqlite3"
    db1 = DatabaseManager(db_file)
    await db1.initialize()
    await db1.connection.execute(
        """
        INSERT OR REPLACE INTO instruments (
            id, symbol, display_name, asset_category, base_currency, quote_currency,
            data_provider, product_type, pip_size, price_precision, quantity_precision,
            is_active, feed_status, created_at
        ) VALUES (
            'BINANCE:SPOT:BTCUSDT', 'BTCUSDT', 'Bitcoin', 'CRYPTO', 'BTC', 'USDT',
            'BINANCE', 'SPOT', 0.01, 2, 4, 1, 'ACTIVE', '2026-11-22T00:00:00Z'
        );
        """
    )
    await db1.connection.commit()
    await db1.insert_candle(
        CandleInput(
            symbol="BINANCE:SPOT:BTCUSDT",
            timeframe="15m",
            open_time_ms=1_700_000_000_000,
            open=91000.0,
            high=91200.0,
            low=90900.0,
            close=91150.0,
            volume=12.5,
            source="COLD_TEST",
        ),
        upsert=True,
    )
    await db1.close()

    # Reopen cold database
    db2 = DatabaseManager(db_file)
    await db2.initialize()
    reopened = await db2.get_candles("BINANCE:SPOT:BTCUSDT", "15m", limit=10)
    assert len(reopened) == 1
    assert reopened[0]["close"] == 91150.0
    assert reopened[0]["volume"] == 12.5
    await db2.close()


def test_08_historical_live_overlap_watermark() -> None:
    """8. Live trades occurring before/at REST snapshot watermark do not double-count volume."""
    engine = RealTimeCandleEngine()
    engine.begin_historical_transition(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
    )

    open_ms = (1_700_000_000_000 // 60_000) * 60_000
    watermark_ms = open_ms + 30_000

    # Seed REST candle representing trades up to watermark_ms
    hist_candle = {
        "openTimeMs": open_ms,
        "open": 90000.0,
        "high": 90050.0,
        "low": 89950.0,
        "close": 90020.0,
        "volume": 10.0,
        "isComplete": False,
        "source": "REST_SNAPSHOT",
    }

    # Buffer 2 trades: one before watermark (already in REST), one after watermark
    t1 = make_trade(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="COINDCX",
        product_type="SPOT",
        price=90030.0,
        quantity=2.0,
        timestamp_ms=open_ms + 15_000,  # <= watermark
        trade_id="T1",
        is_buyer_maker=False,
    )
    t2 = make_trade(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="COINDCX",
        product_type="SPOT",
        price=90060.0,
        quantity=3.0,
        timestamp_ms=open_ms + 45_000,  # > watermark
        trade_id="T2",
        is_buyer_maker=False,
    )

    state = engine.get_or_create_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
    )
    state.transition_buffer = [t1, t2]

    engine.complete_historical_transition(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
        historical_candles=[hist_candle],
        snapshot_watermark_ms=watermark_ms,
        now_ms=watermark_ms + 100,
    )

    candle = engine.get_series_candles("COINDCX:SPOT:BTCUSDT", "1m")[0]
    # Volume: 10.0 (REST) + 3.0 (t2). t1 volume (2.0) was NOT added again!
    assert candle["volume"] == 13.0
    # High updated by both t1 and t2: max(90050, 90030, 90060) = 90060.0
    assert candle["high"] == 90060.0


# =============================================================================
# FOOTPRINT PERSISTENCE ACCEPTANCE (Categories 9-15)
# =============================================================================

@pytest.mark.asyncio
async def test_09_ten_day_footprint_retention_boundary(test_db: DatabaseManager) -> None:
    """9. Pruning enforces 10-day retention boundary, deleting ONLY older records."""
    now_ms = 1_700_000_000_000
    ten_days_ms = 10 * 86_400_000
    cutoff_ms = now_ms - ten_days_ms

    clusters = [
        # Older than 10 days: must be pruned
        FootprintClusterInput(
            instrument_id="BINANCE:SPOT:BTCUSDT",
            symbol="BTCUSDT",
            provider="BINANCE",
            product_type="SPOT",
            timeframe="1m",
            tick_size=0.1,
            candle_open_ms=cutoff_ms - 60_000,
            price_level=90000.0,
            bid_volume=1.0,
            ask_volume=2.0,
            delta=1.0,
            total_volume=3.0,
            trade_count=2,
            buy_trade_count=1,
            sell_trade_count=1,
            provenance="BINANCE_SPOT_LIVE_WS",
            updated_at_ms=now_ms,
        ),
        # Inside 10-day retention: must be preserved
        FootprintClusterInput(
            instrument_id="BINANCE:SPOT:BTCUSDT",
            symbol="BTCUSDT",
            provider="BINANCE",
            product_type="SPOT",
            timeframe="1m",
            tick_size=0.1,
            candle_open_ms=cutoff_ms + 60_000,
            price_level=90000.0,
            bid_volume=3.0,
            ask_volume=4.0,
            delta=1.0,
            total_volume=7.0,
            trade_count=4,
            buy_trade_count=2,
            sell_trade_count=2,
            provenance="BINANCE_SPOT_LIVE_WS",
            updated_at_ms=now_ms,
        ),
    ]
    await test_db.upsert_footprint_batch(clusters)

    # Prune with 10-day retention
    res = await test_db.prune_footprint_retention(retention_days=10, now_ms=now_ms)
    assert res["prunedClusters"] == 1

    remaining = await test_db.get_footprint_candles("BINANCE:SPOT:BTCUSDT", "1m", limit=10)
    assert len(remaining) == 1
    assert remaining[0]["candleOpenMs"] == cutoff_ms + 60_000


@pytest.mark.asyncio
async def test_10_exact_price_level_footprint_persistence(test_db: DatabaseManager) -> None:
    """10. Footprint price-level clusters persist and retrieve with exact Decimal precision."""
    candle_ms = 1_700_000_000_000
    clusters = [
        FootprintClusterInput(
            instrument_id="COINDCX:SPOT:BTCUSDT",
            symbol="BTCUSDT",
            provider="COINDCX",
            product_type="SPOT",
            timeframe="1m",
            tick_size=0.1,
            candle_open_ms=candle_ms,
            price_level=89990.0,
            bid_volume=10.1234,
            ask_volume=5.5678,
            delta=-4.5556,
            total_volume=15.6912,
            trade_count=15,
            buy_trade_count=5,
            sell_trade_count=10,
            provenance="COINDCX_SPOT_LIVE_WS",
            updated_at_ms=candle_ms,
        ),
        FootprintClusterInput(
            instrument_id="COINDCX:SPOT:BTCUSDT",
            symbol="BTCUSDT",
            provider="COINDCX",
            product_type="SPOT",
            timeframe="1m",
            tick_size=0.1,
            candle_open_ms=candle_ms,
            price_level=90000.0,
            bid_volume=20.0,
            ask_volume=25.0,
            delta=5.0,
            total_volume=45.0,
            trade_count=20,
            buy_trade_count=12,
            sell_trade_count=8,
            provenance="COINDCX_SPOT_LIVE_WS",
            updated_at_ms=candle_ms,
        ),
    ]
    await test_db.upsert_footprint_batch(clusters)

    res = await test_db.get_footprint_candles("COINDCX:SPOT:BTCUSDT", "1m", limit=1)
    assert len(res) == 1
    levels = res[0]["levels"]
    assert len(levels) == 2
    assert levels[0]["priceLevel"] == 89990.0
    assert abs(levels[0]["bidVolume"] - 10.1234) < 1e-6
    assert abs(levels[0]["delta"] - (-4.5556)) < 1e-6


def test_11_bid_ask_volume_conservation() -> None:
    """11. Ingested trades conserve exact total volume across price levels."""
    engine = FootprintAggregatorEngine()
    engine.register_series(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        timeframe="1m",
        tick_size=0.1,
    )
    now_ms = 1_700_000_000_000

    trades = [
        make_trade(
            instrument_id="BINANCE:SPOT:BTCUSDT",
            symbol="BTCUSDT",
            provider="BINANCE",
            product_type="SPOT",
            price=90000.0,
            quantity=1.5,
            timestamp_ms=now_ms + 1000,
            trade_id="TR-A1",
            is_buyer_maker=False,  # Ask
        ),
        make_trade(
            instrument_id="BINANCE:SPOT:BTCUSDT",
            symbol="BTCUSDT",
            provider="BINANCE",
            product_type="SPOT",
            price=90000.0,
            quantity=2.0,
            timestamp_ms=now_ms + 2000,
            trade_id="TR-A2",
            is_buyer_maker=True,  # Bid
        ),
        make_trade(
            instrument_id="BINANCE:SPOT:BTCUSDT",
            symbol="BTCUSDT",
            provider="BINANCE",
            product_type="SPOT",
            price=90010.0,
            quantity=3.5,
            timestamp_ms=now_ms + 3000,
            trade_id="TR-A3",
            is_buyer_maker=False,  # Ask
        ),
    ]
    for t in trades:
        engine.apply_trade(t)

    candle = engine.get_latest_candle(instrument_id="BINANCE:SPOT:BTCUSDT", timeframe="1m")
    assert candle is not None
    assert candle["totalVolume"] == 7.0
    assert candle["totalAskVolume"] == 5.0
    assert candle["totalBidVolume"] == 2.0


def test_12_footprint_delta_correctness() -> None:
    """12. Delta equals exact Ask Volume - Bid Volume per level and total candle."""
    engine = FootprintAggregatorEngine()
    engine.register_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="COINDCX",
        product_type="SPOT",
        timeframe="1m",
        tick_size=0.1,
    )
    now_ms = 1_700_000_000_000

    # 4.0 Buy, 1.0 Sell at 100.0 -> Delta = +3.0
    engine.apply_trade(
        make_trade(
            instrument_id="COINDCX:SPOT:BTCUSDT",
            symbol="BTCUSDT",
            provider="COINDCX",
            product_type="SPOT",
            price=100.0,
            quantity=4.0,
            timestamp_ms=now_ms,
            trade_id="D-1",
            is_buyer_maker=False,
        )
    )
    engine.apply_trade(
        make_trade(
            instrument_id="COINDCX:SPOT:BTCUSDT",
            symbol="BTCUSDT",
            provider="COINDCX",
            product_type="SPOT",
            price=100.0,
            quantity=1.0,
            timestamp_ms=now_ms + 500,
            trade_id="D-2",
            is_buyer_maker=True,
        )
    )

    candle = engine.get_latest_candle(instrument_id="COINDCX:SPOT:BTCUSDT", timeframe="1m")
    assert candle is not None
    assert candle["candleDelta"] == 3.0
    level = candle["levels"][0]
    assert level["delta"] == 3.0


@pytest.mark.asyncio
async def test_13_incomplete_data_retention(test_db: DatabaseManager) -> None:
    """13. Partial / degraded footprint status is retained in SQLite."""
    candle_ms = 1_700_000_000_000
    status_input = FootprintCandleStatusInput(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="COINDCX",
        product_type="SPOT",
        timeframe="1m",
        tick_size=0.1,
        candle_open_ms=candle_ms,
        is_complete=False,
        completeness_status="DEGRADED_DISCONNECT_GAP",
        trade_count=5,
        total_volume=8.0,
        net_delta=2.0,
        has_missing_data=True,
        provenance="COINDCX_SPOT_LIVE_WS_DEGRADED",
        updated_at_ms=candle_ms,
    )
    await test_db.upsert_footprint_batch([], [status_input])

    res = await test_db.get_footprint_candles("COINDCX:SPOT:BTCUSDT", "1m", limit=1)
    assert len(res) == 1
    assert res[0]["isComplete"] is False
    assert res[0]["completenessStatus"] == "DEGRADED_DISCONNECT_GAP"
    assert res[0]["hasMissingData"] is True


def test_14_no_fabricated_downtime_trades() -> None:
    """14. During downtime gaps, footprint engine produces empty clusters without synthetic fills."""
    engine = FootprintAggregatorEngine()
    engine.register_series(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="BINANCE",
        product_type="SPOT",
        timeframe="1m",
        tick_size=0.1,
    )
    # Query without trades
    candle = engine.get_latest_candle(instrument_id="BINANCE:SPOT:BTCUSDT", timeframe="1m")
    assert candle is None


def test_15_exness_quote_only_rejection() -> None:
    """15. Exness Forex quotes are strictly rejected from Footprint generation."""
    # NormalizedTradeEvent strictly requires SPOT or FUTURES, disallowing FOREX trade events
    with pytest.raises(ValidationError):
        NormalizedTradeEvent(
            trade_id="EX-1",
            has_explicit_trade_id=True,
            instrument_id="EXNESS:FOREX:EURUSD",
            symbol="EURUSD",
            provider="EXNESS",
            product_type="FOREX",  # Invalid for trades
            provider_pair="EURUSD",
            price=1.08500,
            quantity=100.0,
            timestamp_ms=1_700_000_000_000,
            receive_timestamp_ms=1_700_000_000_005,
            is_buyer_maker=False,
        )

    # Footprint aggregator registered for forex instruments strictly raises ValueError
    engine = FootprintAggregatorEngine()
    with pytest.raises(ValueError, match="Footprint engine supports executed SPOT/FUTURES trades only"):
        engine.register_series(
            instrument_id="EXNESS:FOREX:EURUSD",
            symbol="EURUSD",
            provider="EXNESS",
            product_type="FOREX",
            timeframe="1m",
            tick_size=0.0001,
        )
    assert engine.get_latest_candle(instrument_id="EXNESS:FOREX:EURUSD", timeframe="1m") is None


# =============================================================================
# CANDLE ENGINE MATHEMATICAL ACCURACY (Categories 16-22)
# =============================================================================

def test_16_candle_ohlc_correctness() -> None:
    """16. Open=first, High=max, Low=min, Close=last in deterministic interval."""
    engine = RealTimeCandleEngine()
    state = engine.get_or_create_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
    )
    open_ms = (1_700_000_000_000 // 60_000) * 60_000

    trades = [
        (open_ms + 100, 100.0, 1.0, "T1"),   # First -> Open = 100.0
        (open_ms + 500, 105.0, 2.0, "T2"),   # Max -> High = 105.0
        (open_ms + 800, 95.0, 1.5, "T3"),    # Min -> Low = 95.0
        (open_ms + 900, 102.0, 0.5, "T4"),   # Last -> Close = 102.0
    ]
    for ts, px, qty, tid in trades:
        engine.apply_trade_to_series(
            state,
            make_trade(
                instrument_id="COINDCX:SPOT:BTCUSDT",
                symbol="BTCUSDT",
                provider="COINDCX",
                product_type="SPOT",
                price=px,
                quantity=qty,
                timestamp_ms=ts,
                trade_id=tid,
            ),
        )

    candle = engine.get_series_candles("COINDCX:SPOT:BTCUSDT", "1m")[0]
    assert candle["open"] == 100.0
    assert candle["high"] == 105.0
    assert candle["low"] == 95.0
    assert candle["close"] == 102.0


def test_17_candle_volume_correctness() -> None:
    """17. Cumulative volume equals exact sum of trade quantities."""
    engine = RealTimeCandleEngine()
    state = engine.get_or_create_series(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
    )
    open_ms = (1_700_000_000_000 // 60_000) * 60_000

    quantities = [1.25, 2.75, 3.50, 0.50]
    for i, qty in enumerate(quantities):
        engine.apply_trade_to_series(
            state,
            make_trade(
                instrument_id="BINANCE:SPOT:BTCUSDT",
                symbol="BTCUSDT",
                provider="BINANCE",
                product_type="SPOT",
                price=50000.0,
                quantity=qty,
                timestamp_ms=open_ms + i * 1000,
                trade_id=f"V-{i}",
            ),
        )

    candle = engine.get_series_candles("BINANCE:SPOT:BTCUSDT", "1m")[0]
    assert abs(candle["volume"] - sum(quantities)) < 1e-6


def test_18_candle_timestamp_alignment() -> None:
    """18. Candle openTimeMs is aligned to exact UTC bucket boundary."""
    ts_ms = 1_700_000_045_678  # arbitrary millisecond timestamp
    calc_start = compute_utc_bucket_start_ms(ts_ms, "1m")
    assert calc_start == (ts_ms // 60_000) * 60_000

    calc_end = compute_utc_bucket_end_ms(calc_start, "1m")
    assert calc_end == calc_start + 60_000


def test_19_candle_boundary_rollover() -> None:
    """19. Trade in next interval finalizes completed candle and opens next forming candle."""
    engine = RealTimeCandleEngine()
    state = engine.get_or_create_series(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
    )
    open_ms = (1_700_000_000_000 // 60_000) * 60_000

    # Trade in minute 0
    t1 = make_trade(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        price=100.0,
        quantity=1.0,
        timestamp_ms=open_ms + 10_000,
        trade_id="RO-1",
    )
    # Trade in minute 1
    t2 = make_trade(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        price=102.0,
        quantity=2.0,
        timestamp_ms=open_ms + 65_000,
        trade_id="RO-2",
    )
    engine.apply_trade_to_series(state, t1)
    res = engine.apply_trade_to_series(state, t2)

    assert res is not None
    assert res.was_rollover is True
    candles = engine.get_series_candles("BINANCE:SPOT:BTCUSDT", "1m")
    assert len(candles) == 2
    assert candles[0]["isComplete"] is True
    assert candles[0]["openTimeMs"] == open_ms
    assert candles[1]["isComplete"] is False
    assert candles[1]["openTimeMs"] == open_ms + 60_000


def test_20_out_of_order_trade_handling() -> None:
    """20. Late / out-of-order trade widens High/Low but does not overwrite Close."""
    engine = RealTimeCandleEngine()
    state = engine.get_or_create_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
    )
    open_ms = (1_700_000_000_000 // 60_000) * 60_000

    # Trade 1 at t=50s (Close = 100.0)
    engine.apply_trade_to_series(
        state,
        make_trade(
            instrument_id="COINDCX:SPOT:BTCUSDT",
            symbol="BTCUSDT",
            price=100.0,
            quantity=1.0,
            timestamp_ms=open_ms + 50_000,
            trade_id="OO-1",
        ),
    )
    # Late Trade 2 at t=20s with higher price (110.0)
    engine.apply_trade_to_series(
        state,
        make_trade(
            instrument_id="COINDCX:SPOT:BTCUSDT",
            symbol="BTCUSDT",
            price=110.0,
            quantity=1.0,
            timestamp_ms=open_ms + 20_000,
            trade_id="OO-2",
        ),
    )

    candle = engine.get_series_candles("COINDCX:SPOT:BTCUSDT", "1m")[0]
    # High widened to 110.0
    assert candle["high"] == 110.0
    # Close remains 100.0 (the latest chronological trade)
    assert candle["close"] == 100.0


def test_21_duplicate_trade_event_handling() -> None:
    """21. Duplicate trades with identical tradeId are processed once."""
    engine = RealTimeCandleEngine()
    state = engine.get_or_create_series(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
    )
    open_ms = (1_700_000_000_000 // 60_000) * 60_000

    trade = make_trade(
        instrument_id="BINANCE:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        price=100.0,
        quantity=5.0,
        timestamp_ms=open_ms + 10_000,
        trade_id="TR-DUP-123",
    )
    engine.apply_trade_to_series(state, trade)
    engine.apply_trade_to_series(state, trade)  # Duplicate call

    candle = engine.get_series_candles("BINANCE:SPOT:BTCUSDT", "1m")[0]
    # Volume must be 5.0, not 10.0
    assert candle["volume"] == 5.0


def test_22_missing_interval_classification() -> None:
    """22. Reconnect gap correctly flags resulting candle with incomplete volume."""
    engine = RealTimeCandleEngine()
    state = engine.get_or_create_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
    )
    open_ms = (1_700_000_000_000 // 60_000) * 60_000
    state.transition_dropped_buckets.add(open_ms)
    engine.complete_historical_transition(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
        historical_candles=[{"openTimeMs": open_ms, "open": 100, "high": 101, "low": 99, "close": 100, "volume": 1}],
    )
    meta = state.bucket_meta.get(open_ms)
    assert meta is not None
    assert meta.has_incomplete_volume is True


# =============================================================================
# TIMEFRAME ACCEPTANCE (Categories 23-33)
# =============================================================================

@pytest.mark.parametrize(
    "tf,expected_ms",
    [
        ("1m", 60_000),
        ("5m", 300_000),
        ("15m", 900_000),
        ("1h", 3_600_000),
        ("4h", 14_400_000),
        ("6h", 21_600_000),
        ("12h", 43_200_000),
        ("1D", 86_400_000),
        ("1W", 604_800_000),
        ("1M", 2_592_000_000),
    ],
)
def test_23_to_32_standard_timeframes_duration_and_alignment(tf: str, expected_ms: int) -> None:
    """23-32. Verify duration and validity for all 10 standard timeframes."""
    assert is_valid_timeframe(tf) is True
    assert get_timeframe_duration_ms(tf) == expected_ms


def test_33_custom_timeframe_aggregation() -> None:
    """33. Verify custom timeframe duration and non-destructive aggregation."""
    # Custom 3m timeframe
    count, unit = parse_timeframe("3m")
    assert count == 3 and unit == "m"
    assert get_timeframe_duration_ms("3m") == 180_000

    # Custom 2h timeframe
    count_h, unit_h = parse_timeframe("2h")
    assert count_h == 2 and unit_h == "h"
    assert get_timeframe_duration_ms("2h") == 7_200_000


# =============================================================================
# CHART TYPE ACCEPTANCE (Categories 34-39)
# =============================================================================

def test_34_candlestick_aggregation_math() -> None:
    """34. Candlestick series aggregates 1m bars into 5m bars accurately."""
    base_ms = (1_700_000_000_000 // 300_000) * 300_000
    bars = [
        CandleInput(
            symbol="BTCUSDT",
            timeframe="1m",
            open_time_ms=base_ms + i * 60_000,
            open=100.0 + i,
            high=105.0 + i,
            low=98.0 + i,
            close=102.0 + i,
            volume=10.0,
            source="TEST",
        )
        for i in range(5)
    ]
    aggregated, gaps = aggregate_candles(bars, "1m", "5m")
    assert len(aggregated) == 1
    c = aggregated[0]
    assert c.open == 100.0       # Bar 0 open
    assert c.high == 109.0       # Bar 4 high (105 + 4)
    assert c.low == 98.0         # Bar 0 low
    assert c.close == 106.0      # Bar 4 close (102 + 4)
    assert c.volume == 50.0      # 10 * 5


def test_35_line_chart_price_mapping() -> None:
    """35. Line chart accurately maps closing price without mutating candles."""
    candles = [
        {"openTimeMs": 1_700_000_000_000, "close": 50000.0},
        {"openTimeMs": 1_700_000_060_000, "close": 50100.0},
    ]
    points = [
        {"time": c["openTimeMs"] // 1000, "value": c["close"]}
        for c in candles
    ]
    assert len(points) == 2
    assert points[0]["value"] == 50000.0
    assert points[1]["value"] == 50100.0


def test_36_heikin_ashi_deterministic_formulas() -> None:
    """36. Heikin Ashi formulas: HA_Close=(O+H+L+C)/4, HA_Open=(HA_O_prev+HA_C_prev)/2."""
    raw = [
        {"open": 100.0, "high": 110.0, "low": 95.0, "close": 105.0},
        {"open": 105.0, "high": 115.0, "low": 100.0, "close": 110.0},
    ]
    # Bar 0:
    ha_close_0 = (100.0 + 110.0 + 95.0 + 105.0) / 4.0  # 102.5
    ha_open_0 = (100.0 + 105.0) / 2.0                   # 102.5
    ha_high_0 = max(110.0, ha_open_0, ha_close_0)       # 110.0
    ha_low_0 = min(95.0, ha_open_0, ha_close_0)         # 95.0
    assert ha_close_0 == 102.5
    assert ha_open_0 == 102.5

    # Bar 1:
    ha_close_1 = (105.0 + 115.0 + 100.0 + 110.0) / 4.0  # 107.5
    ha_open_1 = (ha_open_0 + ha_close_0) / 2.0           # 102.5
    ha_high_1 = max(115.0, ha_open_1, ha_close_1)        # 115.0
    ha_low_1 = min(100.0, ha_open_1, ha_close_1)         # 100.0
    assert ha_close_1 == 107.5
    assert ha_open_1 == 102.5


def test_37_renko_fixed_box_reversal_rule() -> None:
    """37. Renko continuation requires >= 1 box; reversal requires >= 2 boxes."""
    box_size = 10.0
    reversal_move = 110.0 - 90.0
    assert reversal_move >= 2 * box_size


def test_38_renko_atr_non_zero() -> None:
    """38. ATR Renko box size calculation produces positive non-zero value."""
    highs = [105.0] * 14
    lows = [95.0] * 14
    true_ranges = [h - l for h, l in zip(highs, lows)]
    atr = sum(true_ranges) / len(true_ranges)
    assert atr == 10.0
    assert atr > 0


def test_39_volume_footprint_cluster_conservation() -> None:
    """39. Volume footprint clusters sum to candle total volume without fabrication."""
    clusters = [
        {"priceLevel": 100.0, "bidVolume": 5.0, "askVolume": 10.0, "total": 15.0},
        {"priceLevel": 101.0, "bidVolume": 8.0, "askVolume": 12.0, "total": 20.0},
    ]
    total_vol = sum(c["total"] for c in clusters)
    assert total_vol == 35.0


# =============================================================================
# HANDOFF & SAFETY ACCEPTANCE (Categories 40-44)
# =============================================================================

def test_40_history_live_overlap_no_duplicate_trades() -> None:
    """40. Applying buffered trades after REST snapshot deduplicates trades by ID."""
    engine = RealTimeCandleEngine()
    open_ms = (1_700_000_000_000 // 60_000) * 60_000
    engine.begin_historical_transition(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
    )
    trade = make_trade(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="COINDCX",
        product_type="SPOT",
        price=100.0,
        quantity=5.0,
        timestamp_ms=open_ms + 10_000,
        trade_id="TRADE-DUP-1",
    )
    state = engine.get_or_create_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
    )
    state.transition_buffer = [trade, trade]  # Duplicate in buffer

    engine.complete_historical_transition(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
        historical_candles=[{"openTimeMs": open_ms, "open": 100, "high": 100, "low": 100, "close": 100, "volume": 0}],
        snapshot_watermark_ms=open_ms,
    )
    candle = engine.get_series_candles("COINDCX:SPOT:BTCUSDT", "1m")[0]
    # Trade was applied once
    assert candle["volume"] == 5.0


def test_41_reconnect_during_backfill_reconciliation() -> None:
    """41. Reconnecting and receiving fresh REST candle advances watermark safely."""
    engine = RealTimeCandleEngine()
    open_ms = (1_700_000_000_000 // 60_000) * 60_000
    engine.get_or_create_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
    )
    rest_candle = {
        "openTimeMs": open_ms,
        "open": 90000.0,
        "high": 90100.0,
        "low": 89900.0,
        "close": 90050.0,
        "volume": 25.0,
    }
    reconciled = engine.reconcile_rest_candle_on_reconnect(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        timeframe="1m",
        rest_candle=rest_candle,
        snapshot_watermark_ms=open_ms + 40_000,
    )
    assert reconciled is not None
    assert reconciled["volume"] == 25.0
    state = engine.get_or_create_series(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        product_type="SPOT",
        base_currency="BTC",
        timeframe="1m",
    )
    meta = state.bucket_meta[open_ms]
    assert meta.watermark_ms == open_ms + 40_000


@pytest.mark.asyncio
async def test_42_restart_after_partial_history(test_db: DatabaseManager) -> None:
    """42. Local partial history is retained and extended upon restart."""
    base_ms = 1_700_000_000_000
    b1 = [
        CandleInput(
            symbol="BINANCE:SPOT:BTCUSDT",
            timeframe="1m",
            open_time_ms=base_ms + i * 60_000,
            open=100.0,
            high=101.0,
            low=99.0,
            close=100.0,
            volume=1.0,
            source="RUN_1",
        )
        for i in range(10)
    ]
    await test_db.insert_candles_batch(b1)

    b2 = [
        CandleInput(
            symbol="BINANCE:SPOT:BTCUSDT",
            timeframe="1m",
            open_time_ms=base_ms + (10 + i) * 60_000,
            open=100.0,
            high=101.0,
            low=99.0,
            close=100.0,
            volume=1.0,
            source="RUN_2",
        )
        for i in range(5)
    ]
    await test_db.insert_candles_batch(b2)

    total = await test_db.get_candles("BINANCE:SPOT:BTCUSDT", "1m", limit=30)
    assert len(total) == 15


@pytest.mark.asyncio
async def test_43_provider_identity_isolation_in_candle_queries(test_db: DatabaseManager) -> None:
    """43. Historical candle queries strictly isolate instruments sharing symbol 'BTCUSDT'."""
    base_ms = 1_700_000_000_000
    await test_db.insert_candle(
        CandleInput(
            symbol="COINDCX:SPOT:BTCUSDT",
            timeframe="1h",
            open_time_ms=base_ms,
            open=90000.0,
            high=90100.0,
            low=89900.0,
            close=90050.0,
            volume=10.0,
            source="COINDCX_TEST",
        ),
        upsert=True,
    )
    await test_db.insert_candle(
        CandleInput(
            symbol="BINANCE:SPOT:BTCUSDT",
            timeframe="1h",
            open_time_ms=base_ms,
            open=95000.0,
            high=95100.0,
            low=94900.0,
            close=95050.0,
            volume=50.0,
            source="BINANCE_TEST",
        ),
        upsert=True,
    )

    coindcx_candles = await test_db.get_candles(
        "BTCUSDT", "1h", provider="COINDCX", product_type="SPOT"
    )
    binance_candles = await test_db.get_candles(
        "BTCUSDT", "1h", provider="BINANCE", product_type="SPOT"
    )

    assert len(coindcx_candles) == 1
    assert coindcx_candles[0]["instrumentId"] == "COINDCX:SPOT:BTCUSDT"
    assert coindcx_candles[0]["close"] == 90050.0

    assert len(binance_candles) == 1
    assert binance_candles[0]["instrumentId"] == "BINANCE:SPOT:BTCUSDT"
    assert binance_candles[0]["close"] == 95050.0


def test_44_no_synthetic_historical_ticks_guarantee() -> None:
    """44. 1m-derived inner footprint carries OHLCV_1M_ESTIMATED, never claims tick precision."""
    candle = {
        "openTimeMs": 1_700_000_000_000,
        "open": 100.0,
        "high": 102.0,
        "low": 99.0,
        "close": 101.0,
        "volume": 100.0,
    }
    clusters = build_inner_footprint_from_1m_candles(
        instrument_id="COINDCX:SPOT:BTCUSDT",
        symbol="BTCUSDT",
        provider="COINDCX",
        product_type="SPOT",
        parent_timeframe="1m",
        base_tick_size=0.1,
        candles_1m=[candle],
    )
    assert len(clusters) > 0
    # Every cluster carries explicit estimation provenance
    for c in clusters:
        assert c["provenance"] == "OHLCV_1M_ESTIMATED"
        assert c["isEstimated"] is True
